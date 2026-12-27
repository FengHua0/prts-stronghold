// 青逝痕 Tenkinoko 制作
import { useEffect, useId, useRef, useState } from 'react';
import { Activity, ChevronDown, ChevronRight, Cpu, Flame, Grid3X3, HeartPulse, Shield, Skull, Sparkles, Swords, Users } from 'lucide-react';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import type { TileKind } from '../data/strongholdData';
import { formatModuleBadgeLabel, resolveUniequipModule } from '../data/uniequipModuleMap';
import {
  decodePiecePosition,
  defaultBossRound,
  hasOpeningSquadRoster,
  isUnresolvedDiyOperatorName,
  mapStageIdToBattlefieldId,
  reportLeader,
  REPORT_SEATS,
  type BattleReport,
  type SelfOperatorPeak,
} from './battleReportData';
import { DarkSelectMenu, seatDisplayText, seatName } from './BattleReportPanels';
import { EquipIcon } from './EquipIcon';
import {
  CALIBER_LABELS,
  formatCompactAtk,
  formatTelemetryRate,
  formatTelemetryTotal,
  isSoloMode,
  operatorRateForCaliber,
  SCOPE_LABELS,
  type CombatTelemetrySnapshot,
  type EquipUnit,
  type OperatorTelemetry,
  type PieceUnit,
  type SeatLineup,
  type TelemetryCaliber,
  type TelemetryMetricMode,
  type TimelinePoint,
} from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import { useDesktopTheme } from './desktopTheme';
import {
  buildSmoothSplinePath,
  contrastInkForHex,
  formatAxisNumber,
  getThemeChartPalette,
  niceTicks,
  PRTS_FONT_NUM,
  PRTS_FONT_SANS,
  resolveSeatChartColor,
  type ThemeChartPalette,
} from './prtsChartKit';
import { computeTelemetryAllocatedRows } from './bossAttribution';
import { useChartFontScale, useChartHostWidth } from './useChartViewport';

const pctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const secFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export function CompactOperatorBadge({ name, charId, size = 28 }: { name: string; charId?: string; size?: number }) {
  const primaryResolved = resolveOperatorAvatars(name)[0];
  let resolved = primaryResolved;
  if (!resolved?.avatarUrl && charId && charId !== '__env__') {
    const canonicalName = getActiveSeasonCatalog().charIdToOperator[charId];
    if (canonicalName) {
      const byCharId = resolveOperatorAvatars(canonicalName)[0];
      if (byCharId?.avatarUrl || byCharId?.remoteAvatarUrl) {
        resolved = byCharId;
      }
    }
  }
  const candidates = [resolved?.avatarUrl, resolved?.remoteAvatarUrl].filter(
    (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
  );
  const key = `${name}|${charId ?? ''}|${candidates.join('|')}`;
  const [fallbackState, setFallbackState] = useState<{ key: string; idx: number }>({ key, idx: 0 });
  const activeIdx = fallbackState.key === key ? fallbackState.idx : 0;
  const activeSrc = candidates[activeIdx] ?? null;
  const clean = resolved?.cleanName || name;
  return (
    <span className="d-tele-avatar" style={{ width: size, height: size }} title={clean}>
      {activeSrc ? (
        <img
          src={activeSrc}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFallbackState({ key, idx: activeIdx + 1 })}
        />
      ) : (
        <b>{clean.slice(0, 2)}</b>
      )}
    </span>
  );
}

export interface DpsSeriesPoint {
  t: number;
  dps: number;
}

export interface DpsAreaChartModel {
  mode: 'sparse' | 'high_freq';
  peakPt: TimelinePoint;
  sustainedPoints: DpsSeriesPoint[];
  envelopePoints: DpsSeriesPoint[] | null;
  showPointMarkers: boolean;
  maxT: number;
  maxDps: number;
}

const DPS_CHART_WIDTH = 580;
const DPS_CHART_HEIGHT = 176;
const DPS_CHART_PAD_L = 50;
const DPS_CHART_PAD_R = 16;
const DPS_CHART_PAD_T = 24;
const DPS_CHART_PAD_B = 26;
const DPS_CHART_INNER_W = DPS_CHART_WIDTH - DPS_CHART_PAD_L - DPS_CHART_PAD_R;
const DPS_CHART_INNER_H = DPS_CHART_HEIGHT - DPS_CHART_PAD_T - DPS_CHART_PAD_B;

function interpolateTimelineAt(
  sorted: readonly TimelinePoint[],
  t: number,
  pick: (pt: TimelinePoint) => number,
): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (t <= sorted[0].t) return pick(sorted[0]);
  if (t >= sorted[n - 1].t) return pick(sorted[n - 1]);
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = sorted[lo];
  const b = sorted[hi];
  const dt = b.t - a.t;
  if (dt <= 1e-9) return pick(b);
  const ratio = (t - a.t) / dt;
  return pick(a) + (pick(b) - pick(a)) * ratio;
}

function smoothThreePoint(values: readonly number[], sideWeight: number, centerWeight: number): number[] {
  const n = values.length;
  if (n <= 2) return [...values];
  const out = new Array<number>(n);
  out[0] = values[0];
  out[n - 1] = values[n - 1];
  for (let i = 1; i < n - 1; i++) {
    out[i] = sideWeight * values[i - 1] + centerWeight * values[i] + sideWeight * values[i + 1];
  }
  return out;
}

export function buildDpsAreaChartModel(
  timeline: TimelinePoint[],
  targetBuckets?: number,
): DpsAreaChartModel {
  if (!timeline.length) {
    return {
      mode: 'sparse',
      peakPt: { t: 0, dps: 0, total: 0 },
      sustainedPoints: [],
      envelopePoints: null,
      showPointMarkers: false,
      maxT: 1,
      maxDps: 0,
    };
  }

  const peakPt = timeline.reduce((best, p) => (p.dps > best.dps ? p : best), timeline[0]);
  const sorted = [...timeline].sort((a, b) => a.t - b.t);
  const firstT = Math.max(0, sorted[0].t);
  const lastT = Math.max(firstT, sorted[sorted.length - 1].t);
  const maxT = Math.max(1, lastT);

  if (sorted.length <= 20) {
    const sustainedPoints: DpsSeriesPoint[] = sorted.map(p => ({
      t: Math.max(0, p.t),
      dps: Math.max(0, p.dps),
    }));
    let minPixelGap = Number.POSITIVE_INFINITY;
    for (let i = 1; i < sustainedPoints.length; i++) {
      const gapPx = ((sustainedPoints[i].t - sustainedPoints[i - 1].t) / maxT) * DPS_CHART_INNER_W;
      if (gapPx < minPixelGap) minPixelGap = gapPx;
    }
    const maxDps = Math.max(Math.max(0, peakPt.dps), ...sustainedPoints.map(p => p.dps));
    return {
      mode: 'sparse',
      peakPt,
      sustainedPoints,
      envelopePoints: null,
      showPointMarkers: sustainedPoints.length === 1 || minPixelGap >= 16,
      maxT,
      maxDps,
    };
  }

  const span = lastT - firstT;
  if (span <= 1e-6) {
    const avgVal = sorted.reduce((acc, p) => acc + Math.max(0, p.dps), 0) / sorted.length;
    const maxVal = Math.max(avgVal, Math.max(0, peakPt.dps));
    const startT = Math.max(0, firstT - 1);
    return {
      mode: 'sparse',
      peakPt,
      sustainedPoints: [
        { t: startT, dps: startT < firstT ? 0 : avgVal },
        { t: firstT, dps: maxVal },
      ],
      envelopePoints: null,
      showPointMarkers: false,
      maxT,
      maxDps: maxVal,
    };
  }

  const requestedBuckets = targetBuckets !== undefined && Number.isFinite(targetBuckets)
    ? Math.round(targetBuckets)
    : 44;
  const bucketCount = Math.min(52, Math.max(28, requestedBuckets));
  const bucketWidth = span / bucketCount;
  const hasLeadIn = firstT > 1.8;

  let totalMonotonic =
    Number.isFinite(sorted[0].total)
    && Number.isFinite(sorted[sorted.length - 1].total)
    && sorted[sorted.length - 1].total > sorted[0].total;
  if (totalMonotonic) {
    for (let i = 1; i < sorted.length; i++) {
      if (!Number.isFinite(sorted[i].total) || sorted[i].total < sorted[i - 1].total - 1e-6) {
        totalMonotonic = false;
        break;
      }
    }
  }

  const bucketDpsSum = new Array<number>(bucketCount).fill(0);
  const bucketSampleCount = new Array<number>(bucketCount).fill(0);
  const bucketMaxDps = new Array<number>(bucketCount).fill(0);
  for (const pt of sorted) {
    const k = Math.min(bucketCount - 1, Math.max(0, Math.floor(((pt.t - firstT) / span) * bucketCount)));
    const d = Math.max(0, pt.dps);
    bucketDpsSum[k] += d;
    bucketSampleCount[k] += 1;
    if (d > bucketMaxDps[k]) bucketMaxDps[k] = d;
  }

  const peakBucketIdx = Math.min(
    bucketCount - 1,
    Math.max(0, Math.floor(((peakPt.t - firstT) / span) * bucketCount)),
  );

  const rawSustained = new Array<number>(bucketCount);
  const rawPulse = new Array<number>(bucketCount);
  const bucketTimes = new Array<number>(bucketCount);

  for (let k = 0; k < bucketCount; k++) {
    const bStart = firstT + k * bucketWidth;
    const bEnd = k === bucketCount - 1 ? lastT : firstT + (k + 1) * bucketWidth;
    const bMid = (bStart + bEnd) / 2;
    const dt = Math.max(1e-6, bEnd - bStart);

    let sustainedVal: number;
    if (totalMonotonic) {
      const totStart = interpolateTimelineAt(sorted, bStart, p => p.total);
      const totEnd = interpolateTimelineAt(sorted, bEnd, p => p.total);
      sustainedVal = Math.max(0, (totEnd - totStart) / dt);
    } else if (bucketSampleCount[k] > 0) {
      sustainedVal = bucketDpsSum[k] / bucketSampleCount[k];
    } else {
      sustainedVal = Math.max(0, interpolateTimelineAt(sorted, bMid, p => p.dps));
    }

    const pulseVal = bucketSampleCount[k] > 0
      ? bucketMaxDps[k]
      : Math.max(sustainedVal, interpolateTimelineAt(sorted, bMid, p => p.dps));

    rawSustained[k] = sustainedVal;
    rawPulse[k] = Math.max(sustainedVal, pulseVal);

    if (k === peakBucketIdx) {
      bucketTimes[k] = Math.max(0, peakPt.t);
    } else if (k === bucketCount - 1) {
      bucketTimes[k] = lastT;
    } else if (k === 0 && !hasLeadIn) {
      bucketTimes[k] = firstT;
    } else {
      bucketTimes[k] = bMid;
    }
  }

  const smoothedSustained = smoothThreePoint(rawSustained, 0.22, 0.56);
  const smoothedPulse = smoothThreePoint(rawPulse, 0.15, 0.70);
  const envelopeValues = smoothedPulse.map((val, idx) => Math.max(smoothedSustained[idx], val));
  envelopeValues[peakBucketIdx] = Math.max(Math.max(0, peakPt.dps), smoothedSustained[peakBucketIdx]);

  const sustainedPoints: DpsSeriesPoint[] = [];
  const envelopePoints: DpsSeriesPoint[] = [];
  if (hasLeadIn) {
    const leadInT = Math.max(0, firstT - Math.min(2.0, bucketWidth));
    sustainedPoints.push({ t: leadInT, dps: 0 });
    envelopePoints.push({ t: leadInT, dps: 0 });
  }
  for (let k = 0; k < bucketCount; k++) {
    sustainedPoints.push({ t: bucketTimes[k], dps: smoothedSustained[k] });
    envelopePoints.push({ t: bucketTimes[k], dps: envelopeValues[k] });
  }
  if (peakBucketIdx === bucketCount - 1 && lastT - peakPt.t > 1e-4) {
    const tailSustained = smoothedSustained[bucketCount - 1];
    const tailPulse = Math.max(tailSustained, Math.max(0, sorted[sorted.length - 1].dps));
    sustainedPoints.push({ t: lastT, dps: tailSustained });
    envelopePoints.push({ t: lastT, dps: tailPulse });
  }

  const maxDps = Math.max(
    Math.max(0, peakPt.dps),
    ...sustainedPoints.map(p => p.dps),
    ...envelopePoints.map(p => p.dps),
  );

  return {
    mode: 'high_freq',
    peakPt,
    sustainedPoints,
    envelopePoints,
    showPointMarkers: false,
    maxT,
    maxDps,
  };
}

function estimateSvgTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 127 ? 1.02 : 0.6;
  }
  return Math.ceil(units * fontSize);
}

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  margin = 0,
): boolean {
  return (
    ax - margin < bx + bw
    && ax + aw + margin > bx
    && ay - margin < by + bh
    && ay + ah + margin > by
  );
}

function closeAreaPath(linePath: string, pts: readonly { x: number; y: number }[], baseY: number): string {
  if (!linePath || pts.length < 2) return '';
  const first = pts[0];
  const last = pts[pts.length - 1];
  return `${linePath} L ${last.x.toFixed(1)},${baseY.toFixed(1)} L ${first.x.toFixed(1)},${baseY.toFixed(1)} Z`;
}

function DpsAreaChart({ timeline, operators, avgDps, chart }: {
  timeline: TimelinePoint[];
  operators: OperatorTelemetry[];
  avgDps: number | null;
  chart: ThemeChartPalette;
}) {
  const uid = useId();
  const plotHostRef = useRef<HTMLDivElement>(null);
  const { factor: fontFactor } = useChartFontScale();
  const measuredW = useChartHostWidth(plotHostRef, DPS_CHART_WIDTH, { min: 280, max: 1680 });
  const barGradId = `prts-dps-bar-${uid}`;
  const sustainedGradId = `prts-dps-sustained-${uid}`;
  const pulseGradId = `prts-dps-pulse-${uid}`;
  const gridId = `prts-dps-grid-${uid}`;
  const hasCurve = timeline.length >= 2;

  const axisFont = Math.round(10.5 * fontFactor * 10) / 10;
  const badgeFont = Math.round(10 * fontFactor * 10) / 10;

  if (!hasCurve) {
    if (!operators.length) return null;
    const top = operators.slice(0, 8);
    const maxDmg = Math.max(1, ...top.map(o => o.totalDamage));
    const { top: yTop, ticks } = niceTicks(maxDmg, 3);
    const width = measuredW;
    const height = Math.round(172 + (fontFactor - 1) * 32);
    const maxTickW = Math.max(...ticks.map(t => estimateSvgTextWidth(formatAxisNumber(t), axisFont)));
    const padL = Math.max(46, maxTickW + 14);
    const padR = 14;
    const padT = Math.round(18 + (fontFactor - 1) * 8);
    const padB = Math.round(24 + (fontFactor - 1) * 10);
    const innerW = Math.max(120, width - padL - padR);
    const innerH = Math.max(72, height - padT - padB);
    const slotW = innerW / top.length;
    const barW = Math.min(34, Math.max(14, slotW * 0.46));
    const maxNameChars = slotW < 46 ? 3 : slotW < 62 ? 4 : 5;

    return (
      <section className="d-chart-card" aria-label="干员输出柱状对比图">
        <header className="d-chart-head">
          <span><b className="d-prts-slash">//</b>干员输出分布对比</span>
          <small>Top {top.length}</small>
        </header>
        <div ref={plotHostRef} className="d-chart-svg-host">
          <svg
            className="d-prts-svg"
            viewBox={`0 0 ${width} ${height}`}
            style={{ height: `${height}px` }}
            role="img"
            aria-label="干员输出柱状对比图"
          >
            <defs>
              <pattern id={gridId} width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke={chart.gridSubtle} strokeWidth="1" />
              </pattern>
              {top.map((_, i) => {
                const c = chart.series[i % chart.series.length];
                return (
                  <linearGradient key={i} id={`${barGradId}-${i}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c} stopOpacity="0.98" />
                    <stop offset="100%" stopColor={c} stopOpacity="0.62" />
                  </linearGradient>
                );
              })}
            </defs>
            <rect x={padL} y={padT} width={innerW} height={innerH} fill={chart.plotBg} />
            <rect x={padL} y={padT} width={innerW} height={innerH} fill={`url(#${gridId})`} />
            {ticks.map((tick, idx) => {
              const y = padT + innerH - (tick / yTop) * innerH;
              return (
                <g key={tick}>
                  <line x1={padL} y1={y} x2={width - padR} y2={y} stroke={idx === 0 ? chart.axisLine : chart.gridLine} strokeDasharray={idx === 0 ? undefined : '3 3'} />
                  <text x={padL - 6} y={y + axisFont * 0.35} textAnchor="end" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_NUM}>
                    {formatAxisNumber(tick)}
                  </text>
                </g>
              );
            })}
            {top.map((op, i) => {
              const cx = padL + slotW * (i + 0.5);
              const h = Math.max(2, (op.totalDamage / yTop) * innerH);
              const y = padT + innerH - h;
              const c = chart.series[i % chart.series.length];
              return (
                <g key={`${op.seat ?? 0}:${op.charId}`}>
                  <rect x={cx - barW / 2} y={y} width={barW} height={h} fill={`url(#${barGradId}-${i})`} rx="1.5" />
                  <rect x={cx - barW / 2} y={y} width={barW} height={Math.min(2.5, h)} fill={c} />
                  <text x={cx} y={y - 4} textAnchor="middle" fill={chart.labelStrong} fontSize={badgeFont} fontWeight="700" fontFamily={PRTS_FONT_NUM}>
                    {formatAxisNumber(op.totalDamage)}
                  </text>
                  <text x={cx} y={height - 6} textAnchor="middle" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_SANS}>
                    {op.name.slice(0, maxNameChars)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </section>
    );
  }

  const model = buildDpsAreaChartModel(timeline);
  const { peakPt, sustainedPoints, envelopePoints, showPointMarkers, maxT } = model;
  const hasEnvelope = Boolean(envelopePoints && envelopePoints.length >= 2);

  const rawMaxDps = Math.max(10, model.maxDps, avgDps ?? 0);
  const { top: yTop, ticks } = niceTicks(rawMaxDps * 1.06, 4);

  const width = measuredW;
  const baseH = width < 440 ? 168 : 186;
  const height = Math.round(baseH + (fontFactor - 1) * 34);
  const maxTickW = Math.max(...ticks.map(t => estimateSvgTextWidth(formatAxisNumber(t), axisFont)));
  const padL = Math.max(48, maxTickW + 14);
  const padR = 16;
  const padT = Math.round(24 + (fontFactor - 1) * 10);
  const padB = Math.round(24 + (fontFactor - 1) * 10);
  const innerW = Math.max(120, width - padL - padR);
  const innerH = Math.max(76, height - padT - padB);
  const baseY = padT + innerH;

  const toX = (t: number) => Math.min(width - padR, Math.max(padL, padL + (Math.max(0, t) / maxT) * innerW));
  const toY = (v: number) => Math.min(baseY, Math.max(padT, padT + innerH - (Math.max(0, v) / yTop) * innerH));

  const sustainedPts = sustainedPoints.map(p => ({ x: toX(p.t), y: toY(p.dps) }));
  const sustainedLine = buildSmoothSplinePath(sustainedPts);
  const sustainedArea = closeAreaPath(sustainedLine, sustainedPts, baseY);

  const envelopePts = hasEnvelope && envelopePoints
    ? envelopePoints.map(p => ({ x: toX(p.t), y: toY(p.dps) }))
    : null;
  const pulseLine = envelopePts ? buildSmoothSplinePath(envelopePts) : '';
  const pulseArea = envelopePts ? closeAreaPath(pulseLine, envelopePts, baseY) : '';

  const peakX = toX(peakPt.t);
  const peakY = toY(peakPt.dps);
  const lastPt = sustainedPts[sustainedPts.length - 1];
  const avgY = avgDps !== null && avgDps > 0 ? toY(avgDps) : null;
  const xTicks = width < 380 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];

  const badgeMinX = padL + 4;
  const badgeMaxX = width - padR - 4;
  const peakLabel = `${formatAxisNumber(peakPt.dps)}/s`;
  const peakBadgeW = Math.min(badgeMaxX - badgeMinX, Math.max(54, estimateSvgTextWidth(peakLabel, badgeFont) + 14));
  const peakBadgeH = Math.round(badgeFont + 6.5);
  const peakBadgeX = Math.min(badgeMaxX - peakBadgeW, Math.max(badgeMinX, peakX - peakBadgeW / 2));
  const peakBadgeY = Math.max(2, peakY - peakBadgeH - 7);

  let avgBadgeLayout: { x: number; y: number; w: number; h: number; label: string } | null = null;
  if (avgY !== null && avgDps !== null && avgDps > 0) {
    const avgLabel = `均值 ${formatAxisNumber(avgDps)}/s`;
    const avgBadgeW = Math.min(badgeMaxX - badgeMinX, Math.max(82, estimateSvgTextWidth(avgLabel, badgeFont) + 14));
    const avgBadgeH = Math.round(badgeFont + 6.5);
    const rightX = badgeMaxX - avgBadgeW;
    const leftX = badgeMinX;
    const aboveY = avgY - avgBadgeH - 3;
    const belowY = avgY + 3;

    const candidates: Array<{ x: number; y: number; basePenalty: number }> = [
      { x: rightX, y: aboveY, basePenalty: 0 },
      { x: rightX, y: belowY, basePenalty: 2 },
      { x: leftX, y: aboveY, basePenalty: 5 },
      { x: leftX, y: belowY, basePenalty: 7 },
    ];

    let best = candidates[0];
    let bestScore = Number.POSITIVE_INFINITY;
    for (const cand of candidates) {
      let score = cand.basePenalty;
      if (cand.y < padT + 1 || cand.y + avgBadgeH > baseY - 2) score += 1000;
      if (rectsOverlap(cand.x, cand.y, avgBadgeW, avgBadgeH, peakBadgeX, peakBadgeY, peakBadgeW, peakBadgeH, 6)) {
        score += 500;
      }
      if (rectsOverlap(cand.x, cand.y, avgBadgeW, avgBadgeH, peakX - 6, peakY - 6, 12, 12, 4)) {
        score += 400;
      }
      if (lastPt && rectsOverlap(cand.x, cand.y, avgBadgeW, avgBadgeH, lastPt.x - 5, lastPt.y - 5, 10, 10, 4)) {
        score += 220;
      }
      if (peakX >= cand.x - 2 && peakX <= cand.x + avgBadgeW + 2 && cand.y + avgBadgeH >= peakY) {
        score += 35;
      }
      for (const pt of sustainedPts) {
        if (pt.x >= cand.x - 4 && pt.x <= cand.x + avgBadgeW + 4) {
          if (pt.y >= cand.y - 3 && pt.y <= cand.y + avgBadgeH + 3) {
            score += 80;
          } else if (pt.y < cand.y) {
            score += 8;
          }
        }
      }
      if (envelopePts) {
        for (const pt of envelopePts) {
          if (pt.x >= cand.x - 4 && pt.x <= cand.x + avgBadgeW + 4 && pt.y >= cand.y - 2 && pt.y <= cand.y + avgBadgeH + 2) {
            score += 30;
          }
        }
      }
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    const clampedAvgY = Math.min(baseY - avgBadgeH - 1, Math.max(padT + 1, best.y));
    avgBadgeLayout = { x: best.x, y: clampedAvgY, w: avgBadgeW, h: avgBadgeH, label: avgLabel };
  }

  const showTerminalAnchor = Boolean(
    lastPt && Math.hypot(lastPt.x - peakX, lastPt.y - peakY) >= 5.5,
  );

  return (
    <section className="d-chart-card" aria-label="实时 DPS 输出趋势简报">
      <header className="d-chart-head">
        <span><b className="d-prts-slash">//</b>实时 DPS 走势</span>
        <div className="d-round-trend-legend">
          {hasEnvelope ? (
            <>
              <span><i style={{ background: chart.blue }} />持续秒伤</span>
              <span>
                <i
                  style={{
                    background: `linear-gradient(180deg, ${chart.blueSoft}, transparent)`,
                    border: `1px solid ${chart.blue}`,
                    boxSizing: 'border-box',
                  }}
                />
                脉冲包络
              </span>
            </>
          ) : (
            <span><i style={{ background: chart.blue }} />瞬时 DPS</span>
          )}
          {avgY !== null && <span><i style={{ background: chart.ochre }} />全程均值</span>}
          <small>峰值 {formatTelemetryRate(peakPt.dps)} @ {secFmt.format(peakPt.t)}s</small>
        </div>
      </header>
      <div ref={plotHostRef} className="d-chart-svg-host">
        <svg
          className="d-prts-svg"
          viewBox={`0 0 ${width} ${height}`}
          style={{ height: `${height}px` }}
          role="img"
          aria-label="实时秒伤趋势曲线图"
        >
          <defs>
            <pattern id={gridId} width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke={chart.gridSubtle} strokeWidth="1" />
            </pattern>
            {hasEnvelope && (
              <linearGradient id={pulseGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={chart.blue} stopOpacity="0.20" />
                <stop offset="55%" stopColor={chart.ochre} stopOpacity="0.08" />
                <stop offset="100%" stopColor={chart.blueFill} stopOpacity="0.01" />
              </linearGradient>
            )}
            <linearGradient id={sustainedGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={chart.blue} stopOpacity="0.54" />
              <stop offset="48%" stopColor={chart.blueFill} stopOpacity="0.24" />
              <stop offset="100%" stopColor={chart.blueFill} stopOpacity="0.03" />
            </linearGradient>
          </defs>

          <rect x={padL} y={padT} width={innerW} height={innerH} fill={chart.plotBg} />
          <rect x={padL} y={padT} width={innerW} height={innerH} fill={`url(#${gridId})`} />

          {ticks.map((tick, idx) => {
            const y = toY(tick);
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke={idx === 0 ? chart.axisLine : chart.gridLine}
                  strokeWidth={idx === 0 ? 1.2 : 1}
                  strokeDasharray={idx === 0 ? undefined : '3 3'}
                />
                <text x={padL - 7} y={y + axisFont * 0.35} textAnchor="end" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_NUM}>
                  {formatAxisNumber(tick)}
                </text>
              </g>
            );
          })}

          {xTicks.map(f => {
            const x = padL + innerW * f;
            return (
              <g key={`t-${f}`}>
                <line x1={x} y1={baseY} x2={x} y2={baseY + 4} stroke={chart.axisLine} />
                <text
                  x={x}
                  y={height - 5}
                  textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}
                  fill={chart.labelMuted}
                  fontSize={axisFont}
                  fontFamily={PRTS_FONT_NUM}
                >
                  {secFmt.format(maxT * f)}s
                </text>
              </g>
            );
          })}

          {/* Back layer: semi-transparent instantaneous pulse envelope */}
          {hasEnvelope && pulseArea && pulseLine && (
            <g data-layer="pulse-envelope">
              <path d={pulseArea} fill={`url(#${pulseGradId})`} />
              <path
                d={pulseLine}
                fill="none"
                stroke={chart.blue}
                strokeOpacity="0.42"
                strokeWidth="1.05"
                strokeDasharray="3 2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}

          {/* Front layer: sustained DPS main area + glow + crisp stroke */}
          <g data-layer="sustained-area">
            <path d={sustainedArea} fill={`url(#${sustainedGradId})`} />
            <path
              d={sustainedLine}
              fill="none"
              stroke={chart.blue}
              strokeOpacity="0.22"
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={sustainedLine}
              fill="none"
              stroke={chart.blue}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>

          {/* Sparse-only point markers (never rendered for high-frequency streams) */}
          {showPointMarkers && sustainedPts.map((pt, idx) => {
            if (idx === sustainedPts.length - 1) return null;
            if (Math.hypot(pt.x - peakX, pt.y - peakY) < 5.5) return null;
            return (
              <circle
                key={idx}
                cx={pt.x}
                cy={pt.y}
                r="2.4"
                fill={chart.plotBg}
                stroke={chart.blue}
                strokeWidth="1.4"
              />
            );
          })}

          {/* Sustained curve terminal anchor */}
          {showTerminalAnchor && lastPt && (
            <circle
              cx={lastPt.x}
              cy={lastPt.y}
              r="2.6"
              fill={chart.blue}
              stroke={chart.plotBg}
              strokeWidth="1.2"
            />
          )}

          {/* Top-layer annotations: rendered strictly last to guarantee zero occlusion */}
          <g data-layer="annotations">
            {avgY !== null && (
              <line
                x1={padL}
                y1={avgY}
                x2={width - padR}
                y2={avgY}
                stroke={chart.ochre}
                strokeWidth="1.2"
                strokeDasharray="5 4"
                opacity="0.92"
              />
            )}

            {baseY - peakY > 6 && (
              <line
                x1={peakX}
                y1={Math.min(baseY, peakY + 4.5)}
                x2={peakX}
                y2={baseY}
                stroke={chart.ochre}
                strokeWidth="1"
                strokeDasharray="2 3"
                opacity="0.55"
              />
            )}

            <circle cx={peakX} cy={peakY} r="4.2" fill={chart.plotBg} stroke={chart.ochreBright} strokeWidth="1.8" />
            <circle cx={peakX} cy={peakY} r="1.7" fill={chart.ochreBright} />

            {avgBadgeLayout && (
              <g>
                <rect
                  x={avgBadgeLayout.x}
                  y={avgBadgeLayout.y}
                  width={avgBadgeLayout.w}
                  height={avgBadgeLayout.h}
                  rx="2"
                  fill={chart.badgeBg}
                  fillOpacity="0.94"
                  stroke={chart.ochre}
                  strokeOpacity="0.65"
                  strokeWidth="0.9"
                />
                <text
                  x={avgBadgeLayout.x + avgBadgeLayout.w / 2}
                  y={avgBadgeLayout.y + avgBadgeLayout.h * 0.72}
                  textAnchor="middle"
                  fill={chart.ochreBright}
                  fontSize={badgeFont}
                  fontWeight="600"
                  fontFamily={PRTS_FONT_NUM}
                >
                  {avgBadgeLayout.label}
                </text>
              </g>
            )}

            <g>
              <rect
                x={peakBadgeX}
                y={peakBadgeY}
                width={peakBadgeW}
                height={peakBadgeH}
                rx="2"
                fill={chart.badgeBg}
                fillOpacity="0.92"
                stroke={chart.ochreBright}
                strokeOpacity="0.72"
                strokeWidth="0.9"
              />
              <text
                x={peakBadgeX + peakBadgeW / 2}
                y={peakBadgeY + peakBadgeH * 0.72}
                textAnchor="middle"
                fill={chart.ochreBright}
                fontSize={badgeFont}
                fontWeight="700"
                fontFamily={PRTS_FONT_NUM}
              >
                {peakLabel}
              </text>
            </g>
          </g>
        </svg>
      </div>
    </section>
  );
}

function CompositionDonut({ operators, totalDamage, shareDenom, metric, midstream = false, isProtocolPartial = false, chart }: {
  operators: OperatorTelemetry[];
  totalDamage: number;
  shareDenom?: number;
  metric: TelemetryMetricMode;
  midstream?: boolean;
  isProtocolPartial?: boolean;
  chart: ThemeChartPalette;
}) {
  if (totalDamage <= 0 || !operators.length) return null;
  const hasChannels = metric === 'damage' && operators.some(o => o.physical > 0 || o.arts > 0 || o.trueDamage > 0 || o.elemental > 0);
  const slices: { label: string; value: number; color: string; title?: string }[] = [];

  if (hasChannels) {
    const phys = operators.reduce((s, o) => s + o.physical, 0);
    const arts = operators.reduce((s, o) => s + o.arts, 0);
    const elem = operators.reduce((s, o) => s + o.elemental, 0);
    const trueD = operators.reduce((s, o) => s + o.trueDamage, 0);
    if (phys > 0) slices.push({ label: '物理', value: phys, color: '#E2E8F0' });
    if (arts > 0) slices.push({ label: '法术', value: arts, color: chart.blue });
    if (elem > 0) slices.push({ label: '元素', value: elem, color: chart.ochre });
    if (trueD > 0) slices.push({ label: '真实', value: trueD, color: chart.crimson });
    const chanSum = phys + arts + elem + trueD;
    const uncategorized = totalDamage - chanSum;
    if (uncategorized > 0 && uncategorized >= Math.max(1, totalDamage * 0.005)) {
      slices.push({ label: '未细分', value: uncategorized, color: chart.slate });
    }
  } else {
    const top = operators.slice(0, 5);
    top.forEach((op, idx) => {
      const val = metric === 'healing' ? op.healing : op.totalDamage;
      if (val > 0) slices.push({ label: op.name, value: val, color: chart.series[idx % chart.series.length] });
    });
    const rest = operators.slice(5).reduce((s, o) => s + (metric === 'healing' ? o.healing : o.totalDamage), 0);
    if (rest > 0) slices.push({ label: '其余干员', value: rest, color: chart.slateLight });
    const slicedSum = slices.reduce((s, x) => s + x.value, 0);
    if (metric === 'damage' && shareDenom && shareDenom > slicedSum) {
      slices.push({
        label: isProtocolPartial ? '其余单卡' : '未归因/其余',
        value: shareDenom - slicedSum,
        color: chart.slate,
        title: isProtocolPartial
          ? '其余未上榜干员伤害汇总于此（下方排行按席位色块拆列）'
          : undefined,
      });
    }
  }

  const sum = slices.reduce((s, x) => s + x.value, 0);
  if (sum <= 0) return null;

  const r = 45;
  const cx = 58;
  const cy = 58;
  const circ = 2 * Math.PI * r;
  const centerTotal = !hasChannels && metric === 'damage' && shareDenom && shareDenom > totalDamage
    ? sum
    : totalDamage;
  const centerLabel = formatTelemetryTotal(centerTotal, midstream);
  const centerFontSize = centerLabel.length <= 5 ? 14 : centerLabel.length <= 7 ? 12.5 : centerLabel.length <= 8 ? 11.5 : 10.5;
  let acc = 0;

  return (
    <section className="d-chart-card d-donut-card" aria-label="输出构成环形图">
      <header className="d-chart-head">
        <span><b className="d-prts-slash">//</b>{hasChannels ? '属性伤害构成' : metric === 'healing' ? '治疗贡献构成' : '主力输出占比'}</span>
        <small>{slices.length} 项</small>
      </header>
      <div className="d-donut-body">
        <svg viewBox="0 0 116 116" className="d-donut-svg" role="img" aria-label="构成环形图">
          <circle cx={cx} cy={cy} r={r} fill="none" stroke={chart.ringTrack} strokeWidth="9.5" />
          {slices.map(sl => {
            const frac = sl.value / sum;
            const len = frac * circ;
            const offset = -acc * circ;
            acc += frac;
            return (
              <circle
                key={sl.label}
                cx={cx}
                cy={cy}
                r={r}
                fill="none"
                stroke={sl.color}
                strokeWidth="9.5"
                strokeDasharray={`${Math.max(1.5, len - 1.5)} ${circ}`}
                strokeDashoffset={offset}
                transform={`rotate(-90 ${cx} ${cy})`}
              />
            );
          })}
          <text x={cx} y={cy - 2} textAnchor="middle" fill={chart.labelStrong} fontSize={centerFontSize} fontWeight="700" fontFamily={PRTS_FONT_NUM}>
            {centerLabel}
          </text>
          <text x={cx} y={cy + 14} textAnchor="middle" fill={chart.labelMuted} fontSize="10" fontFamily={PRTS_FONT_SANS}>
            {metric === 'healing' ? '累计治疗' : '累计输出'}
          </text>
        </svg>
        <ul className="d-donut-legend">
          {slices.map(sl => {
            const pct = (sl.value / sum) * 100;
            return (
              <li key={sl.label} title={sl.title}>
                <i style={{ background: sl.color }} />
                <span className="d-donut-name">{sl.label}</span>
                <span className="d-donut-mini-bar" aria-hidden="true">
                  <em style={{ width: `${Math.max(4, pct)}%`, background: sl.color }} />
                </span>
                <b>{pctFmt.format(pct)}%</b>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function SegmentedEnergyBar({ op, maxValue, metric, rank = 0, chart }: {
  op: OperatorTelemetry;
  maxValue: number;
  metric: TelemetryMetricMode;
  rank?: number;
  chart: ThemeChartPalette;
}) {
  if (metric === 'healing') {
    const width = maxValue > 0 ? Math.min(100, (op.healing / maxValue) * 100) : 0;
    return (
      <div className="d-tele-bar-track" aria-hidden="true">
        <span className="d-tele-seg is-heal" style={{ width: `${width}%`, background: chart.sage }} />
      </div>
    );
  }
  const total = op.totalDamage;
  if (total <= 0 || maxValue <= 0) {
    return <div className="d-tele-bar-track" aria-hidden="true" />;
  }
  const chanSum = op.physical + op.arts + op.elemental + op.trueDamage;
  if (chanSum <= 0) {
    const width = Math.min(100, (total / maxValue) * 100);
    const barColor = chart.series[rank % chart.series.length];
    return (
      <div className="d-tele-bar-track" aria-hidden="true">
        <span
          className="d-tele-seg"
          style={{
            width: `${width}%`,
            background: `linear-gradient(90deg, color-mix(in srgb, ${barColor} 74%, transparent), ${barColor})`,
            borderRight: '2px solid rgba(255, 255, 255, 0.48)',
          }}
          title={`协议总伤 ${formatTelemetryTotal(total)}`}
        />
      </div>
    );
  }
  const uncategorized = total - chanSum;
  const hasUncategorized = uncategorized >= Math.max(1, total * 0.01);
  const denom = hasUncategorized ? total : chanSum;
  const scale = Math.min(100, (total / maxValue) * 100) / denom;
  const physW = op.physical * scale;
  const artsW = op.arts * scale;
  const elemW = op.elemental * scale;
  const trueW = op.trueDamage * scale;
  const restW = hasUncategorized ? uncategorized * scale : 0;
  return (
    <div className="d-tele-bar-track" aria-hidden="true">
      {physW > 0 && <span className="d-tele-seg is-phys" style={{ width: `${physW}%`, background: '#E2E8F0' }} title={`物理 ${formatTelemetryTotal(op.physical)}`} />}
      {artsW > 0 && <span className="d-tele-seg is-arts" style={{ width: `${artsW}%`, background: chart.blue }} title={`法术 ${formatTelemetryTotal(op.arts)}`} />}
      {elemW > 0 && <span className="d-tele-seg is-elem" style={{ width: `${elemW}%`, background: chart.ochre }} title={`元素 ${formatTelemetryTotal(op.elemental)}`} />}
      {trueW > 0 && <span className="d-tele-seg is-true" style={{ width: `${trueW}%`, background: chart.crimson }} title={`真实 ${formatTelemetryTotal(op.trueDamage)}`} />}
      {restW > 0 && <span className="d-tele-seg" style={{ width: `${restW}%`, background: chart.slate }} title={`未细分 ${formatTelemetryTotal(uncategorized)}`} />}
    </div>
  );
}

export const MICRO_BOARD_STORAGE_KEY = 'prts.telemetry.showMicroBoard.v1';

const DIR_GLYPHS: Readonly<Record<'up' | 'right' | 'down' | 'left', { arrow: string; label: string }>> = {
  up: { arrow: '↑', label: '上' },
  right: { arrow: '→', label: '右' },
  down: { arrow: '↓', label: '下' },
  left: { arrow: '←', label: '左' },
};

function readSavedMicroBoardPref(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MICRO_BOARD_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export interface MicroBoardCellUnit {
  instId: number;
  name: string;
  shortLabel: string;
  charId: string;
  isGolden: boolean;
  dir: 'up' | 'right' | 'down' | 'left';
  arrow: string;
  isDevice: boolean;
  x: number;
  y: number;
}

export interface MicroBoardModel {
  mapId: string;
  mapLabel: string;
  rows: number;
  cols: number;
  tiles: TileKind[][];
  unitsByCell: Map<string, MicroBoardCellUnit>;
  placedCount: number;
}

export function buildMicroBoardModel(stageId: string, deployed: readonly PieceUnit[]): MicroBoardModel | null {
  const decodedEntries: Array<{ unit: PieceUnit; x: number; y: number; dir: 'up' | 'right' | 'down' | 'left'; isDevice: boolean }> = [];
  for (const unit of deployed) {
    const coord = decodePiecePosition(unit.position, unit.posMeta, {
      charId: unit.charId,
      chessId: unit.chessId,
    });
    if (!coord) continue;
    decodedEntries.push({ unit, x: coord.x, y: coord.y, dir: coord.dir, isDevice: coord.isDevice });
  }
  if (decodedEntries.length === 0) return null;

  const bfId = mapStageIdToBattlefieldId(stageId);
  const catalogMap = bfId ? getActiveSeasonCatalog().maps.find(m => m.id === bfId) : undefined;
  let rows: number;
  let cols: number;
  let tiles: TileKind[][];
  let offsetX = 0;
  let offsetY = 0;
  if (catalogMap && catalogMap.tiles.length > 0 && catalogMap.tiles[0]?.length) {
    rows = catalogMap.tiles.length;
    cols = catalogMap.tiles[0].length;
    tiles = catalogMap.tiles;
  } else {
    const minX = Math.min(...decodedEntries.map(e => e.x));
    const maxX = Math.max(...decodedEntries.map(e => e.x));
    const minY = Math.min(...decodedEntries.map(e => e.y));
    const maxY = Math.max(...decodedEntries.map(e => e.y));
    offsetX = minX < 0 ? -minX : 0;
    offsetY = minY < 0 ? -minY : 0;
    cols = Math.max(6, Math.min(10, maxX + offsetX + 1));
    rows = Math.max(4, Math.min(6, maxY + offsetY + 1));
    tiles = Array.from({ length: rows }, () => Array.from({ length: cols }, () => 'ground' as TileKind));
  }

  const unitsByCell = new Map<string, MicroBoardCellUnit>();
  for (const entry of decodedEntries) {
    const x = Math.max(0, Math.min(cols - 1, entry.x + offsetX));
    const y = Math.max(0, Math.min(rows - 1, entry.y + offsetY));
    const cellKey = `${x},${y}`;
    if (unitsByCell.has(cellKey)) continue;
    const clean = normalizeOperatorName(entry.unit.name) || entry.unit.name;
    const shortLabel = /^[A-Za-z0-9]/.test(clean)
      ? clean.slice(0, 4)
      : Array.from(clean).slice(0, 2).join('');
    unitsByCell.set(cellKey, {
      instId: entry.unit.instId,
      name: entry.unit.name,
      shortLabel,
      charId: entry.unit.charId,
      isGolden: entry.unit.isGolden,
      dir: entry.dir,
      arrow: DIR_GLYPHS[entry.dir].arrow,
      isDevice: entry.isDevice,
      x,
      y,
    });
  }

  return {
    mapId: catalogMap?.id ?? '',
    mapLabel: catalogMap?.shortName || catalogMap?.name || `${cols}×${rows} 战术网格`,
    rows,
    cols,
    tiles,
    unitsByCell,
    placedCount: unitsByCell.size,
  };
}

function MicroTacticalBoard({ model }: { model: MicroBoardModel }) {
  return (
    <div className="d-micro-board" aria-label={`微缩站位沙盘 ${model.mapLabel}`}>
      <div className="d-micro-board-head">
        <span>{model.mapLabel}</span>
        <small>{model.placedCount} 枚在场定位</small>
      </div>
      <div
        className="d-micro-board-grid"
        style={{ gridTemplateColumns: `repeat(${model.cols}, minmax(0, 1fr))` }}
      >
        {model.tiles.map((rowTiles, y) =>
          rowTiles.map((tileKind, x) => {
            const placed = model.unitsByCell.get(`${x},${y}`);
            const dirInfo = placed ? DIR_GLYPHS[placed.dir] : null;
            return (
              <div
                key={`${x},${y}`}
                className={`d-micro-cell is-${tileKind}${placed ? ' has-unit' : ''}${placed?.isGolden ? ' is-gold' : ''}${placed?.isDevice ? ' is-device' : ''}`}
                title={placed
                  ? `${placed.name} (${x},${y}) 朝向${dirInfo?.label ?? ''}${placed.isDevice ? ' · 装置/陷阱' : ''}`
                  : undefined}
              >
                {placed && (
                  <>
                    <span className="d-micro-unit-name">{placed.shortLabel}</span>
                    <i className="d-micro-unit-dir" aria-hidden="true">{placed.arrow}</i>
                  </>
                )}
              </div>
            );
          }),
        )}
      </div>
    </div>
  );
}

export function SeatLineupsStrip({ report, lineups, solo, defaultShowMicroBoard }: {
  report: BattleReport;
  lineups: Record<number, SeatLineup>;
  solo: boolean;
  defaultShowMicroBoard?: boolean;
}) {
  const [showMicroBoard, setShowMicroBoard] = useState<boolean>(() =>
    defaultShowMicroBoard !== undefined ? defaultShowMicroBoard : readSavedMicroBoardPref(),
  );
  const toggleMicroBoard = () => {
    setShowMicroBoard(prev => {
      const next = !prev;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(MICRO_BOARD_STORAGE_KEY, next ? '1' : '0');
        }
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const seats = solo ? ([1] as const) : REPORT_SEATS;
  const activeSeats = seats.filter(s => lineups[s]);
  if (!activeSeats.length) return null;

  const selfPeakByChar = new Map<string, SelfOperatorPeak>();
  const selfPeakByName = new Map<string, SelfOperatorPeak>();
  for (const peak of report.selfOperatorPeaks ?? []) {
    if (peak.charId && !selfPeakByChar.has(peak.charId)) selfPeakByChar.set(peak.charId, peak);
    const norm = normalizeOperatorName(peak.name);
    if (norm && !selfPeakByName.has(norm)) selfPeakByName.set(norm, peak);
  }

  return (
    <section className="d-tele-lineups" aria-label="当前场内阵容与策略家">
      <header className="d-tele-subhead">
        <span><Users size={13} />{solo ? '当前场内阵容与策略家' : '四席实时场内阵容与策略家'}</span>
        <small>仅展示当前已部署与整备席干员（不含未抽取牌库）</small>
      </header>
      <div className="d-tele-lineup-grid" data-solo={solo}>
        {activeSeats.map(s => {
          const info = lineups[s]!;
          const isSelfSeat = report.self === s;
          const effShopLevel = Math.max(info.shopLevel ?? 0, report.shopLevels?.[s] ?? 0) || null;
          const elimRound = report.eliminated[s];
          const isEliminated = elimRound !== undefined;
          const equipByInstId = new Map<number, EquipUnit>();
          for (const eq of info.equips) {
            if (eq.instId > 0) equipByInstId.set(eq.instId, eq);
          }
          const attachedEquipIds = new Set<number>();
          const resolveUnitEquips = (unit: PieceUnit): EquipUnit[] => {
            if (!unit.equipIds?.length) return [];
            const list: EquipUnit[] = [];
            for (const eid of unit.equipIds) {
              const found = equipByInstId.get(eid);
              if (found) {
                attachedEquipIds.add(found.instId);
                list.push(found);
              }
            }
            return list;
          };
          const deployedWithMeta = info.deployed.map(unit => ({
            unit,
            wornEquips: resolveUnitEquips(unit),
          }));
          const benchWithMeta = info.bench.map(unit => ({
            unit,
            wornEquips: resolveUnitEquips(unit),
          }));
          const unattachedEquips = info.equips.filter(eq => !attachedEquipIds.has(eq.instId));
          const microBoard = buildMicroBoardModel(report.stageId ?? '', info.deployed);

          return (
            <article key={s} className="d-tele-lineup-card" data-self={isSelfSeat} data-eliminated={isEliminated}>
              <div className="d-tele-lineup-top">
                {solo ? <strong>本机单兵席</strong> : seatName(s, report)}
                <div className="d-tele-badges">
                  {isEliminated && <span className="d-seat-elim-tag"><Skull size={10} />R{elimRound}阵亡</span>}
                  {effShopLevel && <span className="d-tele-chip is-accent">{effShopLevel}本</span>}
                  {info.strategist && <span className="d-tele-chip">{info.strategist}</span>}
                  {info.pieceCount > 0 && (
                    <span className="d-tele-chip">
                      {info.bench.length === 0 && info.deployed.length > 0
                        ? `持有 ${info.pieceCount} 枚`
                        : info.bench.length > 0
                          ? `在场 ${info.deployedCount} / 整备 ${info.bench.length}`
                          : `在场 ${info.deployedCount}/${info.pieceCount}`}
                    </span>
                  )}
                  {microBoard && (
                    <button
                      type="button"
                      className={`d-tele-board-toggle${showMicroBoard ? ' is-open' : ''}`}
                      aria-expanded={showMicroBoard}
                      onClick={toggleMicroBoard}
                      title={showMicroBoard ? '收起微缩站位沙盘' : '展开在场干员微缩站位沙盘'}
                    >
                      <Grid3X3 size={11} />
                      <span>{showMicroBoard ? '收起站位' : '站位'}</span>
                    </button>
                  )}
                </div>
              </div>

              {showMicroBoard && microBoard && <MicroTacticalBoard model={microBoard} />}

              {deployedWithMeta.length > 0 && (
                <div className="d-lineup-row-group">
                  <small className="d-lineup-label">在场</small>
                  <div className="d-tele-op-bricks">
                    {deployedWithMeta.map(({ unit, wornEquips }) => {
                      const skillTag = unit.skillIndex && unit.skillIndex >= 1 && unit.skillIndex <= 3
                        ? `S${unit.skillIndex}`
                        : '';
                      const modLabel = formatModuleBadgeLabel(resolveUniequipModule(unit.uniequipId));
                      const peak = isSelfSeat
                        ? ((unit.charId ? selfPeakByChar.get(unit.charId) : undefined)
                          ?? selfPeakByName.get(normalizeOperatorName(unit.name)))
                        : undefined;
                      const selfAtk = isSelfSeat
                        ? (unit.peakAtk && unit.peakAtk > 0
                            ? unit.peakAtk
                            : unit.finalAtk && unit.finalAtk > 0
                              ? unit.finalAtk
                              : peak?.peakAtk && peak.peakAtk > 0
                                ? peak.peakAtk
                                : 0)
                        : 0;
                      const selfSpd = isSelfSeat
                        ? (unit.peakAtkSpeed && unit.peakAtkSpeed > 0
                            ? unit.peakAtkSpeed
                            : unit.finalAtkSpeed && unit.finalAtkSpeed > 0
                              ? unit.finalAtkSpeed
                              : peak?.peakAtkSpeed && peak.peakAtkSpeed > 0
                                ? peak.peakAtkSpeed
                                : 0)
                        : 0;
                      const showSelfStats = isSelfSeat && (selfAtk > 0 || selfSpd > 0);
                      const showTeammatePotential = !isSelfSeat && unit.potential !== undefined && unit.potential >= 2;
                      const titleParts = [
                        `${unit.name}${unit.isGolden ? '（进阶金卡）' : ''}`,
                        [skillTag, modLabel].filter(Boolean).join('·'),
                        unit.potential && unit.potential >= 2 ? `潜能${unit.potential}` : '',
                        wornEquips.length ? `装备：${wornEquips.map(e => `${e.name}${e.isGolden ? '★' : ''}`).join('、')}` : '',
                      ].filter(Boolean);

                      return (
                        <div
                          key={unit.instId}
                          className={`d-tele-op-brick${unit.isGolden ? ' is-gold' : ''}${showSelfStats || wornEquips.length > 0 ? ' is-rich' : ''}`}
                          title={titleParts.join(' · ')}
                        >
                          <div className="d-tele-op-brick-main">
                            <span className="d-tele-op-av-wrap">
                              <CompactOperatorBadge name={unit.name} charId={unit.charId} size={28} />
                            </span>
                            <div className="d-tele-op-brick-body">
                              <div className="d-tele-op-brick-name">
                                <span>{unit.name}</span>
                                {unit.isGolden && <b className="d-gold-star">★</b>}
                                {skillTag && <i className="d-op-skill-chip">{skillTag}</i>}
                                {modLabel && <i className="d-op-mod-chip">{modLabel}</i>}
                                {showTeammatePotential && (
                                  <small className="d-op-pot-tag">潜能{unit.potential}</small>
                                )}
                              </div>
                              {wornEquips.length > 0 && (
                                <div className="d-tele-op-equips">
                                  {wornEquips.map(eq => (
                                    <span key={eq.instId} className={`d-tele-op-eq-chip${eq.isGolden ? ' is-gold' : ''}`}>
                                      <EquipIcon trapId={eq.trapId} name={eq.name} size={13} />
                                      <span>{eq.name}{eq.isGolden ? '★' : ''}</span>
                                    </span>
                                  ))}
                                </div>
                              )}
                              {showSelfStats && (
                                <div className="d-tele-op-stats">
                                  {selfAtk > 0 && <span>巅峰 {formatCompactAtk(selfAtk)}</span>}
                                  {selfAtk > 0 && selfSpd > 0 && <em aria-hidden="true">·</em>}
                                  {selfSpd > 0 && <span>+{Math.round(selfSpd)}速</span>}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {benchWithMeta.length > 0 && (
                <div className="d-lineup-row-group">
                  <small className="d-lineup-label">整备</small>
                  <div className="d-tele-squad-chips">
                    {benchWithMeta.map(({ unit, wornEquips }) => {
                      const skillTag = unit.skillIndex && unit.skillIndex >= 1 && unit.skillIndex <= 3
                        ? `S${unit.skillIndex}`
                        : '';
                      const modLabel = formatModuleBadgeLabel(resolveUniequipModule(unit.uniequipId));
                      return (
                        <span key={unit.instId} className={`d-tele-op-pill is-bench${unit.isGolden ? ' is-gold' : ''}`}>
                          <CompactOperatorBadge name={unit.name} charId={unit.charId} size={16} />
                          <span>{unit.name}</span>
                          {unit.isGolden && <b className="d-gold-star">★</b>}
                          {(skillTag || modLabel) && (
                            <small className="d-op-inline-meta">{[skillTag, modLabel].filter(Boolean).join('·')}</small>
                          )}
                          {wornEquips.map(eq => (
                            <span key={eq.instId} className={`d-tele-op-eq-chip${eq.isGolden ? ' is-gold' : ''}`}>
                              <EquipIcon trapId={eq.trapId} name={eq.name} size={12} />
                              <span>{eq.name}{eq.isGolden ? '★' : ''}</span>
                            </span>
                          ))}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {unattachedEquips.length > 0 && (
                <div className="d-lineup-row-group">
                  <small className="d-lineup-label">{attachedEquipIds.size > 0 ? '未穿戴' : '装备'}</small>
                  <div className="d-tele-squad-chips">
                    {unattachedEquips.map(eq => (
                      <span key={eq.instId} className={`d-tele-equip-pill${eq.isGolden ? ' is-gold' : ''}`}>
                        <EquipIcon trapId={eq.trapId} name={eq.name} size={16} />
                        <span>{eq.name}{eq.isGolden ? '★' : ''}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {info.deployed.length === 0 && info.bench.length === 0 && (
                <small className="d-muted">本回合尚无在场棋子快照（等待准备期/购买更新）</small>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

export function BattleReportTelemetry({ report }: { report?: BattleReport }) {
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
  const [caliber, setCaliber] = useState<TelemetryCaliber>('active');
  const [metric, setMetric] = useState<TelemetryMetricMode>('damage');
  const [selectedRound, setSelectedRound] = useState<number | 'live'>('live');
  const [seatFilter, setSeatFilter] = useState<number | 'all'>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const rootTele = report?.telemetry ?? null;
  const roundNumbers = rootTele ? Object.keys(rootTele.rounds).map(Number).sort((a, b) => a - b) : [];
  const activeSnap: CombatTelemetrySnapshot | null =
    rootTele && selectedRound !== 'live' && rootTele.rounds[selectedRound]
      ? rootTele.rounds[selectedRound]
      : rootTele;

  const solo = isSoloMode(report?.mode);
  const lineups = report?.lineups ?? {};

  if (!report || (!activeSnap && !Object.keys(lineups).length)) {
    return (
      <section className="d-tele-empty">
        <Cpu size={20} />
        <div>
          <h3>当前未进入卫戍协议对局（纯抓包零注入安全模式）</h3>
          <p>
            为保障官服账号 100% 安全、绝不触发「环境存在异常」，本工具采用<strong>纯网络抓包（零内存注入 / 零挂钩）</strong>。
            常规单人关卡（主线 / 肉鸽 / 剿灭）在客户端本地运算无协议帧，因此不会读取其战斗内存；进入<strong>卫戍协议（独立模拟：极速模拟 / 规程等级 · 同盟模拟）</strong>后，本页将自动呈现实时在场阵容与首领战干员输出图表及估算 DPS。
          </p>
        </div>
      </section>
    );
  }

  const midstream = activeSnap?.coverage === 'midstream';
  const allOperators = activeSnap?.operators ?? [];
  const multiSeats = [...new Set(allOperators.flatMap(o => (o.seat ? [o.seat] : [])))].sort((a, b) => a - b);
  const visibleOps = allOperators
    .filter(op => seatFilter === 'all' || op.seat === seatFilter)
    .filter(op => (metric === 'healing' ? op.healing > 0 || op.onField : op.totalDamage > 0 || op.onField))
    .sort((a, b) =>
      metric === 'healing'
        ? b.healing - a.healing || b.totalDamage - a.totalDamage
        : b.totalDamage - a.totalDamage || b.healing - a.healing,
    );

  const maxPrimary = Math.max(
    1,
    ...visibleOps.map(op => (metric === 'healing' ? op.healing : op.totalDamage)),
  );
  const totalMetricSum = visibleOps.reduce(
    (s, op) => s + (metric === 'healing' ? op.healing : op.totalDamage),
    0,
  );
  const allOperatorDamageSum = allOperators.reduce((acc, item) => acc + Math.max(0, item.totalDamage), 0);
  const stageDeviceDamage = (activeSnap?.stageDevices ?? []).reduce((acc, dev) => acc + Math.max(0, dev.totalDamage), 0);
  const isCoopBossProtocolTele = Boolean(
    metric === 'damage'
    && seatFilter === 'all'
    && activeSnap
    && activeSnap.scope === 'coop_boss'
    && (activeSnap.coverage === 'protocol' || activeSnap.source === 'protocol_wire')
    && activeSnap.teamTotalDamage > 0,
  );
  const operatorShareDenom = isCoopBossProtocolTele
    ? Math.max(allOperatorDamageSum, activeSnap!.teamTotalDamage - stageDeviceDamage)
    : totalMetricSum;
  const effectiveDisplayTotal = isCoopBossProtocolTele
    ? Math.max(totalMetricSum, activeSnap!.teamTotalDamage)
    : totalMetricSum;
  const pool = activeSnap?.enemyPool;
  const timeline = activeSnap?.timeline ?? [];
  const durationSec = activeSnap?.logicSeconds ?? null;
  const avgDps = durationSec && durationSec > 0 ? effectiveDisplayTotal / durationSec : null;
  const latestRoundSnap = selectedRound === 'live' && roundNumbers.length > 1
    ? report.telemetry?.rounds[roundNumbers[roundNumbers.length - 1]]
    : undefined;
  const chartAvgDps = (() => {
    if (latestRoundSnap && timeline.length > 0) {
      const lastPt = timeline[timeline.length - 1];
      const dur = latestRoundSnap.logicSeconds && latestRoundSnap.logicSeconds > 0 ? latestRoundSnap.logicSeconds : lastPt.t;
      const tot = lastPt.total > 0 ? lastPt.total : latestRoundSnap.teamTotalDamage;
      if (dur > 0 && tot > 0) return tot / dur;
    }
    return avgDps;
  })();
  const peakDps = timeline.length > 0 ? Math.max(...timeline.map(p => p.dps)) : avgDps;
  const currentDps = timeline.length > 0 ? timeline[timeline.length - 1].dps : avgDps;
  const activeBossRoundNo = selectedRound !== 'live'
    ? selectedRound
    : (roundNumbers.length > 0 ? roundNumbers[roundNumbers.length - 1] : defaultBossRound(report));
  const activeBossRow = activeBossRoundNo !== null
    ? report.rounds.find(r => r.number === activeBossRoundNo)
    : undefined;
  const isBossDefeated = Boolean(
    activeBossRoundNo !== null && report.defeatedBossRounds.includes(activeBossRoundNo),
  );
  const hasServerBossTotals = Boolean(
    activeBossRow && (
      activeBossRow.bossStatus === 'settlement'
      || Object.values(activeBossRow.bossDamage).some(v => v > 0)
    ),
  );
  const serverBossDamageTotal = activeBossRow && hasServerBossTotals
    ? Object.values(activeBossRow.bossDamage).reduce((sum, v) => sum + v, 0)
    : null;
  const isProtocolBossBar = Boolean(pool?.boss && activeSnap?.coverage === 'protocol');
  const displayBossMaxHp = (activeBossRow?.bossHp && activeBossRow.bossHp > 0 ? activeBossRow.bossHp : null)
    ?? (pool?.boss ? pool.boss.maxHp : (pool?.liveMaxHp ?? 0));
  const activeRoundObservedDmg = activeBossRow
    ? (activeBossRow.bossOfficial.reduce((s, h) => s + h.damage, 0)
        || Object.values(activeBossRow.bossUplink).reduce((s, v) => s + v, 0))
    : totalMetricSum;
  const hasLiveBossHp = activeBossRow?.bossLiveHp !== null && activeBossRow?.bossLiveHp !== undefined;
  const displayBossRemainHp = isBossDefeated
    ? 0
    : hasLiveBossHp
      ? Math.max(0, activeBossRow!.bossLiveHp!)
      : isProtocolBossBar && serverBossDamageTotal !== null
        ? Math.max(0, displayBossMaxHp - serverBossDamageTotal)
        : (pool?.boss ? pool.boss.hp : (pool?.liveHp ?? 0));
  const bossBarUnknownRemain = Boolean(isProtocolBossBar && !isBossDefeated && !hasServerBossTotals && !hasLiveBossHp);
  const missingOpeningRoster = !hasOpeningSquadRoster(report) && !report.mode;
  const earliestObservedRound = report.rounds.length ? Math.min(...report.rounds.map(r => r.number)) : null;
  const allocatedRows = metric === 'damage' && activeSnap?.coverage === 'protocol'
    ? computeTelemetryAllocatedRows({
        report,
        selectedRound,
        seatFilter,
        shareDenom: operatorShareDenom,
        resolveOwner: seat => seatDisplayText(seat, report),
      })
    : [];
  const rowMaxPrimary = Math.max(maxPrimary, ...allocatedRows.map(a => a.damage));

  return (
    <div className="d-tele-shell">
      {activeSnap && (
        <header className="d-tele-toolbar">
          <div className="d-tele-scope-group">
            <span className="d-tele-scope-badge" data-scope={activeSnap.scope}>
              <Cpu size={13} />
              {SCOPE_LABELS[activeSnap.scope]}
            </span>
            {activeSnap.stageName && <strong className="d-tele-stage">{activeSnap.stageName}</strong>}
            {activeSnap.retainedRound !== null && (
              <span className="d-tele-retain-chip" title="休整选牌期自动保留上一轮防守伤害供复盘">
                冻结复盘 · R{activeSnap.retainedRound} 防守
              </span>
            )}
            <span className="d-tele-coverage" data-coverage={activeSnap.coverage}>
              {activeSnap.coverage === 'protocol'
                ? '卫戍协议实采'
                : midstream
                  ? '中途接入 (≥下限)'
                  : '精准计时'}
            </span>
            {durationSec !== null && (
              <span className="d-tele-clock">
                交战时长 <b>{secFmt.format(durationSec)}s</b>
              </span>
            )}
          </div>

          <div className="d-tele-controls">
            {roundNumbers.length > 1 && (
              <DarkSelectMenu
                ariaLabel="切换回合伤害记录"
                compact
                value={selectedRound === 'live' ? 'live' : String(selectedRound)}
                options={[
                  { value: 'live', label: '全部累计' },
                  ...roundNumbers.map(r => ({ value: String(r), label: `R${r} 首领快照` })),
                ]}
                onChange={next => setSelectedRound(next === 'live' ? 'live' : Number(next))}
              />
            )}
            {!solo && multiSeats.length > 1 && (
              <div
                className="d-tele-seg-btns"
                role="group"
                aria-label="席位筛选"
                style={{ maxWidth: '100%', flexWrap: 'nowrap', overflowX: 'auto' }}
              >
                <button
                  type="button"
                  aria-pressed={seatFilter === 'all'}
                  onClick={() => setSeatFilter('all')}
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  全队
                </button>
                {multiSeats.map(s => {
                  const seatText = seatDisplayText(s, report);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={seatFilter === s}
                      title={seatText}
                      onClick={() => setSeatFilter(s)}
                      style={{
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                        maxWidth: '148px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                        {seatText}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {activeSnap.coverage !== 'protocol' && (
              <>
                <div className="d-tele-seg-btns" role="group" aria-label="统计维度">
                  <button type="button" aria-pressed={metric === 'damage'} onClick={() => setMetric('damage')} style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                    <Swords size={12} />输出
                  </button>
                  <button type="button" aria-pressed={metric === 'healing'} onClick={() => setMetric('healing')} style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                    <HeartPulse size={12} />治疗
                  </button>
                </div>
                <div className="d-tele-seg-btns" role="group" aria-label="秒伤口径">
                  {(Object.keys(CALIBER_LABELS) as TelemetryCaliber[]).map(key => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={caliber === key}
                      title={CALIBER_LABELS[key].tip}
                      onClick={() => setCaliber(key)}
                      style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    >
                      {CALIBER_LABELS[key].short}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </header>
      )}

      {/* Top 5-Cell Industrial Telemetry KPI Bar */}
      {visibleOps.length > 0 && (
        <section className="d-tele-kpi-grid" aria-label="核心伤害指标">
          <div className="d-tele-kpi is-highlight">
            <small>当前实时 DPS</small>
            <strong>{formatTelemetryRate(currentDps)}</strong>
          </div>
          <div className="d-tele-kpi">
            <small>全程平均 DPS</small>
            <strong>{formatTelemetryRate(avgDps)}</strong>
          </div>
          <div className="d-tele-kpi">
            <small>峰值脉冲 DPS</small>
            <strong className="is-cyan">{formatTelemetryRate(peakDps)}</strong>
          </div>
          <div className="d-tele-kpi">
            <small>交战时长</small>
            <strong>{durationSec !== null ? `${secFmt.format(durationSec)}s` : '—'}</strong>
          </div>
          <div className="d-tele-kpi">
            <small>累计{metric === 'healing' ? '治疗' : '总伤'}</small>
            <strong>{formatTelemetryTotal(effectiveDisplayTotal, midstream)}</strong>
          </div>
        </section>
      )}

      {/* Dual Visual Charts: Trend Area SVG + Composition Donut SVG */}
      {visibleOps.length > 0 && (
        <div className="d-tele-charts-grid">
          <DpsAreaChart timeline={timeline} operators={visibleOps} avgDps={chartAvgDps} chart={chart} />
          <CompositionDonut operators={visibleOps} totalDamage={totalMetricSum} shareDenom={operatorShareDenom} metric={metric} midstream={midstream} isProtocolPartial={isCoopBossProtocolTele} chart={chart} />
        </div>
      )}

      {pool && (pool.liveMaxHp > 0 || pool.defeatedCount > 0 || pool.boss) && (
        <section className="d-tele-enemy-bar" aria-label="在场敌方实时血池">
          <div className="d-tele-enemy-meta">
            <span>
              <Flame size={13} />
              {pool.boss ? `首领 · ${(pool.boss.name && pool.boss.name !== '本局首领' && pool.boss.name !== '首领单位' ? pool.boss.name : '') || (activeBossRoundNo !== null ? reportLeader(report, activeBossRoundNo)?.name : '') || pool.boss.name}` : '战场敌方实时血池'}
            </span>
            <span>
              {isBossDefeated ? (
                <>已击破 · 剩余生命 <b>0</b>{' / '}{formatTelemetryTotal(displayBossMaxHp)}</>
              ) : bossBarUnknownRemain ? (
                <>首领总血量 <b>{formatTelemetryTotal(displayBossMaxHp)}</b>{' · '}前3单卡已观测 {formatTelemetryTotal(activeRoundObservedDmg || totalMetricSum)}（非实时剩余血量）</>
              ) : (
                <>剩余生命 <b>{formatTelemetryTotal(displayBossRemainHp)}</b>{' / '}{formatTelemetryTotal(displayBossMaxHp)}</>
              )}
            </span>
            {pool.respawnResets > 0 && <span className="d-tele-rebirth">阶段重生 ×{pool.respawnResets}</span>}
          </div>
          <div className="d-tele-hp-track" aria-hidden="true">
            <span
              style={{
                width: `${
                  isBossDefeated
                    ? 0
                    : displayBossMaxHp > 0
                      ? Math.min(
                          100,
                          bossBarUnknownRemain
                            ? ((activeRoundObservedDmg || totalMetricSum) / displayBossMaxHp) * 100
                            : (displayBossRemainHp / displayBossMaxHp) * 100,
                        )
                      : 0
                }%`,
              }}
            />
          </div>
        </section>
      )}

      {activeSnap && visibleOps.length > 0 && (
        <section className="d-tele-matrix" aria-label="干员伤害明细">
          <div className="d-tele-legend">
            <span>干员输出排行 · {effectiveDisplayTotal > totalMetricSum + 1 ? '已归因' : '合计'} <strong>{formatTelemetryTotal(totalMetricSum, midstream)}</strong></span>
            {metric === 'damage' && activeSnap.coverage !== 'protocol' && (
              <div className="d-tele-channel-key">
                <span><i className="is-phys" style={{ background: '#E2E8F0' }} />物理</span>
                <span><i className="is-arts" style={{ background: chart.blue }} />法术</span>
                <span><i className="is-elem" style={{ background: chart.ochre }} />元素</span>
                <span><i className="is-true" style={{ background: chart.crimson }} />真实</span>
              </div>
            )}
          </div>

          <div className="d-tele-rows">
            {visibleOps.map((op, index) => {
              const rowKey = `${op.seat ?? 0}:${op.charId}`;
              const expanded = expandedKey === rowKey;
              const primaryVal = metric === 'healing' ? op.healing : op.totalDamage;
              const share = operatorShareDenom > 0 ? (primaryVal / operatorShareDenom) * 100 : 0;
              const rate = operatorRateForCaliber(op, caliber, metric);
              const summonPct = op.totalDamage > 0 && op.summonDamage > 0
                ? Math.round((op.summonDamage / op.totalDamage) * 100)
                : 0;
              const unresolvedDiyMidstream = missingOpeningRoster
                && (!op.charId || /^slot_\d+$/.test(op.charId))
                && isUnresolvedDiyOperatorName(op.name);
              const opTitle = unresolvedDiyMidstream
                ? `${op.name}（本局从 ${earliestObservedRound ? `R${earliestObservedRound}` : '中途'} 接入，错过了开局编队包 down 300，协议后续仅下发槽位号，无法还原他人自选外援具体干员；整局从开局抓包可自动还原）`
                : op.name;

              return (
                <div key={rowKey} className="d-tele-item" data-expanded={expanded}>
                  <button
                    type="button"
                    className="d-tele-row"
                    aria-expanded={expanded}
                    onClick={() => setExpandedKey(expanded ? null : rowKey)}
                  >
                    <span className="d-tele-rank">#{String(index + 1).padStart(2, '0')}</span>
                    <CompactOperatorBadge name={op.name} charId={op.charId} size={30} />
                    <span className="d-tele-ident">
                      <strong>
                        <span className="d-op-name-clip" title={opTitle}>{op.name}</span>
                        {op.onField && <i className="d-tele-onfield" title="当前在场" />}
                      </strong>
                      <small title={unresolvedDiyMidstream ? opTitle : undefined}>
                        {!solo && op.seat ? `${seatDisplayText(op.seat, report)} · ` : ''}
                        {unresolvedDiyMidstream ? '中途缺编队表 · ' : ''}
                        {summonPct > 0 ? `召唤物 ${summonPct}%` : op.hits ? `有效记录 ${op.hits} 次` : '参战干员'}
                      </small>
                    </span>
                    <SegmentedEnergyBar op={op} maxValue={rowMaxPrimary} metric={metric} rank={index} chart={chart} />
                    <span className="d-tele-total">
                      <b>{formatTelemetryTotal(primaryVal, midstream)}</b>
                      <small>{pctFmt.format(share)}%</small>
                    </span>
                    <span className="d-tele-rate">
                      <b>{formatTelemetryRate(rate)}</b>
                      <small>{activeSnap.coverage === 'protocol' ? '估算 DPS' : CALIBER_LABELS[caliber].short}</small>
                    </span>
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>

                  {expanded && (
                    <div className="d-tele-drawer">
                      <div className="d-tele-drawer-grid">
                        <div><span>累计输出</span><b>{formatTelemetryTotal(op.totalDamage, midstream)}</b></div>
                        <div><span>全队占比</span><b className="c-elem" style={{ color: chart.ochre }}>{pctFmt.format(share)}%</b></div>
                        <div><span>估算/激战秒伤</span><b className="c-arts" style={{ color: chart.blue }}>{formatTelemetryRate(op.activeDps)}</b></div>
                        {op.physical > 0 && <div><span>物理伤害</span><b>{formatTelemetryTotal(op.physical, midstream)}</b></div>}
                        {op.arts > 0 && <div><span>法术伤害</span><b className="c-arts" style={{ color: chart.blue }}>{formatTelemetryTotal(op.arts, midstream)}</b></div>}
                        {op.elemental > 0 && <div><span>元素伤害</span><b className="c-elem" style={{ color: chart.ochre }}>{formatTelemetryTotal(op.elemental, midstream)}</b></div>}
                        {op.trueDamage > 0 && <div><span>真实伤害</span><b className="c-true" style={{ color: chart.crimson }}>{formatTelemetryTotal(op.trueDamage, midstream)}</b></div>}
                        {op.healing > 0 && <div><span>直接治疗</span><b className="c-heal" style={{ color: chart.sage }}>{formatTelemetryTotal(op.healing, midstream)}</b></div>}
                        {op.pulseDps !== null && <div><span>5s 脉冲</span><b>{formatTelemetryRate(op.pulseDps)}</b></div>}
                        {op.spanDps !== null && <div><span>在场均伤</span><b>{formatTelemetryRate(op.spanDps)}</b></div>}
                        {op.activeSeconds !== null && (
                          <div><span>交战时长</span><b>{secFmt.format(op.activeSeconds)}s</b></div>
                        )}
                        {op.shieldGuarded !== null && (
                          <div><span><Shield size={11} />护盾实吸</span><b>{formatTelemetryTotal(op.shieldGuarded)}</b></div>
                        )}
                        {op.overkillTrimmed !== null && (
                          <div><span>过量剥离</span><b>{formatTelemetryTotal(op.overkillTrimmed)}</b></div>
                        )}
                      </div>

                      {op.children.length > 0 && (
                        <div className="d-tele-summons">
                          <h4><Sparkles size={12} />本体与召唤物归并拆解</h4>
                          <ul>
                            <li>
                              <span>{op.name}（本体）</span>
                              <b>{formatTelemetryTotal(Math.max(0, op.totalDamage - op.summonDamage), midstream)}</b>
                            </li>
                            {op.children.map(child => (
                              <li key={child.unitId}>
                                <span>{child.name}（召唤物）</span>
                                <b>{formatTelemetryTotal(child.totalDamage, midstream)}</b>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {allocatedRows.length > 0 && (
              <>
                <div className="d-boss-alloc-divider is-tele">
                  <span>{allocatedRows.some(row => row.label === '未归属伤害') ? '未归属伤害与其余单卡' : '其余未上榜干员'}</span>
                  <small>按席位色块归集 · 不占干员排位</small>
                </div>
                {allocatedRows.map(alloc => {
                  const seatColor = resolveSeatChartColor(chart, alloc.seat, alloc.isSelf);
                  const ink = contrastInkForHex(seatColor);
                  const ownerLabel = seatDisplayText(alloc.seat, report);
                  const share = operatorShareDenom > 0 ? (alloc.damage / operatorShareDenom) * 100 : 0;
                  const barW = Math.max(2.5, (alloc.damage / Math.max(1, rowMaxPrimary)) * 100);
                  const estRate = durationSec && durationSec > 0 ? alloc.damage / durationSec : null;
                  const barBg = `linear-gradient(90deg, color-mix(in srgb, ${seatColor} 58%, transparent), color-mix(in srgb, ${seatColor} 88%, transparent))`;
                  return (
                    <div
                      key={alloc.key}
                      className="d-tele-item"
                      data-allocated="true"
                      title={`${ownerLabel} · ${alloc.label}（${alloc.sublabel}）：${formatTelemetryTotal(alloc.damage)}`}
                    >
                      <div className="d-tele-row is-static">
                        <span className="d-tele-rank">+</span>
                        <span
                          className="d-seat-color-avatar"
                          style={{ width: 30, height: 30, background: seatColor, color: ink }}
                          aria-label={`${ownerLabel}色块`}
                        >
                          {alloc.seat}席
                        </span>
                        <span className="d-tele-ident">
                          <strong><span className="d-op-name-clip">{alloc.label}</span></strong>
                          <small>{ownerLabel} · {alloc.sublabel}</small>
                        </span>
                        <span className="d-tele-bar-track" aria-hidden="true">
                          <span className="d-tele-bar-fill" style={{ width: `${barW}%`, background: barBg }} />
                        </span>
                        <span className="d-tele-total">
                          <b>{formatTelemetryTotal(alloc.damage)}</b>
                          <small>{pctFmt.format(share)}%</small>
                        </span>
                        <span className="d-tele-rate">
                          <b>{formatTelemetryRate(estRate)}</b>
                          <small>余量 DPS</small>
                        </span>
                        <span aria-hidden="true" style={{ width: 14 }} />
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </div>

          {activeSnap.stageDevices.length > 0 && (
            <details className="d-round-fold d-tele-devices">
              <summary>场地装置独立统计 · {activeSnap.stageDevices.length} 项（不计入干员输出占比）</summary>
              <div className="d-tele-device-list">
                {activeSnap.stageDevices.map(dev => (
                  <div key={dev.unitId}>
                    <span>{dev.name}</span>
                    <b>{formatTelemetryTotal(dev.totalDamage, midstream)}</b>
                  </div>
                ))}
              </div>
            </details>
          )}
        </section>
      )}

      {visibleOps.length === 0 && (
        <section className="d-tele-empty is-compact">
          <Cpu size={18} />
          <div>
            <h3>当前为普通备战 / 防守回合，进入首领战后自动汇入干员输出图表与 DPS</h3>
            <p>
              卫戍协议普通防守波次不下发逐干员伤害明细；进入首领波次（极速模拟 R9 / 其余模拟 R14·R15）后，将实时呈现干员输出排行、趋势面积图与占比环。下方为当前实局场内阵容快照。
            </p>
          </div>
        </section>
      )}

      <SeatLineupsStrip report={report} lineups={lineups} solo={solo} />
    </div>
  );
}
