// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readBattleReport } from './battleReportData';
import { markArchivedBattleReport } from './battleReports';
import { shopAlertExclusions } from './deckPoolAlerts';
import {
  EVENT_SFX_DUCK_FACTOR,
  EVENT_SFX_DUCK_HOLD_MS,
  EVENT_SFX_RULES,
  buildBuiltinEventChimeWavBytes,
  createEventSfxRuntimeState,
  defaultEventSfxConfig,
  evaluateEventSfxTriggers,
  getBuiltinEventChimeUrl,
  restoreEventSfxConfig,
  type EventSfxConfig,
} from './tacticalEventSfx';
import { TacticalEventSfxPanel } from './TacticalEventSfxPanel';
import type { EventSfxController } from './tacticalRadio';

function makeSnapshot(overrides: {
  match?: number;
  round?: number;
  self?: number | null;
  modeId?: string;
  phase?: string;
  livePhase?: string;
  hp?: Record<number, number>;
  eliminated?: Record<number, number>;
  playerGameStates?: Record<number, number>;
  playerConnStates?: Record<number, number>;
  prepForceEndTs?: number | null;
  deployed?: unknown[];
  bench?: unknown[];
  shopGoods?: unknown[];
  refreshSeq?: number;
  roundsExtra?: Record<number, unknown>;
  broadcastMilestones?: unknown[];
} = {}) {
  const roundNo = overrides.round ?? 5;
  const phase = overrides.phase ?? 'prep';
  return readBattleReport({
    capture: {
      match: overrides.match ?? 100,
      round: roundNo,
      self: overrides.self === undefined ? 1 : overrides.self,
      ...(overrides.livePhase !== undefined ? { phase: overrides.livePhase } : {}),
    },
    battle_config: { mode_id: overrides.modeId ?? 'mode_multi_abyss' },
    players: { 1: '本机博士', 2: '二号队友', 3: '三号队友', 4: '四号队友' },
    hp: overrides.hp ?? { 1: 15, 2: 15, 3: 15, 4: 15 },
    ...(overrides.eliminated ? { eliminated: overrides.eliminated } : {}),
    ...(overrides.playerGameStates ? { player_game_states: overrides.playerGameStates } : {}),
    ...(overrides.playerConnStates ? { player_conn_states: overrides.playerConnStates } : {}),
    ...(overrides.prepForceEndTs !== undefined ? { prep_force_end_ts: overrides.prepForceEndTs } : {}),
    ...(overrides.broadcastMilestones ? { broadcast_milestones: overrides.broadcastMilestones } : {}),
    rounds: {
      [roundNo]: { phase },
      ...(overrides.roundsExtra ?? {}),
    },
    lineups: {
      1: {
        seat: 1,
        round: roundNo,
        shop_level: 5,
        ...(overrides.refreshSeq !== undefined ? { refresh_seq: overrides.refreshSeq } : {}),
        deployed: overrides.deployed ?? [],
        bench: overrides.bench ?? [],
        shop_goods: overrides.shopGoods ?? [],
      },
    },
  });
}

test('defaultEventSfxConfig and restoreEventSfxConfig sanitize values and preserve custom metadata safely', () => {
  const def = defaultEventSfxConfig();
  assert.equal(def.enabled, false);
  assert.equal(def.volume, 0.8);
  assert.equal(def.cooldownSec, 3);
  assert.equal(def.duckBgm, true);
  assert.equal(EVENT_SFX_DUCK_FACTOR, 0.501);
  assert.equal(EVENT_SFX_DUCK_HOLD_MS, 1500);
  for (const rule of EVENT_SFX_RULES) {
    assert.equal(def.rules[rule.id].enabled, true);
  }

  assert.deepEqual(restoreEventSfxConfig(null), def);
  assert.deepEqual(restoreEventSfxConfig('{bad'), def);

  const sanitized = restoreEventSfxConfig(JSON.stringify({
    enabled: false,
    volume: 1.9,
    cooldownSec: -2,
    duckBgm: false,
    rules: {
      shop_target_hit: { enabled: false, customTrackId: 'sfx:shop_target_hit', customTrackName: 'ding.mp3' },
      self_gold_merge: { enabled: true, customTrackId: 'sfx:self_gold_merge', customTrackName: '   ' },
    },
  }));
  assert.equal(sanitized.enabled, false);
  assert.equal(sanitized.volume, 1);
  assert.equal(sanitized.cooldownSec, 3);
  assert.equal(sanitized.duckBgm, false);
  assert.equal(sanitized.rules.shop_target_hit.enabled, false);
  assert.equal(sanitized.rules.shop_target_hit.customTrackName, 'ding.mp3');
  assert.equal(sanitized.rules.self_gold_merge.customTrackName, undefined);
  assert.equal(sanitized.rules.self_gold_merge.customTrackId, undefined);
});

test('shop_target_hit follows the Astesi recipe and never re-chases an owned elite', () => {
  const config = { ...defaultEventSfxConfig(), enabled: true };
  const unit = { char_id: 'char_274_astesi', name: '星极', tier: 2, chess_id: 'chess_char_2_18_a' };
  for (const golden of [false, true]) {
    const input = { live: true, config, nowMs: 1000, isLiteBrand: true, targetKeys: new Set<string>() };
    const state = evaluateEventSfxTriggers(createEventSfxRuntimeState(), { ...input, report: makeSnapshot() }).nextState;
    const report = makeSnapshot({
      refreshSeq: 2, deployed: [{ ...unit, inst_id: 10, is_golden: false }],
      bench: golden ? [{ ...unit, inst_id: 11, chess_id: 'chess_char_2_18_b', is_golden: true }] : [],
      shopGoods: [{ ...unit, kind: 'operator', slot: 0, price: 2, frozen: false }],
    });
    const result = evaluateEventSfxTriggers(state, { ...input, report, nowMs: 5000 });
    assert.equal(result.triggers.some(t => t.ruleId === 'shop_target_hit'), !golden);
    const withBans = { ...report, bannedCovenants: ['莱塔尼亚'] };
    withBans.lineups[1].squad = [{ chessId: unit.chess_id, charId: unit.char_id,
      name: unit.name, covenants: ['莱塔尼亚', '奥术'], isBanned: false }];
    assert.equal(evaluateEventSfxTriggers(state, { ...input, report: withBans, nowMs: 5000 })
      .triggers.some(t => t.ruleId === 'shop_target_hit'), !golden);
    const manual = new Set(shopAlertExclusions([], [], ['奥术']));
    for (const extra of [{ bannedCovenants: ['奥术'] }, { targetKeys: manual }]) {
      const banned = evaluateEventSfxTriggers(state, { ...input, report: withBans, nowMs: 5000, ...extra });
      assert.equal(banned.triggers.some(t => t.ruleId === 'shop_target_hit'), false);
    }
    const held = shopAlertExclusions([{ kind: 'operator', id: unit.char_id, name: unit.name, tier: 2, mode: 'hold' }]);
    for (const isLiteBrand of [false, true]) {
      for (const exclusions of [held, shopAlertExclusions([], [unit.name])]) {
        const targetKeys = new Set([...exclusions, unit.char_id, unit.name]);
        const silent = evaluateEventSfxTriggers(state, { report, config, live: true, isLiteBrand, targetKeys, nowMs: 5000 });
        assert.equal(silent.triggers.some(t => t.ruleId === 'shop_target_hit'), false);
      }
    }
  }
});

test('Rule 1 (shop_target_hit) triggers on wishlist and 2/3 chase-gold in prep, deduplicates refresh & buys, and ignores wishlist in Lite mode', () => {
  const cfg = { ...defaultEventSfxConfig(), enabled: true };
  const targetKeys = new Set<string>(['char_1035_wisdel', '维什戴尔']);

  // Frame 1: baseline prep (no matching shop goods)
  let state = createEventSfxRuntimeState();
  const frame1 = makeSnapshot({
    round: 5,
    refreshSeq: 0,
    shopGoods: [{ kind: 'operator', slot: 0, price: 3, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 }],
  });
  let res = evaluateEventSfxTriggers(state, { report: frame1, live: true, targetKeys, config: cfg, nowMs: 1_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  // Frame 2: Full mode wishlist hit in shop -> triggers
  const frame2 = makeSnapshot({
    round: 5,
    refreshSeq: 1,
    shopGoods: [
      { kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 },
      { kind: 'operator', slot: 1, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
    ],
    bench: [
      { inst_id: 11, chess_id: 'c_h1', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
      { inst_id: 12, chess_id: 'c_h2', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: frame2, live: true, targetKeys, config: cfg, nowMs: 2_000 });
  state = res.nextState;
  assert.equal(res.triggers.length, 1);
  assert.equal(res.triggers[0].ruleId, 'shop_target_hit');

  // Frame 3: Player buys Wisdel in the SAME refreshSeq=1 -> remaining chase-gold Hodrer was already seen -> no re-trigger!
  const frame3 = makeSnapshot({
    round: 5,
    refreshSeq: 1,
    shopGoods: [
      { kind: 'operator', slot: 1, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
    ],
    bench: [
      { inst_id: 11, chess_id: 'c_h1', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
      { inst_id: 12, chess_id: 'c_h2', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: frame3, live: true, targetKeys, config: cfg, nowMs: 6_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  // Frame 4: Already golden target in wishlist must NOT trigger on next refresh
  const frame4 = makeSnapshot({
    round: 5,
    refreshSeq: 2,
    deployed: [{ inst_id: 20, chess_id: 'c_w', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: true }],
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 }],
  });
  // First establish golden baseline on frame4? Wait: frame4 also introduces golden Wisdel (rule 3), so check rule 1 absent!
  res = evaluateEventSfxTriggers(state, { report: frame4, live: true, targetKeys, config: cfg, nowMs: 10_000 });
  state = res.nextState;
  assert.equal(res.triggers.some(t => t.ruleId === 'shop_target_hit'), false);

  // Lite mode ignores wishlist targetKeys and ONLY triggers on 2/3 chase-gold
  let liteState = createEventSfxRuntimeState();
  const liteBase = makeSnapshot({ match: 101, round: 3, refreshSeq: 0 });
  liteState = evaluateEventSfxTriggers(liteState, {
    report: liteBase,
    live: true,
    targetKeys,
    config: cfg,
    nowMs: 1_000,
    isLiteBrand: true,
  }).nextState;

  const liteWishlistOnly = makeSnapshot({
    match: 101,
    round: 3,
    refreshSeq: 1,
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 }],
  });
  const liteRes1 = evaluateEventSfxTriggers(liteState, {
    report: liteWishlistOnly,
    live: true,
    targetKeys,
    config: cfg,
    nowMs: 5_000,
    isLiteBrand: true,
  });
  liteState = liteRes1.nextState;
  assert.deepEqual(liteRes1.triggers, []);

  const liteChaseGold = makeSnapshot({
    match: 101,
    round: 3,
    refreshSeq: 2,
    bench: [
      { inst_id: 1, chess_id: 'c1', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false },
      { inst_id: 2, chess_id: 'c2', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false },
    ],
    shopGoods: [{ kind: 'operator', slot: 0, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 }],
  });
  const liteRes2 = evaluateEventSfxTriggers(liteState, {
    report: liteChaseGold,
    live: true,
    targetKeys,
    config: cfg,
    nowMs: 9_000,
    isLiteBrand: true,
  });
  assert.equal(liteRes2.triggers.length, 1);
  assert.equal(liteRes2.triggers[0].ruleId, 'shop_target_hit');
});

test('Rule 2 (prep_urgent_ready) triggers on 3-wait-1 solo bottleneck and <=10s unready countdown, at most once per round', () => {
  const cfg = { ...defaultEventSfxConfig(), enabled: true };
  let state = createEventSfxRuntimeState();

  // Frame 1: R4 prep, nobody ready yet (state 2 = unready, state 3 = ready), countdown > 10s
  const frame1 = makeSnapshot({
    match: 102,
    round: 4,
    playerGameStates: { 1: 2, 2: 2, 3: 2, 4: 2 },
    playerConnStates: { 1: 1, 2: 1, 3: 1, 4: 1 },
    prepForceEndTs: 100,
  });
  state = evaluateEventSfxTriggers(state, { report: frame1, live: true, config: cfg, nowMs: 70_000 }).nextState;

  // Frame 2: R4 prep becomes 3-wait-1 with seat 1 as solo bottleneck -> triggers
  const frame2 = makeSnapshot({
    match: 102,
    round: 4,
    playerGameStates: { 1: 2, 2: 3, 3: 3, 4: 3 },
    playerConnStates: { 1: 1, 2: 1, 3: 1, 4: 1 },
    prepForceEndTs: 100,
  });
  let res = evaluateEventSfxTriggers(state, { report: frame2, live: true, config: cfg, nowMs: 75_000 });
  state = res.nextState;
  assert.equal(res.triggers.length, 1);
  assert.equal(res.triggers[0].ruleId, 'prep_urgent_ready');

  // Frame 3: Still R4 prep and countdown hits <= 10s -> capped at 1x per round, silent!
  res = evaluateEventSfxTriggers(state, { report: frame2, live: true, config: cfg, nowMs: 92_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  // Frame 4: R5 prep starts with unready (2) and countdown <= 10s (8s left) -> triggers for R5!
  const frame4 = makeSnapshot({
    match: 102,
    round: 5,
    playerGameStates: { 1: 2, 2: 2, 3: 3, 4: 2 },
    playerConnStates: { 1: 1, 2: 1, 3: 1, 4: 1 },
    prepForceEndTs: 200,
  });
  res = evaluateEventSfxTriggers(state, { report: frame4, live: true, config: cfg, nowMs: 192_000 });
  state = res.nextState;
  assert.equal(res.triggers.length, 1);
  assert.equal(res.triggers[0].ruleId, 'prep_urgent_ready');

  // Frame 5: R6 prep with countdown <= 10s BUT self already ready (3) -> silent!
  const frame5 = makeSnapshot({
    match: 102,
    round: 6,
    playerGameStates: { 1: 3, 2: 2, 3: 2, 4: 2 },
    playerConnStates: { 1: 1, 2: 1, 3: 1, 4: 1 },
    prepForceEndTs: 300,
  });
  res = evaluateEventSfxTriggers(state, { report: frame5, live: true, config: cfg, nowMs: 295_000 });
  assert.deepEqual(res.triggers, []);
});

test('Rule 3 (self_gold_merge), Rule 4 (boss_damage_milestone), Rule 5 (assist_elite_kill), and Rule 6 (teammate_milestone) detect exact edges', () => {
  const cfg = { ...defaultEventSfxConfig(), enabled: true };
  let state = createEventSfxRuntimeState();

  // Frame 1: baseline
  const base = makeSnapshot({
    match: 103,
    round: 8,
    phase: 'prep',
    deployed: [{ inst_id: 1, chess_id: 'ca', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false }],
  });
  state = evaluateEventSfxTriggers(state, { report: base, live: true, config: cfg, nowMs: 1_000 }).nextState;

  // Rule 3: New golden operator in bench -> triggers once
  const gold1 = makeSnapshot({
    match: 103,
    round: 8,
    phase: 'prep',
    deployed: [{ inst_id: 1, chess_id: 'ca', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: true }],
  });
  let res = evaluateEventSfxTriggers(state, { report: gold1, live: true, config: cfg, nowMs: 2_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['self_gold_merge']);

  // Moving same golden unit to bench -> NO duplicate trigger
  const gold1Moved = makeSnapshot({
    match: 103,
    round: 8,
    phase: 'prep',
    deployed: [],
    bench: [{ inst_id: 1, chess_id: 'ca', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: true }],
  });
  res = evaluateEventSfxTriggers(state, { report: gold1Moved, live: true, config: cfg, nowMs: 6_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  // Second golden copy of same operator -> instance growth -> triggers!
  const gold2 = makeSnapshot({
    match: 103,
    round: 8,
    phase: 'prep',
    deployed: [{ inst_id: 1, chess_id: 'ca', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: true }],
    bench: [{ inst_id: 2, chess_id: 'ca', char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: true }],
  });
  res = evaluateEventSfxTriggers(state, { report: gold2, live: true, config: cfg, nowMs: 10_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['self_gold_merge']);

  // Rule 5: Assist elite kill increases for self seat (1) while teammate seat (2) is ignored
  const assistTeamOnly = makeSnapshot({
    match: 103,
    round: 9,
    phase: 'assist',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: {
        phase: 'assist',
        assist_kills_by_operator: [
          { seat: 2, char_id: 'char_4133_logos', name: '逻各斯', kills: 3, elite_kills: 2, victim_seats: [3] },
          { seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 2, elite_kills: 0, victim_seats: [2] },
        ],
      },
    },
  });
  res = evaluateEventSfxTriggers(state, { report: assistTeamOnly, live: true, config: cfg, nowMs: 14_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  const assistSelfElite = makeSnapshot({
    match: 103,
    round: 9,
    phase: 'assist',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: {
        phase: 'assist',
        assist_kills_by_operator: [
          { seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] },
        ],
      },
    },
  });
  res = evaluateEventSfxTriggers(state, { report: assistSelfElite, live: true, config: cfg, nowMs: 18_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['assist_elite_kill']);

  // Rule 6: Teammate broadcastMilestones (code=1 & code=2); self seat ignored & deduplicated
  const bm1 = makeSnapshot({
    match: 103,
    round: 10,
    phase: 'prep',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: assistSelfElite.rounds.reduce<Record<number, unknown>>((acc, r) => {
      if (r.number === 9) {
        acc[9] = { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] }] };
      }
      return acc;
    }, {}),
    broadcastMilestones: [
      { code: 1, seat: 1, round: 8, args: [] }, // own seat -> ignored
      { code: 1, seat: 2, round: 10, args: [] }, // teammate first gold -> triggers!
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: bm1, live: true, config: cfg, nowMs: 22_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['teammate_milestone']);

  // Same milestone re-sent -> deduplicated; new code=2 from seat 3 after cooldown -> triggers!
  const bm2 = makeSnapshot({
    match: 103,
    round: 11,
    phase: 'prep',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] }] },
    },
    broadcastMilestones: [
      { code: 1, seat: 2, round: 10, args: [] },
      { code: 2, seat: 3, round: 11, args: [] },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: bm2, live: true, config: cfg, nowMs: 26_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['teammate_milestone']);

  // Rule 4: Boss 50% then 80% in R14
  const boss45 = makeSnapshot({
    match: 103,
    round: 14,
    phase: 'boss',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] }] },
      14: { phase: 'boss', boss_hp: 10_000_000, boss_percent: { 1: 45 } },
    },
    broadcastMilestones: [
      { code: 1, seat: 2, round: 10, args: [] },
      { code: 2, seat: 3, round: 11, args: [] },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: boss45, live: true, config: cfg, nowMs: 30_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers, []);

  const boss52 = makeSnapshot({
    match: 103,
    round: 14,
    phase: 'boss',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] }] },
      14: { phase: 'boss', boss_hp: 10_000_000, boss_percent: { 1: 52 } },
    },
    broadcastMilestones: [
      { code: 1, seat: 2, round: 10, args: [] },
      { code: 2, seat: 3, round: 11, args: [] },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: boss52, live: true, config: cfg, nowMs: 34_000 });
  state = res.nextState;
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['boss_damage_milestone']);

  const boss83 = makeSnapshot({
    match: 103,
    round: 14,
    phase: 'boss',
    deployed: gold2.lineups[1].deployed,
    bench: gold2.lineups[1].bench,
    roundsExtra: {
      9: { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_143_ghost', name: '幽灵鲨', kills: 3, elite_kills: 1, victim_seats: [2] }] },
      14: { phase: 'boss', boss_hp: 10_000_000, boss_percent: { 1: 83 } },
    },
    broadcastMilestones: [
      { code: 1, seat: 2, round: 10, args: [] },
      { code: 2, seat: 3, round: 11, args: [] },
    ],
  });
  res = evaluateEventSfxTriggers(state, { report: boss83, live: true, config: cfg, nowMs: 38_000 });
  assert.deepEqual(res.triggers.map(t => t.ruleId), ['boss_damage_milestone']);
});

test('First-frame baseline, non-live/archived silence, 3s cooldown throttling, and missing broadcastMilestones silence', () => {
  const cfg = { ...defaultEventSfxConfig(), enabled: true };
  const targetKeys = new Set(['char_1035_wisdel']);

  // 1. Mid-match first frame already containing gold + boss 85% + elite kill + broadcast + shop hit -> ZERO triggers!
  const midMatch = makeSnapshot({
    match: 200,
    round: 14,
    phase: 'prep',
    deployed: [{ inst_id: 1, chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: true }],
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 }],
    bench: [
      { inst_id: 2, chess_id: 'c2', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
      { inst_id: 3, chess_id: 'c3', char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: false },
    ],
    roundsExtra: {
      9: { phase: 'assist', assist_kills_by_operator: [{ seat: 1, char_id: 'char_1035_wisdel', name: '维什戴尔', kills: 2, elite_kills: 2, victim_seats: [2] }] },
      14: { phase: 'prep', boss_hp: 10_000_000, boss_percent: { 1: 85 } },
    },
    broadcastMilestones: [{ code: 1, seat: 2, round: 10, args: [] }],
  });
  const firstRes = evaluateEventSfxTriggers(createEventSfxRuntimeState(), {
    report: midMatch,
    live: true,
    targetKeys,
    config: cfg,
    nowMs: 1_000,
  });
  assert.deepEqual(firstRes.triggers, []);

  // 2. Non-live & archived reports never fire
  const newGold = makeSnapshot({
    match: 200,
    round: 14,
    phase: 'prep',
    deployed: [
      { inst_id: 1, chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: true },
      { inst_id: 4, chess_id: 'c4', char_id: 'char_4133_logos', name: '逻各斯', tier: 6, is_golden: true },
    ],
  });
  assert.deepEqual(
    evaluateEventSfxTriggers(firstRes.nextState, { report: newGold, live: false, targetKeys, config: cfg, nowMs: 5_000 }).triggers,
    [],
  );
  markArchivedBattleReport(newGold);
  assert.deepEqual(
    evaluateEventSfxTriggers(firstRes.nextState, { report: newGold, live: true, targetKeys, config: cfg, nowMs: 5_000 }).triggers,
    [],
  );

  // 3. 3s cooldown blocks rapid reroll spam then allows after 3000ms
  let cdState = createEventSfxRuntimeState();
  cdState = evaluateEventSfxTriggers(cdState, {
    report: makeSnapshot({ match: 201, round: 3, refreshSeq: 0 }),
    live: true,
    targetKeys,
    config: cfg,
    nowMs: 1_000,
  }).nextState;

  const hitSeq1 = makeSnapshot({
    match: 201,
    round: 3,
    refreshSeq: 1,
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 }],
  });
  let cdRes = evaluateEventSfxTriggers(cdState, { report: hitSeq1, live: true, targetKeys, config: cfg, nowMs: 2_000 });
  cdState = cdRes.nextState;
  assert.equal(cdRes.triggers.length, 1);

  // 1.5s later (< 3s CD) -> suppressed!
  const hitSeq2 = makeSnapshot({
    match: 201,
    round: 3,
    refreshSeq: 2,
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 }],
  });
  cdRes = evaluateEventSfxTriggers(cdState, { report: hitSeq2, live: true, targetKeys, config: cfg, nowMs: 3_500 });
  cdState = cdRes.nextState;
  assert.deepEqual(cdRes.triggers, []);

  // 3.1s after first trigger -> allowed!
  const hitSeq3 = makeSnapshot({
    match: 201,
    round: 3,
    refreshSeq: 3,
    shopGoods: [{ kind: 'operator', slot: 0, price: 6, frozen: false, char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6 }],
  });
  cdRes = evaluateEventSfxTriggers(cdState, { report: hitSeq3, live: true, targetKeys, config: cfg, nowMs: 5_100 });
  assert.equal(cdRes.triggers.length, 1);

  // 4. Missing broadcastMilestones keeps Rule 6 naturally silent
  assert.equal(hitSeq3.broadcastMilestones, undefined);
});

test('All 6 built-in event chime WAV generators produce valid non-empty 16-bit PCM RIFF/WAVE bytes', () => {
  for (const rule of EVENT_SFX_RULES) {
    const bytes = buildBuiltinEventChimeWavBytes(rule.id);
    assert.ok(bytes.length > 44, `${rule.id} WAV must exceed 44-byte header`);
    const ascii = (start: number, len: number) => String.fromCharCode(...bytes.slice(start, start + len));
    assert.equal(ascii(0, 4), 'RIFF');
    assert.equal(ascii(8, 4), 'WAVE');
    assert.equal(ascii(12, 4), 'fmt ');
    assert.equal(ascii(36, 4), 'data');

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(view.getUint16(20, true), 1); // PCM
    assert.equal(view.getUint16(22, true), 1); // Mono
    const sampleRate = view.getUint32(24, true);
    assert.equal(view.getUint16(34, true), 16); // 16-bit
    const dataBytes = view.getUint32(40, true);
    assert.equal(dataBytes, bytes.length - 44);
    const durationSec = (dataBytes / 2) / sampleRate;
    assert.ok(durationSec >= 0.25 && durationSec <= 0.50, `${rule.id} duration=${durationSec}s`);

    let hasNonZeroSample = false;
    for (let i = 44; i + 1 < bytes.length; i += 2) {
      if (view.getInt16(i, true) !== 0) {
        hasNonZeroSample = true;
        break;
      }
    }
    assert.equal(hasNonZeroSample, true, `${rule.id} must have non-zero audio samples`);
    assert.ok(getBuiltinEventChimeUrl(rule.id).length > 0);
  }
});

test('TacticalEventSfxPanel renders cleanly for Full and Lite with zero internal jargon or shell version leaks', () => {
  const makeMockController = (cfg: EventSfxConfig): EventSfxController => ({
    config: cfg,
    setEnabled: () => {},
    setVolume: () => {},
    setCooldownSec: () => {},
    setDuckBgm: () => {},
    setRuleEnabled: () => {},
    uploadRuleAudio: async () => true,
    resetRuleAudio: async () => {},
    previewRule: () => {},
    lastTriggered: null,
    activeRuleId: null,
    isDuckingBgm: false,
    error: '',
  });

  const forbidden = /WebAudio|AudioContext|HTMLAudioElement|IndexedDB|down\s*366|code\s*=\s*[12]|纯前端|3\.1\.2/i;

  const fullCfg = defaultEventSfxConfig();
  fullCfg.rules.self_gold_merge = {
    enabled: true,
    customTrackId: 'sfx:self_gold_merge',
    customTrackName: 'my-gold.mp3',
  };
  const fullHtml = renderToStaticMarkup(
    createElement(TacticalEventSfxPanel, { controller: makeMockController(fullCfg), hasBgm: true, isLiteBrand: false }),
  );
  assert.match(fullHtml, /关键事件提示音/);
  assert.match(fullHtml, /商店刷出心愿核心 \/ 差 1 追金/);
  assert.match(fullHtml, /触发时自动压低背景音/);
  assert.match(fullHtml, /my-gold\.mp3/);
  assert.match(fullHtml, /恢复默认/);
  assert.match(fullHtml, /试听触发/);
  assert.doesNotMatch(fullHtml, forbidden);

  const liteHtml = renderToStaticMarkup(
    createElement(TacticalEventSfxPanel, { controller: makeMockController(defaultEventSfxConfig()), hasBgm: false, isLiteBrand: true }),
  );
  assert.match(liteHtml, /商店刷出差 1 张追金干员/);
  assert.doesNotMatch(liteHtml, /心愿/);
  assert.doesNotMatch(liteHtml, /触发时自动压低背景音/);
  assert.doesNotMatch(liteHtml, forbidden);
});
