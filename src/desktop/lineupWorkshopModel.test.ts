import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyRuntimeSeasonPatch, buildSeasonCatalog, connectSeasonCatalog, CURRENT_SEASON_ID, getActiveSeasonCatalog, resolveCompSequence, subscribeSeasonCatalog } from '../data/seasonCatalog';
import { META_COMPS, type TileKind } from '../data/strongholdData';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { PACT_OPERATORS } from '../data/pactEncyclopedia';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { ASSIST_OPERATORS } from '../data/assistOperators';
import { baseTalentsFor, modeOperators, operatorAbilities, referenceNames } from '../components/referenceData';
import { DEFAULT_SOURCE_FILTER, filterAndSortEvaluations } from './compFavorites';
import { computeSeatCovenants, covenantThreshold, mapBondIdToCovenant } from './covenantBonds';
import { evaluateCompUnderBans, getRecommendedPaceForRound, rankCompsByBanState } from '../utils/tacticalLogic';
import * as w from './lineupWorkshopModel';
import * as storage from './lineupWorkshopStorage';
import {
  extractWorkshopDragPayload,
  LineupWorkshopView,
  WORKSHOP_EQUIP_MIME,
  WORKSHOP_OP_MIME,
} from './LineupWorkshopView';
import { bindDragScroll, shouldIgnoreDragScrollTarget } from './useDragScroll';
import { TacticalBoard25D } from './TacticalBoard25D';
import { getConfiguredWorkshopMaps, WorkshopMapPreview } from './WorkshopMapPreview';
import {
  buildCompactPaceMilestones,
  buildInfographicFilename,
  computeStageDiffs,
  computeTitleLayout,
  extractInfographicSections,
  extractPrepWarning,
  matchCoreEquipments,
  stripInternalPrefixes,
} from './lineupInfographic';

const catalog = buildSeasonCatalog();
test('legacy and current season IDs retain their sequence', () => {
  for (const id of [undefined, null, '', 'act3autochess', 'v3_1']) assert.equal(resolveCompSequence(id), 'seq0');
  for (const id of [CURRENT_SEASON_ID, 'ACT3AUTOCHESS-V3_1_1', 'demo-SEQ1']) assert.equal(resolveCompSequence(id), 'seq1');
  assert.equal(catalog.seasonId, 'act3autochess-v3_1_1');
});

test('default workshop template can target a sequence and override its title', () => {
  const guide = META_COMPS.find(comp => comp.id === w.DEFAULT_WORKSHOP_TEMPLATE_ID);
  assert.ok(guide);
  const template = w.metaCompGuideToWorkshopLineup(guide, catalog, { targetSeasonId: 'seq0', titleOverride: w.DEFAULT_WORKSHOP_TEMPLATE_TITLE });
  assert.equal(template.title, '默认模板');
  assert.equal(template.seasonId, 'seq0');
  const original = w.metaCompGuideToWorkshopLineup(guide, catalog);
  assert.equal(original.title, guide.title);
  assert.equal(original.seasonId, catalog.seasonId);
});

function contiguous(l: w.WorkshopLineup) {
  const range = l.stages.flatMap(s => {
    assert.ok(s.endRound >= s.startRound);
    return Array.from({length: s.endRound - s.startRound + 1}, (_,i) => s.startRound + i);
  });
  const all = Array.from({length: 15}, (_,i) => i + 1);
  assert.deepEqual(range, all);
  assert.deepEqual(l.rounds.map(r => r.round), all);
}
test('official catalog and Chinese, alias, full pinyin and combined search', () => {
  assert.deepEqual([catalog.operators.length,catalog.equips.length,catalog.strategists.length,catalog.maps.length], [211,70,61,10]);
  assert.equal(catalog.operatorByName.size,211);
  for (const m of catalog.maps) {
    assert.equal(m.isBossArena, true, m.id);
    assert.ok(m.tiles.length === 4 && m.tiles.every(row => row.length === 10), m.id);
    assert.ok(m.midTiles && m.midTiles.length === 4 && m.midTiles.every(row => row.length === 10), m.id);
    assert.equal(m.imageWidth, 910, m.id);
    assert.equal(m.imageHeight, 512, m.id);
    assert.equal(m.boardQuad?.length, 4, m.id);
    for (const imgUrl of [m.imageUrl, m.midImageUrl]) {
      assert.ok(imgUrl?.endsWith('.webp'), `${m.id}: ${imgUrl}`);
      const buf = readFileSync(new URL('../../public' + imgUrl, import.meta.url));
      assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${m.id}: ${imgUrl}`);
      assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${m.id}: ${imgUrl}`);
    }
  }
  const copy = buildSeasonCatalog();
  (copy.maps[0].boardQuad as unknown as [number, number][])[0][0] = 9999;
  assert.notEqual(buildSeasonCatalog().maps[0].boardQuad?.[0]?.[0], 9999);
  assert.equal(catalog.maps.find(m => m.id === 'bf-01')?.boardQuad?.[0]?.[1], 134);
  assert.equal(catalog.maps.find(m => m.id === 'bf-09')?.boardQuad?.[0]?.[1], 190);
  assert.equal(catalog.maps.find(m => m.id === 'bf-11')?.boardQuad?.[0]?.[1], 190);
  assert.equal(catalog.maps.find(m => m.id === 'bf-10')?.boardQuad?.[0]?.[1], 98);
  assert.equal(catalog.maps.find(m => m.id === 'bf-10')?.midBoardQuad?.[0]?.[1], 132);
  assert.equal(catalog.maps.find(m => m.id === 'bf-12')?.boardQuad?.[0]?.[1], 98);
  assert.equal(catalog.maps.find(m => m.id === 'bf-12')?.midBoardQuad?.[0]?.[1], 132);
  assert.ok(catalog.equips.find(e => e.name === '维式重锤')?.recipeText?.includes('维多利亚'));
  assert.ok(catalog.strategists.every(s => !!s.image && Array.isArray(s.relateBonds)));
  for (const [q,op] of [['zy','折桠'],['zheya','折桠'],['lgs','逻各斯'],['LOGOS','逻各斯'],['sr','森蚺'],['ml','砾'],['li','砾'],
    ['ff0','华法琳'],['hfl','华法琳'],['ew','维什戴尔'],['红蒂','浊心斯卡蒂'],['归鲨','归溟幽灵鲨'],
    ['盾猫','涤火杰西卡'],['荒拉','荒芜拉普兰德'],['缪缪','缪尔赛思'],
    ['奶羊','纯烬艾雅法拉'],['塞爹','塞雷娅'],['42','史尔特尔'],['叔叔','玛恩纳'],['罗比','罗比菈塔'],['小羊','艾雅法拉'],['银灰','凛御银灰']]) {
    assert.ok(w.filterCatalogOperators(catalog,{query:q}).some(o => o.name === op),q);
  }
  const zy = {query:'zy',tier:1,coreCovenant:'乌萨斯',subCovenant:'不屈'};
  assert.deepEqual(w.filterCatalogOperators(catalog,zy).map(o => o.name), ['折桠']);
  assert.equal(w.filterCatalogOperators(catalog,{...zy,tier:6}).length,0);
  // 精准搜索口径与盟约/外援组合过滤（与图鉴大一统）
  assert.deepEqual(w.filterCatalogOperators(catalog, { query: 'char_4207_branch' }).map(o => o.name), ['折桠']);
  assert.deepEqual(w.filterCatalogOperators(catalog, { query: '42' }).map(o => o.name), ['史尔特尔']);
  assert.deepEqual(w.filterCatalogOperators(catalog, { query: '2' }), []);
  const guardCovOps = w.filterCatalogOperators(catalog, { query: '协防干员' });
  assert.ok(guardCovOps.length > 0 && guardCovOps.every(o => o.covenants.includes('协防干员')));
  assert.deepEqual(w.filterCatalogOperators(catalog, { query: '自选外援 维神' }).map(o => o.name), ['维什戴尔']);
  const slangComps = rankCompsByBanState(META_COMPS, { bannedCovenants: [], bannedOperators: [] });
  for (const [q, expectedOp] of [['ew', '维什戴尔'], ['ff0', '华法琳'], ['42', '史尔特尔'], ['m3', '凯尔希']] as const) {
    const matched = filterAndSortEvaluations(slangComps, {
      sequence: 'all',
      difficulty: '全部',
      sourceFilter: DEFAULT_SOURCE_FILTER,
      sortMode: 'likes',
      searchQuery: q,
      favoriteIds: new Set(),
    });
    if (slangComps.some(ev =>
      ev.comp.coverOps?.includes(expectedOp)
      || ev.comp.phases.some(p => p.fieldOperators.some(o => o.name === expectedOp) || p.benchOperators.some(o => o.name === expectedOp))
    )) {
      assert.ok(matched.length > 0, `filterAndSortEvaluations slang query ${q} should match comps containing ${expectedOp}`);
    }
  }
  assert.deepEqual(catalog.operatorByName.get('折桠')?.skillNames,['绝境抵抗','生存决心']);
  assert.equal(catalog.operatorByName.get('温蒂')?.elevation,'both');
});

test('all ten official battlefields match golden 10x4 tile coordinates and legacy map id aliases', () => {
  assert.equal(catalog.maps.length, 10);
  const byId = new Map(catalog.maps.map(m => [m.id, m]));

  const bf01 = byId.get('bf-01')!;
  assert.equal(bf01.tiles[3][0], 'blueGate');
  for (const [x, y] of [[3, 1], [3, 2], [4, 2]]) assert.equal(bf01.tiles[y][x], 'box');
  for (const [x, y] of [[1, 0], [1, 1], [1, 2], [4, 1], [5, 1], [5, 2]]) assert.equal(bf01.tiles[y][x], 'high');
  for (const y of [0, 1, 2, 3]) assert.equal(bf01.tiles[y][2], 'ground');
  for (const [x, y] of [[0, 0], [8, 0]]) assert.equal(bf01.tiles[y][x], 'hole');

  const bf02 = byId.get('bf-02')!;
  const bf02Features = Object.values(bf02.tileFeatures ?? {});
  assert.ok(!bf02Features.some(f => f.kind === 'crate' || f.kind === 'platform'));
  for (const [x, y] of [[2, 1], [3, 1], [2, 2], [3, 2]]) assert.equal(bf02.tiles[y][x], 'high');

  const bf03 = byId.get('bf-03')!;
  for (const [x, y] of [[1, 2], [2, 2], [5, 1], [6, 1]]) {
    assert.equal(bf03.tiles[y][x], 'high');
    assert.equal(bf03.tileFeatures?.[`${x},${y}`]?.kind, 'platform');
  }
  assert.equal(bf03.tiles[1][3], 'box');
  assert.equal(bf03.tileFeatures?.['3,1']?.kind, 'crate');

  const bf04 = byId.get('bf-04')!;
  assert.ok(Object.values(bf04.tileFeatures ?? {}).some(f => f.kind === 'infection'));
  assert.ok(Object.values(bf04.tileFeatures ?? {}).some(f => f.kind === 'crate'));

  const bf05 = byId.get('bf-05')!;
  const countHigh = (tiles: TileKind[][]) => tiles.flat().filter(t => t === 'high').length;
  assert.equal(countHigh(bf05.tiles), 7);
  assert.equal(countHigh(bf05.midTiles!), 4);

  for (const [id, kind] of [['bf-06', 'mire'], ['bf-09', 'duel'], ['bf-12', 'speedup']] as const) {
    const map = byId.get(id)!;
    assert.ok(map.tiles.flat().some(t => t === 'special'), id);
    assert.ok(Object.values(map.tileFeatures ?? {}).some(f => f.kind === kind), id);
  }

  for (const [legacy, target] of [
    ['desert-1', 'bf-01'],
    ['leithanien', 'bf-10'],
    ['kjerag', 'bf-11'],
    ['victoria-1', 'bf-12'],
  ]) {
    assert.equal(w.resolveCatalogMap(catalog, legacy)?.id, target, legacy);
  }
});

test('assist pool has unique IDs, offline portraits, searchable names and composable filters', () => {
  const all = w.filterCatalogOperators(catalog);
  const shop = w.filterCatalogOperators(catalog, {pool: 'shop'});
  const assists = w.filterCatalogOperators(catalog, {pool: 'assist'});
  assert.deepEqual(catalog.operators.slice(0, 144).map(op => op.name), PACT_OPERATORS.map(op => op.name));
  assert.equal(shop.length, 144);
  assert.equal(assists.length, 67);
  assert.deepEqual(all, [...shop, ...assists]);
  for (const pool of [shop, assists]) assert.ok(pool.every((op, i) => !i || op.tier >= pool[i - 1].tier));
  assert.equal(new Set(catalog.operators.map(op => op.charId)).size, 211);
  for (const op of assists) {
    assert.equal(op.isAssist, true);
    assert.match(op.charId, /^char_\d+_[a-z0-9]+$/);
    assert.equal(catalog.charIdToOperator[op.charId], op.name);
    assert.equal(op.defaultSkill, 3);
    assert.equal(op.price, op.tier);
    assert.ok([5, 6].includes(op.tier));
    assert.match(op.searchKeys.split(' ')[2], /^[a-z]+$/, op.name);
    const [portrait] = resolveOperatorAvatars(op.name);
    assert.equal(portrait.cleanName, op.name);
    assert.equal(portrait.canonicalTier, op.tierRoman);
    const file = new URL('../../public' + portrait.avatarUrl, import.meta.url);
    assert.equal(readFileSync(file).subarray(0, 8).toString('hex'), '89504e470d0a1a0a', op.name);
  }
  const names = (query: string) => w.filterCatalogOperators(catalog, {query}).map(op => op.name);
  assert.deepEqual(names('陈').slice(0, 3), ['陈', '赤刃明霄陈', '假日威龙陈']);
  assert.deepEqual(names('银灰').slice(0, 2), ['银灰', '凛御银灰']);
  for (const [query, name] of [
    ['火陈','赤刃明霄陈'], ['水陈','假日威龙陈'], ['ew','维什戴尔'], ['凯尔希','凯尔希'],
    ['伊内丝','伊内丝'], ['风笛','风笛'], ['异德','缄默德克萨斯'], ['夜刀','麒麟R夜刀'],
    ['苇草','焰影苇草'], ['塑心','塑心'], ['大祥老师','丰川祥子'], ['结城理','结城理'],
    ['小火龙','伊芙利特'], ['chirenmingxiaochen','赤刃明霄陈'], ['chongyue','重岳'], ['kexsht','凯尔希·思衡托'],
  ]) assert.equal(names(query)[0], name, query);
  for (const [name, tier, queries] of [
    ['诗怀雅', 'III', ['大小姐', 'shy', 'shihuaiya']], ['截云', 'II', ['jy', 'jieyun']],
    ['镜匠', 'I', ['jj', 'jingjiang']], ['莫菲丝', 'V', ['mfs', 'mofeisi']],
  ] as const) {
    for (const query of queries) assert.ok(names(query).includes(name), query);
    const [portrait] = resolveOperatorAvatars(name);
    assert.equal(portrait.canonicalTier, tier);
    assert.equal(catalog.operatorByName.get(name)?.tierRoman, tier);
    assert.match(renderToStaticMarkup(createElement(OperatorAvatar, {name})), new RegExp('>' + tier + '</span>'));
    assert.equal(readFileSync(new URL('../../public' + portrait.avatarUrl, import.meta.url)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  }
  const yan = w.filterCatalogOperators(catalog, {pool: 'assist', coreCovenant: '炎'});
  for (const name of ['赤刃明霄陈', '陈', '重岳']) assert.ok(yan.some(op => op.name === name));
  assert.ok(yan.every(op => op.isAssist && op.covenants.includes('炎')));
  assert.deepEqual(w.filterCatalogOperators(catalog, {pool: 'assist', subCovenant: '协防干员', query: 'ew'}).map(op => op.name), ['维什戴尔']);
  for (const tier of [5, 6]) {
    const filtered = w.filterCatalogOperators(catalog, {tier});
    assert.ok(filtered.some(op => op.isAssist) && filtered.some(op => !op.isAssist));
  }
});

test('every assist has offline traits, base talents and three catalog skills with levels 4 and 7', () => {
  assert.equal(ASSIST_OPERATORS.length, 67);
  for (const [name] of ASSIST_OPERATORS) {
    const ability = operatorAbilities[name];
    assert.ok(ability, name);
    assert.deepEqual(referenceNames(name), [name]);
    assert.ok(ability.trait.length && ability.talents.length && baseTalentsFor(name).length, name);
    const names = ability.skills.map(s => s.name);
    assert.equal(names.length, 3, name);
    assert.equal(new Set(names).size, 3, name);
    assert.deepEqual(catalog.operatorByName.get(name)?.skillNames, names, name);
    for (const skill of ability.skills) for (const level of ['4', '7']) {
      assert.ok(skill.levels.some(([l, desc]) => l === level && desc.trim()), `${name} ${skill.name} ${level}`);
    }
  }
});

test('the original 146 ability records survive the assist import intact', () => {
  assert.equal(Object.keys(modeOperators).length, 144);
  assert.equal(Object.keys(operatorAbilities).length, 213);
  const existingAssists = ['赤刃明霄陈', '假日威龙陈', '维什戴尔'];
  const added = new Set(ASSIST_OPERATORS.map(([name]) => name).filter(name => !existingAssists.includes(name)));
  for (const name of ['诗怀雅', '截云', '镜匠']) added.add(name);
  const priorAssists = Object.fromEntries(Object.entries(operatorAbilities).filter(([name]) =>
    added.has(name) && !['诗怀雅', '截云', '镜匠', '莫菲丝'].includes(name)));
  assert.equal(Object.keys(priorAssists).length, 63);
  assert.equal(createHash('sha256').update(JSON.stringify(priorAssists)).digest('hex'),
    '81956d3ad6e35bd7e14b887227ba8be9891c8049804429ff114a623f3a2405e9');
  const originals = Object.fromEntries(Object.entries(operatorAbilities).filter(([name]) => !added.has(name)));
  assert.equal(Object.keys(originals).length, 146);
  assert.equal(createHash('sha256').update(JSON.stringify(originals)).digest('hex'),
    '9c9df40cc23e1eeaddb5cce86a8c065bce46ffdee4c393ea5d272c36d9e8029b');
});

test('tier V and VI list all assists after shop units and export the selected deployment tier', () => {
  const lineup = w.createDefaultWorkshopLineup(catalog);
  const stage = lineup.stages[0].id;
  for (const [tier, native, other] of [[5, '赤刃明霄陈', '维什戴尔'], [6, '维什戴尔', '赤刃明霄陈']] as const) {
    const filtered = w.filterCatalogOperators(catalog, {tier});
    const firstAssist = filtered.findIndex(op => op.isAssist);
    assert.ok(firstAssist > 0);
    assert.ok(filtered.slice(0, firstAssist).every(op => op.tier === tier));
    assert.ok(filtered.slice(firstAssist).every(op => op.isAssist));
    assert.equal(filtered.length - firstAssist, 67);
    const names = filtered.map(op => op.name);
    assert.ok(names.indexOf(native) >= firstAssist && names.indexOf(other) > names.indexOf(native));
    const selected = w.addUnitToStage(lineup, stage, other, catalog, tier).lineup;
    assert.equal(selected.stages[0].units[0].tier, tier);
    assert.equal(w.workshopLineupToMetaCompGuide(selected, catalog).phases[0].fieldOperators[0].tier, tier === 5 ? 'V' : 'VI');
    assert.equal(w.addUnitToStage(lineup, stage, native, catalog).lineup.stages[0].units[0].tier, tier);
  }
  assert.ok(!w.filterCatalogOperators(catalog, {tier: 4}).some(op => op.isAssist));
});

test('computeAllStagesAlliances deduplicates operators across stages and gates transfer bonds by 变形同构体', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const [s1, s2] = lineup.stages;
  lineup = w.addUnitToStage(lineup, s1.id, '折桠', catalog).lineup;
  lineup = w.addUnitToStage(lineup, s1.id, '幽灵鲨', catalog).lineup;
  lineup = w.addUnitToStage(lineup, s2.id, '折桠', catalog).lineup;
  lineup = w.addUnitToStage(lineup, s2.id, '砾', catalog).lineup;
  lineup = w.addUnitToStage(lineup, s2.id, '玛恩纳', catalog).lineup;
  // Stage 1 仅装维式重锤（未装变形同构体）：不计维多利亚
  lineup = w.toggleEquipOnUnit(lineup, s1.id, '折桠', '维式重锤', catalog);
  let merged = Object.fromEntries(w.computeAllStagesAlliances(lineup, catalog).map(a => [a.name, a.count]));
  assert.equal(merged['乌萨斯'], 1);
  assert.equal(merged['卡西米尔'], 2);
  assert.equal(merged['不屈'], 3);
  assert.equal(merged['维多利亚'], undefined);

  // 同干员补装变形同构体后，立刻计入 1 维多利亚；即使多阶段也有折桠，乌萨斯仍保持去重后 1
  lineup = w.toggleEquipOnUnit(lineup, s1.id, '折桠', w.SHAPESHIFTER_EQUIP_NAME, catalog);
  merged = Object.fromEntries(w.computeAllStagesAlliances(lineup, catalog).map(a => [a.name, a.count]));
  assert.equal(merged['维多利亚'], 1);
  assert.equal(merged['乌萨斯'], 1);
});

test('assist stage members contribute covenants, retain default skills and display badges in both pickers', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const stage = lineup.stages[2].id;
  for (const name of ['char_1050_chen3', '重岳', '维什戴尔', '风笛']) {
    lineup = w.addUnitToStage(lineup, stage, name, catalog).lineup;
  }
  assert.deepEqual(Object.fromEntries(lineup.alliances.map(a => [a.name, a.count])), {炎: 2, 协防干员: 1, 维多利亚: 1});
  assert.equal(w.workshopLineupToMetaCompGuide(lineup, catalog).phases[2].covenantTarget, '');
  const activatedYan = w.addUnitToStage(lineup, stage, '年', catalog).lineup;
  assert.match(w.workshopLineupToMetaCompGuide(activatedYan, catalog).phases[2].covenantTarget, /3炎/);
  assert.ok(!w.validateWorkshopLineup(lineup).issues.some(issue => issue.field === 'units'));
  assert.match(w.checkPlacementElevationWarning('赤刃明霄陈', 'high', catalog)!, /地面/);
  assert.match(w.checkPlacementElevationWarning('维什戴尔', 'ground', catalog)!, /高台/);
  assert.equal(w.checkPlacementElevationWarning('艾拉', 'high', catalog), null);
  assert.equal(w.checkPlacementElevationWarning('艾拉', 'ground', catalog), null);
  const html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true, defaultLineup: lineup, defaultSelectedUnitOpId: '赤刃明霄陈', defaultDialog: 'operatorPicker',
  }));
  const initialCards = html.match(/<button\b[^>]*class="w-pool-card is-operator[^>]*>[\s\S]*?<\/button>/g) ?? [];
  for (const modal of [false, true]) {
    assert.equal(initialCards.filter(card => card.includes('is-modal-card') === modal).length, 48);
  }
  const assistHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true, defaultLineup: lineup, defaultSelectedUnitOpId: '赤刃明霄陈', defaultDialog: 'operatorPicker', defaultOpTierFilter: 'assist',
  }));
  const assistCards = assistHtml.match(/<button\b[^>]*class="w-pool-card is-operator[^>]*>[\s\S]*?<\/button>/g) ?? [];
  for (const modal of [false, true]) {
    assert.equal(assistCards.filter(card => card.includes('is-modal-card') === modal && card.includes('w-assist-badge')).length, 48);
  }
  assert.match(assistHtml, /加载更多干员（已显示 48 \/ 67）/);
  assert.match(html, /class="w-unit-scrim"[^>]*><\/span><span class="w-assist-badge">外援<\/span>/);
  assert.match(html, /官方默认：3技能 · 赤霄·天喟/);
  assert.match(html, /共 211 名可选（含 67 名外援）/);
  assert.equal((html.match(/aria-pressed="false">外援<\/button>/g) ?? []).length, 2);
});

test('L1 overlay, retirement, defensive copies, reset and static-first telemetry fallback', t => {
  t.after(() => applyRuntimeSeasonPatch(null));
  const patch = {seasonId:'s2',seasonLabel:'第二季',operators:{新人:{charId:'op-new',covenants:['新约'],tier:5},折桠:{tier:2}},
    retiredOperators:['砾'], bondIdToCovenant:{fresh:'新约',yanShip:'其他'},charIdToOperator:{alternate:'新人'},
    covenantThresholds:{新约:4,炎:7}, equips:[{...catalog.equips[0],price:77}], strategists:[{...catalog.strategists[0],effect:'新版'}]};
  let calls = 0;
  const off = subscribeSeasonCatalog(() => calls++);
  t.after(off);
  const c = applyRuntimeSeasonPatch({seasonPatch:patch});
  assert.equal(getActiveSeasonCatalog(),c);
  assert.equal(c.seasonId,'s2');
  assert.equal(c.seasonLabel,'第二季');
  assert.equal(c.equips.length,70);
  assert.equal(c.equips[0].price,77);
  assert.equal(c.strategists[0].effect,'新版');
  assert.equal(c.operatorByName.get('折桠')?.tierRoman,'II');
  assert.equal(catalog.operatorByName.get('折桠')?.tier,1);
  assert.ok(!w.filterCatalogOperators(c,{}).some(o => o.name === '砾'));
  assert.ok(c.operatorByName.get('砾')?.retired);
  patch.operators.新人.covenants.push('不共享');
  assert.deepEqual(c.operatorByName.get('新人')?.covenants,['新约']);
  assert.equal(mapBondIdToCovenant('fresh'),'新约');
  assert.equal(mapBondIdToCovenant('新约'),'新约');
  assert.equal(mapBondIdToCovenant('yanShip'),'炎');
  assert.equal(covenantThreshold('炎'),3);
  assert.equal(covenantThreshold('新约'),4);
  const seat = {seat:1,round:1,shopLevel:1,skillId:'',strategist:'',pieceCount:1,deployedCount:1,bench:[],equips:[],shopGoods:[],squad:[],
    deployed:[{instId:1,chessId:'',charId:'alternate',name:'',tier:1,isGolden:false}]};
  assert.deepEqual(computeSeatCovenants(seat).map(b => [b.name,b.threshold]),[['新约',4]]);
  assert.equal(applyRuntimeSeasonPatch({seasonPatch:{operators:{broken:{covenants:42}}}}),c);
  assert.equal(applyRuntimeSeasonPatch({seasonPatch:{operators:{broken:{isAssist:'true'}}}}),c);
  off();
  applyRuntimeSeasonPatch(null);
  assert.equal(calls,1);
  assert.equal(mapBondIdToCovenant('fresh'),'');
  assert.equal(getActiveSeasonCatalog().operators.length,211);
});
test('an older startup snapshot cannot undo a newer live season notification', async t => {
  t.after(() => applyRuntimeSeasonPatch(null));
  type Snapshot = {activeData: Record<string, unknown>};
  let emit!: (snapshot: Snapshot) => void;
  let ready!: (snapshot: Snapshot) => void;
  let calls = 0;
  const off = subscribeSeasonCatalog(() => calls++);
  const disconnect = connectSeasonCatalog({onState(cb) { emit=cb; return off; }, getState:() => new Promise(resolve => { ready=resolve; })});
  const state = {activeData:{seasonPatch:{seasonId:'new'}}};
  emit(state); emit(structuredClone(state)); ready({activeData:{}});
  await Promise.resolve();
  assert.equal(getActiveSeasonCatalog().seasonId,'new');
  assert.equal(calls,1);
  disconnect();
});

test('continuous boundaries, deep split inheritance, merge and manual round reset', () => {
  let l = w.createDefaultWorkshopLineup();
  assert.deepEqual(l.stages.map(s => [s.name,s.recommendedLevel]),[['1·1-2回合',1],['2·3-8回合',3],['3·9-15回合',5]]);
  const id = l.stages[1].id;
  l = w.addUnitToStage(l,id,'折桠').lineup;
  l = w.updateStageUnit(l,id,'折桠',{isCore:true,skill:3,equips:['炎国短刀'],note:'保留'});
  l = w.updateStageMeta(l,id,{stageNote:'首行\n提示',gearNote:'转职',recommendedLevel:4});
  assert.equal(l.rounds[2].instruction,'首行');
  l = w.updateWorkshopRound(l,4,{level:2,instruction:'手动'});
  const split = w.addWorkshopStage(l,id);
  contiguous(split);
  assert.deepEqual(split.stages[1].units,split.stages[2].units);
  assert.notEqual(split.stages[1].units[0].equips,split.stages[2].units[0].equips);
  assert.equal(split.stages[2].recommendedLevel,4);
  const edited = w.updateStageMeta(split,id,{startRound:-8,endRound:90});
  contiguous(edited);
  assert.deepEqual(edited.rounds[3],{round:4,level:2,instruction:'手动',isManual:true});
  assert.deepEqual(w.resetWorkshopRoundToDerived(edited,4).rounds[3],{round:4,level:4,instruction:'首行',isManual:false});
  for (const s of split.stages) {
    contiguous(w.removeWorkshopStage(split,s.id));
    for (const n of [-10,1,4,15,99]) {
      contiguous(w.updateStageMeta(split,s.id,{startRound:n}));
      contiguous(w.updateStageMeta(split,s.id,{endRound:n}));
    }
  }
  let expanded = split;
  for (let i=0;i<16;i++) expanded = w.addWorkshopStage(expanded);
  contiguous(expanded);
  assert.equal(expanded.stages.length,15);
  while (expanded.stages.length>1) expanded = w.removeWorkshopStage(expanded,expanded.stages[0].id);
  contiguous(w.removeWorkshopStage(expanded,expanded.stages[0].id));
});

test('units, prep-only covenants, transfer gear and explicit requirements survive edits', () => {
  const c = buildSeasonCatalog({operators:{甲:{covenants:['炎','远见'],defaultSkill:3},乙:{covenants:['炎']},丙:{covenants:['炎']},丁:{covenants:['投资人','精准','奇迹']}}});
  let l = w.createDefaultWorkshopLineup(c);
  const id = l.stages[0].id;
  for (const op of ['甲','乙','丙']) l=w.addUnitToStage(l,id,op,c).lineup;
  assert.ok(w.addUnitToStage(l,id,'甲',c).duplicate);
  assert.equal(l.stages[0].units[0].skill,0);
  l = w.toggleAllianceRequired(l,'炎');
  l = w.toggleEquipOnUnit(l,id,'甲','炎国短刀',c);
  l = w.toggleEquipOnUnit(l,id,'乙','精准狙击镜',c);
  assert.ok(!l.alliances.some(a=>a.name==='精准'));
  l = w.toggleEquipOnUnit(l,id,'乙',w.SHAPESHIFTER_EQUIP_NAME,c);
  l = w.togglePrepZoneUnit(l,'甲',id,c);
  l = w.togglePrepZoneUnit(l,'丁',id,c);
  assert.deepEqual(Object.fromEntries(l.alliances.map(a => [a.name,a.count])),{炎:3,远见:1,精准:1,投资人:1,奇迹:1});
  assert.equal(l.alliances.find(a => a.name==='炎')?.required,false);
  l = w.toggleEquipOnUnit(l,id,'乙',w.SHAPESHIFTER_EQUIP_NAME,c);
  assert.ok(!l.alliances.some(a=>a.name==='精准'));
  l = w.copyUnitToNextStage(l,id,'乙',c);
  l = w.copyUnitToNextStage(l,id,'乙',c);
  assert.equal(l.stages[1].units.length,1);
  l = w.removeStageUnit(l,id,'乙',c);
  assert.deepEqual(w.getDeployablePool(l,c),['乙','甲','丙','丁']);
  assert.equal(w.togglePrepZoneUnit(l,'丁',id,c).prepZone.includes('丁'),false);
});

test('placement accepts an initial direction and preserves or overrides it on move', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  lineup = w.addUnitToStage(lineup, lineup.stages[0].id, '砾', catalog).lineup;
  const mapId = 'bf-01';
  const formationId = lineup.mapPositions[mapId][0].formationId;
  for (const [y, dir, expected] of [[0, 'left', 'left'], [1, undefined, 'left'], [2, 'up', 'up']] as const) {
    lineup = w.placeUnitOnMap(lineup, mapId, formationId, '砾', 2, y, catalog, dir);
    assert.deepEqual(lineup.mapPositions[mapId][0].placements, [{opId: '砾', x: 2, y, dir: expected, order: 1}]);
  }
});

test('directly setting four directions affects only the selected placement and ignores missing targets', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const mapId = 'bf-01';
  const formationId = lineup.mapPositions[mapId][0].formationId;
  for (const [y, opId] of ['砾', '灰喉'].entries()) {
    lineup = w.addUnitToStage(lineup, lineup.stages[0].id, opId, catalog).lineup;
    lineup = w.placeUnitOnMap(lineup, mapId, formationId, opId, 2, y, catalog);
  }
  const original = structuredClone(lineup);
  for (const dir of ['left', 'right', 'up', 'down'] as const) {
    const updated = w.setUnitDirectionOnMap(lineup, mapId, formationId, '砾', dir);
    assert.deepEqual(updated.mapPositions[mapId][0].placements, [
      {opId: '砾', x: 2, y: 0, dir, order: 1},
      {opId: '灰喉', x: 2, y: 1, dir: 'right', order: 2},
    ]);
  }
  for (const [map, formation, unit] of [[mapId, formationId, '缺席'], [mapId, 'missing', '砾'], ['missing', formationId, '砾']]) {
    const unchanged = w.setUnitDirectionOnMap(lineup, map, formation, unit, 'down');
    assert.notStrictEqual(unchanged, lineup);
    assert.deepEqual(unchanged, original);
  }
  assert.deepEqual(lineup, original);
});

test('10×4 placement, rotation, replacement, Aegir swap, map copy and limit', () => {
  let l = w.createDefaultWorkshopLineup();
  const stage = l.stages[2].id;
  for (const op of ['安哲拉','砾','灰喉']) l = w.addUnitToStage(l,stage,op).lineup;
  assert.ok(w.hasAegirUnits(l));
  const [source,target] = catalog.maps;
  const id = l.mapPositions[source.id][0].formationId;
  const all = source.tiles.flatMap((row,y)=>row.map((tile,x)=>({x,y,tile}))).filter(t=>w.isTileDeployable(t.tile));
  const valid = all.find(t=>w.isTileDeployable(target.tiles[t.y][t.x]))!;
  const invalid = all.find(t=>!w.isTileDeployable(target.tiles[t.y][t.x]))!;
  const third = all.find(t=>t!==valid && t!==invalid)!;
  const put = (op:string,p:{x:number;y:number}) => {l=w.placeUnitOnMap(l,source.id,id,op,p.x,p.y);};
  const placements = () => l.mapPositions[source.id][0].placements;
  put('安哲拉',valid); put('砾',invalid); put('灰喉',third);
  l=w.rotateUnitOnMap(l,source.id,id,'砾');
  put('砾',third);
  assert.deepEqual(placements().map(p=>[p.opId,p.order,p.dir]),[['安哲拉',1,'right'],['砾',2,'down']]);
  put('砾',invalid); put('灰喉',{x:10,y:6});
  assert.equal(placements().length,2);
  l=w.updateMapFormationMeta(l,source.id,id,{name:'原型',condition:'决战'});
  const swap=w.createAegirSwapFormation(l,source.id);
  assert.equal(swap.mapPositions[source.id][1].name,'换位阵型');
  assert.equal(swap.mapPositions[source.id][1].placements[0].x,invalid.x);
  const copy=w.copyFormationToMap(l,source.id,id,target.id);
  assert.deepEqual(copy.skippedOps,['砾']);
  assert.equal(copy.lineup.mapPositions[target.id][1].condition,'决战');
  assert.equal(copy.lineup.mapPositions[target.id][1].placements.length,1);
  const corruptCoordinates=structuredClone(l);
  corruptCoordinates.mapPositions[source.id][0].placements[1].x=10;
  assert.deepEqual(w.copyFormationToMap(corruptCoordinates,source.id,id,target.id).skippedOps,['砾']);
  const full=w.addMapFormation(copy.lineup,target.id);
  assert.equal(w.copyFormationToMap(full,source.id,id,target.id).formationId,null);
  assert.equal(w.addMapFormation(full,target.id).mapPositions[target.id].length,3);
  assert.equal(w.removeMapFormation(full,target.id,copy.formationId!).mapPositions[target.id].length,2);
  l=w.removeUnitFromMap(l,source.id,id,'安哲拉');
  assert.equal(placements()[0].order,1);
  for(const tile of ['hole','box','blueGate','redGate'] as TileKind[]) assert.equal(w.isTileDeployable(tile),false);
  assert.equal(w.isTileDeployable('special'),true);
  assert.match(w.checkPlacementElevationWarning('砾','high')!,/地面/);
  assert.match(w.checkPlacementElevationWarning('灰喉','ground')!,/高台/);
  assert.equal(w.checkPlacementElevationWarning('温蒂','high'),null);
});

test('official and community guides replicate into contiguous, editable, serializable rounds', () => {
  for(const comp of META_COMPS) {
    const l=w.metaCompGuideToWorkshopLineup(comp);
    contiguous(l);
    assert.equal(l.stages.length,comp.phases.length);
    assert.equal(l.summary.gear,comp.equipmentTips.join('\n'));
    assert.ok(storage.parseImportedWorkshopLineupJson(storage.exportWorkshopLineupJson(l)));
    for(const r of l.rounds) {
      const official=getRecommendedPaceForRound(comp,r.round);
      assert.equal(r.instruction,official.currentAction,comp.id);
      assert.equal(r.level,official.recommendedTier,comp.id);
    }
  }
});
test('guide projection drives real ban scoring and round tracker; validation anchors identify missing content', () => {
  let l=w.createDefaultWorkshopLineup();
  assert.deepEqual(w.validateWorkshopLineup(l).issues.map(i=>i.field),['title','units']);
  assert.equal(w.validateWorkshopLineup({...l,stages:[]}).issues[1].field,'stages');
  assert.deepEqual(w.validateWorkshopLineup({...l,title:'A'}).issues.map(i=>i.field),['title','units']);
  const id=l.stages[0].id;
  l={...l,title:'测试阵容'};
  for(const op of ['折桠','砾','灰喉']) l=w.addUnitToStage(l,id,op).lineup;
  assert.equal(w.validateWorkshopLineup(l).valid,true);
  assert.ok(w.workshopLineupToMetaCompGuide(l).phases.length>=1);
  l=w.updateStageMeta(l,id,{stageNote:'拿对子\n留钱',gearNote:'有锤先拿'});
  l=w.updateStageUnit(l,id,'砾',{isCore:true,skill:2,note:'关键',equips:['维式重锤']});
  l=w.updateStageUnit(l,id,'折桠',{equips:['精准狙击镜','炎国短刀'],note:'留在场上'});
  l=w.updateStageUnit(l,id,'灰喉',{note:'优先升精锐'});
  l={...l,alliances:[{name:'炎',count:3,required:true},{name:'远见',count:2,required:false}]};
  assert.equal(w.validateWorkshopLineup(l).valid,true);
  const comp=w.workshopLineupToMetaCompGuide(l);
  assert.deepEqual(comp.phases[0].fieldOperators.map(f=>f.note),[
    '精准狙击镜、炎国短刀\n留在场上','2技能 · 维式重锤\n关键','优先升精锐',
  ]);
  const score=(bannedCovenants:string[],bannedOperators:string[]=[])=>evaluateCompUnderBans(comp,{bannedCovenants,bannedOperators}).score;
  assert.equal(score(['炎']),45); assert.equal(score(['远见']),100); assert.equal(score([],['砾']),45);
  assert.equal(score(['卡西米尔']),45);
  assert.equal(score(['不屈']),100);
  const nonStrict=w.workshopLineupToMetaCompGuide({...l,banPolicy:{strictCoreOnly:false,criticalOperators:['砾'],coreCovenants:['炎']}});
  assert.equal(evaluateCompUnderBans(nonStrict,{bannedCovenants:['远见'],bannedOperators:[]}).score,90);
  assert.ok(comp.equipmentTips.some(s=>s.includes('维式重锤')));
  const replica=w.metaCompGuideToWorkshopLineup(comp);
  assert.deepEqual(replica.alliances,l.alliances);
  assert.deepEqual(replica.stages[0].units,l.stages[0].units);
  assert.equal(replica.stages[0].gearNote,l.stages[0].gearNote);
  comp.phases[0].fieldOperators[0].note='后期切3技能';
  assert.equal(w.metaCompGuideToWorkshopLineup(comp).stages[0].units[0].skill,3);
  assert.equal(getRecommendedPaceForRound(comp,2).currentAction,'拿对子');
});
test('draft and saved library handle round trips, duplicate ids, corruption and unavailable storage', () => {
  const memory = new Map<string,string>();
  const store={getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{memory.set(k,v);},removeItem:(k:string)=>{memory.delete(k);}};
  let l=w.createDefaultWorkshopLineup();
  const stageId=l.stages[0].id;
  for (const [op, skill] of [['折桠',0],['砾',1],['灰喉',2],['逻各斯',3]] as const) {
    l=w.addUnitToStage(l,stageId,op).lineup;
    l=w.updateStageUnit(l,stageId,op,{skill});
  }
  assert.deepEqual(l.stages[0].units.map(u=>u.skill),[0,1,2,3]);
  assert.equal(storage.saveWorkshopDraft(l,store),true);
  const draft=storage.loadWorkshopDraft(store)!;
  assert.deepEqual(draft.lineup,l);
  assert.ok(Number.isFinite(Date.parse(draft.savedAt)));
  assert.equal(storage.clearWorkshopDraft(store),true);
  assert.equal(storage.loadWorkshopDraft(store),null);
  assert.equal(storage.upsertSavedWorkshopLineup(l,store),true);
  assert.ok(storage.upsertSavedWorkshopLineup({...l,title:'修改'},store));
  assert.deepEqual(storage.loadSavedWorkshopLineups(store).map(i=>i.title),['修改']);
  assert.ok(storage.deleteSavedWorkshopLineup(l.id,store));
  assert.deepEqual(storage.loadSavedWorkshopLineups(store),[]);
  assert.deepEqual(storage.parseImportedWorkshopLineupJson(storage.exportWorkshopLineupJson(l)),l);
  assert.throws(()=>storage.parseImportedWorkshopLineupJson('{'),/JSON 格式错误/);
  for(const bad of [{...l,schemaVersion:2},{...l,rounds:[]},{...l,stages:[l.stages[1]]},{...l,mapPositions:{test:[{formationId:'f',placements:[null]}]}}]) {
    assert.throws(()=>storage.parseImportedWorkshopLineupJson(JSON.stringify(bad)),/字段无效/);
  }
  const savedKey=[...memory.keys()][0];
  memory.set(savedKey,'broken');
  assert.equal(storage.upsertSavedWorkshopLineup(l,store),false);
  assert.equal(memory.get(savedKey),'broken');
  const failing={...store,setItem(){throw Error('quota');}};
  assert.equal(storage.saveWorkshopDraft(l,failing),false);
  assert.equal(storage.loadWorkshopDraft(),null);
});

test('LineupWorkshopView and WorkshopMapPreview SSR smoke test renders stages, round timeline and operator pool', () => {
  const html = renderToStaticMarkup(createElement(LineupWorkshopView, { visible: true }));
  assert.match(html, /data-testid="lineup-workshop"/);
  assert.match(html, /1·1-2回合/);
  assert.match(html, /3·9-15回合/);
  assert.match(html, /全回合轴 \(R1–R15\)/);
  assert.match(html, /R15/);
  assert.match(html, /推导/);
  assert.match(html, /干员库 \(211\)/);
  assert.match(html, /装备库 \(70\)/);
  assert.match(html, /折桠/);

  let l = w.createDefaultWorkshopLineup();
  const stageId = l.stages[2].id;
  l = w.addUnitToStage(l, stageId, '砾').lineup;
  const firstMap = catalog.maps[0];
  const deployable = firstMap.tiles.flatMap((row, y) => row.map((tile, x) => ({ x, y, tile }))).find(t => w.isTileDeployable(t.tile))!;
  l = w.placeUnitOnMap(l, firstMap.id, l.mapPositions[firstMap.id][0].formationId, '砾', deployable.x, deployable.y);
  const previewHtml = renderToStaticMarkup(createElement(WorkshopMapPreview, { mapPositions: l.mapPositions, catalog }));
  assert.match(previewHtml, /w-realmap-stage/);
  assert.match(previewHtml, /w-realmap-img/);
  assert.match(previewHtml, /w-realmap-svg/);
  assert.match(previewHtml, /砾/);
});

test('LineupWorkshopView stage meta editor renders all 1本–6本 buttons, round selects, and Plan A cards', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const finalStageId = lineup.stages[2].id;
  lineup = w.updateStageMeta(lineup, finalStageId, { recommendedLevel: 6 });
  lineup = w.addUnitToStage(lineup, finalStageId, '纯烬艾雅法拉', catalog).lineup;
  lineup = w.updateStageUnit(lineup, finalStageId, '纯烬艾雅法拉', {
    isCore: true,
    skill: 2,
    equips: ['精准狙击镜'],
    note: '优先拿对子升精锐',
  }, catalog);

  const html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultStageEditorOpen: true,
    defaultLineup: lineup,
    defaultOpTierFilter: 5,
  }));

  // 1. 阶段属性编辑 推荐本数 1本–6本 全部渲染，且 6本 激活高亮
  const popoverMatch = html.match(/<div class="w-stage-meta-popover"[\s\S]*?<div class="w-alliance-bar"/);
  assert.ok(popoverMatch, 'stage meta popover should render when open');
  const popoverHtml = popoverMatch[0];
  for (const lv of [1, 2, 3, 4, 5, 6]) {
    const pressed = lv === 6 ? 'true' : 'false';
    assert.match(
      popoverHtml,
      new RegExp(`<button[^>]*class="w-seg-btn"[^>]*aria-pressed="${pressed}"[^>]*>${lv}本<\\/button>`),
      `missing or mis-pressed ${lv}本 button in stage meta popover`,
    );
  }

  // 2. 右侧全回合轴 <select class="w-select w-round-level"> 完整包含 1本–6本 选项
  const roundLevelSelect = html.match(/<select class="w-select w-round-level"[^>]*>[\s\S]*?<\/select>/);
  assert.ok(roundLevelSelect, 'round level select should render');
  for (const lv of [1, 2, 3, 4, 5, 6]) {
    assert.match(roundLevelSelect[0], new RegExp(`<option value="${lv}"[^>]*>${lv}本<\\/option>`));
  }
  assert.match(html, /aria-label="R15 推荐本数"[\s\S]*?<option value="6" selected="">6本<\/option>/);

  // 3. 舞台已上阵干员卡（方案 A）与底部选卡池干员卡（方案 A）
  assert.match(html, /data-tier="5"[^>]*class="w-unit-card is-core"/);
  assert.match(html, /class="w-unit-portrait-img"/);
  assert.match(html, /class="w-core-badge">核心<\/span>/);
  assert.match(html, /class="w-skill-pill"[^>]*>2技能<\/span>/);
  assert.match(html, /class="w-unit-remove-btn"[^>]*aria-label="移出 纯烬艾雅法拉"/);
  assert.match(html, /class="w-unit-note"[^>]*>优先拿对子升精锐<\/div>/);
  assert.match(html, /data-tier="5"[^>]*class="w-pool-card is-operator is-in-stage"/);
  assert.match(html, /class="w-pool-portrait-img"/);
  assert.match(html, /class="w-cov-pill is-core">莱塔尼亚<\/span>/);
  assert.match(html, /class="w-cov-pill is-sub">聚合<\/span>/);
  assert.match(html, /class="w-cov-pill is-sub">远见<\/span>/);

  // 4. + 添加干员 虚线卡与底部干员卡 draggable 属性
  assert.match(html, /class="w-add-unit-card"[\s\S]*?\+ 添加干员/);
  assert.match(html, /draggable="true"[^>]*class="w-pool-card is-operator/);
});

test('workshop skill selector highlights the official default and lists only available skills', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const stageId = lineup.stages[2].id;
  lineup = w.addUnitToStage(lineup, stageId, '折桠', catalog).lineup;
  const html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true, defaultLineup: lineup, defaultSelectedUnitOpId: '折桠',
  }));
  const group = html.match(/aria-label="选择技能">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(group);
  const op = catalog.operatorByName.get('折桠')!;
  assert.ok(group.includes(`aria-pressed="true" title="默认技能（官方默认：${op.defaultSkill}技能 · ${op.skillNames[op.defaultSkill - 1]}）">默认</button>`));
  assert.match(group, /title="绝境抵抗">1技能<\/button>/);
  assert.match(group, /title="生存决心">2技能<\/button>/);
  assert.doesNotMatch(group, /3技能<\/button>/);
  assert.doesNotMatch(html, /class="w-skill-pill"/);
});

test('LineupWorkshopView draggable equip pool, drag payload parser, and operator/equip picker modals render cleanly', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const finalStageId = lineup.stages[2].id;
  lineup = w.addUnitToStage(lineup, finalStageId, '纯烬艾雅法拉', catalog).lineup;
  lineup = w.updateStageUnit(lineup, finalStageId, '纯烬艾雅法拉', {
    equips: ['精准狙击镜'],
  }, catalog);

  // 1. 底部装备库 draggable + 选中干员编辑条「+ 选择装备」按钮
  const equipDrawerHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultDrawerTab: 'equips',
    defaultSelectedUnitOpId: '纯烬艾雅法拉',
  }));
  assert.match(equipDrawerHtml, /draggable="true"[^>]*class="w-pool-card/);
  assert.match(equipDrawerHtml, /class="w-unit-equip-tags"[\s\S]*?\+ 选择装备/);
  assert.doesNotMatch(equipDrawerHtml, /点底部装备库配装/);

  // 2. 选择干员居中弹窗（4列方案 A 网格 + 已在阵徽章 + 筛选与搜索 + 完成按钮）
  const opPickerHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultDialog: 'operatorPicker',
    defaultOpTierFilter: 5,
  }));
  assert.match(opPickerHtml, /添加干员 · 3·9-15回合/);
  assert.match(opPickerHtml, /class="w-picker-modal"/);
  assert.match(opPickerHtml, /aria-label="弹窗干员等阶筛选"/);
  assert.match(opPickerHtml, /aria-label="弹窗搜索干员"/);
  assert.match(opPickerHtml, /class="w-picker-grid is-operators w-scroll w-drag-scroll"/);
  assert.match(opPickerHtml, /class="w-pool-card is-operator is-modal-card is-in-stage"[\s\S]*?class="w-picker-card-badge is-active">已在阵<\/span>/);
  assert.match(opPickerHtml, />完成<\/button>/);

  // 3. 配置装备居中弹窗（顶部已挂装备胶囊 + 分类筛选 + 搜索 + 已挂载标记）
  const equipPickerHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultSelectedUnitOpId: '纯烬艾雅法拉',
    defaultDialog: 'equipPicker',
  }));
  assert.match(equipPickerHtml, /为 纯烬艾雅法拉 配置装备/);
  assert.match(equipPickerHtml, /已挂装备 \(1\)：/);
  assert.match(equipPickerHtml, /aria-label="弹窗装备分类筛选"/);
  assert.match(equipPickerHtml, /aria-label="弹窗搜索装备"/);
  assert.match(equipPickerHtml, /class="w-picker-grid is-equips w-scroll w-drag-scroll"/);
  assert.match(equipPickerHtml, /class="w-modal-equip-card is-equipped"[\s\S]*?已挂载/);
  assert.match(equipPickerHtml, />完成<\/button>/);

  // 4. 拖拽载荷解析（自定义 MIME / React state 回退 / text/plain 目录回退）
  const mockTransfer = (entries: Record<string, string>) => ({
    types: Object.keys(entries),
    getData: (mime: string) => entries[mime] ?? '',
  });
  assert.deepEqual(
    extractWorkshopDragPayload(mockTransfer({ [WORKSHOP_OP_MIME]: '折桠', 'text/plain': '折桠' }), null, catalog),
    { kind: 'operator', name: '折桠' },
  );
  assert.deepEqual(
    extractWorkshopDragPayload(mockTransfer({ [WORKSHOP_EQUIP_MIME]: '精准狙击镜', 'text/plain': '精准狙击镜' }), null, catalog),
    { kind: 'equip', name: '精准狙击镜' },
  );
  assert.deepEqual(
    extractWorkshopDragPayload(mockTransfer({}), { kind: 'equip', name: '维式重锤' }, catalog),
    { kind: 'equip', name: '维式重锤' },
  );
  assert.deepEqual(
    extractWorkshopDragPayload(mockTransfer({ 'text/plain': '折桠' }), null, catalog),
    { kind: 'operator', name: '折桠' },
  );
  assert.deepEqual(
    extractWorkshopDragPayload(mockTransfer({ 'text/plain': '精准狙击镜' }), null, catalog),
    { kind: 'equip', name: '精准狙击镜' },
  );
  assert.equal(
    extractWorkshopDragPayload(mockTransfer({ 'text/plain': '无关文本' }), null, catalog),
    null,
  );
});

test('bindDragScroll handles threshold, click suppression, target filtering, scrollbars and wheelHorizontal', async () => {
  const createMockElement = (opts?: Partial<{
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    offsetWidth: number;
    offsetHeight: number;
    scrollLeft: number;
    scrollTop: number;
  }>) => {
    const et = new EventTarget();
    const classes = new Set<string>();
    const captured = new Set<number>();
    const el = Object.assign(et, {
      isConnected: false,
      scrollWidth: opts?.scrollWidth ?? 400,
      clientWidth: opts?.clientWidth ?? 392,
      scrollHeight: opts?.scrollHeight ?? 900,
      clientHeight: opts?.clientHeight ?? 300,
      offsetWidth: opts?.offsetWidth ?? 400,
      offsetHeight: opts?.offsetHeight ?? 300,
      clientLeft: 0,
      clientTop: 0,
      scrollLeft: opts?.scrollLeft ?? 0,
      scrollTop: opts?.scrollTop ?? 50,
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: opts?.offsetWidth ?? 400, height: opts?.offsetHeight ?? 300 }),
      setPointerCapture: (id: number) => { captured.add(id); },
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: (id: number) => { captured.delete(id); },
      closest: () => null,
    });
    return el as unknown as HTMLElement & {
      classList: { contains: (c: string) => boolean };
      dispatchEvent: (e: Event) => boolean;
    };
  };

  const makeTarget = (matchedSelectors: string[]) => ({
    closest: (selector: string) => {
      const tokens = selector.split(',').map(s => s.trim());
      return tokens.some(t => matchedSelectors.includes(t)) ? {} : null;
    },
  });

  // 1. 跳过交互输入控件与原生 HTML5 draggable 卡
  for (const matched of ['input', 'textarea', 'select', 'option', '[contenteditable]:not([contenteditable="false"])', '[draggable="true"]']) {
    assert.equal(shouldIgnoreDragScrollTarget(makeTarget([matched]) as unknown as EventTarget), true, matched);
  }
  assert.equal(shouldIgnoreDragScrollTarget(makeTarget([]) as unknown as EventTarget), false);

  // 2. 纵向拖动滚动：<=6px 不拦截单击，>6px 滚动并拦截紧随其后的 click，松手后恢复正常单击
  const vEl = createMockElement();
  const cleanupV = bindDragScroll(vEl, { direction: 'vertical', threshold: 6 });

  const makePointer = (type: string, x: number, y: number, button = 0, target?: unknown) => {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as PointerEvent & { target: unknown };
    Object.assign(ev, { pointerId: 1, button, pointerType: 'mouse', clientX: x, clientY: y });
    if (target) Object.defineProperty(ev, 'target', { value: target });
    return ev;
  };
  const makeClick = () => {
    let stopped = false;
    const ev = new Event('click', { bubbles: true, cancelable: true }) as unknown as MouseEvent & { stopped: boolean };
    ev.stopPropagation = () => { stopped = true; };
    ev.stopImmediatePropagation = () => { stopped = true; };
    Object.defineProperty(ev, 'stopped', { get: () => stopped });
    return ev;
  };

  // <= 6px 点击不受干扰
  vEl.dispatchEvent(makePointer('pointerdown', 100, 100, 0, makeTarget([])));
  vEl.dispatchEvent(makePointer('pointermove', 103, 104)); // dist = 5 <= 6
  assert.equal(vEl.classList.contains('is-drag-scrolling'), false);
  assert.equal(vEl.scrollTop, 50);
  vEl.dispatchEvent(makePointer('pointerup', 103, 104));
  const normalClick = makeClick();
  vEl.dispatchEvent(normalClick);
  assert.equal(normalClick.defaultPrevented, false);
  assert.equal(normalClick.stopped, false);

  // > 6px 触发拖动滚动并在捕获阶段拦截一次 click
  vEl.dispatchEvent(makePointer('pointerdown', 100, 120, 0, makeTarget([])));
  vEl.dispatchEvent(makePointer('pointermove', 100, 90)); // dy = -30 -> scrollTop = 50 - (-30) = 80
  assert.equal(vEl.classList.contains('is-drag-scrolling'), true);
  assert.equal(vEl.scrollTop, 80);
  vEl.dispatchEvent(makePointer('pointerup', 100, 90));
  assert.equal(vEl.classList.contains('is-drag-scrolling'), false);
  const draggedClick = makeClick();
  vEl.dispatchEvent(draggedClick);
  assert.equal(draggedClick.defaultPrevented, true);
  assert.equal(draggedClick.stopped, true);

  // 紧接着的正常点击不会继续被吞掉
  const nextClick = makeClick();
  vEl.dispatchEvent(nextClick);
  assert.equal(nextClick.defaultPrevented, false);

  // 跳过原生 draggable 元素 & 跳过右侧滚动条点击 & 跳过右键
  vEl.dispatchEvent(makePointer('pointerdown', 100, 100, 0, makeTarget(['[draggable="true"]'])));
  vEl.dispatchEvent(makePointer('pointermove', 100, 60));
  assert.equal(vEl.scrollTop, 80);

  vEl.dispatchEvent(makePointer('pointerdown', 395, 100, 0, makeTarget([]))); // x=395 在右侧 8px 滚动条内
  vEl.dispatchEvent(makePointer('pointermove', 395, 60));
  assert.equal(vEl.scrollTop, 80);

  vEl.dispatchEvent(makePointer('pointerdown', 100, 100, 2, makeTarget([]))); // 右键忽略
  vEl.dispatchEvent(makePointer('pointermove', 100, 60));
  assert.equal(vEl.scrollTop, 80);
  await new Promise(resolve => setTimeout(resolve, 10));
  cleanupV();

  // 3. 横向拖动 + 滚轮转横向滚动（用于视图二待部署干员托盘）
  const hEl = createMockElement({
    scrollWidth: 900,
    clientWidth: 300,
    offsetWidth: 300,
    scrollHeight: 48,
    clientHeight: 40,
    offsetHeight: 48,
    scrollLeft: 20,
    scrollTop: 0,
  });
  const cleanupH = bindDragScroll(hEl, { direction: 'horizontal', wheelHorizontal: true });
  hEl.dispatchEvent(makePointer('pointerdown', 200, 20, 0, makeTarget([])));
  hEl.dispatchEvent(makePointer('pointermove', 150, 20)); // dx = -50 -> scrollLeft = 20 - (-50) = 70
  assert.equal(hEl.scrollLeft, 70);
  hEl.dispatchEvent(makePointer('pointerup', 150, 20));

  const wheelEv = new Event('wheel', { bubbles: true, cancelable: true }) as unknown as WheelEvent;
  Object.assign(wheelEv, { deltaX: 0, deltaY: 45, deltaMode: 0, ctrlKey: false });
  hEl.dispatchEvent(wheelEv);
  assert.equal(hEl.scrollLeft, 115);
  assert.equal(wheelEv.defaultPrevented, true);
  cleanupH();

  // 4. 双向拖动（用于视图二站位画布外层）
  const bEl = createMockElement({
    scrollWidth: 900,
    clientWidth: 400,
    offsetWidth: 408,
    scrollHeight: 700,
    clientHeight: 300,
    offsetHeight: 308,
    scrollLeft: 10,
    scrollTop: 10,
  });
  const cleanupB = bindDragScroll(bEl, { direction: 'both' });
  bEl.dispatchEvent(makePointer('pointerdown', 100, 100, 0, makeTarget([])));
  bEl.dispatchEvent(makePointer('pointermove', 75, 65)); // dx=-25, dy=-35
  assert.equal(bEl.scrollLeft, 35);
  assert.equal(bEl.scrollTop, 45);
  bEl.dispatchEvent(makePointer('pointerup', 75, 65));
  cleanupB();
});

test('LineupWorkshopView attaches drag-scroll and scrollbar classes across View 1, View 2 and all dialogs', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const stageId = lineup.stages[2].id;
  lineup = w.addUnitToStage(lineup, stageId, '折桠', catalog).lineup;

  const view1Html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
  }));
  assert.match(view1Html, /class="w-canvas w-scroll w-drag-scroll"/);
  assert.match(view1Html, /class="w-side-scroll w-scroll"/);
  assert.match(view1Html, /class="w-drawer-grid w-scroll w-drag-scroll"/);

  const view2Html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultSubView: 'maps',
  }));
  assert.match(view2Html, /class="w-maps-sidebar w-scroll w-drag-scroll"/);
  assert.match(view2Html, /class="w-map-board-wrap w-scroll w-drag-scroll"/);
  assert.match(view2Html, /class="w-map-tray w-scroll w-drag-scroll"/);

  const templatesHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultDialog: 'officialTemplates',
  }));
  assert.match(templatesHtml, /class="d-dialog-content w-scroll w-drag-scroll"/);
  assert.match(templatesHtml, /class="w-template-list w-scroll w-drag-scroll"/);

  const savedHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    savedLineups: [lineup],
    defaultDialog: 'savedLibrary',
  }));
  assert.match(savedHtml, /class="d-dialog-content w-scroll w-drag-scroll"/);
  assert.match(savedHtml, /class="w-template-list w-scroll w-drag-scroll"/);

  const previewCardHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultDialog: 'previewCard',
  }));
  assert.match(previewCardHtml, /class="d-dialog-content w-scroll w-drag-scroll"/);

  const validationHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultDialog: 'validationErrors',
  }));
  assert.match(validationHtml, /class="d-dialog-content w-scroll w-drag-scroll"/);
});

test('bindDragScroll with allowSecondaryButtons scrolls on draggable children with right/middle button without blocking left HTML5 drag', async () => {
  const et = new EventTarget();
  const classes = new Set<string>();
  const el = Object.assign(et, {
    isConnected: false,
    scrollWidth: 400,
    clientWidth: 392,
    scrollHeight: 900,
    clientHeight: 300,
    offsetWidth: 400,
    offsetHeight: 300,
    clientLeft: 0,
    clientTop: 0,
    scrollLeft: 0,
    scrollTop: 50,
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
    closest: () => null,
  }) as unknown as HTMLElement & { dispatchEvent: (e: Event) => boolean };

  const makeTarget = (matchedSelectors: string[]) => ({
    closest: (selector: string) => {
      const tokens = selector.split(',').map(s => s.trim());
      return tokens.some(t => matchedSelectors.includes(t)) ? {} : null;
    },
  });
  const makePointer = (type: string, x: number, y: number, button: number, target?: unknown) => {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as PointerEvent;
    Object.assign(ev, { pointerId: 2, button, pointerType: 'mouse', clientX: x, clientY: y });
    if (target) Object.defineProperty(ev, 'target', { value: target });
    return ev;
  };
  const makeCancelable = (type: string) => {
    let stopped = false;
    const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as Event & { stopped: boolean };
    ev.stopPropagation = () => { stopped = true; };
    ev.stopImmediatePropagation = () => { stopped = true; };
    Object.defineProperty(ev, 'stopped', { get: () => stopped });
    return ev;
  };

  const cleanup = bindDragScroll(el, { direction: 'vertical', threshold: 6, allowSecondaryButtons: true });

  // 左键点击 draggable 子节点仍跳过拖动滚动，确保 HTML5 拖放不受影响
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 0, makeTarget(['[draggable="true"]'])));
  el.dispatchEvent(makePointer('pointermove', 100, 60, 0));
  assert.equal(el.scrollTop, 50);

  // 右键在 draggable 子节点上拖动 > 6px，正常滚动并抑制抬起后的 contextmenu
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 2, makeTarget(['[draggable="true"]'])));
  el.dispatchEvent(makePointer('pointermove', 100, 70, 2)); // dy = -30 -> scrollTop = 80
  assert.equal(el.scrollTop, 80);
  el.dispatchEvent(makePointer('pointerup', 100, 70, 2));
  const suppressedCtx = makeCancelable('contextmenu');
  el.dispatchEvent(suppressedCtx);
  assert.equal(suppressedCtx.defaultPrevented, true);
  assert.equal(suppressedCtx.stopped, true);

  // 短右键不拖动不拦截 contextmenu
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 2, makeTarget(['[draggable="true"]'])));
  el.dispatchEvent(makePointer('pointermove', 102, 102, 2));
  assert.equal(el.scrollTop, 80);
  el.dispatchEvent(makePointer('pointerup', 102, 102, 2));
  const normalCtx = makeCancelable('contextmenu');
  el.dispatchEvent(normalCtx);
  assert.equal(normalCtx.defaultPrevented, false);

  // 若右键拖动后未触发 contextmenu，短计时器后自动清理抑制
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 2, makeTarget(['[draggable="true"]'])));
  el.dispatchEvent(makePointer('pointermove', 100, 80, 2)); // dy = -20 -> scrollTop = 100
  assert.equal(el.scrollTop, 100);
  el.dispatchEvent(makePointer('pointerup', 100, 80, 2));
  await new Promise(resolve => setTimeout(resolve, 200));
  const expiredCtx = makeCancelable('contextmenu');
  el.dispatchEvent(expiredCtx);
  assert.equal(expiredCtx.defaultPrevented, false);

  // 右键在 input 上仍被忽略
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 2, makeTarget(['input'])));
  el.dispatchEvent(makePointer('pointermove', 100, 60, 2));
  assert.equal(el.scrollTop, 100);

  // 中键在 draggable 子节点上拖动 > 6px，正常滚动并抑制抬起后的 auxclick
  el.dispatchEvent(makePointer('pointerdown', 100, 100, 1, makeTarget(['[draggable="true"]'])));
  el.dispatchEvent(makePointer('pointermove', 100, 75, 1)); // dy = -25 -> scrollTop = 125
  assert.equal(el.scrollTop, 125);
  el.dispatchEvent(makePointer('pointerup', 100, 75, 1));
  const suppressedAux = makeCancelable('auxclick');
  el.dispatchEvent(suppressedAux);
  assert.equal(suppressedAux.defaultPrevented, true);

  cleanup();
});

test('LineupWorkshopView renders V/VI tier toggle only for selected assist operators and reflects unit.tier', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const stageId = lineup.stages[2].id;
  lineup = w.addUnitToStage(lineup, stageId, '赤刃明霄陈', catalog, 5).lineup;
  lineup = w.addUnitToStage(lineup, stageId, '折桠', catalog).lineup;

  const assistHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultSelectedUnitOpId: '赤刃明霄陈',
  }));
  assert.match(assistHtml, /data-tier="5"[^>]*class="w-unit-card[\s\S]*?<span class="w-tier-tag" data-tier="5">V<\/span>/);
  const tierGroup = assistHtml.match(/aria-label="选择自选外援等阶"[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.ok(tierGroup.includes('title="自选外援可放入第Ⅴ阶或第Ⅵ阶自选编队槽位"'));
  assert.match(tierGroup, /aria-pressed="true"[^>]*>Ⅴ阶<\/button>/);
  assert.match(tierGroup, /aria-pressed="false"[^>]*>Ⅵ阶<\/button>/);
  assert.match(assistHtml, /滚轮或右键拖动翻页/);

  const normalHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultSelectedUnitOpId: '折桠',
  }));
  assert.doesNotMatch(normalHtml, /aria-label="选择自选外援等阶"/);
});

test('TacticalBoard25D, WorkshopMapPreview and View 2 render real official battlefield perspective overlays, upright units, direction arrows and aiming wheel', () => {
  const bf04 = catalog.maps.find(m => m.id === 'bf-04')!;
  const bf03 = catalog.maps.find(m => m.id === 'bf-03')!;
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const stageId = lineup.stages[2].id;
  lineup = w.addUnitToStage(lineup, stageId, '砾', catalog).lineup;
  lineup = w.addUnitToStage(lineup, stageId, '赤刃明霄陈', catalog, 5).lineup;
  const formationId = lineup.mapPositions[bf04.id][0].formationId;
  lineup = w.placeUnitOnMap(lineup, bf04.id, formationId, '砾', 2, 1, catalog, 'left');
  lineup = w.placeUnitOnMap(lineup, bf04.id, formationId, '赤刃明霄陈', 4, 1, catalog, 'up');

  const unitTiers = new Map<string, string>([['赤刃明霄陈', 'V']]);
  const readonlyBoardHtml = renderToStaticMarkup(createElement(TacticalBoard25D, {
    map: bf04,
    placements: lineup.mapPositions[bf04.id][0].placements,
    catalog,
    unitTiers,
    interactive: false,
  }));
  assert.match(readonlyBoardHtml, /w-board-25d-scene is-realmap/);
  assert.match(readonlyBoardHtml, /<img class="w-realmap-img" src="\/assets\/battlefields\/bf-04-boss\.webp"/);
  assert.match(readonlyBoardHtml, /<svg class="w-realmap-svg"/);
  assert.match(readonlyBoardHtml, /w-poly-high w-poly-deployable/);
  assert.match(readonlyBoardHtml, /w-poly-ground w-poly-deployable/);
  assert.match(readonlyBoardHtml, /w-poly-special/);
  assert.match(readonlyBoardHtml, /w-poly-box/);
  assert.match(readonlyBoardHtml, /w-poly-passthrough/);
  assert.match(readonlyBoardHtml, /w-legend-chip is-deployable"><i><\/i>可部署格<\/span>/);
  assert.doesNotMatch(readonlyBoardHtml, /w-legend-chip is-(?:high|ground)/);
  assert.match(readonlyBoardHtml, /B2 · 可部署格/);
  assert.match(readonlyBoardHtml, /领袖场地/);
  assert.match(readonlyBoardHtml, /常规场地/);
  assert.match(readonlyBoardHtml, /w-tile-special-badge[^>]*>\[!\]</);
  assert.match(readonlyBoardHtml, /w-unit-dir-arrow is-left/);
  assert.match(readonlyBoardHtml, /w-unit-dir-arrow is-up/);
  assert.match(readonlyBoardHtml, /class="w-tile-unit-frame" data-tier="V"/);
  assert.match(readonlyBoardHtml, /class="w-tile-unit-frame" data-tier="II"/);
  assert.match(readonlyBoardHtml, /赤刃明霄陈（V阶）/);
  assert.doesNotMatch(readonlyBoardHtml, /w-tile-tier/);
  assert.doesNotMatch(readonlyBoardHtml, /w-tile-order/);
  assert.doesNotMatch(readonlyBoardHtml, /w-tile-name/);
  assert.doesNotMatch(readonlyBoardHtml, /w-tile-hp-bar/);
  assert.doesNotMatch(readonlyBoardHtml, /w-dir-wheel/);

  const crossElevationBoardHtml = renderToStaticMarkup(createElement(TacticalBoard25D, {
    map: bf04,
    placements: [
      { opId: '砾', x: 1, y: 1, dir: 'right', order: 1 },
      { opId: '灰喉', x: 2, y: 1, dir: 'up', order: 2 },
    ],
    catalog,
    interactive: false,
  }));
  assert.doesNotMatch(crossElevationBoardHtml, /w-tile-warn/);

  const bf03Html = renderToStaticMarkup(createElement(TacticalBoard25D, {
    map: bf03,
    placements: [],
    catalog,
    interactive: false,
  }));
  assert.match(bf03Html, /w-poly-high is-platform/);
  assert.doesNotMatch(bf03Html, /w-poly-high is-platform[^"]*w-poly-deployable/);
  assert.match(bf03Html, /data-feature-kind="platform"/);
  assert.match(bf03Html, /w-tile-platform-badge[^>]*>射击台</);

  const aimingBoardHtml = renderToStaticMarkup(createElement(TacticalBoard25D, {
    map: bf04,
    placements: lineup.mapPositions[bf04.id][0].placements,
    catalog,
    unitTiers,
    interactive: true,
    aimingOpId: '砾',
    onSetDirection: () => {},
    onRemoveUnit: () => {},
  }));
  assert.match(aimingBoardHtml, /w-dir-wheel/);
  assert.match(aimingBoardHtml, /aria-label="朝上"/);
  assert.match(aimingBoardHtml, /aria-label="朝右"/);
  assert.match(aimingBoardHtml, /aria-label="朝下"/);
  assert.match(aimingBoardHtml, /aria-label="朝左"/);
  assert.match(aimingBoardHtml, /w-dir-wheel-remove[^>]*>撤下<\/button>/);

  const legacyConfigured = getConfiguredWorkshopMaps({
    'desert-1': [{
      formationId: 'legacy-1',
      name: '旧版阵型',
      condition: '',
      placements: [{ opId: '砾', x: 2, y: 1, dir: 'right', order: 1 }],
    }],
  }, catalog);
  assert.equal(legacyConfigured.length, 1);
  assert.equal(legacyConfigured[0].map.id, 'bf-01');
  assert.equal(legacyConfigured[0].placedCount, 1);

  const previewHtml = renderToStaticMarkup(createElement(WorkshopMapPreview, {
    mapPositions: lineup.mapPositions,
    catalog,
  }));
  assert.match(previewHtml, /w-board-25d-scene is-realmap is-readonly/);
  assert.match(previewHtml, /w-unit-dir-arrow is-left/);

  const view2Html = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
    defaultSubView: 'maps',
  }));
  assert.match(view2Html, /w-board-25d-scene is-realmap is-interactive/);
  assert.match(view2Html, /官方战场/);
  assert.match(view2Html, /按住拖小人落格/);
  assert.match(view2Html, /data-map-draggable="true"/);
});

test('banPolicy, compact cardCovenants, coverOps, critical operator faction linkage and workshop UI streamlining', () => {
  let l = w.createDefaultWorkshopLineup(catalog);
  const stageId = l.stages[0].id;
  l = { ...l, title: '森蚺沙砾机 · 测试版' };
  for (const op of ['折桠', '砾', '“暴躁铁皮”']) l = w.addUnitToStage(l, stageId, op).lineup;
  l = w.updateStageUnit(l, stageId, '砾', { isCore: true });
  l = w.updateStageUnit(l, stageId, '“暴躁铁皮”', { isCore: true });
  l = {
    ...l,
    alliances: [
      { name: '卡西米尔', count: 3, required: true },
      { name: '乌萨斯', count: 2, required: true },
      { name: '不屈', count: 2, required: false },
      { name: '灵巧', count: 2, required: false },
      { name: '奇迹', count: 1, required: false },
      { name: '远见', count: 1, required: false },
    ],
    coverOps: ['折桠', '砾', '“暴躁铁皮”'],
    summary: { ...l.summary, referenceImageUrl: 'data:image/webp;base64,AAAA', referenceImageSource: 'auto' },
  };
  const effective = w.resolveEffectiveBanPolicy(l);
  assert.equal(effective.strictCoreOnly, true);
  assert.deepEqual(effective.coreCovenants, ['卡西米尔', '乌萨斯']);
  assert.deepEqual(effective.criticalOperators, ['砾', '“暴躁铁皮”']);

  const comp = w.workshopLineupToMetaCompGuide(l, catalog);
  assert.deepEqual(comp.covenants, ['3卡西米尔（刚需）', '2乌萨斯（刚需）', '2不屈', '2灵巧']);
  assert.ok(comp.covenants.every(c => !c.includes('按需')));
  assert.deepEqual(comp.cardCovenants, ['3卡西米尔（刚需）', '2乌萨斯（刚需）']);
  assert.deepEqual(comp.coverOps, ['折桠', '砾', '“暴躁铁皮”']);
  // Round-tripping clean non-required core covenant keeps required: false
  const noRequiredGuide = w.workshopLineupToMetaCompGuide({
    ...l,
    alliances: [
      { name: '卡西米尔', count: 3, required: false },
      { name: '乌萨斯', count: 2, required: true },
    ],
  }, catalog);
  const roundTrippedClean = w.metaCompGuideToWorkshopLineup(noRequiredGuide, catalog);
  assert.deepEqual(roundTrippedClean.alliances, [
    { name: '卡西米尔', count: 3, required: false },
    { name: '乌萨斯', count: 2, required: true },
  ]);
  // Legacy （按需） covenant labels still score identically
  const legacySubBanned = evaluateCompUnderBans({ ...comp, covenants: ['3卡西米尔（刚需）', '2灵巧（按需）'] }, { bannedCovenants: ['灵巧'], bannedOperators: [] });
  assert.equal(legacySubBanned.score, 100);
  // Unselected sub-covenants do NOT drop score when strictCoreOnly is enabled
  const subBanned = evaluateCompUnderBans(comp, { bannedCovenants: ['灵巧', '奇迹', '远见', '不屈'], bannedOperators: [] });
  assert.equal(subBanned.score, 100);
  assert.equal(subBanned.status, 'optimal');
  assert.match(subBanned.pivotAdvice, /灵巧/);
  // Strategy-passive hidden unit (“暴躁铁皮”) is NEVER killed by banning 协防干员 unless 协防干员 itself is required
  const ironHideSurvives = evaluateCompUnderBans(comp, { bannedCovenants: ['协防干员'], bannedOperators: [] });
  assert.equal(ironHideSurvives.status, 'optimal');
  assert.equal(ironHideSurvives.score, 100);
  // Real shop pure-secondary critical operator (渡桥 -> 远见) DOES block comp when 远见 is banned
  let shopPureSubLineup = w.addUnitToStage(l, stageId, '渡桥').lineup;
  shopPureSubLineup = w.updateStageUnit(shopPureSubLineup, stageId, '渡桥', { isCore: true });
  const shopPureSubComp = w.workshopLineupToMetaCompGuide(shopPureSubLineup, catalog);
  const neutralCritBlocked = evaluateCompUnderBans(shopPureSubComp, { bannedCovenants: ['远见'], bannedOperators: [] });
  assert.equal(neutralCritBlocked.status, 'blocked');
  assert.ok(neutralCritBlocked.score < 50);

  // Explicit banPolicy round-trip in JSON & MetaCompGuide replica
  const withPolicy: w.WorkshopLineup = {
    ...l,
    banPolicy: { strictCoreOnly: true, criticalOperators: ['砾'], coreCovenants: ['乌萨斯'] },
  };
  const roundTripped = storage.parseImportedWorkshopLineupJson(storage.exportWorkshopLineupJson(withPolicy));
  assert.deepEqual(roundTripped.banPolicy, withPolicy.banPolicy);
  assert.equal(roundTripped.summary.referenceImageSource, 'auto');
  const replica = w.metaCompGuideToWorkshopLineup(w.workshopLineupToMetaCompGuide(withPolicy, catalog), catalog);
  assert.deepEqual(replica.banPolicy, withPolicy.banPolicy);
  assert.deepEqual(replica.coverOps, ['折桠', '砾', '“暴躁铁皮”']);

  // When strictCoreOnly is unchecked (false), cardCovenants expands to show up to 5 multi-covenants instead of freezing on 1
  const nonStrictMulti = w.workshopLineupToMetaCompGuide({
    ...l,
    banPolicy: { strictCoreOnly: false, criticalOperators: ['砾'], coreCovenants: ['乌萨斯'] },
  }, catalog);
  assert.equal(nonStrictMulti.cardCovenants?.length, 4);
  assert.equal(nonStrictMulti.cardCovenants?.[0], '2乌萨斯（刚需）');
  assert.ok(nonStrictMulti.cardCovenants?.some(c => c.includes('卡西米尔')));
  assert.ok(nonStrictMulti.cardCovenants?.every(c => !c.includes('1奇迹') && !c.includes('1远见')));

  // Workshop SSR verifies externalized topbar, saveSuccess cleanup, omitted 按需 & kept 刚需 pills
  const activeFinalStage = withPolicy.stages.at(-1)!.id;
  const withFinalUnits = ['野鬃', '砾', '折桠'].reduce((acc, op) => w.addUnitToStage(acc, activeFinalStage, op).lineup, withPolicy);
  const workshopHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: { ...withFinalUnits, allianceRequirements: { 卡西米尔: true, 乌萨斯: false } },
  }));
  assert.match(workshopHtml, /新建空白/);
  assert.match(workshopHtml, /导出一图流/);
  assert.match(workshopHtml, /w-round-list/);
  assert.match(workshopHtml, /class="w-side-scroll w-scroll"/);
  assert.doesNotMatch(workshopHtml, /· 按需/);
  assert.match(workshopHtml, /· 刚需/);

  const saveSuccessHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: withPolicy,
    defaultDialog: 'saveSuccess',
  }));
  assert.doesNotMatch(saveSuccessHtml, /复制社区分享 JSON/);
  assert.match(saveSuccessHtml, /导出一图流攻略图/);
});

test('infographic v2 helpers: strip prefixes, prep warning, stage diff, equip icon matching, compact pace & extreme boundary', () => {
  assert.equal(stripInternalPrefixes('【推导】先稳血留对子\n[推导] 补装备'), '先稳血留对子\n补装备');

  let l = w.createDefaultWorkshopLineup(catalog);
  const s1Id = l.stages[0].id;
  for (const op of ['野鬃', '折桠', '砾']) l = w.addUnitToStage(l, s1Id, op).lineup;
  l = w.updateStageMeta(l, s1Id, { stageNote: '砾进图前记得下掉模组并带1技能\n优先稳血' });
  l = w.addWorkshopStage(l, s1Id, catalog);
  const s2Id = l.stages[1].id;
  l = w.removeStageUnit(l, s2Id, '野鬃');
  l = w.addUnitToStage(l, s2Id, '云迹').lineup;
  l = {
    ...l,
    title: '极简测试阵容',
    summary: {
      ...l.summary,
      build: '暴躁铁皮友伤触发砾再部署。'.repeat(2),
      gear: '核心出装：红针 + 不屈弹射器 + 无线电对讲机 + 变形同构体。' + '建议后期补足输出与生存装，确保 Boss 战不断档输出，优先给主C满配并及时替换冗余挂件。'.repeat(5),
    },
  };

  assert.match(extractPrepWarning(l), /下掉模组.*带1技能/);

  const diffs = computeStageDiffs(l.stages);
  assert.equal(diffs[0].added.size, 0);
  assert.deepEqual([...diffs[1].added], ['云迹']);
  assert.deepEqual(diffs[1].removed, ['野鬃']);

  const equips = matchCoreEquipments(l, catalog);
  const equipNames = equips.map(e => e.name);
  assert.ok(equipNames.includes('不屈弹射器'));
  assert.ok(!equipNames.includes('弹射器'));
  assert.ok(equipNames.includes('变形同构体'));
  assert.ok(equipNames.includes('无线电对讲机'));
  assert.ok(equipNames.some(n => n === '红针' || n === '红色注射器'));
  assert.ok(equips.every(e => typeof e.iconIndex === 'number'));

  const milestones = buildCompactPaceMilestones([
    { round: 1, level: 1, instruction: '拿野鬃折桠', isManual: true },
    { round: 2, level: 2, instruction: '升二找砾', isManual: true },
    { round: 3, level: 2, instruction: '【推导】停二叠层', isManual: false },
    { round: 4, level: 2, instruction: '【推导】继续停二', isManual: false },
    { round: 9, level: 4, instruction: '【推导】升四找核心', isManual: false },
    { round: 10, level: 5, instruction: '升五成型', isManual: true },
  ]);
  assert.deepEqual(milestones.map(m => [m.roundLabel, m.levelLabel, m.isLevelUp]), [
    ['R1', '开局 1本', false],
    ['R2–R4', '1→2本', true],
    ['R9', '2→4本', true],
    ['R10', '4→5本', true],
  ]);
  assert.ok(milestones.every(m => !m.action.includes('【推导】')));

  const sections = extractInfographicSections(l, { paceMode: 'compact', includeMap: true }, catalog);
  assert.equal(sections.mapEntry, null);
  assert.ok(sections.gear.length > 200);
  assert.ok(!sections.gear.includes('…'));
});

test('infographic computeTitleLayout: short inline vs medium/long wrapped secondary badge row', () => {
  const mockCtx = {
    font: '800 34px sans-serif',
    measureText(this: { font: string }, text: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? Number(m[1]) : 16;
      let w = 0;
      for (const ch of text) w += ch <= '\u00ff' ? px * 0.56 : px;
      return { width: w };
    },
  } as unknown as CanvasRenderingContext2D;

  const shortLayout = computeTitleLayout(mockCtx, '精准卡西米尔速推', '标准', '伊内丝');
  assert.equal(shortLayout.lines.length, 1);
  assert.equal(shortLayout.inlineCapsules, true);
  assert.equal(shortLayout.extraH, 0);

  const mediumLayout = computeTitleLayout(
    mockCtx,
    '精准维什戴尔阿戈尔不屈双核转职后期高上限稳吃超长单行标题名称专用二次测量测试长度补充字符对齐检查',
    '标准 · 长线运营',
    '迷迭香策略家超长署名测试文本',
  );
  assert.equal(mediumLayout.lines.length, 1);
  assert.equal(mediumLayout.inlineCapsules, false);
  assert.equal(mediumLayout.extraH, 36);

  const longLayout = computeTitleLayout(
    mockCtx,
    '极长跨越多行标题测试精准维什戴尔阿戈尔不屈卡西米尔拉特兰深海全图通用稳定吃鸡超强运营阵容模板攻略终极完整教学与多核变阵全阶段详解',
    '绝境 · 多核转换',
    '维什戴尔',
  );
  assert.ok(longLayout.lines.length >= 2);
  assert.equal(longLayout.inlineCapsules, false);
  assert.equal(longLayout.extraH, (longLayout.lines.length - 1) * 26 + 36);

  // 超长策略家署名时优先换行/多行包裹完整渲染，不跳过绘制且预留 extraH
  const nextRowStrat = '维什戴尔阿戈尔深海卡西米尔乌萨斯不屈精准迅捷远见调和奇迹投资人全能策略家超长署名文本完整渲染测试验证绝不截断也不静默跳过绘制超出当前行宽自动折行换行检查';
  const stratNextRowLayout = computeTitleLayout(mockCtx, '短标题', '高难上限', nextRowStrat);
  assert.equal(stratNextRowLayout.inlineCapsules, false);
  assert.equal(stratNextRowLayout.stratOnNextLine, true);
  assert.equal(stratNextRowLayout.stratLines.join(''), `策略家：${nextRowStrat}`);
  assert.ok(stratNextRowLayout.extraH > 36);

  const ultraLongStrat = nextRowStrat + '追加测试字段确保即使缩放到最小字号仍超过单行上限从而触发多行完整折行包裹绘制绝不丢字';
  const stratOverflowLayout = computeTitleLayout(
    mockCtx,
    '短标题',
    '高难上限',
    ultraLongStrat,
  );
  assert.equal(stratOverflowLayout.inlineCapsules, false);
  assert.equal(stratOverflowLayout.stratOnNextLine, true);
  assert.ok(stratOverflowLayout.stratLines.length >= 2);
  assert.equal(stratOverflowLayout.stratLines.join(''), `策略家：${ultraLongStrat}`);
  assert.ok(stratOverflowLayout.extraH > stratNextRowLayout.extraH);

  // 一图流标题/策略家剥离【推导】前缀，且导出文件名 slug 限长 <= 48 字符
  let derivedLineup = w.createDefaultWorkshopLineup(catalog);
  derivedLineup = {
    ...derivedLineup,
    title: '【推导】超长标题导出测试一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥',
    strategist: '[推导] 维什戴尔',
  };
  const derivedSections = extractInfographicSections(derivedLineup, { includeMap: false }, catalog);
  assert.ok(!derivedSections.title.includes('【推导】'));
  assert.equal(derivedSections.strategist, '维什戴尔');
  const exportName = buildInfographicFilename(derivedSections.title);
  assert.ok(exportName.endsWith('-一图流攻略.png'));
  const slugPart = exportName.slice(0, -'-一图流攻略.png'.length);
  assert.ok(slugPart.length > 0 && slugPart.length <= 48, `slug length=${slugPart.length}`);
});

test('terminal stage anchors global alliances, heals stale earlier-stage snapshots, and hides unactivated filler bonds', () => {
  let l = w.createDefaultWorkshopLineup(catalog);
  const earlyId = l.stages[0].id;
  const finalId = l.stages[2].id;

  // Populate final stage with 5 阿戈尔 + 3 不屈 + 1 坚守 + 1 突袭 + 1 卡西米尔
  for (const name of ['风丸', '乌尔比安', '幽灵鲨', '深巡', '斯卡蒂', '砾', '克莱门莎']) {
    l = w.addUnitToStage(l, finalId, name, catalog).lineup;
  }
  assert.equal(l.alliances.find(a => a.name === '阿戈尔')?.count, 5);
  assert.equal(l.alliances.find(a => a.name === '不屈')?.count, 3);

  // Editing an earlier stage must NOT overwrite global terminal alliances
  l = w.addUnitToStage(l, earlyId, '折桠', catalog).lineup;
  assert.equal(l.alliances.find(a => a.name === '阿戈尔')?.count, 5);
  assert.equal(l.alliances.find(a => a.name === '不屈')?.count, 3);

  // Legacy comp whose saved alliances accidentally captured an earlier stage is healed to terminal stage
  const staleLineup: w.WorkshopLineup = {
    ...l,
    alliances: w.computeLineupAlliances(l, earlyId, catalog),
  };
  const guide = w.workshopLineupToMetaCompGuide(staleLineup, catalog);
  assert.ok(guide.covenants.some(c => c.startsWith('5阿戈尔')));
  assert.ok(guide.covenants.some(c => c.startsWith('3不屈')));
  // Unactivated 1-count fillers (1坚守, 1突袭, 1卡西米尔) are hidden automatically
  assert.ok(!guide.covenants.some(c => c.includes('坚守') || c.includes('突袭') || c.includes('卡西米尔')));
  assert.equal(guide.phases[2].covenantTarget.includes('1坚守'), false);
  assert.equal(guide.phases[2].covenantTarget.includes('1突袭'), false);
  assert.ok(guide.phases[2].covenantTarget.includes('5阿戈尔'));
  assert.ok(guide.phases[2].covenantTarget.includes('3不屈'));
});

test('unactivated assist-only required covenants are hidden while regular required and activated covenants remain visible', () => {
  // 1. 终盘 5阿戈尔 + 3不屈 + 1砾(卡西米尔刚需) + 1国度(外援, 乌萨斯刚需) 且 banPolicy.coreCovenants 含 乌萨斯
  let l = w.createDefaultWorkshopLineup(catalog);
  const finalId = l.stages.at(-1)!.id;
  for (const name of ['风丸', '乌尔比安', '幽灵鲨', '深巡', '斯卡蒂', '砾', '克莱门莎', '国度']) {
    l = w.addUnitToStage(l, finalId, name, catalog).lineup;
  }
  assert.equal(catalog.operatorByName.get('国度')?.isAssist, true);
  l = w.toggleAllianceRequired(l, '卡西米尔');
  l = w.toggleAllianceRequired(l, '乌萨斯');

  const assistOnly = w.getAssistOnlyAllianceNames(l, finalId, catalog);
  assert.ok(assistOnly.has('乌萨斯'));
  assert.ok(!assistOnly.has('卡西米尔'));

  const withPolicy: w.WorkshopLineup = {
    ...l,
    banPolicy: {
      strictCoreOnly: true,
      criticalOperators: ['砾'],
      coreCovenants: ['阿戈尔', '不屈', '卡西米尔', '乌萨斯'],
    },
  };
  const guide = w.workshopLineupToMetaCompGuide(withPolicy, catalog);
  assert.ok(!guide.covenants.some(c => c.includes('乌萨斯')));
  assert.ok(guide.covenants.some(c => c.startsWith('5阿戈尔')));
  assert.ok(guide.covenants.some(c => c.startsWith('3不屈')));
  assert.ok(guide.covenants.includes('1卡西米尔（刚需）'));

  assert.ok(!guide.cardCovenants?.some(c => c.includes('乌萨斯')));
  assert.ok(guide.cardCovenants?.some(c => c.startsWith('5阿戈尔')));
  assert.ok(guide.cardCovenants?.some(c => c.startsWith('3不屈')));
  assert.ok(guide.cardCovenants?.includes('1卡西米尔（刚需）'));

  const finalTarget = guide.phases.at(-1)!.covenantTarget;
  assert.ok(!finalTarget.includes('乌萨斯'));
  assert.ok(finalTarget.includes('5阿戈尔'));
  assert.ok(finalTarget.includes('3不屈'));
  assert.deepEqual(guide.banPolicy, withPolicy.banPolicy);

  const sections = extractInfographicSections(withPolicy, {}, catalog);
  assert.ok(!sections.coreAlliances.some(a => a.name === '乌萨斯'));
  assert.deepEqual(
    sections.coreAlliances.map(a => [a.name, a.count, a.required]),
    [['阿戈尔', 5, true], ['不屈', 3, false], ['卡西米尔', 1, true]],
  );

  // Even when banPolicy.coreCovenants only names 乌萨斯, strict filtering falls back without leaking 乌萨斯
  const assistOnlyPolicy: w.WorkshopLineup = {
    ...l,
    banPolicy: { strictCoreOnly: true, criticalOperators: ['砾'], coreCovenants: ['乌萨斯'] },
  };
  assert.ok(!w.workshopLineupToMetaCompGuide(assistOnlyPolicy, catalog).cardCovenants?.some(c => c.includes('乌萨斯')));
  assert.ok(!extractInfographicSections(assistOnlyPolicy, {}, catalog).coreAlliances.some(a => a.name === '乌萨斯'));

  // 2. 国度 + 2 名常规乌萨斯干员凑齐 3乌萨斯（已激活）时正常显示；1门槛盟约（独行/调和）同样保留
  let activated = w.createDefaultWorkshopLineup(catalog);
  const activatedFinalId = activated.stages.at(-1)!.id;
  for (const name of ['国度', '烈夏', '真理']) {
    activated = w.addUnitToStage(activated, activatedFinalId, name, catalog).lineup;
  }
  activated = {
    ...activated,
    banPolicy: { strictCoreOnly: true, criticalOperators: [], coreCovenants: ['乌萨斯'] },
  };
  const activatedGuide = w.workshopLineupToMetaCompGuide(activated, catalog);
  assert.ok(activatedGuide.covenants.some(c => c.startsWith('3乌萨斯')));
  assert.ok(activatedGuide.cardCovenants?.some(c => c.startsWith('3乌萨斯')));
  assert.ok(activatedGuide.phases.at(-1)!.covenantTarget.includes('3乌萨斯'));
  assert.ok(extractInfographicSections(activated, {}, catalog).coreAlliances.some(a => a.name === '乌萨斯' && a.count === 3));
  assert.deepEqual(
    w.filterDisplayAlliances(
      [{ name: '独行', count: 1, required: false }, { name: '调和', count: 1, required: false }],
      catalog,
      { includeRequired: true, assistOnlyNames: new Set(['独行']) },
    ).map(a => a.name),
    ['独行', '调和'],
  );

  // 3. 终盘仅有外援 国度 单独上阵时，filterDisplayAlliances 兜底也不泄漏 1乌萨斯，而常规未激活盟约照常兜底
  let soloAssist = w.createDefaultWorkshopLineup(catalog);
  const soloFinalId = soloAssist.stages.at(-1)!.id;
  soloAssist = w.addUnitToStage(soloAssist, soloFinalId, '国度', catalog).lineup;
  const soloAssistOnly = w.getAssistOnlyAllianceNames(soloAssist, soloFinalId, catalog);
  assert.deepEqual([...soloAssistOnly], ['乌萨斯']);
  assert.deepEqual(w.filterDisplayAlliances(soloAssist.alliances, catalog, { includeRequired: true, assistOnlyNames: soloAssistOnly }), []);
  soloAssist = w.toggleAllianceRequired(soloAssist, '乌萨斯');
  assert.deepEqual(w.filterDisplayAlliances(soloAssist.alliances, catalog, { includeRequired: true, assistOnlyNames: soloAssistOnly }), []);
  const soloGuide = w.workshopLineupToMetaCompGuide(soloAssist, catalog);
  assert.deepEqual(soloGuide.covenants, []);
  assert.equal(soloGuide.cardCovenants, undefined);
  assert.equal(soloGuide.phases.at(-1)!.covenantTarget, '');
  assert.deepEqual(extractInfographicSections(soloAssist, {}, catalog).coreAlliances, []);

  let mixedUnactivated = w.addUnitToStage(soloAssist, soloFinalId, '砾', catalog).lineup;
  const mixedAssistOnly = w.getAssistOnlyAllianceNames(mixedUnactivated, soloFinalId, catalog);
  assert.deepEqual(
    w.filterDisplayAlliances(mixedUnactivated.alliances, catalog, { includeRequired: false, assistOnlyNames: mixedAssistOnly }).map(a => a.name),
    ['卡西米尔', '不屈'],
  );
});

test('调和 boosts every present core covenant by +1 in workshop stages and 独行 activates strictly at count === 1', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const [earlyStage, , finalStage] = lineup.stages;
  // Early transitional stage without 调和 has 折桠 (乌萨斯)
  lineup = w.addUnitToStage(lineup, earlyStage.id, '折桠', catalog).lineup;
  // Final stage has exact 魔王 + 锏 (变形同构体 + 维式重锤) + 薇薇安娜 combo
  lineup = w.addUnitToStage(lineup, finalStage.id, '魔王', catalog).lineup;
  lineup = w.addUnitToStage(lineup, finalStage.id, '锏', catalog).lineup;
  lineup = w.addUnitToStage(lineup, finalStage.id, '薇薇安娜', catalog).lineup;
  lineup = w.toggleEquipOnUnit(lineup, finalStage.id, '锏', w.SHAPESHIFTER_EQUIP_NAME, catalog);
  lineup = w.toggleEquipOnUnit(lineup, finalStage.id, '锏', '维式重锤', catalog);

  const stageMap = Object.fromEntries(
    w.computeLineupAlliances(lineup, finalStage.id, catalog).map(a => [a.name, { count: a.count, required: a.required }]),
  );
  assert.deepEqual(stageMap, {
    调和: { count: 1, required: false },
    卡西米尔: { count: 3, required: true },
    谢拉格: { count: 2, required: false },
    莱塔尼亚: { count: 3, required: true },
    维多利亚: { count: 2, required: false },
    奥术: { count: 1, required: false },
  });

  // Explicit override remains sticky across subsequent edits
  lineup = w.toggleAllianceRequired(lineup, '卡西米尔');
  assert.equal(lineup.alliances.find(a => a.name === '卡西米尔')?.required, false);
  lineup = w.toggleAllianceRequired(lineup, '卡西米尔');
  assert.equal(lineup.alliances.find(a => a.name === '卡西米尔')?.required, true);

  // computeAllStagesAlliances applies harmony boost to cores co-occurring with 调和, not isolated early-stage 乌萨斯
  const allMap = Object.fromEntries(w.computeAllStagesAlliances(lineup, catalog).map(a => [a.name, a.count]));
  assert.equal(allMap['卡西米尔'], 3);
  assert.equal(allMap['莱塔尼亚'], 3);
  assert.equal(allMap['谢拉格'], 2);
  assert.equal(allMap['维多利亚'], 2);
  assert.equal(allMap['调和'], 1);
  assert.equal(allMap['奥术'], 1);
  assert.equal(allMap['乌萨斯'], 1);

  const guide = w.workshopLineupToMetaCompGuide(lineup, catalog);
  assert.deepEqual(guide.covenants, ['1调和', '3卡西米尔（刚需）', '3莱塔尼亚（刚需）']);

  // 独行 activates strictly when count === 1 (count === 2 is inactive)
  assert.equal(w.isActivatedAlliance({ name: '独行', count: 0 }, catalog), false);
  assert.equal(w.isActivatedAlliance({ name: '独行', count: 1 }, catalog), true);
  assert.equal(w.isActivatedAlliance({ name: '独行', count: 2 }, catalog), false);
  assert.deepEqual(
    w.filterDisplayAlliances(
      [{ name: '独行', count: 2, required: false }, { name: '调和', count: 1, required: false }],
      catalog,
    ).map(a => a.name),
    ['调和'],
  );
});

test('matchCoreEquipments deduplicates short aliases and canonical equipment names by trapId', () => {
  // 1. 文本同时出现简称「弹射器」与全称「不屈弹射器」（以及「短刀」/「炎国短刀」、「重锤」/「维式重锤」）时仅保留 1 枚规范名称芯片
  let lineup = w.createDefaultWorkshopLineup(catalog);
  const s1Id = lineup.stages[0].id;
  lineup = w.addUnitToStage(lineup, s1Id, '砾', catalog).lineup;
  lineup = w.updateStageUnit(lineup, s1Id, '砾', {
    equips: ['弹射器', '不屈弹射器★', '对讲机'],
    note: '前期先挂弹射器与短刀，后期换炎国短刀',
  }, catalog);
  lineup = w.updateStageMeta(lineup, s1Id, {
    gearNote: '优先合不屈弹射器，补维式重锤和简易通讯机',
  });
  lineup = {
    ...lineup,
    summary: {
      ...lineup.summary,
      gear: '核心出装：弹射器 + 不屈弹射器 + 重锤 + 维式重锤 + 短刀 + 炎国短刀 + 对讲机 + 简易通讯机',
    },
  };

  const matched = matchCoreEquipments(lineup, catalog);
  const names = matched.map(item => item.name);
  const catapultItems = matched.filter(item => item.name.includes('弹射器'));
  assert.equal(catapultItems.length, 1);
  assert.equal(catapultItems[0].name, '不屈弹射器');
  assert.equal(catapultItems[0].trapId, 'trap_1056_acarm056');

  const bladeItems = matched.filter(item => item.name.includes('短刀'));
  assert.equal(bladeItems.length, 1);
  assert.equal(bladeItems[0].name, '炎国短刀');
  assert.equal(bladeItems[0].trapId, 'trap_1040_acarm040');

  const hammerItems = matched.filter(item => item.name.includes('重锤'));
  assert.equal(hammerItems.length, 1);
  assert.equal(hammerItems[0].name, '维式重锤');
  assert.equal(hammerItems[0].trapId, 'trap_1041_acarm041');

  const radioItems = matched.filter(item => item.name.includes('对讲机') || item.name.includes('简易通讯机'));
  assert.equal(radioItems.length, 1);
  assert.equal(radioItems[0].name, '简易通讯机');
  assert.equal(radioItems[0].trapId, 'trap_1114_acarm114');

  assert.ok(!names.includes('弹射器'));
  assert.ok(!names.includes('短刀'));
  assert.ok(!names.includes('重锤'));
  assert.ok(!names.includes('对讲机'));

  // 2. 仅出现简称「弹射器」时也归一化为规范全称「不屈弹射器」
  let shortOnly = w.createDefaultWorkshopLineup(catalog);
  shortOnly = {
    ...shortOnly,
    summary: {
      ...shortOnly.summary,
      gear: '前期优先找弹射器和狙击镜',
    },
  };
  const shortMatched = matchCoreEquipments(shortOnly, catalog);
  assert.deepEqual(shortMatched.map(item => item.name), ['不屈弹射器', '精准狙击镜']);
});

test('workshop round rows render equal-width reset spacer on derived rows', () => {
  let lineup = w.createDefaultWorkshopLineup(catalog);
  lineup = w.updateWorkshopRound(lineup, 1, { instruction: '手动开局指令' });
  const workshopHtml = renderToStaticMarkup(createElement(LineupWorkshopView, {
    visible: true,
    defaultLineup: lineup,
  }));
  assert.equal((workshopHtml.match(/class="w-round-reset"/g) ?? []).length, 1);
  assert.equal((workshopHtml.match(/class="w-round-reset-spacer"/g) ?? []).length, 14);
});

test('3.1.2: buildWorkshopLineupFromReport generates valid 15-round 3-stage certified lineups (both roundLineups and legacy fallback)', async () => {
  const { readBattleReport } = await import('./battleReportData');
  const { buildWorkshopLineupFromReport, pickDefaultCloneSeat } = await import('./WorkshopCloneFromReportModal');
  const { validLineup } = await import('../shared/lineupSchema');

  // Find 3 real deployable tiles on bf-05 so encoded positions land cleanly inside map bounds
  const bf05 = catalog.maps.find(m => m.id === 'bf-05')!;
  assert.ok(bf05);
  const deployableTiles = bf05.tiles.flatMap((row, y) =>
    row.map((tile, x) => ({ x, y, tile })),
  ).filter(t => w.isTileDeployable(t.tile));
  assert.ok(deployableTiles.length >= 3);
  const encodePos = (x: number, y: number) => (((5 - y) << 16) | (x + 2));

  const richReport = readBattleReport({
    capture: { match: 960, round: 15, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', stage_id: 'act3autochess_m05', boss_id: 'boss_1', hidden_boss_id: 'boss_8' },
    defeated_boss_rounds: [14, 15],
    players: { 1: '本机一号', 2: '队友二号', 3: '队友三号', 4: 'MVP四号' },
    rounds: {
      15: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 33_000_000,
        boss_status: 'settlement',
        boss_damage: { 1: 8_000_000, 2: 4_000_000, 3: 2_747_000, 4: 18_253_000 },
      },
    },
    round_lineups: {
      2: {
        4: {
          shop_level: 2,
          deployed: [
            { name: '砾', char_id: 'char_237_gravel', tier: 2, is_golden: false, equip_names: [] },
            { name: '折桠', char_id: 'char_4144_zya', tier: 1, is_golden: false, equip_names: [] },
          ],
          bench: [],
          active_bonds: [],
        },
      },
      7: {
        4: {
          shop_level: 4,
          deployed: [
            { name: '砾', char_id: 'char_237_gravel', tier: 2, is_golden: false, equip_names: [] },
            { name: '灰喉', char_id: 'char_367_swllow', tier: 3, is_golden: true, equip_names: ['精准狙击镜'] },
            { name: '艾丽妮', char_id: 'char_4009_irene', tier: 5, is_golden: false, equip_names: ['炎国短刀'] },
          ],
          bench: [],
          active_bonds: [{ bond_id: 'preciShip', name: '精准', count: 2, stacks: 0, active: true }],
        },
      },
      14: {
        4: {
          shop_level: 6,
          deployed: [
            { name: '艾丽妮', char_id: 'char_4009_irene', tier: 5, is_golden: true, position: encodePos(deployableTiles[0].x, deployableTiles[0].y), pos_meta: [1, 1], equip_names: ['炎国短刀'] },
            { name: '斥罪', char_id: 'char_4065_judge', tier: 5, is_golden: true, position: encodePos(deployableTiles[1].x, deployableTiles[1].y), pos_meta: [2, 1], equip_names: ['维式重锤'] },
            { name: '温蒂', char_id: 'char_400_weedy', tier: 5, is_golden: false, position: encodePos(deployableTiles[2].x, deployableTiles[2].y), pos_meta: [0, 1], equip_names: [] },
          ],
          bench: ['砾'],
          active_bonds: [{ bond_id: 'siracusaShip', name: '叙拉古', count: 4, stacks: 120, active: true }],
        },
      },
    },
    lineups: {
      4: {
        round: 15,
        shop_level: 6,
        strategist: '维什戴尔',
        piece_count: 4,
        deployed_count: 3,
        deployed: [
          { inst_id: 1, char_id: 'char_4009_irene', name: '艾丽妮', tier: 5, is_golden: true, skill_index: 3, uniequip_id: 'uniequip_002_irene', equip_ids: [801], position: encodePos(deployableTiles[0].x, deployableTiles[0].y), pos_meta: [1, 1] },
          { inst_id: 2, char_id: 'char_4065_judge', name: '斥罪', tier: 5, is_golden: true, skill_index: 2, uniequip_id: 'uniequip_002_judge', equip_ids: [802], position: encodePos(deployableTiles[1].x, deployableTiles[1].y), pos_meta: [2, 1] },
          { inst_id: 3, char_id: 'char_400_weedy', name: '温蒂', tier: 5, is_golden: false, skill_index: 3, uniequip_id: 'uniequip_003_weedy', equip_ids: [], position: encodePos(deployableTiles[2].x, deployableTiles[2].y), pos_meta: [0, 1] },
        ],
        bench: [
          { inst_id: 4, char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false, equip_ids: [] },
        ],
        equips: [
          { inst_id: 801, identifier: 1, chess_id: '', trap_id: 'trap_1040_acarm040', name: '炎国短刀', tier: 3, is_golden: true, item_type: 'EQUIP' },
          { inst_id: 802, identifier: 2, chess_id: '', trap_id: 'trap_1041_acarm041', name: '维式重锤', tier: 2, is_golden: false, item_type: 'EQUIP' },
        ],
        shop_goods: [],
        squad: [],
      },
    },
  });

  assert.equal(pickDefaultCloneSeat(richReport, catalog), 4);
  const cloned = buildWorkshopLineupFromReport(richReport, 4, { catalog });
  assert.equal(validLineup(cloned), true, 'cloned lineup must strictly pass validLineup()');
  assert.equal(w.validateWorkshopLineup(cloned).valid, true, 'cloned lineup must pass validateWorkshopLineup()');
  assert.equal(cloned.stages.length, 3);
  assert.equal(cloned.stages[0].startRound, 1);
  assert.equal(cloned.stages[2].endRound, 15);
  assert.equal(cloned.rounds.length, 15);
  assert.equal(cloned.rounds[1].level, 2);
  assert.equal(cloned.rounds[6].level, 4);
  assert.equal(cloned.rounds[13].level, 6);
  const irene = cloned.stages[2].units.find(u => u.opId === '艾丽妮')!;
  assert.equal(irene.skill, 3);
  assert.equal(irene.module, 'Y');
  assert.equal(irene.elite, 2);
  assert.deepEqual(irene.equips, ['炎国短刀']);
  assert.equal(cloned.mapPositions['bf-05'][0].placements.length, 3);
  assert.match(cloned.strategistNote, /【PRTS实局认证】.*R15 隐藏首领.*单人削血 55% \(1,825\.3万\)/);
  assert.match(cloned.summary.tempo, /【PRTS实局认证】/);

  // Legacy history report WITHOUT roundLineups gracefully derives 3 stages by tier and passes validation
  const legacyReport = readBattleReport({
    capture: { match: 961, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '历史测试席' },
    rounds: { 14: { phase: 'settle', self_leaks: 0 } },
    lineups: {
      1: {
        round: 14,
        shop_level: 5,
        deployed: [
          { inst_id: 1, char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false },
          { inst_id: 2, char_id: 'char_367_swllow', name: '灰喉', tier: 3, is_golden: false },
          { inst_id: 3, char_id: 'char_4009_irene', name: '艾丽妮', tier: 5, is_golden: true, skill_index: 3, uniequip_id: 'uniequip_002_irene' },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
  });
  const legacyCloned = buildWorkshopLineupFromReport(legacyReport, 1, { catalog });
  assert.equal(validLineup(legacyCloned), true, 'legacy fallback lineup must pass validLineup()');
  assert.equal(w.validateWorkshopLineup(legacyCloned).valid, true, 'legacy fallback lineup must pass validateWorkshopLineup()');
  assert.ok(legacyCloned.stages[0].units.some(u => u.opId === '砾'));
  assert.equal(legacyCloned.stages[2].units.length, 3);
});

test('旧 WebView 缺少 structuredClone 时仍能独立构造赛季目录和阵容数据', async () => {
  const { clonePlainData } = await import('../shared/clonePlainData');
  const original = globalThis.structuredClone;
  try {
    Reflect.deleteProperty(globalThis, 'structuredClone');
    const a = buildSeasonCatalog();
    const b = buildSeasonCatalog();
    assert.ok(a.maps.length && a.operators.length);
    assert.notEqual(a.maps[0].boardQuad, b.maps[0].boardQuad);
    const input = { stages: [{ units: [{ name: '测试' }] }] };
    const draft = clonePlainData(input);
    draft.stages[0].units[0].name = '编辑后';
    assert.equal(input.stages[0].units[0].name, '测试');
  } finally { globalThis.structuredClone = original; }
});
