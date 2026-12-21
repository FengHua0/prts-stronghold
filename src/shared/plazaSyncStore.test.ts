import test from 'node:test';
import assert from 'node:assert/strict';
import { META_COMPS } from '../data/strongholdData';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import { metaCompGuideToWorkshopLineup } from '../desktop/lineupWorkshopModel';
import {
  applyLocalPlazaCommentCount,
  applyLocalPlazaCompDelete,
  applyLocalPlazaVotePatch,
  buildPlazaGuidesAndMaps,
  clearPlazaVoteMutationIfCurrent,
  EMPTY_PLAZA_CACHE,
  mergePlazaSyncDelta,
  recordPlazaVoteMutation,
  resetPlazaVoteMutationsForTests,
  saveCachedPlazaState,
  syncPlazaCacheIncremental,
} from './plazaSyncStore';
import { resetPreferredPlazaApiBaseForTests, type PlazaCompRecord } from './plazaApi';

function makeRecord(id: string, sourceKind: 'builtin' | 'plaza', overrides: Partial<PlazaCompRecord> = {}): PlazaCompRecord {
  const lineup = metaCompGuideToWorkshopLineup(META_COMPS[0]);
  return {
    id,
    authorId: sourceKind === 'plaza' ? 'u_1' : null,
    authorNickname: sourceKind === 'plaza' ? '博士甲' : 'PRTS 官方预设',
    sourceKind,
    seasonId: lineup.seasonId,
    title: sourceKind === 'plaza' ? '玩家原创阵' : META_COMPS[0].title,
    difficulty: '进阶公式',
    strategist: lineup.strategist,
    likeCount: 5,
    commentCount: 2,
    favoriteCount: 1,
    warningFlag: false,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    lineup: { ...lineup, id, title: sourceKind === 'plaza' ? '玩家原创阵' : META_COMPS[0].title },
    ...overrides,
  };
}

test('mergePlazaSyncDelta applies upserts, deletions, and viewerVotes cleanly', () => {
  const builtin = makeRecord(META_COMPS[0].id, 'builtin', { likeCount: 12, commentCount: 4 });
  const plaza1 = makeRecord('plaza-abc1', 'plaza', { likeCount: 7 });
  const initial = mergePlazaSyncDelta(
    EMPTY_PLAZA_CACHE,
    {
      ok: true,
      serverTime: '2026-12-01T12:00:00.000Z',
      items: [builtin, plaza1],
      deletedIds: [],
      viewerVotes: { likedIds: ['plaza-abc1'], favoritedIds: [builtin.id] },
    },
    { isFullRefresh: true, hasSession: true },
  );
  assert.equal(Object.keys(initial.itemsById).length, 2);
  assert.deepEqual(initial.likedIds, ['plaza-abc1']);
  assert.deepEqual(initial.favoritedIds, [builtin.id]);

  // Incremental delta removes plaza1 and adds plaza2
  const plaza2 = makeRecord('plaza-abc2', 'plaza', { likeCount: 20, title: '高赞新阵' });
  const next = mergePlazaSyncDelta(
    initial,
    {
      ok: true,
      serverTime: '2026-12-01T13:00:00.000Z',
      items: [plaza2],
      deletedIds: ['plaza-abc1'],
      viewerVotes: { likedIds: ['plaza-abc2'], favoritedIds: [] },
    },
    { isFullRefresh: false, hasSession: true },
  );
  assert.equal(next.lastSyncAt, '2026-12-01T13:00:00.000Z');
  assert.equal(next.itemsById['plaza-abc1'], undefined);
  assert.equal(next.itemsById['plaza-abc2']?.title, '高赞新阵');
  assert.equal(next.itemsById[builtin.id]?.likeCount, 12);

  // Local vote & comment patches update cached metadata cleanly
  const voted = applyLocalPlazaVotePatch(next, 'plaza-abc2', { kind: 'upvote', active: false, likeCount: 19 });
  assert.equal(voted.itemsById['plaza-abc2'].likeCount, 19);
  assert.deepEqual(voted.likedIds, []);

  const commented = applyLocalPlazaCommentCount(voted, 'plaza-abc2', 9);
  assert.equal(commented.itemsById['plaza-abc2'].commentCount, 9);

  // Build guides separates builtin stats from plaza guides
  const built = buildPlazaGuidesAndMaps(commented, getActiveSeasonCatalog());
  assert.equal(built.plazaGuides.length, 1);
  assert.equal(built.plazaGuides[0].id, 'plaza-abc2');
  assert.equal(built.plazaGuides[0].sourceKind, 'plaza');
  assert.equal(built.plazaGuides[0].authorNickname, '博士甲');
  assert.equal(built.builtinStatsById[builtin.id]?.likeCount, 12);

  const deleted = applyLocalPlazaCompDelete(commented, 'plaza-abc2');
  assert.equal(deleted.itemsById['plaza-abc2'], undefined);
});

test('mergePlazaSyncDelta and buildPlazaGuidesAndMaps preserve object references on 0-delta sync', () => {
  const catalog = getActiveSeasonCatalog();
  const plaza1 = makeRecord('plaza-ref1', 'plaza', { likeCount: 10 });
  const plaza2 = makeRecord('plaza-ref2', 'plaza', { likeCount: 3 });
  const initial = mergePlazaSyncDelta(
    EMPTY_PLAZA_CACHE,
    {
      ok: true,
      serverTime: '2026-12-02T12:00:00.000Z',
      items: [plaza1, plaza2],
      deletedIds: [],
      viewerVotes: { likedIds: ['plaza-ref1'], favoritedIds: [] },
    },
    { isFullRefresh: true, hasSession: true },
  );
  const built1 = buildPlazaGuidesAndMaps(initial, catalog);

  // Empty incremental sync must reuse itemsById and cached converted bundle
  const noOp = mergePlazaSyncDelta(
    initial,
    {
      ok: true,
      serverTime: '2026-12-02T12:05:00.000Z',
      items: [],
      deletedIds: [],
      viewerVotes: { likedIds: ['plaza-ref1'], favoritedIds: [] },
    },
    { isFullRefresh: false, hasSession: true },
  );
  assert.equal(noOp.itemsById, initial.itemsById);
  assert.equal(noOp.likedIds, initial.likedIds);
  const built2 = buildPlazaGuidesAndMaps(noOp, catalog);
  assert.equal(built2, built1);

  // Patching only plaza1 reuses plaza2's already-converted guide reference
  const patched = applyLocalPlazaCommentCount(noOp, 'plaza-ref1', 15);
  const built3 = buildPlazaGuidesAndMaps(patched, catalog);
  assert.notEqual(built3, built1);
  const oldRef2 = built1.plazaGuides.find(g => g.id === 'plaza-ref2');
  const newRef2 = built3.plazaGuides.find(g => g.id === 'plaza-ref2');
  assert.equal(newRef2, oldRef2);
  assert.equal(built3.plazaGuides.find(g => g.id === 'plaza-ref1')?.commentCount, 15);
});

test('冷启干净游客与同登录态热同步走匿名探测；旧版本不推进游标，更新、空库、404、超时均回退', async t => {
  const serverTime = '2026-12-21T10:00:00.000Z';
  const cached = { ...EMPTY_PLAZA_CACHE, lastSyncAt: '2026-12-20T01:00:00.000Z' };
  await saveCachedPlazaState(cached);
  t.after(() => saveCachedPlazaState(EMPTY_PLAZA_CACHE));
  const calls: { url: URL; auth: string | null; credentials?: RequestCredentials }[] = [];
  let probe: string | null = cached.lastSyncAt;
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const auth = new Headers(init.headers).get('authorization');
    calls.push({ url, auth, credentials: init.credentials });
    if (url.pathname === '/v1/comps/version') {
      if (probe === '404') return new Response(null, { status: 404 });
      if (probe === 'timeout') return new Promise<Response>(() => {});
      return Response.json({ ok: true, season: null, maxUpdatedAt: probe });
    }
    return Response.json({ ok: true, serverTime, items: [], deletedIds: [], viewerVotes: { likedIds: ['v'], favoritedIds: [] } });
  });
  const sync = (token: string | null, forceFull = false) => syncPlazaCacheIncremental({ token, forceFull });
  const paths = () => calls.splice(0).map(c => c.url.pathname);
  const full = '/v1/comps/sync', version = '/v1/comps/version';
  // 冷启游客若本地无残留登录投票且游标未落后，首次启动即可直接命中边缘版本探测。
  assert.equal((await sync(null)).lastSyncAt, cached.lastSyncAt);
  assert.equal(calls[0].auth, null);
  assert.equal(calls[0].credentials, 'omit');
  assert.deepEqual(paths(), [version]);
  probe = serverTime;
  await sync('first');
  assert.equal(calls[0].url.searchParams.get('since'), cached.lastSyncAt);
  assert.deepEqual(paths(), [full]);
  for (probe of [serverTime, cached.lastSyncAt]) {
    assert.equal((await sync('first')).lastSyncAt, serverTime);
    assert.equal(calls[0].url.search, '');
    assert.equal(calls[0].auth, null);
    assert.equal(calls[0].credentials, 'omit');
    assert.deepEqual(paths(), [version]);
  }
  for (probe of ['2026-12-21T10:00:00.001Z', null, '1', 'invalid', '404', 'timeout']) {
    assert.equal((await sync('first')).lastSyncAt, serverTime);
    assert.equal(calls[1].auth, 'Bearer first');
    assert.equal(calls[1].url.searchParams.get('since'), serverTime);
    assert.deepEqual(paths(), [version, full]);
  }
  probe = serverTime;
  await sync('first', true);
  assert.equal(calls[0].url.search, '');
  assert.deepEqual(paths(), [full]);
  await sync('second');
  assert.equal(calls[0].auth, 'Bearer second');
  assert.deepEqual(paths(), [full]);
  assert.deepEqual((await sync(null)).likedIds, []);
  assert.deepEqual(paths(), [full]);
  await sync(null);
  assert.deepEqual(paths(), [version]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(syncPlazaCacheIncremental({ signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(paths(), []);
  await saveCachedPlazaState({ ...cached, lastSyncAt: '2026' });
  await sync(null);
  assert.equal(calls[0].url.search, '');
  assert.deepEqual(paths(), [full]);
});

test('syncPlazaCacheIncremental protects in-flight sync from reverting concurrent vote mutations and accepts newer sync afterwards', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  resetPreferredPlazaApiBaseForTests();
  resetPlazaVoteMutationsForTests();
  await saveCachedPlazaState(EMPTY_PLAZA_CACHE);
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
    resetPlazaVoteMutationsForTests();
    await saveCachedPlazaState(EMPTY_PLAZA_CACHE);
  });

  const compId = 'plaza-inflight-1';
  const rec = makeRecord(compId, 'plaza', { favoriteCount: 4 });

  // Round 1: sync is in-flight while user unfavorites compId
  let resolveRound1!: (res: Response) => void;
  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount++;
    if (fetchCount === 1) {
      return await new Promise<Response>(resolve => {
        resolveRound1 = resolve;
      });
    }
    return new Response(JSON.stringify({
      ok: true,
      serverTime: '2026-12-07T12:05:00.000Z',
      items: [],
      deletedIds: [],
      viewerVotes: { likedIds: [], favoritedIds: [compId] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const round1Promise = syncPlazaCacheIncremental({ token: 'tok_sync_1', forceFull: true });
  await new Promise(resolve => setTimeout(resolve, 10));

  // Mutate favorite to false while Round 1 sync is still in flight
  const mutSeq = recordPlazaVoteMutation(compId, 'favorite', false);

  // Stale Round 1 response arrives claiming compId is still favorited
  resolveRound1(new Response(JSON.stringify({
    ok: true,
    serverTime: '2026-12-07T12:00:00.000Z',
    items: [rec],
    deletedIds: [],
    viewerVotes: { likedIds: [], favoritedIds: [compId] },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

  const round1State = await round1Promise;
  assert.deepEqual(round1State.favoritedIds, []);

  // Round 2 starts AFTER the mutation: server state should be trusted normally
  const round2State = await syncPlazaCacheIncremental({ token: 'tok_sync_1' });
  assert.deepEqual(round2State.favoritedIds, [compId]);

  // Verify clearPlazaVoteMutationIfCurrent only clears matching sequence
  let resolveRound3!: (res: Response) => void;
  globalThis.fetch = (async input => String(input).endsWith('/version') ? new Response(null, { status: 404 }) : await new Promise<Response>(resolve => {
    resolveRound3 = resolve;
  })) as typeof fetch;

  const round3Promise = syncPlazaCacheIncremental({ token: 'tok_sync_1' });
  await new Promise(resolve => setTimeout(resolve, 10));

  const seqA = recordPlazaVoteMutation(compId, 'favorite', false);
  const seqB = recordPlazaVoteMutation(compId, 'favorite', true);
  // Stale rollback for seqA must NOT clear newer seqB
  clearPlazaVoteMutationIfCurrent(compId, 'favorite', seqA);
  assert.notEqual(mutSeq, seqB);

  resolveRound3(new Response(JSON.stringify({
    ok: true,
    serverTime: '2026-12-07T12:10:00.000Z',
    items: [],
    deletedIds: [],
    viewerVotes: { likedIds: [], favoritedIds: [] },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

  const round3State = await round3Promise;
  assert.deepEqual(round3State.favoritedIds, [compId]);

  // Rolling back current seqB clears protection for a new in-flight sync
  let resolveRound4!: (res: Response) => void;
  globalThis.fetch = (async input => String(input).endsWith('/version') ? new Response(null, { status: 404 }) : await new Promise<Response>(resolve => {
    resolveRound4 = resolve;
  })) as typeof fetch;

  const round4Promise = syncPlazaCacheIncremental({ token: 'tok_sync_1' });
  await new Promise(resolve => setTimeout(resolve, 10));

  const seqC = recordPlazaVoteMutation(compId, 'favorite', false);
  clearPlazaVoteMutationIfCurrent(compId, 'favorite', seqC);

  resolveRound4(new Response(JSON.stringify({
    ok: true,
    serverTime: '2026-12-07T12:15:00.000Z',
    items: [],
    deletedIds: [],
    viewerVotes: { likedIds: [], favoritedIds: [compId] },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

  const round4State = await round4Promise;
  assert.deepEqual(round4State.favoritedIds, [compId]);
});
