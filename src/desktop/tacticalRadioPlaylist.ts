// 青逝痕 Tenkinoko 制作
import type {
  ActiveRadioPlayback, CustomTrackMeta, OperatorRadioSlotKind, RadioEventSlotId,
  RadioOptionalSlotConfig, RadioPlaybackMode, RadioPresetId, RadioSlotId, TacticalRadioRuntimeState,
} from './tacticalRadio';

export type RadioTrackId = `preset:${RadioPresetId}` | `track:${string}`;
export type RadioPickerTarget =
  | { kind: 'slot'; slotId: RadioSlotId }
  | { kind: 'event'; eventSlotId: RadioEventSlotId }
  | { kind: 'operator'; charId: string; operatorName: string; slotKind: OperatorRadioSlotKind };

export const isRotation = (mode?: RadioPlaybackMode) => mode === 'list' || mode === 'shuffle';
export const playbackMode = (value: unknown, fallback: RadioPlaybackMode): RadioPlaybackMode =>
  value === 'once' || value === 'loop' || value === 'list' || value === 'shuffle' ? value : fallback;

export function selectedTracks(slot: RadioOptionalSlotConfig): RadioTrackId[] {
  if (slot.playlist?.length) return slot.playlist;
  if (slot.source === 'preset' && slot.presetId) return [`preset:${slot.presetId}`];
  if (slot.source === 'custom' && slot.customTrackId) return [`track:${slot.customTrackId}`];
  return [];
}

/** 仅保存曲目引用。首曲同时写回原单曲字段，使原版客户端和单曲试听仍能读取。 */
export function withTracks<T extends RadioOptionalSlotConfig>(
  slot: T, keys: RadioTrackId[], library: readonly CustomTrackMeta[], phase = false,
): T {
  if (!keys.length) return slot;
  const next = { ...slot };
  delete next.playlist;
  delete next.customTrackId;
  delete next.customName;
  delete next.customSize;
  if (!phase) delete next.presetId;
  if (keys[0].startsWith('preset:')) {
    next.source = 'preset';
    next.presetId = keys[0].slice(7) as RadioPresetId;
  } else {
    const id = keys[0].slice(6);
    const track = library.find(t => t.id === id);
    if (!track) return slot;
    next.source = 'custom';
    next.customTrackId = track.id;
    next.customName = track.name;
    if (track.size) next.customSize = track.size;
  }
  if (keys.length > 1) next.playlist = keys;
  return next;
}

export function cleanTrackIds(
  raw: unknown, ids: ReadonlySet<string>, isPreset: (id: string) => boolean,
): RadioTrackId[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((item): item is RadioTrackId =>
    typeof item === 'string' && (item.startsWith('preset:') ? isPreset(item.slice(7))
      : item.startsWith('track:') && ids.has(item.slice(6)))))];
}

export interface RadioQueue {
  mode: 'list' | 'shuffle';
  tracks: readonly RadioTrackId[];
  order: readonly RadioTrackId[];
  index: number;
  turn: number;
  last?: RadioTrackId;
}

export function radioOrder(
  keys: readonly RadioTrackId[], shuffle: boolean, last?: RadioTrackId, random = Math.random,
): RadioTrackId[] {
  const order = [...keys];
  if (!shuffle) return order;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.length > 1 && order[0] === last) {
    const j = 1 + Math.floor(random() * (order.length - 1));
    [order[0], order[j]] = [order[j], order[0]];
  }
  return order;
}

export function advanceQueue(state: TacticalRadioRuntimeState, queueId: string, turn: number) {
  const q = state.queues.get(queueId);
  if (!q || q.turn !== turn) return state;
  const queues = new Map(state.queues);
  queues.set(queueId, { ...q, index: q.index + 1, turn: q.turn + 1, last: q.order[q.index] });
  return { ...state, queues };
}

export function markPlaylistEnded(state: TacticalRadioRuntimeState, playback: ActiveRadioPlayback) {
  return playback.queue ? advanceQueue(state, playback.queue.id, playback.queue.turn) : state;
}

const failedId = (id: RadioTrackId) => id.startsWith('track:') ? 'custom:' + id : id;

/** 只修改本次仲裁新建的 state。刷新战报、试听、校验候选时不得消耗队列。 */
export function chooseRadioTrack<T extends RadioOptionalSlotConfig>(
  state: TacticalRadioRuntimeState, slot: T, id: string, library: readonly CustomTrackMeta[],
): { slot: T; queue?: { id: string; turn: number } } | null {
  const keys = slot.playlist;
  if (!keys?.length) return { slot };
  const valid = (key: RadioTrackId) => !state.failedSources.has(failedId(key));
  if (!isRotation(slot.playbackMode)) {
    const first = keys.find(valid);
    return first ? { slot: first === keys[0] ? slot : withTracks(slot, [first], library) } : null;
  }
  const mode = slot.playbackMode === 'shuffle' ? 'shuffle' : 'list';
  const prev = state.queues.get(id);
  const same = prev && prev.mode === mode && (prev.tracks === keys || (
    prev.tracks.length === keys.length && keys.every((key, i) => key === prev.tracks[i])));
  let q: RadioQueue = same ? prev : {
    mode, tracks: keys, order: [], index: 0, turn: (prev?.turn ?? -1) + 1,
  };
  let index = q.index;
  while (index < q.order.length && !valid(q.order[index])) index++;
  if (index === q.order.length) {
    const available = keys.filter(valid);
    if (!available.length) return null;
    q = { ...q, order: radioOrder(available, mode === 'shuffle', q.last), index: 0 };
  } else if (index !== q.index) {
    q = { ...q, index, turn: q.turn + 1 };
  }
  if (q !== prev) state.queues = new Map(state.queues).set(id, q);
  return { slot: withTracks(slot, [q.order[q.index]], library), queue: { id, turn: q.turn } };
}

export function bindRadioQueue(playback: ActiveRadioPlayback, queue?: ActiveRadioPlayback['queue']) {
  if (!queue) return playback;
  return { ...playback, queue, key: JSON.stringify([queue.id, queue.turn, playback.key]) };
}
