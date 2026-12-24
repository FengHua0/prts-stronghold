'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { getEventListeners, once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

if (!process.versions.electron) {
  require('node:test').test('real Electron: single-use redirects, Range resume and cancellation', () => {
    const work = path.resolve(__dirname, '../work');
    fs.mkdirSync(work, { recursive: true });
    const dir = fs.mkdtempSync(path.join(work, 'mc-'));
    const env = { ...process.env };
    delete env.PORTABLE_EXECUTABLE_DIR;
    delete env.PORTABLE_EXECUTABLE_FILE;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.PRTS_HOT_UPDATE_MANIFEST_URL;
    delete env.PRTS_MIRRORCHYAN_RID;
    try {
      require('esbuild').buildSync({
        entryPoints: [path.join(__dirname, 'electron-update-panel.tsx')], bundle: true, globalName: 'panel',
        outfile: path.join(dir, 'panel.js'), loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
      });
      const output = require('node:child_process').execFileSync(require('electron'), [__filename, dir], {
        env, windowsHide: true, encoding: 'utf8', timeout: 60000,
      });
      assert.match(output, /Electron regression passed/);
      console.log(output.trim());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });
} else {
  const { app } = require('electron');
  const dir = process.argv[2];
  app.setPath('userData', dir);
  app.disableHardwareAcceleration();
  const fail = error => {
    console.error(error);
    app.exit(1);
  };
  process.on('uncaughtException', fail);
  process.on('unhandledRejection', fail);
  app.whenReady().then(() => run(dir)).then(() => {
    console.log(`Electron regression passed (${process.versions.electron})`);
    app.exit(0);
  }, fail);
}

async function run(dir) {
  const { electronFetch } = require('../electron/electron-manual-fetch.cjs');
  const { createMirrorChyan } = require('../electron/mirrorchyan.cjs');
  const binary = crypto.randomBytes(8 * 1024 * 1024);
  const sha256 = crypto.createHash('sha256').update(binary).digest('hex');
  const hits = new Map();
  const ranges = [];
  const closed = new Map();
  const ticketRequest = Promise.withResolvers();
  const dataRequest = Promise.withResolvers();
  let manifest;
  const server = http.createServer((req, res) => {
    const route = new URL(req.url, base).pathname;
    hits.set(route, (hits.get(route) || 0) + 1);
    res.setHeader('Cache-Control', 'no-store');
    const redirect = location => res.writeHead(302, { Location: location, 'X-Hop': ['one', 'two'] }).end();
    if (route === '/api/resources/cross/latest') return redirect(otherOrigin + '/forbidden');
    if (route.startsWith('/api/resources/')) {
      let ticket = '/ticket';
      if (route.includes('/refresh/')) ticket = hits.get(route) === 1 ? '/expired' : '/fresh';
      if (route.includes('/disk/')) ticket = '/disk-error';
      if (route.includes('/gate/')) ticket = '/gate-ticket';
      return res.end(JSON.stringify({ code: 0, data: {
        version_name: '3.25.0', url: base + ticket, sha256, filesize: binary.length,
      } }));
    }
    if (route === '/expired') return res.writeHead(410).end();
    if (route === '/gate-ticket') return ticketRequest.resolve(res);
    if (route === '/ticket') return redirect('/cdn/pkg.exe');
    if (route === '/fresh') return redirect('/cdn/fresh.exe');
    if (route.startsWith('/cdn/')) return res.end(binary);
    if (route === '/manifest') return res.end(JSON.stringify(manifest));
    if (route === '/patch' || route === '/partial') {
      ranges.push([route, req.headers.range]);
      if (route === '/partial') return res.writeHead(206, { 'Content-Range': `bytes 4096-${binary.length - 1}/${binary.length}` }).end(binary.subarray(4096));
      if (req.headers.range) return redirect('/partial');
      res.writeHead(200, { 'Content-Length': binary.length, 'Accept-Ranges': 'bytes' });
      res.write(binary.subarray(0, 4096)); // 保持首段挂起，触发真实热更续传。
      dataRequest.resolve();
      return;
    }
    if (route === '/redirect') return redirect('/unexpected');
    if (route === '/broken') {
      res.writeHead(200, { 'Content-Length': 32768 });
      res.write(binary.subarray(0, 4096));
      return setTimeout(() => res.destroy(), 50);
    }
    if (['/cancel', '/abort', '/waiting', '/disk-error'].includes(route)) {
      closed.set(route, once(res, 'close'));
      if (route !== '/waiting') res.write(binary.subarray(0, 4096));
      return;
    }
    res.writeHead(404).end();
  });
  const other = http.createServer((_req, res) => {
    hits.set('/forbidden', 1);
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  other.listen(0, '127.0.0.1');
  await Promise.all([once(server, 'listening'), once(other, 'listening')]);
  const base = `http://127.0.0.1:${server.address().port}`;
  const otherOrigin = `http://127.0.0.1:${other.address().port}`;
  const options = { userDataDir: dir, nativeVersion: '3.2.5', allowLocalhost: true, fetchImpl: electronFetch };
  const mirror = (rid, userDataDir = dir) => createMirrorChyan({
    ...options, userDataDir, product: { id: rid }, configOverride: { apiBase: base, rid, os: 'win', arch: 'x64' },
  });
  for (const rid of ['single', 'refresh']) {
    const client = mirror(rid);
    assert.equal((await client.setCdk('local-test')).canDownload, true);
    const result = await client.download();
    assert.equal(result.status, 'ready');
    assert.equal(result.downloadedBytes, binary.length);
    const file = fs.readFileSync(path.join(dir, 'hot-update/native-downloads', result.stagedFileName));
    assert.equal(crypto.createHash('sha256').update(file).digest('hex'), sha256);
    assert.equal(hits.get(`/api/resources/${rid}/latest`), rid === 'single' ? 1 : 2);
  }
  for (const route of ['/ticket', '/cdn/pkg.exe', '/expired', '/fresh', '/cdn/fresh.exe']) {
    assert.equal(hits.get(route), 1, route);
    console.log(route, hits.get(route));
  }
  assert.equal((await mirror('cross').check()).status, 'error');
  assert.equal(hits.get('/api/resources/cross/latest'), 1);
  assert.equal(hits.has('/forbidden'), false);

  // 将已有普通文件当作目录，真实触发响应到达后无法创建下载目录。
  const disk = mirror('disk', path.join(dir, 'panel.js'));
  await disk.check();
  assert.equal((await disk.download()).status, 'error');
  assert.equal(hits.get('/disk-error'), 1);
  await closed.get('/disk-error');

  const { buildCanonicalSignPayload, createHotUpdateManager } = require('../electron/hot-update.cjs');
  const { installRenderModeIpc } = require('../electron/startup-guard.cjs');
  const { createReportStore } = require('../electron/report-store.cjs');
  const handlers = new Map();
  const ipcMain = new (require('node:events').EventEmitter)();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  const event = { sender: { send: (_, id) => ipcMain.emit('render-mode-flushed', event, id, true) } };
  const trusted = e => e === event;
  const reportStore = createReportStore({ userDataDir: dir, defaultDir: path.join(dir, 'reports'), asyncIo: true });
  const installing = Promise.withResolvers();
  const finishInstall = Promise.withResolvers();
  const native = createHotUpdateManager({
    ...options, product: { id: 'gate' }, builtinDistDir: path.join(dir, 'dist'),
    configOverride: { apiBase: base, rid: 'gate', os: 'win', arch: 'x64' },
    app: { getPath: () => dir }, shell: { openPath: () => { installing.resolve(); return finishInstall.promise; } },
  });
  native.installHotUpdateIpc(ipcMain, trusted);
  let confirms = 0, downloading;
  function guard(hotUpdate) {
    installRenderModeIpc({
      app: { relaunch: () => assert.fail('interrupted download'), quit: () => assert.fail('unexpected quit') },
      ipcMain, mainWindow: {}, userDataDir: dir, startupPrefs: {}, reportStore, hotUpdate,
      isTrustedMainSender: trusted, storageManager: { isMigrating: () => false }, isQuitting: () => false,
      dialog: { showMessageBox: async () => {
        confirms++;
        downloading = handlers.get('hot-update-mirrorchyan-download')(event);
        await ticketRequest.promise;
        return { response: 1 };
      } },
    });
    return () => handlers.get('render-mode-restart')(event, 'compat');
  }
  const restart = guard(native);
  await handlers.get('hot-update-mirrorchyan-set-cdk')(event, 'local-test');
  assert.match(await restart(), /更新/, 'download started while confirming');
  assert.equal(native.getPublicState().mirrorchyan.status, 'downloading');
  assert.match(await restart(), /更新/, 'download already running');
  assert.equal(confirms, 1);
  (await ticketRequest.promise).end(binary);
  assert.equal((await downloading).mirrorchyan.status, 'ready');
  assert.equal(hits.get('/gate-ticket'), 1);
  const install = handlers.get('hot-update-mirrorchyan-install')(event);
  await installing.promise;
  assert.equal(native.getPublicState().mirrorchyan.status, 'ready');
  assert.match(await restart(), /更新/, 'install verification or handoff in progress');
  finishInstall.resolve('test canceled');
  await install;
  assert.equal(native.isDownloadActive(), false);
  native.dispose();

  const keys = crypto.generateKeyPairSync('ed25519');
  const data = { kind: 'data', product: 'test', version: '3.2.5-p1', minNativeVersion: options.nativeVersion,
    url: base + '/patch', size: binary.length };
  binary.fill(32);
  binary.write('{"resumed":true}');
  data.sha256 = crypto.createHash('sha256').update(binary).digest('hex');
  data.signature = crypto.sign(null, Buffer.from(buildCanonicalSignPayload(data)), keys.privateKey).toString('base64');
  manifest = { schemaVersion: 1, product: 'test', data };
  const manager = createHotUpdateManager({
    ...options, product: { id: 'test' }, builtinDistDir: path.join(dir, 'dist'),
    publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }),
    manifestUrl: base + '/manifest', stallTimeoutMs: 500,
  });
  const restartDuringData = guard(manager);
  const checking = manager.checkForUpdates();
  await dataRequest.promise;
  assert.equal(manager.getPublicState().status, 'checking');
  assert.match(await restartDuringData(), /更新/);
  assert.equal(confirms, 1);
  const result = await checking;
  assert.equal(manager.isDownloadActive(), false);
  console.log('Renderer restart blocked during single-use package download, install and checking/data');
  manager.dispose();
  assert.equal(result.activeData?.resumed, true, result.error);
  assert.deepEqual(ranges, [['/patch', undefined], ['/patch', 'bytes=4096-'], ['/partial', 'bytes=4096-']]);
  console.log('Range 4096 + 302 + 206 verified');

  const controller = new AbortController();
  const { signal } = controller;
  const fetchOnce = route => electronFetch(base + route, { redirect: 'manual', signal });
  assert.equal(await (await electronFetch(base + '/manifest')).text(), JSON.stringify(manifest));
  const full = await fetchOnce('/manifest');
  assert.equal((await new Response(full.body).json()).product, 'test');
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  const redirect = await fetchOnce('/redirect');
  assert.equal(redirect.status, 302);
  assert.equal(redirect.ok, false);
  assert.equal(redirect.headers.get('location'), base + '/unexpected');
  assert.equal(redirect.headers.get('x-hop'), 'one, two');
  assert.equal(redirect.body, null);
  assert.equal(hits.has('/unexpected'), false);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  const broken = await fetchOnce('/broken');
  await assert.rejects(new Response(broken.body).arrayBuffer(), /ERR_CONTENT_LENGTH_MISMATCH/);
  const cancel = await fetchOnce('/cancel');
  await cancel.body.cancel();
  await closed.get('/cancel');
  assert.equal(getEventListeners(signal, 'abort').length, 0);
  const reader = (await fetchOnce('/abort')).body.getReader();
  assert.ok((await reader.read()).value.length);
  const pending = reader.read();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await closed.get('/abort');
  await assert.rejects(fetchOnce('/never'), { name: 'AbortError' });
  assert.equal(hits.has('/never'), false);
  const waiting = new AbortController();
  const started = once(server, 'request');
  const beforeHeaders = electronFetch(base + '/waiting', { redirect: 'manual', signal: waiting.signal });
  await started;
  waiting.abort();
  await assert.rejects(beforeHeaders, { name: 'AbortError' });
  await closed.get('/waiting');
  await new Promise(resolve => other.close(resolve));
  await assert.rejects(electronFetch(otherOrigin, { redirect: 'manual' }), /ERR_CONNECTION_REFUSED/);
  console.log('Cross-origin denied, network error, cancel and abort verified');
  server.close();

  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  await win.webContents.executeJavaScript(fs.readFileSync(path.join(dir, 'panel.js'), 'utf8'));
  for (const [args, expected] of [
    [['windows'], 'web'], [['windows', false], 'web'], [['windows', true], 'download'], [['android'], 'download'],
  ]) {
    const { label, calls } = await win.webContents.executeJavaScript(`panel.clickUpdate(...${JSON.stringify(args)})`);
    assert.match(label, expected === 'web' ? /前往 Mirror酱 网页高速下载/ : /一键覆盖更新/);
    assert.deepEqual(calls, [expected]);
    console.log('Click', args, calls);
  }
  const manual = await win.webContents.executeJavaScript('panel.manualFallback()');
  assert.deepEqual(manual.calls, ['stop','4.1.2','https://github.com/Tenkinoko-Hen/prts-stronghold/releases/tag/v4.1.2']);
  assert.match(manual.feedback, /已复制下载链接/);
  const link = 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/tag/v3.25.0';
  for (const platform of ['windows','android']) {
    for (const [mode, expected] of [['old',[link]],['new',['3.25.0']],['denied',['3.25.0',link]]]) {
      const result = await win.webContents.executeJavaScript(`panel.clickUpdate('${platform}',true,'${mode}')`);
      assert.deepEqual(result.calls,expected);
      if (mode !== 'new') assert.match(result.feedback,/已复制下载链接.*浏览器中粘贴打开/);
    }
  }
  win.destroy();
}
