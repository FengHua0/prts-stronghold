import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkshopLineup } from '../src/desktop/lineupWorkshopModel';
import { validate, consumables, readJSON } from '../scripts/validate-mechanisms.mts';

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
