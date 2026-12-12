// 青逝痕 Tenkinoko 制作
import { groupEnemyOutcomes, hasBossDamage, REPORT_SEATS, reportLeader, roundMetrics, roundUncoveredTotal,
  type BattleReport, type BattleRound, type EnemyOutcome } from './battleReportData';
import { isSkippedAssistInferred, laneKinds, roundOutcome, sumMetrics, type LaneMetric } from './battleRoundOutcome';
import { formatTelemetryRate, formatTelemetryTotal, isSoloMode, isSoloStageMode } from './combatTelemetry';
import {
  BOSS_TOP_OPERATORS_LIMIT,
  buildBossHpBarLayout,
  computeBossAttribution,
  formatHalfFieldReconciliationLabel,
} from './bossAttribution';
import { formatCovenantChipLabel, formatCovenantChipTitle, visibleSeatCovenants } from './covenantBonds';
import { formatModuleBadgeLabel, resolveUniequipModule } from '../data/uniequipModuleMap';
import { REPORT_BRAND, type ReportBrand } from '../brand/productBrand';
import type { ReportRecord } from './battleReports';

const digits = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 20 });
const ratio = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const outcomeLabels = { clean: '全队无漏', assisting: '协防中', covered: '已兜住', partial: '部分兜住', breached: '全队均漏' };
const hasCounts = (table: Record<number, number> | undefined | null) => Boolean(table && Object.keys(table).length > 0);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const exact = (value: number | undefined): LaneMetric => value === undefined ? undefined : { value };

export function isCombatRound(row: BattleRound) {
  return ['self', 'assist', 'boss', 'settle', 'end'].includes(row.phase) || row.selfLeaks != null
    || row.allPlayersLeaked || row.bossEnded || hasBossDamage(row) || (row.waveConfirmed?.length ?? 0) > 0
    || (row.assistPairs?.length ?? 0) > 0 || (row.unattributedAssists ?? 0) > 0 || row.uncoveredStatus === 'reported'
    || ['reported', 'skipped'].includes(row.assistsStatus)
    || [row.leaks, row.leakMinimums, row.assists, row.uncoveredLeaks, row.hpCosts].some(hasCounts)
    || (row.rows ?? []).some(wave => (wave.leaked ?? 0) > 0 || (wave.enemies ?? []).some(e => (e.leaked ?? 0) > 0)
      || (!row.bossGroups && wave.seat !== null && (wave.leaked === 0 || (wave.enemies ?? []).some(e => e.leaked === 0))));
}

export function exportCount(metric: LaneMetric) {
  if (!metric) return '—';
  const n = digits.format(metric.value);
  return metric.quality === 'minimum' ? `≥${n}` : metric.quality === 'estimated' ? `≈${n}` : n;
}

function enemyList(kinds: EnemyOutcome[], total: number | undefined) {
  const grouped = groupEnemyOutcomes(kinds);
  const count = sum(grouped.map(enemy => enemy.count));
  if (total === undefined) return grouped;
  const known = count <= total ? count : 0;
  const result = count <= total ? grouped : [];
  if (total > known) result.push({ id: '', name: '未记录怪种', count: total - known, unitPower: null });
  return result;
}

function waveEscapes(waves: BattleRound['rows']) {
  const kinds = groupEnemyOutcomes(waves.flatMap(wave => wave.enemies.flatMap(e => e.id && e.leaked
    ? [{ id: e.id, name: e.name, count: e.leaked, unitPower: e.power }] : [])));
  const count = sum(waves.map(wave => wave.leaked ?? sum(wave.enemies.map(e => e.leaked ?? 0))));
  return { kinds, count };
}

function describeRound(row: BattleRound, report: BattleReport, live: boolean) {
  // 文档是全队口径，不随页面上临时切换的观察席位变化。
  const outcome = roundOutcome(row, report, null, live);
  const unassigned = waveEscapes(row.rows.filter(w => row.bossGroups || w.seat === null));
  const lanes = REPORT_SEATS.map(seat => {
    const [leaks, helps] = roundMetrics(row, seat, report.self);
    const wave = waveEscapes(row.bossGroups ? [] : row.rows.filter(w => w.seat === seat));
    const confirmed = !row.bossGroups && row.waveConfirmed.includes(seat);
    const minimum = Math.max(wave.count, row.leakMinimums[seat] ?? 0);
    const observedLeaks: LaneMetric = confirmed && wave.count >= minimum ? exact(wave.count)
      : minimum > 0 ? { value: minimum, quality: 'minimum' } : undefined;
    const local = seat === report.self ? row.selfLeaks : null;
    const metric = local === null && row.leaks[seat] === undefined && observedLeaks &&
      (!observedLeaks.quality || observedLeaks.value > (leaks?.value ?? 0)) ? observedLeaks : leaks ?? observedLeaks;
    const own = seat === report.self && row.selfLeakEnemies?.length ? groupEnemyOutcomes(row.selfLeakEnemies) : null;
    const conflict = local !== null && row.leaks[seat] !== undefined && local !== row.leaks[seat];
    // 两份明细可能指向同一批逃脱；只用同席、同总数且包含本路证据的完整波次替代，不相加。
    const completeWave = own && confirmed && !conflict && !metric?.quality && wave.count === metric?.value
      && sum(wave.kinds.map(e => e.count)) === wave.count
      && own.every(e => wave.kinds.some(w => w.id === e.id && w.count >= e.count));
    const assisted = groupEnemyOutcomes(row.assistEnemies.filter(e => e.owner === seat));
    const baseKinds = own && !completeWave ? own : conflict ? [] : wave.kinds;
    const kinds = baseKinds.length ? baseKinds : (!conflict && assisted.length ? assisted : []);
    const pairs = sum(row.assistPairs.filter(p => p.killer === seat && p.owner !== seat).map(p => p.count));
    const elimRound = report.eliminated[seat];
    const eliminatedBeforeRound = elimRound !== undefined && elimRound < row.number;
    // 未归属波次参与下限时，也不能把本路已排除的协防数再加回来。
    const waveCount = local === null ? wave.count : Math.min(local, wave.count);
    return { seat, leaks: metric, kinds: enemyList(kinds, metric?.quality === 'estimated' ? undefined : metric?.value), waveCount,
      helps: helps ?? (pairs ? { value: pairs, quality: 'minimum' as const }
        : !eliminatedBeforeRound && ((outcome.tone === 'clean' && !unassigned.count) || row.assistsStatus === 'skipped') ? exact(0) : undefined) };
  });
  const solo = isSoloMode(report.mode);
  const aliveSeats = solo
    ? 1
    : REPORT_SEATS.filter(seat => {
        const elimRound = report.eliminated[seat];
        return elimRound === undefined || elimRound >= row.number;
      }).length;
  const activeLeakLanes = lanes.filter(lane => {
    const elimRound = report.eliminated[lane.seat];
    return elimRound === undefined || elimRound >= row.number || Boolean(lane.leaks);
  });
  const activeHelpLanes = lanes.filter(lane => {
    const elimRound = report.eliminated[lane.seat];
    return elimRound === undefined || elimRound >= row.number || Boolean(lane.helps);
  });
  let gross = sumMetrics(activeLeakLanes.map(lane => lane.leaks));
  if (unassigned.count) {
    const waveMinimum = unassigned.count + sum(lanes.map(lane => lane.waveCount));
    if (!gross || waveMinimum > gross.value) gross = { value: waveMinimum, quality: 'minimum' };
  }
  if (report.self === null && row.selfLeaks !== null && (!gross || row.selfLeaks > gross.value))
    gross = { value: row.selfLeaks, quality: 'minimum' };
  const skippedInferred = isSkippedAssistInferred(row, report);
  if (!solo && outcome.tone === 'breached' && !skippedInferred && (!gross || gross.quality)) {
    const minimum = sum(activeLeakLanes.map(lane => {
      if (lane.seat === report.self && row.selfLeaks !== null) return row.selfLeaks;
      const elimRound = report.eliminated[lane.seat];
      const aliveInRound = elimRound === undefined || elimRound >= row.number;
      const observed = Math.max(
        row.leakMinimums[lane.seat] ?? 0,
        lane.leaks && lane.leaks.quality !== 'estimated' ? lane.leaks.value : 0,
      );
      return aliveInRound ? Math.max(1, observed) : observed;
    }));
    gross = { value: Math.max(minimum, gross?.quality === 'minimum' ? gross.value : 0), quality: 'minimum' };
  }
  const disputedClean = outcome.tone === 'clean' && (gross?.value ?? 0) > 0;
  const tone = disputedClean ? 'unknown' : outcome.tone;
  const remaining = roundUncoveredTotal(row, report.self);
  const hasUncoveredBreakdown = Object.keys(row.uncoveredLeaks).length > 0;
  const skippedAllLeakedNoBreakdown = (row.allPlayersLeaked || (row.assistsStatus === 'skipped' && tone === 'breached'))
    && !hasUncoveredBreakdown;
  const net: LaneMetric = skippedAllLeakedNoBreakdown
    ? (gross?.quality === 'partial' ? { ...gross, quality: 'minimum' } : gross)
    : row.uncoveredStatus === 'reported' ? exact(remaining) : tone === 'clean' ? exact(0)
    : skippedInferred ? { value: row.selfLeaks!, quality: 'minimum' }
    : row.assistsStatus === 'skipped' || tone === 'breached' ? gross?.quality === 'partial' ? { ...gross, quality: 'minimum' } : gross
    : remaining > 0 ? { value: remaining, quality: 'minimum' } : undefined;
  const links = row.assistPairs.map(pair => {
    const kinds = enemyList(row.assistEnemies.filter(e => e.killer === pair.killer && e.owner === pair.owner), pair.count);
    return `${pair.killer}号 → ${pair.owner}号 ${pair.killer === pair.owner ? '自补' : '兜底'} ${pair.count} 只（${kinds.map(e => `${e.name}×${e.count}`).join('、')}）`;
  });
  let unknownOwner = row.unattributedAssists;
  for (const { seat, helps } of lanes) {
    const known = sum(row.assistPairs.filter(p => p.killer === seat && p.owner !== seat).map(p => p.count));
    const difference = (helps?.value ?? 0) - known;
    if (difference > 0) {
      links.push(`${seat}号 → 未确认席位 兜底 ${difference} 只（未记录怪种×${difference}）`);
      unknownOwner -= difference;
    }
  }
  if (unknownOwner > 0) links.push(`未确认漏怪席位的协防击杀：${unknownOwner} 只`);
  const enemies = [{ label: '漏怪', kinds: groupEnemyOutcomes(lanes.flatMap(lane => lane.kinds)) },
    { label: '协防', kinds: groupEnemyOutcomes(row.assistPairs.flatMap(pair =>
      enemyList(row.assistEnemies.filter(e => e.killer === pair.killer && e.owner === pair.owner), pair.count))) }];
  if (unassigned.count) enemies.push({ label: '波次漏怪（席位未确认）', kinds: enemyList(unassigned.kinds, unassigned.count) });
  if (report.self === null && row.selfLeaks)
    enemies.push({ label: '本机漏怪（席位未确认）', kinds: enemyList(laneKinds(row, report, null), row.selfLeaks) });
  return { number: row.number, tone, aliveSeats,
    label: disputedClean ? '队伍战况待确认' : skippedInferred ? '未进协防 · 本路净漏'
      : outcome.tone === 'unknown' ? outcome.label : outcomeLabels[outcome.tone],
    lanes, gross, net, helps: sumMetrics(activeHelpLanes.map(lane => lane.helps)), links, enemies: enemies.filter(group => group.kinds.length) };
}

function describeBoss(row: BattleRound, report: BattleReport) {
  const number = row.number;
  const leader = reportLeader(report, number);
  const attr = computeBossAttribution({
    report,
    round: row,
    roundNo: number,
    solo: false,
    selfSeat: report.self,
    normalizeOpName: raw => raw,
    resolveOwner: () => undefined,
  });
  const opList = attr.opRows;
  const estBossHp = attr.bossMaxHp;
  const hpBar = buildBossHpBarLayout(attr);

  const seats = attr.seats.map(s => {
    const eliminatedRound = s.eliminated ? s.elimRound : undefined;
    const splitExtra = {
      allocatedDelta: s.allocatedDelta,
      estimatedTotalDamage: s.estimatedTotalDamage,
      estimatedFlooredBossHpPct: s.estimatedFlooredBossHpPct,
      isProportionalSplit: s.isProportionalSplit,
      upperBoundDamage: s.upperBoundDamage,
      upperBoundFlooredPct: s.upperBoundFlooredPct,
    };
    if (s.eliminated) {
      return {
        seat: s.seat,
        damage: undefined as LaneMetric,
        lowerBound: false,
        source: '未参战',
        eliminatedRound,
        residualKind: null as 'exact' | 'cap' | null,
        residualValue: null as number | null,
        fromHalfField: false,
        ...splitExtra,
        flooredBossHpPct: null as number | null,
        rawBossPercent: undefined as number | undefined,
      };
    }
    if (s.sourceKind === 'server') {
      return {
        seat: s.seat,
        damage: exact(s.effectiveDamage),
        lowerBound: false,
        source: row.bossStatus === 'settlement' ? '服务器结算' : '服务器记录',
        eliminatedRound,
        residualKind: null as 'exact' | 'cap' | null,
        residualValue: null as number | null,
        fromHalfField: false,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    if (s.residualKind === 'exact' && s.residualValue !== null) {
      return {
        seat: s.seat,
        damage: { value: s.effectiveDamage, quality: 'estimated' as const },
        lowerBound: false,
        source: s.fromHalfField ? '跨场推算' : '余血推算',
        eliminatedRound,
        residualKind: 'exact' as const,
        residualValue: s.residualValue,
        fromHalfField: s.fromHalfField,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    if (s.sourceKind === 'milestone') {
      return {
        seat: s.seat,
        damage: { value: s.isProportionalSplit ? s.estimatedTotalDamage : s.effectiveDamage, quality: s.isProportionalSplit ? ('estimated' as const) : ('partial' as const) },
        lowerBound: !s.isProportionalSplit,
        source: s.isProportionalSplit ? '对局统计' : '血量占比下限',
        eliminatedRound,
        residualKind: null as 'exact' | 'cap' | null,
        residualValue: null as number | null,
        fromHalfField: s.fromHalfField,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    if (s.sourceKind === 'top3') {
      return {
        seat: s.seat,
        damage: { value: s.isProportionalSplit ? s.estimatedTotalDamage : s.effectiveDamage, quality: s.isProportionalSplit ? ('estimated' as const) : ('partial' as const) },
        lowerBound: !s.isProportionalSplit,
        source: s.isProportionalSplit ? '对局统计' : '榜单明细',
        eliminatedRound,
        residualKind: null as 'exact' | 'cap' | null,
        residualValue: null as number | null,
        fromHalfField: s.fromHalfField,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    if (s.sourceKind === 'uplink' || (s.directDamage === 0 && s.hasLocalUplink)) {
      return {
        seat: s.seat,
        damage: { value: s.effectiveDamage, quality: 'partial' as const },
        lowerBound: false,
        source: '本端上报',
        eliminatedRound,
        residualKind: null as 'exact' | 'cap' | null,
        residualValue: null as number | null,
        fromHalfField: false,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    if (s.residualKind === 'cap' && s.residualValue !== null) {
      return {
        seat: s.seat,
        damage: s.isProportionalSplit ? ({ value: s.estimatedTotalDamage, quality: 'estimated' as const } as LaneMetric) : (undefined as LaneMetric),
        lowerBound: false,
        source: s.isProportionalSplit ? '对局统计' : (s.fromHalfField ? '异侧余血上限' : '余血上限'),
        eliminatedRound,
        residualKind: 'cap' as const,
        residualValue: s.residualValue,
        fromHalfField: s.fromHalfField,
        ...splitExtra,
        flooredBossHpPct: s.flooredBossHpPct,
        rawBossPercent: s.rawBossPercent,
      };
    }
    return {
      seat: s.seat,
      damage: s.isProportionalSplit ? ({ value: s.estimatedTotalDamage, quality: 'estimated' as const } as LaneMetric) : (undefined as LaneMetric),
      lowerBound: false,
      source: s.isProportionalSplit ? '对局统计' : (s.rawBossPercent !== undefined ? '仅血量比例' : '未记录'),
      eliminatedRound,
      residualKind: null as 'exact' | 'cap' | null,
      residualValue: null as number | null,
      fromHalfField: false,
      ...splitExtra,
      flooredBossHpPct: s.flooredBossHpPct,
      rawBossPercent: s.rawBossPercent,
    };
  });

  const activeSeatDamages = seats
    .filter(s => !(s.eliminatedRound !== undefined && !s.damage))
    .map(s => s.damage);
  const total = sumMetrics(activeSeatDamages);
  const officialSum = opList.reduce((acc, op) => acc + op.damage, 0);
  const opShareDenom = Math.max(attr.teamTotalDamage, attr.estimatedTeamTotalDamage, officialSum);
  const operators = opList.slice(0, BOSS_TOP_OPERATORS_LIMIT).map(op => {
    const share = opShareDenom > 0 ? (op.damage / opShareDenom) * 100 : 0;
    return {
      name: op.name,
      seat: op.seat,
      damage: op.damage,
      damageText: formatTelemetryTotal(op.damage),
      share,
      shareText: `${ratio.format(share)}%`,
    };
  });
  const allocatedOperators = attr.allocatedOpRows.map(alloc => {
    const share = opShareDenom > 0 ? (alloc.damage / opShareDenom) * 100 : 0;
    return {
      seat: alloc.seat,
      label: alloc.label,
      sublabel: alloc.sublabel,
      isEstimated: alloc.isEstimated,
      kind: alloc.kind,
      damage: alloc.damage,
      damageText: formatTelemetryTotal(alloc.damage),
      share,
      shareText: `${ratio.format(share)}%`,
    };
  });
  const hasKnownTotal = Boolean(total && total.value > 0);
  const allowTeamShare = attr.hasServerTotals && attr.hasCompleteTeamTotals;
  const halfFieldText = attr.halfFieldSummary
    ? formatHalfFieldReconciliationLabel(attr.halfFieldSummary).fullText
    : null;
  return {
    number,
    name: leader?.name ?? '未识别首领',
    inferred: row.bossRoundInferred,
    total,
    bossHp: estBossHp ?? null,
    bossRemainHp: attr.bossRemainHp,
    unattributedHp: attr.unattributedHp,
    remainingUnattributedHp: attr.remainingUnattributedHp,
    hasProportionalSplit: attr.hasProportionalSplit,
    hasServerTotals: attr.hasServerTotals,
    allSeatsExact: attr.allSeatsExact,
    halfFieldSummary: attr.halfFieldSummary,
    halfFieldText,
    hpBar,
    defeated: attr.defeated,
    totalOperators: opList.length,
    operators,
    allocatedOperators,
    seats: seats.map(s => {
      const eliminatedNonParticipant = s.eliminatedRound !== undefined && !s.damage;
      const share = allowTeamShare && s.damage
        ? (hasKnownTotal ? (s.damage.value / total!.value) * 100 : (total && !total.quality ? 0 : null))
        : (attr.allSeatsExact && !attr.hasServerTotals && s.damage && hasKnownTotal
            ? (s.damage.value / total!.value) * 100
            : null);
      const hpPctInt = eliminatedNonParticipant ? null : s.flooredBossHpPct;
      const estPctInt = eliminatedNonParticipant ? null : s.estimatedFlooredBossHpPct;
      const upperPctInt = !eliminatedNonParticipant
        && typeof s.upperBoundFlooredPct === 'number'
        && s.upperBoundFlooredPct > (hpPctInt ?? -1)
        ? s.upperBoundFlooredPct
        : null;
      const shareText = allowTeamShare
        ? (share === null ? '—' : `${ratio.format(share)}%`)
        : s.isProportionalSplit && estPctInt !== null
          ? `血${estPctInt}%`
          : s.residualKind === 'exact' && hpPctInt !== null
            ? `${s.fromHalfField ? '跨场推算' : '余血推算'} · 血${hpPctInt}%`
            : s.residualKind === 'cap'
              ? (s.fromHalfField ? '异侧余血上限' : '余血上限')
              : hpPctInt !== null && (s.damage !== undefined || s.rawBossPercent !== undefined)
                ? (upperPctInt !== null ? `血${hpPctInt}%~${upperPctInt}%` : `血${s.lowerBound ? '≥' : ''}${hpPctInt}%`)
                : '—';
      const showHpNote = !eliminatedNonParticipant
        && (estPctInt !== null || hpPctInt !== null)
        && (s.isProportionalSplit || s.rawBossPercent !== undefined || (s.damage !== undefined && s.damage.value > 0));
      return {
        ...s,
        share,
        shareText,
        hpShare: showHpNote
          ? (s.isProportionalSplit && estPctInt !== null
              ? `${estPctInt}%`
              : upperPctInt !== null && hpPctInt !== null
                ? `${hpPctInt}%~${upperPctInt}%`
                : `${s.lowerBound ? '≥' : ''}${hpPctInt}%`)
          : null,
      };
    }),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const parts = (d: Date) => [String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()), pad(d.getHours()), pad(d.getMinutes())];
const localTime = (d: Date) => { const [y, m, day, h, min] = parts(d); return `${y}-${m}-${day} ${h}:${min}`; };

export function summarizeBattleReport(
  entry: Pick<ReportRecord, 'label' | 'seenAt'>,
  report: BattleReport,
  live: boolean,
  at: Date,
  brand: ReportBrand = REPORT_BRAND,
) {
  const combat = report.rounds.filter(isCombatRound).sort((a, b) => a.number - b.number);
  const rounds = combat.map(row => describeRound(row, report, live));
  const bosses = combat.filter(row => row.phase === 'boss' || row.bossEnded || hasBossDamage(row) || report.bossRounds.includes(row.number))
    .map(row => describeBoss(row, report));
  const players = REPORT_SEATS.map((seat, i) => {
    const elimRound = report.eliminated[seat];
    const activeLanes = rounds
      .filter(row => elimRound === undefined || row.number <= elimRound)
      .map(row => row.lanes[i]);
    const confirmed = activeLanes.filter(lane => lane.leaks && !lane.leaks.quality);
    const clean = confirmed.filter(lane => lane.leaks!.value === 0).length;
    const lineup = report.lineups[seat];
    const equipByInstId = new Map((lineup?.equips ?? []).map(eq => [eq.instId, eq]));
    const allDeployed = [...(lineup?.deployed ?? [])]
      .sort((a, b) => Number(b.isGolden) - Number(a.isGolden) || b.tier - a.tier);
    const deployedTotal = Math.max(allDeployed.length, lineup?.deployedCount ?? 0);
    const deployed = allDeployed
      .slice(0, 8)
      .map(u => {
        const skillTag = u.skillIndex && u.skillIndex >= 1 && u.skillIndex <= 3 ? `S${u.skillIndex}` : '';
        const modTag = u.uniequipId ? formatModuleBadgeLabel(resolveUniequipModule(u.uniequipId)) : '';
        const equips = (u.equipIds ?? [])
          .map(eid => equipByInstId.get(eid))
          .filter((eq): eq is NonNullable<typeof eq> => Boolean(eq && eq.name))
          .map(eq => `${eq.name}${eq.isGolden && !eq.name.endsWith('★') ? '★' : ''}`);
        const skillModPart = [skillTag, modTag].filter(Boolean).join('·');
        const equipPart = equips.join('、');
        const loadoutDetail = [skillModPart, equipPart].filter(Boolean).join(' | ');
        const summaryText = `${u.name}${u.isGolden ? '★' : ''}${loadoutDetail ? ` [${loadoutDetail}]` : ''}`;
        return {
          name: u.name,
          isGolden: u.isGolden,
          skillTag,
          modTag,
          equips,
          loadoutDetail,
          summaryText,
        };
      });
    const covenants = lineup
      ? visibleSeatCovenants(lineup, report.deckPool).all.map(b => ({
          name: b.name,
          label: formatCovenantChipLabel(b, 'full'),
          title: formatCovenantChipTitle(b),
          active: b.active,
          tierTone: b.tierTone ?? 'normal',
          opCount: b.opCount,
          stacks: b.stacks,
          baseStacks: b.baseStacks,
          tempStacks: b.tempStacks,
        }))
      : [];
    const activeBossSeats = bosses.filter(
      boss => boss.seats[i].eliminatedRound === undefined || boss.seats[i].damage !== undefined,
    );
    return { seat, name: report.names[seat] || '未记录昵称', self: seat === report.self,
      eliminatedRound: elimRound,
      hp: report.hp[seat] ?? null,
      shopLevel: Math.max(lineup?.shopLevel ?? 0, report.shopLevels?.[seat] ?? 0) || null,
      strategist: lineup?.strategist || '',
      deployed,
      deployedTotal,
      covenants,
      leaks: sumMetrics(activeLanes.map(lane => lane.leaks)),
      helps: sumMetrics(activeLanes.map(lane => lane.helps)),
      boss: sumMetrics(activeBossSeats.map(boss => boss.seats[i].damage)),
      bossLowerBound: activeBossSeats.some(boss => boss.seats[i].lowerBound),
      cleanPct: confirmed.length ? (clean / confirmed.length) * 100 : null,
      cleanRatio: confirmed.length ? `${ratio.format(clean / confirmed.length * 100)}%（${clean}/${confirmed.length}）` : '—' };
  });
  const most = Math.max(...players.map(p => p.helps?.value ?? 0));
  const allHelpsKnown = players.every(p => p.helps && !p.helps.quality);
  const safeName = entry.label.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim().slice(0, 80).replace(/[. ]+$/, '') || '本地对局';
  const [year, month, day, hour, minute] = parts(at);
  const gross = sumMetrics(rounds.map(r => r.gross));
  const helps = sumMetrics(rounds.map(r => r.helps));
  const net = sumMetrics(rounds.map(r => r.net));
  const hasPartial = [gross, helps, net, ...players.flatMap(p => [p.leaks, p.helps, p.boss]),
    ...bosses.flatMap(b => [b.total, ...b.seats.map(s => s.damage)])].some(m => Boolean(m?.quality));
  const midstream = report.telemetry?.coverage === 'midstream';
  const allTeleOps = [...(report.telemetry?.operators ?? [])]
    .sort((a, b) => b.totalDamage - a.totalDamage || b.healing - a.healing);
  // 与实时「伤害统计」面板严格统一口径：干员输出占比统一以全量干员总伤害之和为分母，不含场地/策略装置伤害；
  // 联机协议首领态（coop_boss + protocol/protocol_wire）下若已知全队实削总伤，则按扣除装置伤后的全队总伤折算占比以与第 02 节对齐。
  const allOperatorDamageSum = allTeleOps.reduce((acc, item) => acc + Math.max(0, item.totalDamage), 0);
  const telemetryStageDeviceDamage = (report.telemetry?.stageDevices ?? [])
    .reduce((acc, dev) => acc + Math.max(0, dev.totalDamage), 0);
  const telemetryStageDeviceText = telemetryStageDeviceDamage > 0
    ? formatTelemetryTotal(telemetryStageDeviceDamage, midstream)
    : '';
  const isCoopBossProtocolTele = Boolean(
    report.telemetry
    && report.telemetry.scope === 'coop_boss'
    && (report.telemetry.coverage === 'protocol' || report.telemetry.source === 'protocol_wire')
    && report.telemetry.teamTotalDamage > 0,
  );
  const telemetryShareDenom = isCoopBossProtocolTele
    ? Math.max(allOperatorDamageSum, report.telemetry!.teamTotalDamage - telemetryStageDeviceDamage)
    : allOperatorDamageSum;
  const telemetryCoopBossFullDenom = Boolean(isCoopBossProtocolTele && telemetryShareDenom > allOperatorDamageSum);
  const telemetryOperators = allTeleOps.slice(0, 16).map(op => {
    const effectiveShare = telemetryShareDenom > 0
      ? op.totalDamage / telemetryShareDenom
      : 0;
    return {
      name: op.name,
      seat: op.seat,
      totalDamage: op.totalDamage,
      totalText: formatTelemetryTotal(op.totalDamage, midstream),
      shareText: `${ratio.format(effectiveShare * 100)}%`,
      sharePercent: Math.min(100, effectiveShare * 100),
      activeDpsText: formatTelemetryRate(op.activeDps),
      channelsText: [
        op.physical > 0 ? `物 ${formatTelemetryTotal(op.physical)}` : '',
        op.arts > 0 ? `法 ${formatTelemetryTotal(op.arts)}` : '',
        op.elemental > 0 ? `元 ${formatTelemetryTotal(op.elemental)}` : '',
        op.trueDamage > 0 ? `真 ${formatTelemetryTotal(op.trueDamage)}` : '',
        op.healing > 0 ? `疗 ${formatTelemetryTotal(op.healing)}` : '',
      ].filter(Boolean).join(' · ') || '—',
    };
  });
  const soloStage = isSoloStageMode(report.mode);
  const solo = isSoloMode(report.mode);
  const title = soloStage
    ? `${report.difficulty || '单人作战关卡'} · 伤害统计战报`
    : '卫戍协议 · 局内详情战报';
  return { title, name: entry.label, difficulty: report.difficulty || '', start: localTime(new Date(entry.seenAt)), exported: localTime(at),
    filename: `${brand.exportPrefix}_${safeName}_${year}${month}${day}-${hour}${minute}`, rounds, bosses, hasPartial,
    solo, soloStage, telemetryOperators, telemetryStageDeviceDamage, telemetryStageDeviceText, telemetryCoopBossFullDenom,
    players: players.map(p => ({ ...p, top: most > 0 && p.helps?.value === most ? (allHelpsKnown ? '协防最多' : '已记录协防最多') : '' })),
    clean: rounds.filter(row => row.tone === 'clean').length, gross, helps, net };
}

export type ReportSummary = ReturnType<typeof summarizeBattleReport>;
