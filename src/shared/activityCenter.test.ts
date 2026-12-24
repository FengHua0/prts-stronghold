import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import test, { type TestContext } from 'node:test';
import { buildSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActivityFeed, activityLabel, activityPhase, enterActivity, fetchActivities, fetchActivity,
  fetchMyActivities, nextActivityRefresh, readActivityIds, resendActivityEmail, serverOffset, type ActivityPrize, type ActivitySummary,
} from './activityApi';
import { PlazaApiError } from './plazaApi';

register(`data:text/javascript,${encodeURIComponent(`
  export function load(url, context, next) {
    if (url.endsWith('.webp')) return { format: 'module', source: 'export default ' + JSON.stringify(url), shortCircuit: true };
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
  }
`)}`, import.meta.url);
const { ActivityDetail, PrizeDetail, activityArtwork, copyPrize, countdown } = await import('../components/ActivityCenterModal');
const serverTime = '2026-12-24T00:00:00.000Z';
const now = Date.parse(serverTime);
const activity: ActivitySummary = {
  id: 'a1', title: '冬日活动', summary: '报名抽奖', rulesMd: '一人一次\n随机开奖', prizeName: '兑换券',
  prizeCount: 5, entryCount: 8, status: 'published', startsAt: '2026-12-23T00:00:00Z',
  endsAt: '2026-12-25T00:00:00Z', createdAt: '2026-12-20T00:00:00Z', drawnAt: null, registerBefore: null,
  stockSufficient: true,
};
const winner: ActivitySummary = { ...activity, id: 'win', myStatus: 'won', status: 'completed' };
const prize: ActivityPrize = {
  activityId: winner.id, activityTitle: winner.title, prizeName: winner.prizeName, rewardStatus: 'assigned',
  emailStatus: 'failed', code: 'TEST-ONLY-PRIVATE-CODE', emailSentAt: null,
};
const list = { activities: [activity, winner], serverTime };
const mine = { activities: [winner], prizes: [prize], serverTime };
const entered = { ok: true, myStatus: 'entered', enteredAt: serverTime, duplicate: false, serverTime };
const noop = () => {};

test('节日图按标题或摘要匹配，常规图按活动 ID 固定且两种背影均可选', () => {
  for (const [name, keywords] of [
    ['newyear', ['新年', '春节', '元旦', '除夕', '贺岁']],
    ['christmas', ['圣诞', '冬日', '平安夜']],
    ['anniversary', ['周年', '庆典', '嘉年华', '感谢祭']],
  ] as const) {
    for (const keyword of keywords) {
      for (const field of ['title', 'summary']) {
        const url = activityArtwork({ ...activity, title: '常规', [field]: `本期${keyword}抽奖` });
        assert.ok(url.endsWith(`/closure-${name}.webp`), url);
      }
    }
  }
  const regular = { ...activity, title: '常规' };
  assert.equal(activityArtwork(regular), activityArtwork({ ...regular, title: '改标题' }));
  assert.deepEqual(new Set(['act-1', 'act-2'].map(id => activityArtwork({ ...regular, id }).split('/').pop())),
    new Set(['closure-std-1.webp', 'closure-std-2.webp']));
});

test('仅对最近的有效开始或截止时间错峰 100 到 600 毫秒，已结束和空列表不轮询', t => {
  const future = { ...activity, startsAt: new Date(now + 1000).toISOString() };
  const random = t.mock.method(Math, 'random', () => 0);
  assert.equal(nextActivityRefresh([activity, future, winner], now), now + 1100);
  random.mock.mockImplementation(() => 0.999999);
  assert.equal(nextActivityRefresh([future], now + 1000), Date.parse(future.endsAt) + 600);
  assert.equal(nextActivityRefresh([future], Date.parse(future.endsAt)), Infinity);
  assert.equal(nextActivityRefresh([winner], now), Infinity);
  assert.equal(nextActivityRefresh([], now), Infinity);
});

function useStore(t: TestContext) {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return values;
}

test('列表、单条、本人记录和通知均使用活动契约和对应身份', async t => {
  const requests: [string, string, string | null, BodyInit | null | undefined][] = [];
  const responses = [list, { activity, serverTime }, mine, { ok: true, emailStatus: 'sent', serverTime }];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push([new URL(url).pathname, init.method!, new Headers(init.headers).get('Authorization'), init.body]);
    return Response.json(responses.shift());
  });
  assert.deepEqual((await fetchActivities()).activities, list.activities);
  assert.deepEqual((await fetchActivity('a1', 'one')).activity, activity);
  assert.deepEqual((await fetchMyActivities('one')).prizes, [prize]);
  assert.equal((await resendActivityEmail('win', 'one')).emailStatus, 'sent');
  assert.deepEqual(requests, [
    ['/v1/activities', 'GET', null, undefined], ['/v1/activities/a1', 'GET', 'Bearer one', undefined],
    ['/v1/activities/me', 'GET', 'Bearer one', undefined], ['/v1/activities/win/resend-email', 'POST', 'Bearer one', '{}'],
  ]);
});

test('拒绝非法时间、错误列表、错位详情和无效奖码类型，不以空态替代异常', async t => {
  const invalid = [
    { ...list, serverTime: 'invalid' }, { serverTime, activities: [{}] },
    { serverTime, activity }, { ...mine, prizes: [{ ...prize, code: 123 }] },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(invalid.shift()));
  await assert.rejects(fetchActivities(), PlazaApiError);
  await assert.rejects(fetchActivities(), PlazaApiError);
  await assert.rejects(fetchActivity('other'), PlazaApiError);
  await assert.rejects(fetchMyActivities('one'), PlazaApiError);
});

test('服务端校时后事件按精确截止时间关门，本地只推到待开奖', () => {
  const local = now + 3 * 86400000;
  assert.equal(activityPhase(activity, local + serverOffset(serverTime, local)), 'open');
  assert.equal(countdown(86400001), '1 天 00:00:01');
  assert.equal(countdown(1), '00:00:01');
  assert.equal(activityPhase(activity, Date.parse(activity.startsAt) - 1), 'upcoming');
  assert.equal(activityLabel({ ...activity, myStatus: 'entered' }, Date.parse(activity.endsAt)), '已截止·待开奖');
  assert.equal(activityLabel(activity, now + 9 * 86400000), '已截止·待开奖');
});

test('公共已读跨账号，中奖提示按用户隔离；未打开奖品页不拉码，关页即清空，存储只含 ID', async t => {
  const store = useStore(t);
  let privateGets = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/me')) { privateGets++; return Response.json(mine); }
    return Response.json(list);
  });
  const one = new ActivityFeed('a', 'one', noop);
  one.subscribe(noop);
  await one.refresh();
  assert.equal(privateGets, 0);
  assert.equal(one.snapshot().unread, true);
  one.markRead(false);
  assert.equal(one.snapshot().newPrize, true);
  one.setPrizeView(true);
  await one.refresh();
  assert.equal(one.snapshot().prizes[0].code, prize.code);
  one.markRead(true);
  assert.equal(one.snapshot().newPrize, false);
  one.setPrizeView(false);
  assert.deepEqual(one.snapshot().prizes, []);
  assert.deepEqual([...store.values()], ['["a1"]', '["win"]']);
  for (const user of ['b', 'a']) {
    const next = new ActivityFeed(user, 'token', noop);
    next.subscribe(noop);
    await next.refresh();
    assert.equal(next.snapshot().unread, false);
    assert.equal(next.snapshot().newPrize, user !== 'a');
  }
  store.set('bad', '{');
  assert.equal(readActivityIds('bad').size, 0);
});

test('报名超时或快速断连：仅一次 POST，再以本人记录核对；没有记录不报成功', async t => {
  const calls: string[] = [];
  const errors = [new DOMException('timed out', 'TimeoutError'), new TypeError('Failed to fetch')];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    if (init.method === 'POST') {
      assert.equal(init.body, '{}');
      throw errors.shift();
    }
    return Response.json({ serverTime, activities: errors.length ? [{ ...activity, myStatus: 'entered' }] : [], prizes: [] });
  });
  assert.equal((await enterActivity(activity.id, 'one', () => true)).activity?.myStatus, 'entered');
  await assert.rejects(enterActivity(activity.id, 'one', () => true), { code: 'entry_unconfirmed' });
  const pair = ['POST /v1/activities/a1/enter', 'GET /v1/activities/me'];
  assert.deepEqual(calls, [...pair, ...pair]);
});

test('连续确认锁定同一次报名；201 首次和 200 已报名均正确更新人数', async t => {
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json(list);
    posts++;
    return Response.json({ ...entered, duplicate: posts === 2 }, { status: posts === 1 ? 201 : 200 });
  });
  const feed = new ActivityFeed('a', 'one', noop);
  feed.subscribe(noop);
  for (const count of [9, 8]) {
    await feed.refresh();
    await Promise.all([feed.submit('a1', 'enter'), feed.submit('a1', 'enter')]);
    assert.equal(feed.snapshot().activities[0].myStatus, 'entered');
    assert.equal(feed.snapshot().activities[0].entryCount, count);
  }
  assert.equal(posts, 2);
});

test('切号使旧会话的私有回包和迟到的 401 失效，新账号快照不受影响', async t => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let expired = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('Authorization');
    if (auth === 'Bearer new') return Response.json({ activities: [], serverTime });
    await pending;
    if (auth === 'Bearer expired') return Response.json({ error: 'unauthorized' }, { status: 401 });
    return Response.json(url.endsWith('/me') ? mine : list);
  });
  const previous = ['old', 'expired'].map(async token => {
    const old = new ActivityFeed('a', token, () => { expired = true; });
    const detach = old.subscribe(noop);
    old.setPrizeView(true);
    const get = old.refresh();
    detach();
    await get;
    assert.deepEqual(old.snapshot().prizes, []);
    assert.deepEqual(old.snapshot().activities, []);
  });
  const next = new ActivityFeed('b', 'new', noop);
  next.subscribe(noop);
  await next.refresh();
  release();
  await Promise.all(previous);
  assert.equal(expired, false);
  assert.deepEqual(next.snapshot().prizes, []);
  assert.equal(next.snapshot().newPrize, false);
});

test('当前 401 清除奖品、报名和提示；429 只提示限流，保留站内奖码', async t => {
  const responses = ['email_cooldown', 'mail_quota', 'unauthorized'];
  let expired = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET') return Response.json(url.endsWith('/me') ? mine : list);
    const error = responses.shift();
    return Response.json({ error, serverTime }, { status: error === 'unauthorized' ? 401 : 429 });
  });
  const feed = new ActivityFeed('a', 'one', () => { expired = true; });
  feed.subscribe(noop);
  feed.setPrizeView(true);
  await feed.refresh();
  for (const message of [/频繁/, /额度/]) {
    await feed.submit('win', 'resend');
    assert.match(feed.snapshot().error, message);
    assert.equal(feed.snapshot().prizes[0].code, prize.code);
  }
  await feed.submit('win', 'resend');
  assert.equal(expired, true);
  assert.deepEqual(feed.snapshot().prizes, []);
  assert.deepEqual(feed.snapshot().activities, []);
  assert.equal(feed.snapshot().newPrize, false);
});

test('列表先报 500 不能遮蔽 /me 的 401 或账号级 403，失效立即清掉已有奖码和角标', async t => {
  let failure = '';
  let rejectMine!: () => void;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!failure) return Response.json(url.endsWith('/me') ? mine : list);
    if (!url.endsWith('/me')) return Response.json({ error: 'server_error' }, { status: 500 });
    await new Promise<void>(resolve => { rejectMine = resolve; });
    return Response.json({ error: failure }, { status: failure === 'unauthorized' ? 401 : 403 });
  });
  for (const code of ['unauthorized', 'user_banned', 'email_required']) {
    failure = '';
    const expire = t.mock.fn();
    const feed = new ActivityFeed('a', 'one', expire);
    feed.subscribe(noop);
    feed.setPrizeView(true);
    await feed.refresh();
    assert.equal(feed.snapshot().newPrize, true);
    assert.equal(feed.snapshot().prizes[0].code, prize.code);
    failure = code;
    const refresh = feed.refresh();
    await new Promise(resolve => setImmediate(resolve));
    rejectMine();
    await refresh;
    assert.equal(expire.mock.callCount(), 1);
    assert.deepEqual(feed.snapshot().activities, []);
    assert.deepEqual(feed.snapshot().prizes, []);
    assert.equal(feed.snapshot().newPrize, false);
    assert.equal(feed.snapshot().loading, false);
  }
});

test('报名资格和未分码 403 保留登录及其他奖品，账号级 403 才清除', async t => {
  const expire = t.mock.fn();
  const feed = new ActivityFeed('a', 'one', expire);
  feed.subscribe(noop);
  feed.setPrizeView(true);
  let code = '';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => init.method === 'POST'
    ? Response.json({ error: code }, { status: 403 }) : Response.json(url.endsWith('/me') ? mine : list));
  await feed.refresh();
  for (code of ['registration_too_late', 'ineligible', 'no_assigned_prize']) {
    await feed.submit('a1', code === 'no_assigned_prize' ? 'resend' : 'enter');
    assert.equal(expire.mock.callCount(), 0);
    assert.equal(feed.snapshot().prizes[0].code, prize.code);
    assert.equal(feed.snapshot().newPrize, true);
  }
  code = 'user_banned';
  await feed.submit('a1', 'enter');
  assert.equal(expire.mock.callCount(), 1);
  assert.deepEqual(feed.snapshot().prizes, []);
  assert.deepEqual(feed.snapshot().activities, []);
});

test('真实 Hook：后台切号恢复不受前账号节流，禁用清空快照，重启用只请求存储中的新账号', t => {
  const probe = String.raw`
    import React, { act, useState, useCallback } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useActivityCenter } from './activityApi';
    import { loadStoredPlazaSession, saveStoredPlazaSession } from './plazaApi';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      const root = createRoot(document.getElementById('app'));
      const check = (ok, name) => { if (!ok) throw Error(name + ': ' + JSON.stringify(requests)); };
      const session = id => ({token:id, user:{id,nickname:id,email:id+'@example.invalid'}, expiresAt:'2099-01-01T00:00:00Z'});
      const requests = [], switches = [];
      let center, setEnabled, hidden = false;
      Object.defineProperty(document, 'hidden', {get:() => hidden});
      const settle = () => act(async () => { await new Promise(r => setTimeout(r, 15)); });
      window.fetch = async (url, init) => {
        requests.push(init.headers.Authorization);
        return Response.json(url.endsWith('/me') ? ${JSON.stringify(mine)} : ${JSON.stringify(list)});
      };
      function Probe() {
        const [account, setAccount] = useState(loadStoredPlazaSession);
        const [enabled, toggle] = useState(true);
        setEnabled = toggle;
        const switchAccount = useCallback(next => { switches.push(next.token); setAccount(next); }, []);
        center = useActivityCenter(account, switchAccount, enabled);
        return null;
      }
      saveStoredPlazaSession(session('one'));
      await act(async () => root.render(<Probe/>));
      await settle();
      check(requests.join() === 'Bearer one' && !center.state.loading, 'initial');
      hidden = true;
      await act(async () => {
        saveStoredPlazaSession(session('two'));
        window.dispatchEvent(new StorageEvent('storage',{key:'stronghold.plaza.auth.v1'}));
      });
      await settle();
      check(switches.join() === 'two' && requests.length === 1 && center.state.loading, 'background');
      hidden = false;
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await settle();
      check(requests.join() === 'Bearer one,Bearer two' && !center.state.loading, 'resume');
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      check(requests.length === 2, 'normal throttle');
      await act(async () => { center.button.onClick(); center.setTab('prizes'); });
      await settle();
      check(center.state.prizes.length === 1 && center.state.newPrize, 'prize');
      const previous = center.feed;
      await act(async () => setEnabled(false));
      check(!center.open && !center.state.prizes.length && !center.state.newPrize &&
        !center.state.activities.length && !previous.snapshot().prizes.length, 'disabled');
      requests.length = 0;
      saveStoredPlazaSession(session('three'));
      await act(async () => setEnabled(true));
      await settle();
      check(switches.join() === 'two,three' && !center.state.loading &&
        requests.join() === 'Bearer three,Bearer three', 'reenable');
      const near = {...${JSON.stringify(activity)}, id:'win', endsAt:new Date(${now}+100).toISOString(), myStatus:'entered'};
      let drawn = false;
      const paths = [];
      window.fetch = async url => {
        paths.push(new URL(url).pathname);
        const personal = url.endsWith('/me');
        return Response.json(drawn ? (personal ? ${JSON.stringify(mine)} : ${JSON.stringify({ ...list, activities: [winner] })})
          : {serverTime:'${serverTime}', activities:[near], prizes:[]});
      };
      await act(async () => { await center.feed.refresh(); });
      check(!center.state.newPrize && !center.state.prizes.length, 'before boundary');
      paths.length = 0;
      drawn = true;
      await act(async () => { await new Promise(r => setTimeout(r, 800)); });
      check(paths.join() === '/v1/activities,/v1/activities/me' && center.state.newPrize &&
        center.state.prizes[0].code === '${prize.code}', 'automatic prize update');
      drawn = false;
      await act(async () => { await center.feed.refresh(); });
      paths.length = 0;
      hidden = true;
      await act(async () => { await new Promise(r => setTimeout(r, 800)); });
      check(!paths.length, 'no hidden draw polling');
      drawn = true;
      hidden = false;
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      check(paths.length === 2 && center.state.newPrize, 'missed boundary bypasses throttle');
      await act(async () => root.unmount());
    };
  `;
  const bundle = buildSync({
    stdin: { contents: probe, loader: 'tsx', resolveDir: import.meta.dirname },
    bundle: true, write: false, format: 'iife', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
  });
  createRequire(import.meta.url)('../../tests/activity-center-ui.test.cjs')(t, bundle.outputFiles[0].text);
});

test('游客完整可读；未报名已结束不显示未中奖；资格、报名、开奖状态不混用', () => {
  const render = (patch: Partial<ActivitySummary>) => renderToStaticMarkup(createElement(ActivityDetail, {
    activity: { ...activity, ...patch }, now, busy: false, enter: noop, showPrizes: noop,
  }));
  const guest = render({});
  for (const word of ['参与报名', '兑换券', '一人一次', '距截止', '2026']) assert.ok(guest.includes(word));
  assert.match(render({ status: 'completed' }), /已结束/);
  assert.doesNotMatch(render({ status: 'completed' }), /未中奖|参与报名/);
  assert.match(render({ meetsRegisterBefore: false }), /不符合注册时间要求/);
  assert.doesNotMatch(render({ meetsRegisterBefore: false }), /参与报名/);
  assert.doesNotMatch(render({ startsAt: '2026-12-24T01:00:00Z' }), /参与报名/);
  for (const [myStatus, label] of [
    ['entered', '已报名'], ['awaiting_draw', '已截止·待开奖'], ['won', '已中奖'],
    ['not_won', '未中奖'], ['allocation_failed', '已中奖·发奖异常'],
  ] as const) {
    const html = render({ myStatus, status: myStatus === 'entered' ? 'published' : 'completed' });
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /参与报名/);
  }
});

test('奖码默认遮罩，未分配和邮件失败分别处理，剪贴板拒绝触发手动选择模式', async t => {
  const render = (patch: Partial<ActivityPrize>) => renderToStaticMarkup(createElement(PrizeDetail, {
    prize: { ...prize, ...patch }, busy: false, resend: noop,
  }));
  const html = render({});
  assert.doesNotMatch(html, /TEST-ONLY-PRIVATE-CODE/);
  for (const word of ['查看奖码', '复制奖码', '邮件通知失败', '重发通知邮件']) assert.ok(html.includes(word));
  for (const patch of [{ code: null }, { rewardStatus: 'allocation_failed' }] as const) {
    assert.match(render(patch), /奖码暂未分配，请联系管理员或稍后刷新/);
    assert.doesNotMatch(render(patch), /复制奖码|重发通知邮件/);
  }
  assert.doesNotMatch(render({ emailStatus: 'sent' }), /重发通知邮件/);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async () => { throw new DOMException('blocked', 'NotAllowedError'); },
  } });
  t.after(() => { Reflect.deleteProperty(navigator, 'clipboard'); });
  assert.equal(await copyPrize(prize.code!), false);
});
