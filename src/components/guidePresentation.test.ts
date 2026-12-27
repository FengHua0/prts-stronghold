// 青逝痕 Tenkinoko 制作
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { META_COMPS } from '../data/strongholdData';
import { operatorAbilities } from './referenceData';
import { loadoutSummary, recommendedSkill, summarizeBlockedReasons } from './guidePresentation';
import { cleanOperatorUsage, formatOperatorCardUsage, TacticalOperatorCard } from './TacticalOperatorCard';
import { loadoutTags } from '../mobile/guideContent';

const cssHook = `
export async function load(url, context, nextLoad) {
  if (url.split('?')[0].endsWith('.css')) {
    return { format: 'module', shortCircuit: true, source: 'export default {};' };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript;base64,${Buffer.from(cssHook, 'utf8').toString('base64')}`, import.meta.url);
const { DesktopCompGuide } = await import('../desktop/DesktopCompGuide');
const { OperatorDetails } = await import('./OperatorDetails');

test('Skill recommendations follow the selected route and operator without guessing conditional variants', () => {
  assert.equal(recommendedSkill('fuzou-tier1-leithanien', '霍尔海雅'), 1);
  assert.equal(recommendedSkill('faith-mixer-fast-four', '霍尔海雅'), 2);
  assert.equal(recommendedSkill('fuzou-tier1-leithanien', '渡桥'), undefined);
  assert.equal(recommendedSkill('victoria-bastion-jessica', '涤火杰西卡'), undefined);
  assert.equal(recommendedSkill('faith-mixer-fast-four', '迷迭香'), undefined);
  assert.equal(recommendedSkill('yan-bison-shop-four', '仇白'), 1);
  assert.equal(recommendedSkill('yan-double-chen-low-tier', '霜叶'), 1);
  assert.equal(recommendedSkill('kjerag-gnosis-warfarin-swift', '华法琳'), undefined);
  assert.equal(recommendedSkill(undefined, '霍尔海雅'), undefined);
  for (const comp of META_COMPS) for (const [name, ability] of Object.entries(operatorAbilities)) {
    const skill = recommendedSkill(comp.id, name);
    if (skill !== undefined) assert(skill >= 1 && skill <= ability.skills.length, `${comp.id}: ${name}`);
  }
});

test('Ban summaries group support restrictions without disguising unavailable core requirements', () => {
  assert.equal(summarizeBlockedReasons(['辅助词条【聚合】受限，检查替代组件', '辅助词条【协防干员】受限，检查替代组件'], ''), '受限需替换：【聚合】【协防干员】');
  const result = summarizeBlockedReasons(['主阵营【炎】被禁', '绝对核心【风絮】被禁', '关键附加盟约【灵巧】受限，核对存活干员与转职', '辅助词条【投资人】受限，检查替代组件', '需要特殊卡池'], '');
  assert.equal(result, '阵营被禁：【炎】；核心被禁：【风絮】；关键受限：【灵巧】；受限需替换：【投资人】；需要特殊卡池');
  assert.equal(summarizeBlockedReasons(['主阵营【炎】被禁', '绝对核心【风絮】被禁', '额外构筑条件需要逐项核对，不把未满足的特殊卡池当作可以保证核心的来源'], ''), '阵营被禁：【炎】；核心被禁：【风絮】；另 1 项限制，点击查看');
  assert.equal(summarizeBlockedReasons([], '原有节奏'), '原有节奏');

  // V2 6-layer reason groupings never fall through to generic fallback text
  assert.equal(summarizeBlockedReasons(['主阵营【炎】存活干员不足（仅剩2人）'], ''), '阵营不可用：【炎】');
  assert.equal(
    summarizeBlockedReasons(['核心干员【艾丽妮】未拥有 → 由同特质原型【Sharp】入场（适配度下调）'], ''),
    '核心未拥有：【艾丽妮】',
  );
  assert.equal(summarizeBlockedReasons(['终盘主力【涤火杰西卡】被禁', '终盘主力【逻各斯】被禁'], ''), '主力被禁：【涤火杰西卡】【逻各斯】');
  assert.equal(
    summarizeBlockedReasons([
      '关键核心词条【精准】受限，核心羁绊与专属装失效（核对存活干员与转职）',
      '刚需词条【协防干员】受限，核心机制与羁绊受阻',
      '关键词条【调和】被禁，多组2人核心盟约无法激活',
    ], ''),
    '关键受限：【精准】【协防干员】【调和】',
  );
  assert.equal(
    summarizeBlockedReasons(['转职底材【乌萨斯呼吸器】随【乌萨斯】被禁移除', '专属装备【精准狙击镜】随【精准】被禁移除'], ''),
    '转职移除：【乌萨斯呼吸器】；装备移除：【精准狙击镜】',
  );
  assert.equal(
    summarizeBlockedReasons(['【5远见】存活人数不足（上限4人）'], ''),
    '人数不足：【5远见】',
  );
  assert.equal(
    summarizeBlockedReasons(['高阶词条【4精准】受限', '副引擎【3灵巧】受限', '体系词条【坚守】受限'], ''),
    '受限需替换：【4精准】【3灵巧】【坚守】',
  );
  const fourV2 = summarizeBlockedReasons([
    '终盘主力【维什戴尔】被禁',
    '转职底材【乌萨斯呼吸器】随【乌萨斯】被禁移除',
    '副引擎【3灵巧】受限',
    '【5远见】存活人数不足（上限4人）',
  ], '');
  assert.equal(fourV2, '主力被禁：【维什戴尔】；转职移除：【乌萨斯呼吸器】；人数不足：【5远见】；受限需替换：【3灵巧】');

  const longV2 = summarizeBlockedReasons([
    '终盘主力【维什戴尔】被禁',
    '转职底材【乌萨斯呼吸器】随【乌萨斯】被禁移除',
    '专属装备【精准狙击镜】随【精准】被禁移除',
    '副引擎【3灵巧】受限',
    '【5远见】存活人数不足（上限4人）',
  ], '');
  assert.ok(!longV2.includes('项特殊构筑条件未满足'), longV2);
  assert.match(longV2, /^主力被禁：【维什戴尔】；转职移除：【乌萨斯呼吸器】；另 3 项限制，点击查看$/);

  // P2-6 & P2-7: Papyrus branch-limited label, special pool & terminal loss priority, and guaranteed <= 48 chars
  const papyrusSingle = summarizeBlockedReasons(
    ['主阵营【萨尔贡】被禁，渡桥仅保留另一条出口', '转线：四本开牌后再选莱塔尼亚或萨尔贡'],
    '',
  );
  assert.equal(papyrusSingle, '分支受限：【萨尔贡】；转线：四本开牌后再选莱塔尼亚或萨尔贡');
  assert.ok(!papyrusSingle.includes('阵营被禁'), papyrusSingle);

  assert.equal(
    summarizeBlockedReasons([
      '尚未满足禁叙拉古特化卡池，复奏刷新率下降',
      '辅助词条【灵巧】受限，检查替代组件',
    ], ''),
    '特化未满：【未禁叙拉古】；受限需替换：【灵巧】',
  );
  assert.equal(
    summarizeBlockedReasons([
      '尚未满足禁叙保莱的特殊卡池，不能预期贾维被动稳定给复奏；按普通精奥莱准备备选',
      '终盘阵容折损 3 人（焰尾、薇薇安娜、史尔特尔）',
    ], ''),
    '特化未满：【未禁叙保莱】；终盘折损：【3人】',
  );

  // Extreme multi-item / long-name reasons MUST stay <= 48 chars
  const extremeLong = summarizeBlockedReasons([
    '绝对核心【空弦】被禁',
    '绝对核心【阿米娅】被禁',
    '绝对核心【霍尔海雅】被禁',
    '绝对核心【逻各斯】被禁',
    '绝对核心【Mon3tr】被禁',
    '关键附加盟约【精准】受限，核对存活干员与转职',
    '关键附加盟约【奥术】受限，核对存活干员与转职',
    '关键附加盟约【灵巧】受限，核对存活干员与转职',
    '关键附加盟约【远见】受限，核对存活干员与转职',
    '转职底材【乌萨斯呼吸器】随【乌萨斯】被禁移除',
    '终盘阵容折损 4 人（焰尾、薇薇安娜、史尔特尔等）',
  ], '');
  assert.ok(extremeLong.length <= 48, `Expected <= 48 chars, got ${extremeLong.length}: ${extremeLong}`);
  assert.match(extremeLong, /核心被禁：【空弦】.*等5项/);

  const longEnglishPair = summarizeBlockedReasons([
    '绝对核心【霍尔海雅】被禁',
    '终盘主力【鸿雪】被禁',
    '终盘主力【Miss.Christine】被禁',
    '副引擎【3灵巧】受限',
    '专属装备【精准狙击镜】随【精准】被禁移除',
    '终盘阵容折损 2 人（白铁、水灯心）',
  ], '');
  assert.ok(longEnglishPair.length <= 48, `Expected <= 48 chars, got ${longEnglishPair.length}: ${longEnglishPair}`);
});

test('Loadout summaries use the selected route and keep conditional equipment qualifiers', () => {
  const comp = (id: string) => META_COMPS.find(item => item.id === id)!;
  assert.match(loadoutSummary(comp('minor-pact-dynasty-logos')), /天马之翼.*佩尔森式.*双金狙击镜/);
  assert.match(loadoutSummary(comp('ursus-gravel-machine')), /砾.*红色注射器.*不屈弹射器/);
  assert.doesNotMatch(loadoutSummary(comp('ursus-gravel-machine')), /天马之翼/);
  assert.match(loadoutSummary(comp('sargon-pozy-pepe-swift')), /转职到手再给/);
  for (const item of META_COMPS) assert(loadoutSummary(item).length <= 60, `${item.id}: summary too long`);
});

test('TacticalOperatorCard preserves accessibility/focus attrs and renders Plan A portrait, covenants, and fallbacks', () => {
  const singleHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'fuzou-tier1-leithanien',
    operator: { name: '纯烬艾雅法拉', tier: 'V', role: '核心辅助', note: '1技能，带红色注射器' },
    className: 'd-deploy-card',
    focused: true,
    onClick: () => {},
  }));
  assert.match(singleHtml, /aria-label="查看纯烬艾雅法拉详情"/);
  assert.match(singleHtml, /data-tier="V"/);
  assert.match(singleHtml, /data-has-portrait="true"/);
  assert.match(singleHtml, /class="ak-operator-card d-deploy-card is-focused"/);
  assert.match(singleHtml, /class="ak-operator-plan-a-img"/);
  assert.match(singleHtml, /src="\/assets\/avatars\//);
  assert.match(singleHtml, /class="ak-operator-tier-inline">V<\/span>/);
  assert.match(singleHtml, /class="ak-cov-pill is-core">莱塔尼亚<\/span>/);
  assert.match(singleHtml, /class="ak-cov-pill is-sub">聚合<\/span>/);
  assert.match(singleHtml, /class="ak-cov-pill is-sub">远见<\/span>/);
  assert.match(singleHtml, /<small>核心辅助<\/small>/);
  assert.match(singleHtml, /<em>.*带红色注射器<\/em>/);

  // Skill recommendation from comp route
  const hoerHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'fuzou-tier1-leithanien',
    operator: { name: '霍尔海雅', tier: 'IV', role: '核心输出', note: '转职同构体' },
    onClick: () => {},
  }));
  assert.match(hoerHtml, /class="ak-cov-pill is-sub">奥术<\/span>/);
  assert.match(hoerHtml, /class="ak-cov-pill is-sub">精准<\/span>/);
  assert.match(hoerHtml, /<em>1技能 · 转职同构体<\/em>/);

  // Quoted catalog name normalization (e.g. 暴躁铁皮 -> “暴躁铁皮”)
  const quotedHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'ursus-gravel-machine',
    operator: { name: '暴躁铁皮', tier: 'V', role: '主力输出', note: '2技能' },
    onClick: () => {},
  }));
  assert.match(quotedHtml, /data-has-portrait="true"/);
  assert.match(quotedHtml, /class="ak-cov-pill is-sub">协防干员<\/span>/);

  // Redundant tier/covenant/role repetition in note is stripped while preserving real skill/module/equip tips
  assert.equal(cleanOperatorUsage('1技能 3本谢拉格+迅捷+协防', ['谢拉格', '迅捷', '协防干员']), '1技能');
  assert.equal(cleanOperatorUsage('3本谢拉格+迅捷+协防', ['谢拉格', '迅捷', '协防干员']), '');
  assert.equal(cleanOperatorUsage('3技能 卸模组', ['谢拉格', '迅捷']), '3技能 卸模组');
  assert.equal(cleanOperatorUsage('带不融冰', ['谢拉格']), '带不融冰');

  const redundantNoteHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'kjerag-permafrost-3',
    operator: { name: '耶拉', tier: 'III', role: '核心', note: '1技能 3本谢拉格+迅捷+协防' },
    onClick: () => {},
  }));
  assert.match(redundantNoteHtml, /class="ak-operator-meta-line"><small>核心<\/small><em>1技能<\/em><\/span>/);

  const emptyAfterCleanHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'kjerag-permafrost-3',
    operator: { name: '耶拉', tier: 'III', role: '核心', note: '3本谢拉格+迅捷+协防' },
    onClick: () => {},
  }));
  assert.match(emptyAfterCleanHtml, /class="ak-operator-meta-line"><small>核心<\/small><\/span>/);
  assert.doesNotMatch(emptyAfterCleanHtml, /<em>/);

  // Operator absent from season catalog omits empty covenant pill container
  const nonCatalogHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'ursus-gravel-machine',
    operator: { name: '八幡海铃', tier: 'V', role: '替补输出' },
    onClick: () => {},
  }));
  assert.match(nonCatalogHtml, /data-has-portrait="true"/);
  assert.doesNotMatch(nonCatalogHtml, /ak-operator-covenants/);

  // Composite & missing-image fallback never render Plan A single portrait or empty covenant container
  for (const name of ['折桠/野鬃', '未知测试占位']) {
    const fallbackHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
      compId: 'fuzou-tier1-leithanien',
      operator: { name, tier: 'I', role: '过渡占位' },
      onClick: () => {},
    }));
    assert.doesNotMatch(fallbackHtml, /data-has-portrait="true"/);
    assert.doesNotMatch(fallbackHtml, /ak-operator-plan-a-img/);
    assert.doesNotMatch(fallbackHtml, /ak-operator-covenants/);
  }

  // DesktopCompGuide renders upgraded TacticalOperatorCard inside .d-field-ops
  const guideHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    comp: META_COMPS[0],
    evaluations: [],
    bans: { bannedCovenants: [], bannedOperators: [] },
    round: 1,
    onRound: () => {},
    onSelectComp: () => {},
    onBack: () => {},
    onOpenImage: () => {},
    onCovenants: () => {},
  }));
  assert.match(guideHtml, /class="d-field-ops"/);
  assert.match(guideHtml, /ak-operator-plan-a-img/);
});

test('TacticalOperatorCard marks assist operators with data-assist and badge while omitting them on normal operators', () => {
  const assistHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'yan-bison-victoria-research',
    operator: { name: '赤刃明霄陈', tier: 'VI', role: '核心输出', note: '3技能' },
    onClick: () => {},
  }));
  assert.match(assistHtml, /data-assist="true"/);
  assert.match(assistHtml, /<strong>赤刃明霄陈<\/strong><span class="ak-assist-badge">外援<\/span>/);

  const normalHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'yan-bison-victoria-research',
    operator: { name: '折桠', tier: 'I', role: '前期过渡' },
    onClick: () => {},
  }));
  assert.doesNotMatch(normalHtml, /data-assist=/);
  assert.doesNotMatch(normalHtml, /ak-assist-badge/);
});

test('OperatorDetails renders real abilities for assists and accurate fallback for unrecorded vs placeholder operators', () => {
  for (const [name, expectedSkills, expectedTalent] of [
    ['陈', ['鞘击', '赤霄·拔刀', '赤霄·绝影'], '持刀格斗术'],
    ['凯尔希', ['指令：结构加固', '指令：战术协同', '指令：熔毁'], 'Mon3tr'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(OperatorDetails, {
      operator: { name, tier: 'VI', role: '核心' },
      equipmentTips: [],
    }));
    assert.doesNotMatch(html, /这是可替换槽位/);
    assert.match(html, /技能 · 4 级参考/);
    assert.match(html, /精锐 · 7 级参考/);
    assert.match(html, new RegExp(expectedTalent));
    for (const skillName of expectedSkills) {
      assert.match(html, new RegExp(skillName));
      const skill = operatorAbilities[name].skills.find(s => s.name === skillName)!;
      assert.ok(skill.levels.some(([lv, desc]) => lv === '4' && desc.trim()));
      assert.ok(skill.levels.some(([lv, desc]) => lv === '7' && desc.trim()));
    }
  }

  const unrecordedNamedHtml = renderToStaticMarkup(createElement(OperatorDetails, {
    operator: { name: '八幡海铃', tier: 'V', role: '替补输出' },
    equipmentTips: [],
  }));
  assert.match(unrecordedNamedHtml, /alt="八幡海铃"/);
  assert.match(unrecordedNamedHtml, /暂未收录该干员的离线技能详情，养成、盟约与技能请以游戏内为准。/);
  assert.doesNotMatch(unrecordedNamedHtml, /这是可替换槽位/);

  const placeholderHtml = renderToStaticMarkup(createElement(OperatorDetails, {
    operator: { name: '任意一阶对子', tier: 'I', role: '过渡占位' },
    equipmentTips: [],
  }));
  assert.match(placeholderHtml, /这是可替换槽位，请选定具体干员后查看能力。/);
  assert.doesNotMatch(placeholderHtml, /暂未收录该干员的离线技能详情/);
});

test('DesktopCompGuide streamlines redundant buttons, conditionally renders 站位预览, and swaps 本局适配 for 阵容评论', () => {
  const baseProps = {
    comp: META_COMPS[0],
    evaluations: [],
    bans: { bannedCovenants: [], bannedOperators: [] },
    round: 1,
    onRound: () => {},
    onSelectComp: () => {},
    onBack: () => {},
    onOpenImage: () => {},
    onTransfers: () => {},
  };

  const withoutMapsHtml = renderToStaticMarkup(createElement(DesktopCompGuide, baseProps));
  assert.doesNotMatch(withoutMapsHtml, /站位预览/);
  assert.doesNotMatch(withoutMapsHtml, /阵容总览/);
  assert.doesNotMatch(withoutMapsHtml, /看原图/);
  assert.doesNotMatch(withoutMapsHtml, /相关盟约/);
  assert.doesNotMatch(withoutMapsHtml, /本局适配/);
  assert.doesNotMatch(withoutMapsHtml, /d-fit-inline/);
  assert.doesNotMatch(withoutMapsHtml, /打法与出装/);
  assert.doesNotMatch(withoutMapsHtml, /d-brief-cov-strip/);
  assert.doesNotMatch(withoutMapsHtml, /d-reference-footer/);
  assert.doesNotMatch(withoutMapsHtml, /d-loadout-summary/);
  assert.match(withoutMapsHtml, /全局思路/);
  assert.match(withoutMapsHtml, /本阶要点/);
  assert.match(withoutMapsHtml, /核心配装/);
  assert.match(withoutMapsHtml, /转职配方/);
  assert.match(withoutMapsHtml, /阵容评论/);
  assert.match(withoutMapsHtml, /d-reference-panel is-empty/);
  assert.match(withoutMapsHtml, /生成标准一图流/);

  // Legacy defaultTab='打法与出装' maps transparently to '全局思路'
  const legacyTabHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    defaultTab: '打法与出装',
  }));
  assert.match(legacyTabHtml, /aria-pressed="true">全局思路<\/button>/);
  assert.match(legacyTabHtml, /d-strategy-summary/);

  const blockedHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    bans: { bannedCovenants: ['炎'], bannedOperators: [] },
  }));
  if (META_COMPS[0].covenants.some(c => c.includes('炎'))) {
    assert.match(blockedHtml, /d-fit-inline/);
  } else {
    const yanComp = META_COMPS.find(c => c.covenants.some(cov => cov.includes('炎')))!;
    const yanBlockedHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
      ...baseProps,
      comp: yanComp,
      bans: { bannedCovenants: ['炎'], bannedOperators: [] },
    }));
    assert.match(yanBlockedHtml, /d-fit-inline/);
  }

  const commentsHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    defaultTab: '阵容评论',
  }));
  assert.match(commentsHtml, /按赞排序 · 30分钟限1条/);
  assert.match(commentsHtml, /发表阵容评论/);
  assert.match(commentsHtml, /登录后评论/);

  const withMapsHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    customMapPositions: {
      'bf-01': [{
        formationId: 'formation-1',
        name: '阵型 1',
        condition: '',
        placements: [{ opId: '砾', x: 2, y: 1, dir: 'right', order: 1 }],
      }],
    },
  }));
  assert.match(withMapsHtml, />.*站位预览<\/button>/);
  assert.match(withMapsHtml, /w-board-25d-scene is-realmap is-compact is-readonly/);
  assert.match(withMapsHtml, /w-realmap-img/);
  assert.match(withMapsHtml, /w-realmap-svg/);
  const withImageAndMapsHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    comp: { ...META_COMPS[0], imageUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    customMapPositions: {
      'bf-01': [{
        formationId: 'formation-1',
        name: '阵型 1',
        condition: '',
        placements: [{ opId: '砾', x: 2, y: 1, dir: 'right', order: 1 }],
      }],
    },
  }));
  assert.match(withImageAndMapsHtml, /d-ref-tabs/);
  assert.match(withImageAndMapsHtml, /自建站位图/);
  assert.match(withImageAndMapsHtml, /一图流攻略图/);

  const withoutImageWithMapsHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    comp: { ...META_COMPS[0], imageUrl: '' },
    customMapPositions: {
      'bf-01': [{
        formationId: 'formation-1',
        name: '阵型 1',
        condition: '',
        placements: [{ opId: '砾', x: 2, y: 1, dir: 'right', order: 1 }],
      }],
    },
  }));
  assert.doesNotMatch(withoutImageWithMapsHtml, /d-ref-tabs/);

  const withoutAnyRefHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    comp: { ...META_COMPS[0], imageUrl: '' },
  }));
  assert.match(withoutAnyRefHtml, /d-reference-panel is-empty/);
  assert.match(withoutAnyRefHtml, /生成标准一图流/);

  assert.doesNotMatch(withMapsHtml, /d-reference-panel is-empty/);
  assert.doesNotMatch(withImageAndMapsHtml, /d-reference-panel is-empty/);

  // 多转职阵容（4 项转职配装）主屏全量渲染（由真实容器高度动态裁切溢出，不写死 2 项），砖石球去 VI 标，且本阶要点全部进独立可滚区、被禁选盟约展示红色短签
  const multiTransferComp = {
    ...META_COMPS[0],
    id: 'multi-transfer-test',
    covenants: ['6谢拉格', '3精准'],
    equipmentTips: ['给霍尔海雅合出谢拉格转、精准转、乌萨斯转、萨尔贡转，避免重复长列表占满屏幕。'],
    phases: [{
      phaseName: '成型',
      rounds: '10~15',
      shopTier: '六本',
      covenantTarget: '6谢拉格 / 3精准',
      fieldOperators: [{ name: '霍尔海雅', tier: 'IV', role: '核心输出', note: '谢拉格转 精准转 乌萨斯转 萨尔贡转' }],
      benchOperators: [],
      keyActions: ['要点1', '要点2', '要点3'],
    }],
  };
  const multiHtml = renderToStaticMarkup(createElement(DesktopCompGuide, {
    ...baseProps,
    comp: multiTransferComp,
    bans: { bannedCovenants: ['谢拉格'], bannedOperators: [] },
  }));
  assert.equal((multiHtml.match(/class="d-brief-loadout-row/g) ?? []).length, 4);
  assert.doesNotMatch(multiHtml, /\+其余 2 项关联配装（点击查看）/);
  assert.doesNotMatch(multiHtml, />VI<\/span>/, '变形同构体（砖石球）不得渲染 VI 阶标');
  assert.doesNotMatch(multiHtml, /避免重复长列表占满屏幕/);
  assert.match(multiHtml, /class="d-brief-banned-tag"[^>]*>禁选：谢拉格<\/span>/);
  assert.match(multiHtml, /class="d-brief-ops-scroll"/);
  assert.match(multiHtml, /要点3/);
  assert.doesNotMatch(multiHtml, /展开全部 3 条/);
});

test('TacticalOperatorCard condenses multiline workshop notes to X技能 + <=10 char high-priority tag and preserves full note in title', () => {
  const multilineEquipNote = '3技能 · 需精锐 · 谢拉格不融冰、变形同构体\n核心大C：转谢拉格';
  const multilineEquipHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'workshop-kjerag-siracusa',
    operator: { name: '铃兰', tier: 'V', role: '核心', note: multilineEquipNote },
    onClick: () => {},
  }));
  assert.match(multilineEquipHtml, /<em>3技能 · 谢拉格不融冰<\/em>/);
  assert.doesNotMatch(multilineEquipHtml, /<em>[^<]*(?:变形同构体|核心大C)[^<]*<\/em>/);
  assert.match(multilineEquipHtml, /title="铃兰：3技能 · 需精锐 · 谢拉格不融冰、变形同构体 · 核心大C：转谢拉格"/);

  const multilineFullProseHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'workshop-kjerag-siracusa',
    operator: { name: '铃兰', tier: 'V', role: '核心', note: '3技能 · 需精锐 · 谢拉格不融冰、变形同构体\n核心大C：转谢拉格双吃高额增伤与攻速' },
    onClick: () => {},
  }));
  assert.match(multilineFullProseHtml, /<em>3技能 · 谢拉格不融冰<\/em>/);

  const eliteAndRedundantHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'workshop-kjerag-siracusa',
    operator: { name: '圣聆初雪', tier: 'VI', role: '核心', note: '1技能 · 需精锐\n5本谢拉格+奥术主C' },
    onClick: () => {},
  }));
  assert.match(eliteAndRedundantHtml, /<em>1技能 · 需精锐<\/em>/);
  assert.doesNotMatch(eliteAndRedundantHtml, /<em>[^<]*5本谢拉格[^<]*<\/em>/);

  const flexNoteHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'workshop-kjerag-siracusa',
    operator: { name: '忍冬', tier: 'III', role: '灵动位', note: '3技能\n灵动位推荐1：补叙拉古' },
    onClick: () => {},
  }));
  assert.match(flexNoteHtml, /<em>3技能<\/em>/);
  assert.doesNotMatch(flexNoteHtml, /<em>[^<]*灵动位推荐[^<]*<\/em>/);
  assert.match(flexNoteHtml, /title="忍冬：3技能 · 灵动位推荐1：补叙拉古"/);

  const flexLongHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    compId: 'workshop-kjerag-siracusa',
    operator: { name: '忍冬', tier: 'III', role: '灵动位', note: '3技能\n灵动位推荐1：补叙拉古+增伤控场' },
    onClick: () => {},
  }));
  assert.match(flexLongHtml, /<em>3技能<\/em>/);

  // Priority: 卸模组/下模组 > XX转 > single key equipment > 需精锐; non-loadout prose is dropped when skill exists
  assert.equal(formatOperatorCardUsage('2技能 · 需精锐 · 谢拉格不融冰 · 谢拉格转 · 卸模组', undefined, ['谢拉格']), '2技能 · 卸模组');
  assert.equal(formatOperatorCardUsage('2技能 · 需精锐 · 谢拉格不融冰 · 谢拉格转', undefined, ['谢拉格']), '2技能 · 谢拉格转');
  assert.equal(formatOperatorCardUsage('2技能 · 1本叙拉古低费过渡', undefined, ['叙拉古']), '2技能');
  assert.equal(formatOperatorCardUsage('3技能 · 铃兰重点点名对象', undefined, ['叙拉古']), '3技能');
  assert.equal(formatOperatorCardUsage('罗比菈塔可替代', undefined, ['坚守']), '罗比菈塔可替代');
  assert.deepEqual(loadoutTags({ name: '铃兰', tier: 'V', role: '核心', note: '1技能 · 需精锐\n5本谢拉格+奥术主C' }), ['1技能 · 需精锐']);
});

test('CSS contract keeps PlanAPortrait visible outside .d-field-ops while preserving full-bleed Desktop overrides', () => {
  const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  const desktopCss = readFileSync(new URL('../desktop/desktop.css', import.meta.url), 'utf8');
  assert.doesNotMatch(indexCss, /\.ak-operator-plan-a-portrait[^{]*\{[^}]*display\s*:\s*none/);
  assert.match(indexCss, /\.ak-operator-plan-a-portrait\s*\{[^}]*display\s*:\s*flex/);
  assert.match(desktopCss, /\.d-field-ops\s+\.ak-operator-plan-a-img\s*\{[^}]*max-width\s*:\s*none/);
  assert.match(desktopCss, /\.d-tactical-brief\s*\{[^}]*flex:\s*1 1 auto/);
  assert.match(desktopCss, /\.d-ref-inner\s*\{[^}]*width:\s*100%/);
  const reportsCss = readFileSync(new URL('../desktop/battleReports.css', import.meta.url), 'utf8');
  assert.match(reportsCss, /\.d-report-shell\s*\{[^}]*width:\s*100%/);
  assert.match(reportsCss, /@container report \(min-width:\s*1560px\)/);
  const liteCss = readFileSync(new URL('../desktop/telemetryLite.css', import.meta.url), 'utf8');
  assert.match(liteCss, /\.lite-main-inner\s*\{[^}]*width:\s*100%/);
});
