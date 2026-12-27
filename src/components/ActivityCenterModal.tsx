import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarClock, Check, ChevronRight, Clock3, Copy, Eye, EyeOff, Gift, Mail, RefreshCw, Users } from 'lucide-react';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { activityLabel, activityPhase, type ActivityCenter, type ActivityPrize, type ActivitySummary } from '../shared/activityApi';
import { useEscapeLayer } from '../shared/escapeStack';
import { copyTextWithFallback } from '../shared/clipboard';
import anniversary from '../assets/activity/closure-anniversary.webp';
import christmas from '../assets/activity/closure-christmas.webp';
import newYear from '../assets/activity/closure-newyear.webp';
import standard1 from '../assets/activity/closure-std-1.webp';
import standard2 from '../assets/activity/closure-std-2.webp';
import './activityCenter.css';

const tabs = [['all', '全部活动'], ['mine', '我的活动'], ['prizes', '我的奖品']] as const;
const dates = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function activityArtwork({ id, title, summary }: Pick<ActivitySummary, 'id' | 'title' | 'summary'>) {
  const text = `${title} ${summary}`;
  if (/新年|春节|元旦|除夕|贺岁/.test(text)) return newYear;
  if (/圣诞|冬日|平安夜/.test(text)) return christmas;
  if (/周年|庆典|嘉年华|感谢祭/.test(text)) return anniversary;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  return hash & 1 ? standard1 : standard2;
}

function ActivityHeading({ activity, status }: { activity: ActivitySummary; status?: string }) {
  return <header className="ac-art ac-heading">
    <img src={activityArtwork(activity)} alt="" decoding="async" />
    {status && <span className="ac-status">{status}</span>}
    <h3>{activity.title}</h3>
  </header>;
}

function dateText(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dates.format(time) : '时间待确认';
}

export function countdown(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  const days = Math.floor(seconds / 86400);
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  return `${days ? `${days} 天 ` : ''}${clock.map(v => String(v).padStart(2, '0')).join(':')}`;
}

export const copyPrize = copyTextWithFallback;

function PrizeCode({ code }: { code: string }) {
  const [visible, setVisible] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const input = useRef<HTMLInputElement>(null);
  const toggle = visible ? '隐藏奖码' : '查看奖码';
  const copy = async () => {
    if (await copyPrize(code)) {
      setCopyState('copied');
    } else if (copyState === 'manual') {
      input.current?.select();
    } else {
      setVisible(true);
      setCopyState('manual');
    }
  };
  useLayoutEffect(() => {
    if (copyState === 'manual') input.current!.select();
  }, [copyState]);

  return <>
    <div className="ac-code">
      <input ref={input} readOnly aria-label="我的奖码" value={visible ? code : '••••  ••••  ••••'} />
      <button type="button" title={toggle} aria-label={toggle} onClick={() => { setVisible(!visible); setCopyState('idle'); }}>
        {visible ? <EyeOff size={17} /> : <Eye size={17} />}
      </button>
      <button type="button" title="复制奖码" aria-label="复制奖码" onClick={copy}><Copy size={17} /></button>
    </div>
    {copyState !== 'idle' && <p role="status">{copyState === 'copied' ? '奖码已复制' : '剪贴板受限，请手动全选复制'}</p>}
  </>;
}

export function PrizeDetail({ prize, busy, resend }: { prize: ActivityPrize; busy: boolean; resend(): void }) {
  const code = prize.rewardStatus === 'assigned' && prize.code;
  return (
    <article className="ac-body">
      <span className="ac-status">{code ? '已中奖' : prize.rewardStatus === 'pending_code' ? '奖码分配中' : '已中奖·发奖异常'}</span>
      <h3>{prize.activityTitle}</h3>
      <strong className="ac-reward"><Gift size={18} />{prize.prizeName}</strong>
      {!code ? <p>{prize.rewardStatus === 'pending_code' ? '已中奖，请稍后刷新查看奖码。' : '奖码暂未分配，请联系管理员或稍后刷新'}</p> : <>
        <PrizeCode code={code} />
        {prize.emailStatus === 'failed' ? <>
          <p>邮件通知失败，仍可在此查看和复制奖码。</p>
          <button type="button" onClick={resend} disabled={busy}><Mail size={15} />重发通知邮件</button>
        </> : <p>{prize.emailStatus === 'sent' ? '中奖通知已发送至注册邮箱' : '邮件通知待发送'}</p>}
      </>}
    </article>
  );
}

export function ActivityDetail({ activity: a, now, busy, enter, showPrizes }: {
  activity: ActivitySummary; now: number; busy: boolean; enter(): void; showPrizes(): void;
}) {
  const phase = activityPhase(a, now);
  const won = a.myStatus === 'won' || a.myStatus === 'pending_code' || a.myStatus === 'allocation_failed';
  const eligible = !a.myStatus && a.meetsRegisterBefore !== false;
  const until = phase === 'upcoming' ? a.startsAt : a.endsAt;
  return <>
    <article className="ac-body">
      <ActivityHeading activity={a} status={activityLabel(a, now)} />
      {a.status === 'drawn' && <section className="ac-results">
        <strong>已开奖 · 共 {a.entryCount} 人参与 · 抽取 {a.winnerCount} 人</strong>
        {a.drawnAt && <div className="ac-meta">开奖时间：{dateText(a.drawnAt)}</div>}
        {a.myStatus === 'won' && <p>恭喜中奖！请前往「我的奖品」查看并复制奖码。</p>}
        {a.myStatus === 'pending_code' && <p>恭喜中奖！奖码分配中，请稍后查看「我的奖品」。</p>}
        {a.myStatus === 'not_won' && <p>本次未中奖，感谢参与，祝下次好运！</p>}
        {!!a.winners?.length && <><h4>中奖公示</h4><p>{a.winners.join('、')}</p></>}
      </section>}
      {a.summary && <p>{a.summary}</p>}
      <strong className="ac-reward"><Gift size={18} />{a.prizeName} × {a.prizeCount}</strong>
      <div className="ac-meta"><CalendarClock size={16} /><span>{dateText(a.startsAt)} 至 {dateText(a.endsAt)}</span></div>
      {a.status !== 'drawn' && <div className="ac-meta"><Users size={16} />已有 {a.entryCount} 人报名</div>}
      {a.available !== undefined && <div className="ac-meta">可用奖码：{a.available} 枚{a.stockSufficient ? '' : ' · 待补充'}</div>}
      {a.registerBefore && <div className="ac-meta">限 {dateText(a.registerBefore)} 前注册的账号参与</div>}
      {a.enteredAt && <div className="ac-meta">报名时间：{dateText(a.enteredAt)}</div>}
      {a.rulesMd && <><h4>活动规则</h4><div className="ac-rules">{a.rulesMd}</div></>}
    </article>
    <footer className="ac-actions">
      {phase === 'upcoming' || phase === 'open' ? (
        <span className="ac-timer"><Clock3 size={15} />距{phase === 'open' ? '截止' : '开始'} {countdown(Date.parse(until) - now)}</span>
      ) : <strong>{activityLabel(a, now)}</strong>}
      {won && <button type="button" disabled={busy} onClick={showPrizes}><Gift size={15} />我的奖品</button>}
      {phase === 'open' && (eligible
        ? <button type="button" className="ac-primary" disabled={busy} onClick={enter}>参与报名</button>
        : <strong>{a.myStatus ? activityLabel(a, now) : '不符合注册时间要求'}</strong>)}
    </footer>
  </>;
}

function useNarrowLayout() {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 767.98px)').matches);
  useLayoutEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const update = () => setNarrow(!media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

export default function ActivityCenterModal({ center, onRequireAuth }: {
  center: ActivityCenter; onRequireAuth(hint: string): void;
}) {
  const { feed, state, session, tab, setTab, close } = center;
  const { activities, prizes, offset, loading, error, busy } = state;
  const [selectedId, setSelectedId] = useState(center.activityId);
  const [detail, setDetail] = useState(!!center.activityId);
  const [confirmation, setConfirmation] = useState<{ feed: typeof feed; id: string }>();
  const [clock, setClock] = useState(Date.now);
  const narrow = useNarrowLayout();
  const now = clock + offset;
  const isPrize = tab === 'prizes';
  const needsLogin = !session && tab !== 'all';
  const rows = isPrize ? prizes.map(prize => ({
    prize, id: prize.activityId, title: prize.activityTitle, prizeName: prize.prizeName,
    label: prize.rewardStatus === 'pending_code' ? '奖码分配中' : prize.rewardStatus === 'assigned' && prize.code ? '已中奖' : '发奖异常',
  })) : activities.filter(a => tab === 'all' || a.myStatus).map(activity => ({
    activity, id: activity.id, title: activity.title, prizeName: activity.prizeName, label: activityLabel(activity, now),
  }));
  const linked = !!center.activityId && selectedId === center.activityId && tab === 'all';
  const selected = rows.find(row => row.id === selectedId) ?? (linked ? undefined : rows[0]);
  const linkFailure = linked && state.linkFailure?.id === selectedId ? state.linkFailure : undefined;
  const lookupId = linked && !selected && !linkFailure && !error ? selectedId : undefined;
  const activity = selected && 'activity' in selected ? selected.activity : null;
  const showDetail = detail && !!selected && !needsLogin;
  const processing = loading || busy || !!lookupId;
  const goBack = () => setDetail(false);
  useEscapeLayer(narrow && showDetail, 165, goBack, { allowMouseBack: true });
  useLayoutEffect(() => setConfirmation(undefined), [feed]);
  useEffect(() => {
    if (lookupId && !loading && !busy) void feed.loadLinked(lookupId);
  }, [feed, lookupId, loading, busy]);
  useLayoutEffect(() => {
    if (linked && selected && !narrow) document.querySelector('.ac-list [aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [linked, selected?.id, narrow]);

  useEffect(() => {
    setClock(Date.now());
    if (isPrize || !activities.some(a => a.status === 'published' && Date.parse(a.endsAt) > Date.now() + offset)) return;
    let timer: number;
    const tick = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      setClock(Date.now());
      timer = window.setTimeout(tick, 1000);
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [activities, isPrize, offset]);

  const hasUnreadList = tab === 'all' && !!selected && state.unread;
  const viewedId = (!narrow || showDetail) && activity?.status === 'drawn' ? activity.id : undefined;
  useEffect(() => {
    if (!loading && !error && (hasUnreadList || (isPrize && prizes.length && state.newPrize))) feed.markRead(isPrize);
  }, [feed, hasUnreadList, isPrize, prizes, loading, error, state.newPrize]);
  useEffect(() => {
    if (!viewedId || !state.unreadResults.includes(viewedId)) return;
    const mark = () => { if (!document.hidden) feed.markResultRead(viewedId); };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [feed, viewedId, state.unreadResults]);

  const enter = (activity: ActivitySummary) => {
    setSelectedId(activity.id);
    if (!session) onRequireAuth('登录后返回本期活动，确认后再报名。');
    else setConfirmation({ feed, id: activity.id });
  };
  const showPrizes = (activity: ActivitySummary) => {
    setSelectedId(activity.id);
    setTab('prizes');
    setDetail(true);
  };
  const cancel = () => setConfirmation(undefined);
  const submit = (activity: ActivitySummary) => {
    cancel();
    if (activityPhase(activity, Date.now() + offset) === 'open') void feed.submit(activity.id, 'enter');
    else void feed.refresh();
  };

  return <>
    <DesktopDialog title="活动中心" dialogClassName="ac-dialog" contentClassName="ac-content" onClose={close}>
      <nav className="ac-tabs" aria-label="活动分类">
        {tabs.map(([id, title]) => (
          <button type="button" key={id} aria-pressed={tab === id} disabled={processing}
            onClick={() => { setTab(id); setDetail(false); setSelectedId(undefined); }}>
            {title}{id === 'prizes' && state.newPrize && <i aria-label="有新奖品" className="ac-dot" />}
          </button>
        ))}
        <button type="button" title="刷新活动" aria-label="刷新活动" disabled={processing} onClick={feed.refresh}><RefreshCw size={16} /></button>
      </nav>
      {error && <div role="alert" className="ac-message">{error}
        <button type="button" onClick={feed.refresh} disabled={processing}>重新加载</button>
      </div>}
      {state.notice && <div role="status" className="ac-message">{state.notice}</div>}
      {needsLogin ? <div className="ac-empty">
        <Gift size={32} />登录后查看{isPrize ? '我的奖品' : '我的活动'}
        <button type="button" className="ac-primary" onClick={() => onRequireAuth('登录后查看本账号的报名记录和奖品。')}>登录 / 注册</button>
      </div> : !selected ? <div className="ac-empty" role="status">
        <Gift size={32} />{loading || lookupId ? '正在加载…' : error ? '暂时无法获取活动' : linkFailure?.message ?? { all: '暂无活动', mine: '还没有报名活动', prizes: '暂无奖品' }[tab]}
        {linkFailure && !linkFailure.notFound && <button type="button" onClick={() => void feed.loadLinked(linkFailure.id)}>重新加载</button>}
        {linked && !processing && <button type="button" onClick={() => { setSelectedId(undefined); setDetail(false); }}>查看全部活动</button>}
      </div> : <div className="ac-columns" data-detail={showDetail}>
        <div className="ac-list">
          {rows.map(row => <button type="button" key={row.id} aria-current={selected.id === row.id}
            className={'activity' in row ? 'ac-art' : undefined}
            onClick={() => { setSelectedId(row.id); setDetail(true); }}>
            {'activity' in row && <img src={activityArtwork(row.activity)} alt="" loading="lazy" decoding="async" />}
            <span className="ac-status">{row.label}
              {'activity' in row && state.unreadResults.includes(row.id) && <i className="ac-dot ac-result-dot" aria-label="开奖未读" />}
            </span>
            <strong>{row.title}</strong><small>{row.prizeName}</small><ChevronRight size={16} />
          </button>)}
        </div>
        {(!narrow || showDetail) && <section className="ac-detail" key={selected.id}>
          <button type="button" className="ac-back" onClick={goBack}><ArrowLeft size={16} />返回列表</button>
          {'prize' in selected
            ? <PrizeDetail prize={selected.prize} busy={processing} resend={() => void feed.submit(selected.id, 'resend')} />
            : <ActivityDetail activity={selected.activity} now={now} busy={processing || !!error}
              enter={() => enter(selected.activity)} showPrizes={() => showPrizes(selected.activity)} />}
        </section>}
      </div>}
    </DesktopDialog>
    {session && activity && confirmation?.feed === feed && confirmation.id === activity.id && !activity.myStatus &&
    <DesktopDialog title="确认报名" dialogClassName="ac-dialog ac-confirm" contentClassName="ac-content" onClose={cancel} escapePriority={190}>
      <div className="ac-body">
        <ActivityHeading activity={activity} />
        <strong className="ac-reward"><Gift size={18} />{activity.prizeName} × {activity.prizeCount}</strong>
        <p>当前账号：{session.user.nickname}（{session.user.email}）</p>
        <p>每账号仅限一次，截止统一随机开奖。</p>
      </div>
      <footer className="ac-actions">
        <button type="button" onClick={cancel}>取消</button>
        <button type="button" className="ac-primary" onClick={() => submit(activity)}
          disabled={processing || !!error || activity.meetsRegisterBefore === false || activityPhase(activity, now) !== 'open'}>
          <Check size={16} />{activityPhase(activity, now) === 'open' ? '确认报名' : '已截止'}
        </button>
      </footer>
    </DesktopDialog>}
  </>;
}
