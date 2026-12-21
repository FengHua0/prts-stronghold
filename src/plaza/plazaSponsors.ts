// 青逝痕 Tenkinoko 制作
import { FALLBACK_API_BASE, isLegacyAndroidLocalShell, PRIMARY_API_BASE } from '../shared/prtsEndpoints';

export type SponsorSource = 'afdian' | 'early' | 'manual';

export type SponsorTierId = 'spark' | 'surge' | 'amber' | 'originium' | 'apex';

export interface SponsorRecord {
  /** 公开展示昵称 */
  name: string;
  /** 单笔或记录金额（人民币元） */
  amount: number;
  /** 赞助渠道：爱发电 / 早期赞助 / 手动补录 */
  source: SponsorSource;
  /** 可选自定义展示标签（如“早期赞助”） */
  badge?: string;
}

export interface SponsorTierMeta {
  id: SponsorTierId;
  label: string;
  minAmount: number;
}

export interface ResolvedSponsorEntry {
  id: string;
  name: string;
  amount: number;
  amountText: string;
  tier: SponsorTierId;
  tierLabel: string;
  source: SponsorSource;
  isEarly: boolean;
  rank: number;
  isTopSponsor: boolean;
  tooltip: string;
}

export interface LiveSponsorsResult {
  entries: ResolvedSponsorEntry[];
  updatedAt: string | null;
  apiBase: string;
  siteVisits?: number;
}

export interface FetchLiveSponsorsOptions {
  baseUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const SPONSOR_TIER_TABLE: readonly SponsorTierMeta[] = [
  { id: 'apex', label: '巅峰供能', minAmount: 50 },
  { id: 'originium', label: '核心后勤', minAmount: 30 },
  { id: 'amber', label: '琥珀补给', minAmount: 20 },
  { id: 'surge', label: '算力超频', minAmount: 10 },
  { id: 'spark', label: '源石微充', minAmount: 0 },
] as const;

/**
 * 网页广场公益赞助特别鸣谢名单（本地兜底基线，不含任何订单号、用户 ID 等私密字段）
 * - 线上正常访问时优先拉取 GET /v1/sponsors 实时 D1 名单，断网或空库自动回退此基线
 * - 爱发电赞助：7 位；早期公益赞助：2 位；公益赞助补录：1 位（共 10 位）
 */
export const SPONSOR_RECORDS: readonly SponsorRecord[] = [
  // 爱发电赞助名单
  { name: '爱发电用户_5CSR', amount: 50, source: 'afdian' },
  { name: '浅巷墨漓乀', amount: 30, source: 'afdian' },
  { name: '雪芙不吃泡芙', amount: 10, source: 'afdian' },
  { name: '爱发电用户_6f7d3', amount: 5, source: 'afdian' },
  { name: '爱发电用户_NCud', amount: 5, source: 'afdian' },
  { name: '11awa', amount: 5, source: 'afdian' },
  { name: 'Kira', amount: 5, source: 'afdian' },
  // 早期赞助名单
  { name: '鱿鱼丝', amount: 20, source: 'early' },
  { name: '不理我，行！', amount: 10, source: 'early' },
  // 公益赞助补录
  { name: '白鹭', amount: 8.88, source: 'manual' },
] as const;

const ENV_PLAZA_API_BASE = (
  typeof import.meta !== 'undefined'
    ? (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_PLAZA_API_BASE
    : undefined
)?.trim();

const LIVE_SPONSORS_SESSION_KEY = 'prts_plaza_live_sponsors_v1';
const LIVE_SPONSORS_SESSION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SPONSOR_FETCH_TIMEOUT_MS = 4000;
const MAX_SPONSOR_TOTAL_BUDGET_MS = 8500;
const SITE_VISIT_KEY = 'prts_plaza_site_visit_v1';
const SITE_VISIT_COOLDOWN_MS = 30 * 60 * 1000;

export function resolveSponsorTier(amount: number): SponsorTierId {
  const safe = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return safe >= 50 ? 'apex' : safe >= 30 ? 'originium' : safe >= 20 ? 'amber' : safe >= 10 ? 'surge' : 'spark';
}

export function getSponsorTierLabel(tier: SponsorTierId): string {
  return SPONSOR_TIER_TABLE.find(item => item.id === tier)?.label ?? '源石微充';
}

export function formatSponsorAmount(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100) / 100) : 0;
  if (Number.isInteger(safe)) {
    return `¥${safe}`;
  }
  return `¥${safe.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}`;
}

function normalizeSponsorSource(raw: unknown): SponsorSource {
  if (raw === 'early' || raw === 'manual' || raw === 'afdian') return raw;
  return 'afdian';
}

/**
 * 合并同名赞助记录、计算累计金额与视觉档位，并按总金额降序排列（同额保留原序）。
 */
export function buildSponsorWallEntries(
  records: readonly SponsorRecord[] = SPONSOR_RECORDS,
): ResolvedSponsorEntry[] {
  const merged = new Map<
    string,
    { name: string; amount: number; source: SponsorSource; isEarly: boolean; badge: string; firstIndex: number }
  >();

  records.forEach((rec, idx) => {
    const cleanName = String(rec.name ?? '').trim();
    const numericAmount = Number(rec.amount);
    if (!cleanName || !Number.isFinite(numericAmount) || numericAmount <= 0) return;
    const source = normalizeSponsorSource(rec.source);
    const badge = typeof rec.badge === 'string' ? rec.badge.trim() : '';
    const key = cleanName.toLowerCase();
    const existing = merged.get(key);
    if (existing) {
      existing.amount = Math.round((existing.amount + numericAmount) * 100) / 100;
      if (source === 'early') existing.isEarly = true;
      if (!existing.badge && badge) existing.badge = badge;
    } else {
      merged.set(key, {
        name: cleanName,
        amount: Math.round(numericAmount * 100) / 100,
        source,
        isEarly: source === 'early',
        badge,
        firstIndex: idx,
      });
    }
  });

  return Array.from(merged.values())
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.firstIndex - b.firstIndex;
    })
    .map((item, idx) => {
      const tier = resolveSponsorTier(item.amount);
      const tierLabel = getSponsorTierLabel(tier);
      const amountText = formatSponsorAmount(item.amount);
      const sourceText = item.badge
        || (item.isEarly ? '早期赞助' : item.source === 'manual' ? '公益赞助' : '爱发电赞助');
      const rank = idx + 1;
      const isTopSponsor = idx === 0;
      const tooltip = isTopSponsor
        ? `${item.name} · ${amountText}（榜首 · ${tierLabel} / ${sourceText}）· 感谢支持 PRTS Stronghold 公益维护`
        : `${item.name} · ${amountText}（${tierLabel} / ${sourceText}）· 感谢支持 PRTS Stronghold 公益维护`;
      return {
        id: `sp-${idx}-${item.name}`,
        name: item.name,
        amount: item.amount,
        amountText,
        tier,
        tierLabel,
        source: item.source,
        isEarly: item.isEarly,
        rank,
        isTopSponsor,
        tooltip,
      };
    });
}

export const RESOLVED_SPONSOR_ENTRIES: readonly ResolvedSponsorEntry[] = buildSponsorWallEntries(SPONSOR_RECORDS);

export function getSponsorEntriesSignature(entries: readonly ResolvedSponsorEntry[]): string {
  return entries.map(e => `${e.name}|${e.amount}|${e.tier}|${e.isTopSponsor ? 1 : 0}|${e.isEarly ? 1 : 0}|${e.tooltip}`).join('\n');
}

export function resolveSponsorApiCandidates(baseUrlOverride?: string): string[] {
  if (baseUrlOverride) return [baseUrlOverride.replace(/\/+$/, '')];
  if (ENV_PLAZA_API_BASE) return [ENV_PLAZA_API_BASE.replace(/\/+$/, '')];
  if (isLegacyAndroidLocalShell()) return [FALLBACK_API_BASE];
  return [PRIMARY_API_BASE, FALLBACK_API_BASE];
}

function isVisitCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function parseSponsorApiResponse(raw: unknown): { records: SponsorRecord[]; updatedAt: string | null; siteVisits?: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { records: [], updatedAt: null };
  }
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.items) ? obj.items : [];
  const records: SponsorRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const amount = Number(row.amount);
    if (!name || !Number.isFinite(amount) || amount <= 0) continue;
    const record: SponsorRecord = {
      name,
      amount: Math.round(amount * 100) / 100,
      source: normalizeSponsorSource(row.source),
    };
    if (typeof row.badge === 'string' && row.badge.trim()) {
      record.badge = row.badge.trim();
    }
    records.push(record);
  }
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : null;
  return { records, updatedAt, siteVisits: isVisitCount(obj.siteVisits) ? obj.siteVisits : undefined };
}

export function readCachedLiveSponsors(nowMs = Date.now()): ResolvedSponsorEntry[] | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(LIVE_SPONSORS_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; records?: SponsorRecord[] };
    if (!parsed || typeof parsed.savedAt !== 'number' || nowMs - parsed.savedAt > LIVE_SPONSORS_SESSION_TTL_MS) {
      return null;
    }
    const { records } = parseSponsorApiResponse({ items: parsed.records });
    if (records.length === 0) return null;
    const built = buildSponsorWallEntries(records);
    return built.length > 0 ? built : null;
  } catch {
    return null;
  }
}

export function writeCachedLiveSponsors(records: readonly SponsorRecord[], nowMs = Date.now()): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage || records.length === 0) return;
    window.sessionStorage.setItem(
      LIVE_SPONSORS_SESSION_KEY,
      JSON.stringify({ savedAt: nowMs, records }),
    );
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}

async function fetchSponsorCandidate(
  url: string,
  attemptTimeoutMs: number,
  callerSignal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
  method: 'GET' | 'POST' = 'GET',
): Promise<{ ok: boolean; json: unknown }> {
  if (callerSignal?.aborted) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }
  const attemptController = new AbortController();
  const onCallerAbort = () => attemptController.abort(callerSignal?.reason);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    attemptController.abort(Object.assign(new Error(`Timeout after ${attemptTimeoutMs}ms`), { name: 'TimeoutError' }));
  }, attemptTimeoutMs);

  let resp: Response | undefined;
  try {
    resp = await fetchImpl(url, {
      method,
      headers: { Accept: 'application/json' },
      signal: attemptController.signal,
    });
    if (!resp.ok) {
      void resp.body?.cancel?.().catch(() => {});
      return { ok: false, json: null };
    }
    const data = await resp.json();
    return { ok: true, json: data };
  } catch (err) {
    void resp?.body?.cancel?.().catch(() => {});
    if (callerSignal?.aborted) throw err;
    return { ok: false, json: null };
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

/**
 * 赞助名单与访问量独立可用，空名单不覆盖本地鸣谢基线。
 */
export async function fetchLiveSponsors(
  options: FetchLiveSponsorsOptions = {},
): Promise<LiveSponsorsResult | null> {
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchImpl) return null;

  const candidates = resolveSponsorApiCandidates(options.baseUrl);
  const perAttemptTimeout = Math.max(800, Math.min(options.timeoutMs ?? DEFAULT_SPONSOR_FETCH_TIMEOUT_MS, 6000));
  const startedAt = Date.now();

  for (const base of candidates) {
    if (options.signal?.aborted) return null;
    const elapsed = Date.now() - startedAt;
    const remaining = MAX_SPONSOR_TOTAL_BUDGET_MS - elapsed;
    if (remaining <= 200) break;

    const attemptTimeout = Math.min(perAttemptTimeout, remaining);
    try {
      const res = await fetchSponsorCandidate(
        `${base}/v1/sponsors`,
        attemptTimeout,
        options.signal,
        fetchImpl,
      );
      if (!res.ok) continue;
      const { records, updatedAt, siteVisits } = parseSponsorApiResponse(res.json);
      if (records.length === 0 && siteVisits === undefined) return null;
      const entries = buildSponsorWallEntries(records);
      writeCachedLiveSponsors(records);
      return { entries, updatedAt, siteVisits, apiBase: base };
    } catch {
      if (options.signal?.aborted) return null;
    }
  }

  return null;
}

export async function reportSiteVisit(
  apiBase: string,
  siteVisits: number,
  onVisits: (count: number) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const reserve = () => {
    const now = Date.now();
    const raw = localStorage.getItem(SITE_VISIT_KEY);
    if (raw) {
      let cached: { at: number; siteVisits: unknown } | null = null;
      try {
        cached = JSON.parse(raw);
      } catch {
        // 损坏的本地记录由本次预约覆盖。
      }
      if (cached && Number.isSafeInteger(cached.at) && now >= cached.at && now - cached.at < SITE_VISIT_COOLDOWN_MS
        && isVisitCount(cached.siteVisits)) {
        return Math.max(siteVisits, cached.siteVisits);
      }
    }
    // 先占用冷却窗口，刷新或另一个标签页无需等待网络返回。
    localStorage.setItem(SITE_VISIT_KEY, JSON.stringify({ at: now, siteVisits }));
    return null;
  };

  let cached: number | null;
  try {
    cached = navigator.locks ? await navigator.locks.request(SITE_VISIT_KEY, reserve) : reserve();
  } catch {
    // 无法跨页去重时只展示 GET 的值。
    onVisits(siteVisits);
    return;
  }
  onVisits(cached ?? siteVisits);
  if (cached !== null) return;

  // 只向赞助 GET 已验证可达的主/备域发一次，非幂等 POST 不跨域重试。
  const res = await fetchSponsorCandidate(`${apiBase}/v1/site/visit`, DEFAULT_SPONSOR_FETCH_TIMEOUT_MS, undefined, fetchImpl, 'POST');
  const data = res.json as { ok?: boolean; siteVisits?: unknown } | null;
  const total = data?.ok === true && isVisitCount(data.siteVisits) ? data.siteVisits : undefined;
  if (total !== undefined) onVisits(total);
  try {
    if (total === undefined) localStorage.removeItem(SITE_VISIT_KEY);
    else localStorage.setItem(SITE_VISIT_KEY, JSON.stringify({ at: Date.now(), siteVisits: total }));
  } catch {
    // 请求期间存储权限或配额可能变化，不影响已显示的数字。
  }
}
