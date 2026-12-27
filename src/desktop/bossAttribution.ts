// 青逝痕 Tenkinoko 制作
import {
  REPORT_SEATS,
  bossToken,
  hasBossDamage,
  type BattleReport,
  type BattleRound,
  type BossGroupSeatInfo,
} from './battleReportData';
import {
  formatTelemetryTotal,
  isSoloMode,
  type CombatTelemetrySnapshot,
  type EnemyPoolTelemetry,
} from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';

const pctOneDecimalFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

/**
 * 与游戏客户端及 Python `stats.py` `_avatar_percent` 完全一致的 IEEE-754 单精度向下取整削血百分比：
 * - 任何未满 20.0% 的实测伤害严格向下取整为 <=19%，绝不四舍五入误报 20%；
 * - 仅当传入官方 366 里程碑保底值（milestoneFloorPct）时防止取整误差掉档（如 20% 里程碑掉成 19%）。
 */
export function computeFlooredBossHpPct(
  damage: number,
  bossMaxHp: number | null | undefined,
  milestoneFloorPct?: number | null,
): number | null {
  if (!bossMaxHp || !Number.isFinite(bossMaxHp) || bossMaxHp <= 0 || !Number.isFinite(damage) || damage < 0) {
    if (typeof milestoneFloorPct === 'number' && Number.isFinite(milestoneFloorPct) && milestoneFloorPct > 0) {
      return Math.min(100, Math.max(0, Math.floor(milestoneFloorPct)));
    }
    return null;
  }
  if (damage === 0) return 0;
  const pct32 = Math.fround(Math.fround(Math.fround(damage) / Math.fround(bossMaxHp)) * 100);
  const rawFloor = Math.min(100, Math.max(0, Math.floor(pct32)));
  if (typeof milestoneFloorPct === 'number' && Number.isFinite(milestoneFloorPct) && milestoneFloorPct > 0) {
    return Math.min(100, Math.max(rawFloor, Math.floor(milestoneFloorPct)));
  }
  return rawFloor;
}

/**
 * 向下保留 1 位小数百分比（专用于削血分段条展示，防止 19.99% 向上舍入成 20%）。
 */
export function formatFlooredPctOneDecimal(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0';
  const clamped = Math.min(100, Math.max(0, pct));
  const floored = Math.floor(clamped * 10 + 1e-7) / 10;
  return pctOneDecimalFmt.format(floored);
}

export interface RawOfficialOpHit {
  seat: number;
  identifier: number;
  charId?: string;
  operatorName?: string;
  damage: number;
}

export function mergeProtocolBossOperatorRows(params: {
  officialHits: RawOfficialOpHit[];
  uplinkHits: RawOfficialOpHit[];
  bossHp: number | null;
  normalizeName: (raw: string) => string;
  resolveOwner: (seat: number) => string | undefined;
  selfSeat: number | null;
}): Array<{
  key: string;
  seat: number;
  identifier: number;
  charId: string;
  name: string;
  owner?: string;
  isSelf: boolean;
  damage: number;
  dps: null;
  share: number;
  bossHpPct: number | null;
}> {
  const { officialHits, uplinkHits, bossHp, normalizeName, resolveOwner, selfSeat } = params;
  const merged: Array<{
    key: string;
    seat: number;
    identifier: number;
    charId: string;
    name: string;
    damage: number;
  }> = [];

  const isEnvHit = (h: RawOfficialOpHit) =>
    h.identifier < 0
    || h.charId === '__env__'
    || h.operatorName === '灼燃/策略效果'
    || h.operatorName === '非单卡/同步伤害';

  const sortedOfficial = [...officialHits]
    .filter(h => h.damage > 0 && !isEnvHit(h))
    .sort((a, b) => b.damage - a.damage);
  sortedOfficial.forEach((h, idx) => {
    const rawName = h.operatorName || `干员 #${h.identifier}`;
    const name = normalizeName(rawName) || rawName;
    merged.push({
      key: `official:${idx}:${h.seat}:${h.identifier}`,
      seat: h.seat,
      identifier: h.identifier,
      charId: h.charId || '',
      name,
      damage: h.damage,
    });
  });

  // 按棋盘实例粒度聚合上行伤害（h.identifier 为 instId；officialHits.identifier 为 chessId 模板编号，严禁跨命名空间判等）。
  // attacker < 0 / __env__ 既可能是本地场地策略伤，也可能是异侧分场队友整队同步扣血，绝不进入单卡排行（仍计入 4 人总伤）。
  const officialCount = merged.length;
  const isSlotPlaceholder = (s: string) => /^干员\s*#/.test(s);
  const isUnresolvedPlaceholder = (s: string) =>
    isSlotPlaceholder(s) || /^自选外援（\d+本#\d+）$/.test(s) || /^chess_char_\d+_diy\d+/i.test(s);
  const uplinkAgg = new Map<string, { seat: number; identifier: number; charId: string; name: string; damage: number }>();
  for (const h of uplinkHits) {
    if (h.damage <= 0 || isEnvHit(h)) continue;
    const rawName = h.operatorName || `干员 #${h.identifier}`;
    const name = normalizeName(rawName) || rawName;
    const charId = h.charId || '';
    const aggKey = h.identifier > 0
      ? `${h.seat}:inst:${h.identifier}`
      : `${h.seat}:char:${charId || name}`;
    const prev = uplinkAgg.get(aggKey);
    if (!prev) {
      uplinkAgg.set(aggKey, {
        seat: h.seat,
        identifier: h.identifier,
        charId,
        name,
        damage: h.damage,
      });
    } else {
      prev.damage += h.damage;
      if (!prev.charId && charId) prev.charId = charId;
      if (isSlotPlaceholder(prev.name) && !isSlotPlaceholder(name)) prev.name = name;
    }
  }

  const stripQuoteChars = (s: string) => s.replace(/[“”"]/g, '');
  const sortedUplink = [...uplinkAgg.entries()].sort((a, b) => b[1].damage - a[1].damage);
  const consumedOfficialIdx = new Set<number>();
  const matchedUplinkIdx = new Set<number>();

  // Pass 1: 精确按 charId 或非占位名称对齐官方前 3，防止未解析占位行抢占已具名干员的槽位
  for (let uIdx = 0; uIdx < sortedUplink.length; uIdx++) {
    const [, up] = sortedUplink[uIdx];
    const dupIdx = merged.findIndex((m, idx) => {
      if (idx >= officialCount || consumedOfficialIdx.has(idx)) return false;
      if (m.seat !== up.seat) return false;
      if (up.charId && m.charId) return m.charId === up.charId;
      return !isSlotPlaceholder(m.name) && !isSlotPlaceholder(up.name) && stripQuoteChars(m.name) === stripQuoteChars(up.name);
    });
    if (dupIdx >= 0) {
      consumedOfficialIdx.add(dupIdx);
      matchedUplinkIdx.add(uIdx);
      if (up.damage > merged[dupIdx].damage) {
        merged[dupIdx].damage = up.damage;
      }
    }
  }

  // Pass 2: 仅对缺少 charId 且为未解析占位名的上行行做兜底去重，避免同席位双计且绝不误并具名不同干员
  const officialCountBySeat = new Map<number, number>();
  for (let idx = 0; idx < officialCount; idx++) {
    const m = merged[idx];
    officialCountBySeat.set(m.seat, (officialCountBySeat.get(m.seat) ?? 0) + 1);
  }
  for (let uIdx = 0; uIdx < sortedUplink.length; uIdx++) {
    if (matchedUplinkIdx.has(uIdx)) continue;
    const [aggKey, up] = sortedUplink[uIdx];
    let dupIdx = -1;
    if (!up.charId && isUnresolvedPlaceholder(up.name)) {
      const unconsumedOnSeat: number[] = [];
      for (let idx = 0; idx < officialCount; idx++) {
        if (consumedOfficialIdx.has(idx)) continue;
        const m = merged[idx];
        if (m.seat !== up.seat) continue;
        unconsumedOnSeat.push(idx);
      }
      if (unconsumedOnSeat.length > 0) {
        const closeMatch = unconsumedOnSeat.find(idx =>
          Math.abs(up.damage - merged[idx].damage) <= Math.max(1000, merged[idx].damage * 0.05),
        );
        if (closeMatch !== undefined) {
          dupIdx = closeMatch;
        } else if (
          officialCountBySeat.get(up.seat) === 1
          && unconsumedOnSeat.length === 1
          && up.damage >= merged[unconsumedOnSeat[0]].damage * 0.5
        ) {
          dupIdx = unconsumedOnSeat[0];
        }
      }
    }
    if (dupIdx >= 0) {
      consumedOfficialIdx.add(dupIdx);
      if (up.damage > merged[dupIdx].damage) {
        merged[dupIdx].damage = up.damage;
      }
      continue;
    }
    merged.push({
      key: `uplink:${aggKey}`,
      seat: up.seat,
      identifier: up.identifier,
      charId: up.charId,
      name: up.name,
      damage: up.damage,
    });
  }

  merged.sort((a, b) => b.damage - a.damage);
  const total = merged.reduce((s, r) => s + r.damage, 0);
  const refHp = bossHp && bossHp > 0 ? bossHp : null;

  return merged.map(r => ({
    key: r.key,
    seat: r.seat,
    identifier: r.identifier,
    charId: r.charId,
    name: r.name,
    owner: resolveOwner(r.seat),
    isSelf: selfSeat !== null && r.seat === selfSeat,
    damage: r.damage,
    dps: null,
    share: total > 0 ? r.damage / total : 0,
    bossHpPct: refHp ? Math.min(100, (r.damage * 100) / refHp) : null,
  }));
}

export type BossSeatSourceKind =
  | 'server'
  | 'uplink'
  | 'top3'
  | 'milestone'
  | 'half_field_exact'
  | 'residual_exact'
  | 'none';

export interface BossSeatAttribution {
  seat: number;
  isSelf: boolean;
  eliminated: boolean;
  ungrouped?: boolean;
  elimRound: number | undefined;
  /** Direct server/uplink/top3 observed damage (null if only milestone/residual/missing) */
  directDamage: number | null;
  /** Effective damage used for ranking, HP segments, and totals */
  effectiveDamage: number;
  sourceKind: BossSeatSourceKind;
  /** True when effectiveDamage is a known lower bound (top3 or milestone) */
  isLowerBound: boolean;
  /** Official 366 milestone percentage when sourceKind === 'milestone' */
  milestonePct: number | null;
  /** Official 366 milestone floor damage when sourceKind === 'milestone' */
  milestoneFloor: number | null;
  /** Residual or half-field inference status */
  residualKind: 'exact' | 'cap' | null;
  /** Inferred exact damage or upper-bound cap */
  residualValue: number | null;
  /** True when residualKind came from 2v2 half-field subtraction */
  fromHalfField: boolean;
  /** Mathematically guaranteed upper-bound damage when confined by 2v2 half-field subtraction */
  upperBoundDamage: number | null;
  /** Floored Boss HP percentage corresponding to upperBoundDamage (exact max in-game integer %) */
  upperBoundFlooredPct: number | null;
  /** Raw float percentage of bossMaxHp (0..100) */
  bossHpPct: number | null;
  /** Official IEEE-754 float32 floored integer percentage of bossMaxHp (0..100) */
  flooredBossHpPct: number | null;
  /** Unattributed/half-field residual allocated to this seat by constrained proportional split (0 for exact seats) */
  allocatedDelta: number;
  /** effectiveDamage + allocatedDelta (equals effectiveDamage when exact or no split occurred) */
  estimatedTotalDamage: number;
  /** Raw float percentage of estimatedTotalDamage over bossMaxHp (0..100) */
  estimatedBossHpPct: number | null;
  /** Official IEEE-754 float32 floored integer percentage of estimatedTotalDamage (never exceeds untriggered milestone ceiling) */
  estimatedFlooredBossHpPct: number | null;
  /** True when allocatedDelta > 0 */
  isProportionalSplit: boolean;
  /** Display integer percentage: flooredBossHpPct when bossMaxHp > 0 or milestone, else Math.floor(teamSharePct) */
  displayPct: number;
  /** Share of attributed team total (0..100) */
  teamSharePct: number;
  /** Raw bossPercent reported on round for this seat (undefined if pre-eliminated) */
  rawBossPercent: number | undefined;
  /** Direct server bossDamage value if present (including explicit 0 when no better observation) */
  serverDamage: number | undefined;
  /** True when seat has local uplink damage */
  hasLocalUplink: boolean;
  /** True when seat is alive in Boss fight with 0 damage & no milestone/residual while team has dealt damage */
  belowThreshold: boolean;
}

export interface BossHalfFieldSummary {
  myGroupId: number;
  myGroupSeats: number[];
  myGroupDamage: number;
  myGroupExact: boolean;
  myGroupCoverage: number | null;
  otherGroupId: number;
  otherGroupSeats: number[];
  otherGroupObserved: number;
  otherGroupTotal: number;
  otherGroupResidual: number;
  otherGroupAllocated: number;
  otherSingleExact: boolean;
}

export const BOSS_TOP_OPERATORS_LIMIT = 10;

export function bossSeatAbsence(row: BossSeatAttribution): string | null {
  if (row.ungrouped) return '未列入分组';
  return row.eliminated && row.elimRound !== undefined ? `R${row.elimRound}阵亡` : null;
}

export interface BossAllocatedOpRow {
  key: string;
  seat: number;
  owner?: string;
  isSelf: boolean;
  damage: number;
  /** Includes a split, a lower bound, or a total inferred from remaining HP. */
  isEstimated: boolean;
  /** 'allocated' = proportional split; 'unranked' = seat total minus ranked operators */
  kind: 'allocated' | 'unranked';
  label: string;
  sublabel: string;
  bossHpPct: number | null;
  share: number;
}

export interface BossAttributionInput {
  report: BattleReport | null | undefined;
  round?: BattleRound | undefined;
  roundNo?: number | null;
  bossPool?: EnemyPoolTelemetry['boss'] | null;
  roundTele?: CombatTelemetrySnapshot | null;
  solo?: boolean;
  selfSeat?: number | null;
  normalizeOpName?: (raw: string) => string;
  resolveOwner?: (seat: number) => string | undefined;
}

export interface BossAttributionResult {
  roundNo: number | null;
  solo: boolean;
  selfSeat: number | null;
  defeated: boolean;
  hasServerTotals: boolean;
  linkedDamageNote: string | null;
  hasProtocolBreakdown: boolean;
  hasTeleBossFallback: boolean;
  hasBreakdown: boolean;
  recorded: boolean;
  bossMaxHp: number | null;
  bossRemainHp: number | null;
  hasAuthoritativeBossHp: boolean;
  authoritativeDealtHp: number | null;
  attributedTotalDamage: number;
  /** Total damage across all seats after constrained proportional allocation */
  estimatedTeamTotalDamage: number;
  /** Total damage allocated by constrained proportional split */
  allocatedTotalDamage: number;
  /** True when at least one seat received constrained proportional allocation */
  hasProportionalSplit: boolean;
  teamTotalDamage: number;
  /** Raw unattributed HP before proportional allocation */
  unattributedHp: number;
  /** Remaining unattributed HP after constrained proportional allocation (0 when fully allocated) */
  remainingUnattributedHp: number;
  bossDealtPct: number | null;
  bossRemainPct: number | null;
  countdownSec: number | null;
  clearedEnemies: number | null;
  selfUplinkTotal: number;
  allSeatsExact: boolean;
  hasCompleteTeamTotals: boolean;
  seats: BossSeatAttribution[];
  halfFieldSummary: BossHalfFieldSummary | null;
  opRows: ReturnType<typeof mergeProtocolBossOperatorRows>;
  /** Per-seat remainder / allocated-damage rows shown in a dedicated section below ranked real operators */
  allocatedOpRows: BossAllocatedOpRow[];
}

export interface BossHpBarSegment {
  seat: number;
  row: BossSeatAttribution;
  truePct: number;
  /** Total widthPct (confirmedWidthPct + allocatedWidthPct) */
  widthPct: number;
  /** Solid confirmed / lower-bound widthPct */
  confirmedWidthPct: number;
  /** Translucent striped proportional-allocation widthPct */
  allocatedWidthPct: number;
  hasAllocatedSplit: boolean;
  labelPct: number;
  labelPctText: string;
  normalizedForDefeat: boolean;
}

export interface BossHpBarLayout {
  bossMaxHp: number;
  segments: BossHpBarSegment[];
  hasProportionalSplit: boolean;
  attributedPct: number;
  attributedPctText: string;
  attributedWidthPct: number;
  unattributedWidthPct: number;
  unattributedPctText: string;
  /** True when the entire unattributed gap is confined inside the 2v2 opposite half-field */
  unattributedIsHalfFieldSplit: boolean;
  /** Unified segment label (e.g. "1·4席待拆 15.4%" when 2v2 half-field locked, else "未归因 15.4%") */
  unattributedSegmentLabel: string;
  remainPct: number;
  remainPctText: string;
  dealtPct: number;
  dealtPctText: string;
  normalizeDefeatedServer: boolean;
  headerRightText: string;
}

export function computeBossAttribution(input: BossAttributionInput): BossAttributionResult {
  const { report } = input;
  const solo = input.solo ?? isSoloMode(report?.mode);
  const selfSeat = input.selfSeat !== undefined ? input.selfSeat : (report?.self ?? null);
  const roundNo = input.roundNo ?? input.round?.number ?? (report?.current && report.current > 0 ? report.current : null);
  const round = input.round ?? (roundNo !== null ? report?.rounds?.find(r => r.number === roundNo) : undefined);
  const seatIds = solo ? ([1] as const) : REPORT_SEATS;

  const roundTele = input.roundTele !== undefined
    ? input.roundTele
    : (roundNo !== null ? report?.telemetry?.rounds?.[roundNo] : undefined)
      ?? (report?.telemetry
          && roundNo !== null
          && ((report.telemetry.retainedRound ?? report.current) === roundNo)
          && (report.telemetry.scope === 'coop_boss' || Boolean(report.telemetry.enemyPool?.boss))
        ? report.telemetry
        : null);

  const teleBossPool = input.bossPool !== undefined
    ? input.bossPool
    : (roundTele?.enemyPool?.boss ?? null);
  const bossId = round?.bossPlanId || teleBossPool?.enemyId || (roundNo === 15 ? report?.hiddenBoss : report?.boss);
  const linkedBoss = 'enemy_9017_achunt_2';
  const isLinkedBoss = bossToken(bossId ?? '') === linkedBoss;

  const hasProtocolBreakdown = Boolean(
    round && (
      (round.bossUplinkRows?.length ?? 0) > 0
      || (round.bossOfficial?.length ?? 0) > 0
      || Object.keys(round.bossUplink ?? {}).length > 0
    ),
  );
  const teleFallbackRows: BattleRound['bossUplinkRows'] = !hasProtocolBreakdown && roundTele
    ? (roundTele.operators ?? [])
        .filter(op => op.totalDamage > 0)
        .map((op, idx) => ({
          seat: op.seat ?? selfSeat ?? 1,
          identifier: idx + 1,
          charId: op.charId || undefined,
          operatorName: op.name,
          source: null,
          damage: op.totalDamage,
        }))
    : [];
  const hasTeleBossFallback = Boolean(
    !hasProtocolBreakdown
    && roundTele
    && (roundTele.teamTotalDamage > 0 || teleFallbackRows.length > 0 || Boolean(roundTele.enemyPool?.boss)),
  );
  const hasBreakdown = hasProtocolBreakdown || teleFallbackRows.length > 0;
  const recorded = hasBossDamage(round) || hasTeleBossFallback;

  const liveHpRaw = round?.bossLiveHp ?? null;
  const dealtHpRaw = round?.bossDealtHp ?? null;
  const countdownSec = round?.bossCountdownSec ?? null;
  const clearedEnemies = round?.bossClearedEnemies ?? null;

  const defeated = Boolean(
    (report && roundNo !== null && Array.isArray(report.defeatedBossRounds) && report.defeatedBossRounds.includes(roundNo))
    || liveHpRaw === 0,
  );
  const isSettlement = round?.bossStatus === 'settlement';

  const elimRoundFor = (seat: number): number | undefined => {
    const elim = report?.eliminated?.[seat];
    return elim !== undefined && roundNo !== null && roundNo > elim ? elim : undefined;
  };

  const initialMaxHp = (round?.bossHp && round.bossHp > 0 ? round.bossHp : null)
    ?? (teleBossPool && teleBossPool.maxHp > 0 ? teleBossPool.maxHp : null)
    ?? (roundNo !== null && (report?.telemetry?.rounds?.[roundNo]?.enemyPool?.boss?.maxHp ?? 0) > 0
      ? report!.telemetry!.rounds![roundNo]!.enemyPool!.boss!.maxHp
      : null)
    ?? ((report?.telemetry?.enemyPool?.boss?.maxHp ?? 0) > 0
      ? report!.telemetry!.enemyPool!.boss!.maxHp
      : null);

  const opRowsRaw = (round || teleFallbackRows.length > 0)
    ? mergeProtocolBossOperatorRows({
        officialHits: round?.bossOfficial ?? [],
        uplinkHits: ((round?.bossUplinkRows?.length ?? 0) > 0 ? round!.bossUplinkRows : teleFallbackRows),
        bossHp: initialMaxHp,
        normalizeName: input.normalizeOpName ?? (raw => normalizeOperatorName(raw) || raw),
        resolveOwner: input.resolveOwner ?? (() => undefined),
        selfSeat,
      })
    : [];
  const mergedOpSumBySeat: Record<number, number> = {};
  for (const op of opRowsRaw) {
    if (op.damage > 0) mergedOpSumBySeat[op.seat] = (mergedOpSumBySeat[op.seat] ?? 0) + op.damage;
  }

  let selfUplinkTotal = 0;
  const prelimBySeat = new Map<number, {
    seat: number;
    elimRound: number | undefined;
    rawServerDmg: number | undefined;
    officialSum: number;
    uplinkSum: number;
    envUplinkSum: number;
    hasLocalUplink: boolean;
    participated: boolean;
    teleSelfDmg: number;
    seatMergedOpSum: number;
    observedBest: number;
    rawPct: number | undefined;
  }>();

  for (const s of seatIds) {
    const elimRound = elimRoundFor(s);
    const rawServerDmg = round?.bossDamage?.[s];
    const seatUplinkRows = (round?.bossUplinkRows ?? []).filter(h => h.seat === s && h.damage > 0);
    const officialSum = (round?.bossOfficial ?? [])
      .filter(h => h.seat === s && h.damage > 0)
      .reduce((acc, h) => acc + h.damage, 0);
    const uplinkRowsSum = seatUplinkRows.reduce((acc, h) => acc + h.damage, 0);
    const hasPositiveUplink = seatUplinkRows.some(h => h.identifier >= 0 && h.charId !== '__env__');
    const envUplinkSum = seatUplinkRows
      .filter(h => h.identifier < 0 || h.charId === '__env__')
      .reduce((acc, h) => acc + h.damage, 0);
    const hasLocalUplink = (round?.bossUplink?.[s] !== undefined) || uplinkRowsSum > 0;
    const uplinkSum = Math.max(round?.bossUplink?.[s] ?? 0, uplinkRowsSum);
    if (s === selfSeat && uplinkSum > 0) selfUplinkTotal = uplinkSum;
    const allowTeleTeamAsSelf = Boolean(
      roundTele && (
        solo
        || roundTele.scope === 'solo_stronghold'
        || (
          roundTele.coverage !== 'protocol'
          && roundTele.source !== 'protocol_wire'
          && teleFallbackRows.every(r => r.seat === (selfSeat ?? 1))
        )
      ),
    );
    const teleSelfDmg = !hasProtocolBreakdown
      && allowTeleTeamAsSelf
      && round?.bossDamage?.[s] === undefined
      && round?.bossUplink?.[s] === undefined
      && roundTele
      && roundTele.teamTotalDamage > 0
      && s === (selfSeat ?? 1)
      ? roundTele.teamTotalDamage
      : 0;
    const seatMergedOpSum = (mergedOpSumBySeat[s] ?? 0) + (hasPositiveUplink ? envUplinkSum : 0);
    const observedBest = Math.max(officialSum, uplinkSum, seatMergedOpSum, teleSelfDmg);
    const rawPct = round?.bossPercent?.[s];
    prelimBySeat.set(s, {
      seat: s,
      elimRound,
      rawServerDmg,
      officialSum,
      uplinkSum,
      envUplinkSum,
      hasLocalUplink,
      participated: (rawServerDmg ?? 0) > 0 || observedBest > 0 || (rawPct ?? 0) > 0 || hasLocalUplink,
      teleSelfDmg,
      seatMergedOpSum,
      observedBest,
      rawPct,
    });
  }

  // Unified bossMaxHp derivation:
  // round.bossHp -> teleBossPool.maxHp -> reverse from any known (damage > 0 && pct > 0) -> liveHp + dealtHp -> teleBossPool.hp
  let bossMaxHp: number | null = initialMaxHp;
  if (!bossMaxHp) {
    for (const s of seatIds) {
      const p = prelimBySeat.get(s)!;
      if (p.rawServerDmg !== undefined && p.rawServerDmg > 0 && p.rawPct !== undefined && p.rawPct > 0) {
        bossMaxHp = Math.round((p.rawServerDmg * 100) / p.rawPct);
        break;
      }
    }
  }
  if (!bossMaxHp) {
    for (const s of seatIds) {
      const p = prelimBySeat.get(s)!;
      if (p.observedBest > 0 && p.rawPct !== undefined && p.rawPct > 0) {
        bossMaxHp = Math.round((p.observedBest * 100) / p.rawPct);
        break;
      }
    }
  }
  if (!bossMaxHp && liveHpRaw !== null && dealtHpRaw !== null && liveHpRaw + dealtHpRaw > 0) {
    bossMaxHp = liveHpRaw + dealtHpRaw;
  }
  if (!bossMaxHp && teleBossPool && teleBossPool.hp > 0) {
    bossMaxHp = teleBossPool.hp;
  }

  const opRows = bossMaxHp && bossMaxHp !== initialMaxHp
    ? opRowsRaw.map(r => ({
        ...r,
        bossHpPct: Math.min(100, (r.damage * 100) / bossMaxHp!),
      }))
    : opRowsRaw;

  const groups = Array.isArray(round?.bossGroupSeats) ? round.bossGroupSeats : [];
  const validGroups = groups.filter(g => Array.isArray(g.seats) && g.seats.length > 0);
  const members = validGroups.flatMap(g => g.seats);
  const completeGroups = !solo && groups.length === 2 && validGroups.length === 2
    && groups[0].group !== groups[1].group && groups.every(g => g.players === g.seats.length)
    && new Set(members).size === members.length;
  // R14 转入隐秘铳骑时，异侧旧总伤可能比官方单张卡还低。仅处理有完整证据的 2+1 分场。
  const toLinkedBoss = roundNo === 14 && report?.current === 15
    && bossToken(report.rounds.find(r => r.number === 15)?.bossPlanId || report.hiddenBoss || '') === linkedBoss;
  const local = completeGroups && selfSeat !== null ? groups.find(g => g.seats.includes(selfSeat)) : undefined;
  const opposite = local && groups.find(g => g !== local);
  const sole = opposite?.seats.length === 1 ? opposite.seats[0] : undefined;
  const reported = sole !== undefined ? round?.bossDamage?.[sole] : undefined;
  const staleSeat = toLinkedBoss && round?.bossStatus === 'reported' && liveHpRaw === 0 && (round.bossHp ?? 0) > 0
    && local?.seats.length === 2 && (local.coverage ?? 0) >= 0.995 && local.seats.every(s => prelimBySeat.get(s)?.hasLocalUplink)
    && seatIds.every(s => members.includes(s) || !prelimBySeat.get(s)!.participated)
    && reported && round.bossOfficial?.some(hit => hit.seat === sole && hit.damage > reported)
    ? sole : undefined;
  const hasServerTotals = isSettlement || (staleSeat === undefined && Object.values(round?.bossDamage ?? {}).some(v => v > 0));

  // Build initial per-seat attribution before 2v2 half-field / residual fill
  const seats: BossSeatAttribution[] = seatIds.map(s => {
    const p = prelimBySeat.get(s)!;
    const isSelf = selfSeat !== null && s === selfSeat;
    const candidateMilestoneFloor = p.rawPct !== undefined && p.rawPct > 0 && bossMaxHp && bossMaxHp > 0
      ? Math.round((bossMaxHp * p.rawPct) / 100)
      : null;

    const noDamage = (p.rawServerDmg ?? 0) <= 0 && p.observedBest <= 0;
    const ungrouped = completeGroups && !members.includes(s) && report?.eliminated?.[s] === undefined && !p.participated;

    if ((p.elimRound !== undefined && noDamage) || ungrouped) {
      return {
        seat: s,
        isSelf,
        eliminated: !ungrouped,
        ungrouped,
        elimRound: p.elimRound,
        directDamage: null,
        effectiveDamage: 0,
        sourceKind: 'none',
        isLowerBound: false,
        milestonePct: null,
        milestoneFloor: null,
        residualKind: null,
        residualValue: null,
        fromHalfField: false,
        upperBoundDamage: null,
        upperBoundFlooredPct: null,
        bossHpPct: null,
        flooredBossHpPct: null,
        allocatedDelta: 0,
        estimatedTotalDamage: 0,
        estimatedBossHpPct: null,
        estimatedFlooredBossHpPct: null,
        isProportionalSplit: false,
        displayPct: 0,
        teamSharePct: 0,
        rawBossPercent: undefined,
        serverDamage: undefined,
        hasLocalUplink: false,
        belowThreshold: false,
      };
    }

    const serverDmg = s !== staleSeat && p.rawServerDmg !== undefined
      && (p.rawServerDmg > 0 || (p.observedBest <= 0 && (candidateMilestoneFloor ?? 0) <= 0))
      ? p.rawServerDmg
      : undefined;
    const rawMilestoneFloor = serverDmg === undefined ? candidateMilestoneFloor : null;
    const useMilestone = rawMilestoneFloor !== null && rawMilestoneFloor > p.observedBest;
    const milestonePct = useMilestone ? p.rawPct! : null;
    const milestoneFloor = useMilestone ? rawMilestoneFloor : null;

    const directDamage = serverDmg !== undefined
      ? serverDmg
      : useMilestone
        ? null
        : (p.observedBest > 0 ? p.observedBest : (p.hasLocalUplink ? 0 : null));
    const effectiveDamage = serverDmg !== undefined
      ? serverDmg
      : useMilestone
        ? rawMilestoneFloor!
        : p.observedBest;
    const sourceKind: BossSeatSourceKind = serverDmg !== undefined
      ? 'server'
      : useMilestone
        ? 'milestone'
        : ((p.uplinkSum > 0 || p.teleSelfDmg > 0) && (Math.max(p.uplinkSum, p.teleSelfDmg) >= p.officialSum || p.seatMergedOpSum > p.officialSum))
          ? 'uplink'
          : p.officialSum > 0
            ? 'top3'
            : p.seatMergedOpSum > 0
              ? 'uplink'
              : 'none';
    const isLowerBound = sourceKind === 'top3' || sourceKind === 'milestone';

    return {
      seat: s,
      isSelf,
      eliminated: false,
      elimRound: p.elimRound,
      directDamage,
      effectiveDamage,
      sourceKind,
      isLowerBound,
      milestonePct,
      milestoneFloor,
      residualKind: null,
      residualValue: null,
      fromHalfField: false,
      upperBoundDamage: null,
      upperBoundFlooredPct: null,
      bossHpPct: null,
      flooredBossHpPct: null,
      allocatedDelta: 0,
      estimatedTotalDamage: effectiveDamage,
      estimatedBossHpPct: null,
      estimatedFlooredBossHpPct: null,
      isProportionalSplit: false,
      displayPct: 0,
      teamSharePct: 0,
      rawBossPercent: p.rawPct,
      serverDamage: serverDmg,
      hasLocalUplink: p.hasLocalUplink,
      belowThreshold: false,
    };
  });

  const activeSeats = seats.filter(s => !s.eliminated && !s.ungrouped);
  const baseObservedSum = activeSeats.reduce((acc, r) => acc + r.effectiveDamage, 0);

  // Authoritative remaining HP & team dealt HP (10Hz op=8 > defeated > serverTotals > memory telemetry)
  let hasAuthoritativeBossHp = false;
  let bossRemainHp: number | null = null;
  let authoritativeDealtHp: number | null = null;

  if (defeated) {
    hasAuthoritativeBossHp = true;
    bossRemainHp = 0;
    if (hasServerTotals) {
      authoritativeDealtHp = liveHpRaw === 0 && dealtHpRaw !== null
        ? Math.max(dealtHpRaw, baseObservedSum)
        : (baseObservedSum > 0 ? baseObservedSum : bossMaxHp);
    } else {
      authoritativeDealtHp = bossMaxHp !== null
        ? Math.max(bossMaxHp, baseObservedSum, dealtHpRaw ?? 0)
        : (dealtHpRaw !== null ? Math.max(dealtHpRaw, baseObservedSum) : null);
    }
  } else if (liveHpRaw !== null && liveHpRaw >= 0) {
    hasAuthoritativeBossHp = true;
    bossRemainHp = bossMaxHp !== null ? Math.min(bossMaxHp, liveHpRaw) : liveHpRaw;
    authoritativeDealtHp = bossMaxHp !== null
      ? Math.max(0, bossMaxHp - bossRemainHp)
      : (dealtHpRaw !== null ? dealtHpRaw : null);
  } else if (dealtHpRaw !== null && dealtHpRaw > 0) {
    hasAuthoritativeBossHp = bossMaxHp !== null;
    authoritativeDealtHp = dealtHpRaw;
    bossRemainHp = bossMaxHp !== null ? Math.max(0, bossMaxHp - dealtHpRaw) : null;
  } else if (hasServerTotals) {
    hasAuthoritativeBossHp = true;
    authoritativeDealtHp = baseObservedSum;
    bossRemainHp = bossMaxHp !== null ? Math.max(0, bossMaxHp - baseObservedSum) : null;
  } else if (teleBossPool && report?.telemetry?.coverage && report.telemetry.coverage !== 'protocol') {
    hasAuthoritativeBossHp = true;
    const rawRemain = bossMaxHp !== null ? Math.max(0, bossMaxHp - baseObservedSum) : null;
    bossRemainHp = bossMaxHp !== null
      ? Math.min(rawRemain ?? Math.max(0, teleBossPool.hp), Math.max(0, teleBossPool.hp))
      : Math.max(0, teleBossPool.hp);
    authoritativeDealtHp = bossMaxHp !== null
      ? Math.max(baseObservedSum, Math.max(0, bossMaxHp - bossRemainHp))
      : null;
  } else {
    hasAuthoritativeBossHp = false;
    authoritativeDealtHp = null;
    bossRemainHp = bossMaxHp !== null ? Math.max(0, bossMaxHp - baseObservedSum) : null;
  }

  // 2v2 Dual Half-Field Subtraction Attribution (or legacy single-missing residual fallback)
  let halfFieldSummary: BossHalfFieldSummary | null = null;
  let usedLegacyExactResidual = false;

  const seatById = new Map<number, BossSeatAttribution>(activeSeats.map(s => [s.seat, s]));

  if (!solo && !hasServerTotals && authoritativeDealtHp !== null && authoritativeDealtHp > 0 && validGroups.length === 2) {
    let myGroup: BossGroupSeatInfo | undefined = selfSeat !== null
      ? validGroups.find(g => g.seats.includes(selfSeat))
      : undefined;
    if (!myGroup) {
      const covPositive = validGroups.filter(g => (g.coverage ?? 0) > 0);
      if (covPositive.length === 1) myGroup = covPositive[0];
    }
    const otherGroup = myGroup ? validGroups.find(g => g.group !== myGroup!.group) : undefined;

    if (myGroup && otherGroup) {
      const myActiveSeats = myGroup.seats.filter(s => seatById.has(s));
      const myGroupExact = myGroup.coverage !== null && myGroup.coverage !== undefined
        ? myGroup.coverage >= 0.995
        : Boolean(
            selfSeat !== null
            && myActiveSeats.length === 1
            && myActiveSeats[0] === selfSeat
            && seatById.get(selfSeat)?.sourceKind === 'uplink'
            && (seatById.get(selfSeat)?.effectiveDamage ?? 0) > 0,
          );

      const myGroupObserved = myGroup.seats.reduce((sum, s) => sum + (seatById.get(s)?.effectiveDamage ?? 0), 0);
      const otherGroupObserved = otherGroup.seats.reduce((sum, s) => sum + (seatById.get(s)?.effectiveDamage ?? 0), 0);
      const otherGroupTotal = Math.max(otherGroupObserved, authoritativeDealtHp - myGroupObserved);
      const otherActiveSeats = otherGroup.seats
        .map(s => seatById.get(s))
        .filter((row): row is BossSeatAttribution => row !== undefined);

      let otherSingleExact = false;
      let otherGroupResidual = Math.max(0, otherGroupTotal - otherGroupObserved);

      if (otherActiveSeats.length === 1) {
        const sole = otherActiveSeats[0];
        if (myGroupExact && otherGroupTotal > 0) {
          sole.directDamage = null;
          sole.effectiveDamage = otherGroupTotal;
          sole.sourceKind = 'half_field_exact';
          sole.isLowerBound = false;
          sole.milestonePct = null;
          sole.milestoneFloor = null;
          sole.residualKind = 'exact';
          sole.residualValue = otherGroupTotal;
          sole.fromHalfField = true;
          otherSingleExact = true;
          otherGroupResidual = 0;
        } else if (!myGroupExact && (sole.directDamage ?? 0) <= 0 && sole.effectiveDamage <= 0 && otherGroupTotal > 0) {
          sole.residualKind = 'cap';
          sole.residualValue = otherGroupTotal;
          sole.fromHalfField = true;
        }
      } else if (otherActiveSeats.length >= 2) {
        for (const candidate of otherActiveSeats) {
          if ((candidate.directDamage ?? 0) <= 0 && candidate.effectiveDamage <= 0 && otherGroupResidual > 0) {
            candidate.residualKind = 'cap';
            candidate.residualValue = otherGroupResidual;
            candidate.fromHalfField = true;
            candidate.upperBoundDamage = bossMaxHp && bossMaxHp > 0
              ? Math.min(bossMaxHp, otherGroupResidual)
              : otherGroupResidual;
          } else if (candidate.effectiveDamage > 0 && candidate.isLowerBound && otherGroupResidual > 0) {
            // 2v2 半场不等式：seat_actual <= otherGroupTotal - other_floors = seat_floor + otherGroupResidual
            const rawCap = candidate.effectiveDamage + otherGroupResidual;
            candidate.upperBoundDamage = bossMaxHp && bossMaxHp > 0 ? Math.min(bossMaxHp, rawCap) : rawCap;
            candidate.fromHalfField = true;
          }
        }
      }

      halfFieldSummary = {
        myGroupId: myGroup.group,
        myGroupSeats: [...myGroup.seats].sort((a, b) => a - b),
        myGroupDamage: myGroupObserved,
        myGroupExact,
        myGroupCoverage: myGroup.coverage,
        otherGroupId: otherGroup.group,
        otherGroupSeats: [...otherGroup.seats].sort((a, b) => a - b),
        otherGroupObserved,
        otherGroupTotal,
        otherGroupResidual,
        otherGroupAllocated: 0,
        otherSingleExact,
      };
    }
  } else if (defeated && !hasServerTotals && bossMaxHp && bossMaxHp > 0) {
    // Legacy single-missing-seat residual fallback when bossGroupSeats are unavailable
    const residualHp = Math.max(0, bossMaxHp - baseObservedSum);
    const missingActiveSeats = activeSeats.filter(r => r.effectiveDamage <= 0);
    const knownActiveSeats = activeSeats.filter(r => r.effectiveDamage > 0);
    const canExactResidualFill = residualHp > 0
      && missingActiveSeats.length === 1
      && knownActiveSeats.length > 0
      && knownActiveSeats.every(r => r.sourceKind === 'server' || (r.sourceKind === 'uplink' && r.isSelf));
    const canCapResidualFill = residualHp > 0 && missingActiveSeats.length === 1 && !canExactResidualFill;
    if (canExactResidualFill) {
      const target = missingActiveSeats[0];
      target.effectiveDamage = residualHp;
      target.sourceKind = 'residual_exact';
      target.isLowerBound = false;
      target.residualKind = 'exact';
      target.residualValue = residualHp;
      usedLegacyExactResidual = true;
    } else if (canCapResidualFill) {
      const target = missingActiveSeats[0];
      target.residualKind = 'cap';
      target.residualValue = residualHp;
    }
  }

  const attributedTotalDamage = seats.reduce((acc, r) => acc + r.effectiveDamage, 0);
  const allSeatsExact = Boolean(
    hasServerTotals
    || (halfFieldSummary?.otherSingleExact && halfFieldSummary.myGroupExact)
    || usedLegacyExactResidual,
  );

  // Unattributed HP:
  // - If server totals arrived & not live op=8 excess -> 0
  // - If authoritativeDealtHp > attributedTotalDamage -> authoritativeDealtHp - attributedTotalDamage
  const unattributedHp = (() => {
    if (hasServerTotals) {
      if (!defeated && liveHpRaw !== null && authoritativeDealtHp !== null && authoritativeDealtHp > attributedTotalDamage) {
        return authoritativeDealtHp - attributedTotalDamage;
      }
      return 0;
    }
    if (authoritativeDealtHp !== null && authoritativeDealtHp > attributedTotalDamage) {
      return authoritativeDealtHp - attributedTotalDamage;
    }
    return 0;
  })();

  const teamTotalDamage = hasServerTotals && !(!defeated && liveHpRaw !== null)
    ? attributedTotalDamage
    : Math.max(authoritativeDealtHp ?? 0, attributedTotalDamage);

  const hasCompleteTeamTotals = Boolean(
    allSeatsExact
    && (
      !hasServerTotals
      || isSettlement
      || (unattributedHp === 0 && !activeSeats.some(s => s.effectiveDamage <= 0 && s.serverDamage === undefined))
    ),
  );

  // Constrained water-filling proportional split of unattributed/opposite-half-field residual:
  // - Never contaminates exact local half-field (uplink) or server-settled seats.
  // - Strictly respects untriggered down-366 milestone ceilings (<20% / <50% / <80%) whenever 366 is reliable.
  const maxDamageStrictlyBelowMilestone = (maxHp: number, milestonePct: number): number => {
    let cap = Math.max(0, Math.floor((maxHp * milestonePct) / 100) - 1);
    while (cap > 0 && (computeFlooredBossHpPct(cap, maxHp) ?? 0) >= milestonePct) {
      cap -= 1;
    }
    return cap;
  };

  const hasAnyMilestoneSignal = seats.some(s => (s.rawBossPercent ?? 0) > 0);
  const milestoneStreamConsistent = bossMaxHp !== null && bossMaxHp > 0 && seats.every(s => {
    if (s.eliminated || s.sourceKind === 'uplink' || s.sourceKind === 'server') return true;
    const pct = computeFlooredBossHpPct(s.effectiveDamage, bossMaxHp) ?? 0;
    if (pct >= 80) return (s.rawBossPercent ?? 0) >= 80;
    if (pct >= 50) return (s.rawBossPercent ?? 0) >= 50;
    if (pct >= 20) return (s.rawBossPercent ?? 0) >= 20;
    return true;
  });
  const hasReliableMilestoneCeilings = Boolean(
    bossMaxHp && bossMaxHp > 0
    && milestoneStreamConsistent
    && (hasAnyMilestoneSignal || seats.every(s => s.eliminated || (computeFlooredBossHpPct(s.effectiveDamage, bossMaxHp) ?? 0) < 20)),
  );

  const milestoneCeilingForSeat = (row: BossSeatAttribution): number | null => {
    if (!hasReliableMilestoneCeilings || !bossMaxHp || bossMaxHp <= 0) return null;
    const knownPct = Math.max(row.rawBossPercent ?? 0, computeFlooredBossHpPct(row.effectiveDamage, bossMaxHp) ?? 0);
    if (knownPct < 20 && (row.rawBossPercent === undefined || row.rawBossPercent < 20)) {
      return maxDamageStrictlyBelowMilestone(bossMaxHp, 20);
    }
    if (knownPct < 50 && (row.rawBossPercent === undefined || row.rawBossPercent < 50)) {
      return maxDamageStrictlyBelowMilestone(bossMaxHp, 50);
    }
    if (knownPct < 80 && (row.rawBossPercent === undefined || row.rawBossPercent < 80)) {
      return maxDamageStrictlyBelowMilestone(bossMaxHp, 80);
    }
    return bossMaxHp;
  };

  // Also tighten upperBoundDamage by milestone ceiling whenever reliable
  if (hasReliableMilestoneCeilings && bossMaxHp && bossMaxHp > 0) {
    for (const row of seats) {
      if (row.eliminated || row.upperBoundDamage === null) continue;
      const mCeil = milestoneCeilingForSeat(row);
      if (mCeil !== null && mCeil < row.upperBoundDamage) {
        row.upperBoundDamage = Math.max(row.effectiveDamage, mCeil);
        if (row.residualKind === 'cap' && row.residualValue !== null && row.upperBoundDamage < row.residualValue) {
          row.residualValue = row.upperBoundDamage;
        }
      }
    }
  }

  let allocatedTotalDamage = 0;
  const canSplitResidual = Boolean(
    !solo
    && !hasServerTotals
    && unattributedHp > 0
    && bossMaxHp && bossMaxHp > 0
    && (hasBreakdown || attributedTotalDamage > 0 || defeated),
  );
  if (canSplitResidual && bossMaxHp && bossMaxHp > 0) {
    let splitPool = 0;
    let eligibleSeats: BossSeatAttribution[] = [];
    if (halfFieldSummary && halfFieldSummary.otherGroupResidual > 0) {
      eligibleSeats = halfFieldSummary.otherGroupSeats
        .map(s => seatById.get(s))
        .filter((row): row is BossSeatAttribution => row !== undefined);
      splitPool = Math.min(unattributedHp, halfFieldSummary.otherGroupResidual);
    } else if (defeated) {
      eligibleSeats = activeSeats.filter(
        r => r.sourceKind !== 'server'
          && r.sourceKind !== 'uplink'
          && r.sourceKind !== 'half_field_exact'
          && r.sourceKind !== 'residual_exact',
      );
      splitPool = unattributedHp;
    }

    if (splitPool > 0 && eligibleSeats.length > 0) {
      const capBySeat = new Map<number, number>();
      for (const s of eligibleSeats) {
        const mCeil = milestoneCeilingForSeat(s);
        const upperLimit = mCeil !== null ? Math.min(bossMaxHp, mCeil) : bossMaxHp;
        capBySeat.set(s.seat, Math.max(0, Math.min(splitPool, upperLimit - s.effectiveDamage)));
      }
      const hasPositiveObs = eligibleSeats.some(s => s.effectiveDamage > 0);
      const weightBySeat = new Map<number, number>();
      for (const s of eligibleSeats) {
        const cap = capBySeat.get(s.seat) ?? 0;
        if (cap <= 0) {
          weightBySeat.set(s.seat, 0);
        } else if (s.effectiveDamage > 0) {
          weightBySeat.set(s.seat, s.effectiveDamage);
        } else if (hasPositiveObs) {
          // 0-observation seat under <20% milestone gets midpoint anchor (10% of boss HP, capped by headroom)
          const zeroAnchor = Math.max(1, Math.min(cap, Math.round(bossMaxHp * 0.1)));
          weightBySeat.set(s.seat, zeroAnchor);
        } else {
          weightBySeat.set(s.seat, 1);
        }
      }

      const allocFloat = new Map<number, number>(eligibleSeats.map(s => [s.seat, 0]));
      let remaining = splitPool;
      let active = eligibleSeats.filter(s => (capBySeat.get(s.seat) ?? 0) > 0 && (weightBySeat.get(s.seat) ?? 0) > 0);
      for (let iter = 0; iter < 8 && remaining > 1e-6 && active.length > 0; iter++) {
        const wSum = active.reduce((acc, s) => acc + (weightBySeat.get(s.seat) ?? 0), 0);
        if (wSum <= 0) break;
        let overflow = 0;
        const nextActive: BossSeatAttribution[] = [];
        for (const s of active) {
          const cur = allocFloat.get(s.seat) ?? 0;
          const cap = capBySeat.get(s.seat) ?? 0;
          const headroom = Math.max(0, cap - cur);
          const share = remaining * ((weightBySeat.get(s.seat) ?? 0) / wSum);
          if (share >= headroom - 1e-6) {
            allocFloat.set(s.seat, cap);
            overflow += share - headroom;
          } else {
            allocFloat.set(s.seat, cur + share);
            nextActive.push(s);
          }
        }
        remaining = overflow;
        active = nextActive;
      }

      // Integer reconciliation: preserve exact total without breaching any seat cap
      const maxAllocatable = Math.min(
        splitPool,
        eligibleSeats.reduce((acc, s) => acc + (capBySeat.get(s.seat) ?? 0), 0),
      );
      const allocInt = new Map<number, number>();
      let intSum = 0;
      for (const s of eligibleSeats) {
        const cap = capBySeat.get(s.seat) ?? 0;
        const val = Math.min(cap, Math.max(0, Math.floor(allocFloat.get(s.seat) ?? 0)));
        allocInt.set(s.seat, val);
        intSum += val;
      }
      let diff = maxAllocatable - intSum;
      if (diff > 0) {
        const byFrac = [...eligibleSeats]
          .filter(s => (allocInt.get(s.seat) ?? 0) < (capBySeat.get(s.seat) ?? 0))
          .sort((a, b) =>
            ((allocFloat.get(b.seat) ?? 0) - (allocInt.get(b.seat) ?? 0))
            - ((allocFloat.get(a.seat) ?? 0) - (allocInt.get(a.seat) ?? 0))
            || a.seat - b.seat,
          );
        for (const s of byFrac) {
          if (diff <= 0) break;
          const cur = allocInt.get(s.seat) ?? 0;
          const cap = capBySeat.get(s.seat) ?? 0;
          const add = Math.min(diff, cap - cur);
          if (add > 0) {
            allocInt.set(s.seat, cur + add);
            diff -= add;
          }
        }
      }

      for (const s of eligibleSeats) {
        const delta = allocInt.get(s.seat) ?? 0;
        if (delta > 0) {
          s.allocatedDelta = delta;
          s.isProportionalSplit = true;
          allocatedTotalDamage += delta;
        }
      }
      if (halfFieldSummary && allocatedTotalDamage > 0) {
        halfFieldSummary.otherGroupAllocated = allocatedTotalDamage;
      }
    }
  }

  const remainingUnattributedHp = Math.max(0, unattributedHp - allocatedTotalDamage);
  const estimatedTeamTotalDamage = attributedTotalDamage + allocatedTotalDamage;
  const hasProportionalSplit = allocatedTotalDamage > 0;

  // Finalize per-seat percentages (strictly floored Boss HP % as primary displayPct)
  for (const row of seats) {
    if (row.eliminated || row.ungrouped) {
      row.bossHpPct = null;
      row.flooredBossHpPct = null;
      row.upperBoundFlooredPct = null;
      row.allocatedDelta = 0;
      row.estimatedTotalDamage = 0;
      row.estimatedBossHpPct = null;
      row.estimatedFlooredBossHpPct = null;
      row.isProportionalSplit = false;
      row.teamSharePct = 0;
      row.displayPct = 0;
      row.belowThreshold = false;
      continue;
    }
    row.estimatedTotalDamage = row.effectiveDamage + row.allocatedDelta;
    row.teamSharePct = attributedTotalDamage > 0
      ? (row.effectiveDamage * 100) / attributedTotalDamage
      : (row.rawBossPercent ?? 0);

    const milestoneProtectionPct = row.sourceKind === 'milestone'
      ? row.milestonePct
      : (!bossMaxHp && row.effectiveDamage <= 0 && (row.rawBossPercent ?? 0) > 0 ? row.rawBossPercent : null);

    row.flooredBossHpPct = computeFlooredBossHpPct(row.effectiveDamage, bossMaxHp, milestoneProtectionPct);
    row.upperBoundFlooredPct = row.upperBoundDamage !== null && row.upperBoundDamage > 0
      ? computeFlooredBossHpPct(row.upperBoundDamage, bossMaxHp)
      : null;
    row.bossHpPct = bossMaxHp && bossMaxHp > 0 && row.effectiveDamage > 0
      ? Math.min(100, (row.effectiveDamage * 100) / bossMaxHp)
      : (row.sourceKind === 'milestone' ? row.milestonePct : (row.effectiveDamage <= 0 && row.rawBossPercent !== undefined ? row.rawBossPercent : null));

    row.estimatedBossHpPct = bossMaxHp && bossMaxHp > 0 && row.estimatedTotalDamage > 0
      ? Math.min(100, (row.estimatedTotalDamage * 100) / bossMaxHp)
      : row.bossHpPct;
    row.estimatedFlooredBossHpPct = row.estimatedTotalDamage > 0
      ? computeFlooredBossHpPct(row.estimatedTotalDamage, bossMaxHp, row.isProportionalSplit ? null : milestoneProtectionPct)
      : row.flooredBossHpPct;

    row.displayPct = row.flooredBossHpPct !== null
      ? row.flooredBossHpPct
      : Math.max(0, Math.min(100, Math.floor(row.teamSharePct)));

    row.belowThreshold = !row.eliminated
      && teamTotalDamage > 0
      && row.effectiveDamage === 0
      && row.directDamage === 0
      && row.milestoneFloor === null
      && row.residualKind === null
      && row.allocatedDelta === 0;
  }

  // Build per-seat remainder / allocated-damage rows (shown below ranked named operators)
  const allocatedOpRows: BossAllocatedOpRow[] = [];
  if (!solo && opRows.length > 0) {
    const displayedOps = opRows.slice(0, BOSS_TOP_OPERATORS_LIMIT);
    const truncatedOps = opRows.slice(BOSS_TOP_OPERATORS_LIMIT);
    const opSumBySeat = new Map<number, number>();
    for (const op of displayedOps) {
      opSumBySeat.set(op.seat, (opSumBySeat.get(op.seat) ?? 0) + op.damage);
    }
    const truncatedSumBySeat = new Map<number, number>();
    for (const op of truncatedOps) {
      truncatedSumBySeat.set(op.seat, (truncatedSumBySeat.get(op.seat) ?? 0) + op.damage);
    }
    const opDenom = Math.max(teamTotalDamage, estimatedTeamTotalDamage, opRows.reduce((s, o) => s + o.damage, 0));
    const minVisibleRem = Math.max(10_000, Math.round((bossMaxHp ?? 0) * 0.005));
    const resolveOwner = input.resolveOwner ?? (() => undefined);

    for (const row of activeSeats) {
      const rankedSum = opSumBySeat.get(row.seat) ?? 0;
      const hasTruncatedForSeat = (truncatedSumBySeat.get(row.seat) ?? 0) > 0;
      const hasUnknownSource = isLinkedBoss && prelimBySeat.get(row.seat)!.envUplinkSum > 0;
      // Local uplink seats with complete per-operator rows skip tiny env-only differences (<=8%),
      // unless proportional split applied, uplink operator detail is incomplete (<92%), or Top 10 truncated operators.
      if (
        !row.isProportionalSplit
        && !hasUnknownSource
        && !hasTruncatedForSeat
        && (row.sourceKind === 'uplink' || (row.hasLocalUplink && row.sourceKind === 'server'))
        && rankedSum >= row.estimatedTotalDamage * 0.92
      ) {
        continue;
      }
      const rem = Math.round(row.estimatedTotalDamage - rankedSum);
      if (rem <= 0) continue;
      if (!row.isProportionalSplit && rem < minVisibleRem) continue;
      const isEstimated = row.isProportionalSplit || row.isLowerBound || row.residualKind === 'exact';
      const kind: 'allocated' | 'unranked' = row.isProportionalSplit ? 'allocated' : 'unranked';
      let label = '其余单卡';
      let sublabel = kind === 'allocated'
        ? (rankedSum > 0 ? '其余未上榜单卡' : '未上榜单卡')
        : hasTruncatedForSeat
          ? '未入Top10单卡 · 精确余量'
          : row.sourceKind === 'uplink'
            ? (rankedSum > 0 ? '其余单卡 · 本端实测余量' : '同场席位 · 本端实测')
            : (rankedSum > 0 ? '未入前3单卡 · 精确余量' : '未入前3席位 · 精确余量');
      if (hasUnknownSource || (isLinkedBoss && !row.hasLocalUplink)) {
        label = '未归属伤害';
        sublabel = hasTruncatedForSeat ? '含未入Top10单卡' : isEstimated ? '席位推算余量' : '席位总伤减去上榜单卡';
      } else if (row.residualKind === 'exact') {
        sublabel = row.fromHalfField ? '跨场推算余量' : '余血推算余量';
      } else if (row.isLowerBound && !row.isProportionalSplit) {
        sublabel = '席位观测下限';
      }
      allocatedOpRows.push({
        key: `${kind}:${row.seat}`,
        seat: row.seat,
        owner: resolveOwner(row.seat),
        isSelf: row.isSelf,
        damage: rem,
        isEstimated,
        kind,
        label,
        sublabel,
        bossHpPct: bossMaxHp && bossMaxHp > 0 ? Math.min(100, (rem * 100) / bossMaxHp) : null,
        share: opDenom > 0 ? rem / opDenom : 0,
      });
    }
    allocatedOpRows.sort((a, b) => b.damage - a.damage || a.seat - b.seat);
  }

  const effectiveDepletedForPct = authoritativeDealtHp !== null
    ? Math.max(attributedTotalDamage, authoritativeDealtHp)
    : attributedTotalDamage;
  const bossDealtPct = bossMaxHp && bossMaxHp > 0
    ? Math.min(100, (effectiveDepletedForPct * 100) / bossMaxHp)
    : null;
  const bossRemainPct = defeated
    ? 0
    : hasAuthoritativeBossHp && bossRemainHp !== null && bossMaxHp && bossMaxHp > 0
      ? Math.max(0, Math.min(100, Math.round((bossRemainHp * 100) / bossMaxHp)))
      : null;

  return {
    roundNo,
    solo,
    selfSeat,
    defeated,
    hasServerTotals,
    linkedDamageNote: isLinkedBoss ? '未归属伤害可能包含“碎铳之簧”传导，无法分摊到具体干员。' : null,
    hasProtocolBreakdown,
    hasTeleBossFallback,
    hasBreakdown,
    recorded,
    bossMaxHp,
    bossRemainHp,
    hasAuthoritativeBossHp,
    authoritativeDealtHp,
    attributedTotalDamage,
    estimatedTeamTotalDamage,
    allocatedTotalDamage,
    hasProportionalSplit,
    teamTotalDamage,
    unattributedHp,
    remainingUnattributedHp,
    bossDealtPct,
    bossRemainPct,
    countdownSec,
    clearedEnemies,
    selfUplinkTotal,
    allSeatsExact,
    hasCompleteTeamTotals,
    seats,
    halfFieldSummary,
    opRows,
    allocatedOpRows,
  };
}

/**
 * 实时战报面板（BossDamage）与离线导出（HTML / PNG）唯一共用的首领削血分段条计算。
 */
export function buildBossHpBarLayout(attr: BossAttributionResult): BossHpBarLayout | null {
  const bossMaxHp = attr.bossMaxHp;
  if (!bossMaxHp || bossMaxHp <= 0) return null;

  const rawSegTotalPct = attr.seats.reduce(
    (sum, r) => sum + (r.estimatedTotalDamage > 0 ? (r.estimatedTotalDamage / bossMaxHp) * 100 : 0),
    0,
  );
  const normalizeDefeatedServer = Boolean(attr.defeated && attr.hasServerTotals && rawSegTotalPct > 0);
  const segScale = rawSegTotalPct > 100 || normalizeDefeatedServer ? 100 / rawSegTotalPct : 1;

  const segments: BossHpBarSegment[] = attr.seats
    .filter(r => r.estimatedTotalDamage > 0)
    .sort((a, b) => b.estimatedTotalDamage - a.estimatedTotalDamage || a.seat - b.seat)
    .map(r => {
      const confirmedTruePct = (r.effectiveDamage / bossMaxHp) * 100;
      const allocatedTruePct = (r.allocatedDelta / bossMaxHp) * 100;
      const truePct = confirmedTruePct + allocatedTruePct;
      const confirmedWidthPct = confirmedTruePct * segScale;
      const allocatedWidthPct = allocatedTruePct * segScale;
      const widthPct = confirmedWidthPct + allocatedWidthPct;
      const hasAllocatedSplit = allocatedWidthPct > 0.01;
      const normalizedForDefeat = normalizeDefeatedServer && rawSegTotalPct < 99.5;
      const labelPct = normalizedForDefeat ? widthPct : truePct;
      const flooredSegPct = normalizedForDefeat
        ? Math.min(100, Math.max(0, Math.floor(widthPct)))
        : hasAllocatedSplit
          ? (r.estimatedFlooredBossHpPct ?? Math.min(100, Math.max(0, Math.floor(truePct))))
          : (r.flooredBossHpPct ?? Math.min(100, Math.max(0, Math.floor(truePct))));
      const labelPctText = hasAllocatedSplit
        ? `${flooredSegPct}%`
        : `${!normalizedForDefeat && r.isLowerBound ? '≥' : ''}${flooredSegPct}%`;
      return {
        seat: r.seat,
        row: r,
        truePct,
        widthPct,
        confirmedWidthPct,
        allocatedWidthPct,
        hasAllocatedSplit,
        labelPct,
        labelPctText,
        normalizedForDefeat,
      };
    });

  const attributedPct = Math.min(100, (attr.attributedTotalDamage / bossMaxHp) * 100);
  const attributedWidthPct = Math.min(100, segments.reduce((s, seg) => s + seg.widthPct, 0));

  let unattributedWidthPct = 0;
  if (attr.remainingUnattributedHp > 0) {
    unattributedWidthPct = attr.defeated
      ? Math.max(0, 100 - attributedWidthPct)
      : Math.min(Math.max(0, 100 - attributedWidthPct), (attr.remainingUnattributedHp / bossMaxHp) * 100);
  } else if (attr.defeated && !normalizeDefeatedServer && !attr.hasProportionalSplit && attributedWidthPct < 99.9) {
    unattributedWidthPct = Math.max(0, 100 - attributedWidthPct);
  }

  const remainPct = attr.defeated
    ? 0
    : Math.max(0, 100 - Math.min(100, attributedWidthPct + unattributedWidthPct));

  const dealtPct = attr.authoritativeDealtHp !== null
    ? Math.min(100, (attr.authoritativeDealtHp / bossMaxHp) * 100)
    : Math.min(100, (attr.estimatedTeamTotalDamage / bossMaxHp) * 100);

  const floorTenths = (pct: number): number => {
    if (!Number.isFinite(pct) || pct <= 0) return 0;
    const clamped = Math.min(100, Math.max(0, pct));
    return Math.floor(clamped * 10 + 1e-7);
  };
  const coveredPct = Math.min(100, (attr.estimatedTeamTotalDamage / bossMaxHp) * 100);
  const coveredTenths = floorTenths(coveredPct);
  const hasPositiveRemain = !attr.defeated && (
    remainPct > 0
    || (attr.bossRemainHp !== null && attr.bossRemainHp > 0)
  );
  const rawDealtTenths = floorTenths(dealtPct);
  const remainTenths = hasPositiveRemain
    ? Math.max(1, 1000 - Math.min(999, rawDealtTenths))
    : 0;
  const dealtTenths = remainTenths > 0 ? Math.min(999, rawDealtTenths) : rawDealtTenths;
  const attributedPctText = formatFlooredPctOneDecimal(attributedPct);
  const dealtPctText = dealtTenths > 0 ? pctOneDecimalFmt.format(dealtTenths / 10) : '0';
  const remainPctText = remainTenths > 0 ? pctOneDecimalFmt.format(remainTenths / 10) : '0';

  const unattributedTenths = unattributedWidthPct > 0
    ? (remainTenths > 0
        ? Math.max(1, 1000 - coveredTenths - remainTenths)
        : Math.max(1, 1000 - coveredTenths))
    : 0;
  const unattributedPctText = unattributedTenths > 0 ? pctOneDecimalFmt.format(unattributedTenths / 10) : '0';

  const unattributedIsHalfFieldSplit = Boolean(
    unattributedWidthPct > 0
    && attr.halfFieldSummary
    && attr.halfFieldSummary.otherGroupSeats.length >= 2
    && attr.halfFieldSummary.otherGroupResidual > 0
    && attr.remainingUnattributedHp <= attr.halfFieldSummary.otherGroupResidual + 1,
  );
  const otherSeatsTag = attr.halfFieldSummary
    ? `${attr.halfFieldSummary.otherGroupSeats.join('·')}席`
    : '异侧';
  const unattributedSegmentLabel = unattributedIsHalfFieldSplit
    ? `${otherSeatsTag}待拆 ${unattributedPctText}%`
    : `未归因 ${unattributedPctText}%`;

  const headerRightText = attr.defeated
    ? ((attr.hasProportionalSplit && attr.remainingUnattributedHp <= 0) || (attributedPct >= 99.5 && attr.remainingUnattributedHp <= 0)
        ? '100% · 已击破'
        : unattributedIsHalfFieldSplit
          ? `已拆分 ${attributedPctText}% · 已击破`
          : `已记录 ${attributedPctText}% · 已击破`)
    : `已削血 ${dealtPctText}% · 剩余 ${remainPctText}%`;

  return {
    bossMaxHp,
    segments,
    hasProportionalSplit: attr.hasProportionalSplit,
    attributedPct,
    attributedPctText,
    attributedWidthPct,
    unattributedWidthPct,
    unattributedPctText,
    unattributedIsHalfFieldSplit,
    unattributedSegmentLabel,
    remainPct,
    remainPctText,
    dealtPct,
    dealtPctText,
    normalizeDefeatedServer,
    headerRightText,
  };
}

export function formatHalfFieldReconciliationLabel(summary: BossHalfFieldSummary): {
  myText: string;
  otherText: string;
  residualText: string;
  fullText: string;
} {
  const mySeats = `${summary.myGroupSeats.join('·')}席`;
  const otherSeats = `${summary.otherGroupSeats.join('·')}席`;
  const myTag = summary.myGroupExact ? '同场实测' : '同场观测';
  const myText = `${myTag} (${mySeats}) ${formatTelemetryTotal(summary.myGroupDamage)}`;
  const otherTag = summary.otherSingleExact
    ? '异侧单席跨场推算'
    : summary.myGroupExact
      ? '异侧合计'
      : '异侧上限';
  const otherText = `${otherTag} (${otherSeats}) ${formatTelemetryTotal(summary.otherGroupTotal)}`;
  const residualText = summary.otherSingleExact
    ? '未归因 0%'
    : summary.otherGroupAllocated > 0 && summary.otherGroupAllocated >= summary.otherGroupResidual
      ? ''
      : summary.otherGroupAllocated > 0
        ? `异侧待补 ${formatTelemetryTotal(summary.otherGroupResidual - summary.otherGroupAllocated)}`
        : summary.otherGroupResidual > 0
          ? `异侧未拆分 ${formatTelemetryTotal(summary.otherGroupResidual)}`
          : '';
  const fullText = [myText, otherText, residualText].filter(Boolean).join(' · ');
  return { myText, otherText, residualText, fullText };
}

/**
 * 汇总「伤害统计」页（单回合或全部累计）下各席位的分配伤害 / 其余单卡余量行，与 Boss 伤害面板 100% 同源。
 */
export function computeTelemetryAllocatedRows(params: {
  report: BattleReport | null | undefined;
  selectedRound: number | 'live';
  seatFilter: number | 'all';
  shareDenom: number;
  resolveOwner?: (seat: number) => string | undefined;
}): BossAllocatedOpRow[] {
  const { report, selectedRound, seatFilter, shareDenom, resolveOwner } = params;
  if (!report || isSoloMode(report.mode)) return [];
  const rounds = Array.isArray(report.rounds) ? report.rounds : [];
  const bossRounds = Array.isArray(report.bossRounds) ? report.bossRounds : [];
  const targetRounds = selectedRound === 'live'
    ? rounds.filter(r => bossRounds.includes(r.number) || hasBossDamage(r))
    : rounds.filter(r => r.number === selectedRound);
  if (!targetRounds.length) return [];

  // 同一席位的未归属伤害不能在累计时并入已知的单卡余量。
  const bySource = new Map<string, BossAllocatedOpRow>();

  for (const r of targetRounds) {
    const attr = computeBossAttribution({
      report,
      round: r,
      roundNo: r.number,
      solo: false,
      selfSeat: report.self,
      resolveOwner,
    });
    for (const row of attr.allocatedOpRows) {
      if (seatFilter !== 'all' && row.seat !== seatFilter) continue;
      const key = `tele-${row.seat}:${row.label}`;
      const prev = bySource.get(key);
      if (!prev) {
        bySource.set(key, { ...row, key, bossHpPct: null });
      } else {
        prev.damage += row.damage;
        prev.isEstimated ||= row.isEstimated;
        if (row.kind === 'allocated') prev.kind = 'allocated';
        if (prev.sublabel !== row.sublabel) prev.sublabel = prev.isEstimated ? '跨回合合计 · 含推算' : '跨回合合计';
      }
    }
  }

  const out = [...bySource.values()];
  for (const row of out) row.share = shareDenom > 0 ? row.damage / shareDenom : 0;
  out.sort((a, b) => b.damage - a.damage || a.seat - b.seat);
  return out;
}
