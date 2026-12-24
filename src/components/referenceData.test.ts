// 青逝痕 Tenkinoko 制作
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { META_COMPS, SUB_COVENANT_GUIDES, TRANSFER_ITEM_RECIPES } from '../data/strongholdData';
import { AEGIR_HUNTERS_ID, AEGIR_PITH_ID } from '../data/aegirErosion';
import { BOSS_ENCOUNTERS } from '../data/bossEncounterData';
import { NGA_COMMUNITY_COMPS } from '../data/ngaCommunityComps';
import { recommendedSkill } from './guidePresentation';
import { evaluateCompUnderBans, getRecommendedPaceForRound, isCovenantRecommendedForComp } from '../utils/tacticalLogic';
import { baseTalentsFor, covenantEffects, modeOperators, operatorAbilities, reference, referenceNames, strategiesFor, trainingState } from './referenceData';

test('Every named lineup operator has offline abilities, skill levels and covenant effects', () => {
  assert.equal(Object.keys(modeOperators).length, 144);
  assert.equal(Object.keys(operatorAbilities).length, 213);
  assert.equal(Object.keys(covenantEffects).length, 26);
  assert.equal(META_COMPS.length, 40);
  for (const [name, count] of [['诗怀雅', 2], ['截云', 2], ['镜匠', 2], ['莫菲丝', 3]] as const) {
    const ability = operatorAbilities[name];
    assert.deepEqual(referenceNames(name), [name]);
    assert.ok(ability.trait.length && baseTalentsFor(name).length);
    assert.equal(ability.skills.length, count);
    for (const skill of ability.skills) {
      assert.deepEqual(skill.levels.map(row => row[0]), ['4', '7', '专精3']);
      assert.ok(skill.levels.every(row => row[1].trim()));
    }
    assert.doesNotMatch(JSON.stringify(ability), /<[@$]|<\/>|\{[^"{}]+\}/);
  }
  for (const retired of ['矩', '乌有']) {
    assert.equal(modeOperators[retired], undefined);
    assert.deepEqual(referenceNames(retired), [retired]);
  }
  for (const comp of META_COMPS) for (const phase of comp.phases) for (const op of [...phase.fieldOperators, ...phase.benchOperators]) {
    const names = referenceNames(op.name);
    assert(names.length, `${comp.id}: ${op.name}`);
    for (const name of names) {
      const ability = operatorAbilities[name];
      assert(ability.talents.length, name);
      assert(ability.skills.length, name);
      assert.equal(new Set(ability.skills.map(s => s.name)).size, ability.skills.length, name);
      for (const skill of ability.skills) for (const level of ['4', '7']) assert(skill.levels.some(row => row[0] === level && row[1]), `${name} ${skill.name} ${level}`);
      for (const cov of modeOperators[name]?.covenants || []) assert(covenantEffects[cov], cov);
    }
  }
  assert.deepEqual(referenceNames('任意一阶对子'), []);
  assert.deepEqual(referenceNames('暴躁铁皮'), ['暴躁铁皮']);
  assert.deepEqual(referenceNames('风絮/仇白'), ['风絮', '仇白']);
  assert.deepEqual(referenceNames('火陈'), ['赤刃明霄陈']);
  assert.deepEqual(referenceNames('假日威龙陈'), ['假日威龙陈']);
  assert.equal(modeOperators['赤刃明霄陈'], undefined);
  assert.equal(modeOperators['假日威龙陈'], undefined);
});

test('Mode training distinguishes first tiers, elite skill level and module conditions', () => {
  assert.deepEqual(trainingState(modeOperators['野鬃'], false), {promotion:1,level:55,skill:'4',module:0});
  assert.deepEqual(trainingState(modeOperators['承曦格雷伊'], true), {promotion:2,level:55,skill:'7',module:1});
  assert.deepEqual(trainingState(modeOperators['风絮'], false), {promotion:2,level:1,skill:'4',module:0});
  assert.deepEqual(trainingState(modeOperators['逻各斯'], true), {promotion:2,level:60,skill:'7',module:3});
  assert.equal(trainingState(undefined, true), null);
  assert.match(modeOperators['风絮'].normal, /16层/);
  assert.match(modeOperators['风絮'].elite, /32层/);
});

test('Renamed talents replace their earlier versions while unchanged talents remain', () => {
  assert.deepEqual(baseTalentsFor('砾',1).map(r=>r[0]),['快速部署']);
  assert.deepEqual(baseTalentsFor('砾',2).map(r=>r[0]),['小个子支援']);
  assert.deepEqual(baseTalentsFor('幽灵鲨',2).map(r=>r[0]),['深海再生力']);
  assert.deepEqual(baseTalentsFor('瑕光',2).map(r=>r[0]),['剑盾骑士','仁慈']);
  assert.deepEqual(baseTalentsFor('魔王',2).map(r=>r[0]),['过往尘埃','魔王残响']);
});

test('Strategy portraits resolve actual initiators and keep generic choices unassigned', () => {
  assert.equal(reference.strategies.length,61);
  for (const strategy of reference.strategies) assert(existsSync(new URL(`../../public${strategy.image}`, import.meta.url)),strategy.image);
  assert.deepEqual(strategiesFor('任意策略家'), []);
  assert.deepEqual(strategiesFor('杜遥夜（火陈外援）').map(s=>s.name), ['杜遥夜']);
  assert.deepEqual(strategiesFor('变形者集群(复奏) / 杰西卡').map(s=>s.name), ['变形者集群','杰西卡']);
  assert.deepEqual(strategiesFor('铃兰 · 御守之力').map(s=>s.title), ['御守之力']);
  const mechanist = META_COMPS.find(comp => comp.id === 'kjerag-mechanist-greyy')!;
  assert.deepEqual(strategiesFor(mechanist.strategist).map(s => s.title), ['精巧设计']);
});

test('New strategies stay separate with viable eight-slot main phases and Ban dependencies', () => {
  const bison=META_COMPS.find(c=>c.id==='yan-bison-shop-four')!;
  const suzuran=META_COMPS.find(c=>c.id==='suzuran-low-tier-acquisition')!;
  assert.equal(evaluateCompUnderBans(bison,{bannedCovenants:['炎'],bannedOperators:[]}).status,'blocked');
  assert.equal(evaluateCompUnderBans(suzuran,{bannedCovenants:[],bannedOperators:['承曦格雷伊']}).status,'blocked');
  assert.equal(evaluateCompUnderBans(suzuran,{bannedCovenants:['迅捷'],bannedOperators:[]}).status,'optimal');
  for(const comp of [bison,suzuran]) {
    assert(comp.phases.every(p=>p.fieldOperators.length<=8));
    assert.equal(comp.roundPace.length,15);
    if (comp === bison) {
      assert.deepEqual(comp.roundPace.slice(0,6).map(r=>r.tier),[1,1,2,3,3,4]);
      assert.match(comp.roundPace[4].action,/拜松/);
    }
    assert(comp.roundPace.slice(comp === bison ? 6 : 0).every(r=>r.action.startsWith('【推导】')));
    assert(isCovenantRecommendedForComp(SUB_COVENANT_GUIDES.find(c=>c.id==='sub-dexterous')!,comp));
    assert.equal(getRecommendedPaceForRound(comp,1).activePhaseName,comp.phases[0].phaseName);
    assert.equal(getRecommendedPaceForRound(comp,7).activePhaseName,comp.phases[1].phaseName);
    assert.equal(getRecommendedPaceForRound(comp,15).activePhaseName,comp.phases[2].phaseName);
  }
  assert(!suzuran.covenants.some(c=>/炎|投资人|迅捷/.test(c)));
});

test('NGA drafts keep distinct pivots and only recommend confirmed Ban-compatible routes', () => {
  for (const comp of NGA_COMMUNITY_COMPS) {
    assert.deepEqual(comp.roundPace.map(item => item.round), Array.from({ length: 15 }, (_, i) => i + 1));
    assert(comp.phases.every(phase => phase.fieldOperators.length <= 8));
    for (const image of [comp.imageUrl, comp.secondaryImageUrl]) {
      if (image) assert(existsSync(new URL(`../../public${image}`, import.meta.url)), image);
    }
  }
  const byId = (id: string) => NGA_COMMUNITY_COMPS.find(comp => comp.id === id)!;
  const bans = (id: string, bannedCovenants: string[], bannedOperators: string[] = []) =>
    evaluateCompUnderBans(byId(id), { bannedCovenants, bannedOperators });
  assert.equal(bans('kjerag-reprise-fast-four', ['迅捷']).status, 'optimal');
  assert.equal(bans('kjerag-suzuran-snowhunter', ['迅捷']).status, 'viable');
  assert.equal(bans('yan-bison-victoria-research', [], ['赤刃明霄陈']).status, 'blocked');
  assert.equal(bans('yan-bison-victoria-research', [], ['假日威龙陈']).status, 'viable');
  assert.equal(bans('sargon-victoria-mechanist', ['精准', '奥术']).status, 'viable');
  const papyrus = byId('papyrus-pairs-pivot');
  assert.equal(bans(papyrus.id, ['莱塔尼亚', '萨尔贡']).status, 'blocked');
  assert.equal(bans(papyrus.id, ['萨尔贡']).status, 'viable');
  assert.equal(getRecommendedPaceForRound(papyrus, 15).activePhaseName, papyrus.phases[1].phaseName);
  assert.match(papyrus.roundPace[7].action, /唯一一次/);
  assert.match(papyrus.roundPace[8].action, /剩余/);
});

test('Boss encounter references omit unconfigured hidden variants', () => {
  assert.equal(BOSS_ENCOUNTERS.length, 10);
  assert.equal(BOSS_ENCOUNTERS.filter(item => item.rounds[15]).length, 6);
  assert.equal(BOSS_ENCOUNTERS.find(item => item.name === '矩兽')?.rounds[15], undefined);
  assert.equal(BOSS_ENCOUNTERS.find(item => item.name === '假想敌：铳')?.rounds[15]?.stats[0], 8073000);
  const rounds = (id: string) => BOSS_ENCOUNTERS.find(item => item.id === id)!.rounds;
  assert.deepEqual(rounds('enemy_9032_aclionk')[14].stats, [5827500, 820, 1030, 20, 8.2, 0]);
  assert.deepEqual(rounds('enemy_1521_dslily')[14].stats.slice(1, 4), [480, 500, 40]);
  assert.deepEqual(rounds('enemy_9033_acdeer')[14].stats.slice(1, 4), [650, 500, 35]);
  assert.equal(rounds('enemy_2124_dyjsfg')[14].stats[1], 655);
  for (const wave of Object.values(rounds('enemy_9029_acfnc'))) {
    assert.deepEqual(wave.attendants[0].slice(0, 4), ['乌萨斯突击者队长', '固定随行', 3, 6]);
  }
  const parts = rounds('enemy_9021_acduml')[15]!.attendants.filter(row => row[5] === '次');
  assert.deepEqual(parts.map(row => [row[1], row[2], row[3], row[4][0]]), [['固定随行', 2, 0, 10], ['领袖部件', 0, 4, 10]]);
});

test('Aegir strategies have separate operating plans and manual terminal phases', () => {
  const pith = META_COMPS.find(comp => comp.id === AEGIR_PITH_ID)!;
  const gladiia = META_COMPS.find(comp => comp.id === AEGIR_HUNTERS_ID)!;
  assert.deepEqual(strategiesFor(pith.strategist).map(s => s.name), ['Pith']);
  assert.deepEqual(strategiesFor(gladiia.strategist).map(s => s.name), ['歌蕾蒂娅']);
  assert.deepEqual([2, 4, 6, 8, 10].map(round => getRecommendedPaceForRound(gladiia, round).recommendedTier), [2, 3, 4, 5, 6]);
  assert.match(gladiia.roundPace[5].action, /四本开调度/);
  assert(!pith.roundPace.some(item => /四本开调度/.test(item.action)));
  for (const comp of [pith, gladiia]) {
    assert.deepEqual(comp.roundPace.map(item => item.round), Array.from({ length: 15 }, (_, i) => i + 1));
    assert.equal(getRecommendedPaceForRound(comp, 15).activePhaseName, comp.phases[1].phaseName);
    assert.equal(recommendedSkill(comp.id, '克莱门莎'), 2);
    assert.equal(recommendedSkill(comp.id, '魔王'), 2);
    assert.equal(evaluateCompUnderBans(comp, { bannedCovenants: ['阿戈尔'], bannedOperators: [] }).status, 'blocked');
    assert.equal(evaluateCompUnderBans(comp, { bannedCovenants: ['精准', '奥术'], bannedOperators: [] }).score, 100);
    assert.equal(evaluateCompUnderBans(comp, { bannedCovenants: ['灵巧', '突袭'], bannedOperators: [] }).status, 'viable');
  }
});

test('TRANSFER_ITEM_RECIPES strictly match active V3_1_1 operators and real equipment-granting traits', () => {
  const enc = JSON.parse(readFileSync(new URL('../data/pactEncyclopediaData.json', import.meta.url), 'utf8')) as {
    operators: Array<{ name: string; normalDesc?: string; eliteDesc?: string; isHidden?: boolean }>;
    weapons: Array<{ name: string; tier: number; giveBond?: string }>;
  };
  const romans = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
  const activeOps = enc.operators.filter(op => !op.isHidden);
  const activeMap = new Map(activeOps.map(op => [op.name, op]));
  const weaponMap = new Map(enc.weapons.map(w => [w.name, w]));

  for (const recipe of TRANSFER_ITEM_RECIPES) {
    const weapon = weaponMap.get(recipe.baseEquipmentName);
    assert.ok(weapon, `missing V3_1_1 weapon ${recipe.baseEquipmentName}`);
    assert.equal(romans[weapon.tier], recipe.equipmentTier, `tier mismatch on ${recipe.baseEquipmentName}`);
    assert.equal(weapon.giveBond, recipe.targetCovenant, `bond mismatch on ${recipe.baseEquipmentName}`);
    for (const giverName of recipe.freeSourceOperators) {
      const op = activeMap.get(giverName);
      assert.ok(op, `freeSourceOperator ${giverName} is not in active V3_1_1 pool`);
      const fullDesc = `${op.normalDesc ?? ''} ${op.eliteDesc ?? ''}`;
      assert.ok(fullDesc.includes(recipe.baseEquipmentName), `${giverName} does not grant ${recipe.baseEquipmentName} in V3_1_1`);
    }
    for (const recipName of recipe.bestRecipients) {
      assert.ok(activeMap.has(recipName), `bestRecipient ${recipName} is not in active V3_1_1 pool`);
    }
  }
});
