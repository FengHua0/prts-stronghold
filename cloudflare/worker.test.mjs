import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import zlib from 'node:zlib';
import worker, { CompanionRelayRoom } from './src/worker.mjs';
import { getClientIp, hashClientIp } from './src/cryptoAuth.mjs';
import { buildAliyunDirectMailRequest, sendActivityWinEmail } from './src/mailer.mjs';
import { canonicalizeStrategyId } from './src/metaRoutes.mjs';
import plazaPagesWorker from './src/plazaPagesWorker.mjs';
import {
  buildAfdianSign as buildWorkerAfdianSign,
  md5Hex,
  resetAfdianWebhookCooldownForTest,
  syncAfdianSponsorsFromOpenApi,
} from './src/afdianSync.mjs';
import {
  buildAfdianSign,
  fetchAllAfdianSponsors,
  hashAfdianUserId,
  parseBaselineSponsorsFromSource,
  pushSponsorSync,
} from './scripts/sync-sponsors.mjs';

const origin = 'https://api.arknightsprts.ggff.net';
const token = 'unit-test-token';
const repo = 'Tenkinoko-Hen/prts-stronghold';

function fixture() {
  const rows = new Map();
  const DB = {
    prepare(sql) {
      return {
        bind(product, platform, channel, manifestJson) {
          const key = `${product}/${platform}/${channel}`;
          return {
            async first() {
              assert.match(sql, /^SELECT manifest_json FROM releases /);
              return rows.get(key) ?? null;
            },
            async run() {
              assert.match(sql, /^INSERT INTO releases /);
              assert.match(sql, /ON CONFLICT\(product, platform, channel\) DO UPDATE/);
              rows.set(key, { manifest_json: manifestJson });
            },
          };
        },
      };
    },
  };
  const env = { DB, ADMIN_TOKEN: token, GITHUB_REPO: repo };
  const pending = [];
  const send = (url, options) => worker.fetch(new Request(new URL(url, origin), options), env, {
    waitUntil(promise) { pending.push(promise); },
  });
  return { env, send, rows, pending };
}

const empty = {
  schemaVersion: 1, product: 'stronghold', platform: 'win', channel: 'stable',
  updatedAt: null, native: null, ui: null, data: null,
};
const ui = {
  kind: 'ui', product: 'stronghold', version: '2.1.0-p1', minNativeVersion: '2.1.0',
  url: `https://cdn.arknightsprts.ggff.net/releases/v2.1.0-p1/app.zip`,
  size: 10, sha256: '0'.repeat(64), signature: Buffer.alloc(64).toString('base64'),
};

function put(manifest, bearer = token) {
  return { method: 'PUT', headers: { Authorization: `Bearer ${bearer}` }, body: JSON.stringify(manifest) };
}

test('GET /health reports the service status', async () => {
  const response = await fixture().send('/health');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'prts-stronghold-api', version: '1.2.0' });
});

test('manifest returns an empty typed target and rejects invalid selectors', async () => {
  const { send } = fixture();
  const response = await send('/v1/manifest.json?product=stronghold');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=120, stale-while-revalidate=60');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const bust = await send('/v1/manifest.json?product=stronghold&_t=123456');
  assert.equal(bust.status, 200);
  assert.equal(bust.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), empty);
  const other = await send('/v1/manifest.json?product=telemetry&platform=android&channel=beta');
  assert.deepEqual(await other.json(), { ...empty, product: 'telemetry', platform: 'android', channel: 'beta' });
  for (const query of ['', '?product=unknown', '?product=stronghold&platform=linux', '?product=stronghold&channel=other']) {
    assert.equal((await send(`/v1/manifest.json${query}`)).status, 400);
  }
});

test('admin rejects missing token, incorrect credentials and malformed manifests', async () => {
  const { env, send, rows } = fixture();
  const endpoint = '/v1/admin/manifest';
  assert.equal((await send(endpoint, { method: 'PUT' })).status, 401);
  assert.equal((await send(endpoint, put(empty, 'wrong'))).status, 401);
  assert.equal((await send(endpoint, put({ ...empty, schemaVersion: 2 }))).status, 400);
  assert.equal((await send(endpoint, put({ ...empty, ui: { ...ui, product: 'telemetry' } }))).status, 400);
  assert.equal((await send(endpoint, put({ ...empty, ui: { ...ui, url: 'https://example.com/app.zip' } }))).status, 400);
  assert.equal((await send(endpoint, { ...put(empty), body: 'not JSON' })).status, 400);
  delete env.ADMIN_TOKEN;
  assert.equal((await send(endpoint, put(empty))).status, 503);
  assert.equal(rows.size, 0);
});

test('authenticated publish upserts and returns a manifest scoped to product, platform and channel', async () => {
  const { send, rows } = fixture();
  const native = { version: '2.1.1', downloadUrl: `https://github.com/${repo}/releases/download/v2.1.1/app.exe` };
  const manifest = { ...empty, ui, native };
  const endpoint = '/v1/admin/manifest';
  const published = await send(endpoint, put(manifest));
  assert.equal(published.status, 200);
  const first = await published.json();
  assert.equal(first.ok, true);
  assert.ok(Number.isFinite(Date.parse(first.updatedAt)));
  const read = async (query) => (await send(`/v1/manifest.json?${query}`)).json();
  assert.deepEqual(await read('product=stronghold'), { ...manifest, updatedAt: first.updatedAt });
  assert.deepEqual(await read('product=telemetry'), { ...empty, product: 'telemetry' });
  assert.deepEqual(await read('product=stronghold&channel=beta'), { ...empty, channel: 'beta' });
  const next = { ...manifest, ui: { ...ui, version: '2.1.0-p2' } };
  assert.equal((await send(endpoint, put(next))).status, 200);
  assert.equal((await read('product=stronghold')).ui.version, '2.1.0-p2');
  assert.equal(rows.size, 1);
});

test('native release metadata round-trips unchanged with or without a platform-specific relay URL', async () => {
  const { send } = fixture();
  for (const [product, platform, version, filename, size, host] of [
    ['stronghold', 'win', '3.25.1', 'PRTS-Stronghold-Full-3.25.1-Win64.exe', 144030962, 'api.prts325.top'],
    ['telemetry', 'android', '3.25.0', 'PRTS-Stronghold-Lite-3.25.0-Android.apk', 42382901, 'cdn.prts325.top'],
  ]) {
    const path = `v${version}/${filename}`;
    const current = {
      product, version, size, sha256: 'aB'.repeat(32), notes: 'release notes',
      downloadUrl: `https://github.com/${repo}/releases/download/${path}`,
    };
    for (const native of [current, { ...current, size: 512 * 1024 * 1024, relayUrl: `https://${host}/releases/${path}` }]) {
      const published = await send('/v1/admin/manifest', put({ ...empty, product, platform, native }));
      assert.equal(published.status, 200);
      const response = await send(`/v1/manifest.json?product=${product}&platform=${platform}`);
      assert.deepEqual((await response.json()).native, native);
    }
  }
});

test('admin rejects invalid native size, digest and relay targets before persisting', async () => {
  const { send, rows } = fixture();
  const base = { version: '2.1.1', downloadUrl: `https://github.com/${repo}/releases/download/v2.1.1/app.exe` };
  const relay = 'https://api.prts325.top/releases/v2.1.1/app.exe';
  for (const fields of [
    ...[0, -1, 1.5, 512 * 1024 * 1024 + 1, Number.MAX_SAFE_INTEGER + 1, '42', null].map(size => ({ size })),
    ...['a'.repeat(63), 'f'.repeat(65), 'g'.repeat(64), 'a'.repeat(64) + '\n', 123, null].map(sha256 => ({ sha256 })),
    ...[
      null, 123, 'invalid', 'https://evil.example/releases/v2.1.1/app.exe', relay.replace('https:', 'http:'),
      relay.replace('api.', 'name@api.'), relay.replace('.top/', '.top:8080/'), relay.replace('.top/', '.top.evil.example/'),
      relay.replace('api.prts325.top', 'github.com'), relay.replace('releases', 'other'), relay.replace('v2.1.1', 'a/../b'),
      relay.replace('app.exe', 'a%2Fb.exe'), `${relay}?token=test`, `${relay}#fragment`, `${relay}.zip`, `${relay}.apk`,
    ].map(relayUrl => ({ relayUrl })),
    { product: 'telemetry' }, { downloadUrl: 'https://evil.example/app.exe' },
  ]) {
    const response = await send('/v1/admin/manifest', put({ ...empty, native: { ...base, ...fields } }));
    assert.equal(response.status, 400, JSON.stringify(fields));
    assert.deepEqual(await response.json(), { error: 'invalid_manifest' });
  }
  const android = { ...base, downloadUrl: base.downloadUrl.replace('.exe', '.apk'), relayUrl: relay };
  assert.equal((await send('/v1/admin/manifest', put({ ...empty, platform: 'android', native: android }))).status, 400);
  assert.equal(rows.size, 0);
});

test('native-specific UI selection publishes only the public manifest and falls back to the default UI', async () => {
  const { send, rows } = fixture();
  const versions = ['2.2.0', '2.2.3', '2.4.0'];
  const uiByNative = Object.fromEntries(versions.map(nv => [nv, {
    ...ui, version: `${nv}-p1`, minNativeVersion: nv, maxNativeVersion: nv,
  }]));
  for (const fallback of [ui, null]) {
    const published = await send('/v1/admin/manifest', put({ ...empty, ui: fallback, uiByNative }));
    assert.equal(published.status, 200);
    const { updatedAt } = await published.json();
    for (const nv of [...versions, '2.1.0', 'toString', '']) {
      const response = await send(`/v1/manifest.json?product=stronghold${nv ? '&native=' + nv : ''}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=120, stale-while-revalidate=60');
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.deepEqual(await response.json(), { ...empty, updatedAt, ui: versions.includes(nv) ? uiByNative[nv] : fallback });
    }
  }
  const legacy = await send('/v1/admin/manifest', put({ ...empty, ui, uiByNative: null }));
  assert.equal(legacy.status, 200);
  const stored = JSON.parse(rows.get('stronghold/win/stable').manifest_json);
  assert.deepEqual(stored, { ...empty, ui, updatedAt: (await legacy.json()).updatedAt });
  assert.deepEqual(await (await send('/v1/manifest.json?product=stronghold&native=2.2.0')).json(), stored);
});

test('admin rejects invalid native dictionaries and entries before writing to D1', async () => {
  const { send, rows } = fixture();
  const invalid = [
    '2.2.0', [], {}, Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`2.2.${i}`, ui])),
    { '02.2.0': ui }, { '2.2.0-p1': ui }, { '2.2.0': null }, { '2.2.0': { ...ui, kind: 'data' } },
    { '2.2.0': { ...ui, product: 'telemetry' } }, { '2.2.0': { ...ui, url: 'https://example.org/app.zip' } },
    { '2.2.0': { ...ui, signature: 'invalid' } },
  ];
  for (const uiByNative of invalid) {
    const response = await send('/v1/admin/manifest', put({ ...empty, uiByNative }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_manifest' });
  }
  assert.equal(rows.size, 0);
});

test('release proxy follows a GitHub asset redirect and caches only successful files', async (t) => {
  const { send, pending } = fixture();
  const requests = [];
  const store = new Map();
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    match: async (request) => store.get(request.url)?.clone(),
    async put(request, response) { store.set(request.url, response); },
  } } });
  t.after(() => { delete globalThis.caches; });
  const release = '/releases/v2.1.0-p1/PRTS-HotUI-stronghold-2.1.0-p1.zip';
  const asset = 'https://release-assets.githubusercontent.com/asset?sig=test';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url);
    assert.deepEqual(options, { method: 'GET', redirect: 'manual' });
    if (url.endsWith('/missing.zip')) return new Response('missing', { status: 404 });
    if (url === asset) return new Response(new Uint8Array([80, 75, 3, 4]), { headers: { 'Content-Type': 'application/zip' } });
    assert.equal(url, `https://github.com/${repo}/releases/download/${release.slice('/releases/'.length)}`);
    return Response.redirect(asset, 302);
  });
  const first = await send(release);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Content-Type'), 'application/zip');
  assert.equal(first.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await first.arrayBuffer()), new Uint8Array([80, 75, 3, 4]));
  await Promise.all(pending);
  assert.equal(store.size, 1);
  assert.equal((await send(`${release}?ignored=1`)).status, 200);
  assert.equal(requests.length, 2);
  for (let attempt = 0; attempt < 2; attempt++) {
    const missing = await send('/releases/v2.1.0-p1/missing.zip');
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal(requests.length, 4);
  assert.equal(store.size, 1);
});

test('installer GET and HEAD stream only from GitHub without forwarding credentials, Range or cloning', async t => {
  const { env, send, pending } = fixture();
  env.PATCHES = { getWithMetadata: t.mock.fn() };
  const cache = { match: t.mock.fn(), put: t.mock.fn() };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  const clone = t.mock.method(Response.prototype, 'clone');
  const asset = 'https://release-assets.githubusercontent.com/asset?sig=test';
  const requests = [];
  let body;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options]);
    if (url !== asset) return Response.redirect(asset, 302);
    body = new Response('package').body;
    return new Response(body, { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Length': '7', ETag: '"release"',
      'Set-Cookie': 'test=value', 'Accept-Ranges': 'bytes', 'Location': asset,
    } });
  });
  for (const filename of ['app.exe', 'app.apk']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await send(`/releases/v1/${filename}?ignored=1`, {
        method, headers: { Range: 'bytes=1-', Authorization: 'Bearer test', Cookie: 'test=value' },
      });
      assert.deepEqual(requests.splice(0), [
        [`https://github.com/${repo}/releases/download/v1/${filename}`, { method, redirect: 'manual' }],
        [asset, { method, redirect: 'manual' }],
      ]);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('X-PRTS-Asset-Origin'), 'github-relay');
      assert.equal(response.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(response.headers.get('Content-Type'), 'application/octet-stream');
      assert.equal(response.headers.get('Content-Length'), '7');
      assert.equal(response.headers.get('ETag'), '"release"');
      for (const header of ['Set-Cookie', 'Accept-Ranges', 'Location']) assert.equal(response.headers.get(header), null);
      if (method === 'HEAD') assert.equal(response.body, null);
      else {
        assert.equal(response.body, body);
        assert.equal(await response.text(), 'package');
      }
    }
  }
  assert.equal(env.PATCHES.getWithMetadata.mock.callCount(), 0);
  assert.equal(cache.match.mock.callCount(), 0);
  assert.equal(cache.put.mock.callCount(), 0);
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(pending.length, 0);
});

test('oversized upstream assets bypass Cache API and non-200 replies are never immutable', async t => {
  const { send, pending } = fixture();
  const cache = { match: t.mock.fn(), put: t.mock.fn() };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  const clone = t.mock.method(Response.prototype, 'clone');
  t.mock.method(globalThis, 'fetch', async url => new Response('data', {
    status: Number(new URL(url).pathname.split('/').at(-2)),
    headers: { 'Content-Length': url.endsWith('.zip') ? String(24 * 1024 * 1024 + 1) : '4', 'Set-Cookie': 'test=value' },
  }));
  const large = await send('/releases/200/app.zip');
  assert.equal(large.status, 200);
  assert.equal(await large.text(), 'data');
  for (const [status, filename] of [[404, 'app.exe'], [500, 'app.apk'], [500, 'checksums.json'], [404, 'app.exe.sha256']]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await send(`/releases/${status}/${filename}`, { method });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(response.headers.get('X-PRTS-Asset-Origin'), 'github-relay');
      assert.equal(response.headers.get('Set-Cookie'), null);
      if (method === 'HEAD') assert.equal(response.body, null);
    }
  }
  assert.equal(cache.put.mock.callCount(), 0);
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(pending.length, 0);
});

test('release proxy follows at most five trusted redirects and rejects an untrusted hop', async t => {
  const { send } = fixture();
  let redirects;
  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    const next = redirects.shift();
    return next ? Response.redirect(next, 302) : new Response(null);
  });
  const hops = Array.from({ length: 6 }, (_, i) => `https://objects.githubusercontent.com/file-${i}`);
  for (const [chain, status, count] of [
    [hops.slice(0, 5), 200, 6], [hops, 502, 6], [[hops[0], 'https://evil.example/app.exe'], 502, 2],
    [['http://github.com/file'], 502, 1],
  ]) {
    redirects = [...chain];
    upstream.mock.resetCalls();
    const response = await send('/releases/v1/app.exe', { method: 'HEAD' });
    assert.equal(response.status, status);
    assert.equal(response.body, null);
    if (status === 502) assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(upstream.mock.callCount(), count);
  }
});

test('release proxy rejects traversal, encoded separators, illegal names and off-host redirects', async (t) => {
  const { send } = fixture();
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://example.com/file', 302));
  // Request URL normalization removes a standalone ".." segment before routing.
  assert.equal((await send('/releases/%2e%2e/app.zip')).status, 404);
  for (const path of [
    '/releases/v1/app..zip', '/releases/v..1/app.zip', '/releases/v1/..%2Fapp.exe',
    '/releases/v1/sub%2Ffile.zip', '/releases/v1/app%20copy.zip', '/releases/v1/app$.zip',
    '/releases/v1/app.zip/extra', `/releases/${'x'.repeat(65)}/app.zip`,
    '/releases/v1/app', '/releases/v1/app.exe.html', '/releases/v1/app.js', '/releases/v1/.apk',
  ]) {
    assert.equal((await send(path)).status, 400, path);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal((await send('/releases/v1/app.zip')).status, 502);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('admin KV release asset upload serves private patches without hitting GitHub', async (t) => {
  const { env, send, pending } = fixture();
  const kvStore = new Map();
  env.PATCHES = {
    async put(key, value, opts) {
      kvStore.set(key, { bytes: new Uint8Array(value), metadata: opts?.metadata });
    },
    async getWithMetadata(key) {
      const hit = kvStore.get(key);
      if (!hit) return { value: null, metadata: null };
      return { value: hit.bytes, metadata: hit.metadata };
    },
    async delete(key) {
      kvStore.delete(key);
    },
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('should not hit GitHub when served from KV');
  });
  const payload = new Uint8Array([80, 75, 3, 4, 9, 8, 7]);
  assert.equal((await send('/v1/admin/releases/hot-p2/app.zip', { method: 'PUT', body: payload })).status, 401);
  for (const file of ['app.exe', 'app.apk']) {
    const rejected = await send(`/v1/admin/releases/hot-p2/${file}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: payload,
    });
    assert.equal(rejected.status, 400);
  }
  assert.equal(kvStore.size, 0);
  const up = await send('/v1/admin/releases/hot-p2/app.zip', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
    body: payload,
  });
  assert.equal(up.status, 200);
  assert.deepEqual(await up.json(), { ok: true, key: 'hot-p2/app.zip', size: payload.byteLength });

  const cache = { match: t.mock.fn(), put: t.mock.fn(async () => {}) };
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: cache } });
  t.after(() => { delete globalThis.caches; });
  const head = await send('/releases/hot-p2/app.zip', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('Content-Length'), String(payload.byteLength));
  assert.equal(head.headers.get('X-PRTS-Asset-Origin'), 'kv');
  assert.equal(cache.put.mock.callCount(), 0);
  const down = await send('/releases/hot-p2/app.zip');
  assert.equal(down.status, 200);
  assert.equal(down.headers.get('X-PRTS-Asset-Origin'), 'kv');
  assert.equal(down.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await down.arrayBuffer()), payload);
  await Promise.all(pending);
  assert.equal(cache.put.mock.callCount(), 1);
  const [key, cached] = cache.put.mock.calls[0].arguments;
  assert.equal(key.url, `${origin}/releases/hot-p2/app.zip`);
  assert.deepEqual(new Uint8Array(await cached.arrayBuffer()), payload);
  assert.equal(fetchMock.mock.callCount(), 0);

  const del = await send('/v1/admin/releases/hot-p2/app.zip', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(del.status, 200);
  assert.equal(kvStore.size, 0);
});

function sqlitePlazaFixture(extraEnv = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

  const DB = {
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map(statement => ({ success: true, meta: statement.run() }));
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    prepare(sql) {
      const stmt = db.prepare(sql);
      const makeRunner = (args = []) => {
        const cleanArgs = args.map(a => (a === undefined ? null : a));
        return {
          async first() {
            const row = stmt.get(...cleanArgs);
            return row === undefined ? null : { ...row };
          },
          async all() {
            return { results: stmt.all(...cleanArgs).map(r => ({ ...r })), success: true };
          },
          run() {
            return stmt.run(...cleanArgs);
          },
        };
      };
      return {
        ...makeRunner([]),
        bind: (...args) => makeRunner(args),
      };
    },
  };

  const r2Map = new Map();
  const MEDIA = {
    async put(key, bytes, opts) {
      r2Map.set(key, { body: new Uint8Array(bytes), httpMetadata: opts?.httpMetadata ?? {} });
    },
    async get(key, opts) {
      const hit = r2Map.get(key);
      if (!hit) return null;
      if (opts?.range && typeof opts.range.offset === 'number') {
        const start = opts.range.offset;
        const end = opts.range.length ? start + opts.range.length : hit.body.byteLength;
        return { body: hit.body.slice(start, end), httpMetadata: hit.httpMetadata };
      }
      return { body: hit.body, httpMetadata: hit.httpMetadata };
    },
    async delete(key) {
      r2Map.delete(key);
    },
  };

  const env = {
    DB,
    MEDIA,
    ADMIN_TOKEN: token,
    GITHUB_REPO: repo,
    CODE_PEPPER: 'test-pepper',
    IP_SECRET: 'test-ip-secret',
    ALIYUN_DM_ACCESS_KEY_ID: 'LTAI_TEST_ID',
    ALIYUN_DM_ACCESS_KEY_SECRET: 'test_secret_key',
    ALIYUN_DM_ACCOUNT: 'noreply@arknightsprts.ggff.net',
    MAX_DAILY_UPLOADS: '10',
    MAX_DAILY_MEDIA_UPLOADS: '15',
    MAX_DAILY_EMAILS: '190',
    WARN_REPORT_THRESHOLD: '3',
    HIDE_REPORT_THRESHOLD: '10',
    ...extraEnv,
  };

  const send = (pathUrl, options = {}, ctx = { waitUntil() {} }) =>
    worker.fetch(new Request(new URL(pathUrl, origin), options), env, ctx);

  return { db, env, r2Map, send };
}

function makeValidLineup(overrides = {}) {
  return {
    id: 'workshop-test-1',
    schemaVersion: 1,
    seasonId: '2026-12-v2',
    title: '森蚺沙砾测试阵',
    category: '进阶公式',
    strategist: '森蚺',
    strategistNote: '二本找砾',
    summary: {
      build: '暴躁铁皮配合砾叠不屈',
      tempo: '二本循环，稳场后升本',
      gear: '红色注射器',
      referenceImageUrl: '',
    },
    alliances: [
      { name: '卡西米尔', count: 3, required: true },
      { name: '不屈', count: 2, required: false },
    ],
    stages: [
      {
        id: 'stage-1',
        name: '1·1-15回合',
        startRound: 1,
        endRound: 15,
        recommendedLevel: 2,
        stageNote: '稳住发育',
        gearNote: '红色注射器',
        units: [
          { opId: '砾', tier: 2, skill: 1, module: 'none', elite: 1, isCore: true, equips: ['红色注射器'], note: '' },
        ],
      },
    ],
    prepZone: [],
    rounds: Array.from({ length: 15 }, (_, i) => ({
      round: i + 1,
      level: i === 0 ? 1 : 2,
      instruction: `R${i + 1} 节奏运营`,
      isManual: i === 1,
    })),
    mapPositions: {
      'bf-01': [{
        formationId: 'formation-1',
        name: '阵型 1',
        condition: '',
        placements: [{ opId: '砾', x: 2, y: 1, dir: 'right', order: 1 }],
      }],
    },
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function postShareCode(send, lineup) {
  return send('/v1/share-codes', { method: 'POST', body: JSON.stringify({ lineup }) });
}

test('anonymous share codes round-trip content fields and discard private metadata and empty formations', async () => {
  const { send } = sqlitePlazaFixture();
  const lineup = makeValidLineup({
    coverOps: ['砾'], allianceRequirements: { '不屈': true },
    banPolicy: { strictCoreOnly: true, criticalOperators: ['砾'], coreCovenants: [] },
  });
  const { id, updatedAt, ...expected } = structuredClone(lineup);
  lineup.author = { nickname: 'private' };
  lineup.likeCount = 3;
  lineup.summary.referenceImageUrl = 'idb://private-image';
  lineup.summary.referenceImageSource = 'custom';
  const empty = { formationId: 'empty', name: '', condition: '', placements: [] };
  lineup.mapPositions['empty-map'] = [empty];
  lineup.mapPositions['bf-01'].push(empty);
  const created = await postShareCode(send, lineup);
  assert.equal(created.status, 201);
  const { code, shortCode, deduplicated } = await created.json();
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  assert.equal(shortCode, 'PRTS#' + code);
  assert.equal(deduplicated, false);
  const get = await send('/v1/share-codes/' + code.toLowerCase());
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('Cache-Control'), 'public, max-age=3600');
  const data = await get.json();
  assert.deepEqual(data.lineup, expected);
  assert.deepEqual(data, { ok: true, code, shortCode, seasonId: lineup.seasonId, title: lineup.title, lineup: expected, createdAt: data.createdAt });
  assert.ok(Number.isFinite(Date.parse(data.createdAt)));
});

test('identical content shares one code and one quota charge even for concurrent requests', async () => {
  const { send, db } = sqlitePlazaFixture();
  const lineup = makeValidLineup({ allianceRequirements: { a: true, b: false } });
  const other = { ...lineup, id: 'another-id', source: 'community', updatedAt: 'different', allianceRequirements: { b: false, a: true } };
  const responses = await Promise.all([postShareCode(send, lineup), postShareCode(send, other)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  const [a, b] = await Promise.all(responses.map(r => r.json()));
  assert.equal(a.code, b.code);
  assert.notEqual(a.deduplicated, b.deduplicated);
  assert.equal(db.prepare('SELECT SUM(count) AS n FROM rate_limits').get().n, 1);
  db.exec('UPDATE rate_limits SET count = 30');
  assert.equal((await postShareCode(send, other)).status, 200);
  assert.equal((await postShareCode(send, { ...other, title: '新内容' })).status, 429);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM share_codes').get().n, 1);
});

test('share code routes reject invalid lineups, oversized UTF-8 content, malformed and missing codes', async () => {
  const { send } = sqlitePlazaFixture();
  assert.equal((await postShareCode(send, {})).status, 400);
  const oversized = await postShareCode(send, makeValidLineup({ title: '砾'.repeat(11_000) }));
  assert.equal(oversized.status, 400);
  assert.deepEqual(await oversized.json(), { error: 'payload_too_large', message: '阵容数据过大，请改用离线导出' });
  assert.equal((await send('/v1/share-codes/bad!')).status, 400);
  const missing = await send('/v1/share-codes/ABCDEFGH');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'share_code_not_found', message: '未找到对应的阵容短分享码' });
});

test('Aliyun DirectMail RPC builds signed SingleSendMail request', async () => {
  const req = await buildAliyunDirectMailRequest({
    accessKeyId: 'testid',
    accessKeySecret: 'testsecret',
    accountName: 'noreply@arknightsprts.ggff.net',
    toAddress: 'doctor@qq.com',
    subject: '验证码',
    textBody: '123456',
    timestamp: '2026-12-01T12:00:00Z',
    signatureNonce: 'nonce-1',
  });
  assert.equal(req.url, 'https://dm.aliyuncs.com/');
  assert.equal(req.init.method, 'POST');
  const params = new URLSearchParams(req.init.body);
  assert.equal(params.get('Action'), 'SingleSendMail');
  assert.equal(params.get('SignatureMethod'), 'HMAC-SHA1');
  assert.ok((params.get('Signature') || '').length > 10);
});

test('Email auth flow: send-code, rate limits, register, login, profile update, reset password', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://dm.aliyuncs.com/');
    const body = new URLSearchParams(init.body);
    sentEmails.push({ to: body.get('ToAddress'), text: body.get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  // 1. Send code & extract 6-digit code
  const sendResp = await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'Doc1@qq.com', purpose: 'register' }),
  });
  assert.equal(sendResp.status, 200);
  const code1 = /\b(\d{6})\b/.exec(sentEmails[0].text)[1];

  // 2. Same email cooldown within 60s
  const coolResp = await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', purpose: 'register' }),
  });
  assert.equal(coolResp.status, 429);
  assert.equal((await coolResp.json()).error, 'code_cooldown');

  // 3. Reject blocked nickname
  const badNick = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', code: code1, password: 'Password123', nickname: '专业代练接单' }),
  });
  assert.equal(badNick.status, 400);

  // 4. Register cleanly
  const regResp = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', code: code1, password: 'Password123', nickname: 'PRTS博士' }),
  });
  assert.equal(regResp.status, 201);
  assert.equal(regResp.headers.get('Cache-Control'), 'private, no-store');
  const regData = await regResp.json();
  assert.ok(regData.token.startsWith('prts_s_'));
  assert.equal(regData.user.nickname, 'PRTS博士');

  // 5. Login with password & update nickname
  const loginResp = await send('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', password: 'Password123' }),
  });
  assert.equal(loginResp.status, 200);
  assert.equal(loginResp.headers.get('Cache-Control'), 'private, no-store');
  const { token: sessionToken } = await loginResp.json();

  const profResp = await send('/v1/auth/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify({ nickname: '博士一号' }),
  });
  assert.equal(profResp.status, 200);
  assert.equal((await profResp.json()).user.nickname, '博士一号');

  // 6. Reset password invalidates old sessions
  db.prepare('DELETE FROM email_codes').run();
  const resetCodeResp = await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', purpose: 'reset' }),
  });
  assert.equal(resetCodeResp.status, 200);
  const resetCode = /\b(\d{6})\b/.exec(sentEmails[1].text)[1];

  const resetResp = await send('/v1/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ email: 'doc1@qq.com', code: resetCode, password: 'NewPassword456' }),
  });
  assert.equal(resetResp.status, 200);
  assert.equal(resetResp.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await send('/v1/auth/me', { headers: { Authorization: `Bearer ${sessionToken}` } })).status, 401);
});

async function registerTestUser(send, db, email, nickname, sentEmails) {
  db.prepare('DELETE FROM email_codes WHERE email = ?').run(email.toLowerCase());
  await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email, purpose: 'register' }),
  });
  const code = /\b(\d{6})\b/.exec(sentEmails.at(-1).text)[1];
  const resp = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, code, password: 'Password123', nickname }),
  });
  return resp.json();
}

function activityFixture(t) {
  const { send, db, env } = sqlitePlazaFixture({ SUPER_ADMIN_EMAILS: 'host@example.com' });
  t.after(() => db.close());
  const authEmails = [];
  const notices = [];
  const waits = [];
  const mail = { fail: false };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://dm.aliyuncs.com/');
    const params = new URLSearchParams(init.body);
    const text = params.get('TextBody');
    if (params.get('Subject').includes('验证码')) authEmails.push({ text });
    else {
      notices.push({ to: params.get('ToAddress'), text, body: decodeURIComponent(init.body) });
      if (mail.hold) await mail.hold;
      if (mail.fail) throw new Error('test transport unavailable');
    }
    return Response.json({ EnvId: 'ok' });
  });
  const user = async name => {
    const ip = `192.0.2.${authEmails.length + 1}`;
    const register = (path, options) => send(path, { ...options, headers: { 'CF-Connecting-IP': ip } });
    const result = await registerTestUser(register, db, `${name}@example.com`, `博士${name}`, authEmails);
    assert.ok(result.token);
    return result;
  };
  const call = async (path, bearer, body, expected = 200) => {
    const res = await send(`/v1/${path}`, {
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    }, { waitUntil: task => waits.push(task) });
    const payload = await res.json();
    assert.ok([].concat(expected).includes(res.status), `${path}: ${res.status} ${payload.error || ''}`);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Vary'), 'Authorization');
    if (res.ok) assert.ok(Number.isFinite(Date.parse(payload.serverTime)));
    return payload;
  };
  const create = async (patch = {}, expected = 201, bearer = token) => (await call('admin/activities', bearer, {
    title: '测试活动', summary: '报名测试', rulesMd: '每人一次', prizeName: '测试奖品', prizeCount: 1,
    startsAt: '2020-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00+08:00', status: 'published', ...patch,
  }, expected)).id;
  const codes = (id, values) => call(`admin/activities/${id}/codes`, token, { codes: values });
  const enter = (id, u, expected = 201) => call(`activities/${id}/enter`, u.token, {}, expected);
  const me = u => call('activities/me', u.token);
  const close = id => {
    // 保持已有报名早于截止点，不依赖测试进程恰好跨过毫秒边界。
    db.prepare("UPDATE activity_entries SET created_at = '2021-01-01T00:00:00.000Z' WHERE activity_id = ?").run(id);
    db.prepare("UPDATE activities SET ends_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(id);
  };
  const draw = (id, expected = 200) => call(`admin/activities/${id}/draw`, token, {}, expected);
  const cron = () => worker.scheduled({ cron: '*/15 * * * *' }, env);
  return { db, env, send, user, call, create, codes, enter, me, close, draw, cron, notices, mail, waits };
}

test('activities: migration upgrades existing auth tables twice and matches clean schema', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const sql = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  db.exec(sql('./migrations/0002_plaza_auth_comments.sql'));
  const migration = sql('./migrations/0010_activity_center.sql');
  db.exec(migration);
  db.exec(migration);
  assert.ok(sql('./schema.sql').includes(migration));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => db.exec(`INSERT INTO activities
    (id,title,prize_name,prize_count,starts_at,ends_at,created_at,updated_at)
    VALUES ('test','title','prize',0,'2021','2022','2020','2020')`), /CHECK constraint/);
});

test('activities: draft, admin gates, deduplicated inventory and public projections', async t => {
  const { call, user, create, codes, draw } = activityFixture(t);
  const owner = await user('host');
  const visitor = await user('visitor');
  assert.deepEqual((await call('activities')).activities, []);
  await call('admin/activities', null, {}, 401);
  await create({}, 403, visitor.token);
  for (const invalid of [{ prizeCount: 0 }, { prizeCount: 1.2 }, { startsAt: '2100-01-01T00:00:00Z' },
    { registerBefore: 'not-time' }, { endsAt: '2027-02-30T00:00:00Z' }]) await create(invalid, 400);
  const id = await create({ status: 'draft', prizeCount: 2 }, 201, owner.token);
  assert.deepEqual((await call('activities')).activities, []);
  await call(`activities/${id}`, null, undefined, 404);
  await call(`admin/activities/${id}/codes`, visitor.token, { codes: ['private-test-1'] }, 403);
  await call(`admin/activities/${id}/draw`, visitor.token, {}, 403);
  await draw(id, 409);
  const imported = await codes(id, ['private-test-1', ' private-test-1 ']);
  assert.equal(imported.imported, 1);
  assert.equal(imported.available, 1);
  assert.doesNotMatch(JSON.stringify(imported), /private-test/);
  await call('admin/activities', token, { id, status: 'published' });
  assert.equal((await call('admin/activities', token)).activities[0].stockSufficient, false);
  await call('admin/activities', visitor.token, undefined, 403);
  const repeated = await codes(id, ['private-test-1', 'private-test-2']);
  assert.equal(repeated.imported, 1);
  assert.equal(repeated.available, 2);
  const list = await call('activities');
  const { activity } = await call(`activities/${id}`);
  assert.deepEqual(list.activities, [activity]);
  assert.equal('stockSufficient' in activity, false);
  assert.equal((await call(`activities/${id}`, owner.token)).activity.stockSufficient, true);
  assert.equal(activity.entryCount, 0);
  assert.equal(activity.endsAt, '2098-12-31T16:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(activity), /private-test|code|email|myStatus|userId|drawBatch|@/i);
  assert.equal((await call(`activities/${id}`, visitor.token)).activity.myStatus, null);
  await draw(id, 409);
});

test('activities: only explicit anonymous reads are cacheable; no personal joins, invalid identities fail closed', async t => {
  const { db, env, send, create, user, enter, call } = activityFixture(t);
  const id = await create();
  const player = await user('reader');
  await enter(id, player);
  const prepare = t.mock.method(env.DB, 'prepare');
  for (const path of ['/v1/activities', `/v1/activities/${id}`]) {
    const response = await send(`${path}?guest=1`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=120, s-maxage=300, stale-while-revalidate=600');
    assert.equal(response.headers.get('Vary'), 'Authorization');
    assert.doesNotMatch(await response.text(), /myStatus|joined|available|stockSufficient|enteredAt|emailStatus/);
  }
  for (const { arguments: [sql] } of prepare.mock.calls) {
    assert.doesNotMatch(sql, /LEFT JOIN activity_(entries|winners)|activity_reward_codes|sessions/i);
  }
  assert.equal((await call('activities?guest=1', player.token)).activities[0].joined, true);
  await call('activities');
  await call('activities?guest=0');
  const rejected = async (Authorization, status) => {
    const response = await send('/v1/activities?guest=1', { headers: { Authorization } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  };
  for (const auth of ['', ' ', 'Basic invalid', 'Bearer', 'Bearer invalid']) await rejected(auth, 401);
  db.exec("UPDATE users SET status = 'banned'");
  await rejected(`Bearer ${player.token}`, 403);
  db.exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00Z'");
  await rejected(`Bearer ${player.token}`, 401);
});

test('activities: closest deadline shrinks guest TTL; failed draws never enter the cache', async t => {
  const { db, create, send, close } = activityFixture(t);
  const id = await create();
  await create();
  const now = Date.parse('2090-01-01T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const get = () => send('/v1/activities?guest=1');
  for (const [ms, cache] of [
    [900000, 'public, max-age=120, s-maxage=300, stale-while-revalidate=600'],
    [450000, 'public, max-age=120, s-maxage=300, stale-while-revalidate=150'],
    [300000, 'public, max-age=120, s-maxage=300, stale-while-revalidate=0'],
    [299999, 'public, max-age=120, s-maxage=299, stale-while-revalidate=0'],
    [3000, 'public, max-age=3, s-maxage=3, stale-while-revalidate=0'],
    [2999, 'private, no-store'], [0, 'private, no-store'],
  ]) {
    db.prepare('UPDATE activities SET ends_at = ? WHERE id = ?').run(new Date(now + ms).toISOString(), id);
    assert.equal((await get()).headers.get('Cache-Control'), cache);
  }
  close(id);
  db.exec("CREATE TRIGGER abort_draw BEFORE UPDATE OF draw_batch_id ON activities BEGIN SELECT RAISE(ABORT,'stop'); END");
  t.mock.method(console, 'error', () => {});
  assert.equal((await get()).headers.get('Cache-Control'), 'private, no-store');
  db.exec('DROP TRIGGER abort_draw');
  const response = await get();
  const drawn = (await response.json()).activities.find(a => a.id === id);
  assert.equal(drawn.status, 'drawn');
  assert.deepEqual(drawn.winners, []);
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=120, s-maxage=300, stale-while-revalidate=600');
});

test('activities: zero stock signup, one scheduled round delivers 20 notices and masked results only', async t => {
  const { db, create, call, enter, user, codes, close, cron, notices, me } = activityFixture(t);
  const id = await create({ prizeCount: 20 });
  const admin = (await call(`admin/activities/${id}`, token)).activity;
  assert.equal(admin.available, 0);
  assert.equal(admin.stockSufficient, false);
  const players = [];
  for (let i = 0; i < 20; i++) {
    const player = await user(`draw${i}`);
    players.push(player);
    await enter(id, player);
  }
  db.prepare("UPDATE users SET nickname = '' WHERE id = ?").run(players[0].user.id);
  db.prepare("UPDATE users SET nickname = email WHERE id = ?").run(players[1].user.id);
  assert.equal((await codes(id, players.map((_, i) => `private-test-${i}`))).available, 20);
  close(id);
  await cron();
  assert.equal(notices.length, 20);
  assert.equal(new Set(notices.map(n => n.to)).size, 20);
  assert.ok(notices.every(n => !n.body.includes('private-test')));
  const { activity } = await call(`activities/${id}`);
  assert.equal(activity.status, 'drawn');
  assert.ok(Number.isFinite(Date.parse(activity.drawnAt)));
  assert.equal(activity.entryCount, 20);
  assert.equal(activity.winnerCount, 20);
  assert.equal(activity.winners.length, 20);
  assert.ok(activity.winners.includes('d***0') && activity.winners.includes('d***1'));
  assert.ok(activity.winners.every(name => /^(博|d)\*{3}\d$/.test(name)));
  assert.deepEqual((await call('activities')).activities, [activity]);
  assert.doesNotMatch(JSON.stringify(activity), /private-test|@|draw\d|user_id|rewardCode|email|nickname/i);
  const privateCodes = new Set();
  for (const player of players) {
    const { prizes, activities } = await me(player);
    assert.equal(activities[0].joined, true);
    assert.equal(prizes.length, 1);
    assert.equal(prizes[0].emailStatus, 'sent');
    privateCodes.add(prizes[0].code);
  }
  assert.equal(privateCodes.size, 20);
  await cron();
  assert.equal(notices.length, 20);
});

test('activities: the same code cannot be imported or assigned in two activities', async t => {
  const { db, create, codes, user, enter, close, draw } = activityFixture(t);
  const player = await user('unique');
  const first = await create();
  const second = await create();
  assert.equal((await codes(first, ['private-test-shared'])).imported, 1);
  const duplicate = await codes(second, [' private-test-shared ']);
  assert.equal(duplicate.imported, 0);
  assert.equal(duplicate.available, 0);
  for (const id of [first, second]) {
    await enter(id, player);
    close(id);
    assert.equal((await draw(id)).allocationFailed, id === first ? 0 : 1);
  }
  const bindings = db.prepare(`SELECT c.activity_id, w.activity_id AS winner_activity
    FROM activity_reward_codes c LEFT JOIN activity_winners w ON w.id = c.winner_id`).all();
  assert.deepEqual(bindings.map(r => [r.activity_id, r.winner_activity]), [[first, first]]);
});

test('activities: only guests without a bearer can use anonymous list and detail', async t => {
  const { db, create, call, user } = activityFixture(t);
  const id = await create();
  const player = await user('expired');
  db.exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00Z'");
  for (const path of ['activities', `activities/${id}`]) {
    await call(path);
    assert.equal((await call(path, player.token, undefined, 401)).error, 'unauthorized');
    assert.equal((await call(path, 'invalid', undefined, 401)).error, 'unauthorized');
  }
});

test('activities: verified legacy sessions, optional cutoff, exact deadline and concurrent entry', async t => {
  const { db, call, user, create, enter, me, close } = activityFixture(t);
  const player = await user('first');
  const other = await user('second');
  const id = await create();
  const created = db.prepare('SELECT created_at FROM users WHERE id = ?').get(player.user.id).created_at;
  db.exec('DELETE FROM email_codes');
  await call('activities/me', null, undefined, 401);
  await call(`activities/${id}/enter`, null, { email: player.user.email }, 401);
  await call(`activities/${id}/enter`, 'expired', { email: player.user.email }, 401);
  const next = await create({ startsAt: '2090-01-01T00:00:00Z' });
  assert.equal((await enter(next, player, 409)).error, 'activity_not_started');
  const limited = await create({ registerBefore: created });
  assert.equal((await enter(limited, player, 403)).error, 'registration_too_late');
  db.prepare("UPDATE users SET created_at = '2019-01-01T00:00:00.000Z' WHERE id = ?").run(other.user.id);
  await enter(limited, other);
  const replies = await Promise.all([1, 2, 3].map(() => call(`activities/${id}/enter`, player.token,
    { userId: other.user.id, email: other.user.email }, [200, 201])));
  assert.equal(replies.filter(r => !r.duplicate).length, 1);
  assert.equal((await enter(id, player, 200)).duplicate, true);
  assert.equal((await call(`activities/${id}`)).activity.entryCount, 1);
  assert.equal((await me(player)).activities[0].myStatus, 'entered');
  assert.equal((await call(`activities/${id}`, other.token)).activity.myStatus, null);
  close(id);
  assert.equal((await enter(id, other, 409)).error, 'activity_closed');
  assert.equal((await me(player)).activities[0].myStatus, 'allocation_failed');
  db.prepare("UPDATE users SET status = 'banned' WHERE id = ?").run(player.user.id);
  await enter(limited, player, 403);
  await call('activities/me', player.token, undefined, 403);
  db.prepare("UPDATE users SET email = ' ' WHERE id = ?").run(other.user.id);
  await call(`activities/${limited}/enter`, other.token, { email: player.user.email }, 403);
  db.exec("UPDATE sessions SET expires_at = '2000-01-01T00:00:00Z'");
  await call('activities/me', other.token, undefined, 401);
});

test('activities: concurrent first GETs finish one draw and return private results before mail completes', async t => {
  const { db, call, user, create, enter, codes, close, me, waits, mail, notices, cron } = activityFixture(t);
  const id = await create();
  const players = [await user('left'), await user('right')];
  for (const player of players) await enter(id, player);
  await codes(id, ['private-test-first', 'private-test-spare']);
  let release;
  mail.hold = new Promise(resolve => { release = resolve; });
  close(id);
  const [list, left, right, detail] = await Promise.all([
    call('activities', players[0].token), ...players.map(me), call(`activities/${id}`, players[1].token),
  ]);
  assert.equal(waits.length, 1);
  const personal = [left, right];
  assert.ok(personal.every(row => row.activities[0].status === 'drawn' && row.activities[0].joined));
  assert.deepEqual(list.activities, left.activities);
  assert.deepEqual(detail.activity, right.activities[0]);
  assert.deepEqual(personal.map(row => row.activities[0].myStatus).sort(), ['not_won', 'won']);
  const [prize] = personal.flatMap(row => row.prizes);
  assert.equal(prize.code, 'private-test-first');
  assert.equal(prize.emailStatus, 'pending');
  assert.equal(personal.find(row => row.activities[0].myStatus === 'not_won').prizes.length, 0);
  assert.doesNotMatch(JSON.stringify([list, detail]), /private-test/);
  release();
  await Promise.all(waits);
  await cron();
  assert.equal(notices.length, 1);
  const repeated = await Promise.all(players.map(me));
  assert.deepEqual(repeated.map(row => row.activities), personal.map(row => row.activities));
  assert.deepEqual(repeated.flatMap(row => row.prizes.map(p => [p.code, p.emailStatus])), [[prize.code, 'sent']]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activity_reward_codes WHERE winner_id IS NULL').get().n, 1);
  assert.equal(waits.length, 1);
});

test('activities: first list isolates broken draws, detail resumes the same batch and /me closes a fresh draw', async t => {
  const { db, call, user, create, enter, codes, close, me, waits, notices } = activityFixture(t);
  const player = await user('reader');
  const broken = await create({ title: '中断' });
  const normal = await create();
  const last = await create();
  for (const id of [broken, normal, last]) {
    await enter(id, player);
    await codes(id, [`private-test-${id}`]);
  }
  close(broken);
  close(normal);
  db.exec(`UPDATE activities SET ends_at = '2022-01-01T00:00:00Z' WHERE title = '中断';
    CREATE TRIGGER abort_code BEFORE UPDATE OF reward_status ON activity_winners
    WHEN OLD.activity_id = (SELECT id FROM activities WHERE title = '中断')
    BEGIN SELECT RAISE(ABORT, 'private-test-do-not-log'); END`);
  const log = t.mock.method(console, 'error', () => {});
  const { activities } = await call('activities');
  assert.equal(activities.find(a => a.id === broken).status, 'drawing');
  assert.equal(activities.find(a => a.id === normal).status, 'drawn');
  assert.equal(activities.find(a => a.id === last).status, 'published');
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [['[activity] draw failed:', broken]]);
  const batch = () => db.prepare('SELECT draw_batch_id FROM activities WHERE id = ?').get(broken).draw_batch_id;
  const original = batch();
  db.exec('DROP TRIGGER abort_code');
  const { activity } = await call(`activities/${broken}`);
  assert.equal(activity.status, 'drawn');
  assert.equal(batch(), original);
  close(last);
  const mine = await me(player);
  assert.ok(mine.activities.every(a => a.status === 'drawn' && a.myStatus === 'won'));
  assert.deepEqual(new Set(mine.prizes.map(p => p.code)), new Set([broken, normal, last].map(id => `private-test-${id}`)));
  await Promise.all(waits);
  assert.equal(notices.length, 3);
});

test('activities: cron closes empty draws, awards all eligible entrants and never exposes private codes', async t => {
  const { db, call, create, user, codes, enter, close, draw, me, cron, notices } = activityFixture(t);
  const empty = await create();
  close(empty);
  const id = await create({ prizeCount: 4 });
  const players = [await user('alice'), await user('bob'), await user('banned')];
  for (const player of players) await enter(id, player);
  db.prepare("UPDATE users SET status = 'banned' WHERE id = ?").run(players[2].user.id);
  await codes(id, ['private-test-A', 'private-test-B', 'private-test-C']);
  close(id);
  await cron();
  assert.equal(db.prepare("SELECT count(*) AS n FROM activities WHERE status = 'completed'").get().n, 2);
  assert.equal((await draw(empty)).winnerCount, 0);
  assert.equal((await draw(id)).winnerCount, 2);
  const [a, b] = await Promise.all(players.slice(0, 2).map(me));
  assert.equal(a.activities.length, 1);
  assert.equal(a.activities[0].myStatus, 'won');
  assert.equal(a.prizes[0].rewardStatus, 'assigned');
  assert.equal(a.prizes[0].emailStatus, 'sent');
  assert.ok(a.prizes[0].emailSentAt);
  assert.deepEqual(new Set([a.prizes[0].code, b.prizes[0].code]), new Set(['private-test-A', 'private-test-B']));
  assert.ok(!JSON.stringify(a).includes(b.prizes[0].code));
  assert.equal(notices.length, 2);
  for (const notice of notices) {
    assert.match(notice.text, /测试活动.*测试奖品.*活动中心 → 我的奖品/);
    assert.doesNotMatch(notice.body, /private-test/);
  }
  for (const page of [await call('activities'), await call(`activities/${id}`), await call('activities', players[0].token)]) {
    assert.doesNotMatch(JSON.stringify(page), /private-test|emailStatus|rewardStatus|codeHash|@example|drawBatch/);
  }
  assert.equal((await call(`activities/${empty}`, players[0].token)).activity.myStatus, null);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('activities: simultaneous manual and scheduled draws persist one random set, one code and one notice per winner', async t => {
  const { db, user, codes, create, enter, draw, close, cron, me, notices } = activityFixture(t);
  const id = await create({ prizeCount: 2 });
  const players = [];
  for (const name of ['one', 'two', 'three', 'four']) {
    const player = await user(name);
    players.push(player);
    await enter(id, player);
  }
  await codes(id, ['private-test-A', 'private-test-B', 'private-test-C']);
  close(id);
  const [first, second] = await Promise.all([draw(id), draw(id), cron()]);
  assert.equal(first.drawBatchId, second.drawBatchId);
  assert.equal(first.winnerCount, 2);
  assert.equal(first.status, 'completed');
  const bindings = () => db.prepare(`SELECT w.user_id, w.draw_batch_id, c.id, w.email_attempts FROM activity_winners w
    JOIN activity_reward_codes c ON c.winner_id = w.id AND c.id = w.reward_code_id ORDER BY w.id`).all();
  const original = bindings();
  assert.equal(new Set(original.map(row => row.user_id)).size, 2);
  assert.equal(new Set(original.map(row => row.id)).size, 2);
  assert.ok(original.every(row => row.draw_batch_id === first.drawBatchId && row.email_attempts === 1));
  await draw(id);
  await cron();
  assert.deepEqual(bindings(), original);
  assert.equal(notices.length, 2);
  const personal = await Promise.all(players.map(me));
  assert.deepEqual(personal.map(a => a.activities[0].myStatus).sort(), ['not_won', 'not_won', 'won', 'won']);
  assert.ok(personal.filter(a => a.activities[0].myStatus === 'not_won').every(a => !a.prizes.length));
});

test('activities: SQL interruption rolls back lock or code assignment and resumes the exact persisted winners', async t => {
  const { db, user, codes, create, enter, draw, close, cron, notices } = activityFixture(t);
  const log = t.mock.method(console, 'error', () => {});
  const id = await create({ prizeCount: 2 });
  for (const name of ['first', 'second', 'third']) await enter(id, await user(name));
  await codes(id, ['private-test-A', 'private-test-B']);
  close(id);
  db.exec(`CREATE TRIGGER interrupt_winners BEFORE INSERT ON activity_winners
    WHEN EXISTS (SELECT 1 FROM activity_winners)
    BEGIN SELECT RAISE(ABORT, 'private-test-A'); END`);
  await draw(id, 500);
  assert.equal(db.prepare('SELECT draw_batch_id FROM activities').get().draw_batch_id, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activity_winners').get().n, 0);
  db.exec(`DROP TRIGGER interrupt_winners;
    CREATE TRIGGER interrupt_allocation BEFORE UPDATE OF reward_status ON activity_winners
    BEGIN SELECT RAISE(ABORT, 'private-test-B'); END`);
  await draw(id, 500);
  assert.equal(db.prepare('SELECT status FROM activities').get().status, 'drawing');
  const winners = () => db.prepare('SELECT id, draw_batch_id, user_id FROM activity_winners ORDER BY id').all();
  const original = winners();
  assert.equal(original.length, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activity_reward_codes WHERE winner_id IS NOT NULL').get().n, 0);
  assert.equal(notices.length, 0);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(c => c.arguments)), /private-test/);
  db.exec('DROP TRIGGER interrupt_allocation');
  await cron();
  assert.deepEqual(winners(), original);
  assert.equal(db.prepare("SELECT count(*) AS n FROM activity_winners WHERE reward_status = 'assigned'").get().n, 2);
  assert.equal(notices.length, 2);
  // 已完成分码但在通知时中断：仅续发待发送的一项。
  db.exec(`UPDATE activity_winners SET email_status = 'pending', updated_at = '2020-01-01T00:00:00Z'
    WHERE id = (SELECT min(id) FROM activity_winners)`);
  await cron();
  assert.equal(notices.length, 3);
  assert.deepEqual(winners(), original);
});

test('activities: cron isolates a failed first draw and delivers both old and new pending notices', async t => {
  const { db, create, user, enter, codes, draw, close, cron, notices, call } = activityFixture(t);
  const player = await user('isolation');
  const previous = await create({ title: '之前' });
  const broken = await create({ title: '中止' });
  const next = await create({ title: '之后' });
  for (const id of [previous, broken, next]) {
    await enter(id, player);
    await codes(id, [`private-test-${id}`]);
    close(id);
  }
  await draw(previous);
  notices.length = 0;
  db.exec(`UPDATE activity_winners SET email_status = 'pending', updated_at = '2020-01-01T00:00:00Z';
    UPDATE activities SET ends_at = '2022-01-01T00:00:00Z' WHERE title = '中止';
    CREATE TRIGGER abort_first BEFORE UPDATE OF draw_batch_id ON activities WHEN OLD.title = '中止'
    BEGIN SELECT RAISE(ABORT, 'private-test-do-not-log'); END`);
  const log = t.mock.method(console, 'error', () => {});
  await cron();
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [['[cron] activity draw failed:', broken]]);
  assert.equal((await call(`activities/${broken}`)).activity.status, 'published');
  assert.equal((await call(`activities/${next}`)).activity.status, 'drawn');
  assert.equal(notices.length, 2);
  assert.match(notices[0].text, /之前/);
  assert.match(notices[1].text, /之后/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM activity_winners WHERE email_status = 'sent'").get().n, 2);
});

test('activities: shortages keep the winner, no resend until assigned, replenishment never reallocates a bound code', async t => {
  const { db, user, call, create, codes, enter, close, draw, me, notices } = activityFixture(t);
  const id = await create({ prizeCount: 2 });
  const players = [await user('left'), await user('right')];
  for (const player of players) await enter(id, player);
  await codes(id, ['private-test-A']);
  close(id);
  const first = await draw(id);
  assert.equal(first.status, 'completed');
  assert.equal(first.allocationFailed, 1);
  assert.equal(notices.length, 1);
  const unassigned = db.prepare("SELECT * FROM activity_winners WHERE reward_status = 'allocation_failed'").get();
  const failed = players.find(p => p.user.id === unassigned.user_id);
  const winner = players.find(p => p !== failed);
  const state = await me(failed);
  assert.equal(state.activities[0].myStatus, 'allocation_failed');
  assert.equal(state.prizes[0].code, null);
  assert.equal(state.prizes[0].emailStatus, 'pending');
  assert.equal(unassigned.email_attempts, 0);
  await call(`activities/${id}/resend-email`, failed.token, {}, 403);
  assert.equal((await codes(id, ['private-test-A', 'private-test-B'])).imported, 1);
  const second = await draw(id);
  assert.equal(second.drawBatchId, first.drawBatchId);
  assert.equal(second.allocationFailed, 0);
  assert.equal((await me(failed)).prizes[0].code, 'private-test-B');
  assert.equal((await me(winner)).prizes[0].code, 'private-test-A');
  assert.equal(notices.length, 2);
});

test('activities: failed notice keeps prize private; owner retries only mail under an atomic cooldown', async t => {
  const { db, mail, call, user, create, codes, enter, close, draw, me, notices } = activityFixture(t);
  const player = await user('owner');
  const other = await user('stranger');
  const id = await create();
  await enter(id, player);
  await codes(id, ['private-test-A', 'private-test-B']);
  close(id);
  mail.fail = true;
  await draw(id);
  const prize = (await me(player)).prizes[0];
  assert.equal(prize.code, 'private-test-A');
  assert.equal(prize.emailStatus, 'failed');
  assert.equal(prize.rewardStatus, 'assigned');
  assert.equal(db.prepare('SELECT email_last_error FROM activity_winners').get().email_last_error, 'mail_failed');
  assert.deepEqual((await call(`activities/me?userId=${player.user.id}`, other.token)).prizes, []);
  assert.deepEqual((await me(other)).activities, []);
  const path = `activities/${id}/resend-email`;
  await call(path, other.token, { userId: player.user.id, email: player.user.email }, 403);
  await call(path, player.token, {}, 429);
  await draw(id);
  assert.equal(notices.length, 1);
  mail.fail = false;
  db.exec("UPDATE activity_winners SET updated_at = '2020-01-01T00:00:00Z'");
  const retries = await Promise.all([1, 2].map(() => call(path, player.token, { email: other.user.email }, [200, 429])));
  assert.equal(retries.filter(r => r.emailStatus === 'sent').length, 1);
  assert.equal(retries.filter(r => r.error === 'email_cooldown').length, 1);
  assert.equal(notices.length, 2);
  assert.equal(notices[1].to, player.user.email);
  assert.equal((await me(player)).prizes[0].code, prize.code);
  assert.equal(db.prepare('SELECT count(*) AS n FROM activity_reward_codes WHERE winner_id IS NULL').get().n, 1);
  assert.equal(db.prepare('SELECT email_attempts FROM activity_winners').get().email_attempts, 2);

  // 另一页面还显示失败，超过冷却期后再次提交，不得重新发信或覆盖 sent。
  mail.fail = true;
  db.exec("UPDATE activity_winners SET updated_at = '2020-01-01T00:00:00Z'");
  const sent = await call(path, player.token, {});
  assert.equal(sent.ok, true);
  assert.equal(sent.emailStatus, 'sent');
  assert.equal(notices.length, 2);
  assert.equal(db.prepare('SELECT email_status FROM activity_winners').get().email_status, 'sent');
  assert.equal(db.prepare('SELECT email_attempts FROM activity_winners').get().email_attempts, 2);
  db.exec("UPDATE activity_winners SET email_status = 'pending'");
  await call(path, player.token, {}, 429);
  assert.equal(notices.length, 2);
});

for (const [daily, total] of [[1, 1], [1, 5], [5, 1]]) {
  test(`activities: interleaved verification and prize notification share one slot (${daily}/${total})`, async t => {
    const { db, env, send } = sqlitePlazaFixture({ MAX_DAILY_EMAILS: String(daily), MAX_TOTAL_FREE_EMAILS: String(total) });
    t.after(() => db.close());
    const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({ EnvId: 'ok' }));
    // 刻意在原先验证码「读额度」和「计数」之间发起通知，仍使用真实 SQL 和发信入口。
    const prepare = env.DB.prepare.bind(env.DB);
    let notice;
    t.mock.method(env.DB, 'prepare', sql => {
      if (sql.startsWith('INSERT INTO email_codes')) {
        notice = sendActivityWinEmail(env, { to: 'winner@example.com', activityTitle: '活动', prizeName: '奖品' });
      }
      return prepare(sql);
    });
    const response = await send('/v1/auth/email/send-code', {
      method: 'POST', body: JSON.stringify({ email: 'verify@example.com', purpose: 'register' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await notice, { ok: false, status: 429, error: 'mail_quota' });
    assert.equal(transport.mock.callCount(), 1);
    assert.deepEqual(db.prepare('SELECT actor_id, count FROM rate_limits ORDER BY actor_id').all().map(r => [r.actor_id, r.count]),
      [['__global_email__', 1], ['__global_email_total__', 1]]);
  });
}

test('activities: Beijing daily and cumulative mail fuses share auth quotas and stop before network', async t => {
  const { db, env, user, create, codes, enter, close, draw, notices } = activityFixture(t);
  const player = await user('quota');
  for (const key of ['MAX_TOTAL_FREE_EMAILS', 'MAX_DAILY_EMAILS']) {
    env[key] = '1';
    const id = await create();
    await enter(id, player);
    await codes(id, [`private-test-${key}`]);
    close(id);
    await draw(id);
    assert.equal(db.prepare('SELECT email_last_error FROM activity_winners WHERE activity_id = ?').get(id).email_last_error, 'mail_quota');
    env[key] = '100';
  }
  assert.equal(notices.length, 0);
  assert.deepEqual(db.prepare("SELECT count FROM rate_limits WHERE actor_id LIKE '__global_email%'").all().map(r => r.count), [1, 1]);
});

for (const [daily, total] of [[1, 1], [1, 5], [5, 1]]) {
  test(`email: concurrent verification requests reserve only one remaining slot (${daily}/${total})`, async t => {
    const { db, send } = sqlitePlazaFixture({ MAX_DAILY_EMAILS: String(daily), MAX_TOTAL_FREE_EMAILS: String(total) });
    t.after(() => db.close());
    const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({ EnvId: 'ok' }));
    const responses = await Promise.all(['first', 'second'].map(name => send('/v1/auth/email/send-code', {
      method: 'POST', body: JSON.stringify({ email: `${name}@example.com`, purpose: 'register' }),
    })));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
    assert.equal((await responses.find(r => r.status === 429).json()).error, 'mail_quota');
    assert.equal(db.prepare('SELECT count(*) AS n FROM email_codes').get().n, 1);
    assert.equal(transport.mock.callCount(), 1);
    assert.deepEqual(db.prepare('SELECT actor_id, count FROM rate_limits ORDER BY actor_id').all().map(r => [r.actor_id, r.count]),
      [['__global_email__', 1], ['__global_email_total__', 1]]);
  });
}

test('announcements: 0011 upgrades the activity schema twice and matches the clean schema suffix', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const sql = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(sql('./migrations/0002_plaza_auth_comments.sql'));
  db.exec(sql('./migrations/0010_activity_center.sql'));
  const migration = sql('./migrations/0011_announcements.sql');
  db.exec(migration);
  db.exec(`INSERT INTO announcements (id, kind, title, created_at, updated_at) VALUES ('a','general','title','t','t')`);
  db.exec(migration);
  assert.ok(sql('./schema.sql').endsWith(migration));
  assert.equal(db.prepare('SELECT status FROM announcements').get().status, 'draft');
  assert.throws(() => db.exec('UPDATE announcements SET non_dismissible = 2'), /CHECK constraint/);
  assert.throws(() => db.exec("UPDATE announcements SET activity_id = 'missing'"), /FOREIGN KEY/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

function announcementFixture(t) {
  const { db, send, env } = sqlitePlazaFixture({ SUPER_ADMIN_EMAILS: 'host@example.com' });
  t.after(() => db.close());
  const authEmails = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://dm.aliyuncs.com/');
    authEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });
  const user = async name => {
    const result = await registerTestUser(send, db, `${name}@example.com`, `博士${name}`, authEmails);
    assert.ok(result.token);
    return result;
  };
  const call = async (method, path, bearer, body, expected = 200) => {
    const response = await send(`/v1/${path}`, {
      method, headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const payload = await response.json();
    assert.ok([].concat(expected).includes(response.status), `${method} ${path}: ${response.status} ${payload.error || ''}`);
    assert.equal(response.headers.get('Vary'), 'Authorization');
    const explicitGuest = new URL(`https://example.invalid/v1/${path}`).searchParams.get('guest') === '1';
    assert.equal(response.headers.get('Cache-Control'), method === 'GET' && !bearer && explicitGuest && response.status === 200
      ? 'public, max-age=120, s-maxage=300, stale-while-revalidate=600' : 'private, no-store');
    assert.equal(new Date(payload.serverTime).toISOString(), payload.serverTime);
    return payload;
  };
  const list = async (query = '', bearer) => (await call('GET', `announcements${query}`, bearer)).announcements;
  const create = async (patch = {}, expected = 201, bearer = token) => (await call('POST', 'admin/announcements', bearer,
    { kind: 'general', title: '公告', status: 'published', ...patch }, expected)).id;
  const edit = (id, body, expected) => call('PATCH', `admin/announcements/${id}`, token, body, expected);
  const mark = (bearer, path, body, expected) => call('POST', `announcements/${path}`, bearer, body, expected);
  return { db, env, send, user, call, list, create, edit, mark };
}

test('announcements: guest list is one public query without user state; session reads stay private', async t => {
  const { env, send, list, create, mark, user } = announcementFixture(t);
  const player = await user('reader');
  const id = await create({ kind: 'activity', actionUrl: 'https://example.org/draw' });
  await mark(player.token, `${id}/read`);
  const prepare = t.mock.method(env.DB, 'prepare');
  const [guest] = await list('?guest=1');
  assert.equal(guest.readAt, null);
  assert.equal(prepare.mock.callCount(), 1);
  assert.doesNotMatch(prepare.mock.calls[0].arguments[0], /announcement_user_states|activities/i);
  const [legacyGuest] = await list();
  assert.deepEqual(legacyGuest, guest);
  const [personal] = await list('', player.token);
  assert.ok(personal.readAt);
  assert.deepEqual({ ...personal, readAt: null }, guest);
  for (const Authorization of ['', 'Bearer', 'Basic invalid']) {
    const res = await send('/v1/announcements?guest=1', { headers: { Authorization } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Vary'), 'Authorization');
  }
});

test('announcements: public list filters both targets and expiry, orders pins and supports standalone activity links', async t => {
  const { db, env, list, call, create, edit } = announcementFixture(t);
  const prepare = t.mock.method(env.DB, 'prepare');
  assert.deepEqual(await list(), []);
  for (const query of ['?product=', '?product=invalid', '?platform=linux']) {
    await call('GET', `announcements${query}`, null, undefined, 400);
  }
  const draft = await create({ kind: 'activity', status: 'draft', pinned: true });
  const link = 'https://example.org/draw';
  await edit(draft, { actionUrl: link, actionLabel: '抽奖详情' });
  const publish = () => ({ id: draft, status: 'published' });
  await create({ expiresAt: '2020-01-01T00:00:00Z' });
  const win = await create({ targetProduct: 'stronghold', targetPlatform: 'win' });
  const mobile = await create({ targetProduct: 'telemetry', targetPlatform: 'android' });
  const web = await create({ targetProduct: 'plaza', targetPlatform: 'web' });
  db.prepare("UPDATE announcements SET published_at = '2024-01-01T00:00:00.000Z' WHERE id IN (?, ?)").run(win, mobile);
  assert.deepEqual((await list()).map(a => a.id), [web, ...[win, mobile].sort().reverse()]);
  await call('POST', 'admin/announcements', token, publish());
  await call('POST', 'admin/announcements', token, publish(), 404);
  db.prepare("UPDATE announcements SET published_at = '2021-01-01T00:00:00.000Z' WHERE id = ?").run(draft);
  const all = await list();
  assert.deepEqual(await list('?product=all&platform=all'), all);
  assert.deepEqual(all.map(a => a.id), [draft, web, ...[win, mobile].sort().reverse()]);
  assert.equal(all[0].pinned, true);
  assert.equal(all[0].readAt, null);
  assert.equal(all[0].kind, 'activity');
  assert.equal(all[0].activityId, null);
  assert.equal(all[0].actionUrl, link);
  assert.equal(all[0].actionLabel, '抽奖详情');
  assert.deepEqual((await list('?product=telemetry')).map(a => a.id), [draft, mobile]);
  assert.deepEqual((await list('?platform=win')).map(a => a.id), [draft, win]);
  assert.deepEqual((await list('?product=stronghold&platform=android')).map(a => a.id), [draft]);
  assert.deepEqual((await list('?product=plaza&platform=web')).map(a => a.id), [draft, web]);
  for (const { arguments: [sql] } of prepare.mock.calls) assert.doesNotMatch(sql, /\bactivities\b/i);
});

test('client activity announcements link to published draws and stay out of the plaza all/all feed', async t => {
  const { create, call, list, user } = announcementFixture(t);
  const player = await user('reader');
  const draft = await call('POST', 'admin/activities', token, {
    title: '测试活动', prizeName: '测试奖品', prizeCount: 20, startsAt: '2020-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z',
  }, 201);
  const link = { kind: 'activity', activityId: draft.id };
  await create(link, 400);
  await call('POST', 'admin/activities', token, { id: draft.id, status: 'published' });
  await create({ ...link, kind: 'general' }, 400);
  await create({ ...link, activityId: 'missing' }, 400);
  const normal = await create({ targetPlatform: 'win' });
  for (const targetPlatform of ['win', 'android']) await create({ ...link, targetPlatform });
  for (const bearer of [undefined, player.token]) {
    const guest = bearer ? '' : '&guest=1';
    const plaza = await list(`?product=all&platform=all${guest}`, bearer);
    assert.deepEqual(plaza.map(a => a.id), [normal]);
    for (const platform of ['win', 'android']) {
      const rows = await list(`?product=telemetry&platform=${platform}${guest}`, bearer);
      assert.deepEqual(rows.filter(a => a.kind === 'activity').map(a => [a.targetPlatform, a.activityId]), [[platform, draft.id]]);
    }
  }
});

test('announcements: invalid or expired Bearer never degrades to guest; banned users and non-admins cannot write', async t => {
  const { db, call, create, user, mark } = announcementFixture(t);
  const owner = await user('host');
  const visitor = await user('visitor');
  const id = await create({}, 201, owner.token);
  await call('POST', 'admin/announcements', null, {}, 401);
  await create({}, 403, visitor.token);
  await call('PATCH', `admin/announcements/${id}`, visitor.token, { pinned: true }, 403);
  await call('DELETE', `admin/announcements/${id}`, visitor.token, undefined, 403);
  await call('POST', 'admin/announcements/release', visitor.token, {}, 403);
  for (const path of [`${id}/read`, `${id}/delete`, 'read-all']) {
    await mark(null, path, undefined, 401);
    await mark('invalid', path, undefined, 401);
  }
  assert.equal((await call('GET', 'announcements', 'invalid', undefined, 401)).error, 'unauthorized');
  db.prepare("UPDATE users SET status = 'banned' WHERE id = ?").run(owner.user.id);
  assert.equal((await call('GET', 'announcements', owner.token, undefined, 403)).error, 'user_banned');
  await create({}, 403, owner.token);
  await mark(owner.token, `${id}/read`, undefined, 403);
  db.exec("UPDATE sessions SET expires_at = '2020-01-01T00:00:00Z'");
  assert.equal((await call('GET', 'announcements', visitor.token, undefined, 401)).error, 'unauthorized');
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcement_user_states').get().n, 0);
});

test('announcements: earliest read and delete survive retries; protected notices return even after personal deletion', async t => {
  const { db, user, create, edit, mark, list } = announcementFixture(t);
  const player = await user('reader');
  const other = await user('second');
  const id = await create();
  const read = () => mark(player.token, `${id}/read`);
  const remove = () => mark(player.token, `${id}/delete`);
  const stored = () => db.prepare(`SELECT read_at, deleted_at FROM announcement_user_states
    WHERE user_id = ? AND announcement_id = ?`).get(player.user.id, id);
  const first = await read();
  assert.equal(first.id, id);
  assert.equal(new Date(first.readAt).toISOString(), first.readAt);
  assert.equal(stored().read_at, first.readAt);
  assert.equal((await list('', player.token))[0].readAt, first.readAt);
  const deleted = await remove();
  assert.equal(deleted.id, id);
  assert.equal(new Date(deleted.deletedAt).toISOString(), deleted.deletedAt);
  assert.equal(stored().deleted_at, deleted.deletedAt);
  assert.equal((await read()).readAt, first.readAt);
  assert.equal((await remove()).deletedAt, deleted.deletedAt);
  assert.deepEqual({ ...stored() }, { read_at: first.readAt, deleted_at: deleted.deletedAt });
  assert.deepEqual(await list('', player.token), []);
  assert.equal((await list('', other.token))[0].readAt, null);
  assert.equal((await list())[0].readAt, null);
  await edit(id, { nonDismissible: true });
  const [restored] = await list('', player.token);
  assert.equal(restored.nonDismissible, true);
  assert.equal(restored.readAt, first.readAt);
  assert.equal((await mark(other.token, `${id}/delete`, undefined, 403)).error, 'non_dismissible');
  await mark(player.token, `${id}/delete`, undefined, 403);
  await mark(other.token, `${id}/read`);
  const unread = await create();
  const removed = await mark(player.token, `${unread}/delete`);
  assert.equal(db.prepare('SELECT read_at FROM announcement_user_states WHERE announcement_id = ?').get(unread).read_at,
    removed.deletedAt);
  for (const hidden of ['missing', await create({ status: 'draft' }), await create({ expiresAt: '2020-01-01T00:00:00Z' })]) {
    for (const action of ['read', 'delete']) await mark(player.token, `${hidden}/${action}`, undefined, 404);
  }
});

test('announcements: atomic read-all counts new visible reads only, bounds ids and rejects malformed bodies', async t => {
  const { db, user, create, mark, list } = announcementFixture(t);
  const player = await user('batch');
  const batch = (body, expected) => mark(player.token, 'read-all', body, expected);
  const a = await create();
  const b = await create({ nonDismissible: true });
  const c = await create();
  const deleted = await create();
  await mark(player.token, `${deleted}/delete`);
  db.prepare('UPDATE announcement_user_states SET read_at = NULL WHERE announcement_id = ?').run(deleted);
  const draft = await create({ status: 'draft' });
  const expired = await create({ expiresAt: '2020-01-01T00:00:00Z' });
  for (const bad of ['{', null, [], { id: a }, { ids: null }, { ids: [42] }, { ids: Array(101).fill(a) }]) {
    await batch(bad, 400);
  }
  assert.equal((await batch({ ids: [] })).count, 0);
  assert.equal((await batch({ ids: [a, a, 'missing', draft, expired, deleted] })).count, 1);
  const before = (await list('', player.token)).find(row => row.id === a).readAt;
  assert.ok(before);
  assert.equal((await batch({ ids: Array(100).fill(b) })).count, 1);
  assert.equal((await batch()).count, 1);
  assert.equal((await batch({})).count, 0);
  const rows = await list('', player.token);
  assert.ok(rows.find(row => row.id === c).readAt);
  assert.equal(rows.find(row => row.id === a).readAt, before);
  assert.equal(db.prepare('SELECT read_at FROM announcement_user_states WHERE announcement_id = ?').get(deleted).read_at, null);
  const fresh = await create();
  await create();
  db.exec(`CREATE TRIGGER abort_bulk BEFORE INSERT ON announcement_user_states
    WHEN (SELECT count(*) FROM announcement_user_states) > 4 BEGIN SELECT RAISE(ABORT, 'stop'); END`);
  await batch({}, 500);
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcement_user_states').get().n, 4);
  db.exec('DROP TRIGGER abort_bulk');
  assert.equal((await batch({})).count, 2);
  assert.ok((await list('', player.token)).find(row => row.id === fresh).readAt);
});

test('announcements: generic creation and legacy draft publication cannot bypass the release gate', async t => {
  const { db, call, list, create, edit } = announcementFixture(t);
  for (const status of ['published', 'draft']) {
    await create({ kind: 'update', status, releaseKey: 'stronghold:win:3.25.0:native' }, 400);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcements').get().n, 0);
  db.exec(`INSERT INTO announcements (id, kind, title, created_at, updated_at)
    VALUES ('legacy', 'update', '旧草稿', 't', 't')`);
  await call('POST', 'admin/announcements', token, { id: 'legacy', status: 'published' }, 400);
  await edit('legacy', { status: 'published' }, 400);
  assert.equal(db.prepare('SELECT status FROM announcements').get().status, 'draft');
  assert.deepEqual(await list(), []);
});

test('announcements: explicit stable releases deduplicate under contention, manifest puts never announce', async t => {
  const { db, send, call, list, edit } = announcementFixture(t);
  const version = '3.25.0';
  const binary = { version, downloadUrl: `https://github.com/${repo}/releases/download/v${version}/app.exe` };
  const patch = { ...ui, version: `${version}-p4`, minNativeVersion: version };
  const publish = async fields => {
    const response = await send('/v1/admin/manifest', put({ ...empty, native: binary, ...fields }));
    assert.equal(response.status, 200);
  };
  const release = (fields, expected) => call('POST', 'admin/announcements/release', token,
    { product: 'stronghold', platform: 'win', nativeVersion: version, ...fields }, expected);
  await release({}, 400);
  await publish({ channel: 'beta', ui: patch });
  await release({}, 400);
  await publish({ native: null, ui: patch });
  await release({ patchVersion: patch.version }, 400);
  await publish({ ui });
  await release({ patchVersion: ui.version }, 400);
  await release({ patchVersion: patch.version }, 400);
  await publish({ ui: patch });
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcements').get().n, 0);
  for (const invalid of [{ channel: 'beta' }, { channel: 'gray' }, { channel: null }, { nativeVersion: '3.25' },
    { nativeVersion: '3.25.0-test' }, { nativeVersion: ['3.25.0'] }, { patchVersion: '3.25.0' },
    { patchVersion: '3.25.0-p1-test' }, { product: 'plaza' }, { platform: 'web' }, { actionUrl: 'javascript:alert(1)' },
    { product: 'telemetry' }, { platform: 'android' }, { nativeVersion: '3.26.0' }, { product: 'all' }, { platform: 'all' }]) {
    await release(invalid, 400);
  }
  assert.deepEqual(await list(), []);
  const native = await release({}, 201);
  assert.equal(native.deduplicated, false);
  assert.equal(native.releaseKey, 'stronghold:win:3.25.0:native');
  await edit(native.id, { title: '正式更新' });
  const retry = await release({ channel: 'stable', title: '重试' }, 200);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.id, native.id);
  assert.equal((await list())[0].title, '正式更新');
  const concurrent = await Promise.all([1, 2, 3].map(() => release({ patchVersion: '3.25.0-p4' }, [200, 201])));
  assert.equal(new Set(concurrent.map(row => row.id)).size, 1);
  assert.equal(concurrent.filter(row => !row.deduplicated).length, 1);
  assert.equal(concurrent[0].releaseKey, 'stronghold:win:3.25.0:3.25.0-p4');
  const next = { ...patch, version: `${version}-p5` };
  await publish({ ui: patch, uiByNative: { [version]: next } });
  await release({ patchVersion: patch.version }, 400);
  await release({ patchVersion: next.version }, 201);
  for (const change of [{ product: 'telemetry' }, { platform: 'android' }]) {
    await publish(change);
    await release(change, 201);
  }
  const all = { product: 'all', platform: 'all' };
  await release(all, 400);
  await publish({ product: 'telemetry', platform: 'android' });
  await release(all, 201);
  await release({ ...all, patchVersion: next.version }, 400);
  await publish({ native: { ...binary, version: '3.26.0' } });
  await release({ nativeVersion: '3.26.0' }, 201);
  await release(all, 400);
  await publish({});
  const rows = await list();
  assert.equal(rows.length, 7);
  assert.ok(rows.every(row => row.kind === 'update' && row.publishedAt));
  await call('DELETE', `admin/announcements/${native.id}`, token);
  await edit(native.id, { status: 'published' }, 400);
  assert.equal((await release({}, 200)).status, 'archived');
  assert.equal((await list()).length, 6);
});

test('announcements: content boundaries, HTTPS links, patch publication, draft deletion and retained history', async t => {
  const { db, call, create, edit, list, mark, user } = announcementFixture(t);
  const player = await user('history');
  const draft = await create({ status: 'draft' });
  const remove = (id, expected) => call('DELETE', `admin/announcements/${id}`, token, undefined, expected);
  const invalid = [{ title: ' ' }, { title: 'a'.repeat(121) }, { summary: 's'.repeat(501) },
    { bodyMd: 'b'.repeat(16001) }, { pinned: 2 }, { nonDismissible: 'false' }, { status: 'hidden' },
    { expiresAt: '2027-02-30T12:00:00Z' }, { expiresAt: '2027-01-01' }, { actionLabel: 'a'.repeat(41) },
    { actionUrl: 'javascript:alert(1)' }, { actionUrl: 'http://example.org' }, { actionUrl: 'https://' },
    { actionUrl: `https://example.org/${'x'.repeat(500)}` }];
  for (const fields of invalid) {
    await create(fields, 400);
    await edit(draft, fields, 400);
  }
  for (const fields of [{ kind: 'test' }, { targetProduct: 'invalid' }, { targetPlatform: 'test' }]) await create(fields, 400);
  await edit(draft, { releaseKey: 'not-a-release' }, 400);
  await edit('missing', { pinned: true }, 404);
  assert.equal((await remove(draft)).status, 'deleted');
  await remove(draft, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcements').get().n, 0);
  const id = await create({ kind: 'important', status: 'draft' });
  const fields = { title: '维护通知', summary: '摘要', bodyMd: '**正文**', actionUrl: 'https://example.org/notice',
    actionLabel: '查看', pinned: true, nonDismissible: false };
  await edit(id, { ...fields, status: 'published', expiresAt: '2099-01-01T00:00:00+08:00' });
  const [item] = await list();
  assert.deepEqual(item, { ...fields, id, kind: 'important', targetProduct: 'all', targetPlatform: 'all',
    activityId: null, readAt: null, expiresAt: '2098-12-31T16:00:00.000Z',
    publishedAt: item.publishedAt, createdAt: item.createdAt, updatedAt: item.updatedAt });
  assert.ok(item.publishedAt && item.createdAt && item.updatedAt);
  await edit(id, { expiresAt: null, actionUrl: null, actionLabel: null });
  assert.equal((await list())[0].actionUrl, null);
  await mark(player.token, `${id}/read`);
  assert.equal((await remove(id)).status, 'archived');
  assert.deepEqual(await list(), []);
  await mark(player.token, `${id}/read`, undefined, 404);
  await mark(player.token, `${id}/delete`, undefined, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM announcement_user_states').get().n, 1);
  assert.equal(db.prepare('SELECT status FROM announcements').get().status, 'archived');
});

test('R2 media upload validates magic bytes, deduplicates by sha256, serves immutable cache & cleans up on delete', async (t) => {
  const { send, db, r2Map } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });
  const u1 = await registerTestUser(send, db, 'media@qq.com', '摄影师', sentEmails);

  // Reject non-image bytes
  const badMedia = await send('/v1/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: new TextEncoder().encode('not-an-image-payload'),
  });
  assert.equal(badMedia.status, 400);

  // Upload valid minimal WebP header + bytes
  const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
  const up1 = await send('/v1/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}`, 'Content-Type': 'image/webp' },
    body: webpBytes,
  });
  assert.equal(up1.status, 201);
  const up1Json = await up1.json();
  assert.ok(up1Json.url.startsWith('https://cdn.prts325.top/media/'));
  assert.equal(r2Map.size, 1);

  // Deduplicate identical image
  const up2 = await send('/v1/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: webpBytes,
  });
  assert.equal(up2.status, 200);
  assert.equal((await up2.json()).deduplicated, true);

  // Serve media with immutable & nosniff headers
  const fetched = await send(`/media/${up1Json.key}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get('X-PRTS-Asset-Origin'), 'r2');
  assert.equal(fetched.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await fetched.arrayBuffer()), webpBytes);

  // Create comp with uploaded media, then delete comp -> orphan R2 object removed
  const lineup = makeValidLineup();
  lineup.summary.referenceImageUrl = up1Json.url;
  const created = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup }),
  });
  assert.equal(created.status, 201);
  const compId = (await created.json()).item.id;

  const delComp = await send(`/v1/comps/${compId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${u1.token}` },
  });
  assert.equal(delComp.status, 200);
  assert.equal(r2Map.size, 0);
});

test('Comp votes accept idempotent target states, preserve legacy toggles, and keep reports active', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });
  const voter = await registerTestUser(send, db, 'vote@qq.com', '投票玩家', sentEmails);
  const headers = { Authorization: `Bearer ${voter.token}` };
  const created = await send('/v1/comps', {
    method: 'POST', headers, body: JSON.stringify({ lineup: makeValidLineup() }),
  });
  assert.equal(created.status, 201);
  const compId = (await created.json()).item.id;
  const vote = (body) => send(`/v1/comps/${compId}/vote`, {
    method: 'POST', headers, body: JSON.stringify(body),
  });

  for (const [kind, countField] of [['favorite', 'favoriteCount'], ['upvote', 'likeCount']]) {
    // Start with no cloud vote, then retry both setting and clearing a vote.
    for (const active of [false, false, true, true, false, false]) {
      const response = await vote({ kind, active });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.active, active);
      assert.equal(result[countField], Number(active));
    }
    for (const expectedActive of [true, false]) {
      const response = await vote({ kind });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.active, expectedActive);
      assert.equal(result[countField], Number(expectedActive));
    }
  }
  for (const active of ['true', 1, null]) {
    const response = await vote({ kind: 'favorite', active });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_vote_active');
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await vote({ kind: 'report', active: false });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).active, true);
  }
});

test('Comps plaza enforces shared schema validation, incremental sync, votes/reports, and 30-min comment cooldown + sorting + soft/hard delete', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const u1 = await registerTestUser(send, db, 'a1@qq.com', '作者A', sentEmails);
  const u2 = await registerTestUser(send, db, 'b2@qq.com', '评论员B', sentEmails);
  const u3 = await registerTestUser(send, db, 'c3@qq.com', '路人C', sentEmails);

  // 1. Seed builtin comp (requires ADMIN_TOKEN)
  const builtin = makeValidLineup({ id: 'ursus-gravel-machine', title: '森蚺沙砾机 · 内置' });
  const seedResp = await send('/v1/admin/comps/seed', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items: [builtin] }),
  });
  assert.equal(seedResp.status, 200);
  assert.equal((await seedResp.json()).count, 1);

  // 2. Reject invalid lineup schema & third-party image URL & blocked word
  const badSchema = makeValidLineup({ rounds: [] });
  assert.equal((await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: badSchema }),
  })).status, 400);

  const badImg = makeValidLineup();
  badImg.summary.referenceImageUrl = 'https://evil.example.com/x.png';
  assert.equal((await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: badImg }),
  })).status, 400);

  // 3. Author publishes plaza comp, u2 votes upvote+favorite, author edits in-place keeping counts
  const createResp = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '作者首发阵容', strategistNote: '原创测试运营' }) }),
  });
  assert.equal(createResp.status, 201);
  const plazaCompId = (await createResp.json()).item.id;

  const upVoteResp = await send(`/v1/comps/${plazaCompId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  });
  assert.equal((await upVoteResp.json()).likeCount, 1);

  const favVoteResp = await send(`/v1/comps/${plazaCompId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ kind: 'favorite' }),
  });
  assert.equal((await favVoteResp.json()).favoriteCount, 1);

  // u2 cannot edit u1's comp
  assert.equal((await send(`/v1/comps/${plazaCompId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '冒充修改' }) }),
  })).status, 403);

  // u1 edits in-place preserving likes & favorites
  const beforeUpdate = new Date(Date.now() - 5000).toISOString();
  const editResp = await send(`/v1/comps/${plazaCompId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '作者修订v2' }) }),
  });
  assert.equal(editResp.status, 200);
  const editJson = await editResp.json();
  assert.equal(editJson.item.title, '作者修订v2');
  assert.equal(editJson.item.likeCount, 1);
  assert.equal(editJson.item.favoriteCount, 1);

  // Incremental sync returns viewerVotes accurately
  const syncResp = await send(`/v1/comps/sync?since=${encodeURIComponent(beforeUpdate)}`, {
    headers: { Authorization: `Bearer ${u2.token}` },
  });
  const syncData = await syncResp.json();
  assert.ok(syncData.items.some(it => it.id === plazaCompId && it.title === '作者修订v2'));
  assert.deepEqual(syncData.viewerVotes.likedIds, [plazaCompId]);
  assert.deepEqual(syncData.viewerVotes.favoritedIds, [plazaCompId]);

  // 4. Comments: u1 & u2 comment -> sorted by likeCount DESC; 30-min cooldown blocks second immediate comment/reply
  const c1Resp = await send(`/v1/comps/${plazaCompId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ content: '这是作者一楼说明' }),
  });
  assert.equal(c1Resp.status, 201);
  const c1Id = (await c1Resp.json()).item.id;

  // u1 immediate second comment blocked by 30-min cooldown (429)
  const cooldownResp = await send(`/v1/comps/${plazaCompId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ content: '连发一条试试' }),
  });
  assert.equal(cooldownResp.status, 429);
  const cooldownBody = await cooldownResp.json();
  assert.equal(cooldownBody.error, 'comment_cooldown');
  assert.ok(cooldownBody.retryAfterSeconds > 1700);

  // u2 replies to c1, and u1 upvotes u2's reply -> u2's comment ranks first when sorted by like_count DESC!
  const c2Resp = await send(`/v1/comps/${plazaCompId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ content: '亲测好用，二楼赞一个', parentId: c1Id }),
  });
  assert.equal(c2Resp.status, 201);
  const c2Id = (await c2Resp.json()).item.id;

  await send(`/v1/comments/${c2Id}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  });

  const listComments = await (await send(`/v1/comps/${plazaCompId}/comments`)).json();
  assert.deepEqual(listComments.items.map(c => c.id), [c2Id, c1Id]);

  // 5. Soft delete c1 (has reply c2) -> keeps placeholder '该评论已由作者删除'; hard delete c2 (no replies)
  const softDel = await send(`/v1/comments/${c1Id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${u1.token}` },
  });
  assert.equal((await softDel.json()).softDeleted, true);
  const afterSoft = await (await send(`/v1/comps/${plazaCompId}/comments`)).json();
  const placeholder = afterSoft.items.find(c => c.id === c1Id);
  assert.equal(placeholder.isDeleted, true);
  assert.equal(placeholder.content, '该评论已由作者删除');
  assert.equal(placeholder.authorNickname, '');

  const hardDel = await send(`/v1/comments/${c2Id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${u2.token}` },
  });
  assert.equal((await hardDel.json()).softDeleted, false);

  // 6. Test u3 comments on builtin comp cleanly
  const builtinComment = await send('/v1/comps/ursus-gravel-machine/comments', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}` },
    body: JSON.stringify({ content: '内置公式也很稳' }),
  });
  assert.equal(builtinComment.status, 201);
});

test('Zero-billing hard fuses block unknown media probes, R2 Class A/B overage, and email quota overage', async (t) => {
  const { send, db, env } = sqlitePlazaFixture({
    MAX_DAILY_EMAILS: '2',
    MAX_TOTAL_FREE_EMAILS: '1',
    MAX_MONTHLY_R2_CLASS_A: '1',
    MAX_MONTHLY_R2_CLASS_B: '1',
  });
  let r2GetCalls = 0;
  let r2PutCalls = 0;
  const origGet = env.MEDIA.get.bind(env.MEDIA);
  const origPut = env.MEDIA.put.bind(env.MEDIA);
  env.MEDIA.get = async (k) => { r2GetCalls += 1; return origGet(k); };
  env.MEDIA.put = async (k, b, o) => { r2PutCalls += 1; return origPut(k, b, o); };

  let emailApiCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    emailApiCalls += 1;
    return Response.json({ EnvId: 'ok' });
  });

  // 1. Random 404 media probe never hits R2 Class B get()
  const bogusKey = `${'a'.repeat(64)}.webp`;
  const miss = await send(`/media/${bogusKey}`);
  assert.equal(miss.status, 404);
  assert.equal(r2GetCalls, 0);

  // 2. Email cumulative free quota fuse (MAX_TOTAL_FREE_EMAILS = 1) stops 2nd send before touching Aliyun API
  const e1 = await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'fuse1@qq.com', purpose: 'register' }),
  });
  assert.equal(e1.status, 200);
  assert.equal(emailApiCalls, 1);

  const e2 = await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'fuse2@qq.com', purpose: 'register' }),
  });
  assert.equal(e2.status, 429);
  assert.equal((await e2.json()).error, 'mail_quota');
  assert.equal(emailApiCalls, 1);

  // 3. Seed one user session directly to test R2 Class A & Class B fuses
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 3600_000).toISOString();
  db.prepare(`INSERT INTO users (id, email, nickname, nickname_key, password_hash, status, created_at)
    VALUES ('u_fuse', 'u_fuse@qq.com', '熔断测试', '熔断测试', 'pbkdf2', 'active', ?)`).run(nowIso);
  const rawToken = 'prts_s_fuse_token_test';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawToken));
  const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, renewed_at, expires_at) VALUES (?, 'u_fuse', ?, ?, ?)`).run(tokenHash, nowIso, nowIso, expIso);

  const webp1 = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x01]);
  const webp2 = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x02]);
  const up1 = await send('/v1/media', { method: 'POST', headers: { Authorization: `Bearer ${rawToken}` }, body: webp1 });
  assert.equal(up1.status, 201);
  assert.equal(r2PutCalls, 1);
  const key1 = (await up1.json()).key;

  // 2nd distinct upload blocked by MAX_MONTHLY_R2_CLASS_A = 1 before hitting R2 put()
  const up2 = await send('/v1/media', { method: 'POST', headers: { Authorization: `Bearer ${rawToken}` }, body: webp2 });
  assert.equal(up2.status, 507);
  assert.equal((await up2.json()).error, 'media_class_a_limit');
  assert.equal(r2PutCalls, 1);

  // 1st valid media read succeeds (1 Class B call), 2nd cache-miss read blocked by MAX_MONTHLY_R2_CLASS_B = 1
  const g1 = await send(`/media/${key1}`);
  assert.equal(g1.status, 200);
  assert.equal(r2GetCalls, 1);

  const g2 = await send(`/media/${key1}`);
  assert.equal(g2.status, 503);
  assert.equal((await g2.json()).error, 'media_class_b_limit');
  assert.equal(r2GetCalls, 1);

  env.MAX_MONTHLY_R2_CLASS_A = '200000';
  db.prepare('UPDATE media_objects SET size_bytes = ? WHERE key = ?').run(8 * 1024 ** 3, key1);
  for (const path of ['/v1/media', '/v1/tickets/media']) {
    const full = await send(path, { method: 'POST', headers: { Authorization: `Bearer ${rawToken}` }, body: webp2 });
    assert.equal(full.status, 507);
    assert.equal((await full.json()).error, 'media_storage_full');
  }
  assert.equal(r2PutCalls, 1);
});

test('media Range credits bound every R2 get, amortize continuations and reject invalid slices before writes', async t => {
  const { db, send, env } = sqlitePlazaFixture({ MAX_MONTHLY_R2_CLASS_B: '6' });
  t.after(() => db.close());
  const key = `tk-${'d'.repeat(64)}.mp4`;
  const bytes = Uint8Array.from({ length: 20 }, (_, i) => i);
  db.prepare("INSERT INTO media_objects VALUES (?, 'u', ?, 'video/mp4', 'now')").run(key, bytes.length);
  await env.MEDIA.put(key, bytes);
  const read = t.mock.method(env.MEDIA, 'get');
  const get = range => send(`/media/${key}`, { headers: { Range: range } });
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const baseline = writes();
  for (const invalid of ['bytes=20-', 'bytes=5-2', 'bytes=-', 'bytes=0-1,3-4', 'bogus']) {
    const res = await get(invalid);
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('Content-Range'), 'bytes */20');
  }
  assert.equal(writes(), baseline);
  assert.equal(read.mock.callCount(), 0);
  for (const start of [0, 4, 8, 12, 16]) {
    const res = await get(`bytes=${start}-${start + 3}`);
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Range'), `bytes ${start}-${start + 3}/20`);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes.slice(start, start + 4));
  }
  assert.equal(writes() - baseline, 2);
  assert.equal(read.mock.callCount(), 5);
  const tail = await get('bytes=-2');
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), bytes.slice(-2));
  assert.equal((await get('bytes=8-')).status, 503);
  assert.equal((await send(`/media/${key}`)).status, 503);
  assert.equal(read.mock.callCount(), 6);
  assert.equal(writes() - baseline, 3);
  assert.equal(db.prepare("SELECT count FROM rate_limits WHERE actor_id = '__global_r2_class_b__'").get().count, 6);
});

test('indexed R2 misses share a short negative cache; concurrent cold reads never overspend', async t => {
  const { db, send, env } = sqlitePlazaFixture({ MAX_MONTHLY_R2_CLASS_B: '2' });
  const cache = new Map();
  const previous = globalThis.caches;
  globalThis.caches = { default: {
    async match(req) { return cache.get(req.url)?.clone(); },
    async put(req, response) { cache.set(req.url, response); },
  } };
  t.after(() => {
    db.close();
    if (previous === undefined) delete globalThis.caches;
    else globalThis.caches = previous;
  });
  const key = `tk-${'b'.repeat(64)}.mp4`;
  const path = `/media/${key}`;
  const read = t.mock.method(env.MEDIA, 'get');
  assert.equal((await send(path)).status, 404);
  assert.equal(read.mock.callCount(), 0);
  db.prepare("INSERT INTO media_objects VALUES (?, 'u', 12, 'video/mp4', 'now')").run(key);
  const miss = await send(path, { headers: { Range: 'bytes=0-' } });
  assert.equal(miss.status, 404);
  assert.equal(miss.headers.get('Cache-Control'), 'public, max-age=30');
  assert.equal((await send(path + '?retry=1')).status, 404);
  assert.equal((await send(path, { headers: { Range: 'bytes=4-' } })).status, 404);
  assert.equal(read.mock.callCount(), 1);
  cache.clear();
  await env.MEDIA.put(key, new Uint8Array(12));
  const reads = await Promise.all(Array.from({ length: 5 }, () => send(path, { headers: { Range: 'bytes=4-' } })));
  assert.deepEqual(reads.map(res => res.status).sort(), [206, 503, 503, 503, 503]);
  assert.equal(read.mock.callCount(), 2);
});

test('media cached ranges need no quota and unused prepayments never cross UTC months', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T23:59:59Z') });
  const { db, send, env } = sqlitePlazaFixture({ MAX_MONTHLY_R2_CLASS_B: '4' });
  t.after(() => db.close());
  const key = `${'f'.repeat(64)}.png`;
  const bytes = Uint8Array.from([1, 2, 3, 4]);
  db.prepare("INSERT INTO media_objects VALUES (?, 'u', 4, 'image/png', 'now')").run(key);
  await env.MEDIA.put(key, bytes);
  const get = () => send(`/media/${key}`, { headers: { Range: 'bytes=1-2' } });
  const read = t.mock.method(env.MEDIA, 'get');
  assert.equal((await get()).status, 206);
  t.mock.timers.tick(2000);
  assert.equal((await get()).status, 206);
  assert.deepEqual(db.prepare('SELECT bucket, count FROM rate_limits ORDER BY bucket').all().map(r => [r.bucket, r.count]),
    [['2026-12', 4], ['2027-01', 4]]);
  const previous = globalThis.caches;
  globalThis.caches = { default: {
    async match(req) {
      return req.headers.get('Range') === 'bytes=1-2'
        ? new Response(bytes.slice(1, 3), { status: 206, headers: { 'Content-Range': 'bytes 1-2/4' } })
        : new Response(bytes);
    },
  } };
  t.after(() => {
    if (previous === undefined) delete globalThis.caches;
    else globalThis.caches = previous;
  });
  const cached = await get();
  assert.equal(cached.status, 206);
  assert.deepEqual(new Uint8Array(await cached.arrayBuffer()), bytes.slice(1, 3));
  assert.equal(read.mock.callCount(), 2);
});

test('POST /v1/comps blocks unmodified default template, same-author duplicates, and enforces 5 publishes per 5 hours', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const u1 = await registerTestUser(send, db, 'limit1@qq.com', '限流作者', sentEmails);
  const builtin = makeValidLineup({ id: 'ursus-gravel-machine', title: '森蚺沙砾机 · 内置' });
  assert.equal((await send('/v1/admin/comps/seed', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items: [builtin] }),
  })).status, 200);

  // Reject title = '默认模板'
  const rTplTitle = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '默认模板', strategistNote: '改过备注也不行' }) }),
  });
  assert.equal(rTplTitle.status, 400);
  assert.equal((await rTplTitle.json()).error, 'template_title_not_allowed');

  // Reject unmodified copy of builtin template even with new title
  const rTplCopy = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '只改了标题的模板' }) }),
  });
  assert.equal(rTplCopy.status, 400);
  assert.equal((await rTplCopy.json()).error, 'unmodified_template');

  // Publish 1st distinct comp -> 201, identical 2nd -> 409 duplicate_comp
  const firstPayload = makeValidLineup({ title: '原创一', strategistNote: '节奏A' });
  const r1 = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: firstPayload }),
  });
  assert.equal(r1.status, 201);
  const firstId = (await r1.json()).item.id;

  const rDup = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '原创一副本', strategistNote: '节奏A' }) }),
  });
  assert.equal(rDup.status, 409);
  assert.equal((await rDup.json()).error, 'duplicate_comp');

  // Publish 4 more distinct comps (total 5 within 5 hours -> all 201)
  for (let i = 2; i <= 5; i++) {
    const ri = await send('/v1/comps', {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ lineup: makeValidLineup({ title: `原创${i}`, strategistNote: `节奏${i}` }) }),
    });
    assert.equal(ri.status, 201);
  }

  // 6th publish within 5 hours -> 429 publish_rate_limited
  const r6 = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '原创6', strategistNote: '节奏6' }) }),
  });
  assert.equal(r6.status, 429);
  const r6Json = await r6.json();
  assert.equal(r6Json.error, 'publish_rate_limited');
  assert.ok(r6Json.retryAfterSeconds > 0);

  // In-place update (PUT) still succeeds even at 5h create quota
  const rPut = await send(`/v1/comps/${firstId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '原创一·更新', strategistNote: '节奏A+' }) }),
  });
  assert.equal(rPut.status, 200);
});

test('Super-admin qingshihen@gmail.com can delete any user plaza comp and comment, while builtin comps stay protected', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const author = await registerTestUser(send, db, 'user1@qq.com', '普通作者', sentEmails);
  const other = await registerTestUser(send, db, 'user2@qq.com', '路人乙', sentEmails);
  const admin = await registerTestUser(send, db, 'qingshihen@gmail.com', '青逝痕', sentEmails);
  assert.equal(admin.user.isAdmin, true);
  assert.equal(other.user.isAdmin, false);

  const meAdmin = await (await send('/v1/auth/me', { headers: { Authorization: `Bearer ${admin.token}` } })).json();
  assert.equal(meAdmin.user.isAdmin, true);

  // Seed 1 builtin comp
  const builtin = makeValidLineup({ id: 'ursus-gravel-machine', title: '森蚺沙砾机 · 内置' });
  assert.equal((await send('/v1/admin/comps/seed', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items: [builtin] }),
  })).status, 200);

  // Author creates comp + comment
  const cRes = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '待审核阵容', strategistNote: '原创测试' }) }),
  });
  assert.equal(cRes.status, 201);
  const compId = (await cRes.json()).item.id;

  const cmRes = await send(`/v1/comps/${compId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ content: '测试违规评论清理' }),
  });
  assert.equal(cmRes.status, 201);
  const commentId = (await cmRes.json()).item.id;

  // Ordinary user cannot delete author's comp or comment
  assert.equal((await send(`/v1/comps/${compId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${other.token}` } })).status, 403);
  assert.equal((await send(`/v1/comments/${commentId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${other.token}` } })).status, 403);

  // Super-admin cannot accidentally delete builtin comp
  assert.equal((await send('/v1/comps/ursus-gravel-machine', { method: 'DELETE', headers: { Authorization: `Bearer ${admin.token}` } })).status, 403);

  // Super-admin CAN delete author's comment and plaza comp
  assert.equal((await send(`/v1/comments/${commentId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${admin.token}` } })).status, 200);
  assert.equal((await send(`/v1/comps/${compId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${admin.token}` } })).status, 200);
  assert.equal((await send(`/v1/comps/${compId}`)).status, 404);
});

test('Feedback tickets support image & MP4 video upload, 206 Range streaming, user isolation, and super-admin inbox', async (t) => {
  const { send, db, r2Map } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const reporter = await registerTestUser(send, db, 'reporter@qq.com', '反馈玩家', sentEmails);
  const stranger = await registerTestUser(send, db, 'stranger@qq.com', '路人丙', sentEmails);
  const admin = await registerTestUser(send, db, 'qingshihen@gmail.com', '青逝痕', sentEmails);

  // Anonymous upload / submit blocked
  assert.equal((await send('/v1/tickets', { method: 'POST', body: JSON.stringify({ category: 'bug', title: '测试', description: '匿名提交测试' }) })).status, 401);

  // Invalid magic bytes rejected
  const badRes = await send('/v1/tickets/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${reporter.token}`, 'Content-Type': 'video/mp4' },
    body: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b]),
  });
  assert.equal(badRes.status, 400);

  // Upload valid PNG screenshot + MP4 video
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0xde, 0xad, 0xbe, 0xef]);

  const upImg = await send('/v1/tickets/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${reporter.token}`, 'Content-Type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(upImg.status, 201);
  const imgData = await upImg.json();
  assert.equal(imgData.kind, 'image');
  assert.ok(imgData.key.startsWith('tk-') && imgData.key.endsWith('.png'));

  const upVid = await send('/v1/tickets/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${reporter.token}`, 'Content-Type': 'video/mp4' },
    body: mp4Bytes,
  });
  assert.equal(upVid.status, 201);
  const vidData = await upVid.json();
  assert.equal(vidData.kind, 'video');
  assert.ok(vidData.key.startsWith('tk-') && vidData.key.endsWith('.mp4'));

  // Video Range request returns 206 Partial Content with exact slice
  const rangeRes = await send(`/media/${vidData.key}`, { headers: { Range: 'bytes=4-11' } });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('Content-Range'), `bytes 4-11/${mp4Bytes.byteLength}`);
  assert.equal(rangeRes.headers.get('Content-Type'), 'video/mp4');
  const sliceBuf = new Uint8Array(await rangeRes.arrayBuffer());
  assert.deepEqual(Array.from(sliceBuf), Array.from(mp4Bytes.slice(4, 12)));

  // Submit ticket with both screenshot + video
  const createRes = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${reporter.token}` },
    body: JSON.stringify({
      category: 'bug',
      title: '悬浮窗偶发位置偏移',
      description: '切到可露希尔主题后在双屏下拖到副屏，详见截图与录屏。',
      attachments: [
        { key: imgData.key, name: 'bug.png' },
        { key: vidData.key, name: 'repro.mp4' },
      ],
      clientMeta: { product: 'PRTS Stronghold', theme: 'closure' },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()).ticket;
  assert.equal(created.attachments.length, 2);
  assert.equal(created.status, 'open');

  // Stranger cannot see reporter's ticket even with scope=all, nor patch/delete it
  const strangerList = await (await send('/v1/tickets?scope=all', { headers: { Authorization: `Bearer ${stranger.token}` } })).json();
  assert.equal(strangerList.isAdmin, false);
  assert.equal(strangerList.tickets.length, 0);
  assert.equal((await send(`/v1/tickets/${created.id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${stranger.token}` },
    body: JSON.stringify({ status: 'resolved' }),
  })).status, 403);
  assert.equal((await send(`/v1/tickets/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${stranger.token}` },
  })).status, 403);

  // Super-admin sees all users' tickets with email + openCount, updates status & reply
  const adminInbox = await (await send('/v1/tickets?scope=all', { headers: { Authorization: `Bearer ${admin.token}` } })).json();
  assert.equal(adminInbox.isAdmin, true);
  assert.equal(adminInbox.openCount, 1);
  assert.equal(adminInbox.tickets.length, 1);
  assert.equal(adminInbox.tickets[0].authorEmail, 'reporter@qq.com');

  const patchRes = await send(`/v1/tickets/${created.id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin.token}` },
    body: JSON.stringify({ status: 'resolved', adminReply: '已在下个热更补丁修复，感谢反馈！' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = (await patchRes.json()).ticket;
  assert.equal(patched.status, 'resolved');
  assert.equal(patched.adminReply, '已在下个热更补丁修复，感谢反馈！');

  // Reporter sees developer reply on own list, and cannot delete resolved ticket
  const myList = await (await send('/v1/tickets', { headers: { Authorization: `Bearer ${reporter.token}` } })).json();
  assert.equal(myList.tickets[0].adminReply, '已在下个热更补丁修复，感谢反馈！');
  assert.equal((await send(`/v1/tickets/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${reporter.token}` },
  })).status, 403);

  // Super-admin deletes ticket and cleans up unreferenced R2 attachments
  assert.equal(r2Map.has(imgData.key), true);
  assert.equal(r2Map.has(vidData.key), true);
  assert.equal((await send(`/v1/tickets/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${admin.token}` },
  })).status, 200);
  assert.equal(r2Map.has(imgData.key), false);
  assert.equal(r2Map.has(vidData.key), false);
});

test('0008 replaces sync scans and sorts with indexed seeks for the actual Worker SQL', async t => {
  const { db, env, send } = sqlitePlazaFixture();
  const prior = new DatabaseSync(':memory:');
  t.after(() => { prior.close(); db.close(); });
  const migrations = new URL('./migrations/', import.meta.url);
  for (const file of fs.readdirSync(migrations).filter(name => /^000[2-7]_.*\.sql$/.test(name)).sort()) {
    prior.exec(fs.readFileSync(new URL(file, migrations), 'utf8'));
  }
  const prepare = t.mock.method(env.DB, 'prepare');
  const since = '2026-12-18T00:00:00.000Z';
  const season = 'act3autochess-v3_1_1';
  const queries = [];
  for (const filter of ['', `season=${season}`]) {
    const suffix = filter ? '_season' : '';
    for (const [route, params, index] of [
      [`sync?since=${since}&${filter}`, filter ? [since, season] : [since], `INDEX comps${suffix}_updated_id`],
      [`version?${filter}`, filter ? [season] : [], `COVERING INDEX comps${suffix}_updated_id`],
    ]) {
      prepare.mock.resetCalls();
      assert.equal((await send(`/v1/comps/${route}`)).status, 200);
      assert.equal(prepare.mock.callCount(), 1);
      queries.push([prepare.mock.calls[0].arguments[0], params, index]);
    }
  }
  const explain = (database, sql, params) => database.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params).map(row => row.detail).join('; ');
  for (const [sql, params] of queries.filter(([sql]) => sql.includes('updated_at >'))) {
    assert.match(sql, /ORDER BY updated_at ASC, id ASC LIMIT 500/);
    const before = explain(prior, sql, params);
    t.diagnostic(`0007: ${before}`);
    assert.match(before, /SCAN comps/);
    assert.match(before, /USE TEMP B-TREE/);
  }
  const migration = fs.readFileSync(new URL('0008_plaza_read_indexes.sql', migrations), 'utf8');
  prior.exec(migration);
  prior.exec(migration);
  for (const table of ['board_posts', 'board_comments']) {
    queries.push([`SELECT created_at FROM ${table} WHERE author_id = ? ORDER BY created_at DESC LIMIT 1`,
      ['viewer'], `COVERING INDEX ${table}_author_created`]);
  }
  for (const [sql, params, index] of queries) {
    const after = explain(prior, sql, params);
    t.diagnostic(`0008: ${after}`);
    assert.equal(explain(db, sql, params), after);
    assert.match(after, new RegExp(`SEARCH \\w+ USING ${index}\\b`));
    assert.doesNotMatch(after, /USE TEMP B-TREE/);
  }
});

test('version is a public, season-scoped watermark including tombstones; legacy sync remains compatible', async t => {
  const { db, send } = sqlitePlazaFixture();
  t.after(() => db.close());
  const version = async (query, season, maxUpdatedAt) => {
    const response = await send(`/v1/comps/version${query}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=0, s-maxage=60, stale-while-revalidate=120');
    assert.equal(response.headers.get('Vary'), 'Authorization, Cookie');
    assert.deepEqual(await response.json(), { ok: true, season, maxUpdatedAt });
  };
  await version('', null, null);
  const old = 'act3autochess-v3_1';
  const current = 'act3autochess-v3_1_1';
  const earlier = '2026-12-18T10:00:00.000Z';
  const tied = '2026-12-19T10:00:00.000Z';
  const latest = '2026-12-20T10:00:00.000Z';
  const insert = db.prepare(`INSERT INTO comps (id, season_id, title, difficulty, comp_json, status, created_at, updated_at)
    VALUES (?, ?, 'test', '进阶公式', ?, ?, ?, ?)`);
  for (const [id, season, status, stamp] of [['old', old, 'visible', earlier], ['b', current, 'visible', tied],
    ['a', current, 'visible', tied], ['hidden', old, 'hidden', tied], ['gone', current, 'deleted', latest]]) {
    insert.run(id, season, JSON.stringify(makeValidLineup({ id, seasonId: season })), status, stamp, stamp);
  }
  await version('', null, latest);
  await version(`?season=${current}`, current, latest);
  await version(`?season=${old}`, old, tied);
  await version('?season=2026-12-v2', '2026-12-v2', null);
  for (const headers of [{ Authorization: 'Bearer invalid' }, { Cookie: 'session=abc' }]) {
    const res = await send('/v1/comps/version', { headers });
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await res.json(), { ok: true, season: null, maxUpdatedAt: latest });
  }
  for (const query of ['', 'a%2Fb', 'a&season=b', 'x'.repeat(81)]) {
    const bad = await send(`/v1/comps/version?season=${query}`);
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('Cache-Control'), 'private, no-store');
    assert.equal((await bad.json()).error, 'invalid_season');
  }
  const full = await (await send('/v1/comps/sync')).json();
  assert.deepEqual(full.items.map(item => item.id).sort(), ['a', 'b', 'old']);
  assert.deepEqual(full.deletedIds, []);
  assert.deepEqual(full.viewerVotes, { likedIds: [], favoritedIds: [] });
  assert.ok(Date.parse(full.serverTime));
  const delta = await send(`/v1/comps/sync?since=${earlier}&season=${current}`);
  assert.equal(delta.headers.get('Cache-Control'), 'no-store');
  const body = await delta.json();
  assert.deepEqual(body.items.map(item => item.id), ['a', 'b']);
  assert.deepEqual(body.deletedIds, ['gone']);
  const global = await (await send(`/v1/comps/sync?since=${earlier}`)).json();
  assert.deepEqual(global.deletedIds, ['hidden', 'gone']);
});

test('web cards defer comments to the detail panel, with no focus, hover or delayed second request', () => {
  const source = path => fs.readFileSync(new URL(`../src/${path}.tsx`, import.meta.url), 'utf8');
  const card = source('plaza/WebCompCard');
  const app = source('plaza/PlazaApp');
  const detail = source('plaza/WebCompDetailView');
  assert.doesNotMatch(card, /on(?:MouseEnter|PointerEnter|Focus|Prefetch)|listCompComments|fetchPlazaCompDetail/);
  assert.doesNotMatch(app + detail, /prefetchCompComments|handlePrefetchComp/);
  assert.match(card, /onClick=.*onSelect\(comp\.id\)/);
  assert.match(app, /onSelect=\{handleSelectComp\}/);
  assert.match(detail, /<CompCommentsPanel\s+compId=\{comp.cloudCompId \|\| comp.id\}/);
  assert.match(source('components/CompCommentsPanel'), /void loadComments\(controller.signal, false\)/);
});

test('anonymous /v1/comps/sync uses edge cache + ETag/304, bypasses for authed users, and invalidates on write', async (t) => {
  const { send, db } = sqlitePlazaFixture();
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const store = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const entry = store.get(typeof req === 'string' ? req : req.url);
        return entry ? entry.clone() : undefined;
      },
      async put(req, resp) {
        store.set(typeof req === 'string' ? req : req.url, resp.clone());
      },
      async delete(req) {
        return store.delete(typeof req === 'string' ? req : req.url);
      },
    },
  };
  t.after(() => {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  });

  const u1 = await registerTestUser(send, db, 'cache@qq.com', '缓存测试员', sentEmails);

  // HEAD /health returns 200
  const headHealth = await send('/health', { method: 'HEAD' });
  assert.equal(headHealth.status, 200);

  // First anonymous sync -> MISS, sets ETag & public cache headers
  const r1 = await send('/v1/comps/sync');
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('X-PRTS-Cache'), 'MISS');
  assert.match(r1.headers.get('Cache-Control') || '', /public, max-age=30, stale-while-revalidate=120/);
  const etag1 = r1.headers.get('ETag');
  assert.ok(etag1 && etag1.startsWith('W/"'));

  // Second anonymous sync -> HIT
  const r2 = await send('/v1/comps/sync');
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('X-PRTS-Cache'), 'HIT');

  // Conditional request with matching ETag -> 304 Not Modified
  const r304 = await send('/v1/comps/sync', { headers: { 'If-None-Match': etag1 } });
  assert.equal(r304.status, 304);
  assert.equal(r304.headers.get('ETag'), etag1);

  // Authenticated request bypasses edge cache completely and returns no-store
  const rAuth = await send('/v1/comps/sync', { headers: { Authorization: `Bearer ${u1.token}` } });
  assert.equal(rAuth.status, 200);
  assert.equal(rAuth.headers.get('Cache-Control'), 'no-store');
  assert.equal(rAuth.headers.get('X-PRTS-Cache'), null);

  // Publishing a comp invalidates the anonymous edge cache immediately
  const lineup = makeValidLineup({ title: '缓存失效测试阵容' });
  const hash = 'b'.repeat(64);
  lineup.summary.referenceImageUrl = `https://cdn.prts325.top/media/${hash}.webp`;
  lineup.summary.referenceImageSource = 'custom';

  // Share code should also preserve cdn.prts325.top reference image URL
  const shareResp = await send('/v1/share-codes', {
    method: 'POST',
    body: JSON.stringify({ lineup }),
  });
  assert.equal(shareResp.status, 201);
  const shareJson = await shareResp.json();
  const fetchedShare = await (await send(`/v1/share-codes/${shareJson.code}`)).json();
  assert.equal(fetchedShare.lineup.summary.referenceImageUrl, `https://cdn.prts325.top/media/${hash}.webp`);

  const created = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup }),
  });
  assert.equal(created.status, 201);

  // Next anonymous sync is a fresh MISS with new item and updated ETag
  const rAfter = await send('/v1/comps/sync');
  assert.equal(rAfter.status, 200);
  assert.equal(rAfter.headers.get('X-PRTS-Cache'), 'MISS');
  assert.notEqual(rAfter.headers.get('ETag'), etag1);
  const afterData = await rAfter.json();
  assert.equal(afterData.items.length, 1);
  assert.equal(afterData.items[0].title, '缓存失效测试阵容');
});

test('manifest validates and preserves optional Aliyun OSS mirrorUrls while rejecting untrusted hosts', async () => {
  const { send, rows } = fixture();
  const ossUrl = 'https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip';
  const uiWithMirrors = {
    ...ui,
    version: '3.0.0-p4',
    minNativeVersion: '3.0.0',
    maxNativeVersion: '3.0.0',
    url: 'https://api.prts325.top/releases/hot-300-p4/PRTS-HotUI-stronghold-p4.zip',
    mirrorUrls: [ossUrl],
  };

  const okResp = await send('/v1/admin/manifest', put({
    ...empty,
    ui: null,
    uiByNative: { '3.0.0': uiWithMirrors },
  }));
  assert.equal(okResp.status, 200);
  const fetched = await (await send('/v1/manifest.json?product=stronghold&native=3.0.0')).json();
  assert.deepEqual(fetched.ui.mirrorUrls, [ossUrl]);
  const delta = { ...uiWithMirrors, kind: 'ui-delta' };
  assert.equal((await send('/v1/admin/manifest', put({ ...empty, ui: { ...uiWithMirrors, delta } }))).status, 200);

  const invalidEntries = [
    ...[{ ...delta, kind: 'ui' }, { ...delta, version: '3.0.0-p5' }, { ...delta, minNativeVersion: '3.1.2' },
      { ...delta, delta: {} }].map(delta => ({ ...uiWithMirrors, delta })),
    { ...uiWithMirrors, mirrorUrls: ['https://evil-bucket.oss-cn-hangzhou.aliyuncs.com/releases/a.zip'] },
    { ...uiWithMirrors, mirrorUrls: ['http://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/a.zip'] },
    { ...uiWithMirrors, mirrorUrls: [] },
    { ...uiWithMirrors, mirrorUrls: [ossUrl, ossUrl, ossUrl, ossUrl, ossUrl] },
    { ...uiWithMirrors, mirrorUrls: ossUrl },
    { ...uiWithMirrors, mirrorUrls: [123] },
  ];
  for (const badUi of invalidEntries) {
    const badResp = await send('/v1/admin/manifest', put({
      ...empty,
      ui: null,
      uiByNative: { '3.0.0': badUi },
    }));
    assert.equal(badResp.status, 400);
    assert.deepEqual(await badResp.json(), { error: 'invalid_manifest' });
  }
  assert.equal(rows.size, 1);
});

test('companion relay admits one host and two mixed peers, delivers latest ciphertext and expires idle rooms', async t => {
  const alarms = [];
  const room = new CompanionRelayRoom({ storage: { setAlarm: async at => alarms.push(at) } });
  const id = '1'.repeat(32), owner = '2'.repeat(32), key = { 'X-PRTS-Host-Token': owner };
  const path = '/v1/companion/room/' + id;
  const { env, send } = fixture();
  env.COMPANION_RELAY = { idFromName: s => s, get: () => room };
  const putFrame = (body, headers = key) => send(path + '/frame', { method: 'POST', body, headers });
  const buf = Buffer.alloc(58);
  buf.write('PRTSCP01'); buf.writeBigUInt64BE(17n, 8);
  assert.equal((await putFrame(buf, {})).status, 403);
  assert.equal((await putFrame(buf)).status, 200);
  assert.equal((await putFrame(buf)).status, 409);
  assert.equal((await putFrame(buf, { 'X-PRTS-Host-Token': '3'.repeat(32) })).status, 403);
  for (const bad of [Buffer.alloc(46), Buffer.alloc(32769), Buffer.alloc(50)]) assert.equal((await putFrame(bad)).status, 400);
  const first = await send(path + '/frame?since=0&peer=phone');
  assert.equal(first.headers.get('X-PRTS-Frame-Seq'), '17');
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), buf);
  assert.equal((await send(path + '/frame?since=17&peer=phone')).status, 204);
  const preflight = await send(path + '/frame', { method: 'OPTIONS' });
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /X-PRTS-Host-Token/);
  assert.match(first.headers.get('Access-Control-Expose-Headers'), /X-PRTS-Frame-Seq/);
  // Node Response disallows 101. Model only the Cloudflare upgrade and socket primitives.
  const NativeResponse = globalThis.Response, priorPair = globalThis.WebSocketPair;
  class Socket extends EventTarget {
    sent = [];
    accept() {}
    send(body) { this.sent.push(body); }
    close(code) { this.closed = code; this.dispatchEvent(new Event('close')); }
  }
  globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = this[0].server = new Socket(); } };
  globalThis.Response = class extends NativeResponse {
    constructor(body, init) {
      if (init?.status !== 101) return super(body, init);
      super(null);
      Object.defineProperties(this, { status: { value: 101 }, webSocket: { value: init.webSocket } });
    }
  };
  t.after(() => { room.clear(); globalThis.Response = NativeResponse;
    if (priorPair) globalThis.WebSocketPair = priorPair; else delete globalThis.WebSocketPair; });
  const socket = async role => (await send('/v1/companion/ws?room=' + id + '&role=' + role + '&token=' + owner, { headers: { Upgrade: 'websocket' } })).webSocket.server;
  const host = await socket('host'), peer = await socket('peer');
  assert.deepEqual(Buffer.from(peer.sent[0]), buf);
  assert.equal(JSON.parse(host.sent.at(-1)).peerCount, 2);
  assert.equal((await socket('peer')).closed, 4429);
  assert.equal((await socket('host')).closed, 4429);
  assert.equal((await send(path + '/frame?peer=tablet')).status, 429);
  assert.equal((await send(path + '/disconnect?peer=phone', { method: 'POST' })).status, 204);
  assert.equal(JSON.parse(host.sent.at(-1)).peerCount, 1);
  buf.writeBigUInt64BE(18n, 8);
  host.dispatchEvent(new MessageEvent('message', { data: Uint8Array.from(buf).buffer }));
  assert.deepEqual(Buffer.from(peer.sent.at(-1)), buf);
  await send(path + '/frame?peer=tablet');
  room.httpPeers.set('tablet', Date.now() - 1);
  assert.equal((await send(path + '/frame?peer=phone')).status, 200);
  peer.close(1000);
  assert.equal(JSON.parse(host.sent.at(-1)).peerCount, 1);
  assert.equal(alarms.length, 1);
  // Authenticated host HTTP fallback supersedes half-open WS without 409 deadlock
  buf.writeBigUInt64BE(19n, 8);
  assert.equal((await putFrame(buf)).status, 200);
  assert.equal(host.closed, 1000);
  // Explicit host disconnect marks room closed (410 for HTTP peers, 4410 for WS peers)
  const peerBeforeClose = await socket('peer');
  assert.equal((await send(path + '/disconnect', { method: 'POST', headers: key })).status, 204);
  assert.equal(peerBeforeClose.closed, 4410);
  const closedPoll = await send(path + '/frame?since=19&peer=phone');
  assert.equal(closedPoll.status, 410);
  assert.equal(closedPoll.headers.get('X-PRTS-Room-Status'), 'closed');
  assert.equal((await socket('peer')).closed, 4410);
  // Re-establish via fresh host WS and verify idle alarm cleanup
  const hostReopen = await socket('host');
  room.lastActivity = Date.now() - 900001;
  await room.alarm();
  assert.equal(hostReopen.closed, 1000);
  assert.equal(room.latestFrame, null);
  assert.equal(room.hostTokenSha256, null);
});

test('worker limits each IP to ten distinct companion rooms per rolling minute', async () => {
  const { env, send } = fixture();
  let calls = 0;
  env.COMPANION_RELAY = { idFromName: s => s, get: () => ({ fetch: () => { calls++; return new Response(null, { status: 204 }); } }) };
  const visit = (room, ip = '192.0.2.10') => send('/v1/companion/room/' + room.toString(16).padStart(32, '0') + '/frame',
    { headers: { 'CF-Connecting-IP': ip } });
  for (let i = 0; i < 10; i++) assert.equal((await visit(i)).status, 204);
  assert.equal((await visit(0)).status, 204);
  assert.equal((await visit(10)).status, 429);
  assert.equal((await visit(10, '192.0.2.11')).status, 204);
  assert.equal(calls, 12);
});

test('getClientIp and hashClientIp validate EdgeOne origin secret before trusting EO-Connecting-IP', async (t) => {
  const mkReq = (headers = {}) => new Request('https://origin-api.prts325.top/v1/health', { headers });
  const cfNodeIp = '198.51.100.20';

  // 1. Without EO_ORIGIN_SECRET configured, forged EO-Connecting-IP is ignored
  for (const env of [{ IP_SECRET: 'sec' }, { IP_SECRET: 'sec', EO_ORIGIN_SECRET: '' }]) {
    const forged = mkReq({
      'CF-Connecting-IP': cfNodeIp,
      'EO-Connecting-IP': '203.0.113.99',
      'X-PRTS-EO-Secret': 'any-secret',
    });
    assert.equal(getClientIp(forged, env), cfNodeIp);
  }
  assert.equal(
    getClientIp(mkReq({ 'EO-Connecting-IP': '203.0.113.99', 'X-Forwarded-For': '203.0.113.10, 10.0.0.1' }), {}),
    '203.0.113.10',
  );
  assert.equal(getClientIp(mkReq({ 'EO-Connecting-IP': '203.0.113.99' }), {}), '127.0.0.1');

  // 2. With EO_ORIGIN_SECRET configured, missing or mismatched X-PRTS-EO-Secret falls back to CF-Connecting-IP
  const eoEnv = { IP_SECRET: 'test-ip-secret', EO_ORIGIN_SECRET: 'eo-origin-secret-v1' };
  for (const secretHeader of [undefined, '', 'wrong-secret', 'eo-origin-secret-v2', 'eo-origin-secret-v1-extra']) {
    const headers = {
      'CF-Connecting-IP': cfNodeIp,
      'EO-Connecting-IP': '203.0.113.99',
      ...(secretHeader !== undefined ? { 'X-PRTS-EO-Secret': secretHeader } : {}),
    };
    assert.equal(getClientIp(mkReq(headers), eoEnv), cfNodeIp);
  }

  // 3. Valid X-PRTS-EO-Secret trusts valid EO-Connecting-IP (IPv4 & IPv6) and differentiates users behind same EdgeOne node
  const clientA = mkReq({
    'CF-Connecting-IP': cfNodeIp,
    'EO-Connecting-IP': ' 203.0.113.41 ',
    'X-PRTS-EO-Secret': 'eo-origin-secret-v1',
  });
  const clientB = mkReq({
    'CF-Connecting-IP': cfNodeIp,
    'EO-Connecting-IP': '2001:db8::42',
    'X-PRTS-EO-Secret': 'eo-origin-secret-v1',
  });
  const clientASame = mkReq({
    'CF-Connecting-IP': '198.51.100.21',
    'EO-Connecting-IP': '203.0.113.41',
    'X-PRTS-EO-Secret': 'eo-origin-secret-v1',
  });
  assert.equal(getClientIp(clientA, eoEnv), '203.0.113.41');
  assert.equal(getClientIp(clientB, eoEnv), '2001:db8::42');
  const [hashA, hashB, hashASame] = await Promise.all([
    hashClientIp(clientA, eoEnv),
    hashClientIp(clientB, eoEnv),
    hashClientIp(clientASame, eoEnv),
  ]);
  assert.notEqual(hashA, hashB);
  assert.equal(hashA, hashASame);

  // 4. Valid secret with malformed, whitespace-only, or oversized (>64 chars) EO-Connecting-IP safely falls back to CF-Connecting-IP
  for (const badIp of ['', '   ', '203.0.113.1 203.0.113.2', '203.0.113.1, 10.0.0.1', '203.0.113.1;drop', '1'.repeat(65)]) {
    const badReq = mkReq({
      'CF-Connecting-IP': cfNodeIp,
      'EO-Connecting-IP': badIp,
      'X-PRTS-EO-Secret': 'eo-origin-secret-v1',
    });
    assert.equal(getClientIp(badReq, eoEnv), cfNodeIp);
  }

  // 5. Turnstile verification in handleSendEmailCode forwards resolved EO-Connecting-IP as remoteip
  const { send } = sqlitePlazaFixture({
    EO_ORIGIN_SECRET: 'eo-origin-secret-v1',
    TURNSTILE_SECRET: 'turnstile-secret-test',
  });
  const turnstilePayloads = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      turnstilePayloads.push(new URLSearchParams(init.body));
      return Response.json({ success: true });
    }
    return Response.json({ EnvId: 'ok' });
  });
  const resp = await send('/v1/auth/email/send-code', {
    method: 'POST',
    headers: {
      'CF-Connecting-IP': cfNodeIp,
      'EO-Connecting-IP': '203.0.113.88',
      'X-PRTS-EO-Secret': 'eo-origin-secret-v1',
    },
    body: JSON.stringify({ email: 'eo-test@qq.com', purpose: 'register', turnstileToken: 'tok-ok' }),
  });
  assert.equal(resp.status, 200);
  assert.equal(turnstilePayloads.length, 1);
  assert.equal(turnstilePayloads[0].get('remoteip'), '203.0.113.88');
});

test('Board posts: public browse, category attachment rules, votes sorting, comments, super-admin pin/reply, and shared R2 cleanup', async (t) => {
  const { send, db, env, r2Map } = sqlitePlazaFixture({ BOARD_POST_COOLDOWN_MS: '0', BOARD_COMMENT_COOLDOWN_MS: '0' });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });
  const author = await registerTestUser(send, db, 'board@qq.com', '留言玩家', sentEmails);
  const guestUser = await registerTestUser(send, db, 'reader@qq.com', '热心读者', sentEmails);
  const admin = await registerTestUser(send, db, 'qingshihen@gmail.com', '管理员', sentEmails);
  const posts = '/v1/board/posts';
  async function call(method, path, user, body, status = 200, error) {
    const response = await send(path, {
      method, headers: user ? { Authorization: 'Bearer ' + user.token } : {},
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ': ' + JSON.stringify(result));
    if (error) assert.equal(result.error, error);
    return result;
  }
  const submit = (body, status = 201, error) => call('POST', posts, author, body, status, error);
  const chat = { category: 'chat', title: '序列I开荒真好玩' };
  assert.deepEqual(await call('GET', posts), { ok: true, isAdmin: false, counts: { all: 0, chat: 0, suggest: 0, bug: 0 }, total: 0, posts: [] });
  await call('POST', posts, null, chat, 401, 'unauthorized');
  await submit({ ...chat, title: '短' }, 400, 'invalid_title');
  await submit({ ...chat, content: '代练' }, 400, 'invalid_content');
  await submit({ ...chat, category: 'other' }, 400, 'invalid_category');
  await submit({ ...chat, content: '字'.repeat(11000) }, 413, 'payload_too_large');
  const p1 = (await submit(chat)).post;
  assert.deepEqual(p1, {
    id: p1.id, authorId: author.user.id, authorNickname: '留言玩家', ...chat,
    content: '', attachments: [], clientMeta: {}, pinned: false, status: '',
    adminReply: '', repliedBy: null, repliedAt: null, voteCount: 0, commentCount: 0,
    viewerVoted: false, createdAt: p1.createdAt, updatedAt: p1.createdAt,
  });
  assert.match(p1.id, /^bp-[A-Za-z0-9_-]{12}$/);
  assert.ok(Number.isFinite(Date.parse(p1.createdAt)));
  env.BOARD_POST_COOLDOWN_MS = '45000';
  await submit(chat, 429, 'post_cooldown');
  env.BOARD_POST_COOLDOWN_MS = '0';

  async function upload(bytes, contentType) {
    const res = await send('/v1/tickets/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + author.token, 'Content-Type': contentType },
      body: new Uint8Array(bytes),
    });
    assert.equal(res.status, 201);
    return (await res.json()).key;
  }
  const key = await upload([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13], 'image/png');
  const video = await upload([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 'video/mp4');
  const attachment = { key, name: '反馈.png' };
  const bug = { category: 'bug', title: '显示异常', content: '进度 50%_\\ 测试', clientMeta: { platform: 'win' }, attachments: [attachment] };
  await submit({ ...chat, attachments: [attachment] }, 400, 'chat_no_attachments');
  await submit({ ...bug, attachments: [{ key: video }] }, 400, 'invalid_attachment');
  await submit({ ...bug, attachments: [attachment, attachment] }, 400, 'invalid_attachment');
  await submit({ ...bug, attachments: [attachment, attachment, attachment] }, 400, 'too_many_attachments');
  await submit({ ...bug, attachments: [{ key: 'tk-' + 'f'.repeat(64) + '.jpg' }] }, 400, 'attachment_not_found');
  const p2 = (await submit(bug)).post;
  assert.equal(p2.status, 'open');
  assert.deepEqual(p2.clientMeta, bug.clientMeta);
  assert.deepEqual(p2.attachments, [{ ...attachment, kind: 'image', contentType: 'image/png', size: 12, url: 'https://cdn.prts325.top/media/' + key }]);
  const suggestion = (await call('POST', posts, admin, { category: 'suggest', title: '增加筛选' }, 201)).post;
  assert.equal(suggestion.status, 'open');
  env.MAX_DAILY_BOARD_POSTS = '2';
  await submit(chat, 429, 'board_daily_limit');
  const counts = { all: 3, chat: 1, bug: 1, suggest: 1 };
  const filtered = await call('GET', posts + '?category=bug&q=' + encodeURIComponent('%_\\'));
  assert.deepEqual(filtered.counts, counts);
  assert.equal(filtered.total, 1);
  assert.deepEqual(filtered.posts.map(p => p.id), [p2.id]);
  assert.equal((await call('GET', posts + '?category=chat&q=%25')).total, 0);
  const page = await call('GET', posts + '?category=all&sort=latest&limit=1&offset=1');
  const latestIds = [p1, p2, suggestion].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(p => p.id);
  assert.equal(page.total, 3);
  assert.deepEqual(page.posts.map(p => p.id), latestIds.slice(1, 2));

  const chatPath = posts + '/' + p1.id;
  const bugPath = posts + '/' + p2.id;
  for (const voted of [true, false, true]) {
    assert.deepEqual(await call('POST', bugPath + '/vote', author), { ok: true, postId: p2.id, voted, voteCount: Number(voted) });
  }
  await call('PATCH', chatPath, author, { pinned: true }, 403, 'forbidden');
  await call('PATCH', chatPath, admin, {}, 400, 'empty_patch');
  await call('PATCH', chatPath, admin, { status: 'unknown' }, 400, 'invalid_status');
  await call('PATCH', chatPath, admin, { adminReply: '字'.repeat(2001) }, 400, 'reply_too_long');
  const pinned = (await call('PATCH', chatPath, admin, { pinned: true, status: 'wip', adminReply: '已排期开发' })).post;
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.voteCount, 0);
  assert.equal(pinned.status, 'wip');
  assert.equal(pinned.adminReply, '已排期开发');
  assert.equal(pinned.repliedBy, '管理员');
  assert.equal(pinned.repliedAt, pinned.updatedAt);
  const anonymous = await call('GET', posts + '?sort=votes');
  assert.deepEqual(anonymous.posts.map(p => p.id), [p1.id, p2.id, suggestion.id]);
  assert.ok(anonymous.posts.every(p => p.viewerVoted === false));
  const member = await call('GET', posts + '?sort=votes', author);
  assert.deepEqual(member.posts.map(p => p.viewerVoted), [false, true, false]);
  assert.equal((await call('GET', posts, admin)).isAdmin, true);
  await call('DELETE', chatPath, author, undefined, 403, 'forbidden');
  await call('DELETE', bugPath, guestUser, undefined, 403, 'forbidden');

  const commentsPath = bugPath + '/comments';
  const reply = { content: '遇到了同样的问题' };
  await call('POST', commentsPath, null, reply, 401, 'unauthorized');
  await call('POST', commentsPath, author, { content: '' }, 400, 'invalid_content');
  const first = await call('POST', commentsPath, author, reply, 201);
  assert.equal(first.commentCount, 1);
  assert.deepEqual(first.comment, {
    id: first.comment.id, postId: p2.id, authorId: author.user.id, authorNickname: '留言玩家',
    isAdmin: false, content: reply.content, createdAt: first.comment.createdAt,
  });
  env.BOARD_COMMENT_COOLDOWN_MS = '15000';
  await call('POST', commentsPath, author, reply, 429, 'comment_cooldown');
  env.BOARD_COMMENT_COOLDOWN_MS = '0';
  env.MAX_DAILY_BOARD_COMMENTS = '1';
  await call('POST', commentsPath, author, reply, 429, 'comment_daily_limit');
  await call('PATCH', bugPath, admin, { status: 'closed' });
  await call('POST', commentsPath, author, reply, 403, 'post_closed');
  const second = await call('POST', commentsPath, admin, { content: '收到' }, 201);
  assert.equal(second.comment.isAdmin, true);
  assert.equal(second.commentCount, 2);
  const ordered = [first.comment, second.comment]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const orderedAnon = ordered.map(c => ({ ...c, authorId: '' }));
  assert.deepEqual(await call('GET', commentsPath), { ok: true, postId: p2.id, comments: orderedAnon, total: 2, hasMore: false });
  const orderedForAuthor = ordered.map(c => ({ ...c, authorId: c.authorId === author.user.id ? author.user.id : '' }));
  assert.deepEqual(await call('GET', commentsPath, author), { ok: true, postId: p2.id, comments: orderedForAuthor, total: 2, hasMore: false });
  assert.deepEqual(await call('GET', commentsPath, admin), { ok: true, postId: p2.id, comments: ordered, total: 2, hasMore: false });
  const commentPath = '/v1/board/comments/' + first.comment.id;
  await call('DELETE', commentPath, guestUser, undefined, 403, 'forbidden');
  assert.deepEqual(await call('DELETE', commentPath, author), { ok: true, id: first.comment.id, postId: p2.id, commentCount: 1 });
  assert.equal((await call('GET', posts + '?category=bug')).posts[0].commentCount, 1);
  const cleared = (await call('PATCH', chatPath, admin, { adminReply: '' })).post;
  assert.equal(cleared.adminReply, '');
  assert.equal(cleared.repliedAt, null);
  assert.equal(cleared.repliedBy, null);
  assert.equal(cleared.status, 'wip');
  assert.equal(cleared.pinned, true);
  db.prepare("UPDATE users SET status = 'banned' WHERE id = ?").run(guestUser.user.id);
  for (const [path, body] of [[posts, chat], [bugPath + '/vote', undefined], [commentsPath, reply]]) {
    await call('POST', path, guestUser, body, 403, 'user_banned');
  }

  const ticket = (await call('POST', '/v1/tickets', author, {
    category: 'bug', title: '私密工单', description: '同图用于公开反馈', attachments: [attachment],
  }, 201)).ticket;
  const mediaRow = () => db.prepare('SELECT key FROM media_objects WHERE key = ?').get(key);
  await call('DELETE', '/v1/tickets/' + ticket.id, author);
  assert.equal(r2Map.has(key), true);
  assert.equal(mediaRow().key, key);
  assert.deepEqual(await call('DELETE', bugPath, author), { ok: true, id: p2.id });
  assert.equal(r2Map.has(key), false);
  assert.equal(mediaRow(), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM board_votes WHERE post_id = ?').get(p2.id).cnt, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM board_comments WHERE post_id = ?').get(p2.id).cnt, 0);
  await call('GET', commentsPath, null, undefined, 404, 'not_found');
  await call('DELETE', chatPath, admin);
});

test('Board & tickets enforce private no-store headers, anonymize authorId/clientMeta, sanitize metadata, and tolerate R2 delete errors', async (t) => {
  const { send, db, env } = sqlitePlazaFixture({ BOARD_POST_COOLDOWN_MS: '0', BOARD_COMMENT_COOLDOWN_MS: '0' });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const author = await registerTestUser(send, db, 'sec1@qq.com', '安全测试甲', sentEmails);
  const reader = await registerTestUser(send, db, 'sec2@qq.com', '安全测试乙', sentEmails);
  const admin = await registerTestUser(send, db, 'qingshihen@gmail.com', '超管测试', sentEmails);

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);
  const up = await send('/v1/tickets/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}`, 'Content-Type': 'image/png' },
    body: pngBytes,
  });
  assert.equal(up.status, 201);
  const mediaKey = (await up.json()).key;

  // Blocked clientMeta & attachment name rejected on both board posts and tickets
  const badMetaPost = await send('/v1/board/posts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ category: 'bug', title: '测试环境敏感词', clientMeta: { note: '专业代练' } }),
  });
  assert.equal(badMetaPost.status, 400);
  assert.equal((await badMetaPost.json()).error, 'content_blocked');

  const badNamePost = await send('/v1/board/posts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({
      category: 'bug',
      title: '测试附件名敏感词',
      attachments: [{ key: mediaKey, name: '买外挂截图.png' }],
    }),
  });
  assert.equal(badNamePost.status, 400);
  assert.equal((await badNamePost.json()).error, 'content_blocked');

  const badMetaTicket = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ category: 'bug', title: '工单环境敏感词', description: '详细描述内容够长', clientMeta: { os: '外挂出售' } }),
  });
  assert.equal(badMetaTicket.status, 400);
  assert.equal((await badMetaTicket.json()).error, 'content_blocked');

  const badNameTicket = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({
      category: 'bug',
      title: '工单附件敏感词',
      description: '详细描述内容够长',
      attachments: [{ key: mediaKey, name: '加vx联系.png' }],
    }),
  });
  assert.equal(badNameTicket.status, 400);
  assert.equal((await badNameTicket.json()).error, 'content_blocked');

  // Create valid post with control chars and >120 char clientMeta value
  const longMeta = 'a\u0007b'.repeat(70);
  const postRes = await send('/v1/board/posts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({
      category: 'bug',
      title: '隐私与截断校验',
      attachments: [{ key: mediaKey, name: '正常\u0000截图.png' }],
      clientMeta: { platform: 'win\u0007', longField: longMeta },
    }),
  });
  assert.equal(postRes.status, 201);
  const createdPost = (await postRes.json()).post;
  assert.equal(createdPost.authorId, author.user.id);
  assert.equal(createdPost.clientMeta.platform, 'win');
  assert.equal(createdPost.clientMeta.longField.length, 120);
  assert.equal(createdPost.attachments[0].name, '正常截图.png');

  // Private no-store & Vary headers + anonymization for guest vs non-author vs author vs admin
  const guestPostsRes = await send('/v1/board/posts');
  assert.equal(guestPostsRes.status, 200);
  assert.equal(guestPostsRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(guestPostsRes.headers.get('Vary'), 'Authorization');
  const guestPosts = await guestPostsRes.json();
  assert.equal(guestPosts.posts[0].authorId, '');
  assert.deepEqual(guestPosts.posts[0].clientMeta, {});

  const guestPath = '/v1/board/posts?guest=1&category=bug&sort=votes&limit=40&offset=0';
  const publicList = await send(guestPath);
  assert.equal(publicList.headers.get('Cache-Control'), 'public, max-age=0, s-maxage=60');
  assert.equal(publicList.headers.get('Vary'), 'Authorization, Cookie');
  assert.deepEqual(await publicList.json(), guestPosts);
  const filtered = await (await send(`${guestPath}&q=unmatched`)).json();
  assert.equal(filtered.total, 0);
  assert.equal(filtered.counts.bug, 1);
  for (const headers of [{ Cookie: 'session=x' }, { Authorization: 'Bearer invalid' }, { Authorization: '' }]) {
    const privateList = await send(guestPath, { headers });
    assert.equal(privateList.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await privateList.json(), guestPosts);
  }
  const signedIn = await send(guestPath, { headers: { Authorization: `Bearer ${author.token}` } });
  assert.equal(signedIn.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await signedIn.json()).posts[0].clientMeta.platform, 'win');
  assert.deepEqual(await (await send(guestPath)).json(), guestPosts);

  const otherUserPosts = await (await send('/v1/board/posts', { headers: { Authorization: `Bearer ${reader.token}` } })).json();
  assert.equal(otherUserPosts.posts[0].authorId, '');
  assert.deepEqual(otherUserPosts.posts[0].clientMeta, {});

  const authorPosts = await (await send('/v1/board/posts', { headers: { Authorization: `Bearer ${author.token}` } })).json();
  assert.equal(authorPosts.posts[0].authorId, author.user.id);
  assert.equal(authorPosts.posts[0].clientMeta.platform, 'win');

  const adminPosts = await (await send('/v1/board/posts', { headers: { Authorization: `Bearer ${admin.token}` } })).json();
  assert.equal(adminPosts.posts[0].authorId, author.user.id);
  assert.equal(adminPosts.posts[0].clientMeta.platform, 'win');

  const commentsRes = await send(`/v1/board/posts/${createdPost.id}/comments`);
  assert.equal(commentsRes.status, 200);
  assert.equal(commentsRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(commentsRes.headers.get('Vary'), 'Authorization');

  const ticketRes = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ category: 'bug', title: '测试工单头', description: '检查响应缓存头是否合规' }),
  });
  assert.equal(ticketRes.status, 201);
  assert.equal(ticketRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(ticketRes.headers.get('Vary'), 'Authorization');
  const tkId = (await ticketRes.json()).ticket.id;

  const ticketListRes = await send('/v1/tickets', { headers: { Authorization: `Bearer ${author.token}` } });
  assert.equal(ticketListRes.status, 200);
  assert.equal(ticketListRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(ticketListRes.headers.get('Vary'), 'Authorization');

  // Ticket PATCH validates body size <= 32768 and strips control chars in adminReply
  const bigPatch = await send(`/v1/tickets/${tkId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin.token}` },
    body: JSON.stringify({ adminReply: 'x'.repeat(33000) }),
  });
  assert.equal(bigPatch.status, 413);

  const cleanPatch = await send(`/v1/tickets/${tkId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin.token}` },
    body: JSON.stringify({ status: 'resolved', adminReply: '已\u0007修复' }),
  });
  assert.equal(cleanPatch.status, 200);
  assert.equal((await cleanPatch.json()).ticket.adminReply, '已修复');

  // R2 delete error does not cause DELETE /v1/board/posts/:id to fail with 500
  const origMediaDelete = env.MEDIA.delete.bind(env.MEDIA);
  env.MEDIA.delete = async () => { throw new Error('R2 temporary outage'); };
  t.after(() => { env.MEDIA.delete = origMediaDelete; });
  const delPostRes = await send(`/v1/board/posts/${createdPost.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${author.token}` },
  });
  assert.equal(delPostRes.status, 200);
  assert.deepEqual(await delPostRes.json(), { ok: true, id: createdPost.id });
  assert.equal(db.prepare('SELECT key FROM media_objects WHERE key = ?').get(mediaKey)?.key, mediaKey);
});

test('Board posts & comments enforce atomic concurrent rate limits, idempotent voting, and latest-100 comment window', async (t) => {
  const { send, db, env } = sqlitePlazaFixture({
    BOARD_POST_COOLDOWN_MS: '45000',
    BOARD_COMMENT_COOLDOWN_MS: '15000',
    MAX_DAILY_BOARD_POSTS: '2',
    MAX_DAILY_BOARD_COMMENTS: '2',
  });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const user = await registerTestUser(send, db, 'conc@qq.com', '并发玩家', sentEmails);

  // 1. Concurrent board post creation respects cooldown (only 1 succeeds out of 4)
  const concurrentPosts = await Promise.all(
    Array.from({ length: 4 }, (_, i) => send('/v1/board/posts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ category: 'chat', title: `并发帖子${i}` }),
    })),
  );
  assert.deepEqual(concurrentPosts.map(r => r.status).sort(), [201, 429, 429, 429]);
  const postId = (await concurrentPosts.find(r => r.status === 201).json()).post.id;

  // Disable cooldown and test concurrent daily limit (max 2 -> only 1 more succeeds)
  env.BOARD_POST_COOLDOWN_MS = '0';
  const concurrentDailyPosts = await Promise.all(
    Array.from({ length: 4 }, (_, i) => send('/v1/board/posts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ category: 'chat', title: `限额帖子${i}` }),
    })),
  );
  assert.deepEqual(concurrentDailyPosts.map(r => r.status).sort(), [201, 429, 429, 429]);
  assert.equal(db.prepare('SELECT count FROM rate_limits WHERE actor_id = ?').get('board_post:' + user.user.id).count, 2);

  // 2. Concurrent comments respect cooldown and daily limit
  const concurrentComments = await Promise.all(
    Array.from({ length: 4 }, (_, i) => send(`/v1/board/posts/${postId}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ content: `并发评论${i}` }),
    })),
  );
  assert.deepEqual(concurrentComments.map(r => r.status).sort(), [201, 429, 429, 429]);

  env.BOARD_COMMENT_COOLDOWN_MS = '0';
  const concurrentDailyComments = await Promise.all(
    Array.from({ length: 4 }, (_, i) => send(`/v1/board/posts/${postId}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ content: `限额评论${i}` }),
    })),
  );
  assert.deepEqual(concurrentDailyComments.map(r => r.status).sort(), [201, 429, 429, 429]);
  assert.equal(db.prepare('SELECT count FROM rate_limits WHERE actor_id = ?').get('board_comment:' + user.user.id).count, 2);

  // 3. Concurrent toggle votes do not throw 500, and explicit { voted } is idempotent
  const concurrentToggleVotes = await Promise.all(
    Array.from({ length: 5 }, () => send(`/v1/board/posts/${postId}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}` },
    })),
  );
  assert.ok(concurrentToggleVotes.every(r => r.status === 200));

  const v1 = await send(`/v1/board/posts/${postId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ voted: true }),
  });
  assert.equal(v1.status, 200);
  assert.deepEqual(await v1.json(), { ok: true, postId, voted: true, voteCount: 1 });

  const v2 = await send(`/v1/board/posts/${postId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ voted: true }),
  });
  assert.equal(v2.status, 200);
  assert.deepEqual(await v2.json(), { ok: true, postId, voted: true, voteCount: 1 });

  const vOff = await send(`/v1/board/posts/${postId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ voted: false }),
  });
  assert.equal(vOff.status, 200);
  assert.deepEqual(await vOff.json(), { ok: true, postId, voted: false, voteCount: 0 });

  // Vote per-minute rate limit returns 429 once threshold is exceeded
  env.MAX_MINUTE_BOARD_VOTES = '8';
  const throttled = await send(`/v1/board/posts/${postId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ voted: true }),
  });
  assert.equal(throttled.status, 429);
  assert.equal((await throttled.json()).error, 'vote_rate_limited');
  delete env.MAX_MINUTE_BOARD_VOTES;

  // 4. More than 100 comments: returns latest 100 ordered chronologically ascending
  db.prepare('DELETE FROM board_comments WHERE post_id = ?').run(postId);
  const baseTime = Date.parse('2026-12-04T00:00:00.000Z');
  const insertComment = db.prepare(
    'INSERT INTO board_comments (id, post_id, author_id, author_nickname, is_admin, content, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
  );
  for (let i = 1; i <= 105; i++) {
    insertComment.run(
      `bc-bulk-${String(i).padStart(3, '0')}`,
      postId,
      user.user.id,
      '并发玩家',
      `第${i}条回复`,
      new Date(baseTime + i * 1000).toISOString(),
    );
  }
  const list100 = await (await send(`/v1/board/posts/${postId}/comments`)).json();
  assert.equal(list100.comments.length, 100);
  assert.equal(list100.total, 105);
  assert.equal(list100.hasMore, true);
  assert.equal(list100.comments[0].content, '第6条回复');
  assert.equal(list100.comments[99].content, '第105条回复');

  const listOlder = await (await send(`/v1/board/posts/${postId}/comments?offset=100`)).json();
  assert.equal(listOlder.comments.length, 5);
  assert.equal(listOlder.total, 105);
  assert.equal(listOlder.hasMore, false);
  assert.equal(listOlder.comments[0].content, '第1条回复');
  assert.equal(listOlder.comments[4].content, '第5条回复');
});

test('Updating nickname syncs across comps, comp_comments, board, and tickets with SQL updated_at for incremental ?since=, and worker catches unhandled errors with CORS 500', async (t) => {
  const { send, db, env } = sqlitePlazaFixture({ BOARD_POST_COOLDOWN_MS: '0', BOARD_COMMENT_COOLDOWN_MS: '0' });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const author = await registerTestUser(send, db, 'rename1@qq.com', '旧昵称甲', sentEmails);
  const replier = await registerTestUser(send, db, 'rename2@qq.com', '回复者乙', sentEmails);

  const compRes = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '改名同步测试阵容', strategistNote: '原创测试备注' }) }),
  });
  assert.equal(compRes.status, 201);
  const compId = (await compRes.json()).item.id;

  const c1Res = await send(`/v1/comps/${compId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ content: '作者原名评论' }),
  });
  assert.equal(c1Res.status, 201);
  const c1Id = (await c1Res.json()).item.id;

  const c2Res = await send(`/v1/comps/${compId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${replier.token}` },
    body: JSON.stringify({ content: '回复作者', parentId: c1Id }),
  });
  assert.equal(c2Res.status, 201);

  const boardPostRes = await send('/v1/board/posts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ category: 'chat', title: '改名前的留言' }),
  });
  assert.equal(boardPostRes.status, 201);
  const boardPostId = (await boardPostRes.json()).post.id;

  const boardCommentRes = await send(`/v1/board/posts/${boardPostId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ content: '改名前的跟评' }),
  });
  assert.equal(boardCommentRes.status, 201);

  const ticketRes = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ category: 'bug', title: '改名前的工单', description: '检查工单昵称同步' }),
  });
  assert.equal(ticketRes.status, 201);

  // Wait briefly so SQL strftime('...%fZ', 'now') is strictly greater than beforeRename
  await new Promise(resolve => setTimeout(resolve, 25));
  const beforeRename = new Date().toISOString();
  await new Promise(resolve => setTimeout(resolve, 25));

  const profRes = await send('/v1/auth/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${author.token}` },
    body: JSON.stringify({ nickname: '新昵称甲' }),
  });
  assert.equal(profRes.status, 200);
  assert.equal(profRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(profRes.headers.get('Vary'), 'Authorization');
  const profJson = await profRes.json();
  assert.equal(profJson.user.nickname, '新昵称甲');
  assert.equal(profJson.user.isAdmin, false);
  const storedJson = JSON.parse(db.prepare('SELECT comp_json FROM comps WHERE id = ?').get(compId).comp_json);
  assert.equal(storedJson.author.nickname, '新昵称甲');

  // Incremental ?since= sync picks up renamed comp with new authorNickname
  const deltaSync = await (await send(`/v1/comps/sync?since=${encodeURIComponent(beforeRename)}`)).json();
  const syncedComp = deltaSync.items.find(it => it.id === compId);
  assert.ok(syncedComp);
  assert.equal(syncedComp.authorNickname, '新昵称甲');

  const compComments = await (await send(`/v1/comps/${compId}/comments`)).json();
  assert.equal(compComments.items.find(c => c.id === c1Id).authorNickname, '新昵称甲');
  assert.equal(compComments.items.find(c => c.parentId === c1Id).replyToNickname, '新昵称甲');

  const boardPosts = await (await send('/v1/board/posts')).json();
  assert.equal(boardPosts.posts.find(p => p.id === boardPostId).authorNickname, '新昵称甲');

  const boardComments = await (await send(`/v1/board/posts/${boardPostId}/comments`)).json();
  assert.equal(boardComments.comments[0].authorNickname, '新昵称甲');

  const tickets = await (await send('/v1/tickets', { headers: { Authorization: `Bearer ${author.token}` } })).json();
  assert.equal(tickets.tickets[0].authorNickname, '新昵称甲');

  // Unhandled async rejection in worker returns 500 JSON with CORS header
  const origPrepare = env.DB.prepare;
  env.DB.prepare = () => ({
    bind: () => ({
      first: async () => { throw new Error('boom db'); },
      all: async () => { throw new Error('boom db'); },
      run: async () => { throw new Error('boom db'); },
    }),
    first: async () => { throw new Error('boom db'); },
    all: async () => { throw new Error('boom db'); },
    run: async () => { throw new Error('boom db'); },
  });
  t.after(() => { env.DB.prepare = origPrepare; });
  const errRes = await send('/v1/board/posts');
  assert.equal(errRes.status, 500);
  assert.equal(errRes.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(errRes.headers.get('Cache-Control'), 'no-store');
  assert.equal((await errRes.json()).error, 'internal_error');
});

test('Round 2A security & concurrency: moderation bypasses, private cache headers, atomic votes/comments/tickets/register, 3-level rename, and season cache invalidation', async (t) => {
  const { send, db, env } = sqlitePlazaFixture({ BOARD_POST_COOLDOWN_MS: '0', MAX_DAILY_TICKETS: '5' });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const store = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) {
        const entry = store.get(typeof req === 'string' ? req : req.url);
        return entry ? entry.clone() : undefined;
      },
      async put(req, resp) {
        store.set(typeof req === 'string' ? req : req.url, resp.clone());
      },
      async delete(req) {
        return store.delete(typeof req === 'string' ? req : req.url);
      },
    },
  };
  t.after(() => {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  });

  const u1 = await registerTestUser(send, db, 'r2a1@qq.com', '二轮用户甲', sentEmails);
  const u2 = await registerTestUser(send, db, 'r2a2@qq.com', '二轮用户乙', sentEmails);
  const u3 = await registerTestUser(send, db, 'r2a3@qq.com', '二轮用户丙', sentEmails);

  // 1. NFKC + invisible format character moderation evasion blocked across board/register
  for (const bad of ['代\u2060练', '傻\u00AD逼', '赌\uFE0F博', 'ｎｍｓｌ', '加ｖｘ']) {
    const res = await send('/v1/board/posts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ category: 'chat', title: `测试 ${bad}` }),
    });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
  }

  // 2. Register with taken nickname does not burn verification code
  await send('/v1/auth/email/send-code', {
    method: 'POST',
    body: JSON.stringify({ email: 'r2a-keepcode@qq.com', purpose: 'register' }),
  });
  const keepCode = /\b(\d{6})\b/.exec(sentEmails.at(-1).text)[1];
  const clashReg = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'r2a-keepcode@qq.com', code: keepCode, password: 'Password123', nickname: '二轮用户甲' }),
  });
  assert.equal(clashReg.status, 409);
  // Simulate concurrent nickname clash inside DB.batch after pre-check passes -> transaction rolls back and keeps code unused!
  const origDbPrepare = env.DB.prepare.bind(env.DB);
  let racedOnce = false;
  env.DB.prepare = (sql) => {
    const stmt = origDbPrepare(sql);
    if (!racedOnce && sql.includes('SELECT id FROM users WHERE nickname_key = ?')) {
      return {
        ...stmt,
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            async first() {
              const res = await bound.first();
              if (!racedOnce && args[0] === '并发抢注昵称') {
                racedOnce = true;
                db.prepare(`INSERT INTO users (id, email, nickname, nickname_key, password_hash, status, created_at)
                  VALUES ('u_race_winner', 'race_winner@qq.com', '并发抢注昵称', '并发抢注昵称', 'hash', 'active', ?)`).run(new Date().toISOString());
              }
              return res;
            },
          };
        },
      };
    }
    return stmt;
  };
  t.after(() => { env.DB.prepare = origDbPrepare; });
  const batchRaceClash = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'r2a-keepcode@qq.com', code: keepCode, password: 'Password123', nickname: '并发抢注昵称' }),
  });
  env.DB.prepare = origDbPrepare;
  assert.equal(batchRaceClash.status, 409);
  assert.equal((await batchRaceClash.json()).error, 'nickname_taken');
  const rowCode = db.prepare('SELECT used FROM email_codes WHERE email = ? ORDER BY id DESC LIMIT 1').get('r2a-keepcode@qq.com');
  assert.equal(rowCode.used, 0);
  const okReg = await send('/v1/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'r2a-keepcode@qq.com', code: keepCode, password: 'Password123', nickname: '二轮留码成功' }),
  });
  assert.equal(okReg.status, 201);

  // 3. Private Cache-Control + Vary: Authorization on me / comp detail / comp comments / profile
  const hash = 'c'.repeat(64);
  const legacyCompPayload = makeValidLineup({ title: '双域名与缓存头测试', strategistNote: '测试注' });
  legacyCompPayload.summary.referenceImageUrl = `https://cdn.arknightsprts.ggff.net/media/${hash}.webp`;
  legacyCompPayload.summary.referenceImageSource = 'custom';
  const cRes = await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: legacyCompPayload }),
  });
  assert.equal(cRes.status, 201);
  const createdComp = (await cRes.json()).item;
  assert.equal(createdComp.lineup.summary.referenceImageUrl, `https://cdn.prts325.top/media/${hash}.webp`);

  for (const path of ['/v1/auth/me', `/v1/comps/${createdComp.id}`, `/v1/comps/${createdComp.id}/comments`]) {
    const r = await send(path, { headers: { Authorization: `Bearer ${u1.token}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(r.headers.get('Vary'), 'Authorization');
  }

  // 4. Concurrent comp votes & comment votes never throw 500; soft-deleted comp cannot be resurrected by vote
  const concurrentCompVotes = await Promise.all(
    Array.from({ length: 5 }, () => send(`/v1/comps/${createdComp.id}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ kind: 'upvote' }),
    })),
  );
  assert.ok(concurrentCompVotes.every(r => r.status === 200));

  // Concurrent comment creation respects 30-min cooldown atomically (1 succeeds, 3 return 429)
  const concurrentCompComments = await Promise.all(
    Array.from({ length: 4 }, (_, i) => send(`/v1/comps/${createdComp.id}/comments`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ content: `并发阵容评论${i}` }),
    })),
  );
  assert.deepEqual(concurrentCompComments.map(r => r.status).sort(), [201, 429, 429, 429]);
  const rootCommentId = (await concurrentCompComments.find(r => r.status === 201).json()).item.id;

  const concurrentCommentVotes = await Promise.all(
    Array.from({ length: 5 }, () => send(`/v1/comments/${rootCommentId}/vote`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ kind: 'upvote' }),
    })),
  );
  assert.ok(concurrentCommentVotes.every(r => r.status === 200));

  const authorVote = await send(`/v1/comments/${rootCommentId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  });
  assert.equal(authorVote.status, 200);

  // Comp comments stay private on legacy guest URLs; only the explicit guest key is public.
  const legacyGuestComments = await send(`/v1/comps/${createdComp.id}/comments`);
  assert.equal(legacyGuestComments.status, 200);
  assert.equal(legacyGuestComments.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(legacyGuestComments.headers.get('Vary'), 'Authorization');
  const explicitGuestComments = await send(`/v1/comps/${createdComp.id}/comments?guest=1`);
  assert.equal(explicitGuestComments.status, 200);
  assert.equal(explicitGuestComments.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=120, stale-while-revalidate=300');
  assert.equal(explicitGuestComments.headers.get('Vary'), 'Authorization');
  const explicitGuestItems = (await explicitGuestComments.json()).items;
  const explicitGuestItem = explicitGuestItems.find(c => c.id === rootCommentId);
  assert.equal(explicitGuestItem.isMine, false);
  assert.equal(explicitGuestItem.viewerLiked, false);
  const authenticatedGuestComments = await send(`/v1/comps/${createdComp.id}/comments?guest=1`, {
    headers: { Authorization: `Bearer ${u1.token}` },
  });
  assert.equal(authenticatedGuestComments.status, 200);
  assert.equal(authenticatedGuestComments.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(authenticatedGuestComments.headers.get('Vary'), 'Authorization');
  const authenticatedGuestItem = (await authenticatedGuestComments.json()).items.find(c => c.id === rootCommentId);
  assert.equal(authenticatedGuestItem.isMine, true);
  assert.equal(authenticatedGuestItem.viewerLiked, true);

  // 5. 3-level flattened reply nickname update + profile no-op + rate limit + season cache invalidation on comment delete
  const reply1 = await (await send(`/v1/comps/${createdComp.id}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ content: '二楼回复一楼', parentId: rootCommentId }),
  })).json();
  const reply2 = await (await send(`/v1/comps/${createdComp.id}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}` },
    body: JSON.stringify({ content: '三楼回复二楼', parentId: reply1.item.id }),
  })).json();
  assert.equal(reply2.item.parentId, rootCommentId);
  assert.equal(reply2.item.replyToNickname, '二轮用户乙');

  // Same-nickname no-op does not hit rate limit
  for (let i = 0; i < 6; i++) {
    const noopRes = await send('/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ nickname: '二轮用户乙' }),
    });
    assert.equal(noopRes.status, 200);
  }
  const renameU2 = await send('/v1/auth/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ nickname: '二轮新乙' }),
  });
  assert.equal(renameU2.status, 200);
  const commentsAfterRename = await (await send(`/v1/comps/${createdComp.id}/comments`)).json();
  assert.equal(commentsAfterRename.items.find(c => c.id === reply2.item.id).replyToNickname, '二轮新乙');

  // Profile update rate limit (> 5/min -> 429)
  for (let i = 1; i <= 4; i++) {
    assert.equal((await send('/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ nickname: `二轮新乙${i}` }),
    })).status, 200);
  }
  assert.equal((await send('/v1/auth/profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ nickname: '二轮超频乙' }),
  })).status, 429);

  // Warm season cache, delete reply2 -> season cache invalidated
  assert.equal((await send(`/v1/comps/sync?season=${encodeURIComponent(createdComp.seasonId)}`)).headers.get('X-PRTS-Cache'), 'MISS');
  assert.equal((await send(`/v1/comps/sync?season=${encodeURIComponent(createdComp.seasonId)}`)).headers.get('X-PRTS-Cache'), 'HIT');
  assert.equal((await send(`/v1/comments/${reply2.item.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${u3.token}` } })).status, 200);
  assert.equal((await send(`/v1/comps/sync?season=${encodeURIComponent(createdComp.seasonId)}`)).headers.get('X-PRTS-Cache'), 'MISS');

  // Soft-delete comp and ensure vote returns 404 and does not resurrect status='visible'
  assert.equal((await send(`/v1/comps/${createdComp.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${u1.token}` } })).status, 200);
  assert.equal(db.prepare('SELECT status FROM comps WHERE id = ?').get(createdComp.id).status, 'deleted');
  assert.equal((await send(`/v1/comps/${createdComp.id}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  })).status, 404);
  assert.equal(db.prepare('SELECT status FROM comps WHERE id = ?').get(createdComp.id).status, 'deleted');

  // 6. Concurrent tickets respect MAX_DAILY_TICKETS=5 & R2 failure keeps media_objects row
  const concurrentTickets = await Promise.all(
    Array.from({ length: 8 }, (_, i) => send('/v1/tickets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ category: 'bug', title: `并发工单${i}`, description: '并发工单限额验证文本' }),
    })),
  );
  assert.deepEqual(concurrentTickets.map(r => r.status).sort(), [201, 201, 201, 201, 201, 429, 429, 429]);

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]);
  const tkUp = await (await send('/v1/tickets/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}`, 'Content-Type': 'image/png' },
    body: pngBytes,
  })).json();
  const tkRes = await send('/v1/tickets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ category: 'bug', title: 'R2 删图故障工单', description: '验证 R2 删图失败时保留索引', attachments: [{ key: tkUp.key, name: 'err.png' }] }),
  });
  assert.equal(tkRes.status, 201);
  const tkId = (await tkRes.json()).ticket.id;
  const origMediaDelete = env.MEDIA.delete.bind(env.MEDIA);
  env.MEDIA.delete = async () => { throw new Error('R2 outage'); };
  t.after(() => { env.MEDIA.delete = origMediaDelete; });
  assert.equal((await send(`/v1/tickets/${tkId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${u2.token}` } })).status, 200);
  assert.equal(db.prepare('SELECT key FROM media_objects WHERE key = ?').get(tkUp.key)?.key, tkUp.key);
});

test('Plaza Round 2B hardening: orphan R2/media_objects safety, hidden comment/comp non-resurrection races, atomic concurrent comp rate limits, and deleted-comp update guard', async (t) => {
  const { send, db, env, r2Map } = sqlitePlazaFixture({
    MAX_5H_UPLOADS: '3',
    MAX_DAILY_UPLOADS: '10',
    MAX_MONTHLY_R2_CLASS_A: '1',
    HIDE_REPORT_THRESHOLD: '2',
  });
  t.after(() => db.close());
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sentEmails.push({ text: new URLSearchParams(init.body).get('TextBody') });
    return Response.json({ EnvId: 'ok' });
  });

  const u1 = await registerTestUser(send, db, 'r2b1@qq.com', '二审甲', sentEmails);
  const u2 = await registerTestUser(send, db, 'r2b2@qq.com', '二审乙', sentEmails);
  const u3 = await registerTestUser(send, db, 'r2b3@qq.com', '二审丙', sentEmails);
  const admin = await registerTestUser(send, db, 'qingshihen@gmail.com', '超管青', sentEmails);

  // (a) cleanupOrphanMedia preserves media_objects row when MEDIA.delete throws, and deletes free of Class A cap when MEDIA.delete succeeds
  const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
  const upRes = await send('/v1/media', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}`, 'Content-Type': 'image/webp' },
    body: webpBytes,
  });
  assert.equal(upRes.status, 201);
  const upJson = await upRes.json();
  assert.equal(r2Map.has(upJson.key), true);

  const imgLineup = makeValidLineup({ title: '图床容错测试阵', strategistNote: '图床容错备注' });
  imgLineup.summary.referenceImageUrl = upJson.url;
  const imgComp1 = await (await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}` },
    body: JSON.stringify({ lineup: imgLineup }),
  })).json();
  assert.equal(imgComp1.ok, true);

  const origMediaDelete = env.MEDIA.delete.bind(env.MEDIA);
  env.MEDIA.delete = async () => { throw new Error('R2 delete failed'); };
  const delFailRes = await send(`/v1/comps/${imgComp1.item.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${u3.token}` },
  });
  assert.equal(delFailRes.status, 200);
  assert.equal(db.prepare('SELECT key FROM media_objects WHERE key = ?').get(upJson.key)?.key, upJson.key);
  assert.equal(r2Map.has(upJson.key), true);

  // Restore MEDIA.delete; even with __global_r2_class_a__ already at MAX_MONTHLY_R2_CLASS_A=1, delete must still remove R2 object & media_objects row without incrementing Class A
  env.MEDIA.delete = origMediaDelete;
  const imgLineup2 = makeValidLineup({ title: '图床容错二号阵', strategistNote: '图床容错二号备注' });
  imgLineup2.summary.referenceImageUrl = upJson.url;
  const imgComp2 = await (await send('/v1/comps', {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}` },
    body: JSON.stringify({ lineup: imgLineup2 }),
  })).json();
  assert.equal(imgComp2.ok, true);

  const month = new Date().toISOString().slice(0, 7);
  const classABefore = db.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?')
    .get('__global_r2_class_a__', month).count;
  assert.equal(classABefore, 1);

  const delOkRes = await send(`/v1/comps/${imgComp2.item.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${u3.token}` },
  });
  assert.equal(delOkRes.status, 200);
  assert.equal(r2Map.has(upJson.key), false);
  assert.equal(db.prepare('SELECT key FROM media_objects WHERE key = ?').get(upJson.key), undefined);
  assert.equal(
    db.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?').get('__global_r2_class_a__', month).count,
    1,
  );

  // (c) Promise.all concurrent POST /v1/comps never exceeds MAX_5H_UPLOADS (3) or MAX_DAILY_UPLOADS (2)
  const batch5h = await Promise.all(
    Array.from({ length: 6 }, (_, i) => send('/v1/comps', {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ lineup: makeValidLineup({ title: `并发五小时阵${i}`, strategistNote: `并发五小时备注${i}` }) }),
    })),
  );
  assert.deepEqual(batch5h.map(r => r.status).sort(), [201, 201, 201, 429, 429, 429]);
  const rejected5h = await Promise.all(batch5h.filter(r => r.status === 429).map(r => r.json()));
  assert.ok(rejected5h.every(body => body.error === 'publish_rate_limited'));
  assert.equal(db.prepare(`SELECT COUNT(*) AS cnt FROM comps WHERE author_id = ?`).get(u1.user.id).cnt, 3);
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(db.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?').get(`comp:${u1.user.id}`, day).count, 3);

  env.MAX_5H_UPLOADS = '10';
  env.MAX_DAILY_UPLOADS = '2';
  const batchDaily = await Promise.all(
    Array.from({ length: 5 }, (_, i) => send('/v1/comps', {
      method: 'POST',
      headers: { Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ lineup: makeValidLineup({ title: `并发每日阵${i}`, strategistNote: `并发每日备注${i}` }) }),
    })),
  );
  assert.deepEqual(batchDaily.map(r => r.status).sort(), [201, 201, 429, 429, 429]);
  const rejectedDaily = await Promise.all(batchDaily.filter(r => r.status === 429).map(r => r.json()));
  assert.ok(rejectedDaily.every(body => body.error === 'upload_daily_limit'));
  assert.equal(db.prepare(`SELECT COUNT(*) AS cnt FROM comps WHERE author_id = ?`).get(u2.user.id).cnt, 2);
  assert.equal(db.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?').get(`comp:${u2.user.id}`, day).count, 2);

  // Super-admin bypasses publish rate limits
  env.MAX_5H_UPLOADS = '1';
  env.MAX_DAILY_UPLOADS = '1';
  for (let i = 0; i < 2; i++) {
    const adminRes = await send('/v1/comps', {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ lineup: makeValidLineup({ title: `超管直发${i}`, strategistNote: `超管直发备注${i}` }) }),
    });
    assert.equal(adminRes.status, 201);
  }

  // (b) Admin DELETE (hidden) racing with concurrent handleVoteComment must return 404 and never resurrect status='visible'
  const compId = (await batch5h.find(r => r.status === 201).json()).item.id;
  const cm1 = await (await send(`/v1/comps/${compId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ content: '等待管理员清理的评论' }),
  })).json();
  const commentId = cm1.item.id;

  const origPrepare = env.DB.prepare.bind(env.DB);
  let commentRaced = false;
  let compVoteRaced = false;
  let updateCompRaced = false;
  let armCompVoteRace = false;
  let armUpdateCompRace = false;
  env.DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (!commentRaced && sql === 'SELECT id, comp_id, status FROM comp_comments WHERE id = ?') {
      return {
        ...stmt,
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            async first() {
              const row = await bound.first();
              if (!commentRaced && args[0] === commentId) {
                commentRaced = true;
                const adminDel = await send(`/v1/admin/comments/${commentId}`, {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${token}` },
                });
                assert.equal(adminDel.status, 200);
              }
              return row;
            },
          };
        },
      };
    }
    if (armCompVoteRace && !compVoteRaced && sql === 'SELECT id, season_id, status FROM comps WHERE id = ?') {
      return {
        ...stmt,
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            async first() {
              const row = await bound.first();
              if (armCompVoteRace && !compVoteRaced && args[0] === compId) {
                compVoteRaced = true;
                db.prepare(`UPDATE comps SET status = 'hidden' WHERE id = ?`).run(compId);
              }
              return row;
            },
          };
        },
      };
    }
    if (armUpdateCompRace && !updateCompRaced && sql === 'SELECT * FROM comps WHERE id = ?') {
      return {
        ...stmt,
        bind: (...args) => {
          const bound = stmt.bind(...args);
          return {
            ...bound,
            async first() {
              const row = await bound.first();
              if (armUpdateCompRace && !updateCompRaced && args[0] === compId) {
                updateCompRaced = true;
                db.prepare(`UPDATE comps SET status = 'deleted' WHERE id = ?`).run(compId);
              }
              return row;
            },
          };
        },
      };
    }
    return stmt;
  };
  t.after(() => { env.DB.prepare = origPrepare; });

  const racedCommentVote = await send(`/v1/comments/${commentId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  });
  assert.equal(racedCommentVote.status, 404);
  assert.deepEqual(
    { ...db.prepare('SELECT status, content FROM comp_comments WHERE id = ?').get(commentId) },
    { status: 'hidden', content: '' },
  );

  // Normal visible -> hidden transition via report threshold still works, and subsequent vote returns 404
  const cm2 = await (await send(`/v1/comps/${compId}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ content: '测试举报自动隐藏' }),
  })).json();
  const cm2Id = cm2.item.id;
  const rep1 = await send(`/v1/comments/${cm2Id}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ kind: 'report' }),
  });
  assert.equal(rep1.status, 200);
  assert.equal((await rep1.json()).status, 'visible');
  const rep2 = await send(`/v1/comments/${cm2Id}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u3.token}` },
    body: JSON.stringify({ kind: 'report' }),
  });
  assert.equal(rep2.status, 200);
  assert.equal((await rep2.json()).status, 'hidden');
  assert.equal((await send(`/v1/comments/${cm2Id}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  })).status, 404);
  assert.equal(db.prepare('SELECT status FROM comp_comments WHERE id = ?').get(cm2Id).status, 'hidden');

  // Raced handleVoteComp against hidden comp returns 404 and does not resurrect
  armCompVoteRace = true;
  const racedCompVote = await send(`/v1/comps/${compId}/vote`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ kind: 'upvote' }),
  });
  assert.equal(racedCompVote.status, 404);
  assert.equal(db.prepare('SELECT status FROM comps WHERE id = ?').get(compId).status, 'hidden');

  // handleUpdateComp against concurrently soft-deleted comp returns 404
  armUpdateCompRace = true;
  const racedUpdateComp = await send(`/v1/comps/${compId}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ lineup: makeValidLineup({ title: '并发已删更新', strategistNote: '并发已删备注' }) }),
  });
  assert.equal(racedUpdateComp.status, 404);
  assert.equal(db.prepare('SELECT status FROM comps WHERE id = ?').get(compId).status, 'deleted');
});

function metaFixture(env) {
  const { db, send, env: bindings } = sqlitePlazaFixture(env);
  let sequence = 0;
  const hash = n => n.toString(16).padStart(32, '0');
  const submit = (patch = {}, headers = {}) => {
    const id = ++sequence;
    return send('/api/v1/meta/submit', { method: 'POST', headers, body: JSON.stringify({
      matchDedupeHash: hash(id), seatDedupeHash: hash(id), catalogVersion: 'seq1', playType: 'ally',
      modeId: 'mode_multi_abyss', maxRound: 15, clearedR14: false, clearedR15: true,
      primaryArchetype: '先锋', strategyBandId: '先锋策略', coreOperators: [
        { operatorId: 'op1', bossDamageShare: 0.5, equips: ['eq1', 'eq1'] },
        { operatorId: 'op1', equips: ['eq2'] },
      ], ...patch,
    }) });
  };
  const summary = (query = '') => send('/api/v1/meta/summary?' + query);
  return { db, submit, summary, hash, env: bindings };
}

test('meta replays are read-only, concurrent seats share one overview, and only Cron prunes in bounded batches', async t => {
  const { db, submit, summary, hash, env } = metaFixture();
  t.after(() => db.close());
  const insert = db.prepare("INSERT INTO meta_match_dedupe VALUES (?, 'seat', ?, 'old')");
  for (let i = 0; i < 68; i++) insert.run(`expired-${i}`, '2001-01-01');
  const boundary = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  insert.run('keep', boundary);
  const prepare = t.mock.method(env.DB, 'prepare');
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const sample = { seatDedupeHash: hash(999), matchDedupeHash: hash(888) };
  const replies = await Promise.all([sample, sample, { ...sample, seatDedupeHash: hash(998) }]
    .map(async patch => (await submit(patch)).json()));
  assert.equal(replies.filter(r => r.accepted).length, 2);
  assert.equal(replies.filter(r => r.matchCounted).length, 1);
  assert.equal(replies.filter(r => r.duplicate).length, 1);
  assert.equal(db.prepare("SELECT count FROM rate_limits WHERE actor_id='meta_global' AND bucket LIKE 'meta_day:%'").get().count, 2);
  const { overview } = await (await summary()).json();
  assert.equal(overview.totalSeats, 2);
  assert.equal(overview.totalMatches, 1);
  assert.ok(!prepare.mock.calls.some(c => /\bDELETE\b/i.test(c.arguments[0])));
  prepare.mock.resetCalls();
  const before = changes();
  assert.deepEqual(await (await submit(sample)).json(), { ok: true, accepted: false, duplicate: true });
  assert.equal(changes(), before);
  assert.equal(prepare.mock.callCount(), 1);
  assert.match(prepare.mock.calls[0].arguments[0], /^SELECT/);
  const expired = () => db.prepare("SELECT count(*) AS n FROM meta_match_dedupe WHERE day_utc='2001-01-01'").get().n;
  assert.equal(expired(), 68);
  for (const remaining of [4, 0]) {
    const waits = [];
    await worker.scheduled({ cron: '*/15 * * * *' }, env, { waitUntil: task => waits.push(task) });
    await Promise.all(waits);
    assert.equal(expired(), remaining);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM meta_match_dedupe').get().n, 4);
  assert.equal(db.prepare("SELECT day_utc FROM meta_match_dedupe WHERE dedupe_key='keep'").get().day_utc, boundary);
});

test('meta daily row budget charges the actual dimensions, throttles atomically and rolls over at UTC day boundaries', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T23:59:59Z') });
  const { db, submit, summary, env, hash } = metaFixture({ MAX_DAILY_META_WRITES: '95' });
  t.after(() => db.close());
  const full = { coreOperators: Array.from({ length: 6 }, (_, i) => ({
    operatorId: `op${i}`, equips: ['a', 'b', 'c'],
  })) };
  const responses = await Promise.all([submit(full), submit(full)]);
  assert.deepEqual(responses.map(res => res.status).sort(), [200, 202]);
  assert.deepEqual(await responses.find(res => res.status === 202).json(),
    { ok: true, accepted: false, throttled: true, reason: 'daily_write_budget' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM meta_daily_rollup').get().n, 27);
  assert.equal(db.prepare('SELECT count(*) AS n FROM meta_match_dedupe').get().n, 2);
  const quotas = () => db.prepare('SELECT count FROM rate_limits ORDER BY count').all().map(row => row.count);
  assert.deepEqual(quotas(), [1, 1, 1, 95]);
  const before = db.prepare('SELECT total_changes() AS n').get().n;
  assert.equal((await submit()).status, 202);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n, before);
  t.mock.timers.tick(2000);
  env.MAX_DAILY_META_WRITES = '52';
  const match = { matchDedupeHash: hash(100) };
  assert.equal((await (await submit(match)).json()).matchCounted, true);
  assert.equal((await (await submit(match)).json()).matchCounted, false);
  assert.deepEqual(quotas(), [1, 1, 1, 2, 2, 2, 52, 95]);
  assert.equal((await submit(match)).status, 202);
  assert.equal((await (await summary()).json()).overview.totalSeats, 3);
  db.exec("UPDATE rate_limits SET count = 59999 WHERE bucket = 'meta_writes:2026-12-22'");
  for (const cap of [undefined, '1000000', 'invalid']) {
    env.MAX_DAILY_META_WRITES = cap;
    assert.equal((await (await submit()).json()).reason, 'daily_write_budget');
  }
});

test('meta transaction rolls back quota and dedupe when a rollup fails; a retry can still succeed', async t => {
  const { db, submit, hash } = metaFixture();
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER reject_rollup BEFORE INSERT ON meta_daily_rollup WHEN NEW.dim_type = 'overview'
    BEGIN SELECT RAISE(ABORT, 'rollup rejected'); END`);
  const sample = { matchDedupeHash: hash(777), seatDedupeHash: hash(777) };
  assert.equal((await submit(sample)).status, 500);
  for (const table of ['rate_limits', 'meta_match_dedupe', 'meta_daily_rollup']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  }
  db.exec('DROP TRIGGER reject_rollup');
  assert.equal((await (await submit(sample)).json()).accepted, true);
});

test('meta rejects unexpected fields, invalid types, modes and oversized bodies before writes', async () => {
  const { db, submit, summary } = metaFixture();
  for (const patch of [{ nickname: 'name' }, { coreOperators: [{ operatorId: 'op', uid: 1 }] }]) {
    const response = await submit(patch);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: 'unexpected_field' });
  }
  for (const patch of [{ matchDedupeHash: 'a' }, { seatDedupeHash: 3 }, { maxRound: 21 }, { clearedR14: 1 },
    { primaryArchetype: ' ' }, { strategyBandId: 'x\ny' }, { catalogVersion: 'seq2' }, { playType: 'solo' },
    { modeId: 'mode_multi_other' }, { coreOperators: null }, ...[
      { skillIndex: 4 }, { bossDamageShare: -1 }, { moduleType: 1 }, { equips: [''] },
    ].map(op => ({ coreOperators: [{ operatorId: 'x', ...op }] }))]) assert.equal((await submit(patch)).status, 400);
  assert.equal((await submit({ primaryArchetype: '中'.repeat(6000) })).status, 413);
  for (const query of ['season=no', 'playType=no', 'difficulty=solo_1_4', 'window=8d']) {
    assert.equal((await summary(query)).status, 400);
  }
  for (const modeId of ['mode_training_2', 'mode_solo_stage']) {
    const response = await submit({ modeId });
    assert.equal(response.status, 202);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await response.json(), { ok: true, ignored: true, reason: 'excluded_mode' });
  }
  for (const table of ['rate_limits','meta_daily_rollup','meta_match_dedupe']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0);
  }
});

test('meta counts one allied match and four distinct seats including their equipment and strategies', async () => {
  const { submit, summary, hash } = metaFixture();
  const emptyResponse = await summary('slot=202612101230');
  assert.equal(emptyResponse.status, 200);
  assert.equal(emptyResponse.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=300, must-revalidate');
  assert.equal((await emptyResponse.json()).overview.totalMatches, 0);
  for (let i = 1; i <= 4; i++) {
    const res = await submit({ matchDedupeHash: hash(110).toUpperCase(), seatDedupeHash: hash(i) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, accepted: true, matchCounted: i === 1, bucket: 'mode_multi_abyss' });
  }
  const duplicate = await submit({ matchDedupeHash: hash(110), seatDedupeHash: hash(2) });
  assert.deepEqual(await duplicate.json(), { ok: true, accepted: false, duplicate: true });
  const response = await summary('slot=202612101230');
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=1800, must-revalidate');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const { overview, archetypes, operators, strategies } = await response.json();
  assert.deepEqual(overview, { totalMatches: 1, totalSeats: 4, clearRate: 1, r14ClearRate: 1, r15ClearRate: 1,
    avgMaxRound: 15, avgBossDamageShare: 0.5, lowSample: true });
  for (const list of [archetypes, operators, strategies]) {
    assert.equal(list[0].sampleCount, 4);
    assert.equal(list[0].pickRate, 1);
  }
  assert.deepEqual(operators[0].topEquips, [{ equipId: 'eq1', count: 4, share: 1 }]);
});

test('meta isolates catalogs and official solo and ally round eligibility', async () => {
  const { submit, summary } = metaFixture();
  for (const [playType,modeId,bucket,r14,r15,maxRound] of [
    ['ally','mode_multi_funny','mode_multi_funny',1,null,14],
    ['solo','mode_single_1','solo_1_4',1,null,14], ['solo','mode_single_funny','mode_single_funny',null,null,9],
    ['solo','mode_single_14','solo_5_14',1,1,15], ['solo','mode_single_20','solo_15_20',1,1,15],
  ]) {
    const res = await submit({ playType, modeId, catalogVersion: 'seq0', maxRound, clearedR14: maxRound === 14 });
    assert.equal((await res.json()).bucket, bucket);
    const query = 'playType=' + playType + '&difficulty=' + modeId;
    const old = (await (await summary(query + '&season=seq0')).json()).overview;
    assert.deepEqual([old.totalMatches,old.clearRate,old.r14ClearRate,old.r15ClearRate], [1,1,r14,r15]);
    assert.equal((await (await summary(query)).json()).overview.totalSeats, 0);
  }
});

test('meta limits verified edge IPs, ignores spoofed edge headers and gracefully caps global writes', async () => {
  const { submit, db } = metaFixture({ EO_ORIGIN_SECRET: 'edge', MAX_DAILY_META_PER_IP: '1' });
  const headers = (ip, secret) => ({ 'CF-Connecting-IP': '192.0.2.1', 'EO-Connecting-IP': ip,
    ...(secret ? { 'X-PRTS-EO-Secret': secret } : {}) });
  for (const [ip,secret,status] of [['192.0.2.2','edge',200],['192.0.2.2','edge',429],['192.0.2.3','edge',200],
    ['192.0.2.4','',200],['192.0.2.5','wrong',429]]) assert.equal((await submit({}, headers(ip,secret))).status,status);
  const actors = db.prepare("SELECT DISTINCT actor_id FROM rate_limits WHERE actor_id <> 'meta_global'").all();
  assert.equal(actors.length,3);
  assert.ok(actors.every(row => /^[a-f0-9]{64}$/.test(row.actor_id)));
  const minute = metaFixture({ MAX_MINUTE_META_PER_IP: '0' });
  assert.equal((await minute.submit()).status, 429);
  const capped = metaFixture({ MAX_DAILY_META: '2' });
  assert.equal((await capped.submit()).status,200);
  assert.equal((await capped.submit()).status,200);
  const third = await capped.submit();
  assert.equal(third.status,202);
  assert.deepEqual(await third.json(), { ok: true, accepted: false, throttled: true, reason: 'daily_cap_reached' });
  assert.equal((await (await capped.summary()).json()).overview.totalSeats,2);
});

test('meta ranks eligible samples before sparse samples and returns more than five entries', async () => {
  const { submit, summary } = metaFixture({ MAX_MINUTE_META_PER_IP: '60' });
  for (let i = 0; i < 36; i++) {
    const key = i < 30 ? 'regular' : String(i);
    const res = await submit({ primaryArchetype: key, coreOperators: [{ operatorId: key }],
      strategyBandId: key, clearedR15: i >= 30 });
    assert.equal(res.status,200);
  }
  const body = await (await summary('difficulty=all')).json();
  for (const list of [body.archetypes, body.operators, body.strategies]) {
    assert.equal(list.length,7);
    assert.equal(list[0].sampleCount,30);
    assert.equal(list[0].lowSample,false);
    assert.ok(list.slice(1).every(row => row.lowSample && row.clearRate === 1));
  }
});

test('meta canonicalizes aceffect_band_* and upgraded skill variants on submit and merges legacy rollup rows', async () => {
  const { db, submit, summary } = metaFixture({ MAX_MINUTE_META_PER_IP: '60' });
  // Submit base & R4/R8/R12 upgraded effect IDs for the same strategist (华法琳 · 重点监护)
  assert.equal((await submit({ strategyBandId: 'aceffect_band_31', clearedR14: true, clearedR15: false, maxRound: 14 })).status, 200);
  assert.equal((await submit({ strategyBandId: 'aceffect_band_33', clearedR14: true, clearedR15: true, maxRound: 15 })).status, 200);
  assert.equal((await submit({ strategyBandId: 'band_takecare', clearedR14: false, clearedR15: false, maxRound: 9 })).status, 200);

  // Seed legacy pre-canonicalized rollup rows (歌蕾蒂娅 base + upgraded) directly into D1
  const today = new Date().toISOString().slice(0, 10);
  const stamp = new Date().toISOString();
  for (const [legacyKey, clears, r14, r15, maxR] of [
    ['aceffect_band_67', 0, 0, 0, 10],
    ['aceffect_band_68', 1, 1, 1, 15],
  ]) {
    db.prepare(
      `INSERT INTO meta_daily_rollup
        (day_utc, catalog_version, play_type, difficulty_bucket, dim_type, dim_key,
         sample_count, clear_count, r14_clear_count, r15_clear_count, boss_damage_sum, max_round_sum, updated_at)
       VALUES (?, 'seq1', 'ally', 'mode_multi_abyss', 'strategy', ?, 1, ?, ?, ?, 0.2, ?, ?)`,
    ).run(today, legacyKey, clears, r14, r15, maxR, stamp);
  }

  const body = await (await summary()).json();
  const byId = new Map(body.strategies.map(s => [s.strategyBandId, s]));
  assert.equal(byId.size, 2);

  const warf = byId.get('band_takecare');
  assert.ok(warf);
  assert.equal(warf.sampleCount, 3);
  assert.equal(warf.clearRate, 2 / 3);
  assert.equal(warf.r15ClearRate, 1 / 3);
  assert.equal(warf.avgMaxRound, (14 + 15 + 9) / 3);

  const glady = byId.get('band_egir');
  assert.ok(glady);
  assert.equal(glady.sampleCount, 2);
  assert.equal(glady.clearRate, 0.5);
  assert.equal(glady.r15ClearRate, 0.5);
  assert.equal(glady.avgMaxRound, 12.5);

  // Every official aceffect_band_* in stronghold_catalog.json must canonicalize to a band_* ID
  const catalogJson = JSON.parse(
    fs.readFileSync(new URL('../electron/prts_battle_core/stronghold_catalog.json', import.meta.url), 'utf8'),
  );
  const effectIds = Object.keys(catalogJson.strategists).filter(k => k.startsWith('aceffect_band_'));
  assert.ok(effectIds.length >= 73);
  for (const effectId of effectIds) {
    assert.match(canonicalizeStrategyId(effectId), /^band_[a-z0-9_]+$/, `unmapped ${effectId}`);
  }
});

test('meta summary defaults to 30d and supports all-time aggregation across old dates', async () => {
  const { db, submit, summary } = metaFixture({ MAX_MINUTE_META_PER_IP: '60' });
  assert.equal((await submit({ primaryArchetype: '炎', strategyBandId: 'aceffect_band_76' })).status, 200);

  // Seed an older rollup record well outside the 30-day window
  const oldStamp = '2025-01-15T12:00:00.000Z';
  for (const [dimType, dimKey] of [['overview', 'total'], ['archetype', '炎'], ['strategy', 'band_bonus']]) {
    db.prepare(
      `INSERT INTO meta_daily_rollup
        (day_utc, catalog_version, play_type, difficulty_bucket, dim_type, dim_key,
         sample_count, clear_count, r14_clear_count, r15_clear_count, boss_damage_sum, max_round_sum, updated_at)
       VALUES ('2025-01-15', 'seq1', 'ally', 'mode_multi_abyss', ?, ?, 2, 1, 1, 0, 0.5, 26, ?)`,
    ).run(dimType, dimKey, oldStamp);
  }

  const defaultBody = await (await summary()).json();
  assert.equal(defaultBody.window, '30d');
  assert.equal(defaultBody.windowDays, 30);
  assert.equal(defaultBody.overview.totalMatches, 1);

  const allBody = await (await summary('window=all')).json();
  assert.equal(allBody.window, 'all');
  assert.equal(allBody.windowDays, null);
  assert.equal(allBody.overview.totalMatches, 3);
  assert.equal(allBody.strategies[0].strategyBandId, 'band_bonus');
  assert.equal(allBody.strategies[0].sampleCount, 3);
});

test('plaza routes only the HTML entry paths through the Worker before static assets', () => {
  const config = fs.readFileSync(new URL('./wrangler.plaza.toml', import.meta.url), 'utf8');
  for (const domain of ['origin-doc', 'origin-plaza']) {
    assert.ok(config.includes(`{ pattern = "${domain}.prts325.top", custom_domain = true }`));
  }
  assert.match(config, /^html_handling = "none"$/m);
  assert.match(config, /^not_found_handling = "none"$/m);
  assert.deepEqual(JSON.parse(config.match(/^run_worker_first = (.+)$/m)[1]),
    ['/', '/index.html', '/docs', '/docs.html', '/docs/*']);
});

test('plaza and manual select the HTML shell by exact request host, including direct and recovery URLs', async () => {
  const env = {
    ASSETS: {
      async fetch(req) {
        return new Response(new URL(req.url).pathname, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Method': req.method },
        });
      },
    },
  };
  for (const [host, expected] of [
    ['doc.prts325.top', '/docs.html'], ['origin-doc.prts325.top', '/docs.html'],
    ['plaza.prts325.top', '/index.html'], ['origin-plaza.prts325.top', '/index.html'],
    ['doc.prts325.top.example.org', '/index.html'], ['other-doc.prts325.top', '/index.html'],
  ]) {
    for (const route of ['/', '/index.html', '/docs', '/docs/', '/docs.html', '/docs/trouble#shop',
      '/docs/choose?platform=android#first', '/docs/no-frame/', '/docs?_r=1', '/?_r=2']) {
      const url = `https://${host}${route}`;
      for (const method of ['GET', 'HEAD']) {
        const req = new Request(url, { method, headers: { 'X-Forwarded-Host': 'doc.prts325.top' } });
        const res = await plazaPagesWorker.fetch(req, env);
        assert.equal(res.status, 200, url);
        assert.equal(res.headers.get('X-Method'), method);
        assert.equal(res.headers.get('Cache-Control'), route.includes('_r=') ? 'private, no-store'
          : 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
        assert.equal(await res.text(), method === 'HEAD' ? '' : expected, url);
      }
    }
    const post = await plazaPagesWorker.fetch(new Request(`https://${host}/docs`, { method: 'POST' }), env);
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('Allow'), 'GET, HEAD');
    assert.equal(post.headers.get('Cache-Control'), 'no-store');
  }
});

test('plazaPagesWorker returns 404 no-store for missing static assets and serves SPA HTML with proper cache headers', async () => {
  const fetchedUrls = [];
  const env = {
    ASSETS: {
      async fetch(req) {
        fetchedUrls.push(req.url);
        return new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      },
    },
  };

  for (const missingAsset of [
    'https://origin-plaza.prts325.top/assets/plaza-oldhash.js',
    'https://origin-plaza.prts325.top/assets/plaza-oldhash.css',
    'https://origin-plaza.prts325.top/assets/avatars/missing.webp',
    'https://origin-plaza.prts325.top/assets/docs/missing.webp',
    'https://origin-doc.prts325.top/assets/docs/missing.webp',
    'https://doc.prts325.top/docs/missing.css',
    'https://doc.prts325.top/assets/docs-missing.js?_r=1',
    'https://origin-plaza.prts325.top/robots.txt',
  ]) {
    const res = await plazaPagesWorker.fetch(new Request(missingAsset), env);
    assert.equal(res.status, 404, missingAsset);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.match(res.headers.get('Content-Type') || '', /^text\/plain/);
  }
  assert.equal(fetchedUrls.length, 0);

  for (const route of ['/meta', '/docs', '/docs/trouble', '/docs/no-frame']) {
    const spaRes = await plazaPagesWorker.fetch(new Request(`https://origin-plaza.prts325.top${route}`), env);
    assert.equal(spaRes.status, 200);
    assert.equal(spaRes.headers.get('Cache-Control'), 'public, max-age=0, s-maxage=300, stale-while-revalidate=600');
    assert.equal(fetchedUrls.at(-1), 'https://origin-plaza.prts325.top/index.html');
  }

  const bustRes = await plazaPagesWorker.fetch(new Request('https://origin-plaza.prts325.top/meta?_r=1796908891'), env);
  assert.equal(bustRes.status, 200);
  assert.equal(bustRes.headers.get('Cache-Control'), 'private, no-store');

  const postRes = await plazaPagesWorker.fetch(new Request('https://origin-plaza.prts325.top/meta', { method: 'POST' }), env);
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('Cache-Control'), 'no-store');
});

test('0009 preserves existing totals and older databases keep serving sponsors without a visit counter', async () => {
  const { db, send } = sqlitePlazaFixture();
  db.exec(`DROP TABLE site_visits;
    INSERT INTO sponsors (id, source, external_key, display_name, amount, created_at, updated_at)
    VALUES ('a', 'manual', 'a', '博士', 20, '2026-12-01', '2026-12-01')`);
  const oldList = await send('/v1/sponsors');
  assert.equal(oldList.status, 200);
  const oldBody = await oldList.json();
  assert.deepEqual(oldBody.items, [{ name: '博士', amount: 20, source: 'manual' }]);
  assert.equal('siteVisits' in oldBody, false);
  const oldVisit = await send('/v1/site/visit', { method: 'POST' });
  assert.equal(oldVisit.status, 200);
  assert.equal(oldVisit.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await oldVisit.json(), { ok: true, siteVisits: null, counted: false });

  const migration = fs.readFileSync(new URL('./migrations/0009_site_visits.sql', import.meta.url), 'utf8');
  db.exec(migration);
  const row = () => db.prepare('SELECT * FROM site_visits').get();
  assert.equal(row().base_offset, 16345);
  assert.equal(row().recorded_visits, 0);
  const migrated = await send('/v1/sponsors', { headers: { 'If-None-Match': oldList.headers.get('ETag') } });
  assert.equal(migrated.status, 200);
  assert.deepEqual(await migrated.json(), { ...oldBody, siteVisits: 16345 });
  await send('/v1/site/visit', { method: 'POST' });
  const recorded = row();
  assert.equal(recorded.recorded_visits, 1);
  db.exec(migration);
  assert.deepEqual(row(), recorded);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM site_visits').get().n, 1);
});

test('site visits cost one row, reset the UTC budget and change the sponsors ETag without changing sponsors', async () => {
  const { db, send } = sqlitePlazaFixture();
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  db.exec("UPDATE site_visits SET day_utc = date('now', '-1 day'), day_writes = 5000, recorded_visits = 5000");
  const before = changes();
  const list = await send('/v1/sponsors');
  assert.match(list.headers.get('Cache-Control'), /s-maxage=300/);
  assert.equal((await list.json()).siteVisits, 21345);
  const etag = list.headers.get('ETag');
  const revalidate = tag => send('/v1/sponsors', { headers: { 'If-None-Match': tag } });
  assert.equal((await revalidate(etag)).status, 304);
  const response = await send('/api/v1/site/visit', { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(await response.json(), { ok: true, siteVisits: 21346, counted: true });
  const row = db.prepare('SELECT * FROM site_visits').get();
  assert.equal(row.day_utc, new Date().toISOString().slice(0, 10));
  assert.equal(row.day_writes, 1);
  const changed = await revalidate(etag);
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).siteVisits, 21346);
  assert.notEqual(changed.headers.get('ETag'), etag);
  assert.equal((await revalidate(changed.headers.get('ETag'))).status, 304);
  assert.equal(changes() - before, 1);
});

test('concurrent site visits respect configured and hard caps; once full total_changes() stays flat', async () => {
  for (const [config, cap] of [[undefined, 5000], ['99999', 5000], ['3', 3]]) {
    const { db, send } = sqlitePlazaFixture({ MAX_DAILY_SITE_VISITS: config });
    const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
    db.prepare("UPDATE site_visits SET day_utc = date('now'), day_writes = ?, recorded_visits = ?").run(cap - 2, cap - 2);
    const before = changes();
    const visit = async () => {
      const response = await send('/v1/site/visit', { method: 'POST' });
      assert.equal(response.status, 200);
      return response.json();
    };
    const results = await Promise.all(Array.from({ length: 12 }, visit));
    assert.deepEqual(results.filter(r => r.counted).map(r => r.siteVisits), [16345 + cap - 1, 16345 + cap]);
    assert.equal(changes() - before, 2);
    assert.equal(db.prepare('SELECT day_writes FROM site_visits').get().day_writes, cap);
    const full = changes();
    assert.deepEqual(await visit(), { ok: true, siteVisits: 16345 + cap, counted: false });
    assert.equal(changes() - full, 0);
  }
});

test('sponsors API handles public sanitized listing, ETag 304, auth guard, increment, hide retention and uid placeholder migration', async () => {
  const { send } = sqlitePlazaFixture();

  // 1. Empty table returns empty list cleanly
  const emptyRes = await send('/v1/sponsors');
  assert.equal(emptyRes.status, 200);
  const emptyJson = await emptyRes.json();
  assert.deepEqual(emptyJson, { ok: true, source: 'd1', updatedAt: null, count: 0, items: [], siteVisits: 16345 });

  // 2. Admin routes require valid ADMIN_TOKEN
  assert.equal((await send('/v1/admin/sponsors')).status, 401);
  assert.equal((await send('/v1/admin/sponsors/sync', { method: 'POST', body: '{}' })).status, 401);
  assert.equal(
    (await send('/v1/admin/sponsors/sync', {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({ items: [{ name: '测试', amount: 10, source: 'afdian' }] }),
    })).status,
    401,
  );

  // 3. Reject malformed payloads
  for (const badPayload of [
    {},
    { items: [] },
    { items: [{ name: '', amount: 10, source: 'afdian' }] },
    { items: [{ name: '非法\n换行', amount: 10, source: 'afdian' }] },
    { items: [{ name: '负金额', amount: -5, source: 'afdian' }] },
    { items: [{ name: '未知渠道', amount: 10, source: 'wechat' }] },
  ]) {
    const res = await send('/v1/admin/sponsors/sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(badPayload),
    });
    assert.equal(res.status, 400);
  }

  // 4. Sync baseline records (name-based afdian placeholder + early + manual)
  const sync1 = await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [
        { name: '浅巷墨漓乀', amount: 30, source: 'afdian', badge: '早期核心', sortOrder: 0 },
        { name: '鱿鱼丝', amount: 20, source: 'early', sortOrder: 1 },
        { name: '匿名测试', amount: 15, source: 'manual', hidden: true, sortOrder: 2 },
      ],
    }),
  });
  assert.equal(sync1.status, 200);
  const sync1Json = await sync1.json();
  assert.equal(sync1Json.ok, true);
  assert.equal(sync1Json.upserted, 3);
  assert.equal(sync1Json.totalVisible, 2);

  // 5. Public endpoint strips private fields and supports ETag 304
  const pub1 = await send('/v1/sponsors');
  assert.equal(pub1.status, 200);
  const etag = pub1.headers.get('ETag');
  assert.ok(etag && etag.startsWith('W/"sp-'));
  const pub1Json = await pub1.json();
  assert.equal(pub1Json.count, 2);
  assert.deepEqual(pub1Json.items, [
    { name: '浅巷墨漓乀', amount: 30, source: 'afdian', badge: '早期核心' },
    { name: '鱿鱼丝', amount: 20, source: 'early' },
  ]);
  const notModified = await send('/api/v1/sponsors', { headers: { 'If-None-Match': etag } });
  assert.equal(notModified.status, 304);

  // 6. Increment amount + verify omitted hidden flag preserves hidden=true
  const sync2 = await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [
        { name: '鱿鱼丝', amount: 15, source: 'early', amountMode: 'increment' },
        { name: '匿名测试', amount: 25, source: 'manual', amountMode: 'set' },
      ],
    }),
  });
  assert.equal(sync2.status, 200);
  const pub2 = await (await send('/v1/sponsors?_t=1')).json();
  assert.equal(pub2.count, 2);
  assert.equal(pub2.items[0].name, '鱿鱼丝');
  assert.equal(pub2.items[0].amount, 35);

  // 7. First Afdian Open API pull with uid:* smoothly migrates earlier name:* placeholder without duplicating
  const uidKey = hashAfdianUserId('afdian-raw-user-001');
  const sync3 = await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [
        { name: '浅巷墨漓乀', amount: 40, source: 'afdian', externalKey: uidKey, amountMode: 'set' },
      ],
    }),
  });
  assert.equal(sync3.status, 200);
  const sync3Json = await sync3.json();
  assert.equal(sync3Json.migratedPlaceholders, 1);

  // 8. Subsequent rename of the same uid:* updates in-place and retains inherited badge
  const sync4 = await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [
        { name: '浅巷墨漓改名版', amount: 50, source: 'afdian', externalKey: uidKey, amountMode: 'set' },
      ],
    }),
  });
  assert.equal(sync4.status, 200);

  const adminList = await (await send('/v1/admin/sponsors', {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  assert.equal(adminList.count, 3);
  const migratedRow = adminList.items.find(row => row.externalKey === uidKey);
  assert.ok(migratedRow);
  assert.equal(migratedRow.name, '浅巷墨漓改名版');
  assert.equal(migratedRow.amount, 50);
  assert.equal(migratedRow.badge, '早期核心');

  // 9. Explicit deleteIds removes row cleanly
  const hiddenRow = adminList.items.find(row => row.name === '匿名测试');
  const delRes = await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ deleteIds: [hiddenRow.id] }),
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).deleted, 1);
  const adminAfterDel = await (await send('/v1/admin/sponsors', {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  assert.equal(adminAfterDel.count, 2);
});

test('sync-sponsors CLI helpers: Afdian MD5 signing, multi-page pull, baseline parser, and non-idempotent retry guard', async () => {
  // Exact Afdian Open API doc vector: md5('123params{"page":1}ts1624339905user_idabc')
  const sign = buildAfdianSign({
    token: '123',
    userId: 'abc',
    paramsJson: '{"page":1}',
    ts: 1624339905,
  });
  assert.equal(sign, '51c9ed02cecefb0d96264675eb2980be');

  // Parse real src/plaza/plazaSponsors.ts baseline
  const baselineSource = fs.readFileSync(new URL('../src/plaza/plazaSponsors.ts', import.meta.url), 'utf8');
  const parsedBaseline = parseBaselineSponsorsFromSource(baselineSource);
  assert.equal(parsedBaseline.length, 10);
  assert.equal(parsedBaseline[0].name, '爱发电用户_5CSR');
  assert.equal(parsedBaseline[0].amount, 50);
  assert.equal(parsedBaseline.find(item => item.name === '鱿鱼丝')?.source, 'early');
  assert.equal(parsedBaseline.find(item => item.name === '白鹭')?.source, 'manual');

  // Multi-page Afdian pull deduplicates, hashes raw user_id, and skips zero-amount records
  const requestedPages = [];
  const pulled = await fetchAllAfdianSponsors({
    userId: 'creator-1',
    token: 'secret-token',
    nowSec: () => 1700000000,
    fetchImpl: async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      const { page } = JSON.parse(reqBody.params);
      requestedPages.push(page);
      assert.equal(
        reqBody.sign,
        buildAfdianSign({ token: 'secret-token', userId: 'creator-1', paramsJson: reqBody.params, ts: 1700000000 }),
      );
      if (page === 1) {
        return Response.json({
          ec: 200,
          em: '',
          data: {
            total_count: 3,
            total_page: 2,
            list: [
              { user: { user_id: 'u1', name: '博士甲' }, all_sum_amount: '30.00', create_time: 1700000000, last_pay_time: 1700100000 },
              { user: { user_id: 'u0', name: '零元用户' }, all_sum_amount: '0.00' },
            ],
          },
        });
      }
      return Response.json({
        ec: 200,
        em: '',
        data: {
          total_count: 3,
          total_page: 2,
          list: [
            { user: { user_id: 'u2', name: '博士乙' }, all_sum_amount: '15.50', create_time: 1700050000 },
          ],
        },
      });
    },
  });
  assert.deepEqual(requestedPages, [1, 2]);
  assert.equal(pulled.skipped, 1);
  assert.equal(pulled.items.length, 2);
  assert.equal(pulled.items[0].name, '博士甲');
  assert.equal(pulled.items[0].amount, 30);
  assert.ok(pulled.items[0].externalKey.startsWith('uid:'));
  assert.ok(!pulled.items[0].externalKey.includes('u1'));

  // Idempotent `set` mode falls back to secondary API base on 502; non-idempotent `increment` must NOT retry
  const calledBasesSet = [];
  const fallbackResult = await pushSponsorSync({
    apiBases: ['https://primary.example', 'https://backup.example'],
    adminToken: 'tok',
    payload: { items: [{ name: '博士甲', amount: 30, source: 'afdian', amountMode: 'set' }] },
    fetchImpl: async url => {
      calledBasesSet.push(new URL(url).origin);
      if (url.startsWith('https://primary.example')) {
        return new Response('bad gateway', { status: 502 });
      }
      return Response.json({ ok: true, upserted: 1, deleted: 0, migratedPlaceholders: 0, totalVisible: 1, updatedAt: '2026-12-11T00:00:00.000Z' });
    },
  });
  assert.deepEqual(calledBasesSet, ['https://primary.example', 'https://backup.example']);
  assert.equal(fallbackResult.base, 'https://backup.example');

  const calledBasesInc = [];
  await assert.rejects(
    () => pushSponsorSync({
      apiBases: ['https://primary.example', 'https://backup.example'],
      adminToken: 'tok',
      payload: { items: [{ name: '博士甲', amount: 10, source: 'early', amountMode: 'increment' }] },
      fetchImpl: async url => {
        calledBasesInc.push(new URL(url).origin);
        throw new Error('socket hang up');
      },
    }),
    /防重复累加/,
  );
  assert.deepEqual(calledBasesInc, ['https://primary.example']);
});

test('Afdian Worker auto-sync: pure-JS RFC 1321 MD5 parity, zero-write diff, Webhook fast-ack + auth, Cron scheduled, and admin pull', async () => {
  // 1. Pure-JS RFC 1321 MD5 must match Node crypto 100% (ASCII, empty, RFC vectors, UTF-8, Afdian official sign)
  for (const sample of [
    '',
    'a',
    'abc',
    'message digest',
    'abcdefghijklmnopqrstuvwxyz',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    '123params{"page":1}ts1624339905user_idabc',
    '爱发电用户_5CSR·卫戍协议终端UTF-8测试🔥',
  ]) {
    const expected = crypto.createHash('md5').update(sample, 'utf8').digest('hex');
    assert.equal(md5Hex(sample), expected, `MD5 mismatch for ${JSON.stringify(sample)}`);
  }
  assert.equal(
    buildWorkerAfdianSign({ token: '123', userId: 'abc', paramsJson: '{"page":1}', ts: 1624339905 }),
    '51c9ed02cecefb0d96264675eb2980be',
  );
  assert.equal(
    buildWorkerAfdianSign({ token: 'tok-cn', userId: 'uid-99', paramsJson: '{"page":2}', ts: 1700000123 }),
    buildAfdianSign({ token: 'tok-cn', userId: 'uid-99', paramsJson: '{"page":2}', ts: 1700000123 }),
  );

  // 2. Setup SQLite fixture with write-counting DB wrapper + mock Open API
  let afdianState = [
    { user: { user_id: 'raw-afd-5csr', name: '爱发电用户_5CSR' }, all_sum_amount: '50.00', first_pay_time: 1700000000, last_pay_time: 1700100000 },
    { user: { user_id: 'raw-afd-moli', name: '浅巷墨漓乀' }, all_sum_amount: '30.00', first_pay_time: 1699000000, last_pay_time: 1699500000 },
  ];
  let afdianFetchCalls = 0;
  let afdianShouldFail = false;

  const mockAfdianFetch = async (url, init) => {
    afdianFetchCalls += 1;
    assert.equal(url, 'https://afdian.com/api/open/query-sponsor');
    if (afdianShouldFail) {
      return new Response('upstream down', { status: 503 });
    }
    const reqBody = JSON.parse(init.body);
    assert.equal(
      reqBody.sign,
      buildAfdianSign({ token: 'afd-tok', userId: 'afd-uid', paramsJson: reqBody.params, ts: reqBody.ts }),
    );
    return Response.json({
      ec: 200,
      em: '',
      data: {
        total_count: afdianState.length,
        total_page: 1,
        list: afdianState,
      },
    });
  };

  const { db, env, send } = sqlitePlazaFixture({
    AFDIAN_USER_ID: 'afd-uid',
    AFDIAN_TOKEN: 'afd-tok',
    AFDIAN_WEBHOOK_SECRET: 'hook-secret-2026',
    AFDIAN_WEBHOOK_COOLDOWN_MS: '0',
    __AFDIAN_FETCH__: mockAfdianFetch,
  });

  // Seed one legacy name:* placeholder to verify automatic migration + badge inheritance
  await send('/v1/admin/sponsors/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: [
        { name: '浅巷墨漓乀', amount: 30, source: 'afdian', badge: '元老支持', sortOrder: 1 },
        { name: '鱿鱼丝', amount: 20, source: 'early', sortOrder: 2 },
      ],
    }),
  });

  // Wrap DB.prepare to count D1 write queries
  let d1WriteCount = 0;
  const origPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const isWrite = /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql);
    const prepared = origPrepare(sql);
    const wrapRunner = runner => ({
      first: () => runner.first(),
      all: () => runner.all(),
      run: () => {
        if (isWrite) d1WriteCount += 1;
        return runner.run();
      },
    });
    return {
      ...wrapRunner(prepared),
      bind: (...args) => wrapRunner(prepared.bind(...args)),
    };
  };

  // Mock caches.default to verify cache invalidation happens ONLY on actual writes
  const prevCaches = globalThis.caches;
  let cacheDeleteCalls = 0;
  globalThis.caches = {
    default: {
      async match() { return null; },
      async put() {},
      async delete() {
        cacheDeleteCalls += 1;
        return true;
      },
    },
  };

  try {
    // 3. First sync: inserts 5CSR + migrates 浅巷墨漓乀 placeholder
    d1WriteCount = 0;
    cacheDeleteCalls = 0;
    const firstSync = await syncAfdianSponsorsFromOpenApi(env, null, null);
    assert.equal(firstSync.ok, true);
    assert.equal(firstSync.pulled, 2);
    assert.equal(firstSync.upserted, 2);
    assert.equal(firstSync.unchanged, 0);
    assert.equal(firstSync.migratedPlaceholders, 1);
    assert.equal(firstSync.totalVisible, 3);
    assert.ok(d1WriteCount >= 3); // 1 DELETE placeholder + 2 INSERT/UPSERT
    assert.ok(cacheDeleteCalls > 0);

    // 4. Second identical sync: ZERO D1 writes and ZERO cache invalidations!
    d1WriteCount = 0;
    cacheDeleteCalls = 0;
    const secondSync = await syncAfdianSponsorsFromOpenApi(env, null, null);
    assert.equal(secondSync.ok, true);
    assert.equal(secondSync.pulled, 2);
    assert.equal(secondSync.upserted, 0);
    assert.equal(secondSync.unchanged, 2);
    assert.equal(secondSync.migratedPlaceholders, 0);
    assert.equal(d1WriteCount, 0);
    assert.equal(cacheDeleteCalls, 0);

    // 5. Webhook auth & validation checks
    const unconfEnv = { ...env, AFDIAN_WEBHOOK_SECRET: '' };
    const resUnconf = await worker.fetch(
      new Request(`${origin}/v1/webhooks/afdian?secret=anything`, { method: 'POST', body: '{}' }),
      unconfEnv,
      { waitUntil() {} },
    );
    assert.equal(resUnconf.status, 503);

    for (const badPath of ['/v1/webhooks/afdian', '/v1/webhooks/afdian?secret=wrong', '/api/v1/webhooks/afdian?secret=wrong']) {
      const res403 = await send(badPath, { method: 'POST', body: JSON.stringify({ ec: 200, data: { type: 'order' } }) });
      assert.equal(res403.status, 403);
      assert.deepEqual(await res403.json(), { ec: 403, em: 'forbidden' });
    }

    const resInvalidJson = await send('/v1/webhooks/afdian?secret=hook-secret-2026', {
      method: 'POST',
      body: 'not-json',
    });
    assert.equal(resInvalidJson.status, 400);

    const resTooLarge = await send('/v1/webhooks/afdian?secret=hook-secret-2026', {
      method: 'POST',
      body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(resTooLarge.status, 413);

    // 6. Valid Webhook: fast-ack {"ec":200,"em":""}, triggers waitUntil Open API pull, ignores forged amount & private fields
    resetAfdianWebhookCooldownForTest();
    afdianState = [
      { user: { user_id: 'raw-afd-5csr', name: '爱发电用户_5CSR' }, all_sum_amount: '68.00', first_pay_time: 1700000000, last_pay_time: 1700200000 },
      { user: { user_id: 'raw-afd-moli', name: '浅巷墨漓乀' }, all_sum_amount: '30.00', first_pay_time: 1699000000, last_pay_time: 1699500000 },
    ];
    d1WriteCount = 0;
    cacheDeleteCalls = 0;
    const waitPromises = [];
    const hookRes = await worker.fetch(
      new Request(`${origin}/v1/webhooks/afdian?secret=hook-secret-2026`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ec: 200,
          em: 'ok',
          data: {
            type: 'order',
            order: {
              out_trade_no: '202612120001_SECRET_ORDER',
              user_id: 'raw-afd-5csr',
              total_amount: '99999.00',
              address_person: '机密收件人',
            },
          },
        }),
      }),
      env,
      { waitUntil(p) { waitPromises.push(p); } },
    );
    assert.equal(hookRes.status, 200);
    assert.equal(hookRes.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await hookRes.json(), { ec: 200, em: '' });
    assert.ok(waitPromises.length >= 1);
    await Promise.all(waitPromises);
    // Only the 1 changed row should be written (5CSR bumped from 50 -> 68, NOT forged 99999)
    assert.equal(d1WriteCount, 1);
    assert.ok(cacheDeleteCalls > 0);

    const allRowsAfterHook = db.prepare('SELECT id, external_key, display_name, amount, badge FROM sponsors').all();
    const rawDump = JSON.stringify(allRowsAfterHook);
    assert.ok(!rawDump.includes('202612120001_SECRET_ORDER'));
    assert.ok(!rawDump.includes('机密收件人'));
    assert.ok(!rawDump.includes('raw-afd-5csr'));
    const topRow = allRowsAfterHook.find(r => r.display_name === '爱发电用户_5CSR');
    assert.equal(topRow.amount, 68);
    const moliRow = allRowsAfterHook.find(r => r.display_name === '浅巷墨漓乀');
    assert.equal(moliRow.badge, '元老支持');

    // 7. Cron scheduled(): skips silently when unconfigured; syncs rename via waitUntil when configured
    const cronNoCredsWaits = [];
    await worker.scheduled(
      { cron: '*/15 * * * *' },
      { ...env, AFDIAN_USER_ID: '', AFDIAN_TOKEN: '' },
      { waitUntil(p) { cronNoCredsWaits.push(p); } },
    );
    await Promise.all(cronNoCredsWaits);

    afdianState = [
      { user: { user_id: 'raw-afd-5csr', name: '爱发电用户_5CSR_改名' }, all_sum_amount: '68.00', first_pay_time: 1700000000, last_pay_time: 1700200000 },
      { user: { user_id: 'raw-afd-moli', name: '浅巷墨漓乀' }, all_sum_amount: '30.00', first_pay_time: 1699000000, last_pay_time: 1699500000 },
    ];
    d1WriteCount = 0;
    const cronWaits = [];
    await worker.scheduled(
      { cron: '*/15 * * * *' },
      env,
      { waitUntil(p) { cronWaits.push(p); } },
    );
    assert.equal(cronWaits.length, 1);
    await Promise.all(cronWaits);
    assert.equal(d1WriteCount, 2); // One sponsor rename plus the bounded meta dedupe DELETE.
    const renamedRow = db.prepare('SELECT display_name FROM sponsors WHERE external_key = ?')
      .get(hashAfdianUserId('raw-afd-5csr'));
    assert.equal(renamedRow.display_name, '爱发电用户_5CSR_改名');

    // 8. Admin pull endpoint: auth guard, 503 unconfigured, 200 success (0 diff writes), 502 upstream failure
    assert.equal((await send('/v1/admin/sponsors/pull-afdian', { method: 'POST' })).status, 401);

    const pullUnconf = await worker.fetch(
      new Request(`${origin}/v1/admin/sponsors/pull-afdian`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }),
      { ...env, AFDIAN_USER_ID: '', AFDIAN_TOKEN: '' },
      { waitUntil() {} },
    );
    assert.equal(pullUnconf.status, 503);

    d1WriteCount = 0;
    const pullOk = await send('/v1/admin/sponsors/pull-afdian', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pullOk.status, 200);
    const pullOkJson = await pullOk.json();
    assert.equal(pullOkJson.ok, true);
    assert.equal(pullOkJson.pulled, 2);
    assert.equal(pullOkJson.upserted, 0);
    assert.equal(pullOkJson.unchanged, 2);
    assert.equal(pullOkJson.migratedPlaceholders, 0);
    assert.equal(pullOkJson.totalVisible, 3);
    assert.equal(d1WriteCount, 0);

    afdianShouldFail = true;
    const pullFail = await send('/v1/admin/sponsors/pull-afdian', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pullFail.status, 502);
    assert.equal((await pullFail.json()).error, 'afdian_upstream_failed');
    assert.ok(afdianFetchCalls >= 5);
  } finally {
    globalThis.caches = prevCaches;
    resetAfdianWebhookCooldownForTest();
  }
});

function createMockAiTracesBucket() {
  const store = new Map();
  const bucket = {
    async put(key, bytes, opts = {}) {
      const body = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(await new Response(bytes).arrayBuffer());
      store.set(key, {
        key,
        body,
        size: body.byteLength,
        uploaded: new Date(),
        etag: `"mock-${store.size + 1}"`,
        httpMetadata: opts.httpMetadata ?? {},
        customMetadata: opts.customMetadata ?? {},
      });
    },
    async get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      return {
        key: hit.key,
        body: new Uint8Array(hit.body),
        size: hit.size,
        httpMetadata: hit.httpMetadata,
        customMetadata: hit.customMetadata,
      };
    },
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const matched = Array.from(store.values())
        .filter(item => item.key.startsWith(prefix))
        .sort((a, b) => a.key.localeCompare(b.key));
      const start = cursor ? Number(cursor) : 0;
      const slice = matched.slice(start, start + limit);
      const nextIndex = start + slice.length;
      const truncated = nextIndex < matched.length;
      return {
        objects: slice.map(item => ({
          key: item.key,
          size: item.size,
          uploaded: item.uploaded,
          etag: item.etag,
          customMetadata: item.customMetadata,
        })),
        truncated,
        cursor: truncated ? String(nextIndex) : undefined,
      };
    },
  };
  return { bucket, store };
}

function makePrepFrame(seq, round = 1) {
  return {
    s: seq,
    r: round,
    t: (seq - 1) * 1500,
    lv: Math.min(6, Math.max(1, Math.ceil(round / 2))),
    c: 12,
    fr: 1,
    rq: seq,
    gt: 0,
    sr: 0,
    sk: [1, 0, 0, 1, 2],
    sh: [[0, 3, 1042, 0]],
    p: [[101, 2005, 65537, 1, 0, [301]]],
    eq: [[305, 4012]],
    bd: [[6, 12, 2]],
  };
}

function makeValidTraceRecord(overrides = {}) {
  return {
    v: 1,
    traceId: '0123456789abcdef0123456789abcdef',
    catalogVersion: 'seq1',
    playType: 'ally',
    modeId: 'mode_multi_abyss',
    stageId: 'level_autochess_01',
    bossId: 'boss_main_01',
    hiddenBossId: 'boss_hidden_01',
    bannedBonds: ['精准', '炎'],
    selfSeat: 2,
    strategistId: 'band_bonus',
    maxRound: 15,
    clearedR14: true,
    clearedR15: true,
    prepTrace: [makePrepFrame(1, 1), makePrepFrame(2, 5), makePrepFrame(3, 15)],
    rounds: [
      {
        r: 15,
        hp: { '1': 30, '2': 28, '3': 24, '4': 20 },
        leaks: { '1': 0, '2': 0, '3': 1, '4': 0 },
        bossDmg: { '1': 120000, '2': 260000, '3': 90000, '4': 110000 },
        boards: { '2': [[2005, 65537, 1, 0, [301]]] },
        bonds: { '2': [['炎', 6, 0]] },
      },
    ],
    ...overrides,
  };
}

test('ai-traces submit gracefully degrades with 202 when AI_TRACES bucket is unbound and exposes CORS preflight headers', async () => {
  const { send } = sqlitePlazaFixture();
  const preflight = await send('/api/v1/ai-traces/submit', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  const allowHeaders = preflight.headers.get('Access-Control-Allow-Headers') || '';
  for (const h of ['Content-Encoding', 'X-PRTS-Trace-Schema', 'X-PRTS-Trace-Count', 'X-PRTS-Catalog']) {
    assert.ok(allowHeaders.includes(h), `missing CORS header ${h}`);
  }

  const res = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body: `${JSON.stringify(makeValidTraceRecord())}\n`,
  });
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await res.json(), { ok: true, accepted: 0, disabled: true });
});

test('ai-traces submit accepts plain & gzip NDJSON (up to 800 frames), isolates AI_TRACES from MEDIA, and enforces 384KiB/2MiB/ZipBomb/PII guards', async () => {
  const { bucket, store } = createMockAiTracesBucket();
  const { send, r2Map } = sqlitePlazaFixture({ AI_TRACES: bucket });

  // 1. Plaintext multi-record NDJSON upload
  const rec1 = makeValidTraceRecord({ traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  const rec2 = makeValidTraceRecord({
    traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    catalogVersion: 'act3autochess-v3_1_1',
    playType: 'solo',
    modeId: 'mode_single_20',
    prepTraceTruncated: true,
  });
  const plainRes = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson', 'X-PRTS-Trace-Schema': '1', 'X-PRTS-Trace-Count': '2' },
    body: `${JSON.stringify(rec1)}\n${JSON.stringify(rec2)}\n`,
  });
  assert.equal(plainRes.status, 200);
  assert.equal(plainRes.headers.get('Cache-Control'), 'private, no-store');
  const plainJson = await plainRes.json();
  assert.equal(plainJson.ok, true);
  assert.equal(plainJson.accepted, 2);
  assert.match(plainJson.batchKey, /^v1\/seq1\/\d{4}-\d{2}-\d{2}\/\d{2}-[0-9a-f-]+\.ndjson\.gz$/);
  assert.equal(r2Map.size, 0, 'MEDIA bucket must remain completely isolated');

  const stored1 = store.get(plainJson.batchKey);
  assert.ok(stored1);
  assert.equal(stored1.httpMetadata.contentType, 'application/x-ndjson');
  assert.equal(stored1.httpMetadata.contentEncoding, 'gzip');
  assert.equal(stored1.customMetadata.count, '2');
  assert.equal(stored1.customMetadata.catalog, 'seq1');
  const gunzippedLines = zlib.gunzipSync(Buffer.from(stored1.body)).toString('utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(gunzippedLines.length, 2);
  assert.equal(gunzippedLines[0].traceId, rec1.traceId);
  assert.equal(gunzippedLines[1].catalogVersion, 'seq1');
  assert.equal(gunzippedLines[1].prepTraceTruncated, true);

  // 2. Gzip upload with 500 frames (> old 240 cap, <= new 800 cap), high-stack bonds (> 999, <= 9999), and string charId/equipNames in rounds[].boards succeeds
  const longFrames = Array.from({ length: 500 }, (_, i) => ({
    ...makePrepFrame(i + 1, Math.min(15, 1 + Math.floor(i / 35))),
    ...(i === 499 ? { bd: [[6, 1250, 1029]] } : {}),
  }));
  const longRecord = makeValidTraceRecord({
    traceId: 'cccccccccccccccccccccccccccccccc',
    prepTrace: longFrames,
    rounds: [
      {
        r: 15,
        hp: { '1': 30, '2': 28 },
        boards: {
          '2': [['char_1035_wisdel', 65537, 2, 1, ['迷迭香之拥', '精密护目镜']]],
        },
        bonds: {
          '2': [['精准', 1250, 1029]],
        },
      },
    ],
  });
  const longGz = zlib.gzipSync(Buffer.from(`${JSON.stringify(longRecord)}\n`, 'utf8'));
  const gzRes = await send('/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' },
    body: longGz,
  });
  assert.equal(gzRes.status, 200);
  const gzJson = await gzRes.json();
  assert.equal(gzJson.accepted, 1);
  const storedLong = JSON.parse(zlib.gunzipSync(Buffer.from(store.get(gzJson.batchKey).body)).toString('utf8').trim());
  assert.deepEqual(storedLong.prepTrace[499].bd, [[6, 1250, 1029]]);
  assert.deepEqual(storedLong.rounds[0].boards['2'], [['char_1035_wisdel', 65537, 2, 1, ['迷迭香之拥', '精密护目镜']]]);
  assert.deepEqual(storedLong.rounds[0].bonds['2'], [['精准', 1250, 1029]]);
  const countBeforeRejects = store.size;

  // 3. Reject > 800 frames and < 3 frames
  for (const frameCount of [2, 801]) {
    const frames = Array.from({ length: frameCount }, (_, i) => makePrepFrame(i + 1, 1));
    const badFrameRes = await send('/api/v1/ai-traces/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: JSON.stringify(makeValidTraceRecord({ prepTrace: frames })),
    });
    assert.equal(badFrameRes.status, 400);
    assert.deepEqual(await badFrameRes.json(), { ok: false, error: 'invalid_schema' });
  }

  // 4. Reject PII keys (top-level or nested), unknown keys, non-seat keys, wall-clock t, excluded modes, invalid maxRound, >10 records
  const invalidRecords = [
    { ...makeValidTraceRecord(), players: [{ name: '博士A' }] },
    { ...makeValidTraceRecord(), accounts: ['acc_1'] },
    { ...makeValidTraceRecord(), nickname: '青逝痕' },
    { ...makeValidTraceRecord(), playerName: 'Doctor' },
    { ...makeValidTraceRecord(), uid: '12345678' },
    { ...makeValidTraceRecord(), ip: '1.2.3.4' },
    { ...makeValidTraceRecord(), email: 'a@b.com' },
    { ...makeValidTraceRecord(), unknownExtra: 123 },
    makeValidTraceRecord({ modeId: 'mode_training_2' }),
    makeValidTraceRecord({ modeId: 'mode_solo_stage' }),
    makeValidTraceRecord({ maxRound: 5 }),
    makeValidTraceRecord({ maxRound: 16 }),
    makeValidTraceRecord({ traceId: 'not-a-hex-id' }),
    makeValidTraceRecord({
      prepTrace: [
        { ...makePrepFrame(1, 1), t: Date.now() },
        makePrepFrame(2, 2),
        makePrepFrame(3, 3),
      ],
    }),
    makeValidTraceRecord({
      rounds: [{ r: 10, hp: { DoctorName: 30 } }],
    }),
    makeValidTraceRecord({
      prepTrace: [
        { ...makePrepFrame(1, 1), bd: [[6, 65536, 0]] },
        makePrepFrame(2, 2),
        makePrepFrame(3, 3),
      ],
    }),
    makeValidTraceRecord({
      rounds: [{ r: 15, bonds: { '2': [['精准', 65536, 0]] } }],
    }),
  ];
  for (const bad of invalidRecords) {
    const badRes = await send('/api/v1/ai-traces/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-ndjson' },
      body: `${JSON.stringify(makeValidTraceRecord())}\n${JSON.stringify(bad)}\n`,
    });
    assert.equal(badRes.status, 400);
    assert.deepEqual(await badRes.json(), { ok: false, error: 'invalid_schema' });
  }

  // >10 records per batch rejected
  const elevenLines = Array.from({ length: 11 }, (_, i) => JSON.stringify(
    makeValidTraceRecord({ traceId: i.toString(16).padStart(32, '0') }),
  )).join('\n');
  assert.equal((await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body: elevenLines,
  })).status, 400);

  // 5. Reject oversized raw payload (> 384 KiB default) with 413
  const oversized = Buffer.alloc(393216 + 10, 0x61);
  const tooLargeRes = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body: oversized,
  });
  assert.equal(tooLargeRes.status, 413);
  assert.deepEqual(await tooLargeRes.json(), { ok: false, error: 'payload_too_large' });

  // 6. Reject Zip Bomb (small compressed size, > 2 MiB decompressed) with 413
  const bombPlain = Buffer.alloc(2_500_000, 0x20);
  const bombGz = zlib.gzipSync(bombPlain);
  assert.ok(bombGz.byteLength < 393216, 'zip bomb payload should fit under compressed body limit');
  const bombRes = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' },
    body: bombGz,
  });
  assert.equal(bombRes.status, 413);
  assert.deepEqual(await bombRes.json(), { ok: false, error: 'decompressed_too_large' });

  // 7. Reject corrupted gzip with 400
  const corruptGzRes = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip' },
    body: Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]),
  });
  assert.equal(corruptGzRes.status, 400);
  assert.deepEqual(await corruptGzRes.json(), { ok: false, error: 'invalid_gzip' });

  assert.equal(store.size, countBeforeRejects, 'rejected requests must never write to R2');
});

test('ai-traces enforces verified EdgeOne IP, daily global, and monthly Class A throttling with 202 without writing R2', async () => {
  const { bucket, store } = createMockAiTracesBucket();
  const { send } = sqlitePlazaFixture({
    AI_TRACES: bucket,
    EO_ORIGIN_SECRET: 'eo-sec-test',
    MAX_DAILY_TRACE_BATCHES_PER_IP: '2',
    MAX_DAILY_TRACE_BATCHES: '3',
    MAX_MONTHLY_TRACE_CLASS_A: '4',
  });
  const body = `${JSON.stringify(makeValidTraceRecord())}\n`;
  const postFromIp = (ip, eoSecret = 'eo-sec-test') => send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-ndjson',
      ...(eoSecret ? { 'X-PRTS-EO-Secret': eoSecret } : {}),
      'EO-Connecting-IP': ip,
    },
    body,
  });

  // IP A hits 2/day cap on 3rd request
  assert.equal((await postFromIp('203.0.113.10')).status, 200);
  assert.equal((await postFromIp('203.0.113.10')).status, 200);
  const ipThrottled = await postFromIp('203.0.113.10');
  assert.equal(ipThrottled.status, 202);
  assert.deepEqual(await ipThrottled.json(), { ok: true, accepted: 0, throttled: true, reason: 'ip_daily_cap' });

  // Spoofed EO-Connecting-IP without valid X-PRTS-EO-Secret falls back to 127.0.0.1, not trusted IP
  assert.equal((await postFromIp('198.51.100.77', 'wrong-secret')).status, 200);
  // Global daily cap = 3 reached, so next request from another verified IP hits daily_cap_reached
  const dayThrottled = await postFromIp('203.0.113.11');
  assert.equal(dayThrottled.status, 202);
  assert.deepEqual(await dayThrottled.json(), { ok: true, accepted: 0, throttled: true, reason: 'daily_cap_reached' });
  assert.equal(store.size, 3);

  // Separate fixture for monthly Class A fuse
  const { bucket: b2, store: s2 } = createMockAiTracesBucket();
  const f2 = sqlitePlazaFixture({
    AI_TRACES: b2,
    MAX_DAILY_TRACE_BATCHES_PER_IP: '10',
    MAX_DAILY_TRACE_BATCHES: '10',
    MAX_MONTHLY_TRACE_CLASS_A: '1',
  });
  assert.equal((await f2.send('/api/v1/ai-traces/submit', { method: 'POST', body })).status, 200);
  const monthThrottled = await f2.send('/api/v1/ai-traces/submit', { method: 'POST', body });
  assert.equal(monthThrottled.status, 202);
  assert.deepEqual(await monthThrottled.json(), { ok: true, accepted: 0, throttled: true, reason: 'monthly_cap_reached' });
  assert.equal(s2.size, 1);
});

test('ai-traces list and object endpoints enforce super-admin auth (ADMIN_TOKEN or super-admin session) and path traversal protection', async (t) => {
  const { bucket } = createMockAiTracesBucket();
  const { send, db } = sqlitePlazaFixture({ AI_TRACES: bucket });
  const sentEmails = [];
  t.mock.method(globalThis, 'fetch', async (_u, init) => {
    const params = new URLSearchParams(String(init?.body || ''));
    sentEmails.push({ to: params.get('ToAddress'), text: params.get('TextBody') || '' });
    return new Response(JSON.stringify({ EnvId: 'mock-env-id' }), { status: 200 });
  });

  const uploaded = await (await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body: `${JSON.stringify(makeValidTraceRecord())}\n`,
  })).json();
  const batchKey = uploaded.batchKey;
  const dayUtc = batchKey.split('/')[2];

  // Unauthenticated -> 401
  assert.equal((await send(`/api/v1/ai-traces/list?day=${dayUtc}&catalog=seq1`)).status, 401);
  assert.equal((await send(`/api/v1/ai-traces/object?key=${encodeURIComponent(batchKey)}`)).status, 401);

  // Register normal user (403) and super-admin user (200)
  const normalUser = await registerTestUser(send, db, 'regular_trace_user@example.com', '普通博士T', sentEmails);
  const superAdmin = await registerTestUser(send, db, 'qingshihen@gmail.com', '超管博士T', sentEmails);

  assert.equal((await send(`/api/v1/ai-traces/list?day=${dayUtc}&catalog=seq1`, {
    headers: { Authorization: `Bearer ${normalUser.token}` },
  })).status, 403);
  assert.equal((await send(`/api/v1/ai-traces/object?key=${encodeURIComponent(batchKey)}`, {
    headers: { Authorization: `Bearer ${normalUser.token}` },
  })).status, 403);

  // ADMIN_TOKEN can list & download
  const listByToken = await send(`/api/v1/ai-traces/list?day=${dayUtc}&catalog=seq1`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(listByToken.status, 200);
  const listJson = await listByToken.json();
  assert.equal(listJson.ok, true);
  assert.equal(listJson.count, 1);
  assert.equal(listJson.objects[0].key, batchKey);
  assert.ok(listJson.totalBytes > 0);

  // Super-admin session can also list & download exact .ndjson.gz bytes
  const objRes = await send(`/api/v1/ai-traces/object?key=${encodeURIComponent(batchKey)}`, {
    headers: { Authorization: `Bearer ${superAdmin.token}` },
  });
  assert.equal(objRes.status, 200);
  assert.equal(objRes.headers.get('Content-Type'), 'application/gzip');
  assert.equal(objRes.headers.get('Cache-Control'), 'private, no-store');
  const rawGz = Buffer.from(await objRes.arrayBuffer());
  const parsed = JSON.parse(zlib.gunzipSync(rawGz).toString('utf8').trim());
  assert.equal(parsed.traceId, '0123456789abcdef0123456789abcdef');

  // Traversal & invalid key checks
  for (const badKey of [
    '',
    'v2/seq1/2026-12-11/00-abc.ndjson.gz',
    'v1/seq1/../2026-12-11/00-abc.ndjson.gz',
    'v1/seq1/2026-12-11/00-abc.txt',
    'media/secret.webp',
  ]) {
    const res = await send(`/api/v1/ai-traces/object?key=${encodeURIComponent(badKey)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 400, badKey);
  }

  // Non-existent valid-looking key -> 404
  assert.equal((await send('/api/v1/ai-traces/object?key=v1/seq1/2026-12-11/00-missing.ndjson.gz', {
    headers: { Authorization: `Bearer ${token}` },
  })).status, 404);
});

test('ai-traces accepts relaxed v3.2.5 protocol caps (eq>48, slot=100, int32 pos/sk/id, bd=65535) and emits zero-PII field-level 400 logs', async (t) => {
  const { bucket, store } = createMockAiTracesBucket();
  const { send } = sqlitePlazaFixture({ AI_TRACES: bucket });

  // 1. Valid record exercising all relaxed v3.2.5 protocol caps
  const highCapFrame = {
    s: 3,
    r: 15,
    t: 650000,
    lv: 10,
    c: 999999,
    fr: 9999,
    rq: 999999,
    gt: 99999,
    sr: 99999,
    sk: [-2147483648, -100, 0, 123456, 2147483647],
    sh: Array.from({ length: 32 }, (_, idx) => [idx === 0 ? 100 : (idx === 1 ? 255 : idx), 6, -5000 - idx, idx % 2]),
    p: Array.from({ length: 64 }, (_, idx) => [
      -1000 - idx,
      2000 + idx,
      idx === 0 ? -2147483648 : (idx === 1 ? 2147483647 : -65537),
      2,
      1,
      Array.from({ length: 24 }, (_, eqIdx) => 300 + eqIdx),
    ]),
    eq: Array.from({ length: 64 }, (_, idx) => [1000 + idx, -200 - idx]),
    bd: Array.from({ length: 48 }, (_, idx) => [idx + 1, idx === 0 ? 65535 : 100, idx === 0 ? 65535 : 5]),
  };
  const relaxedRecord = makeValidTraceRecord({
    traceId: 'dddddddddddddddddddddddddddddddd',
    stageId: 's'.repeat(120),
    bossId: 'b'.repeat(120),
    hiddenBossId: 'h'.repeat(120),
    strategistId: 't'.repeat(120),
    bannedBonds: Array.from({ length: 48 }, (_, i) => `bond_${String(i).padStart(2, '0')}_${'x'.repeat(50)}`),
    prepTrace: [makePrepFrame(1, 1), makePrepFrame(2, 8), highCapFrame],
    rounds: [
      {
        r: 15,
        hp: { '1': 30, '2': 28 },
        boards: {
          '2': Array.from({ length: 64 }, (_, idx) => [
            -9000 - idx,
            idx === 0 ? -2147483648 : 2147483647,
            2,
            1,
            Array.from({ length: 24 }, (_, e) => 500 + e),
          ]),
        },
        bonds: {
          '2': Array.from({ length: 48 }, (_, idx) => [idx + 1, 65535, 65535]),
        },
      },
    ],
  });

  const okRes = await send('/api/v1/ai-traces/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' },
    body: `${JSON.stringify(relaxedRecord)}\n`,
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.accepted, 1);
  const stored = JSON.parse(zlib.gunzipSync(Buffer.from(store.get(okJson.batchKey).body)).toString('utf8').trim());
  assert.equal(stored.prepTrace[2].eq.length, 64);
  assert.equal(stored.prepTrace[2].sh[0][0], 100);
  assert.equal(stored.prepTrace[2].p[0][2], -2147483648);
  assert.deepEqual(stored.prepTrace[2].bd[0], [1, 65535, 65535]);

  // 2. Field-level 400 diagnostic logs via console.warn must report exact static field tags and leak ZERO PII
  const warns = [];
  t.mock.method(console, 'warn', (...args) => {
    warns.push(args);
  });

  const rejectCases = [
    {
      label: 'eq > 128',
      expectedDetail: 'frame_eq_len',
      record: makeValidTraceRecord({
        prepTrace: [
          makePrepFrame(1, 1),
          makePrepFrame(2, 2),
          { ...makePrepFrame(3, 3), eq: Array.from({ length: 129 }, (_, i) => [i, i]) },
        ],
      }),
    },
    {
      label: 'sh slot > 255',
      expectedDetail: 'frame_sh_slot_out_of_range',
      record: makeValidTraceRecord({
        prepTrace: [
          makePrepFrame(1, 1),
          makePrepFrame(2, 2),
          { ...makePrepFrame(3, 3), sh: [[256, 3, 1042, 0]] },
        ],
      }),
    },
    {
      label: 'frame p position out of int32',
      expectedDetail: 'frame_p_pos_out_of_range',
      record: makeValidTraceRecord({
        prepTrace: [
          makePrepFrame(1, 1),
          makePrepFrame(2, 2),
          { ...makePrepFrame(3, 3), p: [[1, 2, 2147483648, 1, 0, []]] },
        ],
      }),
    },
    {
      label: 'PII-looking unknown seat key must NOT appear in reject log',
      expectedDetail: 'round_hp_invalid_seat_key',
      forbiddenLeak: 'SECRET_DOCTOR_NICKNAME_999',
      record: makeValidTraceRecord({
        rounds: [{ r: 10, hp: { SECRET_DOCTOR_NICKNAME_999: 30 } }],
      }),
    },
    {
      label: 'PII value in forbidden key must NOT appear in reject log',
      expectedDetail: 'forbidden_key:nickname',
      forbiddenLeak: 'PRIVATE_PLAYER_VALUE_888',
      record: { ...makeValidTraceRecord(), nickname: 'PRIVATE_PLAYER_VALUE_888' },
    },
  ];

  for (const tc of rejectCases) {
    warns.length = 0;
    const bodyText = `${JSON.stringify(tc.record)}\n`;
    const res = await send('/api/v1/ai-traces/submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Content-Length': String(Buffer.byteLength(bodyText, 'utf8')),
      },
      body: bodyText,
    });
    assert.equal(res.status, 400, tc.label);
    assert.deepEqual(await res.json(), { ok: false, error: 'invalid_schema' });
    assert.equal(warns.length, 1, `expected 1 warn for ${tc.label}`);
    assert.equal(warns[0][0], '[ai-traces] reject');
    const meta = warns[0][1];
    assert.equal(meta.status, 400);
    assert.equal(meta.code, 'invalid_schema');
    assert.equal(meta.detail, tc.expectedDetail, tc.label);
    assert.equal(meta.cl, String(Buffer.byteLength(bodyText, 'utf8')));
    assert.equal(meta.ce, '');
    if (tc.forbiddenLeak) {
      assert.ok(!JSON.stringify(warns).includes(tc.forbiddenLeak), `log leaked PII for ${tc.label}`);
    }
  }
});
