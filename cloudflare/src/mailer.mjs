function percentEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function signAliyunRpc(params, accessKeySecret, method = 'POST') {
  const keys = Object.keys(params).sort();
  const canonicalQuery = keys.map(k => `${percentEncode(k)}=${percentEncode(params[k])}`).join('&');
  const stringToSign = `${method.toUpperCase()}&${percentEncode('/')}&${percentEncode(canonicalQuery)}`;
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`${accessKeySecret}&`),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(stringToSign));
  const sigBytes = new Uint8Array(sigBuf);
  let binary = '';
  for (let i = 0; i < sigBytes.length; i++) binary += String.fromCharCode(sigBytes[i]);
  return btoa(binary);
}

export async function buildAliyunDirectMailRequest({
  accessKeyId,
  accessKeySecret,
  accountName,
  toAddress,
  subject,
  textBody,
  htmlBody,
  fromAlias = 'PRTS Stronghold',
  timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  signatureNonce = crypto.randomUUID(),
}) {
  const params = {
    AccessKeyId: accessKeyId,
    AccountName: accountName,
    Action: 'SingleSendMail',
    AddressType: '1',
    Format: 'JSON',
    FromAlias: fromAlias,
    ReplyToAddress: 'false',
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: signatureNonce,
    SignatureVersion: '1.0',
    Subject: subject,
    TextBody: textBody,
    Timestamp: timestamp,
    ToAddress: toAddress,
    Version: '2015-11-23',
    ...(htmlBody ? { HtmlBody: htmlBody } : {}),
  };
  const signature = await signAliyunRpc(params, accessKeySecret, 'POST');
  const body = new URLSearchParams({ ...params, Signature: signature }).toString();
  return {
    url: 'https://dm.aliyuncs.com/',
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
  };
}

export function resolveMailProvider(env) {
  if (env.ALIYUN_DM_ACCESS_KEY_ID && env.ALIYUN_DM_ACCESS_KEY_SECRET && env.ALIYUN_DM_ACCOUNT) {
    return 'aliyun';
  }
  if (env.RESEND_API_KEY && env.MAIL_FROM) {
    return 'resend';
  }
  return null;
}

export async function sendVerificationEmail(env, { to, code, purpose }) {
  const provider = resolveMailProvider(env);
  if (!provider) {
    return { ok: false, status: 503, error: 'mail_unavailable', message: '邮件验证码服务尚未配置' };
  }
  const actionLabel = purpose === 'reset' ? '重置密码' : '注册账号';
  const subject = `【PRTS 卫戍协议战术终端】${actionLabel}验证码：${code}`;
  const textBody = `你好，博士：\n\n你正在「PRTS 卫戍协议战术终端 · 阵容广场」${actionLabel}，本次 6 位验证码为：${code}\n验证码 10 分钟内有效，请勿泄露给他人。如非本人操作请忽略本邮件。`;
  const htmlBody = `<div style="font-family:sans-serif;background:#0b0c0e;color:#f1f5f9;padding:24px;border:1px solid #273142"><h2 style="color:#ffe600;margin-top:0">PRTS 卫戍协议战术终端</h2><p>你正在阵容广场进行 <strong>${actionLabel}</strong>，本次验证码为：</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#00e5ff;padding:12px 16px;background:#131823;display:inline-block;border:1px solid #155e75">${code}</div><p style="color:#94a3b8;font-size:12px;margin-top:16px">验证码 10 分钟内有效。如非本人操作请忽略。</p></div>`;

  return deliverMail(env, provider, { to, subject, textBody, htmlBody });
}

// 两类邮件共用北京日和累计额度。同一事务预扣，网络超时也不退回。
export async function reserveGlobalEmailQuota(env) {
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const daily = Number(env.MAX_DAILY_EMAILS || 180);
  const total = Number(env.MAX_TOTAL_FREE_EMAILS || 1900);
  const [reservation] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count)
      SELECT '__global_email__', ?, 1 WHERE ? > 0 AND (? <= 0 OR
        COALESCE((SELECT count FROM rate_limits WHERE actor_id = '__global_email_total__' AND bucket = 'all'), 0) < ?)
      ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1 WHERE count < ?`)
      .bind(day, daily, total, total, daily),
    env.DB.prepare(`INSERT INTO rate_limits (actor_id, bucket, count)
      SELECT '__global_email_total__', 'all', 1 WHERE changes() = 1
      ON CONFLICT(actor_id, bucket) DO UPDATE SET count = count + 1`),
  ]);
  if (reservation.meta.changes) return null;
  // 仅在拒绝后区分提示，查询结果不参与放行。
  const row = await env.DB.prepare(`SELECT count FROM rate_limits WHERE actor_id = '__global_email__' AND bucket = ?`)
    .bind(day).first();
  return (row?.count ?? 0) >= daily ? 'daily' : 'total';
}

export async function sendActivityWinEmail(env, { to, activityTitle, prizeName }) {
  const provider = resolveMailProvider(env);
  if (!provider) return { ok: false, status: 503, error: 'mail_unavailable' };
  if (await reserveGlobalEmailQuota(env)) return { ok: false, status: 429, error: 'mail_quota' };

  return deliverMail(env, provider, {
    to,
    subject: '【PRTS 卫戍协议战术终端】活动中奖通知',
    textBody: `你好，博士：\n\n你在「${activityTitle}」中获得了「${prizeName}」。请登录 PRTS，在「活动中心 → 我的奖品」查看并复制奖码。`,
    signal: AbortSignal.timeout(15000),
  });
}

async function deliverMail(env, provider, { to, subject, textBody, htmlBody, signal }) {
  if (provider === 'aliyun') {
    const req = await buildAliyunDirectMailRequest({
      accessKeyId: env.ALIYUN_DM_ACCESS_KEY_ID,
      accessKeySecret: env.ALIYUN_DM_ACCESS_KEY_SECRET,
      accountName: env.ALIYUN_DM_ACCOUNT,
      toAddress: to,
      subject,
      textBody,
      htmlBody,
    });
    let resp;
    try {
      resp = await fetch(req.url, { ...req.init, signal });
    } catch {
      return { ok: false, status: 502, error: 'mail_failed', message: '验证码邮件发送失败，请稍后重试' };
    }
    if (resp.status === 429) {
      return { ok: false, status: 429, error: 'mail_quota', message: '今日验证码邮件额度已达上限，请明天再试' };
    }
    if (!resp.ok) {
      try {
        const body = await resp.json();
        if (['InvalidQuota', 'Throttling', 'Throttling.User', 'Throttling.Api'].includes(body?.Code)) {
          return { ok: false, status: 429, error: 'mail_quota', message: '今日验证码邮件额度已达上限，请明天再试' };
        }
      } catch {}
      return { ok: false, status: 502, error: 'mail_failed', message: '验证码邮件发送失败，请稍后重试' };
    }
    return { ok: true, provider: 'aliyun' };
  }

  let resp;
  try {
    resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.MAIL_FROM,
        to: [to],
        subject,
        text: textBody,
        html: htmlBody,
      }),
    });
  } catch {
    return { ok: false, status: 502, error: 'mail_failed', message: '验证码邮件发送失败，请稍后重试' };
  }
  if (resp.status === 429) {
    return { ok: false, status: 429, error: 'mail_quota', message: '今日验证码邮件额度已达上限，请明天再试' };
  }
  if (!resp.ok) {
    return { ok: false, status: 502, error: 'mail_failed', message: '验证码邮件发送失败，请稍后重试' };
  }
  return { ok: true, provider: 'resend' };
}

export async function verifyTurnstileToken(env, token, remoteIp) {
  if (!env.TURNSTILE_SECRET) return true;
  if (typeof token !== 'string' || !token.trim()) return false;
  try {
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET,
        response: token.trim(),
        ...(remoteIp ? { remoteip: remoteIp } : {}),
      }).toString(),
    });
    if (!resp.ok) return false;
    const data = await resp.json();
    return data?.success === true;
  } catch {
    return false;
  }
}
