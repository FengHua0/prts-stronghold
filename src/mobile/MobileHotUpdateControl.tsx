// 青逝痕 Tenkinoko 制作
import { usePanelVisible } from './usePanelVisible';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  ClipboardPaste,
  Download,
  ExternalLink,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { HotUpdatePatchInfo, HotUpdateState } from '../desktop/battleReports';
import { checkMobileUpdate, HOT_UPDATE_POLL_MS, silentCheckDue } from '../shared/hotUpdateChecks';
import {
  formatHotPatchLabel,
  formatHotUpdateError,
  formatMirrorChyanBytes,
  formatMirrorChyanExpiry,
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
import './mobileMirrorChyan.css';

interface UpdateBridge {
  getState(): string;
  check(): void;
  checkWithMode?(manual: boolean): void;
  downloadUi(): void;
  applyRestart(): void;
  confirmHealthy?(): void;
  rollback(): void;
  openNativeUpdate(): void;
  setMirrorChyanCdk?(cdk: string): void;
  downloadNativeMirrorChyan?(): void;
  installNativeMirrorChyan?(): void;
  openMirrorChyanWebsite?(): void;
  readClipboardText?(): string;
}

declare global {
  interface Window { PRTSUpdate?: UpdateBridge }
}

function setOverlayFocusableSafe(overlay: boolean, focusable: boolean): void {
  if (!overlay || typeof window === 'undefined') return;
  const ov = (window as Window & { PRTSOverlay?: { setFocusable?: (flag: boolean) => void } }).PRTSOverlay;
  try {
    ov?.setFocusable?.(focusable);
  } catch {
    // ignore WebView bridge errors
  }
}

export interface MobileHotUpdateSummary {
  label: string;
  hasUpdate: boolean;
  isReady: boolean;
}

function readBridgeState(bridge: UpdateBridge | undefined, silent: boolean): HotUpdateState | undefined {
  if (silent || !bridge) return undefined;
  try {
    return JSON.parse(bridge.getState()) as HotUpdateState;
  } catch {
    return undefined;
  }
}

export function MobileHotUpdateControl({
  variant = 'full',
  overlay,
  silent = false,
  headless = false,
  externalOpenSignal = 0,
  onSummaryChange,
}: {
  variant?: 'full' | 'lite';
  overlay: boolean;
  silent?: boolean;
  headless?: boolean;
  externalOpenSignal?: number;
  onSummaryChange?: (summary: MobileHotUpdateSummary) => void;
}) {
  const bridge = typeof window !== 'undefined' ? window.PRTSUpdate : undefined;
  const [state, setState] = useState<HotUpdateState | undefined>(() => readBridgeState(bridge, silent));
  const [cdkInput, setCdkInput] = useState('');
  const [cdkPasteHint, setCdkPasteHint] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const lastPatchRef = useRef<HotUpdatePatchInfo | null>(null);
  const autoPromptedKeysRef = useRef<Set<string>>(new Set());
  const lastSignalRef = useRef(externalOpenSignal);
  const visible = usePanelVisible();
  const lastCheckAt = useRef(0);

  const sync = useCallback(function read(): HotUpdateState | undefined {
    window.clearTimeout(timer.current);
    if (!bridge) return undefined;
    const next: HotUpdateState = JSON.parse(bridge.getState());
    if (next.availableUi) {
      lastPatchRef.current = next.availableUi;
    }
    setState(next);
    if (
      next.status === 'checking'
      || next.status === 'downloading'
      || next.mirrorchyan?.status === 'checking'
      || next.mirrorchyan?.status === 'downloading'
    ) {
      timer.current = window.setTimeout(read, 400);
    }
    return next;
  }, [bridge]);

  const closeDialog = useCallback(() => {
    setOverlayFocusableSafe(overlay, false);
    if (dialog.current?.open) {
      dialog.current.close();
    }
  }, [overlay]);

  const openDialog = useCallback(() => {
    if (silent || !bridge || !dialog.current) return false;
    const next = sync();
    if (next?.status === 'idle') {
      checkMobileUpdate(bridge, true);
      sync();
    }
    if (!dialog.current.open) {
      try {
        dialog.current.showModal();
      } catch {
        // ignore WebView showModal errors when dialog is not attached
      }
    }
    return Boolean(dialog.current.open);
  }, [bridge, silent, sync]);

  useEffect(() => {
    if (!bridge) return;
    bridge.confirmHealthy?.();
    if (silent || !visible) return;
    sync();
    const silentCheck = () => {
      const now = Date.now();
      const current = sync();
      if (!silentCheckDue(now, lastCheckAt.current, current?.lastCheckedAt)
        || current?.status === 'checking' || current?.status === 'downloading' || current?.stagedUiVersion) return;
      lastCheckAt.current = now;
      checkMobileUpdate(bridge, false);
      sync();
    };
    const initial = window.setTimeout(silentCheck, 1500);
    const poll = window.setInterval(silentCheck, HOT_UPDATE_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') silentCheck();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('prts-overlay-expanded', onVisible);
    return () => {
      setOverlayFocusableSafe(overlay, false);
      window.clearTimeout(initial);
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('prts-overlay-expanded', onVisible);
      window.clearTimeout(timer.current);
    };
  }, [bridge, overlay, silent, sync, visible]);

  useEffect(() => {
    if (silent || !state || new URLSearchParams(window.location.search).has('nativeUpdates')) return;
    const stored = readHotUpdatePromptRecord();
    const decision = shouldAutoPromptHotUpdate(state, stored);
    if (decision.shouldOpen && decision.versionKey) {
      const sessionKey = `${decision.today}:${decision.versionKey}`;
      const dialogEl = dialog.current;
      if (!autoPromptedKeysRef.current.has(sessionKey) && dialogEl) {
        if (!dialogEl.open) {
          try {
            dialogEl.showModal();
          } catch {
            // ignore WebView showModal errors when dialog is not attached
          }
        }
        if (dialogEl.open) {
          autoPromptedKeysRef.current.add(sessionKey);
          markHotUpdatePrompted(decision.versionKey);
        }
      }
    }
  }, [silent, state]);

  useEffect(() => {
    if (externalOpenSignal <= lastSignalRef.current) return;
    if (silent || !bridge || !state || !dialog.current) return;
    lastSignalRef.current = externalOpenSignal;
    openDialog();
  }, [bridge, externalOpenSignal, openDialog, silent, state]);

  useEffect(() => {
    if (silent || !state || !onSummaryChange) return;
    const ready = Boolean(state.stagedUiVersion && state.activeKind !== 'pending');
    const mcActive = state.mirrorchyan?.configured ? state.mirrorchyan : null;
    const mcReadyFlag = Boolean(mcActive && mcActive.status === 'ready' && mcActive.stagedFileName);
    const mcDownloadingFlag = Boolean(mcActive && mcActive.status === 'downloading');
    const hasUpdate = Boolean(state.availableUi || state.nativeUpdate || ready || mcReadyFlag || mcDownloadingFlag);
    const label = ready
      ? '重启更新'
      : mcReadyFlag
        ? '安装新版'
        : mcDownloadingFlag && mcActive
          ? `新版下载 ${mcActive.downloadProgress}%`
          : state.availableUi
            ? `可更 ${formatHotPatchLabel(state.availableUi.version)}`
            : state.nativeUpdate
              ? `新版 v${state.nativeUpdate.version}`
              : formatUiVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind);
    onSummaryChange({ label, hasUpdate, isReady: ready || mcReadyFlag });
  }, [onSummaryChange, silent, state]);

  if (!bridge || silent || !state) return null;
  const mc = state.mirrorchyan?.configured ? state.mirrorchyan : null;
  const mcReady = Boolean(mc && mc.status === 'ready' && mc.stagedFileName);
  const mcDownloading = Boolean(mc && mc.status === 'downloading');
  const mcChecking = Boolean(mc && mc.status === 'checking');
  const busy = state.status === 'checking' || state.status === 'downloading' || mcChecking || mcDownloading;
  const ready = Boolean(state.stagedUiVersion && state.activeKind !== 'pending');
  const available = Boolean(state.availableUi || state.nativeUpdate || ready || mcReady || mcDownloading);
  const patchMeta =
    state.availableUi
    ?? (state.stagedUiVersion && lastPatchRef.current?.version === state.stagedUiVersion ? lastPatchRef.current : null);
  const changelog = parseHotUpdateChangelog(patchMeta?.notes);
  const nativeChangelog = parseHotUpdateChangelog(state.nativeUpdate?.notes);
  const prevPatchLabel = state.previousUiVersion ? formatHotPatchLabel(state.previousUiVersion) : '';
  const targetPatchLabel = formatHotPatchLabel(state.stagedUiVersion ?? state.availableUi?.version);
  const mcExpiry = mc ? formatMirrorChyanExpiry(mc.cdkExpiredAt) : null;
  const mcFallbackHint = shouldShowMirrorChyanFallbackHint(mc);
  const mcCdkError = Boolean(mc?.error && isMirrorChyanCdkError(mc.errorCode));
  const mcTotalBytes = mc ? (mc.totalBytes > 0 ? mc.totalBytes : (mc.filesize ?? 0)) : 0;
  const canMcDownload = Boolean(
    mc
    && mc.hasUpdate
    && mc.canDownload
    && !mcReady
    && typeof bridge.downloadNativeMirrorChyan === 'function',
  );

  const handleSaveCdk = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cdkInput.trim();
    if (!trimmed || typeof bridge.setMirrorChyanCdk !== 'function') return;
    setCdkInput('');
    setCdkPasteHint('');
    setOverlayFocusableSafe(overlay, false);
    bridge.setMirrorChyanCdk(trimmed);
    sync();
  };

  const handlePasteCdk = async () => {
    setCdkPasteHint('');
    const tryRead = async (): Promise<string> => {
      if (typeof bridge.readClipboardText === 'function') {
        try {
          const nativeText = (bridge.readClipboardText() || '').trim();
          if (nativeText) return nativeText;
        } catch {
          // fall through to web clipboard API
        }
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        try {
          return (await navigator.clipboard.readText()).replace(/[\r\n\s]+/g, '').trim();
        } catch {
          return '';
        }
      }
      return '';
    };

    if (overlay) {
      setOverlayFocusableSafe(true, true);
      await new Promise(resolve => window.setTimeout(resolve, 120));
    }
    const pasted = await tryRead();
    if (pasted) {
      setCdkInput(pasted);
      setCdkPasteHint('');
    } else {
      setCdkPasteHint('未读到剪贴板，请先复制 CDK 后重试，或直接点输入框粘贴');
    }
  };

  const handleClearCdk = () => {
    if (typeof bridge.setMirrorChyanCdk !== 'function') return;
    setCdkInput('');
    setCdkPasteHint('');
    bridge.setMirrorChyanCdk('');
    sync();
  };

  return (
    <div
      className={`m-update m-update-${variant}`}
      style={headless ? { position: 'fixed', top: 0, left: 0, margin: 0, width: 0, height: 0, overflow: 'visible' } : undefined}
    >
      {!headless && (
        <button
          type="button"
          className="m-update-trigger"
          aria-label={available ? '有可用更新' : '应用更新'}
          title="应用更新"
          onClick={openDialog}
        >
          <Download size={16} />{available && <i aria-hidden="true" />}
        </button>
      )}
      <dialog
        className={`m-update-dialog${overlay ? ' is-overlay' : ''}`}
        ref={dialog}
        aria-label="版本与热更新"
        onClose={() => setOverlayFocusableSafe(overlay, false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeDialog();
        }}
      >
        <header>
          <h2>版本与热更新</h2>
          <button type="button" aria-label="关闭" onClick={closeDialog}><X size={18} /></button>
        </header>
        <div className="m-update-verbar">
          <span>当前版本</span>
          <strong>{formatUiVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind)}</strong>
        </div>
        {state.announcement && <p className="m-update-news">{state.announcement}</p>}
        {(state.availableUi || ready) && (
          <div className="m-update-changelog-box">
            <div className="m-update-changelog-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Sparkles size={13} />
                {ready ? '已就绪 · 更新内容' : '本次更新内容'}
              </span>
              {targetPatchLabel && <span>{targetPatchLabel}</span>}
            </div>
            {changelog.length > 0 ? (
              <ul className="m-update-changelog-list">
                {changelog.map((item, idx) => <li key={idx}>{item}</li>)}
              </ul>
            ) : (
              <p className="m-update-news" style={{ margin: 0, fontSize: 12.5 }}>
                {ready ? '更新包已就绪，点击下方按钮立即生效。' : '包含界面与功能增量优化，无需重新安装 APK。'}
              </p>
            )}
          </div>
        )}
        <div aria-live="polite">
          {state.status === 'up-to-date' && <p style={{ fontSize: 12.5, opacity: 0.85 }}>当前已是最新版本</p>}
          {state.error && <p role="alert" style={{ color: '#fca5a5', fontSize: 12.5 }}>{formatHotUpdateError(state.error)}</p>}
          {state.status === 'downloading' && (
            <label style={{ display: 'block', fontSize: 12.5 }}>
              正在下载 {state.downloadProgress}%
              <progress max={100} value={state.downloadProgress} />
            </label>
          )}
        </div>
        {ready && (
          <button type="button" onClick={() => bridge.applyRestart()}>
            <RefreshCw size={15} />立即应用并刷新 ({formatHotPatchLabel(state.stagedUiVersion)})
          </button>
        )}
        {state.availableUi && !ready && (
          <button type="button" disabled={busy} onClick={() => { bridge.downloadUi(); sync(); }}>
            <Download size={15} />立即下载更新 ({formatHotPatchLabel(state.availableUi.version)})
          </button>
        )}
        {state.nativeUpdate && (
          <>
            <div className="m-update-changelog-box is-native">
              <div className="m-update-changelog-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <ArrowUpCircle size={13} />
                  客户端整包更新
                </span>
                <span>
                  v{state.nativeUpdate.version}
                  {state.nativeUpdate.size ? ` · ${formatMirrorChyanBytes(state.nativeUpdate.size)}` : ''}
                </span>
              </div>
              {nativeChangelog.length > 0 ? (
                <ul className="m-update-changelog-list">
                  {nativeChangelog.map((item, idx) => <li key={idx}>{item}</li>)}
                </ul>
              ) : (
                <p className="m-update-news" style={{ margin: 0, fontSize: 12.5 }}>
                  包含底层内核或采集组件升级，请下载新版 APK 覆盖安装。
                </p>
              )}
            </div>
            <button type="button" onClick={() => { bridge.openNativeUpdate(); sync(); }}>
              {mc ? `浏览器下载新版 APK · v${state.nativeUpdate.version}` : `下载新版 APK · v${state.nativeUpdate.version}`}
            </button>
          </>
        )}
        {mc && (state.nativeUpdate || mcDownloading || mcReady || mc.hasUpdate || mc.error) && (
          <div className="m-mc-native">
            {mcDownloading && (
              <div className="m-mc-progress-box">
                <div className="m-mc-progress-head">
                  <strong>Mirror酱 高速下载中 {mc.downloadProgress}%</strong>
                  <span>
                    {formatMirrorChyanBytes(mc.downloadedBytes)}
                    {mcTotalBytes > 0 ? ` / ${formatMirrorChyanBytes(mcTotalBytes)}` : ''}
                  </span>
                </div>
                <progress max={100} value={mc.downloadProgress} />
              </div>
            )}

            {mcReady && mc.stagedFileName && (
              <div className="m-mc-ready-box" role="status">
                <div className="m-mc-ready-msg">
                  <ShieldCheck size={14} />
                  <span>SHA-256 校验通过 · {mc.stagedFileName}</span>
                </div>
                {mc.needsInstallPermission && (
                  <p className="m-mc-perm-notice">
                    请先在系统设置中允许安装未知来源应用，授权后返回再点一次「立即安装新版 APK」（已校验安装包已保留，无需重下）
                  </p>
                )}
                {typeof bridge.installNativeMirrorChyan === 'function' && (
                  <button
                    type="button"
                    className="m-mc-btn-primary"
                    onClick={() => { bridge.installNativeMirrorChyan?.(); sync(); }}
                  >
                    <ArrowUpCircle size={15} />
                    <span>立即安装新版 APK</span>
                  </button>
                )}
              </div>
            )}

            {mcFallbackHint && !mc.error && !mcDownloading && !mcReady && (
              <p className="m-mc-fallback">
                未填写有效 CDK，可先通过浏览器下载，或在下方填入 Mirror酱 CDK 享高速直连
              </p>
            )}

            {mc.error && (
              <div className="m-mc-error" role="alert">
                <p>{mc.error}</p>
                {mcCdkError && typeof bridge.openMirrorChyanWebsite === 'function' && (
                  <button
                    type="button"
                    onClick={() => bridge.openMirrorChyanWebsite?.()}
                  >
                    <ExternalLink size={14} />
                    <span>前往 Mirror酱</span>
                  </button>
                )}
              </div>
            )}

            {canMcDownload && (
              <button
                type="button"
                className="m-mc-action-btn m-mc-btn-primary"
                disabled={busy}
                onClick={() => { bridge.downloadNativeMirrorChyan?.(); sync(); }}
              >
                <Rocket size={15} />
                <span>{mcDownloading ? `Mirror酱 下载中 ${mc.downloadProgress}%` : 'Mirror酱 高速下载 APK'}</span>
              </button>
            )}
          </div>
        )}
        <button type="button" disabled={busy} onClick={() => { checkMobileUpdate(bridge, true); sync(); }}>
          <RefreshCw size={15} />{state.status === 'checking' || mcChecking ? '正在检查…' : '检查更新'}
        </button>
        {state.activeKind !== 'builtin' && (
          <button type="button" disabled={busy} onClick={() => bridge.rollback()}>
            <RotateCcw size={15} />{prevPatchLabel ? `回退上一版本 (${prevPatchLabel})` : '回退上一版本'}
          </button>
        )}
        {mc && (
          <details className="m-mc-box">
            <summary className="m-mc-box-summary">
              <span className="m-mc-summary-left">
                <Rocket size={13} />
                <span>Mirror酱 高速更新通道</span>
              </span>
              <span className={`m-mc-status${mc.hasCdk ? ' is-set' : ''}`}>
                {mc.hasCdk ? `已配置 (${mc.cdkMasked})` : '未填 CDK'}
              </span>
            </summary>
            <div className="m-mc-box-body">
              {mc.hasCdk && (
                <div className="m-mc-meta">
                  <span>当前 CDK：<code>{mc.cdkMasked}</code></span>
                  {mcExpiry && (
                    <span className={`m-mc-expiry${mcExpiry.isExpired ? ' is-expired' : ''}`}>
                      {mcExpiry.label}
                    </span>
                  )}
                </div>
              )}
              <form className="m-mc-form" onSubmit={handleSaveCdk}>
                <div className="m-mc-input-row">
                  <input
                    type={overlay ? 'text' : 'password'}
                    className="m-mc-input"
                    value={cdkInput}
                    onChange={e => {
                      setCdkInput(e.target.value);
                      if (cdkPasteHint) setCdkPasteHint('');
                    }}
                    onPointerDown={() => setOverlayFocusableSafe(overlay, true)}
                    onFocus={() => setOverlayFocusableSafe(overlay, true)}
                    onBlur={() => setOverlayFocusableSafe(overlay, false)}
                    placeholder="输入或粘贴 Mirror酱 CDK"
                    aria-label="Mirror酱 CDK"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-lpignore="true"
                  />
                  <button
                    type="button"
                    className="m-mc-btn-paste"
                    disabled={busy}
                    onClick={() => void handlePasteCdk()}
                    title="从系统剪贴板一键填入 CDK"
                  >
                    <ClipboardPaste size={13} />
                    <span>粘贴</span>
                  </button>
                </div>
                {cdkPasteHint && <p className="m-mc-paste-hint">{cdkPasteHint}</p>}
                <div className="m-mc-btn-row">
                  <button
                    type="submit"
                    className="m-mc-btn-primary"
                    disabled={busy || !cdkInput.trim() || typeof bridge.setMirrorChyanCdk !== 'function'}
                  >
                    保存并校验
                  </button>
                  {mc.hasCdk && typeof bridge.setMirrorChyanCdk === 'function' && (
                    <button
                      type="button"
                      className="m-mc-btn-ghost"
                      disabled={busy}
                      onClick={handleClearCdk}
                    >
                      清除 CDK
                    </button>
                  )}
                </div>
              </form>
              {typeof bridge.openMirrorChyanWebsite === 'function' && (
                <button
                  type="button"
                  className="m-mc-btn-web"
                  onClick={() => bridge.openMirrorChyanWebsite?.()}
                >
                  <ExternalLink size={13} />
                  <span>获取 Mirror酱 CDK</span>
                </button>
              )}
            </div>
          </details>
        )}
      </dialog>
    </div>
  );
}
