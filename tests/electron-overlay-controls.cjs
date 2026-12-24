'use strict';
// 在对应产品构建后，用 Electron 运行本文件，参数为产品目录名、work 下的独立空目录。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, net, protocol, session } = require('electron');
const { installHudOverlay } = require('../electron/hud-overlay.cjs');
const { installGameOverlay } = require('../electron/game-overlay.cjs');
const product = require(`../products/${process.argv[2]}/product.json`);
const lite = product.mode === 'telemetry';
const dist = path.resolve(__dirname, '../dist');
const dir = path.resolve(process.argv[3]);
assert.ok(dir.startsWith(path.resolve(__dirname, '../work') + path.sep) && !fs.readdirSync(dir).length);
app.setPath('userData', dir);
app.setPath('sessionData', dir);
protocol.registerSchemesAsPrivileged([{ scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const fail = error => { console.error(error); app.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
setTimeout(() => fail(new Error('overlay controls timeout')), 180000).unref();
app.on('web-contents-created', (_, wc) => {
  wc.on('preload-error', (_, file, error) => fail([file, error]));
  wc.on('console-message', details => {
    if (details.level === 'error') console.error(details.message.slice(0, 300));
  });
});

// 安卓仅模拟 GuideWebView 的同步桥，跨刷新保存“原生”回执，允许模拟拒写。
function androidBridge() {
  const prefs = JSON.parse(localStorage.getItem('test-native') || 'null') || {
    leftMode: 'leak', shopHighlight: true, showLeftWhenCollapsed: false, showShopWhenCollapsed: false,
    leftPositionLocked: false, shopPositionLocked: false, screenWidth: 2400, screenHeight: 1080,
  };
  window.writes = [];
  const write = key => value => {
    window.writes.push(key);
    if (window.rejectWrite) return;
    prefs[key] = value;
    localStorage.setItem('test-native', JSON.stringify(prefs));
  };
  window.PRTSOverlay = {
    getHudPrefsJson: () => JSON.stringify(prefs),
    setLeftCompanionMode: write('leftMode'), setShopHighlightEnabled: write('shopHighlight'),
    setShowLeftWhenCollapsed: write('showLeftWhenCollapsed'), setShowShopWhenCollapsed: write('showShopWhenCollapsed'),
    setShopTargets(json) { window.targets = JSON.parse(json); },
    setOverlayCalibration() {}, updateStrip() {}, enterStrip() {}, collapseDrawer() {}, setRibbonDock() {},
  };
}

const js = (win, source) => win.webContents.executeJavaScript(source);
async function until(win, condition, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!(await js(win, `Boolean(${condition})`))) {
    if (Date.now() > deadline) throw new Error(`${condition}: ${await js(win, `JSON.stringify([innerWidth,innerHeight,document.readyState,
      document.body.innerText.slice(0, 200),document.querySelector('#root')?.innerHTML.slice(0,180)])`)}`);
    await wait(35);
  }
}
const click = (win, sel) => js(win, `document.querySelector(${JSON.stringify(sel)}).click()`);
const left = 'button[aria-label="队友标记"]';
const shop = 'button[aria-label="商店描框"]';
const menu = 'button[aria-label^="打开终端菜单"],button[aria-label="打开系统菜单"]';
const settings = '.m-sysmenu-scroll ';
async function checkState(win, a, b) {
  for (const [sel, on] of [[left, a], [shop, b]]) {
    await until(win, `document.querySelector('${sel}') && [...document.querySelectorAll('${sel}')].every(
      b => !b.disabled && b.getAttribute('aria-pressed') === '${on}')`);
  }
}

async function checkHelp(win, trigger, back) {
  await js(win, `Object.defineProperty(navigator, 'clipboard', {configurable:true,
    value: {writeText: async url => {window.link = url}}}); void 0`);
  await click(win, trigger);
  await until(win, `document.querySelector('dialog.overlay-help[open]')?.clientHeight > 150`);
  const text = await js(win, `document.querySelector('dialog.overlay-help').textContent`);
  assert.match(text, /头像高亮和盟约层数.*商店描框.*校准框位.*标题栏.*Windows.*保持游戏运行.*退出软件.*最小化.*几秒.*OBS.*录屏.*会议共享/);
  for (const [i, path] of ['trouble#display', 'no-frame#check', 'offset#windows', 'offset#android', 'offset#border'].entries()) {
    await click(win, `.overlay-help-links button:nth-child(${i + 1})`);
    assert.equal(await js(win, 'new URL(window.link).pathname + new URL(window.link).hash'), `/docs/${path}`);
  }
  if (back) await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
  else await click(win, 'button[aria-label="关闭说明"]');
  await until(win, `!document.querySelector('dialog.overlay-help') && document.querySelector('${trigger}')`);
}

// 在真实渲染树上检查文字边界、单行、点按命中及工具组与页签的相对位置。
async function layout(mobile, inMenu) {
  const q = s => document.querySelector(s);
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  const verify = (ok, message) => { if (!ok) throw new Error(`${innerWidth}x${innerHeight}: ${message}`); };
  const hit = b => {
    const r = b.getBoundingClientRect();
    const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    verify(r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1 &&
      r.top >= 0 && r.bottom <= innerHeight + 1 && b.contains(target) && b.scrollWidth <= b.clientWidth + 1,
    `${b.outerHTML.slice(0, 130)} ${JSON.stringify(r)} scroll=${b.scrollWidth}/${b.clientWidth} hit=${target?.className}`);
  };
  await document.fonts.ready;
  const colors = new Set();
  for (const theme of ['endfield', 'protocol', 'ursus', 'closure']) {
    document.documentElement.dataset.theme = theme;
    dispatchEvent(new CustomEvent('prts:desktop-theme-change', { detail: theme }));
    for (const [scale, px] of [['std', 12], ['lg', 15], ['xl', 18]]) {
      if (mobile) document.documentElement.dataset.fontScale = scale;
      else {
        const key = 'prts:hud-v2-guide-font-px:v1';
        localStorage.setItem(key, String(px));
        dispatchEvent(new StorageEvent('storage', { key }));
      }
      await frame();
      const row = q(mobile ? `${inMenu ? '.m-sysmenu-scroll ' : ''}.m-frame-controls` : '.d-hud-v2-ribbon');
      const controls = [...row.querySelectorAll(':scope > button[aria-label="队友标记"], :scope > button[aria-label="商店描框"], :scope > .overlay-help-trigger')];
      verify(controls.length === 3, 'missing controls');
      colors.add(getComputedStyle(controls[2]).borderColor);
      controls.forEach(hit);
      verify(controls.every(b => Math.abs(b.getBoundingClientRect().y - controls[0].getBoundingClientRect().y) < 3), 'wrapped row');
      if (!mobile) {
        verify(q('.d-hud-v2-root').style.getPropertyValue('--hud2-guide-fs') === `${px}px`, 'HUD font');
        const tabs = q('.d-hud-v2-tabs'), tools = q('.d-hud-v2-tools');
        verify(tabs.textContent.includes('叠层曲线') && tools.querySelectorAll('button').length === 4, 'tabs/tools');
        verify(Math.abs(tabs.getBoundingClientRect().top - tools.getBoundingClientRect().top) < 4, 'tools below tabs');
        document.querySelectorAll('.d-hud-v2-subbar button, .d-hud-v2-expand-btn').forEach(hit);
      }
      controls[2].click();
      await frame();
      const dialog = q('dialog.overlay-help[open]');
      verify(dialog && dialog.scrollWidth <= dialog.clientWidth + 1, 'dialog overflow');
      const body = q('.overlay-help-body');
      verify(body.clientHeight > 50 && body.scrollWidth <= body.clientWidth + 1, 'help body overflow');
      const close = q('.overlay-help-head button');
      hit(close);
      close.click();
      await frame();
    }
  }
  return [...colors];
}

async function matrix(win, mobile, inMenu = false) {
  const colors = await js(win, `(${layout})(${mobile}, ${inMenu})`);
  const shot = await win.webContents.capturePage();
  const pixels = shot.toBitmap();
  assert.ok(!shot.isEmpty() && pixels.some((v, i) => i % 4 !== 3 && v > 120), 'empty frame');
  console.log(`${mobile ? inMenu ? 'menu' : 'drawer' : 'hud'} ${win.getSize().join('x')} 4x3 passed; border colors=${colors.length}`);
}

async function run() {
  ipcMain.handle('hot-update-get', () => ({ activeData: null }));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
  protocol.handle('prts', req => {
    const url = new URL(req.url);
    if (url.pathname === '/' && url.searchParams.has('mobile')) {
      const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
      return new Response(html.replace('<head>', `<head><script>(${androidBridge})()</script>`),
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    const file = path.resolve(dist, url.pathname === '/' ? 'index.html' : '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(dist + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  const offscreen = { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true };
  const mainWindow = new BrowserWindow({ frame: false, show: false, width: 320, height: 640, webPreferences: offscreen });
  let width = lite ? 580 : 640;
  function Window(options) {
    const win = new BrowserWindow({ ...options, resizable: true, webPreferences: { ...options.webPreferences, ...offscreen } });
    const resize = win.setBounds.bind(win);
    win.setBounds = bounds => resize({ ...bounds, width });
    return win;
  }
  const hud = installHudOverlay({ app, mainWindow, ipcMain, product, Window });
  const overlay = installGameOverlay({ app, mainWindow, ipcMain, product, Window, userDataDir: dir, safeGpu: false,
    getHudWindow: () => hud.getWindow(), isHudOpen: () => hud.getState().open,
    createViewportWatcher: () => ({ stop() {} }) });
  hud.setCompanionPrefs({ leftMode: 'dps' });
  overlay.updatePrefs({ enabled: true });
  hud.setOpen(true);
  let win = hud.getWindow();
  await until(win, `document.querySelector('.d-hud-v2-root')`, 35000);
  console.log('HUD mounted');
  await checkState(win, true, true);
  assert.equal(await js(win, `document.querySelector('.d-hud-v2-root').dataset.brand`), lite ? 'lite' : 'full');
  await checkHelp(win, '.d-hud-v2-ribbon .overlay-help-trigger', false);
  await until(win, 'innerHeight <= 40');
  console.log('collapsed HUD help passed');
  await click(win, left);
  await checkState(win, false, true);
  await click(win, shop);
  await checkState(win, false, false);
  hud.flushPersistedPrefs();
  overlay.flushPersistedPrefs();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hud-prefs.json'))).leftMode, 'off');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'game-overlay-prefs.json'))).enabled, false);
  hud.setOpen(false);
  hud.setOpen(true);
  win = hud.getWindow();
  await until(win, `document.querySelector('.d-hud-v2-root')`, 35000);
  await checkState(win, false, false);
  await click(win, left);
  await checkState(win, true, false);
  assert.equal(hud.getState().leftMode, 'dps');
  await click(win, shop);
  await checkState(win, true, true);
  console.log('HUD preferences passed');
  await click(win, '.d-hud-v2-expand-btn');
  await until(win, `document.querySelector('.d-hud-v2-tools') && innerHeight > 100`);
  await wait(250);
  for (width of [width, 460]) {
    win.setBounds(win.getBounds());
    await until(win, `innerWidth === ${width}`);
    await matrix(win, false);
  }
  await click(win, 'button[aria-label="悬浮窗与描框设置"]');
  await until(win, `document.querySelector('.d-hud-v2-cal-bar')`);
  await checkHelp(win, '.d-hud-v2-cal-bar .overlay-help-trigger', true);
  hud.dispose();
  overlay.dispose();

  const url = 'prts://app/?mobile=1&overlay=1&no-splash=1';
  await mainWindow.loadURL(url);
  await until(mainWindow, `document.querySelector('.m-frame-controls')`, 35000);
  await checkState(mainWindow, true, true);
  await js(mainWindow, 'window.rejectWrite = true');
  await click(mainWindow, left);
  await checkState(mainWindow, true, true);
  await js(mainWindow, 'window.rejectWrite = false');
  await click(mainWindow, shop);
  await checkState(mainWindow, true, false);
  await click(mainWindow, menu);
  await until(mainWindow, `document.querySelector('.m-sysmenu-scroll .m-frame-controls')`);
  await click(mainWindow, settings + left);
  await checkState(mainWindow, false, false);
  await mainWindow.loadURL(url);
  await until(mainWindow, `document.querySelector('.m-frame-controls')`, 35000);
  await checkState(mainWindow, false, false);
  await click(mainWindow, menu);
  await until(mainWindow, `document.querySelector('.m-collapse-choices')`);
  for (const label of ['左框', '商店框']) await click(mainWindow, `button[aria-label="收球后保留${label}"]`);
  await js(mainWindow, `dispatchEvent(new CustomEvent('prts-hud-prefs-changed',{detail:{shopHighlight:true,leftMode:'auto'}}));
    dispatchEvent(new Event('focus')); dispatchEvent(new Event('prts-overlay-expanded'));`);
  await checkState(mainWindow, false, false);
  assert.deepEqual(await js(mainWindow, 'window.writes'), ['showLeftWhenCollapsed', 'showShopWhenCollapsed']);
  await click(mainWindow, settings + shop);
  await checkState(mainWindow, false, true);
  await click(mainWindow, settings + left);
  await checkState(mainWindow, true, true);
  assert.equal(await js(mainWindow, 'JSON.parse(PRTSOverlay.getHudPrefsJson()).leftMode'), 'leak');
  await checkHelp(mainWindow, '.m-sysmenu-scroll .is-settings', true);
  await click(mainWindow, 'button[aria-label="关闭菜单"]');
  for (const [w, h] of [[320, 640], [420, 760], [720, 360]]) {
    mainWindow.setSize(w, h);
    await until(mainWindow, `innerWidth === ${w} && innerHeight === ${h} && !document.querySelector('.m-sysmenu-card')`);
    await matrix(mainWindow, true);
    await click(mainWindow, menu);
    await until(mainWindow, `document.querySelector('.m-sysmenu-card')`);
    await wait(200);
    await matrix(mainWindow, true, true);
    await click(mainWindow, 'button[aria-label="关闭菜单"]');
  }
  console.log(`${product.mode}: real HUD IPC, simulated Android bridge, offline help and 96 layout cases passed`);
  app.exit(0);
}
app.whenReady().then(run).catch(fail);
