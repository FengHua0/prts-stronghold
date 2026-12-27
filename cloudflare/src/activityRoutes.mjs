import { sha256Hex } from './cryptoAuth.mjs';
import { sendActivityWinEmail } from './mailer.mjs';
import { isSuperAdminUser, resolveSessionUser } from './plazaRoutes.mjs';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const EMAIL_COOLDOWN_MS = 60_000;
const iso = (ms = Date.now()) => new Date(ms).toISOString();

const PRIVATE = 'private, no-store';

function guestCache(activities, now) {
  let remaining = Infinity;
  for (const activity of activities) {
    if (activity.status === 'drawing') return PRIVATE;
    if (activity.status === 'published') remaining = Math.min(remaining, Date.parse(activity.endsAt) - now);
  }
  const seconds = Math.floor(remaining / 1000);
  if (seconds <= 2) return PRIVATE;
  const ttl = Math.min(300, seconds);
  const stale = Math.min(600, seconds - ttl);
  return `public, max-age=${Math.min(120, ttl)}, s-maxage=${ttl}, stale-while-revalidate=${stale}`;
}

function json(body, status = 200, cache = PRIVATE, now = Date.now()) {
  return Response.json({ ...body, serverTime: iso(now) }, {
    status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache,
      Vary: 'Authorization',
    },
  });
}

function myStatus(row, now) {
  if (!row.enteredAt) return null;
  if (row.rewardStatus === 'pending_code') return 'pending_code';
  if (row.rewardStatus === 'allocation_failed') return 'allocation_failed';
  if (row.rewardStatus) return 'won';
  if (row.status === 'completed') return 'not_won';
  return row.endsAt <= now ? 'awaiting_draw' : 'entered';
}

async function listActivities(env, user, id, mine, ctx, guest = false, admin = false) {
  await drawDueActivities(env, id, ctx);
  const inventory = admin || isSuperAdminUser(user, env);
  // 公示只选脱敏名，不读取奖码；账号字段和库存仅在有对应权限时查询。
  const { results } = await env.DB.prepare(`SELECT a.id, a.title, a.summary, a.rules_md AS rulesMd,
      a.prize_name AS prizeName, a.prize_count AS prizeCount, a.starts_at AS startsAt, a.ends_at AS endsAt,
      a.register_before AS registerBefore, a.status, a.drawn_at AS drawnAt, a.created_at AS createdAt,
      (SELECT count(*) FROM activity_entries WHERE activity_id = a.id) AS entryCount,
      CASE WHEN a.status = 'completed' THEN (
        SELECT json_group_array(CASE WHEN length(name) < 2 THEN '***'
          ELSE substr(name, 1, 1) || '***' || CASE WHEN length(name) > 2 THEN substr(name, -1) ELSE '' END END)
        FROM (SELECT CASE WHEN trim(u.nickname) != '' AND instr(u.nickname, '@') = 0 THEN trim(u.nickname)
              ELSE substr(u.email, 1, instr(u.email, '@') - 1) END AS name
          FROM activity_winners aw JOIN users u ON u.id = aw.user_id WHERE aw.activity_id = a.id ORDER BY aw.id)
      ) END AS maskedNames
      ${inventory ? `, (SELECT count(*) FROM activity_reward_codes WHERE activity_id = a.id AND winner_id IS NULL) AS available,
        CASE WHEN a.draw_batch_id IS NULL THEN a.prize_count ELSE
          (SELECT count(*) FROM activity_winners WHERE activity_id = a.id AND reward_status != 'assigned') END AS needed` : ''}
      ${user ? ', e.created_at AS enteredAt, w.reward_status AS rewardStatus' : ''}
      ${mine ? ', w.email_status AS emailStatus, w.email_sent_at AS emailSentAt, c.code' : ''}
    FROM activities a
    ${user ? `LEFT JOIN activity_entries e ON e.activity_id = a.id AND e.user_id = ?
    LEFT JOIN activity_winners w ON w.activity_id = a.id AND w.user_id = e.user_id` : ''}
    ${mine ? `LEFT JOIN activity_reward_codes c ON c.id = w.reward_code_id AND c.winner_id = w.id
      AND c.activity_id = a.id AND w.reward_status = 'assigned'` : ''}
    WHERE a.status IN ('published', 'drawing', 'completed')
      ${mine ? 'AND e.id IS NOT NULL' : ''} ${id ? 'AND a.id = ?' : ''}
    ORDER BY a.starts_at DESC, a.id`).bind(...(user ? [user.id] : []), ...(id ? [id] : [])).all();
  if (id && !results.length) return json({ error: 'activity_not_found' }, 404);
  const now = Date.now();
  const activities = results.map(row => {
    const { enteredAt, rewardStatus, emailStatus, emailSentAt, code, maskedNames, needed, ...activity } = row;
    if (row.status === 'completed') {
      activity.status = 'drawn';
      activity.winners = JSON.parse(maskedNames);
      activity.winnerCount = activity.winners.length;
    }
    if (inventory) activity.stockSufficient = row.available >= needed;
    if (user) {
      activity.joined = !!enteredAt;
      activity.myStatus = myStatus(row, iso(now));
      activity.enteredAt = enteredAt;
      activity.meetsRegisterBefore = !row.registerBefore || user.created_at < row.registerBefore;
    }
    return activity;
  });
  if (mine) {
    const prizes = results.filter(row => row.rewardStatus).map(row => ({
      activityId: row.id, activityTitle: row.title, prizeName: row.prizeName, code: row.code,
      rewardStatus: row.rewardStatus, emailStatus: row.emailStatus, emailSentAt: row.emailSentAt,
    }));
    return json({ activities, prizes });
  }
  return json(id ? { activity: activities[0] } : { activities }, 200, guest ? guestCache(activities, now) : PRIVATE, now);
}

async function enter(env, user, id) {
  // 资格和截止时间与写入使用同一条 SQL，避免请求排队跨过截止点。
  const inserted = await env.DB.prepare(`INSERT INTO activity_entries (activity_id, user_id, created_at)
    SELECT a.id, u.id, ${NOW} FROM activities a JOIN users u ON u.id = ?
    JOIN sessions s ON s.user_id = u.id AND s.token_hash = ? AND s.expires_at > ${NOW}
    WHERE a.id = ? AND a.status = 'published' AND a.starts_at <= ${NOW} AND a.ends_at > ${NOW}
      AND u.status = 'active' AND trim(u.email) != ''
      AND (a.register_before IS NULL OR u.created_at < a.register_before)
    ON CONFLICT(activity_id, user_id) DO NOTHING RETURNING created_at`)
    .bind(user.id, user.tokenHash, id).first();
  if (inserted) return json({ ok: true, myStatus: 'entered', enteredAt: inserted.created_at, duplicate: false }, 201);
  const row = await env.DB.prepare(`SELECT a.status, a.starts_at, a.ends_at, a.register_before,
      e.created_at AS entered_at, ${NOW} AS now FROM activities a
    LEFT JOIN activity_entries e ON e.activity_id = a.id AND e.user_id = ?
    WHERE a.id = ? AND a.status IN ('published', 'drawing', 'completed')`).bind(user.id, id).first();
  if (!row) return json({ error: 'activity_not_found' }, 404);
  if (row.starts_at > row.now) return json({ error: 'activity_not_started' }, 409);
  if (row.status !== 'published' || row.ends_at <= row.now) return json({ error: 'activity_closed' }, 409);
  if (row.register_before && user.created_at >= row.register_before) return json({ error: 'registration_too_late' }, 403);
  if (!row.entered_at) return json({ error: 'ineligible' }, 403);
  return json({ ok: true, myStatus: 'entered', enteredAt: row.entered_at, duplicate: true });
}

function parseTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && iso(Date.parse(value.slice(0, 10))).startsWith(value.slice(0, 10)) ? iso(ms) : null;
}

async function createActivity(env, body) {
  const { title, summary = '', rulesMd = '', prizeName, prizeCount, status = 'draft' } = body;
  if (typeof body.id === 'string' && body.id && status === 'published') {
    const published = await env.DB.prepare(`UPDATE activities SET status = 'published', updated_at = ${NOW}
      WHERE id = ? AND status = 'draft' RETURNING id`).bind(body.id).first();
    return published ? json({ ok: true, id: published.id, status }) : json({ error: 'draft_not_found' }, 404);
  }
  const startsAt = parseTime(body.startsAt);
  const endsAt = parseTime(body.endsAt);
  const registerBefore = parseTime(body.registerBefore);
  if (body.id != null || !['published', 'draft'].includes(status)
    || typeof title !== 'string' || !title.trim() || title.length > 120
    || typeof prizeName !== 'string' || !prizeName.trim() || prizeName.length > 120
    || typeof summary !== 'string' || summary.length > 1000 || typeof rulesMd !== 'string' || rulesMd.length > 16000
    || !Number.isSafeInteger(prizeCount) || prizeCount <= 0 || !startsAt || !endsAt || startsAt >= endsAt
    || (body.registerBefore != null && !registerBefore)) return json({ error: 'invalid_activity' }, 400);
  const id = `act-${crypto.randomUUID()}`;
  await env.DB.prepare(`INSERT INTO activities
    (id, title, summary, rules_md, prize_name, prize_count, starts_at, ends_at, register_before, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NOW}, ${NOW})`)
    .bind(id, title.trim(), summary, rulesMd, prizeName.trim(), prizeCount, startsAt, endsAt, registerBefore, status).run();
  return json({ ok: true, id, status }, 201);
}

async function importCodes(env, id, codes) {
  if (!Array.isArray(codes) || !codes.length || codes.length > 1000
    || codes.some(code => typeof code !== 'string' || !code.trim() || code.length > 256)) {
    return json({ error: 'invalid_codes' }, 400);
  }
  const activity = await env.DB.prepare('SELECT id FROM activities WHERE id = ?').bind(id).first();
  if (!activity) return json({ error: 'activity_not_found' }, 404);
  const unique = [...new Set(codes.map(code => code.trim()))];
  const pairs = await Promise.all(unique.map(async code => [code, await sha256Hex(code)]));
  const insert = await env.DB.prepare(`INSERT INTO activity_reward_codes (activity_id, code, code_hash, created_at)
    SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ${NOW} FROM json_each(?) WHERE true
    ON CONFLICT(code_hash) DO NOTHING`).bind(id, JSON.stringify(pairs)).run();
  const { available } = await env.DB.prepare(`SELECT count(*) AS available FROM activity_reward_codes
    WHERE activity_id = ? AND winner_id IS NULL`).bind(id).first();
  return json({ ok: true, imported: insert.meta?.changes ?? insert.changes, available });
}

// Fisher-Yates 只排报名序号，不在锁外选人。丢弃不完整的余数区间，避免取模偏差。
function shuffledEntryIds(entries) {
  const ids = entries.map(entry => entry.id);
  const random = new Uint32Array(256);
  let cursor = random.length;
  for (let range = ids.length; range > 1; range--) {
    const limit = 2 ** 32 - (2 ** 32 % range);
    let value;
    do {
      if (cursor === random.length) {
        crypto.getRandomValues(random);
        cursor = 0;
      }
      value = random[cursor++];
    } while (value >= limit);
    const j = value % range;
    [ids[range - 1], ids[j]] = [ids[j], ids[range - 1]];
  }
  return ids;
}

async function recordDraw(db, activity) {
  const { results } = await db.prepare('SELECT id FROM activity_entries WHERE activity_id = ?').bind(activity.id).all();
  const ids = shuffledEntryIds(results);
  const batch = crypto.randomUUID();
  // 只有抢到批次的事务才按随机顺序筛选有效报名。批次和整份名单一并回滚或提交。
  await db.batch([
    db.prepare(`UPDATE activities SET status = 'drawing', draw_batch_id = ?, drawn_at = ${NOW}, updated_at = ${NOW}
      WHERE id = ? AND status = 'published' AND draw_batch_id IS NULL AND ends_at <= ${NOW}
        AND NOT EXISTS (SELECT 1 FROM activity_winners WHERE activity_id = activities.id)`).bind(batch, activity.id),
    db.prepare(`INSERT INTO activity_winners (activity_id, user_id, draw_batch_id, created_at, updated_at)
      SELECT e.activity_id, e.user_id, a.draw_batch_id, ${NOW}, ${NOW}
      FROM json_each(?) j JOIN activity_entries e ON e.id = j.value JOIN activities a ON a.id = e.activity_id
      JOIN users u ON u.id = e.user_id
      WHERE a.draw_batch_id = ? AND changes() = 1 AND u.status = 'active' AND trim(u.email) != ''
        AND e.created_at >= a.starts_at AND e.created_at < a.ends_at
        AND (a.register_before IS NULL OR u.created_at < a.register_before)
      ORDER BY j.key LIMIT ?
      ON CONFLICT(activity_id, user_id) DO NOTHING`).bind(JSON.stringify(ids), batch, activity.prize_count),
  ]);
}

async function allocateCodes(db, id) {
  // 同一事务按中奖次序一对一占码并回填。已有绑定不再占新码，补库只处理未分配者。
  const results = await db.batch([
    db.prepare(`WITH free AS MATERIALIZED (
        SELECT id, row_number() OVER (ORDER BY id) AS n FROM activity_reward_codes
        WHERE activity_id = ? AND winner_id IS NULL
      ), waiting AS MATERIALIZED (
        SELECT w.id, row_number() OVER (ORDER BY w.id) AS n FROM activity_winners w
        WHERE w.activity_id = ? AND w.reward_status != 'assigned'
          AND NOT EXISTS (SELECT 1 FROM activity_reward_codes WHERE winner_id = w.id)
      )
      UPDATE activity_reward_codes SET winner_id = waiting.id, assigned_at = ${NOW}
      FROM free JOIN waiting ON waiting.n = free.n
      WHERE activity_reward_codes.id = free.id AND activity_reward_codes.winner_id IS NULL`).bind(id, id),
    db.prepare(`UPDATE activity_winners AS w SET reward_code_id = c.id, reward_status = 'assigned', updated_at = ${NOW}
      FROM activity_reward_codes c WHERE w.activity_id = ? AND c.activity_id = w.activity_id
        AND c.winner_id = w.id AND w.reward_status != 'assigned'`).bind(id),
    db.prepare(`UPDATE activity_winners SET reward_status = 'allocation_failed', updated_at = ${NOW}
      WHERE activity_id = ? AND reward_status = 'pending_code'`).bind(id),
    db.prepare(`UPDATE activities SET status = 'completed', updated_at = ${NOW}
      WHERE id = ? AND status IN ('published', 'drawing') AND draw_batch_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM activity_winners WHERE activity_id = ? AND reward_status = 'pending_code')`).bind(id, id),
  ]);
  // 并发读者都要等分码提交，只有完成状态迁移的事务负责触发通知。
  return results.at(-1).meta.changes > 0;
}

async function drawActivity(db, activity) {
  if (!activity.draw_batch_id) {
    if (activity.status !== 'published') throw new Error('activity_draw_batch_missing');
    await recordDraw(db, activity);
  }
  return allocateCodes(db, activity.id);
}

async function manualDraw(env, id) {
  const activity = await env.DB.prepare(`SELECT id, status, ends_at, draw_batch_id, prize_count,
    ${NOW} AS now FROM activities WHERE id = ?`).bind(id).first();
  if (!activity) return json({ error: 'activity_not_found' }, 404);
  if (!['published', 'drawing', 'completed'].includes(activity.status) || activity.ends_at > activity.now) {
    return json({ error: 'activity_not_due' }, 409);
  }
  await drawActivity(env.DB, activity);
  await sendPending(env, id);
  const result = await env.DB.prepare(`SELECT status, draw_batch_id AS drawBatchId,
      (SELECT count(*) FROM activity_winners WHERE activity_id = a.id) AS winnerCount,
      (SELECT count(*) FROM activity_winners WHERE activity_id = a.id AND reward_status = 'allocation_failed') AS allocationFailed
    FROM activities a WHERE id = ?`).bind(id).first();
  if (!result.drawBatchId) throw new Error('activity_draw_batch_missing');
  return json({ ok: true, ...result });
}

const NOTICE_QUERY = `SELECT w.id, w.email_status, w.email_attempts, u.email, a.title, a.prize_name
  FROM activity_winners w JOIN activities a ON a.id = w.activity_id JOIN users u ON u.id = w.user_id
  WHERE w.reward_status = 'assigned' AND u.status = 'active' AND trim(u.email) != ''`;

async function sendNotice(env, row, retry = false) {
  // 尝试次数是抢发凭据，超时中断的 pending 由下一轮认领；旧回包不得覆盖新尝试。
  const claim = await env.DB.prepare(`UPDATE activity_winners SET email_attempts = email_attempts + 1,
      email_status = 'pending', email_last_error = NULL, updated_at = ${NOW}
    WHERE id = ? AND reward_status = 'assigned' AND email_attempts = ?
      AND email_status = ? AND (email_attempts = 0 OR updated_at <= ?)
    RETURNING email_attempts`).bind(row.id, row.email_attempts, retry ? 'failed' : 'pending', iso(Date.now() - EMAIL_COOLDOWN_MS)).first();
  if (!claim) return { ok: false, error: 'email_cooldown', status: 429 };
  const result = await sendActivityWinEmail(env, { to: row.email, activityTitle: row.title, prizeName: row.prize_name });
  const emailStatus = result.ok ? 'sent' : 'failed';
  await env.DB.prepare(`UPDATE activity_winners SET email_status = ?, email_last_error = ?,
      email_sent_at = CASE WHEN ? = 'sent' THEN ${NOW} ELSE email_sent_at END, updated_at = ${NOW}
    WHERE id = ? AND email_attempts = ?`)
    .bind(emailStatus, result.error ?? null, emailStatus, row.id, claim.email_attempts).run();
  return { ok: result.ok, status: result.status, error: result.error, emailStatus };
}

async function sendPending(env, id = null) {
  // 每轮限制外发请求数，未认领的通知留给后续调度。
  const { results } = await env.DB.prepare(`${NOTICE_QUERY} AND w.email_status = 'pending'
    AND (w.email_attempts = 0 OR w.updated_at <= ?) AND (? IS NULL OR w.activity_id = ?)
    ORDER BY w.id LIMIT 25`).bind(iso(Date.now() - EMAIL_COOLDOWN_MS), id, id).all();
  for (let i = 0; i < results.length; i += 5) {
    await Promise.all(results.slice(i, i + 5).map(row => sendNotice(env, row)));
  }
}

async function resendEmail(env, user, id) {
  const row = await env.DB.prepare(`${NOTICE_QUERY} AND w.activity_id = ? AND w.user_id = ?`).bind(id, user.id).first();
  if (!row) return json({ error: 'no_assigned_prize' }, 403);
  if (row.email_status === 'sent') return json({ ok: true, emailStatus: 'sent' });
  const { status, ...result } = await sendNotice(env, row, true);
  return json(result, status);
}

async function drawDueActivities(env, id, ctx) {
  const query = env.DB.prepare(`SELECT id, status, draw_batch_id, prize_count FROM activities
    WHERE status IN ('published', 'drawing') AND ends_at <= ${NOW} ${id ? 'AND id = ?' : ''} ORDER BY ends_at`);
  const { results } = await (id ? query.bind(id) : query).all();
  for (const activity of results) {
    try {
      const completed = await drawActivity(env.DB, activity);
      if (completed) ctx?.waitUntil?.(sendPending(env, activity.id));
    } catch {
      console.error(ctx ? '[activity] draw failed:' : '[cron] activity draw failed:', activity.id);
    }
  }
}

export async function processDueActivityDraws(env) {
  await drawDueActivities(env);
  // 分码已完成的活动也可能在通知前中断。
  await sendPending(env);
}

export async function handleActivityRequest(request, env, path, authorized, ctx) {
  const match = /^\/v1\/(admin\/)?activities(?:\/([A-Za-z0-9_-]{1,80})(?:\/(enter|resend-email|codes|draw))?)?$/.exec(path);
  if (!match) return json({ error: 'not_found' }, 404);
  const [, admin, id, action] = match;
  const authorization = request.headers.get('Authorization');
  const adminToken = admin && env.ADMIN_TOKEN && await authorized(authorization, env.ADMIN_TOKEN);
  const user = adminToken ? null : await resolveSessionUser(request, env);
  if (!adminToken && !user && authorization !== null) return json({ error: 'unauthorized' }, 401);
  if (user && user.status !== 'active') return json({ error: 'user_banned' }, 403);
  if (user && !user.email.trim()) return json({ error: 'email_required' }, 403);
  if (!admin && request.method === 'GET' && !action && id !== 'me') {
    const guest = authorization === null && !user && new URL(request.url).searchParams.get('guest') === '1';
    return listActivities(env, user, id, false, ctx, guest);
  }
  if (!adminToken && !user) return json({ error: 'unauthorized' }, 401);
  if (admin && !adminToken && !isSuperAdminUser(user, env)) return json({ error: 'forbidden' }, 403);
  if (admin && request.method === 'GET' && !action) return listActivities(env, user, id, false, ctx, false, true);
  if (!admin && request.method === 'GET' && id === 'me' && !action) return listActivities(env, user, null, true, ctx);
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404);
  if (!admin && action === 'enter') return enter(env, user, id);
  if (!admin && action === 'resend-email') return resendEmail(env, user, id);
  if (admin && action === 'draw') return manualDraw(env, id);
  if (admin && (!id || action === 'codes')) {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'invalid_json' }, 400);
    return id ? importCodes(env, id, body.codes) : createActivity(env, body);
  }
  return json({ error: 'not_found' }, 404);
}
