import { clonePlainData } from './clonePlainData';
// 青逝痕 Tenkinoko 制作
import { validLineup, type WorkshopLineup } from './lineupSchema';
import { formatPlazaNetworkError } from './networkErrorFormat';
import {
  FALLBACK_API_BASE,
  isLegacyAndroidLocalShell,
  PLAZA_WEB_DEFAULT_ORIGIN,
  PRIMARY_API_BASE,
} from './prtsEndpoints';

const ENV_PLAZA_API_BASE = (
  typeof import.meta !== 'undefined'
    ? (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_PLAZA_API_BASE
    : undefined
)?.trim();

export const PLAZA_API_BASE = (
  ENV_PLAZA_API_BASE || PRIMARY_API_BASE
).replace(/\/+$/, '');

export const PLAZA_WEB_ORIGIN = (
  (typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_PLAZA_WEB_ORIGIN)
  || PLAZA_WEB_DEFAULT_ORIGIN
).replace(/\/+$/, '');

let preferredApiBase: string | null = null;
let preferElectronDirect = false;
let nextPlazaNetReqSeq = 1;

export function resetPreferredPlazaApiBaseForTests(): void {
  preferredApiBase = null;
  preferElectronDirect = false;
}

export function resolvePlazaApiCandidates(baseUrlOverride?: string): string[] {
  if (baseUrlOverride) return [baseUrlOverride.replace(/\/+$/, '')];
  if (ENV_PLAZA_API_BASE) return [ENV_PLAZA_API_BASE.replace(/\/+$/, '')];
  // 兼容已安装的 v3.0.0 安卓底壳：其 WebView CSP 仅放行 ggff.net
  if (isLegacyAndroidLocalShell()) return [FALLBACK_API_BASE];
  const defaults = [PRIMARY_API_BASE, FALLBACK_API_BASE];
  if (preferredApiBase && defaults.includes(preferredApiBase)) {
    return [preferredApiBase, ...defaults.filter(item => item !== preferredApiBase)];
  }
  return defaults;
}

const AUTH_STORAGE_KEY = 'stronghold.plaza.auth.v1';

export interface PlazaUser {
  id: string;
  nickname: string;
  email: string;
  lastCommentAt?: string | null;
  isAdmin?: boolean;
}

export interface PlazaSession {
  token: string;
  expiresAt: string;
  user: PlazaUser;
}

export interface PlazaCompRecord {
  id: string;
  authorId: string | null;
  authorNickname: string;
  sourceKind: 'builtin' | 'plaza';
  seasonId: string;
  title: string;
  difficulty: '新手轮椅' | '进阶公式' | '高难上限';
  strategist: string;
  likeCount: number;
  commentCount: number;
  favoriteCount: number;
  warningFlag: boolean;
  createdAt: string;
  updatedAt: string;
  lineup: WorkshopLineup;
}

export interface PlazaSyncResponse {
  ok: true;
  serverTime: string;
  items: PlazaCompRecord[];
  deletedIds: string[];
  viewerVotes: {
    likedIds: string[];
    favoritedIds: string[];
  };
}

export interface PlazaCommentItem {
  id: string;
  compId: string;
  authorId: string | null;
  authorNickname: string;
  parentId: string | null;
  replyToNickname: string | null;
  content: string;
  likeCount: number;
  status: 'visible' | 'hidden' | 'deleted';
  isDeleted: boolean;
  isMine: boolean;
  viewerLiked: boolean;
  createdAt: string;
}

export class PlazaApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  detail?: string;

  constructor(message: string, status: number, code: string, retryAfterSeconds?: number, detail?: string) {
    super(message);
    this.name = 'PlazaApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.detail = detail;
  }
}

export function loadStoredPlazaSession(): PlazaSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PlazaSession> | null;
    if (
      !parsed
      || typeof parsed !== 'object'
      || typeof parsed.token !== 'string'
      || !parsed.token.trim()
      || !parsed.user
      || typeof parsed.user !== 'object'
      || typeof parsed.user.id !== 'string'
      || !parsed.user.id.trim()
      || typeof parsed.user.nickname !== 'string'
      || !parsed.user.nickname.trim()
    ) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    if (typeof parsed.expiresAt === 'string' && Date.parse(parsed.expiresAt) <= Date.now()) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return {
      token: parsed.token,
      expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : '',
      user: {
        ...parsed.user,
        id: parsed.user.id,
        nickname: parsed.user.nickname,
        email: typeof parsed.user.email === 'string' ? parsed.user.email : '',
      },
    };
  } catch {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // ignore storage cleanup errors
    }
    return null;
  }
}

export function saveStoredPlazaSession(session: PlazaSession | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) localStorage.removeItem(AUTH_STORAGE_KEY);
    else localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore quota errors
  }
}

function parseJsonObjectSafe(rawText: string): {
  error?: string;
  message?: string;
  retryAfterSeconds?: number;
  [key: string]: unknown;
} {
  try {
    const parsed = JSON.parse(rawText);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function parseJsonObjectStrict(rawText: string): Record<string, unknown> {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    throw new PlazaApiError('服务返回空响应，请稍后重试', 502, 'INVALID_JSON_PAYLOAD');
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to throw PlazaApiError below
  }
  throw new PlazaApiError('服务返回数据格式异常（可能被网络拦截），请稍后重试', 502, 'INVALID_JSON_PAYLOAD');
}

interface ElectronPlazaNetResponse {
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  bodyText?: string;
  errorCode?: string;
  errorMessage?: string;
  beforeSend?: boolean;
}

interface ElectronPlazaNetBridge {
  request(payload: {
    url: string;
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    timeoutMs?: number;
    requestId?: string;
    allowRetryOnTimeout?: boolean;
  }): Promise<ElectronPlazaNetResponse>;
  abort?(requestId: string): Promise<boolean>;
}

function getElectronPlazaNet(): ElectronPlazaNetBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { electronAPI?: { plazaNet?: ElectronPlazaNetBridge } }).electronAPI?.plazaNet;
}

async function invokeElectronPlazaNet(
  bridge: ElectronPlazaNetBridge,
  payload: Parameters<ElectronPlazaNetBridge['request']>[0],
  callerSignal?: AbortSignal,
): Promise<ElectronPlazaNetResponse> {
  throwIfCallerAborted(callerSignal);
  const requestId = callerSignal && typeof bridge.abort === 'function'
    ? `pn_${Date.now().toString(36)}_${nextPlazaNetReqSeq++}`
    : undefined;
  const onAbort = () => {
    if (requestId) void bridge.abort?.(requestId).catch(() => {});
  };
  callerSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await bridge.request(requestId ? { ...payload, requestId } : payload);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      errorMessage: extractThrownDetail(err),
      beforeSend: false,
    };
  } finally {
    callerSignal?.removeEventListener('abort', onAbort);
  }
}

function isIdempotentForTimeoutRetry(method: string, path: string): boolean {
  if (method !== 'POST') return true;
  const cleanPath = path.split('?')[0];
  return cleanPath === '/v1/auth/login'
    || cleanPath === '/v1/auth/logout'
    || cleanPath === '/v1/share-codes'
    || cleanPath === '/v1/media'
    || cleanPath === '/v1/tickets/media';
}

function isSafePreConnectFailure(
  detail: string,
  err: unknown,
  elapsedMs: number,
  explicitBeforeSend?: boolean,
): boolean {
  if (typeof explicitBeforeSend === 'boolean') return explicitBeforeSend;
  if (err instanceof Error && err.name === 'TimeoutError') return false;
  if (/ETIMEDOUT|ERR_TIMED_OUT|timed out|aborted due to timeout/i.test(detail)) return false;
  if (/ECONNRESET|EPIPE|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_HTTP2_PROTOCOL_ERROR|socket hang up|UND_ERR_SOCKET|other side closed/i.test(detail)) {
    return false;
  }
  if (/ERR_CONNECTION_REFUSED|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH/i.test(detail)) {
    return true;
  }
  return elapsedMs < 800;
}

function buildTransportPlan(
  bases: string[],
  hasElectronNet: boolean,
): Array<{ base: string; transport: 'fetch' | 'direct' }> {
  if (!hasElectronNet) {
    return bases.map(base => ({ base, transport: 'fetch' as const }));
  }
  if (preferElectronDirect) {
    return [
      ...bases.map(base => ({ base, transport: 'direct' as const })),
      ...bases.map(base => ({ base, transport: 'fetch' as const })),
    ];
  }
  return bases.flatMap(base => [
    { base, transport: 'fetch' as const },
    { base, transport: 'direct' as const },
  ]);
}

function throwIfCallerAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }
}

async function fetchWithAttemptTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<{ ok: boolean; status: number; text: string; retryAfter: string | null }> {
  throwIfCallerAborted(callerSignal);
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const abortPromise = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => {
      reject(controller.signal.reason instanceof Error
        ? controller.signal.reason
        : Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }, { once: true });
  });
  abortPromise.catch(() => {});
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { name: 'TimeoutError' }));
  }, timeoutMs);
  let resp: Response | undefined;
  try {
    resp = await Promise.race([
      fetch(url, { ...init, signal: controller.signal }),
      abortPromise,
    ]);
    const text = typeof resp.text === 'function'
      ? await Promise.race([resp.text(), abortPromise])
      : JSON.stringify(await Promise.race([resp.json(), abortPromise]));
    return { ok: resp.ok, status: resp.status, text, retryAfter: resp.ok ? null : resp.headers.get('Retry-After') };
  } catch (err) {
    void resp?.body?.cancel?.().catch(() => {});
    throwIfCallerAborted(callerSignal);
    if (timedOut) {
      throw Object.assign(new Error(`ETIMEDOUT (${timeoutMs}ms)`), { name: 'TimeoutError' });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

function extractThrownDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return typeof err === 'string' ? err : '';
  const anyErr = err as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown } };
  const code = typeof anyErr.code === 'string' ? anyErr.code : typeof anyErr.cause?.code === 'string' ? anyErr.cause.code : '';
  const message = typeof anyErr.message === 'string' ? anyErr.message : '';
  if (code && message && !message.includes(code)) return `${code}: ${message}`;
  return message || code || (typeof anyErr.name === 'string' ? anyErr.name : '');
}

export async function requestJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    token?: string | null;
    body?: unknown;
    baseUrl?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    credentials?: RequestCredentials;
    singleAttempt?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }
  const totalBudgetMs = options.timeoutMs ?? (path.startsWith('/v1/comps/sync') ? 22_000 : 15_000);
  const perAttemptCapMs = options.timeoutMs
    ? options.timeoutMs
    : (path.startsWith('/v1/comps/sync') ? 10_000 : 7_500);
  const deadline = Date.now() + totalBudgetMs;
  const bases = resolvePlazaApiCandidates(options.baseUrl);
  const electronNet = getElectronPlazaNet();
  const allowRetryAfterTimeout = isIdempotentForTimeoutRetry(method, path);
  const plan = buildTransportPlan(bases, Boolean(electronNet));
  if (options.singleAttempt) plan.length = 1;
  const skippedGatewayBases = new Set<string>();
  let lastNetworkDetail = '';

  const buildHttpError = (status: number, data: { error?: string; message?: string; retryAfterSeconds?: number }, retryAfter?: string | null) => {
    const header = retryAfter?.trim();
    const delay = header && /^\d+$/.test(header) ? Number(header)
      : header ? Math.ceil((Date.parse(header) - Date.now()) / 1000) : NaN;
    return new PlazaApiError(
      data.message || `请求失败（HTTP ${status}）`,
      status,
      data.error || `http_${status}`,
      Number.isFinite(delay) && delay >= 0 ? delay : typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
    );
  };

  for (let i = 0; i < plan.length; i++) {
    const { base, transport } = plan[i];
    if (skippedGatewayBases.has(base)) continue;
    throwIfCallerAborted(options.signal);

    const remainingMs = deadline - Date.now();
    if (i > 0 && remainingMs <= 300) {
      if (!lastNetworkDetail) lastNetworkDetail = `ETIMEDOUT (${totalBudgetMs}ms)`;
      break;
    }
    const slotsLeft = Math.max(1, plan.slice(i).filter(step => !skippedGatewayBases.has(step.base)).length);
    const minAttemptMs = Math.min(2500, totalBudgetMs);
    const attemptTimeoutMs = Math.max(
      1,
      Math.min(Math.max(remainingMs, 1), Math.max(minAttemptMs, Math.min(perAttemptCapMs, Math.ceil(Math.max(remainingMs, 1) / slotsLeft)))),
    );
    const hasAnotherBase = plan.slice(i + 1).some(step => step.base !== base && !skippedGatewayBases.has(step.base));
    const url = `${base}${path}`;
    const attemptStartedAt = Date.now();

    if (transport === 'fetch') {
      try {
        const resp = await fetchWithAttemptTimeout(
          url,
          { method, headers, body: serializedBody, credentials: options.credentials },
          attemptTimeoutMs,
          options.signal,
        );
        if (resp.ok) {
          const data = parseJsonObjectStrict(resp.text);
          if (!options.baseUrl && !ENV_PLAZA_API_BASE) preferredApiBase = base;
          if (electronNet) preferElectronDirect = false;
          return data as T;
        }
        const data = parseJsonObjectSafe(resp.text) as {
          error?: string;
          message?: string;
          retryAfterSeconds?: number;
        };
        if (hasAnotherBase && method === 'GET' && resp.status >= 502 && resp.status <= 504) {
          lastNetworkDetail = `HTTP ${resp.status}`;
          skippedGatewayBases.add(base);
          continue;
        }
        throw buildHttpError(resp.status, data, resp.retryAfter);
      } catch (err) {
        if (err instanceof PlazaApiError) throw err;
        throwIfCallerAborted(options.signal);
        const detail = extractThrownDetail(err);
        if (detail) lastNetworkDetail = detail;
        if (!allowRetryAfterTimeout && !isSafePreConnectFailure(detail, err, Date.now() - attemptStartedAt)) {
          break;
        }
      }
      continue;
    }

    if (electronNet) {
      const direct = await invokeElectronPlazaNet(electronNet, {
        url,
        method,
        headers,
        body: serializedBody,
        timeoutMs: attemptTimeoutMs,
        allowRetryOnTimeout: allowRetryAfterTimeout,
      }, options.signal);
      throwIfCallerAborted(options.signal);
      if (direct.status > 0) {
        if (direct.ok) {
          const data = parseJsonObjectStrict(direct.bodyText || '');
          if (!options.baseUrl && !ENV_PLAZA_API_BASE) preferredApiBase = base;
          preferElectronDirect = true;
          return data as T;
        }
        const data = parseJsonObjectSafe(direct.bodyText || '');
        if (hasAnotherBase && method === 'GET' && direct.status >= 502 && direct.status <= 504) {
          lastNetworkDetail = `HTTP ${direct.status}`;
          skippedGatewayBases.add(base);
          continue;
        }
        throw buildHttpError(direct.status, data, direct.headers?.['retry-after']);
      }
      const directDetail = direct.errorMessage || direct.errorCode || '';
      if (directDetail) lastNetworkDetail = directDetail;
      if (!allowRetryAfterTimeout && !isSafePreConnectFailure(directDetail, null, Date.now() - attemptStartedAt, direct.beforeSend)) {
        break;
      }
    }
  }

  throw new PlazaApiError(
    formatPlazaNetworkError(lastNetworkDetail),
    0,
    'network_error',
    undefined,
    lastNetworkDetail || undefined,
  );
}

type CreatedShareCode = { ok: true; code: string; shortCode: string; deduplicated?: boolean };
type ResolvedShareCode = { ok: true; code: string; shortCode: string; lineup: WorkshopLineup };
const resolvedShareCodes = new Map<string, ResolvedShareCode>();

export async function createCloudShareCode(lineup: WorkshopLineup, timeoutMs = 4500): Promise<CreatedShareCode> {
  const result = await requestJson<CreatedShareCode>('/v1/share-codes', {
    method: 'POST',
    body: { lineup },
    timeoutMs: Math.max(1, timeoutMs),
  });
  if (!result.ok || !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(result.code) || result.shortCode !== 'PRTS#' + result.code) {
    throw new Error('服务器返回的阵容短分享码无效');
  }
  return result;
}

export async function resolveCloudShareCode(code: string, signal?: AbortSignal): Promise<ResolvedShareCode> {
  const key = code.trim().toUpperCase().replace(/^PRTS#/, '');
  if (!/^[A-Z0-9]{6,16}$/.test(key)) throw new Error('阵容短分享码格式无效');
  const cached = resolvedShareCodes.get(key);
  if (cached) return clonePlainData(cached);
  const data = await requestJson<ResolvedShareCode & { createdAt: string }>(`/v1/share-codes/${key}`, { signal });
  const lineup = { ...data.lineup, id: 'share-' + key, updatedAt: data.createdAt };
  if (!data.ok || data.code !== key || data.shortCode !== 'PRTS#' + key || !validLineup(lineup)) {
    throw new Error('分享码中的阵容数据校验未通过');
  }
  const result = { ok: true as const, code: key, shortCode: data.shortCode, lineup };
  resolvedShareCodes.set(key, result);
  return clonePlainData(result);
}

export async function sendEmailCode(
  email: string,
  purpose: 'register' | 'reset',
  turnstileToken?: string,
): Promise<{ ok: true; expiresInSeconds: number }> {
  return requestJson('/v1/auth/email/send-code', {
    method: 'POST',
    body: { email, purpose, ...(turnstileToken ? { turnstileToken } : {}) },
  });
}

function validateAuthSessionPayload(data: Partial<{ token?: unknown; expiresAt?: unknown; user?: Partial<PlazaUser> }> | null | undefined): PlazaSession {
  if (
    !data
    || typeof data.token !== 'string'
    || !data.token.trim()
    || !data.user
    || typeof data.user !== 'object'
    || typeof data.user.id !== 'string'
    || !data.user.id.trim()
    || typeof data.user.nickname !== 'string'
    || !data.user.nickname.trim()
  ) {
    throw new PlazaApiError('登录响应异常，请稍后重试', 502, 'INVALID_AUTH_PAYLOAD');
  }
  return {
    token: data.token,
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : '',
    user: {
      ...(data.user as PlazaUser),
      id: data.user.id,
      nickname: data.user.nickname,
      email: typeof data.user.email === 'string' ? data.user.email : '',
    },
  };
}

export async function registerAccount(input: {
  email: string;
  code: string;
  password: string;
  nickname: string;
}): Promise<PlazaSession> {
  const data = await requestJson<{ ok: true; token: string; expiresAt: string; user: PlazaUser }>('/v1/auth/register', {
    method: 'POST',
    body: input,
  });
  const session = validateAuthSessionPayload(data);
  saveStoredPlazaSession(session);
  return session;
}

export async function loginAccount(input: { email: string; password: string }): Promise<PlazaSession> {
  const data = await requestJson<{ ok: true; token: string; expiresAt: string; user: PlazaUser }>('/v1/auth/login', {
    method: 'POST',
    body: input,
  });
  const session = validateAuthSessionPayload(data);
  saveStoredPlazaSession(session);
  return session;
}

export async function resetPasswordAccount(input: {
  email: string;
  code: string;
  password: string;
}): Promise<{ token: string; expiresAt: string }> {
  return requestJson('/v1/auth/reset-password', {
    method: 'POST',
    body: input,
  });
}

export async function fetchMe(token: string): Promise<PlazaUser> {
  const data = await requestJson<{ ok: true; user?: PlazaUser }>('/v1/auth/me', { token });
  if (!data?.user || typeof data.user.id !== 'string' || !data.user.id || typeof data.user.nickname !== 'string') {
    throw new PlazaApiError('账户资料响应异常，请稍后重试', 502, 'INVALID_AUTH_PAYLOAD');
  }
  return data.user;
}

export async function updateNickname(token: string, nickname: string): Promise<PlazaUser> {
  const data = await requestJson<{ ok: true; user: PlazaUser }>('/v1/auth/profile', {
    method: 'PUT',
    token,
    body: { nickname },
  });
  return data.user;
}

export async function logoutAccount(token: string): Promise<void> {
  try {
    await requestJson('/v1/auth/logout', { method: 'POST', token });
  } catch {
    // always clear local session
  } finally {
    saveStoredPlazaSession(null);
  }
}

export async function probePlazaVersion(signal?: AbortSignal): Promise<string | null> {
  const version = await requestJson<{ ok: boolean; season: string | null; maxUpdatedAt: string | null }>(
    '/v1/comps/version', { signal, credentials: 'omit', timeoutMs: 2500 },
  );
  return version.ok && version.season === null && typeof version.maxUpdatedAt === 'string'
    ? version.maxUpdatedAt : null;
}

export async function syncPlazaComps(
  options: { since?: string; season?: string; token?: string | null; signal?: AbortSignal } = {},
): Promise<PlazaSyncResponse> {
  const qs = new URLSearchParams();
  if (options.since) qs.set('since', options.since);
  if (options.season) qs.set('season', options.season);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestJson<PlazaSyncResponse>(`/v1/comps/sync${suffix}`, {
    token: options.token,
    signal: options.signal,
  });
  if (!data || !Array.isArray(data.items)) {
    throw new PlazaApiError('阵容同步数据格式异常，请稍后重试', 502, 'INVALID_SYNC_PAYLOAD');
  }
  return {
    ...data,
    items: data.items,
    deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
  };
}

export async function fetchPlazaCompDetail(
  compId: string,
  token?: string | null,
): Promise<{ item: PlazaCompRecord; viewerLiked: boolean; viewerFavorited: boolean }> {
  return requestJson(`/v1/comps/${encodeURIComponent(compId)}`, { token });
}

export async function publishPlazaComp(
  token: string,
  lineup: WorkshopLineup,
): Promise<{ item: PlazaCompRecord }> {
  return requestJson('/v1/comps', {
    method: 'POST',
    token,
    body: { lineup },
  });
}

export async function updatePlazaComp(
  token: string,
  compId: string,
  lineup: WorkshopLineup,
): Promise<{ item: PlazaCompRecord }> {
  return requestJson(`/v1/comps/${encodeURIComponent(compId)}`, {
    method: 'PUT',
    token,
    body: { lineup },
  });
}

export async function deletePlazaComp(token: string, compId: string): Promise<{ ok: true; id: string }> {
  return requestJson(`/v1/comps/${encodeURIComponent(compId)}`, {
    method: 'DELETE',
    token,
  });
}

export async function votePlazaComp(
  token: string,
  compId: string,
  kind: 'upvote' | 'favorite' | 'report',
  desiredActive?: boolean,
): Promise<{ ok: true; kind: string; active: boolean; likeCount: number; favoriteCount: number; status: string }> {
  return requestJson(`/v1/comps/${encodeURIComponent(compId)}/vote`, {
    method: 'POST',
    token,
    body: typeof desiredActive === 'boolean' ? { kind, active: desiredActive } : { kind },
  });
}

type CommentList = { ok: true; items: PlazaCommentItem[] };
const commentCache = new Map<string, { items: PlazaCommentItem[]; savedAt: number }>();
const pendingComments = new Map<string, { request: Promise<CommentList>; signal?: AbortSignal }>();

function commentCacheKey(compId: string, token?: string | null): string {
  return `${compId}::${token ? token.slice(-12) : 'anon'}`;
}

export function getCachedCompComments(compId: string, token?: string | null): { items: PlazaCommentItem[]; fresh: boolean } | null {
  const cached = commentCache.get(commentCacheKey(compId, token));
  return cached ? { items: cached.items, fresh: Date.now() - cached.savedAt < 60_000 } : null;
}

export function setCachedCompComments(compId: string, items: PlazaCommentItem[], token?: string | null): void {
  const key = commentCacheKey(compId, token);
  pendingComments.delete(key);
  commentCache.set(key, { items, savedAt: Date.now() });
}

export function prefetchCompComments(compId: string, token?: string | null): void {
  const pending = pendingComments.get(commentCacheKey(compId, token));
  if (!compId || (pending && !pending.signal?.aborted) || getCachedCompComments(compId, token)?.fresh) return;
  void listCompComments(compId, token).catch(() => {});
}

export async function listCompComments(
  compId: string,
  token?: string | null,
  signal?: AbortSignal,
): Promise<CommentList> {
  const key = commentCacheKey(compId, token);
  const pending = pendingComments.get(key);
  signal?.throwIfAborted();
  if (pending && (!pending.signal || pending.signal === signal)) {
    const result = await pending.request;
    signal?.throwIfAborted();
    return result;
  }
  const request = requestJson<CommentList>(`/v1/comps/${encodeURIComponent(compId)}/comments${token ? '' : '?guest=1'}`, {
    token, signal, credentials: token ? undefined : 'omit',
  });
  pendingComments.set(key, { request, signal });
  try {
    const result = await request;
    if (pendingComments.get(key)?.request === request) setCachedCompComments(compId, result.items, token);
    return result;
  } finally {
    if (pendingComments.get(key)?.request === request) pendingComments.delete(key);
  }
}

export async function createCompComment(
  token: string,
  compId: string,
  content: string,
  parentId?: string | null,
): Promise<{ ok: true; item: PlazaCommentItem }> {
  return requestJson(`/v1/comps/${encodeURIComponent(compId)}/comments`, {
    method: 'POST',
    token,
    body: { content, ...(parentId ? { parentId } : {}) },
  });
}

export async function deleteCompComment(
  token: string,
  commentId: string,
): Promise<{ ok: true; id: string; softDeleted: boolean }> {
  return requestJson(`/v1/comments/${encodeURIComponent(commentId)}`, {
    method: 'DELETE',
    token,
  });
}

export async function voteCompComment(
  token: string,
  commentId: string,
  kind: 'upvote' | 'report',
): Promise<{ ok: true; kind: string; active: boolean; likeCount: number; status: string }> {
  return requestJson(`/v1/comments/${encodeURIComponent(commentId)}/vote`, {
    method: 'POST',
    token,
    body: { kind },
  });
}

const MAX_UPLOAD_MEDIA_BYTES = 300 * 1024;

export async function compressDataUrlToUploadBlob(dataUrl: string): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const resp = await fetch(dataUrl);
    return resp.blob();
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码自定义攻略图'));
    el.src = dataUrl;
  });

  const maxSideCandidates = [1440, 1200, 960, 760];
  const qualityCandidates = [0.84, 0.72, 0.58, 0.45];

  for (const maxSide of maxSideCandidates) {
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.drawImage(img, 0, 0, width, height);

    for (const quality of qualityCandidates) {
      const blob = await new Promise<Blob | null>(resolve =>
        canvas.toBlob(b => resolve(b), 'image/webp', quality),
      );
      if (blob && blob.size > 0 && blob.size <= MAX_UPLOAD_MEDIA_BYTES) {
        return blob;
      }
    }
  }
  throw new PlazaApiError('自定义攻略图压缩后仍超过 300 KB，请换用更小分辨率图片', 413, 'media_too_large');
}

interface BinaryUploadResponse {
  ok?: boolean;
  key?: string;
  url?: string;
  kind?: 'image' | 'video';
  contentType?: string;
  size?: number;
  deduplicated?: boolean;
  error?: string;
  message?: string;
}

function uploadViaXhr(
  url: string,
  token: string,
  contentType: string,
  payload: Blob,
  timeoutMs: number,
  onProgress?: (percent: number) => void,
): Promise<{ status: number; data: BinaryUploadResponse }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.timeout = timeoutMs;
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.max(1, Math.min(99, Math.round((ev.loaded / ev.total) * 100))));
      }
    };
    xhr.onload = () => {
      onProgress?.(100);
      resolve({ status: xhr.status, data: parseJsonObjectSafe(xhr.responseText || '') as BinaryUploadResponse });
    };
    xhr.onerror = () => reject(new Error('XHR network error'));
    xhr.ontimeout = () => reject(Object.assign(new Error(`ETIMEDOUT (${timeoutMs}ms)`), { name: 'TimeoutError' }));
    xhr.send(payload);
  });
}

async function uploadBinaryWithFallback(
  path: string,
  token: string,
  contentType: string,
  payload: Blob,
  fallbackErrorLabel: string,
  onProgress?: (percent: number) => void,
): Promise<BinaryUploadResponse> {
  const bases = resolvePlazaApiCandidates();
  const electronNet = getElectronPlazaNet();
  const plan = buildTransportPlan(bases, Boolean(electronNet));
  const totalBudgetMs = 45_000;
  const deadline = Date.now() + totalBudgetMs;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': contentType,
  };
  let bodyBytes: Uint8Array | null = null;
  let lastNetworkDetail = '';

  const buildUploadHttpError = (status: number, data: BinaryUploadResponse) =>
    new PlazaApiError(
      String(data.message || `${fallbackErrorLabel}（HTTP ${status}）`),
      status,
      String(data.error || 'upload_failed'),
    );

  for (let i = 0; i < plan.length; i++) {
    const { base, transport } = plan[i];
    const remainingMs = deadline - Date.now();
    if (i > 0 && remainingMs <= 1000) break;
    const attemptTimeoutMs = Math.max(5000, Math.min(22_000, remainingMs));
    const url = `${base}${path}`;

    if (transport === 'fetch') {
      try {
        const result = typeof XMLHttpRequest !== 'undefined' && onProgress
          ? await uploadViaXhr(url, token, contentType, payload, attemptTimeoutMs, onProgress)
          : await (async () => {
            const resp = await fetchWithAttemptTimeout(url, { method: 'POST', headers, body: payload }, attemptTimeoutMs);
            return { status: resp.status, data: parseJsonObjectSafe(resp.text) as BinaryUploadResponse };
          })();
        if (result.status >= 200 && result.status < 300 && result.data.url && result.data.key) {
          if (!ENV_PLAZA_API_BASE) preferredApiBase = base;
          if (electronNet) preferElectronDirect = false;
          return result.data;
        }
        throw buildUploadHttpError(result.status, result.data);
      } catch (err) {
        if (err instanceof PlazaApiError) throw err;
        const detail = extractThrownDetail(err);
        if (detail) lastNetworkDetail = detail;
      }
      continue;
    }

    if (electronNet) {
      if (!bodyBytes) {
        bodyBytes = new Uint8Array(await payload.arrayBuffer());
      }
      const direct = await invokeElectronPlazaNet(electronNet, {
        url,
        method: 'POST',
        headers,
        body: bodyBytes,
        timeoutMs: attemptTimeoutMs,
        allowRetryOnTimeout: true,
      });
      if (direct.status > 0) {
        const data = parseJsonObjectSafe(direct.bodyText || '') as BinaryUploadResponse;
        if (direct.ok && data.url && data.key) {
          onProgress?.(100);
          if (!ENV_PLAZA_API_BASE) preferredApiBase = base;
          preferElectronDirect = true;
          return data;
        }
        throw buildUploadHttpError(direct.status, data);
      }
      const directDetail = direct.errorMessage || direct.errorCode || '';
      if (directDetail) lastNetworkDetail = directDetail;
    }
  }

  throw new PlazaApiError(
    formatPlazaNetworkError(lastNetworkDetail),
    0,
    'network_error',
    undefined,
    lastNetworkDetail || undefined,
  );
}

export async function uploadPlazaMediaBlob(
  token: string,
  blob: Blob,
): Promise<{ ok: true; key: string; url: string; size?: number; deduplicated?: boolean }> {
  if (blob.size <= 0 || blob.size > MAX_UPLOAD_MEDIA_BYTES) {
    throw new PlazaApiError('图片压缩后不能超过 300 KB', 413, 'media_too_large');
  }
  const data = await uploadBinaryWithFallback(
    '/v1/media',
    token,
    blob.type || 'image/webp',
    blob,
    '图片上传失败',
  );
  return { ok: true, key: data.key!, url: data.url!, size: data.size, deduplicated: data.deduplicated };
}

/* ==================== FEEDBACK & BUG TICKETS API ==================== */
export type TicketCategory = 'bug' | 'suggestion' | 'data' | 'other';
export type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export interface TicketAttachment {
  key: string;
  url: string;
  kind: 'image' | 'video';
  contentType: string;
  size: number;
  name: string;
}

export interface FeedbackTicket {
  id: string;
  authorId: string;
  authorNickname: string;
  authorEmail?: string;
  category: TicketCategory;
  title: string;
  description: string;
  clientMeta: Record<string, string>;
  attachments: TicketAttachment[];
  status: TicketStatus;
  adminReply: string;
  repliedBy: string | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const MAX_TICKET_IMAGE_UPLOAD_BYTES = 1800 * 1024;
const MAX_TICKET_VIDEO_UPLOAD_BYTES = 20 * 1024 * 1024;

export async function compressTicketImageFile(file: File): Promise<Blob> {
  if (file.size <= 500 * 1024 && (file.type === 'image/webp' || file.type === 'image/png' || file.type === 'image/jpeg')) {
    return file;
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return file;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取该截图文件'));
      el.src = objectUrl;
    });
    const maxSides = [1920, 1440, 1080];
    const qualities = [0.86, 0.74, 0.6];
    for (const maxSide of maxSides) {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(img, 0, 0, width, height);
      for (const quality of qualities) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/webp', quality));
        if (blob && blob.size > 0 && blob.size <= MAX_TICKET_IMAGE_UPLOAD_BYTES) {
          return blob;
        }
      }
    }
    if (file.size <= MAX_TICKET_IMAGE_UPLOAD_BYTES) return file;
    throw new PlazaApiError('截图压缩后仍超过 2 MB，请裁剪后重试', 413, 'media_too_large');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadTicketMediaFile(
  token: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<TicketAttachment> {
  const isVideo = file.type === 'video/mp4' || file.type === 'video/webm' || /\.(mp4|webm)$/i.test(file.name);
  const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name);
  if (!isVideo && !isImage) {
    throw new PlazaApiError('仅支持 PNG / JPEG / WebP 截图，或 MP4 / WebM 视频', 400, 'invalid_media_format');
  }
  const payload: Blob = isImage ? await compressTicketImageFile(file) : file;
  if (isVideo && payload.size > MAX_TICKET_VIDEO_UPLOAD_BYTES) {
    throw new PlazaApiError('单个视频大小不能超过 20 MB，建议剪辑至 30 秒内后上传', 413, 'media_too_large');
  }
  if (isImage && payload.size > MAX_TICKET_IMAGE_UPLOAD_BYTES) {
    throw new PlazaApiError('单张截图大小不能超过 2 MB', 413, 'media_too_large');
  }

  const contentType = isVideo
    ? (file.type || (file.name.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'))
    : (payload.type || 'image/webp');

  const data = await uploadBinaryWithFallback(
    '/v1/tickets/media',
    token,
    contentType,
    payload,
    '附件上传失败',
    onProgress,
  );

  return {
    key: data.key!,
    url: data.url!,
    kind: data.kind || (isVideo ? 'video' : 'image'),
    contentType: data.contentType || contentType,
    size: Number(data.size || payload.size),
    name: file.name || data.key!,
  };
}

export async function createFeedbackTicket(
  token: string,
  payload: {
    category: TicketCategory;
    title: string;
    description: string;
    attachments: Array<{ key: string; name: string }>;
    clientMeta?: Record<string, string>;
  },
): Promise<{ ok: true; ticket: FeedbackTicket }> {
  const data = await requestJson<{ ok: true; ticket?: FeedbackTicket }>('/v1/tickets', {
    method: 'POST',
    token,
    body: payload,
  });
  if (!data?.ticket || typeof data.ticket.id !== 'string' || !data.ticket.id) {
    throw new PlazaApiError('工单提交响应异常，请稍后重试', 502, 'INVALID_TICKET_PAYLOAD');
  }
  return { ok: true, ticket: data.ticket };
}

export async function fetchFeedbackTickets(
  token: string,
  options?: { scope?: 'mine' | 'all'; status?: TicketStatus | ''; category?: TicketCategory | '' },
): Promise<{ ok: true; isAdmin: boolean; scope: 'mine' | 'all'; openCount: number; tickets: FeedbackTicket[] }> {
  const qs = new URLSearchParams();
  if (options?.scope) qs.set('scope', options.scope);
  if (options?.status) qs.set('status', options.status);
  if (options?.category) qs.set('category', options.category);
  const query = qs.toString();
  const data = await requestJson<{ ok: true; isAdmin?: boolean; scope?: 'mine' | 'all'; openCount?: number; tickets?: FeedbackTicket[] }>(
    `/v1/tickets${query ? `?${query}` : ''}`,
    { token },
  );
  if (!data || !Array.isArray(data.tickets)) {
    throw new PlazaApiError('工单列表响应异常，请稍后重试', 502, 'INVALID_TICKETS_PAYLOAD');
  }
  return {
    ok: true,
    isAdmin: Boolean(data.isAdmin),
    scope: data.scope === 'all' ? 'all' : 'mine',
    openCount: typeof data.openCount === 'number' && Number.isFinite(data.openCount) ? data.openCount : 0,
    tickets: data.tickets,
  };
}

export async function updateFeedbackTicket(
  token: string,
  ticketId: string,
  patch: { status?: TicketStatus; adminReply?: string },
): Promise<{ ok: true; ticket: FeedbackTicket }> {
  return requestJson(`/v1/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'PATCH',
    token,
    body: patch,
  });
}

export async function deleteFeedbackTicket(
  token: string,
  ticketId: string,
): Promise<{ ok: true; id: string }> {
  return requestJson(`/v1/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'DELETE',
    token,
  });
}

export type BoardCategory = 'chat' | 'suggest' | 'bug';
export type BoardStatus = '' | 'open' | 'wip' | 'done' | 'closed';
export type BoardSortMode = 'votes' | 'latest';

export interface BoardPost {
  id: string;
  authorId: string;
  authorNickname: string;
  category: BoardCategory;
  title: string;
  content: string;
  attachments: TicketAttachment[];
  clientMeta: Record<string, string>;
  pinned: boolean;
  status: BoardStatus;
  adminReply: string;
  repliedBy: string | null;
  repliedAt: string | null;
  voteCount: number;
  commentCount: number;
  viewerVoted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BoardCategoryCounts {
  all: number;
  chat: number;
  suggest: number;
  bug: number;
}

export interface BoardComment {
  id: string;
  postId: string;
  authorId: string;
  authorNickname: string;
  isAdmin: boolean;
  content: string;
  createdAt: string;
}

export async function fetchBoardPosts(options?: {
  category?: BoardCategory | 'all';
  sort?: BoardSortMode;
  q?: string;
  limit?: number;
  offset?: number;
  token?: string | null;
  signal?: AbortSignal;
}): Promise<{ ok: true; isAdmin: boolean; counts: BoardCategoryCounts; total: number; posts: BoardPost[] }> {
  const qs = new URLSearchParams();
  if (options?.category) qs.set('category', options.category);
  if (options?.sort) qs.set('sort', options.sort);
  if (options?.q) qs.set('q', options.q);
  if (options?.limit !== undefined) qs.set('limit', String(options.limit));
  if (options?.offset !== undefined) qs.set('offset', String(options.offset));
  if (!options?.token) qs.set('guest', '1');
  const query = qs.toString();
  const data = await requestJson<{
    ok: true;
    isAdmin?: boolean;
    counts?: Partial<BoardCategoryCounts>;
    total?: number;
    posts?: BoardPost[];
  }>(`/v1/board/posts${query ? '?' + query : ''}`, {
    token: options?.token, signal: options?.signal, credentials: options?.token ? undefined : 'omit',
  });
  if (!data || !Array.isArray(data.posts)) {
    throw new PlazaApiError('留言列表响应异常，请稍后重试', 502, 'INVALID_BOARD_PAYLOAD');
  }
  const counts: BoardCategoryCounts = {
    all: typeof data.counts?.all === 'number' && Number.isFinite(data.counts.all) ? data.counts.all : data.posts.length,
    chat: typeof data.counts?.chat === 'number' && Number.isFinite(data.counts.chat) ? data.counts.chat : 0,
    suggest: typeof data.counts?.suggest === 'number' && Number.isFinite(data.counts.suggest) ? data.counts.suggest : 0,
    bug: typeof data.counts?.bug === 'number' && Number.isFinite(data.counts.bug) ? data.counts.bug : 0,
  };
  return {
    ok: true,
    isAdmin: Boolean(data.isAdmin),
    counts,
    total: typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : data.posts.length,
    posts: data.posts,
  };
}

export function createBoardPost(token: string, payload: {
  category: BoardCategory;
  title: string;
  content?: string;
  attachments?: Array<{ key: string; name: string }>;
  clientMeta?: Record<string, string>;
}): Promise<{ ok: true; post: BoardPost }> {
  return requestJson('/v1/board/posts', { method: 'POST', token, body: payload });
}

export function toggleBoardPostVote(
  token: string,
  postId: string,
  voted?: boolean,
): Promise<{ ok: true; postId: string; voted: boolean; voteCount: number }> {
  return requestJson(`/v1/board/posts/${encodeURIComponent(postId)}/vote`, {
    method: 'POST',
    token,
    ...(typeof voted === 'boolean' ? { body: { voted } } : {}),
  });
}

export async function fetchBoardComments(
  postId: string,
  token?: string | null,
  offset?: number,
): Promise<{ ok: true; postId: string; comments: BoardComment[]; total: number; hasMore: boolean }> {
  const qs = new URLSearchParams();
  if (offset !== undefined && offset > 0) qs.set('offset', String(Math.trunc(offset)));
  const query = qs.toString();
  const res = await requestJson<{ ok: true; postId: string; comments: BoardComment[]; total?: number; hasMore?: boolean }>(
    `/v1/board/posts/${encodeURIComponent(postId)}/comments${query ? `?${query}` : ''}`,
    { token },
  );
  const comments = Array.isArray(res?.comments) ? res.comments : [];
  return {
    ...res,
    comments,
    total: typeof res?.total === 'number' ? res.total : comments.length,
    hasMore: typeof res?.hasMore === 'boolean' ? res.hasMore : false,
  };
}

export function createBoardComment(token: string, postId: string, content: string): Promise<{ ok: true; comment: BoardComment; commentCount: number }> {
  return requestJson(`/v1/board/posts/${encodeURIComponent(postId)}/comments`, { method: 'POST', token, body: { content } });
}

export function deleteBoardComment(token: string, commentId: string): Promise<{ ok: true; id: string; postId: string; commentCount: number }> {
  return requestJson(`/v1/board/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE', token });
}

export function updateBoardPostAdmin(token: string, postId: string, patch: {
  pinned?: boolean;
  status?: BoardStatus;
  adminReply?: string;
}): Promise<{ ok: true; post: BoardPost }> {
  return requestJson(`/v1/board/posts/${encodeURIComponent(postId)}`, { method: 'PATCH', token, body: patch });
}

export function deleteBoardPost(token: string, postId: string): Promise<{ ok: true; id: string }> {
  return requestJson(`/v1/board/posts/${encodeURIComponent(postId)}`, { method: 'DELETE', token });
}

export interface AnonymousMetaCoreOperator {
  operatorId: string;
  skillIndex?: number;
  moduleType?: string;
  equips?: string[];
  bossDamageShare?: number;
}

export interface AnonymousMetaSubmitPayload {
  matchDedupeHash: string;
  seatDedupeHash: string;
  catalogVersion: 'seq0' | 'seq1';
  playType: 'ally' | 'solo';
  modeId: string;
  maxRound: number;
  clearedR14: boolean;
  clearedR15: boolean;
  strategyBandId?: string;
  primaryArchetype: string;
  coreOperators?: AnonymousMetaCoreOperator[];
}

export interface AnonymousMetaSubmitResponse {
  ok: boolean;
  accepted?: boolean;
  duplicate?: boolean;
  ignored?: boolean;
  throttled?: boolean;
  matchCounted?: boolean;
  bucket?: string;
  reason?: string;
  error?: string;
}

export function submitAnonymousMetaTelemetry(
  payload: AnonymousMetaSubmitPayload,
  options?: { timeoutMs?: number; baseUrl?: string; signal?: AbortSignal },
): Promise<AnonymousMetaSubmitResponse> {
  return requestJson<AnonymousMetaSubmitResponse>('/api/v1/meta/submit', {
    method: 'POST',
    body: payload,
    timeoutMs: options?.timeoutMs ?? 8000,
    baseUrl: options?.baseUrl,
    signal: options?.signal,
  });
}

export interface AnonymousAiTraceSubmitResponse {
  ok: boolean;
  accepted?: number;
  disabled?: boolean;
  throttled?: boolean;
  batchKey?: string;
  error?: string;
}

export interface SubmitAnonymousAiTracesOptions {
  ndjson: string;
  count: number;
  catalogVersion: string;
  gzip?: boolean;
  timeoutMs?: number;
  baseUrl?: string;
  signal?: AbortSignal;
}

export async function compressUtf8Gzip(text: string): Promise<{ body: Uint8Array | string; compressed: boolean }> {
  if (typeof CompressionStream === 'function') {
    try {
      const encoder = new TextEncoder();
      const inputBytes = encoder.encode(text);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(inputBytes);
          controller.close();
        },
      }).pipeThrough(new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      if (total > 0) {
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return { body: merged, compressed: true };
      }
    } catch {
      // Fall back to plain UTF-8 NDJSON when CompressionStream('gzip') is unavailable or fails.
    }
  }
  return { body: text, compressed: false };
}

export async function submitAnonymousAiTraces(
  options: SubmitAnonymousAiTracesOptions,
): Promise<AnonymousAiTraceSubmitResponse> {
  const {
    ndjson,
    count,
    catalogVersion,
    gzip = true,
    timeoutMs = 8000,
    baseUrl,
    signal,
  } = options;
  const bases = resolvePlazaApiCandidates(baseUrl);
  const electronNet = getElectronPlazaNet();
  const plan = buildTransportPlan(bases, Boolean(electronNet));
  const payload = gzip ? await compressUtf8Gzip(ndjson) : { body: ndjson, compressed: false };
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/x-ndjson',
    'X-PRTS-Trace-Schema': '1',
    'X-PRTS-Trace-Count': String(Math.max(1, Math.trunc(count))),
    'X-PRTS-Catalog': String(catalogVersion || 'seq1'),
  };
  if (payload.compressed) {
    headers['Content-Encoding'] = 'gzip';
  }

  const deadline = Date.now() + Math.max(timeoutMs, 1000) * Math.min(plan.length, 2);
  let lastNetworkDetail = '';
  let lastServerError: PlazaApiError | null = null;

  for (let i = 0; i < plan.length; i++) {
    if (signal?.aborted) {
      throw new PlazaApiError('请求已取消', 0, 'aborted');
    }
    const { base, transport } = plan[i];
    const remainingMs = deadline - Date.now();
    if (i > 0 && remainingMs <= 800) break;
    const attemptTimeoutMs = Math.max(1500, Math.min(timeoutMs, remainingMs));
    const url = `${base}/api/v1/ai-traces/submit`;

    if (transport === 'fetch') {
      try {
        const resp = await fetchWithAttemptTimeout(
          url,
          {
            method: 'POST',
            headers,
            body: payload.body as BodyInit,
          },
          attemptTimeoutMs,
          signal,
        );
        const data = parseJsonObjectSafe(resp.text) as unknown as AnonymousAiTraceSubmitResponse;
        if (resp.status === 200 || resp.status === 202) {
          if (!ENV_PLAZA_API_BASE && !baseUrl) preferredApiBase = base;
          if (electronNet) preferElectronDirect = false;
          return {
            ok: data.ok !== false,
            accepted: typeof data.accepted === 'number' ? data.accepted : 0,
            disabled: data.disabled === true,
            throttled: data.throttled === true,
            batchKey: typeof data.batchKey === 'string' ? data.batchKey : undefined,
            error: typeof data.error === 'string' ? data.error : undefined,
          };
        }
        const httpErr = new PlazaApiError(
          String(data.error || `HTTP ${resp.status}`),
          resp.status,
          String(data.error || 'trace_submit_failed'),
        );
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          throw httpErr;
        }
        lastServerError = httpErr;
      } catch (err) {
        if (err instanceof PlazaApiError) {
          if (err.status >= 400 && err.status < 500 && err.status !== 429) throw err;
          lastServerError = err;
        } else {
          const detail = extractThrownDetail(err);
          if (detail) lastNetworkDetail = detail;
        }
      }
      continue;
    }

    if (electronNet) {
      const direct = await invokeElectronPlazaNet(
        electronNet,
        {
          url,
          method: 'POST',
          headers,
          body: payload.body,
          timeoutMs: attemptTimeoutMs,
          allowRetryOnTimeout: false,
        },
        signal,
      );
      if (direct.status > 0) {
        const data = parseJsonObjectSafe(direct.bodyText || '') as unknown as AnonymousAiTraceSubmitResponse;
        if (direct.status === 200 || direct.status === 202) {
          if (!ENV_PLAZA_API_BASE && !baseUrl) preferredApiBase = base;
          preferElectronDirect = true;
          return {
            ok: data.ok !== false,
            accepted: typeof data.accepted === 'number' ? data.accepted : 0,
            disabled: data.disabled === true,
            throttled: data.throttled === true,
            batchKey: typeof data.batchKey === 'string' ? data.batchKey : undefined,
            error: typeof data.error === 'string' ? data.error : undefined,
          };
        }
        const httpErr = new PlazaApiError(
          String(data.error || `HTTP ${direct.status}`),
          direct.status,
          String(data.error || 'trace_submit_failed'),
        );
        if (direct.status >= 400 && direct.status < 500 && direct.status !== 429) {
          throw httpErr;
        }
        lastServerError = httpErr;
      } else {
        const directDetail = direct.errorMessage || direct.errorCode || '';
        if (directDetail) lastNetworkDetail = directDetail;
      }
    }
  }

  if (lastServerError) throw lastServerError;
  throw new PlazaApiError(
    formatPlazaNetworkError(lastNetworkDetail),
    0,
    'network_error',
    undefined,
    lastNetworkDetail || undefined,
  );
}
