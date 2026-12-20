// 青逝痕 Tenkinoko 制作
import { ALL_CORE_COVENANT_NAMES } from '../data/strongholdData';
import {
  detectReportSeason,
  hasBossDamage,
  REPORT_SEATS,
  type BattleReport,
  type BattleRound,
  type ReportSeat,
} from './battleReportData';
import { isCombatRound } from './battleReportExport';
import { recordStorageId, reportWithPlayerNames, type ReportRecord } from './battleReports';
import { computeBossAttribution } from './bossAttribution';
import { isNonOperatorEnvRow, isSoloMode } from './combatTelemetry';
import { computeSeatCovenants, mapBannedBondsToCovenants, mapBondIdToCovenant, normalizeOperatorName } from './covenantBonds';
import ranks from './reportEnemyRanks.json';

export type CareerSequence = 'seq1' | 'seq0';
export type CareerPlayType = 'ally' | 'solo';

export interface CareerActivatedBond {
  name: string;
  peakStacks: number;
  isPrimary?: boolean;
}

export interface CareerPeakUnit {
  charId: string;
  name: string;
  maxSingleDamage?: number;
  peakAtk?: number;
  peakAtkSpeed?: number;
  round?: number;
}

export interface CareerPeakPanelUnit {
  charId: string;
  name: string;
  peakAtk: number;
  peakAtkSpeed: number;
  round?: number;
}

export interface CareerTeammateStat {
  name: string;
  seat: number;
  won: boolean;
  helpedMeKills: number;
  iHelpedKills: number;
  bossDamageShare: number;
  soloWaitSec: number;
}

export interface CareerLedgerEntry {
  matchKey: string;
  endedAt: number;
  catalogVersion: CareerSequence;
  mode: string;
  playType: CareerPlayType;
  difficulty: string;
  maxRound: number;
  hasR15: boolean;
  clearedR14: boolean;
  clearedR15: boolean;
  clearedFinal: boolean;
  zeroLeak: boolean;
  selfSeat: number | null;
  selfLeaks: number;
  activatedBonds: CareerActivatedBond[];
  bossDamageShare: number;
  peakUnit: CareerPeakUnit | null;
  peakPanelUnit?: CareerPeakPanelUnit | null;
  assistKills: number;
  assistEliteKills: number;
  teammates: CareerTeammateStat[];
  sourceReportId?: string;
}

export interface CareerFilter {
  sequence: CareerSequence;
  playType: 'all' | CareerPlayType;
  difficulty: string;
  coreBonds?: readonly string[];
  bondMatch?: 'any' | 'all';
  result?: 'all' | 'cleared' | 'uncleared';
}

export interface CareerRecordWallItem {
  id: 'maxSingleDamage' | 'peakStats' | 'maxBondStacks' | 'maxSingleMatchAssists';
  title: string;
  valueText: string;
  subjectText: string;
  subText: string;
  hasData: boolean;
  difficulty: string;
  endedAt: number;
  matchKey: string;
  sourceReportId?: string;
}

export interface CareerSquadRow {
  name: string;
  matches: number;
  wins: number;
  winRate: number;
  helpedMeKills: number;
  iHelpedKills: number;
  avgBossDamageShare: number;
  totalSoloWaitSec: number;
}

export interface CareerArchetypeRow {
  archetype: string;
  matches: number;
  wins: number;
  winRate: number;
  avgBossShare: number;
  maxStacks: number;
  avgLeaks: number;
  avgRound: number;
}

export interface CareerDashboardStats {
  sequence: CareerSequence;
  playType: 'all' | CareerPlayType;
  difficulty: string;
  matchCount: number;
  allyCount: number;
  soloCount: number;
  clearedCount: number;
  zeroLeakCount: number;
  zeroLeakRate: number;
  isQuickOnly: boolean;
  showR15: boolean;
  r14EligibleCount: number;
  r14ClearCount: number;
  r14Rate: number;
  r15EligibleCount: number;
  r15ClearCount: number;
  r15Rate: number;
  finalClearRate: number;
  avgBossShare: number;
  avgClearRound: number;
  avgReachedRound: number;
  totalAssistKills: number;
  totalAssistEliteKills: number;
  recordsWall: CareerRecordWallItem[];
  squad: {
    isSoloEmptyGuide: boolean;
    candidateCount: number;
    rows: CareerSquadRow[];
  };
  archetypes: CareerArchetypeRow[];
}

export const CAREER_CORE_BONDS: readonly string[] = ALL_CORE_COVENANT_NAMES;
const CORE_COVENANT_SET = new Set(CAREER_CORE_BONDS);
const ELITE_OR_BOSS_IDS = new Set<string>([...ranks.elite, ...ranks.boss]);

const OFFICIAL_MODE_LABELS: Readonly<Record<string, string>> = {
  mode_multi_funny: '标准模拟',
  mode_multi_normal: '险境模拟',
  mode_multi_hard: '绝境模拟',
  mode_multi_abyss: '终极模拟',
  mode_single_funny: '极速模拟',
  mode_training_2: '入门协议',
  mode_solo_stage: '单人作战关卡',
};

const LABEL_TO_MODE_ID: Readonly<Record<string, string>> = {
  标准模拟: 'mode_multi_funny',
  险境模拟: 'mode_multi_normal',
  绝境模拟: 'mode_multi_hard',
  终极模拟: 'mode_multi_abyss',
  极速模拟: 'mode_single_funny',
  入门协议: 'mode_training_2',
  单人作战关卡: 'mode_solo_stage',
};

const CANONICAL_DIFFICULTY_ORDER = [
  '终极模拟',
  '绝境模拟',
  '险境模拟',
  '标准模拟',
  '极速模拟',
  ...Array.from({ length: 20 }, (_, i) => `规程等级${20 - i}`),
];

export const ALLY_OFFICIAL_DIFFICULTIES = ['标准模拟', '险境模拟', '绝境模拟', '终极模拟'] as const;
export const SOLO_OFFICIAL_DIFFICULTIES = [
  '极速模拟',
  ...Array.from({ length: 20 }, (_, i) => `规程等级${i + 1}`),
] as const;

export function inferModeId(rawMode?: string | null, rawDifficulty?: string | null): string {
  const cleanMode = (rawMode ?? '').trim();
  if (cleanMode) return cleanMode;
  const cleanDiff = (rawDifficulty ?? '').trim();
  if (!cleanDiff) return '';
  if (Object.hasOwn(LABEL_TO_MODE_ID, cleanDiff)) return LABEL_TO_MODE_ID[cleanDiff];
  const singleMatch = /^规程等级\s*(\d+)$/.exec(cleanDiff);
  if (singleMatch) return `mode_single_${singleMatch[1]}`;
  return '';
}

export function resolveOfficialDifficulty(mode: string, rawDifficulty?: string): string {
  const cleanMode = mode.trim();
  if (Object.hasOwn(OFFICIAL_MODE_LABELS, cleanMode)) {
    return OFFICIAL_MODE_LABELS[cleanMode];
  }
  const singleMatch = /^mode_single_(\d+)$/.exec(cleanMode);
  if (singleMatch) {
    return `规程等级${singleMatch[1]}`;
  }
  const cleanDiff = (rawDifficulty ?? '').trim();
  if (cleanDiff) return cleanDiff;
  return cleanMode || '未知难度';
}

export function modeHasR15(mode: string): boolean {
  const clean = mode.trim();
  return clean !== 'mode_multi_funny' && clean !== 'mode_single_funny' && !/^mode_single_[1-4]$/.test(clean);
}

export function difficultyHasR15(difficulty: string): boolean {
  const clean = difficulty.trim();
  if (clean === '标准模拟' || clean === '极速模拟') return false;
  if (/^规程等级[1-4]$/.test(clean)) return false;
  return true;
}

export function resolveCareerSequence(report: BattleReport, seenAt?: number): CareerSequence {
  const detected = detectReportSeason(report, seenAt !== undefined ? { seenAt } : undefined);
  if (detected === 'V3_1') return 'seq0';
  if (detected === 'V3_1_1' && report.catalogVersion !== 'V3_1' && report.catalogVersion !== 'seq0') {
    return 'seq1';
  }
  if (report.catalogVersion === 'V3_1' || report.catalogVersion === 'seq0') {
    return 'seq0';
  }
  return 'seq1';
}

export function isEligibleCareerReport(report: BattleReport | null, key?: string): boolean {
  if (!report) return false;
  if (key && key.startsWith('demo:')) return false;
  const effectiveMode = inferModeId(report.mode, report.difficulty);
  if (effectiveMode === 'mode_training_2' || effectiveMode === 'mode_solo_stage') return false;
  if (report.difficulty === '入门协议' || report.difficulty === '单人作战关卡') return false;
  if (!Array.isArray(report.rounds) || report.rounds.length === 0) return false;
  const defeatedCount = Array.isArray(report.defeatedBossRounds) ? report.defeatedBossRounds.length : 0;
  return report.rounds.some(isCombatRound) || defeatedCount > 0;
}

function roundTo1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, roundTo1(n)));
}

function isPlaceholderOperatorName(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed || /^干员\s*#\d+$/.test(trimmed) || /^自选外援（\d+本#\d+）$/.test(trimmed);
}

export function resolveReportSelfSeat(report: BattleReport): ReportSeat | null {
  if (report.self !== null && REPORT_SEATS.includes(report.self as ReportSeat)) {
    return report.self as ReportSeat;
  }
  if (isSoloMode(inferModeId(report.mode, report.difficulty))) {
    return 1;
  }
  return null;
}

function computeRoundSelfLeaks(row: BattleRound, report: BattleReport, selfSeat: ReportSeat | null): number | null {
  if (typeof row.selfLeaks === 'number' && Number.isFinite(row.selfLeaks)) return row.selfLeaks;
  if (selfSeat !== null) {
    if (typeof row.leaks?.[selfSeat] === 'number') return row.leaks[selfSeat];
    if (typeof row.leakMinimums?.[selfSeat] === 'number') return row.leakMinimums[selfSeat];
    if (typeof row.uncoveredLeaks?.[selfSeat] === 'number') return row.uncoveredLeaks[selfSeat];
  }
  return null;
}

// 只合并本人同局的观测。明确的激活标记优先于层数，只有旧战报缺标记时才用正峰值兜底。
function collectCareerBonds(banned: ReadonlySet<string>) {
  const byName = new Map<string, { peakStacks: number; opCount: number; active?: boolean }>();
  const record = (name: string, stacks: number, count: number, active?: boolean) => {
    if (!name || banned.has(name)) return;
    const prev = byName.get(name);
    byName.set(name, {
      peakStacks: Math.max(prev?.peakStacks ?? 0, Number.isFinite(stacks) ? Math.trunc(stacks) : 0),
      opCount: Math.max(prev?.opCount ?? 0, Number.isFinite(count) ? Math.trunc(count) : 0),
      active: prev?.active === true || active === true ? true : active ?? prev?.active,
    });
  };
  const result = (): CareerActivatedBond[] => [...byName]
    .filter(([, b]) => b.active ?? (b.peakStacks > 0))
    .sort(([a, left], [b, right]) =>
      Number(CORE_COVENANT_SET.has(b)) - Number(CORE_COVENANT_SET.has(a))
      || right.peakStacks - left.peakStacks
      || right.opCount - left.opCount
      || a.localeCompare(b, 'zh-CN'))
    .map(([name, b], index) => ({ name, peakStacks: b.peakStacks, ...(index === 0 ? { isPrimary: true } : {}) }));
  return { record, result };
}

export function extractActivatedBonds(report: BattleReport, selfSeat: ReportSeat | null): CareerActivatedBond[] {
  if (selfSeat === null) return [];
  const bonds = collectCareerBonds(new Set([
    ...(report.bannedCovenants ?? []), ...mapBannedBondsToCovenants(report.bannedBonds),
  ]));
  const seatCurves = report.seatBondStacks?.[selfSeat]?.length
    ? report.seatBondStacks[selfSeat]!
    : report.bondStackCurves ?? [];
  for (const curve of seatCurves) {
    if (curve.seat !== selfSeat) continue;
    const name = (curve.name ?? '').trim() || mapBondIdToCovenant(curve.bondId);
    const peak = (curve.series ?? []).reduce((m, pt) => Math.max(m, pt.total), curve.currentTotal ?? 0);
    bonds.record(name, peak, 0);
  }
  const lineup = report.lineups?.[selfSeat];
  // 缺少激活快照时，通用展示会按静态图鉴或背包内转职估算，不能作为历史对局的激活证据。
  if (Array.isArray(lineup?.activeBonds) && (lineup.seat == null || lineup.seat === selfSeat)) {
    for (const bond of computeSeatCovenants(lineup, report.deckPool)) {
      bonds.record(bond.name, bond.stacks, bond.opCount, bond.active);
    }
  }
  for (const seatMap of Object.values(report.roundLineups ?? {})) {
    for (const bond of seatMap?.[selfSeat]?.activeBonds ?? []) {
      const name = bond.name.trim() || mapBondIdToCovenant(bond.bondId);
      bonds.record(name, bond.stacks, bond.count, bond.active);
    }
  }
  return bonds.result();
}

function mobileBonds(
  capture: Record<string, unknown>,
  seat: number | null,
  self: Record<string, unknown> | undefined,
  maxRound: number,
): CareerActivatedBond[] {
  // 原生在本人席位未知时可能选中其他席位的曲线，不能按默认席位归档。
  if (seat === null) return [];
  const bonds = collectCareerBonds(new Set([
    ...mapBannedBondsToCovenants(capture.bannedCovenants), ...mapBannedBondsToCovenants(capture.banned_bonds),
  ]));
  const nameOf = (b: Record<string, unknown>) =>
    mapBondIdToCovenant(String(b.bond_id ?? b.bondId ?? '')) || (typeof b.name === 'string' ? b.name.trim() : '');
  const readActive = (items: unknown) => {
    if (!Array.isArray(items)) return;
    // 与桌面快照一致，同帧后项更正前项；不同回合才取曾激活的并集。
    const observed = new Set<string>();
    for (let i = items.length - 1; i >= 0; i--) {
      const b = items[i];
      if (!b || typeof b !== 'object' || (b.seat != null && Number(b.seat) !== seat)) continue;
      const name = nameOf(b);
      if (!name || observed.has(name)) continue;
      observed.add(name);
      bonds.record(name, Number(b.stacks), Number(b.opCount ?? b.op_count ?? b.count), b.active === true);
    }
  };
  readActive(self?.bonds);
  const snapshots = capture.round_lineups ?? capture.roundLineups;
  if (snapshots && typeof snapshots === 'object') {
    for (const [round, seats] of Object.entries(snapshots)) {
      if (!(Number(round) >= 1 && Number(round) <= maxRound)) continue;
      const row = seats?.[seat];
      readActive(row?.active_bonds ?? row?.activeBonds);
    }
  }
  const curves = capture.bond_stack_curves;
  if (Array.isArray(curves)) for (const curve of curves) {
    if (Number(curve?.seat) !== seat) continue;
    let peak = Number(curve.current_total ?? curve.currentTotal) || 0;
    if (Array.isArray(curve.series)) for (const point of curve.series) {
      peak = Math.max(peak, Number(point?.total) || 0);
    }
    bonds.record(nameOf(curve), peak, 0);
  }
  return bonds.result();
}

function computeSeatBossShare(report: BattleReport, seat: ReportSeat): number {
  const solo = isSoloMode(inferModeId(report.mode, report.difficulty));
  const bossRows = report.rounds.filter(
    r => r.number >= 14 || r.number === 9 || r.phase === 'boss' || r.bossEnded || hasBossDamage(r),
  );
  const shares: number[] = [];
  for (const row of bossRows) {
    const elimRound = report.eliminated?.[seat];
    if (elimRound !== undefined && elimRound < row.number) continue;
    const rawPct = row.bossPercent?.[seat];
    const dmg = row.bossDamage?.[seat];
    const hasRoundBossActivity =
      rawPct !== undefined
      || dmg !== undefined
      || row.bossEnded
      || (Array.isArray(row.bossOfficial) && row.bossOfficial.some(h => h.seat === seat))
      || (Array.isArray(row.bossUplinkRows) && row.bossUplinkRows.some(h => h.seat === seat))
      || row.bossUplink?.[seat] !== undefined;
    if (!hasRoundBossActivity) continue;

    if (typeof rawPct === 'number' && Number.isFinite(rawPct) && (rawPct > 0 || !(dmg && dmg > 0 && row.bossHp))) {
      shares.push(clampPct(rawPct));
      continue;
    }
    if (typeof dmg === 'number' && Number.isFinite(dmg) && dmg >= 0 && row.bossHp && row.bossHp > 0) {
      shares.push(clampPct((dmg / row.bossHp) * 100));
      continue;
    }

    const attr = computeBossAttribution({
      report,
      round: row,
      roundNo: row.number,
      solo,
      selfSeat: report.self,
      normalizeOpName: n => n,
      resolveOwner: () => undefined,
    });
    const seatAttr = attr.seats.find(s => s.seat === seat);
    if (!seatAttr || seatAttr.eliminated) continue;
    if (seatAttr.estimatedFlooredBossHpPct !== null) {
      shares.push(clampPct(seatAttr.estimatedFlooredBossHpPct));
    } else if (seatAttr.flooredBossHpPct !== null) {
      shares.push(clampPct(seatAttr.flooredBossHpPct));
    } else if (attr.bossMaxHp && attr.bossMaxHp > 0 && seatAttr.effectiveDamage > 0) {
      shares.push(clampPct((seatAttr.effectiveDamage / attr.bossMaxHp) * 100));
    } else if (attr.teamTotalDamage > 0 && seatAttr.effectiveDamage > 0) {
      shares.push(clampPct((seatAttr.effectiveDamage / attr.teamTotalDamage) * 100));
    }
  }
  if (shares.length === 0) return 0;
  return clampPct(shares.reduce((sum, v) => sum + v, 0) / shares.length);
}

function extractPeakUnits(
  report: BattleReport,
  selfSeat: ReportSeat | null,
): { peakUnit: CareerPeakUnit | null; peakPanelUnit: CareerPeakPanelUnit | null } {
  // 1. Best single-card damage across boss hits and combat telemetry
  let bestDmg: { charId: string; name: string; damage: number; round?: number } | null = null;
  const considerDamage = (charId: string, rawName: string, damage: number, round?: number) => {
    if (!Number.isFinite(damage) || damage <= 0) return;
    if (isNonOperatorEnvRow(charId, rawName)) return;
    const cleanName = normalizeOperatorName(rawName) || rawName.trim() || charId;
    if (!cleanName || isPlaceholderOperatorName(cleanName)) {
      if (!charId) return;
    }
    if (!bestDmg || damage > bestDmg.damage) {
      bestDmg = {
        charId: charId.trim(),
        name: cleanName || charId,
        damage: Math.round(damage),
        ...(round ? { round } : {}),
      };
    }
  };

  for (const r of report.rounds) {
    const byOpOfficial = new Map<string, { charId: string; name: string; damage: number }>();
    for (const h of r.bossOfficial ?? []) {
      if (selfSeat !== null && h.seat !== selfSeat) continue;
      const charId = (h.charId ?? '').trim();
      const name = normalizeOperatorName(h.operatorName) || (h.operatorName ?? '').trim();
      if (isNonOperatorEnvRow(charId, name)) continue;
      const opKey = charId || name || `ident:${h.identifier}`;
      const prev = byOpOfficial.get(opKey);
      if (!prev) byOpOfficial.set(opKey, { charId, name: name || charId, damage: h.damage });
      else prev.damage += h.damage;
    }
    for (const item of byOpOfficial.values()) {
      considerDamage(item.charId, item.name, item.damage, r.number);
    }

    const byOpUplink = new Map<string, { charId: string; name: string; damage: number }>();
    for (const h of r.bossUplinkRows ?? []) {
      if (selfSeat !== null && h.seat !== selfSeat) continue;
      const charId = (h.charId ?? '').trim();
      const name = normalizeOperatorName(h.operatorName) || (h.operatorName ?? '').trim();
      if (isNonOperatorEnvRow(charId, name)) continue;
      const opKey = `${charId || name}:${h.identifier}`;
      const prev = byOpUplink.get(opKey);
      if (!prev) byOpUplink.set(opKey, { charId, name: name || charId, damage: h.damage });
      else prev.damage += h.damage;
    }
    for (const item of byOpUplink.values()) {
      considerDamage(item.charId, item.name, item.damage, r.number);
    }
  }

  if (report.telemetry) {
    for (const op of report.telemetry.operators ?? []) {
      if (selfSeat !== null && op.seat !== null && op.seat !== selfSeat) continue;
      considerDamage(op.charId, op.name, op.totalDamage, report.telemetry.retainedRound ?? undefined);
    }
    for (const [rKey, snap] of Object.entries(report.telemetry.rounds ?? {})) {
      const rNo = Number(rKey);
      for (const op of snap?.operators ?? []) {
        if (selfSeat !== null && op.seat !== null && op.seat !== selfSeat) continue;
        considerDamage(op.charId, op.name, op.totalDamage, Number.isFinite(rNo) ? rNo : undefined);
      }
    }
  }

  // 2. Best stat panel (ATK / ASPD) from selfOperatorPeaks & lineups
  const panelByOp = new Map<string, CareerPeakPanelUnit>();
  const registerPanel = (charId: string, rawName: string, atk: number, aspd: number, round?: number) => {
    const cleanName = normalizeOperatorName(rawName) || rawName.trim() || charId;
    if (!cleanName && !charId) return;
    if (atk <= 0 && aspd <= 0) return;
    const key = charId.trim() || cleanName;
    const prev = panelByOp.get(key);
    const roundedAtk = Math.round(atk);
    const roundedAspd = Math.round(aspd);
    if (!prev) {
      panelByOp.set(key, {
        charId: charId.trim(),
        name: cleanName || charId,
        peakAtk: roundedAtk,
        peakAtkSpeed: roundedAspd,
        ...(round && round > 0 ? { round } : {}),
      });
    } else {
      if (roundedAtk > prev.peakAtk) {
        prev.peakAtk = roundedAtk;
        if (round && round > 0) prev.round = round;
      }
      if (roundedAspd > prev.peakAtkSpeed) prev.peakAtkSpeed = roundedAspd;
    }
  };

  for (const peak of report.selfOperatorPeaks ?? []) {
    registerPanel(peak.charId, peak.name, peak.peakAtk, peak.peakAtkSpeed, peak.peakRound);
  }
  if (selfSeat !== null && report.lineups?.[selfSeat]) {
    const lu = report.lineups[selfSeat];
    for (const u of [...(lu.deployed ?? []), ...(lu.bench ?? [])]) {
      registerPanel(
        u.charId,
        u.name,
        u.peakAtk ?? u.finalAtk ?? 0,
        u.peakAtkSpeed ?? u.finalAtkSpeed ?? 0,
        u.peakRound ?? lu.round ?? undefined,
      );
    }
  }

  const bestPanel = [...panelByOp.values()].sort(
    (a, b) => b.peakAtk - a.peakAtk || b.peakAtkSpeed - a.peakAtkSpeed || a.name.localeCompare(b.name, 'zh-CN'),
  )[0] ?? null;

  if (!bestDmg && !bestPanel) {
    return { peakUnit: null, peakPanelUnit: null };
  }

  if (bestDmg) {
    const dmgTarget = bestDmg as { charId: string; name: string; damage: number; round?: number };
    const matchedPanel = [...panelByOp.values()].find(
      p => (dmgTarget.charId && p.charId === dmgTarget.charId) || normalizeOperatorName(p.name) === normalizeOperatorName(dmgTarget.name),
    );
    const peakUnit: CareerPeakUnit = {
      charId: dmgTarget.charId,
      name: dmgTarget.name,
      maxSingleDamage: dmgTarget.damage,
      ...(matchedPanel?.peakAtk ? { peakAtk: matchedPanel.peakAtk } : {}),
      ...(matchedPanel?.peakAtkSpeed ? { peakAtkSpeed: matchedPanel.peakAtkSpeed } : {}),
      ...(dmgTarget.round ? { round: dmgTarget.round } : matchedPanel?.round ? { round: matchedPanel.round } : {}),
    };
    const isSameAsPanel =
      bestPanel
      && ((dmgTarget.charId && bestPanel.charId === dmgTarget.charId)
        || normalizeOperatorName(dmgTarget.name) === normalizeOperatorName(bestPanel.name));
    return {
      peakUnit,
      peakPanelUnit: bestPanel && !isSameAsPanel ? bestPanel : null,
    };
  }

  return {
    peakUnit: bestPanel
      ? {
          charId: bestPanel.charId,
          name: bestPanel.name,
          peakAtk: bestPanel.peakAtk,
          peakAtkSpeed: bestPanel.peakAtkSpeed,
          ...(bestPanel.round ? { round: bestPanel.round } : {}),
        }
      : null,
    peakPanelUnit: null,
  };
}

function countPairAssistInRound(
  row: BattleRound,
  killerSeat: ReportSeat,
  ownerSeat: ReportSeat,
): number {
  const fromPairs = (row.assistPairs ?? [])
    .filter(p => p.killer === killerSeat && p.owner === ownerSeat)
    .reduce((sum, p) => sum + p.count, 0);
  if (fromPairs > 0) return fromPairs;

  const ops = row.assistKillsByOperator ?? [];
  const exactOpSum = ops
    .filter(op => op.seat === killerSeat && Array.isArray(op.victimSeats) && op.victimSeats.length === 1 && op.victimSeats[0] === ownerSeat)
    .reduce((sum, op) => sum + op.kills, 0);
  if (exactOpSum > 0) return exactOpSum;

  const multiVictimOps = ops.filter(
    op => op.seat === killerSeat && Array.isArray(op.victimSeats) && op.victimSeats.length > 1 && op.victimSeats.includes(ownerSeat),
  );
  if (multiVictimOps.length > 0) {
    return multiVictimOps.reduce(
      (sum, op) => sum + Math.max(1, Math.floor(op.kills / op.victimSeats.length)),
      0,
    );
  }
  return 0;
}

function computeSelfAssists(
  report: BattleReport,
  selfSeat: ReportSeat | null,
): { assistKills: number; assistEliteKills: number } {
  if (selfSeat === null) return { assistKills: 0, assistEliteKills: 0 };
  let assistKills = 0;
  let assistEliteKills = 0;
  for (const row of report.rounds) {
    const byOthers = row.assists?.[selfSeat] ?? 0;
    const byPairs = (row.assistPairs ?? [])
      .filter(p => p.killer === selfSeat && p.owner !== selfSeat)
      .reduce((sum, p) => sum + p.count, 0);
    const byOps = (row.assistKillsByOperator ?? [])
      .filter(op => op.seat === selfSeat)
      .reduce((sum, op) => sum + op.kills, 0);
    assistKills += Math.max(byOthers, byPairs, byOps);

    const eliteByOps = (row.assistKillsByOperator ?? [])
      .filter(op => op.seat === selfSeat)
      .reduce((sum, op) => sum + op.eliteKills, 0);
    const eliteByEnemies = (row.assistEnemies ?? [])
      .filter(e => e.killer === selfSeat && e.owner !== selfSeat && ELITE_OR_BOSS_IDS.has(e.id))
      .reduce((sum, e) => sum + e.count, 0);
    assistEliteKills += Math.max(eliteByOps, eliteByEnemies);
  }
  return { assistKills, assistEliteKills };
}

export function extractCareerEntryFromRecord(
  entry: ReportRecord,
  endedAtOverride?: number,
): CareerLedgerEntry | null {
  const report = reportWithPlayerNames(entry);
  if (!isEligibleCareerReport(report, entry.key)) return null;

  const effectiveMode = inferModeId(report.mode, report.difficulty);
  const playType: CareerPlayType = isSoloMode(effectiveMode) ? 'solo' : 'ally';
  const difficulty = resolveOfficialDifficulty(effectiveMode, report.difficulty);
  const hasR15 = modeHasR15(effectiveMode);
  const defeatedBossRounds = Array.isArray(report.defeatedBossRounds) ? report.defeatedBossRounds : [];
  const clearedR14 = defeatedBossRounds.includes(14);
  const clearedR15 = hasR15 && defeatedBossRounds.includes(15);
  const clearedFinal = effectiveMode === 'mode_single_funny'
    ? defeatedBossRounds.includes(9)
    : hasR15
      ? clearedR15 || clearedR14
      : clearedR14;

  const roundNumbers = report.rounds.map(r => r.number).filter(n => Number.isFinite(n) && n >= 1);
  const maxCombatRound = report.rounds.filter(isCombatRound).reduce((m, r) => Math.max(m, r.number), 0);
  const maxDefeated = defeatedBossRounds.reduce((m, r) => Math.max(m, r), 0);
  const maxRound = Math.max(
    maxCombatRound,
    maxDefeated,
    roundNumbers.length ? Math.max(...roundNumbers) : 0,
    report.current ?? 0,
  );

  const selfSeat = resolveReportSelfSeat(report);
  const eliminated = report.eliminated ?? {};
  let selfLeaks = 0;
  let hasObservedLeak = false;
  for (const r of report.rounds) {
    if (selfSeat !== null && eliminated[selfSeat] !== undefined && r.number > eliminated[selfSeat]) {
      continue;
    }
    const leak = computeRoundSelfLeaks(r, report, selfSeat);
    if (leak !== null) {
      hasObservedLeak = true;
      selfLeaks += leak;
    }
  }
  const selfEliminated = selfSeat !== null && eliminated[selfSeat] !== undefined;
  const zeroLeak = hasObservedLeak && selfLeaks === 0 && !selfEliminated;

  const endedAt = endedAtOverride !== undefined && Number.isFinite(endedAtOverride) && endedAtOverride > 0
    ? Math.trunc(endedAtOverride)
    : Number.isFinite(entry.seenAt) && entry.seenAt > 0
      ? Math.trunc(entry.seenAt)
      : Date.now();

  const sourceReportId = recordStorageId(entry);
  const startedBucket = Math.floor(endedAt / 600_000);
  const matchKey = sourceReportId || `${report.match ?? 'local'}:${effectiveMode || 'unknown'}:${startedBucket}`;

  const activatedBonds = extractActivatedBonds(report, selfSeat);
  const bossDamageShare = selfSeat !== null ? computeSeatBossShare(report, selfSeat) : 0;
  const { peakUnit, peakPanelUnit } = extractPeakUnits(report, selfSeat);
  const { assistKills, assistEliteKills } = computeSelfAssists(report, selfSeat);

  const teammates: CareerTeammateStat[] = [];
  if (playType === 'ally') {
    for (const seatNo of REPORT_SEATS) {
      if (selfSeat !== null && seatNo === selfSeat) continue;
      const name = (report.names?.[seatNo] ?? '').trim();
      if (!name) continue;
      let helpedMeKills = 0;
      let iHelpedKills = 0;
      if (selfSeat !== null) {
        for (const r of report.rounds) {
          helpedMeKills += countPairAssistInRound(r, seatNo, selfSeat);
          iHelpedKills += countPairAssistInRound(r, selfSeat, seatNo);
        }
      }
      const soloWaitSec = roundTo1(Math.max(0, report.prepPace?.seats?.[seatNo]?.soloWaitSec ?? 0));
      teammates.push({
        name,
        seat: seatNo,
        won: clearedFinal,
        helpedMeKills,
        iHelpedKills,
        bossDamageShare: computeSeatBossShare(report, seatNo),
        soloWaitSec,
      });
    }
  }

  return {
    matchKey,
    endedAt,
    catalogVersion: resolveCareerSequence(report, endedAt),
    mode: effectiveMode,
    playType,
    difficulty,
    maxRound,
    hasR15,
    clearedR14,
    clearedR15,
    clearedFinal,
    zeroLeak,
    selfSeat,
    selfLeaks,
    activatedBonds,
    bossDamageShare,
    peakUnit,
    ...(peakPanelUnit ? { peakPanelUnit } : {}),
    assistKills,
    assistEliteKills,
    teammates,
    ...(sourceReportId ? { sourceReportId } : {}),
  };
}

export function extractCareerEntryFromMobileCapture(
  capture: unknown,
  nowMs?: number,
): CareerLedgerEntry | null {
  if (!capture || typeof capture !== 'object' || Array.isArray(capture)) return null;
  const c = capture as Record<string, unknown>;
  const rawMode = typeof (c.mode_id ?? c.mode ?? c.modeId) === 'string'
    ? String(c.mode_id ?? c.mode ?? c.modeId).trim()
    : '';
  const rawDiff = typeof (c.mode_name ?? c.difficulty) === 'string'
    ? String(c.mode_name ?? c.difficulty).trim()
    : '';
  const effectiveMode = inferModeId(rawMode, rawDiff);

  if (
    effectiveMode === 'mode_training_2'
    || effectiveMode === 'mode_solo_stage'
    || rawDiff === '入门协议'
    || rawDiff === '单人作战关卡'
  ) {
    return null;
  }

  const rounds = Array.isArray(c.rounds) ? c.rounds as Array<Record<string, unknown>> : [];
  const seats = Array.isArray(c.seats) ? c.seats as Array<Record<string, unknown>> : [];
  const bossObj = c.boss && typeof c.boss === 'object' ? (c.boss as Record<string, unknown>) : null;
  const curRound = Number(c.round) || 0;
  if (rounds.length === 0 && !(bossObj && Number(bossObj.teamDamage) > 0)) {
    return null;
  }

  const rawSelfSeat = Number(c.selfSeat);
  const marked = seats.filter(s => s?.isSelf === true);
  const reported = Number.isInteger(rawSelfSeat) && rawSelfSeat >= 1 && rawSelfSeat <= 4 ? rawSelfSeat : null;
  const markedSeat = Number(marked[0]?.seat);
  const markedValid = marked.length === 1 && Number.isInteger(markedSeat) && markedSeat >= 1 && markedSeat <= 4
    && (reported === null || reported === markedSeat);
  const selfSeat = marked.length === 0 ? reported : markedValid ? markedSeat : null;
  const selfSeatObj = selfSeat === null ? undefined : marked[0] ?? seats.find(s => Number(s?.seat) === selfSeat);

  const playType: CareerPlayType = effectiveMode
    ? (isSoloMode(effectiveMode) ? 'solo' : 'ally')
    : (seats.length === 1 ? 'solo' : 'ally');

  const difficulty = effectiveMode
    ? resolveOfficialDifficulty(effectiveMode, rawDiff)
    : (rawDiff || (playType === 'solo' ? '独立模拟' : '同盟模拟'));
  const hasR15 = effectiveMode ? modeHasR15(effectiveMode) : true;

  const defeatedRaw = Array.isArray(c.defeatedBossRounds ?? c.defeated_boss_rounds)
    ? (c.defeatedBossRounds ?? c.defeated_boss_rounds) as unknown[]
    : [];
  const defeatedSet = new Set<number>(
    defeatedRaw.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 15),
  );
  if (bossObj && Number(bossObj.maxHp) > 0 && Number(bossObj.hp) === 0 && curRound >= 9) {
    if (effectiveMode === 'mode_single_funny') defeatedSet.add(9);
    else if (curRound >= 15 && hasR15) defeatedSet.add(15);
    else if (curRound >= 14) defeatedSet.add(14);
  }

  const clearedR14 = defeatedSet.has(14);
  const clearedR15 = hasR15 && defeatedSet.has(15);
  const clearedFinal = effectiveMode === 'mode_single_funny'
    ? defeatedSet.has(9)
    : hasR15
      ? clearedR15 || clearedR14
      : clearedR14;

  const maxRound = Math.max(
    curRound,
    rounds.reduce((m, r) => Math.max(m, Number(r.round) || 0), 0),
    ...defeatedSet,
  );

  let selfLeaks = 0;
  let hasObservedLeak = false;
  if (rounds.length > 0 && selfSeat !== null) {
    for (const r of rounds) {
      const rSeats = Array.isArray(r.seats) ? r.seats as Array<Record<string, unknown>> : [];
      const cell = rSeats.find(item => Number(item.seat) === selfSeat);
      if (cell && cell.leakKnown !== false && typeof cell.leaked === 'number' && Number.isFinite(cell.leaked)) {
        hasObservedLeak = true;
        selfLeaks += Math.max(0, Math.trunc(cell.leaked));
      }
    }
  }
  if (!hasObservedLeak) {
    const leakObj = c.leak && typeof c.leak === 'object' ? (c.leak as Record<string, unknown>) : null;
    if (typeof selfSeatObj?.leaked === 'number' && (!rounds.length || selfSeatObj.leaked > 0)) {
      hasObservedLeak = true;
      selfLeaks = Math.max(0, Math.trunc(selfSeatObj.leaked));
    } else if (typeof leakObj?.selfLeaks === 'number') {
      hasObservedLeak = true;
      selfLeaks = Math.max(0, Math.trunc(leakObj.selfLeaks));
    }
  }
  const zeroLeak = hasObservedLeak && selfLeaks === 0 && selfSeatObj?.eliminated !== true;

  const activatedBonds = mobileBonds(c, selfSeat, selfSeatObj, maxRound);

  const bossPlayers = Array.isArray(bossObj?.players) ? (bossObj.players as Array<Record<string, unknown>>) : [];
  const getMobileBossShare = (seatNo: number | null): number => {
    if (seatNo === null) return 0;
    const row = bossPlayers.find(p => Number(p.seat) === seatNo || (seatNo === selfSeat && p.isSelf === true));
    if (!row) return 0;
    const raw = typeof row.bossHpPct === 'number' ? row.bossHpPct : Number(row.sharePct ?? 0);
    return clampPct(raw);
  };
  const bossDamageShare = getMobileBossShare(selfSeat);

  const leakObj = c.leak && typeof c.leak === 'object' ? (c.leak as Record<string, unknown>) : null;
  const assistKills = typeof selfSeatObj?.assisted === 'number'
    ? Math.max(0, Math.trunc(selfSeatObj.assisted))
    : typeof leakObj?.assistKills === 'number'
      ? Math.max(0, Math.trunc(leakObj.assistKills))
      : 0;

  const logs = Array.isArray(c.logs) ? (c.logs as Array<Record<string, unknown>>) : [];
  let assistEliteKills = 0;
  for (const log of logs) {
    if (log.kind !== 'assist') continue;
    if (selfSeat !== null && Number(log.actorSeat) !== selfSeat) continue;
    const eid = typeof log.enemyId === 'string' ? log.enemyId : '';
    if (eid && ELITE_OR_BOSS_IDS.has(eid)) {
      assistEliteKills += Math.max(1, Number(log.count) || 1);
    }
  }

  const prepPace = c.prep_pace && typeof c.prep_pace === 'object' ? (c.prep_pace as Record<string, unknown>) : null;
  const prepSeats = prepPace?.seats && typeof prepPace.seats === 'object'
    ? (prepPace.seats as Record<string, Record<string, unknown>>)
    : null;

  const teammates: CareerTeammateStat[] = [];
  if (playType === 'ally') {
    for (const s of seats) {
      const seatNo = Number(s.seat);
      if (!Number.isInteger(seatNo) || seatNo < 1 || seatNo > 4) continue;
      if (selfSeat !== null && seatNo === selfSeat) continue;
      const name = typeof s.name === 'string' ? s.name.trim() : '';
      if (!name) continue;
      let helpedMeKills = 0;
      let iHelpedKills = 0;
      for (const log of logs) {
        if (log.kind !== 'assist') continue;
        const cnt = Math.max(0, Number(log.count) || 0);
        if (selfSeat !== null && Number(log.actorSeat) === seatNo && Number(log.targetSeat) === selfSeat) {
          helpedMeKills += cnt;
        }
        if (selfSeat !== null && Number(log.actorSeat) === selfSeat && Number(log.targetSeat) === seatNo) {
          iHelpedKills += cnt;
        }
      }
      const paceSeat = prepSeats?.[String(seatNo)];
      const soloWaitSec = roundTo1(Math.max(0, Number(paceSeat?.solo_wait_sec ?? paceSeat?.soloWaitSec ?? 0) || 0));
      teammates.push({
        name,
        seat: seatNo,
        won: clearedFinal,
        helpedMeKills,
        iHelpedKills,
        bossDamageShare: getMobileBossShare(seatNo),
        soloWaitSec,
      });
    }
  }

  const updatedAt = Number(c.updatedAt);
  const endedAt = Number.isFinite(updatedAt) && updatedAt > 0
    ? Math.trunc(updatedAt)
    : (nowMs !== undefined && Number.isFinite(nowMs) && nowMs > 0 ? Math.trunc(nowMs) : Date.now());
  const anchorTime = nowMs !== undefined && Number.isFinite(nowMs) && nowMs > 0 ? Math.trunc(nowMs) : endedAt;
  const serialPart = Number.isFinite(Number(c.matchSerial)) && Number(c.matchSerial) > 0
    ? String(Math.trunc(Number(c.matchSerial)))
    : 'cap';
  const explicitKey = typeof c.matchKey === 'string' && c.matchKey.trim() ? c.matchKey.trim() : '';
  const matchKey = explicitKey || `mobile:${serialPart}:${effectiveMode || playType}:${Math.floor(anchorTime / 3_600_000)}`;

  const rawCatVer = typeof (c.catalogVersion ?? c.catalog_version) === 'string'
    ? String(c.catalogVersion ?? c.catalog_version).trim()
    : '';
  const catalogVersion: CareerSequence = rawCatVer === 'V3_1' || rawCatVer === 'seq0' ? 'seq0' : 'seq1';

  return {
    matchKey,
    endedAt,
    catalogVersion,
    mode: effectiveMode,
    playType,
    difficulty,
    maxRound,
    hasR15,
    clearedR14,
    clearedR15,
    clearedFinal,
    zeroLeak,
    selfSeat,
    selfLeaks,
    activatedBonds,
    bossDamageShare,
    peakUnit: null,
    assistKills,
    assistEliteKills,
    teammates,
  };
}

export function sanitizeCareerEntry(raw: unknown): CareerLedgerEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.matchKey !== 'string' || !r.matchKey.trim()) return null;
  const endedAt = typeof r.endedAt === 'number' && Number.isFinite(r.endedAt) ? Math.trunc(r.endedAt) : 0;
  if (endedAt <= 0) return null;

  const mode = typeof r.mode === 'string' ? r.mode.trim() : '';
  const effectiveMode = inferModeId(mode, typeof r.difficulty === 'string' ? r.difficulty : '');
  if (effectiveMode === 'mode_training_2' || effectiveMode === 'mode_solo_stage') return null;

  const catalogVersion: CareerSequence = r.catalogVersion === 'seq0' || r.catalogVersion === 'V3_1' ? 'seq0' : 'seq1';
  const playType: CareerPlayType = r.playType === 'solo' ? 'solo' : 'ally';
  const difficulty = typeof r.difficulty === 'string' && r.difficulty.trim()
    ? r.difficulty.trim()
    : resolveOfficialDifficulty(effectiveMode);
  const maxRound = typeof r.maxRound === 'number' && Number.isFinite(r.maxRound) ? Math.max(0, Math.trunc(r.maxRound)) : 0;
  const hasR15 = typeof r.hasR15 === 'boolean' ? r.hasR15 : modeHasR15(effectiveMode);
  const clearedR14 = Boolean(r.clearedR14);
  const clearedR15 = hasR15 && Boolean(r.clearedR15);
  const clearedFinal = typeof r.clearedFinal === 'boolean'
    ? r.clearedFinal
    : (effectiveMode === 'mode_single_funny' ? false : hasR15 ? clearedR15 || clearedR14 : clearedR14);
  const selfSeat = typeof r.selfSeat === 'number' && Number.isInteger(r.selfSeat) && r.selfSeat >= 1 && r.selfSeat <= 4
    ? r.selfSeat
    : null;
  const selfLeaks = typeof r.selfLeaks === 'number' && Number.isFinite(r.selfLeaks) ? Math.max(0, Math.trunc(r.selfLeaks)) : 0;
  const zeroLeak = Boolean(r.zeroLeak) && selfLeaks === 0;

  const activatedBonds: CareerActivatedBond[] = selfSeat !== null && Array.isArray(r.activatedBonds)
    ? r.activatedBonds.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const b = item as Record<string, unknown>;
        if (b.active === false || (b.seat != null && Number(b.seat) !== selfSeat)) return [];
        const name = typeof b.name === 'string' ? b.name.trim() : '';
        if (!name) return [];
        const peakStacks = typeof b.peakStacks === 'number' && Number.isFinite(b.peakStacks) ? Math.max(0, Math.trunc(b.peakStacks)) : 0;
        return [{ name, peakStacks, ...(b.isPrimary ? { isPrimary: true } : {}) }];
      })
    : [];

  const rawPeak = r.peakUnit && typeof r.peakUnit === 'object' ? (r.peakUnit as Record<string, unknown>) : null;
  const peakUnit: CareerPeakUnit | null = rawPeak && (typeof rawPeak.name === 'string' || typeof rawPeak.charId === 'string')
    ? {
        charId: typeof rawPeak.charId === 'string' ? rawPeak.charId.trim() : '',
        name: typeof rawPeak.name === 'string' ? rawPeak.name.trim() : String(rawPeak.charId ?? ''),
        ...(typeof rawPeak.maxSingleDamage === 'number' && Number.isFinite(rawPeak.maxSingleDamage)
          ? { maxSingleDamage: Math.max(0, Math.round(rawPeak.maxSingleDamage)) }
          : {}),
        ...(typeof rawPeak.peakAtk === 'number' && Number.isFinite(rawPeak.peakAtk)
          ? { peakAtk: Math.max(0, Math.round(rawPeak.peakAtk)) }
          : {}),
        ...(typeof rawPeak.peakAtkSpeed === 'number' && Number.isFinite(rawPeak.peakAtkSpeed)
          ? { peakAtkSpeed: Math.max(0, Math.round(rawPeak.peakAtkSpeed)) }
          : {}),
        ...(typeof rawPeak.round === 'number' && Number.isFinite(rawPeak.round) && rawPeak.round > 0
          ? { round: Math.trunc(rawPeak.round) }
          : {}),
      }
    : null;

  const rawPanel = r.peakPanelUnit && typeof r.peakPanelUnit === 'object'
    ? (r.peakPanelUnit as Record<string, unknown>)
    : null;
  const peakPanelUnit: CareerPeakPanelUnit | null | undefined = rawPanel && typeof rawPanel.name === 'string'
    ? {
        charId: typeof rawPanel.charId === 'string' ? rawPanel.charId.trim() : '',
        name: rawPanel.name.trim(),
        peakAtk: typeof rawPanel.peakAtk === 'number' && Number.isFinite(rawPanel.peakAtk) ? Math.max(0, Math.round(rawPanel.peakAtk)) : 0,
        peakAtkSpeed: typeof rawPanel.peakAtkSpeed === 'number' && Number.isFinite(rawPanel.peakAtkSpeed)
          ? Math.max(0, Math.round(rawPanel.peakAtkSpeed))
          : 0,
        ...(typeof rawPanel.round === 'number' && Number.isFinite(rawPanel.round) && rawPanel.round > 0
          ? { round: Math.trunc(rawPanel.round) }
          : {}),
      }
    : undefined;

  const teammates: CareerTeammateStat[] = Array.isArray(r.teammates)
    ? r.teammates.flatMap(item => {
        if (!item || typeof item !== 'object') return [];
        const t = item as Record<string, unknown>;
        const name = typeof t.name === 'string' ? t.name.trim() : '';
        const seat = typeof t.seat === 'number' && Number.isInteger(t.seat) ? t.seat : 0;
        if (!name || seat < 1 || seat > 4) return [];
        return [{
          name,
          seat,
          won: Boolean(t.won),
          helpedMeKills: typeof t.helpedMeKills === 'number' && Number.isFinite(t.helpedMeKills) ? Math.max(0, Math.trunc(t.helpedMeKills)) : 0,
          iHelpedKills: typeof t.iHelpedKills === 'number' && Number.isFinite(t.iHelpedKills) ? Math.max(0, Math.trunc(t.iHelpedKills)) : 0,
          bossDamageShare: clampPct(typeof t.bossDamageShare === 'number' ? t.bossDamageShare : 0),
          soloWaitSec: roundTo1(Math.max(0, typeof t.soloWaitSec === 'number' && Number.isFinite(t.soloWaitSec) ? t.soloWaitSec : 0)),
        }];
      })
    : [];

  const sourceReportId = typeof r.sourceReportId === 'string' && r.sourceReportId.trim()
    ? r.sourceReportId.trim()
    : undefined;

  return {
    matchKey: r.matchKey.trim(),
    endedAt,
    catalogVersion,
    mode: effectiveMode || mode,
    playType,
    difficulty,
    maxRound,
    hasR15,
    clearedR14,
    clearedR15,
    clearedFinal,
    zeroLeak,
    selfSeat,
    selfLeaks,
    activatedBonds,
    bossDamageShare: clampPct(typeof r.bossDamageShare === 'number' ? r.bossDamageShare : 0),
    peakUnit,
    ...(peakPanelUnit ? { peakPanelUnit } : {}),
    assistKills: typeof r.assistKills === 'number' && Number.isFinite(r.assistKills) ? Math.max(0, Math.trunc(r.assistKills)) : 0,
    assistEliteKills: typeof r.assistEliteKills === 'number' && Number.isFinite(r.assistEliteKills)
      ? Math.max(0, Math.trunc(r.assistEliteKills))
      : 0,
    teammates,
    ...(sourceReportId ? { sourceReportId } : {}),
  };
}

export function mergeCareerLedgerEntries(
  existing: CareerLedgerEntry[],
  incoming: CareerLedgerEntry[],
): CareerLedgerEntry[] {
  const byKey = new Map<string, CareerLedgerEntry>();
  for (const item of existing) {
    if (!item?.matchKey) continue;
    byKey.set(`${item.catalogVersion}:${item.matchKey}`, item);
  }
  for (const item of incoming) {
    if (!item?.matchKey) continue;
    const key = `${item.catalogVersion}:${item.matchKey}`;
    const prev = byKey.get(key);
    byKey.set(key, {
      ...item,
      ...(item.sourceReportId || prev?.sourceReportId
        ? { sourceReportId: item.sourceReportId ?? prev?.sourceReportId }
        : {}),
    });
  }
  return [...byKey.values()].sort(
    (a, b) => b.endedAt - a.endedAt || b.matchKey.localeCompare(a.matchKey),
  );
}

export function listAvailableDifficulties(
  entries: CareerLedgerEntry[],
  sequence: CareerSequence,
  playType: 'all' | CareerPlayType,
): string[] {
  const seqEntries = entries.filter(
    e => isEligibleCareerEntry(e, sequence) && (playType === 'all' || e.playType === playType),
  );
  const observed = new Set<string>(seqEntries.map(e => e.difficulty).filter(Boolean));
  const result = new Set<string>();
  if (playType === 'ally') {
    for (const d of ALLY_OFFICIAL_DIFFICULTIES) result.add(d);
    for (const d of observed) result.add(d);
  } else if (playType === 'solo') {
    result.add('极速模拟');
    for (const d of observed) result.add(d);
  } else {
    for (const d of observed) result.add(d);
  }
  const orderMap = new Map(CANONICAL_DIFFICULTY_ORDER.map((d, idx) => [d, idx]));
  return [...result].sort((a, b) => {
    const oa = orderMap.get(a) ?? 999;
    const ob = orderMap.get(b) ?? 999;
    if (oa !== ob) return oa - ob;
    return a.localeCompare(b, 'zh-CN');
  });
}

function formatCompactDamageText(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

export function isEligibleCareerEntry(
  entry: CareerLedgerEntry,
  sequence: CareerSequence = 'seq1',
): boolean {
  return (
    entry.catalogVersion === sequence
    && entry.mode !== 'mode_training_2'
    && entry.mode !== 'mode_solo_stage'
    && entry.difficulty !== '入门协议'
    && entry.difficulty !== '单人作战关卡'
  );
}

export function countCareerEntriesForSequence(
  entries: readonly CareerLedgerEntry[],
  sequence: CareerSequence = 'seq1',
): number {
  const keys = new Set<string>();
  for (const entry of entries) {
    if (entry.matchKey && isEligibleCareerEntry(entry, sequence)) keys.add(entry.matchKey);
  }
  return keys.size;
}

// 对局中仍持续落盘，只有历史查询排除当前局。结束或切局后沿用同一个存档键。
export function ongoingCareerKey(live?: ReportRecord) {
  const report = live?.report;
  const finished = report && (['end', 'result', 'idle', 'lobby'].includes(report.livePhase ?? '')
    || report.rounds.at(-1)?.phase === 'end');
  return live && !finished ? recordStorageId(live) : undefined;
}

export function careerHistoryEntries(entries: CareerLedgerEntry[], key?: string | null) {
  return key ? entries.filter(entry => entry.matchKey !== key) : entries;
}

export function careerCoreBonds(entry: CareerLedgerEntry): string[] {
  if (!REPORT_SEATS.includes(entry.selfSeat as ReportSeat)) return [];
  return [...new Set((entry.activatedBonds ?? []).map(b => b.name).filter(name => CORE_COVENANT_SET.has(name)))];
}

/** 先按序列与对局去重，再筛选整局。命中多个盟约也只贡献一场战绩。 */
export function queryCareerArchive(entries: CareerLedgerEntry[], filter: CareerFilter) {
  const latest = new Map<string, CareerLedgerEntry>();
  for (const entry of entries) {
    if (!entry.matchKey || !isEligibleCareerEntry(entry, filter.sequence)) continue;
    const previous = latest.get(entry.matchKey);
    if (previous && previous.endedAt > entry.endedAt) continue;
    // 兼容早期存有其他席位曲线的摘要。未知席位的对局仍能查到，不能归因到本人体系。
    latest.set(entry.matchKey, REPORT_SEATS.includes(entry.selfSeat as ReportSeat) && Array.isArray(entry.activatedBonds)
      ? entry : { ...entry, activatedBonds: [] });
  }
  const selected = filter.coreBonds ?? [];
  const counts = new Map<string, number>();
  const matches: CareerLedgerEntry[] = [];
  for (const entry of latest.values()) {
    if (filter.playType !== 'all' && entry.playType !== filter.playType) continue;
    if (filter.difficulty && filter.difficulty !== 'all' && entry.difficulty !== filter.difficulty) continue;
    if (filter.result === 'cleared' && !entry.clearedFinal) continue;
    if (filter.result === 'uncleared' && entry.clearedFinal) continue;
    const bonds = careerCoreBonds(entry);
    for (const name of bonds) counts.set(name, (counts.get(name) ?? 0) + 1);
    if (selected.length && !(filter.bondMatch === 'all'
      ? selected.every(name => bonds.includes(name))
      : selected.some(name => bonds.includes(name)))) continue;
    matches.push(entry);
  }
  matches.sort((a, b) => b.endedAt - a.endedAt || b.matchKey.localeCompare(a.matchKey));
  return { matches, counts, stats: summarizeCareerMatches(matches, filter) };
}

export function computeCareerStats(
  entries: CareerLedgerEntry[],
  filter: CareerFilter,
): CareerDashboardStats {
  return queryCareerArchive(entries, filter).stats;
}

function summarizeCareerMatches(filtered: CareerLedgerEntry[], filter: CareerFilter): CareerDashboardStats {
  const matchCount = filtered.length;
  const allyCount = filtered.filter(e => e.playType === 'ally').length;
  const soloCount = filtered.filter(e => e.playType === 'solo').length;
  const clearedEntries = filtered.filter(e => e.clearedFinal);
  const clearedCount = clearedEntries.length;
  const zeroLeakCount = filtered.filter(e => e.zeroLeak).length;
  const zeroLeakRate = matchCount > 0 ? roundTo1((zeroLeakCount / matchCount) * 100) : 0;

  const isQuickOnly =
    filter.difficulty === '极速模拟'
    || (matchCount > 0 && filtered.every(e => e.mode === 'mode_single_funny' || e.difficulty === '极速模拟'));

  const filterHidesR15 =
    Boolean(filter.difficulty && filter.difficulty !== 'all' && !difficultyHasR15(filter.difficulty));
  const hasAnyR15Entry = filtered.some(e => e.hasR15);
  const showR15 = !isQuickOnly && !filterHidesR15 && (matchCount === 0 ? true : hasAnyR15Entry);

  const r14Entries = filtered.filter(e => e.mode !== 'mode_single_funny' && e.difficulty !== '极速模拟');
  const r14EligibleCount = r14Entries.length;
  const r14ClearCount = r14Entries.filter(e => e.clearedR14).length;
  const r14Rate = r14EligibleCount > 0 ? roundTo1((r14ClearCount / r14EligibleCount) * 100) : 0;

  const r15Entries = filtered.filter(e => e.hasR15);
  const r15EligibleCount = r15Entries.length;
  const r15ClearCount = r15Entries.filter(e => e.clearedR15).length;
  const r15Rate = r15EligibleCount > 0 ? roundTo1((r15ClearCount / r15EligibleCount) * 100) : 0;
  const finalClearRate = matchCount > 0 ? roundTo1((clearedCount / matchCount) * 100) : 0;

  const bossParticipated = filtered.filter(
    e => e.bossDamageShare > 0 || e.maxRound >= 14 || (e.mode === 'mode_single_funny' && e.maxRound >= 9),
  );
  const avgBossShare = bossParticipated.length > 0
    ? roundTo1(bossParticipated.reduce((s, e) => s + e.bossDamageShare, 0) / bossParticipated.length)
    : 0;

  const avgClearRound = clearedEntries.length > 0
    ? roundTo1(clearedEntries.reduce((s, e) => s + e.maxRound, 0) / clearedEntries.length)
    : 0;
  const avgReachedRound = matchCount > 0
    ? roundTo1(filtered.reduce((s, e) => s + e.maxRound, 0) / matchCount)
    : 0;

  const totalAssistKills = filtered.reduce((s, e) => s + e.assistKills, 0);
  const totalAssistEliteKills = filtered.reduce((s, e) => s + e.assistEliteKills, 0);

  // 4 Record Wall Cards
  let bestDmgEntry: CareerLedgerEntry | null = null;
  let bestDmgVal = 0;
  for (const e of filtered) {
    const val = e.peakUnit?.maxSingleDamage ?? 0;
    if (val > bestDmgVal || (val > 0 && val === bestDmgVal && e.endedAt > (bestDmgEntry?.endedAt ?? 0))) {
      bestDmgVal = val;
      bestDmgEntry = e;
    }
  }

  let bestPanelEntry: CareerLedgerEntry | null = null;
  let bestPanelSource: { name: string; peakAtk: number; peakAtkSpeed: number; round?: number } | null = null;
  for (const e of filtered) {
    const candidates: Array<{ name: string; peakAtk: number; peakAtkSpeed: number; round?: number }> = [];
    if (e.peakPanelUnit && (e.peakPanelUnit.peakAtk > 0 || e.peakPanelUnit.peakAtkSpeed > 0)) {
      candidates.push(e.peakPanelUnit);
    }
    if (e.peakUnit && ((e.peakUnit.peakAtk ?? 0) > 0 || (e.peakUnit.peakAtkSpeed ?? 0) > 0)) {
      candidates.push({
        name: e.peakUnit.name,
        peakAtk: e.peakUnit.peakAtk ?? 0,
        peakAtkSpeed: e.peakUnit.peakAtkSpeed ?? 0,
        round: e.peakUnit.round,
      });
    }
    for (const cand of candidates) {
      if (
        !bestPanelSource
        || cand.peakAtk > bestPanelSource.peakAtk
        || (cand.peakAtk === bestPanelSource.peakAtk && cand.peakAtkSpeed > bestPanelSource.peakAtkSpeed)
      ) {
        bestPanelSource = cand;
        bestPanelEntry = e;
      }
    }
  }

  let bestBondEntry: CareerLedgerEntry | null = null;
  let bestBond: CareerActivatedBond | null = null;
  for (const e of filtered) {
    for (const b of e.activatedBonds) {
      if (b.peakStacks <= 0) continue;
      if (!bestBond || b.peakStacks > bestBond.peakStacks) {
        bestBond = b;
        bestBondEntry = e;
      }
    }
  }

  let bestAssistEntry: CareerLedgerEntry | null = null;
  for (const e of filtered) {
    if (e.assistKills <= 0) continue;
    if (
      !bestAssistEntry
      || e.assistKills > bestAssistEntry.assistKills
      || (e.assistKills === bestAssistEntry.assistKills && e.assistEliteKills > bestAssistEntry.assistEliteKills)
    ) {
      bestAssistEntry = e;
    }
  }

  const recordsWall: CareerRecordWallItem[] = [
    {
      id: 'maxSingleDamage',
      title: '最高单卡伤害',
      valueText: bestDmgEntry && bestDmgVal > 0 ? formatCompactDamageText(bestDmgVal) : '—',
      subjectText: bestDmgEntry?.peakUnit?.name || '暂无单卡输出纪录',
      subText: bestDmgEntry && bestDmgVal > 0
        ? `${bestDmgEntry.peakUnit?.round ? `R${bestDmgEntry.peakUnit.round} · ` : ''}${bestDmgEntry.difficulty}`
        : '进入首领或战斗统计对局后自动记录',
      hasData: Boolean(bestDmgEntry && bestDmgVal > 0),
      difficulty: bestDmgEntry?.difficulty ?? '',
      endedAt: bestDmgEntry?.endedAt ?? 0,
      matchKey: bestDmgEntry?.matchKey ?? '',
      ...(bestDmgEntry?.sourceReportId ? { sourceReportId: bestDmgEntry.sourceReportId } : {}),
    },
    {
      id: 'peakStats',
      title: '峰值面板（ATK / 攻速）',
      valueText: bestPanelSource
        ? `${bestPanelSource.peakAtk > 0 ? bestPanelSource.peakAtk.toLocaleString('zh-CN') : '—'} / ${bestPanelSource.peakAtkSpeed > 0 ? bestPanelSource.peakAtkSpeed : '—'}`
        : '—',
      subjectText: bestPanelSource?.name || '暂无面板成长纪录',
      subText: bestPanelEntry && bestPanelSource
        ? `${bestPanelSource.round ? `R${bestPanelSource.round} 巅峰 · ` : ''}${bestPanelEntry.difficulty}`
        : '道中培养干员达到高面板后自动归档',
      hasData: Boolean(bestPanelEntry && bestPanelSource),
      difficulty: bestPanelEntry?.difficulty ?? '',
      endedAt: bestPanelEntry?.endedAt ?? 0,
      matchKey: bestPanelEntry?.matchKey ?? '',
      ...(bestPanelEntry?.sourceReportId ? { sourceReportId: bestPanelEntry.sourceReportId } : {}),
    },
    {
      id: 'maxBondStacks',
      title: '最高盟约叠层',
      valueText: bestBond ? `${bestBond.peakStacks} 层` : '—',
      subjectText: bestBond?.name || '暂无叠层峰值纪录',
      subText: bestBondEntry && bestBond ? bestBondEntry.difficulty : '激活叠层类盟约后自动捕捉巅峰层数',
      hasData: Boolean(bestBondEntry && bestBond),
      difficulty: bestBondEntry?.difficulty ?? '',
      endedAt: bestBondEntry?.endedAt ?? 0,
      matchKey: bestBondEntry?.matchKey ?? '',
      ...(bestBondEntry?.sourceReportId ? { sourceReportId: bestBondEntry.sourceReportId } : {}),
    },
    {
      id: 'maxSingleMatchAssists',
      title: '单局最多联防救场',
      valueText: bestAssistEntry ? `${bestAssistEntry.assistKills} 杀` : '—',
      subjectText: bestAssistEntry
        ? (bestAssistEntry.assistEliteKills > 0 ? `含高危精英 ${bestAssistEntry.assistEliteKills} 只` : '全队联防协杀')
        : '暂无联防救场纪录',
      subText: bestAssistEntry ? bestAssistEntry.difficulty : '同盟模拟协防救场斩杀后自动记录',
      hasData: Boolean(bestAssistEntry),
      difficulty: bestAssistEntry?.difficulty ?? '',
      endedAt: bestAssistEntry?.endedAt ?? 0,
      matchKey: bestAssistEntry?.matchKey ?? '',
      ...(bestAssistEntry?.sourceReportId ? { sourceReportId: bestAssistEntry.sourceReportId } : {}),
    },
  ];

  // Squad Leaderboard (>= 3 matches)
  const isSoloEmptyGuide = filter.playType === 'solo';
  const squadRows: CareerSquadRow[] = [];
  let candidateCount = 0;

  if (!isSoloEmptyGuide) {
    const peerAcc = new Map<string, {
      matches: number;
      wins: number;
      helpedMeKills: number;
      iHelpedKills: number;
      bossShareSum: number;
      bossShareCount: number;
      soloWaitSec: number;
    }>();
    for (const e of filtered) {
      if (e.playType !== 'ally') continue;
      const seenInMatch = new Set<string>();
      for (const tm of e.teammates) {
        const cleanName = tm.name.trim();
        if (!cleanName || seenInMatch.has(cleanName)) continue;
        seenInMatch.add(cleanName);
        const cur = peerAcc.get(cleanName) ?? {
          matches: 0,
          wins: 0,
          helpedMeKills: 0,
          iHelpedKills: 0,
          bossShareSum: 0,
          bossShareCount: 0,
          soloWaitSec: 0,
        };
        cur.matches += 1;
        if (tm.won) cur.wins += 1;
        cur.helpedMeKills += tm.helpedMeKills;
        cur.iHelpedKills += tm.iHelpedKills;
        if (tm.bossDamageShare > 0 || e.maxRound >= 14) {
          cur.bossShareSum += tm.bossDamageShare;
          cur.bossShareCount += 1;
        }
        cur.soloWaitSec += tm.soloWaitSec;
        peerAcc.set(cleanName, cur);
      }
    }

    for (const [name, acc] of peerAcc.entries()) {
      if (acc.matches < 3) {
        candidateCount += 1;
        continue;
      }
      squadRows.push({
        name,
        matches: acc.matches,
        wins: acc.wins,
        winRate: roundTo1((acc.wins / acc.matches) * 100),
        helpedMeKills: acc.helpedMeKills,
        iHelpedKills: acc.iHelpedKills,
        avgBossDamageShare: acc.bossShareCount > 0 ? roundTo1(acc.bossShareSum / acc.bossShareCount) : 0,
        totalSoloWaitSec: roundTo1(acc.soloWaitSec),
      });
    }
    squadRows.sort(
      (a, b) =>
        b.matches - a.matches
        || b.winRate - a.winRate
        || b.helpedMeKills - a.helpedMeKills
        || a.name.localeCompare(b.name, 'zh-CN'),
    );
  }

  // Personal Archetype Win-Rate Table
  const archAcc = new Map<string, {
    matches: number;
    wins: number;
    bossShareSum: number;
    bossShareCount: number;
    maxStacks: number;
    leaksSum: number;
    roundsSum: number;
  }>();
  for (const e of filtered) {
    const primary = e.activatedBonds.find(b => b.isPrimary) ?? e.activatedBonds[0];
    const archetype = primary?.name || '未成体系';
    const cur = archAcc.get(archetype) ?? {
      matches: 0,
      wins: 0,
      bossShareSum: 0,
      bossShareCount: 0,
      maxStacks: 0,
      leaksSum: 0,
      roundsSum: 0,
    };
    cur.matches += 1;
    if (e.clearedFinal) cur.wins += 1;
    if (e.bossDamageShare > 0 || e.maxRound >= 14 || (e.mode === 'mode_single_funny' && e.maxRound >= 9)) {
      cur.bossShareSum += e.bossDamageShare;
      cur.bossShareCount += 1;
    }
    cur.maxStacks = Math.max(cur.maxStacks, primary?.peakStacks ?? 0);
    cur.leaksSum += e.selfLeaks;
    cur.roundsSum += e.maxRound;
    archAcc.set(archetype, cur);
  }

  const archetypes: CareerArchetypeRow[] = [...archAcc.entries()]
    .map(([archetype, acc]) => ({
      archetype,
      matches: acc.matches,
      wins: acc.wins,
      winRate: roundTo1((acc.wins / acc.matches) * 100),
      avgBossShare: acc.bossShareCount > 0 ? roundTo1(acc.bossShareSum / acc.bossShareCount) : 0,
      maxStacks: acc.maxStacks,
      avgLeaks: roundTo1(acc.leaksSum / acc.matches),
      avgRound: roundTo1(acc.roundsSum / acc.matches),
    }))
    .sort((a, b) => {
      if (a.archetype === '未成体系' && b.archetype !== '未成体系') return 1;
      if (b.archetype === '未成体系' && a.archetype !== '未成体系') return -1;
      return b.matches - a.matches
        || b.winRate - a.winRate
        || b.maxStacks - a.maxStacks
        || a.archetype.localeCompare(b.archetype, 'zh-CN');
    });

  return {
    sequence: filter.sequence,
    playType: filter.playType,
    difficulty: filter.difficulty,
    matchCount,
    allyCount,
    soloCount,
    clearedCount,
    zeroLeakCount,
    zeroLeakRate,
    isQuickOnly,
    showR15,
    r14EligibleCount,
    r14ClearCount,
    r14Rate,
    r15EligibleCount,
    r15ClearCount,
    r15Rate,
    finalClearRate,
    avgBossShare,
    avgClearRound,
    avgReachedRound,
    totalAssistKills,
    totalAssistEliteKills,
    recordsWall,
    squad: {
      isSoloEmptyGuide,
      candidateCount,
      rows: squadRows,
    },
    archetypes,
  };
}
