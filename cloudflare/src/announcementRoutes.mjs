import { isSuperAdminUser, resolveSessionUser } from './plazaRoutes.mjs';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const PUBLIC = `a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at > ${NOW})`;
const PUBLIC_ACTIVITY = "c.status IN ('published', 'drawing', 'completed')";
const VISIBLE = '(s.deleted_at IS NULL OR a.non_dismissible = 1)';
const PRODUCTS = ['all', 'stronghold', 'telemetry', 'plaza'];
const PLATFORMS = ['all', 'win', 'android', 'web'];
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const reply = (body, status = 200, guest = false) => ({ body, status, guest });
const error = (error, status) => reply({ error }, status);

async function list(db, params, user) {
  const product = params.get('product') ?? 'all';
  const platform = params.get('platform') ?? 'all';
  if (!PRODUCTS.includes(product) || !PLATFORMS.includes(platform)) {
    return reply({ error: 'invalid_target' }, 400, !user);
  }
  const { results } = await db.prepare(`SELECT a.id, a.kind, a.title, a.summary, a.body_md AS bodyMd,
      a.pinned, a.non_dismissible AS nonDismissible, a.published_at AS publishedAt, a.expires_at AS expiresAt,
      a.target_product AS targetProduct, a.target_platform AS targetPlatform, c.id AS activityId,
      a.action_url AS actionUrl, a.action_label AS actionLabel, a.created_at AS createdAt, a.updated_at AS updatedAt,
      s.read_at AS readAt
    FROM announcements a LEFT JOIN activities c ON c.id = a.activity_id AND ${PUBLIC_ACTIVITY}
    LEFT JOIN announcement_user_states s ON s.announcement_id = a.id AND s.user_id = ?
    WHERE ${PUBLIC} AND ${VISIBLE}
      AND (? = 'all' OR a.target_product IN ('all', ?)) AND (? = 'all' OR a.target_platform IN ('all', ?))
    ORDER BY a.pinned DESC, COALESCE(a.published_at, a.created_at) DESC, a.id DESC`)
    .bind(user?.id ?? null, product, product, platform, platform).all();
  const announcements = results.map(row => ({
    ...row, pinned: Boolean(row.pinned), nonDismissible: Boolean(row.nonDismissible),
  }));
  return reply({ announcements }, 200, !user);
}

async function markOne(db, userId, id, remove) {
  const row = await db.prepare(`INSERT INTO announcement_user_states
      (user_id, announcement_id, read_at, deleted_at, updated_at)
    SELECT ?, a.id, ${NOW}, ${remove ? NOW : 'NULL'}, ${NOW} FROM announcements a
    WHERE a.id = ? AND ${PUBLIC} ${remove ? 'AND a.non_dismissible = 0' : ''}
    ON CONFLICT(user_id, announcement_id) DO UPDATE SET
      read_at = COALESCE(read_at, excluded.read_at), deleted_at = COALESCE(deleted_at, excluded.deleted_at),
      updated_at = excluded.updated_at
    RETURNING read_at AS readAt, deleted_at AS deletedAt`).bind(userId, id).first();
  if (!row) {
    if (remove && await db.prepare(`SELECT 1 FROM announcements a WHERE a.id = ? AND ${PUBLIC}
      AND a.non_dismissible = 1`).bind(id).first()) return error('non_dismissible', 403);
    return error('announcement_not_found', 404);
  }
  return reply(remove ? { ok: true, id, deletedAt: row.deletedAt } : { ok: true, id, readAt: row.readAt });
}

async function readAll(db, userId, body) {
  const { ids } = body;
  if (Object.keys(body).some(key => key !== 'ids') || (ids !== undefined && (!Array.isArray(ids)
    || ids.length > 100 || ids.some(id => typeof id !== 'string' || !ID.test(id))))) return error('invalid_ids', 400);
  // 单次写入只计新读项。JSON 数组不占用每个 ID 一个绑定参数。
  const result = await db.prepare(`INSERT INTO announcement_user_states (user_id, announcement_id, read_at, updated_at)
    SELECT ?, a.id, ${NOW}, ${NOW} FROM announcements a
    LEFT JOIN announcement_user_states s ON s.announcement_id = a.id AND s.user_id = ?
    WHERE ${PUBLIC} AND ${VISIBLE} AND s.read_at IS NULL
      ${ids === undefined ? '' : 'AND a.id IN (SELECT value FROM json_each(?))'}
    ON CONFLICT(user_id, announcement_id) DO UPDATE SET read_at = excluded.read_at, updated_at = excluded.updated_at`)
    .bind(userId, userId, ...(ids === undefined ? [] : [JSON.stringify(ids)])).run();
  return reply({ ok: true, count: result.meta?.changes ?? result.changes });
}

function validExpiry(value) {
  if (typeof value !== 'string'
    || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return false;
  const date = value.slice(0, 10);
  return Number.isFinite(Date.parse(value)) && new Date(date).toISOString().startsWith(date);
}

function validUrl(value) {
  return typeof value === 'string' && value.length <= 500 && /^https:\/\/[^/\\\s]/.test(value)
    && URL.canParse(value);
}

const EDITABLE = {
  title: 'title', summary: 'summary', bodyMd: 'body_md', pinned: 'pinned', nonDismissible: 'non_dismissible',
  status: 'status', expiresAt: 'expires_at', activityId: 'activity_id', actionUrl: 'action_url', actionLabel: 'action_label',
};

function validContent(body) {
  const { title, summary, bodyMd, pinned, nonDismissible, status, expiresAt, activityId, actionUrl, actionLabel } = body;
  return (title === undefined || (typeof title === 'string' && title.trim() && title.length <= 120))
    && (summary === undefined || (typeof summary === 'string' && summary.length <= 500))
    && (bodyMd === undefined || (typeof bodyMd === 'string' && bodyMd.length <= 16000))
    && [pinned, nonDismissible].every(value => value === undefined || [true, false, 0, 1].includes(value))
    && (status === undefined || ['draft', 'published', 'archived'].includes(status))
    && (expiresAt == null || validExpiry(expiresAt))
    && (activityId == null || (typeof activityId === 'string' && ID.test(activityId)))
    && (actionUrl == null || validUrl(actionUrl))
    && (actionLabel == null || (typeof actionLabel === 'string' && actionLabel.length <= 40));
}

function fieldValue(key, value) {
  if (key === 'expiresAt' && value !== null) return new Date(value).toISOString();
  if (key === 'title') return value.trim();
  if (key === 'pinned' || key === 'nonDismissible') return Number(value);
  return value;
}

async function create(db, body, releaseKey = null) {
  const { kind, targetProduct = 'all', targetPlatform = 'all', status = 'draft', activityId = null } = body;
  const validKind = releaseKey ? kind === 'update' : ['general', 'activity', 'important'].includes(kind);
  if (!validKind || !PRODUCTS.includes(targetProduct)
    || !PLATFORMS.includes(targetPlatform) || !['draft', 'published'].includes(status)
    || body.title === undefined || !validContent(body)) return error('invalid_announcement', 400);
  const id = `ann-${crypto.randomUUID()}`;
  // 与写入原子核验。all 覆盖的每个产品、平台组合都必须已发布；按公开清单的底壳优先级选 UI。
  const releaseGate = releaseKey ? `AND (SELECT count(*) FROM releases
    WHERE channel = 'stable' AND (? = 'all' OR product = ?) AND (? = 'all' OR platform = ?)
      AND json_extract(manifest_json, '$.native.version') = ?
      AND (? IS NULL OR COALESCE(json_extract(manifest_json, ?), json_extract(manifest_json, '$.ui.version')) = ?)
    ) = ?` : '';
  const targets = (targetProduct === 'all' ? 2 : 1) * (targetPlatform === 'all' ? 2 : 1);
  const releaseArgs = releaseKey ? [targetProduct, targetProduct, targetPlatform, targetPlatform, body.nativeVersion,
    body.patchVersion ?? null, `$.uiByNative."${body.nativeVersion}".version`, body.patchVersion ?? null, targets] : [];
  // 去重重试只取回原 ID，不覆盖人工修订，也不重新发布已归档公告。
  const row = await db.prepare(`INSERT INTO announcements
      (id, kind, title, summary, body_md, pinned, non_dismissible, status, published_at, expires_at,
       target_product, target_platform, release_key, activity_id, action_url, action_label, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'published' THEN ${NOW} END, ?, ?, ?, ?, ?, ?, ?, ${NOW}, ${NOW}
    WHERE (? IS NULL OR EXISTS (SELECT 1 FROM activities c WHERE c.id = ? AND (? != 'published' OR ${PUBLIC_ACTIVITY})))
      ${releaseGate}
    ON CONFLICT(release_key) DO UPDATE SET release_key = excluded.release_key RETURNING id, status`)
    .bind(id, kind, body.title.trim(), body.summary ?? '', body.bodyMd ?? '', Number(body.pinned ?? false),
      Number(body.nonDismissible ?? false), status, status, fieldValue('expiresAt', body.expiresAt ?? null),
      targetProduct, targetPlatform, releaseKey, activityId, body.actionUrl ?? null, body.actionLabel ?? null,
      activityId, activityId, status, ...releaseArgs).first();
  if (!row) return error(releaseKey ? 'invalid_release' : 'invalid_activity', 400);
  if (!releaseKey) return reply({ ok: true, ...row }, 201);
  const deduplicated = row.id !== id;
  return reply({ ok: true, ...row, releaseKey, deduplicated }, deduplicated ? 200 : 201);
}

function release(db, body) {
  const { channel = 'stable', nativeVersion, patchVersion, product, platform } = body;
  if (channel !== 'stable' || !['all', 'stronghold', 'telemetry'].includes(product)
    || !['all', 'win', 'android'].includes(platform) || typeof nativeVersion !== 'string'
    || !/^\d+\.\d+\.\d+$/.test(nativeVersion) || (patchVersion != null
      && (typeof patchVersion !== 'string' || !patchVersion.startsWith(`${nativeVersion}-p`)
        || !/^\d+\.\d+\.\d+-p\d+$/.test(patchVersion)))) {
    return error('invalid_release', 400);
  }
  const key = `${product}:${platform}:${nativeVersion}:${patchVersion ?? 'native'}`;
  const { title = `版本 ${patchVersion ?? nativeVersion} 更新` } = body;
  return create(db, { ...body, title, kind: 'update', status: 'published', targetProduct: product, targetPlatform: platform }, key);
}

async function update(db, id, body, publishDraft = false) {
  const keys = Object.keys(body);
  if (!keys.length || keys.some(key => !Object.hasOwn(EDITABLE, key)) || !validContent(body)) {
    return error('invalid_announcement', 400);
  }
  const sets = keys.map(key => `${EDITABLE[key]} = ?`);
  const values = keys.map(key => fieldValue(key, body[key]));
  if (body.status === 'published') sets.push(`published_at = COALESCE(published_at, ${NOW})`);
  // 同一条 SQL 校验修改后的关联；发布草稿时也要复核原活动是否仍对外可见。
  const linkChanged = Object.hasOwn(body, 'activityId');
  const link = linkChanged ? '?' : 'announcements.activity_id';
  const row = await db.prepare(`UPDATE announcements SET ${sets.join(', ')}, updated_at = ${NOW}
    WHERE id = ? ${publishDraft ? "AND status = 'draft'" : ''}
      ${body.status === 'published' ? "AND (kind != 'update' OR status = 'published')" : ''}
      AND (${link} IS NULL OR EXISTS (SELECT 1 FROM activities c WHERE c.id = ${link}
        AND (COALESCE(?, announcements.status) != 'published' OR ${PUBLIC_ACTIVITY})))
    RETURNING id, status`)
    .bind(...values, id, ...(linkChanged ? [body.activityId, body.activityId] : []), body.status ?? null).first();
  if (row) return reply({ ok: true, ...row });
  const existing = await db.prepare('SELECT kind, status FROM announcements WHERE id = ?').bind(id).first();
  if (!existing || (publishDraft && existing.status !== 'draft')) return error('announcement_not_found', 404);
  if (existing.kind === 'update' && body.status === 'published' && existing.status !== 'published') {
    return error('invalid_release', 400);
  }
  return error('invalid_activity', 400);
}

async function remove(db, id) {
  const draft = await db.prepare(`DELETE FROM announcements WHERE id = ? AND status = 'draft'
    AND published_at IS NULL RETURNING id`).bind(id).first();
  if (draft) return reply({ ok: true, id, status: 'deleted' });
  const row = await db.prepare(`UPDATE announcements SET status = 'archived', updated_at = ${NOW}
    WHERE id = ? RETURNING id, status`).bind(id).first();
  return row ? reply({ ok: true, ...row }) : error('announcement_not_found', 404);
}

async function route(request, env, url, authorized) {
  const match = /^\/v1\/(admin\/)?announcements(?:\/([A-Za-z0-9_-]{1,80})(?:\/(read|delete))?)?$/.exec(url.pathname);
  if (!match) return error('not_found', 404);
  const [, admin, id, action] = match;
  const { method } = request;
  const authorization = request.headers.get('Authorization');
  const adminToken = admin && env.ADMIN_TOKEN && await authorized(authorization, env.ADMIN_TOKEN);
  const user = adminToken ? null : await resolveSessionUser(request, env);
  if (!adminToken && !user && /^Bearer\s+\S/i.test(authorization)) return error('unauthorized', 401);
  if (user && user.status !== 'active') return error('user_banned', 403);
  if (!admin && method === 'GET' && !id) return list(env.DB, url.searchParams, user);
  if (!adminToken && !user) return error('unauthorized', 401);
  if (admin && !adminToken && !isSuperAdminUser(user, env)) return error('forbidden', 403);
  if (!admin && method === 'POST' && action) return markOne(env.DB, user.id, id, action === 'delete');
  if (admin && method === 'DELETE' && id && !action) return remove(env.DB, id);
  const batch = !admin && method === 'POST' && id === 'read-all' && !action;
  const post = admin && method === 'POST' && (!id || id === 'release') && !action;
  const patch = admin && method === 'PATCH' && id && !action;
  if (!batch && !post && !patch) return error('not_found', 404);
  let body;
  try {
    const text = await request.text();
    body = batch && !text ? {} : JSON.parse(text);
  } catch {
    return error('invalid_json', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error('invalid_json', 400);
  if (batch) return readAll(env.DB, user.id, body);
  if (patch) return update(env.DB, id, body);
  if (id === 'release') return release(env.DB, body);
  if (Object.hasOwn(body, 'id')) {
    if (typeof body.id !== 'string' || !ID.test(body.id) || body.status !== 'published'
      || Object.keys(body).length !== 2) return error('invalid_announcement', 400);
    return update(env.DB, body.id, { status: 'published' }, true);
  }
  return create(env.DB, body);
}

export async function handleAnnouncementRequest(request, env, url, authorized) {
  let result;
  try {
    result = await route(request, env, url, authorized);
  } catch {
    // D1 错误可能包含未公开的公告正文，不记录绑定参数。
    console.error('[announcements] request failed:', request.method);
    result = error('internal_error', 500);
  }
  return Response.json({ ...result.body, serverTime: new Date().toISOString() }, {
    status: result.status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': result.guest ? 'no-store' : 'private, no-store',
      Vary: 'Authorization',
    },
  });
}
