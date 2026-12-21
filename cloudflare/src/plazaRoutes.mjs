import { validateCleanText, containsBlockedWord } from '../../src/shared/blockedWords.mjs';
import { sanitizeLegacyReferenceImageUrl, validLineup } from '../../src/shared/lineupValidator.mjs';
import {
  getClientIp,
  hashClientIp,
  hashPassword,
  hmacSha256Hex,
  normalizeEmail,
  randomDigitsCode,
  randomToken,
  sha256Hex,
  timingSafeEqualBytes,
  verifyPassword,
} from './cryptoAuth.mjs';
import { sendVerificationEmail, verifyTurnstileToken } from './mailer.mjs';

const CDN_MEDIA_ORIGIN = 'https://cdn.prts325.top/media/';
const ALLOWED_MEDIA_ORIGINS = [
  'https://cdn.prts325.top/media/',
  'https://api.prts325.top/media/',
  'https://cdn.arknightsprts.ggff.net/media/',
  'https://api.arknightsprts.ggff.net/media/',
];
const MEDIA_FILENAME_RE = /^(?:tk-)?([a-f0-9]{64})\.(webp|png|jpg|mp4|webm)$/;
const COMP_IMAGE_FILENAME_RE = /^([a-f0-9]{64})\.(webp|png|jpg)$/;
const MAX_MEDIA_BYTES = 300 * 1024;
const MAX_COMP_JSON_BYTES = 64 * 1024;
const MAX_R2_TOTAL_BYTES = Math.floor(8.0 * 1024 * 1024 * 1024);
const COMMENT_COOLDOWN_MS = 30 * 60 * 1000;
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
const CORS = { 'Access-Control-Allow-Origin': '*' };
const PUBLIC_SYNC_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=120';

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { ...CORS, ...headers } });
}

function privateJson(body, status = 200, headers = {}) {
  return json(body, status, {
    'Cache-Control': 'private, no-store',
    Vary: 'Authorization',
    ...headers,
  });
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

function buildSyncCacheKey(origin, season = '') {
  const qs = season ? `?season=${encodeURIComponent(season)}` : '';
  return new Request(`${origin}/v1/comps/sync${qs}`, { method: 'GET' });
}

async function invalidateSyncCache(request, ctx, seasons = []) {
  const cache = globalThis.caches?.default;
  if (!cache || !request?.url) return;
  let origin;
  try {
    origin = new URL(request.url).origin;
  } catch {
    return;
  }
  const keys = [buildSyncCacheKey(origin)];
  const seenSeasons = new Set();
  for (const season of seasons) {
    if (typeof season !== 'string') continue;
    const trimmed = season.trim();
    if (!trimmed || seenSeasons.has(trimmed)) continue;
    seenSeasons.add(trimmed);
    keys.push(buildSyncCacheKey(origin, trimmed));
  }
  const work = Promise.all(keys.map(key => cache.delete(key).catch(() => {})));
  if (ctx?.waitUntil) ctx.waitUntil(work);
  else await work;
}

function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function utcDay(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

function beijingDay(ms = Date.now()) {
  return new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function utcMonth(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 7);
}

async function readJsonBody(request, maxBytes = MAX_COMP_JSON_BYTES + 4096) {
  const raw = await request.text();
  if (raw.length > maxBytes) {
    return { ok: false, status: 413, error: 'payload_too_large', message: '请求内容过大' };
  }
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, error: 'invalid_json', message: 'JSON 格式无效' };
  }
}

async function getRateCount(env, actorId, bucket) {
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?')
    .bind(actorId, bucket).first();
  return row ? Number(row.count) : 0;
}

async function incrementRateCount(env, actorId, bucket, delta = 1) {
  await env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count) VALUES (?, ?, ?)
    ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + excluded.count`)
    .bind(actorId, bucket, delta).run();
}

function detectImageType(bytes) {
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: 'png', contentType: 'image/png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  return null;
}

function extractMediaKey(referenceImageUrl) {
  if (!referenceImageUrl) return null;
  const matchedOrigin = ALLOWED_MEDIA_ORIGINS.find(origin => referenceImageUrl.startsWith(origin));
  if (!matchedOrigin) return undefined;
  const tail = referenceImageUrl.slice(matchedOrigin.length);
  return COMP_IMAGE_FILENAME_RE.test(tail) ? tail : undefined;
}

function collectLineupTextErrors(lineup) {
  const titleCheck = validateCleanText(lineup.title, { minLen: 2, maxLen: 60, field: '阵容名称' });
  if (!titleCheck.ok) return titleCheck.error;
  const textFields = [
    ['推荐策略家', lineup.strategist, 60],
    ['策略补充备注', lineup.strategistNote, 500],
    ['构筑要点', lineup.summary.build, 1000],
    ['运营节奏', lineup.summary.tempo, 600],
    ['核心出装', lineup.summary.gear, 2500],
    ...lineup.stages.flatMap(s => [
      ['阶段名称', s.name, 60],
      ['阶段运营说明', s.stageNote, 1000],
      ['阶段出装说明', s.gearNote, 1000],
      ...s.units.map(u => ['干员备注', u.note, 240]),
    ]),
    ...lineup.rounds.map(r => [`R${r.round} 指令`, r.instruction, 300]),
  ];
  for (const [field, value, maxLen] of textFields) {
    if (typeof value !== 'string') continue;
    if ([...value].length > maxLen) {
      return `${field}不能超过 ${maxLen} 个字符`;
    }
    if (containsBlockedWord(value)) {
      return `${field}包含敏感或违禁词汇，请修改后再提交`;
    }
  }
  return null;
}

export async function resolveSessionUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(`SELECT s.token_hash, s.expires_at, u.id, u.email, u.nickname, u.status, u.last_comment_at, u.created_at
    FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token_hash = ?`)
    .bind(tokenHash).first();
  if (!row) return null;
  const nowMs = Date.now();
  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  if (expiresMs - nowMs < SESSION_RENEW_WINDOW_MS) {
    const nextExp = nowIso(nowMs + SESSION_TTL_MS);
    await env.DB.prepare('UPDATE sessions SET renewed_at = ?, expires_at = ? WHERE token_hash = ?')
      .bind(nowIso(nowMs), nextExp, tokenHash).run();
  }
  return { ...row, tokenHash };
}

async function createSessionForUser(env, userId) {
  const token = randomToken('prts_s_');
  const tokenHash = await sha256Hex(token);
  const nowMs = Date.now();
  const createdAt = nowIso(nowMs);
  const expiresAt = nowIso(nowMs + SESSION_TTL_MS);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, renewed_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(tokenHash, userId, createdAt, createdAt, expiresAt).run();
  return { token, expiresAt };
}

async function cleanupOrphanMedia(env, imageKey) {
  if (!imageKey) return;
  const ref = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comps WHERE custom_image_key = ? AND status != 'deleted'`)
    .bind(imageKey).first();
  if (Number(ref?.cnt || 0) > 0) return;
  let r2Deleted = !env.MEDIA;
  if (env.MEDIA) {
    try {
      await env.MEDIA.delete(imageKey);
      r2Deleted = true;
    } catch (err) {
      console.error('[plaza] media delete failed:', imageKey, err);
    }
  }
  if (r2Deleted) {
    try {
      await env.DB.prepare('DELETE FROM media_objects WHERE key = ?').bind(imageKey).run();
    } catch (err) {
      console.error('[plaza] media index delete failed:', imageKey, err);
    }
  }
}

export async function handleSendEmailCode(request, env) {
  const parsed = await readJsonBody(request, 8192);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const email = normalizeEmail(parsed.data?.email);
  const purpose = parsed.data?.purpose;
  if (!email) return json({ error: 'invalid_email', message: '请输入有效的邮箱地址' }, 400);
  if (purpose !== 'register' && purpose !== 'reset') {
    return json({ error: 'invalid_purpose', message: '验证码用途无效' }, 400);
  }
  const ipHash = await hashClientIp(request, env);
  if (!await verifyTurnstileToken(env, parsed.data?.turnstileToken, getClientIp(request, env))) {
    return json({ error: 'captcha_failed', message: '人机验证未通过，请重试' }, 400);
  }
  const existingUser = await env.DB.prepare('SELECT id, status FROM users WHERE email = ?').bind(email).first();
  if (purpose === 'register' && existingUser) {
    return json({ error: 'email_exists', message: '该邮箱已注册，请直接登录或找回密码' }, 409);
  }
  if (purpose === 'reset' && !existingUser) {
    return json({ error: 'email_not_found', message: '该邮箱尚未注册' }, 404);
  }
  if (existingUser?.status === 'banned') {
    return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  }

  const nowMs = Date.now();
  const latestCode = await env.DB.prepare('SELECT created_at FROM email_codes WHERE email = ? ORDER BY created_at DESC LIMIT 1')
    .bind(email).first();
  if (latestCode) {
    const elapsed = nowMs - Date.parse(latestCode.created_at);
    if (elapsed < 60 * 1000) {
      return json({
        error: 'code_cooldown',
        retryAfterSeconds: Math.ceil((60 * 1000 - elapsed) / 1000),
        message: '发送过于频繁，请 60 秒后再试',
      }, 429);
    }
  }
  const oneHourAgo = nowIso(nowMs - 60 * 60 * 1000);
  const emailHourRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM email_codes WHERE email = ? AND created_at > ?')
    .bind(email, oneHourAgo).first();
  if (Number(emailHourRow?.cnt || 0) >= 5) {
    return json({ error: 'email_hourly_limit', message: '该邮箱一小时内请求次数过多，请稍后再试' }, 429);
  }
  const ipHourRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM email_codes WHERE ip_hash = ? AND created_at > ?')
    .bind(ipHash, oneHourAgo).first();
  if (Number(ipHourRow?.cnt || 0) >= 10) {
    return json({ error: 'ip_hourly_limit', message: '当前网络请求验证码过多，请稍后再试' }, 429);
  }

  const maxDaily = Number(env.MAX_DAILY_EMAILS || 180);
  const maxTotalFree = Number(env.MAX_TOTAL_FREE_EMAILS || 1900);
  const day = beijingDay(nowMs);
  if (await getRateCount(env, '__global_email__', day) >= maxDaily) {
    return json({ error: 'mail_quota', message: '今日免费验证码名额已用完（零扣费保护），请明天再试' }, 429);
  }
  if (maxTotalFree > 0 && await getRateCount(env, '__global_email_total__', 'all') >= maxTotalFree) {
    return json({ error: 'mail_quota', message: '免费验证邮件配额已触发零扣费熔断保护，请联系管理员调整发信通道' }, 429);
  }

  const code = randomDigitsCode(6);
  const codeHash = await hmacSha256Hex(env.CODE_PEPPER || 'prts-code-salt', `${purpose}:${email}:${code}`);
  await env.DB.prepare('DELETE FROM email_codes WHERE created_at < ?').bind(nowIso(nowMs - 30 * 24 * 60 * 60 * 1000)).run();
  await env.DB.prepare(
    'INSERT INTO email_codes (email, purpose, code_hash, ip_hash, attempts, used, created_at, expires_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)',
  ).bind(email, purpose, codeHash, ipHash, nowIso(nowMs), nowIso(nowMs + 10 * 60 * 1000)).run();

  // Count BEFORE calling external mail API so even timeout/retry cannot exceed free quota
  await incrementRateCount(env, '__global_email__', day, 1);
  await incrementRateCount(env, '__global_email_total__', 'all', 1);

  const sendResult = await sendVerificationEmail(env, { to: email, code, purpose });
  if (!sendResult.ok) {
    return json({ error: sendResult.error, message: sendResult.message }, sendResult.status);
  }
  return json({ ok: true, expiresInSeconds: 600 });
}

async function verifyEmailCode(env, email, purpose, code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
    return { ok: false, status: 400, error: 'invalid_code', message: '请输入 6 位数字验证码' };
  }
  const latest = await env.DB.prepare(
    'SELECT id, code_hash, attempts, used, expires_at FROM email_codes WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1',
  ).bind(email, purpose).first();
  if (!latest || latest.used === 1 || Date.parse(latest.expires_at) <= Date.now()) {
    return { ok: false, status: 400, error: 'code_expired', message: '验证码已失效，请重新获取' };
  }
  if (Number(latest.attempts) >= 5) {
    return { ok: false, status: 400, error: 'code_locked', message: '验证码错误次数过多，请重新获取' };
  }
  const expectedHash = await hmacSha256Hex(env.CODE_PEPPER || 'prts-code-salt', `${purpose}:${email}:${code.trim()}`);
  const match = timingSafeEqualBytes(new TextEncoder().encode(expectedHash), new TextEncoder().encode(latest.code_hash));
  if (!match) {
    await env.DB.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').bind(latest.id).run();
    return { ok: false, status: 400, error: 'invalid_code', message: '验证码不正确' };
  }
  return { ok: true, codeId: latest.id };
}

async function consumeEmailCode(env, email, purpose, code) {
  const verified = await verifyEmailCode(env, email, purpose, code);
  if (!verified.ok) return verified;
  const upd = await env.DB.prepare('UPDATE email_codes SET used = 1 WHERE id = ? AND used = 0').bind(verified.codeId).run();
  if (affectedChanges(upd) !== 1) {
    return { ok: false, status: 400, error: 'code_expired', message: '验证码已失效，请重新获取' };
  }
  return { ok: true };
}

const DEFAULT_SUPER_ADMIN_EMAILS = ['qingshihen@gmail.com'];

export function isSuperAdminUser(user, env) {
  const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) return false;
  const raw = typeof env?.SUPER_ADMIN_EMAILS === 'string' && env.SUPER_ADMIN_EMAILS.trim()
    ? env.SUPER_ADMIN_EMAILS.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_SUPER_ADMIN_EMAILS;
  return raw.includes(email);
}

export async function handleRegister(request, env) {
  const parsed = await readJsonBody(request, 8192);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const email = normalizeEmail(parsed.data?.email);
  const password = parsed.data?.password;
  const code = parsed.data?.code;
  if (!email) return json({ error: 'invalid_email', message: '邮箱格式无效' }, 400);
  if (typeof password !== 'string' || password.length < 8 || password.length > 64) {
    return json({ error: 'invalid_password', message: '密码长度需在 8 到 64 位之间' }, 400);
  }
  const nickCheck = validateCleanText(parsed.data?.nickname, { minLen: 2, maxLen: 16, field: '昵称' });
  if (!nickCheck.ok) return json({ error: 'invalid_nickname', message: nickCheck.error }, 400);
  const nickname = nickCheck.value;
  const nicknameKey = nickname.toLowerCase();

  const existingEmail = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existingEmail) return json({ error: 'email_exists', message: '该邮箱已注册' }, 409);
  const existingNick = await env.DB.prepare('SELECT id FROM users WHERE nickname_key = ?').bind(nicknameKey).first();
  if (existingNick) return json({ error: 'nickname_taken', message: '该昵称已被占用，请更换' }, 409);

  const codeCheck = await verifyEmailCode(env, email, 'register', code);
  if (!codeCheck.ok) return json({ error: codeCheck.error, message: codeCheck.message }, codeCheck.status);

  const userId = `u_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const passwordHash = await hashPassword(password);
  const createdAt = nowIso();
  let batchRes;
  try {
    batchRes = await env.DB.batch([
      env.DB.prepare('UPDATE email_codes SET used = 1 WHERE id = ? AND used = 0').bind(codeCheck.codeId),
      env.DB.prepare(
        `INSERT INTO users (id, email, nickname, nickname_key, password_hash, status, created_at)
         SELECT ?, ?, ?, ?, ?, 'active', ?
         WHERE changes() = 1`,
      ).bind(userId, email, nickname, nicknameKey, passwordHash, createdAt),
    ]);
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message || err))) {
      const emailClash = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
      if (emailClash) return json({ error: 'email_exists', message: '该邮箱已注册' }, 409);
      return json({ error: 'nickname_taken', message: '该昵称已被占用，请更换' }, 409);
    }
    throw err;
  }
  const [codeUpdateRes, userInsertRes] = batchRes;
  if (affectedChanges(codeUpdateRes) !== 1 || affectedChanges(userInsertRes) !== 1) {
    const emailClash = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    if (emailClash) return json({ error: 'email_exists', message: '该邮箱已注册' }, 409);
    return json({ error: 'code_expired', message: '验证码已失效，请重新获取' }, 400);
  }

  const session = await createSessionForUser(env, userId);
  return privateJson({
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    user: { id: userId, nickname, email, isAdmin: isSuperAdminUser({ email }, env) },
  }, 201);
}

export async function handleLogin(request, env) {
  const parsed = await readJsonBody(request, 8192);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const email = normalizeEmail(parsed.data?.email);
  const password = parsed.data?.password;
  if (!email || typeof password !== 'string' || !password) {
    return json({ error: 'invalid_credentials', message: '邮箱或密码错误' }, 401);
  }
  const ipHash = await hashClientIp(request, env);
  const windowBucket = `login:${Math.floor(Date.now() / (15 * 60 * 1000))}`;
  const failActor = `${ipHash}:${email}`;
  if (await getRateCount(env, failActor, windowBucket) >= 8) {
    return json({ error: 'login_rate_limited', message: '登录尝试过于频繁，请 15 分钟后再试' }, 429);
  }

  const user = await env.DB.prepare('SELECT id, email, nickname, password_hash, status, last_comment_at FROM users WHERE email = ?')
    .bind(email).first();
  if (!user || !await verifyPassword(password, user.password_hash)) {
    await incrementRateCount(env, failActor, windowBucket, 1);
    return json({ error: 'invalid_credentials', message: '邮箱或密码错误' }, 401);
  }
  if (user.status === 'banned') {
    return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  }
  const session = await createSessionForUser(env, user.id);
  return privateJson({
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    user: {
      id: user.id,
      nickname: user.nickname,
      email: user.email,
      lastCommentAt: user.last_comment_at ?? null,
      isAdmin: isSuperAdminUser(user, env),
    },
  });
}

export async function handleResetPassword(request, env) {
  const parsed = await readJsonBody(request, 8192);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const email = normalizeEmail(parsed.data?.email);
  const password = parsed.data?.password;
  const code = parsed.data?.code;
  if (!email) return json({ error: 'invalid_email', message: '邮箱格式无效' }, 400);
  if (typeof password !== 'string' || password.length < 8 || password.length > 64) {
    return json({ error: 'invalid_password', message: '密码长度需在 8 到 64 位之间' }, 400);
  }
  const user = await env.DB.prepare('SELECT id, status FROM users WHERE email = ?').bind(email).first();
  if (!user) return json({ error: 'email_not_found', message: '该邮箱尚未注册' }, 404);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);

  const codeCheck = await consumeEmailCode(env, email, 'reset', code);
  if (!codeCheck.ok) return json({ error: codeCheck.error, message: codeCheck.message }, codeCheck.status);

  const nextHash = await hashPassword(password);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(nextHash, user.id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id).run();
  const session = await createSessionForUser(env, user.id);
  return privateJson({ ok: true, token: session.token, expiresAt: session.expiresAt });
}

export async function handleGetMe(request, env) {
  const user = await resolveSessionUser(request, env);
  if (!user) return privateJson({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return privateJson({ error: 'user_banned', message: '账号已被封禁' }, 403);
  return privateJson({
    ok: true,
    user: {
      id: user.id,
      nickname: user.nickname,
      email: user.email,
      lastCommentAt: user.last_comment_at ?? null,
      isAdmin: isSuperAdminUser(user, env),
    },
  });
}

export async function handleUpdateProfile(request, env, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return privateJson({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return privateJson({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const parsed = await readJsonBody(request, 4096);
  if (!parsed.ok) return privateJson({ error: parsed.error, message: parsed.message }, parsed.status);
  const nickCheck = validateCleanText(parsed.data?.nickname, { minLen: 2, maxLen: 16, field: '昵称' });
  if (!nickCheck.ok) return privateJson({ error: 'invalid_nickname', message: nickCheck.error }, 400);
  const nickname = nickCheck.value;
  if (nickname === user.nickname) {
    return privateJson({
      ok: true,
      user: {
        id: user.id,
        nickname: user.nickname,
        email: user.email,
        isAdmin: isSuperAdminUser(user, env),
        lastCommentAt: user.last_comment_at ?? null,
      },
    });
  }

  const profileActor = `profile_update:${user.id}`;
  const utcMinute = nowIso().slice(0, 16);
  const maxUpdatesPerMin = Number(env.MAX_MINUTE_PROFILE_UPDATES || 5);
  const rateRes = await env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count)
    SELECT ?, ?, 1
    WHERE COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < ?
    ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`)
    .bind(profileActor, utcMinute, profileActor, utcMinute, maxUpdatesPerMin).run();
  if (affectedChanges(rateRes) !== 1) {
    return privateJson({ error: 'profile_rate_limited', message: '修改昵称过于频繁，请 1 分钟后再试' }, 429);
  }

  const nicknameKey = nickname.toLowerCase();
  const clash = await env.DB.prepare('SELECT id FROM users WHERE nickname_key = ? AND id != ?').bind(nicknameKey, user.id).first();
  if (clash) return privateJson({ error: 'nickname_taken', message: '该昵称已被占用' }, 409);

  const seasonRows = await env.DB.prepare(
    `SELECT DISTINCT season_id FROM comps WHERE author_id = ? AND status = 'visible'`,
  ).bind(user.id).all();
  const seasons = (seasonRows?.results ?? []).map(r => r.season_id).filter(Boolean);

  try {
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET nickname = ?, nickname_key = ? WHERE id = ?').bind(nickname, nicknameKey, user.id),
      env.DB.prepare(
        `UPDATE comps SET author_nickname = ?, comp_json = json_set(comp_json, '$.author.nickname', ?), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE author_id = ?`,
      ).bind(nickname, nickname, user.id),
      env.DB.prepare('UPDATE comp_comments SET author_nickname = ? WHERE author_id = ?').bind(nickname, user.id),
      env.DB.prepare('UPDATE comp_comments SET reply_to_nickname = ? WHERE reply_to_nickname = ?').bind(nickname, user.nickname),
      env.DB.prepare('UPDATE board_posts SET author_nickname = ? WHERE author_id = ?').bind(nickname, user.id),
      env.DB.prepare('UPDATE board_comments SET author_nickname = ? WHERE author_id = ?').bind(nickname, user.id),
      env.DB.prepare('UPDATE tickets SET author_nickname = ? WHERE author_id = ?').bind(nickname, user.id),
    ]);
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message || err))) {
      return privateJson({ error: 'nickname_taken', message: '该昵称已被占用' }, 409);
    }
    throw err;
  }

  await invalidateSyncCache(request, ctx, seasons);
  return privateJson({
    ok: true,
    user: {
      id: user.id,
      nickname,
      email: user.email,
      isAdmin: isSuperAdminUser(user, env),
      lastCommentAt: user.last_comment_at ?? null,
    },
  });
}

export async function handleLogout(request, env) {
  const user = await resolveSessionUser(request, env);
  if (user?.tokenHash) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
  }
  return json({ ok: true });
}

export async function handleUploadMedia(request, env) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录后再上传自定义攻略图' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  if (!env.MEDIA) return json({ error: 'media_unavailable', message: '图片存储服务暂未配置' }, 503);

  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (declaredLen > MAX_MEDIA_BYTES) {
    return json({ error: 'media_too_large', message: '图片压缩后不能超过 300 KB' }, 413);
  }
  const buffer = await request.arrayBuffer();
  if (!buffer.byteLength || buffer.byteLength > MAX_MEDIA_BYTES) {
    return json({
      error: buffer.byteLength ? 'media_too_large' : 'empty_media',
      message: buffer.byteLength ? '图片压缩后不能超过 300 KB' : '图片内容为空',
    }, buffer.byteLength ? 413 : 400);
  }

  const bytes = new Uint8Array(buffer);
  const detected = detectImageType(bytes);
  if (!detected) {
    return json({ error: 'invalid_image_format', message: '仅支持有效的 WebP / PNG / JPEG 图片' }, 400);
  }

  const hash = await sha256Hex(bytes);
  const key = `${hash}.${detected.ext}`;
  const existing = await env.DB.prepare('SELECT key FROM media_objects WHERE key = ?').bind(key).first();
  if (existing) {
    return json({ ok: true, key, url: `${CDN_MEDIA_ORIGIN}${key}`, deduplicated: true });
  }

  const day = utcDay();
  const month = utcMonth();
  const dailyActor = `media:${user.id}`;
  const maxDaily = Number(env.MAX_DAILY_MEDIA_UPLOADS || 15);
  const maxGlobalDaily = Number(env.MAX_DAILY_GLOBAL_MEDIA_UPLOADS || 1000);
  const maxClassA = Number(env.MAX_MONTHLY_R2_CLASS_A || 200000);
  if (await getRateCount(env, dailyActor, day) >= maxDaily) {
    return json({ error: 'media_daily_limit', message: '今日自定义图片上传已达上限' }, 429);
  }
  if (await getRateCount(env, '__global_media_daily__', day) >= maxGlobalDaily) {
    return json({ error: 'media_global_daily_limit', message: '今日全站免费图片上传配额已用完（零扣费保护），请明天再试' }, 429);
  }
  if (await getRateCount(env, '__global_r2_class_a__', month) >= maxClassA) {
    return json({ error: 'media_class_a_limit', message: '本月免费写入次数已触发零扣费熔断保护' }, 507);
  }
  const usageRow = await env.DB.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_objects').first();
  if (Number(usageRow?.total || 0) + bytes.byteLength > MAX_R2_TOTAL_BYTES) {
    return json({ error: 'media_storage_full', message: '图床免费容量已满（8 GB 零扣费熔断），暂不支持继续上传新图片' }, 507);
  }

  await incrementRateCount(env, '__global_r2_class_a__', month, 1);
  await incrementRateCount(env, '__global_media_daily__', day, 1);
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: detected.contentType } });
  await env.DB.prepare(
    'INSERT OR IGNORE INTO media_objects (key, uploader_id, size_bytes, content_type, created_at) VALUES (?, ?, ?, ?, ?)',
  ).bind(key, user.id, bytes.byteLength, detected.contentType, nowIso()).run();
  await incrementRateCount(env, dailyActor, day, 1);

  return json({ ok: true, key, url: `${CDN_MEDIA_ORIGIN}${key}`, size: bytes.byteLength }, 201);
}

// 续片一次预扣 4 次读取。余量仅在同一实例、同一 D1 和同一 UTC 月复用，实例回收只会损失余量。
const mediaReadCredits = new WeakMap();

async function reserveMediaRead(env, continuation) {
  const month = utcMonth();
  const cap = Math.min(1500000, Number(env.MAX_MONTHLY_R2_CLASS_B ?? 1500000));
  if (!Number.isSafeInteger(cap) || cap < 1) return false;
  let pool = mediaReadCredits.get(env.DB);
  if (!pool || pool.month !== month || pool.cap !== cap) {
    pool = { month, cap, left: 0, reserving: false };
    mediaReadCredits.set(env.DB, pool);
  }
  if (pool.left > 0) {
    pool.left--;
    return true;
  }
  const reserve = env.DB.prepare(`INSERT INTO rate_limits(actor_id, bucket, count)
    VALUES ('__global_r2_class_b__', ?, ?)
    ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + excluded.count
    WHERE count + excluded.count <= ?`);
  if (continuation && cap >= 4 && !pool.reserving) {
    pool.reserving = true;
    try {
      if (affectedChanges(await reserve.bind(month, 4, cap).run())) {
        pool.left = 3;
        return true;
      }
    } finally {
      pool.reserving = false;
    }
  }
  return affectedChanges(await reserve.bind(month, 1, cap).run()) === 1;
}

function parseMediaRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const [, from, to] = match;
  const offset = from ? Number(from) : Math.max(0, size - Number(to));
  const last = from ? (to ? Number(to) : offset + 2 * 1024 * 1024 - 1) : size - 1;
  const end = Math.min(size - 1, last);
  return offset <= end ? { offset, length: end - offset + 1 } : null;
}

export async function handleGetMedia(url, env, ctx, request) {
  const filename = url.pathname.slice('/media/'.length);
  if (!MEDIA_FILENAME_RE.test(filename)) {
    return json({ error: 'invalid_media_key' }, 400);
  }
  const rangeHeader = request.headers.get('Range');
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(`${url.origin}${url.pathname}`);
  const cached = await cache?.match(cacheKey);
  if (cached) {
    if (!rangeHeader || cached.status === 404) return cached;
    const slice = await cache.match(new Request(cacheKey, { headers: { Range: rangeHeader } }));
    if (slice?.status === 206) return slice;
  }

  if (!env.MEDIA) return json({ error: 'media_unavailable' }, 503);

  // Guard R2 Class B reads: verify existence in D1 before touching R2 so random 404 probes cost 0 Class B ops
  const indexed = await env.DB.prepare('SELECT content_type, size_bytes FROM media_objects WHERE key = ?').bind(filename).first();
  if (!indexed) {
    return json({ error: 'not_found' }, 404, { 'Cache-Control': 'public, max-age=60' });
  }

  const totalSize = indexed.size_bytes;
  const range = rangeHeader ? parseMediaRange(rangeHeader, totalSize) : null;
  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { ...CORS, 'Content-Range': `bytes */${totalSize}` } });
  }
  if (!await reserveMediaRead(env, range?.offset > 0)) {
    return json({ error: 'media_class_b_limit', message: '本月免费回源读配额已触发零扣费熔断保护' }, 503, { 'Retry-After': '3600' });
  }
  const obj = await env.MEDIA.get(filename, range ? { range } : undefined);
  if (!obj) {
    const miss = json({ error: 'not_found' }, 404, { 'Cache-Control': 'public, max-age=30' });
    if (cache) {
      const write = cache.put(cacheKey, miss.clone()).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(write);
      else await write;
    }
    return miss;
  }
  const headers = new Headers({
    ...CORS,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Type': obj.httpMetadata?.contentType || indexed.content_type,
    'Content-Length': String(range ? range.length : totalSize),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    'X-PRTS-Asset-Origin': 'r2',
  });
  if (range) {
    headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${totalSize}`);
    return new Response(obj.body, { status: 206, headers });
  }
  const response = new Response(obj.body, { status: 200, headers });
  if (cache && indexed.content_type.startsWith('image/')) {
    const write = cache.put(cacheKey, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(write);
    else await write;
  }
  return response;
}

function formatCompRow(row) {
  return {
    id: row.id,
    authorId: row.author_id ?? null,
    authorNickname: row.author_nickname,
    sourceKind: row.source_kind,
    seasonId: row.season_id,
    title: row.title,
    difficulty: row.difficulty,
    strategist: row.strategist,
    likeCount: Number(row.like_count || 0),
    commentCount: Number(row.comment_count || 0),
    favoriteCount: Number(row.favorite_count || 0),
    warningFlag: Number(row.warning_flag || 0) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lineup: JSON.parse(row.comp_json),
  };
}

export function hasPlazaCredentials(request) {
  return request.headers.has('Authorization') || request.headers.has('Cookie');
}

export async function handleGetCompsVersion(request, url, env) {
  const seasons = url.searchParams.getAll('season');
  const season = seasons.length ? seasons[0].trim() : null;
  if (seasons.length > 1 || (season !== null && !/^[A-Za-z0-9._-]{1,80}$/.test(season))) {
    return privateJson({ ok: false, error: 'invalid_season' }, 400);
  }
  // 与增量同步同范围，隐藏和删除也必须推进版本。
  const stmt = season
    ? env.DB.prepare('SELECT MAX(updated_at) AS maxUpdatedAt FROM comps WHERE season_id = ?').bind(season)
    : env.DB.prepare('SELECT MAX(updated_at) AS maxUpdatedAt FROM comps');
  const { maxUpdatedAt } = await stmt.first();
  return json({ ok: true, season, maxUpdatedAt }, 200, {
    'Cache-Control': hasPlazaCredentials(request)
      ? 'private, no-store'
      : 'public, max-age=0, s-maxage=60, stale-while-revalidate=120',
    Vary: 'Authorization, Cookie',
  });
}

export async function handleSyncComps(request, url, env, ctx = null) {
  const since = url.searchParams.get('since')?.trim() || '';
  const season = url.searchParams.get('season')?.trim() || '';
  const hasAuthHeader = Boolean((request.headers.get('Authorization') || '').trim());
  const isCacheablePublicFullSync = !hasAuthHeader && !since;
  const ifNoneMatch = request.headers.get('If-None-Match') || '';
  const cache = isCacheablePublicFullSync ? globalThis.caches?.default : null;
  const cacheKey = cache ? buildSyncCacheKey(url.origin, season) : null;

  if (cache && cacheKey) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const cachedEtag = cached.headers.get('ETag') || '';
        if (etagMatches(ifNoneMatch, cachedEtag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ...CORS,
              ETag: cachedEtag,
              'Cache-Control': PUBLIC_SYNC_CACHE_CONTROL,
              Vary: 'Authorization',
              'X-PRTS-Cache': 'HIT',
            },
          });
        }
        const headers = new Headers(cached.headers);
        headers.set('X-PRTS-Cache', 'HIT');
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
      }
    } catch {}
  }

  const serverTime = nowIso();
  const viewer = hasAuthHeader ? await resolveSessionUser(request, env) : null;

  let rowsResult;
  if (since) {
    const stmt = season
      ? env.DB.prepare('SELECT * FROM comps WHERE updated_at > ? AND season_id = ? ORDER BY updated_at ASC, id ASC LIMIT 500').bind(since, season)
      : env.DB.prepare('SELECT * FROM comps WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT 500').bind(since);
    rowsResult = await stmt.all();
  } else {
    const stmt = season
      ? env.DB.prepare(`SELECT * FROM comps WHERE status = 'visible' AND season_id = ? ORDER BY like_count DESC, updated_at DESC LIMIT 500`).bind(season)
      : env.DB.prepare(`SELECT * FROM comps WHERE status = 'visible' ORDER BY like_count DESC, updated_at DESC LIMIT 500`);
    rowsResult = await stmt.all();
  }

  const rows = rowsResult?.results ?? [];
  const items = [];
  const deletedIds = [];
  for (const row of rows) {
    if (row.status === 'visible') items.push(formatCompRow(row));
    else deletedIds.push(row.id);
  }

  let viewerVotes = { likedIds: [], favoritedIds: [] };
  if (viewer) {
    const vRows = await env.DB.prepare('SELECT comp_id, kind FROM comp_votes WHERE voter_id = ?').bind(viewer.id).all();
    for (const vr of vRows?.results ?? []) {
      if (vr.kind === 'upvote') viewerVotes.likedIds.push(vr.comp_id);
      if (vr.kind === 'favorite') viewerVotes.favoritedIds.push(vr.comp_id);
    }
  }

  if (isCacheablePublicFullSync) {
    const fingerprint = `${items.map(i => `${i.id}:${i.updatedAt}:${i.likeCount}:${i.commentCount}:${i.favoriteCount}`).join('|')}#${deletedIds.join(',')}`;
    const etag = `W/"${(await sha256Hex(fingerprint)).slice(0, 20)}"`;
    const bodyText = JSON.stringify({ ok: true, serverTime, items, deletedIds, viewerVotes });
    const cacheableHeaders = {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': PUBLIC_SYNC_CACHE_CONTROL,
      ETag: etag,
      Vary: 'Authorization',
      'X-PRTS-Cache': 'MISS',
    };
    if (cache && cacheKey) {
      const toCache = new Response(bodyText, { status: 200, headers: cacheableHeaders });
      const write = cache.put(cacheKey, toCache).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(write);
      else await write;
    }
    if (etagMatches(ifNoneMatch, etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ...CORS,
          ETag: etag,
          'Cache-Control': PUBLIC_SYNC_CACHE_CONTROL,
          Vary: 'Authorization',
          'X-PRTS-Cache': 'MISS',
        },
      });
    }
    return new Response(bodyText, { status: 200, headers: cacheableHeaders });
  }

  return json({ ok: true, serverTime, items, deletedIds, viewerVotes }, 200, {
    'Cache-Control': 'no-store',
    Vary: 'Authorization',
  });
}

export async function handleGetCompDetail(request, env, compId) {
  const row = await env.DB.prepare(`SELECT * FROM comps WHERE id = ? AND status = 'visible'`).bind(compId).first();
  if (!row) return privateJson({ error: 'comp_not_found', message: '阵容不存在或已下架' }, 404);
  const viewer = await resolveSessionUser(request, env);
  let viewerLiked = false;
  let viewerFavorited = false;
  if (viewer) {
    const votes = await env.DB.prepare('SELECT kind FROM comp_votes WHERE comp_id = ? AND voter_id = ?').bind(compId, viewer.id).all();
    for (const v of votes?.results ?? []) {
      if (v.kind === 'upvote') viewerLiked = true;
      if (v.kind === 'favorite') viewerFavorited = true;
    }
  }
  return privateJson({ ok: true, item: formatCompRow(row), viewerLiked, viewerFavorited });
}

function prepareNormalizedLineup(rawLineup, { compId, authorId, authorNickname, sourceKind, now, existingMeta }) {
  const cleanRef = sanitizeLegacyReferenceImageUrl(rawLineup.summary.referenceImageUrl);
  const mediaKey = extractMediaKey(cleanRef);
  if (mediaKey === undefined) {
    return { ok: false, status: 400, error: 'invalid_image_url', message: '参考图仅支持先上传至官方图床或置空自动生成' };
  }
  const textErr = collectLineupTextErrors(rawLineup);
  if (textErr) return { ok: false, status: 400, error: 'invalid_text', message: textErr };

  const storedLineup = {
    ...rawLineup,
    id: compId,
    cloudCompId: compId,
    source: 'community',
    origin: sourceKind === 'builtin' ? 'builtin' : 'plaza',
    summary: {
      ...rawLineup.summary,
      referenceImageUrl: mediaKey ? `${CDN_MEDIA_ORIGIN}${mediaKey}` : '',
      ...(mediaKey ? { referenceImageSource: 'custom' } : {}),
    },
    author: { nickname: authorNickname },
    updatedAt: now,
    likeCount: existingMeta?.likeCount ?? 0,
    commentCount: existingMeta?.commentCount ?? 0,
    favoriteCount: existingMeta?.favoriteCount ?? 0,
  };
  if (!mediaKey) {
    delete storedLineup.summary.referenceImageSource;
  }
  return { ok: true, storedLineup, mediaKey: mediaKey ?? null };
}

function sharePayload(lineup) {
  const pick = (object, keys) => Object.fromEntries(keys.map(key => [key, object[key]]));
  const summary = pick(lineup.summary, ['build', 'tempo', 'gear', 'referenceImageUrl', 'referenceImageSource']);
  const mediaKey = extractMediaKey(typeof summary.referenceImageUrl === 'string' ? summary.referenceImageUrl : '');
  if (mediaKey) {
    summary.referenceImageUrl = `${CDN_MEDIA_ORIGIN}${mediaKey}`;
  } else {
    summary.referenceImageUrl = '';
    delete summary.referenceImageSource;
  }
  const mapPositions = Object.create(null);
  for (const id of Object.keys(lineup.mapPositions).sort()) {
    const formations = lineup.mapPositions[id].filter(f => f.placements.length);
    if (formations.length) {
      mapPositions[id] = formations.map(f => ({
        ...pick(f, ['formationId', 'name', 'condition']),
        placements: f.placements.map(p => pick(p, ['opId', 'x', 'y', 'dir', 'order'])),
      }));
    }
  }
  return {
    ...pick(lineup, ['schemaVersion', 'seasonId', 'title', 'category', 'strategist', 'strategistNote']),
    summary,
    alliances: lineup.alliances.map(a => pick(a, ['name', 'count', 'required'])),
    allianceRequirements: lineup.allianceRequirements && pick(lineup.allianceRequirements, Object.keys(lineup.allianceRequirements).sort()),
    banPolicy: lineup.banPolicy && pick(lineup.banPolicy, ['strictCoreOnly', 'criticalOperators', 'coreCovenants']),
    coverOps: lineup.coverOps,
    stages: lineup.stages.map(s => ({
      ...pick(s, ['id', 'name', 'startRound', 'endRound', 'recommendedLevel', 'stageNote', 'gearNote']),
      units: s.units.map(u => pick(u, ['opId', 'tier', 'skill', 'module', 'elite', 'isCore', 'equips', 'note'])),
    })),
    prepZone: lineup.prepZone,
    rounds: lineup.rounds.map(r => pick(r, ['round', 'level', 'instruction', 'isManual'])),
    mapPositions,
  };
}

function shareCodeResponse(code, deduplicated) {
  return json({ ok: true, code, shortCode: 'PRTS#' + code, deduplicated }, deduplicated ? 200 : 201);
}

export async function handleCreateShareCode(request, env) {
  const body = await request.json().catch(() => null);
  const lineup = body?.lineup;
  if (!validLineup(lineup)) return json({ error: 'invalid_lineup', message: '阵容数据校验未通过' }, 400);
  const payload = JSON.stringify(sharePayload(lineup));
  const bytes = new TextEncoder().encode(payload);
  if (bytes.length > 32 * 1024) return json({ error: 'payload_too_large', message: '阵容数据过大，请改用离线导出' }, 400);
  const sha = await sha256Hex(bytes);
  const lookup = env.DB.prepare('SELECT code FROM share_codes WHERE sha256 = ?').bind(sha);
  const existing = await lookup.first();
  if (existing) return shareCodeResponse(existing.code, true);

  const now = nowIso();
  const actor = await hashClientIp(request, env);
  const bucket = 'share-code:' + now.slice(0, 13);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => alphabet[b % alphabet.length]).join('');
    // 同一事务检查配额并写入；只有上一条 INSERT 成功才扣一次配额。
    const [insert] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO share_codes (code, sha256, season_id, title, payload_json, created_at, last_accessed_at)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < 30
          AND (SELECT COUNT(*) FROM share_codes) < 200000
        ON CONFLICT DO NOTHING`).bind(code, sha, lineup.seasonId, lineup.title, payload, now, now, actor, bucket),
      env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count) SELECT ?, ?, 1 WHERE changes() = 1
        ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`).bind(actor, bucket),
    ]);
    if (insert.meta.changes === 1) return shareCodeResponse(code, false);
    const winner = await lookup.first();
    if (winner) return shareCodeResponse(winner.code, true);
    if (await getRateCount(env, actor, bucket) >= 30) return json({ error: 'share_code_rate_limited', message: '本小时创建短码次数已达上限' }, 429);
    const total = await env.DB.prepare('SELECT COUNT(*) AS count FROM share_codes').first();
    if (total.count >= 200000) return json({ error: 'share_code_capacity', message: '短码数量已达上限，请改用离线导出' }, 503);
  }
  return json({ error: 'share_code_unavailable', message: '短码暂时无法生成，请稍后重试' }, 503);
}

export async function handleGetShareCode(request, env, code) {
  const key = code.toUpperCase();
  if (!/^[A-Z0-9]{6,16}$/.test(key)) return json({ error: 'invalid_share_code', message: '阵容短分享码格式无效' }, 400);
  const row = await env.DB.prepare('SELECT code, season_id, title, payload_json, created_at FROM share_codes WHERE code = ?').bind(key).first();
  if (!row) return json({ error: 'share_code_not_found', message: '未找到对应的阵容短分享码' }, 404);
  return json({
    ok: true, code: row.code, shortCode: 'PRTS#' + row.code, seasonId: row.season_id,
    title: row.title, lineup: JSON.parse(row.payload_json), createdAt: row.created_at,
  }, 200, { 'Cache-Control': 'public, max-age=3600' });
}

function compCoreFingerprint(lineup) {
  const payload = sharePayload(lineup);
  return JSON.stringify({
    strategist: payload.strategist,
    strategistNote: payload.strategistNote,
    summary: { build: payload.summary.build, tempo: payload.summary.tempo, gear: payload.summary.gear },
    stages: payload.stages,
    prepZone: payload.prepZone,
    rounds: payload.rounds,
    mapPositions: payload.mapPositions,
  });
}

const DEFAULT_TEMPLATE_ID = 'ursus-gravel-machine';
const DEFAULT_TEMPLATE_TITLE = '默认模板';
const PUBLISH_WINDOW_MS = 5 * 60 * 60 * 1000;

async function checkCreateCompLimit(env, userId, nowMs, max5h, actor, day, maxDaily) {
  const windowStart = new Date(nowMs - PUBLISH_WINDOW_MS).toISOString();
  const windowRow = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt, MIN(created_at) AS oldest FROM comps WHERE author_id = ? AND source_kind = 'plaza' AND created_at >= ?`,
  ).bind(userId, windowStart).first();
  if (Number(windowRow?.cnt || 0) >= max5h) {
    const oldestMs = windowRow?.oldest ? Date.parse(windowRow.oldest) : nowMs;
    const retryAfterSeconds = Math.max(60, Math.ceil((oldestMs + PUBLISH_WINDOW_MS - nowMs) / 1000));
    const remainMin = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return json({
      error: 'publish_rate_limited',
      message: `每 5 小时最多发布 ${max5h} 套新阵容，请约 ${remainMin} 分钟后再试（更新已有阵容不计入额度）`,
      retryAfterSeconds,
    }, 429);
  }
  if (await getRateCount(env, actor, day) >= maxDaily) {
    return json({ error: 'upload_daily_limit', message: `每日最多发布 ${maxDaily} 套阵容` }, 429);
  }
  return null;
}

export async function handleCreateComp(request, env, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录后再发布阵容' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);

  const parsed = await readJsonBody(request, MAX_COMP_JSON_BYTES + 4096);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const candidate = parsed.data?.lineup ?? parsed.data;
  if (!validLineup(candidate)) {
    return json({ error: 'invalid_lineup', message: '阵容数据格式校验未通过' }, 400);
  }
  if (candidate.title.trim() === DEFAULT_TEMPLATE_TITLE) {
    return json({ error: 'template_title_not_allowed', message: '请先修改「默认模板」标题后再发布到社区广场' }, 400);
  }

  const candidateCore = compCoreFingerprint(candidate);
  const builtinTpl = await env.DB.prepare(
    `SELECT comp_json FROM comps WHERE id = ? AND source_kind = 'builtin' AND status != 'deleted' LIMIT 1`,
  ).bind(DEFAULT_TEMPLATE_ID).first();
  if (builtinTpl?.comp_json) {
    try {
      const tplLineup = JSON.parse(builtinTpl.comp_json);
      if (validLineup(tplLineup) && compCoreFingerprint(tplLineup) === candidateCore) {
        return json({ error: 'unmodified_template', message: '当前阵容与官方「默认模板」内容完全一致，请先调整为原创内容后再发布' }, 400);
      }
    } catch { /* ignore malformed legacy json */ }
  }

  const ownComps = await env.DB.prepare(
    `SELECT id, comp_json FROM comps WHERE author_id = ? AND source_kind = 'plaza' AND status != 'deleted' ORDER BY updated_at DESC LIMIT 60`,
  ).bind(user.id).all();
  for (const row of ownComps.results || []) {
    try {
      const prev = JSON.parse(row.comp_json);
      if (validLineup(prev) && compCoreFingerprint(prev) === candidateCore) {
        return json({ error: 'duplicate_comp', message: '你已发布过内容完全相同的阵容，请从本地载入原阵容并点击「更新线上」' }, 409);
      }
    } catch { /* ignore */ }
  }

  const isAdmin = isSuperAdminUser(user, env);
  const nowMs = Date.now();
  const windowStart = new Date(nowMs - PUBLISH_WINDOW_MS).toISOString();
  const max5h = Number(env.MAX_5H_UPLOADS || 5);
  const day = utcDay(nowMs);
  const actor = `comp:${user.id}`;
  const maxDaily = Number(env.MAX_DAILY_UPLOADS || 10);

  if (!isAdmin) {
    const limitResp = await checkCreateCompLimit(env, user.id, nowMs, max5h, actor, day, maxDaily);
    if (limitResp) return limitResp;
  }

  const compId = `plaza-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const now = nowIso(nowMs);
  const prep = prepareNormalizedLineup(candidate, {
    compId,
    authorId: user.id,
    authorNickname: user.nickname,
    sourceKind: 'plaza',
    now,
  });
  if (!prep.ok) return json({ error: prep.error, message: prep.message }, prep.status);

  if (isAdmin) {
    await env.DB.prepare(
      `INSERT INTO comps (id, author_id, author_nickname, source_kind, season_id, title, difficulty, strategist, comp_json, custom_image_key, status, created_at, updated_at)
       VALUES (?, ?, ?, 'plaza', ?, ?, ?, ?, ?, ?, 'visible', ?, ?)`,
    ).bind(
      compId, user.id, user.nickname, prep.storedLineup.seasonId, prep.storedLineup.title,
      prep.storedLineup.category, prep.storedLineup.strategist, JSON.stringify(prep.storedLineup),
      prep.mediaKey, now, now,
    ).run();
  } else {
    const [insertResult] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO comps (id, author_id, author_nickname, source_kind, season_id, title, difficulty, strategist, comp_json, custom_image_key, status, created_at, updated_at)
         SELECT ?, ?, ?, 'plaza', ?, ?, ?, ?, ?, ?, 'visible', ?, ?
         WHERE (SELECT COUNT(*) FROM comps WHERE author_id = ? AND source_kind = 'plaza' AND created_at >= ?) < ?
           AND COALESCE((SELECT count FROM rate_limits WHERE actor_id = ? AND bucket = ?), 0) < ?`,
      ).bind(
        compId, user.id, user.nickname, prep.storedLineup.seasonId, prep.storedLineup.title,
        prep.storedLineup.category, prep.storedLineup.strategist, JSON.stringify(prep.storedLineup),
        prep.mediaKey, now, now,
        user.id, windowStart, max5h, actor, day, maxDaily,
      ),
      env.DB.prepare(
        `INSERT INTO rate_limits (actor_id, bucket, count) SELECT ?, ?, 1 WHERE changes() = 1
         ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`,
      ).bind(actor, day),
    ]);
    if (affectedChanges(insertResult) !== 1) {
      return (await checkCreateCompLimit(env, user.id, Date.now(), max5h, actor, day, maxDaily))
        || json({
          error: 'publish_rate_limited',
          message: `每 5 小时最多发布 ${max5h} 套新阵容，请稍后再试（更新已有阵容不计入额度）`,
          retryAfterSeconds: 60,
        }, 429);
    }
  }
  await invalidateSyncCache(request, ctx, [prep.storedLineup.seasonId]);

  return json({ ok: true, item: formatCompRow({
    id: compId, author_id: user.id, author_nickname: user.nickname, source_kind: 'plaza',
    season_id: prep.storedLineup.seasonId, title: prep.storedLineup.title, difficulty: prep.storedLineup.category,
    strategist: prep.storedLineup.strategist, comp_json: JSON.stringify(prep.storedLineup),
    like_count: 0, comment_count: 0, favorite_count: 0, warning_flag: 0, created_at: now, updated_at: now,
  }) }, 201);
}

export async function handleUpdateComp(request, env, compId, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);

  const existing = await env.DB.prepare('SELECT * FROM comps WHERE id = ?').bind(compId).first();
  if (!existing || existing.status === 'deleted') {
    return json({ error: 'comp_not_found', message: '阵容不存在或已被删除' }, 404);
  }
  if (existing.author_id !== user.id) {
    return json({ error: 'forbidden', message: '仅原作发布者可编辑覆盖此阵容' }, 403);
  }

  const parsed = await readJsonBody(request, MAX_COMP_JSON_BYTES + 4096);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const candidate = parsed.data?.lineup ?? parsed.data;
  if (!validLineup(candidate)) {
    return json({ error: 'invalid_lineup', message: '阵容数据格式校验未通过' }, 400);
  }
  if (candidate.title.trim() === DEFAULT_TEMPLATE_TITLE) {
    return json({ error: 'template_title_not_allowed', message: '请先修改「默认模板」标题后再更新线上版本' }, 400);
  }

  const now = nowIso();
  const prep = prepareNormalizedLineup(candidate, {
    compId,
    authorId: user.id,
    authorNickname: user.nickname,
    sourceKind: 'plaza',
    now,
    existingMeta: {
      likeCount: Number(existing.like_count || 0),
      commentCount: Number(existing.comment_count || 0),
      favoriteCount: Number(existing.favorite_count || 0),
    },
  });
  if (!prep.ok) return json({ error: prep.error, message: prep.message }, prep.status);

  const updateRes = await env.DB.prepare(
    `UPDATE comps SET author_nickname = ?, season_id = ?, title = ?, difficulty = ?, strategist = ?, comp_json = ?, custom_image_key = ?, updated_at = ? WHERE id = ? AND status != 'deleted'`,
  ).bind(
    user.nickname, prep.storedLineup.seasonId, prep.storedLineup.title, prep.storedLineup.category,
    prep.storedLineup.strategist, JSON.stringify(prep.storedLineup), prep.mediaKey, now, compId,
  ).run();
  if (affectedChanges(updateRes) === 0) {
    return json({ error: 'comp_not_found', message: '阵容不存在或已被删除' }, 404);
  }

  if (existing.custom_image_key && existing.custom_image_key !== prep.mediaKey) {
    await cleanupOrphanMedia(env, existing.custom_image_key);
  }
  await invalidateSyncCache(request, ctx, [existing.season_id, prep.storedLineup.seasonId]);
  const updated = await env.DB.prepare('SELECT * FROM comps WHERE id = ?').bind(compId).first();
  if (!updated || updated.status === 'deleted') {
    return json({ error: 'comp_not_found', message: '阵容不存在或已被删除' }, 404);
  }
  return json({ ok: true, item: formatCompRow(updated) });
}

export async function handleDeleteComp(request, env, compId, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const existing = await env.DB.prepare('SELECT id, author_id, source_kind, season_id, custom_image_key, status FROM comps WHERE id = ?').bind(compId).first();
  if (!existing || existing.status === 'deleted') {
    return json({ error: 'comp_not_found', message: '阵容不存在或已被删除' }, 404);
  }
  if (existing.source_kind === 'builtin') {
    return json({ error: 'forbidden', message: '官方内置阵容不可直接下架' }, 403);
  }
  if (existing.author_id !== user.id && !isSuperAdminUser(user, env)) {
    return json({ error: 'forbidden', message: '无权删除他人发布的阵容' }, 403);
  }
  await env.DB.prepare(`UPDATE comps SET status = 'deleted', updated_at = ? WHERE id = ?`).bind(nowIso(), compId).run();
  if (existing.custom_image_key) {
    await cleanupOrphanMedia(env, existing.custom_image_key);
  }
  await invalidateSyncCache(request, ctx, [existing.season_id]);
  return json({ ok: true, id: compId });
}

export async function handleVoteComp(request, env, compId, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const parsed = await readJsonBody(request, 2048);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const kind = parsed.data?.kind;
  if (!['upvote', 'favorite', 'report'].includes(kind)) {
    return json({ error: 'invalid_vote_kind', message: '无效的操作类型' }, 400);
  }
  if (parsed.data?.active !== undefined && typeof parsed.data.active !== 'boolean') {
    return json({ error: 'invalid_vote_active', message: '无效的目标状态参数' }, 400);
  }
  const desiredActive = typeof parsed.data?.active === 'boolean' ? parsed.data.active : null;

  const comp = await env.DB.prepare(`SELECT id, season_id, status FROM comps WHERE id = ?`).bind(compId).first();
  if (!comp || comp.status !== 'visible') {
    return json({ error: 'comp_not_found', message: '阵容不存在或已下架' }, 404);
  }

  try {
    if (kind === 'report') {
      await env.DB.prepare('INSERT OR IGNORE INTO comp_votes (comp_id, voter_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .bind(compId, user.id, 'report', nowIso()).run();
    } else if (desiredActive === true) {
      await env.DB.prepare('INSERT OR IGNORE INTO comp_votes (comp_id, voter_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .bind(compId, user.id, kind, nowIso()).run();
    } else if (desiredActive === false) {
      await env.DB.prepare('DELETE FROM comp_votes WHERE comp_id = ? AND voter_id = ? AND kind = ?')
        .bind(compId, user.id, kind).run();
    } else {
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO comp_votes (comp_id, voter_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .bind(compId, user.id, kind, nowIso()).run();
      if (affectedChanges(ins) !== 1) {
        await env.DB.prepare('DELETE FROM comp_votes WHERE comp_id = ? AND voter_id = ? AND kind = ?')
          .bind(compId, user.id, kind).run();
      }
    }
  } catch (err) {
    if (/FOREIGN KEY constraint failed/i.test(String(err?.message || err))) {
      return json({ error: 'not_found', message: '阵容不存在或已删除' }, 404);
    }
    throw err;
  }

  const warnThresh = Number(env.WARN_REPORT_THRESHOLD || 3);
  const hideThresh = Number(env.HIDE_REPORT_THRESHOLD || 10);
  const updateRes = await env.DB.prepare(
    `UPDATE comps SET
      like_count = (SELECT COUNT(*) FROM comp_votes WHERE comp_id = ? AND kind = 'upvote'),
      favorite_count = (SELECT COUNT(*) FROM comp_votes WHERE comp_id = ? AND kind = 'favorite'),
      report_count = (SELECT COUNT(*) FROM comp_votes WHERE comp_id = ? AND kind = 'report'),
      warning_flag = CASE WHEN (SELECT COUNT(*) FROM comp_votes WHERE comp_id = ? AND kind = 'report') >= ? THEN 1 ELSE 0 END,
      status = CASE WHEN (SELECT COUNT(*) FROM comp_votes WHERE comp_id = ? AND kind = 'report') >= ? THEN 'hidden' ELSE 'visible' END,
      updated_at = ?
     WHERE id = ? AND status = 'visible'`,
  ).bind(compId, compId, compId, compId, warnThresh, compId, hideThresh, nowIso(), compId).run();

  if (affectedChanges(updateRes) === 0) {
    return json({ error: 'not_found', message: '阵容不存在或已删除' }, 404);
  }

  const updatedComp = await env.DB.prepare('SELECT like_count, favorite_count, status FROM comps WHERE id = ?')
    .bind(compId).first();
  if (!updatedComp || updatedComp.status === 'deleted') {
    return json({ error: 'not_found', message: '阵容不存在或已删除' }, 404);
  }
  const activeRow = await env.DB.prepare('SELECT 1 FROM comp_votes WHERE comp_id = ? AND voter_id = ? AND kind = ?')
    .bind(compId, user.id, kind).first();
  await invalidateSyncCache(request, ctx, [comp.season_id]);

  return json({
    ok: true,
    kind,
    active: Boolean(activeRow),
    likeCount: Number(updatedComp.like_count || 0),
    favoriteCount: Number(updatedComp.favorite_count || 0),
    status: updatedComp.status,
  });
}

export async function handleListComments(request, env, compId, url) {
  const PUBLIC_GUEST_COMMENTS_CACHE_CONTROL = 'public, max-age=60, s-maxage=120, stale-while-revalidate=300';
  const hasAuthHeader = Boolean((request.headers.get('Authorization') || '').trim());
  const isExplicitGuest = url.searchParams.get('guest') === '1';
  const viewer = !hasAuthHeader && isExplicitGuest ? null : await resolveSessionUser(request, env);
  const rowsRes = await env.DB.prepare(
    `SELECT id, comp_id, author_id, author_nickname, parent_id, reply_to_nickname, content, like_count, status, created_at
     FROM comp_comments WHERE comp_id = ? AND status IN ('visible', 'deleted')
     ORDER BY like_count DESC, created_at DESC`,
  ).bind(compId).all();

  const viewerLikes = new Set();
  if (viewer) {
    const vRes = await env.DB.prepare(
      `SELECT cv.comment_id FROM comment_votes cv
       JOIN comp_comments cc ON cc.id = cv.comment_id
       WHERE cc.comp_id = ? AND cv.voter_id = ? AND cv.kind = 'upvote'`,
    ).bind(compId, viewer.id).all();
    for (const vr of vRes?.results ?? []) viewerLikes.add(vr.comment_id);
  }

  const items = (rowsRes?.results ?? []).map(r => ({
    id: r.id,
    compId: r.comp_id,
    authorId: r.status === 'deleted' ? null : r.author_id,
    authorNickname: r.status === 'deleted' ? '' : r.author_nickname,
    parentId: r.parent_id ?? null,
    replyToNickname: r.reply_to_nickname ?? null,
    content: r.status === 'deleted' ? '该评论已由作者删除' : r.content,
    likeCount: Number(r.like_count || 0),
    status: r.status,
    isDeleted: r.status === 'deleted',
    isMine: Boolean(viewer && r.status !== 'deleted' && r.author_id === viewer.id),
    viewerLiked: viewerLikes.has(r.id),
    createdAt: r.created_at,
  }));
  return !hasAuthHeader && isExplicitGuest
    ? json({ ok: true, items }, 200, {
      'Cache-Control': PUBLIC_GUEST_COMMENTS_CACHE_CONTROL,
      Vary: 'Authorization',
    })
    : privateJson({ ok: true, items });
}

export async function handleCreateComment(request, env, compId, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录后再发表评论' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const isAdmin = isSuperAdminUser(user, env);

  const comp = await env.DB.prepare(`SELECT id, season_id, status FROM comps WHERE id = ?`).bind(compId).first();
  if (!comp || comp.status !== 'visible') {
    return json({ error: 'comp_not_found', message: '阵容不存在或已下架' }, 404);
  }

  const nowMs = Date.now();
  if (!isAdmin && user.last_comment_at) {
    const elapsed = nowMs - Date.parse(user.last_comment_at);
    if (elapsed >= 0 && elapsed < COMMENT_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((COMMENT_COOLDOWN_MS - elapsed) / 1000);
      return json({
        error: 'comment_cooldown',
        retryAfterSeconds,
        message: `评论与回复统一每 30 分钟一次，还需等待 ${Math.ceil(retryAfterSeconds / 60)} 分钟`,
      }, 429);
    }
  }

  const parsed = await readJsonBody(request, 8192);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const contentCheck = validateCleanText(parsed.data?.content, { minLen: 2, maxLen: 400, field: '评论内容' });
  if (!contentCheck.ok) {
    return json({ error: 'invalid_comment', message: contentCheck.error }, 400);
  }

  const targetParentId = parsed.data?.parentId ? String(parsed.data.parentId) : null;
  let effectiveParentId = null;
  let replyToNickname = null;
  if (targetParentId) {
    const parent = await env.DB.prepare(
      'SELECT id, comp_id, parent_id, author_nickname, status FROM comp_comments WHERE id = ?',
    ).bind(targetParentId).first();
    if (!parent || parent.comp_id !== compId || parent.status !== 'visible') {
      return json({ error: 'parent_comment_not_found', message: '回复的目标评论不存在或已删除' }, 404);
    }
    effectiveParentId = parent.parent_id || parent.id;
    replyToNickname = parent.author_nickname;
  }

  const commentId = `c_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const now = nowIso(nowMs);
  if (isAdmin) {
    const ins = await env.DB.prepare(
      `INSERT INTO comp_comments (id, comp_id, author_id, author_nickname, parent_id, reply_to_nickname, content, like_count, report_count, status, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 0, 0, 'visible', ?
       WHERE EXISTS (SELECT 1 FROM comps WHERE id = ? AND status = 'visible')
         AND (? IS NULL OR EXISTS (SELECT 1 FROM comp_comments WHERE id = ? AND comp_id = ? AND status = 'visible'))`,
    ).bind(
      commentId, compId, user.id, user.nickname, effectiveParentId, replyToNickname, contentCheck.value, now,
      compId, targetParentId, targetParentId, compId,
    ).run();
    if (affectedChanges(ins) !== 1) {
      const latestComp = await env.DB.prepare('SELECT status FROM comps WHERE id = ?').bind(compId).first();
      if (!latestComp || latestComp.status !== 'visible') {
        return json({ error: 'comp_not_found', message: '阵容不存在或已下架' }, 404);
      }
      return json({ error: 'parent_comment_not_found', message: '回复的目标评论不存在或已删除' }, 404);
    }
  } else {
    const cutoffIso = nowIso(nowMs - COMMENT_COOLDOWN_MS);
    const [, insertResult] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE users SET last_comment_at = ?
         WHERE id = ?
           AND (last_comment_at IS NULL OR last_comment_at <= ?)
           AND EXISTS (SELECT 1 FROM comps WHERE id = ? AND status = 'visible')
           AND (? IS NULL OR EXISTS (SELECT 1 FROM comp_comments WHERE id = ? AND comp_id = ? AND status = 'visible'))`,
      ).bind(now, user.id, cutoffIso, compId, targetParentId, targetParentId, compId),
      env.DB.prepare(
        `INSERT INTO comp_comments (id, comp_id, author_id, author_nickname, parent_id, reply_to_nickname, content, like_count, report_count, status, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 0, 0, 'visible', ?
         WHERE changes() = 1`,
      ).bind(commentId, compId, user.id, user.nickname, effectiveParentId, replyToNickname, contentCheck.value, now),
    ]);
    if (affectedChanges(insertResult) !== 1) {
      const latestComp = await env.DB.prepare('SELECT status FROM comps WHERE id = ?').bind(compId).first();
      if (!latestComp || latestComp.status !== 'visible') {
        return json({ error: 'comp_not_found', message: '阵容不存在或已下架' }, 404);
      }
      if (targetParentId) {
        const latestParent = await env.DB.prepare('SELECT comp_id, status FROM comp_comments WHERE id = ?').bind(targetParentId).first();
        if (!latestParent || latestParent.comp_id !== compId || latestParent.status !== 'visible') {
          return json({ error: 'parent_comment_not_found', message: '回复的目标评论不存在或已删除' }, 404);
        }
      }
      const freshUser = await env.DB.prepare('SELECT last_comment_at FROM users WHERE id = ?').bind(user.id).first();
      const elapsed = freshUser?.last_comment_at ? Math.max(0, Date.now() - Date.parse(freshUser.last_comment_at)) : 0;
      const retryAfterSeconds = Math.max(1, Math.ceil((COMMENT_COOLDOWN_MS - elapsed) / 1000));
      return json({
        error: 'comment_cooldown',
        retryAfterSeconds,
        message: `评论与回复统一每 30 分钟一次，还需等待 ${Math.ceil(retryAfterSeconds / 60)} 分钟`,
      }, 429);
    }
  }

  const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comp_comments WHERE comp_id = ? AND status = 'visible'`)
    .bind(compId).first();
  await env.DB.prepare('UPDATE comps SET comment_count = ?, updated_at = ? WHERE id = ?')
    .bind(Number(cntRow?.cnt || 0), now, compId).run();
  await invalidateSyncCache(request, ctx, [comp.season_id]);

  return json({
    ok: true,
    item: {
      id: commentId,
      compId,
      authorId: user.id,
      authorNickname: user.nickname,
      parentId: effectiveParentId,
      replyToNickname,
      content: contentCheck.value,
      likeCount: 0,
      status: 'visible',
      isDeleted: false,
      isMine: true,
      viewerLiked: false,
      createdAt: now,
    },
  }, 201);
}

export async function handleDeleteComment(request, env, commentId, ctx = null) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  const existing = await env.DB.prepare('SELECT id, comp_id, author_id, status FROM comp_comments WHERE id = ?')
    .bind(commentId).first();
  if (!existing || existing.status === 'deleted') {
    return json({ error: 'comment_not_found', message: '评论不存在或已删除' }, 404);
  }
  if (existing.author_id !== user.id && !isSuperAdminUser(user, env)) {
    return json({ error: 'forbidden', message: '仅本人或管理员可删除该评论' }, 403);
  }

  const childRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comp_comments WHERE parent_id = ? AND status = 'visible'`)
    .bind(commentId).first();
  const hasVisibleReplies = Number(childRow?.cnt || 0) > 0;
  const now = nowIso();

  if (hasVisibleReplies) {
    await env.DB.prepare(`UPDATE comp_comments SET status = 'deleted', content = '' WHERE id = ?`).bind(commentId).run();
  } else {
    await env.DB.prepare('DELETE FROM comp_comments WHERE id = ?').bind(commentId).run();
  }

  const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comp_comments WHERE comp_id = ? AND status = 'visible'`)
    .bind(existing.comp_id).first();
  await env.DB.prepare('UPDATE comps SET comment_count = ?, updated_at = ? WHERE id = ?')
    .bind(Number(cntRow?.cnt || 0), now, existing.comp_id).run();
  const compRow = await env.DB.prepare('SELECT season_id FROM comps WHERE id = ?').bind(existing.comp_id).first();
  await invalidateSyncCache(request, ctx, compRow?.season_id ? [compRow.season_id] : []);

  return json({ ok: true, id: commentId, softDeleted: hasVisibleReplies });
}

export async function handleVoteComment(request, env, commentId) {
  const user = await resolveSessionUser(request, env);
  if (!user) return json({ error: 'unauthorized', message: '请先登录社区账号' }, 401);
  if (user.status === 'banned') return json({ error: 'user_banned', message: '账号已被封禁' }, 403);
  const parsed = await readJsonBody(request, 2048);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const kind = parsed.data?.kind;
  if (kind !== 'upvote' && kind !== 'report') {
    return json({ error: 'invalid_vote_kind', message: '无效的操作类型' }, 400);
  }

  const existingComment = await env.DB.prepare('SELECT id, comp_id, status FROM comp_comments WHERE id = ?').bind(commentId).first();
  if (!existingComment || existingComment.status !== 'visible') {
    return json({ error: 'comment_not_found', message: '评论不存在或已删除' }, 404);
  }

  try {
    if (kind === 'report') {
      await env.DB.prepare('INSERT OR IGNORE INTO comment_votes (comment_id, voter_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .bind(commentId, user.id, 'report', nowIso()).run();
    } else {
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO comment_votes (comment_id, voter_id, kind, created_at) VALUES (?, ?, ?, ?)')
        .bind(commentId, user.id, 'upvote', nowIso()).run();
      if (affectedChanges(ins) !== 1) {
        await env.DB.prepare('DELETE FROM comment_votes WHERE comment_id = ? AND voter_id = ? AND kind = ?')
          .bind(commentId, user.id, 'upvote').run();
      }
    }
  } catch (err) {
    if (/FOREIGN KEY constraint failed/i.test(String(err?.message || err))) {
      return json({ error: 'comment_not_found', message: '评论不存在或已删除' }, 404);
    }
    throw err;
  }

  const hideThresh = Number(env.HIDE_REPORT_THRESHOLD || 10);
  const updateRes = await env.DB.prepare(
    `UPDATE comp_comments SET
      like_count = (SELECT COUNT(*) FROM comment_votes WHERE comment_id = ? AND kind = 'upvote'),
      report_count = (SELECT COUNT(*) FROM comment_votes WHERE comment_id = ? AND kind = 'report'),
      status = CASE WHEN (SELECT COUNT(*) FROM comment_votes WHERE comment_id = ? AND kind = 'report') >= ? THEN 'hidden' ELSE 'visible' END
     WHERE id = ? AND status = 'visible'`,
  ).bind(commentId, commentId, commentId, hideThresh, commentId).run();

  if (affectedChanges(updateRes) === 0) {
    return json({ error: 'comment_not_found', message: '评论不存在或已删除' }, 404);
  }

  const updatedComment = await env.DB.prepare('SELECT like_count, status FROM comp_comments WHERE id = ?')
    .bind(commentId).first();
  if (!updatedComment || updatedComment.status === 'deleted') {
    return json({ error: 'comment_not_found', message: '评论不存在或已删除' }, 404);
  }
  const activeRow = await env.DB.prepare('SELECT 1 FROM comment_votes WHERE comment_id = ? AND voter_id = ? AND kind = ?')
    .bind(commentId, user.id, kind).first();

  return json({
    ok: true,
    kind,
    active: Boolean(activeRow),
    likeCount: Number(updatedComment.like_count || 0),
    status: updatedComment.status,
  });
}

export async function handleAdminSeedComps(request, env, ctx = null) {
  const parsed = await readJsonBody(request, 2 * 1024 * 1024);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, parsed.status);
  const items = parsed.data?.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    return json({ error: 'invalid_seed_items', message: 'items 必须为 1–100 条有效阵容' }, 400);
  }
  const now = nowIso();
  let count = 0;
  for (const item of items) {
    if (!validLineup(item)) {
      return json({ error: 'invalid_lineup', message: `阵容校验失败：${item?.id ?? 'unknown'}` }, 400);
    }
    const existing = await env.DB.prepare('SELECT like_count, comment_count, favorite_count FROM comps WHERE id = ?')
      .bind(item.id).first();
    const prep = prepareNormalizedLineup(item, {
      compId: item.id,
      authorId: null,
      authorNickname: 'PRTS 官方预设',
      sourceKind: 'builtin',
      now,
      existingMeta: existing ? {
        likeCount: Number(existing.like_count || 0),
        commentCount: Number(existing.comment_count || 0),
        favoriteCount: Number(existing.favorite_count || 0),
      } : undefined,
    });
    if (!prep.ok) return json({ error: prep.error, message: prep.message }, prep.status);
    await env.DB.prepare(
      `INSERT INTO comps (id, author_id, author_nickname, source_kind, season_id, title, difficulty, strategist, comp_json, custom_image_key, status, created_at, updated_at)
       VALUES (?, NULL, 'PRTS 官方预设', 'builtin', ?, ?, ?, ?, ?, ?, 'visible', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         season_id = excluded.season_id,
         title = excluded.title,
         difficulty = excluded.difficulty,
         strategist = excluded.strategist,
         comp_json = excluded.comp_json,
         custom_image_key = excluded.custom_image_key,
         status = 'visible',
         updated_at = excluded.updated_at`,
    ).bind(
      item.id, prep.storedLineup.seasonId, prep.storedLineup.title, prep.storedLineup.category,
      prep.storedLineup.strategist, JSON.stringify(prep.storedLineup), prep.mediaKey, now, now,
    ).run();
    count++;
  }
  await invalidateSyncCache(request, ctx, items.map(i => i?.seasonId));
  return json({ ok: true, count });
}

export async function handleAdminDeleteComp(env, compId, request = null, ctx = null) {
  const existing = await env.DB.prepare('SELECT id, season_id, custom_image_key FROM comps WHERE id = ?').bind(compId).first();
  if (!existing) return json({ error: 'comp_not_found' }, 404);
  await env.DB.prepare(`UPDATE comps SET status = 'deleted', updated_at = ? WHERE id = ?`).bind(nowIso(), compId).run();
  if (existing.custom_image_key) await cleanupOrphanMedia(env, existing.custom_image_key);
  await invalidateSyncCache(request, ctx, [existing.season_id]);
  return json({ ok: true, id: compId });
}

export async function handleAdminDeleteComment(env, commentId, request = null, ctx = null) {
  const existing = await env.DB.prepare('SELECT id, comp_id FROM comp_comments WHERE id = ?').bind(commentId).first();
  if (!existing) return json({ error: 'comment_not_found' }, 404);
  await env.DB.prepare(`UPDATE comp_comments SET status = 'hidden', content = '' WHERE id = ?`).bind(commentId).run();
  const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM comp_comments WHERE comp_id = ? AND status = 'visible'`)
    .bind(existing.comp_id).first();
  await env.DB.prepare('UPDATE comps SET comment_count = ?, updated_at = ? WHERE id = ?')
    .bind(Number(cntRow?.cnt || 0), nowIso(), existing.comp_id).run();
  const compRow = await env.DB.prepare('SELECT season_id FROM comps WHERE id = ?').bind(existing.comp_id).first();
  await invalidateSyncCache(request, ctx, compRow?.season_id ? [compRow.season_id] : []);
  return json({ ok: true, id: commentId });
}

export async function handleAdminBanUser(env, userId) {
  const existing = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first();
  if (!existing) return json({ error: 'user_not_found' }, 404);
  await env.DB.prepare(`UPDATE users SET status = 'banned' WHERE id = ?`).bind(userId).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  return json({ ok: true, id: userId, status: 'banned' });
}
