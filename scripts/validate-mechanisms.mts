// node --import tsx scripts/validate-mechanisms.mts <array.json ...>
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { getActiveSeasonCatalog } from '../src/data/seasonCatalog';
import {
  computeLineupAlliances, isActivatedAlliance, recomputeDerivedRounds,
  workshopLineupToMetaCompGuide, type WorkshopLineup,
} from '../src/desktop/lineupWorkshopModel';
import { mentionedOperators, operatorMentionsInClause } from '../src/mobile/guideContent';
import { validLineup } from '../src/shared/lineupValidator.mjs';
import { containsBlockedWord } from '../src/shared/blockedWords.mjs';
import { createEquipScanner, nonDefaultEquipNames } from '../src/shared/equipCaveat';

export const readJSON = (file: URL | string) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const { abilities } = readJSON(new URL('../src/data/operatorReference.json', import.meta.url));
const pact = readJSON(new URL('../src/data/pactEncyclopediaData.json', import.meta.url));
const catalog = getActiveSeasonCatalog();
export const season = 'act3autochess-v3_1_1';
if (catalog.seasonId !== season || !pact.version.endsWith('V3_1_1')) throw Error('非 V3_1_1 活跃序列，停止校验');
const clean = (s: string) => s.replace(/[“”"「」]/g, '');
const ops = new Map(catalog.operators.filter(o => !o.retired).map(o => [clean(o.name), o]));
const equipment = new Map(catalog.equips.flatMap(e => [[e.id, e] as const, [e.name, e] as const]));
const scanGear = createEquipScanner(catalog.equips.map(e => e.name.replace(/★$/, '')));
const strategies = new Set(catalog.strategists.map(s => s.name));
const names = [...ops.keys()].sort((a,b) => b.length - a.length);
const battle = new Set<string>(), gain = new Set<string>(), prepEnd = new Set<string>();
const robot = '暴躁铁皮';
const robotSkill = pact.operators.find((o: any) => clean(o.name) === robot && o.isHidden).skillIndex;
export const consumables = new Set<string>();
for (const w of pact.weapons) {
  if (/装备(?:时[^，。]{0,14}|后下个?回合(?:开始时)?)销毁/.test(`${w.normalDesc}\n${w.eliteDesc}`)) consumables.add(w.name);
}
if (!consumables.has('博士投影') || !consumables.has('信标')) throw Error('销毁装备解析不完整');
for (const op of ops.values()) {
  if (op.isAssist) continue;
  const desc = `${op.normal}\n${op.elite}`;
  if (/<战斗中>[^<]*至多叠加/.test(desc)) battle.add(op.name);
  if (/<获得时>/.test(desc)) gain.add(op.name);
  if (/<休整期结束时>/.test(desc) || op.name === '塞雷娅') prepEnd.add(op.name);
}

type Field = { field: string; text: string; round?: number; owner?: string };
export type Issue = { id: string; rule: string; field: string; detail: string };
type Reporter = (rule: string, field: string, detail: string) => void;
function fields(l: WorkshopLineup): Field[] {
  const result: Field[] = [
    {field:'title', text:l.title}, {field:'strategistNote', text:l.strategistNote},
    ...['build','tempo','gear'].map(key => ({field:`summary.${key}`, text:l.summary[key as 'build'|'tempo'|'gear']})),
  ];
  for (const s of l.stages) {
    for (const key of ['name', 'stageNote', 'gearNote'] as const) result.push({field:`${s.id}.${key}`, text:s[key]});
    for (const u of s.units) result.push({field:`${s.id}.${u.opId}.note`, text:u.note, owner:u.opId});
  }
  for (const r of l.rounds) result.push({field:`R${r.round}`, text:r.instruction, round:r.round});
  for (const [map, forms] of Object.entries(l.mapPositions)) for (const f of forms) {
    result.push({field:`${map}.${f.formationId}`, text:`${f.name}\n${f.condition}`});
  }
  return result;
}

// 只取谓词直接支配的目标，避免把“银灰、塞雷娅（面朝风絮）”读成银灰面朝风絮。
const targetVerbs = /(?:坚雷|正直教官|铃兰|御守之力|苏苏洛|强制休整|塞雷娅|策略)(?:策略|指令|技能|干员|每回合|每轮|全程|一直|稳定|固定|前期|中期|后期|优先|直接|交替|继续|持续|立即|先|再|改|转|主|可|用|来|去)*(?:点名|指定|交给|抬高|拉高|锁定|选中|选择|正对|面向|对准|面朝|复制|触发|点|给|抬|选)/g;
const no = /(?:禁止|切忌|无效|严禁|不再|不能|不可|不要|无需|无法|别|勿|不应|不必|不靠|不吃|不对|不算|并非|不是|非|没有|不提供|不需要|不要求|不触发|不带|不加|不含|不叠|不给|不享|不算作|不属于|不自带|不反隐)/;
const beforeTarget = /^(?:身前[一两12]格的?|相邻的?|已?精锐(?:的)?|[123一二三]技能|目标|优先|给|[:：]|[一1]名|我方|一下|自选(?:外援)?|外援|(?:战斗结束时|进入休整期时|获得时|战斗中|休整期结束时)的)*/;
const directName = (s: string) => names.find(n => s.startsWith(n) && !(n === '阿' && s.startsWith('阿戈尔')));
function targeting(clause: string, strategist: string, warfarin: boolean, hit: (rule:string)=>void, owner?: string) {
  function verify(source: string, target: string) {
    if (source === '策略') source = strategist;
    if (/坚雷|正直教官/.test(source) && (target === '华法琳' || (!battle.has(target) && !warfarin))) hit('坚雷无效目标:'+target);
    if (/铃兰|御守之力/.test(source) && !gain.has(target)) hit('铃兰无效目标:'+target);
    if (/苏苏洛|强制休整|塞雷娅/.test(source) && !prepEnd.has(target)) hit('休整结束无效目标:'+target);
  }
  clause=clause.replace(/坚雷在?(?:没有|无|未上)华法琳时?/g,'坚雷').replace('策略关键点','策略点');
  if (/^(坚雷|苏苏洛|铃兰)$/.test(strategist) &&
      /^(?:[一二三四五六1-6]本起|前期|中期|后期|每回合|每轮|全程|固定|优先|交替|继续|则|可|先|再|改|转|主|直接|在Ban.{1,6}对局)*(?:指定|点名?|交给)/.test(clause)) clause='策略'+clause.replace(/^(?:[一二三四五六1-6]本起|在Ban.{1,6}对局|则)/,'');
  for (const m of clause.matchAll(targetVerbs)) {
    const source = m[0].match(/^(坚雷|正直教官|铃兰|御守之力|苏苏洛|强制休整|塞雷娅|策略)/)![0];
    if (no.test(clause.slice(Math.max(0,m.index-5),m.index)) || /无效|没用|不生效/.test(clause.slice(m.index))) continue;
    if (source === '塞雷娅' && !/(正对|面向|对准|面朝|复制|触发)$/.test(m[0])) continue;
    let rest = clause.slice(m.index + m[0].length);
    while (rest) {
      rest = rest.replace(beforeTarget, '');
      const target = directName(rest);
      if (!target) break;
      verify(source, target);
      rest = rest.slice(target.length);
      if (!/^(?:[、/或]|[（(]或)/.test(rest)) break;
      rest = rest.replace(/^(?:[、/或]|[（(]或)/,'');
    }
  }
  for (const m of clause.matchAll(/(?:吃|接受|靠|让|用|由|被)(坚雷|铃兰|苏苏洛|策略)(?:策略|指令)?(?:点名|指定|抬高|加上限|抬上限|增幅|加成)/g)) {
    const prefix = clause.slice(0,m.index);
    const target = names.find(n => prefix.endsWith(n)) ?? (/^(?:每回合|前期|中期|后期|先|再|继续|可|优先|全程|稳定|精锐)*$/.test(prefix) ? owner : undefined);
    if (target && !no.test(prefix.slice(-6))) verify(m[1],target);
  }
}

const exclusive: [string, RegExp][] = [
  ['望', /炎佑|黑白相易/],
  ['洛洛', /周围[八8]格.{0,10}(?:共享|享受|共用).{0,8}装备|白铁共装|共享装备效果|[6六]维.{0,16}(?:共享装备|共装)/],
  ['耶拉', /不眠雪山/],
  ['娜仁图亚', /[六6]萨.{0,15}(?:加攻(?!速)|攻击力增加|提升攻击力)|开(?:启技|技).{0,10}(?:所有|全体)萨尔贡干员攻击力/],
  ['裁度', /[2两二]种?.{0,4}异常.{0,14}真(?:实伤害|伤)|异常真伤|[6六]叙.{0,10}随机.{0,4}异常/],
  ['焰尾', /未阻挡时?.{0,9}真(?:实伤害|伤)|阻挡时?(?:每2秒|范围).{0,10}真(?:实伤害|伤)|[六6]卡.{0,8}阻挡.{0,8}真(?:实伤害|伤)/],
  ['歌蕾蒂娅', /(?:[六6]阿|阿戈尔).{0,18}(?:阵亡|倒地|被击倒|死亡).{0,10}召唤.{0,12}(?:整备区|备战席|阿戈尔)/],
];
const wrongBonds: [string,string][] = [
  ['诗怀雅','投资人'], ['余','坚守'], ['黍','聚合'], ['Mon3tr','聚合'],
  ['迷迭香','远见|协防'], ['夕','奇迹'], ['吉星','远见'],
];
const falseClaims = wrongBonds.map(([op,bond]) => ({
  op, bond, explicit:new RegExp(`(?:${op==='余'?'(?<![剩其多富有])':''}${op})(?:本身|原生|自带|天然|是|为|有|属[于]?|计入|提供|补齐|补|凑齐|凑|开|保|兼|和|与|[+·:：/]|[123一二三]|干员|属于|户口|算作|算|出|第|双|炎|精准|助力|协防|远见|位|的){0,7}(?:${bond})(?!盾牌)`),
}));
const plus = '(?:[+＋]|搭配|配合|配|加上|加)';
const recipe = new RegExp(`博士投影${plus}变形同构体|变形同构体${plus}博士投影`);
const switchSkill = /必切(?!换阵|换成阵)|切(?:换)?[回为成到至]?(?:[sS][123]|[123一二三](?:号?技能|技(?!力)|$|[，。；、/！）])|技能)|(?:局内|开战后|首领战|道中|入手后|R\d+).{0,7}?(?:更?换技能|换[为成回到]?[123一二三]技能|改用[123一二三]技能|切[回到]?[123一二三](?![本阶名星张]))/;
const hypeWords = /(?:(?<!\d)999(?!\d)|(?<!\d)800层|零压力|稳兜|必稳|有手就行|无脑|经济永动|满神装|随便乱杀|闭眼通关|无限(?:技能|技力|再部署))/g;
const hypeNo = /(?:禁止|切忌|严禁|切勿|不再|不能|不可|不要|无需|无法|没法|(?<!特)别|勿|不应|不必|不靠|不追(?:求)?|不求|不指望|不保证|不建议|并非|绝非|不是|非(?!常)|没有|不等于|不算)/;
const early = /信仰搅拌机|搅拌机|献身护卫|昆图斯|不稳定要素|但书|条文修正/;
const earlyAction = /(?:开启|使用|发动|启动|开动|激活|点[击下]|按下|开|用|按|交|开局点)(?:策略|指令|信仰搅拌机|搅拌机|昆图斯|但书|献身护卫|不稳定要素|条文修正)|(?:策略|指令|信仰搅拌机|搅拌机|昆图斯|但书|献身护卫|不稳定要素|条文修正).{0,6}(?:卖血|换钱|取钱|变牌|升[一1]?阶|升星|开机|启动|点名|变出|换血|抽血|变身|使用|发动|点|叠层|加9|叠9|变为|变成|拿钱|开一次|拖给)/;
function beforeUnlock(sentence:string,round:number|undefined,strategist:string) {
  if (!early.test(strategist) && !early.test(sentence)) return false;
  // 分段跟踪回合，不能把“第一针”“第3张”当成回合，也不能把 R4 的操作算到 R1。
  let subject='';
  for (const part of sentence.split(/(?=R\d+|第[\d一二三四五六七八九十]+回合)/i)) {
    if (early.test(part)) subject=part.match(early)![0];
    const m = part.match(/^(?:R(\d+)|第([\d一二三四五六七八九十]+)回合)/i);
    if (m) round=Number(m[1]??m[2]) || '一二三四五六七八九十'.indexOf(m[2])+1;
    if (!round || round>3 || /未解锁|还不能|勿|不要|禁止|不能|不可|不(?:使用|用|开|发动|启动)|等到|留到|准备|预留|解锁后/.test(part)) continue;
    if (earlyAction.test(part) || (subject && m && earlyAction.test(subject+part.slice(m[0].length))) ||
        (early.test(strategist) && /卖血换钱|开搅拌|用策略经济|变高一阶|用第一针/.test(part))) return true;
  }
  return false;
}

function prose(l: WorkshopLineup, list: Field[], roster: Set<string>, report: Reporter) {
  const units = l.stages.flatMap(s => s.units);
  const hasTrue = l.alliances.some(a => ['叙拉古','卡西米尔'].includes(a.name) && a.count>=6) ||
    units.some(u => u.equips.some(e=>equipment.get(e)?.name==='天马之耀') ||
      /真实/.test(JSON.stringify([abilities[u.opId]?.skills?.[u.skill-1],abilities[u.opId]?.talents])));
  for (const {field,text,round,owner} of list) {
    const compact = clean(text).replace(/[\s【】「」《》]/g,'');
    // “换3技能塔露拉”是换人，和“切3技能”不同。
    const skill = compact.replace(/换[123一二三]技能(?=.)/g,(m,i)=>directName(compact.slice(i+m.length))?'换人':m).match(switchSkill);
    if (skill) report('切技能',field,compact.slice(Math.max(0,skill.index!-10),skill.index!+24));
    for (const sentence of compact.split(/[。；;！？\n]/)) {
      const hit = (rule:string) => report(rule,field,sentence.slice(0,170));
      if (!sentence) continue;
      if ((recipe.test(sentence) || /(?:变形同构体[和与]博士投影|博士投影[和与]变形同构体).{0,8}(?:转职|转奥|合成)/.test(sentence))
          && !/(?:不可|无法|不能|并非|不是|不要|无效|不能用|禁止|勿)/.test(sentence)) hit('投影伪配方');
      if (beforeUnlock(sentence,round,l.strategist)) hit('R4前使用策略');
      if (/独行/.test(sentence) && /(?:[八8]格|周围|相邻).{0,8}(?:空|无人|无友军|无队友|不能有|没有其他干员|不站人)|留空.{0,6}[八8]格/.test(sentence)
          && !/无[需须]|不必|不要求|不用|无关|不限制|不需|不影响|可以贴/.test(sentence)) hit('独行错误限制');
      for (const m of sentence.matchAll(/(?:[2二两]奥术|奥术[2二两]人).{0,24}?(?:反隐|破隐|对隐|隐匿失效)/g)) {
        if (!/不反隐|无法|不能|没有|无反隐|不提供|[三3]奥术|再补|才能|还需|不破隐|不对隐|需反隐|要反隐|想反隐|不含反隐/.test(m[0])) hit('二奥术反隐');
      }
      if (/(凯瑟琳|一次.{0,12}[6六]件)/.test(sentence) || owner==='凯瑟琳') {
        if (/(?:[4-9四五六七八九十]|\d{2,})件(?:装备|重锤|锤)?|[>＞]3件/.test(sentence) && !/累计|合计|不是|并非|不可能|无法|多次|分[两三]次/.test(sentence)) hit('凯瑟琳单次超过3件');
      }
      for (const [strat,pattern] of exclusive) {
        if (l.strategist===strat || !pattern.test(sentence)) continue;
        if (/不再|并非|不能|不提供|不会|无此|没有|无法/.test(sentence) || sentence.includes(`备选${strat}`) ||
            new RegExp(`(?:改选|若选|改用|换成|仅限|仅|只有)${strat}|${strat}(?:策略|专属|限定|才有)`).test(sentence)) continue;
        hit('跨策略六盟约专属:'+strat);
      }
      for (const c of sentence.split(/[，,]/)) {
        for (const m of c.matchAll(hypeWords)) {
          if (!hypeNo.test(c.slice(Math.max(0, m.index! - 8), m.index!))) hit('夸大误导词:' + m[0]);
        }
        targeting(c,l.strategist,roster.has('华法琳') && !/无华法琳|没有华法琳|未上华法琳/.test(sentence),hit,owner);
        if (/白铁.{0,10}(?:升级全队|将全队|把全队|全队装备升)|(?:将|把)全队.{0,7}升级为精锐/.test(c) && !/轮流|逐轮|轮换/.test(c) && !no.test(c)) hit('白铁升级范围');
        if (/投资人(?:高额资金|利息|高息|永动产金)/.test(c) && !no.test(c)) hit('投资人非利息');
        if (/诗怀雅(?:[+/、](?:可露希尔|凛御银灰|山|老鲤|锡人))+开[3三]投资人|凑齐[3三]投资人[（(][^）)]{0,15}诗怀雅/.test(c) && !no.test(c)) hit('干员户口错配:诗怀雅');
        if (/真伤|真实伤害/.test(c) && !/非真伤|不是真|不造成真|不提供真|没有真伤|并非真|无真伤|不是真实/.test(c)) {
          if (/(?:伊比利亚|[六6三3]伊|元素|爆条|回条).{0,18}(?:真伤|真实伤害)|无来源真伤/.test(c) ||
              (!hasTrue && !/天马之耀|维娜·维多利亚|Mon3tr|真伤首领|真伤位|[六6](?:叙|卡)|敌方|敌人造成/.test(sentence))) hit('真伤来源错误');
        }
        for (const {op,bond,explicit} of falseClaims) {
          if (no.test(c) || /转职|转为|同构体|移除|转聚合|转坚守|转协防|转奇迹|转远见/.test(c)) continue;
          if (explicit.test(c) || (op===owner && new RegExp(`^(?:自带|原生|兼具|天然|本身|计入|自带双约|补|凑|[一二三四五六1-6]本)?(?:(?:炎|奥术|精准|协防|远见|六炎)[+与/]){0,3}[二三23]?(?:${bond})(?!盾牌)(?:[双三]户口|主坦|核心|干员|位|[+与/]|$)`).test(c))) hit('干员户口错配:'+op);
        }
      }
    }
  }
}

const nextRound = /下(?:一)?(?:回合|轮)/;
const budgetPlan = /先留买牌费|留足买牌钱|(?:(?:钱|资金)够再升|延至(?:R3|下回合)升)(?![三四五六3-6])/i;
const incomeSources = ['策略家', '伊奥莱塔', '大嘴莫布', ...catalog.strategists.filter(s => s.effect.includes('资金')).map(s => s.name)];
const extraIncome = /额外(?:资金|钱|经济)|(?:提供|奖励|补贴|返还|获得|额外)[二两三四五六2-9]点?(?:资金|钱)|资金\+[2-9]/;
const deferredPurchase = /R(?:[3-9]|1[0-5])|准备(?:[二2]本)?$|(?:不|别|勿|不要|不必|不够|没钱|无法|暂缓|留钱|存钱|钱够再|资金够再)(?:直接|全力|再|花钱)?$/i;

function conflictsWithR2Budget(sentence: string) {
  if (budgetPlan.test(sentence)) return false;
  for (const action of sentence.matchAll(/[抓买搜找拿补]|购入/g)) {
    const prefix = sentence.slice(0, action.index);
    const before = prefix.split(/[，,]/).at(-1)!;
    if (nextRound.test(before) || deferredPurchase.test(before)) continue;
    if (extraIncome.test(prefix) && !/没有|无额外|未获得/.test(prefix) && incomeSources.some(name => prefix.includes(name))) continue;
    // 保留动词供单字干员消歧；锁牌、留装与下一项操作另算。
    const tail = sentence.slice(action.index + action[0].length);
    if (/^(?:牌|人)?(?:顺延|延后|延至|留到|不到)/.test(tail)) continue;
    const rest = tail.split(/[，,锁留给等抓买搜找拿补]|下回合|下轮|R3/)[0];
    const targets = mentionedOperators(action[0] + rest);
    if (targets.some(n => n !== '真理' && n !== robot) || /^(?:普通)?(?:干员|牌|人)/.test(rest)) return true;
  }
  return false;
}

const discovery = /碰|三连|合对子|合出|晋升.{0,6}(?:奖励|有机会)|发现|变牌|变出/;
const failedSource = /(?:没[有能]?|未|无|不)(?:碰|三连|[升上][三四五六3-6]本?)|(?:三连|碰)(?:没出|失败|空)/g;
function hasTierContext(tier: number, before: string, after: string, previous: string) {
  const digit = `[${tier}${'一二三四五六'[tier-1]}]`;
  const higher = new RegExp(`[升上][至到]?${digit}|${digit}本`);
  // “没碰到就升四找”仍有升本来源；“没碰到就直接搜”没有。
  const indicatesSource = (s: string) => {
    const source = s.replace(failedSource, '');
    return discovery.test(source) || higher.test(source) || nextRound.test(source);
  };
  if (indicatesSource(before) || /(?:留钱升|准备[升上]|等.*升)(?![一二三四五六1-6])|后续|备选|留给|先留.*装备给|已拿到/.test(before)) return true;
  if (/(?:等|缺|未出|没有|没拿到|既无|没|[没未]碰到|不到|不搜|不找|别搜)$/.test(before) ||
      /^(?:不到|没来|未到|晚[来到]|先来|到手再|到位再|到了再|来了再|到场|指令|点名|只是外援|预留|备选|需.*碰)/.test(after)) return true;
  if (/(?:别|不)为/.test(before) && /空刷|刷光/.test(after)) return true;
  if (/若.*(?:先来|提前到场)|(?:到[了场]|齐了|齐备).*再/.test(before + after)) return true;
  // 同句的奖励或升本条件可以引出多项候选；显式回到本轮商店时不能借用。
  return indicatesSource(previous) && !/直接[抓买搜找拿补]|商店|本轮|现在|本回合|[一二三四五六1-6]本/.test(before);
}

function inspect(l: WorkshopLineup, report: Reporter) {
  if (!validLineup(l)) return report('validLineup','lineup','结构无效');
  if (l.seasonId!==season || !strategies.has(l.strategist)) report('序列或策略','strategist',`${l.seasonId}/${l.strategist}`);
  if (!l.summary.build.startsWith('【门槛与风险】')) report('缺少门槛与风险','summary.build','summary.build 必须以【门槛与风险】开头');
  const list = fields(l);
  if (containsBlockedWord(list.map(f=>f.text).join('\n')) || containsBlockedWord(JSON.stringify(l))) report('屏蔽词','lineup','存在屏蔽词');
  const roster = new Set([...l.prepZone,...l.stages.flatMap(s=>s.units.map(u=>u.opId))].map(clean));
  for (const n of roster) if (!ops.has(n)) report('未知干员','roster',n);
  for (const n of [...l.coverOps??[],...l.banPolicy?.criticalOperators??[]]) if (!roster.has(clean(n))) report('封面或核心缺席','roster',n);
  for (const f of Object.values(l.mapPositions).flat()) for (const p of f.placements) if (!ops.has(clean(p.opId))) report('未知干员',f.name,p.opId);
  for (const b of [...l.alliances.map(a=>a.name),...l.banPolicy?.coreCovenants??[],...Object.keys(l.allianceRequirements??{})]) {
    if (!Object.hasOwn(catalog.covenantThresholds,b)) report('未知盟约','alliances',b);
  }
  const skills = new Map<string,number>();
  for (const s of l.stages) {
    if (new Set(s.units.map(u=>clean(u.opId))).size!==s.units.length) report('同名重复',s.id,s.name);
    if (s.units.length>9 || (s.units.length===9 && !list.some(f=>f.text.includes('人事部文档')))) report('人口超限',s.id,s.name);
    if (l.rounds[s.endRound-1].level!==s.recommendedLevel) report('阶段本数漂移',s.id,s.name);
    const caveats = nonDefaultEquipNames(scanGear, s.gearNote);
    for (const u of s.units) {
      const name=clean(u.opId), op=ops.get(name), key=`${s.id}.${u.opId}`;
      if (!op) continue;
      if (op.tier!==u.tier && !(name==='莫菲丝' && [5,6].includes(u.tier))) report('干员等阶',key,`T${u.tier}`);
      const max = name===robot ? robotSkill : abilities[op.name]?.skills?.length;
      if (!max || u.skill<1 || u.skill>max) report('技能越界',key,`S${u.skill}/${max??'无数据'}`);
      if (skills.has(name) && skills.get(name)!==u.skill) report('跨阶段技能漂移',key,`${skills.get(name)} -> ${u.skill}`);
      skills.set(name,u.skill);
      if (u.equips.length>(name===robot ? 4:2)) report('装备超限',key,u.equips.join('/'));
      for (const e of u.equips) {
        const item=equipment.get(e);
        if (!item) report('未知装备',key,e);
        else if (consumables.has(item.name)) report('消耗品占槽',key,item.name);
        else if (caveats.has(item.name.replace(/★$/, ''))) report('装备条件冲突',`${key}.equips`,`${item.name}：${s.gearNote}`);
      }
    }
  }
  for (const r of l.rounds) {
    if (!r.instruction.trim() || (r.round>1 && r.level<l.rounds[r.round-2].level)) report('回合空缺或降本',`R${r.round}`,r.instruction);
    const cap=r.level===1 ? 1: Math.min(6,r.level+1);
    const sentences = r.instruction.split(/[。；;！？!?\n]/);
    if (r.round === 2 && r.level >= 2 && sentences.some(s => conflictsWithR2Budget(clean(s).replace(/\s/g, '')))) {
      report('R2升本资金冲突', 'R2', r.instruction);
    }
    for (const sentence of sentences) {
      let previous = '';
      for (const clause of sentence.split(/[，,]/)) {
        for (const { name, before, after, nonShop } of operatorMentionsInClause(clause)) {
          const n = clean(name);
          if (nonShop || n === robot) continue;
          const tier = n === '莫菲丝' ? 5 : ops.get(n)?.tier;
          if (!tier || tier > cap) report('超本搜牌', `R${r.round}`, `${n} T${tier} > T${cap}`);
          else if (tier > r.level && !hasTierContext(tier, before.replace(/\s/g, ''), after.replace(/\s/g, ''), previous)) {
            report('低本超阶缺语境', `R${r.round}`, `${n} T${tier}：${clause}`);
          }
        }
        previous += clause.replace(/\s/g, '') + '，';
      }
    }
  }
  for (const {field,text} of list.filter(f=>f.field.endsWith('.gearNote') || f.field==='summary.gear')) {
    for (const n of mentionedOperators(text).map(clean)) if (!roster.has(n) && n!==clean(l.strategist)) report('装备幽灵',field,n);
  }
  const final=l.stages.at(-1)!;
  const calculated=computeLineupAlliances(l,final.id,catalog);
  if (!final.units.length || !same(calculated,l.alliances) || !same(l.allianceRequirements,Object.fromEntries(calculated.map(a=>[a.name,a.required])))) report('终盘盟约漂移','alliances',final.id);
  for (const a of calculated) if (a.required && !isActivatedAlliance(a,catalog)) report('必需盟约未激活','alliances',a.name);
  if (!same(l.rounds,recomputeDerivedRounds(l).rounds)) report('回合派生漂移','rounds','与重算不一致');
  if (workshopLineupToMetaCompGuide(l,catalog).phases.length!==l.stages.length) report('前端转换','guide','阶段数不一致');
  prose(l,list,roster,report);
}

export function validate(rows: any[]): Issue[] {
  if (!Array.isArray(rows) || !rows.length) throw Error('需要非空官方阵容数组');
  const ids = new Set<string>(), issues: Issue[]=[];
  for (const [index,row] of rows.entries()) {
    const l=row?.lineup ?? row;
    const id=l?.id??`#${index+1}`;
    const report: Reporter=(rule,field,detail)=>issues.push({id,rule,field,detail});
    if (ids.has(id)) report('重复ID','id',id);
    ids.add(id);
    if (row?.lineup) {
      if (row.title !== l.title) report('外层元数据', 'title', `${row.title} !== ${l.title}`);
      if (row.difficulty !== l.category) report('外层元数据', 'difficulty', `${row.difficulty} !== ${l.category}`);
      if (row.id !== id || row.strategist !== l.strategist || row.seasonId !== season ||
          row.authorId != null || row.authorNickname !== '官方') report('外层元数据', 'item', id);
    }
    if (l?.author?.nickname && l.author.nickname!=='官方') report('非官方','author',id);
    inspect(l,report);
  }
  return issues;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const files=process.argv.slice(2);
  if (!files.length) { console.error('用法：node --import tsx scripts/validate-mechanisms.mts <待验.json ...>'); process.exit(2); }
  const rows=files.flatMap(f=>{const data=readJSON(f);return Array.isArray(data)?data:data.items;});
  const issues=validate(rows);
  for (const i of issues) console.error(`${i.id} [${i.rule}] ${i.field}: ${i.detail}`);
  console.log(`V3_1_1 ${rows.length-new Set(issues.map(i=>i.id)).size}/${rows.length} 通过，${issues.length} 报错，动态销毁装备 ${consumables.size} 种`);
  if (issues.length) process.exitCode=1;
}
