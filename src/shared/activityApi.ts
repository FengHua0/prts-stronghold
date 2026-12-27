import { createElement, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { loadStoredPlazaSession, PlazaApiError, requestJson, saveStoredPlazaSession, type PlazaSession } from './plazaApi';

export interface ActivitySummary {
  id: string;
  title: string;
  summary: string;
  rulesMd: string;
  prizeName: string;
  prizeCount: number;
  startsAt: string;
  endsAt: string;
  registerBefore: string | null;
  status: 'published' | 'drawing' | 'drawn';
  drawnAt: string | null;
  createdAt: string;
  entryCount: number;
  winnerCount?: number;
  winners?: string[];
  joined?: boolean;
  available?: number;
  stockSufficient?: boolean;
  myStatus?: 'entered' | 'awaiting_draw' | 'won' | 'not_won' | 'pending_code' | 'allocation_failed' | null;
  enteredAt?: string | null;
  meetsRegisterBefore?: boolean;
}

export interface ActivityPrize {
  activityId: string;
  activityTitle: string;
  prizeName: string;
  code: string | null;
  rewardStatus: 'pending_code' | 'assigned' | 'allocation_failed';
  emailStatus: 'pending' | 'sent' | 'failed';
  emailSentAt: string | null;
}

interface ActivityList { activities: ActivitySummary[]; serverTime: string }
interface MyActivities extends ActivityList { prizes: ActivityPrize[] }
interface Entry { ok: true; myStatus: 'entered'; enteredAt: string; duplicate: boolean; serverTime: string }
interface MailResult { ok: boolean; emailStatus: 'sent' | 'failed'; error?: string; serverTime: string }

function validate(valid: boolean): asserts valid {
  if (!valid) throw new PlazaApiError('活动数据异常，请重新加载', 502, 'invalid_activity_response');
}

export function serverOffset(serverTime: string, receivedAt = Date.now()) {
  const ms = Date.parse(serverTime);
  validate(Number.isFinite(ms));
  return ms - receivedAt;
}

function validActivity(a: ActivitySummary) {
  return a && typeof a.id === 'string' && !!a.id && typeof a.title === 'string'
    && typeof a.summary === 'string' && typeof a.rulesMd === 'string' && typeof a.prizeName === 'string'
    && Number.isInteger(a.prizeCount) && Number.isInteger(a.entryCount)
    && Date.parse(a.startsAt) < Date.parse(a.endsAt)
    && ['published', 'drawing', 'drawn'].includes(a.status)
    && (a.status !== 'drawn' || (!!a.drawnAt && Number.isFinite(Date.parse(a.drawnAt))
      && Array.isArray(a.winners) && a.winners.length === a.winnerCount && a.winners.every(name => typeof name === 'string')))
    && (a.myStatus == null || ['entered', 'awaiting_draw', 'won', 'not_won', 'pending_code', 'allocation_failed'].includes(a.myStatus));
}

const root = '/v1/activities';
const RESUME_COOLDOWN_MS = 15 * 60_000;
const OPEN_COOLDOWN_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const GUEST_CACHE_WINDOW_MS = (300 + 600) * 1000;
const activityPath = (id: string) => `${root}/${encodeURIComponent(id)}`;

function listOffset(serverTime: string, token?: string) {
  const offset = serverOffset(serverTime);
  // 游客缓存的 serverTime 是生成时刻，不能把整段缓存年龄加到开奖倒计时上。
  return !token && offset < 0 && offset >= -GUEST_CACHE_WINDOW_MS ? 0 : offset;
}

export async function fetchActivities(token?: string) {
  const data = await requestJson<ActivityList>(token ? root : `${root}?guest=1`, { token });
  validate(Array.isArray(data.activities) && data.activities.every(validActivity));
  return { ...data, offset: listOffset(data.serverTime, token) };
}

export async function fetchActivity(id: string, token?: string) {
  const data = await requestJson<{ activity: ActivitySummary; serverTime: string }>(`${activityPath(id)}${token ? '' : '?guest=1'}`, { token });
  validate(validActivity(data.activity) && data.activity.id === id);
  return { ...data, offset: listOffset(data.serverTime, token) };
}

export async function fetchMyActivities(token: string) {
  const data = await requestJson<MyActivities>(`${root}/me`, { token });
  validate(Array.isArray(data.activities) && data.activities.every(validActivity)
    && Array.isArray(data.prizes) && data.prizes.every(p => p && typeof p.activityId === 'string'
      && typeof p.activityTitle === 'string' && typeof p.prizeName === 'string'
      && (p.code == null || typeof p.code === 'string')
      && ['pending_code', 'assigned', 'allocation_failed'].includes(p.rewardStatus)
      && ['pending', 'sent', 'failed'].includes(p.emailStatus)));
  return { ...data, offset: serverOffset(data.serverTime) };
}

const postOptions = (token: string) => ({ method: 'POST' as const, token, body: {}, singleAttempt: true });

export async function enterActivity(id: string, token: string, isCurrent: () => boolean) {
  try {
    const data = await requestJson<Entry>(`${activityPath(id)}/enter`, postOptions(token));
    validate(data.ok && data.myStatus === 'entered' && typeof data.enteredAt === 'string' && typeof data.duplicate === 'boolean');
    return { entry: data, offset: serverOffset(data.serverTime) };
  } catch (error) {
    // 收不到有效回执不代表服务端没有写入；只查报名记录，不重放报名。
    if (!isCurrent() || !(error instanceof PlazaApiError) || (error.status > 0 && error.status < 500)) throw error;
    const mine = await fetchMyActivities(token);
    const activity = mine.activities.find(a => a.id === id);
    if (!activity?.myStatus) throw new PlazaApiError('尚未查到报名记录，请刷新核对后再试', 0, 'entry_unconfirmed');
    return { activity, offset: mine.offset };
  }
}

export async function resendActivityEmail(id: string, token: string) {
  const result = await requestJson<MailResult>(`${activityPath(id)}/resend-email`, postOptions(token));
  validate(typeof result.ok === 'boolean' && result.emailStatus === (result.ok ? 'sent' : 'failed'));
  return result;
}

export function activityPhase(a: ActivitySummary, now: number) {
  if (a.status === 'drawn') return 'ended';
  if (a.status === 'drawing' || now >= Date.parse(a.endsAt)) return 'waiting';
  return now < Date.parse(a.startsAt) ? 'upcoming' : 'open';
}

export function nextActivityRefresh(activities: ActivitySummary[], now: number) {
  let next = Infinity;
  for (const activity of activities) {
    if (activity.status !== 'published') continue;
    const end = Date.parse(activity.endsAt);
    if (end > now) next = Math.min(next, end);
  }
  return next + 1000 + Math.floor(Math.random() * 7001);
}

export function activityLabel(a: ActivitySummary, now: number): string {
  const phase = activityPhase(a, now);
  switch (a.myStatus) {
    case 'won': return '已中奖';
    case 'pending_code': return '奖码分配中';
    case 'allocation_failed': return '已中奖·发奖异常';
    case 'not_won': return '未中奖';
    case 'awaiting_draw': return '已截止·待开奖';
    case 'entered': return phase === 'open' ? '已报名' : '已截止·待开奖';
    default: return { ended: '已开奖', waiting: '已截止·待开奖', upcoming: '未开始', open: '报名中' }[phase];
  }
}

const errors: Record<string, string> = {
  registration_too_late: '不符合注册时间要求', user_banned: '账号已停用', email_required: '账号缺少注册邮箱',
  ineligible: '该账号不符合报名条件', activity_not_found: '活动不存在', activity_not_started: '活动尚未开始',
  activity_closed: '报名已截止', email_cooldown: '邮件发送过于频繁，请稍后再试', mail_quota: '邮件发送额度已用完，请稍后再试',
  no_assigned_prize: '奖码暂未分配，请联系管理员或稍后刷新', network_error: '网络连接失败，请检查网络后重新加载',
};

function errorText(error: unknown) {
  return error instanceof PlazaApiError ? errors[error.code] ?? error.message : '活动加载失败，请稍后重试';
}

export function sessionRejected(error: unknown): error is PlazaApiError {
  return error instanceof PlazaApiError && (error.status === 401 ||
    (error.status === 403 && (error.code === 'user_banned' || error.code === 'email_required')));
}

// 仅存活动 ID；用户奖品的已读集合与公共已读集合各自独立。
export function readActivityIds(key: string) {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(ids)) return new Set<string>(ids.filter(id => typeof id === 'string'));
  } catch { /* 禁用存储时仅在本窗口记忆。 */ }
  return new Set<string>();
}

function markIds(key: string, seen: Set<string>, ids: string[]) {
  if (ids.every(id => seen.has(id))) return;
  for (const id of ids) seen.add(id);
  try {
    localStorage.setItem(key, JSON.stringify([...seen]));
  } catch { /* 已读状态仍保留在内存。 */ }
}

const publicKey = 'prts.activity.seen';
type FeedState = {
  activities: ActivitySummary[];
  prizes: ActivityPrize[];
  offset: number;
  refreshAt: number;
  loading: boolean;
  busy: boolean;
  error: string;
  linkFailure?: { id: string; notFound: boolean; message: string };
  notice: string;
  unread: boolean;
  unreadResults: string[];
  newPrize: boolean;
};

// 一个 feed 只服务于一次登录。换号时 React 同步切换快照，退订同时使在途回包失效。
export class ActivityFeed {
  private state: FeedState = {
    activities: [], prizes: [], offset: 0, refreshAt: Infinity, loading: true, busy: false, error: '', notice: '',
    unread: false, unreadResults: [], newPrize: false,
  };
  private seq = 0;
  private lastAttempt = -Infinity;
  private lastSync = -Infinity;
  private notify!: () => void;
  private prizeView = false;
  private readonly seen = readActivityIds(publicKey);
  private readonly prizeKey: string;
  private readonly seenPrizes: Set<string>;
  private readonly resultKey: string;
  private readonly seenResults: Set<string>;

  constructor(readonly userId: string | undefined, private token: string | undefined, private expire: () => void, private enabled = true) {
    this.state.loading = enabled;
    this.prizeKey = `prts.activity.prizes.seen.${userId}`;
    this.seenPrizes = userId ? readActivityIds(this.prizeKey) : new Set();
    this.resultKey = `prts.activity.results.seen.${userId}`;
    this.seenResults = userId ? readActivityIds(this.resultKey) : new Set();
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.notify = notify;
    return () => {
      this.seq++;
      this.state = { ...this.state, activities: [], prizes: [], newPrize: false, unreadResults: [], unread: false };
    };
  };

  private update(patch: Partial<FeedState>) {
    this.state = { ...this.state, ...patch };
    this.notify();
  }

  private fail(error: unknown) {
    if (sessionRejected(error)) {
      this.seq++;
      this.prizeView = false;
      this.update({ activities: [], prizes: [], newPrize: false, unread: false, unreadResults: [], busy: false, loading: false, notice: '',
        error: error.status === 401 ? '登录已过期，请重新登录' : errorText(error) });
      this.expire();
      return;
    }
    this.update({ error: errorText(error), busy: false, loading: false });
  }

  private badges(activities: ActivitySummary[], now: number) {
    const unreadResults = activities.filter(a => this.userId && a.joined && a.status === 'drawn' && !this.seenResults.has(a.id))
      .map(a => a.id);
    return {
      unreadResults,
      unread: activities.some(a => activityPhase(a, now) === 'open' && !this.seen.has(a.id)),
      newPrize: !!this.userId && activities.some(a => (a.myStatus === 'won' || a.myStatus === 'pending_code' || a.myStatus === 'allocation_failed') && !this.seenPrizes.has(a.id)),
    };
  }

  markResultRead(id: string) {
    if (!this.state.unreadResults.includes(id)) return;
    markIds(this.resultKey, this.seenResults, [id]);
    this.update(this.badges(this.state.activities, Date.now() + this.state.offset));
  }

  markRead(prizes: boolean) {
    const { activities, offset } = this.state;
    const now = Date.now() + offset;
    if (prizes) markIds(this.prizeKey, this.seenPrizes, this.state.prizes.map(p => p.activityId));
    else markIds(publicKey, this.seen, activities.filter(a => activityPhase(a, now) === 'open').map(a => a.id));
    this.update(this.badges(activities, now));
  }

  setPrizeView(active: boolean) {
    this.prizeView = active;
    if (!active && this.state.prizes.length) this.update({ prizes: [] });
  }

  resume = () => {
    if (!document.hidden && (Date.now() >= this.state.refreshAt || Date.now() - this.lastAttempt >= RESUME_COOLDOWN_MS)) {
      void this.refresh();
    }
  };

  refreshOnOpen() {
    if (!this.state.loading && Date.now() - this.lastSync >= OPEN_COOLDOWN_MS) void this.refresh();
  }

  // 公告和活动列表独立缓存。单查只补入目标，不延长列表冷却或推迟已有的开奖提醒。
  async loadLinked(id: string) {
    if (!this.enabled || this.state.loading || this.state.busy || this.state.activities.some(a => a.id === id)) return;
    const seq = ++this.seq;
    this.update({ loading: true, linkFailure: undefined });
    let detail;
    try {
      detail = await fetchActivity(id, this.token);
    } catch (error) {
      if (seq !== this.seq) return;
      if (sessionRejected(error)) return this.fail(error);
      const notFound = error instanceof PlazaApiError && error.status === 404 && error.code === 'activity_not_found';
      return this.update({ loading: false, linkFailure: { id, notFound, message: notFound ? '该活动已下架' : errorText(error) } });
    }
    if (seq !== this.seq) return;
    const { activity, offset } = detail;
    const activities = [activity, ...this.state.activities];
    const now = Date.now() + offset;
    this.update({
      activities, offset, loading: false, ...this.badges(activities, now),
      refreshAt: Math.min(this.state.refreshAt, nextActivityRefresh([activity], now) - offset),
    });
  }

  refresh = async () => {
    if (!this.enabled || this.state.busy) return;
    const seq = ++this.seq;
    this.lastAttempt = Date.now();
    // 先消费到点的提醒；失败时仅保留后续活动的截止时间。
    const { refreshAt, activities: cached, offset: previousOffset } = this.state;
    this.update({ loading: true, error: '', linkFailure: undefined, notice: '', refreshAt: refreshAt > this.lastAttempt ? refreshAt
      : nextActivityRefresh(cached, this.lastAttempt + previousOffset) - previousOffset });
    // 鉴权失败立即撤销快照；普通错误须等另一条请求确认身份后才能显示。
    const checkSession = (error: unknown): never => {
      if (seq === this.seq && sessionRejected(error)) this.fail(error);
      throw error;
    };
    const [list, mine] = await Promise.allSettled([
      fetchActivities(this.token).catch(checkSession),
      this.prizeView && this.token ? fetchMyActivities(this.token).catch(checkSession) : null,
    ]);
    if (seq !== this.seq) return;
    if (list.status === 'rejected') return this.fail(list.reason);
    if (mine.status === 'rejected') return this.fail(mine.reason);
    const { activities, offset } = list.value;
    this.lastSync = Date.now();
    // 奖品请求可能跨过截止点才返回。按列表的生成时刻排定提醒，已到点的由 resume 补查一次。
    const listTime = this.token ? Date.parse(list.value.serverTime) : this.lastSync + offset;
    this.update({
      activities, offset, prizes: mine.value && this.prizeView ? mine.value.prizes : [], loading: false,
      refreshAt: nextActivityRefresh(activities, listTime) - offset,
      ...this.badges(activities, this.lastSync + offset),
    });
  };

  async submit(id: string, action: 'enter' | 'resend') {
    if (!this.enabled || !this.token || this.state.busy || this.state.loading) return;
    const seq = ++this.seq;
    const current = () => seq === this.seq;
    this.update({ busy: true, error: '', notice: '' });
    try {
      if (action === 'enter') {
        const result = await enterActivity(id, this.token, current);
        if (!current()) return;
        const activities = this.state.activities.map(a => {
          if (a.id !== id) return a;
          if (result.activity) return result.activity;
          const { myStatus, enteredAt, duplicate } = result.entry;
          return { ...a, joined: true, myStatus, enteredAt, entryCount: a.entryCount + (duplicate ? 0 : 1) };
        });
        this.update({ activities, offset: result.offset, busy: false, ...this.badges(activities, Date.now() + result.offset) });
      } else {
        const result = await resendActivityEmail(id, this.token);
        if (!current()) return;
        const prizes = this.state.prizes.map(p => p.activityId === id ? { ...p, emailStatus: result.emailStatus } : p);
        this.update({ prizes, busy: false, notice: result.ok ? '通知邮件已发送' : '邮件发送失败，仍可在此取码' });
      }
    } catch (error) {
      if (current()) this.fail(error);
    }
  }
}

export function useActivityCenter(session: PlazaSession | null, onSessionChange: (value: PlazaSession | null) => void, enabled = true) {
  const [open, setOpen] = useState(false);
  const [activityId, setActivityId] = useState<string>();
  const [tab, setTab] = useState<'all' | 'mine' | 'prizes'>('all');
  const userId = enabled ? session?.user.id : undefined;
  const token = enabled ? session?.token : undefined;
  // 四端已有公告中心监听跨窗口登录态，只消费同一份会话，避免二次触发广场全量同步。
  const expireSession = useCallback(() => {
    const stored = loadStoredPlazaSession();
    if (stored?.token === token) saveStoredPlazaSession(null);
    onSessionChange(stored?.token === token ? null : stored);
  }, [token, onSessionChange]);
  const feed = useMemo(() => new ActivityFeed(userId, token, expireSession, enabled), [userId, token, expireSession, enabled]);
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot, feed.snapshot);
  const prizes = open && tab === 'prizes' && !!userId;
  useEffect(() => {
    if (!enabled) return;
    const initial = window.setTimeout(feed.resume, 0);
    document.addEventListener('visibilitychange', feed.resume);
    window.addEventListener('online', feed.refresh);
    return () => {
      window.clearTimeout(initial);
      document.removeEventListener('visibilitychange', feed.resume);
      window.removeEventListener('online', feed.refresh);
    };
  }, [enabled, feed]);

  useEffect(() => {
    feed.setPrizeView(prizes);
    if (prizes && !document.hidden && !feed.snapshot().loading) void feed.refresh();
  }, [feed, prizes]);

  useEffect(() => {
    if (!enabled || state.busy || state.loading || !Number.isFinite(state.refreshAt)) return;
    // 远期仅本地唤醒，不提前请求。后台错过截止点由 resume 补一次。
    let timer: number;
    const arm = () => {
      const delay = state.refreshAt - Date.now();
      if (delay <= 0) feed.resume();
      else timer = window.setTimeout(arm, Math.min(!open && delay > DAY_MS ? delay - DAY_MS : delay, 2_147_483_647));
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [enabled, feed, open, state.refreshAt, state.loading, state.busy]);

  const hasResults = state.unreadResults.length > 0;
  const label = `活动中心${state.unread ? '，有新活动' : ''}${hasResults ? '，已开奖' : ''}${state.newPrize ? '，有新奖品' : ''}`;
  const dot = (type: 'activity' | 'prize') => createElement('i', {
    key: type, 'aria-hidden': true, 'data-unread': type,
    style: {
      position: 'absolute', right: 2, top: type === 'prize' && (state.unread || hasResults) ? 11 : 2,
      width: 6, height: 6, borderRadius: '50%',
      background: type === 'prize' ? 'var(--wp-yellow, var(--accent-endfield))' : 'var(--accent-crisis)',
    },
  });
  const openActivity = (id?: string | null) => {
    setActivityId(id ?? undefined);
    setTab('all');
    setOpen(true);
    feed.refreshOnOpen();
  };
  return {
    button: { title: label, 'aria-label': label, style: { position: 'relative' as const }, onClick: () => openActivity() },
    hasBadge: state.unread || hasResults || state.newPrize,
    dots: [(state.unread || hasResults) && dot('activity'), state.newPrize && dot('prize')],
    open: open && enabled, close: () => setOpen(false),
    tab, setTab, session, state, feed, activityId, openActivity, enabled, expireSession,
  };
}

export type ActivityCenter = ReturnType<typeof useActivityCenter>;
