// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { PRTS_OPERATOR_TIERS } from '../data/prtsAvatars';
import { META_COMPS } from '../data/strongholdData';
import { getRecommendedPaceForRound } from '../utils/tacticalLogic';
import { mentionedOperators, roundGuideTargets, roundOperators, loadoutTags, roundTierBadge, ROUND_PACE_HINT } from './guideContent';
import { emptySession, mobileReducer, restoreSession } from './mobileSession';
import { parseCovenantScan } from './covenantScan';

test('升本徽标按相邻回合号判定，驻留、跳本与乱序使用同一文案', () => {
  const pace = [1, 2, 2, 4].map((tier, i) => ({ round: i + 1, tier }));
  for (const steps of [pace, [...pace].reverse()]) {
    assert.deepEqual([1, 2, 3, 4].map(round => roundTierBadge(steps, round)), [
      { tier: 1, isLevelUp: false, label: '1本' },
      { tier: 2, isLevelUp: true, label: '升2本' },
      { tier: 2, isLevelUp: false, label: '2本' },
      { tier: 4, isLevelUp: true, label: '升4本' },
    ]);
  }
  assert.equal(ROUND_PACE_HINT, '回合节奏供升本与抓牌参考，发牌不顺以稳血优先；升本回合通常余钱不足，买牌顺延至下一回合。');
});

test('缺前轮不推断升级，缺本轮沿用最近本数，空表不预告升本', () => {
  const sparse = [{ round: 4, tier: 4 }, { round: 1, tier: 2 }];
  assert.equal(roundTierBadge(sparse, 4).label, '4本');
  assert.equal(roundTierBadge(sparse, 3).label, '2本');
  assert.equal(roundTierBadge([], 2).label, '1本');
});

test('回合指令匹配完整干员姓名，区分奶羊与小羊，不把余钱当干员', () => {
  assert.deepEqual(['纯烬艾雅法拉', '艾雅法拉', '砾'], mentionedOperators('纯烬艾雅法拉治疗，小羊输出；有余钱再买砾。'));
  const comp = META_COMPS.find(comp => comp.id === 'ursus-gravel-machine')!;
  const ops = roundOperators(comp, comp.phases[0], '抓砾、折桠与野鬃');
  assert.deepEqual(['砾', '折桠', '野鬃'], ops.map(op => op.name));
  assert.equal('II', ops[0].tier);
  assert(loadoutTags(ops[0]).includes('带1技能'));
  assert(loadoutTags(ops[0]).includes('下掉模组'));
  assert.equal('绑定注射器+弹射器', loadoutTags(ops[0])[0]);
});

test('全部单字名只按独立词或拿牌语境命中，前面的同字术语不遮挡后续真名', () => {
  const singles = Object.keys(PRTS_OPERATOR_TIERS).filter(name => name.length === 1);
  assert.deepEqual(mentionedOperators(singles.join('、')), singles);
  for (const name of singles) {
    assert.deepEqual(mentionedOperators(`前${name}后，抓${name}`), [name]);
    assert.deepEqual(mentionedOperators(`前${name}后`), []);
  }
  assert.deepEqual(mentionedOperators('阿戈尔、指令、令叠层、矩兽、杜遥夜、火山、山海、夕照、余钱、沙砾、杀手锏、宴会、森林、希望、黑夜、WAVE、2026年'), []);
  assert.deepEqual(mentionedOperators('补阿戈尔，指令用完抓阿再补令，找【遥】、拿陈/砾，山、夕，黍和锏'), ['阿', '令', '遥', '陈', '砾', '山', '夕', '黍', '锏']);
  assert.deepEqual(mentionedOperators('外援锁定【阿】、令，策略技能给砾，铃兰策略技能点忍冬；预设技能：逻各斯；搜折桠、野鬃'), ['折桠', '野鬃']);
  assert.deepEqual(mentionedOperators('外援锁陈，抓陈、火陈、黑键'), ['陈', '赤刃明霄陈', '黑键']);
});

test('本数窗口同时约束点名、阶段补位与整备，保留策略自带单位和旧三参调用', () => {
  const comp = META_COMPS.find(c => c.id === 'ursus-gravel-machine')!;
  const phase = comp.phases[0];
  const pace = getRecommendedPaceForRound(comp, 1);
  const picks = roundGuideTargets(comp, phase, pace.currentAction, pace.recommendedTier);
  assert.deepEqual(picks.operators.map(o => o.name), ['野鬃', '折桠', '暴躁铁皮']);
  assert.deepEqual(picks.bench, []);
  const action = '抓折桠、砾、空弦、山、逻各斯、暴躁铁皮、盟约·辅助干员';
  const names = (level?: number) => roundOperators(comp, phase, action, level).map(o => o.name);
  assert.deepEqual(names(1), ['折桠', '暴躁铁皮', '盟约·辅助干员']);
  assert.deepEqual(names(2), ['折桠', '砾', '空弦', '暴躁铁皮', '盟约·辅助干员']);
  assert.deepEqual(names(5), names());
  assert.deepEqual(roundOperators(comp, phase, '攒钱', 1).map(o => o.name), ['野鬃', '折桠', '暴躁铁皮']);
  const numeric = { ...phase, fieldOperators: phase.fieldOperators.map((op, i) => ({ ...op, tier: ['1', '1', '2', '2', '5'][i] })) };
  assert.deepEqual(roundGuideTargets(comp, numeric, '策略技能给砾，搜野鬃', 2).operators.map(o => o.name), ['野鬃', '折桠', '云迹', '暴躁铁皮']);
});

test('Pith 开局去重自带干员，外援锁与技能目标不从阶段名单回填，也不按单字高亮异格', () => {
  const comp = META_COMPS.find(c => c.id === 'aegir-clemencia-erosion')!;
  const phase = { ...comp.phases[0], fieldOperators: [
    { name: '盟约·辅助干员', tier: 'III', role: '策略自带' },
    { name: '陈', tier: 'V', role: '外援' },
    { name: '赤刃明霄陈', tier: 'V', role: '外援' },
    ...comp.phases[0].fieldOperators,
  ] };
  const targets = roundGuideTargets(comp, phase, '1本自带盟约·辅助干员(Pith)，抓幽灵鲨/摆渡人稳血，见维式重锤直接留', 1);
  assert.deepEqual(targets.operators.map(o => o.name), ['盟约·辅助干员', '幽灵鲨', '摆渡人']);
  const aliasPhase = { ...phase, fieldOperators: [{ name: 'Pith', tier: 'III', role: '策略自带' }] };
  assert.deepEqual(roundOperators(comp, aliasPhase, '1本自带Pith，不刷新！', 1).map(o => o.name), ['Pith']);
  assert.deepEqual(roundOperators(comp, aliasPhase, '预设技能：盟约·辅助干员', 1), []);
  assert.deepEqual(mentionedOperators('Pith特勤策略，抓幽灵鲨'), ['幽灵鲨']);
  const late = roundGuideTargets(comp, phase, '外援锁火陈，预设技能：幽灵鲨，抓陈', 6);
  assert.deepEqual([...late.focused].map(o => o.name), ['陈']);
  assert.ok(!late.operators.some(o => o.name === '赤刃明霄陈' || o.name === '幽灵鲨'));
  const locked = roundGuideTargets(comp, phase, '外援锁陈，预设技能：幽灵鲨', 6);
  assert.ok(!locked.field.some(o => o.name === '陈' || o.name === '幽灵鲨'));
});

test('校正受限标签立即影响条件，未识别项保留未确认，刷新不丢标记', () => {
  const scan = parseCovenantScan(JSON.stringify({ id: 'partial', status: 'incomplete', message: '未读全', bannedCovenants: ['炎'], seenCovenants: ['炎', '萨尔贡'] }))!;
  let state = mobileReducer(emptySession(), { type: 'applyScan', scan });
  state = mobileReducer(state, { type: 'ban', group: 'bannedCovenants', name: '炎' });
  assert.deepEqual([], state.bans.bannedCovenants);
  assert.equal(false, state.scanComplete);
  assert.deepEqual(['炎', '萨尔贡'], restoreSession(JSON.stringify(state)).confirmedCovenants);
  state = mobileReducer(state, { type: 'ban', group: 'bannedCovenants', name: '莱塔尼亚' });
  assert(state.confirmedCovenants?.includes('莱塔尼亚'));
  assert.equal(false, state.scanComplete);
});
