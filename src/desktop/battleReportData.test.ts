// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { heavyReportHistory } from '../../tests/reportHistoryFixture';
import { ReportPersistence } from './useReportPersistence';
import { BossDamage, LeaderInlineBar } from './BattleReportPanels';
import { NpcapSetupBanner } from './NpcapSetupBanner';
import { RoundMatrix, WaveDetails } from './BattleReportRounds';
import { SpawnPreview } from './BattleReportSpawns';
import { laneKinds, laneLeaks, roundOutcome } from './battleRoundOutcome';
import { demoReport } from './demo/battleReportFixture';
import { BattleReportRoster } from './BattleReportRoster';
import { readDeckPool } from './combatTelemetry';
import { computeEquipOdds, computeOperatorOdds } from './deckPoolMath';
import { defaultBossRound, detectWorkerCatalogOrigin, groupForecastWaves, hasBossDamage, ownLeakKinds, ownLeakPower, ownRoundLeaks, readBattleReport, repairReportDiyOperators, reportProgress, resolvePreviewRound,
  roundMetrics, visibleSpawnRows, type BattleReport, type ReportRoundFilter } from './battleReportData';
import { captureChannel, isArchivedBattleReport, mergeLoadedHistory, reportWithPlayerNames, setReportPlayerNames, setReportSelfSeat,
  updateLiveReport, type ReportRecord, type ReportRecords, type ReportStoreBridge } from './battleReports';
import { BOND_ID_TO_COVENANT, mapBannedBondsToCovenants } from './covenantBonds';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES } from '../data/strongholdData';
import portraits from './enemyPortraits.json';
import { formatHotPatchLabel, formatTriggerVersionLabel, formatUiVersionLabel, parseHotPatchSuffix } from '../utils/hotUpdateDisplay';

test('hot update labels show the local shell and the active patch number', () => {
  for (const missing of [undefined, null, '']) {
    assert.equal(parseHotPatchSuffix(missing), null);
    assert.equal(formatHotPatchLabel(missing), '');
  }
  assert.equal(formatHotPatchLabel('2.4.0'), 'v2.4.0');
  assert.equal(parseHotPatchSuffix('2.4.0'), null);
  for (const patch of ['1', '12']) {
    const version = `2.4.0-p${patch}`;
    assert.equal(parseHotPatchSuffix(version), `P${patch}`);
    assert.equal(formatHotPatchLabel(version), `补丁 P${patch}`);
    assert.equal(formatUiVersionLabel(version, '2.2.0', 'builtin'), 'v2.2.0');
    assert.equal(formatTriggerVersionLabel(version, '2.2.0', 'builtin'), 'v2.2.0');
    for (const kind of ['stable', 'pending'] as const) {
      assert.equal(formatUiVersionLabel(version, '2.2.0', kind), `v2.2.0 · 补丁 P${patch}`);
      assert.equal(formatTriggerVersionLabel(version, '2.2.0', kind), `v2.2.0·P${patch}`);
      assert.equal(formatUiVersionLabel('2.4.0', '2.2.0', kind), 'v2.4.0');
      assert.equal(formatTriggerVersionLabel('2.4.0', '2.2.0', kind), 'v2.2.0');
    }
  }
});

const report = (match: number, current: number, rounds: Record<number, unknown>, self: number | null = 1) =>
  readBattleReport({ capture: { match, round: current, self }, players: {}, rounds });
const detailView = (report: BattleReport, round: ReportRoundFilter, seat = report.self) =>
  renderToStaticMarkup(createElement(WaveDetails, { report, round, seat }));

test('settlement-only reports do not substitute the recorded round for the current round', () => {
  const capture = report(1, 0, { 2: { self_leaks: 4 } });
  assert.deepEqual(reportProgress(capture, true), { number: 2, label: '最近记录 R2 · 当前回合未确认' });
  const partial = report(1, 1, { 1: { phase: 'prep' }, 2: { self_leaks: 4 } });
  assert.deepEqual(reportProgress(partial, true), reportProgress(capture, true));
});

test('labels use the last confirmed round, and history is never marked live', () => {
  const capture = report(1, 3, { 3: { phase: 'prep' } });
  assert.deepEqual(reportProgress(capture, true), { number: 3, label: '最近确认 R3' });
  assert.deepEqual(reportProgress(capture, false), { number: 3, label: '记录至 R3' });
  assert.equal(reportProgress(undefined, true).label, '等待本局记录');
});

test('Boss view prefers a recorded fight over an empty R15 and still lets R15 take over', () => {
  const r14 = { phase: 'end', boss_ended: true, boss_damage: { 1: 35000 }, boss_percent: { 1: 35 }, boss_status: 'settlement' };
  const capture = report(1, 15, { 14: r14, 15: { phase: 'prep', boss_plan: { id: 'boss_8' } } });
  assert.equal(defaultBossRound(capture), 14);
  assert.match(renderToStaticMarkup(createElement(BossDamage, { report: capture, number: 14, onRound: () => {},
    onPreview: () => {}, reference: null })), /已取得服务器伤害结算/);
  assert.equal(defaultBossRound(report(1, 15, { 14: r14, 15: { boss_official: [{ player: 2, identifier: 123, damage: 999 }] } })), 15);
});

test('leader reference prefers recorded HP and never borrows abyss HP for another mode or season', () => {
  const render = (mode: string, round = 14, hp?: number, season = 'V3_1_1') => {
    const report = readBattleReport({
      capture: { match: 1, round, self: 1 },
      players: {},
      battle_config: { mode_id: mode, catalog_version: season, boss_id: 'boss_6', hidden_boss_id: 'boss_9' },
      rounds: { [round]: { phase: 'boss', boss_hp: hp } },
    });
    return renderToStaticMarkup(createElement(LeaderInlineBar, { report, round }));
  };
  const abyss = render('mode_multi_abyss');
  assert.match(abyss, /d-report-portrait/);
  assert.match(abyss, /阿利斯泰尔，帝国余晖.*5,827,500.*基础攻击.*820.*1,030.*20.*8\.2s.*0/);
  assert.match(render('mode_multi_hard'), /参考生命.*2,331,000/);
  assert.match(render('mode_multi_hard', 15), /假想敌：铳.*3,229,200/);
  assert.match(render('mode_single_12', 15), /参考生命.*2,583,360/);
  assert.match(render('mode_multi_hard', 14, 16000000), /实局血量.*16,000,000/);
  assert.match(render('mode_multi_abyss', 14, undefined, 'V3_1'), /参考生命.*—/);
  assert.match(render('mode_unknown'), /参考生命.*—/);
});

test('Boss finished without an amount is not shown as zero or as an unseen battle', () => {
  const ended = report(1, 14, { 14: { phase: 'end', boss_ended: true, boss_status: 'unknown' } });
  const markup = renderToStaticMarkup(createElement(BossDamage, { report: ended, number: 14, onRound: () => {},
    onPreview: () => {}, reference: null }));
  assert.match(markup, /Boss 战斗阶段已结束，但未采到伤害/);
  assert.equal(hasBossDamage(ended.rounds[0]), false);
  const zero = report(1, 14, { 14: { phase: 'end', boss_damage: { 1: 0 } } });
  assert.equal(hasBossDamage(zero.rounds[0]), true);
});

test('Boss damage remains visible when a missing stage is associated by confirmed progress', () => {
  const inferred = report(1, 13, { 14: { boss_damage: { 1: 6000 }, boss_round_basis: 'inferred', boss_status: 'reported' } });
  const markup = renderToStaticMarkup(createElement(BossDamage, { report: inferred, number: 14, onRound: () => {},
    onPreview: () => {}, reference: null }));
  assert.match(markup, /6,000/);
  assert.match(markup, /回合按最近确认进度关联，等待场景校正/);
});

test('Boss damage survives a sparse same-match update and archive without leaking to a new match', () => {
  const initial = report(1, 14, { 14: { phase: 'end', boss_ended: true, boss_damage: { 1: 35000 }, boss_status: 'settlement', boss_round_basis: 'inferred' } });
  let records = updateLiveReport({ history: [] }, initial, 1, 10);
  records = updateLiveReport(records, report(1, 15, { 14: { phase: 'other' }, 15: { phase: 'prep' } }), 1, 20);
  assert.equal(records.live?.report.rounds[0].bossDamage[1], 35000);
  assert.equal(records.live?.report.rounds[0].bossRoundInferred, true);
  assert.equal(records.live?.report.rounds[0].bossEnded, true);
  records = updateLiveReport(records, null, 1, 21);
  assert.equal(records.history[0].report.rounds[0].bossDamage[1], 35000);
  records = updateLiveReport(records, report(2, 1, { 1: { phase: 'prep' } }), 1, 22);
  assert.equal(records.live?.report.rounds.some(row => row.number >= 14), false);
});

test('a ranking or local hit arriving after a settlement does not erase that settlement', () => {
  const initial = { boss_damage: { 1: 35000, 2: 0 }, boss_percent: { 1: 35, 2: 0 }, boss_status: 'settlement' };
  let records = updateLiveReport({ history: [] }, report(1, 14, { 14: initial }), 1, 10);
  const rank = { player: 1, identifier: 123, damage: 999 };
  records = updateLiveReport(records, report(1, 14, { 14: { boss_official: [rank], boss_status: 'unknown' } }), 1, 11);
  records = updateLiveReport(records, report(1, 14, { 14: { boss_uplink: { 1: 70 },
    boss_uplink_rows: [{ player: 1, attacker: 42, source: 1, damage: 70 }] } }), 1, 12);
  const result = records.live!.report;
  const [row] = result.rounds;
  assert.deepEqual(row.bossDamage, { 1: 35000, 2: 0 });
  assert.deepEqual(row.bossPercent, { 1: 35, 2: 0 });
  assert.equal(row.bossStatus, 'settlement');
  assert.equal(row.bossOfficial[0].damage, 999);
  assert.equal(row.bossUplinkRows[0].damage, 70);
  const html = renderToStaticMarkup(createElement(BossDamage, { report: result, number: 14, onRound: () => {},
    onPreview: () => {}, reference: null }));
  assert.match(html, /35,000/);
  assert.match(html, /已取得服务器伤害结算/);
  assert.match(html, /999/);
});

test('reconnecting keeps independent Boss sources while newer results replace the same source', () => {
  let records = updateLiveReport({ history: [] }, report(1, 14, { 14: {
    boss_official: [{ player: 1, identifier: 1, damage: 800 }], boss_uplink: { 1: 80 },
    boss_damage: { 1: 800 }, boss_percent: { 1: 8 }, boss_status: 'reported',
  } }), 1, 10);
  records = updateLiveReport(records, null, 1, 11);
  const corrected = report(1, 15, { 14: { boss_damage: { 1: 0, 2: 900 }, boss_status: 'settlement',
    boss_official: [{ player: 2, identifier: 2, damage: 900 }] }, 15: { phase: 'prep' } });
  records = updateLiveReport(records, corrected, 1, 12);
  const [r14, r15] = records.live!.report.rounds;
  assert.deepEqual(r14.bossDamage, { 1: 0, 2: 900 });
  assert.deepEqual(r14.bossPercent, {}); // A superseded total cannot supply the new percentage.
  assert.deepEqual(r14.bossOfficial.map(hit => hit.damage), [900]);
  assert.deepEqual(r14.bossUplink, { 1: 80 });
  assert.equal(hasBossDamage(r15), false);
});

test('a positive Boss ranking retires an all-zero snapshot in either arrival order, including reconnect', () => {
  const first = report(1, 14, { 14: { phase: 'prep', boss_damage: { 1: 0 }, boss_percent: { 1: 0 },
    boss_status: 'reported', boss_round_basis: 'inferred' } });
  const records = updateLiveReport({ history: [] }, first, 1, 10);
  for (const player of [1, 2]) {
    const ranking = report(1, 14, { 14: { phase: 'prep', boss_damage: {}, boss_percent: {}, boss_status: 'unknown',
      boss_official: [{ player, identifier: 1, damage: 900 }], boss_round_basis: 'confirmed' } });
    const archived = updateLiveReport(updateLiveReport({ history: [] }, ranking, 1, 10), null, 1, 11);
    for (const state of [updateLiveReport(records, ranking, 1, 11), updateLiveReport(archived, first, 1, 12)]) {
      const result = state.live!.report, [row] = result.rounds;
      assert.deepEqual(row.bossDamage, {});
      assert.deepEqual(row.bossPercent, {});
      assert.equal(row.bossStatus, 'unknown');
      const html = renderToStaticMarkup(createElement(BossDamage, { report: result, number: 14, onRound: () => {},
        onPreview: () => {}, reference: null }));
      assert.match(html, /已收到榜单，未取得服务器伤害结算/);
      assert.doesNotMatch(html, /0% · 0|等待场景校正/);
    }
  }
});

test('a Boss ranking invalidates a conflicting zero but preserves the other seats of a mixed settlement', () => {
  const first = report(1, 14, { 14: { boss_damage: { 1: 35000, 2: 0, 3: 0 }, boss_percent: { 1: 35, 2: 0, 3: 0 },
    boss_status: 'settlement' } });
  const next = report(1, 14, { 14: { boss_official: [{ player: 2, identifier: 123, damage: 900 }] } });
  const [row] = updateLiveReport(updateLiveReport({ history: [] }, first, 1, 10), next, 1, 11).live!.report.rounds;
  assert.deepEqual(row.bossDamage, { 1: 35000, 3: 0 });
  assert.deepEqual(row.bossPercent, { 1: 35, 3: 0 });
  assert.equal(row.bossStatus, 'settlement');
});

test('an inferred Boss ranking keeps its warning until the round is explicitly confirmed', () => {
  const ranking = { boss_official: [{ player: 2, identifier: 1, damage: 900 }], boss_round_basis: 'inferred' };
  let records = updateLiveReport({ history: [] }, report(1, 14, { 14: ranking }), 1, 10);
  for (const update of [{ phase: 'other' }, { boss_uplink: { 2: 30 } }, { boss_ended: true, boss_round_basis: 'inferred' }]) {
    records = updateLiveReport(records, report(1, 14, { 14: update }), 1, 11);
    assert.equal(records.live!.report.rounds[0].bossRoundInferred, true);
    assert.equal(records.live!.report.rounds[0].bossOfficial[0].damage, 900);
  }
  for (const confirmation of [{ phase: 'prep', boss_round_basis: 'confirmed' }, { phase: 'boss' }]) {
    const result = updateLiveReport(records, report(1, 14, { 14: confirmation }), 1, 12).live!.report;
    assert.equal(result.rounds[0].bossRoundInferred, false);
    assert.equal(result.rounds[0].bossOfficial[0].damage, 900);
  }
});

test('direct local leak counts take precedence over cooperative counts for the own seat only', () => {
  const capture = report(1, 3, { 3: { leaks: { 1: 0, 2: 6 }, leaks_status: 'reported', self_leaks: 3 } });
  const [row] = capture.rounds;
  assert.equal(ownRoundLeaks(row, capture), 3);
  assert.equal(roundMetrics(row, 1, capture.self)[0]?.value, 3);
  assert.equal(roundMetrics(row, 2, capture.self)[0]?.value, 6);
  assert.equal(roundMetrics(row, 1, capture.self)[3], undefined);
});

test('observed zero, missing settlement, and a legacy unassigned local settlement stay distinct', () => {
  const capture = report(1, 0, { 1: { self_leaks: 0 }, 2: {}, 3: { unassigned_self_leaks: 5 } }, null);
  assert.deepEqual(capture.rounds.map(row => ownRoundLeaks(row, capture)), [0, undefined, 5]);
});

const assetHook = `export async function load(url, context, nextLoad) {
  const path = url.split('?')[0];
  if (path.endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {};' };
  if (path.endsWith('.webp')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(path) };
  return nextLoad(url, context);
}`;
register(`data:text/javascript;base64,${Buffer.from(assetHook).toString('base64')}`, import.meta.url);

test('Lite uses the selected lane metric without borrowing a local settlement for a teammate', async () => {
  const { LiteCockpitView } = await import('./LiteCockpitView');
  const mini = (data: BattleReport, seat = data.self) => renderToStaticMarkup(createElement(LiteCockpitView, {
    report: data, seat, live: true, status: 'listening', history: [],
    onSelectRecord: () => {}, onSelectSeat: () => {}, onJumpTab: () => {},
  })).split('lite-rounds-mini')[1].split('</button>')[0];
  const held = report(1, 3, { 3: { self_leaks: 0, leaks: { 1: 3, 2: 2 }, leaks_status: 'reported',
    skipped_hp_costs: { 1: 7 }, all_players_leaked: true, assists_others: { 1: 2 } } });
  assert.equal(held.rounds[0].leaks[1], 3, 'keep the cooperative observation separate');
  assert.equal(held.rounds[0].allPlayersLeaked, false);
  assert.match(mini(held), /零漏协防.*漏 <b>0<\/b>/);
  assert.match(mini(held, 2), /漏 2.*漏 <b>2<\/b>/);
  const local = report(1, 3, { 3: { self_leaks: 3, leaks: { 1: 0, 2: 0, 3: 0, 4: 0 }, leaks_status: 'reported' } });
  assert.match(mini(local), /漏 3.*漏 <b>3<\/b>/);
  const partial = report(1, 3, { 3: { self_leaks: 3, leaks_status: 'observed', leak_minimums: { 2: 2 }, skipped_hp_costs: { 3: 5 } } });
  assert.match(mini(partial, 2), /漏 ≥2.*漏 <b>≥2<\/b>/);
  assert.match(mini(partial, 3), /漏 ≈5.*漏 <b>≈5<\/b>/);
  assert.match(mini(partial, 4), /漏 <b>—<\/b>/);
  assert.doesNotMatch(mini(partial, 4), /全队零漏|漏 3/);
  assert.match(mini(report(1, 3, { 3: { unassigned_self_leaks: 4 } }, null)), /漏 4.*漏 <b>4<\/b>/);
});

test('更正后本路为零时，详情和归档不能把旧协防当未兜住，盟约人数为零不能回填层数', () => {
  const game = readBattleReport({ capture: { self: 1 }, players: {},
    rounds: { 2: { self_leaks: 0, leaks: { 1: 3 }, uncovered_leaks: { 1: 1 }, uncovered_status: 'reported',
      assist_pairs: [{ killer: 2, owner: 1, count: 2 }] } },
    round_lineups: { 2: { 1: { active_bonds: [
      { bond_id: 'investShip', count: 2, active: true }, { bond_id: 'investShip', op_count: 0, count: 7, stacks: 7 },
      { bondId: 'siracusaShip', opCount: 1, count: 4, baseStacks: 3, tempStacks: 1 },
    ] } } },
  });
  assert.equal(roundOutcome(game.rounds[0], game, 1, false).tone, 'unknown');
  assert.deepEqual(game.roundLineups?.[2][1].activeBonds.map(b => [b.count, b.stacks, b.active]), [[0, 7, false], [1, 4, false]]);
});

test('deadline, planned survivors and HP costs alone do not confirm leaks; missing counts keep explicit lower bounds', () => {
  const data = readBattleReport({ capture: { self: 1 }, players: {}, prep_force_end_ts: 100, rounds: {
    3: { phase: 'settle', hp_costs: { 1: 6 }, wave_power: { rows: [{ player: 1, planned: 6 }] } },
    4: { phase: 'settle', self_leaks: 1, leak_minimums: { 1: 7, 2: 3, 3: 2 }, skipped_hp_costs: { 1: 9, 3: 1, 4: 6 } },
  } });
  const [unknown, skipped] = data.rounds;
  assert.equal(laneLeaks(unknown, data, 1), undefined);
  assert.equal(roundMetrics(unknown, 1, 1)[2]?.value, 6);
  assert.equal(laneLeaks(skipped, data, 1)?.value, 1);
  assert.equal(laneLeaks(skipped, data, 1)?.quality, undefined);
  assert.deepEqual(laneLeaks(skipped, data, 2), { value: 3, quality: 'minimum' });
  assert.deepEqual(laneLeaks(skipped, data, 3), { value: 2, quality: 'minimum' });
  assert.deepEqual(laneLeaks(skipped, data, 4), { value: 6, quality: 'estimated' });
});

test('fractional and negative local leak counts do not become observed settlements', () => {
  const capture = report(1, 0, { 1: { self_leaks: 0.5 }, 2: { unassigned_self_leaks: -1 } }, null);
  assert.deepEqual(capture.rounds.map(row => ownRoundLeaks(row, capture)), [undefined, undefined]);
});

test('disconnect archives the old live report once and a new local match starts with clean data', () => {
  const first = report(1, 4, { 4: { phase: 'prep', self_leaks: 7 } });
  let state = updateLiveReport({ history: [] }, first, 1, 100);
  state = updateLiveReport(state, null, 1, 101);
  assert.equal(state.live, undefined);
  assert.strictEqual(updateLiveReport(state, null, 1, 102), state);
  state = updateLiveReport(state, report(2, 0, { 1: { self_leaks: 0 } }), 1, 103);
  assert.deepEqual(state.live?.report.rounds.map(row => row.number), [1]);
  assert.deepEqual(state.history.map(entry => entry.report), [first]);
});

test('a new match in the same capture session replaces R9 and previews while archiving the previous match', () => {
  const withPreview = (match: number, number: number, id: string) => readBattleReport({
    capture: { match, round: 0 }, players: {}, rounds: { [number]: { self_leaks: 2 } },
    spawn_plan: [{ round: number, action: 0, enemy_id: id, name: id, count: 2 }],
  });
  const first = withPreview(1, 9, 'old_preview');
  const state = updateLiveReport(updateLiveReport({ history: [] }, first, 1, 100), withPreview(2, 1, 'new_preview'), 1, 101);
  assert.deepEqual(state.history.map(entry => entry.report), [first]);
  assert.equal(resolvePreviewRound(state.live?.report, 'follow'), 1);
  const html = renderToStaticMarkup(createElement(SpawnPreview, { report: state.live!.report, filter: 'follow', onSelect: () => {} }));
  assert.match(html, /new_preview/);
  assert.doesNotMatch(html, /old_preview/);
});

test('reconnecting a known match removes the archived duplicate and keeps its first seen time', () => {
  const first = report(1, 3, { 3: { self_leaks: 2 } });
  const active = updateLiveReport({ history: [] }, first, 1, 100);
  const disconnected = updateLiveReport(active, null, 1, 102);
  const resumed = report(1, 4, { 3: { self_leaks: 2 }, 4: { self_leaks: 0 } });
  const result = updateLiveReport(disconnected, resumed, 1, 105);
  assert.deepEqual(result.history, []);
  assert.equal(result.live?.key, active.live?.key);
  assert.equal(result.live?.seenAt, 100);
  assert.equal(result.live?.report, resumed);
});

const covered = { self_leaks: 1, assists_status: 'reported', assists_others: { 1: 4 },
  assist_pairs: [{ killer: 1, owner: 3, count: 1 }, { killer: 1, owner: 4, count: 3 }] };

test('same-match sparse updates and reconnect keep old assist pairs, but a correction can clear them', () => {
  let state = updateLiveReport({ history: [] }, report(1, 4, { 4: covered }, 3), 1, 100);
  state = updateLiveReport(state, report(1, 5, { 4: { phase: 'settle' }, 5: { phase: 'prep' } }, 3), 1, 101);
  assert.deepEqual(state.live!.report.rounds[0].assistPairs.map(pair => pair.count), [1, 3]);
  assert.equal(state.live!.report.rounds[0].assists[1], 4);
  assert.equal(state.live!.report.rounds[0].selfLeaks, 1);
  assert.equal(state.live!.report.rounds[0].phase, 'settle');
  state = updateLiveReport(state, null, 1, 102);
  state = updateLiveReport(state, report(1, 6, { 6: { phase: 'prep' } }, 3), 1, 103);
  assert.equal(state.live!.report.rounds[0].assistPairs[0].owner, 3);
  assert.deepEqual(state.live!.report.rounds.map(row => row.number), [4, 5, 6]);
  const update = report(1, 6, { 4: { ...covered, assists_others: { 1: 0 }, assist_pairs: [] } }, 3);
  state = updateLiveReport(state, update, 1, 104);
  assert.deepEqual(state.live!.report.rounds[0].assistPairs, []);
  assert.equal(state.live!.report.rounds[0].assists[1], 0);
});

test('a corrected seat does not mislabel an old assist as mine or make the pair disappear', () => {
  const provisional = readBattleReport({ capture: { match: 1, round: 4, self: 3, self_basis: 'help' }, players: {}, rounds: { 4: covered } });
  const first = updateLiveReport({ history: [] }, provisional, 1, 100);
  const state = updateLiveReport(first, report(1, 5, { 5: { phase: 'prep' } }, 2), 1, 101);
  const html = detailView(state.live!.report, 4);
  assert.match(html, /队友互兜.*1号.*3号.*1/);
  assert.doesNotMatch(html, /我给谁兜|谁给我兜/);
});

test('mergeSameMatch locks a confirmed self seat against spectator drift and null updates', () => {
  const initial = readBattleReport({
    capture: { match: 4, round: 8, self: 4 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '我' },
    eliminated: { 4: 8 },
    rounds: {
      8: {
        phase: 'settle',
        self_leaks: 1,
        self_leak_enemies: [typedEnemy],
      },
    },
  });
  let state = updateLiveReport({ history: [] }, initial, 1, 100);

  // Spectator 300/341 or sparse snapshot attempting to drift self to seat 3 or null must be ignored
  const driftedTo3 = readBattleReport({
    capture: { match: 4, round: 10, self: 3 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '我' },
    eliminated: { 4: 8 },
    rounds: { 10: { phase: 'prep' } },
  });
  state = updateLiveReport(state, driftedTo3, 1, 110);
  assert.equal(state.live!.report.self, 4);
  assert.equal(state.live!.report.selfBySettlement, false);
  assert.equal(state.live!.report.rounds[0].selfLeakEnemies?.[0].id, typedEnemy.id);

  const driftedToHelp = readBattleReport({
    capture: { match: 4, round: 11, self: 3, self_basis: 'help' },
    players: {},
    rounds: { 11: { phase: 'settle' } },
  });
  state = updateLiveReport(state, driftedToHelp, 1, 120);
  assert.equal(state.live!.report.self, 4);
  assert.equal(state.live!.report.selfBySettlement, false);

  const driftedToNull = report(4, 12, { 12: { phase: 'prep' } }, null);
  state = updateLiveReport(state, driftedToNull, 1, 130);
  assert.equal(state.live!.report.self, 4);
  assert.equal(state.live!.report.selfBySettlement, false);
});

test('manual game nicknames label assists locally and stay with that match through refresh and reconnect', () => {
  const raw = report(9, 4, { 4: covered }, 3);
  let state = updateLiveReport({ history: [] }, raw, 1, 100);
  const key = state.live!.key;
  state = setReportPlayerNames(state, key, { 1: ' 测试队友#1000 ', 2: '  ', 3: '测试本人' });
  assert.equal(state.live!.report.names[1], '');
  const named = reportWithPlayerNames(state.live!);
  assert.equal(named.names[1], '测试队友#1000');
  assert.equal(named.names[2], '');
  const view = renderToStaticMarkup(createElement(BattleReportRoster, { entry: state.live!, report: named, seat: named.self, onViewSeat: () => {},
    onSave: () => {}, onSetSelfSeat: () => {} }));
  assert.match(view, /测试队友#1000.*手填/);
  assert.match(view, /补录昵称/);
  const html = detailView(named, 4);
  assert.match(html, /谁给我兜.*测试队友#1000.*1/);

  state = updateLiveReport(state, null, 1, 101);
  assert.equal(reportWithPlayerNames(state.history[0]).names[3], '测试本人');
  state = updateLiveReport(state, report(9, 5, { 5: {} }, 3), 1, 102);
  assert.equal(reportWithPlayerNames(state.live!).names[1], '测试队友#1000');

  const nextMatch = updateLiveReport(state, report(10, 1, { 1: {} }), 1, 103);
  const nextRun = updateLiveReport(state, report(9, 1, { 1: {} }), 2, 104);
  for (const next of [nextMatch, nextRun]) {
    assert.equal(reportWithPlayerNames(next.live!).names[1], '');
    assert.deepEqual(next.live!.report.rounds.map(row => row.number), [1]);
  }
});

test('a captured name takes precedence over manual entry and a sparse update cannot erase it', () => {
  let state = updateLiveReport({ history: [] }, report(9, 4, { 4: covered }, 3), 1, 100);
  state = setReportPlayerNames(state, state.live!.key, { 1: '临时昵称', 3: '本机补录' });
  const scene = readBattleReport({ capture: { match: 9, self: 3, round: 5 }, players: { 1: '游戏内昵称#1234' },
    battle_config: { mode_id: 'mode_multi_normal' }, rounds: {} });
  state = updateLiveReport(state, scene, 1, 101);
  state = updateLiveReport(state, report(9, 6, { 6: {} }, 3), 1, 102);
  assert.equal(reportWithPlayerNames(state.live!).names[1], '游戏内昵称#1234');
  assert.equal(reportWithPlayerNames(state.live!).names[3], '本机补录');
  assert.equal(reportWithPlayerNames(state.live!).rounds[0].assistPairs[0].count, 1);
  state = setReportPlayerNames(state, state.live!.key, { 3: '' });
  assert.equal(reportWithPlayerNames(state.live!).names[3], '');
});

test('manual local seat confirmation labels my seat and assist pairs, survives same-match updates, and resets for a new match', () => {
  const raw = readBattleReport({ capture: { match: 9, round: 2 }, players: { 1: '队友甲', 2: '队友乙' }, rounds: {
    1: { self_leaks: 2, assists_status: 'reported', assists: { 4: 2 },
      assist_pairs: [{ killer: 4, owner: 2, count: 2 }] },
  } });
  let state = updateLiveReport({ history: [] }, raw, 1, 100);
  const key = state.live!.key;
  state = setReportSelfSeat(state, key, 2);
  const named = reportWithPlayerNames(state.live!);
  assert.equal(named.self, 2);
  assert.equal(named.selfManual, true);
  const roster = renderToStaticMarkup(createElement(BattleReportRoster, { entry: state.live!, report: named, seat: named.self, onViewSeat: () => {},
    onSave: () => {}, onSetSelfSeat: () => {} }));
  assert.match(roster, /2号.*队友乙.*我/);
  assert.equal((roster.match(/class="d-seat-button"/g) ?? []).length, 4);
  const matrix = detailView(named, 1);
  assert.match(matrix, /本机席位：队友乙 · 手动确认/);
  assert.match(matrix, /谁给我兜.*4号.*2/);

  state = updateLiveReport(state, readBattleReport({ capture: { match: 9, round: 3 }, players: {}, rounds: {},
    battle_config: { mode_id: 'mode_multi_normal' } }), 1, 101);
  assert.equal(reportWithPlayerNames(state.live!).self, 2);
  const nextMatch = updateLiveReport(state, readBattleReport({ capture: { match: 10, round: 1 }, players: {}, rounds: {},
    battle_config: { mode_id: 'mode_multi_normal' } }), 1, 102);
  assert.equal(reportWithPlayerNames(nextMatch.live!).self, null);
  assert.equal(nextMatch.live!.manualSelfSeat, undefined);
});

test('overview shows the captured ID and who covered my leaks rather than four anonymous columns', () => {
  const data = readBattleReport({
    capture: { self: 2, self_basis: 'help' }, players: { 2: 'SyntheticSelf#1001', 3: 'SyntheticTeammate#1002' },
    rounds: { 2: { self_leaks: 2, assists_status: 'reported', assists: { 3: 2 },
      assist_pairs: [{ killer: 3, owner: 2, count: 2 }] } },
  });
  const html = detailView(data, 2);
  assert.match(html, /2号/);
  assert.match(html, /结算关联/);
  assert.match(html, /SyntheticSelf#1001/);
  assert.match(html, /谁给我兜.*SyntheticTeammate#1002.*2/);
  assert.doesNotMatch(html, /[1234]号协防/);
  assert.equal(data.rounds[0].unattributedAssists, 0);
});

test('overview distinguishes an unrecorded assist, unknown ownership and an explicit local zero', () => {
  const capture = report(1, 0, { 1: { self_leaks: 0 }, 2: { self_leaks: 2, assists_status: 'reported', assists: { 3: 1 } } }, null);
  const html = detailView(capture, 1) + detailView(capture, 2);
  assert.match(html, /席位未确认/);
  assert.match(html, /0 只/);
  assert.match(html, /战况未确认/);
  assert.match(html, /1 只协防击杀，未能确认漏怪者/);
  assert.doesNotMatch(html, /全队无漏|我给谁兜|谁给我兜/);
});

test('spawn preview hides source, owner and power; only battle rows aggregate different routes', () => {
  const data = readBattleReport({ players: {}, spawn_plan: [
    { round: 2, action: 0, enemy_id: 'enemy_example', name: '合成敌人', count: 5, unit_power: 98765, sources: ['合成来源'] },
  ], rounds: { 2: { wave_power: { rows: [1, 2].map(player => ({ player, action: 0, planned: 3,
    enemies: [{ id: 'enemy_example', name: '合成敌人', planned: 3 }] })) } } } });
  const plan = visibleSpawnRows(data, 'plan', '2', '合成');
  const battle = visibleSpawnRows(data, 'battle', '2', 'enemy_example');
  assert.deepEqual(plan.map(row => row.count), [5]);
  assert.deepEqual(battle.map(row => row.count), [6]);
  assert.deepEqual(visibleSpawnRows(data, 'battle', '1', ''), []);
  const html = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 2, onSelect: () => {} }));
  assert.match(html, /R2 波次.*第 1 批.*合成敌人.*×5/);
  assert.doesNotMatch(html, /<table/);
  assert.doesNotMatch(html, /归属|单体战力|合成来源|98,765/);
});

const typedEnemy = { id: portraits.ids[0], name: '合成漏怪', count: 1, unit_power: 300 };

test('round log shows actual outcome portraits and labels unidentified enemies clearly', () => {
  const data = readBattleReport({ capture: { match: 1, round: 4, self: 3 }, players: {}, rounds: { 4: {
    ...covered, self_leaks: 2, self_leak_enemies: [typedEnemy],
    assist_enemies: [{ ...typedEnemy, killer: 1, owner: 3 }],
  } }, spawn_plan: [{ round: 4, enemy_id: 'preview_only', name: '预告专用', count: 2 }] });
  const html = detailView(data, 4);
  assert.match(html, /本路漏怪.*d-report-portrait.*合成漏怪.*×1.*另有 1 只未记录怪种/);
  assert.match(html, /本路被兜住.*d-report-portrait.*合成漏怪.*×1/);
  assert.match(html, /本回合出怪预告.*预告专用/);
  assert.doesNotMatch(html.split('本回合出怪预告')[0], /预告专用/);
  assert.deepEqual(ownLeakPower(data.rounds[0], data), { value: 300, quality: 'partial' });
});

test('HP damage is explicit and fills missing enemy names from the own lane', () => {
  const data = report(1, 10, { 10: { self_leaks: 10, self_leak_enemies: [], hp_costs: { 3: 10 }, assists_status: 'unknown',
    wave_power: { confirmed_players: [3], rows: [{ player: 3, planned: 10, leaked: 10, power: 3000,
      enemies: [{ id: typedEnemy.id, name: typedEnemy.name, planned: 10, leaked: 10, unit_power: 300 }] }] } } }, 3);
  const html = detailView(data, 10);
  assert.match(html, /扣血.*10 点/);
  assert.doesNotMatch(html, /无人兜底/);
  assert.match(html, /本路漏怪.*合成漏怪.*×10/);
  assert.doesNotMatch(html, /尚未记录协防/);
  assert.deepEqual(ownLeakKinds(data.rounds[0], data), [{ id: typedEnemy.id, name: typedEnemy.name, count: 10, unitPower: 300 }]);

  const unknown = report(2, 10, { 10: { self_leaks: 2, assists_status: 'unknown' } }, 3);
  const unknownHtml = detailView(unknown, 10);
  assert.match(unknownHtml, /兜底未确认/);
  assert.doesNotMatch(unknownHtml, /无人兜底/);

  const partial = report(3, 10, { 10: { self_leaks: 2, hp_costs: { 3: 2 }, assist_pairs: [{ killer: 2, owner: 3, count: 1 }] } }, 3);
  const partialHtml = detailView(partial, 10);
  assert.match(partialHtml, /本路被兜住.*1 只/);
  assert.match(partialHtml, /扣血.*2 点/);
  assert.doesNotMatch(partialHtml, /无人兜底/);
});

test('remaining escaped enemies are shown as uncovered by their owning lane', () => {
  const data = report(1, 4, { 4: { self_leaks: 2, uncovered_leaks: { 3: 2 }, uncovered_status: 'reported' } }, 3);
  const html = detailView(data, 4);
  assert.match(html, /本路无人兜底/);
  assert.match(html, /本路未兜住 2 只/);
});

test('incomplete cooperative ownership displays a lane leak count as a lower bound', () => {
  const data = report(1, 4, { 4: { leaks: { 1: 0, 2: 1, 3: 0, 4: 1 }, leaks_status: 'observed', leak_minimums: { 4: 1 } } }, null);
  const html = detailView(data, 4);
  assert.match(html, /≥1 只/);
});

test('a catalog token is rendered as a named portrait even if the seat and assist stage are missing', () => {
  const token = { id: 'enemy_1137_plasm', name: '畸变赘生物', count: 2, unit_power: 1750 };
  const data = report(1, 0, { 8: { self_leaks: 2, self_leak_enemies: [token] } }, null);
  const html = detailView(data, 8);
  assert.match(html, /本路漏怪.*d-report-portrait.*畸变赘生物.*×2/);
  assert.doesNotMatch(html, /未记录种类/);
  assert.deepEqual(ownLeakPower(data.rounds[0], data), { value: 3500, quality: undefined });
});

test('local settlement types do not borrow types from a conflicting cooperative or preview row', () => {
  const data = report(5, 2, { 2: { self_leaks: 1, leaks: { 1: 2 },
    wave_power: { confirmed_players: [1], rows: [{ player: 1, leaked: 2, power: 600,
      enemies: [{ id: typedEnemy.id, name: typedEnemy.name, leaked: 2, unit_power: 300 }] }] } } });
  assert.deepEqual(ownLeakKinds(data.rounds[0], data), []);
  assert.equal(ownLeakPower(data.rounds[0], data), undefined);
});

test('round detail separates totals and round data without showing leak power', () => {
  const data = report(1, 4, { 3: { self_leaks: 1, self_leak_enemies: [typedEnemy] },
    4: { ...covered, self_leaks: 2, self_leak_enemies: [{ ...typedEnemy, count: 2 }] }, 5: {} }, 3);
  const view = (round: number | 'all') => detailView(data, round);
  const all = view('all');
  assert.match(all, /全部回合累计.*本路漏怪.*<strong>3 只/);
  assert.doesNotMatch(all, /\*/);
  assert.match(all, /合成漏怪.*×3/);
  assert.doesNotMatch(all, /战力/);
  const single = view(4);
  assert.match(single, /R4.*本路漏怪.*<strong>2 只/);
  assert.doesNotMatch(single, /全部回合累计|×3/);
  assert.match(view(6), /R6 暂无实战记录/);
});

test('preview follows confirmed current round, lets manual pins win, and does not infer a round from previews', () => {
  const data = report(1, 4, { 3: {}, 4: {} }, 3);
  assert.equal(resolvePreviewRound(data, 'follow'), 4);
  assert.equal(resolvePreviewRound({ ...data, current: null }, 'follow'), 4);
  assert.equal(resolvePreviewRound(report(1, 4, { 4: {}, 5: { phase: 'self' } }), 'follow'), 5);
  assert.equal(resolvePreviewRound({ ...data, current: null, rounds: [] }, 'follow'), 'all');
  assert.equal(resolvePreviewRound(data, 'all'), 'all');
  assert.equal(resolvePreviewRound(data, 2), 2);
  const html = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'follow', onSelect: () => {} }));
  assert.match(html, /checked="".*仅看当前及后续回合/);
  assert.match(html, /R4 起/);
});

test('预告按已知波次显示缺口，额外出怪单独展示且不混入普通数量', () => {
  const data = readBattleReport({ capture: { match: 1, round: 4, self: 1 }, players: {}, rounds: {}, spawn_plan: [
    { round: 7, action: 0, enemy_id: 'late', name: '后续', count: 3 },
    { round: 4, action: 0, enemy_id: 'same', name: '同种', count: 2 },
    { round: 4, action: 1, enemy_id: 'same', name: '同种', count: 4 },
    { round: 4, action: -1, enemy_id: 'same', name: '同种', count: 10 },
    { round: 5, action: -1, enemy_id: 'bonus', name: '额外敌人', count: 9 },
  ] });
  const { waves } = groupForecastWaves(data.preview);
  assert.deepEqual(waves.map(w => [w.round, w.enemies[0].count]), [[4, 6], [7, 3]]);
  const html = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'all', onSelect: () => {} }));
  assert.match(html, /已收预告 2 波 · R04–R07 · 缺 R05–R06/);
  assert.match(html, /同种.*×6.*额外出怪.*×10/);
  assert.doesNotMatch(html, /×16/);
  const single = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 4, onSelect: () => {} }));
  assert.match(single, /查看全部波次/);
  assert.doesNotMatch(single, /后续<\/span>/);
});

test('出怪列表按玩法、显式配置和实际首领标记，不写死普通波次', () => {
  for (const [mode, explicit, expected] of [
    ['mode_multi_hard', [], [14, 15]], ['mode_training_2', [], [4]], ['mode_single_funny', [], [9]],
    ['mode_single_1', [], [14]], ['mode_multi_hard', [6, 8], [6, 8]],
  ] as const) {
    const data = readBattleReport({ players: {}, rounds: {}, battle_config: { mode_id: mode }, boss_rounds: explicit,
      spawn_plan: [4, 6, 8, 9, 12, 14, 15].map(round => ({ round, action: 0, enemy_id: 'wave_' + round, count: 1 })) });
    const html = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'all', onSelect: () => {} }));
    const boss = [...html.matchAll(/aria-label="R(\d+) 波次" data-key-wave="true"/g)].map(m => Number(m[1]));
    assert.deepEqual(boss, expected);
  }
});

test('预告缺失时明确标记实战来源，跟随进度时可返回已知回合', () => {
  const data = report(1, 7, { 7: { phase: 'prep' } });
  data.preview = [{ round: 3, action: 0, id: 'actual', name: '实战敌人', count: 1, kind: 'battle' }];
  const render = () => renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'follow', onSelect: () => {} }));
  assert.match(render(), /实战编排 1 波 · R03 · 暂未收到出怪预告/);
  assert.match(render(), /查看已收到的波次/);
  data.preview = [{ round: 9, action: null, id: 'chief', name: '短局首领', count: 1, kind: 'plan', boss: true }];
  assert.match(render(), /仅有首领信息，尚未收到普通波次预告/);
  assert.doesNotMatch(render(), /已收预告 1 波|R15/);
});

test('follow mode shows the nearest upcoming forecast without claiming an unconfirmed round', () => {
  const data = readBattleReport({ capture: { match: 1, round: 0, self: 1 }, players: {}, rounds: {
    1: { phase: 'settle' }, 2: { phase: 'settle' }, 3: { phase: 'settle' },
  }, spawn_plan: [
    { round: 1, action: 0, enemy_id: 'old_preview', name: '旧预告', count: 2 },
    { round: 4, action: 0, enemy_id: 'reconnect_preview', name: '重连后预告', count: 3 },
    { round: 9, action: 0, enemy_id: 'later_preview', name: '后续预告', count: 4 },
  ] });
  assert.equal(data.current, null);
  assert.equal(resolvePreviewRound(data, 'follow'), 4);
  const html = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'follow', onSelect: () => {} }));
  assert.match(html, /当前回合未确认，暂从 R4 显示/);
  assert.match(html, /重连后预告/);
  assert.match(html, /后续预告/);
  assert.doesNotMatch(html, /旧预告|<small>当前<\/small>/);
});

test('the same R9 distinguishes the five results and both scopes without borrowing local identity', () => {
  const data = readBattleReport(demoReport('settled'));
  const outcome = (n: number, seat = 3) => roundOutcome(data.rounds[n - 1], data, seat, true);
  assert.deepEqual(data.rounds.map((_, i) => outcome(i + 1).tone), ['clean', 'covered', 'covered', 'covered', 'covered', 'breached', 'clean', 'covered', 'partial']);
  assert.match(outcome(6).note, /共漏 6 只 · 无人可协防/);
  assert.equal(outcome(9).label, '本路未兜住 3 只');
  assert.equal(outcome(9, 2).label, '本路已兜住');
  assert.match(outcome(9, 1).note, /全队未兜住 7 只/);
  const r9 = data.rounds[8];
  assert.equal(laneLeaks(r9, data, 4)?.value, 8);
  assert.deepEqual(laneKinds(r9, data, 4), []);
  assert.equal(laneKinds(r9, data, 3).length, 3);
  const html = detailView(data, 9);
  assert.match(html, /谁给我兜.*1号.*3.*队友互兜.*1号.*4号.*4.*1号.*2号.*1/);
  assert.doesNotMatch(html, /点回合可查看/);
  const pending = readBattleReport(demoReport('assisting'));
  assert.equal(roundOutcome(pending.rounds[8], pending, 3, true).tone, 'assisting');
  assert.equal(roundOutcome(pending.rounds[8], pending, 3, false).tone, 'unknown');
  const pendingHtml = renderToStaticMarkup(createElement(RoundMatrix, { report: pending, live: true, onPreview: () => {} }));
  assert.match(pendingHtml, /本路已漏 6 只 · 协防结算后自动刷新怪种/);
  assert.doesNotMatch(pendingHtml, /未识别怪物/);
});

test('partial evidence, HP cost, and legacy unassigned kills cannot prove a team or personal outcome', () => {
  for (const row of [{ self_leaks: 0 }, { leaks: { 1: 0 }, leaks_status: 'reported' },
    { self_leaks: 1, assists_status: 'reported', assist_pairs: [{ killer: 1, owner: 4, count: 1 }] },
    { self_leaks: 1, uncovered_status: 'reported' }, { hp_costs: { 3: 3 } }]) {
    const data = report(1, 9, { 9: row }, 3);
    assert.equal(roundOutcome(data.rounds[0], data, 3, true).tone, 'unknown');
  }
  const data = report(1, 9, { 9: { phase: 'assist', self_leaks: 2, assists_status: 'observed',
    uncovered_status: 'observed', uncovered_leaks: { 3: 1 }, assist_pairs: [{ killer: 1, owner: 3, count: 1 }] } }, 3);
  assert.equal(roundOutcome(data.rounds[0], data, 3, true).label, '本路未兜住 ≥1 只');
  const stale = report(1, 9, { 9: { phase: 'assist', self_leaks: 6 }, 10: { phase: 'prep' } }, 3);
  assert.equal(roundOutcome(stale.rounds[0], stale, 3, true).tone, 'unknown');
  const legacy = report(1, 9, { 9: { assists_status: 'reported', assists: { 3: 1, 4: 2 }, assist_pairs: [{ killer: 3, owner: 3, count: 1 }] } }, 3);
  assert.deepEqual(legacy.rounds[0].assists, { 3: 0 });
  assert.equal(legacy.rounds[0].unattributedAssists, 2);
});

test('team settlement survives a sparse frame but a new complete empty remainder corrects it', () => {
  const original = readBattleReport(demoReport('settled'));
  let records = updateLiveReport({ history: [] }, original, 1, 1);
  const correction = (row: object) => report(1, 10, { 9: row, 10: { phase: 'prep' } }, 3);
  records = updateLiveReport(records, correction({ phase: 'settle' }), 1, 2);
  let data = records.live!.report;
  assert.equal(roundOutcome(data.rounds[8], data, 3, false).label, '本路未兜住 3 只');
  records = updateLiveReport(records, correction({ assists_status: 'reported', uncovered_status: 'reported', uncovered_leaks: {} }), 1, 3);
  data = records.live!.report;
  assert.equal(roundOutcome(data.rounds[8], data, 3, false).tone, 'covered');
  assert.equal(data.rounds[8].assistPairs.length, 0);
});

test('opening renders only received R1 to R3 forecasts and the actual count of available rounds', () => {
  const data = readBattleReport(demoReport('opening'));
  const html = renderToStaticMarkup(createElement(RoundMatrix, { report: data, onPreview: () => {} }));
  assert.equal(data.preview.length, 117);
  assert.match(html, /R1 波次.*R2 波次.*R3 波次/);
  assert.doesNotMatch(html, /R4 波次|回合详情/);
  assert.match(html, /查看全部 15 回合预告/);
});

test('spawn preview defaults to merged summary for multi-round views and shows per-batch for single rounds', () => {
  const data = readBattleReport({
    players: {}, rounds: {},
    spawn_plan: [
      { round: 5, action: 0, enemy_id: 'enemy_a', name: '宿主士兵', count: 5 },
      { round: 5, action: 1, enemy_id: 'enemy_a', name: '宿主士兵', count: 5 },
      { round: 6, action: 0, enemy_id: 'enemy_b', name: '寻险水手', count: 4 },
    ],
  });
  const merged = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 'all', onSelect: () => {} }));
  assert.match(merged, /按怪汇总/);
  assert.match(merged, /2 批/);
  assert.match(merged, /宿主士兵.*×10/);
  assert.doesNotMatch(merged, /第 1 批/);
  const single = renderToStaticMarkup(createElement(SpawnPreview, { report: data, filter: 5, onSelect: () => {} }));
  assert.match(single, /第 1 批.*宿主士兵.*×5.*第 2 批.*宿主士兵.*×5/);
});

test('round matrix shows match strip, missing rounds, skipped assists and a platform-neutral settlement hint only after the boss', () => {
  const data = report(1, 0, {
    3: { self_leaks: 0, assists_status: 'reported', uncovered_status: 'reported' },
    5: { self_leaks: 1, assists_status: 'reported', assist_pairs: [{ killer: 2, owner: 4, count: 1 }], uncovered_status: 'reported' },
    8: { self_leaks: 1, assists_status: 'unknown', uncovered_status: 'unknown' },
    9: { self_leaks: 2, assists_status: 'reported', assist_pairs: [{ killer: 2, owner: 4, count: 2 }], uncovered_status: 'reported' },
  }, 4);
  const html = renderToStaticMarkup(createElement(RoundMatrix, { report: data, live: true, onPreview: () => {} }));
  assert.match(html, /d-match-strip/);
  assert.match(html, /未记录.*R4/);
  assert.match(html, /d-round-gap.*R4.*未采到本回合结算/);
  const view = (seat: number, eliminatedAt: number) => renderToStaticMarkup(createElement(RoundMatrix, {
    report: { ...data, eliminated: { 2: eliminatedAt } }, seat, live: true, onPreview: () => {},
  }));
  const out = view(2, 5);
  assert.match(out, /未记录<\/span><b[^>]*>R1 R2 R4<\/b>/);
  for (const round of [6, 7]) assert.ok(out.includes(`R${round}</b><span>本席已淘汰</span>`));
  assert.match(view(2, 6), /R6<\/b><span>未采到本回合结算/);
  assert.match(view(4, 5), /未记录<\/span><b[^>]*>R1 R2 R4 R6 R7<\/b>/);
  assert.match(html, /未进协防 · 本路净漏/);
  const bossPreHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: data, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(bossPreHtml, /当前对局进行至 R9/);
  assert.doesNotMatch(bossPreHtml, /Npcap|暂未收到房间结算数据/);

  const r14Data = report(1, 0, { 14: { phase: 'boss' } }, 4);
  const bossHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: r14Data, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(bossHtml, /暂未收到房间结算数据（仅实时统计）/);
  assert.match(bossHtml, /下一局开始前确认采集已开启/);
  assert.doesNotMatch(bossHtml, /Npcap|自动切换驱动/);
});

test('all 26 V3_1 bond IDs map cleanly to covenant names and defeated Boss rounds render badges', () => {
  const expected = new Set<string>([...ALL_CORE_COVENANT_NAMES, ...ALL_SUB_COVENANT_NAMES]);
  const mapped = new Set(Object.values(BOND_ID_TO_COVENANT));
  assert.equal(Object.keys(BOND_ID_TO_COVENANT).length, 26);
  assert.deepEqual(mapped, expected);
  assert.deepEqual(mapBannedBondsToCovenants(['yanShip', 'preciShip', 'unknownShip', 'yanShip']), ['炎', '精准']);

  const opening = readBattleReport({
    capture: { match: 7, round: 0, self: 1 },
    players: { 1: 'Self' },
    battle_config: { mode_id: 'mode_multi_hard', banned_bonds: ['sargonShip', 'arcaneShip'] },
    defeated_boss_rounds: [14],
    rounds: { 14: { phase: 'end', boss_ended: true, boss_damage: { 1: 12000 }, boss_status: 'settlement' } },
  });
  assert.deepEqual(opening.bannedCovenants, ['萨尔贡', '奥术']);
  assert.deepEqual(opening.defeatedBossRounds, [14]);

  const merged = updateLiveReport(
    updateLiveReport({ history: [] }, opening, 1, 10),
    report(7, 15, { 15: { phase: 'prep' } }, 1),
    1, 20,
  ).live!.report;
  assert.deepEqual(merged.bannedCovenants, ['萨尔贡', '奥术']);
  assert.deepEqual(merged.defeatedBossRounds, [14]);

  const bossHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: opening, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(bossHtml, /R14 · 已击败/);
  assert.match(bossHtml, /已击败首领/);

  const mockApi = {
    getState: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    showDiagnostics: async () => {},
    setEnabled: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    installNpcap: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    openNpcapPage: async () => true,
    recheckNpcap: async () => ({ status: 'listening' as const, report: null, reportRun: 1 }),
    onState: () => () => {},
  };
  const missingHtml = renderToStaticMarkup(createElement(NpcapSetupBanner, {
    api: mockApi, npcapInstalled: false, installState: { status: 'idle' },
  }));
  assert.match(missingHtml, /未检测到 Npcap 驱动/);
  assert.match(missingHtml, /一键安装 Npcap 1\.80/);
  assert.match(missingHtml, /浏览器下 1\.80<\/button>/);
  assert.doesNotMatch(missingHtml, /本地安装包/);
  const localHtml = renderToStaticMarkup(createElement(NpcapSetupBanner, {
    api: { ...mockApi, installNpcapLocal: mockApi.installNpcap }, npcapInstalled: false, compact: true,
  }));
  assert.match(localHtml, /本地安装包<\/button>/);
  const doneHtml = renderToStaticMarkup(createElement(NpcapSetupBanner, {
    api: mockApi, npcapInstalled: true, installState: { status: 'installed', message: '已自动切换至驱动采集通道' },
  }));
  assert.match(doneHtml, /已检测到 Npcap 驱动/);
  assert.doesNotMatch(doneHtml, /已就绪|已自动切换/);
  assert.doesNotMatch(doneHtml, /一键安装 Npcap/);
});

test('full player IDs omit seat number prefix unless missing, zero estimate becomes clean, no asterisks in totals, and covered/uncovered enemy kinds always show', () => {
  const data = readBattleReport({
    capture: { match: 1, round: 4, self: 3 },
    players: { 1: '一号队员', 2: '二号队员', 3: '测试博士', 4: '' },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'enemy_9032_aclionk' },
    rounds: {
      1: {
        phase: 'settle',
        leaks: { 1: 0, 2: 7, 3: 0, 4: 0 },
        leaks_status: 'reported',
        self_leaks: 0,
        assists_status: 'reported',
        assists_others: { 1: 0, 2: 0, 3: 0, 4: 7 },
        assist_pairs: [{ killer: 4, owner: 2, count: 7 }],
        assist_enemies: [{ id: typedEnemy.id, name: '青瓷茶器', count: 7, killer: 4, owner: 2 }],
        uncovered_status: 'reported',
        uncovered_leaks: {},
      },
      2: {
        phase: 'settle',
        self_leaks: 0,
        assists_status: 'skipped',
        skipped_hp_costs: { 1: 0, 2: 8, 3: 0, 4: 0 },
        uncovered_enemies: [{ id: typedEnemy.id, name: '未兜住怪', count: 2, owner: 2 }],
      },
      4: { phase: 'self' },
    },
  });

  const matrixHtml = renderToStaticMarkup(createElement(RoundMatrix, { report: data, live: true, onPreview: () => {} }));
  // R1 本路无漏但队友漏 7 只已被兜住，怪种列依然显示“青瓷茶器 ×7”
  assert.match(matrixHtml, /青瓷茶器.*×7/);
  // R2 未兜住的怪种同样显示
  assert.match(matrixHtml, /未兜住怪.*×2/);
  // 有玩家名字时直接全量显示 ID（不拼接“3号 · 测试博士”），无名字才回退“4号”
  assert.match(matrixHtml, /d-strip-who.*测试博士/);
  assert.doesNotMatch(matrixHtml, /3号累计漏怪|<bdi>3号<\/bdi>|· 测试博士/);

  const allHtml = detailView(data, 'all');
  // 跳过协防且 0 扣血应判为“无漏”而非“≈0 只”，且全局累计不出现星号“*”，怪种明细排在底部
  assert.doesNotMatch(allHtml, /≈0|\*/);
  assert.match(allHtml, /队友互兜.*4号.*二号队员.*7.*d-bottom-enemies.*青瓷茶器/);

  // 验证图形化双栏条形图（我给谁兜 / 谁给我兜）排在上方，四席漏/兜微缩条形图居中，怪种折叠块沉底且无冗余句式
  const visualMatch = readBattleReport({
    capture: { match: 2, round: 13, self: 3 },
    players: { 1: '一号队员', 2: '二号队员', 3: '测试博士', 4: '四号队员' },
    battle_config: { mode_id: 'mode_multi_hard' },
    rounds: {
      13: {
        phase: 'settle',
        leaks: { 1: 8, 2: 21, 3: 4, 4: 1 },
        leaks_status: 'reported',
        self_leaks: 4,
        self_leak_enemies: [{ id: typedEnemy.id, name: '青瓷茶器', count: 4 }],
        assists_status: 'reported',
        assists_others: { 1: 4, 2: 0, 3: 29, 4: 0 },
        assist_pairs: [
          { killer: 3, owner: 2, count: 21 },
          { killer: 3, owner: 1, count: 8 },
          { killer: 1, owner: 3, count: 4 },
          { killer: 4, owner: 2, count: 1 },
        ],
        uncovered_status: 'reported',
        uncovered_leaks: {},
      },
    },
  });
  const visualHtml = detailView(visualMatch, 'all');
  const outIdx = visualHtml.indexOf('我给谁兜');
  const inIdx = visualHtml.indexOf('谁给我兜');
  const seatCardsIdx = visualHtml.indexOf('d-report-seat-cards');
  const bottomEnemyIdx = visualHtml.indexOf('d-bottom-enemies');
  assert.ok(outIdx > 0 && inIdx > 0);
  assert.ok(outIdx < seatCardsIdx && inIdx < seatCardsIdx);
  assert.ok(seatCardsIdx < bottomEnemyIdx);
  assert.doesNotMatch(visualHtml, /与我相关|已知数据合计|全队漏怪已全额兜住/);
});

test('R15 BossDamage strips smart quotes, uses unified team denominator, and updates donut/subtitle cleanly', () => {
  const r15Report = readBattleReport({
    capture: { match: 7, round: 15, self: 1 },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    battle_config: { mode_id: 'mode_multi_hard' },
    boss_rounds: [14, 15],
    rounds: {
      15: {
        phase: 'boss',
        boss_hp: 1500000,
        boss_damage: { 1: 901000, 2: 520000, 3: 410000, 4: 250000 },
        boss_percent: { 1: 43.3, 2: 25.0, 3: 19.7, 4: 12.0 },
        boss_status: 'reported',
        boss_official: [
          { player: 1, identifier: 1001, char_id: 'char_pramanix_2', operator_name: '“圣聆初雪”', damage: 649000 },
          { player: 2, identifier: 1002, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 44000 },
        ],
      },
    },
  });
  const html = renderToStaticMarkup(createElement(BossDamage, {
    report: r15Report, number: 15, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.doesNotMatch(html, /“圣聆初雪”|93\.7%/);
  assert.match(html, /圣聆初雪/);
  assert.match(html, /31\.2%/);
  assert.match(html, /全队输出/);
  assert.match(html, /官方前2干员合计.*其余席位见左侧总览/);
  assert.match(html, /已同步实时伤害与官方榜单/);
});

test('R11 WaveDetails applies killer seat colors to peer bars and omits duplicate covered pill', () => {
  const r11Report = readBattleReport({
    capture: { match: 8, round: 11, self: 1 },
    players: { 1: '我方', 2: '二号', 3: '三号', 4: '四号' },
    battle_config: { mode_id: 'mode_multi_hard' },
    rounds: {
      11: {
        phase: 'settle',
        self_leaks: 1,
        leaks: { 1: 1, 2: 0, 3: 2, 4: 0 },
        leaks_status: 'reported',
        assists_status: 'reported',
        assists_others: { 1: 0, 2: 1, 3: 0, 4: 2 },
        assist_pairs: [
          { killer: 2, owner: 1, count: 1 },
          { killer: 4, owner: 3, count: 2 },
        ],
        uncovered_status: 'reported',
        uncovered_leaks: {},
      },
    },
  });
  const html = detailView(r11Report, 11);
  assert.match(html, /is-peer seat-fill-4/);
  assert.match(html, /本路已兜住/);
  assert.match(html, /本路漏怪/);
  assert.doesNotMatch(html.split('d-assist-visual')[0], /本路被兜住/);
});

test('BossDamage displays Npcap downlink hint when only uplink boss damage is present without current scene', () => {
  const uplinkOnlyReport = readBattleReport({
    capture: { match: 9, self: 1 },
    players: {},
    rounds: {
      14: {
        phase: 'boss',
        boss_uplink: { 1: 420000 },
        boss_uplink_rows: [{ seat: 1, identifier: 10, char_id: 'char_4087_ines', operator_name: '伊内丝', source: 0, damage: 420000 }],
      },
    },
  });
  const uplinkHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: uplinkOnlyReport, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(uplinkHtml, /d-report-npcap-hint/);
  assert.match(uplinkHtml, /暂未收到房间结算数据（仅实时统计）/);
  assert.doesNotMatch(uplinkHtml, /Npcap|自动切换驱动/);

  const normalReport = readBattleReport({
    capture: { match: 9, round: 14, self: 1 },
    players: { 1: '我方', 2: '二号' },
    rounds: {
      14: {
        phase: 'boss',
        boss_status: 'settlement',
        boss_damage: { 1: 420000, 2: 380000 },
      },
    },
  });
  const normalHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: normalReport, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.doesNotMatch(normalHtml, /暂未收到房间结算数据（仅实时统计）/);
});

test('mergeLoadedHistory deduplicates persisted records and prevents cross-session live key collision', async () => {
  const { mergeLoadedHistory, removeHistoryRecord, updateLiveReport } = await import('./battleReports');
  const oldReport = readBattleReport({
    capture: { match: 1, round: 5, self: 1 },
    players: { 1: '旧局玩家' },
    rounds: { 5: { phase: 'settle', self_leaks: 0 } },
  });
  const saved = {
    key: 'saved:report-1732700000000-1',
    storageId: 'report-1732700000000-1',
    label: '本地对局 1',
    seenAt: 1732700000000,
    report: oldReport,
  };
  const hydrated = mergeLoadedHistory({ history: [] }, [saved, saved]);
  assert.equal(hydrated.history.length, 1);

  // New launch starts a brand-new match with run=1, match=1 -> must NOT merge into yesterday's saved match!
  const newReport = readBattleReport({
    capture: { match: 1, round: 1, self: 1 },
    players: { 1: '新局玩家' },
    rounds: { 1: { phase: 'prep' } },
  });
  const afterNew = updateLiveReport(hydrated, newReport, 1, 1732780000000);
  assert.equal(afterNew.live?.report.names[1], '新局玩家');
  assert.equal(afterNew.live?.report.rounds.length, 1);
  assert.equal(afterNew.history.length, 1);
  assert.equal(afterNew.history[0].report.names[1], '旧局玩家');

  const afterRemove = removeHistoryRecord(afterNew, saved.key);
  assert.equal(afterRemove.history.length, 0);
});

test('Boss view prefers full own uplink sum over single Top-3 operator and labels milestone floor vs 未入前3', () => {
  const partialBoss = readBattleReport({
    capture: { match: 1, round: 14, self: 2 },
    players: { 1: '队友甲', 2: '本机乙', 3: '队友丙', 4: '队友丁' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 16200000,
        boss_status: 'unknown',
        boss_official: [
          { player: 2, identifier: 101, damage: 2579000, operator_name: '艾雅法拉' },
          { player: 1, identifier: 102, damage: 2179000, operator_name: '蓝毒' },
        ],
        boss_uplink: { 2: 4100000 },
        boss_percent: { 3: 20 },
      },
    },
  });
  const html = renderToStaticMarkup(createElement(BossDamage, {
    report: partialBoss, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(html, /410万/, 'Seat 2 should display full uplink total (410万) rather than single Top-3 operator (257.9万)');
  assert.match(html, /实测 · 血25%/, 'Seat 2 uplink should be labeled 实测 + floored Boss HP share rather than misleading 全队/team share');
  assert.match(html, /单卡 · 血≥13%/, 'Seat 1 Top-3 single op should be labeled 单卡 + lower-bound floored Boss HP share');
  assert.match(html, /≥324万/, 'Seat 3 with 20% milestone should display floor ≥324万');
  assert.match(html, /达 20%/);
  assert.match(html, /未入前3/, 'Seat 4 outside Top-3 with no milestone should display clear 未入前3 label');
  assert.match(html, /已观测输出/);
});

test('HUD and Telemetry Boss HP drop to 0 when defeated and avoid bogus remaining HP during Top-3 only combat', async () => {
  const { buildHudBossTeamData } = await import('./hudTelemetryViewModel');
  const { BattleReportTelemetry } = await import('./BattleReportTelemetry');

  const defeatedReport = readBattleReport({
    capture: { match: 1, round: 15, self: 2 },
    players: { 1: '队友甲', 2: '本机乙', 3: '队友丙', 4: '队友丁' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'enemy_boss_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 15799000,
        boss_status: 'unknown',
        boss_official: [
          { player: 2, identifier: 101, damage: 2704000, operator_name: '艾雅法拉' },
          { player: 4, identifier: 102, damage: 1778000, operator_name: '霍尔海雅' },
        ],
        boss_uplink: { 2: 4694000 },
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 74.2,
      team_total_damage: 4482000,
      operators: [
        { char_id: 'char_1', name: '艾雅法拉', seat: 2, total_damage: 2704000, share_ratio: 0.6 },
        { char_id: 'char_2', name: '霍尔海雅', seat: 4, total_damage: 1778000, share_ratio: 0.4 },
      ],
      enemy_pool: {
        active_count: 1,
        defeated_count: 0,
        respawn_resets: 0,
        live_hp: 11317000,
        live_max_hp: 15799000,
        boss: { enemy_id: 'enemy_boss_1', name: '本局首领', hp: 11317000, max_hp: 15799000 },
      },
      rounds: {
        '14': {
          scope: 'coop_boss',
          source: 'protocol_wire',
          coverage: 'protocol',
          logic_seconds: 74.2,
          team_total_damage: 4482000,
          operators: [],
        },
      },
    },
  });

  const hudDefeated = buildHudBossTeamData({
    parsed: defeatedReport,
    bossRound: defeatedReport.rounds[0],
    bossPool: defeatedReport.telemetry?.enemyPool?.boss ?? null,
    bossLeader: null,
    bossElapsedSec: 74.2,
    soloMode: false,
    selfSeat: 2,
  });
  assert.equal(hudDefeated.defeated, true);
  assert.equal(hudDefeated.bossHp, 0);
  assert.equal(hudDefeated.hpPct, 0);
  assert.equal(hudDefeated.hasServerTotals, false);
  assert.equal(hudDefeated.rows.find(r => r.seat === 2)?.sourceKind, 'uplink');
  assert.equal(hudDefeated.rows.find(r => r.seat === 4)?.sourceKind, 'top3');

  const teleDefeatedHtml = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: defeatedReport }));
  assert.match(teleDefeatedHtml, /已击破 · 剩余生命 <b>0<\/b>/);

  // Mid-combat before defeat: must NOT claim maxHp - top3Sum is real remaining HP
  const midCombatReport = readBattleReport({
    ...({
      capture: { match: 1, round: 14, self: 2 },
      players: { 2: '本机乙', 4: '队友丁' },
      battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'enemy_boss_1' },
      defeated_boss_rounds: [],
      rounds: {
        14: {
          phase: 'boss',
          boss_hp: 15799000,
          boss_status: 'unknown',
          boss_official: [{ player: 2, identifier: 101, damage: 2704000, operator_name: '艾雅法拉' }],
        },
      },
      telemetry: {
        scope: 'coop_boss',
        source: 'protocol_wire',
        coverage: 'protocol',
        logic_seconds: 40,
        team_total_damage: 2704000,
        operators: [{ char_id: 'char_1', name: '艾雅法拉', seat: 2, total_damage: 2704000, share_ratio: 1 }],
        enemy_pool: {
          active_count: 1,
          defeated_count: 0,
          respawn_resets: 0,
          live_hp: 13095000,
          live_max_hp: 15799000,
          boss: { enemy_id: 'enemy_boss_1', name: '本局首领', hp: 13095000, max_hp: 15799000 },
        },
        rounds: {},
      },
    }),
  });
  const teleMidHtml = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: midCombatReport }));
  assert.match(teleMidHtml, /前3单卡已观测/);
  assert.match(teleMidHtml, /非实时剩余血量/);
});

test('Boss milestone 20% upgrades smaller Top-3 card, keeps duplicate official Top-3 cards separate, and surfaces R14 defeated residual HP cap', async () => {
  const { buildHudBossTeamData } = await import('./hudTelemetryViewModel');

  // 1. Mid-combat R15: Seat 2 has Top-3 single card 294.5万 (10%) AND 366 milestone 20% (579万) -> must upgrade to milestone!
  const midR15 = readBattleReport({
    capture: { match: 1, round: 15, self: 1 },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    rounds: {
      15: {
        phase: 'boss',
        boss_hp: 28952200,
        boss_status: 'unknown',
        boss_official: [
          { player: 1, identifier: 101, char_id: 'char_iron', operator_name: '暴躁铁皮', damage: 8100000 },
          { player: 2, identifier: 102, char_id: 'char_mlynar', operator_name: '玛恩纳', damage: 2945000 },
          { player: 1, identifier: 103, char_id: 'char_iron', operator_name: '暴躁铁皮', damage: 1150000 },
        ],
        boss_uplink: { 1: 16368000, 4: 3803000 },
        boss_percent: { 1: 50, 2: 20 },
      },
    },
  });
  const hud = buildHudBossTeamData({
    parsed: midR15,
    bossRound: midR15.rounds[0],
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 88,
    soloMode: false,
    selfSeat: 1,
  });
  const seat2 = hud.rows.find(r => r.seat === 2);
  assert.equal(seat2?.sourceKind, 'milestone', '20% milestone (579万) must override smaller Top-3 card (294.5万)');
  assert.equal(seat2?.damage, 5790440);
  assert.equal(seat2?.rank, 2, 'Upgraded Seat 2 should rank above Seat 4 (380.3万)');
  assert.equal(hud.hpPct, null, 'hpPct remains null without real server HP');
  assert.ok(hud.estRemainPct !== null && hud.estRemainPct > 0 && hud.estRemainPct < 100, 'estRemainPct drives live HP bar fill');

  // 2. Defeated R14 without server totals: duplicate Top-3 cards stay as Top 3 + missing Seat 3 shows residual upper bound (≤211.9万)
  const r14Defeated = readBattleReport({
    capture: { match: 1, round: 15, self: 1 },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 16200400,
        boss_status: 'unknown',
        boss_official: [
          { player: 1, identifier: 101, char_id: 'char_iron', operator_name: '暴躁铁皮', damage: 9000000 },
          { player: 1, identifier: 102, char_id: 'char_iron', operator_name: '暴躁铁皮', damage: 2467000 },
          { player: 2, identifier: 103, char_id: 'char_mlynar', operator_name: '玛恩纳', damage: 1517000 },
        ],
        boss_uplink: { 4: 1097000 },
      },
    },
  });
  const html = renderToStaticMarkup(createElement(BossDamage, {
    report: r14Defeated, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(html, /Top 3/, 'Two duplicate 暴躁铁皮 cards in official Top-3 must not collapse into Top 2');
  assert.match(html, /100% · 已击破/, 'Defeated partial R14 displays identical normal 100% · 已击破 header');
  assert.doesNotMatch(html, /含比例分配|data-split="true"|repeating-linear-gradient|全队估算/, 'Proportional split renders seamlessly like normal damage without stripes or proportional jargon');
  assert.match(html, /其余未上榜干员/, 'Unranked seat rows appear cleanly below real operators');
  assert.match(html, /其余单卡/);
  assert.match(html, /上报 · 血6%/, 'Teammate uplink should be labeled 上报 with floored Boss HP share instead of misleading 全队');
});

test('readBattleReport repairs unresolved DIY #286/#298 placeholders from own and cross-seat squads', () => {
  const report = readBattleReport({
    capture: { match: 7, round: 14, self: 2 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    lineups: {
      2: {
        seat: 2,
        round: 14,
        shop_level: 5,
        deployed: [
          { inst_id: 702, chess_id: 'chess_char_5_diy1_b', char_id: '', name: 'chess_char_5_diy1_b', tier: 5, is_golden: true },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [
          { chess_id: 'chess_char_5_21_a', char_id: 'char_4228_closur', name: '可露希尔', bonds: [], is_banned: false },
        ],
      },
      4: {
        seat: 4,
        round: 14,
        shop_level: 5,
        deployed: [],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [
          { chess_id: 'chess_char_5_diy1_a', char_id: 'char_1050_chen3', name: '赤刃明霄陈', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 24762000,
        boss_official: [
          { player: 2, identifier: 298, damage: 7528000 },
          { player: 2, identifier: 286, damage: 1047000 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      team_total_damage: 8575000,
      operators: [
        { char_id: 'slot_298', name: '干员 #298', seat: 2, total_damage: 7528000, share_ratio: 0.88 },
        { char_id: 'slot_286', name: '干员 #286', seat: 2, total_damage: 1047000, share_ratio: 0.12 },
      ],
      rounds: {
        14: {
          scope: 'coop_boss',
          source: 'protocol_wire',
          coverage: 'protocol',
          team_total_damage: 8575000,
          operators: [
            { char_id: 'slot_298', name: '干员 #298', seat: 2, total_damage: 7528000, share_ratio: 0.88 },
          ],
          rounds: {},
        },
      },
    },
  });

  const r14 = report.rounds.find(r => r.number === 14)!;
  assert.equal(r14.bossOfficial[0].charId, 'char_1050_chen3');
  assert.equal(r14.bossOfficial[0].operatorName, '赤刃明霄陈');
  assert.equal(r14.bossOfficial[1].operatorName, '赤刃明霄陈');
  assert.equal(report.lineups[2].deployed[0].charId, 'char_1050_chen3');
  assert.equal(report.lineups[2].deployed[0].name, '赤刃明霄陈');
  assert.equal(report.telemetry?.operators[0].charId, 'char_1050_chen3');
  assert.equal(report.telemetry?.operators[0].name, '赤刃明霄陈');
  assert.equal(report.telemetry?.operators[1].name, '赤刃明霄陈');
  assert.equal(report.telemetry?.rounds[14]?.operators[0].name, '赤刃明霄陈');
});

// LanHostServer.report + BattleCaptureState.boardLineups: field 和 deployed 是同一批实例，未下发 copies、shop_goods。
function androidLanReport(modeId = 'mode_multi_hard') {
  const slot = (chess_id: string, char_id: string, name: string, bonds: string[] = [], is_banned = false) => ({
    chess_id, char_id, name, bonds, is_banned, skill_index: 1, uniequip_id: '', potential: 1, slot_type: 0, tmpl_id: '', cultivate_id: '',
  });
  const astesi = slot('chess_char_2_18_a', 'char_274_astesi', '星极', ['arcaneShip']);
  const pianist = slot('chess_char_3_01_a', 'char_4047_pianst', '车尔尼', ['lethaniaShip']);
  const diy = slot('chess_char_5_diy1_a', 'char_2027_wang', '望');
  const allyDiy = slot('chess_char_5_diy1_a', 'char_1035_wisdel', '维什戴尔');
  const piece = (inst_id: number, identifier: number, s: typeof astesi, tier: number, is_golden = false) => ({
    inst_id, identifier, chess_id: is_golden ? s.chess_id.replace(/_a$/, '_b') : s.chess_id,
    char_id: s.char_id, name: s.name, tier, is_golden, equip_ids: [] as number[],
    skill_index: 1, uniequip_id: '', potential: 1, tmpl_id: '', cultivate_id: '',
  });
  const helmet = { inst_id: 11, identifier: 321, chess_id: 'chess_item_3_05_e_a', trap_id: 'trap_1049_acarm049',
    name: '歌利亚头盔', tier: 3, is_golden: false, item_type: 'EQUIP' };
  const knife = { inst_id: 12, identifier: 312, chess_id: 'chess_item_3_03_e_a', trap_id: 'trap_1040_acarm040',
    name: '炎国短刀', tier: 3, is_golden: false, item_type: 'EQUIP', give_bond_id: 'yanShip' };
  const lineup = (squad: typeof astesi[], field: ReturnType<typeof piece>[], bench: ReturnType<typeof piece>[],
    equips: (typeof helmet | typeof knife)[]) => ({
    skill_id: '', strategist: '', squad, field, deployed: field, bench, equips, active_bonds: [], bond_round: 15,
    piece_count: field.length + bench.length, deployed_count: field.length, shop_level: 6,
  });
  const rounds = Object.fromEntries(Array.from({ length: 15 }, (_, i) => {
    const seats = (i < 12 ? [1, 2, 3] : [1, 2]).map(seat => ({
      seat, leakKnown: true, assistKnown: true, escapeKnown: true, leaked: 0, assisted: 0, covered: 0, escaped: 0,
    }));
    const counts = Object.fromEntries(seats.map(s => [s.seat, 0]));
    return [i + 1, {
      phase: i === 14 ? 'end' : '', seats, leaks: counts, assists_others: counts, uncovered_leaks: counts, self_leaks: 0,
      ...(i >= 13 ? { boss_hp: 100000, boss_live_hp: 0, boss_dealt_hp: 100000, boss_ended: true, boss_duration: 20,
        boss_damage: { 1: 40000 - i, 2: 60000 + i }, boss_percent: { 1: 40, 2: 60 }, boss_official: [],
        boss_countdown_sec: null, boss_cleared_enemies: null, boss_uplink: {}, boss_uplink_rows: [], boss_group_coverage: {} } : {}),
    }];
  }));
  return {
    capture: { match: 9, round: 15, phase: 'end', self: 2 }, self_seat: 2,
    player_game_states: {}, player_conn_states: {}, prep_force_end_ts: null, prep_pace: null, prep_reminders: null,
    seat_bond_stacks: {}, bond_stack_curves: [], stage_id: 'act3autochess_m03',
    players: { 1: '', 2: '', 3: '' }, hp: { 1: 21, 2: 15, 3: 0 }, eliminated: { 3: 12 },
    battle_config: { mode_id: modeId, stage_id: 'act3autochess_m03', banned_bonds: ['yanShip'], banned_operators: ['黍'], raw_banned_units: [] },
    lineups: {
      1: lineup([astesi, pianist, allyDiy], [piece(1, 230, astesi, 2), piece(2, 288, allyDiy, 5)], [], [helmet]),
      2: lineup([astesi, pianist, diy, slot('chess_char_6_19_a', 'char_249_mlyss', '缪尔赛思'),
        slot('chess_char_5_05_a', 'char_2025_shu', '黍', ['yanShip'], true)],
        [{ ...piece(3, 231, astesi, 2, true), equip_ids: [13] }, piece(4, 3, pianist, 3, true)],
        [piece(5, 300, diy, 5, true), piece(6, 2, pianist, 3)],
        [{ ...helmet, inst_id: 13, identifier: 360, chess_id: 'chess_item_3_05_e_b', is_golden: true }, knife]),
      3: lineup([astesi, slot('chess_char_4_01_a', 'char_4046_ebnhlz', '黑键')],
        [piece(7, 231, astesi, 2, true)], [piece(8, 2, pianist, 3)], [{ ...helmet, inst_id: 14 }]),
    },
    shop_levels: { 1: 6, 2: 6, 3: 6 }, rounds, streaks: {}, self_operator_peaks: [], round_lineups: {},
    defeated_boss_rounds: [14, 15], spawn_plan: [],
  };
}

test('Android LAN: live holdings, personal slots, banned equips and odds reach the actual deck and second-screen views', async () => {
  const raw = androidLanReport();
  const data = readBattleReport(raw, { assumeCurrentSeason: true });
  assert.equal(data.rounds.length, 15);
  assert.deepEqual(data.rounds.slice(-2).map(row => row.bossDamage[2]), [60013, 60014]);
  assert.equal(data.lineups[2].shopLevel, 6);
  assert.deepEqual(data.bannedBonds, ['yanShip']);
  const pool = data.deckPool;
  assert.ok(pool);
  assert.equal(pool.isSingle, false);
  assert.deepEqual(pool.operators.map(o => [o.name, o.personalSeat, o.totalCopies, o.takenBy, o.remaining]), [
    ['星极', undefined, 28, { 1: 1, 2: 2 }, 25], ['车尔尼', undefined, 36, { 2: 4 }, 32],
    ['黑键', undefined, 32, {}, 32], ['望', 2, 8, { 2: 3 }, 5], ['缪尔赛思', undefined, 8, {}, 8],
  ]);
  assert.deepEqual(pool.operators[0].covenants, ['奥术']);
  assert.deepEqual(pool.tierSummary.map(t => [t.tier, t.operatorKinds, t.totalCopies, t.takenCopies, t.remainingCopies, t.equipKinds]), [
    [1, 0, 0, 0, 0, 7], [2, 1, 28, 3, 25, 10], [3, 1, 36, 4, 32, 15],
    [4, 1, 32, 0, 32, 14], [5, 1, 8, 3, 5, 12], [6, 1, 8, 0, 8, 6],
  ]);
  assert.deepEqual(pool.shopSlots[6], { char: 5, item: 1, upgradePrice: 99 });
  assert.equal(pool.equips.length, 64);
  assert.ok(!pool.equips.some(eq => eq.giveBondId === 'yanShip'));
  const helmet = pool.equips.find(eq => eq.trapId === 'trap_1049_acarm049')!;
  assert.deepEqual(helmet.takenBy, { 1: 1, 2: 2 });
  assert.equal(helmet.takenTotal, 3);
  assert.ok([...pool.equips, ...pool.operators].every(row => !row.inShopSeats.length));
  assert.equal(computeOperatorOdds(pool, pool.operators[0], 6, data.self).singleSlotProb, 25 / 102);
  assert.equal(computeEquipOdds(pool, helmet, 6).perRollProb, 1 / 64);

  const { MobileSecondScreen } = await import('../mobile/MobileSecondScreen');
  for (const productMode of ['full', 'telemetry'] as const) {
    const html = renderToStaticMarkup(createElement(MobileSecondScreen, {
      lan: { active: true, status: 'connected', host: '', port: 39527, error: '', lastSyncAt: 1, peerProduct: '',
        payload: { seq: 1, at: 1, hostKind: 'android', report: raw, reportEnded: true, guide: { currentRound: 15 } } },
      productMode, onDisconnect: () => {},
    }));
    assert.match(html, /当局牌池速览/);
    assert.match(html, /星极（II阶）· 剩余 25\/28 张/);
    assert.doesNotMatch(html, /等待本局牌库数据同步/);
  }
});

test('Android LAN: missing or unlisted modes keep observed copies but never invent remaining counts or odds', () => {
  for (const mode of ['', 'mode_single_99', 'mode_multi_future']) {
    const pool = readBattleReport(androidLanReport(mode), { assumeCurrentSeason: true }).deckPool!;
    assert.equal(pool.modeId, mode);
    assert.equal(pool.isSingle, false);
    assert.equal(pool.operators[0].takenTotal, 3);
    assert.ok(pool.operators.every(op => op.remaining === null));
    assert.ok(pool.tierSummary.filter(t => t.operatorKinds).every(t => t.capacityUnverified && !t.remainingCopies));
    assert.equal(computeOperatorOdds(pool, pool.operators[0], 6, 2).perRollProb, null);
    assert.deepEqual(pool.shopSlots[4], { char: 5, item: 1, upgradePrice: 12 });
  }
});

test('Android solo: exact catalog mode controls capacity and all shop levels; an overflow is unverified', () => {
  const raw = androidLanReport();
  const solo = (mode: string) => ({
    ...raw, capture: { match: 1, self: 1, round: 1, phase: 'prep' }, self_seat: 1,
    players: { 1: '' }, hp: { 1: 30 }, eliminated: {}, shop_levels: { 1: 6 }, rounds: {}, defeated_boss_rounds: [],
    lineups: { 1: raw.lineups[2] }, battle_config: { ...raw.battle_config, mode_id: mode },
  });
  for (const mode of ['mode_single_1', 'mode_single_funny', 'mode_solo_stage']) {
    const pool = readBattleReport(solo(mode), { assumeCurrentSeason: true }).deckPool!;
    // mode_solo_stage 是单人作战遥测标识，不在 Python MODES_BY_ID 的牌库规则中。
    const verified = mode !== 'mode_solo_stage';
    assert.equal(pool.isSingle, verified);
    assert.equal(pool.operators[0].remaining, verified ? 12 : null);
    assert.equal(pool.operators.at(-1)?.totalCopies, verified ? 4 : 8);
    assert.deepEqual(Object.values(pool.shopSlots).map(s => [s.char, s.item, s.upgradePrice]), mode === 'mode_single_funny'
      ? [[3, 1, 1], [4, 1, 1], [4, 1, 5], [4, 1, 8], [4, 1, 10], [5, 1, 11]]
      : [[3, 1, 5], [4, 1, 8], [4, 1, 11], [5, 1, 12], [5, 1, 13], [5, 1, 99]]);
  }
  const overflow = solo('mode_single_1');
  const gold = overflow.lineups[1].bench[0];
  overflow.lineups[1].bench.push({ ...gold, inst_id: 20 }, { ...gold, inst_id: 21 });
  const pool = readBattleReport(overflow).deckPool!;
  assert.equal(pool.operators.find(o => o.personalSeat === 1)?.remaining, null);
  assert.equal(pool.tierSummary[4].capacityUnverified, true);
  assert.equal(pool.tierSummary[4].takenCopies, 9);
  assert.equal(computeOperatorOdds(pool, pool.operators[0], 6, 1).oddsReliable, false);
});

test('Android archives: prefer native pools, skip empty games, and rehydrate field-only and normalized snapshots', async () => {
  const raw = androidLanReport();
  const deck_pool = { mode_id: 'mode_multi_normal', operators: [
    { char_id: 'char_274_astesi', tier: 2, total_copies: 28, remaining: 7, taken_total: 21, in_shop_seats: [2] },
  ] };
  assert.deepEqual(readBattleReport({ ...raw, deck_pool }).deckPool, readDeckPool(deck_pool));
  assert.equal(readBattleReport({ ...raw, lineups: { 1: { squad: [], field: [], bench: [], equips: raw.lineups[1].equips } } }).deckPool, null);
  const partial = readBattleReport({ ...raw, lineups: { 2: { field: raw.lineups[2].field } } });
  assert.deepEqual(partial.deckPool?.operators.map(op => op.takenTotal), [2, 3]);
  const unknownSelf = readBattleReport({ ...raw, self_seat: undefined, capture: { round: 15 } });
  assert.ok(unknownSelf.deckPool?.operators.every(op => !op.personalSeat));
  const saved = readBattleReport({ ...raw, capture: { round: 15 } });
  assert.equal(saved.self, 2);
  const { mergeLoadedHistory } = await import('./battleReports');
  const hydrated = mergeLoadedHistory({ history: [] }, [{
    key: 'saved:android', label: '历史战报', seenAt: 1796167000000, report: { ...saved, deckPool: null },
  }]);
  assert.deepEqual(hydrated.history[0].report.deckPool, saved.deckPool);
});

test('strongholdChessCatalog matches python stronghold_catalog.json 100%', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const pyCat = JSON.parse(readFileSync(join(process.cwd(), 'electron/prts_battle_core/stronghold_catalog.json'), 'utf8')) as {
    version: string;
    chess_by_id: Record<string, { chess_id: string; char_id: string; name: string; tier: number; is_golden: boolean }>;
    trap_by_id: Record<string, { chess_id: string; trap_id: string; name: string; tier: number; is_golden: boolean; item_type: string; give_bond_id?: string }>;
  };
  const tsCat = JSON.parse(readFileSync(join(process.cwd(), 'src/data/strongholdChessCatalog.json'), 'utf8')) as {
    version: string;
    chess: Record<string, [string, string, string, number, boolean]>;
    traps: Record<string, [string, string]>;
    trapMeta: Record<string, [string, number, boolean, string, string]>;
    v31OldTrapIdentByChessId: Record<string, number>;
  };

  assert.equal(pyCat.version, 'V3_1_1');
  assert.equal(tsCat.version, 'V3_1_1');
  assert.equal(Object.keys(tsCat.chess).length, 312);
  assert.equal(Object.keys(tsCat.traps).length, 116);
  assert.equal(Object.keys(tsCat.trapMeta).length, 116);
  assert.equal(Object.keys(tsCat.v31OldTrapIdentByChessId).length, 116);
  for (const [ident, pyRow] of Object.entries(pyCat.chess_by_id)) {
    assert.deepEqual(tsCat.chess[ident], [pyRow.chess_id, pyRow.char_id, pyRow.name, pyRow.tier, pyRow.is_golden], `chess ${ident}`);
  }
  for (const [ident, pyTrap] of Object.entries(pyCat.trap_by_id)) {
    assert.deepEqual(tsCat.traps[ident], [pyTrap.trap_id, pyTrap.name], `trap ${ident}`);
    assert.deepEqual(
      tsCat.trapMeta[ident],
      [pyTrap.chess_id, pyTrap.tier, pyTrap.is_golden, pyTrap.item_type, pyTrap.give_bond_id ?? ''],
      `trapMeta ${ident}`,
    );
  }
});

test('readBattleReport and mergeLoadedHistory calibrate V3_1_1 shifted IDs and block #301->刻刀 collision idempotently', async () => {
  const { mergeLoadedHistory } = await import('./battleReports');

  // Reproduces old Worker output captured after 2026-12-02 V3_1_1 patch:
  // #266 mistakenly labeled 华法琳 (really 蕾缪安)
  // #226 mistakenly labeled 褐果 (really 鸿雪)
  // #218 mistakenly labeled 盟约·辅助干员 (really “暴躁铁皮”)
  // #301 mistakenly labeled 刻刀 via char_301_cutter fallback (really chess_char_5_diy2_b)
  const rawV311FromOldWorker = {
    capture: { match: 18, round: 15, self: 2 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    lineups: {
      2: {
        seat: 2,
        round: 14,
        shop_level: 6,
        deployed: [
          { inst_id: 501, chess_id: 'chess_char_4_26_a', char_id: 'char_171_bldsk', name: '华法琳', tier: 4, is_golden: false },
          { inst_id: 502, chess_id: 'chess_char_5_diy4_b', char_id: 'char_4121_zuole', name: '左乐', tier: 5, is_golden: true },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [
          { chess_id: 'chess_char_6_18_a', char_id: 'char_4193_lemuen', name: '蕾缪安', bonds: [], is_banned: false },
          { chess_id: 'chess_char_5_diy2_a', char_id: 'char_1050_chen3', name: '赤刃明霄陈', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 24762000,
        boss_official: [
          { player: 2, identifier: 266, char_id: 'char_171_bldsk', operator_name: '华法琳', damage: 4885000 },
          { player: 1, identifier: 226, char_id: 'char_4041_chnut', operator_name: '褐果', damage: 3140000 },
          { player: 3, identifier: 218, char_id: 'char_616_pithst', operator_name: '盟约·辅助干员', damage: 2369000 },
        ],
        boss_uplink_rows: [
          { player: 2, attacker: 501, source: 1, damage: 4885000, char_id: 'char_171_bldsk', operator_name: '华法琳' },
          { player: 2, attacker: 502, source: 1, damage: 1200000, char_id: 'char_4121_zuole', operator_name: '左乐' },
        ],
      },
      15: {
        phase: 'boss',
        boss_hp: 42686271,
        boss_official: [
          { player: 2, identifier: 301, char_id: 'char_301_cutter', operator_name: '刻刀', damage: 6456000 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      team_total_damage: 16850000,
      operators: [
        { char_id: 'char_171_bldsk', name: '华法琳', seat: 2, total_damage: 4885000, share_ratio: 0.29 },
        { char_id: 'char_4041_chnut', name: '褐果', seat: 1, total_damage: 3140000, share_ratio: 0.19 },
        { char_id: 'char_616_pithst', name: '盟约·辅助干员', seat: 3, total_damage: 2369000, share_ratio: 0.14 },
        { char_id: 'char_301_cutter', name: '刻刀', seat: 2, total_damage: 6456000, share_ratio: 0.38 },
      ],
      rounds: {
        14: {
          scope: 'coop_boss',
          source: 'protocol_wire',
          coverage: 'protocol',
          team_total_damage: 10394000,
          operators: [
            { char_id: 'char_171_bldsk', name: '华法琳', seat: 2, total_damage: 4885000, share_ratio: 0.47 },
          ],
          rounds: {},
        },
        15: {
          scope: 'coop_boss',
          source: 'protocol_wire',
          coverage: 'protocol',
          team_total_damage: 6456000,
          operators: [
            { char_id: 'char_301_cutter', name: '刻刀', seat: 2, total_damage: 6456000, share_ratio: 1 },
          ],
          rounds: {},
        },
      },
    },
  };

  const calibrated = readBattleReport(rawV311FromOldWorker, { assumeCurrentSeason: true });
  assert.equal(calibrated.catalogVersion, 'V3_1_1');

  const r14 = calibrated.rounds.find(r => r.number === 14)!;
  assert.equal(r14.bossOfficial[0].charId, 'char_4193_lemuen');
  assert.equal(r14.bossOfficial[0].operatorName, '蕾缪安');
  assert.equal(r14.bossOfficial[1].charId, 'char_4055_bgsnow');
  assert.equal(r14.bossOfficial[1].operatorName, '鸿雪');
  assert.equal(r14.bossOfficial[2].charId, 'char_618_acrbot');
  assert.equal(r14.bossOfficial[2].operatorName, '“暴躁铁皮”');
  assert.equal(r14.bossUplinkRows[0].operatorName, '蕾缪安');
  assert.equal(r14.bossUplinkRows[1].charId, 'char_1050_chen3');
  assert.equal(r14.bossUplinkRows[1].operatorName, '赤刃明霄陈');

  const r15 = calibrated.rounds.find(r => r.number === 15)!;
  assert.equal(r15.bossOfficial[0].charId, 'char_1050_chen3');
  assert.equal(r15.bossOfficial[0].operatorName, '赤刃明霄陈');

  assert.equal(calibrated.lineups[2].deployed[0].name, '蕾缪安');
  assert.equal(calibrated.lineups[2].deployed[1].name, '赤刃明霄陈');
  assert.equal(calibrated.telemetry?.operators.find(o => o.seat === 2 && o.totalDamage === 4885000)?.name, '蕾缪安');
  assert.equal(calibrated.telemetry?.operators.find(o => o.seat === 1)?.name, '鸿雪');
  assert.equal(calibrated.telemetry?.operators.find(o => o.seat === 3)?.name, '“暴躁铁皮”');
  assert.equal(calibrated.telemetry?.rounds[15]?.operators[0].name, '赤刃明霄陈');

  // Idempotency guard: running repair again on an already-V3_1_1 report must not shift again
  const secondPass = repairReportDiyOperators(calibrated, { assumeCurrentSeason: true });
  assert.equal(secondPass, calibrated);

  // Without squad slots, #301 clears mistaken 刻刀 and shows friendly placeholder
  const noSquad = readBattleReport({
    capture: { match: 19, round: 15, self: 1 },
    players: { 1: '甲' },
    rounds: {
      15: {
        phase: 'boss',
        boss_official: [{ player: 1, identifier: 301, char_id: 'char_301_cutter', operator_name: '刻刀', damage: 500000 }],
      },
    },
  }, { assumeCurrentSeason: true });
  assert.equal(noSquad.rounds[0].bossOfficial[0].charId, '');
  assert.equal(noSquad.rounds[0].bossOfficial[0].operatorName, '自选外援（5本#2）');

  // Historical archive saved after 2026-12-02T07:00+08:00 auto-calibrates via seenAt
  const legacySaved = readBattleReport(rawV311FromOldWorker);
  assert.equal(legacySaved.rounds.find(r => r.number === 14)?.bossOfficial[0].operatorName, '华法琳');
  const hydrated = mergeLoadedHistory({ history: [] }, [{
    key: 'saved:report-v311',
    report: legacySaved,
    label: '测试局',
    seenAt: 1796167000000,
  }]);
  assert.equal(hydrated.history[0].report.catalogVersion, 'V3_1_1');
  assert.equal(hydrated.history[0].report.rounds.find(r => r.number === 14)?.bossOfficial[0].operatorName, '蕾缪安');

  // Pre-12.2 historical V3_1 report with 乌有 marker keeps 250=塔露拉 untouched
  const oldSeasonSaved = readBattleReport({
    capture: { match: 5, round: 15, self: 1 },
    players: { 1: '老局' },
    lineups: {
      1: {
        seat: 1,
        squad: [{ chess_id: 'chess_char_3_20_a', char_id: 'char_455_nothin', name: '乌有', bonds: [], is_banned: false }],
      },
    },
    rounds: {
      15: {
        phase: 'boss',
        boss_official: [{ player: 1, identifier: 250, char_id: 'char_4247_oxi', operator_name: '塔露拉', damage: 2102870 }],
      },
    },
  }, { seenAt: 1795860218685 });
  assert.equal(oldSeasonSaved.rounds[0].bossOfficial[0].operatorName, '塔露拉');
});

test('readBattleReport resolves same assist operator in both 5-cost and 6-cost DIY slots by exact slot chessId', () => {
  const report = readBattleReport({
    capture: { match: 21, round: 14, self: 2 },
    players: { 2: 'Bravo', 4: 'Delta' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    lineups: {
      2: {
        seat: 2,
        shop_level: 5,
        squad: [{ chess_id: 'chess_char_5_diy1_a', char_id: 'char_2027_wang', name: '望', bonds: [], is_banned: false }],
        deployed: [{ inst_id: 1, identifier: 300, chess_id: 'chess_char_5_diy1_b', char_id: '', name: 'chess_char_5_diy1_b', tier: 5, is_golden: true }],
      },
      4: {
        seat: 4,
        shop_level: 6,
        squad: [{ chess_id: 'chess_char_6_diy4_a', char_id: 'char_2027_wang', name: '望', bonds: [], is_banned: false }],
        deployed: [{ inst_id: 2, identifier: 297, chess_id: 'chess_char_6_diy4_a', char_id: '', name: '自选外援（6本#4）', tier: 6, is_golden: false }],
      },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_official: [
          { player: 2, identifier: 300, damage: 7200000 },
          { player: 4, identifier: 297, damage: 5100000 },
        ],
      },
    },
  });

  const r14 = report.rounds[0];
  assert.equal(r14.bossOfficial[0].charId, 'char_2027_wang');
  assert.equal(r14.bossOfficial[0].operatorName, '望');
  assert.equal(r14.bossOfficial[1].charId, 'char_2027_wang');
  assert.equal(r14.bossOfficial[1].operatorName, '望');
  assert.equal(report.lineups[2].deployed[0].tier, 5);
  assert.equal(report.lineups[2].deployed[0].name, '望');
  assert.equal(report.lineups[4].deployed[0].tier, 6);
  assert.equal(report.lineups[4].deployed[0].name, '望');
});

test('readBattleReport calibrates old V3_0 Worker solo lineup equips, shop equips, and shifted pieces idempotently', () => {
  const rawSoloOldWorker = {
    capture: { match: 31, round: 10, self: 1 },
    players: { 1: '单人测试' },
    battle_config: { mode_id: 'mode_single_20' },
    lineups: {
      1: {
        seat: 1,
        round: 10,
        shop_level: 5,
        deployed: [
          { inst_id: 101, chess_id: 'chess_char_2_21_a', char_id: 'char_195_glassb', name: '真理', tier: 2, is_golden: false, equip_ids: [901, 904] },
          { inst_id: 102, chess_id: 'chess_char_2_22_b', char_id: 'char_333_sidero', name: '铸铁', tier: 2, is_golden: true, equip_ids: [902, 903, 905] },
        ],
        bench: [],
        equips: [
          { inst_id: 901, identifier: 337, chess_id: 'chess_item_5_02_e_a', trap_id: 'trap_1109_acarm109', name: '信标', tier: 5, is_golden: false, item_type: 'EQUIP' },
          { inst_id: 902, identifier: 399, chess_id: 'chess_item_5_12_e_a', trap_id: 'trap_1143_acarm143', name: '驱逐者瓦斯', tier: 5, is_golden: false, item_type: 'EQUIP' },
          { inst_id: 903, identifier: 359, chess_id: 'chess_item_2_04_e_b', trap_id: 'trap_1050_acarm050', name: '萨尔贡浓茶', tier: 2, is_golden: true, item_type: 'EQUIP', give_bond_id: 'sargonShip' },
          { inst_id: 904, identifier: 347, chess_id: 'chess_item_1_04_e_a', trap_id: 'trap_1124_acarm124', name: '随身身份牌', tier: 1, is_golden: false, item_type: 'EQUIP' },
          { inst_id: 905, identifier: 405, chess_id: 'chess_item_4_13_e_a', trap_id: 'trap_1150_acarm150', name: '动能单手弩', tier: 4, is_golden: false, item_type: 'EQUIP' },
        ],
        shop_goods: [
          { kind: 'operator', slot: 1, price: 2, frozen: false, chess_id: 'chess_char_2_21_a', char_id: 'char_195_glassb', name: '真理', tier: 2 },
          { kind: 'equip', slot: 2, price: 3, frozen: false, trap_id: 'trap_1124_acarm124', chess_id: 'chess_item_1_04_e_a', name: '随身身份牌', tier: 1 },
        ],
        squad: [
          { chess_id: 'chess_char_4_25_a', char_id: 'char_291_aglina', name: '安洁莉娜', bonds: [], is_banned: false },
          { chess_id: 'chess_char_1_18_a', char_id: 'char_140_whitew', name: '拉普兰德', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: {
      10: { phase: 'prep' },
    },
  };

  const calibrated = readBattleReport(rawSoloOldWorker, { assumeCurrentSeason: true });
  assert.equal(calibrated.catalogVersion, 'V3_1_1');

  const lu = calibrated.lineups[1];
  assert.equal(lu.deployed[0].identifier, 252);
  assert.equal(lu.deployed[0].chessId, 'chess_char_4_25_a');
  assert.equal(lu.deployed[0].charId, 'char_291_aglina');
  assert.equal(lu.deployed[0].name, '安洁莉娜');
  assert.equal(lu.deployed[0].tier, 4);
  assert.equal(lu.deployed[0].isGolden, false);

  assert.equal(lu.deployed[1].identifier, 265);
  assert.equal(lu.deployed[1].chessId, 'chess_char_1_18_b');
  assert.equal(lu.deployed[1].charId, 'char_140_whitew');
  assert.equal(lu.deployed[1].name, '拉普兰德');
  assert.equal(lu.deployed[1].tier, 1);
  assert.equal(lu.deployed[1].isGolden, true);

  assert.deepEqual(
    lu.equips.map(eq => [eq.identifier, eq.name, eq.isGolden, eq.tier, eq.trapId, eq.chessId, eq.giveBondId ?? '']),
    [
      [337, '变形同构体', false, 6, 'trap_1073_acarm073', 'chess_item_6_03_e_a', ''],
      [399, '瓶装烈性反应', false, 5, 'trap_1158_acarm158', 'chess_item_5_10_e_a', ''],
      [359, '奥术法阵', true, 3, 'trap_1048_acarm048', 'chess_item_3_07_e_b', 'arcaneShip'],
      [347, '叙拉古正装', false, 3, 'trap_1121_acarm121', 'chess_item_3_01_e_a', 'siracusaShip'],
      [405, '不退者卫护系统', true, 6, 'trap_1148_acarm148', 'chess_item_6_06_e_a', ''],
    ],
  );

  assert.equal(lu.shopGoods[0].charId, 'char_291_aglina');
  assert.equal(lu.shopGoods[0].name, '安洁莉娜');
  assert.equal(lu.shopGoods[0].tier, 4);
  assert.equal(lu.shopGoods[1].trapId, 'trap_1121_acarm121');
  assert.equal(lu.shopGoods[1].chessId, 'chess_item_3_01_e_a');
  assert.equal(lu.shopGoods[1].name, '叙拉古正装');
  assert.equal(lu.shopGoods[1].tier, 3);

  const secondPass = repairReportDiyOperators(calibrated, { assumeCurrentSeason: true });
  assert.equal(secondPass, calibrated);
});

test('early v3.0.0 (9c42bbf) V3_1_1 report without catalogVersion/piece.identifier does not double-shift 安洁莉娜/拉普兰德★', () => {
  const earlyV300Report = readBattleReport({
    capture: { match: 32, round: 8, self: 1 },
    players: { 1: '早期300玩家' },
    battle_config: { mode_id: 'mode_single_20' },
    lineups: {
      1: {
        seat: 1,
        round: 8,
        shop_level: 5,
        deployed: [
          { inst_id: 201, chess_id: 'chess_char_4_25_a', char_id: 'char_291_aglina', name: '安洁莉娜', tier: 4, is_golden: false },
          { inst_id: 202, chess_id: 'chess_char_1_18_b', char_id: 'char_140_whitew', name: '拉普兰德', tier: 1, is_golden: true },
        ],
        bench: [],
        equips: [
          { inst_id: 910, identifier: 347, chess_id: 'chess_item_3_01_e_a', trap_id: 'trap_1121_acarm121', name: '叙拉古正装', tier: 3, is_golden: false, item_type: 'EQUIP', give_bond_id: 'siracusaShip' },
        ],
        shop_goods: [
          { kind: 'equip', slot: 1, price: 3, frozen: false, trap_id: 'trap_1121_acarm121', chess_id: 'chess_item_3_01_e_a', name: '叙拉古正装', tier: 3 },
        ],
        squad: [
          { chess_id: 'chess_char_4_25_a', char_id: 'char_291_aglina', name: '安洁莉娜', bonds: [], is_banned: false },
          { chess_id: 'chess_char_1_18_a', char_id: 'char_140_whitew', name: '拉普兰德', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: {
      8: { phase: 'prep' },
    },
  }, { assumeCurrentSeason: true });

  assert.equal(detectWorkerCatalogOrigin(earlyV300Report), 'v311_worker');
  assert.equal(earlyV300Report.catalogVersion, 'V3_1_1');
  const lu = earlyV300Report.lineups[1];
  assert.equal(lu.deployed[0].charId, 'char_291_aglina');
  assert.equal(lu.deployed[0].name, '安洁莉娜');
  assert.equal(lu.deployed[1].charId, 'char_140_whitew');
  assert.equal(lu.deployed[1].name, '拉普兰德');
  assert.equal(lu.deployed[1].isGolden, true);
  assert.equal(lu.equips[0].name, '叙拉古正装');
  assert.equal(lu.shopGoods[0].name, '叙拉古正装');

  const secondPass = repairReportDiyOperators(earlyV300Report, { assumeCurrentSeason: true });
  assert.equal(secondPass, earlyV300Report);
});

test('early v3.0.0 (9c42bbf) R1 report with no equips and only 拉普兰德 does not double-shift to 星源', () => {
  const earlyR1Report = readBattleReport({
    capture: { match: 33, round: 1, self: 1 },
    players: { 1: '早期300R1' },
    battle_config: { mode_id: 'mode_single_20' },
    lineups: {
      1: {
        seat: 1,
        round: 1,
        shop_level: 1,
        deployed: [
          { inst_id: 301, chess_id: 'chess_char_1_18_a', char_id: 'char_140_whitew', name: '拉普兰德', tier: 1, is_golden: false },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [
          { chess_id: 'chess_char_1_18_a', char_id: 'char_140_whitew', name: '拉普兰德', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: {
      1: { phase: 'prep' },
    },
  }, { assumeCurrentSeason: true });

  assert.equal(detectWorkerCatalogOrigin(earlyR1Report), 'unknown');
  const lu = earlyR1Report.lineups[1];
  assert.equal(lu.deployed[0].chessId, 'chess_char_1_18_a');
  assert.equal(lu.deployed[0].charId, 'char_140_whitew');
  assert.equal(lu.deployed[0].name, '拉普兰德');
});

test('readBattleReport parses livePhase/liveState with old-worker fallback and preserves shop/board fields through DIY remap', () => {
  // 1. New worker with explicit capture.phase/state + DIY pieces/shop_goods + board position/pos_meta
  const live = readBattleReport({
    capture: { match: 40, round: 5, phase: 'special_prep', state: 2, self: 2 },
    players: { 2: 'Bravo', 4: 'Delta' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    lineups: {
      2: {
        seat: 2,
        round: 5,
        shop_level: 5,
        refresh_seq: 4,
        goods_type: 2,
        special_refresh: 1,
        deployed: [
          {
            inst_id: 702,
            identifier: 300,
            chess_id: 'chess_char_5_diy1_b',
            char_id: '',
            name: 'chess_char_5_diy1_b',
            tier: 5,
            is_golden: true,
            position: 11,
            pos_meta: [2, 4],
          },
        ],
        bench: [
          {
            inst_id: 703,
            identifier: 288,
            chess_id: 'chess_char_5_diy1_a',
            char_id: '',
            name: 'chess_char_5_diy1_a',
            tier: 5,
            is_golden: false,
            position: -1,
            pos_meta: [0, 3],
          },
        ],
        equips: [
          {
            inst_id: 801,
            identifier: 347,
            chess_id: 'chess_item_3_01_e_a',
            trap_id: 'trap_1121_acarm121',
            name: '叙拉古正装',
            tier: 3,
            is_golden: false,
            item_type: 'EQUIP',
            give_bond_id: 'siracusaShip',
            position: 6,
          },
        ],
        shop_goods: [
          {
            kind: 'operator',
            slot: 0,
            price: 5,
            frozen: true,
            identifier: 288,
            chess_id: 'chess_char_5_diy1_a',
            is_golden: false,
            char_id: '',
            name: 'chess_char_5_diy1_a',
            tier: 5,
          },
          {
            kind: 'equip',
            slot: 1,
            price: 3,
            frozen: false,
            identifier: 347,
            is_golden: false,
            trap_id: 'trap_1121_acarm121',
            chess_id: 'chess_item_3_01_e_a',
            name: '叙拉古正装',
            tier: 3,
            item_type: 'EQUIP',
            give_bond_id: 'siracusaShip',
          },
        ],
        squad: [],
      },
      4: {
        seat: 4,
        squad: [
          { chess_id: 'chess_char_5_diy1_a', char_id: 'char_1050_chen3', name: '赤刃明霄陈', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: { 5: { phase: 'other' } },
  });

  assert.equal(live.livePhase, 'special_prep');
  assert.equal(live.liveState, 2);
  const lu2 = live.lineups[2];
  assert.equal(lu2.refreshSeq, 4);
  assert.equal(lu2.goodsType, 2);
  assert.equal(lu2.specialRefresh, 1);
  assert.equal(lu2.deployed[0].charId, 'char_1050_chen3');
  assert.equal(lu2.deployed[0].name, '赤刃明霄陈');
  assert.equal(lu2.deployed[0].position, 11);
  assert.deepEqual(lu2.deployed[0].posMeta, [2, 4]);
  assert.equal(lu2.bench[0].charId, 'char_1050_chen3');
  assert.equal(lu2.bench[0].position, -1);
  assert.deepEqual(lu2.bench[0].posMeta, [0, 3]);
  assert.equal(lu2.equips[0].position, 6);
  assert.equal(lu2.shopGoods[0].charId, 'char_1050_chen3');
  assert.equal(lu2.shopGoods[0].name, '赤刃明霄陈');
  assert.equal(lu2.shopGoods[0].identifier, 288);
  assert.equal(lu2.shopGoods[0].isGolden, false);
  assert.equal(lu2.shopGoods[1].identifier, 347);
  assert.equal(lu2.shopGoods[1].isGolden, false);
  assert.equal(lu2.shopGoods[1].giveBondId, 'siracusaShip');
  assert.equal(lu2.shopGoods[1].itemType, 'EQUIP');
  assert.equal(repairReportDiyOperators(live, { assumeCurrentSeason: true }), live);

  // 2. Old worker report without capture.phase/state falls back to latest round phase and preserves fields on remap
  const oldRemapped = readBattleReport({
    capture: { match: 41, round: 10, self: 1 },
    players: { 1: '旧壳' },
    battle_config: { mode_id: 'mode_single_20' },
    lineups: {
      1: {
        seat: 1,
        round: 10,
        shop_level: 5,
        refresh_seq: 9,
        goods_type: 1,
        special_refresh: 0,
        deployed: [
          {
            inst_id: 101,
            chess_id: 'chess_char_2_21_a',
            char_id: 'char_195_glassb',
            name: '真理',
            tier: 2,
            is_golden: false,
            position: 8,
            pos_meta: [1, 2],
          },
        ],
        bench: [],
        equips: [
          {
            inst_id: 904,
            identifier: 347,
            chess_id: 'chess_item_1_04_e_a',
            trap_id: 'trap_1124_acarm124',
            name: '随身身份牌',
            tier: 1,
            is_golden: false,
            item_type: 'EQUIP',
            position: 3,
          },
        ],
        shop_goods: [
          {
            kind: 'operator',
            slot: 0,
            price: 4,
            frozen: true,
            chess_id: 'chess_char_2_21_a',
            char_id: 'char_195_glassb',
            name: '真理',
            tier: 2,
            is_golden: false,
          },
          {
            kind: 'equip',
            slot: 1,
            price: 3,
            frozen: false,
            trap_id: 'trap_1124_acarm124',
            chess_id: 'chess_item_1_04_e_a',
            name: '随身身份牌',
            tier: 1,
            is_golden: false,
            item_type: 'EQUIP',
          },
        ],
        squad: [
          { chess_id: 'chess_char_4_25_a', char_id: 'char_291_aglina', name: '安洁莉娜', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: { 9: { phase: 'settle' }, 10: { phase: 'prep' } },
  }, { assumeCurrentSeason: true });

  assert.equal(oldRemapped.livePhase, 'prep');
  assert.equal(oldRemapped.liveState, null);
  const oldLu = oldRemapped.lineups[1];
  assert.equal(oldLu.refreshSeq, 9);
  assert.equal(oldLu.goodsType, 1);
  assert.equal(oldLu.specialRefresh, 0);
  assert.equal(oldLu.deployed[0].name, '安洁莉娜');
  assert.equal(oldLu.deployed[0].position, 8);
  assert.deepEqual(oldLu.deployed[0].posMeta, [1, 2]);
  assert.equal(oldLu.equips[0].name, '叙拉古正装');
  assert.equal(oldLu.equips[0].position, 3);
  assert.equal(oldLu.shopGoods[0].name, '安洁莉娜');
  assert.equal(oldLu.shopGoods[0].isGolden, false);
  assert.equal(oldLu.shopGoods[1].name, '叙拉古正装');
  assert.equal(oldLu.shopGoods[1].giveBondId, 'siracusaShip');
  assert.equal(oldLu.shopGoods[1].isGolden, false);
  assert.equal(repairReportDiyOperators(oldRemapped, { assumeCurrentSeason: true }), oldRemapped);

  // 3. P2-8 regression: unresolved old-worker DIY shopGoods must strip stale mis-shifted charId
  const unresolvedDiyOld = readBattleReport({
    capture: { match: 42, round: 11, self: 1 },
    players: { 1: '旧壳DIY' },
    battle_config: { mode_id: 'mode_single_20' },
    lineups: {
      1: {
        seat: 1,
        round: 11,
        shop_level: 6,
        deployed: [
          {
            inst_id: 101,
            chess_id: 'chess_char_2_21_a',
            char_id: 'char_195_glassb',
            name: '真理',
            tier: 2,
            is_golden: false,
          },
        ],
        bench: [],
        equips: [],
        shop_goods: [
          {
            kind: 'operator',
            slot: 0,
            price: 6,
            frozen: false,
            identifier: 301,
            chess_id: 'chess_char_6_01_a',
            char_id: 'char_301_cutter',
            name: '刻刀',
            tier: 6,
            is_golden: false,
          },
        ],
        squad: [
          { chess_id: 'chess_char_4_25_a', char_id: 'char_291_aglina', name: '安洁莉娜', bonds: [], is_banned: false },
        ],
      },
    },
    rounds: { 11: { phase: 'prep' } },
  }, { assumeCurrentSeason: true });
  const diyGood = unresolvedDiyOld.lineups[1].shopGoods[0];
  assert.equal(diyGood.chessId, 'chess_char_5_diy2_b');
  assert.equal(diyGood.name, '自选外援（5本#2）');
  assert.equal(diyGood.charId, undefined);
  assert.equal('charId' in diyGood, false);
  assert.equal(repairReportDiyOperators(unresolvedDiyOld, { assumeCurrentSeason: true }), unresolvedDiyOld);
});

test('readBattleReport extracts bannedOperators with self-squad fallback, multiplayer isolation, and mergeSameMatch preservation', () => {
  // 1. battle_config.banned_operators + banned_char_ids + self squad fallback (is_banned & isBanned)
  const opening = readBattleReport({
    capture: { match: 77, round: 1, self: 2 },
    players: { 1: '队友甲', 2: '我' },
    battle_config: {
      mode_id: 'mode_multi_abyss',
      banned_bonds: ['yanShip'],
      banned_operators: ['空弦', '“暴躁铁皮”', '空弦'],
      banned_char_ids: ['char_171_bldsk'], // 华法琳
    },
    lineups: {
      1: {
        seat: 1,
        round: 1,
        deployed: [],
        bench: [],
        equips: [],
        squad: [{ char_id: 'char_4048_doroth', name: '多萝西', is_banned: true }],
      },
      2: {
        seat: 2,
        round: 1,
        deployed: [],
        bench: [],
        equips: [],
        squad: [
          { char_id: 'char_332_archet', name: '空弦', is_banned: true },
          { charId: 'char_4116_blkkgt', name: '锏', isBanned: true },
          { char_id: 'char_103_angel', name: '能天使', is_banned: false },
        ],
      },
    },
    rounds: { 1: { phase: 'prep' } },
  });
  assert.deepEqual(opening.bannedOperators, ['空弦', '“暴躁铁皮”', '华法琳', '锏']);
  assert.ok(!opening.bannedOperators.includes('多萝西'), 'must never pull another player seat squad in multiplayer');
  assert.deepEqual(opening.bannedCharIds, ['char_171_bldsk', 'char_332_archet', 'char_4116_blkkgt']);

  // 2. Multiplayer with self: null MUST NOT pull any squad fallback
  const unknownSelfMulti = readBattleReport({
    capture: { match: 78, round: 1, self: null },
    players: { 1: '甲', 2: '乙' },
    lineups: {
      1: { seat: 1, round: 1, deployed: [], bench: [], equips: [], squad: [{ name: '空弦', is_banned: true }] },
      2: { seat: 2, round: 1, deployed: [], bench: [], equips: [], squad: [{ name: '华法琳', is_banned: true }] },
    },
    rounds: { 1: { phase: 'prep' } },
  });
  assert.deepEqual(unknownSelfMulti.bannedOperators, []);

  // 3. Single lineup with self: null allows sole-lineup squad fallback
  const soleLineup = readBattleReport({
    capture: { match: 79, round: 1, self: null },
    players: {},
    lineups: {
      1: { seat: 1, round: 1, deployed: [], bench: [], equips: [], squad: [{ name: '华法琳', is_banned: true }] },
    },
    rounds: { 1: { phase: 'prep' } },
  });
  assert.deepEqual(soleLineup.bannedOperators, ['华法琳']);

  // 4. mergeSameMatch preserves opening 300 bannedOperators across late partial frames and resets on new match
  let state = updateLiveReport({ history: [] }, opening, 1, 100);
  const lateSparse = readBattleReport({
    capture: { match: 77, round: 5, self: 2 },
    players: {},
    rounds: { 5: { phase: 'prep' } },
  });
  state = updateLiveReport(state, lateSparse, 1, 110);
  assert.deepEqual(state.live?.report.bannedOperators, ['空弦', '“暴躁铁皮”', '华法琳', '锏']);
  assert.deepEqual(state.live?.report.bannedCharIds, ['char_171_bldsk', 'char_332_archet', 'char_4116_blkkgt']);

  const nextMatch = readBattleReport({
    capture: { match: 78, round: 1, self: 2 },
    players: {},
    battle_config: { banned_operators: ['蕾缪安'] },
    rounds: { 1: { phase: 'prep' } },
  });
  state = updateLiveReport(state, nextMatch, 1, 120);
  assert.deepEqual(state.live?.report.bannedOperators, ['蕾缪安']);
});

test('readBattleReport preserves attacker=-1 env damage in boss_uplink_rows and keeps seat totals >= merged operator sum', async () => {
  const { buildHudBossTeamData } = await import('./hudTelemetryViewModel');
  const parsed = readBattleReport({
    capture: { match: 88, round: 14, self: 2 },
    players: { 1: '队友甲', 2: '本机乙', 3: '同屏丙', 4: '队友丁' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 18000000,
        boss_status: 'unknown',
        boss_official: [
          { player: 1, identifier: 266, char_id: 'char_4193_lemuen', operator_name: '蕾缪安', damage: 3100000 },
          { player: 2, identifier: 226, char_id: 'char_4055_bgsnow', operator_name: '鸿雪', damage: 4100000 },
          { player: 3, identifier: 218, char_id: 'char_618_acrbot', operator_name: '“暴躁铁皮”', damage: 2900000 },
          // Official hits with negative identifier must still be ignored
          { player: 4, identifier: -1, damage: 999999 },
        ],
        boss_uplink: { 2: 4480000, 3: 3200000 },
        boss_uplink_rows: [
          // Self seat (2): 403.2万 operator + 44.8万 attacker=-1 (burn / strategist damage) = 448万
          { player: 2, attacker: 501, source: 1, damage: 4032000, char_id: 'char_4055_bgsnow', operator_name: '鸿雪' },
          { player: 2, attacker: -1, source: 3, damage: 448000 },
          // Same-room seat (3): unresolved placeholder matching sole official card + distinct op + env damage
          { player: 3, attacker: 712, source: 1, damage: 2900000 },
          { player: 3, attacker: 713, source: 1, damage: 200000, char_id: 'char_237_gravel', operator_name: '砾' },
          { player: 3, attacker: -1, source: 3, damage: 100000 },
        ],
      },
    },
  }, { assumeCurrentSeason: true });

  const r14 = parsed.rounds.find(r => r.number === 14)!;
  assert.equal(r14.bossOfficial.length, 3, 'official hits with identifier < 0 must remain rejected');
  const seat2Env = r14.bossUplinkRows.find(h => h.seat === 2 && h.identifier === -1);
  assert.ok(seat2Env, 'attacker=-1 uplink row must be preserved');
  assert.equal(seat2Env.charId, '__env__');
  assert.equal(seat2Env.operatorName, '灼燃/策略效果');
  assert.equal(seat2Env.damage, 448000);
  // Idempotent under repairReportDiyOperators
  assert.equal(repairReportDiyOperators(parsed, { assumeCurrentSeason: true }), parsed);

  // Seat 2 merged operator sum is 410万 (official 鸿雪) + 44.8万 (灼燃/策略效果) = 454.8万 > raw uplink 448万
  // Both HUD and BossDamage must lift seat 2 to >= merged operator sum (454.8万)
  const hud = buildHudBossTeamData({
    parsed,
    bossRound: r14,
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 60,
    soloMode: false,
    selfSeat: 2,
  });
  const seat2Hud = hud.rows.find(r => r.seat === 2)!;
  const seat3Hud = hud.rows.find(r => r.seat === 3)!;
  assert.equal(seat2Hud.damage, 4548000);
  assert.equal(seat2Hud.sourceKind, 'uplink');
  assert.equal(seat3Hud.damage, 3200000, 'unresolved placeholder #712 must merge with sole official card instead of double-counting');
  assert.equal(seat3Hud.sourceKind, 'uplink');

  const html = renderToStaticMarkup(createElement(BossDamage, {
    report: parsed, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  const opPanelHtml = html.split('<details')[0].split('参战干员首领输出排行')[1] ?? '';
  assert.doesNotMatch(opPanelHtml, /灼燃\/策略效果/, 'attacker=-1 env/sync damage must not pollute single-operator rankings');
  assert.match(html, /场地\/策略伤害/, 'self attacker=-1 row is labeled accurately in raw breakdown table');
  assert.match(html, /分场同步总伤/, 'non-self attacker=-1 row is labeled accurately in raw breakdown table');
  assert.match(html, /448,000|44\.8万/, '44.8万 burn/strategist damage must remain visible in raw breakdown');
  assert.match(html, /454\.8万/, 'seat total must never be smaller than merged operator sum + local env damage');
  assert.doesNotMatch(html, /比例分配|含比例分配|全队估算/);
  assert.match(html, /同屏首领房本地实测上行伤害/);
});

test('Phase 2 10Hz boss_live_hp + 2v2 dual half-field attribution: 4-alive lock, 3-alive exact subtraction (0% unattributed), and mergeSameMatch', async () => {
  const { computeBossAttribution } = await import('./bossAttribution');
  const { buildHudBossTeamData } = await import('./hudTelemetryViewModel');

  // 1. Incremental mergeSameMatch preserves min bossLiveHp (0 on defeated), max bossDealtHp, seats + latest coverage, streaks & shop_levels
  const snap1 = readBattleReport({
    capture: { match: 777, round: 14, self: 3 },
    players: { 1: '异侧一', 2: '同场二', 3: '本机三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    streaks: { 1: 0, 2: 2, 3: 4, 4: 1 },
    shop_levels: { 1: 5, 2: 5, 3: 6, 4: 5 },
    lineups: {
      3: { seat: 3, round: 14, shop_level: 0, deployed: [], bench: [], equips: [], shop_goods: [] },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 26_285_500,
        boss_live_hp: 10_000_000,
        boss_dealt_hp: 16_285_500,
        boss_countdown_sec: 48,
        boss_cleared_enemies: 12,
        boss_plan: {
          id: 'boss_1',
          group_sizes: [
            { group: 1, players: 2, seats: [4, 1] },
            { group: 2, players: 2, seats: [3, 2] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 0.85 },
        boss_uplink: { 2: 4_000_000, 3: 2_500_000 },
        self_kills_by_operator: [{ char_id: 'char_4064_mlynar', operator_name: '玛恩纳', kills: 9 }],
      },
    },
  });
  assert.equal(snap1.lineups[3]?.shopLevel, 6, 'shop_levels should backfill missing lineup shopLevel');
  assert.equal(snap1.streaks?.[3], 4);
  assert.equal(snap1.rounds[0].bossLiveHp, 10_000_000);
  assert.equal(snap1.rounds[0].bossCountdownSec, 48);
  assert.equal(snap1.rounds[0].selfKillsByOperator?.[0]?.kills, 9);

  // Mid-fight 10Hz op=8 drives HUD teamTotal & bossHp even before settlement
  const midHud = buildHudBossTeamData({
    parsed: snap1,
    bossRound: snap1.rounds[0],
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 40,
    soloMode: false,
    selfSeat: 3,
  });
  assert.equal(midHud.bossHp, 10_000_000);
  assert.equal(midHud.teamTotal, 16_285_500, '10Hz op=8 authoritative dealt HP drives HUD teamTotal');
  assert.equal(midHud.countdownSec, 48);

  // Sparse update with defeated=true & updated coverage=1.0 merges cleanly without losing seats
  const snap2 = readBattleReport({
    capture: { match: 777, round: 14, self: 3 },
    players: { 1: '异侧一', 2: '同场二', 3: '本机三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    defeated_boss_rounds: [14],
    streaks: { 3: 5 },
    shop_levels: { 4: 6 },
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_500,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_500,
        boss_countdown_sec: 19,
        boss_plan: {
          id: 'boss_1',
          group_sizes: [
            { group: 1, players: 2 },
            { group: 2, players: 2 },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 14_191_000 },
        ],
      },
    },
  });
  const live1 = updateLiveReport({ history: [] }, snap1, 1, 1000);
  const live2 = updateLiveReport(live1, snap2, 1, 2000);
  const merged = live2.live!.report;
  const mergedR14 = merged.rounds.find(r => r.number === 14)!;
  assert.equal(mergedR14.bossLiveHp, 0);
  assert.equal(mergedR14.bossDealtHp, 26_285_500);
  assert.equal(mergedR14.bossCountdownSec, 19);
  assert.deepEqual(mergedR14.bossGroupSeats.find(g => g.group === 1)?.seats, [4, 1], 'mergeBossRound must preserve non-empty seats');
  assert.deepEqual(mergedR14.bossGroupSeats.find(g => g.group === 2)?.seats, [3, 2]);
  assert.equal(mergedR14.bossGroupSeats.find(g => g.group === 2)?.coverage, 1.0, 'mergeBossRound must update latest coverage');
  assert.equal(merged.streaks?.[3], 5);
  assert.equal(merged.streaks?.[2], 2, 'mergeSameMatch preserves prior streak keys');
  assert.equal(merged.shopLevels?.[4], 6);

  // 2. Case A (4-alive real R14): Group 2 [3,2] locked at 916.38万, Group 1 [4,1] locked at 1,712.17万, Seat 1 capped at <=293.07万, Seat 3 floored 13%
  const attr4 = computeBossAttribution({ report: merged, round: mergedR14, roundNo: 14, selfSeat: 3 });
  assert.ok(attr4.halfFieldSummary);
  assert.equal(attr4.halfFieldSummary.myGroupDamage, 9_163_800);
  assert.equal(attr4.halfFieldSummary.myGroupExact, true);
  assert.equal(attr4.halfFieldSummary.otherGroupTotal, 17_121_700);
  assert.equal(attr4.halfFieldSummary.otherGroupResidual, 2_930_700);
  assert.equal(attr4.unattributedHp, 2_930_700);
  assert.equal(attr4.seats.find(s => s.seat === 3)?.flooredBossHpPct, 13, '362.07万 / 2628.55万 -> 13%');
  assert.equal(attr4.seats.find(s => s.seat === 2)?.flooredBossHpPct, 21);
  assert.equal(attr4.seats.find(s => s.seat === 4)?.flooredBossHpPct, 53, '1419.1万 / 2628.55万 (53.9879%) floors strictly to 53%');
  const seat1Cap = attr4.seats.find(s => s.seat === 1)!;
  assert.equal(seat1Cap.residualKind, 'cap');
  assert.equal(seat1Cap.residualValue, 2_930_700);
  assert.equal(seat1Cap.fromHalfField, true);

  const liveHtml4 = renderToStaticMarkup(createElement(BossDamage, {
    report: merged, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(liveHtml4, /同场实测 \(2·3席\) 916\.4万/);
  assert.match(liveHtml4, /异侧合计 \(1·4席\) 1,712\.2万/);
  assert.doesNotMatch(liveHtml4, /异侧按占比分配|含比例分配|全队估算|data-split="true"|repeating-linear-gradient/);
  assert.match(liveHtml4, /实测 · 血13%/);
  assert.match(liveHtml4, /上报 · 血21%/);
  assert.match(liveHtml4, /血63%/);
  assert.match(liveHtml4, /血1%/);
  assert.match(liveHtml4, /100% · 已击破/);
  assert.match(liveHtml4, /其余未上榜干员/);
  assert.match(liveHtml4, /4席<\/span>/);
  assert.match(liveHtml4, /1席<\/span>/);
  assert.doesNotMatch(liveHtml4, /data-kind="unattributed"/);

  // 3. Case B (Screenshot 3 style 3-alive game): Seat 1 eliminated R10 -> sole alive Seat 4 gets 100% exact attribution, unattributedHp === 0
  const threeAlive = readBattleReport({
    capture: { match: 778, round: 14, self: 3 },
    players: { 1: '已淘汰一', 2: '同场二', 3: '本机三', 4: '异侧单活四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    eliminated: { 1: 10 },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_500,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_500,
        boss_plan: {
          id: 'boss_1',
          group_sizes: [
            { group: 1, players: 2, seats: [4, 1] },
            { group: 2, players: 2, seats: [3, 2] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 14_191_000 },
        ],
      },
    },
  });
  const attr3 = computeBossAttribution({ report: threeAlive, round: threeAlive.rounds[0], roundNo: 14, selfSeat: 3 });
  assert.equal(attr3.unattributedHp, 0, '3-alive half-field subtraction must zero out unattributed HP');
  assert.equal(attr3.allSeatsExact, true);
  assert.equal(attr3.halfFieldSummary?.otherSingleExact, true);
  const seat4Exact = attr3.seats.find(s => s.seat === 4)!;
  assert.equal(seat4Exact.effectiveDamage, 17_121_700);
  assert.equal(seat4Exact.residualKind, 'exact');
  assert.equal(seat4Exact.sourceKind, 'half_field_exact');
  assert.equal(seat4Exact.flooredBossHpPct, 65);

  const liveHtml3 = renderToStaticMarkup(createElement(BossDamage, {
    report: threeAlive, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(liveHtml3, /≈1,712\.2万/);
  assert.match(liveHtml3, /跨场推算 · 血65%/);
  assert.match(liveHtml3, /100% · 已击破/);
  assert.doesNotMatch(liveHtml3, /data-kind="unattributed"/);

  // 4. Multiplayer race window: early op=8 dealt HP in protocol_wire telemetry before local uplink/op=20 arrives MUST NOT be mis-credited to selfSeat
  const earlyOp8BeforeHits = readBattleReport({
    capture: { match: 1, round: 14, phase: 'boss', self: 2 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_4' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 26_285_550,
        boss_live_hp: 25_785_550,
        boss_dealt_hp: 500_000,
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      team_total_damage: 500_000,
      operators: [],
      rounds: {
        14: {
          scope: 'coop_boss',
          source: 'protocol_wire',
          coverage: 'protocol',
          team_total_damage: 500_000,
          operators: [],
        },
      },
    },
  });
  const attrEarly = computeBossAttribution({ report: earlyOp8BeforeHits, roundNo: 14 });
  assert.equal(attrEarly.teamTotalDamage, 500_000);
  assert.equal(attrEarly.seats.find(s => s.seat === 2)?.effectiveDamage, 0, 'protocol_wire global op=8 dealt HP must never be mis-credited to selfSeat');

  // 5. P1-2 & P1-5: BossDamage & BattleReportTelemetry align operator share denom to full team dealt HP (41.2%) + 10Hz bossLiveHp replaces 非实时剩余血量
  const { BattleReportTelemetry } = await import('./BattleReportTelemetry');
  const rawCoopShare = {
    capture: { match: 779, round: 14, self: 2 },
    players: { 1: '异侧一', 2: '本机二', 3: '同场三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_4' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_550,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_550,
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4145_belone', operator_name: '贝洛内', damage: 10_841_000 },
          { player: 4, identifier: 102, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 3_350_000 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 80,
      team_total_damage: 26_285_550,
      operators: [
        { char_id: 'char_4145_belone', name: '贝洛内', seat: 4, on_field: true, total_damage: 10_841_000, active_dps: 135_512, share_ratio: 0.412 },
        { char_id: 'char_2', name: '本机主C', seat: 2, on_field: true, total_damage: 5_543_100, active_dps: 69_289, share_ratio: 0.211 },
        { char_id: 'char_3', name: '同场副C', seat: 3, on_field: true, total_damage: 3_620_700, active_dps: 45_259, share_ratio: 0.138 },
        { char_id: 'char_4064_mlynar', name: '玛恩纳', seat: 4, on_field: true, total_damage: 3_350_000, active_dps: 41_875, share_ratio: 0.127 },
      ],
      enemy_pool: {
        active_count: 1,
        defeated_count: 0,
        respawn_resets: 0,
        live_hp: 0,
        live_max_hp: 26_285_550,
        boss: { enemy_id: 'enemy_1521_dslily', name: '海沫', hp: 0, max_hp: 26_285_550 },
      },
      rounds: {},
    },
  };
  const coopParsed = readBattleReport(rawCoopShare);
  const bossViewHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: coopParsed, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  const teleViewHtml = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: coopParsed }));
  assert.match(bossViewHtml, /41\.2%/, 'BossDamage must divide operator damage by attr.teamTotalDamage (26,285,550)');
  assert.match(teleViewHtml, /41\.2%/, 'BattleReportTelemetry must divide operator damage by coop_boss full teamTotalDamage');
  assert.doesNotMatch(teleViewHtml, /46\.4%|46\.5%/);

  // Mid-fight 10Hz bossLiveHp directly drives remaining HP bar without bogus 非实时剩余血量
  const liveHpParsed = readBattleReport({
    ...rawCoopShare,
    defeated_boss_rounds: [],
    rounds: {
      14: {
        ...rawCoopShare.rounds[14],
        boss_ended: false,
        boss_live_hp: 10_000_000,
        boss_dealt_hp: 16_285_550,
      },
    },
  });
  const liveHpTeleHtml = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: liveHpParsed }));
  assert.match(liveHpTeleHtml, /剩余生命 <b>1,000万<\/b>/, '10Hz bossLiveHp must drive remaining HP directly');
  assert.doesNotMatch(liveHpTeleHtml, /非实时剩余血量/);
});

test('3.1.2: readBattleReport parses stageId, selfOperatorPeaks, assistKillsByOperator, roundLineups and renders MidgameGrowthAndAssistPanel Top 3', async () => {
  const { decodePiecePosition, mapStageIdToBattlefieldId } = await import('./battleReportData');
  const {
    MidgameGrowthAndAssistPanel,
    aggregateAssistRescues,
    aggregateSelfMidgameGrowth,
  } = await import('./BattleReportPanels');

  assert.equal(mapStageIdToBattlefieldId('act3autochess_m05'), 'bf-05');
  assert.equal(mapStageIdToBattlefieldId('act3autochess_m12'), 'bf-12');
  assert.deepEqual(decodePiecePosition((2 << 16) | 5, [0, 1]), {
    x: 3, y: 3, dir: 'up', isDevice: false, rawEncoded: true,
  });
  assert.deepEqual(decodePiecePosition((3 << 16) | 6, [3, 3]), {
    x: 4, y: 2, dir: 'left', isDevice: true, rawEncoded: true,
  });
  // Summoner/tactician operators (e.g. Vigil / Mon3tr) carry posMeta[1] === 3 but char_* / chess_char_* MUST stay isDevice=false
  assert.deepEqual(decodePiecePosition((3 << 16) | 6, [3, 3], { charId: 'char_4179_monstr', chessId: 'chess_char_5_20_b' }), {
    x: 4, y: 2, dir: 'left', isDevice: false, rawEncoded: true,
  });
  assert.deepEqual(decodePiecePosition((3 << 16) | 6, [1, 0], { charId: 'trap_1040_acarm040', itemType: 'EQUIP' }), {
    x: 4, y: 2, dir: 'right', isDevice: true, rawEncoded: true,
  });
  assert.deepEqual(decodePiecePosition(24, [1, 1]), {
    x: 4, y: 2, dir: 'right', isDevice: false, rawEncoded: false,
  });

  const parsed = readBattleReport({
    capture: { match: 940, round: 13, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', stage_id: 'act3autochess_m05' },
    players: { 1: '本机一号', 2: '队友二号', 3: '队友三号', 4: '队友四号' },
    self_operator_peaks: [
      { char_id: 'char_4009_irene', name: '艾丽妮', peak_atk: 6120, peak_atk_speed: 180, peak_round: 12, series: [[3, 1800, 100], [8, 3900, 140], [12, 6120, 180]] },
      { char_id: 'char_4065_judge', name: '斥罪', peak_atk: 3420, peak_atk_speed: 120, peak_round: 11, series: [[5, 2100, 100], [11, 3420, 120]] },
      { char_id: 'char_400_weedy', name: '温蒂', peak_atk: 2680, peak_atk_speed: 110, peak_round: 10, series: [[4, 1500, 100], [10, 2680, 110]] },
      { char_id: 'char_237_gravel', name: '砾', peak_atk: 1180, peak_atk_speed: 100, peak_round: 6, series: [[2, 900, 100], [6, 1180, 100]] },
    ],
    round_lineups: {
      10: {
        1: {
          shop_level: 5,
          deployed: [
            { name: '艾丽妮', char_id: 'char_4009_irene', tier: 5, is_golden: true, position: (3 << 16) | 4, pos_meta: [1, 1], equip_names: ['炎国短刀'] },
          ],
          bench: ['砾'],
          active_bonds: [{ bond_id: 'siracusaShip', name: '叙拉古', count: 6, stacks: 185, active: true }],
        },
      },
    },
    lineups: {
      1: {
        round: 13,
        shop_level: 5,
        deployed: [
          { inst_id: 1, char_id: 'char_4009_irene', name: '艾丽妮', tier: 5, is_golden: true, skill_index: 3, uniequip_id: 'uniequip_002_irene' },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
    rounds: {
      8: {
        phase: 'settle',
        self_leaks: 0,
        self_kills_by_operator: { char_4009_irene: 14, char_4065_judge: 9, char_400_weedy: 6, char_237_gravel: 2 },
        assist_kills_by_operator: [
          { seat: 4, name: '贝洛内', char_id: 'char_4145_belone', is_golden: true, kills: 7, elite_kills: 2, victim_seats: [1] },
        ],
      },
      11: {
        phase: 'settle',
        self_leaks: 0,
        self_kills_by_operator: [{ char_id: 'char_4009_irene', operator_name: '艾丽妮', kills: 8 }],
        assist_kills_by_operator: [
          { seat: 4, name: '贝洛内', char_id: 'char_4145_belone', is_golden: true, kills: 4, elite_kills: 2, victim_seats: [3] },
          { seat: 2, name: '维什戴尔', char_id: 'char_1035_wisdel', is_golden: false, kills: 5, elite_kills: 1, victim_seats: [1] },
        ],
      },
    },
  });

  assert.equal(parsed.stageId, 'act3autochess_m05');
  assert.equal(parsed.selfOperatorPeaks?.length, 4);
  assert.equal(parsed.roundLineups?.[10]?.[1]?.shopLevel, 5);
  assert.deepEqual(parsed.roundLineups?.[10]?.[1]?.deployed[0].equipNames, ['炎国短刀']);

  const growth = aggregateSelfMidgameGrowth(parsed);
  assert.equal(growth.length, 4);
  assert.equal(growth[0].name, '艾丽妮');
  assert.equal(growth[0].totalKills, 22);
  assert.equal(growth[0].peakAtk, 6120);
  assert.equal(growth[0].skillIndex, 3);
  assert.equal(growth[0].uniequipId, 'uniequip_002_irene');

  const rescues = aggregateAssistRescues(parsed);
  assert.equal(rescues.length, 2);
  assert.equal(rescues[0].seat, 4);
  assert.equal(rescues[0].kills, 11);
  assert.equal(rescues[0].eliteKills, 4);
  assert.deepEqual(rescues[0].victimSeats, [1, 3]);

  const panelHtml = renderToStaticMarkup(createElement(MidgameGrowthAndAssistPanel, { report: parsed }));
  assert.match(panelHtml, /R1-R13 道中养成巅峰与防守战功/);
  assert.match(panelHtml, /\[本机实测\]/);
  assert.match(panelHtml, /\[四席同屏可见\]/);
  assert.match(panelHtml, /S3·Y模/);
  assert.match(panelHtml, /巅峰 ATK 6,120 · ASPD 180/);
  assert.match(panelHtml, /道中 22 杀/);
  assert.match(panelHtml, /展开全部 4 名/);
  assert.match(panelHtml, /4席 · 贝洛内★/);
  assert.match(panelHtml, /替 1席\/3席 兜底斩杀漏怪（含高危 4）/);
  assert.match(panelHtml, /协防 11 杀/);
  // Default Top 3 hides #4 (砾) until expanded
  assert.doesNotMatch(panelHtml, />砾</);
});

test('readBattleReport parses prep states, prep_pace, prep_reminders, bond_stack_curves, raw_banned_units and preserves across mergeSameMatch', () => {
  const fullPayload = {
    capture: { match: 88, round: 7, self: 2, phase: 'prep' },
    battle_config: {
      mode_id: 'mode_multi_hard',
      banned_bonds: ['yanShip', 'preciShip'],
      raw_banned_units: [
        '空弦',
        { bond_id: 'iberiaShip', chess_identifiers: [23, 24] },
      ],
    },
    players: { 1: '甲席', 2: '我自己', 3: '丙席', 4: '丁席' },
    player_game_states: { '1': 2, '2': 3, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    prep_force_end_ts: 1733730090,
    prep_pace: {
      total_solo_wait_sec: 244.2,
      valid_rounds: 9,
      seats: {
        '1': { solo_wait_sec: 205.0, last_ready_count: 5, timeout_count: 1, cancel_count: 2, avg_ready_sec: 97.7, valid_rounds: 9 },
        '2': { solo_wait_sec: 25.0, last_ready_count: 2, timeout_count: 0, cancel_count: 1, avg_ready_sec: 48.2, valid_rounds: 9 },
        '3': { solo_wait_sec: 14.2, last_ready_count: 2, timeout_count: 0, cancel_count: 0, avg_ready_sec: 35.1, valid_rounds: 9 },
        '4': { solo_wait_sec: 0, last_ready_count: 0, timeout_count: 0, cancel_count: 0, avg_ready_sec: 22.4, valid_rounds: 9 },
      },
    },
    prep_reminders: {
      seat: 2,
      round: 7,
      coin: 6,
      free_refresh_cnt: 2,
      skill_id: 'skill_test',
      skill_status: {
        is_active: true,
        cost: 3,
        used_count: 0,
        limited_count: 1,
        available_round: 4,
        unlock_cur: 3,
        unlock_tar: 3,
      },
    },
    bond_stack_curves: [
      {
        bond_id: 'iberiaShip',
        name: '伊比利亚',
        seat: 2,
        current_base: 290,
        current_temp: 44,
        current_total: 334,
        peak_delta: 88,
        peak_delta_round: 6,
        series: [
          { round: 1, base: 0, temp: 0, total: 0, delta: 0 },
          { round: 2, base: 0, temp: 0, total: 0, delta: 0 },
          { round: 6, base: 202, temp: 30, total: 232, delta: 88 },
          { round: 7, base: 290, temp: 44, total: 334, delta: 102 },
        ],
        generators: [
          { char_id: 'char_4009_irene', name: '艾丽妮', is_equip: false, perm_added: 168, temp_added: 24, total_added: 192, share_pct: 57.5 },
        ],
      },
    ],
    rounds: {
      7: { phase: 'prep', self_leaks: 0 },
    },
  };

  const parsed = readBattleReport(fullPayload);
  assert.deepEqual(parsed.bannedCovenants, ['炎', '精准']);
  assert.ok(parsed.bannedOperators.includes('空弦'));
  assert.ok(parsed.bannedOperators.includes('蓝毒'));
  assert.ok(parsed.bannedOperators.includes('海沫'));
  assert.deepEqual(parsed.playerGameStates, { 1: 2, 2: 3, 3: 3, 4: 3 });
  assert.deepEqual(parsed.playerConnStates, { 1: 1, 2: 1, 3: 1, 4: 1 });
  assert.equal(parsed.prepForceEndTs, 1733730090);
  assert.equal(parsed.prepPace?.totalSoloWaitSec, 244.2);
  assert.equal(parsed.prepPace?.validRounds, 9);
  assert.equal(parsed.prepPace?.seats[1]?.soloWaitSec, 205);
  assert.equal(parsed.prepPace?.seats[1]?.timeoutCount, 1);
  assert.equal(parsed.prepReminders?.freeRefreshCnt, 2);
  assert.equal(parsed.prepReminders?.skillStatus?.cost, 3);
  assert.equal(parsed.bondStackCurves.length, 1);
  assert.equal(parsed.bondStackCurves[0].bondId, 'iberiaShip');
  assert.equal(parsed.bondStackCurves[0].generators[0].sharePct, 57.5);

  // Sparse same-match update preserves prepPace, states, reminders and bondStackCurves
  let store = updateLiveReport({ history: [] }, parsed, 1, 100);
  assert.equal(isArchivedBattleReport(store.live!.report), false);
  const sparseNext = readBattleReport({
    capture: { match: 88, round: 8, self: 2, phase: 'prep' },
    players: {},
    rounds: { 8: { phase: 'prep' } },
  });
  store = updateLiveReport(store, sparseNext, 1, 110);
  const merged = store.live!.report;
  assert.equal(merged.prepPace?.totalSoloWaitSec, 244.2);
  assert.equal(merged.prepReminders?.freeRefreshCnt, 2);
  assert.equal(merged.bondStackCurves.length, 1);
  assert.equal(merged.playerGameStates?.[1], 2);

  // Archiving to history marks the archived report without mutating its data properties
  const archivedStore = updateLiveReport(store, null, 1, 120);
  assert.equal(archivedStore.history.length, 1);
  assert.equal(isArchivedBattleReport(archivedStore.history[0].report), true);

  // RoundMatrix renders default-collapsed post-match Prep Pace Review above .d-report-workbench
  const matrixHtml = renderToStaticMarkup(createElement(RoundMatrix, {
    report: parsed,
    seat: 2,
    live: false,
    onPreview: () => {},
  }));
  assert.match(matrixHtml, /data-testid="prep-pace-panel"/);
  assert.match(matrixHtml, /data-open="false"/);
  assert.match(matrixHtml, /\/\/ 整备节奏复盘 · 3等1累计 244\.2s · 主要卡点 甲席（205\.0s）/);
  assert.match(matrixHtml, /展开明细 ▾/);
  assert.doesNotMatch(matrixHtml, /data-testid="prep-pace-table"/, 'must be collapsed by default');
  assert.ok(
    matrixHtml.indexOf('data-testid="prep-pace-panel"') < matrixHtml.indexOf('class="d-report-workbench"'),
    'prep pace panel must mount directly above .d-report-workbench',
  );

  // Zero solo-wait summary copy
  const zeroPaceReport = readBattleReport({
    ...fullPayload,
    prep_pace: {
      total_solo_wait_sec: 0,
      valid_rounds: 6,
      seats: {
        '1': { solo_wait_sec: 0, last_ready_count: 0, timeout_count: 0, cancel_count: 0, avg_ready_sec: 18.0, valid_rounds: 6 },
      },
    },
  });
  const zeroHtml = renderToStaticMarkup(createElement(RoundMatrix, {
    report: zeroPaceReport,
    seat: 2,
    live: false,
    onPreview: () => {},
  }));
  assert.match(zeroHtml, /\/\/ 整备节奏复盘 · 全队同步就绪（0\.0s 独等）/);

  // Hidden in solo mode
  const soloReport = readBattleReport({
    ...fullPayload,
    battle_config: { mode_id: 'mode_solo_stage' },
  });
  const soloHtml = renderToStaticMarkup(createElement(RoundMatrix, {
    report: soloReport,
    seat: 1,
    live: false,
    onPreview: () => {},
  }));
  assert.doesNotMatch(soloHtml, /data-testid="prep-pace-panel"/);
});

test('2v2 R14 milestone bounds, roundLineups DIY calibration, mergeSameMatch squad preservation, and midstream UX cues', async () => {
  const { computeBossAttribution, buildBossHpBarLayout } = await import('./bossAttribution');
  const { BattleReportTelemetry } = await import('./BattleReportTelemetry');

  // 1. 2v2 R14 with 20%/50% opposite-half-field milestones & 0.9725 coverage -> tight upper-bound intervals + "1·4席待拆 15.4%"
  const midstreamReport = readBattleReport({
    capture: { match: 901, round: 15, self: 2 },
    battle_config: { catalog_version: 'V3_1_1' },
    players: { 1: '', 2: '', 3: '', 4: '' },
    defeated_boss_rounds: [14, 15],
    lineups: {
      4: {
        seat: 4,
        round: 15,
        deployed: [
          { inst_id: 1359, identifier: 302, chess_id: 'chess_char_5_diy3_b', char_id: '', name: 'chess_char_5_diy3_b', tier: 5, is_golden: true },
        ],
        bench: [],
      },
    },
    round_lineups: {
      14: {
        4: {
          shop_level: 5,
          deployed: [
            { name: 'chess_char_5_diy3_b', char_id: '', tier: 5, is_golden: true, equip_names: [] },
          ],
          bench: ['chess_char_5_diy3_a'],
          active_bonds: [],
        },
      },
    },
    rounds: {
      3: { phase: 'prep' },
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 13_894_650,
        boss_live_hp: 0,
        boss_dealt_hp: 13_894_650,
        boss_plan: {
          id: 'boss_13',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 4] },
            { group: 2, players: 2, seats: [2, 3] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 0.9725 },
        boss_percent: { 1: 20, 4: 50 },
        boss_uplink: { 2: 1_524_553, 3: 509_774 },
        boss_official: [
          { player: 4, identifier: 302, damage: 5_105_229 },
          { player: 4, identifier: 128, char_id: 'char_1019_siege2', operator_name: '维娜·维多利亚', damage: 1_224_056 },
          { player: 2, identifier: 23, char_id: 'char_129_bluep', operator_name: '蓝毒', damage: 1_130_228 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      team_total_damage: 13_894_650,
      logic_seconds: 60,
      operators: [
        { char_id: 'slot_302', name: '自选外援（5本#3）', seat: 4, total_damage: 5_105_229, hits: 1 },
        { char_id: 'char_1019_siege2', name: '维娜·维多利亚', seat: 4, total_damage: 1_224_056, hits: 1 },
        { char_id: 'char_129_bluep', name: '蓝毒', seat: 2, total_damage: 1_130_228, hits: 1 },
      ],
    },
  });

  // Raw chess_char_5_diy3_b in roundLineups must format cleanly to 自选外援（5本#3）
  assert.equal(midstreamReport.roundLineups?.[14]?.[4]?.deployed[0]?.name, '自选外援（5本#3）');
  assert.equal(midstreamReport.roundLineups?.[14]?.[4]?.bench[0], '自选外援（5本#3）');

  // Tight upper-bound intervals & constrained proportional split on R14
  const r14 = midstreamReport.rounds.find(r => r.number === 14)!;
  const attr = computeBossAttribution({ report: midstreamReport, round: r14, roundNo: 14, selfSeat: 2 });
  const seat1 = attr.seats.find(s => s.seat === 1)!;
  const seat4 = attr.seats.find(s => s.seat === 4)!;
  assert.equal(seat1.flooredBossHpPct, 20);
  assert.equal(seat1.upperBoundDamage, 4_912_998);
  assert.equal(seat1.upperBoundFlooredPct, 35);
  assert.equal(seat1.allocatedDelta, 609_734);
  assert.equal(seat1.estimatedTotalDamage, 3_388_664);
  assert.equal(seat1.estimatedFlooredBossHpPct, 24);
  assert.equal(seat4.flooredBossHpPct, 50);
  assert.equal(seat4.upperBoundDamage, 9_081_393);
  assert.equal(seat4.upperBoundFlooredPct, 65);
  assert.equal(seat4.allocatedDelta, 1_524_334);
  assert.equal(seat4.estimatedTotalDamage, 8_471_659);
  assert.equal(seat4.estimatedFlooredBossHpPct, 60);
  assert.equal(attr.estimatedTeamTotalDamage, 13_894_650);
  assert.equal(attr.remainingUnattributedHp, 0);
  assert.equal(attr.allocatedOpRows.length, 4);
  assert.equal(attr.allocatedOpRows[0].seat, 1);
  assert.equal(attr.allocatedOpRows[0].damage, 3_388_664);
  assert.equal(attr.allocatedOpRows[0].label, '其余单卡');
  assert.equal(attr.allocatedOpRows[1].seat, 4);
  assert.equal(attr.allocatedOpRows[1].damage, 2_142_374);
  assert.equal(attr.allocatedOpRows[2].seat, 3);
  assert.equal(attr.allocatedOpRows[2].damage, 509_774);
  assert.equal(attr.allocatedOpRows[2].label, '其余单卡');
  assert.equal(attr.allocatedOpRows[3].seat, 2);
  assert.equal(attr.allocatedOpRows[3].damage, 394_325);
  assert.equal(attr.allocatedOpRows[3].label, '其余单卡');
  const rightPanelClosedTotal = attr.opRows.reduce((s, o) => s + o.damage, 0)
    + attr.allocatedOpRows.reduce((s, a) => s + a.damage, 0);
  assert.equal(rightPanelClosedTotal, 13_894_650);
  const hpBar = buildBossHpBarLayout(attr)!;
  assert.equal(hpBar.hasProportionalSplit, true);
  assert.equal(hpBar.unattributedWidthPct, 0);
  assert.equal(hpBar.headerRightText, '100% · 已击破');

  // BossDamage & BattleReportTelemetry render normal solid segments and clean seat-colored unranked rows without stripes or proportional jargon
  const bossHtml = renderToStaticMarkup(createElement(BossDamage, {
    report: midstreamReport, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(bossHtml, /100% · 已击破/);
  assert.doesNotMatch(bossHtml, /含比例分配|异侧按占比分配|全队估算|data-split="true"|repeating-linear-gradient/);
  assert.match(bossHtml, /338\.9万/);
  assert.match(bossHtml, /847\.2万/);
  assert.match(bossHtml, /血24%/);
  assert.match(bossHtml, /血60%/);
  assert.match(bossHtml, /其余未上榜干员/);
  assert.match(bossHtml, /1席<\/span>/);
  assert.match(bossHtml, /4席<\/span>/);
  assert.match(bossHtml, /中途缺编队表/);
  assert.doesNotMatch(bossHtml, /data-kind="unattributed"/);

  const teleHtml = renderToStaticMarkup(createElement(BattleReportTelemetry, { report: midstreamReport }));
  assert.match(teleHtml, /其余单卡/);
  assert.doesNotMatch(teleHtml, /未归因\/其余|分配\/其余单卡|比例分配|repeating-linear-gradient/);
  assert.match(teleHtml, /其余未上榜干员/);
  assert.match(teleHtml, /中途缺编队表/);

  // 2. mergeSameMatch preserves opening squad & mode when a later snapshot arrives without squad, re-resolving DIY everywhere including roundLineups
  const openingSnap = readBattleReport({
    capture: { match: 902, round: 1, self: 2 },
    players: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_13', catalog_version: 'V3_1_1' },
    lineups: {
      4: {
        seat: 4,
        round: 1,
        squad: [{ chess_id: 'chess_char_5_diy3_a', char_id: 'char_1050_chen3', name: '赤刃明霄陈', bonds: [], is_banned: false }],
        deployed: [],
        bench: [],
      },
    },
    rounds: { 1: { phase: 'prep' } },
  });
  const laterWithoutSquad = readBattleReport({
    capture: { match: 902, round: 14, self: 2 },
    battle_config: { catalog_version: 'V3_1_1' },
    players: { 1: '', 2: '', 3: '', 4: '' },
    lineups: {
      4: {
        seat: 4,
        round: 14,
        deployed: [
          { inst_id: 1359, identifier: 302, chess_id: 'chess_char_5_diy3_b', char_id: '', name: '自选外援（5本#3）', tier: 5, is_golden: true },
        ],
        bench: [],
      },
    },
    round_lineups: {
      14: {
        4: {
          shop_level: 5,
          deployed: [{ name: '自选外援（5本#3）', char_id: '', tier: 5, is_golden: true, equip_names: [] }],
          bench: ['chess_char_5_diy3_a'],
          active_bonds: [],
        },
      },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_official: [{ player: 4, identifier: 302, damage: 5_105_229 }],
      },
    },
  });
  const st1 = updateLiveReport({ history: [] }, openingSnap, 1, 1000);
  const st2 = updateLiveReport(st1, laterWithoutSquad, 1, 2000);
  const merged = st2.live!.report;
  assert.equal(merged.mode, 'mode_multi_abyss');
  assert.equal(merged.lineups[4]?.squad?.[0]?.charId, 'char_1050_chen3');
  assert.equal(merged.lineups[4]?.deployed[0]?.charId, 'char_1050_chen3');
  assert.equal(merged.lineups[4]?.deployed[0]?.name, '赤刃明霄陈');
  assert.equal(merged.rounds.find(r => r.number === 14)?.bossOfficial[0]?.operatorName, '赤刃明霄陈');
  assert.equal(merged.roundLineups?.[14]?.[4]?.deployed[0]?.name, '赤刃明霄陈');
  assert.equal(merged.roundLineups?.[14]?.[4]?.bench[0], '赤刃明霄陈');
});

test('constrained proportional split strictly obeys untriggered <20% / <50% / <80% milestone ceilings and generates exact R15 remainder rows', async () => {
  const { computeBossAttribution, buildBossHpBarLayout } = await import('./bossAttribution');

  // Case 1: Seat 1 did NOT trigger 20%, Seat 4 triggered 20% (not 50%); pool = 4,500,000 (45% of 10M)
  // Without clamping, 1:2 weighting would push Seat 4 to 50% (=5,000,000). Must clamp Seat 4 strictly <50% (<=49%) and spill to Seat 1 (<20%)!
  const reportLt50 = readBattleReport({
    capture: { match: 910, round: 14, self: 2 },
    players: { 1: '一', 2: '二', 3: '三', 4: '四' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 10_000_000,
        boss_live_hp: 0,
        boss_dealt_hp: 10_000_000,
        boss_plan: {
          id: 'boss_13',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 4] },
            { group: 2, players: 2, seats: [2, 3] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_percent: { 4: 20 },
        boss_uplink: { 2: 2_000_000, 3: 1_500_000 },
        boss_official: [{ player: 4, identifier: 128, char_id: 'char_1019_siege2', operator_name: '维娜·维多利亚', damage: 1_800_000 }],
      },
    },
  });
  const a1 = computeBossAttribution({ report: reportLt50, round: reportLt50.rounds[0], roundNo: 14, selfSeat: 2 });
  const s1 = a1.seats.find(s => s.seat === 1)!;
  const s4 = a1.seats.find(s => s.seat === 4)!;
  assert.ok((s1.estimatedFlooredBossHpPct ?? 99) < 20, `untriggered <20% seat must stay strictly <20%, got ${s1.estimatedFlooredBossHpPct}%`);
  assert.ok((s4.estimatedFlooredBossHpPct ?? 99) < 50, `untriggered <50% seat must stay strictly <50%, got ${s4.estimatedFlooredBossHpPct}%`);
  assert.equal(s1.upperBoundFlooredPct, 19, 'upper bound of <20% seat must tighten to 19%');
  assert.equal(s4.upperBoundFlooredPct, 49, 'upper bound of <50% seat must tighten to 49%');
  assert.equal(s1.estimatedTotalDamage + s4.estimatedTotalDamage, 6_500_000, 'opposite half-field sum must remain exact');
  assert.equal(a1.remainingUnattributedHp, 0);

  // Case 2: Seat 1 did NOT trigger 20% (cap 19.99%), Seat 4 triggered 50% (not 80%, cap 79.99%), opposite total = 9,500,000
  // Raw 1:5 split would push Seat 4 to 87.5% (>80%!). Must clamp Seat 4 strictly <80% (79%) and overflow to Seat 1 (<20%, 15%)!
  const reportLt80 = readBattleReport({
    capture: { match: 911, round: 14, self: 2 },
    players: { 1: '一', 2: '二', 3: '三', 4: '四' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 10_000_000,
        boss_live_hp: 0,
        boss_dealt_hp: 10_000_000,
        boss_plan: {
          id: 'boss_13',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 4] },
            { group: 2, players: 2, seats: [2, 3] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_percent: { 4: 50 },
        boss_uplink: { 2: 300_000, 3: 200_000 },
        boss_official: [{ player: 4, identifier: 128, char_id: 'char_1019_siege2', operator_name: '维娜·维多利亚', damage: 4_500_000 }],
      },
    },
  });
  const a2 = computeBossAttribution({ report: reportLt80, round: reportLt80.rounds[0], roundNo: 14, selfSeat: 2 });
  const s2_1 = a2.seats.find(s => s.seat === 1)!;
  const s2_4 = a2.seats.find(s => s.seat === 4)!;
  assert.ok((s2_1.estimatedFlooredBossHpPct ?? 99) < 20, `Seat 1 must stay <20%, got ${s2_1.estimatedFlooredBossHpPct}%`);
  assert.ok((s2_4.estimatedFlooredBossHpPct ?? 99) < 80, `Seat 4 must stay <80%, got ${s2_4.estimatedFlooredBossHpPct}%`);
  assert.equal(s2_4.estimatedFlooredBossHpPct, 79);
  assert.equal(s2_1.estimatedFlooredBossHpPct, 15);
  assert.equal(s2_1.estimatedTotalDamage + s2_4.estimatedTotalDamage, 9_500_000);

  // Case 3: Both opposite seats <20% and <50% respectively, yet opposite total = 7,500,000 (75% > 19.99% + 49.99% = 69.98%)
  // Must NEVER breach either ceiling; excess (~5%) stays honestly in remainingUnattributedHp!
  const reportOverflow = readBattleReport({
    capture: { match: 912, round: 14, self: 2 },
    players: { 1: '一', 2: '二', 3: '三', 4: '四' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 10_000_000,
        boss_live_hp: 0,
        boss_dealt_hp: 10_000_000,
        boss_plan: {
          id: 'boss_13',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 4] },
            { group: 2, players: 2, seats: [2, 3] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 0.9 },
        boss_percent: { 4: 20 },
        boss_uplink: { 2: 1_500_000, 3: 1_000_000 },
        boss_official: [{ player: 4, identifier: 128, char_id: 'char_1019_siege2', operator_name: '维娜·维多利亚', damage: 1_500_000 }],
      },
    },
  });
  const a3 = computeBossAttribution({ report: reportOverflow, round: reportOverflow.rounds[0], roundNo: 14, selfSeat: 2 });
  assert.ok((a3.seats.find(s => s.seat === 1)!.estimatedFlooredBossHpPct ?? 99) < 20);
  assert.ok((a3.seats.find(s => s.seat === 4)!.estimatedFlooredBossHpPct ?? 99) < 50);
  assert.ok(a3.remainingUnattributedHp > 500_000, 'irreducible excess past milestone ceilings stays honestly unattributed');
  const bar3 = buildBossHpBarLayout(a3)!;
  assert.ok(bar3.unattributedWidthPct > 4, 'bar renders residual tail when ceilings cap allocation');

  // Case 3b: Seat 4 has top3 = 18% (<20%, did NOT trigger 20% milestone) & Seat 1 has 0% (<20%);
  // residual = 17% (opposite total 35%). Unconstrained 18:10 split would push Seat 4 to ~29% (>=20%!).
  // Must clamp Seat 4 strictly <20% (19%) and spill the overflow to Seat 1 (15%, also <20%).
  const reportLt20 = readBattleReport({
    capture: { match: 9125, round: 14, self: 2 },
    players: { 1: '一', 2: '二', 3: '三', 4: '四' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 10_000_000,
        boss_live_hp: 0,
        boss_dealt_hp: 10_000_000,
        boss_plan: {
          id: 'boss_13',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 4] },
            { group: 2, players: 2, seats: [2, 3] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_percent: { 2: 40, 3: 25, 4: 18 },
        boss_uplink: { 2: 4_000_000, 3: 2_500_000 },
        boss_official: [{ player: 4, identifier: 128, char_id: 'char_1019_siege2', operator_name: '维娜·维多利亚', damage: 1_800_000 }],
      },
    },
  });
  const a20 = computeBossAttribution({ report: reportLt20, round: reportLt20.rounds[0], roundNo: 14, selfSeat: 2 });
  const s20_1 = a20.seats.find(s => s.seat === 1)!;
  const s20_4 = a20.seats.find(s => s.seat === 4)!;
  assert.equal(s20_4.estimatedFlooredBossHpPct, 19, 'Seat 4 (<20% milestone) must clamp at 19% instead of breaching 20%');
  assert.equal(s20_1.estimatedFlooredBossHpPct, 15, 'Overflow must spill to Seat 1 while staying <20%');
  assert.equal(s20_1.estimatedTotalDamage + s20_4.estimatedTotalDamage, 3_500_000);
  assert.equal(a20.remainingUnattributedHp, 0);

  // Case 4: R15 exact settlement produces exact (non-estimated) 其余单卡 rows for opposite-field unranked damage
  const reportR15 = readBattleReport({
    capture: { match: 913, round: 15, self: 2 },
    players: { 1: '一', 2: '二', 3: '三', 4: '四' },
    battle_config: { mode_id: 'mode_multi_abyss', catalog_version: 'V3_1_1' },
    defeated_boss_rounds: [15],
    rounds: {
      15: {
        phase: 'settle',
        boss_status: 'settlement',
        boss_ended: true,
        boss_hp: 32_999_793,
        boss_live_hp: 0,
        boss_dealt_hp: 32_999_793,
        boss_damage: { 1: 3_576_422, 2: 2_854_324, 3: 815_486, 4: 25_758_292 },
        boss_uplink: { 1: 3_586_396, 2: 2_854_367 },
        boss_uplink_rows: [
          { player: 1, attacker: 101, source: 1, damage: 3_500_000, char_id: 'char_4009_irene', operator_name: '艾丽妮' },
          { player: 2, attacker: 102, source: 1, damage: 2_800_000, char_id: 'char_129_bluep', operator_name: '蓝毒' },
        ],
        boss_official: [
          { player: 4, identifier: 44, char_id: 'char_1040_blaze2', operator_name: '烛煌', damage: 21_648_005 },
        ],
      },
    },
  });
  const a15 = computeBossAttribution({ report: reportR15, round: reportR15.rounds[0], roundNo: 15, selfSeat: 2 });
  assert.equal(a15.hasProportionalSplit, false);
  assert.equal(a15.allocatedOpRows.length, 2);
  assert.equal(a15.allocatedOpRows[0].seat, 4);
  assert.equal(a15.allocatedOpRows[0].damage, 4_110_287);
  assert.equal(a15.allocatedOpRows[0].isEstimated, false);
  assert.equal(a15.allocatedOpRows[0].label, '其余单卡');
  assert.equal(a15.allocatedOpRows[1].seat, 3);
  assert.equal(a15.allocatedOpRows[1].damage, 815_486);
  assert.equal(a15.allocatedOpRows[1].isEstimated, false);
});

test('reported R14 cannot replace higher observations or block single-seat cross-field attribution', async () => {
  const { computeBossAttribution, buildBossHpBarLayout, computeTelemetryAllocatedRows } = await import('./bossAttribution');
  const parsed = readBattleReport({
    capture: { match: 97001, round: 15, self: 1 },
    players: { 1: '本机一', 2: '队友二', 3: '队友三', 4: '退局四' },
    hp: { 4: 12 }, player_conn_states: { 4: 3 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1', hidden_boss_id: 'boss_9' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'boss', boss_status: 'reported', boss_ended: true,
        boss_hp: 19_568_010, boss_live_hp: 0, boss_dealt_hp: 19_568_010,
        boss_plan: { id: 'boss_1', group_sizes: [
          { group: 1, players: 2, seats: [2, 1] }, { group: 2, players: 1, seats: [3] },
        ] },
        boss_group_coverage: { 1: 1, 2: 0 },
        boss_damage: { 2: 0, 3: 2_827_706, 4: 0 },
        boss_percent: { 1: 20, 2: 0, 3: 20, 4: 0 },
        boss_uplink: { 1: 8_948_818, 2: 3_739_989 },
        boss_official: [{ player: 3, identifier: 101, char_id: 'char_180_amgoat', operator_name: '艾雅法拉', damage: 4_088_600 }],
      },
      15: { phase: 'prep', boss_plan: { id: 'boss_9' } },
    },
  });
  const attr = computeBossAttribution({ report: parsed, roundNo: 14 });
  assert.equal(attr.hasServerTotals, false);
  assert.equal(attr.halfFieldSummary?.myGroupDamage, 12_688_807);
  assert.equal(attr.halfFieldSummary?.otherGroupObserved, 4_088_600);
  assert.equal(attr.halfFieldSummary?.otherSingleExact, true);
  assert.deepEqual(attr.seats.slice(0, 3).map(s => s.sourceKind), ['uplink', 'uplink', 'half_field_exact']);
  assert.equal(attr.seats[2].effectiveDamage, 6_879_203);
  assert.equal(attr.seats[2].flooredBossHpPct, 35);
  assert.equal(attr.seats[3].ungrouped, true);
  assert.equal(attr.seats[3].belowThreshold, false);
  assert.equal(attr.seats[3].allocatedDelta, 0);
  assert.equal(attr.teamTotalDamage, 19_568_010);
  const remainder = computeTelemetryAllocatedRows({ report: parsed, selectedRound: 14, seatFilter: 3, shareDenom: attr.teamTotalDamage });
  assert.equal(remainder[0].damage, 2_790_603);
  assert.equal(remainder[0].isEstimated, true);
  assert.equal(remainder[0].sublabel, '跨场推算余量');
  assert.equal(buildBossHpBarLayout(attr)?.headerRightText, '100% · 已击破');
  const html = renderToStaticMarkup(createElement(BossDamage, {
    report: parsed, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  assert.match(html, /3 席参战/);
  assert.match(html, /跨场推算 · 血35%/);
  assert.match(html, /退局四.*未列入分组/);
  assert.doesNotMatch(html, /R(?:undefined)?阵亡|未达触发门槛|碎铳之簧/);
  const round = parsed.rounds.find(r => r.number === 14)!;
  const normal = (patch: Partial<typeof round>) => computeBossAttribution({ report: parsed, round: { ...round, ...patch } });
  const unchanged: Partial<typeof round>[] = [
    { bossStatus: 'settlement' }, { bossLiveHp: 100 }, { bossGroupSeats: [] },
    { number: 15 },
    { bossGroupSeats: [{ ...round.bossGroupSeats[0], players: 1, seats: [1] }, round.bossGroupSeats[1]],
      bossUplink: { 1: 8_948_818 } },
    { bossDamage: { ...round.bossDamage, 4: 100 } },
    { bossUplink: { ...round.bossUplink, 4: 0 } },
    { bossOfficial: [1, 2].map(identifier => ({ ...round.bossOfficial[0], identifier, damage: 2_044_300 })) },
    { bossGroupSeats: [{ ...round.bossGroupSeats[0], coverage: 0.5 }, round.bossGroupSeats[1]] },
    { bossGroupSeats: [round.bossGroupSeats[0], { ...round.bossGroupSeats[1], players: 2, seats: [3, 4] }] },
  ];
  for (const patch of unchanged) {
    const result = normal(patch);
    assert.equal(result.hasServerTotals, true);
    assert.equal(result.seats[2].effectiveDamage, 2_827_706);
  }
  const otherBoss = { ...parsed, hiddenBoss: 'boss_10', rounds: [round, { ...parsed.rounds[1], bossPlanId: 'boss_10' }] };
  assert.equal(computeBossAttribution({ report: otherBoss, roundNo: 14 }).seats[2].effectiveDamage, 2_827_706);
  assert.equal(normal({ bossDamage: { 3: 4_200_000 } }).seats[2].effectiveDamage, 4_200_000);
});

test('a missing seat requires complete groups and no participation evidence, even for a disconnected player', async () => {
  const { computeBossAttribution } = await import('./bossAttribution');
  const groups = [{ group: 1, players: 2, seats: [1, 2] }, { group: 2, players: 1, seats: [3] }];
  const fourth = (group_sizes: typeof groups, extra = {}) => {
    const parsed = readBattleReport({
      capture: { match: 97002, round: 14, self: 1 }, players: {}, hp: { 4: 12 }, player_conn_states: { 4: 3 },
      rounds: { 14: { phase: 'boss', boss_hp: 100_000, boss_damage: { 1: 30_000, 4: 0 }, boss_plan: { group_sizes }, ...extra } },
    });
    return computeBossAttribution({ report: parsed, roundNo: 14 }).seats[3];
  };
  for (const groupSizes of [[], [groups[0]], [groups[0], { ...groups[1], seats: [] }],
    [groups[0], { ...groups[1], seats: [2] }], [groups[0], { ...groups[1], group: 1 }],
    [groups[0], { ...groups[1], players: 2 }], [groups[0], { ...groups[1], players: 2, seats: [3, 4] }]]) {
    assert.equal(fourth(groupSizes).belowThreshold, true);
  }
  for (const evidence of [
    { boss_damage: { 4: 100 } }, { boss_percent: { 4: 20 } }, { boss_uplink: { 4: 0 } },
    { boss_official: [{ player: 4, identifier: 1, damage: 100 }] },
  ]) {
    assert.ok(!fourth(groups, evidence).ungrouped);
  }
});

test('normal solo and multiplayer snapshots keep their recorded totals without a coverage threshold', async () => {
  const { computeBossAttribution } = await import('./bossAttribution');
  const parsed = readBattleReport({
    capture: { match: 97003, round: 14, self: 1 }, players: {},
    rounds: { 14: { phase: 'boss', boss_status: 'combat', boss_hp: 1_000_000, boss_live_hp: 500_000,
      boss_damage: { 1: 300_000, 2: 180_000 }, boss_uplink: { 1: 310_000 }, boss_percent: { 2: 20 } } },
  });
  for (const solo of [false, true]) {
    const attr = computeBossAttribution({ report: parsed, roundNo: 14, solo });
    assert.equal(attr.hasServerTotals, true);
    assert.equal(attr.seats[0].sourceKind, 'server');
    assert.equal(attr.seats[0].effectiveDamage, 300_000);
    if (!solo) assert.equal(attr.seats[1].effectiveDamage, 180_000);
  }
});

test('readBattleReport maps official mode IDs and single-tier fallback to canonical catalog labels', () => {
  const expected: ReadonlyArray<readonly [string, string]> = [
    ['mode_single_15', '规程等级15'],
    ['mode_multi_funny', '标准模拟'],
    ['mode_multi_normal', '险境模拟'],
    ['mode_multi_hard', '绝境模拟'],
    ['mode_multi_abyss', '终极模拟'],
    ['mode_training_2', '入门协议'],
    ['mode_single_funny', '极速模拟'],
  ];
  for (const [modeId, label] of expected) {
    const parsed = readBattleReport({
      capture: { match: 1, round: 1, self: 1 },
      battle_config: { mode_id: modeId },
      players: { 1: '测试玩家' },
      rounds: { 1: { phase: 'prep' } },
    });
    assert.equal(parsed.difficulty, label, `${modeId} should map to ${label}`);
  }
});

test('readBattleReport parses broadcast_milestones (code=1/2) with sanitization and leaves missing snapshots undefined', () => {
  const withoutMilestones = readBattleReport({
    capture: { match: 201, round: 5, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '甲', 2: '乙' },
    rounds: { 5: { phase: 'prep' } },
  });
  assert.equal(withoutMilestones.broadcastMilestones, undefined);

  const manyInvalidAndValid = [
    { code: 1, seat: 2, round: 6, args: ['char_1035_wisdel', 999, '维什戴尔'] },
    { code: 2, seat: 3, round: 7, args: ['6'] },
    { code: 1.5, seat: 2, round: 6, args: [] }, // invalid non-integer code -> dropped
    { code: 1, seat: '2', round: 6, args: [] }, // invalid non-integer seat -> dropped
    null,
    ...Array.from({ length: 30 }, (_, i) => ({ code: 2, seat: (i % 4) + 1, round: i + 1, args: [`arg-${i}`] })),
  ];
  const parsed = readBattleReport({
    capture: { match: 202, round: 7, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '甲', 2: '乙', 3: '丙' },
    rounds: { 7: { phase: 'prep' } },
    broadcast_milestones: manyInvalidAndValid,
  });
  assert.ok(Array.isArray(parsed.broadcastMilestones));
  assert.equal(parsed.broadcastMilestones.length, 24);
  assert.deepEqual(parsed.broadcastMilestones[0], {
    code: 1,
    seat: 2,
    round: 6,
    args: ['char_1035_wisdel', '维什戴尔'],
  });
  assert.deepEqual(parsed.broadcastMilestones[1], {
    code: 2,
    seat: 3,
    round: 7,
    args: ['6'],
  });

  const camelParsed = readBattleReport({
    capture: { match: 203, round: 8, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '甲', 2: '乙' },
    rounds: { 8: { phase: 'prep' } },
    broadcastMilestones: [{ code: 2, seat: 4, round: 8, args: [] }],
  });
  assert.deepEqual(camelParsed.broadcastMilestones, [{ code: 2, seat: 4, round: 8, args: [] }]);
});

test('buildBossHpBarLayout never emits 100% dealt + 0.1% remaining contradiction when undefeated', async () => {
  const { buildBossHpBarLayout, computeBossAttribution } = await import('./bossAttribution');
  const parsed = readBattleReport({
    capture: { match: 305, round: 14, self: 1, phase: 'boss' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: '乌萨斯的怒火' },
    boss_rounds: [14, 15],
    defeated_boss_rounds: [],
    players: { 1: '一席', 2: '二席', 3: '三席', 4: '四席' },
    rounds: {
      14: {
        phase: 'boss',
        boss_status: 'combat',
        boss_ended: false,
        boss_hp: 20_000_000,
        boss_live_hp: 100,
        boss_damage: { 1: 6_000_000, 2: 5_500_000, 3: 5_000_000, 4: 4_388_000 },
      },
    },
  });
  const r14 = parsed.rounds.find(r => r.number === 14)!;
  const attr = computeBossAttribution({
    report: parsed,
    round: r14,
    roundNo: 14,
    solo: false,
    selfSeat: 1,
    normalizeOpName: s => s,
    resolveOwner: () => undefined,
  });
  const bar = buildBossHpBarLayout(attr);
  assert.ok(bar);
  // Boss still has 100 live HP -> must strictly reconcile to 99.9% dealt + 0.1% remaining (never 100% + 0.1% or 99.9% + 0%)
  assert.equal(bar.dealtPctText, '99.9');
  assert.equal(bar.remainPctText, '0.1');
  assert.ok(Number(bar.dealtPctText) + Number(bar.remainPctText) <= 100.0001);

  // When no live_hp and total boss_damage >= boss_hp while undefeated -> dealt + remain strictly <= 100%
  const parsedNoLive = readBattleReport({
    capture: { match: 306, round: 14, self: 1, phase: 'boss' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: '乌萨斯的怒火' },
    boss_rounds: [14, 15],
    defeated_boss_rounds: [],
    players: { 1: '一席', 2: '二席', 3: '三席', 4: '四席' },
    rounds: {
      14: {
        phase: 'boss',
        boss_status: 'combat',
        boss_ended: false,
        boss_hp: 20_000_000,
        boss_damage: { 1: 6_000_000, 2: 5_500_000, 3: 5_000_000, 4: 4_388_000 },
      },
    },
  });
  const r14NoLive = parsedNoLive.rounds.find(r => r.number === 14)!;
  const attrNoLive = computeBossAttribution({
    report: parsedNoLive,
    round: r14NoLive,
    roundNo: 14,
    solo: false,
    selfSeat: 1,
    normalizeOpName: s => s,
    resolveOwner: () => undefined,
  });
  const barNoLive = buildBossHpBarLayout(attrNoLive);
  assert.ok(barNoLive);
  assert.ok(Number(barNoLive.dealtPctText) + Number(barNoLive.remainPctText) <= 100.0001);
});

function historyStore(records: ReportRecord[], overrides: Partial<ReportStoreBridge> = {}) {
  const config = { dir: 'default', defaultDir: 'default', isCustom: false, count: records.length, maxCount: 100 };
  const store: ReportStoreBridge = {
    load: async () => ({ records, config }),
    save: async () => ({ ok: true }),
    chooseDir: async () => ({ records, config, canceled: false, migratedCount: 0 }),
    resetDir: async () => ({ records, config }),
    openDir: async () => true,
    remove: async () => ({ ok: true }),
    ...overrides,
  };
  const state = { records: { history: [] } as ReportRecords, dir: '', initializing: true, commits: 0, error: '' };
  const persistence = new ReportPersistence(store, next => {
    state.records = typeof next === 'function' ? next(state.records) : next;
    state.commits++;
  }, value => { state.dir = value.dir; }, ready => { state.initializing = !ready; },
  error => { state.error = error; }, () => {}, () => {});
  return { persistence, state };
}

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('restart waits for the writing queue, reads the latest live frame and rejects a failed disk or IPC reply', async () => {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const writes: number[] = [];
  const { persistence } = historyStore([], {
    save: async entry => {
      writes.push(entry.report.current!);
      if (writes.length === 1) await gate;
      if (writes.length === 2) return { ok: false, error: 'ENOSPC' };
      if (writes.length === 3) throw new Error('IPC closed');
      return { ok: true };
    },
  });
  const empty = { history: [] };
  assert.equal(await persistence.flushForRestart(() => empty), false);
  await persistence.restore('load');
  assert.equal(await persistence.flushForRestart(() => empty), true);
  let current = updateLiveReport(empty, report(1, 1, { 1: {} }), 1, 1000);
  const saving = persistence.persist([current.live!]);
  const restart = persistence.flushForRestart(() => current);
  current = updateLiveReport(current, report(1, 15, { 15: {} }), 1, 1500);
  resume();
  await saving;
  assert.equal(await restart, false);
  assert.deepEqual(writes, [1, 15]);
  assert.equal(await persistence.flushForRestart(() => current), false);
  assert.equal(await persistence.flushForRestart(() => current), true);
  assert.deepEqual(writes, [1, 15, 15, 15]);
  await persistence.remove(current.live!);
  assert.equal(await persistence.flushForRestart(() => current), true);
  assert.equal(writes.length, 4);
});

test('60 heavy records yield repeatedly, match synchronous hydration, and skip unchanged history', async () => {
  const records = heavyReportHistory();
  records[1].report.names[1] = '';
  records[1].report.self = null;
  const first = records[0].report;
  assert.equal(first.rounds.length, 15);
  assert.equal(Object.keys(first.roundLineups![15]).length, 4);
  assert.equal(first.rounds.filter(r => r.bossOfficial.length > 0).length, 2);
  assert.equal(Object.keys(first.telemetry!.rounds).length, 15);
  const expected = mergeLoadedHistory({ history: [] }, structuredClone(records));
  const writes: ReportRecord[] = [];
  const { state, persistence } = historyStore(records, { save: async item => { writes.push(item); return { ok: true }; } });
  const restoring = persistence.restore('load');
  let yields = 0;
  while (state.initializing && yields < 100) {
    assert.equal(state.commits, 0);
    await nextTask();
    yields++;
  }
  await restoring;
  assert.ok(yields > 1);
  assert.equal(state.error, '');
  assert.equal(state.commits, 1);
  assert.deepEqual(state.records, expected);
  assert.ok(state.records.history.every(item => isArchivedBattleReport(item.report)));
  await persistence.persist(state.records.history);
  assert.equal(writes.length, 0);
  state.records = setReportPlayerNames(state.records, records[1].key, { 1: '补录' });
  state.records = setReportSelfSeat(state.records, records[1].key, 3);
  await persistence.persist(state.records.history);
  assert.deepEqual(writes.map(r => r.storageId), [records[1].storageId]);
  assert.equal(writes[0].manualNames?.[1], '补录');
  assert.equal(writes[0].manualSelfSeat, 3);
});

test('legacy operators and duplicate labels are saved once, sequentially, without restoring a queued deletion', async () => {
  const records = heavyReportHistory();
  for (const item of records) item.label = '本地对局 1';
  const oldest = records.at(-1)!;
  oldest.report.telemetry!.operators[0].charId = 'slot_266';
  const expected = mergeLoadedHistory({ history: [] }, structuredClone(records));
  assert.notEqual(expected.history.at(-1)!.report.telemetry!.operators[0].charId, 'slot_266');
  const writes: ReportRecord[] = [];
  let active = 0;
  let peak = 0;
  const { state, persistence } = historyStore(records, { save: async item => {
    peak = Math.max(peak, ++active);
    writes.push(item);
    await nextTask();
    active--;
    return { ok: true };
  } });
  await persistence.restore('load');
  assert.deepEqual(state.records, expected);
  const saving = persistence.persist(state.records.history);
  await persistence.remove(records[2]);
  await saving;
  await persistence.persist(state.records.history);
  assert.equal(peak, 1);
  assert.deepEqual(writes, expected.history.filter(item => item.key !== records[2].key));
});

test('live arrival, manual edits and deletion during slices win over the disk snapshot', async () => {
  const records = heavyReportHistory();
  const stored = records[0];
  stored.report.self = null;
  stored.report.names = { 1: '', 2: '', 3: '', 4: '' };
  stored.manualNames = { 1: '旧名' };
  stored.manualSelfSeat = 1;
  const { state, persistence } = historyStore(records);
  const restoring = persistence.restore('load');
  await nextTask();
  assert.equal(state.initializing, true);
  const live = readBattleReport({ capture: { match: 99, round: 15, continuity: stored.report.continuity },
    players: {}, rounds: { 15: { phase: 'end' } } });
  state.records = updateLiveReport(state.records, live, 3, stored.seenAt + 1000);
  const key = state.records.live!.key;
  state.records = setReportPlayerNames(state.records, key, { 1: '新名' });
  state.records = setReportSelfSeat(state.records, key, 3);
  state.records = updateLiveReport(state.records, live, 3, stored.seenAt + 2000);
  await persistence.remove(records[1]);
  await restoring;
  assert.equal(state.records.live?.storageId, stored.storageId);
  assert.equal(state.records.live?.label, stored.label);
  assert.equal(state.records.live?.report.rounds.length, 15);
  assert.equal(state.records.live?.manualNames?.[1], '新名');
  assert.equal(state.records.live?.manualSelfSeat, 3);
  assert.deepEqual(state.records.history.map(r => r.key), records.slice(2).map(r => r.key));
  const cleared = setReportSelfSeat(updateLiveReport({ history: [] }, live, 3, stored.seenAt + 1000), key, null);
  assert.equal(mergeLoadedHistory(cleared, [stored]).live?.manualSelfSeat, undefined);
});

test('reset keeps concurrent history edits and an unsaved match, retries rejected saves, and drops the old directory', async () => {
  const records = heavyReportHistory();
  const previous = structuredClone(records.slice(0, 2));
  previous[1].report.names[1] = '';
  previous[1].report.self = null;
  const writes: ReportRecord[] = [];
  const { state, persistence } = historyStore(records.slice(1, 23), {
    load: async () => ({ records: previous, config: { dir: 'old', defaultDir: 'default', count: 2, maxCount: 100, isCustom: true } }),
    save: async entry => {
      writes.push(entry);
      if (writes.length === 1) throw new Error('write failed');
      return { ok: true };
    },
  });
  await persistence.restore('load');
  state.records = updateLiveReport(state.records, records[28].report, 5, records[0].seenAt + 1);
  state.records = updateLiveReport(state.records, null, 5, records[0].seenAt + 2);
  const reset = persistence.restore('reset', state.records.history);
  await nextTask();
  state.records = setReportPlayerNames(state.records, previous[1].key, { 1: '改名' });
  state.records = setReportSelfSeat(state.records, previous[1].key, 4);
  await reset;
  assert.equal(state.dir, 'default');
  assert.equal(state.records.history.length, 23);
  assert.ok(!state.records.history.some(entry => entry.key === previous[0].key));
  assert.equal(state.records.history[0].report.match, records[28].report.match);
  assert.equal(state.records.history[1].manualNames?.[1], '改名');
  assert.equal(state.records.history[1].manualSelfSeat, 4);
  await persistence.persist(state.records.history);
  await persistence.persist(state.records.history);
  assert.deepEqual(writes.map(entry => entry.key), [state.records.history[0].key, previous[1].key, state.records.history[0].key]);
});

test('a new directory cancels old slices, cancellation prevents commits, and load failure releases the career gate', async () => {
  const records = heavyReportHistory();
  const chosen = records.slice(0, 12);
  const config = { dir: 'custom', defaultDir: 'default', count: 12, maxCount: 100, isCustom: true };
  const { state, persistence } = historyStore(records, { chooseDir: async options => {
    assert.deepEqual(options, { migrate: true });
    return { records: chosen, config, canceled: false, migratedCount: 12 };
  } });
  const old = persistence.restore('load');
  await nextTask();
  await Promise.all([old, persistence.restore('choose')]);
  assert.equal(state.dir, 'custom');
  assert.equal(state.commits, 1);
  assert.deepEqual(state.records.history, chosen);
  const reset = persistence.restore('reset', state.records.history);
  await nextTask();
  persistence.cancel();
  await reset;
  assert.equal(state.dir, 'custom');
  assert.equal(state.commits, 1);
  assert.equal(state.initializing, true);
  const failed = historyStore(records, { load: async () => { throw new Error('disk'); } });
  await failed.persistence.restore('load');
  assert.equal(failed.state.initializing, false);
  assert.equal(failed.state.commits, 0);
  assert.match(failed.state.error, /读取/);
});

test('same seeded game resumes a single stored record across worker runs and slow hydration', async () => {
  const { mergeLoadedHistory, recordStorageId } = await import('./battleReports');
  const frame = (match: number, round: number, token = 'a') => readBattleReport({
    capture: { match, round, continuity: token.repeat(32) }, players: {}, rounds: { [round]: { phase: 'prep' } },
  });
  const first = updateLiveReport({ history: [] }, frame(10, 2), 1, 1000).live!;
  const id = recordStorageId(first);
  const stored = { ...first, storageId: id, key: `saved:${id}`, manualNames: { 1: 'seat' } };
  const early = updateLiveReport({ history: [] }, frame(1, 8), 2, 241000);
  for (const records of [mergeLoadedHistory(early, [stored]),
    updateLiveReport({ history: [stored] }, frame(1, 8), 2, 241000)]) {
    const gap = updateLiveReport(records, null, 2, 241020);
    const resumed = updateLiveReport(gap, frame(3, 15), 3, 245000);
    assert.equal(resumed.history.length, 0);
    assert.equal(recordStorageId(resumed.live!), id);
    assert.equal(resumed.live?.manualNames?.[1], 'seat');
    assert.deepEqual(resumed.live?.report.rounds.map(r => r.number), [2, 8, 15]);
    const next = updateLiveReport(resumed, frame(3, 1, 'b'), 3, 246000);
    assert.equal(next.history.length, 1);
    assert.notEqual(next.live?.key, next.history[0].key);
    assert.notEqual(next.live?.label, next.history[0].label);
  }
});

test('legacy 10/10/1 and cold restart after deletion retain monotonic local numbering', async () => {
  const { mergeLoadedHistory, rememberReportNumbers } = await import('./battleReports');
  const saved = [10, 10, 1].map((n, i) => ({ key: `saved:old${i}`, seenAt: 10 + i,
    label: `本地对局 ${n}`, report: report(n, 1, { 1: {} }) }));
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value),
  } });
  try {
    const loaded = mergeLoadedHistory({ history: [] }, saved);
    assert.deepEqual(loaded.history.map(r => r.label), ['本地对局 12', '本地对局 11', '本地对局 10']);
    rememberReportNumbers(loaded);
    const fresh = updateLiveReport({ history: [] }, report(1, 1, { 1: {} }), 1, 86400000);
    assert.equal(fresh.live?.label, '本地对局 13');
  } finally {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('采集通道由组件回报，安装标记和旧通道都不能掩盖暂停或失败', () => {
  for (const status of ['permission', 'failed', 'unavailable', 'paused', 'incompatible', 'starting', 'waiting'] as const) {
    for (const installed of [false, true, undefined]) {
      const channel = captureChannel(status, installed, 'npcap');
      assert.notEqual(channel.tone, 'ok');
      assert.doesNotMatch(channel.detail, /正在使用|已就绪|已自动切换/);
    }
  }
  assert.equal(captureChannel('listening', true).label, '待确认');
  assert.equal(captureChannel('listening', true, 'winsock').label, '内置');
  assert.equal(captureChannel('listening', false, 'npcap').label, '驱动');
  assert.equal(captureChannel('connecting', true, 'mixed').label, '混合');
});
