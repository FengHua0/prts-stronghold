import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createEquipScanner, isDefaultEquip } from '../src/shared/equipCaveat';
import { validate, readJSON } from '../scripts/validate-mechanisms.mts';
import { getActiveSeasonCatalog } from '../src/data/seasonCatalog';
import { GENERIC_LOADOUT_FALLBACK, loadoutSummary, visibleLoadoutSummary } from '../src/components/guidePresentation';
import { createDefaultWorkshopLineup, workshopLineupToMetaCompGuide } from '../src/desktop/lineupWorkshopModel';
import { deriveCompShopTargets, extractCanonicalEquipNamesFromTexts } from '../src/desktop/shopTargetStore';
import { buildStaticCompGuideTacticalBrief } from '../src/desktop/compGuideTacticalBrief';
import { evaluateCompUnderBans } from '../src/utils/tacticalLogic';

const assetHook = `export async function load(url, context, next) {
  if (/\\.(css|webp|png|jpe?g|svg|woff2)$/.test(url.split('?')[0])) {
    return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(url) };
  }
  return next(url, context);
}`;
register(`data:text/javascript;base64,${Buffer.from(assetHook).toString('base64')}`, import.meta.url);
const { extractCompFeaturedEquips } = await import('../src/plaza/WebCompCard');
const { MobileGuide } = await import('../src/mobile/MobileGuide');

const scan = createEquipScanner(['维式重锤', '终极维式重锤', '源石溶剂', '可靠怀表', '不退者之盾']);

test('最长词消歧不改变命中顺序，否定不跨分句或吞掉后续正向推荐', () => {
  const hits = scan('可靠怀表，不带【终极维式重锤】；不带源石溶剂、维式重锤。后期带源石溶剂。');
  assert.deepEqual(hits.map(h => [h.name, h.caveat]), [
    ['可靠怀表', 'plain'], ['终极维式重锤', 'deny'], ['源石溶剂', 'deny'],
    ['维式重锤', 'deny'], ['源石溶剂', 'plain'],
  ]);
  assert.deepEqual(hits.filter(h => isDefaultEquip(h.caveat)).map(h => h.name), ['可靠怀表', '源石溶剂']);
});

test('条件佩戴与佩戴后卸下不同，不能误伤前一件默认装', () => {
  for (const text of [
    '源石溶剂看治疗余量再装', '后排能接线再带源石溶剂', '源石溶剂（条件：治疗有余，默认不带）',
    '源石溶剂会持续掉血，治疗紧张时先不带。', '治疗充足才装源石溶剂',
  ]) assert.equal(scan(text)[0].caveat, 'conditional', text);
  assert.equal(scan('续航不足时不带持续掉血的源石溶剂')[0].caveat, 'deny');
  assert.deepEqual(scan('不退者之盾防晕，源石溶剂会持续掉血，吃紧时卸下。').map(h => h.caveat),
    ['plain', 'equipped-caveat']);
  assert.equal(scan('治疗吃紧时卸下源石溶剂')[0].caveat, 'equipped-caveat');
  assert.equal(scan('不退者之盾防晕，治疗吃紧时不带源石溶剂')[0].caveat, 'plain');
  assert.deepEqual(createEquipScanner([])('任意装备'), []);
});

test('机制门禁按阶段比对装备名或 ID，不把卸装、长词或别的阶段算作冲突', () => {
  const [row] = readJSON(new URL('./fixtures/v311-mechanism-sample.json', import.meta.url));
  const [stage, later] = row.lineup.stages;
  const unit = stage.units[0];
  const solvent = getActiveSeasonCatalog().equips.find(e => e.name === '源石溶剂')!;
  for (const gearNote of ['不带源石溶剂', '源石溶剂看治疗余量再装', '源石溶剂（条件：治疗有余，默认不带）']) {
    stage.gearNote = gearNote;
    for (const token of [solvent.id, solvent.name]) {
      unit.equips = [token];
      const conflicts = validate([row]).filter(i => i.rule === '装备条件冲突');
      assert.deepEqual(conflicts.map(i => i.field), [`${stage.id}.${unit.opId}.equips`]);
    }
  }
  later.gearNote = '不带源石溶剂';
  stage.gearNote = '源石溶剂会持续掉血，吃紧时卸下。';
  assert.deepEqual(validate([row]), []);
  stage.gearNote = '不带终极维式重锤';
  unit.equips = ['维式重锤'];
  assert.deepEqual(validate([row]), []);
});

const catalog = getActiveSeasonCatalog();
function officialLineup() {
  const lineup = createDefaultWorkshopLineup(catalog);
  lineup.id = 'plaza-skland-example';
  lineup.origin = 'plaza';
  lineup.summary.gear = '先给前排坚守盾牌。下一句放在详情。';
  return lineup;
}

test('官方首屏来自装备总述首句，不把阶段备注提为总述；有正文才隐藏通用提示', () => {
  const lineup = officialLineup();
  const guide = () => workshopLineupToMetaCompGuide(lineup, catalog);
  const mobile = () => renderToStaticMarkup(createElement(MobileGuide, {
    comp: guide(), round: 1, bans: { bannedOperators: [], bannedCovenants: [] }, ownedMap: {},
    roundSyncProgress: { current: { id: '', handled: '', synchronized: false, pending: null } },
    overlayMode: true, overlayTab: 'equip', seasonCatalog: catalog,
    onRound() {}, onToggleOwned() {}, onClearOwned() {}, onBack() {}, onOpenImage() {},
  }));
  assert.equal(loadoutSummary(guide()), '先给前排坚守盾牌。');
  assert.match(mobile(), /核心出装：<\/b>先给前排/);
  lineup.summary.gear = '长'.repeat(65);
  assert.equal(loadoutSummary(guide()), '长'.repeat(60));
  lineup.summary.gear = '';
  lineup.stages[0].gearNote = '改用可靠怀表';
  assert.equal(visibleLoadoutSummary(guide(), true), '');
  assert.doesNotMatch(mobile(), /核心出装：/);
  assert.equal(visibleLoadoutSummary(guide(), false), GENERIC_LOADOUT_FALLBACK);
  lineup.stages[0].gearNote = '';
  assert.match(mobile(), /按当前输出、生存与回转缺口补装备/);
  assert.equal(loadoutSummary({ ...guide(), id: 'plaza-community', authorId: 'u', authorNickname: '用户' }), GENERIC_LOADOUT_FALLBACK);
});

test('网页取工坊原槽：先核心再阶段、按槽位去重，不用长装备或总述填满余位', () => {
  const lineup = officialLineup();
  const first = lineup.stages[0];
  first.units = [
    { opId: '砾', isCore: false, tier: 2, skill: 1, equips: ['不屈弹射器'], note: '别带源石溶剂' },
    { opId: '雪猎', isCore: true, tier: 2, skill: 1, equips: ['可靠怀表'], note: '' },
  ];
  lineup.stages = [first, { ...first, id: 'late', name: '后期', units: [
    { ...first.units[1], equips: ['可靠怀表', '精准狙击镜'] },
  ] }];
  const comp = workshopLineupToMetaCompGuide(lineup, catalog);
  const featured = () => extractCompFeaturedEquips(comp, catalog.equips).map(e => e.name);
  assert.deepEqual(featured(), ['可靠怀表', '精准狙击镜', '不屈弹射器']);
  Object.assign(comp.phases[0].fieldOperators[1], { equips: ['炎国短刀'] });
  assert.deepEqual(featured(), ['炎国短刀', '可靠怀表', '精准狙击镜', '不屈弹射器']);
});

test('网页、简报、商店的文本路径都在限额之前过滤条件装备，保留默认槽与两个 key', () => {
  const lineup = officialLineup();
  const stage = lineup.stages[0];
  stage.units = [{ opId: '砾', isCore: true, tier: 2, skill: 1, equips: [], note: '不带源石溶剂' }];
  stage.gearNote = '源石溶剂看治疗余量再装。可靠怀表（条件：有空位，默认不带）。炎国短刀、精准狙击镜。';
  lineup.summary.gear = '不带终极维式重锤。';
  const comp = workshopLineupToMetaCompGuide(lineup, catalog);
  const expected = ['炎国短刀', '精准狙击镜'];
  assert.deepEqual(extractCompFeaturedEquips(comp, catalog.equips).map(e => e.name), expected);
  assert.deepEqual(extractCanonicalEquipNamesFromTexts(comp.equipmentTips), expected);
  const bans = { bannedOperators: [], bannedCovenants: [] };
  const { featuredLoadouts } = buildStaticCompGuideTacticalBrief({
    comp, phaseIndex: 0, bans, catalog, evaluation: evaluateCompUnderBans(comp, bans),
  });
  assert.deepEqual(featuredLoadouts.map(i => i.kind === 'equip' && i.name), expected);
  for (const supplied of [undefined, featuredLoadouts]) {
    const targets = deriveCompShopTargets({ comp, workshopLineup: lineup, hasExplicitComp: true,
      productMode: 'full', round: 1, liveShopLevel: 6, featuredLoadouts: supplied, ...bans });
    assert.deepEqual(targets.filter(t => t.kind === 'equip').map(t => [t.name, t.mode]), expected.map(n => [n, 'key']));
  }
  stage.units[0].equips = ['坚守盾牌'];
  const targets = deriveCompShopTargets({ comp: workshopLineupToMetaCompGuide(lineup, catalog),
    workshopLineup: lineup, hasExplicitComp: true, productMode: 'full', round: 1, liveShopLevel: 6 });
  assert.deepEqual(targets.filter(t => t.kind === 'equip').map(t => [t.name, t.mode]),
    [['坚守盾牌', 'key'], ['炎国短刀', 'key'], ['精准狙击镜', 'track']]);
});

test('当前阶段的限制优先于总述和跨阶段简报，不挤占兜底名额，后期可恢复推荐', () => {
  const lineup = officialLineup();
  lineup.summary.gear = '源石溶剂、可靠怀表、炎国短刀、坚守盾牌。';
  lineup.stages[0].gearNote = '不带源石溶剂，升三本再买可靠怀表。';
  lineup.stages[1].units = [
    { opId: '砾', isCore: true, tier: 2, skill: 1, equips: ['源石溶剂', '可靠怀表'], note: '' },
  ];
  const comp = workshopLineupToMetaCompGuide(lineup, catalog);
  const bans = { bannedOperators: [], bannedCovenants: [] };
  const brief = (phaseIndex: number) => buildStaticCompGuideTacticalBrief({
    comp, phaseIndex, bans, catalog, evaluation: evaluateCompUnderBans(comp, bans),
  }).featuredLoadouts;
  const expected = ['炎国短刀', '坚守盾牌'];
  assert.deepEqual(brief(0).map(i => i.kind === 'equip' && i.name), expected);
  for (const workshopLineup of [lineup, undefined]) {
    for (const featuredLoadouts of [undefined, [], brief(1)]) {
      const targets = deriveCompShopTargets({ comp, workshopLineup, featuredLoadouts, round: 1,
        liveShopLevel: 6, hasExplicitComp: true, productMode: 'full', ...bans });
      assert.deepEqual(targets.filter(t => t.kind === 'equip').map(t => [t.name, t.mode]), expected.map(n => [n, 'key']));
    }
  }
  const later = deriveCompShopTargets({ comp, workshopLineup: lineup, round: 3, liveShopLevel: 3,
    hasExplicitComp: true, productMode: 'full', ...bans });
  assert.deepEqual(later.filter(t => t.kind === 'equip' && t.mode === 'key').map(t => t.name), ['源石溶剂', '可靠怀表']);
});
