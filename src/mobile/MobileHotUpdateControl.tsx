// 青逝痕 Tenkinoko 制作
import { usePanelVisible } from './usePanelVisible';
import type { HomeBridge } from './homeAction';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { HotUpdatePatchInfo } from '../desktop/battleReports';
import { nativeBusy, nativeTransfer, type UpdateState as HotUpdateState } from '../shared/nativeUpdate';
import { checkMobileUpdate, HOT_UPDATE_POLL_MS, silentCheckDue } from '../shared/hotUpdateChecks';
import { NativeUpdatePanel } from '../shared/NativeUpdatePanel';
import {
  formatHotPatchLabel,
  formatHotUpdateError,
  formatUiVersionLabel,
  parseHotUpdateChangelog,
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
  openOfficialDownload?(channel: 'quark' | 'github'): boolean;
  openGithubRelease?(version: string): boolean;
  copyOfficialGroup?(): boolean;
  setMirrorChyanCdk?(cdk: string): void;
  downloadNativeMirrorChyan?(): void;
  downloadNativeGithub?(): void;
  cancelNativeDownload?(): void;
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
  home,
}: {
  variant?: 'full' | 'lite';
  overlay: boolean;
  silent?: boolean;
  headless?: boolean;
  externalOpenSignal?: number;
  onSummaryChange?: (summary: MobileHotUpdateSummary) => void;
  home?: HomeBridge;
}) {
  const bridge = typeof window !== 'undefined' ? window.PRTSUpdate : undefined;
  const [state, setState] = useState<HotUpdateState | undefined>(() => readBridgeState(bridge, silent));
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const lastPatchRef = useRef<HotUpdatePatchInfo | null>(null);
  const autoPromptedKeysRef = useRef<Set<string>>(new Set());
  const lastSignalRef = useRef(externalOpenSignal);
  const visible = usePanelVisible();
  const lastCheckAt = useRef(0);

  const sync = useCallback(function read(): HotUpdateState | undefined {
    window.clearTimeout(timer.current);
    const next = readBridgeState(bridge, false);
    if (!next) return;
    if (next.availableUi) {
      lastPatchRef.current = next.availableUi;
    }
    setState(next);
    if (
      !next.updatesDisabled && (
      next.status === 'checking'
      || next.status === 'downloading'
      || next.mirrorchyan?.status === 'checking'
      || nativeBusy(nativeTransfer(next))
      )
    ) {
      timer.current = window.setTimeout(read, 400);
    }
    return next;
  }, [bridge]);

  const closeDialog = useCallback(() => {
    if (home) {
      home.close(false);
      return;
    }
    setOverlayFocusableSafe(overlay, false);
    if (dialog.current?.open) {
      dialog.current.close();
    }
  }, [home, overlay]);

  const openDialog = useCallback(() => {
    if (silent || !bridge || !dialog.current) return false;
    const next = sync();
    if (!next?.updatesDisabled && !home && next?.status === 'idle' && !nativeTransfer(next)) {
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
  }, [bridge, home, silent, sync]);

  useEffect(() => {
    if (!bridge) return;
    if (!home) bridge.confirmHealthy?.();
    if (silent || !visible) return;
    if (home) {
      // 首页的启动检查和提醒由 MainActivity 负责，面板只读快照和响应用户操作。
      openDialog();
      return () => window.clearTimeout(timer.current);
    }
    sync();
    const silentCheck = () => {
      const now = Date.now();
      const current = sync();
      if (current?.updatesDisabled) return;
      const task = current && nativeTransfer(current);
      if (!silentCheckDue(now, lastCheckAt.current, current?.lastCheckedAt)
        || (task && (nativeBusy(task) || task.status === 'ready'))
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
  }, [bridge, home, openDialog, overlay, silent, sync, visible]);

  useEffect(() => {
    if (home || silent || !state || state.updatesDisabled || new URLSearchParams(window.location.search).has('nativeUpdates')) return;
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
  }, [home, silent, state]);

  useEffect(() => {
    if (externalOpenSignal <= lastSignalRef.current) return;
    if (silent || !bridge || !state || !dialog.current) return;
    lastSignalRef.current = externalOpenSignal;
    if (state.updatesDisabled) return;
    openDialog();
  }, [bridge, externalOpenSignal, openDialog, silent, state]);

  useEffect(() => {
    if (silent || !state || !onSummaryChange) return;
    if (state.updatesDisabled) {
      onSummaryChange({ label: '更新已禁用', hasUpdate: false, isReady: false });
      return;
    }
    const ready = Boolean(state.stagedUiVersion && state.activeKind !== 'pending');
    const task = nativeTransfer(state);
    const mcReadyFlag = Boolean(task?.status === 'ready' && task.stagedFileName);
    const mcDownloadingFlag = nativeBusy(task);
    const hasUpdate = Boolean(state.availableUi || state.nativeUpdate || ready || mcReadyFlag || mcDownloadingFlag);
    const label = ready
      ? '重启更新'
      : mcReadyFlag
        ? '安装新版'
        : mcDownloadingFlag && task
          ? task.status === 'downloading' ? `新版下载 ${task.downloadProgress}%` : '校验中'
          : state.availableUi
            ? `可更 ${formatHotPatchLabel(state.availableUi.version)}`
            : state.nativeUpdate
              ? `新版 v${state.nativeUpdate.version}`
              : formatUiVersionLabel(state.uiVersion, state.nativeVersion, state.activeKind);
    onSummaryChange({ label, hasUpdate, isReady: ready || mcReadyFlag });
  }, [onSummaryChange, silent, state]);

  if (!bridge || silent || !state || (state.updatesDisabled && !home)) return null;
  if (state.updatesDisabled) {
    return (
      <div className={`m-update m-update-${variant}`}>
        <dialog
          className="m-update-dialog"
          ref={dialog}
          aria-label="版本信息"
          onCancel={event => { event.preventDefault(); closeDialog(); }}
          onClick={event => { if (event.target === event.currentTarget) closeDialog(); }}
        >
          <header>
            <h2>版本信息</h2>
            <button type="button" aria-label="关闭" onClick={closeDialog}><X size={18} /></button>
          </header>
          <div className="m-update-verbar">
            <span>当前版本</span>
            <strong>v{state.nativeVersion}</strong>
          </div>
          <p role="status" style={{ fontSize: 13, lineHeight: 1.65, opacity: 0.9 }}>
            此 fork 构建已禁用官方热更新与整包更新，请从 fork 的 GitHub Releases 手动下载新版。
          </p>
          <button type="button" onClick={closeDialog}>关闭</button>
        </dialog>
      </div>
    );
  }
  const mc = state.mirrorchyan?.configured ? state.mirrorchyan : null;
  const task = nativeTransfer(state);
  const mcReady = Boolean(task?.status === 'ready' && task.stagedFileName);
  const mcDownloading = nativeBusy(task);
  const mcChecking = Boolean(mc && mc.status === 'checking');
  const busy = state.status === 'checking' || state.status === 'downloading' || mcChecking || mcDownloading;
  const ready = Boolean(state.stagedUiVersion && state.activeKind !== 'pending');
  const available = Boolean(state.availableUi || state.nativeUpdate || ready || mcReady || mcDownloading);
  const patchMeta =
    state.availableUi
    ?? (state.stagedUiVersion && lastPatchRef.current?.version === state.stagedUiVersion ? lastPatchRef.current : null);
  const changelog = parseHotUpdateChangelog(patchMeta?.notes);
  const prevPatchLabel = state.previousUiVersion ? formatHotPatchLabel(state.previousUiVersion) : '';
  const targetPatchLabel = formatHotPatchLabel(state.stagedUiVersion ?? state.availableUi?.version);
  const handlePasteCdk = async () => {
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
    return tryRead();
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
        onCancel={home ? event => { event.preventDefault(); closeDialog(); } : undefined}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeDialog();
        }}
      >
        <header>
          <h2>版本与热更新</h2>
          <button type="button" aria-label="关闭" onClick={closeDialog}><X size={18} /></button>
        </header>
        <div className="m-update-verbar">
          <span>{home && state.activeKind === 'builtin' ? '内置版本' : '当前版本'}</span>
          <strong>{formatUiVersionLabel(state.uiVersion, home && state.activeKind !== 'builtin' ? undefined : state.nativeVersion, state.activeKind)}</strong>
          {home && state.activeKind !== 'builtin' && <span>底壳 v{state.nativeVersion}</span>}
        </div>
        <NativeUpdatePanel
          platform="android"
          transfer={task}
          relayVersion={state.githubRelayVersion}
          openGithubRelease={bridge.openGithubRelease && (version => bridge.openGithubRelease!(version))}
          relay={state.githubRelayDownload === true && state.githubRelayAvailable === true && bridge.downloadNativeGithub
            ? () => { bridge.downloadNativeGithub!(); sync(); } : undefined}
          stop={bridge.cancelNativeDownload && (() => { bridge.cancelNativeDownload!(); sync(); })}
          update={state.nativeUpdate} mc={mc} busy={busy} overlay={overlay}
          openChannel={bridge.openOfficialDownload && (channel => bridge.openOfficialDownload!(channel))}
          copyGroup={bridge.copyOfficialGroup && (() => bridge.copyOfficialGroup!())}
          openLegacy={() => bridge.openNativeUpdate()}
          download={bridge.downloadNativeMirrorChyan && (() => { bridge.downloadNativeMirrorChyan!(); sync(); })}
          install={bridge.installNativeMirrorChyan && (() => { bridge.installNativeMirrorChyan!(); sync(); })}
          save={bridge.setMirrorChyanCdk && (value => { bridge.setMirrorChyanCdk!(value); sync(); })}
          purchase={bridge.openMirrorChyanWebsite && (() => bridge.openMirrorChyanWebsite!())}
          paste={handlePasteCdk} focusInput={focused => setOverlayFocusableSafe(overlay, focused)}
        />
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
          <button type="button" disabled={busy} onClick={() => bridge.applyRestart()}>
            <RefreshCw size={15} />立即应用并刷新 ({formatHotPatchLabel(state.stagedUiVersion)})
          </button>
        )}
        {state.availableUi && !ready && (
          <button type="button" disabled={busy} onClick={() => { bridge.downloadUi(); sync(); }}>
            <Download size={15} />立即下载更新 ({formatHotPatchLabel(state.availableUi.version)})
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => { checkMobileUpdate(bridge, true); sync(); }}>
          <RefreshCw size={15} />{state.status === 'checking' || mcChecking ? '正在检查…' : '检查更新'}
        </button>
        {state.activeKind !== 'builtin' && (
          <button type="button" disabled={busy} onClick={() => bridge.rollback()}>
            <RotateCcw size={15} />{prevPatchLabel ? `回退上一版本 (${prevPatchLabel})` : '回退上一版本'}
          </button>
        )}
        {home && (available || task || mc?.hasUpdate) && (
          <button type="button" onClick={() => home.close(true)}>今天不再提示</button>
        )}
      </dialog>
    </div>
  );
}
