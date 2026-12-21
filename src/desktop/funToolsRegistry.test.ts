import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { FUN_TOOLS, resolveFunTools, type FunToolDefinition } from './funToolsRegistry';

const desktop = { platform: 'desktop', capabilities: ['canvas'], nativeVersion: '3.10.0' } as const;

test('calculators are disposable, desktop only and require neither a native bridge capability nor a version check', () => {
  for (const nativeVersion of ['3.2.5', '3.25.0', undefined]) {
    const tool = resolveFunTools(FUN_TOOLS, { platform: 'desktop', capabilities: [], nativeVersion }).find(t => t.id === 'calculators')!;
    assert.equal(tool.order, 30);
    assert.equal(tool.minShellVersion, undefined);
    assert.equal(tool.keepAliveInBackground, false);
    assert.equal(tool.unavailableReason, null);
    assert.equal(typeof tool.entry.retryLoad, 'function');
  }
  for (const platform of ['web', 'mobile'] as const) {
    assert.ok(!resolveFunTools(FUN_TOOLS, { ...desktop, platform }).some(t => t.id === 'calculators'));
  }
});

test('orders enabled tools for this platform without mutating the registry or reusing a key', () => {
  const [radio, storage] = FUN_TOOLS;
  const registry: FunToolDefinition[] = [
    storage, { ...radio, id: 'disabled', enabled: false }, { ...radio, id: 'mobile', platforms: ['mobile'] },
    radio, { ...radio, order: 1 },
  ];
  const tools = resolveFunTools(Object.freeze(registry), desktop);
  assert.deepEqual(tools.map(t => [t.id, t.order]), [['radio', 10], ['storage', 20]]);
  assert.deepEqual(resolveFunTools(registry, { ...desktop, platform: 'mobile' }).map(t => t.id), ['mobile']);
  assert.equal(tools[0].unavailableReason, null);
  assert.match(tools[1].unavailableReason!, /存储迁移/);
  assert.equal(resolveFunTools([storage], { ...desktop, capabilities: ['electron-storage'] })[0].unavailableReason, null);
});

test('checks every required capability and compares native versions numerically, failing closed', () => {
  const tool: FunToolDefinition = { ...FUN_TOOLS[0], requiredCapabilities: ['canvas', 'web-audio', 'indexeddb'] };
  assert.match(resolveFunTools([tool], desktop)[0].unavailableReason!, /Web Audio、IndexedDB/);
  const reason = (nativeVersion?: string, minShellVersion = '3.10.0') =>
    resolveFunTools([{ ...FUN_TOOLS[0], minShellVersion }], { ...desktop, nativeVersion })[0].unavailableReason;
  assert.equal(reason('3.10.0'), null);
  assert.equal(reason('4.0.0'), null);
  for (const version of ['3.9.99', '3.10.0-p9', '3.010.0', '3.10', 'invalid', undefined]) {
    assert.match(reason(version)!, /3\.10\.0/);
  }
  assert.ok(reason('3.10.0', 'invalid'));
  assert.ok(reason('3.10.9007199254740992', '3.10.9007199254740993'));
});

// 真实 Chromium + React DOM。只模拟存储和版本桥，禁止调用本机迁移或清理。
const renderer = String.raw`
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useBattleBanSync } from './battleBanSync';
import { useTacticalRadio } from './tacticalRadio';
import { FunToolsView } from './FunToolsView';
import { FUN_TOOLS, createFunToolStorage, lazyFunTool } from './funToolsRegistry';
import './desktop.css';
import './closureTheme.css';
import './terminalThemes.css';
import '../shared/fontScale.css';

window.runChecks = async () => {
  function check(value, message) { if (!value) throw new Error(message); }
  const first = createFunToolStorage('demo');
  const second = createFunToolStorage('demo:alt');
  localStorage.setItem('prts:tactical-radio:v1', '{}');
  check(first.write('alt:save', { round: 5 }) && second.write('save', 8), 'write saves');
  check(first.read('alt:save', null).round === 5 && second.read('save', 0) === 8, 'namespace collision');
  localStorage.setItem('prts:fun-tool:demo:save', '{bad');
  check(first.read('save', 12) === 12 && first.write('save', 4), 'corrupt JSON');
  check(!first.write('save', 1n) && first.read('save', 0) === 4, 'preserve previous value on failure');
  check(first.remove('save') && first.read('save', 0) === 0 && first.clear(), 'remove save');
  check(first.read('alt:save', null) === null && second.read('save', null) === 8, 'clear scope');
  check(localStorage.getItem('prts:tactical-radio:v1') === '{}', 'legacy settings overwritten');

  const get = selector => document.querySelector(selector);
  const wait = async (predicate, message) => {
    const end = performance.now() + 5000;
    while (!predicate()) {
      check(performance.now() < end, message + ' ' + document.body.innerText.slice(0, 160));
      await new Promise(done => setTimeout(done, 15));
    }
  };
  let overviewReads = 0;
  const unused = () => { throw new Error('unexpected storage operation'); };
  window.electronAPI = {
    hotUpdate: { getState: async () => ({ nativeVersion: '3.9.0', uiVersion: '4.0.0-p1' }) },
    storage: {
      getOverview: async () => {
        overviewReads++;
        return { effectiveRoot: 'Example', isOnSystemDrive: false, sizes: {}, cDriveResidues: [] };
      },
      chooseRoot: async () => ({ok:true, normalizedPath:'Example', warning:'review'}),
      migrateRoot: unused, openDir: unused, clearCache: unused, cleanCDriveResidues: unused,
    },
  };
  function Host({visible, registry}) {
    const {sync: banSync} = useBattleBanSync(() => {}, {externalFeed:null});
    const radio = useTacticalRadio({report:null, banSync, poolTargetKeys:new Set(), isLiveReport:false});
    return <main><b id="host">Host</b><FunToolsView visible={visible} radio={radio} registry={registry}/></main>;
  }
  const root = createRoot(get('#root'));
  const render = (visible, registry) => flushSync(() => root.render(<Host {...{visible, registry}}/>));
  const tabs = () => Array.from(document.querySelectorAll('.d-fun-tabs button'));
  const select = index => flushSync(() => tabs()[index].click());
  render(true);
  await wait(() => get('.d-radio-console'), 'radio missing');
  const radio = get('.d-radio-console');
  check(tabs().length === 3 && !overviewReads && !get('.fc-workspace'), 'unexpected production tool or eager mount');
  get('.d-radio-subtabs button:nth-child(2)').click();
  select(1);
  await wait(() => get('.d-storage-mgr-path')?.textContent === 'Example', 'storage missing');
  check(!radio.offsetHeight && radio.isConnected, 'radio did not stay mounted');
  get('.d-storage-mgr-actions .d-primary').click();
  await wait(() => get('.d-storage-mgr-confirm'), 'directory warning missing');
  render(false);
  check(!get('.d-storage-mgr') && radio.isConnected, 'leaving 05');
  render(true);
  check(get('.d-storage-mgr-path')?.textContent === 'Example' && !get('.d-storage-mgr-confirm'), 'stale or flashing storage');
  await wait(() => overviewReads === 2, 'storage not refreshed');
  select(0);
  check(!get('.d-storage-mgr') && radio.offsetHeight && get('.d-radio-subtabs button:nth-child(2)').ariaSelected === 'true', 'radio state lost');
  select(2);
  await wait(() => get('.fc-workspace'), 'lazy calculators missing');
  get('.fc-workspace button[aria-label="阵容预设"]').click();
  await wait(() => get('.fc-dialog[open]'), 'calculator dialog missing');
  select(0);
  check(!get('.fc-workspace') && !get('.fc-dialog') && radio.offsetHeight, 'calculator panel or dialog leaked');

  let mounts = 0, cleanups = 0, loads = 0, fail = true;
  function Game({reportError}) {
    useEffect(() => { mounts++; return () => { cleanups++; }; }, []);
    if (fail) throw new Error('simulated render failure');
    return <button id="game" onClick={() => reportError(new Error('asset missing'))}>Game</button>;
  }
  const sample = { ...FUN_TOOLS[0], keepAliveInBackground:false, order:30, entry:Game };
  const registry = [...FUN_TOOLS,
    { ...sample, id:'game', name:'Game' },
    { ...sample, id:'lazy', name:'Lazy', entry:lazyFunTool(async () => {
      if (++loads === 1) throw new Error('simulated chunk failure');
      return {default:Game};
    }) },
    { ...sample, id:'future', name:'Future', minShellVersion:'3.10.0' },
    ...Array.from({ length:8 }, (_, i) => ({ ...sample, id:'extra'+i, name:'很长的工具名称'.repeat(9)+i })),
  ];
  render(true, registry);
  select(FUN_TOOLS.length);
  const retry = () => get('.d-fun-message[role="alert"] button');
  await wait(retry, 'no render isolation');
  check(get('#host') && radio.isConnected && !loads, 'failed tool affected siblings or eagerly loaded');
  fail = false;
  retry().click();
  await wait(() => mounts === 1, 'retry failed');
  get('#game').click();
  await wait(() => retry() && cleanups === 1, 'reported asset failure not isolated');
  select(FUN_TOOLS.length + 1);
  await wait(retry, 'no chunk isolation');
  retry().click();
  await wait(() => loads === 2 && mounts === 2, 'chunk retry failed');
  select(FUN_TOOLS.length + 2);
  await wait(() => get('.d-fun-message')?.textContent.includes('3.10.0'), 'native version ignored');
  check(cleanups === 2 && !get('#game') && radio.isConnected, 'tool cleanup on switch');
  select(FUN_TOOLS.length);
  render(false, registry);
  check(cleanups === 3 && radio.isConnected, 'tool cleanup on leave');
  render(true, registry);
  for (const theme of ['endfield', 'closure', 'protocol', 'ursus']) {
    for (const scale of ['std', 'lg', 'xl']) {
      Object.assign(document.documentElement.dataset, {theme, fontScale:scale});
      const nav = get('.d-fun-tabs'), last = tabs().at(-1), title = last.querySelector('span');
      check(nav.scrollWidth > nav.clientWidth && last.offsetTop === tabs()[0].offsetTop, 'wrapped tabs');
      check(title.scrollWidth > title.clientWidth && last.title.includes(title.textContent), 'title overflow');
      nav.scrollTo({left:nav.scrollWidth, behavior:'instant'});
      check(last.getBoundingClientRect().right <= nav.getBoundingClientRect().right + 1, 'last tool unreachable');
    }
  }
  root.unmount();
  check(cleanups === mounts && !radio.isConnected, 'leaked on root unmount');
  return 'fun-tools-ok';
};
`;

test('isolates saves and React failures, retries lazy tools and unmounts only inactive disposable panels', () => {
  const work = resolve('work');
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, 'fun-'));
  try {
    buildSync({
      stdin: { contents: renderer, loader: 'tsx', resolveDir: import.meta.dirname },
      bundle: true, outfile: join(dir, 'ui.js'), format: 'esm', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    });
    writeFileSync(join(dir, 'index.html'), '<meta charset="utf-8"><link rel="stylesheet" href="ui.css"><div id="root"></div><script type="module" src="ui.js"></script>');
    const main = join(dir, 'run.cjs');
    writeFileSync(main, `
      const { app, BrowserWindow, session } = require('electron');
      const path = require('node:path');
      app.setPath('userData', path.join(__dirname, 'profile'));
      app.disableHardwareAcceleration();
      let stage = 'startup';
      setTimeout(() => { console.error('Timeout: ' + stage); app.exit(1); }, 60000);
      app.whenReady().then(async () => {
        session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({cancel: /^https?:/.test(d.url)}));
        stage = 'window';
        const win = new BrowserWindow({show:false, width:680, height:760,
          webPreferences:{offscreen:true, backgroundThrottling:false}});
        win.webContents.on('render-process-gone', (_, details) => { console.error(details); app.exit(1); });
        win.webContents.on('console-message', (_, d) => { if (d.level === 'error') console.error(d.message); });
        stage = 'load';
        await win.loadFile(path.join(__dirname, 'index.html'));
        stage = 'checks';
        console.log(await win.webContents.executeJavaScript('window.runChecks()'));
        app.exit(0);
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
    const result = spawnSync(createRequire(import.meta.url)('electron'), [main], {
      env, timeout: 70000, encoding: 'utf8', windowsHide: true,
    });
    assert.ok(!result.error, String(result.error) + result.stderr + result.stdout);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /fun-tools-ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
