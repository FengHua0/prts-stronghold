// 青逝痕 Tenkinoko 制作
// Zero-PII anonymized preparation-step trace builder, stratified sampler,
// bounded localStorage queue (<= 8 items / <= 1.8 MiB), and idle-scheduled gzip batch uploader.

import { CURRENT_SEQUENCE_ID, resolveCompSequence } from '../data/seasonMeta';
import type { MobileCaptureState } from '../mobile/MobileCapturePanel';
import {
  PlazaApiError,
  submitAnonymousAiTraces,
  type AnonymousAiTraceSubmitResponse,
  type SubmitAnonymousAiTracesOptions,
} from '../shared/plazaApi';
import {
  MAX_PREP_TRACE_FRAMES,
  readPrepTraceFrames,
  type BattleReport,
  type PrepTraceFrame,
} from './battleReportData';
import type { ReportRecord } from './battleReports';
import {
  getOrCreateSoloDeviceSalt,
  isMetaTelemetryEnabled,
  isValidMetaModeForPlayType,
  sha256Hex32,
} from './metaTelemetryReporter';

export const AI_TRACE_ENABLED_STORAGE_KEY = 'prts:ai-trace-enabled:v1';
export const AI_TRACE_QUEUE_STORAGE_KEY = 'prts:ai-trace-queue:v1';
export const AI_TRACE_DEDUPE_STORAGE_KEY = 'prts:ai-trace-dedupe:v1';
export const AI_TRACE_LAST_FLUSH_STORAGE_KEY = 'prts:ai-trace-last-flush:v1';

export const AI_TRACE_MAX_FRAMES = MAX_PREP_TRACE_FRAMES; // 800
export const AI_TRACE_MIN_FRAMES = 3;
export const AI_TRACE_MIN_ROUND = 6;
export const AI_TRACE_MAX_ROUND = 15;
export const AI_TRACE_QUEUE_MAX_ITEMS = 8;
export const AI_TRACE_QUEUE_MAX_BYTES = Math.floor(1.8 * 1024 * 1024); // 1.8 MiB
export const AI_TRACE_FLUSH_COUNT_THRESHOLD = 5;
export const AI_TRACE_FLUSH_BYTES_THRESHOLD = 900 * 1024; // 900 KiB
export const AI_TRACE_BATCH_MAX_ITEMS = 5;
export const AI_TRACE_BATCH_MAX_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MiB
export const AI_TRACE_OLDEST_FLUSH_MS = 6 * 60 * 60 * 1000; // 6 hours
export const AI_TRACE_SETTLE_FLUSH_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
export const AI_TRACE_MAX_ATTEMPTS = 2;
export const AI_TRACE_MAX_DEDUPE_IDS = 400;

export const TELEMETRY_PRIVACY_DESCRIPTION =
  '开启后会在对局结束时上传完全脱敏的对局统计与备战流程摘要（绝不含玩家昵称、游戏账号、UID 或任何聊天内容），用于完善全服环境周报与后续智能推荐，随时可一键关闭。';

const EXCLUDED_TRACE_MODES = new Set(['mode_training_2', 'mode_solo_stage']);
const HIGH_VALUE_TRACE_MODES = new Set([
  'mode_multi_abyss',
  'mode_multi_hard',
  'mode_single_15',
  'mode_single_16',
  'mode_single_17',
  'mode_single_18',
  'mode_single_19',
  'mode_single_20',
]);

export type TraceBoardUnitTuple = [string | number, number, number, number, Array<string | number>];

export interface TraceRoundSummaryV1 {
  r: number;
  hp?: Record<string, number>;
  leaks?: Record<string, number>;
  bossDmg?: Record<string, number>;
  boards?: Record<string, TraceBoardUnitTuple[]>;
  bonds?: Record<string, Array<[string, number, number]>>;
}

export interface TraceRecordV1 {
  v: 1;
  traceId: string;
  catalogVersion: 'seq0' | 'seq1';
  playType: 'ally' | 'solo';
  modeId: string;
  stageId: string;
  bossId: string;
  hiddenBossId: string;
  bannedBonds: string[];
  selfSeat: number;
  strategistId: string;
  maxRound: number;
  clearedR14: boolean;
  clearedR15: boolean;
  prepTraceTruncated?: boolean;
  prepTrace: PrepTraceFrame[];
  rounds: TraceRoundSummaryV1[];
}

export interface QueuedAiTraceItem {
  id: string;
  addedAt: number;
  attempts: number;
  bytes: number;
  record: TraceRecordV1;
}

export type AiTraceSubmitFn = (
  options: SubmitAnonymousAiTracesOptions,
) => Promise<AnonymousAiTraceSubmitResponse>;

let flushInFlightPromise: Promise<AiTraceFlushSummary> | null = null;

export interface AiTraceFlushSummary {
  sentBatches: number;
  acceptedRecords: number;
  droppedRecords: number;
  remainingQueue: number;
  skippedReason?: 'disabled' | 'empty' | 'not_due' | 'in_flight';
}

export function isAiTraceEnabled(): boolean {
  if (!isMetaTelemetryEnabled()) return false;
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(AI_TRACE_ENABLED_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setAiTraceEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(AI_TRACE_ENABLED_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  try {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(text).byteLength;
    }
  } catch {
    // fallback below
  }
  return text.length * 2;
}

function readDedupeIds(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(AI_TRACE_DEDUPE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x));
  } catch {
    return [];
  }
}

export function hasAiTraceSeen(traceId: string): boolean {
  if (!traceId) return false;
  return readDedupeIds().includes(traceId);
}

export function markAiTraceSeen(traceId: string): void {
  if (!/^[0-9a-f]{32}$/.test(traceId)) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const next = readDedupeIds().filter(id => id !== traceId);
    next.push(traceId);
    const trimmed = next.slice(-AI_TRACE_MAX_DEDUPE_IDS);
    localStorage.setItem(AI_TRACE_DEDUPE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

export function getLastAiTraceFlushAt(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = localStorage.getItem(AI_TRACE_LAST_FLUSH_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
  } catch {
    return 0;
  }
}

function setLastAiTraceFlushAt(ts: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(AI_TRACE_LAST_FLUSH_STORAGE_KEY, String(Math.trunc(ts)));
  } catch {
    // ignore storage errors
  }
}

function normalizeCatalogVersion(raw: string | undefined): 'seq0' | 'seq1' {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'seq0' || clean === 'seq1') return clean;
  if (clean) return resolveCompSequence(clean);
  return CURRENT_SEQUENCE_ID;
}

function inferPlayType(modeId: string): 'ally' | 'solo' | null {
  if (!modeId || EXCLUDED_TRACE_MODES.has(modeId)) return null;
  if (modeId.startsWith('mode_multi_')) return 'ally';
  if (modeId.startsWith('mode_single_')) return 'solo';
  return null;
}

export function isHighValueTraceMatch(
  modeId: string,
  clearedR14: boolean,
  clearedR15: boolean,
): boolean {
  return clearedR14 || clearedR15 || HIGH_VALUE_TRACE_MODES.has(modeId);
}

export function shouldSampleAiTrace(
  traceId: string,
  modeId: string,
  clearedR14: boolean,
  clearedR15: boolean,
): boolean {
  if (!/^[0-9a-f]{32}$/.test(traceId)) return false;
  if (isHighValueTraceMatch(modeId, clearedR14, clearedR15)) return true;
  const bucket = parseInt(traceId.slice(0, 4), 16) % 100;
  return bucket < 25;
}

function sanitizeSeatIntRecord(source: Record<number, number> | Record<string, number> | undefined): Record<string, number> | undefined {
  if (!source) return undefined;
  const out: Record<string, number> = {};
  for (const s of ['1', '2', '3', '4']) {
    const raw = (source as Record<string, unknown>)[s] ?? (source as Record<number, unknown>)[Number(s)];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      out[s] = Math.max(-1e9, Math.min(1e12, Math.trunc(raw)));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// eslint-disable-next-line no-control-regex
const TRACE_CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const MAX_RELATIVE_TIME_MS = 86_400_000;
const MAX_BOARD_UNITS_PER_SEAT = 64;
const MAX_BOARD_EQUIPS_PER_UNIT = 24;
const MAX_BONDS_PER_SEAT = 48;
const MAX_BOND_INT_VALUE = 65_535;
const MAX_PREP_SH_ITEMS = 32;
const MAX_PREP_P_ITEMS = 96;
const MAX_PREP_P_EQUIPS = 24;
const MAX_PREP_EQ_ITEMS = 128;
const MAX_PREP_BD_ITEMS = 48;

function sanitizeTraceString(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(TRACE_CONTROL_CHAR_RE, '').trim().slice(0, maxLen);
}

function sanitizeTraceScalarId(raw: unknown): string | number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= INT32_MIN && raw <= INT32_MAX) {
    return raw;
  }
  const clean = sanitizeTraceString(raw, 48);
  return clean.length > 0 ? clean : null;
}

function clampTraceInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(raw)));
}

export function sanitizePrepTraceForSubmit(frames: PrepTraceFrame[]): PrepTraceFrame[] {
  return frames.slice(0, AI_TRACE_MAX_FRAMES).map((frame, idx) => {
    const cleanFrame: PrepTraceFrame = {
      s: clampTraceInt(frame.s, 1, AI_TRACE_MAX_FRAMES, idx + 1),
      r: clampTraceInt(frame.r, 0, 15, 0),
      t: clampTraceInt(frame.t, 0, MAX_RELATIVE_TIME_MS, 0),
      lv: clampTraceInt(frame.lv, 0, 10, 0),
      c: clampTraceInt(frame.c, -1, 999_999, 0),
      fr: clampTraceInt(frame.fr, 0, 9_999, 0),
      rq: clampTraceInt(frame.rq, 0, 999_999, 0),
      gt: clampTraceInt(frame.gt, -1, 99_999, 0),
      sr: clampTraceInt(frame.sr, -1, 99_999, 0),
      sh: (Array.isArray(frame.sh) ? frame.sh : [])
        .slice(0, MAX_PREP_SH_ITEMS)
        .filter((item): item is [number, number, number, number] => Array.isArray(item) && item.length >= 4)
        .map(item => [
          clampTraceInt(item[0], -1, 255, -1),
          clampTraceInt(item[1], -1, 999, -1),
          clampTraceInt(item[2], INT32_MIN, INT32_MAX, 0),
          item[3] ? 1 : 0,
        ]),
      p: (Array.isArray(frame.p) ? frame.p : [])
        .slice(0, MAX_PREP_P_ITEMS)
        .filter((item): item is [number, number, number, number, number, number[]] => Array.isArray(item) && item.length >= 6)
        .map(item => [
          clampTraceInt(item[0], INT32_MIN, INT32_MAX, 0),
          clampTraceInt(item[1], INT32_MIN, INT32_MAX, 0),
          clampTraceInt(item[2], INT32_MIN, INT32_MAX, -1),
          clampTraceInt(item[3], -1000, 99_999, 0),
          clampTraceInt(item[4], -1000, 99_999, 0),
          (Array.isArray(item[5]) ? item[5] : [])
            .slice(0, MAX_PREP_P_EQUIPS)
            .map(eqId => clampTraceInt(eqId, INT32_MIN, INT32_MAX, 0)),
        ]),
      eq: (Array.isArray(frame.eq) ? frame.eq : [])
        .slice(0, MAX_PREP_EQ_ITEMS)
        .filter((item): item is [number, number] => Array.isArray(item) && item.length >= 2)
        .map(item => [
          clampTraceInt(item[0], INT32_MIN, INT32_MAX, 0),
          clampTraceInt(item[1], INT32_MIN, INT32_MAX, 0),
        ]),
    };

    if (Array.isArray(frame.sk) && frame.sk.length === 5) {
      cleanFrame.sk = [
        clampTraceInt(frame.sk[0], INT32_MIN, INT32_MAX, 0),
        clampTraceInt(frame.sk[1], INT32_MIN, INT32_MAX, 0),
        clampTraceInt(frame.sk[2], INT32_MIN, INT32_MAX, 0),
        clampTraceInt(frame.sk[3], INT32_MIN, INT32_MAX, 0),
        clampTraceInt(frame.sk[4], INT32_MIN, INT32_MAX, 0),
      ];
    }

    if (Array.isArray(frame.bd) && frame.bd.length > 0) {
      const clampedBd: Array<[number, number, number]> = frame.bd
        .slice(0, MAX_PREP_BD_ITEMS)
        .filter((item): item is [number, number, number] => Array.isArray(item) && item.length >= 3)
        .map(item => [
          clampTraceInt(item[0], INT32_MIN, INT32_MAX, 0),
          clampTraceInt(item[1], 0, MAX_BOND_INT_VALUE, 0),
          clampTraceInt(item[2], 0, MAX_BOND_INT_VALUE, 0),
        ]);
      if (clampedBd.length > 0) {
        cleanFrame.bd = clampedBd;
      }
    }

    return cleanFrame;
  });
}

function cleanStringList(items: readonly string[] | undefined, maxLen = 64, maxCount = 48): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = sanitizeTraceString(raw, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.sort().slice(0, maxCount);
}

function buildDesktopRounds(report: BattleReport, maxRound: number): TraceRoundSummaryV1[] {
  const byRound = new Map<number, TraceRoundSummaryV1>();
  for (const r of report.rounds) {
    if (!Number.isInteger(r.number) || r.number < 1 || r.number > maxRound) continue;
    const summary: TraceRoundSummaryV1 = { r: r.number };
    const leaks = sanitizeSeatIntRecord(r.leaks);
    if (leaks) summary.leaks = leaks;
    const bossDmg = sanitizeSeatIntRecord(r.bossDamage);
    if (bossDmg) summary.bossDmg = bossDmg;
    byRound.set(r.number, summary);
  }

  // Attach per-round final board placements & active bonds strictly keyed by seat "1".."4" (zero player names!)
  if (report.roundLineups) {
    for (const [rKey, seatsMap] of Object.entries(report.roundLineups)) {
      const rNo = Number(rKey);
      if (!Number.isInteger(rNo) || rNo < 1 || rNo > maxRound || !seatsMap) continue;
      const boardsBySeat: Record<string, TraceBoardUnitTuple[]> = {};
      const bondsBySeat: Record<string, Array<[string, number, number]>> = {};
      for (const s of [1, 2, 3, 4] as const) {
        const seatLineup = seatsMap[s];
        if (!seatLineup) continue;

        if (Array.isArray(seatLineup.deployed) && seatLineup.deployed.length > 0) {
          const boardTuples: TraceBoardUnitTuple[] = [];
          for (const unit of seatLineup.deployed) {
            if (boardTuples.length >= MAX_BOARD_UNITS_PER_SEAT) break;
            const charId = sanitizeTraceString(unit?.charId, 48);
            if (!charId) continue;
            const position = clampTraceInt(unit.position, INT32_MIN, INT32_MAX, -1);
            const pm0 = clampTraceInt(unit.posMeta?.[0], -1000, 99999, 0);
            const pm1 = clampTraceInt(unit.posMeta?.[1], -1000, 99999, 0);
            const equips = (Array.isArray(unit.equipNames) ? unit.equipNames : [])
              .map(eq => sanitizeTraceString(eq, 48))
              .filter(Boolean)
              .slice(0, MAX_BOARD_EQUIPS_PER_UNIT);
            boardTuples.push([charId, position, pm0, pm1, equips]);
          }
          if (boardTuples.length > 0) boardsBySeat[String(s)] = boardTuples;
        }

        if (Array.isArray(seatLineup.activeBonds) && seatLineup.activeBonds.length > 0) {
          const bondTuples: Array<[string, number, number]> = [];
          for (const bond of seatLineup.activeBonds) {
            if (bondTuples.length >= MAX_BONDS_PER_SEAT) break;
            const bondId = sanitizeTraceString(bond?.bondId, 48);
            if (!bondId) continue;
            const stacks = clampTraceInt(bond.stacks, 0, MAX_BOND_INT_VALUE, 0);
            const count = clampTraceInt(bond.count, 0, MAX_BOND_INT_VALUE, 0);
            bondTuples.push([bondId, stacks, count]);
          }
          if (bondTuples.length > 0) bondsBySeat[String(s)] = bondTuples;
        }
      }
      if (Object.keys(boardsBySeat).length > 0 || Object.keys(bondsBySeat).length > 0) {
        const target = byRound.get(rNo) ?? { r: rNo };
        if (Object.keys(boardsBySeat).length > 0) target.boards = boardsBySeat;
        if (Object.keys(bondsBySeat).length > 0) target.bonds = bondsBySeat;
        byRound.set(rNo, target);
      }
    }
  }

  // Attach final known HP strictly keyed by seat "1".."4" on maxRound
  const finalHp = sanitizeSeatIntRecord(report.hp);
  if (finalHp && maxRound >= 1) {
    const last = byRound.get(maxRound) ?? { r: maxRound };
    last.hp = finalHp;
    byRound.set(maxRound, last);
  }

  return [...byRound.values()].sort((a, b) => a.r - b.r);
}

function extractMobileSeatsBoardsAndBonds(seatsObj: unknown): {
  boards?: Record<string, TraceBoardUnitTuple[]>;
  bonds?: Record<string, Array<[string, number, number]>>;
} {
  if (!seatsObj || typeof seatsObj !== 'object' || Array.isArray(seatsObj)) return {};
  const map = seatsObj as Record<string, unknown>;
  const boardsBySeat: Record<string, TraceBoardUnitTuple[]> = {};
  const bondsBySeat: Record<string, Array<[string, number, number]>> = {};

  for (const seatKey of ['1', '2', '3', '4'] as const) {
    const seatRaw = map[seatKey];
    if (!seatRaw || typeof seatRaw !== 'object' || Array.isArray(seatRaw)) continue;
    const seatObj = seatRaw as Record<string, unknown>;

    const rawDeployed = Array.isArray(seatObj.deployed)
      ? seatObj.deployed
      : (Array.isArray(seatObj.field) ? seatObj.field : []);
    if (rawDeployed.length > 0) {
      const boardTuples: TraceBoardUnitTuple[] = [];
      for (const rawUnit of rawDeployed) {
        if (boardTuples.length >= MAX_BOARD_UNITS_PER_SEAT) break;
        if (!rawUnit || typeof rawUnit !== 'object' || Array.isArray(rawUnit)) continue;
        const u = rawUnit as Record<string, unknown>;
        const unitId = sanitizeTraceString(u.char_id ?? u.charId, 48)
          || sanitizeTraceScalarId(u.identifier);
        if (unitId === null || unitId === '') continue;
        const position = clampTraceInt(u.position, INT32_MIN, INT32_MAX, -1);
        const rawMeta = Array.isArray(u.pos_meta)
          ? u.pos_meta
          : (Array.isArray(u.posMeta) ? u.posMeta : null);
        const pm0 = rawMeta ? clampTraceInt(rawMeta[0], -1000, 99999, 0) : 0;
        const pm1 = rawMeta ? clampTraceInt(rawMeta[1], -1000, 99999, 0) : 0;

        const rawEquipNames = Array.isArray(u.equip_names)
          ? u.equip_names
          : (Array.isArray(u.equipNames) ? u.equipNames : null);
        const rawEquipIds = Array.isArray(u.equip_ids)
          ? u.equip_ids
          : (Array.isArray(u.equipIds) ? u.equipIds : null);
        const equips: Array<string | number> = [];
        if (rawEquipNames) {
          for (const eq of rawEquipNames) {
            if (equips.length >= MAX_BOARD_EQUIPS_PER_UNIT) break;
            const clean = sanitizeTraceString(eq, 48);
            if (clean) equips.push(clean);
          }
        } else if (rawEquipIds) {
          for (const eq of rawEquipIds) {
            if (equips.length >= MAX_BOARD_EQUIPS_PER_UNIT) break;
            const id = sanitizeTraceScalarId(eq);
            if (id !== null) equips.push(id);
          }
        }
        boardTuples.push([unitId, position, pm0, pm1, equips]);
      }
      if (boardTuples.length > 0) boardsBySeat[seatKey] = boardTuples;
    }

    const rawBonds = Array.isArray(seatObj.active_bonds)
      ? seatObj.active_bonds
      : (Array.isArray(seatObj.activeBonds) ? seatObj.activeBonds : []);
    if (rawBonds.length > 0) {
      const bondTuples: Array<[string, number, number]> = [];
      for (const rawBond of rawBonds) {
        if (bondTuples.length >= MAX_BONDS_PER_SEAT) break;
        if (!rawBond || typeof rawBond !== 'object' || Array.isArray(rawBond)) continue;
        const b = rawBond as Record<string, unknown>;
        const bondId = sanitizeTraceString(b.bond_id ?? b.bondId, 48);
        if (!bondId) continue;
        const stacks = clampTraceInt(b.stacks, 0, MAX_BOND_INT_VALUE, 0);
        const count = clampTraceInt(b.opCount ?? b.op_count ?? b.count, 0, MAX_BOND_INT_VALUE, 0);
        bondTuples.push([bondId, stacks, count]);
      }
      if (bondTuples.length > 0) bondsBySeat[seatKey] = bondTuples;
    }
  }

  return {
    ...(Object.keys(boardsBySeat).length > 0 ? { boards: boardsBySeat } : {}),
    ...(Object.keys(bondsBySeat).length > 0 ? { bonds: bondsBySeat } : {}),
  };
}

function resolveDesktopMaxRound(report: BattleReport): number {
  let maxR = typeof report.current === 'number' && Number.isFinite(report.current) ? Math.trunc(report.current) : 0;
  for (const r of report.rounds) {
    if (Number.isInteger(r.number) && r.number > maxR) maxR = r.number;
  }
  for (const frame of report.prepTrace ?? []) {
    if (Number.isInteger(frame.r) && frame.r > maxR) maxR = frame.r;
  }
  return Math.max(0, Math.min(AI_TRACE_MAX_ROUND, maxR));
}

export interface BuildAiTraceOptions {
  /** 测试可覆写，跳过隐私总开关检查 */
  ignoreEnabledFlag?: boolean;
  /** 测试可覆写，跳过本地去重检查 */
  ignoreDedupe?: boolean;
  /** 测试可覆写，跳过 25% 分层抽样 */
  ignoreSampling?: boolean;
  /** 测试可覆写 solo salt */
  soloSalt?: string;
}

export async function buildAiTraceFromDesktopRecord(
  entry: ReportRecord,
  options?: BuildAiTraceOptions,
): Promise<TraceRecordV1 | null> {
  if (!options?.ignoreEnabledFlag && !isAiTraceEnabled()) return null;
  if (!entry || entry.key.startsWith('demo:')) return null;
  const report = entry.report;
  if (!report || report.autopilot === true) return null;

  const modeId = (report.mode || '').trim();
  const playType = inferPlayType(modeId);
  if (!playType || !isValidMetaModeForPlayType(modeId, playType)) return null;

  const selfSeat = typeof report.self === 'number' && Number.isInteger(report.self) && report.self >= 1 && report.self <= 4
    ? report.self
    : 0;
  if (selfSeat < 1 || selfSeat > 4) return null;

  const rawTrace = Array.isArray(report.prepTrace) ? report.prepTrace : [];
  if (rawTrace.length < AI_TRACE_MIN_FRAMES) return null;
  const truncatedBySlice = rawTrace.length > AI_TRACE_MAX_FRAMES;
  const prepTrace = sanitizePrepTraceForSubmit(readPrepTraceFrames(rawTrace, AI_TRACE_MAX_FRAMES));
  if (prepTrace.length < AI_TRACE_MIN_FRAMES) return null;

  const maxRound = resolveDesktopMaxRound(report);
  if (maxRound < AI_TRACE_MIN_ROUND || maxRound > AI_TRACE_MAX_ROUND) return null;

  const endedAt = Number.isFinite(entry.seenAt) && entry.seenAt > 0 ? entry.seenAt : Date.now();
  const catalogVersion = normalizeCatalogVersion(report.catalogVersion);
  const stageId = sanitizeTraceString(report.stageId, 128);
  const bossId = sanitizeTraceString(report.boss, 128);
  const hiddenBossId = sanitizeTraceString(report.hiddenBoss, 128);
  const bannedBonds = cleanStringList(report.bannedBonds);
  const bansSig = (bannedBonds.length ? bannedBonds : cleanStringList(report.bannedCovenants)).join(',');

  const matchSeed = playType === 'ally'
    ? `ally|${catalogVersion}|${modeId}|${stageId}|${bossId}|${bansSig}|${Math.floor(endedAt / 1_800_000)}`
    : `solo|${options?.soloSalt || getOrCreateSoloDeviceSalt()}|${entry.key}|${catalogVersion}|${modeId}|${stageId}|${bossId}|${Math.floor(endedAt / 60_000)}`;
  const traceId = await sha256Hex32(`${matchSeed}|seat:${selfSeat}`);

  if (!options?.ignoreDedupe && hasAiTraceSeen(traceId)) return null;

  const defeatedSet = new Set(report.defeatedBossRounds || []);
  const clearedR14 = defeatedSet.has(14);
  const clearedR15 = defeatedSet.has(15);

  if (!options?.ignoreSampling && !shouldSampleAiTrace(traceId, modeId, clearedR14, clearedR15)) {
    return null;
  }

  const strategistId = sanitizeTraceString(report.lineups?.[selfSeat]?.skillId, 128);
  const prepTraceTruncated = Boolean(report.prepTraceTruncated || truncatedBySlice);
  const rounds = buildDesktopRounds(report, maxRound);

  // Explicit strict whitelist object literal — ZERO PII fields can ever enter.
  const record: TraceRecordV1 = {
    v: 1,
    traceId,
    catalogVersion,
    playType,
    modeId,
    stageId,
    bossId,
    hiddenBossId,
    bannedBonds,
    selfSeat,
    strategistId,
    maxRound,
    clearedR14,
    clearedR15,
    ...(prepTraceTruncated ? { prepTraceTruncated: true } : {}),
    prepTrace,
    rounds,
  };
  return record;
}

export interface MobilePrepTraceBridgePayload {
  matchSerial?: number;
  prep_trace?: unknown[];
  prep_trace_truncated?: boolean;
}

export function parseMobilePrepTraceBridgeJson(raw: string | null | undefined): MobilePrepTraceBridgePayload | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as MobilePrepTraceBridgePayload;
  } catch {
    return null;
  }
}

export async function buildAiTraceFromMobileCapture(
  cap: MobileCaptureState,
  startedAtMs: number,
  bridgeTrace?: MobilePrepTraceBridgePayload | null,
  options?: BuildAiTraceOptions,
): Promise<TraceRecordV1 | null> {
  if (!options?.ignoreEnabledFlag && !isAiTraceEnabled()) return null;
  if (!cap || cap.autopilot === true) return null;

  const modeId = (cap.mode_id || '').trim();
  const playType = inferPlayType(modeId);
  if (!playType || !isValidMetaModeForPlayType(modeId, playType)) return null;

  const selfSeat = Number.isInteger(cap.selfSeat) && cap.selfSeat >= 1 && cap.selfSeat <= 4 ? cap.selfSeat : 0;
  if (selfSeat < 1 || selfSeat > 4) return null;

  const rawTrace = Array.isArray(bridgeTrace?.prep_trace)
    ? bridgeTrace!.prep_trace
    : (Array.isArray(cap.prep_trace) ? cap.prep_trace : []);
  if (rawTrace.length < AI_TRACE_MIN_FRAMES) return null;
  const truncatedBySlice = rawTrace.length > AI_TRACE_MAX_FRAMES;
  const prepTrace = sanitizePrepTraceForSubmit(readPrepTraceFrames(rawTrace, AI_TRACE_MAX_FRAMES));
  if (prepTrace.length < AI_TRACE_MIN_FRAMES) return null;

  let maxRound = Number.isInteger(cap.round) ? cap.round : 0;
  for (const r of cap.rounds ?? []) {
    if (Number.isInteger(r.round) && r.round > maxRound) maxRound = r.round;
  }
  for (const frame of prepTrace) {
    if (frame.r > maxRound) maxRound = frame.r;
  }
  maxRound = Math.max(0, Math.min(AI_TRACE_MAX_ROUND, maxRound));
  if (maxRound < AI_TRACE_MIN_ROUND || maxRound > AI_TRACE_MAX_ROUND) return null;

  const refTs = Number.isFinite(startedAtMs) && startedAtMs > 0 ? startedAtMs : Date.now();
  const catalogVersion = normalizeCatalogVersion(undefined);
  const stageId = sanitizeTraceString(cap.stage_id, 128);
  const bossId = sanitizeTraceString(cap.boss_id, 128);
  const hiddenBossId = sanitizeTraceString(cap.hidden_boss_id, 128);
  const bannedBonds = cleanStringList(cap.banned_bonds);
  const bansSig = (bannedBonds.length ? bannedBonds : cleanStringList(cap.bannedCovenants)).join(',');

  const matchSeed = playType === 'ally'
    ? `ally|${catalogVersion}|${modeId}|${stageId}|${bossId}|${bansSig}|${Math.floor(refTs / 1_800_000)}`
    : `solo|${options?.soloSalt || getOrCreateSoloDeviceSalt()}|m${cap.matchSerial}|${Math.trunc(refTs)}|${catalogVersion}|${modeId}|${stageId}|${bossId}|${Math.floor(refTs / 60_000)}`;
  const traceId = await sha256Hex32(`${matchSeed}|seat:${selfSeat}`);

  if (!options?.ignoreDedupe && hasAiTraceSeen(traceId)) return null;

  const defeatedSet = new Set(cap.defeatedBossRounds || []);
  const clearedR14 = defeatedSet.has(14);
  const clearedR15 = defeatedSet.has(15);

  if (!options?.ignoreSampling && !shouldSampleAiTrace(traceId, modeId, clearedR14, clearedR15)) {
    return null;
  }

  let strategistId = '';
  const seatLineupRaw = cap.lineups?.[String(selfSeat)];
  if (seatLineupRaw && typeof seatLineupRaw === 'object' && !Array.isArray(seatLineupRaw)) {
    const sid = (seatLineupRaw as Record<string, unknown>).skill_id ?? (seatLineupRaw as Record<string, unknown>).skillId;
    strategistId = sanitizeTraceString(sid, 128);
  }

  const rounds: TraceRoundSummaryV1[] = [];
  const byRound = new Map<number, TraceRoundSummaryV1>();
  for (const r of cap.rounds ?? []) {
    if (!Number.isInteger(r.round) || r.round < 1 || r.round > maxRound) continue;
    const summary: TraceRoundSummaryV1 = { r: r.round };
    const leaks: Record<string, number> = {};
    for (const s of r.seats ?? []) {
      if (!Number.isInteger(s.seat) || s.seat < 1 || s.seat > 4) continue;
      if (typeof s.leaked === 'number' && Number.isFinite(s.leaked)) {
        leaks[String(s.seat)] = Math.max(-1e9, Math.min(1e12, Math.trunc(s.leaked)));
      }
    }
    if (Object.keys(leaks).length) summary.leaks = leaks;
    byRound.set(r.round, summary);
  }
  if (cap.round_lineups && typeof cap.round_lineups === 'object' && !Array.isArray(cap.round_lineups)) {
    for (const [rKey, seatsObj] of Object.entries(cap.round_lineups)) {
      const rNo = Number(rKey);
      if (!Number.isInteger(rNo) || rNo < 1 || rNo > maxRound) continue;
      const { boards, bonds } = extractMobileSeatsBoardsAndBonds(seatsObj);
      if (boards || bonds) {
        const target = byRound.get(rNo) ?? { r: rNo };
        if (boards) target.boards = boards;
        if (bonds) target.bonds = bonds;
        byRound.set(rNo, target);
      }
    }
  }
  if (cap.lineups && maxRound >= 1) {
    const { boards, bonds } = extractMobileSeatsBoardsAndBonds(cap.lineups);
    if (boards || bonds) {
      const last = byRound.get(maxRound) ?? { r: maxRound };
      if (boards && !last.boards) last.boards = boards;
      if (bonds && !last.bonds) last.bonds = bonds;
      byRound.set(maxRound, last);
    }
  }
  if (cap.boss?.players && Array.isArray(cap.boss.players) && cap.boss.players.length > 0 && maxRound >= 1) {
    const bossDmg: Record<string, number> = {};
    for (const p of cap.boss.players) {
      if (!Number.isInteger(p.seat) || p.seat < 1 || p.seat > 4) continue;
      if (typeof p.damage === 'number' && Number.isFinite(p.damage) && p.damage > 0) {
        bossDmg[String(p.seat)] = Math.max(-1e9, Math.min(1e12, Math.trunc(p.damage)));
      }
    }
    if (Object.keys(bossDmg).length > 0) {
      const targetRound = byRound.get(maxRound) ?? { r: maxRound };
      targetRound.bossDmg = bossDmg;
      byRound.set(maxRound, targetRound);
    }
  }
  if (Array.isArray(cap.seats) && cap.seats.length > 0 && maxRound >= 1) {
    const hpMap: Record<string, number> = {};
    for (const seatInfo of cap.seats) {
      if (!Number.isInteger(seatInfo.seat) || seatInfo.seat < 1 || seatInfo.seat > 4) continue;
      if (typeof seatInfo.hp === 'number' && Number.isFinite(seatInfo.hp)) {
        hpMap[String(seatInfo.seat)] = Math.max(-1e9, Math.min(1e12, Math.trunc(seatInfo.hp)));
      }
    }
    if (Object.keys(hpMap).length > 0) {
      const last = byRound.get(maxRound) ?? { r: maxRound };
      last.hp = hpMap;
      byRound.set(maxRound, last);
    }
  }
  for (const item of [...byRound.values()].sort((a, b) => a.r - b.r)) {
    rounds.push(item);
  }

  const prepTraceTruncated = Boolean(bridgeTrace?.prep_trace_truncated || cap.prep_trace_truncated || truncatedBySlice);

  const record: TraceRecordV1 = {
    v: 1,
    traceId,
    catalogVersion,
    playType,
    modeId,
    stageId,
    bossId,
    hiddenBossId,
    bannedBonds,
    selfSeat,
    strategistId,
    maxRound,
    clearedR14,
    clearedR15,
    ...(prepTraceTruncated ? { prepTraceTruncated: true } : {}),
    prepTrace,
    rounds,
  };
  return record;
}

export function readAiTraceQueue(): QueuedAiTraceItem[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(AI_TRACE_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: QueuedAiTraceItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = (item as Record<string, unknown>).record as TraceRecordV1 | undefined;
      if (!rec || rec.v !== 1 || typeof rec.traceId !== 'string' || !/^[0-9a-f]{32}$/.test(rec.traceId)) continue;
      const addedAt = typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? Math.trunc(item.addedAt) : 0;
      const attempts = typeof item.attempts === 'number' && Number.isFinite(item.attempts) ? Math.max(0, Math.trunc(item.attempts)) : 0;
      const bytes = typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes > 0
        ? Math.trunc(item.bytes)
        : utf8ByteLength(JSON.stringify(rec));
      out.push({ id: rec.traceId, addedAt, attempts, bytes, record: rec });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Safely persists queue to localStorage enforcing <= 8 items and <= 1.8 MiB total serialized bytes.
 * On QuotaExceededError (or any storage failure), automatically FIFO-drops oldest entries and retries — NEVER throws.
 */
export function writeAiTraceQueue(items: QueuedAiTraceItem[]): QueuedAiTraceItem[] {
  const working = items.slice(-AI_TRACE_QUEUE_MAX_ITEMS);
  while (working.length > 0) {
    const serialized = JSON.stringify(working);
    if (utf8ByteLength(serialized) <= AI_TRACE_QUEUE_MAX_BYTES) {
      if (typeof localStorage === 'undefined') return working;
      try {
        localStorage.setItem(AI_TRACE_QUEUE_STORAGE_KEY, serialized);
        return working;
      } catch {
        // QuotaExceededError or storage full -> drop oldest and retry silently
        working.shift();
        continue;
      }
    }
    working.shift();
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(AI_TRACE_QUEUE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return [];
}

export function enqueueAiTraceRecord(record: TraceRecordV1, now = Date.now()): QueuedAiTraceItem[] {
  const serializedRecord = JSON.stringify(record);
  const bytes = utf8ByteLength(serializedRecord);
  // Drop oversized single record that cannot fit a 1.5 MiB batch
  if (bytes <= 0 || bytes > AI_TRACE_BATCH_MAX_BYTES) {
    return readAiTraceQueue();
  }
  const existing = readAiTraceQueue().filter(item => item.id !== record.traceId);
  existing.push({
    id: record.traceId,
    addedAt: Math.trunc(now),
    attempts: 0,
    bytes,
    record,
  });
  markAiTraceSeen(record.traceId);
  return writeAiTraceQueue(existing);
}

export function shouldFlushAiTraceQueue(
  queue: readonly QueuedAiTraceItem[],
  options?: { reason?: 'settle' | 'startup' | 'manual'; now?: number; lastFlushAt?: number },
): boolean {
  if (queue.length === 0) return false;
  if (options?.reason === 'manual') return true;
  if (queue.length >= AI_TRACE_FLUSH_COUNT_THRESHOLD) return true;

  let totalBytes = 0;
  for (let i = 0; i < queue.length; i++) {
    totalBytes += queue[i].bytes + (i > 0 ? 1 : 0);
  }
  if (totalBytes >= AI_TRACE_FLUSH_BYTES_THRESHOLD) return true;

  const now = options?.now ?? Date.now();
  const oldestAt = queue[0]?.addedAt ?? 0;
  if (oldestAt > 0 && now - oldestAt >= AI_TRACE_OLDEST_FLUSH_MS) return true;

  if (options?.reason === 'settle') {
    const lastFlushAt = options.lastFlushAt ?? getLastAiTraceFlushAt();
    if (lastFlushAt <= 0 || now - lastFlushAt >= AI_TRACE_SETTLE_FLUSH_INTERVAL_MS) {
      return true;
    }
  }
  return false;
}

export function selectAiTraceBatch(queue: readonly QueuedAiTraceItem[]): {
  batch: QueuedAiTraceItem[];
  ndjson: string;
  catalogVersion: string;
} | null {
  if (queue.length === 0) return null;
  const targetCatalog = queue[0].record.catalogVersion || 'seq1';
  const batch: QueuedAiTraceItem[] = [];
  const lines: string[] = [];
  let totalBytes = 0;

  for (const item of queue) {
    if (batch.length >= AI_TRACE_BATCH_MAX_ITEMS) break;
    if ((item.record.catalogVersion || 'seq1') !== targetCatalog) continue;
    const line = JSON.stringify(item.record);
    const lineBytes = utf8ByteLength(line);
    const nextBytes = totalBytes + (lines.length > 0 ? 1 : 0) + lineBytes;
    if (batch.length > 0 && nextBytes > AI_TRACE_BATCH_MAX_BYTES) break;
    if (batch.length === 0 && lineBytes > AI_TRACE_BATCH_MAX_BYTES) {
      // Single record exceeds 1.5 MiB cap; return it alone so caller can drop it cleanly
      return { batch: [item], ndjson: line, catalogVersion: targetCatalog };
    }
    batch.push(item);
    lines.push(line);
    totalBytes = nextBytes;
  }

  if (batch.length === 0) return null;
  return { batch, ndjson: lines.join('\n'), catalogVersion: targetCatalog };
}

export async function flushAiTraceQueue(options?: {
  reason?: 'settle' | 'startup' | 'manual';
  now?: number;
  signal?: AbortSignal;
  submitFn?: AiTraceSubmitFn;
  ignoreEnabledFlag?: boolean;
}): Promise<AiTraceFlushSummary> {
  if (!options?.ignoreEnabledFlag && !isAiTraceEnabled()) {
    return { sentBatches: 0, acceptedRecords: 0, droppedRecords: 0, remainingQueue: readAiTraceQueue().length, skippedReason: 'disabled' };
  }
  if (flushInFlightPromise) {
    return { sentBatches: 0, acceptedRecords: 0, droppedRecords: 0, remainingQueue: readAiTraceQueue().length, skippedReason: 'in_flight' };
  }

  const run = async (): Promise<AiTraceFlushSummary> => {
    const now = options?.now ?? Date.now();
    const submitFn = options?.submitFn ?? submitAnonymousAiTraces;
    let queue = readAiTraceQueue();
    if (queue.length === 0) {
      return { sentBatches: 0, acceptedRecords: 0, droppedRecords: 0, remainingQueue: 0, skippedReason: 'empty' };
    }
    if (!shouldFlushAiTraceQueue(queue, { reason: options?.reason, now })) {
      return { sentBatches: 0, acceptedRecords: 0, droppedRecords: 0, remainingQueue: queue.length, skippedReason: 'not_due' };
    }

    let sentBatches = 0;
    let acceptedRecords = 0;
    let droppedRecords = 0;

    // Drain at most 2 batches per flush pass so we never loop or stall
    for (let pass = 0; pass < 2; pass++) {
      if (options?.signal?.aborted) break;
      const selected = selectAiTraceBatch(queue);
      if (!selected) break;

      const batchIds = new Set(selected.batch.map(i => i.id));
      // Guard against corrupted/oversized single item in localStorage
      if (utf8ByteLength(selected.ndjson) > AI_TRACE_BATCH_MAX_BYTES) {
        queue = writeAiTraceQueue(queue.filter(i => !batchIds.has(i.id)));
        droppedRecords += selected.batch.length;
        continue;
      }

      setLastAiTraceFlushAt(now);
      try {
        const resp = await submitFn({
          ndjson: selected.ndjson,
          count: selected.batch.length,
          catalogVersion: selected.catalogVersion,
          gzip: true,
          timeoutMs: 8000,
          signal: options?.signal,
        });
        sentBatches += 1;
        acceptedRecords += typeof resp.accepted === 'number' ? resp.accepted : selected.batch.length;
        // 200 or 202 (including throttled/disabled): settle and clear batch from queue
        queue = writeAiTraceQueue(queue.filter(i => !batchIds.has(i.id)));
        if (resp.disabled || resp.throttled) break;
      } catch (err) {
        if (err instanceof PlazaApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          // Permanent client/schema rejection: drop batch immediately (zero retry storm)
          queue = writeAiTraceQueue(queue.filter(i => !batchIds.has(i.id)));
          droppedRecords += selected.batch.length;
          continue;
        }
        // Network / 5xx / 429: bump attempt count, drop items reaching max attempts (2)
        const nextQueue: QueuedAiTraceItem[] = [];
        for (const item of queue) {
          if (!batchIds.has(item.id)) {
            nextQueue.push(item);
            continue;
          }
          const nextAttempts = item.attempts + 1;
          if (nextAttempts >= AI_TRACE_MAX_ATTEMPTS) {
            droppedRecords += 1;
          } else {
            nextQueue.push({ ...item, attempts: nextAttempts });
          }
        }
        queue = writeAiTraceQueue(nextQueue);
        break;
      }

      if (queue.length < AI_TRACE_FLUSH_COUNT_THRESHOLD) {
        let remBytes = 0;
        for (let i = 0; i < queue.length; i++) remBytes += queue[i].bytes + (i > 0 ? 1 : 0);
        if (remBytes < AI_TRACE_FLUSH_BYTES_THRESHOLD) break;
      }
    }

    return {
      sentBatches,
      acceptedRecords,
      droppedRecords,
      remainingQueue: queue.length,
    };
  };

  flushInFlightPromise = run().finally(() => {
    flushInFlightPromise = null;
  });
  return flushInFlightPromise;
}

/**
 * Yields completely off React commit / paint frames before running trace serialization,
 * SHA-256 hashing, localStorage persistence, gzip compression, and background upload.
 */
export function scheduleIdleAiTraceWork(work: () => void): () => void {
  if (typeof window === 'undefined') {
    const timer = setTimeout(work, 0);
    return () => clearTimeout(timer);
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let cancelled = false;
  let idleId: number | null = null;
  // First yield past paint/settlement transition, then run during browser idle time
  const timerId = window.setTimeout(() => {
    if (cancelled) return;
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(() => {
        idleId = null;
        if (!cancelled) work();
      }, { timeout: 2500 });
    } else {
      work();
    }
  }, 400);

  return () => {
    cancelled = true;
    window.clearTimeout(timerId);
    if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
      win.cancelIdleCallback(idleId);
      idleId = null;
    }
  };
}

export async function processDesktopAiTraceRecord(
  entry: ReportRecord,
  options?: { submitFn?: AiTraceSubmitFn; signal?: AbortSignal; now?: number },
): Promise<boolean> {
  if (!isAiTraceEnabled()) return false;
  const record = await buildAiTraceFromDesktopRecord(entry);
  if (!record) return false;
  enqueueAiTraceRecord(record, options?.now ?? Date.now());
  await flushAiTraceQueue({
    reason: 'settle',
    now: options?.now ?? Date.now(),
    signal: options?.signal,
    submitFn: options?.submitFn,
  }).catch(() => {});
  return true;
}

export async function processMobileAiTraceCapture(
  cap: MobileCaptureState,
  startedAtMs: number,
  bridgeTrace?: MobilePrepTraceBridgePayload | null,
  options?: { submitFn?: AiTraceSubmitFn; signal?: AbortSignal; now?: number },
): Promise<boolean> {
  if (!isAiTraceEnabled()) return false;
  const record = await buildAiTraceFromMobileCapture(cap, startedAtMs, bridgeTrace);
  if (!record) return false;
  enqueueAiTraceRecord(record, options?.now ?? Date.now());
  await flushAiTraceQueue({
    reason: 'settle',
    now: options?.now ?? Date.now(),
    signal: options?.signal,
    submitFn: options?.submitFn,
  }).catch(() => {});
  return true;
}
