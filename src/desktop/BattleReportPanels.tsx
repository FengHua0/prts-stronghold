// 青逝痕 Tenkinoko 制作
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp, Flame, Skull, Trophy } from 'lucide-react';
import { bossModeHp } from '../data/bossEncounterData';
import { formatModuleBadgeLabel, resolveUniequipModule } from '../data/uniequipModuleMap';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import {
  REPORT_SEATS,
  detectReportSeason,
  hasOpeningSquadRoster,
  isHiddenBossRound,
  isUnresolvedDiyOperatorName,
  reportBossRounds,
  reportLeader,
  type BattleReport,
  type BattleRound,
} from './battleReportData';
import {
  BOSS_TOP_OPERATORS_LIMIT,
  bossSeatAbsence,
  buildBossHpBarLayout,
  computeBossAttribution,
  formatHalfFieldReconciliationLabel,
} from './bossAttribution';
import { EnemyAvatar } from './BattleReportSpawns';
import { CompactOperatorBadge } from './BattleReportTelemetry';
import { formatCompactAtk, formatTelemetryTotal, isSoloMode } from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import { useDesktopTheme } from './desktopTheme';
import {
  contrastInkForHex,
  formatAxisNumber,
  getThemeChartPalette,
  niceTicks,
  PRTS_FONT_NUM,
  PRTS_FONT_SANS,
  resolveSeatChartColor,
  type ThemeChartPalette,
} from './prtsChartKit';
import { useChartFontScale, useChartHostWidth } from './useChartViewport';

const PHASES: Record<string, string> = {
  loading: '载入', special_prep: '特殊准备', prep: '准备', self: '防守', assist: '协防', boss: 'Boss 战',
  settle: '结算', end: '结束', pause: '暂停', battle_wait: '等待战斗', boss_wait: '等待 Boss 战',
};
const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const leaderDigits = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
export const formatReportNumber = (value: number | null | undefined) => value == null ? '—' : numbers.format(value);

export function reportPhase(data?: BattleRound) {
  if (data?.allPlayersLeaked) return '全员漏怪';
  if (data && ['settle', 'end', 'boss'].includes(data.phase)) return PHASES[data.phase];
  if (data?.assistsStatus === 'reported') return '协防已结算';
  if (data && data.phase !== 'assist' && (data.selfLeaks !== null || data.leaksStatus === 'observed')) return '本路已结算';
  if (data && Object.hasOwn(PHASES, data.phase)) return PHASES[data.phase];
  return '—';
}

export interface DarkSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

export function DarkSelectMenu({
  ariaLabel,
  value,
  options,
  onChange,
  className = '',
  compact = false,
  visible = true,
}: {
  ariaLabel: string;
  value: string;
  options: readonly DarkSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  compact?: boolean;
  visible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const activeOption = options.find(opt => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!visible && open) setOpen(false);
  }, [open, visible]);

  useEscapeLayer(open, ESCAPE_PRIORITY.POPOVER, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  return (
    <div
      ref={wrapRef}
      className={`d-dark-select${compact ? ' is-compact' : ''}${open ? ' is-open' : ''} ${className}`.trim()}
    >
      <button
        type="button"
        className="d-dark-select-trigger"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={activeOption ? [activeOption.label, activeOption.sublabel].filter(Boolean).join(' · ') : ariaLabel}
        onClick={() => setOpen(v => !v)}
      >
        <span className="d-dark-select-value">{activeOption?.label ?? '—'}</span>
        <ChevronDown size={compact ? 13 : 14} className="d-dark-select-chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="d-dark-select-menu" role="listbox" aria-label={ariaLabel}>
          {options.map(opt => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value || '__current__'}
                type="button"
                role="option"
                aria-selected={selected}
                className={`d-dark-select-option${selected ? ' is-selected' : ''}`}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) onChange(opt.value);
                }}
              >
                <span className="d-dark-select-opt-main">
                  <strong>{opt.label}</strong>
                  {opt.sublabel && <small>{opt.sublabel}</small>}
                </span>
                {selected && <Check size={13} className="d-dark-select-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function seatDisplayText(seat: number, report?: BattleReport) {
  const id = report?.names[seat]?.trim();
  return id || `${seat}号`;
}

export function seatName(seat: number, report?: BattleReport, selfOverride = report?.self) {
  const id = report?.names[seat]?.trim();
  // 只要已确认本机席位 report.self，「我」徽章永远只跟随真实本机席位，不随视角切换漂移
  const actualSelf = report?.self !== null && report?.self !== undefined ? report.self : selfOverride;
  const isSelf = actualSelf === seat;
  const fallback = `${seat}号`;
  const title = id ? `${id}（${fallback}${isSelf ? ' · 我' : ''}）` : `${fallback}${isSelf ? ' · 我' : ''}`;
  return <span className={`d-report-seat d-report-seat-${seat}`} data-self={isSelf || undefined} title={title}>
    {id ? <span className="d-report-seat-name" title={title}>{id}</span> : <bdi>{fallback}</bdi>}{isSelf && <small>我</small>}
  </span>;
}

export function LeaderInlineBar({ report, round }: { report: BattleReport; round: number }) {
  const encounter = reportLeader(report, round);
  if (!encounter) return null;
  const hidden = isHiddenBossRound(report, round);
  const wave = hidden ? encounter.rounds[15]! : encounter.rounds[14];
  const [, atk, def, res, interval, speed] = wave.stats;
  const portraitId = hidden ? `${encounter.id}_2` : encounter.id;
  const liveHp = report.rounds.find(r => r.number === round)?.bossHp;
  const hasLiveHp = liveHp != null && liveHp > 0;
  const displayHp = hasLiveHp ? liveHp : detectReportSeason(report) === 'V3_1_1'
    ? bossModeHp(portraitId, report.mode) : undefined;
  return (
    <div
      className="d-report-leader"
      aria-label={`${encounter.name} 参考属性`}
    >
      <EnemyAvatar id={portraitId} size={30} />
      <strong className="d-leader-name">{encounter.name}</strong>
      <span className="d-leader-stats">
        <span><small>{hasLiveHp ? '实局血量' : '参考生命'}</small><b>{formatReportNumber(displayHp)}</b></span>
        <span><small>基础攻击</small><b>{leaderDigits.format(Math.round(atk))}</b></span>
        <span><small>防御</small><b>{leaderDigits.format(def)}</b></span>
        <span><small>法抗</small><b>{leaderDigits.format(res)}</b></span>
        <span><small>基础间隔</small><b>{leaderDigits.format(interval)}s</b></span>
        <span><small>基础移速</small><b>{leaderDigits.format(speed)}</b></span>
      </span>
    </div>
  );
}

function RoundPreviewLink({ report, number, open }: { report?: BattleReport; number: number; open(round: number): void }) {
  const count = report?.preview.filter(row => row.round === number && row.kind === 'plan').length;
  return count ? <button type="button" className="d-button d-small" onClick={() => open(number)}>查看 R{number} 出怪预告 · {count} 条</button> : null;
}

const missingSettlementTip = '暂未收到房间结算数据（仅实时统计），队友昵称、头像和部分首领伤害可能缺失。请在下一局开始前确认采集已开启。';
const bossSourceLabels: Record<number, string> = { 0: '未知', 1: '干员', 2: '法术／陷阱', 3: '无攻击实例' };

interface BossDonutSlice {
  key: string;
  label: string;
  value: number;
  color: string;
}

function BossContributionDonut({
  slices,
  centerValue,
  centerSub,
  chart,
}: {
  slices: BossDonutSlice[];
  centerValue: string;
  centerSub: string;
  chart: ThemeChartPalette;
}) {
  const { factor: fontScale } = useChartFontScale();
  const total = slices.reduce((s, d) => s + d.value, 0);
  const r = 47;
  const strokeWidth = 9;
  const circ = 2 * Math.PI * r;
  const valueLen = centerValue.length;
  const baseCenterFont = valueLen <= 5 ? 15 : valueLen <= 7 ? 13 : valueLen <= 8 ? 11.5 : 10.5;
  const centerFontSize = Math.round(baseCenterFont * Math.min(1.12, fontScale) * 10) / 10;
  const centerSubFontSize = Math.round(10.5 * Math.min(1.18, fontScale) * 10) / 10;
  let offset = 0;

  return (
    <svg viewBox="0 0 120 120" className="d-boss-donut-svg" role="img" aria-label={`${centerSub} ${centerValue}`}>
      {/* Outer precision dashed reticle */}
      <circle cx="60" cy="60" r="56" fill="none" stroke={chart.ringReticle} strokeWidth="1" strokeDasharray="2 5" />
      <circle cx="60" cy="60" r={r} fill="none" stroke={chart.ringTrack} strokeWidth={strokeWidth} />
      {total > 0 && slices.map(slice => {
        const ratio = slice.value / total;
        const dash = Math.max(0, ratio * circ - (slices.length > 1 ? 1.5 : 0));
        const curOffset = offset;
        offset += ratio * circ;
        return (
          <circle
            key={slice.key}
            cx="60"
            cy="60"
            r={r}
            fill="none"
            stroke={slice.color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${dash} ${circ}`}
            strokeDashoffset={-curOffset}
            strokeLinecap="butt"
            transform="rotate(-90 60 60)"
          >
            <title>{`${slice.label}: ${formatTelemetryTotal(slice.value)} (${leaderDigits.format(ratio * 100)}%)`}</title>
          </circle>
        );
      })}
      <text x="60" y="57" textAnchor="middle" fill={chart.labelStrong} fontSize={centerFontSize} fontWeight="700" fontFamily={PRTS_FONT_NUM}>
        {centerValue}
      </text>
      <text x="60" y="71.5" textAnchor="middle" fill={chart.labelMuted} fontSize={centerSubFontSize} fontFamily={PRTS_FONT_SANS}>
        {centerSub}
      </text>
    </svg>
  );
}

function BossSeatColumnSvg({
  rows,
  chart,
}: {
  rows: Array<{ seat: number; label: string; damage: number; color: string; eliminated: boolean }>;
  chart: ThemeChartPalette;
}) {
  const plotHostRef = useRef<HTMLDivElement>(null);
  const { factor: fontFactor } = useChartFontScale();
  const measuredW = useChartHostWidth(plotHostRef, 440, { min: 260, max: 1120 });
  const maxVal = Math.max(1, ...rows.map(r => r.damage));
  const scale = niceTicks(maxVal, 4);
  const axisFont = Math.max(10, Math.round(10 * fontFactor * 10) / 10);
  const w = measuredW;
  const h = Math.round(154 + (fontFactor - 1) * 28);
  const padL = Math.round(52 + (fontFactor - 1) * 12);
  const padR = 14;
  const padT = Math.round(18 + (fontFactor - 1) * 6);
  const padB = Math.round(26 + (fontFactor - 1) * 8);
  const plotW = Math.max(120, w - padL - padR);
  const plotH = Math.max(68, h - padT - padB);
  const slotW = plotW / Math.max(1, rows.length);
  const barW = Math.min(44, Math.max(16, slotW * 0.44));

  return (
    <div ref={plotHostRef} className="d-chart-svg-host">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="d-prts-svg d-boss-col-svg"
        style={{ height: `${h}px` }}
        role="img"
        aria-label="各席位首领伤害柱状对比"
      >
        {scale.ticks.map(t => {
          const y = padT + plotH - (t / scale.top) * plotH;
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke={t === 0 ? chart.axisLine : chart.gridLine} strokeWidth="1" strokeDasharray={t === 0 ? undefined : '2 3'} />
              <text x={padL - 6} y={y + axisFont * 0.35} textAnchor="end" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_NUM}>
                {formatAxisNumber(t)}
              </text>
            </g>
          );
        })}
        {rows.map((row, idx) => {
          const cx = padL + slotW * (idx + 0.5);
          const bh = row.damage > 0 ? Math.max(3, (row.damage / scale.top) * plotH) : 0;
          const y = padT + plotH - bh;
          return (
            <g key={row.seat} opacity={row.eliminated && row.damage <= 0 ? 0.45 : 1}>
              {bh > 0 && (
                <>
                  <rect x={cx - barW / 2} y={y} width={barW} height={bh} fill={row.color} rx="1.5" />
                  <text x={cx} y={y - 4} textAnchor="middle" fill={chart.labelStrong} fontSize={axisFont} fontWeight="700" fontFamily={PRTS_FONT_NUM}>
                    {formatTelemetryTotal(row.damage)}
                  </text>
                </>
              )}
              <text x={cx} y={h - 7} textAnchor="middle" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_SANS}>
                {row.label.length > 7 ? `${row.label.slice(0, 6)}…` : row.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function isBossUplinkOnlyMissingDownlink(
  report: BattleReport | undefined,
  data: BattleReport['rounds'][number] | undefined,
): boolean {
  if (!report || report.current || !data) return false;
  const hasUplink = data.bossUplinkRows.length > 0 || Object.keys(data.bossUplink).length > 0;
  if (!hasUplink) return false;
  const hasDownlink = data.bossStatus === 'settlement'
    || data.bossStatus === 'reported'
    || data.bossOfficial.length > 0
    || Object.keys(data.bossDamage).length > 0;
  return !hasDownlink;
}

export function BossDamage({ report, seat: perspective = report?.self, number, onRound, reference, onPreview }: {
  report?: BattleReport; seat?: number | null; number: number; onRound(round: number): void; reference: ReactNode; onPreview(round: number): void;
}) {
  const desktopThemeId = useDesktopTheme();
  const [domThemeId, setDomThemeId] = useState<string>(() => (
    typeof document !== 'undefined' && document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme
      : desktopThemeId
  ));
  useEffect(() => {
    setDomThemeId(
      typeof document !== 'undefined' && document.documentElement.dataset.theme
        ? document.documentElement.dataset.theme
        : desktopThemeId,
    );
  }, [desktopThemeId]);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sync = () => {
      const next = document.documentElement.dataset.theme;
      if (next) setDomThemeId(next);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const chart = getThemeChartPalette(domThemeId);
  const bossRoundList = reportBossRounds(report);
  const data = report?.rounds.find(row => row.number === number);
  const solo = isSoloMode(report?.mode);
  const seats = solo ? ([1] as const) : REPORT_SEATS;
  const attr = computeBossAttribution({
    report,
    round: data,
    roundNo: number,
    solo,
    selfSeat: report?.self ?? null,
    normalizeOpName: raw => normalizeOperatorName(raw) || raw,
    resolveOwner: seat => (solo ? undefined : seatDisplayText(seat, report)),
  });
  const hasTeleBossFallback = attr.hasTeleBossFallback;
  const hasBreakdown = attr.hasBreakdown;
  const recorded = attr.recorded;
  const uplinkOnlyNoDownlink = isBossUplinkOnlyMissingDownlink(report, data);
  const defeated = attr.defeated;
  const bossMaxHp = attr.bossMaxHp;
  const hasServerTotals = attr.hasServerTotals;
  const opBars = attr.opRows;
  const allocatedOpRows = attr.allocatedOpRows;
  const halfFieldSummary = attr.halfFieldSummary;
  const seatDamages = attr.seats.map(row => ({
    ...row,
    absence: bossSeatAbsence(row),
    color: resolveSeatChartColor(chart, row.seat, row.isSelf),
    label: seatDisplayText(row.seat, report),
    damage: row.directDamage,
  }));
  const attributedTotalDamage = attr.attributedTotalDamage;
  const displayTeamTotal = attr.hasProportionalSplit ? attr.estimatedTeamTotalDamage : attributedTotalDamage;
  const teamTotalDamage = attr.hasServerTotals || attr.allSeatsExact
    ? attributedTotalDamage
    : attr.hasProportionalSplit
      ? attr.estimatedTeamTotalDamage
      : (!defeated && attr.authoritativeDealtHp !== null ? attr.teamTotalDamage : attributedTotalDamage);
  const unattributedHp = attr.remainingUnattributedHp;
  const bossRemainHp = attr.bossRemainHp;
  const bossDamagePct = attr.bossDealtPct;
  const hpBar = buildBossHpBarLayout(attr);

  const opTotal = opBars.reduce((acc, item) => acc + item.damage, 0);
  const shareDenom = Math.max(attr.teamTotalDamage, attr.estimatedTeamTotalDamage, opTotal);
  const opMax = Math.max(
    1,
    ...opBars.map(item => item.damage),
    ...allocatedOpRows.map(item => item.damage),
  );
  const opScale = niceTicks(opMax, 4);
  const mvpOp = opBars[0] ?? null;
  const hasLiveBossDamage = Boolean(
    data && (
      Object.values(data.bossDamage).some(v => v > 0)
      || Object.values(data.bossUplink).some(v => v > 0)
      || Object.values(data.bossPercent).some(v => v > 0)
      || (data.bossDealtHp !== null && data.bossDealtHp > 0)
    ),
  );

  const seatById = new Map(seatDamages.map(r => [r.seat, r]));
  const hpSegments = hpBar
    ? hpBar.segments.map(seg => {
        const uiRow = seatById.get(seg.seat)!;
        return { ...uiRow, ...seg };
      })
    : [];
  const unattributedWidthPct = hpBar?.unattributedWidthPct ?? 0;
  const remainPct = hpBar?.remainPct ?? 0;

  // Donut data: in solo mode with operator data -> operator share donut; in coop -> seat contribution donut
  const useSoloOpDonut = solo && opBars.length > 0;
  const donutSlices: BossDonutSlice[] = useSoloOpDonut
    ? (() => {
        const top: BossDonutSlice[] = opBars.slice(0, 4).map((op, i) => ({
          key: op.key,
          label: op.name,
          value: op.damage,
          color: chart.series[i % chart.series.length],
        }));
        const rest = opBars.slice(4).reduce((s, o) => s + o.damage, 0);
        if (rest > 0) top.push({ key: 'rest', label: `其余 ${opBars.length - 4} 人`, value: rest, color: chart.slate });
        return top;
      })()
    : seatDamages
        .filter(r => r.estimatedTotalDamage > 0)
        .sort((a, b) => b.estimatedTotalDamage - a.estimatedTotalDamage)
        .map(r => ({
          key: `seat-${r.seat}`,
          label: r.label,
          value: r.estimatedTotalDamage,
          color: r.color,
        }));

  const activeSeatRows = seatDamages.filter(r => !r.absence);
  const absentSeatRows = seatDamages.filter(r => r.absence);
  const seatColorBySeat = new Map<number, string>(seatDamages.map(r => [r.seat, r.color]));
  const halfFieldDisplay = halfFieldSummary ? formatHalfFieldReconciliationLabel(halfFieldSummary) : null;
  const missingOpeningRoster = Boolean(report && !hasOpeningSquadRoster(report) && !report.mode);
  const earliestObservedRound = report?.rounds.length ? Math.min(...report.rounds.map(r => r.number)) : null;

  return <div className="d-boss-shell">
    <div className="d-section-head">
      <h2>Boss 伤害剖析</h2>
      <div className="d-inline">
        {bossRoundList.map(round => {
          const isDefeated = report?.defeatedBossRounds.includes(round);
          const isHidden = isHiddenBossRound(report, round);
          return <button type="button" className="d-button d-small" key={round}
            aria-pressed={number === round} onClick={() => onRound(round)}>
            R{round}{isHidden ? ' · 隐藏' : ''}{isDefeated ? ' · 已击败' : ''}
          </button>;
        })}
      </div>
    </div>

    {reference}

    {(data || hasTeleBossFallback) && (recorded || bossMaxHp !== null || defeated) && (
      <>
        {/* Tier 1: Compact Hero KPI Strip + Multi-Seat Segmented Boss HP Bar */}
        <section className="d-boss-hero" aria-label={`R${number} 首领削血总览`}>
          <header className="d-boss-hero-head">
            <div className="d-boss-vis-title">
              {defeated ? <span className="d-boss-badge is-win"><Trophy size={12} />已击败首领</span>
                : <span className="d-boss-badge"><Flame size={12} />R{number} 首领战</span>}
              <span className="d-muted">
                {data?.bossStatus === 'settlement' ? '已取得服务器伤害结算'
                  : data?.bossEnded
                    ? (hasServerTotals || halfFieldSummary
                        ? '首领阶段已结束'
                        : '首领已结束（转阶段未下发全员总伤结算，当前为前3干员与本端上报）')
                    : data?.bossStatus === 'reported'
                      ? (data.bossOfficial.length ? '已同步实时伤害与官方榜单' : '实时伤害快照')
                      : data?.bossOfficial.length
                        ? (hasLiveBossDamage ? '已同步实时伤害与官方榜单' : '已收到榜单，未取得服务器伤害结算（战斗中仅广播单干员 Top 3，4 人总伤在结算后同步）')
                        : hasTeleBossFallback && teamTotalDamage > 0 ? '实时遥测统计（待服务端首领结算同步）'
                          : hasBreakdown ? '实时统计' : '等待伤害入表'}
                {data?.bossRoundInferred ? ' · 回合按最近确认进度关联，等待场景校正' : ''}
              </span>
            </div>

            <div className="d-boss-kpi-strip">
              <div className="d-boss-kpi is-primary">
                <small>{solo ? '累计输出' : (hasServerTotals || attr.allSeatsExact || attr.hasProportionalSplit ? '全队输出' : (!defeated && attr.authoritativeDealtHp !== null ? '全队削血' : '已观测输出'))}</small>
                <b>{formatTelemetryTotal(teamTotalDamage)}</b>
              </div>
              {bossMaxHp !== null && (
                <div className="d-boss-kpi">
                  <small>首领血量</small>
                  <b>{formatTelemetryTotal(bossMaxHp)}</b>
                </div>
              )}
              {bossRemainHp !== null && (
                <div className="d-boss-kpi">
                  <small>首领剩余</small>
                  <b className={defeated ? 'is-win' : 'is-alert'}>
                    {defeated ? '已击破' : formatTelemetryTotal(bossRemainHp)}
                    {!defeated && attr.countdownSec !== null && <em>剩{Math.ceil(attr.countdownSec)}s</em>}
                  </b>
                </div>
              )}
              {mvpOp && (
                <div className="d-boss-kpi is-mvp">
                  <small>主力输出</small>
                  <b>
                    {mvpOp.name}
                    <em>{shareDenom > 0 ? `${leaderDigits.format((mvpOp.damage / shareDenom) * 100)}%` : ''}</em>
                  </b>
                </div>
              )}
            </div>
          </header>

          {uplinkOnlyNoDownlink && (
            <div className="d-report-npcap-hint" role="note">
              {missingSettlementTip}
            </div>
          )}

          {hpBar && bossDamagePct !== null && (
            <div className="d-boss-hp-segmented">
              <div className="d-boss-hp-labels">
                <small><b className="d-prts-slash">//</b>首领削血分布（按席位归因）</small>
                <b>{hpBar.headerRightText}</b>
              </div>
              <div className="d-boss-seg-track" role="img" aria-label={`首领削血 ${hpBar.dealtPctText}%`}>
                {hpSegments.map(seg => {
                  const ink = contrastInkForHex(seg.color);
                  const pctText = seg.labelPctText;
                  const segFloorPct = seg.flooredBossHpPct ?? Math.floor(seg.truePct);
                  const estFloorPct = seg.estimatedFlooredBossHpPct ?? segFloorPct;
                  const segTitle = seg.normalizedForDefeat
                    ? `${seg.label}: ${formatTelemetryTotal(seg.effectiveDamage)}（占已记录 ${pctText} · 削血 ${segFloorPct}%）`
                    : seg.hasAllocatedSplit
                      ? `${seg.label}: ${formatTelemetryTotal(seg.estimatedTotalDamage)}（削血 ${estFloorPct}%）`
                      : `${seg.label}: ${seg.residualKind === 'exact' ? '≈' : seg.isLowerBound ? '≥' : ''}${formatTelemetryTotal(seg.effectiveDamage)}（削血 ${seg.isLowerBound ? '≥' : ''}${segFloorPct}%）`;
                  return (
                    <span
                      key={seg.seat}
                      className="d-boss-seg-fill"
                      style={{ width: `${seg.widthPct}%`, background: seg.color }}
                      title={segTitle}
                    >
                      {seg.widthPct >= 10 ? (
                        <em className="d-boss-seg-label" style={{ color: ink }}>
                          <span className="d-boss-seg-name">{seg.label}</span>
                          <b className="d-boss-seg-pct">{pctText}</b>
                        </em>
                      ) : seg.widthPct >= 4.5 ? (
                        <em className="d-boss-seg-label is-compact" style={{ color: ink }}>
                          <b className="d-boss-seg-pct">{pctText}</b>
                        </em>
                      ) : null}
                    </span>
                  );
                })}
                {unattributedWidthPct > 0 && (
                  <span
                    className="d-boss-seg-remain"
                    data-kind="unattributed"
                    style={{ width: `${unattributedWidthPct}%` }}
                    title={
                      halfFieldSummary && halfFieldSummary.otherGroupResidual > 0
                        ? `异侧未拆分余血 ${formatTelemetryTotal(unattributedHp > 0 ? unattributedHp : halfFieldSummary.otherGroupResidual)}（锁定在 ${halfFieldSummary.otherGroupSeats.join('·')}席 区间内）`
                        : `首领已击破，未归因余血 ${formatTelemetryTotal(unattributedHp > 0 ? unattributedHp : Math.max(0, (bossMaxHp ?? 0) - attributedTotalDamage))}（含未入前3席位与其余席位非前3干员伤害）`
                    }
                  >
                    {unattributedWidthPct >= 10 ? (
                      <em data-pct={`${hpBar.unattributedPctText}%`}>{hpBar.unattributedSegmentLabel}</em>
                    ) : unattributedWidthPct >= 4.5 ? (
                      <em>{hpBar.unattributedPctText}%</em>
                    ) : null}
                  </span>
                )}
                {remainPct > 0 && (
                  <span className="d-boss-seg-remain" data-kind="remain" style={{ width: `${remainPct}%` }}>
                    {remainPct >= 10 ? (
                      <em data-pct={`${hpBar.remainPctText}%`}>剩余 {hpBar.remainPctText}%</em>
                    ) : remainPct >= 4.5 ? (
                      <em>{hpBar.remainPctText}%</em>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="d-boss-seg-ruler" aria-hidden="true">
                <span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span>
              </div>
              {halfFieldDisplay && (
                <div
                  className="d-boss-half-field-bar"
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '4px 10px',
                    marginTop: '3px',
                    padding: '4px 8px',
                    background: 'var(--rp-card-inner)',
                    border: '1px solid var(--rp-card-border)',
                    borderLeft: '3px solid var(--rp-accent-2)',
                    borderRadius: '2px',
                    fontSize: '11px',
                    color: 'var(--d-muted)',
                    fontFamily: 'var(--font-mono)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <span style={{ color: 'var(--rp-accent-2)', fontWeight: 700 }}>{halfFieldDisplay.myText}</span>
                  <span aria-hidden="true">·</span>
                  <span style={{ color: 'var(--rp-accent-1)', fontWeight: 700 }}>{halfFieldDisplay.otherText}</span>
                  {halfFieldDisplay.residualText && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{halfFieldDisplay.residualText}</span>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Tier 2: 2-Column Complementary Multi-Chart Matrix */}
        <div className="d-boss-charts-grid">
          {/* Left Panel: Precision Ring Donut + Active Breakdown + Compact Eliminated Footer */}
          <section className="d-boss-panel" aria-label={useSoloOpDonut ? '干员伤害占比环图' : '团队输出贡献环图'}>
            <header className="d-tele-subhead">
              <span><b className="d-prts-slash">//</b>{useSoloOpDonut ? '干员伤害占比' : '团队输出构成'}</span>
              <small>{useSoloOpDonut ? `${opBars.length} 名干员` : `${activeSeatRows.length} 席参战`}</small>
            </header>

            <div className="d-boss-donut-wrap">
              <BossContributionDonut
                slices={donutSlices}
                chart={chart}
                centerValue={
                  !useSoloOpDonut && displayTeamTotal > 0
                    ? formatTelemetryTotal(displayTeamTotal)
                    : defeated ? '100%'
                      : bossDamagePct !== null ? `${leaderDigits.format(bossDamagePct)}%`
                        : formatTelemetryTotal(attributedTotalDamage)
                }
                centerSub={
                  !useSoloOpDonut && displayTeamTotal > 0
                    ? (hasServerTotals || attr.allSeatsExact || attr.hasProportionalSplit ? '全队输出' : '已观测输出')
                    : bossDamagePct !== null ? '削血进度' : '累计输出'
                }
              />

              <div className="d-boss-contrib-list">
                {useSoloOpDonut ? (
                  donutSlices.map(s => {
                    const share = opTotal > 0 ? (s.value / opTotal) * 100 : 0;
                    return (
                      <div key={s.key} className="d-boss-contrib-item">
                        <i style={{ background: s.color }} />
                        <span className="d-boss-contrib-name">{s.label}</span>
                        <b>{formatTelemetryTotal(s.value)}</b>
                        <small>{leaderDigits.format(share)}%</small>
                      </div>
                    );
                  })
                ) : (
                  activeSeatRows.map(row => {
                    const teamShare = hasServerTotals && attr.hasCompleteTeamTotals && attributedTotalDamage > 0 && row.effectiveDamage > 0
                      ? (row.effectiveDamage / attributedTotalDamage) * 100
                      : null;
                    const belowThreshold = row.belowThreshold;
                    const missingBecauseTop3Only = row.damage === null && row.milestoneFloor === null && row.residualKind === null && !hasServerTotals && ((data?.bossOfficial.length ?? 0) > 0 || hasBreakdown);
                    const partialTag = !hasServerTotals && row.damage !== null
                      ? (row.sourceKind === 'uplink' ? (row.isSelf ? '实测' : '上报') : row.sourceKind === 'top3' ? '单卡' : null)
                      : null;
                    const floorPct = row.flooredBossHpPct;
                    const estFloorPct = row.estimatedFlooredBossHpPct;
                    const hasRangeCap = row.effectiveDamage > 0
                      && row.upperBoundDamage !== null
                      && row.upperBoundFlooredPct !== null
                      && floorPct !== null
                      && row.upperBoundFlooredPct > floorPct;
                    const lbPrefix = row.isLowerBound && row.residualKind !== 'exact' ? '≥' : '';
                    const seatSourceTitle = belowThreshold
                      ? '伤害未能达到触发要求（存活但尚未触发首领伤害播报门槛）'
                      : row.isProportionalSplit
                        ? `${formatTelemetryTotal(row.estimatedTotalDamage)}${estFloorPct !== null ? `（削血 ${estFloorPct}%）` : ''}`
                        : row.residualKind === 'exact' && row.residualValue !== null
                        ? (row.fromHalfField
                            ? `2v2 跨场单活精确推算：本半场覆盖率完整，对侧仅该席参战，推算伤害 ≈${formatTelemetryTotal(row.residualValue)}`
                            : `首领已击破，其余席位均为全队口径，按剩余血量推算约为 ${formatTelemetryTotal(row.residualValue)}`)
                        : row.residualKind === 'cap' && row.residualValue !== null
                          ? (row.fromHalfField
                              ? `2v2 异侧半场余血上限：扣除本半场实测与异侧已知单卡后，异侧剩余 ${formatTelemetryTotal(row.residualValue)} 同时包含该席位与异侧队友未入前3干员，故其上限 ≤${formatTelemetryTotal(row.residualValue)}`
                              : `首领已击破，未归因余血 ${formatTelemetryTotal(row.residualValue)} 同时包含该席位与其他席位未入前3的干员，故其伤害上限为 ≤${formatTelemetryTotal(row.residualValue)}`)
                          : row.milestonePct !== null
                            ? (hasRangeCap
                                ? `已触发服务端 ${Math.floor(row.milestonePct)}% 削血达标信号，结合 2v2 半场扣除，区间锁定在 ${formatTelemetryTotal(row.effectiveDamage)} ~ ${formatTelemetryTotal(row.upperBoundDamage!)}（血 ${floorPct}% ~ ${row.upperBoundFlooredPct}%）；R14 转隐藏关时服务端不下发异侧各自精确总伤`
                                : `已触发服务端 ${Math.floor(row.milestonePct)}% 削血达标信号${row.milestoneFloor ? `（下限 ≥ ${formatTelemetryTotal(row.milestoneFloor)}）` : ''}，精确总伤待首领结算同步`)
                            : row.sourceKind === 'uplink'
                              ? (row.isSelf
                                ? '同屏首领房本地实测上行伤害（含本机全部干员及灼燃/策略效果；异侧队友未收到全员结算前仅显示单卡前3）'
                                : '同屏首领房本地实测上行伤害（同屏队友观测合计；最终以服务端全员结算为准）')
                              : row.sourceKind === 'top3'
                                ? (hasRangeCap
                                    ? `异侧首领房单卡前3下限 ${formatTelemetryTotal(row.effectiveDamage)}，结合 2v2 半场扣除，区间锁定在 ${formatTelemetryTotal(row.effectiveDamage)} ~ ${formatTelemetryTotal(row.upperBoundDamage!)}（血 ${floorPct}% ~ ${row.upperBoundFlooredPct}%）；隐藏关转场不下发 R14 全员总伤结算`
                                    : '异侧首领房仅可见服务端单卡前3快照；隐藏关转场不发R14总伤结算，其余输出计入未归因')
                                : missingBecauseTop3Only
                                  ? '异侧首领房仅可见服务端单卡前3快照，该席位暂未进入前3且未收到全员总伤结算包'
                                  : undefined;
                    return (
                      <div
                        key={row.seat}
                        className="d-boss-contrib-item"
                        data-self={row.isSelf}
                        title={seatSourceTitle}
                      >
                        <i style={{ background: row.color }} />
                        <span className="d-boss-contrib-name">{seatName(row.seat, report, perspective)}</span>
                        <b title={row.isProportionalSplit ? seatSourceTitle : (row.damage !== null && row.damage >= 10_000 ? `${row.sourceKind === 'server' ? '精确伤害' : '已观测下限'} ${formatReportNumber(row.damage)}` : undefined)}>
                          {row.isProportionalSplit
                            ? formatTelemetryTotal(row.estimatedTotalDamage)
                            : row.residualKind === 'exact' && row.residualValue !== null
                              ? `≈${formatTelemetryTotal(row.residualValue)}`
                              : row.damage !== null
                                ? `${row.sourceKind === 'top3' || (hasServerTotals && row.sourceKind !== 'server') ? '≥' : ''}${formatTelemetryTotal(row.damage)}`
                                : row.milestoneFloor !== null
                                  ? `≥${formatTelemetryTotal(row.milestoneFloor)}`
                                  : row.residualKind === 'cap' && row.residualValue !== null
                                    ? `≤${formatTelemetryTotal(row.residualValue)}`
                                    : '—'}
                        </b>
                        <small title={seatSourceTitle}>
                          {belowThreshold
                            ? '未达触发门槛'
                            : row.isProportionalSplit
                              ? (estFloorPct !== null ? `血${estFloorPct}%` : '—')
                              : row.residualKind === 'exact' && floorPct !== null
                                ? `${row.fromHalfField ? '跨场推算' : '余血推算'} · 血${floorPct}%`
                                : teamShare !== null
                                  ? (floorPct !== null ? `血${lbPrefix}${floorPct}% · 队 ${leaderDigits.format(teamShare)}%` : `队 ${leaderDigits.format(teamShare)}%`)
                                  : row.residualKind === 'cap'
                                    ? (row.fromHalfField ? '异侧余血上限' : '未入前3 · 余血上限')
                                    : partialTag && floorPct !== null
                                      ? (hasRangeCap
                                          ? `${partialTag} · 血${floorPct}%~${row.upperBoundFlooredPct}%`
                                          : `${partialTag} · 血${lbPrefix}${floorPct}%`)
                                      : partialTag
                                        ? partialTag
                                        : row.milestonePct !== null
                                          ? (hasRangeCap
                                              ? `血${floorPct}%~${row.upperBoundFlooredPct}%`
                                              : `达 ${floorPct ?? Math.floor(row.milestonePct)}%`)
                                          : missingBecauseTop3Only
                                            ? '未入前3'
                                            : floorPct !== null && (row.effectiveDamage > 0 || hasServerTotals)
                                              ? `血${lbPrefix}${floorPct}%`
                                              : '—'}
                        </small>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {!solo && absentSeatRows.length > 0 && (
              <div className="d-boss-dead-strip">
                <span className="d-boss-dead-label">{absentSeatRows.some(row => row.eliminated) && <Skull size={11} />}未参战</span>
                <div className="d-boss-dead-tags">
                  {absentSeatRows.map(row => (
                    <span key={row.seat} className="d-boss-dead-chip">
                      {row.label} <small>{row.absence}</small>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Right Panel: Micro-Grid Ranked Operator Chart (or Seat Column Chart fallback) */}
          <section className="d-boss-panel" aria-label={opBars.length > 0 ? '参战干员首领输出排行' : '各席位首领伤害对比'}>
            {opBars.length > 0 ? (
              <>
                <header className="d-tele-subhead">
                  <span><b className="d-prts-slash">//</b>参战干员首领输出排行（Top {Math.min(BOSS_TOP_OPERATORS_LIMIT, opBars.length)}）</span>
                  <small>
                    {(data?.bossOfficial.length ?? 0) > 0 && (data?.bossUplinkRows.length ?? 0) > 0
                      ? (teamTotalDamage > opTotal * 1.01
                          ? `官方榜+本端共${opBars.length}干员合计 ${formatTelemetryTotal(opTotal)}`
                          : `源自官方榜单与本端上报 · 合计 ${formatTelemetryTotal(opTotal)}`)
                      : (data?.bossOfficial.length ?? 0) > 0
                        ? (teamTotalDamage > opTotal * 1.01
                            ? `官方前${opBars.length}干员合计 ${formatTelemetryTotal(opTotal)}（其余席位见左侧总览）`
                            : `源自官方榜单 · 合计 ${formatTelemetryTotal(opTotal)}`)
                        : hasTeleBossFallback
                          ? `源自实时遥测 · 合计 ${formatTelemetryTotal(opTotal)}`
                          : `源自本端上报 · 合计 ${formatTelemetryTotal(opTotal)}`}
                  </small>
                </header>

                {attr.linkedDamageNote && <small className="d-muted">{attr.linkedDamageNote}</small>}
                <div className="d-boss-op-chart-body">
                  {opBars.slice(0, BOSS_TOP_OPERATORS_LIMIT).map((op, idx) => {
                    const pct = shareDenom > 0 ? (op.damage / shareDenom) * 100 : 0;
                    const barW = Math.max(2.5, (op.damage / opScale.top) * 100);
                    const barColor = solo
                      ? chart.series[idx % chart.series.length]
                      : (seatColorBySeat.get(op.seat) ?? (idx === 0 ? chart.ochre : chart.blue));
                    const unresolvedDiyMidstream = missingOpeningRoster && !op.charId && isUnresolvedDiyOperatorName(op.name);
                    const opNameTitle = unresolvedDiyMidstream
                      ? `${op.name}（本局从 ${earliestObservedRound ? `R${earliestObservedRound}` : '中途'} 接入，错过了开局编队包 down 300，协议后续仅下发槽位号，无法还原他人自选外援具体干员）`
                      : op.name;
                    return (
                      <div key={op.key} className="d-boss-op-row" data-top={idx === 0}>
                        <span className="d-tele-rank">#{String(idx + 1).padStart(2, '0')}</span>
                        <CompactOperatorBadge name={op.name} charId={op.charId} size={24} />
                        <span className="d-boss-op-name">
                          <strong title={opNameTitle}>{op.name}</strong>
                          {!solo && (() => {
                            const ownerLabel = seatDisplayText(op.seat, report);
                            return (
                              <small title={unresolvedDiyMidstream ? opNameTitle : ownerLabel}>
                                <em className="d-seat-dot" style={{ background: barColor }} />
                                <span className="d-boss-op-owner">
                                  {ownerLabel}{unresolvedDiyMidstream ? ' · 中途缺编队表' : ''}
                                </span>
                              </small>
                            );
                          })()}
                        </span>
                        <span className="d-boss-grid-track" aria-hidden="true">
                          {opScale.ticks.slice(1, -1).map(t => (
                            <s key={t} className="d-grid-vtick" style={{ left: `${(t / opScale.top) * 100}%` }} />
                          ))}
                          <i
                            className="d-boss-op-fill"
                            style={{
                              width: `${barW}%`,
                              background: `linear-gradient(90deg, color-mix(in srgb, ${barColor} 74%, transparent), ${barColor})`,
                            }}
                          />
                        </span>
                        <span className="d-boss-op-val">
                          <b>{formatTelemetryTotal(op.damage)}</b>
                          <small>{leaderDigits.format(pct)}%</small>
                        </span>
                      </div>
                    );
                  })}

                  {allocatedOpRows.length > 0 && (
                    <>
                      <div className="d-boss-alloc-divider">
                        <span>{attr.linkedDamageNote ? '未归属伤害与其余单卡' : '其余未上榜干员'}</span>
                        <small>按席位色块归集 · 不占干员排位</small>
                      </div>
                      {allocatedOpRows.map(alloc => {
                        const pct = shareDenom > 0 ? (alloc.damage / shareDenom) * 100 : 0;
                        const barW = Math.max(2.5, (alloc.damage / opScale.top) * 100);
                        const seatColor = seatColorBySeat.get(alloc.seat) ?? resolveSeatChartColor(chart, alloc.seat, alloc.isSelf);
                        const ink = contrastInkForHex(seatColor);
                        const ownerLabel = seatDisplayText(alloc.seat, report);
                        const barBg = `linear-gradient(90deg, color-mix(in srgb, ${seatColor} 58%, transparent), color-mix(in srgb, ${seatColor} 88%, transparent))`;
                        return (
                          <div
                            key={alloc.key}
                            className="d-boss-op-row"
                            data-allocated="true"
                            title={`${ownerLabel} · ${alloc.label}（${alloc.sublabel}）：${formatTelemetryTotal(alloc.damage)}`}
                          >
                            <span className="d-tele-rank">+</span>
                            <span
                              className="d-seat-color-avatar"
                              style={{ width: 24, height: 24, background: seatColor, color: ink }}
                              aria-label={`${ownerLabel}色块`}
                            >
                              {alloc.seat}席
                            </span>
                            <span className="d-boss-op-name">
                              <strong>{alloc.label}</strong>
                              <small className={attr.linkedDamageNote ? 'is-linked' : undefined}>
                                <em className="d-seat-dot" style={{ background: seatColor }} />
                                <span className="d-boss-op-owner">{ownerLabel} · {alloc.sublabel}</span>
                              </small>
                            </span>
                            <span className="d-boss-grid-track" aria-hidden="true">
                              {opScale.ticks.slice(1, -1).map(t => (
                                <s key={t} className="d-grid-vtick" style={{ left: `${(t / opScale.top) * 100}%` }} />
                              ))}
                              <i className="d-boss-op-fill" style={{ width: `${barW}%`, background: barBg }} />
                            </span>
                            <span className="d-boss-op-val">
                              <b>{formatTelemetryTotal(alloc.damage)}</b>
                              <small>{leaderDigits.format(pct)}%</small>
                            </span>
                          </div>
                        );
                      })}
                    </>
                  )}

                  <div className="d-boss-axis-scale" aria-hidden="true">
                    <span /><span /><span />
                    <div className="d-boss-axis-ticks">
                      {opScale.ticks.map(t => (
                        <small key={t}>{formatAxisNumber(t)}</small>
                      ))}
                    </div>
                    <span />
                  </div>
                </div>
              </>
            ) : (
              <>
                <header className="d-tele-subhead">
                  <span><b className="d-prts-slash">//</b>各席位首领伤害柱图</span>
                  <small>合计 {formatTelemetryTotal(teamTotalDamage)}</small>
                </header>
                <BossSeatColumnSvg
                  chart={chart}
                  rows={seatDamages.map(r => ({
                    seat: r.seat,
                    label: r.label,
                    damage: r.effectiveDamage,
                    color: r.color,
                    eliminated: Boolean(r.absence),
                  }))}
                />
              </>
            )}
          </section>
        </div>
      </>
    )}

    {!recorded && (() => {
      const latestObservedRound = Math.max(report?.current ?? 0, report?.rounds.at(-1)?.number ?? 0);
      const firstBossRound = bossRoundList[0] ?? 14;
      const reachedBossRound = Boolean(
        data?.bossEnded
        || data?.phase === 'boss'
        || latestObservedRound >= firstBossRound,
      );
      return (
        <div className="d-report-empty">
          <span>
            {data?.bossEnded
              ? `R${number} Boss 战斗阶段已结束，但未采到伤害。`
              : data?.phase === 'boss'
                ? `已采到 R${number} Boss 开战阶段，尚未采到伤害。`
                : !reachedBossRound
                  ? (latestObservedRound > 0
                      ? `当前对局进行至 R${latestObservedRound}，到达 R${number} 首领战后将自动记录实时伤害与结算。`
                      : `进入卫戍协议并到达 R${number} 首领战后，将自动记录实时伤害与结算。`)
                  : `尚未记录到 R${number} 的 Boss 战伤害。`}
          </span>
          {report && !report.current && reachedBossRound && (
            <span className="d-report-npcap-hint">
              {missingSettlementTip}
            </span>
          )}
          <RoundPreviewLink report={report} number={number} open={onPreview} />
        </div>
      );
    })()}

    {data && hasBreakdown && (
      <details className="d-round-fold">
        <summary>原始 Boss 伤害明细表（{data.bossOfficial.length + data.bossUplinkRows.length} 条）</summary>
        <div className="d-report-table"><table>
          <thead><tr>{['来源', '座位', '参战干员 / 编号', '类型', '伤害'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>
            {seats.filter(seat => data.bossUplink[seat] !== undefined).map(seat => <tr key={`sum-${seat}`}>
              <th scope="row">实时统计合计</th><td>{seatName(seat, report, perspective)}</td><td>—</td><td>—</td><td>{formatReportNumber(data.bossUplink[seat])}</td>
            </tr>)}
            {[...data.bossOfficial, ...data.bossUplinkRows].map((hit, i) => {
              const isEnv = hit.identifier < 0 || hit.charId === '__env__';
              const isSelfHit = hit.seat === (report?.self ?? perspective);
              return (
                <tr key={i}>
                  <th scope="row">{i < data.bossOfficial.length ? '官方榜单' : '实时统计'}</th>
                  <td>{seatName(hit.seat, report, perspective)}</td>
                  <td>
                    {isEnv ? (
                      <span className="d-boss-op">
                        <span>{attr.linkedDamageNote && isSelfHit ? '未归属伤害' : isSelfHit ? '场地/策略伤害' : '分场同步总伤'}</span>
                        <small className="d-muted">{attr.linkedDamageNote && isSelfHit ? '来源未知' : isSelfHit ? '环境' : '同步'}</small>
                      </span>
                    ) : hit.operatorName || hit.charId ? (() => {
                      const clean = normalizeOperatorName(hit.operatorName || '') || hit.operatorName || hit.charId || `#${hit.identifier}`;
                      return (
                        <span className="d-boss-op">
                          <CompactOperatorBadge name={clean} charId={hit.charId} size={20} />
                          <span>{clean}</span>
                          <small className="d-muted">#{hit.identifier}</small>
                        </span>
                      );
                    })() : hit.identifier}
                  </td>
                  <td>{hit.source === null ? '—' : bossSourceLabels[hit.source] ?? '未知'}</td>
                  <td>{formatReportNumber(hit.damage)}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </details>
    )}
  </div>;
}

export interface SelfMidgameGrowthRow {
  key: string;
  charId: string;
  name: string;
  skillIndex?: number;
  uniequipId?: string;
  peakAtk: number;
  peakAtkSpeed: number;
  peakRound: number;
  series: Array<[number, number, number]>;
  totalKills: number;
}

export interface AssistRescueRow {
  key: string;
  seat: number;
  charId: string;
  name: string;
  isGolden: boolean;
  kills: number;
  eliteKills: number;
  victimSeats: number[];
}

export function aggregateSelfMidgameGrowth(report: BattleReport): SelfMidgameGrowthRow[] {
  const byKey = new Map<string, SelfMidgameGrowthRow>();
  const keyByCharId = new Map<string, string>();
  const keyByNormName = new Map<string, string>();

  const selfLineup = report.self !== null ? report.lineups[report.self] : undefined;
  const metaByCharId = new Map<string, { skillIndex?: number; uniequipId?: string }>();
  const metaByNormName = new Map<string, { skillIndex?: number; uniequipId?: string }>();
  if (selfLineup) {
    const collectMeta = (charId?: string, name?: string, skillIndex?: number, uniequipId?: string) => {
      if (!skillIndex && !uniequipId) return;
      if (charId) {
        const prev = metaByCharId.get(charId) ?? {};
        metaByCharId.set(charId, {
          skillIndex: prev.skillIndex || skillIndex,
          uniequipId: prev.uniequipId || uniequipId,
        });
      }
      const norm = normalizeOperatorName(name || '');
      if (norm) {
        const prev = metaByNormName.get(norm) ?? {};
        metaByNormName.set(norm, {
          skillIndex: prev.skillIndex || skillIndex,
          uniequipId: prev.uniequipId || uniequipId,
        });
      }
    };
    for (const u of selfLineup.deployed) collectMeta(u.charId, u.name, u.skillIndex, u.uniequipId);
    for (const u of selfLineup.bench) collectMeta(u.charId, u.name, u.skillIndex, u.uniequipId);
    for (const s of selfLineup.squad) collectMeta(s.charId, s.name, s.skillIndex, s.uniequipId);
  }

  const ensureRow = (charId: string, rawName: string): SelfMidgameGrowthRow | null => {
    const cleanName = normalizeOperatorName(rawName) || rawName.trim() || charId;
    if (!cleanName && !charId) return null;
    const norm = normalizeOperatorName(cleanName) || cleanName;
    let existingKey = (charId ? keyByCharId.get(charId) : undefined) || (norm ? keyByNormName.get(norm) : undefined);
    if (!existingKey) {
      existingKey = charId || norm;
      const meta = (charId ? metaByCharId.get(charId) : undefined) ?? (norm ? metaByNormName.get(norm) : undefined);
      byKey.set(existingKey, {
        key: existingKey,
        charId,
        name: cleanName,
        ...(meta?.skillIndex ? { skillIndex: meta.skillIndex } : {}),
        ...(meta?.uniequipId ? { uniequipId: meta.uniequipId } : {}),
        peakAtk: 0,
        peakAtkSpeed: 0,
        peakRound: 0,
        series: [],
        totalKills: 0,
      });
    }
    const row = byKey.get(existingKey)!;
    if (charId && !row.charId) row.charId = charId;
    if (cleanName && (!row.name || row.name === row.charId)) row.name = cleanName;
    if (charId) keyByCharId.set(charId, existingKey);
    if (norm) keyByNormName.set(norm, existingKey);
    if (!row.skillIndex || !row.uniequipId) {
      const meta = (row.charId ? metaByCharId.get(row.charId) : undefined) ?? (norm ? metaByNormName.get(norm) : undefined);
      if (meta?.skillIndex && !row.skillIndex) row.skillIndex = meta.skillIndex;
      if (meta?.uniequipId && !row.uniequipId) row.uniequipId = meta.uniequipId;
    }
    return row;
  };

  for (const peak of report.selfOperatorPeaks ?? []) {
    const row = ensureRow(peak.charId, peak.name);
    if (!row) continue;
    if (peak.peakAtk > row.peakAtk) {
      row.peakAtk = peak.peakAtk;
      row.peakRound = peak.peakRound || row.peakRound;
    }
    if (peak.peakAtkSpeed > row.peakAtkSpeed) {
      row.peakAtkSpeed = peak.peakAtkSpeed;
    }
    if (peak.series.length > row.series.length) {
      row.series = peak.series;
    }
  }

  for (const r of report.rounds) {
    if (!r.selfKillsByOperator) continue;
    for (const item of r.selfKillsByOperator) {
      if (item.kills <= 0) continue;
      const row = ensureRow(item.charId, item.operatorName);
      if (!row) continue;
      row.totalKills += item.kills;
    }
  }

  return [...byKey.values()].sort(
    (a, b) =>
      b.totalKills - a.totalKills
      || b.peakAtk - a.peakAtk
      || b.peakAtkSpeed - a.peakAtkSpeed
      || a.name.localeCompare(b.name, 'zh-CN'),
  );
}

export function aggregateAssistRescues(report: BattleReport): AssistRescueRow[] {
  const byKey = new Map<string, AssistRescueRow>();
  for (const r of report.rounds) {
    if (!r.assistKillsByOperator) continue;
    for (const item of r.assistKillsByOperator) {
      const cleanName = normalizeOperatorName(item.name) || item.name.trim() || item.charId;
      if (!cleanName || (item.kills <= 0 && item.eliteKills <= 0)) continue;
      const key = `${item.seat}:${item.charId || cleanName}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          key,
          seat: item.seat,
          charId: item.charId,
          name: cleanName,
          isGolden: item.isGolden,
          kills: item.kills,
          eliteKills: item.eliteKills,
          victimSeats: [...item.victimSeats].sort((a, b) => a - b),
        });
      } else {
        existing.kills += item.kills;
        existing.eliteKills += item.eliteKills;
        if (item.isGolden) existing.isGolden = true;
        if (item.charId && !existing.charId) existing.charId = item.charId;
        const merged = new Set([...existing.victimSeats, ...item.victimSeats]);
        existing.victimSeats = [...merged].sort((a, b) => a - b);
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      b.kills - a.kills
      || b.eliteKills - a.eliteKills
      || a.seat - b.seat
      || a.name.localeCompare(b.name, 'zh-CN'),
  );
}

function MidgamePeakSparkline({
  series,
  color,
  gridColor,
}: {
  series: Array<[number, number, number]>;
  color: string;
  gridColor: string;
}) {
  if (series.length < 2) return null;
  const w = 56;
  const h = 22;
  const padX = 2;
  const padY = 3;
  const vals = series.map(pt => pt[1]);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);
  const pts = series.map((pt, idx) => {
    const x = padX + (idx / Math.max(1, series.length - 1)) * (w - padX * 2);
    const y = padY + (1 - (pt[1] - minV) / span) * (h - padY * 2);
    return { x, y, r: pt[0], atk: pt[1] };
  });
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(h - 1).toFixed(1)} L${pts[0].x.toFixed(1)},${(h - 1).toFixed(1)} Z`;
  const peakPt = pts.reduce((best, p) => (p.atk >= best.atk ? p : best), pts[0]);
  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className="d-midgame-sparkline"
      role="img"
      aria-label={`道中攻击成长曲线，峰值 ${Math.round(maxV)}`}
    >
      <line x1={padX} y1={h - 1.5} x2={w - padX} y2={h - 1.5} stroke={gridColor} strokeWidth="0.8" />
      <path d={areaPath} fill={color} fillOpacity="0.18" />
      <path d={linePath} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={peakPt.x} cy={peakPt.y} r="2" fill={color} />
    </svg>
  );
}

export function MidgameGrowthAndAssistPanel({ report }: { report: BattleReport }) {
  const desktopThemeId = useDesktopTheme();
  const [showAllGrowth, setShowAllGrowth] = useState(false);
  const [showAllAssist, setShowAllAssist] = useState(false);

  const growthRows = aggregateSelfMidgameGrowth(report);
  const assistRows = aggregateAssistRescues(report);
  if (growthRows.length === 0 && assistRows.length === 0) return null;

  const chart = getThemeChartPalette(desktopThemeId);
  const visibleGrowth = showAllGrowth ? growthRows : growthRows.slice(0, 3);
  const visibleAssist = showAllAssist ? assistRows : assistRows.slice(0, 3);

  return (
    <section className="d-midgame-dual" aria-label="R1-R13 道中养成巅峰与协防救场">
      <div className="d-midgame-col">
        <header className="d-midgame-head">
          <span>
            <b className="d-prts-slash">//</b>
            R1-R13 道中养成巅峰与防守战功
          </span>
          <span className="d-midgame-badge">[本机实测]</span>
        </header>
        {growthRows.length === 0 ? (
          <p className="d-midgame-empty">本局暂未采集到本机道中养成巅峰或防守击杀记录</p>
        ) : (
          <>
            <div className="d-midgame-list">
              {visibleGrowth.map((row, idx) => {
                const modLabel = row.uniequipId ? formatModuleBadgeLabel(resolveUniequipModule(row.uniequipId)) : '';
                const tagParts = [
                  row.skillIndex && row.skillIndex >= 1 && row.skillIndex <= 3 ? `S${row.skillIndex}` : '',
                  modLabel,
                ].filter(Boolean);
                const statParts = [
                  row.peakAtk > 0 ? `巅峰 ATK ${formatCompactAtk(row.peakAtk)}` : '',
                  row.peakAtkSpeed > 0 ? `ASPD ${Math.round(row.peakAtkSpeed)}` : '',
                ].filter(Boolean);
                return (
                  <div key={row.key} className="d-midgame-row" data-top={idx === 0 || undefined}>
                    <CompactOperatorBadge name={row.name} charId={row.charId} size={26} />
                    <div className="d-midgame-main">
                      <div className="d-midgame-name-line">
                        <strong>{row.name}</strong>
                        {tagParts.length > 0 && (
                          <span className="d-midgame-loadout-tag">{tagParts.join('·')}</span>
                        )}
                      </div>
                      {statParts.length > 0 && (
                        <div
                          className="d-midgame-sub"
                          title={row.peakRound > 0 ? `R${row.peakRound} 达到峰值` : undefined}
                        >
                          {statParts.join(' · ')}
                        </div>
                      )}
                    </div>
                    {row.series.length >= 2 && (
                      <MidgamePeakSparkline
                        series={row.series}
                        color={idx === 0 ? chart.ochre : chart.blue}
                        gridColor={chart.gridLine}
                      />
                    )}
                    <div className="d-midgame-metric">
                      {row.totalKills > 0 ? (
                        <b>道中 {row.totalKills} 杀</b>
                      ) : row.peakRound > 0 ? (
                        <small>R{row.peakRound} 巅峰</small>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {growthRows.length > 3 && (
              <button
                type="button"
                className="d-midgame-more-btn"
                onClick={() => setShowAllGrowth(v => !v)}
              >
                {showAllGrowth ? (
                  <>收起 <ChevronUp size={12} /></>
                ) : (
                  <>展开全部 {growthRows.length} 名 <ChevronDown size={12} /></>
                )}
              </button>
            )}
          </>
        )}
      </div>

      <div className="d-midgame-col">
        <header className="d-midgame-head">
          <span>
            <b className="d-prts-slash">//</b>
            同屏协防救场斩杀归因
          </span>
          <span className="d-midgame-badge">[四席同屏可见]</span>
        </header>
        {assistRows.length === 0 ? (
          <p className="d-midgame-empty">本局暂无同屏协防斩杀记录</p>
        ) : (
          <>
            <div className="d-midgame-list">
              {visibleAssist.map((row, idx) => {
                const seatColor = resolveSeatChartColor(chart, row.seat, report.self === row.seat);
                const victimText = row.victimSeats.length > 0
                  ? `替 ${row.victimSeats.map(s => `${s}席`).join('/')} 兜底斩杀漏怪`
                  : '同屏协防斩杀漏怪';
                return (
                  <div key={row.key} className="d-midgame-row" data-top={idx === 0 || undefined}>
                    <CompactOperatorBadge name={row.name} charId={row.charId} size={26} />
                    <div className="d-midgame-main">
                      <div className="d-midgame-name-line">
                        <em className="d-seat-dot" style={{ background: seatColor }} />
                        <strong>
                          {row.seat}席 · {row.name}{row.isGolden ? '★' : ''}
                        </strong>
                      </div>
                      <div className="d-midgame-sub">
                        {victimText}
                        {row.eliteKills > 0 ? `（含高危 ${row.eliteKills}）` : ''}
                      </div>
                    </div>
                    <div className="d-midgame-metric is-assist">
                      <b>协防 {row.kills} 杀</b>
                    </div>
                  </div>
                );
              })}
            </div>
            {assistRows.length > 3 && (
              <button
                type="button"
                className="d-midgame-more-btn"
                onClick={() => setShowAllAssist(v => !v)}
              >
                {showAllAssist ? (
                  <>收起 <ChevronUp size={12} /></>
                ) : (
                  <>展开全部 {assistRows.length} 名 <ChevronDown size={12} /></>
                )}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
