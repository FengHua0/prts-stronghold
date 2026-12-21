// 青逝痕 Tenkinoko 制作
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createCloudRoomCredentials, encryptCompanionFrame } = require('./companion-crypto.cjs');

const DEFAULT_LAN_PORT = 39527;
const MAX_AUTH_FAILURES = 8;
const AUTH_WINDOW_MS = 60_000;
const MAX_GUIDE_EXTRA_BYTES = 16 * 1024;
const FORBIDDEN_EXTRA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cloneSafeExtraValue(value, depth = 0) {
  if (depth > 8) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) {
    const arr = [];
    for (const item of value) {
      const cloned = cloneSafeExtraValue(item, depth + 1);
      if (cloned !== undefined) arr.push(cloned);
    }
    return arr;
  }
  if (Object.prototype.toString.call(value) === '[object Object]') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_EXTRA_KEYS.has(k)) continue;
      const cloned = cloneSafeExtraValue(v, depth + 1);
      if (cloned !== undefined) out[k] = cloned;
    }
    return out;
  }
  return undefined;
}

function sanitizeGuideExtra(raw) {
  if (Object.prototype.toString.call(raw) !== '[object Object]') {
    return { ok: false };
  }
  const cleaned = cloneSafeExtraValue(raw, 0);
  if (!cleaned || Object.prototype.toString.call(cleaned) !== '[object Object]') {
    return { ok: false };
  }
  let serialized = '';
  try {
    serialized = JSON.stringify(cleaned);
  } catch {
    return { ok: false };
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_GUIDE_EXTRA_BYTES) {
    return { ok: false };
  }
  return { ok: true, value: JSON.parse(serialized) };
}

function normalizeIpv4(rawAddress) {
  if (typeof rawAddress !== 'string' || !rawAddress) return '';
  const trimmed = rawAddress.trim();
  if (trimmed === '::1') return '127.0.0.1';
  if (trimmed.startsWith('::ffff:')) return trimmed.slice(7);
  return trimmed;
}

function isPrivateLanIp(rawAddress) {
  const ip = normalizeIpv4(rawAddress);
  if (!ip) return false;
  if (ip === '127.0.0.1') return true;
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map(part => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
  if (octets.some(n => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Local CGNAT / Tailscale LAN
  return false;
}

function listLanAddresses(rawInterfaces = os.networkInterfaces()) {
  const interfaces = rawInterfaces || {};
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    const lower = name.toLowerCase();
    const virtualHint = /vmware|vbox|virtual|wsl|hyper-v|vethernet|docker|loopback|clash|mihomo|meta|sing-box|wintun|wireguard|tailscale|zerotier|tap|tun|radmin|hamachi|npcap/.test(lower);
    const physicalHint = /wlan|wi-fi|wifi|无线|以太网|ethernet|en\d|eth\d/.test(lower);
    for (const entry of entries || []) {
      if (!entry || entry.internal || entry.family !== 'IPv4') continue;
      if (!isPrivateLanIp(entry.address)) continue;
      const priority = /rndis|usb/.test(lower)
        ? 0
        : virtualHint
          ? 4
          : entry.address.startsWith('192.168.') && physicalHint
            ? 0
            : entry.address.startsWith('192.168.')
              ? 1
              : entry.address.startsWith('10.')
                ? 2
                : 3;
      candidates.push({ name, address: entry.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address));
  return [...new Set(candidates.map(item => item.address))];
}

function isAllowedLanHostHeader(rawHost) {
  if (rawHost === undefined || rawHost === null || rawHost === '') return true;
  if (typeof rawHost !== 'string') return false;
  const trimmed = rawHost.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('[')) {
    const endBracket = trimmed.indexOf(']');
    if (endBracket <= 1) return false;
    const inner = trimmed.slice(1, endBracket).toLowerCase();
    const rest = trimmed.slice(endBracket + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return false;
    return inner === '::1' || isPrivateLanIp(inner);
  }
  const colon = trimmed.lastIndexOf(':');
  const hasPort = colon > 0 && /^\d{1,5}$/.test(trimmed.slice(colon + 1));
  const hostOnly = (hasPort ? trimmed.slice(0, colon) : trimmed).toLowerCase();
  if (!hostOnly) return false;
  return hostOnly === 'localhost' || isPrivateLanIp(hostOnly);
}

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

function resolveWithinRoot(baseDir, relPath) {
  if (!baseDir || typeof relPath !== 'string' || relPath.includes('\0')) return null;
  const segments = relPath.split('/').filter(Boolean);
  if (segments.some(seg => seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes('\\'))) {
    return null;
  }
  const resolved = path.resolve(baseDir, ...segments);
  const relative = path.relative(baseDir, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return null;
  }
  return resolved;
}

async function resolveAdbExecutable(options = {}) {
  const env = options.env || process.env;
  const isFile = options.isFile || (async candidate => (await fs.promises.stat(candidate)).isFile());
  const candidates = [];
  if (env.PRTS_ADB_PATH) candidates.push(env.PRTS_ADB_PATH);
  for (const root of [env.ANDROID_SDK_ROOT, env.ANDROID_HOME, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk')]) {
    if (root) candidates.push(path.join(root, 'platform-tools', 'adb.exe'));
  }
  for (const directory of String(env.PATH || '').split(path.delimiter)) {
    if (directory.trim()) candidates.push(path.join(directory.trim().replace(/^"|"$/g, ''), 'adb.exe'));
  }
  const emulatorPaths = [
    'Program Files\\Netease\\MuMuPlayer-12.0\\shell\\adb.exe',
    'Program Files\\Netease\\MuMuPlayerGlobal-12.0\\shell\\adb.exe',
    'Program Files\\MuMuPlayer-12.0\\shell\\adb.exe',
    'LDPlayer\\LDPlayer9\\adb.exe',
    'leidian\\LDPlayer9\\adb.exe',
  ];
  for (const drive of ['C:', 'D:', 'E:']) {
    for (const suffix of emulatorPaths) candidates.push(path.win32.join(drive + '\\', suffix));
  }
  for (const candidate of new Set(candidates)) {
    try { if (await isFile(candidate)) return candidate; } catch { /* continue probing */ }
  }
  return '';
}

function parseAdbDevicesOutput(stdout) {
  const result = { devices: [], unauthorized: [], offline: [] };
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = line.trim().match(/^([^\s]+)\s+([a-zA-Z]+)$/);
    if (!match || /^(?:emulator-\d+|(?:127\.0\.0\.1|localhost):\d+)$/i.test(match[1])) continue;
    if (match[2] === 'device') result.devices.push(match[1]);
    else if (match[2] === 'unauthorized') result.unauthorized.push(match[1]);
    else if (match[2] === 'offline') result.offline.push(match[1]);
  }
  return result;
}

function generatePin() {
  return String(crypto.randomInt(1000, 10000));
}

function verifyPin(expectedPin, providedPin) {
  if (typeof expectedPin !== 'string' || typeof providedPin !== 'string') return false;
  const cleanExpected = expectedPin.trim();
  const cleanProvided = providedPin.trim();
  if (!/^\d{4}$/.test(cleanExpected) || !/^\d{4}$/.test(cleanProvided)) return false;
  return crypto.timingSafeEqual(Buffer.from(cleanExpected, 'utf8'), Buffer.from(cleanProvided, 'utf8'));
}

function installLanSync({ mainWindow, ipcMain, product, getUiRoot, builtinDistDir, options = {} }) {
  const fallbackDistDir = builtinDistDir || options.builtinDistDir || path.resolve(__dirname, '..', 'dist');
  const resolveActiveUiDir = typeof getUiRoot === 'function'
    ? getUiRoot
    : typeof options.getUiRoot === 'function'
      ? options.getUiRoot
      : () => fallbackDistDir;
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const peerTtlMs = Number.isFinite(options.peerTtlMs) && options.peerTtlMs > 0 ? options.peerTtlMs : 15_000;
  const peerSweepIntervalMs = Number.isFinite(options.peerSweepIntervalMs) && options.peerSweepIntervalMs > 0
    ? options.peerSweepIntervalMs
    : 5_000;
  const shouldManageFirewall = Boolean(options.manageFirewall) && (options.platform || process.platform) === 'win32';
  const firewallRuleName = `PRTS-LanSync-${product?.id === 'telemetry' ? 'Lite' : 'Full'}`;
  const firewallExecPath = options.execPath || process.execPath;
  let server = null;
  let starting = null;
  let generation = 0;
  let disposed = false;
  let seq = 1;
  let peerPruneTimer = null;
  let firewallApplied = false;
  const authFailures = new Map();
  const activePeers = new Map();

  let payload = {
    status: 'starting',
    report: null,
    reportEnded: false,
    guide: {
      bannedCovenants: [],
      bannedOperators: [],
      currentRound: 1,
      selectedCompId: '',
      compTitle: '',
      paceTip: '',
    },
  };

  let cachedAddresses = listLanAddresses();
  let cachedAddressesAt = nowFn();
  const ADDRESS_CACHE_TTL_MS = 5_000;
  const MAX_AUTH_FAILURE_IPS = 256;
  let cachedStateSeq = -1;
  let cachedStateJsonBase = '';
  const plazaOrigin = options.cloudPlazaOrigin || 'https://plaza.prts325.top';
  const idleCloud = { enabled: false, status: 'idle', transport: 'none', roomId: '', keyBase64Url: '',
    plazaOrigin, peerCount: 0, lastPushAt: null, error: null };
  const cloudBases = options.cloudApiBases || ['https://api.prts325.top', 'https://api.arknightsprts.ggff.net'];
  const fetchCloud = options.cloudFetchImpl || globalThis.fetch;
  let room = null;

  let state = {
    enabled: false,
    cloudRelay: idleCloud,
    webCompanion: true,
    port: DEFAULT_LAN_PORT,
    pin: generatePin(),
    addresses: cachedAddresses,
    peerCount: 0,
    lastSyncAt: null,
    error: '',
    usbReverse: { adbAvailable: false, status: 'idle', devices: [], unauthorized: [], loopbackTarget: `127.0.0.1:${DEFAULT_LAN_PORT}`, message: '尚未检测 USB 调试设备' },
  };
  const reversedDevices = new Map();
  let usbWork = Promise.resolve();
  let pendingProbe;

  function runAdb(adb, args) {
    const exec = options.execFile || execFile;
    return new Promise((resolve, reject) => exec(adb, args, { timeout: 3500, windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(String(stdout || ''))));
  }

  function cleanupUsbReverse(port = state.port) {
    pendingProbe = null;
    usbWork = usbWork.then(async () => {
      await Promise.all([...reversedDevices].map(([serial, adb]) =>
        runAdb(adb, ['-s', serial, 'reverse', '--remove', `tcp:${port}`]).catch(() => {})));
      reversedDevices.clear();
    });
    return usbWork;
  }

  function setupUsbReverse() {
    if (!server || disposed) return Promise.resolve(state);
    if (pendingProbe) return pendingProbe;
    const host = server;
    const probe = usbWork.then(() => probeUsbDevices(host));
    pendingProbe = probe;
    usbWork = probe.catch(() => {}).finally(() => { if (pendingProbe === probe) pendingProbe = null; });
    return probe;
  }

  async function probeUsbDevices(host) {
    const port = state.port;
    const current = () => server === host && !disposed;
    const adb = await resolveAdbExecutable(options.adbOptions);
    if (!current()) return state;
    const loopbackTarget = `127.0.0.1:${state.port}`;
    if (!adb) return publish({ usbReverse: { adbAvailable: false, status: 'no-adb', devices: [], unauthorized: [], loopbackTarget, message: '未找到 ADB' } });
    try {
      const listing = parseAdbDevicesOutput(await runAdb(adb, ['devices']));
      const newlyReversed = [];
      let failures = 0;
      for (const serial of listing.devices) {
        if (!current()) break;
        try {
          await runAdb(adb, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]);
          reversedDevices.set(serial, adb);
          newlyReversed.push(serial);
        } catch { failures++; }
      }
      if (!current()) return state;
      const status = newlyReversed.length ? 'ready' : failures ? 'error' : listing.unauthorized.length ? 'unauthorized' : 'no-device';
      const message = { ready: 'USB 转发已就绪', error: 'USB 转发失败，请重新连接设备', unauthorized: '请在手机上允许 USB 调试', 'no-device': '未发现已授权 USB 设备' }[status];
      return publish({ usbReverse: { adbAvailable: true, status, devices: newlyReversed, unauthorized: listing.unauthorized, loopbackTarget, message } });
    } catch (error) {
      if (!current()) return state;
      return publish({ usbReverse: { adbAvailable: true, status: 'error', devices: [], unauthorized: [], loopbackTarget, message: error.message || 'ADB 转发失败' } });
    }
  }

  function runNetsh(args) {
    const exec = options.execFile || execFile;
    return new Promise((resolve) => {
      try {
        exec('netsh.exe', args, { timeout: 4000, windowsHide: true }, (error) => resolve(!error));
      } catch {
        resolve(false);
      }
    });
  }

  async function applyFirewallRule(port) {
    if (!shouldManageFirewall || !firewallExecPath || !Number.isInteger(port) || port <= 0) return;
    await runNetsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${firewallRuleName}`]);
    const ok = await runNetsh([
      'advfirewall', 'firewall', 'add', 'rule',
      `name=${firewallRuleName}`,
      'dir=in',
      'action=allow',
      'protocol=TCP',
      `localport=${port}`,
      `program=${firewallExecPath}`,
      'remoteip=LocalSubnet,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,100.64.0.0/10',
      'profile=private,public,domain',
      'enable=yes',
    ]);
    if (ok) firewallApplied = true;
  }

  function removeFirewallRule() {
    if (!shouldManageFirewall || !firewallApplied) return Promise.resolve(false);
    firewallApplied = false;
    return runNetsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${firewallRuleName}`]);
  }

  function clearPeerPruneTimer() {
    if (peerPruneTimer !== null) {
      clearInterval(peerPruneTimer);
      peerPruneTimer = null;
    }
  }

  function prunePeers(now = nowFn()) {
    for (const [ip, seenAt] of activePeers.entries()) {
      if (now - seenAt > peerTtlMs) activePeers.delete(ip);
    }
    return activePeers.size;
  }

  function ensurePeerPruneTimer() {
    if (!server || disposed || activePeers.size === 0) {
      clearPeerPruneTimer();
      return;
    }
    if (peerPruneTimer !== null) return;
    peerPruneTimer = setInterval(() => {
      if (!server || disposed) {
        clearPeerPruneTimer();
        return;
      }
      const before = activePeers.size;
      prunePeers(nowFn());
      if (activePeers.size !== before) {
        publish();
      }
      if (activePeers.size === 0) {
        clearPeerPruneTimer();
      }
    }, peerSweepIntervalMs);
    peerPruneTimer.unref?.();
  }

  function getLanAddresses(forceRefresh = false) {
    const now = nowFn();
    if (forceRefresh || now - cachedAddressesAt >= ADDRESS_CACHE_TTL_MS) {
      cachedAddresses = listLanAddresses();
      cachedAddressesAt = now;
    }
    return cachedAddresses;
  }

  function publish(patch = {}, { refreshAddresses = false } = {}) {
    state = {
      ...state,
      ...patch,
      webCompanion: true,
      addresses: getLanAddresses(refreshAddresses),
      peerCount: prunePeers(),
    };
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('lan-sync-state', state);
    }
    return state;
  }

  function cloudState(current, patch) {
    if (room === current && !disposed) publish({ cloudRelay: { ...state.cloudRelay, ...patch } });
  }
  function closeSocket(current) {
    clearTimeout(current.connectTimer);
    current.connecting = false;
    for (const remove of current.listeners.splice(0)) remove();
    try { current.ws?.close(); } catch {}
    current.ws = null;
  }
  function setCloudHeartbeat(current, interval) {
    clearInterval(current.heartbeat);
    current.heartbeat = setInterval(scheduleCloud, interval);
    current.heartbeat.unref?.();
  }
  function closeCloud() {
    if (!room) return;
    const current = room;
    room = null;
    closeSocket(current);
    current.controller.abort();
    clearTimeout(current.pushTimer);
    clearTimeout(current.httpTimer);
    clearInterval(current.heartbeat);
    // 主机关闭时让旧二维码立即失效，离线时由中继空闲闹钟清房。
    void Promise.resolve().then(() => fetchCloud(new URL(`/v1/companion/room/${current.roomId}/disconnect`, cloudBases[current.baseIndex]), {
      method: 'POST', headers: { 'X-PRTS-Host-Token': current.hostToken }, signal: AbortSignal.timeout(3000),
    })).catch(() => {});
  }
  function scheduleCloud() {
    const current = room;
    if (!current || disposed) return;
    current.dirty = true;
    if (current.pushTimer || current.pushing || current.connecting) return;
    const interval = current.ws ? 500 : Math.min(30_000, 3000 * 2 ** current.httpFailures);
    current.pushTimer = setTimeout(() => {
      current.pushTimer = null;
      // HTTP 推帧会使中继关闭旧主机 WS，只在两次推帧之间尝试恢复。
      if (!current.ws && nowFn() >= current.retryWsAt) {
        connectCloudSocket(current);
        return;
      }
      void pushCloud(current);
    }, Math.max(0, current.lastAttempt + interval - nowFn()));
  }
  function fallback(current) {
    if (current !== room) return;
    closeSocket(current);
    clearTimeout(current.pushTimer);
    current.pushTimer = null;
    current.retryWsAt = nowFn() + 60_000;
    setCloudHeartbeat(current, 30_000);
    cloudState(current, { status: 'fallback-http', transport: 'http', error: null });
    scheduleCloud();
  }
  async function pushCloud(current) {
    if (current !== room || disposed) return;
    current.lastAttempt = nowFn();
    current.dirty = false;
    current.pushing = true;
    try {
      const snapshot = { ok: true, seq, at: nowFn(), product: product.id, productName: product.name, ...payload };
      const frame = encryptCompanionFrame({ ...current, frameSeq: ++current.frameSeq, snapshot });
      if (current.ws) {
        try { current.ws.send(frame); }
        catch { fallback(current); return; }
        cloudState(current, { status: 'live', lastPushAt: nowFn(), error: null });
      } else {
        const controller = new AbortController();
        current.httpTimer = setTimeout(() => controller.abort(), 5000);
        const response = await fetchCloud(new URL(`/v1/companion/room/${current.roomId}/frame`, cloudBases[current.baseIndex]), {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-PRTS-Host-Token': current.hostToken },
          body: frame, signal: AbortSignal.any([controller.signal, current.controller.signal]),
        });
        if (!response.ok) throw new Error(`Cloud relay HTTP ${response.status}`);
        const count = Number(response.headers?.get('X-PRTS-Peer-Count') ?? 0);
        current.httpFailures = 0;
        cloudState(current, { status: 'fallback-http', transport: 'http', peerCount: [0, 1, 2].includes(count) ? count : 0, lastPushAt: nowFn(), error: null });
      }
    } catch (error) {
      if (current === room) {
        cloudState(current, { status: 'error', error: error.message });
        current.baseIndex = (current.baseIndex + 1) % cloudBases.length;
        if (!current.ws) {
          current.httpFailures = Math.min(4, current.httpFailures + 1);
          current.dirty = true;
        }
      }
    } finally {
      clearTimeout(current.httpTimer);
      current.pushing = false;
      if (current === room && current.dirty) scheduleCloud();
    }
  }
  function enableCloud(enabled, refresh = false) {
    if (enabled && room && !refresh) return state;
    closeCloud();
    if (!enabled) return publish({ cloudRelay: idleCloud });
    const current = room = { ...createCloudRoomCredentials(), frameSeq: 0n, lastAttempt: 0, baseIndex: 0, httpFailures: 0,
      controller: new AbortController(), listeners: [], ws: null };
    publish({ cloudRelay: { ...idleCloud, enabled: true, status: 'connecting', roomId: current.roomId, keyBase64Url: current.keyBase64Url } });
    connectCloudSocket(current);
    return state;
  }
  function connectCloudSocket(current) {
    current.connecting = true;
    try {
      const url = new URL('/v1/companion/ws', cloudBases[0]);
      url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
      url.search = new URLSearchParams({ room: current.roomId, role: 'host', token: current.hostToken }).toString();
      const socket = current.ws = options.cloudWebSocketFactory ? options.cloudWebSocketFactory(url.href) : new WebSocket(url.href);
      const listen = (type, callback) => {
        socket.addEventListener(type, callback);
        current.listeners.push(() => socket.removeEventListener(type, callback));
      };
      listen('open', () => {
        clearTimeout(current.connectTimer);
        current.connecting = false;
        current.httpFailures = 0;
        setCloudHeartbeat(current, 10_000);
        cloudState(current, { status: 'live', transport: 'ws', error: null });
        scheduleCloud();
      });
      listen('message', event => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'peers' && [0, 1, 2].includes(msg.peerCount)) cloudState(current, { peerCount: msg.peerCount });
        } catch {}
      });
      listen('close', () => fallback(current));
      listen('error', () => fallback(current));
      current.connectTimer = setTimeout(() => fallback(current), 3000);
    } catch { fallback(current); }
  }

  function isRateLimited(ip, now = Date.now()) {
    const rec = authFailures.get(ip);
    if (!rec) return false;
    if (now - rec.firstAt > AUTH_WINDOW_MS) {
      authFailures.delete(ip);
      return false;
    }
    return rec.count >= MAX_AUTH_FAILURES;
  }

  function recordAuthFailure(ip, now = Date.now()) {
    const rec = authFailures.get(ip);
    if (!rec || now - rec.firstAt > AUTH_WINDOW_MS) {
      if (authFailures.size >= MAX_AUTH_FAILURE_IPS) {
        for (const [key, entry] of authFailures) {
          if (now - entry.firstAt > AUTH_WINDOW_MS) {
            authFailures.delete(key);
          }
        }
        while (authFailures.size >= MAX_AUTH_FAILURE_IPS) {
          const oldestKey = authFailures.keys().next().value;
          if (oldestKey === undefined) break;
          authFailures.delete(oldestKey);
        }
      }
      authFailures.set(ip, { firstAt: now, count: 1 });
    } else {
      rec.count += 1;
    }
  }

  function sendJson(res, statusCode, body) {
    const raw = Buffer.from(JSON.stringify(body), 'utf8');
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(raw.length),
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end(raw);
  }

  async function readCandidateFile(candidatePath) {
    if (!candidatePath) return null;
    try {
      const st = await fs.promises.stat(candidatePath);
      if (!st.isFile()) return null;
      return await fs.promises.readFile(candidatePath);
    } catch {
      return null;
    }
  }

  async function serveStaticCompanion(req, res, parsedUrl) {
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(parsedUrl.pathname || '/');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Bad Request' });
    }
    if (decodedPath.includes('\0')) {
      return sendJson(res, 400, { ok: false, error: 'Bad Request' });
    }

    const isHtmlEntry = decodedPath === '/' || decodedPath === '/index.html' || decodedPath === '/companion' || decodedPath === '/screen';
    let relCandidates = [isHtmlEntry ? '/index.html' : decodedPath];
    if (relCandidates[0].toLowerCase() === '/product.json') {
      return sendJson(res, 404, { ok: false, error: 'Not Found' });
    }
    if (decodedPath === '/favicon.ico') {
      const iconName = product?.faviconFile || (product?.id === 'telemetry' ? 'favicon.svg' : 'app-icon.svg');
      relCandidates = ['/favicon.ico', `/${iconName}`];
    }

    const activeRoot = resolveActiveUiDir() || fallbackDistDir;
    const roots = activeRoot && activeRoot !== fallbackDistDir
      ? [activeRoot, fallbackDistDir]
      : [fallbackDistDir];

    let foundBytes = null;
    let foundExt = '';
    for (const rel of relCandidates) {
      const ext = path.extname(rel).toLowerCase();
      if (!STATIC_MIME_TYPES[ext]) continue;
      for (const rootDir of roots) {
        const fullPath = resolveWithinRoot(rootDir, rel);
        const bytes = await readCandidateFile(fullPath);
        if (bytes) {
          foundBytes = bytes;
          foundExt = ext;
          break;
        }
      }
      if (foundBytes) break;
    }

    if (!foundBytes) {
      return sendJson(res, 404, { ok: false, error: 'Not Found' });
    }

    let outBuffer = foundBytes;
    if (isHtmlEntry) {
      const rawHtml = foundBytes.toString('utf8');
      const marker = '<script>window.__PRTS_LAN_WEB__=true;</script>';
      const injected = rawHtml.includes('</head>')
        ? rawHtml.replace('</head>', `${marker}</head>`)
        : `${marker}${rawHtml}`;
      outBuffer = Buffer.from(injected, 'utf8');
    }

    const contentType = STATIC_MIME_TYPES[foundExt] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(outBuffer.length),
      'Cache-Control': isHtmlEntry ? 'no-store' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(outBuffer);
    }
  }

  function handleRequest(req, res) {
    const remoteIp = normalizeIpv4(req.socket.remoteAddress || '');
    if (!isPrivateLanIp(remoteIp) || !isAllowedLanHostHeader(req.headers.host)) {
      return sendJson(res, 403, { ok: false, error: '仅允许同一局域网私有地址访问' });
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Bad Request' });
    }

    if (!parsedUrl.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }
      serveStaticCompanion(req, res, parsedUrl).catch(() => {
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
        } else {
          try { res.end(); } catch {}
        }
      });
      return;
    }

    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }
    if (isRateLimited(remoteIp)) {
      return sendJson(res, 429, { ok: false, error: '配对码尝试过多，请稍后再试' });
    }
    const providedPin = parsedUrl.searchParams.get('pin') || req.headers['x-prts-pin'] || '';
    if (!verifyPin(state.pin, String(providedPin))) {
      recordAuthFailure(remoteIp);
      return sendJson(res, 401, { ok: false, error: '4位配对码不正确' });
    }
    authFailures.delete(remoteIp);
    const now = nowFn();

    if (parsedUrl.pathname === '/api/v1/disconnect') {
      if (activePeers.delete(remoteIp)) {
        ensurePeerPruneTimer();
        publish();
      }
      return sendJson(res, 200, { ok: true });
    }

    const prevPeers = prunePeers(now);
    activePeers.set(remoteIp, now);
    ensurePeerPruneTimer();

    if (parsedUrl.pathname === '/api/v1/pair') {
      publish({ lastSyncAt: now });
      return sendJson(res, 200, {
        ok: true,
        product: product.id,
        productName: product.name,
        seq,
        at: now,
      });
    }
    if (parsedUrl.pathname === '/api/v1/state') {
      if (activePeers.size !== prevPeers) publish({ lastSyncAt: now });
      else state.lastSyncAt = now;
      if (cachedStateSeq !== seq || !cachedStateJsonBase) {
        cachedStateSeq = seq;
        cachedStateJsonBase = JSON.stringify({
          ok: true,
          seq,
          product: product.id,
          productName: product.name,
          status: payload.status,
          reportEnded: payload.reportEnded,
          guide: payload.guide,
          report: payload.report,
        });
      }
      const jsonText = `{"at":${now},${cachedStateJsonBase.slice(1)}`;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(jsonText);
      return;
    }
    return sendJson(res, 404, { ok: false, error: 'Not Found' });
  }

  function stopServer() {
    generation++;
    starting = null;
    clearPeerPruneTimer();
    void cleanupUsbReverse();
    void removeFirewallRule();
    if (!server) return Promise.resolve(publish({ enabled: false, error: '' }));
    const closing = server;
    server = null;
    activePeers.clear();
    return new Promise(resolve => {
      closing.close(() => resolve(server ? state : publish({ enabled: false, peerCount: 0, error: '',
        usbReverse: { ...state.usbReverse, status: 'idle', devices: [], unauthorized: [], message: 'USB 转发已停止' } })));
    });
  }

  function startServer(preferredPort = DEFAULT_LAN_PORT) {
    if (disposed) return Promise.resolve(state);
    if (server) return Promise.resolve(publish({ enabled: true }));
    if (starting) return starting;
    const run = ++generation;
    starting = (async () => {
      await applyFirewallRule(preferredPort);
      if (run !== generation || disposed) return state;
      return await new Promise(resolve => {
        const nextServer = http.createServer(handleRequest);
        nextServer.keepAliveTimeout = 2000;
        nextServer.headersTimeout = 4000;
        const tryListen = (portToTry) => {
          const onError = (err) => {
            nextServer.removeListener('listening', onListen);
            if (run !== generation) return resolve(state);
            if (err && err.code === 'EADDRINUSE' && portToTry !== 0) {
              tryListen(0);
              return;
            }
            void removeFirewallRule();
            resolve(publish({
              enabled: false,
              error: err instanceof Error ? err.message : '无法启动无线网页副屏端口',
            }));
          };
          const onListen = () => {
            nextServer.removeListener('error', onError);
            if (run !== generation || disposed) {
              nextServer.close();
              void removeFirewallRule();
              return resolve(state);
            }
            server = nextServer;
            const addr = nextServer.address();
            const boundPort = typeof addr === 'object' && addr ? addr.port : portToTry;
            if (boundPort !== preferredPort) {
              void applyFirewallRule(boundPort);
            }
            resolve(publish({ enabled: true, port: boundPort, error: '',
              usbReverse: { ...state.usbReverse, status: 'idle', loopbackTarget: `127.0.0.1:${boundPort}`, message: '正在检测 USB 设备' } }));
            void setupUsbReverse();
          };
          nextServer.once('error', onError);
          nextServer.listen(portToTry, '0.0.0.0', onListen);
        };
        tryListen(preferredPort);
      });
    })().finally(() => { if (run === generation) starting = null; });
    return starting;
  }

  function updateBattleFeed(feed) {
    if (!feed || disposed) return;
    seq += 1;
    const hasIncomingReport = feed.report !== undefined && feed.report !== null;
    payload = {
      ...payload,
      status: feed.status || payload.status,
      // Keep last finished report on secondary display until a brand-new live match arrives
      report: hasIncomingReport ? feed.report : payload.report,
      reportEnded: hasIncomingReport ? Boolean(feed.reportEnded) : Boolean(payload.report),
    };
    scheduleCloud();
  }

  function updateGuideState(guidePatch) {
    if (!guidePatch || typeof guidePatch !== 'object' || disposed) return state;
    seq += 1;
    let nextExtra = payload.guide.extra;
    if (guidePatch.extra === null) {
      nextExtra = undefined;
    } else if (guidePatch.extra !== undefined) {
      const checked = sanitizeGuideExtra(guidePatch.extra);
      if (checked.ok) {
        nextExtra = checked.value;
      }
    }
    const nextGuide = {
      bannedCovenants: Array.isArray(guidePatch.bannedCovenants)
        ? guidePatch.bannedCovenants.filter(x => typeof x === 'string').slice(0, 26)
        : payload.guide.bannedCovenants,
      bannedOperators: Array.isArray(guidePatch.bannedOperators)
        ? guidePatch.bannedOperators.filter(x => typeof x === 'string').slice(0, 160)
        : payload.guide.bannedOperators,
      currentRound: Number.isInteger(guidePatch.currentRound) && guidePatch.currentRound >= 1 && guidePatch.currentRound <= 15
        ? guidePatch.currentRound
        : payload.guide.currentRound,
      selectedCompId: typeof guidePatch.selectedCompId === 'string'
        ? guidePatch.selectedCompId.slice(0, 80)
        : payload.guide.selectedCompId,
      compTitle: typeof guidePatch.compTitle === 'string'
        ? guidePatch.compTitle.slice(0, 80)
        : payload.guide.compTitle,
      paceTip: typeof guidePatch.paceTip === 'string'
        ? guidePatch.paceTip.slice(0, 600)
        : payload.guide.paceTip,
    };
    if (nextExtra !== undefined) {
      nextGuide.extra = nextExtra;
    }
    payload = {
      ...payload,
      guide: nextGuide,
    };
    scheduleCloud();
    return state;
  }

  function ensureMainSender(event) {
    if (
      mainWindow.isDestroyed() ||
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      !event.senderFrame.url.startsWith('prts://app/')
    ) {
      throw new Error('Forbidden');
    }
  }

  const lanIpcChannels = [
    'lan-sync-get',
    'lan-sync-enable',
    'lan-sync-cloud-enable',
    'lan-sync-cloud-refresh',
    'lan-sync-refresh-pin',
    'lan-sync-guide',
    'lan-sync-usb-reverse',
  ];

  ipcMain.handle('lan-sync-get', (event) => {
    ensureMainSender(event);
    return publish({}, { refreshAddresses: true });
  });
  ipcMain.handle('lan-sync-cloud-enable', (event, enabled) => {
    ensureMainSender(event);
    return enableCloud(Boolean(enabled));
  });
  ipcMain.handle('lan-sync-cloud-refresh', event => {
    ensureMainSender(event);
    return enableCloud(true, true);
  });
  ipcMain.handle('lan-sync-enable', async (event, enabled) => {
    ensureMainSender(event);
    return enabled ? startServer() : stopServer();
  });
    ipcMain.handle('lan-sync-refresh-pin', (event) => {
      ensureMainSender(event);
      activePeers.clear();
      authFailures.clear();
      clearPeerPruneTimer();
      return publish({ pin: generatePin(), peerCount: 0 });
    });
  ipcMain.handle('lan-sync-guide', (event, guidePatch) => {
    ensureMainSender(event);
    return updateGuideState(guidePatch);
  });
  ipcMain.handle('lan-sync-usb-reverse', async (event) => {
    ensureMainSender(event);
    return setupUsbReverse();
  });

  return {
    getState: () => state,
    getPublicState: () => state,
    updateBattleFeed,
    updateGuideState,
    dispose() {
      disposed = true;
      closeCloud();
      generation++;
      clearPeerPruneTimer();
      if (server) {
        try { server.close(); } catch {}
        server = null;
      }
      void cleanupUsbReverse();
      void removeFirewallRule();
      activePeers.clear();
      for (const ch of lanIpcChannels) {
        try { ipcMain?.removeHandler?.(ch); } catch {}
      }
    },
  };
}

module.exports = {
  DEFAULT_LAN_PORT,
  MAX_GUIDE_EXTRA_BYTES,
  sanitizeGuideExtra,
  installLanSync,
  isAllowedLanHostHeader,
  isPrivateLanIp,
  listLanAddresses,
  normalizeIpv4,
  parseAdbDevicesOutput,
  resolveAdbExecutable,
  verifyPin,
};
