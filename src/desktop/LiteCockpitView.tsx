// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AppWindow,
  ChevronRight,
  Flame,
  Layers,
  ListTree,
  Radio,
  ShieldCheck,
  Sparkles,
  Swords,
} from 'lucide-react';
import {
  defaultBossRound,
  hasBossDamage,
  reportBossRounds,
  roundMetrics,
  roundUncoveredTotal,
  type BattleReport,
  type BattleRound,
} from './battleReportData';
import { laneLeaks, metricText, roundOutcome, type LaneMetric } from './battleRoundOutcome';
import { computeBossAttribution, computeFlooredBossHpPct } from './bossAttribution';
import {
  buildDeckMatchKey,
  hasPersistedWishlist,
  readPersistedWishlist,
  WISHLIST_STORAGE_PREFIX,
  writePersistedWishlist,
} from './BattleReportDeckPool';
import { reportPhase, seatDisplayText } from './BattleReportPanels';
import { SeatTelemetryStrip } from './SeatTelemetryStrip';
import { EnemyAvatar } from './BattleReportSpawns';
import { CompactOperatorBadge } from './BattleReportTelemetry';
import {
  formatTelemetryRate,
  formatTelemetryTotal,
  isSoloMode,
  type DeckPoolEquip,
  type DeckPoolOperator,
} from './combatTelemetry';
import { computeEquipOdds, computeOperatorOdds } from './deckPoolMath';
import { normalizeOperatorName } from './covenantBonds';
import { EquipIcon } from './EquipIcon';
import { useDesktopTheme } from './desktopTheme';
import { getThemeChartPalette, resolveSeatChartColor } from './prtsChartKit';
import type { ReportRecord, ReportSeat, ReportStatus } from './battleReports';
import { ShopTargetInlineBar } from './ShopTargetModal';
import {
  collectBoardTrackableOperators,
  onDeckPoolToggleWish,
  readShopTargetUserState,
  SHOP_TARGETS_STORAGE_KEY,
} from './shopTargetStore';
import type { ShopOverlayBarState } from './useShopOverlayController';

export type LiteTab = 'cockpit' | 'rounds' | 'deck' | 'telemetry' | 'boss' | 'preview';

const TIER_ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] as const;
const pctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function fmtPct(prob: number): string {
  if (prob <= 0) return '0%';
  if (prob < 0.001) return '<0.1%';
  return `${pctFmt.format(prob * 100)}%`;
}

function summarizeRoundTone(row: BattleRound, report: BattleReport, leaks: LaneMetric): { label: string; tone: string } {
  const totalUncovered = roundUncoveredTotal(row, report.self);
  if (row.allPlayersLeaked) return { label: '全员漏怪', tone: 'breached' };
  if (totalUncovered > 0) return { label: `净漏 ${totalUncovered}`, tone: 'breached' };
  if (!leaks?.value && row.leaksStatus === 'reported' && roundOutcome(row, report, null, false).tone === 'clean') {
    return { label: '全队零漏', tone: 'clean' };
  }
  if (leaks?.value === 0 && Object.values(row.assists).some(v => v > 0)) return { label: '零漏协防', tone: 'assisting' };
  if (leaks?.value && !leaks.quality && row.assistsStatus === 'reported' && row.uncoveredStatus === 'reported') {
    return { label: '本路兜住', tone: 'covered' };
  }
  if (leaks?.value) return { label: `漏 ${metricText(leaks)}`, tone: 'partial' };
  return { label: reportPhase(row), tone: 'unknown' };
}

function aggregateWaveSpawns(report: BattleReport, roundNo: number) {
  const planRows = report.preview.filter(p => p.kind === 'plan' && p.round === roundNo);
  const source = planRows.length > 0 ? planRows : report.preview.filter(p => p.round === roundNo);
  const merged = new Map<string, { id: string; name: string; count: number | null; boss?: true }>();
  for (const sp of source) {
    const k = `${sp.boss ? '1' : '0'}:${sp.id}:${sp.name}`;
    const prev = merged.get(k);
    if (!prev) merged.set(k, { id: sp.id, name: sp.name, count: sp.count, boss: sp.boss });
    else if (sp.count !== null) prev.count = (prev.count ?? 0) + sp.count;
  }
  return [...merged.values()]
    .sort((a, b) => Number(Boolean(b.boss)) - Number(Boolean(a.boss)) || (b.count ?? 0) - (a.count ?? 0))
    .slice(0, 8);
}

export function LiteCockpitView({
  report,
  seat,
  live,
  status,
  npcapInstalled,
  history,
  onSelectRecord,
  onSelectSeat,
  onResetPerspective,
  onJumpTab,
  onOpenHud,
  shopOverlay,
}: {
  report?: BattleReport;
  seat: number | null;
  live: boolean;
  status: ReportStatus;
  npcapInstalled?: boolean;
  history: ReportRecord[];
  onSelectRecord(key: string | null): void;
  onSelectSeat(seat: ReportSeat): void;
  onResetPerspective?(): void;
  onJumpTab(tab: LiteTab): void;
  onOpenHud?(): void;
  shopOverlay?: ShopOverlayBarState;
}) {
  const themeId = useDesktopTheme();
  const chart = getThemeChartPalette(themeId);
  const [wishTick, setWishTick] = useState(0);

  useEffect(() => {
    const bump = () => setWishTick(t => t + 1);
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key.startsWith(WISHLIST_STORAGE_PREFIX) || ev.key === SHOP_TARGETS_STORAGE_KEY) bump();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('prts-shop-targets-change', bump);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('prts-shop-targets-change', bump);
    };
  }, []);

  const matchKey = buildDeckMatchKey(report ?? null);
  const solo = isSoloMode(report?.mode);
  const selfSeat = report?.self ?? (solo ? 1 : null);
  const focusSeat = seat ?? selfSeat;
  const liveRound = report?.current || report?.rounds.at(-1)?.number || 1;
  const activeRound = report?.rounds.find(r => r.number === liveRound) ?? report?.rounds.at(-1);
  const resolveSeatShopLevel = (s: number | null) =>
    s !== null ? (Math.max(report?.lineups[s]?.shopLevel ?? 0, report?.shopLevels?.[s] ?? 0) || undefined) : undefined;
  const liveShopLevel = resolveSeatShopLevel(focusSeat)
    ?? resolveSeatShopLevel(selfSeat)
    ?? [1, 2, 3, 4].map(resolveSeatShopLevel).find((v): v is number => v !== undefined)
    ?? 1;

  // 2. Current & next wave spawn preview
  const waveInfo = useMemo(() => {
    if (!report || report.preview.length === 0) return null;
    const curSpawns = aggregateWaveSpawns(report, liveRound);
    const nextRound = liveRound < 15 ? liveRound + 1 : null;
    const nextSpawns = nextRound ? aggregateWaveSpawns(report, nextRound) : [];
    if (!curSpawns.length && !nextSpawns.length) {
      const fallbackRound = report.preview.find(p => p.round >= liveRound)?.round ?? report.preview[0].round;
      return {
        curRound: fallbackRound,
        curSpawns: aggregateWaveSpawns(report, fallbackRound),
        nextRound: fallbackRound < 15 ? fallbackRound + 1 : null,
        nextSpawns: fallbackRound < 15 ? aggregateWaveSpawns(report, fallbackRound + 1) : [],
      };
    }
    return { curRound: liveRound, curSpawns, nextRound, nextSpawns };
  }, [report, liveRound]);

  const boardNonGold = useMemo(
    () => collectBoardTrackableOperators(report, { nonGoldenOnly: true }),
    [report],
  );

  // 3. Tracked Deck Pool operators & equips (Persisted Wishlist > Own Non-Golden Board/Bench > Hot Contested)
  const trackedDeck = useMemo<{
    ops: DeckPoolOperator[];
    equips: DeckPoolEquip[];
    source: 'wishlist' | 'board' | 'hot';
  }>(() => {
    const pool = report?.deckPool;
    if (!pool || (pool.operators.length === 0 && pool.equips.length === 0)) {
      return { ops: [], equips: [], source: 'hot' };
    }
    const saved = readPersistedWishlist(matchKey, wishTick >= 0);
    let wishChars = saved.chars;
    let wishTraps = saved.traps;
    if (
      wishChars.length === 0
      && wishTraps.length === 0
      && matchKey !== 'none'
      && !hasPersistedWishlist(matchKey)
    ) {
      const custom = readShopTargetUserState().customEntries;
      if (custom.length > 0) {
        wishChars = [...new Set(custom.filter(e => e.kind === 'operator' && e.id).map(e => e.id))];
        wishTraps = [...new Set(custom.filter(e => e.kind === 'equip' && e.id).map(e => e.id))];
      }
    }
    if (wishChars.length > 0 || wishTraps.length > 0) {
      const charSet = new Set(wishChars);
      const trapSet = new Set(wishTraps);
      const ops = pool.operators.filter(o => charSet.has(o.charId)).slice(0, 6);
      const equips = pool.equips.filter(e => trapSet.has(e.trapId)).slice(0, 3);
      if (ops.length > 0 || equips.length > 0) return { ops, equips, source: 'wishlist' };
    }
    // Auto-track own non-golden deployed + bench operators (highest tier first; never falls back to golden units)
    if (boardNonGold.length > 0) {
      const sortedBoard = [...boardNonGold].sort((a, b) => b.tier - a.tier);
      const matched: DeckPoolOperator[] = [];
      const seen = new Set<string>();
      for (const entry of sortedBoard) {
        const hit = pool.operators.find(o => !seen.has(o.charId) && (o.charId === entry.id || o.name === entry.name));
        if (hit) {
          seen.add(hit.charId);
          matched.push(hit);
        }
      }
      if (matched.length > 0) return { ops: matched.slice(0, 5), equips: [], source: 'board' };
    }
    const hot = [...pool.operators]
      .sort((a, b) => {
        const aShop = selfSeat !== null && a.inShopSeats.includes(selfSeat) ? 1 : 0;
        const bShop = selfSeat !== null && b.inShopSeats.includes(selfSeat) ? 1 : 0;
        if (aShop !== bShop) return bShop - aShop;
        const aOpen = a.tier <= liveShopLevel ? 1 : 0;
        const bOpen = b.tier <= liveShopLevel ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        return b.tier - a.tier || b.takenTotal - a.takenTotal;
      })
      .slice(0, 5);
    return { ops: hot, equips: [], source: 'hot' };
  }, [boardNonGold, liveShopLevel, matchKey, report, selfSeat, wishTick]);

  // 4. Live Boss cut-through or Top DPS operators
  const bossRoundNo = useMemo(() => {
    if (!report) return null;
    const bossRounds = reportBossRounds(report);
    const activeBoss = activeRound && (activeRound.phase === 'boss' || bossRounds.includes(activeRound.number)) && hasBossDamage(activeRound)
      ? activeRound.number
      : null;
    if (activeBoss !== null) return activeBoss;
    const def = defaultBossRound(report);
    const row = report.rounds.find(r => r.number === def);
    return row && hasBossDamage(row) && (liveRound >= def - 1 || !live) ? def : null;
  }, [activeRound, live, liveRound, report]);

  const bossData = useMemo(() => {
    if (!report || bossRoundNo === null) return null;
    const row = report.rounds.find(r => r.number === bossRoundNo);
    if (!row) return null;
    const attr = computeBossAttribution({
      report,
      round: row,
      roundNo: bossRoundNo,
      solo,
      selfSeat: report.self,
      normalizeOpName: raw => normalizeOperatorName(raw) || raw,
      resolveOwner: seat => (solo ? undefined : seatDisplayText(seat, report)),
    });
    const seatDmg = attr.seats.filter(
      item => !item.eliminated && (item.estimatedTotalDamage > 0 || (item.flooredBossHpPct ?? 0) > 0 || item.residualKind !== null),
    );
    const barSeats = [...seatDmg]
      .filter(item => item.estimatedTotalDamage > 0 || (item.flooredBossHpPct ?? 0) > 0)
      .sort((a, b) => b.estimatedTotalDamage - a.estimatedTotalDamage || a.seat - b.seat);
    const bossMaxHp = attr.bossMaxHp;
    const rawPctSum = bossMaxHp && bossMaxHp > 0
      ? barSeats.reduce((s, item) => s + (item.estimatedTotalDamage > 0 ? (item.estimatedTotalDamage / bossMaxHp) * 100 : 0), 0)
      : 0;
    const barScale = rawPctSum > 100 ? 100 / rawPctSum : 1;
    const attributedWidthPct = Math.min(100, rawPctSum * barScale);
    const unattributedHp = attr.remainingUnattributedHp;
    const unattributedWidthPct = unattributedHp > 0 && bossMaxHp && bossMaxHp > 0
      ? (attr.defeated
          ? Math.max(0, 100 - attributedWidthPct)
          : Math.min(Math.max(0, 100 - attributedWidthPct), (unattributedHp / bossMaxHp) * 100))
      : 0;
    const topOps = attr.opRows.slice(0, 5);
    return {
      roundNo: bossRoundNo,
      seatDmg,
      barSeats,
      totalDmg: attr.hasProportionalSplit ? attr.estimatedTeamTotalDamage : attr.attributedTotalDamage,
      hasProportionalSplit: attr.hasProportionalSplit,
      bossMaxHp,
      barScale,
      unattributedHp,
      unattributedWidthPct,
      halfFieldSummary: attr.halfFieldSummary,
      topOps,
    };
  }, [bossRoundNo, report, solo]);

  const topDpsOps = useMemo(() => {
    if (!report?.telemetry) return [];
    const roundSnap = report.telemetry.rounds[liveRound] ?? report.telemetry;
    return roundSnap.operators
      .filter(o => o.totalDamage > 0)
      .sort((a, b) => b.totalDamage - a.totalDamage)
      .slice(0, 5);
  }, [liveRound, report]);

  const recentRounds = useMemo(
    () => (report ? [...report.rounds].sort((a, b) => b.number - a.number).slice(0, 5) : []),
    [report],
  );

  const trackOwnBoard = () => {
    if (!report?.deckPool || !boardNonGold.length) return;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const entry of boardNonGold) {
      const matched = report.deckPool.operators.find(o => o.charId === entry.id || o.name === entry.name);
      const id = matched?.charId ?? entry.id;
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    if (ids.length === 0) return;
    const prev = readPersistedWishlist(matchKey, true);
    for (const charId of ids) {
      const op = report.deckPool.operators.find(o => o.charId === charId);
      onDeckPoolToggleWish('operator', charId, op?.name ?? charId, op?.tier ?? 1, true, { matchKey });
    }
    const nextChars = [...new Set([...prev.chars, ...ids])];
    writePersistedWishlist(matchKey, { chars: nextChars, traps: prev.traps, ...(prev.modes ? { modes: prev.modes } : {}) });
    setWishTick(t => t + 1);
  };

  // Standby / Pre-match Panel
  if (!report) {
    const adminOk = status !== 'permission';
    const npcapOk = npcapInstalled !== false;
    const gameOk = status === 'listening' || status === 'connecting';
    return (
      <section className="lite-standby" aria-label="等待对局">
        <div className="lite-standby-col">
          <div className="lite-card lite-standby-status">
            <header className="lite-card-head">
              <span><b className="lite-slash">//</b>运行环境</span>
              <small>{status === 'listening' ? '就绪' : '待机'}</small>
            </header>
            <div className="lite-checks">
              <div className="lite-check-row" data-state={adminOk ? 'ok' : 'error'}>
                <ShieldCheck size={15} />
                <div>
                  <strong>管理员权限</strong>
                  <span>{adminOk ? '已获取' : '请以管理员身份重新打开'}</span>
                </div>
                <em>{adminOk ? '正常' : '未获取'}</em>
              </div>
              <div className="lite-check-row" data-state={npcapOk ? 'ok' : 'warn'}>
                <Radio size={15} />
                <div>
                  <strong>Npcap 驱动</strong>
                  <span>{npcapOk ? '已安装，可正常读取对局数据' : '未检测到，点上方按钮一键安装'}</span>
                </div>
                <em>{npcapOk ? '正常' : '未安装'}</em>
              </div>
              <div className="lite-check-row" data-state={gameOk ? 'ok' : 'pending'}>
                <Activity size={15} />
                <div>
                  <strong>游戏连接</strong>
                  <span>{status === 'connecting' ? '已检测到游戏，进入卫戍协议后自动开始记录' : '打开电脑版明日方舟，进入卫戍协议即可自动记录'}</span>
                </div>
                <em>{gameOk ? '已连接' : '等待中'}</em>
              </div>
            </div>
            {onOpenHud && (
              <div className="lite-standby-actions">
                <button type="button" className="d-button d-small" onClick={onOpenHud}>
                  <AppWindow size={13} />打开悬浮窗
                </button>
              </div>
            )}
          </div>

          {shopOverlay && (
            <div className="lite-card lite-standby-shop">
              <header className="lite-card-head">
                <span><b className="lite-slash">//</b>商店抓牌描框</span>
                <small>赛前预设目标</small>
              </header>
              <ShopTargetInlineBar
                variant="lite"
                enabled={shopOverlay.enabled}
                onToggleEnabled={shopOverlay.onToggleEnabled}
                onOpenModal={() => shopOverlay.onOpenModal('pick')}
                targets={shopOverlay.targets}
                covenants={shopOverlay.covenants}
                hasExplicitComp={false}
                shortcut={shopOverlay.shortcut}
                safeGpu={shopOverlay.safeGpu}
              />
            </div>
          )}
        </div>

        <div className="lite-card lite-standby-history">
          <header className="lite-card-head">
            <span><b className="lite-slash">//</b>历史对局</span>
            <small>{history.length} 场</small>
          </header>
          {history.length === 0 ? (
            <div className="lite-empty-note">
              <p>还没有对局记录。</p>
              <p>打完一局会自动保存在这里，随时回看漏怪明细或导出战报图。</p>
            </div>
          ) : (
            <ul className="lite-history-list">
              {history.slice(0, 8).map(item => (
                <li key={item.key}>
                  <button type="button" onClick={() => onSelectRecord(item.key)}>
                    <strong>{item.label}</strong>
                    <span>
                      {item.report.difficulty || '卫戍协议'} · {item.report.rounds.length} 回合 · {dateTime.format(item.seenAt)}
                    </span>
                    <ChevronRight size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }

  const maxDpsDmg = Math.max(1, ...topDpsOps.map(o => o.totalDamage));
  const maxBossOpDmg = bossData ? Math.max(1, ...bossData.topOps.map(o => o.damage)) : 1;

  return (
    <div className="lite-cockpit">
      {/* Row 1: Unified 4-Seat Telemetry Ribbon (Dual-Track 兜 / 漏 Bars + Active Covenants + HP + Shop Tier) */}
      <SeatTelemetryStrip
        report={report}
        focusSeat={focusSeat}
        live={live}
        onSelectSeat={onSelectSeat}
        onResetPerspective={onResetPerspective}
        title={solo ? '单兵态势' : '四席实时态势'}
      />

      {/* Row 1.5: Above-the-fold Shop Target Overlay Bar (visible immediately on both Wide & Narrow Rail) */}
      {shopOverlay && (
        <ShopTargetInlineBar
          variant="lite"
          enabled={shopOverlay.enabled}
          onToggleEnabled={shopOverlay.onToggleEnabled}
          onOpenModal={() => shopOverlay.onOpenModal('pick')}
          targets={shopOverlay.targets}
          covenants={shopOverlay.covenants}
          hasExplicitComp={false}
          shortcut={shopOverlay.shortcut}
          safeGpu={shopOverlay.safeGpu}
          className="lite-cockpit-shop-bar"
        />
      )}

      {/* Row 2: Dual-Column Cockpit (auto-collapses to 1-col in Rail mode) */}
      <div className="lite-cockpit-grid">
        {/* Left Column: Spawn Radar + Recent Rounds */}
        <div className="lite-cockpit-col">
          <section className="lite-card" aria-label="当前与下波出怪预告">
            <header className="lite-card-head">
              <span><b className="lite-slash">//</b><ListTree size={13} />出怪预告</span>
              <button type="button" className="lite-link-btn" onClick={() => onJumpTab('preview')}>
                完整列表<ChevronRight size={13} />
              </button>
            </header>
            {waveInfo ? (
              <div className="lite-wave-stack">
                <div className="lite-wave-row is-current">
                  <span className="lite-wave-tag">R{waveInfo.curRound} 当前</span>
                  <div className="lite-enemy-chips">
                    {waveInfo.curSpawns.length > 0 ? waveInfo.curSpawns.map(sp => (
                      <span key={`c-${sp.id}-${sp.name}`} className="lite-enemy-chip" data-boss={Boolean(sp.boss)}>
                        <EnemyAvatar id={sp.id} size={20} />
                        <span>{sp.name}</span>
                        {sp.count !== null && <b>×{sp.count}</b>}
                      </span>
                    )) : <span className="lite-muted">本波暂无预告条目</span>}
                  </div>
                </div>
                {waveInfo.nextRound !== null && waveInfo.nextSpawns.length > 0 && (
                  <div className="lite-wave-row">
                    <span className="lite-wave-tag is-next">R{waveInfo.nextRound} 预告</span>
                    <div className="lite-enemy-chips">
                      {waveInfo.nextSpawns.map(sp => (
                        <span key={`n-${sp.id}-${sp.name}`} className="lite-enemy-chip" data-boss={Boolean(sp.boss)}>
                          <EnemyAvatar id={sp.id} size={20} />
                          <span>{sp.name}</span>
                          {sp.count !== null && <b>×{sp.count}</b>}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="lite-empty-inline">等待服务端出怪预告帧…</div>
            )}
          </section>

          <section className="lite-card" aria-label="最近回合战况">
            <header className="lite-card-head">
              <span><b className="lite-slash">//</b><Activity size={13} />最近回合</span>
              <button type="button" className="lite-link-btn" onClick={() => onJumpTab('rounds')}>
                全部 {report.rounds.length} 轮<ChevronRight size={13} />
              </button>
            </header>
            {recentRounds.length > 0 ? (
              <div className="lite-rounds-mini">
                {recentRounds.map(row => {
                  const [lk, as] = focusSeat !== null ? roundMetrics(row, focusSeat, selfSeat) : [laneLeaks(row, report, null), undefined];
                  const summary = summarizeRoundTone(row, report, lk);
                  const pairText = row.assistPairs
                    .slice(0, 2)
                    .map(p => `${p.killer}→${p.owner}×${p.count}`)
                    .join(' · ');
                  return (
                    <button
                      key={row.number}
                      type="button"
                      className="lite-round-line"
                      data-current={row.number === liveRound && live}
                      onClick={() => onJumpTab('rounds')}
                    >
                      <b className="lite-rn">R{row.number}</b>
                      <span className="lite-outcome" data-tone={summary.tone}>{summary.label}</span>
                      <span className="lite-rstat">
                        漏 <b>{metricText(lk)}</b> · 协 <b>{metricText(as)}</b>
                      </span>
                      <span className="lite-rpair" title={pairText || undefined}>{pairText || '—'}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="lite-empty-inline">等待首轮战斗结算记录…</div>
            )}
          </section>
        </div>

        {/* Right Column: Tracked Deck Pool + Live DPS / Boss Bar */}
        <div className="lite-cockpit-col">
          <section className="lite-card" aria-label="牌池余量">
            <header className="lite-card-head">
              <span>
                <b className="lite-slash">//</b>
                <Layers size={13} />
                {trackedDeck.source === 'wishlist'
                  ? '心仪牌池'
                  : trackedDeck.source === 'board'
                    ? '场上干员余量'
                    : '高阶牌池'}
                <small className="lite-head-pill">{liveShopLevel}本</small>
              </span>
              <div className="lite-head-actions">
                {trackedDeck.source !== 'wishlist' && boardNonGold.length > 0 && (
                  <button type="button" className="lite-chip-btn" onClick={trackOwnBoard} title="把当前场上及整备区未精锐干员加入心仪追踪">
                    <Sparkles size={11} />盯住场上
                  </button>
                )}
                <button type="button" className="lite-link-btn" onClick={() => onJumpTab('deck')}>
                  全部牌池<ChevronRight size={13} />
                </button>
              </div>
            </header>
            {report.deckPool && (trackedDeck.ops.length > 0 || trackedDeck.equips.length > 0) ? (
              <div className="lite-pool-rows">
                {trackedDeck.ops.map(op => {
                  const odds = computeOperatorOdds(report.deckPool!, op, liveShopLevel);
                  const inShop = selfSeat !== null && op.inShopSeats.includes(selfSeat);
                  const depleted = op.remaining <= 0;
                  return (
                    <div key={op.charId} className="lite-pool-row" data-empty={depleted} data-shop={inShop}>
                      <CompactOperatorBadge name={op.name} charId={op.charId} size={24} />
                      <span className="lite-pool-name">
                        <strong>{op.name}</strong>
                        <small>{TIER_ROMAN[op.tier] || op.tier}阶</small>
                      </span>
                      <span className="lite-pool-rem">
                        余 <b>{op.remaining}</b>/{op.totalCopies}
                      </span>
                      <span className="lite-pool-odds">
                        {depleted ? (
                          <em className="is-empty">池空</em>
                        ) : inShop ? (
                          <em className="is-shop">在售</em>
                        ) : !odds.unlocked ? (
                          <em className="is-locked">需{op.tier}本</em>
                        ) : (
                          <>
                            单<b>{fmtPct(odds.perRollProb)}</b>
                            <small>5刷{fmtPct(odds.fiveRollProb)}</small>
                          </>
                        )}
                      </span>
                    </div>
                  );
                })}
                {trackedDeck.equips.map(eq => {
                  const odds = computeEquipOdds(report.deckPool!, eq, liveShopLevel);
                  const inShop = selfSeat !== null && eq.inShopSeats.includes(selfSeat);
                  return (
                    <div key={eq.trapId} className="lite-pool-row" data-shop={inShop}>
                      <EquipIcon trapId={eq.trapId} name={eq.name} size={24} />
                      <span className="lite-pool-name">
                        <strong>{eq.name}</strong>
                        <small>装备·{TIER_ROMAN[eq.tier] || eq.tier}</small>
                      </span>
                      <span className="lite-pool-rem">
                        已持 <b>{eq.takenTotal}</b>
                      </span>
                      <span className="lite-pool-odds">
                        {inShop ? <em className="is-shop">在售</em> : !odds.unlocked ? (
                          <em className="is-locked">需{eq.tier}本</em>
                        ) : (
                          <>单<b>{fmtPct(odds.perRollProb)}</b></>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="lite-empty-inline">等待开局牌库同步后自动显示余量与 D 牌概率…</div>
            )}
          </section>

          {bossData ? (
            <section className="lite-card lite-card-boss" aria-label="Boss 伤害">
              <header className="lite-card-head">
                <span><b className="lite-slash">//</b><Swords size={13} />R{bossData.roundNo} Boss 伤害</span>
                <button type="button" className="lite-link-btn" onClick={() => onJumpTab('boss')}>
                  查看详情<ChevronRight size={13} />
                </button>
              </header>
              {bossData.seatDmg.length > 0 && (
                <div className="lite-boss-bar-wrap">
                  <div className="lite-boss-bar">
                    {bossData.barSeats.map(item => {
                      const widthPct = bossData.bossMaxHp && bossData.bossMaxHp > 0
                        ? ((item.estimatedTotalDamage / bossData.bossMaxHp) * 100) * bossData.barScale
                        : (bossData.totalDmg > 0 ? (item.estimatedTotalDamage / bossData.totalDmg) * 100 : item.displayPct);
                      const isSelf = item.seat === report.self;
                      const seatColor = resolveSeatChartColor(chart, item.seat, isSelf);
                      const dmgText = item.isProportionalSplit
                        ? formatTelemetryTotal(item.estimatedTotalDamage)
                        : item.residualKind === 'exact' && item.residualValue !== null
                          ? `≈${formatTelemetryTotal(item.residualValue)}`
                          : item.effectiveDamage > 0
                            ? `${item.isLowerBound ? '≥' : ''}${formatTelemetryTotal(item.effectiveDamage)}`
                            : (item.flooredBossHpPct !== null && item.flooredBossHpPct > 0 ? `≥${item.flooredBossHpPct}%` : '0');
                      const pctLabel = item.isProportionalSplit && item.estimatedFlooredBossHpPct !== null
                        ? `${item.estimatedFlooredBossHpPct}%`
                        : `${item.isLowerBound ? '≥' : ''}${item.displayPct}%`;
                      return (
                        <div
                          key={item.seat}
                          style={{
                            position: 'relative',
                            width: `${Math.max(2, widthPct)}%`,
                            background: seatColor,
                            overflow: 'hidden',
                          }}
                          title={`${seatDisplayText(item.seat, report)} ${dmgText} (${pctLabel})`}
                        />
                      );
                    })}
                    {bossData.unattributedHp > 0 && bossData.bossMaxHp && bossData.unattributedWidthPct > 0 && (
                      <div
                        data-kind="unattributed"
                        style={{
                          width: `${Math.max(2, bossData.unattributedWidthPct)}%`,
                          background: 'repeating-linear-gradient(-45deg, rgba(148, 163, 184, 0.28) 0 4px, rgba(148, 163, 184, 0.1) 4px 8px)',
                        }}
                        title={
                          bossData.halfFieldSummary
                          && bossData.halfFieldSummary.otherGroupSeats.length >= 2
                          && bossData.halfFieldSummary.otherGroupResidual > 0
                          && bossData.unattributedHp <= bossData.halfFieldSummary.otherGroupResidual + 1
                            ? `${bossData.halfFieldSummary.otherGroupSeats.join('·')}席待拆余血 ${formatTelemetryTotal(bossData.unattributedHp)}`
                            : `未归因余血 ${formatTelemetryTotal(bossData.unattributedHp)}`
                        }
                      />
                    )}
                  </div>
                  <div className="lite-boss-legend">
                    {bossData.seatDmg.map(item => {
                      const isSelf = item.seat === report.self;
                      const seatColor = resolveSeatChartColor(chart, item.seat, isSelf);
                      const dmgText = item.isProportionalSplit
                        ? formatTelemetryTotal(item.estimatedTotalDamage)
                        : item.residualKind === 'exact' && item.residualValue !== null
                          ? `≈${formatTelemetryTotal(item.residualValue)}`
                          : item.effectiveDamage > 0
                            ? `${item.isLowerBound ? '≥' : ''}${formatTelemetryTotal(item.effectiveDamage)}`
                            : item.residualKind === 'cap' && item.residualValue !== null
                              ? `≤${formatTelemetryTotal(item.residualValue)}`
                              : (item.flooredBossHpPct !== null && item.flooredBossHpPct > 0 ? `≥${item.flooredBossHpPct}%` : '0');
                      const capPct = !item.isProportionalSplit && item.residualKind === 'cap' && item.residualValue !== null && item.residualValue > 0 && bossData.bossMaxHp
                        ? computeFlooredBossHpPct(item.residualValue, bossData.bossMaxHp)
                        : null;
                      const pctText = item.isProportionalSplit && item.estimatedFlooredBossHpPct !== null
                        ? `${item.estimatedFlooredBossHpPct}%`
                        : item.effectiveDamage > 0 && bossData.bossMaxHp
                          ? `${item.isLowerBound ? '≥' : ''}${item.displayPct}%`
                          : capPct !== null
                            ? `≤${capPct}%`
                            : null;
                      const below20 = !solo && item.estimatedTotalDamage > 0 && (item.estimatedFlooredBossHpPct ?? item.displayPct) > 0 && (item.estimatedFlooredBossHpPct ?? item.displayPct) < 20;
                      return (
                        <span key={item.seat} data-self={isSelf} title={`${seatDisplayText(item.seat, report)} ${dmgText}${pctText ? ` (${pctText})` : ''}`}>
                          <i className="lite-boss-dot" style={{ background: seatColor }} aria-hidden="true" />
                          <em className="lite-boss-name">{seatDisplayText(item.seat, report)}</em>
                          <b>{dmgText}</b>
                          {pctText && (
                            <small style={{ color: below20 ? '#f59e0b' : 'var(--lite-muted)', fontFamily: 'var(--font-mono)' }}>
                              {pctText}
                            </small>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="lite-dps-list">
                {bossData.topOps.map((op, i) => {
                  const opColor = solo
                    ? chart.series[i % chart.series.length]
                    : resolveSeatChartColor(chart, op.seat, op.seat === report.self);
                  return (
                    <div key={op.key} className="lite-dps-row">
                      <span className="lite-dps-rank">{i + 1}</span>
                      <CompactOperatorBadge name={op.name} charId={op.charId} size={22} />
                      <span className="lite-dps-name">{op.name}</span>
                      <div className="lite-dps-track">
                        <div
                          style={{
                            width: `${Math.max(4, (op.damage / maxBossOpDmg) * 100)}%`,
                            background: opColor,
                          }}
                        />
                      </div>
                      <b className="lite-dps-val">{formatTelemetryTotal(op.damage)}</b>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : (
            <section className="lite-card" aria-label="本波伤害 Top 5">
              <header className="lite-card-head">
                <span><b className="lite-slash">//</b><Flame size={13} />本波伤害 Top 5</span>
                <button type="button" className="lite-link-btn" onClick={() => onJumpTab('telemetry')}>
                  全部伤害<ChevronRight size={13} />
                </button>
              </header>
              {topDpsOps.length > 0 ? (
                <div className="lite-dps-list">
                  {topDpsOps.map((op, i) => {
                    const barColor = !solo && op.seat
                      ? resolveSeatChartColor(chart, op.seat, op.seat === report.self)
                      : chart.series[i % chart.series.length];
                    return (
                      <div key={`${op.seat ?? 0}:${op.charId}`} className="lite-dps-row">
                        <span className="lite-dps-rank">{i + 1}</span>
                        <CompactOperatorBadge name={op.name} charId={op.charId} size={22} />
                        <span className="lite-dps-name">{op.name}</span>
                        <div className="lite-dps-track">
                          <div style={{ width: `${Math.max(4, (op.totalDamage / maxDpsDmg) * 100)}%`, background: barColor }} />
                        </div>
                        <span className="lite-dps-nums">
                          <b>{formatTelemetryTotal(op.totalDamage)}</b>
                          {(op.activeDps ?? op.spanDps) !== null && (
                            <small>{formatTelemetryRate(op.activeDps ?? op.spanDps)}</small>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="lite-empty-inline">开战后自动统计干员伤害与秒伤，Boss 战自动切为 Boss 伤害排行。</div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
