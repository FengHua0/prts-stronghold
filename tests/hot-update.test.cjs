const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const {
  buildNoSandboxRelaunchArgs, buildSafeGpuRelaunchArgs, isNoSandboxMode, isSafeGpuMode, resolveRenderProcessGoneAction,
} = require('../electron/startup-guard.cjs');
const {
  buildCanonicalSignPayload, compareVersions, createHotUpdateManager, extractSafeZip, isAllowedUpdateUrl,
  resolveActiveUiRoot, verifyEd25519Payload,
} = require('../electron/hot-update.cjs');
const { createZipBuffer } = require('../scripts/build-hot-patch.cjs');
const {
  validateOssObjectKey,
  buildOssAuthHeader,
  uploadPatchToOss,
} = require('../scripts/upload-oss-patch.cjs');

const keys = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const productId = 'telemetry';
const nativeVersion = '2.1.0';
const origin = 'https://api.arknightsprts.ggff.net';

function workspace(t) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hot-update-'));
  t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
  const root = path.join(userDataDir, 'hot-update');
  const slots = path.join(root, 'slots');
  const stateFile = path.join(root, 'state.json');
  const builtinDistDir = path.join(userDataDir, 'dist');
  fs.mkdirSync(slots, { recursive: true });
  function makeSlot(version, id = productId, slotNativeVersion = nativeVersion) {
    const slotDir = path.join(slots, `ui-${version}`);
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, 'index.html'), '<h1>UI patch</h1>');
    fs.writeFileSync(path.join(slotDir, 'product.json'), JSON.stringify({ id }));
    return { slotDir, version, nativeVersion: slotNativeVersion, failures: 0 };
  }
  return {
    userDataDir, builtinDistDir, makeSlot, slots, root, stateFile,
    getSaved: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
    writeSaved: (state) => fs.writeFileSync(stateFile, JSON.stringify(state)),
  };
}

function signEntry(kind, version, bytes, product = productId) {
  const entry = {
    kind, version, product, minNativeVersion: nativeVersion,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
    url: `${origin}/${kind}/${version}`,
  };
  const payload = buildCanonicalSignPayload(entry);
  return { ...entry, signature: crypto.sign(null, Buffer.from(payload), keys.privateKey).toString('base64') };
}

function patchWorkspace(t) {
  const { userDataDir: tmp, builtinDistDir: dist } = workspace(t);
  // Build against a disposable key pair without accessing a release signing key.
  for (const file of ['scripts/build-hot-patch.cjs', 'electron/hot-update.cjs']) {
    const copy = path.join(tmp, file);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '..', file), copy);
  }
  fs.writeFileSync(path.join(tmp, 'electron', 'hot-update-pubkey.cjs'),
    'module.exports = ' + JSON.stringify({ publicKeyPem, keyId: 'test-only' }));
  const script = path.join(tmp, 'scripts', 'build-hot-patch.cjs');
  const { buildHotPatch } = require(script);
  const key = path.join(tmp, 'test.pem');
  fs.writeFileSync(key, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'index.html'), 'ui');
  fs.writeFileSync(path.join(dist, 'product.json'), '{"id":"stronghold"}');
  return { script, buildHotPatch, key, dist, tmp };
}

test('full UI patch skips BGM by default and includes it when static directories are requested', (t) => {
  const { buildHotPatch, key, dist, tmp } = patchWorkspace(t);
  fs.mkdirSync(path.join(dist, 'assets', 'bgm'), { recursive: true });
  const audio = Buffer.alloc(3 * 1024 * 1024, 42);
  fs.writeFileSync(path.join(dist, 'assets', 'bgm', 'clip1.mp3'), audio);
  for (const folder of ['fonts', 'avatars']) {
    fs.mkdirSync(path.join(dist, 'assets', folder));
    fs.writeFileSync(path.join(dist, 'assets', folder, 'sample'), 'static');
  }
  const android = buildHotPatch({
    platform: 'android', dist, out: tmp, key, product: 'stronghold', version: '2.1.0-p1', minNativeVersion: '2.1.0',
  });
  assert.equal(path.basename(android.zipPath), 'PRTS-HotUI-stronghold-android-2.1.0-p1.zip');
  assert.equal(path.basename(android.manifestPath), 'PRTS-HotUI-stronghold-android-2.1.0-p1.manifest.json');
  assert.equal(JSON.parse(fs.readFileSync(android.manifestPath)).platform, 'android');
  const androidDest = path.join(tmp, 'android');
  extractSafeZip(fs.readFileSync(android.zipPath), androidDest);
  assert.deepEqual(fs.readdirSync(androidDest).sort(), ['index.html', 'product.json']);
  assert.throws(() => buildHotPatch({ product: 'stronghold', platform: 'ios' }), /--platform/);
  for (const include of [false, true]) {
    const { zipPath } = buildHotPatch({
      dist, out: tmp, key, product: 'stronghold', version: '2.1.0-p1', minNativeVersion: '2.1.0',
      ...(include ? { includeStaticDirs: true } : {}),
    });
    const dest = path.join(tmp, include ? 'with-static' : 'default');
    extractSafeZip(fs.readFileSync(zipPath), dest);
    assert.equal(fs.readFileSync(path.join(dest, 'index.html'), 'utf8'), 'ui');
    const mp3 = path.join(dest, 'assets', 'bgm', 'clip1.mp3');
    assert.equal(fs.existsSync(mp3), include);
    if (include) assert.deepEqual(fs.readFileSync(mp3), audio);
  }
});

test('allowlisted static files reach the extracted ZIP through the CLI', t => {
  const { script, key, dist, tmp } = patchWorkspace(t);
  const dir = path.join(dist, 'assets', 'avatars');
  fs.mkdirSync(dir, {recursive:true});
  for (const name of ['new.png', 'second.png', 'old.png']) fs.writeFileSync(path.join(dir,name),name);
  execFileSync(process.execPath, [script, '--product', 'stronghold', '--dist', dist, '--out', tmp, '--key', key,
    '--native-versions', '2.0.1', '--patch', '1', '--include-assets', 'assets\\avatars\\new.png,assets/avatars/second.png,index.html']);
  const dest = path.join(tmp, 'extracted');
  extractSafeZip(fs.readFileSync(path.join(tmp,'PRTS-HotUI-stronghold-p1.zip')),dest);
  assert.deepEqual(fs.readdirSync(path.join(dest,'assets','avatars')).sort(), ['new.png','second.png']);
  assert.equal(fs.readFileSync(path.join(dest,'assets','avatars','new.png'),'utf8'),'new.png');
});

test('asset whitelist rejects missing, unsafe, repeated and non-regular entries and shares both extraction limits', t => {
  const { buildHotPatch, key, dist, tmp } = patchWorkspace(t);
  const build = includeAssets => buildHotPatch({product:'stronghold', key, dist, out:tmp, nativeVersions:'2.0.1', patch:1, includeAssets});
  const dir = path.join(dist,'assets','avatars');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'a.png'),'a');
  assert.throws(()=>build('assets/avatars/missing.png'),/Missing.*missing.png/);
  assert.throws(()=>build('assets/avatars'),/Unsupported/);
  assert.throws(()=>build(['assets/avatars/a.png','assets\\avatars\\A.png']),/Duplicate/);
  for (const name of ['../out','/etc/test','C:\\file','assets/../test','\\\\server\\test','assets/avatars/nul']) {
    assert.throws(()=>build(name),/Unsafe/);
  }
  fs.symlinkSync(tmp,path.join(dir,'linked'),process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(()=>build('assets/avatars/linked/test.pem'),/Unsupported/);
  fs.writeFileSync(path.join(dir,'big'),'');
  fs.truncateSync(path.join(dir,'big'),30*1024*1024);
  assert.throws(()=>build('assets/avatars/big'),/limits/);
  // index.html + product.json + 1998 chunks fill the patch before the allowlisted asset.
  for (let i=0;i<1998;i++) fs.writeFileSync(path.join(dist,'chunk'+i),'');
  assert.throws(()=>build('assets/avatars/a.png'),/limits/);
});

test('multi-native build signs one ZIP independently for each native version', (t) => {
  const { buildHotPatch, key, dist, tmp, script } = patchWorkspace(t);
  const nativeVersions = ['2.2.0', '2.2.3', '2.4.0'];
  const out = path.join(tmp, 'out');
  const options = { product: 'stronghold', key, dist, out, nativeVersions, patch: '1', notes: 'shared UI' };
  const { zipPath, manifestPath } = buildHotPatch(options);
  const basename = 'PRTS-HotUI-stronghold-p1';
  assert.deepEqual(fs.readdirSync(out).sort(), [basename + '.manifest.json', basename + '.zip']);
  const zip = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  assert.equal(manifest.ui, null);
  assert.deepEqual(Object.keys(manifest.uiByNative), nativeVersions);
  for (const nv of nativeVersions) {
    const entry = manifest.uiByNative[nv];
    assert.deepEqual(entry, {
      kind: 'ui', product: options.product, version: `${nv}-p1`, minNativeVersion: nv, maxNativeVersion: nv,
      notes: options.notes, url: `https://api.arknightsprts.ggff.net/releases/hot-p1/${basename}.zip`,
      sha256, size: zip.length, signature: entry.signature, keyId: 'test-only',
    });
    assert.ok(verifyEd25519Payload(buildCanonicalSignPayload(entry), entry.signature, publicKeyPem));
  }

  execFileSync(process.execPath, [script, '--product', 'stronghold', '--platform', 'android', '--dist', dist,
    '--out', out, '--key', key, '--native-versions', '2.2.0,2.4.0,2.2.0', '--patch', '0',
    '--default-native', '2.2.0', '--url-base', origin + '/custom']);
  const android = JSON.parse(fs.readFileSync(path.join(out, 'PRTS-HotUI-stronghold-android-p0.manifest.json')));
  assert.deepEqual(Object.keys(android.uiByNative), ['2.2.0', '2.4.0']);
  assert.deepEqual(android.ui, android.uiByNative['2.2.0']);
  assert.equal(android.ui.url, origin + '/custom/PRTS-HotUI-stronghold-android-p0.zip');
  for (const patch of ['-1', '01', '1.5', undefined]) {
    assert.throws(() => buildHotPatch({ ...options, patch }), /--patch/);
  }
  for (const nativeVersions of [[], '2.2.0,', ['2.2.0-p1'], ['2.02.0']]) {
    assert.throws(() => buildHotPatch({ ...options, nativeVersions }), /--native-versions/);
  }
  assert.throws(() => buildHotPatch({ ...options, defaultNative: '2.3.0' }), /--default-native/);
});

test('Android pins the desktop Ed25519 key and key ID', () => {
  const java = fs.readFileSync(path.resolve(__dirname, '../android/src/com/prts/stronghold/mobile/HotUpdateManager.java'), 'utf8');
  const desktop = require('../electron/hot-update-pubkey.cjs');
  assert.ok(java.includes(`KEY_ID = ${JSON.stringify(desktop.keyId)}`));
  assert.ok(java.includes(`PUBLIC_KEY_PEM = ${JSON.stringify(desktop.publicKeyPem)}`));
});

test('native and patch versions sort numerically', () => {
  assert.equal(compareVersions('2.1.0-p1', '2.1.0'), 1);
  assert.equal(compareVersions('2.1.0-p10', '2.1.0-p2'), 1);
  assert.equal(compareVersions('2.1.0-p1', '2.1.0-p2'), -1);
  assert.equal(compareVersions('2.1.1', '2.1.0-p99'), 1);
  assert.equal(compareVersions('2.1.0', '2.1.0'), 0);
});

test('canonical Ed25519 signature binds all signed metadata', () => {
  const entry = signEntry('ui', '2.1.0-p1', Buffer.from('zip bytes'));
  const payload = buildCanonicalSignPayload(entry);
  assert.equal(payload, ['prts-hot-update-v1', 'ui', productId, '2.1.0-p1', nativeVersion, entry.sha256, '9'].join('\n'));
  assert.equal(buildCanonicalSignPayload({ ...entry, sha256: entry.sha256.toUpperCase() }), payload);
  assert.equal(verifyEd25519Payload(payload, entry.signature, publicKeyPem), true);
  for (const [key, value] of Object.entries({
    kind: 'data', version: '2.1.0-p2', product: 'stronghold', minNativeVersion: '2.1.1', sha256: '0'.repeat(64), size: 10,
  })) {
    assert.equal(verifyEd25519Payload(buildCanonicalSignPayload({ ...entry, [key]: value }), entry.signature, publicKeyPem), false, key);
  }
  assert.equal(verifyEd25519Payload(payload, ` ${entry.signature}`, publicKeyPem), false);
  assert.equal(verifyEd25519Payload(payload, entry.signature, 'bad key'), false);
});

test('download URLs require a trusted HTTPS host or opt-in localhost', () => {
  assert.equal(isAllowedUpdateUrl(`${origin}/ui`), true);
  assert.equal(isAllowedUpdateUrl('https://api.prts325.top/releases/ui.zip'), true);
  assert.equal(isAllowedUpdateUrl('https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/a.zip'), true);
  assert.equal(isAllowedUpdateUrl('https://other.oss-cn-hangzhou.aliyuncs.com/a.zip'), false);
  assert.equal(isAllowedUpdateUrl('http://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/a.zip'), false);
  const local = 'http://127.0.0.1:8080/ui';
  assert.equal(isAllowedUpdateUrl(local), false);
  assert.equal(isAllowedUpdateUrl(local, { allowLocalhost: true }), true);
  assert.equal(isAllowedUpdateUrl('https://github.com.example/ui'), false);
  assert.equal(isAllowedUpdateUrl('https://example@github.com/ui'), false);
});

test('ZIP round trips stored and deflated files with nested Unicode names', (t) => {
  const { root } = workspace(t);
  const files = [
    { name: 'index.html', data: '<p>ok</p>', compress: false },
    { name: 'assets/子目录/战报.txt', data: '战报'.repeat(200) },
  ];
  const zip = createZipBuffer(files);
  assert.equal(zip.readUInt16LE(8), 0);
  const secondHeader = 30 + Buffer.byteLength(files[0].name) + Buffer.byteLength(files[0].data);
  assert.equal(zip.readUInt16LE(secondHeader + 8), 8);
  extractSafeZip(zip, root);
  for (const file of files) assert.equal(fs.readFileSync(path.join(root, file.name), 'utf8'), file.data);
});

test('ZIP rejects invalid names, too many files, oversized output and corrupt CRC', (t) => {
  const { root } = workspace(t);
  const many = Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}`, data: 'x', compress: false }));
  assert.throws(() => extractSafeZip(createZipBuffer(many), root), /file limit/);
  for (const name of ['../escape.txt', '/escape.txt', '\\escape.txt', 'C:/escape.txt', 'x/..\\escape.txt', 'bad\0.txt']) {
    assert.throws(() => extractSafeZip(createZipBuffer([{ name, data: 'x' }]), root), /Unsafe ZIP path/);
  }
  const bomb = createZipBuffer([{ name: 'bomb.txt', data: Buffer.alloc(30 * 1024 * 1024 + 1) }]);
  assert.throws(() => extractSafeZip(bomb, root), /size limit/);
  const zip = createZipBuffer([{ name: 'bad.txt', data: 'x' }]);
  assert.throws(() => extractSafeZip(zip, root, { maxFiles: 0 }), /file limit/);
  zip[30 + 'bad.txt'.length] ^= 1;
  assert.throws(() => extractSafeZip(zip, root), /CRC32/);
  assert.equal(fs.existsSync(path.join(root, 'bad.txt')), false);
});

test('signed 520-file patch boots without hashing fallback trees until rollback', async t => {
  const { buildHotPatch, key, dist, tmp } = patchWorkspace(t);
  for (let i = 0; i < 518; i++) fs.writeFileSync(path.join(dist, `file${i}`), 'x');
  const { zipPath, manifest } = buildHotPatch({
    dist, out: tmp, key, product: 'stronghold', version: '2.1.0-p3', minNativeVersion: nativeVersion,
  });
  const f = workspace(t);
  const options = {
    ...f, product: { id: 'stronghold' }, nativeVersion, publicKeyPem,
    fetchImpl: async url => new URL(url).pathname === '/v1/manifest.json'
      ? Response.json(manifest) : new Response(fs.readFileSync(zipPath)),
  };
  const stage = createHotUpdateManager(options);
  t.after(() => stage.dispose());
  await stage.checkForUpdates();
  assert.equal((await stage.downloadAndStageUi()).status, 'ready-to-restart');
  const pendingUi = f.getSaved().pendingUi;
  assert.equal(fs.readdirSync(pendingUi.slotDir).length, 520);
  const activeUi = { ...f.makeSlot('2.1.0-p2', 'stronghold'), treeSha256: '0'.repeat(64) };
  const previousUi = { ...f.makeSlot('2.1.0-p1', 'stronghold'), treeSha256: '0'.repeat(64) };
  f.writeSaved({ pendingUi, activeUi, previousUi });
  const visited = [];
  const readdir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => {
    if (path.dirname(dir) === f.slots) visited.push(dir);
    return readdir(dir, ...args);
  });
  const boot = createHotUpdateManager(options);
  t.after(() => boot.dispose());
  assert.equal(boot.getPublicState().activeKind, 'pending');
  assert.deepEqual(visited, [pendingUi.slotDir]);
  boot.rollbackToPrevious();
  assert.equal(boot.getPublicState().activeKind, 'builtin');
  assert.deepEqual(visited, [pendingUi.slotDir, activeUi.slotDir, previousUi.slotDir]);
});

test('startup rolls back the third attempt to stable, or to builtin when it has no stable UI', (t) => {
  const fixture = workspace(t);
  const select = () => resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  const pendingUi = fixture.makeSlot('2.1.0-p2');
  const activeUi = fixture.makeSlot('2.1.0-p1');
  fixture.writeSaved({ pendingUi, activeUi });
  assert.equal(select().activeKind, 'pending');
  assert.equal(fixture.getSaved().pendingUi.failures, 1);
  assert.equal(select().activeKind, 'pending');
  assert.equal(fixture.getSaved().pendingUi.failures, 2);
  assert.equal(select().uiRoot, activeUi.slotDir);
  assert.equal(fixture.getSaved().pendingUi, undefined);
  assert.equal(fixture.getSaved().lastRollbackReason, 'startup-failure-limit');
  fixture.writeSaved({ pendingUi: { ...pendingUi, failures: 2 } });
  assert.deepEqual(select(), { uiRoot: fixture.builtinDistDir, activeKind: 'builtin', uiVersion: nativeVersion, rolledBack: true });
});

test('startup discards old-native, outside-slot and cross-product references and reads corrupt state safely', (t) => {
  const fixture = workspace(t);
  const select = () => resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  const old = fixture.makeSlot('2.0.0-p1', productId, '2.0.0');
  const mismatched = fixture.makeSlot('2.1.0-p2', 'stronghold');
  fixture.writeSaved({ activeUi: old, pendingUi: mismatched });
  assert.equal(select().uiRoot, fixture.builtinDistDir);
  assert.deepEqual(fixture.getSaved(), {});
  fixture.writeSaved({ pendingUi: { ...old, nativeVersion, slotDir: path.dirname(fixture.slots) } });
  assert.equal(select().activeKind, 'builtin');
  assert.deepEqual(fixture.getSaved(), {});
  fs.writeFileSync(fixture.stateFile, '{invalid');
  assert.equal(select().activeKind, 'builtin');
});

test('manager applies data live, stages UI on demand, promotes healthy UI and rolls back a crashed patch', async (t) => {
  const fixture = workspace(t);
  const data = Buffer.from(JSON.stringify({ announcement: '维护公告', bossRoutes: ['R1'] }));
  const zip = createZipBuffer([
    { name: 'index.html', data: '<p>patch</p>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
    { name: 'assets/ui.js', data: 'true;' },
  ]);
  const makeUi = (patch) => signEntry('ui', `2.1.0-p${patch}`, zip);
  const native = { version: '2.1.1', downloadUrl: 'https://github.com/owner/repo/releases/download/v2.1.1/app.exe' };
  const manifest = { schemaVersion: 1, product: productId, data: signEntry('data', '1.0.0', data), ui: makeUi(2), native };
  let dataFetches = 0;
  let restarts = 0;
  const reloads = [];
  const events = [];
  const opened = [];
  const prior = fixture.makeSlot('2.1.0-p1');
  const obsolete = fixture.makeSlot('2.1.0-p0');
  fixture.writeSaved({ activeUi: prior, previousUi: obsolete });
  const options = {
    ...fixture, product: { id: productId }, nativeVersion, publicKeyPem,
    openExternal: (url) => opened.push(url), relaunchApp: () => restarts++,
    getMainWindow: () => ({
      loadURL: (url) => reloads.push(url),
      webContents: { send: (channel, state) => events.push([channel, state]) },
    }),
    fetchImpl: async (request) => {
      const url = new URL(request);
      if (url.pathname === '/v1/manifest.json') {
        assert.equal(url.searchParams.get('product'), productId);
        assert.equal(url.searchParams.get('platform'), process.platform === 'win32' ? 'win' : process.platform);
        assert.equal(url.searchParams.get('native'), nativeVersion);
        return Response.json(manifest);
      }
      if (url.pathname.startsWith('/data/')) {
        dataFetches++;
        return new Response(data);
      }
      assert.equal(url.hostname, 'api.prts325.top');
      assert.equal(url.pathname, new URL(manifest.ui.url).pathname);
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(zip.subarray(0, 32));
        controller.enqueue(zip.subarray(32));
        controller.close();
      } }));
    },
  };
  const start = () => {
    const manager = createHotUpdateManager(options);
    t.after(() => manager.dispose());
    return manager;
  };
  let manager = start();
  const handlers = new Map();
  manager.installHotUpdateIpc({ handle: (name, handle) => handlers.set(name, handle) }, (event) => event.trusted);
  assert.equal(handlers.size, 8);
  assert.ok(handlers.has('hot-update-open-official'));
  for (const handler of handlers.values()) assert.equal(handler({ trusted: false }), undefined);
  assert.equal(handlers.get('hot-update-get')({ trusted: true }).activeKind, 'stable');
  manager.applyAndRestart();
  assert.equal(restarts, 0);
  const checked = await manager.checkForUpdates();
  assert.equal(checked.status, 'available');
  assert.equal(checked.announcement, '维护公告');
  assert.equal(checked.activeData.version, '1.0.0');
  assert.equal(checked.availableUi.version, '2.1.0-p2');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture.root, 'data', '1.0.0.json'))), JSON.parse(data));
  manager.openNativeDownload();
  assert.deepEqual(opened, [native.downloadUrl]);
  assert.equal((await manager.downloadAndStageUi()).status, 'ready-to-restart');
  assert.equal(restarts, 0);
  assert.equal(manager.getUiRoot(), prior.slotDir);
  assert.deepEqual(fixture.getSaved().pendingUi.failures, 0);
  assert.ok(events.some(([channel, { downloadProgress }]) => channel === 'hot-update-state' && downloadProgress > 0 && downloadProgress < 100));
  manager.applyAndRestart();
  assert.equal(restarts, 1);
  manager.dispose();

  manager = start();
  assert.equal(manager.getPublicState().activeKind, 'pending');
  assert.equal(fixture.getSaved().pendingUi.failures, 1);
  assert.equal(fs.readFileSync(path.join(manager.getUiRoot(), 'assets', 'ui.js'), 'utf8'), 'true;');
  const stableRoot = manager.getUiRoot();
  assert.equal(manager.confirmHealthy().activeKind, 'stable');
  assert.equal(fixture.getSaved().previousUi.slotDir, prior.slotDir);
  assert.equal(fixture.getSaved().activeUi.failures, 0);
  assert.equal(fs.existsSync(obsolete.slotDir), false);
  assert.equal(manager.handleRendererGone(), false);
  manifest.ui = makeUi(3);
  await manager.checkForUpdates();
  assert.equal(dataFetches, 1);
  await manager.downloadAndStageUi();
  manager.dispose();

  manager = start();
  assert.equal(manager.getPublicState().activeKind, 'pending');
  assert.equal(manager.handleRendererGone(), true);
  assert.equal(manager.getUiRoot(), stableRoot);
  assert.equal(manager.getPublicState().lastRollbackReason, 'renderer-gone');
  assert.equal(fixture.getSaved().pendingUi, undefined);
  assert.deepEqual(reloads, ['prts://app/']);
  manager.rollbackToBuiltin();
  assert.equal(manager.getUiRoot(), fixture.builtinDistDir);
  assert.equal(restarts, 2);
});

test('unconfirmed pending UI times out and reloads the builtin UI', async (t) => {
  const fixture = workspace(t);
  fixture.writeSaved({ pendingUi: fixture.makeSlot('2.1.0-p1') });
  const reloads = [];
  const manager = createHotUpdateManager({
    ...fixture, product: { id: productId }, nativeVersion, publicKeyPem, watchdogMs: 5,
    getMainWindow: () => ({ loadURL: (url) => reloads.push(url) }),
  });
  t.after(() => manager.dispose());
  assert.equal(manager.getPublicState().activeKind, 'pending');
  await delay(25);
  assert.equal(manager.getUiRoot(), fixture.builtinDistDir);
  assert.equal(manager.getPublicState().lastRollbackReason, 'watchdog-timeout');
  assert.deepEqual(reloads, ['prts://app/']);
});

test('an incompatible UI offers the native update and modified download bytes cannot be staged', async (t) => {
  const fixture = workspace(t);
  const bytes = Buffer.from('original');
  const entry = signEntry('ui', '2.1.1-p1', bytes);
  const manifest = {
    schemaVersion: 1, product: productId, ui: { ...entry, minNativeVersion: '2.1.1' },
    native: { version: nativeVersion, downloadUrl: 'https://github.com/owner/repo/releases/download/v2.1.0/app.exe' },
  };
  let downloads = 0;
  const manager = createHotUpdateManager({
    ...fixture, product: { id: productId }, nativeVersion, publicKeyPem,
    fetchImpl: async (url) => {
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      downloads++;
      return new Response('modified');
    },
  });
  t.after(() => manager.dispose());
  let state = await manager.checkForUpdates();
  assert.equal(state.availableUi, null);
  assert.deepEqual(state.nativeUpdate, manifest.native);
  assert.equal(downloads, 0);
  manifest.ui = entry;
  state = await manager.checkForUpdates();
  assert.equal(state.availableUi.version, entry.version);
  state = await manager.downloadAndStageUi();
  assert.equal(state.status, 'error');
  assert.match(state.error, /SHA-256 mismatch/);
  assert.equal(state.stagedUiVersion, null);
  assert.deepEqual(fs.readdirSync(fixture.slots), []);
});

test('rollbackToPrevious restores previousUi first and falls back to builtin when no previous slot exists', (t) => {
  const fixture = workspace(t);
  const prev = fixture.makeSlot('2.1.0-p1');
  const active = fixture.makeSlot('2.1.0-p2');
  const pending = fixture.makeSlot('2.1.0-p3');
  fixture.writeSaved({ activeUi: active, previousUi: prev, pendingUi: pending });

  let restarts = 0;
  const start = () => {
    const manager = createHotUpdateManager({
      ...fixture,
      product: { id: productId },
      nativeVersion,
      publicKeyPem,
      relaunchApp: () => restarts++,
    });
    t.after(() => manager.dispose());
    return manager;
  };

  let manager = start();
  const handlers = new Map();
  manager.installHotUpdateIpc({ handle: (name, handle) => handlers.set(name, handle) }, (event) => event.trusted);
  assert.equal(manager.getPublicState().previousUiVersion, '2.1.0-p2');
  handlers.get('hot-update-rollback')({ trusted: true });
  assert.equal(restarts, 0);
  assert.equal(manager.getUiRoot(), active.slotDir);
  assert.equal(fixture.getSaved().pendingUi, undefined);
  assert.equal(manager.getPublicState().previousUiVersion, '2.1.0-p1');

  // IPC hot-update-rollback invokes rollbackToPrevious: promotes p1 instead of jumping to builtin.
  handlers.get('hot-update-rollback')({ trusted: true });
  assert.equal(restarts, 1);
  assert.equal(manager.getUiRoot(), prev.slotDir);
  assert.equal(manager.getPublicState().activeKind, 'stable');
  assert.equal(manager.getPublicState().uiVersion, '2.1.0-p1');
  assert.equal(manager.getPublicState().previousUiVersion, null);
  assert.equal(manager.getPublicState().lastRollbackReason, 'manual-rollback-previous');
  assert.equal(fixture.getSaved().activeUi.version, '2.1.0-p1');
  assert.equal(fixture.getSaved().previousUi, undefined);
  assert.equal(fixture.getSaved().pendingUi, undefined);

  // Rolling back again with no previousUi falls back to builtin.
  manager = start();
  assert.equal(manager.getPublicState().uiVersion, '2.1.0-p1');
  assert.equal(manager.getPublicState().previousUiVersion, null);
  manager.rollbackToPrevious();
  assert.equal(restarts, 2);
  assert.equal(manager.getUiRoot(), fixture.builtinDistDir);
  assert.equal(manager.getPublicState().activeKind, 'builtin');
  assert.equal(manager.getPublicState().uiVersion, nativeVersion);
  assert.equal(manager.getPublicState().lastRollbackReason, 'manual-rollback');
});

test('hot update falls back to directFetchImpl on ERR_CONNECTION_REFUSED and from cdn host to api host', async (t) => {
  const fixture = workspace(t);
  const zip = createZipBuffer([
    { name: 'index.html', data: '<p>direct-ok</p>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
  ]);
  const entry = signEntry('ui', '2.1.0-p4', zip);
  entry.url = 'https://cdn.arknightsprts.ggff.net/releases/hot-test/ui.zip';
  const manifest = { schemaVersion: 1, product: productId, ui: entry };

  // 1. Primary fetch throws ERR_CONNECTION_REFUSED on cdn -> directFetchImpl succeeds cleanly without proxy.
  const calls1 = [];
  const manager1 = createHotUpdateManager({
    ...fixture,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls1.push(['primary', url]);
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      throw new Error('net::ERR_CONNECTION_REFUSED');
    },
    directFetchImpl: async (url) => {
      calls1.push(['direct', url]);
      return new Response(zip);
    },
  });
  t.after(() => manager1.dispose());
  await manager1.checkForUpdates();
  const staged1 = await manager1.downloadAndStageUi();
  assert.equal(staged1.status, 'ready-to-restart');
  assert.equal(staged1.stagedUiVersion, '2.1.0-p4');
  assert.deepEqual(calls1, [
    ['primary', 'https://api.prts325.top/v1/manifest.json?product=telemetry&platform=' + (process.platform === 'win32' ? 'win' : process.platform) + '&native=' + nativeVersion],
    ['primary', 'https://api.prts325.top/releases/hot-test/ui.zip'],
    ['direct', 'https://api.prts325.top/releases/hot-test/ui.zip'],
  ]);

  // 2. A refused origin is not proof that the system proxy is down on the next host.
  const fixture2 = workspace(t);
  const calls2 = [];
  const manager2 = createHotUpdateManager({
    ...fixture2,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls2.push(['primary', url]);
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      throw new Error('net::ERR_CONNECTION_REFUSED');
    },
    directFetchImpl: async (url) => {
      calls2.push(['direct', url]);
      if (new URL(url).hostname === 'api.prts325.top') {
        throw new Error('net::ERR_TIMED_OUT');
      }
      return new Response(zip);
    },
  });
  t.after(() => manager2.dispose());
  await manager2.checkForUpdates();
  const staged2 = await manager2.downloadAndStageUi();
  assert.equal(staged2.status, 'ready-to-restart');
  assert.equal(staged2.stagedUiVersion, '2.1.0-p4');
  assert.deepEqual(calls2.slice(1), [
    ['primary', 'https://api.prts325.top/releases/hot-test/ui.zip'],
    ['direct', 'https://api.prts325.top/releases/hot-test/ui.zip'],
    ['primary', 'https://api.arknightsprts.ggff.net/releases/hot-test/ui.zip'],
    ['direct', 'https://api.arknightsprts.ggff.net/releases/hot-test/ui.zip'],
  ]);

  // 3. TimeoutError DOMException ("The operation was aborted due to timeout") retries and falls back across prts325.top <-> ggff.net.
  const fixture3 = workspace(t);
  const calls3 = [];
  const ggffEntry = signEntry('ui', '2.1.0-p4', zip);
  ggffEntry.url = 'https://api.arknightsprts.ggff.net/releases/hot-test/ui.zip';
  const manifest3 = { schemaVersion: 1, product: productId, ui: ggffEntry };
  const manager3 = createHotUpdateManager({
    ...fixture3,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls3.push(['primary', url]);
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    },
    directFetchImpl: async (url) => {
      calls3.push(['direct', url]);
      const parsed = new URL(url);
      if (parsed.pathname === '/v1/manifest.json' && parsed.hostname === 'api.prts325.top') {
        throw new Error('net::ERR_CONNECTION_RESET');
      }
      if (parsed.pathname === '/v1/manifest.json') {
        return Response.json(manifest3);
      }
      if (parsed.hostname === 'api.prts325.top') {
        throw new Error('net::ERR_CONNECTION_RESET');
      }
      return new Response(zip);
    },
  });
  t.after(() => manager3.dispose());
  const checked3 = await manager3.checkForUpdates();
  assert.equal(checked3.status, 'available');
  const staged3 = await manager3.downloadAndStageUi();
  assert.equal(staged3.status, 'ready-to-restart');
  assert.deepEqual(calls3, [
    ['primary', 'https://api.prts325.top/v1/manifest.json?product=telemetry&platform=' + (process.platform === 'win32' ? 'win' : process.platform) + '&native=' + nativeVersion],
    ['direct', 'https://api.prts325.top/v1/manifest.json?product=telemetry&platform=' + (process.platform === 'win32' ? 'win' : process.platform) + '&native=' + nativeVersion],
    ...['primary', 'direct'].map(via => [via, 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/manifests/telemetry-' + (process.platform === 'win32' ? 'win' : process.platform) + '-stable.json']),
    ['primary', 'https://api.arknightsprts.ggff.net/v1/manifest.json?product=telemetry&platform=' + (process.platform === 'win32' ? 'win' : process.platform) + '&native=' + nativeVersion],
    ['direct', 'https://api.arknightsprts.ggff.net/v1/manifest.json?product=telemetry&platform=' + (process.platform === 'win32' ? 'win' : process.platform) + '&native=' + nativeVersion],
    ['primary', 'https://api.prts325.top/releases/hot-test/ui.zip'],
    ['direct', 'https://api.prts325.top/releases/hot-test/ui.zip'],
    ['primary', 'https://api.arknightsprts.ggff.net/releases/hot-test/ui.zip'],
    ['direct', 'https://api.arknightsprts.ggff.net/releases/hot-test/ui.zip'],
  ]);
});

test('The operation was aborted retries via directFetchImpl unless manager is disposed', async (t) => {
  const fixture = workspace(t);
  const zip = createZipBuffer([
    { name: 'index.html', data: '<p>abort-recovered</p>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
  ]);
  const entry = signEntry('ui', '2.1.0-p5', zip);
  entry.url = 'https://api.prts325.top/releases/hot-abort/ui.zip';
  const manifest = { schemaVersion: 1, product: productId, ui: entry };

  const calls = [];
  const manager = createHotUpdateManager({
    ...fixture,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      calls.push(['primary', url]);
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    },
    directFetchImpl: async (url) => {
      calls.push(['direct', url]);
      return new Response(zip);
    },
  });
  t.after(() => manager.dispose());
  await manager.checkForUpdates();
  const staged = await manager.downloadAndStageUi();
  assert.equal(staged.status, 'ready-to-restart');
  assert.equal(staged.stagedUiVersion, '2.1.0-p5');
  assert.deepEqual(calls.slice(1), [
    ['primary', 'https://api.prts325.top/releases/hot-abort/ui.zip'],
    ['direct', 'https://api.prts325.top/releases/hot-abort/ui.zip'],
  ]);

  // If dispose() aborts lifetime, do not fall back or retry.
  const fixtureDisposed = workspace(t);
  let directCallsAfterDispose = 0;
  const disposedMgr = createHotUpdateManager({
    ...fixtureDisposed,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      disposedMgr.dispose();
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    },
    directFetchImpl: async () => {
      directCallsAfterDispose++;
      return new Response(zip);
    },
  });
  await disposedMgr.checkForUpdates();
  const disposedState = await disposedMgr.downloadAndStageUi();
  assert.equal(disposedState.status, 'error');
  assert.equal(directCallsAfterDispose, 0);
});

const patchApi = 'https://api.prts325.top/releases/test';
const patchOss = 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/test';
const patchLegacy = `${origin}/releases/test`;

function mirroredPatch(kind, bytes, product) {
  const url = `${patchApi}/${kind}`;
  const mirror = `${patchOss}/${kind}`;
  return { ...signEntry(kind, '2.1.0-p6', bytes, product), url, mirrorUrls: [url, mirror, mirror] };
}

for (const product of ['stronghold', 'telemetry']) {
  const zip = createZipBuffer([
    { name: 'index.html', data: 'verified' },
    { name: 'product.json', data: JSON.stringify({ id: product }) },
  ]);
  const ui = mirroredPatch('ui', zip, product);
  const oss = `${patchOss}/ui`;
  const legacy = `${patchLegacy}/ui`;
  for (const from of [ui.url, oss]) {
    test(`${product}: signed patch recovers via direct ${from} after system sources fail`, async t => {
      const calls = [];
      const fetch = via => async (url, init) => {
        if (new URL(url).pathname === '/v1/manifest.json') return Response.json({ schemaVersion: 1, product, ui });
        calls.push([via, url, init.headers?.Range, m.getPublicState().downloadProgress, m.isDownloadActive()]);
        if (via === 'direct') return new Response(url === from ? zip : Buffer.alloc(zip.length));
        if (url === legacy) return new Response(null, { status: 404 });
        throw new Error('net::ERR_CONNECTION_RESET');
      };
      const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
        fetchImpl: fetch('primary'), directFetchImpl: fetch('direct') });
      t.after(() => m.dispose());
      await m.checkForUpdates();
      const staged = await m.downloadAndStageUi();
      assert.deepEqual(calls, [
        ...[ui.url, oss, legacy].map(url => ['primary', url, undefined, 0, true]),
        ...[...new Set([ui.url, from])].map(url => ['direct', url, undefined, 0, true]),
      ]);
      assert.equal(staged.stagedUiVersion, ui.version);
      assert.equal(m.isDownloadActive(), false);
    });
  }

  test(`${product}: direct ECONNREFUSED must not skip the working system OSS manifest`, async t => {
    const calls = [];
    const fetch = via => async url => {
      const host = new URL(url).hostname;
      calls.push([via, host]);
      if (url === ui.url) return new Response(zip);
      if (via === 'direct') throw Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
      if (host === new URL(oss).hostname) return Response.json({ schemaVersion: 1, product, ui });
      throw new Error('net::ERR_CONNECTION_RESET');
    };
    const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
      fetchImpl: fetch('primary'), directFetchImpl: fetch('direct') });
    t.after(() => m.dispose());
    await m.checkForUpdates();
    const apiHost = new URL(ui.url).hostname;
    assert.deepEqual(calls, [['primary', apiHost], ['direct', apiHost], ['primary', new URL(oss).hostname]]);
    assert.equal((await m.downloadAndStageUi()).stagedUiVersion, ui.version);
  });

  test(`${product}: a proxy outage survives direct errors only for the current resource`, async t => {
    const calls = [];
    const apiHost = new URL(ui.url).hostname, ossHost = new URL(oss).hostname;
    const fetch = via => async url => {
      const host = new URL(url).hostname;
      calls.push([via, host]);
      if (url === ui.url) return new Response(zip);
      if (via === 'primary') throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED');
      if (host === apiHost) throw Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
      if (host === ossHost) return new Response(null, { status: 404 });
      return Response.json({ schemaVersion: 1, product, ui });
    };
    const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
      fetchImpl: fetch('primary'), directFetchImpl: fetch('direct') });
    t.after(() => m.dispose());
    await m.checkForUpdates();
    assert.equal((await m.downloadAndStageUi()).stagedUiVersion, ui.version);
    assert.deepEqual(calls, [['primary', apiHost], ['direct', apiHost], ['direct', ossHost],
      ['direct', new URL(legacy).hostname], ['primary', apiHost]]);
  });

  test(`${product}: invalid system payloads allow direct recovery; cancelling direct delta stops full UI`, async t => {
    const data = Buffer.from('{"announcement":"direct"}');
    const delta = mirroredPatch('ui-delta', Buffer.from('delta'), product);
    const manifest = { schemaVersion: 1, product, data: mirroredPatch('data', data, product), ui: { ...ui, delta } };
    const calls = [];
    const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
      fetchImpl: async url => {
        if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
        calls.push(['primary', url]);
        if (url === manifest.data.url) return new Response(Buffer.alloc(data.length));
        return new Response(null, { status: 403 });
      },
      directFetchImpl: async (url, { signal }) => {
        calls.push(['direct', url]);
        if (url === manifest.data.url) return new Response(data);
        m.dispose();
        signal.throwIfAborted();
      } });
    t.after(() => m.dispose());
    assert.equal((await m.checkForUpdates()).announcement, 'direct');
    const result = await m.downloadAndStageUi();
    assert.equal(result.status, 'error');
    assert.equal(result.stagedUiVersion, null);
    assert.deepEqual(calls, ['data', 'ui-delta'].flatMap(kind => [
      ...[patchApi, patchOss, patchLegacy].map(base => ['primary', `${base}/${kind}`]),
      ['direct', `${patchApi}/${kind}`],
    ]));
  });

  for (const fault of ['ok', 403, 404, 500, 'reset', 'connect-timeout', 'read-timeout', 'proxy', 'short', 'large', 'hash', 'legacy']) {
    test(`${product}: signed UI primary -> OSS -> legacy (${fault})`, async t => {
      const calls = [];
      const fetch = via => async url => {
        if (new URL(url).pathname === '/v1/manifest.json') return Response.json({ schemaVersion: 1, product, ui });
        calls.push([via, url]);
        if (fault === 'legacy' && url !== legacy) return new Response(null, { status: 403 });
        if (url !== ui.url || fault === 'ok') return new Response(zip);
        if (typeof fault === 'number') return new Response(null, { status: fault });
        if (fault === 'proxy' && via === 'primary') throw new Error('net::ERR_PROXY_CONNECTION_FAILED');
        if (fault === 'reset' || fault === 'proxy') throw new Error('net::ERR_CONNECTION_RESET');
        if (fault === 'connect-timeout') return new Promise(() => {});
        if (fault === 'read-timeout') return new Response(new ReadableStream({ start(c) { c.enqueue(zip.subarray(0, 16)); } }));
        if (fault === 'short') return new Response(zip.subarray(0, -1));
        if (fault === 'large') return new Response(Buffer.alloc(zip.length + 1));
        return new Response(Buffer.alloc(zip.length));
      };
      const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
        fetchImpl: fetch('primary'), directFetchImpl: fetch('direct'), stallTimeoutMs: 40 });
      t.after(() => m.dispose());
      await m.checkForUpdates();
      assert.equal((await m.downloadAndStageUi()).status, 'ready-to-restart');
      const expected = [['primary', ui.url]];
      if (fault === 'proxy') expected.push(['direct', ui.url]);
      if (fault !== 'ok') expected.push([fault === 'proxy' ? 'direct' : 'primary', oss]);
      if (fault === 'legacy') expected.push(['primary', legacy]);
      assert.deepEqual(calls, expected);
    });
  }

  test(`${product}: exhausted Range retries discard bytes and reset progress before OSS`, async t => {
    const calls = [], progress = [];
    const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
      getMainWindow: () => ({ webContents: { send: (_, state) => progress.push(state.downloadProgress) } }),
      directFetchImpl: async url => { calls.push(['direct', url]); return new Response(zip); },
      fetchImpl: async (url, init) => {
        if (new URL(url).pathname === '/v1/manifest.json') return Response.json({ schemaVersion: 1, product, ui });
        calls.push([url, init.headers?.Range, progress.at(-1)]);
        if (url === oss) return new Response(zip);
        if (init.headers) throw new Error('net::ERR_CONNECTION_RESET');
        let sent = false;
        return new Response(new ReadableStream({ pull(c) {
          if (sent) c.error(new Error('net::ERR_CONNECTION_RESET'));
          else { sent = true; c.enqueue(new Uint8Array(32)); }
        } }), { headers: { 'Accept-Ranges': 'bytes' } });
      } });
    t.after(() => m.dispose());
    await m.checkForUpdates();
    assert.equal((await m.downloadAndStageUi()).status, 'ready-to-restart');
    const partial = Math.floor(3200 / zip.length);
    assert.deepEqual(calls, [[ui.url, undefined, 0], [ui.url, 'bytes=32-', partial],
      [ui.url, 'bytes=32-', partial], [oss, undefined, 0]]);
    assert.equal(progress.at(-1), 100);
  });

  for (const cancel of [false, true]) {
    test(`${product}: bad data primary, delta ${cancel ? 'cancel stops all downloads' : 'exhaustion falls back to full UI'}`, async t => {
      const data = Buffer.from('{"announcement":"verified"}');
      const delta = mirroredPatch('ui-delta', Buffer.from('delta'), product);
      const manifest = { schemaVersion: 1, product, data: mirroredPatch('data', data, product), ui: { ...ui, delta } };
      const calls = [];
      const m = createHotUpdateManager({ ...workspace(t), product: { id: product }, nativeVersion, publicKeyPem,
        fetchImpl: async (url, { signal }) => {
          if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
          calls.push(url);
          if (url === manifest.data.url) return new Response(Buffer.alloc(data.length));
          if (url === `${patchOss}/data`) return new Response(data);
          if (url === delta.url && cancel) {
            m.dispose();
            signal.throwIfAborted();
          }
          if (url === oss) return new Response(zip);
          return new Response(null, { status: 404 });
        } });
      t.after(() => m.dispose());
      assert.equal((await m.checkForUpdates()).announcement, 'verified');
      const state = await m.downloadAndStageUi();
      assert.equal(state.status, cancel ? 'error' : 'ready-to-restart');
      assert.equal(state.stagedUiVersion, cancel ? null : ui.version);
      assert.deepEqual(calls, [manifest.data.url, `${patchOss}/data`, delta.url,
        ...cancel ? [] : [`${patchOss}/ui-delta`, `${patchLegacy}/ui-delta`, ui.url, oss]]);
    });
  }
}

test('rejects untrusted, non-array, empty or excessive mirrorUrls', async t => {
  const ossUrl = `${patchOss}/ui`;
  const baseEntry = signEntry('ui', '2.1.0-p6', Buffer.from('ui'));
  for (const badMirror of [
    ['https://other.oss-cn-hangzhou.aliyuncs.com/ui.zip'],
    ossUrl,
    [],
    [ossUrl, ossUrl, ossUrl, ossUrl, ossUrl],
  ]) {
    const fBad = workspace(t);
    const mBad = createHotUpdateManager({
      ...fBad, product: { id: productId }, nativeVersion, publicKeyPem,
      fetchImpl: async () => Response.json({
        schemaVersion: 1, product: productId, ui: { ...baseEntry, mirrorUrls: badMirror },
      }),
    });
    t.after(() => mBad.dispose());
    const checked = await mBad.checkForUpdates();
    assert.equal(checked.availableUi, null);
  }
});

test('stallTimeoutMs triggers Range resume from exact byte offset and passes SHA-256 verification', async (t) => {
  const fixture = workspace(t);
  const zip = createZipBuffer([
    { name: 'index.html', data: '<p>range-resumed</p>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
    { name: 'assets/chunk.js', data: 'console.log("stronghold");'.repeat(40) },
  ]);
  const splitOffset = Math.floor(zip.length / 2);
  const entry = signEntry('ui', '2.1.0-p7', zip);
  entry.url = 'https://api.prts325.top/releases/hot-range/ui.zip';
  const manifest = { schemaVersion: 1, product: productId, ui: entry };

  const requestHeaders = [];
  const manager = createHotUpdateManager({
    ...fixture,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    retryDelayMs: 0,
    stallTimeoutMs: 40,
    fetchImpl: async (url, init) => {
      if (new URL(url).pathname === '/v1/manifest.json') return Response.json(manifest);
      const rangeHeader = init?.headers?.Range || init?.headers?.range || null;
      requestHeaders.push(rangeHeader);
      if (!rangeHeader) {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(zip.subarray(0, splitOffset));
            // Intentionally keep stream open without closing to trigger stallTimeoutMs.
          },
          cancel() {},
        }), {
          status: 200,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(zip.length) },
        });
      }
      assert.equal(rangeHeader, `bytes=${splitOffset}-`);
      return new Response(zip.subarray(splitOffset), {
        status: 206,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${splitOffset}-${zip.length - 1}/${zip.length}`,
          'Content-Length': String(zip.length - splitOffset),
        },
      });
    },
  });
  t.after(() => manager.dispose());
  await manager.checkForUpdates();
  const staged = await manager.downloadAndStageUi();
  assert.equal(staged.status, 'ready-to-restart');
  assert.deepEqual(requestHeaders, [null, `bytes=${splitOffset}-`]);
  const slotDir = fixture.getSaved().pendingUi.slotDir;
  assert.equal(fs.readFileSync(path.join(slotDir, 'index.html'), 'utf8'), '<p>range-resumed</p>');
  assert.match(fixture.getSaved().pendingUi.treeSha256, /^[a-f0-9]{64}$/);
  fs.writeFileSync(path.join(slotDir, 'assets/chunk.js'), 'damaged');
  assert.equal(resolveActiveUiRoot({ ...fixture, productId, nativeVersion }).activeKind, 'builtin');
});

test('buildHotPatch --mirror-url-base attaches unsigned mirrorUrls cleanly and upload-oss-patch validates keys and signs PUT', async (t) => {
  const { script, buildHotPatch, key, dist, tmp } = patchWorkspace(t);
  const out = path.join(tmp, 'oss-out');
  const ossBase = 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4';
  execFileSync(process.execPath, [
    script, '--product', 'stronghold', '--dist', dist, '--out', out, '--key', key,
    '--native-versions', '3.0.0', '--patch', '4',
    '--url-base', 'https://api.prts325.top/releases/hot-300-p4',
    '--mirror-url-base', ossBase,
  ]);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'PRTS-HotUI-stronghold-p4.manifest.json'), 'utf8'));
  const entry = manifest.uiByNative['3.0.0'];
  assert.deepEqual(entry.mirrorUrls, [`${ossBase}/PRTS-HotUI-stronghold-p4.zip`]);
  assert.equal(verifyEd25519Payload(buildCanonicalSignPayload(entry), entry.signature, publicKeyPem), true);
  assert.throws(() => buildHotPatch({
    product: 'stronghold', key, dist, out, nativeVersions: '3.0.0', patch: '4',
    mirrorUrlBase: 'https://other.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4',
  }), /--mirror-url-base/);
  assert.throws(() => buildHotPatch({
    product: 'stronghold', key, dist, out, nativeVersions: '3.0.0', patch: '4',
    mirrorUrlBase: `${ossBase}?token=1`,
  }), /--mirror-url-base/);

  // upload-oss-patch.cjs unit tests
  assert.equal(validateOssObjectKey('releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip'), 'releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip');
  for (const badKey of ['', 'other/tag/a.zip', 'releases/tag/a..zip', 'releases/../a.zip', 'releases/tag/a/b.zip', 'releases/tag/bad file.zip']) {
    assert.throws(() => validateOssObjectKey(badKey), /Invalid OSS object key/);
  }
  const gmtDate = 'Thu, 03 Dec 2026 03:00:00 GMT';
  const expectedSig = crypto
    .createHmac('sha1', 'unit-test-secret')
    .update(`PUT\n\napplication/zip\n${gmtDate}\n/prts-stronghold-hot/releases/hot-300-p4/app.zip`, 'utf8')
    .digest('base64');
  assert.equal(
    buildOssAuthHeader({
      date: gmtDate,
      bucket: 'prts-stronghold-hot',
      key: 'releases/hot-300-p4/app.zip',
      accessKeyId: 'unit-test-ak',
      accessKeySecret: 'unit-test-secret',
    }),
    `OSS unit-test-ak:${expectedSig}`,
  );

  // uploadPatchToOss mock HTTPS PUT + IPv4 anonymous GET verification (no secret leakage)
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const zipFile = path.join(out, 'PRTS-HotUI-stronghold-p4.zip');
  const zipBytes = fs.readFileSync(zipFile);
  const requests = [];
  const mockHttps = {
    request(url, options, onResponse) {
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      const chunks = [];
      req.write = (buf) => chunks.push(Buffer.from(buf));
      req.end = () => {
        const body = Buffer.concat(chunks);
        requests.push({ url, method: options.method, family: options.family, headers: options.headers, bodyLength: body.length });
        queueMicrotask(() => {
          const res = new PassThrough();
          res.statusCode = 200;
          res.headers = options.method === 'GET' ? { 'accept-ranges': 'bytes', 'content-length': String(zipBytes.length) } : {};
          onResponse(res);
          if (options.method === 'GET') res.write(zipBytes);
          res.end();
        });
      };
      return req;
    },
  };
  const uploaded = await uploadPatchToOss({
    filePath: zipFile,
    key: 'releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip',
    config: { accessKeyId: 'SECRET_AK_DO_NOT_LEAK', accessKeySecret: 'SECRET_SK_DO_NOT_LEAK' },
    httpsModule: mockHttps,
  });
  assert.equal(uploaded.ok, true);
  assert.equal(uploaded.url, 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip');
  assert.equal(uploaded.size, zipBytes.length);
  assert.equal(uploaded.sha256, crypto.createHash('sha256').update(zipBytes).digest('hex'));
  assert.equal(uploaded.acceptRanges, 'bytes');
  assert.equal(JSON.stringify(uploaded).includes('SECRET_'), false);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].method, 'PUT');
  assert.equal(requests[0].family, 4);
  assert.equal(requests[0].headers['Content-Type'], 'application/zip');
  assert.equal(requests[0].headers['Cache-Control'], 'public, max-age=31536000, immutable');
  assert.ok(requests[0].headers.Authorization.startsWith('OSS SECRET_AK_DO_NOT_LEAK:'));
  assert.equal(requests[1].method, 'GET');
  assert.equal(requests[1].family, 4);
  assert.equal(requests[1].headers.Authorization, undefined);
  await uploadPatchToOss({ filePath: path.join(out, 'PRTS-HotUI-stronghold-p4.manifest.json'),
    key: 'manifests/stronghold-win-stable.json', verify: false, httpsModule: mockHttps,
    config: { accessKeyId: 'test', accessKeySecret: 'test' } });
  assert.equal(requests[2].headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(requests[2].headers['Cache-Control'], 'public, max-age=15, must-revalidate');
  assert.throws(() => validateOssObjectKey('manifests/../x.json'), /Invalid/);
});

test('signed delta builder accepts directory and stored/deflated ZIP bases without changing the full artifact', t => {
  const { buildHotPatch, key, dist, tmp } = patchWorkspace(t);
  fs.writeFileSync(path.join(dist, 'sample.bin'), crypto.randomBytes(10000));
  fs.writeFileSync(path.join(dist, 'text.js'), 'a'.repeat(10000));
  const options = { key, product: 'stronghold', dist, out: tmp, nativeVersions: '3.1.2', patch: 30, defaultNative: '3.1.2',
    mirrorUrlBase: 'https://api.prts325.top/releases/test' };
  const full = buildHotPatch(options);
  const original = fs.readFileSync(full.zipPath);
  assert.equal(full.deltaZipPath, null);
  for (const base of [dist, full.zipPath]) {
    const result = buildHotPatch({ ...options, deltaBase: base });
    const { delta, ...entry } = result.manifest.ui;
    assert.deepEqual(entry, full.manifest.ui);
    assert.deepEqual(fs.readFileSync(result.zipPath), original);
    const bytes = fs.readFileSync(result.deltaZipPath);
    assert.ok(bytes.length < original.length);
    assert.equal(delta.sha256, crypto.hash('sha256', bytes));
    assert.ok(delta.url.endsWith('.delta.zip') && delta.mirrorUrls[0].endsWith('.delta.zip'));
    assert.equal(verifyEd25519Payload(buildCanonicalSignPayload(delta), delta.signature, publicKeyPem), true);
    const dir = fs.mkdtempSync(path.join(tmp, 'extracted-'));
    extractSafeZip(bytes, dir);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['__prts_delta_manifest__.json', 'index.html', 'product.json']);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '__prts_delta_manifest__.json')));
    assert.deepEqual(meta.reuseFiles.map(f => f.path), ['sample.bin', 'text.js']);
  }
  const empty = fs.mkdtempSync(path.join(tmp, 'empty-'));
  assert.equal(buildHotPatch({ ...options, deltaBase: empty }).deltaZipPath, null);
});

test('static manifest selects native entry and delta reuses active, previous and builtin resources or stages only full fallback', async t => {
  for (const fault of ['', 'hash', 'missing', 'path', 'collision', 'size', 'count', 'product', 'transport', 'signature', 'symlink']) {
    const f = workspace(t);
    const active = f.makeSlot('2.1.0-p1'), previous = f.makeSlot('2.1.0-p0');
    f.writeSaved({ activeUi: active, previousUi: previous });
    fs.mkdirSync(f.builtinDistDir);
    const reuse = [active.slotDir, previous.slotDir, f.builtinDistDir].map((root, i) => {
      const name = 'file' + i;
      fs.writeFileSync(path.join(root, name), name);
      return { path: name, size: name.length, sha256: crypto.hash('sha256', name) };
    });
    fs.writeFileSync(path.join(active.slotDir, 'file1'), 'wrong');
    if (fault === 'hash') reuse[0].sha256 = '0'.repeat(64);
    if (fault === 'missing') reuse[0].path = 'missing';
    if (fault === 'path') reuse[0].path = '../missing';
    if (fault === 'symlink') {
      const outside = fs.mkdtempSync(path.join(f.userDataDir, 'outside-'));
      fs.writeFileSync(path.join(outside, 'file0'), 'file0');
      fs.symlinkSync(outside, path.join(active.slotDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      reuse[0].path = 'linked/file0';
    }
    if (fault === 'collision') reuse[0].path = 'INDEX.HTML';
    if (fault === 'size') reuse[0].size = 30 * 1024 * 1024;
    if (fault === 'count') reuse.push(...Array(2000).fill(reuse[0]));
    const core = [{ name: 'product.json', data: JSON.stringify({ id: productId }) }, { name: 'index.html', data: 'UI' }];
    const delta = createZipBuffer([...core, { name: '__prts_delta_manifest__.json',
      data: JSON.stringify({ schemaVersion: 1, product: fault === 'product' ? 'wrong' : productId, reuseFiles: reuse }) }]);
    const full = createZipBuffer([...core, ...['file0', 'file1', 'file2'].map(name => ({ name, data: name }))]);
    const ui = signEntry('ui', '2.1.0-p5', full);
    ui.delta = signEntry('ui-delta', ui.version, delta);
    if (fault === 'signature') ui.delta.signature = ui.signature;
    const calls = [];
    const manager = createHotUpdateManager({ ...f, product: { id: productId }, nativeVersion, publicKeyPem, retryDelayMs: 0,
      fetchImpl: async raw => {
        const u = new URL(raw);
        calls.push(u.pathname);
        if (u.pathname === '/v1/manifest.json') return new Response(null, { status: 503 });
        if (u.pathname.startsWith('/manifests/')) {
          assert.ok(u.searchParams.has('_t'));
          return Response.json({ schemaVersion: 1, product: productId, ui: null, uiByNative: { [nativeVersion]: ui } });
        }
        if (u.pathname.startsWith('/ui-delta/')) return fault === 'transport' ? new Response(null, { status: 404 }) : new Response(delta);
        return new Response(full);
      } });
    t.after(() => manager.dispose());
    assert.equal((await manager.checkForUpdates({ manual: true })).status, 'available');
    assert.equal((await manager.downloadAndStageUi()).status, 'ready-to-restart', fault);
    assert.equal(calls.includes('/ui/' + ui.version), Boolean(fault), fault);
    assert.deepEqual(fs.readdirSync(f.getSaved().pendingUi.slotDir).sort(), ['file0', 'file1', 'file2', 'index.html', 'product.json']);
    assert.equal(fs.readFileSync(path.join(f.getSaved().pendingUi.slotDir, 'file1'), 'utf8'), 'file1');
  }
});

test('desktop startup schedules one silent check after 1500ms unless disabled or destroyed', t => {
  const source = fs.readFileSync(require.resolve('../electron/main.cjs'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf("mainWindow.webContents.once('did-finish-load'");
  const end = source.indexOf('    if (\n      safeGpuMode', start);
  assert.ok(start > 0 && end > start);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  for (const [disabled, destroyed] of [['1', false], [undefined, true], [undefined, false]]) {
    runInNewContext(source.slice(start, end) + '});', {
      mainWindow: { isDestroyed: () => destroyed, webContents: { once: (_, handler) => handler() } },
      process: { env: { PRTS_DISABLE_AUTO_UPDATE: disabled } }, setTimeout,
      hotUpdate: { checkForUpdates: async options => calls.push([disabled, destroyed, options]) },
    });
  }
  t.mock.timers.tick(1499);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [[undefined, false, undefined]]);
});

test('preload forwards checks to trusted IPC and only explicit manual checks bypass cache', async t => {
  const urls = [], handlers = new Map();
  const opened = [];
  const manager = createHotUpdateManager({ ...workspace(t), product: { id: productId }, nativeVersion, publicKeyPem,
    openExternal: async url => opened.push(url),
    retryDelayMs: 0, fetchImpl: async raw => {
      const url = new URL(raw);
      urls.push(url);
      return url.pathname === '/v1/manifest.json'
        ? new Response(null, { status: 503 }) : Response.json({ schemaVersion: 1, product: productId });
    } });
  t.after(() => manager.dispose());
  const sender = {};
  manager.installHotUpdateIpc({ handle: (key, handler) => handlers.set(key, handler) }, event => event === sender);
  let api;
  require('node:vm').runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
    process,
    require: () => ({
      contextBridge: { exposeInMainWorld: (_, value) => { api = value.hotUpdate; } },
      ipcRenderer: { invoke: (key, ...args) => handlers.get(key)(sender, ...args) },
    }),
  });
  assert.equal(api.mirrorChyanSafeRedirect, true);
  assert.equal(handlers.get('hot-update-check')({}, { manual: true }), undefined);
  assert.equal(handlers.get('hot-update-open-official')({}, 'quark'), undefined);
  assert.equal(await api.openOfficialDownload('https://example.org/'), false);
  assert.equal(await api.openOfficialDownload('quark'), true);
  assert.equal(await api.openOfficialDownload('github'), true);
  assert.deepEqual(opened, ['https://pan.quark.cn/s/1a3556488849', 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest']);
  for (const options of [{ manual: false }, { manual: true }, undefined]) {
    urls.length = 0;
    assert.equal((await api.check(options)).status, 'up-to-date');
    assert.equal(urls.length, 2);
    assert.equal(urls[0].pathname, '/v1/manifest.json');
    assert.match(urls[1].pathname, /^\/manifests\//);
    for (const url of urls) assert.equal(url.searchParams.has('_t'), options?.manual === true);
  }
});

test('localhost manifest checks stay local, and an explicit OSS base can serve a static manifest', async t => {
  for (const custom of [false, true]) {
    const calls = [];
    const manager = createHotUpdateManager({ ...workspace(t), product: { id: productId }, nativeVersion, publicKeyPem,
      allowLocalhost: true, manifestUrl: 'http://localhost:4949/v1/manifest.json', retryDelayMs: 0,
      ossManifestBaseUrl: custom ? 'http://localhost:4950' : undefined,
      fetchImpl: async raw => {
        calls.push(new URL(raw));
        return calls.at(-1).port === '4950' ? Response.json({ schemaVersion: 1, product: productId }) : new Response(null, { status: 503 });
      } });
    t.after(() => manager.dispose());
    assert.equal((await manager.checkForUpdates()).status, custom ? 'up-to-date' : 'error');
    assert.deepEqual(calls.map(url => url.host), ['localhost:4949', custom ? 'localhost:4950' : 'localhost:4949']);
  }
});

test('rebuilding a native shell with a new builtinBuildId discards stale same-version UI slots while preserving matching slots', (t) => {
  const fixture = workspace(t);
  fs.mkdirSync(fixture.builtinDistDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'index.html'), '<h1>builtin v1</h1>');
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'product.json'), JSON.stringify({ id: productId, builtinBuildId: 'build-aaaa1111' }));

  const slot = fixture.makeSlot('2.1.0-p17');
  fixture.writeSaved({ activeUi: { ...slot, builtinBuildId: 'build-aaaa1111' } });
  assert.equal(resolveActiveUiRoot({ ...fixture, productId, nativeVersion }).uiRoot, slot.slotDir);

  // Simulate reinstalling a newly rebuilt 2.1.0 EXE whose built-in dist has a newer builtinBuildId
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'product.json'), JSON.stringify({ id: productId, builtinBuildId: 'build-bbbb2222' }));
  const selected = resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  assert.equal(selected.uiRoot, fixture.builtinDistDir);
  assert.equal(selected.activeKind, 'builtin');
  assert.equal(fixture.getSaved().activeUi, undefined);
});

test('startup state write failure uses builtin for this run without activating or losing any saved slot', async t => {
  const fixture = workspace(t);
  fs.mkdirSync(fixture.builtinDistDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'product.json'), JSON.stringify({ id: productId, builtinBuildId: 'current' }));
  const slot = { ...fixture.makeSlot('2.1.0-p2'), builtinBuildId: 'current' };
  const previousUi = { ...fixture.makeSlot('2.1.0-p1'), builtinBuildId: 'current' };
  const rename = fs.renameSync;
  let blocked = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (blocked && to === fixture.stateFile) throw Object.assign(new Error('read-only state'), { code: 'EPERM' });
    return rename(from, to);
  });
  const traces = [];
  let restarts = 0, requests = 0;
  const options = {
    ...fixture, product: { id: productId }, nativeVersion, publicKeyPem,
    logStartup: (event, err) => traces.push([event, err?.code]),
    relaunchApp: () => restarts++, fetchImpl: async () => { requests++; throw new Error('offline'); },
  };
  for (const [saved, expected] of [
    [{ activeUi: { ...slot, builtinBuildId: 'previous' } }, 'builtin'],
    [{ activeUi: slot, previousUi }, 'stable'],
    [{ activeUi: { ...slot, failures: 3 }, previousUi }, 'stable'],
    [{ pendingUi: slot, activeUi: previousUi }, 'pending'],
  ]) {
    fixture.writeSaved(saved);
    const original = fs.readFileSync(fixture.stateFile);
    blocked = true;
    const manager = createHotUpdateManager(options);
    try {
      assert.equal(manager.getUiRoot(), fixture.builtinDistDir);
      assert.equal(manager.getActiveUiDir(), null);
      const current = manager.confirmHealthy();
      assert.equal(current.activeKind, 'builtin');
      assert.equal(current.uiVersion, nativeVersion);
      assert.equal(current.status, 'error');
      assert.equal(current.stagedUiVersion, null);
      assert.equal(current.previousUiVersion, null);
      assert.equal(manager.handleRendererGone({ reloadInProcess: false }), false);
      await manager.checkForUpdates();
      blocked = false;
      manager.applyAndRestart();
      manager.rollbackToPrevious();
      assert.deepEqual(fs.readFileSync(fixture.stateFile), original);
      assert.equal(fs.readdirSync(fixture.root).some(name => name.endsWith('.tmp')), false);
    } finally { manager.dispose(); }
    const retry = createHotUpdateManager(options);
    assert.equal(retry.getPublicState().activeKind, expected);
    retry.dispose();
  }
  assert.equal(requests, 0);
  assert.equal(restarts, 0);
  assert.deepEqual(traces.filter(([name]) => name === 'hot-update-startup-write-failed'),
    Array(4).fill(['hot-update-startup-write-failed', 'EPERM']));
});

test('builtinMinUiByNative prevents newly rebuilt same-version base shell from downgrading to older online patches while accepting newer patches', async (t) => {
  const fixture = workspace(t);
  fs.mkdirSync(fixture.builtinDistDir, { recursive: true });
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'index.html'), '<h1>builtin 2.1.0 post-p17</h1>');
  fs.writeFileSync(path.join(fixture.builtinDistDir, 'product.json'), JSON.stringify({
    id: productId,
    builtinBuildId: 'build-post-p17',
    desktop: { builtinMinUiByNative: { [nativeVersion]: '2.1.0-p17' } },
  }));

  // Even if a slot <= 2.1.0-p17 bears the matching builtinBuildId, validSlot rejects it
  const staleSlot = fixture.makeSlot('2.1.0-p17');
  fixture.writeSaved({ activeUi: { ...staleSlot, builtinBuildId: 'build-post-p17' } });
  const boot = resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  assert.equal(boot.activeKind, 'builtin');
  assert.equal(boot.uiRoot, fixture.builtinDistDir);

  const oldPatchBytes = createZipBuffer([
    { name: 'index.html', data: '<h1>old p17</h1>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
  ]);
  const newPatchBytes = createZipBuffer([
    { name: 'index.html', data: '<h1>new p18</h1>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
  ]);
  let servedUi = signEntry('ui', '2.1.0-p17', oldPatchBytes);

  const manager = createHotUpdateManager({
    product: { id: productId },
    userDataDir: fixture.userDataDir,
    builtinDistDir: fixture.builtinDistDir,
    nativeVersion,
    publicKeyPem,
    manifestUrl: `${origin}/v1/manifest.json`,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('/v1/manifest.json')) {
        return new Response(JSON.stringify({ schemaVersion: 1, product: productId, ui: servedUi, native: null, data: null }), { status: 200 });
      }
      if (u.endsWith('/2.1.0-p18')) {
        return new Response(newPatchBytes, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    },
    relaunchApp: () => {},
  });
  t.after(() => manager.dispose());

  // 1. Live manifest serving 2.1.0-p17 must NOT be reported as an available update
  const checkOld = await manager.checkForUpdates();
  assert.equal(checkOld.status, 'up-to-date');
  assert.equal(checkOld.availableUi, null);

  // 2. When 2.1.0-p18 is published later, it IS detected, staged, and accepted on restart
  servedUi = signEntry('ui', '2.1.0-p18', newPatchBytes);
  const checkNew = await manager.checkForUpdates();
  assert.equal(checkNew.status, 'available');
  assert.equal(checkNew.availableUi?.version, '2.1.0-p18');

  const staged = await manager.downloadAndStageUi();
  assert.equal(staged.status, 'ready-to-restart');
  assert.equal(staged.stagedUiVersion, '2.1.0-p18');

  const restarted = resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  assert.equal(restarted.activeKind, 'pending');
  assert.equal(restarted.uiVersion, '2.1.0-p18');
});

test('active stable UI rolls back to previousUi after 3 consecutive unconfirmed startups, then cascades to builtin', (t) => {
  const fixture = workspace(t);
  const select = () => resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  const prev = fixture.makeSlot('2.1.0-p1');
  const active = fixture.makeSlot('2.1.0-p2');
  fixture.writeSaved({ activeUi: { ...active, status: 'stable', failures: 0 }, previousUi: { ...prev, status: 'stable', failures: 0 } });

  // 3 consecutive unconfirmed boots stay on activeUi (1, 2, 3)
  for (const expectedFailures of [1, 2, 3]) {
    const boot = select();
    assert.equal(boot.activeKind, 'stable');
    assert.equal(boot.uiRoot, active.slotDir);
    assert.equal(boot.uiVersion, '2.1.0-p2');
    assert.equal(boot.rolledBack, false);
    assert.equal(fixture.getSaved().activeUi.failures, expectedFailures);
  }

  // 4th boot rolls back activeUi to previousUi (p1), starting p1's boot count at 1
  const rolledToPrev = select();
  assert.equal(rolledToPrev.activeKind, 'stable');
  assert.equal(rolledToPrev.uiRoot, prev.slotDir);
  assert.equal(rolledToPrev.uiVersion, '2.1.0-p1');
  assert.equal(rolledToPrev.rolledBack, true);
  assert.equal(fixture.getSaved().previousUi, undefined);
  assert.equal(fixture.getSaved().activeUi.version, '2.1.0-p1');
  assert.equal(fixture.getSaved().activeUi.failures, 1);
  assert.equal(fixture.getSaved().lastRollbackReason, 'active-startup-failure-limit');

  // If restored p1 ALSO fails 3 consecutive startups (failures 1 -> 2 -> 3 -> rollback), cascades to builtin
  assert.equal(select().uiRoot, prev.slotDir);
  assert.equal(fixture.getSaved().activeUi.failures, 2);
  assert.equal(select().uiRoot, prev.slotDir);
  assert.equal(fixture.getSaved().activeUi.failures, 3);
  const rolledToBuiltin = select();
  assert.deepEqual(rolledToBuiltin, {
    uiRoot: fixture.builtinDistDir,
    activeKind: 'builtin',
    uiVersion: nativeVersion,
    rolledBack: true,
  });
  assert.equal(fixture.getSaved().activeUi, undefined);
  assert.equal(fixture.getSaved().lastRollbackReason, 'active-startup-failure-limit');
});

// Run the production listener, including the options passed to both recovery paths.
// Only the Electron window/process boundary is simulated.
function rendererBoot(t, fixture, args = []) {
  const argv = ['prts.exe', ...args];
  const safeGpuMode = isSafeGpuMode({ argv });
  const noSandboxMode = safeGpuMode || isNoSandboxMode({ argv });
  const reloads = [], relaunches = [], steps = [];
  const mainWindow = { webContents: new EventEmitter(), isDestroyed: () => false, loadURL: url => reloads.push(url) };
  const manager = createHotUpdateManager({
    ...fixture, product: { id: productId }, nativeVersion, publicKeyPem, getMainWindow: () => mainWindow,
  });
  t.after(() => manager.dispose());
  const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8');
  const start = source.indexOf("mainWindow.webContents.on('render-process-gone'");
  const end = source.indexOf("mainWindow.webContents.on('did-fail-load'", start);
  assert.ok(start >= 0 && end > start);
  runInNewContext(source.slice(start, end), {
    mainWindow, mainWindowShown: false, safeGpuMode, noSandboxMode, hasRelaunchedForGpu: false, isQuitting: false,
    rendererRecoverCount: 0, lastRendererCrashAt: 0, process: { argv }, logStartup() {}, setTimeout,
    app: { releaseSingleInstanceLock() {}, relaunch: ({ args }) => relaunches.push(args), exit: code => assert.equal(code, 0) },
    buildNoSandboxRelaunchArgs, buildSafeGpuRelaunchArgs,
    hotUpdate: {
      handleRendererGone(options) {
        const handled = manager.handleRendererGone(options);
        steps.push({ ...options, handled });
        return handled;
      },
    },
    resolveRenderProcessGoneAction(details, options) {
      const action = resolveRenderProcessGoneAction(details, options);
      steps.push(action);
      return action;
    },
  });
  function crash() {
    steps.length = 0;
    mainWindow.webContents.emit('render-process-gone', {}, { reason: 'launch-failed', exitCode: 18 });
    return steps;
  }
  return { manager, crash, reloads, relaunches, safeGpuMode, noSandboxMode };
}

function bootThroughGpuRecovery(t) {
  const fixture = workspace(t);
  const prev = fixture.makeSlot('2.1.0-p1');
  const active = fixture.makeSlot('2.1.0-p2');
  fixture.writeSaved({ activeUi: { ...active, status: 'stable', failures: 0 }, previousUi: { ...prev, status: 'stable', failures: 0 } });
  let boot = rendererBoot(t, fixture);
  for (const [failures, action] of [[1, 'relaunch-no-sandbox'], [2, 'relaunch-safe-gpu']]) {
    assert.equal(boot.safeGpuMode, false);
    assert.equal(boot.noSandboxMode, failures === 2);
    assert.deepEqual(boot.crash(), [{ reloadInProcess: false, handled: false }, action]);
    assert.deepEqual(fixture.getSaved().activeUi, { ...active, status: 'stable', failures });
    assert.deepEqual(boot.reloads, []);
    assert.equal(boot.relaunches.length, 1);
    boot.manager.dispose();
    boot = rendererBoot(t, fixture, boot.relaunches[0]);
  }
  assert.equal(boot.safeGpuMode, true);
  assert.equal(fixture.getSaved().activeUi.failures, 3);
  return { fixture, active, prev, ...boot };
}

test('stable UI survives both renderer relaunches and resets failures on confirmHealthy', t => {
  const { fixture, active, manager, reloads } = bootThroughGpuRecovery(t);
  const confirmed = manager.confirmHealthy();
  assert.equal(confirmed.activeKind, 'stable');
  assert.equal(confirmed.uiVersion, active.version);
  assert.deepEqual(fixture.getSaved().activeUi, { ...active, status: 'stable', failures: 0 });
  assert.equal(manager.handleRendererGone({ reloadInProcess: false }), false);
  assert.equal(manager.handleRendererGone({ reloadInProcess: true }), false);
  assert.deepEqual(reloads, []);
  manager.dispose();

  // Next cold start begins fresh at failures = 1 (no rollback)
  const { manager: m4 } = rendererBoot(t, fixture);
  assert.equal(m4.getUiRoot(), active.slotDir);
  assert.equal(fixture.getSaved().activeUi.failures, 1);
});

test('third renderer launch failure restores previous UI before another recovery decision', t => {
  const { fixture, prev, manager, crash, reloads, relaunches } = bootThroughGpuRecovery(t);
  assert.deepEqual(crash(), [{ reloadInProcess: false, handled: true }]);
  assert.equal(manager.getUiRoot(), prev.slotDir);
  assert.equal(fixture.getSaved().lastRollbackReason, 'active-renderer-gone');
  assert.deepEqual(fixture.getSaved().activeUi, { ...prev, status: 'stable', failures: 1 });
  assert.deepEqual(reloads, ['prts://app/']);
  assert.deepEqual(relaunches, []);
});

test('pending UI renderer launch failure rolls back before sandbox or GPU relaunch', t => {
  const fixture = workspace(t);
  const active = fixture.makeSlot('2.1.0-p1');
  fixture.writeSaved({ activeUi: active, pendingUi: fixture.makeSlot('2.1.0-p2') });
  const { manager, crash, reloads, relaunches } = rendererBoot(t, fixture);
  assert.equal(manager.getPublicState().activeKind, 'pending');
  assert.deepEqual(crash(), [{ reloadInProcess: false, handled: true }]);
  assert.equal(manager.getUiRoot(), active.slotDir);
  assert.equal(fixture.getSaved().pendingUi, undefined);
  assert.equal(fixture.getSaved().lastRollbackReason, 'renderer-gone');
  assert.deepEqual(reloads, ['prts://app/']);
  assert.deepEqual(relaunches, []);
});

test('safe GPU renderer launch failure counts a delayed stable retry only after recovery returns none', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = workspace(t);
  fixture.writeSaved({ activeUi: fixture.makeSlot('2.1.0-p1') });
  const { crash, reloads, relaunches, safeGpuMode } = rendererBoot(t, fixture, ['--prts-safe-gpu']);
  assert.equal(safeGpuMode, true);
  assert.equal(fixture.getSaved().activeUi.failures, 1);
  assert.deepEqual(crash(), [{ reloadInProcess: false, handled: false }, 'none', { reloadInProcess: true, handled: true }]);
  t.mock.timers.tick(249);
  assert.deepEqual(reloads, []);
  t.mock.timers.tick(1);
  assert.equal(fixture.getSaved().activeUi.failures, 2);
  assert.deepEqual(reloads, ['prts://app/']);
  assert.deepEqual(relaunches, []);
});

test('unconfirmed active UI rolls back immediately on 3rd-attempt renderer crash and corrupt slot falls back to previousUi', (t) => {
  const fixture = workspace(t);
  const prev = fixture.makeSlot('2.1.0-p1');
  const active = fixture.makeSlot('2.1.0-p2');
  fixture.writeSaved({ activeUi: { ...active, status: 'stable', failures: 2 }, previousUi: { ...prev, status: 'stable', failures: 0 } });
  const reloads = [];
  const manager = createHotUpdateManager({
    ...fixture,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    getMainWindow: () => ({ loadURL: (url) => reloads.push(url) }),
  });
  t.after(() => manager.dispose());
  assert.equal(fixture.getSaved().activeUi.failures, 3);
  assert.equal(manager.handleRendererGone(), true);
  assert.equal(manager.getUiRoot(), prev.slotDir);
  assert.equal(manager.getPublicState().activeKind, 'stable');
  assert.equal(manager.getPublicState().uiVersion, '2.1.0-p1');
  assert.equal(manager.getPublicState().lastRollbackReason, 'active-renderer-gone');
  assert.deepEqual(reloads, ['prts://app/']);
  manager.dispose();

  // If no previousUi exists, 3rd-attempt renderer crash rolls back to builtin
  fixture.writeSaved({ activeUi: { ...prev, status: 'stable', failures: 2 } });
  const manager2 = createHotUpdateManager({
    ...fixture,
    product: { id: productId },
    nativeVersion,
    publicKeyPem,
    getMainWindow: () => ({ loadURL: (url) => reloads.push(url) }),
  });
  t.after(() => manager2.dispose());
  assert.equal(manager2.handleRendererGone(), true);
  assert.equal(manager2.getUiRoot(), fixture.builtinDistDir);
  assert.equal(manager2.getPublicState().activeKind, 'builtin');
  assert.equal(manager2.getPublicState().lastRollbackReason, 'active-renderer-gone');
  manager2.dispose();

  // Corrupt activeUi (missing index.html) falls back cleanly to valid previousUi
  const goodPrev = fixture.makeSlot('2.1.0-p3');
  const brokenActive = fixture.makeSlot('2.1.0-p4');
  fs.unlinkSync(path.join(brokenActive.slotDir, 'index.html'));
  fixture.writeSaved({ activeUi: brokenActive, previousUi: goodPrev });
  const recovered = resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  assert.equal(recovered.uiRoot, goodPrev.slotDir);
  assert.equal(recovered.activeKind, 'stable');
  assert.equal(recovered.rolledBack, true);
  assert.equal(fixture.getSaved().lastRollbackReason, 'active-slot-invalid');
});

test('unsigned config, non-Ed25519 keys, and incompatible min/maxNativeVersion slots are strictly rejected', async (t) => {
  const fixture = workspace(t);
  const zip = createZipBuffer([
    { name: 'index.html', data: '<p>ok</p>' },
    { name: 'product.json', data: JSON.stringify({ id: productId }) },
  ]);
  const signedUi = signEntry('ui', '2.1.0-p9', zip);
  const { signature: _omitted, ...unsignedUi } = signedUi;
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPem = rsa.publicKey.export({ type: 'spki', format: 'pem' });

  for (const [label, pem, uiEntry] of [
    ['missing-signature', publicKeyPem, unsignedUi],
    ['missing-pubkey', '', signedUi],
    ['non-ed25519-pubkey', rsaPem, signedUi],
  ]) {
    const f = workspace(t);
    const manager = createHotUpdateManager({
      ...f,
      product: { id: productId },
      nativeVersion,
      publicKeyPem: pem,
      fetchImpl: async () => Response.json({ schemaVersion: 1, product: productId, ui: uiEntry }),
    });
    t.after(() => manager.dispose());
    const state = await manager.checkForUpdates();
    assert.equal(state.availableUi, null, label);
  }

  // Slot with tampered minNativeVersion > nativeVersion or maxNativeVersion < nativeVersion is discarded
  const badMinSlot = { ...fixture.makeSlot('2.1.0-p5'), minNativeVersion: '2.2.0' };
  const badMaxSlot = { ...fixture.makeSlot('2.1.0-p6'), maxNativeVersion: '2.0.0' };
  fixture.writeSaved({ activeUi: badMinSlot, previousUi: badMaxSlot });
  const selected = resolveActiveUiRoot({ ...fixture, productId, nativeVersion });
  assert.equal(selected.activeKind, 'builtin');
  assert.equal(selected.uiRoot, fixture.builtinDistDir);
  assert.deepEqual(fixture.getSaved(), {});

  // activeData with maxNativeVersion < nativeVersion is not loaded
  fs.mkdirSync(path.join(fixture.root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(fixture.root, 'data', '1.0.0.json'), JSON.stringify({ announcement: 'stale' }));
  fixture.writeSaved({
    activeData: { product: productId, version: '1.0.0', minNativeVersion: '2.0.0', maxNativeVersion: '2.0.9' },
  });
  const dataMgr = createHotUpdateManager({ ...fixture, product: { id: productId }, nativeVersion, publicKeyPem });
  t.after(() => dataMgr.dispose());
  assert.equal(dataMgr.getPublicState().activeData, null);
});


test('same-process stable launch crashes restore previous UI and refresh native rules only once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = workspace(t);
  const prev = f.makeSlot('2.1.0-p1');
  const active = f.makeSlot('2.1.0-p2');
  f.writeSaved({ activeUi: active, previousUi: prev });
  let loads = 0, refreshes = 0;
  const manager = createHotUpdateManager({ ...f, product: { id: productId }, nativeVersion, publicKeyPem,
    getMainWindow: () => ({ loadURL: () => ++loads }), onUiRootChanged: () => ++refreshes });
  t.after(() => manager.dispose());
  for (let i = 0; i < 2; i++) {
    assert.equal(manager.handleRendererGone({ reloadInProcess: false }), false);
    assert.equal(manager.handleRendererGone({ reloadInProcess: true }), true);
    assert.equal(manager.handleRendererGone({ reloadInProcess: true }), true);
    assert.equal(loads, i);
    t.mock.timers.tick(250);
    assert.equal(f.getSaved().activeUi.failures, i + 2);
    assert.equal(loads, i + 1);
  }
  assert.equal(manager.handleRendererGone({ reloadInProcess: false }), true);
  assert.equal(manager.getUiRoot(), prev.slotDir);
  assert.equal(loads, 3);
  assert.equal(refreshes, 1);
  manager.confirmHealthy();
  assert.equal(manager.handleRendererGone({ reloadInProcess: true }), false);
});

test('disabled updates ignore cached official slots and never contact official update sources', async t => {
  const f = workspace(t);
  f.writeSaved({ activeUi: f.makeSlot('2.1.0-p1') });
  const calls = [];
  const manager = createHotUpdateManager({
    ...f,
    product: {
      id: productId,
      updates: { enabled: false, reason: 'fork' },
      mirrorchyan: {
        desktop: { rid: 'prts-stronghold', os: 'win', arch: 'x64', channel: 'stable' },
      },
    },
    nativeVersion,
    publicKeyPem,
    manifestUrl: 'https://api.prts325.top/v1/manifest.json',
    fetchImpl: async (...args) => { calls.push(args); throw new Error('network disabled'); },
    directFetchImpl: async (...args) => { calls.push(args); throw new Error('network disabled'); },
  });
  t.after(() => manager.dispose());

  const state = manager.getPublicState();
  assert.equal(manager.isDisabled(), true);
  assert.equal(state.updatesDisabled, true);
  assert.equal(state.activeKind, 'builtin');
  assert.equal(manager.getUiRoot(), f.builtinDistDir);
  assert.equal(state.availableUi, null);
  assert.equal(state.nativeUpdate, null);
  assert.equal(state.mirrorchyan.configured, false);

  await manager.checkForUpdates({ manual: true });
  await manager.downloadAndStageUi();
  assert.equal(calls.length, 0);
  assert.equal(manager.getPublicState().status, 'idle');
});
