import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkshopLineup } from '../src/desktop/lineupWorkshopModel';
import { validate, consumables, readJSON } from '../scripts/validate-mechanisms.mts';

const official: WorkshopLineup = readJSON(new URL('./fixtures/v311-mechanism-sample.json', import.meta.url))[0].lineup;

function checkRound(round: number, level: number, instruction: string) {
  const lineup = structuredClone(official);
  Object.assign(lineup.rounds[round - 1], { level, instruction });
  return validate([lineup]).map(({ rule, field }) => `${field}:${rule}`);
}

test('R2 升二本后不能直接买普通干员，真理、锁牌或策略家名称不豁免其他购买', () => {
  for (const text of [
    '升二本抓云迹与承曦格雷伊过渡', '升二本抓蓝毒与瑰盐',
    '升二本全力搜砾与云迹或真理，同步买两件装备',
    '升二本全力搜砾（核心）与云迹或真理，同步买入不屈弹射器与精打细算玩偶。',
    '升 2 本搜雪猎，与灰喉开2精准，补承曦格雷伊开3精准。',
    '二本找砾，临时精锐给野鬃或摆渡人守线，不给砾。',
    '升二本买真理和云迹', '先锁蓝毒，升二本再拿云迹', '大嘴莫布升二本补砾',
    '升二本先抓蓝毒，下回合再搜瑰盐', '升二本买普通干员', '升二本买真理再搜蓝毒',
    '大嘴莫布没有额外资金，升二本抓云迹', '升二本拿砾，伊奥莱塔下回合获得3资金',
    '升二本直接买蓝毒，资金够再升三本', '升二本，余1资金直接抓云迹',
    '大嘴莫布获得1资金后升二本拿云迹', '升二本，没钱就不要买云迹，否则抓蓝毒',
  ]) assert.deepEqual(checkRound(2, 2, text), ['R2:R2升本资金冲突'], text);
});

test('R2 允许一费、延后抓牌、明确资金前提和不涉及买人的指令', () => {
  for (const text of [
    '升二本，余1资金买低费装或锁云迹、承曦格雷伊，下回合再搜',
    '升二本买真理（只需1资金）', '升二本并购入1件低费装，血线吃紧延至R3升二',
    '升二本锁云迹，下回合再搜蓝毒与瑰盐', '升二本不要全力搜砾，R3再找云迹',
    '先买蓝毒，资金够再升二', '先留买牌费，拿云迹后再升二',
    '伊奥莱塔有额外资金时才升二本买云迹', '大嘴莫布获得3资金后再抓蓝毒',
    '升二本买装备给云迹，补对空和阻挡', '二本抓真理补三乌。按开局禁选检查，四本的灵巧治疗位被禁就现在留云迹。',
    '云迹补灵巧，波登可补迅捷。', '升二本买真理不搜砾，余1资金就只锁云迹',
    '升二本，余1资金不够买云迹，只锁牌', '升二本，买牌顺延至下一回合。',
    '升二本买1费装备，没钱买云迹', '小贾斯汀获得3资金后升二本买蓝毒',
    '升二本，余1资金锁牌下回合再买蓝毒', '升二本买低费装，别搜云迹', '升二本，买牌留到下回合',
  ]) assert.deepEqual(checkRound(2, 2, text), [], text);
  assert.deepEqual(checkRound(2, 1, '继续停一本抓野鬃'), []);
  assert.deepEqual(checkRound(3, 2, '二本抓蓝毒与瑰盐'), []);
  assert.deepEqual(checkRound(2, 2, '开启信仰搅拌机策略获得3资金后买云迹'), ['R2:R4前使用策略']);
});

test('高一阶必须说明来源，当前操作不借用其他句的升本计划', () => {
  for (const [round, level, text, count] of [
    [5, 2, '交空弦', 1], [7, 3, '补华法琳', 1], [6, 3, '找齐华法琳和仇白', 2],
    [6, 3, '继续用简易通讯机与对子找齐华法琳和 1 技能仇白', 2],
    [6, 3, '升三本搜华法琳', 1], [6, 3, '补华法琳，准备升四', 1],
    [6, 3, '三连奖励拿仇白。直接搜华法琳', 1],
    [6, 3, '没三连就补华法琳', 1], [6, 3, '三连没出，补华法琳', 1],
    [6, 3, '下轮再升四，三本拿华法琳', 1], [6, 3, '不升四本，直接补华法琳', 1],
    [8, 4, '没碰到就直接搜佩佩', 1], [6, 3, '没碰到就直接补华法琳', 1],
    [6, 3, '没碰到华法琳就直接搜仇白', 1], [6, 3, '准备升三本搜华法琳', 1],
    [6, 3, '三连拿仇白，本轮直接搜华法琳', 1],
  ] as const) {
    assert.deepEqual(checkRound(round, level, text), Array(count).fill(`R${round}:低本超阶缺语境`), text);
  }
  assert.deepEqual(checkRound(4, 2, '三连碰华法琳'), ['R4:超本搜牌']);
  assert.deepEqual(checkRound(1, 1, '下回合再找云迹'), ['R1:超本搜牌']);
});

test('高一阶允许三连奖励、变牌、升本规划、缺卡与留装语境', () => {
  for (const text of [
    '三碰四拿到华法琳再开聚合', '有三连，优先拿华法琳或仇白', '合对子碰四找华法琳',
    '合出华法琳', '晋升奖励选华法琳', '发现华法琳', '变牌变出华法琳',
    '留钱升四找华法琳', '准备升4拿华法琳', '准备上四补华法琳', '等钱够升四再找华法琳',
    '上四补华法琳', '下回合拿华法琳', '下轮找华法琳', '若华法琳先来就换云迹',
    '备选华法琳', '先留治疗装备给华法琳', '华法琳不到先稳血', '华法琳没来就留云迹',
    '别为华法琳在三本空刷', '外援锁华法琳，先保治疗', '先用云迹，等华法琳上场再开聚合',
    '没碰到华法琳先留云迹', '没三连就升四找华法琳', '未碰到华法琳就等下轮',
  ]) assert.deepEqual(checkRound(6, 3, text), [], text);
  assert.deepEqual(checkRound(8, 4, '没碰到佩佩先留青枳，鸿雪没来让空弦和承曦格雷伊守空路。'), []);
  assert.deepEqual(checkRound(8, 4, '四本期间用三连对子碰五阶，优先抢迷迭香（替换夏栎，与旅骨开精准）与艾丽妮。'), []);
});

test('V3_1_1 mechanism gate passes clean official samples, rejects fault injections, and allows valid phrasings', () => {
  const rows = readJSON(new URL('./fixtures/v311-mechanism-sample.json', import.meta.url));
  const all: WorkshopLineup[] = rows.map((r: { lineup: WorkshopLineup }) => r.lineup);
  const base = all.find(l => l.id.endsWith('2130871311104637476'))!;
  const plain = all.find(l => l.id.endsWith('11258333227'))!;
  assert.deepEqual(validate(rows), []);
  assert.deepEqual(validate(all), []);

  let failuresCaught = 0;
  function reject(rule: string, edit: (l: WorkshopLineup) => void, original = base) {
    const l = structuredClone(original);
    edit(l);
    const actual = validate([l]);
    assert.ok(actual.some(i => i.rule.startsWith(rule)), `${rule} 未拦截：${l.summary.build.slice(0, 45)} ${JSON.stringify(actual)}`);
    failuresCaught++;
  }

  const wrong: Record<string, string[]> = {
    '坚雷无效目标': ['涤火杰西卡', 'W', '卡达', '老鲤', '旅骨', '塞雷娅', '流明', '忍冬', '白铁', '华法琳'].map(n => `坚雷每回合固定指定${n}`),
    '铃兰无效目标': ['老鲤', '塞雷娅', '初雪', '涤火杰西卡', '异客'].map(n => `铃兰点名${n}`),
    '休整结束无效目标': ['苏苏洛点空弦', '苏苏洛点一下白铁', '苏苏洛指定自选莫菲丝', '苏苏洛点战斗结束时的流明', '塞雷娅正对异客'],
    '切技能': ['R14切2技能', '必切', '切回一技能', '局内更换技能', '首领战切换为三技能', '入手后切2', 'R11切1、R15切回3'],
    '凯瑟琳单次超过3件': ['凯瑟琳一次6件', '凯瑟琳每次获得4件装备', '凯瑟琳>3件', '一次产6件装备'],
    '真伤来源错误': ['伊比利亚造成真伤', '6伊附带真实伤害', '无来源真伤', '六炎元素真伤'],
    '二奥术反隐': ['2奥术反隐', '二奥术，开启反隐', '2奥术即可对隐'],
    '独行错误限制': ['独行八格留空', '周围八格必须留空激活独行', '独行需要周围8格没有其他干员'],
    'R4前使用策略': ['R1开启信仰搅拌机', 'R2昆图斯升一阶', '但书R3点干员', '第3回合使用但书'],
    '跨策略六盟约专属': ['六炎触发炎佑', '6维开技周围八格共享装备', '六谢召唤不眠雪山', '六阿阵亡召唤整备区最右阿戈尔', '六卡阻挡真伤晕眩', '6萨开技全队加攻', '6叙随机异常'],
    '投影伪配方': ['博士投影 + 变形同构体', '变形同构体配博士投影转奥术'],
    '干员户口错配': ['诗怀雅投资人', '余自带坚守', '黍属于聚合', 'Mon3tr聚合', '迷迭香远见', '迷迭香协防', '夕奇迹', '吉星是远见'],
    '夸大误导词': [
      '成型轻松叠999层', '后期800层稳过', '前期零压力过渡', '中期稳兜一切波次', '五本必稳进决赛',
      '有手就行公式', '非常无脑拿第一', '特别无脑刷店', '开启经济永动循环', '成型满神装清场',
      '随便乱杀首领', '全程闭眼通关', '主C无限技能连发', '全队无限技力启动', '实现无限再部署',
    ],
  };
  for (const [rule, texts] of Object.entries(wrong)) {
    for (const text of texts) reject(rule, l => { l.summary.build = `【门槛与风险】测试。${text}`; });
  }
  reject('缺少门槛与风险', l => { l.summary.build = '未带置顶体检句的普通开局说明。'; });
  reject('夸大误导词', l => { l.title = `${l.title}·有手就行`; });
  reject('真伤来源错误', l => { l.summary.build = '【门槛与风险】测试。全队附带真伤'; }, plain);
  for (const strategy of ['但书', '昆图斯', '信仰搅拌机']) {
    reject('R4前使用策略', l => { l.strategist = strategy; l.rounds[1].instruction = '启动策略。'; });
  }
  reject('技能越界', l => { l.stages[0].units.find(u => u.opId === '卡达')!.skill = 3; });
  reject('跨阶段技能漂移', l => { l.stages[1].units.find(u => u.opId === '霍尔海雅')!.skill = 1; });
  for (const e of consumables) reject('消耗品占槽', l => { l.stages[0].units[0].equips = [e]; });
  reject('超本搜牌', l => { l.rounds[0].instruction = '一本抓缪尔赛思'; });
  reject('回合空缺或降本', l => { l.rounds[4].level = 1; });
  reject('装备幽灵', l => { l.summary.gear = '给缪尔赛思带可靠怀表'; });
  reject('装备幽灵', l => { l.stages[0].gearNote = '给缪尔赛思带可靠怀表'; });
  reject('终盘盟约漂移', l => { l.alliances[0].count++; });
  reject('未知装备', l => { l.stages[0].units[0].equips = ['不存在的装备']; });
  reject('序列或策略', l => { l.strategist = '不存在的策略'; });
  reject('validLineup', l => { l.rounds.pop(); });
  assert.equal(failuresCaught, 109);

  // Outer official metadata consistency assertions
  const diffMismatch = structuredClone(rows[0]);
  diffMismatch.difficulty = '新手轮椅';
  assert.ok(validate([diffMismatch]).some(i => i.rule === '外层元数据' && i.field === 'difficulty'));
  const titleMismatch = structuredClone(rows[0]);
  titleMismatch.title = `${titleMismatch.title}（外层漂移）`;
  assert.ok(validate([titleMismatch]).some(i => i.rule === '外层元数据' && i.field === 'title'));

  const good = [
    '铃兰点忍冬，苏苏洛点涤火杰西卡。', '塞雷娅站风絮身后一格并面朝风絮。', '不要让坚雷点老鲤。',
    '普通和精锐华法琳可同时生效。', '凯瑟琳单次最多3件。', '伊比利亚附加持续法伤，并非真伤。',
    '独行无须周围八格留空。', '独行不要求周围八格留空。', '2奥术只有法伤，3奥术反隐。',
    'R1留钱，R4开信仰搅拌机。', 'R2先不使用昆图斯。', 'R3但书未解锁。', 'R4开启但书。',
    '余配坚守盾牌。', '激活3投资人后买卖诗怀雅。', '白铁逐轮换装给全队升级。',
    '莫菲丝开局预设3技能。', '首领战可换3技能塔露拉上场。', '博士投影不能配变形同构体。', '只有洛洛才有6维共享装备。',
    '不要无脑刷新。', '不追求999层。', '并非有手就行。', '不是无限技能。',
    '不靠经济永动也能过渡。', '没法满神装时优先给主C。', '不指望800层。', '前中期并非零压力。',
  ];
  for (const text of good) {
    const l = structuredClone(base);
    l.summary.build = `【门槛与风险】常规对局门槛可控。${text}`;
    assert.deepEqual(validate([l]), [], text);
  }
});
