const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { createCloudRoomCredentials, encryptCompanionFrame, decryptCompanionFrame } = require('../electron/companion-crypto.cjs');

test('PRTSCP01 authenticates room and header and interoperates with the mobile WebCrypto decoder', async () => {
  const { decryptCompanionFrameWeb } = await import('../src/mobile/cloudCompanionCrypto.ts');
  const creds = createCloudRoomCredentials();
  assert.match(creds.roomId, /^[a-f0-9]{32}$/);
  assert.match(creds.hostToken, /^[a-f0-9]{32}$/);
  assert.match(creds.keyBase64Url, /^[A-Za-z0-9_-]{43}$/);
  for (const [i, snapshot] of [{ ok: true }, { guide: '中文'.repeat(10000) }].entries()) {
    const frame = encryptCompanionFrame({ ...creds, frameSeq: i + 1, snapshot });
    assert.equal(frame.toString('ascii', 0, 8), 'PRTSCP01');
    assert.deepEqual(frame.subarray(16, 20), creds.noncePrefix);
    assert.deepEqual(frame.subarray(8, 16), frame.subarray(20, 28));
    assert.deepEqual(await decryptCompanionFrameWeb(frame, creds.roomId, creds.keyBase64Url), { frameSeq: i + 1, payload: snapshot });
    assert.deepEqual(decryptCompanionFrame({ ...creds, frame }), snapshot);
    assert.throws(() => decryptCompanionFrame({ ...creds, frame, roomId: '0'.repeat(32) }));
    frame[frame.length - 1] ^= 1;
    assert.throws(() => decryptCompanionFrame({ ...creds, frame }));
  }
  const snapshot = { guide: 'current', report: { match: 4, rounds: { 1: 'x'.repeat(600000), 2: { hp: 4 } } } };
  const frame = encryptCompanionFrame({ ...creds, frameSeq: 3, snapshot });
  assert.ok(frame.length <= 32768);
  assert.deepEqual(decryptCompanionFrame({ ...creds, frame }), { guide: 'current', report: { match: 4, rounds: { 2: { hp: 4 } } } });
  assert.equal(snapshot.report.rounds[1].length, 600000);
});

test('cloud IPC pushes encrypted snapshots over WS, coalesces updates, falls back to HTTP and rotates credentials', async t => {
  const main = { isDestroyed: () => false, webContents: { mainFrame: { url: 'prts://app/' }, send() {} } };
  const sender = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  const handlers = new Map(), sockets = [], requests = [];
  class Socket extends EventTarget {
    frames = [];
    send(bytes) { this.frames.push(bytes); }
    close() { this.closed = true; }
  }
  const service = installLanSync({ mainWindow: main, product: { id: 'stronghold', name: 'unit' },
    ipcMain: { handle: (k, v) => handlers.set(k, v), removeHandler: k => handlers.delete(k) },
    options: { cloudApiBases: ['https://relay.example'], cloudPlazaOrigin: 'https://plaza.example',
      cloudWebSocketFactory(url) { const s = new Socket(); sockets.push({ s, url }); return s; },
      async cloudFetchImpl(url, init) { requests.push({ url, init }); return new Response(null, { headers: { 'X-PRTS-Peer-Count': '1' } }); } } });
  t.after(() => service.dispose());
  const enable = handlers.get('lan-sync-cloud-enable'), refresh = handlers.get('lan-sync-cloud-refresh');
  assert.throws(() => enable({}, true), /Forbidden/);
  assert.throws(() => refresh({}), /Forbidden/);
  const { cloudRelay: first } = enable(sender, true);
  assert.equal(first.status, 'connecting');
  assert.equal(first.plazaOrigin, 'https://plaza.example');
  const { s, url } = sockets[0];
  assert.equal(new URL(url).protocol, 'wss:');
  s.dispatchEvent(new Event('open'));
  s.dispatchEvent(new MessageEvent('message', { data: '{"type":"peers","peerCount":2}' }));
  assert.equal(service.getState().cloudRelay.peerCount, 2);
  const waitFor = async fn => {
    const deadline = Date.now() + 4500;
    while (!fn() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(fn());
  };
  await waitFor(() => s.frames.length === 1);
  for (const round of [3, 4, 5]) service.updateGuideState({ currentRound: round });
  await waitFor(() => s.frames.length === 2);
  const key = Buffer.from(first.keyBase64Url, 'base64url');
  assert.equal(decryptCompanionFrame({ roomId: first.roomId, keyBytes: key, frame: s.frames[1] }).guide.currentRound, 5);
  s.dispatchEvent(new Event('close'));
  await waitFor(() => requests.length === 1);
  assert.equal(requests[0].init.headers['X-PRTS-Host-Token'], new URL(url).searchParams.get('token'));
  assert.equal(requests[0].init.body.readBigUInt64BE(8), 3n);
  assert.equal(service.getState().cloudRelay.transport, 'http');
  const lan = await handlers.get('lan-sync-enable')(sender, true);
  for (const currentRound of [6, 7]) {
    service.updateGuideState({ currentRound });
    const local = await fetch(`http://127.0.0.1:${lan.port}/api/v1/state?pin=${lan.pin}`);
    assert.equal((await local.json()).guide.currentRound, currentRound);
  }
  assert.equal(requests.length, 1, 'LAN reads do not wait for the next cloud frame');
  const second = refresh(sender).cloudRelay;
  assert.notEqual(second.roomId, first.roomId);
  assert.notEqual(second.keyBase64Url, first.keyBase64Url);
  await waitFor(() => requests.some(r => r.url.pathname.includes(second.roomId) && r.url.pathname.endsWith('/frame')));
  assert.equal(service.getState().cloudRelay.status, 'fallback-http');
  assert.equal(enable(sender, false).cloudRelay.enabled, false);
  service.dispose();
  assert.equal(handlers.size, 0);
  assert.ok(sockets.every(({ s }) => s.closed));
});

test('cloud HTTP backs off, coalesces changes, and resumes the original WS cadence without rotating the room', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_000_000 });
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const main = { isDestroyed: () => false, webContents: { mainFrame: { url: 'prts://app/' }, send() {} } };
  const sender = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
  const handlers = new Map(), sockets = [], frames = [], http = [];
  const service = installLanSync({ mainWindow: main, product: loadProduct('stronghold'),
    ipcMain: { handle: (k, v) => handlers.set(k, v), removeHandler: k => handlers.delete(k) },
    options: {
      cloudWebSocketFactory(url) {
        const socket = Object.assign(new EventTarget(), { url, send: frame => frames.push(frame), close() {} });
        sockets.push(socket);
        return socket;
      },
      async cloudFetchImpl(url, init) {
        if (url.pathname.endsWith('/frame')) http.push(init.body);
        return new Response(null, { status: http.length === 2 ? 503 : 200 });
      },
    },
  });
  t.after(() => service.dispose());
  const { cloudRelay } = handlers.get('lan-sync-cloud-enable')(sender, true);
  sockets[0].dispatchEvent(new Event('error'));
  await advance(1);
  assert.equal(http.length, 1);
  for (const currentRound of [4, 5, 6]) service.updateGuideState({ currentRound });
  await advance(2999);
  assert.equal(http.length, 1);
  await advance(1);
  assert.equal(http.length, 2);
  assert.equal(decryptCompanionFrame({ roomId: cloudRelay.roomId, keyBytes: Buffer.from(cloudRelay.keyBase64Url, 'base64url'),
    frame: http[1] }).guide.currentRound, 6);
  service.updateGuideState({ currentRound: 7 });
  await advance(5999);
  assert.equal(http.length, 2);
  await advance(1);
  assert.equal(http.length, 3);
  await advance(20_000);
  assert.equal(http.length, 3, 'no 10s HTTP heartbeat');
  await advance(1000);
  await advance(1);
  assert.equal(http.length, 4);
  await advance(30_000);
  await advance(1);
  assert.equal(sockets.length, 2);
  assert.equal(sockets[1].url, sockets[0].url);
  sockets[1].dispatchEvent(new Event('open'));
  await advance(1);
  assert.equal(service.getState().cloudRelay.transport, 'ws');
  assert.equal(frames.length, 1);
  service.updateGuideState({ currentRound: 8 });
  await advance(499);
  assert.equal(frames.length, 1);
  await advance(1);
  assert.equal(frames.length, 2);
  assert.equal(http.length, 4);
  handlers.get('lan-sync-cloud-enable')(sender, false);
  await advance(90_000);
  assert.equal(sockets.length, 2);
  assert.equal(http.length, 4);
});

const {
  diagnosticsDialogTitle,
  installBattleReports,
  latestSelfFinish,
  parseBondDetails,
  parseSourceMessage,
  parseUnknownDetails,
} = require('../electron/battle-reports.cjs');
const {
  NPCAP_180_URL,
  NPCAP_DOWNLOAD_PAGE,
  fetchNpcapUrl,
  runLocalNpcapInstaller,
  validateLocalNpcapInstaller,
  detectConflictingNetworkApps,
  formatNpcapFailureMessage,
  inspectNpcapFailure,
  isWindows10OrOlder,
  parseMaxNumFilters,
  parseNpcapInstallLog,
  parsePnputilNpcapDrivers,
  parseSymlinkEvaluationDisabled,
  pickLatestNpcapInstaller,
  pickNpcapInstallerForOs,
  prepareNpcapEnvironment,
  runNpcapInstaller,
} = require('../electron/npcap-installer.cjs');
const {
  classifyBadgeBgra,
  evaluateOcrLines,
  extractCovenantBoxesFromLine,
  isArknightsWindowName,
  isLdplayerEmulatorWindowName,
  isMumuEmulatorWindowName,
  looksLikeCovenantScreen,
  pickGameCaptureWindow,
} = require('../electron/covenant-ocr.cjs');
const {
  installLanSync,
  isAllowedLanHostHeader,
  isPrivateLanIp,
  listLanAddresses,
  verifyPin,
  parseAdbDevicesOutput,
  resolveAdbExecutable,
} = require('../electron/lan-sync.cjs');
const { computeMumuDrawerBounds, computeMumuHudBounds } = require('../electron/mumu-layout.cjs');
const {
  HUD_SCALES,
  HUD_COLLAPSED_HEIGHT,
  computeAnchoredHudBounds,
  defaultHudScaleForWorkArea,
  getHudDimensions,
  installHudOverlay,
  resolveHudDisplayWorkArea,
} = require('../electron/hud-overlay.cjs');

const loadProduct = (id) =>
  JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'products', id, 'product.json'), 'utf8'));

test('diagnostic formats the latest local leak count as a number', () => {
  const finish = latestSelfFinish({
    5: { self_leaks: 2 },
    6: { self_leaks: 4, self_leak_enemies: [] },
  });

  assert.equal(finish.summary, 'R6 / 漏怪 4');
  assert.equal(finish.row.self_leaks, 4);
});

test('diagnostic leaves an unknown local settlement unclaimed', () => {
  assert.equal(latestSelfFinish({ 6: { self_leaks: null } }), undefined);
});

test('diagnostic parses message IDs and counts without packet contents', () => {
  assert.deepEqual(parseUnknownDetails('PRTS_REPORT_UNKNOWN 0 302 12 1 399 2'), [
    { direction: 'down', id: 302, count: 12 },
    { direction: 'up', id: 399, count: 2 },
  ]);
  assert.equal(parseUnknownDetails('PRTS_REPORT_UNKNOWN names are not diagnostic data'), undefined);
});

test('diagnostic separates client detection from current TCP matches and only advises sustained emulator misses', async t => {
  const Module = require('node:module');
  const load = Module._load;
  let detail, copied, child;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name !== 'electron') return load.call(this, name, ...args);
    return {
      dialog: { showMessageBox: async (_, options) => { detail = options.detail; return { response: 0 }; } },
      clipboard: { writeText: text => { copied = text; } },
    };
  });
  const handlers = new Map();
  const webContents = Object.assign(new EventEmitter(), { mainFrame: { url: 'prts://app/' }, send() {} });
  const manager = installBattleReports({
    app: { isPackaged: false, getAppPath: () => process.cwd() },
    mainWindow: Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false }),
    ipcMain: { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) },
    product: loadProduct('stronghold'), screenApi: null, hasNpcapFn: () => true,
    spawnFn: () => child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
    }),
  });
  t.after(() => manager.dispose());
  const show = () => {
    handlers.get('battle-reports-diagnostics')({ sender: webContents, senderFrame: webContents.mainFrame });
    return detail;
  };
  const source = client => child.stdout.write(JSON.stringify({
    kind: 'source', client, windowTarget: { pid: 87654, hwnd: 98765 },
    mumuWindow: { title: 'PrivateTitle', x: 50, y: 20, width: 800, height: 600 },
  }) + '\n');
  const sample = 'PRTS_REPORT_DIAG 0 0 0 0 0 0 0 0\nPRTS_REPORT_BYTES 0 0\n';
  const hint = /尚未匹配到模拟器网络连接/;
  manager.start();
  source('ldplayer');
  child.stdout.write('{"kind":"status","status":"connecting"}\n');
  child.stderr.write('PRTS_CAPTURE_SOURCE npcap\nPRTS_CAPTURE_CONNECTIONS ldplayer 0 C:\\Users\\PrivateUser\\VBoxNetNAT.exe\n');
  child.stderr.write(sample.repeat(2));
  assert.doesNotMatch(show(), /当前匹配|桥接|Private|VBoxNetNAT/);
  child.stderr.write('PRTS_CAPTURE_CONNECTIONS ldplayer 0\n' + sample);
  assert.match(show(), /当前匹配的 TCP 连接：0 条/);
  assert.doesNotMatch(detail, hint);
  child.stderr.write(sample);
  assert.match(show(), /游戏客户端：雷电模拟器[\s\S]*采集通道：Npcap[\s\S]*尚未匹配到模拟器网络连接.*桥接/);
  await Promise.resolve();
  assert.equal(copied, detail);
  assert.doesNotMatch(copied, /Private|VBoxNetNAT|87654|98765|Users/);
  child.stderr.write('PRTS_CAPTURE_CONNECTIONS ldplayer 11\n' + sample.repeat(2));
  assert.match(show(), /当前匹配的 TCP 连接：11 条/);
  assert.doesNotMatch(detail, hint);
  source('pc');
  assert.doesNotMatch(show(), /当前匹配/);
  child.stderr.write('PRTS_CAPTURE_CONNECTIONS pc 0\n' + sample.repeat(2));
  assert.doesNotMatch(show(), hint);
  source('mumu');
  child.stderr.write('PRTS_CAPTURE_CONNECTIONS mumu 0\nPRTS_CAPTURE_SOURCE none\n' + sample.repeat(2));
  assert.doesNotMatch(show(), hint);
  child.stderr.write('PRTS_CAPTURE_SOURCE mixed\n' + sample.repeat(2));
  assert.match(show(), hint);
  child.stderr.write('PRTS_REPORT_BYTES 0 823\n');
  assert.doesNotMatch(show(), hint);
  manager.restart();
  source('mumu');
  assert.doesNotMatch(show(), /当前匹配|桥接/);
});

test('diagnostic parses PRTS_REPORT_BONDS 7B hex samples and renders them in diagnostics dialog', async () => {
  assert.deepEqual(
    parseBondDetails('PRTS_REPORT_BONDS 1:00000000001100,01020304050607 3:AABBCCDDEEFF00'),
    [
      { seat: 1, bonds: ['00000000001100', '01020304050607'] },
      { seat: 3, bonds: ['aabbccddeeff00'] },
    ],
  );
  assert.equal(parseBondDetails('PRTS_REPORT_BONDS 1:PlayerName'), undefined);
  assert.equal(parseBondDetails('PRTS_REPORT_BONDS 5:00000000001100'), undefined);

  const Module = require('node:module');
  const origLoad = Module._load;
  const dialogCalls = [];
  const handlers = new Map();
  let fakeChild;
  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        clipboard: { writeText: () => {} },
        dialog: {
          showMessageBox: async (_win, opts) => {
            dialogCalls.push(opts);
            return { response: 1 };
          },
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    product: loadProduct('stronghold'),
    screenApi: null,
    spawnFn: () => {
      fakeChild = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {},
      });
      return fakeChild;
    },
  });

  try {
    br.start();
    const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
    // Before PRTS_REPORT_BONDS arrives -> no 盟约协议样本 line
    handlers.get('battle-reports-diagnostics')(senderEvent);
    assert.ok(dialogCalls.length === 1);
    assert.ok(!dialogCalls[0].detail.includes('盟约协议样本（7B hex）'));

    fakeChild.stderr.write('PRTS_REPORT_DIAG 5 4 10 8 3 0 0 0\n');
    fakeChild.stderr.write('PRTS_REPORT_BONDS 1:00000000001100,02000000000c01 2:00000000000000\n');
    await new Promise(r => setTimeout(r, 25));

    handlers.get('battle-reports-diagnostics')(senderEvent);
    assert.ok(dialogCalls.length === 2);
    assert.ok(dialogCalls[1].detail.includes('盟约协议样本（7B hex）：1号:00000000001100,02000000000c01 | 2号:00000000000000'));
  } finally {
    Module._load = origLoad;
    br.dispose();
  }
});

test('product manifests isolate stronghold and pure telemetry branding, IDs and workers', () => {
  const stronghold = loadProduct('stronghold');
  const telemetry = loadProduct('telemetry');

  assert.equal(stronghold.mode, 'full');
  assert.equal(telemetry.mode, 'telemetry');
  assert.notEqual(stronghold.desktop.appId, telemetry.desktop.appId);
  assert.notEqual(stronghold.android.package, telemetry.android.package);
  assert.equal(diagnosticsDialogTitle(stronghold), 'PRTS 卫戍终端 · 战报诊断');
  assert.equal(diagnosticsDialogTitle(telemetry), 'PRTS 卫戍终端[Lite] · 战报诊断');
  assert.equal(stronghold.reportBrand.exportPrefix, 'PRTS战报');
  assert.equal(telemetry.reportBrand.exportPrefix, 'PRTS战报Lite');
  assert.equal(stronghold.desktop.workerKind, 'report-only');
  assert.equal(stronghold.desktop.workerName, 'PRTS-Worker');
  assert.equal(telemetry.desktop.workerKind, 'report-only');
  assert.ok(!telemetry.publicAssetDirs.desktop.includes('community'));
  assert.ok(!telemetry.publicAssetDirs.desktop.includes('boss-routes'));
  assert.ok(!telemetry.publicAssetDirs.desktop.includes('strategies'));
  assert.ok(telemetry.publicAssetDirs.desktop.includes('avatars'));
  assert.ok(telemetry.publicAssetDirs.android.includes('avatars'));
  assert.ok(!telemetry.publicAssetDirs.android.includes('boss-routes'));
});

test('npcap installer picker selects highest numeric version from official directory HTML', () => {
  const html = `
    <a href="npcap-1.9.exe">npcap-1.9.exe</a>
    <a href="npcap-1.89.exe">npcap-1.89.exe</a>
    <a href="npcap-1.100.exe">npcap-1.100.exe</a>
    <a href="npcap-1.90.exe">npcap-1.90.exe</a>
  `;
  const latest = pickLatestNpcapInstaller(html);
  assert.deepEqual(latest, {
    version: '1.100',
    filename: 'npcap-1.100.exe',
    url: 'https://npcap.com/dist/npcap-1.100.exe',
  });
  assert.equal(pickLatestNpcapInstaller('no installers here'), null);
});

test('covenant OCR line extractor and BGRA badge classifier distinguish available and banned covenants', () => {
  const width = 500;
  const height = 300;
  const bgra = Buffer.alloc(width * height * 4, 0);
  // Fill dark slate background
  for (let i = 0; i < width * height; i++) {
    bgra[i * 4] = 24;
    bgra[i * 4 + 1] = 22;
    bgra[i * 4 + 2] = 18;
    bgra[i * 4 + 3] = 255;
  }
  const paintCircle = (cx, cy, r, b, g, red) => {
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(width - 1, Math.ceil(cx + r)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          const off = (y * width + x) * 4;
          bgra[off] = b;
          bgra[off + 1] = g;
          bgra[off + 2] = red;
        }
      }
    }
  };
  // “炎” at (60, 120, 14x14) -> badge center at (67, 80.8), glowing emerald
  paintCircle(67, 81, 28, 175, 225, 20);
  paintCircle(280, 180, 28, 175, 225, 20);
  // “维多利亚” at (160..216, 120, h=14) -> badge center at (188, 80.8), grey banned with white strokes
  paintCircle(188, 81, 26, 78, 80, 76);
  paintCircle(188, 81, 8, 160, 160, 160);

  const line = [
    { t: '炎', x: 60, y: 120, w: 14, h: 14 },
    { t: '维', x: 160, y: 120, w: 14, h: 14 },
    { t: '多', x: 174, y: 120, w: 14, h: 14 },
    { t: '利', x: 188, y: 120, w: 14, h: 14 },
    { t: '亚', x: 202, y: 120, w: 14, h: 14 },
  ];
  const boxes = extractCovenantBoxesFromLine(line);
  assert.deepEqual(boxes.map(b => b.name), ['炎', '维多利亚']);
  assert.equal(classifyBadgeBgra(bgra, width, height, boxes[0].box), 1);
  assert.equal(classifyBadgeBgra(bgra, width, height, boxes[1].box), -1);

  const evaluated = evaluateOcrLines([
    [{ t: '1/3确认本局信息', x: 100, y: 16, w: 120, h: 16 }],
    line,
  ], bgra, width, height);
  assert.equal(evaluated.headerConfirmed, true);
  assert.deepEqual(evaluated.seenCovenants, ['炎', '维多利亚']);
  assert.deepEqual(evaluated.bannedCovenants, ['维多利亚']);
  assert.equal(looksLikeCovenantScreen(bgra, width, height).match, true);
});

test('LAN sync restricts access to RFC1918/loopback IPs and enforces 4-digit PIN pairing', async () => {
  assert.deepEqual(parseAdbDevicesOutput('List of devices attached\nphone-1\tdevice\nemulator-5554\tdevice\n127.0.0.1:62001\tdevice\nphone-2\tunauthorized\nphone-3\toffline\n'), {
    devices: ['phone-1'], unauthorized: ['phone-2'], offline: ['phone-3'],
  });
  assert.equal(await resolveAdbExecutable({ env: { PRTS_ADB_PATH: 'mock-adb.exe', PATH: '' }, isFile: path => path === 'mock-adb.exe' }), 'mock-adb.exe');
  assert.equal(await resolveAdbExecutable({ env: { PATH: '' }, isFile: () => false }), '');
  assert.equal(isPrivateLanIp('127.0.0.1'), true);
  assert.equal(isPrivateLanIp('::ffff:192.168.31.18'), true);
  assert.equal(isPrivateLanIp('10.0.4.12'), true);
  assert.equal(isPrivateLanIp('172.20.1.5'), true);
  assert.equal(isPrivateLanIp('8.8.8.8'), false);
  assert.equal(isPrivateLanIp('172.32.0.1'), false);
  assert.equal(isPrivateLanIp('192.169.0.1'), false);
  assert.equal(verifyPin('4829', '4829'), true);
  assert.equal(verifyPin('4829', '4820'), false);
  assert.equal(verifyPin('4829', '12'), false);

  const handlers = new Map();
  const fakeMain = {
    isDestroyed: () => false,
    mainFrame: { url: 'prts://app/' },
    webContents: {
      mainFrame: { url: 'prts://app/' },
      send: () => {},
    },
  };
  const fakeIpc = {
    handle: (name, fn) => handlers.set(name, fn),
  };
  const lan = installLanSync({
    mainWindow: fakeMain,
    ipcMain: fakeIpc,
    product: loadProduct('stronghold'),
    options: { adbOptions: { env: { PATH: '' }, isFile: () => false } },
  });
  const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
  try {
    lan.updateGuideState({ bannedCovenants: ['炎', '奥术'], currentRound: 6, compTitle: '杜遥夜四本炎' });
    const started = await handlers.get('lan-sync-enable')(senderEvent, true);
    assert.equal(started.enabled, true);

    const badRes = await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=0000`);
    assert.equal(badRes.status, 401);

    const okRes = await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`);
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.guide.currentRound, 6);
    assert.deepEqual(body.guide.bannedCovenants, ['炎', '奥术']);
    const report = { capture: { match: 8, round: 15, phase: 'boss' }, rounds: { 15: { phase: 'boss' } } };
    lan.updateBattleFeed({ status: 'listening', report, reportEnded: true, reportRun: 1 });
    const ended = await (await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`)).json();
    assert.equal(ended.reportEnded, true);
    assert.deepEqual(ended.report, report);
    const usb = await handlers.get('lan-sync-usb-reverse')(senderEvent);
    assert.equal(usb.usbReverse.status, 'no-adb');
    await assert.rejects(handlers.get('lan-sync-usb-reverse')({ ...senderEvent, sender: {} }), /Forbidden/);
  } finally {
    lan.dispose();
  }
});

test('LAN sync serves web secondary screen assets with hot-update fallback, blocks DNS rebinding & traversal, and clears peer on disconnect', async (t) => {
  assert.equal(isAllowedLanHostHeader('192.168.124.65:39527'), true);
  assert.equal(isAllowedLanHostHeader('127.0.0.1:39527'), true);
  assert.equal(isAllowedLanHostHeader('localhost:39527'), true);
  assert.equal(isAllowedLanHostHeader('evil.example.com:39527'), false);
  assert.equal(isAllowedLanHostHeader('8.8.8.8:39527'), false);

  const orderedIps = listLanAddresses({
    'Clash Meta': [{ family: 'IPv4', internal: false, address: '198.18.0.1' }, { family: 'IPv4', internal: false, address: '192.168.5.50' }],
    WLAN: [{ family: 'IPv4', internal: false, address: '192.168.124.65' }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.10.1' }],
  });
  assert.deepEqual(orderedIps, ['192.168.124.65', '192.168.10.1', '192.168.5.50']);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-lan-web-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const builtinDir = path.join(tmpRoot, 'builtin-dist');
  const hotSlotDir = path.join(tmpRoot, 'hot-slot');
  fs.mkdirSync(path.join(builtinDir, 'assets', 'avatars'), { recursive: true });
  fs.mkdirSync(path.join(hotSlotDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(builtinDir, 'index.html'), '<!doctype html><html><head><title>Old</title></head><body>old</body></html>');
  fs.writeFileSync(path.join(builtinDir, 'product.json'), '{"id":"stronghold"}');
  fs.writeFileSync(path.join(builtinDir, 'app-icon.svg'), '<svg id="brand"></svg>');
  fs.writeFileSync(path.join(builtinDir, 'assets', 'avatars', 'char_002_amiya.png'), Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(path.join(hotSlotDir, 'index.html'), '<!doctype html><html><head><title>Hot</title></head><body>hot</body></html>');
  fs.writeFileSync(path.join(hotSlotDir, 'assets', 'app.js'), 'console.log("web-companion");');
  fs.writeFileSync(path.join(tmpRoot, 'secret.txt'), 'do-not-expose');

  const handlers = new Map();
  const stateEvents = [];
  const webContents = { mainFrame: { url: 'prts://app/' }, send: (_ch, st) => stateEvents.push(st) };
  const sender = { sender: webContents, senderFrame: webContents.mainFrame };
  const lan = installLanSync({
    mainWindow: { isDestroyed: () => false, webContents },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    product: loadProduct('stronghold'),
    getUiRoot: () => hotSlotDir,
    builtinDistDir: builtinDir,
    options: { adbOptions: { env: { PATH: '' }, isFile: () => false } },
  });

  try {
    assert.equal(lan.getState().webCompanion, true);
    const initialFromIpc = await handlers.get('lan-sync-get')(sender);
    assert.equal(initialFromIpc.webCompanion, true);
    const started = await handlers.get('lan-sync-enable')(sender, true);
    assert.equal(started.webCompanion, true);
    assert.equal(stateEvents.at(-1)?.webCompanion, true);
    const base = `http://127.0.0.1:${started.port}`;

    // 1. QR scan entry serves hot-updated HTML with __PRTS_LAN_WEB__ marker and no-store cache
    const htmlRes = await fetch(`${base}/?pin=${started.pin}`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
    const html = await htmlRes.text();
    assert.ok(html.includes('<title>Hot</title>'));
    assert.ok(html.includes('window.__PRTS_LAN_WEB__=true'));

    // 2. JS from hot slot + avatar fallback from builtinDistDir + favicon fallback
    const jsRes = await fetch(`${base}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);
    assert.equal(await jsRes.text(), 'console.log("web-companion");');

    const avatarRes = await fetch(`${base}/assets/avatars/char_002_amiya.png`);
    assert.equal(avatarRes.status, 200);
    assert.equal(avatarRes.headers.get('content-type'), 'image/png');

    const headRes = await fetch(`${base}/assets/app.js`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), '');

    const favRes = await fetch(`${base}/favicon.ico`);
    assert.equal(favRes.status, 200);
    assert.match(favRes.headers.get('content-type') || '', /svg/);

    // 3. Traversal, hidden files, product.json, and DNS rebinding must be blocked
    for (const unsafePath of ['/../secret.txt', '/%2e%2e/secret.txt', '/.env', '/product.json']) {
      const blocked = await fetch(`${base}${unsafePath}`);
      assert.equal(blocked.status, 404, unsafePath);
    }

    const dnsRebindCode = await new Promise((resolve, reject) => {
      const req = require('node:http').request(
        { host: '127.0.0.1', port: started.port, path: '/', headers: { Host: 'evil.attacker.com:39527' } },
        (res) => { res.resume(); resolve(res.statusCode); },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(dnsRebindCode, 403);

    // 4. Web client state polling increments peerCount, and /api/v1/disconnect clears peerCount immediately
    const stateRes = await fetch(`${base}/api/v1/state?pin=${started.pin}`);
    assert.equal(stateRes.status, 200);
    assert.equal(lan.getState().peerCount, 1);

    const discRes = await fetch(`${base}/api/v1/disconnect?pin=${started.pin}`);
    assert.equal(discRes.status, 200);
    assert.equal(lan.getState().peerCount, 0);
    assert.equal(stateEvents.at(-1)?.peerCount, 0);

    const refreshed = await handlers.get('lan-sync-refresh-pin')(sender);
    assert.equal(refreshed.webCompanion, true);
    const stopped = await handlers.get('lan-sync-enable')(sender, false);
    assert.equal(stopped.enabled, false);
    assert.equal(stopped.webCompanion, true);
  } finally {
    lan.dispose();
  }
});

test('ADB discovery preserves SDK, PATH and emulator priority without starting a process', async () => {
  const env = { ANDROID_SDK_ROOT: 'sdk', ANDROID_HOME: 'home', LOCALAPPDATA: 'local', PATH: 'bin' };
  const candidates = ['sdk/platform-tools', 'home/platform-tools', 'local/Android/Sdk/platform-tools', 'bin']
    .map(dir => path.join(dir, 'adb.exe'));
  candidates.push(path.win32.join('D:\\', 'LDPlayer', 'LDPlayer9', 'adb.exe'));
  for (let i = 0; i < candidates.length; i++) {
    assert.equal(await resolveAdbExecutable({ env, isFile: async file => candidates.slice(i).includes(file) }), candidates[i]);
  }
});

test('USB setup forwards each authorized phone on the bound port and removes its tunnels on stop', async () => {
  const handlers = new Map();
  const commands = [];
  const webContents = { mainFrame: { url: 'prts://app/' }, send() {} };
  const sender = { sender: webContents, senderFrame: webContents.mainFrame };
  let listing = 'alpha\tdevice\nbeta\tdevice\ngamma\tunauthorized\nlocalhost:5555\tdevice';
  let cleanup;
  const cleaned = new Promise(resolve => { cleanup = resolve; });
  const lan = installLanSync({
    mainWindow: { isDestroyed: () => false, webContents },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    product: loadProduct('stronghold'),
    options: {
      adbOptions: { env: { PRTS_ADB_PATH: 'adb' }, isFile: file => file === 'adb' },
      execFile(file, args, options, callback) {
        commands.push(args);
        assert.equal(file, 'adb');
        assert.deepEqual(options, { timeout: 3500, windowsHide: true });
        if (args.includes('--remove') && commands.filter(cmd => cmd.includes('--remove')).length === 2) cleanup();
        callback(null, args[0] === 'devices' ? listing : '');
      },
    },
  });
  try {
    const start = await handlers.get('lan-sync-enable')(sender, true);
    const tcp = `tcp:${start.port}`;
    const setup = () => handlers.get('lan-sync-usb-reverse')(sender);
    const { usbReverse } = await setup();
    assert.equal(usbReverse.status, 'ready');
    assert.deepEqual(usbReverse.devices, ['alpha', 'beta']);
    assert.deepEqual(usbReverse.unauthorized, ['gamma']);
    for (const serial of usbReverse.devices) assert.ok(commands.some(cmd => cmd.join(' ') === ['-s', serial, 'reverse', tcp, tcp].join(' ')));
    await new Promise(resolve => setImmediate(resolve));
    listing = 'gamma\tunauthorized';
    assert.equal((await setup()).usbReverse.status, 'unauthorized');
    await new Promise(resolve => setImmediate(resolve));
    listing = 'emulator-5554\tdevice';
    assert.equal((await setup()).usbReverse.status, 'no-device');
    await handlers.get('lan-sync-enable')(sender, false);
    await cleaned;
    assert.deepEqual(commands.filter(cmd => cmd.includes('--remove')), ['alpha', 'beta'].map(id => ['-s', id, 'reverse', '--remove', tcp]));
  } finally { lan.dispose(); }
});

test('LAN server auto-prunes silent browser peers after TTL and scopes Windows Firewall rules strictly to private LAN subnets', async () => {
  const handlers = new Map();
  const stateEvents = [];
  const netshCalls = [];
  let fakeNow = 1_000_000;
  const webContents = { mainFrame: { url: 'prts://app/' }, send: (_ch, s) => stateEvents.push(s) };
  const sender = { sender: webContents, senderFrame: webContents.mainFrame };
  const lan = installLanSync({
    mainWindow: { isDestroyed: () => false, webContents },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    product: loadProduct('stronghold'),
    options: {
      now: () => fakeNow,
      peerTtlMs: 80,
      peerSweepIntervalMs: 25,
      manageFirewall: true,
      platform: 'win32',
      execPath: 'D:\\runtime-cache\\PRTS Stronghold.exe',
      adbOptions: { env: { PATH: '' }, isFile: () => false },
      execFile(file, args, _opts, cb) {
        if (file === 'netsh.exe') netshCalls.push(args);
        cb(null, '');
      },
    },
  });
  try {
    const started = await handlers.get('lan-sync-enable')(sender, true);
    assert.equal(started.enabled, true);
    const addCall = netshCalls.find(args => args.includes('add'));
    assert.ok(addCall, 'expected netsh firewall add rule');
    assert.ok(addCall.includes('name=PRTS-LanSync-Full'));
    assert.ok(addCall.includes('program=D:\\runtime-cache\\PRTS Stronghold.exe'));
    assert.ok(addCall.includes('remoteip=LocalSubnet,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,100.64.0.0/10'));
    assert.ok(addCall.includes('profile=private,public,domain'));

    const res = await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`);
    assert.equal(res.status, 200);
    assert.equal(lan.getState().peerCount, 1);

    // Simulate mobile browser tab closing without calling /api/v1/disconnect
    fakeNow += 200;
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.equal(lan.getState().peerCount, 0);
    assert.equal(stateEvents.at(-1)?.peerCount, 0);

    netshCalls.length = 0;
    await handlers.get('lan-sync-enable')(sender, false);
    assert.ok(netshCalls.some(args => args.includes('delete') && args.includes('name=PRTS-LanSync-Full')));
  } finally {
    lan.dispose();
  }
});

test('drawing sessions survive provisional IDs, mode and bans, then rotate on real match or instance changes', () => {
  const session = require('../electron/battle-reports.cjs').createOverlaySessionTracker();
  const feed = { status: 'listening', reportRun: 1, report: { capture: { match: 0 } } };
  const first = session(feed);
  feed.report.battle_config = { banned_bonds: ['a'], mode_id: 'synthetic' };
  feed.report.capture = { match: 2, continuity: 'first' };
  const owner = { pid: 12, hwnd: 44 };
  assert.equal(session(feed, owner), first);
  feed.reportRun++;
  assert.equal(session(feed, owner), first, 'same continuity across worker handoff');
  feed.report.capture = { match: 2, continuity: 'second' };
  const second = session(feed, owner);
  assert.notEqual(first, second);
  assert.equal(session(feed, null), second, 'temporarily missing window is not a new match');
  const nextOwner = { pid: 14, hwnd: 44 };
  assert.equal(session(feed, nextOwner), '', 'no old shop in another process');
  assert.equal(session(feed, nextOwner), '', 'position events are not fresh snapshots');
  assert.equal(session(feed, null), '', 'temporary loss cannot re-arm the last report');
  feed.report = { ...feed.report };
  const third = session(feed, nextOwner);
  assert.ok(third && third !== second);
  assert.equal(session(feed, { pid: 14, hwnd: 45 }), '', 'same PID with a new window waits too');
  feed.report = { ...feed.report };
  assert.ok(session(feed, { pid: 14, hwnd: 45 }));
  assert.equal(session({ ...feed, reportEnded: true }), '');
  assert.notEqual(session(feed, owner), second);
  const numbered = session({ ...feed, report: { capture: { match: 3 } } });
  assert.notEqual(session({ ...feed, report: { capture: { match: 4 } } }), numbered);
});

test('parseSourceMessage validates client source and converts MuMu coordinates to DIP with fallback', () => {
  assert.equal(parseSourceMessage({ kind: 'source', client: 'bad' }), null);
  assert.deepEqual(parseSourceMessage({ kind: 'source', client: 'pc', mumuWindow: { x: 1, y: 1, width: 800, height: 600 } }), {
    clientSource: 'pc',
    mumuWindow: null,
  });

  const dip = parseSourceMessage(
    {
      kind: 'source',
      client: 'mumu',
      mumuWindow: { title: '明日方舟 - MuMu模拟器12', x: 150, y: 90, width: 1920, height: 1080 },
    },
    {
      screenToDipRect: (_win, r) => ({
        x: Math.round(r.x / 1.5),
        y: Math.round(r.y / 1.5),
        width: Math.round(r.width / 1.5),
        height: Math.round(r.height / 1.5),
      }),
    },
  );
  assert.deepEqual(dip, {
    clientSource: 'mumu',
    mumuWindow: { title: '明日方舟 - MuMu模拟器12', x: 100, y: 60, width: 1280, height: 720 },
  });

  const fallback = parseSourceMessage(
    {
      kind: 'source',
      client: 'mumu',
      mumuWindow: { title: 'Arknights', x: 50, y: 40, width: 1280, height: 720 },
    },
    {
      screenToDipRect: () => { throw new Error('no screen'); },
    },
  );
  assert.deepEqual(fallback, {
    clientSource: 'mumu',
    mumuWindow: { title: 'Arknights', x: 50, y: 40, width: 1280, height: 720 },
  });
});

test('boss HP coalesces for 100ms while structural board and leak changes publish immediately', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
  });
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { mainFrame: { url: 'prts://app/' }, send() {} }),
  });
  const reports = [];
  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: win, ipcMain: { handle() {}, removeHandler() {} }, product: loadProduct('stronghold'),
    hasNpcapFn: () => true, spawnFn: () => child, telemetryCoalesceMs: 400,
    onPublish: state => { if (state.report) reports.push(state.report); },
  });
  try {
    br.start();
    const row = { phase: 'boss', boss_live_hp: 1000 };
    const lineup = { deployed: [{ inst_id: 1, position: 3 }], active_bonds: [], shop_goods: [{ slot: 1 }] };
    const report = { capture: { match: 1, round: 14, phase: 'boss' }, rounds: { 14: row }, lineups: { 1: lineup } };
    const emit = () => child.stdout.write(JSON.stringify({ kind: 'report', report }) + '\n');
    emit();
    row.boss_live_hp = 800;
    emit();
    t.mock.timers.tick(99);
    assert.equal(reports.length, 1);
    t.mock.timers.tick(1);
    assert.equal(reports.at(-1).rounds[14].boss_live_hp, 800);
    for (const change of [
      () => { lineup.deployed[0].position = 7; },
      () => { lineup.active_bonds = [{ bond_id: 'swiftShip', count: 3, stacks: 1 }]; },
      () => { lineup.shop_goods[0].frozen = true; },
      () => { row.leaks = { 1: 2 }; },
      () => { row.uncovered_leaks = { 1: 1 }; },
      () => { report.streaks = { 1: 2 }; },
      () => { report.shop_levels = { 1: 4 }; },
      () => { row.boss_ended = true; },
    ]) {
      const before = reports.length;
      change();
      emit();
      assert.equal(reports.length, before + 1);
    }
    await t.test('prep states, reminders and stack changes publish without advancing the clock', () => {
      report.capture.phase = 'prep';
      emit();
      for (const change of [
        () => { report.player_game_states = { 1: 3 }; },
        () => { report.player_conn_states = { 1: 2 }; },
        () => { report.prep_force_end_ts = 123456; },
        () => { report.prep_reminders = { seat: 1, free_refresh_cnt: 1 }; },
        () => { report.bond_stack_curves = [{ bond_id: 'yanShip', current_base: 2, current_temp: 1, generators: [] }]; },
        () => { report.bond_stack_curves[0].current_temp = 3; },
        () => { report.bond_stack_curves[0].generators.push({ total_added: 2 }); },
      ]) {
        const before = reports.length;
        change();
        emit();
        assert.equal(reports.length, before + 1);
      }
    });
  } finally {
    br.dispose();
  }
});

test('window handoff flushes pending telemetry to its owner and waits for a new snapshot', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
  });
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { mainFrame: { url: 'prts://app/' }, send() {} }),
  });
  const published = [];
  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: win, ipcMain: { handle() {}, removeHandler() {} }, product: loadProduct('stronghold'),
    hasNpcapFn: () => true, spawnFn: () => child, telemetryCoalesceMs: 400,
    onPublish: (state, target) => published.push([target?.pid, state.overlaySession, state.report?.tick]),
  });
  try {
    br.start();
    const emit = message => child.stdout.write(JSON.stringify(message) + '\n');
    const source = pid => emit({ kind: 'source', client: 'pc', windowTarget: { pid } });
    const report = tick => emit({ kind: 'report', report: { tick, capture: { match: 1 }, rounds: {} } });
    emit({ kind: 'status', status: 'listening' });
    source(11);
    report(1);
    const key = published.at(-1)[1];
    assert.ok(key);
    report(2);
    assert.deepEqual(published.at(-1), [11, key, 1]);
    source(22);
    assert.deepEqual(published.slice(-2), [[11, key, 2], [22, '', 2]]);
    t.mock.timers.tick(450);
    source(22);
    assert.deepEqual(published.at(-1), [22, '', 2]);
    report(3);
    const next = published.at(-1);
    assert.ok(next[1] && next[1] !== key);
    assert.deepEqual(next, [22, next[1], 3]);
  } finally { br.dispose(); }
});

test('installBattleReports syncs worker source events and resets clientSource on pause', async () => {
  const published = [];
  const sentStates = [];
  const handlers = new Map();
  let fakeChild;

  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: (channel, payload) => {
      if (channel === 'battle-reports-state') sentStates.push(payload);
    },
  });

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    product: loadProduct('stronghold'),
    onPublish: (state, target) => { published.push(state); lastTarget = target; },
    screenApi: null,
    spawnFn: () => {
      fakeChild = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {},
      });
      return fakeChild;
    },
  });

  let lastTarget;
  try {
    br.start();
    fakeChild.stdout.write(JSON.stringify({ kind: 'status', status: 'connecting' }) + '\n');
    fakeChild.stdout.write(JSON.stringify({
      kind: 'source',
      client: 'mumu',
      windowTarget: { pid: 12, hwnd: 44 },
      mumuWindow: { title: '明日方舟 - MuMu模拟器12', x: 10, y: 20, width: 1280, height: 720 },
    }) + '\n');
    await new Promise(r => setTimeout(r, 20));

    const latest = published.at(-1);
    assert.equal(latest.clientSource, 'mumu');
    assert.deepEqual(latest.mumuWindow, { title: '明日方舟 - MuMu模拟器12', x: 10, y: 20, width: 1280, height: 720 });
    assert.equal(sentStates.at(-1).clientSource, 'mumu');
    assert.deepEqual(lastTarget, { pid: 12, hwnd: 44 });
    assert.equal('windowTarget' in sentStates.at(-1), false);
    assert.equal('windowTarget' in latest, false);

    const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
    const paused = handlers.get('battle-reports-enable')(senderEvent, false);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.clientSource, 'none');
    assert.equal(paused.mumuWindow, null);
  } finally {
    br.dispose();
  }
});

test('mumu-layout computes outside-right, inside-right 28%, screen-right fallback, and HUD bounds', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

  // 1. Enough room on right -> outside-right
  const out = computeMumuDrawerBounds({
    mumuWindow: { x: 80, y: 60, width: 1280, height: 720 },
    workArea,
  });
  assert.equal(out.placement, 'outside-right');
  assert.deepEqual(out.bounds, { x: 1364, y: 60, width: 416, height: 720 });

  // 2. Full-width or edge-hugging MuMu -> inside-right 28% (clamped 390..440)
  const inside = computeMumuDrawerBounds({
    mumuWindow: { x: 0, y: 0, width: 1920, height: 1040 },
    workArea,
  });
  assert.equal(inside.placement, 'inside-right');
  assert.deepEqual(inside.bounds, { x: 1480, y: 0, width: 440, height: 1040 });

  const insideNarrow = computeMumuDrawerBounds({
    mumuWindow: { x: 640, y: 100, width: 1280, height: 720 },
    workArea,
  });
  assert.equal(insideNarrow.placement, 'inside-right');
  assert.deepEqual(insideNarrow.bounds, { x: 1530, y: 100, width: 390, height: 720 });

  // 3. Lite (460px drawer, minWidth 440) computes outside-right and inside-right 440px clamp
  const liteOut = computeMumuDrawerBounds({
    mumuWindow: { x: 40, y: 80, width: 1280, height: 720 },
    workArea,
    drawerWidth: 460,
    minWidth: 440,
    minHeight: 560,
  });
  assert.equal(liteOut.placement, 'outside-right');
  assert.deepEqual(liteOut.bounds, { x: 1324, y: 80, width: 460, height: 720 });

  const liteInside = computeMumuDrawerBounds({
    mumuWindow: { x: 0, y: 0, width: 1920, height: 1040 },
    workArea,
    drawerWidth: 460,
    minWidth: 440,
    minHeight: 560,
  });
  assert.equal(liteInside.placement, 'inside-right');
  assert.deepEqual(liteInside.bounds, { x: 1480, y: 0, width: 440, height: 1040 });

  // 4. No MuMu window -> screen-right fallback
  const fallback = computeMumuDrawerBounds({ mumuWindow: null, workArea });
  assert.equal(fallback.placement, 'screen-right');
  assert.deepEqual(fallback.bounds, { x: 1504, y: 0, width: 416, height: 1040 });

  // 4. HUD strip positioned near top center-right of MuMu, clamped inside workArea
  const hud = computeMumuHudBounds({
    mumuWindow: { x: 100, y: 40, width: 1280, height: 720 },
    workArea,
  });
  assert.equal(hud.width, 460);
  assert.equal(hud.height, 188);
  assert.ok(hud.x >= 100 && hud.x + hud.width <= 1920);
  assert.ok(hud.y >= 40 && hud.y + hud.height <= 1040);

  // 5. Window title recognition handles Arknights & MuMu 12 instance titles
  assert.equal(isArknightsWindowName('明日方舟'), true);
  assert.equal(isArknightsWindowName('MuMu模拟器12 - 明日方舟'), true);
  assert.equal(isArknightsWindowName('明日方舟 - MuMu模拟器'), true);
  assert.equal(isArknightsWindowName('MuMu Player 12 - Arknights'), true);
  assert.equal(isArknightsWindowName('MuMu模拟器12'), false);
  assert.equal(isMumuEmulatorWindowName('MuMu安卓设备-1'), true);
  assert.equal(isMumuEmulatorWindowName('MuMu模拟器12'), true);
  assert.equal(isMumuEmulatorWindowName('MuMu多开器'), false);
  assert.equal(isMumuEmulatorWindowName('MuMu游戏中心'), false);
  assert.equal(
    pickGameCaptureWindow([
      { id: 'window:1:0', name: 'PRTS Stronghold' },
      { id: 'window:2:0', name: 'MuMu多开器' },
      { id: 'window:3:0', name: 'MuMu安卓设备-1' },
    ], '1')?.name,
    'MuMu安卓设备-1',
  );
  assert.equal(
    pickGameCaptureWindow([
      { id: 'window:3:0', name: 'MuMu安卓设备-1' },
      { id: 'window:4:0', name: '明日方舟' },
    ], '1')?.name,
    '明日方舟',
  );
});

test('windows portable launcher patches away CopyFiles double-copy and uses versioned cache + single-instance lock', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil.js');
  const { patchPortableNsiTemplate } = require('../scripts/package-windows.cjs');

  const stock = fs.readFileSync(path.join(nsis.nsisTemplatesDir, 'portable.nsi'), 'utf8');
  const patched = patchPortableNsiTemplate(stock);
  assert.ok(patched.includes('!include "prts-startup.nsh"'));
  assert.ok(patched.includes('!insertmacro PrtsPrepareApp'));
  assert.ok(patched.includes('Call PrtsRunApp'));
  assert.ok(!patched.includes('!insertmacro extractEmbeddedAppPackage'), 'should bypass stock 7z-out + CopyFiles loop');
  assert.ok(patched.includes('${If} $prtsCleanupInstDir == "1"'), 'keeps persistent cache dir on normal exit');

  const startupNsh = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'windows-startup.nsh'), 'utf8');
  assert.ok(startupNsh.includes('Nsis7z::Extract'));
  assert.ok(!/^\s*CopyFiles\b/m.test(startupNsh), 'must not call SHFileOperation CopyFiles');
  assert.ok(startupNsh.includes('GetDiskFreeSpaceExW'));
  assert.ok(startupNsh.includes('.prts-ready'));
  assert.ok(startupNsh.includes('ffmpeg.dll'), 'verifies core Chromium runtime DLL before trusting cache');
  assert.ok(startupNsh.includes('$9 < 3500') && startupNsh.includes('Delete "$INSTDIR\\.prts-ready"'), 'auto-invalidates cache marker when Electron crashes within 3.5s');

  const mainSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
  assert.ok(mainSource.includes('app.requestSingleInstanceLock()'));
  assert.ok(mainSource.includes("app.on('second-instance'"));
  assert.ok(mainSource.includes("render-process-gone"), 'recovers automatically on renderer crash');
  assert.ok(mainSource.includes("process.on('uncaughtException'"), 'prevents unhandled main-process crash popups');
  assert.ok(mainSource.includes('safeDisplayWorkArea'), 'guards screen display rect queries');

  const hudSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'hud-overlay.cjs'), 'utf8');
  assert.ok(hudSource.includes("render-process-gone"), 'HUD overlay recovers or closes cleanly without blocking game');
  assert.ok(hudSource.includes('readyShowTimer') && hudSource.includes('did-finish-load') && hudSource.includes('revealHudWindow'), 'HUD overlay has fallback reveal guard when ready-to-show is delayed');
});

test('worker supervisor auto-restarts on startup timeout and crash, then recovers cleanly via 1-click restart', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const published = [];
  const handlers = new Map();
  const children = [];

  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    product: loadProduct('stronghold'),
    onPublish: (state) => published.push({ ...state }),
    screenApi: null,
    startupTimeoutMs: 35,
    restartBaseDelayMs: 15,
    maxAutoRestarts: 2,
    healthyResetMs: 40,
    spawnFn: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        killed: false,
        kill() { this.killed = true; },
      });
      children.push(child);
      return child;
    },
  });

  try {
    // 1. Child #1 hangs during startup -> startupTimeoutMs triggers auto-restart #1
    br.start();
    assert.equal(children.length, 1);
    t.mock.timers.tick(34);
    assert.equal(children[0].killed, false);
    t.mock.timers.tick(1);
    assert.equal(children[0].killed, true, 'hung child #1 should be terminated');
    t.mock.timers.tick(15);
    assert.equal(children.length, 2, 'supervisor should spawn child #2');
    assert.ok(published.some(s => s.restarting === true && s.autoRestartCount === 1));

    // 2. Child #2 logs a stderr error and crashes -> triggers auto-restart #2
    children[1].stderr.write('RuntimeError: raw socket bind failed\n');
    t.mock.timers.tick(15);
    children[1].emit('close', 1);
    t.mock.timers.tick(29);
    assert.equal(children.length, 2, 'second retry uses exponential backoff');
    t.mock.timers.tick(1);
    assert.equal(children.length, 3, 'supervisor should spawn child #3');
    assert.ok(published.some(s => s.restarting === true && s.autoRestartCount === 2));

    // 3. Child #3 also crashes -> exhausts maxAutoRestarts (2) -> enters failed with clear Chinese prompt
    children[2].stderr.write('WinError 10013 socket conflict\n');
    t.mock.timers.tick(15);
    children[2].emit('close', 1);
    const failedState = published.at(-1);
    assert.equal(failedState.status, 'failed');
    assert.equal(failedState.restarting, false);
    assert.ok(failedState.failureReason.includes('立即重启采集'), `unexpected failureReason: ${failedState.failureReason}`);
    assert.ok(failedState.failureReason.includes('WinError 10013'), `should include stderr tail: ${failedState.failureReason}`);

    // 4. User clicks 1-click restart (battle-reports-restart IPC) -> resets counter and recovers to listening
    const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
    const restarted = handlers.get('battle-reports-restart')(senderEvent);
    assert.equal(children.length, 4, 'manual 1-click restart spawns child #4');
    assert.equal(restarted.status, 'starting');
    assert.equal(restarted.restarting, false);
    assert.equal(restarted.failureReason, '');

    children[3].stdout.write(JSON.stringify({ kind: 'status', status: 'listening' }) + '\n');
    t.mock.timers.tick(40);
    const healthy = published.at(-1);
    assert.equal(healthy.status, 'listening');
    assert.equal(healthy.autoRestartCount, 0);
    assert.equal(healthy.restarting, false);
    assert.equal(healthy.failureReason, '');

    // 5. Active worker emits a live report, then crashes -> auto-restart MUST clear stale report to null
    children[3].stdout.write(JSON.stringify({
      kind: 'report',
      report: {
        capture: { match: 7, round: 5 },
        rounds: { 5: { phase: 'prep' } },
        players: { 1: 'P1' },
      },
    }) + '\n');
    assert.equal(published.at(-1).report.capture.match, 7);
    assert.equal(published.at(-1).report.capture.round, 5);

    const beforeCrashLen = published.length;
    children[3].emit('close', 1);
    t.mock.timers.tick(15);
    assert.equal(children.length, 5);
    const restartEntries = published.slice(beforeCrashLen).filter(s => s.restarting === true && s.status === 'starting');
    assert.ok(restartEntries.length >= 1, 'should publish restarting state on crash');
    assert.equal(restartEntries.at(-1).report, null, 'auto-restart start(true) must clear stale state.report to null');

    children[4].stdout.write(JSON.stringify({ kind: 'status', status: 'listening' }) + '\n');
    assert.equal(published.at(-1).status, 'listening');
    assert.equal(published.at(-1).restarting, false);
    assert.equal(published.at(-1).report, null, 'restarted worker in lobby must stay at report: null');
  } finally {
    br.dispose();
  }
});

test('worker supervisor fails fast without useless retries when antivirus quarantines PRTS-Worker.exe (ENOENT)', () => {
  const published = [];
  let spawnCalls = 0;
  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  const br = installBattleReports({
    app: { isPackaged: true, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: { handle: () => {}, removeHandler: () => {} },
    product: loadProduct('stronghold'),
    onPublish: (state) => published.push({ ...state }),
    screenApi: null,
    restartBaseDelayMs: 10,
    maxAutoRestarts: 3,
    spawnFn: () => {
      spawnCalls += 1;
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {},
      });
      process.nextTick(() => {
        const err = Object.assign(new Error('spawn PRTS-Worker.exe ENOENT'), { code: 'ENOENT' });
        child.emit('error', err);
      });
      return child;
    },
  });

  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        assert.equal(spawnCalls, 1, 'ENOENT should not loop retries');
        const last = published.at(-1);
        assert.equal(last.status, 'failed');
        assert.equal(last.restarting, false);
        assert.equal(last.autoRestartCount, 0);
        assert.ok(last.failureReason.includes('PRTS-Worker.exe'));
        assert.ok(last.failureReason.includes('信任区'));
        br.dispose();
        resolve();
      } catch (err) {
        br.dispose();
        reject(err);
      }
    }, 45);
    br.start();
  });
});

test('corrupted worker stdout chunks and extreme window coordinates never throw or break state', async () => {
  const published = [];
  let fakeChild;
  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: { handle: () => {}, removeHandler: () => {} },
    product: loadProduct('stronghold'),
    onPublish: (state) => published.push({ ...state }),
    screenApi: null,
    spawnFn: () => {
      fakeChild = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {},
      });
      return fakeChild;
    },
  });

  try {
    br.start();
    // Feed corrupted JSON, primitives, arrays, partial split chunks, and valid status
    fakeChild.stdout.write('not-json-at-all\nnull\n[]\n{"kind":"unknown"}\n{"kind":"status","status":"bogus"}\n');
    fakeChild.stdout.write('{"kind":"status","stat');
    fakeChild.stdout.write('us":"listening"}\n');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(published.at(-1).status, 'listening');

    // Extreme / malformed MuMu window rects
    assert.deepEqual(
      parseSourceMessage({ kind: 'source', client: 'mumu', mumuWindow: { x: NaN, y: 0, width: -50, height: 0 } }),
      { clientSource: 'mumu', mumuWindow: null },
    );
    const extremeDrawer = computeMumuDrawerBounds({
      mumuWindow: { x: -5000, y: -3000, width: 99999, height: 99999 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    });
    assert.ok(extremeDrawer.bounds.width >= 390 && extremeDrawer.bounds.width <= 1920);
    assert.ok(extremeDrawer.bounds.height >= 500 && extremeDrawer.bounds.height <= 1040);

    const extremeHud = computeMumuHudBounds({
      mumuWindow: { x: 99999, y: 99999, width: 200, height: 100 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    });
    assert.ok(extremeHud.x >= 0 && extremeHud.x + extremeHud.width <= 1920);
    assert.ok(extremeHud.y >= 0 && extremeHud.y + extremeHud.height <= 1040);
  } finally {
    br.dispose();
  }
});

test('HUD overlay exposes sm/md/lg presets, picks md on 2K displays, and persists scale changes', async () => {
  const os = require('node:os');
  assert.deepEqual(HUD_SCALES, {
    sm: { width: 500, height: 248 },
    md: { width: 580, height: 280 },
    lg: { width: 660, height: 316 },
  });
  assert.equal(defaultHudScaleForWorkArea({ width: 2560, height: 1400 }), 'md');
  assert.equal(defaultHudScaleForWorkArea({ width: 1440, height: 900 }), 'sm');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hud-prefs-'));
  const handlers = {};
  const fakeMain = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: 'prts://app/' }, send: () => {} },
  };
  const overlay = installHudOverlay({
    app: { getPath: () => tmpDir },
    mainWindow: fakeMain,
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    globalShortcut: null,
    product: loadProduct('stronghold'),
  });
  try {
    const res = await handlers['hud-overlay-scale'](
      { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame },
      'lg',
    );
    assert.equal(res.scale, 'lg');
    assert.deepEqual(overlay.getScaleBounds(), { width: 660, height: 316 });
    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'hud-prefs.json'), 'utf8'));
    assert.equal(saved.scale, 'lg');
  } finally {
    overlay.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Multi-monitor anchoring: HUD defaults to the monitor where mainWindow lives instead of always jumping to primary display
  const secondaryWorkArea = { x: 2048, y: 0, width: 1280, height: 672 };
  const primaryWorkArea = { x: 0, y: 0, width: 2048, height: 1104 };
  const fakeScreen = {
    getPrimaryDisplay: () => ({ workArea: primaryWorkArea }),
    getDisplayMatching: (rect) => ({ workArea: rect.x >= 2048 ? secondaryWorkArea : primaryWorkArea }),
  };
  const fakeSecondaryMain = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 2100, y: 60, width: 1180, height: 600 }),
  };
  assert.deepEqual(
    resolveHudDisplayWorkArea({ screenApi: fakeScreen, mainWindow: fakeSecondaryMain }),
    secondaryWorkArea,
  );
  assert.deepEqual(
    resolveHudDisplayWorkArea({ screenApi: fakeScreen, mainWindow: null }),
    primaryWorkArea,
  );
});

test('HUD overlay supports top-left anchored collapse, Alt+Z/F8 fallback shortcut, click-through toggle, and Peek hold', async () => {
  const os = require('node:os');
  assert.equal(HUD_COLLAPSED_HEIGHT, 36);
  assert.deepEqual(getHudDimensions('md', true), { width: 580, height: 36 });
  assert.deepEqual(getHudDimensions('md', false), { width: 580, height: 280 });

  // Top-left (x, y) MUST remain strictly locked across collapse <-> expand
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const collapsedBounds = computeAnchoredHudBounds({ x: 140, y: 28, width: 580, height: 280 }, { width: 580, height: 36 }, workArea);
  assert.deepEqual(collapsedBounds, { x: 140, y: 28, width: 580, height: 36 });
  const expandedBounds = computeAnchoredHudBounds(collapsedBounds, { width: 580, height: 280 }, workArea);
  assert.deepEqual(expandedBounds, { x: 140, y: 28, width: 580, height: 280 });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hud-collapse-'));
  const handlers = {};
  const registered = new Map();
  const fakeMain = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: 'prts://app/' }, send: () => {} },
  };
  const fakeShortcut = {
    register: (accel, cb) => {
      // Simulate Alt+Z already taken (e.g., GeForce Experience) so it falls back to F8
      if (accel === 'Alt+Z') return false;
      registered.set(accel, cb);
      return true;
    },
    unregister: (accel) => { registered.delete(accel); },
  };
  const overlay = installHudOverlay({
    app: { getPath: () => tmpDir },
    mainWindow: fakeMain,
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    globalShortcut: fakeShortcut,
    product: loadProduct('stronghold'),
    createPeekWatcher: () => ({ stop() {} }),
  });
  const senderEvt = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
  try {
    assert.equal(overlay.getState().collapseShortcut, 'F8');
    assert.equal(overlay.getState().collapseShortcutAvailable, true);
    assert.equal(overlay.getState().collapsed, false);

    // Collapse via IPC -> persists collapsed=true and shrinks scale bounds to 36px
    const s1 = await handlers['hud-overlay-collapse'](senderEvt, true);
    assert.equal(s1.collapsed, true);
    assert.equal(s1.peeking, false);
    assert.equal(overlay.getScaleBounds().height, HUD_COLLAPSED_HEIGHT);
    const saved = JSON.parse(fs.readFileSync(path.join(tmpDir, 'hud-prefs.json'), 'utf8'));
    assert.equal(saved.collapsed, true);

    // Peek hold temporarily expands height without modifying persisted collapsed flag
    const sPeekOn = await handlers['hud-overlay-peek'](senderEvt, true);
    assert.equal(sPeekOn.collapsed, true);
    assert.equal(sPeekOn.peeking, true);
    assert.equal(overlay.getScaleBounds().height, HUD_SCALES[sPeekOn.scale].height);

    const sPeekOff = await handlers['hud-overlay-peek'](senderEvt, false);
    assert.equal(sPeekOff.collapsed, true);
    assert.equal(sPeekOff.peeking, false);
    assert.equal(overlay.getScaleBounds().height, HUD_COLLAPSED_HEIGHT);

    // Scale switch while collapsed preserves collapsed height
    const sLg = await handlers['hud-overlay-scale'](senderEvt, 'lg');
    assert.equal(sLg.scale, 'lg');
    assert.deepEqual(overlay.getScaleBounds(), { width: 660, height: HUD_COLLAPSED_HEIGHT });

    // Custom collapse shortcut via IPC
    const sCustom = await handlers['hud-overlay-collapse-shortcut'](senderEvt, 'Alt+X');
    assert.equal(sCustom.collapseShortcut, 'Alt+X');
    assert.equal(registered.has('Alt+X'), true);
    assert.equal(registered.has('F8'), false);
  } finally {
    overlay.dispose();
    assert.equal(registered.size, 0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parsePnputilNpcapDrivers handles EN/ZH pnputil output with strict Npcap allowlist and deduplication', () => {
  const sample = `
Microsoft PnP Utility

Published Name:     oem12.inf
Original Name:      npcap.inf
Provider Name:      Insecure.Com LLC.
Class Name:         NetService

Published Name:     oem14.inf
Original Name:      npcap.inf
Provider Name:      Nmap Project
Class Name:         NetService

Published Name:     oem15.inf
Original Name:      wintun.inf
Provider Name:      WireGuard LLC

Published Name:     oem16.inf
Original Name:      npcap.inf
Provider Name:      SomeOtherVendor Inc.

Published Name:     oem17.inf
Original Name:      custom-net.inf
Provider Name:      Npcap Helper ThirdParty

Microsoft PnP 工具

发布名称:           OEM12.INF
原始名称:           Npcap.INF
提供程序名称:       Npcap

发布名称:           oem21.inf
原始名称:           npcap.inf
提供程序名称:       Insecure.Com LLC.
`;
  assert.deepEqual(parsePnputilNpcapDrivers(sample), ['oem12.inf', 'oem14.inf', 'oem21.inf']);
  assert.deepEqual(parsePnputilNpcapDrivers(''), []);
});

test('parseSymlinkEvaluationDisabled, parseNpcapInstallLog, and detectConflictingNetworkApps parse Windows diagnostics accurately', () => {
  assert.equal(
    parseSymlinkEvaluationDisabled(`
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem
    SymlinkLocalToLocalEvaluation    REG_DWORD    0x0
    SymlinkLocalToRemoteEvaluation    REG_DWORD    0x1
`),
    true,
  );
  assert.equal(
    parseSymlinkEvaluationDisabled(`
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem
    SymlinkLocalToLocalEvaluation    REG_DWORD    0x1
    SymlinkLocalToRemoteEvaluation    REG_DWORD    0
`),
    true,
  );
  assert.equal(
    parseSymlinkEvaluationDisabled(`
HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\FileSystem
    SymlinkLocalToLocalEvaluation    REG_DWORD    0x1
    SymlinkLocalToRemoteEvaluation    REG_DWORD    0x1
    SymlinkRemoteToLocalEvaluation    REG_DWORD    0x0
    SymlinkRemoteToRemoteEvaluation    REG_DWORD    0x0
`),
    false,
  );

  assert.deepEqual(
    parseNpcapInstallLog('Error 0x800705b7 ERROR_SYMLINK_CLASS_DISABLED\nFailed to create the npcap service\nCannot completely uninstall Npcap, files in use\n0x80070430 marked for deletion 1072'),
    {
      symlinkDisabled: true,
      filesInUse: true,
      markedForDelete: true,
      serviceCreateFailed: true,
      alreadyExists: false,
    },
  );
  assert.deepEqual(
    parseNpcapInstallLog('Failed to create the npcap service: 0x800700b7 ERROR_ALREADY_EXISTS'),
    {
      symlinkDisabled: false,
      filesInUse: false,
      markedForDelete: false,
      serviceCreateFailed: true,
      alreadyExists: true,
    },
  );
  assert.deepEqual(parseNpcapInstallLog('Npcap installed cleanly'), {
    symlinkDisabled: false,
    filesInUse: false,
    markedForDelete: false,
    serviceCreateFailed: false,
    alreadyExists: false,
  });

  const tasklistCsv = [
    '"System Idle Process","0","Services","0","8 K"',
    '"Clash for Windows.exe","4120","Console","1","92,000 K"',
    '"clash-verge.exe","4200","Console","1","80,000 K"',
    '"clash-nyanpasu.exe","4300","Console","1","70,000 K"',
    '"mihomo.exe","4400","Console","1","40,000 K"',
    '"Wireshark.exe","4500","Console","1","120,000 K"',
    '"dumpcap.exe","4504","Console","1","10,000 K"',
    '"uu.exe","4600","Console","1","55,000 K"',
    '"UUBooster.exe","4604","Console","1","30,000 K"',
  ].join('\n');
  assert.deepEqual(detectConflictingNetworkApps(tasklistCsv), [
    'Clash for Windows',
    'Clash Verge',
    'Clash Nyanpasu',
    'Mihomo/Clash',
    'Wireshark',
    'UU 加速器',
  ]);
});

test('prepareNpcapEnvironment skips when installed or non-win32, repairs symlink/services/drivers safely, and detects 1072 reboot', async () => {
  let commandCount = 0;
  const skippedNonWin = await prepareNpcapEnvironment({
    platform: 'linux',
    hasNpcapFn: () => false,
    runCommand: async () => { commandCount += 1; return { code: 0, stdout: '', stderr: '' }; },
  });
  assert.deepEqual(skippedNonWin, { cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false });
  assert.equal(commandCount, 0);

  const skippedInstalled = await prepareNpcapEnvironment({
    platform: 'win32',
    hasNpcapFn: () => true,
    runCommand: async () => { commandCount += 1; return { code: 0, stdout: '', stderr: '' }; },
  });
  assert.deepEqual(skippedInstalled, { cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false });
  assert.equal(commandCount, 0);

  // Full cleanup: repairs L2L/L2R, stops & deletes npcap, preserves npf when legacy WinPcap exists, deletes only allowlisted oem drivers
  const callsWithWinPcap = [];
  let npcapPolls = 0;
  const resWithWinPcap = await prepareNpcapEnvironment({
    platform: 'win32',
    hasNpcapFn: () => false,
    hasLegacyWinPcapFn: () => true,
    removePathFn: () => {},
    sleepFn: async () => {},
    runCommand: async (file, args) => {
      callsWithWinPcap.push([file, ...args]);
      if (file === 'reg.exe' && args[0] === 'query' && args[1].endsWith('FileSystem')) {
        return { code: 0, stdout: '    SymlinkLocalToLocalEvaluation    REG_DWORD    0x0\n', stderr: '' };
      }
      if (file === 'reg.exe' && args[0] === 'query' && args[1].endsWith('Network')) {
        return { code: 0, stdout: '    MaxNumFilters    REG_DWORD    0xe\n', stderr: '' };
      }
      if (file === 'sc.exe' && args[0] === 'query' && args[1] === 'npcap') {
        npcapPolls += 1;
        return npcapPolls === 1
          ? { code: 0, stdout: 'STATE : 4 RUNNING', stderr: '' }
          : { code: 0, stdout: 'STATE : 1 STOPPED', stderr: '' };
      }
      if (file === 'pnputil.exe' && args[0] === '/enum-drivers') {
        return {
          code: 0,
          stdout: 'Published Name: oem9.inf\nOriginal Name: npcap.inf\nProvider Name: Nmap Project\n\nPublished Name: oem10.inf\nOriginal Name: realtek.inf\nProvider Name: Realtek\n',
          stderr: '',
        };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(resWithWinPcap, {
    cleanedServices: ['npcap'],
    cleanedDrivers: ['oem9.inf'],
    repairedSymlink: true,
    repairedMaxFilters: false,
    needsReboot: false,
  });
  assert.ok(callsWithWinPcap.some((c) => c.join(' ') === 'fsutil.exe behavior set SymlinkEvaluation L2L:1 L2R:1'));
  assert.ok(!callsWithWinPcap.some((c) => c.join(' ').includes('npf')), 'must preserve legacy WinPcap npf service');
  assert.ok(!callsWithWinPcap.some((c) => c.join(' ').includes('oem10.inf')), 'must never delete non-Npcap driver');

  // When legacy WinPcap is absent and delete hits 1072 -> cleans npf and marks needsReboot
  const res1072 = await prepareNpcapEnvironment({
    platform: 'win32',
    hasNpcapFn: () => false,
    hasLegacyWinPcapFn: () => false,
    removePathFn: () => {},
    sleepFn: async () => {},
    runCommand: async (file, args) => {
      if (file === 'reg.exe' && args[0] === 'query' && args[1].endsWith('FileSystem')) {
        return { code: 0, stdout: '    SymlinkLocalToLocalEvaluation    REG_DWORD    0x1\n', stderr: '' };
      }
      if (file === 'reg.exe' && args[0] === 'query' && args[1].endsWith('Network')) {
        return { code: 0, stdout: '    MaxNumFilters    REG_DWORD    0x8\n', stderr: '' };
      }
      if (file === 'sc.exe' && args[0] === 'query' && args[1] === 'npcap') return { code: 1060, stdout: '', stderr: '' };
      if (file === 'sc.exe' && args[0] === 'query' && args[1] === 'npf') return { code: 0, stdout: 'STATE : 1 STOPPED', stderr: '' };
      if (file === 'sc.exe' && args[0] === 'stop' && args[1] === 'npf') return { code: 1062, stdout: '', stderr: '' };
      if (file === 'sc.exe' && args[0] === 'delete' && args[1] === 'npf') {
        return { code: 1072, stdout: '', stderr: '[SC] DeleteService FAILED 1072: The specified service has been marked for deletion.' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(res1072, {
    cleanedServices: ['npf'],
    cleanedDrivers: [],
    repairedSymlink: false,
    repairedMaxFilters: true,
    needsReboot: true,
  });
});

test('formatNpcapFailureMessage and runNpcapInstaller diagnose 1072 reboot, conflicting apps, 0x800705b7, and fallback', async () => {
  const os = require('node:os');
  const m1 = formatNpcapFailureMessage({ prep: { needsReboot: true }, logDiag: {}, conflicts: ['Clash Verge'], exitCode: 1072 });
  assert.ok(m1.includes('1072') && m1.includes('重启电脑'));
  assert.ok(m1.includes('未安装 Npcap 前仍可通过内置通道正常记录本路战报'));

  const m2 = formatNpcapFailureMessage({
    prep: { needsReboot: false },
    logDiag: { filesInUse: true },
    conflicts: ['Clash for Windows', 'Wireshark'],
    exitCode: 1,
  });
  assert.ok(m2.includes('Clash for Windows') && m2.includes('Wireshark'));
  assert.ok(m2.includes('未安装 Npcap 前仍可通过内置通道正常记录本路战报'));

  const m3 = formatNpcapFailureMessage({
    prep: { needsReboot: false },
    logDiag: { symlinkDisabled: true, serviceCreateFailed: true },
    conflicts: [],
    exitCode: 1,
  });
  assert.ok(m3.includes('0x800705b7') && m3.includes('符号链接'));
  assert.ok(m3.includes('未安装 Npcap 前仍可通过内置通道正常记录本路战报'));

  const m4 = formatNpcapFailureMessage({ prep: {}, logDiag: {}, conflicts: [], exitCode: 2 });
  assert.ok(m4.includes('安装向导已关闭') && m4.includes('未安装 Npcap 前仍可通过内置通道正常记录本路战报'));

  // runNpcapInstaller short-circuits before downloading if prep.needsReboot is true
  let fetched = false;
  const progressEvents = [];
  const rebootResult = await runNpcapInstaller({
    hasNpcapFn: () => false,
    onProgress: (status, message) => progressEvents.push({ status, message }),
    prepareEnvFn: async () => ({ cleanedServices: ['npcap'], cleanedDrivers: [], repairedSymlink: false, needsReboot: true }),
    fetchFn: async () => { fetched = true; return ''; },
  });
  assert.equal(fetched, false);
  assert.equal(rebootResult.installed, false);
  assert.equal(rebootResult.exitCode, 1072);
  assert.equal(rebootResult.needsReboot, true);
  assert.ok(rebootResult.failureMessage.includes('1072'));
  assert.ok(progressEvents.some((e) => e.status === 'installing' && e.message.includes('残留')));

  // runNpcapInstaller inspects failure logs & conflicts when installer closes without wpcap.dll
  const failedResult = await runNpcapInstaller({
    hasNpcapFn: () => false,
    prepareEnvFn: async () => ({ cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, needsReboot: false }),
    fetchFn: async (url, opts) => {
      if (opts?.destPath) {
        fs.writeFileSync(opts.destPath, 'stub', 'utf8');
        return { bytes: 4 };
      }
      assert.ok(url.includes('npcap.com/dist'));
      return '<a href="npcap-1.80.exe">npcap-1.80.exe</a>';
    },
    spawnFn: () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit('close', 1));
      return child;
    },
    inspectFailureFn: async () => ({
      prep: { cleanedServices: [], cleanedDrivers: [], repairedSymlink: true, needsReboot: false },
      logDiag: { symlinkDisabled: true, filesInUse: false, markedForDelete: false, serviceCreateFailed: true },
      conflicts: ['Clash Verge'],
    }),
  });
  assert.equal(failedResult.installed, false);
  assert.equal(failedResult.version, '1.80');
  assert.equal(failedResult.exitCode, 1);
  assert.equal(failedResult.needsReboot, false);
  assert.ok(failedResult.failureMessage.includes('Clash Verge'));

  // inspectNpcapFailure reads fresh install.log tail, runs fsutil on 0x800705b7, and reads tasklist
  const tmpProgFiles = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-progfiles-'));
  try {
    const npcapLogDir = path.join(tmpProgFiles, 'Npcap');
    fs.mkdirSync(npcapLogDir, { recursive: true });
    fs.writeFileSync(path.join(npcapLogDir, 'NPFInstall.log'), 'Failed to create the npcap service: 0x800705b7\n', 'utf8');
    const cmds = [];
    const diag = await inspectNpcapFailure({
      startedAt: Date.now(),
      programFilesDir: tmpProgFiles,
      hasNpcapFn: () => false,
      prepareEnvFn: async () => ({ cleanedServices: [], cleanedDrivers: ['oem1.inf'], repairedSymlink: false, needsReboot: false }),
      runCommand: async (file, args) => {
        cmds.push([file, ...args]);
        if (file === 'tasklist.exe') {
          return { code: 0, stdout: '"Clash for Windows.exe","99","Console","1","50 K"\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    assert.equal(diag.logDiag.symlinkDisabled, true);
    assert.equal(diag.logDiag.serviceCreateFailed, true);
    assert.equal(diag.prep.repairedSymlink, true);
    assert.deepEqual(diag.conflicts, ['Clash for Windows']);
    assert.ok(cmds.some((c) => c.join(' ') === 'fsutil.exe behavior set SymlinkEvaluation L2L:1 L2R:1'));
    assert.ok(cmds.some((c) => c.join(' ') === 'tasklist.exe /FO CSV /NH'));
  } finally {
    fs.rmSync(tmpProgFiles, { recursive: true, force: true });
  }
});

function npcapTestDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'npcap-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function installerFixture() {
  const bytes = Buffer.alloc(64 * 1024);
  bytes.write('MZ');
  return bytes;
}

test('Npcap downloads use Electron fetch, constrain every redirect and remove invalid downloads', async (t) => {
  const destPath = path.join(npcapTestDirectory(t), 'download.exe');
  const bytes = installerFixture();
  const calls = [];
  const result = await fetchNpcapUrl(NPCAP_180_URL, { destPath, electronNet: {
    fetch: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.method, 'GET');
      assert.match(init.headers['User-Agent'], /Mozilla/);
      assert.equal(init.headers.Accept, '*/*');
      return calls.length === 1 ? new Response(null, { status: 302, headers: { location: '/binary' } }) : new Response(bytes);
    },
  } });
  assert.deepEqual(calls, [NPCAP_180_URL, 'https://npcap.com/binary']);
  assert.deepEqual(result, { bytes: bytes.length });
  assert.deepEqual(fs.readFileSync(destPath), bytes);
  fs.unlinkSync(destPath);

  for (const location of ['https://example.org/file', 'http://npcap.com/file', 'https://name:pw@npcap.com/file']) {
    let requests = 0;
    await assert.rejects(fetchNpcapUrl(NPCAP_180_URL, { destPath, electronNet: {
      fetch: async () => {
        assert.equal(++requests, 1);
        return new Response(null, { status: 307, headers: { location } });
      },
    } }), /非官方/);
  }
  let redirects = 0;
  await assert.rejects(fetchNpcapUrl(NPCAP_180_URL, { electronNet: { fetch: async () => {
    redirects++;
    return new Response(null, { status: 302, headers: { location: '/again' } });
  } } }), /重定向次数/);
  assert.equal(redirects, 4);
  for (const [response, pattern, maxBytes] of [
    [new Response(null, { status: 403 }), /HTTP 403.*浏览器下 1\.80/],
    [new Response('<html/>', { headers: { 'content-type': 'text/html' } }), /网页校验页/],
    [new Response(Buffer.alloc(bytes.length)), /不完整或被拦截/],
    [new Response('MZ'), /不完整或被拦截/],
    [new Response(bytes), /体积超出/, 1024],
  ]) {
    await assert.rejects(fetchNpcapUrl(NPCAP_180_URL, {
      destPath, maxBytes, electronNet: { fetch: async () => response },
    }), pattern);
    assert.equal(fs.existsSync(destPath), false);
  }
});

test('Electron manual redirect cancellation uses the same proxy stack and validates the next URL', async () => {
  const calls = [];
  const electronNet = {
    fetch: async (url) => {
      calls.push(url);
      if (url === NPCAP_180_URL) throw new Error('Redirect was cancelled');
      return new Response('official directory');
    },
    request: (options) => {
      calls.push(options.url);
      assert.equal(options.redirect, 'manual');
      const req = new EventEmitter();
      req.abort = () => { req.emit('abort'); req.emit('close'); };
      req.setHeader = () => {};
      req.end = () => req.emit('redirect', 302, 'GET', '/listing');
      return req;
    },
  };
  assert.equal(await fetchNpcapUrl(NPCAP_180_URL, { electronNet }), 'official directory');
  assert.deepEqual(calls, [NPCAP_180_URL, NPCAP_180_URL, 'https://npcap.com/listing']);
});

test('Node HTTPS fallback applies the same installer checks as Electron', async (t) => {
  const destPath = path.join(npcapTestDirectory(t), 'download.exe');
  const bytes = installerFixture();
  let payload = bytes;
  let type = 'application/octet-stream';
  t.mock.method(require('node:https'), 'get', (_url, _options, callback) => {
    const res = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': type } });
    callback(res);
    res.end(payload);
    return new EventEmitter();
  });
  const options = { destPath, electronNet: null };
  await fetchNpcapUrl(NPCAP_180_URL, options);
  assert.deepEqual(fs.readFileSync(destPath), bytes);
  fs.unlinkSync(destPath);
  payload = Buffer.alloc(bytes.length);
  await assert.rejects(fetchNpcapUrl(NPCAP_180_URL, options), /不完整或被拦截/);
  type = 'text/html';
  await assert.rejects(fetchNpcapUrl(NPCAP_180_URL, options), /网页校验页/);
  assert.equal(fs.existsSync(destPath), false);
});

test('local Npcap validates names, size and MZ, preserves selected files, and diagnoses installation failures', async (t) => {
  const dir = npcapTestDirectory(t);
  const installerPath = path.join(dir, 'npcap-1.80 (1).exe');
  const bytes = installerFixture();
  const other = path.join(dir, 'other.exe');
  fs.writeFileSync(other, bytes);
  for (const invalid of [undefined, '', dir, other, installerPath]) {
    assert.throws(() => validateLocalNpcapInstaller(invalid), /请选择/);
  }
  for (const bad of [Buffer.from('MZ'), Buffer.alloc(bytes.length)]) {
    fs.writeFileSync(installerPath, bad);
    assert.throws(() => validateLocalNpcapInstaller(installerPath), /格式、大小/);
  }
  fs.writeFileSync(installerPath, bytes);
  assert.deepEqual(validateLocalNpcapInstaller(installerPath), { filename: path.basename(installerPath), version: '1.80' });
  for (const success of [true, false]) {
    const calls = [];
    let installed = false;
    const result = await runLocalNpcapInstaller({
      installerPath, platform: 'win32', hasNpcapFn: () => installed,
      prepareEnvFn: async () => { calls.push('prepare'); return {}; },
      spawnFn: (exe, args, options) => {
        calls.push('spawn');
        assert.equal(exe, installerPath);
        assert.deepEqual(args, []);
        assert.deepEqual(options, { cwd: dir, windowsHide: false, stdio: 'ignore' });
        const child = new EventEmitter();
        installed = success;
        process.nextTick(() => child.emit('close', success ? 0 : 2));
        return child;
      },
      inspectFailureFn: async ({ exitCode }) => {
        assert.equal(exitCode, 2);
        calls.push('diagnose');
        return { failureMessage: '驱动安装失败' };
      },
    });
    assert.deepEqual(calls, success ? ['prepare', 'spawn'] : ['prepare', 'spawn', 'diagnose']);
    assert.equal(result.installed, success);
    assert.equal(result.version, '1.80');
    if (!success) {
      assert.equal(result.failureMessage, '驱动安装失败');
      assert.equal(result.canFallbackCompat180, false);
    }
    assert.deepEqual(fs.readFileSync(installerPath), bytes);
  }
});

test('Win11 directly downloads 1.80 by default and recovers from an unavailable latest directory', async () => {
  for (const options of [{}, { preferCompat180: false }]) {
    const urls = [];
    let installed = false;
    const result = await runNpcapInstaller({
      ...options, platform: 'win32', osRelease: '10.0.22631',
      hasNpcapFn: () => installed, prepareEnvFn: async () => ({}),
      fetchFn: async (url, { destPath }) => {
        urls.push(url);
        if (!destPath) throw new Error('HTTP 503');
      },
      spawnFn: () => {
        const child = new EventEmitter();
        installed = true;
        process.nextTick(() => child.emit('close', 0));
        return child;
      },
    });
    assert.deepEqual(result, { installed: true, version: '1.80', exitCode: 0 });
    assert.deepEqual(urls, options.preferCompat180 === false ? ['https://npcap.com/dist/', NPCAP_180_URL] : [NPCAP_180_URL]);
  }
});

test('battle-reports-install-npcap stops worker before install, surfaces failureMessage, auto-resumes on failure, and respects pause', async (t) => {
  const published = [];
  const handlers = new Map();
  const children = [];
  let npcapPresent = false;
  let workerRunningDuringInstall = null;
  const dir = npcapTestDirectory(t);
  const installerPath = path.join(dir, 'npcap-1.80.exe');
  let selection = { canceled: true, filePaths: [] };
  let nextInstallResult = {
    installed: false,
    version: '1.80',
    exitCode: 1072,
    needsReboot: true,
    failureMessage: '已自动清理旧版残留（1072），请重启电脑一次后再试；未安装 Npcap 前仍可通过内置通道正常记录本路战报。',
  };

  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    product: loadProduct('stronghold'),
    onPublish: (state) => published.push({ ...state }),
    screenApi: null,
    hasNpcapFn: () => npcapPresent,
    chooseLocalNpcapInstallerFn: async () => selection,
    runLocalNpcapInstallerFn: async (options) => {
      assert.equal(options.installerPath, installerPath);
      workerRunningDuringInstall = children.some((c) => !c.killed);
      npcapPresent = true;
      return { installed: true, version: '1.80', exitCode: 0 };
    },
    runNpcapInstallerFn: async ({ preferCompat180 }) => {
      assert.equal(preferCompat180, true);
      workerRunningDuringInstall = children.some((c) => !c.killed);
      if (nextInstallResult.installed) {
        npcapPresent = true;
      }
      return nextInstallResult;
    },
    spawnFn: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        killed: false,
        kill() {
          this.killed = true;
          process.nextTick(() => this.emit('close', 0));
        },
      });
      children.push(child);
      return child;
    },
  });

  try {
    const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
    br.start();
    children[0].stdout.write(JSON.stringify({ kind: 'status', status: 'listening' }) + '\n');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(children.length, 1);

    const localInstall = handlers.get('battle-reports-install-npcap-local');
    const current = handlers.get('battle-reports-get')(senderEvent);
    const choosing = localInstall(senderEvent);
    assert.equal(await handlers.get('battle-reports-install-npcap')(senderEvent), current);
    assert.equal(await choosing, current);
    selection = { canceled: false, filePaths: [installerPath] };
    fs.writeFileSync(installerPath, 'broken');
    assert.equal((await localInstall(senderEvent)).npcapInstall.status, 'error');
    assert.equal(children.length, 1);
    assert.equal(children[0].killed, false);
    fs.writeFileSync(installerPath, installerFixture());
    const opened = [];
    const Module = require('node:module');
    const load = Module._load;
    const mock = t.mock.method(Module, '_load', function (name, ...args) {
      if (name === 'electron') return { shell: { openExternal: async (url) => opened.push(url) } };
      return load.call(this, name, ...args);
    });
    const openPage = handlers.get('battle-reports-open-npcap');
    await openPage(senderEvent);
    await openPage(senderEvent, { direct180: false });
    mock.mock.restore();
    assert.deepEqual(opened, [NPCAP_180_URL, NPCAP_DOWNLOAD_PAGE]);

    // 1. Install fails -> worker stopped before installer, failureMessage published, and worker auto-resumed in finally
    const failState = await handlers.get('battle-reports-install-npcap')(senderEvent);
    assert.equal(children[0].killed, true);
    assert.equal(workerRunningDuringInstall, false, 'worker must be stopped before Npcap installer runs');
    assert.equal(failState.npcapInstall.status, 'error');
    assert.ok(failState.npcapInstall.message.includes('1072'));
    assert.equal(children.length, 2, 'worker must be automatically resumed after failed/cancelled install');

    // 2. When paused before install, failure does not auto-resume worker
    handlers.get('battle-reports-enable')(senderEvent, false);
    assert.equal(children[1].killed, true);
    const pausedFailState = await handlers.get('battle-reports-install-npcap')(senderEvent);
    assert.equal(pausedFailState.status, 'paused');
    assert.equal(children.length, 2, 'paused capture must stay paused after install failure');

    // 3. When paused and installer succeeds -> hot-switches npcapInstalled without starting worker
    nextInstallResult = { installed: true, version: '1.80', exitCode: 0 };
    const pausedOkState = await handlers.get('battle-reports-install-npcap')(senderEvent);
    assert.equal(pausedOkState.npcapInstalled, true);
    assert.equal(pausedOkState.npcapInstall.status, 'installed');
    assert.equal(children.length, 2, 'paused capture must stay paused after install success');

    // 4. When running and installer succeeds -> stops worker before install, hot-switches, and starts new worker
    npcapPresent = false;
    handlers.get('battle-reports-enable')(senderEvent, true);
    assert.equal(children.length, 3);
    workerRunningDuringInstall = null;
    const okState = await localInstall(senderEvent);
    assert.equal(children[2].killed, true);
    assert.equal(workerRunningDuringInstall, false, 'worker must be stopped before Npcap installer runs');
    assert.equal(okState.npcapInstalled, true);
    assert.equal(okState.npcapInstall.status, 'installed');
    assert.ok(okState.npcapInstall.message.includes('v1.80'));
    assert.equal(children.length, 4);

    // 5. stopAndWait resolves promptly on timeout even if a hung child never emits close/exit
    children[3].kill = () => {};
    const t0 = Date.now();
    await br.stopAndWait(25);
    assert.ok(Date.now() - t0 < 400);
  } finally {
    br.dispose();
  }
});

test('Npcap defaults to 1.80 on Win10 and Win11 and supports opt-in latest on Win11', async () => {
  assert.equal(isWindows10OrOlder('10.0.19045', 'win32'), true);
  assert.equal(isWindows10OrOlder('10.0.10240', 'win32'), true);
  assert.equal(isWindows10OrOlder('6.1.7601', 'win32'), true);
  assert.equal(isWindows10OrOlder('6.3.9600', 'win32'), true);
  assert.equal(isWindows10OrOlder('10.0.22000', 'win32'), false);
  assert.equal(isWindows10OrOlder('10.0.22631', 'win32'), false);
  assert.equal(isWindows10OrOlder('11.0.26100', 'win32'), false);
  assert.equal(isWindows10OrOlder('10.0.19045', 'linux'), false);
  assert.equal(isWindows10OrOlder('invalid', 'win32'), false);
  assert.equal(isWindows10OrOlder('', 'win32'), false);

  const fullHtml = `
    <a href="npcap-1.79.exe">npcap-1.79.exe</a>
    <a href="npcap-1.80.exe">npcap-1.80.exe</a>
    <a href="npcap-1.89.exe">npcap-1.89.exe</a>
    <a href="npcap-1.100.exe">npcap-1.100.exe</a>
  `;
  assert.deepEqual(
    pickNpcapInstallerForOs(fullHtml, { platform: 'win32', release: '10.0.19045' }),
    {
      version: '1.80',
      filename: 'npcap-1.80.exe',
      url: 'https://npcap.com/dist/npcap-1.80.exe',
      reason: 'win10-compat',
    },
  );
  assert.deepEqual(
    pickNpcapInstallerForOs(fullHtml, { platform: 'win32', release: '10.0.22631', preferCompat180: false }),
    {
      version: '1.100',
      filename: 'npcap-1.100.exe',
      url: 'https://npcap.com/dist/npcap-1.100.exe',
      reason: 'latest',
    },
  );
  // Fallback on Win10 when 1.80 is missing: highest <= 1.80, then latest
  const no180Html = '<a href="npcap-1.78.exe"></a><a href="npcap-1.79.exe"></a><a href="npcap-1.85.exe"></a>';
  assert.equal(pickNpcapInstallerForOs(no180Html, { platform: 'win32', release: '10.0.19045' }).version, '1.79');
  const onlyNewerHtml = '<a href="npcap-1.85.exe"></a><a href="npcap-1.90.exe"></a>';
  assert.equal(pickNpcapInstallerForOs(onlyNewerHtml, { platform: 'win32', release: '10.0.19045' }).version, '1.90');

  // runNpcapInstaller uses Win10 compat download message & picks 1.80 on Win10
  const progress = [];
  const win10Urls = [];
  const win10Run = await runNpcapInstaller({
    platform: 'win32',
    osRelease: '10.0.19045',
    hasNpcapFn: () => false,
    prepareEnvFn: async () => ({ cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false }),
    onProgress: (status, message) => progress.push({ status, message }),
    fetchFn: async (url, opts) => {
      win10Urls.push(url);
      if (opts?.destPath) {
        fs.writeFileSync(opts.destPath, 'stub', 'utf8');
        return { bytes: 4 };
      }
      return fullHtml;
    },
    spawnFn: () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit('close', 1));
      return child;
    },
    inspectFailureFn: async () => ({
      prep: { cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false },
      logDiag: {},
      conflicts: [],
    }),
  });
  assert.equal(win10Run.version, '1.80');
  assert.deepEqual(win10Urls, [NPCAP_180_URL]);
  assert.equal(win10Run.canFallbackCompat180, false);
  assert.ok(progress.some((p) => p.status === 'downloading' && p.message.includes('Windows 10') && p.message.includes('npcap-1.80.exe')));

  // Win11 uses 1.80 by default as well.
  assert.deepEqual(
    pickNpcapInstallerForOs(fullHtml, { platform: 'win32', release: '10.0.22631' }),
    {
      version: '1.80',
      filename: 'npcap-1.80.exe',
      url: 'https://npcap.com/dist/npcap-1.80.exe',
      reason: 'default-compat',
    },
  );

  // Win11 download failure of latest automatically falls back to 1.80
  const fetchedUrls = [];
  const fallbackProgress = [];
  let win11Installed = false;
  const win11FallbackRun = await runNpcapInstaller({
    preferCompat180: false,
    platform: 'win32',
    osRelease: '10.0.22631',
    hasNpcapFn: () => win11Installed,
    prepareEnvFn: async () => ({ cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false }),
    onProgress: (status, message) => fallbackProgress.push({ status, message }),
    fetchFn: async (url, opts) => {
      fetchedUrls.push(url);
      if (opts?.destPath) {
        if (url.includes('npcap-1.100.exe')) {
          throw new Error('HTTP 503');
        }
        fs.writeFileSync(opts.destPath, 'stub', 'utf8');
        return { bytes: 4 };
      }
      return fullHtml;
    },
    spawnFn: () => {
      win11Installed = true;
      const child = new EventEmitter();
      process.nextTick(() => child.emit('close', 0));
      return child;
    },
  });
  assert.equal(win11FallbackRun.installed, true);
  assert.equal(win11FallbackRun.version, '1.80');
  assert.ok(fetchedUrls.some((u) => u.includes('npcap-1.100.exe')));
  assert.ok(fetchedUrls.some((u) => u.includes('npcap-1.80.exe')));
  assert.ok(fallbackProgress.some((p) => p.status === 'downloading' && p.message.includes('自动切换') && p.message.includes('npcap-1.80.exe')));

  // Win11 latest install failure without reboot surfaces canFallbackCompat180=true
  const win11InstallFail = await runNpcapInstaller({
    preferCompat180: false,
    platform: 'win32',
    osRelease: '10.0.22631',
    hasNpcapFn: () => false,
    prepareEnvFn: async () => ({ cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false }),
    fetchFn: async (_url, opts) => {
      if (opts?.destPath) {
        fs.writeFileSync(opts.destPath, 'stub', 'utf8');
        return { bytes: 4 };
      }
      return fullHtml;
    },
    spawnFn: () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit('close', 1));
      return child;
    },
    inspectFailureFn: async () => ({
      prep: { cleanedServices: [], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: false, needsReboot: false },
      logDiag: {},
      conflicts: [],
    }),
  });
  assert.equal(win11InstallFail.installed, false);
  assert.equal(win11InstallFail.version, '1.100');
  assert.equal(win11InstallFail.canFallbackCompat180, true);
});

test('parseMaxNumFilters, 0x800700b7 cleanup in prepareNpcapEnvironment, and failure diagnostics work accurately', async () => {
  const os = require('node:os');
  assert.equal(parseMaxNumFilters('    MaxNumFilters    REG_DWORD    0x8\n'), 8);
  assert.equal(parseMaxNumFilters('    MaxNumFilters    REG_DWORD    0xe\n'), 14);
  assert.equal(parseMaxNumFilters('    MaxNumFilters    REG_DWORD    14\n'), 14);
  assert.equal(parseMaxNumFilters('ERROR: The system was unable to find the specified registry key or value.'), null);

  const commands = [];
  const removedPaths = [];
  const prepRes = await prepareNpcapEnvironment({
    platform: 'win32',
    hasNpcapFn: () => false,
    hasLegacyWinPcapFn: () => false,
    sleepFn: async () => {},
    removePathFn: (p) => {
      removedPaths.push(p);
      throw new Error('EPERM');
    },
    runCommand: async (file, args) => {
      commands.push([file, ...args]);
      if (file === 'reg.exe' && args[0] === 'query' && args[1].endsWith('Network')) {
        return { code: 0, stdout: '    MaxNumFilters    REG_DWORD    0x8\n', stderr: '' };
      }
      if (file === 'sc.exe' && args[0] === 'query') return { code: 1060, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(prepRes.repairedMaxFilters, true);
  assert.ok(commands.some((c) => c.join(' ') === 'reg.exe delete HKLM\\SYSTEM\\CurrentControlSet\\Services\\npcap /f'));
  assert.ok(commands.some((c) => c.join(' ') === 'reg.exe delete HKLM\\SYSTEM\\CurrentControlSet\\Services\\npf /f'));
  assert.ok(commands.some((c) => c.join(' ') === 'reg.exe add HKLM\\SYSTEM\\CurrentControlSet\\Control\\Network /v MaxNumFilters /t REG_DWORD /d 14 /f'));
  assert.ok(removedPaths.some((p) => p.endsWith('npcap.sys')));
  assert.ok(removedPaths.some((p) => /Npcap$/i.test(p)));
  assert.equal(removedPaths.length, 3);

  const noConflictMsg = formatNpcapFailureMessage({
    prep: { needsReboot: false, repairedMaxFilters: true },
    logDiag: { alreadyExists: true, serviceCreateFailed: true },
    conflicts: [],
    exitCode: 1,
  });
  assert.ok(noConflictMsg.includes('0x800700b7'));
  assert.ok(noConflictMsg.includes('MaxNumFilters'));
  assert.ok(noConflictMsg.includes('14'));
  assert.ok(noConflictMsg.includes('重启'));
  assert.ok(noConflictMsg.includes('未安装 Npcap 前仍可通过内置通道正常记录本路战报'));

  const conflictMsg = formatNpcapFailureMessage({
    prep: { needsReboot: false },
    logDiag: { alreadyExists: true },
    conflicts: ['Clash Verge'],
    exitCode: 1,
  });
  assert.ok(conflictMsg.includes('Clash Verge'));
  assert.ok(conflictMsg.includes('占用网卡过滤驱动'));

  const tmpProgFiles = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-progfiles-b7-'));
  try {
    const npcapLogDir = path.join(tmpProgFiles, 'Npcap');
    fs.mkdirSync(npcapLogDir, { recursive: true });
    fs.writeFileSync(path.join(npcapLogDir, 'NPFInstall.log'), 'CreateService failed 0x800700b7 ERROR_ALREADY_EXISTS\n', 'utf8');
    let prepareCalled = false;
    const diag = await inspectNpcapFailure({
      startedAt: Date.now(),
      programFilesDir: tmpProgFiles,
      hasNpcapFn: () => false,
      prepareEnvFn: async () => {
        prepareCalled = true;
        return { cleanedServices: ['npcap'], cleanedDrivers: [], repairedSymlink: false, repairedMaxFilters: true, needsReboot: false };
      },
      runCommand: async () => ({ code: 0, stdout: '', stderr: '' }),
    });
    assert.equal(prepareCalled, true);
    assert.equal(diag.logDiag.alreadyExists, true);
    assert.equal(diag.prep.repairedMaxFilters, true);
  } finally {
    fs.rmSync(tmpProgFiles, { recursive: true, force: true });
  }
});

test('LDPlayer source parsing and OCR window recognition support LDPlayer with priority PC > MuMu > LDPlayer', () => {
  const ldDip = parseSourceMessage(
    {
      kind: 'source',
      client: 'ldplayer',
      mumuWindow: { title: '雷电模拟器', x: 150, y: 90, width: 1920, height: 1080 },
    },
    {
      screenToDipRect: (_win, r) => ({
        x: Math.round(r.x / 1.5),
        y: Math.round(r.y / 1.5),
        width: Math.round(r.width / 1.5),
        height: Math.round(r.height / 1.5),
      }),
    },
  );
  assert.deepEqual(ldDip, {
    clientSource: 'ldplayer',
    mumuWindow: { title: '雷电模拟器', x: 100, y: 60, width: 1280, height: 720 },
  });
  assert.deepEqual(
    parseSourceMessage({ kind: 'source', client: 'ldplayer', mumuWindow: null }),
    { clientSource: 'ldplayer', mumuWindow: null },
  );

  assert.equal(isArknightsWindowName('雷电模拟器 - 明日方舟'), true);
  assert.equal(isArknightsWindowName('LDPlayer - Arknights'), true);
  assert.equal(isArknightsWindowName('雷电模拟器'), false);

  assert.equal(isLdplayerEmulatorWindowName('雷电模拟器'), true);
  assert.equal(isLdplayerEmulatorWindowName('雷电模拟器-1'), true);
  assert.equal(isLdplayerEmulatorWindowName('LDPlayer-9'), true);
  assert.equal(isLdplayerEmulatorWindowName('雷电多开器'), false);
  assert.equal(isLdplayerEmulatorWindowName('雷电游戏中心'), false);
  assert.equal(isLdplayerEmulatorWindowName('雷电圈'), false);
  assert.equal(isLdplayerEmulatorWindowName('LDMultiPlayer'), false);
  assert.equal(isLdplayerEmulatorWindowName('LDStore'), false);

  assert.equal(
    pickGameCaptureWindow([
      { id: 'window:1:0', name: 'PRTS Stronghold' },
      { id: 'window:2:0', name: '雷电多开器' },
      { id: 'window:3:0', name: '雷电模拟器' },
      { id: 'window:4:0', name: 'MuMu安卓设备-1' },
    ], '1')?.name,
    'MuMu安卓设备-1',
  );
  assert.equal(
    pickGameCaptureWindow([
      { id: 'window:1:0', name: 'PRTS Stronghold' },
      { id: 'window:2:0', name: 'LDMultiPlayer' },
      { id: 'window:3:0', name: '雷电模拟器-1' },
    ], '1')?.name,
    '雷电模拟器-1',
  );
  assert.equal(
    pickGameCaptureWindow([
      { id: 'window:3:0', name: '雷电模拟器' },
      { id: 'window:4:0', name: 'MuMu安卓设备-1' },
      { id: 'window:5:0', name: '明日方舟' },
    ], '1')?.name,
    '明日方舟',
  );
});

function createHudWindowFixture(t, { safeGpu = false, onCloseWhileCollapsed } = {}) {
  const send = t.mock.fn();
  class HudWindow extends EventEmitter {
    constructor({ x, y, width, height }) {
      super();
      this.bounds = { x, y, width, height };
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: 'prts://app/?hud=1' }, send, setWindowOpenHandler() {},
      });
      this.setIgnoreMouseEvents = t.mock.fn();
      this.setFocusable = t.mock.fn();
    }
    getBounds() { return this.bounds; }
    setBounds(bounds) { this.bounds = bounds; this.emit('moved'); }
    isDestroyed() { return false; }
    isVisible() { return Boolean(this.visible); }
    showInactive() { this.visible = true; }
    moveTop() {}
    close() { this.emit('closed'); }
    destroy() { this.close(); }
    loadURL() {}
    setMenu() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
  }
  const handlers = {};
  const mainWindow = {
    isDestroyed: () => false,
    webContents: { mainFrame: { url: 'prts://app/' }, send },
  };
  const overlay = installHudOverlay({
    app: { commandLine: { hasSwitch: (flag) => safeGpu && flag === 'disable-gpu' } },
    mainWindow, product: loadProduct('stronghold'),
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; } },
    Window: HudWindow, createPeekWatcher: () => ({ stop() {} }),
    onCloseWhileCollapsed,
  });
  t.after(() => overlay.dispose());
  const invoke = (channel, value, sender = mainWindow.webContents) =>
    handlers[channel]({ sender, senderFrame: sender.mainFrame }, value);
  return { overlay, invoke, send };
}

test('HUD returns to its bottom anchor after peek and restores a collapsed drawer once', (t) => {
  let restores = 0;
  const { overlay, invoke } = createHudWindowFixture(t, {
    onCloseWhileCollapsed: () => {
      assert.equal(overlay.getState().drawerCollapsed, false);
      restores++;
    },
  });
  overlay.setScale('md');
  overlay.setCollapsed(true);
  overlay.openAtBounds({ x: 100, y: 1044 }, { drawerCollapsed: true });
  overlay.setPeeking(true);
  const win = overlay.getWindow();
  assert.equal(win.getBounds().y, 800);
  win.emit('moved'); // 系统可能延迟派发程序定位事件
  overlay.setPeeking(false);
  assert.equal(win.getBounds().y, 1044);
  invoke('hud-overlay-open', false);
  invoke('hud-overlay-open', false);
  assert.equal(restores, 1);
});

test('HUD automatic passthrough changes window flags silently and respects manual lock', (t) => {
  const { overlay, invoke, send } = createHudWindowFixture(t);
  overlay.setOpen(true);
  const win = overlay.getWindow();
  win.emit('ready-to-show');
  const passthrough = (active) => {
    const count = send.mock.callCount();
    const locked = overlay.getState().locked;
    assert.deepEqual(invoke('hud-overlay-passthrough', active, win.webContents), {
      ok: true, passthrough: active, locked,
    });
    assert.equal(overlay.getState().locked, locked);
    assert.equal(send.mock.callCount(), count);
  };

  passthrough(true);
  passthrough(false);
  invoke('hud-overlay-lock', true);
  passthrough(true);
  passthrough(false);
  invoke('hud-overlay-lock', false);
  invoke('hud-overlay-lock', true);
  passthrough(true);
  invoke('hud-overlay-lock', false);
  assert.deepEqual(win.setIgnoreMouseEvents.mock.calls.map(call => call.arguments), [
    [false],
    [true, { forward: true }],
    [false],
    [true],
    [false],
    [true],
    [true, { forward: true }],
  ]);
  assert.deepEqual(win.setFocusable.mock.calls.map(call => call.arguments), [
    [true],
    [false],
    [true],
    [false],
    [true],
    [false],
    [false],
  ]);

  // Dynamic ribbon sizing must not install Windows WH_MOUSE_LL ({ forward: true }) during passthrough.
  win.setIgnoreMouseEvents.mock.resetCalls();
  invoke('hud-overlay-content-height', { height: 34, width: 500, ribbon: true }, win.webContents);
  assert.deepEqual(win.setIgnoreMouseEvents.mock.calls.map(call => call.arguments), [[true]]);
  passthrough(false);
  passthrough(true);
  assert.deepEqual(win.setIgnoreMouseEvents.mock.calls.map(call => call.arguments), [[true], [false], [true]]);

  win.close();
  overlay.setOpen(true);
  const reopened = overlay.getWindow();
  reopened.emit('ready-to-show');
  assert.deepEqual(reopened.setIgnoreMouseEvents.mock.calls[0].arguments, [false]);
});

test('HUD content height resizes at the user anchor through collapse, peek and scale changes', (t) => {
  const { overlay, invoke, send } = createHudWindowFixture(t);
  const anchor = { x: 140, y: 90 };
  overlay.setScale('sm');
  overlay.setOpen(true);
  const win = overlay.getWindow();
  win.emit('will-move');
  win.setBounds({ ...win.getBounds(), ...anchor });
  const checkBounds = (height, width = HUD_SCALES.sm.width) =>
    assert.deepEqual(win.getBounds(), { ...anchor, width, height });
  const measure = (value, height, ok = true) => {
    const count = send.mock.callCount();
    assert.deepEqual(invoke('hud-overlay-content-height', value, win.webContents), { ok, height });
    assert.equal(send.mock.callCount(), count);
  };

  checkBounds(248);
  measure(75.2, 76);
  checkBounds(76);
  measure(184, 184);
  checkBounds(184);
  measure(-1, 184, false);
  checkBounds(184);
  overlay.openAtBounds({ ...anchor, height: 240 });
  checkBounds(184);
  measure(1, HUD_COLLAPSED_HEIGHT);
  checkBounds(36);
  measure(400, HUD_SCALES.sm.height);
  checkBounds(248);
  overlay.setCollapsed(true);
  measure(96, 96);
  checkBounds(36);
  overlay.setPeeking(true);
  checkBounds(96);
  overlay.setPeeking(false);
  checkBounds(36);
  overlay.setCollapsed(false);
  checkBounds(96);
  overlay.setScale('sm');
  checkBounds(96);
  overlay.setScale('lg');
  checkBounds(316, 660);
  measure(184, 184);
  measure(null, null);
  checkBounds(316, 660);
  measure(184, 184);
  overlay.setOpen(false);
  overlay.openAtBounds({ ...anchor, height: 230 });
  assert.deepEqual(overlay.getWindow().getBounds(), { ...anchor, width: 660, height: 230 });
});

test('HUD safe GPU mode keeps the preset size and manual mouse handling', (t) => {
  const { overlay, invoke } = createHudWindowFixture(t, { safeGpu: true });
  overlay.setScale('sm');
  overlay.setOpen(true);
  const win = overlay.getWindow();
  win.emit('ready-to-show');
  const other = { mainFrame: { url: 'prts://app/' } };
  assert.throws(() => invoke('hud-overlay-passthrough', true, other), /Forbidden/);
  assert.throws(() => invoke('hud-overlay-content-height', 76, other), /Forbidden/);
  assert.deepEqual(overlay.setPassthrough(true), { ok: true, passthrough: false, locked: false });
  assert.deepEqual(overlay.setContentHeight(76), { ok: true, height: 76 });
  assert.equal(win.getBounds().height, HUD_SCALES.sm.height);
  assert.deepEqual(win.setIgnoreMouseEvents.mock.calls.map(call => call.arguments), [[false]]);
});

test('battle-reports schedules background recovery after unavailable exit and stops cleanly on pause', async () => {
  const { PassThrough } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const children = [];
  const published = [];
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, st) => published.push(st), on: () => {}, removeListener: () => {} };
  const mainWindow = { webContents, isDestroyed: () => false, on: () => {}, removeListener: () => {} };
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) };
  const reports = installBattleReports({
    app: { isPackaged: false, getAppPath: () => process.cwd() },
    mainWindow,
    ipcMain,
    product: { desktop: { workerName: 'PRTS-Worker' } },
    spawnFn: () => {
      const child = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), { destroy: () => {} });
      child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
      child.stderr = new PassThrough();
      child.kill = () => {};
      children.push(child);
      return child;
    },
    hasNpcapFn: () => true,
    startupTimeoutMs: 5000,
    restartBaseDelayMs: 10,
    maxAutoRestarts: 1,
    backgroundRecoveryMs: 25,
  });
  try {
    reports.start();
    assert.equal(children.length, 1);
    children[0].stdout.emit('data', '{"kind":"status","status":"unavailable"}\n');
    children[0].emit('close', 0);
    assert.equal(published.at(-1).status, 'unavailable');

    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(children.length, 2, 'unavailable worker should automatically self-heal in background');
    children[1].stdout.emit('data', '{"kind":"status","status":"listening"}\n');
    assert.equal(published.at(-1).status, 'listening');

    // Pausing stops worker and prevents further background recovery spawns
    handlers.get('battle-reports-enable')({ sender: webContents, senderFrame: mainFrame }, false);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(children.length, 2);
  } finally {
    reports.dispose();
  }
});

test('HUD overlay exposes canFocusMain and live safeGpu state flags across init and broadcasts', async (t) => {
  const sentStates = [];
  const handlers = {};
  const tmpNormal = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-flags-normal-'));
  const tmpSafe = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-flags-safe-'));
  t.after(() => {
    fs.rmSync(tmpNormal, { recursive: true, force: true });
    fs.rmSync(tmpSafe, { recursive: true, force: true });
  });

  const fakeMain = {
    isDestroyed: () => false,
    webContents: {
      mainFrame: { url: 'prts://app/' },
      send(channel, payload) {
        if (channel === 'hud-overlay-state') sentStates.push(payload);
      },
    },
  };
  const overlayNormal = installHudOverlay({
    app: { getPath: () => tmpNormal, commandLine: { hasSwitch: () => false } },
    mainWindow: fakeMain,
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    globalShortcut: null,
    product: loadProduct('stronghold'),
  });
  try {
    const s = overlayNormal.getState();
    assert.equal(s.canFocusMain, true);
    assert.equal(s.safeGpu, false);
    const got = await handlers['hud-overlay-get']({ sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame });
    assert.equal(got.canFocusMain, true);
    assert.equal(got.safeGpu, false);
    overlayNormal.setScale('lg');
    assert.equal(sentStates.at(-1).canFocusMain, true);
    assert.equal(sentStates.at(-1).safeGpu, false);
  } finally {
    overlayNormal.dispose();
  }

  const handlersSafe = {};
  const overlaySafe = installHudOverlay({
    app: { getPath: () => tmpSafe, commandLine: { hasSwitch: (flag) => flag === 'disable-gpu' } },
    mainWindow: fakeMain,
    ipcMain: { handle: (name, fn) => { handlersSafe[name] = fn; } },
    globalShortcut: null,
    product: loadProduct('stronghold'),
  });
  try {
    const sSafe = overlaySafe.getState();
    assert.equal(sSafe.canFocusMain, true);
    assert.equal(sSafe.safeGpu, true);
  } finally {
    overlaySafe.dispose();
  }
});

test('R1 regressions (B-P2-3/4/5/6): mumu-layout rejects Win32 -32000 sentinel, hud-overlay clamps openAtBounds anchor, supports safeGpu ribbon sizing, and suppresses closing-window IPC Forbidden', async () => {
  // B-P2-4: Win32 minimized sentinel (-32000, -32000) falls back to screen-right inside workArea
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const minimizedRes = computeMumuDrawerBounds({
    mumuWindow: { x: -32000, y: -32000, width: 160, height: 28 },
    workArea,
    drawerWidth: 416,
  });
  assert.equal(minimizedRes.placement, 'screen-right');
  assert.ok(minimizedRes.bounds.x >= 0 && minimizedRes.bounds.y >= 0);

  // B-P2-3, B-P2-5, B-P2-6: hud-overlay openAtBounds clamp + safeGpu ribbon sizing + closing-window IPC silence
  const handlers = new Map();
  const fakeIpc = {
    handle: (ch, fn) => handlers.set(ch, fn),
    removeHandler: (ch) => handlers.delete(ch),
  };
  const mainFrame = { url: 'prts://app/' };
  const fakeMain = {
    isDestroyed: () => false,
    isMinimized: () => false,
    getBounds: () => ({ x: 100, y: 100, width: 1280, height: 800 }),
    webContents: { mainFrame, send: () => {} },
  };
  const created = [];
  class FakeHudWin {
    constructor(opts) {
      this._bounds = { x: opts.x ?? 0, y: opts.y ?? 0, width: opts.width ?? 520, height: opts.height ?? 120 };
      this._destroyed = false;
      this._visible = false;
      this._hooks = new Map();
      this.webContents = {
        mainFrame: { url: 'prts://app/?hud=1' },
        send: () => {},
        setWindowOpenHandler: () => {},
        on: () => {},
      };
      created.push(this);
    }
    isDestroyed() { return this._destroyed; }
    isVisible() { return this._visible; }
    getBounds() { return { ...this._bounds }; }
    setBounds(b) { this._bounds = { ...b }; }
    setContentSize(w, h) { this._bounds.width = w; this._bounds.height = h; }
    setPosition(x, y) { this._bounds.x = x; this._bounds.y = y; }
    setSize(w, h) { this._bounds.width = w; this._bounds.height = h; }
    setMenu() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    showInactive() { this._visible = true; }
    show() { this._visible = true; }
    hide() { this._visible = false; }
    loadURL() { return Promise.resolve(); }
    on() {}
    once() {}
    hookWindowMessage(msg, cb) { this._hooks.set(msg, cb); }
    close() { this._destroyed = true; }
    destroy() { this._destroyed = true; }
  }
  const fakeScreen = {
    getPrimaryDisplay: () => ({ id: 1, workArea }),
    getAllDisplays: () => [{ id: 1, workArea }],
    getDisplayMatching: () => ({ id: 1, workArea }),
  };
  const overlay = installHudOverlay({
    app: { commandLine: { hasSwitch: (sw) => sw === 'disable-gpu' }, on: () => {}, removeListener: () => {} },
    mainWindow: fakeMain,
    ipcMain: fakeIpc,
    globalShortcut: null,
    product: loadProduct('stronghold'),
    Window: FakeHudWin,
    screenApi: fakeScreen,
  });
  try {
    // B-P2-3: openAtBounds with out-of-workArea y=960 clamps bounds & anchor so collapse doesn't jump
    overlay.openAtBounds({ x: 1400, y: 960, width: 520, height: 320 });
    const win = created[0];
    const afterOpen = win.getBounds();
    assert.ok(afterOpen.y + afterOpen.height <= workArea.y + workArea.height);
    const hudEvt = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    // B-P2-5: safeGpu ribbon setContentHeight updates dimensions dynamically
    const ribRes = await handlers.get('hud-overlay-content-height')(hudEvt, { height: 220, width: 640, ribbon: true });
    assert.equal(ribRes.ok, true);
    assert.equal(win.getBounds().height, 220);
    // B-P2-5: WM_NCLBUTTONDBLCLK does not toggle legacy collapsed during dynamicRibbonSizing
    const dbl = win._hooks.get(0x00A3);
    if (dbl) {
      const before = overlay.getState().collapsed;
      dbl();
      assert.equal(overlay.getState().collapsed, before);
    }
    // B-P2-6: closing HUD suppresses in-flight passthrough/content-height IPC instead of throwing Forbidden
    overlay.setOpen(false);
    const ptAfterClose = await handlers.get('hud-overlay-passthrough')(hudEvt, false);
    assert.equal(ptAfterClose.ok, false);
    const chAfterClose = await handlers.get('hud-overlay-content-height')(hudEvt, { height: 40, width: 640, ribbon: true });
    assert.equal(chAfterClose.ok, false);
    // Untrusted external sender still throws Forbidden
    const rogue = { sender: {}, senderFrame: { url: 'https://evil.example/' } };
    assert.throws(() => handlers.get('hud-overlay-passthrough')(rogue, true), /Forbidden/);
  } finally {
    overlay.dispose();
  }
});

test('terminal prep_trace snapshot and pending coalesced report are delivered before trailing report:null', async () => {
  const published = [];
  const children = [];
  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.webContents = Object.assign(new EventEmitter(), {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  });

  const br = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: fakeMain,
    ipcMain: { handle: () => {}, removeHandler: () => {} },
    product: loadProduct('stronghold'),
    onPublish: (state) => published.push({ status: state.status, report: state.report }),
    screenApi: null,
    telemetryCoalesceMs: 500,
    spawnFn: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => {},
      });
      children.push(child);
      return child;
    },
  });

  const waitFor = async (predicate, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }
  };

  try {
    br.start();
    const child = children[0];
    child.stdout.write(JSON.stringify({ kind: 'status', status: 'listening' }) + '\n');
    await waitFor(() => published.some(s => s.status === 'listening'));

    // 1. Regular in-match snapshot without prep_trace
    const baseReport = {
      capture: { match: 42, round: 15, phase: 'settle', self: 1, ended: true },
      players: { 1: '博士' },
      hp: { 1: 20 },
      rounds: { 15: { phase: 'settle', leaks: { 1: 0 } } },
    };
    child.stdout.write(JSON.stringify({ kind: 'report', report: baseReport }) + '\n');
    await waitFor(() => published.some(s => s.report?.capture?.match === 42));

    // 2. 50ms later (< 500ms coalesce window): terminal snapshot with prep_trace immediately followed by report:null
    await new Promise(r => setTimeout(r, 50));
    const traceFrames = [
      { seq: 1, round: 1, phase: 'prep', coin: 10 },
      { seq: 2, round: 2, phase: 'prep', coin: 14 },
    ];
    const terminalReport = {
      ...baseReport,
      prep_trace: traceFrames,
      prep_trace_truncated: false,
    };
    child.stdout.write(
      JSON.stringify({ kind: 'report', report: terminalReport }) + '\n'
      + JSON.stringify({ kind: 'report', report: null }) + '\n',
    );
    await waitFor(() => published.at(-1)?.report === null && published.some(s => Array.isArray(s.report?.prep_trace)));

    const traceIdx = published.findIndex(s => Array.isArray(s.report?.prep_trace) && s.report.prep_trace.length === 2);
    const nullAfterTraceIdx = published.findIndex((s, idx) => idx > traceIdx && s.report === null);
    assert.ok(traceIdx >= 0, 'terminal snapshot with prep_trace must reach renderer immediately');
    assert.ok(nullAfterTraceIdx > traceIdx, 'trailing report:null must arrive AFTER terminal prep_trace snapshot');

    // 3. Even a non-structural trailing report sitting in pendingCoalescedReport must flush before report:null
    const match2Base = {
      capture: { match: 43, round: 8, phase: 'combat', self: 1, ended: false },
      players: { 1: '博士' },
      hp: { 1: 18 },
      rounds: { 8: { phase: 'combat' } },
      telemetry: { ticks: 1 },
    };
    child.stdout.write(JSON.stringify({ kind: 'report', report: match2Base }) + '\n');
    await waitFor(() => published.some(s => s.report?.capture?.match === 43));

    const match2Trailing = { ...match2Base, telemetry: { ticks: 99 } };
    child.stdout.write(
      JSON.stringify({ kind: 'report', report: match2Trailing }) + '\n'
      + JSON.stringify({ kind: 'report', report: null }) + '\n',
    );
    await waitFor(() => published.some(s => s.report?.telemetry?.ticks === 99) && published.at(-1)?.report === null);
    const trailingIdx = published.findIndex(s => s.report?.telemetry?.ticks === 99);
    const trailingNullIdx = published.findIndex((s, idx) => idx > trailingIdx && s.report === null);
    assert.ok(trailingIdx >= 0, 'buffered non-structural trailing report must flush before report:null');
    assert.ok(trailingNullIdx > trailingIdx, 'report:null must follow flushed trailing report');
  } finally {
    br.dispose();
  }
});

test('focus loss, brief disconnect, bounded resume and confirmed end', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
  });
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { send() {} }),
  });
  let latest, status, ended;
  const service = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow: win, ipcMain: { handle() {}, removeHandler() {} }, product: loadProduct('stronghold'),
    hasNpcapFn: () => true, spawnFn: () => child, telemetryCoalesceMs: 0,
    onPublish: state => { latest = state.report; status = state.status; ended = state.reportEnded; },
  });
  t.after(() => service.dispose());
  service.start();
  const emit = msg => child.stdout.write(JSON.stringify(msg) + '\n');
  const send = (round, phase = 'prep') => emit({ kind: 'report', report: round ? {
    capture: { match: 1, continuity: 'a'.repeat(32), round, phase }, rounds: { [round]: { phase } },
  } : null });
  emit({ kind: 'status', status: 'listening' });
  send(8); win.emit('blur');
  emit({ kind: 'status', status: 'waiting' }); t.mock.timers.tick(2500);
  emit({ kind: 'status', status: 'connecting' }); t.mock.timers.tick(2500);
  assert.equal(status, 'listening');
  emit({ kind: 'status', status: 'listening' });
  send(null);
  assert.equal(ended, true, 'the HUD stops immediately even during the continuity grace period');
  emit({ kind: 'status', status: 'listening' });
  assert.equal(ended, true, 'status alone cannot resume the retained report');
  t.mock.timers.tick(12000);
  assert.equal(latest.capture.round, 8);
  win.emit('focus'); send(9); t.mock.timers.tick(31000);
  assert.equal(latest.capture.round, 9);
  assert.equal(ended, false);
  send(null); t.mock.timers.tick(29000); send(null); t.mock.timers.tick(1001);
  assert.equal(latest, null);
  send(15, 'settle');
  assert.equal(ended, false, 'an ordinary round settlement is not a match end');
  for (const flags of [{ phase: 'end' }, { ended: true }, { phase: 'lobby' }]) {
    const report = { ...latest, capture: { ...latest.capture, ...flags } };
    emit({ kind: 'report', report });
    assert.equal(ended, true);
    assert.deepEqual(latest, report, 'terminal stats are retained for review');
    send(null);
    assert.equal(latest, null);
    send(1);
    assert.equal(ended, false);
  }
  emit({ kind: 'report', report: latest, reportEnded: true });
  assert.equal(ended, true);
  send(null);
  assert.equal(latest, null);
  send(14, 'boss');
  emit({ kind: 'report', report: { ...latest, rounds: { ...latest.rounds, 15: { phase: 'end' } } } });
  assert.equal(ended, true, 'the last round can receive the terminal phase ahead of capture.round');
  send(1);
  emit({ kind: 'source', client: 'pc' });
  send(null);
  service.stop();
  assert.equal(ended, true, 'clearing the source during a restart cannot reactivate a pending leave');
});

test('overlay headers collapse only; mobile keeps separate exit while desktop HUD toggles without confirmation', () => {
  const read = name => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const service = read('android/src/com/prts/stronghold/mobile/OverlayService.java');
  assert.doesNotMatch(service, /toolbarChip\(panelTopBar, "×"/);
  assert.match(service, /toolbarChip\(panelTopBar, "收起".*collapseDrawer/);
  assert.doesNotMatch(read('src/desktop/HudStripApp.tsx'), /setOpen\(false\)/);
  for (const name of ['MobileApp', 'TelemetryMobileApp']) assert.match(read(`src/mobile/${name}.tsx`), /<OverlayExit onExit=/);
  for (const name of ['App', 'desktop/TelemetryApp', 'desktop/MumuDrawerApp']) {
    const src = read(`src/${name}.tsx`);
    assert.doesNotMatch(src, /hudState\?\.open && !window.confirm|confirm\([^)]*关闭悬浮窗/);
    assert.match(src, /onContextMenu=[\s\S]*?recall/i);
    if (name !== 'desktop/MumuDrawerApp') {
      assert.match(src, /role="menuitem"[^>]+onClick=\{recallHud\}[\s\S]*?重置悬浮窗位置/);
      assert.match(src, /aria-pressed=\{Boolean\(hudState\?\.open\)\}/);
    }
  }
  assert.match(read('src/desktop/HudStripApp.tsx'), /hudApi\.recall\?\.\(\)[\s\S]*?重置悬浮窗位置/);
});

test('actual transport follows only the active worker and is cleared on pause or receiver loss', () => {
  const frame = { url: 'prts://app/' };
  const states = [], handlers = new Map();
  const webContents = Object.assign(new EventEmitter(), { mainFrame: frame, send() {} });
  const mainWindow = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false });
  const control = enabled => handlers.get('battle-reports-enable')({ sender: webContents, senderFrame: frame }, enabled);
  let child, installed = false;
  const manager = installBattleReports({
    app: { isPackaged: false, getAppPath: () => path.resolve(__dirname, '..') },
    mainWindow, product: loadProduct('stronghold'), screenApi: null, hasNpcapFn: () => installed,
    ipcMain: { handle: (k, fn) => handlers.set(k, fn), removeHandler: k => handlers.delete(k) },
    spawnFn: () => child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
    }),
    onPublish: state => states.push(state),
  });
  const report = type => child.stderr.write('PRTS_CAPTURE_SOURCE ' + type + '\n');
  try {
    manager.start();
    report('winsock');
    assert.equal(states.at(-1).captureTransport, 'winsock');
    const count = states.length;
    report('winsock');
    report('other');
    assert.equal(states.length, count);
    report('mixed');
    assert.equal(states.at(-1).captureTransport, 'mixed');
    report('none');
    assert.equal(states.at(-1).captureTransport, undefined);
    report('npcap');
    assert.equal(states.at(-1).captureTransport, 'npcap');
    const old = child;
    control(false);
    installed = true;
    mainWindow.emit('focus');
    assert.equal(states.at(-1).status, 'paused');
    assert.equal(states.at(-1).captureTransport, undefined);
    assert.doesNotMatch(states.at(-1).npcapInstall.message, /已自动切换|已就绪/);
    const recheck = handlers.get('battle-reports-recheck-npcap')({ sender: webContents, senderFrame: frame });
    assert.equal(recheck.status, 'paused');
    assert.equal(recheck.captureTransport, undefined);
    assert.equal(recheck.npcapInstall.message, '已检测到 Npcap 驱动。');
    control(true);
    report('winsock');
    old.stderr.write('PRTS_CAPTURE_SOURCE npcap\n');
    assert.equal(states.at(-1).captureTransport, 'winsock');
  } finally { manager.dispose(); }
});
