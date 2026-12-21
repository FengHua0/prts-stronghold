// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  markArchivedBattleReport,
  mergeLoadedHistory,
  rememberReportNumbers,
  recordStorageId,
  removeHistoryRecord,
  type ReportRecord,
  type ReportRecords,
  type ReportStoreConfig,
} from './battleReports';

const FALLBACK_STORAGE_KEY = 'prts.savedReports.v1';
const MAX_FALLBACK_RECORDS = 12;

export interface ReportStorageController {
  config: ReportStoreConfig | null;
  nativeSupported: boolean;
  initializing: boolean;
  busy: boolean;
  notice: string;
  error: string;
  chooseDir(): Promise<void>;
  resetDir(): Promise<void>;
  openDir(): Promise<void>;
  deleteRecord(entry: ReportRecord): Promise<void>;
}

function isPersistable(entry: ReportRecord | undefined): entry is ReportRecord {
  if (!entry || entry.key.startsWith('demo:')) return false;
  return (entry.report?.rounds?.length ?? 0) > 0 || (entry.report?.telemetry?.operators?.length ?? 0) > 0;
}

function fingerprintRecord(entry: ReportRecord): string {
  const rounds = Array.isArray(entry.report?.rounds) ? entry.report.rounds : [];
  const lastRound = rounds[rounds.length - 1];
  const bossKeys = rounds.reduce(
    (acc, r) => acc + Object.keys(r.bossDamage ?? {}).length + (r.bossOfficial?.length ?? 0) + (r.bossUplinkRows?.length ?? 0),
    0,
  );
  const bossOpSig = rounds.map(r => (r.bossOfficial ?? []).map(h => h.operatorName ?? '').join(',')).join(';');
  const manualNames = entry.manualNames ? JSON.stringify(entry.manualNames) : '';
  return [
    recordStorageId(entry),
    entry.label,
    entry.report.continuity ?? '',
    entry.report.catalogVersion ?? '',
    entry.report.current ?? 0,
    rounds.length,
    lastRound?.phase ?? '',
    lastRound?.leaksStatus ?? '',
    lastRound?.assistsStatus ?? '',
    // 同回合的迟到结算、换人及撤下盟约不会改变 phase 或回合数，仍须刷新归档。
    JSON.stringify(rounds.map(r => [r.selfLeaks, r.leaks, r.assists, r.uncoveredLeaks, r.leakMinimums, r.skippedCosts])),
    JSON.stringify(Object.entries(entry.report.lineups ?? {}).map(([id, s]) => [id, s?.shopLevel, s?.activeBonds])),
    JSON.stringify(Object.entries(entry.report.roundLineups ?? {}).map(([n, seats]) =>
      [n, Object.entries(seats ?? {}).map(([id, s]) => [id, s?.activeBonds])])),
    bossKeys,
    bossOpSig,
    Object.keys(entry.report?.eliminated ?? {}).length,
    entry.report.telemetry?.operators?.length ?? 0,
    entry.report.telemetry?.operators?.reduce((sum, op) => sum + (op.totalDamage ?? 0), 0) ?? 0,
    manualNames,
    entry.manualSelfSeat ?? '',
  ].join('|');
}

function loadFallbackRecords(): ReportRecord[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ReportRecord => Boolean(
      item && typeof item === 'object' && typeof item.seenAt === 'number' && item.report && Array.isArray(item.report.rounds),
    ));
  } catch {
    return [];
  }
}

function saveFallbackRecords(records: ReportRecords) {
  try {
    const all: ReportRecord[] = [];
    const seen = new Set<string>();
    for (const item of [records.live, ...records.history]) {
      if (!isPersistable(item)) continue;
      const id = recordStorageId(item);
      if (seen.has(id)) continue;
      seen.add(id);
      all.push({ ...item, key: `saved:${id}`, storageId: id });
      if (all.length >= MAX_FALLBACK_RECORDS) break;
    }
    window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors in fallback mode.
  }
}

export function useReportPersistence({
  records,
  setRecords,
  disabled = false,
}: {
  records: ReportRecords;
  setRecords: Dispatch<SetStateAction<ReportRecords>>;
  disabled?: boolean;
}): ReportStorageController {
  const storeApi = typeof window !== 'undefined' ? window.electronAPI?.reportStore : undefined;
  const [config, setConfig] = useState<ReportStoreConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const savedFingerprintsRef = useRef<Map<string, string>>(new Map());
  const latestRecordsRef = useRef(records);
  latestRecordsRef.current = records;

  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (!disabled && hydrated) rememberReportNumbers(latestRecordsRef.current);
  }, [disabled, hydrated, records.live?.label, records.history]);

  // 1. 启动自动加载已落盘战报（桌面优先本地目录，旧壳或浏览器回退 localStorage）
  useEffect(() => {
    if (disabled) return;
    let mounted = true;
    if (storeApi) {
      void storeApi.load()
        .then(res => {
          if (!mounted) return;
          setConfig(res.config);
          for (const item of res.records) {
            savedFingerprintsRef.current.set(recordStorageId(item), fingerprintRecord(item));
          }
          if (res.records.length > 0) {
            setRecords(prev => mergeLoadedHistory(prev, res.records));
          }
        })
        .catch(() => {})
        .finally(() => { if (mounted) setHydrated(true); });
    } else {
      setHydrated(true);
      const localSaved = loadFallbackRecords();
      if (localSaved.length > 0) {
        setRecords(prev => mergeLoadedHistory(prev, localSaved));
      }
    }
    return () => { mounted = false; };
  }, [disabled, setRecords, storeApi]);

  const persistSingle = useCallback(async (entry: ReportRecord) => {
    if (!storeApi || !isPersistable(entry)) return;
    const id = recordStorageId(entry);
    const fp = fingerprintRecord(entry);
    if (savedFingerprintsRef.current.get(id) === fp) return;
    savedFingerprintsRef.current.set(id, fp);
    try {
      const res = await storeApi.save({ ...entry, storageId: id });
      if (res.ok && res.config) {
        setConfig(res.config);
      } else if (!res.ok) {
        savedFingerprintsRef.current.delete(id);
      }
    } catch {
      savedFingerprintsRef.current.delete(id);
    }
  }, [storeApi]);

  // 2. 历史归档 / 手动改名 / 席位确认立刻落盘（仅监听 records.history，避免 4Hz live 包触发全量扫描）
  useEffect(() => {
    if (disabled || !hydrated) return;
    if (!storeApi) {
      saveFallbackRecords(latestRecordsRef.current);
      return;
    }
    for (const item of records.history) {
      if (isPersistable(item)) {
        void persistSingle(item);
      }
    }
  }, [disabled, hydrated, persistSingle, records.history, storeApi]);

  // 3. 实时对局节流落盘（1.2s）+ 退出前兜底刷盘
  useEffect(() => {
    if (disabled || !hydrated || !isPersistable(records.live)) return;
    // A trailing debounce never fires while snapshots arrive every 250ms.
    const timer = window.setInterval(() => {
      const target = latestRecordsRef.current.live;
      if (!storeApi) saveFallbackRecords(latestRecordsRef.current);
      else if (target) void persistSingle(target);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [disabled, hydrated, persistSingle, records.live?.key, records.live?.storageId, !!records.live?.report.rounds.length, !!records.live?.report.telemetry?.operators?.length, storeApi]);

  useEffect(() => {
    if (disabled) return;
    const onUnload = () => {
      const cur = latestRecordsRef.current;
      if (!storeApi) {
        saveFallbackRecords(cur);
        return;
      }
      if (isPersistable(cur.live)) {
        const id = recordStorageId(cur.live);
        const fp = fingerprintRecord(cur.live);
        if (savedFingerprintsRef.current.get(id) !== fp) {
          savedFingerprintsRef.current.set(id, fp);
          void storeApi.save({ ...cur.live, storageId: id });
        }
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [disabled, storeApi]);

  const chooseDir = useCallback(async () => {
    if (!storeApi || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await storeApi.chooseDir({ migrate: true });
      if (res.config) setConfig(res.config);
      if (res.error) {
        setError(res.error);
      } else if (!res.canceled) {
        savedFingerprintsRef.current.clear();
        for (const item of res.records) {
          markArchivedBattleReport(item.report);
          savedFingerprintsRef.current.set(recordStorageId(item), fingerprintRecord(item));
        }
        setRecords(prev => mergeLoadedHistory({ live: prev.live, history: [] }, res.records));
        setNotice(res.migratedCount > 0
          ? `已切换保存路径，并自动迁移 ${res.migratedCount} 局本地战报。`
          : '已切换本地战报保存路径。');
      }
    } catch {
      setError('切换保存路径失败，请确认目标文件夹可写入。');
    } finally {
      setBusy(false);
    }
  }, [busy, setRecords, storeApi]);

  const resetDir = useCallback(async () => {
    if (!storeApi || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await storeApi.resetDir();
      setConfig(res.config);
      savedFingerprintsRef.current.clear();
      for (const item of res.records) {
        markArchivedBattleReport(item.report);
        savedFingerprintsRef.current.set(recordStorageId(item), fingerprintRecord(item));
      }
      setRecords(prev => mergeLoadedHistory({ live: prev.live, history: [] }, res.records));
      setNotice(res.config?.dir ? `已恢复默认战报路径：${res.config.dir}` : '已恢复为默认战报路径。');
    } catch {
      setError('恢复默认路径失败。');
    } finally {
      setBusy(false);
    }
  }, [busy, setRecords, storeApi]);

  const openDir = useCallback(async () => {
    if (!storeApi) return;
    setError('');
    const ok = await storeApi.openDir().catch(() => false);
    if (!ok) setError('无法打开战报目录，请检查文件夹是否存在。');
  }, [storeApi]);

  const deleteRecord = useCallback(async (entry: ReportRecord) => {
    const id = recordStorageId(entry);
    setError('');
    setNotice('');
    if (storeApi) {
      const res = await storeApi.remove(id).catch(() => ({ ok: false, config: undefined }));
      if (res.config) setConfig(res.config);
    }
    savedFingerprintsRef.current.delete(id);
    setRecords(prev => {
      const next = removeHistoryRecord(prev, entry.key);
      if (!storeApi) saveFallbackRecords(next);
      return next;
    });
  }, [setRecords, storeApi]);

  return useMemo(() => ({
    config,
    nativeSupported: Boolean(storeApi),
    initializing: !disabled && !!storeApi && !hydrated,
    busy,
    notice,
    error,
    chooseDir,
    resetDir,
    openDir,
    deleteRecord,
  }), [busy, chooseDir, config, deleteRecord, disabled, error, hydrated, notice, openDir, resetDir, storeApi]);
}
