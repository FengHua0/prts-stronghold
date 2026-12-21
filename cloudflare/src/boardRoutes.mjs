import { containsBlockedWord, sanitizeUserText, validateCleanText } from '../../src/shared/blockedWords.mjs';
import { randomToken } from './cryptoAuth.mjs';
import { hasPlazaCredentials, isSuperAdminUser, resolveSessionUser } from './plazaRoutes.mjs';
import { hasBlockedClientMeta, sanitizeClientMeta } from './ticketRoutes.mjs';

const PRIMARY_CDN_MEDIA_ORIGIN = 'https://cdn.prts325.top/media/';
const BOARD_MEDIA_KEY_RE = /^tk-([a-f0-9]{64})\.(webp|png|jpg)$/;
const VALID_CATEGORIES = new Set(['chat', 'suggest', 'bug']);
const VALID_STATUSES = new Set(['', 'open', 'wip', 'done', 'closed']);
const CORS = { 'Access-Control-Allow-Origin': '*' };

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: {
      ...CORS,
      'Cache-Control': 'private, no-store',
      Vary: 'Authorization',
      ...headers,
    },
  });
}

function affectedChanges(res) {
  return Number(res?.meta?.changes ?? res?.changes ?? 0);
}

async function readBody(request) {
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 32 * 1024) return json({ error: 'payload_too_large', message: '留言内容过大' }, 413);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json({ error: 'invalid_json', message: 'JSON 格式无效' }, 400);
  }
}

function formatBoardPostRow(row, viewerVoted = false, viewer = null, isAdmin = false) {
  let attachments = [];
  let clientMeta = {};
  try {
    const parsed = JSON.parse(row.attachments_json || '[]');
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }
  try {
    const parsed = JSON.parse(row.client_meta_json || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) clientMeta = parsed;
  } catch {
    clientMeta = {};
  }
  const canSeeAuthorMeta = Boolean(isAdmin || (viewer && viewer.id === row.author_id));
  return {
    id: row.id,
    authorId: canSeeAuthorMeta ? row.author_id : '',
    authorNickname: row.author_nickname,
    category: row.category,
    title: row.title,
    content: row.content || '',
    attachments,
    clientMeta: canSeeAuthorMeta ? clientMeta : {},
    pinned: Boolean(row.pinned),
    status: row.status || '',
    adminReply: row.admin_reply || '',
    repliedBy: row.replied_by || null,
    repliedAt: row.replied_at || null,
    voteCount: Number(row.vote_count || 0),
    commentCount: Number(row.comment_count || 0),
    viewerVoted: Boolean(viewerVoted),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function formatBoardCommentRow(row, viewer = null, isAdmin = false) {
  const canSeeAuthorId = Boolean(isAdmin || (viewer && viewer.id === row.author_id));
  return {
    id: row.id,
    postId: row.post_id,
    authorId: canSeeAuthorId ? row.author_id : '',
    authorNickname: row.author_nickname,
    isAdmin: Boolean(row.is_admin),
    content: row.content,
    createdAt: row.created_at,
  };
}

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

async function dailyCount(env, actor, day) {
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?')
    .bind(actor, day).first();
  return Number(row?.count || 0);
}

function findPost(env, postId) {
  return env.DB.prepare('SELECT * FROM board_posts WHERE id = ?').bind(postId).first();
}

function findVote(env, postId, userId) {
  return env.DB.prepare('SELECT 1 FROM board_votes WHERE post_id = ? AND user_id = ?').bind(postId, userId).first();
}

export async function handleListBoardPosts(request, url, env) {
  const guest = url.searchParams.get('guest') === '1' && !hasPlazaCredentials(request);
  const user = guest ? null : await resolveSessionUser(request, env);
  const isAdmin = isSuperAdminUser(user, env);
  const category = url.searchParams.get('category');
  const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
  const filters = [];
  const params = [];
  if (VALID_CATEGORIES.has(category)) {
    filters.push('category = ?');
    params.push(category);
  }
  if (q) {
    const pattern = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
    filters.push("(title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR author_nickname LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern, pattern);
  }
  const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
  const order = url.searchParams.get('sort') === 'votes'
    ? 'pinned DESC, vote_count DESC, created_at DESC, id DESC'
    : 'pinned DESC, created_at DESC, id DESC';
  const limit = Math.max(1, Math.min(80, Number(url.searchParams.get('limit') || 40) || 40));
  const offset = Math.max(0, Number(url.searchParams.get('offset') || 0) || 0);
  const { results: rows } = await env.DB.prepare(`SELECT * FROM board_posts ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset).all();
  const counts = { all: 0, chat: 0, suggest: 0, bug: 0 };
  const groups = await env.DB.prepare('SELECT category, COUNT(*) AS cnt FROM board_posts GROUP BY category').all();
  for (const group of groups.results) {
    counts[group.category] = Number(group.cnt);
    counts.all += Number(group.cnt);
  }
  const total = q
    ? Number((await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM board_posts ${where}`).bind(...params).first()).cnt)
    : counts[VALID_CATEGORIES.has(category) ? category : 'all'];
  const votedIds = new Set();
  if (user && rows.length) {
    const ids = rows.map(row => row.id);
    const placeholders = ids.map(() => '?').join(', ');
    const votes = await env.DB.prepare(`SELECT post_id FROM board_votes WHERE user_id = ? AND post_id IN (${placeholders})`)
      .bind(user.id, ...ids).all();
    for (const vote of votes.results) votedIds.add(vote.post_id);
  }
  const posts = rows.map(row => formatBoardPostRow(row, votedIds.has(row.id), user, isAdmin));
  return json({ ok: true, isAdmin, counts, total, posts }, 200, guest ? {
    'Cache-Control': 'public, max-age=0, s-maxage=60',
    Vary: 'Authorization, Cookie',
  } : {});
}

export async function handleCreateBoardPost(request, env) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const category = body?.category;
  if (!VALID_CATEGORIES.has(category)) return json({ error: 'invalid_category', message: '请选择有效的留言分类' }, 400);
  const title = validateCleanText(body?.title, { minLen: 2, maxLen: 80, field: '留言标题' });
  if (!title.ok) return json({ error: 'invalid_title', message: title.error }, 400);
  let content = '';
  if (typeof body.content === 'string' && body.content.trim().length > 0) {
    const checked = validateCleanText(body.content, { minLen: 1, maxLen: 2000, field: '补充说明' });
    if (!checked.ok) return json({ error: 'invalid_content', message: checked.error }, 400);
    content = checked.value;
  }
  const rawAttachments = body.attachments ?? [];
  if (!Array.isArray(rawAttachments)) return json({ error: 'invalid_attachment', message: '附件格式无效' }, 400);
  if (category === 'chat' && rawAttachments.length) {
    return json({ error: 'chat_no_attachments', message: '畅所欲言仅支持纯文字，如需附图请切换至优化建议或 Bug 反馈' }, 400);
  }
  if (rawAttachments.length > 2) return json({ error: 'too_many_attachments', message: '最多附带 2 张截图' }, 400);
  const attachments = [];
  const seenKeys = new Set();
  for (const item of rawAttachments) {
    const key = item?.key;
    if (typeof key !== 'string' || !BOARD_MEDIA_KEY_RE.test(key) || seenKeys.has(key)) {
      return json({ error: 'invalid_attachment', message: '附件标识无效或重复' }, 400);
    }
    seenKeys.add(key);
    const cleanName = typeof item?.name === 'string' ? sanitizeUserText(item.name).slice(0, 80) : '';
    if (cleanName && containsBlockedWord(cleanName)) {
      return json({ error: 'content_blocked', message: '附件名称包含不当词汇' }, 400);
    }
    const mediaRow = await env.DB.prepare('SELECT key, size_bytes, content_type FROM media_objects WHERE key = ?').bind(key).first();
    if (!mediaRow) return json({ error: 'attachment_not_found', message: '附件尚未完成上传' }, 400);
    if (!String(mediaRow.content_type || '').startsWith('image/')) return json({ error: 'invalid_attachment', message: '仅支持截图' }, 400);
    attachments.push({
      key: mediaRow.key, url: PRIMARY_CDN_MEDIA_ORIGIN + mediaRow.key, kind: 'image',
      contentType: mediaRow.content_type, size: Number(mediaRow.size_bytes),
      name: cleanName || mediaRow.key,
    });
  }
  const clientMeta = sanitizeClientMeta(body.clientMeta);
  if (hasBlockedClientMeta(clientMeta)) {
    return json({ error: 'content_blocked', message: '附加环境信息包含不当词汇' }, 400);
  }

  const isAdmin = isSuperAdminUser(user, env);
  const actor = 'board_post:' + user.id;
  const day = utcDay();
  const rawCooldown = Number(env.BOARD_POST_COOLDOWN_MS ?? 45000);
  const cooldownMs = Number.isFinite(rawCooldown) && rawCooldown >= 0 ? rawCooldown : 45000;
  const maxDaily = Number(env.MAX_DAILY_BOARD_POSTS || 10);
  const nowMs = Date.now();
  if (!isAdmin) {
    if (cooldownMs > 0) {
      const last = await env.DB.prepare('SELECT created_at FROM board_posts WHERE author_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(user.id).first();
      if (last) {
        const elapsed = nowMs - Date.parse(last.created_at);
        if (elapsed < cooldownMs) {
          return json({
            error: 'post_cooldown',
            retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
            message: '发帖太频繁，请稍候片刻再试',
          }, 429);
        }
      }
    }
    if (await dailyCount(env, actor, day) >= maxDaily) {
      return json({ error: 'board_daily_limit', message: '今日公开留言次数已达上限（10 条），请明天再试' }, 429);
    }
  }
  const id = 'bp-' + randomToken('').slice(0, 12);
  const now = new Date(nowMs).toISOString();
  const statusValue = category === 'chat' ? '' : 'open';
  if (isAdmin) {
    await env.DB.prepare(`INSERT INTO board_posts
      (id, author_id, author_nickname, category, title, content, attachments_json, client_meta_json, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      id, user.id, user.nickname, category, title.value, content,
      JSON.stringify(attachments), JSON.stringify(clientMeta), statusValue, now, now,
    ).run();
  } else {
    const cooldownClause = cooldownMs > 0
      ? ' AND NOT EXISTS (SELECT 1 FROM board_posts WHERE author_id = ? AND created_at > ?)'
      : '';
    const insertParams = [
      id, user.id, user.nickname, category, title.value, content,
      JSON.stringify(attachments), JSON.stringify(clientMeta), statusValue, now, now,
      actor, day, maxDaily,
    ];
    if (cooldownMs > 0) {
      insertParams.push(user.id, new Date(nowMs - cooldownMs).toISOString());
    }
    const [insertResult] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO board_posts
        (id, author_id, author_nickname, category, title, content, attachments_json, client_meta_json, status, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < ?${cooldownClause}`).bind(
        ...insertParams,
      ),
      env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count) SELECT ?, ?, 1 WHERE changes() = 1
        ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`).bind(actor, day),
    ]);
    if (affectedChanges(insertResult) !== 1) {
      if (await dailyCount(env, actor, day) >= maxDaily) {
        return json({ error: 'board_daily_limit', message: '今日公开留言次数已达上限（10 条），请明天再试' }, 429);
      }
      const latest = await env.DB.prepare('SELECT created_at FROM board_posts WHERE author_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(user.id).first();
      const elapsed = latest ? Date.now() - Date.parse(latest.created_at) : 0;
      return json({
        error: 'post_cooldown',
        retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
        message: '发帖太频繁，请稍候片刻再试',
      }, 429);
    }
  }
  const createdPost = await findPost(env, id);
  if (!createdPost) return json({ error: 'not_found', message: '该留言已被删除' }, 404);
  return json({ ok: true, post: formatBoardPostRow(createdPost, false, user, isAdmin) }, 201);
}

export async function handleToggleBoardVote(request, env, postId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  if (!await findPost(env, postId)) return json({ error: 'not_found', message: '留言不存在' }, 404);

  let desiredVoted;
  const rawBytes = await request.arrayBuffer();
  if (rawBytes.byteLength > 1024) {
    return json({ error: 'payload_too_large', message: '请求内容过大' }, 413);
  }
  if (rawBytes.byteLength > 0) {
    const rawText = new TextDecoder().decode(rawBytes).trim();
    if (rawText) {
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return json({ error: 'invalid_json', message: 'JSON 格式无效' }, 400);
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.voted !== undefined) {
        if (typeof parsed.voted !== 'boolean') {
          return json({ error: 'invalid_vote', message: 'voted 参数必须为布尔值' }, 400);
        }
        desiredVoted = parsed.voted;
      }
    }
  }

  const voteActor = 'board_vote:' + user.id;
  const utcMinute = new Date().toISOString().slice(0, 16);
  const maxVotesPerMin = Number(env.MAX_MINUTE_BOARD_VOTES || 40);
  const rateRes = await env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count)
    SELECT ?, ?, 1
    WHERE COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < ?
    ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`)
    .bind(voteActor, utcMinute, voteActor, utcMinute, maxVotesPerMin).run();
  if (affectedChanges(rateRes) !== 1) {
    return json({ error: 'vote_rate_limited', message: '操作太频繁，请稍后再试' }, 429);
  }

  try {
    if (typeof desiredVoted === 'boolean') {
      if (desiredVoted) {
        await env.DB.prepare('INSERT OR IGNORE INTO board_votes (post_id, user_id, created_at) VALUES (?, ?, ?)')
          .bind(postId, user.id, new Date().toISOString()).run();
      } else {
        await env.DB.prepare('DELETE FROM board_votes WHERE post_id = ? AND user_id = ?')
          .bind(postId, user.id).run();
      }
    } else {
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO board_votes (post_id, user_id, created_at) VALUES (?, ?, ?)')
        .bind(postId, user.id, new Date().toISOString()).run();
      if (affectedChanges(ins) !== 1) {
        await env.DB.prepare('DELETE FROM board_votes WHERE post_id = ? AND user_id = ?')
          .bind(postId, user.id).run();
      }
    }
  } catch (err) {
    if (/FOREIGN KEY constraint failed/i.test(String(err?.message || err))) {
      return json({ error: 'not_found', message: '留言不存在' }, 404);
    }
    throw err;
  }

  await env.DB.prepare(
    'UPDATE board_posts SET vote_count = (SELECT COUNT(*) FROM board_votes WHERE post_id = ?) WHERE id = ?',
  ).bind(postId, postId).run();

  const postRow = await env.DB.prepare('SELECT vote_count FROM board_posts WHERE id = ?').bind(postId).first();
  if (!postRow) return json({ error: 'not_found', message: '留言不存在' }, 404);
  const voted = Boolean(await findVote(env, postId, user.id));
  const voteCount = Number(postRow.vote_count || 0);
  return json({ ok: true, postId, voted, voteCount });
}

export async function handleListBoardComments(request, env, postId) {
  if (!await findPost(env, postId)) return json({ error: 'not_found', message: '留言不存在' }, 404);
  const user = await resolveSessionUser(request, env);
  const isAdmin = isSuperAdminUser(user, env);
  let offset = 0;
  try {
    const parsedUrl = new URL(request.url);
    offset = Math.max(0, Math.trunc(Number(parsedUrl.searchParams.get('offset') || 0) || 0));
  } catch {
    offset = 0;
  }
  const totalRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM board_comments WHERE post_id = ?').bind(postId).first();
  const total = Number(totalRow?.cnt || 0);
  const { results } = await env.DB.prepare(
    'SELECT * FROM (SELECT * FROM board_comments WHERE post_id = ? ORDER BY created_at DESC, id DESC LIMIT 100 OFFSET ?) ORDER BY created_at ASC, id ASC',
  ).bind(postId, offset).all();
  return json({
    ok: true,
    postId,
    comments: results.map(row => formatBoardCommentRow(row, user, isAdmin)),
    total,
    hasMore: offset + results.length < total,
  });
}

async function refreshCommentCount(env, postId) {
  await env.DB.prepare(
    'UPDATE board_posts SET comment_count = (SELECT COUNT(*) FROM board_comments WHERE post_id = ?) WHERE id = ?',
  ).bind(postId, postId).run();
  const row = await env.DB.prepare('SELECT comment_count FROM board_posts WHERE id = ?').bind(postId).first();
  return Number(row?.comment_count || 0);
}

export async function handleCreateBoardComment(request, env, postId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const existing = await findPost(env, postId);
  if (!existing) return json({ error: 'not_found', message: '留言不存在' }, 404);
  const isAdmin = isSuperAdminUser(user, env);
  if (existing.status === 'closed' && !isAdmin) return json({ error: 'post_closed', message: '该帖已锁定关闭回复' }, 403);
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const content = validateCleanText(body?.content, { minLen: 1, maxLen: 500, field: '回复内容' });
  if (!content.ok) return json({ error: 'invalid_content', message: content.error }, 400);

  const actor = 'board_comment:' + user.id;
  const day = utcDay();
  const rawCooldown = Number(env.BOARD_COMMENT_COOLDOWN_MS ?? 15000);
  const cooldownMs = Number.isFinite(rawCooldown) && rawCooldown >= 0 ? rawCooldown : 15000;
  const maxDaily = Number(env.MAX_DAILY_BOARD_COMMENTS || 30);
  const nowMs = Date.now();
  if (!isAdmin) {
    if (cooldownMs > 0) {
      const last = await env.DB.prepare('SELECT created_at FROM board_comments WHERE author_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(user.id).first();
      if (last) {
        const elapsed = nowMs - Date.parse(last.created_at);
        if (elapsed < cooldownMs) {
          return json({
            error: 'comment_cooldown',
            retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
            message: '回复太频繁，请稍候片刻再试',
          }, 429);
        }
      }
    }
    if (await dailyCount(env, actor, day) >= maxDaily) {
      return json({ error: 'comment_daily_limit', message: '今日回复次数已达上限，请明天再试' }, 429);
    }
  }
  const id = 'bc-' + randomToken('').slice(0, 12);
  const now = new Date(nowMs).toISOString();
  if (isAdmin) {
    const [insertResult] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO board_comments (id, post_id, author_id, author_nickname, is_admin, content, created_at)
        SELECT ?, ?, ?, ?, 1, ?, ?
        WHERE EXISTS (SELECT 1 FROM board_posts WHERE id = ?)`).bind(
        id, postId, user.id, user.nickname, content.value, now, postId,
      ),
    ]);
    if (affectedChanges(insertResult) !== 1) {
      return json({ error: 'not_found', message: '留言不存在' }, 404);
    }
  } else {
    const cooldownClause = cooldownMs > 0
      ? ' AND NOT EXISTS (SELECT 1 FROM board_comments WHERE author_id = ? AND created_at > ?)'
      : '';
    const insertParams = [
      id, postId, user.id, user.nickname, content.value, now,
      postId, actor, day, maxDaily,
    ];
    if (cooldownMs > 0) {
      insertParams.push(user.id, new Date(nowMs - cooldownMs).toISOString());
    }
    const [insertResult] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO board_comments (id, post_id, author_id, author_nickname, is_admin, content, created_at)
        SELECT ?, ?, ?, ?, 0, ?, ?
        WHERE EXISTS (SELECT 1 FROM board_posts WHERE id = ? AND status != 'closed')
          AND COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < ?${cooldownClause}`).bind(
        ...insertParams,
      ),
      env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count) SELECT ?, ?, 1 WHERE changes() = 1
        ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`).bind(actor, day),
    ]);
    if (affectedChanges(insertResult) !== 1) {
      const latestPost = await findPost(env, postId);
      if (!latestPost) return json({ error: 'not_found', message: '留言不存在' }, 404);
      if (latestPost.status === 'closed') return json({ error: 'post_closed', message: '该帖已锁定关闭回复' }, 403);
      if (await dailyCount(env, actor, day) >= maxDaily) {
        return json({ error: 'comment_daily_limit', message: '今日回复次数已达上限，请明天再试' }, 429);
      }
      const latest = await env.DB.prepare('SELECT created_at FROM board_comments WHERE author_id = ? ORDER BY created_at DESC LIMIT 1')
        .bind(user.id).first();
      const elapsed = latest ? Date.now() - Date.parse(latest.created_at) : 0;
      return json({
        error: 'comment_cooldown',
        retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000)),
        message: '回复太频繁，请稍候片刻再试',
      }, 429);
    }
  }
  const commentCount = await refreshCommentCount(env, postId);
  const created = await env.DB.prepare('SELECT * FROM board_comments WHERE id = ?').bind(id).first();
  if (!created) return json({ error: 'not_found', message: '该留言已被删除' }, 404);
  return json({ ok: true, comment: formatBoardCommentRow(created, user, isAdmin), commentCount }, 201);
}

export async function handleDeleteBoardComment(request, env, commentId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  const existing = await env.DB.prepare('SELECT * FROM board_comments WHERE id = ?').bind(commentId).first();
  if (!existing) return json({ error: 'not_found', message: '回复不存在' }, 404);
  if (existing.author_id !== user.id && !isSuperAdminUser(user, env)) return json({ error: 'forbidden', message: '无权删除该回复' }, 403);
  await env.DB.prepare('DELETE FROM board_comments WHERE id = ?').bind(commentId).run();
  const commentCount = await refreshCommentCount(env, existing.post_id);
  return json({ ok: true, id: commentId, postId: existing.post_id, commentCount });
}

export async function handleUpdateBoardPost(request, env, postId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  if (!isSuperAdminUser(user, env)) return json({ error: 'forbidden', message: '仅超级管理员可处理留言' }, 403);
  const existing = await findPost(env, postId);
  if (!existing) return json({ error: 'not_found', message: '留言不存在' }, 404);
  const body = await readBody(request);
  if (body instanceof Response) return body;
  if (body?.pinned === undefined && body?.status === undefined && body?.adminReply === undefined) {
    return json({ error: 'empty_patch', message: '请指定要更新的字段' }, 400);
  }
  if (body.status !== undefined && !VALID_STATUSES.has(body.status)) return json({ error: 'invalid_status', message: '状态无效' }, 400);
  const now = new Date().toISOString();
  const pinned = typeof body.pinned === 'boolean' ? Number(body.pinned) : existing.pinned;
  let reply = existing.admin_reply;
  let repliedBy = existing.replied_by;
  let repliedAt = existing.replied_at;
  if (body.adminReply !== undefined) {
    if (typeof body.adminReply !== 'string') return json({ error: 'invalid_reply', message: '管理员回复须为文字' }, 400);
    reply = sanitizeUserText(body.adminReply).trim();
    if ([...reply].length > 2000) return json({ error: 'reply_too_long', message: '管理员回复不能超过 2000 字' }, 400);
    repliedBy = reply ? user.nickname : null;
    repliedAt = reply ? now : null;
  }
  await env.DB.prepare('UPDATE board_posts SET pinned = ?, status = ?, admin_reply = ?, replied_by = ?, replied_at = ?, updated_at = ? WHERE id = ?')
    .bind(pinned, body.status ?? existing.status, reply, repliedBy, repliedAt, now, postId).run();
  const updated = await findPost(env, postId);
  if (!updated) return json({ error: 'not_found', message: '该留言已被删除' }, 404);
  return json({ ok: true, post: formatBoardPostRow(updated, await findVote(env, postId, user.id), user, true) });
}

export async function handleDeleteBoardPost(request, env, postId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录' }, 401);
  const existing = await findPost(env, postId);
  if (!existing) return json({ error: 'not_found', message: '留言不存在' }, 404);
  if (!isSuperAdminUser(user, env) && (existing.author_id !== user.id || Number(existing.pinned) !== 0)) {
    return json({ error: 'forbidden', message: '无权删除该留言' }, 403);
  }
  await env.DB.prepare('DELETE FROM board_posts WHERE id = ?').bind(postId).run();
  let attachments = [];
  try {
    const parsed = JSON.parse(existing.attachments_json || '[]');
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }
  for (const item of attachments) {
    const key = typeof item?.key === 'string' ? item.key : '';
    if (!BOARD_MEDIA_KEY_RE.test(key)) continue;
    try {
      const stillUsed = await env.DB.prepare(`SELECT 1 AS used FROM tickets WHERE attachments_json LIKE ?
        UNION ALL SELECT 1 AS used FROM board_posts WHERE attachments_json LIKE ? LIMIT 1`)
        .bind(`%${key}%`, `%${key}%`).first();
      if (!stillUsed) {
        let r2Deleted = !env.MEDIA;
        if (env.MEDIA) {
          try {
            await env.MEDIA.delete(key);
            r2Deleted = true;
          } catch (err) {
            console.error('[board] media delete failed:', key, err);
          }
        }
        if (r2Deleted) {
          try {
            await env.DB.prepare('DELETE FROM media_objects WHERE key = ?').bind(key).run();
          } catch (err) {
            console.error('[board] media index delete failed:', key, err);
          }
        }
      }
    } catch (err) {
      console.error('[board] media cleanup query failed:', key, err);
    }
  }
  return json({ ok: true, id: postId });
}
