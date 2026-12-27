import { cleanupMetaDedupe, submitMeta, summaryMeta } from './metaRoutes.mjs';
import { handleActivityRequest, processDueActivityDraws } from './activityRoutes.mjs';
import { handleAnnouncementRequest } from './announcementRoutes.mjs';
import {
  handleGetAiTraceObject,
  handleListAiTraces,
  handleSubmitAiTraces,
} from './aiTraceRoutes.mjs';
import {
  handleAdminListSponsors,
  handleAdminSyncSponsors,
  handleListSponsors,
  handleSiteVisit,
} from './sponsorRoutes.mjs';
import {
  handleAdminPullAfdianSponsors,
  handleAfdianWebhook,
  syncAfdianSponsorsFromOpenApi,
} from './afdianSync.mjs';
import { relayRequest } from './companionRelay.mjs';
export { CompanionRelayRoom } from './companionRelay.mjs';
import {
  handleAdminBanUser,
  handleAdminDeleteComment,
  handleAdminDeleteComp,
  handleAdminSeedComps,
  handleCreateComment,
  handleCreateComp,
  handleCreateShareCode,
  handleDeleteComment,
  handleDeleteComp,
  handleGetCompDetail,
  handleGetCompsVersion,
  handleGetMe,
  handleGetMedia,
  handleGetShareCode,
  handleListComments,
  handleLogin,
  handleLogout,
  handleRegister,
  handleResetPassword,
  handleSendEmailCode,
  handleSyncComps,
  handleUpdateComp,
  handleUpdateProfile,
  handleUploadMedia,
  handleVoteComment,
  handleVoteComp,
} from './plazaRoutes.mjs';
import {
  handleCreateTicket,
  handleDeleteTicket,
  handleListTickets,
  handleUpdateTicket,
  handleUploadTicketMedia,
} from './ticketRoutes.mjs';
import {
  handleCreateBoardComment,
  handleCreateBoardPost,
  handleDeleteBoardComment,
  handleDeleteBoardPost,
  handleListBoardComments,
  handleListBoardPosts,
  handleToggleBoardVote,
  handleUpdateBoardPost,
} from './boardRoutes.mjs';

const PRODUCTS = new Set(['stronghold', 'telemetry']);
const PLATFORMS = new Set(['win', 'android']);
const CHANNELS = new Set(['stable', 'beta']);
const GITHUB_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const RELAY_HOSTS = new Set(['cdn.prts325.top', 'api.prts325.top']);
const DOWNLOAD_HOSTS = new Set([
  'cdn.arknightsprts.ggff.net', 'api.arknightsprts.ggff.net',
  ...RELAY_HOSTS,
  'prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com',
  ...GITHUB_HOSTS,
]);
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-p(?:0|[1-9]\d*))?$/;
const BASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const CORS = { 'Access-Control-Allow-Origin': '*' };

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...CORS, ...headers } });
}

function validTarget({ product, platform, channel }) {
  return PRODUCTS.has(product) && PLATFORMS.has(platform) && CHANNELS.has(channel);
}

function trustedUrl(value, hosts = DOWNLOAD_HOSTS) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.has(url.hostname) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.exec(value)?.[0] === value;
}

function validNative(entry, product, platform) {
  if (entry === null) return true;
  const { version, downloadUrl, size, sha256, relayUrl } = entry;
  if (!matches(version, VERSION) || !trustedUrl(downloadUrl)
    || (entry.product !== undefined && entry.product !== product)
    || (size !== undefined && (!Number.isSafeInteger(size) || size <= 0 || size > 512 * 1024 * 1024))
    || (sha256 !== undefined && !matches(sha256, /^[a-f0-9]{64}$/i))) return false;
  if (relayUrl === undefined) return true;
  const url = trustedUrl(relayUrl, RELAY_HOSTS);
  if (!url || url.port || relayUrl !== url.origin + url.pathname) return false;
  const asset = parseReleasePath(url.pathname);
  return asset !== null && asset.filename.toLowerCase().endsWith(platform === 'win' ? '.exe' : '.apk');
}

function validMirrorUrls(mirrorUrls) {
  if (mirrorUrls === undefined || mirrorUrls === null) return true;
  return Array.isArray(mirrorUrls)
    && mirrorUrls.length >= 1
    && mirrorUrls.length <= 4
    && mirrorUrls.every((u) => trustedUrl(u));
}

function validPatch(entry, kind, product) {
  return entry == null || (entry.product === product && (entry.kind === undefined || entry.kind === kind)
    && matches(entry.version, VERSION) && matches(entry.minNativeVersion, VERSION)
    && (entry.maxNativeVersion == null || matches(entry.maxNativeVersion, VERSION))
    && Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size <= 30 * 1024 * 1024
    && matches(entry.sha256, /^[a-f0-9]{64}$/i) && matches(entry.signature, /^[A-Za-z0-9+/]{86}==$/)
    && trustedUrl(entry.url)
    && validMirrorUrls(entry.mirrorUrls)
    && (kind !== 'ui-delta' || entry.delta === undefined)
    && (kind !== 'ui' || entry.delta == null || (validPatch(entry.delta, 'ui-delta', product)
      && entry.delta.version === entry.version && entry.delta.minNativeVersion === entry.minNativeVersion)));
}

function validUiByNative(value, product) {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length >= 1 && entries.length <= 32 && entries.every(([key, entry]) =>
    matches(key, BASE_VERSION) && entry != null && validPatch(entry, 'ui', product));
}

async function authorized(header, token) {
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([header || '', `Bearer ${token}`]
    .map((value) => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  if (typeof crypto.subtle.timingSafeEqual === 'function') return crypto.subtle.timingSafeEqual(actual, expected);
  const left = new Uint8Array(actual);
  const right = new Uint8Array(expected);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

async function getManifest(url, env) {
  const product = url.searchParams.get('product');
  const platform = url.searchParams.get('platform') ?? 'win';
  const channel = url.searchParams.get('channel') ?? 'stable';
  const nativeParam = url.searchParams.get('native');
  if (!validTarget({ product, platform, channel })) return json({ error: 'invalid_manifest_target' }, 400);
  const row = await env.DB.prepare('SELECT manifest_json FROM releases WHERE product = ? AND platform = ? AND channel = ?')
    .bind(product, platform, channel).first();
  const stored = row ? JSON.parse(row.manifest_json) : {};
  const manifest = {
    schemaVersion: 1, product, platform, channel, updatedAt: stored.updatedAt ?? null,
    native: stored.native ?? null, data: stored.data ?? null,
    ui: stored.uiByNative && nativeParam && Object.prototype.hasOwnProperty.call(stored.uiByNative, nativeParam)
      ? stored.uiByNative[nativeParam] : stored.ui ?? null,
  };
  const cacheControl = url.searchParams.has('_t')
    ? 'private, no-store'
    : 'public, max-age=60, s-maxage=120, stale-while-revalidate=60';
  return json(manifest, 200, { 'Cache-Control': cacheControl });
}

async function putManifest(request, env) {
  if (!env.ADMIN_TOKEN) return json({ error: 'admin_unavailable' }, 503);
  if (!await authorized(request.headers.get('Authorization'), env.ADMIN_TOKEN)) return json({ error: 'unauthorized' }, 401);
  let manifest;
  try {
    manifest = await request.json();
  } catch {
    return json({ error: 'invalid_manifest' }, 400);
  }
  if (!manifest || manifest.schemaVersion !== 1 || !validTarget(manifest)) return json({ error: 'invalid_manifest' }, 400);
  const { product, platform, channel, native = null, ui = null, data = null, uiByNative } = manifest;
  if (!validNative(native, product, platform)
    || !validPatch(ui, 'ui', product) || !validPatch(data, 'data', product) || !validUiByNative(uiByNative, product)) {
    return json({ error: 'invalid_manifest' }, 400);
  }
  const updatedAt = new Date().toISOString();
  const release = { schemaVersion: 1, product, platform, channel, updatedAt, native, ui, data };
  if (uiByNative != null) release.uiByNative = uiByNative;
  await env.DB.prepare(`INSERT INTO releases (product, platform, channel, manifest_json, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(product, platform, channel) DO UPDATE SET
    manifest_json = excluded.manifest_json, updated_at = excluded.updated_at`)
    .bind(product, platform, channel, JSON.stringify(release), updatedAt).run();
  return json({ ok: true, updatedAt });
}

const MAX_PATCH_ASSET_BYTES = 24 * 1024 * 1024;

function parseReleasePath(pathname, prefix = '/releases/') {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  const parts = rest.split('/');
  if (parts.length !== 2) return null;
  const [tag, filename] = parts;
  if (!matches(tag, /^[A-Za-z0-9._-]{1,64}$/) || !matches(filename, /^[A-Za-z0-9._-]{1,128}$/)
    || !/^.+\.(zip|json|exe|apk|sha256)$/i.test(filename)
    || tag.includes('..') || filename.includes('..')) return null;
  return { tag, filename, key: `${tag}/${filename}`, installer: /\.(exe|apk)$/i.test(filename) };
}

async function putReleaseAsset(request, url, env) {
  if (!env.ADMIN_TOKEN) return json({ error: 'admin_unavailable' }, 503);
  if (!await authorized(request.headers.get('Authorization'), env.ADMIN_TOKEN)) return json({ error: 'unauthorized' }, 401);
  if (!env.PATCHES) return json({ error: 'patch_storage_unavailable' }, 503);
  const parsed = parseReleasePath(url.pathname, '/v1/admin/releases/');
  if (!parsed || parsed.installer) return json({ error: 'invalid_release_path' }, 400);
  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (declaredLen > MAX_PATCH_ASSET_BYTES) return json({ error: 'asset_too_large' }, 413);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_PATCH_ASSET_BYTES) {
    return json({ error: bytes.byteLength ? 'asset_too_large' : 'empty_asset' }, bytes.byteLength ? 413 : 400);
  }
  const contentType = request.headers.get('Content-Type')
    || (parsed.filename.endsWith('.zip') ? 'application/zip' : 'application/octet-stream');
  await env.PATCHES.put(parsed.key, bytes, {
    metadata: { contentType, size: bytes.byteLength, uploadedAt: new Date().toISOString() },
  });
  return json({ ok: true, key: parsed.key, size: bytes.byteLength });
}

async function deleteReleaseAsset(request, url, env) {
  if (!env.ADMIN_TOKEN) return json({ error: 'admin_unavailable' }, 503);
  if (!await authorized(request.headers.get('Authorization'), env.ADMIN_TOKEN)) return json({ error: 'unauthorized' }, 401);
  if (!env.PATCHES) return json({ error: 'patch_storage_unavailable' }, 503);
  const parsed = parseReleasePath(url.pathname, '/v1/admin/releases/');
  if (!parsed) return json({ error: 'invalid_release_path' }, 400);
  await env.PATCHES.delete(parsed.key);
  return json({ ok: true, key: parsed.key });
}

async function getRelease(url, method, env, ctx) {
  const parsed = parseReleasePath(url.pathname);
  if (!parsed) return json({ error: 'invalid_release_path' }, 400, { 'Cache-Control': 'no-store' });
  const { tag, filename, key, installer } = parsed;

  // 整包只走上游流，避免命中旧包或 clone 后慢速分支缓冲整个附件。
  const cache = installer ? undefined : globalThis.caches?.default;
  const cacheKey = cache && new Request(`${url.origin}${url.pathname}`);
  const cached = await cache?.match(cacheKey);
  if (cached) return cached;

  // Serve private hot-update patches directly from Cloudflare KV (hidden from public GitHub Releases)
  if (!installer && env.PATCHES) {
    try {
      const stored = await env.PATCHES.getWithMetadata(key, 'stream');
      if (stored && stored.value) {
        const headers = new Headers({
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': IMMUTABLE,
          'Content-Type': stored.metadata?.contentType || (filename.endsWith('.zip') ? 'application/zip' : 'application/octet-stream'),
          'X-PRTS-Asset-Origin': 'kv',
        });
        if (Number.isSafeInteger(stored.metadata?.size) && stored.metadata.size > 0) {
          headers.set('Content-Length', String(stored.metadata.size));
        }
        const response = new Response(stored.value, { status: 200, headers });
        if (cache && method === 'GET') {
          const write = cache.put(cacheKey, response.clone()).catch(() => {});
          if (ctx?.waitUntil) ctx.waitUntil(write);
          else await write;
        }
        return response;
      }
    } catch {}
  }

  if (!matches(env.GITHUB_REPO, /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/) || env.GITHUB_REPO.includes('..')) {
    return json({ error: 'release_proxy_unavailable' }, 503, { 'Cache-Control': 'no-store' });
  }

  let upstreamUrl = `https://github.com/${env.GITHUB_REPO}/releases/download/${tag}/${filename}`;
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      const upstream = await fetch(upstreamUrl, { method, redirect: 'manual' });
      const location = upstream.headers.get('Location');
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        await upstream.body?.cancel();
        const next = location && new URL(location, upstreamUrl).href;
        if (redirects < 5 && trustedUrl(next, GITHUB_HOSTS)) {
          upstreamUrl = next;
          continue;
        }
        return json({ error: 'invalid_upstream_redirect' }, 502, { 'Cache-Control': 'no-store' });
      }
      const headers = new Headers(upstream.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('Cache-Control', upstream.status === 200 ? IMMUTABLE : 'no-store');
      headers.set('X-PRTS-Asset-Origin', 'github-relay');
      headers.delete('Set-Cookie');
      headers.delete('Accept-Ranges');
      headers.delete('Location');
      const response = new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
      if (cache && method === 'GET' && upstream.status === 200
        && Number(headers.get('Content-Length')) <= MAX_PATCH_ASSET_BYTES) {
        const write = cache.put(cacheKey, response.clone()).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(write);
        else await write;
      }
      return response;
    }
  } catch {}
  return json({ error: 'release_upstream_failed' }, 502, { 'Cache-Control': 'no-store' });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const { pathname } = url;
      const { method } = request;
      if (method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            ...CORS,
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding, Authorization, Range, If-None-Match, X-PRTS-Host-Token, X-PRTS-Peer-Id, X-PRTS-Trace-Schema, X-PRTS-Trace-Count, X-PRTS-Catalog',
            'Access-Control-Expose-Headers': 'ETag, X-PRTS-Cache, X-PRTS-Asset-Origin, X-PRTS-Frame-Seq, X-PRTS-Room-Status, X-PRTS-Peer-Count, X-PRTS-Trace-Key, X-PRTS-Trace-Count',
            'Access-Control-Max-Age': '86400',
          },
        });
      }
      if (method === 'POST' && (pathname === '/api/v1/meta/submit' || pathname === '/v1/meta/submit')) return await submitMeta(request, env, json);
      if (method === 'GET' && (pathname === '/api/v1/meta/summary' || pathname === '/v1/meta/summary')) return await summaryMeta(url, env, json);
      if (method === 'POST' && (pathname === '/api/v1/ai-traces/submit' || pathname === '/v1/ai-traces/submit')) return await handleSubmitAiTraces(request, env);
      if (method === 'GET' && (pathname === '/api/v1/ai-traces/list' || pathname === '/v1/ai-traces/list')) return await handleListAiTraces(request, url, env);
      if (method === 'GET' && (pathname === '/api/v1/ai-traces/object' || pathname === '/v1/ai-traces/object')) return await handleGetAiTraceObject(request, url, env);
      if (method === 'GET' && (pathname === '/v1/sponsors' || pathname === '/api/v1/sponsors')) return await handleListSponsors(request, url, env, ctx);
      if (method === 'POST' && (pathname === '/v1/site/visit' || pathname === '/api/v1/site/visit')) return await handleSiteVisit(env);
      if (method === 'POST' && (pathname === '/v1/webhooks/afdian' || pathname === '/api/v1/webhooks/afdian')) return await handleAfdianWebhook(request, url, env, ctx);
      if (pathname.startsWith('/v1/companion/')) return await relayRequest(request, env);
      if ((method === 'GET' || method === 'HEAD') && pathname === '/health') {
        return method === 'HEAD'
          ? new Response(null, { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } })
          : json({ ok: true, service: 'prts-stronghold-api', version: '1.2.0' });
      }
      if (method === 'GET' && pathname === '/v1/manifest.json') return await getManifest(url, env);
      if (method === 'PUT' && pathname === '/v1/admin/manifest') return await putManifest(request, env);
      if (method === 'PUT' && pathname.startsWith('/v1/admin/releases/')) return await putReleaseAsset(request, url, env);
      if (method === 'DELETE' && pathname.startsWith('/v1/admin/releases/')) return await deleteReleaseAsset(request, url, env);
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/releases/')) {
        const response = await getRelease(url, method, env, ctx);
        if (method === 'GET') return response;
        await response.body?.cancel();
        return new Response(null, response);
      }

      if (method === 'POST' && pathname === '/v1/share-codes') return await handleCreateShareCode(request, env);
      const shareCodeMatch = /^\/v1\/share-codes\/([A-Za-z0-9]{6,16})$/.exec(pathname);
      if (method === 'GET' && shareCodeMatch) return await handleGetShareCode(request, env, shareCodeMatch[1]);
      if (method === 'GET' && pathname.startsWith('/v1/share-codes/')) return json({ error: 'invalid_share_code', message: '阵容短分享码格式无效' }, 400);

      // Media (R2)
      if (method === 'POST' && pathname === '/v1/media') return await handleUploadMedia(request, env);
      if (method === 'POST' && pathname === '/v1/tickets/media') return await handleUploadTicketMedia(request, env);
      if (method === 'GET' && pathname.startsWith('/media/')) return await handleGetMedia(url, env, ctx, request);

      if (/^\/v1\/(?:admin\/)?announcements(?:\/|$)/.test(pathname)) {
        return await handleAnnouncementRequest(request, env, url, authorized);
      }

      if (/^\/v1\/(?:admin\/)?activities(?:\/|$)/.test(pathname)) {
        try {
          return await handleActivityRequest(request, env, pathname, authorized, ctx);
        } catch {
          // D1 异常可能带绑定参数，禁止记录导入的奖码。
          console.error('[activity] request failed:', method);
          return json({ error: 'internal_error' }, 500, { 'Cache-Control': 'private, no-store', Vary: 'Authorization' });
        }
      }

      // Feedback & Bug Tickets
      if (method === 'POST' && pathname === '/v1/tickets') return await handleCreateTicket(request, env);
      if (method === 'GET' && pathname === '/v1/tickets') return await handleListTickets(request, url, env);
      const ticketDetailMatch = /^\/v1\/tickets\/(tk-[A-Za-z0-9_-]{6,40})$/.exec(pathname);
      if (ticketDetailMatch) {
        const ticketId = ticketDetailMatch[1];
        if (method === 'PATCH') return await handleUpdateTicket(request, env, ticketId);
        if (method === 'DELETE') return await handleDeleteTicket(request, env, ticketId);
      }

      if (pathname === '/v1/board/posts') {
        if (method === 'GET') return await handleListBoardPosts(request, url, env);
        if (method === 'POST') return await handleCreateBoardPost(request, env);
      }
      const boardVote = /^\/v1\/board\/posts\/(bp-[A-Za-z0-9_-]{6,40})\/vote$/.exec(pathname);
      if (method === 'POST' && boardVote) return await handleToggleBoardVote(request, env, boardVote[1]);
      const boardComments = /^\/v1\/board\/posts\/(bp-[A-Za-z0-9_-]{6,40})\/comments$/.exec(pathname);
      if (boardComments) {
        if (method === 'GET') return await handleListBoardComments(request, env, boardComments[1]);
        if (method === 'POST') return await handleCreateBoardComment(request, env, boardComments[1]);
      }
      const boardComment = /^\/v1\/board\/comments\/(bc-[A-Za-z0-9_-]{6,40})$/.exec(pathname);
      if (method === 'DELETE' && boardComment) return await handleDeleteBoardComment(request, env, boardComment[1]);
      const boardPost = /^\/v1\/board\/posts\/(bp-[A-Za-z0-9_-]{6,40})$/.exec(pathname);
      if (boardPost) {
        if (method === 'PATCH') return await handleUpdateBoardPost(request, env, boardPost[1]);
        if (method === 'DELETE') return await handleDeleteBoardPost(request, env, boardPost[1]);
      }

      // Unified Email + Password Auth
      if (method === 'POST' && pathname === '/v1/auth/email/send-code') return await handleSendEmailCode(request, env);
      if (method === 'POST' && pathname === '/v1/auth/register') return await handleRegister(request, env);
      if (method === 'POST' && pathname === '/v1/auth/login') return await handleLogin(request, env);
      if (method === 'POST' && pathname === '/v1/auth/reset-password') return await handleResetPassword(request, env);
      if (method === 'GET' && pathname === '/v1/auth/me') return await handleGetMe(request, env);
      if (method === 'PUT' && pathname === '/v1/auth/profile') return await handleUpdateProfile(request, env, ctx);
      if (method === 'POST' && pathname === '/v1/auth/logout') return await handleLogout(request, env);

      // Community Comps Plaza
      if (method === 'GET' && pathname === '/v1/comps/version') return await handleGetCompsVersion(request, url, env);
      if (method === 'GET' && pathname === '/v1/comps/sync') return await handleSyncComps(request, url, env, ctx);
      if (method === 'POST' && pathname === '/v1/comps') return await handleCreateComp(request, env, ctx);
      const compVoteMatch = /^\/v1\/comps\/([A-Za-z0-9._-]{1,80})\/vote$/.exec(pathname);
      if (method === 'POST' && compVoteMatch) return await handleVoteComp(request, env, decodeURIComponent(compVoteMatch[1]), ctx);
      const compCommentsMatch = /^\/v1\/comps\/([A-Za-z0-9._-]{1,80})\/comments$/.exec(pathname);
      if (compCommentsMatch) {
        const compId = decodeURIComponent(compCommentsMatch[1]);
        if (method === 'GET') return await handleListComments(request, env, compId, url);
        if (method === 'POST') return await handleCreateComment(request, env, compId, ctx);
      }
      const compDetailMatch = /^\/v1\/comps\/([A-Za-z0-9._-]{1,80})$/.exec(pathname);
      if (compDetailMatch) {
        const compId = decodeURIComponent(compDetailMatch[1]);
        if (method === 'GET') return await handleGetCompDetail(request, env, compId);
        if (method === 'PUT') return await handleUpdateComp(request, env, compId, ctx);
        if (method === 'DELETE') return await handleDeleteComp(request, env, compId, ctx);
      }

      // Comments
      const commentVoteMatch = /^\/v1\/comments\/([A-Za-z0-9._-]{1,80})\/vote$/.exec(pathname);
      if (method === 'POST' && commentVoteMatch) return await handleVoteComment(request, env, decodeURIComponent(commentVoteMatch[1]));
      const commentDeleteMatch = /^\/v1\/comments\/([A-Za-z0-9._-]{1,80})$/.exec(pathname);
      if (method === 'DELETE' && commentDeleteMatch) return await handleDeleteComment(request, env, decodeURIComponent(commentDeleteMatch[1]), ctx);

      // Admin Plaza Management
      if (pathname.startsWith('/v1/admin/')) {
        if (!env.ADMIN_TOKEN) return json({ error: 'admin_unavailable' }, 503);
        if (!await authorized(request.headers.get('Authorization'), env.ADMIN_TOKEN)) return json({ error: 'unauthorized' }, 401);
        if (method === 'POST' && pathname === '/v1/admin/comps/seed') return await handleAdminSeedComps(request, env, ctx);
        const adminCompMatch = /^\/v1\/admin\/comps\/([A-Za-z0-9._-]{1,80})$/.exec(pathname);
        if (method === 'DELETE' && adminCompMatch) return await handleAdminDeleteComp(env, decodeURIComponent(adminCompMatch[1]), request, ctx);
        const adminCommentMatch = /^\/v1\/admin\/comments\/([A-Za-z0-9._-]{1,80})$/.exec(pathname);
        if (method === 'DELETE' && adminCommentMatch) return await handleAdminDeleteComment(env, decodeURIComponent(adminCommentMatch[1]), request, ctx);
        const adminBanMatch = /^\/v1\/admin\/users\/([A-Za-z0-9._-]{1,80})\/ban$/.exec(pathname);
        if (method === 'POST' && adminBanMatch) return await handleAdminBanUser(env, decodeURIComponent(adminBanMatch[1]));
        if (method === 'GET' && pathname === '/v1/admin/sponsors') return await handleAdminListSponsors(env);
        if (method === 'POST' && pathname === '/v1/admin/sponsors/sync') return await handleAdminSyncSponsors(request, env, ctx);
        if (method === 'POST' && pathname === '/v1/admin/sponsors/pull-afdian') return await handleAdminPullAfdianSponsors(request, env, ctx);
      }

      return json({ error: 'not_found' }, 404);
    } catch (err) {
      console.error('[worker] unhandled error:', err);
      return json({ error: 'internal_error', message: '服务器内部错误，请稍后重试' }, 500, { 'Cache-Control': 'no-store' });
    }
  },
  async scheduled(_event, env, ctx) {
    const work = Promise.all([
      syncAfdianSponsorsFromOpenApi(env, null, ctx).catch(err => {
        console.error('[cron] afdian sponsor sync failed:', err?.message ?? err);
      }),
      cleanupMetaDedupe(env.DB).catch(err => {
        console.error('[cron] meta dedupe cleanup failed:', err?.message ?? err);
      }),
      processDueActivityDraws(env).catch(() => {
        console.error('[cron] activity draw failed');
      }),
    ]);
    if (ctx?.waitUntil) ctx.waitUntil(work);
    else await work;
  },
};
