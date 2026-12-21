import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoardPost,
  createFeedbackTicket,
  fetchBoardComments,
  fetchBoardPosts,
  fetchFeedbackTickets,
  fetchMe,
  listCompComments,
  loadStoredPlazaSession,
  loginAccount,
  PlazaApiError,
  resetPreferredPlazaApiBaseForTests,
  resolvePlazaApiCandidates,
  sendEmailCode,
  syncPlazaComps,
  toggleBoardPostVote,
  votePlazaComp,
} from './plazaApi';
import { formatPlazaNetworkError } from './networkErrorFormat';

test('评论和留言板只给游客附加 guest=1，保留原筛选及登录凭证', async t => {
  const seen: { url: URL; auth: string | null; credentials?: RequestCredentials }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    seen.push({ url: new URL(input), auth: new Headers(init.headers).get('Authorization'), credentials: init.credentials });
    return Response.json({ ok: true, items: [], posts: [] });
  });
  for (const token of [null, 'viewer-token']) {
    await listCompComments('comp-test', token);
    await fetchBoardPosts({ category: 'chat', limit: 10, offset: 0, token });
  }
  assert.equal(seen.length, 4);
  for (const [index, { url, auth, credentials }] of seen.entries()) {
    assert.equal(url.pathname, index % 2 ? '/v1/board/posts' : '/v1/comps/comp-test/comments');
    if (index % 2) assert.equal(url.searchParams.get('category'), 'chat');
    assert.equal(url.searchParams.get('guest'), index < 2 ? '1' : null);
    assert.equal(auth, index < 2 ? null : 'Bearer viewer-token');
    if (index < 2) assert.equal(credentials, 'omit');
  }
});

test('Electron 直连返回 HTTP 日期格式 Retry-After 时传递剩余秒数', async t => {
  resetPreferredPlazaApiBaseForTests();
  const globals = globalThis as { window?: unknown };
  const previous = globals.window;
  t.after(() => {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
    resetPreferredPlazaApiBaseForTests();
  });
  t.mock.method(Date, 'now', () => Date.parse('2026-12-21T00:00:00.000Z'));
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('ECONNREFUSED'); });
  globals.window = { electronAPI: { plazaNet: { request: async () => ({
    ok: false, status: 429, headers: { 'retry-after': 'Mon, 21 Dec 2026 00:02:00 GMT' }, bodyText: '{}',
  }) } } };
  await assert.rejects(fetchBoardPosts(), (err: unknown) =>
    err instanceof PlazaApiError && err.status === 429 && err.retryAfterSeconds === 120);
});

test('plazaApi falls back from primary prts325.top to ggff.net and caches preferred working host', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetPreferredPlazaApiBaseForTests();
  });

  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seen.push(url);
    if (url.startsWith('https://api.prts325.top/')) {
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify({
      ok: true,
      serverTime: '2026-12-02T15:00:00.000Z',
      items: [],
      deletedIds: [],
      viewerVotes: { likedIds: [], favoritedIds: [] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const synced = await syncPlazaComps();
  assert.equal(synced.ok, true);
  assert.deepEqual(seen, [
    'https://api.prts325.top/v1/comps/sync',
    'https://api.arknightsprts.ggff.net/v1/comps/sync',
  ]);
  assert.deepEqual(resolvePlazaApiCandidates(), [
    'https://api.arknightsprts.ggff.net',
    'https://api.prts325.top',
  ]);

  // Subsequent request hits sticky working host first
  await syncPlazaComps();
  assert.equal(seen[2], 'https://api.arknightsprts.ggff.net/v1/comps/sync');
});

test('plazaApi falls back to Electron plazaNet IPC when Chromium fetch fails due to proxy/network', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  const directCalls: string[] = [];
  (globalThis as { window?: unknown }).window = {
    electronAPI: {
      plazaNet: {
        async request(payload: { url: string }) {
          directCalls.push(payload.url);
          return {
            ok: true,
            status: 200,
            bodyText: JSON.stringify({
              ok: true,
              token: 'tok_1',
              expiresAt: '2027-01-01T00:00:00.000Z',
              user: { id: 'u1', nickname: '博士', email: 'doc@example.com' },
            }),
          };
        },
      },
    },
  };

  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  const session = await loginAccount({ email: 'doc@example.com', password: 'password123' });
  assert.equal(session.user.nickname, '博士');
  assert.deepEqual(directCalls, ['https://api.prts325.top/v1/auth/login']);
});

test('plazaApi surfaces diagnostic message when both direct IPC and fallback host fail', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  (globalThis as { window?: unknown }).window = {
    electronAPI: {
      plazaNet: {
        async request() {
          return { ok: false, status: 0, errorCode: 'ECONNRESET', errorMessage: 'ECONNRESET: socket hang up' };
        },
      },
    },
  };
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  await assert.rejects(
    () => fetchMe('tok_test'),
    (err: unknown) => err instanceof PlazaApiError
      && err.status === 0
      && err.code === 'network_error'
      && /连接被中途重置/.test(err.message)
      && !/socket hang up/i.test(err.message),
  );
});

test('plazaApi keeps legacy app.prts.local shell on ggff.net and promotes prts325.top when supported', (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  (globalThis as { window?: unknown }).window = { location: { hostname: 'app.prts.local' }, PRTSUpdate: {} };
  assert.deepEqual(resolvePlazaApiCandidates(), ['https://api.arknightsprts.ggff.net']);

  (globalThis as { window?: unknown }).window = {
    location: { hostname: 'app.prts.local' },
    PRTSUpdate: { supportsHost: (host: string) => host === 'api.prts325.top' },
  };
  assert.deepEqual(resolvePlazaApiCandidates(), ['https://api.prts325.top', 'https://api.arknightsprts.ggff.net']);
});

test('formatPlazaNetworkError categorizes reset, timeout, refused, dns, and generic errors cleanly', () => {
  assert.match(formatPlazaNetworkError('ECONNRESET: socket hang up'), /连接被中途重置/);
  assert.doesNotMatch(formatPlazaNetworkError('ECONNRESET: socket hang up'), /ECONNRESET|socket hang up/);
  assert.match(formatPlazaNetworkError('The operation was aborted due to timeout'), /连接超时/);
  assert.match(formatPlazaNetworkError('net::ERR_CONNECTION_REFUSED'), /连接被拒绝.*系统代理/);
  assert.match(formatPlazaNetworkError('ENOTFOUND api.arknightsprts.ggff.net'), /域名解析失败/);
  assert.equal(
    formatPlazaNetworkError('Failed to fetch'),
    '无法连接社区服务器，请检查网络连接、确认未残留系统代理后重试',
  );
});

test('plazaApi remembers Electron direct IPC preference after Chromium fetch fails so subsequent calls skip fetch', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  let fetchCalls = 0;
  let directCalls = 0;
  (globalThis as { window?: unknown }).window = {
    electronAPI: {
      plazaNet: {
        async request() {
          directCalls++;
          return {
            ok: true,
            status: 200,
            bodyText: JSON.stringify({
              ok: true,
              serverTime: '2026-12-03T00:00:00.000Z',
              items: [],
              deletedIds: [],
              viewerVotes: { likedIds: [], favoritedIds: [] },
            }),
          };
        },
      },
    },
  };
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  await syncPlazaComps();
  assert.equal(fetchCalls, 1);
  assert.equal(directCalls, 1);

  // Second request should go straight to Electron plazaNet without touching Chromium fetch
  await syncPlazaComps();
  assert.equal(fetchCalls, 1);
  assert.equal(directCalls, 2);
});

test('plazaApi does not replay non-idempotent POST endpoints after timeout, but still retries immediate pre-connect failures', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  const seenUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    throw Object.assign(new Error('ETIMEDOUT (7500ms)'), { name: 'TimeoutError' });
  }) as typeof fetch;

  await assert.rejects(
    () => sendEmailCode('doc@example.com', 'register'),
    (err: unknown) => err instanceof PlazaApiError && err.code === 'network_error',
  );
  // Timeout on send-code MUST NOT replay on fallback host
  assert.deepEqual(seenUrls, ['https://api.prts325.top/v1/auth/email/send-code']);

  seenUrls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.startsWith('https://api.prts325.top/')) {
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify({
      ok: true,
      kind: 'upvote',
      active: true,
      likeCount: 1,
      favoriteCount: 0,
      status: 'visible',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const voted = await votePlazaComp('tok_1', 'comp-1', 'upvote');
  assert.equal(voted.active, true);
  assert.deepEqual(seenUrls, [
    'https://api.prts325.top/v1/comps/comp-1/vote',
    'https://api.arknightsprts.ggff.net/v1/comps/comp-1/vote',
  ]);
});

test('plazaApi forwards AbortSignal cancellation to Electron plazaNet abort IPC', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  const abortedIds: string[] = [];
  let resolveDirect: ((value: { ok: boolean; status: number; errorCode: string }) => void) | null = null;
  (globalThis as { window?: unknown }).window = {
    electronAPI: {
      plazaNet: {
        request(payload: { requestId?: string }) {
          return new Promise(resolve => {
            resolveDirect = resolve;
            assert.ok(payload.requestId);
          });
        },
        async abort(requestId: string) {
          abortedIds.push(requestId);
          resolveDirect?.({ ok: false, status: 0, errorCode: 'AbortError' });
          return true;
        },
      },
    },
  };
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  const ac = new AbortController();
  const pending = syncPlazaComps({ signal: ac.signal });
  await new Promise(resolve => setTimeout(resolve, 15));
  ac.abort();
  await assert.rejects(() => pending, (err: unknown) => err instanceof Error && err.name === 'AbortError');
  assert.equal(abortedIds.length, 1);
});

test('plazaApi does not replay non-idempotent POST on ECONNRESET, slow (>800ms) Failed to fetch, or response body timeout, and sends voted payload', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  const originalSetTimeout = globalThis.setTimeout;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Date.now = originalDateNow;
    globalThis.setTimeout = originalSetTimeout;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  // 1. ECONNRESET on non-idempotent POST must not replay on fallback host
  const seenUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  }) as typeof fetch;

  await assert.rejects(
    () => createBoardPost('tok_1', { category: 'chat', title: '测试断连不重发' }),
    (err: unknown) => err instanceof PlazaApiError && err.code === 'network_error',
  );
  assert.deepEqual(seenUrls, ['https://api.prts325.top/v1/board/posts']);

  // 2. Slow (>800ms) TypeError: Failed to fetch on non-idempotent POST must not replay on fallback host
  seenUrls.length = 0;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    fakeNow += 900;
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  await assert.rejects(
    () => createBoardPost('tok_1', { category: 'chat', title: '测试慢断连不重发' }),
    (err: unknown) => err instanceof PlazaApiError && err.code === 'network_error',
  );
  assert.deepEqual(seenUrls, ['https://api.prts325.top/v1/board/posts']);
  Date.now = originalDateNow;

  // 3. Stalled response body read hits attempt timeout and does not replay non-idempotent POST
  seenUrls.length = 0;
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    originalSetTimeout(fn, typeof ms === 'number' && ms >= 1000 ? 15 : ms, ...args)) as typeof setTimeout;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    return new Response(new ReadableStream({ start() {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await assert.rejects(
    () => createBoardPost('tok_1', { category: 'chat', title: '测试响应体超时' }),
    (err: unknown) => err instanceof PlazaApiError && err.code === 'network_error',
  );
  assert.deepEqual(seenUrls, ['https://api.prts325.top/v1/board/posts']);
  globalThis.setTimeout = originalSetTimeout;

  // 4. toggleBoardPostVote forwards explicit { voted } payload when provided
  let capturedBody = '';
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = String(init?.body ?? '');
    return new Response(JSON.stringify({ ok: true, postId: 'bp-123456', voted: true, voteCount: 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const voteRes = await toggleBoardPostVote('tok_1', 'bp-123456', true);
  assert.equal(voteRes.voted, true);
  assert.deepEqual(JSON.parse(capturedBody), { voted: true });

  // 5. Caller AbortSignal cancels stalled response body read cleanly
  globalThis.fetch = (async () => new Response(new ReadableStream({ start() {} }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;
  const ac = new AbortController();
  const bodyAbortPending = syncPlazaComps({ signal: ac.signal });
  await new Promise(resolve => originalSetTimeout(resolve, 10));
  ac.abort();
  await assert.rejects(() => bodyAbortPending, (err: unknown) => err instanceof Error && err.name === 'AbortError');
});

test('votePlazaComp includes explicit active field when desiredActive is provided and omits it otherwise', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
    resetPreferredPlazaApiBaseForTests();
  });

  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    bodies.push(parsed);
    const active = typeof parsed.active === 'boolean' ? parsed.active : true;
    return new Response(JSON.stringify({
      ok: true,
      kind: String(parsed.kind ?? 'favorite'),
      active,
      likeCount: 3,
      favoriteCount: active ? 2 : 1,
      status: 'visible',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const resTrue = await votePlazaComp('tok_1', 'comp-fav-1', 'favorite', true);
  assert.equal(resTrue.active, true);
  const resFalse = await votePlazaComp('tok_1', 'comp-fav-1', 'favorite', false);
  assert.equal(resFalse.active, false);
  const resLegacy = await votePlazaComp('tok_1', 'comp-fav-1', 'upvote');
  assert.equal(resLegacy.active, true);

  assert.deepEqual(bodies, [
    { kind: 'favorite', active: true },
    { kind: 'favorite', active: false },
    { kind: 'upvote' },
  ]);
});

test('fetchMe rejects missing user payload and fetchBoardComments normalizes null comments without total', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    resetPreferredPlazaApiBaseForTests();
  });

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/v1/auth/me')) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, postId: 'p1', comments: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await assert.rejects(() => fetchMe('tok_1'), (err: unknown) => err instanceof PlazaApiError && err.status === 502);
  const res = await fetchBoardComments('p1');
  assert.deepEqual(res.comments, []);
  assert.equal(res.total, 0);
  assert.equal(res.hasMore, false);
});

test('plazaApi rejects HTTP 200 non-JSON/empty-object payloads on login, sync, tickets, and board posts', async (t) => {
  resetPreferredPlazaApiBaseForTests();
  const originalFetch = globalThis.fetch;
  const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalStorage === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else (globalThis as { localStorage?: Storage }).localStorage = originalStorage;
    resetPreferredPlazaApiBaseForTests();
  });

  // 1. Corrupt stored auth session (non-string nickname) must be rejected & cleared
  store.set('stronghold.plaza.auth.v1', JSON.stringify({
    token: 'tok_corrupt',
    user: { id: 'u1', nickname: 12345 },
  }));
  assert.equal(loadStoredPlazaSession(), null);
  assert.equal(store.has('stronghold.plaza.auth.v1'), false);

  // 2. HTTP 200 invalid JSON (e.g. captive portal HTML) rejects cleanly
  globalThis.fetch = (async () => new Response('<html>captive portal</html>', { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => syncPlazaComps(),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_JSON_PAYLOAD',
  );

  // 3. HTTP 200 empty object {} rejects on login, sync, tickets, createTicket, boardPosts
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => loginAccount({ email: 'a@b.c', password: 'pw' }),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_AUTH_PAYLOAD',
  );
  assert.equal(store.has('stronghold.plaza.auth.v1'), false);
  await assert.rejects(
    () => syncPlazaComps(),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_SYNC_PAYLOAD',
  );
  await assert.rejects(
    () => fetchFeedbackTickets('tok_1'),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_TICKETS_PAYLOAD',
  );
  await assert.rejects(
    () => createFeedbackTicket('tok_1', { category: 'bug', title: 'test', description: 'details', attachments: [] }),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_TICKET_PAYLOAD',
  );
  await assert.rejects(
    () => fetchBoardPosts(),
    (err: unknown) => err instanceof PlazaApiError && err.status === 502 && err.code === 'INVALID_BOARD_PAYLOAD',
  );
});
