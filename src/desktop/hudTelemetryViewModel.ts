// 青逝痕 Tenkinoko 制作
import {
  REPORT_SEATS,
  defaultBossRound,
  groupEnemyOutcomes,
  hasBossDamage,
  ownLeakKinds,
  reportBossRounds,
  reportLeader,
  roundMetrics,
  seatOutcomeCounts,
  type ReportRoundFilter,
  type BattleReport,
  type BattleRound,
  type EnemyOutcome,
  type ReportSeat,
} from './battleReportData';
import { isSeatEliminatedInRound, recordedTotal, type LaneMetric } from './battleRoundOutcome';
import { isArchivedBattleReport, type HudScale } from './battleReports';
import { isNonOperatorEnvRow, isSoloMode, type CombatTelemetrySnapshot, type EnemyPoolTelemetry } from './combatTelemetry';
import type { DeckPoolAlertItem } from './deckPoolAlerts';
import type { CompanionCalibration } from './shopOverlayGeometry';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import { ALL_CORE_COVENANT_NAMES, type MetaCompGuide } from '../data/strongholdData';
import {
  formatModuleBadgeLabel,
  resolveUniequipModule,
  type OperatorModuleCode,
} from '../data/uniequipModuleMap';
import {
  BOND_ID_TO_COVENANT,
  computeSeatCovenants,
  selectCovenantIntentions,
  formatCovenantChipLabel,
  mapBondIdToCovenant,
  normalizeOperatorName,
  visibleSeatCovenants,
  type SeatCovenantStatus,
} from './covenantBonds';
import type { DesktopThemeId } from './desktopTheme';
import { metaCompGuideToWorkshopLineup, type WorkshopLineup } from './lineupWorkshopModel';
import { getThemeChartPalette, resolveSeatChartColor } from './prtsChartKit';
import {
  computeBossAttribution,
  computeFlooredBossHpPct,
  mergeProtocolBossOperatorRows,
  type BossHalfFieldSummary,
  type BossSeatSourceKind,
  type RawOfficialOpHit,
} from './bossAttribution';

export { mergeProtocolBossOperatorRows, type RawOfficialOpHit };

type LaneQuality = NonNullable<LaneMetric>['quality'];

export const HUD_COLLAPSED_BAR_HEIGHT = 30;
export const HUD_COLLAPSED_WINDOW_HEIGHT = 36;

export const HUD_SCALE_SPECS: Record<HudScale, { label: string; width: number; height: number; ratio: number }> = {
  sm: { label: '小', width: 500, height: 248, ratio: 0.92 },
  md: { label: '中', width: 580, height: 280, ratio: 1.0 },
  lg: { label: '大', width: 660, height: 316, ratio: 1.12 },
};

export const HUD_WAVE_ROW_MAX_ITEMS: Readonly<Record<HudScale, number>> = {
  sm: 3,
  md: 4,
  lg: 5,
};

export type HudMiniTone = 'boss' | 'leak-alert' | 'leak-safe' | 'intel' | 'idle';

export interface HudMiniSummarySegment {
  key: string;
  prefix?: string;
  value: string;
  suffix?: string;
  tone: 'danger' | 'gold' | 'white' | 'cyan' | 'green' | 'muted' | 'brand';
  shrink?: boolean;
}

export interface HudMiniSummary {
  stage: 'boss' | 'leak' | 'intel' | 'idle';
  tone: HudMiniTone;
  segments: HudMiniSummarySegment[];
}

export function formatHudCnNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 100_000_000) {
    const yi = Math.round((value / 100_000_000) * 10) / 10;
    return `${yi.toLocaleString('en-US', { maximumFractionDigits: 1 })}亿`;
  }
  if (value >= 10_000) {
    const wan = Math.round((value / 10_000) * 10) / 10;
    return `${wan.toLocaleString('en-US', { maximumFractionDigits: 1 })}万`;
  }
  return Math.round(value).toLocaleString('en-US');
}

function fmtMiniMmSs(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export interface SeatLeakCard {
  seat: number;
  label: string;
  isSelf: boolean;
  hp: number | undefined;
  shopLevel: number | null;
  elimRound: number | undefined;
  eliminated: boolean;
  leaked: number;
  leakQuality?: LaneQuality;
  leakKnown?: boolean;
  assistKnown?: boolean;
  escapeKnown?: boolean;
  assisted: number;
  covered: number;
  escaped: number;
  bonds: { shown: SeatCovenantStatus[]; hiddenCount: number; all: SeatCovenantStatus[] };
}

export interface BossTeamRow {
  rank: number;
  seat: number;
  label: string;
  isSelf: boolean;
  damage: number;
  dps: number | null;
  sharePct: number;
  bossHpPct: number | null;
  flooredBossHpPct?: number | null;
  displayPct: number;
  isLowerBound?: boolean;
  sourceKind: BossSeatSourceKind;
  residualKind?: 'exact' | 'cap' | null;
  residualValue?: number | null;
  eliminated?: boolean;
  elimRound?: number;
}

function seatLabel(seat: number, report?: BattleReport | null): string {
  const id = report?.names[seat]?.trim();
  return id || `${seat}号`;
}

export function collectRoundLeakedEnemies(row: BattleRound, report: BattleReport): EnemyOutcome[] {
  const list: EnemyOutcome[] = [];
  for (const e of row.uncoveredEnemies) list.push({ id: e.id, name: e.name, count: e.count, unitPower: e.unitPower });
  for (const e of row.assistEnemies) list.push({ id: e.id, name: e.name, count: e.count, unitPower: e.unitPower });
  if (list.length === 0) {
    for (const e of ownLeakKinds(row, report)) list.push(e);
  }
  if (list.length === 0 && !row.bossGroups) {
    for (const w of row.rows) {
      for (const e of w.enemies) {
        if (e.id && e.leaked && e.leaked > 0) {
          list.push({ id: e.id, name: e.name, count: e.leaked, unitPower: e.power });
        }
      }
    }
  }
  return groupEnemyOutcomes(list);
}

/**
 * 合并四席 Boss 实时总伤、10Hz 权威剩余血量、2v2 半场减法归因、官方干员榜与向下取整削血百分比，
 * 与战报面板及离线导出严格共用 bossAttribution.ts 同一数值口径。
 */
export function buildHudBossTeamData({
  parsed,
  bossRound,
  bossPool,
  bossLeader,
  bossElapsedSec,
  soloMode,
  selfSeat,
}: {
  parsed: BattleReport | null;
  bossRound: BattleRound | undefined;
  bossPool: EnemyPoolTelemetry['boss'];
  bossLeader: { id: string; name: string } | null;
  bossElapsedSec: number | null;
  soloMode: boolean;
  selfSeat: number | null;
}) {
  const attr = computeBossAttribution({
    report: parsed,
    round: bossRound,
    bossPool,
    solo: soloMode,
    selfSeat,
    normalizeOpName: raw => normalizeOperatorName(raw) || raw,
    resolveOwner: () => undefined,
  });

  const rankedSeats = [...attr.seats].sort((a, b) =>
    Number(a.eliminated) - Number(b.eliminated)
    || b.effectiveDamage - a.effectiveDamage
    || a.seat - b.seat,
  );
  const rows: BossTeamRow[] = rankedSeats.map((s, idx) => {
    const dps = !s.eliminated && s.effectiveDamage > 0 && bossElapsedSec && bossElapsedSec > 0
      ? s.effectiveDamage / bossElapsedSec
      : null;
    return {
      rank: idx + 1,
      seat: s.seat,
      label: parsed ? seatLabel(s.seat, parsed) : `${s.seat}P`,
      isSelf: s.isSelf,
      damage: s.effectiveDamage,
      dps,
      sharePct: s.teamSharePct,
      bossHpPct: s.bossHpPct,
      flooredBossHpPct: s.flooredBossHpPct,
      displayPct: s.displayPct,
      isLowerBound: s.isLowerBound,
      sourceKind: s.sourceKind,
      residualKind: s.residualKind,
      residualValue: s.residualValue,
      eliminated: s.eliminated,
      elimRound: s.elimRound,
    };
  });

  const bossMaxHp = attr.bossMaxHp;
  const teamTotal = attr.teamTotalDamage;
  const teamDps = teamTotal > 0 && bossElapsedSec && bossElapsedSec > 0 ? teamTotal / bossElapsedSec : null;
  const bossHp = attr.defeated
    ? 0
    : attr.hasAuthoritativeBossHp
      ? attr.bossRemainHp
      : bossMaxHp;
  const hpPct = attr.bossRemainPct;
  const observedPct = bossMaxHp && bossMaxHp > 0 && teamTotal > 0
    ? Math.min(100, Math.round((teamTotal * 100) / bossMaxHp))
    : 0;
  const estRemainPct = attr.defeated
    ? 0
    : hpPct !== null
      ? hpPct
      : bossMaxHp !== null && bossMaxHp > 0
        ? Math.max(4, 100 - observedPct)
        : null;
  const previewBoss = parsed?.preview.find(p => p.boss && (!bossRound || p.round === bossRound.number))
    ?? parsed?.preview.find(p => p.boss);
  const validPoolEnemyId = bossPool?.enemyId && /^enemy_/i.test(bossPool.enemyId) ? bossPool.enemyId : '';
  const bossEnemyId = validPoolEnemyId || bossLeader?.id || previewBoss?.id || bossPool?.enemyId || '';
  const poolBossName = bossPool?.name && bossPool.name !== '本局首领' && bossPool.name !== '首领单位'
    ? bossPool.name
    : '';
  const parsedBossName = typeof parsed?.boss === 'string' && parsed.boss && !/^(?:enemy_|boss_)/i.test(parsed.boss)
    ? parsed.boss
    : '';
  const bossName = poolBossName || bossLeader?.name || parsedBossName || previewBoss?.name || '本局首领';
  return {
    rows,
    teamTotal,
    teamDps,
    bossHp,
    bossMaxHp,
    hpPct,
    observedPct,
    estRemainPct,
    defeated: attr.defeated,
    hasServerTotals: attr.hasServerTotals,
    selfUplinkTotal: attr.selfUplinkTotal,
    countdownSec: attr.countdownSec,
    unattributedHp: attr.unattributedHp,
    halfFieldSummary: attr.halfFieldSummary as BossHalfFieldSummary | null,
    bossEnemyId,
    bossName,
  };
}

/** 主窗、悬浮条和左栏共用同一批分席数据。按回合结算，防止一回合的兜底抵消另一回合的漏怪。 */
export function buildSeatTelemetryMetrics(report: BattleReport, round: ReportRoundFilter, solo = isSoloMode(report.mode)) {
  const seats = solo ? ([1] as const) : REPORT_SEATS;
  const populated = solo ? [] : resolvePopulatedMultiSeats(report);
  const relevant = populated.length >= 2 ? populated : seats;
  const byRound = new Map(report.rounds.map(row => [row.number, row]));
  const last = Math.min(15, Math.max(report.current ?? 0, ...byRound.keys()));
  const numbers = round === 'all' ? Array.from({ length: last }, (_, i) => i + 1) : [round];
  const lanes = numbers.flatMap(n => {
    const row = byRound.get(n);
    return seats.filter(seat => !isSeatEliminatedInRound(report, seat, n)).map(seat => {
      const [leaks, assists] = roundMetrics(row, seat, report.self);
      const skipped = row?.assistsStatus === 'skipped' || row?.allPlayersLeaked;
      const raw = row?.uncoveredLeaks[seat];
      const settled = row?.uncoveredStatus === 'reported';
      let escaped: LaneMetric;
      if (skipped && raw === undefined) escaped = leaks;
      else if (settled || raw !== undefined || leaks?.value === 0) {
        const value = Math.min(leaks?.value ?? Infinity, raw ?? 0);
        escaped = { value, quality: !settled && value > 0 ? 'minimum' : undefined };
      }
      const limit = Math.max(0, (leaks?.value ?? 0) - (escaped?.value ?? 0));
      const covered = settled ? limit : row && limit ? Math.min(limit, seatOutcomeCounts(row, seat, report.self).covered) : 0;
      return { seat, leaks, assists: assists ?? (skipped ? { value: 0 } : undefined), escaped, covered };
    });
  });
  const totals = (entries: typeof lanes) => ({
    leaks: recordedTotal(entries.map(lane => lane.leaks)),
    assists: recordedTotal(entries.map(lane => lane.assists)),
    escaped: recordedTotal(entries.map(lane => lane.escaped)),
  });
  const cards = seats.map(seat => {
    const own = lanes.filter(lane => lane.seat === seat);
    return { seat, ...totals(own), covered: own.reduce((sum, lane) => sum + lane.covered, 0) };
  });
  const maxMetric = Math.max(1, ...cards.flatMap(c => [c.leaks?.value ?? 0, c.assists?.value ?? 0, c.covered + (c.escaped?.value ?? 0)]));
  // 空占位不能阻碍双人局确认零，缺少席位元数据的旧记录中已观测的数值仍需计入。
  const team = totals(lanes.filter(l => relevant.some(id => id === l.seat) || l.leaks?.value || l.assists?.value || l.escaped?.value));
  return { cards, maxMetric, team };
}

export function buildHudLeakData({
  parsed,
  leakCumulative,
  leakSelectedRound,
  soloMode,
  selfSeat,
}: {
  parsed: BattleReport | null;
  leakCumulative: boolean;
  leakSelectedRound: number;
  soloMode: boolean;
  selfSeat: number | null;
}) {
  if (!parsed) {
    return { cards: [] as SeatLeakCard[], enemies: [] as EnemyOutcome[], totalLeaks: 0, totalAssisted: 0, totalEscaped: 0 };
  }
  const { cards: stats, team } = buildSeatTelemetryMetrics(parsed, leakCumulative ? 'all' : leakSelectedRound, soloMode);
  const rawEnemies: EnemyOutcome[] = [];
  for (const r of parsed.rounds) {
    if (!leakCumulative && r.number !== leakSelectedRound) continue;
    const own = parsed.self;
    if (own !== null && r.selfLeaks !== null && (r.selfLeaks === 0 || (r.leaks[own] !== undefined && r.leaks[own] !== r.selfLeaks))) {
      // 本机结算与协防名单不一致时，怪种也按来源隔离；队友的兜底和净漏仍保留。
      rawEnemies.push(...ownLeakKinds(r, parsed), ...collectRoundLeakedEnemies({
        ...r, selfLeaks: null, selfLeakEnemies: null,
        assistEnemies: r.assistEnemies.filter(e => e.owner !== own),
        uncoveredEnemies: r.uncoveredEnemies.filter(e => e.owner !== own),
        rows: r.rows.filter(w => w.seat !== own),
      }, parsed));
    } else {
      rawEnemies.push(...collectRoundLeakedEnemies(r, parsed));
    }
  }

  const cards: SeatLeakCard[] = stats.map(({ seat, leaks, assists, covered, escaped }) => ({
    seat,
    label: seatLabel(seat, parsed),
    isSelf: seat === selfSeat,
    hp: parsed.hp[seat],
    shopLevel: Math.max(parsed.lineups[seat]?.shopLevel ?? 0, parsed.shopLevels?.[seat] ?? 0) || null,
    elimRound: parsed.eliminated[seat],
    eliminated: parsed.eliminated[seat] !== undefined,
    leaked: leaks?.value ?? 0,
    leakKnown: leaks !== undefined,
    assistKnown: assists !== undefined,
    escapeKnown: escaped !== undefined,
    leakQuality: leaks?.quality,
    assisted: assists?.value ?? 0,
    covered,
    escaped: escaped?.value ?? 0,
    bonds: visibleSeatCovenants(parsed.lineups[seat], parsed.deckPool, 3),
  }));
  return {
    cards,
    leaksKnown: team.leaks !== undefined,
    assistsKnown: team.assists !== undefined,
    escapesKnown: team.escaped !== undefined,
    enemies: groupEnemyOutcomes(rawEnemies).slice(0, 6),
    totalLeaks: team.leaks?.value ?? 0,
    totalAssisted: team.assists?.value ?? 0,
    totalEscaped: team.escaped?.value ?? 0,
  };
}

export interface HudMiniTrackedOp {
  name: string;
  remaining: number;
  oddsText?: string;
}

export interface HudMiniNextWave {
  round: number;
  enemies: Array<{ name: string; count: number | null; boss?: boolean }>;
}

/**
 * 构建折叠态 30px 单行迷你条的核心摘要，完整覆盖 Boss 战、多人漏兜、常规牌池/出怪与待机全部阶段。
 */
export function buildHudMiniSummary({
  hasReport,
  effectiveTab,
  isBossContext,
  soloMode,
  isLiteBrand,
  roundNo,
  liveShopLevel,
  selfSeat,
  selfHp,
  compTitle,
  bossRoundNo,
  bossElapsedSec,
  bossTeamData,
  topOp,
  telemetry,
  telemetryTeamTotal,
  leakData,
  leakCumulative,
  leakSelectedRound,
  trackedOps = [],
  poolAlerts,
  nextWave,
}: {
  hasReport: boolean;
  effectiveTab: 'intel' | 'leak' | 'dps';
  isBossContext: boolean;
  soloMode: boolean;
  isLiteBrand: boolean;
  roundNo: number;
  liveShopLevel: number | null;
  selfSeat: number | null;
  selfHp?: number;
  compTitle?: string;
  bossRoundNo: number;
  bossElapsedSec: number | null;
  bossTeamData: ReturnType<typeof buildHudBossTeamData>;
  topOp?: { name: string; damage: number; share: number } | null;
  telemetry?: CombatTelemetrySnapshot | null;
  telemetryTeamTotal?: number | null;
  leakData: Pick<ReturnType<typeof buildHudLeakData>, 'cards' | 'enemies' | 'totalLeaks' | 'totalAssisted' | 'totalEscaped'>
    & { escapesKnown?: boolean; assistsKnown?: boolean };
  leakCumulative: boolean;
  leakSelectedRound: number;
  trackedOps?: HudMiniTrackedOp[];
  poolAlerts?: DeckPoolAlertItem[];
  nextWave?: HudMiniNextWave | null;
}): HudMiniSummary {
  if (!hasReport) {
    const segments: HudMiniSummarySegment[] = [
      { key: 'brand', value: isLiteBrand ? 'LITE HUD' : 'PRTS HUD', tone: 'brand' },
      { key: 'wait', value: '等待对局信号', tone: 'muted' },
    ];
    if (compTitle?.trim()) {
      segments.push({ key: 'comp', prefix: '跟打', value: compTitle.trim(), tone: 'gold', shrink: true });
    }
    return { stage: 'idle', tone: 'idle', segments };
  }

  // 1. Boss 阶段：精准对齐效果图「BOSS 1,620万 | 总伤害 704.3万 | 00:38 | #1 玩家名 (43.1%)」
  if (effectiveTab === 'dps' || (isBossContext && effectiveTab !== 'leak')) {
    const segments: HudMiniSummarySegment[] = [];
    if (bossTeamData.defeated) {
      segments.push({ key: 'boss', value: 'BOSS 已击破', tone: 'green' });
    } else {
      const hpVal = bossTeamData.bossHp !== null && bossTeamData.bossHp > 0
        ? bossTeamData.bossHp
        : (bossTeamData.bossMaxHp ?? 0);
      segments.push({
        key: 'boss',
        value: hpVal > 0 ? `BOSS ${formatHudCnNumber(hpVal)}` : `R${String(bossRoundNo).padStart(2, '0')} BOSS`,
        tone: 'danger',
      });
    }

    const teleOps = (telemetry?.operators ?? [])
      .filter(o => o.totalDamage > 0 && !isNonOperatorEnvRow(o.charId, o.name))
      .sort((a, b) => b.totalDamage - a.totalDamage);
    const teleOpsSum = teleOps.reduce((sum, o) => sum + o.totalDamage, 0);
    const explicitTeleTotal = telemetryTeamTotal !== undefined && telemetryTeamTotal !== null
      && Number.isFinite(telemetryTeamTotal) && telemetryTeamTotal > 0
      ? telemetryTeamTotal
      : 0;
    const snapTeleTotal = telemetry && Number.isFinite(telemetry.teamTotalDamage) && telemetry.teamTotalDamage > 0
      ? telemetry.teamTotalDamage
      : 0;
    const liveTelemetryTotal = Math.max(explicitTeleTotal, snapTeleTotal, teleOpsSum);

    // 优先读取回合 Boss 团队总伤，其次实时遥测团队总伤；严禁回退拿单干员 topOp.damage 冒充全队总伤。
    const totalDmg = bossTeamData.teamTotal > 0
      ? bossTeamData.teamTotal
      : liveTelemetryTotal;
    segments.push({
      key: 'total',
      prefix: soloMode ? '输出' : '总伤害',
      value: formatHudCnNumber(totalDmg),
      tone: 'gold',
    });

    const elapsedText = fmtMiniMmSs(bossElapsedSec);
    segments.push({
      key: 'clock',
      value: elapsedText || `R${String(bossRoundNo).padStart(2, '0')}`,
      tone: 'white',
    });

    const formatShareSuffix = (pct: number): string | undefined => {
      if (!Number.isFinite(pct) || pct <= 0) return undefined;
      const formatted = pct.toFixed(1);
      return formatted === '0.0' ? undefined : `(${formatted}%)`;
    };
    const resolvedTopOp = topOp && topOp.damage > 0
      ? topOp
      : teleOps[0]
        ? { name: teleOps[0].name, damage: teleOps[0].totalDamage, share: teleOps[0].shareRatio }
        : null;

    if (soloMode && resolvedTopOp) {
      const pctVal = totalDmg > 0 ? (resolvedTopOp.damage * 100) / totalDmg : 0;
      segments.push({
        key: 'self',
        value: `#1 ${resolvedTopOp.name}`,
        suffix: formatShareSuffix(pctVal),
        tone: 'gold',
        shrink: true,
      });
    } else {
      const activeSeatRow = bossTeamData.rows.find(r => !r.eliminated && r.isSelf && (r.damage > 0 || r.displayPct > 0))
        ?? bossTeamData.rows.find(r => !r.eliminated && (r.damage > 0 || r.displayPct > 0));
      if (activeSeatRow) {
        const flooredPct = Number.isFinite(activeSeatRow.displayPct)
          ? Math.max(0, Math.min(100, Math.floor(activeSeatRow.displayPct)))
          : (computeFlooredBossHpPct(activeSeatRow.damage, bossTeamData.bossMaxHp) ?? 0);
        const pctSuffix = activeSeatRow.damage > 0 || flooredPct > 0
          ? `(${activeSeatRow.isLowerBound ? '≥' : ''}${flooredPct}%)`
          : undefined;
        segments.push({
          key: 'self',
          value: `#${activeSeatRow.rank} ${activeSeatRow.label}`,
          suffix: pctSuffix,
          tone: 'gold',
          shrink: true,
        });
      } else {
        const teleSeatDamage = new Map<number, number>();
        for (const op of teleOps) {
          if (op.seat !== null) {
            teleSeatDamage.set(op.seat, (teleSeatDamage.get(op.seat) ?? 0) + op.totalDamage);
          }
        }
        if (!soloMode && teleSeatDamage.size >= 2 && liveTelemetryTotal > 0) {
          const rankedSeats = [...teleSeatDamage.entries()]
            .sort((a, b) => b[1] - a[1] || a[0] - b[0])
            .map(([seat, damage], idx) => ({ seat, damage, rank: idx + 1 }));
          const chosen = (selfSeat !== null ? rankedSeats.find(s => s.seat === selfSeat) : undefined) ?? rankedSeats[0];
          const label = bossTeamData.rows.find(r => r.seat === chosen.seat)?.label ?? `${chosen.seat}号`;
          const pctVal = (chosen.damage * 100) / liveTelemetryTotal;
          segments.push({
            key: 'self',
            value: `#${chosen.rank} ${label}`,
            suffix: formatShareSuffix(pctVal),
            tone: 'gold',
            shrink: true,
          });
        } else if (resolvedTopOp) {
          const pctVal = liveTelemetryTotal > 0 ? (resolvedTopOp.damage * 100) / liveTelemetryTotal : 0;
          segments.push({
            key: 'self',
            value: `#1 ${resolvedTopOp.name}`,
            suffix: formatShareSuffix(pctVal),
            tone: 'gold',
            shrink: true,
          });
        } else {
          const fallbackRow = bossTeamData.rows.find(r => !r.eliminated && r.isSelf)
            ?? bossTeamData.rows.find(r => !r.eliminated)
            ?? bossTeamData.rows[0];
          if (fallbackRow) {
            segments.push({
              key: 'self',
              value: `#${fallbackRow.rank} ${fallbackRow.label}`,
              tone: 'gold',
              shrink: true,
            });
          }
        }
      }
    }

    return { stage: 'boss', tone: 'boss', segments };
  }

  // 2. 漏兜阶段（多人协作漏怪/协防/盟约监控）
  if (effectiveTab === 'leak' && !soloMode) {
    const hasAlert = leakData.totalEscaped > 0 || leakData.totalLeaks > 0;
    const roundBadge = leakCumulative
      ? `R1-${String(roundNo).padStart(2, '0')}`
      : `R${String(leakSelectedRound).padStart(2, '0')}`;
    const selfCard = leakData.cards.find(c => c.isSelf) ?? leakData.cards.find(c => c.seat === selfSeat) ?? leakData.cards[0];
    const segments: HudMiniSummarySegment[] = [
      {
        key: 'round',
        value: liveShopLevel ? `${roundBadge}·${liveShopLevel}本` : roundBadge,
        tone: hasAlert ? 'danger' : 'cyan',
      },
      leakData.totalEscaped > 0
        ? { key: 'leak', prefix: '逃', value: `${leakData.totalEscaped}`, suffix: `漏${leakData.totalLeaks}`, tone: 'danger' }
        : leakData.totalLeaks > 0
          ? { key: 'leak', prefix: '漏', value: `${leakData.totalLeaks}`, suffix: `兜${leakData.totalAssisted || (leakData.assistsKnown ? 0 : '—')}`, tone: 'gold' }
          : !leakData.escapesKnown
            ? { key: 'leak', value: leakData.totalAssisted > 0 ? `兜${leakData.totalAssisted}` : '待结算', tone: 'cyan' }
            : { key: 'leak', value: leakData.totalAssisted > 0 ? `零逃·兜${leakData.totalAssisted}` : '全员零逃', tone: 'green' },
    ];
    if (selfCard) {
      const hpPart = selfCard.hp !== undefined ? `♥${selfCard.hp}` : '';
      const selfStatus = selfCard.leaked > 0
        ? `漏${selfCard.leaked}`
        : selfCard.assisted > 0
          ? `兜${selfCard.assisted}`
          : selfCard.leakKnown ? '零漏' : '待结算';
      segments.push({
        key: 'self',
        value: [hpPart, selfStatus].filter(Boolean).join(' '),
        tone: 'white',
      });
      const topBonds = selfCard.bonds.shown.slice(0, 2).map(b => formatCovenantChipLabel(b, 'compact')).join(' · ');
      const topEnemy = leakData.enemies[0];
      if (topEnemy) {
        segments.push({
          key: 'focus',
          value: `${topEnemy.name}×${topEnemy.count}`,
          tone: 'gold',
          shrink: true,
        });
      } else if (topBonds) {
        segments.push({
          key: 'focus',
          value: topBonds,
          tone: 'gold',
          shrink: true,
        });
      }
    }
    return {
      stage: 'leak',
      tone: hasAlert ? 'leak-alert' : 'leak-safe',
      segments,
    };
  }

  // 3. 常规情报阶段（回合/本数 + 生命 + 库空/告急告警[充裕静默] + 下波出怪）
  const stageBadge = soloMode
    ? `SOLO·R${String(roundNo).padStart(2, '0')}`
    : `R${String(roundNo).padStart(2, '0')}${liveShopLevel ? `·${liveShopLevel}本` : ''}`;
  const segments: HudMiniSummarySegment[] = [
    { key: 'round', value: stageBadge, tone: 'brand' },
  ];

  const primaryPoolAlert = poolAlerts && poolAlerts.length > 0 ? poolAlerts[0] : null;
  const fallbackAlertOp = poolAlerts === undefined
    ? (trackedOps.find(op => op.remaining === 0) ?? trackedOps.find(op => op.remaining === 1))
    : undefined;

  if (primaryPoolAlert) {
    segments.push({
      key: 'pool',
      value: primaryPoolAlert.ribbonLabel,
      tone: primaryPoolAlert.severity === 'empty' ? 'danger' : 'gold',
    });
  } else if (fallbackAlertOp) {
    segments.push({
      key: 'pool',
      value: fallbackAlertOp.remaining === 0
        ? `✕ ${fallbackAlertOp.name} 库空`
        : `⚠ ${fallbackAlertOp.name} 告急(余1${fallbackAlertOp.oddsText ? ` · ${fallbackAlertOp.oddsText}` : ''})`,
      tone: fallbackAlertOp.remaining === 0 ? 'danger' : 'gold',
    });
  } else if (compTitle?.trim()) {
    segments.push({
      key: 'comp',
      value: compTitle.trim(),
      tone: 'gold',
      shrink: true,
    });
  }

  if (selfHp !== undefined && Number.isFinite(selfHp)) {
    segments.push({
      key: 'hp',
      value: `♥${selfHp}`,
      tone: 'white',
    });
  }

  if (nextWave && nextWave.enemies.length > 0) {
    const lead = nextWave.enemies[0];
    const isBossEnemy = Boolean(lead.boss);
    segments.push({
      key: 'wave',
      prefix: `R${String(nextWave.round).padStart(2, '0')}`,
      value: lead.count ? `${lead.name}×${lead.count}` : lead.name,
      tone: isBossEnemy ? 'danger' : 'muted',
      shrink: true,
    });
  }

  return { stage: 'intel', tone: 'intel', segments };
}

export interface HudWaveItem {
  id: string;
  name: string;
  count: number | null;
  boss?: true;
}

export interface HudWaveRound {
  round: number;
  enemies: HudWaveItem[];
}

export interface HudWaveDisplayRow {
  key: string;
  kind: 'near';
  round: number;
  badgeText: string;
  isBossWave: boolean;
  isCurrent: boolean;
  wrapAll: boolean;
  maxItems: number;
  enemies: HudWaveItem[];
}

export interface HudWaveBossLeader {
  round?: number;
  id: string;
  name: string;
  portraitId?: string;
}

export function resolveHudChosenWaveRound({
  waveRounds,
  currentRound,
  isSettled,
}: {
  waveRounds: readonly number[];
  currentRound: number;
  isSettled: boolean;
}): number {
  const roundSet = new Set(waveRounds);
  if (isSettled && roundSet.has(currentRound + 1)) return currentRound + 1;
  if (roundSet.has(currentRound)) return currentRound;
  return waveRounds.find(r => r >= currentRound) ?? currentRound;
}

export function buildHudWavePlan(params: {
  allWaveRounds: HudWaveRound[];
  chosenRound: number;
  roundNo: number;
  scale: HudScale;
  hasGuideBanner: boolean;
  trackedOpCount: number;
  bossRounds?: number[];
  primaryLeader?: HudWaveBossLeader | null;
  hiddenLeader?: HudWaveBossLeader | null;
  leader14?: { id: string; name: string } | null;
  leader15?: { id: string; name: string; portraitId?: string } | null;
}): {
  enrichedWaves: HudWaveRound[];
  displayRows: HudWaveDisplayRow[];
  isEndgameExpanded: boolean;
} {
  const {
    allWaveRounds,
    chosenRound,
    roundNo,
    scale,
    hasGuideBanner,
    trackedOpCount,
    bossRounds,
    primaryLeader,
    hiddenLeader,
    leader14,
    leader15,
  } = params;

  const resolvedBossRounds = bossRounds && bossRounds.length > 0 ? bossRounds : [14, 15];
  const primaryBossRound = primaryLeader?.round ?? resolvedBossRounds[0] ?? 14;
  const primaryBoss: HudWaveBossLeader | null = primaryLeader ?? leader14 ?? null;
  const hiddenBossRound = hiddenLeader?.round ?? (resolvedBossRounds.length > 1 ? resolvedBossRounds[1] : null);
  const hiddenBoss: HudWaveBossLeader | null = resolvedBossRounds.length > 1 ? (hiddenLeader ?? leader15 ?? null) : null;
  const bossRoundSet = new Set(resolvedBossRounds);

  if (allWaveRounds.length === 0 && !primaryBoss && !hiddenBoss) {
    return { enrichedWaves: [], displayRows: [], isEndgameExpanded: false };
  }

  const byRound = new Map<number, HudWaveItem[]>();
  for (const w of allWaveRounds) {
    byRound.set(w.round, w.enemies.map(e => ({ ...e })));
  }

  if (primaryBoss) {
    const pid = primaryBoss.portraitId || primaryBoss.id;
    const rows = byRound.get(primaryBossRound) ?? [];
    const hasBoss = rows.some(e => e.id === pid || e.id === primaryBoss.id || e.name === primaryBoss.name);
    if (!hasBoss) {
      rows.unshift({ id: pid, name: primaryBoss.name, count: 1, boss: true });
    } else {
      for (const e of rows) {
        if (e.id === pid || e.id === primaryBoss.id || e.name === primaryBoss.name) e.boss = true;
      }
    }
    byRound.set(primaryBossRound, rows);
  }

  if (hiddenBoss && hiddenBossRound !== null) {
    const pid = hiddenBoss.portraitId || hiddenBoss.id;
    const rows = byRound.get(hiddenBossRound) ?? [];
    const hasBoss = rows.some(e => e.id === pid || e.id === hiddenBoss.id || e.name === hiddenBoss.name);
    if (!hasBoss) {
      rows.unshift({ id: pid, name: hiddenBoss.name, count: 1, boss: true });
    } else {
      for (const e of rows) {
        if (e.id === pid || e.id === hiddenBoss.id || e.name === hiddenBoss.name) e.boss = true;
      }
    }
    byRound.set(hiddenBossRound, rows);
  }

  const enrichedWaves: HudWaveRound[] = [...byRound.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, enemies]) => ({
      round,
      enemies: [...enemies].sort(
        (a, b) => Number(Boolean(b.boss)) - Number(Boolean(a.boss)) || (b.count ?? 0) - (a.count ?? 0),
      ),
    }));

  const upcoming = enrichedWaves.filter(w => w.round >= chosenRound);
  const activeUpcoming = upcoming.length > 0 ? upcoming : enrichedWaves.slice(-2);

  const rowMaxItems = HUD_WAVE_ROW_MAX_ITEMS[scale] ?? HUD_WAVE_ROW_MAX_ITEMS.md;

  // 残局态（仅剩 ≤ 2 波）：仅当单波且上方有留白时允许适度折行（最多约 2 行），其余单行防滚轮
  if (activeUpcoming.length <= 2) {
    const allowWrap = activeUpcoming.length === 1 && (!hasGuideBanner || trackedOpCount <= 2);
    const wrapMaxItems = scale === 'sm' ? 6 : 8;
    const displayRows: HudWaveDisplayRow[] = activeUpcoming.map((w, idx) => {
      const isBossWave = bossRoundSet.has(w.round) || w.enemies.some(e => e.boss);
      const isCurrent = w.round === roundNo;
      const prefix = idx === 0 ? (w.round > roundNo ? '下R' : '本R') : '预R';
      return {
        key: `endgame-${w.round}`,
        kind: 'near',
        round: w.round,
        badgeText: `${prefix}${String(w.round).padStart(2, '0')}`,
        isBossWave,
        isCurrent,
        wrapAll: allowWrap,
        maxItems: allowWrap ? wrapMaxItems : rowMaxItems,
        enemies: w.enemies,
      };
    });
    return { enrichedWaves, displayRows, isEndgameExpanded: allowWrap };
  }

  // 常规道中态：上方存在跟打条+牌池，或小窗牌池满载(>2)时固定 2 近波；其余情况展示近 3 波
  const compactMidBudget = (hasGuideBanner && trackedOpCount > 0) || (scale === 'sm' && trackedOpCount > 2);
  const nearBudget = compactMidBudget ? 2 : 3;

  const nearWaves = activeUpcoming.slice(0, nearBudget);
  const displayRows: HudWaveDisplayRow[] = nearWaves.map((w, idx) => {
    const isBossWave = bossRoundSet.has(w.round) || w.enemies.some(e => e.boss);
    const isCurrent = w.round === roundNo;
    const prefix = idx === 0 ? (w.round > roundNo ? '下R' : '本R') : '预R';
    return {
      key: `near-${w.round}`,
      kind: 'near',
      round: w.round,
      badgeText: `${prefix}${String(w.round).padStart(2, '0')}`,
      isBossWave,
      isCurrent,
      wrapAll: false,
      maxItems: rowMaxItems,
      enemies: w.enemies,
    };
  });

  return { enrichedWaves, displayRows, isEndgameExpanded: false };
}

export function isHudPointInsideRect(
  clientX: number,
  clientY: number,
  rect: { left: number; right: number; top: number; bottom: number; width: number; height: number } | null | undefined,
  pad = 1,
): boolean {
  if (!rect || rect.width <= 0 || rect.height <= 0 || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return false;
  }
  return clientX >= rect.left - pad
    && clientX <= rect.right + pad
    && clientY >= rect.top - pad
    && clientY <= rect.bottom + pad;
}

export function resolveHudLegacySyncLockTransition(params: {
  nextLocked: boolean;
  autoPassthrough: boolean;
  manualLocked: boolean;
  inFlightAutoLockCount: number;
  confirmedAutoLockOnMain?: boolean;
}): {
  action: 'keep' | 'reassert-auto-lock' | 'promote-manual-lock' | 'clear-manual-lock' | 'enter-manual-lock';
  manualLocked: boolean;
  autoPassthrough: boolean;
} {
  if (params.inFlightAutoLockCount > 0) {
    return { action: 'keep', manualLocked: params.manualLocked, autoPassthrough: params.autoPassthrough };
  }
  if (!params.nextLocked && params.autoPassthrough && !params.manualLocked) {
    if (params.confirmedAutoLockOnMain === false) {
      return { action: 'reassert-auto-lock', manualLocked: false, autoPassthrough: true };
    }
    return { action: 'promote-manual-lock', manualLocked: true, autoPassthrough: false };
  }
  if (!params.nextLocked && params.manualLocked) {
    return { action: 'clear-manual-lock', manualLocked: false, autoPassthrough: false };
  }
  if (params.nextLocked && !params.autoPassthrough && !params.manualLocked) {
    return { action: 'enter-manual-lock', manualLocked: true, autoPassthrough: false };
  }
  return { action: 'keep', manualLocked: params.manualLocked, autoPassthrough: params.autoPassthrough };
}

// ============================================================================
// HUD 2.0 Left 4-Teammate Phase-Aware Companion Overlay ViewModel
// ============================================================================

export type HudDockPosition = 'center' | 'right' | 'left';
export type HudLeftCompanionMode = 'auto' | 'bonds' | 'leak' | 'dps' | 'off';
export type HudLeftCompanionStyle = 'minimal' | 'frosted';
export type HudCompanionSortMode = 'seat' | 'hp_ko_sink';
export type HudEffectiveCompanionView = 'bonds' | 'leak' | 'dps' | 'off';

export interface HudCompanionBondChip {
  name: string;
  shortName: string;
  count: number;
  opCount?: number;
  stacks?: number;
  baseStacks?: number;
  tempStacks?: number;
  threshold?: number;
  slug: string | null;
  clash: boolean;
  intent?: boolean;
}

export const HUD_BOSS_BELOW_THRESHOLD_TEXT = '伤害未能达到触发要求';

/** 左框伴生条策略家名称去后缀，仅保留纯净策略家名（保留如「伊奥莱塔·罗素」等含中点人名）。 */
export function stripStrategistOverlaySuffix(raw?: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  if (trimmed === '盟约·辅助干员') return 'Pith';
  const unquoted = trimmed.replace(/^[“”"'「」『』]+/, '');
  if (/^伊奥莱塔[·・]罗素/.test(unquoted)) return '伊奥莱塔·罗素';
  const head = unquoted.split(/[·・]/)[0]?.replace(/[“”"'「」『』]+$/g, '').trim() ?? '';
  const base = head || trimmed.replace(/[“”"'「」『』]+/g, '').trim();
  if (/^mechanist$/i.test(base)) return 'Mech';
  if (/^stormeye$/i.test(base)) return 'Storm';
  return base;
}

/**
 * 统一口径：首领战中存活且尚未上报任何伤害的队友（如未达到服务端播报门槛或未进官方 Top-3），
 * 不得误导性地显示 "0 · 0%"，应统一提示「伤害未能达到触发要求」。
 */
export function isBossSeatBelowThreshold({
  ko,
  damage,
  teamTotal,
  bossStatus,
  isBossActive = false,
}: {
  ko?: boolean;
  damage: number;
  teamTotal: number;
  bossStatus?: string | null;
  isBossActive?: boolean;
}): boolean {
  if (ko || damage > 0) return false;
  if (teamTotal > 0) return true;
  const status = (bossStatus ?? '').toLowerCase();
  return status === 'combat' || status === 'settlement' || isBossActive;
}

export interface HudCompanionSeatRow {
  seat: number;
  label: string;
  isSelf: boolean;
  hp: number | null;
  ko: boolean;
  elimRound?: number;
  shopLevel: number | null;
  winStreak?: number;
  strategist?: string;
  deployedCount?: number;
  benchCount?: number;
  goldenCount?: number;
  bonds: HudCompanionBondChip[];
  intentBonds?: HudCompanionBondChip[];
  leaked: number;
  assisted: number;
  roundLeaked?: number;
  roundAssisted?: number;
  roundLeakKnown?: boolean;
  roundAssistKnown?: boolean;
  covered: number;
  escaped: number;
  damage: number;
  damageText: string;
  sharePct: number;
  bossHpPct?: number | null;
  below20Pct?: boolean;
  isLowerBound?: boolean;
  residualKind?: 'exact' | 'cap' | null;
  residualValue?: number | null;
  capBossHpPct?: number | null;
  dps: number | null;
  bossBelowThreshold?: boolean;
  prepReady?: PrepReadySeatBadge | null;
  color: string;
}

export interface HudCompanionOverlayPayload {
  visible: boolean;
  view: HudEffectiveCompanionView;
  mode: HudLeftCompanionMode;
  style: HudLeftCompanionStyle;
  themeId: DesktopThemeId;
  sortMode: HudCompanionSortMode;
  round: number;
  prepReadySummary?: {
    readyCount: number;
    aliveCount: number;
    soloBottleneckSeat: ReportSeat | null;
  } | null;
  /** Keep the native grid for calibration even when the live labels are switched off. */
  portraitSlots?: number;
  rows: HudCompanionSeatRow[];
  calibration?: CompanionCalibration;
  lockVisible?: boolean;
}

const CORE_COVENANT_SET: ReadonlySet<string> = new Set<string>([
  ...ALL_CORE_COVENANT_NAMES,
  '拉特兰',
]);

const COVENANT_NAME_TO_BOND_SLUG: Readonly<Record<string, string>> = (() => {
  const map: Record<string, string> = {};
  for (const [bondId, covName] of Object.entries(BOND_ID_TO_COVENANT)) {
    const slug = bondId.replace(/Ship$/i, '').toLowerCase();
    if (covName && slug) {
      map[covName] = slug;
    }
  }
  map['拉特兰'] = 'laterano';
  return map;
})();

/**
 * 独立纯函数：将 4 席伴生条行序对齐游戏原生左侧 4 头像排序。
 * - 'seat'（默认）：按 seat 升序（1..4）固定席位序；
 * - 'hp_ko_sink'：未淘汰优先（ko=true 沉底）、同存活状态按 hp 降序、同血量按 seat 升序。
 */
export function sortCompanionSeatsToMatchNativeHud<
  T extends { seat: number; hp?: number | null; ko?: boolean },
>(
  seats: readonly T[],
  sortMode: HudCompanionSortMode = 'seat',
): T[] {
  const copy = [...seats];
  if (sortMode === 'hp_ko_sink') {
    return copy.sort((a, b) => {
      const aKo = Boolean(a.ko);
      const bKo = Boolean(b.ko);
      if (aKo !== bKo) return aKo ? 1 : -1;
      const aHp = typeof a.hp === 'number' && Number.isFinite(a.hp) ? a.hp : -1;
      const bHp = typeof b.hp === 'number' && Number.isFinite(b.hp) ? b.hp : -1;
      if (bHp !== aHp) return bHp - aHp;
      return a.seat - b.seat;
    });
  }
  return copy.sort((a, b) => a.seat - b.seat);
}

const COVENANT_NAMES_BY_LENGTH = Object.keys(COVENANT_NAME_TO_BOND_SLUG)
  .sort((a, b) => b.length - a.length);

/**
 * 将中文盟约名（或官方 bondId / 带人数前缀或括号标注如 "3炎 (刚需)"、"6维多利亚（核心）"）精确映射为 /assets/bonds/<slug>.png 图标名。
 */
export function resolveCovenantBondSlug(covenantName: string): string | null {
  if (typeof covenantName !== 'string') return null;
  const trimmed = covenantName.trim();
  if (!trimmed) return null;
  if (Object.hasOwn(COVENANT_NAME_TO_BOND_SLUG, trimmed)) {
    return COVENANT_NAME_TO_BOND_SLUG[trimmed];
  }
  const fromBondId = mapBondIdToCovenant(trimmed);
  if (fromBondId && Object.hasOwn(COVENANT_NAME_TO_BOND_SLUG, fromBondId)) {
    return COVENANT_NAME_TO_BOND_SLUG[fromBondId];
  }
  const stripped = trimmed
    .replace(/^\d+\s*/, '')
    .replace(/(?:\s*[（(][^）)]*[）)])+\s*$/u, '')
    .replace(/\s*\d+\s*$/, '')
    .trim();
  if (stripped && Object.hasOwn(COVENANT_NAME_TO_BOND_SLUG, stripped)) {
    return COVENANT_NAME_TO_BOND_SLUG[stripped];
  }
  for (const name of COVENANT_NAMES_BY_LENGTH) {
    if (stripped.startsWith(name) || trimmed.includes(name)) {
      return COVENANT_NAME_TO_BOND_SLUG[name];
    }
  }
  return null;
}

export function resolvePopulatedMultiSeats(parsed: BattleReport): ReportSeat[] {
  const populated = new Set<ReportSeat>();
  for (const seat of REPORT_SEATS) {
    if (
      parsed.names[seat]?.trim()
      || parsed.hp[seat] !== undefined
      || parsed.eliminated[seat] !== undefined
      || parsed.lineups[seat]
      || (parsed.shopLevels?.[seat] !== undefined && parsed.shopLevels[seat]! > 0)
      || parsed.playerGameStates?.[seat] !== undefined
      || (parsed.playerConnStates?.[seat] !== undefined && parsed.playerConnStates[seat]! > 0)
      || parsed.streaks?.[seat] !== undefined
    ) {
      populated.add(seat);
    }
  }
  for (const r of parsed.rounds) {
    for (const seat of REPORT_SEATS) {
      if (
        (r.leaks[seat] ?? 0) > 0
        || (r.assists[seat] ?? 0) > 0
        || (r.bossDamage[seat] ?? 0) > 0
        || (r.bossUplink[seat] ?? 0) > 0
        || (r.bossPercent[seat] ?? 0) > 0
      ) {
        populated.add(seat);
      }
    }
  }
  return REPORT_SEATS.filter(seat => populated.has(seat));
}

/**
 * 优先直读服务端官方实时连胜 `parsed.streaks[seat]`；
 * 仅在历史旧战报缺失 `streaks` 字段时，回退逐回合漏怪真值推导当前连续零漏防回合数。
 */
export function computeSeatWinStreak(parsed: BattleReport | null | undefined, seat: number): number {
  if (!parsed) return 0;
  const elimRound = parsed.eliminated[seat];
  const hpRaw = parsed.hp[seat];
  if (elimRound !== undefined || (hpRaw !== undefined && hpRaw <= 0)) return 0;
  const officialStreak = parsed.streaks?.[seat];
  if (typeof officialStreak === 'number' && Number.isFinite(officialStreak) && officialStreak >= 0) {
    return Math.trunc(officialStreak);
  }
  if (parsed.rounds.length === 0) return 0;
  const currentNo = parsed.current ?? parsed.rounds.at(-1)?.number ?? 0;
  const livePhase = (parsed.livePhase ?? '').toLowerCase();
  const sorted = [...parsed.rounds].sort((a, b) => a.number - b.number);
  let streak = 0;
  for (const r of sorted) {
    const isCurrent = r.number === currentNo;
    const roundPhase = (r.phase ?? '').toLowerCase();
    const roundSettled = !isCurrent
      || r.leaksStatus === 'reported'
      || r.assistsStatus === 'reported'
      || r.assistsStatus === 'skipped'
      || r.allPlayersLeaked
      || r.bossEnded
      || livePhase === 'assist'
      || livePhase === 'settle'
      || roundPhase === 'assist'
      || roundPhase === 'settle';
    const [lk] = roundMetrics(r, seat, parsed.self);
    const leaked = lk?.value ?? r.leaks[seat];
    if (typeof leaked === 'number' && leaked > 0) {
      streak = 0;
    } else if (roundSettled && (leaked === 0 || (leaked === undefined && r.leaksStatus === 'reported'))) {
      streak += 1;
    } else if (!isCurrent && leaked === undefined) {
      if ((r.hpCosts[seat] ?? 0) > 0 || r.allPlayersLeaked) {
        streak = 0;
      } else {
        streak += 1;
      }
    }
  }
  return streak;
}

/**
 * 将连胜数映射为 5 档头像边框视觉阶梯：
 * 0 (<2连胜 素银) | 1 (2连胜 冰青) | 2 (3-4连胜 电蓝) | 3 (5-6连胜 耀金) | 4 (7+连胜 炽焰流光)
 */
export function resolveWinStreakTier(winStreak: number): 0 | 1 | 2 | 3 | 4 {
  const n = Number.isFinite(winStreak) ? Math.trunc(winStreak) : 0;
  if (n >= 7) return 4;
  if (n >= 5) return 3;
  if (n >= 3) return 2;
  if (n >= 2) return 1;
  return 0;
}

/**
 * 构建 PC/穿透窗左侧 4 队友阶段伴生条同源数据模型。
 * 严格复用 buildHudLeakData / buildHudBossTeamData / visibleSeatCovenants / formatHudCnNumber，
 * 确保与 HUD 面板及离线导出战报 100% 数值一致。
 */
export function buildHudCompanionOverlayData({
  parsed,
  mode = 'auto',
  style = 'minimal',
  themeId = 'closure',
  sortMode = 'seat',
  calibration,
  lockVisible,
}: {
  parsed: BattleReport | null | undefined;
  mode?: HudLeftCompanionMode;
  style?: HudLeftCompanionStyle;
  themeId?: DesktopThemeId;
  sortMode?: HudCompanionSortMode;
  calibration?: CompanionCalibration;
  lockVisible?: boolean;
}): HudCompanionOverlayPayload {
  const roundNo = parsed?.current || parsed?.rounds.at(-1)?.number || 1;
  const activeSeats = parsed ? resolvePopulatedMultiSeats(parsed) : [];
  const currentRoundRow = parsed?.rounds.find(r => r.number === roundNo);
  const latestRoundRow = parsed?.rounds.at(-1);
  const livePhase = (parsed?.livePhase ?? '').toLowerCase();
  const currentRoundPhase = (currentRoundRow?.phase ?? '').toLowerCase();
  const latestRoundPhase = (latestRoundRow?.phase ?? '').toLowerCase();
  const isTerminalOrIdlePhase =
    livePhase === 'end'
    || livePhase === 'idle'
    || livePhase === 'lobby'
    || currentRoundPhase === 'end'
    || latestRoundPhase === 'end';
  const allActiveSeatsEliminated = Boolean(parsed)
    && activeSeats.length >= 2
    && activeSeats.every(s => parsed!.eliminated[s] !== undefined || parsed!.hp[s] === 0);
  if (
    !parsed
    || mode === 'off'
    || isTerminalOrIdlePhase
    || allActiveSeatsEliminated
    || isSoloMode(parsed.mode)
    || parsed.deckPool?.isSingle === true
    || activeSeats.length < 2
  ) {
    return {
      visible: false,
      view: 'off',
      mode,
      style,
      themeId,
      sortMode,
      round: roundNo,
      ...(parsed && mode === 'off' && !isTerminalOrIdlePhase && !allActiveSeatsEliminated
        && !isSoloMode(parsed.mode) && !parsed.deckPool?.isSingle && activeSeats.length >= 2
        ? { portraitSlots: activeSeats.length } : {}),
      rows: [],
      ...(calibration ? { calibration } : {}),
      ...(typeof lockVisible === 'boolean' ? { lockVisible } : {}),
    };
  }

  const selfSeat = parsed.self ?? null;
  const bossRounds = reportBossRounds(parsed);
  const bossRoundNo = defaultBossRound(parsed);
  const bossRound = parsed.rounds.find(r => r.number === bossRoundNo)
    ?? (currentRoundRow?.phase === 'boss' ? currentRoundRow : undefined);

  const hasCurrentBossDamage = hasBossDamage(currentRoundRow)
    || (Boolean(bossRound) && bossRound!.number === roundNo && hasBossDamage(bossRound));
  const isBossPhase =
    roundNo >= 14
    || livePhase === 'boss'
    || currentRoundRow?.phase === 'boss'
    || hasCurrentBossDamage
    || (bossRounds.includes(roundNo) && (hasBossDamage(bossRound) || Boolean(parsed.telemetry?.enemyPool?.boss)));

  const currentRoundHasLeakOrAssist = Boolean(
    currentRoundRow && (
      Object.values(currentRoundRow.leaks).some(v => v > 0)
      || Object.values(currentRoundRow.assists).some(v => v > 0)
      || currentRoundRow.leaksStatus === 'reported'
      || currentRoundRow.assistsStatus === 'reported'
    ),
  );
  const isExplicitPrep = livePhase === 'prep' || (!livePhase && currentRoundRow?.phase === 'prep');
  const isCombatOrLeakPhase =
    livePhase === 'self'
    || livePhase === 'combat'
    || livePhase === 'assist'
    || livePhase === 'settle'
    || (
      !isExplicitPrep
      && (
        currentRoundRow?.phase === 'self'
        || currentRoundRow?.phase === 'combat'
        || currentRoundRow?.phase === 'assist'
        || currentRoundRow?.phase === 'settle'
        || currentRoundHasLeakOrAssist
      )
    );

  const view: HudEffectiveCompanionView =
    mode === 'auto'
      ? (isBossPhase ? 'dps' : isCombatOrLeakPhase ? 'leak' : 'bonds')
      : mode;

  const prepReadyState = view === 'bonds' ? computePrepReadyState(parsed, { live: true }) : null;

  const leakData = buildHudLeakData({
    parsed,
    leakCumulative: true,
    leakSelectedRound: roundNo,
    soloMode: false,
    selfSeat,
  });

  const currentRoundLeakData = buildHudLeakData({
    parsed,
    leakCumulative: false,
    leakSelectedRound: roundNo,
    soloMode: false,
    selfSeat,
  });

  const bossTele = (bossRound ? parsed.telemetry?.rounds[bossRound.number] : parsed.telemetry?.rounds[bossRoundNo])
    ?? parsed.telemetry?.rounds[roundNo]
    ?? parsed.telemetry
    ?? null;
  const bossPool = parsed.telemetry?.enemyPool?.boss ?? bossTele?.enemyPool?.boss ?? null;
  const bossLeader = reportLeader(parsed, bossRound?.number ?? bossRoundNo);
  let bossElapsedSec: number | null = null;
  if (bossTele?.logicSeconds && bossTele.logicSeconds > 0) {
    bossElapsedSec = bossTele.logicSeconds;
  } else if (bossTele?.timeline && bossTele.timeline.length >= 2) {
    const span = bossTele.timeline[bossTele.timeline.length - 1].t - bossTele.timeline[0].t;
    if (span > 0) bossElapsedSec = span;
  }

  const bossTeamData = buildHudBossTeamData({
    parsed,
    bossRound,
    bossPool,
    bossLeader,
    bossElapsedSec,
    soloMode: false,
    selfSeat,
  });

  // 统计未淘汰席位的核心阵营盟约撞车（>= 2 席同时激活同一核心阵营盟约）
  const seatBondSnapshots = new Map<number, SeatCovenantStatus[]>();
  const seatKoMap = new Map<number, boolean>();
  const coreSeatCounts = new Map<string, number>();

  for (const seat of activeSeats) {
    const elimRound = parsed.eliminated[seat];
    const hpRaw = parsed.hp[seat];
    const ko = elimRound !== undefined || (hpRaw !== undefined && hpRaw <= 0);
    seatKoMap.set(seat, ko);
    const bonds = computeSeatCovenants(parsed.lineups[seat], parsed.deckPool);
    seatBondSnapshots.set(seat, bonds);
    if (!ko) {
      const seenCoreOnSeat = new Set<string>();
      for (const bond of bonds) {
        if (bond.active && CORE_COVENANT_SET.has(bond.name) && !seenCoreOnSeat.has(bond.name)) {
          seenCoreOnSeat.add(bond.name);
          coreSeatCounts.set(bond.name, (coreSeatCounts.get(bond.name) ?? 0) + 1);
        }
      }
    }
  }

  const clashedCoreCovenants = new Set<string>();
  for (const [name, cnt] of coreSeatCounts.entries()) {
    if (cnt >= 2) clashedCoreCovenants.add(name);
  }

  const palette = getThemeChartPalette(themeId);
  const compactStrategist = (raw?: string | null): string => stripStrategistOverlaySuffix(raw);
  const rawRows: HudCompanionSeatRow[] = activeSeats.map(seat => {
    const card = leakData.cards.find(c => c.seat === seat);
    const roundCard = currentRoundLeakData.cards.find(c => c.seat === seat);
    const bossRow = bossTeamData.rows.find(r => r.seat === seat);
    const lineup = parsed.lineups[seat];
    const ko = seatKoMap.get(seat) ?? false;
    const winStreak = ko ? 0 : computeSeatWinStreak(parsed, seat);
    const hpRaw = parsed.hp[seat];
    const hp = typeof hpRaw === 'number' && Number.isFinite(hpRaw) ? hpRaw : null;
    const snapshot = seatBondSnapshots.get(seat) ?? [];
    const toChip = (b: SeatCovenantStatus): HudCompanionBondChip => ({
      name: b.name,
      shortName: b.shortName,
      // 已激活与四席面板共用展示值；只有未激活进度以人数为分子。
      count: b.active ? b.count : b.opCount,
      opCount: b.opCount,
      stacks: b.stacks,
      baseStacks: b.baseStacks,
      tempStacks: b.tempStacks,
      threshold: b.threshold,
      slug: resolveCovenantBondSlug(b.name),
      clash: b.active && !ko && clashedCoreCovenants.has(b.name),
      ...(!b.active ? { intent: true } : {}),
    });
    const active = snapshot.filter(b => b.active);
    const bonds = active.slice(0, 3).map(toChip);
    const intentBonds = ko || active.some(b => CORE_COVENANT_SET.has(b.name))
      ? []
      : selectCovenantIntentions(snapshot, Math.min(2, 3 - bonds.length)).map(toChip);
    const deployedList = lineup?.deployed ?? [];
    const benchList = lineup?.bench ?? [];
    const deployedCount = Math.max(lineup?.deployedCount ?? 0, deployedList.length);
    const benchCount = benchList.length;
    const goldenKeys = new Set<string>();
    for (const u of [...deployedList, ...benchList]) {
      if (u.isGolden) {
        const key = u.charId || u.chessId || normalizeOperatorName(u.name) || String(u.instId);
        if (key) goldenKeys.add(key);
      }
    }
    const damage = bossRow?.damage ?? 0;
    const displayPct = bossRow?.displayPct ?? 0;
    const bossHpPct = bossRow?.flooredBossHpPct ?? null;
    const residualKind = bossRow?.residualKind ?? null;
    const residualValue = bossRow?.residualValue ?? null;
    const hasResidualCap = !ko && residualKind === 'cap' && residualValue !== null && residualValue > 0;
    const capBossHpPct = hasResidualCap
      ? computeFlooredBossHpPct(residualValue, bossTeamData.bossMaxHp)
      : null;
    const below20Pct = !ko && !hasResidualCap && damage > 0 && displayPct > 0 && displayPct < 20;
    const bossBelowThreshold = hasResidualCap
      ? false
      : isBossSeatBelowThreshold({
          ko,
          damage,
          teamTotal: bossTeamData.teamTotal,
          bossStatus: bossRound?.bossStatus,
          isBossActive: isBossPhase && (bossTeamData.teamTotal > 0 || bossRound?.bossStatus === 'combat' || livePhase === 'boss'),
        });
    return {
      seat,
      label: card?.label || seatLabel(seat, parsed),
      isSelf: seat === selfSeat,
      hp,
      ko,
      elimRound: parsed.eliminated[seat],
      shopLevel: Math.max(lineup?.shopLevel ?? 0, parsed.shopLevels?.[seat] ?? 0, card?.shopLevel ?? 0) || null,
      winStreak,
      strategist: compactStrategist(lineup?.strategist),
      deployedCount,
      benchCount,
      goldenCount: goldenKeys.size,
      bonds,
      intentBonds,
      leaked: card?.leaked ?? 0,
      assisted: card?.assisted ?? 0,
      roundLeaked: roundCard?.leaked ?? 0,
      roundAssisted: roundCard?.assisted ?? 0,
      roundLeakKnown: roundCard?.leakKnown ?? false,
      roundAssistKnown: roundCard?.assistKnown ?? false,
      covered: card?.covered ?? 0,
      escaped: card?.escaped ?? 0,
      damage,
      damageText: formatHudCnNumber(damage),
      sharePct: displayPct,
      bossHpPct,
      below20Pct,
      isLowerBound: bossRow?.isLowerBound ?? false,
      residualKind,
      residualValue,
      capBossHpPct,
      dps: bossRow?.dps ?? null,
      bossBelowThreshold,
      ...(prepReadyState?.bySeat[seat] ? { prepReady: prepReadyState.bySeat[seat] } : {}),
      color: resolveSeatChartColor(palette, seat, seat === selfSeat),
    };
  });

  return {
    visible: true,
    view,
    mode,
    style,
    themeId,
    sortMode,
    round: roundNo,
    ...(prepReadyState
      ? {
          prepReadySummary: {
            readyCount: prepReadyState.readyCount,
            aliveCount: prepReadyState.aliveCount,
            soloBottleneckSeat: prepReadyState.soloBottleneckSeat,
          },
        }
      : {}),
    rows: sortCompanionSeatsToMatchNativeHud(rawRows, sortMode),
    ...(calibration ? { calibration } : {}),
    ...(typeof lockVisible === 'boolean' ? { lockVisible } : {}),
  };
}

// ============================================================================
// R1 Loadout (Skill / Module) Guard against Active Guide
// ============================================================================

export interface LoadoutMismatchItem {
  charId: string;
  name: string;
  expectedSkill?: 1 | 2 | 3;
  actualSkill?: number;
  expectedModule?: 'X' | 'Y' | 'Δ' | 'none';
  actualModule?: OperatorModuleCode;
  reasonText: string;
}

function formatExpectedModuleText(mod: 'X' | 'Y' | 'Δ' | 'none'): string {
  return mod === 'none' ? '卸模组' : `${mod}模`;
}

function formatActualModuleText(mod: OperatorModuleCode): string {
  if (mod === 'none') return '卸模组';
  return formatModuleBadgeLabel(mod) || mod;
}

function extractExplicitModuleFromText(note?: string): 'X' | 'Y' | 'Δ' | 'none' | undefined {
  if (!note) return undefined;
  if (/卸模组|不带模组|无模组/.test(note)) return 'none';
  const match = /(?:^|[\s·、，,;；(（])([XYΔ])模(?=$|[\s·、，,;；)）])/.exec(note)
    ?? /([XYΔ])模/.exec(note);
  if (match) return match[1] as 'X' | 'Y' | 'Δ';
  return undefined;
}

/**
 * R1 开局技能/模组防呆：
 * 严格仅在 full 完整版 + 用户主动挂载跟打攻略（guideLocked）+ 实时对局 R1 非结算态 + 攻略明确指定技能/模组且与我方编队实配不符时触发；
 * 进 R2 自动返回空数组；攻略未指定（skill=0 / module=''）或实配未知绝不误报。
 */
export function computeR1LoadoutMismatches(params: {
  report: BattleReport | null | undefined;
  liveView: boolean;
  guideLocked: boolean;
  workshopLineup?: WorkshopLineup | null;
  comp?: MetaCompGuide | null;
  productMode?: 'full' | 'telemetry';
}): LoadoutMismatchItem[] {
  const mode = params.productMode ?? PRODUCT_BRAND.mode;
  if (mode !== 'full') return [];
  if (!params.guideLocked || !params.liveView || !params.report) return [];

  const report = params.report;
  if (report.current !== 1) return [];

  const livePhase = (report.livePhase ?? '').toLowerCase();
  const r1 = report.rounds.find(r => r.number === 1);
  const r1Phase = (r1?.phase ?? '').toLowerCase();
  if (livePhase === 'settle' || livePhase === 'end' || r1Phase === 'settle' || r1Phase === 'end') {
    return [];
  }

  const selfSeat = report.self;
  if (selfSeat === null) return [];
  const squad = report.lineups[selfSeat]?.squad;
  if (!squad || squad.length === 0) return [];

  const catalog = getActiveSeasonCatalog();
  const expectedByOp = new Map<string, { skill?: 1 | 2 | 3; module?: 'X' | 'Y' | 'Δ' | 'none' }>();
  const recordExpectation = (
    rawName: string,
    skill?: number,
    mod?: string,
  ) => {
    const clean = normalizeOperatorName(rawName);
    if (!clean) return;
    const validSkill = skill === 1 || skill === 2 || skill === 3 ? skill : undefined;
    const validMod = mod === 'X' || mod === 'Y' || mod === 'Δ' || mod === 'none' ? mod : undefined;
    if (!validSkill && !validMod) return;
    const prev = expectedByOp.get(clean) ?? {};
    expectedByOp.set(clean, {
      skill: validSkill ?? prev.skill,
      module: validMod ?? prev.module,
    });
  };

  if (params.workshopLineup) {
    for (const stage of params.workshopLineup.stages) {
      for (const unit of stage.units) {
        recordExpectation(unit.opId, unit.skill, unit.module);
      }
    }
  } else if (params.comp) {
    const derived = metaCompGuideToWorkshopLineup(params.comp, catalog);
    for (const stage of derived.stages) {
      for (const unit of stage.units) {
        recordExpectation(unit.opId, unit.skill, unit.module);
      }
    }
    for (const phase of params.comp.phases) {
      for (const op of phase.fieldOperators) {
        const parsedMod = extractExplicitModuleFromText(op.note);
        if (parsedMod) recordExpectation(op.name, undefined, parsedMod);
      }
    }
  }

  if (expectedByOp.size === 0) return [];

  const mismatches: LoadoutMismatchItem[] = [];
  const seen = new Set<string>();
  for (const slot of squad) {
    if (slot.isBanned) continue;
    const canonicalName = (slot.charId ? catalog.charIdToOperator[slot.charId] : '') || slot.name;
    const normName = normalizeOperatorName(canonicalName) || normalizeOperatorName(slot.name);
    if (!normName || seen.has(normName)) continue;
    const expected = expectedByOp.get(normName) ?? expectedByOp.get(normalizeOperatorName(slot.name));
    if (!expected) continue;
    seen.add(normName);

    const actualSkill = slot.skillIndex === 1 || slot.skillIndex === 2 || slot.skillIndex === 3
      ? slot.skillIndex
      : undefined;
    const actualMod = slot.uniequipId ? resolveUniequipModule(slot.uniequipId) : '';

    const skillMismatch = Boolean(expected.skill && actualSkill && actualSkill !== expected.skill);
    const moduleMismatch = Boolean(expected.module && actualMod !== '' && actualMod !== expected.module);
    if (!skillMismatch && !moduleMismatch) continue;

    const expParts: string[] = [];
    const actParts: string[] = [];
    if (skillMismatch && expected.skill && actualSkill) {
      expParts.push(`S${expected.skill}`);
      actParts.push(`S${actualSkill}`);
    }
    if (moduleMismatch && expected.module && actualMod !== '') {
      expParts.push(formatExpectedModuleText(expected.module));
      actParts.push(formatActualModuleText(actualMod));
    }
    const displayName = canonicalName || slot.name;
    mismatches.push({
      charId: slot.charId,
      name: displayName,
      ...(skillMismatch ? { expectedSkill: expected.skill, actualSkill } : {}),
      ...(moduleMismatch ? { expectedModule: expected.module, actualModule: actualMod } : {}),
      reasonText: `${displayName}：推 ${expParts.join('·')}（当前 ${actParts.join('·')}）`,
    });
  }

  return mismatches;
}

// ============================================================================
// Prep Ready 4-State Tracker (Real-Time Prep Only · Zero Seconds Noise)
// ============================================================================

export type PrepReadyBadgeKind = 'ready' | 'unready' | 'unready_solo' | 'disconnected' | 'quit';

export interface PrepReadySeatBadge {
  seat: ReportSeat;
  state: PrepReadyBadgeKind;
  label: string;
  isSoloBottleneck: boolean;
}

export interface PrepReadySummary {
  readyCount: number;
  aliveCount: number;
  soloBottleneckSeat: ReportSeat | null;
  bySeat: Partial<Record<ReportSeat, PrepReadySeatBadge>>;
}

function computePrepReadyFromMaps(params: {
  aliveSeats: readonly ReportSeat[];
  gameStates: Partial<Record<ReportSeat, number>>;
  connStates: Partial<Record<ReportSeat, number>>;
}): PrepReadySummary | null {
  const { aliveSeats, gameStates, connStates } = params;
  if (aliveSeats.length < 2) return null;

  const hasAnySignal = aliveSeats.some(
    s => gameStates[s] !== undefined || connStates[s] !== undefined,
  );
  if (!hasAnySignal) return null;

  let readyCount = 0;
  const notReadySeats: ReportSeat[] = [];

  for (const s of aliveSeats) {
    const conn = connStates[s] ?? 1;
    const gs = gameStates[s];
    if (conn === 1 && gs === 3) {
      readyCount += 1;
    } else {
      notReadySeats.push(s);
    }
  }

  const soloBottleneckSeat: ReportSeat | null =
    aliveSeats.length - readyCount === 1
    && notReadySeats.length === 1
    && (connStates[notReadySeats[0]] ?? 1) === 1
      ? notReadySeats[0]
      : null;

  const bySeat: Partial<Record<ReportSeat, PrepReadySeatBadge>> = {};
  for (const s of aliveSeats) {
    const conn = connStates[s] ?? 1;
    const gs = gameStates[s];
    if (conn === 2) {
      bySeat[s] = { seat: s, state: 'disconnected', label: '断线中', isSoloBottleneck: false };
    } else if (conn === 3) {
      bySeat[s] = { seat: s, state: 'quit', label: '已退出', isSoloBottleneck: false };
    } else if (conn === 1 && gs === 3) {
      bySeat[s] = { seat: s, state: 'ready', label: '✓ 就绪', isSoloBottleneck: false };
    } else if (soloBottleneckSeat === s) {
      bySeat[s] = { seat: s, state: 'unready_solo', label: '未准备', isSoloBottleneck: true };
    } else {
      bySeat[s] = { seat: s, state: 'unready', label: '未准备', isSoloBottleneck: false };
    }
  }

  return {
    readyCount,
    aliveCount: aliveSeats.length,
    soloBottleneckSeat,
    bySeat,
  };
}

/**
 * 统一四态准备徽标计算（严格限定非单人模式 + livePhase === 'prep' + 存活席位 >= 2 + 存在有效连接/准备态）。
 * 离开备战进入 self / combat / assist / boss / settle / end 或历史回放立刻返回 null 干净退场。
 */
export function computePrepReadyState(
  report: BattleReport | null | undefined,
  options?: { live?: boolean } | boolean,
): PrepReadySummary | null {
  const explicitLive = typeof options === 'boolean' ? options : options?.live;
  if (!report || explicitLive === false || (explicitLive === undefined && isArchivedBattleReport(report))) return null;
  if (isSoloMode(report.mode) || report.deckPool?.isSingle === true) return null;

  const livePhase = (report.livePhase ?? '').toLowerCase();
  const latestRound = report.rounds.at(-1);
  if (livePhase === 'end' || (latestRound?.phase ?? '').toLowerCase() === 'end') return null;

  const roundNo = report.current || latestRound?.number || 0;
  const currentRow = roundNo > 0 ? report.rounds.find(r => r.number === roundNo) : latestRound;
  const effectivePhase = livePhase || (currentRow?.phase ?? '').toLowerCase();
  if (effectivePhase !== 'prep') return null;

  const gameStates = report.playerGameStates ?? {};
  const connStates = report.playerConnStates ?? {};
  if (Object.keys(gameStates).length === 0 && Object.keys(connStates).length === 0) return null;

  const knownSeats = REPORT_SEATS.filter(
    s =>
      gameStates[s] !== undefined
      || connStates[s] !== undefined
      || Boolean(report.names[s]?.trim())
      || report.hp[s] !== undefined
      || report.eliminated[s] !== undefined
      || Boolean(report.lineups[s]),
  );
  const aliveSeats = knownSeats.filter(s => {
    const elim = report.eliminated[s];
    const hp = report.hp[s];
    return elim === undefined && (hp === undefined || hp > 0);
  });

  return computePrepReadyFromMaps({ aliveSeats, gameStates, connStates });
}

export interface MobilePrepReadyInput {
  running?: boolean;
  phase?: string;
  seats?: ReadonlyArray<{
    seat: number;
    hp?: number;
    eliminated?: boolean;
    gameState?: number;
    connState?: number;
  }>;
  player_game_states?: Record<string, number>;
  player_conn_states?: Record<string, number>;
}

export function computeMobilePrepReadyState(
  capture: MobilePrepReadyInput | null | undefined,
  options?: { live?: boolean },
): PrepReadySummary | null {
  if (!capture || options?.live === false || capture.running === false) return null;
  if ((capture.phase ?? '').toLowerCase() !== 'prep') return null;

  const gameStates: Partial<Record<ReportSeat, number>> = {};
  const connStates: Partial<Record<ReportSeat, number>> = {};
  const readInt = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;

  for (const s of REPORT_SEATS) {
    const gTop = readInt(capture.player_game_states?.[String(s)]);
    const cTop = readInt(capture.player_conn_states?.[String(s)]);
    if (gTop !== undefined) gameStates[s] = gTop;
    if (cTop !== undefined) connStates[s] = cTop;
  }

  const seatsList = Array.isArray(capture.seats) ? capture.seats : [];
  const elimSet = new Set<ReportSeat>();
  const seenSeats = new Set<ReportSeat>();
  for (const item of seatsList) {
    if (item.seat !== 1 && item.seat !== 2 && item.seat !== 3 && item.seat !== 4) continue;
    const s = item.seat as ReportSeat;
    seenSeats.add(s);
    const gSeat = readInt(item.gameState);
    const cSeat = readInt(item.connState);
    if (gSeat !== undefined) gameStates[s] = gSeat;
    if (cSeat !== undefined) connStates[s] = cSeat;
    if (item.eliminated === true || item.hp === 0) elimSet.add(s);
  }

  const candidateSeats = REPORT_SEATS.filter(
    s => seenSeats.has(s) || gameStates[s] !== undefined || connStates[s] !== undefined,
  );
  const aliveSeats = candidateSeats.filter(s => !elimSet.has(s));

  return computePrepReadyFromMaps({ aliveSeats, gameStates, connStates });
}

// ============================================================================
// In-Game Prep Foolproof Micro-Reminders (Prep Only · 100% Packet Self-Contained)
// ============================================================================

export type HudPrepReminderId = 'active-skill' | 'free-refresh' | 'skill-unlock-near';

export interface HudPrepReminderItem {
  id: HudPrepReminderId;
  icon: '⚡' | '↻' | '◆';
  shortLabel: string;
  label: string;
  tone: 'amber' | 'cyan';
}

export const HUD_PREP_REMINDERS_STORAGE_KEY = 'prts.hud.prepReminders.v1';

export function readHudPrepRemindersEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem(HUD_PREP_REMINDERS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeHudPrepRemindersEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(HUD_PREP_REMINDERS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

/**
 * 局内备战期防呆微提醒（最多 3 条，严格仅在 livePhase === 'prep' 且报文自包含条件命中时触发；
 * 进入 self / combat / assist / boss / settle / end 毫秒级返回空数组退场）。
 */
export function computePrepReminders(
  report: BattleReport | null | undefined,
  options?: { live?: boolean } | boolean,
): HudPrepReminderItem[] {
  const explicitLive = typeof options === 'boolean' ? options : options?.live;
  if (!report || !report.prepReminders || explicitLive === false || (explicitLive === undefined && isArchivedBattleReport(report))) return [];

  const livePhase = (report.livePhase ?? '').toLowerCase();
  const latestRound = report.rounds.at(-1);
  if (livePhase === 'end' || (latestRound?.phase ?? '').toLowerCase() === 'end') return [];

  const roundNo = report.current || latestRound?.number || 0;
  const currentRow = roundNo > 0 ? report.rounds.find(r => r.number === roundNo) : latestRound;
  const effectivePhase = livePhase || (currentRow?.phase ?? '').toLowerCase();
  if (effectivePhase !== 'prep') return [];

  const rem = report.prepReminders;
  const currentRound = rem.round > 0 ? rem.round : roundNo;
  const ss = rem.skillStatus;
  const items: HudPrepReminderItem[] = [];

  if (
    ss
    && ss.isActive
    && ss.limitedCount > 0
    && ss.usedCount < ss.limitedCount
    && rem.coin >= ss.cost
    && currentRound >= ss.availableRound
  ) {
    items.push({
      id: 'active-skill',
      icon: '⚡',
      shortLabel: '⚡ 主动技未用',
      label: `⚡ 策略主动技可用（${ss.cost}费 · ${ss.usedCount}/${ss.limitedCount}）`,
      tone: 'amber',
    });
  }

  if (rem.freeRefreshCnt > 0) {
    items.push({
      id: 'free-refresh',
      icon: '↻',
      shortLabel: `↻ 免费刷新 ×${rem.freeRefreshCnt}`,
      label: `↻ 免费刷新 ×${rem.freeRefreshCnt}`,
      tone: 'cyan',
    });
  }

  if (
    ss
    && !ss.isActive
    && ss.unlockTar > 1
    && ss.unlockCur > 0
    && ss.unlockCur < ss.unlockTar
    && ss.unlockTar - ss.unlockCur === 1
  ) {
    items.push({
      id: 'skill-unlock-near',
      icon: '◆',
      shortLabel: `◆ 主动技将解锁 (${ss.unlockCur}/${ss.unlockTar})`,
      label: `◆ 主动技即将解锁（${ss.unlockCur}/${ss.unlockTar}）`,
      tone: 'amber',
    });
  }

  return items.slice(0, 3);
}

export type HudV2BossStage = 'normal' | 'boss-prep' | 'boss-combat';

export interface HudV2BossStageAction {
  nextStageKey: string;
  switchToDps: boolean;
  resetToDefault: boolean;
}

export function computeHudV2BossStageKey(params: {
  matchId: number | string | null | undefined;
  round: number;
  isBossRibbon: boolean;
  isBossCombatActive: boolean;
}): string {
  const stage: HudV2BossStage = !params.isBossRibbon
    ? 'normal'
    : (params.isBossCombatActive ? 'boss-combat' : 'boss-prep');
  return `${params.matchId ?? 'none'}:R${Math.max(1, Math.trunc(params.round || 1))}:${stage}`;
}

export function resolveHudV2BossStageTransition(params: {
  prevStageKey: string;
  nextStageKey: string;
  isBossRibbon: boolean;
}): HudV2BossStageAction {
  if (params.nextStageKey === params.prevStageKey) {
    return { nextStageKey: params.prevStageKey, switchToDps: false, resetToDefault: false };
  }
  const prevWasBoss = params.prevStageKey.endsWith(':boss-prep') || params.prevStageKey.endsWith(':boss-combat');
  if (params.isBossRibbon) {
    return { nextStageKey: params.nextStageKey, switchToDps: true, resetToDefault: false };
  }
  return {
    nextStageKey: params.nextStageKey,
    switchToDps: false,
    resetToDefault: prevWasBoss,
  };
}

export function shouldAutoSwitchDpsOnHudV2Expand(params: {
  wasExpanded: boolean;
  nextExpanded: boolean;
  isBossRibbon: boolean;
  preserveTab?: boolean;
}): boolean {
  return !params.wasExpanded && params.nextExpanded && params.isBossRibbon && !params.preserveTab;
}

export const HUD_V2_GUIDE_FONT_STORAGE_KEY = 'prts:hud-v2-guide-font-px:v1';
export const HUD_V2_GUIDE_FONT_MIN_PX = 10;
export const HUD_V2_GUIDE_FONT_MAX_PX = 20;
export const HUD_V2_GUIDE_FONT_DEFAULT_PX = 12;
export const HUD_V2_GUIDE_FONT_STEP_PX = 1;
export const HUD_V2_GUIDE_HOLD_DELAY_MS = 300;
export const HUD_V2_GUIDE_HOLD_INTERVAL_MS = 85;

export function normalizeHudV2GuideFontPx(raw: unknown): number {
  const num = typeof raw === 'number'
    ? raw
    : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : Number.NaN);
  if (!Number.isFinite(num)) return HUD_V2_GUIDE_FONT_DEFAULT_PX;
  return Math.max(HUD_V2_GUIDE_FONT_MIN_PX, Math.min(HUD_V2_GUIDE_FONT_MAX_PX, Math.round(num)));
}

export function stepHudV2GuideFontPx(current: number, delta: number): number {
  const base = normalizeHudV2GuideFontPx(current);
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return normalizeHudV2GuideFontPx(base + step);
}

export function readHudV2GuideFontPx(
  storage?: Pick<Storage, 'getItem'> | null,
): number {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return HUD_V2_GUIDE_FONT_DEFAULT_PX;
    return normalizeHudV2GuideFontPx(store.getItem(HUD_V2_GUIDE_FONT_STORAGE_KEY));
  } catch {
    return HUD_V2_GUIDE_FONT_DEFAULT_PX;
  }
}

export function writeHudV2GuideFontPx(
  px: number,
  storage?: Pick<Storage, 'setItem'> | null,
): number {
  const normalized = normalizeHudV2GuideFontPx(px);
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    store?.setItem(HUD_V2_GUIDE_FONT_STORAGE_KEY, String(normalized));
  } catch {
    // ignore storage quota / privacy mode failures
  }
  return normalized;
}

export {
  tokenizeTacticalText as tokenizeHudTacticalText,
  type TacticalTextSegment as HudTacticalTextSegment,
  type TacticalTextTone as HudTacticalTextTone,
} from '../shared/tacticalTextHighlight';
