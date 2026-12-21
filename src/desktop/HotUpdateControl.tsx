// 青逝痕 Tenkinoko 制作
import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Megaphone,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { HOT_UPDATE_POLL_MS, silentCheckDue } from '../shared/hotUpdateChecks';
import {
  formatHotPatchLabel,
  formatHotUpdateError,
  formatMirrorChyanBytes,
  formatMirrorChyanExpiry,
  formatTriggerVersionLabel,
  formatUiVersionLabel,
  isMirrorChyanCdkError,
  parseHotUpdateChangelog,
  shouldShowMirrorChyanFallbackHint,
} from '../utils/hotUpdateDisplay';
import {
  markHotUpdatePrompted,
  readHotUpdatePromptRecord,
  shouldAutoPromptHotUpdate,
} from '../utils/hotUpdatePrompt';
import { DesktopDialog } from './DesktopDialog';
import { StorageManagerPanel } from './StorageManagerPanel';
import { WindowCloseDialog } from './WindowCloseDialog';
import './mirrorChyan.css';
import type { HotUpdatePatchInfo, HotUpdateState, WindowCloseBehavior } from './battleReports';

export interface HotUpdateSummary {
  label: string;
  hasUpdate: boolean;
  isReady: boolean;
}

export interface HotUpdateControlProps {
  variant?: 'desktop' | 'lite' | 'compact';
  headless?: boolean;
  suppressCloseDialog?: boolean;
  externalOpenSignal?: number;
  onSummaryChange?: (summary: HotUpdateSummary) => void;
}

const dateTimeFmt = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCheckedAt(iso: string | null): string {
  if (!iso) return '尚未检查';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '尚未检查';
  return dateTimeFmt.format(parsed);
}

function activeKindLabel(kind: HotUpdateState['activeKind']): string {
  if (kind === 'stable') return '热更已生效';
  if (kind === 'pending') return '待确认';
  return '内置';
}

function statusLabel(status: HotUpdateState['status']): string {
  switch (status) {
    case 'checking':
      return '检查更新中';
    case 'up-to-date':
      return '已是最新版本';
    case 'available':
      return '发现可用更新';
    case 'downloading':
      return '正在下载补丁';
    case 'ready-to-restart':
      return '待重启生效';
    case 'error':
      return '检查/下载异常';
    default:
      return '就绪';
  }
}

export function HotUpdateControl({
  variant = 'desktop',
  headless = false,
  suppressCloseDialog = false,
  externalOpenSignal = 0,
  onSummaryChange,
}: HotUpdateControlProps) {
  const api = typeof window !== 'undefined' ? window.electronAPI?.hotUpdate : undefined;
  const closeApi = typeof window !== 'undefined' ? window.electronAPI?.windowClose : undefined;
  const [state, setState] = useState<HotUpdateState | null>(null);
  const [open, setOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [closePref, setClosePref] = useState<WindowCloseBehavior | null>(null);
  const [busyAction, setBusyAction] = useState<
    'check' | 'download' | 'restart' | 'rollback' | 'native' | 'mc-cdk' | 'mc-download' | 'mc-install' | 'mc-reveal' | 'mc-web' | null
  >(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [cdkInput, setCdkInput] = useState('');
  const [mcExpanded, setMcExpanded] = useState(false);
  const lastPatchRef = useRef<HotUpdatePatchInfo | null>(null);
  const autoPromptedKeysRef = useRef<Set<string>>(new Set());
  const latestStateRef = useRef<HotUpdateState | null>(null);
  const lastAutoCheckAtRef = useRef<number>(0);
  const lastSignalRef = useRef(externalOpenSignal);

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    const isValidHotUpdateState = (val: unknown): val is HotUpdateState => (
      Boolean(val && typeof val === 'object' && typeof (val as HotUpdateState).status === 'string' && 'uiVersion' in (val as HotUpdateState))
    );
    const applyState = (next: HotUpdateState | null | undefined) => {
      if (!mounted || !isValidHotUpdateState(next)) return;
      latestStateRef.current = next;
      if (next.availableUi) {
        lastPatchRef.current = next.availableUi;
      }
      setState(next);
      const stored = readHotUpdatePromptRecord();
      const decision = shouldAutoPromptHotUpdate(next, stored);
      if (decision.shouldOpen && decision.versionKey) {
        const sessionKey = `${decision.today}:${decision.versionKey}`;
        if (!autoPromptedKeysRef.current.has(sessionKey)) {
          autoPromptedKeysRef.current.add(sessionKey);
          markHotUpdatePrompted(decision.versionKey);
          setOpen(true);
        }
      }
    };
    const triggerSilentCheck = () => {
      if (!mounted) return;
      const now = Date.now();
      const cur = latestStateRef.current;
      if (!silentCheckDue(now, lastAutoCheckAtRef.current, cur?.lastCheckedAt)) return;
      const mcCur = cur?.mirrorchyan?.configured ? cur.mirrorchyan : null;
      if (
        cur && (
          cur.status === 'checking'
          || cur.status === 'downloading'
          || cur.status === 'ready-to-restart'
          || cur.stagedUiVersion
          || mcCur?.status === 'checking'
          || mcCur?.status === 'downloading'
          || (mcCur?.status === 'ready' && mcCur.stagedFileName)
        )
      ) {
        return;
      }
      lastAutoCheckAtRef.current = now;
      if (typeof api.check === 'function') {
        void Promise.resolve(api.check({ manual: false })).then(applyState).catch(() => {});
      }
    };

    const unsubscribe = typeof api.onState === 'function' ? api.onState(applyState) : undefined;
    let initialTimer: number | undefined;
    const bootPromise = typeof api.confirmHealthy === 'function'
      ? Promise.resolve(api.confirmHealthy())
      : typeof api.getState === 'function'
        ? Promise.resolve(api.getState())
        : Promise.resolve(null);
    void bootPromise
      .then((res) => {
        applyState(res);
        // 主进程在加载后第 4 秒检查，等其状态广播后才决定是否补检。
        if (mounted) initialTimer = window.setTimeout(triggerSilentCheck, 6000);
      })
      .catch(() => {
        if (typeof api.getState === 'function') {
          void Promise.resolve(api.getState()).then(applyState).catch(() => {});
        }
      });

    const pollTimer = window.setInterval(triggerSilentCheck, HOT_UPDATE_POLL_MS);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        triggerSilentCheck();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      mounted = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(pollTimer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      unsubscribe?.();
    };
  }, [api]);

  useEffect(() => {
    if (!closeApi || typeof closeApi.getPref !== 'function' || !open) return;
    let cancelled = false;
    void Promise.resolve(closeApi.getPref()).then((res) => {
      if (!cancelled && res?.closeBehavior) setClosePref(res.closeBehavior);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [closeApi, open]);

  useEffect(() => {
    if (externalOpenSignal <= lastSignalRef.current) return;
    if (!api || !state) return;
    lastSignalRef.current = externalOpenSignal;
    setLocalError(null);
    setOpen(true);
    const mcActive = state.mirrorchyan?.configured ? state.mirrorchyan : null;
    const mcReadyFlag = Boolean(mcActive && mcActive.status === 'ready' && mcActive.stagedFileName);
    const mcDownloadingFlag = Boolean(mcActive && mcActive.status === 'downloading');
    const mcCheckingFlag = Boolean(mcActive && mcActive.status === 'checking');
    const hasUpdate = Boolean(
      state.status === 'ready-to-restart'
      || state.stagedUiVersion
      || state.status === 'downloading'
      || state.availableUi
      || state.nativeUpdate
      || mcReadyFlag
      || mcDownloadingFlag,
    );
    if (!hasUpdate && state.status !== 'checking' && state.status !== 'downloading' && !mcCheckingFlag && !mcDownloadingFlag && state.status !== 'error') {
      void api.check({ manual: true }).then(res => {
        if (res && typeof res === 'object' && typeof res.status === 'string' && 'uiVersion' in res) {
          setState(res);
        } else {
          setLocalError('更新服务返回异常，请稍后重试');
        }
      }).catch((err) => {
        setLocalError(err instanceof Error && err.message ? err.message : '检查更新失败，请稍后重试');
      });
    }
  }, [api, externalOpenSignal, state]);

  useEffect(() => {
    if (!state || !onSummaryChange) return;
    const ready = Boolean(state.status === 'ready-to-restart' || state.stagedUiVersion);
    const downloading = state.status === 'downloading';
    const mcActive = state.mirrorchyan?.configured ? state.mirrorchyan : null;
    const mcReadyFlag = Boolean(mcActive && mcActive.status === 'ready' && mcActive.stagedFileName);
    const mcDownloadingFlag = Boolean(mcActive && mcActive.status === 'downloading');
    const hasUpdate = Boolean(ready || downloading || mcReadyFlag || mcDownloadingFlag || state.availableUi || state.nativeUpdate);
    let label = formatTriggerVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind);
    if (ready) label = '重启更新';
    else if (downloading) label = `更新中 ${state.downloadProgress}%`;
    else if (mcReadyFlag) label = '安装新版';
    else if (mcDownloadingFlag && mcActive) label = `新版下载 ${mcActive.downloadProgress}%`;
    else if (state.availableUi) label = `可更新 ${formatHotPatchLabel(state.availableUi.version)}`;
    else if (state.nativeUpdate) label = `新版 v${state.nativeUpdate.version}`;
    onSummaryChange({ label, hasUpdate, isReady: ready || mcReadyFlag });
  }, [onSummaryChange, state]);

  if (!api || !state) return suppressCloseDialog ? null : <WindowCloseDialog />;

  const mc = state.mirrorchyan?.configured ? state.mirrorchyan : null;
  const isReady = Boolean(state.status === 'ready-to-restart' || state.stagedUiVersion);
  const isDownloading = state.status === 'downloading';
  const isChecking = state.status === 'checking';
  const mcReady = Boolean(mc && mc.status === 'ready' && mc.stagedFileName);
  const mcDownloading = Boolean(mc && mc.status === 'downloading');
  const mcChecking = Boolean(mc && mc.status === 'checking');
  const hasActionableUpdate = Boolean(isReady || isDownloading || mcReady || mcDownloading || state.availableUi || state.nativeUpdate);

  if (variant === 'compact' && !hasActionableUpdate && !open) {
    return suppressCloseDialog ? null : <WindowCloseDialog />;
  }

  const runAction = async (
    action: 'check' | 'download' | 'restart' | 'rollback' | 'native' | 'mc-cdk' | 'mc-download' | 'mc-install' | 'mc-reveal' | 'mc-web',
    fn: () => Promise<HotUpdateState | boolean | void>,
  ) => {
    if (busyAction !== null) return;
    setBusyAction(action);
    setLocalError(null);
    try {
      const result = await fn();
      if (result && typeof result === 'object' && typeof result.status === 'string' && 'uiVersion' in result) {
        if (result.availableUi) {
          lastPatchRef.current = result.availableUi;
        }
        setState(result);
      } else if (action === 'check' || action === 'download' || action === 'rollback' || action === 'mc-cdk' || action === 'mc-download') {
        setLocalError('更新服务返回异常，请稍后重试');
      }
    } catch (err) {
      setLocalError(err instanceof Error && err.message ? err.message : '更新操作失败，请稍后重试');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerClick = () => {
    setLocalError(null);
    setOpen(true);
    if (!hasActionableUpdate && !isChecking && !isDownloading && !mcChecking && !mcDownloading && state.status !== 'error') {
      void runAction('check', () => api.check({ manual: true }));
    }
  };

  const iconSize = variant === 'compact' ? 11 : 12;
  const patchLabel = formatHotPatchLabel(state.stagedUiVersion ?? state.availableUi?.version);
  let triggerText = formatTriggerVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind);
  let triggerTitle = '检查热更新与版本信息';
  let TriggerIcon: typeof RefreshCw | null = isChecking ? RefreshCw : null;

  if (isReady) {
    triggerText = '重启更新';
    triggerTitle = `前端热更新 ${patchLabel} 已就绪，点击查看或重启应用`;
    TriggerIcon = RefreshCw;
  } else if (isDownloading) {
    triggerText = variant === 'compact' ? `${state.downloadProgress}%` : `更新中 ${state.downloadProgress}%`;
    triggerTitle = `正在下载前端热更新 ${patchLabel} (${state.downloadProgress}%)`;
    TriggerIcon = Download;
  } else if (mcReady && mc) {
    triggerText = '安装新版';
    triggerTitle = `新版安装包 ${mc.stagedFileName} 已校验就绪，点击启动安装`;
    TriggerIcon = ArrowUpCircle;
  } else if (mcDownloading && mc) {
    triggerText = variant === 'compact' ? `${mc.downloadProgress}%` : `新版下载 ${mc.downloadProgress}%`;
    triggerTitle = `正在通过 Mirror酱 下载新版安装包 (${mc.downloadProgress}%)`;
    TriggerIcon = Download;
  } else if (state.availableUi) {
    triggerText = variant === 'compact' ? '热更新' : `热更新 ${formatSize(state.availableUi.size)}`;
    triggerTitle = `发现可用前端热更新 ${patchLabel} (${formatSize(state.availableUi.size)})`;
    TriggerIcon = Download;
  } else if (state.nativeUpdate) {
    triggerText = variant === 'compact' ? '新版' : `新版 v${state.nativeUpdate.version}`;
    triggerTitle = `发现新版客户端外壳 v${state.nativeUpdate.version}`;
    TriggerIcon = ArrowUpCircle;
  }

  const triggerClassName = [
    'd-hotupdate-btn',
    variant === 'compact' ? 'is-compact' : variant === 'lite' ? 'is-lite' : '',
    (isReady || mcReady) ? 'is-ready' : hasActionableUpdate ? 'is-available' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const patchMeta =
    state.availableUi
    ?? (state.stagedUiVersion && lastPatchRef.current?.version === state.stagedUiVersion ? lastPatchRef.current : null);
  const patchChangelog = parseHotUpdateChangelog(patchMeta?.notes);
  const nativeChangelog = parseHotUpdateChangelog(state.nativeUpdate?.notes);
  const effectiveError = formatHotUpdateError(localError || state.error);
  const rollbackMessage = state.lastRollbackReason === 'manual-rollback-previous'
    ? '已回退到上一版本，可随时重新检查更新'
    : state.lastRollbackReason === 'manual-rollback'
      ? '已回退到上一可用版本（初始内置版），可随时重新检查更新'
      : '上次热更新启动异常，已自动回退到稳定版本';
  const previousPatchLabel = state.previousUiVersion ? formatHotPatchLabel(state.previousUiVersion) : '';
  const rollbackTitle = previousPatchLabel
    ? `回退到上一版本（${previousPatchLabel}）`
    : '回退到上一可用版本';

  const mcExpiry = mc ? formatMirrorChyanExpiry(mc.cdkExpiredAt) : null;
  const mcFallbackHint = shouldShowMirrorChyanFallbackHint(mc);
  const mcCdkError = Boolean(mc?.error && isMirrorChyanCdkError(mc.errorCode));
  const mcTotalBytes = mc ? (mc.totalBytes > 0 ? mc.totalBytes : (mc.filesize ?? 0)) : 0;
  const canTriggerMcDownload = Boolean(
    mc
    && mc.hasUpdate
    && mc.canDownload
    && mc.status !== 'ready'
    && typeof api.downloadNativeMirrorChyan === 'function',
  );

  const handleSaveCdk = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cdkInput.trim();
    if (!trimmed || typeof api.setMirrorChyanCdk !== 'function') return;
    setCdkInput('');
    void runAction('mc-cdk', () => api.setMirrorChyanCdk!(trimmed));
  };

  const handleClearCdk = () => {
    if (typeof api.setMirrorChyanCdk !== 'function') return;
    setCdkInput('');
    void runAction('mc-cdk', () => api.setMirrorChyanCdk!(''));
  };

  const renderMirrorChyanError = () => {
    if (!mc?.error) return null;
    return (
      <div className="d-mc-error" role="alert">
        <div className="d-mc-error-main">
          <AlertTriangle size={14} />
          <span>{mc.error}</span>
        </div>
        {mcCdkError && typeof api.openMirrorChyanWebsite === 'function' && (
          <button
            type="button"
            className="d-button d-small"
            disabled={busyAction !== null}
            onClick={() => void runAction('mc-web', () => api.openMirrorChyanWebsite!())}
          >
            <ExternalLink size={12} />
            <span>前往 Mirror酱</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      {!headless && (
        <button
          type="button"
          data-testid="hot-update-trigger"
          className={triggerClassName}
          title={triggerTitle}
          onClick={handleTriggerClick}
        >
          {TriggerIcon && <TriggerIcon size={iconSize} className={isChecking ? 'd-hotupdate-spin' : undefined} />}
          <span>{triggerText}</span>
        </button>
      )}

      {open && (
        <DesktopDialog title="版本与热更新" onClose={() => setOpen(false)}>
          <div className="d-hotupdate-body">
            <div className="d-hotupdate-verbar">
              <div className="d-hotupdate-verbar-main">
                <span className="d-hotupdate-verbar-label">当前版本</span>
                <strong className="d-hotupdate-verbar-val">
                  {formatUiVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind)}
                </strong>
                <em className={`d-hotupdate-kind is-${state.activeKind}`}>{activeKindLabel(state.activeKind)}</em>
              </div>
              <div className="d-hotupdate-verbar-meta">
                <span className={`d-hotupdate-status-tag is-${state.status}`}>{statusLabel(state.status)}</span>
                {state.lastCheckedAt && (
                  <span className="d-hotupdate-checked-at">{formatCheckedAt(state.lastCheckedAt)}</span>
                )}
              </div>
            </div>

            {state.announcement && (
              <div className="d-hotupdate-notice is-info" role="status">
                <Megaphone size={14} />
                <span>{state.announcement}</span>
              </div>
            )}

            {state.lastRollbackReason && (
              <div className="d-hotupdate-notice is-safe" role="status">
                <RotateCcw size={14} />
                <span>{rollbackMessage}</span>
              </div>
            )}

            {effectiveError && (
              <div className="d-hotupdate-notice is-error" role="alert">
                <AlertTriangle size={14} />
                <span>{effectiveError}</span>
              </div>
            )}

            {(state.availableUi || state.stagedUiVersion) && (
              <section className="d-hotupdate-card" aria-label="本次更新内容">
                <header className="d-hotupdate-card-head">
                  <div className="d-hotupdate-card-title">
                    <Sparkles size={14} />
                    <strong>
                      {isReady ? '已就绪 · 更新内容' : isDownloading ? '正在下载 · 更新内容' : '本次更新内容'}
                    </strong>
                    {patchLabel && <span className="d-hotupdate-patch-pill">{patchLabel}</span>}
                  </div>
                  {patchMeta && <span className="d-hotupdate-size">{formatSize(patchMeta.size)}</span>}
                </header>

                {patchChangelog.length > 0 ? (
                  <ul className="d-hotupdate-changelog">
                    {patchChangelog.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="d-hotupdate-notes">
                    {isReady
                      ? '更新包已准备就绪，重启后立即生效。'
                      : '包含界面与功能增量优化，无需重新安装客户端。'}
                  </p>
                )}

                {isDownloading && (
                  <div className="d-hotupdate-progress-row">
                    <div
                      className="d-hotupdate-progress"
                      role="progressbar"
                      aria-label="热更新下载进度"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={state.downloadProgress}
                    >
                      <div
                        className="d-hotupdate-progress-bar"
                        style={{ width: `${Math.max(0, Math.min(100, state.downloadProgress))}%` }}
                      />
                    </div>
                    <span className="d-hotupdate-progress-val">{state.downloadProgress}%</span>
                  </div>
                )}
              </section>
            )}

            {state.nativeUpdate && (
              <section className="d-hotupdate-card is-native" aria-label="客户端新版更新内容">
                <header className="d-hotupdate-card-head">
                  <div className="d-hotupdate-card-title">
                    <ArrowUpCircle size={14} />
                    <strong>客户端整包更新</strong>
                    <span className="d-hotupdate-patch-pill is-native">v{state.nativeUpdate.version}</span>
                  </div>
                  {state.nativeUpdate.size ? (
                    <span className="d-hotupdate-size">{formatSize(state.nativeUpdate.size)}</span>
                  ) : null}
                </header>
                {nativeChangelog.length > 0 ? (
                  <ul className="d-hotupdate-changelog">
                    {nativeChangelog.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="d-hotupdate-notes">
                    包含底层内核或采集组件升级，请前往下载新版安装包覆盖安装。
                  </p>
                )}

                {mc && mcDownloading && (
                  <div className="d-mc-progress-wrap">
                    <div className="d-mc-progress-head">
                      <strong>Mirror酱 高速下载中</strong>
                      <span className="d-mc-progress-bytes">
                        {formatMirrorChyanBytes(mc.downloadedBytes)}
                        {mcTotalBytes > 0 ? ` / ${formatMirrorChyanBytes(mcTotalBytes)}` : ''}
                      </span>
                    </div>
                    <div className="d-hotupdate-progress-row">
                      <div
                        className="d-hotupdate-progress"
                        role="progressbar"
                        aria-label="Mirror酱 原生整包下载进度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={mc.downloadProgress}
                      >
                        <div
                          className="d-hotupdate-progress-bar"
                          style={{ width: `${Math.max(0, Math.min(100, mc.downloadProgress))}%` }}
                        />
                      </div>
                      <span className="d-hotupdate-progress-val">{mc.downloadProgress}%</span>
                    </div>
                  </div>
                )}

                {mc && mcReady && mc.stagedFileName && (
                  <div className="d-mc-ready-box" role="status">
                    <div className="d-mc-ready-msg">
                      <ShieldCheck size={14} />
                      <span>SHA-256 校验通过 · {mc.stagedFileName}</span>
                    </div>
                    <div className="d-mc-ready-actions">
                      {typeof api.installNativeMirrorChyan === 'function' && (
                        <button
                          type="button"
                          className="d-button d-primary"
                          disabled={busyAction !== null}
                          onClick={() => void runAction('mc-install', () => api.installNativeMirrorChyan!())}
                        >
                          <ArrowUpCircle size={13} />
                          <span>启动新版并退出当前版</span>
                        </button>
                      )}
                      {typeof api.revealNativeMirrorChyan === 'function' && (
                        <button
                          type="button"
                          className="d-button"
                          disabled={busyAction !== null}
                          onClick={() => void runAction('mc-reveal', () => api.revealNativeMirrorChyan!())}
                        >
                          <FolderOpen size={13} />
                          <span>打开所在文件夹</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {mc && mcFallbackHint && !mcDownloading && !mcReady && (
                  <div className="d-mc-fallback-hint" role="note">
                    <span>未填写有效 CDK，可先通过原有渠道下载，或在下方填入 Mirror酱 CDK 享高速直连</span>
                    <button
                      type="button"
                      className="d-mc-inline-link"
                      onClick={() => setMcExpanded(true)}
                    >
                      填入 CDK
                    </button>
                  </div>
                )}

                {mc && renderMirrorChyanError()}
              </section>
            )}

            {!state.availableUi && !state.stagedUiVersion && !state.nativeUpdate && state.status === 'up-to-date' && (
              <div className="d-hotupdate-notice is-safe" role="status">
                <CheckCircle2 size={14} />
                <span>当前 {PRODUCT_BRAND.shortName} 已是最新版本，无需更新。</span>
              </div>
            )}

            <div className="d-hotupdate-actions">
              {(isReady || state.availableUi || state.nativeUpdate) && (
                <div className="d-hotupdate-actions-primary">
                  {isReady ? (
                    <>
                      <button
                        type="button"
                        className="d-button d-primary"
                        disabled={busyAction !== null}
                        onClick={() => void runAction('restart', () => api.applyRestart())}
                      >
                        <RefreshCw size={13} />
                        <span>立即应用并重启</span>
                      </button>
                      <button type="button" className="d-button" onClick={() => setOpen(false)}>
                        本局打完再更
                      </button>
                    </>
                  ) : state.availableUi ? (
                    <>
                      <button
                        type="button"
                        className="d-button d-primary"
                        disabled={isDownloading || busyAction !== null}
                        onClick={() => void runAction('download', () => api.downloadUi())}
                      >
                        <Download size={13} />
                        <span>{isDownloading ? `下载中 ${state.downloadProgress}%` : '立即下载更新'}</span>
                      </button>
                      <button type="button" className="d-button" onClick={() => setOpen(false)}>
                        稍后再说
                      </button>
                    </>
                  ) : null}

                  {canTriggerMcDownload && (
                    <button
                      type="button"
                      className={isReady || state.availableUi ? 'd-button' : 'd-button d-primary'}
                      disabled={mcDownloading || busyAction !== null}
                      onClick={() => void runAction('mc-download', () => api.downloadNativeMirrorChyan!())}
                    >
                      <Rocket size={13} />
                      <span>{mcDownloading ? `Mirror酱 下载中 ${mc?.downloadProgress ?? 0}%` : 'Mirror酱 高速下载'}</span>
                    </button>
                  )}

                  {state.nativeUpdate && (
                    <button
                      type="button"
                      className={isReady || state.availableUi || canTriggerMcDownload ? 'd-button' : 'd-button d-primary'}
                      disabled={busyAction !== null}
                      onClick={() => void runAction('native', () => api.openNativeDownload())}
                    >
                      <ExternalLink size={13} />
                      <span>前往下载新版</span>
                    </button>
                  )}
                </div>
              )}

              <div className="d-hotupdate-actions-tail">
                <button
                  type="button"
                  className="d-button d-hotupdate-util-btn"
                  disabled={isChecking || isDownloading || mcChecking || mcDownloading || busyAction !== null}
                  onClick={() => void runAction('check', () => api.check({ manual: true }))}
                >
                  <RefreshCw size={12} className={isChecking || mcChecking ? 'd-hotupdate-spin' : undefined} />
                  <span>{isChecking || mcChecking ? '检查中…' : '检查更新'}</span>
                </button>

                {state.activeKind !== 'builtin' && (
                  <button
                    type="button"
                    className="d-button d-hotupdate-util-btn d-hotupdate-rollback"
                    title={rollbackTitle}
                    disabled={isDownloading || busyAction !== null}
                    onClick={() => void runAction('rollback', () => api.rollback())}
                  >
                    <RotateCcw size={12} />
                    <span>{previousPatchLabel ? `回退上一版本 (${previousPatchLabel})` : '回退上一版本'}</span>
                  </button>
                )}

                <button
                  type="button"
                  className="d-button d-hotupdate-util-btn"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setOpen(false);
                    setStorageOpen(true);
                  }}
                >
                  <HardDrive size={12} />
                  <span>存储与 C 盘清理</span>
                </button>
              </div>
            </div>

            {mc && (
              <section className="d-mc-config" aria-label="Mirror酱 高速更新通道">
                <button
                  type="button"
                  className="d-mc-config-toggle"
                  aria-expanded={mcExpanded}
                  onClick={() => setMcExpanded(v => !v)}
                >
                  <span className="d-mc-config-title">
                    <Rocket size={13} />
                    <strong>Mirror酱 高速更新通道</strong>
                    <span className="d-mc-channel-tag">{mc.channel}</span>
                  </span>
                  <span className="d-mc-config-badges">
                    <span className={`d-mc-cdk-pill${mc.hasCdk ? ' is-set' : ''}`}>
                      {mc.hasCdk ? `已配置 CDK (${mc.cdkMasked})` : '未填写 CDK'}
                    </span>
                    {mcExpiry && (
                      <span className={`d-mc-expiry-pill${mcExpiry.isExpired ? ' is-expired' : ''}`}>
                        {mcExpiry.label}
                      </span>
                    )}
                    <ChevronDown size={13} className={`d-mc-chevron${mcExpanded ? ' is-open' : ''}`} />
                  </span>
                </button>

                {mcExpanded && (
                  <div className="d-mc-config-body">
                    {!state.nativeUpdate && renderMirrorChyanError()}

                    {mc.hasCdk && (
                      <div className="d-mc-cdk-meta">
                        <span>
                          当前 CDK：<code>{mc.cdkMasked}</code>
                        </span>
                        {mcExpiry && (
                          <span className={`d-mc-expiry-pill${mcExpiry.isExpired ? ' is-expired' : ''}`}>
                            {mcExpiry.label}
                          </span>
                        )}
                      </div>
                    )}

                    <form className="d-mc-cdk-form" onSubmit={handleSaveCdk}>
                      <input
                        type="password"
                        className="d-mc-cdk-input"
                        value={cdkInput}
                        onChange={e => setCdkInput(e.target.value)}
                        placeholder="输入 Mirror酱 CDK"
                        aria-label="Mirror酱 CDK"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button
                        type="submit"
                        className="d-button d-primary"
                        disabled={busyAction !== null || !cdkInput.trim() || typeof api.setMirrorChyanCdk !== 'function'}
                      >
                        {busyAction === 'mc-cdk' ? '校验中…' : '保存并校验'}
                      </button>
                    </form>

                    <div className="d-mc-cdk-links">
                      <span className="d-mc-cdk-note">仅保存在本机隔离配置中，不会上传或明文回显。</span>
                      <div className="d-mc-cdk-links-btns">
                        {mc.hasCdk && typeof api.setMirrorChyanCdk === 'function' && (
                          <button
                            type="button"
                            className="d-button d-small"
                            disabled={busyAction !== null}
                            onClick={handleClearCdk}
                          >
                            清除 CDK
                          </button>
                        )}
                        {typeof api.openMirrorChyanWebsite === 'function' && (
                          <button
                            type="button"
                            className="d-button d-small"
                            disabled={busyAction !== null}
                            onClick={() => void runAction('mc-web', () => api.openMirrorChyanWebsite!())}
                          >
                            <ExternalLink size={12} />
                            <span>获取 Mirror酱 CDK</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            )}

            {closeApi && closePref && (
              <div className="d-hotupdate-closepref" role="group" aria-label="点击关闭按钮行为">
                <span className="d-hotupdate-closepref-label">点击右上角关闭按钮时</span>
                <div className="d-hotupdate-closepref-opts">
                  {([
                    ['ask', '每次询问'],
                    ['minimize', '最小化'],
                    ['quit', '直接退出'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`d-hotupdate-closepref-btn${closePref === val ? ' is-active' : ''}`}
                      onClick={() => {
                        setClosePref(val);
                        void closeApi.setPref(val).then((res) => {
                          if (res?.closeBehavior) setClosePref(res.closeBehavior);
                        }).catch(() => {});
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </DesktopDialog>
      )}

      {storageOpen && (
        <DesktopDialog title="应用存储路径与 C 盘清理工具" onClose={() => setStorageOpen(false)}>
          <StorageManagerPanel active={storageOpen} />
        </DesktopDialog>
      )}

      {!suppressCloseDialog && <WindowCloseDialog onPrefChanged={(next) => setClosePref(next)} />}
    </>
  );
}
