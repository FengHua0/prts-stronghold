// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OPERATOR_SLOT_METAS,
  RADIO_EVENT_SLOTS,
  RADIO_PRESETS,
  RADIO_SLOTS,
  advanceRadioRuntimeState,
  createOperatorRadioEntry,
  createRadioRuntimeState,
  defaultOptionalSlotConfig,
  defaultOperatorSlotConfig,
  defaultRadioConfig,
  defaultSlotConfig,
  isOptionalSlotCustomized,
  isRadioConfigCustomized,
  isSlotCustomized,
  markOnceCompleted,
  markRadioSourceFailed,
  markSelfKoCompleted,
  playRadioSource,
  matchesOperatorUnit,
  removeCustomTrackFromConfig,
  resolveRadioPhase,
  resolveSelfBossTop1Candidate,
  restoreRadioConfig,
  type OperatorRadioEntry,
  type TacticalRadioConfig,
} from './tacticalRadio';
import { readBattleReport } from './battleReportData';

const idleBan = {
  ocrStatus: 'idle' as const,
  syncSource: null,
  ocrSeenCount: 0,
  liveRound: null,
};

function makeCustomOptionalSlot(trackId: string, name: string, enabled = true) {
  return {
    enabled,
    source: 'custom' as const,
    customTrackId: trackId,
    customName: name,
    customSize: 1024,
  };
}

test('tacticalRadio exposes 4 built-in clips and valid defaults for BP, Prep, Event, and Operator slots', () => {
  assert.deepEqual(RADIO_PRESETS.map(p => p.id), ['clip1', 'clip2', 'clip3', 'clip4']);
  assert.deepEqual(RADIO_SLOTS.map(s => s.id), ['bp', 'prep', 'boss', 'combat']);
  assert.deepEqual(RADIO_EVENT_SLOTS.map(s => s.id), ['selfKo', 'allyKo']);
  assert.deepEqual(OPERATOR_SLOT_METAS.map(s => s.id), ['bossTop1', 'golden', 'deployed']);

  const cfg = defaultRadioConfig();
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.slots.bp.enabled, true);
  assert.equal(cfg.slots.bp.presetId, 'clip1');
  assert.equal(cfg.slots.prep.enabled, true);
  assert.equal(cfg.slots.prep.presetId, 'clip3');
  assert.equal(cfg.slots.boss.enabled, true);
  assert.equal(cfg.slots.boss.presetId, 'clip4');
  assert.equal(cfg.slots.combat.enabled, false);

  // New fields strictly default to off / empty / 10s
  assert.deepEqual(cfg.eventSlots.selfKo, { enabled: false, source: 'none' });
  assert.deepEqual(cfg.eventSlots.allyKo, { enabled: false, source: 'none' });
  assert.equal(cfg.operatorBgmEnabled, false);
  assert.equal(cfg.bossTop1HoldSec, 10);
  assert.deepEqual(cfg.operatorEntries, []);
  assert.equal(isRadioConfigCustomized(cfg), false);

  const newOp = createOperatorRadioEntry('char_1035_wisdel', '维什戴尔');
  for (const slot of Object.values(newOp.slots)) {
    assert.deepEqual(slot, { enabled: false, source: 'none', playbackMode: 'loop' });
    assert.equal(isOptionalSlotCustomized(slot), false);
  }

  assert.equal(isSlotCustomized('bp', defaultSlotConfig('bp')), false);
  assert.equal(isSlotCustomized('bp', { ...defaultSlotConfig('bp'), presetId: 'clip2' }), true);
  assert.equal(isSlotCustomized('prep', { ...defaultSlotConfig('prep'), source: 'custom', customName: 'my.mp3' }), true);

  for (const slot of RADIO_SLOTS) {
    assert.doesNotMatch(slot.triggerDesc, /300\s*载入帧|special_prep|\b(?:prep|boss|self|assist)\b/i);
  }
});

test('legacy once applies only to missing phase modes, while operator defaults, events and resets stay independent', () => {
  const legacy = {
    playbackMode: 'once',
    slots: { bp: { source: 'preset', presetId: 'clip2' } },
    operatorEntries: [{ charId: 'char_1035_wisdel', name: '维什戴尔', slots: {
      golden: { enabled: true, source: 'preset', presetId: 'clip2' },
    } }],
  };
  const restored = restoreRadioConfig(JSON.stringify(legacy));
  assert.deepEqual(Object.values(restored.slots).map(s => s.playbackMode), ['once', 'once', 'once', 'once']);
  assert.deepEqual(Object.values(restored.operatorEntries[0].slots).map(s => s.playbackMode), ['loop', 'loop', 'loop']);
  assert.equal(restored.operatorEntries[0].slots.golden.presetId, 'clip2');
  assert.equal(Object.hasOwn(restored, 'playbackMode'), false);
  const mixed = restoreRadioConfig(JSON.stringify({ ...legacy, slots: { bp: { playbackMode: 'loop' } } }));
  assert.equal(mixed.slots.bp.playbackMode, 'loop');
  assert.equal(mixed.slots.prep.playbackMode, 'once');
  assert.equal(mixed.eventSlots.selfKo.playbackMode, undefined);

  const config = defaultRadioConfig();
  config.slots.bp.playbackMode = 'once';
  assert.equal(isSlotCustomized('bp', config.slots.bp), true);
  assert.equal(isRadioConfigCustomized(config), true);
  config.slots.bp = defaultSlotConfig('bp');
  assert.equal(config.slots.bp.playbackMode, 'loop');
  assert.equal(isRadioConfigCustomized(config), false);
  const entry = restored.operatorEntries[0];
  entry.slots.deployed.playbackMode = 'once';
  assert.equal(isOptionalSlotCustomized(entry.slots.deployed), true);
  assert.deepEqual(restoreRadioConfig(JSON.stringify(restored)), restored);
  entry.slots.deployed = defaultOperatorSlotConfig();
  assert.equal(entry.slots.deployed.playbackMode, 'loop');
  assert.equal(isOptionalSlotCustomized(entry.slots.deployed), false);
  assert.deepEqual(defaultRadioConfig(), config);
});

test('BP once stays silent through repeated OCR frames and leaves prep looping even on the same track', () => {
  const config = defaultRadioConfig();
  config.enabled = true;
  config.slots.bp.playbackMode = 'once';
  config.slots.prep.presetId = config.slots.bp.presetId;
  const bp = { config, nowMs: 1, report: null, banSync: { ...idleBan, ocrStatus: 'scanning' as const, ocrSeenCount: 3 } };
  const first = advanceRadioRuntimeState(createRadioRuntimeState(), bp);
  assert.equal(first.playback?.slotId, 'bp');
  assert.equal(first.playback?.once, true);
  const done = markOnceCompleted(first.nextState, first.playback!);
  const refresh = advanceRadioRuntimeState(done, bp);
  assert.equal(refresh.playback, null);
  assert.equal(advanceRadioRuntimeState(refresh.nextState, bp).playback, null);
  const idle = advanceRadioRuntimeState(done, { ...bp, banSync: idleBan });
  assert.equal(advanceRadioRuntimeState(idle.nextState, bp).playback?.slotId, 'bp');
  const report = readBattleReport({ capture: { match: 1, round: 1 }, players: { 1: 'A' }, rounds: { 1: { phase: 'prep' } } });
  const prep = advanceRadioRuntimeState(done, { ...bp, report, banSync: { ...idleBan, liveRound: 1 } });
  assert.equal(prep.playback?.slotId, 'prep');
  assert.equal(prep.playback?.once, false);
  assert.equal(markOnceCompleted(prep.nextState, prep.playback!), prep.nextState);
});

test('once suppresses refreshes only for the completed match, round, phase and track, without blocking previews', () => {
  const config = defaultRadioConfig();
  config.enabled = true;
  assert.equal(restoreRadioConfig('{"enabled":true}').slots.prep.playbackMode, 'loop');
  assert.equal(isRadioConfigCustomized(config), false);
  config.slots.prep.playbackMode = 'once';
  assert.equal(restoreRadioConfig(JSON.stringify(config)).slots.prep.playbackMode, 'once');
  assert.equal(isRadioConfigCustomized(config), true);
  config.slots.combat.enabled = true;
  config.slots.combat.playbackMode = 'once';
  config.slots.combat.presetId = config.slots.prep.presetId;
  const input = (round = 5, phase = 'prep', match = 1, mode = 'mode_multi_abyss') => ({
    report: readBattleReport({
      capture: { match, round }, battle_config: { mode_id: mode },
      players: { 1: 'A' }, rounds: { [round]: { phase } },
    }),
    banSync: { ...idleBan, liveRound: round }, config, nowMs: 1000,
  });
  const initial = input(5, 'prep', 1, '');
  assert.notEqual(initial.report?.mode, input().report?.mode);
  const first = advanceRadioRuntimeState(createRadioRuntimeState(), initial);
  assert.equal(first.playback?.once, true);
  const done = markOnceCompleted(first.nextState, first.playback!);
  const refresh = advanceRadioRuntimeState(done, { ...input(), nowMs: 2000, customRev: 3 });
  assert.equal(refresh.playback, null);
  const preview = advanceRadioRuntimeState(refresh.nextState, { ...input(), previewTarget: { kind: 'slot', id: 'prep' } });
  assert.equal(preview.playback?.sourceKind, 'preview');
  assert.equal(advanceRadioRuntimeState(preview.nextState, input()).playback, null);
  for (const next of [input(6), input(5, 'self'), input(5, 'prep', 2)]) {
    const res = advanceRadioRuntimeState(done, next);
    assert.equal(res.playback?.once, true);
    assert.notEqual(res.playback?.key, first.playback?.key);
  }
  config.slots.prep.presetId = 'clip1';
  assert.ok(advanceRadioRuntimeState(done, input()).playback);
  config.slots.prep.presetId = 'clip3';
  config.slots.prep.playbackMode = 'loop';
  assert.equal(advanceRadioRuntimeState(done, input()).playback?.once, false);
});

function operatorInput(config: TacticalRadioConfig, round: number, nowMs: number, mode = 'mode_multi_abyss', phase = round >= 14 ? 'boss' : 'prep') {
  const deployed = config.operatorEntries.map(({ charId, name }, i) => ({
    inst_id: i + 1, chess_id: `c${i}`, char_id: charId, name, tier: 6, is_golden: true,
  }));
  const report = readBattleReport({
    capture: { match: 21, round, self: 1 },
    battle_config: { mode_id: mode },
    players: { 1: 'A', 2: 'B' }, hp: { 1: 15, 2: 10 },
    rounds: { [round]: { phase, ...(phase === 'boss' ? {
      boss_hp: 10_000_000,
      boss_official: [{ player: 1, identifier: 101, char_id: deployed[0].char_id, operator_name: deployed[0].name, damage: 900_000 }],
    } : {}) } },
    lineups: { 1: { seat: 1, round, deployed, bench: [] } },
  });
  return { config, report, banSync: { ...idleBan, liveRound: round }, nowMs };
}

test('实战坏曲按音源跳过，保留底曲开关、试听、单次完成记录与跨回合恢复', () => {
  const entry = createOperatorRadioEntry('op1', '测试干员');
  entry.slots.deployed = { ...makeCustomOptionalSlot('bad', 'bad.mp3'), playbackMode: 'loop' };
  const config = { ...defaultRadioConfig(), enabled: true, operatorBgmEnabled: true, operatorEntries: [entry] };
  const start = operatorInput(config, 4, 0, '', 'self');
  const first = advanceRadioRuntimeState(createRadioRuntimeState(), start);
  assert.equal(first.playback?.operatorSlotKind, 'deployed');
  const blocked = markRadioSourceFailed(first.nextState, first.playback!);
  assert.equal(advanceRadioRuntimeState(blocked, start).playback, null, '防守底曲默认关闭');
  const preview = advanceRadioRuntimeState(blocked, { ...start,
    previewTarget: { kind: 'operator', id: 'op1:deployed', charId: 'op1', slotKind: 'deployed' } });
  assert.equal(preview.playback?.sourceKind, 'preview');
  assert.deepEqual(preview.playback?.resolve, first.playback?.resolve);
  config.slots.combat.enabled = true;
  config.slots.combat.playbackMode = 'once';
  config.slots.combat = { ...config.slots.combat, ...makeCustomOptionalSlot('good', 'good.mp3') };
  const base = advanceRadioRuntimeState(blocked, start);
  assert.equal(base.playback?.label, 'good.mp3');
  assert.equal(base.nextState.opLockCharId, null);
  const missingBase = markRadioSourceFailed(base.nextState, base.playback!);
  const builtin = advanceRadioRuntimeState(missingBase, start);
  assert.deepEqual(builtin.playback?.resolve, { kind: 'preset', presetId: 'clip2' });
  assert.equal(builtin.playback?.once, true);
  const done = markOnceCompleted(builtin.nextState, builtin.playback!);
  assert.equal(advanceRadioRuntimeState(done, start).playback, null);
  assert.equal(advanceRadioRuntimeState(markRadioSourceFailed(builtin.nextState, builtin.playback!), start).playback, null);
  config.slots.combat.customTrackId = 'bad';
  assert.equal(advanceRadioRuntimeState(blocked, start).playback?.resolve.kind, 'preset');
  assert.equal(advanceRadioRuntimeState(done, operatorInput(config, 5, 1000)).playback?.operatorSlotKind, 'deployed');
  assert.equal(first.nextState.failedSources.size, 0);
});

test('音源失效只重读一次，权限拒绝、取消和切歌不抢播', async () => {
  const spec = { kind: 'custom' as const, storageKey: 'track:local' };
  for (const name of ['NotSupportedError', 'NotAllowedError', 'AbortError']) {
    const calls: string[] = [];
    await assert.rejects(playRadioSource(spec, async (_, stale) => stale ? 'new' : 'old',
      async url => { calls.push(url); throw new DOMException('failed', name); }, () => true), { name });
    assert.deepEqual(calls, name === 'NotSupportedError' ? ['old', 'new'] : ['old']);
  }
  for (const change of [true, false]) {
    let current = true;
    const calls: string[] = [];
    await playRadioSource(spec, async (_, stale) => {
      if (stale) current = !change;
      return stale ? 'new' : 'old';
    }, async url => {
      calls.push(url);
      if (url === 'old') throw new DOMException('failed', 'NotSupportedError');
    }, () => current);
    assert.deepEqual(calls, change ? ['old'] : ['old', 'new']);
  }
});

for (const { id: kind } of OPERATOR_SLOT_METAS) {
  test(`${kind} once releases its lock, falls back without consuming the phase and ignores late mode_id`, () => {
    const entry = createOperatorRadioEntry('char_1035_wisdel', '维什戴尔');
    const config = { ...defaultRadioConfig(), enabled: true, operatorBgmEnabled: true, operatorEntries: [entry] };
    const round = kind === 'bossTop1' ? 14 : 5;
    const phase = kind === 'bossTop1' ? 'boss' : 'prep';
    const base = config.slots[phase];
    base.playbackMode = 'once';
    entry.slots[kind] = { enabled: true, source: 'preset', presetId: base.presetId, playbackMode: 'once' };
    const start = operatorInput(config, round, 0, '');
    const initial = advanceRadioRuntimeState(createRadioRuntimeState(), start);
    const live = advanceRadioRuntimeState(initial.nextState, { ...start, nowMs: 10_000 });
    assert.equal(live.playback?.operatorSlotKind, kind);
    assert.equal(live.playback?.once, true);
    assert.equal(kind === 'bossTop1' ? live.nextState.bossLockedCharId : live.nextState.opLockCharId, entry.charId);
    const done = markOnceCompleted(live.nextState, live.playback!);
    assert.equal(live.nextState.completedOnceKeys.size, 0);
    const refresh = operatorInput(config, round, 11_000);
    assert.notEqual(start.report?.mode, refresh.report?.mode);
    const fallback = advanceRadioRuntimeState(done, refresh);
    assert.equal(fallback.playback?.slotId, phase);
    assert.equal(fallback.playback?.once, true);
    assert.notEqual(fallback.playback?.key, live.playback?.key);
    assert.equal(fallback.nextState.bossLockedCharId, null);
    assert.equal(fallback.nextState.opLockCharId, null);
    assert.equal(fallback.nextOpLockExpiryMs, null);
    assert.equal(advanceRadioRuntimeState(fallback.nextState, { ...refresh, nowMs: 40_000 }).playback?.key, fallback.playback?.key);

    const allDone = markOnceCompleted(fallback.nextState, fallback.playback!);
    assert.equal(allDone.completedOnceKeys.size, 2);
    assert.equal(advanceRadioRuntimeState(allDone, refresh).playback, null);
    base.enabled = false;
    assert.equal(advanceRadioRuntimeState(done, refresh).playback, null);
    base.enabled = true;
    const preview = advanceRadioRuntimeState(allDone, {
      ...refresh, previewTarget: { kind: 'operator', id: `${entry.charId}:${kind}`, charId: entry.charId, slotKind: kind },
    });
    assert.equal(preview.playback?.sourceKind, 'preview');
    assert.equal(markOnceCompleted(preview.nextState, preview.playback!), preview.nextState);
    assert.equal(advanceRadioRuntimeState(preview.nextState, refresh).playback, null);
    const nextRound = advanceRadioRuntimeState(allDone, operatorInput(config, round + 1, 25_000));
    assert.equal(nextRound.playback?.operatorSlotKind, kind);
    assert.notEqual(nextRound.playback?.key, live.playback?.key);
    entry.slots[kind].presetId = 'clip1';
    assert.equal(advanceRadioRuntimeState(allDone, refresh).playback?.operatorSlotKind, kind);
    entry.slots[kind].presetId = base.presetId;
    entry.slots[kind].playbackMode = 'loop';
    const looping = advanceRadioRuntimeState(allDone, refresh);
    assert.equal(looping.playback?.operatorSlotKind, kind);
    assert.equal(looping.playback?.once, false);
  });
}

test('completed golden and deployed tracks yield to other eligible slots even inside the original lock', () => {
  const a = createOperatorRadioEntry('char_1035_wisdel', '维什戴尔');
  const b = createOperatorRadioEntry('char_4133_logos', '逻各斯');
  const config = { ...defaultRadioConfig(), enabled: true, operatorBgmEnabled: true, operatorEntries: [a, b] };
  const track = { ...makeCustomOptionalSlot('same', 'same.mp3'), playbackMode: 'once' as const };
  config.customTracks = [{ id: 'same', name: 'same.mp3', size: 1024, addedAt: 1 }];
  a.slots.golden = { ...track };
  a.slots.deployed = { ...track };
  b.slots.golden = { ...track };
  const input = operatorInput(config, 5, 1);
  let state = createRadioRuntimeState();
  for (const [entry, kind] of [[a, 'golden'], [b, 'golden'], [a, 'deployed']] as const) {
    const result = advanceRadioRuntimeState(state, input);
    assert.equal(result.playback?.operatorCharId, entry.charId);
    assert.equal(result.playback?.operatorSlotKind, kind);
    state = markOnceCompleted(result.nextState, result.playback!);
  }
  assert.equal(advanceRadioRuntimeState(state, { ...input, customRev: 4 }).playback?.slotId, 'prep');
  const combat = operatorInput(config, 5, 2000, 'mode_multi_abyss', 'self');
  assert.equal(advanceRadioRuntimeState(state, combat).playback, null);
  config.customTracks.push({ id: 'replacement', name: 'same.mp3', size: 1024, addedAt: 2 });
  a.slots.golden.customTrackId = 'replacement';
  assert.equal(advanceRadioRuntimeState(state, combat).playback?.operatorSlotKind, 'golden');
});

test('restoreRadioConfig sanitizes corrupt JSON, migrates legacy v1 cleanly, and cascades deleteCustomTrack', () => {
  assert.deepEqual(restoreRadioConfig(null), defaultRadioConfig());
  assert.deepEqual(restoreRadioConfig('{bad json'), defaultRadioConfig());

  // Legacy v1 payload (without eventSlots / operatorBgmEnabled / bossTop1HoldSec / operatorEntries)
  const restored = restoreRadioConfig(JSON.stringify({
    enabled: true,
    volume: 1.8,
    crossfadeMs: -50,
    customTracks: [
      { id: 'trk1', name: 's14-bp.mp3', size: 123456, addedAt: 1700000000000 },
    ],
    slots: {
      bp: { enabled: true, source: 'custom', presetId: 'clip2', customTrackId: 'trk1', customName: 's14-bp.mp3', customSize: 123456 },
      prep: { enabled: true, source: 'custom', presetId: 'invalid' }, // missing customName -> falls back to preset + defaultPreset
      boss: { enabled: false, source: 'preset', presetId: 'clip4' },
    },
  }));
  assert.equal(restored.enabled, true);
  assert.equal(restored.volume, 1);
  assert.equal(restored.crossfadeMs, 0);
  assert.equal(restored.customTracks.length, 1);
  assert.equal(restored.customTracks[0].id, 'trk1');
  assert.equal(restored.slots.bp.source, 'custom');
  assert.equal(restored.slots.bp.customTrackId, 'trk1');
  assert.equal(restored.slots.bp.presetId, 'clip2');
  assert.equal(restored.slots.bp.customName, 's14-bp.mp3');
  assert.equal(restored.slots.prep.source, 'preset');
  assert.equal(restored.slots.prep.presetId, 'clip3');
  assert.equal(restored.slots.boss.enabled, false);
  assert.deepEqual(restored.eventSlots.selfKo, defaultOptionalSlotConfig());
  assert.deepEqual(restored.eventSlots.allyKo, defaultOptionalSlotConfig());
  assert.equal(restored.operatorBgmEnabled, false);
  assert.equal(restored.bossTop1HoldSec, 10);
  assert.deepEqual(restored.operatorEntries, []);

  // Sanitization of invalid optional slots & illegal bossTop1HoldSec
  const sanitized = restoreRadioConfig(JSON.stringify({
    enabled: true,
    operatorBgmEnabled: true,
    bossTop1HoldSec: 42,
    customTracks: [
      { id: 'trkA', name: 'ko.mp3', size: 8000, addedAt: 1 },
      { id: 'trkB', name: 'exec.mp3', size: 9000, addedAt: 2 },
    ],
    eventSlots: {
      selfKo: { enabled: true, source: 'none' }, // forced disabled + none
      allyKo: { enabled: true, source: 'custom', customTrackId: 'trkA' }, // recovers name from customTracks
    },
    operatorEntries: [
      {
        charId: 'char_1035_wisdel',
        name: '维什戴尔',
        slots: {
          bossTop1: { enabled: true, source: 'custom', customTrackId: 'trkB', customName: 'exec.mp3' },
          golden: { enabled: true, source: 'custom' }, // missing customName -> forced empty disabled
          deployed: { enabled: true, source: 'preset', presetId: 'clip2' },
        },
      },
    ],
  }));
  assert.equal(sanitized.bossTop1HoldSec, 10);
  assert.deepEqual(sanitized.eventSlots.selfKo, { enabled: false, source: 'none' });
  assert.equal(sanitized.eventSlots.allyKo.enabled, true);
  assert.equal(sanitized.eventSlots.allyKo.customName, 'ko.mp3');
  assert.equal(sanitized.operatorEntries.length, 1);
  assert.equal(sanitized.operatorEntries[0].slots.bossTop1.customName, 'exec.mp3');
  assert.deepEqual(sanitized.operatorEntries[0].slots.golden, defaultOperatorSlotConfig());
  assert.equal(sanitized.operatorEntries[0].slots.deployed.presetId, 'clip2');
  assert.equal(isRadioConfigCustomized(sanitized), true);

  // Cascade cleanup when deleting custom tracks from library
  const withRefs: TacticalRadioConfig = {
    ...sanitized,
    slots: {
      ...sanitized.slots,
      bp: { ...defaultSlotConfig('bp'), source: 'custom', customTrackId: 'trkB', customName: 'exec.mp3', customSize: 9000 },
    },
    eventSlots: {
      selfKo: makeCustomOptionalSlot('trkB', 'exec.mp3', true),
      allyKo: sanitized.eventSlots.allyKo,
    },
  };
  const afterDeleteB = removeCustomTrackFromConfig(withRefs, 'trkB');
  assert.deepEqual(afterDeleteB.customTracks.map(t => t.id), ['trkA']);
  assert.equal(afterDeleteB.slots.bp.source, 'preset');
  assert.equal(afterDeleteB.slots.bp.presetId, 'clip1');
  assert.deepEqual(afterDeleteB.eventSlots.selfKo, { enabled: false, source: 'none' });
  assert.equal(afterDeleteB.eventSlots.allyKo.customTrackId, 'trkA');
  assert.deepEqual(afterDeleteB.operatorEntries[0].slots.bossTop1, defaultOperatorSlotConfig());
  assert.equal(afterDeleteB.operatorEntries[0].slots.deployed.source, 'preset');
});

test('matchesOperatorUnit handles charId, clean name, and quoted Ironhide names', () => {
  assert.equal(matchesOperatorUnit({ charId: 'char_1035_wisdel', name: '维什戴尔' }, { charId: 'char_1035_wisdel', name: '未知' }), true);
  assert.equal(matchesOperatorUnit({ charId: 'char_iron', name: '暴躁铁皮' }, { charId: '', name: '“暴躁铁皮”' }), true);
  assert.equal(matchesOperatorUnit({ charId: 'char_iron', name: '"暴躁铁皮"' }, { charId: '', name: '暴躁铁皮' }), true);
  assert.equal(matchesOperatorUnit({ charId: 'char_1035_wisdel', name: '维什戴尔' }, { charId: 'char_other', name: '逻各斯' }), false);
});

test('resolveRadioPhase maps OCR Ban screen, 300 loading, prep, combat, Boss, and defeated Boss accurately', () => {
  assert.equal(resolveRadioPhase({ report: null, banSync: idleBan }), 'idle');

  // 1. Empty lobby OCR probe stays idle; active Ban recognition triggers BP slot
  assert.equal(resolveRadioPhase({
    report: null,
    banSync: { ocrStatus: 'scanning', syncSource: null, ocrSeenCount: 0, liveRound: null },
  }), 'idle');
  assert.equal(resolveRadioPhase({
    report: null,
    banSync: { ocrStatus: 'scanning', syncSource: null, ocrSeenCount: 6, liveRound: null },
  }), 'bp');
  assert.equal(resolveRadioPhase({
    report: null,
    banSync: { ocrStatus: 'ready', syncSource: 'ocr', ocrSeenCount: 26, liveRound: null },
  }), 'bp');

  // 2. Opening 300 frame (loading / banned_bonds before R1) triggers BP slot
  const openingReport = readBattleReport({
    capture: { match: 1, round: 0 },
    battle_config: { mode_id: 'mode_multi_abyss', banned_bonds: ['bond_yan'] },
    players: { 1: 'A' },
    rounds: {},
  });
  assert.equal(resolveRadioPhase({ report: openingReport, banSync: idleBan }), 'bp');

  // 3. Prep & special_prep trigger Prep slot
  const prepReport = readBattleReport({
    capture: { match: 1, round: 5 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'A' },
    rounds: { 5: { phase: 'special_prep' } },
  });
  assert.equal(resolveRadioPhase({ report: prepReport, banSync: { ...idleBan, liveRound: 5 } }), 'prep');

  // 4. Self / assist trigger Combat slot
  const combatReport = readBattleReport({
    capture: { match: 1, round: 5 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'A' },
    rounds: { 5: { phase: 'self' } },
  });
  assert.equal(resolveRadioPhase({ report: combatReport, banSync: { ...idleBan, liveRound: 5 } }), 'combat');

  // 5. Boss active triggers Boss slot; defeated Boss stops Boss music
  const bossActive = readBattleReport({
    capture: { match: 1, round: 14 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'A' },
    rounds: { 14: { phase: 'boss', boss_hp: 10000000 } },
  });
  assert.equal(resolveRadioPhase({ report: bossActive, banSync: { ...idleBan, liveRound: 14 } }), 'boss');

  const bossDefeated = readBattleReport({
    capture: { match: 1, round: 14 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    defeated_boss_rounds: [14],
    players: { 1: 'A' },
    rounds: { 14: { phase: 'boss', boss_hp: 10000000 } },
  });
  assert.equal(resolveRadioPhase({ report: bossDefeated, banSync: { ...idleBan, liveRound: 14 } }), 'idle');
});

test('Golden Vector A: operatorBgmEnabled macro switch gates all operator tracks until enabled', () => {
  const wisdel: OperatorRadioEntry = {
    charId: 'char_1035_wisdel',
    name: '维什戴尔',
    slots: {
      bossTop1: makeCustomOptionalSlot('t-boss', 'wisdel-boss.mp3', true),
      golden: makeCustomOptionalSlot('t-gold', 'wisdel-gold.mp3', true),
      deployed: makeCustomOptionalSlot('t-dep', 'wisdel-dep.mp3', true),
    },
  };
  const baseCfg: TacticalRadioConfig = {
    ...defaultRadioConfig(),
    enabled: true,
    operatorBgmEnabled: false,
    bossTop1HoldSec: 10,
    operatorEntries: [wisdel],
    customTracks: [
      { id: 't-boss', name: 'wisdel-boss.mp3', size: 1000, addedAt: 1 },
      { id: 't-gold', name: 'wisdel-gold.mp3', size: 1000, addedAt: 2 },
      { id: 't-dep', name: 'wisdel-dep.mp3', size: 1000, addedAt: 3 },
    ],
  };

  const prepWithGoldenWisdel = readBattleReport({
    capture: { match: 10, round: 8, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally' },
    hp: { 1: 15, 2: 15 },
    rounds: { 8: { phase: 'prep' } },
    lineups: {
      1: {
        seat: 1,
        round: 8,
        deployed: [
          { inst_id: 1, chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: true },
        ],
        bench: [],
      },
    },
  });

  let state = createRadioRuntimeState();
  // Even with Wisdel deployed + golden, macro switch OFF strictly plays SLOT 02 prep
  let res = advanceRadioRuntimeState(state, {
    report: prepWithGoldenWisdel,
    banSync: { ...idleBan, liveRound: 8 },
    config: baseCfg,
    nowMs: 0,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'prep');

  // In Boss phase with Wisdel #1 for > 10s, macro switch OFF strictly plays SLOT 03 boss
  const bossWisdelTop1 = readBattleReport({
    capture: { match: 10, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally' },
    hp: { 1: 15, 2: 15 },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 10000000,
        boss_official: [
          { player: 1, identifier: 101, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 500000 },
          { player: 2, identifier: 102, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 300000 },
        ],
      },
    },
  });
  res = advanceRadioRuntimeState(state, {
    report: bossWisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: baseCfg,
    nowMs: 1_000,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'boss');

  res = advanceRadioRuntimeState(state, {
    report: bossWisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: baseCfg,
    nowMs: 12_500,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'boss');

  // Turn macro switch ON -> immediately activates Wisdel bossTop1 (already held >= 10s!)
  const armedCfg: TacticalRadioConfig = { ...baseCfg, operatorBgmEnabled: true };
  res = advanceRadioRuntimeState(state, {
    report: bossWisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: armedCfg,
    nowMs: 12_600,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'operator');
  assert.equal(res.playback?.operatorSlotKind, 'bossTop1');
  assert.equal(res.playback?.label, 'wisdel-boss.mp3');

  // And in prep phase with macro switch ON -> plays Wisdel golden immediately
  res = advanceRadioRuntimeState(state, {
    report: prepWithGoldenWisdel,
    banSync: { ...idleBan, liveRound: 8 },
    config: armedCfg,
    nowMs: 13_000,
  });
  assert.equal(res.playback?.sourceKind, 'operator');
  assert.equal(res.playback?.operatorSlotKind, 'golden');
  assert.equal(res.playback?.label, 'wisdel-gold.mp3');
});

test('Golden Vector B: deployed latest-triggered-first with 15s lock, golden preempts deployed immediately, and order tie-breaker', () => {
  const opA: OperatorRadioEntry = {
    charId: 'char_1035_wisdel',
    name: '维什戴尔',
    slots: {
      bossTop1: defaultOptionalSlotConfig(),
      golden: makeCustomOptionalSlot('t-a-gold', 'A-golden.mp3', true),
      deployed: makeCustomOptionalSlot('t-a-dep', 'A-deployed.mp3', true),
    },
  };
  const opB: OperatorRadioEntry = {
    charId: 'char_1038_whitw2',
    name: '荒芜拉普兰德',
    slots: {
      bossTop1: defaultOptionalSlotConfig(),
      golden: defaultOptionalSlotConfig(),
      deployed: makeCustomOptionalSlot('t-b-dep', 'B-deployed.mp3', true),
    },
  };
  const cfg: TacticalRadioConfig = {
    ...defaultRadioConfig(),
    enabled: true,
    operatorBgmEnabled: true,
    operatorEntries: [opA, opB],
    customTracks: [
      { id: 't-a-gold', name: 'A-golden.mp3', size: 1000, addedAt: 1 },
      { id: 't-a-dep', name: 'A-deployed.mp3', size: 1000, addedAt: 2 },
      { id: 't-b-dep', name: 'B-deployed.mp3', size: 1000, addedAt: 3 },
    ],
  };

  const makePrepReport = (deployed: unknown[], bench: unknown[] = []) => readBattleReport({
    capture: { match: 20, round: 7, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally' },
    hp: { 1: 15, 2: 15 },
    rounds: { 7: { phase: 'prep' } },
    lineups: { 1: { seat: 1, round: 7, deployed, bench } },
  });

  const unitA = { inst_id: 1, chess_id: 'ca', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: false };
  const unitAGolden = { ...unitA, is_golden: true };
  const unitB = { inst_id: 2, chess_id: 'cb', char_id: 'char_1038_whitw2', name: '荒芜拉普兰德', tier: 6, is_golden: false };

  let state = createRadioRuntimeState();

  // t=0: A deploys -> plays A's deployed (15s lock until t=15000)
  let res = advanceRadioRuntimeState(state, {
    report: makePrepReport([unitA]),
    banSync: { ...idleBan, liveRound: 7 },
    config: cfg,
    nowMs: 0,
  });
  state = res.nextState;
  assert.equal(res.playback?.operatorSlotKind, 'deployed');
  assert.equal(res.playback?.operatorCharId, 'char_1035_wisdel');
  assert.equal(res.playback?.label, 'A-deployed.mp3');

  // t=5000: B deploys while A is still inside its 15s dwell lock -> holds A without thrashing, schedules expiry
  res = advanceRadioRuntimeState(state, {
    report: makePrepReport([unitA, unitB]),
    banSync: { ...idleBan, liveRound: 7 },
    config: cfg,
    nowMs: 5_000,
  });
  state = res.nextState;
  assert.equal(res.playback?.operatorCharId, 'char_1035_wisdel');
  assert.equal(res.nextOpLockExpiryMs, 15_000);

  // t=15500: A's 15s lock expired -> B (newer deployedSeenAt 5000 > 0) takes over!
  res = advanceRadioRuntimeState(state, {
    report: makePrepReport([unitA, unitB]),
    banSync: { ...idleBan, liveRound: 7 },
    config: cfg,
    nowMs: 15_500,
  });
  state = res.nextState;
  assert.equal(res.playback?.operatorSlotKind, 'deployed');
  assert.equal(res.playback?.operatorCharId, 'char_1038_whitw2');
  assert.equal(res.playback?.label, 'B-deployed.mp3');

  // t=18000 (inside B's 15s deployed lock!): A becomes golden -> golden immediately preempts B's deployed!
  res = advanceRadioRuntimeState(state, {
    report: makePrepReport([unitAGolden, unitB]),
    banSync: { ...idleBan, liveRound: 7 },
    config: cfg,
    nowMs: 18_000,
  });
  state = res.nextState;
  assert.equal(res.playback?.operatorSlotKind, 'golden');
  assert.equal(res.playback?.operatorCharId, 'char_1035_wisdel');
  assert.equal(res.playback?.label, 'A-golden.mp3');
  assert.equal(res.playback?.sourceBadge, '升精锐 · 维什戴尔');

  // Same-timestamp tie-breaker: loading mid-match with both A & B deployed uses operatorEntries order
  const midMatchResAB = advanceRadioRuntimeState(createRadioRuntimeState(), {
    report: makePrepReport([unitA, unitB]),
    banSync: { ...idleBan, liveRound: 7 },
    config: cfg,
    nowMs: 1000,
  });
  assert.equal(midMatchResAB.playback?.operatorCharId, 'char_1035_wisdel');

  const midMatchResBA = advanceRadioRuntimeState(createRadioRuntimeState(), {
    report: makePrepReport([unitA, unitB]),
    banSync: { ...idleBan, liveRound: 7 },
    config: { ...cfg, operatorEntries: [opB, opA] },
    nowMs: 1000,
  });
  assert.equal(midMatchResBA.playback?.operatorCharId, 'char_1038_whitw2');
});

test('Golden Vector C: Boss Top-1 10s debounce, 20s dwell lock, split-room gate, and instant release on Boss defeat', () => {
  const wisdel: OperatorRadioEntry = {
    charId: 'char_1035_wisdel',
    name: '维什戴尔',
    slots: {
      bossTop1: makeCustomOptionalSlot('t-exec', 'wisdel-exec.mp3', true),
      golden: defaultOptionalSlotConfig(),
      deployed: defaultOptionalSlotConfig(),
    },
  };
  const cfg: TacticalRadioConfig = {
    ...defaultRadioConfig(),
    enabled: true,
    operatorBgmEnabled: true,
    bossTop1HoldSec: 10,
    operatorEntries: [wisdel],
    customTracks: [{ id: 't-exec', name: 'wisdel-exec.mp3', size: 2048, addedAt: 1 }],
  };

  const makeBossReport = (opts: {
    bossOfficial?: unknown[];
    bossUplinkRows?: unknown[];
    bossDamage?: Record<number, number>;
    defeated?: boolean;
  }) => readBattleReport({
    capture: { match: 30, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Teammate' },
    hp: { 1: 15, 2: 15 },
    defeated_boss_rounds: opts.defeated ? [14] : [],
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        boss_official: opts.bossOfficial ?? [],
        boss_uplink_rows: opts.bossUplinkRows ?? [],
        boss_damage: opts.bossDamage ?? {},
      },
    },
  });

  // Split-room false-positive gate verification:
  // Multiplayer with official #1 belonging to seat 2 and seat 2 total bossDamage 800k > our uplink 600k -> blocked!
  const splitRoomBlocked = makeBossReport({
    bossOfficial: [
      { player: 2, identifier: 10, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 500_000 },
      { player: 1, identifier: 11, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 450_000 },
    ],
    bossUplinkRows: [
      { player: 1, attacker: 99, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 600_000 },
    ],
    bossDamage: { 1: 600_000, 2: 800_000 },
  });
  assert.equal(resolveSelfBossTop1Candidate(splitRoomBlocked, [wisdel]), null);

  // Once our uplink Wisdel >= max other known seat damage (850k >= 800k), gate allows it!
  const splitRoomCleared = makeBossReport({
    bossOfficial: [
      { player: 2, identifier: 10, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 500_000 },
    ],
    bossUplinkRows: [
      { player: 1, attacker: 99, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 850_000 },
    ],
    bossDamage: { 1: 850_000, 2: 800_000 },
  });
  assert.equal(resolveSelfBossTop1Candidate(splitRoomCleared, [wisdel])?.charId, 'char_1035_wisdel');

  // Timeline test:
  let state = createRadioRuntimeState();

  // t=0s: Enter Boss phase with no damage -> plays SLOT 03 boss
  let res = advanceRadioRuntimeState(state, {
    report: makeBossReport({}),
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 0,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'boss');

  const wisdelTop1 = makeBossReport({
    bossOfficial: [
      { player: 1, identifier: 11, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 900_000 },
      { player: 2, identifier: 10, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 700_000 },
    ],
  });

  // t=2.0s: Wisdel climbs to #1 -> starts 10s debounce, still SLOT 03 boss
  res = advanceRadioRuntimeState(state, {
    report: wisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 2_000,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'boss');

  // t=9.5s (7.5s < 10s): still SLOT 03 boss
  res = advanceRadioRuntimeState(state, {
    report: wisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 9_500,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'slot');
  assert.equal(res.playback?.slotId, 'boss');

  // t=12.1s (10.1s >= 10s): activates Wisdel bossTop1 & arms 20s dwell lock (until 32.1s)
  res = advanceRadioRuntimeState(state, {
    report: wisdelTop1,
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 12_100,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'operator');
  assert.equal(res.playback?.operatorSlotKind, 'bossTop1');
  assert.equal(res.playback?.label, 'wisdel-exec.mp3');
  assert.equal(res.playback?.sourceBadge, '处决曲 · 维什戴尔 (Boss 榜一)');

  // t=16.0s: Teammate briefly overtakes #1 -> stays locked on Wisdel bossTop1 (no flip-flop!)
  const teammateOvertakes = makeBossReport({
    bossOfficial: [
      { player: 2, identifier: 10, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 1_200_000 },
      { player: 1, identifier: 11, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 1_100_000 },
    ],
  });
  res = advanceRadioRuntimeState(state, {
    report: teammateOvertakes,
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 16_000,
  });
  const stateAt16s = res.nextState;
  assert.equal(res.playback?.sourceKind, 'operator');
  assert.equal(res.playback?.operatorSlotKind, 'bossTop1');
  assert.equal(res.playback?.label, 'wisdel-exec.mp3');

  // Branch 1: After 20s lock expires (t=32.5s) with teammate still #1 -> falls back to SLOT 03 boss
  const afterLockExpired = advanceRadioRuntimeState(stateAt16s, {
    report: teammateOvertakes,
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 32_500,
  });
  assert.equal(afterLockExpired.playback?.sourceKind, 'slot');
  assert.equal(afterLockExpired.playback?.slotId, 'boss');

  // Branch 2: At t=18.0s (inside 20s lock), Boss is defeated -> immediately releases lock and stops!
  const onBossDefeated = advanceRadioRuntimeState(stateAt16s, {
    report: makeBossReport({ defeated: true }),
    banSync: { ...idleBan, liveRound: 14 },
    config: cfg,
    nowMs: 18_000,
  });
  assert.equal(onBossDefeated.livePhase, 'idle');
  assert.equal(onBossDefeated.playback, null);
  assert.equal(onBossDefeated.nextState.bossLockedCharId, null);
});

test('Golden Vector D: E1 selfKo highest-priority one-shot, E2 allyKo simultaneous coalescing, and first-frame end guard', () => {
  const wisdel: OperatorRadioEntry = {
    charId: 'char_1035_wisdel',
    name: '维什戴尔',
    slots: {
      bossTop1: defaultOptionalSlotConfig(),
      golden: defaultOptionalSlotConfig(),
      deployed: makeCustomOptionalSlot('t-dep', 'wisdel-dep.mp3', true),
    },
  };
  const cfg: TacticalRadioConfig = {
    ...defaultRadioConfig(),
    enabled: true,
    operatorBgmEnabled: true,
    operatorEntries: [wisdel],
    eventSlots: {
      selfKo: makeCustomOptionalSlot('t-e1', 'self-ko.mp3', true),
      allyKo: makeCustomOptionalSlot('t-e2', 'ally-ko-sfx.wav', true),
    },
    customTracks: [
      { id: 't-dep', name: 'wisdel-dep.mp3', size: 1000, addedAt: 1 },
      { id: 't-e1', name: 'self-ko.mp3', size: 1000, addedAt: 2 },
      { id: 't-e2', name: 'ally-ko-sfx.wav', size: 500, addedAt: 3 },
    ],
  };

  const deployedWisdel = {
    1: {
      seat: 1,
      round: 8,
      deployed: [
        { inst_id: 1, chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: false },
      ],
      bench: [],
    },
  };

  // Frame 1: ongoing match, seats 1/2/3 all alive
  const frame1 = readBattleReport({
    capture: { match: 40, round: 8, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally2', 3: 'Ally3' },
    hp: { 1: 10, 2: 5, 3: 5 },
    rounds: { 8: { phase: 'self' } },
    lineups: deployedWisdel,
  });
  let state = createRadioRuntimeState();
  let res = advanceRadioRuntimeState(state, {
    report: frame1,
    banSync: { ...idleBan, liveRound: 8 },
    config: cfg,
    nowMs: 1_000,
  });
  state = res.nextState;
  assert.equal(res.allyKoTriggered, false);
  assert.equal(res.playback?.operatorSlotKind, 'deployed');

  // Frame 2: Teammates seat 2 & seat 3 eliminated in the SAME frame -> coalesced into 1 allyKo trigger!
  const frame2 = readBattleReport({
    capture: { match: 40, round: 8, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally2', 3: 'Ally3' },
    hp: { 1: 10, 2: 0, 3: 0 },
    eliminated: { 2: 8, 3: 8 },
    rounds: { 8: { phase: 'self' } },
    lineups: deployedWisdel,
  });
  res = advanceRadioRuntimeState(state, {
    report: frame2,
    banSync: { ...idleBan, liveRound: 8 },
    config: cfg,
    nowMs: 5_000,
  });
  state = res.nextState;
  assert.equal(res.allyKoTriggered, true);
  assert.deepEqual(res.allyKoSeats, [2, 3]);
  // Main BGM stays uninterrupted during allyKo ducking!
  assert.equal(res.playback?.operatorSlotKind, 'deployed');

  // Frame 3: Next packet with same eliminated seats 2 & 3 -> must NOT re-trigger allyKo
  res = advanceRadioRuntimeState(state, {
    report: frame2,
    banSync: { ...idleBan, liveRound: 8 },
    config: cfg,
    nowMs: 6_000,
  });
  state = res.nextState;
  assert.equal(res.allyKoTriggered, false);
  assert.deepEqual(res.allyKoSeats, []);

  // Frame 4: Self (seat 1) eliminated -> immediately preempts everything with E1 selfKo (once: true)!
  const frame4 = readBattleReport({
    capture: { match: 40, round: 9, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally2', 3: 'Ally3' },
    hp: { 1: 0, 2: 0, 3: 0 },
    eliminated: { 1: 9, 2: 8, 3: 8 },
    rounds: { 9: { phase: 'prep' } },
    lineups: deployedWisdel,
  });
  res = advanceRadioRuntimeState(state, {
    report: frame4,
    banSync: { ...idleBan, liveRound: 9 },
    config: cfg,
    nowMs: 9_000,
  });
  state = res.nextState;
  assert.equal(res.playback?.sourceKind, 'event');
  assert.equal(res.playback?.eventSlotId, 'selfKo');
  assert.equal(res.playback?.once, true);
  assert.equal(res.playback?.label, 'self-ko.mp3');
  assert.equal(res.playback?.sourceBadge, '本方退场 · E1');

  // E1 finishes playing once -> markSelfKoCompleted -> stops quietly and never replays!
  state = markSelfKoCompleted(state, state.matchKey);
  res = advanceRadioRuntimeState(state, {
    report: frame4,
    banSync: { ...idleBan, liveRound: 9 },
    config: cfg,
    nowMs: 25_000,
  });
  assert.equal(res.playback, null);

  // First-frame historical end-state protection: loading an already-ended report never fires E1 or E2
  const endedHistoryReport = readBattleReport({
    capture: { match: 99, round: 10, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: 'Me', 2: 'Ally2', 3: 'Ally3' },
    hp: { 1: 0, 2: 0, 3: 0 },
    eliminated: { 1: 10, 2: 8, 3: 9 },
    rounds: { 10: { phase: 'end' } },
  });
  const historyRes = advanceRadioRuntimeState(createRadioRuntimeState(), {
    report: endedHistoryReport,
    banSync: { ...idleBan, liveRound: 10 },
    config: cfg,
    nowMs: 50_000,
  });
  assert.equal(historyRes.playback, null);
  assert.equal(historyRes.allyKoTriggered, false);
  assert.deepEqual(historyRes.allyKoSeats, []);
});
