// 青逝痕 Tenkinoko 制作
import { BOSS_ENCOUNTERS } from '../data/bossEncounterData';
import reportEnemyNames from '../mobile/reportEnemyNames.json';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import strongholdChessCatalogJson from '../data/strongholdChessCatalog.json';
import {
  readCombatTelemetry,
  readDeckPool,
  readSeatLineups,
  type CombatTelemetrySnapshot,
  type DeckPoolSnapshot,
  type EquipUnit,
  type OperatorTelemetry,
  type PieceUnit,
  type SeatLineup,
  type ShopGood,
} from './combatTelemetry';
import { mapBannedBondsToCovenants, mapBondIdToCovenant, normalizeOperatorName } from './covenantBonds';
import { buildDeckPoolFallback } from './deckPoolFallback';

export const REPORT_SEATS = [1, 2, 3, 4] as const;
export type ReportSeat = (typeof REPORT_SEATS)[number];
export const REPORT_ROUNDS = Array.from({ length: 15 }, (_, i) => i + 1);
export type ReportRoundFilter = number | 'all';
export type PreviewRoundFilter = ReportRoundFilter | 'follow';

const modes: Readonly<Record<string, string>> = {
  mode_solo_stage: '单人作战关卡',
  mode_training_2: '入门协议',
  mode_single_funny: '极速模拟',
  mode_multi_funny: '标准模拟', mode_multi_normal: '险境模拟', mode_multi_hard: '绝境模拟', mode_multi_abyss: '终极模拟',
};
const bossIds = [
  'enemy_9013_acstmk', 'enemy_9017_achunt', 'enemy_9021_acduml', 'enemy_1521_dslily', 'enemy_2016_csphtm',
  'enemy_9032_aclionk', 'enemy_9033_acdeer', 'enemy_9013_acstmk_2', 'enemy_9017_achunt_2', 'enemy_9021_acduml_2',
  'enemy_9029_acfnc', 'enemy_9035_acspider', 'enemy_9037_aceel', 'enemy_9029_acfnc_2', 'enemy_9035_acspider_2',
  'enemy_9037_aceel_2', 'enemy_2124_dyjsfg',
];
export const bossToken = (id: string) => {
  const match = /^boss_([1-9]\d?)$/.exec(id);
  return match ? bossIds[Number(match[1]) - 1] ?? '' : id;
};
export const bossEncounter = (id: string, isHidden: boolean) => {
  const token = bossToken(id);
  return BOSS_ENCOUNTERS.find(encounter =>
    encounter.rounds[isHidden ? 15 : 14] && (isHidden ? `${encounter.id}_2` : encounter.id) === token)
    ?? (!isHidden ? BOSS_ENCOUNTERS.find(encounter => encounter.id === token) : undefined);
};
const spawnKey = (round: number, action: number | null, id: string, count: number | null) =>
  `${round}:${action}:${id}:${count}`;

type ObjectData = Record<string, unknown>;
const object = (value: unknown): ObjectData | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectData : null;
const array = (value: unknown) => Array.isArray(value) ? value as unknown[] : [];
const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 200) : '';
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const leakCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const round = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 15 ? value : null;
const seat = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4 ? value : null;
const action = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const numberTable = (value: unknown) => Object.fromEntries(REPORT_SEATS.flatMap(id => {
  const data = number(object(value)?.[id]);
  return data === null ? [] : [[id, data]];
}));
// 保留“明确确认”与“未提供依据”的区别；仅在桌面内存中随回合复制，不写入 JSON。
const confirmedBossBasis = Symbol('confirmedBossBasis');
const confirmedBossRound = { [confirmedBossBasis]: true };

interface Enemy {
  id: string;
  name: string;
  count: number | null;
  leaked: number | null;
  power: number | null;
}
export interface EnemyOutcome { id: string; name: string; count: number; unitPower: number | null }
interface AssistEnemy extends EnemyOutcome { killer: number; owner: number }
interface UncoveredEnemy extends EnemyOutcome { owner: number }
interface WaveRow {
  seat: number | null;
  action: number | null;
  planned: number | null;
  leaked: number | null;
  power: number | null;
  unpriced: number;
  enemies: Enemy[];
}
interface Spawn extends Pick<Enemy, 'id' | 'name' | 'count'> {
  round: number;
  action: number | null;
  kind: 'plan' | 'battle';
  boss?: true;
}

// 额外出怪保留在战报中，公共预告须在合并同 ID 数量之前排除它们。
export function isNormalSpawn(row: Spawn) {
  return row.action === null || row.action >= 0;
}

export function forecastSpawns(rows: readonly Spawn[]) {
  const normal = rows.filter(isNormalSpawn);
  const plans = normal.filter(row => row.kind === 'plan');
  return plans.length ? plans : normal;
}

// HUD、模拟器抽屉和精简版概览共用。先选来源，再按回合合并同种敌人，避免把额外批次算入预告。
export function groupForecastWaves(rows: readonly Spawn[]) {
  type Item = Pick<Spawn, 'id' | 'name' | 'boss' | 'count'>;
  const source = forecastSpawns(rows);
  const byRound = new Map<number, Map<string, Item>>();
  for (const sp of source) {
    const bucket = byRound.get(sp.round) ?? new Map<string, Item>();
    const key = `${sp.boss ? '1' : '0'}:${sp.id}:${sp.name}`;
    const prev = bucket.get(key);
    if (!prev) bucket.set(key, { id: sp.id, name: sp.name, count: sp.count, boss: sp.boss });
    else if (sp.count !== null) prev.count = (prev.count ?? 0) + sp.count;
    byRound.set(sp.round, bucket);
  }
  const waves = [...byRound.entries()].sort(([a], [b]) => a - b).map(([round, bucket]) => ({
    round,
    enemies: [...bucket.values()].sort((a, b) => Number(Boolean(b.boss)) - Number(Boolean(a.boss)) || (b.count ?? 0) - (a.count ?? 0)),
  }));
  return { source, waves };
}

export interface BossHit {
  seat: number;
  identifier: number;
  source: number | null;
  damage: number;
  charId?: string;
  operatorName?: string;
}
export interface BossGroupSeatInfo {
  group: number;
  players: number;
  seats: number[];
  coverage: number | null;
}
export interface SelfOperatorKill {
  charId: string;
  operatorName: string;
  kills: number;
}
export interface AssistOperatorKill {
  seat: number;
  name: string;
  charId: string;
  isGolden: boolean;
  kills: number;
  eliteKills: number;
  victimSeats: number[];
}
export interface SelfOperatorPeak {
  charId: string;
  name: string;
  peakAtk: number;
  peakAtkSpeed: number;
  peakRound: number;
  series: Array<[number, number, number]>;
}
export interface CompactRoundDeployedUnit {
  name: string;
  charId: string;
  tier: number;
  isGolden: boolean;
  position?: number;
  posMeta?: [number, number];
  equipNames: string[];
}
export interface CompactRoundActiveBond {
  bondId: string;
  name: string;
  count: number;
  stacks: number;
  active: boolean;
}
export interface CompactRoundSeatLineup {
  shopLevel: number;
  deployed: CompactRoundDeployedUnit[];
  bench: string[];
  activeBonds: CompactRoundActiveBond[];
}
export interface DecodedBoardCoord {
  x: number;
  y: number;
  dir: 'up' | 'right' | 'down' | 'left';
  isDevice: boolean;
  rawEncoded: boolean;
}

export function mapStageIdToBattlefieldId(stageId?: string | null): string {
  if (!stageId) return '';
  const clean = stageId.trim();
  if (!clean) return '';
  if (/^bf-\d{2}$/i.test(clean)) return clean.toLowerCase();
  const match = /act3autochess_m(\d+)/i.exec(clean);
  return match ? `bf-${match[1].padStart(2, '0')}` : '';
}

export function decodePiecePosition(
  position: number | null | undefined,
  posMeta?: [number, number],
  unitMeta?: { charId?: string; chessId?: string; itemType?: string },
): DecodedBoardCoord | null {
  if (typeof position !== 'number' || !Number.isFinite(position) || position < 0) return null;
  const pos = Math.trunc(position);
  const dirCode = posMeta?.[0];
  const dir: DecodedBoardCoord['dir'] =
    dirCode === 0 ? 'up' : dirCode === 1 ? 'right' : dirCode === 2 ? 'down' : dirCode === 3 ? 'left' : 'right';
  const isRealOperator = Boolean(
    unitMeta?.charId?.startsWith('char_')
    || unitMeta?.chessId?.startsWith('chess_char_'),
  );
  const isExplicitDevice = Boolean(
    unitMeta?.itemType === 'EQUIP'
    || unitMeta?.charId?.startsWith('trap_')
    || unitMeta?.chessId?.startsWith('chess_equip_')
    || unitMeta?.chessId?.startsWith('chess_item_'),
  );
  // Note: summoners/tacticians (e.g. char_427_vigil / char_4179_monstr) carry posMeta[1] === 3 in SetPiecePosDown;
  // never treat a real char_*/chess_char_* operator as a non-operator device!
  const isDevice = isExplicitDevice || (!isRealOperator && posMeta?.[1] === 3);
  if (pos >= 65536) {
    const rawRow = pos >>> 16;
    const rawCol = pos & 0xffff;
    return { x: rawCol - 2, y: 5 - rawRow, dir, isDevice, rawEncoded: true };
  }
  return { x: pos % 10, y: Math.floor(pos / 10), dir, isDevice, rawEncoded: false };
}
export interface BattleRound {
  number: number;
  phase: string;
  leaks: Record<number, number>;
  leaksStatus: string;
  leakMinimums: Record<number, number>;
  uncoveredLeaks: Record<number, number>;
  uncoveredStatus: string;
  unassignedSelfLeaks: number | null;
  selfLeaks: number | null;
  selfLeakEnemies: EnemyOutcome[] | null;
  skippedCosts: Record<number, number>;
  assists: Record<number, number>;
  assistsStatus: string;
  assistsPartial: boolean;
  assistPairs: { killer: number; owner: number; count: number }[];
  assistEnemies: AssistEnemy[];
  uncoveredEnemies: UncoveredEnemy[];
  unattributedAssists: number;
  hpCosts: Record<number, number>;
  allPlayersLeaked: boolean;
  bossDamage: Record<number, number>;
  bossPercent: Record<number, number>;
  bossUplink: Record<number, number>;
  bossUplinkRows: BossHit[];
  bossOfficial: BossHit[];
  bossStatus: string;
  bossRoundInferred: boolean;
  bossEnded: boolean;
  bossHp: number | null;
  bossLiveHp: number | null;
  bossDealtHp: number | null;
  bossCountdownSec: number | null;
  bossClearedEnemies: number | null;
  bossGroupSeats: BossGroupSeatInfo[];
  selfKillsByOperator?: SelfOperatorKill[];
  assistKillsByOperator?: AssistOperatorKill[];
  bossPlanId: string;
  bossGroups: boolean;
  waveConfirmed: number[];
  rows: WaveRow[];
}
export interface PrepPaceSeatStat {
  soloWaitSec: number;
  lastReadyCount: number;
  timeoutCount: number;
  cancelCount: number;
  avgReadySec: number;
  validRounds: number;
}

export interface BattlePrepPace {
  totalSoloWaitSec: number;
  validRounds: number;
  seats: Partial<Record<ReportSeat, PrepPaceSeatStat>>;
}

export interface BattlePrepSkillStatus {
  isActive: boolean;
  cost: number;
  usedCount: number;
  limitedCount: number;
  availableRound: number;
  unlockCur: number;
  unlockTar: number;
}

export interface BattlePrepReminders {
  seat: ReportSeat;
  round: number;
  coin: number;
  freeRefreshCnt: number;
  skillId: string;
  skillStatus: BattlePrepSkillStatus | null;
}

export interface BondStackRoundPoint {
  round: number;
  base: number;
  temp: number;
  total: number;
  delta: number;
}

export interface BondStackGenerator {
  charId: string;
  name: string;
  isEquip: boolean;
  permAdded: number;
  tempAdded: number;
  totalAdded: number;
  sharePct: number;
}

export interface BondStackCurve {
  bondId: string;
  name: string;
  seat: ReportSeat;
  currentBase: number;
  currentTemp: number;
  currentTotal: number;
  peakDelta: number;
  peakDeltaRound: number;
  series: BondStackRoundPoint[];
  generators: BondStackGenerator[];
}

export interface BroadcastMilestone {
  code: number;
  seat: number;
  round: number;
  args: string[];
}

export interface PrepTraceFrame {
  s: number;
  r: number;
  t: number;
  lv: number;
  c: number;
  fr: number;
  rq: number;
  gt: number;
  sr: number;
  sk?: [number, number, number, number, number];
  sh: Array<[number, number, number, number]>;
  p: Array<[number, number, number, number, number, number[]]>;
  eq: Array<[number, number]>;
  bd?: Array<[number, number, number]>;
}

export interface BattleReport {
  match: number | null;
  continuity?: string;
  current: number | null;
  livePhase?: string;
  liveState?: number | null;
  self: number | null;
  selfBySettlement: boolean;
  selfManual: boolean;
  mode: string;
  stageId?: string;
  difficulty: string;
  catalogVersion?: string;
  boss: string;
  hiddenBoss: string;
  bossRounds: number[];
  bannedBonds?: string[];
  bannedCovenants: string[];
  bannedOperators: string[];
  bannedCharIds: string[];
  defeatedBossRounds: number[];
  names: Record<number, string>;
  hp: Record<number, number>;
  eliminated: Record<number, number>;
  streaks?: Record<number, number>;
  shopLevels?: Record<number, number>;
  playerGameStates?: Partial<Record<ReportSeat, number>>;
  playerConnStates?: Partial<Record<ReportSeat, number>>;
  prepForceEndTs?: number | null;
  prepPace?: BattlePrepPace | null;
  prepReminders?: BattlePrepReminders | null;
  prepTrace?: PrepTraceFrame[];
  prepTraceTruncated?: boolean;
  autopilot?: boolean;
  broadcastMilestones?: BroadcastMilestone[];
  bondStackCurves: BondStackCurve[];
  seatBondStacks?: Partial<Record<ReportSeat, BondStackCurve[]>>;
  rounds: BattleRound[];
  preview: Spawn[];
  lineups: Record<number, SeatLineup>;
  roundLineups?: Record<number, Record<number, CompactRoundSeatLineup>>;
  selfOperatorPeaks?: SelfOperatorPeak[];
  deckPool: DeckPoolSnapshot | null;
  telemetry: CombatTelemetrySnapshot | null;
}

function readEnemy(value: unknown): Enemy | null {
  const row = object(value);
  if (!row) return null;
  const id = text(row.id);
  return { id, name: text(row.name) || id || '未识别敌人', count: number(row.planned),
    leaked: number(row.leaked), power: number(row.unit_power) };
}

function readEnemyOutcome(value: unknown): EnemyOutcome | null {
  const row = object(value);
  const id = text(row?.id);
  const count = leakCount(row?.count);
  return id && count ? { id, name: text(row?.name) || id, count, unitPower: number(row?.unit_power) } : null;
}

export function groupEnemyOutcomes(enemies: EnemyOutcome[]): EnemyOutcome[] {
  const byId = new Map<string, EnemyOutcome>();
  for (const enemy of enemies) {
    const current = byId.get(enemy.id);
    if (!current) byId.set(enemy.id, { ...enemy });
    else {
      current.count += enemy.count;
      if (current.unitPower !== enemy.unitPower) current.unitPower = null;
    }
  }
  return [...byId.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

function bossHits(value: unknown, official: boolean): BossHit[] {
  return array(value).flatMap(value => {
    const row = object(value);
    const player = seat(row?.player);
    const rawIdentifier = row?.[official ? 'identifier' : 'attacker'];
    const identifier = official
      ? number(rawIdentifier)
      : (typeof rawIdentifier === 'number' && Number.isFinite(rawIdentifier) && rawIdentifier >= -1 ? rawIdentifier : null);
    const damage = number(row?.damage);
    if (player === null || identifier === null || damage === null) return [];
    const isEnv = !official && identifier === -1;
    const charId = text(row?.char_id) || (isEnv ? '__env__' : '');
    const operatorName = text(row?.operator_name) || (isEnv ? '灼燃/策略效果' : '');
    return [{
      seat: player,
      identifier,
      source: official ? null : number(row?.source),
      damage,
      ...(charId ? { charId } : {}),
      ...(operatorName ? { operatorName } : {}),
    }];
  });
}

function readSeatIntMap(value: unknown): Partial<Record<ReportSeat, number>> | undefined {
  const src = object(value);
  if (!src) return undefined;
  const out: Partial<Record<ReportSeat, number>> = {};
  let hasAny = false;
  for (const s of REPORT_SEATS) {
    const raw = src[s] ?? src[String(s)];
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
      out[s] = raw;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

function readPrepPace(value: unknown): BattlePrepPace | null {
  const raw = object(value);
  if (!raw) return null;
  const rawSeats = object(raw.seats);
  const seats: Partial<Record<ReportSeat, PrepPaceSeatStat>> = {};
  let maxSeatRounds = 0;
  let sumSoloWait = 0;
  if (rawSeats) {
    for (const s of REPORT_SEATS) {
      const entry = object(rawSeats[s] ?? rawSeats[String(s)]);
      if (!entry) continue;
      const soloWaitSec = number(entry.solo_wait_sec ?? entry.soloWaitSec) ?? 0;
      const lastReadyCount = Math.trunc(number(entry.last_ready_count ?? entry.lastReadyCount) ?? 0);
      const timeoutCount = Math.trunc(number(entry.timeout_count ?? entry.timeoutCount) ?? 0);
      const cancelCount = Math.trunc(number(entry.cancel_count ?? entry.cancelCount) ?? 0);
      const avgReadySec = number(entry.avg_ready_sec ?? entry.avgReadySec) ?? 0;
      const validRounds = Math.trunc(number(entry.valid_rounds ?? entry.validRounds) ?? 0);
      seats[s] = {
        soloWaitSec,
        lastReadyCount,
        timeoutCount,
        cancelCount,
        avgReadySec,
        validRounds,
      };
      if (validRounds > maxSeatRounds) maxSeatRounds = validRounds;
      sumSoloWait += soloWaitSec;
    }
  }
  const explicitValidRounds = number(raw.valid_rounds ?? raw.validRounds);
  const validRounds = explicitValidRounds !== null ? Math.trunc(explicitValidRounds) : maxSeatRounds;
  const explicitTotalSolo = number(raw.total_solo_wait_sec ?? raw.totalSoloWaitSec);
  const totalSoloWaitSec = explicitTotalSolo !== null ? explicitTotalSolo : Math.round(sumSoloWait * 10) / 10;
  if (validRounds <= 0 && Object.keys(seats).length === 0 && totalSoloWaitSec <= 0) return null;
  return { totalSoloWaitSec, validRounds, seats };
}

function readPrepReminders(value: unknown, fallbackSeat: number | null, fallbackRound: number | null): BattlePrepReminders | null {
  const raw = object(value);
  if (!raw) return null;
  const parsedSeat = seat(raw.seat) ?? (fallbackSeat !== null ? seat(fallbackSeat) : null) ?? 1;
  const rawRound = number(raw.round);
  const parsedRound = rawRound !== null ? Math.trunc(rawRound) : (fallbackRound ?? 0);
  const coin = Math.trunc(number(raw.coin) ?? 0);
  const freeRefreshCnt = Math.trunc(number(raw.free_refresh_cnt ?? raw.freeRefreshCnt) ?? 0);
  const skillId = text(raw.skill_id ?? raw.skillId);
  const rawStatus = object(raw.skill_status ?? raw.skillStatus);
  const skillStatus: BattlePrepSkillStatus | null = rawStatus
    ? {
        isActive: rawStatus.is_active === true || rawStatus.isActive === true,
        cost: Math.trunc(number(rawStatus.cost) ?? 0),
        usedCount: Math.trunc(number(rawStatus.used_count ?? rawStatus.usedCount) ?? 0),
        limitedCount: Math.trunc(number(rawStatus.limited_count ?? rawStatus.limitedCount) ?? 0),
        availableRound: Math.trunc(number(rawStatus.available_round ?? rawStatus.availableRound) ?? 0),
        unlockCur: Math.trunc(number(rawStatus.unlock_cur ?? rawStatus.unlockCur ?? rawStatus.unlock_cur_value ?? rawStatus.unlockCurValue) ?? 0),
        unlockTar: Math.trunc(number(rawStatus.unlock_tar ?? rawStatus.unlockTar ?? rawStatus.unlock_tar_value ?? rawStatus.unlockTarValue) ?? 0),
      }
    : null;
  return {
    seat: parsedSeat as ReportSeat,
    round: parsedRound,
    coin,
    freeRefreshCnt,
    skillId,
    skillStatus,
  };
}

function readBondStackCurve(value: unknown, fallbackSeat: ReportSeat): BondStackCurve | null {
  const raw = object(value);
  if (!raw) return null;
  const bondId = text(raw.bond_id ?? raw.bondId).trim();
  const mappedName = bondId ? mapBondIdToCovenant(bondId) : '';
  const name = text(raw.name).trim() || mappedName || bondId;
  if (!bondId && !name) return null;
  const parsedSeat = (seat(raw.seat) ?? fallbackSeat) as ReportSeat;

  const seriesByRound = new Map<number, BondStackRoundPoint>();
  for (const item of array(raw.series)) {
    const pt = object(item);
    if (!pt) continue;
    const rNo = round(pt.round);
    if (rNo === null) continue;
    const base = Math.trunc(number(pt.base) ?? 0);
    const temp = Math.trunc(number(pt.temp) ?? 0);
    const rawTotal = number(pt.total);
    const total = rawTotal !== null ? Math.max(base, Math.trunc(rawTotal)) : base + temp;
    const rawDelta = pt.delta;
    const delta = typeof rawDelta === 'number' && Number.isFinite(rawDelta) ? Math.trunc(rawDelta) : 0;
    seriesByRound.set(rNo, { round: rNo, base, temp, total, delta });
  }
  const series = [...seriesByRound.values()].sort((a, b) => a.round - b.round);

  const generators: BondStackGenerator[] = array(raw.generators).flatMap(item => {
    const g = object(item);
    if (!g) return [];
    const charId = text(g.char_id ?? g.charId).trim();
    const isEquip = g.is_equip === true || g.isEquip === true;
    const gName = text(g.name).trim() || (charId ? resolveOperatorNameFromCatalog(charId) : '') || charId;
    if (!charId && !gName) return [];
    const permAdded = Math.trunc(number(g.perm_added ?? g.permAdded) ?? 0);
    const tempAdded = Math.trunc(number(g.temp_added ?? g.tempAdded) ?? 0);
    const totalAdded = Math.trunc(number(g.total_added ?? g.totalAdded) ?? (permAdded + tempAdded));
    const sharePct = number(g.share_pct ?? g.sharePct) ?? 0;
    return [{
      charId,
      name: gName || charId,
      isEquip,
      permAdded,
      tempAdded,
      totalAdded,
      sharePct,
    }];
  });

  const lastPt = series.at(-1);
  const currentBase = Math.trunc(number(raw.current_base ?? raw.currentBase) ?? lastPt?.base ?? 0);
  const currentTemp = Math.trunc(number(raw.current_temp ?? raw.currentTemp) ?? lastPt?.temp ?? 0);
  const rawCurTotal = number(raw.current_total ?? raw.currentTotal);
  const currentTotal = rawCurTotal !== null
    ? Math.max(currentBase, Math.trunc(rawCurTotal))
    : (lastPt?.total ?? (currentBase + currentTemp));
  const computedPeakPt = series.reduce<BondStackRoundPoint | null>(
    (best, pt) => (pt.delta > (best?.delta ?? 0) ? pt : best),
    null,
  );
  const peakDelta = Math.trunc(number(raw.peak_delta ?? raw.peakDelta) ?? computedPeakPt?.delta ?? 0);
  const peakDeltaRound = Math.trunc(
    number(raw.peak_delta_round ?? raw.peakDeltaRound) ?? (peakDelta > 0 ? (computedPeakPt?.round ?? 0) : 0),
  );

  return {
    bondId: bondId || name,
    name: name || bondId,
    seat: parsedSeat,
    currentBase,
    currentTemp,
    currentTotal,
    peakDelta,
    peakDeltaRound,
    series,
    generators,
  };
}

function readBondStackCurves(value: unknown, fallbackSeat: ReportSeat): BondStackCurve[] {
  return array(value)
    .flatMap(item => {
      const curve = readBondStackCurve(item, fallbackSeat);
      return curve ? [curve] : [];
    })
    .sort((a, b) => b.currentTotal - a.currentTotal || a.bondId.localeCompare(b.bondId));
}

function readSeatBondStacks(value: unknown): Partial<Record<ReportSeat, BondStackCurve[]>> | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const out: Partial<Record<ReportSeat, BondStackCurve[]>> = {};
  let hasAny = false;
  for (const s of REPORT_SEATS) {
    const rawList = raw[s] ?? raw[String(s)];
    if (!Array.isArray(rawList)) continue;
    const curves = readBondStackCurves(rawList, s);
    if (curves.length > 0) {
      out[s] = curves;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

const finiteInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) ? value : null;

function readBroadcastMilestones(value: unknown): BroadcastMilestone[] {
  const out: BroadcastMilestone[] = [];
  for (const item of array(value)) {
    if (out.length >= 24) break;
    const row = object(item);
    if (!row) continue;
    const code = finiteInt(row.code);
    const seatNo = finiteInt(row.seat);
    const roundNo = finiteInt(row.round);
    if (code === null || seatNo === null || roundNo === null) continue;
    const args = array(row.args)
      .filter((arg): arg is string => typeof arg === 'string')
      .map(arg => arg.slice(0, 200));
    out.push({ code, seat: seatNo, round: roundNo, args });
  }
  return out;
}

export const MAX_PREP_TRACE_FRAMES = 800;

export function readPrepTraceFrames(value: unknown, maxFrames = MAX_PREP_TRACE_FRAMES): PrepTraceFrame[] {
  const out: PrepTraceFrame[] = [];
  const cap = Math.max(1, Math.min(MAX_PREP_TRACE_FRAMES, Math.trunc(maxFrames)));
  for (const item of array(value)) {
    if (out.length >= cap) break;
    const row = object(item);
    if (!row) continue;
    const s = finiteInt(row.s);
    const r = finiteInt(row.r);
    const t = finiteInt(row.t);
    const lv = finiteInt(row.lv);
    const c = finiteInt(row.c);
    const fr = finiteInt(row.fr);
    const rq = finiteInt(row.rq);
    const gt = finiteInt(row.gt);
    const sr = finiteInt(row.sr);
    if (
      s === null || s < 1 || s > MAX_PREP_TRACE_FRAMES
      || r === null || r < 1 || r > 15
      || t === null || t < 0
      || lv === null || lv < 0 || lv > 6
      || c === null || c < -1
      || fr === null || fr < 0
      || rq === null || rq < 0
      || gt === null || gt < 0
      || sr === null || sr < 0
    ) {
      continue;
    }
    let sk: [number, number, number, number, number] | undefined;
    if (Array.isArray(row.sk) && row.sk.length === 5) {
      const a0 = finiteInt(row.sk[0]);
      const a1 = finiteInt(row.sk[1]);
      const a2 = finiteInt(row.sk[2]);
      const a3 = finiteInt(row.sk[3]);
      const a4 = finiteInt(row.sk[4]);
      if (a0 !== null && a1 !== null && a2 !== null && a3 !== null && a4 !== null) {
        sk = [a0 ? 1 : 0, a1, a2, a3, a4];
      }
    }
    const sh: Array<[number, number, number, number]> = [];
    for (const entry of array(row.sh)) {
      if (!Array.isArray(entry) || entry.length < 4) continue;
      const e0 = finiteInt(entry[0]);
      const e1 = finiteInt(entry[1]);
      const e2 = finiteInt(entry[2]);
      const e3 = finiteInt(entry[3]);
      if (e0 !== null && e1 !== null && e2 !== null && e3 !== null) {
        sh.push([e0, e1, e2, e3 ? 1 : 0]);
      }
    }
    const p: Array<[number, number, number, number, number, number[]]> = [];
    for (const entry of array(row.p)) {
      if (!Array.isArray(entry) || entry.length < 6) continue;
      const p0 = finiteInt(entry[0]);
      const p1 = finiteInt(entry[1]);
      const p2 = finiteInt(entry[2]);
      const p3 = finiteInt(entry[3]);
      const p4 = finiteInt(entry[4]);
      if (p0 === null || p1 === null || p2 === null || p3 === null || p4 === null || !Array.isArray(entry[5])) continue;
      const eqIds: number[] = [];
      for (const rawEq of entry[5]) {
        const eqId = finiteInt(rawEq);
        if (eqId !== null) eqIds.push(eqId);
      }
      p.push([p0, p1, p2, p3, p4, eqIds]);
    }
    const eq: Array<[number, number]> = [];
    for (const entry of array(row.eq)) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const q0 = finiteInt(entry[0]);
      const q1 = finiteInt(entry[1]);
      if (q0 !== null && q1 !== null) eq.push([q0, q1]);
    }
    const bd: Array<[number, number, number]> = [];
    for (const entry of array(row.bd)) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const b0 = finiteInt(entry[0]);
      const b1 = finiteInt(entry[1]);
      const b2 = finiteInt(entry[2]);
      if (b0 !== null && b1 !== null && b2 !== null) bd.push([b0, b1, b2]);
    }
    const frame: PrepTraceFrame = { s, r, t, lv, c, fr, rq, gt, sr, sh, p, eq };
    if (sk) frame.sk = sk;
    if (bd.length > 0) frame.bd = bd;
    out.push(frame);
  }
  return out;
}

export interface ReadBattleReportOptions {
  assumeCurrentSeason?: boolean;
  seenAt?: number;
}

export function readBattleReport(input: unknown, options?: ReadBattleReportOptions): BattleReport {
  const root = object(input);
  const players = object(root?.players);
  const rounds = object(root?.rounds);
  if (!root || !players || !rounds) throw new Error('战报快照缺少玩家或回合数据。');
  const capture = object(root.capture);
  const self = seat(capture?.self) ?? seat(root.self_seat);
  const eliminated = numberTable(root.eliminated);
  const config = object(root.battle_config);
  const mode = text(config?.mode_id);
  const preview: Spawn[] = array(root.spawn_plan).flatMap(value => {
    const row = object(value);
    const index = round(row?.round);
    const id = text(row?.enemy_id);
    if (index === null || !id) return [];
    return [{ id, name: text(row?.name) || id, round: index, action: action(row?.action), count: number(row?.count), kind: 'plan' }];
  });
  const knownBatches = new Set(preview.map(item => spawnKey(item.round, item.action, item.id, item.count)));
  const enemyNames = new Map(preview.filter(item => item.name !== item.id).map(item => [item.id, item.name]));
  const result: BattleRound[] = [];
  for (const index of REPORT_ROUNDS) {
    const row = object(rounds[index]);
    if (!row) continue;
    const waveReport = object(row.wave_power);
    const bossGroups = waveReport?.boss_groups === true;
    const lines = array(waveReport?.rows).flatMap(value => {
      const wave = object(value);
      if (!wave) return [];
      return [{ seat: bossGroups ? number(wave.player) : seat(wave.player), action: action(wave.action),
        planned: number(wave.planned), leaked: number(wave.leaked), power: number(wave.power),
        unpriced: number(wave.unpriced) ?? 0, enemies: array(wave.enemies).flatMap(value => readEnemy(value) ?? []) }];
    });
    const bossPlanObj = object(row.boss_plan);
    const bossPlanId = text(bossPlanObj?.id);
    const rawGroupCoverage = object(row.boss_group_coverage);
    const coverageByGroup = new Map<number, number>();
    if (rawGroupCoverage) {
      for (const [k, v] of Object.entries(rawGroupCoverage)) {
        const gid = Number(k);
        const cov = number(v);
        if (Number.isInteger(gid) && gid >= 0 && cov !== null) {
          coverageByGroup.set(gid, Math.min(1, cov));
        }
      }
    }
    const bossGroupSeats: BossGroupSeatInfo[] = array(bossPlanObj?.group_sizes).flatMap(item => {
      const g = object(item);
      const group = number(g?.group);
      if (group === null || !Number.isInteger(group)) return [];
      const seatsList = [...new Set(array(g?.seats).flatMap(s => seat(s) ?? []))];
      const playersRaw = number(g?.players);
      const players = playersRaw !== null ? Math.trunc(playersRaw) : seatsList.length;
      return [{
        group,
        players,
        seats: seatsList,
        coverage: coverageByGroup.has(group) ? coverageByGroup.get(group)! : null,
      }];
    });
    if (bossGroupSeats.length === 0 && coverageByGroup.size > 0) {
      for (const [group, coverage] of [...coverageByGroup.entries()].sort((a, b) => a[0] - b[0])) {
        bossGroupSeats.push({ group, players: 0, seats: [], coverage });
      }
    }
    const rawSelfKills = row.self_kills_by_operator ?? row.selfKillsByOperator;
    const selfKillsByOperator: SelfOperatorKill[] = Array.isArray(rawSelfKills)
      ? rawSelfKills.flatMap(item => {
          const entry = object(item);
          const charId = text(entry?.char_id ?? entry?.charId);
          const operatorName = text(entry?.operator_name ?? entry?.operatorName ?? entry?.name)
            || (charId ? resolveOperatorNameFromCatalog(charId) : '');
          const kills = leakCount(entry?.kills);
          if ((!charId && !operatorName) || kills === null) return [];
          return [{ charId, operatorName: operatorName || charId, kills }];
        })
      : object(rawSelfKills)
        ? Object.entries(object(rawSelfKills)!).flatMap(([k, v]) => {
            const kills = leakCount(v);
            if (!k || kills === null || kills <= 0) return [];
            const isId = /^(?:char|token)_/i.test(k);
            const charId = isId ? k : '';
            const operatorName = isId ? (resolveOperatorNameFromCatalog(k) || k) : k;
            return [{ charId, operatorName, kills }];
          })
        : [];
    const assistKillsByOperator: AssistOperatorKill[] = array(row.assist_kills_by_operator ?? row.assistKillsByOperator).flatMap(item => {
      const entry = object(item);
      const seatNo = seat(entry?.seat);
      if (!entry || seatNo === null) return [];
      const charId = text(entry.char_id ?? entry.charId);
      const name = text(entry.name ?? entry.operator_name ?? entry.operatorName)
        || (charId ? resolveOperatorNameFromCatalog(charId) : '')
        || charId;
      const kills = leakCount(entry.kills) ?? 0;
      const eliteKills = leakCount(entry.elite_kills ?? entry.eliteKills) ?? 0;
      if (!name || (kills <= 0 && eliteKills <= 0)) return [];
      const victimSeats = [...new Set(
        array(entry.victim_seats ?? entry.victimSeats).flatMap(v => {
          const s = seat(v);
          return s === null ? [] : [s];
        }),
      )].sort((a, b) => a - b);
      return [{
        seat: seatNo,
        name,
        charId,
        isGolden: entry.is_golden === true || entry.isGolden === true,
        kills,
        eliteKills,
        victimSeats,
      }];
    });
    const isBossCandidate = index >= 14 || row.phase === 'boss' || row.boss_ended === true || Boolean(bossPlanId);
    const encounter = isBossCandidate ? bossEncounter(bossPlanId, index === 15) : undefined;
    if (encounter) {
      const id = bossToken(bossPlanId);
      if (!preview.some(item => item.round === index && item.id === id)) {
        preview.push({ id, name: encounter.name, round: index, action: null, count: 1, kind: 'plan', boss: true });
      }
    }
    for (const wave of lines) {
      for (const enemy of wave.enemies) {
        if (!enemy.count) continue;
        const publicPlan = wave.seat === null;
        if (publicPlan && knownBatches.has(spawnKey(index, wave.action, enemy.id, enemy.count))) continue;
        preview.push({ id: enemy.id, name: enemy.name, count: enemy.count, round: index, action: wave.action,
          kind: publicPlan ? 'plan' : 'battle' });
      }
    }
    for (const extra of array(row.prep_extras)) {
      const item = object(extra);
      const player = seat(item?.player);
      const id = text(item?.enemy_id);
      const count = number(item?.count);
      if (!id || !count || player === null || (!bossGroups && lines.some(wave => wave.seat === player
          && wave.action === -1 && wave.enemies.some(enemy => enemy.id === id && enemy.count)))) continue;
      const name = enemyNames.get(id) ?? text(object(reportEnemyNames)?.[id]);
      preview.push({ id, name: name || id, count, round: index, action: -1, kind: 'plan' });
    }
    const skippedCosts = numberTable(row.skipped_hp_costs);
    const hpCosts = numberTable(row.hp_costs);
    const assistsStatus = text(row.assists_others_status ?? row.assists_status);
    const pairs = new Map<string, BattleRound['assistPairs'][number]>();
    for (const value of array(row.assist_pairs)) {
      const pair = object(value);
      const killer = seat(pair?.killer), owner = seat(pair?.owner), count = leakCount(pair?.count);
      if (killer === null || owner === null || !count) continue;
      const key = `${killer}:${owner}`;
      pairs.set(key, { killer, owner, count: (pairs.get(key)?.count ?? 0) + count });
    }
    const assistPairs = [...pairs.values()];
    // Older imports may carry only each killer's total. Retain those observations without guessing the owner.
    const killTotals = object(row.assists);
    const unmatched = Math.max(leakCount(row.unattributed_assists) ?? 0, REPORT_SEATS.reduce((sum, killer) => sum + Math.max(0, (leakCount(killTotals?.[killer]) ?? 0)
      - assistPairs.filter(pair => pair.killer === killer).reduce((total, pair) => total + pair.count, 0)), 0));
    const assists = numberTable(row.assists_others);
    if (!object(row.assists_others)) for (const killer of REPORT_SEATS) {
      const known = assistPairs.filter(pair => pair.killer === killer);
      const others = known.reduce((n, pair) => n + (pair.owner !== killer ? pair.count : 0), 0);
      if (others || killTotals?.[killer] === known.reduce((n, pair) => n + pair.count, 0)) assists[killer] = others;
    }
    const uncovered = object(row.uncovered_leaks);
    const unassignedSelfLeaks = leakCount(row.unassigned_self_leaks);
    const selfLeaks = leakCount(row.self_leaks) ?? unassignedSelfLeaks;
    // 不改写协防原表；仍在场的本机明确零漏时，全员失守推断不成立。
    const selfHeld = self !== null && selfLeaks === 0 && (eliminated[self] === undefined || index <= eliminated[self]);
    const inferred = row.boss_round_basis === 'inferred';
    const confirmed = row.boss_round_basis === 'confirmed' || (!inferred && (row.phase === 'boss' || row.boss_ended === true));
    result.push({
      number: index, phase: text(row.phase), leaks: numberTable(row.leaks), leaksStatus: text(row.leaks_status),
      leakMinimums: numberTable(row.leak_minimums), uncoveredLeaks: numberTable(uncovered),
      uncoveredStatus: uncovered ? text(row.uncovered_status) : '', skippedCosts,
      unassignedSelfLeaks, selfLeaks,
      selfLeakEnemies: Array.isArray(row.self_leak_enemies) ? row.self_leak_enemies.flatMap(value => readEnemyOutcome(value) ?? []) : null,
      assists, assistsStatus: text(row.assists_status),
      assistsPartial: (assistsStatus !== 'reported' && assistsStatus !== 'skipped') || (!object(row.assists_others) && unmatched > 0),
      assistPairs,
      assistEnemies: array(row.assist_enemies).flatMap(value => {
        const enemy = readEnemyOutcome(value), data = object(value);
        const killer = seat(data?.killer), owner = seat(data?.owner);
        if (!enemy || killer === null || owner === null || !pairs.has(`${killer}:${owner}`)) return [];
        return [{ ...enemy, killer, owner }];
      }),
      uncoveredEnemies: array(row.uncovered_enemies).flatMap(value => {
        const enemy = readEnemyOutcome(value), data = object(value);
        const owner = seat(data?.owner);
        if (!enemy || owner === null) return [];
        return [{ ...enemy, owner }];
      }),
      unattributedAssists: unmatched,
      hpCosts: Object.keys(hpCosts).length ? hpCosts : skippedCosts, allPlayersLeaked: row.all_players_leaked === true && !selfHeld,
      bossDamage: numberTable(row.boss_damage), bossPercent: numberTable(row.boss_percent), bossUplink: numberTable(row.boss_uplink),
      bossUplinkRows: bossHits(row.boss_uplink_rows, false), bossOfficial: bossHits(row.boss_official, true),
      bossStatus: text(row.boss_status), bossRoundInferred: inferred, ...(confirmed ? confirmedBossRound : {}),
      bossEnded: row.boss_ended === true, bossHp: number(row.boss_hp),
      bossLiveHp: number(row.boss_live_hp),
      bossDealtHp: number(row.boss_dealt_hp),
      bossCountdownSec: number(row.boss_countdown_sec),
      bossClearedEnemies: number(row.boss_cleared_enemies),
      bossGroupSeats,
      ...(selfKillsByOperator.length ? { selfKillsByOperator } : {}),
      ...(assistKillsByOperator.length ? { assistKillsByOperator } : {}),
      bossPlanId, bossGroups,
      waveConfirmed: array(waveReport?.confirmed_players).flatMap(value => seat(value) ?? []), rows: lines,
    });
  }
  const bannedBonds = [...new Set(array(config?.banned_bonds).map(v => text(v).trim()).filter(Boolean))];
  const bannedCovenants = mapBannedBondsToCovenants(config?.banned_bonds);
  const { bannedOperators, bannedCharIds } = extractRawBannedOperators(root, self);
  const defeatedBossRounds = [...new Set(array(root.defeated_boss_rounds)
    .flatMap(value => {
      const r = round(value);
      return r === null ? [] : [r];
    }))].sort((a, b) => a - b);
  const rawCurrentRound = round(capture?.round);
  const lineups = readSeatLineups(root.lineups, rawCurrentRound);
  const streaksTable = numberTable(root.streaks);
  const streaks = Object.keys(streaksTable).length
    ? Object.fromEntries(Object.entries(streaksTable).map(([k, v]) => [Number(k), Math.trunc(v)])) as Record<number, number>
    : undefined;
  const shopLevelsTable = numberTable(root.shop_levels);
  const shopLevels = Object.keys(shopLevelsTable).length
    ? Object.fromEntries(Object.entries(shopLevelsTable).map(([k, v]) => [Number(k), Math.trunc(v)])) as Record<number, number>
    : undefined;
  if (shopLevels) {
    for (const s of REPORT_SEATS) {
      const lu = lineups[s];
      const sl = shopLevels[s];
      if (lu && sl !== undefined && sl > (lu.shopLevel ?? 0)) {
        lineups[s] = { ...lu, shopLevel: sl };
      }
    }
  }
  const deckPool = readDeckPool(root.deck_pool);
  const telemetry = readCombatTelemetry(root.telemetry);
  const selfOperatorPeaks: SelfOperatorPeak[] = array(root.self_operator_peaks ?? root.selfOperatorPeaks).flatMap(item => {
    const row = object(item);
    if (!row) return [];
    const charId = text(row.char_id ?? row.charId);
    const name = text(row.name) || (charId ? resolveOperatorNameFromCatalog(charId) : '') || charId;
    if (!name && !charId) return [];
    const peakAtk = number(row.peak_atk ?? row.peakAtk) ?? 0;
    const peakAtkSpeed = number(row.peak_atk_speed ?? row.peakAtkSpeed) ?? 0;
    const peakRound = round(row.peak_round ?? row.peakRound) ?? 0;
    const series: Array<[number, number, number]> = array(row.series).flatMap(pt => {
      if (!Array.isArray(pt) || pt.length < 3) return [];
      const a = typeof pt[0] === 'number' && Number.isFinite(pt[0]) ? pt[0] : null;
      const b = typeof pt[1] === 'number' && Number.isFinite(pt[1]) ? pt[1] : null;
      const c = typeof pt[2] === 'number' && Number.isFinite(pt[2]) ? pt[2] : null;
      return a !== null && b !== null && c !== null ? [[a, b, c]] : [];
    });
    if (peakAtk <= 0 && peakAtkSpeed <= 0 && series.length === 0) return [];
    return [{ charId, name, peakAtk, peakAtkSpeed, peakRound, series }];
  });
  const roundLineups: Record<number, Record<number, CompactRoundSeatLineup>> = {};
  const rawRoundLineups = object(root.round_lineups ?? root.roundLineups);
  if (rawRoundLineups) {
    for (const [rKey, rVal] of Object.entries(rawRoundLineups)) {
      const rNo = round(Number(rKey));
      const seatMapObj = object(rVal);
      if (rNo === null || !seatMapObj) continue;
      const perSeat: Record<number, CompactRoundSeatLineup> = {};
      for (const sId of REPORT_SEATS) {
        const sObj = object(seatMapObj[sId] ?? seatMapObj[String(sId)]);
        if (!sObj) continue;
        const slRaw = number(sObj.shop_level ?? sObj.shopLevel);
        const shopLevel = slRaw !== null && slRaw >= 1 ? Math.min(6, Math.max(1, Math.trunc(slRaw))) : 1;
        const deployed: CompactRoundDeployedUnit[] = array(sObj.deployed).flatMap(item => {
          const u = object(item);
          if (!u) return [];
          const charId = text(u.char_id ?? u.charId);
          const rawName = text(u.name) || (charId ? resolveOperatorNameFromCatalog(charId) : '') || charId;
          const name = (!charId ? formatDiyPlaceholder(rawName) : '') || rawName;
          if (!name && !charId) return [];
          const tier = Math.trunc(number(u.tier) ?? 0);
          const position = typeof u.position === 'number' && Number.isFinite(u.position)
            ? Math.trunc(u.position)
            : undefined;
          const rawPm = u.pos_meta ?? u.posMeta;
          const posMeta: [number, number] | undefined = Array.isArray(rawPm)
            && rawPm.length === 2
            && typeof rawPm[0] === 'number' && Number.isFinite(rawPm[0])
            && typeof rawPm[1] === 'number' && Number.isFinite(rawPm[1])
            ? [Math.trunc(rawPm[0]), Math.trunc(rawPm[1])]
            : undefined;
          const equipNames = array(u.equip_names ?? u.equipNames)
            .map(e => (typeof e === 'string' ? e.trim() : text(object(e)?.name).trim()))
            .filter(Boolean);
          return [{
            name,
            charId,
            tier,
            isGolden: u.is_golden === true || u.isGolden === true,
            ...(position !== undefined ? { position } : {}),
            ...(posMeta !== undefined ? { posMeta } : {}),
            equipNames,
          }];
        });
        const bench = array(sObj.bench)
          .map(b => {
            const rawBench = typeof b === 'string' ? b.trim() : text(object(b)?.name).trim();
            return rawBench ? (formatDiyPlaceholder(rawBench) || rawBench) : '';
          })
          .filter(Boolean);
        const byBond = new Map<string, CompactRoundActiveBond>();
        for (const item of array(sObj.active_bonds ?? sObj.activeBonds)) {
          const b = object(item);
          if (!b) continue;
          const bondId = text(b.bond_id ?? b.bondId);
          const name = text(b.name) || (bondId ? mapBondIdToCovenant(bondId) : '');
          if (!bondId && !name) continue;
          const count = Math.max(0, Math.trunc(number(b.opCount) ?? number(b.op_count) ?? number(b.count) ?? 0));
          const base = number(b.base_stacks ?? b.baseStacks) ?? 0;
          const temp = number(b.temp_stacks ?? b.tempStacks) ?? 0;
          const stacks = Math.max(0, Math.trunc(number(b.stacks) ?? base + temp));
          const key = bondId || name;
          if (!count && !stacks && b.active !== true) byBond.delete(key);
          else byBond.set(key, { bondId, name: name || bondId, count, stacks, active: b.active === true });
        }
        perSeat[sId] = { shopLevel, deployed, bench, activeBonds: [...byBond.values()] };
      }
      if (Object.keys(perSeat).length > 0) {
        roundLineups[rNo] = perSeat;
      }
    }
  }
  const playerGameStates = readSeatIntMap(root.player_game_states ?? root.playerGameStates);
  const playerConnStates = readSeatIntMap(root.player_conn_states ?? root.playerConnStates);
  const rawForceEnd = root.prep_force_end_ts ?? root.prepForceEndTs;
  const prepForceEndTs = rawForceEnd === null
    ? null
    : (typeof rawForceEnd === 'number' && Number.isFinite(rawForceEnd) && rawForceEnd >= 0 ? rawForceEnd : undefined);
  const prepPace = readPrepPace(root.prep_pace ?? root.prepPace);
  const prepReminders = readPrepReminders(root.prep_reminders ?? root.prepReminders, self, rawCurrentRound);
  const prepTrace = readPrepTraceFrames(root.prep_trace ?? root.prepTrace);
  const prepTraceTruncated = root.prep_trace_truncated === true || root.prepTraceTruncated === true;
  const autopilot = root.autopilot === true || capture?.autopilot === true;
  const broadcastMilestones = readBroadcastMilestones(root.broadcast_milestones ?? root.broadcastMilestones);
  const fallbackStackSeat: ReportSeat = (self !== null ? seat(self) : null) as ReportSeat || 1;
  const bondStackCurves = readBondStackCurves(root.bond_stack_curves ?? root.bondStackCurves, fallbackStackSeat);
  const seatBondStacks = readSeatBondStacks(root.seat_bond_stacks ?? root.seatBondStacks);
  const stageId = text(config?.stage_id) || text(root.stage_id);
  const declaredBossRounds = [...new Set(array(root.boss_rounds).flatMap(v => {
    const r = round(v);
    return r === null ? [] : [r];
  }))];
  const observedBossRounds = result
    .filter(r => r.phase === 'boss' || r.bossEnded || hasBossDamage(r) || Boolean(r.bossPlanId))
    .map(r => r.number);
  const bossRounds = [...new Set([
    ...(declaredBossRounds.length ? declaredBossRounds : modeBossRounds(mode)),
    ...observedBossRounds,
    ...defeatedBossRounds,
  ])].sort((a, b) => a - b);
  if (!result.length && !preview.length && !mode && !bannedCovenants.length && !bannedOperators.length && !bannedCharIds.length && !telemetry && !Object.keys(lineups).length && !deckPool && !selfOperatorPeaks.length && !Object.keys(roundLineups).length && !bondStackCurves.length && !prepPace) {
    throw new Error('战报里没有对局数据。');
  }
  const single = /^mode_single_(\d+)$/.exec(mode);
  const modeName = text(config?.mode_name);
  const stageName = text(config?.stage_name);
  const catalogVersion = text(config?.catalog_version);
  const ended = capture?.ended === true || capture?.reportEnded === true || root.ended === true
    || root.reportEnded === true || root.phase === 'end';
  const livePhase = ended ? 'end' : text(capture?.phase) || result.at(-1)?.phase || '';
  const liveStateRaw = capture?.state;
  const liveState = typeof liveStateRaw === 'number' && Number.isInteger(liveStateRaw) && liveStateRaw >= 0
    ? liveStateRaw
    : null;
  const report = repairReportDiyOperators({ match: number(capture?.match), current: rawCurrentRound,
    ...(/^[a-f0-9]{32}$/.test(text(capture?.continuity)) ? { continuity: text(capture?.continuity) } : {}),
    livePhase, liveState, self, mode, stageId,
    selfBySettlement: self !== null && capture?.self_basis === 'help',
    selfManual: false,
    difficulty: modeName || (single ? `规程等级${single[1]}` : stageName || (Object.hasOwn(modes, mode) ? modes[mode] : '')),
    ...(catalogVersion ? { catalogVersion } : {}),
    boss: text(config?.boss_id), hiddenBoss: text(config?.hidden_boss_id),
    bossRounds,
    ...(bannedBonds.length ? { bannedBonds } : {}),
    bannedCovenants, bannedOperators, bannedCharIds, defeatedBossRounds,
    names: Object.fromEntries(REPORT_SEATS.map(id => [id, text(players[id]).trim()])),
    hp: numberTable(root.hp), eliminated,
    ...(streaks ? { streaks } : {}),
    ...(shopLevels ? { shopLevels } : {}),
    ...(playerGameStates ? { playerGameStates } : {}),
    ...(playerConnStates ? { playerConnStates } : {}),
    ...(prepForceEndTs !== undefined ? { prepForceEndTs } : {}),
    ...(prepPace ? { prepPace } : {}),
    ...(prepReminders ? { prepReminders } : {}),
    ...(prepTrace.length ? { prepTrace } : {}),
    ...(prepTraceTruncated ? { prepTraceTruncated: true } : {}),
    ...(autopilot ? { autopilot: true } : {}),
    ...(broadcastMilestones.length ? { broadcastMilestones } : {}),
    bondStackCurves,
    ...(seatBondStacks ? { seatBondStacks } : {}),
    rounds: result,
    preview: preview.sort((a, b) => a.round - b.round),
    lineups,
    roundLineups,
    selfOperatorPeaks,
    deckPool,
    telemetry,
  }, options);
  return root.deck_pool == null ? withFallbackDeckPool(report, players) : report;
}

export function withFallbackDeckPool(report: BattleReport, players?: ObjectData): BattleReport {
  if (report.deckPool) return report;
  // players 中的空昵称也算一席；历史 names 已补齐四个键，只取非空昵称或有阵容的席位。
  const seatCount = REPORT_SEATS.filter(s => report.lineups[s] || (players ? s in players : report.names[s])).length;
  const deckPool = buildDeckPoolFallback(report, seatCount);
  return deckPool ? { ...report, deckPool } : report;
}

export type StrongholdChessCatalogShape = {
  version: string;
  v311StartMs: number;
  chess: Record<string, readonly [string, string, string, number, boolean]>;
  traps: Record<string, readonly [string, string]>;
  trapMeta: Record<string, readonly [string, number, boolean, string, string]>;
  v31OldIdentByChessId: Record<string, number>;
  v31OldTrapIdentByChessId: Record<string, number>;
  v31SquadMarkers: readonly (readonly [string, string])[];
  v311SquadMarkers: readonly (readonly [string, string])[];
  v311OnlyCharIds: readonly string[];
  v31OnlyCharIds: readonly string[];
  extraOperators: Record<string, string>;
};

const CHESS_CATALOG = strongholdChessCatalogJson as unknown as StrongholdChessCatalogShape;
const V311_ONLY_CHARS = new Set(CHESS_CATALOG.v311OnlyCharIds);
const V31_ONLY_CHARS = new Set(CHESS_CATALOG.v31OnlyCharIds);
const stripChessGrade = (chessId: string) => chessId.replace(/_[ab]$/i, '');
const V311_CHESS_BY_CHESS_ID = new Map<string, readonly [number, string, string, number, boolean]>(
  Object.entries(CHESS_CATALOG.chess).map(([identStr, [chessId, charId, name, tier, isGolden]]) => [
    chessId,
    [Number(identStr), charId, name, tier, isGolden] as const,
  ]),
);
const V311_MARKER_BY_BASE = new Map<string, string>(
  CHESS_CATALOG.v311SquadMarkers.map(([chessId, charId]) => [stripChessGrade(chessId).toLowerCase(), charId]),
);

const DIY_BASE_BY_IDENTIFIER_V3_1: Readonly<Record<number, string>> = {
  286: 'chess_char_5_diy1', 287: 'chess_char_5_diy2', 288: 'chess_char_5_diy3',
  289: 'chess_char_5_diy4', 290: 'chess_char_5_diy5', 291: 'chess_char_5_diy6',
  292: 'chess_char_6_diy1', 293: 'chess_char_6_diy2', 294: 'chess_char_6_diy3',
  295: 'chess_char_6_diy4', 296: 'chess_char_6_diy5', 297: 'chess_char_6_diy6',
  298: 'chess_char_5_diy1', 299: 'chess_char_5_diy2', 300: 'chess_char_5_diy3',
  301: 'chess_char_5_diy4', 302: 'chess_char_5_diy5', 303: 'chess_char_5_diy6',
  304: 'chess_char_6_diy1', 305: 'chess_char_6_diy2', 306: 'chess_char_6_diy3',
  307: 'chess_char_6_diy4', 308: 'chess_char_6_diy5', 309: 'chess_char_6_diy6',
};

const DIY_CHESS_NAME_RE = /^chess_char_(\d+)_diy(\d+)(?:_[ab])?$/i;

export function formatDiyPlaceholder(chessId: string): string {
  const m = DIY_CHESS_NAME_RE.exec(chessId.trim());
  return m ? `自选外援（${m[1]}本#${m[2]}）` : '';
}

export function isUnresolvedDiyOperatorName(name: string): boolean {
  const clean = name.trim();
  return /^自选外援（\d+本#\d+）$/.test(clean) || DIY_CHESS_NAME_RE.test(clean);
}

export function hasOpeningSquadRoster(report: BattleReport | null | undefined): boolean {
  if (!report) return false;
  return REPORT_SEATS.some(s => (report.lineups[s]?.squad?.length ?? 0) > 0);
}

const isPlaceholderOperatorName = (name: string) =>
  !name
  || /^干员\s*#\d+$/.test(name)
  || /^chess_char_\d+_diy\d+(?:_[ab])?$/i.test(name)
  || /^自选外援（\d+本#\d+）$/.test(name);

function extractCharNumber(charId: string): number | null {
  const m = /^(?:char|token)_(\d+)_/.exec(charId.trim());
  return m ? Number(m[1]) : null;
}

function resolveOperatorNameFromCatalog(charId: string): string {
  if (!charId) return '';
  const catalogName = getActiveSeasonCatalog().charIdToOperator[charId];
  if (catalogName) return catalogName;
  return CHESS_CATALOG.extraOperators[charId] ?? '';
}

/**
 * Extracts banned operator names and char_ids from a raw battle snapshot:
 * 1) `battle_config.banned_operators` + `battle_config.banned_char_ids`
 * 2) Local player's `lineups[self].squad` (or the sole lineup when `self` is unset and only 1 seat exists)
 *    with `is_banned === true` / `isBanned === true`. Never reads another player's squad in multiplayer.
 */
export function extractRawBannedOperators(
  root: Record<string, unknown>,
  selfSeat: number | null,
): { bannedOperators: string[]; bannedCharIds: string[] } {
  const config = object(root.battle_config);
  const bannedOperators: string[] = [];
  const seenOpKeys = new Set<string>();
  const bannedCharIds: string[] = [];
  const seenCharIds = new Set<string>();

  const pushOpName = (rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed || isPlaceholderOperatorName(trimmed)) return;
    const key = normalizeOperatorName(trimmed) || trimmed;
    if (seenOpKeys.has(key)) return;
    seenOpKeys.add(key);
    bannedOperators.push(trimmed);
  };
  const pushCharId = (rawCharId: string) => {
    const trimmed = rawCharId.trim();
    if (!trimmed || seenCharIds.has(trimmed)) return;
    seenCharIds.add(trimmed);
    bannedCharIds.push(trimmed);
  };

  const pushChessIdentifier = (ident: number) => {
    if (!Number.isInteger(ident) || ident < 0) return;
    const entry = CHESS_CATALOG.chess[String(ident)];
    if (!entry) return;
    const [, vCharId, vName] = entry;
    if (vCharId) pushCharId(vCharId);
    const resolved = (vName && !isPlaceholderOperatorName(vName) ? vName : resolveOperatorNameFromCatalog(vCharId)).trim();
    if (resolved) pushOpName(resolved);
  };

  const pushRawBannedUnit = (raw: unknown) => {
    if (typeof raw === 'number' && Number.isInteger(raw)) {
      pushChessIdentifier(raw);
      return;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return;
      if (/^\d+$/.test(trimmed)) {
        pushChessIdentifier(Number(trimmed));
        return;
      }
      if (/^(?:char|token)_/i.test(trimmed)) {
        pushCharId(trimmed);
        const catalogName = resolveOperatorNameFromCatalog(trimmed);
        if (catalogName) pushOpName(catalogName);
        return;
      }
      const byChess = V311_CHESS_BY_CHESS_ID.get(trimmed);
      if (byChess) {
        if (byChess[1]) pushCharId(byChess[1]);
        if (byChess[2]) pushOpName(byChess[2]);
        return;
      }
      pushOpName(trimmed);
      return;
    }
    const row = object(raw);
    if (!row) return;
    for (const item of array(row.chess_identifiers ?? row.chessIdentifiers ?? row.identifiers)) {
      pushRawBannedUnit(item);
    }
    const ident = number(row.identifier ?? row.chess_identifier ?? row.chessIdentifier);
    if (ident !== null) pushChessIdentifier(Math.trunc(ident));
    const chessId = text(row.chess_id ?? row.chessId).trim();
    if (chessId) {
      const byChess = V311_CHESS_BY_CHESS_ID.get(chessId);
      if (byChess) {
        if (byChess[1]) pushCharId(byChess[1]);
        if (byChess[2]) pushOpName(byChess[2]);
      }
    }
    const cid = text(row.char_id ?? row.charId).trim();
    if (cid) {
      pushCharId(cid);
      const catalogName = resolveOperatorNameFromCatalog(cid);
      if (catalogName) pushOpName(catalogName);
    }
    const nm = text(row.name).trim();
    if (nm && nm !== cid) pushOpName(nm);
  };

  for (const raw of array(config?.banned_operators)) {
    pushOpName(text(raw));
  }
  for (const raw of array(config?.banned_char_ids)) {
    const cid = text(raw).trim();
    if (!cid) continue;
    pushCharId(cid);
    const catalogName = resolveOperatorNameFromCatalog(cid);
    if (catalogName) pushOpName(catalogName);
  }
  for (const raw of array(config?.raw_banned_units)) {
    pushRawBannedUnit(raw);
  }
  for (const raw of array(root.raw_banned_units)) {
    pushRawBannedUnit(raw);
  }

  const rawLineups = object(root.lineups);
  if (rawLineups) {
    const lineupKeys = Object.keys(rawLineups);
    const presentSeats = REPORT_SEATS.filter(s => object(rawLineups[s] ?? rawLineups[String(s)]) !== null);
    const targetSeat = selfSeat !== null
      ? selfSeat
      : (presentSeats.length === 1 && lineupKeys.length === 1 ? presentSeats[0] : null);
    const seatEntry = targetSeat !== null ? object(rawLineups[targetSeat] ?? rawLineups[String(targetSeat)]) : null;
    for (const item of array(seatEntry?.squad)) {
      const slot = object(item);
      if (!slot) continue;
      if (slot.is_banned !== true && slot.isBanned !== true) continue;
      const cid = (text(slot.char_id) || text(slot.charId)).trim();
      const rawName = text(slot.name).trim();
      if (cid) pushCharId(cid);
      const resolvedName = (rawName && rawName !== cid ? rawName : resolveOperatorNameFromCatalog(cid) || rawName).trim();
      if (resolvedName && (!cid || resolvedName !== cid)) {
        pushOpName(resolvedName);
      }
    }
  }

  return { bannedOperators, bannedCharIds };
}

export type DetectedReportSeason = 'V3_1_1' | 'V3_1' | 'unknown';

const V31_MARKER_SET = new Set(CHESS_CATALOG.v31SquadMarkers.map(([c, cid]) => `${stripChessGrade(c)}:${cid}`));
const V311_MARKER_SET = new Set(CHESS_CATALOG.v311SquadMarkers.map(([c, cid]) => `${stripChessGrade(c)}:${cid}`));

export function detectReportSeason(report: BattleReport, options?: ReadBattleReportOptions): DetectedReportSeason {
  if (report.catalogVersion === 'V3_1_1') return 'V3_1_1';
  const lineups = report.lineups ?? {};
  for (const s of REPORT_SEATS) {
    const squad = lineups[s]?.squad;
    if (!squad?.length) continue;
    for (const slot of squad) {
      if (V311_ONLY_CHARS.has(slot.charId)) return 'V3_1_1';
      if (V31_ONLY_CHARS.has(slot.charId)) return 'V3_1';
      if (slot.chessId && slot.charId) {
        const key = `${stripChessGrade(slot.chessId)}:${slot.charId}`;
        if (V311_MARKER_SET.has(key)) return 'V3_1_1';
        if (V31_MARKER_SET.has(key)) return 'V3_1';
      }
    }
  }
  for (const s of REPORT_SEATS) {
    const lu = lineups[s];
    if (!lu) continue;
    for (const unit of [...(lu.deployed ?? []), ...(lu.bench ?? [])]) {
      if (unit.identifier === 310 || unit.identifier === 311 || /^piece_31[01]$/.test(unit.charId)) return 'V3_1_1';
      if (V311_ONLY_CHARS.has(unit.charId)) return 'V3_1_1';
    }
  }
  for (const r of report.rounds ?? []) {
    for (const h of r.bossOfficial ?? []) {
      if (h.identifier === 310 || h.identifier === 311) return 'V3_1_1';
    }
  }
  if (typeof options?.seenAt === 'number' && Number.isFinite(options.seenAt)) {
    return options.seenAt >= CHESS_CATALOG.v311StartMs ? 'V3_1_1' : 'V3_1';
  }
  if (options?.assumeCurrentSeason) return 'V3_1_1';
  return 'unknown';
}

function extractUnresolvedDiyBase(charId: string, name: string, identifier?: number | null): string | null {
  if (typeof identifier === 'number' && DIY_BASE_BY_IDENTIFIER_V3_1[identifier]) {
    return DIY_BASE_BY_IDENTIFIER_V3_1[identifier];
  }
  const slotMatch = /^slot_(\d+)$/.exec(charId);
  if (slotMatch && DIY_BASE_BY_IDENTIFIER_V3_1[Number(slotMatch[1])]) {
    return DIY_BASE_BY_IDENTIFIER_V3_1[Number(slotMatch[1])];
  }
  const nameIdMatch = /^干员\s*#(\d+)$/.exec(name);
  if (nameIdMatch && DIY_BASE_BY_IDENTIFIER_V3_1[Number(nameIdMatch[1])]) {
    return DIY_BASE_BY_IDENTIFIER_V3_1[Number(nameIdMatch[1])];
  }
  const chessMatch = /^(chess_char_\d+_diy\d+)(?:_[ab])?$/i.exec(name) || /^(chess_char_\d+_diy\d+)(?:_[ab])?$/i.exec(charId);
  if (chessMatch) return chessMatch[1].toLowerCase();
  const zhDiyMatch = /^自选外援（(\d+)本#(\d+)）$/.exec(name.trim());
  if (zhDiyMatch) return `chess_char_${zhDiyMatch[1]}_diy${zhDiyMatch[2]}`;
  return null;
}

export type WorkerCatalogOrigin = 'old_worker' | 'v311_worker' | 'unknown';

function classifyOperatorCatalogOrigin(
  charId: string,
  chessId: string,
  tier: number,
  identifier?: number,
): WorkerCatalogOrigin {
  if (/^piece_31[01]$/.test(charId)) return 'old_worker';
  if (tier === 0 && charId === 'char_311_mudrok') return 'old_worker';
  if (charId && V31_ONLY_CHARS.has(charId)) return 'old_worker';

  let hasV311Signal = Boolean(charId && V311_ONLY_CHARS.has(charId));
  if (identifier !== undefined) {
    const byIdent = CHESS_CATALOG.chess[String(identifier)];
    if (byIdent) {
      const [, identCharId] = byIdent;
      if (identCharId && charId) {
        if (charId !== identCharId) return 'old_worker';
        if (identifier >= 206 || V311_ONLY_CHARS.has(charId)) hasV311Signal = true;
      } else if (!identCharId && charId && extractCharNumber(charId) === identifier) {
        return 'old_worker';
      }
    }
  }
  if (chessId && charId) {
    const byChessId = V311_CHESS_BY_CHESS_ID.get(chessId);
    if (byChessId && byChessId[1]) {
      if (charId !== byChessId[1]) return 'old_worker';
      if (V311_ONLY_CHARS.has(charId) || V311_MARKER_BY_BASE.get(stripChessGrade(chessId).toLowerCase()) === charId) {
        hasV311Signal = true;
      }
    }
  }
  return hasV311Signal ? 'v311_worker' : 'unknown';
}

export function detectWorkerCatalogOrigin(report: BattleReport): WorkerCatalogOrigin {
  if (report.catalogVersion === 'V3_1_1') return 'v311_worker';
  let hasV311Signal = false;

  for (const s of REPORT_SEATS) {
    const lu = report.lineups[s];
    if (!lu) continue;

    for (const eq of lu.equips) {
      if (eq.identifier > 0) {
        const trap = CHESS_CATALOG.traps[String(eq.identifier)];
        if (trap) {
          if (eq.trapId && eq.trapId !== trap[0]) return 'old_worker';
          if (eq.trapId === trap[0]) hasV311Signal = true;
        }
      }
    }

    for (const unit of [...lu.deployed, ...lu.bench]) {
      const origin = classifyOperatorCatalogOrigin(unit.charId, unit.chessId, unit.tier, unit.identifier);
      if (origin === 'old_worker') return 'old_worker';
      if (origin === 'v311_worker') hasV311Signal = true;
    }

    for (const g of lu.shopGoods) {
      if (g.kind === 'equip') {
        if (g.identifier !== undefined && g.identifier > 0) {
          const trap = CHESS_CATALOG.traps[String(g.identifier)];
          if (trap) {
            if (g.trapId && g.trapId !== trap[0]) return 'old_worker';
            if (g.trapId === trap[0]) hasV311Signal = true;
          }
        }
        continue;
      }
      const origin = classifyOperatorCatalogOrigin(g.charId ?? '', g.chessId ?? '', g.tier, g.identifier);
      if (origin === 'old_worker') return 'old_worker';
      if (origin === 'v311_worker') hasV311Signal = true;
    }
  }

  for (const r of report.rounds) {
    for (const hit of r.bossOfficial) {
      if (hit.identifier === 301 && hit.charId === 'char_301_cutter') return 'old_worker';
      const entry = CHESS_CATALOG.chess[String(hit.identifier)];
      if (entry) {
        const [, vCharId] = entry;
        if (vCharId && hit.charId) {
          if (hit.charId !== vCharId) return 'old_worker';
          if (hit.identifier >= 206 || V311_ONLY_CHARS.has(hit.charId)) hasV311Signal = true;
        } else if (!vCharId && hit.charId && extractCharNumber(hit.charId) === hit.identifier) {
          return 'old_worker';
        }
        continue;
      }
      const trap = CHESS_CATALOG.traps[String(hit.identifier)];
      if (trap && hit.charId) {
        if (hit.charId !== trap[0]) return 'old_worker';
        hasV311Signal = true;
      }
    }
  }

  return hasV311Signal ? 'v311_worker' : 'unknown';
}

/**
 * Resolves unresolved DIY operators and calibrates V3_1_1 shifted chess/trap identifiers
 * (such as `266 -> 蕾缪安`, `226 -> 鸿雪`, `218 -> “暴躁铁皮”`, `301 != 刻刀`) idempotently.
 */
export function repairReportDiyOperators(report: BattleReport, options?: ReadBattleReportOptions): BattleReport {
  const season = detectReportSeason(report, options);
  const bySeat = new Map<number, Map<string, { charId: string; name: string }>>();
  const shared = new Map<string, { charId: string; name: string; banned: boolean }>();

  let changed = false;
  const lineups: Record<number, SeatLineup> = { ...report.lineups };
  for (const s of REPORT_SEATS) {
    const lu = report.lineups[s];
    if (!lu?.squad?.length) continue;
    let squadChanged = false;
    const seatMap = new Map<string, { charId: string; name: string }>();
    const repairedSquad = lu.squad.map(slot => {
      let slotName = slot.name;
      if (slot.charId && (!slotName || slotName === slot.charId)) {
        const resolvedName = resolveOperatorNameFromCatalog(slot.charId);
        if (resolvedName && resolvedName !== slotName) {
          slotName = resolvedName;
          squadChanged = true;
          changed = true;
        }
      }
      const base = stripChessGrade(slot.chessId || '').toLowerCase();
      if (base.includes('_diy') && slot.charId && slotName && !isPlaceholderOperatorName(slotName)) {
        if (!seatMap.has(base)) seatMap.set(base, { charId: slot.charId, name: slotName });
        const prev = shared.get(base);
        if (!prev || (prev.banned && !slot.isBanned)) {
          shared.set(base, { charId: slot.charId, name: slotName, banned: slot.isBanned });
        }
      }
      return slotName !== slot.name ? { ...slot, name: slotName } : slot;
    });
    if (squadChanged) lineups[s] = { ...lu, squad: repairedSquad };
    if (seatMap.size) bySeat.set(s, seatMap);
  }

  const lookup = (seatNo: number | null | undefined, base: string) => {
    if (seatNo && bySeat.get(seatNo)?.has(base)) return bySeat.get(seatNo)!.get(base)!;
    const hit = shared.get(base);
    return hit ? { charId: hit.charId, name: hit.name } : null;
  };

  const repairRoundLineups = (
    raw: Record<number, Record<number, CompactRoundSeatLineup>> | undefined,
  ): Record<number, Record<number, CompactRoundSeatLineup>> | undefined => {
    if (!raw || !Object.keys(raw).length) return raw;
    let anyRlChanged = false;
    const nextRl: Record<number, Record<number, CompactRoundSeatLineup>> = {};
    for (const [rKey, seatMap] of Object.entries(raw)) {
      const rNo = Number(rKey);
      let seatMapChanged = false;
      const nextSeatMap: Record<number, CompactRoundSeatLineup> = {};
      for (const [sKey, entry] of Object.entries(seatMap)) {
        const seatNo = Number(sKey);
        let entryChanged = false;
        const deployed = entry.deployed.map(u => {
          if (u.charId && !isPlaceholderOperatorName(u.name)) return u;
          const base = extractUnresolvedDiyBase(u.charId, u.name);
          if (!base) return u;
          const resolved = lookup(seatNo, base);
          if (resolved) {
            entryChanged = true;
            return { ...u, charId: resolved.charId, name: resolved.name };
          }
          const placeholder = formatDiyPlaceholder(u.name || base);
          if (placeholder && placeholder !== u.name) {
            entryChanged = true;
            return { ...u, name: placeholder };
          }
          return u;
        });
        const bench = entry.bench.map(bName => {
          const base = extractUnresolvedDiyBase('', bName);
          if (!base) return bName;
          const resolved = lookup(seatNo, base);
          if (resolved) {
            entryChanged = true;
            return resolved.name;
          }
          const placeholder = formatDiyPlaceholder(bName);
          if (placeholder && placeholder !== bName) {
            entryChanged = true;
            return placeholder;
          }
          return bName;
        });
        if (entryChanged) {
          seatMapChanged = true;
          nextSeatMap[seatNo] = { ...entry, deployed, bench };
        } else {
          nextSeatMap[seatNo] = entry;
        }
      }
      if (seatMapChanged) {
        anyRlChanged = true;
        nextRl[rNo] = nextSeatMap;
      } else {
        nextRl[rNo] = seatMap;
      }
    }
    if (anyRlChanged) {
      changed = true;
      return nextRl;
    }
    return raw;
  };

  if (season !== 'V3_1_1') {
    if (!shared.size) return changed ? { ...report, lineups } : report;

    const repairLegacyHit = (hit: BossHit): BossHit => {
      if (hit.identifier < 0) {
        if (!hit.charId || !hit.operatorName) {
          changed = true;
          return { ...hit, charId: hit.charId || '__env__', operatorName: hit.operatorName || '灼燃/策略效果' };
        }
        return hit;
      }
      if (!isPlaceholderOperatorName(hit.operatorName ?? '')) return hit;
      const base = extractUnresolvedDiyBase(hit.charId ?? '', hit.operatorName ?? '', hit.identifier);
      if (!base) return hit;
      const resolved = lookup(hit.seat, base);
      if (!resolved) return hit;
      changed = true;
      return { ...hit, charId: resolved.charId, operatorName: resolved.name };
    };

    const rounds = report.rounds.map(r => {
      let rowChanged = false;
      const bossOfficial = r.bossOfficial.map(h => {
        const next = repairLegacyHit(h);
        if (next !== h) rowChanged = true;
        return next;
      });
      const bossUplinkRows = r.bossUplinkRows.map(h => {
        const next = repairLegacyHit(h);
        if (next !== h) rowChanged = true;
        return next;
      });
      return rowChanged ? { ...r, bossOfficial, bossUplinkRows } : r;
    });

    for (const s of REPORT_SEATS) {
      const lu = lineups[s];
      if (!lu) continue;
      let luChanged = false;
      const repairPiece = (unit: PieceUnit): PieceUnit => {
        if (unit.charId && !isPlaceholderOperatorName(unit.name)) return unit;
        const base = extractUnresolvedDiyBase(unit.chessId || unit.charId, unit.name);
        if (!base) return unit;
        const resolved = lookup(s, base);
        if (!resolved) return unit;
        luChanged = true;
        changed = true;
        return { ...unit, charId: resolved.charId, name: resolved.name };
      };
      const deployed = lu.deployed.map(repairPiece);
      const bench = lu.bench.map(repairPiece);
      const shopGoods = lu.shopGoods.map((g): ShopGood => {
        if (g.kind !== 'operator') return g;
        if (g.charId && !isPlaceholderOperatorName(g.name)) return g;
        const base = extractUnresolvedDiyBase(g.chessId || g.charId || '', g.name, g.identifier);
        if (!base) return g;
        const resolved = lookup(s, base);
        if (!resolved) return g;
        luChanged = true;
        changed = true;
        return { ...g, charId: resolved.charId, name: resolved.name };
      });
      if (luChanged) lineups[s] = { ...lu, deployed, bench, shopGoods };
    }

    const repairLegacyTelemetrySnap = (snap: CombatTelemetrySnapshot): CombatTelemetrySnapshot => {
      let snapChanged = false;
      const repairedOps = snap.operators.map(op => {
        if (!isPlaceholderOperatorName(op.name) && !/^slot_\d+$/.test(op.charId)) return op;
        const base = extractUnresolvedDiyBase(op.charId, op.name);
        if (!base) return op;
        const resolved = lookup(op.seat, base);
        if (!resolved) return op;
        snapChanged = true;
        changed = true;
        return { ...op, charId: resolved.charId, name: resolved.name };
      });
      const nextRounds: Record<number, CombatTelemetrySnapshot> = {};
      let roundsChanged = false;
      for (const [k, sub] of Object.entries(snap.rounds)) {
        const nextSub = repairLegacyTelemetrySnap(sub);
        if (nextSub !== sub) roundsChanged = true;
        nextRounds[Number(k)] = nextSub;
      }
      return snapChanged || roundsChanged ? { ...snap, operators: repairedOps, rounds: nextRounds } : snap;
    };

    const telemetry = report.telemetry ? repairLegacyTelemetrySnap(report.telemetry) : null;
    const roundLineups = repairRoundLineups(report.roundLineups);
    return changed ? { ...report, rounds, lineups, telemetry, ...(roundLineups ? { roundLineups } : {}) } : report;
  }

  // --- V3_1_1 Full Idempotent Calibration ---
  const workerOrigin = detectWorkerCatalogOrigin(report);
  const needsOldWorkerRemap = workerOrigin === 'old_worker';
  if (needsOldWorkerRemap || (workerOrigin === 'v311_worker' && report.catalogVersion !== 'V3_1_1')) {
    changed = true;
  }

  const pieceBySeatInst = new Map<string, PieceUnit>();

  const calibratePieceV311 = (unit: PieceUnit, seatNo: number): PieceUnit => {
    let rawIdent = unit.identifier;
    if (rawIdent === undefined && needsOldWorkerRemap) {
      if (unit.chessId && Object.hasOwn(CHESS_CATALOG.v31OldIdentByChessId, unit.chessId)) {
        rawIdent = CHESS_CATALOG.v31OldIdentByChessId[unit.chessId];
      } else if (!unit.chessId) {
        const pieceM = /^piece_(\d+)$/.exec(unit.charId);
        if (pieceM) rawIdent = Number(pieceM[1]);
        else if (unit.tier === 0 && unit.charId === 'char_311_mudrok') rawIdent = 311;
      }
    }

    if (rawIdent !== undefined) {
      const entry = CHESS_CATALOG.chess[String(rawIdent)];
      if (entry) {
        const [vChessId, vCharId, vName, vTier, vGolden] = entry;
        if (vCharId) {
          if (unit.chessId !== vChessId || unit.charId !== vCharId || unit.name !== vName || unit.tier !== vTier || unit.isGolden !== vGolden || unit.identifier !== rawIdent) {
            changed = true;
            return { ...unit, identifier: rawIdent, chessId: vChessId, charId: vCharId, name: vName, tier: vTier, isGolden: vGolden };
          }
          return unit;
        }
        const base = stripChessGrade(vChessId).toLowerCase();
        const resolved = lookup(seatNo, base);
        const nextCharId = resolved ? resolved.charId : '';
        const nextName = resolved ? resolved.name : (formatDiyPlaceholder(vChessId) || unit.name);
        if (unit.chessId !== vChessId || unit.charId !== nextCharId || unit.name !== nextName || unit.tier !== vTier || unit.isGolden !== vGolden || unit.identifier !== rawIdent) {
          changed = true;
          return { ...unit, identifier: rawIdent, chessId: vChessId, charId: nextCharId, name: nextName, tier: vTier, isGolden: vGolden };
        }
        return unit;
      }
    }

    // Also try resolving existing DIY chessId even when identifier wasn't in shifted range
    const base = extractUnresolvedDiyBase(unit.chessId || unit.charId, unit.name);
    if (base) {
      const resolved = lookup(seatNo, base);
      if (resolved && (!unit.charId || isPlaceholderOperatorName(unit.name) || unit.charId !== resolved.charId || unit.name !== resolved.name)) {
        changed = true;
        return { ...unit, charId: resolved.charId, name: resolved.name };
      }
      if (!resolved) {
        const collided = unit.identifier !== undefined && extractCharNumber(unit.charId) === unit.identifier;
        const placeholder = formatDiyPlaceholder(unit.chessId || base);
        if (placeholder && (collided || !unit.charId || isPlaceholderOperatorName(unit.name))) {
          if (unit.charId !== '' || unit.name !== placeholder) {
            changed = true;
            return { ...unit, charId: '', name: placeholder };
          }
        }
      }
    }
    return unit;
  };

  for (const s of REPORT_SEATS) {
    const lu = lineups[s];
    if (!lu) continue;
    let luChanged = false;
    const deployed = lu.deployed.map(u => {
      const next = calibratePieceV311(u, s);
      if (next !== u) luChanged = true;
      if (next.instId > 0) pieceBySeatInst.set(`${s}:${next.instId}`, next);
      return next;
    });
    const bench = lu.bench.map(u => {
      const next = calibratePieceV311(u, s);
      if (next !== u) luChanged = true;
      if (next.instId > 0) pieceBySeatInst.set(`${s}:${next.instId}`, next);
      return next;
    });
    const equips = lu.equips.length
      ? lu.equips.map((eq): EquipUnit => {
          if (!(eq.identifier > 0)) return eq;
          const trap = CHESS_CATALOG.traps[String(eq.identifier)];
          if (!trap) return eq;
          const [vTrapId, vName] = trap;
          if (!needsOldWorkerRemap && eq.trapId && eq.trapId === vTrapId) return eq;
          const meta = CHESS_CATALOG.trapMeta[String(eq.identifier)];
          const nextChessId = meta ? meta[0] : eq.chessId;
          const nextTier = meta ? meta[1] : eq.tier;
          const nextGolden = meta ? meta[2] : eq.isGolden;
          const nextItemType = meta ? meta[3] : eq.itemType;
          const nextGiveBondId = meta ? meta[4] : (eq.giveBondId ?? '');
          if (
            eq.trapId === vTrapId
            && eq.name === vName
            && eq.chessId === nextChessId
            && eq.tier === nextTier
            && eq.isGolden === nextGolden
            && eq.itemType === nextItemType
            && (eq.giveBondId ?? '') === nextGiveBondId
          ) {
            return eq;
          }
          luChanged = true;
          changed = true;
          const { giveBondId: _prevGiveBond, ...eqBase } = eq;
          return {
            ...eqBase,
            trapId: vTrapId,
            name: vName,
            chessId: nextChessId,
            tier: nextTier,
            isGolden: nextGolden,
            itemType: nextItemType,
            ...(nextGiveBondId ? { giveBondId: nextGiveBondId } : {}),
          };
        })
      : lu.equips;
    const shopGoods = lu.shopGoods.length
      ? lu.shopGoods.map((g): ShopGood => {
          if (!needsOldWorkerRemap) {
            if (g.kind !== 'operator') return g;
            if (g.identifier !== undefined) {
              const entry = CHESS_CATALOG.chess[String(g.identifier)];
              if (entry && !entry[1]) {
                const [vChessId] = entry;
                const resolved = lookup(s, stripChessGrade(vChessId).toLowerCase());
                if (resolved && (g.charId !== resolved.charId || g.name !== resolved.name)) {
                  luChanged = true;
                  changed = true;
                  return { ...g, charId: resolved.charId, name: resolved.name };
                }
              }
            }
            if (!g.charId || isPlaceholderOperatorName(g.name)) {
              const base = extractUnresolvedDiyBase(g.chessId || g.charId || '', g.name);
              if (base) {
                const resolved = lookup(s, base);
                if (resolved && (g.charId !== resolved.charId || g.name !== resolved.name)) {
                  luChanged = true;
                  changed = true;
                  return { ...g, charId: resolved.charId, name: resolved.name };
                }
              }
            }
            return g;
          }
          if (g.kind === 'equip') {
            const rawId = g.identifier !== undefined
              ? g.identifier
              : (g.chessId ? CHESS_CATALOG.v31OldTrapIdentByChessId[g.chessId] : undefined);
            if (rawId === undefined) return g;
            const trap = CHESS_CATALOG.traps[String(rawId)];
            if (!trap) return g;
            const [vTrapId, vName] = trap;
            const meta = CHESS_CATALOG.trapMeta[String(rawId)];
            const vChessId = meta ? meta[0] : g.chessId;
            const vTier = meta ? meta[1] : g.tier;
            const vGolden = meta ? meta[2] : g.isGolden;
            const vItemType = meta ? meta[3] : g.itemType;
            const vGiveBondId = meta ? meta[4] : (g.giveBondId ?? '');
            const nextGolden = g.isGolden !== undefined ? vGolden : undefined;
            const nextItemType = g.itemType !== undefined ? vItemType : undefined;
            const nextGiveBondId = g.giveBondId !== undefined || vGiveBondId ? vGiveBondId : undefined;
            if (
              g.trapId !== vTrapId
              || g.chessId !== vChessId
              || g.name !== vName
              || g.tier !== vTier
              || (nextGolden !== undefined && g.isGolden !== nextGolden)
              || (nextItemType !== undefined && g.itemType !== nextItemType)
              || (nextGiveBondId !== undefined && (g.giveBondId ?? '') !== nextGiveBondId)
            ) {
              luChanged = true;
              changed = true;
              const { giveBondId: _prevGiveBond, ...gBase } = g;
              return {
                ...gBase,
                trapId: vTrapId,
                chessId: vChessId,
                name: vName,
                tier: vTier,
                ...(nextGolden !== undefined ? { isGolden: nextGolden } : {}),
                ...(nextItemType !== undefined ? { itemType: nextItemType } : {}),
                ...(nextGiveBondId ? { giveBondId: nextGiveBondId } : {}),
              };
            }
            return g;
          }
          if (g.kind !== 'operator') return g;
          const rawId = g.identifier !== undefined
            ? g.identifier
            : (g.chessId ? CHESS_CATALOG.v31OldIdentByChessId[g.chessId] : undefined);
          if (rawId === undefined) return g;
          const entry = CHESS_CATALOG.chess[String(rawId)];
          if (!entry) return g;
          const [vChessId, vCharId, vName, vTier, vGolden] = entry;
          const nextGolden = g.isGolden !== undefined ? vGolden : undefined;
          if (!vCharId) {
            const resolved = lookup(s, stripChessGrade(vChessId).toLowerCase());
            const nextName = resolved ? resolved.name : (formatDiyPlaceholder(vChessId) || g.name);
            const nextCharId = resolved ? resolved.charId : undefined;
            if (
              g.chessId !== vChessId
              || g.name !== nextName
              || g.tier !== vTier
              || g.charId !== nextCharId
              || (nextGolden !== undefined && g.isGolden !== nextGolden)
            ) {
              luChanged = true;
              changed = true;
              const { charId: _stale, ...gBase } = g;
              return {
                ...gBase,
                chessId: vChessId,
                ...(nextCharId ? { charId: nextCharId } : {}),
                name: nextName,
                tier: vTier,
                ...(nextGolden !== undefined ? { isGolden: nextGolden } : {}),
              };
            }
            return g;
          }
          if (
            g.chessId !== vChessId
            || g.charId !== vCharId
            || g.name !== vName
            || g.tier !== vTier
            || (nextGolden !== undefined && g.isGolden !== nextGolden)
          ) {
            luChanged = true;
            changed = true;
            return {
              ...g,
              chessId: vChessId,
              charId: vCharId,
              name: vName,
              tier: vTier,
              ...(nextGolden !== undefined ? { isGolden: nextGolden } : {}),
            };
          }
          return g;
        })
      : lu.shopGoods;
    if (luChanged) lineups[s] = { ...lu, deployed, bench, equips, shopGoods };
  }

  // Track exact remappings from pre-calibration -> post-calibration hits for telemetry sync
  const globalRemapBySeatKey = new Map<string, { charId: string; name: string }>();
  const roundRemapBySeatKey = new Map<number, Map<string, { charId: string; name: string }>>();

  const recordHitRemap = (roundNo: number, seatNo: number, prevHit: BossHit, nextHit: BossHit, fallbackIdent: number) => {
    const newCharId = nextHit.charId ?? '';
    const newName = nextHit.operatorName ?? '';
    if (!newName && !newCharId) return;
    const prevKeys = [
      prevHit.charId || '',
      `slot_${fallbackIdent}`,
      prevHit.operatorName ? `name:${prevHit.operatorName}` : '',
    ].filter(Boolean);
    let rMap = roundRemapBySeatKey.get(roundNo);
    if (!rMap) {
      rMap = new Map();
      roundRemapBySeatKey.set(roundNo, rMap);
    }
    const val = { charId: newCharId || `slot_${fallbackIdent}`, name: newName };
    for (const k of prevKeys) {
      rMap.set(`${seatNo}:${k}`, val);
      globalRemapBySeatKey.set(`${seatNo}:${k}`, val);
    }
  };

  const calibrateOfficialHitV311 = (hit: BossHit): BossHit => {
    if (hit.identifier < 0) return hit;
    const entry = CHESS_CATALOG.chess[String(hit.identifier)];
    if (entry) {
      const [vChessId, vCharId, vName] = entry;
      if (vCharId) {
        if (needsOldWorkerRemap || isPlaceholderOperatorName(hit.operatorName ?? '') || hit.charId !== vCharId || hit.operatorName !== vName) {
          changed = true;
          return { ...hit, charId: vCharId, operatorName: vName };
        }
        return hit;
      }
      const base = stripChessGrade(vChessId).toLowerCase();
      const resolved = lookup(hit.seat, base);
      if (resolved) {
        if (hit.charId !== resolved.charId || hit.operatorName !== resolved.name) {
          changed = true;
          return { ...hit, charId: resolved.charId, operatorName: resolved.name };
        }
        return hit;
      }
      const collided = Boolean(hit.charId && extractCharNumber(hit.charId) === hit.identifier);
      const placeholder = formatDiyPlaceholder(vChessId);
      if (needsOldWorkerRemap || collided || isPlaceholderOperatorName(hit.operatorName ?? '') || !hit.operatorName) {
        if ((hit.charId ?? '') !== '' || hit.operatorName !== placeholder) {
          changed = true;
          return { ...hit, charId: '', operatorName: placeholder };
        }
      }
      return hit;
    }

    const trap = CHESS_CATALOG.traps[String(hit.identifier)];
    if (trap) {
      const [trapId, trapName] = trap;
      const collided = Boolean(hit.charId && extractCharNumber(hit.charId) === hit.identifier);
      if (needsOldWorkerRemap || collided || isPlaceholderOperatorName(hit.operatorName ?? '') || hit.charId !== trapId || hit.operatorName !== trapName) {
        changed = true;
        return { ...hit, charId: trapId, operatorName: trapName };
      }
    }
    return hit;
  };

  const rounds = report.rounds.map(r => {
    let rowChanged = false;
    const bossOfficial = r.bossOfficial.map(h => {
      const next = calibrateOfficialHitV311(h);
      if (next !== h) {
        rowChanged = true;
        recordHitRemap(r.number, h.seat, h, next, h.identifier);
      }
      return next;
    });
    const bossUplinkRows = r.bossUplinkRows.map(h => {
      if (h.identifier < 0) {
        if (!h.charId || !h.operatorName) {
          rowChanged = true;
          changed = true;
          return { ...h, charId: h.charId || '__env__', operatorName: h.operatorName || '灼燃/策略效果' };
        }
        return h;
      }
      const unit = pieceBySeatInst.get(`${h.seat}:${h.identifier}`);
      if (!unit) return h;
      const shouldUpdate = unit.charId
        ? (needsOldWorkerRemap || isPlaceholderOperatorName(h.operatorName ?? '') || h.charId !== unit.charId || h.operatorName !== unit.name)
        : (needsOldWorkerRemap || isPlaceholderOperatorName(h.operatorName ?? '') || (Boolean(h.charId) && unit.identifier !== undefined && extractCharNumber(h.charId ?? '') === unit.identifier));
      if (!shouldUpdate) return h;
      const next: BossHit = unit.charId
        ? { ...h, charId: unit.charId, operatorName: unit.name }
        : { ...h, charId: '', operatorName: unit.name };
      if (next.charId !== h.charId || next.operatorName !== h.operatorName) {
        rowChanged = true;
        changed = true;
        recordHitRemap(r.number, h.seat, h, next, h.identifier);
        return next;
      }
      return h;
    });
    return rowChanged ? { ...r, bossOfficial, bossUplinkRows } : r;
  });

  const remapOperator = (op: OperatorTelemetry, map: Map<string, { charId: string; name: string }>): OperatorTelemetry => {
    const seatNo = op.seat ?? 0;
    const target = (seatNo ? map.get(`${seatNo}:${op.charId}`) ?? map.get(`${seatNo}:name:${op.name}`) : undefined);
    if (target && (op.charId !== target.charId || op.name !== target.name)) {
      changed = true;
      return { ...op, charId: target.charId, name: target.name };
    }
    const slotMatch = /^slot_(\d+)$/.exec(op.charId);
    if (slotMatch) {
      const ident = Number(slotMatch[1]);
      const entry = CHESS_CATALOG.chess[String(ident)];
      if (entry) {
        const [vChessId, vCharId, vName] = entry;
        if (vCharId && (op.charId !== vCharId || op.name !== vName)) {
          changed = true;
          return { ...op, charId: vCharId, name: vName };
        }
        const resolved = lookup(op.seat, stripChessGrade(vChessId).toLowerCase());
        const nextCharId = resolved ? resolved.charId : op.charId;
        const nextName = resolved ? resolved.name : (formatDiyPlaceholder(vChessId) || op.name);
        if (op.charId !== nextCharId || op.name !== nextName) {
          changed = true;
          return { ...op, charId: nextCharId, name: nextName };
        }
      }
    }
    return op;
  };

  const calibrateTelemetrySnapV311 = (snap: CombatTelemetrySnapshot, roundMap?: Map<string, { charId: string; name: string }>): CombatTelemetrySnapshot => {
    if (snap.source !== 'protocol_wire' && !roundMap?.size && !globalRemapBySeatKey.size) return snap;
    let snapChanged = false;
    const activeMap = roundMap ?? globalRemapBySeatKey;
    const operators = snap.operators.map(op => {
      const next = remapOperator(op, activeMap);
      if (next !== op) snapChanged = true;
      return next;
    });
    const nextRounds: Record<number, CombatTelemetrySnapshot> = {};
    let roundsChanged = false;
    for (const [k, sub] of Object.entries(snap.rounds)) {
      const rNo = Number(k);
      const nextSub = calibrateTelemetrySnapV311(sub, roundRemapBySeatKey.get(rNo) ?? globalRemapBySeatKey);
      if (nextSub !== sub) roundsChanged = true;
      nextRounds[rNo] = nextSub;
    }
    return snapChanged || roundsChanged ? { ...snap, operators, rounds: nextRounds } : snap;
  };

  const telemetry = report.telemetry ? calibrateTelemetrySnapV311(report.telemetry) : null;
  const roundLineups = repairRoundLineups(report.roundLineups);
  if (!changed) return report;
  const nextCatalogVersion = workerOrigin === 'unknown' ? report.catalogVersion : 'V3_1_1';
  return {
    ...report,
    ...(nextCatalogVersion ? { catalogVersion: nextCatalogVersion } : {}),
    rounds,
    lineups,
    telemetry,
    ...(roundLineups ? { roundLineups } : {}),
  };
}

export const calibrateBattleReport = repairReportDiyOperators;

export const ownRoundLeaks = (row: BattleRound, report: BattleReport) =>
  row.selfLeaks ?? (report.self === null ? undefined : row.leaks[report.self]);

export function ownLeakKinds(row: BattleRound, report: BattleReport): EnemyOutcome[] {
  const total = ownRoundLeaks(row, report);
  if (!total) return [];
  const self = report.self;
  const agrees = self !== null && (row.selfLeaks === null || row.leaks[self] === undefined || row.leaks[self] === row.selfLeaks);
  const fromWave = () => agrees && !row.bossGroups ? row.rows.filter(wave => wave.seat === self).flatMap(wave =>
    wave.enemies.flatMap(enemy => enemy.id && enemy.leaked ? [{ id: enemy.id, name: enemy.name,
      count: enemy.leaked, unitPower: enemy.power }] : [])) : [];
  const known = row.selfLeakEnemies?.length ? row.selfLeakEnemies : fromWave();
  return known.reduce((count, enemy) => count + enemy.count, 0) <= total ? groupEnemyOutcomes(known) : [];
}

export function confirmedCurrent(report?: BattleReport) {
  return report?.current && report.current >= (report.rounds.at(-1)?.number ?? 0) ? report.current : null;
}

export function resolvePreviewRound(report: BattleReport | undefined, selected: PreviewRoundFilter): ReportRoundFilter {
  if (selected !== 'follow') return selected;
  const current = confirmedCurrent(report);
  if (current) return current;
  const lastObserved = report?.rounds.at(-1)?.number ?? 0;
  const nextForecast = report?.preview.reduce<number | undefined>((nearest, row) =>
    row.round > lastObserved && (nearest === undefined || row.round < nearest) ? row.round : nearest, undefined);
  return (nextForecast ?? lastObserved) || 'all';
}

export function visibleSpawnRows(report: BattleReport | undefined, kind: Spawn['kind'], filterRound: string, query: string) {
  const keyword = query.trim().toLowerCase();
  let rows = report?.preview.filter(item => item.kind === kind && (!filterRound || item.round === Number(filterRound))
    && (!keyword || item.name.toLowerCase().includes(keyword) || item.id.toLowerCase().includes(keyword))) ?? [];
  if (kind === 'battle') {
    // Once the seat column is hidden, identical batches from different routes are shown as a recorded total.
    const totals = new Map<string, Spawn>();
    for (const row of rows) {
      const key = `${row.round}:${row.action}:${row.id}`;
      const saved = totals.get(key);
      if (!saved) totals.set(key, { ...row });
      else if (row.count !== null) saved.count = (saved.count ?? 0) + row.count;
    }
    rows = [...totals.values()];
  }
  const group = (row: Spawn) => row.boss ? 3 : row.action === null ? 2 : row.action < 0 ? 1 : 0;
  return rows.sort((a, b) => a.round - b.round || group(a) - group(b) || (a.action ?? 0) - (b.action ?? 0));
}

export function reportProgress(report: BattleReport | undefined, live: boolean) {
  const latest = report?.rounds.at(-1);
  const number = Math.max(report?.current ?? 0, latest?.number ?? 0) || undefined;
  const label = !number ? (live ? '等待本局记录' : '等待回合记录')
    : !live ? `记录至 R${number}`
    : latest?.number === number && latest.phase === 'end' ? `已结束 · R${number}`
    : report?.current === number ? `最近确认 R${number}` : `最近记录 R${number} · 当前回合未确认`;
  return { number, label };
}

const hasValues = (values: Record<number, number> | undefined | null) => Boolean(values && Object.keys(values).length > 0);
const hasServerTotals = (row: BattleRound) => hasValues(row.bossDamage) || hasValues(row.bossPercent);
const hasUplink = (row: BattleRound) => hasValues(row.bossUplink) || (row.bossUplinkRows?.length ?? 0) > 0;

export function hasBossDamage(row: BattleRound | undefined) {
  return !!row && (
    hasServerTotals(row)
    || hasUplink(row)
    || (row.bossOfficial?.length ?? 0) > 0
    || (row.bossDealtHp !== null && row.bossDealtHp !== undefined && row.bossDealtHp > 0)
  );
}

function resolveBossTotals(source: BattleRound, official: BossHit[]) {
  if (source.bossOfficial === official || !official.length) return source;
  const ranked = official.filter(hit => hit.damage > 0);
  if (!ranked.length) return source;
  // 跨快照时沿用分析器的规则：正数榜单可推翻全零快照；混合快照只撤回同席位的零。
  const anyDamage = Object.values(source.bossDamage).some(value => value > 0);
  const revoked = REPORT_SEATS.filter(seat => source.bossDamage[seat] === 0 && (!anyDamage || ranked.some(hit => hit.seat === seat)));
  if (!revoked.length) return source;
  const bossDamage = { ...source.bossDamage }, bossPercent = { ...source.bossPercent };
  for (const seat of revoked) {
    delete bossDamage[seat];
    if (bossPercent[seat] === 0) delete bossPercent[seat];
  }
  return { bossDamage, bossPercent, bossStatus: hasValues(bossDamage) ? source.bossStatus : 'unknown' };
}

function mergeBossGroupSeats(
  oldList: BossGroupSeatInfo[] | undefined,
  newList: BossGroupSeatInfo[] | undefined,
): BossGroupSeatInfo[] {
  const prev = Array.isArray(oldList) ? oldList : [];
  const next = Array.isArray(newList) ? newList : [];
  if (!prev.length) return next;
  if (!next.length) return prev;
  const byGroup = new Map<number, BossGroupSeatInfo>();
  for (const g of prev) {
    byGroup.set(g.group, g);
  }
  let differsFromNext = prev.some(g => !next.some(n => n.group === g.group));
  for (const g of next) {
    const oldG = byGroup.get(g.group);
    if (!oldG) {
      byGroup.set(g.group, g);
      continue;
    }
    const seats = g.seats.length > 0 ? g.seats : oldG.seats;
    const players = g.seats.length > 0 ? Math.max(g.players, g.seats.length) : (oldG.players || g.players);
    const coverage = g.coverage !== null && g.coverage !== undefined ? g.coverage : oldG.coverage;
    if (seats !== g.seats || players !== g.players || coverage !== g.coverage) {
      differsFromNext = true;
      byGroup.set(g.group, { group: g.group, players, seats, coverage });
    } else {
      byGroup.set(g.group, g);
    }
  }
  if (!differsFromNext) return next;
  return [...byGroup.values()].sort((a, b) => a.group - b.group);
}

export function mergeBossRound(old: BattleRound, row: BattleRound, defeated = false): BattleRound {
  const official = !row.bossOfficial.length && old.bossOfficial.length ? old.bossOfficial : row.bossOfficial;
  const totals = resolveBossTotals(!hasServerTotals(row) && hasServerTotals(old) ? old : row, official);
  const uplink = !hasUplink(row) && hasUplink(old) ? old : row;
  const keepConfirmation = confirmedBossBasis in old && !(confirmedBossBasis in row);
  const inferred = !(confirmedBossBasis in row) && !keepConfirmation && (row.bossRoundInferred || old.bossRoundInferred);
  const ended = row.bossEnded || old.bossEnded, hp = row.bossHp ?? old.bossHp;
  const oldLiveHp = old.bossLiveHp ?? null;
  const newLiveHp = row.bossLiveHp ?? null;
  const bossLiveHp = defeated || newLiveHp === 0 || oldLiveHp === 0
    ? 0
    : newLiveHp !== null && oldLiveHp !== null
      ? Math.min(oldLiveHp, newLiveHp)
      : (newLiveHp ?? oldLiveHp);
  const oldDealtHp = old.bossDealtHp ?? null;
  const newDealtHp = row.bossDealtHp ?? null;
  const bossDealtHp = newDealtHp !== null && oldDealtHp !== null
    ? Math.max(oldDealtHp, newDealtHp)
    : (newDealtHp ?? oldDealtHp);
  const bossCountdownSec = row.bossCountdownSec ?? old.bossCountdownSec ?? null;
  const oldCleared = old.bossClearedEnemies ?? null;
  const newCleared = row.bossClearedEnemies ?? null;
  const bossClearedEnemies = newCleared !== null && oldCleared !== null
    ? Math.max(oldCleared, newCleared)
    : (newCleared ?? oldCleared);
  const bossGroupSeats = mergeBossGroupSeats(old.bossGroupSeats, row.bossGroupSeats);
  const selfKillsByOperator = row.selfKillsByOperator?.length
    ? row.selfKillsByOperator
    : old.selfKillsByOperator;
  const assistKillsByOperator = row.assistKillsByOperator?.length
    ? row.assistKillsByOperator
    : old.assistKillsByOperator;
  if (
    totals === row
    && uplink === row
    && official === row.bossOfficial
    && !keepConfirmation
    && inferred === row.bossRoundInferred
    && ended === row.bossEnded
    && hp === row.bossHp
    && bossLiveHp === (row.bossLiveHp ?? null)
    && bossDealtHp === (row.bossDealtHp ?? null)
    && bossCountdownSec === (row.bossCountdownSec ?? null)
    && bossClearedEnemies === (row.bossClearedEnemies ?? null)
    && bossGroupSeats === row.bossGroupSeats
    && selfKillsByOperator === row.selfKillsByOperator
    && assistKillsByOperator === row.assistKillsByOperator
  ) {
    return row;
  }
  return {
    ...row,
    ...(keepConfirmation ? confirmedBossRound : {}),
    bossDamage: totals.bossDamage,
    bossPercent: totals.bossPercent,
    bossStatus: totals.bossStatus,
    bossUplink: uplink.bossUplink,
    bossUplinkRows: uplink.bossUplinkRows,
    bossOfficial: official,
    bossRoundInferred: inferred,
    bossEnded: ended,
    bossHp: hp,
    bossLiveHp,
    bossDealtHp,
    bossCountdownSec,
    bossClearedEnemies,
    bossGroupSeats,
    ...(selfKillsByOperator?.length ? { selfKillsByOperator } : {}),
    ...(assistKillsByOperator?.length ? { assistKillsByOperator } : {}),
  };
}

export function modeBossRounds(mode: string): number[] {
  if (mode === 'mode_single_funny') return [9];
  if (mode === 'mode_training_2') return [4];
  if (mode === 'mode_multi_funny' || /^mode_single_[1-4]$/.test(mode)) return [14];
  return [14, 15];
}

export function reportBossRounds(report: BattleReport | undefined): number[] {
  if (!report) return [14, 15];
  if (report.bossRounds.length) return report.bossRounds;
  return [14, 15];
}

export function isHiddenBossRound(report: BattleReport | undefined, roundNo: number): boolean {
  if (roundNo === 15) return true;
  const list = reportBossRounds(report);
  return list.length >= 2 && list.indexOf(roundNo) > 0;
}

export function defaultBossRound(report: BattleReport | undefined): number {
  const candidates = reportBossRounds(report);
  // Prefer the latest Boss round that actually has recorded damage
  for (let i = candidates.length - 1; i >= 0; i--) {
    const r = candidates[i];
    if (hasBossDamage(report?.rounds.find(row => row.number === r))) return r;
  }
  // Next prefer a Boss round currently fighting, ended, or matching current round
  for (let i = candidates.length - 1; i >= 0; i--) {
    const r = candidates[i];
    const row = report?.rounds.find(item => item.number === r);
    if (row?.bossEnded || row?.phase === 'boss' || report?.current === r) return r;
  }
  return candidates[0] ?? 14;
}

interface Metric { value: number; quality?: 'partial' | 'estimated' | 'minimum' }

function directLeakPower(data: BattleRound): Metric | undefined {
  if (data.selfLeaks === null || data.selfLeakEnemies === null) return;
  if (data.selfLeaks === 0) return { value: 0 };
  const typed = data.selfLeakEnemies.reduce((sum, enemy) => sum + enemy.count, 0);
  if (typed > data.selfLeaks) return;
  const priced = data.selfLeakEnemies.filter(enemy => enemy.unitPower !== null);
  if (!priced.length) return;
  return { value: priced.reduce((sum, enemy) => sum + enemy.count * enemy.unitPower!, 0),
    quality: priced.reduce((sum, enemy) => sum + enemy.count, 0) < data.selfLeaks ? 'partial' : undefined };
}

export function ownLeakPower(data: BattleRound, report: BattleReport) {
  return report.self === null ? directLeakPower(data) : roundMetrics(data, report.self, report.self)[3];
}

/** 不改写协防原表：只对同一席位、同一回合应用明确的本路结算上限。 */
export function seatOutcomeCounts(data: BattleRound, id: number, self: number | null) {
  const local = id === self ? data.selfLeaks : null;
  const escaped = Math.min(data.uncoveredLeaks[id] ?? 0, local ?? Infinity);
  const assisted = data.assistPairs.reduce((sum, pair) => sum + (pair.owner === id && pair.killer !== id ? pair.count : 0), 0);
  return { escaped, covered: Math.min(assisted, (local ?? Infinity) - escaped) };
}

export function roundUncoveredTotal(data: BattleRound, self: number | null) {
  return REPORT_SEATS.reduce((sum, id) => sum + seatOutcomeCounts(data, id, self).escaped, 0);
}

function fallbackLeakMetric(data: BattleRound, id: number): Metric | undefined {
  // 普通扣血、预告或剩余敌人数均不是漏怪记录。只有跳过协防的扣血可用于旧口径估算。
  const skipped = data.skippedCosts[id], minimum = data.leakMinimums[id];
  if (minimum > 0 && (skipped === undefined || minimum >= Math.min(skipped, 10))) return { value: minimum, quality: 'minimum' };
  if (skipped === undefined) return;
  return skipped === 0 ? { value: 0 } : { value: Math.min(skipped, 10), quality: skipped >= 10 ? 'minimum' : 'estimated' };
}

export function roundMetrics(data: BattleRound | undefined, id: number, self?: number | null): (Metric | undefined)[] {
  if (!data) return [undefined, undefined, undefined, undefined];
  const own = self === id ? data.selfLeaks : null;
  const leaks = own ?? data.leaks[id], assists = data.assists[id], hp = data.hpCosts[id];
  const conflicting = own !== null && data.leaks[id] !== undefined && own !== data.leaks[id];
  const rows = data.bossGroups ? [] : data.rows.filter(row => row.seat === id);
  const confirmed = data.waveConfirmed.includes(id);
  const missingLeaks = leaks !== undefined && leaks > rows.reduce((sum, row) => sum + (row.leaked ?? 0), 0);
  const unpriced = missingLeaks || rows.some(row => row.unpriced > 0 || (row.leaked && row.power === null));
  const priced = rows.filter(row => row.power !== null);
  const power = priced.length ? priced.reduce((sum, row) => sum + (row.power ?? 0), 0) : confirmed || leaks === 0 ? 0 : null;
  return [
    leaks !== undefined ? { value: leaks, quality: own !== null || data.leaksStatus === 'reported' ? undefined
      : data.leakMinimums[id] !== undefined ? 'minimum' : 'partial' }
      : fallbackLeakMetric(data, id),
    assists === undefined ? undefined : { value: assists, quality: data.assistsPartial ? 'partial' : undefined },
    hp === undefined ? undefined : { value: hp },
    (own !== null ? directLeakPower(data) : undefined) ?? (data.bossGroups || conflicting || power === null || (power === 0 && unpriced) ? undefined
      : { value: power, quality: unpriced || (power > 0 && !confirmed) ? 'partial' : undefined }),
  ];
}

export function waveOwner(player: number | null, bossGroups: boolean) {
  return player === null ? '公共编排' : bossGroups ? `战区 ${player}` : `${player} 号`;
}

export function reportLeader(report: BattleReport, round: number) {
  const data = report.rounds.find(row => row.number === round);
  const hidden = isHiddenBossRound(report, round);
  const known = (id: string) => bossEncounter(id, hidden);
  // R15 的计划有时沿用 R14 普通领袖。只认该回合有效的模板。
  const plan = known(data?.bossPlanId ?? '');
  if (plan) return plan;
  const configured = known(hidden ? report.hiddenBoss : report.boss);
  const candidatesFor = (ids: string[]) => [...new Set(ids.flatMap(id => known(id) ?? []))];
  const recorded = candidatesFor((data?.rows ?? []).filter(row => row.seat !== null)
    .flatMap(row => row.enemies.map(enemy => enemy.id)));
  const candidates = recorded.length ? recorded
    : candidatesFor(report.preview.filter(row => row.round === round && row.kind === 'plan').map(row => row.id));
  return candidates.find(item => item === configured)
    ?? (candidates.length === 1 ? candidates[0] : candidates.length === 0 ? configured ?? null : null);
}
