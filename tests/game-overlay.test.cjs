const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DEFAULT_GAME_OVERLAY_SHORTCUT,
  DEFAULT_GAME_OVERLAY_PREFS,
  WATCHER_SCRIPT_FILENAME,
  GAME_OVERLAY_PARTITION,
  PS_VIEWPORT_WATCHER_SCRIPT,
  normalizeOverlayShortcut,
  normalizeSlotOrderMode,
  clampUiScale,
  normalizeGameOverlayPrefs,
  readPersistedGameOverlayPrefs,
  writePersistedGameOverlayPrefs,
  writePersistedGameOverlayPrefsAsync,
  convertPhysicalRectToDip,
  hasVisibleShopPayload,
  hasVisibleCompanionPayload,
  hasVisibleOverlayPayload,
  computeGameOverlayShouldShow,
  isTrustedOverlayUrl,
  createWin32ViewportWatcher,
  installGameOverlay,
} = require('../electron/game-overlay.cjs');
const { installHudOverlay } = require('../electron/hud-overlay.cjs');
const { installCovenantOcr, CORE_COVENANTS, SUB_COVENANTS } = require('../electron/covenant-ocr.cjs');

function createFakeWindowClass({
  autoReady = true,
  mediaSourceId = 'window:88:0',
  simulateCrossDpiDrift = false,
  simulateShowDrift = false,
} = {}) {
  const instances = [];
  class FakeOverlayWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.resizable = Boolean(options.resizable);
      this.bounds = {
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
      };
      this.visible = Boolean(options.show);
      this.destroyed = false;
      this.loadedUrl = '';
      this.calls = [];
      this.sent = [];
      this.zoomFactor = options?.webPreferences?.zoomFactor ?? 1;
      this.zoomLimits = null;
      this._driftPending = false;
      const wc = new EventEmitter();
      wc.mainFrame = { url: 'prts://app/?game-overlay=1' };
      wc.send = (channel, payload) => {
        this.sent.push({ channel, payload });
      };
      wc.setWindowOpenHandler = (fn) => {
        this.windowOpenHandler = fn;
      };
      wc.setZoomFactor = (factor) => {
        this.zoomFactor = factor;
        this.calls.push({ method: 'setZoomFactor', args: [factor] });
      };
      wc.setVisualZoomLevelLimits = (min, max) => {
        this.zoomLimits = [min, max];
        this.calls.push({ method: 'setVisualZoomLevelLimits', args: [min, max] });
      };
      this.webContents = wc;
      instances.push(this);
    }

    isDestroyed() { return this.destroyed; }
    isVisible() { return !this.destroyed && this.visible; }
    getBounds() { return { ...this.bounds }; }
    setResizable(flag) {
      this.calls.push({ method: 'setResizable', args: [flag] });
      this.resizable = Boolean(flag);
    }
    setContentProtection(flag) {
      this.calls.push({ method: 'setContentProtection', args: [flag] });
    }
    setBounds(rect, animate) {
      this.calls.push({ method: 'setBounds', args: [{ ...rect }, animate] });
      if (simulateCrossDpiDrift && !this._driftPending && Math.abs(rect.x - this.bounds.x) >= 1000) {
        // Simulate first cross-display setBounds drifting by 120x68 before second step corrects it
        this._driftPending = true;
        this.bounds = {
          x: rect.x,
          y: rect.y,
          width: rect.width - 120,
          height: rect.height - 68,
        };
        return;
      }
      this._driftPending = false;
      this.bounds = { ...rect };
    }
    setMenu(menu) { this.calls.push({ method: 'setMenu', args: [menu] }); }
    setIgnoreMouseEvents(...args) { this.calls.push({ method: 'setIgnoreMouseEvents', args }); }
    setAlwaysOnTop(...args) { this.calls.push({ method: 'setAlwaysOnTop', args }); }
    setVisibleOnAllWorkspaces(...args) { this.calls.push({ method: 'setVisibleOnAllWorkspaces', args }); }
    show() {
      this.calls.push({ method: 'show', args: [] });
      this.visible = true;
    }
    showInactive() {
      this.calls.push({ method: 'showInactive', args: [] });
      this.visible = true;
      if (simulateShowDrift) {
        this.bounds = { ...this.bounds, width: this.bounds.width - 16, height: this.bounds.height - 9 };
      }
    }
    focus() { this.calls.push({ method: 'focus', args: [] }); }
    moveTop() { this.calls.push({ method: 'moveTop', args: [] }); }
    hide() {
      this.calls.push({ method: 'hide', args: [] });
      this.visible = false;
    }
    loadURL(url) {
      this.loadedUrl = url;
      this.calls.push({ method: 'loadURL', args: [url] });
      if (autoReady) {
        this.emit('ready-to-show');
        this.webContents.emit('did-finish-load');
      }
    }
    getMediaSourceId() { return mediaSourceId; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.visible = false;
      this.calls.push({ method: 'destroy', args: [] });
      this.emit('closed');
    }
  }
  return { FakeOverlayWindow, instances };
}

function createFixture({
  initialPrefs,
  safeGpu = false,
  autoReady = true,
  simulateCrossDpiDrift = false,
  simulateShowDrift = false,
  shortcutAvailable = true,
  shortcutThrows = false,
  screenApi = null,
  withHudWindow = true,
  hudVisible = false,
  withShopCheckWatcher = false,
  readyShowFallbackMs = 50,
  dpiSettleMs = 20,
  prefsPersistDebounceMs = 150,
  shopProtocolFallbackMs,
} = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-game-overlay-'));
  if (initialPrefs) fs.writeFileSync(path.join(tmpDir, 'game-overlay-prefs.json'), JSON.stringify(initialPrefs));
  const appEmitter = new EventEmitter();
  const app = {
    getPath: () => tmpDir,
    commandLine: { hasSwitch: (flag) => safeGpu && flag === 'disable-gpu' },
    on: (evt, fn) => appEmitter.on(evt, fn),
    removeListener: (evt, fn) => appEmitter.removeListener(evt, fn),
    emit: (evt, ...args) => appEmitter.emit(evt, ...args),
  };

  const mainSent = [];
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = {
    isDestroyed: () => false,
    getMediaSourceId: () => 'window:1:0',
    webContents: {
      mainFrame,
      send: (channel, payload) => mainSent.push({ channel, payload }),
    },
  };

  const hudSent = [];
  const hudCalls = [];
  const hudFrame = { url: 'prts://app/?hud=1' };
  let isHudVis = Boolean(hudVisible);
  const hudWindow = withHudWindow
    ? {
        isDestroyed: () => false,
        isVisible: () => isHudVis,
        setVisible: (v) => { isHudVis = Boolean(v); },
        moveTop: () => hudCalls.push({ method: 'moveTop' }),
        webContents: {
          mainFrame: hudFrame,
          send: (channel, payload) => hudSent.push({ channel, payload }),
        },
      }
    : null;

  const handlers = new Map();
  const ipcMain = {
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch),
  };

  const registeredShortcuts = new Map();
  const unregisteredShortcuts = [];
  const globalShortcut = {
    register: (accel, cb) => {
      if (shortcutThrows) throw new Error('register failed');
      if (!shortcutAvailable) return false;
      registeredShortcuts.set(accel, cb);
      return true;
    },
    unregister: (accel) => {
      unregisteredShortcuts.push(accel);
      registeredShortcuts.delete(accel);
    },
  };

  let watcherStarts = 0;
  let watcherStops = 0;
  let watcherOptions = null;
  let emitViewport = null;
  let failWatcher = null;
  const shopConfigWrites = [];
  let shopSeq = 0;
  let lastShopCfg = { checkShopUi: false, checkCompanionUi: false, uiScale: 100, totalSlots: 5, preferredClient: 'none' };
  const createViewportWatcher = (opts) => {
    watcherStarts += 1;
    watcherOptions = opts;
    emitViewport = opts.onUpdate;
    failWatcher = opts.onFailed;
    const w = {
      stop() { watcherStops += 1; },
    };
    if (withShopCheckWatcher) {
      w.setShopCheckConfig = ({
        checkShopUi = false,
        checkCompanionUi = false,
        uiScale = 100,
        totalSlots = 5,
        preferredClient = 'none',
        forceSeqBump = false,
      } = {}) => {
        const next = {
          checkShopUi: Boolean(checkShopUi),
          checkCompanionUi: Boolean(checkCompanionUi),
          uiScale,
          totalSlots,
          preferredClient,
        };
        const changed = next.checkShopUi !== lastShopCfg.checkShopUi
          || next.checkCompanionUi !== lastShopCfg.checkCompanionUi
          || next.uiScale !== lastShopCfg.uiScale
          || next.totalSlots !== lastShopCfg.totalSlots
          || next.preferredClient !== lastShopCfg.preferredClient;
        if (!changed && !forceSeqBump) return { changed: false, seq: shopSeq };
        lastShopCfg = next;
        shopSeq += 1;
        shopConfigWrites.push({ ...next, seq: shopSeq });
        return { changed: true, seq: shopSeq };
      };
    }
    return w;
  };

  const { FakeOverlayWindow, instances } = createFakeWindowClass({
    autoReady,
    simulateCrossDpiDrift,
    simulateShowDrift,
  });
  const overlay = installGameOverlay({
    app,
    mainWindow,
    ipcMain,
    globalShortcut,
    screen: screenApi || {
      screenToDipRect: (_win, rect) => ({ ...rect }),
    },
    product: { shortName: 'PRTS', mode: 'full' },
    getHudWindow: () => hudWindow,
    createViewportWatcher,
    Window: FakeOverlayWindow,
    readyShowFallbackMs,
    dpiSettleMs,
    prefsPersistDebounceMs,
    ...(shopProtocolFallbackMs !== undefined ? { shopProtocolFallbackMs } : {}),
  });

  const invoke = (channel, arg, senderObj = mainWindow.webContents) => {
    const fn = handlers.get(channel);
    assert.ok(fn, `handler ${channel} should exist`);
    return fn({ sender: senderObj, senderFrame: senderObj.mainFrame }, arg);
  };

  const cleanup = () => {
    overlay.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };

  return {
    tmpDir,
    app,
    mainWindow,
    mainSent,
    hudWindow,
    hudSent,
    hudCalls,
    handlers,
    registeredShortcuts,
    unregisteredShortcuts,
    instances,
    overlay,
    invoke,
    emitViewport: (ev) => emitViewport?.(ev),
    triggerWatcherFailure: (info) => failWatcher?.(info),
    shopConfigWrites,
    getWatcherStats: () => ({ starts: watcherStarts, stops: watcherStops, options: watcherOptions }),
    cleanup,
  };
}

test('prefs normalization clamps uiScale to 90..100, validates flags/shortcut/slotOrderMode, and persists to disk', () => {
  assert.equal(DEFAULT_GAME_OVERLAY_SHORTCUT, 'Alt+S');
  assert.deepEqual(DEFAULT_GAME_OVERLAY_PREFS, {
    enabled: true,
    shortcut: 'Alt+S',
    uiScale: 100,
    autoTriple: true,
    autoTrackBoardNonGold: true,
    stopOnGold: true,
    showSubtag: true,
    suggestUpgrade: true,
    slotOrderMode: 'auto',
    companionPositionLocked: false,
    shopPositionLocked: false,
    shopProtocolPriority: true,
    keepVisibleWhenUnfocused: true,
  });

  assert.equal(clampUiScale(50), 90);
  assert.equal(clampUiScale(89.4), 90);
  assert.equal(clampUiScale(94.6), 95);
  assert.equal(clampUiScale(135), 100);
  assert.equal(clampUiScale('92'), 92);
  assert.equal(clampUiScale(NaN, 96), 96);
  assert.equal(clampUiScale('', 97), 97);
  assert.equal(clampUiScale(null, 98), 98);
  assert.equal(clampUiScale(true, 99), 99);

  assert.equal(normalizeOverlayShortcut('Alt+Shift+S'), 'Alt+Shift+S');
  assert.equal(normalizeOverlayShortcut('  '), null);
  assert.equal(normalizeOverlayShortcut('Alt+Space bar'), null);
  assert.equal(normalizeSlotOrderMode('RTL'), 'rtl');
  assert.equal(normalizeSlotOrderMode('left-to-right'), 'left-to-right');
  assert.equal(normalizeSlotOrderMode('bogus-mode'), null);

  const normalized = normalizeGameOverlayPrefs({
    enabled: false,
    uiScale: 72,
    autoTriple: false,
    stopOnGold: false,
    showSubtag: false,
    suggestUpgrade: false,
    slotOrderMode: 'rtl',
    shortcut: 'F9',
    unknownField: 'ignored',
  });
  assert.deepEqual(normalized, {
    enabled: false,
    shortcut: 'F9',
    uiScale: 90,
    autoTriple: false,
    autoTrackBoardNonGold: true,
    stopOnGold: false,
    showSubtag: false,
    suggestUpgrade: false,
    slotOrderMode: 'rtl',
    companionPositionLocked: false,
    shopPositionLocked: false,
    shopProtocolPriority: true,
    keepVisibleWhenUnfocused: true,
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-overlay-prefs-'));
  const prefsPath = path.join(tmpDir, 'game-overlay-prefs.json');
  try {
    assert.deepEqual(readPersistedGameOverlayPrefs(prefsPath), DEFAULT_GAME_OVERLAY_PREFS);
    assert.equal(writePersistedGameOverlayPrefs(prefsPath, { uiScale: 120, autoTriple: false, shortcut: 'Alt+G' }), true);
    const loaded = readPersistedGameOverlayPrefs(prefsPath);
    assert.equal(loaded.uiScale, 100);
    assert.equal(loaded.autoTriple, false);
    assert.equal(loaded.shortcut, 'Alt+G');
    assert.equal(loaded.enabled, true);

    fs.writeFileSync(prefsPath, '{not valid json', 'utf8');
    assert.deepEqual(readPersistedGameOverlayPrefs(prefsPath), DEFAULT_GAME_OVERLAY_PREFS);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installGameOverlay debounces disk writes on rapid updatePrefs, flushes on dispose, and reloads on next startup', async () => {
  const f1 = createFixture({ prefsPersistDebounceMs: 60 });
  const prefsPath = path.join(f1.tmpDir, 'game-overlay-prefs.json');
  try {
    // Rapid updates update in-memory state immediately without writing synchronously every tick
    f1.invoke('game-overlay-prefs', { uiScale: 96 });
    const updated = f1.invoke('game-overlay-prefs', {
      enabled: true,
      uiScale: 84,
      autoTriple: false,
      autoTrackBoardNonGold: false,
      stopOnGold: false,
      showSubtag: false,
      suggestUpgrade: false,
      slotOrderMode: 'reverse',
      shortcut: 'Alt+O',
    });
    assert.equal(updated.uiScale, 90);
    assert.equal(updated.autoTriple, false);
    assert.equal(updated.prefs.autoTrackBoardNonGold, false);
    assert.equal(updated.stopOnGold, false);
    assert.equal(updated.showSubtag, false);
    assert.equal(updated.suggestUpgrade, false);
    assert.equal(updated.slotOrderMode, 'reverse');
    assert.equal(updated.shortcut, 'Alt+O');
    assert.equal(updated.shortcutAvailable, true);
    assert.ok(f1.unregisteredShortcuts.includes('Alt+S'));
    assert.ok(f1.registeredShortcuts.has('Alt+O'));

    // Disk write is debounced (not immediately created on tick 0)
    assert.equal(fs.existsSync(prefsPath), false);

    // Wait past debounce interval -> flushed automatically to disk (tolerate parallel NTFS write/rename jitter)
    const flushDeadline = Date.now() + 800;
    while (!fs.existsSync(prefsPath) && Date.now() < flushDeadline) {
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    const savedOnDisk = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    assert.equal(savedOnDisk.uiScale, 90);
    assert.equal(savedOnDisk.slotOrderMode, 'reverse');
    assert.equal(savedOnDisk.shortcut, 'Alt+O');

    // Another update right before dispose() must flush synchronously on dispose()
    f1.invoke('game-overlay-prefs', { uiScale: 95 });
  } finally {
    f1.overlay.dispose();
  }

  const flushedOnDispose = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
  assert.equal(flushedOnDispose.uiScale, 95);

  // Reload from same userData dir
  const handlers = new Map();
  const reloaded = installGameOverlay({
    app: { getPath: () => f1.tmpDir, commandLine: { hasSwitch: () => false } },
    mainWindow: f1.mainWindow,
    ipcMain: { handle: (c, fn) => handlers.set(c, fn), removeHandler: (c) => handlers.delete(c) },
    globalShortcut: null,
    createViewportWatcher: () => ({ stop() {} }),
  });
  try {
    const state = reloaded.getState();
    assert.equal(state.uiScale, 95);
    assert.equal(state.autoTriple, false);
    assert.equal(state.autoTrackBoardNonGold, false);
    assert.equal(state.slotOrderMode, 'reverse');
    assert.equal(state.shortcut, 'Alt+O');
  } finally {
    reloaded.dispose();
    fs.rmSync(f1.tmpDir, { recursive: true, force: true });
  }
});

test('safeGpuMode hard-disables overlay window creation, shortcut registration, and viewport watcher', () => {
  const f = createFixture({ safeGpu: true });
  try {
    const state = f.overlay.getState();
    assert.equal(state.available, false);
    assert.equal(state.reason, 'safe-gpu');
    assert.equal(state.safeGpu, true);
    assert.equal(state.visible, false);
    assert.equal(f.getWatcherStats().starts, 0);
    assert.equal(f.registeredShortcuts.size, 0);

    // Even with viewport + active payload + calibration, window is NEVER created
    f.overlay.handleViewportUpdate({
      client: 'pc',
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      foreground: true,
      occluded: false,
      dragging: false,
    });
    f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
    const calState = startSession(f);
    assert.equal(calState.available, false);
    assert.equal(calState.reason, 'safe-gpu');
    assert.equal(calState.pickTarget, null);
    assert.equal(calState.visible, false);
    assert.equal(f.instances.length, 0);
    assert.equal(f.overlay.getWindow(), null);
  } finally {
    f.cleanup();
  }
});

test('convertPhysicalRectToDip converts via screen.screenToDipRect and safely falls back when unavailable', () => {
  const scaledScreen = {
    screenToDipRect: (win, rect) => {
      assert.equal(win, null);
      return {
        x: rect.x / 1.5,
        y: rect.y / 1.5,
        width: rect.width / 1.5,
        height: rect.height / 1.5,
      };
    },
  };
  assert.deepEqual(
    convertPhysicalRectToDip({ x: 150, y: 75, width: 2880, height: 1620 }, scaledScreen),
    { x: 100, y: 50, width: 1920, height: 1080 },
  );
  // Negative secondary monitor coordinates
  assert.deepEqual(
    convertPhysicalRectToDip({ x: -2880, y: 0, width: 2880, height: 1620 }, scaledScreen),
    { x: -1920, y: 0, width: 1920, height: 1080 },
  );
  // Fallback when screenToDipRect unavailable or throws
  assert.deepEqual(
    convertPhysicalRectToDip({ x: 10.4, y: 20.6, width: 1280, height: 720 }, null),
    { x: 10, y: 21, width: 1280, height: 720 },
  );
  assert.deepEqual(
    convertPhysicalRectToDip({ x: 10, y: 20, width: 1280, height: 720 }, {
      screenToDipRect: () => { throw new Error('no display'); },
    }),
    { x: 10, y: 20, width: 1280, height: 720 },
  );
  assert.equal(convertPhysicalRectToDip({ x: 0, y: 0, width: 0, height: 720 }, scaledScreen), null);
  assert.equal(convertPhysicalRectToDip(null, scaledScreen), null);
});

test('visibility truth table, lazy BrowserWindow creation, click-through flags, bounds sync, and persistent calibration', () => {
  const f = createFixture({
    screenApi: {
      screenToDipRect: (_win, rect) => ({
        x: Math.round(rect.x / 1.25),
        y: Math.round(rect.y / 1.25),
        width: Math.round(rect.width / 1.25),
        height: Math.round(rect.height / 1.25),
      }),
    },
  });
  try {
    // Pure truth-table checks
    const validVp = { client: 'pc', dipRect: { x: 0, y: 0, width: 1920, height: 1080 }, foreground: true, prtsFocused: false, occluded: false, prtsOccluded: false };
    assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: validVp, hasVisibleContent: false }), false);
    assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: validVp, hasVisibleContent: true }), true);
    assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: { ...validVp, occluded: true }, hasVisibleContent: true }), false);
    assert.equal(computeGameOverlayShouldShow({ viewport: { ...validVp, occluded: true }, picking: true }), false);
    assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: { ...validVp, prtsOccluded: true }, hasVisibleContent: true }), false);
    assert.equal(computeGameOverlayShouldShow({ viewport: { ...validVp, prtsOccluded: true, foreground: false, prtsFocused: true }, picking: true }), false);
    assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: { ...validVp, foreground: false }, hasVisibleContent: true }), false);
    assert.equal(computeGameOverlayShouldShow({ viewport: { ...validVp, foreground: false, prtsFocused: true }, picking: true }), true);
    assert.equal(computeGameOverlayShouldShow({ enabled: false, viewport: validVp, hasVisibleContent: true }), false);
    assert.equal(computeGameOverlayShouldShow({ enabled: false, viewport: validVp, picking: true }), true);
    assert.equal(computeGameOverlayShouldShow({ viewport: null, picking: true }), false);

    // Payload visibility detection
    assert.equal(hasVisibleOverlayPayload(null), false);
    assert.equal(hasVisibleOverlayPayload({}), false);
    assert.equal(hasVisibleOverlayPayload({ shop: { slots: [] }, board: { markers: [] } }), false);
    assert.equal(hasVisibleOverlayPayload({ shop: { visible: false, slots: [{ id: 1 }] } }), false);
    assert.equal(hasVisibleOverlayPayload({ shop: { slots: [{ slotIndex: 0 }] } }), true);
    assert.equal(hasVisibleOverlayPayload({ board: { markers: [{ row: 1, col: 2 }] } }), true);

    // 1. Valid viewport arrives with NO active payload -> lazy window NOT created yet!
    f.emitViewport({
      client: 'mumu',
      x: 250,
      y: 125,
      width: 2000,
      height: 1125,
      foreground: true,
      prtsFocused: false,
      occluded: false,
      dragging: false,
    });
    assert.equal(f.instances.length, 0);
    assert.equal(f.overlay.getState().clientSource, 'mumu');
    assert.equal(f.overlay.getState().viewportWidth, 1600);
    assert.equal(f.overlay.getState().viewportHeight, 900);
    assert.equal(f.overlay.getState().visible, false);

    // 2. Active shop payload arrives -> lazy-creates window and shows via showInactive() (never show()/focus())!
    f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0, tier: 'core' }] } });
    assert.equal(f.instances.length, 1);
    const win = f.instances[0];
    assert.equal(win.loadedUrl, 'prts://app/?game-overlay=1');
    assert.equal(win.options.frame, false);
    assert.equal(win.options.thickFrame, false);
    assert.equal(win.options.transparent, true);
    assert.equal(win.options.focusable, false);
    assert.equal(win.options.resizable, true);
    assert.equal(win.options.movable, false);
    assert.equal(win.options.minimizable, false);
    assert.equal(win.options.maximizable, false);
    assert.equal(win.options.fullscreenable, false);
    assert.equal(win.options.closable, false);
    assert.equal(win.options.skipTaskbar, true);
    assert.equal(win.options.hasShadow, false);
    assert.equal(win.options.show, false);
    assert.equal(win.options.backgroundColor, '#00000000');
    assert.equal(win.options.webPreferences.partition, GAME_OVERLAY_PARTITION);
    assert.equal(win.options.webPreferences.zoomFactor, 1.0);
    assert.equal(win.options.webPreferences.contextIsolation, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.backgroundThrottling, false);
    // MUST NEVER call setContentProtection(true) or toggle setResizable
    assert.equal(win.calls.some(c => c.method === 'setContentProtection'), false);
    assert.equal(win.calls.some(c => c.method === 'setResizable'), false);
    // Zoom locked to 1.0 and re-locked on zoom-changed
    assert.equal(win.zoomFactor, 1.0);
    assert.deepEqual(win.zoomLimits, [1, 1]);
    win.zoomFactor = 1.5;
    win.webContents.emit('zoom-changed');
    assert.equal(win.zoomFactor, 1.0);
    assert.deepEqual(win.bounds, { x: 200, y: 100, width: 1600, height: 900 });
    assert.equal(win.isVisible(), true);
    assert.equal(f.overlay.getState().visible, true);

    // Strictly setIgnoreMouseEvents(true) with NO forward:true!
    const ignoreCalls = win.calls.filter(c => c.method === 'setIgnoreMouseEvents');
    assert.ok(ignoreCalls.length >= 1);
    for (const call of ignoreCalls) {
      assert.deepEqual(call.args, [true]);
    }
    assert.equal(win.calls.some(c => c.method === 'show' || c.method === 'focus'), false);
    assert.ok(win.calls.some(c => c.method === 'showInactive'));
    assert.ok(win.calls.some(c => c.method === 'setAlwaysOnTop' && c.args[0] === true && c.args[1] === 'screen-saver'));

    // Payload push envelope carries viewport, prefs, dragging and session state
    const lastPush = win.sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1);
    assert.ok(lastPush);
    assert.equal(lastPush.payload.clientSource, 'mumu');
    assert.equal(lastPush.payload.viewportWidth, 1600);
    assert.equal(lastPush.payload.viewportHeight, 900);
    assert.equal(lastPush.payload.dragging, false);
    assert.equal(lastPush.payload.pickTarget, null);
    assert.equal(lastPush.payload.payload.shop.slots.length, 1);

    // 3. Occluded -> immediately hides!
    f.emitViewport({
      client: 'mumu',
      x: 250,
      y: 125,
      width: 2000,
      height: 1125,
      foreground: true,
      prtsFocused: false,
      occluded: true,
      dragging: false,
    });
    assert.equal(win.isVisible(), false);
    assert.equal(f.overlay.getState().visible, false);

    // 4. Unoccluded + moved + dragging -> repositions via setBounds(..., false), shows via showInactive, pushes dragging: true
    f.emitViewport({
      client: 'mumu',
      x: 375,
      y: 250,
      width: 2000,
      height: 1125,
      foreground: true,
      prtsFocused: false,
      occluded: false,
      dragging: true,
    });
    assert.equal(win.isVisible(), true);
    assert.deepEqual(win.bounds, { x: 300, y: 200, width: 1600, height: 900 });
    assert.ok(win.calls.some(c => c.method === 'setBounds' && c.args[0].x === 300 && c.args[1] === false));
    const dragPush = win.sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1);
    assert.equal(dragPush.payload.dragging, true);

    // 5. Dual-monitor default (keepVisibleWhenUnfocused=true): losing focus while unobstructed keeps overlay visible;
    // disabling keepVisibleWhenUnfocused hides immediately on unfocus!
    f.emitViewport({
      client: 'mumu',
      x: 375,
      y: 250,
      width: 2000,
      height: 1125,
      foreground: false,
      prtsFocused: false,
      occluded: false,
      dragging: false,
    });
    assert.equal(win.isVisible(), true);
    f.invoke('game-overlay-prefs', { keepVisibleWhenUnfocused: false });
    assert.equal(win.isVisible(), false);
    f.invoke('game-overlay-prefs', { keepVisibleWhenUnfocused: true });
    assert.equal(win.isVisible(), true);

    // 6. Focus moves to PRTS -> visible; then back to Game -> re-asserts setAlwaysOnTop(true, 'screen-saver')
    f.emitViewport({
      client: 'mumu',
      x: 375,
      y: 250,
      width: 2000,
      height: 1125,
      foreground: true,
      prtsFocused: true,
      occluded: false,
      dragging: false,
    });
    assert.equal(win.isVisible(), true);
    const onTopBefore = win.calls.filter(c => c.method === 'setAlwaysOnTop').length;
    f.emitViewport({
      client: 'mumu',
      x: 375,
      y: 250,
      width: 2000,
      height: 1125,
      foreground: true,
      prtsFocused: false,
      occluded: false,
      dragging: false,
    });
    assert.ok(win.calls.filter(c => c.method === 'setAlwaysOnTop').length > onTopBefore);

    // 7. An explicit session works even with an empty payload.
    f.invoke('game-overlay-payload', { shop: { slots: [] }, board: null });
    assert.equal(win.isVisible(), false);
    f.emitViewport({
      client: 'mumu',
      x: 375,
      y: 250,
      width: 2000,
      height: 1125,
      foreground: false,
      prtsFocused: true,
      occluded: false,
      dragging: false,
    });
    const calOn = startSession(f);
    assert.equal(calOn.pickTarget, 'shop');
    assert.equal(calOn.calibrationPending, true);
    assert.equal(ignoresMouse(win), true);
    assert.equal(sendDraft(f, calOn.pickId).calibrationPending, false);
    assert.equal(win.isVisible(), true);
    assert.equal(cancelSession(f, calOn.pickId).pickTarget, null);
    assert.equal(ignoresMouse(win), true);
    assert.equal(win.isVisible(), false);

    // 8. Board payload shows overlay, then client:'none' hides it
    f.emitViewport({
      client: 'ldplayer',
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
      foreground: true,
      prtsFocused: false,
      occluded: false,
      dragging: false,
    });
    f.invoke('game-overlay-payload', { board: { markers: [{ row: 2, col: 3 }] } });
    assert.equal(win.isVisible(), true);
    f.emitViewport({ client: 'none', x: 0, y: 0, width: 0, height: 0, foreground: false, occluded: false, dragging: false });
    assert.equal(win.isVisible(), false);
    assert.equal(f.overlay.getState().clientSource, 'none');
  } finally {
    f.cleanup();
  }
});

test('global shortcut toggles enabled across mainWindow/hudWindow/overlayWindow, handles conflict non-blockingly, and validates senders', () => {
  const f = createFixture();
  try {
    assert.ok(f.registeredShortcuts.has('Alt+S'));
    assert.equal(f.overlay.getState().shortcutAvailable, true);

    // Bring up overlay window so all 3 windows exist
    f.emitViewport({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, occluded: false, dragging: false });
    f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
    const win = f.instances[0];
    assert.equal(win.isVisible(), true);

    f.mainSent.length = 0;
    f.hudSent.length = 0;
    win.sent.length = 0;

    // Trigger Alt+S -> toggles enabled to false and broadcasts to all 3 windows
    f.registeredShortcuts.get('Alt+S')();
    assert.equal(f.overlay.getState().enabled, false);
    assert.equal(win.isVisible(), false);
    assert.equal(f.mainSent.filter(m => m.channel === 'game-overlay-state').at(-1).payload.enabled, false);
    assert.equal(f.hudSent.filter(m => m.channel === 'game-overlay-state').at(-1).payload.enabled, false);
    assert.equal(win.sent.filter(m => m.channel === 'game-overlay-state').at(-1).payload.enabled, false);

    // Trigger Alt+S again -> toggles enabled back to true and shows overlay
    f.registeredShortcuts.get('Alt+S')();
    assert.equal(f.overlay.getState().enabled, true);
    assert.equal(win.isVisible(), true);

    // Trusted sender checks: prts://app/ and dev localhost allowed, untrusted URL rejected
    assert.equal(isTrustedOverlayUrl('prts://app/?game-overlay=1'), true);
    assert.equal(isTrustedOverlayUrl('http://localhost:5173/?game-overlay=1'), true);
    assert.equal(isTrustedOverlayUrl('http://127.0.0.1:4173/'), true);
    assert.equal(isTrustedOverlayUrl('https://evil.example/'), false);

    assert.throws(
      () => f.handlers.get('game-overlay-get')({
        sender: { mainFrame: { url: 'https://evil.example/' } },
        senderFrame: { url: 'https://evil.example/' },
      }),
      /Forbidden/,
    );
    // Overlay window itself is trusted and gets latest payload pushed on getState
    win.sent.length = 0;
    const fromOverlay = f.invoke('game-overlay-get', undefined, win.webContents);
    assert.equal(fromOverlay.enabled, true);
    assert.ok(win.sent.some(m => m.channel === 'game-overlay-payload-push'));

    // will-quit stops watcher and unregisters shortcut cleanly
    f.app.emit('will-quit');
    assert.equal(f.getWatcherStats().stops, 1);
    assert.equal(f.registeredShortcuts.size, 0);
  } finally {
    f.cleanup();
  }

  // Shortcut already taken (returns false or throws) must not block
  for (const opts of [{ shortcutAvailable: false }, { shortcutThrows: true }]) {
    const taken = createFixture(opts);
    try {
      assert.equal(taken.overlay.getState().shortcut, 'Alt+S');
      assert.equal(taken.overlay.getState().shortcutAvailable, false);
      assert.equal(taken.overlay.getState().available, true);
    } finally {
      taken.cleanup();
    }
  }
});

function createDarkBgra(width, height) {
  const bgra = Buffer.alloc(width * height * 4, 0);
  for (let i = 0; i < width * height; i++) {
    bgra[i * 4] = 24;
    bgra[i * 4 + 1] = 22;
    bgra[i * 4 + 2] = 18;
    bgra[i * 4 + 3] = 255;
  }
  return bgra;
}

function paintBadge(bgra, width, height, cx, cy, r, isBanned) {
  const paintCircle = (rad, b, g, red) => {
    for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(height - 1, Math.ceil(cy + rad)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(width - 1, Math.ceil(cx + rad)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) {
          const off = (y * width + x) * 4;
          bgra[off] = b;
          bgra[off + 1] = g;
          bgra[off + 2] = red;
        }
      }
    }
  };
  if (isBanned) {
    paintCircle(r, 78, 80, 76);
    paintCircle(Math.max(3, r * 0.32), 165, 165, 165);
  } else {
    paintCircle(r, 175, 225, 20);
  }
}

function buildStandardCovenantScreen(bannedSet) {
  const width = 1800;
  const height = 960;
  const bgra = createDarkBgra(width, height);
  const th = 22;
  const x0 = 220;
  const dx = 130;
  const lines = [[{ t: '1/3 确认本局信息', x: 100, y: 40, w: 220, h: 24 }]];
  const addItems = (names, y) => {
    const words = [];
    names.forEach((name, idx) => {
      const cx = x0 + idx * dx;
      paintBadge(bgra, width, height, cx, y - 2.8 * th, 1.65 * th, bannedSet.has(name));
      const w = name.length * 20;
      words.push({ t: name, x: cx - w / 2, y, w, h: th });
    });
    lines.push(words);
  };
  addItems(CORE_COVENANTS, 260);
  addItems(SUB_COVENANTS.slice(0, 10), 520);
  addItems(SUB_COVENANTS.slice(10), 670);
  return { bgra, width, height, lines };
}

test('covenant-ocr manualScan temporarily hides and restores visible gameOverlay (even on capture failure) without flickering during auto-poll', async () => {
  const std = buildStandardCovenantScreen(new Set(['炎', '精准']));
  const f = createFixture();
  const timeline = [];
  let shouldThrow = false;
  const ocrHandlers = new Map();

  // Make gameOverlay visible first
  f.emitViewport({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, occluded: false, dragging: false });
  f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
  const overlayWin = f.instances[0];
  assert.equal(f.overlay.isVisible(), true);
  assert.equal(f.overlay.getMediaSourceId(), 'window:88:0');

  const ocr = installCovenantOcr({
    mainWindow: f.mainWindow,
    ipcMain: { handle: (ch, fn) => ocrHandlers.set(ch, fn), removeHandler: (ch) => ocrHandlers.delete(ch) },
    getExcludedWindowHandles: () => [f.overlay.getMediaSourceId().split(':')[1]].filter(Boolean),
    // Critically: game monitor is NOT in getExcludedDisplayIds (only PRTS display '10' excluded)
    getExcludedDisplayIds: () => ['10'],
    isSingleDisplay: () => false,
    setGameOverlayTemporarilyHidden: (hidden) => {
      const changed = f.overlay.setTemporarilyHidden(hidden);
      timeline.push(`${hidden ? 'hide' : 'restore'}:${changed}:${overlayWin.isVisible()}`);
      return changed;
    },
    desktopCapturer: {
      getSources: async ({ types }) => {
        timeline.push(`capture:${types[0]}:overlayVisible=${overlayWin.isVisible()}`);
        if (shouldThrow) throw new Error('capture failure');
        if (types.includes('window')) {
          return [
            {
              // Overlay window handle '88' must be excluded even if its title were misleading
              id: 'window:88:0',
              name: '明日方舟',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => ({ width: std.width, height: std.height }),
                toBitmap: () => createDarkBgra(std.width, std.height),
                toPNG: () => Buffer.from('overlay-ignored'),
              },
            },
            {
              id: 'window:2:0',
              name: '明日方舟',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => ({ width: std.width, height: std.height }),
                toBitmap: () => std.bgra,
                toPNG: () => Buffer.from('game-window'),
              },
            },
          ];
        }
        return [
          {
            id: 'screen:1:0',
            display_id: '20',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => ({ width: std.width, height: std.height }),
              toBitmap: () => std.bgra,
              toPNG: () => Buffer.from('game-screen'),
            },
          },
        ];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: std.lines }), stop: () => {} },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  const senderEvent = { sender: f.mainWindow.webContents, senderFrame: f.mainWindow.webContents.mainFrame };
  try {
    // 1. Manual scan hides visible gameOverlay before capture and restores it after
    const res = await ocrHandlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res.status, 'ready');
    assert.deepEqual(res.bannedCovenants, ['炎', '精准']);
    assert.deepEqual(timeline, [
      'hide:true:false',
      'capture:window:overlayVisible=false',
      'restore:true:true',
    ]);
    assert.equal(overlayWin.isVisible(), true);

    // 2. Capture error still restores gameOverlay cleanly
    timeline.length = 0;
    shouldThrow = true;
    const errRes = await ocrHandlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(errRes.status, 'error');
    assert.deepEqual(timeline, [
      'hide:true:false',
      'capture:window:overlayVisible=false',
      'restore:true:true',
    ]);
    assert.equal(overlayWin.isVisible(), true);

    // 3. Background auto-poll uses dual-display whole-screen fast path and never hides/flickers gameOverlay
    timeline.length = 0;
    shouldThrow = false;
    await ocr.pollOnce();
    assert.ok(!timeline.some(e => e.startsWith('hide:') || e.startsWith('restore:')));
    assert.ok(timeline.some(e => e.startsWith('capture:screen:')));
  } finally {
    ocr.dispose();
    f.cleanup();
  }
});

test('PS_VIEWPORT_WATCHER_SCRIPT and createWin32ViewportWatcher cover v2 DPI awareness, MuMu V5, occlusion, black-bar trim, 4-anchor shopUiVisible, stdin control, and stderr failure', () => {
  assert.equal(WATCHER_SCRIPT_FILENAME, 'game-viewport-watcher-v2.ps1');
  // Script contract checks
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /SetProcessDpiAwarenessContext\(new IntPtr\(-4\)\)/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /SetProcessDpiAwareness\(2\)/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /SetProcessDPIAware/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /GetDpiForWindow/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /GetClientRect/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ClientToScreen\(hwnd, ref tl\)/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ClientToScreen\(hwnd, ref br\)/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /arknights\.exe/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /mumunxdevice\.exe/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /mumuplayer\.exe/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /nemuplayer\.exe/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /dnplayer\.exe/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /nemudisplay/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /nemuwin/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /QWindowOwnDC/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /MuMuNxDevice/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /HasLargeVisibleChild/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /RenderWindow/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /TheRender/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /subWin/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /GW_HWNDPREV = 3/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /DWMWA_CLOAKED = 14/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /WS_EX_TRANSPARENT/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /CiceroUIWndFrame/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /MSCTFIME UI/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /TaskListThumbnailWnd/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /Shell_InputSwitchTopLevelWindow/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ACTIVE_POLL_MS = 100/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /IDLE_POLL_MS = 1000/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /REDISCOVERY_MS = 2500/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /SHOP_STEADY_INTERVAL_MS = 450/);
  assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /DRAG_HOLD_MS|prtsOccluded \|\| dragging/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /dragging = lbtnDown && gameFocused;/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /GameFrame : IDisposable/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /CreateDIBSection/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /OpenWindowFrames/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /PrintWindow\(target\.TopHwnd,dc,3\)/);
  assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /GetDC\(|BitBlt|StretchBlt|SetWindowDisplayAffinity/);
  assert.equal((PS_VIEWPORT_WATCHER_SCRIPT.match(/frame\.Acquire\(/g) || []).length, 1);
  assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /current == null \|\| minimizedTarget/);
  assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /CAPTUREBLT/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /TryTrimPcBlackBars/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /public static bool EvaluateShopUi/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ManualResetEventSlim/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /\\"shopUiVisible\\":/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /\\"shopCheckSeq\\":/);

  // Small windows clip drawing only, independent of frame acquisition.
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /BlocksWholeOverlay/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /GetWindowDpiScale\(cur\)/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /out bool prtsOccluded/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /avoidRects/);
  assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /bottomZoneArea|bottomInterArea|IsRoiCoveredByOwnPrtsWindow/);

  // P1-4: index.html suppresses #app-startup synchronously before first paint for ?game-overlay=1 and ?hud=1
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(indexHtml, /<script src="%BASE_URL%js\/startup\.js"><\/script>/);
  assert.doesNotMatch(indexHtml, /<script\s*>/);
  const startup = fs.readFileSync(path.join(__dirname, '..', 'public/js/startup.js'), 'utf8');
  for (const search of ['?game-overlay=1', '?hud=1', '?embedded=1&no-splash=1', '?overlay=1', '?companion=1']) {
    const root = { dataset: {}, classList: new Set(), style: {} };
    require('node:vm').runInNewContext(startup, {
      document: { documentElement: root }, location: { search }, URLSearchParams, window: { PRTSLanHost: {} },
    });
    assert.equal(root.classList.has('prts-hud-transparent'), /game-overlay|hud/.test(search));
    assert.equal(root.dataset.noSplash, search.includes('no-splash') ? '1' : undefined);
    assert.equal(root.dataset.embedded, search.includes('embedded') ? '1' : undefined);
  }
  assert.match(indexHtml, /html\.prts-hud-transparent #app-startup\s*\{\s*display:\s*none !important;/);

  if (process.platform === 'win32') {
    const received = [];
    const stdinLines = [];
    let spawnOpts = null;
    let killed = 0;
    const fakeProc = new EventEmitter();
    fakeProc.stdin = new EventEmitter();
    fakeProc.stdin.write = (chunk) => { stdinLines.push(String(chunk)); return true; };
    fakeProc.stdin.end = () => {};
    fakeProc.stdout = new EventEmitter();
    fakeProc.stdout.setEncoding = () => {};
    fakeProc.stderr = new EventEmitter();
    fakeProc.stderr.setEncoding = () => {};
    fakeProc.kill = () => { killed += 1; };

    const watcherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-watcher-atomic-'));
    try {
      const watcher = createWin32ViewportWatcher({
        prtsPid: 1234,
        onUpdate: (ev) => received.push(ev),
        spawnFn: (_exe, _args, opts) => {
          spawnOpts = opts;
          return fakeProc;
        },
        scriptDir: watcherDir,
      });
      assert.ok(watcher);
      assert.deepEqual(spawnOpts.stdio, ['pipe', 'pipe', 'pipe']);
      assert.equal(fs.existsSync(path.join(watcherDir, 'game-viewport-watcher-v2.ps1')), true);

      // setShopCheckConfig writes ONLY on change and catches EPIPE safely
      const r1 = watcher.setShopCheckConfig({ checkShopUi: true, uiScale: 100, totalSlots: 5, preferredClient: 'pc' });
      assert.equal(r1.changed, true);
      assert.equal(r1.seq, 1);
      assert.equal(stdinLines.length, 1);
      assert.deepEqual(JSON.parse(stdinLines[0]), {
        checkShopUi: true,
        uiScale: 100,
        totalSlots: 5,
        preferredClient: 'pc',
        seq: 1,
      });

      const rDup = watcher.setShopCheckConfig({ checkShopUi: true, uiScale: 100, totalSlots: 5, preferredClient: 'pc' });
      assert.equal(rDup.changed, false);
      assert.equal(rDup.seq, 1);
      assert.equal(stdinLines.length, 1);

      // EPIPE on stdin write must never throw
      fakeProc.stdin.write = () => { throw new Error('EPIPE'); };
      const rEpipe = watcher.setShopCheckConfig({ checkShopUi: true, uiScale: 95, totalSlots: 6, preferredClient: 'mumu' });
      assert.equal(rEpipe.changed, true);
      assert.equal(rEpipe.seq, 2);

      // stderr capped at 1024 chars
      fakeProc.stderr.emit('data', 'X'.repeat(1500));
      assert.equal(watcher.getStderr().length, 1024);

      fakeProc.stdout.emit('data', 'not-json\n{"client":"pc","x":10,"y":20,');
      fakeProc.stdout.emit('data', '"width":1920,"height":1080,"foreground":true,"occluded":false,"dragging":false,"shopUiVisible":true,"shopCheckSeq":2}\n');
      assert.equal(received.length, 1);
      assert.equal(received[0].client, 'pc');
      assert.equal(received[0].width, 1920);
      assert.equal(received[0].shopUiVisible, true);
      assert.equal(received[0].shopCheckSeq, 2);
      watcher.stop();
      assert.equal(killed, 1);
    } finally {
      fs.rmSync(watcherDir, { recursive: true, force: true });
    }
  }
});

test('P0-2, P1-4, P1-5, and P2-7 regressions: did-finish-load readiness re-arm, cross-DPI two-step + settle + showInactive re-verify, display events, HUD z-order, and single-exit guard', async () => {
  // 1. P1-4: Overlay stays hidden on ready-to-show, reveals on did-finish-load, and hiding before load does NOT permanently disarm readyShowTimer
  const fReady = createFixture({ autoReady: false, readyShowFallbackMs: 40 });
  try {
    // P2-7: installGameOverlay passes product-isolated <userData>/overlay-watcher as scriptDir
    assert.equal(fReady.getWatcherStats().options.scriptDir, path.join(fReady.tmpDir, 'overlay-watcher'));

    fReady.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
    });
    fReady.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
    assert.equal(fReady.instances.length, 1);
    const win = fReady.instances[0];
    assert.equal(win.isVisible(), false);

    // ready-to-show alone MUST NOT reveal the window before renderer scripts finish loading
    win.emit('ready-to-show');
    assert.equal(win.isVisible(), false);
    assert.equal(fReady.overlay.getState().visible, false);

    // Briefly hide BEFORE did-finish-load, then show again -> readyShowTimer MUST re-arm and recover!
    fReady.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: true, dragging: false,
    });
    fReady.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
    });
    assert.equal(win.isVisible(), false);
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.equal(win.isVisible(), true);
    assert.equal(fReady.overlay.getState().visible, true);
    assert.ok(win.sent.some(m => m.channel === 'game-overlay-payload-push'));
  } finally {
    fReady.cleanup();
  }

  // 2. P0-2: Cross-display move applies two-step setBounds without setResizable toggling, schedules settle timer,
  //    re-verifies bounds after showInactive(), and subscribes/cleans display-metrics-changed / display-added / display-removed
  const screenEmitter = new EventEmitter();
  let scaleFactor = 1.25;
  screenEmitter.screenToDipRect = (_win, rect) => ({
    x: Math.round(rect.x / scaleFactor),
    y: Math.round(rect.y / scaleFactor),
    width: Math.round(rect.width / scaleFactor),
    height: Math.round(rect.height / scaleFactor),
  });
  screenEmitter.getDisplayMatching = (rect) => ({ id: rect.x >= 1500 ? 2 : 1 });

  const fDpi = createFixture({
    screenApi: screenEmitter,
    simulateCrossDpiDrift: true,
    simulateShowDrift: true,
    dpiSettleMs: 25,
    hudVisible: true,
  });
  try {
    assert.equal(screenEmitter.listenerCount('display-metrics-changed'), 1);
    assert.equal(screenEmitter.listenerCount('display-added'), 1);
    assert.equal(screenEmitter.listenerCount('display-removed'), 1);

    fDpi.emitViewport({
      client: 'pc', x: 0, y: 0, width: 2400, height: 1350,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
    });
    fDpi.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
    const win = fDpi.instances[0];
    // Post-showInactive() re-verify corrects simulateShowDrift immediately
    assert.deepEqual(win.bounds, { x: 0, y: 0, width: 1920, height: 1080 });
    assert.equal(win.calls.some(c => c.method === 'setResizable'), false);
    // Visible HUD window raised above overlayWindow after showInactive/moveTop
    assert.ok(fDpi.hudCalls.some(c => c.method === 'moveTop'));

    // Move across monitors (display 1 -> display 2) -> two-step setBounds corrects cross-DPI drift with NO setResizable
    const setBoundsBefore = win.calls.filter(c => c.method === 'setBounds').length;
    fDpi.emitViewport({
      client: 'pc', x: 2500, y: 0, width: 2400, height: 1350,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
    });
    assert.deepEqual(win.bounds, { x: 2000, y: 0, width: 1920, height: 1080 });
    assert.equal(win.calls.some(c => c.method === 'setResizable'), false);
    assert.ok(win.calls.filter(c => c.method === 'setBounds').length >= setBoundsBefore + 2);

    // Simulate delayed Windows DPI drift before settle timer fires -> 25ms settle timer repairs it
    win.bounds = { x: 2000, y: 0, width: 1800, height: 1012 };
    await new Promise(resolve => setTimeout(resolve, 45));
    assert.deepEqual(win.bounds, { x: 2000, y: 0, width: 1920, height: 1080 });

    // Skip overlayWindow.moveTop() when PRTS is focused outside a session
    const moveTopBeforePrts = win.calls.filter(c => c.method === 'moveTop').length;
    fDpi.emitViewport({
      client: 'pc', x: 2500, y: 0, width: 2400, height: 1350,
      foreground: false, prtsFocused: false, occluded: false, dragging: false,
    });
    fDpi.emitViewport({
      client: 'pc', x: 2500, y: 0, width: 2400, height: 1350,
      foreground: true, prtsFocused: true, occluded: false, dragging: false,
    });
    assert.equal(win.calls.filter(c => c.method === 'moveTop').length, moveTopBeforePrts);

    // Live DPI scale change from 125% -> 150% via display-metrics-changed / display-added / display-removed
    fDpi.mainSent.length = 0;
    win.sent.length = 0;
    scaleFactor = 1.5;
    screenEmitter.emit('display-metrics-changed');
    assert.deepEqual(win.bounds, { x: 1667, y: 0, width: 1600, height: 900 });
    assert.equal(fDpi.overlay.getState().viewportWidth, 1600);
    assert.equal(fDpi.overlay.getState().viewportHeight, 900);
    assert.ok(win.sent.some(m => m.channel === 'game-overlay-payload-push' && m.payload.viewportWidth === 1600));
    assert.ok(fDpi.mainSent.some(m => m.channel === 'game-overlay-state' && m.payload.viewportWidth === 1600));

    scaleFactor = 2.0;
    screenEmitter.emit('display-added');
    assert.deepEqual(win.bounds, { x: 1250, y: 0, width: 1200, height: 675 });

    scaleFactor = 1.25;
    screenEmitter.emit('display-removed');
    assert.deepEqual(win.bounds, { x: 2000, y: 0, width: 1920, height: 1080 });
  } finally {
    fDpi.cleanup();
  }
  assert.equal(screenEmitter.listenerCount('display-metrics-changed'), 0);
  assert.equal(screenEmitter.listenerCount('display-added'), 0);
  assert.equal(screenEmitter.listenerCount('display-removed'), 0);

  // 3. P2-7: Single-exit guard prevents duplicate restart timers and fires onFailed once maxRestarts exhausted
  if (process.platform === 'win32') {
    const procs = [];
    let failedInfo = null;
    const watcherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-watcher-guard-'));
    try {
      const watcher = createWin32ViewportWatcher({
        prtsPid: 1234,
        onUpdate: () => {},
        onFailed: (info) => { failedInfo = info; },
        scriptDir: watcherDir,
        maxRestarts: 2,
        restartDelayMs: 25,
        spawnFn: () => {
          const proc = new EventEmitter();
          proc.stdin = new EventEmitter();
          proc.stdin.write = () => true;
          proc.stdin.end = () => {};
          proc.stdout = new EventEmitter();
          proc.stdout.setEncoding = () => {};
          proc.stderr = new EventEmitter();
          proc.stderr.setEncoding = () => {};
          proc.kill = () => {};
          procs.push(proc);
          return proc;
        },
      });
      assert.equal(procs.length, 1);
      // Emit BOTH 'error' and 'close' on proc 0: must count as only 1 exit & schedule only 1 restart!
      procs[0].emit('error', new Error('spawn failed'));
      procs[0].emit('close', 1);
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(procs.length, 2);

      // Second proc can still restart once more (restartCount was 1, not 2!)
      procs[1].stderr.emit('data', 'Add-Type compile err');
      procs[1].emit('error', new Error('spawn failed 2'));
      procs[1].emit('close', 1);
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(procs.length, 3);

      // Third proc hits maxRestarts=2, fires onFailed, and does NOT restart again
      procs[2].emit('close', 1);
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(procs.length, 3);
      assert.equal(watcher.isFailed(), true);
      assert.ok(failedInfo);
      assert.match(failedInfo.stderr, /Add-Type compile err/);
      watcher.stop();
    } finally {
      fs.rmSync(watcherDir, { recursive: true, force: true });
    }
  }
});

test('shopUiVisible truth table, zero-flash transition gate, setPreferredClient, and watcher-failed recovery', () => {
  // 1. Pure computeGameOverlayShouldShow truth table for shopUiVisible
  const baseVp = {
    client: 'pc',
    dipRect: { x: 0, y: 0, width: 1920, height: 1080 },
    foreground: true,
    prtsFocused: false,
    occluded: false,
    prtsOccluded: false,
  };
  assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: baseVp, hasVisibleContent: true }), true);
  assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: { ...baseVp, shopUiVisible: true }, hasVisibleContent: true }), true);
  assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: { ...baseVp, shopUiVisible: false }, hasVisibleContent: true }), false);
  // Manual calibration does not require successful visual detection.
  assert.equal(computeGameOverlayShouldShow({ viewport: { ...baseVp, shopUiVisible: false }, picking: true }), true);

  // 2. Zero-flash transition gate with stdin-capable watcher
  const f = createFixture({ withShopCheckWatcher: true });
  try {
    // Preferred client forwarded cleanly
    f.overlay.setPreferredClient('mumu');
    assert.equal(f.shopConfigWrites.at(-1).preferredClient, 'mumu');
    assert.equal(f.shopConfigWrites.at(-1).checkShopUi, false);

    // Viewport arrives before round starts (no active payload)
    f.emitViewport({
      client: 'mumu', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: true, shopCheckSeq: 1,
    });
    assert.equal(f.instances.length, 0);

    // Round starts -> active payload arrives while round-start banner is still covering screen!
    // Transition false -> true MUST hold overlay hidden (0-frame flash) until watcher confirms shopCheckSeq >= seq!
    f.invoke('game-overlay-payload', {
      matchKey: 'match-1',
      active: true,
      totalSlots: 6,
      shopMarkers: [{ visualSlot: 5, kind: 'operator', name: '风絮', tier: 'key', badge: '★ 核心', subtag: '' }],
    });
    const activeCfg = f.shopConfigWrites.at(-1);
    assert.equal(activeCfg.checkShopUi, true);
    assert.equal(activeCfg.totalSlots, 6);
    const gateSeq = activeCfg.seq;
    assert.equal(f.overlay.getState().visible, false);
    assert.equal(f.overlay.getState().shopUiVisible, false);

    // Stale frame with shopCheckSeq < gateSeq & shopUiVisible: true MUST NOT flash overlay!
    f.emitViewport({
      client: 'mumu', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: true, shopCheckSeq: gateSeq - 1,
    });
    assert.equal(f.overlay.getState().visible, false);

    // Fresh watcher check for gateSeq reports banner still covering (shopUiVisible: false) -> stays hidden
    f.emitViewport({
      client: 'mumu', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: false, shopCheckSeq: gateSeq,
    });
    assert.equal(f.overlay.getState().visible, false);

    // Shop UI opens -> watcher emits shopUiVisible: true with shopCheckSeq === gateSeq -> overlay reveals cleanly!
    f.emitViewport({
      client: 'mumu', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: true, shopCheckSeq: gateSeq,
    });
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.overlay.getState().shopUiVisible, true);
    assert.equal(f.instances[0].isVisible(), true);

    // Updating markers within the SAME match & active shop MUST NOT re-gate or flicker!
    f.invoke('game-overlay-payload', {
      matchKey: 'match-1',
      active: true,
      totalSlots: 6,
      shopMarkers: [{ visualSlot: 4, kind: 'operator', name: '仇白', tier: 'track', badge: '拿牌', subtag: '' }],
    });
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.instances[0].isVisible(), true);

    // User collapses shop UI -> watcher reports shopUiVisible: false -> overlay hides immediately
    f.emitViewport({
      client: 'mumu', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: false, shopCheckSeq: gateSeq,
    });
    assert.equal(f.overlay.getState().visible, false);
    assert.equal(f.instances[0].isVisible(), false);

    // Manual calibration remains available while the shop UI is collapsed.
    const session = startSession(f);
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.instances[0].isVisible(), true);
    assert.equal(f.shopConfigWrites.at(-1).checkShopUi, false);
    cancelSession(f, session.pickId);

    // 3. Watcher exhaustion marks available=false, reason='watcher-failed', and toggling enabled off->on or calibration re-spawns it
    const startsBeforeFail = f.getWatcherStats().starts;
    f.triggerWatcherFailure({ stderr: 'PowerShell blocked by policy', restarts: 3 });
    assert.equal(f.overlay.getState().available, false);
    assert.equal(f.overlay.getState().reason, 'watcher-failed');
    assert.equal(f.overlay.getState().visible, false);

    // Toggle enabled off -> on re-spawns watcher
    f.invoke('game-overlay-prefs', { enabled: false });
    assert.equal(f.getWatcherStats().starts, startsBeforeFail);
    f.invoke('game-overlay-prefs', { enabled: true });
    assert.equal(f.getWatcherStats().starts, startsBeforeFail + 1);
    assert.equal(f.overlay.getState().available, true);
    assert.equal(f.overlay.getState().reason, '');

    // Starting calibration also re-spawns a failed watcher.
    f.triggerWatcherFailure({ stderr: 'crashed again', restarts: 3 });
    assert.equal(f.overlay.getState().available, false);
    assert.equal(f.overlay.getState().reason, 'watcher-failed');
    startSession(f);
    assert.equal(f.getWatcherStats().starts, startsBeforeFail + 2);
    assert.equal(f.overlay.getState().available, true);
    assert.equal(f.overlay.getState().reason, '');
  } finally {
    f.cleanup();
  }
});

test('HUD 2.0: left 4-teammate companions keep overlay visible when shopUiVisible=false or shop disabled, and survive shop payload updates', () => {
  const validVp = {
    client: 'pc',
    dipRect: { x: 0, y: 0, width: 1920, height: 1080 },
    foreground: true,
    prtsFocused: false,
    occluded: false,
    prtsOccluded: false,
    shopUiVisible: false,
  };
  assert.equal(hasVisibleCompanionPayload(null), false);
  assert.equal(hasVisibleCompanionPayload({ visible: false, view: 'off', rows: [] }), false);
  assert.equal(hasVisibleCompanionPayload({ visible: true, view: 'bonds', rows: [{ seat: 1 }] }), true);
  assert.equal(hasVisibleShopPayload({ active: false, shopMarkers: [] }), false);

  // Shop hidden/disabled, but companions visible -> overlay MUST show
  assert.equal(computeGameOverlayShouldShow({
    enabled: true,
    viewport: validVp,
    hasShopContent: true,
    hasCompanionContent: true,
  }), true);
  assert.equal(computeGameOverlayShouldShow({
    enabled: false,
    viewport: validVp,
    hasShopContent: false,
    hasCompanionContent: true,
  }), true);
  // Still blocked by occlusion or background focus
  assert.equal(computeGameOverlayShouldShow({
    enabled: false,
    viewport: { ...validVp, occluded: true },
    hasShopContent: false,
    hasCompanionContent: true,
  }), false);
  assert.equal(computeGameOverlayShouldShow({
    enabled: false,
    viewport: { ...validVp, foreground: false },
    hasShopContent: false,
    hasCompanionContent: true,
  }), false);

  const f = createFixture({ withShopCheckWatcher: true });
  try {
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false, dragging: false,
      shopUiVisible: false, shopCheckSeq: 1,
    });
    const companions = {
      visible: true,
      view: 'leak',
      mode: 'auto',
      style: 'minimal',
      themeId: 'closure',
      sortMode: 'seat',
      round: 8,
      rows: [{ seat: 1, leaked: 0, assisted: 2 }],
    };
    const st1 = f.invoke('game-overlay-companions', companions);
    assert.equal(st1.visible, true);
    assert.equal(st1.hasCompanionContent, true);
    assert.equal(f.instances.length, 1);
    assert.equal(f.instances[0].isVisible(), true);

    // Shop payload clearing during combat MUST NOT wipe companions
    const st2 = f.invoke('game-overlay-payload', { active: false, shopMarkers: [] });
    assert.equal(st2.visible, true);
    assert.equal(st2.hasCompanionContent, true);
    const lastPush = f.instances[0].sent.filter(s => s.channel === 'game-overlay-payload-push').at(-1);
    assert.deepEqual(lastPush?.payload?.companions, companions);

    // Disabling shop frames still preserves companion visibility
    const st3 = f.invoke('game-overlay-prefs', { enabled: false });
    assert.equal(st3.visible, true);

    // Clearing companions hides the overlay cleanly
    const st4 = f.invoke('game-overlay-companions', null);
    assert.equal(st4.hasCompanionContent, false);
    assert.equal(st4.visible, false);
  } finally {
    f.cleanup();
  }
});

test('HUD 2.0: installHudOverlay supports dock positioning, companion prefs persistence, ribbon sizing, action dispatch, and extended guide context', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hud-v2-'));
  const mainSent = [];
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 100, width: 1200, height: 800 }),
    webContents: {
      mainFrame,
      send: (channel, payload) => mainSent.push({ channel, payload }),
    },
  };
  const handlers = new Map();
  const ipcMain = {
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch),
  };
  const actions = [];
  const { FakeOverlayWindow, instances } = createFakeWindowClass({ autoReady: true });
  // Extend FakeOverlayWindow with setContentSize/setPosition/setSize used by hud-overlay.cjs
  FakeOverlayWindow.prototype.setContentSize = function (w, h) {
    this.bounds = { ...this.bounds, width: w, height: h };
    this.calls.push({ method: 'setContentSize', args: [w, h] });
  };
  FakeOverlayWindow.prototype.setSize = function (w, h) {
    this.bounds = { ...this.bounds, width: w, height: h };
    this.calls.push({ method: 'setSize', args: [w, h] });
  };
  FakeOverlayWindow.prototype.setPosition = function (x, y) {
    this.bounds = { ...this.bounds, x, y };
    this.calls.push({ method: 'setPosition', args: [x, y] });
  };
  FakeOverlayWindow.prototype.setResizable = function (flag) {
    this.resizable = Boolean(flag);
  };
  FakeOverlayWindow.prototype.setFocusable = function (flag) {
    this.focusable = Boolean(flag);
    this.calls.push({ method: 'setFocusable', args: [flag] });
  };
  FakeOverlayWindow.prototype.setMinimumSize = function (w, h) {
    this.calls.push({ method: 'setMinimumSize', args: [w, h] });
  };
  FakeOverlayWindow.prototype.setMaximumSize = function (w, h) {
    this.calls.push({ method: 'setMaximumSize', args: [w, h] });
  };

  const gameWorkArea = { x: 1920, y: 0, width: 1920, height: 1040 };
  const screenApi = {
    getDisplayMatching: () => ({ id: 2, workArea: gameWorkArea }),
    getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
  };

  try {
    const hud = installHudOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain,
      globalShortcut: null,
      product: { shortName: 'PRTS', mode: 'full' },
      Window: FakeOverlayWindow,
      screenApi,
      getGameBounds: () => ({ x: 1920, y: 0, width: 1920, height: 1080 }),
      onAction: (action) => actions.push(action),
    });

    const invoke = (ch, arg) => handlers.get(ch)({ sender: mainWindow.webContents, senderFrame: mainFrame }, arg);

    const init = invoke('hud-overlay-get');
    assert.equal(init.dock, 'center');
    assert.equal(init.leftMode, 'auto');
    assert.equal(init.leftStyle, 'minimal');
    assert.equal(init.alphaIndex, 0);

    // Open HUD and verify screen-saver z-order stays above fullscreen/borderless game windows
    invoke('hud-overlay-open', true);
    assert.equal(instances.length, 1);
    const win = instances[0];
    assert.equal(win.bounds.y, 0);
    const onTopCalls = win.calls.filter(c => c.method === 'setAlwaysOnTop');
    assert.ok(onTopCalls.length >= 1);
    for (const call of onTopCalls) {
      assert.deepEqual(call.args, [true, 'screen-saver']);
    }
    const onTopCountBeforePassthrough = onTopCalls.length;
    // Toggling click-passthrough must NOT spam extra setAlwaysOnTop calls
    invoke('hud-overlay-passthrough', true);
    invoke('hud-overlay-passthrough', false);
    assert.equal(win.calls.filter(c => c.method === 'setAlwaysOnTop').length, onTopCountBeforePassthrough);

    const dockedRight = invoke('hud-overlay-dock', 'right');
    assert.equal(dockedRight.dock, 'right');
    assert.equal(win.bounds.y, 0);
    assert.equal(win.bounds.x + win.bounds.width, gameWorkArea.x + gameWorkArea.width - 24);

    // User dragging top ribbon persists custom position across restarts
    win.emit('will-move');
    win.bounds = { ...win.bounds, x: 2140, y: 54 };
    win.emit('moved');

    // Ribbon content height supports [26, 500] x [320, 760] and keeps dragged anchor
    const ribSmall = invoke('hud-overlay-content-height', { height: 30, width: 460, ribbon: true });
    assert.equal(ribSmall.ok, true);
    assert.equal(ribSmall.height, 30);
    assert.equal(ribSmall.width, 460);
    assert.equal(win.bounds.height, 30);
    assert.equal(win.bounds.width, 460);
    assert.equal(win.bounds.x, 2140);
    assert.equal(win.bounds.y, 54);

    const ribExpanded = invoke('hud-overlay-content-height', { height: 440, width: 416, ribbon: true });
    assert.equal(ribExpanded.ok, true);
    assert.equal(ribExpanded.height, 440);
    assert.equal(win.bounds.height, 440);
    assert.equal(win.bounds.x, 2140);
    assert.equal(win.bounds.y, 54);

    // Companion prefs persist across reload
    const prefsState = invoke('hud-overlay-companion-prefs', { leftMode: 'dps', leftStyle: 'frosted', alphaIndex: 2 });
    assert.equal(prefsState.leftMode, 'dps');
    assert.equal(prefsState.leftStyle, 'frosted');
    assert.equal(prefsState.alphaIndex, 2);

    // Action dispatch forwards to mainWindow & onAction
    const actRes = invoke('hud-overlay-action', { type: 'select-comp', compId: 'yan-core' });
    assert.equal(actRes.ok, true);
    assert.deepEqual(actions.at(-1), { type: 'select-comp', compId: 'yan-core' });
    assert.deepEqual(
      mainSent.filter(m => m.channel === 'hud-overlay-action').at(-1)?.payload,
      { type: 'select-comp', compId: 'yan-core' },
    );
    const newMatchRes = invoke('hud-overlay-action', { type: 'new-match' });
    assert.equal(newMatchRes.ok, true);
    assert.deepEqual(actions.at(-1), { type: 'new-match' });

    // Extended guide context preserves selectedCompId & bans
    const guideState = invoke('hud-overlay-guide', {
      round: 9,
      compTitle: '炎国核心',
      paceTip: '升 5 本',
      selectedCompId: 'yan-core',
      bannedCovenants: ['精准'],
      bannedOperators: ['维什戴尔'],
    });
    assert.equal(guideState.guide.selectedCompId, 'yan-core');
    assert.deepEqual(guideState.guide.bannedCovenants, ['精准']);
    assert.deepEqual(guideState.guide.bannedOperators, ['维什戴尔']);

    hud.flushPersistedPrefs();
    hud.dispose();

    // Reload from same userData dir and verify dock/leftMode/leftStyle/alphaIndex + dragged userPosition persisted
    const handlers2 = new Map();
    const hud2 = installHudOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain: { handle: (c, fn) => handlers2.set(c, fn), removeHandler: (c) => handlers2.delete(c) },
      globalShortcut: null,
      product: { shortName: 'PRTS', mode: 'full' },
      Window: FakeOverlayWindow,
      screenApi,
    });
    const reloaded = hud2.getState();
    assert.equal(reloaded.dock, 'right');
    assert.equal(reloaded.leftMode, 'dps');
    assert.equal(reloaded.leftStyle, 'frosted');
    assert.equal(reloaded.alphaIndex, 2);
    handlers2.get('hud-overlay-open')({ sender: mainWindow.webContents, senderFrame: mainFrame }, true);
    const win2 = instances.at(-1);
    assert.equal(win2.bounds.x, 2140);
    assert.equal(win2.bounds.y, 54);
    // Calling dock snaps back to top-edge dock and clears custom dragged anchor
    handlers2.get('hud-overlay-dock')({ sender: mainWindow.webContents, senderFrame: mainFrame }, 'left');
    assert.equal(win2.bounds.y, 0);
    hud2.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HUD visibility resilience: preserve a secondary anchor, reuse on reopen, debounce removal, and reassert topmost', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hud-resilience-'));
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    getBounds: () => ({ x: 100, y: 100, width: 1200, height: 800 }),
    webContents: { mainFrame, send: () => {} },
  };
  const handlers = new Map();
  const ipcMain = {
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch),
  };

  const display1 = { id: 1, bounds: { x: 0, y: 0, width: 2048, height: 1152 }, workArea: { x: 0, y: 0, width: 2048, height: 1104 } };
  const display2 = { id: 2, bounds: { x: 2048, y: 0, width: 1280, height: 720 }, workArea: { x: 2048, y: 0, width: 1280, height: 672 } };
  let connectedDisplays = [display1, display2];
  const screenEmitter = new EventEmitter();
  const screenApi = Object.assign(screenEmitter, {
    getAllDisplays: () => connectedDisplays,
    getPrimaryDisplay: () => display1,
    getDisplayMatching: (rect) => {
      if (connectedDisplays.length > 1 && rect.x >= 2048) return display2;
      return display1;
    },
  });

  // Custom fake window whose close() emits 'closed' asynchronously on demand (matching real Electron)
  const created = [];
  class AsyncCloseHudWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 580, height: opts.height ?? 280 };
      this.visible = Boolean(opts.show);
      this.destroyed = false;
      this.calls = [];
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: 'prts://app/?hud=1' },
        setWindowOpenHandler: () => {},
        send: () => {},
      });
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    getBounds() { return { ...this.bounds }; }
    setBounds(b) { this.bounds = { ...this.bounds, ...b }; this.calls.push({ method: 'setBounds', args: [b] }); }
    setMenu() {}
    setAlwaysOnTop(...args) { this.calls.push({ method: 'setAlwaysOnTop', args }); }
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    showInactive() { this.visible = true; this.calls.push({ method: 'showInactive', args: [] }); }
    hide() { this.visible = false; this.calls.push({ method: 'hide', args: [] }); }
    moveTop() { this.calls.push({ method: 'moveTop', args: [] }); }
    loadURL() {}
    close() { /* intentionally defer 'closed' emission to simulate async Win32 unload */ }
    destroy() { this.destroyed = true; }
  }

  try {
    // Legacy absolute position on Display 2, while game and mainWindow are on Display 1.
    fs.writeFileSync(path.join(tmpDir, 'hud-prefs.json'), JSON.stringify({
      userPosition: { x: 2400, y: 20 },
      dock: 'center',
    }), 'utf8');

    const hud = installHudOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain,
      globalShortcut: null,
      product: { shortName: 'PRTS', mode: 'full' },
      Window: AsyncCloseHudWindow,
      screenApi,
      getGameBounds: () => ({ x: 0, y: 0, width: 2048, height: 1152 }),
    });
    const invoke = (ch, arg) => handlers.get(ch)({ sender: mainWindow.webContents, senderFrame: mainFrame }, arg);

    // 1. A valid secondary anchor is independent of the game and main window.
    invoke('hud-overlay-open', true);
    const win1 = created[0];
    assert.equal(win1.bounds.x, 2400);
    assert.equal(win1.bounds.y, 20);
    win1.emit('ready-to-show');
    assert.equal(win1.isVisible(), true);

    // 2. High-DPI ±2px async moved event right after programmatic setBounds must NOT poison userPosition
    const beforeX = win1.bounds.x;
    win1.bounds = { ...win1.bounds, x: beforeX + 2, y: 1 };
    t.mock.timers.tick(80);
    win1.emit('moved');
    hud.flushPersistedPrefs();
    const prefsAfterDpiJitter = JSON.parse(fs.readFileSync(path.join(tmpDir, 'hud-prefs.json'), 'utf8'));
    assert.deepEqual(prefsAfterDpiJitter.userPosition, { x: 2400, y: 20 });
    assert.equal(prefsAfterDpiJitter.lastUserPlacement.displayId, 2);
    assert.equal(Object.keys(prefsAfterDpiJitter.placementsByLayout).length, 1);

    // 3. Win32 iconic (-32000, -32000) moved event must be rejected
    win1.bounds = { ...win1.bounds, x: -32000, y: -32000 };
    t.mock.timers.tick(1000);
    win1.emit('will-move');
    win1.emit('moved');
    hud.flushPersistedPrefs();
    const prefsAfterIconic = JSON.parse(fs.readFileSync(path.join(tmpDir, 'hud-prefs.json'), 'utf8'));
    assert.deepEqual(prefsAfterIconic.userPosition, { x: 2400, y: 20 });

    // 4. Genuine user drag on Display 1 IS recorded
    win1.emit('will-move');
    win1.bounds = { ...win1.bounds, x: 420, y: 48 };
    win1.emit('moved');
    hud.flushPersistedPrefs();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmpDir, 'hud-prefs.json'), 'utf8')).userPosition, { x: 420, y: 48 });

    // 5. Hide during capture and rapidly reopen. No close/recreate or automatic recall.
    assert.equal(hud.setTemporarilyHidden(true), true);
    assert.equal(win1.isVisible(), false);
    invoke('hud-overlay-open', false);
    t.mock.timers.tick(500);
    invoke('hud-overlay-open', true);
    const win2 = hud.getWindow();
    assert.equal(win2, win1);
    assert.equal(created.length, 1);
    assert.equal(hud.getState().open, true);
    assert.equal(win2.isVisible(), true);
    assert.equal(win2.bounds.x, 420);
    assert.equal(win2.bounds.y, 48);

    // 6. Focus-regain / Win+D recovery via reassertTopmost({ ensureVisible: true })
    win2.hide();
    assert.equal(win2.isVisible(), false);
    const reasserted = hud.reassertTopmost({ ensureVisible: true });
    assert.equal(reasserted, true);
    assert.equal(win2.isVisible(), true);
    assert.deepEqual(win2.calls.filter(c => c.method === 'setAlwaysOnTop').at(-1).args, [true, 'screen-saver']);

    // 6b. Mixed-DPI width/height drift retry: simulate 1.5x size scaling on first setBounds
    let driftOnce = true;
    const origSetBounds = win2.setBounds.bind(win2);
    win2.setBounds = (b) => {
      if (driftOnce) {
        driftOnce = false;
        origSetBounds({ ...b, width: Math.round(b.width * 1.5), height: Math.round(b.height * 1.5) });
      } else {
        origSetBounds(b);
      }
    };
    invoke('hud-overlay-content-height', { height: 320, width: 640, ribbon: true });
    assert.equal(win2.bounds.width, 640);
    assert.equal(win2.bounds.height, 320);

    // 7. Display removed while HUD dragged onto Display 2 -> auto-clamps back onto Display 1
    win2.emit('will-move');
    win2.bounds = { ...win2.bounds, x: 2400, y: 40 };
    t.mock.timers.tick(1000);
    win2.emit('moved');
    connectedDisplays = [display1];
    screenEmitter.emit('display-removed');
    t.mock.timers.tick(120);
    assert.ok(win2.bounds.x >= 0 && win2.bounds.x + win2.bounds.width <= 2048);

    // 8. Explicit hud-overlay-recall IPC force-centers onto Display 1 top edge
    win2.emit('will-move');
    win2.bounds = { ...win2.bounds, x: 300, y: 300 };
    win2.emit('moved');
    const recalled = invoke('hud-overlay-recall');
    assert.equal(recalled.open, true);
    assert.equal(win2.bounds.y, 0);

    // 9. Pre-ready focus-regain must NOT flash blank window before ready-to-show/did-finish-load
    win2.destroy();
    win2.emit('closed');
    t.mock.timers.tick(5000);
    invoke('hud-overlay-open', true);
    const win3 = created[1];
    win2.emit('closed');
    assert.equal(hud.getWindow(), win3, 'late closed from an old window cannot close its replacement');
    assert.equal(win3.isVisible(), false);
    assert.equal(hud.reassertTopmost({ ensureVisible: true }), false);
    assert.equal(win3.isVisible(), false);
    win3.emit('ready-to-show');
    assert.equal(win3.isVisible(), true);

    hud.dispose();
    // 10. dispose() cleanly unregisters all 16 hud-overlay-* IPC handlers
    assert.equal(handlers.size, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function hudDisplay(id, x = 0, y = 0, width = 1920, height = 1080, scaleFactor = 1) {
  const bounds = { x, y, width, height };
  return { id, label: `Panel ${id}`, bounds, workArea: { ...bounds, height: height - 40 }, scaleFactor, internal: id === 1 };
}

function hudLayoutFixture(t, displays, { prefs, autoReady = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hud-layout-'));
  const file = path.join(dir, 'hud-prefs.json');
  if (prefs) fs.writeFileSync(file, prefs);
  const app = Object.assign(new EventEmitter(), { getPath: () => dir, commandLine: { hasSwitch: () => false } });
  const { FakeOverlayWindow, instances } = createFakeWindowClass({ autoReady });
  FakeOverlayWindow.prototype.setFocusable = function (value) { this.focusable = value; };
  const handlers = new Map();
  const pushed = [];
  const main = {
    isDestroyed: () => false, isMinimized: () => false,
    getBounds: () => ({ x: 40, y: 40, width: 800, height: 500 }),
    webContents: {
      mainFrame: { url: 'prts://app/' },
      send: (channel, data) => { if (channel === 'hud-overlay-state') pushed.push(data); },
    },
  };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => f.primary,
    getAllDisplays: t.mock.fn(() => f.displays),
  });
  const f = {
    app, screen, main, displays, primary: displays[0], game: null, instances, handlers, pushed, file,
    peekCount: 0, restores: 0,
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    invoke: (name, value) => handlers.get(`hud-overlay-${name}`)({ sender: main.webContents, senderFrame: main.webContents.mainFrame }, value),
    open() { this.invoke('open', true); return this.hud.getWindow(); },
    drag(x, y) {
      const win = this.hud.getWindow();
      win.emit('will-move');
      win.bounds = { ...win.bounds, x, y };
      win.emit('moved');
    },
    change(next, event = 'display-metrics-changed', primary = next[0]) {
      this.displays = next;
      this.primary = primary;
      screen.emit(event);
      t.mock.timers.tick(120);
    },
    restart() {
      this.hud?.dispose();
      this.hud = installHudOverlay({
        app, mainWindow: main, screenApi: screen, Window: FakeOverlayWindow,
        product: { shortName: 'PRTS', mode: 'full' }, getGameBounds: () => f.game,
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
        onCloseWhileCollapsed: () => { f.restores++; },
        createPeekWatcher: (_key, onChange) => {
          f.peekCount++;
          f.peek = onChange;
          return { stop() { f.peekCount--; } };
        },
      });
    },
  };
  f.restart();
  t.after(() => {
    f.hud.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return f;
}

test('HUD rapid IPC toggles reuse one window, cancel hidden work and restore the collapsed drawer once', (t) => {
  const f = hudLayoutFixture(t, [hudDisplay(1)], { autoReady: false });
  const win = f.open();
  f.invoke('open', false);
  win.emit('ready-to-show');
  win.webContents.emit('did-finish-load');
  assert.equal(win.isVisible(), false);
  f.open();
  f.invoke('collapse', true);
  f.invoke('peek-key', 'alt');
  f.drag(117, 972);
  f.peek(true);
  assert.equal(win.bounds.y, 760);
  f.peek(false);
  for (let i = 0; i < 8; i++) {
    f.invoke('open', false);
    f.invoke('open', false);
    assert.equal(f.peekCount, 0);
    assert.equal(f.pushed.at(-1).open, win.isVisible());
    f.peek(true);
    assert.equal(f.hud.getState().peeking, false);
    f.open();
    f.open();
    assert.equal(f.peekCount, 1);
    assert.equal(f.pushed.at(-1).open, true);
    assert.equal(win.isVisible(), true);
    assert.deepEqual(win.bounds, { x: 117, y: 972, width: 580, height: 36 });
  }
  assert.equal(f.instances.length, 1);
  f.hud.openAtBounds({ x: 300, y: 25 }, { drawerCollapsed: true });
  f.invoke('open', false);
  f.invoke('open', false);
  assert.equal(f.restores, 1);
  f.open();
  assert.equal(win.bounds.y, 972);
  for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) {
    assert.equal(f.screen.listenerCount(name), 1);
    f.screen.emit(name);
  }
  const reads = f.screen.getAllDisplays.mock.callCount();
  f.hud.dispose();
  t.mock.timers.tick(30000);
  assert.equal(f.screen.getAllDisplays.mock.callCount(), reads);
  assert.deepEqual(f.screen.eventNames(), []);
  assert.equal(f.app.listenerCount('before-quit'), 0);
  assert.equal(f.handlers.size, 0);
  assert.equal(f.peekCount, 0);
  assert.equal(win.isDestroyed(), true);
  assert.deepEqual(f.read().userPosition, { x: 117, y: 972 });
});

test('HUD unplug, single-screen drag, replug and restart preserve independent preferences even with a new display id', (t) => {
  const a = hudDisplay(1);
  const b = hudDisplay(2, -1920, 0);
  const f = hudLayoutFixture(t, [a, b]);
  const win = f.open();
  f.invoke('content-height', { height: 34, width: 640, ribbon: true });
  f.drag(-1300, 310);
  f.hud.flushPersistedPrefs();
  const dual = f.read();
  const [dualKey] = Object.keys(dual.placementsByLayout);
  assert.equal(dual.lastUserPlacement.displayId, 2);
  assert.deepEqual(dual.lastUserPlacement.workArea, b.workArea);
  assert.equal(dual.lastUserPlacement.physicalSize, '1920x1080');
  const reads = f.screen.getAllDisplays.mock.callCount();
  f.displays = [a];
  for (let i = 0; i < 10; i++) f.screen.emit('display-metrics-changed');
  f.screen.emit('display-removed');
  win.bounds.x = 30;
  win.emit('moved');
  t.mock.timers.tick(119);
  assert.equal(f.screen.getAllDisplays.mock.callCount(), reads);
  t.mock.timers.tick(1);
  assert.equal(f.screen.getAllDisplays.mock.callCount(), reads + 1);
  assert.deepEqual(win.bounds, { x: 640, y: 0, width: 640, height: 34 });
  t.mock.timers.tick(1000);
  win.bounds.x = 32;
  win.emit('moved');
  f.hud.reassertTopmost({ ensureVisible: true });
  assert.equal(win.bounds.x, 640);
  f.hud.flushPersistedPrefs();
  assert.deepEqual(f.read(), dual);
  f.drag(410, 203);
  f.hud.flushPersistedPrefs();
  assert.deepEqual(f.read().placementsByLayout[dualKey], dual.lastUserPlacement);
  assert.equal(Object.keys(f.read().placementsByLayout).length, 2);
  const reconnected = { ...b, id: 202 };
  f.change([reconnected, a], 'display-added', a);
  assert.deepEqual(win.bounds, { x: -1300, y: 310, width: 640, height: 34 });
  f.hud.setTemporarilyHidden(true);
  f.change([a], 'display-removed');
  assert.equal(win.isVisible(), false);
  f.hud.setTemporarilyHidden(false);
  assert.equal(win.bounds.x, 410);
  f.change([a, b], 'display-added');
  assert.equal(win.bounds.x, -1300);
  f.invoke('open', false);
  f.change([a], 'display-removed');
  assert.equal(win.isVisible(), false);
  assert.equal(f.open().bounds.x, 410);
  f.invoke('recall');
  assert.equal(win.bounds.y, 0);
  f.restart();
  assert.equal(f.open().bounds.y, 0);
  f.change([a, b], 'display-added');
  assert.equal(f.hud.getWindow().bounds.x, -1300);
  assert.equal(f.hud.getWindow().bounds.y, 310);
});

test('HUD hidden crash and interrupted reload never resurrect a hidden or disposed window', (t) => {
  const f = hudLayoutFixture(t, [hudDisplay(1)]);
  const first = f.open();
  f.drag(290, 110);
  f.invoke('open', false);
  first.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.equal(first.isDestroyed(), true);
  assert.equal(f.hud.getState().open, false);
  const second = f.open();
  assert.equal(second.bounds.x, 290);
  second.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  f.invoke('open', false);
  t.mock.timers.tick(3000);
  assert.equal(second.isDestroyed(), true);
  assert.equal(second.calls.filter(c => c.method === 'loadURL').length, 1);
  const third = f.open();
  f.hud.setTemporarilyHidden(true);
  f.hud.dispose();
  t.mock.timers.tick(30000);
  assert.equal(third.calls.filter(c => c.method === 'showInactive').length, 1);
  assert.equal(f.instances.length, 3);
});

test('HUD legacy bottom ribbon position survives preset sizing, panel expansion and restart', (t) => {
  const f = hudLayoutFixture(t, [hudDisplay(1)], { prefs: JSON.stringify({ userPosition: { x: 700, y: 1000 } }) });
  for (let i = 0; i < 2; i++) {
    const win = f.open();
    assert.equal(win.bounds.y, 760);
    for (const [height, y] of [[34, 1000], [440, 600], [34, 1000]]) {
      f.invoke('content-height', { height, width: 640, ribbon: true });
      assert.equal(win.bounds.y, y);
    }
    f.restart();
    assert.deepEqual(f.read().userPosition, { x: 700, y: 1000 });
  }
});

test('HUD moves between right, left and above, follows primary swaps, DPI, changed resolution and work area', (t) => {
  const a = hudDisplay(1);
  const b = hudDisplay(2, 1920);
  const f = hudLayoutFixture(t, [a, b]);
  const win = f.open();
  f.drag(1920 + 670, 380);
  for (const [pixels, scale] of [[1920, 1.25], [2560, 1], [3840, 1.5], [3840, 1.75], [3840, 2]]) {
    const width = Math.round(pixels / scale);
    const height = Math.round(pixels * 9 / 16 / scale);
    const left = hudDisplay(2, -width, 0, width, height, scale);
    left.workArea.y = 40;
    f.change([a, left]);
    assert.equal(win.bounds.x, -width + Math.round((width - 580) / 2));
    assert.equal(win.bounds.y, 40 + Math.round((height - 40 - 280) / 2));
    const before = win.getBounds();
    f.invoke('collapse', true);
    assert.deepEqual(win.bounds, { ...before, height: 36 });
    f.invoke('collapse', false);
    assert.deepEqual(win.bounds, before);
  }
  const above = hudDisplay(2, 0, -1080);
  const third = hudDisplay(3, -1920);
  f.change([a, above, third], 'display-added');
  assert.equal(win.bounds.y, -700);
  f.drag(1325, -340);
  f.restart();
  const loaded = f.open();
  assert.equal(loaded.bounds.y, -340);
  const saved = f.read().lastUserPlacement;
  assert.equal(saved.anchorX, 'right');
  assert.equal(saved.anchorY, 'bottom');
  assert.equal(saved.fromRight, 15);
  assert.equal(saved.fromBottom, 20);
  const newPrimary = hudDisplay(2, 0, 0, 2560, 1440, 1.5);
  f.change([newPrimary, hudDisplay(1, 0, 1440), third]);
  assert.deepEqual(loaded.bounds, { x: 1965, y: 1100, width: 580, height: 280 });
  f.change([a, third, { ...above, label: 'Replaced', id: 22 }]);
  assert.equal(loaded.bounds.y, -340, 'physical size and internal flag identify the remaining panel');
  f.change([a, b]);
  assert.equal(loaded.bounds.x, 2590, 'exact layout wins over the latest drag');
  assert.equal(loaded.bounds.y, 380);
});

test('HUD invalid prefs, disconnected legacy positions, dock fallback priority and bounded debounced persistence', (t) => {
  const a = hudDisplay(1);
  const b = hudDisplay(2, 1920);
  const c = hudDisplay(3, 0, -1080);
  const f = hudLayoutFixture(t, [a, b, c], { prefs: '{broken' });
  f.game = b.bounds;
  f.main.getBounds = () => c.bounds;
  const win = f.open();
  assert.equal(win.bounds.x, 2590);
  f.game = null;
  f.invoke('recall');
  assert.equal(win.bounds.y, -1080);
  f.main.isMinimized = () => true;
  f.invoke('recall');
  assert.equal(win.bounds.y, 0);
  f.hud.dispose();
  fs.writeFileSync(f.file, JSON.stringify({
    userPosition: { x: -1360, y: 131 }, lastUserPlacement: { rx: -2 }, placementsByLayout: { '[bad]': {} },
  }));
  f.restart();
  assert.equal(f.open().bounds.y, 0);
  f.change([a, hudDisplay(2, -1920)]);
  assert.equal(f.hud.getWindow().bounds.x, -1360);
  f.hud.flushPersistedPrefs();
  const previous = f.read();
  for (let i = 0; i < 15; i++) {
    f.change([a, hudDisplay(i + 20, 1920)]);
    f.drag(2030 + i, 55);
  }
  assert.deepEqual(f.read(), previous);
  f.app.emit('before-quit');
  assert.equal(Object.keys(f.read().placementsByLayout).length, 12);
  assert.deepEqual(f.read().userPosition, { x: 2044, y: 55 });
});

test('game-overlay notifies onGameFocusRegained even when shop/companion overlay itself is hidden (lobby focus)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-go-focus-'));
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = {
    isDestroyed: () => false,
    webContents: { mainFrame, send: () => {} },
  };
  const handlers = new Map();
  let watcherOnUpdate = null;
  let focusRegainedCount = 0;
  try {
    const go = installGameOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
      globalShortcut: null,
      screenApi: {
        getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }],
        getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        screenToDipRect: (_w, r) => r,
      },
      product: { shortName: 'PRTS', mode: 'full' },
      safeGpu: false,
      userDataDir: tmpDir,
      onGameFocusRegained: () => { focusRegainedCount += 1; },
      createViewportWatcher: ({ onUpdate }) => {
        watcherOnUpdate = onUpdate;
        return { stop() {}, setShopCheckConfig: () => ({ seq: 1 }) };
      },
      Window: createFakeWindowClass({ autoReady: true }).FakeOverlayWindow,
    });
    assert.ok(watcherOnUpdate);
    // Game in background first (no shop / no match -> gameOverlay hidden)
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: false, prtsFocused: true, occluded: false, shopUiVisible: false });
    assert.equal(go.getState().visible, false);
    assert.equal(focusRegainedCount, 0);
    // User clicks Arknights lobby -> game becomes foreground while gameOverlay remains hidden
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, prtsFocused: false, occluded: false, shopUiVisible: false });
    assert.equal(go.getState().visible, false);
    assert.equal(focusRegainedCount, 1);
    go.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('game-overlay swallows rejected setVisualZoomLevelLimits promise without unhandledRejection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-go-zoom-reject-'));
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = {
    isDestroyed: () => false,
    webContents: { mainFrame, send: () => {} },
  };
  const handlers = new Map();
  let watcherOnUpdate = null;
  const rejections = [];
  const onReject = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onReject);
  try {
    const { FakeOverlayWindow } = createFakeWindowClass({ autoReady: true });
    class RejectingZoomWindow extends FakeOverlayWindow {
      constructor(opts) {
        super(opts);
        this.webContents.setVisualZoomLevelLimits = () => Promise.reject(new Error('Render frame was disposed before WebFrameMain could be accessed'));
      }
    }
    const go = installGameOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
      globalShortcut: null,
      screenApi: {
        getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }],
        getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        screenToDipRect: (_w, r) => r,
      },
      product: { shortName: 'PRTS', mode: 'full' },
      safeGpu: false,
      userDataDir: tmpDir,
      createViewportWatcher: ({ onUpdate }) => {
        watcherOnUpdate = onUpdate;
        return { stop() {}, setShopCheckConfig: () => ({ seq: 1 }) };
      },
      Window: RejectingZoomWindow,
    });
    go.syncCompanions({
      visible: true,
      view: 'bonds',
      rows: [{ seat: 1, name: '博士', level: 2, activeBonds: [] }],
    });
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, prtsFocused: false, occluded: false, shopUiVisible: false });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(rejections.length, 0, 'lockOverlayZoom must catch rejected setVisualZoomLevelLimits promise');
    go.dispose();
  } finally {
    process.removeListener('unhandledRejection', onReject);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('companionUiVisible auto-hides left companion strip when operator detail drawer opens without hiding active shop highlights', () => {
  // 1. Pure computeGameOverlayShouldShow contract
  const baseVp = {
    client: 'pc',
    dipRect: { x: 0, y: 0, width: 1920, height: 1080 },
    foreground: true,
    prtsFocused: false,
    occluded: false,
    prtsOccluded: false,
    shopUiVisible: false,
    companionUiVisible: true,
  };
  assert.equal(computeGameOverlayShouldShow({ enabled: true, viewport: baseVp, hasShopContent: false, hasCompanionContent: true }), true);
  assert.equal(
    computeGameOverlayShouldShow({ enabled: true, viewport: { ...baseVp, companionUiVisible: false }, hasShopContent: false, hasCompanionContent: true }),
    false,
    'when only companions are active and operator detail hides board HUD, overlay window should hide cleanly',
  );
  assert.equal(
    computeGameOverlayShouldShow({
      enabled: true,
      viewport: { ...baseVp, shopUiVisible: true, companionUiVisible: false },
      hasShopContent: true,
      hasCompanionContent: true,
    }),
    true,
    'when shop highlights are also active, overlay stays visible so renderer hides ONLY left companions',
  );
  assert.equal(
    computeGameOverlayShouldShow({
      enabled: true,
      viewport: { ...baseVp, companionUiVisible: false },
      hasShopContent: false,
      hasCompanionContent: true,
      picking: true,
    }),
    true,
    'manual calibration overrides companionUiVisible auto-hide',
  );

  // 2. End-to-end installGameOverlay + watcher checkCompanionUi toggling & IPC propagation
  const f = createFixture({ withShopCheckWatcher: true });
  try {
    f.overlay.syncCompanions({
      visible: true,
      view: 'bonds',
      rows: [{ seat: 1, name: '博士', shopLevel: 3, bonds: [] }],
    });
    assert.equal(f.shopConfigWrites.at(-1).checkCompanionUi, true, 'syncCompanions(visible) arms watcher checkCompanionUi');

    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: false, companionUiVisible: true, shopCheckSeq: 1,
    });
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.overlay.getState().companionUiVisible, true);

    // Clicking an operator opens the detail panel -> watcher reports companionUiVisible: false
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: false, companionUiVisible: false, shopCheckSeq: 1,
    });
    assert.equal(f.overlay.getState().visible, false);
    assert.equal(f.overlay.getState().companionUiVisible, false);

    // If shop is also open while operator detail is open, overlay window stays shown with viewport.companionUiVisible = false
    f.overlay.syncPayload({
      matchKey: 'm1',
      active: true,
      shopMarkers: [{ visualSlot: 5, kind: 'operator', name: '风絮', tier: 'key', badge: '核心', subtag: '' }],
      totalSlots: 5,
    });
    const seq = f.shopConfigWrites.at(-1).seq;
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: true, companionUiVisible: false, shopCheckSeq: seq,
    });
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.overlay.getState().companionUiVisible, false);
    const lastPush = f.instances[0].sent.filter(s => s.channel === 'game-overlay-payload-push').at(-1);
    assert.ok(lastPush, 'should send game-overlay-payload-push to overlay window');
    assert.equal(lastPush.payload.viewport.companionUiVisible, false);

    // Pressing ESC closes operator detail -> companionUiVisible returns true immediately
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 1920, height: 1080,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: true, companionUiVisible: true, shopCheckSeq: seq,
    });
    assert.equal(f.overlay.getState().companionUiVisible, true);

    // Turning off companions disarms checkCompanionUi
    f.overlay.syncCompanions({ visible: false, view: 'off', rows: [] });
    assert.equal(f.shopConfigWrites.at(-1).checkCompanionUi, false);

    assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /companionUiVisible = validScene && companionGate\.CompanionVisible\(companionArmed, windowClear, sampledCompanion, false,\s+sceneGate.BlocksCompanion\)/);
    assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /bool windowClear = foregroundClear && !inFocusSettle;/);
    assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /EvaluateOperatorDetailBlueBar/);
    assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /EvaluateBoardHudState/);
    assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /IsRoiCoveredByOwnPrtsWindow/);
    assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /for \(int yRef = 430; yRef <= 735; yRef \+= 3\)/);
    assert.doesNotMatch(PS_VIEWPORT_WATCHER_SCRIPT, /CompanionVisible\([^)]*sceneMask|SetWindowDisplayAffinity/);
  } finally {
    f.cleanup();
  }
});

test('PC black-bar trim threshold ignores maximized 16:9 windowed ratios and Alt+Tab focus regain avoids duplicate HUD topmost spam', () => {
  // 1. C# watcher anti-false-trim & Alt+Tab settle guards
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /BLACK_BAR_WIDE_ASPECT_MIN = 1\.98/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /FOCUS_SETTLE_GRACE_MS = 450/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ShouldCheckPcBlackBars/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /MeasureBlackBars/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /trimConfirmStreak/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /MultitaskingViewFrame/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /TaskSwitcherWnd/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /XamlExplorerHostIslandWindow/);
  assert.match(PS_VIEWPORT_WATCHER_SCRIPT, /ForegroundStaging/);

  // 2. Compile & run C# ShouldCheckPcBlackBars directly on Windows to lock exact aspect bounds
  if (process.platform === 'win32') {
    const startIdx = PS_VIEWPORT_WATCHER_SCRIPT.indexOf("$cs = @'");
    const endIdx = PS_VIEWPORT_WATCHER_SCRIPT.indexOf("\n'@\nAdd-Type");
    assert.ok(startIdx >= 0 && endIdx > startIdx, 'extract C# block from PS_VIEWPORT_WATCHER_SCRIPT');
    const csCode = PS_VIEWPORT_WATCHER_SCRIPT.slice(startIdx + "$cs = @'".length, endIdx);
    const probeScript = [
      "$ErrorActionPreference = 'Stop'",
      "$cs = @'",
      csCode,
      "'@",
      'Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop',
      '$res = @{',
      '  win2kMax = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(2560, 1404)',
      '  win2kTaskbar = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(2560, 1369)',
      '  win1080Max = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(1920, 1009)',
      '  full169 = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(2560, 1440)',
      '  uw2560 = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(2560, 1080)',
      '  uw3440 = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(3440, 1440)',
      '  tall1610 = [PrtsGameViewportWatcher]::ShouldCheckPcBlackBars(2560, 1600)',
      '}',
      '$res | ConvertTo-Json -Compress',
    ].join('\n');
    const csTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-go-cs-'));
    const psFile = path.join(csTmpDir, 'probe.ps1');
    let out = '';
    try {
      fs.writeFileSync(psFile, `\uFEFF${probeScript}`, 'utf8');
      out = execFileSync(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile],
        { encoding: 'utf8', timeout: 30000 },
      );
    } finally {
      fs.rmSync(csTmpDir, { recursive: true, force: true });
    }
    const parsed = JSON.parse(out.trim());
    assert.equal(parsed.win2kMax, false, '2560x1404 (maximized 2K windowed) must NEVER trigger pillarbox black-bar trim');
    assert.equal(parsed.win2kTaskbar, false, '2560x1369 must NEVER trigger pillarbox black-bar trim');
    assert.equal(parsed.win1080Max, false, '1920x1009 must NEVER trigger pillarbox black-bar trim');
    assert.equal(parsed.full169, false, '2560x1440 (16:9) must not check black bars');
    assert.equal(parsed.uw2560, true, '2560x1080 (21:9) remains eligible for true black-bar check');
    assert.equal(parsed.uw3440, true, '3440x1440 (21:9) remains eligible for true black-bar check');
    assert.equal(parsed.tall1610, true, '2560x1600 (16:10) remains eligible for true letterbox check');
  }

  // 3. When onGameFocusRegained is supplied, regainedFocus must NOT ALSO trigger redundant hudWin.moveTop() inside reconcileWindow
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-go-dedup-'));
  const mainFrame = { url: 'prts://app/' };
  const mainWindow = { isDestroyed: () => false, webContents: { mainFrame, send: () => {} } };
  let watcherOnUpdate = null;
  let hudMoveTopCount = 0;
  let focusHookCount = 0;
  const fakeHud = {
    isDestroyed: () => false,
    isVisible: () => true,
    setAlwaysOnTop: () => {},
    moveTop: () => { hudMoveTopCount += 1; },
    webContents: { mainFrame, send: () => {} },
  };
  try {
    const go = installGameOverlay({
      app: { getPath: () => tmpDir, commandLine: { hasSwitch: () => false } },
      mainWindow,
      ipcMain: { handle: () => {}, removeHandler: () => {} },
      globalShortcut: null,
      screenApi: {
        getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }],
        getDisplayMatching: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }),
        screenToDipRect: (_w, r) => r,
      },
      product: { shortName: 'PRTS', mode: 'full' },
      safeGpu: false,
      userDataDir: tmpDir,
      getHudWindow: () => fakeHud,
      onGameFocusRegained: () => { focusHookCount += 1; },
      createViewportWatcher: ({ onUpdate }) => {
        watcherOnUpdate = onUpdate;
        return { stop() {}, setShopCheckConfig: () => ({ seq: 1 }) };
      },
      Window: createFakeWindowClass({ autoReady: true }).FakeOverlayWindow,
    });
    go.syncCompanions({ visible: true, view: 'bonds', rows: [{ seat: 1, name: '博士', shopLevel: 2, bonds: [] }] });
    // Initial visible match frame so overlayWindow is already mounted & ready
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, prtsFocused: false, occluded: false, shopUiVisible: false, companionUiVisible: true });
    // Alt+Tab away -> overlay hidden
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: false, prtsFocused: false, occluded: true, shopUiVisible: false, companionUiVisible: true });
    hudMoveTopCount = 0;
    focusHookCount = 0;
    // Alt+Tab back -> overlay shows via showInactive(), focusHook runs ONCE, NO duplicate raiseHudAboveOverlay()!
    watcherOnUpdate({ client: 'pc', x: 0, y: 0, width: 1920, height: 1080, foreground: true, prtsFocused: false, occluded: false, shopUiVisible: false, companionUiVisible: true });
    assert.equal(focusHookCount, 1);
    assert.equal(hudMoveTopCount, 0, 'reconcileWindow must not redundantly moveTop HUD when onGameFocusRegained handles it');
    go.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.2.6 overlay resilience: shopProtocolPriority HDR fallback, companionLockVisible main-process bypass, enableLargerThanScreen, DIP autoInsets, and C# 21:9/anchor checks', async () => {
  // 1. Protocol-priority auto-degradation when GDI never confirms (e.g. Windows HDR / color filter)
  const f = createFixture({
    withShopCheckWatcher: true,
    shopProtocolFallbackMs: 40,
    screenApi: {
      screenToDipRect: (_w, rect) => ({
        x: Math.round(rect.x / 1.25),
        y: Math.round(rect.y / 1.25),
        width: Math.round(rect.width / 1.25),
        height: Math.round(rect.height / 1.25),
      }),
    },
  });
  try {
    f.emitViewport({
      client: 'pc',
      x: 0,
      y: 0,
      width: 2560,
      height: 1440,
      foreground: true,
      prtsFocused: false,
      occluded: false,
      shopUiVisible: false,
      companionUiVisible: true,
      autoInsetLeft: 250,
      autoInsetRight: 250,
      autoAnchorLocked: true,
    });
    const st0 = f.overlay.getState();
    assert.equal(st0.physicalWidth, 2560);
    assert.equal(st0.physicalHeight, 1440);
    assert.equal(st0.dpiScalePct, 125);
    assert.deepEqual(st0.autoInsets, { locked: true, left: 200, right: 200, physicalLeft: 250, physicalRight: 250 });

    // Shop payload arrives; watcher keeps returning shopUiVisible: false (simulating HDR GDI failure)
    f.invoke('game-overlay-payload', {
      matchKey: 'hdr-match-1',
      active: true,
      totalSlots: 5,
      shopMarkers: [{ visualSlot: 5, kind: 'operator', name: '风絮', tier: 'key', badge: '★ 核心', subtag: '' }],
    });
    const gateSeq = f.shopConfigWrites.at(-1).seq;
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 2560, height: 1440,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: false, companionUiVisible: true, shopCheckSeq: gateSeq,
    });
    assert.equal(f.overlay.getState().visible, false);

    // After fallback window (40ms), protocol-priority automatically engages & reveals shop overlay!
    await new Promise(resolve => setTimeout(resolve, 90));
    assert.equal(f.overlay.getState().shopVisualDegraded, true);
    assert.equal(f.overlay.getState().shopUiVisible, true);
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.instances[0].options.enableLargerThanScreen, true);

    // 2. companionLockVisible keeps main overlayWindow visible even when companionUiVisible === false
    f.invoke('game-overlay-payload', { active: false, shopMarkers: [] });
    f.invoke('game-overlay-companions', {
      visible: true,
      view: 'bonds',
      lockVisible: true,
      rows: [{ seat: 1, name: '1P', shopLevel: 2, bonds: [] }],
    });
    f.emitViewport({
      client: 'pc', x: 0, y: 0, width: 2560, height: 1440,
      foreground: true, prtsFocused: false, occluded: false,
      shopUiVisible: false, companionUiVisible: false,
    });
    assert.equal(f.overlay.getState().visible, true);
    f.invoke('game-overlay-companions', {
      visible: true,
      view: 'bonds',
      lockVisible: false,
      rows: [{ seat: 1, name: '1P', shopLevel: 2, bonds: [] }],
    });
    assert.equal(f.overlay.getState().visible, false);
  } finally {
    f.cleanup();
  }

  // 3. C# DetectPcHorizontalAnchor + EvaluateShopUi on 21:9 ultrawide (3440x1440)
  if (process.platform === 'win32') {
    const { spawnSync } = require('node:child_process');
    const csMatch = PS_VIEWPORT_WATCHER_SCRIPT.match(/\$cs = @'\r?\n([\s\S]*?)\r?\n'@/);
    assert.ok(csMatch);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-go-v326-cs-'));
    try {
      const csPath = path.join(tmpDir, 'watcher.cs');
      fs.writeFileSync(csPath, csMatch[1], 'utf8');
      const psScript = `
        $code = Get-Content -LiteralPath '${csPath.replace(/'/g, "''")}' -Raw -Encoding UTF8
        Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop
        $fullW = 3440; $fullH = 1440; $inset = [PrtsGameViewportWatcher]::ResolveUltraWideHorizontalInset($fullW, $fullH)
        $capW = 900; $capH = 200
        $buf = New-Object byte[] ($capW * $capH * 4)
        for ($i = 0; $i -lt $buf.Length; $i += 4) { $buf[$i] = 30; $buf[$i+1] = 30; $buf[$i+2] = 30; $buf[$i+3] = 255 }
        $baseScale = [Math]::Min(($fullW - $inset * 2) / 1920.0, $fullH / 1080.0)
        # Paint synthetic crimson exit door at inset + 105.6*baseScale (width 80*baseScale)
        $x0 = [int][Math]::Round($inset + (105.6 - 40.0) * $baseScale)
        $x1 = [int][Math]::Round($inset + (105.6 + 40.0) * $baseScale)
        $y0 = [int][Math]::Round(36.0 * $baseScale)
        $y1 = [int][Math]::Round(118.0 * $baseScale)
        for ($py = $y0; $py -le $y1; $py++) {
          for ($px = $x0; $px -le $x1; $px++) {
            $off = ($py * $capW + $px) * 4
            $buf[$off] = 28; $buf[$off+1] = 32; $buf[$off+2] = 185; $buf[$off+3] = 255
          }
        }
        $detL = 0; $detR = 0
        $ok = [PrtsGameViewportWatcher]::DetectPcHorizontalAnchor($buf, $capW, $capH, $fullW, $fullH, [ref]$detL, [ref]$detR)
        Write-Output "$ok|$inset|$detL|$detR"
      `;
      const res = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], { encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      const [okStr, insetStr, detLStr, detRStr] = res.stdout.trim().split('|');
      assert.equal(okStr, 'True');
      const expectedInset = Number(insetStr);
      assert.ok(expectedInset > 200, `21:9 inset should be >200px, got ${expectedInset}`);
      assert.ok(Math.abs(Number(detLStr) - expectedInset) <= 6, `detected left inset ${detLStr} should match ${expectedInset}`);
      assert.ok(Math.abs(Number(detRStr) - expectedInset) <= 6, `detected right inset ${detRStr} should match ${expectedInset}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});


test('shop fallback waits for the window, rearms after occlusion and resets on a new match only', async () => {
  const f = createFixture({ withShopCheckWatcher: true, shopProtocolFallbackMs: 30 });
  const wait = () => new Promise(resolve => setTimeout(resolve, 65));
  const payload = matchKey => f.invoke('game-overlay-payload', {
    matchKey, active: true, totalSlots: 5,
    shopMarkers: [{ visualSlot: 5, kind: 'operator', name: 'test', tier: 'key' }],
  });
  const viewport = extra => f.emitViewport({
    client: 'pc', hwnd: 17, x: 0, y: 0, width: 1920, height: 1080,
    foreground: true, occluded: false, shopUiVisible: false, shopCheckSeq: f.shopConfigWrites.at(-1).seq, ...extra,
  });
  try {
    payload('first');
    await wait();
    assert.equal(f.overlay.getState().shopVisualDegraded, false);
    viewport({ dragging: true, shopColdPause: true });
    await wait();
    assert.equal(f.overlay.getState().shopVisualDegraded, false, 'a cold unconfirmed shelf waits for the first grid');
    viewport({ shopColdPause: true });
    await wait();
    assert.equal(f.overlay.getState().visible, false, 'wait for the release animation before starting fallback');
    viewport({});
    await wait();
    assert.equal(f.overlay.getState().visible, true, 'a late game window must get a new countdown');
    f.invoke('game-overlay-prefs', { shopProtocolPriority: false });
    assert.equal(f.overlay.getState().visible, false, 'disabling fallback cannot leave a synthesized true flag');
    f.invoke('game-overlay-prefs', { shopProtocolPriority: true });
    viewport({ shopUiVisible: true });
    assert.equal(f.overlay.getState().shopVisualConfirmed, true);
    viewport({});
    await wait();
    assert.equal(f.overlay.getState().visible, false, 'do not undo a real shop collapse');
    f.invoke('game-overlay-prefs', { shopProtocolPriority: false });
    viewport({ shopUiVisible: true, shopCaptureFailed: true });
    await wait();
    assert.equal(f.overlay.getState().shopVisualConfirmed, false, 'capture failure cannot be counted as detection');
    assert.equal(f.overlay.getState().visible, false, 'failed capture must respect disabled protocol fallback');
    f.invoke('game-overlay-prefs', { shopProtocolPriority: true });
    await wait();
    assert.equal(f.overlay.getState().shopVisualDegraded, true, 'persistent capture failure may fall back after a prior match hit');
    viewport({ shopUiVisible: true });
    assert.equal(f.overlay.getState().shopVisualConfirmed, true);
    assert.equal(f.overlay.getState().shopVisualDegraded, false);
    payload('next');
    assert.equal(f.overlay.getState().shopVisualConfirmed, false);
    viewport({ occluded: true });
    await wait();
    assert.equal(f.overlay.getState().shopVisualDegraded, false);
    viewport({});
    await wait();
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.overlay.getState().shopVisualDegraded, true);
    viewport({ shopUiVisible: true, shopCheckSeq: 0 });
    assert.equal(f.overlay.getState().shopVisualConfirmed, false, 'a stale reply cannot confirm a new match');
    viewport({ shopUiVisible: true });
    assert.equal(f.overlay.getState().shopVisualDegraded, false);
    assert.equal(f.overlay.getState().shopVisualConfirmed, true);
  } finally { f.cleanup(); }
});

test('board and shop fits travel independently through IPC and are reprojected from physical px after DPI changes', () => {
  const screen = new EventEmitter();
  let dpi = 1;
  screen.screenToDipRect = (_win, r) => ({ ...r, width: Math.round(r.width / dpi), height: Math.round(r.height / dpi) });
  const f = createFixture({ screenApi: screen, withShopCheckWatcher: true });
  try {
    const frame = { client: 'pc', x: 0, y: 0, width: 3440, height: 1440, foreground: true,
      autoAnchorLocked: true, autoInsetLeft: 150, autoInsetRight: 272, boardUiScale: 95, shopInset: 270, shopUiScale: 90 };
    f.invoke('game-overlay-companions', { visible: true, view: 'bonds', rows: [{ seat: 1, bonds: [] }] });
    f.emitViewport(frame);
    for (dpi of [1.25, 1.5, 2, 1]) {
      screen.emit('display-metrics-changed');
      const state = f.overlay.getState();
      assert.equal(state.autoInsets.left, Math.round(150 / dpi));
      assert.equal(state.autoInsets.right, Math.round(272 / dpi));
      assert.equal(state.shopInsets.right, Math.round(270 / dpi));
      assert.equal(state.shopInsets.uiScale, 90);
      assert.equal(state.autoInsets.uiScale, 95);
    }
    const reliable = f.overlay.getState().autoInsets;
    for (let i = 0; i < 12; i++) f.emitViewport({ ...frame, autoAnchorLocked: false, shopUiScale: 100 });
    assert.deepEqual(f.overlay.getState().autoInsets, reliable, 'unknown frames do not expire the last reliable left fit');
    assert.equal(f.overlay.getState().shopInsets.uiScale, 100);
    const last = f.instances[0].sent.filter(msg => msg.channel === 'game-overlay-payload-push').at(-1);
    assert.equal(last.payload.shopInsets.uiScale, 100);
    assert.deepEqual(last.payload.autoInsets, reliable);
    f.emitViewport({ ...frame, hwnd: 2, autoAnchorLocked: false });
    assert.equal(f.overlay.getState().autoInsets, null, 'a real target change clears unpinned detections');
    assert.equal(f.instances[0].sent.filter(msg => msg.channel === 'game-overlay-payload-push').at(-1).payload.autoInsets, null);
  } finally { f.cleanup(); }
});

test('shop position lock follows the physical viewport, not the left bar, visibility or DPI', () => {
  let dpi = 1;
  const screen = new EventEmitter();
  screen.screenToDipRect = (_, rect) => ({ ...rect, width: rect.width / dpi, height: rect.height / dpi });
  const f = createFixture({ screenApi: screen, withShopCheckWatcher: true });
  const state = () => f.overlay.getState();
  const emit = patch => f.emitViewport({ client: 'pc', hwnd: 7, x: 30, y: 40, width: 3440, height: 1440,
    foreground: true, shopCheckSeq: f.shopConfigWrites.at(-1).seq, shopUiVisible: true,
    autoAnchorLocked: true, autoInsetLeft: 55, autoInsetRight: 0, boardUiScale: 95,
    shopInset: 260, shopUiScale: 90, ...patch });
  const payload = { active: true, shopMarkers: [{ visualSlot: 3, name: 'test' }], totalSlots: 4,
    shopCalibration: { scale: 99, offsetX: 12, offsetY: -4 } };
  try {
    f.invoke('game-overlay-payload', payload);
    emit({});
    const baseline = state().shopInsets;
    assert.equal(baseline.uiScale, 90);
    f.invoke('game-overlay-prefs', { shopPositionLocked: true }, f.hudWindow.webContents);
    for (const sent of [f.mainSent, f.hudSent]) {
      assert.equal(sent.at(-1).payload.shopPositionLocked, true);
      assert.equal(sent.at(-1).payload.shopPositionPins, undefined);
      assert.equal(sent.at(-1).payload.prefs.shopPositionPins, undefined);
    }
    emit({ shopInset: -1, shopUiScale: 0, shopUiVisible: false });
    assert.equal(state().visible, false, 'a position lock never forces the shelf to stay open');
    assert.deepEqual(state().shopInsets, baseline);
    emit({ x: 200, shopInset: 4, shopUiScale: 100, autoInsetLeft: 15 });
    assert.deepEqual(state().shopInsets, baseline);
    assert.equal(state().autoInsets.left, 15);
    const session = startSession(f);
    f.invoke('game-overlay-payload', { ...payload, shopCalibration: { ...payload.shopCalibration, offsetX: 22 } });
    const preview = f.instances[0].sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1).payload;
    assert.equal(preview.pickTarget, 'shop');
    assert.equal(preview.payload.shopCalibration.offsetX, 22, 'manual tweaks still pass through');
    assert.deepEqual(preview.shopInsets, baseline);
    cancelSession(f, session.pickId);
    dpi = 2;
    screen.emit('display-metrics-changed');
    assert.equal(state().shopInsets.right, 130);
    emit({ width: 2560, shopInset: -1, shopUiScale: 0 });
    assert.equal(state().shopInsets, null, 'a resize cannot reuse the old fit');
    assert.equal(state().shopPositionLocked, false);
    emit({ width: 2560, shopInset: 0, shopUiScale: 95 });
    assert.equal(state().shopPositionLocked, false, 'a fresh resolution cannot silently inherit a lock');
    f.invoke('game-overlay-prefs', { shopPositionLocked: true });
    emit({ width: 2560, shopInset: 20, shopUiScale: 90 });
    assert.equal(state().shopInsets.uiScale, 95);
    emit({ client: 'mumu', shopInset: 36 });
    assert.equal(state().shopInsets.right, 18, 'different client uses its own fit');
    assert.equal(state().shopPositionLocked, false);
    emit({ client: 'none' });
    emit({ hwnd: 17, shopInset: 0, shopUiScale: 100 });
    assert.equal(state().shopInsets.right, 130, 'restoring same layout restores its own grid');
    f.invoke('game-overlay-prefs', { shopPositionLocked: false });
    assert.equal(state().shopInsets.right, 0);
    assert.equal(state().shopInsets.uiScale, 100, 'unlock immediately resumes current detection');
    assert.equal(state().shopPositionLocked, false);
  } finally { f.cleanup(); }
});

test('explicit lock survives restart including standard position, ignores injected pins, and respects manual scale', () => {
  for (const detected of [true, false]) {
    const f = createFixture();
    let restored;
    const frame = { client: 'pc', hwnd: 1, width: 2000, height: 1125, x: 0, y: 0, foreground: true };
    try {
      f.emitViewport({ ...frame, shopInset: detected ? 0 : -1, shopUiScale: detected ? 90 : 0 });
      f.invoke('game-overlay-prefs', { shopPositionLocked: true, shopPositionPins: [{ ...frame, inset: 99, uiScale: 95 }] });
      assert.equal(f.overlay.getState().shopPositionLocked, detected, 'no implicit standard lock');
      if (!detected) f.invoke('game-overlay-prefs', { shopPositionLocked: true, confirmStandard: true });
      assert.equal(f.overlay.getState().shopPositionLocked, true);
      const baseline = f.overlay.getState().shopInsets;
      assert.equal(baseline.uiScale, detected ? 90 : 100);
      f.overlay.dispose();
      let sample;
      const handlers = new Map();
      restored = installGameOverlay({ app: f.app, mainWindow: f.mainWindow,
        ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
        globalShortcut: null, createViewportWatcher: options => { sample = options.onUpdate; return { stop() {} }; } });
      sample({ ...frame, hwnd: 9, shopInset: 40, shopUiScale: 95 });
      assert.equal(restored.getState().shopPositionLocked, true);
      assert.deepEqual(restored.getState().shopInsets, baseline);
      const sender = f.mainWindow.webContents;
      handlers.get('game-overlay-prefs')({ sender, senderFrame: sender.mainFrame }, { uiScale: 96 });
      assert.equal(restored.getState().uiScale, 96);
      sample({ ...frame, shopInset: 60, shopUiScale: 90 });
      assert.equal(restored.getState().shopPositionLocked, true);
      assert.deepEqual(restored.getState().shopInsets, baseline, 'a manual override cannot replace the pin with standard');
      const auto = handlers.get('game-overlay-prefs')({ sender, senderFrame: sender.mainFrame }, { uiScale: 100 });
      assert.equal(auto.shopPositionLocked, true);
      assert.deepEqual(auto.shopInsets, baseline);
    } finally { restored?.dispose(); f.cleanup(); }
  }
});

const gameFrame = { client: 'pc', hwnd: 10, width: 1920, height: 1080, x: 10, y: 20, foreground: true };
const standardInsets = { locked: true, left: 0, right: 0, physicalLeft: 0, physicalRight: 0, uiScale: 100 };
const fittedFrame = { ...gameFrame, autoAnchorLocked: true, autoInsetLeft: 48, autoInsetRight: 11,
  boardUiScale: 97, shopInset: 60, shopUiScale: 93 };
const neutralCalibration = { companionOffsetX: 0, companionOffsetY: 0, companionScale: 100,
  shopOffsetX: 0, shopOffsetY: 0, shopScale: 100 };
const legacyCalibration = { companionOffsetX: -25, companionOffsetY: 4, companionScale: 95,
  shopOffsetX: 8, shopOffsetY: -6, shopScale: 101 };

function startSession(f, sender) {
  const { clientSource: client, physicalWidth: width, physicalHeight: height } = f.overlay.getState();
  return f.invoke('game-overlay-prefs', {
    pickAction: 'start', pickTarget: 'shop', ...(client && width && height ? { expectedFrame: { client, width, height } } : {}),
  }, sender);
}

function sendDraft(f, pickId, values = neutralCalibration, pickTarget = 'shop', pickTargets = []) {
  return f.invoke('game-overlay-prefs', { pickAction: 'draft', pickId, pickTarget, pickTargets, pickPartial: false, ...values },
    f.overlay.getWindow().webContents);
}

function cancelSession(f, pickId) {
  return f.invoke('game-overlay-prefs', { pickTarget: null, pickId });
}

function lastOverlayPush(win) {
  return win.sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1).payload;
}

function ignoresMouse(win) {
  return win.calls.filter(c => c.method === 'setIgnoreMouseEvents').at(-1).args[0];
}

test('R5: no window means no lock, no implicit standard pin, no raw geometry or echo broadcasts', () => {
  const f = createFixture();
  const edit = patch => f.invoke('game-overlay-prefs', patch);
  try {
    const locks = { companionPositionLocked: true, shopPositionLocked: true };
    const original = f.overlay.getState();
    assert.deepEqual(edit({ ...locks, confirmStandard: true, shopScale: 99 }), original);
    assert.deepEqual(edit({ pickTarget: 'left' }), original);
    assert.equal(f.mainSent.length, 0);
    f.emitViewport(gameFrame);
    const none = f.overlay.getState();
    assert.equal(none.activeCalibration, undefined, 'legacy payload remains authoritative until initialization');
    assert.equal(none.companionPositionLocked, false);
    assert.equal(none.shopPositionLocked, false);
    const sent = f.mainSent.length;
    assert.deepEqual(edit({ ...locks, companionOffsetX: 20, confirmStandard: 1,
      calibrationInitialized: true, calibrationProfiles: [{ ...gameFrame, left: { pin: 'standard' } }],
      shopPositionPins: [{ ...gameFrame, inset: 11, uiScale: 90 }] }), none);
    assert.equal(f.mainSent.length, sent);
    const confirmed = edit({ ...locks, confirmStandard: true });
    assert.equal(confirmed.companionPositionLocked, true);
    assert.equal(confirmed.shopPositionLocked, true);
    f.emitViewport(fittedFrame);
    assert.deepEqual(f.overlay.getState().autoInsets, standardInsets);
    assert.deepEqual(f.overlay.getState().shopInsets, standardInsets);
    const count = f.mainSent.length;
    edit(locks);
    edit(confirmed.prefs);
    assert.equal(f.mainSent.length, count, 'replayed switches and invisible detections do not loop');
    assert.equal(edit({ companionPositionLocked: false }).autoInsets.uiScale, 97);
    assert.equal(edit({ shopPositionLocked: false }).shopInsets.uiScale, 93);
    f.emitViewport({ ...gameFrame, minimized: true });
    assert.equal(edit({ ...locks, confirmStandard: true }).shopPositionLocked, false);
  } finally { f.cleanup(); }
});

test('R5: stale frame edits and stale fallback confirmations never reach another profile', () => {
  const f = createFixture();
  const expectedFrame = { client: gameFrame.client, width: gameFrame.width, height: gameFrame.height };
  const edit = patch => f.invoke('game-overlay-prefs', { expectedFrame, ...patch });
  try {
    f.emitViewport({ ...fittedFrame, boardUiScale: 0 });
    assert.equal(edit({ companionPositionLocked: true }).companionPositionLocked, false);
    f.emitViewport(fittedFrame);
    assert.equal(edit({ companionPositionLocked: true, confirmStandard: true }).companionPositionLocked, false);
    assert.equal(edit({ companionPositionLocked: true }).companionPositionLocked, true);
    assert.equal(edit({ shopOffsetX: 8 }).activeCalibration.shopOffsetX, 8);
    for (const other of [{ width: 1600 }, { height: 900 }, { client: 'mumu' }]) {
      f.emitViewport({ ...fittedFrame, ...other });
      const before = f.overlay.getState();
      assert.deepEqual(edit({ shopOffsetX: 42 }), before);
      assert.deepEqual(edit({ companionPositionLocked: true }), before);
      assert.deepEqual(edit({ pickAction: 'start', pickTarget: 'shop' }), before);
      assert.deepEqual(edit({ resetCalibration: 'shop' }), before);
    }
    f.emitViewport(fittedFrame);
    assert.equal(f.overlay.getState().activeCalibration.shopOffsetX, 8);
  } finally { f.cleanup(); }
});

test('R5: R4 shelf pins and a one-time legacy seed survive startup races without leaking across environments', () => {
  for (const seedFirst of [true, false]) {
    const f = createFixture({ initialPrefs: { shopPositionLocked: true, shopPositionPins: [
      { ...gameFrame, inset: 32, uiScale: 95 },
      { ...gameFrame, client: 'mumu', inset: -1, uiScale: 100 },
      { ...gameFrame, client: 'ldplayer', inset: 3000, uiScale: 100 },
    ] } });
    const seed = { seedCalibration: legacyCalibration };
    const edit = patch => f.invoke('game-overlay-prefs', patch);
    try {
      f.invoke('game-overlay-prefs', { seedCalibration: neutralCalibration }, f.hudWindow.webContents);
      if (seedFirst) {
        edit(seed);
        edit({ seedCalibration: neutralCalibration });
        f.emitViewport({ ...gameFrame, client: 'none' });
        f.emitViewport({ ...gameFrame, width: 1234, dragging: true });
        assert.equal(f.overlay.getState().activeCalibration, undefined);
      }
      f.emitViewport(fittedFrame);
      assert.equal(f.overlay.getState().shopInsets.right, 32);
      f.emitViewport({ ...fittedFrame, client: 'mumu' });
      if (!seedFirst) edit(seed);
      const other = f.overlay.getState();
      assert.deepEqual(other.activeCalibration, neutralCalibration);
      assert.equal(other.shopPositionLocked, true);
      assert.deepEqual(other.shopInsets, standardInsets, 'legacy standard excludes the newly detected inset');
      f.emitViewport({ ...fittedFrame, client: 'ldplayer' });
      assert.equal(f.overlay.getState().shopPositionLocked, false);
      f.emitViewport({ ...gameFrame, hwnd: 77 });
      assert.deepEqual(f.overlay.getState().activeCalibration, legacyCalibration);
      assert.equal(f.overlay.getState().canUndoShop, false);
      assert.equal(edit({ shopOffsetY: 15 }).activeCalibration.companionOffsetX, -25);
      assert.equal(edit({ seedCalibration: neutralCalibration }).activeCalibration.shopOffsetY, 15);
      assert.deepEqual(edit({ undoCalibration: 'shop' }).activeCalibration, legacyCalibration);
    } finally { f.cleanup(); }
  }
});

test('R5: per-client physical profiles, asymmetric locks, DPI, independent reset/undo and IPC parity after restart', () => {
  let dpi = 1;
  const screen = new EventEmitter();
  screen.screenToDipRect = (_, r) => ({ ...r, width: r.width / dpi, height: r.height / dpi });
  const f = createFixture({ screenApi: screen });
  const edit = patch => f.invoke('game-overlay-prefs', patch);
  let restored;
  try {
    f.emitViewport(fittedFrame);
    edit({ seedCalibration: legacyCalibration });
    f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] }, shopCalibration: { offsetX: 99 } });
    edit({ shopPositionLocked: true, shopOffsetY: -10 });
    edit({ companionPositionLocked: true, companionScale: 96 });
    const moved = { ...fittedFrame, autoInsetLeft: 22, autoInsetRight: 3, shopInset: 12, boardUiScale: 90 };
    f.emitViewport(moved);
    edit({ uiScale: 91 });
    edit({ uiScale: 100 });
    dpi = 2;
    screen.emit('display-metrics-changed');
    const locked = f.overlay.getState();
    assert.deepEqual(locked.autoInsets, { locked: true, left: 24, right: 6, physicalLeft: 48, physicalRight: 11, uiScale: 97 });
    assert.equal(locked.shopInsets.right, 30);
    assert.equal(locked.shopInsets.uiScale, 93);
    assert.deepEqual(locked.activeCalibration, { ...legacyCalibration, shopOffsetY: -10, companionScale: 96 });
    assert.ok(locked.canUndoLeft && locked.canUndoShop);
    const push = lastOverlayPush(f.instances[0]);
    for (const key of ['autoInsets', 'shopInsets', 'activeCalibration', 'companionPositionLocked', 'shopPositionLocked',
      'canUndoLeft', 'canUndoShop', 'pickId', 'pickTarget']) assert.deepEqual(push[key], locked[key], key);
    for (const obj of [locked, push, f.mainSent.at(-1).payload, f.hudSent.at(-1).payload]) {
      assert.doesNotMatch(JSON.stringify(obj), /PositionPins|calibrationProfiles|calibrationInitialized|"pin"|"undo"/);
      assert.equal(obj.prefs.shopPositionLocked, true);
      assert.equal(obj.prefs.companionPositionLocked, true);
    }
    const reset = edit({ resetCalibration: 'left' });
    assert.equal(reset.companionPositionLocked, false);
    assert.equal(reset.autoInsets.physicalLeft, 22, 'reset resumes current detection');
    assert.equal(reset.shopPositionLocked, true);
    assert.deepEqual(reset.activeCalibration, { ...locked.activeCalibration, companionScale: 100, companionOffsetX: 0, companionOffsetY: 0 });
    for (const change of [{ client: 'mumu' }, { width: 1921 }, { height: 1079 }]) {
      f.emitViewport({ ...fittedFrame, ...change });
      const fresh = edit({ undoCalibration: 'left' });
      assert.deepEqual(fresh.activeCalibration, neutralCalibration);
      assert.equal(fresh.companionPositionLocked || fresh.shopPositionLocked || fresh.canUndoLeft || fresh.canUndoShop, false);
      assert.equal(edit({ companionOffsetX: -500 }).activeCalibration.companionOffsetX, -120);
      assert.equal(edit({ shopScale: 300 }).activeCalibration.shopScale, 115);
    }
    f.emitViewport({ ...gameFrame, hwnd: 99, x: -400 });
    const undo = edit({ undoCalibration: 'left' });
    assert.deepEqual(undo.autoInsets, locked.autoInsets);
    assert.deepEqual(undo.activeCalibration, locked.activeCalibration);
    assert.equal(undo.canUndoLeft, false);
    assert.equal(undo.canUndoShop, true);
    const shopReset = edit({ resetCalibration: 'shop' });
    assert.equal(shopReset.shopPositionLocked, false);
    assert.equal(shopReset.companionPositionLocked, true);
    assert.deepEqual(shopReset.activeCalibration, { ...locked.activeCalibration, shopOffsetX: 0, shopOffsetY: 0, shopScale: 100 });
    f.overlay.dispose();
    const initialPrefs = JSON.parse(fs.readFileSync(path.join(f.tmpDir, 'game-overlay-prefs.json'), 'utf8'));
    restored = createFixture({ initialPrefs, screenApi: screen });
    restored.emitViewport({ ...gameFrame, client: 'mumu' });
    const other = restored.overlay.updatePrefs({ seedCalibration: legacyCalibration });
    assert.equal(other.activeCalibration.companionOffsetX, -120);
    assert.equal(other.activeCalibration.shopScale, 115);
    restored.emitViewport(gameFrame);
    const after = restored.overlay.updatePrefs({ undoCalibration: 'shop' });
    assert.deepEqual(after.activeCalibration, locked.activeCalibration);
    assert.deepEqual(after.autoInsets, locked.autoInsets);
    assert.deepEqual(after.shopInsets, locked.shopInsets);
    assert.ok(after.companionPositionLocked && after.shopPositionLocked);
  } finally { restored?.cleanup(); f.cleanup(); }
});

test('R5: locking at a manual scale, stale disk writes and later overrides preserve the visible pin', async () => {
  const f = createFixture();
  const file = path.join(f.tmpDir, 'game-overlay-prefs.json');
  try {
    f.emitViewport(fittedFrame);
    f.overlay.updatePrefs({ uiScale: 96 });
    f.overlay.updatePrefs({ companionPositionLocked: true, shopPositionLocked: true, companionOffsetX: -7 });
    f.overlay.updatePrefs({ uiScale: 91 });
    const state = f.overlay.updatePrefs({ uiScale: 100 });
    assert.equal(state.autoInsets.uiScale, 96);
    assert.equal(state.shopInsets.uiScale, 96);
    f.overlay.flushPersistedPrefs();
    const saved = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(saved, /"hwnd"|"x"|"y"|"dipRect"|"physicalRect"/);
    assert.equal(await writePersistedGameOverlayPrefsAsync(file, DEFAULT_GAME_OVERLAY_PREFS, () => false), false);
    assert.equal(fs.readFileSync(file, 'utf8'), saved);
    assert.deepEqual(fs.readdirSync(f.tmpDir).filter(name => name.endsWith('.tmp')), []);
  } finally { f.cleanup(); }
});

test('无检测时确认的 90% 超宽屏框位持久化为物理基准，旧 standard 和撤销档也可迁移', () => {
  const frame = { ...gameFrame, width: 2560 };
  const pin = { left: 195, right: 195, uiScale: 90 };
  const f = createFixture({ initialPrefs: { uiScale: 90, calibrationInitialized: true,
    calibrationProfiles: [{ ...frame, left: { pin: 'standard' },
      undo: { left: { ...legacyCalibration, pin: 'standard' } } }] } });
  let restored;
  try {
    f.emitViewport(frame);
    const edit = patch => f.invoke('game-overlay-prefs', patch);
    const locked = edit({ shopPositionLocked: true, confirmStandard: true });
    for (const insets of [locked.autoInsets, locked.shopInsets]) {
      assert.deepEqual(insets, { ...pin, locked: true, physicalLeft: 195, physicalRight: 195 });
    }
    assert.equal(edit({ uiScale: 96 }).shopInsets.uiScale, 90);
    assert.deepEqual(edit({ uiScale: 100 }).shopInsets, locked.shopInsets);
    f.overlay.dispose();
    const saved = JSON.parse(fs.readFileSync(path.join(f.tmpDir, 'game-overlay-prefs.json'), 'utf8'));
    const profile = saved.calibrationProfiles[0];
    for (const group of [profile.shop, profile.left, profile.undo.left]) assert.deepEqual(group.pin, pin);
    restored = createFixture({ initialPrefs: saved });
    restored.emitViewport({ ...frame, hwnd: 50, shopInset: 0, shopUiScale: 100 });
    assert.deepEqual(restored.overlay.getState().shopInsets, locked.shopInsets);
    assert.deepEqual(restored.overlay.updatePrefs({ undoCalibration: 'left' }).autoInsets, locked.autoInsets);
  } finally { restored?.cleanup(); f.cleanup(); }
});

test('超宽屏两组分别选择贴边和居中，重置按组撤销，旧修订和任意坐标不可写入', () => {
  for (const dpi of [1, 1.25, 2]) {
    const f = createFixture({ screenApi: {
      screenToDipRect: (_, r) => ({ ...r, width: r.width / dpi, height: r.height / dpi }),
    } });
    const edit = patch => f.invoke('game-overlay-prefs', patch);
    const draft = (id, target, bases, seq = 0) => sendDraft(f, id, {
      ...neutralCalibration, pickBases: bases, pickResetSeq: seq,
    }, target, Object.keys(bases));
    const finish = (id, seq = 0) => edit({ pickAction: 'finish', pickId: id, pickResetSeq: seq, confirmStandard: true });
    try {
      f.emitViewport({ ...fittedFrame, width: 3440, height: 1440 });
      const first = startSession(f);
      assert.equal(first.pickResetSeq, 0);
      assert.equal(first.pickStandardInsets.physicalLeft, 273);
      assert.equal(first.pickStandardInsets.left, Math.round(273 / dpi));
      assert.equal(first.pickAutoInsets.left.physicalLeft, 48);
      assert.equal(first.pickAutoInsets.shop.physicalRight, 60);
      const invalid = draft(first.pickId, 'left', { left: { left: 1, right: 2 } });
      assert.equal(invalid.pickDraft, null);
      const ack = draft(first.pickId, 'left', { left: 'edge', shop: 'center' });
      assert.deepEqual(ack.pickTargets, ['left', 'shop']);
      assert.deepEqual(ack.pickBases, { left: 'edge', shop: 'center' });
      const pinned = finish(first.pickId);
      assert.equal(pinned.pickTarget, null);
      assert.equal(pinned.autoInsets.physicalLeft, 0);
      assert.equal(pinned.shopInsets.physicalRight, 273);
      assert.equal(pinned.autoInsets.uiScale, 97);
      assert.equal(pinned.shopInsets.uiScale, 93);
      assert.equal(pinned.shopInsets.right, Math.round(273 / dpi));
      assert.ok(pinned.companionPositionLocked && pinned.shopPositionLocked);
      const second = startSession(f);
      draft(second.pickId, 'left', { left: 'center' });
      const flipped = finish(second.pickId);
      assert.equal(flipped.autoInsets.physicalLeft, 273);
      assert.deepEqual(flipped.shopInsets, pinned.shopInsets);
      const { pickId } = startSession(f);
      draft(pickId, 'shop', { shop: 'edge' });
      const paused = edit({ pickAction: 'reset', pickId, pickTarget: 'shop', pickResetSeq: 0 });
      assert.equal(paused.pickResetSeq, 1);
      assert.equal(paused.pickPartial, true);
      assert.equal(lastOverlayPush(f.overlay.getWindow()).pickResetSeq, 1);
      assert.equal(draft(pickId, 'shop', { shop: 'edge' }).pickPartial, true);
      assert.equal(finish(pickId).pickTarget, 'shop');
      assert.equal(draft(pickId, 'shop', { shop: 'auto' }, 1).pickPartial, false);
      assert.equal(finish(pickId).pickTarget, 'shop', 'a late finish must not commit the new draft');
      const reset = finish(pickId, 1);
      assert.ok(!reset.shopPositionLocked && reset.companionPositionLocked);
      assert.equal(reset.shopInsets.physicalRight, 60);
      assert.deepEqual(reset.autoInsets, flipped.autoInsets);
      assert.deepEqual(edit({ undoCalibration: 'shop' }).shopInsets, pinned.shopInsets);
      const last = startSession(f);
      draft(last.pickId, 'left', { left: 'auto', shop: 'edge' });
      const cancelled = cancelSession(f, last.pickId);
      assert.deepEqual(cancelled.autoInsets, flipped.autoInsets);
      assert.deepEqual(cancelled.shopInsets, pinned.shopInsets);
      f.overlay.flushPersistedPrefs();
      const saved = JSON.parse(fs.readFileSync(path.join(f.tmpDir, 'game-overlay-prefs.json'), 'utf8'));
      for (const key of ['left', 'shop']) assert.deepEqual(saved.calibrationProfiles[0][key].pin,
        { left: 273, right: 273, uiScale: key === 'left' ? 97 : 93 });
      if (dpi === 2) {
        f.emitViewport({ ...gameFrame, width: 3440, height: 1440, hwnd: 82 });
        const standard = edit({ resetCalibration: 'shop' });
        assert.equal(standard.shopPositionLocked, false);
        assert.equal(standard.shopInsets.right, 137, 'DIP fallback uses the same rounding as the preview');
      }
    } finally { f.cleanup(); }
  }
});

test('相同窗口句柄和尺寸更换渲染实例时取消校准，平移则保留当前拟合和草稿', () => {
  const f = createFixture();
  try {
    f.emitViewport({ ...fittedFrame, generation: 1 });
    const key = f.overlay.getTargetWindowInfo().sourceKey;
    assert.ok(key);
    const { pickId } = startSession(f);
    sendDraft(f, pickId, legacyCalibration, 'shop', ['shop']);
    f.emitViewport({ ...gameFrame, generation: 1, x: -300 });
    assert.equal(f.overlay.getTargetWindowInfo().sourceKey, key);
    assert.equal(f.overlay.getState().pickTarget, 'shop');
    assert.equal(f.overlay.getState().shopInsets.physicalLeft, 60);
    assert.equal(f.overlay.getState().autoInsets.physicalLeft, 48);
    f.emitViewport({ ...gameFrame, generation: 2, x: -300 });
    assert.notEqual(f.overlay.getTargetWindowInfo().sourceKey, key);
    assert.equal(f.overlay.getState().pickTarget, null);
    assert.equal(f.overlay.getState().shopInsets, null);
    assert.equal(f.overlay.getState().autoInsets, null);
    const late = f.invoke('game-overlay-prefs', { pickId, pickAction: 'finish', confirmStandard: true });
    assert.equal(late.shopPositionLocked, false);
    assert.equal(late.pickTarget, null);
  } finally { f.cleanup(); }
});

test('遮挡程序只在本机有效，局部避让按物理客户区归一化，不进入诊断导出', () => {
  const f = createFixture();
  try {
    f.emitViewport({ ...gameFrame, occluded: true, blockedBy: 'Local Tool_2', captureBackend: 'wgc' });
    assert.equal(f.overlay.getState().blockedBy, 'Local Tool_2');
    assert.equal(f.overlay.getState().blockingReason, 'occluded');
    assert.doesNotMatch(JSON.stringify(f.invoke('game-overlay-diagnostic')), /Local Tool|blockedBy/);
    f.emitViewport({ ...gameFrame, blockedBy: 'Local Tool_2', avoidRects: [
      [960, 540, 192, 108], [-1, 20, 20, 30], [0, 0, 1921, 10], [0, 0, 0, 0],
    ] });
    assert.equal(f.overlay.getState().blockedBy, '');
    assert.deepEqual(f.overlay.getState().avoidRects, [[0.5, 0.5, 0.1, 0.1]]);
    assert.doesNotMatch(JSON.stringify(f.invoke('game-overlay-diagnostic')), /avoidRects|Local Tool/);
    f.emitViewport({ ...gameFrame, captureBackend: 'unavailable', shopCaptureFailed: true });
    assert.equal(f.overlay.getState().blockingReason, 'capture-failed');
  } finally { f.cleanup(); }
});

test('点选只确认本轮目标，失败后切组也不能提交旧草稿，重校准采用本次可见基准', () => {
  const f = createFixture({ withShopCheckWatcher: true, hudVisible: true });
  const edit = patch => f.invoke('game-overlay-prefs', patch, f.hudWindow.webContents);
  const finish = pickId => edit({ pickId, pickAction: 'finish', confirmStandard: true });
  try {
    f.emitViewport({ ...fittedFrame, sceneGuard: true, shopUiVisible: true, companionUiVisible: true, shopCheckSeq: 0 });
    f.invoke('game-overlay-prefs', { seedCalibration: legacyCalibration });
    const { pickId } = startSession(f);
    sendDraft(f, pickId, legacyCalibration);
    const attempted = { ...neutralCalibration, shopScale: 111 };
    sendDraft(f, pickId, attempted, 'shop', ['shop']);
    for (const target of ['shop', 'left']) {
      sendDraft(f, pickId, { ...legacyCalibration, pickPartial: true }, target);
      assert.equal(finish(pickId).pickPartial, true);
      assert.deepEqual(f.overlay.getState().activeCalibration, legacyCalibration);
      assert.equal(f.overlay.getState().shopPositionLocked, false);
    }
    sendDraft(f, pickId, attempted, 'left', ['shop']);
    const saved = finish(pickId);
    assert.equal(saved.pickTarget, null);
    assert.equal(saved.shopPositionLocked, true);
    assert.equal(saved.companionPositionLocked, false);
    assert.equal(saved.canUndoLeft, false);
    assert.deepEqual(saved.activeCalibration, { ...legacyCalibration, shopOffsetX: 0, shopOffsetY: 0, shopScale: 111 });
    assert.equal(saved.shopInsets.uiScale, 93);
    edit({ uiScale: 90 });
    const next = startSession(f);
    sendDraft(f, next.pickId, attempted, 'shop', ['shop']);
    f.emitViewport({ ...fittedFrame, shopInset: 9, shopUiScale: 100, shopCheckSeq: f.shopConfigWrites.at(-1).seq });
    const relocked = finish(next.pickId);
    assert.equal(relocked.shopInsets.physicalRight, 60);
    assert.equal(edit({ uiScale: 100 }).shopInsets.uiScale, 90, '旧 93% 锁不能覆盖本次画布的 90%');
    assert.equal(edit({ undoCalibration: 'shop' }).shopInsets.uiScale, 93);
    const left = startSession(f);
    sendDraft(f, left.pickId, legacyCalibration, 'left');
    const both = finish(left.pickId);
    assert.equal(both.companionPositionLocked, true);
    assert.deepEqual(both.shopInsets, saved.shopInsets);
    assert.equal(both.activeCalibration.shopScale, 111);
    edit({ uiScale: 90 });
    const reset = edit({ pickId: startSession(f).pickId, pickAction: 'reset' });
    sendDraft(f, reset.pickId, { ...neutralCalibration, shopScale: 102 }, 'shop', ['shop']);
    const standard = finish(reset.pickId);
    assert.equal(standard.uiScale, 100);
    assert.deepEqual(standard.autoInsets, standardInsets);
    assert.deepEqual(standard.shopInsets, standardInsets);
    assert.equal(standard.activeCalibration.shopScale, 102);
  } finally { f.cleanup(); }
});

test('直接完成仅锁当前可见组，90% 无视觉结果不因恢复自动而回弹', () => {
  const f = createFixture({ initialPrefs: { uiScale: 90 } });
  try {
    f.emitViewport(gameFrame);
    const { pickId } = startSession(f);
    sendDraft(f, pickId);
    const state = f.invoke('game-overlay-prefs', { pickId, pickAction: 'finish', confirmStandard: true },
      f.overlay.getWindow().webContents);
    assert.equal(state.companionPositionLocked, false);
    assert.equal(state.shopPositionLocked, true);
    assert.deepEqual(f.overlay.updatePrefs({ uiScale: 100 }).shopInsets, { ...standardInsets, uiScale: 90 });
  } finally { f.cleanup(); }
});

test('超宽屏重置按物理尺寸后投影，点选预览与落锁没有第二次 DIP 取整', () => {
  const f = createFixture({ initialPrefs: { uiScale: 90 }, screenApi: {
    screenToDipRect: (_, r) => ({ ...r, width: r.width / 1.25, height: r.height / 1.25 }),
  } });
  try {
    f.emitViewport({ ...fittedFrame, width: 5120, height: 1440 });
    const { pickId } = startSession(f);
    const reset = f.invoke('game-overlay-prefs', { pickId, pickAction: 'reset' });
    const expected = { left: 491, right: 491, physicalLeft: 614, physicalRight: 614, uiScale: 100, locked: true };
    assert.deepEqual(lastOverlayPush(f.overlay.getWindow()).pickStandardInsets, expected);
    sendDraft(f, reset.pickId);
    const saved = f.invoke('game-overlay-prefs', { pickId: reset.pickId, pickAction: 'finish', confirmStandard: true });
    assert.deepEqual(saved.autoInsets, expected);
    assert.deepEqual(saved.shopInsets, expected);
  } finally { f.cleanup(); }
});

test('game-overlay-diagnostic 手动缩放优先于双组锁档，恢复自动后仍使用原锁', () => {
  const f = createFixture();
  try {
    f.emitViewport(gameFrame);
    f.invoke('game-overlay-prefs', { companionPositionLocked: true, shopPositionLocked: true, confirmStandard: true });
    f.emitViewport(fittedFrame);
    for (const uiScale of [95, 100]) {
      const state = f.invoke('game-overlay-prefs', { uiScale });
      const d = f.invoke('game-overlay-diagnostic');
      assert.deepEqual([d.uiScale, d.leftUiScale, d.shopUiScale], [uiScale, uiScale, uiScale]);
      assert.deepEqual([d.leftLocked, d.shopLocked, d.detectedLeftUiScale, d.detectedShopUiScale], [1, 1, 97, 93]);
      assert.deepEqual(state.autoInsets, standardInsets);
      assert.deepEqual(state.shopInsets, standardInsets);
    }
  } finally { f.cleanup(); }
});

test('game-overlay-diagnostic 区分原始尺寸、锁档及当前检测，不传窗口身份或原始像素', () => {
  const f = createFixture({ withShopCheckWatcher: true, screenApi: {
    screenToDipRect: (_, r) => ({ ...r, width: r.width / 2, height: r.height / 2 }),
  } });
  try {
    const sample = { ...fittedFrame, rawWidth: 1920, rawHeight: 1200, trimActive: true,
      sceneGuard: true, shopUiVisible: true, companionUiVisible: true, shopCheckSeq: 0, shopSceneReason: 'retained',
      hwnd: 'PRIVATE', title: 'PRIVATE', path: 'PRIVATE', pixels: [1, 2], player: 'PRIVATE' };
    f.emitViewport(sample);
    f.invoke('game-overlay-prefs', { seedCalibration: legacyCalibration });
    f.invoke('game-overlay-prefs', { shopPositionLocked: true });
    f.emitViewport({ ...sample, shopInset: 15, shopUiScale: 100 });
    const diagnostic = f.invoke('game-overlay-diagnostic');
    assert.deepEqual(diagnostic, {
      width: 1920, height: 1080, density: 200, left: 48, right: 11, rawWidth: 1920, rawHeight: 1200,
      dipWidth: 960, dipHeight: 540, trimActive: 1, uiScale: 100, leftLocked: 0, shopLocked: 1,
      leftUiScale: 97, shopUiScale: 93, shopLeft: 60, shopRight: 60, detectedLeftUiScale: 97, detectedShopUiScale: 100,
      detectedLeft: 48, detectedRight: 11, detectedShopLeft: 15, detectedShopRight: 15,
      slots: undefined, shopSceneReason: 'retained',
      leftCal: [-25, 4, 95], shopCal: [8, -6, 101], lightMap: '', events: [[1, 0, 1, 1, 0, 0]],
      session: 0, client: 'pc', backend: undefined, stage: undefined, blocked: 'no-shop-targets',
      targets: 0, filtered: 0, avoided: 0, leftDrawn: undefined, shopDrawn: undefined, drawMs: undefined,
    });
    for (const totalSlots of [4, 5, 6, 3, 7, '6', NaN, 4.5, undefined]) {
      f.invoke('game-overlay-payload', { active: false, totalSlots, shopMarkers: [] });
      assert.equal(f.invoke('game-overlay-diagnostic').slots, [4, 5, 6].includes(totalSlots) ? totalSlots : undefined);
    }
    for (const shopStage of ['no-shelf', 'no-battle', 'not-prep', 'disabled']) {
      f.invoke('game-overlay-payload', { active: false, shopStage, totalSlots: 5, shopMarkers: [] });
      assert.equal(f.invoke('game-overlay-diagnostic').slots, undefined);
    }
    for (const totalSlots of [4, 6]) {
      const count = f.mainSent.length;
      f.invoke('game-overlay-payload', { active: false, shopStage: 'no-hit', totalSlots, shopMarkers: [] });
      assert.ok(f.mainSent.length > count, 'slot changes are visible even when the stage remains the same');
      assert.equal(f.overlay.getState().shopSlots, totalSlots);
    }
    f.emitViewport({ ...sample, rawWidth: 'PRIVATE', rawHeight: 1, trimActive: 'true', shopSceneReason: 'PRIVATE' });
    const invalid = f.invoke('game-overlay-diagnostic');
    assert.equal(invalid.shopSceneReason, undefined);
    assert.equal(invalid.rawWidth, undefined);
    assert.equal(invalid.rawHeight, undefined);
    assert.equal(invalid.trimActive, undefined);
    assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE|hwnd|pixels/);
  } finally { f.cleanup(); }
});

test('calibration persists until explicit cancel, and neither picking nor drag learns coordinates', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = createFixture({ autoReady: false, readyShowFallbackMs: 15000, prefsPersistDebounceMs: 0 });
  const state = () => f.overlay.getState();
  try {
    f.emitViewport(fittedFrame);
    const original = state();
    const noise = { ...fittedFrame, autoInsetLeft: 160, shopInset: 44, boardUiScale: 90 };
    f.emitViewport({ ...noise, dragging: true });
    assert.equal(f.overlay.updatePrefs({ shopPositionLocked: true }).shopPositionLocked, false);
    f.emitViewport({ ...noise, occluded: true });
    f.emitViewport({ ...noise, foreground: false });
    f.emitViewport({ ...noise, boardUiScale: 0, shopCaptureFailed: true });
    assert.deepEqual(state().autoInsets, original.autoInsets);
    assert.deepEqual(state().shopInsets, original.shopInsets);
    const pending = startSession(f);
    const win = f.instances[0];
    assert.equal(pending.calibrationPending, true);
    t.mock.timers.tick(10000);
    assert.equal(state().pickTarget, 'shop', 'loading does not cancel calibration');
    win.webContents.emit('did-finish-load');
    assert.equal(state().visible, true);
    assert.equal(state().calibrationPending, true);
    assert.equal(ignoresMouse(win), true);
    assert.equal(sendDraft(f, pending.pickId).calibrationPending, false);
    f.overlay.updatePrefs({ companionOffsetX: -4 });
    f.emitViewport(noise);
    assert.deepEqual(state().autoInsets, original.autoInsets);
    assert.deepEqual(state().shopInsets, original.shopInsets);
    f.overlay.updatePrefs({ shopScale: 105 });
    t.mock.timers.tick(60000);
    assert.equal(state().pickId, pending.pickId);
    assert.deepEqual(state().pickDraft, neutralCalibration);
    assert.equal(cancelSession(f, pending.pickId).pickTarget, null);
    assert.equal(win.isVisible(), false);
    assert.equal(ignoresMouse(win), true);
    f.emitViewport(noise);
    assert.equal(state().autoInsets.physicalLeft, 160);
    assert.equal(state().shopInsets.physicalRight, 44);
  } finally { f.cleanup(); }
});

test('session tokens guard atomic two-frame confirmation, independent undo and cancellation', () => {
  const f = createFixture({ hudVisible: true, withShopCheckWatcher: true });
  const edit = (patch, sender) => f.invoke('game-overlay-prefs', patch, sender);
  try {
    f.emitViewport(fittedFrame);
    edit({ seedCalibration: legacyCalibration });
    assert.equal(edit({ pickTarget: 'shop' }).pickTarget, null);
    const first = startSession(f);
    const win = f.instances[0];
    assert.equal(ignoresMouse(win), true);
    assert.ok(first.pickId > 0);
    assert.equal(lastOverlayPush(win).pickTarget, 'shop');
    assert.equal(lastOverlayPush(win).pickId, first.pickId);
    assert.equal(win.calls.some(c => c.method === 'focus'), false);
    const fromOverlay = patch => edit(patch, win.webContents);
    assert.deepEqual(startSession(f), first);
    const second = fromOverlay({ pickAction: 'reset', pickId: first.pickId });
    assert.ok(second.pickId > first.pickId);
    const draft = { ...legacyCalibration, companionOffsetX: -32, companionOffsetY: 12, companionScale: 104, shopOffsetX: 66 };
    const finish = { pickAction: 'finish', confirmStandard: true, pickId: second.pickId };
    const before = f.mainSent.length;
    assert.deepEqual(fromOverlay({ pickTarget: null, pickId: first.pickId }), second);
    assert.deepEqual(fromOverlay({ pickTarget: null }), second);
    assert.deepEqual(sendDraft(f, first.pickId, draft), second);
    assert.deepEqual(sendDraft(f, second.pickId, { ...draft, companionScale: NaN }), second);
    assert.deepEqual(sendDraft(f, second.pickId, { shopOffsetX: 3, shopOffsetY: 2, shopScale: 97 }), second);
    assert.deepEqual(fromOverlay(finish), second);
    assert.equal(f.mainSent.length, before);
    assert.equal(ignoresMouse(win), true);
    const drawn = sendDraft(f, second.pickId, draft, 'left');
    assert.deepEqual(drawn.activeCalibration, legacyCalibration);
    assert.deepEqual(fromOverlay({ ...finish, confirmStandard: false }), drawn);
    assert.deepEqual(fromOverlay({ ...finish, pickId: first.pickId }), drawn);
    f.emitViewport({ ...fittedFrame, prtsFocused: true, foreground: false, autoInsetLeft: 200 });
    assert.equal(f.overlay.getState().pickTarget, 'left');
    assert.equal(ignoresMouse(win), false);
    const count = f.mainSent.length;
    const committed = fromOverlay(finish);
    assert.equal(f.mainSent.length, count + 1, 'no intermediate unlocked or half-edited state');
    assert.equal(committed.pickTarget, null);
    assert.equal(ignoresMouse(win), true);
    assert.equal(committed.companionPositionLocked, true);
    assert.deepEqual(committed.autoInsets, standardInsets, 'reset pins the standard grid');
    assert.equal(committed.shopPositionLocked, true);
    assert.deepEqual(committed.shopInsets, standardInsets);
    assert.deepEqual(committed.activeCalibration, draft);
    assert.deepEqual(lastOverlayPush(win).activeCalibration, committed.activeCalibration);
    assert.deepEqual(fromOverlay(finish), committed);
    assert.deepEqual(edit({ undoCalibration: 'left' }).activeCalibration, { ...legacyCalibration, shopOffsetX: 66 });
    assert.equal(f.overlay.getState().companionPositionLocked, false);
    assert.equal(f.overlay.getState().shopPositionLocked, true);
    assert.deepEqual(edit({ undoCalibration: 'shop' }).activeCalibration, legacyCalibration);
    for (const sender of [win.webContents, f.hudWindow.webContents]) {
      const { pickId } = startSession(f);
      sendDraft(f, pickId, draft);
      const cancelled = edit({ pickTarget: null, pickId }, sender);
      assert.equal(cancelled.pickTarget, null);
      assert.deepEqual(cancelled.activeCalibration, legacyCalibration);
      assert.equal(ignoresMouse(win), true);
    }
  } finally { f.cleanup(); }
});

test('pick waits for PRTS to uncover and renderer load; manual finish still works after 30s', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = createFixture({ autoReady: false, readyShowFallbackMs: 50 });
  const edit = patch => f.overlay.updatePrefs(patch);
  try {
    f.emitViewport({ ...gameFrame, prtsFocused: true, prtsOccluded: true });
    const start = startSession(f);
    assert.equal(start.calibrationPending, true);
    assert.equal(start.blockingReason, 'prts-occluded');
    assert.equal(start.visible, false);
    f.emitViewport(gameFrame);
    const win = f.instances[0];
    t.mock.timers.tick(1000);
    assert.equal(ignoresMouse(win), true, 'fallback readiness may not capture before script load');
    assert.equal(sendDraft(f, start.pickId).pickDraft, null);
    win.webContents.emit('did-finish-load');
    assert.equal(ignoresMouse(win), true);
    sendDraft(f, start.pickId, { ...neutralCalibration, shopOffsetX: 5, shopOffsetY: -10, shopScale: 98 });
    assert.equal(ignoresMouse(win), false);
    t.mock.timers.tick(60000);
    assert.equal(f.overlay.getState().pickTarget, 'shop');
    assert.equal(ignoresMouse(win), false);
    const saved = edit({ pickId: start.pickId, pickAction: 'finish', confirmStandard: true });
    assert.equal(saved.pickTarget, null);
    assert.equal(saved.shopPositionLocked, true);
    assert.equal(saved.activeCalibration.shopScale, 98);
    assert.equal(ignoresMouse(win), true);
  } finally { f.cleanup(); }
});

test('persistent session suspends mouse input, restores both drafts and requires explicit confirmation', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = createFixture({ hudVisible: true, withShopCheckWatcher: true });
  try {
    f.emitViewport(fittedFrame);
    const start = startSession(f, f.hudWindow.webContents);
    const { pickId } = start;
    const win = f.instances[0];
    const overlay = patch => f.invoke('game-overlay-prefs', { pickId, ...patch }, win.webContents);
    const finish = () => f.invoke('game-overlay-prefs', { pickId, pickAction: 'finish', confirmStandard: true }, f.hudWindow.webContents);
    assert.equal(ignoresMouse(win), true, 'never intercept input before the draft is drawn');
    const draft = { companionOffsetX: 12, companionOffsetY: -8, companionScale: 96,
      shopOffsetX: 19, shopOffsetY: -12, shopScale: 105 };
    overlay({ pickAction: 'draft', pickTarget: 'shop', pickTargets: [], pickPartial: true, ...draft });
    assert.equal(ignoresMouse(win), false);
    assert.equal(finish().pickTarget, 'shop');
    overlay({ pickAction: 'draft', pickTarget: 'left', pickTargets: ['left', 'shop'], pickPartial: false, ...draft });
    const before = f.overlay.getState();
    assert.equal(before.shopPositionLocked, false);
    assert.equal(before.companionPositionLocked, false);
    f.emitViewport({ ...fittedFrame, x: 23, y: 31, sceneGuard: true, companionUiVisible: false, shopUiVisible: false });
    assert.equal(f.overlay.getState().visible, true);
    assert.deepEqual(f.overlay.getState().pickDraft, draft);
    assert.equal(ignoresMouse(win), false);
    for (const patch of [{ foreground: false }, { occluded: true }, { prtsOccluded: true }, { client: 'none' }, { minimized: true }]) {
      f.emitViewport({ ...fittedFrame, ...patch });
      assert.equal(ignoresMouse(win), true);
      assert.equal(f.overlay.getState().visible, false);
      t.mock.timers.tick(65000);
      assert.deepEqual(f.overlay.getState().pickDraft, draft);
      f.emitViewport(fittedFrame);
      assert.equal(ignoresMouse(win), false);
      assert.equal(f.overlay.getState().pickTarget, 'left');
      assert.deepEqual(f.overlay.getState().shopInsets, before.shopInsets);
    }
    win.emit('blur');
    assert.equal(ignoresMouse(win), true);
    f.emitViewport(fittedFrame);
    assert.equal(ignoresMouse(win), false);
    f.emitViewport({ ...fittedFrame, foreground: false, prtsFocused: true, prtsOccluded: true });
    const saved = finish();
    assert.equal(saved.pickTarget, null);
    assert.deepEqual(saved.activeCalibration, draft);
    assert.equal(saved.shopPositionLocked && saved.companionPositionLocked, true);
    assert.equal(saved.autoInsets.physicalLeft, 48, 'the displayed pick baseline remains frozen');
    assert.equal(ignoresMouse(win), true);
    f.emitViewport(fittedFrame);
    const next = startSession(f);
    sendDraft(f, next.pickId, draft);
    const reset = f.overlay.updatePrefs({ pickAction: 'reset', pickId: next.pickId });
    assert.ok(reset.pickId > next.pickId && reset.pickReset);
    assert.equal(ignoresMouse(win), true);
    assert.equal(sendDraft(f, next.pickId, draft).pickDraft, null);
    const cancelled = cancelSession(f, reset.pickId);
    assert.deepEqual(cancelled.activeCalibration, draft, 'reset without finish cannot leak');
    assert.equal(cancelled.pickTarget, null);
  } finally { f.cleanup(); }
});

test('R5: pick always restores pass-through on viewport, watcher and renderer failure paths', () => {
  for (const interrupt of [
    ...[{ client: 'mumu' }, { width: 1800 }, { hwnd: 42 }].map(patch => f => f.emitViewport({ ...gameFrame, ...patch })),
    (f, win) => { win.bounds.x += 10; win.emit('move'); },
    (f, win) => { win.bounds.height -= 5; win.emit('resize'); },
    (f, win) => { win.webContents.send = () => { throw new Error('renderer unavailable'); }; f.overlay.syncPayload(null); },
    (f, win) => win.emit('unresponsive'),
    (f, win) => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' }),
    (f, win) => win.webContents.emit('did-start-loading'),
    (f, win, screen) => screen.emit('display-metrics-changed'),
    f => f.triggerWatcherFailure({}),
    f => f.overlay.setTemporarilyHidden(true),
    f => cancelSession(f, f.overlay.getState().pickId),
    f => f.overlay.updatePrefs({ uiScale: 96 }),
    f => f.overlay.dispose(),
  ]) {
    const screen = new EventEmitter();
    const f = createFixture({ screenApi: screen });
    try {
      f.emitViewport(gameFrame);
      const { pickId } = startSession(f);
      sendDraft(f, pickId, legacyCalibration, 'left');
      const win = f.instances[0];
      assert.equal(ignoresMouse(win), false);
      interrupt(f, win, screen);
      assert.equal(ignoresMouse(win), true, String(interrupt));
      const state = f.overlay.updatePrefs({ pickId, pickAction: 'finish', confirmStandard: true });
      assert.equal(state.pickTarget, null);
      assert.equal(state.companionPositionLocked, false);
      assert.equal(state.activeCalibration, undefined);
    } finally { f.cleanup(); }
  }
});

test('native OCR uses a bounded one-use binary channel and leaves JSON events untouched',
  { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
    const { spawn } = require('node:child_process');
    const { once } = require('node:events');
    const { requestWindowFrame } = require('../electron/window-frames.cjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-transport-'));
    const file = path.join(dir, 'transport.ps1');
    // Exercise the real client and server, with synthetic pixels and no game discovery.
    const fixture = [
      '  public static void ExercisePipe(uint parent) {',
      '    Console.Out.WriteLine("ready"); Console.Out.Flush();',
      '    string line;',
      '    while ((line=Console.In.ReadLine())!=null) {',
      '      string nonce;',
      '      if(!TryParseJsonString(line,"framePipe",out nonce)) continue;',
      '      var request=FrameRequest.Parse(line,nonce);',
      '      if(request==null) continue;',
      '      if(request.Generation==17) continue;',
      '      var frame=new GameFrame(); frame.Fixture();',
      '      request.Reply(parent,frame,new RECT{Right=960,Bottom=540});',
      '    }',
      '  }',
    ].join('\n');
    const script = PS_VIEWPORT_WATCHER_SCRIPT.replace('public GameFrame() {', [
      'public void Fixture() {',
      '  bounds.Right=960; bounds.Bottom=540; Ready=true; buffer=new byte[960*540*4];',
      '  for(int i=1;i<buffer.Length;i+=4) buffer[i]=187;',
      '} public GameFrame() {',
    ].join('\n')).replace('  public static void Run(int prtsPidInt) {', fixture + '\n  public static void Run(int prtsPidInt) {')
      .replace('::Run($PrtsPid)', '::ExercisePipe($PrtsPid)');
    fs.writeFileSync(file, '\uFEFF' + script, 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, '-PrtsPid', String(process.pid)],
      { windowsHide: true, env: { ...process.env, PRTS_WINDOW_CAPTURE_DLL: '' } });
    t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
    let err = '';
    child.stderr.on('data', part => { err += part; });
    const ready = await Promise.race([once(child.stdout, 'data'), once(child, 'close')]);
    assert.match(String(ready[0]), /ready/, err);
    for (const preview of [true, false]) {
      const result = await requestWindowFrame(child, { generation: 8, preview }, () => true).promise;
      assert.ok(result, err);
      assert.deepEqual(result.size, preview ? { width: 320, height: 180 } : { width: 960, height: 540 });
      assert.equal(result.bgra.length, result.size.width * result.size.height * 4);
      assert.deepEqual([...result.bgra.subarray(-4)], [0, 187, 0, 255]);
    }
    assert.equal(await requestWindowFrame(child, { generation: 17 }, () => true, 90).promise, null);
    assert.equal(await requestWindowFrame(child, { generation: 8 }, () => false).promise, null);
    const pending = requestWindowFrame(child, { generation: 8 }, () => true);
    pending.cancel();
    assert.equal(await pending.promise, null);
    child.stdin.end();
    const [exit] = await once(child, 'close');
    assert.equal(exit, 0, err);
  });

function runSyntheticWatcher(source, harness, method) {
  const src = source.slice(0, source.lastIndexOf('}')) + harness + '}';
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; " +
    `Add-Type -TypeDefinition ([Console]::In.ReadToEnd()); [PrtsGameViewportWatcher]::${method}()`],
  { input: src, windowsHide: true, timeout: 15000 });
}

test('native discovery binds the reported owner and HWND without focus stealing or stale target fallback',
  { skip: process.platform !== 'win32' }, () => {
    // Replace the OS boundary of DiscoverTarget only. Never enumerate desktop windows.
    const original = PS_VIEWPORT_WATCHER_SCRIPT.match(/\$cs = @'\r?\n([\s\S]*?)\r?\n'@/)[1];
    const start = original.indexOf('static TargetInfo DiscoverTarget(');
    const end = original.indexOf('public static bool BlocksWholeOverlay(', start);
    assert.ok(start > 0 && end > start);
    const discovery = original.slice(start, end).replace(
      /\b(GetForegroundWindow|EnumWindows|IsWindowVisible|IsCloaked|GetWindowThreadProcessId|GetExStyle|GetWindowTitle|IsIconic|GetClientRectScreen|BuildTargetInfo)\(/g,
      'FakeWindows.$1(');
    assert.match(discovery, /FakeWindows\.EnumWindows\(cb,/);
    const source = original.slice(0, start) + discovery + original.slice(end);
    runSyntheticWatcher(source, `
      static class FakeWindows {
        public static IntPtr a=new IntPtr(4026531841L), b=new IntPtr(200), active=a;
        public static bool hidden, cloaked, minimized, tool;
        public static string title="Arknights";
        public static uint owner=11;
        public static IntPtr GetForegroundWindow() { return active; }
        public static void EnumWindows(EnumWindowsProc cb,IntPtr p) { cb(b,p); cb(a,p); }
        public static bool IsWindowVisible(IntPtr h) { return h!=a || !hidden; }
        public static bool IsCloaked(IntPtr h) { return h==a && cloaked; }
        public static void GetWindowThreadProcessId(IntPtr h,out uint pid) { pid=h==a ? owner : 22u; }
        public static long GetExStyle(IntPtr h) { return h==a && tool ? WS_EX_TOOLWINDOW : 0; }
        public static string GetWindowTitle(IntPtr h) { return h==a ? title : "Arknights"; }
        public static bool IsIconic(IntPtr h) { return h==a && minimized; }
        public static bool GetClientRectScreen(IntPtr h,out RECT r) {
          r=new RECT { Right=h==a ? 800 : 1600, Bottom=600 }; return true;
        }
        public static TargetInfo BuildTargetInfo(string client,IntPtr h,uint pid,RECT rect,bool emulator,bool mumu) {
          return new TargetInfo { Client=client,TopHwnd=h,GamePid=pid,RenderHwnd=h,RenderPid=pid,Rect=rect };
        }
      }
      static void Require(bool ok,string message) { if (!ok) throw new Exception(message); }
      public static void CheckDiscovery() {
        var map=new Dictionary<uint,string> { {11,"Arknights.exe"}, {22,"Arknights.exe"} };
        var a=FakeWindows.a; var b=FakeWindows.b;
        bool mini; IntPtr iconic;
        var none=new WindowBinding("none",0,0);
        var pc=none.Update(@"{""preferredClient"":""pc""}");
        var first=DiscoverTarget(map,pc,null,out mini,out iconic);
        Require(first.TopHwnd==a,"foreground game on initial discovery");
        FakeWindows.active=b;
        Require(SameTarget(first,DiscoverTarget(map,pc,first,out mini,out iconic)),"focus and larger area cannot steal a game");
        FakeWindows.title="launcher";
        Require(DiscoverTarget(map,pc,first,out mini,out iconic).TopHwnd==b,"real game title still outranks an old launcher");
        FakeWindows.title="Arknights";
        var pid=pc.Update(@"{""preferredClient"":""pc"",""targetPid"":22,""targetHwnd"":0}");
        Require(pid!=pc && pid==pid.Update(@"{""preferredClient"":""pc"",""targetPid"":22,""targetHwnd"":0}"),"only changed bindings rediscover");
        var second=DiscoverTarget(map,pid,first,out mini,out iconic);
        Require(second.TopHwnd==b && !SameTarget(first,second),"a new PID switches the capture generation");
        map[11]="MuMuPlayer.exe"; map[22]="MuMuPlayer.exe";
        Require(DiscoverTarget(map,pid,second,out mini,out iconic)==null,"valid PID cannot bypass the preferred client");
        var exact=pid.Update(@"{""preferredClient"":""mumu"",""targetPid"":11,""targetHwnd"":4026531841}");
        Require(DiscoverTarget(map,exact,second,out mini,out iconic).TopHwnd==a,"unsigned HWND remains exact");
        Require(exact.Update(@"{""checkShopUi"":true}")==exact,"an unrelated partial configuration keeps the current owner");
        var invalid=exact.Update(@"{""preferredClient"":""mumu"",""targetPid"":11.5}");
        Require(DiscoverTarget(map,invalid,null,out mini,out iconic)==null,"invalid IDs cannot match by their integer prefix");
        FakeWindows.owner=22;
        Require(DiscoverTarget(map,exact,null,out mini,out iconic)==null,"reused HWND must retain its owner");
        var sibling=exact.Update(@"{""targetPid"":22,""targetHwnd"":4026531841}");
        Require(DiscoverTarget(map,sibling,second,out mini,out iconic).TopHwnd==a,"HWND separates windows sharing the same PID");
        FakeWindows.owner=11;
        FakeWindows.minimized=true;
        Require(DiscoverTarget(map,exact,null,out mini,out iconic)==null && mini && iconic==a,"bound minimized game cannot fall through to a sibling");
        FakeWindows.minimized=false;
        Require(DiscoverTarget(map,exact,null,out mini,out iconic).TopHwnd==a && !mini,"restore the same owner");
        for (int i=0;i<=4;i++) {
          FakeWindows.hidden=i==0; FakeWindows.cloaked=i==1; FakeWindows.tool=i==2;
          FakeWindows.title=i==3 ? "Multi-instance manager" : "Arknights";
          if (i==4) map.Remove(11);
          Require(DiscoverTarget(map,exact,null,out mini,out iconic)==null && !mini,"bound target still needs normal window checks "+i);
        }
        var clear=exact.Update(@"{""preferredClient"":""mumu"",""targetPid"":0,""targetHwnd"":0}");
        Require(DiscoverTarget(map,clear,null,out mini,out iconic).TopHwnd==b,"explicit clear releases a vanished instance");
        map[11]="dnplayer.exe";
        var legacy=exact.Update(@"{""preferredClient"":""ldplayer""}");
        Require(legacy.Pid==0 && legacy.Hwnd==0 && DiscoverTarget(map,legacy,second,out mini,out iconic).TopHwnd==a,
          "legacy category-only switch cannot retain stale IDs");
      }
    `, 'CheckDiscovery');
  });

test('native capture keeps a quiet pool, recovers from bad frames and bounds retries without a real HWND',
  { skip: process.platform !== 'win32' }, () => {
    // Exercise the production Acquire loop. Stub its three native boundaries,
    // with a fake clock and a single in-memory BGRA checkerboard.
    const source = PS_VIEWPORT_WATCHER_SCRIPT.match(/\$cs = @'\r?\n([\s\S]*?)\r?\n'@/)[1]
      .replace('static bool MatchesSource(', 'static bool NativeMatchesSource(')
      .replace('static bool PrintClient(', 'static bool NativePrintClient(')
      .replace('public GameFrame() {', `
        public GameFrame() {
          open = delegate { opens++; return new IntPtr(opens); };
          close = delegate { closes++; };
          read = delegate(IntPtr handle,int x,int y,int w,int h,byte[] data,int bytes) {
            if (result==1) Paint(data,good);
            return result;
          };
        }
        void NativeStartup() {`);
    const harness = `
      static int opens, closes, prints, result;
      static bool good, printable;
      static bool MatchesSource(TargetInfo target,RECT rect) { return true; }
      static void Paint(byte[] data,bool image) {
        Array.Clear(data,0,data.Length);
        if (image) for (int i=0;i<data.Length/2;i+=4) data[i+1]=200;
      }
      static bool PrintClient(TargetInfo target,RECT rect,byte[] data) {
        prints++;
        Paint(data,printable);
        return true;
      }
      static void Require(bool ok,string message) { if (!ok) throw new Exception(message); }
      public static void CheckCapture() {
        var target=new TargetInfo { GamePid=5, TopHwnd=new IntPtr(111) };
        var rect=new RECT { Right=320, Bottom=180 };
        using (var f=new GameFrame()) {
          result=1; good=true;
          Require(f.Acquire(target,rect,0,false),"first frame");
          result=0;
          for (int i=1;i<=8;i++) {
            Require(!f.Acquire(target,rect,i*100,false) && f.Pixels==null,"empty or black frame cannot vote");
            if (i<=4) Require(prints==0,"no fallback churn on four short misses");
          }
          Require(opens==1 && closes==0 && prints==1,"bad fallback must keep a quiet WGC pool");
          result=1;
          Require(f.Acquire(target,rect,900,false) && opens==1,"fresh frame recovers on next poll");
          result=0; printable=true;
          Require(f.Acquire(target,rect,1000,true) && f.Backend=="printwindow" && closes==0,"OCR does not evict WGC");
          for (int t=1100;t<=6100;t+=100) f.Acquire(target,rect,t,false);
          Require(opens==1 && prints>5 && prints<16,"static window uses bounded fallback and retains pool");
          result=-2;
          Require(!f.Acquire(target,rect,6200,false) && closes==1,"size mismatch discards old pool");
          result=1;
          Require(f.Acquire(target,rect,6300,false) && opens==2,"geometry reopens on next poll");
          good=false; printable=false;
          Require(!f.Acquire(target,rect,6400,false) && !f.Acquire(target,rect,6500,false)
            && closes==1,"transient black WGC frames are not device failure");
          Require(!f.Acquire(target,rect,6600,false) && closes==2,"persistent black WGC resets the pool");
          good=true;
          Require(!f.Acquire(target,rect,6800,false) && f.Acquire(target,rect,7100,false)
            && opens==3,"dual failure retries early, never busy waits");
          result=-1;
          int before=prints;
          for (int t=7200;t<27200;t+=100) Require(!f.Acquire(target,rect,t,false),"no stale fallback");
          Require(opens>=7 && opens<=13 && prints-before<=34,"prolonged failure has bounded retry rates");
          result=1;
          var replacement=new TargetInfo { GamePid=6, TopHwnd=target.TopHwnd };
          Require(f.Acquire(replacement,rect,27200,false),"new owner bypasses old backoff");
        }
      }
    `;
    runSyntheticWatcher(source, harness, 'CheckCapture');
  });

test('native watcher: 2/3/4-seat portrait grids, scale selection, red title, detail, evidence retention and independent shelf',
  { skip: process.platform !== 'win32' }, () => {
    const { withSceneRules } = require('../electron/game-overlay.cjs');
    const script = withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, path.resolve(__dirname, '../public'));
    const source = script.match(/\$cs = @'\r?\n([\s\S]*?)\r?\n'@/)[1];
    const [mode, x, y, width, height, step, , , , texture] = require('../public/catalog/overlay-textures.json').templates.find(t => t[0] === 1);
    assert.equal(mode, 1);
    const harness = `
public static class OverlayRegression {
  static void Require(bool ok, string name) { if (!ok) throw new Exception(name); }
  static void Fill(byte[] b, int w, int x, int y, int dx, int dy, int r, int g, int blue) {
    for (int j=y; j<y+dy; j++) for (int i=x; i<x+dx; i++) {
      int p = (j*w+i)*4; b[p]=(byte)blue; b[p+1]=(byte)g; b[p+2]=(byte)r;
    }
  }
  static void Portrait(int w, int h, int seats, int pct) {
    double unit = Math.Min(w/1920.0,h/1080.0);
    double k = unit*pct/100.0;
    int right = PrtsGameViewportWatcher.ResolveUltraWideHorizontalInset(w,h);
    int width = (int)Math.Round(w*0.14+740*unit), top = (int)Math.Round(h*165.0/1080);
    int sh = (int)Math.Round(h*805.0/1080) - top;
    byte[] frame = new byte[width*sh*4];
    for(int i=0; i<seats; i++) {
      int x=right+(int)Math.Round(34*k), y=(int)Math.Round(h*0.5+(208+(i+(4-seats)*0.5)*126-540)*k)-top;
      int side=(int)Math.Round(107*k);
      Fill(frame,width,x,y,side,side,254,254,254);
      Fill(frame,width,x+1,y+1,side-2,side-2,24,30,58);
    }
    int left, ui;
    bool hit=PrtsGameViewportWatcher.DetectPortraitAnchor(frame,width,sh,top,w,h,right,out left,out ui);
    Require(hit && Math.Abs(left-right)<=3 && ui==pct,"portrait "+w+"x"+h+" seats="+seats+" pct="+pct+" result="+left+"/"+ui);
    var board=new PrtsGameViewportWatcher.BoardAnchor();
    for (int i=0;i<3;i++) board.Observe(w,right,right,right,pct==95?100:95,false);
    for (int i=0;i<3;i++) board.Observe(w,right,left,right,ui,false);
    Require(board.Locked && board.Ui==pct,"relock with "+seats+" portraits at "+pct);
  }
  static void ThickPortraitRim(int w, int margin) {
    // A two-pixel rim at 96%. The inner edges also vote for the 95% grid.
    const int width = 800, top = 165, sh = 640;
    byte[] frame = new byte[width*sh*4];
    for (int i=0; i<4; i++) {
      int y = 221 + i*121 - top;
      Fill(frame,width,margin+33,y,102,103,245,245,245);
      Fill(frame,width,margin+35,y+2,98,99,86,73,111);
    }
    int left, ui;
    bool hit = PrtsGameViewportWatcher.DetectPortraitAnchor(frame,width,sh,top,w,1080,margin,out left,out ui);
    Require(hit && Math.Abs(left-margin)<=2 && ui==96,"outer rim at 96%: "+w+" -> "+left+"/"+ui);
  }
  static void ExitRedWindow(byte[] board) {
    // On a bright board the glyph, edges and clock must survive the old red cutoff.
    var gate = new PrtsGameViewportWatcher.SceneGate();
    var clear = PrtsGameViewportWatcher.Cover.Clear;
    byte[] frame = (byte[])board.Clone();
    Fill(frame,384,6,5,28,19,60,60,60);
    Fill(frame,384,12,10,5,7,210,210,210);
    Fill(frame,384,28,5,6,19,100,24,24);
    gate.Sample(frame,false,clear);
    Require(!gate.BlocksCompanion && gate.ProbeShop,"shifted red with corroborating glyph and clock");
    Fill(frame,384,28,5,6,19,60,60,60);
    Fill(frame,384,21,9,13,9,100,24,24);
    gate.Sample(frame,false,clear);
    Require(!gate.BlocksCompanion && gate.ProbeShop,"117 pixels with glyph must not veto both layers");
    for (int i=0;i<24;i++) {
      Fill(frame,384,21,18,1,1,i%2==0 ? 100 : 60,24,24);
      gate.Sample(frame,false,clear);
      Require(!gate.BlocksCompanion && gate.ProbeShop,"117/118 boundary flutter "+i);
    }
    Fill(frame,384,21,18,1,1,100,24,24);
    gate.Sample(frame,false,clear);
    Require(!gate.BlocksCompanion && gate.ProbeShop,"partially shifted exit in a 384x216 thumbnail");
    Require(PrtsGameViewportWatcher.SceneMask(frame,false)==3,"shifted exit with board and rail");
    gate.Sample(frame,false,PrtsGameViewportWatcher.Cover.Popup);
    Require(gate.BlocksCompanion && !gate.ProbeShop,"texture veto survives exit tolerance");
    Fill(frame,384,12,10,5,7,60,60,60);
    gate.Sample(frame,false,clear);
    Require(!gate.ProbeShop,"red cannot replace the exit glyph and edges");
    Fill(frame,384,6,5,28,19,100,70,70);
    gate.Sample(frame,false,clear);
    Require(gate.BlocksCompanion && !gate.ProbeShop,"muted reddish background still fails the pixel test");
  }
  static void ShelfWithVariableExit(byte[] open) {
    var gate=new PrtsGameViewportWatcher.SceneGate();
    var rail=new PrtsGameViewportWatcher.CompanionGate();
    var shelf=new PrtsGameViewportWatcher.ShopAnchor();
    int missed=0;
    bool shown=false;
    byte[] frame=new byte[384*216*4];
    Fill(frame,384,0,0,384,216,120,120,120);
    Fill(frame,384,6,5,28,19,60,60,60);
    Fill(frame,384,21,10,5,7,210,210,210);
    Fill(frame,384,6,9,14,9,100,24,24);
    // Keep an open shelf and toggle one pixel around the previous 126-pixel cutoff.
    for (int i=0;i<24;i++) {
      Fill(frame,384,19,17,1,1,i%3==2?45:100,24,24);
      gate.Sample(frame,false,PrtsGameViewportWatcher.Cover.Clear);
      Require(rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion) && gate.ProbeShop,
        "near-threshold red variation cannot drop either layer at frame "+i);
      bool raw=shelf.Observe(open,1920,368,1080,712,100,5,3,0,false);
      shown=PrtsGameViewportWatcher.ShelfVisible(shown,shelf.Ready,raw,false,2,ref missed);
      Require(shown==(i>=1),"open grid stays visible after cold start "+i);
    }
  }
  static void Shop(int pct) {
    int w=1920,h=1080,top=712;
    byte[] b = new byte[w*(h-top)*4];
    double k = pct/90.0;
    int x=(int)Math.Round(1461-5.5*(pct-90)), y=(int)Math.Round(h-272*k-36*(k-1))-top;
    for (int i=0; i<4; i++) {
      int xx=x-(int)Math.Round(i*(220+2.3*(pct-90)));
      Fill(b,w,xx,y,(int)(210*k),(int)(248*k),150,150,150);
      Fill(b,w,xx+(int)(20*k),y+(int)(20*k),(int)(44*k),(int)(48*k),20,20,20);
    }
    int controls=x+(int)(228*k);
    Fill(b,w,controls+30,y+2,25,32,238,176,32);
    Fill(b,w,controls+20,h-top-(int)(70*k),90,19,238,238,238);
    if (pct==100) { TerrainMatrix(b); ShelfWithVariableExit(b); }
    var shelf=new PrtsGameViewportWatcher.ShopAnchor();
    Require(shelf.Observe(b,w,h-top,h,top,100,5,3,156,false) && !shelf.Ready,"cold hit must wait for grid");
    Require(shelf.Observe(b,w,h-top,h,top,100,5,3,156,false) && shelf.Ready==(pct==100),"only configured grid at frame two "+pct);
    if (pct!=100) {
      shelf.Observe(b,w,h-top,h,top,100,5,3,156,false);
      Require(!shelf.Ready,"third nonstandard sample must wait");
      shelf.Observe(b,w,h-top,h,top,100,5,3,156,false);
    }
    Require(shelf.Ui==pct && shelf.Inset==0,"shop grid "+pct+" got "+shelf.Ui+"/"+shelf.Inset);
    var wrong=new PrtsGameViewportWatcher.ShopAnchor();
    wrong.Ui=pct==95?100:95; wrong.Inset=0;
    int misses=0;
    for(int i=0;i<4;i++) {
      bool raw=wrong.Observe(b,w,h-top,h,top,100,5,3,0,false,false,false,true);
      Require(wrong.Pending && wrong.Conflicting &&
        !PrtsGameViewportWatcher.ShelfVisible(true,wrong.Ready && !wrong.Conflicting,raw,false,2,ref misses),
        "never paint a shifted shelf while refitting "+pct+"/"+i);
    }
    Require(wrong.Ui!=pct,"precise grid needs sustained evidence");
    wrong.Observe(b,w,h-top,h,top,100,5,3,0,false);
    Require(wrong.Ui==pct && !wrong.Conflicting && !wrong.Pending,"fifth precise vote changes grid and restores drawing");
    var coldDetail=new PrtsGameViewportWatcher.ShopAnchor();
    for(int i=0;i<3;i++) coldDetail.Observe(b,w,h-top,h,top,100,5,3,0,false,false,true);
    Require(!coldDetail.Ready,"card edges without prices cannot bootstrap under a drawer");
    byte[] empty = new byte[b.Length];
    for(int i=0;i<40;i++) Require(!shelf.Observe(empty,w,h-top,h,top,100,5,3,156,false),"empty shop");
    Require(shelf.Ready && shelf.Ui==pct && shelf.Inset==0,"long collapse must not erase shop");
    Require(shelf.Observe(b,w,h-top,h,top,100,5,3,156,false) && shelf.Ui==pct,"first reopened frame");
    shelf.Reset();
    Require(!shelf.Ready && shelf.Ui==0,"real geometry change invalidates fit");
  }
  static void TerrainMatrix(byte[] open) {
    foreach (int[] rgb in new[]{new[]{242,245,249},new[]{8,9,14},new[]{241,82,15},new[]{8,154,214},new[]{245,211,70}}) {
      var gate=new PrtsGameViewportWatcher.SceneGate();
      var rail=new PrtsGameViewportWatcher.CompanionGate();
      var shelf=new PrtsGameViewportWatcher.ShopAnchor();
      byte[] empty=new byte[open.Length];
      Fill(empty,1920,0,0,1920,368,rgb[0],rgb[1],rgb[2]);
      byte[] cards=(byte[])open.Clone();
      Fill(cards,1920,0,0,1920,55,rgb[0],rgb[1],rgb[2]);
      byte[] railPixels=new byte[1010*640*4];
      Fill(railPixels,1010,0,0,1010,640,rgb[0],rgb[1],rgb[2]);
      byte[] drawer=(byte[])railPixels.Clone();
      Fill(drawer,1010,0,390,640,150,21,25,35);
      Fill(drawer,1010,0,390,227,11,51,97,136);
      Fill(drawer,1010,227,402,90,22,51,97,136);
      int misses=0;
      bool visible=false;
      int clearSamples=2;
      foreach(string state in new[]{"cold","open","miss","open","detail","detailClosed","watch","watch","popup","open","miss","close","settle","noExit"}) {
        byte[] frame=new byte[384*216*4];
        Fill(frame,384,0,0,384,216,rgb[0],rgb[1],rgb[2]);
        Fill(frame,384,6,5,22,19,100,24,24);
        Fill(frame,384,10,10,5,7,215,215,215);
        Fill(frame,384,340,2,42,28,142,73,26);
        Fill(frame,384,151,112,8,6,250,250,250);
        Fill(frame,384,79,100,3,7,16,16,16);
        if (state=="watch") {
          Fill(frame,384,147,181,90,8,125,137,131);
          Fill(frame,384,181,183,16,4,240,240,240);
          Fill(frame,384,7,150,80,35,18,18,18);
          Fill(frame,384,12,152,20,28,0,158,239);
        }
        if (state=="popup" || state=="settle") {
          Fill(frame,384,0,65,384,80,72,73,77);
          Fill(frame,384,115,94,154,38,20,20,20);
          if (state=="settle") Fill(frame,384,150,80,112,60,240,240,240);
        }
        if (state=="noExit") Fill(frame,384,6,5,22,19,100,100,100);
        bool detail=state.StartsWith("detail"), hard=state=="popup" || state=="settle" || state=="noExit";
        byte[] strip=detail?drawer:railPixels;
        bool blue=PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(strip,1010,640,1920,1080,165,0);
        Require(blue==detail,"short dim HP bar "+state);
        gate.Sample(frame,blue,PrtsGameViewportWatcher.TextureCover(strip,1010,640,1920,1080,165,0,frame));
        bool left=rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion);
        clearSamples=detail||hard?0:clearSamples+1;
        Require(left==(clearSamples>=2) && gate.ProbeShop==!hard,"terrain "+rgb[0]+" "+state);
        if (state=="watch") Require(gate.FreezeBoard,"spectating freezes board");
        bool closed=state=="close" || state=="miss" || state=="detailClosed";
        if (gate.ProbeShop) {
          bool raw=shelf.Observe(closed?empty:cards,1920,368,1080,712,100,5,3,0,false,false,detail,visible);
          Require(raw!=closed,"independent shelf "+state);
          visible=PrtsGameViewportWatcher.ShelfVisible(visible,shelf.Ready,raw,gate.Obstruction==PrtsGameViewportWatcher.Cover.Detail,2,ref misses);
        } else { shelf.Freeze(); visible=false; }
        bool expected=!hard && state!="cold" && state!="detailClosed" && state!="close";
        Require(visible==expected,"shelf transition "+state);
        if (!visible) misses=0;
      }
    }
  }
  static void SnowBoard(byte[] scene) {
    // Four tile strips pass the old column contrast check. Stagger either edge,
    // then move a single grey pixel across the 55% paper coverage threshold.
    foreach (bool staggerTop in new[]{true,false}) {
      var gate=new PrtsGameViewportWatcher.SceneGate();
      var rail=new PrtsGameViewportWatcher.CompanionGate();
      byte[] tiles=(byte[])scene.Clone();
      Fill(tiles,384,201,80,59,57,85,85,85);
      for(int i=0;i<4;i++) {
        int top=staggerTop?85+i*2:90, bottom=staggerTop?128:126+i*2;
        Fill(tiles,384,201+i*10,top,10,bottom-top,170,170,170);
      }
      Fill(tiles,384,233,92,8,34,130,172,208);
      foreach(int height in new[]{15,16,15,16,16,15}) {
        byte[] frame=(byte[])tiles.Clone();
        Fill(frame,384,233,95,1,height,170,170,170);
        gate.Sample(frame,false,PrtsGameViewportWatcher.Cover.Clear);
        Require(gate.Obstruction==PrtsGameViewportWatcher.Cover.Clear && gate.ProbeShop
          && rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion),
          "staggered "+(staggerTop?"upper":"lower")+" tile edges must leave rail and shop active at "+height);
      }
    }
  }
  static void Broadcasts(byte[] scene, byte[] detail) {
    var gate=new PrtsGameViewportWatcher.SceneGate();
    var rail=new PrtsGameViewportWatcher.CompanionGate();
    byte[] strip=new byte[1009*640*4];
    byte[] banner=null;
    int misses=0;
    foreach (int top in new[]{0,89,82,79,81,87,0}) {
      byte[] frame=(byte[])scene.Clone();
      if (top!=0) {
        Fill(frame,384,115,74,154,68,55,56,63);
        int paperLight=top==79?230:170;
        Fill(frame,384,150,91,112,36,paperLight,paperLight,paperLight);
        Fill(frame,384,131,top,105,4,69,42,166);
        Fill(frame,384,151,top>85?127:131,103,3,105,47,199);
        banner=frame;
      }
      var texture=PrtsGameViewportWatcher.TextureCover(strip,1009,640,1920,1080,165,0,frame);
      gate.Sample(frame,false,texture);
      Require(rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion),"broadcast flicker at "+top);
      if (top!=0) Require(gate.Obstruction==PrtsGameViewportWatcher.Cover.Broadcast
        && !gate.ProbeShop && gate.FreezeBoard && !gate.NoProbeVisible(true,true,2,ref misses),"broadcast holds only the shop");
    }
    byte[] paper=(byte[])banner.Clone(), dark=(byte[])banner.Clone(), chat=(byte[])banner.Clone(), lobby=(byte[])banner.Clone();
    Fill(paper,384,130,91,135,49,230,230,230);
    Fill(dark,384,115,94,154,38,21,22,25);
    for(int x=120;x<255;x+=20) Fill(dark,384,x,99,12,13,174,173,180);
    Fill(chat,384,7,150,80,35,18,18,18);
    for(int x=15;x<45;x+=5) Fill(chat,384,x,153,2,28,0,158,239);
    Fill(lobby,384,6,5,22,19,120,120,120);
    bool blue=PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(detail,1010,640,1920,1080,165,0);
    Require(blue,"operator drawer fixture");
    foreach(var frame in new[]{paper,dark,chat,lobby,banner}) {
      gate.Sample(frame,frame==banner && blue,PrtsGameViewportWatcher.Cover.Clear);
      Require(gate.BlocksCompanion && !gate.ProbeShop && !rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion),
        "paper, dark dialog, chat, exit and drawer override the broadcast");
      for(int i=0;i<2;i++) {
        gate.Sample(banner,false,PrtsGameViewportWatcher.Cover.Clear);
        Require(rail.CompanionVisible(true,true,true,false,gate.BlocksCompanion)==(i==1),"two fresh samples restore rail during broadcast");
      }
    }
    foreach(var texture in new[]{PrtsGameViewportWatcher.Cover.Popup,PrtsGameViewportWatcher.Cover.Detail}) {
      gate.Sample(banner,false,texture);
      Require(gate.BlocksCompanion && !gate.ProbeShop,"independent texture veto wins");
    }
  }
  static void KeyedShelf(byte[] cards, byte[] ready) {
    var shelf=new PrtsGameViewportWatcher.ShopAnchor();
    var held=new PrtsGameViewportWatcher.ShopAnchor { Inset=0, Ui=100 };
    var detail=new PrtsGameViewportWatcher.ShopAnchor();
    int misses=0;
    for(int i=0;i<2;i++) shelf.Observe(cards,1280,245,720,475,100,6,3,0,false);
    Require(!shelf.Ready && !shelf.Observe(ready,1280,245,720,475,100,6,3,0,false) && !shelf.Pending,
      "two noisy samples followed by ready must not bootstrap a grid");
    for(int i=1;i<=6;i++) {
      bool raw=shelf.Observe(cards,1280,245,720,475,100,6,3,0,false);
      Require(raw && shelf.Ready==(i>=4) && (i<4 || (shelf.Ui==90 && shelf.Inset==0)), "90% price row vote "+i);
      Require(PrtsGameViewportWatcher.ShelfVisible(false,shelf.Ready,raw,false,2,ref misses)==(i>=4),
        "only show a confirmed shelf");
      held.Observe(cards,1280,245,720,475,100,6,3,0,false);
      Require(!held.Pending && !held.Conflicting && held.Ui==100,"weak prices neither move nor hide a ready grid");
      Require(!detail.Observe(cards,1280,245,720,475,100,6,3,0,false,false,true),
        "prices without precise edges cannot bootstrap under detail");
    }
    Require(!shelf.Observe(ready,1280,245,720,475,100,6,3,0,false) && shelf.Ui==90,
      "ready screen must stay hidden even with a retained grid");
  }
  static byte[] ReplayStrip(string dir, string name) {
    using(var image=new System.Drawing.Bitmap(System.IO.Path.Combine(dir,name+".png"))) {
      int x=image.Width==1920 ? 450 : 0, y=image.Width==1920 ? 211 : 0;
      var rect=new System.Drawing.Rectangle(x,y+475,1280,245);
      using(var strip=image.Clone(rect,System.Drawing.Imaging.PixelFormat.Format32bppArgb)) {
        var data=strip.LockBits(new System.Drawing.Rectangle(0,0,1280,245),System.Drawing.Imaging.ImageLockMode.ReadOnly,strip.PixelFormat);
        byte[] pixels=new byte[1280*245*4];
        Marshal.Copy(data.Scan0,pixels,0,pixels.Length);
        strip.UnlockBits(data);
        return pixels;
      }
    }
  }
  static void ColdShop90() {
    // Only three grey V3.1 price/tier pairs, LEVEL and wallet. No fine card edges or gold price centres.
    byte[] cards=new byte[1280*245*4];
    Fill(cards,1280,1144,68,22,16,238,176,32);
    Fill(cards,1280,150,103,44,70,220,220,220);
    Fill(cards,1280,150,185,70,42,70,70,70);
    for(int slot=0;slot<3;slot++) {
      int x=974-(int)Math.Round(slot*220*2.0/3);
      Fill(cards,1280,x+12,71,8,9,210,210,210);
      Fill(cards,1280,x+100,67,7,10,210,210,210);
    }
    KeyedShelf(cards,new byte[cards.Length]);
    string dir=Environment.GetEnvironmentVariable("PRTS_SHOP_REPLAY_DIR");
    if (!String.IsNullOrEmpty(dir)) {
      KeyedShelf(ReplayStrip(dir,"z_6"),ReplayStrip(dir,"c_ready"));
      KeyedShelf(ReplayStrip(dir,"z_7"),ReplayStrip(dir,"exact_67_5"));
    }
  }
  static void AmbiguousShop(int pct, int priceOffset) {
    int w=1600,h=900,top=594;
    byte[] b = new byte[w*(h-top)*4];
    double unit=h/1080.0, k=unit*pct/90.0;
    int x=(int)Math.Round((1461-5.5*(pct-90))*unit), y=(int)Math.Round(h-272*k-36*(k-unit))-top;
    // Dark headers and a broad interior support neighbouring grids too. Only
    // three price tags are visible; the fourth is covered by a highlight.
    Fill(b,w,x-(int)(790*k),y+(int)(72*k),(int)(1000*k),(int)(140*k),115,115,115);
    for(int i=1;i<=3;i++) Fill(b,w,x+(int)((priceOffset-3)*k-(220+2.3*(pct-90))*i*unit),y+(int)(10*k),(int)(7*k),(int)(18*k),238,176,32);
    int control=x+(int)(228*k), bottom=h-top;
    Fill(b,w,control+(int)(20*k),bottom-(int)(70*k),(int)(85*k),(int)(18*k),238,238,238);
    Fill(b,w,control+(int)(144*k),bottom-(int)(77*k),(int)(33*k),(int)(46*k),0,210,210);
    Require(!PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,100,4),"prices alone cannot open shop");
    Fill(b,w,control+(int)(30*k),y+(int)(12*k),(int)(30*k),(int)(16*k),238,176,32);
    Require(!PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,100,4,4),"strict mode still requires LEVEL");
    Require(!PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,100,4,3,0,0,true),"blocked corner requires LEVEL");
    if (priceOffset==155 && pct==100) {
      int wide=2134, hint=65;
      byte[] shifted=new byte[wide*(h-top)*4];
      for(int row=0;row<h-top;row++) Buffer.BlockCopy(b,row*w*4,shifted,(row*wide+wide-w-hint)*4,w*4);
      var candidate=new PrtsGameViewportWatcher.ShopAnchor();
      for(int i=0;i<3;i++) candidate.Observe(shifted,wide,h-top,h,top,100,4,3,hint,false);
      Require(!candidate.Ready,"a left inset hint needs four samples even at configured scale");
      candidate.Observe(shifted,wide,h-top,h,top,100,4,3,hint,false);
      Require(candidate.Inset==hint && candidate.Ui==100,"independent aligned shelf can confirm ultrawide hint");
    }
    foreach(int cfg in new int[]{90,95,100}) foreach(int slots in new int[]{4,5,6}) {
      var shelf=new PrtsGameViewportWatcher.ShopAnchor();
      for(int i=0;i<2;i++) Require(shelf.Observe(b,w,h-top,h,top,cfg,slots,3,0,false,true),"frozen shelf stays visible");
      Require(shelf.Ui==0 && shelf.Inset==-1,"frozen shelf must not lock");
      for(int i=0;i<2;i++) shelf.Observe(b,w,h-top,h,top,cfg,slots,3,0,false);
      Require(shelf.Ready==(cfg==pct),"two frames may only confirm baseline "+cfg+"/"+pct);
      if (!shelf.Ready) for(int i=0;i<2;i++) shelf.Observe(b,w,h-top,h,top,cfg,slots,3,0,false);
      Require(shelf.Ui==pct && shelf.Inset==0,"price grid "+pct+" got "+shelf.Ui+" cfg="+cfg+" slots="+slots);
    }
    var held=new PrtsGameViewportWatcher.ShopAnchor();
    var drawer=new PrtsGameViewportWatcher.ShopAnchor();
    for(int i=0;i<4;i++) drawer.Observe(b,w,h-top,h,top,100,4,3,0,false,false,true);
    Require(drawer.Ready && drawer.Ui==pct,"independent prices and precise grid bootstrap under detail");
    int previous=pct==90 ? 100 : 90;
    held.Inset=0; held.Ui=previous;
    held.Observe(b,w,h-top,h,top,100,4,3,0,false,true);
    Require(!held.Pending && !held.Conflicting,"drag cannot start or invalidate a fit");
    for(int i=0;i<6;i++) held.Observe(b,w,h-top,h,top,100,4,3,0,false,false,true);
    Require(held.Ui==previous && !held.Pending,"drawer never refits an existing lock");
    for (int i=0;i<4;i++) held.Observe(b,w,h-top,h,top,100,4,3,0,false);
    held.Observe(b,w,h-top,h,top,100,4,3,0,false,true);
    Require(held.Conflicting && !held.Pending,"drag does not restore the stale grid or keep requesting fast probes");
    for (int i=0;i<4;i++) held.Observe(b,w,h-top,h,top,100,4,3,0,false);
    Require(held.Ui==previous,"short bursts interrupted by drag cannot change fit");
    held.Observe(b,w,h-top,h,top,100,4,3,0,false);
    Require(held.Ui==pct,"sustained price grid can confirm real scale change");
    // LEVEL and card interiors still work when the entire corner is covered.
    int level=x-(int)(3*(220+2.3*(pct-90))*unit+85*k);
    Fill(b,w,level-(int)(60*k),y+(int)(55*k),(int)(90*k),(int)(115*k),220,220,220);
    Fill(b,w,level-(int)(60*k),y+(int)(180*k),(int)(120*k),(int)(70*k),70,70,70);
    Fill(b,w,level+(int)(30*k),y+(int)(55*k),(int)(30*k),(int)(115*k),20,20,20);
    Require(PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,100,4,3,0,0,true),"blocked corner fallback");
    for(int i=1;i<=3;i++) Fill(b,w,x+(int)((priceOffset-3)*k-(220+2.3*(pct-90))*i*unit),y+(int)(10*k),(int)(7*k),(int)(18*k),0,0,0);
    int weakScale;
    Require(PrtsGameViewportWatcher.ScoreShopUi(b,w,h-top,w,h,top,100,4,3,0,0,false,out weakScale)>0,"opening animation still has broad anchors");
    held.Ui=weakScale;
    Require(!held.Observe(b,w,h-top,h,top,100,4,3,0,false,false,false,false),"an old lock must not light up the opening animation");
    Require(held.Observe(b,w,h-top,h,top,100,4,3,0,false,false,false,true),"weak evidence can maintain an already visible grid");
  }
  static void SparseShelf(int slots) {
    int w=1920,h=1080,top=712;
    byte[] b=new byte[w*(h-top)*4];
    int x=1461, y=808-top;
    int upgrade=x-(slots-1)*220-85;
    Fill(b,w,upgrade-60,y+55,90,115,220,220,220);
    Fill(b,w,upgrade-60,y+180,120,78,78,78,78);
    Fill(b,w,upgrade-12,y+55,22,115,20,20,20);
    Fill(b,w,x+258,y+2,25,32,238,176,32);
    Fill(b,w,x+248,h-top-70,90,19,238,238,238);
    for (int i=0; i<3; i++) {
      int slot=i==0 ? 0 : i==1 ? slots-2 : slots-1;
      int xx=x-slot*220;
      Fill(b,w,xx,y,210,248,120,120,120);
      Fill(b,w,xx+4,y+3,52,60,20,20,20);
      Fill(b,w,xx+13,y+10,15,13,230,230,230);
      Fill(b,w,xx+140,y,30,24,20,20,20);
      Fill(b,w,xx+151,y+6,10,16,215,215,215);
      if (i==1) Require(!PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,90,slots),
        "two cards cannot pass a three-card check "+slots);
    }
    Require(PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,90,slots),
      "empty middle, include first two and last grey-price cards "+slots);
    if (slots>4) Require(!PrtsGameViewportWatcher.EvaluateShopUi(b,w,h-top,w,h,top,90,slots-1),
      "do not count a card beyond the declared slots "+slots);
  }
  static byte[] ShelfStrip(int w,int h,int n,int pct,int layout) {
    // Render only the lower strip. No dark purchased-card texture in empty slots.
    int top=(int)(h*.66), inset=PrtsGameViewportWatcher.ResolveUltraWideHorizontalInset(w,h);
    double unit=Math.Min((w-2*inset)/1920.0,h/1080.0), sc=unit*pct/90.0;
    double end=w-inset-(459+5.5*(pct-90))*unit, pitch=(220+2.3*(pct-90))*unit;
    double y=h-(272+308*(pct-90)/90.0)*unit-top, up=end-(n-1)*pitch-85*sc;
    byte[] strip=new byte[w*(h-top)*4];
    Fill(strip,w,0,0,w,h-top,79,79,79);
    Action<double,double,double,double,int,int,int> box=(x0,y0,width,height,r,g,b)=>{
      int left=(int)Math.Floor(x0+.5),row=(int)Math.Floor(y0+.5);
      Fill(strip,w,left,row,(int)Math.Floor(x0+width+.5)-left,(int)Math.Floor(y0+height+.5)-row,r,g,b);
    };
    box(up-60*sc,y+55*sc,90*sc,115*sc,220,220,220);
    box(up-60*sc,y+180*sc,120*sc,78*sc,78,78,78);
    box(up-12*sc,y+55*sc,22*sc,115*sc,20,20,20);
    if (layout!=6) {
      box(end+228*sc,y,183*sc,42*sc,12,14,18);
      box(end+258*sc,y+2*sc,25*sc,32*sc,238,176,32);
    }
    box(end+228*sc,h-top-78*sc,183*sc,46*sc,28,28,28);
    box(end+248*sc,h-top-70*sc,90*sc,19*sc,238,238,238);
    for(int j=0;j<n;j++) {
      if((layout==1 && j!=0 && j<n-2) || (layout==2 && j>=3)) continue;
      if((layout==3 && j!=0 && j!=n-1) || ((layout==4 || layout==6) && j!=0)
        || (layout==5 && j!=n-1) || layout==7) continue;
      double x=end-j*pitch;
      box(x,y,210*sc,248*sc,120,120,120);
      box(x+4*sc,y+3*sc,52*sc,60*sc,20,20,20);
      box(x+13*sc,y+10*sc,15*sc,13*sc,230,230,230);
      box(x+140*sc,y,30*sc,24*sc,20,20,20);
      box(x+151*sc,y+6*sc,10*sc,16*sc,215,215,215);
    }
    return strip;
  }
  static void RetainSparseShelf() {
    foreach (int[] size in new[]{new[]{960,540},new[]{1680,1001},new[]{2560,1080}}) {
      int w=size[0],h=size[1],top=(int)(h*.66);
      foreach (int n in new[]{4,5,6}) foreach(int pct in new[]{90,94,100}) {
        int newPct=pct==100 ? 90 : 100;
        byte[] full=ShelfStrip(w,h,n,pct,0), moved=ShelfStrip(w,h,n,newPct,0);
        byte[] empty=ShelfStrip(w,h,n,pct,7), missingCoin=ShelfStrip(w,h,n,pct,6);
        foreach(int layout in new[]{3,4,5}) {
          var grid=new PrtsGameViewportWatcher.ShopAnchor();
          byte[] strip=ShelfStrip(w,h,n,pct,layout);
          string label=w+"/"+n+"/"+pct+"/"+layout;
          Func<byte[],bool> probe=b=>grid.Observe(b,w,h-top,h,top,100,n,3,0,false);
          for(int i=0;i<6;i++) Require(!probe(strip) && !grid.Ready,"sparse cold start "+label);
          for(int i=0;i<4;i++) probe(full);
          int margin=grid.Inset;
          Require(grid.Ready && grid.Ui==pct,"full grid must lock "+label);
          for(int i=0;i<6;i++) Require(probe(strip) && grid.Retained && grid.Ui==pct && grid.Inset==margin,
            "keep an independently verified sparse shelf in place "+label);
          Require(!probe(missingCoin) && !probe(empty) && !grid.Retained,"require controls and a surviving card "+label);
          Require(!grid.Observe(strip,w,h-top,h,top,100,n,3,0,true),"blocked "+label);
          Require(!grid.Observe(strip,w,h-top,h,top,100,n,3,0,false,false,true,true),"drawer "+label);
          Require(!grid.Observe(strip,w,h-top,h,top,100,n,3,0,false,true,false,true),"freeze "+label);
          Require(!probe(ShelfStrip(w,h,n,newPct,layout)) && grid.Ui==pct,"wrong-scale sparse cards "+label);
          probe(moved);
          Require(grid.Conflicting && grid.Ui==pct,"pause on a precise contradiction "+label);
          Require(!probe(strip) && grid.Conflicting && grid.Pending,"one weak vote cannot restore "+label);
          Require(!probe(empty) && grid.Conflicting && !grid.Pending,"unknown frames cannot restore "+label);
          Require(!probe(strip) && probe(strip) && !grid.Conflicting && grid.Retained
            && grid.Ui==pct && grid.Inset==margin,"two consecutive old-grid votes restore without learning "+label);
        }
      }
    }
  }
  static void SparseTransitions() {
    foreach (int[] size in new[]{new[]{960,540},new[]{1600,900},new[]{1680,1001},new[]{2560,1080}}) {
      int w=size[0],h=size[1],top=(int)(h*.66);
      foreach(int n in new[]{4,5,6}) for(int layout=0;layout<=2;layout++) {
        var held=new PrtsGameViewportWatcher.ShopAnchor();
        foreach(int pct in new[]{100,90,93,95,97,99,100}) {
          byte[] strip=ShelfStrip(w,h,n,pct,layout);
          string label=w+"/"+n+"/"+layout+"/"+pct;
          int count=held.Ready ? 5 : 2;
          for(int i=1;i<=count;i++) {
            bool raw=held.Observe(strip,w,h-top,h,top,100,n,3,0,false);
            Require(raw && (i==count ? held.Ui==pct && !held.Conflicting : held.Pending && (!held.Ready || held.Conflicting)),
              "separated card headers must pause and replace only the old grid "+label+" vote "+i);
          }
          Require(held.Observe(strip,w,h-top,h,top,100,n,3,0,false) && !held.Conflicting && !held.Pending,
            "confirmed sparse grid remains stable "+label);
        }
      }
    }
  }
  static void WindowEvidence() {
    RetainSparseShelf();
    SparseTransitions();
    foreach (int n in new[]{4,5,6}) SparseShelf(n);
    Require(PrtsGameViewportWatcher.MatchesClient("pc","Arknights.exe"),"PC identity");
    Require(!PrtsGameViewportWatcher.MatchesClient("pc","MuMuPlayer.exe"),"PC must not fall through to MuMu");
    Require(!PrtsGameViewportWatcher.MatchesClient("mumu","Arknights.exe"),"MuMu must not attach to PC");
    long area=1920L*1080;
    for (int i=0;i<60;i++) Require(!PrtsGameViewportWatcher.BlocksWholeOverlay((259+i%2)*130,area,false,true,false),
      "a pet near the old size threshold cannot hide both layers");
    Require(PrtsGameViewportWatcher.BlocksWholeOverlay(area/2,area,false,false,true),"opaque foreground obstruction");
    Require(!PrtsGameViewportWatcher.BlocksWholeOverlay(area,area,false,true,false),"unknown layered alpha alone is insufficient");
    int w=2560,h=1080;
    byte[] wide=new byte[w*h*4];
    Require(PrtsGameViewportWatcher.MeasureBlackBars(wide,w,h)==0,"black transition");
    Fill(wide,w,180,0,w-360,h,105,80,70);
    Require(PrtsGameViewportWatcher.MeasureBlackBars(wide,w,h)==180,"actual partial bars, not a forced 16:9");
    Fill(wide,w,0,0,180,h,105,80,70);
    Require(PrtsGameViewportWatcher.MeasureBlackBars(wide,w,h)==0,"asymmetric content");
    var measured=new PrtsGameViewportWatcher.TrimGate();
    measured.Measure(180);
    Require(measured.IntervalMs<=200 && !measured.Active,"second black-bar vote uses a quick probe");
    measured.Measure(180);
    Require(measured.Active && measured.IntervalMs<=800 && measured.IntervalMs>=500,"confirmed bars use steady probes");
    measured.Measure(315);
    Require(measured.Active && measured.Margin==180,"one noisy edge never moves the lock");
    measured.Measure(0);
    Require(measured.Active && measured.IntervalMs<=200,"first lost edge schedules a quick probe");
    measured.Measure(0);
    Require(measured.Active && measured.IntervalMs<=200,"second lost edge retains the measured crop");
    measured.Measure(0);
    Require(measured.Margin==0 && !measured.Active,"drop confirmed stale bar geometry");
    Require(measured.IntervalMs>=500,"exit does not stay at burst frequency");
    byte[] tall=new byte[1680*1050*4];
    Fill(tall,1680,0,52,1680,946,150,100,70);
    Require(PrtsGameViewportWatcher.MeasureBlackBars(tall,1680,1050)==52,"vertical letterbox");
  }
  public static void Run() {
    WindowEvidence();
    ColdShop90();
    for (int flags=0;flags<64;flags++) {
      bool allowed=PrtsGameViewportWatcher.CanLearn((flags&1)!=0,(flags&2)!=0,(flags&4)!=0,
        (flags&8)!=0,(flags&16)!=0,(flags&32)!=0);
      Require(allowed==(flags==1),"background, settling, drag, picking or obstruction must freeze geometry "+flags);
    }
    var trim=new PrtsGameViewportWatcher.TrimGate();
    trim.Observe(true);
    Require(!trim.Active,"single dark flash cannot trim");
    trim.Observe(true);
    Require(trim.Active,"two bar samples enter trim");
    foreach (bool sample in new[]{false,false,true,false,false}) {
      trim.Observe(sample);
      Require(trim.Active,"one or two misses preserve the physical profile; a hit restarts the count");
    }
    trim.Observe(false);
    Require(!trim.Active,"three consecutive misses leave trim");
    trim.Observe(true); trim.Observe(true); trim.Reset();
    Require(!trim.Active,"changing target resets trim immediately");
    byte[] scene=new byte[384*216*4];
    var gate=new PrtsGameViewportWatcher.SceneGate();
    Require(PrtsGameViewportWatcher.SceneMask(scene,false)==0,"black frame");
    Fill(scene,384,0,0,384,216,120,120,120);
    Fill(scene,384,6,5,22,19,100,24,24);
    Fill(scene,384,10,10,5,7,180,180,180);
    Fill(scene,384,340,2,42,28,225,225,225);
    Require(PrtsGameViewportWatcher.SceneMask(scene,false)==2,"no player rail");
    for(int column=7;column<22;column+=2) Fill(scene,384,column,45,1,60,190,190,190);
    Require(PrtsGameViewportWatcher.SceneMask(scene,false)==3,"board and rail");
    SnowBoard(scene);
    ExitRedWindow(scene);
    Require(PrtsGameViewportWatcher.SceneMask(scene,true)==0,"detail veto");
    Require(gate.Observe(3,false)==0 && gate.Observe(3,false)==3,"confirm both regions");
    Require(gate.Observe(0,false)==3,"one flash holds the last confirmed shelf without sampling");
    Require(gate.Observe(3,false)==3,"single flash recovery does not need reconfirmation");
    Require(gate.Observe(2,false)==3 && gate.Observe(2,false)==2,"two rail misses leave the shelf visible");
    Require(gate.Observe(0,false)==2 && gate.Observe(0,false)==0,"second shelf miss hides");
    Require(gate.Observe(3,false)==0 && gate.Observe(3,false)==3 && gate.Observe(0,true)==0,"detail and texture veto immediately");
    Require(gate.Observe(3,false)==0 && gate.Observe(3,false)==3 && gate.Reset()==0 && gate.Observe(3,false)==0,"session reset clears all evidence");
    gate.ObserveExit(true,true);
    Require(gate.ExitCovered,"covered exit raises a warning");
    gate.ObserveExit(false,true);
    Require(!gate.ExitCovered,"shelf-only probing clears the warning");
    gate.ObserveExit(true,true);
    gate.Reset();
    Require(!gate.ExitCovered,"leaving the target clears the warning");
    byte[] noGlyph=(byte[])scene.Clone();
    Fill(noGlyph,384,6,5,22,19,100,24,24);
    foreach (var weak in new byte[][]{noGlyph,null}) {
      int missed=0;
      gate.Sample(scene,false,PrtsGameViewportWatcher.Cover.Clear);
      gate.Sample(weak,false,PrtsGameViewportWatcher.Cover.Clear);
      Require(!gate.ProbeShop && gate.NoProbeVisible(true,true,2,ref missed),"one glyph/capture miss holds a confirmed shelf");
      Require(gate.NoProbeVisible(true,false,2,ref missed) && missed==1,"polling cannot spend a miss");
      gate.Sample(weak,false,PrtsGameViewportWatcher.Cover.Clear);
      Require(!gate.NoProbeVisible(true,true,2,ref missed),"second glyph/capture miss hides");
    }
    int negatives=0;
    byte[] settle=(byte[])scene.Clone();
    Fill(settle,384,180,80,94,60,85,85,85);
    Fill(settle,384,180,90,94,38,170,170,170);
    gate.Sample(settle,false,PrtsGameViewportWatcher.Cover.Clear);
    Require(gate.Obstruction==PrtsGameViewportWatcher.Cover.Popup && !gate.ProbeShop
      && !gate.NoProbeVisible(true,true,2,ref negatives),"dim settlement band with two boundaries hides immediately");
    Fill(settle,384,180,128,94,14,170,170,170);
    gate.Sample(settle,false,PrtsGameViewportWatcher.Cover.Clear);
    Require(gate.ProbeShop,"one boundary cannot establish settlement");
    byte[] ready=(byte[])scene.Clone();
    Fill(ready,384,146,201,92,5,150,150,150);
    Fill(ready,384,150,201,10,5,230,230,230);
    Fill(ready,384,146,207,92,4,30,30,30);
    gate.Sample(ready,false,PrtsGameViewportWatcher.Cover.Clear);
    Require(!gate.ProbeShop && !gate.NoProbeVisible(true,true,2,ref negatives),"ready banner hides immediately");
    gate.Reset();
    Require(!gate.NoProbeVisible(true,false,2,ref negatives),"inactive window hides immediately");
    var companion=new PrtsGameViewportWatcher.CompanionGate();
    byte[] waiting=(byte[])scene.Clone(), rail=new byte[1010*640*4];
    Fill(waiting,384,70,50,36,88,15,23,40);
    Fill(waiting,384,340,2,44,30,29,30,31);
    Fill(waiting,384,125,194,135,16,74,74,74);
    Fill(rail,1010,150,390,315,48,15,23,40);
    Fill(rail,1010,150,390,315,6,0,159,255);
    for(int i=0;i<120;i++) {
      byte[] frame=i%8<5 ? waiting : scene;
      int vote=PrtsGameViewportWatcher.SceneMask(frame,false);
      if(frame==waiting) Require(vote==0,"waiting and darkened board fail the old positive vote");
      gate.Observe(vote);
      bool veto=PrtsGameViewportWatcher.CompanionObstructed(frame,false)
        || PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(rail,1010,640,1920,1080,165,0)
        || PrtsGameViewportWatcher.TextureCover(rail,1010,640,1920,1080,165,0,frame)!=PrtsGameViewportWatcher.Cover.Clear;
      Require(!veto && companion.CompanionVisible(true,true,true,false,veto),"own PRTS strip or waiting flickered at "+i);
    }
    int steady=companion.SteadyTicks;
    int interval=PrtsGameViewportWatcher.CompanionInterval(false,steady,false,0);
    Require(interval>PrtsGameViewportWatcher.CompanionInterval(false,0,false,0),"idle scene slows down before board lock");
    Require(interval>PrtsGameViewportWatcher.CompanionInterval(true,steady,false,0),"click still requests fast sampling");
    Require(companion.CompanionVisible(true,true,true,true,false) && companion.SteadyTicks==0,"one covered exit waits for confirmation");
    Require(companion.CompanionVisible(true,true,false,false,false),"unsampled ticks cannot vote");
    Require(!companion.CompanionVisible(true,true,true,true,false),"confirmed exit coverage");
    Require(!companion.CompanionVisible(true,true,false,false,false)
      && !companion.CompanionVisible(true,true,false,false,false),"capture failures cannot dismiss a confirmed veto");
    Require(!companion.CompanionVisible(true,false,false,false,false),"obscured window resets evidence");
    Require(companion.CompanionVisible(true,true,true,false,false),"restored window uses protocol");
    Require(!companion.CompanionVisible(false,true,true,false,false),"no match/no companion");
    byte[] lobby=(byte[])scene.Clone(), modal=(byte[])scene.Clone(), chat=(byte[])scene.Clone(), watch=(byte[])scene.Clone();
    Fill(lobby,384,6,5,22,19,120,120,120);
    Require(!PrtsGameViewportWatcher.CompanionObstructed(lobby,true),"covered exit cannot vote on red pixels");
    Fill(modal,384,115,94,154,38,20,20,20);
    Fill(chat,384,7,150,80,35,18,18,18);
    Fill(watch,384,147,181,90,8,125,137,131);
    Require(!PrtsGameViewportWatcher.CompanionObstructed(chat,false)
      && !PrtsGameViewportWatcher.CompanionObstructed(watch,false),"dark floor or plain gray bar is not enough");
    for (int x=15;x<45;x+=5) Fill(chat,384,x,153,2,28,0,158,239);
    Require(PrtsGameViewportWatcher.CompanionObstructed(chat,false),"thin chat text");
    Fill(chat,384,60,154,7,7,0,158,239);
    Fill(watch,384,181,183,16,4,240,240,240);
    Require(PrtsGameViewportWatcher.Spectating(watch) && !PrtsGameViewportWatcher.CompanionObstructed(watch,false),"spectator keeps rail");
    Fill(watch,384,147,181,90,8,31,136,159);
    Fill(watch,384,181,183,16,4,240,240,240);
    Require(PrtsGameViewportWatcher.Spectating(watch) && !PrtsGameViewportWatcher.CompanionObstructed(watch,false),"cyan spectator bar freezes only learning");
    foreach(byte[] screen in new[]{lobby,modal,chat}) {
      bool blocked=PrtsGameViewportWatcher.CompanionObstructed(screen,false);
      Require(blocked && !companion.CompanionVisible(true,true,true,false,blocked),"hide on first confirmed obstruction");
      Require(!companion.CompanionVisible(true,true,false,false,false)
        && !companion.CompanionVisible(true,true,true,false,false)
        && !companion.CompanionVisible(true,true,true,false,true)
        && !companion.CompanionVisible(true,true,true,false,false)
        && companion.CompanionVisible(true,true,true,false,false),"two consecutive fresh clear samples restore the rail");
    }
    byte[] popup=(byte[])waiting.Clone(), patch=Convert.FromBase64String("${texture}");
    for(int j=0;j<${height};j++) for(int i=0;i<${width};i++) {
      int v=patch[j*${width}+i];
      Fill(popup,384,${x}+i*${step},${y}+j*${step},1,1,v,v,v);
    }
    bool textureVeto=PrtsGameViewportWatcher.TextureCover(rail,1010,640,1920,1080,165,0,popup)==PrtsGameViewportWatcher.Cover.Popup;
    Require(textureVeto && !companion.CompanionVisible(true,true,true,false,textureVeto),"popup veto even without board votes");
    companion.Reset();
    byte[] prep=(byte[])scene.Clone();
    Fill(prep,384,290,50,56,88,30,30,30);
    Fill(prep,384,325,27,54,15,180,180,180);
    Require(PrtsGameViewportWatcher.SceneMask(prep,false)==0,"one flank and bright patch alone insufficient");
    Fill(prep,384,135,196,100,8,15,170,185);
    Require(PrtsGameViewportWatcher.SceneMask(prep,false)==1,"ready waiting banner keeps rail only");
    Require(PrtsGameViewportWatcher.SceneMask(prep,true)==0,"detail overrides waiting");
    byte[] noClock=(byte[])prep.Clone();
    Fill(noClock,384,340,2,44,30,0,0,0);
    Fill(noClock,384,325,27,54,15,180,180,180);
    Require(PrtsGameViewportWatcher.SceneMask(noClock,false)==0,"ready button cannot double as the clock");
    Fill(prep,384,135,196,100,8,20,20,20);
    Fill(prep,384,345,43,5,7,10,180,190);
    Require(PrtsGameViewportWatcher.SceneMask(prep,false)==1,"ready seat markers without banner");
    Fill(prep,384,6,41,21,99,30,30,30);
    Require(PrtsGameViewportWatcher.SceneMask(prep,false)==0,"ready without portraits");
    Fill(scene,384,0,39,384,104,24,24,24);
    for(int column=7;column<22;column+=2) Fill(scene,384,column,45,1,60,190,190,190);
    Require(PrtsGameViewportWatcher.SceneMask(scene,false)==2,"roster permits separate shelf probe");
    Fill(scene,384,6,5,22,19,56,20,20);
    Require(PrtsGameViewportWatcher.SceneMask(scene,false)==0,"dim glyph veto");
    ThickPortraitRim(1920,0);
    ThickPortraitRim(2560,195);
    foreach(int pct in new int[]{90,95,100,91,92,93,94,96,97,98,99}) {
      for(int n=2;n<=4;n++) {
        Portrait(1280,720,n,pct); Portrait(1920,1080,n,pct); Portrait(1920,1200,n,pct);
        Portrait(2560,1440,n,pct); Portrait(3440,1440,n,pct); Portrait(3840,2160,n,pct);
        Portrait(1920,1009,n,pct); Portrait(2560,1404,n,pct); Portrait(1366,768,n,pct);
        Portrait(1280,800,n,pct); Portrait(1024,700,n,pct); Portrait(1440,900,n,pct);
        Portrait(2560,1080,n,pct); Portrait(3840,1600,n,pct); Portrait(5120,1440,n,pct);
      }
      AmbiguousShop(pct,105);
      AmbiguousShop(pct,155);
      Shop(pct);
    }
    var board=new PrtsGameViewportWatcher.BoardAnchor();
    for(int i=0;i<6;i++) board.Observe(1920,0,0,0,95,false,true);
    Require(!board.Locked && board.Ui==0,"spectator cannot bootstrap a cold grid");
    for(int i=0;i<3;i++) board.Observe(1920,0,0,0,100,false);
    for(int i=0;i<12;i++) board.Observe(1920,0,0,0,95,false,true);
    Require(board.Ui==100,"spectator portrait cannot move a verified grid");
    for(int i=0;i<8;i++) board.Observe(1920,0,156,156,0,true);
    Require(board.Locked && board.Left==0 && board.Ui==100,"hidden drawer freezes verified fit");
    for(int i=0;i<3;i++) board.Observe(1920,0,156,156,0,false);
    Require(board.Left==0,"spectator title cannot replace fit");
    for(int i=0;i<6;i++) board.Observe(1920,0,-1,-1,0,false);
    Require(board.Locked && board.Left==0 && board.Ui==100,"nine missed frames are not new evidence");
    for(int i=0;i<30;i++) board.Observe(1920,0,-1,-1,0,false);
    for(int i=0;i<8;i++) board.Observe(1920,0,15,0,0,false);
    Require(board.Locked && board.Left==0 && board.Ui==100,"even a plausible title must not replace a verified fit");
    Require(!board.Conflicting,"unverified title cannot pause a portrait column");
    board.Observe(1920,0,34,0,97,false);
    Require(board.Conflicting && board.Pending && board.Left==0 && board.Ui==100,"first precise contradiction pauses the old portrait grid");
    board.Observe(1920,0,-1,-1,0,false);
    Require(board.Conflicting && !board.Pending,"a weak sample neither restores a contradicted grid nor requests endless rapid probes");
    board.Observe(1920,0,0,0,100,false);
    Require(!board.Conflicting,"correct grid can return on the next confirmed sample");
    board.Observe(1920,0,34,0,97,false);
    for(int i=0;i<2;i++) board.Observe(1920,0,0,0,0,false);
    Require(board.Conflicting && board.Pending,"returning title still needs a third vote");
    board.Observe(1920,0,0,0,0,false,true);
    Require(board.Conflicting && !board.Pending,"spectator breaks title votes");
    for(int i=0;i<3;i++) board.Observe(1920,0,0,0,0,false);
    Require(!board.Conflicting && board.Left==0 && board.Ui==100,"recheck a false margin jump without changing fit");
    board.Observe(1920,0,0,0,95,false);
    for(int i=0;i<5;i++) board.Observe(1920,0,0,0,0,false);
    Require(board.Conflicting && board.Ui==100,"a title cannot verify scale");
    board.Observe(1920,0,0,0,100,false);
    for(int i=0;i<2;i++) board.Observe(1920,0,34,0,97,false);
    board.Freeze();
    for(int i=0;i<2;i++) board.Observe(1920,0,34,0,97,false);
    Require(board.Left==0 && board.Ui==100,"drag breaks the pending streak");
    board.Observe(1920,0,34,0,97,false);
    Require(!board.Conflicting,"the replacement portrait column is ready after three consecutive votes");
    Require(board.Left==34 && board.Right==0 && board.Ui==97,"a sustained portrait grid can replace the fit");
    board.Reset();
    Require(!board.Locked && board.Ui==0,"real geometry change invalidates left fit");
    for(int i=0;i<6;i++) board.Observe(1920,0,156,156,0,false);
    Require(!board.Locked,"false red jump cannot initialize an empty fit");
    for(int i=0;i<3;i++) board.Observe(1920,0,12,0,0,false);
    Require(board.Locked && board.Left==12 && board.Right==0,"plausible title can bootstrap an empty fit");
    // At y=694 the last portrait rim + blue goal used to look like a detail
    // bar only while the companion itself was drawn (feedback flicker).
    byte[] detail = new byte[1010*640*4];
    Fill(detail,1010,413,528,177,3,0,159,255);
    for (int i=0; i<4; i++) {
      Fill(detail,1010,32,528,110,3,0,159,i%2==0 ? 255 : 0);
      Require(!PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(detail,1010,640,1920,1080,165,0),"portrait + goal is not a drawer");
    }
    Fill(detail,1010,120,411,495,6,0,159,255);
    Require(PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(detail,1010,640,1920,1080,165,0),"connected detail bar");
    // When PRTS's own 3rd companion bar covers x=175..465 on top of the detail drawer's
    // thick blue bar (yRef=554..565, x=0..672), the drawer must STILL be detected so it auto-hides!
    byte[] occludedDetail = new byte[1010*640*4];
    Fill(occludedDetail,1010,0,390,175,11,0,159,255);
    Fill(occludedDetail,1010,468,390,210,11,0,159,255);
    Require(PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(occludedDetail,1010,640,1920,1080,165,0),"companion-occluded thick detail bar still hides");
    Broadcasts(waiting,occludedDetail);
    byte[] shortBar = new byte[1010*640*4];
    Fill(shortBar,1010,0,327,552,10,0,159,255);
    Fill(shortBar,1010,142,327,323,10,42,44,53);
    Fill(shortBar,1010,470,344,96,58,212,201,176);
    Require(PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(shortBar,1010,640,1920,1080,165,0),"device bar stops before numbers, transparent skill header");
    Fill(shortBar,1010,0,327,30,10,0,0,0);
    Require(!PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(shortBar,1010,640,1920,1080,165,0),"short blue goal lacks left edge");
    // Thin 3px portrait rim at x=32..142 + thick blue goal at x=468..678 must NOT trigger (misses left edge & thickness).
    byte[] thinRimGoal = new byte[1010*640*4];
    Fill(thinRimGoal,1010,32,390,110,3,0,159,255);
    Fill(thinRimGoal,1010,468,390,210,11,0,159,255);
    Require(!PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(thinRimGoal,1010,640,1920,1080,165,0),"thin portrait rim + goal cannot false-trigger");
    byte[] skill=(byte[])detail.Clone();
    Fill(skill,1010,520,411,16,6,80,80,80);
    Require(!PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(skill,1010,640,1920,1080,165,0),"broken skill streak");
    Fill(skill,1010,120,411,495,6,0,159,255);
    Fill(skill,1010,470,427,180,50,206,217,225);
    Require(!PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(skill,1010,640,1920,1080,165,0),"blue beam without dark panel");
    Fill(detail,1010,0,390,678,11,0,159,255);
    Fill(detail,1010,0,408,678,65,19,23,36);
    for(int i=0;i<6;i++) {
      byte[] sample=i<2 ? occludedDetail : i<4 ? detail : rail;
      bool veto=PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(sample,1010,640,1920,1080,165,0);
      bool visible=companion.CompanionVisible(true,true,true,false,veto);
      Require(visible==(i>=5),"drawer transition at "+i);
    }
    Require(companion.CompanionVisible(true,true,true,false,
      PrtsGameViewportWatcher.EvaluateOperatorDetailBlueBar(skill,1010,640,1920,1080,165,0)),"isolated skill flash cannot hide");
  }
}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-fit-'));
    try {
      const filename = path.join(dir, 'native.cs');
      fs.writeFileSync(filename, source + '\n' + harness, 'utf8');
      execFileSync('powershell.exe', ['-NoProfile', '-Command',
        `$ErrorActionPreference='Stop'; Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition (Get-Content -LiteralPath '${filename.replace(/'/g, "''")}' -Raw -Encoding UTF8); [OverlayRegression]::Run()`],
      { windowsHide: true });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

test('校准在已有覆层上启动时置顶并通知 HUD，重复启动保留草稿', () => {
  const f = createFixture({ hudVisible: true, withShopCheckWatcher: true });
  try {
    f.emitViewport({ ...fittedFrame, foreground: true, prtsFocused: true });
    f.invoke('game-overlay-companions', {
      visible: true,
      view: 'bonds',
      style: 'minimal',
      rows: [{ seat: 1, name: 'P1', shopLevel: 4, bonds: [], leaked: 0, assisted: 0, damage: 0, sharePct: 0, color: '#00e5ff' }],
    });
    const win = f.instances[0];
    assert.ok(win && win.isVisible(), 'overlay already visible via live companions');

    const callsBefore = win.calls.length;
    const hudBefore = f.hudCalls.length;
    const hudSentBefore = f.hudSent.length;
    const started = startSession(f, f.hudWindow.webContents);
    assert.equal(started.pickTarget, 'shop');
    assert.equal(started.visible, true);
    const recentOverlay = win.calls.slice(callsBefore);
    assert.ok(recentOverlay.some(c => c.method === 'setAlwaysOnTop' && c.args[0] === true), 're-assert alwaysOnTop on visible overlay');
    assert.ok(recentOverlay.some(c => c.method === 'moveTop'), 're-raise visible overlay above game');
    assert.equal(ignoresMouse(win), true);
    assert.ok(f.hudCalls.slice(hudBefore).some(c => c.method === 'moveTop'), 'keep HUD above picker');
    assert.ok(f.hudSent.length > hudSentBefore, 'broadcast state to HUD');

    const active = sendDraft(f, started.pickId, legacyCalibration, 'left');
    assert.deepEqual(startSession(f, f.hudWindow.webContents), active);
    assert.deepEqual(f.hudSent.at(-1).payload.pickDraft, legacyCalibration);
    assert.equal(ignoresMouse(win), false);
    assert.equal(cancelSession(f, started.pickId).pickTarget, null);
    assert.equal(ignoresMouse(win), true);
    assert.equal(win.isVisible(), true, 'live companions remain visible after cancellation');
  } finally { f.cleanup(); }
});

test('校准被挡后暂停并恢复，最小化与无游戏窗口互切立刻广播 blockingReason', () => {
  const f = createFixture({ hudVisible: true, withShopCheckWatcher: true });
  try {
    f.emitViewport(fittedFrame);
    const { pickId } = startSession(f, f.hudWindow.webContents);
    assert.equal(sendDraft(f, pickId).calibrationPending, false);

    f.emitViewport({ ...fittedFrame, foreground: false, prtsFocused: false, occluded: true });
    assert.equal(f.overlay.getState().visible, false);
    assert.equal(f.hudSent.at(-1).payload.calibrationPending, true);
    assert.deepEqual(f.hudSent.at(-1).payload.pickDraft, neutralCalibration);

    f.emitViewport(fittedFrame);
    assert.equal(f.overlay.getState().visible, true);
    assert.equal(f.hudSent.at(-1).payload.calibrationPending, false);
    assert.equal(f.hudSent.at(-1).payload.pickId, pickId);
    cancelSession(f, pickId);

    // 2. minimized <-> no-game-window transition broadcasts immediately
    f.emitViewport({ client: 'pc', minimized: true, x: 0, y: 0, width: 1920, height: 1080 });
    assert.equal(f.overlay.getState().blockingReason, 'minimized');
    const sentBeforeClose = f.mainSent.length;
    f.emitViewport({ client: 'none', minimized: false });
    assert.equal(f.overlay.getState().blockingReason, 'no-game-window');
    assert.ok(f.mainSent.length > sentBeforeClose, 'minimized -> no-game-window must broadcast to renderer');
    assert.equal(f.mainSent.at(-1).payload.blockingReason, 'no-game-window');

    const sentBeforeMin = f.mainSent.length;
    f.emitViewport({ client: 'pc', minimized: true, x: 0, y: 0, width: 1920, height: 1080 });
    assert.equal(f.overlay.getState().blockingReason, 'minimized');
    assert.ok(f.mainSent.length > sentBeforeMin, 'no-game-window -> minimized must broadcast to renderer');
    assert.equal(f.mainSent.at(-1).payload.blockingReason, 'minimized');
  } finally { f.cleanup(); }
});

test('scene guard: locks and protocol timeout cannot override a rejected area', () => {
  const viewport = { sceneGuard: true, client: 'pc', foreground: true, dipRect: { width: 1920, height: 1080 },
    shopUiVisible: false, companionUiVisible: false };
  const request = { viewport, enabled: true, hasShopContent: true, hasCompanionContent: true,
    companionLockVisible: true, shopProtocolPriority: true, shopVisualDegraded: true };
  assert.equal(computeGameOverlayShouldShow(request), false);
  viewport.shopUiVisible = true;
  assert.equal(computeGameOverlayShouldShow(request), true);
  viewport.dragging = true;
  assert.equal(computeGameOverlayShouldShow(request), true);
  viewport.shopUiVisible = false;
  viewport.companionUiVisible = true;
  assert.equal(computeGameOverlayShouldShow(request), true);
  assert.equal(computeGameOverlayShouldShow({ ...request, picking: true }), false);
});

test('left rail and shop accept independent writes only for the active draw session, including an empty shelf', () => {
  const f = createFixture({ withShopCheckWatcher: true });
  try {
    const feed = { status: 'listening', overlaySession: 'overlay-1', report: { capture: { match: 0, round: 1 } } };
    const rail = { visible: true, matchKey: feed.overlaySession, view: 'bonds', round: 1, rows: [{ seat: 1 }, { seat: 2 }] };
    const shop = { matchKey: feed.overlaySession, active: true, totalSlots: 5, shopMarkers: [{ visualSlot: 0, tier: 'key' }] };
    f.overlay.updateBattleFeed(feed);
    f.overlay.syncCompanions(rail);
    f.overlay.syncPayload(shop);
    const tick = () => f.emitViewport({ ...fittedFrame, sceneGuard: true, shopUiVisible: true,
      companionUiVisible: true, shopCheckSeq: f.shopConfigWrites.at(-1).seq });
    tick();
    const last = () => f.instances[0].sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1).payload;
    const renderer = f.instances[0].webContents;
    const draw = { seq: last().drawSeq, left: 2, shop: 1 };
    assert.ok(draw.seq > 0);
    assert.equal(f.invoke('game-overlay-drawn', draw), false, 'only the overlay window can acknowledge drawing');
    assert.equal(f.invoke('game-overlay-drawn', { ...draw, shop: 7 }, renderer), false);
    assert.equal(f.invoke('game-overlay-drawn', draw, renderer), true);
    assert.equal(f.invoke('game-overlay-drawn', draw, renderer), false, 'deduplicate receipts');
    assert.deepEqual(f.overlay.getState().drawn, { left: 2, shop: 1 });
    assert.ok(f.invoke('game-overlay-diagnostic').drawMs >= 0);
    f.overlay.updateBattleFeed({ ...feed, report: { capture: { match: 1, round: 1 }, battle_config: { banned_bonds: ['a'] } } });
    f.overlay.syncPayload({ ...shop, active: false, shopMarkers: [] });
    assert.deepEqual(last().companions, rail);
    f.overlay.updateBattleFeed({ ...feed, overlaySession: 'overlay-2' });
    assert.equal(last().companions, null);
    assert.equal(f.invoke('game-overlay-drawn', draw, renderer), false);
    assert.equal(f.overlay.getState().drawn, undefined);
    f.overlay.syncPayload(shop);
    f.overlay.syncCompanions(rail);
    tick();
    assert.equal(f.overlay.isVisible(), false);
    f.overlay.syncCompanions({ ...rail, matchKey: 'overlay-2' });
    f.overlay.syncPayload({ ...shop, matchKey: 'overlay-2' });
    tick();
    assert.equal(f.overlay.isVisible(), true);
    f.overlay.syncCompanions({ ...rail, visible: false });
    f.overlay.syncPayload({ ...shop, active: false, shopMarkers: [] });
    assert.equal(last().companions.matchKey, 'overlay-2');
    assert.equal(last().payload.active, true);
    f.overlay.updateBattleFeed({ ...feed, overlaySession: '' });
    f.overlay.syncCompanions({ ...rail, matchKey: 'overlay-2' });
    f.overlay.syncPayload({ ...shop, matchKey: '' });
    tick();
    assert.equal(f.overlay.isVisible(), false, 'no stale drawings during window handoff');
    f.overlay.updateBattleFeed({ ...feed, overlaySession: 'overlay-3' });
    f.overlay.syncPayload({ ...shop, matchKey: 'overlay-3' });
    tick();
    assert.equal(f.overlay.isVisible(), true);
  } finally { f.cleanup(); }
});

test('live feed clears both layers, rejects late payloads and resumes after a new game', () => {
  const f = createFixture({ withShopCheckWatcher: true });
  try {
    const report = { capture: { match: 1, round: 15, phase: 'prep' }, rounds: { 15: { phase: 'prep' } } };
    const live = { status: 'listening', report, reportEnded: false, reportRun: 1 };
    const shop = { active: true, matchKey: '1:std:', totalSlots: 5, uiScale: 100, upgradeTargetLevel: null,
      shopMarkers: [{ visualSlot: 2, kind: 'operator', tier: 'key', name: '测试', badge: '核心', subtag: '' }] };
    const rail = { visible: true, view: 'bonds', mode: 'auto', style: 'minimal', themeId: 'closure', sortMode: 'seat',
      round: 15, lockVisible: true, rows: [{ seat: 1, shopLevel: 6 }, { seat: 2, shopLevel: 5 }] };
    for (const signal of [{ reportEnded: true }, { report: null }, { status: 'paused' }]) {
      f.overlay.updateBattleFeed(live);
      f.overlay.syncPayload(shop);
      f.overlay.syncCompanions(rail);
      const view = { ...fittedFrame, sceneGuard: true, shopUiVisible: true, companionUiVisible: true,
        shopCheckSeq: f.shopConfigWrites.at(-1).seq };
      f.emitViewport(view);
      f.emitViewport({ ...view, dragging: true });
      assert.equal(f.overlay.isVisible(), true);
      f.overlay.updateBattleFeed({ ...live, ...signal });
      const push = f.instances[0].sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1).payload;
      assert.equal(push.payload.active, false);
      assert.deepEqual(push.payload.shopMarkers, []);
      assert.equal(push.companions, null);
      f.overlay.syncCompanions(rail);
      f.overlay.syncPayload(shop);
      f.emitViewport(view);
      assert.equal(f.overlay.isVisible(), false);
      assert.equal(f.shopConfigWrites.at(-1).checkShopUi, false);
      assert.equal(f.shopConfigWrites.at(-1).checkCompanionUi, false);
    }
    f.overlay.updateBattleFeed({ ...live, report: { capture: { match: 2, round: 1, phase: 'prep' }, rounds: { 1: { phase: 'prep' } } } });
    assert.equal(f.overlay.isVisible(), false);
    f.overlay.syncCompanions({ ...rail, round: 1 });
    f.emitViewport({ ...fittedFrame, sceneGuard: true, companionUiVisible: true, shopUiVisible: false });
    assert.equal(f.overlay.isVisible(), true);
  } finally { f.cleanup(); }
});

test('scene guard: hot config accepts bounded numeric rows only', () => {
  const { withSceneRules } = require('../electron/game-overlay.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-rules-'));
  try {
    fs.mkdirSync(path.join(root, 'catalog'));
    const file = path.join(root, 'catalog', 'pc-overlay-rules.json');
    const config = require('../public/catalog/pc-overlay-rules.json');
    const defaults = PS_VIEWPORT_WATCHER_SCRIPT.match(/static int\[\] SceneRules = \{([^}]+)\}/)[1].split(',').map(Number);
    assert.deepEqual(defaults, Object.values(config.regions).flat());
    assert.ok(PS_VIEWPORT_WATCHER_SCRIPT.includes(`static int PriceOffsetV31 = ${config.priceOffsetV31};`));
    assert.ok(PS_VIEWPORT_WATCHER_SCRIPT.includes(`static int DetailProbeX = ${config.detailProbeX};`));
    const legacy = { ...config, regions: Object.fromEntries(Object.entries(config.regions).slice(0, 15)) };
    fs.writeFileSync(file, JSON.stringify(legacy));
    assert.ok(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, root).includes(`SceneRules = new int[] { ${defaults.join(',')} }`));
    fs.writeFileSync(file, JSON.stringify({ ...config, enabled: false }));
    assert.match(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, root), /SceneConfirm = 0; SceneRules/);
    const bad = { ...config, regions: { ...config.regions, clock: [1, 1, 999, 22, 3, 1] } };
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.equal(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, root), PS_VIEWPORT_WATCHER_SCRIPT);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('guarded two-point pick waits through focus settle, tolerates its own click and releases on blur', () => {
  const f = createFixture({ autoReady: false });
  try {
    const frame = { ...gameFrame, sceneGuard: true, companionUiVisible: false, shopUiVisible: false };
    f.emitViewport(frame);
    assert.equal(f.overlay.updatePrefs({ pickTarget: 'left' }).pickTarget, null);
    f.emitViewport({ ...frame, prtsFocused: true, prtsOccluded: true });
    const session = startSession(f);
    assert.equal(session.calibrationPending, true);
    assert.equal(session.visible, false);
    f.emitViewport(frame);
    assert.equal(f.overlay.getState().visible, false);
    const win = f.instances[0];
    win.webContents.emit('did-finish-load');
    assert.equal(ignoresMouse(win), true);
    sendDraft(f, session.pickId, neutralCalibration, 'left');
    assert.equal(ignoresMouse(win), false);
    f.emitViewport({ ...frame, dragging: true });
    assert.equal(f.overlay.getState().pickTarget, 'left');
    f.emitViewport({ ...frame, foreground: false });
    assert.equal(f.overlay.getState().pickTarget, 'left');
    assert.equal(f.overlay.getState().calibrationPending, true);
    assert.equal(ignoresMouse(win), true);
    f.emitViewport(frame);
    assert.equal(ignoresMouse(win), false);
  } finally { f.cleanup(); }
});


test('texture bank accepts numeric bounds only and falls back for malformed patches', () => {
  const { withSceneRules } = require('../electron/game-overlay.cjs');
  const builtin = path.resolve(__dirname, '../public');
  const injected = withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, builtin);
  assert.match(injected, /Textures=new Texture\[\]\{new Texture/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-tex-'));
  const catalog = path.join(tmp, 'catalog');
  try {
    fs.mkdirSync(catalog);
    fs.copyFileSync(path.join(builtin, 'catalog/overlay-textures.json'), path.join(catalog, 'overlay-textures.json'));
    assert.match(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, tmp), /Textures=new Texture\[\]\{new Texture/);
    fs.writeFileSync(path.join(catalog, 'pc-overlay-rules.json'), '{"schema":99}');
    assert.match(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, tmp), /Textures=new Texture\[\]\{new Texture/);
    fs.copyFileSync(path.join(builtin, 'catalog/pc-overlay-rules.json'), path.join(catalog, 'pc-overlay-rules.json'));
    const bank = JSON.parse(fs.readFileSync(path.join(builtin, 'catalog/overlay-textures.json'), 'utf8'));
    for (const [index, value] of [[0,2],[3,4096],[6,-1],[8,0],[9,'not-a-patch']]) {
      const bad = structuredClone(bank);
      bad.templates[0][index] = value;
      fs.writeFileSync(path.join(catalog,'overlay-textures.json'), JSON.stringify(bad));
      assert.doesNotMatch(withSceneRules(PS_VIEWPORT_WATCHER_SCRIPT, tmp), /Textures=new Texture/);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('round finish keeps companions live, respects manual hide and never restores a closed match', () => {
  const f = createFixture({ withShopCheckWatcher: true });
  try {
    const rail = { visible: true, view: 'bonds', round: 1, rows: [{ seat: 1, shopLevel: 3, bonds: [] }] };
    const feed = { status: 'listening', reportEnded: false,
      report: { capture: { match: 1, round: 1, finishedRound: 1, phase: 'settle' } } };
    f.overlay.syncPayload({ matchKey: '1:std:', active: true, totalSlots: 5, companions: rail,
      shopMarkers: [{ visualSlot: 2, kind: 'operator', tier: 'key', name: '测试', badge: '核心', subtag: '' }] });
    const view = { ...fittedFrame, sceneGuard: true, shopUiVisible: true, companionUiVisible: true,
      shopCheckSeq: f.shopConfigWrites.at(-1).seq };
    f.emitViewport(view);
    const lastPush = () => f.instances[0].sent.filter(m => m.channel === 'game-overlay-payload-push').at(-1).payload;
    assert.equal(lastPush().viewport.shopUiVisible, true);
    f.overlay.updateBattleFeed(feed);
    assert.equal(f.overlay.isVisible(), true);
    assert.equal(f.overlay.getState().shopUiVisible, false);
    assert.equal(lastPush().viewport.shopUiVisible, false);
    assert.equal(lastPush().viewport.companionUiVisible, true);
    f.overlay.syncCompanions({ ...rail, round: 2 });
    assert.equal(lastPush().companions.round, 2);
    assert.equal(lastPush().viewport.shopUiVisible, false);
    f.emitViewport({ ...view, companionUiVisible: false });
    assert.equal(f.overlay.isVisible(), false, 'real modal during the pulse');
    f.emitViewport(view);
    assert.equal(f.overlay.isVisible(), true);
    f.overlay.syncCompanions({ visible: false, view: 'off', rows: [] });
    f.overlay.updateBattleFeed(feed);
    f.emitViewport(view);
    assert.equal(f.overlay.isVisible(), false);
    assert.equal(f.shopConfigWrites.at(-1).checkCompanionUi, false);
    f.overlay.syncCompanions(rail);
    f.overlay.updateBattleFeed({ ...feed, reportEnded: true });
    assert.equal(f.overlay.isVisible(), false);
    assert.equal(lastPush().companions, null);
  } finally { f.cleanup(); }
});

test('round finish pulse suppresses the shop once and never overrides a later modal', async () => {
  const f = createFixture();
  try {
    const view = { client:'pc', x:0,y:0,width:1920,height:1080,foreground:true,occluded:false,dragging:false };
    f.emitViewport(view);
    f.invoke('game-overlay-payload', { shop: { slots: [{ slotIndex: 0 }] } });
    f.overlay.observeRoundFinish({ match:1, round:9, finishedRound:8 });
    assert.equal(f.overlay.isVisible(), true);
    const end = { match:1, round:9, finishedRound:9 };
    f.overlay.observeRoundFinish(end);
    assert.equal(f.overlay.isVisible(), false);
    f.emitViewport({...view, occluded:true});
    await new Promise(resolve => setTimeout(resolve, 1300));
    assert.equal(f.overlay.isVisible(), false);
    f.emitViewport(view);
    f.overlay.observeRoundFinish(end);
    assert.equal(f.overlay.isVisible(), true);
  } finally { f.cleanup(); }
});
