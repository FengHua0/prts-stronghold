// 青逝痕 Tenkinoko 制作
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { COMMUNITY_COMPS } from '../data/communityComps';
import {
  ALL_BANNABLE_OPERATOR_NAMES,
  COVENANT_SEARCH_ALIASES,
  classifyBannedOperators,
  directionToRadians,
  evaluateCompUnderBans,
  extractConciseEffectBadges,
  filterCovenantGuides,
  getCovenantSearchTokens,
  getRecommendedPaceForRound,
  getStageRiskSummary,
  IMAGE3_DEFAULT_BAN_STATE,
  isCovenantRecommendedForComp,
  isInsideBossDangerZone,
  isOperatorUnavailableInMatch,
  matchCovenantsByQuery,
  matchesCovenantQuery,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
} from './tacticalLogic';
import {
  ALL_CORE_COVENANT_NAMES,
  ALL_SUB_COVENANT_NAMES,
  COVENANT_GUIDES,
  COVENANT_SHORT_DESCRIPTIONS,
  META_COMPS,
  type MetaCompGuide,
  SUB_COVENANT_GUIDES,
  TACTICAL_MAPS,
  TRANSFER_ITEM_RECIPES,
  BAN_SENSITIVE_OPERATORS,
} from '../data/strongholdData';
import { PRTS_OPERATOR_TIERS, resolveOperatorAvatars } from '../data/prtsAvatars';
import { DEFAULT_SOURCE_FILTER, filterAndSortEvaluations } from '../desktop/compFavorites';
import {
  cleanMd,
  extractPrepWarning,
  normalizeDisplayPunctuation,
  wrapTextAll,
} from '../desktop/lineupInfographic';
import { createDefaultWorkshopLineup, addUnitToStage, updateStageMeta, updateStageUnit } from '../desktop/lineupWorkshopModel';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';

test('directionToRadians maps Arknights arrows to exact yaw angles', () => {
  assert.deepEqual(directionToRadians('→'), { primaryYaw: 0, secondaryYaw: null });
  assert.deepEqual(directionToRadians('↓'), { primaryYaw: -Math.PI / 2, secondaryYaw: null });
  assert.deepEqual(directionToRadians('↑'), { primaryYaw: Math.PI / 2, secondaryYaw: null });
  assert.deepEqual(directionToRadians('←'), { primaryYaw: Math.PI, secondaryYaw: null });
  assert.deepEqual(directionToRadians('→↓'), { primaryYaw: 0, secondaryYaw: -Math.PI / 2 });
});

test('unowned terminal core operators reduce suitability and surface prototype replacement notices', () => {
  const bans = { bannedCovenants: [], bannedOperators: [], confirmed: true };
  const candidates = META_COMPS.map(comp => {
    const core = comp.phases.at(-1)?.fieldOperators.find(op => /核心|主C/i.test(op.role ?? ''));
    return { comp, core, baseline: evaluateCompUnderBans(comp, bans) };
  }).filter(item => item.core && item.baseline.score >= 70)
    .sort((a, b) => b.baseline.score - a.baseline.score);
  const selected = candidates[0];
  assert.ok(selected, 'expected a comp with a terminal core operator');

  const withoutOwnership = evaluateCompUnderBans(selected.comp, bans);
  const withOwnership = evaluateCompUnderBans(selected.comp, bans, {
    unownedOperators: [{ name: selected.core!.name, substituteName: 'Sharp' }],
  });
  assert.equal(withoutOwnership.unownedCoreOperators, undefined);
  assert.equal(withOwnership.score, Math.max(0, withoutOwnership.score - 20));
  assert.deepEqual(withOwnership.unownedCoreOperators, [{ name: selected.core!.name, substituteName: 'Sharp' }]);
  assert.match(withOwnership.statusLabel, /核心未拥有/);
  assert.ok(withOwnership.blockedReasons.some(reason =>
    reason.includes(selected.core!.name) && reason.includes('Sharp') && reason.includes('原型') && reason.includes('同特质'),
  ));
  assert.match(withOwnership.pivotAdvice, /同特质原型补位/);
  assert.equal(rankCompsByBanState([selected.comp], bans, {
    unownedOperators: [{ name: selected.core!.name, substituteName: 'Sharp' }],
  })[0].score, withOwnership.score);
});

test('isInsideBossDangerZone and getStageRiskSummary accurately analyze tactical layouts', () => {
  const desert1Boss = TACTICAL_MAPS[0].bossStage;
  assert.equal(isInsideBossDangerZone(6, 2, desert1Boss.bossDangerZone), true);
  assert.equal(isInsideBossDangerZone(3, 2, desert1Boss.bossDangerZone), false);

  const summary = getStageRiskSummary(desert1Boss);
  assert.equal(summary.totalOperators, 8);
  assert.equal(summary.defenderCount, 1);
  assert.equal(summary.medicCount, 1);
  assert.equal(summary.dpsCount, 6);
});

test('getRecommendedPaceForRound resolves exact round pace for Ursus Eunectes Gravel comp', () => {
  const ursusComp = META_COMPS[0];
  const r2 = getRecommendedPaceForRound(ursusComp, 2);
  assert.equal(r2.recommendedTier, 2);

  const r6 = getRecommendedPaceForRound(ursusComp, 6);
  assert.equal(r6.recommendedTier, 2);

  const r10 = getRecommendedPaceForRound(ursusComp, 10);
  assert.equal(r10.recommendedTier, 5);
});

test('filterCovenantGuides filters by current MetaComp priority covenants and user favorites', () => {
  const ursusGravelComp = META_COMPS[0]; // 3卡西米尔, 3乌萨斯
  assert.equal(
    isCovenantRecommendedForComp(COVENANT_GUIDES[0], ursusGravelComp),
    true
  ); // ursus
  assert.equal(
    isCovenantRecommendedForComp(COVENANT_GUIDES[1], ursusGravelComp),
    true
  ); // kazimierz
  assert.equal(
    isCovenantRecommendedForComp(COVENANT_GUIDES[2], ursusGravelComp),
    false
  ); // iberia

  const priorityOnly = filterCovenantGuides(COVENANT_GUIDES, {
    onlyCurrentCompPriority: true,
    activeComp: ursusGravelComp,
    onlyFavorites: false,
    favoriteIds: [],
  });
  assert.deepEqual(
    priorityOnly.map((c) => c.id),
    ['ursus', 'kazimierz']
  );

  const favAndPriority = filterCovenantGuides(COVENANT_GUIDES, {
    onlyCurrentCompPriority: true,
    activeComp: ursusGravelComp,
    onlyFavorites: true,
    favoriteIds: ['kazimierz', 'yan'],
  });
  assert.deepEqual(
    favAndPriority.map((c) => c.id),
    ['kazimierz']
  );
});

test('extractConciseEffectBadges extracts scannable trigger and stack badges', () => {
  const gravelBadges = extractConciseEffectBadges(
    '<战斗中>部署时使已激活的【卡西米尔】【不屈】层数+2/4（每场至多12/24层）'
  );
  assert.equal(gravelBadges.triggerBadge, '战斗中');
  assert.equal(gravelBadges.valueBadge, '+2/4层');
});

test('rankCompsByBanState retains viable pivots and blocks banned main factions under Image 3 bans', () => {
  assert.equal(SUB_COVENANT_GUIDES.length, 14);
  const ranked = rankCompsByBanState(META_COMPS, IMAGE3_DEFAULT_BAN_STATE);
  assert.equal(ranked.length, META_COMPS.length);
  for (const id of ['victoria-bastion-jessica', 'harmony-yan-victoria-chen', 'yan-bastion-chen-wang', 'sargon-pozy-pepe-swift']) {
    assert.notEqual(ranked.find((r) => r.comp.id === id)!.status, 'blocked');
  }
  assert.ok(ranked.every((item, i) => i === 0 || ranked[i - 1].score >= item.score));
  assert.equal(ranked[0].status, 'optimal');

  const leithanienEval = ranked.find((r) => r.comp.id === 'leithanien-shapeshifter-standard')!;
  assert.equal(leithanienEval.status, 'blocked');

  const hoolBan = evaluateCompUnderBans(
    META_COMPS.find((c) => c.id === 'leithanien-shapeshifter-standard')!,
    { bannedCovenants: [], bannedOperators: ['霍尔海雅'] }
  );
  assert.equal(hoolBan.score, 45);
  assert.equal(hoolBan.status, 'blocked');
});

test('Community routes distinguish main-faction bans from restricted secondary covenants', () => {
  const cases = [
    ['faith-mixer-fast-four', '奥术', null, 'viable'],
    ['faith-mixer-fast-four', '莱塔尼亚', null, 'blocked'],
    ['siracusa-precision-six', '叙拉古', '伺夜', 'blocked'],
    ['siracusa-bastion-roberta', '叙拉古', '贝洛内', 'blocked'],
    ['yan-double-chen-low-tier', '炎', '赤刃明霄陈', 'blocked'],
    ['eunectes-two-tier-scopes', '灵巧', '暴躁铁皮', 'viable'],
    ['ursus-arcane-talulah', '乌萨斯', null, 'blocked'],
    ['sargon-precision-arcane-three', '萨尔贡', '鸿雪', 'blocked'],
    ['kjerag-gnosis-warfarin-swift', '迅捷', '灵知', 'viable'],
    ['iberia-precision-thorns', '伊比利亚', null, 'blocked'],
    ['iberia-bluepoison-six', '伊比利亚', '蓝毒', 'blocked'],
    ['kazimierz-gavial-blemishine', '卡西米尔', '玛恩纳', 'blocked'],
    ['yan-suzuran-honeysuckle-economy', '叙拉古', '忍冬', 'blocked'],
  ];
  for (const [id, covenant, operator, status] of cases) {
    const comp = COMMUNITY_COMPS.find((c) => c.id === id)!;
    assert.equal(evaluateCompUnderBans(comp, { bannedCovenants: [covenant!], bannedOperators: [] }).status, status);
    if (operator) assert.equal(evaluateCompUnderBans(comp, { bannedCovenants: [], bannedOperators: [operator] }).status, 'blocked');
    const optionalCovenant = id === 'iberia-bluepoison-six' ? '奥术' : '灵巧';
    assert.notEqual(evaluateCompUnderBans(comp, { bannedCovenants: [optionalCovenant], bannedOperators: [] }).status, 'blocked');
  }
  const iberia = COVENANT_GUIDES.find((c) => c.id === 'iberia')!;
  for (const comp of COMMUNITY_COMPS.filter((c) => c.id.startsWith('iberia-'))) {
    assert.equal(isCovenantRecommendedForComp(iberia, comp), true);
  }
  assert.notEqual(evaluateCompUnderBans(COMMUNITY_COMPS.find((c) => c.id === 'iberia-precision-thorns')!, { bannedCovenants: [], bannedOperators: ['棘刺'] }).status, 'blocked');
  const restricted = evaluateCompUnderBans(COMMUNITY_COMPS.find((c) => c.id === 'iberia-bluepoison-six')!, { bannedCovenants: ['灵巧'], bannedOperators: [] });
  assert.equal(restricted.status, 'viable');
  assert.ok(restricted.blockedReasons.some((reason) => reason.includes('核对存活干员')));
  assert.equal(restricted.statusLabel.includes('%'), false);
});

test('Community data uses canonical tiers and purges legacy reference images while keeping tactical maps', () => {
  assert.equal(TACTICAL_MAPS.length, 8);
  for (const map of TACTICAL_MAPS) {
    assert.ok(existsSync(new URL(`../../public${map.imageUrl}`, import.meta.url)), map.imageUrl);
  }
  assert.equal(new Set(META_COMPS.map((c) => c.id)).size, META_COMPS.length);
  for (const comp of META_COMPS) {
    assert.equal(comp.imageUrl, '', comp.id);
    assert.equal(comp.secondaryImageUrl, undefined, comp.id);
    for (const phase of comp.phases) {
      for (const op of [...phase.fieldOperators, ...phase.benchOperators]) {
        assert.equal(op.tier, PRTS_OPERATOR_TIERS[op.name], `${comp.id}: ${op.name}`);
      }
    }
    for (let i = 1; i < comp.roundPace.length; i++) {
      assert.ok(comp.roundPace[i].round > comp.roundPace[i - 1].round);
    }
  }
});

test('Every route covers R1 through R15 with explicit conditional advice', () => {
  for (const comp of META_COMPS) {
    assert.deepEqual(comp.roundPace.map((step) => step.round), Array.from({ length: 15 }, (_, i) => i + 1), comp.id);
    assert.equal(getRecommendedPaceForRound(comp, 1).recommendedTier, 1, comp.id);
    for (const step of comp.roundPace) {
      assert.ok(step.tier >= 1 && step.tier <= 6, comp.id);
      assert.equal(getRecommendedPaceForRound(comp, step.round).currentAction, step.action, comp.id);
    }
  }
  for (const id of ['kjerag-gnosis-warfarin-swift', 'iberia-precision-thorns', 'iberia-bluepoison-six', 'yan-suzuran-honeysuckle-economy']) {
    assert.ok(META_COMPS.find((comp) => comp.id === id)!.roundPace.every((step) => step.action.startsWith('【推导】')), id);
  }
  const victoria = META_COMPS.find((comp) => comp.id === 'victoria-bastion-jessica')!;
  assert.equal(getRecommendedPaceForRound(victoria, 12).recommendedTier, 4);
  assert.ok(getRecommendedPaceForRound(victoria, 12).currentAction.includes('四本能稳住可收束'));
});

test('Every scored operator can be marked, and all stages fit the eight deployment slots', () => {
  const available = ALL_BANNABLE_OPERATOR_NAMES;
  for (const comp of META_COMPS) {
    assert(comp.phases.every(p => p.fieldOperators.length <= 8), comp.id);
    for (const phase of comp.phases) {
      for (const op of [...phase.fieldOperators, ...phase.benchOperators]) {
        assert.notEqual(op.name, '假日威龙陈', `${comp.id}: should use 赤刃明霄陈`);
      }
    }
    const score = evaluateCompUnderBans(comp, {bannedCovenants: [], bannedOperators: []}).score;
    for (const name of Object.keys(PRTS_OPERATOR_TIERS)) {
      if (evaluateCompUnderBans(comp,{bannedCovenants: [], bannedOperators: [name]}).score < score)
        assert(available.has(name), `${comp.id}: ${name}`);
    }
  }
  assert.equal(available.has('假日威龙陈'), false);
  assert.equal(available.has('赤刃明霄陈'), true);
});

test('Conditional pivots and phase transitions follow the current lineup, even before a scan', () => {
  const route = (id: string) => META_COMPS.find(c=>c.id===id)!;
  const score = (id: string, bannedCovenants: string[], bannedOperators: string[]=[]) =>
    evaluateCompUnderBans(route(id), {bannedCovenants,bannedOperators});
  const ranked = rankCompsByBanState(META_COMPS,{bannedCovenants:[],bannedOperators:[]});
  assert(ranked.every((r,i)=>!i || ranked[i-1].score>=r.score));
  assert.equal(score('harmony-yan-victoria-chen',[],['赤刃明霄陈']).score,100);
  for(const id of ['kazimierz-fartooth-6','sargon-pozy-pepe-swift','yan-bison-shop-four']){
    assert.equal(getRecommendedPaceForRound(route(id),5).activePhaseName,route(id).phases[0].phaseName);
    assert.equal(getRecommendedPaceForRound(route(id),6).activePhaseName,route(id).phases[1].phaseName);
  }
  const id='aegir-clemencia-erosion';
  assert.equal(score(id,['阿戈尔']).status,'blocked');
  assert.equal(score(id,[],['克莱门莎']).status,'blocked');
  assert.equal(score(id,['灵巧']).score,100);
  assert.equal(score(id,['突袭','灵巧']).status,'viable');
  assert.equal(getRecommendedPaceForRound(route(id),15).activePhaseName,route(id).phases[1].phaseName);
});

test('Separated slow Yan route has independent bans and does not auto-select its conditional endgame', () => {
  const comp = META_COMPS.find(c => c.id === 'yan-slow-six-convergence')!;
  assert.equal(evaluateCompUnderBans(comp, {bannedCovenants: [], bannedOperators: ['华法琳']}).status, 'blocked');
  assert.equal(evaluateCompUnderBans(comp, {bannedCovenants: [], bannedOperators: ['赤刃明霄陈']}).status, 'optimal');
  for (const round of [6, 10, 12, 15]) {
    assert.equal(getRecommendedPaceForRound(comp, round).activePhaseName, '四本炎灵巧底座');
  }
  assert.ok(comp.phases.at(-1)!.fieldOperators.some(op => op.name === '黍'));
  assert.equal(comp.phases.at(-1)!.fieldOperators.filter(op => op.name === '赤刃明霄陈').length, 1);
});

test('Four-tier routes keep automatic guide and picker previews on their normal roster', () => {
  for (const id of ['victoria-bastion-jessica', 'kjerag-permafrost-3', 'minor-pact-dynasty-logos', 'harmony-yan-victoria-chen']) {
    const comp = META_COMPS.find(c => c.id === id)!;
    const phase = comp.phases.find(p => p.phaseName === getRecommendedPaceForRound(comp, 15).activePhaseName)!;
    assert.notEqual(phase, comp.phases.at(-1), id);
    assert.ok(phase.fieldOperators.every(op => !['V', 'VI'].includes(op.tier)), id);
    assert.ok(comp.phases.at(-1)!.fieldOperators.some(op => op.tier === 'VI'), id);
  }
});

test('Faith mixer follows explicit ranges and does not infer when its core is complete', () => {
  const comp = COMMUNITY_COMPS.find((c) => c.id === 'faith-mixer-fast-four')!;
  const advice = getRecommendedPaceForRound(comp, 5);
  assert.equal(advice.recommendedTier, 4);
  assert.equal(advice.activePhaseName, '三本碰核心、四本找莱塔');
  assert.ok(advice.currentAction.includes('资金到位'));
  for (const round of [6, 9, 10, 15]) {
    assert.equal(getRecommendedPaceForRound(comp, round).activePhaseName, '三本碰核心、四本找莱塔');
  }
});

test('Low-tier routes retain their main phase until the player chooses conditional support', () => {
  for (const [id, tier, phase] of [
    ['eunectes-two-tier-scopes', 2, '二本云迹经济与双大丑'],
    ['yan-bastion-chen-wang', 4, '四本风絮与策略输出'],
    ['kjerag-permafrost-3', 4, '四本远见空弦冻控'],
  ] as const) {
    const comp = META_COMPS.find(item => item.id === id)!;
    for (const round of [10, 11, 12, 13, 14, 15]) {
      const advice = getRecommendedPaceForRound(comp, round);
      assert.equal(advice.recommendedTier, tier, `${id} R${round}`);
      assert.equal(advice.activePhaseName, phase, `${id} R${round}`);
    }
  }
});

test('Updated Ban rules distinguish pure scope economy from optional Yan support', () => {
  const scopes = META_COMPS.find(item => item.id === 'eunectes-two-tier-scopes')!;
  for (const operator of ['承曦格雷伊', '云迹', '暴躁铁皮']) {
    assert.equal(evaluateCompUnderBans(scopes, { bannedCovenants: [], bannedOperators: [operator] }).status, 'blocked');
  }
  const restricted = evaluateCompUnderBans(scopes, { bannedCovenants: ['奇迹'], bannedOperators: [] });
  assert.equal(restricted.status, 'viable');
  assert.ok(restricted.blockedReasons.some(reason => reason.includes('核对存活干员')));
  const yan = META_COMPS.find(item => item.id === 'yan-bastion-chen-wang')!;
  for (const operator of ['余', '仇白', '赤刃明霄陈']) {
    assert.notEqual(evaluateCompUnderBans(yan, { bannedCovenants: [], bannedOperators: [operator] }).status, 'blocked');
  }
  assert.equal(evaluateCompUnderBans(yan, { bannedCovenants: [], bannedOperators: ['风絮'] }).status, 'blocked');
});

test('Mechanist control and the no-precision/no-arcane pivots are ranked by their own requirements', () => {
  const bans = { bannedCovenants: ['精准', '奥术'], bannedOperators: [] };
  const ranked = rankCompsByBanState(META_COMPS, bans);
  const find = (id: string) => ranked.find(item => item.comp.id === id)!;
  for (const id of ['kjerag-mechanist-greyy', 'yan-bison-shop-four', 'yan-bastion-chen-wang', 'victoria-bastion-jessica', 'aegir-clemencia-erosion']) {
    assert.equal(find(id).score, 100, id);
    assert(ranked.indexOf(find(id)) < ranked.indexOf(find('kjerag-snowhunter-precision-swift')), id);
  }
  const { comp } = find('kjerag-mechanist-greyy');
  assert.equal(evaluateCompUnderBans(comp, { ...bans, bannedCovenants: ['谢拉格'] }).status, 'blocked');
  // 仅禁奥术+灵巧时，承曦格雷伊（精准/灵巧）仍靠精准存活 -> viable
  assert.equal(evaluateCompUnderBans(comp, { ...bans, bannedCovenants: ['奥术', '灵巧'] }).status, 'viable');
  // 同时禁精准+灵巧时，承曦格雷伊确定不在商店池 -> 与 300 协议一致判定 blocked
  assert.equal(evaluateCompUnderBans(comp, { ...bans, bannedCovenants: [...bans.bannedCovenants, '灵巧'] }).status, 'blocked');
  assert.equal(evaluateCompUnderBans(comp, { ...bans, bannedOperators: ['承曦格雷伊'] }).status, 'blocked');
  assert.equal(evaluateCompUnderBans(comp, { ...bans, bannedOperators: ['空弦', '灵知', '圣聆初雪'] }).score, 100);
  const archetto = find('kjerag-permafrost-3').comp;
  assert.equal(evaluateCompUnderBans(archetto, { ...bans, bannedOperators: ['空弦'] }).status, 'blocked');
  assert.equal(evaluateCompUnderBans(archetto, { ...bans, bannedOperators: ['寒檀'] }).score, find(archetto.id).score);
  for (const [round, phase] of [[5, 0], [6, 1], [9, 1], [10, 2], [15, 2]]) {
    assert.equal(getRecommendedPaceForRound(comp, round).activePhaseName, comp.phases[phase].phaseName);
  }
});

test('TRANSFER_ITEM_RECIPES and COVENANT_SHORT_DESCRIPTIONS cover all 18 synthesis formulas and 26 covenants', () => {
  assert.equal(TRANSFER_ITEM_RECIPES.length, 18);
  assert.equal(
    TRANSFER_ITEM_RECIPES.filter((r) => r.category === '核心盟约转职').length,
    10
  );
  assert.equal(
    TRANSFER_ITEM_RECIPES.filter((r) => r.category === '附加盟约转职').length,
    8
  );
  assert.equal(TRANSFER_ITEM_RECIPES.filter((r) => r.isNew).length, 5);

  for (const cov of [...ALL_CORE_COVENANT_NAMES, ...ALL_SUB_COVENANT_NAMES]) {
    assert.ok(
      COVENANT_SHORT_DESCRIPTIONS[cov] &&
        COVENANT_SHORT_DESCRIPTIONS[cov].length > 0,
      `Missing short description for covenant: ${cov}`
    );
  }
});

test('All operators across META_COMPS, COVENANT_GUIDES, SUB_COVENANT_GUIDES, and BAN_SENSITIVE_OPERATORS resolve to valid PRTS avatars and canonical tiers', () => {
  const allOperatorNames = new Set<string>();

  for (const comp of META_COMPS) {
    for (const phase of comp.phases) {
      for (const op of phase.fieldOperators) allOperatorNames.add(op.name);
      for (const op of phase.benchOperators) allOperatorNames.add(op.name);
    }
  }
  for (const cov of [...COVENANT_GUIDES, ...SUB_COVENANT_GUIDES]) {
    for (const op of cov.operators) allOperatorNames.add(op.name);
  }
  for (const b of BAN_SENSITIVE_OPERATORS) {
    allOperatorNames.add(b.name);
  }
  for (const r of TRANSFER_ITEM_RECIPES) {
    for (const op of r.freeSourceOperators) allOperatorNames.add(op);
    for (const op of r.bestRecipients) allOperatorNames.add(op);
  }
  for (const m of TACTICAL_MAPS) {
    for (const p of [...m.midStage.placements, ...m.bossStage.placements]) {
      for (const op of p.recommendedOps) allOperatorNames.add(op);
    }
  }

  for (const name of allOperatorNames) {
    const resolved = resolveOperatorAvatars(name);
    assert.ok(resolved.length > 0, `Failed to resolve operator: ${name}`);
    assert.ok(
      resolved[0].avatarUrl && resolved[0].avatarUrl.startsWith('/assets/avatars/'),
      `Missing PRTS avatar URL for operator: ${name}`
    );
    assert.ok(existsSync(new URL(`../../public${resolved[0].avatarUrl}`, import.meta.url)), `Missing offline avatar: ${name}`);
    assert.ok(
      resolved[0].canonicalTier,
      `Missing canonical PRTS tier for operator: ${name}`
    );
  }
});




test('Jessica precision route keeps early economy and does not require optional foresight operators', () => {
  const comp = META_COMPS.find(comp => comp.id === 'jessica-precision-arcane-foresight')!;
  assert.deepEqual([2,3,4,9,15].map(round => getRecommendedPaceForRound(comp, round).recommendedTier), [1,2,3,4,4]);
  for (const bannedOperators of [['渡桥'], ['空弦'], ['渡桥', '空弦']]) {
    const result = evaluateCompUnderBans(comp, { bannedCovenants: ['远见'], bannedOperators });
    assert.notEqual(result.status, 'blocked');
    assert(!result.blockedReasons.some(reason => reason.includes('绝对核心')));
  }
  assert.notEqual(evaluateCompUnderBans(comp, { bannedCovenants: ['莱塔尼亚'], bannedOperators: [] }).status, 'blocked');
  assert.equal(getRecommendedPaceForRound(comp, 15).activePhaseName, comp.phases[2].phaseName);
});

test('New source branches preserve survival and optional terminal conditions', () => {
  const iberia = META_COMPS.find(comp => comp.id === 'iberia-bastion-three-tier')!;
  const snow = META_COMPS.find(comp => comp.id === 'kjerag-snowhunter-precision-swift')!;
  assert.equal(evaluateCompUnderBans(iberia, {bannedCovenants: ['精准'], bannedOperators: []}).score, 100);
  assert.equal(evaluateCompUnderBans(iberia, {bannedCovenants: [], bannedOperators: ['旅骨']}).status, 'blocked');
  assert.equal(evaluateCompUnderBans(snow, {bannedCovenants: [], bannedOperators: ['雪猎']}).status, 'blocked');
  assert.deepEqual([2,4,8,10,15].map(round => getRecommendedPaceForRound(iberia, round).recommendedTier), [2,3,3,4,4]);
  assert.equal(getRecommendedPaceForRound(iberia,15).activePhaseName, iberia.phases[2].phaseName);
  assert(snow.equipmentTips.some(tip => tip.includes('雪猎2技能')));
});

test('142 visible operators catalog, classification, de-duplicated 50-op ban scoring, and pool survival', () => {
  assert.equal(VISIBLE_BAN_OPERATORS.length, 142);
  assert.equal(VISIBLE_BAN_OPERATORS.filter(op => op.isPureSecondary).length, 49);
  assert.ok(ALL_BANNABLE_OPERATOR_NAMES.has('暴躁铁皮'));
  assert.ok(ALL_BANNABLE_OPERATOR_NAMES.has('赤刃明霄陈'));
  assert.equal(normalizeBanOperatorName('“暴躁铁皮”'), '暴躁铁皮');

  const yanOps = VISIBLE_BAN_OPERATORS.filter(op => op.coreBonds.includes('炎')).map(op => op.name);
  assert.equal(yanOps.length, 10);

  // Classify implied vs independent operators
  const classified = classifyBannedOperators([...yanOps, '空弦', '华法琳', '卡涅利安'], ['炎']);
  assert.ok(classified.independent.includes('空弦'));
  assert.ok(classified.independent.includes('华法琳'));
  assert.ok(classified.independent.includes('卡涅利安'), 'multi-core operator whose other core is unbanned stays independent');
  assert.ok(classified.implied.includes('风絮'));
  assert.ok(!classified.independent.includes('风絮'));
  assert.ok(classified.impliedByCovenant['炎']?.includes('风絮'));

  // Realistic 50-op match ban: 5 core covenants + 5 sub covenants + all Yan ops + 空弦 + 华法琳
  const realisticMatchBans = {
    bannedCovenants: ['炎', '叙拉古', '卡西米尔', '乌萨斯', '维多利亚', '精准', '聚合', '灵巧', '坚垒', '奥术'],
    bannedOperators: [...yanOps, '空弦', '华法琳'],
  };

  // 1. Zero duplicate Yan core operator spam on yan-bison-shop-four
  const yanBison = META_COMPS.find(c => c.id === 'yan-bison-shop-four')!;
  const yanEval = evaluateCompUnderBans(yanBison, realisticMatchBans);
  assert.equal(yanEval.status, 'blocked');
  assert.ok(yanEval.blockedReasons.some(r => r.includes('主阵营【炎】被禁')));
  assert.ok(!yanEval.blockedReasons.some(r => r.includes('风絮') || r.includes('仇白') || r.includes('余')));

  // 2. Pure-secondary critical operator 空弦 immediately blocks kjerag-permafrost-3 & iberia-low-tier-multibone
  const permafrost = META_COMPS.find(c => c.id === 'kjerag-permafrost-3')!;
  const permafrostEval = evaluateCompUnderBans(permafrost, realisticMatchBans);
  assert.equal(permafrostEval.status, 'blocked');
  assert.ok(permafrostEval.blockedReasons.some(r => r.includes('绝对核心【空弦】被禁')));

  const multibone = META_COMPS.find(c => c.id === 'iberia-low-tier-multibone');
  if (multibone) {
    const multiboneEval = evaluateCompUnderBans(multibone, realisticMatchBans);
    assert.equal(multiboneEval.status, 'blocked');
  }

  // 3. Replaceable importantOperator 空弦 in kjerag-snowhunter-precision-swift is NOT over-penalized into blocked
  const snowhunter = META_COMPS.find(c => c.id === 'kjerag-snowhunter-precision-swift')!;
  const snowEval = evaluateCompUnderBans(snowhunter, {
    bannedCovenants: ['精准', '聚合'],
    bannedOperators: ['空弦'],
  });
  assert.equal(snowEval.score, 65);
  assert.equal(snowEval.status, 'viable');
  assert.ok(snowEval.blockedReasons.some(r => r.includes('关键卡【空弦】被禁')));

  // 4. Operator-only ban (bannedCovenants = []) with >=8 Yan ops banned triggers core pool survival check (< 3 surviving)
  const opOnlyYanEval = evaluateCompUnderBans(yanBison, {
    bannedCovenants: [],
    bannedOperators: yanOps.slice(0, 8),
  });
  assert.equal(opOnlyYanEval.status, 'blocked');
  assert.ok(opOnlyYanEval.blockedReasons.some(r => r.includes('主阵营【炎】存活干员不足')));

  // 5. Quote-wrapped operator name matches unquoted critical operator
  const scopes = META_COMPS.find(c => c.id === 'eunectes-two-tier-scopes')!;
  assert.equal(evaluateCompUnderBans(scopes, { bannedCovenants: [], bannedOperators: ['“暴躁铁皮”'] }).status, 'blocked');
});

function makePlazaComp(overrides: Partial<MetaCompGuide>): MetaCompGuide {
  return {
    id: 'plaza-v2-test',
    title: '测试广场阵',
    subtitle: '测试节奏',
    difficulty: '进阶公式',
    strategist: '任意策略家',
    strategistTip: '',
    covenants: [],
    imageUrl: '',
    sourceKind: 'plaza',
    coreHighlight: '',
    equipmentTips: [],
    phases: [
      {
        phaseName: '3·9-15回合',
        rounds: '9~15回合',
        shopTier: '五本',
        covenantTarget: '',
        fieldOperators: [],
        benchOperators: [],
        keyActions: [],
      },
    ],
    roundPace: Array.from({ length: 15 }, (_, i) => ({ round: i + 1, tier: Math.min(6, Math.ceil((i + 1) / 3)), action: '' })),
    ...overrides,
  };
}

test('V2 multi-core .every() availability and legacy V3.0 operator index', () => {
  // 1. Multi-core .every(): 复奏[莱塔尼亚/叙拉古], 烛煌[炎/维多利亚], 锏[卡西米尔/谢拉格/莱塔尼亚]
  assert.equal(isOperatorUnavailableInMatch('复奏', new Set(['叙拉古']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('复奏', new Set(['莱塔尼亚']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('复奏', new Set(['莱塔尼亚', '叙拉古']), new Set()), true);

  assert.equal(isOperatorUnavailableInMatch('烛煌', new Set(['炎']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('烛煌', new Set(['维多利亚']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('烛煌', new Set(['炎', '维多利亚']), new Set()), true);

  assert.equal(isOperatorUnavailableInMatch('锏', new Set(['卡西米尔', '谢拉格']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('锏', new Set(['卡西米尔', '谢拉格', '莱塔尼亚']), new Set()), true);

  // 2. Pure-secondary, strategy-passive hidden units, & legacy V3.0 operators (矩, 乌有, “暴躁铁皮”, 盟约·辅助干员)
  assert.equal(isOperatorUnavailableInMatch('空弦', new Set(['精准']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('空弦', new Set(['精准', '远见']), new Set()), true);
  assert.equal(isOperatorUnavailableInMatch('渡桥', new Set(['远见']), new Set()), true);
  assert.equal(isOperatorUnavailableInMatch('“暴躁铁皮”', new Set(['协防干员']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('“暴躁铁皮”', new Set(['协防干员']), new Set(['暴躁铁皮'])), true);
  assert.equal(isOperatorUnavailableInMatch('盟约·辅助干员', new Set(['调和']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('盟约·辅助干员', new Set(['调和']), new Set(['盟约·辅助干员'])), true);
  assert.equal(isOperatorUnavailableInMatch('矩', new Set(['叙拉古']), new Set()), true);
  assert.equal(isOperatorUnavailableInMatch('矩', new Set(['奇迹']), new Set()), false);
  assert.equal(isOperatorUnavailableInMatch('乌有', new Set(['炎']), new Set()), true);
  assert.equal(isOperatorUnavailableInMatch('乌有', new Set(['投资人']), new Set()), false);

  // 3. Comp evaluation with multi-core criticalOperators
  const fuzouComp = makePlazaComp({
    id: 'plaza-chiave-fuzou',
    title: '贾维Ban叙复奏莱塔',
    strategist: '贾维',
    covenants: ['3莱塔尼亚（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['莱塔尼亚'], criticalOperators: ['复奏'] },
    phases: [{
      phaseName: '成型', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3莱塔尼亚',
      fieldOperators: [{ name: '复奏', tier: 'II', role: '核心' }, { name: '黑键', tier: 'IV', role: '上阵' }, { name: '艾雅法拉', tier: 'IV', role: '上阵' }],
      benchOperators: [], keyActions: [],
    }],
  });
  // Only 叙拉古 banned: 复奏 survives via 莱塔尼亚 AND satisfies Ban叙 rule -> 100!
  const siracusaOnly = evaluateCompUnderBans(fuzouComp, { bannedCovenants: ['叙拉古'], bannedOperators: [] });
  assert.equal(siracusaOnly.score, 100);
  assert.equal(siracusaOnly.status, 'optimal');
  // Without 叙拉古 banned: Plaza Chiara Ban叙 penalty (-20)
  const noSiracusaBan = evaluateCompUnderBans(fuzouComp, { bannedCovenants: [], bannedOperators: [] });
  assert.equal(noSiracusaBan.score, 80);
  assert.ok(noSiracusaBan.blockedReasons.some(r => r.includes('禁叙拉古')));

  const blazeComp = makePlazaComp({
    id: 'plaza-victoria-blaze',
    title: '维多利亚烛煌主C',
    covenants: ['3维多利亚（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚'], criticalOperators: ['烛煌'] },
    phases: [{
      phaseName: '成型', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3维多利亚',
      fieldOperators: [{ name: '烛煌', tier: 'VI', role: '核心' }, { name: '涤火杰西卡', tier: 'IV', role: '上阵' }, { name: '白铁', tier: 'IV', role: '上阵' }],
      benchOperators: [], keyActions: [],
    }],
  });
  assert.equal(evaluateCompUnderBans(blazeComp, { bannedCovenants: ['炎'], bannedOperators: [] }).score, 100);
  const bothBanned = evaluateCompUnderBans(blazeComp, { bannedCovenants: ['炎', '维多利亚'], bannedOperators: [] });
  assert.equal(bothBanned.status, 'blocked');
  assert.ok(bothBanned.score <= 45);
});

test('V2 truncated [刚需] recovery, empty criticalOperators carry protection, and anti-ban title guard', () => {
  // 1. Truncated 2协防干员（刚需） dropped past the 4-item coreCovenants cap -> no longer 100分
  const collabKjerag = makePlazaComp({
    id: 'plaza-kjerag-collab',
    title: '变形集群协防谢',
    covenants: ['3谢拉格（刚需）', '3精准（刚需）', '3坚守（刚需）', '2灵巧（刚需）', '2协防干员（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['谢拉格', '精准', '坚守', '灵巧'], criticalOperators: [] },
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3谢拉格 / 2协防干员',
      fieldOperators: [
        { name: '雪猎', tier: 'II', role: '上阵' },
        { name: '角峰', tier: 'I', role: '上阵' },
        { name: '初雪', tier: 'III', role: '上阵' },
        { name: '塞雷娅', tier: 'V', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const collabBanned = evaluateCompUnderBans(collabKjerag, { bannedCovenants: ['协防干员'], bannedOperators: [] });
  assert.equal(collabBanned.score, 70);
  assert.equal(collabBanned.status, 'viable');
  assert.ok(collabBanned.blockedReasons.some(r => r.includes('刚需词条【协防干员】受限')));

  // 2. criticalOperators: [] plaza comp losing title covenants & equipped main carries
  const victoriaComp = makePlazaComp({
    id: 'plaza-victoria-prec-bastion',
    title: '大变维多利亚：精准坚守',
    covenants: ['3维多利亚（刚需）', '2精准', '2坚守'],
    coverOps: ['涤火杰西卡', '空弦'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚'], criticalOperators: [] },
    equipmentTips: ['终盘 · 涤火杰西卡：维式重锤、坚守盾牌', '终盘 · 空弦：精准狙击镜、吸血镰刀'],
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3维多利亚 / 2精准 / 2坚守',
      fieldOperators: [
        { name: '涤火杰西卡', tier: 'IV', role: '上阵', note: '维式重锤、坚守盾牌' },
        { name: '空弦', tier: 'III', role: '上阵', note: '精准狙击镜、吸血镰刀' },
        { name: '白铁', tier: 'IV', role: '上阵' },
        { name: '水灯心', tier: 'III', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const titleCovBanned = evaluateCompUnderBans(victoriaComp, { bannedCovenants: ['精准', '坚守'], bannedOperators: [] });
  assert.equal(titleCovBanned.score, 64);
  assert.ok(titleCovBanned.blockedReasons.some(r => r.includes('体系词条【精准】受限')));
  assert.ok(titleCovBanned.blockedReasons.some(r => r.includes('体系词条【坚守】受限')));

  // 维逻双终端 with criticalOperators: [] losing both main carries -> blocked!
  const wiLogosComp = makePlazaComp({
    id: 'plaza-wi-logos',
    title: '维逻双终端',
    covenants: ['3维多利亚（刚需）', '2远见'],
    coverOps: ['维什戴尔', '逻各斯'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚'], criticalOperators: [] },
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '六本', covenantTarget: '3维多利亚 / 2远见',
      fieldOperators: [
        { name: '维什戴尔', tier: 'VI', role: '上阵', note: '精准狙击镜、红色注射器' },
        { name: '逻各斯', tier: 'VI', role: '上阵', note: '奥术法阵、天马之翼' },
        { name: '涤火杰西卡', tier: 'IV', role: '上阵' },
        { name: '白铁', tier: 'IV', role: '上阵' },
        { name: '水灯心', tier: 'III', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const oneCarryDead = evaluateCompUnderBans(wiLogosComp, { bannedCovenants: [], bannedOperators: ['逻各斯'] });
  assert.equal(oneCarryDead.score, 62);
  assert.ok(oneCarryDead.blockedReasons.some(r => r.includes('终盘主力【逻各斯】被禁')));
  const bothCarriesDead = evaluateCompUnderBans(wiLogosComp, { bannedCovenants: [], bannedOperators: ['维什戴尔', '逻各斯'] });
  assert.equal(bothCarriesDead.status, 'blocked');
  assert.ok(bothCarriesDead.score <= 45);

  // 3. Anti-ban titles (精灵奥全Ban逆风保底 & 精准奥术全Ban逆风保底) must NOT penalize negated covenants
  for (const title of ['精灵奥全Ban逆风保底', '精准奥术全Ban逆风保底']) {
    const antiBanComp = makePlazaComp({
      id: `plaza-antiban-${title}`,
      title,
      covenants: ['3维多利亚（刚需）', '2精准', '2灵巧', '2奥术'],
      banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚'], criticalOperators: [] },
      phases: [{
        phaseName: '终盘', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3维多利亚',
        fieldOperators: [
          { name: '涤火杰西卡', tier: 'IV', role: '核心' },
          { name: '白铁', tier: 'IV', role: '上阵' },
          { name: '水灯心', tier: 'III', role: '上阵' },
        ],
        benchOperators: [], keyActions: [],
      }],
    });
    const res = evaluateCompUnderBans(antiBanComp, { bannedCovenants: ['精准', '灵巧', '奥术'], bannedOperators: [] });
    assert.equal(res.score, 100, title);
    assert.equal(res.status, 'optimal', title);
  }
});

test('V2 emblem transfer removal, 调和 collapse, headcount deadlock, majority wipe, and strictCoreOnly preservation', () => {
  // 1. 变形同构体 + banned give_bond emblem (乌萨斯呼吸器 -28; 不屈弹射器 -15 when 不屈 already in L2)
  const emblemComp = makePlazaComp({
    id: 'plaza-emblem-test',
    title: '转职测试阵',
    covenants: ['3卡西米尔（刚需）', '3不屈'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['卡西米尔'], criticalOperators: ['砾'] },
    equipmentTips: ['终盘 · 玛恩纳：变形同构体、乌萨斯呼吸器、不屈弹射器'],
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3卡西米尔 / 3不屈',
      fieldOperators: [
        { name: '砾', tier: 'II', role: '核心' },
        { name: '玛恩纳', tier: 'IV', role: '上阵', note: '变形同构体、乌萨斯呼吸器、不屈弹射器' },
        { name: '瑕光', tier: 'III', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const ursusEmblemBan = evaluateCompUnderBans(emblemComp, { bannedCovenants: ['乌萨斯'], bannedOperators: [] });
  assert.equal(ursusEmblemBan.score, 72);
  assert.ok(ursusEmblemBan.blockedReasons.some(r => r.includes('转职底材【乌萨斯呼吸器】随【乌萨斯】被禁移除')));

  const unyieldingEmblemBan = evaluateCompUnderBans(emblemComp, { bannedCovenants: ['不屈'], bannedOperators: [] });
  // L2-③: 3不屈 (-18), L3: 不屈弹射器 already in L2 (-15) -> 100 - 18 - 15 = 67
  assert.equal(unyieldingEmblemBan.score, 67);
  assert.ok(unyieldingEmblemBan.blockedReasons.some(r => r.includes('转职底材【不屈弹射器】移除')));

  // 2. 调和 collapse on multi-2-core comp (四姓家奴锏神: 2维多利亚 / 2莱塔尼亚 / 2卡西米尔 + 1调和)
  const harmonyComp = makePlazaComp({
    id: 'plaza-four-factions-degen',
    title: '四姓家奴锏神',
    covenants: ['2维多利亚', '2莱塔尼亚', '2卡西米尔', '1调和'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚', '莱塔尼亚', '卡西米尔'], criticalOperators: ['锏'] },
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '六本', covenantTarget: '2维多利亚 / 2莱塔尼亚 / 2卡西米尔 / 1调和',
      fieldOperators: [
        { name: '锏', tier: 'VI', role: '核心' },
        { name: '涤火杰西卡', tier: 'IV', role: '上阵' },
        { name: '黑键', tier: 'IV', role: '上阵' },
        { name: '玛恩纳', tier: 'IV', role: '上阵' },
        { name: '魔王', tier: 'VI', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const harmonyBanned = evaluateCompUnderBans(harmonyComp, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(harmonyBanned.status, 'blocked');
  assert.ok(harmonyBanned.score <= 45);
  assert.ok(harmonyBanned.blockedReasons.some(r => r.includes('关键词条【调和】被禁')));

  // 3. Mathematical headcount deadlock: 5远见 when >= 5 远见 ops are banned (9 shop ops, 0 emblems, 0 assists)
  const foresight5Comp = makePlazaComp({
    id: 'plaza-5-foresight',
    title: '五远见大招流',
    covenants: ['5远见（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['远见'], criticalOperators: [] },
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '六本', covenantTarget: '5远见',
      fieldOperators: [
        { name: '空弦', tier: 'III', role: '上阵' },
        { name: '寒檀', tier: 'IV', role: '上阵' },
        { name: '逻各斯', tier: 'VI', role: '上阵' },
        { name: '妮芙', tier: 'VI', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  // Ban 4 core factions that own 远见 ops (卡西米尔/维多利亚/莱塔尼亚/炎 -> 4 ops) + 渡桥 (1 op) = 5 dead, max 4 surviving < 5!
  const deadlock = evaluateCompUnderBans(foresight5Comp, {
    bannedCovenants: ['卡西米尔', '维多利亚', '莱塔尼亚', '炎'],
    bannedOperators: ['渡桥'],
  });
  assert.equal(deadlock.status, 'blocked');
  assert.ok(deadlock.score <= 45);
  assert.ok(deadlock.blockedReasons.some(r => r.includes('【5远见】存活人数不足（上限4人）')));

  // 4. Majority terminal board wipe: 六卡西 (kazimierz-fartooth-6) with 4+ terminal ops banned -> <= 40 blocked
  const sixKazimierz = META_COMPS.find(c => c.id === 'kazimierz-fartooth-6')!;
  const wiped = evaluateCompUnderBans(sixKazimierz, {
    bannedCovenants: [],
    bannedOperators: ['玛恩纳', '远牙', '焰尾', '薇薇安娜'],
  });
  assert.equal(wiped.status, 'blocked');
  assert.ok(wiped.score <= 40);
  assert.ok(wiped.blockedReasons.some(r => r.includes('关键卡【玛恩纳】被禁')));
  assert.ok(wiped.blockedReasons.some(r => r.includes('关键卡【远牙】被禁')));
  assert.ok(wiped.blockedReasons.some(r => r.includes('终盘阵容折损 2 人')));

  // 5. strictCoreOnly: true preservation when only unrelated minor 2-piece splashes (2奇迹, 2助力) are banned
  const splashComp = makePlazaComp({
    id: 'plaza-strict-splash',
    title: '炎国风絮正统',
    covenants: ['3炎（刚需）', '2奇迹', '2助力'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['炎'], criticalOperators: ['风絮'] },
    phases: [{
      phaseName: '终盘', rounds: '9~15回合', shopTier: '五本', covenantTarget: '3炎 / 2奇迹 / 2助力',
      fieldOperators: [
        { name: '风絮', tier: 'III', role: '核心' },
        { name: '仇白', tier: 'IV', role: '上阵' },
        { name: '余', tier: 'IV', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const splashBanned = evaluateCompUnderBans(splashComp, { bannedCovenants: ['奇迹', '助力'], bannedOperators: [] });
  assert.equal(splashBanned.score, 100);
  assert.equal(splashBanned.status, 'optimal');
  assert.match(splashBanned.pivotAdvice, /奇迹/);
});

test('V2.1 precision fixes: hidden exemption, Pre->300 parity, L3 prose guard, L5 sub demotion, flex 1调和, namesake carries, partial-secondary heads-up', () => {
  // P0-1: Strategy-passive hidden units (“暴躁铁皮”, 盟约·辅助干员) are NOT killed by 协防干员 / 调和 bans
  const bigUglyPlaza = makePlazaComp({
    id: 'plaza-big-ugly-hidden',
    title: '森蚺神装大丑',
    strategist: '森蚺',
    covenants: ['3维多利亚（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚'], criticalOperators: ['“暴躁铁皮”'] },
    phases: [{
      phaseName: '终盘', rounds: '10~15回合', shopTier: '六本', covenantTarget: '3维多利亚',
      fieldOperators: [
        { name: '“暴躁铁皮”', tier: 'V', role: '核心' },
        { name: '涤火杰西卡', tier: 'IV', role: '上阵' },
        { name: '白铁', tier: 'IV', role: '上阵' },
        { name: '水灯心', tier: 'III', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const collabBan = evaluateCompUnderBans(bigUglyPlaza, { bannedCovenants: ['协防干员'], bannedOperators: [] });
  assert.equal(collabBan.score, 100);
  assert.equal(collabBan.status, 'optimal');
  const explicitIronHideBan = evaluateCompUnderBans(bigUglyPlaza, { bannedCovenants: [], bannedOperators: ['暴躁铁皮'] });
  assert.equal(explicitIronHideBan.status, 'blocked');

  // P0-2: Builtin Pre-match [⊞]-only matches In-match 300 deterministic bans identically
  const iberiaChen = META_COMPS.find(c => c.id === 'iberia-chen-swift-survival')!;
  const iberiaPre = evaluateCompUnderBans(iberiaChen, { bannedCovenants: ['精准', '奥术'], bannedOperators: [] });
  const iberia300 = evaluateCompUnderBans(iberiaChen, { bannedCovenants: ['精准', '奥术'], bannedOperators: ['霍尔海雅', '灰喉'] });
  assert.equal(iberiaPre.status, 'blocked');
  assert.equal(iberiaPre.score, iberia300.score);
  assert.equal(iberiaPre.status, iberia300.status);

  const minorLogos = META_COMPS.find(c => c.id === 'minor-pact-dynasty-logos')!;
  const logosPre = evaluateCompUnderBans(minorLogos, { bannedCovenants: ['远见'], bannedOperators: [] });
  const logos300 = evaluateCompUnderBans(minorLogos, { bannedCovenants: ['远见'], bannedOperators: ['渡桥', '寒檀'] });
  assert.equal(logosPre.score, logos300.score);
  assert.equal(logosPre.status, logos300.status);

  // P1-3: Structured explicit equips on workshop/plaza do NOT scan prose op.note for optional/trait equips
  const proseTrapComp = makePlazaComp({
    id: 'plaza-prose-trap',
    title: '大帝不屈六卡测试',
    covenants: ['6卡西米尔（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['卡西米尔'], criticalOperators: ['玛恩纳'] },
    equipmentTips: ['终盘 · 玛恩纳：精准狙击镜、卡西米尔竞技旗', '终盘 · 缪尔赛思：奥术法阵'],
    phases: [{
      phaseName: '终盘', rounds: '10~15回合', shopTier: '六本', covenantTarget: '6卡西米尔',
      fieldOperators: [
        { name: '玛恩纳', tier: 'IV', role: '核心', note: '必精锐主C：打蜘蛛Boss可换装灵巧手套+同构体走定点挥砍分支' },
        { name: '缪尔赛思', tier: 'VI', role: '上阵', note: '每轮吃铃兰御守之力免费量产变形同构体' },
        { name: '砾', tier: 'II', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const proseTrapEval = evaluateCompUnderBans(proseTrapComp, { bannedCovenants: ['精准', '奥术', '灵巧'], bannedOperators: [] });
  assert.ok(!proseTrapEval.blockedReasons.some(r => r.includes('转职底材')), proseTrapEval.blockedReasons.join(' | '));
  assert.ok(!proseTrapEval.blockedReasons.some(r => r.includes('灵巧涡轮手套')), proseTrapEval.blockedReasons.join(' | '));
  assert.ok(proseTrapEval.blockedReasons.some(r => r.includes('专属装备【精准狙击镜】')));
  assert.ok(proseTrapEval.blockedReasons.some(r => r.includes('专属装备【奥术法阵】')));

  // P1-4a: Non-critical pure-secondary carry overlapping penalizedSubSet demotes to -8 instead of -22
  const victoriaDemote = makePlazaComp({
    id: 'plaza-victoria-demote',
    title: '森蚺灵巧维多利亚测试',
    covenants: ['6维多利亚（刚需）', '3坚守（刚需）'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚', '坚守'], criticalOperators: ['涤火杰西卡', '白铁'] },
    equipmentTips: ['终盘 · 水灯心：坚守盾牌、变形同构体'],
    phases: [{
      phaseName: '终盘', rounds: '10~15回合', shopTier: '六本', covenantTarget: '6维多利亚 / 3坚守',
      fieldOperators: [
        { name: '涤火杰西卡', tier: 'IV', role: '核心' },
        { name: '白铁', tier: 'IV', role: '核心' },
        { name: '塞雷娅', tier: 'V', role: '核心' },
        { name: '水灯心', tier: 'III', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  // 坚守 (-25) + 坚守盾牌 (-15) + 塞雷娅 demoted to deadRegular (-8) = 52 (viable, NOT double-crushed to 38 blocked!)
  const demoteEval = evaluateCompUnderBans(victoriaDemote, { bannedCovenants: ['坚守', '聚合'], bannedOperators: ['塞雷娅'] });
  assert.equal(demoteEval.score, 52);
  assert.equal(demoteEval.status, 'viable');
  assert.ok(!demoteEval.blockedReasons.some(r => r.includes('终盘主力【塞雷娅】')));

  // P1-4b: Flex 1调和 (coreCount2Count === 0) does NOT dock -18; coreCount2Count === 1 docks -18; >= 2 blocks (-45)
  const flexHarmony = makePlazaComp({
    id: 'plaza-flex-harmony',
    title: '四炎灵巧走地流',
    covenants: ['4炎（刚需）', '1调和'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['炎'], criticalOperators: ['仇白'] },
    phases: [{
      phaseName: '终盘', rounds: '10~15回合', shopTier: '六本', covenantTarget: '4炎 / 1调和',
      fieldOperators: [
        { name: '仇白', tier: 'IV', role: '核心' },
        { name: '风絮', tier: 'III', role: '上阵' },
        { name: '余', tier: 'IV', role: '上阵' },
      ],
      benchOperators: [], keyActions: [],
    }],
  });
  const flexHarmonyEval = evaluateCompUnderBans(flexHarmony, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(flexHarmonyEval.score, 100);
  assert.ok(!flexHarmonyEval.blockedReasons.some(r => r.includes('副引擎【1调和】')));

  const singleCore2Harmony = makePlazaComp({
    ...flexHarmony,
    id: 'plaza-one-core2-harmony',
    covenants: ['2炎（刚需）', '1调和'],
  });
  const singleCore2Eval = evaluateCompUnderBans(singleCore2Harmony, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(singleCore2Eval.score, 82);
  assert.ok(singleCore2Eval.blockedReasons.some(r => r.includes('副引擎【1调和】受限')));

  // P1-5: Namesake headline carries drop builtin comps to 81 (viable, NOT optimal / 100)
  for (const [compId, opName] of [
    ['kazimierz-fartooth-6', '玛恩纳'],
    ['kazimierz-fartooth-6', '远牙'],
    ['ursus-gravel-machine', '玛恩纳'],
    ['sargon-pozy-pepe-swift', '佩佩'],
    ['sargon-pozy-pepe-swift', '鸿雪'],
    ['kjerag-reprise-fast-four', '雪猎'],
    ['minor-pact-dynasty-logos', '逻各斯'],
    ['ursus-arcane-talulah', '塔露拉'],
  ] as const) {
    const c = META_COMPS.find(item => item.id === compId)!;
    const ev = evaluateCompUnderBans(c, { bannedCovenants: [], bannedOperators: [opName] });
    assert.equal(ev.score, 81, `${compId} banning ${opName}`);
    assert.equal(ev.status, 'viable', `${compId} banning ${opName}`);
  }

  // P2-8: Pre-match [⊞]-only partial-secondary heads-up in pivotAdvice
  const partialHeadsUp = evaluateCompUnderBans(iberiaChen, { bannedCovenants: ['精准'], bannedOperators: [] });
  assert.ok(
    partialHeadsUp.pivotAdvice.startsWith('先切「本局禁用干员」确认【霍尔海雅】未被禁；'),
    partialHeadsUp.pivotAdvice,
  );
  // Once in-match bannedOperators is non-empty, omit pre-match heads-up
  const afterPacket = evaluateCompUnderBans(iberiaChen, { bannedCovenants: ['精准'], bannedOperators: ['灰喉'] });
  assert.ok(!afterPacket.pivotAdvice.includes('先切「本局禁用干员」'), afterPacket.pivotAdvice);
  // When ALL secondary bonds are banned, operator is already confirmed dead -> omit heads-up
  assert.ok(!iberiaPre.pivotAdvice.includes('先切「本局禁用干员」'), iberiaPre.pivotAdvice);
});

test('harmony-boosted 3-stack workshop comps trigger isHarmonyCollapse when 调和 is banned', () => {
  const boostedHarmonyComp: MetaCompGuide = {
    id: 'workshop-harmony-boosted',
    title: '魔王锏薇薇安娜调和双核',
    subtitle: '调和补齐双3核',
    difficulty: '进阶公式',
    strategist: '阿米娅',
    strategistTip: '',
    sourceKind: 'custom',
    covenants: ['3卡西米尔（刚需）', '3莱塔尼亚（刚需）', '1调和'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['卡西米尔', '莱塔尼亚'], criticalOperators: ['锏'] },
    imageUrl: '',
    coreHighlight: '',
    equipmentTips: ['3·9-15回合 · 锏：变形同构体、维式重锤'],
    phases: [{
      phaseName: '3·9-15回合',
      rounds: '9~15回合',
      shopTier: '6本',
      covenantTarget: '3卡西米尔 / 3莱塔尼亚 / 1调和',
      fieldOperators: [
        { name: '魔王', tier: 'VI', role: '上阵' },
        { name: '锏', tier: 'VI', role: '核心' },
        { name: '薇薇安娜', tier: 'V', role: '上阵' },
      ],
      benchOperators: [],
      keyActions: [],
    }],
    roundPace: [{ round: 1, tier: 1, action: '' }],
  };

  const bannedHarmony = evaluateCompUnderBans(boostedHarmonyComp, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(bannedHarmony.status, 'blocked');
  assert.ok(bannedHarmony.score <= 45, `expected <= 45, got ${bannedHarmony.score}`);
  assert.ok(
    bannedHarmony.blockedReasons.some(r => r.includes('关键词条【调和】被禁，多组2人核心盟约无法激活')),
    bannedHarmony.blockedReasons.join('; '),
  );

  // Also counts 变形同构体 + transfer emblem toward raw count === 2 (e.g. 风笛 + 锏[维式重锤] = 2 raw 维多利亚 -> 3维多利亚)
  const emblemBoostedComp: MetaCompGuide = {
    ...boostedHarmonyComp,
    id: 'workshop-harmony-emblem-boosted',
    covenants: ['3维多利亚（刚需）', '3卡西米尔（刚需）', '1调和'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['维多利亚', '卡西米尔'], criticalOperators: ['锏'] },
    phases: [{
      ...boostedHarmonyComp.phases[0],
      fieldOperators: [
        { name: '魔王', tier: 'VI', role: '上阵' },
        { name: '锏', tier: 'VI', role: '核心' },
        { name: '砾', tier: 'II', role: '上阵' },
        { name: '风笛', tier: 'V', role: '上阵' },
      ],
    }],
  };
  const emblemBanned = evaluateCompUnderBans(emblemBoostedComp, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(emblemBanned.status, 'blocked');
  assert.ok(
    emblemBanned.blockedReasons.some(r => r.includes('关键词条【调和】被禁，多组2人核心盟约无法激活')),
    emblemBanned.blockedReasons.join('; '),
  );

  // Comp whose terminal board already has 3 genuine members per core must NOT falsely trigger harmony collapse
  const genuineThreeCoreComp: MetaCompGuide = {
    ...boostedHarmonyComp,
    id: 'workshop-genuine-three-core',
    covenants: ['3炎（刚需）', '3维多利亚（刚需）', '1调和'],
    banPolicy: { strictCoreOnly: true, coreCovenants: ['炎', '维多利亚'], criticalOperators: ['仇白'] },
    equipmentTips: [],
    phases: [{
      ...boostedHarmonyComp.phases[0],
      fieldOperators: [
        { name: '仇白', tier: 'IV', role: '核心' },
        { name: '风絮', tier: 'III', role: '上阵' },
        { name: '余', tier: 'IV', role: '上阵' },
        { name: '涤火杰西卡', tier: 'IV', role: '上阵' },
        { name: '水灯心', tier: 'III', role: '上阵' },
        { name: '风笛', tier: 'V', role: '上阵' },
      ],
    }],
  };
  const genuineEval = evaluateCompUnderBans(genuineThreeCoreComp, { bannedCovenants: ['调和'], bannedOperators: [] });
  assert.equal(genuineEval.status, 'optimal');
  assert.ok(!genuineEval.blockedReasons.some(r => r.includes('多组2人核心盟约无法激活')));
});

test('all 26 covenants support full pinyin and pinyin initials search', () => {
  const all26 = [...ALL_CORE_COVENANT_NAMES, ...ALL_SUB_COVENANT_NAMES];
  assert.equal(all26.length, 26);

  for (const cov of all26) {
    assert.ok(
      Object.hasOwn(COVENANT_SEARCH_ALIASES, cov) && COVENANT_SEARCH_ALIASES[cov].length >= 2,
      `missing pinyin aliases for covenant: ${cov}`,
    );
    assert.ok(matchesCovenantQuery(cov, cov), `chinese exact match failed for ${cov}`);
    for (const alias of COVENANT_SEARCH_ALIASES[cov]) {
      assert.ok(
        matchesCovenantQuery(cov, alias),
        `alias "${alias}" did not match covenant "${cov}"`,
      );
      assert.ok(
        matchCovenantsByQuery(alias).includes(cov),
        `matchCovenantsByQuery("${alias}") did not include "${cov}"`,
      );
    }
    const tokens = getCovenantSearchTokens(cov);
    assert.ok(tokens.includes(cov));
  }

  // Explicit blind-test high-frequency queries
  assert.deepEqual(matchCovenantsByQuery('kxm'), ['卡西米尔']);
  assert.deepEqual(matchCovenantsByQuery('KXME'), ['卡西米尔']);
  assert.deepEqual(matchCovenantsByQuery('kaximier'), ['卡西米尔']);
  assert.ok(matchCovenantsByQuery('xlg').includes('谢拉格'));
  assert.ok(matchCovenantsByQuery('xlg').includes('叙拉古'));
  assert.deepEqual(matchCovenantsByQuery('wss'), ['乌萨斯']);
  assert.deepEqual(matchCovenantsByQuery('uss'), ['乌萨斯']);
  assert.deepEqual(matchCovenantsByQuery('ursus'), ['乌萨斯']);
  assert.deepEqual(matchCovenantsByQuery('ltny'), ['莱塔尼亚']);
  assert.deepEqual(matchCovenantsByQuery('srg'), ['萨尔贡']);
  assert.deepEqual(matchCovenantsByQuery('seg'), ['萨尔贡']);
  assert.deepEqual(matchCovenantsByQuery('wdly'), ['维多利亚']);
  assert.deepEqual(matchCovenantsByQuery('ybly'), ['伊比利亚']);
  assert.deepEqual(matchCovenantsByQuery('age'), ['阿戈尔']);
  assert.deepEqual(matchCovenantsByQuery('yan'), ['炎']);
  assert.deepEqual(matchCovenantsByQuery('jz'), ['精准']);
  assert.deepEqual(matchCovenantsByQuery('as'), ['奥术']);
  assert.deepEqual(matchCovenantsByQuery('xfgy'), ['协防干员']);
  assert.deepEqual(matchCovenantsByQuery('tzr'), ['投资人']);

  // Formatted comp covenant label (e.g. "3卡西米尔（刚需）") matches pinyin initials too
  assert.ok(matchesCovenantQuery('3卡西米尔（刚需）', 'kxm'));
  assert.ok(matchesCovenantQuery('3乌萨斯（刚需）', 'uss'));
  assert.ok(matchesCovenantQuery('3萨尔贡（刚需）', 'seg'));
  assert.ok(!matchesCovenantQuery('3乌萨斯（刚需）', 'kxm'));

  // Shared plaza & desktop comp filter matches covenant pinyin initials & aliases
  const allEvals = rankCompsByBanState(META_COMPS, { bannedCovenants: [], bannedOperators: [] });
  const runSearch = (query: string) =>
    filterAndSortEvaluations(allEvals, {
      sequence: 'all',
      difficulty: '全部',
      sourceFilter: DEFAULT_SOURCE_FILTER,
      sortMode: 'fit',
      searchQuery: query,
      favoriteIds: new Set(),
    });
  const expectCovMatch = (query: string, expectedCov: string) => {
    const expectedIds = META_COMPS
      .filter(c => [...c.covenants, ...(c.cardCovenants ?? [])].some(tag => tag.includes(expectedCov)))
      .map(c => c.id);
    assert.ok(expectedIds.length > 0, `expected built-in comps for ${expectedCov}`);
    const matchedIds = new Set(runSearch(query).map(ev => ev.comp.id));
    for (const id of expectedIds) {
      assert.ok(matchedIds.has(id), `plaza search "${query}" missed ${expectedCov} comp ${id}`);
    }
  };
  expectCovMatch('kxm', '卡西米尔');
  expectCovMatch('kxme', '卡西米尔');
  expectCovMatch('wdly', '维多利亚');
  expectCovMatch('xlg', '谢拉格');
  expectCovMatch('xlg', '叙拉古');
  expectCovMatch('uss', '乌萨斯');
  expectCovMatch('wss', '乌萨斯');
  expectCovMatch('seg', '萨尔贡');
  expectCovMatch('srg', '萨尔贡');

  // VISIBLE_BAN_OPERATORS searchIndex includes covenant pinyin tokens
  const nearl = VISIBLE_BAN_OPERATORS.find(op => op.bonds.includes('卡西米尔'));
  assert.ok(nearl, 'expected at least one Kazimierz operator in VISIBLE_BAN_OPERATORS');
  assert.ok(nearl!.searchIndex.includes('kxm') && nearl!.searchIndex.includes('kaximier'));
});

test('infographic cleanMd, extractPrepWarning dedup, and wrapTextAll kinsoku & orphan balancing', () => {
  // 1. FireShot fallback stripping + zero FireShot in whitelisted data files
  assert.equal(cleanMd('来源：《测试攻略》（FireShot 009/050，同帖抓取）。'), '来源：《测试攻略》。');
  assert.equal(cleanMd('来源：FireShot 017《卡西米尔玩法推荐》'), '来源：《卡西米尔玩法推荐》');
  assert.equal(cleanMd('补充纠偏（FireShot 012）：不屈卡西'), '补充纠偏：不屈卡西');
  assert.equal(
    readFileSync(new URL('../data/communityComps.ts', import.meta.url), 'utf8').includes('FireShot'),
    false,
    'communityComps.ts must not contain FireShot strings',
  );
  assert.equal(
    readFileSync(new URL('../data/strongholdData.ts', import.meta.url), 'utf8').includes('FireShot'),
    false,
    'strongholdData.ts must not contain FireShot strings',
  );
  for (const comp of META_COMPS) {
    for (const tip of comp.equipmentTips) {
      assert.equal(cleanMd(tip).includes('FireShot'), false, `${comp.id}: cleanMd missed FireShot`);
    }
  }

  // 2. extractPrepWarning collapses repeated operator warnings across stageNote / summary / unit.note
  const catalog = getActiveSeasonCatalog();
  let l = createDefaultWorkshopLineup(catalog);
  const s1Id = l.stages[0].id;
  l = addUnitToStage(l, s1Id, '砾', catalog).lineup;
  l = updateStageMeta(l, s1Id, { stageNote: '砾进图前记得下掉模组并带1技能，刷得更快' });
  l = updateStageUnit(l, s1Id, '砾', {
    skill: 1,
    note: '下掉模组，带1技能，绑定注射器+弹射器',
  }, catalog);
  l = { ...l, summary: { ...l.summary, build: '砾卸模组、带1技能；其余人正常过渡。' } };
  const warn = extractPrepWarning(l);
  assert.equal(warn.split('；').filter(seg => seg.includes('砾')).length, 1, `unexpected duplicate warning: ${warn}`);
  assert.ok(warn.includes('绑定注射器+弹射器'), `expected richest warning kept, got: ${warn}`);

  // 3. normalizeDisplayPunctuation & wrapTextAll: no leading commas, no single CJK char orphan lines
  assert.equal(normalizeDisplayPunctuation('下掉模组 ，绑定注射器+弹射器'), '下掉模组，绑定注射器+弹射器');
  const mockCtx = {
    measureText(text: string) {
      let w = 0;
      for (const ch of text) w += ch <= '\u00ff' ? 8 : 14;
      return { width: w };
    },
  } as unknown as Pick<CanvasRenderingContext2D, 'measureText'>;
  // Width fits 10 CJK chars (140px); 11-char CJK string would leave 1 orphan char「器」without balancing
  const balanced = wrapTextAll(mockCtx, '下掉模组绑定注射弹射器', 140);
  assert.equal(balanced.length, 2);
  assert.equal(balanced.join(''), '下掉模组绑定注射弹射器');
  assert.ok(balanced[1].length >= 2, `expected >= 2 chars on last line, got: ${JSON.stringify(balanced)}`);

  // Stray comma after space never lands at start of line
  const noLeadingComma = wrapTextAll(mockCtx, '下掉模组 ，绑定注射器+弹射器', 100);
  for (const line of noLeadingComma) {
    assert.ok(!/^[，,。；;：:！!？?、）】》」』]/.test(line), `leading punctuation on line: ${JSON.stringify(noLeadingComma)}`);
  }
});
