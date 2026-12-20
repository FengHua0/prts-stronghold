// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useRef, useState } from 'react';
import { extractRawBannedOperators } from './battleReportData';
import { mergePacketBanFields, OcrReceiptGuard, packetBanFields, samePacketSession, type PacketBanFields } from './banSyncEvidence';
import { mapBannedBondsToCovenants, normalizeOperatorName } from './covenantBonds';
import type { CovenantOcrState, NpcapInstallState, ReportFeed, ReportStatus } from './battleReports';
import type { BanPickState } from '../utils/tacticalLogic';

export interface LightBattleSyncMeta {
  match: number | null;
  current: number | null;
  latestRound: number | null;
  latestRoundSettled?: boolean;
  matchEnded?: boolean;
  mode: string;
  bannedCovenants: string[];
  bannedOperators: string[];
  hasMatchActivity: boolean;
}

export interface GuideRoundFollowState {
  currentRound: number;
  autoFollowRound: boolean;
}

export function maxRoundForMode(mode: string): number {
  if (mode === 'mode_training_2') return 4;
  if (mode === 'mode_single_funny') return 9;
  return 15;
}

export function applyManualGuideRound(
  nextRound: number,
  liveRound: number | null,
): GuideRoundFollowState {
  const clamped = Math.max(1, Math.min(15, Math.trunc(nextRound || 1)));
  return {
    currentRound: clamped,
    autoFollowRound: liveRound === null ? true : clamped === liveRound,
  };
}

export function reconcileLiveGuideRound(
  prev: GuideRoundFollowState,
  prevLiveRound: number | null,
  nextLiveRound: number | null,
): GuideRoundFollowState {
  if (nextLiveRound === null) return prev;
  const clampedLive = Math.max(1, Math.min(15, Math.trunc(nextLiveRound)));
  if (prev.autoFollowRound) {
    return { currentRound: clampedLive, autoFollowRound: true };
  }
  // 用户之前提前预览了后续回合（例如 R3 时点看 R4），当实局回合追上或超过预览回合时自动恢复跟随
  if (
    prevLiveRound !== null
    && clampedLive !== prevLiveRound
    && prev.currentRound > prevLiveRound
    && clampedLive >= prev.currentRound
  ) {
    return { currentRound: clampedLive, autoFollowRound: true };
  }
  return prev;
}

export function catchUpGuideRoundOnExpand(
  prev: GuideRoundFollowState,
  liveRound: number | null,
): GuideRoundFollowState {
  if (liveRound === null || !Number.isFinite(liveRound) || liveRound < 1) {
    return prev;
  }
  const clampedLive = Math.max(1, Math.min(15, Math.trunc(liveRound)));
  if (prev.autoFollowRound) {
    return { currentRound: clampedLive, autoFollowRound: true };
  }
  if (prev.currentRound > clampedLive) {
    return prev;
  }
  if (prev.currentRound < clampedLive) {
    return { currentRound: clampedLive, autoFollowRound: true };
  }
  return prev;
}

export interface PacketSyncDecision {
  matchKey: string;
  packetBans: string[];
  packetBannedOperators: string[];
  hasPacketBans: boolean;
  hasLivePacketMatch: boolean;
  hasDownlink: boolean;
  liveRound: number | null;
  liveRoundConfirmed: boolean;
  shouldPauseAutoPoll: boolean;
  banFields?: PacketBanFields;
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export function readLightBattleSyncMeta(rawReport: unknown): LightBattleSyncMeta | null {
  const root = asObject(rawReport);
  const players = asObject(root?.players);
  const rounds = asObject(root?.rounds);
  if (!root || !players || !rounds) return null;

  const capture = asObject(root.capture);
  const config = asObject(root.battle_config);
  const match = typeof capture?.match === 'number' && Number.isFinite(capture.match) && capture.match >= 0
    ? capture.match
    : null;
  const rawRound = capture?.round;
  const current = typeof rawRound === 'number' && Number.isInteger(rawRound) && rawRound >= 1 && rawRound <= 15
    ? rawRound
    : null;
  const rawSelf = capture?.self;
  const selfSeat = typeof rawSelf === 'number' && Number.isInteger(rawSelf) && rawSelf >= 1 && rawSelf <= 4
    ? rawSelf
    : null;
  const mode = typeof config?.mode_id === 'string' ? config.mode_id.slice(0, 200) : '';
  const bannedCovenants = mapBannedBondsToCovenants(config?.banned_bonds);
  const { bannedOperators } = extractRawBannedOperators(root, selfSeat);

  let latestRound: number | null = null;
  let latestRoundSettled = false;
  let matchEnded = false;
  for (let r = 15; r >= 1; r--) {
    const row = asObject(rounds[r]);
    if (row) {
      latestRound = r;
      const phase = typeof row.phase === 'string' ? row.phase : '';
      const hasSelfFinish = (typeof row.self_leaks === 'number' && Number.isSafeInteger(row.self_leaks) && row.self_leaks >= 0)
        || (typeof row.unassigned_self_leaks === 'number' && Number.isSafeInteger(row.unassigned_self_leaks) && row.unassigned_self_leaks >= 0);
      const hasHelpFinish = row.assists_status === 'reported';
      matchEnded = phase === 'end';
      latestRoundSettled = !matchEnded && (hasSelfFinish || hasHelpFinish);
      break;
    }
  }

  const hasSpawnPlan = Array.isArray(root.spawn_plan) && root.spawn_plan.some(item => {
    const row = asObject(item);
    return row !== null
      && typeof row.round === 'number' && Number.isInteger(row.round) && row.round >= 1 && row.round <= 15
      && typeof row.enemy_id === 'string' && row.enemy_id.length > 0;
  });
  const lineups = asObject(root.lineups);
  const hasLineups = lineups !== null && [1, 2, 3, 4].some(s => asObject(lineups[s]) !== null);
  const hasDeckPool = asObject(root.deck_pool) !== null;
  const telemetry = asObject(root.telemetry);
  const telemetryRounds = asObject(telemetry?.rounds);
  const hasTelemetry = telemetry !== null && (
    (Array.isArray(telemetry.operators) && telemetry.operators.some(op => Boolean(asObject(op)?.char_id)))
    || (Array.isArray(telemetry.stage_devices) && telemetry.stage_devices.some(d => Boolean(asObject(d)?.unit_id)))
    || asObject(telemetry.enemy_pool) !== null
    || (telemetryRounds !== null && Object.keys(telemetryRounds).length > 0)
  );

  if (
    latestRound === null
    && config?.bans_confirmed !== true
    && !hasSpawnPlan
    && !mode
    && bannedCovenants.length === 0
    && bannedOperators.length === 0
    && !hasTelemetry
    && !hasLineups
    && !hasDeckPool
  ) {
    return null;
  }

  const hasMatchActivity = config?.bans_confirmed === true || current !== null
    || latestRound !== null
    || bannedCovenants.length > 0
    || bannedOperators.length > 0
    || hasLineups
    || hasTelemetry;

  return {
    match,
    current,
    latestRound,
    ...(latestRoundSettled ? { latestRoundSettled: true } : {}),
    ...(matchEnded ? { matchEnded: true } : {}),
    mode,
    bannedCovenants,
    bannedOperators,
    hasMatchActivity,
  };
}

export function resolvePacketSyncSnapshot(
  feed: ReportFeed,
  wasAutoPollPaused = false,
  previousMatchKey = '',
): PacketSyncDecision {
  let matchKey = '';
  let packetBans: string[] = [];
  let packetBannedOperators: string[] = [];
  let hasDownlink = false;
  let banFields: PacketBanFields = {};
  let liveRound: number | null = null;
  let liveRoundConfirmed = false;
  let hasMatchActivity = false;
  let matchEnded = false;

  if (feed.report) {
    const meta = readLightBattleSyncMeta(feed.report);
    if (meta) {
      matchKey = `${feed.reportRun}:${meta.match ?? 'live'}`;
      packetBans = meta.bannedCovenants;
      packetBannedOperators = meta.bannedOperators;
      banFields = packetBanFields(asObject(asObject(feed.report)?.battle_config), packetBans, packetBannedOperators);
      hasDownlink = Boolean(banFields.confirmed) || meta.current !== null || Boolean(meta.mode) || packetBans.length > 0 || packetBannedOperators.length > 0;
      hasMatchActivity = meta.hasMatchActivity;
      matchEnded = Boolean(meta.matchEnded);
      if (meta.current !== null && meta.current >= 1 && meta.current <= 15) {
        liveRound = meta.current;
        liveRoundConfirmed = true;
      } else if (meta.latestRound !== null && meta.latestRound >= 1 && meta.latestRound <= 15) {
        const modeMax = maxRoundForMode(meta.mode);
        liveRound = meta.latestRoundSettled && meta.latestRound < modeMax
          ? meta.latestRound + 1
          : meta.latestRound;
      }
    }
  }

  const isLiveMatch = Boolean(matchKey && !matchEnded && !feed.reportEnded && feed.status === 'listening');
  const hasPacketBans = Boolean(isLiveMatch && (packetBans.length > 0 || packetBannedOperators.length > 0));
  const hasLivePacketMatch = Boolean(
    isLiveMatch && (
      hasPacketBans
      || (liveRound !== null && liveRound >= 1)
      || (hasDownlink && hasMatchActivity)
    ),
  );
  const sameMatchKeptPaused = Boolean(isLiveMatch && wasAutoPollPaused && samePacketSession(previousMatchKey, matchKey));
  const shouldPauseAutoPoll = Boolean(
    hasLivePacketMatch || (isLiveMatch && sameMatchKeptPaused),
  );

  return {
    matchKey: isLiveMatch ? matchKey : '',
    packetBans: isLiveMatch ? packetBans : [],
    packetBannedOperators: isLiveMatch ? packetBannedOperators : [],
    hasPacketBans,
    hasLivePacketMatch,
    hasDownlink,
    liveRound: isLiveMatch ? liveRound : null,
    liveRoundConfirmed: isLiveMatch ? liveRoundConfirmed : false,
    shouldPauseAutoPoll,
    ...(isLiveMatch ? { banFields } : {}),
  };
}

export type OcrVisualStage = 'none' | 'detected' | 'scanning';

export interface BattleBanSyncState {
  available: boolean;
  ocrAvailable: boolean;
  status: ReportStatus | 'web';
  matchKey: string;
  bannedCovenants: string[];
  bannedOperators?: string[];
  syncSource: 'packet' | 'ocr' | null;
  hasDownlink: boolean;
  liveRound: number | null;
  liveRoundConfirmed: boolean;
  ocrStatus: CovenantOcrState['status'];
  ocrSource: CovenantOcrState['source'];
  ocrMessage: string;
  ocrProgress: number;
  ocrStageLabel: string;
  ocrSeenCount: number;
  ocrBannedOperatorCount?: number;
  ocrComplete: boolean;
  ocrVisualStage?: OcrVisualStage;
  packetPartial?: boolean;
  ocrNotice?: string;
  ocrPreviewId?: string;
  npcapInstalled?: boolean;
  npcapInstall?: NpcapInstallState;
}

export type BanScanDisplayPhase =
  | 'idle'
  | 'monitoring'
  | 'detected'
  | 'scanning'
  | 'partial'
  | 'complete'
  | 'verified'
  | 'error';

export type BanScanPillTone =
  | 'is-monitoring'
  | 'is-detected'
  | 'is-scanning'
  | 'is-partial'
  | 'is-complete';

export interface BanScanPill {
  tone: BanScanPillTone;
  label: string;
  dot?: boolean;
}

export interface BanScanDisplay {
  phase: BanScanDisplayPhase;
  stepIndex: -1 | 0 | 1 | 2 | 3;
  pill: BanScanPill | null;
}

export function deriveBanScanDisplay(sync: BattleBanSyncState): BanScanDisplay {
  const syncedBannedOpCount = sync.ocrBannedOperatorCount ?? sync.bannedOperators?.length ?? 0;
  const noDownlinkFallback = Boolean(
    sync.matchKey && !sync.hasDownlink && sync.npcapInstalled === false && sync.bannedCovenants.length === 0 && (sync.bannedOperators?.length ?? 0) === 0,
  );
  const synced = sync.bannedCovenants.length > 0
    || (sync.bannedOperators?.length ?? 0) > 0
    || sync.syncSource === 'ocr'
    || (sync.syncSource === 'packet' && Boolean(sync.matchKey) && !noDownlinkFallback);
  const stageLabel = sync.ocrStageLabel ?? '';
  const isSupplement = sync.ocrSource === 'auto' && stageLabel.includes('补');

  const isDetected = sync.ocrVisualStage === 'detected'
    || (
      sync.ocrStatus === 'scanning'
      && sync.ocrSource === 'auto'
      && sync.ocrProgress > 0
      && sync.ocrProgress < 45
      && !stageLabel.includes('补')
    );
  if (isDetected) {
    return {
      phase: 'detected',
      stepIndex: 1,
      pill: { tone: 'is-detected', label: '◈ 监测到新局' },
    };
  }

  if (sync.ocrVisualStage === 'scanning' || sync.ocrStatus === 'scanning') {
    const label = isSupplement
      ? '⚡ 补扫 Ban 位中…'
      : sync.ocrSource === 'auto'
        ? '⚡ 检测 Ban 位中…'
        : '⚡ 手动检测中…';
    return {
      phase: 'scanning',
      stepIndex: 2,
      pill: { tone: 'is-scanning', label },
    };
  }

  if (sync.syncSource === 'packet' && sync.packetPartial) {
    return { phase: 'partial', stepIndex: 2, pill: { tone: 'is-partial', label: '禁选已部分同步' } };
  }
  if (sync.syncSource === 'packet' && Boolean(sync.matchKey) && !noDownlinkFallback) {
    return {
      phase: 'verified',
      stepIndex: 3,
      pill: { tone: 'is-complete', label: '✓ Ban 位已复核' },
    };
  }

  if (sync.syncSource === 'ocr' && sync.ocrComplete) {
    return {
      phase: 'complete',
      stepIndex: 3,
      pill: { tone: 'is-complete', label: '✓ Ban 位检测完毕' },
    };
  }

  if (sync.syncSource === 'ocr' && !sync.ocrComplete) {
    return {
      phase: 'partial',
      stepIndex: 2,
      pill: {
        tone: 'is-partial',
        label: sync.ocrSeenCount === 0 && syncedBannedOpCount > 0
          ? `↻ 已识 ${syncedBannedOpCount} 禁选干员`
          : `↻ 待补齐 ${sync.ocrSeenCount}/26`,
      },
    };
  }

  if (!synced && sync.ocrAvailable && sync.liveRound === null) {
    return {
      phase: 'monitoring',
      stepIndex: 0,
      pill: { tone: 'is-monitoring', label: '自动监测中', dot: true },
    };
  }

  if (
    sync.ocrStatus === 'error'
    || ['permission', 'unavailable', 'incompatible', 'failed'].includes(sync.status)
  ) {
    return { phase: 'error', stepIndex: -1, pill: null };
  }

  return { phase: 'idle', stepIndex: -1, pill: null };
}

export type GuideStage = 'picker' | 'detail';
export type BanSyncSource = 'packet' | 'ocr';

export interface BanSyncPayload {
  matchKey: string;
  bannedCovenants: string[];
  bannedOperators?: string[];
  source: BanSyncSource;
  liveRound: number | null;
  manualResync?: boolean;
  ocrSource?: CovenantOcrState['source'];
  ocrIsSupplement?: boolean;
  ocrSessionId?: string;
  /** 已按本局的协议与补扫组装完成，空数组也能覆盖旧结果。 */
  resolved?: boolean;
  sameMatch?: boolean;
  newMatch?: boolean;
}

export interface CurrentGuideSyncState {
  matchSyncId: string;
  matchSyncSource: BanSyncSource | null;
  banState: BanPickState;
  currentRound: number;
  stage: GuideStage;
  preserveCompOnNewMatchPacket?: boolean;
  manualAddedOperators?: readonly string[];
  manualRemovedOperators?: readonly string[];
  manualAddedCovenants?: readonly string[];
  manualRemovedCovenants?: readonly string[];
}

export interface BanSyncAction {
  isNewMatch: boolean;
  nextBanState: BanPickState;
  nextMatchSyncId: string;
  nextMatchSyncSource: BanSyncSource | null;
  nextStage: GuideStage;
  resetCompAndRound: boolean;
  preserveSelectedComp?: boolean;
}

function dedupeOperators(items: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const key = normalizeOperatorName(trimmed) || trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function applyManualOperatorDiff(
  base: readonly string[],
  manualAdded?: readonly string[],
  manualRemoved?: readonly string[],
): string[] {
  const removedNorm = new Set((manualRemoved ?? []).map(op => normalizeOperatorName(op) || op));
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = normalizeOperatorName(trimmed) || trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  for (const op of base) {
    const key = normalizeOperatorName(op) || op;
    if (removedNorm.has(key)) continue;
    push(op);
  }
  for (const op of manualAdded ?? []) {
    push(op);
  }
  return out;
}

function applyManualCovenantDiff(
  base: readonly string[],
  manualAdded?: readonly string[],
  manualRemoved?: readonly string[],
): string[] {
  const removed = new Set(manualRemoved ?? []);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of base) {
    if (!item || removed.has(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  for (const item of manualAdded ?? []) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function normalizeBanSignature(
  matchKey: string,
  bannedCovenants: readonly string[],
  bannedOperators: readonly string[] = [],
): string {
  const covPart = [...new Set(bannedCovenants)].sort().join(',');
  const opPart = dedupeOperators(bannedOperators).map(op => normalizeOperatorName(op) || op).sort().join(',');
  return opPart ? `${matchKey}:${covPart}|ops:${opPart}` : `${matchKey}:${covPart}`;
}

function sameCovenantSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

function sameOperatorSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a.map(item => normalizeOperatorName(item) || item));
  const setB = new Set(b.map(item => normalizeOperatorName(item) || item));
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

export function decideBanSyncAction(
  incoming: BanSyncPayload,
  current: CurrentGuideSyncState,
): BanSyncAction {
  const normalizedIncomingBans = [...new Set(incoming.bannedCovenants)];
  const normalizedIncomingOps = dedupeOperators(incoming.bannedOperators ?? []);
  const hasIncomingOps = normalizedIncomingOps.length > 0;
  const sameBans = sameCovenantSet(current.banState.bannedCovenants, normalizedIncomingBans);
  const sameOps = sameOperatorSet(current.banState.bannedOperators, normalizedIncomingOps);
  const hasPreviousMatch = current.matchSyncId !== '';
  const matchKeyChanged = hasPreviousMatch && incoming.matchKey !== '' && incoming.matchKey !== current.matchSyncId;

  const isSameOcrSupplement =
    current.matchSyncSource === 'ocr'
    && incoming.source === 'ocr'
    && Boolean(incoming.ocrIsSupplement);

  const isOcrToPacketHandoff =
    current.matchSyncSource === 'ocr'
    && incoming.source === 'packet'
    && (sameBans || current.currentRound <= 2 || incoming.liveRound === null || incoming.liveRound <= 2);

  const isPacketToOcrOverride =
    current.matchSyncSource === 'packet'
    && incoming.source === 'ocr'
    && incoming.ocrSource !== 'auto'
    && current.currentRound <= 1;

  // R0 (down 802, capture.round=0 -> liveRound=null) -> R1 (down 300, liveRound=1) 平滑交接：
  // 同一局在 R0 期间已通过数据包同步禁选且玩家选定攻略阵容，进入 R1 即使 matchKey 由 :live/:0 补正为正式局号或补充自队禁选干员，也绝不触发 resetCompAndRound。
  const isR0ToR1PacketHandoff =
    current.matchSyncSource === 'packet'
    && incoming.source === 'packet'
    && incoming.liveRound === 1
    && current.currentRound <= 1
    && sameBans
    && (
      !matchKeyChanged
      || current.matchSyncId.endsWith(':live')
      || current.matchSyncId.endsWith(':0')
    )
    && (
      !hasIncomingOps
      || sameOps
      || current.banState.bannedOperators.every(op => {
        const key = normalizeOperatorName(op) || op;
        return normalizedIncomingOps.some(item => (normalizeOperatorName(item) || item) === key);
      })
    );

  let isNewMatch = false;
  if (!incoming.manualResync && matchKeyChanged && !isOcrToPacketHandoff && !isPacketToOcrOverride && !isSameOcrSupplement && !isR0ToR1PacketHandoff) {
    const bansDiffer = !sameBans || (hasIncomingOps && !sameOps);
    if (incoming.source === 'packet') {
      if (incoming.liveRound !== null && incoming.liveRound >= 2) {
        isNewMatch = false;
      } else if (incoming.liveRound === 1) {
        isNewMatch = current.currentRound >= 2 || bansDiffer;
      } else {
        isNewMatch = bansDiffer;
      }
    } else {
      isNewMatch = current.currentRound >= 2 || (bansDiffer && !incoming.ocrIsSupplement);
    }
  }

  if (incoming.sameMatch) isNewMatch = false;
  if (incoming.newMatch) isNewMatch = true;
  if (isNewMatch) {
    const preserveSelectedComp = Boolean(
      incoming.source === 'packet'
      && current.preserveCompOnNewMatchPacket
      && current.stage === 'detail',
    );
    return {
      isNewMatch: true,
      nextBanState: {
        bannedCovenants: normalizedIncomingBans,
        bannedOperators: normalizedIncomingOps,
      },
      nextMatchSyncId: incoming.matchKey,
      nextMatchSyncSource: incoming.source,
      nextStage: preserveSelectedComp ? 'detail' : 'picker',
      resetCompAndRound: true,
      ...(preserveSelectedComp ? { preserveSelectedComp: true } : {}),
    };
  }

  let nextBannedCovenants = normalizedIncomingBans;
  let nextBannedOperators = current.banState.bannedOperators;

  if (incoming.resolved) {
    nextBannedOperators = normalizedIncomingOps;
  } else if (incoming.source === 'ocr' && incoming.ocrIsSupplement) {
    const baseCovs = normalizedIncomingBans.length > 0
      ? normalizedIncomingBans
      : current.banState.bannedCovenants;
    nextBannedCovenants = (current.manualAddedCovenants?.length || current.manualRemovedCovenants?.length)
      ? applyManualCovenantDiff(baseCovs, current.manualAddedCovenants, current.manualRemovedCovenants)
      : baseCovs;
    const mergedOps = dedupeOperators([...current.banState.bannedOperators, ...normalizedIncomingOps]);
    nextBannedOperators = (current.manualAddedOperators?.length || current.manualRemovedOperators?.length)
      ? applyManualOperatorDiff(mergedOps, current.manualAddedOperators, current.manualRemovedOperators)
      : mergedOps;
  } else if (isOcrToPacketHandoff) {
    nextBannedCovenants = normalizedIncomingBans;
    nextBannedOperators = hasIncomingOps
      ? applyManualOperatorDiff(normalizedIncomingOps, current.manualAddedOperators, current.manualRemovedOperators)
      : current.banState.bannedOperators;
  } else if (incoming.manualResync) {
    nextBannedCovenants = normalizedIncomingBans;
    nextBannedOperators = incoming.bannedOperators === undefined ? current.banState.bannedOperators : normalizedIncomingOps;
  } else {
    if (
      incoming.source === 'ocr'
      && normalizedIncomingBans.length === 0
      && hasIncomingOps
      && current.banState.bannedCovenants.length > 0
    ) {
      nextBannedCovenants = current.banState.bannedCovenants;
    }
    if (hasIncomingOps) {
      if (
        current.matchSyncId === ''
        && !current.manualAddedOperators?.length
        && current.banState.bannedOperators.length > 0
      ) {
        nextBannedOperators = applyManualOperatorDiff(
          dedupeOperators([...normalizedIncomingOps, ...current.banState.bannedOperators]),
          undefined,
          current.manualRemovedOperators,
        );
      } else {
        nextBannedOperators = applyManualOperatorDiff(
          normalizedIncomingOps,
          current.manualAddedOperators,
          current.manualRemovedOperators,
        );
      }
    }
  }

  if (!incoming.manualResync) {
    nextBannedCovenants = applyManualCovenantDiff(nextBannedCovenants, current.manualAddedCovenants, current.manualRemovedCovenants);
    if (incoming.resolved) nextBannedOperators = applyManualOperatorDiff(nextBannedOperators, current.manualAddedOperators, current.manualRemovedOperators);
  }

  return {
    isNewMatch: false,
    nextBanState: {
      bannedCovenants: nextBannedCovenants,
      bannedOperators: nextBannedOperators,
    },
    nextMatchSyncId: incoming.matchKey || current.matchSyncId,
    nextMatchSyncSource: incoming.matchKey ? incoming.source : current.matchSyncSource,
    nextStage: current.stage,
    resetCompAndRound: false,
  };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameNpcapInstall(a: NpcapInstallState | undefined, b: NpcapInstallState | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.status === b.status && a.message === b.message && a.canFallbackCompat180 === b.canFallbackCompat180;
}

const CORE_COVENANT_ORDER = [
  '炎', '萨尔贡', '阿戈尔', '叙拉古', '卡西米尔', '维多利亚', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚',
] as const;
const SUB_COVENANT_ORDER = [
  '精准', '远见', '投资人', '突袭', '不屈', '调和', '协防干员', '独行', '绝技', '聚合',
  '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹',
] as const;
const ALL_COVENANT_ORDER = [...CORE_COVENANT_ORDER, ...SUB_COVENANT_ORDER];
const CORE_COVENANT_SET = new Set<string>(CORE_COVENANT_ORDER);
const LEGACY_OCR_SCROLL_HINT = '请向下滚动查看其余附加盟约后再次扫描';

/**
 * 面向存量桌面底壳（如 3.1.0 / 3.1.1）的前端热更补强：
 * 独立模拟·规程等级核心盟约始终为固定 5 激活 vs 5 受限（含低规程等级 Lv.1~5 的 0~3 附加受限局）。
 * 当旧底壳已识别 25/26、仅漏单字「炎」等 1 个核心盟约时，前端直接补齐第 10 个核心盟约并升级为 26/26 已读全。
 */
export function upgradeLegacySoloOcrState(ocr: CovenantOcrState): CovenantOcrState {
  if (
    ocr.complete
    || ocr.status !== 'incomplete'
    || !Array.isArray(ocr.seenCovenants)
    || ocr.seenCovenants.length !== 25
    || !Array.isArray(ocr.missingCovenants)
    || ocr.missingCovenants.length !== 1
    || !Array.isArray(ocr.bannedCovenants)
  ) {
    return ocr;
  }
  const missingCore = ocr.missingCovenants[0];
  if (!CORE_COVENANT_SET.has(missingCore)) return ocr;
  const seenSet = new Set(ocr.seenCovenants);
  const bannedSet = new Set(ocr.bannedCovenants);
  let activeCoreCount = 0;
  let bannedCoreCount = 0;
  for (const core of CORE_COVENANT_ORDER) {
    if (!seenSet.has(core)) continue;
    if (bannedSet.has(core)) bannedCoreCount++;
    else activeCoreCount++;
  }
  if (activeCoreCount === 5 && bannedCoreCount === 4) {
    bannedSet.add(missingCore);
  } else if (activeCoreCount === 4 && bannedCoreCount === 5) {
    bannedSet.delete(missingCore);
  } else {
    return ocr;
  }
  const nextBanned = ALL_COVENANT_ORDER.filter(name => bannedSet.has(name));
  const prefix = ocr.source === 'auto' ? '已自动识别本局' : '已识别本局';
  const stageLabel = ocr.source === 'auto' ? '已自动读全 26/26' : '已读全 26/26';
  return {
    ...ocr,
    id: `${ocr.id || 'ocr'}:solo26`,
    status: 'ready',
    complete: true,
    progress: 100,
    stageLabel,
    bannedCovenants: nextBanned,
    seenCovenants: [...ALL_COVENANT_ORDER],
    missingCovenants: [],
    message: `${prefix} ${nextBanned.length} 项受限盟约（26/26 已读全）：${nextBanned.join('、')}。`,
  };
}

/**
 * 清洗旧版桌面底壳传来的误导性 OCR 提示：
 * 当单屏已识别 23~25/26 仅漏 1~3 项时，提示核对重扫而非让 PC 玩家向下滚动。
 */
export function sanitizeDesktopOcrMessage(ocr: CovenantOcrState): string {
  const rawMessage = typeof ocr.message === 'string' ? ocr.message : '';
  if (
    !ocr.complete
    && rawMessage.includes(LEGACY_OCR_SCROLL_HINT)
    && Array.isArray(ocr.missingCovenants)
    && ocr.missingCovenants.length > 0
    && ocr.missingCovenants.length <= 3
  ) {
    const seenCount = Array.isArray(ocr.seenCovenants) ? ocr.seenCovenants.length : 0;
    const bannedCount = Array.isArray(ocr.bannedCovenants) ? ocr.bannedCovenants.length : 0;
    return `已识别 ${seenCount}/26（受限 ${bannedCount} 项；未看清：${ocr.missingCovenants.join('、')}，请确认画面无遮挡后点按重扫或直接在下方核对）。`;
  }
  return rawMessage;
}

export interface PacketSyncTransitionFlags {
  matchEndedOrLeft: boolean;
  matchKeySwitched: boolean;
  packetConfirmsBans: boolean;
  clearOcrFields: boolean;
}

export function reducePacketIntoBanSyncState(
  prev: BattleBanSyncState,
  feed: ReportFeed,
  decision: PacketSyncDecision,
  flags: PacketSyncTransitionFlags,
): BattleBanSyncState {
  const { matchKey, packetBans, packetBannedOperators, hasDownlink, liveRound, liveRoundConfirmed } = decision;
  const { matchEndedOrLeft, matchKeySwitched, packetConfirmsBans, clearOcrFields } = flags;
  const keepPreviousOcr = !matchKeySwitched && !matchEndedOrLeft && prev.syncSource === 'ocr';
  const prevBannedOps = prev.bannedOperators ?? [];
  const nextMatchKey = matchKey || (keepPreviousOcr ? prev.matchKey : '');
  const rawNextBanned = packetConfirmsBans ? packetBans : keepPreviousOcr ? prev.bannedCovenants : [];
  const rawNextBannedOps = packetConfirmsBans ? packetBannedOperators : keepPreviousOcr ? prevBannedOps : [];
  const nextBanned = sameStringList(prev.bannedCovenants, rawNextBanned) ? prev.bannedCovenants : rawNextBanned;
  const nextBannedOps = sameStringList(prevBannedOps, rawNextBannedOps) ? prevBannedOps : rawNextBannedOps;
  const nextSyncSource = packetConfirmsBans ? 'packet' : keepPreviousOcr ? 'ocr' : null;
  const packetPartial = packetConfirmsBans && !decision.banFields?.confirmed
    && (decision.banFields?.confirmed === false
      || decision.banFields?.covenants === undefined || decision.banFields.operators === undefined);
  const ocrMatches = !clearOcrFields || (
    prev.ocrStatus === 'idle'
    && prev.ocrSource === 'none'
    && prev.ocrMessage === ''
    && !prev.ocrNotice && !prev.ocrPreviewId
    && prev.ocrProgress === 0
    && prev.ocrStageLabel === ''
    && prev.ocrSeenCount === 0
    && (prev.ocrBannedOperatorCount ?? 0) === 0
    && prev.ocrComplete === false
    && (prev.ocrVisualStage ?? 'none') === 'none'
  );
  if (
    prev.available === true
    && prev.status === feed.status
    && prev.matchKey === nextMatchKey
    && prev.bannedCovenants === nextBanned
    && (prev.bannedOperators ?? prevBannedOps) === nextBannedOps
    && prev.syncSource === nextSyncSource
    && Boolean(prev.packetPartial) === packetPartial
    && prev.hasDownlink === hasDownlink
    && prev.liveRound === liveRound
    && prev.liveRoundConfirmed === liveRoundConfirmed
    && prev.npcapInstalled === feed.npcapInstalled
    && sameNpcapInstall(prev.npcapInstall, feed.npcapInstall)
    && ocrMatches
  ) {
    return prev;
  }
  return {
    ...prev,
    available: true,
    status: feed.status,
    matchKey: nextMatchKey,
    bannedCovenants: nextBanned,
    bannedOperators: nextBannedOps,
    syncSource: nextSyncSource,
    packetPartial,
    hasDownlink,
    liveRound,
    liveRoundConfirmed,
    npcapInstalled: feed.npcapInstalled,
    npcapInstall: feed.npcapInstall,
    ...(clearOcrFields
      ? {
          ocrStatus: 'idle' as const,
          ocrSource: 'none' as const,
          ocrMessage: '',
          ocrNotice: undefined,
          ocrPreviewId: undefined,
          ocrProgress: 0,
          ocrStageLabel: '',
          ocrSeenCount: 0,
          ocrBannedOperatorCount: 0,
          ocrComplete: false,
          ocrVisualStage: 'none' as const,
        }
      : {}),
  };
}

/**
 * 拦截旧版 3.1.x 底壳在 OCR 确认 `validOpening` 之前发出的瞬时 auto scanning 探测事件，
 * 避免游戏主界面 Live2D 等非盟约画面反复闪烁「监测到新局 → 检测 Ban 位中…」。
 * 手动/剪贴板扫描以及已确认部分 1/3 画面的滚动补扫（含「补」或未完结且已录 >0 项，或禁用干员页）正常放行。
 */
export function isUnverifiedAutoScanningState(ocr: CovenantOcrState): boolean {
  if (ocr.status !== 'scanning' || ocr.source !== 'auto') return false;
  if ((ocr.stageLabel ?? '').includes('补')) return false;
  if (ocr.scanMode === 'banned_operators') return false;
  const seenCount = Array.isArray(ocr.seenCovenants) ? ocr.seenCovenants.length : 0;
  const bannedOpCount = Array.isArray(ocr.bannedOperators) ? ocr.bannedOperators.length : 0;
  return (seenCount === 0 && bannedOpCount === 0) || Boolean(ocr.complete);
}

export interface OcrTransitionMemory {
  prevSyncSource: 'packet' | 'ocr' | null;
  prevOcrComplete: boolean;
  prevOcrSessionId: string;
  prevBannedCovenants: readonly string[];
  prevBannedOperators: readonly string[];
  packetActive: boolean;
}

export interface OcrTransitionResult {
  canApplyOcr: boolean;
  ocrIsSupplement: boolean;
  effectiveBannedCovenants: string[];
  effectiveBannedOperators: string[];
  nextOcrComplete: boolean;
  nextOcrSessionId: string;
  applySignature: string;
}

export function evaluateOcrSyncTransition(
  ocr: CovenantOcrState,
  mem: OcrTransitionMemory,
): OcrTransitionResult {
  const incomingOps = dedupeOperators(Array.isArray(ocr.bannedOperators) ? ocr.bannedOperators : []);
  const incomingCovs = [...new Set(Array.isArray(ocr.bannedCovenants) ? ocr.bannedCovenants : [])];
  const seenCount = Array.isArray(ocr.seenCovenants) ? ocr.seenCovenants.length : 0;
  const canApplyOcr = (ocr.status === 'ready' || ocr.status === 'incomplete')
    && (seenCount > 0 || incomingOps.length > 0)
    && (!mem.packetActive || ((ocr.source === 'manual' || ocr.source === 'clipboard') && ocr.pageVerified === true));

  const hasMatchingSessionId = Boolean(
    ocr.sessionId
    && mem.prevOcrSessionId
    && ocr.sessionId === mem.prevOcrSessionId,
  );
  const legacyIncompleteSupplement = !ocr.sessionId
    && !mem.prevOcrComplete
    && mem.prevBannedCovenants.every(b => incomingCovs.includes(b))
    && mem.prevBannedOperators.every(op => {
      const key = normalizeOperatorName(op) || op;
      return incomingOps.some(item => (normalizeOperatorName(item) || item) === key);
    });
  const ocrIsSupplement = mem.prevSyncSource === 'ocr'
    && (hasMatchingSessionId || legacyIncompleteSupplement);

  const effectiveBannedCovenants = ocrIsSupplement && seenCount === 0 && incomingCovs.length === 0
    ? [...mem.prevBannedCovenants]
    : incomingCovs;
  const effectiveBannedOperators = ocrIsSupplement
    ? dedupeOperators([...mem.prevBannedOperators, ...incomingOps])
    : incomingOps;
  const nextOcrComplete = ocrIsSupplement
    ? (mem.prevOcrComplete || Boolean(ocr.complete))
    : Boolean(ocr.complete);
  const nextOcrSessionId = ocr.sessionId || (ocrIsSupplement ? mem.prevOcrSessionId : '');
  const applySignature = `${normalizeBanSignature(ocr.id || nextOcrSessionId || 'ocr', effectiveBannedCovenants, effectiveBannedOperators)}:${nextOcrComplete ? '1' : '0'}`;

  return {
    canApplyOcr,
    ocrIsSupplement,
    effectiveBannedCovenants,
    effectiveBannedOperators,
    nextOcrComplete,
    nextOcrSessionId,
    applySignature,
  };
}

export function useBattleBanSync(
  onSync: (payload: BanSyncPayload) => void,
  options?: { externalFeed?: ReportFeed | null },
) {
  const api = window.electronAPI?.battleReports;
  const ocrApi = window.electronAPI?.covenantOcr;
  const hasExternalFeed = options !== undefined && 'externalFeed' in options;
  const externalFeed = options?.externalFeed;
  const [state, setState] = useState<BattleBanSyncState>({
    available: Boolean(api),
    ocrAvailable: Boolean(ocrApi),
    status: api ? 'starting' : 'web',
    matchKey: '',
    bannedCovenants: [],
    bannedOperators: [],
    syncSource: null,
    hasDownlink: false,
    liveRound: null,
    liveRoundConfirmed: false,
    ocrStatus: 'idle',
    ocrSource: 'none',
    ocrMessage: '',
    ocrProgress: 0,
    ocrStageLabel: '',
    ocrSeenCount: 0,
    ocrBannedOperatorCount: 0,
    ocrComplete: false,
    ocrVisualStage: 'none',
  });
  const onSyncRef = useRef(onSync);
  const mountedRef = useRef(true);
  const resetEpochRef = useRef(0);
  const guardRef = useRef(new OcrReceiptGuard());
  const packetFieldsRef = useRef<PacketBanFields>({});
  const restoredRef = useRef<BanSyncPayload | null>(null);
  const previewRef = useRef<CovenantOcrState | null>(null);
  const enteredAfterExitRef = useRef(false);
  const lastRoundRef = useRef<number | null>(null);
  const appliedPacketRef = useRef('');
  const appliedOcrRef = useRef('');
  const packetActiveRef = useRef(false);
  const wasLivePacketMatchRef = useRef(false);
  const autoPollPausedRef = useRef(false);
  const lastPacketMatchKeyRef = useRef('');
  const prevOcrStatusRef = useRef<CovenantOcrState['status']>('idle');
  const lastStableOcrRef = useRef<CovenantOcrState | null>(null);
  const prevSyncSourceRef = useRef<'packet' | 'ocr' | null>(null);
  const prevOcrCompleteRef = useRef(false);
  const prevOcrSessionIdRef = useRef('');
  const prevBannedRef = useRef<string[]>([]);
  const prevBannedOpsRef = useRef<string[]>([]);
  const lastChoreographedOcrIdRef = useRef('');
  const choreographyTimer1Ref = useRef<ReturnType<typeof setTimeout> | null>(null);
  const choreographyTimer2Ref = useRef<ReturnType<typeof setTimeout> | null>(null);
  onSyncRef.current = onSync;

  const clearChoreographyTimers = useCallback(() => {
    if (choreographyTimer1Ref.current !== null) {
      clearTimeout(choreographyTimer1Ref.current);
      choreographyTimer1Ref.current = null;
    }
    if (choreographyTimer2Ref.current !== null) {
      clearTimeout(choreographyTimer2Ref.current);
      choreographyTimer2Ref.current = null;
    }
  }, []);

  const acceptPacket = useCallback((feed: ReportFeed) => {
    const previous = lastPacketMatchKeyRef.current;
    const decision = resolvePacketSyncSnapshot(feed, autoPollPausedRef.current, previous);
    const { matchKey, liveRound, shouldPauseAutoPoll } = decision;
    const sameSession = samePacketSession(previous, matchKey);
    const active = decision.hasLivePacketMatch || (sameSession && wasLivePacketMatchRef.current);
    const matchEndedOrLeft = wasLivePacketMatchRef.current && !matchKey;
    const matchKeySwitched = Boolean(previous && matchKey && !sameSession);
    const changed = matchEndedOrLeft || matchKeySwitched;
    const starting = active && !wasLivePacketMatchRef.current;
    // A worker reconnect in an ongoing round is not a fresh draft. R0 :live/:0
    // becoming a numbered match must not discard the player's selection either.
    const freshMatch = active && (matchKeySwitched || enteredAfterExitRef.current)
      && (liveRound == null || liveRound <= 1);
    if (changed || starting) {
      resetEpochRef.current++;
      guardRef.current.invalidate();
      previewRef.current = null;
      if (changed) lastStableOcrRef.current = null;
    }
    if (changed) {
      packetFieldsRef.current = {};
      restoredRef.current = null;
      appliedOcrRef.current = appliedPacketRef.current = '';
      prevSyncSourceRef.current = null;
      prevBannedRef.current = [];
      prevBannedOpsRef.current = [];
      enteredAfterExitRef.current = true;
      void ocrApi?.reset().catch(() => {});
    }
    if (active) enteredAfterExitRef.current = false;
    wasLivePacketMatchRef.current = packetActiveRef.current = active;
    lastRoundRef.current = liveRound;
    // Do not downgrade an already-known numbered match for a transient :live frame.
    lastPacketMatchKeyRef.current = sameSession && /:(live|0)$/.test(matchKey) ? previous : matchKey;
    if (autoPollPausedRef.current !== shouldPauseAutoPoll) {
      autoPollPausedRef.current = shouldPauseAutoPoll;
      void ocrApi?.setAutoPoll(!shouldPauseAutoPoll).catch(() => {});
    }

    const fields = packetFieldsRef.current = active
      ? mergePacketBanFields(packetFieldsRef.current, decision.banFields ?? {})
      : packetFieldsRef.current;
    const packetConfirmsBans = active && (fields.covenants !== undefined || fields.operators !== undefined);
    // Keep a legitimate scan for a missing category. Never infer a zero from
    // the round number, a driver's presence, or a temporarily missing field.
    const bans = fields.covenants ?? prevBannedRef.current;
    const operators = fields.operators ?? prevBannedOpsRef.current;
    const key = lastPacketMatchKeyRef.current;
    const signature = normalizeBanSignature(key, bans, operators);
    const publish = packetConfirmsBans
      && (signature !== appliedPacketRef.current || prevSyncSourceRef.current !== 'packet');
    const clearOcrFields = changed || publish || (starting && prevSyncSourceRef.current !== 'ocr');
    if (clearOcrFields) {
      clearChoreographyTimers();
      prevOcrStatusRef.current = 'idle';
      prevOcrCompleteRef.current = false;
      prevOcrSessionIdRef.current = '';
      lastChoreographedOcrIdRef.current = '';
      previewRef.current = null;
    }
    if (packetConfirmsBans) {
      prevSyncSourceRef.current = 'packet';
      prevBannedRef.current = bans;
      prevBannedOpsRef.current = operators;
    }
    setState(prev => reducePacketIntoBanSyncState(prev, feed, {
      ...decision, matchKey: key, packetBans: bans, packetBannedOperators: operators, banFields: fields,
      hasDownlink: decision.hasDownlink || packetConfirmsBans,
    }, { matchEndedOrLeft, matchKeySwitched, packetConfirmsBans, clearOcrFields }));

    if (publish || freshMatch) {
      const payload: BanSyncPayload = {
        matchKey: key, bannedCovenants: bans, bannedOperators: operators,
        source: 'packet', liveRound, resolved: true,
        sameMatch: sameSession || (matchKeySwitched && !freshMatch),
        newMatch: freshMatch,
      };
      if (packetConfirmsBans) {
        appliedPacketRef.current = signature;
        restoredRef.current = payload;
      }
      onSyncRef.current(payload);
    }
  }, [clearChoreographyTimers, ocrApi]);

  useEffect(() => {
    if (!hasExternalFeed || !externalFeed) return;
    acceptPacket(externalFeed);
  }, [acceptPacket, externalFeed, hasExternalFeed]);

  type ReceiptOptions = { fromHydrate?: boolean; reply?: boolean; confirmedPreview?: boolean };
  const acceptOcrRef = useRef<((ocr: CovenantOcrState, opts?: ReceiptOptions) => void) | null>(null);
  useEffect(() => {
    let mounted = true;
    mountedRef.current = true;
    let changed = false;

    let ocrChanged = false;
    const acceptOcr = (rawOcr: CovenantOcrState, opts?: ReceiptOptions) => {
      if (!mounted || !rawOcr) return;
      const active = packetActiveRef.current;
      const fields = packetFieldsRef.current;
      const known = fields.covenants !== undefined || fields.operators !== undefined;
      const manual = rawOcr.source === 'manual' || rawOcr.source === 'clipboard';
      const origin = opts?.reply ? 'reply' : opts?.fromHydrate ? 'hydrate' : 'event';
      if (active && (rawOcr.source === 'auto' || opts?.fromHydrate)) return;
      const stable = lastStableOcrRef.current;
      // A cancelled or duplicate automatic supplement restores the previous
      // status only. Its old id must never become a fresh guide transaction.
      if (rawOcr.restored || (stable?.id && stable.id === rawOcr.id && rawOcr.status !== 'scanning')) {
        if (!guardRef.current.finishAutoProbe(rawOcr)) return;
        const display = stable?.id === rawOcr.id ? stable : null;
        prevOcrStatusRef.current = display?.status ?? 'idle';
        clearChoreographyTimers();
        setState(prev => ({
          ...prev, ocrStatus: display?.status ?? 'idle', ocrSource: display?.source ?? 'none',
          ocrVisualStage: 'none', ocrMessage: display?.message ?? '', ocrStageLabel: display?.stageLabel ?? '',
          ocrProgress: display?.progress ?? 0, ocrComplete: Boolean(display?.complete),
          ocrSeenCount: display?.seenCovenants?.length ?? 0, ocrBannedOperatorCount: display?.bannedOperators?.length ?? 0,
        }));
        return;
      }
      if (isUnverifiedAutoScanningState(rawOcr)) return;
      if (!opts?.confirmedPreview && !guardRef.current.accept(rawOcr, origin)) return;
      const terminal = rawOcr.status === 'ready' || rawOcr.status === 'incomplete';
      const invalid = rawOcr.pageVerified === false;
      const protectedField = known && (fields.confirmed ||
        (rawOcr.scanMode === 'banned_operators' ? fields.operators !== undefined : fields.covenants !== undefined));
      const incompleteRescan = manual && !rawOcr.pageVerified && !rawOcr.complete
        && rawOcr.scanMode !== 'banned_operators' && prevOcrCompleteRef.current;
      if (terminal && (invalid || incompleteRescan || (active && (!manual || protectedField || !rawOcr.pageVerified)))) {
        const hasPreviewData = rawOcr.scanMode === 'banned_operators'
          ? Boolean(rawOcr.bannedOperators?.length)
          : Boolean(rawOcr.seenCovenants?.length);
        const preview = !invalid && !incompleteRescan && manual && !protectedField && hasPreviewData && rawOcr.id;
        const prior = !known && stable ? upgradeLegacySoloOcrState(stable) : null;
        prevOcrStatusRef.current = prior?.status ?? 'idle';
        previewRef.current = preview ? rawOcr : null;
        clearChoreographyTimers();
        setState(prev => ({
          ...prev, ocrStatus: prior?.status ?? 'idle', ocrSource: prior?.source ?? 'none', ocrVisualStage: 'none',
          ocrMessage: prior?.message ?? '', ocrStageLabel: prior?.stageLabel ?? '', ocrProgress: prior?.progress ?? 0,
          ocrSeenCount: prior?.seenCovenants.length ?? 0, ocrComplete: Boolean(prior?.complete),
          ocrBannedOperatorCount: prior?.bannedOperators?.length ?? 0,
          ocrPreviewId: preview || undefined,
          ocrNotice: preview
            ? rawOcr.scanMode === 'banned_operators'
              ? `请核对本次识别的禁选干员（${rawOcr.bannedOperators?.length ?? 0} 名）。已同步的盟约会保留。`
              : `请核对本次识别的受限盟约（${rawOcr.bannedCovenants?.join('、') || '无'}）。已同步的干员会保留。`
            : known || prior ? '已保留本局同步的禁选，识别结果未覆盖。' : '未能确认禁选页面，请在开局信息页重新识别。',
        }));
        return;
      }
      if (terminal && (!rawOcr.id && !rawOcr.sessionId)) return;
      previewRef.current = null;
      const ocr = upgradeLegacySoloOcrState(rawOcr);
      const prevOcrStatus = prevOcrStatusRef.current;
      prevOcrStatusRef.current = ocr.status;
      const transition = evaluateOcrSyncTransition(ocr, {
        prevSyncSource: prevSyncSourceRef.current,
        prevOcrComplete: prevOcrCompleteRef.current,
        prevOcrSessionId: prevOcrSessionIdRef.current,
        prevBannedCovenants: prevBannedRef.current,
        prevBannedOperators: prevBannedOpsRef.current,
        packetActive: packetActiveRef.current,
      });
      const {
        canApplyOcr,
        ocrIsSupplement,
        effectiveBannedCovenants: scannedCovs,
        effectiveBannedOperators: scannedOps,
        nextOcrComplete,
        nextOcrSessionId,
        applySignature,
      } = transition;

      const effectiveBannedCovenants = fields.covenants ?? (active && ocr.scanMode === 'banned_operators'
        ? prevBannedRef.current : scannedCovs);
      const effectiveBannedOperators = fields.operators ?? (active && !scannedOps.length
        ? prevBannedOpsRef.current : scannedOps);
      const effectiveSource = known ? 'packet' as const : 'ocr' as const;
      const effectiveMatch = active ? lastPacketMatchKeyRef.current : (ocr.id || nextOcrSessionId);
      const seenCount = Array.isArray(ocr.seenCovenants) ? ocr.seenCovenants.length : 0;
      const nextBannedOpCount = effectiveBannedOperators.length;
      const derivedProgress = typeof ocr.progress === 'number' && Number.isFinite(ocr.progress)
        ? Math.max(0, Math.min(100, Math.round(ocr.progress)))
        : (nextOcrComplete ? 100 : (seenCount > 0 ? Math.min(96, Math.round((seenCount / 26) * 100)) : (nextBannedOpCount > 0 ? 50 : 0)));

      const nextStageLabel = ocr.stageLabel || (nextOcrComplete ? '已读全' : (seenCount > 0 ? `已识别 ${seenCount}/26` : (nextBannedOpCount > 0 ? `禁选干员 ${nextBannedOpCount} 人` : '')));
      const nextOcrMessage = sanitizeDesktopOcrMessage(ocr);
      const nextOcrSource: CovenantOcrState['source'] = ocr.source ?? 'none';

      const isRedundantIdenticalAuto = ocr.source === 'auto'
        && prevSyncSourceRef.current === 'ocr'
        && (prevOcrStatus === 'ready' || prevOcrStatus === 'incomplete')
        && prevOcrCompleteRef.current === nextOcrComplete
        && sameStringList(prevBannedRef.current, effectiveBannedCovenants)
        && sameStringList(prevBannedOpsRef.current, effectiveBannedOperators);

      if (canApplyOcr) {
        lastStableOcrRef.current = rawOcr;
        prevSyncSourceRef.current = effectiveSource;
        prevOcrCompleteRef.current = nextOcrComplete;
        prevOcrSessionIdRef.current = nextOcrSessionId;
        prevBannedRef.current = effectiveBannedCovenants;
        prevBannedOpsRef.current = effectiveBannedOperators;
        if (opts?.fromHydrate && ocr.id) {
          lastChoreographedOcrIdRef.current = ocr.id;
        }
      }

      // 兼容旧版 3.1.0/3.1.1 桌面底壳（后台自动识别直接跳 ready/incomplete 无 scanning 中间帧）：
      // 数据与右侧阵容筛选 0ms 立即生效，仅视觉阶段短暂串联 监测到新局(220ms) → 检测 Ban 位中…(300ms) → 检测完毕
      const shouldChoreograph = !opts?.fromHydrate
        && canApplyOcr
        && !isRedundantIdenticalAuto
        && (ocr.status === 'ready' || ocr.status === 'incomplete')
        && ocr.source === 'auto'
        && prevOcrStatus !== 'scanning'
        && Boolean(ocr.id)
        && ocr.id !== lastChoreographedOcrIdRef.current;

      let nextVisualStage: OcrVisualStage | undefined;
      if (shouldChoreograph) {
        clearChoreographyTimers();
        lastChoreographedOcrIdRef.current = ocr.id;
        if (prevOcrStatus === 'incomplete' || ocrIsSupplement) {
          nextVisualStage = 'scanning';
          choreographyTimer1Ref.current = setTimeout(() => {
            choreographyTimer1Ref.current = null;
            if (!mounted) return;
            setState(prev => (prev.ocrVisualStage && prev.ocrVisualStage !== 'none' ? { ...prev, ocrVisualStage: 'none' } : prev));
          }, 300);
        } else {
          nextVisualStage = 'detected';
          choreographyTimer1Ref.current = setTimeout(() => {
            choreographyTimer1Ref.current = null;
            if (!mounted) return;
            setState(prev => (prev.ocrVisualStage === 'detected' ? { ...prev, ocrVisualStage: 'scanning' } : prev));
          }, 220);
          choreographyTimer2Ref.current = setTimeout(() => {
            choreographyTimer2Ref.current = null;
            if (!mounted) return;
            setState(prev => (prev.ocrVisualStage && prev.ocrVisualStage !== 'none' ? { ...prev, ocrVisualStage: 'none' } : prev));
          }, 520);
        }
      } else if (
        prevOcrStatus === 'scanning'
        || ocr.status === 'scanning'
        || ocr.status === 'idle'
        || ocr.status === 'error'
        || ocr.source !== 'auto'
      ) {
        clearChoreographyTimers();
        nextVisualStage = 'none';
      }

      setState(prev => {
        const nextMatchKey = canApplyOcr
          ? effectiveMatch
          : prev.matchKey;
        const nextBanned = canApplyOcr
          ? (sameStringList(prev.bannedCovenants, effectiveBannedCovenants) ? prev.bannedCovenants : effectiveBannedCovenants)
          : prev.bannedCovenants;
        const prevOps = prev.bannedOperators ?? [];
        const nextBannedOps = canApplyOcr
          ? (sameStringList(prevOps, effectiveBannedOperators) ? prevOps : effectiveBannedOperators)
          : prevOps;
        const nextSyncSource = canApplyOcr ? effectiveSource : prev.syncSource;
        const resolvedVisualStage: OcrVisualStage = nextVisualStage ?? prev.ocrVisualStage ?? 'none';
        const effectiveSeenCount = ocrIsSupplement ? Math.max(prev.ocrSeenCount, seenCount) : seenCount;
        if (
          prev.ocrAvailable === true && !prev.ocrNotice && !prev.ocrPreviewId
          && prev.ocrStatus === ocr.status
          && prev.ocrSource === nextOcrSource
          && prev.ocrMessage === nextOcrMessage
          && prev.ocrProgress === derivedProgress
          && prev.ocrStageLabel === nextStageLabel
          && prev.ocrSeenCount === effectiveSeenCount
          && (prev.ocrBannedOperatorCount ?? 0) === nextBannedOpCount
          && prev.ocrComplete === nextOcrComplete
          && (prev.ocrVisualStage ?? 'none') === resolvedVisualStage
          && prev.matchKey === nextMatchKey
          && prev.bannedCovenants === nextBanned
          && (prev.bannedOperators ?? prevOps) === nextBannedOps
          && prev.syncSource === nextSyncSource
        ) {
          return prev;
        }
        return {
          ...prev,
          ocrAvailable: true,
          ocrNotice: undefined,
          ocrPreviewId: undefined,
          ocrStatus: ocr.status,
          ocrSource: nextOcrSource,
          ocrMessage: nextOcrMessage,
          ocrProgress: derivedProgress,
          ocrStageLabel: nextStageLabel,
          ocrSeenCount: effectiveSeenCount,
          ocrBannedOperatorCount: nextBannedOpCount,
          ocrComplete: nextOcrComplete,
          ocrVisualStage: resolvedVisualStage,
          ...(canApplyOcr ? {
            matchKey: nextMatchKey,
            bannedCovenants: nextBanned,
            bannedOperators: nextBannedOps,
            syncSource: nextSyncSource,
          } : {}),
        };
      });

      if (canApplyOcr && (ocr.id || nextOcrSessionId) && applySignature !== appliedOcrRef.current) {
        appliedOcrRef.current = applySignature;
        const payload: BanSyncPayload = {
          matchKey: effectiveMatch,
          bannedCovenants: effectiveBannedCovenants,
          bannedOperators: effectiveBannedOperators,
          source: effectiveSource,
          liveRound: active ? lastRoundRef.current : null,
          ocrSource: nextOcrSource,
          ocrIsSupplement,
          sameMatch: active,
          resolved: true,
          ...(nextOcrSessionId ? { ocrSessionId: nextOcrSessionId } : {}),
        };
        restoredRef.current = payload;
        if (known) appliedPacketRef.current = normalizeBanSignature(effectiveMatch, effectiveBannedCovenants, effectiveBannedOperators);
        if (!active) enteredAfterExitRef.current = false;
        onSyncRef.current(payload);
      }
    };
    acceptOcrRef.current = acceptOcr;

    const unsubs: (() => void)[] = [];
    if (api && !hasExternalFeed) {
      unsubs.push(api.onState(feed => {
        changed = true;
        if (mounted) acceptPacket(feed);
      }));
      void api.getState().then(feed => { if (mounted && !changed) acceptPacket(feed); }).catch(() => {
        if (mounted && !changed) setState(prev => ({ ...prev, status: 'failed' }));
      });
    }
    if (ocrApi) {
      const hydrateEpoch = resetEpochRef.current;
      const hydrateRevision = guardRef.current.version;
      unsubs.push(ocrApi.onState(ocr => { ocrChanged = true; acceptOcr(ocr); }));
      void ocrApi.getState().then(ocr => {
        if (mounted && !ocrChanged && hydrateRevision === guardRef.current.version
          && hydrateEpoch === resetEpochRef.current && ocr.status !== 'idle') {
          acceptOcr(ocr, { fromHydrate: true });
        }
      }).catch(() => {});
      if (!autoPollPausedRef.current) {
        void ocrApi.setAutoPoll(true).catch(() => {});
      }
    }
    return () => {
      mounted = false;
      mountedRef.current = false;
      clearChoreographyTimers();
      acceptOcrRef.current = null;
      for (const fn of unsubs) fn();
    };
  }, [acceptPacket, api, clearChoreographyTimers, hasExternalFeed, ocrApi]);

  const resync = useCallback(() => {
    const saved = restoredRef.current;
    if (saved) onSyncRef.current({ ...saved, manualResync: true, sameMatch: true, newMatch: false });
  }, []);

  const acceptPreview = useCallback(() => {
    const preview = previewRef.current;
    if (!preview || !packetActiveRef.current || state.ocrPreviewId !== preview.id) return;
    previewRef.current = null;
    acceptOcrRef.current?.({ ...preview, pageVerified: true }, { confirmedPreview: true });
  }, [state.ocrPreviewId]);

  const reset = useCallback(() => {
    resetEpochRef.current++;
    guardRef.current.invalidate();
    restoredRef.current = previewRef.current = null;
    lastStableOcrRef.current = null;
    packetFieldsRef.current = {};
    enteredAfterExitRef.current = false;
    lastRoundRef.current = null;
    clearChoreographyTimers();
    appliedPacketRef.current = '';
    appliedOcrRef.current = '';
    packetActiveRef.current = false;
    wasLivePacketMatchRef.current = false;
    autoPollPausedRef.current = false;
    lastPacketMatchKeyRef.current = '';
    prevOcrStatusRef.current = 'idle';
    prevSyncSourceRef.current = null;
    prevOcrCompleteRef.current = false;
    prevOcrSessionIdRef.current = '';
    prevBannedRef.current = [];
    prevBannedOpsRef.current = [];
    lastChoreographedOcrIdRef.current = '';
    void ocrApi?.reset().catch(() => {});
    void ocrApi?.setAutoPoll(true).catch(() => {});
    setState(prev => ({
      ...prev,
      matchKey: '',
      bannedCovenants: [],
      bannedOperators: [],
      syncSource: null,
      packetPartial: false,
      ocrNotice: undefined,
      ocrPreviewId: undefined,
      ocrStatus: 'idle',
      ocrSource: 'none',
      ocrMessage: '',
      ocrProgress: 0,
      ocrStageLabel: '',
      ocrSeenCount: 0,
      ocrBannedOperatorCount: 0,
      ocrComplete: false,
      ocrVisualStage: 'none',
    }));
  }, [clearChoreographyTimers, ocrApi]);

  const scan = useCallback(async (clipboard: boolean) => {
    if (!ocrApi) return;
    const epoch = resetEpochRef.current;
    const revision = guardRef.current.beginManual();
    const current = () => mountedRef.current && epoch === resetEpochRef.current && revision === guardRef.current.version;
    previewRef.current = null;
    clearChoreographyTimers();
    prevOcrStatusRef.current = 'scanning';
    setState(prev => ({
      ...prev, ocrNotice: undefined, ocrPreviewId: undefined,
      ocrStatus: 'scanning', ocrSource: clipboard ? 'clipboard' : 'manual',
      ocrProgress: clipboard ? 12 : 20, ocrVisualStage: 'none',
      ocrStageLabel: clipboard ? '读取剪贴板截图' : '监测画面中…',
      ocrMessage: clipboard ? '正在识别剪贴板截图中的盟约…' : '正在捕获游戏画面并定位开局盟约区…',
    }));
    try {
      const next = await (clipboard ? ocrApi.scanClipboard() : ocrApi.scanWindow());
      if (current() && next) acceptOcrRef.current?.(next, { reply: true });
    } catch {
      if (!current()) return;
      prevOcrStatusRef.current = 'error';
      setState(prev => prev.ocrStatus !== 'scanning' ? prev : {
        ...prev, ocrStatus: 'error', ocrProgress: 0, ocrStageLabel: '识别未完成',
        ocrMessage: clipboard ? '剪贴板截图识别失败，请重试。' : 'OCR 识别调用失败，请重试。',
        ocrVisualStage: 'none',
      });
    }
  }, [clearChoreographyTimers, ocrApi]);
  const scanWindow = useCallback(() => scan(false), [scan]);
  const scanClipboard = useCallback(() => scan(true), [scan]);

  return { sync: state, resync, reset, scanWindow, scanClipboard, acceptPreview };
}
