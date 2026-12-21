// 青逝痕 Tenkinoko 制作
// Anonymous, zero-PII settled match summary reporter for `/api/v1/meta/submit`.
// Default ON with no blocking popup; silently drops on network failure without retry loops.

import { CURRENT_SEQUENCE_ID, type CompSequenceId } from '../data/seasonMeta';
import { ALL_CORE_COVENANT_NAMES } from '../data/strongholdData';
import { resolveUniequipModule } from '../data/uniequipModuleMap';
import type { MobileCaptureState } from '../mobile/MobileCapturePanel';
import {
  PlazaApiError,
  submitAnonymousMetaTelemetry,
  type AnonymousMetaCoreOperator,
  type AnonymousMetaSubmitPayload,
  type AnonymousMetaSubmitResponse,
} from '../shared/plazaApi';
import { REPORT_SEATS, type BattleReport, type ReportSeat } from './battleReportData';
import { isCombatRound } from './battleReportExport';
import { recordStorageId, type ReportRecord } from './battleReports';
import {
  extractActivatedBonds,
  inferModeId,
  isEligibleCareerReport,
  modeHasR15,
  resolveCareerSequence,
  resolveReportSelfSeat,
} from './careerLedger';
import { computeBossAttribution } from './bossAttribution';
import { isSoloMode } from './combatTelemetry';

const ENABLED_STORAGE_KEY = 'prts:meta-telemetry-enabled:v1';
const SOLO_SALT_STORAGE_KEY = 'prts:meta-solo-salt:v1';
const SUBMITTED_KEYS_STORAGE_KEY = 'prts:meta-submitted:v1';
const BACKFILL_QUOTA_STORAGE_KEY = 'prts:meta-backfill-quota:v1';
const MOBILE_PENDING_QUEUE_STORAGE_KEY = 'prts:meta-pending-queue:v1';
const MAX_SUBMITTED_KEYS = 400;
const MAX_MOBILE_PENDING_QUEUE = 20;

export const META_BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const META_BACKFILL_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const META_BACKFILL_MIN_ROUND = 3;
export const META_BACKFILL_INITIAL_DELAY_MIN_MS = 4000;
export const META_BACKFILL_INITIAL_DELAY_JITTER_MS = 4000;
export const META_BACKFILL_INTERVAL_MS = 6500;
export const META_BACKFILL_MAX_PER_SESSION = 20;
export const META_BACKFILL_MAX_PER_DAY = 25;
export const META_BACKFILL_MAX_CONSECUTIVE_NETWORK_ERRORS = 2;

export type MetaSubmitOutcome =
  | 'submitted'
  | 'duplicate'
  | 'ignored'
  | 'throttled'
  | 'rate_limited'
  | 'invalid'
  | 'network_error'
  | 'skipped';

export interface LocalMetaBackfillSummary {
  attempted: number;
  submitted: number;
  duplicate: number;
  ignored: number;
  invalid: number;
  skipped: number;
  stoppedReason:
    | 'completed'
    | 'disabled'
    | 'aborted'
    | 'session_cap'
    | 'daily_cap'
    | 'rate_limited'
    | 'throttled'
    | 'network_error';
}

export interface PendingMobileMetaItem {
  key: string;
  savedAt: number;
  payload: AnonymousMetaSubmitPayload;
}

const ALLOWED_ALLY_MODES = new Set([
  'mode_multi_abyss',
  'mode_multi_hard',
  'mode_multi_normal',
  'mode_multi_funny',
]);
const EXCLUDED_MODES = new Set(['mode_training_2', 'mode_solo_stage']);
const CORE_COVENANT_SET = new Set<string>(ALL_CORE_COVENANT_NAMES);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/g;

function cleanText(raw: string | null | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHAR_RE, '').trim().slice(0, maxLen);
}

export function isValidMetaModeForPlayType(modeId: string, playType: 'ally' | 'solo'): boolean {
  if (!modeId || EXCLUDED_MODES.has(modeId)) return false;
  if (playType === 'ally') return ALLOWED_ALLY_MODES.has(modeId);
  return modeId === 'mode_single_funny' || /^mode_single_([1-9]|1\d|20)$/.test(modeId);
}

/**
 * Default ON without requiring any confirmation dialog or checkbox.
 * Remains overridable only if explicitly toggled to '0'/'false' in localStorage.
 */
export function isMetaTelemetryEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(ENABLED_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setMetaTelemetryEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function getOrCreateSoloDeviceSalt(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(SOLO_SALT_STORAGE_KEY);
      if (existing && /^[0-9a-f]{16,64}$/i.test(existing)) return existing.toLowerCase();
    }
  } catch {
    // ignore
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const salt = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SOLO_SALT_STORAGE_KEY, salt);
    }
  } catch {
    // ignore
  }
  return salt;
}

function readSubmittedKeyList(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SUBMITTED_KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  } catch {
    return [];
  }
}

export function hasMetaMatchSubmitted(key: string): boolean {
  if (!key) return false;
  return readSubmittedKeyList().includes(key);
}

export function markMetaMatchSubmitted(key: string): void {
  if (!key) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const prev = readSubmittedKeyList().filter(item => item !== key);
    prev.unshift(key);
    localStorage.setItem(SUBMITTED_KEYS_STORAGE_KEY, JSON.stringify(prev.slice(0, MAX_SUBMITTED_KEYS)));
  } catch {
    // ignore quota errors
  }
}

function utcDayKey(nowMs: number): string {
  const safe = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(safe).toISOString().slice(0, 10);
}

export function getBackfillDailyUsed(nowMs = Date.now()): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = localStorage.getItem(BACKFILL_QUOTA_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { day?: unknown; count?: unknown };
    if (parsed?.day !== utcDayKey(nowMs)) return 0;
    const count = Number(parsed.count);
    return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  } catch {
    return 0;
  }
}

export function getRemainingBackfillDailyQuota(
  nowMs = Date.now(),
  maxPerDay = META_BACKFILL_MAX_PER_DAY,
): number {
  const cap = Number.isFinite(maxPerDay) && maxPerDay > 0 ? Math.trunc(maxPerDay) : 0;
  return Math.max(0, cap - getBackfillDailyUsed(nowMs));
}

export function consumeBackfillDailyQuota(nowMs = Date.now(), delta = 1): number {
  const step = Number.isFinite(delta) && delta > 0 ? Math.trunc(delta) : 0;
  const day = utcDayKey(nowMs);
  const next = getBackfillDailyUsed(nowMs) + step;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BACKFILL_QUOTA_STORAGE_KEY, JSON.stringify({ day, count: next }));
    }
  } catch {
    // ignore storage errors
  }
  return next;
}

// Pure-JS SHA-256 fallback for environments where WebCrypto subtle is unavailable (e.g. non-secure HTTP)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256SyncHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (v: number, n: number) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(v => v.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex32(input: string): Promise<string> {
  try {
    if (typeof globalThis.crypto?.subtle?.digest === 'function') {
      const data = new TextEncoder().encode(input);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      return hex.slice(0, 32);
    }
  } catch {
    // fall through to pure-JS SHA-256
  }
  return sha256SyncHex(input).slice(0, 32);
}

function clampUnitShare(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1, Math.round(value * 10_000) / 10_000);
}

function resolveReportMaxRound(report: BattleReport): number {
  const roundNums = report.rounds.map(r => r.number).filter(n => Number.isFinite(n) && n >= 1);
  const maxCombat = report.rounds.filter(isCombatRound).reduce((m, r) => Math.max(m, r.number), 0);
  const maxDefeated = report.defeatedBossRounds.reduce((m, n) => Math.max(m, n), 0);
  const rawMax = Math.max(
    maxCombat,
    maxDefeated,
    roundNums.length > 0 ? Math.max(...roundNums) : 0,
    report.current ?? 0,
  );
  return Math.max(0, Math.min(20, Math.trunc(rawMax)));
}

/**
 * Determines whether a live match has reached an unambiguous terminal state
 * (final boss cleared or player eliminated) without prematurely firing at R14
 * on a 15-round mode where the player may continue into R15.
 */
export function isReportTerminalForMeta(
  report: BattleReport | null | undefined,
  selfSeatOverride?: ReportSeat | null,
): boolean {
  if (!report) return false;
  const modeId = inferModeId(report.mode, report.difficulty);
  if (!modeId || EXCLUDED_MODES.has(modeId)) return false;
  const maxRound = resolveReportMaxRound(report);
  if (maxRound < 3) return false;

  if (modeId === 'mode_single_funny') {
    if (report.defeatedBossRounds.includes(9)) return true;
  } else if (modeHasR15(modeId)) {
    if (report.defeatedBossRounds.includes(15)) return true;
  } else {
    if (report.defeatedBossRounds.includes(14)) return true;
  }

  const selfSeat = selfSeatOverride !== undefined ? selfSeatOverride : resolveReportSelfSeat(report);
  if (selfSeat !== null && report.eliminated[selfSeat] !== undefined) {
    return true;
  }
  return false;
}

function computePerOperatorBossShares(report: BattleReport, selfSeat: ReportSeat): Map<string, number> {
  const result = new Map<string, number>();
  const bossRounds = report.rounds.filter(
    r => report.bossRounds.includes(r.number) || r.bossOfficial.length > 0 || r.bossUplinkRows.length > 0,
  );
  if (bossRounds.length === 0) return result;

  // Prefer the final boss round (R15 if present with hits, else R14 / R9)
  const solo = isSoloMode(inferModeId(report.mode, report.difficulty));
  const sorted = [...bossRounds].sort((a, b) => b.number - a.number);
  for (const round of sorted) {
    const attr = computeBossAttribution({
      report,
      round,
      roundNo: round.number,
      solo,
      selfSeat: report.self,
      normalizeOpName: n => n,
      resolveOwner: () => undefined,
    });
    const teamTotal = attr.teamTotalDamage > 0
      ? attr.teamTotalDamage
      : Object.values(round.bossDamage).reduce((s, v) => s + (v > 0 ? v : 0), 0);
    if (teamTotal <= 0) continue;

    const opDamage = new Map<string, number>();
    const hits = round.bossOfficial.length > 0 ? round.bossOfficial : round.bossUplinkRows;
    for (const hit of hits) {
      if (hit.seat !== selfSeat || !Number.isFinite(hit.damage) || hit.damage <= 0) continue;
      if (hit.charId === '__env__' || hit.identifier === -1) continue;
      const key = cleanText(hit.charId || hit.operatorName, 48);
      if (!key) continue;
      opDamage.set(key, (opDamage.get(key) ?? 0) + hit.damage);
    }
    if (opDamage.size > 0) {
      for (const [k, dmg] of opDamage.entries()) {
        result.set(k, clampUnitShare(dmg / teamTotal));
      }
      return result;
    }
  }
  return result;
}

function extractCoreOperators(report: BattleReport, selfSeat: ReportSeat): AnonymousMetaCoreOperator[] {
  const lineup = report.lineups[selfSeat];
  const bossShares = computePerOperatorBossShares(report, selfSeat);

  // Build equip lookup by instId & identifier from SeatLineup.equips
  const equipByKey = new Map<number, string>();
  if (lineup?.equips) {
    for (const eq of lineup.equips) {
      const label = cleanText(eq.trapId || eq.chessId || eq.name, 48);
      if (!label) continue;
      if (Number.isFinite(eq.instId)) equipByKey.set(eq.instId, label);
      if (Number.isFinite(eq.identifier)) equipByKey.set(eq.identifier, label);
    }
  }

  // Build squad meta lookup (skillIndex / uniequipId)
  const squadMeta = new Map<string, { skillIndex?: number; uniequipId?: string }>();
  if (lineup?.squad) {
    for (const slot of lineup.squad) {
      const cid = cleanText(slot.charId, 48);
      if (!cid) continue;
      squadMeta.set(cid, { skillIndex: slot.skillIndex, uniequipId: slot.uniequipId });
    }
  }

  interface Candidate {
    operatorId: string;
    skillIndex?: number;
    moduleType?: string;
    equips: string[];
    bossDamageShare: number;
    isGolden: boolean;
    tier: number;
  }

  const byOpId = new Map<string, Candidate>();
  const register = (cand: Candidate) => {
    const prev = byOpId.get(cand.operatorId);
    if (!prev) {
      byOpId.set(cand.operatorId, cand);
      return;
    }
    if (cand.bossDamageShare > prev.bossDamageShare) prev.bossDamageShare = cand.bossDamageShare;
    if (cand.isGolden) prev.isGolden = true;
    if (cand.tier > prev.tier) prev.tier = cand.tier;
    if (!prev.skillIndex && cand.skillIndex) prev.skillIndex = cand.skillIndex;
    if (!prev.moduleType && cand.moduleType) prev.moduleType = cand.moduleType;
    for (const eq of cand.equips) {
      if (prev.equips.length < 3 && !prev.equips.includes(eq)) prev.equips.push(eq);
    }
  };

  const resolveModuleType = (rawUniequip?: string): string | undefined => {
    const clean = cleanText(rawUniequip, 48);
    if (!clean) return undefined;
    const mapped = resolveUniequipModule(clean);
    if (mapped && mapped !== 'none') return mapped;
    return clean.length <= 24 ? clean : undefined;
  };

  if (lineup && lineup.deployed.length > 0) {
    for (const unit of lineup.deployed) {
      const opId = cleanText(unit.charId || unit.name, 48);
      if (!opId || opId.startsWith('trap_')) continue;
      const sm = squadMeta.get(opId);
      const rawSkill = unit.skillIndex ?? sm?.skillIndex;
      const skillIndex = typeof rawSkill === 'number' && Number.isInteger(rawSkill) && rawSkill >= 1 && rawSkill <= 3
        ? rawSkill
        : undefined;
      const moduleType = resolveModuleType(unit.uniequipId || sm?.uniequipId);
      const equips: string[] = [];
      for (const eid of unit.equipIds ?? []) {
        const mapped = equipByKey.get(eid);
        if (mapped && equips.length < 3 && !equips.includes(mapped)) equips.push(mapped);
      }
      const share = bossShares.get(opId) ?? bossShares.get(cleanText(unit.name, 48)) ?? 0;
      register({
        operatorId: opId,
        skillIndex,
        moduleType,
        equips,
        bossDamageShare: share,
        isGolden: Boolean(unit.isGolden),
        tier: Number.isFinite(unit.tier) ? unit.tier : 1,
      });
    }
  } else if (report.roundLineups) {
    // Fallback to latest compact round snapshot
    const roundKeys = Object.keys(report.roundLineups).map(Number).filter(Number.isFinite).sort((a, b) => b - a);
    for (const rk of roundKeys) {
      const compact = report.roundLineups[rk]?.[selfSeat];
      if (!compact || compact.deployed.length === 0) continue;
      for (const unit of compact.deployed) {
        const opId = cleanText(unit.charId || unit.name, 48);
        if (!opId || opId.startsWith('trap_')) continue;
        const equips = [...new Set((unit.equipNames ?? []).map(n => cleanText(n, 48)).filter(Boolean))].slice(0, 3);
        const share = bossShares.get(opId) ?? bossShares.get(cleanText(unit.name, 48)) ?? 0;
        register({
          operatorId: opId,
          equips,
          bossDamageShare: share,
          isGolden: Boolean(unit.isGolden),
          tier: Number.isFinite(unit.tier) ? unit.tier : 1,
        });
      }
      break;
    }
  }

  // Ensure top boss-damage operators from official hits are also represented even if sold right before settle
  for (const [opId, share] of bossShares.entries()) {
    if (share <= 0 || byOpId.has(opId) || opId.startsWith('trap_')) continue;
    const sm = squadMeta.get(opId);
    const rawSkill = sm?.skillIndex;
    const skillIndex = typeof rawSkill === 'number' && Number.isInteger(rawSkill) && rawSkill >= 1 && rawSkill <= 3
      ? rawSkill
      : undefined;
    register({
      operatorId: opId,
      skillIndex,
      moduleType: resolveModuleType(sm?.uniequipId),
      equips: [],
      bossDamageShare: share,
      isGolden: false,
      tier: 6,
    });
  }

  const ranked = [...byOpId.values()]
    .sort((a, b) =>
      (b.bossDamageShare - a.bossDamageShare)
      || (Number(b.isGolden) - Number(a.isGolden))
      || (b.tier - a.tier)
      || (b.equips.length - a.equips.length)
      || a.operatorId.localeCompare(b.operatorId))
    .slice(0, 6);

  // Cap combined bossDamageShare to <= 1 to match server seatDamageShare invariant cleanly
  let runningShare = 0;
  return ranked.map(item => {
    const allowed = Math.max(0, 1 - runningShare);
    const share = clampUnitShare(Math.min(item.bossDamageShare, allowed));
    runningShare += share;
    const out: AnonymousMetaCoreOperator = { operatorId: item.operatorId };
    if (item.skillIndex !== undefined) out.skillIndex = item.skillIndex;
    if (item.moduleType) out.moduleType = item.moduleType;
    if (item.equips.length > 0) out.equips = item.equips.slice(0, 3);
    if (share > 0) out.bossDamageShare = share;
    return out;
  });
}

function resolvePrimaryArchetype(report: BattleReport, selfSeat: ReportSeat): string {
  const bonds = extractActivatedBonds(report, selfSeat);
  if (bonds.length === 0) return '';
  const core = bonds.find(b => b.isPrimary || CORE_COVENANT_SET.has(b.name));
  return cleanText((core ?? bonds[0]).name, 64);
}

export async function buildAnonymousMetaPayloadFromRecord(
  entry: ReportRecord,
  options?: { soloSalt?: string },
): Promise<AnonymousMetaSubmitPayload | null> {
  const report = entry.report;
  if (!isEligibleCareerReport(report, entry.key)) return null;

  const modeId = inferModeId(report.mode, report.difficulty);
  const playType: 'ally' | 'solo' = isSoloMode(modeId) ? 'solo' : 'ally';
  if (!isValidMetaModeForPlayType(modeId, playType)) return null;

  const maxRound = resolveReportMaxRound(report);
  if (maxRound < 2) return null;

  const selfSeat = resolveReportSelfSeat(report);
  if (selfSeat === null) return null;

  const primaryArchetype = resolvePrimaryArchetype(report, selfSeat);
  if (!primaryArchetype) return null;

  const endedAt = Number.isFinite(entry.seenAt) && entry.seenAt > 0 ? Math.trunc(entry.seenAt) : Date.now();
  const catalogVersion = resolveCareerSequence(report, endedAt);
  const hasR15 = modeHasR15(modeId);
  const clearedR15 = hasR15 && report.defeatedBossRounds.includes(15);
  const clearedR14 = modeId === 'mode_single_funny'
    ? report.defeatedBossRounds.includes(9)
    : (report.defeatedBossRounds.includes(14) || clearedR15);

  const stageId = cleanText(report.stageId, 48);
  const boss = cleanText(report.boss, 64);
  const bansSig = [
    ...[...(report.bannedCovenants ?? [])].map(s => cleanText(s, 24)).filter(Boolean).sort(),
    ...[...(report.bannedCharIds ?? [])].map(s => cleanText(s, 32)).filter(Boolean).sort(),
  ].join(',');

  // Zero-PII deterministic dedupe hash:
  // - Ally matches share identical matchDedupeHash across all 4 teammates (no player names/UIDs)
  // - Solo matches include a random per-device salt so distinct solo players never collide
  let matchSeed: string;
  if (playType === 'ally') {
    const window30m = Math.floor(endedAt / 1_800_000);
    matchSeed = `ally|${catalogVersion}|${modeId}|${stageId}|${boss}|${bansSig}|${window30m}`;
  } else {
    const salt = options?.soloSalt ?? getOrCreateSoloDeviceSalt();
    const recId = cleanText(recordStorageId(entry), 64);
    const window1m = Math.floor(endedAt / 60_000);
    matchSeed = `solo|${salt}|${recId}|${catalogVersion}|${modeId}|${stageId}|${boss}|${window1m}`;
  }

  const matchDedupeHash = await sha256Hex32(matchSeed);
  const seatDedupeHash = await sha256Hex32(`${matchSeed}|seat:${selfSeat}`);

  const lineup = report.lineups[selfSeat];
  const strategyBandId = cleanText(lineup?.skillId || lineup?.strategist, 48);
  const coreOperators = extractCoreOperators(report, selfSeat);

  const payload: AnonymousMetaSubmitPayload = {
    matchDedupeHash,
    seatDedupeHash,
    catalogVersion,
    playType,
    modeId,
    maxRound,
    clearedR14,
    clearedR15,
    primaryArchetype,
  };
  if (strategyBandId) payload.strategyBandId = strategyBandId;
  if (coreOperators.length > 0) payload.coreOperators = coreOperators;
  return payload;
}

export type MobileCaptureCompat = MobileCaptureState & {
  mode?: string;
  modeId?: string;
  mode_id?: string;
  mode_name?: string;
  stageId?: string;
  stage_id?: string;
  difficulty?: string;
  catalogVersion?: string;
  catalog_version?: string;
  defeatedBossRounds?: number[];
  defeated_boss_rounds?: number[];
};

function resolveMobileCaptureModeId(cap: MobileCaptureCompat | null | undefined): string {
  if (!cap) return '';
  const rawMode = cleanText(cap.mode_id || cap.modeId || cap.mode, 40);
  const rawDiff = cleanText(cap.mode_name || cap.difficulty, 40);
  return inferModeId(rawMode, rawDiff);
}

function collectMobileDefeatedBossRounds(cap: MobileCaptureCompat, modeId: string): Set<number> {
  const out = new Set<number>();
  const rawList = Array.isArray(cap.defeatedBossRounds)
    ? cap.defeatedBossRounds
    : Array.isArray(cap.defeated_boss_rounds)
      ? cap.defeated_boss_rounds
      : [];
  for (const n of rawList) {
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20) out.add(n);
  }
  const round = Math.max(0, Math.min(20, Math.trunc(cap.round || 0)));
  const bossDefeated = Boolean(cap.boss && cap.boss.maxHp > 0 && cap.boss.hp <= 0);
  if (bossDefeated && round >= 9) {
    if (modeId === 'mode_single_funny') out.add(9);
    else if (round >= 15 && modeHasR15(modeId)) out.add(15);
    else if (round >= 14) out.add(14);
  }
  return out;
}

export function isMobileCaptureTerminalForMeta(cap: MobileCaptureCompat | null | undefined): boolean {
  if (!cap) return false;
  const round = Math.max(0, Math.min(20, Math.trunc(cap.round || 0)));
  if (round < META_BACKFILL_MIN_ROUND) return false;
  if (cap.selfHp <= 0) return true;

  const modeId = resolveMobileCaptureModeId(cap);
  const bossDefeated = Boolean(cap.boss && cap.boss.maxHp > 0 && cap.boss.hp <= 0);
  if (!modeId) return round >= 15 && bossDefeated;
  if (EXCLUDED_MODES.has(modeId)) return false;

  const defeated = collectMobileDefeatedBossRounds(cap, modeId);
  if (modeId === 'mode_single_funny') return defeated.has(9);
  if (modeHasR15(modeId)) return defeated.has(15);
  return defeated.has(14);
}

export async function buildAnonymousMetaPayloadFromMobileCapture(
  cap: MobileCaptureCompat,
  startedAt: number,
  options?: { soloSalt?: string },
): Promise<AnonymousMetaSubmitPayload | null> {
  const anyCap = cap;
  const modeId = resolveMobileCaptureModeId(cap);
  if (!modeId) return null;
  const playType: 'ally' | 'solo' = isSoloMode(modeId) ? 'solo' : 'ally';
  if (!isValidMetaModeForPlayType(modeId, playType)) return null;

  const maxRound = Math.max(0, Math.min(20, Math.trunc(cap.round || 0)));
  if (maxRound < META_BACKFILL_MIN_ROUND) return null;

  const seats = Array.isArray(cap.seats) ? cap.seats : [];
  const selfSeatObj = seats.find(s => s.isSelf) ?? seats.find(s => s.seat === cap.selfSeat);
  const selfSeat = selfSeatObj?.seat ?? (REPORT_SEATS.includes(cap.selfSeat as ReportSeat) ? (cap.selfSeat as ReportSeat) : null);
  if (!selfSeat) return null;

  const activeBonds = (selfSeatObj?.bonds ?? [])
    .filter(b => b.active || (b.stacks ?? 0) > 0 || (b.count ?? 0) >= 2)
    .sort((a, b) => (Number(CORE_COVENANT_SET.has(b.name)) - Number(CORE_COVENANT_SET.has(a.name))) || ((b.stacks ?? 0) - (a.stacks ?? 0)) || (b.count - a.count));
  const primaryArchetype = cleanText(activeBonds[0]?.name, 64);
  if (!primaryArchetype) return null;

  const endedAt = cap.updatedAt > 0 ? Math.trunc(cap.updatedAt) : Date.now();
  const rawCatalog = cleanText(anyCap.catalog_version || anyCap.catalogVersion, 32);
  const catalogVersion: CompSequenceId = rawCatalog === 'seq0' || rawCatalog === 'act3autochess-v3_1' || rawCatalog === 'V3_1'
    ? 'seq0'
    : CURRENT_SEQUENCE_ID;
  const defeated = collectMobileDefeatedBossRounds(anyCap, modeId);
  const hasR15 = modeHasR15(modeId);
  const clearedR15 = hasR15 && defeated.has(15);
  const clearedR14 = modeId === 'mode_single_funny'
    ? defeated.has(9)
    : (clearedR15 || maxRound >= 15 || defeated.has(14));

  const stageId = cleanText(anyCap.stage_id || anyCap.stageId, 48);
  const boss = cleanText(cap.boss?.name || cap.boss?.enemyId, 64);
  const bansSig = [...(cap.bannedCovenants ?? [])].map(s => cleanText(s, 24)).filter(Boolean).sort().join(',');

  // Align ally 30m bucket anchor with PC entry.seenAt (match start timestamp)
  const allyAnchorTs = Number.isFinite(startedAt) && startedAt > 0 ? Math.trunc(startedAt) : endedAt;
  const matchSeed = playType === 'ally'
    ? `ally|${catalogVersion}|${modeId}|${stageId}|${boss}|${bansSig}|${Math.floor(allyAnchorTs / 1_800_000)}`
    : `solo|${options?.soloSalt ?? getOrCreateSoloDeviceSalt()}|m${cap.matchSerial}|${Math.trunc(startedAt)}|${catalogVersion}|${modeId}`;

  const matchDedupeHash = await sha256Hex32(matchSeed);
  const seatDedupeHash = await sha256Hex32(`${matchSeed}|seat:${selfSeat}`);

  return {
    matchDedupeHash,
    seatDedupeHash,
    catalogVersion,
    playType,
    modeId,
    maxRound,
    clearedR14,
    clearedR15,
    primaryArchetype,
  };
}

function readErrorHttpStatus(err: unknown): number {
  if (err instanceof PlazaApiError) return err.status;
  if (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
    return (err as { status: number }).status;
  }
  return 0;
}

// 实时快照、归档和移动端待发队列共享本次运行的退避；不把配额拒绝记作已上传。
const metaRetries = new Map<string, { failures: number; nextAt: number }>();
const metaSending = new Set<string>();

export function isMetaMatchDeferred(key: string): boolean {
  return metaSending.has(key) || (metaRetries.get(key)?.nextAt ?? 0) > Date.now();
}

function deferMetaMatch(key: string, outcome: 'throttled' | 'rate_limited' | 'network_error', retryAfterSeconds = 0): MetaSubmitOutcome {
  const failures = (metaRetries.get(key)?.failures ?? 0) + 1;
  const delayMs = Math.max(retryAfterSeconds * 1000, 60_000 * 2 ** (failures - 1));
  const nextAt = outcome === 'throttled' || failures >= 3 ? Infinity : Date.now() + delayMs;
  metaRetries.set(key, { failures, nextAt });
  return outcome;
}

export async function sendAnonymousMetaPayloadDetailed(
  dedupeKey: string,
  payload: AnonymousMetaSubmitPayload,
  submitImpl: (p: AnonymousMetaSubmitPayload) => Promise<AnonymousMetaSubmitResponse> = submitAnonymousMetaTelemetry,
): Promise<MetaSubmitOutcome> {
  if (!isMetaTelemetryEnabled()) return 'skipped';
  if (!dedupeKey || isMetaMatchDeferred(dedupeKey) || hasMetaMatchSubmitted(dedupeKey)) return 'skipped';
  metaSending.add(dedupeKey);
  try {
    const res = await submitImpl(payload);
    if (!res || !res.ok) return deferMetaMatch(dedupeKey, 'network_error');
    if (res.throttled || res.reason === 'daily_cap_reached') {
      return deferMetaMatch(dedupeKey, 'throttled');
    }
    metaRetries.delete(dedupeKey);
    markMetaMatchSubmitted(dedupeKey);
    return res.duplicate ? 'duplicate' : res.ignored ? 'ignored' : 'submitted';
  } catch (err) {
    const status = readErrorHttpStatus(err);
    if (status === 400 || status === 413) {
      // Permanent schema rejection: mark handled so a malformed local file will not loop forever
      metaRetries.delete(dedupeKey);
      markMetaMatchSubmitted(dedupeKey);
      return 'invalid';
    }
    return deferMetaMatch(dedupeKey, status === 429 ? 'rate_limited' : 'network_error',
      err instanceof PlazaApiError ? err.retryAfterSeconds : undefined);
  } finally {
    metaSending.delete(dedupeKey);
  }
}

export async function sendAnonymousMetaPayloadOnce(
  dedupeKey: string,
  payload: AnonymousMetaSubmitPayload,
  submitImpl: (p: AnonymousMetaSubmitPayload) => Promise<AnonymousMetaSubmitResponse> = submitAnonymousMetaTelemetry,
): Promise<boolean> {
  const outcome = await sendAnonymousMetaPayloadDetailed(dedupeKey, payload, submitImpl);
  return outcome === 'submitted' || outcome === 'duplicate' || outcome === 'ignored';
}

export function selectLocalRecordsForMetaBackfill(
  history: readonly ReportRecord[],
  options?: {
    nowMs?: number;
    windowMs?: number;
    activeSequence?: CompSequenceId;
    excludeKeys?: ReadonlySet<string>;
    maxCount?: number;
  },
): ReportRecord[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const windowMs = options?.windowMs ?? META_BACKFILL_WINDOW_MS;
  const activeSequence = options?.activeSequence ?? CURRENT_SEQUENCE_ID;
  const excludeKeys = options?.excludeKeys;
  const maxCount = options?.maxCount ?? META_BACKFILL_MAX_PER_SESSION;
  if (maxCount <= 0) return [];

  const minSeenAt = nowMs - windowMs;
  const maxSeenAt = nowMs + META_BACKFILL_FUTURE_SKEW_MS;
  const sorted = [...history].sort((a, b) => (b.seenAt || 0) - (a.seenAt || 0));
  const seenIds = new Set<string>();
  const selected: ReportRecord[] = [];

  for (const entry of sorted) {
    if (!entry || !entry.report || entry.key.startsWith('demo:')) continue;
    const storageId = recordStorageId(entry);
    if (!storageId || seenIds.has(storageId)) continue;
    seenIds.add(storageId);

    if (excludeKeys?.has(storageId) || isMetaMatchDeferred(storageId) || hasMetaMatchSubmitted(storageId)) continue;
    if (!Number.isFinite(entry.seenAt) || entry.seenAt <= 0) continue;
    if (entry.seenAt < minSeenAt || entry.seenAt > maxSeenAt) continue;

    try {
      if (!isEligibleCareerReport(entry.report, entry.key)) continue;
      if (resolveCareerSequence(entry.report, entry.seenAt) !== activeSequence) continue;
      if (resolveReportMaxRound(entry.report) < META_BACKFILL_MIN_ROUND) continue;
    } catch {
      continue;
    }

    selected.push(entry);
    if (selected.length >= maxCount) break;
  }
  return selected;
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runLocalHistoryMetaBackfill(options: {
  getHistory: () => readonly ReportRecord[];
  getExcludeKeys?: () => ReadonlySet<string>;
  onKeyStart?: (key: string) => void;
  onKeyDone?: (key: string) => void;
  submitImpl?: (p: AnonymousMetaSubmitPayload) => Promise<AnonymousMetaSubmitResponse>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  intervalMs?: number;
  maxPerSession?: number;
  maxPerDay?: number;
  windowMs?: number;
  activeSequence?: CompSequenceId;
  maxConsecutiveNetworkErrors?: number;
  attemptedKeys?: Set<string>;
}): Promise<LocalMetaBackfillSummary> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultAbortableSleep;
  const intervalMs = options.intervalMs ?? META_BACKFILL_INTERVAL_MS;
  const maxPerSession = options.maxPerSession ?? META_BACKFILL_MAX_PER_SESSION;
  const maxPerDay = options.maxPerDay ?? META_BACKFILL_MAX_PER_DAY;
  const maxConsecutiveNetworkErrors =
    options.maxConsecutiveNetworkErrors ?? META_BACKFILL_MAX_CONSECUTIVE_NETWORK_ERRORS;
  const attemptedKeys = options.attemptedKeys ?? new Set<string>();

  const summary: LocalMetaBackfillSummary = {
    attempted: 0,
    submitted: 0,
    duplicate: 0,
    ignored: 0,
    invalid: 0,
    skipped: 0,
    stoppedReason: 'completed',
  };

  let sessionSent = 0;
  let consecutiveNetworkErrors = 0;
  let hasSentNetworkRequest = false;

  for (;;) {
    if (options.signal?.aborted) {
      summary.stoppedReason = 'aborted';
      return summary;
    }
    if (!isMetaTelemetryEnabled()) {
      summary.stoppedReason = 'disabled';
      return summary;
    }
    if (sessionSent >= maxPerSession) {
      summary.stoppedReason = 'session_cap';
      return summary;
    }
    const nowMs = now();
    if (getRemainingBackfillDailyQuota(nowMs, maxPerDay) <= 0) {
      summary.stoppedReason = 'daily_cap';
      return summary;
    }

    const excludeKeys = new Set<string>(attemptedKeys);
    if (options.getExcludeKeys) {
      for (const k of options.getExcludeKeys()) excludeKeys.add(k);
    }

    const candidates = selectLocalRecordsForMetaBackfill(options.getHistory(), {
      nowMs,
      windowMs: options.windowMs,
      activeSequence: options.activeSequence,
      excludeKeys,
      maxCount: 1,
    });
    if (candidates.length === 0) {
      summary.stoppedReason = 'completed';
      return summary;
    }

    const entry = candidates[0];
    const key = recordStorageId(entry);
    attemptedKeys.add(key);

    let payload: AnonymousMetaSubmitPayload | null = null;
    try {
      payload = await buildAnonymousMetaPayloadFromRecord(entry);
    } catch {
      payload = null;
    }
    if (!payload) {
      summary.skipped += 1;
      continue;
    }

    if (hasSentNetworkRequest && intervalMs > 0) {
      await sleep(intervalMs, options.signal);
    }
    if (options.signal?.aborted) {
      summary.stoppedReason = 'aborted';
      return summary;
    }
    if (!isMetaTelemetryEnabled()) {
      summary.stoppedReason = 'disabled';
      return summary;
    }

    // Re-check right before network send in case live path submitted it during the sleep window
    if (hasMetaMatchSubmitted(key) || options.getExcludeKeys?.().has(key)) {
      summary.skipped += 1;
      continue;
    }

    options.onKeyStart?.(key);
    let outcome: MetaSubmitOutcome;
    try {
      outcome = await sendAnonymousMetaPayloadDetailed(key, payload, options.submitImpl);
    } finally {
      options.onKeyDone?.(key);
    }

    if (outcome === 'skipped') {
      summary.skipped += 1;
      continue;
    }

    hasSentNetworkRequest = true;
    summary.attempted += 1;

    if (outcome === 'rate_limited') {
      summary.stoppedReason = 'rate_limited';
      return summary;
    }
    if (outcome === 'throttled') {
      summary.stoppedReason = 'throttled';
      return summary;
    }
    if (outcome === 'network_error') {
      consecutiveNetworkErrors += 1;
      if (consecutiveNetworkErrors >= maxConsecutiveNetworkErrors) {
        summary.stoppedReason = 'network_error';
        return summary;
      }
      continue;
    }

    consecutiveNetworkErrors = 0;
    sessionSent += 1;
    consumeBackfillDailyQuota(now(), 1);

    if (outcome === 'submitted') summary.submitted += 1;
    else if (outcome === 'duplicate') summary.duplicate += 1;
    else if (outcome === 'ignored') summary.ignored += 1;
    else if (outcome === 'invalid') summary.invalid += 1;
  }
}

export function readPendingMobileMetaQueue(
  nowMs = Date.now(),
  windowMs = META_BACKFILL_WINDOW_MS,
  activeSequence: CompSequenceId = CURRENT_SEQUENCE_ID,
): PendingMobileMetaItem[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(MOBILE_PENDING_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const minSavedAt = nowMs - windowMs;
    const maxSavedAt = nowMs + META_BACKFILL_FUTURE_SKEW_MS;
    const seen = new Set<string>();
    const valid: PendingMobileMetaItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const key = typeof item.key === 'string' ? item.key : '';
      const savedAt = typeof item.savedAt === 'number' ? item.savedAt : 0;
      const payload = item.payload as AnonymousMetaSubmitPayload | undefined;
      if (!key || seen.has(key) || hasMetaMatchSubmitted(key)) continue;
      if (!Number.isFinite(savedAt) || savedAt < minSavedAt || savedAt > maxSavedAt) continue;
      if (!payload || typeof payload !== 'object' || payload.catalogVersion !== activeSequence) continue;
      seen.add(key);
      valid.push({ key, savedAt, payload });
    }
    valid.sort((a, b) => b.savedAt - a.savedAt);
    return valid.slice(0, MAX_MOBILE_PENDING_QUEUE);
  } catch {
    return [];
  }
}

function writePendingMobileMetaQueue(items: PendingMobileMetaItem[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (items.length === 0) {
      localStorage.removeItem(MOBILE_PENDING_QUEUE_STORAGE_KEY);
    } else {
      localStorage.setItem(
        MOBILE_PENDING_QUEUE_STORAGE_KEY,
        JSON.stringify(items.slice(0, MAX_MOBILE_PENDING_QUEUE)),
      );
    }
  } catch {
    // ignore storage quota errors
  }
}

export function enqueuePendingMobileMeta(
  key: string,
  payload: AnonymousMetaSubmitPayload,
  nowMs = Date.now(),
): void {
  if (!key || hasMetaMatchSubmitted(key)) return;
  if (payload.catalogVersion !== CURRENT_SEQUENCE_ID) return;
  const existing = readPendingMobileMetaQueue(nowMs).filter(item => item.key !== key);
  existing.unshift({ key, savedAt: Math.trunc(nowMs), payload });
  writePendingMobileMetaQueue(existing);
}

export function removePendingMobileMeta(key: string, nowMs = Date.now()): void {
  if (!key) return;
  const existing = readPendingMobileMetaQueue(nowMs);
  const next = existing.filter(item => item.key !== key);
  if (next.length !== existing.length) writePendingMobileMetaQueue(next);
}

export async function flushPendingMobileMetaQueue(options?: {
  submitImpl?: (p: AnonymousMetaSubmitPayload) => Promise<AnonymousMetaSubmitResponse>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  intervalMs?: number;
  maxPerSession?: number;
  maxPerDay?: number;
  windowMs?: number;
  activeSequence?: CompSequenceId;
  maxConsecutiveNetworkErrors?: number;
}): Promise<LocalMetaBackfillSummary> {
  const now = options?.now ?? Date.now;
  const sleep = options?.sleep ?? defaultAbortableSleep;
  const intervalMs = options?.intervalMs ?? META_BACKFILL_INTERVAL_MS;
  const maxPerSession = options?.maxPerSession ?? META_BACKFILL_MAX_PER_SESSION;
  const maxPerDay = options?.maxPerDay ?? META_BACKFILL_MAX_PER_DAY;
  const windowMs = options?.windowMs ?? META_BACKFILL_WINDOW_MS;
  const activeSequence = options?.activeSequence ?? CURRENT_SEQUENCE_ID;
  const maxConsecutiveNetworkErrors =
    options?.maxConsecutiveNetworkErrors ?? META_BACKFILL_MAX_CONSECUTIVE_NETWORK_ERRORS;

  const summary: LocalMetaBackfillSummary = {
    attempted: 0,
    submitted: 0,
    duplicate: 0,
    ignored: 0,
    invalid: 0,
    skipped: 0,
    stoppedReason: 'completed',
  };

  if (options?.signal?.aborted) {
    summary.stoppedReason = 'aborted';
    return summary;
  }
  if (!isMetaTelemetryEnabled()) {
    summary.stoppedReason = 'disabled';
    return summary;
  }

  const queue = readPendingMobileMetaQueue(now(), windowMs, activeSequence);
  // Persist pruned queue (clears expired >7d or already-submitted items)
  writePendingMobileMetaQueue(queue);
  if (queue.length === 0) return summary;

  let sessionSent = 0;
  let consecutiveNetworkErrors = 0;
  let hasSentNetworkRequest = false;

  for (const item of queue) {
    if (options?.signal?.aborted) {
      summary.stoppedReason = 'aborted';
      return summary;
    }
    if (!isMetaTelemetryEnabled()) {
      summary.stoppedReason = 'disabled';
      return summary;
    }
    if (sessionSent >= maxPerSession) {
      summary.stoppedReason = 'session_cap';
      return summary;
    }
    if (getRemainingBackfillDailyQuota(now(), maxPerDay) <= 0) {
      summary.stoppedReason = 'daily_cap';
      return summary;
    }

    if (hasSentNetworkRequest && intervalMs > 0) {
      await sleep(intervalMs, options?.signal);
    }
    if (options?.signal?.aborted) {
      summary.stoppedReason = 'aborted';
      return summary;
    }
    if (hasMetaMatchSubmitted(item.key)) {
      removePendingMobileMeta(item.key, now());
      summary.skipped += 1;
      continue;
    }

    const outcome = await sendAnonymousMetaPayloadDetailed(item.key, item.payload, options?.submitImpl);
    if (outcome === 'skipped') {
      summary.skipped += 1;
      continue;
    }

    hasSentNetworkRequest = true;
    summary.attempted += 1;

    if (outcome === 'rate_limited') {
      summary.stoppedReason = 'rate_limited';
      return summary;
    }
    if (outcome === 'throttled') {
      summary.stoppedReason = 'throttled';
      return summary;
    }
    if (outcome === 'network_error') {
      consecutiveNetworkErrors += 1;
      if (consecutiveNetworkErrors >= maxConsecutiveNetworkErrors) {
        summary.stoppedReason = 'network_error';
        return summary;
      }
      continue;
    }

    consecutiveNetworkErrors = 0;
    sessionSent += 1;
    consumeBackfillDailyQuota(now(), 1);
    removePendingMobileMeta(item.key, now());

    if (outcome === 'submitted') summary.submitted += 1;
    else if (outcome === 'duplicate') summary.duplicate += 1;
    else if (outcome === 'ignored') summary.ignored += 1;
    else if (outcome === 'invalid') summary.invalid += 1;
  }

  summary.stoppedReason = 'completed';
  return summary;
}
