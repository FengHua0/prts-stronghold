const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  MAX_STARTUP_LOG_BYTES,
  NO_SANDBOX_RELAUNCH_FLAGS,
  SAFE_GPU_RELAUNCH_FLAGS,
  readStartupPrefs,
  readRenderMode,
  installRenderModeIpc,
  writeStartupPrefs,
  isNoSandboxMode,
  isSafeGpuMode,
  applyStartupGpuWorkarounds,
  buildNoSandboxRelaunchArgs,
  buildSafeGpuRelaunchArgs,
  buildNormalGpuRelaunchArgs,
  shouldRelaunchForChildProcessGone,
  resolveRenderProcessGoneAction,
  shouldRelaunchForRenderProcessGone,
  appendStartupLog,
  createStartupLogger,
} = require('../electron/startup-guard.cjs');
const { patchPortableNsiTemplate } = require('../scripts/package-windows.cjs');
const { createReportStore } = require('../electron/report-store.cjs');

require('./electron-render-mode.cjs')('stronghold');

test('failed preference replacement leaves the old config intact and no shared temporary file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-prefs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(writeStartupPrefs(dir, { renderMode: 'srgb', preferNoSandbox: true }), true);
  const original = readStartupPrefs(dir);
  const paths = new Set();
  t.mock.method(fs, 'renameSync', tmp => {
    paths.add(tmp);
    throw Object.assign(new Error('locked'), { code: 'EACCES' });
  });
  for (const renderMode of ['compat', 'default']) assert.equal(writeStartupPrefs(dir, { renderMode }), false);
  assert.deepEqual(readStartupPrefs(dir), original);
  assert.deepEqual(fs.readdirSync(dir), ['startup-prefs.json']);
  assert.equal(paths.size, 2);
});

test('Windows color/composition preferences never opt into GPU or sandbox rescue', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-render-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [mode, flags] of [
    ['default', []], ['srgb', ['force-color-profile=srgb']],
    ['compat', ['force-color-profile=srgb', 'disable-gpu-compositing']], ['--no-sandbox', []],
  ]) {
    assert.equal(writeStartupPrefs(dir, { renderMode: mode }), true);
    const startupPrefs = readStartupPrefs(dir);
    assert.equal(startupPrefs.renderMode, flags.length ? mode : 'default');
    const switches = [];
    const app = { commandLine: { hasSwitch: () => false, appendSwitch: (...args) => switches.push(args.join('=')) } };
    const options = { app, platform: 'win32', argv: ['app.exe'], startupPrefs };
    assert.equal(applyStartupGpuWorkarounds(options), false);
    assert.deepEqual(switches, [...flags, 'disable-gpu-sandbox']);
    switches.length = 0;
    assert.equal(applyStartupGpuWorkarounds({ ...options, platform: 'linux' }), false);
    assert.deepEqual(switches, []);
    assert.equal(applyStartupGpuWorkarounds({ ...options, argv: ['app.exe', '--prts-safe-gpu'] }), true);
    assert.ok(switches.includes('disable-gpu') && switches.includes('no-sandbox'));
    assert.ok(!switches.includes('disable-gpu-compositing') && !switches.includes('force-color-profile=srgb'));
  }
});

test('a dequeued disk failure or a renderer refusal prevents relaunch; retry strips stale switches', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-mode-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createReportStore({ userDataDir: dir, defaultDir: path.join(dir, 'reports'), asyncIo: true });
  const record = { seenAt: 1, report: { match: 1, current: 15, rounds: [{ number: 15 }] } };
  const fail = t.mock.method(fs.promises, 'writeFile', async () => {
    throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  });
  assert.equal((await store.saveRecord(record)).ok, false);
  fail.mock.restore();
  const actions = [];
  const argv = ['app.exe', '--foo', '--prts-normal-gpu', '--prts-render-mode=srgb', '--force-color-profile=srgb',
    '--disable-gpu-compositing', '--prts-render-mode=default', '--no-sandbox', 'file name'];
  const ipcMain = new (require('node:events').EventEmitter)();
  let restart, accepted = true, update = {}, startDuringConfirm;
  ipcMain.handle = (_, fn) => { restart = fn; };
  const event = { sender: { send: (channel, id) => {
    assert.equal(channel, 'render-mode-flush');
    ipcMain.emit('render-mode-flushed', {}, id, true);
    ipcMain.emit('render-mode-flushed', event, id + 'old', true);
    ipcMain.emit('render-mode-flushed', event, id, accepted);
  } } };
  let confirms = 0;
  installRenderModeIpc({
    app: { relaunch: ({ args }) => actions.push(args), quit: () => actions.push('quit') },
    ipcMain, mainWindow: {}, isTrustedMainSender: e => e === event, userDataDir: dir, argv, startupPrefs: {},
    dialog: { showMessageBox: async () => { confirms++; startDuringConfirm?.(); return { response: 1 }; } },
    reportStore: store, storageManager: { isMigrating: () => false },
    hotUpdate: { getPublicState: () => update, isDownloadActive: () => update.active === true },
    isQuitting: () => false,
  });
  assert.match(await restart(event, 'compat'), /战报保存失败/);
  assert.equal((await store.saveRecord(record)).ok, true);
  accepted = false;
  assert.match(await restart(event, 'compat'), /战报保存失败/);
  assert.equal(ipcMain.listenerCount('render-mode-flushed'), 0);
  accepted = true;
  for (const state of [{ status: 'checking' }, { mirrorchyan: { status: 'downloading' } }, { status: 'downloading' }]) {
    const before = confirms;
    update = { ...state, active: true };
    assert.match(await restart(event, 'compat'), /更新/);
    assert.equal(confirms, before);
    update = {};
    startDuringConfirm = () => { update = { ...state, active: true }; };
    assert.match(await restart(event, 'compat'), /更新/);
    assert.equal(confirms, before + 1);
  }
  assert.deepEqual(actions, []);
  assert.deepEqual(readStartupPrefs(dir), {});
  update = {};
  startDuringConfirm = undefined;
  await restart(event, 'compat');
  assert.deepEqual(actions, [['--foo', '--no-sandbox', 'file name'], 'quit']);
});

test('render restart confirms once, waits for reports and refuses migrations, a newly staged UI or disk failure', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-restart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const startupPrefs = { preferSafeGpu: false, preferNoSandbox: true, reason: 'auto-no-sandbox', updatedAt: '2026-12-01' };
  const ipcMain = new (require('node:events').EventEmitter)();
  const event = { sender: { send: (_, id) => ipcMain.emit('render-mode-flushed', event, id, true) } };
  const actions = [];
  let restart, response = 0, migrating = false, reportBusy = false, update = {}, saved = true;
  const gate = Promise.withResolvers();
  const flushing = Promise.withResolvers();
  ipcMain.handle = (key, fn) => { assert.equal(key, 'render-mode-restart'); restart = fn; };
  installRenderModeIpc({
    app: { relaunch: ({ args }) => {
      assert.deepEqual(args, process.argv.slice(1));
      actions.push('relaunch');
    }, quit: () => actions.push('quit') },
    mainWindow: {}, isTrustedMainSender: e => e === event, userDataDir: dir, startupPrefs,
    ipcMain,
    dialog: { showMessageBox: async (_, options) => {
      assert.equal(options.defaultId, options.cancelId);
      actions.push('confirm');
      return { response };
    } },
    reportStore: {
      hasPendingDirectoryTasks: () => reportBusy,
      flush: async () => { actions.push('flush'); flushing.resolve(); await gate.promise; return saved; },
    },
    hotUpdate: { getPublicState: () => update, isDownloadActive: () => update.status === 'downloading' },
    storageManager: { isMigrating: () => migrating }, isQuitting: () => false,
  });
  await assert.rejects(restart({}, 'srgb'), /Forbidden/);
  await assert.rejects(restart(event, '--no-sandbox'), /Forbidden/);
  await restart(event, 'default');
  migrating = true;
  assert.match(await restart(event, 'srgb'), /迁移/);
  migrating = false;
  reportBusy = true;
  assert.match(await restart(event, 'srgb'), /战报/);
  reportBusy = false;
  update = { status: 'downloading' };
  assert.match(await restart(event, 'compat'), /更新/);
  update = {};
  assert.deepEqual(actions, []);
  await restart(event, 'srgb');
  assert.deepEqual(actions, ['confirm']);
  response = 1;
  const pending = restart(event, 'compat');
  await restart(event, 'srgb');
  await flushing.promise;
  assert.deepEqual(actions, ['confirm', 'confirm', 'flush']);
  update = { status: 'checking', stagedUiVersion: 'next' };
  gate.resolve();
  assert.match(await pending, /更新/);
  update = {};
  saved = false;
  assert.match(await restart(event, 'compat'), /战报保存失败/);
  assert.deepEqual(readStartupPrefs(dir), {});
  assert.ok(!actions.includes('relaunch'));
  saved = true;
  await restart(event, 'compat');
  assert.deepEqual(actions.slice(-4), ['confirm', 'flush', 'relaunch', 'quit']);
  assert.deepEqual(readStartupPrefs(dir), { ...startupPrefs, renderMode: 'compat' });
  assert.equal(readRenderMode(startupPrefs), 'default', 'the running process retains its actual mode');
});

test('isSafeGpuMode and applyStartupGpuWorkarounds configure Windows GPU sandbox and safe fallback flags', () => {
  assert.equal(isSafeGpuMode({ argv: ['app.exe'] }), false);
  assert.equal(isSafeGpuMode({ argv: ['app.exe', '--prts-safe-gpu'] }), true);
  assert.equal(isSafeGpuMode({ argv: ['app.exe', '--disable-gpu'] }), true);
  assert.equal(isSafeGpuMode({ argv: ['app.exe'], commandLine: { hasSwitch: (s) => s === 'disable-gpu' } }), true);

  const switchesNormal = [];
  let hwDisabledNormal = false;
  const normalResult = applyStartupGpuWorkarounds({
    platform: 'win32',
    argv: ['app.exe'],
    app: {
      disableHardwareAcceleration: () => { hwDisabledNormal = true; },
      commandLine: {
        hasSwitch: () => false,
        appendSwitch: (s) => switchesNormal.push(s),
      },
    },
  });
  assert.equal(normalResult, false);
  assert.equal(hwDisabledNormal, false);
  assert.deepEqual(switchesNormal, ['disable-gpu-sandbox']);

  const switchesSafe = [];
  let hwDisabledSafe = false;
  const safeResult = applyStartupGpuWorkarounds({
    platform: 'win32',
    argv: ['app.exe', '--prts-safe-gpu'],
    app: {
      disableHardwareAcceleration: () => { hwDisabledSafe = true; },
      commandLine: {
        hasSwitch: () => false,
        appendSwitch: (s) => switchesSafe.push(s),
      },
    },
  });
  assert.equal(safeResult, true);
  assert.equal(hwDisabledSafe, true);
  assert.ok(switchesSafe.includes('disable-gpu'));
  assert.ok(switchesSafe.includes('disable-gpu-sandbox'));
  assert.ok(switchesSafe.includes('no-sandbox'));
});

test('buildSafeGpuRelaunchArgs preserves existing args without duplicating safe GPU switches', () => {
  assert.deepEqual(
    buildSafeGpuRelaunchArgs(['C:\\app.exe', '--foo', '--disable-gpu']),
    ['--foo', '--disable-gpu', '--prts-safe-gpu', '--disable-gpu-sandbox', '--no-sandbox'],
  );
  for (const flag of SAFE_GPU_RELAUNCH_FLAGS) {
    assert.ok(buildSafeGpuRelaunchArgs(['app.exe']).includes(flag));
  }
});

test('buildNormalGpuRelaunchArgs strips all safe GPU flags, appends --prts-normal-gpu once, and round-trips safely with safe fallback', () => {
  assert.deepEqual(
    buildNormalGpuRelaunchArgs([
      'C:\\app.exe',
      '--foo',
      '--prts-safe-gpu',
      '--disable-gpu',
      '--disable-gpu-sandbox',
      '--no-sandbox',
    ]),
    ['--foo', '--prts-normal-gpu'],
  );
  // Idempotent when --prts-normal-gpu is already present
  assert.deepEqual(
    buildNormalGpuRelaunchArgs(['app.exe', '--prts-normal-gpu', '--prts-safe-gpu']),
    ['--prts-normal-gpu'],
  );
  // If normal-gpu relaunch crashes again, buildSafeGpuRelaunchArgs strips --prts-normal-gpu cleanly (zero boot loop)
  const normalArgs = buildNormalGpuRelaunchArgs(['app.exe', '--prts-safe-gpu', '--disable-gpu']);
  assert.equal(isSafeGpuMode({ argv: ['app.exe', ...normalArgs], startupPrefs: { preferSafeGpu: true } }), false);
  const fallbackArgs = buildSafeGpuRelaunchArgs(['app.exe', ...normalArgs]);
  assert.ok(!fallbackArgs.includes('--prts-normal-gpu'));
  assert.ok(fallbackArgs.includes('--prts-safe-gpu'));
  assert.equal(isSafeGpuMode({ argv: ['app.exe', ...fallbackArgs], startupPrefs: { preferSafeGpu: false } }), true);

  // Main + preload wire trusted relaunch-normal-gpu IPC
  const root = path.resolve(__dirname, '..');
  const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
  const preloadSource = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
  assert.ok(mainSource.includes("ipcMain.handle('relaunch-normal-gpu'"));
  assert.ok(mainSource.includes('buildNormalGpuRelaunchArgs'));
  assert.ok(mainSource.includes("logStartup('manual-normal-gpu-relaunch')"));
  assert.ok(preloadSource.includes("relaunchNormalGpu: () => ipcRenderer.invoke('relaunch-normal-gpu')"));
});

test('shouldRelaunchForChildProcessGone allows single GPU recovery relaunch and prevents loops', () => {
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'abnormal-exit', exitCode: -2147483645 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false },
    ),
    true,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'clean-exit', exitCode: 0 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false },
    ),
    true,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'clean-exit', exitCode: 0 },
      { mainWindowShown: true, safeGpuMode: false, hasRelaunched: false, isQuitting: false },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: true, hasRelaunched: false, isQuitting: false },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: true, isQuitting: false },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'Utility', reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForChildProcessGone(
      { type: 'GPU', reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: true },
    ),
    false,
  );
});

test('createStartupLogger records diagnostic events and rotates strictly under 32 KB without throwing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-startup-log-'));
  try {
    const logStartup = createStartupLogger({
      app: {
        getPath: (name) => {
          assert.equal(name, 'userData');
          return tmpDir;
        },
        getVersion: () => '2.0.9',
      },
      product: { id: 'telemetry' },
      safeGpuMode: true,
    });

    assert.equal(logStartup('child-process-gone', { type: 'GPU', reason: 'crashed', exitCode: -2147483645 }), true);
    assert.equal(logStartup('render-process-gone', { reason: 'oom' }), true);
    assert.equal(logStartup('did-fail-load', { errorCode: -2, errorDescription: 'ERR_FAILED' }), true);
    assert.equal(logStartup('tray-init-failed', new Error('tray icon failed')), true);

    const logPath = path.join(tmpDir, 'startup.log');
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 4);
    assert.equal(lines[0].product, 'telemetry');
    assert.equal(lines[0].version, '2.0.9');
    assert.equal(lines[0].safeGpu, true);
    assert.equal(lines[0].type, 'GPU');
    assert.equal(lines[0].exitCode, -2147483645);
    assert.equal(lines[1].reason, 'oom');
    assert.equal(lines[2].errorCode, -2);
    assert.equal(lines[2].errorDescription, 'ERR_FAILED');
    assert.ok(lines[3].stack.includes('tray icon failed'));

    // Rotate over 32 KB limit and verify newest entry survives and size <= MAX_STARTUP_LOG_BYTES
    for (let i = 0; i < 240; i += 1) {
      appendStartupLog(logPath, {
        ts: new Date().toISOString(),
        event: 'burst',
        product: 'stronghold',
        version: '2.0.9',
        safeGpu: false,
        message: `entry-${i}-${'x'.repeat(180)}`,
      });
    }
    const stat = fs.statSync(logPath);
    assert.ok(stat.size <= MAX_STARTUP_LOG_BYTES, `expected <= ${MAX_STARTUP_LOG_BYTES}, got ${stat.size}`);
    const rotatedLines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    const lastEntry = JSON.parse(rotatedLines.at(-1));
    assert.ok(lastEntry.message.startsWith('entry-239-'));
    // Every retained line must remain valid JSON after truncation
    for (const line of rotatedLines) {
      assert.doesNotThrow(() => JSON.parse(line));
    }

    // Never throws when app.getPath fails or target directory is invalid
    const badLogger = createStartupLogger({
      app: { getPath: () => { throw new Error('no userData'); } },
      product: { id: 'stronghold' },
    });
    assert.equal(badLogger('startup'), false);
    const blockedPath = path.join(logPath, 'cannot-be-file');
    assert.equal(appendStartupLog(blockedPath, { event: 'fail' }), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('electron/*.cjs modules pass Node syntax check and main.cjs includes all startup guards', () => {
  const root = path.resolve(__dirname, '..');
  const electronDir = path.join(root, 'electron');
  const cjsFiles = fs.readdirSync(electronDir).filter((f) => f.endsWith('.cjs'));
  assert.ok(cjsFiles.length >= 6);
  for (const file of cjsFiles) {
    execFileSync(process.execPath, ['--check', path.join(electronDir, file)], { stdio: 'pipe' });
  }

  const mainSource = fs.readFileSync(path.join(electronDir, 'main.cjs'), 'utf8');
  assert.ok(mainSource.includes('applyStartupGpuWorkarounds'));
  assert.ok(mainSource.includes('readStartupPrefs'));
  assert.ok(mainSource.includes('writeStartupPrefs'));
  assert.ok(mainSource.includes('resolveRenderProcessGoneAction'));
  assert.ok(mainSource.includes("once('did-finish-load'"));
  assert.ok(mainSource.includes("logStartup('safe-gpu-pref-saved')"));
  assert.ok(mainSource.includes("logStartup('no-sandbox-pref-saved')"));
  assert.ok(mainSource.includes("logStartup('renderer-no-sandbox-relaunch'"));
  assert.ok(mainSource.includes("logStartup('renderer-safe-relaunch'"));
  assert.ok(mainSource.indexOf('desktop.useIsolatedUserData') < mainSource.indexOf('applyStartupGpuWorkarounds('));
  assert.ok(!/\bapp\.relaunch\(\s*\)/.test(mainSource), 'must not call bare app.relaunch() without args');
  assert.ok(!mainSource.includes('显存或系统资源压力'), 'must not show misleading VRAM pressure dialog text');
  assert.ok(mainSource.includes('终端渲染进程意外中断（《明日方舟》运行不受影响）。'));
  assert.ok(mainSource.includes('sandbox: !safeGpuMode && !noSandboxMode'));
  const hudSource = fs.readFileSync(path.join(electronDir, 'hud-overlay.cjs'), 'utf8');
  const gameOverlaySource = fs.readFileSync(path.join(electronDir, 'game-overlay.cjs'), 'utf8');
  assert.ok(hudSource.includes('isNoSandboxMode') && hudSource.includes('sandbox: !safeGpu && !noSandbox'));
  assert.ok(gameOverlaySource.includes('isNoSandboxMode') && gameOverlaySource.includes('sandbox: !safeGpu && !isNoSandboxMode('));
  assert.ok(mainSource.includes("app.on('child-process-gone'"));
  assert.ok(mainSource.includes("mainWindow.webContents.on('did-fail-load'"));
  assert.ok(mainSource.includes('ready-to-show-timeout'));
  assert.ok(mainSource.includes('8000'));
  assert.ok(mainSource.includes("logStartup('tray-init-failed'"));
  assert.ok(mainSource.includes("logStartup('userdata-init-failed'"));
  assert.ok(!mainSource.includes('PRTS Stronghold') && !mainSource.includes('卫戍战报仪'), 'must not hardcode a single product name');
});

test('readStartupPrefs and writeStartupPrefs tolerate missing/corrupt files and persist safe GPU preference', () => {
  assert.deepEqual(readStartupPrefs(''), {});
  assert.equal(writeStartupPrefs('', { preferSafeGpu: true }), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-startup-prefs-'));
  try {
    const nestedDir = path.join(tmpDir, 'nested', 'profile');
    assert.deepEqual(readStartupPrefs(nestedDir), {});

    // Corrupted JSON & non-object JSON fall back cleanly
    fs.mkdirSync(nestedDir, { recursive: true });
    const prefsFile = path.join(nestedDir, 'startup-prefs.json');
    fs.writeFileSync(prefsFile, '{not-valid-json', 'utf8');
    assert.deepEqual(readStartupPrefs(nestedDir), {});
    fs.writeFileSync(prefsFile, '[1, 2, 3]', 'utf8');
    assert.deepEqual(readStartupPrefs(nestedDir), {});

    // Write + read roundtrip creates dir automatically
    const freshDir = path.join(tmpDir, 'auto', 'created');
    assert.equal(
      writeStartupPrefs(freshDir, {
        preferSafeGpu: true,
        reason: 'auto-recovery',
        updatedAt: '2026-11-26T00:00:00.000Z',
      }),
      true,
    );
    assert.deepEqual(readStartupPrefs(freshDir), {
      preferSafeGpu: true,
      reason: 'auto-recovery',
      updatedAt: '2026-11-26T00:00:00.000Z',
    });

    // Clear preference
    assert.equal(writeStartupPrefs(freshDir, { preferSafeGpu: false, reason: 'manual-normal-gpu' }), true);
    const cleared = readStartupPrefs(freshDir);
    assert.equal(cleared.preferSafeGpu, false);
    assert.equal(cleared.reason, 'manual-normal-gpu');
    assert.ok(typeof cleared.updatedAt === 'string' && cleared.updatedAt.length > 0);

    // IO failure returns false without throwing
    const blockedFile = path.join(tmpDir, 'blocked-as-file');
    fs.writeFileSync(blockedFile, 'x', 'utf8');
    assert.equal(writeStartupPrefs(blockedFile, { preferSafeGpu: true }), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isSafeGpuMode honors startupPrefs and --prts-normal-gpu override, and buildSafeGpuRelaunchArgs strips --prts-normal-gpu', () => {
  assert.equal(isSafeGpuMode({ argv: ['app.exe'], startupPrefs: { preferSafeGpu: true } }), true);
  assert.equal(
    isSafeGpuMode({
      argv: ['app.exe', '--prts-normal-gpu', '--prts-safe-gpu', '--disable-gpu'],
      commandLine: { hasSwitch: () => true },
      startupPrefs: { preferSafeGpu: true },
    }),
    false,
  );

  const switchesNormalOverride = [];
  let hwDisabledOverride = false;
  const overrideResult = applyStartupGpuWorkarounds({
    platform: 'win32',
    argv: ['app.exe', '--prts-normal-gpu'],
    startupPrefs: { preferSafeGpu: true },
    app: {
      disableHardwareAcceleration: () => { hwDisabledOverride = true; },
      commandLine: {
        hasSwitch: () => false,
        appendSwitch: (s) => switchesNormalOverride.push(s),
      },
    },
  });
  assert.equal(overrideResult, false);
  assert.equal(hwDisabledOverride, false);
  assert.deepEqual(switchesNormalOverride, ['disable-gpu-sandbox']);

  const switchesPrefSafe = [];
  let hwDisabledPrefSafe = false;
  const prefSafeResult = applyStartupGpuWorkarounds({
    platform: 'win32',
    argv: ['app.exe'],
    startupPrefs: { preferSafeGpu: true },
    app: {
      disableHardwareAcceleration: () => { hwDisabledPrefSafe = true; },
      commandLine: {
        hasSwitch: () => false,
        appendSwitch: (s) => switchesPrefSafe.push(s),
      },
    },
  });
  assert.equal(prefSafeResult, true);
  assert.equal(hwDisabledPrefSafe, true);
  assert.ok(switchesPrefSafe.includes('disable-gpu'));
  assert.ok(switchesPrefSafe.includes('no-sandbox'));

  assert.deepEqual(
    buildSafeGpuRelaunchArgs(['C:\\app.exe', '--prts-normal-gpu', '--foo']),
    ['--foo', '--prts-safe-gpu', '--disable-gpu', '--disable-gpu-sandbox', '--no-sandbox'],
  );
});

test('shouldRelaunchForRenderProcessGone prevents popup loops and allows single in-game reload', () => {
  // Startup crash before main window shown -> immediate safe relaunch
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'crashed', exitCode: -1073741819 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    true,
  );
  // Sandbox launch-failed even if window marked shown -> immediate safe relaunch
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'launch-failed', exitCode: 18 },
      { mainWindowShown: true, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    true,
  );
  // First in-game transient crash -> allow one in-place reload first
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'oom', exitCode: -536870904 },
      { mainWindowShown: true, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    false,
  );
  // Second crash within 60s -> escalate to safe GPU relaunch
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'crashed', exitCode: 1 },
      { mainWindowShown: true, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 1 },
    ),
    true,
  );
  // Guards: clean-exit, missing details, already safeGpuMode, already relaunched, or quitting
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'clean-exit', exitCode: 0 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 2 },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      null,
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: true, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: true, isQuitting: false, rendererRecoverCount: 0 },
    ),
    false,
  );
  assert.equal(
    shouldRelaunchForRenderProcessGone(
      { reason: 'crashed', exitCode: 1 },
      { mainWindowShown: false, safeGpuMode: false, hasRelaunched: false, isQuitting: true, rendererRecoverCount: 0 },
    ),
    false,
  );
});

test('two-tier recovery separates exitCode 18 noSandbox (GPU kept ON) from safeGpu fallback', () => {
  // Tier 1: launch-failed (e.g. Windows SBOX exitCode 18 under admin elevation) -> no-sandbox only, GPU stays ON
  assert.equal(
    resolveRenderProcessGoneAction(
      { reason: 'launch-failed', exitCode: 18 },
      { mainWindowShown: false, safeGpuMode: false, noSandboxMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    'relaunch-no-sandbox',
  );
  // Tier 2 escalation: still launch-failed after already running with noSandboxMode -> escalate to safeGpu
  assert.equal(
    resolveRenderProcessGoneAction(
      { reason: 'launch-failed', exitCode: 18 },
      { mainWindowShown: false, safeGpuMode: false, noSandboxMode: true, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    'relaunch-safe-gpu',
  );
  // Non-launch-failed pre-show crash -> safeGpu directly
  assert.equal(
    resolveRenderProcessGoneAction(
      { reason: 'crashed', exitCode: -1073741819 },
      { mainWindowShown: false, safeGpuMode: false, noSandboxMode: false, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    'relaunch-safe-gpu',
  );
  // Already in safeGpu -> no further relaunch
  assert.equal(
    resolveRenderProcessGoneAction(
      { reason: 'launch-failed', exitCode: 18 },
      { mainWindowShown: false, safeGpuMode: true, noSandboxMode: true, hasRelaunched: false, isQuitting: false, rendererRecoverCount: 0 },
    ),
    'none',
  );

  // noSandboxMode appends no-sandbox without disabling GPU hardware acceleration
  assert.equal(isNoSandboxMode({ argv: ['app.exe'] }), false);
  assert.equal(isNoSandboxMode({ argv: ['app.exe', '--prts-no-sandbox'] }), true);
  assert.equal(isNoSandboxMode({ argv: ['app.exe'], startupPrefs: { preferNoSandbox: true } }), true);
  assert.equal(isNoSandboxMode({ argv: ['app.exe'], commandLine: { hasSwitch: (s) => s === 'no-sandbox' } }), true);

  const switchesNoSandbox = [];
  let hwDisabledNoSandbox = false;
  const noSandboxResult = applyStartupGpuWorkarounds({
    platform: 'win32',
    argv: ['app.exe', '--prts-no-sandbox'],
    startupPrefs: { preferSafeGpu: false, preferNoSandbox: true },
    app: {
      disableHardwareAcceleration: () => { hwDisabledNoSandbox = true; },
      commandLine: {
        hasSwitch: () => false,
        appendSwitch: (s) => switchesNoSandbox.push(s),
      },
    },
  });
  assert.equal(noSandboxResult, false);
  assert.equal(hwDisabledNoSandbox, false);
  assert.ok(switchesNoSandbox.includes('no-sandbox'));
  assert.ok(switchesNoSandbox.includes('disable-gpu-sandbox'));
  assert.ok(!switchesNoSandbox.includes('disable-gpu'));

  // Relaunch arg builders cleanly switch between tiers without contradictions
  const tier1Args = buildNoSandboxRelaunchArgs(['C:\\app.exe', '--foo', '--prts-normal-gpu', '--prts-safe-gpu', '--disable-gpu']);
  assert.deepEqual(tier1Args, ['--foo', '--prts-no-sandbox', '--no-sandbox', '--disable-gpu-sandbox']);
  for (const flag of NO_SANDBOX_RELAUNCH_FLAGS) {
    assert.ok(tier1Args.includes(flag));
  }
  const tier2Args = buildSafeGpuRelaunchArgs(['C:\\app.exe', ...tier1Args]);
  assert.ok(!tier2Args.includes('--prts-no-sandbox'));
  assert.ok(tier2Args.includes('--prts-safe-gpu'));
  assert.ok(tier2Args.includes('--disable-gpu'));

  // Manual recovery preserves noSandbox when requested while clearing safeGpu flags
  const normalKeepNoSandbox = buildNormalGpuRelaunchArgs(
    ['C:\\app.exe', '--foo', '--prts-safe-gpu', '--disable-gpu', '--no-sandbox'],
    { keepNoSandbox: true },
  );
  assert.ok(normalKeepNoSandbox.includes('--prts-normal-gpu'));
  assert.ok(normalKeepNoSandbox.includes('--prts-no-sandbox'));
  assert.ok(normalKeepNoSandbox.includes('--no-sandbox'));
  assert.ok(!normalKeepNoSandbox.includes('--prts-safe-gpu'));
  assert.ok(!normalKeepNoSandbox.includes('--disable-gpu'));

  // startup-prefs & logger persist and record preferNoSandbox independently
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-nosandbox-prefs-'));
  try {
    assert.equal(
      writeStartupPrefs(tmpDir, {
        preferSafeGpu: false,
        preferNoSandbox: true,
        reason: 'auto-no-sandbox',
        updatedAt: '2026-12-12T00:00:00.000Z',
      }),
      true,
    );
    const saved = readStartupPrefs(tmpDir);
    assert.equal(saved.preferSafeGpu, false);
    assert.equal(saved.preferNoSandbox, true);
    assert.equal(saved.reason, 'auto-no-sandbox');

    const logStartup = createStartupLogger({
      app: { getPath: () => tmpDir, getVersion: () => '3.2.5' },
      product: { id: 'stronghold' },
      safeGpuMode: false,
      noSandboxMode: true,
    });
    assert.equal(logStartup('startup'), true);
    const [entry] = fs.readFileSync(path.join(tmpDir, 'startup.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(entry.safeGpu, false);
    assert.equal(entry.noSandbox, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createStartupLogger preserves mainWindowShown and rendererRecoverCount fields', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-startup-fields-'));
  try {
    const logStartup = createStartupLogger({
      app: { getPath: () => tmpDir, getVersion: () => '2.0.1' },
      product: { id: 'stronghold' },
      safeGpuMode: false,
    });
    assert.equal(
      logStartup('renderer-safe-relaunch', {
        reason: 'launch-failed',
        exitCode: 18,
        mainWindowShown: false,
        rendererRecoverCount: 0,
      }),
      true,
    );
    const [entry] = fs.readFileSync(path.join(tmpDir, 'startup.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(entry.mainWindowShown, false);
    assert.equal(entry.rendererRecoverCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NSIS reads Unicode picker output and gives saved pointers priority over a sibling profile', () => {
  const nsh = fs.readFileSync(path.join(__dirname, '../scripts/windows-startup.nsh'), 'utf8');
  assert.match(nsh, /FileWriteWord \$2 0xFEFF\s+FileWriteUTF16LE \$2 "\[storage\]/);
  assert.doesNotMatch(nsh, /WriteINIStr/);
  assert.match(nsh, /!define PRTS_PORTABLE_INI_NAME "prts-portable\.ini"/);
  const packager = fs.readFileSync(path.join(__dirname, '../scripts/package-windows.cjs'), 'utf8');
  assert.match(packager, /testBuild \? 'prts-portable-test\.ini' : 'prts-portable\.ini'/);
  assert.match(nsh, /FileReadWord \$2 \$0[\s\S]+?FileSeek \$2 0 SET[\s\S]+?FileReadUTF16LE \$2 \$prtsDataRoot/);
  const order = [
    'ReadINIStr $prtsDataRoot "$EXEDIR\\${PRTS_PORTABLE_INI_NAME}"',
    'ReadINIStr $prtsDataRoot "$prtsPointerIni"',
    '${FileExists} "$prtsDataRoot\\*.*"',
    'StrCpy $prtsPickReason "missing"',
    'IfFileExists "$EXEDIR\\PRTS-Data\\${PRTS_PRODUCT_KEY}\\profile\\*.*"',
    'ReadEnvStr $3 "SystemDrive"',
    '--pick-storage',
  ];
  let offset = -1;
  for (const statement of order) {
    const index = nsh.indexOf(statement);
    assert.ok(index > offset, statement);
    offset = index;
  }
});

test('cleanup batch preserves pointers in mode 2 and removes them with reports in mode 3', () => {
  const bytes = fs.readFileSync(path.join(__dirname, '../scripts/PRTS-C盘残留与卸载清理.bat'));
  assert.ok(bytes.every(b => b < 128));
  const bat = bytes.toString('ascii');
  assert.doesNotMatch(bat, /(?<!\r)\n|\r(?!\n)/);
  const lines = bat.trimEnd().split('\r\n');
  assert.ok(lines.slice(0, -1).every(line => line.length < 8191));
  const script = Buffer.from(lines.at(-1), 'base64').toString('utf16le');
  assert.match(script, /'2' \{ @\('cache', 'profile'\) \}/);
  assert.match(script, /'3' \{ @\('cache', 'profile', 'pointer', 'reports'\) \}/);
});

test('NSIS portable startup script retries once in safe GPU mode, preserves splash, and alerts on failure', () => {
  const root = path.resolve(__dirname, '..');
  const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil.js');
  const stock = fs.readFileSync(path.join(nsis.nsisTemplatesDir, 'portable.nsi'), 'utf8');
  const patched = patchPortableNsiTemplate(stock);

  assert.ok(patched.includes('StrCpy $prtsSawWindow "0"'));
  assert.ok(patched.includes('StrCpy $prtsRetriedSafe "0"'));

  const startupNsh = fs.readFileSync(path.join(root, 'scripts', 'windows-startup.nsh'), 'utf8');
  assert.ok(startupNsh.includes('Var prtsSawWindow'));
  assert.ok(startupNsh.includes('Var prtsRetriedSafe'));
  assert.ok(startupNsh.includes('StrCpy $prtsSawWindow "1"'));
  assert.ok(startupNsh.includes('--prts-safe-gpu --disable-gpu --disable-gpu-sandbox --no-sandbox'));
  assert.ok(startupNsh.includes('Push $0') && startupNsh.includes('Pop $0'));
  assert.ok(startupNsh.includes('退出码：$0'));
  assert.ok(startupNsh.includes('ToDesk'));
  assert.ok(startupNsh.includes('startup.log'));
  assert.ok(startupNsh.includes('Delete "$INSTDIR\\.prts-ready"'));
});

test('NSIS portable startup script captures CreateProcessW error code, retries transient AV locks, elevates on 740, and triages blocks', () => {
  const root = path.resolve(__dirname, '..');
  const startupNsh = fs.readFileSync(path.join(root, 'scripts', 'windows-startup.nsh'), 'utf8');

  // 1. Required state variables & zero single-product hardcoding
  for (const decl of ['Var prtsLaunchErr', 'Var prtsLaunchArgs', 'Var prtsLaunchTry']) {
    assert.ok(startupNsh.includes(decl), `missing ${decl}`);
  }
  assert.ok(!startupNsh.includes('PRTS Stronghold') && !startupNsh.includes('卫戍战报仪'), 'must not hardcode a single product name');

  // 2. CreateProcessW uses ?e and immediately pops GetLastError into $prtsLaunchErr with no intervening Win32 call
  assert.match(
    startupNsh,
    /System::Call\s+'kernel32::CreateProcessW\([^']+\)i\.R4\s+\?e'\r?\n\s*Pop\s+\$prtsLaunchErr/,
  );

  // 3. Transient AV scan/lock backoff retry loop for errors 32, 33, 5 with Sleep 750
  assert.match(
    startupNsh,
    /prts_launch_attempt:[\s\S]+?StrCpy\s+\$prtsLaunchTry\s+"0"[\s\S]+?prts_launch_retry:[\s\S]+?Call\s+PrtsLaunchProcess[\s\S]+?\$\{AndIf\}\s+\$prtsLaunchTry\s+<\s+4[\s\S]+?\$prtsLaunchErr\s+==\s+32[\s\S]+?\$prtsLaunchErr\s+==\s+33[\s\S]+?\$prtsLaunchErr\s+==\s+5[\s\S]+?IntOp\s+\$prtsLaunchTry\s+\$prtsLaunchTry\s+\+\s+1[\s\S]+?Sleep\s+750[\s\S]+?Goto\s+prts_launch_retry/,
  );

  // 4. PrtsPruneOldCache checks exclusive file lock BEFORE RMDir /r so running sibling versions never lose icudtl.dat/resources.pak,
  //    and prompts cleanly to switch from an older running build to the newly launched version.
  assert.ok(startupNsh.includes('Function PrtsIsFileLocked') && startupNsh.includes('CreateFileW(w r3,i 0x40000000,i 0,p 0,i 3,i 0x80,p 0)'));
  assert.match(
    startupNsh,
    /Function\s+PrtsPruneOldCache[\s\S]+?Call\s+PrtsIsFileLocked[\s\S]+?StrCpy\s+\$prtsOldRunning\s+"1"[\s\S]+?RMDir\s+\/r\s+"\$prtsCacheRoot\\\$1"/,
  );
  assert.ok(startupNsh.includes('是否立即关闭旧版并启动当前新版本'), 'prompts user to switch cleanly when an older version is still open');
  assert.ok(startupNsh.includes('icudtl.dat') && startupNsh.includes('v8_context_snapshot.bin') && startupNsh.includes('resources.pak'), 'verifies core Chromium runtime files on fast-path cache hit');

  // 4. PrtsShellExecuteElevated allocates persistent UTF-16LE buffers for 32-bit 60-byte SHELLEXECUTEINFOW and frees all allocations
  const elevatedMatch = startupNsh.match(/Function\s+PrtsShellExecuteElevated[\s\S]+?FunctionEnd/);
  assert.ok(elevatedMatch, 'missing PrtsShellExecuteElevated');
  const elevatedBody = elevatedMatch[0];
  assert.match(elevatedBody, /Push\s+\$0[\s\S]+?Push\s+\$1[\s\S]+?Push\s+\$2[\s\S]+?Push\s+\$3[\s\S]+?Push\s+\$4[\s\S]+?Push\s+\$5[\s\S]+?Push\s+\$6/);
  assert.match(elevatedBody, /Pop\s+\$6[\s\S]+?Pop\s+\$5[\s\S]+?Pop\s+\$4[\s\S]+?Pop\s+\$3[\s\S]+?Pop\s+\$2[\s\S]+?Pop\s+\$1[\s\S]+?Pop\s+\$0/);
  assert.ok(elevatedBody.includes(`System::Call '*(&w16 "runas")p.r3'`));
  assert.ok(elevatedBody.includes(`System::Call '*(&w1024 r0)p.r4'`));
  assert.ok(elevatedBody.includes(`System::Call '*(&w1024 r1)p.r5'`));
  assert.ok(elevatedBody.includes(`System::Call '*(&w1024 r2)p.r6'`));
  assert.ok(elevatedBody.includes(`System::Call '*(i 60,i 64,p 0,p r3,p r4,p r5,p r6,i 1,p 0,p 0,p 0,p 0,i 0,p 0,p 0)p.R2'`));
  const structFields = elevatedBody.match(/System::Call\s+'\*\(([^)]+)\)p\.R2'/);
  assert.ok(structFields, 'missing SHELLEXECUTEINFOW struct allocation');
  const fieldList = structFields[1].split(',').map((s) => s.trim());
  assert.equal(fieldList.length, 15, '32-bit SHELLEXECUTEINFOW must have exactly 15 4-byte fields (60 bytes)');
  assert.ok(fieldList.every((field) => !/^w(?:\s|["']|$)/.test(field)), 'SHELLEXECUTEINFOW must not use inline temporary w pointers');
  const readbackFields = elevatedBody.match(/System::Call\s+'\*\$R2\(([^)]+)\)'/);
  assert.ok(readbackFields, 'missing SHELLEXECUTEINFOW hProcess readback');
  assert.equal(readbackFields[1].split(',').length, 15, 'SHELLEXECUTEINFOW readback must match all 15 fields');
  assert.match(readbackFields[1], /p\s+\.R5$/);
  assert.match(elevatedBody, /System::Call\s+'shell32::ShellExecuteExW\(p R2\)i\.R4\s+\?e'\r?\n\s*Pop\s+\$prtsLaunchErr/);
  assert.match(elevatedBody, /System::Call\s+'kernel32::GetProcessId\(p R5\)i\.R7'/);
  for (const reg of ['$R2', '$3', '$4', '$5', '$6']) {
    assert.ok(elevatedBody.includes(`System::Free ${reg}`), `missing System::Free ${reg}`);
  }
  assert.doesNotMatch(elevatedBody, /System::Free\s+\$r[3-6]/, 'System::Free must reference $3..$6, not case-insensitive $r3..$r6 ($R3..$R6)');

  // Invoked when CreateProcessW returns 740, with $prtsLaunchArgs populated in both normal and safe-GPU paths
  assert.match(startupNsh, /StrCpy\s+\$prtsLaunchArgs\s+"\$R0"/);
  assert.match(startupNsh, /StrCpy\s+\$prtsLaunchArgs\s+'--prts-safe-gpu --disable-gpu --disable-gpu-sandbox --no-sandbox \$R0'/);
  assert.match(
    startupNsh,
    /\$\{If\}\s+\$R5\s+==\s+0\r?\n\s*\$\{AndIf\}\s+\$prtsLaunchErr\s+==\s+740[\s\S]+?Call\s+PrtsShellExecuteElevated/,
  );

  // 5. Preserve .prts-ready when UAC elevation was needed/cancelled (740 / 1223)
  assert.match(
    startupNsh,
    /\$\{If\}\s+\$prtsLaunchErr\s+!=\s+740\r?\n\s*\$\{AndIf\}\s+\$prtsLaunchErr\s+!=\s+1223\r?\n\s*\$\{AndIf\}\s+\$prtsCacheRoot\s+!=\s+""\r?\n\s*Delete\s+"\$INSTDIR\\\.prts-ready"/,
  );

  // 6. Triage dialogs cover quarantine check, 4551 Smart App Control, 740/1223 UAC, 225/226 AV block, and fallback with $prtsLaunchErr
  assert.match(startupNsh, /\$\{IfNot\}\s+\$\{FileExists\}\s+"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"[\s\S]+?保护历史记录[\s\S]+?\$prtsLaunchErr[\s\S]+?\$INSTDIR/);
  assert.match(startupNsh, /\$prtsLaunchErr\s+==\s+4551[\s\S]+?智能应用控制[\s\S]+?4551/);
  assert.match(startupNsh, /\$prtsLaunchErr\s+==\s+740\r?\n\s*\$\{OrIf\}\s+\$prtsLaunchErr\s+==\s+1223[\s\S]+?管理员权限[\s\S]+?UAC[\s\S]+?\$prtsLaunchErr/);
  assert.match(startupNsh, /\$prtsLaunchErr\s+==\s+225\r?\n\s*\$\{OrIf\}\s+\$prtsLaunchErr\s+==\s+226[\s\S]+?实时防护[\s\S]+?保护历史记录[\s\S]+?\$prtsLaunchErr/);
  assert.match(startupNsh, /\$\{Else\}\r?\n\s*MessageBox\s+MB_OK\|MB_ICONSTOP\s+"无法启动主程序（Windows 错误码：\$prtsLaunchErr）[\s\S]+?\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}/);
});

test('NSIS old-version switch verifies Win32 process exit (never aborts on transient AV/kernel file lock) and suppresses old safe-GPU relaunch', () => {
  const root = path.resolve(__dirname, '..');
  const startupNsh = fs.readFileSync(path.join(root, 'scripts', 'windows-startup.nsh'), 'utf8');
  const pkgWinSource = fs.readFileSync(path.join(root, 'scripts', 'package-windows.cjs'), 'utf8');
  const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil.js');
  const stock = fs.readFileSync(path.join(nsis.nsisTemplatesDir, 'portable.nsi'), 'utf8');
  const patched = patchPortableNsiTemplate(stock);

  // 1. Initializes $prtsSwitchEvent in .onInit and passes PRTS_WORKER_FILENAME per product
  assert.ok(patched.includes('StrCpy $prtsSwitchEvent 0'), '.onInit must initialize $prtsSwitchEvent');
  assert.ok(pkgWinSource.includes('!define PRTS_WORKER_FILENAME'), 'package-windows.cjs must define PRTS_WORKER_FILENAME');
  assert.ok(startupNsh.includes('Var prtsSwitchEvent'));
  assert.ok(startupNsh.includes('!define PRTS_WORKER_FILENAME ""'));

  // 2. Uses 32-bit PROCESSENTRY32W (556 bytes) Toolhelp snapshot for process detection & direct termination fallback
  const procCheckMatch = startupNsh.match(/Function\s+PrtsIsProcessRunning[\s\S]+?FunctionEnd/);
  assert.ok(procCheckMatch, 'missing PrtsIsProcessRunning');
  assert.ok(procCheckMatch[0].includes('CreateToolhelp32Snapshot(i 2,i 0)'));
  assert.ok(procCheckMatch[0].includes('*(i 556,i 0,i 0,p 0,i 0,i 0,i 0,i 0,i 0,&w260 "")p.r1'));
  assert.ok(procCheckMatch[0].includes('Process32FirstW(p r0,p r1)'));
  assert.ok(procCheckMatch[0].includes('Process32NextW(p r0,p r1)'));
  assert.ok(procCheckMatch[0].includes('System::Free $1'));
  assert.doesNotMatch(procCheckMatch[0], /System::Free\s+\$r1/i);

  const termMatch = startupNsh.match(/Function\s+PrtsTerminateProcessByName[\s\S]+?FunctionEnd/);
  assert.ok(termMatch, 'missing PrtsTerminateProcessByName');
  assert.ok(termMatch[0].includes('GetCurrentProcessId'));
  assert.ok(termMatch[0].includes('OpenProcess(i 1,i 0,i r6)'));
  assert.ok(termMatch[0].includes('TerminateProcess(p r7,i 1)'));
  assert.ok(termMatch[0].includes('System::Free $1'));

  // 3. Old-version detection gates on actual running process AND confirms $INSTDIR binary is not already running (preserving same-version second-instance)
  assert.match(
    startupNsh,
    /Call\s+PrtsPruneOldCache\r?\n\s*StrCpy\s+\$3\s+"\$\{APP_EXECUTABLE_FILENAME\}"\r?\n\s*Call\s+PrtsIsProcessRunning[\s\S]+?StrCpy\s+\$3\s+"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"\r?\n\s*Call\s+PrtsIsFileLocked[\s\S]+?StrCpy\s+\$prtsOldRunning\s+"1"[\s\S]+?StrCpy\s+\$prtsOldRunning\s+"0"/,
  );

  // 4. Switch sequence polls PrtsWaitProcessExit (NOT file-lock) before error-abort; PrtsWaitSiblingUnlocked only runs AFTER the failure guard (best-effort)
  const switchBlock = startupNsh.match(/prts_switch_new_ver:[\s\S]+?Call\s+PrtsShowSplash/);
  assert.ok(switchBlock, 'missing prts_switch_new_ver block');
  const body = switchBlock[0];
  const abortIdx = body.indexOf('无法自动关闭正在运行的旧版程序');
  const waitSiblingIdx = body.indexOf('Call PrtsWaitSiblingUnlocked');
  assert.ok(abortIdx > 0, 'missing abort dialog');
  assert.ok(waitSiblingIdx > abortIdx, 'PrtsWaitSiblingUnlocked must only run AFTER the process-exit failure guard so transient AV/kernel locks never trigger false abort');
  assert.ok(body.slice(0, abortIdx).includes('Call PrtsSetSwitchEvent'));
  assert.ok(body.slice(0, abortIdx).includes('Call PrtsWaitProcessExit'));
  assert.ok(body.slice(0, abortIdx).includes('Call PrtsTerminateProcessByName'));
  assert.ok(body.slice(0, abortIdx).includes('Call PrtsTaskkillElevated'));
  assert.ok(body.slice(abortIdx).includes('${PRTS_WORKER_FILENAME}'), 'cleans up lingering sidecar worker after old app closes');
  assert.ok(body.slice(abortIdx).includes('Call PrtsClearSwitchEvent'));

  // 5. PrtsRunApp checks PrtsIsSwitchingNow before safe-GPU auto-retry so a killed old build never relaunches in safe-GPU mode
  const runAppMatch = startupNsh.match(/Function\s+PrtsRunApp[\s\S]+?FunctionEnd/);
  assert.ok(runAppMatch, 'missing PrtsRunApp');
  const switchCheckIdx = runAppMatch[0].indexOf('Call PrtsIsSwitchingNow');
  const safeRetryIdx = runAppMatch[0].indexOf('StrCpy $prtsRetriedSafe "1"');
  assert.ok(switchCheckIdx > 0 && switchCheckIdx < safeRetryIdx, 'PrtsRunApp must check PrtsIsSwitchingNow before safe-GPU auto-retry');
});

test('old WebView can load indexed catalogs before the entry module, without replacing native methods', () => {
  const vm = require('node:vm');
  const startup = fs.readFileSync(path.join(__dirname, '../public/js/startup.js'), 'utf8');
  const card = {};
  const env = vm.createContext({
    URLSearchParams, location: { search: '?mobile=1' }, window: {},
    document: { documentElement: { dataset: {} }, querySelector: () => card, addEventListener: (_, fn) => fn() },
  });
  const run = code => vm.runInContext(code, env);
  run('const originalAt = Array.prototype.at, originalOwn = Object.hasOwn;');
  run(startup);
  assert.ok(run('Array.prototype.at === originalAt && Object.hasOwn === originalOwn'));
  run('delete Array.prototype.at; delete Object.hasOwn; delete String.prototype.replaceAll;');
  run(startup);
  assert.ok(run('Object.hasOwn({value: 0}, "value") && !Object.hasOwn({}, "toString") && !Object.hasOwn(Object.create(null), "x")'));
  assert.ok(run('[1, 2].at(-1) === 2 && [1, 2].at(0.9) === 1 && [].at(-1) === undefined && [1].at(-2) === undefined'));
  assert.equal(run('Object.prototype.propertyIsEnumerable.call(Array.prototype, "at")'), false);
  assert.match(card.textContent, /WebView/);
});
