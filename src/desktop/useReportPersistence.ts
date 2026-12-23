// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  mergeLoadedHistory,
  mergePreparedHistory,
  prepareHistoryRecord,
  rememberReportNumbers,
  recordStorageId,
  removeHistoryRecord,
  type ReportRecord,
  type ReportRecords,
  type ReportStoreBridge,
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

type DirectoryAction = 'load' | 'choose' | 'reset';

// 同一目录只保留最新待写快照；目录更换、卸载后忽略上一代 IPC 回执。
export class ReportPersistence {
  private generation = 0;
  private hydrated = false;
  private saved = new WeakSet<ReportRecord>();
  private fingerprints = new Map<string, string>();
  private pending = new Map<string, ReportRecord>();
  private deleted = new Set<string>();
  private writing?: Promise<boolean>;
  private cancelStart?: () => void;

  constructor(
    private store: ReportStoreBridge,
    private setRecords: Dispatch<SetStateAction<ReportRecords>>,
    private setConfig: (config: ReportStoreConfig) => void,
    private setHydrated: (ready: boolean) => void,
    private setError: (error: string) => void,
    private setNotice: (notice: string) => void,
    private setBusy: (busy: boolean) => void,
  ) {}

  start() {
    // 首帧先交给首页和输入事件。最小化启动时 rAF 可能暂停，仍要恢复战报。
    const load = () => { void this.restore('load'); };
    const timer = window.setTimeout(load, 500);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(load);
    });
    this.cancelStart = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }

  cancel() {
    this.cancelStart?.();
    this.cancelStart = undefined;
    this.generation++;
    this.hydrated = false;
    this.pending.clear();
  }

  async restore(action: DirectoryAction, previous: ReportRecord[] = []): Promise<void> {
    const wasReady = this.hydrated;
    this.cancel();
    const gen = this.generation;
    this.setHydrated(false);
    if (action !== 'load') {
      this.setBusy(true);
      this.setError('');
      this.setNotice('');
    }
    const before = new Set(previous.filter(item => this.saved.has(item) || item.key.startsWith('saved:')));
    const deleted = this.deleted = new Set<string>();
    const started = performance.now();
    try {
      const choice = action === 'choose' ? await this.store.chooseDir({ migrate: true }) : null;
      const result = choice ?? await (action === 'reset' ? this.store.resetDir() : this.store.load());
      if (gen !== this.generation) return;
      const switched = action !== 'load' && !choice?.canceled && !choice?.error;
      if (choice?.error) this.setError(choice.error);
      if (!switched && wasReady) return;
      const saved = new WeakSet<ReportRecord>();
      const prepared: ReportRecord[] = [];
      let sliceStart = performance.now();
      let yields = 0;
      for (const item of result.records) {
        if (performance.now() - sliceStart >= 8 || (prepared.length && prepared.length % 6 === 0)) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          if (gen !== this.generation) return;
          sliceStart = performance.now();
          yields++;
        }
        prepared.push(prepareHistoryRecord(item, saved));
      }
      this.saved = saved;
      this.fingerprints.clear();
      this.setConfig(result.config);
      this.setRecords(prev => {
        if (gen !== this.generation) return prev;
        const history = switched ? prev.history.filter(item => !before.has(item)) : prev.history;
        const loaded = prepared.filter(item => !deleted.has(recordStorageId(item)));
        return mergePreparedHistory({ live: prev.live, history }, loaded);
      });
      if (action === 'reset') this.setNotice(`已恢复默认战报路径：${result.config.dir}`);
      if (switched && choice) this.setNotice(choice.migratedCount > 0
        ? `已切换保存路径，并自动迁移 ${choice.migratedCount} 局本地战报。`
        : '已切换本地战报保存路径。');
      console.info(`[reports] ${action}: ${prepared.length} records, ${yields} yields, ${Math.round(performance.now() - started)}ms`);
    } catch {
      if (gen !== this.generation) return;
      this.setError(action === 'choose' ? '切换保存路径失败，请确认目标文件夹可写入。'
        : action === 'reset' ? '恢复默认路径失败。' : '读取本地战报失败。');
      if (action !== 'load' && !wasReady) return this.restore('load');
    } finally {
      if (gen === this.generation) {
        this.hydrated = true;
        this.setHydrated(true);
        this.setBusy(false);
      }
    }
  }

  async remove(entry: ReportRecord) {
    const id = recordStorageId(entry);
    const gen = this.generation;
    this.deleted.add(id);
    this.pending.delete(id);
    this.fingerprints.delete(id);
    this.setRecords(prev => removeHistoryRecord(prev, entry.key));
    const result = await this.store.remove(id).catch(() => ({ ok: false, config: undefined }));
    if (gen === this.generation && result.config) this.setConfig(result.config);
  }

  async open() {
    const gen = this.generation;
    this.setError('');
    const ok = await this.store.openDir().catch(() => false);
    if (gen === this.generation && !ok) this.setError('无法打开战报目录，请检查文件夹是否存在。');
  }

  persist(entries: ReportRecord[]): Promise<boolean> {
    if (!this.hydrated) return Promise.resolve(false);
    for (const entry of entries) {
      if (this.saved.has(entry) || !isPersistable(entry)) continue;
      const id = recordStorageId(entry);
      if (!this.deleted.has(id)) this.pending.set(id, entry);
    }
    if (!this.writing) this.writing = Promise.resolve().then(() => this.writePending());
    return this.writing;
  }

  private async writePending() {
    let saved = true;
    while (this.pending.size) {
      const [id, entry] = this.pending.entries().next().value!;
      this.pending.delete(id);
      const fp = fingerprintRecord(entry);
      if (this.fingerprints.get(id) === fp) {
        this.saved.add(entry);
        continue;
      }
      const gen = this.generation;
      const res = await this.store.save({ ...entry, storageId: id }).catch(() => ({ ok: false, config: undefined }));
      if (gen !== this.generation || this.deleted.has(id)) continue;
      if (!res.ok) {
        this.fingerprints.delete(id);
        saved = false;
      } else {
        this.fingerprints.set(id, fp);
        this.saved.add(entry);
        if (res.config) this.setConfig(res.config);
      }
    }
    this.writing = undefined;
    return saved;
  }

  async flushForRestart(latest: () => ReportRecords) {
    const gen = this.generation;
    if (!await this.persist(latest().history) || gen !== this.generation) return false;
    const { live } = latest();
    if (!isPersistable(live)) return true;
    // 节流指纹没有覆盖所有战斗字段。切档只在确认后强制补一次完整尾帧。
    this.saved.delete(live);
    this.fingerprints.delete(recordStorageId(live));
    const saved = await this.persist([live]);
    return saved && gen === this.generation;
  }

  async flushLive(entry: ReportRecord) {
    const id = recordStorageId(entry);
    if (this.deleted.has(id) || this.fingerprints.get(id) === fingerprintRecord(entry)) return true;
    return this.store.save({ ...entry, storageId: id }).then(result => result.ok, () => false);
  }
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
  const latestRecordsRef = useRef(records);
  latestRecordsRef.current = records;

  const [hydrated, setHydrated] = useState(false);
  const persistence = useMemo(() => storeApi && !disabled
    ? new ReportPersistence(storeApi, setRecords, setConfig, setHydrated, setError, setNotice, setBusy)
    : null, [disabled, storeApi, setRecords]);
  useEffect(() => {
    if (!disabled && hydrated) rememberReportNumbers(latestRecordsRef.current);
  }, [disabled, hydrated, records.live?.label, records.history]);

  // 1. 启动自动加载已落盘战报（桌面优先本地目录，旧壳或浏览器回退 localStorage）
  useEffect(() => {
    if (disabled) {
      setHydrated(false);
      setBusy(false);
      return;
    }
    if (persistence) {
      persistence.start();
      return () => persistence.cancel();
    } else {
      setHydrated(true);
      const localSaved = loadFallbackRecords();
      if (localSaved.length > 0) {
        setRecords(prev => mergeLoadedHistory(prev, localSaved));
      }
    }
  }, [disabled, setRecords, persistence]);

  // 2. 历史归档 / 手动改名 / 席位确认立刻落盘（仅监听 records.history，避免 4Hz live 包触发全量扫描）
  useEffect(() => {
    if (disabled || !hydrated) return;
    if (persistence) void persistence.persist(records.history);
    else saveFallbackRecords(latestRecordsRef.current);
  }, [disabled, hydrated, persistence, records.history]);

  // 3. 实时对局节流落盘（1.2s）+ 退出前兜底刷盘
  useEffect(() => {
    if (disabled || !hydrated || !isPersistable(records.live)) return;
    // A trailing debounce never fires while snapshots arrive every 250ms.
    const timer = window.setInterval(() => {
      const target = latestRecordsRef.current.live;
      if (!persistence) saveFallbackRecords(latestRecordsRef.current);
      else if (target) void persistence.persist([target]);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [disabled, hydrated, persistence, records.live?.key, records.live?.storageId, !!records.live?.report.rounds.length, !!records.live?.report.telemetry?.operators?.length]);

  useEffect(() => {
    if (!persistence) return;
    return window.electronAPI?.renderCompatibility?.onFlushReports?.(
      () => persistence.flushForRestart(() => latestRecordsRef.current),
    );
  }, [persistence]);

  useEffect(() => {
    if (disabled) return;
    const onUnload = () => {
      const cur = latestRecordsRef.current;
      if (!persistence) saveFallbackRecords(cur);
      else if (isPersistable(cur.live)) void persistence.flushLive(cur.live);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [disabled, persistence]);

  const chooseDir = useCallback(async () => {
    if (!busy && persistence) await persistence.restore('choose', latestRecordsRef.current.history);
  }, [busy, persistence]);

  const resetDir = useCallback(async () => {
    if (!busy && persistence) await persistence.restore('reset', latestRecordsRef.current.history);
  }, [busy, persistence]);

  const openDir = useCallback(async () => {
    if (persistence) await persistence.open();
  }, [persistence]);

  const deleteRecord = useCallback(async (entry: ReportRecord) => {
    setError('');
    setNotice('');
    if (persistence) await persistence.remove(entry);
    else setRecords(prev => removeHistoryRecord(prev, entry.key));
  }, [setRecords, persistence]);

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
