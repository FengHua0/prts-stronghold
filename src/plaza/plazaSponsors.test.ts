import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  buildSponsorWallEntries,
  fetchLiveSponsors,
  formatSponsorAmount,
  getSponsorEntriesSignature,
  parseSponsorApiResponse,
  reportSiteVisit,
  RESOLVED_SPONSOR_ENTRIES,
  resolveSponsorTier,
  SPONSOR_RECORDS,
} from './plazaSponsors';

test('resolveSponsorTier: 按赞助金额划分 5 个视觉档位', () => {
  assert.equal(resolveSponsorTier(5), 'spark');
  assert.equal(resolveSponsorTier(9.99), 'spark');
  assert.equal(resolveSponsorTier(10), 'surge');
  assert.equal(resolveSponsorTier(15), 'surge');
  assert.equal(resolveSponsorTier(20), 'amber');
  assert.equal(resolveSponsorTier(29.5), 'amber');
  assert.equal(resolveSponsorTier(30), 'originium');
  assert.equal(resolveSponsorTier(49.99), 'originium');
  assert.equal(resolveSponsorTier(50), 'apex');
  assert.equal(resolveSponsorTier(100), 'apex');
});

test('formatSponsorAmount: 整数去零，小数保留有效位', () => {
  assert.equal(formatSponsorAmount(5), '¥5');
  assert.equal(formatSponsorAmount(30.0), '¥30');
  assert.equal(formatSponsorAmount(12.5), '¥12.5');
  assert.equal(formatSponsorAmount(12.34), '¥12.34');
});

test('RESOLVED_SPONSOR_ENTRIES: 完整收录 7 位爱发电、2 位早期赞助与 1 位公益补录并按金额降序排列', () => {
  assert.equal(SPONSOR_RECORDS.length, 10);
  assert.equal(RESOLVED_SPONSOR_ENTRIES.length, 10);

  const byName = new Map(RESOLVED_SPONSOR_ENTRIES.map(e => [e.name, e]));
  const top = byName.get('爱发电用户_5CSR');
  assert.ok(top);
  assert.equal(top.amount, 50);
  assert.equal(top.tier, 'apex');
  assert.equal(top.rank, 1);
  assert.equal(top.isTopSponsor, true);
  assert.match(top.tooltip, /榜首/);

  const second = byName.get('浅巷墨漓乀');
  assert.ok(second);
  assert.equal(second.amount, 30);
  assert.equal(second.tier, 'originium');
  assert.equal(second.rank, 2);
  assert.equal(second.isTopSponsor, false);
  assert.doesNotMatch(second.tooltip, /榜首/);

  assert.equal(byName.get('鱿鱼丝')?.amount, 20);
  assert.equal(byName.get('鱿鱼丝')?.tier, 'amber');
  assert.equal(byName.get('鱿鱼丝')?.isEarly, true);
  assert.equal(byName.get('雪芙不吃泡芙')?.amount, 10);
  assert.equal(byName.get('雪芙不吃泡芙')?.tier, 'surge');
  assert.equal(byName.get('不理我，行！')?.amount, 10);
  assert.equal(byName.get('不理我，行！')?.tier, 'surge');
  assert.equal(byName.get('不理我，行！')?.isEarly, true);
  assert.equal(byName.get('白鹭')?.amount, 8.88);
  assert.equal(byName.get('白鹭')?.amountText, '¥8.88');
  assert.equal(byName.get('白鹭')?.tier, 'spark');
  assert.equal(byName.get('白鹭')?.source, 'manual');
  assert.equal(byName.get('爱发电用户_6f7d3')?.amount, 5);
  assert.equal(byName.get('爱发电用户_6f7d3')?.tier, 'spark');
  assert.equal(byName.get('爱发电用户_NCud')?.amount, 5);
  assert.equal(byName.get('11awa')?.amount, 5);
  assert.equal(byName.get('Kira')?.amount, 5);

  // 确认严格降序与唯一榜首
  assert.equal(RESOLVED_SPONSOR_ENTRIES[0].name, '爱发电用户_5CSR');
  assert.equal(RESOLVED_SPONSOR_ENTRIES[1].name, '浅巷墨漓乀');
  assert.equal(RESOLVED_SPONSOR_ENTRIES.filter(e => e.isTopSponsor).length, 1);
  for (let i = 0; i < RESOLVED_SPONSOR_ENTRIES.length; i += 1) {
    assert.equal(RESOLVED_SPONSOR_ENTRIES[i].rank, i + 1);
    assert.equal(RESOLVED_SPONSOR_ENTRIES[i].isTopSponsor, i === 0);
    if (i > 0) {
      assert.ok(RESOLVED_SPONSOR_ENTRIES[i - 1].amount >= RESOLVED_SPONSOR_ENTRIES[i].amount);
    }
  }
});

test('buildSponsorWallEntries & getSponsorEntriesSignature: 累加升级到 apex、动态榜首判定及签名敏感性', () => {
  const entries = buildSponsorWallEntries([
    { name: '测试博士', amount: 25, source: 'early' },
    { name: '测试博士', amount: 25, source: 'afdian' },
    { name: '新人博士', amount: 30, source: 'afdian' },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, '测试博士');
  assert.equal(entries[0].amount, 50);
  assert.equal(entries[0].tier, 'apex');
  assert.equal(entries[0].isEarly, true);
  assert.equal(entries[0].rank, 1);
  assert.equal(entries[0].isTopSponsor, true);
  assert.match(entries[0].tooltip, /榜首/);
  assert.equal(entries[1].name, '新人博士');
  assert.equal(entries[1].tier, 'originium');
  assert.equal(entries[1].rank, 2);
  assert.equal(entries[1].isTopSponsor, false);

  const baseSig = getSponsorEntriesSignature(entries);
  const tierChangedSig = getSponsorEntriesSignature([
    { ...entries[0], tier: 'originium' },
    entries[1],
  ]);
  const topChangedSig = getSponsorEntriesSignature([
    { ...entries[0], isTopSponsor: false },
    entries[1],
  ]);
  assert.notEqual(baseSig, tierChangedSig);
  assert.notEqual(baseSig, topChangedSig);
});

test('buildSponsorWallEntries: 支持 manual 渠道与自定义 badge 文案', () => {
  const entries = buildSponsorWallEntries([
    { name: '特别支持博士', amount: 25, source: 'manual', badge: '服务器赞助' },
    { name: '普通公益博士', amount: 12, source: 'manual' },
  ]);
  assert.equal(entries.length, 2);
  assert.match(entries[0].tooltip, /服务器赞助/);
  assert.match(entries[1].tooltip, /公益赞助/);
});

test('parseSponsorApiResponse & fetchLiveSponsors: 云端拉取成功、主域失败自动回退备域、空表静默返回 null', async () => {
  const parsed = parseSponsorApiResponse({
    ok: true,
    updatedAt: '2026-12-11T04:00:00.000Z',
    items: [
      { name: '新赞助博士', amount: 50, source: 'afdian' },
      { name: '无效零元', amount: 0, source: 'afdian' },
      { name: '', amount: 10, source: 'early' },
    ],
  });
  assert.equal(parsed.updatedAt, '2026-12-11T04:00:00.000Z');
  assert.equal(parsed.siteVisits, undefined);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].name, '新赞助博士');

  // 主域失败时自动回退备域
  const visited: string[] = [];
  const live = await fetchLiveSponsors({
    timeoutMs: 1200,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input);
      visited.push(url);
      if (visited.length === 1) {
        return new Response('unavailable', { status: 503 });
      }
      return Response.json({
        ok: true,
        siteVisits: 16345,
        updatedAt: '2026-12-11T05:00:00.000Z',
        items: [
          { name: '新赞助博士', amount: 50, source: 'afdian' },
          { name: '鱿鱼丝', amount: 20, source: 'early' },
        ],
      });
    }) as typeof fetch,
  });
  assert.equal(visited.length, 2);
  assert.ok(live);
  assert.equal(live.siteVisits, 16345);
  assert.equal(live.apiBase, new URL(visited[1]).origin);
  assert.equal(live.entries.length, 2);
  assert.equal(live.entries[0].name, '新赞助博士');
  assert.equal(live.entries[0].tier, 'apex');
  assert.equal(live.entries[0].rank, 1);
  assert.equal(live.entries[0].isTopSponsor, true);
  assert.equal(live.entries[1].rank, 2);
  assert.equal(live.entries[1].isTopSponsor, false);

  // 云端空表时静默返回 null，由本地静态基线兜底
  const emptyRes = await fetchLiveSponsors({
    baseUrl: 'https://api.prts325.top',
    fetchImpl: (async () => Response.json({ ok: true, updatedAt: null, count: 0, items: [] })) as typeof fetch,
  });
  assert.equal(emptyRes, null);
});

test('访问量独立于赞助名单，仅接受非负安全整数，旧接口与非法值不显示计数', async () => {
  for (const siteVisits of [null, undefined, '16345', false, -1, 1.5, NaN, Infinity, 2 ** 53]) {
    assert.equal(parseSponsorApiResponse({ siteVisits }).siteVisits, undefined);
  }
  const result = await fetchLiveSponsors({
    fetchImpl: async () => Response.json({ ok: true, items: [], siteVisits: 0 }),
  });
  assert.equal(result?.siteVisits, 0);
  assert.deepEqual(result?.entries, []);
});

function visitStorage(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return storage;
}

test('访问上报复用可达备域，刷新、并发和 30 分钟冷却内复用较新的数字，熔断响应也冷却', async t => {
  visitStorage(t);
  let now = Date.parse('2026-12-21T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (url, options) => {
    requests.push(`${options?.method} ${url}`);
    if (requests.length === 1) throw new TypeError('offline');
    if (options?.method === 'GET') return Response.json({ ok: true, items: [], siteVisits: 16345 });
    return Response.json({ ok: true, siteVisits: 16346, counted: requests.length === 3 });
  };
  const live = await fetchLiveSponsors({ fetchImpl });
  assert.ok(live && live.siteVisits !== undefined);
  const shown: number[] = [];
  const visit = (value: number) => reportSiteVisit(live.apiBase, value, n => shown.push(n), fetchImpl);
  await Promise.all([visit(live.siteVisits), visit(live.siteVisits)]);
  assert.equal(requests.length, 3);
  assert.equal(requests[2], `POST ${new URL(requests[1].slice(4)).origin}/v1/site/visit`);
  assert.ok(shown.includes(16346));
  now += 30 * 60 * 1000 - 1;
  await visit(16345);
  assert.equal(shown.at(-1), 16346);
  await visit(16347);
  assert.equal(shown.at(-1), 16347);
  assert.equal(requests.length, 3);
  now += 1;
  await visit(16346);
  await visit(16346);
  assert.equal(requests.length, 4);
});

test('访问上报失败不跨域重试、不误锁冷却；禁用存储时只展示 GET 数字', async t => {
  const storage = visitStorage(t);
  const shown: number[] = [];
  let posts = 0;
  const visit = () => reportSiteVisit('https://example.test', 16345, n => shown.push(n), async () => {
    posts++;
    if (posts === 1) throw new TypeError('offline');
    if (posts === 2) return new Response(null, { status: 503 });
    if (posts === 3) return Response.json({ ok: true, siteVisits: null, counted: false });
    return Response.json({ ok: true, siteVisits: 16346, counted: true });
  });
  for (let i = 1; i <= 3; i++) {
    await visit();
    assert.equal(posts, i);
    assert.equal(shown.at(-1), 16345);
  }
  await visit();
  assert.equal(shown.at(-1), 16346);
  t.mock.method(storage, 'getItem', () => { throw new Error('storage denied'); });
  await visit();
  assert.equal(posts, 4);
  assert.equal(shown.at(-1), 16345);
});
