// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BattleBanSyncState } from './battleBanSync';
import type { RadioBundle } from './tacticalRadioBundle';
import {
  advanceQueue, bindRadioQueue, chooseRadioTrack, cleanTrackIds, isRotation, markPlaylistEnded,
  playbackMode as cleanPlaybackMode, selectedTracks, withTracks,
  type RadioPickerTarget, type RadioQueue, type RadioTrackId,
} from './tacticalRadioPlaylist';
import { REPORT_SEATS, type BattleReport, type BattleRound } from './battleReportData';
import { isArchivedBattleReport } from './battleReports';
import { isSoloMode } from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import { mergeProtocolBossOperatorRows } from './hudTelemetryViewModel';
import {
  EVENT_SFX_DUCK_ATTACK_MS,
  EVENT_SFX_DUCK_FACTOR,
  EVENT_SFX_DUCK_HOLD_MS,
  EVENT_SFX_DUCK_RELEASE_MS,
  EVENT_SFX_STORAGE_KEY,
  createEventSfxRuntimeState,
  defaultEventSfxConfig,
  evaluateEventSfxTriggers,
  getBuiltinEventChimeUrl,
  restoreEventSfxConfig,
  type EventSfxConfig,
  type EventSfxRuleId,
  type EventSfxRuntimeState,
} from './tacticalEventSfx';

export type RadioPresetId = 'clip1' | 'clip2' | 'clip3' | 'clip4';
export type RadioPlaybackMode = 'loop' | 'once' | 'list' | 'shuffle';
export type RadioSlotId = 'bp' | 'prep' | 'boss' | 'combat';
export type RadioLivePhase = 'idle' | RadioSlotId;
export type RadioEventSlotId = 'selfKo' | 'allyKo';
export type OperatorRadioSlotKind = 'bossTop1' | 'golden' | 'deployed';
export type BossTop1HoldSec = 6 | 10 | 15;

export interface RadioPresetMeta {
  id: RadioPresetId;
  shortLabel: string;
  title: string;
  tag: string;
  assetPath: string;
}

export interface RadioSlotMeta {
  id: RadioSlotId;
  code: string;
  title: string;
  triggerDesc: string;
  accent: 'yellow' | 'cyan' | 'red' | 'slate';
  defaultEnabled: boolean;
  defaultPreset: RadioPresetId;
}

export interface RadioEventSlotMeta {
  id: RadioEventSlotId;
  code: string;
  title: string;
  triggerDesc: string;
  accent: 'red' | 'yellow';
}

export interface OperatorRadioSlotMeta {
  id: OperatorRadioSlotKind;
  code: string;
  title: string;
  hint: string;
}

export interface CustomTrackMeta {
  id: string;
  name: string;
  size: number;
  addedAt: number;
}

export interface RadioSlotConfig {
  playlist?: RadioTrackId[];
  enabled: boolean;
  playbackMode: RadioPlaybackMode;
  source: 'preset' | 'custom';
  presetId: RadioPresetId;
  customTrackId?: string;
  customName?: string;
  customSize?: number;
}

export interface RadioOptionalSlotConfig {
  playlist?: RadioTrackId[];
  enabled: boolean;
  playbackMode?: RadioPlaybackMode;
  source: 'none' | 'custom' | 'preset';
  presetId?: RadioPresetId;
  customTrackId?: string;
  customName?: string;
  customSize?: number;
}

export interface OperatorRadioEntry {
  charId: string;
  name: string;
  slots: Record<OperatorRadioSlotKind, RadioOptionalSlotConfig>;
}

export interface TacticalRadioConfig {
  enabled: boolean;
  volume: number; // 0..1
  crossfadeMs: number;
  slots: Record<RadioSlotId, RadioSlotConfig>;
  eventSlots: Record<RadioEventSlotId, RadioOptionalSlotConfig>;
  operatorBgmEnabled: boolean;
  bossTop1HoldSec: BossTop1HoldSec;
  operatorEntries: OperatorRadioEntry[];
  customTracks: CustomTrackMeta[];
}

export const RADIO_STORAGE_KEY = 'prts:tactical-radio:v1';
export const RADIO_MAX_UPLOAD_BYTES = 40 * 1024 * 1024; // 40 MiB safety limit
export const BOSS_TOP1_HOLD_OPTIONS: readonly BossTop1HoldSec[] = [6, 10, 15] as const;
export const BOSS_TOP1_LOCK_MS = 20_000;
export const OPERATOR_SLOT_LOCK_MS = 15_000;
export const ALLY_KO_DUCK_FACTOR = 0.25;
export const ALLY_KO_MAX_MS = 12_000;
export const ALLY_KO_RESTORE_MS = 300;

export const RADIO_PRESETS: readonly RadioPresetMeta[] = [
  { id: 'clip1', shortLabel: 'Clip 1', title: 'BP 交锋 I', tag: 'S赛 BP 燃曲 · 2:00', assetPath: 'assets/bgm/clip1.mp3' },
  { id: 'clip2', shortLabel: 'Clip 2', title: 'BP 交锋 II', tag: '强节奏节拍 · 2:00', assetPath: 'assets/bgm/clip2.mp3' },
  { id: 'clip3', shortLabel: 'Clip 3', title: '战术压境', tag: '电子推进 · 2:00', assetPath: 'assets/bgm/clip3.mp3' },
  { id: 'clip4', shortLabel: 'Clip 4', title: '决胜时刻', tag: '史诗管弦 · 2:00', assetPath: 'assets/bgm/clip4.mp3' },
] as const;

export const RADIO_SLOTS: readonly RadioSlotMeta[] = [
  {
    id: 'bp',
    code: 'SLOT 01',
    title: '开局选人 / BP 禁选',
    triggerDesc: '检测到开局禁选画面或进入对局加载阶段时自动触发',
    accent: 'yellow',
    defaultEnabled: true,
    defaultPreset: 'clip1',
  },
  {
    id: 'prep',
    code: 'SLOT 02',
    title: '备战 / 特殊休整选购',
    triggerDesc: '进入每回合商店备战或特殊休整选购阶段时自动触发',
    accent: 'cyan',
    defaultEnabled: true,
    defaultPreset: 'clip3',
  },
  {
    id: 'boss',
    code: 'SLOT 03',
    title: 'R14 / R15 首领攻坚战',
    triggerDesc: '进入 R14 / R15 首领战时自动淡入，击破或回合结束后平滑淡出',
    accent: 'red',
    defaultEnabled: true,
    defaultPreset: 'clip4',
  },
  {
    id: 'combat',
    code: 'SLOT 04',
    title: '本路 / 协防防守战',
    triggerDesc: '进入本路防守或队友协防战斗时触发；默认关闭以保留游戏原声',
    accent: 'slate',
    defaultEnabled: false,
    defaultPreset: 'clip2',
  },
] as const;

export const RADIO_EVENT_SLOTS: readonly RadioEventSlotMeta[] = [
  {
    id: 'selfKo',
    code: 'EVENT E1',
    title: '本方阵亡退场曲',
    triggerDesc: '本方博士退场时优先播放，默认单次。循环和轮换在对局结束时停止',
    accent: 'red',
  },
  {
    id: 'allyKo',
    code: 'EVENT E2',
    title: '他席淘汰提示音',
    triggerDesc: '其他博士退场时压低主曲，最多播放 12 秒。轮换模式下次接着播',
    accent: 'yellow',
  },
] as const;

export const OPERATOR_SLOT_METAS: readonly OperatorRadioSlotMeta[] = [
  {
    id: 'bossTop1',
    code: '①',
    title: 'Boss 榜一',
    hint: '首领战本方稳居第 1 达阈值时接管',
  },
  {
    id: 'golden',
    code: '②',
    title: '升精锐',
    hint: '合成二星精锐金卡时触发',
  },
  {
    id: 'deployed',
    code: '③',
    title: '上阵',
    hint: '部署在棋盘上阵区时播放',
  },
] as const;

const PRESET_SET = new Set<string>(RADIO_PRESETS.map(p => p.id));

export function isPresetId(value: unknown): value is RadioPresetId {
  return typeof value === 'string' && PRESET_SET.has(value);
}

export function getPresetMeta(id: RadioPresetId): RadioPresetMeta {
  return RADIO_PRESETS.find(p => p.id === id) ?? RADIO_PRESETS[0];
}

export function getSlotMeta(id: RadioSlotId): RadioSlotMeta {
  return RADIO_SLOTS.find(s => s.id === id) ?? RADIO_SLOTS[0];
}

export function getEventSlotMeta(id: RadioEventSlotId): RadioEventSlotMeta {
  return RADIO_EVENT_SLOTS.find(s => s.id === id) ?? RADIO_EVENT_SLOTS[0];
}

export function getOperatorSlotMeta(id: OperatorRadioSlotKind): OperatorRadioSlotMeta {
  return OPERATOR_SLOT_METAS.find(s => s.id === id) ?? OPERATOR_SLOT_METAS[0];
}

export function sanitizeBossTop1HoldSec(value: unknown): BossTop1HoldSec {
  return value === 6 || value === 10 || value === 15 ? value : 10;
}

export function defaultSlotConfig(slotId: RadioSlotId): RadioSlotConfig {
  const meta = getSlotMeta(slotId);
  return {
    enabled: meta.defaultEnabled,
    playbackMode: 'loop',
    source: 'preset',
    presetId: meta.defaultPreset,
  };
}

export function defaultOptionalSlotConfig(): RadioOptionalSlotConfig {
  return {
    enabled: false,
    source: 'none',
  };
}

export function defaultOperatorSlotConfig(): RadioOptionalSlotConfig {
  return { ...defaultOptionalSlotConfig(), playbackMode: 'loop' };
}

export function createOperatorRadioEntry(charId: string, name: string): OperatorRadioEntry {
  return {
    charId: charId.trim().slice(0, 64),
    name: name.trim().slice(0, 64),
    slots: {
      bossTop1: defaultOperatorSlotConfig(),
      golden: defaultOperatorSlotConfig(),
      deployed: defaultOperatorSlotConfig(),
    },
  };
}

export function isOptionalSlotValid(slot: RadioOptionalSlotConfig | undefined | null): boolean {
  if (!slot || slot.source === 'none') return false;
  if (slot.source === 'preset') return Boolean(slot.presetId && isPresetId(slot.presetId));
  if (slot.source === 'custom') return Boolean(slot.customName && slot.customName.trim());
  return false;
}

export function isOptionalSlotPlayable(slot: RadioOptionalSlotConfig | undefined | null): boolean {
  return Boolean(slot?.enabled && isOptionalSlotValid(slot));
}

export function isOptionalSlotCustomized(slot: RadioOptionalSlotConfig): boolean {
  return slot.playbackMode === 'once' || isRotation(slot.playbackMode) || slot.enabled || slot.source !== 'none' || Boolean(slot.customName) || Boolean(slot.presetId);
}

export function defaultRadioConfig(): TacticalRadioConfig {
  return {
    enabled: false,
    volume: 0.65,
    crossfadeMs: 800,
    slots: {
      bp: defaultSlotConfig('bp'),
      prep: defaultSlotConfig('prep'),
      boss: defaultSlotConfig('boss'),
      combat: defaultSlotConfig('combat'),
    },
    eventSlots: {
      selfKo: defaultOptionalSlotConfig(),
      allyKo: defaultOptionalSlotConfig(),
    },
    operatorBgmEnabled: false,
    bossTop1HoldSec: 10,
    operatorEntries: [],
    customTracks: [],
  };
}

function sanitizeOptionalSlot(
  raw: unknown,
  customTracks: readonly CustomTrackMeta[],
  trackIdSet: ReadonlySet<string>,
): RadioOptionalSlotConfig {
  if (!raw || typeof raw !== 'object') return defaultOptionalSlotConfig();
  const entry = raw as Record<string, unknown>;
  if (entry.source === 'preset') {
    if (!isPresetId(entry.presetId)) return defaultOptionalSlotConfig();
    return {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : false,
      source: 'preset',
      presetId: entry.presetId,
    };
  }
  if (entry.source === 'custom') {
    const customTrackId = typeof entry.customTrackId === 'string' && trackIdSet.has(entry.customTrackId)
      ? entry.customTrackId
      : undefined;
    const linkedTrack = customTrackId ? customTracks.find(t => t.id === customTrackId) : undefined;
    const customName = linkedTrack?.name
      ?? (typeof entry.customName === 'string' && entry.customName.trim()
        ? entry.customName.trim().slice(0, 120)
        : undefined);
    if (!customName) return defaultOptionalSlotConfig();
    const customSize = linkedTrack?.size
      ?? (typeof entry.customSize === 'number' && Number.isSafeInteger(entry.customSize) && entry.customSize > 0
        ? entry.customSize
        : undefined);
    return {
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : false,
      source: 'custom',
      ...(customTrackId ? { customTrackId } : {}),
      customName,
      ...(customSize ? { customSize } : {}),
    };
  }
  return defaultOptionalSlotConfig();
}

export function restoreRadioConfig(raw: string | null): TacticalRadioConfig {
  const base = defaultRadioConfig();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    const enabled = typeof parsed.enabled === 'boolean' ? parsed.enabled : base.enabled;
    const volume = typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
      ? Math.max(0, Math.min(1, parsed.volume))
      : base.volume;
    const crossfadeMs = typeof parsed.crossfadeMs === 'number' && Number.isFinite(parsed.crossfadeMs)
      ? Math.max(0, Math.min(3000, Math.round(parsed.crossfadeMs)))
      : base.crossfadeMs;
    const customTracks: CustomTrackMeta[] = [];
    const trackIdSet = new Set<string>();
    if (Array.isArray(parsed.customTracks)) {
      for (const item of parsed.customTracks) {
        if (!item || typeof item !== 'object') continue;
        const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : '';
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : '';
        const size = typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size > 0 ? item.size : 0;
        const addedAt = typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : 0;
        if (!id || !name || trackIdSet.has(id)) continue;
        trackIdSet.add(id);
        customTracks.push({ id, name, size, addedAt });
      }
    }
    const rawSlots = parsed.slots && typeof parsed.slots === 'object' ? parsed.slots : {};
    const slots = { ...base.slots };
    for (const meta of RADIO_SLOTS) {
      const entry = rawSlots[meta.id] ?? {};
      const playbackMode = entry.playbackMode === undefined ? parsed.playbackMode : entry.playbackMode;
      const presetId = isPresetId(entry.presetId) ? entry.presetId : meta.defaultPreset;
      const customTrackId = typeof entry.customTrackId === 'string' && trackIdSet.has(entry.customTrackId)
        ? entry.customTrackId
        : undefined;
      const linkedTrack = customTrackId ? customTracks.find(t => t.id === customTrackId) : undefined;
      const customName = linkedTrack?.name
        ?? (typeof entry.customName === 'string' && entry.customName.trim()
          ? entry.customName.trim().slice(0, 120)
          : undefined);
      const customSize = linkedTrack?.size
        ?? (typeof entry.customSize === 'number' && Number.isSafeInteger(entry.customSize) && entry.customSize > 0
          ? entry.customSize
          : undefined);
      const source: 'preset' | 'custom' = entry.source === 'custom' && customName ? 'custom' : 'preset';
      slots[meta.id] = {
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : meta.defaultEnabled,
        playbackMode: cleanPlaybackMode(playbackMode, 'loop'),
        source,
        presetId,
        ...(customTrackId ? { customTrackId } : {}),
        ...(customName ? { customName } : {}),
        ...(customSize ? { customSize } : {}),
      };
      const keys = cleanTrackIds(entry.playlist, trackIdSet, isPresetId);
      if (keys.length) slots[meta.id] = withTracks(slots[meta.id], keys, customTracks, true);
    }

    const rawEventSlots = parsed.eventSlots && typeof parsed.eventSlots === 'object'
      ? parsed.eventSlots as Record<string, unknown>
      : {};
    const restoreOptional = (raw: unknown, event = false) => {
      const entry = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const slot = sanitizeOptionalSlot(entry, customTracks, trackIdSet);
      if (!event || entry.playbackMode !== undefined) {
        slot.playbackMode = cleanPlaybackMode(entry.playbackMode, event ? 'once' : 'loop');
      }
      const keys = cleanTrackIds(entry.playlist, trackIdSet, isPresetId);
      return keys.length ? withTracks({ ...slot, enabled: entry.enabled === true }, keys, customTracks) : slot;
    };
    const eventSlots: Record<RadioEventSlotId, RadioOptionalSlotConfig> = {
      selfKo: restoreOptional(rawEventSlots.selfKo, true),
      allyKo: restoreOptional(rawEventSlots.allyKo, true),
    };

    const operatorBgmEnabled = typeof parsed.operatorBgmEnabled === 'boolean' ? parsed.operatorBgmEnabled : false;
    const bossTop1HoldSec = sanitizeBossTop1HoldSec(parsed.bossTop1HoldSec);

    const operatorEntries: OperatorRadioEntry[] = [];
    const seenOpKeys = new Set<string>();
    if (Array.isArray(parsed.operatorEntries)) {
      for (const item of parsed.operatorEntries) {
        if (!item || typeof item !== 'object') continue;
        const rawEntry = item as Record<string, unknown>;
        const charId = typeof rawEntry.charId === 'string' ? rawEntry.charId.trim().slice(0, 64) : '';
        const name = typeof rawEntry.name === 'string' ? rawEntry.name.trim().slice(0, 64) : '';
        const dedupeKey = charId || normalizeOperatorName(name);
        if (!dedupeKey || !name || seenOpKeys.has(dedupeKey)) continue;
        seenOpKeys.add(dedupeKey);
        const rawOpSlots = rawEntry.slots && typeof rawEntry.slots === 'object'
          ? rawEntry.slots as Record<string, unknown>
          : {};
        operatorEntries.push({
          charId,
          name,
          slots: {
            bossTop1: restoreOptional(rawOpSlots.bossTop1),
            golden: restoreOptional(rawOpSlots.golden),
            deployed: restoreOptional(rawOpSlots.deployed),
          },
        });
      }
    }

    return {
      enabled,
      volume,
      crossfadeMs,
      slots,
      eventSlots,
      operatorBgmEnabled,
      bossTop1HoldSec,
      operatorEntries,
      customTracks,
    };
  } catch {
    return base;
  }
}

export function isSlotCustomized(slotId: RadioSlotId, cfg: RadioSlotConfig): boolean {
  const def = defaultSlotConfig(slotId);
  return cfg.playbackMode !== 'loop' || Boolean(cfg.playlist?.length)
    || cfg.source === 'custom'
    || cfg.presetId !== def.presetId
    || cfg.enabled !== def.enabled
    || Boolean(cfg.customName);
}

export function isRadioConfigCustomized(config: TacticalRadioConfig): boolean {
  return RADIO_SLOTS.some(s => isSlotCustomized(s.id, config.slots[s.id]))
    || RADIO_EVENT_SLOTS.some(s => isOptionalSlotCustomized(config.eventSlots[s.id]))
    || config.operatorBgmEnabled
    || config.bossTop1HoldSec !== 10
    || config.operatorEntries.length > 0
    || config.customTracks.length > 0;
}

export function configureRadioTracks(
  config: TacticalRadioConfig, target: RadioPickerTarget, ids: RadioTrackId[], mode: RadioPlaybackMode,
): TacticalRadioConfig {
  const keys = cleanTrackIds(ids, new Set(config.customTracks.map(t => t.id)), isPresetId);
  if (!keys.length) return config;
  const assign = <T extends RadioOptionalSlotConfig>(slot: T): T => withTracks(
    { ...slot, playbackMode: mode, enabled: true }, keys, config.customTracks, target.kind === 'slot',
  );
  if (target.kind === 'slot') {
    return { ...config, slots: { ...config.slots, [target.slotId]: assign(config.slots[target.slotId]) } };
  }
  if (target.kind === 'event') {
    return { ...config, eventSlots: { ...config.eventSlots, [target.eventSlotId]: assign(config.eventSlots[target.eventSlotId]) } };
  }
  return {
    ...config,
    operatorEntries: config.operatorEntries.map(entry => entry.charId !== target.charId ? entry : {
      ...entry, slots: { ...entry.slots, [target.slotKind]: assign(entry.slots[target.slotKind]) },
    }),
  };
}

export function removeCustomTrackFromConfig(
  prev: TacticalRadioConfig,
  trackId: string,
): TacticalRadioConfig {
  const unlink = <T extends RadioOptionalSlotConfig>(slot: T, empty: T, phase = false): T => {
    const ids = selectedTracks(slot);
    if (!ids.includes(`track:${trackId}`)) return slot;
    const keep = ids.filter(id => id !== `track:${trackId}`);
    return keep.length ? withTracks(slot, keep, prev.customTracks, phase) : empty;
  };
  const nextSlots = { ...prev.slots };
  for (const { id } of RADIO_SLOTS) {
    const slot = nextSlots[id];
    nextSlots[id] = unlink(slot, {
      ...defaultSlotConfig(id), enabled: slot.enabled, playbackMode: slot.playbackMode,
    }, true);
  }
  const nextEventSlots = {
    selfKo: unlink(prev.eventSlots.selfKo, defaultOptionalSlotConfig()),
    allyKo: unlink(prev.eventSlots.allyKo, defaultOptionalSlotConfig()),
  };
  const nextOperatorEntries = prev.operatorEntries.map(entry => {
    const remove = (slot: RadioOptionalSlotConfig) => unlink(slot, {
      ...defaultOptionalSlotConfig(), playbackMode: slot.playbackMode ?? 'loop',
    });
    const bossTop1 = remove(entry.slots.bossTop1);
    const golden = remove(entry.slots.golden);
    const deployed = remove(entry.slots.deployed);
    if (
      bossTop1 === entry.slots.bossTop1
      && golden === entry.slots.golden
      && deployed === entry.slots.deployed
    ) {
      return entry;
    }
    return {
      ...entry,
      slots: { bossTop1, golden, deployed },
    };
  });
  return {
    ...prev,
    customTracks: prev.customTracks.filter(t => t.id !== trackId),
    slots: nextSlots,
    eventSlots: nextEventSlots,
    operatorEntries: nextOperatorEntries,
  };
}

function getActiveRound(report: BattleReport | null): BattleRound | undefined {
  if (!report) return undefined;
  const activeNumber = report.current ?? report.rounds.at(-1)?.number ?? null;
  return activeNumber !== null
    ? report.rounds.find(r => r.number === activeNumber)
    : report.rounds.at(-1);
}

function isReportMatchEnded(report: BattleReport | null): boolean {
  if (!report) return false;
  const activeRound = getActiveRound(report);
  return activeRound?.phase === 'end' || report.livePhase === 'end';
}

export function resolveRadioPhase(input: {
  report: BattleReport | null;
  banSync: Pick<BattleBanSyncState, 'ocrStatus' | 'syncSource' | 'ocrSeenCount' | 'liveRound'>;
}): RadioLivePhase {
  const { report, banSync } = input;
  if (report) {
    const activeRound = getActiveRound(report);
    const phase = activeRound?.phase ?? '';

    if (phase === 'end' || report.livePhase === 'end') return 'idle';
    if (
      phase === 'boss'
      && activeRound
      && !activeRound.bossEnded
      && !report.defeatedBossRounds.includes(activeRound.number)
    ) {
      return 'boss';
    }
    if (phase === 'self' || phase === 'assist') {
      return 'combat';
    }
    if (phase === 'prep' || phase === 'special_prep') {
      return 'prep';
    }
    if (phase === 'loading') {
      return 'bp';
    }
    if (
      report.current === null
      && report.rounds.length === 0
      && (report.bannedCovenants.length > 0 || Boolean(report.mode))
    ) {
      return 'bp';
    }
  }

  if (
    banSync.liveRound === null
    && banSync.ocrSeenCount > 0
    && (banSync.ocrStatus === 'scanning' || banSync.syncSource === 'ocr')
  ) {
    return 'bp';
  }
  return 'idle';
}

export function phaseDisplayLabel(phase: RadioLivePhase): string {
  switch (phase) {
    case 'bp': return '开局选人 / BP 禁选';
    case 'prep': return '备战 / 特殊休整';
    case 'boss': return 'R14 / R15 首领攻坚';
    case 'combat': return '本路 / 协防战斗';
    default: return '待开局 / 空闲';
  }
}

// ===== Pure Telemetry Extraction & Priority Arbitration Engine =====

export function operatorEntryKey(entry: Pick<OperatorRadioEntry, 'charId' | 'name'>): string {
  return entry.charId.trim() || normalizeOperatorName(entry.name);
}

export function matchesOperatorUnit(
  entry: Pick<OperatorRadioEntry, 'charId' | 'name'>,
  unit: { charId?: string | null; name?: string | null },
): boolean {
  const eCharId = entry.charId?.trim();
  const uCharId = unit.charId?.trim();
  if (eCharId && uCharId && eCharId === uCharId) return true;
  const eName = normalizeOperatorName(entry.name);
  const uName = normalizeOperatorName(unit.name);
  return Boolean(eName && uName && eName === uName);
}

export function isSeatEliminated(
  report: BattleReport | null | undefined,
  seat: number | null | undefined,
): boolean {
  if (!report || seat === null || seat === undefined) return false;
  return Boolean(report.eliminated[seat] !== undefined || report.hp[seat] === 0);
}

export function resolveSelfBossTop1Candidate(
  report: BattleReport | null,
  entries: readonly OperatorRadioEntry[],
): OperatorRadioEntry | null {
  if (!report || report.self === null || entries.length === 0 || isReportMatchEnded(report)) {
    return null;
  }
  const activeRound = getActiveRound(report);
  if (
    !activeRound
    || activeRound.phase !== 'boss'
    || activeRound.bossEnded
    || report.defeatedBossRounds.includes(activeRound.number)
  ) {
    return null;
  }

  const selfSeat = report.self;
  const mergedRows = mergeProtocolBossOperatorRows({
    officialHits: activeRound.bossOfficial,
    uplinkHits: activeRound.bossUplinkRows,
    bossHp: activeRound.bossHp,
    normalizeName: raw => normalizeOperatorName(raw) || raw,
    resolveOwner: seat => report.names[seat]?.trim() || undefined,
    selfSeat,
  });

  const topRow = mergedRows[0];
  if (!topRow || !topRow.isSelf || topRow.damage <= 0) return null;

  // Split-room false-positive gate for multiplayer lobbies
  const activeSeats = new Set<number>();
  for (const s of REPORT_SEATS) {
    if (report.names[s]?.trim()) activeSeats.add(s);
    if (report.hp[s] !== undefined) activeSeats.add(s);
    if (report.eliminated[s] !== undefined) activeSeats.add(s);
    if (report.lineups[s] !== undefined) activeSeats.add(s);
    if ((activeRound.bossDamage[s] ?? 0) > 0) activeSeats.add(s);
  }
  for (const h of activeRound.bossOfficial) {
    if (h.damage > 0) activeSeats.add(h.seat);
  }
  for (const h of activeRound.bossUplinkRows) {
    if (h.damage > 0) activeSeats.add(h.seat);
  }

  const isSingleMode = isSoloMode(report.mode);
  const isMultiplayer = !isSingleMode && activeSeats.size > 1;

  const positiveOfficial = activeRound.bossOfficial.filter(h => h.damage > 0);
  if (isMultiplayer && positiveOfficial.length > 0) {
    let maxOfficialDmg = 0;
    const officialSumBySeat = new Map<number, number>();
    for (const h of positiveOfficial) {
      if (h.damage > maxOfficialDmg) maxOfficialDmg = h.damage;
      officialSumBySeat.set(h.seat, (officialSumBySeat.get(h.seat) ?? 0) + h.damage);
    }
    const officialTopIsSelf = positiveOfficial.some(
      h => h.seat === selfSeat && h.damage === maxOfficialDmg,
    );
    if (!officialTopIsSelf) {
      let maxOtherSeatDmg = 0;
      for (const s of REPORT_SEATS) {
        if (s === selfSeat) continue;
        const knownSeatDmg = Math.max(activeRound.bossDamage[s] ?? 0, officialSumBySeat.get(s) ?? 0);
        if (knownSeatDmg > maxOtherSeatDmg) maxOtherSeatDmg = knownSeatDmg;
      }
      if (topRow.damage < maxOtherSeatDmg) {
        return null;
      }
    }
  }

  return entries.find(entry =>
    isOptionalSlotPlayable(entry.slots.bossTop1)
    && matchesOperatorUnit(entry, { charId: topRow.charId, name: topRow.name }),
  ) ?? null;
}

export type RadioTrackSourceSpec =
  | { kind: 'preset'; presetId: RadioPresetId }
  | { kind: 'custom'; storageKey: string };

export interface RadioPreviewTarget {
  kind: 'slot' | 'preset' | 'custom' | 'event' | 'operator';
  id: string;
  charId?: string;
  slotKind?: OperatorRadioSlotKind;
}

export interface ActiveRadioPlayback {
  queue?: { id: string; turn: number };
  key: string;
  label: string;
  once: boolean;
  sourceKind: 'preview' | 'slot' | 'event' | 'operator';
  slotId?: RadioSlotId;
  eventSlotId?: RadioEventSlotId;
  operatorCharId?: string;
  operatorName?: string;
  operatorSlotKind?: OperatorRadioSlotKind;
  sourceBadge: string;
  resolve: RadioTrackSourceSpec;
}

export interface TacticalRadioRuntimeState {
  queues: ReadonlyMap<string, RadioQueue>;
  activeQueue?: ActiveRadioPlayback['queue'];
  completedOnceKeys: ReadonlySet<string>;
  failedSources: ReadonlySet<string>;
  failureRound: number | null;
  matchKey: string | null;
  initializedMatchKey: string | null;
  handledElimSeats: number[];
  knownAliveOtherSeats: number[];
  selfKoCompletedMatchKey: string | null;
  bossCandidateCharId: string | null;
  bossCandidateSinceMs: number | null;
  bossLockedCharId: string | null;
  bossLockUntilMs: number | null;
  goldenSeenAt: Record<string, number>;
  deployedSeenAt: Record<string, number>;
  opLockKind: 'golden' | 'deployed' | null;
  opLockCharId: string | null;
  opLockUntilMs: number | null;
}

export function createRadioRuntimeState(): TacticalRadioRuntimeState {
  return {
    queues: new Map(),
    completedOnceKeys: new Set(),
    failedSources: new Set(),
    failureRound: null,
    matchKey: null,
    initializedMatchKey: null,
    handledElimSeats: [],
    knownAliveOtherSeats: [],
    selfKoCompletedMatchKey: null,
    bossCandidateCharId: null,
    bossCandidateSinceMs: null,
    bossLockedCharId: null,
    bossLockUntilMs: null,
    goldenSeenAt: {},
    deployedSeenAt: {},
    opLockKind: null,
    opLockCharId: null,
    opLockUntilMs: null,
  };
}

export function markOnceCompleted(state: TacticalRadioRuntimeState, playback: ActiveRadioPlayback): TacticalRadioRuntimeState {
  if (!playback.once || (playback.sourceKind !== 'slot' && playback.sourceKind !== 'operator')) return state;
  return { ...state, completedOnceKeys: new Set(state.completedOnceKeys).add(playback.key) };
}

function sourceKey(spec: RadioTrackSourceSpec) {
  return spec.kind === 'custom' ? `custom:${spec.storageKey}` : `preset:${spec.presetId}`;
}

// 同一文件可能绑定多个槽位。本回合跳过失败的音源，保留单次播放记录和用户配置。
export function markRadioSourceFailed(state: TacticalRadioRuntimeState, playback: ActiveRadioPlayback): TacticalRadioRuntimeState {
  if (playback.sourceKind === 'preview') return state;
  return { ...state, failedSources: new Set(state.failedSources).add(sourceKey(playback.resolve)) };
}

export function markSelfKoCompleted(
  state: TacticalRadioRuntimeState,
  matchKey: string | null,
): TacticalRadioRuntimeState {
  if (!matchKey) return state;
  return {
    ...state,
    selfKoCompletedMatchKey: matchKey,
  };
}

export interface RadioArbitrationInput {
  report: BattleReport | null;
  banSync: Pick<BattleBanSyncState, 'ocrStatus' | 'syncSource' | 'ocrSeenCount' | 'liveRound'>;
  config: TacticalRadioConfig;
  nowMs: number;
  previewTarget?: RadioPreviewTarget | null;
  customRev?: number;
}

export interface RadioArbitrationResult {
  nextState: TacticalRadioRuntimeState;
  livePhase: RadioLivePhase;
  playback: ActiveRadioPlayback | null;
  allyKoTriggered: boolean;
  allyKoSeats: number[];
  nextOpLockExpiryMs: number | null;
}

function buildPhaseSlotPlayback(
  slotId: RadioSlotId,
  slot: RadioSlotConfig,
  customRev: number,
  isPreview: boolean,
): ActiveRadioPlayback {
  if (slot.source === 'custom' && slot.customName) {
    const storageKey = slot.customTrackId ? `track:${slot.customTrackId}` : slotId;
    return {
      key: `custom:${storageKey}:${slot.customName}:${customRev}`,
      label: slot.customName,
      once: false,
      sourceKind: isPreview ? 'preview' : 'slot',
      slotId,
      sourceBadge: '',
      resolve: { kind: 'custom', storageKey },
    };
  }
  const meta = getPresetMeta(slot.presetId);
  return {
    key: `preset:${meta.id}`,
    label: `${meta.shortLabel} · ${meta.title}`,
    once: false,
    sourceKind: isPreview ? 'preview' : 'slot',
    slotId,
    sourceBadge: '',
    resolve: { kind: 'preset', presetId: meta.id },
  };
}

function buildOptionalSlotPlayback(
  slot: RadioOptionalSlotConfig,
  customRev: number,
  meta: {
    once: boolean;
    keySuffix?: string;
    sourceKind: ActiveRadioPlayback['sourceKind'];
    eventSlotId?: RadioEventSlotId;
    operatorCharId?: string;
    operatorName?: string;
    operatorSlotKind?: OperatorRadioSlotKind;
    sourceBadge: string;
  },
): ActiveRadioPlayback | null {
  if (!isOptionalSlotValid(slot)) return null;
  const suffix = meta.keySuffix ? `:${meta.keySuffix}` : '';
  if (slot.source === 'custom' && slot.customName) {
    const storageKey = slot.customTrackId ? `track:${slot.customTrackId}` : `opt:${slot.customName}`;
    return {
      key: `custom:${storageKey}:${slot.customName}:${customRev}${suffix}`,
      label: slot.customName,
      once: meta.once,
      sourceKind: meta.sourceKind,
      ...(meta.eventSlotId ? { eventSlotId: meta.eventSlotId } : {}),
      ...(meta.operatorCharId ? { operatorCharId: meta.operatorCharId } : {}),
      ...(meta.operatorName ? { operatorName: meta.operatorName } : {}),
      ...(meta.operatorSlotKind ? { operatorSlotKind: meta.operatorSlotKind } : {}),
      sourceBadge: meta.sourceBadge,
      resolve: { kind: 'custom', storageKey },
    };
  }
  if (slot.source === 'preset' && slot.presetId && isPresetId(slot.presetId)) {
    const presetMeta = getPresetMeta(slot.presetId);
    return {
      key: `preset:${presetMeta.id}${suffix}`,
      label: `${presetMeta.shortLabel} · ${presetMeta.title}`,
      once: meta.once,
      sourceKind: meta.sourceKind,
      ...(meta.eventSlotId ? { eventSlotId: meta.eventSlotId } : {}),
      ...(meta.operatorCharId ? { operatorCharId: meta.operatorCharId } : {}),
      ...(meta.operatorName ? { operatorName: meta.operatorName } : {}),
      ...(meta.operatorSlotKind ? { operatorSlotKind: meta.operatorSlotKind } : {}),
      sourceBadge: meta.sourceBadge,
      resolve: { kind: 'preset', presetId: presetMeta.id },
    };
  }
  return null;
}

function pickBestOperatorForSlot(
  entries: readonly OperatorRadioEntry[],
  seenAtMap: Readonly<Record<string, number>>,
  slotKind: 'golden' | 'deployed',
  canPlay: (entry: OperatorRadioEntry, kind: OperatorRadioSlotKind) => boolean,
): OperatorRadioEntry | null {
  let bestEntry: OperatorRadioEntry | null = null;
  let bestTime = -Infinity;
  let bestIndex = Infinity;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!canPlay(entry, slotKind)) continue;
    const key = operatorEntryKey(entry);
    const seenAt = seenAtMap[key];
    if (seenAt === undefined) continue;
    if (seenAt > bestTime || (seenAt === bestTime && i < bestIndex)) {
      bestEntry = entry;
      bestTime = seenAt;
      bestIndex = i;
    }
  }
  return bestEntry;
}

function resolvePreviewPlayback(
  previewTarget: RadioPreviewTarget | null | undefined,
  config: TacticalRadioConfig,
  customRev: number,
  state: TacticalRadioRuntimeState,
): ActiveRadioPlayback | null {
  if (!previewTarget) {
    if (state.queues.has('preview')) {
      const copy = new Map(state.queues);
      copy.delete('preview');
      state.queues = copy;
    }
    return null;
  }
  // 试听单独排队，既不跳过实战中曾出错的曲目，也不消耗阶段和干员的轮换进度。
  const previewSlot = <T extends RadioOptionalSlotConfig>(
    slot: T, build: (choice: T) => ActiveRadioPlayback | null,
  ) => {
    const preview = { ...state, failedSources: new Set<string>() };
    const selected = chooseRadioTrack(preview, slot, 'preview', config.customTracks);
    state.queues = preview.queues;
    const item = selected && build(selected.slot);
    if (!item) return null;
    item.key = 'preview:' + item.key;
    if (slot.playbackMode) item.once = slot.playbackMode === 'once';
    return bindRadioQueue(item, selected?.queue);
  };
  if (previewTarget.kind === 'preset' && isPresetId(previewTarget.id)) {
    const meta = getPresetMeta(previewTarget.id);
    return {
      key: `preset:${meta.id}`,
      label: `${meta.shortLabel} · ${meta.title}`,
      once: false,
      sourceKind: 'preview',
      sourceBadge: '',
      resolve: { kind: 'preset', presetId: meta.id },
    };
  }
  if (previewTarget.kind === 'custom') {
    const item = config.customTracks.find(t => t.id === previewTarget.id);
    if (!item) return null;
    return {
      key: `custom-lib:${item.id}:${customRev}`,
      label: item.name,
      once: false,
      sourceKind: 'preview',
      sourceBadge: '',
      resolve: { kind: 'custom', storageKey: `track:${item.id}` },
    };
  }
  if (previewTarget.kind === 'slot') {
    const slotId = previewTarget.id as RadioSlotId;
    const slot = config.slots[slotId];
    if (!slot) return null;
    return previewSlot(slot, choice => buildPhaseSlotPlayback(slotId, choice, customRev, true));
  }
  if (previewTarget.kind === 'event') {
    const eventSlotId = previewTarget.id as RadioEventSlotId;
    const slot = config.eventSlots[eventSlotId];
    if (!slot) return null;
    return previewSlot(slot, choice => buildOptionalSlotPlayback(choice, customRev, {
      once: true,
      keySuffix: `preview-event:${eventSlotId}`,
      sourceKind: 'preview',
      eventSlotId,
      sourceBadge: eventSlotId === 'selfKo' ? '试听 · 本方退场 E1' : '试听 · 他席淘汰 E2',
    }));
  }
  if (previewTarget.kind === 'operator' && previewTarget.charId && previewTarget.slotKind) {
    const entry = config.operatorEntries.find(e => e.charId === previewTarget.charId);
    if (!entry) return null;
    const slot = entry.slots[previewTarget.slotKind];
    const slotMeta = getOperatorSlotMeta(previewTarget.slotKind);
    return previewSlot(slot, choice => buildOptionalSlotPlayback(choice, customRev, {
      once: false,
      sourceKind: 'preview',
      operatorCharId: entry.charId,
      operatorName: entry.name,
      operatorSlotKind: previewTarget.slotKind,
      sourceBadge: `试听 · ${entry.name} (${slotMeta.title})`,
    }));
  }
  return null;
}

export function advanceRadioRuntimeState(
  prev: TacticalRadioRuntimeState,
  input: RadioArbitrationInput,
): RadioArbitrationResult {
  const result = arbitrateRadio(prev, input);
  if (result.playback?.sourceKind === 'preview') return result;
  const queue = result.playback?.queue;
  // 阶段通常短于整曲。离开当前槽位后，下次进入从下一首继续。试听不会推进正常队列。
  if (prev.activeQueue && prev.activeQueue.id !== queue?.id) {
    result.nextState = advanceQueue(result.nextState, prev.activeQueue.id, prev.activeQueue.turn);
  }
  result.nextState.activeQueue = queue;
  return result;
}

function arbitrateRadio(
  prev: TacticalRadioRuntimeState,
  input: RadioArbitrationInput,
): RadioArbitrationResult {
  const { report, banSync, config, nowMs, previewTarget = null, customRev = 0 } = input;
  const livePhase = resolveRadioPhase({ report, banSync });
  // mode_id 可能在同局中途才补齐，不参与局次或播完身份。
  const matchKey = report ? String(report.match ?? 0) : null;
  const round = report?.current ?? getActiveRound(report)?.number ?? banSync.liveRound;

  let nextState: TacticalRadioRuntimeState;
  // 仅 OCR 命中 BP 时还没有战报，连续刷新也要保留该次 BP 的完成记录。
  if (matchKey !== prev.matchKey || (matchKey === null && livePhase === 'idle')) {
    nextState = {
      ...createRadioRuntimeState(),
      queues: prev.queues,
      activeQueue: prev.activeQueue,
      matchKey,
    };
  } else {
    nextState = {
      ...prev,
      handledElimSeats: [...prev.handledElimSeats],
      knownAliveOtherSeats: [...prev.knownAliveOtherSeats],
      goldenSeenAt: { ...prev.goldenSeenAt },
      deployedSeenAt: { ...prev.deployedSeenAt },
    };
  }

  if (nextState.failureRound !== round || !config.enabled || (!report && livePhase === 'idle')) {
    nextState.failureRound = round;
    nextState.failedSources = new Set();
  }
  const failed = (track: RadioTrackSourceSpec) => nextState.failedSources.has(sourceKey(track));
  let phasePlayback: ActiveRadioPlayback | null = null;
  if (livePhase !== 'idle' && config.slots[livePhase].enabled) {
    const slot = config.slots[livePhase];
    const selected = chooseRadioTrack(nextState, slot, livePhase, config.customTracks);
    if (selected) phasePlayback = bindRadioQueue(
      buildPhaseSlotPlayback(livePhase, selected.slot, customRev, false), selected.queue,
    );
    if (phasePlayback?.resolve.kind === 'custom' && failed(phasePlayback.resolve)) {
      phasePlayback = buildPhaseSlotPlayback(livePhase, { ...slot, source: 'preset' }, customRev, false);
    }
    if (phasePlayback && failed(phasePlayback.resolve)) phasePlayback = null;
    if (phasePlayback && slot.playbackMode === 'once') {
      phasePlayback.once = true;
      const track = phasePlayback.resolve;
      phasePlayback.key = JSON.stringify([matchKey, round, livePhase, track.kind,
        track.kind === 'custom' ? track.storageKey : track.presetId]);
      if (nextState.completedOnceKeys.has(phasePlayback.key)) phasePlayback = null;
    }
  }

  // 干员同回合跨备战/防守共享完成记录；曲库其他文件变化不应触发重播。
  const operatorOnceKey = (entry: OperatorRadioEntry, kind: OperatorRadioSlotKind) => {
    const slot = entry.slots[kind];
    if (slot.playbackMode !== 'once') return null;
    const track = slot.source === 'custom'
      ? (slot.customTrackId ? `track:${slot.customTrackId}` : `opt:${slot.customName}`)
      : slot.presetId;
    return JSON.stringify([matchKey, round, 'op', kind, operatorEntryKey(entry), track]);
  };
  const canPlayOperator = (entry: OperatorRadioEntry, kind: OperatorRadioSlotKind) => {
    const slot = entry.slots[kind];
    if (!isOptionalSlotPlayable(slot)) return false;
    if (nextState.failedSources.size) {
      const selected = chooseRadioTrack(nextState, slot, `op:${operatorEntryKey(entry)}:${kind}`, config.customTracks);
      if (!selected) return false;
      const track = buildOptionalSlotPlayback(selected.slot, customRev, { once: false, sourceKind: 'operator', sourceBadge: '' });
      if (track && failed(track.resolve)) return false;
    }
    const key = operatorOnceKey(entry, kind);
    return key === null || !nextState.completedOnceKeys.has(key);
  };

  // 1. Elimination tracking (E1 selfKo & E2 allyKo) with first-frame end-state protection
  let allyKoTriggered = false;
  const allyKoSeats: number[] = [];
  if (report && matchKey !== null) {
    const matchEnded = isReportMatchEnded(report);
    const isFirstFrame = nextState.initializedMatchKey !== matchKey;
    const handledSet = new Set(nextState.handledElimSeats);
    const aliveOthersSet = new Set(nextState.knownAliveOtherSeats);

    const seatPresentInReport = (seat: number) =>
      Boolean(report.names[seat]?.trim())
      || report.hp[seat] !== undefined
      || report.lineups[seat] !== undefined;

    if (isFirstFrame) {
      nextState.initializedMatchKey = matchKey;
      if (matchEnded) {
        for (const s of REPORT_SEATS) {
          if (isSeatEliminated(report, s)) handledSet.add(s);
        }
        nextState.selfKoCompletedMatchKey = matchKey;
      } else {
        for (const s of REPORT_SEATS) {
          if (s === report.self) continue;
          if (isSeatEliminated(report, s)) {
            handledSet.add(s);
          } else if (seatPresentInReport(s)) {
            aliveOthersSet.add(s);
          }
        }
      }
    } else {
      for (const s of REPORT_SEATS) {
        if (s === report.self) continue;
        if (isSeatEliminated(report, s)) {
          if (aliveOthersSet.has(s) && !handledSet.has(s)) {
            handledSet.add(s);
            allyKoSeats.push(s);
          } else if (!handledSet.has(s)) {
            handledSet.add(s);
          }
        } else if (seatPresentInReport(s)) {
          aliveOthersSet.add(s);
        }
      }
      if (
        allyKoSeats.length > 0
        && config.enabled
        && !previewTarget
        && isOptionalSlotPlayable(config.eventSlots.allyKo)
      ) {
        allyKoTriggered = true;
      }
    }

    nextState.handledElimSeats = [...handledSet];
    nextState.knownAliveOtherSeats = [...aliveOthersSet];
  }

  // 2. Track golden & deployed first-seen timestamps within current match
  if (report && report.self !== null) {
    const selfLineup = report.lineups[report.self];
    const deployedUnits = selfLineup?.deployed ?? [];
    const allOwnedUnits = [...deployedUnits, ...(selfLineup?.bench ?? [])];
    const nextGoldenSeenAt: Record<string, number> = {};
    const nextDeployedSeenAt: Record<string, number> = {};

    for (const entry of config.operatorEntries) {
      const key = operatorEntryKey(entry);
      if (allOwnedUnits.some(u => u.isGolden === true && matchesOperatorUnit(entry, u))) {
        nextGoldenSeenAt[key] = nextState.goldenSeenAt[key] ?? nowMs;
      }
      if (deployedUnits.some(u => matchesOperatorUnit(entry, u))) {
        nextDeployedSeenAt[key] = nextState.deployedSeenAt[key] ?? nowMs;
      }
    }
    nextState.goldenSeenAt = nextGoldenSeenAt;
    nextState.deployedSeenAt = nextDeployedSeenAt;
  } else {
    nextState.goldenSeenAt = {};
    nextState.deployedSeenAt = {};
  }

  // 3. Boss Top-1 debounce (6/10/15s) & 20s dwell lock
  let activeBossEntry: OperatorRadioEntry | null = null;
  if (livePhase === 'boss' && report) {
    const candidate = resolveSelfBossTop1Candidate(report, config.operatorEntries);
    const candidateKey = candidate ? operatorEntryKey(candidate) : null;
    if (candidateKey) {
      if (nextState.bossCandidateCharId !== candidateKey || nextState.bossCandidateSinceMs === null) {
        nextState.bossCandidateCharId = candidateKey;
        nextState.bossCandidateSinceMs = nowMs;
      }
    } else {
      nextState.bossCandidateCharId = null;
      nextState.bossCandidateSinceMs = null;
    }

    if (config.enabled && config.operatorBgmEnabled) {
      const lockedEntry = nextState.bossLockedCharId
        ? config.operatorEntries.find(
          e => operatorEntryKey(e) === nextState.bossLockedCharId && canPlayOperator(e, 'bossTop1'),
        ) ?? null
        : null;
      const lockActive = Boolean(lockedEntry && nextState.bossLockUntilMs !== null && nowMs < nextState.bossLockUntilMs);
      const holdMs = config.bossTop1HoldSec * 1000;
      const candidateQualified = Boolean(
        candidate
        && canPlayOperator(candidate, 'bossTop1')
        && nextState.bossCandidateSinceMs !== null
        && nowMs - nextState.bossCandidateSinceMs >= holdMs,
      );

      if (lockActive && lockedEntry) {
        activeBossEntry = lockedEntry;
      } else if (candidateQualified && candidate && candidateKey) {
        if (nextState.bossLockedCharId !== candidateKey || nextState.bossLockUntilMs === null) {
          nextState.bossLockedCharId = candidateKey;
          nextState.bossLockUntilMs = nowMs + BOSS_TOP1_LOCK_MS;
        }
        activeBossEntry = candidate;
      } else {
        nextState.bossLockedCharId = null;
        nextState.bossLockUntilMs = null;
      }
    } else {
      nextState.bossLockedCharId = null;
      nextState.bossLockUntilMs = null;
    }
  } else {
    nextState.bossCandidateCharId = null;
    nextState.bossCandidateSinceMs = null;
    nextState.bossLockedCharId = null;
    nextState.bossLockUntilMs = null;
  }

  // 4. Non-boss golden / deployed selection & 15s dwell lock
  let activeOpEntry: OperatorRadioEntry | null = null;
  let activeOpKind: 'golden' | 'deployed' | null = null;
  let nextOpLockExpiryMs: number | null = null;

  if ((livePhase === 'prep' || livePhase === 'combat') && config.enabled && config.operatorBgmEnabled) {
    const bestGolden = pickBestOperatorForSlot(config.operatorEntries, nextState.goldenSeenAt, 'golden', canPlayOperator);
    const bestDeployed = pickBestOperatorForSlot(config.operatorEntries, nextState.deployedSeenAt, 'deployed', canPlayOperator);

    const opLockValidTime = nextState.opLockUntilMs !== null && nowMs < nextState.opLockUntilMs;
    const lockedOpEntry = nextState.opLockKind && nextState.opLockCharId
      ? config.operatorEntries.find(e => {
        const key = operatorEntryKey(e);
        if (key !== nextState.opLockCharId) return false;
        if (!canPlayOperator(e, nextState.opLockKind!)) return false;
        return nextState.opLockKind === 'golden'
          ? nextState.goldenSeenAt[key] !== undefined
          : nextState.deployedSeenAt[key] !== undefined;
      }) ?? null
      : null;

    if (bestGolden) {
      if (opLockValidTime && nextState.opLockKind === 'golden' && lockedOpEntry) {
        activeOpEntry = lockedOpEntry;
        activeOpKind = 'golden';
        if (operatorEntryKey(bestGolden) !== nextState.opLockCharId) {
          nextOpLockExpiryMs = nextState.opLockUntilMs;
        }
      } else {
        const bestKey = operatorEntryKey(bestGolden);
        if (nextState.opLockKind !== 'golden' || nextState.opLockCharId !== bestKey) {
          nextState.opLockKind = 'golden';
          nextState.opLockCharId = bestKey;
          nextState.opLockUntilMs = nowMs + OPERATOR_SLOT_LOCK_MS;
        }
        activeOpEntry = bestGolden;
        activeOpKind = 'golden';
      }
    } else if (bestDeployed) {
      if (opLockValidTime && nextState.opLockKind === 'deployed' && lockedOpEntry) {
        activeOpEntry = lockedOpEntry;
        activeOpKind = 'deployed';
        if (operatorEntryKey(bestDeployed) !== nextState.opLockCharId) {
          nextOpLockExpiryMs = nextState.opLockUntilMs;
        }
      } else {
        const bestKey = operatorEntryKey(bestDeployed);
        if (nextState.opLockKind !== 'deployed' || nextState.opLockCharId !== bestKey) {
          nextState.opLockKind = 'deployed';
          nextState.opLockCharId = bestKey;
          nextState.opLockUntilMs = nowMs + OPERATOR_SLOT_LOCK_MS;
        }
        activeOpEntry = bestDeployed;
        activeOpKind = 'deployed';
      }
    } else {
      nextState.opLockKind = null;
      nextState.opLockCharId = null;
      nextState.opLockUntilMs = null;
    }
  } else {
    nextState.opLockKind = null;
    nextState.opLockCharId = null;
    nextState.opLockUntilMs = null;
  }

  // 5. Resolve final mutually-exclusive main playback track
  const previewPlayback = resolvePreviewPlayback(previewTarget, config, customRev, nextState);
  if (previewPlayback) {
    return {
      nextState,
      livePhase,
      playback: previewPlayback,
      allyKoTriggered: false,
      allyKoSeats: [],
      nextOpLockExpiryMs,
    };
  }

  if (!config.enabled) {
    return {
      nextState,
      livePhase,
      playback: null,
      allyKoTriggered: false,
      allyKoSeats: [],
      nextOpLockExpiryMs: null,
    };
  }

  // E1 默认单次，用户主动开启循环后也不能越过本局结束。
  if (
    report
    && matchKey !== null
    && report.self !== null
    && isSeatEliminated(report, report.self)
    && isOptionalSlotPlayable(config.eventSlots.selfKo)
  ) {
    const event = config.eventSlots.selfKo;
    const once = !event.playbackMode || event.playbackMode === 'once';
    if (nextState.selfKoCompletedMatchKey === matchKey || (!once && isReportMatchEnded(report))) {
      return {
        nextState,
        livePhase,
        playback: null,
        allyKoTriggered,
        allyKoSeats,
        nextOpLockExpiryMs: null,
      };
    }
    const selected = chooseRadioTrack(nextState, event, 'selfKo', config.customTracks);
    const selfKoPlayback = selected && buildOptionalSlotPlayback(selected.slot, customRev, {
      once,
      keySuffix: `selfKo:${matchKey}:${once ? 'once' : 'loop'}`,
      sourceKind: 'event',
      eventSlotId: 'selfKo',
      sourceBadge: '本方退场 · E1',
    });
    return {
      nextState, livePhase, allyKoTriggered, allyKoSeats, nextOpLockExpiryMs: null,
      playback: selfKoPlayback && !failed(selfKoPlayback.resolve)
        ? bindRadioQueue(selfKoPlayback, selected?.queue) : null,
    };
  }

  // 首领战仅榜一可接管，备战/防守按精锐、上阵的顺序接管，均可回落到阶段底曲。
  const entry = activeBossEntry ?? activeOpEntry;
  const kind = activeBossEntry ? 'bossTop1' : activeOpKind;
  if (entry && kind) {
    const onceKey = operatorOnceKey(entry, kind);
    const selected = chooseRadioTrack(nextState, entry.slots[kind], `op:${operatorEntryKey(entry)}:${kind}`, config.customTracks);
    const opPlayback = selected && buildOptionalSlotPlayback(selected.slot, customRev, {
      once: onceKey !== null,
      sourceKind: 'operator',
      operatorCharId: entry.charId,
      operatorName: entry.name,
      operatorSlotKind: kind,
      sourceBadge: kind === 'bossTop1'
        ? `处决曲 · ${entry.name} (Boss 榜一)`
        : `${getOperatorSlotMeta(kind).title} · ${entry.name}`,
    });
    if (opPlayback) {
      if (onceKey !== null) opPlayback.key = onceKey;
      return {
        nextState,
        livePhase,
        playback: bindRadioQueue(opPlayback, selected?.queue),
        allyKoTriggered,
        allyKoSeats,
        nextOpLockExpiryMs,
      };
    }
  }

  // Regular phase base track (bp / prep / boss / combat)
  return {
    nextState,
    livePhase,
    playback: phasePlayback,
    allyKoTriggered,
    allyKoSeats,
    nextOpLockExpiryMs,
  };
}

function isSameArbitrationView(a: RadioArbitrationResult, b: RadioArbitrationResult): boolean {
  if (a.livePhase !== b.livePhase) return false;
  if (a.nextOpLockExpiryMs !== b.nextOpLockExpiryMs) return false;
  const pa = a.playback;
  const pb = b.playback;
  if (!pa && !pb) return true;
  if (!pa || !pb) return false;
  return pa.key === pb.key
    && pa.label === pb.label
    && pa.once === pb.once
    && pa.sourceKind === pb.sourceKind
    && pa.slotId === pb.slotId
    && pa.eventSlotId === pb.eventSlotId
    && pa.operatorCharId === pb.operatorCharId
    && pa.operatorName === pb.operatorName
    && pa.operatorSlotKind === pb.operatorSlotKind
    && pa.sourceBadge === pb.sourceBadge;
}

// ===== IndexedDB Custom Audio Blob Store =====
const IDB_NAME = 'prts_tactical_radio_db';
const IDB_STORE = 'tracks';

function openRadioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function putCustomTrackBlob(storageKey: string, blob: Blob): Promise<void> {
  const db = await openRadioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(blob, storageKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
  });
  db.close();
}

export async function readRadioAudio(): Promise<Map<string, Blob>> {
  const db = await openRadioDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const keys = store.getAllKeys();
      const values = store.getAll();
      tx.oncomplete = () => resolve(new Map(keys.result.map((key, i) => [String(key), values.result[i]])));
      tx.onabort = () => reject(tx.error ?? new Error('读取音频失败'));
    });
  } finally {
    db.close();
  }
}

export function replaceRadioAudio(db: IDBDatabase, bundle: RadioBundle, storage: Storage): Promise<void> {
  return new Promise((resolve, reject) => {
    const prevRadioRaw = storage.getItem(RADIO_STORAGE_KEY);
    const prevSfxRaw = storage.getItem(EVENT_SFX_STORAGE_KEY);
    const written = new Map<string, string | null>();
    const tx = db.transaction(IDB_STORE, 'readwrite');
    let failure: unknown;
    const rollback = () => {
      // 先释放新配置占用的配额，再原样恢复旧字符串（包括原先不存在的键）。
      try {
        for (const key of written.keys()) storage.removeItem(key);
        for (const [key, raw] of written) if (raw !== null) storage.setItem(key, raw);
        written.clear();
      } catch (err) {
        failure = new Error(`音频写入已中止，恢复旧配置失败：${String(err)}`);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => {
      rollback();
      reject(failure ?? tx.error ?? new Error('音频写入已回滚'));
    };
    const abort = (err: unknown) => {
      failure = err;
      tx.abort();
      rollback();
    };
    tx.onerror = event => {
      // 未取消的请求错误会由 IDB 自动中止事务；外部中止时挂起请求也会冒泡 AbortError。
      const error = (event.target as IDBRequest).error;
      if (!failure && error?.name !== 'AbortError') failure = error ?? new Error('写入音频失败，已回滚');
      rollback();
    };
    try {
      const store = tx.objectStore(IDB_STORE);
      // 旧包只替换电台资源。先排队删除旧键，再在同一活动事务内写入新值。
      const write = () => {
        for (const [key, blob] of bundle.audio) {
          if (bundle.eventSfx || !key.startsWith('sfx:')) store.put(blob, key);
        }
        // 必须在事务仍活跃时同步写配置，任一失败都能撤销已排队的音频替换。
        try {
          storage.setItem(RADIO_STORAGE_KEY, JSON.stringify(bundle.radio));
          written.set(RADIO_STORAGE_KEY, prevRadioRaw);
          if (bundle.eventSfx) {
            storage.setItem(EVENT_SFX_STORAGE_KEY, JSON.stringify(bundle.eventSfx));
            written.set(EVENT_SFX_STORAGE_KEY, prevSfxRaw);
          }
        } catch (err) {
          throw new Error(`电台配置保存失败，已中止导入，请检查存储空间。${String(err)}`);
        }
      };
      if (bundle.eventSfx) {
        store.clear();
        write();
      } else {
        const keys = store.getAllKeys();
        keys.onsuccess = () => {
          try {
            for (const key of keys.result) if (!String(key).startsWith('sfx:')) store.delete(key);
            write();
          } catch (err) { abort(err); }
        };
      }
    } catch (err) { abort(err); }
  });
}

export async function persistRadioBundle(bundle: RadioBundle): Promise<void> {
  const db = await openRadioDb();
  try {
    await replaceRadioAudio(db, bundle, window.localStorage);
  } finally {
    db.close();
  }
}

async function getCustomTrackBlob(storageKey: string): Promise<Blob | null> {
  const db = await openRadioDb();
  const blob = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(storageKey);
    req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
    req.onerror = () => reject(req.error || new Error('IndexedDB read failed'));
  });
  db.close();
  return blob;
}

async function deleteCustomTrackBlob(storageKey: string): Promise<void> {
  const db = await openRadioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(storageKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB delete failed'));
  });
  db.close();
}

async function clearRadioCustomTrackBlobs(): Promise<void> {
  const db = await openRadioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      if (typeof cursor.key !== 'string' || !cursor.key.startsWith('sfx:')) {
        cursor.delete();
      }
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB clear failed'));
  });
  db.close();
}

export async function audioMime(blob: Blob) {
  if (!(blob instanceof Blob) || blob.size < 12 || blob.size > RADIO_MAX_UPLOAD_BYTES) return '';
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const tag = String.fromCharCode(...bytes);
  if (tag.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2 && (bytes[1] & 0x18) !== 8)) return 'audio/mpeg';
  if (tag.startsWith('OggS')) return 'audio/ogg';
  if (tag.startsWith('fLaC')) return 'audio/flac';
  if (/^RIFF....WAVE/s.test(tag)) return 'audio/wav';
  if (tag.slice(4, 8) === 'ftyp') return 'audio/mp4';
  if (tag.startsWith('\x1a\x45\xdf\xa3')) return 'audio/webm';
  if (/^FORM....AIF[FC]/s.test(tag)) return 'audio/aiff';
  return '';
}

// 文件句柄失效和编码不支持都可能报 NotSupportedError。只重读一次，不能让旧请求抢播。
export async function playRadioSource(
  spec: RadioTrackSourceSpec,
  resolve: (spec: RadioTrackSourceSpec, staleUrl?: string) => Promise<string>,
  play: (url: string) => Promise<void>,
  current: () => boolean,
) {
  const url = await resolve(spec);
  if (!current()) return;
  try {
    await play(url);
  } catch (error) {
    if (!current() || spec.kind !== 'custom' || !(error instanceof Error) || error.name !== 'NotSupportedError') throw error;
    const fresh = await resolve(spec, url);
    if (current()) await play(fresh);
  }
}

function validateAudioUploadFile(file: File): string | null {
  if (!file) return '未选择音频文件';
  if (file.size <= 0 || file.size > RADIO_MAX_UPLOAD_BYTES) {
    return `音频文件体积需在 40 MB 以内（当前 ${(file.size / (1024 * 1024)).toFixed(1)} MB）`;
  }
  const isAudioMime = file.type.startsWith('audio/');
  const isAudioExt = /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i.test(file.name);
  if (!isAudioMime && !isAudioExt) {
    return '仅支持音频文件（MP3 / WAV / OGG / FLAC / M4A / WEBM）';
  }
  return null;
}

function buildPresetUrl(assetPath: string): string {
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${assetPath.replace(/^\/+/, '')}`;
}

export interface EventSfxLastTriggered {
  ruleId: EventSfxRuleId;
  detail: string;
  atMs: number;
}

export interface EventSfxController {
  config: EventSfxConfig;
  setEnabled(enabled: boolean): void;
  setVolume(volume: number): void;
  setCooldownSec(sec: number): void;
  setDuckBgm(duckBgm: boolean): void;
  setRuleEnabled(ruleId: EventSfxRuleId, enabled: boolean): void;
  uploadRuleAudio(ruleId: EventSfxRuleId, file: File): Promise<boolean>;
  resetRuleAudio(ruleId: EventSfxRuleId): Promise<void>;
  previewRule(ruleId: EventSfxRuleId): void;
  lastTriggered: EventSfxLastTriggered | null;
  activeRuleId: EventSfxRuleId | null;
  isDuckingBgm?: boolean;
  error: string;
}

export function useTacticalEventSfx({
  report,
  live,
  targetKeys,
  isLiteBrand = false,
  onDuckRequest,
  isDuckingBgm = false,
}: {
  report: BattleReport | null;
  live: boolean;
  targetKeys?: ReadonlySet<string>;
  isLiteBrand?: boolean;
  onDuckRequest?: (shouldDuck: boolean, holdMs: number) => void;
  isDuckingBgm?: boolean;
}) {
  const [config, setConfig] = useState<EventSfxConfig>(() => {
    try {
      return restoreEventSfxConfig(window.localStorage.getItem(EVENT_SFX_STORAGE_KEY));
    } catch {
      return defaultEventSfxConfig();
    }
  });
  const [lastTriggered, setLastTriggered] = useState<EventSfxLastTriggered | null>(null);
  const [activeRuleId, setActiveRuleId] = useState<EventSfxRuleId | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    try {
      window.localStorage.setItem(EVENT_SFX_STORAGE_KEY, JSON.stringify(config));
    } catch { setError('提示音配置未能保存，请检查本地存储空间'); }
  }, [config]);

  const sfxAudioRef = useRef<HTMLAudioElement | null>(null);
  const sfxCustomUrlsRef = useRef<Map<string, string>>(new Map());
  const runtimeStateRef = useRef<EventSfxRuntimeState>(createEventSfxRuntimeState());
  const playSeqRef = useRef(0);
  const replacing = useRef(false);
  const activeClearTimerRef = useRef<number | null>(null);
  const activeMaxTimerRef = useRef<number | null>(null);

  const configRef = useRef(config);
  configRef.current = config;
  const onDuckRequestRef = useRef(onDuckRequest);
  onDuckRequestRef.current = onDuckRequest;

  const clearActiveTimers = useCallback(() => {
    if (activeClearTimerRef.current !== null) {
      window.clearTimeout(activeClearTimerRef.current);
      activeClearTimerRef.current = null;
    }
    if (activeMaxTimerRef.current !== null) {
      window.clearTimeout(activeMaxTimerRef.current);
      activeMaxTimerRef.current = null;
    }
  }, []);

  const ensureSfxAudio = useCallback(() => {
    if (!sfxAudioRef.current) {
      const a = new Audio();
      a.loop = false;
      a.preload = 'auto';
      sfxAudioRef.current = a;
    }
    return sfxAudioRef.current;
  }, []);

  useEffect(() => {
    const audio = sfxAudioRef.current;
    if (audio && !audio.paused) {
      audio.volume = Math.max(0, Math.min(1, config.volume));
    }
  }, [config.volume]);

  const resolveRuleAudioUrl = useCallback(async (ruleId: EventSfxRuleId, seq: number): Promise<string> => {
    const ruleCfg = configRef.current.rules[ruleId];
    if (ruleCfg?.customTrackName) {
      const storageKey = `sfx:${ruleId}`;
      const cached = sfxCustomUrlsRef.current.get(storageKey);
      if (cached) return cached;
      try {
        const blob = await getCustomTrackBlob(storageKey);
        if (blob && seq === playSeqRef.current) {
          const url = URL.createObjectURL(blob);
          sfxCustomUrlsRef.current.set(storageKey, url);
          return url;
        }
      } catch {
        // fall through to built-in chime
      }
    }
    return getBuiltinEventChimeUrl(ruleId);
  }, []);

  const playRuleAudio = useCallback(async (ruleId: EventSfxRuleId, isPreview: boolean) => {
    if (replacing.current) return;
    if (isPreview) setError('');
    const seq = ++playSeqRef.current;
    clearActiveTimers();
    setActiveRuleId(ruleId);

    const cfg = configRef.current;
    const willDuck = Boolean(cfg.duckBgm && onDuckRequestRef.current);
    if (willDuck) {
      onDuckRequestRef.current?.(true, EVENT_SFX_DUCK_HOLD_MS);
    }

    const minHoldUntil = Date.now() + (willDuck ? EVENT_SFX_DUCK_HOLD_MS : 900);
    let url = '';
    try {
      url = await resolveRuleAudioUrl(ruleId, seq);
    } catch {
      url = getBuiltinEventChimeUrl(ruleId);
    }
    if (playSeqRef.current !== seq || !url) {
      if (playSeqRef.current === seq) setActiveRuleId(null);
      return;
    }

    const audio = ensureSfxAudio();
    const finishUiPulse = () => {
      if (playSeqRef.current !== seq) return;
      audio.onended = null;
      audio.onerror = null;
      if (activeMaxTimerRef.current !== null) {
        window.clearTimeout(activeMaxTimerRef.current);
        activeMaxTimerRef.current = null;
      }
      const waitMs = Math.max(0, minHoldUntil - Date.now());
      if (waitMs <= 20) {
        setActiveRuleId(curr => (curr === ruleId ? null : curr));
      } else {
        activeClearTimerRef.current = window.setTimeout(() => {
          activeClearTimerRef.current = null;
          if (playSeqRef.current === seq) {
            setActiveRuleId(curr => (curr === ruleId ? null : curr));
          }
        }, waitMs);
      }
    };

    audio.onended = finishUiPulse;
    audio.onerror = finishUiPulse;
    audio.loop = false;
    audio.src = url;
    audio.currentTime = 0;
    audio.volume = Math.max(0, Math.min(1, cfg.volume));

    activeMaxTimerRef.current = window.setTimeout(() => {
      activeMaxTimerRef.current = null;
      if (playSeqRef.current === seq) {
        setActiveRuleId(curr => (curr === ruleId ? null : curr));
      }
    }, 8000);

    try {
      await audio.play();
    } catch (playErr) {
      if (seq !== playSeqRef.current) return;
      clearActiveTimers();
      audio.onended = null;
      audio.onerror = null;
      if (playSeqRef.current === seq) {
        setActiveRuleId(null);
      }
      if (willDuck) {
        onDuckRequestRef.current?.(false, 0);
      }
      if (isPreview) {
        setError(playErr instanceof Error ? `提示音播放失败：${playErr.message}` : '提示音播放失败，请确认音频权限');
      }
    }
  }, [clearActiveTimers, ensureSfxAudio, resolveRuleAudioUrl]);

  const latestEvalRef = useRef({ report, live, targetKeys, config, isLiteBrand });
  latestEvalRef.current = { report, live, targetKeys, config, isLiteBrand };

  const evaluateNow = useCallback((nowMs: number) => {
    if (replacing.current) return;
    const inputs = latestEvalRef.current;
    const res = evaluateEventSfxTriggers(runtimeStateRef.current, {
      ...inputs,
      nowMs,
    });
    runtimeStateRef.current = res.nextState;
    if (res.triggers.length > 0) {
      const primary = res.triggers[0];
      setLastTriggered({
        ruleId: primary.ruleId,
        detail: primary.detail,
        atMs: nowMs,
      });
      void playRuleAudio(primary.ruleId, false);
    }
  }, [playRuleAudio]);

  useEffect(() => {
    evaluateNow(Date.now());
  }, [report, live, targetKeys, config, isLiteBrand, evaluateNow]);

  // 1s countdown ticker ONLY during live prep when prepForceEndTs is active
  useEffect(() => {
    if (!config.enabled || !config.rules.prep_urgent_ready.enabled || !live || !report || isArchivedBattleReport(report)) {
      return;
    }
    const latestRound = report.rounds.at(-1);
    const activeNo = report.current || latestRound?.number || 0;
    const activeRound = activeNo > 0
      ? (report.rounds.find(r => r.number === activeNo) ?? latestRound)
      : latestRound;
    const phase = (report.livePhase || activeRound?.phase || '').toLowerCase();
    if ((phase !== 'prep' && phase !== 'special_prep') || !report.prepForceEndTs || report.prepForceEndTs <= 0) {
      return;
    }
    const id = window.setInterval(() => {
      evaluateNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [config.enabled, config.rules.prep_urgent_ready.enabled, live, report, evaluateNow]);

  const stopSfx = useCallback(() => {
    playSeqRef.current++;
    clearActiveTimers();
    if (sfxAudioRef.current) {
      sfxAudioRef.current.onended = null;
      sfxAudioRef.current.onerror = null;
      sfxAudioRef.current.pause();
      sfxAudioRef.current = null;
    }
    for (const u of sfxCustomUrlsRef.current.values()) URL.revokeObjectURL(u);
    sfxCustomUrlsRef.current.clear();
  }, [clearActiveTimers]);
  useEffect(() => stopSfx, [stopSfx]);
  const beginReplace = useCallback(() => {
    replacing.current = true;
    stopSfx();
    setActiveRuleId(null);
    setLastTriggered(null);
    return (next?: EventSfxConfig) => {
      replacing.current = false;
      if (next) {
        setError('');
        setConfig(next);
      }
    };
  }, [stopSfx]);

  const setEnabled = useCallback((enabled: boolean) => {
    setError('');
    setConfig(prev => ({ ...prev, enabled }));
  }, []);

  const setVolume = useCallback((volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    setConfig(prev => ({ ...prev, volume: clamped }));
  }, []);

  const setCooldownSec = useCallback((sec: number) => {
    const clamped = Number.isFinite(sec) ? Math.max(0, Math.min(60, Math.round(sec))) : 3;
    setConfig(prev => ({ ...prev, cooldownSec: clamped }));
  }, []);

  const setDuckBgm = useCallback((duckBgm: boolean) => {
    setConfig(prev => ({ ...prev, duckBgm }));
    if (!duckBgm) {
      onDuckRequestRef.current?.(false, 0);
    }
  }, []);

  const setRuleEnabled = useCallback((ruleId: EventSfxRuleId, enabled: boolean) => {
    setError('');
    setConfig(prev => ({
      ...prev,
      rules: {
        ...prev.rules,
        [ruleId]: {
          ...prev.rules[ruleId],
          enabled,
        },
      },
    }));
  }, []);

  const uploadRuleAudio = useCallback(async (ruleId: EventSfxRuleId, file: File): Promise<boolean> => {
    setError('');
    const errMsg = validateAudioUploadFile(file);
    if (errMsg) {
      setError(errMsg);
      return false;
    }
    const storageKey = `sfx:${ruleId}`;
    try {
      await putCustomTrackBlob(storageKey, file);
      const prevUrl = sfxCustomUrlsRef.current.get(storageKey);
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      sfxCustomUrlsRef.current.set(storageKey, URL.createObjectURL(file));
      const cleanName = file.name.slice(0, 120);
      setConfig(prev => ({
        ...prev,
        rules: {
          ...prev.rules,
          [ruleId]: {
            enabled: true,
            customTrackId: storageKey,
            customTrackName: cleanName,
          },
        },
      }));
      return true;
    } catch (err) {
      setError(err instanceof Error ? `保存本地音效失败：${err.message}` : '保存本地音效失败');
      return false;
    }
  }, []);

  const resetRuleAudio = useCallback(async (ruleId: EventSfxRuleId): Promise<void> => {
    setError('');
    const storageKey = `sfx:${ruleId}`;
    try {
      await deleteCustomTrackBlob(storageKey);
    } catch {
      // ignore delete errors
    }
    const prevUrl = sfxCustomUrlsRef.current.get(storageKey);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      sfxCustomUrlsRef.current.delete(storageKey);
    }
    setConfig(prev => ({
      ...prev,
      rules: {
        ...prev.rules,
        [ruleId]: {
          enabled: prev.rules[ruleId].enabled,
        },
      },
    }));
  }, []);

  const previewRule = useCallback((ruleId: EventSfxRuleId) => {
    void playRuleAudio(ruleId, true);
  }, [playRuleAudio]);

  return useMemo(() => ({
    config,
    beginReplace,
    setEnabled,
    setVolume,
    setCooldownSec,
    setDuckBgm,
    setRuleEnabled,
    uploadRuleAudio,
    resetRuleAudio,
    previewRule,
    lastTriggered,
    activeRuleId,
    isDuckingBgm,
    error,
  }), [
    config,
    beginReplace,
    setEnabled,
    setVolume,
    setCooldownSec,
    setDuckBgm,
    setRuleEnabled,
    uploadRuleAudio,
    resetRuleAudio,
    previewRule,
    lastTriggered,
    activeRuleId,
    isDuckingBgm,
    error,
  ]);
}

export interface TacticalRadioController {
  config: TacticalRadioConfig;
  importBundle(bundle: RadioBundle): Promise<void>;
  livePhase: RadioLivePhase;
  previewSlot: RadioSlotId | null;
  previewTarget: RadioPreviewTarget | null;
  activeSlot: RadioSlotId | null;
  activeEventSlot: RadioEventSlotId | null;
  activeOperatorPlayback: { charId: string; name: string; slotKind: OperatorRadioSlotKind } | null;
  activeSourceBadge: string;
  activeTrackLabel: string;
  isPlaying: boolean;
  isDucking: boolean;
  isAllyKoDucking: boolean;
  isSfxDucking: boolean;
  error: string;
  eventSfx: EventSfxController;
  getPlaybackClock(): { currentTime: number; duration: number };
  setEnabled(enabled: boolean): void;
  setVolume(volume: number): void;
  setCrossfadeMs(ms: number): void;
  setSlotEnabled(slotId: RadioSlotId, enabled: boolean): void;
  configureTracks(target: RadioPickerTarget, keys: RadioTrackId[], mode: RadioPlaybackMode): void;
  uploadLibraryTracks(files: File[]): Promise<RadioTrackId[]>;
  setSlotPlaybackMode(slotId: RadioSlotId, mode: RadioPlaybackMode): void;
  selectPreset(slotId: RadioSlotId, presetId: RadioPresetId): void;
  selectCustomTrack(slotId: RadioSlotId, trackId: string): void;
  uploadCustomTrack(slotId: RadioSlotId, file: File): Promise<boolean>;
  deleteCustomTrack(trackId: string): Promise<void>;
  restoreSlotDefault(slotId: RadioSlotId): Promise<void>;
  restoreAllDefaults(): Promise<void>;
  togglePreview(slotId: RadioSlotId): void;
  togglePreviewTrack(kind: 'preset' | 'custom', id: string): void;
  stopPreview(): void;
  // Event slots (E1 selfKo / E2 allyKo)
  setEventSlotEnabled(eventSlotId: RadioEventSlotId, enabled: boolean): void;
  selectEventPreset(eventSlotId: RadioEventSlotId, presetId: RadioPresetId): void;
  selectEventCustomTrack(eventSlotId: RadioEventSlotId, trackId: string): void;
  uploadEventCustomTrack(eventSlotId: RadioEventSlotId, file: File): Promise<boolean>;
  clearEventSlot(eventSlotId: RadioEventSlotId): void;
  togglePreviewEvent(eventSlotId: RadioEventSlotId): void;
  // Operator exclusive tracks (03 tab)
  setOperatorBgmEnabled(enabled: boolean): void;
  setBossTop1HoldSec(sec: BossTop1HoldSec): void;
  addOperatorEntry(charId: string, name: string): void;
  removeOperatorEntry(charId: string): void;
  moveOperatorEntry(charId: string, direction: 'up' | 'down'): void;
  setOperatorSlotEnabled(charId: string, slotKind: OperatorRadioSlotKind, enabled: boolean): void;
  setOperatorSlotPlaybackMode(entryKey: string, slotKind: OperatorRadioSlotKind, mode: RadioPlaybackMode): void;
  selectOperatorPreset(charId: string, slotKind: OperatorRadioSlotKind, presetId: RadioPresetId): void;
  selectOperatorCustomTrack(charId: string, slotKind: OperatorRadioSlotKind, trackId: string): void;
  uploadOperatorCustomTrack(charId: string, slotKind: OperatorRadioSlotKind, file: File): Promise<boolean>;
  clearOperatorSlot(charId: string, slotKind: OperatorRadioSlotKind): void;
  togglePreviewOperator(charId: string, slotKind: OperatorRadioSlotKind): void;
}

export function useTacticalRadio({
  report,
  banSync,
  poolTargetKeys,
  isLiveReport,
}: {
  report: BattleReport | null;
  banSync: BattleBanSyncState;
  poolTargetKeys?: ReadonlySet<string>;
  isLiveReport?: boolean;
}): TacticalRadioController {
  const [config, setConfig] = useState<TacticalRadioConfig>(() => {
    try {
      return restoreRadioConfig(window.localStorage.getItem(RADIO_STORAGE_KEY));
    } catch {
      return defaultRadioConfig();
    }
  });
  const [previewTarget, setPreviewTarget] = useState<RadioPreviewTarget | null>(null);
  const previewSlot: RadioSlotId | null = previewTarget?.kind === 'slot' ? (previewTarget.id as RadioSlotId) : null;
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAllyKoDucking, setIsAllyKoDucking] = useState(false);
  const [isSfxDucking, setIsSfxDucking] = useState(false);
  const isDucking = isAllyKoDucking || isSfxDucking;
  const [error, setError] = useState('');
  const [customRev, setCustomRev] = useState(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(RADIO_STORAGE_KEY, JSON.stringify(config));
    } catch { setError('电台配置未能保存，请检查本地存储空间'); }
  }, [config]);

  const livePhase = useMemo(
    () => resolveRadioPhase({ report, banSync }),
    [report, banSync.liveRound, banSync.ocrSeenCount, banSync.ocrStatus, banSync.syncSource],
  );

  // Cache blob URLs for presets & custom tracks so prts://app/ fetch works reliably without stream privilege
  const presetBlobUrlsRef = useRef<Map<RadioPresetId, string>>(new Map());
  const customBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const deckARef = useRef<HTMLAudioElement | null>(null);
  const deckBRef = useRef<HTMLAudioElement | null>(null);
  const stingerAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeDeckRef = useRef<'A' | 'B'>('A');
  const currentKeyRef = useRef<string>('');
  const fallbackKeyRef = useRef('');
  const generation = useRef(0);
  const importing = useRef(false);
  const fadeTimerRef = useRef<number | null>(null);
  const duckRampTimerRef = useRef<number | null>(null);
  const duckMaxTimeoutRef = useRef<number | null>(null);
  const sfxDuckTimeoutRef = useRef<number | null>(null);
  const allyKoDuckingRef = useRef(false);
  const sfxDuckingRef = useRef(false);
  const isBgmPlayingRef = useRef(false);
  isBgmPlayingRef.current = isPlaying;
  const duckMultiplierRef = useRef<number>(1);
  const volumeRef = useRef(config.volume);
  const crossfadeRef = useRef(config.crossfadeMs);
  volumeRef.current = config.volume;
  crossfadeRef.current = config.crossfadeMs;

  const runtimeStateRef = useRef<TacticalRadioRuntimeState>(createRadioRuntimeState());
  const [arbitration, setArbitration] = useState<RadioArbitrationResult>(() =>
    advanceRadioRuntimeState(createRadioRuntimeState(), {
      report,
      banSync,
      config,
      nowMs: Date.now(),
      previewTarget: null,
      customRev: 0,
    }),
  );

  const ensureDecks = useCallback(() => {
    if (!deckARef.current) {
      const a = new Audio();
      a.loop = true;
      a.preload = 'metadata';
      deckARef.current = a;
    }
    if (!deckBRef.current) {
      const b = new Audio();
      b.loop = true;
      b.preload = 'metadata';
      deckBRef.current = b;
    }
    return { a: deckARef.current, b: deckBRef.current };
  }, []);

  const ensureStingerDeck = useCallback(() => {
    if (!stingerAudioRef.current) {
      const s = new Audio();
      s.loop = false;
      s.preload = 'auto';
      stingerAudioRef.current = s;
    }
    return stingerAudioRef.current;
  }, []);

  const cancelFade = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearInterval(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  const cancelDuckTimers = useCallback(() => {
    if (duckRampTimerRef.current !== null) {
      window.clearInterval(duckRampTimerRef.current);
      duckRampTimerRef.current = null;
    }
    if (duckMaxTimeoutRef.current !== null) {
      window.clearTimeout(duckMaxTimeoutRef.current);
      duckMaxTimeoutRef.current = null;
    }
    if (sfxDuckTimeoutRef.current !== null) {
      window.clearTimeout(sfxDuckTimeoutRef.current);
      sfxDuckTimeoutRef.current = null;
    }
  }, []);

  const applyEffectiveMainVolume = useCallback(() => {
    const activeDeck = activeDeckRef.current === 'A' ? deckARef.current : deckBRef.current;
    if (activeDeck && !activeDeck.paused && fadeTimerRef.current === null) {
      activeDeck.volume = Math.max(0, Math.min(1, volumeRef.current * duckMultiplierRef.current));
    }
  }, []);

  const rampDuckMultiplier = useCallback((targetFactor: number, durationMs: number, onComplete?: () => void) => {
    if (duckRampTimerRef.current !== null) {
      window.clearInterval(duckRampTimerRef.current);
      duckRampTimerRef.current = null;
    }
    const startFactor = duckMultiplierRef.current;
    if (durationMs <= 30 || Math.abs(targetFactor - startFactor) < 0.005) {
      duckMultiplierRef.current = targetFactor;
      applyEffectiveMainVolume();
      onComplete?.();
      return;
    }
    const startAt = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - startAt) / durationMs);
      duckMultiplierRef.current = startFactor + (targetFactor - startFactor) * t;
      applyEffectiveMainVolume();
      if (t >= 1) {
        if (duckRampTimerRef.current !== null) {
          window.clearInterval(duckRampTimerRef.current);
          duckRampTimerRef.current = null;
        }
        onComplete?.();
      }
    };
    step();
    duckRampTimerRef.current = window.setInterval(step, 50);
  }, [applyEffectiveMainVolume]);

  const syncDuckMultiplier = useCallback((durationMs: number, onComplete?: () => void) => {
    const targetFactor = allyKoDuckingRef.current
      ? ALLY_KO_DUCK_FACTOR
      : sfxDuckingRef.current
        ? EVENT_SFX_DUCK_FACTOR
        : 1;
    rampDuckMultiplier(targetFactor, durationMs, onComplete);
  }, [rampDuckMultiplier]);

  const handleSfxDuckRequest = useCallback((shouldDuck: boolean, holdMs: number) => {
    if (sfxDuckTimeoutRef.current !== null) {
      window.clearTimeout(sfxDuckTimeoutRef.current);
      sfxDuckTimeoutRef.current = null;
    }
    if (!shouldDuck) {
      if (sfxDuckingRef.current) {
        sfxDuckingRef.current = false;
        setIsSfxDucking(false);
        syncDuckMultiplier(EVENT_SFX_DUCK_RELEASE_MS);
      }
      return;
    }
    const activeDeck = activeDeckRef.current === 'A' ? deckARef.current : deckBRef.current;
    const bgmPlaying = isBgmPlayingRef.current || Boolean(activeDeck && !activeDeck.paused);
    if (!bgmPlaying) return;

    sfxDuckingRef.current = true;
    setIsSfxDucking(true);
    syncDuckMultiplier(EVENT_SFX_DUCK_ATTACK_MS);
    sfxDuckTimeoutRef.current = window.setTimeout(() => {
      sfxDuckTimeoutRef.current = null;
      sfxDuckingRef.current = false;
      setIsSfxDucking(false);
      syncDuckMultiplier(EVENT_SFX_DUCK_RELEASE_MS);
    }, Math.max(200, holdMs));
  }, [syncDuckMultiplier]);

  const resolveTrackBlobUrl = useCallback(async (spec: RadioTrackSourceSpec, staleUrl?: string): Promise<string> => {
    const token = generation.current;
    if (spec.kind === 'custom') {
      const cached = customBlobUrlsRef.current.get(spec.storageKey);
      if (cached && cached !== staleUrl) return cached;
      if (cached) {
        customBlobUrlsRef.current.delete(spec.storageKey);
        URL.revokeObjectURL(cached);
      }
      const blob = await getCustomTrackBlob(spec.storageKey);
      if (!blob?.size || blob.size > RADIO_MAX_UPLOAD_BYTES) throw new Error('本地音频缺失或大小异常');
      const type = await audioMime(blob) || blob.type;
      // 正常播放只用切片，异常时才复制单曲，解除对旧 File / ZIP 切片的依赖。
      const source = staleUrl ? new Blob([await blob.arrayBuffer()], { type }) : blob.slice(0, blob.size, type);
      if (token !== generation.current) throw new Error('播放已取消');
      const existing = customBlobUrlsRef.current.get(spec.storageKey);
      if (existing) return existing;
      const url = URL.createObjectURL(source);
      customBlobUrlsRef.current.set(spec.storageKey, url);
      return url;
    }
    const presetId = spec.presetId;
    const cachedPreset = presetBlobUrlsRef.current.get(presetId);
    if (cachedPreset) return cachedPreset;
    const meta = getPresetMeta(presetId);
    const res = await fetch(buildPresetUrl(meta.assetPath));
    if (!res.ok) throw new Error(`音频资源加载失败（HTTP ${res.status}）`);
    const blob = await res.blob();
    if (token !== generation.current) throw new Error('播放已取消');
    const url = URL.createObjectURL(blob);
    presetBlobUrlsRef.current.set(presetId, url);
    return url;
  }, []);

  const stingerRequest = useRef(0);
  const stopStingerAndRestore = useCallback((smooth: boolean) => {
    stingerRequest.current++;
    if (duckMaxTimeoutRef.current !== null) {
      window.clearTimeout(duckMaxTimeoutRef.current);
      duckMaxTimeoutRef.current = null;
    }
    const stinger = stingerAudioRef.current;
    if (stinger) {
      stinger.onended = null;
      stinger.onerror = null;
      if (!stinger.paused) stinger.pause();
      stinger.currentTime = 0;
    }
    allyKoDuckingRef.current = false;
    setIsAllyKoDucking(false);
    if (smooth) {
      syncDuckMultiplier(ALLY_KO_RESTORE_MS);
    } else {
      cancelDuckTimers();
      sfxDuckingRef.current = false;
      setIsSfxDucking(false);
      duckMultiplierRef.current = 1;
      applyEffectiveMainVolume();
    }
  }, [applyEffectiveMainVolume, cancelDuckTimers, syncDuckMultiplier]);

  const triggerAllyKoStinger = useCallback(async (slot: RadioOptionalSlotConfig) => {
    if (!isOptionalSlotPlayable(slot)) return;
    const token = generation.current;
    const request = ++stingerRequest.current;
    const match = runtimeStateRef.current.matchKey;
    const current = () => token === generation.current && request === stingerRequest.current
      && match === runtimeStateRef.current.matchKey && latestInputsRef.current.config.eventSlots.allyKo === slot
      && latestInputsRef.current.config.enabled;
    const stinger = ensureStingerDeck();
    stinger.onended = stinger.onerror = null;
    stinger.pause();
    if (duckMaxTimeoutRef.current !== null) window.clearTimeout(duckMaxTimeoutRef.current);
    const finish = () => {
      if (token === generation.current && request === stingerRequest.current) stopStingerAndRestore(true);
    };
    // 整次提示共用 12 秒上限。播放列表不能延长主音轨被压低的时间。
    duckMaxTimeoutRef.current = window.setTimeout(finish, ALLY_KO_MAX_MS);
    const playNext = async () => {
      if (!current()) { finish(); return; }
      const state = { ...runtimeStateRef.current };
      const selected = chooseRadioTrack(state, slot, 'allyKo', latestInputsRef.current.config.customTracks);
      runtimeStateRef.current = state;
      const item = selected && buildOptionalSlotPlayback(selected.slot, 0, {
        once: false, sourceKind: 'event', sourceBadge: '他席淘汰 · E2', eventSlotId: 'allyKo',
      });
      if (!item || state.failedSources.has(sourceKey(item.resolve))) { finish(); return; }
      try {
        await playRadioSource(item.resolve, resolveTrackBlobUrl, async url => {
          stinger.onended = stinger.onerror = null;
          stinger.loop = slot.playbackMode === 'loop' || (isRotation(slot.playbackMode) && !selected?.queue);
          stinger.src = url;
          stinger.volume = Math.max(0, Math.min(1, volumeRef.current));
          await stinger.play();
        }, current);
      } catch (err) {
        if (!current() || (err instanceof Error && ['AbortError', 'NotAllowedError'].includes(err.name))) {
          finish();
          return;
        }
        runtimeStateRef.current = markRadioSourceFailed(runtimeStateRef.current, item);
        if (slot.playlist?.length) { void playNext(); return; }
        finish();
        return;
      }
      if (!current()) { finish(); return; }
      if (selected?.queue) {
        runtimeStateRef.current = advanceQueue(runtimeStateRef.current, selected.queue.id, selected.queue.turn);
      }
      if (!allyKoDuckingRef.current) {
        allyKoDuckingRef.current = true;
        setIsAllyKoDucking(true);
        syncDuckMultiplier(120);
      }
      stinger.onended = selected?.queue ? () => void playNext() : finish;
      stinger.onerror = finish;
    };
    await playNext();
  }, [ensureStingerDeck, resolveTrackBlobUrl, stopStingerAndRestore, syncDuckMultiplier]);

  const latestInputsRef = useRef({ report, banSync, config, previewTarget, customRev });
  latestInputsRef.current = { report, banSync, config, previewTarget, customRev };

  const evaluateArbitration = useCallback((nowMs: number) => {
    if (importing.current) return;
    const inputs = latestInputsRef.current;
    const res = advanceRadioRuntimeState(runtimeStateRef.current, {
      ...inputs,
      nowMs,
    });
    runtimeStateRef.current = res.nextState;
    setArbitration(prev => (isSameArbitrationView(prev, res) ? prev : res));
    if (res.allyKoTriggered) {
      void triggerAllyKoStinger(inputs.config.eventSlots.allyKo);
    }
    return res.playback;
  }, [triggerAllyKoStinger]);

  useEffect(() => {
    evaluateArbitration(Date.now());
  }, [
    report,
    banSync.liveRound,
    banSync.ocrSeenCount,
    banSync.ocrStatus,
    banSync.syncSource,
    config,
    previewTarget,
    customRev,
    evaluateArbitration,
  ]);

  // 500ms bossTop1 hold-duration / dwell-lock ticker ONLY during active Boss phase when operator BGM is enabled
  useEffect(() => {
    if (!config.enabled || !config.operatorBgmEnabled || livePhase !== 'boss') return;
    const id = window.setInterval(() => {
      evaluateArbitration(Date.now());
    }, 500);
    return () => window.clearInterval(id);
  }, [config.enabled, config.operatorBgmEnabled, livePhase, evaluateArbitration]);

  // Single-shot timer when a newer golden/deployed challenger waits for the 15s dwell lock to expire
  useEffect(() => {
    const expiry = arbitration.nextOpLockExpiryMs;
    if (!expiry || !config.enabled || !config.operatorBgmEnabled) return;
    const delay = Math.max(50, expiry - Date.now() + 40);
    const id = window.setTimeout(() => {
      evaluateArbitration(Date.now());
    }, delay);
    return () => window.clearTimeout(id);
  }, [arbitration.nextOpLockExpiryMs, config.enabled, config.operatorBgmEnabled, evaluateArbitration]);

  // 静音、换局或切换事件曲时取消旧请求，避免旧音源在新局补播。
  useEffect(() => () => {
    if (duckMaxTimeoutRef.current !== null || allyKoDuckingRef.current) stopStingerAndRestore(true);
  }, [config.enabled, config.eventSlots.allyKo, report?.match, stopStingerAndRestore]);

  // Stop stinger immediately if master radio is turned off without an active preview, or clear SFX ducking when BGM stops
  useEffect(() => {
    if (!config.enabled && !previewTarget && isDucking) {
      stopStingerAndRestore(false);
    }
  }, [config.enabled, previewTarget, isDucking, stopStingerAndRestore]);

  useEffect(() => {
    if (!isPlaying && sfxDuckingRef.current) {
      if (sfxDuckTimeoutRef.current !== null) {
        window.clearTimeout(sfxDuckTimeoutRef.current);
        sfxDuckTimeoutRef.current = null;
      }
      sfxDuckingRef.current = false;
      setIsSfxDucking(false);
      duckMultiplierRef.current = allyKoDuckingRef.current ? ALLY_KO_DUCK_FACTOR : 1;
    }
  }, [isPlaying]);

  const eventSfx = useTacticalEventSfx({
    report,
    live: isLiveReport ?? Boolean(report && !isArchivedBattleReport(report)),
    targetKeys: poolTargetKeys,
    isLiteBrand: false,
    onDuckRequest: handleSfxDuckRequest,
    isDuckingBgm: isSfxDucking,
  });

  const activeSelection = arbitration.playback;
  const activeSlot: RadioSlotId | null = activeSelection?.slotId ?? null;
  const activeEventSlot: RadioEventSlotId | null = activeSelection?.eventSlotId ?? null;
  const activeOperatorPlayback = useMemo(
    () => (activeSelection?.operatorCharId && activeSelection.operatorSlotKind
      ? {
        charId: activeSelection.operatorCharId,
        name: activeSelection.operatorName ?? '',
        slotKind: activeSelection.operatorSlotKind,
      }
      : null),
    [activeSelection?.operatorCharId, activeSelection?.operatorName, activeSelection?.operatorSlotKind],
  );
  const activeSourceBadge = activeSelection?.sourceBadge ?? '';
  const activeTrackKey = activeSelection?.key ?? '';
  const activeTrackLabel = activeSelection?.label ?? '';

  // Sync live volume slider directly to active deck (with ducking factor) and stinger deck
  useEffect(() => {
    applyEffectiveMainVolume();
    const stinger = stingerAudioRef.current;
    if (stinger && !stinger.paused) {
      stinger.volume = Math.max(0, Math.min(1, config.volume));
    }
  }, [config.volume, applyEffectiveMainVolume]);

  // Crossfade playback controller
  useEffect(() => {
    if (importing.current) return;
    const token = generation.current;
    let cancelled = false;
    const { a, b } = ensureDecks();

    const startCrossfade = (incoming: HTMLAudioElement | null, outgoing: HTMLAudioElement | null) => {
      cancelFade();
      const ms = crossfadeRef.current;
      const outStartVol = outgoing && !outgoing.paused ? outgoing.volume : 0;

      if (ms <= 40) {
        if (outgoing) {
          outgoing.onended = null;
          outgoing.pause();
          outgoing.volume = 0;
        }
        if (incoming) {
          incoming.volume = Math.max(0, Math.min(1, volumeRef.current * duckMultiplierRef.current));
        } else {
          setIsPlaying(false);
        }
        return;
      }

      // Use 50ms timer instead of requestAnimationFrame so crossfade never freezes when game window is focused
      const startAt = Date.now();
      const step = () => {
        const t = Math.min(1, (Date.now() - startAt) / ms);
        const targetVol = Math.max(0, Math.min(1, volumeRef.current * duckMultiplierRef.current));
        if (outgoing && !outgoing.paused) {
          outgoing.volume = Math.max(0, outStartVol * (1 - t));
        }
        if (incoming) {
          incoming.volume = Math.max(0, Math.min(1, targetVol * t));
        }
        if (t >= 1) {
          cancelFade();
          if (outgoing) {
            outgoing.onended = null;
            outgoing.pause();
            outgoing.currentTime = 0;
            outgoing.volume = 0;
          }
          if (!incoming) {
            setIsPlaying(false);
          }
        }
      };
      step();
      fadeTimerRef.current = window.setInterval(step, 50);
    };

    if (!activeSelection || !activeTrackKey) {
      // 曲终到下一首 play() 成功之间可能已离局。取消尚未接管的静音轨道，
      // 即使旧曲的 key 已清空也要同步停止状态。
      const outgoing = activeDeckRef.current === 'A' ? a : b;
      const pending = activeDeckRef.current === 'A' ? b : a;
      pending.onended = null;
      if (!pending.paused) pending.pause();
      if (currentKeyRef.current) {
        currentKeyRef.current = '';
        outgoing.onended = null;
        startCrossfade(null, outgoing);
      } else {
        cancelFade();
        outgoing.pause();
        setIsPlaying(false);
      }
      return () => { cancelled = true; };
    }

    if (currentKeyRef.current === activeTrackKey) {
      return () => { cancelled = true; };
    }

    if (fallbackKeyRef.current !== activeTrackKey) setError('');
    fallbackKeyRef.current = '';
    const outgoing = activeDeckRef.current === 'A' ? a : b;
    const nextDeckName = activeDeckRef.current === 'A' ? 'B' : 'A';
    const incoming = nextDeckName === 'A' ? a : b;
    const isOneShot = activeSelection.once;
    const isSelfKoLive = activeSelection.sourceKind === 'event' && activeSelection.eventSlotId === 'selfKo';
    const isSlotPreview = activeSelection.sourceKind === 'preview';
    const activeMatchKeySnapshot = runtimeStateRef.current.matchKey;

    const current = () => !cancelled && generation.current === token;
    const stopAfterFailure = (error: unknown) => {
      if (!current()) return;
      cancelFade();
      incoming.onended = null;
      incoming.pause();
      incoming.volume = 0;
      const name = error instanceof Error ? error.name : '';
      const location = activeSelection.sourceBadge || (activeSlot ? getSlotMeta(activeSlot).title : '试听');
      const title = `${location}「${activeSelection.label}」`;
      const denied = name === 'NotAllowedError';
      const aborted = name === 'AbortError';
      if (name === 'NotSupportedError' && activeSelection.resolve.kind === 'custom') {
        const key = activeSelection.resolve.storageKey;
        const cached = customBlobUrlsRef.current.get(key);
        if (cached && cached === incoming.src) {
          URL.revokeObjectURL(cached);
          customBlobUrlsRef.current.delete(key);
        }
      }
      if (!denied && !aborted && activeSelection.sourceKind !== 'preview') {
        runtimeStateRef.current = markRadioSourceFailed(runtimeStateRef.current, activeSelection);
        const next = evaluateArbitration(Date.now());
        if (next && next.key !== activeTrackKey) {
          fallbackKeyRef.current = next.key;
          setError(`${title}无法播放，本回合已跳过。请重新导入这首曲目。`);
          if (!outgoing.paused) applyEffectiveMainVolume();
          return;
        }
      }
      outgoing.onended = null;
      outgoing.pause();
      outgoing.volume = 0;
      currentKeyRef.current = '';
      setIsPlaying(false);
      setError(denied ? `${title}自动播放受限，请点击试听后再试。`
        : aborted ? `${title}播放已中断，请重新试听。`
        : `${title}无法读取或解码，请换一首曲目或重新导入。`);
    };

    void playRadioSource(activeSelection.resolve, resolveTrackBlobUrl, async (url) => {
      cancelFade();
      if (!outgoing.paused) applyEffectiveMainVolume();
      incoming.onended = null;
      incoming.loop = !isOneShot && !activeSelection.queue;
      incoming.src = url;
      incoming.currentTime = 0;
      incoming.volume = 0;

      if (isOneShot || activeSelection.queue) {
        incoming.onended = () => {
          if (generation.current !== token || currentKeyRef.current !== activeTrackKey || activeDeckRef.current !== nextDeckName) return;
          incoming.onended = null;
          currentKeyRef.current = '';
          if (activeSelection.queue) {
            runtimeStateRef.current = markPlaylistEnded(runtimeStateRef.current, activeSelection);
            if (evaluateArbitration(Date.now())) return;
          } else if (activeSelection.sourceKind === 'slot' || activeSelection.sourceKind === 'operator') {
            runtimeStateRef.current = markOnceCompleted(runtimeStateRef.current, activeSelection);
            if (evaluateArbitration(Date.now())) return;
          }
          setIsPlaying(false);
          if (isSelfKoLive && activeMatchKeySnapshot) {
            runtimeStateRef.current = markSelfKoCompleted(runtimeStateRef.current, activeMatchKeySnapshot);
            evaluateArbitration(Date.now());
          } else if (isSlotPreview) {
            setPreviewTarget(null);
          }
        };
      }

      await incoming.play();
    }, current).then(() => {
      if (!current()) return;
      if (activeSelection.sourceKind === 'preview' && runtimeStateRef.current.failedSources.size) {
        const failedSources = new Set(runtimeStateRef.current.failedSources);
        failedSources.delete(sourceKey(activeSelection.resolve));
        runtimeStateRef.current = { ...runtimeStateRef.current, failedSources };
      }
      outgoing.onended = null;
      activeDeckRef.current = nextDeckName;
      currentKeyRef.current = activeTrackKey;
      setIsPlaying(true);
      startCrossfade(incoming, outgoing);
    }).catch(stopAfterFailure);

    return () => {
      cancelled = true;
    };
  }, [activeSelection, activeSlot, activeTrackKey, applyEffectiveMainVolume, cancelFade, ensureDecks, evaluateArbitration, resolveTrackBlobUrl]);

  // Ref-backed playback clock read on demand by FunToolsView only when visible (zero root App re-renders!)
  const getPlaybackClock = useCallback(() => {
    const deck = activeDeckRef.current === 'A' ? deckARef.current : deckBRef.current;
    if (!deck || deck.paused) return { currentTime: 0, duration: 0 };
    return {
      currentTime: Number.isFinite(deck.currentTime) ? deck.currentTime : 0,
      duration: Number.isFinite(deck.duration) ? deck.duration : 0,
    };
  }, []);

  const stopAll = useCallback(() => {
    generation.current++;
    cancelFade();
    cancelDuckTimers();
    for (const ref of [deckARef, deckBRef, stingerAudioRef]) {
      const audio = ref.current;
      if (!audio) continue;
      audio.onended = audio.onerror = null;
      audio.pause();
      ref.current = null;
    }
    currentKeyRef.current = '';
    for (const u of presetBlobUrlsRef.current.values()) URL.revokeObjectURL(u);
    for (const u of customBlobUrlsRef.current.values()) URL.revokeObjectURL(u);
    presetBlobUrlsRef.current.clear();
    customBlobUrlsRef.current.clear();
  }, [cancelFade, cancelDuckTimers]);
  useEffect(() => stopAll, [stopAll]);

  const importBundle = useCallback(async (bundle: RadioBundle) => {
    if (importing.current) throw new Error('正在导入电台配置');
    importing.current = true;
    stopAll();
    const finishSfx = eventSfx.beginReplace();
    setPreviewTarget(null);
    setIsPlaying(false);
    setIsAllyKoDucking(false);
    setIsSfxDucking(false);
    allyKoDuckingRef.current = sfxDuckingRef.current = isBgmPlayingRef.current = false;
    duckMultiplierRef.current = 1;
    setArbitration(prev => ({ ...prev, playback: null }));
    let saved = false;
    try {
      await persistRadioBundle(bundle);
      saved = true;
      runtimeStateRef.current = createRadioRuntimeState();
      setError('');
      setConfig(bundle.radio);
    } finally {
      importing.current = false;
      finishSfx(saved ? bundle.eventSfx : undefined);
      setCustomRev(r => r + 1);
    }
  }, [stopAll, eventSfx.beginReplace]);

  // Shared local file validation & IndexedDB upload helper
  const storeUploadedFile = useCallback(async (file: File): Promise<CustomTrackMeta | null> => {
    setError('');
    const errMsg = validateAudioUploadFile(file);
    if (errMsg) {
      setError(errMsg);
      return null;
    }
    try {
      const trackId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const storageKey = `track:${trackId}`;
      await putCustomTrackBlob(storageKey, file);
      // 试听与实战都从已提交的曲库取音频，不长期依赖用户选中的原始文件。
      const cleanName = file.name.slice(0, 120);
      return { id: trackId, name: cleanName, size: file.size, addedAt: Date.now() };
    } catch (err) {
      setError(err instanceof Error ? `保存本地音频失败：${err.message}` : '保存本地音频失败');
      return null;
    }
  }, []);

  const configureTracks = useCallback((target: RadioPickerTarget, keys: RadioTrackId[], mode: RadioPlaybackMode) => {
    setError('');
    setPreviewTarget(null);
    setConfig(prev => configureRadioTracks(prev, target, keys, mode));
  }, []);

  const uploadLibraryTracks = useCallback(async (files: File[]) => {
    const tracks: CustomTrackMeta[] = [];
    const rejected: string[] = [];
    for (const file of files) {
      const item = await storeUploadedFile(file);
      if (item) tracks.push(item);
      else rejected.push(file.name);
    }
    if (tracks.length) setConfig(prev => ({ ...prev, customTracks: [...tracks, ...prev.customTracks] }));
    if (rejected.length) setError(`未导入 ${rejected.length} 首（${rejected.slice(0, 3).join('、')}）。请检查格式、40 MB 单曲上限和剩余空间。`);
    return tracks.map((t): RadioTrackId => `track:${t.id}`);
  }, [storeUploadedFile]);

  const setEnabled = useCallback((enabled: boolean) => {
    setError('');
    if (!enabled) setPreviewTarget(null);
    setConfig(prev => ({ ...prev, enabled }));
  }, []);

  const setVolume = useCallback((volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    setConfig(prev => ({ ...prev, volume: clamped }));
  }, []);

  const setSlotPlaybackMode = useCallback((slotId: RadioSlotId, playbackMode: RadioPlaybackMode) => {
    setConfig(prev => ({
      ...prev,
      slots: { ...prev.slots, [slotId]: { ...prev.slots[slotId], playbackMode } },
    }));
  }, []);

  const setCrossfadeMs = useCallback((ms: number) => {
    const clamped = Math.max(0, Math.min(3000, Math.round(ms)));
    setConfig(prev => ({ ...prev, crossfadeMs: clamped }));
  }, []);

  const setSlotEnabled = useCallback((slotId: RadioSlotId, enabled: boolean) => {
    setConfig(prev => ({
      ...prev,
      slots: { ...prev.slots, [slotId]: { ...prev.slots[slotId], enabled } },
    }));
  }, []);

  const selectPreset = useCallback((slotId: RadioSlotId, presetId: RadioPresetId) => {
    setError('');
    setConfig(prev => ({
      ...prev,
      slots: {
        ...prev.slots,
        [slotId]: {
          ...prev.slots[slotId],
          playlist: undefined,
          source: 'preset',
          presetId,
          customTrackId: undefined,
          customName: undefined,
          customSize: undefined,
        },
      },
    }));
  }, []);

  const selectCustomTrack = useCallback((slotId: RadioSlotId, trackId: string) => {
    setError('');
    setConfig(prev => {
      const found = prev.customTracks.find(t => t.id === trackId);
      if (!found) return prev;
      return {
        ...prev,
        slots: {
          ...prev.slots,
          [slotId]: {
            ...prev.slots[slotId],
            playlist: undefined,
            enabled: true,
            source: 'custom',
            customTrackId: found.id,
            customName: found.name,
            customSize: found.size,
          },
        },
      };
    });
  }, []);

  const uploadCustomTrack = useCallback(async (slotId: RadioSlotId, file: File): Promise<boolean> => {
    const trackMeta = await storeUploadedFile(file);
    if (!trackMeta) return false;
    setConfig(prev => ({
      ...prev,
      customTracks: [trackMeta, ...prev.customTracks],
      slots: {
        ...prev.slots,
        [slotId]: {
          ...prev.slots[slotId],
          playlist: undefined,
          enabled: true,
          source: 'custom',
          customTrackId: trackMeta.id,
          customName: trackMeta.name,
          customSize: trackMeta.size,
        },
      },
    }));
    setCustomRev(r => r + 1);
    return true;
  }, [storeUploadedFile]);

  const deleteCustomTrack = useCallback(async (trackId: string) => {
    setError('');
    const storageKey = `track:${trackId}`;
    try {
      await deleteCustomTrackBlob(storageKey);
    } catch {
      // ignore IndexedDB delete errors
    }
    const prevUrl = customBlobUrlsRef.current.get(storageKey);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      customBlobUrlsRef.current.delete(storageKey);
    }
    const nextSnapshot = removeCustomTrackFromConfig(latestInputsRef.current.config, trackId);
    setPreviewTarget(curr => {
      if (!curr) return null;
      if (curr.kind === 'custom' && curr.id === trackId) return null;
      if (curr.kind === 'event' && !isOptionalSlotValid(nextSnapshot.eventSlots[curr.id as RadioEventSlotId])) {
        return null;
      }
      if (curr.kind === 'operator' && curr.charId && curr.slotKind) {
        const op = nextSnapshot.operatorEntries.find(e => e.charId === curr.charId);
        if (!op || !isOptionalSlotValid(op.slots[curr.slotKind])) return null;
      }
      return curr;
    });
    setConfig(prev => removeCustomTrackFromConfig(prev, trackId));
    setCustomRev(r => r + 1);
  }, []);

  const restoreSlotDefault = useCallback(async (slotId: RadioSlotId) => {
    setError('');
    try {
      await deleteCustomTrackBlob(slotId);
    } catch {
      // ignore legacy slot key cleanup error
    }
    const prevUrl = customBlobUrlsRef.current.get(slotId);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      customBlobUrlsRef.current.delete(slotId);
    }
    setConfig(prev => ({
      ...prev,
      slots: {
        ...prev.slots,
        [slotId]: defaultSlotConfig(slotId),
      },
    }));
    setCustomRev(r => r + 1);
  }, []);

  const restoreAllDefaults = useCallback(async () => {
    setError('');
    setPreviewTarget(null);
    stopStingerAndRestore(false);
    try {
      await clearRadioCustomTrackBlobs();
    } catch {
      // ignore IndexedDB clear errors
    }
    for (const u of customBlobUrlsRef.current.values()) URL.revokeObjectURL(u);
    customBlobUrlsRef.current.clear();
    setConfig(prev => ({
      ...defaultRadioConfig(),
      enabled: prev.enabled,
    }));
    setCustomRev(r => r + 1);
  }, [stopStingerAndRestore]);

  const togglePreview = useCallback((slotId: RadioSlotId) => {
    setError('');
    setPreviewTarget(prev => (prev?.kind === 'slot' && prev.id === slotId ? null : { kind: 'slot', id: slotId }));
  }, []);

  const togglePreviewTrack = useCallback((kind: 'preset' | 'custom', id: string) => {
    setError('');
    setPreviewTarget(prev => (prev?.kind === kind && prev.id === id ? null : { kind, id }));
  }, []);

  const stopPreview = useCallback(() => {
    setPreviewTarget(null);
  }, []);

  // ===== Event slots (E1 / E2) mutators =====
  const setEventSlotEnabled = useCallback((eventSlotId: RadioEventSlotId, enabled: boolean) => {
    setConfig(prev => {
      const slot = prev.eventSlots[eventSlotId];
      if (enabled && !isOptionalSlotValid(slot)) return prev;
      return {
        ...prev,
        eventSlots: {
          ...prev.eventSlots,
          [eventSlotId]: { ...slot, enabled },
        },
      };
    });
  }, []);

  const selectEventPreset = useCallback((eventSlotId: RadioEventSlotId, presetId: RadioPresetId) => {
    setError('');
    setConfig(prev => ({
      ...prev,
      eventSlots: {
        ...prev.eventSlots,
        [eventSlotId]: {
          enabled: true,
          source: 'preset',
          presetId,
        },
      },
    }));
  }, []);

  const selectEventCustomTrack = useCallback((eventSlotId: RadioEventSlotId, trackId: string) => {
    setError('');
    setConfig(prev => {
      const found = prev.customTracks.find(t => t.id === trackId);
      if (!found) return prev;
      return {
        ...prev,
        eventSlots: {
          ...prev.eventSlots,
          [eventSlotId]: {
            enabled: true,
            source: 'custom',
            customTrackId: found.id,
            customName: found.name,
            customSize: found.size,
          },
        },
      };
    });
  }, []);

  const uploadEventCustomTrack = useCallback(async (eventSlotId: RadioEventSlotId, file: File): Promise<boolean> => {
    const trackMeta = await storeUploadedFile(file);
    if (!trackMeta) return false;
    setConfig(prev => ({
      ...prev,
      customTracks: [trackMeta, ...prev.customTracks],
      eventSlots: {
        ...prev.eventSlots,
        [eventSlotId]: {
          enabled: true,
          source: 'custom',
          customTrackId: trackMeta.id,
          customName: trackMeta.name,
          customSize: trackMeta.size,
        },
      },
    }));
    setCustomRev(r => r + 1);
    return true;
  }, [storeUploadedFile]);

  const clearEventSlot = useCallback((eventSlotId: RadioEventSlotId) => {
    setError('');
    setPreviewTarget(prev => (prev?.kind === 'event' && prev.id === eventSlotId ? null : prev));
    setConfig(prev => ({
      ...prev,
      eventSlots: {
        ...prev.eventSlots,
        [eventSlotId]: defaultOptionalSlotConfig(),
      },
    }));
  }, []);

  const togglePreviewEvent = useCallback((eventSlotId: RadioEventSlotId) => {
    setError('');
    setPreviewTarget(prev => (prev?.kind === 'event' && prev.id === eventSlotId ? null : { kind: 'event', id: eventSlotId }));
  }, []);

  // ===== Operator BGM (03 tab) mutators =====
  const setOperatorBgmEnabled = useCallback((operatorBgmEnabled: boolean) => {
    setError('');
    setConfig(prev => ({ ...prev, operatorBgmEnabled }));
  }, []);

  const setBossTop1HoldSec = useCallback((sec: BossTop1HoldSec) => {
    setConfig(prev => ({ ...prev, bossTop1HoldSec: sanitizeBossTop1HoldSec(sec) }));
  }, []);

  const addOperatorEntry = useCallback((charId: string, name: string) => {
    const cleanCharId = charId.trim().slice(0, 64);
    const cleanName = name.trim().slice(0, 64);
    if (!cleanName) return;
    setConfig(prev => {
      const targetKey = cleanCharId || normalizeOperatorName(cleanName);
      if (prev.operatorEntries.some(e => operatorEntryKey(e) === targetKey)) {
        return prev;
      }
      return {
        ...prev,
        operatorEntries: [...prev.operatorEntries, createOperatorRadioEntry(cleanCharId, cleanName)],
      };
    });
  }, []);

  const removeOperatorEntry = useCallback((charId: string) => {
    setPreviewTarget(prev => (prev?.kind === 'operator' && prev.charId === charId ? null : prev));
    setConfig(prev => ({
      ...prev,
      operatorEntries: prev.operatorEntries.filter(e => e.charId !== charId),
    }));
  }, []);

  const moveOperatorEntry = useCallback((charId: string, direction: 'up' | 'down') => {
    setConfig(prev => {
      const idx = prev.operatorEntries.findIndex(e => e.charId === charId);
      if (idx < 0) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.operatorEntries.length) return prev;
      const next = [...prev.operatorEntries];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      return { ...prev, operatorEntries: next };
    });
  }, []);

  const setOperatorSlotEnabled = useCallback((charId: string, slotKind: OperatorRadioSlotKind, enabled: boolean) => {
    setConfig(prev => ({
      ...prev,
      operatorEntries: prev.operatorEntries.map(entry => {
        if (entry.charId !== charId) return entry;
        const slot = entry.slots[slotKind];
        if (enabled && !isOptionalSlotValid(slot)) return entry;
        return {
          ...entry,
          slots: {
            ...entry.slots,
            [slotKind]: { ...slot, enabled },
          },
        };
      }),
    }));
  }, []);

  const setOperatorSlotPlaybackMode = useCallback((
    entryKey: string, slotKind: OperatorRadioSlotKind, playbackMode: RadioPlaybackMode,
  ) => {
    setConfig(prev => ({
      ...prev,
      operatorEntries: prev.operatorEntries.map(entry => operatorEntryKey(entry) !== entryKey ? entry : {
        ...entry,
        slots: { ...entry.slots, [slotKind]: { ...entry.slots[slotKind], playbackMode } },
      }),
    }));
  }, []);

  const selectOperatorPreset = useCallback((charId: string, slotKind: OperatorRadioSlotKind, presetId: RadioPresetId) => {
    setError('');
    setConfig(prev => ({
      ...prev,
      operatorEntries: prev.operatorEntries.map(entry => (
        entry.charId !== charId
          ? entry
          : {
            ...entry,
            slots: {
              ...entry.slots,
              [slotKind]: {
                playbackMode: entry.slots[slotKind].playbackMode ?? 'loop',
                enabled: true,
                source: 'preset',
                presetId,
              },
            },
          }
      )),
    }));
  }, []);

  const selectOperatorCustomTrack = useCallback((charId: string, slotKind: OperatorRadioSlotKind, trackId: string) => {
    setError('');
    setConfig(prev => {
      const found = prev.customTracks.find(t => t.id === trackId);
      if (!found) return prev;
      return {
        ...prev,
        operatorEntries: prev.operatorEntries.map(entry => (
          entry.charId !== charId
            ? entry
            : {
              ...entry,
              slots: {
                ...entry.slots,
                [slotKind]: {
                  playbackMode: entry.slots[slotKind].playbackMode ?? 'loop',
                  enabled: true,
                  source: 'custom',
                  customTrackId: found.id,
                  customName: found.name,
                  customSize: found.size,
                },
              },
            }
        )),
      };
    });
  }, []);

  const uploadOperatorCustomTrack = useCallback(async (
    charId: string,
    slotKind: OperatorRadioSlotKind,
    file: File,
  ): Promise<boolean> => {
    const trackMeta = await storeUploadedFile(file);
    if (!trackMeta) return false;
    setConfig(prev => ({
      ...prev,
      customTracks: [trackMeta, ...prev.customTracks],
      operatorEntries: prev.operatorEntries.map(entry => (
        entry.charId !== charId
          ? entry
          : {
            ...entry,
            slots: {
              ...entry.slots,
              [slotKind]: {
                playbackMode: entry.slots[slotKind].playbackMode ?? 'loop',
                enabled: true,
                source: 'custom',
                customTrackId: trackMeta.id,
                customName: trackMeta.name,
                customSize: trackMeta.size,
              },
            },
          }
      )),
    }));
    setCustomRev(r => r + 1);
    return true;
  }, [storeUploadedFile]);

  const clearOperatorSlot = useCallback((charId: string, slotKind: OperatorRadioSlotKind) => {
    setError('');
    const targetId = `${charId}:${slotKind}`;
    setPreviewTarget(prev => (prev?.kind === 'operator' && prev.id === targetId ? null : prev));
    setConfig(prev => ({
      ...prev,
      operatorEntries: prev.operatorEntries.map(entry => (
        entry.charId !== charId
          ? entry
          : {
            ...entry,
            slots: {
              ...entry.slots,
              [slotKind]: defaultOperatorSlotConfig(),
            },
          }
      )),
    }));
  }, []);

  const togglePreviewOperator = useCallback((charId: string, slotKind: OperatorRadioSlotKind) => {
    setError('');
    const id = `${charId}:${slotKind}`;
    setPreviewTarget(prev => (
      prev?.kind === 'operator' && prev.id === id
        ? null
        : { kind: 'operator', id, charId, slotKind }
    ));
  }, []);

  return useMemo(() => ({
    config,
    livePhase,
    previewSlot,
    previewTarget,
    activeSlot,
    activeEventSlot,
    activeOperatorPlayback,
    activeSourceBadge,
    activeTrackLabel,
    isPlaying,
    isDucking,
    isAllyKoDucking,
    isSfxDucking,
    error,
    eventSfx,
    importBundle,
    getPlaybackClock,
    configureTracks,
    uploadLibraryTracks,
    setSlotPlaybackMode,
    setOperatorSlotPlaybackMode,
    setEnabled,
    setVolume,
    setCrossfadeMs,
    setSlotEnabled,
    selectPreset,
    selectCustomTrack,
    uploadCustomTrack,
    deleteCustomTrack,
    restoreSlotDefault,
    restoreAllDefaults,
    togglePreview,
    togglePreviewTrack,
    stopPreview,
    setEventSlotEnabled,
    selectEventPreset,
    selectEventCustomTrack,
    uploadEventCustomTrack,
    clearEventSlot,
    togglePreviewEvent,
    setOperatorBgmEnabled,
    setBossTop1HoldSec,
    addOperatorEntry,
    removeOperatorEntry,
    moveOperatorEntry,
    setOperatorSlotEnabled,
    selectOperatorPreset,
    selectOperatorCustomTrack,
    uploadOperatorCustomTrack,
    clearOperatorSlot,
    togglePreviewOperator,
  }), [
    config,
    livePhase,
    previewSlot,
    previewTarget,
    activeSlot,
    activeEventSlot,
    activeOperatorPlayback,
    activeSourceBadge,
    activeTrackLabel,
    isPlaying,
    isDucking,
    isAllyKoDucking,
    isSfxDucking,
    error,
    eventSfx,
    importBundle,
    getPlaybackClock,
    configureTracks,
    uploadLibraryTracks,
    setSlotPlaybackMode,
    setOperatorSlotPlaybackMode,
    setEnabled,
    setVolume,
    setCrossfadeMs,
    setSlotEnabled,
    selectPreset,
    selectCustomTrack,
    uploadCustomTrack,
    deleteCustomTrack,
    restoreSlotDefault,
    restoreAllDefaults,
    togglePreview,
    togglePreviewTrack,
    stopPreview,
    setEventSlotEnabled,
    selectEventPreset,
    selectEventCustomTrack,
    uploadEventCustomTrack,
    clearEventSlot,
    togglePreviewEvent,
    setOperatorBgmEnabled,
    setBossTop1HoldSec,
    addOperatorEntry,
    removeOperatorEntry,
    moveOperatorEntry,
    setOperatorSlotEnabled,
    selectOperatorPreset,
    selectOperatorCustomTrack,
    uploadOperatorCustomTrack,
    clearOperatorSlot,
    togglePreviewOperator,
  ]);
}
