import { createElement, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { loadStoredPlazaSession, PlazaApiError, requestJson, saveStoredPlazaSession, type PlazaSession } from './plazaApi';

export const announcementKinds = { general: '普通', update: '更新', activity: '活动', important: '重要' };
type Platform = 'win' | 'android' | 'all';
export interface Announcement {
  id: string;
  kind: keyof typeof announcementKinds;
  title: string;
  summary: string;
  bodyMd: string;
  pinned: boolean;
  nonDismissible: boolean;
  publishedAt: string | null;
  expiresAt: string | null;
  updatedAt: string;
  targetProduct: 'all' | 'stronghold' | 'telemetry' | 'plaza';
  targetPlatform: Platform | 'web';
  activityId?: string | null;
  actionUrl: string | null;
  actionLabel: string | null;
  readAt: string | null;
}

// 仅在该端从未收到过正式公告时使用。没有云端 ID，不向服务端提交这些操作。
function releaseNotice(platform: Platform): Announcement {
  const android = platform !== 'win';
  const win = platform !== 'android';
  return {
    id: `local-${platform}-3251`, kind: android ? 'important' : 'update',
    title: [android && 'Android v3.25.0 换签，升级前请先备份', win && 'Windows v3.25.1 修复 Mirror酱下载'].filter(Boolean).join(' / '),
    summary: '', bodyMd: [
      android && 'Android v3.25.0 更换了正式签名证书。使用 v3.2.5 及更早版本时，请先导出重要战报或截图留存，确认已保存到应用外，再卸载旧版并安装 v3.25.0。长图和文档无法恢复应用内全部记录。后续同签名版本可直接覆盖安装。',
      win && 'Windows 完整版和 Lite 已修复 Mirror酱下载跳转异常。退出程序后，在原目录替换旧 EXE，保留 PRTS-Data 文件夹即可沿用战报与收藏。',
    ].filter(Boolean).join('\n\n'),
    pinned: false, nonDismissible: android, publishedAt: null, expiresAt: null, updatedAt: '',
    targetProduct: 'all', targetPlatform: platform, actionUrl: null, actionLabel: null, readAt: null,
  };
}

const root = '/v1/announcements';
const RESUME_COOLDOWN_MS = 15 * 60_000;
const OPEN_COOLDOWN_MS = 5 * 60_000;
const validId = (id: string) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
const validTime = (value: string) => typeof value === 'string' && Number.isFinite(Date.parse(value));
function validRow(a: Announcement) {
  return a && validId(a.id) && Object.hasOwn(announcementKinds, a.kind)
    && typeof a.title === 'string' && !!a.title.trim() && typeof a.summary === 'string' && typeof a.bodyMd === 'string'
    && typeof a.nonDismissible === 'boolean' && typeof a.pinned === 'boolean'
    && ['all', 'stronghold', 'telemetry', 'plaza'].includes(a.targetProduct)
    && ['all', 'win', 'android', 'web'].includes(a.targetPlatform)
    && (a.activityId == null || validId(a.activityId))
    && validTime(a.updatedAt) && (a.publishedAt === null || validTime(a.publishedAt))
    && (a.readAt === null || validTime(a.readAt)) && (a.expiresAt === null || validTime(a.expiresAt))
    && (a.actionLabel === null || typeof a.actionLabel === 'string')
    && (a.actionUrl === null || (typeof a.actionUrl === 'string' && /^https:\/\/[^/\\\s]/.test(a.actionUrl)));
}

type Cache = {
  owner?: string;
  rows: Announcement[] | null;
  localRead: string[];
  hidden: string[];
  collapsed?: string;
};

function load(key: string, owner?: string): Cache | undefined {
  try {
    const data: Cache = JSON.parse(localStorage.getItem(key) || 'null');
    if (data && data.owner === owner && (data.rows === null || (Array.isArray(data.rows) && data.rows.every(validRow)))
      && Array.isArray(data.localRead) && Array.isArray(data.hidden)) return data;
  } catch { /* 缓存损坏或存储被禁用，仍可在线读取。 */ }
}

function clearAccount(key: string) {
  try {
    localStorage.removeItem(key);
  } catch { /* 无存储权限时只使用本次会话。 */ }
}

function validate(ok: boolean): asserts ok {
  if (!ok) throw new PlazaApiError('公告数据异常', 502, 'invalid_announcement');
}

function sessionRejected(error: unknown): error is PlazaApiError {
  return error instanceof PlazaApiError && (error.status === 401 ||
    (error.status === 403 && (error.code === 'user_banned' || error.code === 'email_required')));
}

type State = {
  items: Announcement[];
  banner?: Announcement;
  loading: boolean;
  busy: boolean;
  error: string;
  local: boolean;
};

export class AnnouncementFeed {
  private readonly product: string;
  private readonly key: string;
  private readonly accountKey: string;
  private readonly clearOnMount: boolean;
  private cache: Cache;
  private state: State;
  private seq = 0;
  private lastAttempt = -Infinity;
  private lastSync = -Infinity;
  private notify!: () => void;

  constructor(private platform: Platform, userId: string | undefined, private token: string | undefined,
    private expire: () => void, private enabled = true) {
    this.product = platform === 'all' ? 'all' : PRODUCT_BRAND.id;
    const prefix = `prts.announcements.${this.product}.${platform}`;
    this.accountKey = `${prefix}.account`;
    this.key = userId ? this.accountKey : `${prefix}.guest`;
    const cached = enabled ? load(this.key, userId) : undefined;
    this.clearOnMount = enabled && (!userId || !cached);
    this.cache = cached ?? { owner: userId, rows: enabled ? null : [], localRead: [], hidden: [] };
    this.state = { ...this.visible(), loading: enabled, busy: false, error: '' };
  }

  private visible() {
    const { rows, localRead, hidden, collapsed } = this.cache;
    const items = (rows ?? [releaseNotice(this.platform)])
      .filter(a => (!a.expiresAt || Date.parse(a.expiresAt) > Date.now()) && (a.nonDismissible || !hidden.includes(a.id)))
      .map(a => localRead.includes(a.id) ? { ...a, readAt: 'local' } : a);
    const lead = items.find(a => a.pinned || a.nonDismissible) ?? items[0];
    const banner = lead && `${lead.id}:${lead.updatedAt}` !== collapsed ? lead : undefined;
    return { items, banner, local: rows === null };
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.notify = notify;
    if (this.clearOnMount) clearAccount(this.accountKey);
    return () => { this.seq++; };
  };

  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  syncGuest = (event: StorageEvent) => {
    if (this.token || event.key !== this.key) return;
    const latest = load(this.key);
    if (!latest) return;
    this.cache = latest;
    this.update(this.visible());
  };

  private save({ localRead = [], hidden = [], ...patch }: Partial<Cache>) {
    // 另一标签的 storage 事件可能还在排队。基于最新快照追加本次操作，再按新列表清理失效标记。
    const latest = this.token ? this.cache : load(this.key) ?? this.cache;
    this.cache = { ...latest, ...patch,
      localRead: [...new Set([...latest.localRead, ...localRead])],
      hidden: [...new Set([...latest.hidden, ...hidden])] };
    if (this.cache.rows) {
      const visible = new Set(this.cache.rows.map(a => a.id));
      const dismissible = new Set(this.cache.rows.filter(a => !a.nonDismissible).map(a => a.id));
      this.cache.localRead = this.cache.localRead.filter(id => visible.has(id));
      this.cache.hidden = this.cache.hidden.filter(id => dismissible.has(id));
    }
    try {
      localStorage.setItem(this.key, JSON.stringify(this.cache));
    } catch { /* 空间不足时保留内存快照。 */ }
    this.update(this.visible());
  }

  collapse = () => {
    const a = this.state.banner;
    if (a) this.save({ collapsed: `${a.id}:${a.updatedAt}` });
  };

  private fail(error: unknown, writing = false) {
    if (this.token && sessionRejected(error)) {
      this.seq++;
      clearAccount(this.accountKey);
      this.cache = { rows: [], localRead: [], hidden: [] };
      this.update({ ...this.visible(), loading: false, busy: false, error: '请重新登录' });
      this.expire();
      return;
    }
    const protectedItem = error instanceof PlazaApiError && error.code === 'non_dismissible';
    this.update({ ...this.visible(), loading: false, busy: false, error: protectedItem ? '重要通知不可删除，请刷新公告'
      : writing ? '操作未确认，请刷新后重试' : '公告暂时无法刷新' });
  }

  resume = () => {
    if (!document.hidden && Date.now() - this.lastAttempt >= RESUME_COOLDOWN_MS) void this.refresh();
  };

  refreshOnOpen() {
    if (this.state.loading) return;
    if (Date.now() - this.lastSync >= OPEN_COOLDOWN_MS) void this.refresh();
    else this.update(this.visible());
  }

  refresh = async () => {
    if (!this.enabled || this.state.busy) return;
    const seq = ++this.seq;
    this.lastAttempt = Date.now();
    this.update({ loading: true, error: '' });
    try {
      const { announcements } = await requestJson<{ announcements: Announcement[] }>(
        `${root}?product=${this.product}&platform=${this.platform}${this.token ? '' : '&guest=1'}`, { token: this.token });
      if (seq !== this.seq) return;
      validate(Array.isArray(announcements) && announcements.every(validRow));
      this.lastSync = Date.now();
      // 已发布过的列表即使因删除、下架而变空，也不能复活内置公告。
      if (announcements.length || this.cache.rows !== null) this.save({ rows: announcements });
      this.update({ loading: false });
    } catch (error) {
      if (seq === this.seq) this.fail(error);
    }
  };

  async submit(action: 'read' | 'delete' | 'read-all', id?: string) {
    const { items, busy, loading, local } = this.state;
    if (!this.enabled || busy || loading) return;
    const ids = items.filter(a => (action === 'read-all' || a.id === id)
      && (action === 'delete' ? !a.nonDismissible : !a.readAt)).map(a => a.id);
    if (!ids.length) return;
    if (!this.token || local) {
      this.save(action === 'delete' ? { hidden: ids } : { localRead: ids });
      return;
    }
    const seq = ++this.seq;
    this.update({ busy: true, loading: false, error: '' });
    try {
      // 空 body 会标记全平台。只更新操作时可见的 ID，逐批应用已确认的结果。
      for (let i = 0; i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100);
        const all = action === 'read-all';
        const path = all ? 'read-all' : `${id}/${action}`;
        const result = await requestJson<{ ok: boolean; id: string; readAt: string; deletedAt: string; count: number; serverTime: string }>(
          `${root}/${path}`, { method: 'POST', token: this.token, singleAttempt: true, body: all ? { ids: batch } : {} });
        if (seq !== this.seq) return;
        validate(result.ok && (all ? Number.isInteger(result.count) && validTime(result.serverTime)
          : result.id === id && validTime(action === 'delete' ? result.deletedAt : result.readAt)));
        const rows = this.cache.rows!;
        this.save({ rows: action === 'delete' ? rows.filter(a => a.id !== id)
          : rows.map(a => batch.includes(a.id) ? { ...a, readAt: all ? result.serverTime : result.readAt } : a) });
      }
      this.update({ busy: false });
    } catch (error) {
      if (seq === this.seq) this.fail(error, true);
    }
  }
}

type SessionChange = (value: PlazaSession | null) => void;

function useCenterSession(session: PlazaSession | null, onSessionChange: SessionChange, enabled: boolean) {
  const token = session?.token;
  const wasEnabled = useRef(enabled);
  useEffect(() => {
    const reenabled = enabled && !wasEnabled.current;
    wasEnabled.current = enabled;
    if (!enabled) return;
    if (reenabled) {
      const stored = loadStoredPlazaSession();
      if (stored?.token !== token) onSessionChange(stored);
    }
    const syncSession = (event: StorageEvent) => {
      if (event.key === 'stronghold.plaza.auth.v1' || event.key === null) onSessionChange(loadStoredPlazaSession());
    };
    window.addEventListener('storage', syncSession);
    return () => window.removeEventListener('storage', syncSession);
  }, [enabled, token, onSessionChange]);
  return useCallback(() => {
    const stored = loadStoredPlazaSession();
    if (stored?.token === token) saveStoredPlazaSession(null);
    onSessionChange(stored?.token === token ? null : stored);
  }, [token, onSessionChange]);
}

export function usePlazaAnnouncements(session: PlazaSession | null, onSessionChange: SessionChange) {
  return useAnnouncementCenter('all', session, onSessionChange);
}

export function useAnnouncementCenter(platform: Platform, session: PlazaSession | null, onSessionChange: SessionChange, enabled = true) {
  const expireSession = useCenterSession(session, onSessionChange, enabled);
  const [open, setOpen] = useState(false);
  const [initialId, setInitialId] = useState<string>();
  const feed = useMemo(() => new AnnouncementFeed(platform, session?.user.id, session?.token, expireSession, enabled),
    [platform, session?.user.id, session?.token, expireSession, enabled]);
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot, feed.snapshot);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(feed.resume, 0);
    document.addEventListener('visibilitychange', feed.resume);
    window.addEventListener('online', feed.refresh);
    window.addEventListener('storage', feed.syncGuest);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', feed.resume);
      window.removeEventListener('online', feed.refresh);
      window.removeEventListener('storage', feed.syncGuest);
    };
  }, [enabled, feed]);

  const show = (id?: string) => {
    setInitialId(id);
    setOpen(true);
    feed.refreshOnOpen();
  };
  const unread = state.items.filter(a => !a.readAt).length;
  const label = `公告中心${unread ? `，${unread} 条未读` : ''}`;
  return {
    button: { title: label, 'aria-label': label, style: { position: 'relative' as const }, onClick: () => show() },
    badge: unread > 0 && createElement('i', { 'aria-hidden': true, 'data-unread': 'announcement',
      style: { position: 'absolute', right: 2, top: 2, width: 7, height: 7, borderRadius: '50%',
        background: 'var(--wp-yellow, var(--accent-endfield))' } }),
    open: enabled && open, initialId, show, close: () => setOpen(false), state, feed, isPlaza: platform === 'all',
  };
}

export type AnnouncementCenter = ReturnType<typeof useAnnouncementCenter>;
