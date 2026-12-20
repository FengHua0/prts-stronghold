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
const HUD_DISPLAY_SETTLE_MS = 120;
const HUD_LAYOUT_LIMIT = 12;
const HUD_EDGE_MARGIN = 48;
const HUD_TEMP_HIDE_FAILSAFE_MS = 15000;
const HUD_MAX_ABS_COORD = 32768;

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
  const { x, y } = value;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) > HUD_MAX_ABS_COORD || Math.abs(y) > HUD_MAX_ABS_COORD) return null;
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
  const rawX = Number.isFinite(Number(bounds?.x)) && Math.abs(Number(bounds.x)) <= HUD_MAX_ABS_COORD
    ? Number(bounds.x)
    : waX + Math.round((waW - width) / 2);
  const rawY = Number.isFinite(Number(bounds?.y)) && Math.abs(Number(bounds.y)) <= HUD_MAX_ABS_COORD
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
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

async function writePersistedHudPrefsAsync(prefsPath, prefs, isCurrent) {
  if (!prefsPath) return;
  const content = JSON.stringify(prefs, null, 2);
  const tmpPath = `${prefsPath}.${process.pid}.${++asyncHudPrefsSeq}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(prefsPath), { recursive: true });
    await fs.promises.writeFile(tmpPath, content, 'utf8');
    // 退出时可能已同步写入更新的拖动结果，检查与替换之间不能再让出事件循环。
    if (isCurrent()) {
      fs.renameSync(tmpPath, prefsPath);
      return true;
    }
  } catch {
    // 保留未刷盘版本，由退出流程补写。
  }
  await fs.promises.unlink(tmpPath).catch(() => {});
  return false;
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
  if (Math.abs(pos.x) > HUD_MAX_ABS_COORD || Math.abs(pos.y) > HUD_MAX_ABS_COORD) return false;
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

function validRect(rect) {
  return Boolean(normalizeHudUserPosition(rect)) && Number.isFinite(rect.width) && rect.width > 0
    && Number.isFinite(rect.height) && rect.height > 0;
}

function displayForRect(displays, rect) {
  if (!validRect(rect)) return null;
  let best = null;
  let area = 0;
  for (const display of displays) {
    const b = display.bounds;
    const w = Math.min(b.x + b.width, rect.x + rect.width) - Math.max(b.x, rect.x);
    const h = Math.min(b.y + b.height, rect.y + rect.height) - Math.max(b.y, rect.y);
    if (w > 0 && h > 0 && w * h > area) {
      area = w * h;
      best = display;
    }
  }
  return best;
}

function readHudLayout(screenApi, mainWindow, gameBounds) {
  let primary;
  let connected;
  try {
    primary = screenApi?.getPrimaryDisplay?.();
    connected = screenApi?.getAllDisplays?.();
  } catch {
    // 切换显示模式时可能暂时无法枚举屏幕。
  }
  const displays = [];
  for (const d of Array.isArray(connected) ? connected : []) {
    const bounds = validRect(d?.bounds) ? d.bounds : d?.workArea;
    if (!validRect(bounds)) continue;
    const workArea = validRect(d.workArea) ? d.workArea : bounds;
    const scaleFactor = Number.isFinite(d.scaleFactor) && d.scaleFactor > 0 ? d.scaleFactor : 1;
    displays.push({
      displayId: d.id ?? null,
      label: typeof d.label === 'string' ? d.label : '',
      physicalSize: `${Math.round(bounds.width * scaleFactor)}x${Math.round(bounds.height * scaleFactor)}`,
      internal: Boolean(d.internal),
      isPrimary: d.id != null ? d.id === primary?.id : bounds.x === 0 && bounds.y === 0,
      bounds: { ...bounds }, workArea: { ...workArea }, scaleFactor,
    });
  }
  if (!displays.length) {
    const workArea = resolveHudDisplayWorkArea({ screenApi, mainWindow, gameBounds });
    displays.push({
      displayId: null, label: '', physicalSize: `${workArea.width}x${workArea.height}`,
      internal: false, isPrimary: true, bounds: workArea, workArea, scaleFactor: 1,
    });
  }
  // 用相对排列而非 DIP 原点区分左右、上下。缩放或任务栏变化不应拆成新布局。
  const rank = (display, axis) => displays.filter(d => d.bounds[axis] < display.bounds[axis]).length;
  const layoutKey = JSON.stringify(displays.map(d => [
    d.label || d.displayId, d.physicalSize, d.internal, d.isPrimary, rank(d, 'x'), rank(d, 'y'),
  ]).sort());
  return { layoutKey, displays };
}

function matchHudDisplay(displays, placement) {
  if (!placement) return null;
  const exact = displays.find(d => d.displayId != null && d.displayId === placement.displayId);
  if (exact) return exact;
  const panels = displays.filter(d => d.physicalSize === placement.physicalSize && d.internal === placement.internal);
  const distance = d => Math.hypot(d.workArea.x - placement.workArea.x, d.workArea.y - placement.workArea.y);
  panels.sort((a, b) => distance(a) - distance(b));
  return panels.find(d => d.label === placement.label) || panels[0];
}

function captureHudPlacement(display, bounds) {
  const { bounds: _bounds, ...identity } = display;
  const wa = display.workArea;
  const { x, y, width, height } = clampHudBoundsToWorkArea(bounds, wa);
  const fromLeft = x - wa.x;
  const fromTop = y - wa.y;
  const fromRight = wa.width - width - fromLeft;
  const fromBottom = wa.height - height - fromTop;
  return {
    ...identity, x, y, width, height, fromLeft, fromRight, fromTop, fromBottom,
    rx: fromLeft / Math.max(1, wa.width - width),
    ry: fromTop / Math.max(1, wa.height - height),
    anchorX: fromLeft <= HUD_EDGE_MARGIN ? 'left' : fromRight <= HUD_EDGE_MARGIN ? 'right' : 'center',
    anchorY: fromTop <= HUD_EDGE_MARGIN ? 'top' : fromBottom <= HUD_EDGE_MARGIN ? 'bottom' : 'middle',
  };
}

function validHudPlacement(p) {
  return validRect(p) && validRect(p.workArea) && typeof p.physicalSize === 'string'
    && Number.isFinite(p.scaleFactor) && p.scaleFactor > 0 && typeof p.internal === 'boolean'
    && typeof p.isPrimary === 'boolean' && typeof p.label === 'string'
    && [p.rx, p.ry].every(r => Number.isFinite(r) && r >= 0 && r <= 1)
    && [p.fromLeft, p.fromRight].every(n => Number.isFinite(n) && n >= 0 && n <= p.workArea.width)
    && [p.fromTop, p.fromBottom].every(n => Number.isFinite(n) && n >= 0 && n <= p.workArea.height)
    && normalizeHudDock(p.anchorX) && ['top', 'middle', 'bottom'].includes(p.anchorY);
}

function restoreHudPlacement(p, size, wa) {
  // 先按拖动时的参考尺寸映射锚点，再按实时尺寸钳制，避免换屏后每次展开都上下跳。
  const dx = wa.width - p.width;
  const dy = wa.height - p.height;
  const x = wa.width === p.workArea.width || p.anchorX === 'left' ? p.fromLeft
    : p.anchorX === 'right' ? dx - p.fromRight : dx * p.rx;
  const y = wa.height === p.workArea.height || p.anchorY === 'top' ? p.fromTop
    : p.anchorY === 'bottom' ? dy - p.fromBottom : dy * p.ry;
  return computeAnchoredHudBounds({ x: wa.x + x, y: wa.y + y }, size, wa);
}

function installHudOverlay({ app, mainWindow, ipcMain, globalShortcut, product, onExpandDrawer, onCloseWhileCollapsed, onCompanionPrefsChange, onAction, onRenderProcessGone, getGameBounds, createPeekWatcher, Window = BrowserWindow, screenApi, prefsPersistDebounceMs }) {
  const resolvedScreen = screenApi || screen;
  let hudWindow = null;
  const closingHudSenders = new WeakSet();
  let layout = null;
  let activeDisplay = null;
  let activePlacement = null;
  let drawerAnchor = null;
  let displayTimer = null;
  let manualMoveTimer = null;
  let manualMove = false;
  let settingBounds = false;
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
  const initialCollapsed = currentPrefs.collapsed === true;
  const initialCollapseShortcut = normalizeCollapseShortcut(currentPrefs.collapseShortcut) || HUD_COLLAPSE_SHORTCUT_DEFAULTS[0];
  const initialPeekKey = normalizePeekKey(currentPrefs.peekKey) || 'off';
  const initialDock = normalizeHudDock(currentPrefs.dock) || 'center';
  const initialLeftMode = normalizeHudLeftMode(currentPrefs.leftMode) || 'auto';
  const initialLeftStyle = normalizeHudLeftStyle(currentPrefs.leftStyle) || 'minimal';
  const initialAlphaIndex = normalizeHudAlphaIndex(currentPrefs.alphaIndex) ?? 0;
  const savedLayouts = new Map(Object.entries(currentPrefs.placementsByLayout || {})
    .filter(([key, p]) => key.startsWith('[') && (p === null || validHudPlacement(p)))
    .slice(-HUD_LAYOUT_LIMIT));
  let lastUserPlacement = validHudPlacement(currentPrefs.lastUserPlacement) ? currentPrefs.lastUserPlacement : null;
  let legacyPosition = !lastUserPlacement && !savedLayouts.size ? normalizeHudUserPosition(currentPrefs.userPosition) : null;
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
        const saved = await writePersistedHudPrefsAsync(prefsPath, snapshot,
          () => !disposed && targetVersion === prefsWriteVersion && lastFlushedVersion < targetVersion);
        if (saved) lastFlushedVersion = Math.max(lastFlushedVersion, targetVersion);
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
    let watcher;
    watcher = peekFactory(state.peekKey, (active) => {
      if (disposed || tempHidden || !state.open || !state.collapsed || peekWatcher !== watcher) return;
      setPeeking(active);
    });
    peekWatcher = watcher;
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

  function savePlacement(placement) {
    // 显式复位也按布局记忆，避免下次又套用其他布局的最后一次拖动。
    const saved = placement && { ...placement, layoutKey: layout.layoutKey };
    savedLayouts.delete(layout.layoutKey);
    savedLayouts.set(layout.layoutKey, saved);
    if (savedLayouts.size > HUD_LAYOUT_LIMIT) savedLayouts.delete(savedLayouts.keys().next().value);
    legacyPosition = null;
    if (saved || lastUserPlacement?.layoutKey === layout.layoutKey) lastUserPlacement = saved;
    persistPrefs({
      placementsByLayout: Object.fromEntries(savedLayouts),
      lastUserPlacement,
      userPosition: placement ? { x: placement.x, y: placement.y } : null,
      dock: state.dock,
    });
  }

  function refreshPlacement({ reset = false } = {}) {
    clearDisplayTimer();
    const gameBounds = resolveTargetGameBounds();
    const next = readHudLayout(resolvedScreen, mainWindow, gameBounds);
    const sameLayout = layout?.layoutKey === next.layoutKey;
    layout = next;
    const { displays, layoutKey } = layout;
    if (reset) {
      clearManualMove();
      drawerAnchor = null;
      activePlacement = null;
      savePlacement(null);
    }
    if (!sameLayout) drawerAnchor = null;
    if (legacyPosition && !reset) {
      const display = displayForRect(displays, { ...legacyPosition, width: 1, height: 1 });
      if (display) {
        // 老版没有保存丝带尺寸，不能拿启动时的展开高度永久挤掉底边坐标。
        const wa = display.workArea;
        const size = getEffectiveHudDimensions();
        savePlacement(captureHudPlacement(display, {
          ...legacyPosition,
          width: Math.max(1, Math.min(size.width, wa.x + wa.width - legacyPosition.x)),
          height: Math.max(1, Math.min(size.height, wa.y + wa.height - legacyPosition.y)),
        }));
      }
    }
    const hasSaved = savedLayouts.has(layoutKey);
    if (!sameLayout && hasSaved) activePlacement = savedLayouts.get(layoutKey);
    activeDisplay = matchHudDisplay(displays, activePlacement);
    if (!activeDisplay && !reset) {
      activePlacement = hasSaved ? savedLayouts.get(layoutKey) : lastUserPlacement;
      activeDisplay = matchHudDisplay(displays, activePlacement);
    }
    if (activeDisplay) return;
    activePlacement = null;
    let mainBounds;
    if (!mainWindow?.isDestroyed?.() && !mainWindow?.isMinimized?.()) mainBounds = mainWindow?.getBounds?.();
    activeDisplay = displayForRect(displays, gameBounds) || displayForRect(displays, mainBounds)
      || displays.find(d => d.isPrimary) || displays[0];
  }

  function positionedBounds(target) {
    if (drawerAnchor) {
      const display = displayForRect(layout.displays, drawerAnchor);
      if (display) return computeAnchoredHudBounds(drawerAnchor, target, display.workArea);
    }
    return activePlacement
      ? restoreHudPlacement(activePlacement, target, activeDisplay.workArea)
      : computeDockedHudBounds(state.dock, target, activeDisplay.workArea);
  }

  function applyAnchoredSize(target = getEffectiveHudDimensions()) {
    if (!state.open || tempHidden || manualMove || !hudWindow || hudWindow.isDestroyed()) return;
    const prev = hudWindow.getBounds();
    const nextBounds = positionedBounds(target);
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

  function clearDisplayTimer() {
    if (displayTimer) clearTimeout(displayTimer);
    displayTimer = null;
  }

  function clearManualMove() {
    manualMove = false;
    if (manualMoveTimer) clearTimeout(manualMoveTimer);
    manualMoveTimer = null;
  }

  function scheduleReadyShow(win) {
    clearReadyShowTimer();
    readyShowTimer = setTimeout(() => {
      readyShowTimer = null;
      if (hudWindow === win && state.open && !win.isDestroyed()) revealHudWindow();
    }, 900);
    readyShowTimer.unref?.();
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
    const intended = hudWindow.getBounds();
    applyAnchoredSize(intended);
    const wasVisible = hudWindow.isVisible();
    if (!wasVisible) {
      assertHudTopmost(hudWindow);
      hudWindow.showInactive();
      applyAnchoredSize(intended);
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
    if (!manualMove && !displayTimer) applyAnchoredSize(hudWindow.getBounds());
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

  function ensureHudWindow(clampedInitial) {
    if (hudWindow && !hudWindow.isDestroyed()) return hudWindow;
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
    win.on('will-move', () => {
      // Windows 只有手动拖动才发 will-move。用它配对 moved，避免依赖 DPI 回调的延迟。
      if (!settingBounds && hudWindow === win && state.open && !tempHidden && !displayTimer) {
        manualMove = true;
        if (manualMoveTimer) clearTimeout(manualMoveTimer);
        manualMoveTimer = setTimeout(() => {
          manualMoveTimer = null;
          if (manualMove && hudWindow === win && !win.isDestroyed()) {
            manualMove = false;
            applyAnchoredSize();
          }
        }, 2000);
        manualMoveTimer.unref?.();
      }
    });
    win.on('moved', () => {
      if (!manualMove || settingBounds || hudWindow !== win || win.isDestroyed() || !state.open || tempHidden) return;
      clearManualMove();
      const bounds = win.getBounds();
      if (!validRect(bounds) || displayTimer) return;
      const display = displayForRect(layout.displays, bounds);
      if (!display) return;
      drawerAnchor = null;
      activeDisplay = display;
      activePlacement = captureHudPlacement(display, bounds);
      savePlacement(activePlacement);
      applyAnchoredSize(bounds);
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
        // WM_EXITSIZEMOVE (0x0232): 取消拖动或拖回原位未触发 moved 时及时释放 manualMove 防止尺寸更新锁死
        win.hookWindowMessage(0x0232, () => {
          if (!disposed && hudWindow === win && manualMove) {
            setImmediate(() => {
              if (!disposed && hudWindow === win && manualMove) {
                clearManualMove();
                applyAnchoredSize();
              }
            });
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
      if (disposed || hudWindow !== win || win.isDestroyed() || details?.reason === 'clean-exit') return;
      try { onRenderProcessGone?.({ ...(details || {}), recoveryAttempt: hudCrashRecoveries + 1 }); } catch {}
      clearReadyShowTimer();
      if (state.open && hudCrashRecoveries < 2) {
        hudCrashRecoveries += 1;
        hudWindowReady = false;
        clearCrashReloadTimer();
        crashReloadTimer = setTimeout(() => {
          crashReloadTimer = null;
          if (!disposed && state.open && hudWindow === win && !win.isDestroyed()) {
            scheduleReadyShow(win);
            win.loadURL('prts://app/?hud=1');
          }
        }, 300);
        crashReloadTimer.unref?.();
      } else {
        win.destroy();
      }
    });
    const hudSender = win.webContents;
    win.on('closed', () => {
      if (hudWindow !== win) return;
      closingHudSenders.add(hudSender);
      clearDisplayTimer();
      clearManualMove();
      clearReadyShowTimer();
      clearCrashReloadTimer();
      clearTempHideFailsafeTimer();
      stopPeekWatcher();
      hudWindow = null;
      hudWindowReady = false;
      drawerAnchor = null;
      tempHidden = false;
      autoPassthrough = false;
      autoPassthroughForward = true;
      dynamicContentHeight = null;
      dynamicContentWidth = null;
      dynamicRibbonSizing = false;
      appliedLocked = null;
      appliedForward = null;
      if (!disposed) {
        const restoreDrawer = state.drawerCollapsed;
        state = { ...state, open: false, locked: false, peeking: false, drawerCollapsed: false };
        if (restoreDrawer) onCloseWhileCollapsed?.();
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
    scheduleReadyShow(win);
    win.loadURL('prts://app/?hud=1');
    return win;
  }

  function setOpen(flag, options = {}) {
    if (disposed) return state;
    if (flag) {
      const existed = Boolean(hudWindow && !hudWindow.isDestroyed());
      const alreadyOpen = state.open && existed && !tempHidden;
      if (alreadyOpen && !options.recall && !options.bounds) {
        if (hudWindowReady && !hudWindow.isVisible()) revealHudWindow();
        return state;
      }
      clearManualMove();
      tempHidden = false;
      clearTempHideFailsafeTimer();
      state = {
        ...state, open: true, peeking: false,
        ...(options.drawerCollapsed !== undefined ? { drawerCollapsed: Boolean(options.drawerCollapsed) } : {}),
      };
      if (!alreadyOpen || options.recall) refreshPlacement({ reset: options.recall });
      const target = getEffectiveHudDimensions();
      if (normalizeHudUserPosition(options.bounds)) {
        const bounds = options.bounds;
        const display = displayForRect(layout.displays, { ...target, ...bounds }) || activeDisplay;
        const width = Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : target.width;
        const height = !isEffectivelyCollapsed() && !dynamicContentHeight && Number.isFinite(bounds.height) && bounds.height > 0
          ? bounds.height : target.height;
        drawerAnchor = clampHudBoundsToWorkArea({ x: bounds.x, y: bounds.y, width, height }, display.workArea);
      }
      const initial = drawerAnchor || positionedBounds(target);
      const win = ensureHudWindow(initial);
      if (existed) {
        applyAnchoredSize(initial);
        if (hudWindowReady) revealHudWindow();
        else if (!crashReloadTimer) scheduleReadyShow(win);
      }
      syncPeekWatcher();
      return broadcast();
    }
    if (!state.open) return state;
    const wasDrawerCollapsed = state.drawerCollapsed;
    state = { ...state, open: false, locked: false, peeking: false, drawerCollapsed: false };
    clearManualMove();
    drawerAnchor = null;
    tempHidden = false;
    clearDisplayTimer();
    clearTempHideFailsafeTimer();
    clearReadyShowTimer();
    stopPeekWatcher();
    autoPassthrough = false;
    autoPassthroughForward = true;
    if (!dynamicRibbonSizing) dynamicContentHeight = null;
    if (hudWindow && !hudWindow.isDestroyed()) {
      if (crashReloadTimer) {
        clearCrashReloadTimer();
        hudWindow.destroy();
      } else {
        if (hudWindow.isVisible()) hudWindow.hide();
        syncWindowLockFlags();
      }
    }
    if (wasDrawerCollapsed) onCloseWhileCollapsed?.();
    return broadcast();
  }

  function recall() {
    if (disposed) return state;
    return setOpen(true, { recall: true });
  }

  function openAtBounds(bounds, { drawerCollapsed } = {}) {
    return setOpen(true, { bounds, drawerCollapsed });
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
    state = { ...state, dock: normalized };
    refreshPlacement({ reset: true });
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
      if (state.open && hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
        tempHidden = true;
        clearDisplayTimer();
        clearManualMove();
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
      refreshPlacement();
      applyAnchoredSize();
      revealHudWindow();
      syncPeekWatcher();
      return true;
    }
    return false;
  }

  const onDisplayChanged = () => {
    if (disposed || !state.open || tempHidden || !hudWindow || hudWindow.isDestroyed()) return;
    clearManualMove();
    clearDisplayTimer();
    displayTimer = setTimeout(() => {
      displayTimer = null;
      if (disposed || !state.open || tempHidden || !hudWindow || hudWindow.isDestroyed()) return;
      refreshPlacement();
      applyAnchoredSize();
      if (hudWindow.isVisible()) assertHudTopmost();
    }, HUD_DISPLAY_SETTLE_MS);
    displayTimer.unref?.();
  };
  const screenEvents = ['display-metrics-changed', 'display-added', 'display-removed'];
  for (const ev of screenEvents) {
    try { resolvedScreen?.on?.(ev, onDisplayChanged); } catch {}
  }

  function setDrawerCollapsed(flag) {
    if (disposed) return state;
    state = { ...state, drawerCollapsed: Boolean(flag) };
    if (!flag && drawerAnchor) {
      drawerAnchor = null;
      applyAnchoredSize();
    }
    return broadcast();
  }

  function updateBattleFeed(feed) {
    if (!feed || disposed) return;
    state = {
      ...state,
      status: feed.status || state.status,
      overlaySession: feed.overlaySession,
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
          .slice(0, 160)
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
    if (!state.open) return { ok: false, passthrough: false, locked: state.locked };
    return setPassthrough(active);
  });
  ipcMain.handle('hud-overlay-content-height', (event, heightPx) => {
    if (!isTrustedSender(event)) {
      if (closingHudSenders.has(event.sender)) return { ok: false, height: null };
      throw new Error('Forbidden');
    }
    if (!state.open) return { ok: false, height: null };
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
      if (disposed) return;
      disposed = true;
      state = { ...state, open: false, peeking: false, drawerCollapsed: false };
      flushPersistedPrefs();
      try { app?.removeListener?.('before-quit', onBeforeQuit); } catch {}
      for (const ev of screenEvents) {
        try { resolvedScreen?.removeListener?.(ev, onDisplayChanged); } catch {}
      }
      clearDisplayTimer();
      clearManualMove();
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
