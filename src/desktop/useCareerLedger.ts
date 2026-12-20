// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReportRecord, ReportRecords } from './battleReports';
import {
  careerHistoryEntries,
  ongoingCareerKey,
  countCareerEntriesForSequence,
  extractCareerEntryFromRecord,
  mergeCareerLedgerEntries,
  sanitizeCareerEntry,
  type CareerLedgerEntry,
} from './careerLedger';

const IDB_NAME = 'prts_career_ledger_db';
const IDB_VERSION = 1;
const IDB_STORE = 'ledger';
const LS_FALLBACK_KEY = 'prts:career-ledger:v1';
const MAX_LS_MIRROR_ENTRIES = 200;
const LIVE_UPSERT_THROTTLE_MS = 1500;
const HISTORY_UPSERT_DEBOUNCE_MS = 250;

export interface UseCareerLedgerOptions {
  records?: ReportRecords;
  recording?: boolean;
  activeMobileKey?: string | null;
  storageDir?: string | null;
  disabled?: boolean;
}

export interface UseCareerLedgerResult {
  entries: CareerLedgerEntry[];
  activeCount: number;
  loading: boolean;
  backfillCount: number;
  refresh: () => Promise<void>;
  upsertFromRecords: (recs: ReportRecord[]) => Promise<number>;
  upsertEntries: (incoming: CareerLedgerEntry[]) => Promise<void>;
  clearLedger: () => Promise<void>;
}

function entryFingerprint(entry: CareerLedgerEntry): string {
  return JSON.stringify([
    entry.matchKey,
    entry.endedAt,
    entry.catalogVersion,
    entry.mode,
    entry.difficulty,
    entry.maxRound,
    entry.clearedR14,
    entry.clearedR15,
    entry.clearedFinal,
    entry.zeroLeak,
    entry.selfSeat,
    entry.selfLeaks,
    entry.bossDamageShare,
    entry.assistKills,
    entry.assistEliteKills,
    entry.activatedBonds,
    entry.peakUnit,
    entry.peakPanelUnit,
    entry.teammates,
    entry.sourceReportId ?? '',
  ]);
}

let careerDbPromise: Promise<IDBDatabase | null> | null = null;

function openCareerDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
  if (careerDbPromise) return careerDbPromise;
  careerDbPromise = new Promise(resolve => {
    try {
      const req = globalThis.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'matchKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        careerDbPromise = null;
        resolve(null);
      };
    } catch {
      careerDbPromise = null;
      resolve(null);
    }
  });
  return careerDbPromise;
}

async function idbLoadAllEntries(): Promise<CareerLedgerEntry[] | null> {
  const db = await openCareerDb();
  if (!db) return null;
  return new Promise<CareerLedgerEntry[] | null>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        const raw = Array.isArray(req.result) ? req.result : [];
        resolve(raw.map(sanitizeCareerEntry).filter((x): x is CareerLedgerEntry => x !== null));
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutEntries(entries: CareerLedgerEntry[]): Promise<boolean> {
  if (entries.length === 0) return true;
  const db = await openCareerDb();
  if (!db) return false;
  return new Promise<boolean>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const item of entries) {
        store.put(item);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbClearEntries(): Promise<void> {
  const db = await openCareerDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function loadLocalStorageFallback(): CareerLedgerEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeCareerEntry).filter((x): x is CareerLedgerEntry => x !== null);
  } catch {
    return [];
  }
}

function saveLocalStorageFallback(entries: CareerLedgerEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(entries.slice(0, MAX_LS_MIRROR_ENTRIES)));
  } catch {
    // Ignore storage quota errors
  }
}

function clearLocalStorageFallback(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LS_FALLBACK_KEY);
  } catch {
    // Ignore
  }
}

export function useCareerLedger(options?: UseCareerLedgerOptions): UseCareerLedgerResult {
  const records = options?.records;
  const storageDir = options?.storageDir ?? null;
  const disabled = Boolean(options?.disabled);

  const storeApi = typeof window !== 'undefined' ? window.electronAPI?.reportStore : undefined;
  const hasNativeCareer = Boolean(storeApi?.loadCareerLedger && storeApi?.upsertCareerEntries);

  const [entries, setEntries] = useState<CareerLedgerEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(!disabled);
  const [backfillCount, setBackfillCount] = useState<number>(0);
  const [loadEpoch, setLoadEpoch] = useState<number>(0);

  const entriesRef = useRef<CareerLedgerEntry[]>([]);
  entriesRef.current = entries;

  const latestRecordsRef = useRef<ReportRecords | undefined>(records);
  latestRecordsRef.current = records;

  const sentFingerprintsRef = useRef<Map<string, string>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const initialBackfillDirRef = useRef<string | null>(null);
  const loadedOnceRef = useRef<boolean>(false);
  const loadSeqRef = useRef<number>(0);
  const liveTimerRef = useRef<number | null>(null);
  const historyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (liveTimerRef.current !== null) {
        window.clearTimeout(liveTimerRef.current);
        liveTimerRef.current = null;
      }
      if (historyTimerRef.current !== null) {
        window.clearTimeout(historyTimerRef.current);
        historyTimerRef.current = null;
      }
    };
  }, []);

  const persistIncoming = useCallback(async (incoming: CareerLedgerEntry[]) => {
    if (incoming.length === 0) return;
    const sanitized = incoming.map(sanitizeCareerEntry).filter((x): x is CareerLedgerEntry => x !== null);
    if (sanitized.length === 0) return;

    const toSend: CareerLedgerEntry[] = [];
    for (const item of sanitized) {
      const fp = entryFingerprint(item);
      if (sentFingerprintsRef.current.get(item.matchKey) === fp) continue;
      sentFingerprintsRef.current.set(item.matchKey, fp);
      toSend.push(item);
    }
    if (toSend.length === 0) return;

    const nextMerged = mergeCareerLedgerEntries(entriesRef.current, toSend);
    entriesRef.current = nextMerged;
    if (mountedRef.current) setEntries(nextMerged);

    if (hasNativeCareer && storeApi?.upsertCareerEntries) {
      try {
        await storeApi.upsertCareerEntries(toSend);
      } catch {
        for (const item of toSend) sentFingerprintsRef.current.delete(item.matchKey);
      }
    } else {
      await idbPutEntries(toSend);
      saveLocalStorageFallback(nextMerged);
    }
  }, [hasNativeCareer, storeApi]);

  const upsertEntries = useCallback(async (incoming: CareerLedgerEntry[]) => {
    if (disabled) return;
    await persistIncoming(incoming);
  }, [disabled, persistIncoming]);

  const upsertFromRecords = useCallback(async (recs: ReportRecord[]): Promise<number> => {
    if (disabled || !recs.length) return 0;
    const extracted: CareerLedgerEntry[] = [];
    for (const rec of recs) {
      try {
        const item = extractCareerEntryFromRecord(rec);
        if (item) extracted.push(item);
      } catch {
        // Isolate malformed legacy record so other matches still backfill cleanly
      }
    }
    if (!extracted.length) return 0;
    const existingKeys = new Set(entriesRef.current.map(e => e.matchKey));
    const newlyAdded = extracted.filter(e => !existingKeys.has(e.matchKey)).length;
    await persistIncoming(extracted);
    return newlyAdded;
  }, [disabled, persistIncoming]);

  const runLoad = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (disabled) {
      if (mountedRef.current) setLoading(false);
      return;
    }
    if (mountedRef.current) setLoading(true);
    const dirKey = storageDir ?? '__default__';
    sentFingerprintsRef.current.clear();
    loadedKeysRef.current.clear();
    loadedOnceRef.current = false;

    try {
      let loaded: CareerLedgerEntry[] = [];
      if (hasNativeCareer && storeApi?.loadCareerLedger) {
        try {
          const res = await storeApi.loadCareerLedger();
          const rawList = Array.isArray(res?.entries) ? res.entries : [];
          loaded = rawList.map(sanitizeCareerEntry).filter((x): x is CareerLedgerEntry => x !== null);
        } catch {
          loaded = [];
        }
      } else {
        const idbRows = await idbLoadAllEntries();
        const lsRows = loadLocalStorageFallback();
        if (idbRows && idbRows.length > 0) {
          loaded = mergeCareerLedgerEntries(lsRows, idbRows);
        } else {
          loaded = lsRows;
          if (lsRows.length > 0 && idbRows !== null) {
            await idbPutEntries(lsRows);
          }
        }
      }

      if (seq !== loadSeqRef.current) return;

      loaded = mergeCareerLedgerEntries([], loaded);
      for (const item of loaded) {
        sentFingerprintsRef.current.set(item.matchKey, entryFingerprint(item));
        loadedKeysRef.current.add(item.matchKey);
      }

      // Immediate backfill from already-loaded history records (per-record try/catch isolation)
      const historyRecs = latestRecordsRef.current?.history ?? [];
      const backfillItems: CareerLedgerEntry[] = [];
      let newBackfill = 0;
      for (const rec of historyRecs) {
        let extracted: CareerLedgerEntry | null = null;
        try {
          extracted = extractCareerEntryFromRecord(rec);
        } catch {
          continue;
        }
        if (!extracted) continue;
        const fp = entryFingerprint(extracted);
        if (sentFingerprintsRef.current.get(extracted.matchKey) === fp) continue;
        if (!loadedKeysRef.current.has(extracted.matchKey)) {
          newBackfill += 1;
          loadedKeysRef.current.add(extracted.matchKey);
        }
        backfillItems.push(extracted);
      }

      if (backfillItems.length > 0) {
        for (const item of backfillItems) {
          sentFingerprintsRef.current.set(item.matchKey, entryFingerprint(item));
        }
        const merged = mergeCareerLedgerEntries(loaded, backfillItems);
        if (hasNativeCareer && storeApi?.upsertCareerEntries) {
          await storeApi.upsertCareerEntries(backfillItems).catch(() => {});
        } else {
          await idbPutEntries(backfillItems);
          saveLocalStorageFallback(merged);
        }
        loaded = merged;
      }

      if (seq !== loadSeqRef.current) return;

      if (historyRecs.length > 0) {
        initialBackfillDirRef.current = dirKey;
      } else {
        initialBackfillDirRef.current = null;
      }
      loadedOnceRef.current = true;

      if (mountedRef.current) {
        entriesRef.current = loaded;
        setEntries(loaded);
        setBackfillCount(newBackfill);
        setLoadEpoch(n => n + 1);
      }
    } catch {
      if (seq === loadSeqRef.current && mountedRef.current) {
        loadedOnceRef.current = true;
        setLoadEpoch(n => n + 1);
      }
    } finally {
      if (seq === loadSeqRef.current && mountedRef.current) setLoading(false);
    }
  }, [disabled, hasNativeCareer, storageDir, storeApi]);

  useEffect(() => {
    void runLoad();
  }, [runLoad]);

  // Auto-sync & late initial backfill whenever records.history updates OR after runLoad completes
  useEffect(() => {
    if (disabled || !records?.history?.length) return;
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
    }
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null;
      if (!loadedOnceRef.current) return;
      const dirKey = storageDir ?? '__default__';
      const currentHistory = latestRecordsRef.current?.history ?? [];
      const newlyBackfilled: CareerLedgerEntry[] = [];
      const updates: CareerLedgerEntry[] = [];
      for (const rec of currentHistory) {
        let extracted: CareerLedgerEntry | null = null;
        try {
          extracted = extractCareerEntryFromRecord(rec);
        } catch {
          continue;
        }
        if (!extracted) continue;
        const fp = entryFingerprint(extracted);
        if (sentFingerprintsRef.current.get(extracted.matchKey) === fp) continue;
        if (!loadedKeysRef.current.has(extracted.matchKey)) {
          loadedKeysRef.current.add(extracted.matchKey);
          newlyBackfilled.push(extracted);
        }
        updates.push(extracted);
      }
      if (updates.length > 0) {
        void persistIncoming(updates);
      }
      if (initialBackfillDirRef.current !== dirKey) {
        initialBackfillDirRef.current = dirKey;
        if (newlyBackfilled.length > 0 && mountedRef.current) {
          setBackfillCount(prev => prev + newlyBackfilled.length);
        }
      }
    }, HISTORY_UPSERT_DEBOUNCE_MS);
  }, [disabled, loadEpoch, persistIncoming, records?.history, storageDir]);

  // Throttled upsert for active live match (every 1.5s max so 4Hz updates never block render)
  useEffect(() => {
    if (disabled || !records?.live) return;
    if (liveTimerRef.current !== null) return;
    liveTimerRef.current = window.setTimeout(() => {
      liveTimerRef.current = null;
      if (!loadedOnceRef.current) return;
      const liveRec = latestRecordsRef.current?.live;
      if (!liveRec) return;
      try {
        const extracted = extractCareerEntryFromRecord(liveRec);
        if (extracted) {
          void persistIncoming([extracted]);
        }
      } catch {
        // Ignore malformed live snapshot
      }
    }, LIVE_UPSERT_THROTTLE_MS);
  }, [disabled, loadEpoch, persistIncoming, records?.live]);

  const clearLedger = useCallback(async () => {
    sentFingerprintsRef.current.clear();
    loadedKeysRef.current.clear();
    if (hasNativeCareer && storeApi?.clearCareerLedger) {
      await storeApi.clearCareerLedger().catch(() => {});
    } else {
      await idbClearEntries();
      clearLocalStorageFallback();
    }
    entriesRef.current = [];
    if (mountedRef.current) {
      setEntries([]);
      setBackfillCount(0);
    }
  }, [hasNativeCareer, storeApi]);

  const activeKey = options?.recording ? ongoingCareerKey(records?.live) : options?.activeMobileKey;
  const history = useMemo(() => careerHistoryEntries(entries, activeKey), [entries, activeKey]);
  const activeCount = useMemo(() => countCareerEntriesForSequence(history, 'seq1'), [history]);

  return {
    entries: history,
    activeCount,
    loading,
    backfillCount,
    refresh: runLoad,
    upsertFromRecords,
    upsertEntries,
    clearLedger,
  };
}
