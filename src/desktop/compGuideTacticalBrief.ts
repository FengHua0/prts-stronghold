import { TRANSFER_ITEM_RECIPES, ALL_CORE_COVENANT_NAMES, type MetaCompGuide, type TransferItemRecipe } from '../data/strongholdData';
import { strategiesFor } from '../data/operatorReferenceMeta';
import { getActiveSeasonCatalog, type SeasonCatalog } from '../data/seasonCatalog';
import { computeLineupAlliances, metaCompGuideToWorkshopLineup, SHAPESHIFTER_EQUIP_NAME } from './lineupWorkshopModel';
import { fieldEquipNames, isOfficialPlazaComp, loadoutSummary, phaseGearNote } from '../components/guidePresentation';
import { createEquipScanner, isDefaultEquip, nonDefaultEquipNames } from '../shared/equipCaveat';
import { isCorrection, operatorMentionsInClause, tierRank } from '../mobile/guideContent';
import type { BanPickState, CompBanEvaluation } from '../utils/tacticalLogic';
import type { BattleReport } from './battleReportData';

export function parseHeaderCovenant(raw: string, bannedCovenants: readonly string[]) {
  const m = /^(\d+)?\s*([^（(]+?)(?:[（(]([^）)]+)[）)])?$/.exec(raw.trim());
  const count = m?.[1] ?? '';
  const name = (m?.[2] ?? raw).trim();
  const qual = (m?.[3] ?? '').trim();
  const isCore = ALL_CORE_COVENANT_NAMES.some(core => name.includes(core));
  const isRequired = /刚需|核心|必选/.test(qual);
  const hit = bannedCovenants.some(banned => raw.includes(banned));
  return { count, name, qual, isCore, isRequired, hit, title: hit ? `${raw}（本局已禁选）` : raw };
}

export const MAX_RIBBON_COVENANTS = 3;

export function buildRibbonSummary(comp: MetaCompGuide, bannedCovenants: readonly string[]) {
  const strategist = comp.strategist.trim();
  const entries = strategiesFor(strategist);
  const covenants = comp.covenants.map(raw => {
    const cov = parseHeaderCovenant(raw, bannedCovenants);
    // 主窗沿用原有高亮，顶栏单独区分核心与必须凑齐的盟约。
    return { ...cov, isCore: cov.isCore || cov.qual.includes('核心'), isRequired: /刚需|必选/.test(cov.qual) };
  })
    .sort((a, b) => (
      Number(b.isRequired) - Number(a.isRequired)
      || Number(b.isCore) - Number(a.isCore)
      || (Number(b.count) || 0) - (Number(a.count) || 0)
    ));
  return {
    compTitle: comp.title,
    strategist: entries.length ? entries.map(s => s.name).join(' / ') : strategist,
    avatar: entries[0]?.image,
    covenants,
    title: [strategist && `策略家：${strategist}`, ...covenants.map(c => c.title)].filter(Boolean).join('\n'),
  };
}

export function fittingRibbonCovenants(
  widths: readonly number[],
  available: number,
  gap: number,
  moreWidth: number,
  maxVisible = MAX_RIBBON_COVENANTS,
) {
  const limit = Math.min(widths.length, Math.max(0, maxVisible));
  const mustShowMore = widths.length > limit;
  let used = 0;
  let visible = 0;
  for (let index = 0; index < limit; index++) {
    used += (index ? gap : 0) + widths[index];
    if (used > available) return visible;
    if (used + gap + moreWidth <= available) visible++;
  }
  // 全部放得下且未触发数量上限时，不为 +N 留空。
  return mustShowMore ? visible : limit;
}

export interface GuideStageCovenantChip {
  name: string;
  count: number;
  threshold: number;
  active: boolean;
  isCore: boolean;
  isBanned: boolean;
}

export interface GuideIncomingOpChip {
  name: string;
  tier?: string;
  isCore: boolean;
  poolRemaining: number | null;
  inShop: boolean;
}

export type GuideTransitionCard =
  | {
      kind: 'next-phase';
      nextPhaseIndex: number;
      nextPhaseLabel: string;
      nextPhaseName: string;
      nextShopTier: string;
      nextCovenantTarget: string;
      incomingOps: GuideIncomingOpChip[];
      overflowIncomingCount: number;
      outgoingOps: string[];
    }
  | {
      kind: 'endgame';
      pivotAdvice: string;
      benchFlexOps: Array<{ name: string; tier?: string; role: string }>;
      livePoolWatch: Array<{ name: string; tier?: string; remaining: number; total: number; inShop: boolean }>;
      bossRoundTip: string;
    };

export type GuideFeaturedLoadoutItem =
  | {
      kind: 'transfer';
      id: string;
      baseEquipName: string;
      baseTrapId: string;
      equipTier: string;
      targetCovenant: string;
      freeSources: string[];
      recipients: string[];
      stageBound: boolean;
    }
  | {
      kind: 'equip';
      trapId: string;
      name: string;
      tier: number;
      category: string;
      covenant: string;
      holderOp?: string;
      summary: string;
      stageBound: boolean;
    };

export interface CompGuideTacticalBrief {
  covenantChips: GuideStageCovenantChip[];
  bannedStageOperators: string[];
  bannedStageOperatorsSummary: string;
  actionBullets: string[];
  allActionBullets: string[];
  hasMoreActions: boolean;
  transitionCard: GuideTransitionCard;
  featuredLoadouts: GuideFeaturedLoadoutItem[];
  allFeaturedLoadouts: GuideFeaturedLoadoutItem[];
  equipmentBullets: string[];
  totalEquipmentTipsCount: number;
  isSynthesizedEquipmentFallback: boolean;
  prepWarnings: string[];
  matchedTransferRecipeIds: string[];
}

export type StaticCompGuideTacticalBrief = Omit<CompGuideTacticalBrief, 'transitionCard'>;

export function transferRecipientLabel(recipients: readonly string[]) {
  return recipients.length ? `给 ${recipients.slice(0, 2).join('/')}` : '凑盟约转职';
}

const STAGE_TIP_PREFIX_RE = /^\s*(?:阶段\s*([1-9])|第\s*([1-9])\s*阶段|([1-9])\s*·\s*(?:\d+\s*[-~～至]\s*\d+\s*回合|R\d+|前|中|后|终|过渡|成型|启动|决战))/i;
const PREP_WARNING_ANY_RE = /【错题本】|错题本|卸模组|下掉模组|拆模组|进图前|带[123]技能|切[123]技能|卡普通|切忌|千万别|千万不|千万|避坑|否则|严禁|翻车|禁给|不要把|不要给|别急着/;
const PREP_WARNING_CORE_RE = /【错题本】|错题本|切忌|千万|避坑|否则|严禁|翻车|禁给|不要把|不要给|别急着|纠错/;
const WARNING_MARKER_RE = /【(?:错题本|避坑|纠错)】/;

function extractFocusedWarning(rawLine: string): string | null {
  const line = rawLine.trim();
  if (!line) return null;
  if (!isCorrection(line) && !PREP_WARNING_ANY_RE.test(line)) return null;

  const sentences = line
    .split(/(?<=[。！？!；;\n])\s*|\n+/)
    .map(s => s.trim())
    .filter(Boolean);

  let chosen = line;
  if (sentences.length > 1) {
    let idx = sentences.findIndex(s => PREP_WARNING_CORE_RE.test(s));
    if (idx < 0) {
      idx = sentences.findIndex(s => isCorrection(s) || PREP_WARNING_ANY_RE.test(s));
    }
    if (idx >= 0) {
      chosen = /^否则/.test(sentences[idx]) && idx > 0
        ? `${sentences[idx - 1]}${sentences[idx]}`
        : sentences[idx];
    }
  }

  const markerIdx = chosen.search(WARNING_MARKER_RE);
  if (markerIdx > 0) {
    chosen = chosen.slice(markerIdx).trim();
  }
  return chosen || null;
}

export interface BuildCompGuideBriefInput {
  comp: MetaCompGuide;
  phaseIndex: number;
  round: number;
  bans: BanPickState;
  evaluation: CompBanEvaluation;
  liveReport?: BattleReport | null;
  catalog?: SeasonCatalog;
}

type Phase = MetaCompGuide['phases'][number];
const coreCovenants = new Set<string>(ALL_CORE_COVENANT_NAMES);
const normalizeName = (name: string) => name.replace(/["'“”「」\s]/g, '');
const uniqueLines = (lines: string[]) => [...new Set(lines.map(line => line.trim()).filter(Boolean))];
const coreFirst = (a: GuideIncomingOpChip, b: GuideIncomingOpChip) =>
  Number(b.isCore) - Number(a.isCore) || tierRank(b.tier) - tierRank(a.tier);

function stageCovenants(comp: MetaCompGuide, index: number, catalog: SeasonCatalog, bans: BanPickState) {
  const lineup = metaCompGuideToWorkshopLineup(comp, catalog);
  const stageId = lineup.stages[index]?.id ?? lineup.stages[0]?.id ?? 'early';
  const counts = new Map(computeLineupAlliances(lineup, stageId, catalog).map(a => [a.name, a.count]));
  const target = comp.phases[index].covenantTarget;
  for (const [, number, name] of target.matchAll(/(\d+)\s*([^\s/、，,+＋（(]+)/g)) {
    if (Object.hasOwn(catalog.covenantThresholds, name) || coreCovenants.has(name)) {
      counts.set(name, Math.max(counts.get(name) ?? 0, Number(number)));
    }
  }
  const chips = [...counts].filter(([, count]) => count > 0).map(([name, count]) => {
    const catalogCore = catalog.coreCovenants.includes(name);
    const threshold = catalog.covenantThresholds[name] ?? (catalogCore ? 3 : 2);
    return { name, count, threshold, active: count >= threshold, isCore: catalogCore || coreCovenants.has(name),
      isBanned: bans.bannedCovenants.includes(name) };
  }).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.isCore) - Number(a.isCore)
    || b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const relevant = chips.filter(chip => chip.active || target.includes(chip.name) || comp.covenants.some(c => c.includes(chip.name)));
  return (relevant.length ? relevant : chips).slice(0, 6);
}

function stageActions(comp: MetaCompGuide, phase: Phase): string[] {
  const actions = uniqueLines(phase.keyActions);
  if (actions.length) return actions;
  const range = phase.rounds.match(/(\d+)\s*[~-]\s*(\d+)/) ?? phase.rounds.match(/(\d+)/);
  if (range) {
    const first = Number(range[1]);
    const last = Number(range[2] ?? first);
    const pace = comp.roundPace.filter(r => r.round >= first && r.round <= last && r.action.trim())
      .map(r => `R${r.round}（${r.tier}本）：${r.action.trim()}`);
    if (pace.length) return uniqueLines(pace).slice(0, 3);
  }
  return uniqueLines([comp.strategistTip]);
}

function transition(input: BuildCompGuideBriefInput, index: number): GuideTransitionCard {
  const { comp, liveReport, evaluation, round } = input;
  const phase = comp.phases[index];
  const last = comp.phases[comp.phases.length - 1];
  const coreNames = new Set([
    ...comp.coverOps ?? [], ...comp.banPolicy?.criticalOperators ?? [],
    ...[...phase.fieldOperators, ...last.fieldOperators].filter(o => /核心|主C/.test(o.role)).map(o => o.name),
  ].map(normalizeName));
  const self = liveReport?.self ?? null;
  const pool = new Map((liveReport?.deckPool?.operators ?? []).map(o => [normalizeName(o.name), {
    remaining: o.remaining, total: o.totalCopies,
    inShop: self === null ? o.inShopSeats.length > 0 : o.inShopSeats.includes(self),
  }]));
  const next = comp.phases[index + 1];
  if (next) {
    const currentNames = new Set(phase.fieldOperators.map(o => normalizeName(o.name)));
    const nextNames = new Set(next.fieldOperators.map(o => normalizeName(o.name)));
    const incoming = next.fieldOperators.filter(o => !currentNames.has(normalizeName(o.name))).map(o => {
      const entry = pool.get(normalizeName(o.name));
      return { name: o.name, tier: o.tier, isCore: coreNames.has(normalizeName(o.name)) || /核心|主C/.test(o.role),
        poolRemaining: entry?.remaining ?? null, inShop: entry?.inShop ?? false };
    }).sort(coreFirst);
    return {
      kind: 'next-phase', nextPhaseIndex: index + 1, nextPhaseLabel: `${index + 2} · ${next.rounds}`,
      nextPhaseName: next.phaseName, nextShopTier: next.shopTier, nextCovenantTarget: next.covenantTarget,
      incomingOps: incoming.slice(0, 6), overflowIncomingCount: Math.max(0, incoming.length - 6),
      outgoingOps: phase.fieldOperators.filter(o => !nextNames.has(normalizeName(o.name))).slice(0, 5).map(o => o.name),
    };
  }
  const flex = [
    ...phase.benchOperators.map(o => ({ name: o.name, tier: o.tier, role: o.note?.trim() || '整备挂件' })),
    ...phase.fieldOperators.filter(o => !coreNames.has(normalizeName(o.name)) && /灵动|摇摆|补位|替补|挂件|对策|过渡/.test(`${o.role} ${o.note ?? ''}`))
      .map(o => ({ name: o.name, tier: o.tier, role: o.role || '灵动位' })),
  ];
  const watch = phase.fieldOperators.flatMap(o => {
    const entry = pool.get(normalizeName(o.name));
    return entry?.remaining != null
      ? [{ name: o.name, tier: o.tier, isCore: coreNames.has(normalizeName(o.name)), ...entry, remaining: entry.remaining }]
      : [];
  }).sort((a, b) => Number(b.isCore) - Number(a.isCore) || tierRank(b.tier) - tierRank(a.tier));
  const bossTip = (bossRound: number) => comp.roundPace.find(r => r.round === bossRound)?.action.trim();
  return {
    kind: 'endgame',
    pivotAdvice: evaluation.pivotAdvice.trim() || comp.coreHighlight.split(/[（）()。；;，,\n]/)
      .find(clause => /灵动|补位|替补|外援|可选|按局势/.test(clause))?.trim() || '',
    benchFlexOps: flex.filter((o, i) => flex.findIndex(f => normalizeName(f.name) === normalizeName(o.name)) === i).slice(0, 5),
    livePoolWatch: watch.slice(0, 5).map(({ isCore, ...entry }) => entry),
    bossRoundTip: bossTip(round === 15 ? 15 : 14) || bossTip(14) || bossTip(15)
      || comp.roundPace.at(-1)?.action.trim() || comp.strategistTip.trim(),
  };
}

interface LoadoutEvidence {
  text: string;
  equips: Set<string>;
  stageBound: boolean;
  source: 'workshop' | 'note' | 'tip' | 'general';
  owner?: string;
}

const cleanEquipName = (name: string) => name.replace(/★$/, '').trim();
const stageFirst = (a: { stageBound: boolean }, b: { stageBound: boolean }) => Number(b.stageBound) - Number(a.stageBound);

function equipmentClauses(line: string) {
  // 主方案与括号内的备选方案不能拼配方，也不能互借佩戴者。
  const alternatives: string[] = [];
  const main = line.replace(/[（(]([^（）()]*)[）)]/g, (_, part: string) => {
    alternatives.push(part);
    return '';
  });
  return [main, ...alternatives].flatMap(s => s.split(/[。；;！!？?，,\n]/)).map(s => s.trim()).filter(Boolean);
}

function loadoutEvidence(comp: MetaCompGuide, phase: Phase, catalog: SeasonCatalog, equipNames: string[]) {
  const rows: LoadoutEvidence[] = [];
  const tips = new Set(comp.equipmentTips);
  const names = new Map<string, string>();
  const scan = createEquipScanner(equipNames);
  const excluded = nonDefaultEquipNames(scan, phaseGearNote(comp, phase.phaseName));
  const add = (line: string, source: LoadoutEvidence['source'], stageBound: boolean, owner?: string) => {
    // 先按原句排除条件装备，拆括号后已无法判断“默认不带”属于哪一件。
    for (const hit of scan(line).reverse()) {
      if (!isDefaultEquip(hit.caveat)) line = line.slice(0, hit.index) + ' ' + line.slice(hit.index + hit.name.length);
    }
    for (const text of equipmentClauses(line.replace(/[（(]条件[:：][^）)]*[）)]/g, ''))) {
      const equips = new Set(scan(text).map(hit => hit.name));
      if (equips.size || text.includes('转')) rows.push({ text, equips, source, stageBound, owner });
    }
  };
  for (const p of [phase, ...comp.phases.filter(p => p !== phase)]) {
    const current = p === phase;
    for (const op of [...p.fieldOperators, ...p.benchOperators]) {
      names.set(normalizeName(op.name), op.name);
      const [header, ...notes] = (op.note ?? '').split('\n');
      const prefix = `${p.phaseName} · ${op.name}：`;
      const slots = fieldEquipNames(op, p.phaseName, tips);
      if (slots.length) {
        const loadout = slots.join('、');
        const equips = slots.map(item => catalog.equips.find(eq => eq.id === item)?.name ?? item);
        if (current) for (const eq of equips) excluded.delete(cleanEquipName(eq));
        rows.push({ text: loadout, source: 'workshop', owner: op.name, stageBound: current, equips: new Set(equips.map(cleanEquipName)) });
        tips.delete(prefix + loadout);
      } else {
        add(header, 'note', current, op.name);
      }
      for (const note of notes) add(note, 'note', current, op.name);
    }
    for (const line of [p.covenantTarget, ...p.keyActions]) add(line, 'general', current);
  }
  for (const tip of tips) {
    const p = comp.phases.find(p => tip.startsWith(`${p.phaseName}：`));
    add(p ? tip.slice(p.phaseName.length + 1) : tip, 'tip', p === phase);
  }
  // 官方摘要是已扫描的原文截断，不能把截掉条件的半句当作新证据。
  if (!isOfficialPlazaComp(comp)) add(loadoutSummary(comp), 'general', false);
  for (const line of [comp.coreHighlight, comp.strategistTip, ...comp.covenants]) add(line, 'general', false);
  return { rows: rows.sort(stageFirst), names, excluded };
}

function assignedOperators(text: string, equipName: string, target?: string) {
  if (/不要给|禁给|别给|不要把|严禁|不带|不给/.test(text)) return [];
  const clean = (part: string) => normalizeName(part).replace(/[【】]/g, '');
  const keys = target ? [equipName, `${target}转`, `转${target}`] : [equipName];
  return [...operatorMentionsInClause(text)].filter(mention => {
    if (mention.nonShop) return false;
    const before = clean(mention.before);
    const after = clean(mention.after);
    if (after.startsWith('转')) return !!target && after.startsWith(`转${target}`);
    if (/^(?:优先)?(?:装备|携带|佩戴|配|带|合成|[:：])/.test(after)) return keys.some(key => after.includes(key));
    if (!before.endsWith('给')) return false;
    const previous = before.slice(0, -1).split('给').at(-1)!;
    return keys.some(key => previous.includes(key) || after.startsWith(key));
  }).map(mention => mention.name);
}

function loadoutHolders(rows: LoadoutEvidence[], names: Map<string, string>, catalog: SeasonCatalog, equipName: string, recipe?: TransferItemRecipe) {
  const equipped = rows.filter(row => row.source === 'workshop').map(row => row.owner!);
  if (equipped.length) return uniqueLines(equipped);
  const personal = rows.flatMap(({ owner, source, text, equips }) => {
    if (source !== 'note' || !owner || /提供|白送|送给|交给|不要|严禁|禁给|不带/.test(text)) return [];
    if (recipe) {
      if (!equips.has(SHAPESHIFTER_EQUIP_NAME)) return [];
      const name = normalizeName(owner);
      const native = recipe.freeSourceOperators.includes(name)
        || catalog.operatorByName.get(name)?.covenants.includes(recipe.targetCovenant);
      if (native && !/装备|携带|佩戴|带上/.test(text)) return [];
    }
    const assigned = assignedOperators(text, equipName, recipe?.targetCovenant);
    return assigned.length && !assigned.includes(normalizeName(owner)) ? [] : [owner];
  });
  if (personal.length) return uniqueLines(personal);
  const assigned = rows.flatMap(row => row.source === 'tip' ? assignedOperators(row.text, equipName, recipe?.targetCovenant) : []);
  return uniqueLines(assigned.flatMap(name => names.get(name) ?? []));
}

function loadouts(comp: MetaCompGuide, phase: Phase, catalog: SeasonCatalog) {
  const byName = new Map<string, SeasonCatalog['equips'][number]>();
  for (const eq of catalog.equips) {
    const name = cleanEquipName(eq.name);
    if (name && (!byName.has(name) || byName.get(name)!.name.endsWith('★') && !eq.name.endsWith('★'))) byName.set(name, eq);
  }
  const recipes = [...TRANSFER_ITEM_RECIPES].sort((a, b) => b.baseEquipmentName.length - a.baseEquipmentName.length);
  const equipNames = [...byName.keys(), ...recipes.map(r => r.baseEquipmentName), SHAPESHIFTER_EQUIP_NAME];
  const { rows, names, excluded } = loadoutEvidence(comp, phase, catalog, equipNames);
  const transfers = recipes.flatMap(recipe => {
    if (excluded.has(recipe.baseEquipmentName) || excluded.has(SHAPESHIFTER_EQUIP_NAME)) return [];
    const target = recipe.targetCovenant;
    const explicit = new RegExp(`(?<!无|不|缺|没有|无需)(?:${target}转(?!型|场|移|交|为)|转${target})`);
    const matches = rows.filter(({ text, equips }) => explicit.test(text)
      || (equips.has(SHAPESHIFTER_EQUIP_NAME) && equips.has(recipe.baseEquipmentName)));
    if (!matches.length) return [];
    return [{
      kind: 'transfer' as const, id: recipe.id, baseEquipName: recipe.baseEquipmentName,
      baseTrapId: byName.get(recipe.baseEquipmentName)?.trapId ?? '',
      equipTier: recipe.equipmentTier, targetCovenant: target, freeSources: recipe.freeSourceOperators,
      recipients: loadoutHolders(matches, names, catalog, recipe.baseEquipmentName, recipe).slice(0, 3), stageBound: matches.some(row => row.stageBound),
    }];
  }).sort(stageFirst);

  const represented = new Set(transfers.map(t => t.baseEquipName));
  if (transfers.length) represented.add(SHAPESHIFTER_EQUIP_NAME);
  const equips: GuideFeaturedLoadoutItem[] = [];
  // 最长词优先用于识别；展示与商店优先级仍按攻略原文顺序。
  for (const name of new Set(rows.flatMap(row => [...row.equips]))) {
    if (excluded.has(name)) continue;
    const eq = byName.get(name);
    if (!eq) continue;
    const matches = rows.filter(row => row.equips.has(name) && (!represented.has(name)
      || (row.source === 'workshop' && !row.equips.has(SHAPESHIFTER_EQUIP_NAME))));
    if (!matches.length) continue;
    const stageBound = matches.some(row => row.stageBound);
    const holderOp = loadoutHolders(matches, names, catalog, name)[0];
    equips.push({ kind: 'equip', trapId: eq.trapId, name, tier: eq.tier, category: eq.category,
      covenant: eq.covenant ?? '', holderOp, summary: eq.normalDesc.split(/[。；\n]/)[0].trim(), stageBound });
  }
  const allFeaturedLoadouts = [...transfers, ...equips].sort(stageFirst);
  return {
    featuredLoadouts: allFeaturedLoadouts.slice(0, 4),
    allFeaturedLoadouts,
    matchedTransferRecipeIds: transfers.map(t => t.id),
  };
}

/**
 * 判断一条出装说明是否仅在复述已可视化展示在 featuredLoadouts 中的转职/装备条目，
 * 以便主屏卡片区分开「重复公式复述」与「非合成公式类的特殊补充提示」。
 */
export function isRedundantEquipmentTip(
  tip: string,
  featuredLoadouts: readonly GuideFeaturedLoadoutItem[],
): boolean {
  const text = tip.trim();
  if (!text || featuredLoadouts.length === 0) return false;
  return featuredLoadouts.some(item => (
    item.kind === 'transfer'
      ? (
          text.includes(item.baseEquipName)
          || text.includes(`${item.targetCovenant}转`)
          || text.includes(`转${item.targetCovenant}`)
        )
      : text.includes(item.name)
  ));
}

export function filterSupplementalEquipmentTips(
  bullets: readonly string[],
  featuredLoadouts: readonly GuideFeaturedLoadoutItem[],
): string[] {
  return bullets.filter(tip => !isRedundantEquipmentTip(tip, featuredLoadouts));
}

function stageBannedOperators(
  comp: MetaCompGuide,
  phase: Phase,
  bans: BanPickState,
): { bannedStageOperators: string[]; bannedStageOperatorsSummary: string } {
  const bannedNormSet = new Set(bans.bannedOperators.map(normalizeName).filter(Boolean));
  if (bannedNormSet.size === 0) {
    return { bannedStageOperators: [], bannedStageOperatorsSummary: '' };
  }
  const candidates: string[] = [
    ...phase.fieldOperators.map(o => o.name),
    ...phase.benchOperators.map(o => o.name),
    ...(comp.banPolicy?.criticalOperators ?? []),
    ...(comp.coverOps ?? []),
  ];
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const parts = raw.split('/').map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const clean = normalizeName(part);
      if (!clean || seen.has(clean) || !bannedNormSet.has(clean)) continue;
      seen.add(clean);
      matched.push(part);
    }
  }
  if (matched.length === 0) {
    return { bannedStageOperators: [], bannedStageOperatorsSummary: '' };
  }
  const summary = matched.length <= 4
    ? `禁选干员：${matched.join('、')}`
    : `禁选干员：${matched.slice(0, 4).join('、')}等${matched.length}人`;
  return { bannedStageOperators: matched, bannedStageOperatorsSummary: summary };
}

export function buildStaticCompGuideTacticalBrief(
  input: Omit<BuildCompGuideBriefInput, 'liveReport' | 'round'>,
): StaticCompGuideTacticalBrief {
  const { comp, phaseIndex, bans } = input;
  const catalog = input.catalog ?? getActiveSeasonCatalog();
  if (!comp.phases.length) {
    return {
      covenantChips: [], bannedStageOperators: [], bannedStageOperatorsSummary: '',
      actionBullets: [], allActionBullets: [], hasMoreActions: false,
      featuredLoadouts: [], allFeaturedLoadouts: [], equipmentBullets: [], totalEquipmentTipsCount: 0, isSynthesizedEquipmentFallback: false,
      prepWarnings: [], matchedTransferRecipeIds: [],
    };
  }
  const safeIdx = Math.max(0, Math.min(comp.phases.length - 1, phaseIndex));
  const phase = comp.phases[safeIdx];
  const actions = stageActions(comp, phase);
  const { bannedStageOperators, bannedStageOperatorsSummary } = stageBannedOperators(comp, phase, bans);
  const prepWarnings = uniqueLines(
    [comp.strategistTip, ...comp.equipmentTips, ...phase.keyActions]
      .map(extractFocusedWarning)
      .filter((w): w is string => Boolean(w)),
  ).slice(0, 3);
  const tips = comp.equipmentTips.map(t => t.trim()).filter(Boolean);
  const nonWarningTips = tips.filter(t => !prepWarnings.includes(t));
  const stageScopedTips = nonWarningTips.filter(t => {
    const m = STAGE_TIP_PREFIX_RE.exec(t);
    return !m || Number(m[1] || m[2] || m[3]) === safeIdx + 1;
  });
  const effectiveTips = stageScopedTips.length ? stageScopedTips : nonWarningTips;
  const equipmentBullets = effectiveTips.length ? effectiveTips.slice(0, 5) : phase.fieldOperators.filter(o => o.note?.trim())
    .slice(0, 4).map(o => `${o.name}：${o.note!.trim().replace(/\s*\n+\s*/g, ' · ')}`);
  return {
    covenantChips: stageCovenants(comp, safeIdx, catalog, bans),
    bannedStageOperators,
    bannedStageOperatorsSummary,
    actionBullets: actions.slice(0, 3), allActionBullets: actions, hasMoreActions: actions.length > 3,
    ...loadouts(comp, phase, catalog), equipmentBullets,
    totalEquipmentTipsCount: tips.length, isSynthesizedEquipmentFallback: !nonWarningTips.length, prepWarnings,
  };
}

export function buildCompGuideTransitionCard(input: BuildCompGuideBriefInput): GuideTransitionCard {
  const { comp, phaseIndex, evaluation } = input;
  if (!comp.phases.length) {
    return { kind: 'endgame', pivotAdvice: evaluation.pivotAdvice.trim(), benchFlexOps: [], livePoolWatch: [], bossRoundTip: comp.strategistTip.trim() };
  }
  const safeIdx = Math.max(0, Math.min(comp.phases.length - 1, phaseIndex));
  return transition(input, safeIdx);
}

export function buildCompGuideTacticalBrief(input: BuildCompGuideBriefInput): CompGuideTacticalBrief {
  return {
    ...buildStaticCompGuideTacticalBrief(input),
    transitionCard: buildCompGuideTransitionCard(input),
  };
}

/**
 * 计算在给定视口高度内能完整展示的核心配装条数：
 * - 全部条目都能完整放进视口时，返回 rowHeights.length（零隐藏、不显示「+其余 N 项」按钮）；
 * - 超出一屏高度时预留底部按钮高度 footerReserve，仅展示能完整落入剩余预算的条目（不足首行时返回 0 避免拦腰半截裁切）。
 */
export function computeFittingLoadoutCount(
  rowHeights: readonly number[],
  viewportHeight: number,
  gapPx = 6,
  footerReservePx = 28,
): number {
  const total = rowHeights.length;
  if (total === 0 || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return total;

  let usedAll = 0;
  for (let i = 0; i < total; i++) {
    usedAll += (i > 0 ? gapPx : 0) + Math.max(0, rowHeights[i]);
  }
  if (usedAll <= viewportHeight + 1) return total;

  const budget = Math.max(0, viewportHeight - Math.max(0, footerReservePx));
  let used = 0;
  let count = 0;
  for (let i = 0; i < total; i++) {
    const nextUsed = used + (i > 0 ? gapPx : 0) + Math.max(0, rowHeights[i]);
    if (nextUsed <= budget + 1) {
      used = nextUsed;
      count += 1;
    } else {
      break;
    }
  }
  return count;
}
