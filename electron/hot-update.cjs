const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inflateRawSync } = require('node:zlib');

const DEFAULT_MANIFEST_URL = 'https://api.prts325.top/v1/manifest.json';
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'cdn.arknightsprts.ggff.net', 'api.arknightsprts.ggff.net',
  'cdn.prts325.top', 'api.prts325.top',
  'prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com',
  'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com',
]);
const MAX_PATCH_BYTES = 30 * 1024 * 1024;
const PATCH_SOURCE_MS = 60_000;
const PATCH_TOTAL_MS = 150_000;
const MAX_PATCH_FILES = 2000;
const PENDING_STARTUP_FAILURE_LIMIT = 2;
const ACTIVE_STARTUP_FAILURE_LIMIT = 3;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-p(0|[1-9]\d*))?$/;

function compareVersions(a, b) {
  const left = typeof a === 'string' && VERSION.exec(a);
  const right = typeof b === 'string' && VERSION.exec(b);
  if (!left || !right || left[0] !== a || right[0] !== b) throw new Error('Invalid hot update version');
  for (let i = 1; i <= 4; i++) {
    const difference = BigInt(left[i] ?? -1) - BigInt(right[i] ?? -1);
    if (difference) return difference < 0n ? -1 : 1;
  }
  return 0;
}

function buildCanonicalSignPayload({ kind, product, version, minNativeVersion, sha256, size }) {
  return `prts-hot-update-v1\n${kind}\n${product}\n${version}\n${minNativeVersion || ''}\n${String(sha256).toLowerCase()}\n${Number(size)}`;
}

function verifyEd25519Payload(payloadStr, signatureBase64, publicKeyPem) {
  if (typeof payloadStr !== 'string' || typeof signatureBase64 !== 'string' || signatureBase64.length !== 88) return false;
  try {
    const signature = Buffer.from(signatureBase64, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== signatureBase64) return false;
    const key = crypto.createPublicKey(publicKeyPem);
    return key.asymmetricKeyType === 'ed25519'
      && crypto.verify(null, Buffer.from(payloadStr, 'utf8'), key, signature);
  } catch {
    return false;
  }
}

function isAllowedUpdateUrl(rawUrl, { allowLocalhost = false } = {}) {
  try {
    const url = new URL(rawUrl);
    if (url.username || url.password) return false;
    return (url.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(url.hostname))
      || (allowLocalhost && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname));
  } catch {
    return false;
  }
}

const CRC32_TABLE = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function safeParts(name) {
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part.includes('..')
    || /[\\\x00-\x1f:<>"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw new Error('Unsafe ZIP path');
  return parts;
}

function readZipEntries(zipBuffer, { maxFiles = MAX_PATCH_FILES, maxTotalBytes = MAX_PATCH_BYTES } = {}) {
  let end = zipBuffer.length - 22;
  const minEnd = Math.max(0, end - 0xffff);
  for (; end >= minEnd; end--) {
    if (zipBuffer.readUInt32LE(end) === 0x06054b50 && end + 22 + zipBuffer.readUInt16LE(end + 20) === zipBuffer.length) break;
  }
  if (end < minEnd) throw new Error('Invalid ZIP end record');
  const entryCount = zipBuffer.readUInt16LE(end + 10);
  const centralLength = zipBuffer.readUInt32LE(end + 12);
  let cursor = zipBuffer.readUInt32LE(end + 16);
  const centralStart = cursor;
  if (entryCount > maxFiles || entryCount === 0xffff) throw new Error('ZIP file limit exceeded');
  if (zipBuffer.readUInt32LE(end + 4) || zipBuffer.readUInt16LE(end + 8) !== entryCount || cursor + centralLength !== end) {
    throw new Error('Invalid ZIP central directory');
  }

  let totalBytes = 0;
  const entries = [];
  const names = new Set();
  const spellings = new Map();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > end || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP entry');
    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const crc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const size = zipBuffer.readUInt32LE(cursor + 24);
    const nameSize = zipBuffer.readUInt16LE(cursor + 28);
    const unixType = (zipBuffer.readUInt32LE(cursor + 38) >>> 16) & 0xf000;
    const offset = zipBuffer.readUInt32LE(cursor + 42);
    const nameBytes = zipBuffer.subarray(cursor + 46, cursor + 46 + nameSize);
    const next = cursor + 46 + nameSize + zipBuffer.readUInt16LE(cursor + 30) + zipBuffer.readUInt16LE(cursor + 32);
    if (next > end || zipBuffer.readUInt16LE(cursor + 34) || (flags & ~0x080e)
      || (method !== 0 && method !== 8) || (unixType && unixType !== 0x8000 && unixType !== 0x4000)) {
      throw new Error('Unsupported ZIP entry');
    }
    cursor = next;

    const name = decoder.decode(nameBytes).replaceAll('\\', '/');
    const directory = name.endsWith('/');
    const parts = safeParts(directory ? name.slice(0, -1) : name);
    registerSpelling(spellings, parts);
    const normalizedName = parts.join('/').toLowerCase();
    if (names.has(normalizedName)) throw new Error('Duplicate ZIP path');
    names.add(normalizedName);
    totalBytes += size;
    if (totalBytes > maxTotalBytes) throw new Error('ZIP size limit exceeded');

    if (offset + 30 > centralStart || zipBuffer.readUInt32LE(offset) !== 0x04034b50
      || zipBuffer.readUInt16LE(offset + 6) !== flags || zipBuffer.readUInt16LE(offset + 8) !== method) {
      throw new Error('Invalid ZIP local header');
    }
    const localNameSize = zipBuffer.readUInt16LE(offset + 26);
    const dataStart = offset + 30 + localNameSize + zipBuffer.readUInt16LE(offset + 28);
    if (dataStart + compressedSize > centralStart || localNameSize !== nameSize
      || !zipBuffer.subarray(offset + 30, offset + 30 + localNameSize).equals(nameBytes)) {
      throw new Error('Invalid ZIP file bounds');
    }
    if (!(flags & 8) && (zipBuffer.readUInt32LE(offset + 14) !== crc
      || zipBuffer.readUInt32LE(offset + 18) !== compressedSize || zipBuffer.readUInt32LE(offset + 22) !== size)) {
      throw new Error('ZIP local header does not match central directory');
    }
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize);
    const bytes = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(size, 1) });
    if (bytes.length !== size || crc32(bytes) !== crc || (directory && size !== 0)) throw new Error('Invalid ZIP size or CRC32');
    entries.push({ parts, directory, bytes });
  }
  if (cursor !== end) throw new Error('Invalid ZIP central directory length');
  return entries;
}

function registerSpelling(spellings, parts) {
  let prefix = '';
  for (const part of parts) {
    prefix += '/' + part;
    const key = prefix.toLowerCase();
    if (spellings.has(key) && spellings.get(key) !== prefix) throw new Error('Duplicate ZIP path spelling');
    spellings.set(key, prefix);
  }
}

function extractSafeZip(zipBuffer, destDir, options) {
  const entries = readZipEntries(zipBuffer, options);
  fs.mkdirSync(destDir, { recursive: true });
  if (!fs.lstatSync(destDir).isDirectory()) throw new Error('Unsafe ZIP destination');
  for (const { parts, directory, bytes } of entries) {
    let folder = destDir;
    for (const part of directory ? parts : parts.slice(0, -1)) {
      folder = path.join(folder, part);
      try { fs.mkdirSync(folder); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!fs.lstatSync(folder).isDirectory()) throw new Error('Unsafe ZIP destination directory');
    }
    if (!directory) fs.writeFileSync(path.join(folder, parts.at(-1)), bytes, { flag: 'wx' });
  }
  return entries;
}

function restoreDelta(zip, slotDir, roots, productId) {
  const entries = extractSafeZip(zip, slotDir);
  const manifestName = '__prts_delta_manifest__.json';
  const manifestPath = path.join(slotDir, manifestName);
  const manifest = readJsonObject(manifestPath);
  if (manifest?.schemaVersion !== 1 || manifest.product !== productId || !Array.isArray(manifest.reuseFiles)
    || !isUiForProduct(slotDir, productId)) throw new Error('Invalid delta manifest');
  fs.unlinkSync(manifestPath);
  if (entries.length - 1 + manifest.reuseFiles.length > MAX_PATCH_FILES) throw new Error('Delta file limit exceeded');
  const used = new Set();
  const spellings = new Map();
  let total = 0;
  for (const { parts, bytes } of entries) {
    registerSpelling(spellings, parts);
    used.add(parts.join('/').toLowerCase());
    if (parts.join('/') !== manifestName) total += bytes.length;
  }
  for (const { path: name, sha256, size } of manifest.reuseFiles) {
    const parts = safeParts(name);
    registerSpelling(spellings, parts);
    if (used.has(name.toLowerCase()) || !Number.isSafeInteger(size) || size < 0 || size > MAX_PATCH_BYTES - total
      || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid delta file');
    used.add(name.toLowerCase());
    total += size;
    let bytes;
    for (const root of roots) {
      try {
        if (!fs.lstatSync(root).isDirectory()) continue;
        const file = path.join(fs.realpathSync(root), ...parts);
        if (file !== fs.realpathSync(file)) continue;
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size !== size) continue;
        const candidate = fs.readFileSync(file);
        if (candidate.length === size && crypto.createHash('sha256').update(candidate).digest('hex') === sha256) {
          bytes = candidate;
          break;
        }
      } catch {}
    }
    if (!bytes) throw new Error('Missing matching delta base file');
    const target = path.join(slotDir, ...parts);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: 'wx' });
  }
}

function readJsonObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  return null;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function isUiForProduct(dir, productId) {
  try {
    const productFile = path.join(dir, 'product.json');
    return fs.lstatSync(path.join(dir, 'index.html')).isFile()
      && fs.lstatSync(productFile).isFile() && readJsonObject(productFile)?.id === productId;
  } catch {
    return false;
  }
}

function readBuiltinMeta(builtinDistDir, nativeVersion) {
  if (!builtinDistDir) return { builtinBuildId: null, builtinMinUiVersion: null };
  const manifest = readJsonObject(path.join(builtinDistDir, 'product.json'));
  const builtinBuildId = typeof manifest?.builtinBuildId === 'string' && manifest.builtinBuildId.trim()
    ? manifest.builtinBuildId.trim()
    : null;
  const floorMap = manifest?.builtinMinUiByNative || manifest?.desktop?.builtinMinUiByNative;
  const rawFloor = nativeVersion && floorMap && typeof floorMap === 'object' ? floorMap[nativeVersion] : null;
  let builtinMinUiVersion = null;
  if (typeof rawFloor === 'string' && VERSION.test(rawFloor)) {
    try {
      if (compareVersions(rawFloor, nativeVersion) >= 0) builtinMinUiVersion = rawFloor;
    } catch {}
  }
  return { builtinBuildId, builtinMinUiVersion };
}

function safeFailureCount(entry) {
  return Number.isSafeInteger(entry?.failures) && entry.failures > 0 ? entry.failures : 0;
}

// Detect disk corruption after signature verification/extraction, including missing lazy chunks.
function slotDigest(root) {
  const hash = crypto.createHash('sha256');
  let bytes = 0, count = 0;
  function visit(dir, depth) {
    if (depth > 64) throw new Error('Invalid UI depth');
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) { visit(file, depth + 1); continue; }
      if (!stat.isFile() || ++count > MAX_PATCH_FILES || (bytes += stat.size) > MAX_PATCH_BYTES) throw new Error('Invalid UI tree');
      hash.update(path.relative(root, file)).update('\0').update(String(stat.size)).update('\0').update(fs.readFileSync(file));
    }
  }
  visit(root, 0);
  return hash.digest('hex');
}

function slotCandidate(entry, slotsDir, productId, nativeVersion, builtinBuildId = null, builtinMinUiVersion = null) {
  if (!entry || entry.nativeVersion !== nativeVersion) return null;
  if (builtinBuildId && entry.builtinBuildId !== builtinBuildId) return null;
  try {
    compareVersions(entry.version, entry.version);
    if (builtinMinUiVersion && compareVersions(entry.version, builtinMinUiVersion) <= 0) return null;
    if (entry.minNativeVersion !== undefined && entry.minNativeVersion !== null && entry.minNativeVersion !== ''
      && compareVersions(nativeVersion, entry.minNativeVersion) < 0) return null;
    if (entry.maxNativeVersion !== undefined && entry.maxNativeVersion !== null && entry.maxNativeVersion !== ''
      && compareVersions(nativeVersion, entry.maxNativeVersion) > 0) return null;
    const candidate = path.resolve(slotsDir, entry.slotDir);
    const relative = path.relative(slotsDir, candidate);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    if (!fs.lstatSync(slotsDir).isDirectory()) return null;
    const real = fs.realpathSync(candidate);
    if (real !== path.join(fs.realpathSync(slotsDir), relative) || !isUiForProduct(real, productId)) return null;
    return candidate;
  } catch {
    return null;
  }
}

function validSlot(entry, ...options) {
  const candidate = slotCandidate(entry, ...options);
  if (!candidate) return null;
  try {
    return entry.treeSha256 === undefined || entry.treeSha256 === slotDigest(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function resolveActiveUiRoot({ userDataDir, builtinDistDir, productId, nativeVersion, logStartup }) {
  const stateFile = path.join(userDataDir, 'hot-update', 'state.json');
  const slotsDir = path.join(userDataDir, 'hot-update', 'slots');
  const { builtinBuildId, builtinMinUiVersion } = readBuiltinMeta(builtinDistDir, nativeVersion);
  const state = readJsonObject(stateFile) || {};
  let changed = false;
  let rolledBack = false;
  const builtin = { uiRoot: builtinDistDir, activeKind: 'builtin', uiVersion: nativeVersion, rolledBack: false };
  // A patch may only boot when its attempt was recorded. Never remove a locked
  // state file or retry it in the background. The next launch can try again.
  function commit(selection) {
    try {
      writeJson(stateFile, state);
      return selection;
    } catch (error) {
      logStartup?.('hot-update-startup-write-failed', error);
      return { ...builtin, stateWriteFailed: true };
    }
  }
  const verify = entry => validSlot(entry, slotsDir, productId, nativeVersion, builtinBuildId, builtinMinUiVersion);
  if (state.pendingUi) {
    const failures = safeFailureCount(state.pendingUi);
    const pendingRoot = failures < PENDING_STARTUP_FAILURE_LIMIT && verify(state.pendingUi);
    if (pendingRoot) {
      state.pendingUi.failures = failures + 1;
      return commit({ uiRoot: pendingRoot, activeKind: 'pending', uiVersion: state.pendingUi.version, rolledBack: false });
    }
    delete state.pendingUi;
    changed = true;
    if (failures >= PENDING_STARTUP_FAILURE_LIMIT) {
      state.lastRollbackReason = 'startup-failure-limit';
      rolledBack = true;
    }
  }
  if (state.activeUi) {
    const activeFailures = safeFailureCount(state.activeUi);
    const exhausted = activeFailures >= ACTIVE_STARTUP_FAILURE_LIMIT;
    const stableRoot = !exhausted && verify(state.activeUi);
    if (stableRoot) {
      state.activeUi.failures = activeFailures + 1;
      return commit({ uiRoot: stableRoot, activeKind: 'stable', uiVersion: state.activeUi.version, rolledBack });
    }
    delete state.activeUi;
    changed = true;
    const previousRoot = verify(state.previousUi);
    if (previousRoot) {
      state.activeUi = { ...state.previousUi, status: 'stable', failures: 1 };
      delete state.previousUi;
      state.lastRollbackReason = exhausted ? 'active-startup-failure-limit' : 'active-slot-invalid';
      return commit({ uiRoot: previousRoot, activeKind: 'stable', uiVersion: state.activeUi.version, rolledBack: true });
    }
    delete state.previousUi;
    if (exhausted) {
      state.lastRollbackReason = 'active-startup-failure-limit';
      rolledBack = true;
    }
  }
  return changed ? commit({ ...builtin, rolledBack }) : builtin;
}

function isProxyFailure(error) {
  const code = String(error?.code || error?.cause?.code || '');
  return /ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED/i.test(`${code} ${error.message}`);
}

function isRetryableNetworkError(error) {
  if (!error) return false;
  if (error.userAborted === true) return false;
  const msg = String(error?.message || error || '');
  const causeMsg = String(error?.cause?.message || '');
  const detail = causeMsg ? `${msg} ${causeMsg}` : msg;
  const code = String(error?.code || error?.cause?.code || '');
  if (error.retryable === true || error.name === 'TimeoutError' || error.name === 'AbortError' || isProxyFailure(error)) {
    return true;
  }
  return /ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED|ERR_EMPTY_RESPONSE|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|aborted due to timeout|The operation was aborted|Download stalled|\bterminated\b|timed out|timeout|TimeoutError|socket hang up|fetch failed|network/i.test(detail)
    || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED', 'ABORT_ERR', 'UND_ERR_ABORT'].includes(code);
}

function buildCandidateUrls(rawUrl) {
  const primary = new URL(rawUrl);
  const candidates = [];
  const pushHost = (hostname) => {
    if (!hostname) return;
    const alt = new URL(primary.href);
    alt.hostname = hostname;
    if (!candidates.includes(alt.href)) candidates.push(alt.href);
  };
  // 存量 v3.0.0 旧壳清单仍携带 ggff.net 下载地址；新版底壳自动将 api.prts325.top 置顶，避免国内首跳触发连接重置
  if (primary.hostname === 'cdn.arknightsprts.ggff.net') {
    pushHost('api.prts325.top');
    pushHost('api.arknightsprts.ggff.net');
    pushHost('cdn.arknightsprts.ggff.net');
  } else if (primary.hostname === 'api.arknightsprts.ggff.net') {
    pushHost('api.prts325.top');
    pushHost('api.arknightsprts.ggff.net');
  } else if (primary.hostname === 'cdn.prts325.top') {
    pushHost('cdn.prts325.top');
    pushHost('api.prts325.top');
    pushHost('api.arknightsprts.ggff.net');
  } else if (primary.hostname === 'api.prts325.top') {
    pushHost('api.prts325.top');
    pushHost('api.arknightsprts.ggff.net');
  } else {
    candidates.push(primary.href);
  }
  return candidates;
}

function waitAbortable(ms, signal) {
  if (!(ms > 0) || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function createHotUpdateManager({
  app, shell, configOverride,
  product, userDataDir, builtinDistDir, nativeVersion, publicKeyPem,
  manifestUrl = DEFAULT_MANIFEST_URL, ossManifestBaseUrl, fetchImpl = globalThis.fetch, directFetchImpl = null,
  retryDelayMs = 800, stallTimeoutMs = 15_000, openExternal,
  getMainWindow = () => null, onUiRootChanged = () => {}, relaunchApp, logStartup = () => {}, watchdogMs = 15000, allowLocalhost = false,
}) {
  const { createMirrorChyan, mergeNative, githubTarget } = require('./mirrorchyan.cjs');
  const updatesDisabled = product?.updates?.enabled === false;
  const root = path.join(userDataDir, 'hot-update');
  const stateFile = path.join(root, 'state.json');
  const slotsDir = path.join(root, 'slots');
  const dataDir = path.join(root, 'data');
  const selection = { userDataDir, builtinDistDir, productId: product.id, nativeVersion, logStartup };
  const { builtinBuildId, builtinMinUiVersion } = readBuiltinMeta(builtinDistDir, nativeVersion);
  // 关闭更新的构建始终以内置界面启动，不接管旧官方热更槽位。
  let current = updatesDisabled
    ? { uiRoot: builtinDistDir, activeKind: 'builtin', uiVersion: nativeVersion, rolledBack: false }
    : resolveActiveUiRoot(selection);
  function readStartupState() {
    const saved = readJsonObject(stateFile) || {};
    // Do not advertise "restart to apply" for a slot we could not select.
    return current.stateWriteFailed ? { activeData: saved.activeData } : saved;
  }
  let state = updatesDisabled ? {} : readStartupState();
  let stableConfirmed = false;
  if (current.rolledBack) {
    logStartup('hot-update-startup-rollback', {
      reason: state.lastRollbackReason ?? null,
      activeKind: current.activeKind,
      uiVersion: current.uiVersion,
    });
  }
  const lifetime = new AbortController();
  let watchdog;
  let rendererRetry;
  let inFlight;
  let downloadingData = false;
  let activeData = null;
  if (!updatesDisabled && state.activeData?.product === product.id && VERSION.test(state.activeData.version)) {
    try {
      if (compareVersions(nativeVersion, state.activeData.minNativeVersion) >= 0
        && (!state.activeData.maxNativeVersion || compareVersions(nativeVersion, state.activeData.maxNativeVersion) <= 0)) {
        const data = readJsonObject(path.join(dataDir, `${state.activeData.version}.json`));
        if (data) activeData = { ...data, version: state.activeData.version };
      }
    } catch {}
  }
  const update = {
    status: state.pendingUi && current.activeKind !== 'pending' ? 'ready-to-restart' : 'idle',
    downloadProgress: 0,
    error: null,
    lastCheckedAt: null,
    availableUi: null,
    nativeUpdate: null,
  };

  let relay = null;
  const mirrorChyan = createMirrorChyan({ product, userDataDir, nativeVersion, getActiveUiDir,
    configOverride: updatesDisabled ? { ...configOverride, rid: '' } : configOverride,
    fetchImpl, allowLocalhost, app, shell, publish, getTarget: source => source === 'github' ? relay : update.nativeUpdate });

  let cachedPreviousUiKey = null;
  let cachedPreviousUiValid = false;

  function save(nextState) {
    writeJson(stateFile, nextState);
    state = nextState;
    cachedPreviousUiKey = null;
  }

  function previousUiVersion() {
    const prev = current.activeKind === 'pending' ? state.activeUi : state.previousUi;
    if (!prev) {
      cachedPreviousUiKey = null;
      cachedPreviousUiValid = false;
      return null;
    }
    const key = `${prev.version || ''}|${prev.slotDir || prev.dir || ''}|${prev.sha256 || ''}`;
    if (cachedPreviousUiKey !== key) {
      cachedPreviousUiKey = key;
      // Only inspect metadata for the menu; rollback verifies the complete tree before activation.
      cachedPreviousUiValid = Boolean(slotCandidate(prev, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion));
    }
    return cachedPreviousUiValid ? prev.version : null;
  }

  function getPublicState() {
    return {
      nativeVersion, uiVersion: current.uiVersion, activeKind: current.activeKind, ...update,
      ...(updatesDisabled ? { updatesDisabled: true } : {}),
      ...(current.stateWriteFailed ? { status: 'error', error: '无法保存更新状态，已使用内置界面。请检查数据目录权限和磁盘空间后重启。' } : {}),
      ...(builtinBuildId ? { builtinBuildId } : {}),
      mirrorchyan: mirrorChyan.snapshot(),
      nativeTransfer: mirrorChyan.nativeTransfer(),
      githubRelayAvailable: relay !== null,
      githubRelayVersion: relay?.version ?? null,
      lastRollbackReason: state.lastRollbackReason ?? null,
      stagedUiVersion: state.pendingUi?.version ?? null,
      previousUiVersion: previousUiVersion(),
      activeData, announcement: activeData?.announcement ?? null,
    };
  }

  function publish() {
    const snapshot = getPublicState();
    const window = getMainWindow();
    if (window && !window.isDestroyed?.() && !window.webContents?.isDestroyed?.()) {
      try { window.webContents?.send('hot-update-state', snapshot); }
      catch (error) { logStartup('hot-update-state-send-failed', error); }
    }
    return snapshot;
  }

  const allowed = (url) => isAllowedUpdateUrl(url, { allowLocalhost });

  async function getBytesOnce(rawUrl, limit, timeoutMs, onProgress, fetcher, {
    stallTimeoutMs: attemptStallTimeoutMs = 0,
    maxRangeResumes = 2,
  } = {}) {
    let url = new URL(rawUrl);
    const chunks = [];
    let collectedLength = 0;
    let rangeResumesUsed = 0;
    let rangeResumeOffset = null;
    let supportsRange = false;
    let totalTimedOut = false;
    let activeAttemptController = null;
    const totalTimer = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
        totalTimedOut = true;
        activeAttemptController?.abort(Object.assign(
          new Error(`Hot update request timed out after ${timeoutMs}ms`),
          { name: 'TimeoutError', code: 'ETIMEDOUT' },
        ));
      }, timeoutMs)
      : null;
    const enableStallTimer = Number.isFinite(attemptStallTimeoutMs)
      && attemptStallTimeoutMs > 0
      && (!Number.isFinite(timeoutMs) || attemptStallTimeoutMs < timeoutMs);

    try {
      while (true) {
        if (lifetime.signal.aborted) {
          throw lifetime.signal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        const attemptController = new AbortController();
        activeAttemptController = attemptController;
        const requestSignal = AbortSignal.any([lifetime.signal, attemptController.signal]);
        let stallTimer = null;
        const armStallTimer = () => {
          if (!enableStallTimer) return;
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            attemptController.abort(Object.assign(
              new Error('Download stalled'),
              { name: 'TimeoutError', code: 'ETIMEDOUT' },
            ));
          }, attemptStallTimeoutMs);
        };
        let onAbort = null;
        const abortPromise = new Promise((_, reject) => {
          if (requestSignal.aborted) {
            reject(requestSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            return;
          }
          onAbort = () => {
            reject(requestSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          };
          requestSignal.addEventListener('abort', onAbort, { once: true });
        });
        abortPromise.catch(() => {});

        try {
          let response = null;
          for (let redirects = 0; redirects <= 5; redirects++) {
            if (!allowed(url)) throw new Error('Hot update URL is not allowed');
            armStallTimer();
            const fetchInit = rangeResumeOffset !== null
              ? { redirect: 'manual', signal: requestSignal, headers: { Range: `bytes=${rangeResumeOffset}-` } }
              : { redirect: 'manual', signal: requestSignal };
            response = await Promise.race([
              Promise.resolve().then(() => fetcher(url.href, fetchInit)),
              abortPromise,
            ]);
            armStallTimer();
            if (response.status >= 300 && response.status < 400) {
              const location = response.headers.get('location');
              await response.body?.cancel();
              if (!location) throw new Error('Invalid hot update redirect');
              url = new URL(location, url);
              response = null;
              continue;
            }
            break;
          }
          if (!response) {
            throw new Error('Too many hot update redirects');
          }

          if (rangeResumeOffset !== null) {
            if (response.status === 206) {
              const contentRange = String(response.headers.get('content-range') || '').trim();
              const match = new RegExp(`^bytes\\s+${collectedLength}-(\\d+)/(\\d+|\\*)$`, 'i').exec(contentRange);
              const rangeEnd = match ? Number(match[1]) : -1;
              const declaredTotal = match && match[2] !== '*' ? Number(match[2]) : null;
              if (!match || !Number.isSafeInteger(rangeEnd) || rangeEnd < collectedLength
                || (declaredTotal !== null && (!Number.isSafeInteger(declaredTotal) || rangeEnd >= declaredTotal))) {
                await response.body?.cancel();
                throw Object.assign(new Error('Invalid Content-Range in Range resume response'), { retryable: true });
              }
              if (declaredTotal !== null && declaredTotal > limit) {
                await response.body?.cancel();
                throw new Error('Hot update download size limit exceeded');
              }
              const contentLengthHeader = response.headers.get('content-length');
              if (contentLengthHeader !== null && collectedLength + Number(contentLengthHeader) > limit) {
                await response.body?.cancel();
                throw new Error('Hot update download size limit exceeded');
              }
              const acceptRangesHeader = response.headers.get('accept-ranges');
              supportsRange = acceptRangesHeader == null ? true : !/^none$/i.test(acceptRangesHeader.trim());
            } else if (response.status === 200) {
              if (Number(response.headers.get('content-length')) > limit) {
                await response.body?.cancel();
                throw new Error('Hot update download size limit exceeded');
              }
              chunks.length = 0;
              collectedLength = 0;
              onProgress?.(0);
              supportsRange = /\bbytes\b/i.test(response.headers.get('accept-ranges') || '');
            } else {
              await response.body?.cancel();
              const rangeErr = new Error(`Hot update Range request failed (HTTP ${response.status})`);
              rangeErr.status = response.status;
              throw rangeErr;
            }
          } else {
            if (!response.ok || Number(response.headers.get('content-length')) > limit) {
              await response.body?.cancel();
              if (response.ok) throw new Error('Hot update download size limit exceeded');
              const httpErr = new Error(`Hot update request failed (HTTP ${response.status})`);
              httpErr.status = response.status;
              httpErr.retryable = response.status === 408 || response.status === 429 || response.status >= 500;
              throw httpErr;
            }
            supportsRange = /\bbytes\b/i.test(response.headers.get('accept-ranges') || '');
          }

          if (response.body) {
            if (typeof response.body.getReader === 'function') {
              const reader = response.body.getReader();
              let streamDone = false;
              try {
                while (true) {
                  armStallTimer();
                  const { done, value } = await Promise.race([reader.read(), abortPromise]);
                  if (done) {
                    streamDone = true;
                    break;
                  }
                  armStallTimer();
                  const buf = Buffer.from(value);
                  collectedLength += buf.byteLength;
                  if (collectedLength > limit) throw new Error('Hot update download size limit exceeded');
                  chunks.push(buf);
                  onProgress?.(collectedLength);
                }
              } finally {
                if (!streamDone) {
                  void reader.cancel(requestSignal.aborted ? requestSignal.reason : undefined).catch(() => {});
                }
              }
            } else {
              const iterator = response.body[Symbol.asyncIterator]();
              while (true) {
                armStallTimer();
                const { done, value } = await Promise.race([iterator.next(), abortPromise]);
                if (done) break;
                armStallTimer();
                const buf = Buffer.from(value);
                collectedLength += buf.byteLength;
                if (collectedLength > limit) throw new Error('Hot update download size limit exceeded');
                chunks.push(buf);
                onProgress?.(collectedLength);
              }
            }
          }
          if (requestSignal.aborted) {
            throw requestSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' });
          }
          return Buffer.concat(chunks, collectedLength);
        } catch (err) {
          if (!lifetime.signal.aborted && !totalTimedOut && supportsRange
            && collectedLength > 0 && collectedLength < limit
            && rangeResumesUsed < maxRangeResumes && isRetryableNetworkError(err)) {
            rangeResumesUsed += 1;
            rangeResumeOffset = collectedLength;
            logStartup('hot-update-range-resume', {
              url: url.href,
              offset: collectedLength,
              attempt: rangeResumesUsed,
              message: err.message,
            });
            continue;
          }
          throw err;
        } finally {
          clearTimeout(stallTimer);
          if (onAbort) requestSignal.removeEventListener('abort', onAbort);
          if (activeAttemptController === attemptController) activeAttemptController = null;
        }
      }
    } finally {
      if (totalTimer) clearTimeout(totalTimer);
    }
  }

  async function getBytes(rawUrl, limit, { mirrorUrls, decode, onProgress, manifest = false }) {
    const [primary, ...fallbacks] = buildCandidateUrls(rawUrl);
    const urls = [...new Set([primary, ...mirrorUrls, ...fallbacks])];
    const mirroredPatch = !manifest && mirrorUrls.length > 0;
    const deadline = performance.now() + PATCH_TOTAL_MS;
    const attempts = urls.map(url => ({ url, via: 'primary', budget: PATCH_SOURCE_MS }));
    let lastError;
    let proxyFailed = false;
    while (attempts.length) {
      const { url, via, budget } = attempts.shift();
      if (proxyFailed && via === 'primary') {
        attempts.push({ url, via: 'direct', budget });
        continue;
      }
      if (via === 'retry') await waitAbortable(retryDelayMs, lifetime.signal);
      lifetime.signal.throwIfAborted();
      const start = performance.now();
      if (start >= deadline) break;
      const remaining = Math.min(deadline - start, manifest ? 3500 : budget);
      if (remaining <= 0) continue;
      if (lastError) onProgress?.(0);
      try {
        const bytes = await getBytesOnce(url, limit, remaining, onProgress, via === 'direct' ? directFetchImpl : fetchImpl, {
          stallTimeoutMs: manifest ? 0 : stallTimeoutMs,
          maxRangeResumes: manifest ? 0 : 2,
        });
        return decode(bytes);
      } catch (error) {
        if (lifetime.signal.aborted || error.userAborted) throw error;
        lastError = error;
        logStartup('hot-update-fetch-retry', { url, via, message: error.message });
        if (via !== 'primary') continue;
        const alternateRoute = directFetchImpl && (mirroredPatch || (manifest && url !== urls.at(-1)));
        if (!alternateRoute && !isRetryableNetworkError(error)) continue;
        // 同源两条通道和续传共用 60 秒；有镜像先走完系统通道，再按原顺序直连。
        const left = budget - (performance.now() - start);
        if (directFetchImpl) {
          proxyFailed ||= isProxyFailure(error);
          const direct = { url, via: 'direct', budget: left };
          if (mirroredPatch) attempts.push(direct);
          else attempts.unshift(direct);
        } else if (urls.length === 1) {
          attempts.push({ url, via: 'retry', budget: left });
        }
      }
    }
    throw lastError;
  }

  function validPatch(entry, kind) {
    try {
      if (!entry || entry.product !== product.id || (entry.kind !== undefined && entry.kind !== kind)
        || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)
        || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_PATCH_BYTES
        || typeof entry.url !== 'string' || !allowed(entry.url)
        || compareVersions(nativeVersion, entry.minNativeVersion) < 0
        || (entry.maxNativeVersion !== undefined && entry.maxNativeVersion !== null && entry.maxNativeVersion !== ''
          && compareVersions(nativeVersion, entry.maxNativeVersion) > 0)) return false;
      if (entry.mirrorUrls !== undefined && entry.mirrorUrls !== null) {
        if (!Array.isArray(entry.mirrorUrls) || entry.mirrorUrls.length === 0 || entry.mirrorUrls.length > 4
          || !entry.mirrorUrls.every((u) => typeof u === 'string' && allowed(u))) {
          return false;
        }
      }
      compareVersions(entry.version, entry.version);
      return verifyEd25519Payload(buildCanonicalSignPayload({ ...entry, kind }), entry.signature, publicKeyPem);
    } catch {
      return false;
    }
  }

  async function downloadPatch(entry, kind, onProgress) {
    if (!validPatch(entry, kind)) throw new Error('Invalid hot update signature or metadata');
    return getBytes(entry.url, entry.size, {
      mirrorUrls: entry.mirrorUrls ?? [],
      onProgress,
      decode(bytes) {
        if (bytes.length !== entry.size || crypto.createHash('sha256').update(bytes).digest('hex') !== entry.sha256.toLowerCase()) {
          throw new Error('Hot update size or SHA-256 mismatch');
        }
        return bytes;
      },
    });
  }

  function run(status, operation) {
    if (updatesDisabled) return Promise.resolve(getPublicState());
    if (current.stateWriteFailed) return Promise.resolve(getPublicState());
    if (inFlight || lifetime.signal.aborted) return inFlight || Promise.resolve(getPublicState());
    update.status = status;
    update.error = null;
    inFlight = Promise.resolve().then(operation).catch((error) => {
      update.status = 'error';
      update.error = error.message;
    }).then(() => {
      inFlight = null;
      return publish();
    });
    publish();
    return inFlight;
  }

  function checkForUpdates({ manual = false } = {}) {
    if (updatesDisabled) return Promise.resolve(getPublicState());
    if (mirrorChyan.isDownloadActive()) return Promise.resolve(getPublicState());
    return run('checking', async () => {
      const url = new URL(process.env.PRTS_HOT_UPDATE_MANIFEST_URL || manifestUrl);
      url.searchParams.set('product', product.id);
      url.searchParams.set('platform', process.platform === 'win32' ? 'win' : process.platform);
      url.searchParams.set('native', nativeVersion);
      if (manual) url.searchParams.set('_t', String(Date.now()));
      const official = ['api.prts325.top', 'api.arknightsprts.ggff.net'].includes(url.hostname);
      const ossBase = ossManifestBaseUrl ?? (official ? 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com' : null);
      const mirror = ossBase && new URL(`manifests/${product.id}-${url.searchParams.get('platform')}-stable.json`, ossBase.replace(/\/+$/, '') + '/');
      if (mirror && manual) mirror.searchParams.set('_t', url.searchParams.get('_t'));
      let manifest;
      try {
        manifest = await getBytes(url, 1024 * 1024, {
          manifest: true,
          mirrorUrls: mirror ? [mirror.href] : [],
          decode(bytes) {
            const value = JSON.parse(bytes.toString('utf8'));
            const expectedPlatform = url.searchParams.get('platform');
            if (value?.schemaVersion !== 1 || value.product !== product.id || (value.platform && value.platform !== expectedPlatform)
              || (value.channel !== undefined && value.channel !== 'stable')) {
              throw new Error('Invalid hot update manifest');
            }
            return value;
          },
        });
      } catch (manifestError) {
        // 热更清单不可达时仍独立检查 Mirror酱，不阻断正式包高速更新（与安卓端对齐）
        if (mirrorChyan.snapshot().configured) {
          const mirrorRes = await mirrorChyan.check();
          if (mirrorRes?.hasUpdate) {
            update.lastCheckedAt = new Date().toISOString();
            update.nativeUpdate = mergeNative(update.nativeUpdate, mirrorRes);
            await mirrorChyan.revalidate();
            update.error = null;
            const staged = state.pendingUi?.version;
            update.status = staged && current.activeKind !== 'pending' ? 'ready-to-restart' : 'available';
            return;
          }
        }
        throw manifestError;
      }
      const { native, data, uiByNative } = manifest;
      const ui = (uiByNative && typeof uiByNative === 'object' && !Array.isArray(uiByNative) ? uiByNative[nativeVersion] : undefined) ?? manifest.ui;
      update.lastCheckedAt = new Date().toISOString();
      const staged = state.pendingUi?.version;
      let effective = current.uiVersion;
      if (builtinMinUiVersion && compareVersions(builtinMinUiVersion, effective) > 0) {
        effective = builtinMinUiVersion;
      }
      if (staged && compareVersions(staged, effective) > 0) {
        effective = staged;
      }
      update.availableUi = validPatch(ui, 'ui') && compareVersions(ui.version, effective) > 0 ? ui : null;
      update.nativeUpdate = null;
      relay = githubTarget(manifest, product.id, nativeVersion);
      const matchesNative = native && (native.product === undefined || native.product === product.id)
        && (native.platform === undefined || native.platform === 'win')
        && (native.channel === undefined || native.channel === 'stable');
      if (matchesNative) {
        try {
          const isNewer = compareVersions(native.version, nativeVersion) > 0;
          if (isNewer || (ui && compareVersions(nativeVersion, ui.minNativeVersion) < 0)) {
            update.nativeUpdate = allowed(native.downloadUrl) ? native : { ...native, downloadUrl: '' };
          }
        } catch {}
      }
      if (validPatch(data, 'data') && (!activeData || compareVersions(data.version, activeData.version) > 0)) {
        downloadingData = true;
        const bytes = await downloadPatch(data, 'data').finally(() => { downloadingData = false; });
        const payload = JSON.parse(bytes.toString('utf8'));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid hot update data');
        writeJson(path.join(dataDir, `${data.version}.json`), payload);
        save({
          ...state,
          activeData: {
            product: product.id,
            version: data.version,
            minNativeVersion: data.minNativeVersion,
            ...(data.maxNativeVersion ? { maxNativeVersion: data.maxNativeVersion } : {}),
          },
        });
        activeData = { ...payload, version: data.version };
      }
      const mc = mirrorChyan.snapshot();
      const ready = await mirrorChyan.revalidate();
      if (mc.configured && (!relay || mc.hasCdk) && !ready) {
        const mirror = await mirrorChyan.check();
        if (mirror.hasUpdate) {
          let candidate = update.nativeUpdate;
          if (matchesNative && allowed(native.downloadUrl)) {
            try { candidate = mergeNative(native, mirror); } catch { /* 无效版本沿用现有清单过滤结果 */ }
          }
          update.nativeUpdate = mergeNative(candidate, mirror);
          await mirrorChyan.revalidate();
        }
      }
      update.status = staged && current.activeKind !== 'pending' ? 'ready-to-restart'
        : (update.availableUi || update.nativeUpdate ? 'available' : 'up-to-date');
    });
  }

  function downloadAndStageUi() {
    const entry = update.availableUi;
    if (!entry || current.activeKind === 'pending') return Promise.resolve(getPublicState());
    return run('downloading', async () => {
      update.downloadProgress = 0;
      const progressFor = size => length => {
        const progress = Math.floor(100 * length / size);
        if (progress === update.downloadProgress) return;
        update.downloadProgress = progress;
        publish();
      };
      fs.mkdirSync(slotsDir, { recursive: true });
      if (!fs.lstatSync(slotsDir).isDirectory()) throw new Error('Unsafe hot update slots directory');
      const safeVersion = entry.version.replace(/[^a-z0-9.-]/gi, '_');
      const slotDir = fs.mkdtempSync(path.join(slotsDir, `ui-${safeVersion}-${Date.now()}-`));
      try {
        const delta = entry.delta;
        let restored = false;
        if (delta?.version === entry.version && delta.minNativeVersion === entry.minNativeVersion && validPatch(delta, 'ui-delta')) {
          try {
            const zip = await downloadPatch(delta, 'ui-delta', progressFor(delta.size));
            const roots = [state.activeUi, state.previousUi].map(slot => validSlot(slot, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion));
            restoreDelta(zip, slotDir, [...roots, builtinDistDir].filter(Boolean), product.id);
            restored = true;
          } catch (error) {
            if (lifetime.signal.aborted || error.userAborted) throw error;
            fs.rmSync(slotDir, { recursive: true, force: true });
            progressFor(entry.size)(0);
          }
        }
        if (!restored) extractSafeZip(await downloadPatch(entry, 'ui', progressFor(entry.size)), slotDir);
        if (!isUiForProduct(slotDir, product.id)) throw new Error('Invalid UI patch product or entry point');
        save({
          ...state,
          pendingUi: {
            slotDir,
            treeSha256: slotDigest(slotDir),
            nativeVersion,
            ...(builtinBuildId ? { builtinBuildId } : {}),
            version: entry.version,
            minNativeVersion: entry.minNativeVersion,
            ...(entry.maxNativeVersion ? { maxNativeVersion: entry.maxNativeVersion } : {}),
            failures: 0,
          },
        });
      } catch (error) {
        fs.rmSync(slotDir, { recursive: true, force: true });
        throw error;
      }
      update.availableUi = null;
      update.status = 'ready-to-restart';
    });
  }

  function rollbackPending(reason) {
    if (current.activeKind !== 'pending') return false;
    clearTimeout(watchdog);
    const { pendingUi, ...rest } = state;
    save({ ...rest, lastRollbackReason: reason });
    current = resolveActiveUiRoot(selection);
    state = readStartupState();
    cachedPreviousUiKey = null;
    stableConfirmed = false;
    update.status = update.availableUi || update.nativeUpdate ? 'available' : 'idle';
    try { onUiRootChanged(); } catch (error) { logStartup('hot-update-watcher-error', error); }
    logStartup('hot-update-rollback', { reason, version: pendingUi.version });
    const window = getMainWindow();
    if (window && !window.isDestroyed?.()) {
      Promise.resolve(window.loadURL('prts://app/')).catch((error) => logStartup('hot-update-reload-failed', error));
    }
    publish();
    return true;
  }

  function rollbackActive(reason) {
    if (current.activeKind !== 'stable' || stableConfirmed || !state.activeUi) return false;
    if (safeFailureCount(state.activeUi) < ACTIVE_STARTUP_FAILURE_LIMIT) return false;
    const failedVersion = state.activeUi.version;
    const previousRoot = validSlot(state.previousUi, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion);
    const { activeUi, previousUi, ...rest } = state;
    if (previousRoot) {
      const restored = { ...previousUi, status: 'stable', failures: 1 };
      save({ ...rest, activeUi: restored, lastRollbackReason: reason });
      current = { uiRoot: previousRoot, activeKind: 'stable', uiVersion: restored.version, rolledBack: true };
    } else {
      save({ ...rest, lastRollbackReason: reason });
      current = { uiRoot: builtinDistDir, activeKind: 'builtin', uiVersion: nativeVersion, rolledBack: true };
    }
    stableConfirmed = false;
    update.status = state.pendingUi ? 'ready-to-restart' : (update.availableUi || update.nativeUpdate ? 'available' : 'idle');
    try { onUiRootChanged(); } catch (error) { logStartup('hot-update-watcher-error', error); }
    logStartup('hot-update-rollback', { reason, version: failedVersion, target: current.activeKind });
    const window = getMainWindow();
    if (window && !window.isDestroyed?.()) {
      Promise.resolve(window.loadURL('prts://app/')).catch((error) => logStartup('hot-update-reload-failed', error));
    }
    publish();
    return true;
  }

  if (current.activeKind === 'pending') {
    watchdog = setTimeout(() => rollbackPending('watchdog-timeout'), watchdogMs);
    watchdog.unref();
  }

  function confirmHealthy() {
    if (current.activeKind === 'pending' && state.pendingUi) {
      const { pendingUi, activeUi, previousUi, ...rest } = state;
      const next = { ...rest, activeUi: { ...pendingUi, status: 'stable', failures: 0 } };
      if (slotCandidate(activeUi, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion)) {
        next.previousUi = { ...activeUi, status: 'stable', failures: 0 };
      }
      save(next);
      clearTimeout(watchdog);
      current = { ...current, activeKind: 'stable' };
      stableConfirmed = true;
      const keep = new Set([pendingUi, next.previousUi].filter(Boolean)
        .map(({ slotDir }) => path.relative(slotsDir, path.resolve(slotsDir, slotDir)).split(path.sep)[0]));
      try {
        for (const entry of fs.readdirSync(slotsDir, { withFileTypes: true })) {
          const dir = path.join(slotsDir, entry.name);
          if (entry.isDirectory() && entry.name.startsWith('ui-') && !keep.has(entry.name)) fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch (error) {
        logStartup('hot-update-cleanup-failed', error);
      }
      return publish();
    }
    if (current.activeKind === 'stable' && state.activeUi) {
      stableConfirmed = true;
      if (safeFailureCount(state.activeUi) !== 0 || state.activeUi.status !== 'stable') {
        save({ ...state, activeUi: { ...state.activeUi, status: 'stable', failures: 0 } });
        return publish();
      }
    }
    return getPublicState();
  }

  function applyAndRestart() {
    if (current.activeKind !== 'pending' && validSlot(state.pendingUi, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion)) return relaunchApp();
  }

  function rollbackToPrevious() {
    if (current.activeKind === 'pending') return rollbackPending('manual-rollback-previous');
    const previousRoot = validSlot(state.previousUi, slotsDir, product.id, nativeVersion, builtinBuildId, builtinMinUiVersion);
    if (!previousRoot) return rollbackToBuiltin();
    const { pendingUi, activeUi, previousUi, ...rest } = state;
    const restored = { ...previousUi, status: 'stable', failures: 0 };
    save({ ...rest, activeUi: restored, lastRollbackReason: 'manual-rollback-previous' });
    clearTimeout(watchdog);
    lifetime.abort();
    stableConfirmed = false;
    current = { uiRoot: previousRoot, activeKind: 'stable', uiVersion: restored.version };
    update.status = update.availableUi || update.nativeUpdate ? 'available' : 'idle';
    publish();
    return relaunchApp();
  }

  function rollbackToBuiltin() {
    if (current.stateWriteFailed) return getPublicState();
    const { pendingUi, activeUi, previousUi, ...rest } = state;
    save({ ...rest, lastRollbackReason: 'manual-rollback' });
    clearTimeout(watchdog);
    lifetime.abort();
    stableConfirmed = false;
    current = { uiRoot: builtinDistDir, activeKind: 'builtin', uiVersion: nativeVersion };
    update.status = update.availableUi || update.nativeUpdate ? 'available' : 'idle';
    publish();
    return relaunchApp();
  }

  function openNativeDownload() {
    const url = update.nativeUpdate?.downloadUrl;
    if (url && allowed(url)) return openExternal(url);
  }

  let registeredIpcMain = null;
  let registeredIpcChannels = [];
  let cleanupStarted = false;
  function handleRendererGone({ reloadInProcess = false } = {}) {
    if (rollbackPending('renderer-gone') || rollbackActive('active-renderer-gone')) return true;
    if (!reloadInProcess || current.activeKind !== 'stable' || stableConfirmed || !state.activeUi) return false;
    if (rendererRetry) return true;
    const win = getMainWindow();
    if (!win || win.isDestroyed?.()) return false;
    const retryUi = current;
    rendererRetry = setTimeout(() => {
      rendererRetry = null;
      if (lifetime.signal.aborted || current !== retryUi || stableConfirmed || win.isDestroyed?.()) return;
      // 同进程不会再选槽；仅在真正重载时计一次，避免重复崩溃通知耗尽次数。
      save({ ...state, activeUi: { ...state.activeUi, failures: safeFailureCount(state.activeUi) + 1 } });
      Promise.resolve(win.loadURL('prts://app/')).catch(error => logStartup('hot-update-reload-failed', error));
    }, 250);
    return true;
  }
  function installHotUpdateIpc(ipcMain, isTrustedMainSender) {
    const handlers = {
      'hot-update-get': getPublicState,
      'hot-update-check': (options) => checkForUpdates({ manual: options?.manual === true }),
      'hot-update-download-ui': downloadAndStageUi,
      'hot-update-apply-restart': applyAndRestart,
      'hot-update-confirm-healthy': () => {
        const result = confirmHealthy();
        if (!cleanupStarted && app?.isPackaged) {
          cleanupStarted = true;
          void require('./portable-update.cjs').cleanupOldPortable({ product, userDataDir, nativeVersion, shell });
        }
        return result;
      },
      'hot-update-open-official': async channel => {
        if (channel === 'quark') await openExternal('https://pan.quark.cn/s/1a3556488849');
        else if (channel === 'github' || channel?.channel === 'github') {
          const version = channel === 'github' ? relay?.version ?? update.nativeUpdate?.version : channel.version;
          if (channel !== 'github' && (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))) return false;
          const tag = version && /^\d+\.\d+\.\d+$/.test(version) ? `tag/v${version}` : 'latest';
          return await openExternal(`https://github.com/Tenkinoko-Hen/prts-stronghold/releases/${tag}`) !== false;
        }
        else return false;
        return true;
      },
      'hot-update-rollback': rollbackToPrevious,
      'hot-update-open-native': openNativeDownload,
    };
    if (app && shell) Object.assign(handlers, {
      'hot-update-mirrorchyan-set-cdk': async (cdk) => {
        const mirror = await mirrorChyan.setCdk(cdk);
        if (mirror?.hasUpdate) {
          update.nativeUpdate = mergeNative(update.nativeUpdate, mirror);
          if (update.status === 'idle' || update.status === 'up-to-date') update.status = 'available';
          publish();
        }
        return mirror;
      },
      'hot-update-native-relay': async () => {
        if (!inFlight && relay) await mirrorChyan.downloadRelay(relay);
        return getPublicState();
      },
      'hot-update-native-cancel': () => { mirrorChyan.cancel(); return getPublicState(); },
      'hot-update-mirrorchyan-download': async () => {
        if (!inFlight) await mirrorChyan.download();
      },
      'hot-update-mirrorchyan-install': async () => { if (!inFlight) await mirrorChyan.install(); },
      'hot-update-mirrorchyan-reveal': mirrorChyan.reveal,
      'hot-update-mirrorchyan-open-web': mirrorChyan.openWeb,
    });
    registeredIpcMain = ipcMain;
    registeredIpcChannels = Object.keys(handlers);
    for (const [channel, handler] of Object.entries(handlers)) {
      ipcMain.handle(channel, (event, arg) => {
        if (!isTrustedMainSender(event)) return undefined;
        if (channel.startsWith('hot-update-mirrorchyan-')) {
          const action = channel === 'hot-update-mirrorchyan-set-cdk' ? handler(arg) : handler();
          return action.then(getPublicState);
        }
        return channel === 'hot-update-check' || channel === 'hot-update-open-official' ? handler(arg) : handler();
      });
    }
  }

  function getActiveUiDir() {
    if (current.activeKind === 'builtin' || !current.uiRoot || current.uiRoot === builtinDistDir) {
      return null;
    }
    return current.uiRoot;
  }

  return {
    getUiRoot: () => current.uiRoot, getActiveUiDir, getPublicState, checkForUpdates, downloadAndStageUi,
    isDisabled: () => updatesDisabled,
    // checking 也会下载数据包；整包安装校验期间公开状态仍可为 ready。
    isDownloadActive: () => update.status === 'downloading' || downloadingData || mirrorChyan.isDownloadActive(),
    applyAndRestart, confirmHealthy, handleRendererGone, rollbackToPrevious, rollbackToBuiltin,
    openNativeDownload, installHotUpdateIpc,
    dispose() {
      clearTimeout(watchdog);
      clearTimeout(rendererRetry);
      lifetime.abort();
      mirrorChyan.cancel();
      if (registeredIpcMain && registeredIpcChannels.length > 0) {
        for (const ch of registeredIpcChannels) {
          try { registeredIpcMain.removeHandler?.(ch); } catch {}
        }
        registeredIpcChannels = [];
        registeredIpcMain = null;
      }
    },
  };
}

module.exports = {
  DEFAULT_MANIFEST_URL, ALLOWED_DOWNLOAD_HOSTS, MAX_PATCH_FILES, PENDING_STARTUP_FAILURE_LIMIT, ACTIVE_STARTUP_FAILURE_LIMIT,
  compareVersions, buildCanonicalSignPayload, verifyEd25519Payload, isAllowedUpdateUrl, crc32, readZipEntries,
  extractSafeZip, resolveActiveUiRoot, createHotUpdateManager,
};
