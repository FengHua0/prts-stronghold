// 青逝痕 Tenkinoko 制作
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildMigrationScript,
  buildUninstallCleanupScript,
  discoverCDriveResidues,
  discoverCDriveResiduesAsync,
  installStorageManager,
  isSameOrSubPath,
  isSystemDrivePath,
  measureDirBytesAsync,
  readPointerIni,
  recommendNonSystemRoot,
  resolveBootstrapStorage,
  validateMigrationTarget,
  writePointerIni,
} = require('../electron/storage-manager.cjs');

test('Windows test builds have independent profiles, native caches, reports and pointers', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-test-build-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: tmp, PRTS_DATA_ROOT: path.join(tmp, 'PRTS-Data') };
  for (const id of ['stronghold', 'telemetry']) {
    const options = { platform: 'win32', env, portableDir: tmp };
    const stable = resolveBootstrapStorage({ ...options, product: { id } });
    const trial = resolveBootstrapStorage({ ...options, product: { id, desktop: { testBuild: true } } });
    assert.equal(trial.productKey, id + '-test');
    for (const key of ['profileDir', 'runtimeCacheDir', 'defaultReportDir', 'pointerFile', 'portableIni']) {
      assert.notEqual(trial[key], stable[key], key);
    }
    assert.equal(path.basename(trial.portableIni), 'prts-portable-test.ini');
  }
});

test('test build refuses migration and residue cleanup even for trusted IPC senders', async () => {
  const handles = new Map();
  const mgr = installStorageManager({
    bootstrap: { productKey: 'stronghold-test' },
    product: { id: 'stronghold', desktop: { testBuild: true } },
    ipcMain: { handle: (name, fn) => handles.set(name, fn) },
    isTrustedSender: () => true,
    dialog: { showOpenDialog: () => assert.fail('unexpected directory picker') },
  });
  try {
    for (const name of ['storage-choose-root', 'storage-migrate-root', 'storage-clean-c-residues']) {
      const result = await handles.get(name)({}, { uninstallAll: true, includeReports: true });
      assert.equal(result.ok, false, name);
      assert.match(result.error, /测试版使用独立数据目录/);
      if (name === 'storage-choose-root') assert.equal(result.canceled, true);
    }
  } finally { mgr.dispose(); }
});

test('pointer INI writes UTF-16LE with BOM and reads UTF-16BE and legacy UTF-8', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-storage-ini-'));
  try {
    const ini = path.join(tmp, 'sub', 'storage-root.ini');
    const target = path.join(tmp, "卫戍 协议 O'Brien");
    writePointerIni(ini, target);
    const content = `[storage]\r\ndataRoot=${target}\r\n`;
    const littleEndian = Buffer.from('\uFEFF' + content, 'utf16le');
    assert.deepEqual(fs.readFileSync(ini), littleEndian);
    assert.equal(readPointerIni(ini), target);
    for (const legacy of [littleEndian.swap16(), Buffer.from(content), Buffer.from('\uFEFF' + content)]) {
      fs.writeFileSync(ini, legacy);
      assert.equal(readPointerIni(ini), target);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Win32 GetPrivateProfileStringW reads the same Unicode path as Node', { skip: process.platform !== 'win32' }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-win32-ini-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ini = path.join(tmp, 'storage-root.ini');
  const target = path.join(tmp, "卫戍 协议 O'Brien");
  writePointerIni(ini, target);
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -Name Profile -Namespace Win32 -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling=true)]
public static extern uint GetPrivateProfileStringW(string section, string key, string fallback, System.Text.StringBuilder value, uint size, string file);
'@
$value = New-Object Text.StringBuilder 32768
$null = [Win32.Profile]::GetPrivateProfileStringW('storage', 'dataRoot', '', $value, $value.Capacity, $env:PRTS_TEST_INI)
[Console]::Write([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($value.ToString())))
`;
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, PRTS_TEST_INI: ini }, encoding: 'ascii', windowsHide: true,
  });
  assert.equal(Buffer.from(result, 'base64').toString('utf16le'), target);
});

test('storage-open-dir opens only existing directories for trusted senders', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-open-dir-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const handles = new Map();
  const opened = [];
  installStorageManager({
    bootstrap: { productKey: 'stronghold', dataRoot: tmp },
    ipcMain: { handle: (name, fn) => handles.set(name, fn) },
    isTrustedSender: event => event.trusted,
    shell: { openPath: async dir => { opened.push(dir); return ''; } },
  });
  const open = handles.get('storage-open-dir');
  for (const file of ['report.json', 'worker.exe']) {
    const target = path.join(tmp, file);
    fs.writeFileSync(target, '');
    assert.equal(await open({ trusted: true }, target), false);
  }
  assert.equal(await open({ trusted: true }, path.join(tmp, 'missing')), false);
  assert.equal(await open({ trusted: false }, tmp), false);
  assert.equal(await open({ trusted: true }, tmp), true);
  assert.deepEqual(opened, [tmp]);
});

test('resolveBootstrapStorage auto-places next to EXE on non-C drive and preserves pointer across updates', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-storage-boot-'));
  try {
    const fakeLocalAppData = path.join(tmp, 'local');
    const fakeNonCExeDir = path.join(tmp, 'non-c-drive');
    fs.mkdirSync(fakeNonCExeDir, { recursive: true });

    const setPaths = {};
    const switches = [];
    const fakeApp = {
      setPath: (k, v) => { setPaths[k] = v; },
      getPath: (k) => path.join(tmp, k),
      commandLine: { appendSwitch: (k, v) => switches.push([k, v]) },
    };
    const product = { id: 'stronghold', mode: 'stronghold', desktop: { appId: 'com.test', useIsolatedUserData: false } };

    // Use synthetic SystemDrive="Z:" so tmp (on C:) behaves as a non-system drive
    const env = { LOCALAPPDATA: fakeLocalAppData, SystemDrive: 'Z:' };
    const boot1 = resolveBootstrapStorage({
      product,
      app: fakeApp,
      env,
      portableDir: fakeNonCExeDir,
      platform: 'win32',
    });

    assert.equal(boot1.source, 'auto-exedir');
    assert.equal(boot1.dataRoot, path.join(fakeNonCExeDir, 'PRTS-Data'));
    assert.equal(setPaths.userData, path.join(fakeNonCExeDir, 'PRTS-Data', 'stronghold', 'profile'));
    assert.ok(fs.existsSync(boot1.pointerFile));
    assert.ok(fs.existsSync(path.join(fakeNonCExeDir, 'prts-portable.ini')));
    assert.ok(switches.some(([k]) => k === 'disk-cache-size'));

    // Next update EXE placed in a different directory still inherits the saved pointer!
    const otherDir = path.join(tmp, 'new-version-folder');
    fs.mkdirSync(otherDir, { recursive: true });
    const boot2 = resolveBootstrapStorage({
      product,
      app: fakeApp,
      env,
      portableDir: otherDir,
      platform: 'win32',
    });
    assert.equal(boot2.source, 'pointer-ini');
    assert.equal(boot2.dataRoot, path.join(fakeNonCExeDir, 'PRTS-Data'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateMigrationTarget rejects drive roots, system paths, recursive child dirs, and warns on C:/OneDrive', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-storage-val-'));
  try {
    const current = path.join(tmp, 'current');
    const nested = path.join(current, 'nested');
    const clean = path.join(tmp, 'OneDrive', 'PRTS-Data');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(clean, { recursive: true });

    assert.equal(validateMigrationTarget({ currentRoot: current, targetDir: 'D:\\' }).ok, false);
    assert.equal(validateMigrationTarget({ currentRoot: current, targetDir: 'C:\\Windows\\PRTS', env: { SystemDrive: 'C:' } }).ok, false);
    assert.equal(validateMigrationTarget({ currentRoot: current, targetDir: current }).ok, false);
    assert.equal(validateMigrationTarget({ currentRoot: current, targetDir: nested }).ok, false);

    const okRes = validateMigrationTarget({
      currentRoot: current,
      targetDir: clean,
      requiredBytes: 1024,
      env: { SystemDrive: 'Z:' },
    });
    assert.equal(okRes.ok, true);
    assert.match(okRes.warning, /OneDrive/);
    assert.equal(isSameOrSubPath(nested, current), true);
    assert.equal(isSystemDrivePath('C:\\Users\\test', { SystemDrive: 'C:' }), true);
    assert.equal(isSystemDrivePath('D:\\PRTS-Data', { SystemDrive: 'C:' }), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverCDriveResidues distinguishes active vs cleanable directories and scripts escape paths safely', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-storage-clean-'));
  try {
    const fakeLocal = path.join(tmp, 'Local');
    const fakeRoaming = path.join(tmp, 'Roaming');
    const fakeTemp = path.join(tmp, 'Temp');
    const fullCache = path.join(fakeLocal, 'PRTS-Cache', 'PRTS Stronghold');
    const liteCache = path.join(fakeLocal, 'PRTS-Cache', 'PRTS Stronghold Lite');
    fs.mkdirSync(fullCache, { recursive: true });
    fs.mkdirSync(liteCache, { recursive: true });
    fs.writeFileSync(path.join(fullCache, 'bin.dat'), Buffer.alloc(1024));
    fs.writeFileSync(path.join(liteCache, 'bin.dat'), Buffer.alloc(2048));

    const sysDrive = path.parse(tmp).root.replace(/\\+$/, '');
    const items = discoverCDriveResidues({
      env: { LOCALAPPDATA: fakeLocal, APPDATA: fakeRoaming, TEMP: fakeTemp, SystemDrive: sysDrive },
      activeRuntimeCacheDir: fullCache,
      execPath: path.join(fullCache, 'app.exe'),
    });
    const fullItem = items.find((i) => i.id === 'prts-cache-full');
    const liteItem = items.find((i) => i.id === 'prts-cache-lite');
    assert.ok(fullItem);
    assert.ok(liteItem);
    assert.equal(fullItem.isActive, true);
    assert.equal(fullItem.canCleanNow, false);
    assert.equal(liteItem.isActive, false);
    assert.equal(liteItem.canCleanNow, true);
    assert.equal(liteItem.bytes, 2048);

    const migScript = buildMigrationScript({
      waitPid: 1234,
      oldProfileDir: "C:\\Users\\a'b\\AppData",
      newProfileDir: 'D:\\PRTS-Data\\stronghold\\profile',
      oldReportsDir: '',
      newReportsDir: '',
      includeReports: false,
      oldRuntimeCacheDir: fullCache,
      pointerFile: path.join(fakeLocal, 'PRTS-Stronghold', 'storage-root.ini'),
      portableIni: path.join(tmp, 'prts-portable.ini'),
      newDataRoot: 'D:\\PRTS-Data',
      relaunchExe: 'D:\\PRTS.exe',
      relaunchArgs: [],
    });
    assert.match(migScript, /a''b/);
    assert.match(migScript, /robocopy/);
    assert.match(migScript, /"PRTS-Worker","Telemetry-Worker"/);
    assert.equal(migScript.split('System.Text.UnicodeEncoding($false, $true)').length - 1, 2);
    assert.match(migScript, /for \(\$i = 0; \$i -lt 5; \$i\+\+\)[\s\S]+?Remove-Item -LiteralPath \$dir[\s\S]+?Start-Sleep -Milliseconds 300/);
    assert.match(migScript, /RemoveOldDir 'C:\\Users\\a''b\\AppData'/);
    assert.ok(migScript.includes(`RemoveOldDir '${fullCache.replaceAll("'", "''")}'`));

    const uninstallScript = buildUninstallCleanupScript({ waitPid: 1234, pathsToDelete: [fullCache, liteCache], productTitle: "测试 O'Brien" });
    assert.match(uninstallScript, /"Telemetry-Worker".*Stop-Process/);
    assert.ok(uninstallScript.includes("'测试 O''Brien 清理完成'"));

    const rec = recommendNonSystemRoot({ env: { SystemDrive: 'C:' }, platform: 'win32' });
    if (rec) {
      assert.ok(!/^C:/i.test(rec.drive));
      assert.match(rec.path, /PRTS-Stronghold-Data$/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('storage-manager async overview, cache clear, and dispose clean all IPC handlers', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-storage-async-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cacheDir = path.join(tmp, 'Cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'a.bin'), Buffer.alloc(4096));
  assert.equal(await measureDirBytesAsync(cacheDir), 4096);

  const handles = new Map();
  const mgr = installStorageManager({
    app: { getPath: () => tmp },
    bootstrap: { productKey: 'stronghold', dataRoot: tmp, defaultReportDir: path.join(tmp, 'reports') },
    ipcMain: {
      handle: (name, fn) => handles.set(name, fn),
      removeHandler: (name) => handles.delete(name),
    },
    isTrustedSender: (event) => Boolean(event?.trusted),
    session: {
      defaultSession: {
        clearCache: async () => {
          fs.rmSync(path.join(cacheDir, 'a.bin'), { force: true });
        },
        clearCodeCaches: async () => {},
      },
    },
  });
  assert.equal(handles.size, 6);
  const overview = await handles.get('storage-get-overview')({ trusted: true });
  assert.equal(overview.sizes.browserCacheBytes, 4096);
  const cleared = await handles.get('storage-clear-cache')({ trusted: true });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.freedBytes, 4096);
  assert.equal(cleared.overview.sizes.browserCacheBytes, 0);
  const migrate = handles.get('storage-migrate-root');
  const invalid = migrate({ trusted: true }, { targetDir: tmp });
  assert.equal(mgr.isMigrating(), true);
  assert.match((await migrate({ trusted: true }, { targetDir: tmp })).error, /正在迁移/);
  assert.equal((await invalid).ok, false);
  assert.equal(mgr.isMigrating(), false);
  mgr.dispose();
  assert.equal(handles.size, 0);
});
