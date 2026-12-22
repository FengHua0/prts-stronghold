import assert from 'node:assert/strict';
import test from 'node:test';
import { getActiveSeasonCatalog, type SeasonEquipEntry } from '../data/seasonCatalog';
import { META_COMPS, TRANSFER_ITEM_RECIPES, type CompPhase, type MetaCompGuide } from '../data/strongholdData';
import { evaluateCompUnderBans } from '../utils/tacticalLogic';
import { createDefaultWorkshopLineup, workshopLineupToMetaCompGuide } from './lineupWorkshopModel';
import { readBattleReport } from './battleReportData';
import {
  buildCompGuideTacticalBrief,
  buildRibbonSummary,
  computeFittingLoadoutCount,
  filterSupplementalEquipmentTips,
  fittingRibbonCovenants,
  isRedundantEquipmentTip,
  transferRecipientLabel,
  type BuildCompGuideBriefInput,
} from './compGuideTacticalBrief';

function phase(overrides: Partial<CompPhase> = {}): CompPhase {
  return { phaseName: '成型', rounds: '14~15', shopTier: '六本', covenantTarget: '',
    fieldOperators: [], benchOperators: [], keyActions: [], ...overrides };
}

function guide(phases: CompPhase[], overrides: Partial<MetaCompGuide> = {}): MetaCompGuide {
  return { id: 'brief-test', title: '测试阵容', subtitle: '', difficulty: '进阶公式',
    strategist: '', strategistTip: '', covenants: [], imageUrl: '', coreHighlight: '',
    equipmentTips: [], phases, roundPace: [], ...overrides };
}

function input(comp: MetaCompGuide, phaseIndex = 0): BuildCompGuideBriefInput {
  return { comp, phaseIndex, round: 14, bans: { bannedCovenants: [], bannedOperators: [] },
    evaluation: { comp, score: 90, status: 'viable', statusLabel: '', blockedReasons: [], safeHighlights: [], pivotAdvice: '' } };
}

function report(self: number | null) {
  return readBattleReport({ capture: { self }, rounds: {}, players: {}, deck_pool: { operators: [
    { char_id: 'test-1', name: '空 弦', tier: 4, remaining: 0, total_copies: 9, in_shop_seats: [2] },
    { char_id: 'test-2', name: '砾', tier: 2, remaining: 6, total_copies: 12, in_shop_seats: [1] },
  ] } });
}

const op = (name: string, tier: string, role = '', note = '') => ({ name, tier, role, note });

test('HUD 折叠条使用工坊完整推荐，刚需前置，同组保序且不改主窗顺序', () => {
  const comp = workshopLineupToMetaCompGuide({
    ...createDefaultWorkshopLineup(),
    strategist: '铃兰 · 御守之力',
    alliances: [
      { name: '叙拉古', count: 6, required: true },
      { name: '精准', count: 3, required: false },
      { name: '迅捷', count: 2, required: true },
      { name: '聚合', count: 2, required: false },
    ],
  });
  const summary = buildRibbonSummary(comp, ['迅捷']);
  assert.equal(summary.strategist, '铃兰');
  assert.equal(summary.avatar, '/assets/strategies/26.png');
  assert.deepEqual(summary.covenants.map(c => [c.count, c.name, c.qual, c.isCore, c.isRequired, c.hit]), [
    ['6', '叙拉古', '刚需', true, true, false],
    ['2', '迅捷', '刚需', false, true, true],
    ['3', '精准', '', false, false, false],
    ['2', '聚合', '', false, false, false],
  ]);
  assert.equal(summary.title, '策略家：铃兰 · 御守之力\n6叙拉古（刚需）\n2迅捷（刚需）（本局已禁选）\n3精准\n2聚合');
  assert.deepEqual(comp.covenants, ['6叙拉古（刚需）', '3精准', '2迅捷（刚需）', '2聚合']);
});

test('HUD 折叠条允许只选策略家、只填盟约及空阵容，不臆造人数或头像', () => {
  const empty = workshopLineupToMetaCompGuide(createDefaultWorkshopLineup());
  assert.equal(buildRibbonSummary(empty, []).title, '');
  const strategy = buildRibbonSummary({ ...empty, strategist: '变形者集群（复奏）' }, []);
  assert.equal(strategy.strategist, '变形者集群');
  assert.deepEqual(strategy.covenants, []);
  const bonds = buildRibbonSummary({ ...empty, covenants: ['精准', '迅捷(核心)', '3炎（必选）'] }, []);
  assert.equal(bonds.avatar, undefined);
  assert.equal(bonds.strategist, '');
  assert.deepEqual(bonds.covenants.map(c => [c.name, c.count, c.isRequired, c.isCore]), [
    ['炎', '3', true, true], ['迅捷', '', false, true], ['精准', '', false, false],
  ]);
});

test('HUD 顶栏按完整工坊推荐折叠，禁选不丢失刚需信息，宽度恢复时不预留 +N', () => {
  const comp = workshopLineupToMetaCompGuide({
    ...createDefaultWorkshopLineup(),
    strategist: '大嘴莫布',
    title: '大嘴莫布不屈骑士团-卡西米尔玛恩纳',
    alliances: [
      { name: '突袭', count: 3, required: false },
      { name: '不屈', count: 4, required: true },
      { name: '卡西米尔', count: 6, required: true },
    ],
  });
  const summary = buildRibbonSummary(comp, ['不屈']);
  assert.equal(summary.compTitle, comp.title);
  assert.equal(summary.avatar, '/assets/strategies/11.png');
  assert.deepEqual(summary.covenants.map(c => [c.name, c.isRequired, c.hit]), [
    ['卡西米尔', true, false], ['不屈', true, true], ['突袭', false, false],
  ]);
  const widths = [56.5, 36.5, 34];
  assert.deepEqual([131, 118.5, 119, 131].map(w => fittingRibbonCovenants(widths, w, 2, 22)), [3, 1, 2, 3]);
});

test('HUD 折叠条按优先级（刚需 > 核心 > 人数 > 原序）排序，且多刚需上限折成 +N', () => {
  const empty = workshopLineupToMetaCompGuide(createDefaultWorkshopLineup());
  const manyRequired = buildRibbonSummary({
    ...empty,
    strategist: '铃兰',
    covenants: ['2迅捷（刚需）', '3精准（刚需）', '6维多利亚（刚需）', '2灵巧（刚需）', '2聚合'],
  }, []);
  assert.deepEqual(manyRequired.covenants.map(c => `${c.count}${c.name}`), [
    '6维多利亚', '3精准', '2迅捷', '2灵巧', '2聚合',
  ]);

  // 4 枚刚需盟约：即使空间极宽也最多显示前 3 枚，余下折成 +N；窄宽下自动降到 2 枚 + +N
  const reqWidths = [74, 62, 62, 62];
  assert.equal(fittingRibbonCovenants(reqWidths, 400, 2, 22), 3);
  assert.equal(fittingRibbonCovenants(reqWidths, 225, 2, 22), 2);
  assert.equal(fittingRibbonCovenants(reqWidths, 162, 2, 22), 2);
  assert.equal(fittingRibbonCovenants(reqWidths, 161, 2, 22), 1);

  // 仅 3 枚时刚好全部放得下不预留 +N；放不下则退回 2 枚 + +1
  const threeWidths = [74, 62, 62];
  assert.equal(fittingRibbonCovenants(threeWidths, 202, 2, 22), 3);
  assert.equal(fittingRibbonCovenants(threeWidths, 201, 2, 22), 2);

  // 4 枚常规混合（2 刚需 + 2 非刚需）：上限 3 枚 + +1，极窄退至 0 枚 + +4
  const mixedWidths = [73.5, 62, 36, 36];
  assert.equal(fittingRibbonCovenants(mixedWidths, 300, 2, 22), 3);
  assert.equal(fittingRibbonCovenants(mixedWidths, 199.5, 2, 22), 3);
  assert.equal(fittingRibbonCovenants(mixedWidths, 199, 2, 22), 2);
  assert.equal(fittingRibbonCovenants(mixedWidths, 161.5, 2, 22), 2);
  assert.equal(fittingRibbonCovenants(mixedWidths, 161, 2, 22), 1);
  assert.equal(fittingRibbonCovenants(mixedWidths, 76, 2, 22), 0);
});

test('中期合并目标盟约，保留完整配装说明，按核心优先列出换人', () => {
  const tip = '空弦装备谢拉格不融冰。冻结覆盖稳定后再给其他输出补装备。';
  const comp = guide([phase(), phase({
    phaseName: '中期', rounds: '6~10', covenantTarget: '3 谢拉格 / 6谢拉格',
    keyActions: [' 【推导】保留变形同构体 ', '【推导】保留变形同构体'],
    fieldOperators: [op('耶拉', 'III', '', '提供谢拉格不融冰'), op('砾', 'II')],
  }), phase({ fieldOperators: [op('「砾」', 'II'), op('霍尔海雅', 'VI'), op('空弦', 'IV', '主C')] })],
  { equipmentTips: [tip, '留乌萨斯呼吸器'], coverOps: ['空弦'] });
  const brief = buildCompGuideTacticalBrief({ ...input(comp, 1), liveReport: report(1) });
  const chip = brief.covenantChips.find(c => c.name === '谢拉格');
  assert.equal(chip?.count, 6);
  assert.equal(chip?.active, true);
  assert.deepEqual(brief.actionBullets, ['【推导】保留变形同构体']);
  assert.deepEqual(brief.equipmentBullets, comp.equipmentTips);
  assert.equal(brief.isSynthesizedEquipmentFallback, false);
  assert.deepEqual(brief.matchedTransferRecipeIds, []);
  assert.equal(brief.featuredLoadouts.length, 3);
  const item = brief.featuredLoadouts.find(i => i.kind === 'equip' && i.name === '谢拉格不融冰')!;
  assert.equal(item.kind, 'equip');
  assert.equal(item.stageBound, true);
  assert.ok(item.trapId);
  assert.equal(item.holderOp, '空弦');
  const card = brief.transitionCard;
  assert.equal(card.kind, 'next-phase');
  assert.equal(card.nextPhaseIndex, 2);
  assert.equal(card.nextPhaseLabel, '3 · 14~15');
  assert.deepEqual(card.outgoingOps, ['耶拉']);
  assert.deepEqual(card.incomingOps, [
    { name: '空弦', tier: 'IV', isCore: true, poolRemaining: 0, inShop: false },
    { name: '霍尔海雅', tier: 'VI', isCore: false, poolRemaining: null, inShop: false },
  ]);
});

test('所有转职底材单穿均为普通装备，同构体分在其他人或其他句也不能凑配方', () => {
  for (const recipe of TRANSFER_ITEM_RECIPES) {
    const base = recipe.baseEquipmentName;
    const comp = guide([phase({ fieldOperators: [op('砾', 'II', '', `带${base}`), op('空弦', 'III', '', '变形同构体')] })],
      { equipmentTips: [`保留变形同构体。${base}给砾。`], coreHighlight: '零转职' });
    const brief = buildCompGuideTacticalBrief(input(comp));
    assert.deepEqual(brief.matchedTransferRecipeIds, [], base);
    const item = brief.allFeaturedLoadouts.find(i => i.kind === 'equip' && i.name === base)!;
    assert.equal(item.kind, 'equip');
    assert.equal(item.holderOp, '砾');
  }
  const comp = guide([phase({ fieldOperators: [op('砾', 'II', '', '没有变形同构体+维式重锤')] })],
    { equipmentTips: ['变形同构体+坚固维式重锤', '不转精准，单带精准狙击镜'] });
  assert.deepEqual(buildCompGuideTacticalBrief(input(comp)).matchedTransferRecipeIds, []);
});

test('零转职配装保留六件普通散件及各自佩戴者，不按全局推荐人分配', () => {
  const pairs = [
    ['玛恩纳', '精准狙击镜'], ['瑕光', '灵巧涡轮手套'], ['锏', '维式重锤'],
    ['砾', '伊比利亚骨刺刀'], ['史尔特尔', '坚守盾牌'], ['耀骑士临光', '叙拉古正装'],
  ];
  const catalog = getActiveSeasonCatalog();
  const lineup = createDefaultWorkshopLineup(catalog);
  lineup.stages[0].units = pairs.map(([opId, equip]) => ({
    opId, tier: catalog.operatorByName.get(opId)!.tier, skill: 1, isCore: true, equips: [equip], note: '',
  }));
  const comp = workshopLineupToMetaCompGuide(lineup, catalog);
  const brief = buildCompGuideTacticalBrief(input(comp));
  assert.deepEqual(brief.matchedTransferRecipeIds, []);
  assert.deepEqual(new Map(brief.allFeaturedLoadouts.filter(i => i.kind === 'equip').map(i => [i.holderOp, i.name])), new Map(pairs.map(([name, equip]) => [name, equip])));
});

test('大嘴莫布六卡和 Pith 阿戈尔：按工坊实际双持者配转职，优先于同名散件、文本及推荐人', () => {
  const catalog = getActiveSeasonCatalog();
  const cases = [
    { strategist: '大嘴莫布', target: '不屈', base: '不屈弹射器', holder: '耀骑士临光', single: '砾',
      others: ['玛恩纳', '风丸', '史尔特尔', '瑕光'], tip: '不屈转给玛恩纳' },
    { strategist: 'Pith', target: '阿戈尔', base: '阿戈尔重刃', holder: '帕拉斯', single: '斯卡蒂',
      others: ['盟约·辅助干员', '锏', '浊心斯卡蒂', '幽灵鲨'], tip: '阿戈尔转给锏' },
    { strategist: 'Pith', target: '维多利亚', base: '维式重锤', holder: '锏', single: '哈洛德',
      others: ['灵知', '塞雷娅', '魔王', '佩佩'], tip: '维多利亚转给塞雷娅' },
  ];
  for (const c of cases) {
    const lineup = createDefaultWorkshopLineup(catalog);
    lineup.strategist = c.strategist;
    lineup.summary.gear = c.tip;
    lineup.stages[0].units = [c.single, ...c.others, c.holder].map(opId => ({
      opId, tier: catalog.operatorByName.get(opId)!.tier, skill: 1, isCore: opId === c.holder,
      equips: opId === c.holder ? [c.base, '变形同构体'] : opId === c.single ? [c.base] : [],
      note: opId === c.others[1] ? `备选变形同构体 + ${c.base}` : '',
    }));
    const comp = { ...workshopLineupToMetaCompGuide(lineup, catalog), sourceKind: 'plaza' as const, id: 'plaza-lineup' };
    const bans = { bannedCovenants: [], bannedOperators: [] };
    const brief = buildCompGuideTacticalBrief({ comp, bans, evaluation: evaluateCompUnderBans(comp, bans), phaseIndex: 0, round: 1, catalog });
    const transfers = brief.allFeaturedLoadouts.filter(i => i.kind === 'transfer');
    assert.deepEqual(transfers.map(t => [t.targetCovenant, t.recipients]), [[c.target, [c.holder]]]);
    const single = brief.allFeaturedLoadouts.find(i => i.kind === 'equip' && i.name === c.base);
    assert.ok(single?.kind === 'equip' && single.holderOp === c.single);
  }
});

test('转职必须有明确佩戴依据：备注、整备区指定、原生盟约及赠送者、空态', () => {
  const comp = guide([phase({
    fieldOperators: [op('耶拉', 'III', '', '提供谢拉格不融冰'), op('灵知', 'IV', '', '变形同构体+谢拉格不融冰'), op('霍尔海雅', 'IV')],
    benchOperators: [{ name: '空弦', tier: 'III', note: '整备区' }],
  })], { equipmentTips: ['谢拉格转给逻各斯；霍尔海雅过渡，凑谢拉格转。'] });
  const recipients = () => buildCompGuideTacticalBrief(input(comp)).allFeaturedLoadouts
    .find(i => i.kind === 'transfer')!.recipients;
  assert.deepEqual(recipients(), []);
  assert.equal(transferRecipientLabel(recipients()), '凑盟约转职');
  comp.equipmentTips = ['变形同构体 + 谢拉格不融冰交给【空弦】'];
  assert.deepEqual(recipients(), ['空弦']);
  comp.equipmentTips = ['谢拉格转给耶拉'];
  assert.deepEqual(recipients(), ['耶拉']);
  comp.phases[0].fieldOperators[2].note = '装备变形同构体+谢拉格不融冰';
  assert.deepEqual(recipients(), ['霍尔海雅']);
  assert.equal(transferRecipientLabel(recipients()), '给 霍尔海雅');
});

test('全部内置阵容的配装佩戴者均在该阵容上阵或整备名单中', () => {
  for (const comp of META_COMPS) {
    const roster = new Set(comp.phases.flatMap(p => [...p.fieldOperators, ...p.benchOperators].map(o => o.name)));
    for (const item of buildCompGuideTacticalBrief(input(comp)).allFeaturedLoadouts) {
      const names = item.kind === 'transfer' ? item.recipients : item.holderOp ? [item.holderOp] : [];
      for (const name of names) assert.ok(roster.has(name), `${comp.title}: ${name}`);
    }
  }
});

test('同句盟约和底材中的阿不遮挡真正的单字佩戴者', () => {
  const comp = guide([phase({ fieldOperators: [op('阿', 'V')] })], { equipmentTips: ['阿戈尔转给【阿】'] });
  const first = () => buildCompGuideTacticalBrief(input(comp)).allFeaturedLoadouts[0];
  const transfer = first();
  assert.ok(transfer.kind === 'transfer');
  assert.deepEqual(transfer.recipients, ['阿']);
  comp.equipmentTips = ['阿戈尔重刃给阿'];
  const equip = first();
  assert.ok(equip.kind === 'equip');
  assert.equal(equip.holderOp, '阿');
});

test('括号内备选分支不借用主配方的同构体和佩戴者，多个转职目标各自归属', () => {
  const comp = guide([phase({ fieldOperators: [op('陨星', 'I'), op('溯光星源', 'V'), op('温蒂', 'IV')] })], {
    equipmentTips: ['奥术法阵配变形同构体交给陨星（Ban 陨星则换灵巧涡轮手套给溯光星源）', '可把精准转给温蒂或转伊比利亚开 6 伊保命'],
  });
  const items = buildCompGuideTacticalBrief(input(comp)).allFeaturedLoadouts;
  const recipients = new Map(items.filter(i => i.kind === 'transfer').map(i => [i.targetCovenant, i.recipients]));
  assert.deepEqual(recipients.get('奥术'), ['陨星']);
  assert.deepEqual(recipients.get('精准'), ['温蒂']);
  assert.deepEqual(recipients.get('伊比利亚'), []);
  assert.equal(recipients.has('灵巧'), false);
  assert.ok(items.some(i => i.kind === 'equip' && i.name === '灵巧涡轮手套' && i.holderOp === '溯光星源'));
});

test('终局展示当前席位卡池、禁选、替补与首领提示', () => {
  const comp = guide([phase(), phase({
    covenantTarget: '4谢拉格', fieldOperators: [op('砾', 'II', '灵动补位'), op('“空弦”', 'IV', '核心')],
    benchOperators: [{ name: '「砾」', tier: 'II', note: ' 临时前排 ' }], keyActions: ['进图前卸模组'],
  })], { strategistTip: '进图前卸模组', equipmentTips: ['纠错：不要提前卖出', '配装保持不变'],
    coreHighlight: '保留核心（按局势换前排）。', roundPace: [{ round: 14, tier: 6, action: '备战' }, { round: 15, tier: 6, action: ' 决战 ' }] });
  const request = input(comp, comp.phases.length - 1);
  request.bans.bannedCovenants.push('谢拉格');
  request.evaluation.pivotAdvice = ' 保留转型空间 ';
  const brief = buildCompGuideTacticalBrief({ ...request, liveReport: report(1), round: 15 });
  assert.ok(brief.covenantChips.find(c => c.name === '谢拉格' && c.isCore && c.isBanned));
  assert.deepEqual(brief.prepWarnings, ['进图前卸模组', '纠错：不要提前卖出']);
  assert.deepEqual(brief.equipmentBullets, ['配装保持不变']);
  assert.equal(brief.totalEquipmentTipsCount, 2);
  assert.deepEqual(brief.transitionCard, {
    kind: 'endgame', pivotAdvice: '保留转型空间', bossRoundTip: '决战',
    benchFlexOps: [{ name: '「砾」', tier: 'II', role: '临时前排' }],
    livePoolWatch: [
      { name: '“空弦”', tier: 'IV', remaining: 0, total: 9, inShop: false },
      { name: '砾', tier: 'II', remaining: 6, total: 12, inShop: true },
    ],
  });
  request.evaluation.pivotAdvice = '';
  const card = buildCompGuideTacticalBrief({ ...request, phaseIndex: 99, liveReport: report(null) }).transitionCard;
  assert.equal(card.kind, 'endgame');
  assert.equal(card.bossRoundTip, '备战');
  assert.equal(card.pivotAdvice, '按局势换前排');
  assert.equal(card.livePoolWatch[0].inShop, true);
});

test('极简草稿从阶段回合及干员备注生成简报', () => {
  const comp = guide([phase({ rounds: '第2-3轮', fieldOperators: [op('砾', 'II', '', ' 先站前排\n 再移到侧面 ')] })], {
    strategistTip: '保留经济', roundPace: [
      { round: 1, tier: 1, action: '开局' }, { round: 2, tier: 2, action: ' 上砾 ' },
      { round: 3, tier: 2, action: '升级' }, { round: 4, tier: 3, action: '转型' },
    ],
  });
  const brief = buildCompGuideTacticalBrief(input(comp, -8));
  assert.deepEqual(brief.actionBullets, ['R2（2本）：上砾', 'R3（2本）：升级']);
  assert.deepEqual(brief.equipmentBullets, ['砾：先站前排 · 再移到侧面']);
  assert.equal(brief.isSynthesizedEquipmentFallback, true);
  assert.equal(brief.totalEquipmentTipsCount, 0);
  assert.ok(brief.covenantChips.length);
  comp.phases[0].rounds = 'R3';
  assert.deepEqual(buildCompGuideTacticalBrief(input(comp)).actionBullets, ['R3（2本）：升级']);
  comp.roundPace = [];
  assert.deepEqual(buildCompGuideTacticalBrief(input(comp)).actionBullets, ['保留经济']);
});

test('无阶段时保留终局建议与策士提示', () => {
  const comp = guide([], { strategistTip: ' 策士提示 ', equipmentTips: ['装备建议'] });
  const request = input(comp);
  request.evaluation.pivotAdvice = ' 转型建议 ';
  assert.deepEqual(buildCompGuideTacticalBrief(request), {
    covenantChips: [], actionBullets: [], allActionBullets: [], hasMoreActions: false,
    transitionCard: { kind: 'endgame', pivotAdvice: '转型建议', benchFlexOps: [], livePoolWatch: [], bossRoundTip: '策士提示' },
    featuredLoadouts: [], allFeaturedLoadouts: [], equipmentBullets: [], totalEquipmentTipsCount: 0, isSynthesizedEquipmentFallback: false,
    prepWarnings: [], matchedTransferRecipeIds: [],
    bannedStageOperators: [], bannedStageOperatorsSummary: '',
  });
});

test('长攻略限制条数，优先基础装备并消耗完整装备名', () => {
  const catalog = getActiveSeasonCatalog();
  const equipNames = ['镜片', '精制镜片', '手甲', '长弓', '护腕', '护腿', '短弓', '纹章'];
  const makeEquip = (name: string): SeasonEquipEntry => ({
    id: name, trapId: name + 'ID', name, tier: 3, price: 3, category: '核心装备', normalDesc: '保持全部原文；第二句', eliteDesc: '',
  });
  const equips = ['精制镜片★', ...equipNames].map(makeEquip);
  const request = input(guide([phase({
    keyActions: Array.from({ length: 10 }, (_, i) => '行动' + i),
    covenantTarget: Object.keys(catalog.covenantThresholds).slice(0, 8).map(name => '9' + name).join('/'),
    fieldOperators: [op('砾', 'II', '', '精制镜片')],
  }), phase({ fieldOperators: Array.from({ length: 9 }, (_, i) => op('候选' + i, i % 2 ? '5' : 'IV')) })], {
    equipmentTips: [equipNames.slice(1).join('、'), ...Array.from({ length: 9 }, (_, i) => '配装说明' + i)],
  }));
  request.catalog = { ...catalog, equips };
  const brief = buildCompGuideTacticalBrief(request);
  assert.equal(brief.covenantChips.length, 6);
  assert.equal(brief.actionBullets.length, 3);
  assert.equal(brief.allActionBullets.length, 10);
  assert.equal(brief.hasMoreActions, true);
  assert.equal(brief.transitionCard.kind, 'next-phase');
  assert.equal(brief.transitionCard.incomingOps.length, 6);
  assert.equal(brief.transitionCard.incomingOps[0].tier, '5');
  assert.equal(brief.transitionCard.overflowIncomingCount, 3);
  assert.equal(brief.featuredLoadouts.length, 4);
  assert.equal(brief.allFeaturedLoadouts.length, 7);
  assert.equal(brief.equipmentBullets.length, 5);
  assert.equal(brief.totalEquipmentTipsCount, 10);
  request.comp.equipmentTips = [];
  const single = buildCompGuideTacticalBrief(request);
  assert.deepEqual(single.featuredLoadouts, [{
    kind: 'equip', trapId: '精制镜片ID', name: '精制镜片', tier: 3, category: '核心装备', covenant: '',
    holderOp: '砾', stageBound: true, summary: '保持全部原文',
  }]);
});

test('分阶段前缀的出装提示按当前阶段就地过滤，总条数仍完整保留', () => {
  const comp = guide([phase({ rounds: '1~3' }), phase({ rounds: '4~8' }), phase({ rounds: '9~15' })], {
    equipmentTips: [
      '核心装备为「变形同构体+谢拉格不融冰」给荒芜拉普兰德。',
      '1·1-3回合前期：留低费精准配件。',
      '2·4-8回合中期：留意耶拉白送不融冰。',
      '3·9-15回合终盘：荒芜拉普兰德合成谢拉格转。',
    ],
  });
  const p1 = buildCompGuideTacticalBrief(input(comp, 0));
  assert.deepEqual(p1.equipmentBullets, [
    '核心装备为「变形同构体+谢拉格不融冰」给荒芜拉普兰德。',
    '1·1-3回合前期：留低费精准配件。',
  ]);
  assert.equal(p1.totalEquipmentTipsCount, 4);

  const p3 = buildCompGuideTacticalBrief(input(comp, 2));
  assert.deepEqual(p3.equipmentBullets, [
    '核心装备为「变形同构体+谢拉格不融冰」给荒芜拉普兰德。',
    '3·9-15回合终盘：荒芜拉普兰德合成谢拉格转。',
  ]);
});

test('普通编号出装条目（1. / 2. / 1、）不会被阶段作用域正则误吞', () => {
  const comp = guide([phase({ rounds: '1~3' }), phase({ rounds: '4~8' })], {
    equipmentTips: [
      '1. 主C优先合赤金并拉满输出装。',
      '2. 副C带源石补充回能。',
      '1、开局挂件随用随拆。',
      '阶段2：第4回合后再补辅助装。',
    ],
  });
  const p1 = buildCompGuideTacticalBrief(input(comp, 0));
  assert.deepEqual(p1.equipmentBullets, [
    '1. 主C优先合赤金并拉满输出装。',
    '2. 副C带源石补充回能。',
    '1、开局挂件随用随拆。',
  ]);
});

test('featuredLoadouts 跨类型按 stageBound 优先排序，并区分重复公式与非合成补充提示', () => {
  const catalog = getActiveSeasonCatalog();
  const comp = guide([
    phase({
      rounds: '1~4',
      fieldOperators: [op('砾', 'II', '', '带红色注射器')],
    }),
    phase({
      rounds: '10~15',
      fieldOperators: [op('空弦', 'IV', '主C', '给谢拉格转')],
    }),
  ], {
    equipmentTips: [
      '核心装备为「变形同构体+谢拉格不融冰」给空弦。',
      '砾带红色注射器加快再部署。',
      '前期留经济不空刷商店，优先保血量连胜。',
      '1·1-4回合：观察全队路线后再决定转职归属。',
    ],
  });
  const request = input(comp, 0);
  request.catalog = {
    ...catalog,
    equips: [
      ...catalog.equips,
      { id: 'red-syringe', trapId: 'trap_red_syringe', name: '红色注射器', tier: 2, price: 2, category: '核心装备', normalDesc: '缩短再部署时间', eliteDesc: '' },
    ],
  };
  const brief = buildCompGuideTacticalBrief(request);
  assert.equal(brief.featuredLoadouts[0].kind, 'equip');
  assert.equal(brief.featuredLoadouts[0].stageBound, true);
  assert.equal(brief.featuredLoadouts[1].kind, 'transfer');
  assert.equal(brief.featuredLoadouts[1].stageBound, false);

  assert.equal(isRedundantEquipmentTip(comp.equipmentTips[0], brief.featuredLoadouts), true);
  assert.equal(isRedundantEquipmentTip(comp.equipmentTips[1], brief.featuredLoadouts), true);
  assert.equal(isRedundantEquipmentTip(comp.equipmentTips[2], brief.featuredLoadouts), false);
  assert.deepEqual(filterSupplementalEquipmentTips(comp.equipmentTips, brief.featuredLoadouts), [
    '前期留经济不空刷商店，优先保血量连胜。',
    '1·1-4回合：观察全队路线后再决定转职归属。',
  ]);
});

test('bannedStageOperators 汇总当前阶段在场/整备/核心禁用干员并在超过 4 人时截断摘要', () => {
  const comp = guide([
    phase({
      fieldOperators: [op('空弦', 'IV'), op('砾', 'II'), op('“暴躁铁皮”', 'II'), op('灵知', 'V')],
      benchOperators: [{ name: '华法琳', tier: 'III', note: '' }],
    }),
  ], {
    coverOps: ['耶拉'],
    banPolicy: { criticalOperators: ['雪猎'] },
  });

  const reqSmall = input(comp, 0);
  reqSmall.bans.bannedOperators.push('空弦', '暴躁铁皮', '华法琳');
  const briefSmall = buildCompGuideTacticalBrief(reqSmall);
  assert.deepEqual(briefSmall.bannedStageOperators, ['空弦', '“暴躁铁皮”', '华法琳']);
  assert.equal(briefSmall.bannedStageOperatorsSummary, '禁选干员：空弦、“暴躁铁皮”、华法琳');

  const reqMany = input(comp, 0);
  reqMany.bans.bannedOperators.push('空弦', '砾', '暴躁铁皮', '灵知', '华法琳', '雪猎');
  const briefMany = buildCompGuideTacticalBrief(reqMany);
  assert.equal(briefMany.bannedStageOperators.length, 6);
  assert.equal(briefMany.bannedStageOperatorsSummary, '禁选干员：空弦、砾、“暴躁铁皮”、灵知等6人');
});

test('prepWarnings 从多句长段落中精准抽取核心避坑/错题本警示句，避免被前导升本句挤出视野', () => {
  const comp = guide([
    phase({
      keyActions: [
        '前期3回合直接升三本稳血，4回合继续贪利息搜核心干员。【错题本】切忌把不屈弹射器交给工具人，否则后期主C缺输出直接翻车！',
        '五本稳血过渡；千万别提前卖掉整备区奇迹干员。',
        '前期优先拿低费守线，【避坑】不要在三本空刷搜五费卡',
      ],
    }),
  ]);
  const brief = buildCompGuideTacticalBrief(input(comp, 0));
  assert.deepEqual(brief.prepWarnings, [
    '【错题本】切忌把不屈弹射器交给工具人，否则后期主C缺输出直接翻车！',
    '千万别提前卖掉整备区奇迹干员。',
    '【避坑】不要在三本空刷搜五费卡',
  ]);
});

test('computeFittingLoadoutCount 仅在真实超出视口高度时预留底部按钮并隐藏后续配装', () => {
  // 4 rows × 36px + 3 × 6px = 162px -> fits completely in 180px (0 hidden)
  assert.equal(computeFittingLoadoutCount([36, 36, 36, 36], 180, 6, 28), 4);
  // Exact boundary 162px -> still fits all 4
  assert.equal(computeFittingLoadoutCount([36, 36, 36, 36], 162, 6, 28), 4);
  // 160px < 162px -> reserve 28px -> budget 132px -> 3 rows need 120px <= 132px -> show 3, hide 1
  assert.equal(computeFittingLoadoutCount([36, 36, 36, 36], 160, 6, 28), 3);
  // 9 rows in 280px -> reserve 28px -> budget 252px -> 6 rows need 6*36 + 5*6 = 246px <= 252px -> show 6, hide 3
  assert.equal(computeFittingLoadoutCount(Array(9).fill(36), 280, 6, 28), 6);
  // Extreme cramped height still keeps at least 1 row
  // 视口极窄不足完整放下第 1 条（扣除 footerReserve）时退让为 0，由底部按钮一键查看全部，严禁半截裁切
  assert.equal(computeFittingLoadoutCount([40, 40], 20, 6, 28), 0);
  assert.equal(computeFittingLoadoutCount([36, 36], 64, 6, 28), 1);
});
