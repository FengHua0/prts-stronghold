// 青逝痕 Tenkinoko 制作
import {
  mergeBossRound,
  repairReportDiyOperators,
  REPORT_SEATS,
  withFallbackDeckPool,
  type BattleReport,
  type BattleRound,
  type BondStackCurve,
  type ReportSeat,
} from './battleReportData';
import type {
  HudCompanionOverlayPayload,
  HudDockPosition,
  HudLeftCompanionMode,
  HudLeftCompanionStyle,
} from './hudTelemetryViewModel';
import type { GameOverlayBridge } from './shopTargetStore';

export type ReportStatus = 'starting' | 'waiting' | 'connecting' | 'listening' | 'permission' | 'paused' | 'unavailable' | 'incompatible' | 'failed';
export type ClientSource = 'none' | 'pc' | 'mumu' | 'ldplayer';
export type WindowLayoutMode = 'wide' | 'rail' | 'mumu-drawer';

export function isEmulatorClientSource(source?: ClientSource): boolean {
  return source === 'mumu' || source === 'ldplayer';
}

export function emulatorShortLabel(source?: ClientSource): string {
  return source === 'ldplayer' ? '雷电' : 'MuMu';
}
export interface MumuWindowBounds {
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface NpcapInstallState {
  status: 'idle' | 'downloading' | 'installing' | 'installed' | 'error';
  message?: string;
  canFallbackCompat180?: boolean;
}
export interface ReportFeed {
  overlaySession?: string;
  status: ReportStatus;
  report: unknown;
  reportEnded?: boolean;
  reportRun: number;
  clientSource?: ClientSource;
  mumuWindow?: MumuWindowBounds | null;
  npcapInstalled?: boolean;
  captureTransport?: 'winsock' | 'npcap' | 'mixed';
  npcapInstall?: NpcapInstallState;
  failureReason?: string;
  autoRestartCount?: number;
  restarting?: boolean;
}
// 安装、进程状态、实际收包通道是三个不同信号。旧底壳未报告通道时保持待确认。
export function captureChannel(status: ReportStatus, installed?: boolean, transport?: ReportFeed['captureTransport']) {
  if (status === 'paused') return { tone: 'pending', label: '已暂停', detail: '已暂停采集，恢复后重新确认通道。' };
  if (status === 'permission') return { tone: 'error', label: '权限不足', detail: '请以管理员身份重新打开，当前无法采集。' };
  if (status === 'failed') return { tone: 'error', label: '未启动', detail: '采集组件未启动，请重启采集或查看诊断。' };
  if (status === 'unavailable') return { tone: 'error', label: '不可用', detail: '当前网络无法采集，请检查连接。' };
  if (status === 'incompatible') return { tone: 'warn', label: '未识别', detail: '当前游戏数据未能识别，请检查版本。' };
  if (status === 'listening' || status === 'connecting') {
    if (transport === 'npcap') return { tone: 'ok', label: '驱动', detail: '正在使用 Npcap 驱动采集。' };
    if (transport === 'mixed') return { tone: 'ok', label: '混合', detail: '正在使用 Npcap 和 Windows 内置通道。' };
    if (transport === 'winsock') return { tone: 'warn', label: '内置', detail: '正在使用 Windows 内置通道，部分对局数据可能缺失。' };
  }
  if (installed === false) return { tone: 'warn', label: '未装驱动', detail: '未检测到 Npcap，可尝试内置通道。' };
  return { tone: 'pending', label: '待确认', detail: installed ? '已检测到 Npcap，等待确认实际采集通道。' : '等待采集组件报告实际通道。' };
}

export interface BattleReportsBridge {
  getState(): Promise<ReportFeed>;
  showDiagnostics(): Promise<void>;
  setEnabled(enabled: boolean): Promise<ReportFeed>;
  restart?(): Promise<ReportFeed>;
  installNpcap?(options?: { preferCompat180?: boolean }): Promise<ReportFeed>;
  installNpcapLocal?(): Promise<ReportFeed>;
  recheckNpcap?(): Promise<ReportFeed>;
  openNpcapPage?(options?: { direct180?: boolean }): Promise<boolean>;
  onState(callback: (state: ReportFeed) => void): () => void;
}

export interface ReportStoreConfig {
  dir: string;
  defaultDir: string;
  isCustom: boolean;
  count: number;
  maxCount: number;
}

export interface ReportStoreLoadResult {
  config: ReportStoreConfig;
  records: ReportRecord[];
}

export interface ReportStoreChooseResult extends ReportStoreLoadResult {
  canceled: boolean;
  migratedCount: number;
  error?: string;
}

export interface ReportStoreBridge {
  load(): Promise<ReportStoreLoadResult>;
  save(record: ReportRecord): Promise<{ ok: boolean; storageId?: string; config?: ReportStoreConfig; error?: string }>;
  remove(keyOrId: string): Promise<{ ok: boolean; config?: ReportStoreConfig }>;
  chooseDir(options?: { migrate?: boolean }): Promise<ReportStoreChooseResult>;
  resetDir(): Promise<ReportStoreLoadResult>;
  openDir(): Promise<boolean>;
  loadCareerLedger?(): Promise<{ dir?: string; entries?: unknown[] } | null>;
  upsertCareerEntries?(entries: unknown): Promise<{ ok: boolean; count?: number; dir?: string }>;
  clearCareerLedger?(): Promise<{ ok: boolean; dir?: string }>;
}

export interface CovenantOcrState {
  id: string;
  /** 新底壳为同一请求的事件及调用回执使用同一个序号。 */
  requestSeq?: number;
  pageVerified?: boolean;
  restored?: boolean;
  status: 'idle' | 'scanning' | 'ready' | 'incomplete' | 'error';
  source: 'none' | 'auto' | 'manual' | 'clipboard';
  message: string;
  progress?: number;
  stageLabel?: string;
  complete: boolean;
  bannedCovenants: string[];
  seenCovenants: string[];
  missingCovenants: string[];
  shortcutAvailable?: boolean;
  sessionId?: string;
  scanMode?: 'covenant_overview' | 'banned_operators' | 'none';
  bannedOperators?: string[];
  bannedOperatorsByCovenant?: Record<string, string[]>;
  bannedSectionsSeen?: string[];
}
export interface CovenantOcrBridge {
  getState(): Promise<CovenantOcrState>;
  scanWindow(): Promise<CovenantOcrState>;
  scanClipboard(): Promise<CovenantOcrState>;
  setAutoPoll(enabled: boolean): Promise<CovenantOcrState>;
  reset(): Promise<CovenantOcrState>;
  onState(callback: (state: CovenantOcrState) => void): () => void;
}

export type HudScale = 'sm' | 'md' | 'lg';
export type HudPeekKey = 'both' | 'tilde' | 'alt' | 'off';

export interface HudOverlayAction {
  type: 'select-comp' | 'set-round' | 'scan-covenant' | 'toggle-shop-frame' | 'new-match';
  compId?: string;
  round?: number;
  enabled?: boolean;
}

export interface HudOverlayState {
  overlaySession?: string;
  open: boolean;
  reportEnded?: boolean;
  locked: boolean;
  collapsed?: boolean;
  peeking?: boolean;
  scale?: HudScale;
  dock?: HudDockPosition;
  leftMode?: HudLeftCompanionMode;
  leftStyle?: HudLeftCompanionStyle;
  alphaIndex?: number;
  shortcut: string;
  shortcutAvailable?: boolean;
  collapseShortcut?: string;
  collapseShortcutAvailable?: boolean;
  peekKey?: HudPeekKey;
  canFocusMain?: boolean;
  safeGpu?: boolean;
  status: ReportStatus;
  clientSource?: ClientSource;
  drawerCollapsed?: boolean;
  report: unknown;
  guide: {
    round: number;
    compTitle: string;
    paceTip: string;
    suggestedOperators?: string[];
    selectedCompId?: string;
    bannedCovenants?: string[];
    bannedOperators?: string[];
  };
}
export interface HudOverlayBridge {
  getState(): Promise<HudOverlayState>;
  setOpen(flag: boolean): Promise<HudOverlayState>;
  recall?(): Promise<HudOverlayState>;
  setLocked(locked: boolean): Promise<HudOverlayState>;
  setPassthrough?(
    active: boolean | { passthrough: boolean; forward?: boolean },
  ): Promise<{ ok: boolean; passthrough: boolean; locked: boolean }>;
  setContentHeight?(
    heightPx: number | null | { height: number; width?: number; ribbon?: boolean },
  ): Promise<{ ok: boolean; height: number | null; width?: number | null }>;
  setCollapsed?(collapsed: boolean): Promise<HudOverlayState>;
  setPeeking?(peeking: boolean): Promise<HudOverlayState>;
  setCollapseShortcut?(shortcut: string): Promise<HudOverlayState>;
  setPeekKey?(peekKey: HudPeekKey): Promise<HudOverlayState>;
  setScale?(scale: HudScale): Promise<HudOverlayState>;
  setDock?(dock: HudDockPosition): Promise<HudOverlayState>;
  setCompanionPrefs?(patch: {
    leftMode?: HudLeftCompanionMode;
    leftStyle?: HudLeftCompanionStyle;
    alphaIndex?: number;
  }): Promise<HudOverlayState>;
  dispatchAction?(action: HudOverlayAction): Promise<{ ok: boolean }>;
  expandDrawer?(): Promise<HudOverlayState>;
  syncGuide(guide: {
    round?: number;
    compTitle?: string;
    paceTip?: string;
    suggestedOperators?: string[];
    selectedCompId?: string;
    bannedCovenants?: string[];
    bannedOperators?: string[];
  }): Promise<HudOverlayState>;
  onState(callback: (state: HudOverlayState) => void): () => void;
  onAction?(callback: (action: HudOverlayAction) => void): () => void;
}

export interface DesktopGameOverlayBridge extends GameOverlayBridge {
  syncCompanions?(companions: HudCompanionOverlayPayload | null): Promise<unknown>;
}

export const HUD_AUTO_PASSTHROUGH_STORAGE_KEY = 'prts:hud-auto-passthrough';
export const HUD_AUTO_PASSTHROUGH_EVENT = 'prts:hud-auto-passthrough-change';

export function readHudAutoPassthrough(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HUD_AUTO_PASSTHROUGH_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHudAutoPassthrough(active: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const nextVal = active ? '1' : '0';
    if (localStorage.getItem(HUD_AUTO_PASSTHROUGH_STORAGE_KEY) === nextVal) return;
    localStorage.setItem(HUD_AUTO_PASSTHROUGH_STORAGE_KEY, nextVal);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(HUD_AUTO_PASSTHROUGH_EVENT));
    }
  } catch {
    // ignore storage errors
  }
}

export function subscribeHudAutoPassthrough(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === HUD_AUTO_PASSTHROUGH_STORAGE_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(HUD_AUTO_PASSTHROUGH_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(HUD_AUTO_PASSTHROUGH_EVENT, onChange);
  };
}

export interface LanSyncUsbReverseState {
  adbAvailable: boolean;
  status: 'idle' | 'ready' | 'unauthorized' | 'no-device' | 'no-adb' | 'error';
  devices: string[];
  unauthorized: string[];
  loopbackTarget: string;
  message: string;
}

export interface CloudCompanionState {
  enabled: boolean;
  status: 'idle' | 'connecting' | 'live' | 'fallback-http' | 'error';
  transport: 'none' | 'ws' | 'http';
  roomId: string;
  keyBase64Url: string;
  plazaOrigin: string;
  peerCount: number;
  lastPushAt: number | null;
  error: string | null;
}

export interface LanSyncState {
  enabled: boolean;
  port: number;
  pin: string;
  addresses: string[];
  peerCount: number;
  lastSyncAt: number | null;
  error: string;
  webCompanion?: boolean;
  usbReverse?: LanSyncUsbReverseState;
  cloudRelay?: CloudCompanionState;
}
export interface LanSyncBridge {
  getState(): Promise<LanSyncState>;
  setEnabled(enabled: boolean): Promise<LanSyncState>;
  refreshPin(): Promise<LanSyncState>;
  setupUsbReverse?(): Promise<LanSyncState>;
  setCloudEnabled?(enabled: boolean): Promise<LanSyncState>;
  refreshCloudRoom?(): Promise<LanSyncState>;
  syncGuide(guide: {
    bannedCovenants?: string[];
    bannedOperators?: string[];
    currentRound?: number;
    selectedCompId?: string;
    compTitle?: string;
    paceTip?: string;
    extra?: Record<string, unknown> | null;
  }): Promise<LanSyncState>;
  onState(callback: (state: LanSyncState) => void): () => void;
}

export interface WindowLayoutState {
  mode: WindowLayoutMode;
  alwaysOnTop: boolean;
  clientSource?: ClientSource;
  mumuWindow?: MumuWindowBounds | null;
  placement?: 'outside-right' | 'inside-right' | 'screen-right' | null;
  autoMumuEnabled?: boolean;
  drawerCollapsed?: boolean;
}
export interface WindowLayoutBridge {
  getMode(): Promise<WindowLayoutState>;
  setMode(mode: WindowLayoutMode): Promise<WindowLayoutState>;
  snapToMumu?(): Promise<WindowLayoutState>;
  collapseToHud?(): Promise<WindowLayoutState>;
  setAutoMumu?(enabled: boolean): Promise<WindowLayoutState>;
  onState?(callback: (state: WindowLayoutState) => void): () => void;
  onNavigateBack?(callback: () => void): () => void;
}

export interface HotUpdatePatchInfo {
  version: string;
  product: string;
  minNativeVersion: string;
  maxNativeVersion?: string;
  url: string;
  sha256: string;
  size: number;
  signature: string;
  notes?: string;
}

export interface HotUpdateNativeInfo {
  version: string;
  downloadUrl: string;
  sha256?: string;
  size?: number;
  notes?: string;
}

export interface MirrorChyanState {
  configured: boolean;
  purchaseUrl: string;
  projectUrl: string | null;
  hasCdk: boolean;
  cdkMasked: string;
  cdkExpiredAt: number | null;
  channel: 'stable' | 'beta' | 'alpha';
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseNote: string | null;
  filesize: number | null;
  canDownload: boolean;
  status: 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'ready' | 'error';
  downloadProgress: number;
  downloadedBytes: number;
  totalBytes: number;
  errorCode: number | null;
  error: string | null;
  stagedFileName: string | null;
  needsInstallPermission: boolean;
  lastCheckedAt: string | null;
}

export interface HotUpdateState {
  /** 产品清单关闭更新时由桌面壳或 Android 原生桥返回；前端不再请求更新源。 */
  updatesDisabled?: boolean;
  nativeVersion: string;
  builtinBuildId?: string;
  uiVersion: string;
  activeKind: 'builtin' | 'stable' | 'pending';
  status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready-to-restart' | 'error';
  downloadProgress: number;
  error: string | null;
  lastCheckedAt: string | null;
  lastRollbackReason: string | null;
  availableUi: HotUpdatePatchInfo | null;
  stagedUiVersion: string | null;
  previousUiVersion?: string | null;
  nativeUpdate: HotUpdateNativeInfo | null;
  activeData: Record<string, unknown> | null;
  announcement: string | null;
  mirrorchyan?: MirrorChyanState | null;
}

export interface HotUpdateBridge {
  mirrorChyanSafeRedirect?: boolean;
  portableCleanup?: boolean;
  openOfficialDownload?(channel: 'quark' | 'github'): Promise<boolean>;
  copyOfficialGroup?(): Promise<boolean>;
  getState(): Promise<HotUpdateState>;
  check(options?: { manual: boolean }): Promise<HotUpdateState>;
  downloadUi(): Promise<HotUpdateState>;
  applyRestart(): Promise<void>;
  confirmHealthy(): Promise<HotUpdateState>;
  rollback(): Promise<HotUpdateState>;
  openNativeDownload(): Promise<boolean>;
  setMirrorChyanCdk?: (cdk: string) => Promise<HotUpdateState>;
  downloadNativeMirrorChyan?: () => Promise<HotUpdateState>;
  installNativeMirrorChyan?: () => Promise<HotUpdateState>;
  revealNativeMirrorChyan?: () => Promise<HotUpdateState>;
  openMirrorChyanWebsite?: () => Promise<HotUpdateState>;
  onState(callback: (state: HotUpdateState) => void): () => void;
}

export interface CDriveResidueItem {
  id: string;
  label: string;
  description: string;
  path: string;
  category: 'cache' | 'profile' | 'reports' | 'pointer';
  bytes: number;
  isActive: boolean;
  canCleanNow: boolean;
}

export interface StorageOverview {
  productKey: 'stronghold' | 'telemetry';
  dataRoot: string | null;
  effectiveRoot: string;
  profileDir: string;
  runtimeCacheDir: string | null;
  reportDir: string;
  portableDir: string;
  source: 'env' | 'portable-ini' | 'pointer-ini' | 'auto-exedir' | 'legacy-appdata';
  isOnSystemDrive: boolean;
  recommendedTarget?: {
    drive: string;
    path: string;
    freeBytes: number;
  } | null;
  freeBytesOnDataDrive: number | null;
  freeBytesOnCDrive: number | null;
  sizes: {
    runtimeCacheBytes: number;
    profileBytes: number;
    hotUpdateBytes: number;
    browserCacheBytes: number;
    reportsBytes: number;
    totalBytes: number;
  };
  cDriveResidues: CDriveResidueItem[];
  cDriveTotalBytes: number;
  cDriveCleanableBytes: number;
}

export interface StorageChooseRootResult {
  canceled: boolean;
  targetDir?: string;
  ok?: boolean;
  normalizedPath?: string;
  freeBytes?: number | null;
  error?: string;
  warning?: string;
}

export interface StorageBridge {
  getOverview(): Promise<StorageOverview | null>;
  chooseRoot(): Promise<StorageChooseRootResult>;
  migrateRoot(options: { targetDir: string; includeReports?: boolean }): Promise<{ ok: boolean; newDataRoot?: string; restarting?: boolean; error?: string }>;
  openDir(targetPath?: string): Promise<boolean>;
  clearCache(): Promise<{ ok: boolean; freedBytes: number; overview?: StorageOverview }>;
  cleanCDriveResidues(options?: { ids?: string[]; uninstallAll?: boolean; includeReports?: boolean }): Promise<{
    ok: boolean;
    freedBytes?: number;
    cleanedCount?: number;
    scheduledCount?: number;
    failed?: string[];
    exiting?: boolean;
    error?: string;
    overview?: StorageOverview;
  }>;
}

export type WindowCloseBehavior = 'ask' | 'minimize' | 'quit';

export interface WindowCloseBridge {
  getPref(): Promise<{ closeBehavior: WindowCloseBehavior }>;
  setPref(behavior: WindowCloseBehavior): Promise<{ closeBehavior: WindowCloseBehavior }>;
  respond(payload: { action: 'minimize' | 'quit' | 'cancel'; remember?: boolean }): Promise<boolean>;
  onRequest(callback: () => void): () => void;
}

export interface PlazaNetRequestPayload {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  requestId?: string;
  allowRetryOnTimeout?: boolean;
}

export interface PlazaNetResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  bodyText?: string;
  errorCode?: string;
  errorMessage?: string;
  beforeSend?: boolean;
}

export interface PlazaNetBridge {
  request(payload: PlazaNetRequestPayload): Promise<PlazaNetResponse>;
  abort?(requestId: string): Promise<boolean>;
}

export interface WindowControlsBridge {
  mergedTitleBar?: boolean;
  getState(): Promise<{ mergedTitleBar: boolean; maximized: boolean }>;
  minimize(): Promise<boolean>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<boolean>;
  setTheme?(payload: { backgroundColor?: string }): Promise<boolean>;
  onMaximizedChange(callback: (maximized: boolean) => void): () => void;
}

export type RenderMode = 'default' | 'srgb' | 'compat';

declare global {
  interface Window {
    electronAPI?: {
      setAlwaysOnTop(flag: boolean): Promise<boolean>;
      relaunchApp?(): Promise<unknown>;
      relaunchNormalGpu?(): Promise<boolean>;
      renderCompatibility?: {
        supported: boolean;
        mode: RenderMode;
        restart(mode: RenderMode): Promise<string>;
        onFlushReports?(save: () => Promise<boolean>): () => void;
      };
      plazaNet?: PlazaNetBridge;
      hotUpdate?: HotUpdateBridge;
      windowLayout?: WindowLayoutBridge;
      windowClose?: WindowCloseBridge;
      windowControls?: WindowControlsBridge;
      battleReports?: BattleReportsBridge;
      reportStore?: ReportStoreBridge;
      storage?: StorageBridge;
      covenantOcr?: CovenantOcrBridge;
      hud?: HudOverlayBridge;
      gameOverlay?: DesktopGameOverlayBridge;
      lanSync?: LanSyncBridge;
    };
  }
}

export type ManualNames = Partial<Record<ReportSeat, string>>;
export type { ReportSeat };
export interface ReportRecord {
  key: string;
  storageId?: string;
  report: BattleReport;
  label: string;
  seenAt: number;
  manualNames?: ManualNames;
  manualSelfSeat?: ReportSeat;
}
export interface ReportRecords { live?: ReportRecord; history: ReportRecord[] }
export const MAX_REPORT_HISTORY = 60;
export const MAX_MANUAL_NAME_LENGTH = 80;

const archivedHistoryReports = new WeakSet<BattleReport>();

export function markArchivedBattleReport(report: BattleReport | null | undefined): void {
  if (report) archivedHistoryReports.add(report);
}

export function isArchivedBattleReport(report: BattleReport | null | undefined): boolean {
  return Boolean(report && archivedHistoryReports.has(report));
}

export function recordStorageId(entry: ReportRecord): string {
  if (entry.storageId) return entry.storageId;
  if (entry.key.startsWith('saved:')) return entry.key.slice('saved:'.length);
  const matchPart = entry.report.match === null ? 'local' : String(entry.report.match).replace(/[^A-Za-z0-9._-]+/g, '-');
  return `report-${Math.trunc(entry.seenAt)}-${matchPart || 'local'}`;
}

const REPORT_COUNTER = 'prts.localReportHighWater.v1';

function labelNumber(entry: ReportRecord): number {
  const n = Number(/^本地对局 (\d+)$/.exec(entry.label)?.[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function highWater(): number {
  try {
    const value = Number(localStorage.getItem(REPORT_COUNTER));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch { return 0; }
}

// Commit only after React accepted the snapshot; never increment from inside an updater.
export function rememberReportNumbers(records: ReportRecords): void {
  const max = Math.max(records.live ? labelNumber(records.live) : 0, ...records.history.map(labelNumber));
  try { if (max > highWater()) localStorage.setItem(REPORT_COUNTER, String(max)); } catch { /* disk labels remain authoritative */ }
}

function resumeCandidate(entry: ReportRecord, report: BattleReport, now: number): boolean {
  return !!report.continuity && report.continuity === entry.report.continuity
    && now >= entry.seenAt && now - entry.seenAt < 4 * 60 * 60 * 1000;
}

function resumeRecord(previous: ReportRecord, incoming: ReportRecord): ReportRecord {
  const report = mergeSameMatch(previous.report, incoming.report);
  archivedHistoryReports.delete(report);
  // 历史迟到时，用户可能已在当前对局补录昵称、选席或取消选席。
  const seat = Object.hasOwn(incoming, 'manualSelfSeat') ? incoming : previous;
  return { ...incoming, report, storageId: recordStorageId(previous), seenAt: previous.seenAt,
    manualNames: incoming.manualNames ?? previous.manualNames,
    ...(Object.hasOwn(seat, 'manualSelfSeat') ? { manualSelfSeat: report.self === null ? seat.manualSelfSeat : undefined } : {}),
    label: previous.label };
}

export function prepareHistoryRecord(item: ReportRecord, saved?: WeakSet<ReportRecord>): ReportRecord {
  const repaired = repairReportDiyOperators(item.report, { seenAt: item.seenAt });
  const report = withFallbackDeckPool(repaired);
  const next = report === item.report && item.storageId ? item : { ...item, report, storageId: recordStorageId(item) };
  // 推导牌库只用于展示。干员修复或之后的重编号产生新对象，需正常回写。
  if (repaired === item.report) saved?.add(next);
  return next;
}

export function mergeLoadedHistory(current: ReportRecords, loaded: ReportRecord[]): ReportRecords {
  return mergePreparedHistory(current, loaded.map(item => prepareHistoryRecord(item)));
}

export function mergePreparedHistory(current: ReportRecords, loaded: ReportRecord[]): ReportRecords {
  if (!loaded.length) return current;
  const seenIds = new Set<string>();
  if (current.live) seenIds.add(recordStorageId(current.live));
  const merged: ReportRecord[] = [];
  for (const item of [...current.history.map(entry => prepareHistoryRecord(entry)), ...loaded]) {
    const id = recordStorageId(item);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    archivedHistoryReports.add(item.report);
    merged.push(item);
  }
  merged.sort((a, b) => b.seenAt - a.seenAt);
  // Repair legacy reset/duplicate labels in chronological order, without changing file ids.
  let number = 0;
  for (let i = merged.length - 1; i >= 0; i--) {
    const n = labelNumber(merged[i]);
    if (!n) continue;
    number = Math.max(number + 1, n);
    if (number !== n) merged[i] = { ...merged[i], label: `本地对局 ${number}` };
  }
  let live = current.live;
  if (live) {
    const active = live;
    const index = merged.findIndex(item => resumeCandidate(item, active.report, active.seenAt));
    if (index >= 0) live = resumeRecord(merged.splice(index, 1)[0], active);
    else if (labelNumber(active) && labelNumber(active) <= number) live = { ...active, label: `本地对局 ${number + 1}` };
  }
  return { live, history: merged.slice(0, MAX_REPORT_HISTORY) };
}

export function removeHistoryRecord(records: ReportRecords, key: string): ReportRecords {
  const targetId = key.startsWith('saved:') ? key.slice('saved:'.length) : key;
  const history = records.history.filter(item => item.key !== key && recordStorageId(item) !== targetId);
  return history.length === records.history.length ? records : { live: records.live, history };
}

export const canEditPlayerNames = (entry: ReportRecord) => entry.report.match !== null;
export const canConfirmSelfSeat = (entry: ReportRecord) => canEditPlayerNames(entry) && entry.report.self === null;

export function setReportPlayerNames(records: ReportRecords, key: string, values: ManualNames): ReportRecords {
  const update = (entry: ReportRecord): ReportRecord => {
    if (entry.key !== key || !canEditPlayerNames(entry)) return entry;
    const names: ManualNames = {};
    for (const seat of REPORT_SEATS) {
      const value = entry.report.names[seat] ? entry.manualNames?.[seat] : values[seat];
      const name = value?.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, MAX_MANUAL_NAME_LENGTH);
      if (name) names[seat] = name;
    }
    return { ...entry, manualNames: names };
  };
  return { live: records.live && update(records.live), history: records.history.map(update) };
}

export function setReportSelfSeat(records: ReportRecords, key: string, value: ReportSeat | null): ReportRecords {
  const update = (entry: ReportRecord): ReportRecord => {
    if (entry.key !== key || !canConfirmSelfSeat(entry)) return entry;
    return { ...entry, manualSelfSeat: value ?? undefined };
  };
  return { live: records.live && update(records.live), history: records.history.map(update) };
}

export function reportWithPlayerNames(entry: ReportRecord): BattleReport {
  const manualSelf = entry.report.self === null && entry.manualSelfSeat !== undefined;
  if (!entry.manualNames && !manualSelf) return entry.report;
  const names = { ...entry.report.names };
  for (const seat of REPORT_SEATS) if (!names[seat]) {
    names[seat] = entry.manualNames?.[seat] ?? '';
  }
  const derived: BattleReport = { ...entry.report, names, self: entry.report.self ?? entry.manualSelfSeat ?? null, selfManual: manualSelf };
  if (archivedHistoryReports.has(entry.report)) {
    archivedHistoryReports.add(derived);
  }
  return derived;
}

const hasAssistResult = (row: BattleRound) => (row.assistsStatus !== '' && row.assistsStatus !== 'unknown')
  || row.assistPairs.length > 0 || row.unattributedAssists > 0 || Object.keys(row.assists).length > 0;

function mergeSameMatch(previous: BattleReport, incoming: BattleReport): BattleReport {
  // These are cumulative snapshots. Keep records when omitted, not in addition to a
  // newer settlement (including an explicit zero). Seat attribution can still change.
  const rounds = new Map(incoming.rounds.map(row => [row.number, row]));
  const names = { ...incoming.names };
  let changed = false;
  let self = incoming.self;
  let selfBySettlement = incoming.selfBySettlement;
  // Once the local player's seat is confirmed (not settlement-inferred), prevent spectator or corrupt frames from drifting it.
  if (previous.self !== null && !previous.selfBySettlement && incoming.self !== previous.self) {
    self = previous.self;
    selfBySettlement = false;
    changed = true;
  }
  for (const seat of REPORT_SEATS) if (!names[seat] && previous.names[seat]) {
    names[seat] = previous.names[seat];
    changed = true;
  }
  const defeatedSet = new Set([...previous.defeatedBossRounds, ...incoming.defeatedBossRounds]);
  const defeatedBossRounds = defeatedSet.size > incoming.defeatedBossRounds.length
    ? [...defeatedSet].sort((a, b) => a - b)
    : incoming.defeatedBossRounds;
  if (defeatedBossRounds !== incoming.defeatedBossRounds) changed = true;
  for (const old of previous.rounds) {
    let row = rounds.get(old.number);
    const oldKinds = self === previous.self ? old.selfLeakEnemies : old.selfLeakEnemies && [];
    if (!row) {
      row = oldKinds === old.selfLeakEnemies ? old : { ...old, selfLeakEnemies: oldKinds };
    } else {
      const missingAssist = !hasAssistResult(row);
      const missingLeaks = !Object.keys(row.leaks).length && !Object.keys(row.leakMinimums).length
        && !['reported', 'observed'].includes(row.leaksStatus);
      if (missingLeaks && (Object.keys(old.leaks).length || Object.keys(old.leakMinimums).length))
        row = { ...row, leaks: old.leaks, leaksStatus: old.leaksStatus, leakMinimums: old.leakMinimums };
      if (missingAssist && !Object.keys(row.uncoveredLeaks).length && !['reported', 'observed'].includes(row.uncoveredStatus)
          && (Object.keys(old.uncoveredLeaks).length || ['reported', 'observed'].includes(old.uncoveredStatus)))
        row = { ...row, uncoveredLeaks: old.uncoveredLeaks, uncoveredStatus: old.uncoveredStatus, uncoveredEnemies: old.uncoveredEnemies };
      if (missingAssist && !Object.keys(row.hpCosts).length && Object.keys(old.hpCosts).length)
        row = { ...row, hpCosts: old.hpCosts, skippedCosts: old.skippedCosts };
      if (missingAssist && missingLeaks && old.allPlayersLeaked) row = { ...row, allPlayersLeaked: true };
      if (row.selfLeaks === null && old.selfLeaks !== null) {
        row = { ...row, selfLeaks: old.selfLeaks, selfLeakEnemies: oldKinds,
          unassignedSelfLeaks: self === null ? old.selfLeaks : null };
      }
      if (row.allPlayersLeaked && row.selfLeaks === 0 && self !== null
        && (incoming.eliminated[self] ?? previous.eliminated[self] ?? Infinity) >= row.number) {
        row = { ...row, allPlayersLeaked: false };
      }
      if (missingAssist && hasAssistResult(old)) {
        row = { ...row, assists: old.assists, assistsStatus: old.assistsStatus,
          assistsPartial: old.assistsPartial, assistPairs: old.assistPairs, assistEnemies: old.assistEnemies,
          unattributedAssists: old.unattributedAssists };
      }
      const isBossRow = row.number >= 14 || row.phase === 'boss' || old.phase === 'boss'
        || row.bossEnded || old.bossEnded
        || incoming.bossRounds.includes(row.number) || previous.bossRounds.includes(row.number);
      if (isBossRow) row = mergeBossRound(old, row, defeatedSet.has(row.number));
    }
    if (rounds.get(old.number) !== row) {
      rounds.set(old.number, row);
      changed = true;
    }
  }
  const hp = { ...previous.hp, ...incoming.hp };
  const eliminated = { ...previous.eliminated };
  for (const seat of REPORT_SEATS) {
    if (incoming.eliminated[seat] !== undefined) {
      eliminated[seat] = eliminated[seat] !== undefined
        ? Math.min(eliminated[seat], incoming.eliminated[seat])
        : incoming.eliminated[seat];
    } else if (incoming.hp[seat] !== undefined && incoming.hp[seat] > 0) {
      delete eliminated[seat];
    }
  }
  if (Object.keys(eliminated).length !== Object.keys(incoming.eliminated).length
    || REPORT_SEATS.some(s => eliminated[s] !== incoming.eliminated[s] || hp[s] !== incoming.hp[s])) {
    changed = true;
  }
  const bossRoundSet = new Set([...previous.bossRounds, ...incoming.bossRounds]);
  const bossRounds = bossRoundSet.size > incoming.bossRounds.length
    ? [...bossRoundSet].sort((a, b) => a - b)
    : incoming.bossRounds;
  if (bossRounds !== incoming.bossRounds) changed = true;
  let bannedCovenants = incoming.bannedCovenants;
  if (!bannedCovenants.length && previous.bannedCovenants.length) {
    bannedCovenants = previous.bannedCovenants;
    changed = true;
  }
  const mergeUniqueStrings = (prev: string[], next: string[]): string[] => {
    if (!prev.length) return next;
    if (!next.length) return prev;
    const nextSet = new Set(next);
    if (prev.every(item => nextSet.has(item))) return next;
    const prevSet = new Set(prev);
    return [...prev, ...next.filter(item => !prevSet.has(item))];
  };
  const bannedOperators = mergeUniqueStrings(previous.bannedOperators ?? [], incoming.bannedOperators ?? []);
  if (bannedOperators !== incoming.bannedOperators) changed = true;
  const bannedCharIds = mergeUniqueStrings(previous.bannedCharIds ?? [], incoming.bannedCharIds ?? []);
  if (bannedCharIds !== incoming.bannedCharIds) changed = true;
  const streaks = (previous.streaks || incoming.streaks)
    ? { ...(previous.streaks ?? {}), ...(incoming.streaks ?? {}) }
    : undefined;
  if (streaks && REPORT_SEATS.some(s => streaks[s] !== incoming.streaks?.[s])) {
    changed = true;
  }
  const shopLevels = (previous.shopLevels || incoming.shopLevels)
    ? { ...(previous.shopLevels ?? {}), ...(incoming.shopLevels ?? {}) }
    : undefined;
  if (shopLevels && REPORT_SEATS.some(s => shopLevels[s] !== incoming.shopLevels?.[s])) {
    changed = true;
  }
  let lineups = incoming.lineups;
  if (!Object.keys(lineups).length && Object.keys(previous.lineups).length) {
    lineups = previous.lineups;
    changed = true;
  } else if (Object.keys(previous.lineups).length) {
    let mergedLineupsChanged = false;
    const nextLineups = { ...lineups };
    for (const s of REPORT_SEATS) {
      const prevLu = previous.lineups[s];
      const nextLu = nextLineups[s];
      if (!prevLu) continue;
      if (!nextLu) {
        nextLineups[s] = prevLu;
        mergedLineupsChanged = true;
      } else if ((!nextLu.squad || nextLu.squad.length === 0) && prevLu.squad && prevLu.squad.length > 0) {
        // 保留开局 down 300 同步的四席编队表，防止中途重连/新快照覆盖掉自选外援映射
        nextLineups[s] = { ...nextLu, squad: prevLu.squad };
        mergedLineupsChanged = true;
      }
    }
    if (mergedLineupsChanged) {
      lineups = nextLineups;
      changed = true;
    }
  }
  const mode = incoming.mode || previous.mode;
  const stageId = incoming.stageId || previous.stageId;
  const difficulty = incoming.difficulty || previous.difficulty;
  const boss = incoming.boss || previous.boss;
  const hiddenBoss = incoming.hiddenBoss || previous.hiddenBoss;
  if (
    mode !== incoming.mode
    || stageId !== incoming.stageId
    || difficulty !== incoming.difficulty
    || boss !== incoming.boss
    || hiddenBoss !== incoming.hiddenBoss
  ) {
    changed = true;
  }
  if (shopLevels) {
    let filledShopLevel = false;
    const nextLineups = { ...lineups };
    for (const s of REPORT_SEATS) {
      const lu = nextLineups[s];
      const sl = shopLevels[s];
      if (lu && sl !== undefined && sl > (lu.shopLevel ?? 0)) {
        nextLineups[s] = { ...lu, shopLevel: sl };
        filledShopLevel = true;
      }
    }
    if (filledShopLevel) {
      lineups = nextLineups;
      changed = true;
    }
  }
  let deckPool = incoming.deckPool;
  if (!deckPool && previous.deckPool) {
    deckPool = previous.deckPool;
    changed = true;
  }
  let telemetry = incoming.telemetry;
  if (!telemetry && previous.telemetry) {
    telemetry = previous.telemetry;
    changed = true;
  }
  let playerGameStates = incoming.playerGameStates;
  if ((!playerGameStates || Object.keys(playerGameStates).length === 0) && previous.playerGameStates && Object.keys(previous.playerGameStates).length > 0) {
    playerGameStates = previous.playerGameStates;
    changed = true;
  }
  let playerConnStates = incoming.playerConnStates;
  if ((!playerConnStates || Object.keys(playerConnStates).length === 0) && previous.playerConnStates && Object.keys(previous.playerConnStates).length > 0) {
    playerConnStates = previous.playerConnStates;
    changed = true;
  }
  let prepForceEndTs = incoming.prepForceEndTs;
  if (prepForceEndTs === undefined && previous.prepForceEndTs !== undefined) {
    prepForceEndTs = previous.prepForceEndTs;
    changed = true;
  }
  let prepPace = incoming.prepPace;
  if ((!prepPace || (prepPace.validRounds <= 0 && Object.keys(prepPace.seats).length === 0)) && previous.prepPace) {
    prepPace = previous.prepPace;
    changed = true;
  }
  let prepReminders = incoming.prepReminders;
  if (prepReminders === undefined && previous.prepReminders !== undefined) {
    prepReminders = previous.prepReminders;
    changed = true;
  }
  let bannedBonds = incoming.bannedBonds;
  if ((!bannedBonds || bannedBonds.length === 0) && previous.bannedBonds?.length) {
    bannedBonds = previous.bannedBonds;
    changed = true;
  }
  let prepTrace = incoming.prepTrace;
  if ((previous.prepTrace?.length ?? 0) > (prepTrace?.length ?? 0)) {
    prepTrace = previous.prepTrace;
    changed = true;
  }
  const prepTraceTruncated = Boolean(incoming.prepTraceTruncated || previous.prepTraceTruncated);
  if (prepTraceTruncated !== Boolean(incoming.prepTraceTruncated)) {
    changed = true;
  }
  const autopilot = Boolean(incoming.autopilot || previous.autopilot);
  if (autopilot !== Boolean(incoming.autopilot)) {
    changed = true;
  }
  let bondStackCurves = incoming.bondStackCurves ?? [];
  if (bondStackCurves.length === 0 && (previous.bondStackCurves?.length ?? 0) > 0) {
    bondStackCurves = previous.bondStackCurves;
    changed = true;
  }
  let seatBondStacks = incoming.seatBondStacks;
  if (previous.seatBondStacks) {
    const mergedStacks: Partial<Record<ReportSeat, BondStackCurve[]>> = { ...(incoming.seatBondStacks ?? {}) };
    let seatStacksChanged = false;
    for (const s of REPORT_SEATS) {
      if ((!mergedStacks[s] || mergedStacks[s]!.length === 0) && previous.seatBondStacks[s]?.length) {
        mergedStacks[s] = previous.seatBondStacks[s];
        seatStacksChanged = true;
      }
    }
    if (seatStacksChanged) {
      seatBondStacks = mergedStacks;
      changed = true;
    }
  }
  const catalogVersion = incoming.catalogVersion ?? previous.catalogVersion;
  if (!changed) return incoming;
  return repairReportDiyOperators({
    ...incoming,
    ...(catalogVersion ? { catalogVersion } : {}),
    mode,
    stageId,
    difficulty,
    boss,
    hiddenBoss,
    self,
    selfBySettlement,
    names,
    hp,
    eliminated,
    ...(streaks ? { streaks } : {}),
    ...(shopLevels ? { shopLevels } : {}),
    ...(playerGameStates ? { playerGameStates } : {}),
    ...(playerConnStates ? { playerConnStates } : {}),
    ...(prepForceEndTs !== undefined ? { prepForceEndTs } : {}),
    ...(prepPace ? { prepPace } : {}),
    ...(prepReminders !== undefined ? { prepReminders } : {}),
    ...(prepTrace?.length ? { prepTrace } : {}),
    ...(prepTraceTruncated ? { prepTraceTruncated: true } : {}),
    ...(autopilot ? { autopilot: true } : {}),
    bondStackCurves,
    ...(seatBondStacks ? { seatBondStacks } : {}),
    bossRounds,
    ...(bannedBonds?.length ? { bannedBonds } : {}),
    bannedCovenants,
    bannedOperators,
    bannedCharIds,
    defeatedBossRounds,
    lineups,
    deckPool,
    telemetry,
    rounds: [...rounds.values()].sort((a, b) => a.number - b.number),
  });
}

export function updateLiveReport(records: ReportRecords, report: BattleReport | null, run: number, now: number): ReportRecords {
  const { live, history } = records;
  if (!report) {
    if (!live) return records;
    archivedHistoryReports.add(live.report);
    return { history: [live, ...history.filter(entry => entry.key !== live.key)].slice(0, MAX_REPORT_HISTORY) };
  }
  const base = `${run}:${report.match ?? 'unknown'}`;
  const key = report.continuity ? `${base}:${report.continuity}` : base;
  const compatible = (entry: ReportRecord) => (!entry.report.continuity || !report.continuity
    || entry.report.continuity === report.continuity);
  const matches = (entry: ReportRecord) => ((entry.key === key || entry.key === base || entry.key.startsWith(`${base}:`)) && compatible(entry)) || resumeCandidate(entry, report, now);
  const sameLive = live && matches(live) ? live : undefined;
  const previous = sameLive ?? history.find(matches);
  const incoming: ReportRecord = { key, report, seenAt: now, label: '本地实况' };
  let next = incoming;
  if (previous && report.match !== null) {
    if (!report.continuity && previous.report.continuity) incoming.report = { ...report, continuity: previous.report.continuity };
    next = resumeRecord(previous, incoming);
  } else if (report.match !== null) {
    const n = Math.max(highWater(), live ? labelNumber(live) : 0, ...history.map(labelNumber)) + 1;
    next.label = `本地对局 ${n}`;
  }
  if (sameLive) {
    next.key = sameLive.key;
    return { live: report.match === null ? { ...sameLive, report } : next, history };
  }
  if (live) archivedHistoryReports.add(live.report);
  const rest = history.filter(entry => entry !== previous && entry.key !== live?.key);
  return { live: next, history: (live ? [live, ...rest] : rest).slice(0, MAX_REPORT_HISTORY) };
}
