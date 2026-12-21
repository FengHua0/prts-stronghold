import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import catalog from '../../../data/funCalcCatalog.json';
import official from '../../../data/officialBattlefields.json';
import { compileRule, validateCatalog } from '../../../../scripts/build-fun-calc-catalog.mjs';
import {
  aegir, blank, biteGrowth, bondById, bonds, clearBoard, comparePreset, deployable, editPiece, fieldAt,
  frontPosition, maps, optimize, orbOnly, pack, place, pool, presetGroups, project, rankedBonds, removePiece,
  reservePiece, sample, selectBondSlot, simulate, standing, stateAt, survivalThreshold, transferOptions, units, unpack,
  type Formation, type Tool,
} from '../index';

const warfarin = 'char_171_bldsk', archet = 'char_332_archet', pallas = 'char_485_pallas';
const degen = 'char_4116_blkkgt', deep = 'char_4137_udflow', specter = 'char_1023_ghost2';
const heyak = 'char_4027_heyak', qiubai = 'char_4082_qiubai', silver = 'char_1045_svash2';
const piece = (s: Formation, id: string) => s.team.find(c => c.id === id)!;
const board = (tool: Tool, ...ids: string[]) => {
  const state = ids.reduce((s, id, i) => place(s, id, 11 + i), blank(tool));
  assert.deepEqual(state.team.map(c => c.id), ids);
  return state;
};

test('真实解包快照、头像、盟约图标和两阶段底图齐全，不嵌入图片', () => {
  validateCatalog(catalog);
  assert.doesNotMatch(JSON.stringify(catalog), /base64|https?:/);
  assert.deepEqual([catalog.version, units.length, bonds.length, maps.length], ['V3_1_1', 142, 22, 10]);
  assert.deepEqual(units.filter(u => u.pending), []);
  const assets = [...units.map(u => u.avatarUrl), ...bonds.map(b => b.imageUrl),
    ...maps.flatMap(m => m.variants.map(v => v.imageUrl))];
  assert.equal(new Set(assets).size, 184);
  for (const path of assets) assert.ok(statSync(resolve('public', path.slice(1))).size > 0);
  assert.deepEqual(maps.map(m => m.code), ['#01', '#02', '#03', '#04', '#05', '#06', '#09', '#10', '#11', '#12']);
  assert.deepEqual(pool('stacks', 'hfl').map(u => u.charId), [warfarin]);
  assert.deepEqual(pool('stacks', '雅雅').map(u => u.charId), [heyak]);
  assert.equal(pool('stacks', '阿戈尔').length, 0);
  assert.ok(pool('stacks', '', 'preciShip', 'prep').map(u => u.name).includes('灰喉'));
});

test('以真实空弦黑板为输入，未知效果与未知朝向均标记 pending 而不误算', () => {
  const source = catalog.units.find(u => u.charId === archet)!.rules[1][0];
  const row = { eventType: 'SERVER_' + source.event, effectType: 'SERVER_' + source.kind,
    blackboard: Object.entries(source.p).map(([key, value]) => ({ key, value })) };
  assert.deepEqual(compileRule(row), source);
  const unknown = compileRule({ ...row, effectType: 'SERVER_ADD_BOND_NEW_METHOD' })!;
  assert.deepEqual([unknown.kind, unknown.role], ['pending', 'pending']);
  row.blackboard.find(b => b.key === 'dir')!.value = 'diagonal';
  assert.equal(compileRule(row)!.kind, 'pending');
  const invalid = structuredClone(catalog);
  invalid.units[0].panels[1].pop();
  assert.throws(() => validateCatalog(invalid));
});

// 独立取自原型 simulate：回合末、开战、吞噬后、标记数、存活数。地形差异单独列出。
const expected: Record<number, number[]> = {
  3: [303, 0, 0, 0, 9], 4: [86, 0, 0, 0, 6], 5: [107, 0, 0, 0, 5],
  6: [381, 0, 0, 0, 8], 7: [88, 60, 60, 0, 5], 8: [93, 60, 77, 10, 1],
  9: [128, 60, 72, 9, 3], 10: [88, 60, 72, 6, 2], 11: [152, 80, 96, 14, 6],
  12: [209, 120, 135, 12, 8], 13: [81, 30, 45, 15, 5],
};
const cases = Object.values(presetGroups).flat().flatMap(preset => official.battlefields.flatMap(m =>
  ([0, 1] as const).map(phase => ({ preset, code: m.code, phase, tiles: (phase ? m.midTiles : m.tiles).flat() }))));
describe('11 阵 × 10 图 × 2 阶段', () => {
  for (const { preset, code, phase, tiles } of cases) test(`${preset.name} ${code}:${phase}`, () => {
    assert.ok(preset.tool !== 'both');
    const s = stateAt(sample(preset.tool, preset.id), code, phase);
    const sim = simulate(s), set = sim.sets[s.bond];
    assert.deepEqual(fieldAt(code, phase).tiles, tiles);
    assert.equal(tiles.length, 40);
    assert.equal(sim.team.length, preset.slots.length);
    assert.equal(new Set(sim.team.map(c => c.p)).size, sim.team.length);
    assert.equal(sim.team.every(c => deployable(tiles[c.p]) && c.d >= 0 && c.d < 4), true);
    assert.equal(set.on, true);
    const want = [...expected[preset.id]];
    if (preset.id === 3 && code === '#04') want[0] = 235;
    if (preset.id === 12 && (code === '#11' || code === '#12' || code === '#05' && phase === 1)) want[0] = 191;
    assert.deepEqual([set.end, set.open, set.afterBite, sim.marks.length, sim.results.filter(standing).length], want);
    assert.ok(Object.values(sim.sets).every(b => b.start >= 0 && b.start <= b.entered && b.entered <= b.open
      && b.open <= b.afterBite && b.afterBite <= b.end && b.end <= 999));
    assert.equal(sim.marks.reduce((n, m) => n + m.add, 0), biteGrowth(sim));
    assert.equal(sim.results.reduce((n, u) => n + u.hits, 0), sim.marks.filter(m => !m.cancelled).length);
    assert.equal(sim.results.every(u => Number.isFinite(u.hp)), true);
    assert.equal(sim.marks.filter(m => m.add > 0).length, new Set(sim.marks.map(m => m.to)).size);
    assert.deepEqual(simulate(unpack(pack(s))).sets[s.bond], set);
    if (preset.id === 7) {
      const ref = comparePreset(s, s.bond, set)!;
      assert.deepEqual([ref.end, ref.last], [124, 620]);
    }
  });
});

test('两个空阵、88 名叠层干员两种品阶和 10 名阿戈尔分池，不可串用', () => {
  assert.equal(cases.length, 220);
  assert.equal(pool('stacks').length, 88);
  assert.equal(pool('aegir').length, 10);
  assert.equal(place(blank('stacks'), deep, 11).team.length, 0);
  assert.equal(place(blank('aegir'), degen, 11).team.length, 0);
  for (const u of pool('stacks')) for (const elite of [0, 1] as const) {
    const s = editPiece(place(blank('stacks'), u.charId, 11), u.charId, { elite, gained: true });
    assert.equal(s.team.length, 1);
    assert.ok(Object.values(simulate(s).sets).every(b => Number.isFinite(b.end)), u.name);
  }
  for (const tool of ['stacks', 'aegir'] as const) {
    const empty = blank(tool);
    assert.equal(simulate(empty).results.length, 0);
    assert.deepEqual(project(empty), Array(15).fill(0));
  }
});

test('双卡独立站位、精锐与触发，同一盟约只记一个人；坚雷逐回合计入对照', () => {
  const s = sample('stacks', 3), sim = simulate(s);
  assert.equal(s.team.filter(c => c.elite).length, 6);
  assert.equal(piece(s, warfarin).elite, 1);
  assert.equal(piece(s, warfarin + ':2').elite, 0);
  assert.equal(sim.counts.miraShip, 1);
  assert.equal(sim.sets.skillfulShip.end, 303);
  assert.equal(sim.sets.skillfulShip.skillTargets[heyak], 26);
  const ref = comparePreset(s)!;
  assert.deepEqual([ref.name, ref.end, ref.last], ['坚雷', 437, 881]);
  assert.equal(simulate({ ...s, round: 1 }).sets.skillfulShip.end, 303);
  const pepe = comparePreset(sample('stacks', 4))!;
  assert.deepEqual([pepe.end, pepe.last], [126, 816]);
  const set = simulate(sample('stacks', 6)).sets.kjeragShip;
  assert.equal(set.skillTargets[degen], 29);
  const deploy = set.rows.find(r => r.source === degen)!;
  assert.deepEqual([deploy.note, deploy.value], ['部署 × 11', 163]);
});

test('双空弦、苏苏洛强制休整、转向寻优与分阶段封顶', () => {
  const s = sample('stacks', 7, '#10'), base = simulate(s).sets.preciShip;
  assert.deepEqual([base.enter, base.rest, base.fight, base.end], [24, 36, 28, 88]);
  assert.deepEqual(base.rows.filter(r => r.phase === 'enter').map(r => r.value), [12, 12]);
  assert.equal(base.rows.reduce((n, r) => n + r.value, 0), 88);
  assert.deepEqual(project(s), [88, 176, 264, 352, 440]);
  const ref = comparePreset(s)!;
  assert.deepEqual([ref.name, ref.end, ref.extra, ref.last], ['苏苏洛', 124, 36, 620]);
  const mixed = editPiece(s, archet + ':2', { elite: 0 });
  const mix = simulate(mixed).sets.preciShip;
  assert.deepEqual([mix.enter, mix.end], [18, 82]);
  assert.equal(comparePreset(mixed)!.end, 118);
  assert.equal(comparePreset(editPiece(s, pallas, { d: 3 }))!.extra, 18);
  const away = editPiece(s, archet, { d: 0 });
  const plan = optimize(away);
  assert.deepEqual([plan.before, plan.best], [82, 88]);
  assert.equal(simulate(away).sets.preciShip.end, 82);
  s.round = 15;
  s.base.preciShip = 352;
  assert.deepEqual(project(s), [440]);
  s.base.preciShip = 900;
  assert.equal(comparePreset(s)!.extra, 11);
  s.base.preciShip = 990;
  const capped = simulate(s).sets.preciShip;
  assert.deepEqual([capped.entered, capped.delta], [999, 9]);
  assert.equal(comparePreset(s), null);
});

test('18 种转职配方、仅带球与真实装备人数；谢拉格预设撤下搭档或卸装即失效', () => {
  assert.equal(bonds.filter(b => b.recipe).length, 18);
  assert.equal(bondById.get(aegir)!.recipe!.name, '阿戈尔重刃');
  assert.equal(bondById.get('preciShip')!.recipe!.name, '精准狙击镜');
  assert.equal(bondById.get('yanShip')!.recipe!.atk, 0);
  assert.equal(bondById.get('deputShip')!.recipe, null);
  assert.equal(transferOptions('stacks', heyak).length, 15);
  const preset = sample('stacks', 5);
  assert.equal(simulate(preset).sets.kjeragShip.forced, true);
  assert.equal(simulate(removePiece(preset, silver)).sets.kjeragShip.on, false);
  const orb = simulate(editPiece(preset, qiubai, { bonus: orbOnly }));
  assert.equal(orb.sets.kjeragShip.on, false);
  assert.equal(orb.counts.kjeragShip, 1);
  const yak = 'char_199_yak';
  let s = board('stacks', 'char_1034_jesca2', yak);
  assert.equal(simulate(s).sets.steadShip.end, 0);
  s = editPiece(s, yak, { bonus: orbOnly });
  assert.equal(simulate(s).sets.steadShip.end, 2);
  assert.equal(simulate(s).counts.skillfulShip, 0);
  s = editPiece(s, yak, { bonus: 'skillfulShip' });
  assert.equal(s.bond, 'skillfulShip');
  assert.equal(simulate(s).counts.skillfulShip, 1);
  s.events.equipped = 1;
  assert.equal(simulate(s).sets.steadShip.end, 2);
  s.events.equipped = 2;
  assert.equal(simulate(s).sets.steadShip.end, 4);
});

test('主动获得仅本轮、铃兰重复触发、投资人整备区、乌萨斯临时层跨轮转化', () => {
  const grey = 'char_367_swllow';
  let s = editPiece(place(blank('stacks'), grey, 12), grey, { gained: true });
  assert.equal(s.bond, 'preciShip');
  assert.deepEqual(project(s, 'preciShip'), Array(15).fill(2));
  s = place(editPiece(s, grey, { gained: false }), 'char_358_lisa', 11);
  assert.equal(s.team.length, 2);
  assert.equal(project(s, 'preciShip').at(-1), 30);
  for (const id of ['char_4151_tinman', silver, 'char_4228_closur']) s = reservePiece(s, id);
  assert.equal(simulate(s).counts.investShip, 3);
  assert.equal(simulate(s).sets.preciShip.enter, 4);
  s.base.investShip = 100;
  assert.equal(simulate(s).sets.preciShip.enter, 6);
  const bears = board('stacks', 'char_194_leto', 'char_4207_branch', 'char_4247_oxi');
  bears.events.kills = 3;
  const ursus = simulate(bears).sets.ursusShip;
  assert.deepEqual([ursus.temp, ursus.convert], [16, 2]);
  assert.equal(project(bears, 'ursusShip')[1], 2);
});

const mirror = 'char_4169_caledo', quercus = 'char_492_quercu', astgenne = 'char_135_halo', ebenholz = 'char_4046_ebnhlz';
const reprise = 'char_4031_liesel', lee = 'char_322_lmlee', silent = 'char_1031_slent2', flametail = 'char_420_flamtl';
const hand = (s: Formation, ...ids: string[]) => ids.reduce(reservePiece, s);

test('整备区镜匠仅精锐为已激活附加盟约各加一层，普通上场有效，转职不增加场上人数', () => {
  const s = reservePiece(sample('stacks', 3), mirror);
  const normal = simulate(s);
  assert.equal(normal.sets.skillfulShip.end, 303);
  assert.ok(Object.values(normal.sets).every(b => !b.rows.some(r => r.source === mirror)));
  const upgraded = editPiece(s, mirror, { elite: 1, bonus: 'docShip' });
  const sim = simulate(upgraded);
  assert.deepEqual(sim.counts, normal.counts);
  assert.equal(sim.results.length, 9);
  assert.equal(sim.unit(mirror), undefined);
  for (const id of ['skillfulShip', 'arcaneShip', 'preciShip']) {
    assert.equal(sim.sets[id].end, 304);
    assert.deepEqual(sim.sets[id].rows.filter(r => r.source === mirror),
      [{ source: mirror, phase: 'rest', note: '休整结束时', value: 1 }]);
  }
  assert.equal(sim.sets.docShip.end, 0);
  assert.deepEqual(project(upgraded), [304, 608]);
  const core = editPiece(reservePiece(sample('stacks', 6), mirror), mirror, { elite: 1 });
  assert.equal(simulate(core).sets.kjeragShip.end, 381);
  const field = board('stacks', pallas, qiubai, mirror);
  assert.equal(simulate(field).sets.skillfulShip.rows.find(r => r.source === mirror)!.value, 1);
  assert.deepEqual(simulate(removePiece(upgraded, mirror)).sets, normal.sets);
});

test('夏栎、星源在整备区只加给已激活的最高层盟约，未激活时不叠，不凑助力', () => {
  for (const [id, gain] of [[quercus, 1], [astgenne, 2]] as const) for (const elite of [0, 1] as const) {
    const empty = editPiece(reservePiece(blank('stacks'), id), id, { elite });
    assert.ok(Object.values(simulate(empty).sets).every(b => b.delta === 0));
    const s = editPiece(reservePiece(sample('stacks'), id), id, { elite });
    s.base.docShip = 500;
    s.base.preciShip = 80;
    const sim = simulate(s);
    assert.equal(sim.counts.deputShip, 0);
    assert.deepEqual(Object.entries(sim.sets).flatMap(([key, b]) => b.rows.filter(r => r.source === id).map(r => [key, r.value])),
      [['preciShip', gain * (elite + 1)]]);
  }
});

test('复奏在整备区仅首次主动刷新生效，不激活场上核心盟约', () => {
  for (const elite of [0, 1] as const) {
    const s = editPiece(reservePiece(board('stacks', degen, ebenholz, 'char_499_kaitou', 'char_140_whitew', 'char_427_vigil'), reprise),
      reprise, { elite });
    assert.ok(simulate(s).sets.lethaniaShip.rows.every(r => r.source !== reprise));
    for (const refresh of [1, 5]) {
      s.events.refresh = refresh;
      const sim = simulate(s);
      assert.deepEqual(sim.sets.lethaniaShip.rows.filter(r => r.source === reprise),
        [{ source: reprise, phase: 'rest', note: '主动刷新', value: elite ? 6 : 3 }]);
      assert.equal(sim.sets.siracusaShip.on, false);
      assert.equal(sim.sets.siracusaShip.rest, 0);
    }
    const both = simulate(place(s, 'char_358_lisa', 16));
    assert.equal(both.sets.siracusaShip.rest, elite ? 6 : 3);
  }
});

test('复奏刷新先于休整结束，互换手牌顺序不改变夏栎和星源的最高层目标', () => {
  const state = board('stacks', degen, ebenholz, 'char_4098_vvana', qiubai, 'char_4165_ctrail');
  state.base.skillfulShip = 2;
  state.events.refresh = 1;
  for (const [id, value] of [[quercus, 1], [astgenne, 2]] as const) {
    for (const s of [hand(state, id, reprise), hand(state, reprise, id)]) {
      const { sets } = simulate(s);
      assert.equal(sets.skillfulShip.rest, 0);
      assert.equal(sets.lethaniaShip.rest, 3 + value);
    }
  }
});

test('仅远见、奇迹、投资人按不同手牌激活；老鲤资金不折算层数，手牌与战场分池', () => {
  assert.deepEqual(bonds.filter(b => b.countsReserve).map(b => b.name), ['远见', '奇迹', '投资人']);
  const fang = 'char_1036_fang2', mountain = 'char_264_f12yin', tin = 'char_4151_tinman';
  const s = hand(blank('stacks'), fang, archet, archet + ':2', reprise, 'char_274_astesi', lee, mountain, tin, mirror);
  assert.equal(s.reserve.length, 9);
  assert.equal(reservePiece(s, quercus), s);
  assert.equal(reservePiece(blank('aegir'), mirror).reserve.length, 0);
  assert.equal(reservePiece(blank('stacks'), deep).reserve.length, 0);
  assert.equal(place(s, lee, 11), s);
  const normal = simulate(s);
  for (const [id, n, remove] of [['visiShip', 2, fang], ['miraShip', 2, reprise], ['investShip', 3, lee]] as const) {
    assert.equal(normal.counts[id], n);
    assert.equal(normal.sets[id].on, true);
    assert.equal(simulate(removePiece(s, remove)).sets[id].on, false);
  }
  assert.equal(normal.counts.preciShip, 0);
  assert.ok(Object.values(normal.sets).every(b => !b.delta));
  const upgraded = editPiece(editPiece(s, lee, { elite: 1, bonus: 'preciShip' }), mirror, { elite: 1 });
  const sim = simulate(unpack(pack(upgraded)));
  assert.deepEqual(sim.counts, normal.counts);
  assert.deepEqual(Object.values(sim.sets).flatMap(b => b.rows.map(r => [r.source, r.value])), Array(3).fill([mirror, 1]));
  const deployed = place({ ...upgraded, bond: 'visiShip' }, archet, 11);
  assert.equal(deployed.bond, 'visiShip');
  assert.equal(simulate(deployed).counts.visiShip, 2);
  assert.equal(simulate(deployed).sets.visiShip.enter, 3);
  const bad = pack(deployed);
  bad.members[0][0] = 'char_430_fartth';
  assert.throws(() => unpack(bad));
});

test('焰尾、淬羽赫默须在场才读取手牌数量与所属盟约；战斗替补取最右匹配者', () => {
  const wild = 'char_496_wildmn', near = 'char_1014_nearl2', far = 'char_430_fartth', jack = 'char_347_jaksel';
  const s = board('stacks', near, wild, flametail, 'char_113_cqbw', silent, 'char_423_blemsh');
  const source = (state: Formation, bond: string, id: string) => simulate(state).sets[bond].rows.find(r => r.source === id);
  for (const id of [near, silent, flametail]) assert.equal(source(s, 'kazimierzShip', id), undefined);
  const held = hand(s, far, jack, mirror);
  assert.equal(source(held, 'kazimierzShip', flametail)!.value, 6);
  assert.equal(source(held, 'swiftShip', flametail)!.value, 3);
  assert.equal(source(held, 'kazimierzShip', silent)!.value, 1);
  assert.equal(source(held, 'raidShip', silent)!.value, 1);
  assert.match(source(held, 'raidShip', near)!.note, /杰克/);
  assert.equal(source(held, 'raidShip', near)!.value, 24);
  assert.equal(source(held, 'kazimierzShip', near)!.value, 12);
  assert.equal(source(removePiece(held, jack), 'kazimierzShip', near)!.value, 24);
  assert.equal(source(editPiece(held, silent, { elite: 1 }), 'raidShip', silent)!.value, 2);
  assert.equal(source(editPiece(held, flametail, { elite: 1 }), 'swiftShip', flametail)!.value, 6);
  for (const id of [silent, flametail, near]) {
    const moved = reservePiece(removePiece(held, id), id);
    assert.ok(Object.values(simulate(moved).sets).every(b => b.rows.every(r => r.source !== id)));
  }
});

test('全部 15 名获得叠层干员在手牌中仅按获得标记触发一次，部署与战斗特质不误触发', () => {
  const recruits = units.filter(u => u.rules[0].some(r => r.event === 'GAIN'));
  assert.equal(recruits.length, 15);
  for (const { charId, name } of recruits) for (const elite of [0, 1] as const) {
    const s = editPiece(reservePiece(blank('stacks'), charId), charId, { elite });
    assert.ok(Object.values(simulate(s).sets).every(b => !b.delta), name);
    const gained = editPiece(s, charId, { gained: true });
    const positive = Object.entries(simulate(gained).sets).filter(([, b]) => b.delta > 0);
    assert.ok(positive.length > 0, name);
    for (const [key, b] of positive) {
      assert.equal(b.rest, b.delta, name);
      assert.equal(project(gained, key).at(-1), b.delta, name);
    }
  }
});

test('叠层盟约按激活、人数和固定顺序排列，切换高亮不换位，冷门盟约仅替换末位', () => {
  const state = sample('stacks'), ranked = rankedBonds(simulate(state));
  assert.deepEqual(ranked, ['skillfulShip', 'arcaneShip', 'preciShip', 'docShip']);
  for (const bond of ranked) {
    assert.deepEqual(rankedBonds(simulate({ ...state, bond })), ranked);
    assert.equal(selectBondSlot(ranked, bond), ranked);
  }
  let slots = ranked;
  for (const id of ['victoriaShip', 'investShip', 'docShip']) {
    slots = selectBondSlot(slots, id);
    assert.deepEqual(slots, [...ranked.slice(0, 3), id]);
    for (const key of slots) assert.equal(selectBondSlot(slots, key), slots);
  }
  const empty = rankedBonds(simulate(blank('stacks')));
  assert.equal(empty.length, 4);
  assert.ok(!empty.includes(aegir));
});

test('阿戈尔外援链式吞噬只继承基础攻击；混合预设助力与封顶', () => {
  let s = place(place(blank('aegir'), deep, 11), 'char_263_skadi', 13);
  assert.equal(simulate(s).marks.length, 0);
  s = place(s, degen, 12, aegir);
  const sim = simulate(s);
  assert.deepEqual([sim.counts.egirShip, sim.counts.kjeragShip], [3, 1]);
  assert.equal(sim.unit(degen)!.rawAtk, 693);
  assert.equal(sim.unit(deep)!.atk, 364 + 495 + 842);
  assert.deepEqual(sim.marks.map(m => [m.from, m.to]), [[deep, degen], [deep, 'char_263_skadi'], [degen, 'char_263_skadi']]);
  assert.equal(biteGrowth(sim), 9);
  assert.equal(removePiece(s, degen).team.length, 2);
  const mixed = sample('aegir', 0);
  assert.equal(simulate(stateAt(mixed, '#01')).sets.egirShip.devour, 10);
  const mix = simulate(mixed).sets.egirShip;
  assert.deepEqual([mix.open, mix.afterBite, mix.end, mix.devour], [58, 65, 118, 7]);
  mixed.base.egirShip = 996;
  assert.equal(simulate(mixed).marks.reduce((n, m) => n + m.add, 0), 1);
  const capped = simulate(mixed).sets.egirShip;
  assert.deepEqual([capped.open, capped.end], [998, 999]);
  assert.equal(simulate(editPiece(sample('aegir', 12, '#02'), 'char_4058_pepe', { bonus: aegir })).sets.egirShip.end, 227);
});

test('深巡 57/58 临界、大环优先、替身与复活名额分离、倒地后标记取消', () => {
  const s = sample('aegir', 1), before = simulate(s).unit(deep)!;
  assert.ok(before.hp <= 0);
  assert.equal(survivalThreshold(before, 57), 58);
  s.base.egirShip = 58;
  assert.ok(Math.abs(simulate(s).unit(deep)!.hp - 12.62) < 0.005);
  assert.equal(simulate(sample('aegir', 10)).unit('char_4231_clemnt')!.hits, 0);
  const six = simulate(sample('aegir', 13));
  assert.equal(six.results.filter(u => u.revived).length, 3);
  const ghost = six.unit(specter)!;
  assert.deepEqual([ghost.substitute, ghost.revived, ghost.hits, ghost.targeted], [true, false, 1, 3]);
  assert.equal(six.marks.filter(m => m.cancelled).length, 9);
  assert.equal(six.unit('char_474_glady')!.revived, true);
  assert.equal(six.unit('char_143_ghost')!.revived, false);
});

test('蓝高台自由部署、交换、锁定和换人后保留异图自定义站位', () => {
  let s = place(blank('stacks', '#01'), degen, 2);
  assert.equal(piece(s, degen).p, 2);
  for (const invalid of [-1, 13, 30, 40, 1.5]) assert.equal(place(s, degen, invalid), s);
  s = place(s, degen, 14);
  assert.equal(fieldAt(s.map, s.phase).tiles[14], 'high');
  assert.equal(piece(s, degen).p, 14);
  s = place(s, qiubai, 2);
  const swapped = place(s, degen, 2);
  assert.equal(piece(swapped, qiubai).p, 14);
  s = editPiece(s, degen, { lock: true });
  assert.equal(place(s, qiubai, 14), s);
  assert.equal(removePiece(s, degen), s);
  assert.equal(piece(editPiece(s, degen, { d: 2 }), degen).d, 1);
  const other = place(stateAt(s, '#02', 1), warfarin, 11);
  const back = stateAt(other, '#01', 0);
  assert.deepEqual([piece(back, degen).p, piece(back, degen).lock], [14, true]);
  assert.equal(back.team.length, 3);
  assert.equal(clearBoard(back).team.length, 0);
  assert.ok(frontPosition(9, 1) < 0);
  assert.ok(frontPosition(10, 3) < 0);
});
