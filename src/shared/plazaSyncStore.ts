// 青逝痕 Tenkinoko 制作
import type { MetaCompGuide } from '../data/strongholdData';
import type { SeasonCatalog } from '../data/seasonCatalog';
import { workshopLineupToMetaCompGuide, type WorkshopFormation } from '../desktop/lineupWorkshopModel';
import { probePlazaVersion, syncPlazaComps, type PlazaCompRecord, type PlazaSyncResponse } from './plazaApi';

const DB_NAME = 'prts-stronghold-plaza-v1';
const STORE_NAME = 'sync_state';
const STATE_KEY = 'snapshot_v1';

export interface PlazaCacheState {
  lastSyncAt: string;
  itemsById: Record<string, PlazaCompRecord>;
  likedIds: string[];
  favoritedIds: string[];
}

export const EMPTY_PLAZA_CACHE: PlazaCacheState = {
  lastSyncAt: '',
  itemsById: {},
  likedIds: [],
  favoritedIds: [],
};

let memoryFallback: PlazaCacheState = EMPTY_PLAZA_CACHE;
// 只在本次启动、同一登录态已实同步后允许跳过，不把凭证写入 IndexedDB。
let syncSession: { token: string | null; synced: boolean } | undefined;

type PlazaVoteKind = 'upvote' | 'favorite';

interface PlazaVoteMutationEntry {
  compId: string;
  kind: PlazaVoteKind;
  active: boolean;
  seq: number;
}

let voteMutationClock = 0;
const recentVoteMutations = new Map<string, PlazaVoteMutationEntry>();

function voteMutationKey(compId: string, kind: PlazaVoteKind): string {
  return `${kind}:${compId}`;
}

export function recordPlazaVoteMutation(
  compId: string,
  kind: PlazaVoteKind,
  active: boolean,
): number {
  const seq = ++voteMutationClock;
  recentVoteMutations.set(voteMutationKey(compId, kind), {
    compId,
    kind,
    active,
    seq,
  });
  return seq;
}

export function clearPlazaVoteMutationIfCurrent(
  compId: string,
  kind: PlazaVoteKind,
  seq: number,
): void {
  const key = voteMutationKey(compId, kind);
  const current = recentVoteMutations.get(key);
  if (current && current.seq === seq) {
    recentVoteMutations.delete(key);
  }
}

export function resetPlazaVoteMutationsForTests(): void {
  voteMutationClock = 0;
  recentVoteMutations.clear();
}

function openPlazaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadCachedPlazaState(): Promise<PlazaCacheState> {
  const db = await openPlazaDb();
  if (!db) return memoryFallback;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(STATE_KEY);
      req.onsuccess = () => {
        const raw = req.result as Partial<PlazaCacheState> | undefined;
        if (!raw || typeof raw !== 'object' || !raw.itemsById) {
          resolve(EMPTY_PLAZA_CACHE);
          return;
        }
        const state: PlazaCacheState = {
          lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : '',
          itemsById: raw.itemsById,
          likedIds: Array.isArray(raw.likedIds) ? raw.likedIds : [],
          favoritedIds: Array.isArray(raw.favoritedIds) ? raw.favoritedIds : [],
        };
        memoryFallback = state;
        resolve(state);
      };
      req.onerror = () => resolve(memoryFallback);
    } catch {
      resolve(memoryFallback);
    }
  });
}

export async function saveCachedPlazaState(state: PlazaCacheState): Promise<void> {
  memoryFallback = state;
  const db = await openPlazaDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(state, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function mergePlazaSyncDelta(
  prev: PlazaCacheState,
  delta: PlazaSyncResponse,
  options: { isFullRefresh?: boolean; hasSession?: boolean } = {},
): PlazaCacheState {
  const deletedIds = delta.deletedIds || [];
  const items = delta.items || [];
  const hasMapMutation = Boolean(options.isFullRefresh || deletedIds.length > 0 || items.length > 0);
  let nextMap: Record<string, PlazaCompRecord> = prev.itemsById;
  if (hasMapMutation) {
    nextMap = options.isFullRefresh ? {} : { ...prev.itemsById };
    for (const id of deletedIds) {
      delete nextMap[id];
    }
    for (const item of items) {
      nextMap[item.id] = item;
    }
  }
  const rawLiked = options.hasSession ? (delta.viewerVotes?.likedIds ?? []) : [];
  const rawFavorited = options.hasSession ? (delta.viewerVotes?.favoritedIds ?? []) : [];
  return {
    lastSyncAt: delta.serverTime || prev.lastSyncAt,
    itemsById: nextMap,
    likedIds: sameStringArray(prev.likedIds, rawLiked) ? prev.likedIds : [...rawLiked],
    favoritedIds: sameStringArray(prev.favoritedIds, rawFavorited) ? prev.favoritedIds : [...rawFavorited],
  };
}

// D1 按 UTC 时间文本比较游标，Date.parse 单独使用还会接受 "1" 等非时间值。
function syncTime(value: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ? Date.parse(value) : NaN;
}

export async function syncPlazaCacheIncremental(options: {
  token?: string | null;
  forceFull?: boolean;
  signal?: AbortSignal;
} = {}): Promise<PlazaCacheState> {
  const syncStartClock = voteMutationClock;
  const token = options.token || null;
  if (syncSession?.token !== token) syncSession = { token, synced: false };
  const session = syncSession;
  const current = await loadCachedPlazaState();
  const lastSyncMs = syncTime(current.lastSyncAt);
  const isFullRefresh = Boolean(options.forceFull || !Number.isFinite(lastSyncMs));
  const canProbeColdGuest = !token && current.likedIds.length === 0 && current.favoritedIds.length === 0;
  if (!isFullRefresh && (session.synced || canProbeColdGuest)) {
    const version = await probePlazaVersion(options.signal).catch(error => {
      if (options.signal?.aborted) throw error;
      return null;
    });
    if (session !== syncSession) return loadCachedPlazaState();
    // 探测期间可能发生本地点赞或收藏，不回写旧快照，也不推进服务端游标。
    if (version !== null && syncTime(version) <= lastSyncMs) {
      session.synced = true;
      return loadCachedPlazaState();
    }
  }
  if (session !== syncSession) return loadCachedPlazaState();
  const delta = await syncPlazaComps({
    since: isFullRefresh ? undefined : current.lastSyncAt,
    token,
    signal: options.signal,
  });
  if (session !== syncSession) return loadCachedPlazaState();
  let merged = mergePlazaSyncDelta(current, delta, {
    isFullRefresh,
    hasSession: Boolean(options.token),
  });
  for (const entry of recentVoteMutations.values()) {
    if (entry.seq > syncStartClock) {
      merged = applyLocalPlazaVotePatch(merged, entry.compId, {
        kind: entry.kind,
        active: entry.active,
      });
    }
  }
  await saveCachedPlazaState(merged);
  session.synced = true;
  return merged;
}

export function applyLocalPlazaCompUpsert(prev: PlazaCacheState, item: PlazaCompRecord): PlazaCacheState {
  return {
    ...prev,
    itemsById: {
      ...prev.itemsById,
      [item.id]: item,
    },
  };
}

export function applyLocalPlazaCompDelete(prev: PlazaCacheState, compId: string): PlazaCacheState {
  const nextMap = { ...prev.itemsById };
  delete nextMap[compId];
  return {
    ...prev,
    itemsById: nextMap,
    likedIds: prev.likedIds.filter(id => id !== compId),
    favoritedIds: prev.favoritedIds.filter(id => id !== compId),
  };
}

export function applyLocalPlazaVotePatch(
  prev: PlazaCacheState,
  compId: string,
  patch: {
    kind: 'upvote' | 'favorite';
    active: boolean;
    likeCount?: number;
    favoriteCount?: number;
  },
): PlazaCacheState {
  const existing = prev.itemsById[compId];
  const nextItems = existing
    ? {
      ...prev.itemsById,
      [compId]: {
        ...existing,
        likeCount: patch.likeCount ?? existing.likeCount,
        favoriteCount: patch.favoriteCount ?? existing.favoriteCount,
      },
    }
    : prev.itemsById;

  const updateSet = (list: string[], id: string, active: boolean) =>
    active ? (list.includes(id) ? list : [...list, id]) : list.filter(x => x !== id);

  return {
    ...prev,
    itemsById: nextItems,
    likedIds: patch.kind === 'upvote' ? updateSet(prev.likedIds, compId, patch.active) : prev.likedIds,
    favoritedIds: patch.kind === 'favorite' ? updateSet(prev.favoritedIds, compId, patch.active) : prev.favoritedIds,
  };
}

export function applyLocalPlazaCommentCount(prev: PlazaCacheState, compId: string, commentCount: number): PlazaCacheState {
  const existing = prev.itemsById[compId];
  const nextCount = Math.max(0, commentCount);
  if (!existing || existing.commentCount === nextCount) return prev;
  return {
    ...prev,
    itemsById: {
      ...prev.itemsById,
      [compId]: {
        ...existing,
        commentCount: nextCount,
      },
    },
  };
}

interface BuiltPlazaBundle {
  plazaGuides: MetaCompGuide[];
  plazaMapPositions: Record<string, Record<string, WorkshopFormation[]>>;
  builtinStatsById: Record<string, { likeCount: number; commentCount: number; favoriteCount: number; updatedAt: string }>;
}

interface CachedConvertedRecord {
  guide: MetaCompGuide;
  mapPositions?: Record<string, WorkshopFormation[]>;
}

const bundleCacheByCatalog = new WeakMap<SeasonCatalog, WeakMap<Record<string, PlazaCompRecord>, BuiltPlazaBundle>>();
const recordCacheByCatalog = new WeakMap<SeasonCatalog, WeakMap<PlazaCompRecord, CachedConvertedRecord | null>>();

function getCatalogBundleCache(catalog: SeasonCatalog): WeakMap<Record<string, PlazaCompRecord>, BuiltPlazaBundle> {
  let map = bundleCacheByCatalog.get(catalog);
  if (!map) {
    map = new WeakMap();
    bundleCacheByCatalog.set(catalog, map);
  }
  return map;
}

function getCatalogRecordCache(catalog: SeasonCatalog): WeakMap<PlazaCompRecord, CachedConvertedRecord | null> {
  let map = recordCacheByCatalog.get(catalog);
  if (!map) {
    map = new WeakMap();
    recordCacheByCatalog.set(catalog, map);
  }
  return map;
}

export function buildPlazaGuidesAndMaps(
  cache: PlazaCacheState,
  catalog: SeasonCatalog,
): BuiltPlazaBundle {
  const bundleCache = getCatalogBundleCache(catalog);
  const cachedBundle = bundleCache.get(cache.itemsById);
  if (cachedBundle) return cachedBundle;

  const recordCache = getCatalogRecordCache(catalog);
  const plazaGuides: MetaCompGuide[] = [];
  const plazaMapPositions: Record<string, Record<string, WorkshopFormation[]>> = {};
  const builtinStatsById: Record<string, { likeCount: number; commentCount: number; favoriteCount: number; updatedAt: string }> = {};

  for (const record of Object.values(cache.itemsById)) {
    if (record.sourceKind === 'builtin') {
      builtinStatsById[record.id] = {
        likeCount: record.likeCount,
        commentCount: record.commentCount,
        favoriteCount: record.favoriteCount,
        updatedAt: record.updatedAt,
      };
      continue;
    }
    let convertedEntry = recordCache.get(record);
    if (convertedEntry === undefined) {
      try {
        const effectiveSeasonId = record.lineup.seasonId || record.seasonId || '';
        const converted = workshopLineupToMetaCompGuide(
          {
            ...record.lineup,
            seasonId: effectiveSeasonId,
            id: record.id,
            cloudCompId: record.id,
            origin: 'plaza',
            source: 'community',
            likeCount: record.likeCount,
            commentCount: record.commentCount,
            favoriteCount: record.favoriteCount,
            updatedAt: record.updatedAt,
            author: { nickname: record.authorNickname },
          },
          catalog,
        );
        convertedEntry = {
          guide: {
            ...converted,
            seasonId: effectiveSeasonId || converted.seasonId,
            id: record.id,
            cloudCompId: record.id,
            sourceKind: 'plaza',
            authorId: record.authorId,
            authorNickname: record.authorNickname,
            likeCount: record.likeCount,
            commentCount: record.commentCount,
            favoriteCount: record.favoriteCount,
            updatedAt: record.updatedAt,
          },
          mapPositions: record.lineup.mapPositions && Object.keys(record.lineup.mapPositions).length > 0
            ? record.lineup.mapPositions
            : undefined,
        };
      } catch {
        // skip malformed cached record safely
        convertedEntry = null;
      }
      recordCache.set(record, convertedEntry);
    }
    if (convertedEntry) {
      plazaGuides.push(convertedEntry.guide);
      if (convertedEntry.mapPositions) {
        plazaMapPositions[record.id] = convertedEntry.mapPositions;
      }
    }
  }

  plazaGuides.sort((a, b) => (b.likeCount ?? 0) - (a.likeCount ?? 0) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const result: BuiltPlazaBundle = { plazaGuides, plazaMapPositions, builtinStatsById };
  bundleCache.set(cache.itemsById, result);
  return result;
}
