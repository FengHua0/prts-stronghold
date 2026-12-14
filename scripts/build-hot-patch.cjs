const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { deflateRawSync } = require('node:zlib');
const { parseArgs } = require('node:util');
const { publicKeyPem, keyId } = require('../electron/hot-update-pubkey.cjs');
const {
  buildCanonicalSignPayload, compareVersions, crc32, isAllowedUpdateUrl, verifyEd25519Payload, readZipEntries, MAX_PATCH_FILES,
} = require('../electron/hot-update.cjs');

function createZipBuffer(files) {
  if (files.length >= 0xffff) throw new Error('Too many ZIP entries');
  const local = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  for (const { name, data, compress = true } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    if (!nameBytes.length || nameBytes.length > 0xffff) throw new Error('Invalid ZIP filename length');
    const bytes = Buffer.from(data);
    const deflated = compress ? deflateRawSync(bytes) : bytes;
    const method = deflated.length < bytes.length ? 8 : 0;
    const body = method === 8 ? deflated : bytes;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += header.length + nameBytes.length + body.length;
    centralSize += entry.length + nameBytes.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

const STATIC_OVERLAY_EXCLUDED_DIRS = new Set([
  'assets/aistudio',
  'assets/avatars',
  'assets/battlefields',
  'assets/bgm',
  'assets/bonds',
  'assets/fonts',
  'assets/strategies',
]);

const BASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function buildDelta(files, deltaBase, product, fullSize) {
  const base = new Map();
  function index(name, bytes) { base.set(name, { path: name, size: bytes.length, sha256: digest(bytes) }); }
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name, file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file, name + '/');
      else if (entry.isFile()) index(name, fs.readFileSync(file));
      else throw new Error('Unsupported delta base entry: ' + name);
    }
  }
  if (fs.lstatSync(deltaBase).isDirectory()) walk(deltaBase, '');
  else for (const entry of readZipEntries(fs.readFileSync(deltaBase))) {
    if (!entry.directory) index(entry.parts.join('/'), entry.bytes);
  }
  const changed = [], reuseFiles = [];
  for (const file of files) {
    if (file.name.toLowerCase() === '__prts_delta_manifest__.json') throw new Error('Reserved delta manifest name');
    const prev = base.get(file.name);
    if (file.name !== 'index.html' && file.name !== 'product.json' && prev?.size === file.data.length && prev.sha256 === digest(file.data)) reuseFiles.push(prev);
    else changed.push(file);
  }
  if (!reuseFiles.length) return null;
  const metadata = Buffer.from(JSON.stringify({ schemaVersion: 1, product, reuseFiles }));
  if (changed.reduce((n, file) => n + file.data.length, metadata.length) > 30 * 1024 * 1024) return null;
  const zip = createZipBuffer([...changed, { name: '__prts_delta_manifest__.json', data: metadata }]);
  return zip.length < fullSize ? zip : null;
}

function buildHotPatch({
  product, platform = 'win', version, minNativeVersion, maxNativeVersion, notes = '', dist = 'dist',
  nativeVersions, patch, defaultNative, out = 'work/hot-patches', urlBase, mirrorUrlBase, deltaBase,
  key = 'work/secrets/hot-update-ed25519.pem', includeStaticDirs = false, includeAssets = [], allowLocalhost = false,
}) {
  if (!['stronghold', 'telemetry'].includes(product)) throw new Error('Expected --product stronghold or telemetry');
  if (!['win', 'android'].includes(platform)) throw new Error('Expected --platform win or android');
  let targets;
  if (nativeVersions !== undefined || patch !== undefined || defaultNative !== undefined) {
    if (!(typeof patch === 'string' || Number.isSafeInteger(patch)) || !/^(?:0|[1-9]\d*)$/.test(String(patch))) {
      throw new Error('Expected --patch to be a non-negative integer');
    }
    const versions = typeof nativeVersions === 'string' ? nativeVersions.split(',').map(v => v.trim()) : nativeVersions;
    if (!Array.isArray(versions) || !versions.length || !versions.every(v => typeof v === 'string' && BASE_VERSION.test(v))) {
      throw new Error('Expected --native-versions with X.Y.Z versions');
    }
    targets = [...new Set(versions)];
    if (targets.length > 32) throw new Error('Expected at most 32 distinct native versions');
    if (defaultNative !== undefined && !targets.includes(defaultNative)) throw new Error('--default-native must be in --native-versions');
  } else {
    compareVersions(version, version);
    compareVersions(minNativeVersion, maxNativeVersion ?? minNativeVersion);
    if (maxNativeVersion && compareVersions(maxNativeVersion, minNativeVersion) < 0) throw new Error('Maximum native version precedes minimum');
  }
  const productFile = path.join(dist, 'product.json');
  if (!fs.lstatSync(path.join(dist, 'index.html')).isFile() || !fs.lstatSync(productFile).isFile()
    || JSON.parse(fs.readFileSync(productFile, 'utf8'))?.id !== product) {
    throw new Error('Expected dist/index.html and matching dist/product.json');
  }

  const files = [];
  let totalSize = 0;
  const limit = 30 * 1024 * 1024;
  const included = new Set();
  function addFile(name, file) {
    if (included.has(name.toLowerCase())) throw new Error('Duplicate ZIP path: ' + name);
    totalSize += fs.statSync(file).size;
    if (totalSize > limit || files.length >= MAX_PATCH_FILES) throw new Error('UI patch exceeds extraction limits');
    files.push({ name, data: fs.readFileSync(file) });
    included.add(name.toLowerCase());
  }
  function addFiles(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        if (!includeStaticDirs && STATIC_OVERLAY_EXCLUDED_DIRS.has(name)) continue;
        addFiles(file, `${name}/`);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Unsupported dist entry: ${name}`);
      addFile(name, file);
    }
  }
  addFiles(dist);
  const requested = new Set();
  for (const asset of typeof includeAssets === 'string' ? includeAssets.split(',') : includeAssets) {
    const name = asset.trim().replaceAll('\\', '/');
    const parts = name.split('/');
    if (parts.some(part => !part || part === '.' || part.includes('..')
      || /[\x00-\x1f:<>"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
      throw new Error('Unsafe --include-assets path: ' + name);
    }
    const canonical = name.toLowerCase();
    if (requested.has(canonical)) throw new Error('Duplicate --include-assets path: ' + name);
    requested.add(canonical);
    let file = dist;
    for (const [index, part] of parts.entries()) {
      file = path.join(file, part);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) throw new Error('Missing --include-assets file: ' + name);
      if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
        throw new Error('Unsupported --include-assets entry: ' + name);
      }
    }
    if (!included.has(canonical)) addFile(name, file);
  }
  const zip = createZipBuffer(files);
  if (zip.length > limit) throw new Error('UI patch exceeds download limit');
  const suffix = targets ? `p${patch}` : version;
  const basename = `PRTS-HotUI-${product}${platform === 'android' ? '-android' : ''}-${suffix}`;
  const base = new URL(urlBase === undefined ? `https://api.arknightsprts.ggff.net/releases/${targets ? 'hot-' : 'v'}${suffix}` : urlBase);
  if (base.search || base.hash || !isAllowedUpdateUrl(base.href, { allowLocalhost })) throw new Error('Invalid --url-base');
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/${basename}.zip`;
  let mirrorUrls;
  if (mirrorUrlBase !== undefined && mirrorUrlBase !== null) {
    const rawBases = typeof mirrorUrlBase === 'string'
      ? mirrorUrlBase.split(',').map((item) => item.trim())
      : (Array.isArray(mirrorUrlBase) ? mirrorUrlBase.map((item) => (typeof item === 'string' ? item.trim() : '')) : null);
    if (!rawBases || rawBases.length === 0 || rawBases.length > 4) {
      throw new Error('Expected 1 to 4 --mirror-url-base values');
    }
    mirrorUrls = [...new Set(rawBases.map((entryBase) => {
      let parsed;
      try {
        parsed = new URL(entryBase);
      } catch {
        throw new Error('Invalid --mirror-url-base');
      }
      if (parsed.search || parsed.hash || !isAllowedUpdateUrl(parsed.href, { allowLocalhost })) {
        throw new Error('Invalid --mirror-url-base');
      }
      parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/${basename}.zip`;
      return parsed.href;
    }))];
  }
  const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
  const deltaZip = deltaBase ? buildDelta(files, deltaBase, product, zip.length) : null;
  const deltaSha256 = deltaZip && digest(deltaZip);
  const privateKey = crypto.createPrivateKey(fs.readFileSync(key));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 private key');
  function signUi(version, minNativeVersion, maxNativeVersion) {
    const ui = {
      kind: 'ui', product, version, minNativeVersion, ...(maxNativeVersion ? { maxNativeVersion } : {}),
      notes, url: base.href, sha256, size: zip.length,
    };
    const payload = buildCanonicalSignPayload(ui);
    const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
    if (!verifyEd25519Payload(payload, signature, publicKeyPem)) throw new Error('Signing key does not match packaged public key');
    let delta;
    if (deltaZip) {
      delta = { ...ui, kind: 'ui-delta', url: base.href.replace(/\.zip$/, '.delta.zip'),
        size: deltaZip.length, sha256: deltaSha256, keyId };
      if (mirrorUrls) delta.mirrorUrls = mirrorUrls.map(url => url.replace(/\.zip$/, '.delta.zip'));
      delta.signature = crypto.sign(null, Buffer.from(buildCanonicalSignPayload(delta)), privateKey).toString('base64');
    }
    return {
      ...ui,
      ...(delta && { delta }),
      ...(mirrorUrls ? { mirrorUrls } : {}),
      signature,
      keyId,
    };
  }

  const uiByNative = targets && Object.fromEntries(targets.map(nv => [nv, signUi(`${nv}-p${patch}`, nv, nv)]));
  const manifest = {
    schemaVersion: 1, product, platform, channel: 'stable', updatedAt: new Date().toISOString(),
    native: null, ui: uiByNative ? uiByNative[defaultNative] ?? null : signUi(version, minNativeVersion, maxNativeVersion),
    ...(uiByNative && { uiByNative }), data: null,
  };
  const zipPath = path.join(out, `${basename}.zip`);
  const manifestPath = path.join(out, `${basename}.manifest.json`);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(zipPath, zip);
  const deltaZipPath = deltaZip ? path.join(out, `${basename}.delta.zip`) : null;
  if (deltaZipPath) fs.writeFileSync(deltaZipPath, deltaZip);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { zipPath, deltaZipPath, manifestPath, manifest };
}

if (require.main === module) {
  try {
    const { values } = parseArgs({
      options: Object.fromEntries(['product', 'platform', 'version', 'min-native', 'max-native', 'native-versions',
        'patch', 'default-native', 'notes', 'dist', 'out', 'url-base', 'mirror-url-base', 'key', 'include-assets', 'delta-base']
        .map((flag) => [flag, { type: 'string' }])),
    });
    const result = buildHotPatch({
      ...values, minNativeVersion: values['min-native'], maxNativeVersion: values['max-native'],
      urlBase: values['url-base'], mirrorUrlBase: values['mirror-url-base'],
      nativeVersions: values['native-versions'], defaultNative: values['default-native'],
      includeAssets: values['include-assets'],
      deltaBase: values['delta-base'],
    });
    console.log(result.zipPath);
    console.log(result.manifestPath);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createZipBuffer, buildHotPatch };
