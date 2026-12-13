// 青逝痕 Tenkinoko 制作
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electron = require('electron');
const { BrowserWindow, screen } = electron && typeof electron === 'object' ? electron : {};
const { isNoSandboxMode, isSafeGpuMode } = require('./startup-guard.cjs');

const HUD_SHORTCUT = 'CommandOrControl+Shift+F10';
const HUD_COLLAPSE_SHORTCUT_DEFAULTS = ['Alt+Z', 'F8'];
const HUD_ALWAYS_ON_TOP_LEVEL = 'screen-saver';
const HUD_COLLAPSED_HEIGHT = 36;
const HUD_RIBBON_MIN_WIDTH = 320;
const HUD_RIBBON_MAX_WIDTH = 760;
const HUD_RIBBON_MIN_HEIGHT = 26;
const HUD_RIBBON_MAX_HEIGHT = 500;
const DEFAULT_HUD_PREFS_DEBOUNCE_MS = 250;
const HUD_PROGRAMMED_MOVE_GRACE_MS = 350;
const HUD_RAPID_TOGGLE_RECALL_MS = 4000;
const HUD_TEMP_HIDE_FAILSAFE_MS = 15000;
const HUD_MAX_ABS_COORD = 10000;

const HUD_SCALES = {
  sm: { width: 500, height: 248 },
  md: { width: 580, height: 280 },
  lg: { width: 660, height: 316 },
};

function normalizeHudScale(scale) {
  return scale === 'sm' || scale === 'md' || scale === 'lg' ? scale : null;
}

function normalizeHudDock(value) {
  return value === 'center' || value === 'right' || value === 'left' ? value : null;
}

function normalizeHudLeftMode(value) {
  return value === 'auto' || value === 'bonds' || value === 'leak' || value === 'dps' || value === 'off' ? value : null;
}

function normalizeHudLeftStyle(value) {
  return value === 'minimal' || value === 'frosted' ? value : null;
}

function normalizeHudAlphaIndex(value) {
  if (value === 0 || value === 1 || value === 2) return value;
  const n = Number(value);
  if (Number.isInteger(n) && (n === 0 || n === 1 || n === 2)) return n;
  return null;
}

function normalizeHudUserPosition(value) {
  if (!value || typeof value !== 'object') return null;
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) >= HUD_MAX_ABS_COORD || Math.abs(y) >= HUD_MAX_ABS_COORD) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

function normalizePeekKey(value) {
  return value === 'both' || value === 'tilde' || value === 'alt' || value === 'off' ? value : null;
}

function normalizeCollapseShortcut(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 48) return null;
  if (!/^[A-Za-z0-9+`~_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function defaultHudScaleForWorkArea(workArea) {
  return Number(workArea?.width) >= 1800 ? 'md' : 'sm';
}

function getHudDimensions(scale, collapsed = false) {
  const base = HUD_SCALES[normalizeHudScale(scale) || 'md'];
  return collapsed ? { width: base.width, height: HUD_COLLAPSED_HEIGHT } : base;
}

function clampHudBoundsToWorkArea(bounds, workArea) {
  const waX = Number.isFinite(Number(workArea?.x)) ? Number(workArea.x) : 0;
  const waY = Number.isFinite(Number(workArea?.y)) ? Number(workArea.y) : 0;
  const waW = Math.max(HUD_RIBBON_MIN_WIDTH, Number.isFinite(Number(workArea?.width)) ? Number(workArea.width) : 1280);
  const waH = Math.max(HUD_RIBBON_MIN_HEIGHT, Number.isFinite(Number(workArea?.height)) ? Number(workArea.height) : 720);
  const rawW = Number.isFinite(Number(bounds?.width)) && Number(bounds.width) > 0 ? Number(bounds.width) : HUD_SCALES.md.width;
  const rawH = Number.isFinite(Number(bounds?.height)) && Number(bounds.height) > 0 ? Number(bounds.height) : HUD_COLLAPSED_HEIGHT;
  const width = Math.min(rawW, waW);
  const height = Math.min(rawH, waH);
  const rawX = Number.isFinite(Number(bounds?.x)) && Math.abs(Number(bounds.x)) < HUD_MAX_ABS_COORD
    ? Number(bounds.x)
    : waX + Math.round((waW - width) / 2);
  const rawY = Number.isFinite(Number(bounds?.y)) && Math.abs(Number(bounds.y)) < HUD_MAX_ABS_COORD
    ? Number(bounds.y)
    : waY;
  const x = Math.max(waX, Math.min(waX + waW - width, rawX));
  const y = Math.max(waY, Math.min(waY + waH - height, rawY));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function computeAnchoredHudBounds(prevBounds, targetSize, workArea) {
  const raw = {
    x: Math.round(Number(prevBounds?.x) || 0),
    y: Math.round(Number(prevBounds?.y) || 0),
    width: Math.round(targetSize.width),
    height: Math.round(targetSize.height),
  };
  return clampHudBoundsToWorkArea(raw, workArea);
}

function computeDockedHudBounds(dock, targetSize, workArea) {
  const waX = Number(workArea?.x) || 0;
  const waY = Number(workArea?.y) || 0;
  const waW = Math.max(HUD_RIBBON_MIN_WIDTH, Number(workArea?.width) || 1280);
  const width = Math.min(Math.round(targetSize.width), waW);
  const height = Math.round(targetSize.height);
  const resolvedDock = normalizeHudDock(dock) || 'center';
  let rawX;
  if (resolvedDock === 'right') {
    rawX = waX + waW - width - 24;
  } else if (resolvedDock === 'left') {
    rawX = waX + 20;
  } else {
    rawX = waX + Math.round((waW - width) / 2);
  }
  return clampHudBoundsToWorkArea({ x: rawX, y: waY, width, height }, workArea);
}

function createWin32PeekWatcher(peekKey, onPeekChange) {
  if (process.platform !== 'win32' || peekKey === 'off') return null;
  const watchTilde = peekKey === 'both' || peekKey === 'tilde' ? '$true' : '$false';
  const watchAlt = peekKey === 'both' || peekKey === 'alt' ? '$true' : '$false';
  const psScript = [
    'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public static class PrtsKey { [DllImport(\\"user32.dll\\")] public static extern short GetAsyncKeyState(int vKey); }" -ErrorAction Stop',
    `$watchTilde = ${watchTilde}; $watchAlt = ${watchAlt}; $last = $false; $altHoldMs = 0`,
    'while ($true) {',
    '  $ctrl = ([PrtsKey]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0',
    '  $win = (([PrtsKey]::GetAsyncKeyState(0x5B) -band 0x8000) -ne 0) -or (([PrtsKey]::GetAsyncKeyState(0x5C) -band 0x8000) -ne 0)',
    '  $tildeDown = $watchTilde -and (-not $ctrl) -and (-not $win) -and (([PrtsKey]::GetAsyncKeyState(0xC0) -band 0x8000) -ne 0)',
    '  $altRaw = $watchAlt -and (-not $ctrl) -and (-not $win) -and (([PrtsKey]::GetAsyncKeyState(0x12) -band 0x8000) -ne 0)',
    '  $altChord = (([PrtsKey]::GetAsyncKeyState(0x09) -band 0x8000) -ne 0) -or (([PrtsKey]::GetAsyncKeyState(0x5A) -band 0x8000) -ne 0) -or (([PrtsKey]::GetAsyncKeyState(0x73) -band 0x8000) -ne 0) -or (([PrtsKey]::GetAsyncKeyState(0x1B) -band 0x8000) -ne 0) -or (([PrtsKey]::GetAsyncKeyState(0x10) -band 0x8000) -ne 0)',
    '  if ($altRaw -and (-not $altChord)) { $altHoldMs += 45 } else { $altHoldMs = 0 }',
    '  $altDown = $altHoldMs -ge 160',
    '  $active = $tildeDown -or $altDown',
    '  if ($active -ne $last) { $last = $active; [Console]::Out.WriteLine($(if ($active) { "1" } else { "0" })); [Console]::Out.Flush() }',
    '  Start-Sleep -Milliseconds 45',
    '}',
  ].join('\n');
  let child = null;
  let closed = false;
  try {
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let buf = '';
    child.stdout?.on('data', (chunk) => {
      if (closed) return;
      buf += String(chunk);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed === '1') onPeekChange(true);
        else if (trimmed === '0') onPeekChange(false);
      }
    });
    child.on('error', () => {
      // ignore watcher spawn failure
    });
  } catch {
    return null;
  }
  return {
    stop() {
      if (closed) return;
      closed = true;
      try { child?.kill(); } catch {}
      child = null;
    },
  };
}

function readPersistedHudPrefs(prefsPath) {
  if (!prefsPath) return {};
  try {
    if (!fs.existsSync(prefsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedHudPrefs(prefsPath, prefs) {
  if (!prefsPath) return;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
  } catch {
    // ignore preference persistence errors
  }
}

let asyncHudPrefsSeq = 0;

async function writePersistedHudPrefsAsync(prefsPath, prefs) {
  if (!prefsPath) return;
  const content = JSON.stringify(prefs, null, 2);
  const tmpPath = `${prefsPath}.${process.pid}.${++asyncHudPrefsSeq}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    try {
      await fs.promises.rename(tmpPath, prefsPath);
    } catch {
      try { await fs.promises.unlink(tmpPath); } catch {}
      await fs.promises.writeFile(prefsPath, content, 'utf8');
    }
  } catch {
    try { await fs.promises.unlink(tmpPath); } catch {}
  }
}

function resolveHudDisplayWorkArea({ screenApi, mainWindow, initialBounds, gameBounds }) {
  const fallback = { x: 0, y: 0, width: 1920, height: 1080 };
  if (!screenApi) return fallback;
  try {
    if (
      initialBounds
      && Number.isFinite(initialBounds.x)
      && Number.isFinite(initialBounds.y)
    ) {
      const target = {
        x: Math.round(initialBounds.x),
        y: Math.round(initialBounds.y),
        width: Math.max(1, Math.round(initialBounds.width || 500)),
        height: Math.max(1, Math.round(initialBounds.height || 248)),
      };
      return screenApi.getDisplayMatching(target)?.workArea || screenApi.getPrimaryDisplay()?.workArea || fallback;
    }
    if (
      gameBounds
      && Number.isFinite(gameBounds.x)
      && Number.isFinite(gameBounds.y)
      && gameBounds.width > 0
      && gameBounds.height > 0
    ) {
      const target = {
        x: Math.round(gameBounds.x),
        y: Math.round(gameBounds.y),
        width: Math.max(1, Math.round(gameBounds.width)),
        height: Math.max(1, Math.round(gameBounds.height)),
      };
      return screenApi.getDisplayMatching(target)?.workArea || screenApi.getPrimaryDisplay()?.workArea || fallback;
    }
    if (mainWindow && typeof mainWindow.isDestroyed === 'function' && !mainWindow.isDestroyed() && typeof mainWindow.getBounds === 'function') {
      const mainBounds = mainWindow.getBounds();
      if (mainBounds && Number.isFinite(mainBounds.x) && Number.isFinite(mainBounds.y) && mainBounds.width > 0 && mainBounds.height > 0) {
        return screenApi.getDisplayMatching(mainBounds)?.workArea || screenApi.getPrimaryDisplay()?.workArea || fallback;
      }
    }
    return screenApi.getPrimaryDisplay()?.workArea || fallback;
  } catch {
    return fallback;
  }
}

function isPointInConnectedDisplays(screenApi, pos) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return false;
  if (Math.abs(pos.x) >= HUD_MAX_ABS_COORD || Math.abs(pos.y) >= HUD_MAX_ABS_COORD) return false;
  if (!screenApi || typeof screenApi.getAllDisplays !== 'function') return true;
  try {
    const displays = screenApi.getAllDisplays();
    if (!Array.isArray(displays) || displays.length === 0) return true;
    const margin = 48;
    return displays.some((display) => {
      const rect = display?.workArea || display?.bounds;
      if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !(rect.width > 0) || !(rect.height > 0)) {
        return false;
      }
      return (
        pos.x >= rect.x - margin
        && pos.x <= rect.x + rect.width + margin
        && pos.y >= rect.y - margin
        && pos.y <= rect.y + rect.height + margin
      );
    });
  } catch {
    return true;
  }
}

function getDisplayIdForRect(screenApi, rect) {
  if (!screenApi || typeof screenApi.getDisplayMatching !== 'function' || !rect) return null;
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return null;
  try {
    const d = screenApi.getDisplayMatching({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.round(rect.width || 1)),
      height: Math.max(1, Math.round(rect.height || 1)),
    });
    return d && d.id !== undefined ? d.id : null;
  } catch {
    return null;
  }
}

function resolveTargetDisplayId({ screenApi, mainWindow, gameBounds }) {
  if (!screenApi) return null;
  if (
    gameBounds
    && Number.isFinite(gameBounds.x)
    && Number.isFinite(gameBounds.y)
    && gameBounds.width > 0
    && gameBounds.height > 0
  ) {
    const gameDisplayId = getDisplayIdForRect(screenApi, gameBounds);
    if (gameDisplayId !== null) return gameDisplayId;
  }
  try {
    if (
      mainWindow
      && typeof mainWindow.isDestroyed === 'function'
      && !mainWindow.isDestroyed()
      && typeof mainWindow.getBounds === 'function'
      && !(typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized())
    ) {
      const mainBounds = mainWindow.getBounds();
      if (
        mainBounds
        && Number.isFinite(mainBounds.x)
        && Number.isFinite(mainBounds.y)
        && Math.abs(mainBounds.x) < HUD_MAX_ABS_COORD
        && Math.abs(mainBounds.y) < HUD_MAX_ABS_COORD
        && mainBounds.width > 0
        && mainBounds.height > 0
      ) {
        const mainDisplayId = getDisplayIdForRect(screenApi, mainBounds);
        if (mainDisplayId !== null) return mainDisplayId;
      }
    }
    const primary = screenApi.getPrimaryDisplay?.();
    return primary && primary.id !== undefined ? primary.id : null;
  } catch {
    return null;
  }
}

function installHudOverlay({ app, mainWindow, ipcMain, globalShortcut, product, onExpandDrawer, onCloseWhileCollapsed, onCompanionPrefsChange, onAction, onRenderProcessGone, getGameBounds, createPeekWatcher, Window = BrowserWindow, screenApi, prefsPersistDebounceMs, now }) {
  const resolvedScreen = screenApi || screen;
  const nowFn = typeof now === 'function' ? now : Date.now;
  let hudWindow = null;
  const closingHudSenders = new WeakSet();
  let userAnchorPosition = null;
  let programmedPosition = null;
  let programmedAt = 0;
  let settingBounds = false;
  let lastClosedAt = 0;
  const resolvedPrefsDebounceMs = typeof prefsPersistDebounceMs === 'number'
    ? prefsPersistDebounceMs
    : (app && typeof app.on === 'function' ? DEFAULT_HUD_PREFS_DEBOUNCE_MS : 0);
  let persistPrefsTimer = null;
  let prefsDirty = false;
  let prefsWriteVersion = 0;
  let lastFlushedVersion = 0;
  let persistChain = Promise.resolve();

  function setHudBounds(bounds) {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    programmedPosition = { x: bounds.x, y: bounds.y };
    programmedAt = nowFn();
    settingBounds = true;
    try {
      hudWindow.setBounds(bounds);
      if (typeof hudWindow.getBounds === 'function') {
        const after = hudWindow.getBounds();
        if (
          after
          && Number.isFinite(after.x)
          && Number.isFinite(after.y)
          && (
            Math.abs(after.x - bounds.x) >= 2
            || Math.abs(after.y - bounds.y) >= 2
            || (Number.isFinite(after.width) && Math.abs(after.width - bounds.width) >= 2)
            || (Number.isFinite(after.height) && Math.abs(after.height - bounds.height) >= 2)
          )
        ) {
          hudWindow.setBounds(bounds);
        }
        const settled = hudWindow.getBounds();
        if (settled && Number.isFinite(settled.x) && Number.isFinite(settled.y)) {
          programmedPosition = { x: settled.x, y: settled.y };
        }
      }
    } finally {
      settingBounds = false;
    }
  }
  let readyShowTimer = null;
  let hudWindowReady = false;
  let crashReloadTimer = null;
  let tempHideFailsafeTimer = null;
  let peekWatcher = null;
  let registeredCollapseShortcut = null;
  let tempHidden = false;
  let disposed = false;
  const prefsPath = app && typeof app.getPath === 'function'
    ? path.join(app.getPath('userData'), 'hud-prefs.json')
    : null;
  const currentPrefs = readPersistedHudPrefs(prefsPath);
  const primaryWorkArea = (() => {
    try {
      return resolvedScreen.getPrimaryDisplay()?.workArea || { x: 0, y: 0, width: 1920, height: 1080 };
    } catch {
      return { x: 0, y: 0, width: 1920, height: 1080 };
    }
  })();
  const initialScale = normalizeHudScale(currentPrefs.scale) || defaultHudScaleForWorkArea(primaryWorkArea);
  const initialCollapsed = Boolean(currentPrefs.collapsed);
  const initialCollapseShortcut = normalizeCollapseShortcut(currentPrefs.collapseShortcut) || HUD_COLLAPSE_SHORTCUT_DEFAULTS[0];
  const initialPeekKey = normalizePeekKey(currentPrefs.peekKey) || 'off';
  const initialDock = normalizeHudDock(currentPrefs.dock) || 'center';
  const initialLeftMode = normalizeHudLeftMode(currentPrefs.leftMode) || 'auto';
  const initialLeftStyle = normalizeHudLeftStyle(currentPrefs.leftStyle) || 'minimal';
  const initialAlphaIndex = normalizeHudAlphaIndex(currentPrefs.alphaIndex) ?? 0;
  userAnchorPosition = normalizeHudUserPosition(currentPrefs.userPosition);
  const peekFactory = typeof createPeekWatcher === 'function' ? createPeekWatcher : createWin32PeekWatcher;
  const resolveSafeGpu = () => isSafeGpuMode({ argv: process.argv, commandLine: app?.commandLine });

  let state = {
    open: false,
    locked: false,
    collapsed: initialCollapsed,
    peeking: false,
    scale: initialScale,
    dock: initialDock,
    leftMode: initialLeftMode,
    leftStyle: initialLeftStyle,
    alphaIndex: initialAlphaIndex,
    shortcut: 'Ctrl+Shift+F10',
    shortcutAvailable: false,
    collapseShortcut: initialCollapseShortcut,
    collapseShortcutAvailable: false,
    peekKey: initialPeekKey,
    canFocusMain: true,
    safeGpu: resolveSafeGpu(),
    status: 'starting',
    clientSource: 'none',
    drawerCollapsed: false,
    report: null,
    guide: {
      round: 1,
      selectedCompId: '',
      compTitle: '',
      paceTip: '',
      suggestedOperators: [],
      bannedCovenants: [],
      bannedOperators: [],
    },
  };

  function flushPersistedPrefs() {
    if (persistPrefsTimer) {
      clearTimeout(persistPrefsTimer);
      persistPrefsTimer = null;
    }
    if (!prefsDirty && lastFlushedVersion >= prefsWriteVersion) return;
    prefsDirty = false;
    lastFlushedVersion = prefsWriteVersion;
    writePersistedHudPrefs(prefsPath, currentPrefs);
  }

  function persistPrefs(patch) {
    Object.assign(currentPrefs, patch);
    prefsDirty = true;
    prefsWriteVersion += 1;
    if (persistPrefsTimer) {
      clearTimeout(persistPrefsTimer);
      persistPrefsTimer = null;
    }
    if (resolvedPrefsDebounceMs <= 0) {
      flushPersistedPrefs();
      return;
    }
    const targetVersion = prefsWriteVersion;
    persistPrefsTimer = setTimeout(() => {
      persistPrefsTimer = null;
      if (!prefsDirty || targetVersion < prefsWriteVersion) return;
      prefsDirty = false;
      const snapshot = { ...currentPrefs };
      persistChain = persistChain.then(async () => {
        if (disposed || targetVersion < prefsWriteVersion || lastFlushedVersion >= targetVersion) return;
        await writePersistedHudPrefsAsync(prefsPath, snapshot);
        if (targetVersion > lastFlushedVersion) {
          lastFlushedVersion = targetVersion;
        }
      }).catch(() => {});
    }, resolvedPrefsDebounceMs);
    persistPrefsTimer.unref?.();
  }

  const onBeforeQuit = () => {
    flushPersistedPrefs();
  };
  app?.on?.('before-quit', onBeforeQuit);

  function isEffectivelyCollapsed(targetState = state) {
    return Boolean(targetState.collapsed && !targetState.peeking);
  }

  function stopPeekWatcher() {
    if (peekWatcher) {
      try { peekWatcher.stop(); } catch {}
      peekWatcher = null;
    }
  }

  function syncPeekWatcher() {
    const shouldWatch = Boolean(
      !disposed
      && !tempHidden
      && state.open
      && state.collapsed
      && state.peekKey !== 'off'
      && hudWindow
      && !hudWindow.isDestroyed(),
    );
    if (!shouldWatch) {
      stopPeekWatcher();
      return;
    }
    if (peekWatcher) return;
    peekWatcher = peekFactory(state.peekKey, (active) => {
      if (disposed || !state.open || !state.collapsed) return;
      setPeeking(active);
    });
  }

  function resolveTargetGameBounds() {
    if (typeof getGameBounds !== 'function') return null;
    try {
      const rect = getGameBounds();
      if (rect && Number.isFinite(rect.x) && Number.isFinite(rect.y) && rect.width > 0 && rect.height > 0) {
        return rect;
      }
    } catch {
      // ignore bounds query errors
    }
    return null;
  }

  function applyAnchoredSize() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const target = getEffectiveHudDimensions();
    const prev = hudWindow.getBounds();
    const workArea = userAnchorPosition
      ? resolveHudDisplayWorkArea({ screenApi: resolvedScreen, mainWindow, initialBounds: prev })
      : resolveHudDisplayWorkArea({ screenApi: resolvedScreen, mainWindow, gameBounds: resolveTargetGameBounds(), initialBounds: null });
    const nextBounds = userAnchorPosition
      ? computeAnchoredHudBounds({ ...prev, ...userAnchorPosition }, target, workArea)
      : computeDockedHudBounds(state.dock, target, workArea);
    if (
      nextBounds.x !== prev.x
      || nextBounds.y !== prev.y
      || nextBounds.width !== prev.width
      || nextBounds.height !== prev.height
    ) {
      setHudBounds(nextBounds);
    }
  }

  function isTrustedSender(event) {
    const sender = event.sender;
    const frame = event.senderFrame;
    if (!frame || !frame.url.startsWith('prts://app/')) return false;
    if (!mainWindow.isDestroyed() && sender === mainWindow.webContents && frame === mainWindow.webContents.mainFrame) {
      return true;
    }
    if (hudWindow && !hudWindow.isDestroyed() && sender === hudWindow.webContents && frame === hudWindow.webContents.mainFrame) {
      return true;
    }
    return false;
  }

  function broadcast() {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hud-overlay-state', { ...state, report: null });
    }
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('hud-overlay-state', state);
    }
    return state;
  }

  let appliedLocked = null;
  let appliedForward = null;
  let autoPassthrough = false;
  let autoPassthroughForward = true;
  let dynamicContentHeight = null;
  let dynamicContentWidth = null;
  let dynamicRibbonSizing = false;

  function syncWindowLockFlags() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const effectiveIgnore = Boolean(state.locked || (!state.safeGpu && autoPassthrough));
    // Windows 上 setIgnoreMouseEvents(true, { forward: true }) 会在 Electron 主线程挂载全局 WH_MOUSE_LL 钩子，
    // 导致主线程短暂繁忙时全系统鼠标周期性微卡。HUD 2.0（dynamicRibbonSizing）与手动锁定均只需纯 WS_EX_TRANSPARENT，
    // 严禁挂载 WH_MOUSE_LL；仅旧版非锁定悬浮留白穿透且显式请求 forward 时才启用转发。
    const needsForward = Boolean(
      effectiveIgnore && !state.locked && autoPassthrough && autoPassthroughForward && !dynamicRibbonSizing,
    );
    if (appliedLocked !== effectiveIgnore || appliedForward !== needsForward) {
      if (effectiveIgnore && needsForward) {
        hudWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        hudWindow.setIgnoreMouseEvents(effectiveIgnore);
      }
      hudWindow.setFocusable(!effectiveIgnore);
      appliedLocked = effectiveIgnore;
      appliedForward = needsForward;
    }
  }

  function applyLockState(locked) {
    state = { ...state, locked: Boolean(locked) };
    syncWindowLockFlags();
    return broadcast();
  }

  function setPassthrough(input) {
    if (disposed) return { ok: false, passthrough: false, locked: state.locked };
    const rawFlag = input && typeof input === 'object' ? input.passthrough : input;
    const nextPassthrough = Boolean(rawFlag) && !state.safeGpu;
    const nextForward = input && typeof input === 'object' && typeof input.forward === 'boolean'
      ? input.forward
      : !dynamicRibbonSizing;
    if (autoPassthrough !== nextPassthrough || autoPassthroughForward !== nextForward) {
      autoPassthrough = nextPassthrough;
      autoPassthroughForward = nextForward;
      syncWindowLockFlags();
    }
    return { ok: true, passthrough: autoPassthrough, locked: state.locked };
  }

  function getEffectiveHudDimensions() {
    const collapsed = isEffectivelyCollapsed();
    const base = getHudDimensions(state.scale, collapsed);
    if (dynamicRibbonSizing && Number.isFinite(dynamicContentHeight) && dynamicContentHeight > 0) {
      const w = Number.isFinite(dynamicContentWidth) && dynamicContentWidth > 0
        ? Math.max(HUD_RIBBON_MIN_WIDTH, Math.min(HUD_RIBBON_MAX_WIDTH, Math.ceil(dynamicContentWidth)))
        : base.width;
      const h = Math.max(HUD_RIBBON_MIN_HEIGHT, Math.min(HUD_RIBBON_MAX_HEIGHT, Math.ceil(dynamicContentHeight)));
      return { width: w, height: h };
    }
    if (state.safeGpu) return base;
    if (collapsed || !Number.isFinite(dynamicContentHeight) || dynamicContentHeight <= 0) {
      return base;
    }
    const clampedH = Math.max(HUD_COLLAPSED_HEIGHT, Math.min(base.height, Math.ceil(dynamicContentHeight)));
    return { width: base.width, height: clampedH };
  }

  function setContentHeight(rawHeight) {
    if (disposed) return { ok: false, height: null };
    if (rawHeight && typeof rawHeight === 'object') {
      const hVal = rawHeight.height;
      const wVal = rawHeight.width;
      if (hVal === null || hVal === undefined) {
        dynamicContentHeight = null;
        dynamicContentWidth = null;
        dynamicRibbonSizing = false;
      } else {
        const numH = Number(hVal);
        if (!Number.isFinite(numH) || numH <= 0) {
          return { ok: false, height: dynamicContentHeight, width: dynamicContentWidth };
        }
        dynamicRibbonSizing = true;
        dynamicContentHeight = Math.max(HUD_RIBBON_MIN_HEIGHT, Math.min(HUD_RIBBON_MAX_HEIGHT, Math.ceil(numH)));
        if (wVal === null) {
          dynamicContentWidth = null;
        } else if (wVal !== undefined) {
          const numW = Number(wVal);
          if (Number.isFinite(numW) && numW > 0) {
            dynamicContentWidth = Math.max(HUD_RIBBON_MIN_WIDTH, Math.min(HUD_RIBBON_MAX_WIDTH, Math.ceil(numW)));
          }
        }
      }
      applyAnchoredSize();
      if (appliedForward) syncWindowLockFlags();
      return { ok: true, height: dynamicContentHeight, width: dynamicContentWidth };
    }
    dynamicRibbonSizing = false;
    dynamicContentWidth = null;
    if (rawHeight === null || rawHeight === undefined) {
      dynamicContentHeight = null;
    } else {
      const num = Number(rawHeight);
      if (!Number.isFinite(num) || num <= 0) return { ok: false, height: dynamicContentHeight };
      const maxH = HUD_SCALES[normalizeHudScale(state.scale) || 'md'].height;
      dynamicContentHeight = Math.max(HUD_COLLAPSED_HEIGHT, Math.min(maxH, Math.ceil(num)));
    }
    applyAnchoredSize();
    return { ok: true, height: dynamicContentHeight };
  }

  function getScaleBounds() {
    return getHudDimensions(state.scale, isEffectivelyCollapsed());
  }

  function clearReadyShowTimer() {
    if (readyShowTimer) {
      clearTimeout(readyShowTimer);
      readyShowTimer = null;
    }
  }

  function clearCrashReloadTimer() {
    if (crashReloadTimer) {
      clearTimeout(crashReloadTimer);
      crashReloadTimer = null;
    }
  }

  function clearTempHideFailsafeTimer() {
    if (tempHideFailsafeTimer) {
      clearTimeout(tempHideFailsafeTimer);
      tempHideFailsafeTimer = null;
    }
  }

  function clampCurrentHudWindowToSafeWorkArea() {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    try {
      const current = hudWindow.getBounds();
      const validCurrent = current
        && Number.isFinite(current.x)
        && Number.isFinite(current.y)
        && isPointInConnectedDisplays(resolvedScreen, current);
      const workArea = validCurrent
        ? resolveHudDisplayWorkArea({ screenApi: resolvedScreen, mainWindow, initialBounds: current })
        : resolveHudDisplayWorkArea({ screenApi: resolvedScreen, mainWindow, gameBounds: resolveTargetGameBounds(), initialBounds: null });
      const targetSize = getEffectiveHudDimensions();
      const clamped = validCurrent
        ? clampHudBoundsToWorkArea(current, workArea)
        : computeDockedHudBounds(state.dock, targetSize, workArea);
      if (
        !validCurrent
        || clamped.x !== current.x
        || clamped.y !== current.y
        || clamped.width !== current.width
        || clamped.height !== current.height
      ) {
        if (!validCurrent) {
          userAnchorPosition = null;
          persistPrefs({ userPosition: null });
        }
        setHudBounds(clamped);
      }
    } catch {
      // ignore bounds query errors
    }
  }

  function assertHudTopmost(win = hudWindow) {
    if (!win || win.isDestroyed()) return;
    try {
      win.setAlwaysOnTop(true, HUD_ALWAYS_ON_TOP_LEVEL);
    } catch {
      // ignore always-on-top errors
    }
    try {
      win.moveTop?.();
    } catch {
      // ignore z-order errors
    }
  }

  function revealHudWindow() {
    clearReadyShowTimer();
    if (disposed || tempHidden || !hudWindow || hudWindow.isDestroyed() || !state.open) return;
    hudWindowReady = true;
    clampCurrentHudWindowToSafeWorkArea();
    const wasVisible = hudWindow.isVisible();
    if (!wasVisible) {
      assertHudTopmost(hudWindow);
      hudWindow.showInactive();
      syncWindowLockFlags();
      try {
        hudWindow.moveTop?.();
      } catch {
        // ignore z-order errors
      }
    } else {
      syncWindowLockFlags();
      assertHudTopmost(hudWindow);
    }
  }

  function reassertTopmost({ ensureVisible = false } = {}) {
    if (disposed || tempHidden || !state.open || !hudWindow || hudWindow.isDestroyed()) return false;
    clampCurrentHudWindowToSafeWorkArea();
    if (ensureVisible && hudWindowReady && !hudWindow.isVisible()) {
      clearReadyShowTimer();
      assertHudTopmost(hudWindow);
      try {
        hudWindow.showInactive();
      } catch {
        // ignore show errors
      }
      syncWindowLockFlags();
      try {
        hudWindow.moveTop?.();
      } catch {
        // ignore z-order errors
      }
      return true;
    }
    if (hudWindow.isVisible()) {
      assertHudTopmost(hudWindow);
      return true;
    }
    return false;
  }

  function sanitizeSavedAnchorForOpen() {
    if (!userAnchorPosition) return null;
    if (!isPointInConnectedDisplays(resolvedScreen, userAnchorPosition)) {
      userAnchorPosition = null;
      persistPrefs({ userPosition: null });
      return null;
    }
    if (resolvedScreen && typeof resolvedScreen.getAllDisplays === 'function') {
      const savedDisplayId = getDisplayIdForRect(resolvedScreen, { ...userAnchorPosition, width: 1, height: 1 });
      const targetDisplayId = resolveTargetDisplayId({
        screenApi: resolvedScreen,
        mainWindow,
        gameBounds: resolveTargetGameBounds(),
      });
      if (savedDisplayId !== null && targetDisplayId !== null && savedDisplayId !== targetDisplayId) {
        userAnchorPosition = null;
        persistPrefs({ userPosition: null });
        return null;
      }
    }
    return userAnchorPosition;
  }

  function ensureHudWindow(initialBounds) {
    if (hudWindow && !hudWindow.isDestroyed()) return hudWindow;
    const hasExplicitPos = Boolean(
      initialBounds
      && Number.isFinite(initialBounds.x)
      && Number.isFinite(initialBounds.y),
    );
    const savedPos = !hasExplicitPos ? sanitizeSavedAnchorForOpen() : null;
    const posSeed = hasExplicitPos
      ? { x: Math.round(initialBounds.x), y: Math.round(initialBounds.y) }
      : savedPos;
    const workArea = resolveHudDisplayWorkArea({
      screenApi: resolvedScreen,
      mainWindow,
      initialBounds: posSeed ? { ...posSeed, width: 1, height: 1 } : null,
      gameBounds: posSeed ? null : resolveTargetGameBounds(),
    });
    const preset = getScaleBounds();
    const width = Number.isFinite(initialBounds?.width) && initialBounds.width > 0 ? Math.round(initialBounds.width) : preset.width;
    const height = Number.isFinite(initialBounds?.height) && initialBounds.height > 0 ? Math.round(initialBounds.height) : preset.height;
    const clampedInitial = posSeed
      ? clampHudBoundsToWorkArea({ x: posSeed.x, y: posSeed.y, width, height }, workArea)
      : computeDockedHudBounds(state.dock, { width, height }, workArea);
    const safeGpu = resolveSafeGpu();
    const noSandbox = safeGpu || isNoSandboxMode({ argv: process.argv, commandLine: app?.commandLine });
    if (state.safeGpu !== safeGpu) {
      state = { ...state, safeGpu };
    }

    const win = new Window({
      title: `${product.shortName || 'PRTS'} 微缩遥测条`,
      x: clampedInitial.x,
      y: clampedInitial.y,
      width: clampedInitial.width,
      height: clampedInitial.height,
      minWidth: HUD_RIBBON_MIN_WIDTH,
      minHeight: HUD_RIBBON_MIN_HEIGHT,
      maxWidth: HUD_RIBBON_MAX_WIDTH,
      maxHeight: 520,
      frame: false,
      transparent: !safeGpu,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: safeGpu ? '#0b0e14' : '#00000000',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        additionalArguments: [`--prts-mode=${product.mode}`],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: !safeGpu && !noSandbox,
      },
    });
    hudWindow = win;
    hudWindowReady = false;
    userAnchorPosition = posSeed ? { x: clampedInitial.x, y: clampedInitial.y } : null;
    programmedPosition = { x: clampedInitial.x, y: clampedInitial.y };
    programmedAt = nowFn();
    win.on('moved', () => {
      if (settingBounds || hudWindow !== win || win.isDestroyed()) return;
      const { x, y } = win.getBounds();
      if (!normalizeHudUserPosition({ x, y })) return;
      if (programmedPosition) {
        const dx = Math.abs(programmedPosition.x - x);
        const dy = Math.abs(programmedPosition.y - y);
        if (dx === 0 && dy === 0) return;
        if (nowFn() - programmedAt <= HUD_PROGRAMMED_MOVE_GRACE_MS && dx <= 6 && dy <= 6) return;
      }
      programmedPosition = null;
      userAnchorPosition = { x, y };
      persistPrefs({ userPosition: { x, y } });
    });
    win.setMenu(null);
    win.setAlwaysOnTop(true, HUD_ALWAYS_ON_TOP_LEVEL);
    if (process.platform === 'win32' && typeof win.hookWindowMessage === 'function') {
      try {
        // WM_NCLBUTTONDBLCLK (0x00A3): 双击整条拖拽区直接切换折叠/展开（仅旧版非 HUD 2.0 丝带模式）
        win.hookWindowMessage(0x00A3, () => {
          if (!disposed && hudWindow === win && state.open && !state.locked && !dynamicRibbonSizing) {
            setCollapsed(!state.collapsed);
          }
        });
      } catch {
        // ignore unsupported hook
      }
    }
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      // ignore unsupported workspace flag
    }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('prts://app/')) event.preventDefault();
    });
    let hudCrashRecoveries = 0;
    win.webContents.on('render-process-gone', (_event, details) => {
      if (hudWindow !== win || win.isDestroyed() || details?.reason === 'clean-exit') return;
      try { onRenderProcessGone?.({ ...(details || {}), recoveryAttempt: hudCrashRecoveries + 1 }); } catch {}
      if (hudCrashRecoveries < 2) {
        hudCrashRecoveries += 1;
        hudWindowReady = false;
        clearCrashReloadTimer();
        crashReloadTimer = setTimeout(() => {
          crashReloadTimer = null;
          if (!disposed && hudWindow === win && !win.isDestroyed()) {
            win.loadURL('prts://app/?hud=1');
            clearReadyShowTimer();
            readyShowTimer = setTimeout(() => {
              if (hudWindow === win) revealHudWindow();
            }, 900);
          }
        }, 300);
        crashReloadTimer.unref?.();
      } else {
        setOpen(false);
      }
    });
    win.on('closed', () => {
      if (hudWindow !== win) return;
      clearReadyShowTimer();
      clearCrashReloadTimer();
      clearTempHideFailsafeTimer();
      stopPeekWatcher();
      hudWindow = null;
      hudWindowReady = false;
      tempHidden = false;
      autoPassthrough = false;
      autoPassthroughForward = true;
      dynamicContentHeight = null;
      dynamicContentWidth = null;
      dynamicRibbonSizing = false;
      appliedLocked = null;
      appliedForward = null;
      if (!disposed) {
        state = { ...state, open: false, locked: false, peeking: false, drawerCollapsed: false };
        broadcast();
      }
    });
    win.once('ready-to-show', () => {
      if (hudWindow !== win) return;
      hudWindowReady = true;
      revealHudWindow();
    });
    win.webContents.on('did-finish-load', () => {
      if (hudWindow !== win || win.isDestroyed()) return;
      hudCrashRecoveries = 0;
      hudWindowReady = true;
      if (state.open) {
        win.webContents.send('hud-overlay-state', state);
        if (!win.isVisible()) {
          revealHudWindow();
        }
      }
    });
    clearReadyShowTimer();
    readyShowTimer = setTimeout(() => {
      if (hudWindow === win) {
        hudWindowReady = true;
        revealHudWindow();
      }
    }, 900);
    win.loadURL('prts://app/?hud=1');
    return win;
  }

  function resetToDockedOnTargetDisplay() {
    userAnchorPosition = null;
    persistPrefs({ userPosition: null });
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const workArea = resolveHudDisplayWorkArea({
      screenApi: resolvedScreen,
      mainWindow,
      gameBounds: resolveTargetGameBounds(),
      initialBounds: null,
    });
    const target = getEffectiveHudDimensions();
    const docked = computeDockedHudBounds(state.dock, target, workArea);
    setHudBounds(docked);
  }

  function setOpen(flag, options = {}) {
    if (disposed) return state;
    const nextOpen = Boolean(flag);
    if (nextOpen) {
      const existed = Boolean(hudWindow && !hudWindow.isDestroyed());
      const rapidReopen = !existed && lastClosedAt > 0 && (nowFn() - lastClosedAt) <= HUD_RAPID_TOGGLE_RECALL_MS;
      const forceRecall = Boolean(options?.recall) || rapidReopen;
      tempHidden = false;
      clearTempHideFailsafeTimer();
      if (forceRecall) {
        userAnchorPosition = null;
        persistPrefs({ userPosition: null });
      }
      state = { ...state, open: true, peeking: false };
      ensureHudWindow();
      if (existed) {
        if (forceRecall) {
          resetToDockedOnTargetDisplay();
        }
        revealHudWindow();
      }
      syncPeekWatcher();
      return broadcast();
    }
    const wasDrawerCollapsed = state.drawerCollapsed;
    lastClosedAt = nowFn();
    tempHidden = false;
    clearTempHideFailsafeTimer();
    clearReadyShowTimer();
    clearCrashReloadTimer();
    stopPeekWatcher();
    const prevWin = hudWindow;
    if (prevWin && !prevWin.isDestroyed() && prevWin.webContents) {
      closingHudSenders.add(prevWin.webContents);
    }
    hudWindow = null;
    hudWindowReady = false;
    if (prevWin && !prevWin.isDestroyed()) {
      prevWin.close();
    }
    autoPassthrough = false;
    autoPassthroughForward = true;
    dynamicContentHeight = null;
    dynamicContentWidth = null;
    dynamicRibbonSizing = false;
    appliedLocked = null;
    appliedForward = null;
    state = { ...state, open: false, locked: false, peeking: false, drawerCollapsed: false };
    if (wasDrawerCollapsed) onCloseWhileCollapsed?.();
    return broadcast();
  }

  function recall() {
    if (disposed) return state;
    return setOpen(true, { recall: true });
  }

  function openAtBounds(bounds, { drawerCollapsed } = {}) {
    if (disposed) return state;
    const existed = Boolean(hudWindow && !hudWindow.isDestroyed());
    tempHidden = false;
    clearTempHideFailsafeTimer();
    state = {
      ...state,
      open: true,
      peeking: false,
      ...(drawerCollapsed !== undefined ? { drawerCollapsed: Boolean(drawerCollapsed) } : {}),
    };
    const win = ensureHudWindow(bounds);
    if (
      win
      && !win.isDestroyed()
      && bounds
      && Number.isFinite(bounds.x)
      && Number.isFinite(bounds.y)
    ) {
      const preset = getScaleBounds();
      const width = Number.isFinite(bounds.width) && bounds.width > 0 ? Math.round(bounds.width) : preset.width;
      let height = Number.isFinite(bounds.height) && bounds.height > 0 ? Math.round(bounds.height) : preset.height;
      if (isEffectivelyCollapsed()) {
        height = HUD_COLLAPSED_HEIGHT;
      } else if ((dynamicRibbonSizing || !state.safeGpu) && Number.isFinite(dynamicContentHeight) && dynamicContentHeight > 0) {
        height = getEffectiveHudDimensions().height;
      }
      const workArea = resolveHudDisplayWorkArea({ screenApi: resolvedScreen, mainWindow, initialBounds: bounds });
      const clamped = clampHudBoundsToWorkArea({ x: Math.round(bounds.x), y: Math.round(bounds.y), width, height }, workArea);
      userAnchorPosition = { x: clamped.x, y: clamped.y };
      setHudBounds(clamped);
      if (existed || win.isVisible()) {
        revealHudWindow();
      }
    }
    syncPeekWatcher();
    return broadcast();
  }

  function setCollapsed(flag) {
    if (disposed) return state;
    const nextCollapsed = Boolean(flag);
    state = { ...state, collapsed: nextCollapsed, peeking: false };
    persistPrefs({ collapsed: nextCollapsed });
    applyAnchoredSize();
    syncPeekWatcher();
    return broadcast();
  }

  function setPeeking(flag) {
    if (disposed) return state;
    const nextPeeking = Boolean(flag) && state.collapsed;
    if (state.peeking === nextPeeking) return state;
    state = { ...state, peeking: nextPeeking };
    applyAnchoredSize();
    return broadcast();
  }

  function registerCollapseShortcut(preferred) {
    if (!globalShortcut) return false;
    if (registeredCollapseShortcut) {
      try { globalShortcut.unregister(registeredCollapseShortcut); } catch {}
      registeredCollapseShortcut = null;
    }
    const candidates = [preferred, ...HUD_COLLAPSE_SHORTCUT_DEFAULTS].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
    for (const candidate of candidates) {
      try {
        const ok = globalShortcut.register(candidate, () => {
          if (!state.open) return;
          setCollapsed(!state.collapsed);
        });
        if (ok) {
          registeredCollapseShortcut = candidate;
          state = { ...state, collapseShortcut: candidate, collapseShortcutAvailable: true };
          return true;
        }
      } catch {
        // try next fallback shortcut
      }
    }
    state = { ...state, collapseShortcut: preferred || HUD_COLLAPSE_SHORTCUT_DEFAULTS[0], collapseShortcutAvailable: false };
    return false;
  }

  function setCollapseShortcut(nextShortcut) {
    if (disposed) return state;
    const normalized = normalizeCollapseShortcut(nextShortcut);
    if (!normalized) return state;
    if (globalShortcut) {
      registerCollapseShortcut(normalized);
    } else {
      state = { ...state, collapseShortcut: normalized, collapseShortcutAvailable: false };
    }
    persistPrefs({ collapseShortcut: state.collapseShortcut });
    return broadcast();
  }

  function setPeekKey(nextKey) {
    if (disposed) return state;
    const normalized = normalizePeekKey(nextKey);
    if (!normalized) return state;
    state = { ...state, peekKey: normalized, peeking: normalized === 'off' ? false : state.peeking };
    persistPrefs({ peekKey: normalized });
    stopPeekWatcher();
    applyAnchoredSize();
    syncPeekWatcher();
    return broadcast();
  }

  function setScale(nextScale) {
    if (disposed) return state;
    const normalized = normalizeHudScale(nextScale);
    if (!normalized) return state;
    if (normalized !== state.scale) {
      dynamicContentHeight = null;
      dynamicContentWidth = null;
      dynamicRibbonSizing = false;
    }
    state = { ...state, scale: normalized };
    persistPrefs({ scale: normalized });
    applyAnchoredSize();
    return broadcast();
  }

  function setDock(nextDock) {
    if (disposed) return state;
    const normalized = normalizeHudDock(nextDock);
    if (!normalized) return state;
    userAnchorPosition = null;
    state = { ...state, dock: normalized };
    persistPrefs({ dock: normalized, userPosition: null });
    applyAnchoredSize();
    return broadcast();
  }

  function setCompanionPrefs(patch) {
    if (disposed || !patch || typeof patch !== 'object') return state;
    const persistPatch = {};
    const statePatch = {};
    if (patch.leftMode !== undefined) {
      const normalizedMode = normalizeHudLeftMode(patch.leftMode);
      if (normalizedMode) {
        statePatch.leftMode = normalizedMode;
        persistPatch.leftMode = normalizedMode;
      }
    }
    if (patch.leftStyle !== undefined) {
      const normalizedStyle = normalizeHudLeftStyle(patch.leftStyle);
      if (normalizedStyle) {
        statePatch.leftStyle = normalizedStyle;
        persistPatch.leftStyle = normalizedStyle;
      }
    }
    if (patch.alphaIndex !== undefined) {
      const normalizedAlpha = normalizeHudAlphaIndex(patch.alphaIndex);
      if (normalizedAlpha !== null) {
        statePatch.alphaIndex = normalizedAlpha;
        persistPatch.alphaIndex = normalizedAlpha;
      }
    }
    if (Object.keys(statePatch).length === 0) return state;
    state = { ...state, ...statePatch };
    persistPrefs(persistPatch);
    if (typeof onCompanionPrefsChange === 'function') {
      try {
        onCompanionPrefsChange({
          leftMode: state.leftMode,
          leftStyle: state.leftStyle,
          alphaIndex: state.alphaIndex,
        });
      } catch {
        // ignore listener error
      }
    }
    return broadcast();
  }

  function dispatchAction(rawAction) {
    if (disposed || !rawAction || typeof rawAction !== 'object' || typeof rawAction.type !== 'string') {
      return { ok: false };
    }
    let clean = null;
    if (rawAction.type === 'select-comp') {
      clean = {
        type: 'select-comp',
        compId: typeof rawAction.compId === 'string' ? rawAction.compId.trim().slice(0, 120) : '',
      };
    } else if (rawAction.type === 'set-round') {
      const r = Math.trunc(Number(rawAction.round));
      if (!Number.isFinite(r) || r < 1 || r > 15) return { ok: false };
      clean = { type: 'set-round', round: r };
    } else if (rawAction.type === 'scan-covenant') {
      clean = { type: 'scan-covenant' };
    } else if (rawAction.type === 'toggle-shop-frame') {
      clean = {
        type: 'toggle-shop-frame',
        ...(typeof rawAction.enabled === 'boolean' ? { enabled: rawAction.enabled } : {}),
      };
    } else if (rawAction.type === 'new-match') {
      clean = { type: 'new-match' };
    } else {
      return { ok: false };
    }
    if (typeof onAction === 'function') {
      try { onAction(clean); } catch {}
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('hud-overlay-action', clean); } catch {}
    }
    return { ok: true };
  }

  function setTemporarilyHidden(flag) {
    if (disposed) return false;
    const nextHidden = Boolean(flag);
    if (nextHidden) {
      if (hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
        tempHidden = true;
        stopPeekWatcher();
        hudWindow.hide();
        clearTempHideFailsafeTimer();
        tempHideFailsafeTimer = setTimeout(() => {
          tempHideFailsafeTimer = null;
          if (!disposed && tempHidden) {
            setTemporarilyHidden(false);
          }
        }, HUD_TEMP_HIDE_FAILSAFE_MS);
        tempHideFailsafeTimer.unref?.();
        return true;
      }
      return false;
    }
    clearTempHideFailsafeTimer();
    if (!tempHidden) return false;
    tempHidden = false;
    if (state.open && hudWindow && !hudWindow.isDestroyed()) {
      revealHudWindow();
      syncPeekWatcher();
      return true;
    }
    return false;
  }

  const onDisplayChanged = () => {
    if (disposed || !state.open || tempHidden || !hudWindow || hudWindow.isDestroyed()) return;
    clampCurrentHudWindowToSafeWorkArea();
    if (hudWindow.isVisible()) {
      assertHudTopmost(hudWindow);
    }
  };
  const screenEvents = ['display-metrics-changed', 'display-added', 'display-removed'];
  for (const ev of screenEvents) {
    try { resolvedScreen?.on?.(ev, onDisplayChanged); } catch {}
  }

  function setDrawerCollapsed(flag) {
    if (disposed) return state;
    state = { ...state, drawerCollapsed: Boolean(flag) };
    return broadcast();
  }

  function updateBattleFeed(feed) {
    if (!feed || disposed) return;
    state = {
      ...state,
      status: feed.status || state.status,
      clientSource: feed.clientSource !== undefined ? feed.clientSource : state.clientSource,
      report: feed.report !== undefined ? feed.report : state.report,
    };
    if (state.open) broadcast();
  }

  function updateGuideContext(guidePatch) {
    if (!guidePatch || typeof guidePatch !== 'object') return state;
    const round = Number.isInteger(guidePatch.round) && guidePatch.round >= 1 && guidePatch.round <= 15
      ? guidePatch.round
      : state.guide.round;
    const selectedCompId = typeof guidePatch.selectedCompId === 'string'
      ? guidePatch.selectedCompId.trim().slice(0, 120)
      : state.guide.selectedCompId;
    const compTitle = typeof guidePatch.compTitle === 'string' ? guidePatch.compTitle.slice(0, 120) : state.guide.compTitle;
    const paceTip = typeof guidePatch.paceTip === 'string' ? guidePatch.paceTip.slice(0, 800) : state.guide.paceTip;
    const suggestedOperators = Array.isArray(guidePatch.suggestedOperators)
      ? guidePatch.suggestedOperators
          .filter(x => typeof x === 'string')
          .map(x => x.trim().slice(0, 32))
          .filter(Boolean)
          .slice(0, 16)
      : state.guide.suggestedOperators;
    const bannedCovenants = Array.isArray(guidePatch.bannedCovenants)
      ? guidePatch.bannedCovenants
          .filter(x => typeof x === 'string')
          .map(x => x.trim().slice(0, 32))
          .filter(Boolean)
          .slice(0, 32)
      : state.guide.bannedCovenants;
    const bannedOperators = Array.isArray(guidePatch.bannedOperators)
      ? guidePatch.bannedOperators
          .filter(x => typeof x === 'string')
          .map(x => x.trim().slice(0, 32))
          .filter(Boolean)
          .slice(0, 64)
      : state.guide.bannedOperators;
    state = {
      ...state,
      guide: { round, selectedCompId, compTitle, paceTip, suggestedOperators, bannedCovenants, bannedOperators },
    };
    if (state.open) broadcast();
    return state;
  }

  if (globalShortcut) {
    try {
      const registered = globalShortcut.register(HUD_SHORTCUT, () => {
        if (!state.open) return;
        applyLockState(!state.locked);
      });
      state = { ...state, shortcutAvailable: Boolean(registered) };
    } catch {
      state = { ...state, shortcutAvailable: false };
    }
    registerCollapseShortcut(state.collapseShortcut);
  }

  const hudIpcChannels = [
    'hud-overlay-get',
    'hud-overlay-open',
    'hud-overlay-recall',
    'hud-overlay-lock',
    'hud-overlay-passthrough',
    'hud-overlay-content-height',
    'hud-overlay-collapse',
    'hud-overlay-peek',
    'hud-overlay-collapse-shortcut',
    'hud-overlay-peek-key',
    'hud-overlay-scale',
    'hud-overlay-dock',
    'hud-overlay-companion-prefs',
    'hud-overlay-action',
    'hud-overlay-guide',
    'hud-overlay-expand-drawer',
  ];

  ipcMain.handle('hud-overlay-get', (event) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return state;
  });
  ipcMain.handle('hud-overlay-open', (event, flag) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setOpen(flag);
  });
  ipcMain.handle('hud-overlay-recall', (event) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return recall();
  });
  ipcMain.handle('hud-overlay-lock', (event, locked) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return applyLockState(locked);
  });
  ipcMain.handle('hud-overlay-passthrough', (event, active) => {
    if (!isTrustedSender(event)) {
      if (closingHudSenders.has(event.sender)) return { ok: false, passthrough: false, locked: state.locked };
      throw new Error('Forbidden');
    }
    return setPassthrough(active);
  });
  ipcMain.handle('hud-overlay-content-height', (event, heightPx) => {
    if (!isTrustedSender(event)) {
      if (closingHudSenders.has(event.sender)) return { ok: false, height: null };
      throw new Error('Forbidden');
    }
    return setContentHeight(heightPx);
  });
  ipcMain.handle('hud-overlay-collapse', (event, collapsed) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setCollapsed(collapsed);
  });
  ipcMain.handle('hud-overlay-peek', (event, peeking) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setPeeking(peeking);
  });
  ipcMain.handle('hud-overlay-collapse-shortcut', (event, shortcut) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setCollapseShortcut(shortcut);
  });
  ipcMain.handle('hud-overlay-peek-key', (event, peekKey) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setPeekKey(peekKey);
  });
  ipcMain.handle('hud-overlay-scale', (event, scalePatch) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setScale(scalePatch);
  });
  ipcMain.handle('hud-overlay-dock', (event, dock) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setDock(dock);
  });
  ipcMain.handle('hud-overlay-companion-prefs', (event, patch) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return setCompanionPrefs(patch);
  });
  ipcMain.handle('hud-overlay-action', (event, action) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return dispatchAction(action);
  });
  ipcMain.handle('hud-overlay-guide', (event, guidePatch) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    return updateGuideContext(guidePatch);
  });
  ipcMain.handle('hud-overlay-expand-drawer', (event) => {
    if (!isTrustedSender(event)) throw new Error('Forbidden');
    if (typeof onExpandDrawer === 'function') onExpandDrawer();
    return state;
  });

  return {
    getState: () => state,
    getWindow: () => hudWindow,
    getMediaSourceId: () => (
      hudWindow && !hudWindow.isDestroyed() && typeof hudWindow.getMediaSourceId === 'function'
        ? hudWindow.getMediaSourceId()
        : ''
    ),
    getScaleBounds,
    setOpen,
    recall,
    reassertTopmost,
    setPassthrough,
    setContentHeight,
    setScale,
    setDock,
    setCompanionPrefs,
    dispatchAction,
    setCollapsed,
    setPeeking,
    setCollapseShortcut,
    setPeekKey,
    openAtBounds,
    setDrawerCollapsed,
    setTemporarilyHidden,
    updateBattleFeed,
    updateGuideContext,
    flushPersistedPrefs,
    dispose() {
      disposed = true;
      flushPersistedPrefs();
      try { app?.removeListener?.('before-quit', onBeforeQuit); } catch {}
      for (const ev of screenEvents) {
        try { resolvedScreen?.removeListener?.(ev, onDisplayChanged); } catch {}
      }
      clearReadyShowTimer();
      clearCrashReloadTimer();
      clearTempHideFailsafeTimer();
      stopPeekWatcher();
      try { globalShortcut?.unregister(HUD_SHORTCUT); } catch {}
      if (registeredCollapseShortcut) {
        try { globalShortcut?.unregister(registeredCollapseShortcut); } catch {}
        registeredCollapseShortcut = null;
      }
      if (hudWindow && !hudWindow.isDestroyed()) {
        hudWindow.destroy();
      }
      hudWindow = null;
      hudWindowReady = false;
      for (const ch of hudIpcChannels) {
        try { ipcMain?.removeHandler?.(ch); } catch {}
      }
    },
  };
}

module.exports = {
  HUD_SCALES,
  HUD_ALWAYS_ON_TOP_LEVEL,
  HUD_COLLAPSED_HEIGHT,
  HUD_RIBBON_MIN_WIDTH,
  HUD_RIBBON_MAX_WIDTH,
  HUD_RIBBON_MIN_HEIGHT,
  HUD_RIBBON_MAX_HEIGHT,
  HUD_COLLAPSE_SHORTCUT_DEFAULTS,
  normalizeHudScale,
  normalizeHudDock,
  normalizeHudLeftMode,
  normalizeHudLeftStyle,
  normalizeHudAlphaIndex,
  normalizeHudUserPosition,
  normalizePeekKey,
  normalizeCollapseShortcut,
  defaultHudScaleForWorkArea,
  getHudDimensions,
  clampHudBoundsToWorkArea,
  computeAnchoredHudBounds,
  computeDockedHudBounds,
  isPointInConnectedDisplays,
  resolveHudDisplayWorkArea,
  installHudOverlay,
};
