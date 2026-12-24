import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { buildSync } from 'esbuild';
import { AnnouncementFeed, type Announcement } from './announcementApi';

const time = '2026-12-24T00:00:00.000Z';
const general: Announcement = {
  id: 'a1', kind: 'general', title: '广场公告', summary: '摘要', bodyMd: '正文', pinned: false,
  nonDismissible: false, publishedAt: time, expiresAt: null, updatedAt: time, targetProduct: 'all',
  targetPlatform: 'all', actionUrl: null, actionLabel: null, readAt: null,
};
const important: Announcement = { ...general, id: 'safe', title: '安全提醒', kind: 'important', nonDismissible: true };
const list = (...announcements: Announcement[]) => Response.json({ announcements, serverTime: time });
const noop = () => {};

function runProbe(t: TestContext, probe: string) {
  const bundle = buildSync({
    stdin: { contents: probe, loader: 'tsx', resolveDir: import.meta.dirname },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
  });
  createRequire(import.meta.url)('../../tests/announcement-center-ui.test.cjs')(t, bundle.outputFiles[0].text);
}

test('广场公告真实 Hook：活动仅展示外链，更新可下载，跨标签切号、清空和会话过期只请求公告', t => {
  runProbe(t, String.raw`
    import { act, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { usePlazaAnnouncements } from './announcementApi';
    import { loadStoredPlazaSession, saveStoredPlazaSession } from './plazaApi';
    import AnnouncementCenterModal from '../components/AnnouncementCenterModal';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      const root = createRoot(document.getElementById('app'));
      const key = 'stronghold.plaza.auth.v1';
      const session = id => ({token:id, user:{id,nickname:id,email:id+'@example.invalid'}, expiresAt:'2099-01-01T00:00:00Z'});
      const requests = [];
      const check = (ok, label) => { if (!ok) throw Error(label + ': ' + JSON.stringify(requests)); };
      const settle = () => act(async () => { await new Promise(r => setTimeout(r, 25)); });
      let center, downloads = 0;
      window.fetch = async (url, init) => {
        const auth = init.headers.Authorization;
        requests.push([new URL(url).pathname, auth]);
        if (auth === 'Bearer expired') return Response.json({error:'unauthorized'}, {status:401});
        const item = ${JSON.stringify(general)};
        return Response.json({announcements:[
          {...item, title:auth || '游客', kind:'activity', activityId:'legacy', actionUrl:'https://example.org/draw'},
          {...item, id:'update', kind:'update'},
        ]});
      };
      function Probe() {
        const [account, setAccount] = useState(loadStoredPlazaSession);
        center = usePlazaAnnouncements(account, setAccount);
        return center.open && <AnnouncementCenterModal center={center} onDownload={() => downloads++}/>;
      }
      saveStoredPlazaSession(session('one'));
      await act(async () => root.render(<Probe/>));
      await settle();
      await act(async () => center.show('a1'));
      check(document.querySelector('a.ann-link')?.href === 'https://example.org/draw' &&
        !document.querySelector('button.ann-link') && !document.body.textContent.includes('客户端内参与'), 'link only');
      await act(async () => document.querySelectorAll('.ac-list button')[1].click());
      await act(async () => document.querySelector('button.ann-link').click());
      check(!center.open && downloads === 1, 'download');
      for (const id of ['two', null, 'expired']) {
        saveStoredPlazaSession(id && session(id));
        await act(async () => window.dispatchEvent(new StorageEvent('storage',{key:id ? key : null})));
        await settle();
        if (id === 'expired') await settle();
        check(center.state.items[0].title === (id === 'two' ? 'Bearer two' : '游客'), 'session ' + id);
      }
      check(!loadStoredPlazaSession() && !localStorage.getItem('prts.announcements.all.all.account'), 'expired cleanup');
      check(requests.every(([path]) => path === '/v1/announcements'), 'announcements only');
      await act(async () => root.unmount());
    };
  `);
});

test('客户端公告真实 Hook：切窗静默、前台 15 分钟、开窗成功后 5 分钟，手动刷新和恢复联网立即生效', t => {
  runProbe(t, String.raw`
    import { act, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useAnnouncementCenter } from './announcementApi';
    import { loadStoredPlazaSession, saveStoredPlazaSession } from './plazaApi';
    import AnnouncementCenterModal from '../components/AnnouncementCenterModal';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      const root = createRoot(document.getElementById('app'));
      let center, toggle, now = Date.now(), hidden = false, fail = false;
      Date.now = () => now;
      Object.defineProperty(document, 'hidden', {get: () => hidden});
      const requests = [];
      window.fetch = async (url, init) => {
        requests.push(init.headers.Authorization);
        return fail ? Response.json({error:'internal_error'}, {status:500})
          : Response.json({announcements:[${JSON.stringify(general)}]});
      };
      function Probe() {
        const [account, setAccount] = useState(loadStoredPlazaSession);
        const [enabled, setEnabled] = useState(true);
        toggle = setEnabled;
        center = useAnnouncementCenter('win', account, setAccount, enabled);
        return center.open && <AnnouncementCenterModal center={center}/>;
      }
      const count = (n, name) => { if (requests.length !== n) throw Error(name + ': ' + JSON.stringify(requests)); };
      const settle = () => act(async () => { await new Promise(r => setTimeout(r, 25)); });
      const visibility = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      const open = () => act(async () => center.button.onClick());
      const close = () => act(async () => center.close());
      await act(async () => root.render(<Probe/>));
      await settle();
      count(1, 'initial');
      now += 300000 - 1;
      await open();
      count(1, 'cached');
      await close();
      now++;
      await open();
      count(2, 'open at five minutes');
      await act(async () => document.querySelector('[aria-label="刷新公告"]').click());
      count(3, 'manual');
      await close();
      await act(async () => { window.dispatchEvent(new Event('online')); });
      count(4, 'online');
      now += 900000 - 1;
      await visibility();
      count(4, 'before fifteen minutes');
      now++;
      await act(async () => { for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('focus')); });
      count(4, 'focus after cooldown');
      hidden = true;
      await visibility();
      count(4, 'hidden');
      hidden = false;
      fail = true;
      await visibility();
      count(5, 'resume at fifteen minutes');
      await visibility();
      count(5, 'failed attempt still throttles automatic refresh');
      fail = false;
      await open();
      count(6, 'failure does not renew open cooldown');
      await close();
      await open();
      count(6, 'repeated open');
      await act(async () => toggle(false));
      if (center.open || center.state.items.length) throw Error('disabled view');
      saveStoredPlazaSession({token:'new', user:{id:'new', nickname:'new'}, expiresAt:'2099-01-01T00:00:00Z'});
      await act(async () => toggle(true));
      await settle();
      count(7, 'reenable');
      if (requests[6] !== 'Bearer new') throw Error('stale session');
      await act(async () => root.unmount());
    };
  `);
});

function storage(t: TestContext) {
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return store;
}

function feed(platform: 'win' | 'android' | 'all' = 'all', user?: string, expire = noop) {
  const instance = new AnnouncementFeed(platform, user, user && `token-${user}`, expire);
  instance.subscribe(noop);
  return instance;
}

test('首次离线与首批发布前只保留对应正式升级提示，广场展示双端，内置提示不写云端', async t => {
  storage(t);
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(`${init.method} ${new URL(url).search}`);
    return list();
  });
  for (const platform of ['win', 'android', 'all'] as const) {
    const f = feed(platform, 'one');
    const item = f.snapshot().items[0];
    assert.equal(item.title.includes('v3.25.1'), platform !== 'android');
    assert.equal(item.title.includes('v3.25.0'), platform !== 'win');
    assert.equal(item.nonDismissible, platform !== 'win');
    assert.equal(item.bodyMd.includes('先导出重要战报'), platform !== 'win');
    await f.refresh();
    assert.equal(f.snapshot().items[0].id, item.id);
    await f.submit('read-all');
    assert.ok(f.snapshot().items[0].readAt);
  }
  assert.deepEqual(urls, ['GET ?product=stronghold&platform=win', 'GET ?product=stronghold&platform=android',
    'GET ?product=all&platform=all']);
  await feed('all').refresh();
  assert.equal(urls.at(-1), 'GET ?product=all&platform=all&guest=1');
});

test('游客本机已读、删除、横幅收起互相独立；被删公告改为受保护后恢复，修订后再提示', async t => {
  storage(t);
  let rows = [general, important];
  const fetch = t.mock.method(globalThis, 'fetch', async () => list(...rows));
  const f = feed();
  await f.refresh();
  assert.equal(f.snapshot().banner?.id, 'safe');
  f.collapse();
  await f.submit('delete', 'safe');
  assert.equal(f.snapshot().items.length, 2);
  assert.equal(f.snapshot().items[1].readAt, null);
  await f.submit('read', 'safe');
  await f.submit('delete', 'a1');
  assert.equal(fetch.mock.callCount(), 1);
  const restored = feed();
  assert.equal(restored.snapshot().banner, undefined);
  assert.deepEqual(restored.snapshot().items.map(a => a.id), ['safe']);
  assert.ok(restored.snapshot().items[0].readAt);
  rows = [{ ...important, updatedAt: '2026-12-25T00:00:00Z' }, { ...general, nonDismissible: true }];
  await restored.refresh();
  assert.equal(restored.snapshot().banner?.title, important.title);
  assert.equal(restored.snapshot().items.length, 2);
  assert.equal(restored.snapshot().items[1].readAt, null);
});

test('游客双标签：storage 事件到达前的写入与刷新合并已读、删除、收起，保护升级清除旧删除', async t => {
  const store = storage(t);
  const extra = { ...general, id: 'extra' };
  let rows = [important, general, extra];
  t.mock.method(globalThis, 'fetch', async () => list(...rows));
  const a = feed();
  const b = feed();
  await a.refresh();
  await b.refresh();
  a.collapse();
  await a.submit('read', important.id);
  await a.submit('delete', general.id);
  // B 尚未收到 A 的 storage 事件，自己的写入和刷新都不能把 A 的标记覆盖掉。
  await b.submit('read', extra.id);
  await a.refresh();
  const event = { key: 'prts.announcements.all.all.guest' } as StorageEvent;
  assert.ok(store.has(event.key!));
  for (const f of [a, b, feed()]) {
    assert.deepEqual(f.snapshot().items.map(row => [row.id, row.readAt]), [['safe', 'local'], ['extra', 'local']]);
    assert.equal(f.snapshot().banner, undefined);
  }
  await a.submit('delete', extra.id);
  b.syncGuest({ key: 'prts.announcements.all.win.guest' } as StorageEvent);
  assert.equal(b.snapshot().items.length, 2);
  b.syncGuest(event);
  assert.deepEqual(b.snapshot().items.map(row => row.id), ['safe']);
  rows = [important, { ...general, nonDismissible: true }];
  await a.refresh();
  b.syncGuest(event);
  assert.equal(b.snapshot().items[1].nonDismissible, true);
  rows = [important, general];
  await b.refresh();
  assert.deepEqual(feed().snapshot().items.map(row => row.id), ['safe', 'a1']);
});

test('登录用户刷新在途时不提交单读、全读或删除，最新重要公告仍能入列，刷新后可写', async t => {
  storage(t);
  const f = feed('win', 'one');
  let resolve!: (result: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const responses = [list(general), pending, Response.json({ ok: true, id: general.id, readAt: time })];
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await f.refresh();
  const refreshing = f.refresh();
  assert.equal(f.snapshot().loading, true);
  await f.submit('read', general.id);
  await f.submit('read-all');
  await f.submit('delete', general.id);
  assert.equal(fetch.mock.callCount(), 2);
  resolve(list(important, general));
  await refreshing;
  assert.equal(f.snapshot().loading, false);
  assert.deepEqual(f.snapshot().items, [important, general]);
  await f.submit('read', general.id);
  assert.equal(f.snapshot().items[1].readAt, time);
  assert.equal(f.snapshot().items[0].readAt, null);
  assert.equal(fetch.mock.callCount(), 3);
});

test('正式列表替换内置提示；断网、损坏响应和非 HTTPS 行动链接不覆盖有效缓存，过期项不展示', async t => {
  storage(t);
  const f = feed();
  const responses = [
    list(important, { ...general, expiresAt: '2001-01-01T00:00:00Z' }),
    list({ ...general, actionUrl: 'javascript:alert(1)' }), Response.json({ announcements: {} }),
    Response.json({ error: 'internal_error' }, { status: 500 }), list(),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await f.refresh();
  assert.deepEqual(f.snapshot().items, [important]);
  for (let i = 0; i < 3; i++) {
    await f.refresh();
    assert.ok(f.snapshot().error);
    assert.deepEqual(feed().snapshot().items, [important]);
  }
  await f.refresh();
  assert.deepEqual(feed().snapshot().items, []);
});

test('带身份单条已读和删除；全部已读仅发送未读的可见 ID，每批最多 100 条', async t => {
  const store = storage(t);
  const requests: [string, string | null, string][] = [];
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...general, id: `row-${i}` }));
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push([path, new Headers(init.headers).get('Authorization'), String(init.body)]);
    if (init.method === 'GET') return list(general, important, ...rows);
    const id = path.split('/')[3];
    return Response.json({ ok: true, id, serverTime: time, readAt: time, deletedAt: time,
      count: JSON.parse(String(init.body)).ids?.length });
  });
  const f = feed('win', 'one');
  await f.refresh();
  await f.submit('delete', 'safe');
  await f.submit('read', 'safe');
  await f.submit('delete', 'a1');
  await f.submit('read-all');
  assert.deepEqual(requests.map(r => r[0]), ['/v1/announcements', '/v1/announcements/safe/read',
    '/v1/announcements/a1/delete', '/v1/announcements/read-all', '/v1/announcements/read-all']);
  assert.ok(requests.every(r => r[1] === 'Bearer token-one'));
  assert.deepEqual(requests.slice(3).map(r => JSON.parse(r[2]).ids), [rows.slice(0, 100).map(a => a.id), ['row-100']]);
  const restored = feed('win', 'one').snapshot();
  assert.equal(restored.items.length, 102);
  assert.ok(restored.items.every(a => a.readAt === time && a.id !== 'a1'));
  assert.doesNotMatch([...store.values()].join(), /token-one/);
});

test('删除最后一条不会复活旧公告；删除拒绝不登出，回执 ID 错位不假报已读', async t => {
  storage(t);
  const expire = t.mock.fn();
  const responses = [list(general), Response.json({ error: 'non_dismissible' }, { status: 403 }),
    Response.json({ ok: true, id: 'other', readAt: time }), Response.json({ ok: true, id: 'a1', deletedAt: time })];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const f = feed('win', 'one', expire);
  await f.refresh();
  await f.submit('delete', 'a1');
  assert.equal(expire.mock.callCount(), 0);
  assert.match(f.snapshot().error, /不可删除/);
  await f.submit('read', 'a1');
  assert.equal(f.snapshot().items[0].readAt, null);
  await f.submit('delete', 'a1');
  assert.deepEqual(feed('win', 'one').snapshot().items, []);
});

test('401、账号级 403 清空私有缓存；切号、退出不能看到前账号的已读或删除状态', async t => {
  const store = storage(t);
  let rejection = '';
  t.mock.method(globalThis, 'fetch', async () => rejection
    ? Response.json({ error: rejection }, { status: rejection === 'unauthorized' ? 401 : 403 })
    : list({ ...general, readAt: time }));
  const expire = t.mock.fn();
  for (const code of ['user_banned', 'email_required', 'unauthorized']) {
    const f = feed('all', 'one', expire);
    rejection = '';
    await f.refresh();
    assert.equal(f.snapshot().items[0].readAt, time);
    rejection = code;
    await f.refresh();
    assert.equal(store.size, 0);
    assert.deepEqual(f.snapshot().items, []);
  }
  assert.equal(expire.mock.callCount(), 3);
  rejection = '';
  await feed('all', 'one').refresh();
  assert.equal(feed('all', 'two').snapshot().items[0].readAt, null);
  await feed('all', 'two').refresh();
  assert.equal(feed().snapshot().items[0].readAt, null);
  assert.equal(store.size, 0);
});

test('旧账号迟到成功或 401 不覆盖新快照；禁用的悬浮视图不读缓存、不发请求', async t => {
  storage(t);
  const expire = t.mock.fn();
  const pending: ((response: Response) => void)[] = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) =>
    new Headers(init.headers).get('Authorization') === 'Bearer token-new'
      ? list(important) : new Promise<Response>(resolve => pending.push(resolve)));
  const stale = ['first', 'second'].map(id => {
    const old = new AnnouncementFeed('all', id, `token-${id}`, expire);
    const detach = old.subscribe(noop);
    const request = old.refresh();
    detach();
    return request;
  });
  await feed('all', 'new').refresh();
  pending[0](list({ ...general, readAt: time }));
  pending[1](Response.json({ error: 'unauthorized' }, { status: 401 }));
  await Promise.all(stale);
  const disabled = new AnnouncementFeed('all', 'new', 'token-new', expire, false);
  disabled.subscribe(noop);
  await disabled.refresh();
  assert.deepEqual(disabled.snapshot().items, []);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(expire.mock.callCount(), 0);
  assert.deepEqual(feed('all', 'new').snapshot().items, [important]);
});
