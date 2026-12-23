'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, net, protocol, session } = require('electron');
const { applyStartupGpuWorkarounds, readStartupPrefs, readRenderMode, installRenderModeIpc } = require('../electron/startup-guard.cjs');
const { createReportStore } = require('../electron/report-store.cjs');
const { installHudOverlay } = require('../electron/hud-overlay.cjs');
const { GAME_OVERLAY_PARTITION, installGameOverlay } = require('../electron/game-overlay.cjs');

const dir = process.argv[2];
app.setPath('userData', dir);
app.setPath('sessionData', dir);
protocol.registerSchemesAsPrivileged([{ scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const startupPrefs = readStartupPrefs(dir);
const mode = readRenderMode(startupPrefs);
const safeGpu = applyStartupGpuWorkarounds({ app, platform: process.platform, argv: process.argv, startupPrefs });
const fail = err => { console.error(err); app.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
app.on('render-process-gone', (_, wc, details) => fail([wc.getURL(), details]));
app.on('child-process-gone', (_, details) => fail(details));
app.on('web-contents-created', (_, wc) => {
  wc.on('preload-error', (_, file, error) => fail([file, error]));
  wc.on('console-message', details => {
    if (details.level === 'error') fail([wc.getURL(), details.message]);
  });
});

async function until(check, label) {
  const deadline = Date.now() + 10000;
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error(`Timeout: ${label}`);
    await wait(50);
  }
}

async function pixels(win, name) {
  assert.equal(win.webContents.getLastWebPreferences().sandbox, true);
  const shot = await win.webContents.capturePage();
  const bgra = shot.toBitmap();
  let clear = 0, translucent = 0, lit = 0;
  for (let i = 0; i < bgra.length; i += 4) {
    if (!bgra[i + 3]) clear++;
    else if (bgra[i + 3] < 255) translucent++;
    if (bgra[i + 3] && Math.max(bgra[i], bgra[i + 1], bgra[i + 2]) > 80) lit++;
  }
  console.log(`${name}: clear=${clear}, translucent=${translucent}, lit=${lit}`);
  assert.ok(lit > 50, `${name} blank/black`);
  if (name === 'HUD') assert.ok(clear + translucent > 50, 'HUD opaque');
  if (name === 'overlay') assert.ok(clear > bgra.length / 8, 'overlay opaque');
}

async function run() {
  assert.equal(safeGpu, false);
  assert.equal(app.commandLine.hasSwitch('no-sandbox'), false);
  assert.equal(app.commandLine.hasSwitch('disable-gpu'), false);
  assert.equal(app.commandLine.getSwitchValue('force-color-profile'), mode === 'default' ? '' : 'srgb');
  assert.equal(app.commandLine.hasSwitch('disable-gpu-compositing'), mode === 'compat');
  const serve = req => {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response(
      '<link rel="stylesheet" href="/panel.css"><body style="margin:0"><div id="root"></div><script type="module" src="/panel.js"></script>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const file = path.resolve(dir, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(dir + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  };
  protocol.handle('prts', serve);
  session.fromPartition(GAME_OVERLAY_PARTITION).protocol.handle('prts', serve);
  const product = require('../products/stronghold/product.json');
  const create = args => new BrowserWindow({
    show: false, width: 296, height: 200, frame: false,
    webPreferences: {
      offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true,
      preload: path.resolve(__dirname, '../electron/preload.cjs'),
      additionalArguments: [`--prts-mode=${product.mode}`, '--prts-merged-titlebar=1', ...args],
    },
  });
  const mainWindow = create([`--prts-render-mode=${mode}`]);
  const old = create([]);
  await old.loadURL('prts://app/');
  assert.equal(await old.webContents.executeJavaScript(
    'electronAPI.windowControls.mergedTitleBar && !electronAPI.renderCompatibility && !document.querySelector("[role=radio]")'), true);
  old.destroy();
  ipcMain.handle('relaunch-normal-gpu', () => true);
  await mainWindow.loadURL('prts://app/');
  const js = code => mainWindow.webContents.executeJavaScript(code);
  assert.equal(await js('electronAPI.relaunchNormalGpu()'), true);
  assert.equal(await js('electronAPI.renderCompatibility.mode'), mode);
  assert.equal(await js('document.querySelector("[aria-checked=true]").innerText'),
    { default: '默认', srgb: 'sRGB', compat: '兼容' }[mode]);
  assert.equal(await js(`['protocol','ursus','closure','endfield'].every(theme =>
    ['std','lg','xl'].every(scale => {
      Object.assign(document.documentElement.dataset, {theme, fontScale:scale});
      const buttons = [...document.querySelectorAll('[role=radio]')];
      return buttons.length === 3 && buttons.every(b => b.scrollWidth <= b.clientWidth && b.clientHeight > 0);
    }))`), true);
  await pixels(mainWindow, 'offscreen');

  const hud = installHudOverlay({ app, mainWindow, ipcMain, product });
  const overlay = installGameOverlay({
    app, mainWindow, ipcMain, product, safeGpu, userDataDir: dir,
    getHudWindow: () => hud.getWindow(), isHudOpen: () => hud.getState().open,
    createViewportWatcher: () => ({ stop() {} }),
  });
  hud.setOpen(true);
  overlay.syncPayload({ active: true, matchKey: '1:std:', totalSlots: 5, uiScale: 100,
    shopMarkers: [{ visualSlot: 2, kind: 'operator', tier: 'key', name: '测试', badge: '核心', subtag: '' }] });
  overlay.handleViewportUpdate({ client: 'pc', hwnd: 10, generation: 1, foreground: true, x: 10, y: 40,
    width: 1280, height: 720, sceneGuard: true, shopUiVisible: true, shopInset: 40, shopUiScale: 100 });
  await until(() => overlay.isVisible() && overlay.getState().drawn?.shop === 1 && hud.getWindow().isVisible(), 'overlay draw');
  assert.equal(hud.setPassthrough({ passthrough: true, forward: false }).passthrough, true);
  const windows = [hud.getWindow(), overlay.getWindow()];
  // 读取真实 HWND 扩展样式，不接管鼠标。WS_EX_TRANSPARENT = 0x20。
  const handles = windows.map(win => win.getNativeWindowHandle().readUInt32LE());
  const probe = `
    Add-Type -Name Native -Namespace Test -MemberDefinition '[DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int index);'
    foreach ($h in @(${handles.join(',')})) { [Test.Native]::GetWindowLongW([IntPtr]$h, -20) -band 32 }
    Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid}" | Where-Object { $_.CommandLine -match '--type=(gpu-process|renderer)' } | ForEach-Object { $_.CommandLine }
  `;
  const [hudStyle, overlayStyle, ...children] = execFileSync('powershell.exe', ['-NoProfile', '-Command', probe],
    { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
  assert.deepEqual([hudStyle, overlayStyle], ['32', '32']);
  assert.ok(children.some(cmd => cmd.includes('--type=gpu-process')));
  assert.ok(children.some(cmd => cmd.includes('--type=renderer')));
  assert.ok(children.every(cmd => !cmd.includes('--no-sandbox')));
  await pixels(windows[1], 'overlay');
  // 紧凑 HUD 可能恰好铺满窗口；留出一条透明带来区分内容背景与窗口底色。
  await windows[0].webContents.executeJavaScript(`new Promise(resolve => {
    document.getElementById('root').style.clipPath = 'inset(0 12px 0 0)';
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  })`);
  await pixels(windows[0], 'HUD');
  const gpu = await app.getGPUInfo('complete');
  console.log('GPU', gpu.auxAttributes.glRenderer,
    'profile', app.commandLine.getSwitchValue('force-color-profile'), 'compositing', app.getGPUFeatureStatus().gpu_compositing);
  if (mode === 'compat') assert.match(app.getGPUFeatureStatus().gpu_compositing, /disabled/);
  const options = { userDataDir: dir, defaultDir: path.join(dir, 'reports'), asyncIo: true };
  const reportStore = createReportStore(options);
  mainWindow.on('closed', () => { overlay.dispose(); hud.dispose(); });
  // 只替换确认答复和进程拉起；Node 父进程按顺序冷启下一档。
  installRenderModeIpc({
    app: { relaunch() {
      assert.equal(createReportStore(options).loadRecords().records[0].label, mode);
      console.log(`Electron ${process.versions.electron} Chromium ${process.versions.chrome} ${mode} passed`);
    }, quit: () => app.quit() },
    ipcMain, mainWindow, startupPrefs, userDataDir: dir, reportStore,
    isTrustedMainSender: e => e.sender === mainWindow.webContents && e.senderFrame === mainWindow.webContents.mainFrame,
    storageManager: { isMigrating: () => false }, hotUpdate: { getPublicState: () => ({}) }, isQuitting: () => false,
    dialog: { showMessageBox: async () => {
      void reportStore.saveRecord({ key: '1:1', label: mode, seenAt: Date.now(),
        report: { match: 1, current: 1, rounds: [{ number: 1, phase: 'settle' }] } });
      return { response: 1 };
    } },
  });
  const next = { default: 1, srgb: 2, compat: 0 }[mode];
  await js(`document.querySelectorAll('[role=radio]')[${next}].click()`);
}

app.whenReady().then(run).catch(fail);
