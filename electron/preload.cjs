// 青逝痕 Tenkinoko 制作
const { contextBridge, ipcRenderer } = require('electron');

const hasMergedTitleBar = process.platform === 'win32'
  && Array.isArray(process.argv)
  && process.argv.includes('--prts-merged-titlebar=1');
const renderMode = process.argv.find(arg => arg.startsWith('--prts-render-mode='))?.split('=')[1];

contextBridge.exposeInMainWorld('electronAPI', {
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('set-always-on-top', Boolean(flag)),
  relaunchApp: () => ipcRenderer.invoke('app-relaunch'),
  relaunchNormalGpu: () => ipcRenderer.invoke('relaunch-normal-gpu'),
  ...(process.platform === 'win32' && renderMode ? {
    renderCompatibility: {
      supported: true,
      mode: renderMode,
      restart: mode => ipcRenderer.invoke('render-mode-restart', mode),
      onFlushReports: save => {
        const listener = async (_event, id) => {
          const saved = await save().catch(() => false);
          ipcRenderer.send('render-mode-flushed', id, saved);
        };
        ipcRenderer.on('render-mode-flush', listener);
        return () => ipcRenderer.removeListener('render-mode-flush', listener);
      },
    },
  } : {}),
  plazaNet: {
    request: (payload) => ipcRenderer.invoke('plaza-net-request', payload),
    abort: (requestId) => ipcRenderer.invoke('plaza-net-abort', String(requestId || '')),
  },
  hotUpdate: {
    mirrorChyanSafeRedirect: true,
    githubRelayDownload: true,
    downloadNativeGithub: () => ipcRenderer.invoke('hot-update-native-relay'),
    cancelNativeDownload: () => ipcRenderer.invoke('hot-update-native-cancel'),
    portableCleanup: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    openOfficialDownload: (channel) => ipcRenderer.invoke('hot-update-open-official', channel),
    openGithubRelease: (version) => ipcRenderer.invoke('hot-update-open-official', { channel: 'github', version }),
    copyOfficialGroup: () => ipcRenderer.invoke('hot-update-copy-group'),
    getState: () => ipcRenderer.invoke('hot-update-get'),
    check: (options) => ipcRenderer.invoke('hot-update-check', options),
    downloadUi: () => ipcRenderer.invoke('hot-update-download-ui'),
    applyRestart: () => ipcRenderer.invoke('hot-update-apply-restart'),
    confirmHealthy: () => ipcRenderer.invoke('hot-update-confirm-healthy'),
    rollback: () => ipcRenderer.invoke('hot-update-rollback'),
    openNativeDownload: () => ipcRenderer.invoke('hot-update-open-native'),
    setMirrorChyanCdk: (cdk) => ipcRenderer.invoke('hot-update-mirrorchyan-set-cdk', cdk),
    downloadNativeMirrorChyan: () => ipcRenderer.invoke('hot-update-mirrorchyan-download'),
    installNativeMirrorChyan: () => ipcRenderer.invoke('hot-update-mirrorchyan-install'),
    revealNativeMirrorChyan: () => ipcRenderer.invoke('hot-update-mirrorchyan-reveal'),
    openMirrorChyanWebsite: () => ipcRenderer.invoke('hot-update-mirrorchyan-open-web'),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('hot-update-state', listener);
      return () => ipcRenderer.removeListener('hot-update-state', listener);
    },
  },
  windowLayout: {
    getMode: () => ipcRenderer.invoke('window-layout-get'),
    setMode: (mode) => ipcRenderer.invoke('window-layout-set', mode === 'rail' ? 'rail' : mode === 'mumu-drawer' ? 'mumu-drawer' : 'wide'),
    snapToMumu: () => ipcRenderer.invoke('window-layout-snap-mumu'),
    collapseToHud: () => ipcRenderer.invoke('window-layout-collapse-mumu'),
    setAutoMumu: (enabled) => ipcRenderer.invoke('window-layout-set-auto-mumu', Boolean(enabled)),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('window-layout-state', listener);
      return () => ipcRenderer.removeListener('window-layout-state', listener);
    },
    onNavigateBack: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('app-navigate-back', listener);
      return () => ipcRenderer.removeListener('app-navigate-back', listener);
    },
  },
  windowClose: {
    getPref: () => ipcRenderer.invoke('window-close-get-pref'),
    setPref: (behavior) => ipcRenderer.invoke('window-close-set-pref', behavior),
    respond: (payload) => ipcRenderer.invoke('window-close-respond', payload),
    onRequest: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('window-close-requested', listener);
      return () => ipcRenderer.removeListener('window-close-requested', listener);
    },
  },
  ...(hasMergedTitleBar ? {
    windowControls: {
      mergedTitleBar: true,
      getState: () => ipcRenderer.invoke('window-controls-get-state'),
      minimize: () => ipcRenderer.invoke('window-controls-minimize'),
      toggleMaximize: () => ipcRenderer.invoke('window-controls-toggle-maximize'),
      close: () => ipcRenderer.invoke('window-controls-close'),
      setTheme: (payload) => ipcRenderer.invoke('window-controls-set-theme', payload),
      onMaximizedChange: (callback) => {
        const listener = (_event, maximized) => callback(Boolean(maximized));
        ipcRenderer.on('window-maximized-changed', listener);
        return () => ipcRenderer.removeListener('window-maximized-changed', listener);
      },
    },
  } : {}),
  ...(process.platform === 'win32' ? {
    battleReports: {
      getState: () => ipcRenderer.invoke('battle-reports-get'),
      showDiagnostics: () => ipcRenderer.invoke('battle-reports-diagnostics'),
      setEnabled: (enabled) => ipcRenderer.invoke('battle-reports-enable', enabled),
      restart: () => ipcRenderer.invoke('battle-reports-restart'),
      installNpcap: (options) => ipcRenderer.invoke(
        'battle-reports-install-npcap',
        options && typeof options === 'object' ? { preferCompat180: options.preferCompat180 !== false } : undefined,
      ),
      installNpcapLocal: () => ipcRenderer.invoke('battle-reports-install-npcap-local'),
      recheckNpcap: () => ipcRenderer.invoke('battle-reports-recheck-npcap'),
      openNpcapPage: (options) => ipcRenderer.invoke(
        'battle-reports-open-npcap',
        options && typeof options === 'object' ? { direct180: options.direct180 !== false } : undefined,
      ),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('battle-reports-state', listener);
        return () => ipcRenderer.removeListener('battle-reports-state', listener);
      },
    },
    reportStore: {
      loadCareerLedger: () => ipcRenderer.invoke('report-store-career-load'),
      upsertCareerEntries: (entries) => ipcRenderer.invoke('report-store-career-upsert', entries),
      clearCareerLedger: () => ipcRenderer.invoke('report-store-career-clear'),
      load: () => ipcRenderer.invoke('report-store-load'),
      save: (record) => ipcRenderer.invoke('report-store-save', record),
      remove: (keyOrId) => ipcRenderer.invoke('report-store-delete', keyOrId),
      chooseDir: (options) => ipcRenderer.invoke('report-store-choose-dir', options),
      resetDir: () => ipcRenderer.invoke('report-store-reset-dir'),
      openDir: () => ipcRenderer.invoke('report-store-open-dir'),
    },
    storage: {
      getOverview: () => ipcRenderer.invoke('storage-get-overview'),
      chooseRoot: () => ipcRenderer.invoke('storage-choose-root'),
      migrateRoot: (options) => ipcRenderer.invoke('storage-migrate-root', options),
      openDir: (targetPath) => ipcRenderer.invoke('storage-open-dir', targetPath),
      clearCache: () => ipcRenderer.invoke('storage-clear-cache'),
      cleanCDriveResidues: (options) => ipcRenderer.invoke('storage-clean-c-residues', options),
    },
    covenantOcr: {
      getState: () => ipcRenderer.invoke('covenant-ocr-get'),
      scanWindow: () => ipcRenderer.invoke('covenant-ocr-window'),
      scanClipboard: () => ipcRenderer.invoke('covenant-ocr-clipboard'),
      setAutoPoll: (enabled) => ipcRenderer.invoke('covenant-ocr-auto', Boolean(enabled)),
      reset: () => ipcRenderer.invoke('covenant-ocr-reset'),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('covenant-ocr-state', listener);
        return () => ipcRenderer.removeListener('covenant-ocr-state', listener);
      },
    },
    hud: {
      getState: () => ipcRenderer.invoke('hud-overlay-get'),
      setOpen: (flag) => ipcRenderer.invoke('hud-overlay-open', Boolean(flag)),
      recall: () => ipcRenderer.invoke('hud-overlay-recall'),
      setLocked: (locked) => ipcRenderer.invoke('hud-overlay-lock', Boolean(locked)),
      setPassthrough: (active) => ipcRenderer.invoke(
        'hud-overlay-passthrough',
        (active && typeof active === 'object')
          ? { passthrough: Boolean(active.passthrough), ...(typeof active.forward === 'boolean' ? { forward: active.forward } : {}) }
          : Boolean(active),
      ),
      setContentHeight: (heightPx) => ipcRenderer.invoke('hud-overlay-content-height', heightPx),
      setCollapsed: (collapsed) => ipcRenderer.invoke('hud-overlay-collapse', Boolean(collapsed)),
      setPeeking: (peeking) => ipcRenderer.invoke('hud-overlay-peek', Boolean(peeking)),
      setCollapseShortcut: (shortcut) => ipcRenderer.invoke('hud-overlay-collapse-shortcut', shortcut),
      setPeekKey: (peekKey) => ipcRenderer.invoke('hud-overlay-peek-key', peekKey),
      setScale: (scale) => ipcRenderer.invoke('hud-overlay-scale', scale),
      setDock: (dock) => ipcRenderer.invoke('hud-overlay-dock', dock),
      setCompanionPrefs: (patch) => ipcRenderer.invoke('hud-overlay-companion-prefs', patch),
      dispatchAction: (action) => ipcRenderer.invoke('hud-overlay-action', action),
      expandDrawer: () => ipcRenderer.invoke('hud-overlay-expand-drawer'),
      syncGuide: (guide) => ipcRenderer.invoke('hud-overlay-guide', guide),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('hud-overlay-state', listener);
        return () => ipcRenderer.removeListener('hud-overlay-state', listener);
      },
      onAction: (callback) => {
        const listener = (_event, action) => callback(action);
        ipcRenderer.on('hud-overlay-action', listener);
        return () => ipcRenderer.removeListener('hud-overlay-action', listener);
      },
    },
    gameOverlay: {
      reportDraw: (receipt) => ipcRenderer.invoke('game-overlay-drawn', receipt),
      diagnostic: () => ipcRenderer.invoke('game-overlay-diagnostic'),
      getState: () => ipcRenderer.invoke('game-overlay-get'),
      updatePrefs: (patch) => ipcRenderer.invoke('game-overlay-prefs', patch),
      syncPayload: (payload) => ipcRenderer.invoke('game-overlay-payload', payload),
      syncCompanions: (companions) => ipcRenderer.invoke('game-overlay-companions', companions),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('game-overlay-state', listener);
        return () => ipcRenderer.removeListener('game-overlay-state', listener);
      },
      onPayload: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on('game-overlay-payload-push', listener);
        return () => ipcRenderer.removeListener('game-overlay-payload-push', listener);
      },
    },
    lanSync: {
      getState: () => ipcRenderer.invoke('lan-sync-get'),
      setCloudEnabled: (enabled) => ipcRenderer.invoke('lan-sync-cloud-enable', Boolean(enabled)),
      refreshCloudRoom: () => ipcRenderer.invoke('lan-sync-cloud-refresh'),
      setEnabled: (enabled) => ipcRenderer.invoke('lan-sync-enable', Boolean(enabled)),
      refreshPin: () => ipcRenderer.invoke('lan-sync-refresh-pin'),
      setupUsbReverse: () => ipcRenderer.invoke('lan-sync-usb-reverse'),
      syncGuide: (guide) => ipcRenderer.invoke('lan-sync-guide', guide),
      onState: (callback) => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('lan-sync-state', listener);
        return () => ipcRenderer.removeListener('lan-sync-state', listener);
      },
    },
  } : {}),
});
