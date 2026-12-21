// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { PlazaApiError } from '../shared/plazaApi';
import { readBattleReport } from './battleReportData';
import type { ReportRecord } from './battleReports';
import {
  buildAnonymousMetaPayloadFromMobileCapture,
  buildAnonymousMetaPayloadFromRecord,
  consumeBackfillDailyQuota,
  enqueuePendingMobileMeta,
  flushPendingMobileMetaQueue,
  getBackfillDailyUsed,
  getRemainingBackfillDailyQuota,
  hasMetaMatchSubmitted,
  isMetaMatchDeferred,
  isMetaTelemetryEnabled,
  isMobileCaptureTerminalForMeta,
  isReportTerminalForMeta,
  markMetaMatchSubmitted,
  META_BACKFILL_WINDOW_MS,
  readPendingMobileMetaQueue,
  runLocalHistoryMetaBackfill,
  selectLocalRecordsForMetaBackfill,
  sendAnonymousMetaPayloadDetailed,
  sendAnonymousMetaPayloadOnce,
  setMetaTelemetryEnabled,
  sha256Hex32,
} from './metaTelemetryReporter';

const SEQ1_TS = 1796800000000;

function makeMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null; },
    key(i: number) { return [...map.keys()][i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, String(v)); },
  };
}

function makeSampleRecord(overrides: {
  key?: string;
  storageId?: string;
  match?: number;
  modeId?: string;
  catalogVersion?: string;
  self?: number;
  seenAt?: number;
  round?: number;
  defeatedBossRounds?: number[];
  eliminated?: Record<number, number>;
  names?: Record<number, string>;
  withBonds?: boolean;
} = {}): ReportRecord {
  const self = overrides.self ?? 1;
  const modeId = overrides.modeId ?? 'mode_multi_abyss';
  const defeated = overrides.defeatedBossRounds ?? [14, 15];
  const withBonds = overrides.withBonds ?? true;
  const round = overrides.round ?? Math.max(14, ...(defeated.length ? defeated : [6]));
  const match = overrides.match ?? 88;
  const roundsObj = round < 3
    ? {
        1: { phase: 'settle', boss_status: 'none', boss_damage: {}, boss_official: [] },
        [round]: { phase: 'settle', boss_status: 'none', boss_damage: {}, boss_official: [] },
      }
    : {
        14: {
          phase: 'settle',
          boss_status: 'reported',
          boss_damage: { 1: 4200000, 2: 3800000, 3: 1000000, 4: 1000000 },
          boss_official: [
            { player: self, identifier: 29, char_id: 'char_4009_irene', operator_name: '艾丽妮', damage: 2800000 },
            { player: self, identifier: 96, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 1400000 },
          ],
        },
        15: {
          phase: 'settle',
          boss_status: 'reported',
          boss_damage: { 1: 5000000, 2: 5000000 },
          boss_official: [
            { player: self, identifier: 29, char_id: 'char_4009_irene', operator_name: '艾丽妮', damage: 3500000 },
            { player: self, identifier: 96, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 1500000 },
          ],
        },
      };
  const raw = {
    capture: {
      match,
      round,
      self,
    },
    battle_config: {
      mode_id: modeId,
      stage_id: 'act3autochess_m03',
      catalog_version: overrides.catalogVersion ?? 'V3_1_1',
      boss_id: '乌萨斯的怒火',
      banned_bonds: ['victoriaShip', 'kjeragShip'],
      banned_char_ids: ['char_002_amiya', 'char_1035_wisdel'],
    },
    boss_rounds: modeId === 'mode_single_funny' ? [9] : modeId === 'mode_multi_funny' ? [14] : [14, 15],
    defeated_boss_rounds: defeated,
    players: overrides.names ?? { 1: '敏感玩家A', 2: '敏感队友B', 3: '敏感队友C', 4: '敏感队友D' },
    eliminated: overrides.eliminated ?? {},
    rounds: roundsObj,
    lineups: {
      [self]: {
        seat: self,
        round,
        shop_level: 6,
        skill_id: 'aceffect_band_01',
        strategist: '可露希尔',
        deployed: withBonds
          ? [
              {
                inst_id: 1,
                identifier: 29,
                chess_id: 'chess_char_5_03_b',
                char_id: 'char_4009_irene',
                name: '艾丽妮',
                tier: 5,
                is_golden: true,
                skill_index: 3,
                uniequip_id: 'uniequip_002_irene',
                equip_ids: [901, 902],
              },
              {
                inst_id: 2,
                identifier: 96,
                chess_id: 'chess_char_4_13_a',
                char_id: 'char_4064_mlynar',
                name: '玛恩纳',
                tier: 4,
                is_golden: false,
                skill_index: 3,
                equip_ids: [901],
              },
            ]
          : [],
        bench: [],
        equips: [
          { inst_id: 901, identifier: 901, chess_id: 'chess_equip_1', trap_id: 'trap_110_sword', name: '战术重刃', tier: 6, is_golden: false, item_type: 'EQUIP' },
          { inst_id: 902, identifier: 902, chess_id: 'chess_equip_2', trap_id: 'trap_111_crown', name: '战术冠冕', tier: 6, is_golden: false, item_type: 'EQUIP' },
        ],
        shop_goods: [],
        squad: [],
        active_bonds: withBonds
          ? [{ bond_id: 'yanShip', stacks: 48, op_count: 6, active: true }]
          : [],
      },
    },
  };
  const parsed = readBattleReport(raw)!;
  return {
    key: overrides.key ?? `live:1:${match}`,
    storageId: overrides.storageId ?? overrides.key ?? `match-${match}`,
    report: parsed,
    label: '终极模拟',
    seenAt: overrides.seenAt ?? SEQ1_TS,
  };
}

test('meta telemetry is enabled by default without checkbox opt-in and respects explicit disable', () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    assert.equal(isMetaTelemetryEnabled(), true);
    setMetaTelemetryEnabled(false);
    assert.equal(isMetaTelemetryEnabled(), false);
    setMetaTelemetryEnabled(true);
    assert.equal(isMetaTelemetryEnabled(), true);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('buildAnonymousMetaPayloadFromRecord matches cloudflare metaRoutes schema strictly with zero PII', async () => {
  const rec = makeSampleRecord();
  const payload = await buildAnonymousMetaPayloadFromRecord(rec);
  assert.ok(payload);

  const allowedTop = new Set([
    'matchDedupeHash',
    'seatDedupeHash',
    'catalogVersion',
    'playType',
    'modeId',
    'maxRound',
    'clearedR14',
    'clearedR15',
    'strategyBandId',
    'primaryArchetype',
    'coreOperators',
  ]);
  const allowedOp = new Set(['operatorId', 'skillIndex', 'moduleType', 'equips', 'bossDamageShare']);

  for (const k of Object.keys(payload)) {
    assert.ok(allowedTop.has(k), `unexpected top key: ${k}`);
  }
  assert.match(payload.matchDedupeHash, /^[0-9a-f]{32}$/);
  assert.match(payload.seatDedupeHash, /^[0-9a-f]{32}$/);
  assert.notEqual(payload.matchDedupeHash, payload.seatDedupeHash);
  assert.equal(payload.catalogVersion, 'seq1');
  assert.equal(payload.playType, 'ally');
  assert.equal(payload.modeId, 'mode_multi_abyss');
  assert.equal(payload.maxRound, 15);
  assert.equal(payload.clearedR14, true);
  assert.equal(payload.clearedR15, true);
  assert.equal(payload.strategyBandId, 'aceffect_band_01');
  assert.equal(payload.primaryArchetype, '炎');
  assert.ok(Array.isArray(payload.coreOperators) && payload.coreOperators.length === 2);

  let shareSum = 0;
  for (const op of payload.coreOperators!) {
    for (const ok of Object.keys(op)) {
      assert.ok(allowedOp.has(ok), `unexpected op key: ${ok}`);
    }
    if (op.skillIndex !== undefined) {
      assert.ok(Number.isInteger(op.skillIndex) && op.skillIndex >= 1 && op.skillIndex <= 3);
    }
    if (op.equips !== undefined) {
      assert.ok(op.equips.length <= 3);
    }
    if (op.bossDamageShare !== undefined) {
      assert.ok(op.bossDamageShare >= 0 && op.bossDamageShare <= 1);
      shareSum += op.bossDamageShare;
    }
  }
  assert.ok(shareSum <= 1.0001);
  assert.equal(payload.coreOperators![0].operatorId, 'char_4009_irene');
  assert.equal(payload.coreOperators![0].bossDamageShare, 0.35);
  assert.deepEqual(payload.coreOperators![0].equips, ['trap_110_sword', 'trap_111_crown']);

  // Strictly zero player names or nicknames anywhere in serialized payload
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /敏感玩家|敏感队友/);
});

test('two teammates in same ally match share identical matchDedupeHash and distinct seatDedupeHash', async () => {
  const seat1 = await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ self: 1, seenAt: SEQ1_TS }));
  const seat2 = await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ self: 2, seenAt: SEQ1_TS + 25_000 }));
  assert.ok(seat1 && seat2);
  assert.equal(seat1.matchDedupeHash, seat2.matchDedupeHash);
  assert.notEqual(seat1.seatDedupeHash, seat2.seatDedupeHash);

  // Solo matches with different device salts never collide
  const soloA = await buildAnonymousMetaPayloadFromRecord(
    makeSampleRecord({ modeId: 'mode_single_15', self: 1 }),
    { soloSalt: 'aaaa1111bbbb2222' },
  );
  const soloB = await buildAnonymousMetaPayloadFromRecord(
    makeSampleRecord({ modeId: 'mode_single_15', self: 1 }),
    { soloSalt: 'cccc3333dddd4444' },
  );
  assert.ok(soloA && soloB);
  assert.equal(soloA.playType, 'solo');
  assert.notEqual(soloA.matchDedupeHash, soloB.matchDedupeHash);
});

test('excludes training, solo-stage, demo, and bondless incomplete matches', async () => {
  assert.equal(await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ modeId: 'mode_training_2' })), null);
  assert.equal(await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ modeId: 'mode_solo_stage' })), null);
  assert.equal(await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ key: 'demo:sample' })), null);
  assert.equal(await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ withBonds: false })), null);
});

test('isReportTerminalForMeta does not fire early at R14 on 15-round modes, but fires on R15, 14-round modes, quick R9, and elimination', () => {
  const r14OnlyAbyss = makeSampleRecord({ modeId: 'mode_multi_abyss', defeatedBossRounds: [14] });
  assert.equal(isReportTerminalForMeta(r14OnlyAbyss.report), false);

  const r15Abyss = makeSampleRecord({ modeId: 'mode_multi_abyss', defeatedBossRounds: [14, 15] });
  assert.equal(isReportTerminalForMeta(r15Abyss.report), true);

  const r14Standard = makeSampleRecord({ modeId: 'mode_multi_funny', defeatedBossRounds: [14] });
  assert.equal(isReportTerminalForMeta(r14Standard.report), true);

  const r9Quick = makeSampleRecord({ modeId: 'mode_single_funny', defeatedBossRounds: [9] });
  assert.equal(isReportTerminalForMeta(r9Quick.report), true);

  const elim = makeSampleRecord({ modeId: 'mode_multi_abyss', defeatedBossRounds: [], eliminated: { 1: 6 } });
  assert.equal(isReportTerminalForMeta(elim.report), true);
});

test('sendAnonymousMetaPayloadOnce deduplicates and retries a failed key only after cooldown', async t => {
  let now = SEQ1_TS;
  t.mock.method(Date, 'now', () => now);
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const payload = (await buildAnonymousMetaPayloadFromRecord(makeSampleRecord()))!;
    let calls = 0;

    // Network failure -> returns false, does not throw, does not mark submitted
    const failed = await sendAnonymousMetaPayloadOnce('k-1', payload, async () => {
      calls += 1;
      throw new Error('offline');
    });
    assert.equal(failed, false);
    assert.equal(hasMetaMatchSubmitted('k-1'), false);
    assert.equal(isMetaMatchDeferred('k-1'), true);
    now += 60_000;

    // Success -> marks submitted and blocks subsequent duplicate calls
    const ok1 = await sendAnonymousMetaPayloadOnce('k-1', payload, async () => {
      calls += 1;
      return { ok: true, accepted: true };
    });
    assert.equal(ok1, true);
    assert.equal(hasMetaMatchSubmitted('k-1'), true);

    const ok2 = await sendAnonymousMetaPayloadOnce('k-1', payload, async () => {
      calls += 1;
      return { ok: true, accepted: true };
    });
    assert.equal(ok2, false);
    assert.equal(calls, 2);

    markMetaMatchSubmitted('k-2');
    assert.equal(hasMetaMatchSubmitted('k-2'), true);
    assert.match(await sha256Hex32('prts-test'), /^[0-9a-f]{32}$/);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('周报 429 尊重 Retry-After，网络失败按局最多三次，配额 202 保留待发但本次不再请求', async t => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  t.after(() => Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true }));
  let now = SEQ1_TS;
  t.mock.method(Date, 'now', () => now);
  const payload = (await buildAnonymousMetaPayloadFromRecord(makeSampleRecord()))!;
  const requests: string[] = [];
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(new URL(url).pathname);
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), JSON.parse(JSON.stringify(payload)));
    return Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '180' } });
  });
  const send = (key: string) => sendAnonymousMetaPayloadDetailed(key, payload);
  assert.equal(await send('match-a'), 'rate_limited');
  now += 179_999;
  assert.equal(await send('match-a'), 'skipped');
  assert.deepEqual(requests, ['/api/v1/meta/submit']);
  fetchMock.mock.mockImplementation(async () => Response.json({
    ok: true, accepted: false, throttled: true, reason: 'daily_write_budget',
  }, { status: 202 }));
  const mobile = 'mobile:4:300';
  assert.equal(await send(mobile), 'throttled');
  enqueuePendingMobileMeta(mobile, payload);
  assert.equal((await flushPendingMobileMetaQueue()).attempted, 0);
  assert.equal(readPendingMobileMetaQueue()[0].key, mobile);
  now++;
  fetchMock.mock.mockImplementation(async () => { throw new Error('ECONNRESET'); });
  assert.equal(await send('match-a'), 'network_error');
  now += 119_999;
  assert.equal(await send('match-a'), 'skipped');
  now++;
  assert.equal(await send('match-a'), 'network_error');
  now += 86_400_000;
  assert.equal(await send('match-a'), 'skipped');
  assert.equal(await send(mobile), 'skipped');
  assert.equal(fetchMock.mock.callCount(), 4);
  assert.equal(hasMetaMatchSubmitted(mobile), false);
  assert.equal(hasMetaMatchSubmitted('match-a'), false);
});

test('mobile capture payload builder handles valid mode and gracefully skips missing mode', async () => {
  const baseCap = {
    running: true,
    status: 'running' as const,
    message: '',
    packets: 100,
    messages: 50,
    matchSerial: 3,
    round: 15,
    phase: 'settle',
    selfSeat: 1,
    selfHp: 20,
    bossHp: 0,
    bossTotalDamage: 5000000,
    bansConfirmed: true,
    bannedCovenants: ['谢拉格'],
    forecastRound: 15,
    forecastEnemies: [],
    forecastText: '',
    seats: [{
      seat: 1,
      name: 'P1',
      isSelf: true,
      hp: 20,
      shopLevel: 6,
      leaked: 0,
      assisted: 0,
      covered: 0,
      escaped: 0,
      bonds: [{ name: '炎', count: 6, stacks: 40, threshold: 3, active: true }],
    }],
    boss: { enemyId: 'boss1', name: 'Boss', hp: 0, maxHp: 5000000, hpPct: 0, teamDamage: 5000000, teamDps: 100000, elapsedSec: 50, players: [] },
    leak: { round: 15, totalLeaks: 0, assistKills: 0, uncoveredLeaks: 0, cumLeaks: 0, cumAssisted: 0, cumEscaped: 0, summary: '', enemies: [] },
    updatedAt: SEQ1_TS,
  };

  // Without mode -> gracefully skipped (null)
  assert.equal(await buildAnonymousMetaPayloadFromMobileCapture(baseCap, SEQ1_TS), null);

  // With valid mode -> valid payload
  const withMode = { ...baseCap, modeId: 'mode_multi_hard' };
  const payload = await buildAnonymousMetaPayloadFromMobileCapture(withMode, SEQ1_TS);
  assert.ok(payload);
  assert.equal(payload.modeId, 'mode_multi_hard');
  assert.equal(payload.playType, 'ally');
  assert.equal(payload.primaryArchetype, '炎');
  assert.equal(payload.clearedR14, true);
  assert.equal(payload.clearedR15, true);

  // Android native BattleCaptureState.json() emits snake_case mode_id & stage_id
  const snakeCaseNative = { ...baseCap, mode_id: 'mode_multi_abyss', stage_id: 'act3autochess_m03' };
  const snakePayload = await buildAnonymousMetaPayloadFromMobileCapture(snakeCaseNative, SEQ1_TS);
  assert.ok(snakePayload);
  assert.equal(snakePayload.modeId, 'mode_multi_abyss');
  assert.equal(snakePayload.playType, 'ally');

  // Ally matchDedupeHash aligns with startedAt anchor (matching PC entry.seenAt)
  const settledLater = { ...snakeCaseNative, updatedAt: SEQ1_TS + 2_400_000 };
  const pLater = await buildAnonymousMetaPayloadFromMobileCapture(settledLater, SEQ1_TS);
  assert.ok(pLater);
  assert.equal(pLater.matchDedupeHash, snakePayload.matchDedupeHash);

  // isMobileCaptureTerminalForMeta handles R15, 14-round R14, quick R9, elimination, and does not prematurely fire R14 on 15-round mode
  assert.equal(isMobileCaptureTerminalForMeta({ ...baseCap, mode_id: 'mode_multi_abyss', round: 14 }), false);
  assert.equal(isMobileCaptureTerminalForMeta({ ...baseCap, mode_id: 'mode_multi_abyss', round: 15 }), true);
  assert.equal(isMobileCaptureTerminalForMeta({ ...baseCap, mode_id: 'mode_multi_funny', round: 14 }), true);
  assert.equal(isMobileCaptureTerminalForMeta({ ...baseCap, mode_id: 'mode_single_funny', round: 9 }), true);
  assert.equal(
    isMobileCaptureTerminalForMeta({ ...baseCap, mode_id: 'mode_multi_abyss', round: 6, selfHp: 0, boss: undefined }),
    true,
  );
});

test('sendAnonymousMetaPayloadDetailed distinguishes submitted, duplicate, throttled, 429, 400 and network errors', async () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const payload = (await buildAnonymousMetaPayloadFromRecord(makeSampleRecord()))!;

    // 202 daily_cap_reached must NOT mark submitted so future session/day can backfill it
    const throttled = await sendAnonymousMetaPayloadDetailed('k-throttled', payload, async () => ({
      ok: true,
      accepted: false,
      throttled: true,
      reason: 'daily_cap_reached',
    }));
    assert.equal(throttled, 'throttled');
    assert.equal(hasMetaMatchSubmitted('k-throttled'), false);
    assert.equal(
      await sendAnonymousMetaPayloadOnce('k-throttled', payload, async () => ({
        ok: true,
        accepted: false,
        throttled: true,
        reason: 'daily_cap_reached',
      })),
      false,
    );
    assert.equal(hasMetaMatchSubmitted('k-throttled'), false);

    // 429 rate_limited must NOT mark submitted
    const limited = await sendAnonymousMetaPayloadDetailed('k-429', payload, async () => {
      throw new PlazaApiError('rate_limited', 429, 'rate_limited');
    });
    assert.equal(limited, 'rate_limited');
    assert.equal(hasMetaMatchSubmitted('k-429'), false);

    // 400 schema rejection marks handled so malformed local file will not loop forever
    const invalid = await sendAnonymousMetaPayloadDetailed('k-400', payload, async () => {
      throw new PlazaApiError('invalid_field', 400, 'invalid_field');
    });
    assert.equal(invalid, 'invalid');
    assert.equal(hasMetaMatchSubmitted('k-400'), true);

    // duplicate & ignored mark submitted cleanly
    assert.equal(
      await sendAnonymousMetaPayloadDetailed('k-dup', payload, async () => ({ ok: true, accepted: false, duplicate: true })),
      'duplicate',
    );
    assert.equal(hasMetaMatchSubmitted('k-dup'), true);
    assert.equal(
      await sendAnonymousMetaPayloadDetailed('k-ign', payload, async () => ({ ok: true, ignored: true })),
      'ignored',
    );
    assert.equal(hasMetaMatchSubmitted('k-ign'), true);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('selectLocalRecordsForMetaBackfill filters by 7d window, active sequence, min round, and dedupe keys', () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const nowMs = SEQ1_TS + 2 * 86_400_000;
    const recentNew = makeSampleRecord({
      key: 'saved:r-new',
      storageId: 'r-new',
      seenAt: nowMs - 10 * 60_000,
    });
    const recentR14Exit = makeSampleRecord({
      key: 'saved:r-r14',
      storageId: 'r-r14',
      seenAt: nowMs - 2 * 86_400_000,
      round: 14,
      defeatedBossRounds: [14],
    });
    const tooOld = makeSampleRecord({
      key: 'saved:r-old',
      storageId: 'r-old',
      seenAt: nowMs - META_BACKFILL_WINDOW_MS - 60_000,
    });
    const seq0Record = makeSampleRecord({
      key: 'saved:r-seq0',
      storageId: 'r-seq0',
      catalogVersion: 'V3_1',
      seenAt: nowMs - 60_000,
    });
    // Force seq0 via catalogVersion + seq0 marker
    seq0Record.report.catalogVersion = 'V3_1';
    seq0Record.report.lineups[1]!.squad = [{ charId: 'char_455_nothin', chessId: 'chess_char_3_20_a', name: '乌有', covenants: [], isBanned: false }];
    const demoRecord = makeSampleRecord({
      key: 'demo:sample',
      storageId: 'demo:sample',
      seenAt: nowMs - 60_000,
    });
    const r2Abort = makeSampleRecord({
      key: 'saved:r-short',
      storageId: 'r-short',
      round: 2,
      defeatedBossRounds: [],
      seenAt: nowMs - 60_000,
    });
    const alreadySubmitted = makeSampleRecord({
      key: 'saved:r-done',
      storageId: 'r-done',
      seenAt: nowMs - 30_000,
    });
    const activeLive = makeSampleRecord({
      key: 'saved:r-live',
      storageId: 'r-live',
      seenAt: nowMs - 5_000,
    });
    markMetaMatchSubmitted('r-done');

    const picked = selectLocalRecordsForMetaBackfill(
      [recentR14Exit, tooOld, seq0Record, demoRecord, r2Abort, alreadySubmitted, activeLive, recentNew],
      { nowMs, excludeKeys: new Set(['r-live']) },
    );

    // Ordered newest first; includes R14 exit-to-lobby match; excludes old/seq0/demo/short/submitted/live
    assert.deepEqual(
      picked.map(r => r.storageId),
      ['r-new', 'r-r14'],
    );
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('runLocalHistoryMetaBackfill paces uploads, enforces session/daily UTC caps, and stops cleanly on rate limits or network outages', async () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const nowMs = SEQ1_TS + 3 * 86_400_000;
    const history = [1, 2, 3, 4].map(i =>
      makeSampleRecord({
        key: `saved:m-${i}`,
        storageId: `m-${i}`,
        match: i,
        seenAt: nowMs - (5 - i) * 3_600_000,
      }),
    );

    const sleeps: number[] = [];
    const sentOrder: string[] = [];
    const res1 = await runLocalHistoryMetaBackfill({
      getHistory: () => history,
      now: () => nowMs,
      intervalMs: 6500,
      maxPerSession: 2,
      maxPerDay: 3,
      sleep: async ms => { sleeps.push(ms); },
      submitImpl: async payload => {
        sentOrder.push(payload.matchDedupeHash);
        return { ok: true, accepted: true };
      },
    });
    assert.equal(res1.stoppedReason, 'session_cap');
    assert.equal(res1.submitted, 2);
    assert.deepEqual(sleeps, [6500]);
    assert.equal(hasMetaMatchSubmitted('m-4'), true);
    assert.equal(hasMetaMatchSubmitted('m-3'), true);
    assert.equal(hasMetaMatchSubmitted('m-2'), false);
    assert.equal(getBackfillDailyUsed(nowMs), 2);
    assert.equal(getRemainingBackfillDailyQuota(nowMs, 3), 1);

    // Next session same UTC day -> hits daily_cap after 1 more match
    const res2 = await runLocalHistoryMetaBackfill({
      getHistory: () => history,
      now: () => nowMs,
      intervalMs: 0,
      maxPerSession: 10,
      maxPerDay: 3,
      sleep: async () => {},
      submitImpl: async () => ({ ok: true, accepted: false, duplicate: true }),
    });
    assert.equal(res2.stoppedReason, 'daily_cap');
    assert.equal(res2.duplicate, 1);
    assert.equal(hasMetaMatchSubmitted('m-2'), true);
    assert.equal(hasMetaMatchSubmitted('m-1'), false);

    // Next UTC day -> quota resets and uploads final remaining local report
    const nextDayMs = nowMs + 86_400_000;
    assert.equal(getRemainingBackfillDailyQuota(nextDayMs, 3), 3);
    const res3 = await runLocalHistoryMetaBackfill({
      getHistory: () => history,
      now: () => nextDayMs,
      intervalMs: 0,
      maxPerSession: 10,
      maxPerDay: 3,
      sleep: async () => {},
      submitImpl: async () => ({ ok: true, accepted: true }),
    });
    assert.equal(res3.stoppedReason, 'completed');
    assert.equal(res3.submitted, 1);
    assert.equal(hasMetaMatchSubmitted('m-1'), true);

    // Throttled / 429 / consecutive network errors stop immediately without marking failed matches submitted
    const extra = [10, 11, 12, 13].map(i =>
      makeSampleRecord({ key: `saved:x-${i}`, storageId: `x-${i}`, match: i, seenAt: nextDayMs - i * 60_000 }),
    );
    const resThrottled = await runLocalHistoryMetaBackfill({
      getHistory: () => extra,
      now: () => nextDayMs,
      intervalMs: 0,
      sleep: async () => {},
      submitImpl: async () => ({ ok: true, accepted: false, throttled: true, reason: 'daily_cap_reached' }),
    });
    assert.equal(resThrottled.stoppedReason, 'throttled');
    assert.equal(resThrottled.attempted, 1);
    assert.equal(hasMetaMatchSubmitted('x-10'), false);

    const res429 = await runLocalHistoryMetaBackfill({
      getHistory: () => extra,
      now: () => nextDayMs,
      intervalMs: 0,
      sleep: async () => {},
      submitImpl: async () => { throw new PlazaApiError('rate_limited', 429, 'rate_limited'); },
    });
    assert.equal(res429.stoppedReason, 'rate_limited');
    assert.equal(res429.attempted, 1);
    assert.equal(hasMetaMatchSubmitted('x-11'), false);

    let netCalls = 0;
    const resNet = await runLocalHistoryMetaBackfill({
      getHistory: () => extra,
      now: () => nextDayMs,
      intervalMs: 0,
      sleep: async () => {},
      submitImpl: async () => {
        netCalls += 1;
        throw new Error('offline');
      },
    });
    assert.equal(resNet.stoppedReason, 'network_error');
    assert.equal(netCalls, 2);
    assert.equal(hasMetaMatchSubmitted('x-12'), false);
    assert.equal(hasMetaMatchSubmitted('x-13'), false);
    assert.equal(consumeBackfillDailyQuota(nextDayMs, 0), 1);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});

test('mobile local pending queue persists offline matches and flushes on next startup', async () => {
  const orig = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: makeMemoryLocalStorage(), configurable: true });
  try {
    const nowMs = SEQ1_TS + 86_400_000;
    const payload = (await buildAnonymousMetaPayloadFromRecord(makeSampleRecord({ seenAt: nowMs - 60_000 })))!;
    // Simulate an expired match saved 8 days ago, followed by a seq0 match and a recent active-seq match
    enqueuePendingMobileMeta('mobile:3:300', payload, nowMs - META_BACKFILL_WINDOW_MS - 10_000);
    enqueuePendingMobileMeta('mobile:2:200', { ...payload, catalogVersion: 'seq0' }, nowMs - 30_000);
    enqueuePendingMobileMeta('mobile:1:100', payload, nowMs - 60_000);

    // Only recent active-sequence entry remains readable
    const queued = readPendingMobileMetaQueue(nowMs);
    assert.deepEqual(queued.map(q => q.key), ['mobile:1:100']);

    // Startup flush uploads and removes entry cleanly
    const flushed = await flushPendingMobileMetaQueue({
      now: () => nowMs,
      intervalMs: 0,
      sleep: async () => {},
      submitImpl: async () => ({ ok: true, accepted: true }),
    });
    assert.equal(flushed.stoppedReason, 'completed');
    assert.equal(flushed.submitted, 1);
    assert.equal(hasMetaMatchSubmitted('mobile:1:100'), true);
    assert.equal(readPendingMobileMetaQueue(nowMs).length, 0);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true });
  }
});
