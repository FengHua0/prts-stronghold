import { sha256Hex } from './cryptoAuth.mjs';

const ALLOWED_SOURCES = new Set(['afdian', 'early', 'manual']);
const EXTERNAL_KEY_RE = /^[A-Za-z0-9._:@-]{1,96}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
const MAX_SYNC_BODY_BYTES = 128 * 1024;
const MAX_SYNC_ITEMS = 500;
const MAX_DELETE_IDS = 200;
const MAX_AMOUNT = 1_000_000;
const MAX_DAILY_SITE_VISITS = 5000;
const PUBLIC_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';
const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' };
const CORS = { 'Access-Control-Allow-Origin': '*' };

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...CORS, ...headers } });
}

function affectedChanges(res) {
  return Number(res?.meta?.changes ?? res?.changes ?? 0);
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const stripWeak = value => value.trim().replace(/^W\//i, '');
  const target = stripWeak(etag);
  return ifNoneMatch.split(',').some(part => {
    const token = part.trim();
    return token === '*' || stripWeak(token) === target;
  });
}

function buildSponsorCacheKeys(origin) {
  return [
    new Request(`${origin}/v1/sponsors`, { method: 'GET' }),
    new Request(`${origin}/api/v1/sponsors`, { method: 'GET' }),
  ];
}

const DEFAULT_SPONSOR_CACHE_ORIGINS = [
  'https://api.prts325.top',
  'https://origin-api.prts325.top',
  'https://api.arknightsprts.ggff.net',
];

export async function invalidateSponsorCache(requestOrOrigin, ctx) {
  const cache = globalThis.caches?.default;
  if (!cache) return;
  const origins = new Set(DEFAULT_SPONSOR_CACHE_ORIGINS);
  if (typeof requestOrOrigin === 'string' && requestOrOrigin.trim()) {
    try {
      origins.add(new URL(requestOrOrigin).origin);
    } catch {}
  } else if (requestOrOrigin?.url) {
    try {
      origins.add(new URL(requestOrOrigin.url).origin);
    } catch {}
  }
  const keys = [];
  for (const origin of origins) {
    keys.push(...buildSponsorCacheKeys(origin));
  }
  const work = Promise.all(keys.map(key => cache.delete(key).catch(() => {})));
  if (ctx?.waitUntil) ctx.waitUntil(work);
  else await work;
}

class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function cleanDisplayName(raw) {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    throw new ValidationError('invalid_name', '赞助者昵称格式无效');
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 64) {
    throw new ValidationError('invalid_name', '赞助者昵称长度需在 1-64 个字符之间');
  }
  return trimmed;
}

function cleanBadge(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return '';
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) {
    throw new ValidationError('invalid_badge', '赞助标签格式无效');
  }
  const trimmed = raw.trim();
  if (trimmed.length > 24) {
    throw new ValidationError('invalid_badge', '赞助标签长度不能超过 24 个字符');
  }
  return trimmed;
}

function cleanAmount(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new ValidationError('invalid_amount', '赞助金额必须为有效数字');
  }
  const rounded = Math.round(num * 100) / 100;
  if (rounded <= 0 || rounded > MAX_AMOUNT) {
    throw new ValidationError('invalid_amount', '赞助金额需大于 0 且不超过 1,000,000');
  }
  return rounded;
}

function cleanSource(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!ALLOWED_SOURCES.has(value)) {
    throw new ValidationError('invalid_source', '赞助渠道仅支持 afdian / early / manual');
  }
  return value;
}

function cleanSortOrder(raw) {
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < -100000 || num > 100000) {
    throw new ValidationError('invalid_sort_order', '排序权重必须为 -100000 到 100000 之间的整数');
  }
  return num;
}

function cleanHidden(raw) {
  if (raw === undefined) return undefined;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (raw === 0 || raw === 1) return raw;
  throw new ValidationError('invalid_hidden', 'hidden 必须为布尔值或 0/1');
}

function cleanAmountMode(raw) {
  if (raw === undefined || raw === null || raw === '') return 'set';
  if (raw === 'set' || raw === 'increment') return raw;
  throw new ValidationError('invalid_amount_mode', 'amountMode 仅支持 set 或 increment');
}

function cleanIsoOrNull(raw, fieldName) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) {
      throw new ValidationError(`invalid_${fieldName}`, `${fieldName} 时间戳无效`);
    }
    return d.toISOString();
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) {
      throw new ValidationError(`invalid_${fieldName}`, `${fieldName} 日期格式无效`);
    }
    return new Date(parsed).toISOString();
  }
  throw new ValidationError(`invalid_${fieldName}`, `${fieldName} 格式无效`);
}

async function resolveExternalKey(rawKey, displayName) {
  if (rawKey !== undefined && rawKey !== null && String(rawKey).trim() !== '') {
    const trimmed = String(rawKey).trim();
    if (!EXTERNAL_KEY_RE.test(trimmed)) {
      throw new ValidationError('invalid_external_key', 'externalKey 格式仅允许字母数字及 . _ : @ -，长度 1-96');
    }
    return trimmed;
  }
  const digest = await sha256Hex(displayName.toLowerCase());
  return `name:${digest.slice(0, 20)}`;
}

async function normalizeSyncItem(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('invalid_item', `第 ${index + 1} 条记录必须为对象`);
  }
  const name = cleanDisplayName(raw.name);
  const amount = cleanAmount(raw.amount);
  const source = cleanSource(raw.source ?? 'afdian');
  const externalKey = await resolveExternalKey(raw.externalKey, name);
  const badge = cleanBadge(raw.badge);
  const sortOrder = cleanSortOrder(raw.sortOrder);
  const hidden = cleanHidden(raw.hidden);
  const amountMode = cleanAmountMode(raw.amountMode);
  const firstSponsoredAt = cleanIsoOrNull(raw.firstSponsoredAt, 'firstSponsoredAt');
  const lastSponsoredAt = cleanIsoOrNull(raw.lastSponsoredAt, 'lastSponsoredAt');
  return {
    id: `${source}:${externalKey}`,
    source,
    externalKey,
    name,
    amount,
    badge,
    sortOrder,
    hidden,
    amountMode,
    firstSponsoredAt,
    lastSponsoredAt,
  };
}

function mapPublicSponsorRow(row) {
  const item = {
    name: String(row.display_name),
    amount: Math.round(Number(row.amount) * 100) / 100,
    source: String(row.source),
  };
  if (typeof row.badge === 'string' && row.badge.trim()) {
    item.badge = row.badge.trim();
  }
  return item;
}

function mapAdminSponsorRow(row) {
  return {
    id: String(row.id),
    source: String(row.source),
    externalKey: String(row.external_key),
    name: String(row.display_name),
    amount: Math.round(Number(row.amount) * 100) / 100,
    badge: String(row.badge ?? ''),
    sortOrder: Number(row.sort_order ?? 0),
    hidden: Number(row.hidden ?? 0) === 1,
    firstSponsoredAt: row.first_sponsored_at ?? null,
    lastSponsoredAt: row.last_sponsored_at ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

async function siteVisitSnapshot(env, increment) {
  try {
    if (increment) {
      const configured = Number(env.MAX_DAILY_SITE_VISITS ?? MAX_DAILY_SITE_VISITS);
      const limit = Number.isSafeInteger(configured) ? Math.min(configured, MAX_DAILY_SITE_VISITS) : MAX_DAILY_SITE_VISITS;
      // 用数据库的 UTC 时钟在同一行判额、换日和自增，避免并发超额或额外写 rate_limits。
      const updated = await env.DB.prepare(`
        UPDATE site_visits
        SET recorded_visits = recorded_visits + 1,
            day_writes = CASE WHEN day_utc = date('now') THEN day_writes + 1 ELSE 1 END,
            day_utc = date('now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = 'plaza' AND (CASE WHEN day_utc = date('now') THEN day_writes ELSE 0 END) < ?
        RETURNING base_offset + recorded_visits AS siteVisits
      `).bind(limit).first();
      if (updated) return { siteVisits: updated.siteVisits, counted: true };
    }
    const row = await env.DB.prepare(
      "SELECT base_offset + recorded_visits AS siteVisits FROM site_visits WHERE id = 'plaza'",
    ).first();
    return { siteVisits: row?.siteVisits, counted: false };
  } catch (err) {
    if (!/no such table: (?:main\.)?site_visits\b/i.test(err.message)) throw err;
    return { siteVisits: undefined, counted: false };
  }
}

export async function handleSiteVisit(env) {
  const { siteVisits, counted } = await siteVisitSnapshot(env, true);
  return json({ ok: true, siteVisits: siteVisits ?? null, counted }, 200, PRIVATE_NO_STORE);
}

export async function handleListSponsors(request, url, env, ctx) {
  const bypassCache = url.searchParams.has('_t');
  const cache = !bypassCache ? globalThis.caches?.default : null;
  const cacheKey = cache ? new Request(`${url.origin}${url.pathname}`, { method: 'GET' }) : null;

  if (cache && cacheKey) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const cachedEtag = cached.headers.get('ETag');
      if (etagMatches(request.headers.get('If-None-Match'), cachedEtag)) {
        return new Response(null, {
          status: 304,
          headers: { ...CORS, ETag: cachedEtag, 'Cache-Control': PUBLIC_CACHE_CONTROL, 'X-PRTS-Cache': 'HIT' },
        });
      }
      const cloned = new Response(cached.body, cached);
      cloned.headers.set('X-PRTS-Cache', 'HIT');
      return cloned;
    }
  }

  let rows;
  try {
    const res = await env.DB.prepare(
      `SELECT display_name, amount, source, badge, updated_at
       FROM sponsors
       WHERE hidden = 0 AND amount > 0
       ORDER BY amount DESC, sort_order ASC, created_at ASC, id ASC`,
    ).all();
    rows = Array.isArray(res?.results) ? res.results : [];
  } catch (err) {
    const msg = String(err?.message ?? err ?? '');
    if (msg.includes('no such table')) {
      return json(
        { ok: true, source: 'd1', updatedAt: null, count: 0, items: [] },
        200,
        PRIVATE_NO_STORE,
      );
    }
    throw err;
  }

  const items = rows.map(mapPublicSponsorRow);
  let updatedAt = null;
  for (const row of rows) {
    if (typeof row.updated_at === 'string' && (!updatedAt || row.updated_at > updatedAt)) {
      updatedAt = row.updated_at;
    }
  }

  const payload = {
    ok: true,
    source: 'd1',
    updatedAt,
    count: items.length,
    items,
    siteVisits: (await siteVisitSnapshot(env, false)).siteVisits,
  };
  const bodyText = JSON.stringify(payload);
  const etag = `W/"sp-${(await sha256Hex(bodyText)).slice(0, 16)}"`;

  if (!bypassCache && etagMatches(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, {
      status: 304,
      headers: { ...CORS, ETag: etag, 'Cache-Control': PUBLIC_CACHE_CONTROL, 'X-PRTS-Cache': 'MISS' },
    });
  }

  const headers = {
    ...CORS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': bypassCache ? 'private, no-store' : PUBLIC_CACHE_CONTROL,
    ETag: etag,
    'X-PRTS-Cache': bypassCache ? 'BYPASS' : 'MISS',
  };
  const response = new Response(bodyText, { status: 200, headers });

  if (cache && cacheKey) {
    const write = cache.put(cacheKey, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(write);
    else await write;
  }

  return response;
}

export async function handleAdminListSponsors(env) {
  const res = await env.DB.prepare(
    `SELECT id, source, external_key, display_name, amount, badge, sort_order, hidden,
            first_sponsored_at, last_sponsored_at, created_at, updated_at
     FROM sponsors
     ORDER BY hidden ASC, amount DESC, sort_order ASC, created_at ASC, id ASC`,
  ).all();
  const rows = Array.isArray(res?.results) ? res.results : [];
  const items = rows.map(mapAdminSponsorRow);
  return json({ ok: true, count: items.length, items }, 200, PRIVATE_NO_STORE);
}

export async function handleAdminSyncSponsors(request, env, ctx) {
  const rawBody = await request.text();
  if (rawBody.length > MAX_SYNC_BODY_BYTES) {
    return json({ ok: false, error: 'payload_too_large', message: '同步请求体过大' }, 413, PRIVATE_NO_STORE);
  }
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: 'invalid_json', message: 'JSON 格式无效' }, 400, PRIVATE_NO_STORE);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ ok: false, error: 'invalid_payload', message: '请求体必须为 JSON 对象' }, 400, PRIVATE_NO_STORE);
  }

  const rawItems = body.items === undefined ? [] : body.items;
  const rawDeleteIds = body.deleteIds === undefined ? [] : body.deleteIds;
  if (!Array.isArray(rawItems) || rawItems.length > MAX_SYNC_ITEMS) {
    return json({ ok: false, error: 'invalid_items', message: `items 必须为长度不超过 ${MAX_SYNC_ITEMS} 的数组` }, 400, PRIVATE_NO_STORE);
  }
  if (!Array.isArray(rawDeleteIds) || rawDeleteIds.length > MAX_DELETE_IDS) {
    return json({ ok: false, error: 'invalid_delete_ids', message: `deleteIds 必须为长度不超过 ${MAX_DELETE_IDS} 的数组` }, 400, PRIVATE_NO_STORE);
  }

  let normalizedItems;
  try {
    normalizedItems = [];
    for (let i = 0; i < rawItems.length; i += 1) {
      normalizedItems.push(await normalizeSyncItem(rawItems[i], i));
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      return json({ ok: false, error: err.code, message: err.message }, 400, PRIVATE_NO_STORE);
    }
    throw err;
  }

  const deleteIds = [];
  for (const rawId of rawDeleteIds) {
    if (typeof rawId !== 'string' || !rawId.trim() || rawId.trim().length > 120 || CONTROL_CHAR_RE.test(rawId)) {
      return json({ ok: false, error: 'invalid_delete_id', message: 'deleteIds 中存在无效 ID' }, 400, PRIVATE_NO_STORE);
    }
    deleteIds.push(rawId.trim());
  }

  if (normalizedItems.length === 0 && deleteIds.length === 0) {
    return json({ ok: false, error: 'empty_sync', message: 'items 与 deleteIds 不能同时为空' }, 400, PRIVATE_NO_STORE);
  }

  let migratedPlaceholders = 0;
  let upserted = 0;
  let deleted = 0;

  for (const item of normalizedItems) {
    // When syncing an Afdian record with a stable hashed user_id (`uid:*`),
    // seamlessly upgrade an earlier name-based baseline placeholder for the same display_name
    // so historical baseline rows never duplicate on first Open API pull.
    let inheritedAmount = 0;
    let inheritedBadge = '';
    let inheritedSortOrder = 0;
    let inheritedHidden = 0;
    let inheritedFirstAt = null;
    let inheritedCreatedAt = null;

    if (item.source === 'afdian' && item.externalKey.startsWith('uid:')) {
      const existingByUid = await env.DB.prepare(
        'SELECT id FROM sponsors WHERE source = ? AND external_key = ?',
      ).bind(item.source, item.externalKey).first();

      if (!existingByUid) {
        const placeholderRes = await env.DB.prepare(
          `SELECT id, amount, badge, sort_order, hidden, first_sponsored_at, created_at
           FROM sponsors
           WHERE source = 'afdian' AND external_key LIKE 'name:%' AND LOWER(display_name) = LOWER(?)`,
        ).bind(item.name).all();
        const placeholders = Array.isArray(placeholderRes?.results) ? placeholderRes.results : [];
        if (placeholders.length === 1) {
          const old = placeholders[0];
          inheritedAmount = Number(old.amount ?? 0);
          inheritedBadge = String(old.badge ?? '');
          inheritedSortOrder = Number(old.sort_order ?? 0);
          inheritedHidden = Number(old.hidden ?? 0);
          inheritedFirstAt = old.first_sponsored_at ?? null;
          inheritedCreatedAt = old.created_at ?? null;
          await env.DB.prepare('DELETE FROM sponsors WHERE id = ?').bind(old.id).run();
          migratedPlaceholders += 1;
        }
      }
    }

    const insertAmount = item.amountMode === 'increment' && inheritedAmount > 0
      ? Math.round((inheritedAmount + item.amount) * 100) / 100
      : item.amount;
    const insertBadge = item.badge !== undefined ? item.badge : inheritedBadge;
    const insertSortOrder = item.sortOrder !== undefined ? item.sortOrder : inheritedSortOrder;
    const insertHidden = item.hidden !== undefined ? item.hidden : inheritedHidden;
    const insertFirstAt = item.firstSponsoredAt !== undefined ? item.firstSponsoredAt : inheritedFirstAt;
    const insertLastAt = item.lastSponsoredAt !== undefined ? item.lastSponsoredAt : null;

    const amountUpdateExpr = item.amountMode === 'increment'
      ? 'ROUND(sponsors.amount + excluded.amount, 2)'
      : 'excluded.amount';
    const badgeUpdateExpr = item.badge !== undefined ? 'excluded.badge' : 'sponsors.badge';
    const sortOrderUpdateExpr = item.sortOrder !== undefined ? 'excluded.sort_order' : 'sponsors.sort_order';
    const hiddenUpdateExpr = item.hidden !== undefined ? 'excluded.hidden' : 'sponsors.hidden';
    const firstAtUpdateExpr = item.firstSponsoredAt !== undefined
      ? 'COALESCE(sponsors.first_sponsored_at, excluded.first_sponsored_at)'
      : 'sponsors.first_sponsored_at';
    const lastAtUpdateExpr = item.lastSponsoredAt !== undefined
      ? 'COALESCE(excluded.last_sponsored_at, sponsors.last_sponsored_at)'
      : 'sponsors.last_sponsored_at';

    const sql = `INSERT INTO sponsors (
        id, source, external_key, display_name, amount, badge, sort_order, hidden,
        first_sponsored_at, last_sponsored_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      )
      ON CONFLICT(source, external_key) DO UPDATE SET
        display_name = excluded.display_name,
        amount = ${amountUpdateExpr},
        badge = ${badgeUpdateExpr},
        sort_order = ${sortOrderUpdateExpr},
        hidden = ${hiddenUpdateExpr},
        first_sponsored_at = ${firstAtUpdateExpr},
        last_sponsored_at = ${lastAtUpdateExpr},
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

    await env.DB.prepare(sql).bind(
      item.id,
      item.source,
      item.externalKey,
      item.name,
      insertAmount,
      insertBadge,
      insertSortOrder,
      insertHidden,
      insertFirstAt,
      insertLastAt,
      inheritedCreatedAt,
    ).run();
    upserted += 1;
  }

  for (const id of deleteIds) {
    const res = await env.DB.prepare('DELETE FROM sponsors WHERE id = ?').bind(id).run();
    deleted += affectedChanges(res);
  }

  await invalidateSponsorCache(request, ctx);

  const summary = await env.DB.prepare(
    `SELECT COUNT(*) AS visible_count, MAX(updated_at) AS latest_updated_at
     FROM sponsors
     WHERE hidden = 0 AND amount > 0`,
  ).first();

  return json(
    {
      ok: true,
      upserted,
      deleted,
      migratedPlaceholders,
      totalVisible: Number(summary?.visible_count ?? 0),
      updatedAt: summary?.latest_updated_at ?? null,
    },
    200,
    PRIVATE_NO_STORE,
  );
}
