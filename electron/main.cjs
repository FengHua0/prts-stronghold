// 青逝痕 Tenkinoko 制作
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, net, protocol, screen, session, shell, Tray, Menu } = require('electron');
const { ALLOWED_DOWNLOAD_HOSTS, createHotUpdateManager } = require('./hot-update.cjs');
const { createDirectHotUpdateFetch, installPlazaNetIpc } = require('./plaza-net.cjs');
const HOT_UPDATE_PUBKEY = require('./hot-update-pubkey.cjs');
const { installBattleReports } = require('./battle-reports.cjs');
const { installReportStore } = require('./report-store.cjs');
const { installStorageManager, resolveBootstrapStorage } = require('./storage-manager.cjs');
const { installCovenantOcr } = require('./covenant-ocr.cjs');
const { installHudOverlay } = require('./hud-overlay.cjs');
const { GAME_OVERLAY_PARTITION, installGameOverlay } = require('./game-overlay.cjs');
const { installLanSync } = require('./lan-sync.cjs');
const { computeMumuDrawerBounds, computeMumuHudBounds } = require('./mumu-layout.cjs');
const { loadRuntimeProduct, brandingAssetPath } = require('./product-runtime.cjs');
const {
  applyStartupGpuWorkarounds,
  buildNoSandboxRelaunchArgs,
  buildNormalGpuRelaunchArgs,
  buildSafeGpuRelaunchArgs,
  createStartupLogger,
  isNoSandboxMode,
  readStartupPrefs,
  resolveRenderProcessGoneAction,
  shouldRelaunchForChildProcessGone,
  writeStartupPrefs,
} = require('./startup-guard.cjs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const product = loadRuntimeProduct(app);
const desktop = product.desktop;
let mainWindow;
let tray;
let mainWindowShown = false;
let isQuitting = false;
let hasRelaunchedForGpu = false;

const storageBootstrap = resolveBootstrapStorage({
  product,
  app,
  env: process.env,
  portableDir: process.env.PORTABLE_EXECUTABLE_DIR || '',
  platform: process.platform,
});
const userDataInitError = storageBootstrap.initError;
if (process.platform === 'win32' && desktop.appId) {
  app.setAppUserModelId(desktop.appId);
}

let userDataDir = '';
try {
  userDataDir = app.getPath('userData');
} catch {
  userDataDir = '';
}
const startupPrefs = readStartupPrefs(userDataDir);
const safeGpuMode = applyStartupGpuWorkarounds({
  app,
  platform: process.platform,
  argv: process.argv,
  startupPrefs,
});
const noSandboxMode = safeGpuMode || isNoSandboxMode({
  argv: process.argv,
  commandLine: app?.commandLine,
  startupPrefs,
});

const logStartup = createStartupLogger({ app, product, safeGpuMode, noSandboxMode });

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  isQuitting = true;
  app.quit();
} else {
  logStartup('startup');
  if (userDataInitError) {
    logStartup('userdata-init-failed', userDataInitError);
  }
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
}

app.on('before-quit', () => {
  isQuitting = true;
});

// 全局异常兜底：防止多屏拔插或极端异步异常导致主进程闪退中断对局查阅
process.on('uncaughtException', (err) => {
  console.error('[PRTS Main Guard] Uncaught exception:', err);
  logStartup('uncaught-exception', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[PRTS Main Guard] Unhandled rejection:', reason);
  logStartup('unhandled-rejection', reason);
});

if (gotSingleInstanceLock) {
  app.on('child-process-gone', (_event, details) => {
    logStartup('child-process-gone', {
      type: details?.type,
      reason: details?.reason,
      exitCode: details?.exitCode,
    });
    if (shouldRelaunchForChildProcessGone(details, {
      mainWindowShown,
      safeGpuMode,
      hasRelaunched: hasRelaunchedForGpu,
      isQuitting,
    })) {
      hasRelaunchedForGpu = true;
      isQuitting = true;
      logStartup('gpu-safe-relaunch', {
        type: details?.type,
        reason: details?.reason,
        exitCode: details?.exitCode,
      });
      try { app.releaseSingleInstanceLock(); } catch {}
      app.relaunch({ args: buildSafeGpuRelaunchArgs(process.argv) });
      app.exit(0);
    }
  });
}

if (gotSingleInstanceLock) app.whenReady().then(() => {
  const relaunchApp = () => {
    isQuitting = true;
    try { app.releaseSingleInstanceLock(); } catch {}
    app.relaunch({
      args: safeGpuMode
        ? buildSafeGpuRelaunchArgs(process.argv)
        : noSandboxMode
          ? buildNoSandboxRelaunchArgs(process.argv)
          : process.argv.slice(1),
    });
    app.exit(0);
  };
  const relaunchNormalGpu = () => {
    const keepNoSandbox = Boolean(startupPrefs.preferNoSandbox);
    if (writeStartupPrefs(userDataDir, {
      preferSafeGpu: false,
      ...(keepNoSandbox ? { preferNoSandbox: true } : {}),
      reason: 'manual-normal-gpu',
      updatedAt: new Date().toISOString(),
    })) {
      startupPrefs.preferSafeGpu = false;
    }
    logStartup('manual-normal-gpu-relaunch');
    isQuitting = true;
    try { app.releaseSingleInstanceLock(); } catch {}
    app.relaunch({
      args: buildNormalGpuRelaunchArgs(process.argv, { keepNoSandbox }),
    });
    app.exit(0);
  };
  const builtinDistDir = path.join(app.getAppPath(), 'dist');
  const directHotUpdateFetch = createDirectHotUpdateFetch({ allowedHosts: ALLOWED_DOWNLOAD_HOSTS });
  let gameOverlay = null;
  const hotUpdate = createHotUpdateManager({
    onUiRootChanged: () => gameOverlay?.reloadSceneRules(),
    app, shell,
    product,
    userDataDir: app.getPath('userData'),
    builtinDistDir,
    nativeVersion: app.getVersion(),
    publicKeyPem: process.env.PRTS_HOT_UPDATE_PUBKEY_PEM || HOT_UPDATE_PUBKEY.publicKeyPem,
    manifestUrl: process.env.PRTS_HOT_UPDATE_MANIFEST_URL || undefined,
    allowLocalhost: process.env.PRTS_HOT_UPDATE_ALLOW_LOCALHOST === '1',
    fetchImpl: (url, init) => net.fetch(url, init),
    directFetchImpl: directHotUpdateFetch,
    openExternal: (url) => shell.openExternal(url),
    getMainWindow: () => mainWindow,
    relaunchApp,
    logStartup,
  });
  const resolveWithinRoot = (baseDir, relPath) => {
    const resolved = path.resolve(baseDir, `.${relPath}`);
    const relative = path.relative(baseDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return resolved;
  };
  const handlePrtsProtocol = async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app' || request.method !== 'GET') return new Response('Forbidden', { status: 403 });
    let requestedPath;
    try { requestedPath = decodeURIComponent(url.pathname); }
    catch { return new Response('Bad request', { status: 400 }); }
    const normalizedPath = requestedPath === '/' ? '/index.html' : requestedPath;
    const activeRoot = hotUpdate.getUiRoot();
    const activeFile = resolveWithinRoot(activeRoot, normalizedPath);
    if (!activeFile) return new Response('Forbidden', { status: 403 });
    if (activeRoot !== builtinDistDir) {
      let existsInActive = false;
      try {
        await fs.promises.access(activeFile);
        existsInActive = true;
      } catch {}
      if (!existsInActive) {
        const fallbackFile = resolveWithinRoot(builtinDistDir, normalizedPath);
        if (!fallbackFile) return new Response('Forbidden', { status: 403 });
        return net.fetch(pathToFileURL(fallbackFile).href);
      }
    }
    return net.fetch(pathToFileURL(activeFile).href);
  };
  protocol.handle('prts', handlePrtsProtocol);
  try {
    session.fromPartition(GAME_OVERLAY_PARTITION)?.protocol?.handle?.('prts', handlePrtsProtocol);
  } catch (err) {
    logStartup('overlay-partition-protocol-failed', err);
  }
  const layoutFile = path.join(app.getPath('userData'), 'window-layout.json');
  const defaultPin = Boolean(desktop.defaultAlwaysOnTop);
  const normalizeCloseBehavior = (value) => (value === 'minimize' || value === 'quit' ? value : 'ask');
  const readWindowLayout = () => {
    try {
      if (!fs.existsSync(layoutFile)) {
        return {
          mode: 'wide',
          wideAlwaysOnTop: defaultPin,
          railAlwaysOnTop: defaultPin,
          mumuAlwaysOnTop: defaultPin,
          closeBehavior: 'ask',
        };
      }
      const parsed = JSON.parse(fs.readFileSync(layoutFile, 'utf8'));
      const mode = product.mode === 'telemetry' && parsed?.mode === 'rail' ? 'rail' : 'wide';
      return {
        mode,
        wideBounds: product.mode === 'telemetry' ? parsed?.wideBounds : undefined,
        railBounds: product.mode === 'telemetry' ? parsed?.railBounds : undefined,
        wideAlwaysOnTop: typeof parsed?.wideAlwaysOnTop === 'boolean' ? parsed.wideAlwaysOnTop : defaultPin,
        railAlwaysOnTop: typeof parsed?.railAlwaysOnTop === 'boolean' ? parsed.railAlwaysOnTop : defaultPin,
        mumuAlwaysOnTop: typeof parsed?.mumuAlwaysOnTop === 'boolean' ? parsed.mumuAlwaysOnTop : defaultPin,
        closeBehavior: normalizeCloseBehavior(parsed?.closeBehavior),
      };
    } catch {
      return {
        mode: 'wide',
        wideAlwaysOnTop: defaultPin,
        railAlwaysOnTop: defaultPin,
        mumuAlwaysOnTop: defaultPin,
        closeBehavior: 'ask',
      };
    }
  };
  const clampBounds = (bounds, fallbackW, fallbackH) => {
    const ref = bounds && Number.isFinite(bounds.x) && Number.isFinite(bounds.y)
      ? { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width || fallbackW), height: Math.round(bounds.height || fallbackH) }
      : null;
    const display = ref ? screen.getDisplayMatching(ref) : screen.getPrimaryDisplay();
    const wa = display.workArea;
    const safeMinW = Math.min(desktop.minWidth, wa.width);
    const safeMinH = Math.min(desktop.minHeight, wa.height);
    const width = Math.max(safeMinW, Math.min(wa.width, ref ? ref.width : fallbackW));
    const height = Math.max(safeMinH, Math.min(wa.height, ref ? ref.height : fallbackH));
    const x = ref ? Math.max(wa.x, Math.min(wa.x + wa.width - width, ref.x)) : Math.round(wa.x + (wa.width - width) / 2);
    const y = ref ? Math.max(wa.y, Math.min(wa.y + wa.height - height, ref.y)) : Math.round(wa.y + (wa.height - height) / 2);
    return { x, y, width, height };
  };
  let layoutState = readWindowLayout();
  let autoMumuEnabled = true;
  let manualOverride = false;
  let autoEnteredMumu = false;
  let autoEnteredFromMode = null;
  let drawerCollapsed = false;
  let hudOpenedByCollapse = false;
  let latestClientSource = 'none';
  let latestMumuWindow = null;
  let mumuPlacement = null;
  const isEmulatorSource = (src) => src === 'mumu' || src === 'ldplayer';

  const getModeAlwaysOnTop = (mode = layoutState.mode) => {
    if (mode === 'mumu-drawer') return Boolean(layoutState.mumuAlwaysOnTop);
    if (mode === 'rail') return Boolean(layoutState.railAlwaysOnTop);
    return Boolean(layoutState.wideAlwaysOnTop);
  };

  const buildWindowLayoutPayload = () => {
    const closeBehavior = normalizeCloseBehavior(layoutState.closeBehavior);
    return product.mode === 'telemetry'
      ? {
          mode: layoutState.mode === 'rail' ? 'rail' : 'wide',
          wideBounds: layoutState.wideBounds,
          railBounds: layoutState.railBounds,
          wideAlwaysOnTop: Boolean(layoutState.wideAlwaysOnTop),
          railAlwaysOnTop: Boolean(layoutState.railAlwaysOnTop),
          closeBehavior,
        }
      : {
          wideAlwaysOnTop: Boolean(layoutState.wideAlwaysOnTop),
          mumuAlwaysOnTop: Boolean(layoutState.mumuAlwaysOnTop),
          closeBehavior,
        };
  };

  let layoutPersistTimer = null;
  let layoutDirty = false;
  let layoutWriteVersion = 0;
  let lastLayoutFlushedVersion = 0;
  let layoutPersistChain = Promise.resolve();
  let layoutTmpSeq = 0;

  const flushWindowLayoutSync = () => {
    if (layoutPersistTimer) {
      clearTimeout(layoutPersistTimer);
      layoutPersistTimer = null;
    }
    if (!layoutDirty && lastLayoutFlushedVersion >= layoutWriteVersion) return;
    layoutDirty = false;
    lastLayoutFlushedVersion = layoutWriteVersion;
    try {
      fs.mkdirSync(path.dirname(layoutFile), { recursive: true });
      fs.writeFileSync(layoutFile, JSON.stringify(buildWindowLayoutPayload(), null, 2), 'utf8');
    } catch {
      // ignore layout write errors
    }
  };

  const persistWindowLayout = () => {
    layoutDirty = true;
    layoutWriteVersion += 1;
    if (layoutPersistTimer) {
      clearTimeout(layoutPersistTimer);
      layoutPersistTimer = null;
    }
    const targetVersion = layoutWriteVersion;
    layoutPersistTimer = setTimeout(() => {
      layoutPersistTimer = null;
      if (!layoutDirty || targetVersion < layoutWriteVersion) return;
      layoutDirty = false;
      const content = JSON.stringify(buildWindowLayoutPayload(), null, 2);
      layoutPersistChain = layoutPersistChain.then(async () => {
        if (targetVersion < layoutWriteVersion || lastLayoutFlushedVersion >= targetVersion) return;
        const tmpPath = `${layoutFile}.${process.pid}.${++layoutTmpSeq}.tmp`;
        try {
          await fs.promises.mkdir(path.dirname(layoutFile), { recursive: true });
          await fs.promises.writeFile(tmpPath, content, 'utf8');
          try {
            await fs.promises.rename(tmpPath, layoutFile);
          } catch {
            try { await fs.promises.unlink(tmpPath); } catch {}
            await fs.promises.writeFile(layoutFile, content, 'utf8');
          }
          if (targetVersion > lastLayoutFlushedVersion) {
            lastLayoutFlushedVersion = targetVersion;
          }
        } catch {
          try { await fs.promises.unlink(tmpPath); } catch {}
        }
      }).catch(() => {});
    }, 250);
    layoutPersistTimer.unref?.();
  };

  app.on('before-quit', () => {
    flushWindowLayoutSync();
  });
  const initialBounds = layoutState.mode === 'rail'
    ? clampBounds(layoutState.railBounds, 460, Math.min(840, screen.getPrimaryDisplay().workArea.height - 32))
    : (layoutState.wideBounds ? clampBounds(layoutState.wideBounds, desktop.width, desktop.height) : null);

  mainWindow = new BrowserWindow({
    title: product.windowTitle,
    ...(initialBounds || { width: desktop.width, height: desktop.height, center: true }),
    minWidth: desktop.minWidth,
    minHeight: desktop.minHeight,
    fullscreen: false,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' } : {}),
    backgroundColor: '#0D1217',
    icon: brandingAssetPath(app, product, 'app.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [
        `--prts-mode=${product.mode}`,
        ...(process.platform === 'win32' ? ['--prts-merged-titlebar=1'] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !safeGpuMode && !noSandboxMode,
      backgroundThrottling: false,
    },
  });
  const initialOnTop = getModeAlwaysOnTop(layoutState.mode);
  if (initialOnTop) mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setMenu(null);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== 'prts://app/' && !url.startsWith('prts://app/#')) event.preventDefault();
  });
  mainWindow.on('app-command', (_event, cmd) => {
    if (cmd === 'browser-backward' && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app-navigate-back');
    }
  });

  const isTrustedMainSender = (event) => !mainWindow.isDestroyed()
    && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame;
  hotUpdate.installHotUpdateIpc(ipcMain, isTrustedMainSender);
  const plazaNet = installPlazaNetIpc({ ipcMain, isTrustedMainSender, logStartup });

  const getLayoutPublicState = () => ({
    mode: layoutState.mode,
    alwaysOnTop: !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : false,
    clientSource: latestClientSource,
    mumuWindow: latestMumuWindow,
    placement: mumuPlacement,
    autoMumuEnabled,
    drawerCollapsed,
  });

  const sendLayoutState = () => {
    const snapshot = getLayoutPublicState();
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window-layout-state', snapshot);
    }
    return snapshot;
  };

  const mumuWindowMovedSignificantly = (prevWin, nextWin) => {
    if (!nextWin) return false;
    if (!prevWin) return true;
    return Math.abs(prevWin.x - nextWin.x) > 4
      || Math.abs(prevWin.y - nextWin.y) > 4
      || Math.abs(prevWin.width - nextWin.width) > 4
      || Math.abs(prevWin.height - nextWin.height) > 4;
  };

  const safeDisplayWorkArea = (rect) => {
    try {
      if (
        rect
        && Number.isFinite(rect.x)
        && Number.isFinite(rect.y)
        && Number.isFinite(rect.width)
        && Number.isFinite(rect.height)
        && rect.width > 0
        && rect.height > 0
      ) {
        return screen.getDisplayMatching({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }).workArea;
      }
    } catch {
      // fall through to primary display
    }
    return screen.getPrimaryDisplay().workArea;
  };

  let hudOverlay = null;

  const snapWindowToMumu = (animate = true) => {
    if (mainWindow.isDestroyed()) return;
    const isLite = product.mode === 'telemetry';
    const minW = isLite ? desktop.minWidth : 380;
    const minH = isLite ? desktop.minHeight : 560;
    const drawerWidth = isLite ? 460 : 416;
    const workArea = safeDisplayWorkArea(latestMumuWindow || mainWindow.getBounds());
    const result = computeMumuDrawerBounds({
      mumuWindow: latestMumuWindow,
      workArea,
      drawerWidth,
      minWidth: minW,
      minHeight: minH,
    });
    mumuPlacement = result.placement;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setMinimumSize(minW, minH);
    mainWindow.setBounds(result.bounds, animate);
    mainWindow.setAlwaysOnTop(getModeAlwaysOnTop(isLite ? 'rail' : 'mumu-drawer'), 'screen-saver');
  };

  const switchLayoutMode = (requestedMode, { isAuto = false, isManual = false, snapMumu = false } = {}) => {
    if (mainWindow.isDestroyed()) return getLayoutPublicState();
    if (product.mode === 'telemetry') {
      const mode = requestedMode === 'rail' ? 'rail' : 'wide';
      if (mode !== layoutState.mode) {
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        const current = mainWindow.getBounds();
        if (layoutState.mode === 'wide') {
          layoutState.wideBounds = current;
          layoutState.wideAlwaysOnTop = mainWindow.isAlwaysOnTop();
        } else {
          layoutState.railBounds = current;
          layoutState.railAlwaysOnTop = mainWindow.isAlwaysOnTop();
        }
        const prevMode = layoutState.mode;
        layoutState.mode = mode;
        const display = screen.getDisplayMatching(current);
        const wa = display.workArea;
        if (mode === 'rail') {
          if (snapMumu || (isEmulatorSource(latestClientSource) && isManual)) {
            if (isAuto) {
              autoEnteredMumu = true;
              autoEnteredFromMode = prevMode;
            }
            snapWindowToMumu(true);
          } else {
            const defaultRailW = 460;
            const defaultRailH = Math.min(840, Math.max(desktop.minHeight, wa.height - 32));
            const target = layoutState.railBounds
              ? clampBounds(layoutState.railBounds, defaultRailW, defaultRailH)
              : { x: wa.x + wa.width - defaultRailW - 12, y: wa.y + Math.round((wa.height - defaultRailH) / 2), width: defaultRailW, height: defaultRailH };
            mainWindow.setBounds(target, true);
            mainWindow.setAlwaysOnTop(getModeAlwaysOnTop('rail'), 'screen-saver');
          }
        } else {
          const target = clampBounds(layoutState.wideBounds, desktop.width, desktop.height);
          mainWindow.setBounds(target, true);
          mainWindow.setAlwaysOnTop(getModeAlwaysOnTop('wide'), 'screen-saver');
          mumuPlacement = null;
          autoEnteredMumu = false;
          autoEnteredFromMode = null;
          drawerCollapsed = false;
          if (hudOpenedByCollapse) {
            hudOpenedByCollapse = false;
            hudOverlay?.setDrawerCollapsed(false);
            hudOverlay?.setOpen(false);
          } else {
            hudOverlay?.setDrawerCollapsed(false);
          }
          if (isManual && isEmulatorSource(latestClientSource)) {
            manualOverride = true;
          }
        }
        persistWindowLayout();
      } else if (mode === 'rail' && snapMumu) {
        if (isAuto && !autoEnteredMumu) {
          autoEnteredMumu = true;
          autoEnteredFromMode = 'rail';
        }
        snapWindowToMumu(true);
      }
      return sendLayoutState();
    }

    const mode = requestedMode === 'mumu-drawer' ? 'mumu-drawer' : 'wide';
    if (mode === layoutState.mode) {
      if (mode === 'mumu-drawer') {
        snapWindowToMumu(false);
        return sendLayoutState();
      }
      return getLayoutPublicState();
    }

    if (mode === 'mumu-drawer') {
      if (layoutState.mode === 'wide') {
        layoutState.wideBounds = mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds();
        layoutState.wideAlwaysOnTop = mainWindow.isAlwaysOnTop();
      }
      layoutState.mode = 'mumu-drawer';
      autoEnteredMumu = Boolean(isAuto);
      drawerCollapsed = false;
      snapWindowToMumu(true);
      return sendLayoutState();
    }

    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    mainWindow.setMinimumSize(desktop.minWidth, desktop.minHeight);
    const target = clampBounds(layoutState.wideBounds, desktop.width, desktop.height);
    mainWindow.setBounds(target, true);
    mainWindow.setAlwaysOnTop(getModeAlwaysOnTop('wide'), 'screen-saver');
    layoutState.mode = 'wide';
    mumuPlacement = null;
    autoEnteredMumu = false;
    drawerCollapsed = false;
    if (isManual && isEmulatorSource(latestClientSource)) {
      manualOverride = true;
    }
    if (hudOpenedByCollapse) {
      hudOpenedByCollapse = false;
      hudOverlay?.setDrawerCollapsed(false);
      hudOverlay?.setOpen(false);
    } else {
      hudOverlay?.setDrawerCollapsed(false);
    }
    return sendLayoutState();
  };

  ipcMain.handle('app-relaunch', (event) => {
    if (!isTrustedMainSender(event)) return;
    return relaunchApp();
  });
  ipcMain.handle('relaunch-normal-gpu', (event) => {
    if (!isTrustedMainSender(event)) return false;
    relaunchNormalGpu();
    return true;
  });
  ipcMain.handle('set-always-on-top', (event, flag) => {
    if (!isTrustedMainSender(event) || typeof flag !== 'boolean') return false;
    mainWindow.setAlwaysOnTop(flag, 'screen-saver');
    const actual = mainWindow.isAlwaysOnTop();
    if (layoutState.mode === 'mumu-drawer') {
      layoutState.mumuAlwaysOnTop = actual;
    } else if (layoutState.mode === 'rail') {
      layoutState.railAlwaysOnTop = actual;
    } else {
      layoutState.wideAlwaysOnTop = actual;
    }
    persistWindowLayout();
    sendLayoutState();
    return actual;
  });
  const sendWindowMaximized = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window-maximized-changed', mainWindow.isMaximized());
  };
  mainWindow.on('maximize', sendWindowMaximized);
  mainWindow.on('unmaximize', sendWindowMaximized);
  ipcMain.handle('window-controls-get-state', (event) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) {
      return { mergedTitleBar: false, maximized: false };
    }
    return {
      mergedTitleBar: process.platform === 'win32',
      maximized: mainWindow.isMaximized(),
    };
  });
  ipcMain.handle('window-controls-minimize', (event) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) return false;
    mainWindow.minimize();
    return true;
  });
  ipcMain.handle('window-controls-toggle-maximize', (event) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window-controls-close', (event) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) return false;
    mainWindow.close();
    return true;
  });
  ipcMain.handle('window-controls-set-theme', (event, payload) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) return false;
    const bg = payload && typeof payload === 'object' ? payload.backgroundColor : null;
    if (typeof bg === 'string' && /^#[0-9a-fA-F]{6}$/.test(bg)) {
      try {
        mainWindow.setBackgroundColor(bg);
      } catch {
        // ignore unsupported platform color
      }
    }
    return true;
  });
  ipcMain.handle('window-layout-get', (event) => {
    if (!isTrustedMainSender(event)) {
      return { mode: 'wide', alwaysOnTop: false, clientSource: 'none', mumuWindow: null, placement: null, autoMumuEnabled, drawerCollapsed: false };
    }
    return getLayoutPublicState();
  });
  ipcMain.handle('window-layout-set', (event, nextMode) => {
    if (!isTrustedMainSender(event)) return getLayoutPublicState();
    if (product.mode === 'full') {
      if (nextMode === 'mumu-drawer') {
        manualOverride = false;
        return switchLayoutMode('mumu-drawer', { isManual: true, isAuto: false });
      }
      return switchLayoutMode('wide', { isManual: true });
    }
    if (nextMode === 'rail') {
      manualOverride = false;
      return switchLayoutMode('rail', { isManual: true, snapMumu: isEmulatorSource(latestClientSource) });
    }
    return switchLayoutMode('wide', { isManual: true });
  });
  ipcMain.handle('window-layout-snap-mumu', (event) => {
    if (!isTrustedMainSender(event)) return getLayoutPublicState();
    manualOverride = false;
    if (product.mode === 'telemetry') {
      return switchLayoutMode('rail', { isManual: true, isAuto: false, snapMumu: true });
    }
    if (layoutState.mode !== 'mumu-drawer') {
      return switchLayoutMode('mumu-drawer', { isManual: true, isAuto: false });
    }
    snapWindowToMumu(true);
    return sendLayoutState();
  });
  ipcMain.handle('window-layout-collapse-mumu', (event) => {
    if (!isTrustedMainSender(event)) return getLayoutPublicState();
    drawerCollapsed = true;
    const workArea = safeDisplayWorkArea(latestMumuWindow || mainWindow.getBounds());
    const hudSize = hudOverlay?.getScaleBounds?.();
    const hudBounds = computeMumuHudBounds({
      mumuWindow: latestMumuWindow,
      workArea,
      hudWidth: hudSize?.width,
      hudHeight: hudSize?.height,
    });
    const wasHudOpen = Boolean(hudOverlay?.getState()?.open);
    hudOpenedByCollapse = !wasHudOpen;
    hudOverlay?.openAtBounds(hudBounds, { drawerCollapsed: true });
    mainWindow.minimize();
    return sendLayoutState();
  });
  ipcMain.handle('window-layout-set-auto-mumu', (event, enabled) => {
    if (!isTrustedMainSender(event)) return getLayoutPublicState();
    autoMumuEnabled = Boolean(enabled);
    if (autoMumuEnabled) {
      manualOverride = false;
      if (isEmulatorSource(latestClientSource)) {
        if (product.mode === 'full' && layoutState.mode !== 'mumu-drawer') {
          return switchLayoutMode('mumu-drawer', { isAuto: true });
        }
        if (product.mode === 'telemetry') {
          return switchLayoutMode('rail', { isAuto: true, snapMumu: true });
        }
      }
    }
    return sendLayoutState();
  });
  mainWindow.on('restore', () => {
    if (!drawerCollapsed) return;
    drawerCollapsed = false;
    if (hudOpenedByCollapse) {
      hudOpenedByCollapse = false;
      hudOverlay?.setDrawerCollapsed(false);
      hudOverlay?.setOpen(false);
    } else {
      hudOverlay?.setDrawerCollapsed(false);
    }
    if (product.mode === 'full' && layoutState.mode === 'mumu-drawer') {
      snapWindowToMumu(false);
    } else if (product.mode === 'telemetry' && layoutState.mode === 'rail' && isEmulatorSource(latestClientSource)) {
      snapWindowToMumu(false);
    }
    sendLayoutState();
  });
  ipcMain.handle('window-close-get-pref', (event) => {
    if (!isTrustedMainSender(event)) return { closeBehavior: 'ask' };
    return { closeBehavior: normalizeCloseBehavior(layoutState.closeBehavior) };
  });
  ipcMain.handle('window-close-set-pref', (event, behavior) => {
    if (!isTrustedMainSender(event)) return { closeBehavior: normalizeCloseBehavior(layoutState.closeBehavior) };
    layoutState.closeBehavior = normalizeCloseBehavior(behavior);
    persistWindowLayout();
    return { closeBehavior: layoutState.closeBehavior };
  });
  ipcMain.handle('window-close-respond', (event, payload) => {
    if (!isTrustedMainSender(event) || !mainWindow || mainWindow.isDestroyed()) return false;
    const action = payload && typeof payload === 'object' ? payload.action : 'cancel';
    const remember = Boolean(payload && typeof payload === 'object' && payload.remember);
    if (remember && (action === 'minimize' || action === 'quit')) {
      layoutState.closeBehavior = action;
      persistWindowLayout();
    }
    if (action === 'minimize') {
      if (!mainWindow.isMinimized()) mainWindow.minimize();
      return true;
    }
    if (action === 'quit') {
      isQuitting = true;
      app.quit();
      return true;
    }
    return true;
  });
  mainWindow.on('close', (event) => {
    if (!mainWindow.isMinimized()) {
      if (product.mode === 'telemetry') {
        const current = mainWindow.getBounds();
        if (layoutState.mode === 'rail') {
          const isSnappedToEmulator = Boolean(mumuPlacement) || isEmulatorSource(latestClientSource);
          if (!isSnappedToEmulator) {
            layoutState.railBounds = current;
          }
          layoutState.railAlwaysOnTop = mainWindow.isAlwaysOnTop();
        } else {
          layoutState.wideBounds = current;
          layoutState.wideAlwaysOnTop = mainWindow.isAlwaysOnTop();
        }
      } else {
        if (layoutState.mode === 'mumu-drawer') {
          layoutState.mumuAlwaysOnTop = mainWindow.isAlwaysOnTop();
        } else {
          layoutState.wideAlwaysOnTop = mainWindow.isAlwaysOnTop();
        }
      }
      persistWindowLayout();
    }
    if (isQuitting) return;
    const behavior = normalizeCloseBehavior(layoutState.closeBehavior);
    if (behavior === 'quit') return;
    if (behavior === 'minimize') {
      event.preventDefault();
      if (!mainWindow.isMinimized()) mainWindow.minimize();
      return;
    }
    if (mainWindowShown && !mainWindow.webContents.isDestroyed()) {
      event.preventDefault();
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('window-close-requested');
    }
  });


  hudOverlay = process.platform === 'win32'
    ? installHudOverlay({
        app,
        mainWindow,
        ipcMain,
        globalShortcut,
        product,
        onRenderProcessGone: (details) => {
          logStartup('hud-render-process-gone', details);
        },
        getGameBounds: () => gameOverlay?.getTargetWindowInfo?.()?.clientBounds || latestMumuWindow || null,
        onAction: (action) => {
          if (action?.type === 'toggle-shop-frame' && gameOverlay) {
            const current = gameOverlay.getState();
            const nextEnabled = typeof action.enabled === 'boolean' ? action.enabled : !current.enabled;
            gameOverlay.updatePrefs({ enabled: nextEnabled });
          }
        },
        onCloseWhileCollapsed: () => {
          drawerCollapsed = false;
          hudOpenedByCollapse = false;
          if (mainWindow.isDestroyed()) return;
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.focus();
          sendLayoutState();
        },
        onExpandDrawer: () => {
          if (mainWindow.isDestroyed()) return;
          drawerCollapsed = false;
          if (hudOpenedByCollapse) {
            hudOpenedByCollapse = false;
            hudOverlay?.setDrawerCollapsed(false);
            hudOverlay?.setOpen(false);
          } else {
            hudOverlay?.setDrawerCollapsed(false);
          }
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.focus();
          if ((product.mode === 'full' && layoutState.mode === 'mumu-drawer')
            || (product.mode === 'telemetry' && layoutState.mode === 'rail' && isEmulatorSource(latestClientSource))) {
            snapWindowToMumu(true);
          }
          sendLayoutState();
        },
      })
    : null;
  gameOverlay = process.platform === 'win32'
    ? installGameOverlay({
        getActiveUiDir: () => hotUpdate?.getActiveUiDir?.() ?? builtinDistDir,
        app,
        mainWindow,
        ipcMain,
        globalShortcut,
        screen,
        product,
        safeGpu: safeGpuMode,
        userDataDir: app.getPath('userData'),
        getHudWindow: () => hudOverlay?.getWindow?.() || null,
        onGameFocusRegained: () => hudOverlay?.reassertTopmost?.({ ensureVisible: true }),
      })
    : null;
  if (hudOverlay) {
    const keepHudVisible = () => hudOverlay?.reassertTopmost?.({ ensureVisible: true });
    mainWindow.on('blur', keepHudVisible);
    mainWindow.on('focus', keepHudVisible);
    mainWindow.on('restore', keepHudVisible);
  }
  const lanSync = process.platform === 'win32'
    ? installLanSync({
        mainWindow,
        ipcMain,
        product,
        getUiRoot: () => hotUpdate.getUiRoot(),
        builtinDistDir,
        options: { manageFirewall: true },
      })
    : null;
  const battleReports = process.platform === 'win32'
    ? installBattleReports({
        app,
        mainWindow,
        ipcMain,
        product,
        getActiveUiDir: () => hotUpdate?.getActiveUiDir?.() ?? null,
        onPublish: (feed) => {
          const prevSource = latestClientSource;
          const prevWin = latestMumuWindow;
          latestClientSource = feed?.clientSource || 'none';
          latestMumuWindow = feed?.mumuWindow || null;

          hudOverlay?.updateBattleFeed(feed);
          gameOverlay?.setPreferredClient?.(latestClientSource);
          gameOverlay?.observeRoundFinish?.(feed?.report?.capture);
          if (!feed?.report) {
            gameOverlay?.syncCompanions?.(null);
          }
          lanSync?.updateBattleFeed(feed);

          if (product.mode === 'telemetry') {
            if (isEmulatorSource(latestClientSource)) {
              const moved = mumuWindowMovedSignificantly(prevWin, latestMumuWindow);
              if (autoMumuEnabled && !manualOverride && (!autoEnteredMumu || layoutState.mode !== 'rail')) {
                switchLayoutMode('rail', { isAuto: true, snapMumu: true });
              } else if (layoutState.mode === 'rail' && !drawerCollapsed && !manualOverride && moved) {
                snapWindowToMumu(false);
                sendLayoutState();
              } else if (prevSource !== latestClientSource || moved) {
                sendLayoutState();
              }
              if (drawerCollapsed && hudOverlay?.getState()?.open && moved) {
                const hudSize = hudOverlay?.getScaleBounds?.();
                const hudBounds = computeMumuHudBounds({
                  mumuWindow: latestMumuWindow,
                  workArea: safeDisplayWorkArea(latestMumuWindow),
                  hudWidth: hudSize?.width,
                  hudHeight: hudSize?.height,
                });
                hudOverlay.openAtBounds(hudBounds, { drawerCollapsed: true });
              }
            } else {
              manualOverride = false;
              mumuPlacement = null;
              if (autoEnteredMumu) {
                if (drawerCollapsed) {
                  drawerCollapsed = false;
                  if (hudOpenedByCollapse) {
                    hudOpenedByCollapse = false;
                    hudOverlay?.setDrawerCollapsed(false);
                    hudOverlay?.setOpen(false);
                  } else {
                    hudOverlay?.setDrawerCollapsed(false);
                  }
                  if (mainWindow.isMinimized()) mainWindow.restore();
                  if (!mainWindow.isVisible()) mainWindow.show();
                }
                const restoreWide = autoEnteredFromMode === 'wide' && layoutState.mode === 'rail';
                autoEnteredMumu = false;
                autoEnteredFromMode = null;
                if (restoreWide) {
                  switchLayoutMode('wide', { isAuto: true });
                } else {
                  sendLayoutState();
                }
              } else if (prevSource !== latestClientSource || prevWin !== null) {
                sendLayoutState();
              }
            }
            return;
          }
          if (isEmulatorSource(latestClientSource)) {
            const moved = mumuWindowMovedSignificantly(prevWin, latestMumuWindow);
            if (layoutState.mode !== 'mumu-drawer' && autoMumuEnabled && !manualOverride) {
              switchLayoutMode('mumu-drawer', { isAuto: true });
            } else if (layoutState.mode === 'mumu-drawer' && !drawerCollapsed && moved) {
              snapWindowToMumu(false);
              sendLayoutState();
            } else if (prevSource !== latestClientSource || moved) {
              sendLayoutState();
            }
            if (drawerCollapsed && hudOverlay?.getState()?.open && moved) {
              const hudSize = hudOverlay?.getScaleBounds?.();
              const hudBounds = computeMumuHudBounds({
                mumuWindow: latestMumuWindow,
                workArea: safeDisplayWorkArea(latestMumuWindow),
                hudWidth: hudSize?.width,
                hudHeight: hudSize?.height,
              });
              hudOverlay.openAtBounds(hudBounds, { drawerCollapsed: true });
            }
          } else {
            manualOverride = false;
            if (layoutState.mode === 'mumu-drawer' && autoEnteredMumu) {
              if (drawerCollapsed) {
                if (mainWindow.isMinimized()) mainWindow.restore();
                if (!mainWindow.isVisible()) mainWindow.show();
              }
              switchLayoutMode('wide', { isAuto: true });
            } else if (prevSource !== latestClientSource || prevWin !== null) {
              sendLayoutState();
            }
          }
        },
      })
    : null;
  let ocrPrevMainOpacity = 1;
  const covenantOcr = process.platform === 'win32' && product.mode === 'full'
    ? installCovenantOcr({
        mainWindow,
        ipcMain,
        desktopCapturer,
        clipboard,
        globalShortcut,
        getGameWindowState: () => gameOverlay?.getTargetWindowInfo?.() ?? null,
        getActiveUiDir: () => hotUpdate?.getActiveUiDir?.() ?? null,
        // R0 抓包（down 802 / down 300）为主通道，OCR 仅作兜底；按需惰性拉起 WinRT PowerShell，避免开机常驻 200MB 闲置进程
        warmupMs: 0,
        getExcludedWindowHandles: () => [
          hudOverlay?.getMediaSourceId?.().split(':')[1],
          gameOverlay?.getMediaSourceId?.().split(':')[1],
        ].filter(Boolean),
        getGameDisplayId: () => {
          try {
            const info = gameOverlay?.getTargetWindowInfo?.();
            if (info?.clientBounds) {
              const gd = screen.getDisplayMatching(info.clientBounds);
              if (gd?.id !== undefined) return String(gd.id);
            }
          } catch {
            // ignore display lookup errors
          }
          return '';
        },
        getExcludedDisplayIds: () => {
          // Intentionally omit both gameOverlay and hudOverlay here: both live on the game monitor,
          // and excluding the game monitor disables dual-display whole-screen fast Ban OCR.
          const ids = [];
          try {
            if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
              const d = screen.getDisplayMatching(mainWindow.getBounds());
              if (d?.id !== undefined) ids.push(String(d.id));
            }
          } catch {
            // ignore display lookup errors
          }
          return ids;
        },
        isSingleDisplay: () => {
          try {
            return screen.getAllDisplays().length <= 1;
          } catch {
            return false;
          }
        },
        setHudTemporarilyHidden: (hidden) => Boolean(hudOverlay?.setTemporarilyHidden?.(hidden)),
        setGameOverlayTemporarilyHidden: (hidden) => Boolean(gameOverlay?.setTemporarilyHidden?.(hidden)),
        setMainWindowTemporarilyHidden: (hidden) => {
          if (mainWindow.isDestroyed()) return false;
          if (hidden) {
            if (!mainWindow.isVisible() || mainWindow.isMinimized()) return false;
            ocrPrevMainOpacity = typeof mainWindow.getOpacity === 'function' ? mainWindow.getOpacity() : 1;
            mainWindow.setOpacity(0);
            return true;
          }
          mainWindow.setOpacity(Number.isFinite(ocrPrevMainOpacity) && ocrPrevMainOpacity > 0 ? ocrPrevMainOpacity : 1);
          return true;
        },
      })
    : null;
  const reportStore = installReportStore({
    app,
    ipcMain,
    dialog,
    shell,
    mainWindow,
    product,
    defaultDirOverride: storageBootstrap.defaultReportDir,
    isTrustedSender: isTrustedMainSender,
  });
  const storageManager = installStorageManager({
    app,
    ipcMain,
    dialog,
    shell,
    session,
    getMainWindow: () => mainWindow,
    isTrustedSender: isTrustedMainSender,
    bootstrap: storageBootstrap,
    product,
    reportStore,
    onBeforeQuitForMigration: () => {
      isQuitting = true;
      flushWindowLayoutSync();
      try { reportStore?.flushSync?.(); } catch {}
      try { hudOverlay?.flushPersistedPrefs?.(); } catch {}
      try { battleReports?.stop?.(); } catch {}
      try { gameOverlay?.dispose?.(); } catch {}
    },
  });

  if (process.platform === 'win32' && desktop.useTray) {
    try {
      const showWindow = () => {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      };
      const trayIcon = brandingAssetPath(app, product, 'tray.ico');
      tray = new Tray(fs.existsSync(trayIcon) ? trayIcon : brandingAssetPath(app, product, 'app.ico'));
      tray.setToolTip(product.windowTitle);
      tray.on('click', showWindow);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: `打开${product.name}`, click: showWindow },
        { label: '退出', click: () => { isQuitting = true; app.quit(); } },
      ]));
    } catch (err) {
      tray = null;
      logStartup('tray-init-failed', err);
    }
  }

  let readyShowTimer = null;
  const showMainWindow = () => {
    if (readyShowTimer) {
      clearTimeout(readyShowTimer);
      readyShowTimer = null;
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindowShown) {
      mainWindowShown = true;
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.webContents.executeJavaScript(
        "window.__PRTS_WINDOW_SHOWN_AT__ = performance.now(); window.dispatchEvent(new Event('prts-window-shown'));"
      ).catch(() => {});
      battleReports?.start();
    } else if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
  };

  let autoUpdateTimer;
  mainWindow.on('closed', () => {
    flushWindowLayoutSync();
    clearTimeout(autoUpdateTimer);
    hotUpdate.dispose();
    if (readyShowTimer) {
      clearTimeout(readyShowTimer);
      readyShowTimer = null;
    }
    try { tray?.destroy(); } catch {}
    hudOverlay?.dispose();
    gameOverlay?.dispose();
    lanSync?.dispose();
    covenantOcr?.dispose();
    battleReports?.dispose();
    reportStore?.dispose?.();
    storageManager?.dispose?.();
    plazaNet?.dispose?.();
  });
  // 渲染进程异常自愈：开窗前/沙盒启动失败/60 秒内二次崩溃自动切换兼容模式重启，已处于兼容模式或重启后仍失败再弹窗提示
  let rendererRecoverCount = 0;
  let lastRendererCrashAt = 0;
  mainWindow.webContents.once('did-finish-load', () => {
    if (mainWindow.isDestroyed()) return;
    if (process.env.PRTS_DISABLE_AUTO_UPDATE !== '1') {
      autoUpdateTimer = setTimeout(() => void hotUpdate.checkForUpdates().catch(() => {}), 4000);
    }
    if (
      safeGpuMode
      && process.argv.includes('--prts-safe-gpu')
      && !process.argv.includes('--prts-normal-gpu')
      && !startupPrefs.preferSafeGpu
    ) {
      if (writeStartupPrefs(userDataDir, {
        preferSafeGpu: true,
        ...(startupPrefs.preferNoSandbox ? { preferNoSandbox: true } : {}),
        reason: 'auto-recovery',
        updatedAt: new Date().toISOString(),
      })) {
        startupPrefs.preferSafeGpu = true;
        logStartup('safe-gpu-pref-saved');
      }
    } else if (
      !safeGpuMode
      && noSandboxMode
      && process.argv.includes('--prts-no-sandbox')
      && (!startupPrefs.preferNoSandbox || startupPrefs.preferSafeGpu)
    ) {
      if (writeStartupPrefs(userDataDir, {
        preferSafeGpu: false,
        preferNoSandbox: true,
        reason: 'auto-no-sandbox',
        updatedAt: new Date().toISOString(),
      })) {
        startupPrefs.preferSafeGpu = false;
        startupPrefs.preferNoSandbox = true;
        logStartup('no-sandbox-pref-saved');
      }
    } else if (process.argv.includes('--prts-normal-gpu') && startupPrefs.preferSafeGpu) {
      if (writeStartupPrefs(userDataDir, {
        preferSafeGpu: false,
        ...(startupPrefs.preferNoSandbox ? { preferNoSandbox: true } : {}),
        reason: 'manual-normal-gpu',
        updatedAt: new Date().toISOString(),
      })) {
        startupPrefs.preferSafeGpu = false;
        logStartup('safe-gpu-pref-cleared');
      }
    }
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logStartup('render-process-gone', {
      reason: details?.reason,
      exitCode: details?.exitCode,
      mainWindowShown,
      rendererRecoverCount,
    });
    if (isQuitting || mainWindow.isDestroyed() || details?.reason === 'clean-exit') return;
    // 先处理必须回退的槽位，未确认的稳定版仍可走两级启动自愈。
    if (hotUpdate.handleRendererGone({ reloadInProcess: false })) return;
    const now = Date.now();
    if (now - lastRendererCrashAt > 60_000) rendererRecoverCount = 0;
    lastRendererCrashAt = now;
    const recoveryAction = resolveRenderProcessGoneAction(details, {
      mainWindowShown,
      safeGpuMode,
      noSandboxMode,
      hasRelaunched: hasRelaunchedForGpu,
      isQuitting,
      rendererRecoverCount,
    });
    if (recoveryAction === 'relaunch-no-sandbox') {
      hasRelaunchedForGpu = true;
      isQuitting = true;
      logStartup('renderer-no-sandbox-relaunch', {
        reason: details?.reason,
        exitCode: details?.exitCode,
        mainWindowShown,
        rendererRecoverCount,
      });
      try { app.releaseSingleInstanceLock(); } catch {}
      app.relaunch({ args: buildNoSandboxRelaunchArgs(process.argv) });
      app.exit(0);
      return;
    }
    if (recoveryAction === 'relaunch-safe-gpu') {
      hasRelaunchedForGpu = true;
      isQuitting = true;
      logStartup('renderer-safe-relaunch', {
        reason: details?.reason,
        exitCode: details?.exitCode,
        mainWindowShown,
        rendererRecoverCount,
      });
      try { app.releaseSingleInstanceLock(); } catch {}
      app.relaunch({ args: buildSafeGpuRelaunchArgs(process.argv) });
      app.exit(0);
      return;
    }
    if (recoveryAction === 'none' && hotUpdate.handleRendererGone({ reloadInProcess: true })) {
      rendererRecoverCount += 1;
      return;
    }
    if (rendererRecoverCount < 1) {
      rendererRecoverCount += 1;
      setTimeout(() => {
        if (!mainWindow.isDestroyed()) mainWindow.loadURL('prts://app/');
      }, 250);
      return;
    }
    const reasonText = typeof details?.reason === 'string' && details.reason ? details.reason : 'unknown';
    const exitCodeText = Number.isFinite(details?.exitCode) ? `（退出码：${details.exitCode}）` : '';
    const modeText = safeGpuMode ? '当前已处于兼容渲染模式' : '当前处于标准渲染模式';
    const actionHint = safeGpuMode
      ? '您可以尝试重新加载界面，或重置窗口布局后重启终端。'
      : '您可以尝试重新加载界面，或以兼容模式重启终端（自动禁用硬件加速与渲染沙盒）。';
    showMainWindow();
    void dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: `${product.name} · 界面异常恢复`,
      message: '终端渲染进程意外中断（《明日方舟》运行不受影响）。',
      detail: `中断原因：${reasonText}${exitCodeText} · ${modeText}。\n\n${actionHint}\n如问题反复出现，请查看 %APPDATA% 下应用目录中的 startup.log 并反馈给开发者。`,
      buttons: ['重新加载界面', safeGpuMode ? '重置布局并重启' : '以兼容模式重启', '关闭终端'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }).then(({ response }) => {
      if (mainWindow.isDestroyed()) return;
      if (response === 0) {
        rendererRecoverCount = 0;
        mainWindow.loadURL('prts://app/');
      } else if (response === 1) {
        try { fs.rmSync(layoutFile, { force: true }); } catch {}
        isQuitting = true;
        try { app.releaseSingleInstanceLock(); } catch {}
        app.relaunch({ args: buildSafeGpuRelaunchArgs(process.argv) });
        app.exit(0);
      } else {
        app.quit();
      }
    }).catch(() => {});
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL) => {
    logStartup('did-fail-load', {
      errorCode,
      errorDescription: typeof errorDescription === 'string' ? errorDescription : '',
    });
    if (errorCode === -3) return;
    showMainWindow();
    if (!mainWindow.isDestroyed()) {
      void dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: `${product.name} · 界面加载失败`,
        message: '终端主界面未能正常加载。',
        detail: `错误代码：${errorCode}${errorDescription ? `（${errorDescription}）` : ''}\n\n您可以尝试重新加载界面，或重启应用后再试。`,
        buttons: ['重新加载界面', '关闭终端'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      }).then(({ response }) => {
        if (mainWindow.isDestroyed()) return;
        if (response === 0) {
          mainWindow.loadURL('prts://app/');
        } else {
          app.quit();
        }
      }).catch(() => {});
    }
  });

  mainWindow.once('ready-to-show', () => {
    showMainWindow();
  });
  readyShowTimer = setTimeout(() => {
    readyShowTimer = null;
    if (!mainWindow || mainWindow.isDestroyed() || mainWindowShown) return;
    logStartup('ready-to-show-timeout');
    showMainWindow();
  }, 8000);
  mainWindow.loadURL('prts://app/');
});

app.on('window-all-closed', () => app.quit());
