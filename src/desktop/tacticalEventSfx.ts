// 青逝痕 Tenkinoko 制作
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import { hasBossDamage, REPORT_SEATS, type BattleReport, type BattleRound, type ReportSeat } from './battleReportData';
import { isArchivedBattleReport } from './battleReports';
import { isSoloMode } from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import { collectChaseGoldTargets, resolveShopAlertKeys } from './deckPoolAlerts';
import { computePrepReadyState } from './hudTelemetryViewModel';

export type EventSfxRuleId =
  | 'shop_target_hit'
  | 'prep_urgent_ready'
  | 'self_gold_merge'
  | 'boss_damage_milestone'
  | 'assist_elite_kill'
  | 'teammate_milestone';

export interface EventSfxRuleMeta {
  id: EventSfxRuleId;
  code: string;
  title: string;
  liteTitle?: string;
  desc: string;
  liteDesc?: string;
  accent: 'yellow' | 'amber' | 'cyan' | 'red' | 'green';
}

export interface EventSfxRuleConfig {
  enabled: boolean;
  customTrackId?: string;
  customTrackName?: string;
}

export interface EventSfxConfig {
  enabled: boolean;
  volume: number;
  cooldownSec: number;
  duckBgm: boolean;
  rules: Record<EventSfxRuleId, EventSfxRuleConfig>;
}

export const EVENT_SFX_STORAGE_KEY = 'prts:tactical-event-sfx:v1';
export const EVENT_SFX_COOLDOWN_OPTIONS = [1, 3, 5] as const;
export const EVENT_SFX_DUCK_FACTOR = 0.501; // -6 dB
export const EVENT_SFX_DUCK_HOLD_MS = 1500;
export const EVENT_SFX_DUCK_ATTACK_MS = 120;
export const EVENT_SFX_DUCK_RELEASE_MS = 260;

export const EVENT_SFX_RULES: readonly EventSfxRuleMeta[] = [
  {
    id: 'shop_target_hit',
    code: 'SFX 01',
    title: '商店刷出心愿核心 / 差 1 追金',
    liteTitle: '商店刷出差 1 张追金干员',
    desc: '备战阶段商店刷新出心愿单目标或差 1 张合成精锐的干员时提示',
    liteDesc: '备战阶段商店刷新出差 1 张即可合成精锐的干员时提示',
    accent: 'yellow',
  },
  {
    id: 'prep_urgent_ready',
    code: 'SFX 02',
    title: '备战剩 10 秒未准备 / 3等1 独等',
    desc: '同盟备战仅剩本机未准备，或倒计时不足 10 秒仍未点准备时提示',
    accent: 'amber',
  },
  {
    id: 'self_gold_merge',
    code: 'SFX 03',
    title: '本机合成精锐金卡',
    desc: '己方阵容或备战席新合成二星精锐干员时提示',
    accent: 'cyan',
  },
  {
    id: 'boss_damage_milestone',
    code: 'SFX 04',
    title: '首领战个人削血破 50% / 80%',
    desc: '首领战中本机对首领削血比例突破 50% 或 80% 时提示',
    accent: 'red',
  },
  {
    id: 'assist_elite_kill',
    code: 'SFX 05',
    title: '协防救场斩杀高危精英',
    desc: '己方干员协防救场并成功斩杀队友漏出的高危精英敌人时提示',
    accent: 'green',
  },
  {
    id: 'teammate_milestone',
    code: 'SFX 06',
    title: '队友合出全场首金 / 抢先升 6 本',
    desc: '同盟队友率先合出全场首张精锐金卡或抢先升至 6 本商店时提示',
    accent: 'cyan',
  },
] as const;

export function getEventSfxRuleMeta(id: EventSfxRuleId): EventSfxRuleMeta {
  return EVENT_SFX_RULES.find(r => r.id === id) ?? EVENT_SFX_RULES[0];
}

export function getEventSfxRuleDisplay(
  meta: EventSfxRuleMeta,
  isLiteBrand = false,
): { title: string; desc: string } {
  if (isLiteBrand) {
    return {
      title: meta.liteTitle ?? meta.title,
      desc: meta.liteDesc ?? meta.desc,
    };
  }
  return { title: meta.title, desc: meta.desc };
}

export function defaultEventSfxConfig(): EventSfxConfig {
  return {
    enabled: false,
    volume: 0.8,
    cooldownSec: 3,
    duckBgm: true,
    rules: {
      shop_target_hit: { enabled: true },
      prep_urgent_ready: { enabled: true },
      self_gold_merge: { enabled: true },
      boss_damage_milestone: { enabled: true },
      assist_elite_kill: { enabled: true },
      teammate_milestone: { enabled: true },
    },
  };
}

function sanitizeRuleConfig(raw: unknown): EventSfxRuleConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: true };
  }
  const entry = raw as Record<string, unknown>;
  const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;
  const customTrackName = typeof entry.customTrackName === 'string' && entry.customTrackName.trim()
    ? entry.customTrackName.trim().slice(0, 120)
    : undefined;
  const customTrackId = customTrackName && typeof entry.customTrackId === 'string' && entry.customTrackId.trim()
    ? entry.customTrackId.trim().slice(0, 120)
    : undefined;
  return {
    enabled,
    ...(customTrackId ? { customTrackId } : {}),
    ...(customTrackName ? { customTrackName } : {}),
  };
}

export function restoreEventSfxConfig(raw: string | null): EventSfxConfig {
  const base = defaultEventSfxConfig();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;
    const obj = parsed as Record<string, unknown>;
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : base.enabled;
    const volume = typeof obj.volume === 'number' && Number.isFinite(obj.volume)
      ? Math.max(0, Math.min(1, obj.volume))
      : base.volume;
    const cooldownSec = typeof obj.cooldownSec === 'number' && Number.isFinite(obj.cooldownSec) && obj.cooldownSec >= 0
      ? Math.max(0, Math.min(60, Math.round(obj.cooldownSec)))
      : base.cooldownSec;
    const duckBgm = typeof obj.duckBgm === 'boolean' ? obj.duckBgm : base.duckBgm;
    const rawRules = obj.rules && typeof obj.rules === 'object' && !Array.isArray(obj.rules)
      ? (obj.rules as Record<string, unknown>)
      : {};
    const rules = { ...base.rules };
    for (const meta of EVENT_SFX_RULES) {
      if (Object.hasOwn(rawRules, meta.id)) {
        rules[meta.id] = sanitizeRuleConfig(rawRules[meta.id]);
      }
    }
    return { enabled, volume, cooldownSec, duckBgm, rules };
  } catch {
    return base;
  }
}

// ===== Pure JS Built-in Gentle 16-bit PCM WAV Chimes =====

interface ChimeTone {
  freq: number;
  startSec: number;
  durSec: number;
  gain: number;
}

const CHIME_PROFILES: Record<EventSfxRuleId, readonly ChimeTone[]> = {
  // Bright major third ping (0.32s)
  shop_target_hit: [
    { freq: 1046.5, startSec: 0.0, durSec: 0.14, gain: 0.34 },
    { freq: 1318.51, startSec: 0.09, durSec: 0.23, gain: 0.38 },
  ],
  // Double gentle pulse alert (0.36s)
  prep_urgent_ready: [
    { freq: 880.0, startSec: 0.0, durSec: 0.13, gain: 0.34 },
    { freq: 880.0, startSec: 0.17, durSec: 0.19, gain: 0.36 },
  ],
  // Ascending triad chime (0.44s)
  self_gold_merge: [
    { freq: 783.99, startSec: 0.0, durSec: 0.14, gain: 0.32 },
    { freq: 987.77, startSec: 0.09, durSec: 0.15, gain: 0.34 },
    { freq: 1174.66, startSec: 0.18, durSec: 0.26, gain: 0.38 },
  ],
  // Resonant power bell (0.42s)
  boss_damage_milestone: [
    { freq: 659.25, startSec: 0.0, durSec: 0.18, gain: 0.36 },
    { freq: 987.77, startSec: 0.11, durSec: 0.31, gain: 0.40 },
  ],
  // Crisp tactical 3-ping (0.34s)
  assist_elite_kill: [
    { freq: 587.33, startSec: 0.0, durSec: 0.10, gain: 0.32 },
    { freq: 739.99, startSec: 0.07, durSec: 0.11, gain: 0.34 },
    { freq: 880.0, startSec: 0.14, durSec: 0.20, gain: 0.36 },
  ],
  // Shimmering fifth-octave bell (0.46s)
  teammate_milestone: [
    { freq: 523.25, startSec: 0.0, durSec: 0.14, gain: 0.30 },
    { freq: 783.99, startSec: 0.09, durSec: 0.15, gain: 0.32 },
    { freq: 1318.51, startSec: 0.18, durSec: 0.28, gain: 0.34 },
  ],
};

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function buildBuiltinEventChimeWavBytes(ruleId: EventSfxRuleId): Uint8Array {
  const sampleRate = 22050;
  const tones = CHIME_PROFILES[ruleId] ?? CHIME_PROFILES.shop_target_hit;
  const totalSec = tones.reduce((max, t) => Math.max(max, t.startSec + t.durSec), 0.32);
  const totalSamples = Math.max(1, Math.round(totalSec * sampleRate));
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // NumChannels = 1 (Mono)
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;
    for (const tone of tones) {
      if (t < tone.startSec || t > tone.startSec + tone.durSec) continue;
      const localT = t - tone.startSec;
      const attack = Math.min(1, localT / 0.012);
      const release = Math.min(1, (tone.durSec - localT) / 0.028);
      const decay = Math.exp(-4.6 * (localT / tone.durSec));
      const env = attack * release * decay;
      const omega = 2 * Math.PI * tone.freq;
      const wave = 0.84 * Math.sin(omega * localT) + 0.16 * Math.sin(omega * 2 * localT);
      sample += tone.gain * env * wave;
    }
    const clamped = Math.max(-0.98, Math.min(0.98, sample));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  return new Uint8Array(buffer);
}

const builtinChimeUrlCache = new Map<EventSfxRuleId, string>();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return typeof btoa === 'function' ? btoa(binary) : '';
}

export function getBuiltinEventChimeUrl(ruleId: EventSfxRuleId): string {
  const cached = builtinChimeUrlCache.get(ruleId);
  if (cached) return cached;
  const bytes = buildBuiltinEventChimeWavBytes(ruleId);
  let url = '';
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    url = URL.createObjectURL(new Blob([ab], { type: 'audio/wav' }));
  } else {
    const b64 = bytesToBase64(bytes);
    url = b64 ? `data:audio/wav;base64,${b64}` : '';
  }
  if (url) builtinChimeUrlCache.set(ruleId, url);
  return url;
}

// ===== Pure Trigger Evaluation Engine =====

export interface EventSfxRuntimeState {
  matchKey: string | null;
  initializedMatchKey: string | null;
  shopTriggerKeys: string[];
  prepUrgentRounds: number[];
  maxGoldenCountByKey: Record<string, number>;
  bossMilestoneKeys: string[];
  prevAssistEliteKills: number;
  seenBroadcastKeys: string[];
  lastTriggeredAt: Partial<Record<EventSfxRuleId, number>>;
}

export interface EventSfxEvalInput {
  report: BattleReport | null;
  live: boolean;
  targetKeys?: ReadonlySet<string>;
  bannedCovenants?: readonly string[];
  config: EventSfxConfig;
  nowMs: number;
  isLiteBrand?: boolean;
}

export interface EventSfxTriggerEvent {
  ruleId: EventSfxRuleId;
  detail: string;
}

export interface EventSfxEvalResult {
  nextState: EventSfxRuntimeState;
  triggers: EventSfxTriggerEvent[];
}

export function createEventSfxRuntimeState(
  preserveLastTriggeredAt?: Partial<Record<EventSfxRuleId, number>>,
): EventSfxRuntimeState {
  return {
    matchKey: null,
    initializedMatchKey: null,
    shopTriggerKeys: [],
    prepUrgentRounds: [],
    maxGoldenCountByKey: {},
    bossMilestoneKeys: [],
    prevAssistEliteKills: 0,
    seenBroadcastKeys: [],
    lastTriggeredAt: preserveLastTriggeredAt ? { ...preserveLastTriggeredAt } : {},
  };
}

function resolveSelfSeat(report: BattleReport | null): ReportSeat | null {
  if (!report) return null;
  if (report.self === 1 || report.self === 2 || report.self === 3 || report.self === 4) {
    return report.self;
  }
  return report.deckPool?.isSingle || isSoloMode(report.mode) ? 1 : null;
}

function getActiveRoundInfo(report: BattleReport): {
  roundNo: number;
  round: BattleRound | undefined;
  phase: string;
} {
  const latestRound = report.rounds.at(-1);
  const activeNo = report.current || latestRound?.number || 0;
  const activeRound = activeNo > 0
    ? (report.rounds.find(r => r.number === activeNo) ?? latestRound)
    : latestRound;
  const phase = (report.livePhase || activeRound?.phase || '').toLowerCase();
  return { roundNo: activeNo, round: activeRound, phase };
}

function canTriggerWithCooldown(
  lastTriggeredAt: Partial<Record<EventSfxRuleId, number>>,
  ruleId: EventSfxRuleId,
  nowMs: number,
  cooldownSec: number,
): boolean {
  const prevAt = lastTriggeredAt[ruleId];
  if (prevAt === undefined) return true;
  const cdMs = Math.max(0, cooldownSec) * 1000;
  return nowMs - prevAt >= cdMs;
}

export function evaluateEventSfxTriggers(
  prevState: EventSfxRuntimeState,
  input: EventSfxEvalInput,
): EventSfxEvalResult {
  const { report, live, targetKeys, config, nowMs, isLiteBrand = false } = input;

  if (!report || !live || isArchivedBattleReport(report)) {
    return {
      nextState: prevState.matchKey === null && prevState.initializedMatchKey === null
        ? prevState
        : createEventSfxRuntimeState(prevState.lastTriggeredAt),
      triggers: [],
    };
  }

  if (!config.enabled) {
    return { nextState: prevState, triggers: [] };
  }

  const matchKey = `${report.match ?? 0}:${report.mode ?? ''}`;
  const nextState: EventSfxRuntimeState = matchKey !== prevState.matchKey
    ? {
        ...createEventSfxRuntimeState(prevState.lastTriggeredAt),
        matchKey,
      }
    : {
        ...prevState,
        shopTriggerKeys: [...prevState.shopTriggerKeys],
        prepUrgentRounds: [...prevState.prepUrgentRounds],
        maxGoldenCountByKey: { ...prevState.maxGoldenCountByKey },
        bossMilestoneKeys: [...prevState.bossMilestoneKeys],
        seenBroadcastKeys: [...prevState.seenBroadcastKeys],
        lastTriggeredAt: { ...prevState.lastTriggeredAt },
      };

  const isFirstFrame = nextState.initializedMatchKey !== matchKey;
  nextState.initializedMatchKey = matchKey;

  const { roundNo: activeRoundNo, round: activeRound, phase: effectivePhase } = getActiveRoundInfo(report);
  if (effectivePhase === 'end' || (activeRound?.phase ?? '').toLowerCase() === 'end') {
    return { nextState, triggers: [] };
  }

  const selfSeat = resolveSelfSeat(report);
  const selfLineup = selfSeat !== null ? report.lineups[selfSeat] : undefined;
  const selfEliminated = selfSeat !== null && (
    report.eliminated[selfSeat] !== undefined || report.hp[selfSeat] === 0
  );
  const catalogNames = getActiveSeasonCatalog().charIdToOperator;
  const triggers: EventSfxTriggerEvent[] = [];

  const emitIfReady = (ruleId: EventSfxRuleId, detail: string) => {
    if (isFirstFrame) return;
    if (!config.rules[ruleId]?.enabled) return;
    if (!canTriggerWithCooldown(nextState.lastTriggeredAt, ruleId, nowMs, config.cooldownSec)) return;
    nextState.lastTriggeredAt[ruleId] = nowMs;
    triggers.push({ ruleId, detail });
  };

  // Rule 1: shop_target_hit (prep / special_prep)
  if ((effectivePhase === 'prep' || effectivePhase === 'special_prep') && selfLineup && selfLineup.shopGoods.length > 0) {
    const { chaseGold, ownedGolden } = collectChaseGoldTargets(report);
    const { isBlocked, targets: normalizedTargets } = resolveShopAlertKeys(report, targetKeys, isLiteBrand, input.bannedCovenants);

    const matchedKeys = new Set<string>();
    const matchedNames: string[] = [];
    for (const good of selfLineup.shopGoods) {
      if (good.kind !== 'operator') continue;
      const cid = good.charId?.trim() || '';
      const rawName = good.name?.trim() || (cid ? (catalogNames[cid] ?? '') : '');
      const normName = normalizeOperatorName(rawName);
      const isOwnedGolden = (cid ? ownedGolden.has(cid) : false)
        || (normName ? ownedGolden.has(normName) : false);
      const isChaseHit = (cid ? chaseGold.has(cid) : false)
        || (rawName ? chaseGold.has(rawName) : false)
        || (normName ? chaseGold.has(normName) : false);
      const isTargetHit = !isLiteBrand && (
        (cid ? normalizedTargets.has(cid) : false)
        || (rawName ? normalizedTargets.has(rawName) : false)
        || (normName ? normalizedTargets.has(normName) : false)
      );
      if (!isChaseHit && !isTargetHit) continue;
      const poolOp = report.deckPool?.operators.find(op => op.tier === good.tier
        && (op.personalSeat == null || op.personalSeat === selfSeat)
        && (cid ? op.charId === cid : normalizeOperatorName(op.name) === normName));
      if (isOwnedGolden || isBlocked(cid, normName, poolOp?.covenants)) continue;
      const key = cid || normName || rawName;
      if (!key) continue;
      if (!matchedKeys.has(key)) {
        matchedKeys.add(key);
        matchedNames.push(rawName || cid);
      }
    }

    if (matchedKeys.size > 0) {
      const shopRound = activeRoundNo || selfLineup.round || 0;
      const refreshSeq = selfLineup.refreshSeq ?? 0;
      const sortedKeys = [...matchedKeys].sort();
      const matchedCharIdsKey = sortedKeys.join(',');
      const compositeKey = `${shopRound}:${refreshSeq}:${matchedCharIdsKey}`;
      const seenSet = new Set(nextState.shopTriggerKeys);
      const hasNewMatchedChar = sortedKeys.some(k => !seenSet.has(`${shopRound}:${refreshSeq}:${k}`));
      if (!seenSet.has(compositeKey) && hasNewMatchedChar) {
        seenSet.add(compositeKey);
        for (const k of sortedKeys) {
          seenSet.add(`${shopRound}:${refreshSeq}:${k}`);
        }
        nextState.shopTriggerKeys = [...seenSet];
        emitIfReady('shop_target_hit', `商店命中：${matchedNames.slice(0, 3).join('、')}`);
      }
    }
  }

  // Rule 2: prep_urgent_ready (prep / special_prep, max 1x per round)
  if (
    (effectivePhase === 'prep' || effectivePhase === 'special_prep')
    && selfSeat !== null
    && !selfEliminated
  ) {
    const prepRound = activeRoundNo || selfLineup?.round || 0;
    if (prepRound > 0) {
      const prepReady = computePrepReadyState(report, { live: true });
      const isSoloBottleneck = Boolean(prepReady && prepReady.soloBottleneckSeat === selfSeat);
      const forceEndTs = report.prepForceEndTs;
      const remainingMs = typeof forceEndTs === 'number' && Number.isFinite(forceEndTs) && forceEndTs > 0
        ? forceEndTs * 1000 - nowMs
        : null;
      const selfGameState = report.playerGameStates?.[selfSeat];
      const selfConnState = report.playerConnStates?.[selfSeat];
      const isSelfOnline = selfConnState === undefined || selfConnState === 1;
      const isCountdownUrgent = Boolean(
        remainingMs !== null
        && remainingMs > 0
        && remainingMs <= 10_000
        && isSelfOnline
        && selfGameState !== 3,
      );
      if ((isSoloBottleneck || isCountdownUrgent) && !nextState.prepUrgentRounds.includes(prepRound)) {
        nextState.prepUrgentRounds.push(prepRound);
        emitIfReady(
          'prep_urgent_ready',
          isSoloBottleneck ? `R${prepRound} 3 等 1，仅剩本机未准备` : `R${prepRound} 备战剩余不足 10 秒未准备`,
        );
      }
    }
  }

  // Rule 3: self_gold_merge (new golden unit in deployed + bench)
  if (selfLineup) {
    const currGoldenCounts = new Map<string, number>();
    const displayNameByKey = new Map<string, string>();
    for (const unit of [...(selfLineup.deployed ?? []), ...(selfLineup.bench ?? [])]) {
      if (unit.isGolden !== true) continue;
      const cid = unit.charId?.trim() || '';
      const rawName = unit.name?.trim() || (cid ? (catalogNames[cid] ?? '') : '');
      const key = cid || normalizeOperatorName(rawName) || rawName;
      if (!key) continue;
      currGoldenCounts.set(key, (currGoldenCounts.get(key) ?? 0) + 1);
      if (!displayNameByKey.has(key)) displayNameByKey.set(key, rawName || key);
    }

    const newlyMergedNames: string[] = [];
    for (const [key, count] of currGoldenCounts) {
      const prevMax = nextState.maxGoldenCountByKey[key] ?? 0;
      if (count > prevMax) {
        nextState.maxGoldenCountByKey[key] = count;
        newlyMergedNames.push(displayNameByKey.get(key) ?? key);
      }
    }
    if (newlyMergedNames.length > 0) {
      emitIfReady('self_gold_merge', `合成精锐金卡：${newlyMergedNames.slice(0, 3).join('、')}`);
    }
  }

  // Rule 4: boss_damage_milestone (50% / 80% per Boss round)
  if (selfSeat !== null) {
    const seenBossSet = new Set(nextState.bossMilestoneKeys);
    let highestCrossed: { round: number; threshold: 50 | 80 } | null = null;
    for (const r of report.rounds) {
      const isBossRound = r.phase === 'boss' || report.bossRounds.includes(r.number) || hasBossDamage(r);
      if (!isBossRound) continue;
      const explicitPct = typeof r.bossPercent[selfSeat] === 'number' && Number.isFinite(r.bossPercent[selfSeat])
        ? r.bossPercent[selfSeat]
        : 0;
      const settlementPct = r.bossHp && r.bossHp > 0 && typeof r.bossDamage[selfSeat] === 'number'
        ? (r.bossDamage[selfSeat] / r.bossHp) * 100
        : 0;
      const selfPct = Math.max(explicitPct, settlementPct);
      for (const threshold of [50, 80] as const) {
        if (selfPct >= threshold) {
          const milestoneKey = `${r.number}:${threshold}`;
          if (!seenBossSet.has(milestoneKey)) {
            seenBossSet.add(milestoneKey);
            highestCrossed = { round: r.number, threshold };
          }
        }
      }
    }
    nextState.bossMilestoneKeys = [...seenBossSet];
    if (highestCrossed) {
      emitIfReady(
        'boss_damage_milestone',
        `R${highestCrossed.round} 首领削血突破 ${highestCrossed.threshold}%`,
      );
    }
  }

  // Rule 5: assist_elite_kill (cumulative self seat eliteKills strictly increases)
  if (selfSeat !== null) {
    let totalEliteKills = 0;
    for (const r of report.rounds) {
      if (!r.assistKillsByOperator) continue;
      for (const row of r.assistKillsByOperator) {
        if (row.seat === selfSeat && row.eliteKills > 0) {
          totalEliteKills += row.eliteKills;
        }
      }
    }
    if (totalEliteKills > nextState.prevAssistEliteKills) {
      const delta = totalEliteKills - nextState.prevAssistEliteKills;
      nextState.prevAssistEliteKills = totalEliteKills;
      emitIfReady('assist_elite_kill', `协防斩杀高危精英 +${delta}（本局累计 ${totalEliteKills}）`);
    }
  }

  // Rule 6: teammate_milestone (broadcastMilestones code 1 / 2 from other seats)
  if (selfSeat !== null && Array.isArray(report.broadcastMilestones) && report.broadcastMilestones.length > 0) {
    const seenBroadcastSet = new Set(nextState.seenBroadcastKeys);
    const newlySeen: Array<{ code: number; seat: number; round: number }> = [];
    for (const m of report.broadcastMilestones) {
      if (m.seat === selfSeat || (m.code !== 1 && m.code !== 2)) continue;
      const key = `${m.code}:${m.seat}:${m.round}`;
      if (!seenBroadcastSet.has(key)) {
        seenBroadcastSet.add(key);
        newlySeen.push(m);
      }
    }
    nextState.seenBroadcastKeys = [...seenBroadcastSet];
    if (newlySeen.length > 0) {
      const first = newlySeen[0];
      const seatLabel = report.names[first.seat]?.trim() || `${first.seat}号位`;
      const desc = first.code === 1
        ? `${seatLabel} 合出全场首金`
        : `${seatLabel} 抢先升至 6 本`;
      emitIfReady('teammate_milestone', desc);
    }
  }

  return { nextState, triggers };
}

export function getSelfSeatForReport(report: BattleReport | null): number | null {
  if (!report) return null;
  for (const s of REPORT_SEATS) {
    if (report.self === s) return s;
  }
  return resolveSelfSeat(report);
}
