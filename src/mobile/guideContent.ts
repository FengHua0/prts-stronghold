// 青逝痕 Tenkinoko 制作
import { PRTS_OPERATOR_TIERS, resolveOperatorAvatars } from '../data/prtsAvatars';
import { PACT_OPERATORS } from '../data/pactEncyclopedia';
import { romanTiers } from '../data/seasonCatalog';
import { TRANSFER_ITEM_RECIPES, type CompPhase, type MetaCompGuide } from '../data/strongholdData';

export type GuideOperator = CompPhase['fieldOperators'][number];
export const ROUND_PACE_HINT = '回合节奏供升本与抓牌参考，发牌不顺以稳血优先；升本回合通常余钱不足，买牌顺延至下一回合。';

export function roundTierBadge(roundPace: readonly { round: number; tier: number }[], round: number) {
  // 缺回合时沿用已知本数；只有相邻两回合都有记录才能确认升本。
  let latestRound = 0;
  let tier = 1;
  let previousTier: number | undefined;
  for (const step of roundPace) {
    if (step.round === round - 1) previousTier = step.tier;
    if (step.round > latestRound && step.round <= round) {
      latestRound = step.round;
      tier = step.tier;
    }
  }
  const isLevelUp = round > 1 && latestRound === round && previousTier !== undefined && tier > previousTier;
  return { tier, isLevelUp, label: `${isLevelUp ? '升' : ''}${tier}本` };
}

const aliases: Record<string, string> = { 小羊: '艾雅法拉', 奶羊: '纯烬艾雅法拉', 塞爹: '塞雷娅', 罗比: '罗比菈塔', 火陈: '赤刃明霄陈', 大丑: '暴躁铁皮' };
const canonicalName = (name: string) => resolveOperatorAvatars(name)[0]?.cleanName || name;
const strategyUnits = new Map(PACT_OPERATORS.filter(op => op.isHidden).flatMap(op => {
  const name = op.name.replace(/[“”]/g, '');
  return [name, canonicalName(name)].map(key => [key, romanTiers[op.tier - 1]] as const);
}));
const operatorPattern = new RegExp([...new Set([...Object.keys(PRTS_OPERATOR_TIERS), ...Object.keys(aliases), ...strategyUnits.keys()])]
  .sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
const singleLeft = /(?:^|[^\p{L}\p{N}_]|[抓找搜补买拿给换留追上挂选出与和或]|拿到|补齐|搜到|精锐)$/u;
const singleRight = /^(?:$|[^\p{L}\p{N}_]|[与和或]|再[抓找搜补买拿]|[123一二三]?技能|带|装备|佩戴|携带|配|转|合成|精锐|对子|过渡|稳血|守线|上场|到手|站位|补位)/u;
const nonShopPrefix = /(?:外援\s*(?:锁|必带|选)|(?:锁定?|自选|自带)外援|策略技能|预设技能|技能预设|技能(?:套)?给)[^抓买拿搜找补]*$/;
const nonShopSuffix = /^\s*(?:(?:特勤)?策略|预设技能|技能预设|外援锁)/;

// 保留每次命中的原文位置，避免从「阿戈尔转给阿」倒查姓名时错取第一个「阿」。
export function* operatorMentionsInClause(clause: string) {
  for (const match of clause.matchAll(operatorPattern)) {
    const raw = match[0];
    const before = clause.slice(0, match.index);
    const after = clause.slice(match.index + raw.length);
    const prefix = nonShopPrefix.test(before);
    const suffix = nonShopSuffix.test(after);
    if (raw.length === 1 && ((!singleLeft.test(before) && !prefix) || (!singleRight.test(after) && !suffix))) continue;
    yield { name: aliases[raw] || raw, before, after, nonShop: prefix || suffix };
  }
}

function scanOperatorMentions(text: string) {
  const names = new Set<string>();
  const excluded = new Set<string>();
  for (const clause of text.split(/[，,。；;！!？?\n]/)) {
    for (const { name, nonShop } of operatorMentionsInClause(clause)) {
      if (nonShop) excluded.add(canonicalName(name));
      else names.add(name);
    }
  }
  for (const name of names) excluded.delete(canonicalName(name));
  return { names: [...names], excluded };
}

export function mentionedOperators(text: string): string[] {
  return scanOperatorMentions(text).names;
}

export function tierRank(tier = ''): number {
  const label = String(tier).trim().normalize('NFKC').toUpperCase();
  return /^[1-6]$/.test(label) ? Number(label) : romanTiers.findIndex(value => value === label) + 1;
}

export function roundGuideTargets(comp: MetaCompGuide, phase: CompPhase | undefined, action: string, recommendedTier?: number) {
  const { names, excluded } = scanOperatorMentions(action);
  const maxTier = recommendedTier === 1 ? 1 : Math.min(6, (recommendedTier ?? 6) + 1);
  const eligible = (op: { name: string; tier: string }) => {
    const clean = canonicalName(op.name);
    if (excluded.has(clean)) return false;
    if (recommendedTier === undefined || strategyUnits.has(clean)) return true;
    const tier = tierRank(PRTS_OPERATOR_TIERS[clean] || op.tier);
    return tier > 0 && tier <= maxTier;
  };
  const field = (phase?.fieldOperators ?? []).filter(eligible);
  const bench = (phase?.benchOperators ?? []).filter(eligible);
  const all = [...(phase?.fieldOperators ?? []), ...(phase?.benchOperators ?? []), ...comp.phases.flatMap(p => p.fieldOperators)];
  const seen = new Set<string>();
  const mentioned = names.flatMap(name => {
    const clean = canonicalName(name);
    const known = all.find(op => resolveOperatorAvatars(op.name).some(item => item.cleanName === clean));
    const op = { name: known && strategyUnits.has(known.name) ? known.name : name,
      tier: PRTS_OPERATOR_TIERS[name] || strategyUnits.get(name) || known?.tier || '',
      role: known && 'role' in known ? known.role : '本回合提及', note: known?.note };
    if (seen.has(clean) || !eligible(op)) return [];
    seen.add(clean);
    return [op];
  });
  const focused = new Set(field.filter(op => resolveOperatorAvatars(op.name).some(item => seen.has(item.cleanName))));
  const operators = [...mentioned, ...field.filter(op => !focused.has(op))].slice(0, 4);
  return { mentioned, focused, operators, field, bench };
}

export function roundOperators(comp: MetaCompGuide, phase: CompPhase | undefined, action: string, recommendedTier?: number): GuideOperator[] {
  const { mentioned, field } = roundGuideTargets(comp, phase, action, recommendedTier);
  return mentioned.length ? mentioned : field.slice(0, 3);
}

export function loadoutTags(op: GuideOperator): string[] {
  // 保留短语的否定与条件，不把“不要带某装备”提取成正向配装推荐。
  const priority = (part: string) => /装备|转职|注射器|弹射器|同构体/.test(part) ? 0 : /技能/.test(part) ? 1 : 2;
  return (op.note || '')
    .split(/[\r\n，,；;。！!]/)
    .map(part => part.trim())
    .filter(part => part.length > 0 && part.length <= 20 && /技能|模组|装备|转职|注射器|弹射器|同构体/.test(part))
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 3);
}

export const equipmentNames = [...new Set(TRANSFER_ITEM_RECIPES.map(item => item.baseEquipmentName).concat(['红色注射器', '精准狙击镜', '变形同构体', '维式重锤']))].sort((a, b) => b.length - a.length);
export const isCorrection = (tip: string) => /纠偏|纠错|失败排错|风险|不代表|不能据此/.test(tip);
