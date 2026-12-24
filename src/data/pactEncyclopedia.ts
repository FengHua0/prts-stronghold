// 青逝痕 Tenkinoko 制作
import rawData from './pactEncyclopediaData.json';
import { ASSIST_OPERATORS } from './assistOperators';
import { BOSS_ENCOUNTERS, type BossEncounter } from './bossEncounterData';
import { buildOperatorSearchIndex, matchesOperatorQuery } from './operatorSearchAlias';

export interface PactOperator {
  id: string;
  charId: string;
  name: string;
  tier: number;
  price: number;
  skillIndex: number;
  bonds: string[];
  triggerKind: string;
  triggerWhen: string;
  triggerLabel: string;
  normalDesc: string;
  eliteDesc: string;
  isHidden: boolean;
  isAssist?: boolean;
  elevation?: 'ground' | 'high' | 'both';
}

export interface PactCovenant {
  id: string;
  name: string;
  kind: 'core' | 'sub';
  activeCount: number;
  isActiveInDeck: boolean;
  formula: string;
  officialDesc: string;
  operatorCount: number;
}

export interface PactWeapon {
  id: string;
  trapId: string;
  name: string;
  tier: number;
  price: number;
  itemType: string;
  giveBond: string;
  canGiveBond: boolean;
  normalDesc: string;
  eliteDesc: string;
  hideInShop: boolean;
}

export interface PactStrategy {
  id: string;
  name: string;
  title: string;
  hp: number;
  bandType: string;
  relateBonds: string[];
  effect: string;
  image: string;
}

export interface PactBossSimpleAbility {
  title: string;
  text: string;
  silenceable?: boolean;
}

export interface PactBossAbility extends PactBossSimpleAbility {
  phase: 'normal' | 'hidden';
}

export interface PactBossSummon {
  enemyId: string;
  name: string;
  abilities: PactBossSimpleAbility[];
}

export interface PactBossCombatProfile {
  enemyIndex: string;
  damageTypes: string[];
  description: string;
  attackInterval: number | null;
  moveSpeed: number | null;
  massLevel: number | null;
  rangeRadius: number | null;
  lifePointReduce: number | null;
  immunities: string[];
  vulnerabilities: string[];
}

export interface PactBoss {
  bossId: string;
  enemyId: string;
  name: string;
  isHidden: boolean;
  baseStats: { hp: number; atk: number; def: number; res: number } | null;
  hpByMode: {
    abyss: number;
    hard: number;
    normal: number;
    single20: number;
    single15: number;
  };
  profile?: PactBossCombatProfile;
  abilities?: PactBossAbility[];
  summons?: PactBossSummon[];
}

export interface PactEnemy {
  id: string;
  name: string;
  hp: number;
  atk: number;
  def: number;
  res: number;
  isBoss: boolean;
  specialType: string;
  hasPortrait: boolean;
}

export interface PactEncyclopediaDataset {
  version: string;
  operators: PactOperator[];
  covenants: PactCovenant[];
  weapons: PactWeapon[];
  strategies: PactStrategy[];
  bosses: PactBoss[];
  enemies: PactEnemy[];
  bossAttendantAbilities?: Record<string, PactBossSimpleAbility[]>;
}

export const PACT_ENCYCLOPEDIA = rawData as PactEncyclopediaDataset;
export const PACT_OPERATORS: readonly PactOperator[] = PACT_ENCYCLOPEDIA.operators;
export const PACT_ASSIST_OPERATORS: readonly PactOperator[] = ASSIST_OPERATORS.map(([name, charId, tier, covenant, elevation]) => ({
  id: 'assist_' + charId, name, charId, tier, elevation, price: 0, skillIndex: 3,
  bonds: [covenant], triggerKind: '自选外援', triggerWhen: '', triggerLabel: '自选外援',
  normalDesc: 'V / VI 阶自选外援编队可用：无专属卫戍特质，按自身势力计入核心盟约或协防干员人数。',
  eliteDesc: '精锐状态提升基础属性与技能等级（无额外卫戍专属词条）。',
  isHidden: false, isAssist: true,
}));
export const PACT_ALL_OPERATORS: readonly PactOperator[] = [...PACT_OPERATORS, ...PACT_ASSIST_OPERATORS];

const searchIndexes = new WeakMap<PactOperator, string>();
function getPactSearchIndex(op: PactOperator): string {
  const cached = searchIndexes.get(op);
  if (cached !== undefined) return cached;
  const extra = op.isAssist
    ? `${op.bonds.join(' ')} ${op.triggerLabel}`
    : `${op.bonds.join(' ')} ${op.triggerLabel} ${op.normalDesc} ${op.eliteDesc}`;
  const index = buildOperatorSearchIndex(op.name, op.charId, extra);
  searchIndexes.set(op, index);
  return index;
}
export const PACT_COVENANTS: readonly PactCovenant[] = PACT_ENCYCLOPEDIA.covenants;
export const PACT_WEAPONS: readonly PactWeapon[] = PACT_ENCYCLOPEDIA.weapons;
export const PACT_STRATEGIES: readonly PactStrategy[] = PACT_ENCYCLOPEDIA.strategies;
export const PACT_BOSSES: readonly PactBoss[] = PACT_ENCYCLOPEDIA.bosses;
export const BOSS_DIFF_LABELS: readonly (readonly [keyof PactBoss['hpByMode'], string])[] = [
  ['abyss', '终极模拟'],
  ['hard', '绝境模拟'],
  ['normal', '险境模拟'],
  ['single20', '规程等级20'],
  ['single15', '规程等级15'],
];
const encountersById = new Map(BOSS_ENCOUNTERS.map(enc => [enc.id, enc]));
const bossesById = new Map(PACT_BOSSES.map(boss => [boss.enemyId, boss]));

export function getBossEncounter(boss: PactBoss) {
  return encountersById.get(boss.enemyId.replace(/_2$/, ''));
}

export function getBossWaveHp(encounter: BossEncounter, round: 14 | 15, difficulty: keyof PactBoss['hpByMode']) {
  const id = round === 15 ? `${encounter.id}_2` : encounter.id;
  return bossesById.get(id)!.hpByMode[difficulty];
}

export const PACT_BOSS_ATTENDANT_ABILITIES: Readonly<Record<string, readonly PactBossSimpleAbility[]>> =
  PACT_ENCYCLOPEDIA.bossAttendantAbilities ?? {};
export const PACT_ENEMIES: readonly PactEnemy[] = PACT_ENCYCLOPEDIA.enemies;

export const ROMAN_TIER: Record<number, string> = {
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'VI',
};

export type BondMatchMode = 'single' | 'and' | 'or';
export type OperatorPoolScope = 'all' | 'shop' | 'assist';

export function toggleBondSelection(prev: readonly string[], bondName: string, mode: BondMatchMode): string[] {
  if (mode === 'single') return prev.length === 1 && prev[0] === bondName ? [] : [bondName];
  return prev.includes(bondName) ? prev.filter(bond => bond !== bondName) : [...prev, bondName];
}

export function coerceBondsForMatchMode(prev: readonly string[], nextMode: BondMatchMode): string[] {
  return nextMode === 'single' ? prev.slice(-1) : [...prev];
}

export interface OperatorFilterOptions {
  selectedBonds: string[];
  matchMode: BondMatchMode;
  pool?: OperatorPoolScope;
  query: string;
  triggerKind: string;
  tier: number | 'all';
  excludeBanned: boolean;
  bannedCovenants: string[];
  onlyCompNames?: Set<string> | null;
  sortBy: 'tier' | 'name' | 'comp';
  compNames?: Set<string>;
}

export function filterPactOperators(
  operators: readonly PactOperator[],
  options: OperatorFilterOptions,
): PactOperator[] {
  const q = options.query.trim().toLowerCase();
  const bannedSet = options.excludeBanned && options.bannedCovenants.length > 0
    ? new Set(options.bannedCovenants)
    : null;

  const filtered = operators.filter((op) => {
    if (options.pool === 'shop' && op.isAssist) return false;
    if (options.pool === 'assist' && !op.isAssist) return false;
    if (options.tier !== 'all') {
      const matchesTier = op.isAssist ? options.tier === 5 || options.tier === 6 : op.tier === options.tier;
      if (!matchesTier) return false;
    }
    if (options.triggerKind !== '全部' && op.triggerKind !== options.triggerKind) return false;
    if (options.onlyCompNames && !options.onlyCompNames.has(op.name)) return false;

    if (bannedSet && op.bonds.length > 0 && op.bonds.every((b) => bannedSet.has(b))) {
      return false;
    }

    if (options.selectedBonds.length > 0) {
      if (options.matchMode === 'single') {
        if (!op.bonds.includes(options.selectedBonds[options.selectedBonds.length - 1])) return false;
      } else if (options.matchMode === 'and') {
        if (!options.selectedBonds.every((b) => op.bonds.includes(b))) return false;
      } else {
        if (!options.selectedBonds.some((b) => op.bonds.includes(b))) return false;
      }
    }

    if (q) {
      if (!matchesOperatorQuery(getPactSearchIndex(op), q, op.charId)) return false;
    }

    return true;
  });

  if (options.sortBy === 'name') {
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }
  if (options.sortBy === 'comp' && options.compNames && options.compNames.size > 0) {
    return [...filtered].sort((a, b) => {
      const ca = options.compNames!.has(a.name) ? 1 : 0;
      const cb = options.compNames!.has(b.name) ? 1 : 0;
      if (ca !== cb) return cb - ca;
      return a.tier - b.tier;
    });
  }
  return filtered;
}

export function filterPactWeapons(
  weapons: readonly PactWeapon[],
  options: {
    query: string;
    scope: 'all' | 'transfer' | 'recipe' | 'upgradable';
    tier: number | 'all';
    bond: string;
    recipeNames: Set<string>;
    excludeBanned: boolean;
    bannedCovenants: string[];
  },
): PactWeapon[] {
  const q = options.query.trim().toLowerCase();
  const bannedSet = options.excludeBanned && options.bannedCovenants.length > 0
    ? new Set(options.bannedCovenants)
    : null;

  return weapons.filter((w) => {
    if (options.tier !== 'all' && w.tier !== options.tier) return false;
    if (options.scope === 'transfer' && !w.giveBond) return false;
    if (options.scope === 'recipe' && !options.recipeNames.has(w.name)) return false;
    if (options.scope === 'upgradable' && !w.eliteDesc) return false;
    if (options.bond !== '全部' && w.giveBond !== options.bond) return false;
    if (bannedSet && w.giveBond && bannedSet.has(w.giveBond)) return false;
    if (q) {
      const hay = `${w.name} ${w.giveBond} ${w.normalDesc} ${w.eliteDesc}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterPactStrategies(
  strategies: readonly PactStrategy[],
  options: { query: string; scope: 'all' | 'general' | 'bond'; bond: string },
): PactStrategy[] {
  const q = options.query.trim().toLowerCase();
  return strategies.filter((s) => {
    if (options.scope === 'general' && s.relateBonds.length > 0) return false;
    if (options.scope === 'bond' && s.relateBonds.length === 0) return false;
    if (options.bond !== '全部' && !s.relateBonds.includes(options.bond)) return false;
    if (q) {
      const hay = `${s.name} ${s.title} ${s.relateBonds.join(' ')} ${s.effect}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterPactEnemies(
  enemies: readonly PactEnemy[],
  options: {
    query: string;
    scope: 'all' | 'boss' | string;
    sortBy: 'hp' | 'atk' | 'def' | 'res';
  },
): PactEnemy[] {
  const q = options.query.trim().toLowerCase();
  const filtered = enemies.filter((e) => {
    if (options.scope === 'boss' && !e.isBoss) return false;
    if (options.scope !== 'all' && options.scope !== 'boss' && e.specialType !== options.scope) return false;
    if (q) {
      const hay = `${e.name} ${e.specialType} ${e.id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return [...filtered].sort((a, b) => b[options.sortBy] - a[options.sortBy]);
}

export function formatBossRange(rangeRadius: number | null | undefined): string {
  if (rangeRadius == null || !Number.isFinite(rangeRadius) || rangeRadius <= 0) return '近战 / 技能';
  if (rangeRadius >= 50) return '全场';
  return `${Number(rangeRadius.toFixed(2))} 格`;
}

export function formatBossMetric(value: number | null | undefined, suffix = ''): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${Number(value.toFixed(2))}${suffix}`;
}

export type BossMechanicTokenKind = 'text' | 'entity' | 'skill' | 'status' | 'number';

export interface BossMechanicToken {
  kind: BossMechanicTokenKind;
  value: string;
}

const BOSS_MECHANIC_TOKEN_RE = /(<[^<>\n]{1,22}>|【[^【】\n]{1,14}】|神经损伤|侵蚀损伤|凋亡损伤|元素损伤|真实伤害|法术伤害|物理伤害|晕眩|寒冷|冻结|沉睡|恐惧|隐匿|伪装|无法被阻挡|永久无敌|初始无敌|免疫伤害|无视隐匿|无视目标一定防御力|无视目标一定护甲|无视防御|无法被治疗|中毒|寄生|酸雨|雷暴天气|[+-]?\d+(?:\.\d+)?(?:%|格|名|个|次|秒|连击)?)/g;
const bossMechanicTokenCache = new Map<string, BossMechanicToken[]>();

export function tokenizeBossMechanicText(text: string): BossMechanicToken[] {
  if (!text) return [];
  const cached = bossMechanicTokenCache.get(text);
  if (cached) return cached;

  const tokens: BossMechanicToken[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(BOSS_MECHANIC_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ kind: 'text', value: text.slice(lastIndex, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('<') && raw.endsWith('>')) {
      tokens.push({ kind: 'entity', value: raw });
    } else if (raw.startsWith('【') && raw.endsWith('】')) {
      tokens.push({ kind: 'skill', value: raw });
    } else if (/^[+-]?\d/.test(raw)) {
      tokens.push({ kind: 'number', value: raw });
    } else {
      tokens.push({ kind: 'status', value: raw });
    }
    lastIndex = idx + raw.length;
  }
  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  if (bossMechanicTokenCache.size < 1000) {
    bossMechanicTokenCache.set(text, tokens);
  }
  return tokens;
}

const bossSearchCache = new WeakMap<PactBoss, string>();
function getPactBossSearchIndex(b: PactBoss): string {
  const cached = bossSearchCache.get(b);
  if (cached !== undefined) return cached;
  const parts: string[] = [b.name, b.bossId, b.enemyId];
  if (b.profile) {
    parts.push(b.profile.enemyIndex, b.profile.damageTypes.join(' '), b.profile.description);
    if (b.profile.vulnerabilities.length > 0) {
      parts.push(b.profile.vulnerabilities.join(' '));
      if (b.profile.vulnerabilities.includes('沉默')) parts.push('可沉默 可被沉默');
    }
  }
  if (b.abilities) {
    for (const a of b.abilities) {
      if (a.title) parts.push(a.title);
      parts.push(a.text);
      if (a.silenceable) parts.push('可沉默 可被沉默');
    }
  }
  if (b.summons) {
    for (const s of b.summons) {
      parts.push(s.name, s.enemyId);
      for (const a of s.abilities) {
        if (a.title) parts.push(a.title);
        parts.push(a.text);
        if (a.silenceable) parts.push('可沉默 可被沉默');
      }
    }
  }
  const index = parts.join(' ').toLowerCase();
  bossSearchCache.set(b, index);
  return index;
}

export function filterPactBosses(
  bosses: readonly PactBoss[],
  options: { query: string; visibility: 'all' | 'normal' | 'hidden' },
): PactBoss[] {
  const q = options.query.trim().toLowerCase();
  return bosses.filter((b) => {
    if (options.visibility === 'normal' && b.isHidden) return false;
    if (options.visibility === 'hidden' && !b.isHidden) return false;
    if (q && !getPactBossSearchIndex(b).includes(q)) return false;
    return true;
  });
}

export interface CovenantSection {
  tag: string;
  kind: 'base' | 'milestone' | 'full';
  text: string;
}

export function parseCovenantSections(formula: string): CovenantSection[] {
  const lines = formula
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((line, idx) => {
    const condMatch = /^<([^>]+)>(.*)$/.exec(line);
    if (condMatch) {
      const cond = condMatch[1].trim();
      const rest = condMatch[2].trim();
      const isFull = /在场\s*6|6\s*名/.test(cond);
      return {
        tag: isFull ? '6人满编质变' : cond,
        kind: isFull ? 'full' : 'milestone',
        text: rest || line,
      };
    }
    return {
      tag: idx === 0 ? '基础效果' : '补充机制',
      kind: 'base',
      text: line,
    };
  });
}

export interface StrategyParsedMeta {
  actionKind: 'passive' | 'active';
  actionBadge: string;
  unlockNote: string;
  body: string;
  subNotes: string[];
}

export function parseStrategyMeta(effect: string): StrategyParsedMeta {
  const lines = effect
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  let unlockNote = '';
  let actionKind: 'passive' | 'active' = 'passive';
  let actionBadge = '被动';
  const mainLines: string[] = [];
  const subNotes: string[] = [];

  for (const line of lines) {
    if (/^第\d+回合解锁$/.test(line)) {
      unlockNote = line;
      continue;
    }
    if (/^<[^>]+>[：:]/.test(line) || /^第[\d、]+回合.*升级/.test(line)) {
      subNotes.push(line);
      continue;
    }
    const passiveMatch = /^被动效果[：:]\s*(.*)$/.exec(line);
    if (passiveMatch) {
      actionKind = 'passive';
      actionBadge = '被动';
      if (passiveMatch[1]) mainLines.push(passiveMatch[1]);
      continue;
    }
    const activeMatch = /^(拖拽使用|点击使用)(?:[（(]([^）)]+)[）)])?[：:]\s*(.*)$/.exec(line);
    if (activeMatch) {
      actionKind = 'active';
      const costText = activeMatch[2] ? `·${activeMatch[2]}` : '';
      actionBadge = `${activeMatch[1] === '拖拽使用' ? '拖拽' : '点击'}${costText}`;
      if (activeMatch[3]) mainLines.push(activeMatch[3]);
      continue;
    }
    mainLines.push(line);
  }

  return {
    actionKind,
    actionBadge,
    unlockNote,
    body: mainLines.join('\n') || effect,
    subNotes,
  };
}

export type RichEffectTokenKind = 'text' | 'timing' | 'bond' | 'number' | 'number-diff';

export interface RichEffectToken {
  kind: RichEffectTokenKind;
  value: string;
}

const RICH_TOKEN_RE = /(<[^<>\n]{1,22}>|【[^【】\n]{1,12}】|[+-]?\(\d+(?:\.\d+)?(?:\s*[+×x*]\s*\d+(?:\.\d+)?(?:×层数|层数)?)*\)%?|[+-]?\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)*(?:%|层|秒|名|点|格|次|资金|阶)?)/g;
const richTokenCache = new Map<string, RichEffectToken[]>();

export function tokenizeRichEffect(text: string, baselineText?: string): RichEffectToken[] {
  if (!text) return [];
  const cacheKey = baselineText ? `${text}\u0000${baselineText}` : text;
  const cached = richTokenCache.get(cacheKey);
  if (cached) return cached;

  const baseNums = baselineText
    ? new Set((baselineText.match(RICH_TOKEN_RE) || []).filter((t) => !t.startsWith('<') && !t.startsWith('【')))
    : null;

  const tokens: RichEffectToken[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(RICH_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ kind: 'text', value: text.slice(lastIndex, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('<') && raw.endsWith('>')) {
      tokens.push({ kind: 'timing', value: raw.slice(1, -1) });
    } else if (raw.startsWith('【') && raw.endsWith('】')) {
      tokens.push({ kind: 'bond', value: raw });
    } else {
      const isDiff = Boolean(baseNums && !baseNums.has(raw));
      tokens.push({ kind: isDiff ? 'number-diff' : 'number', value: raw });
    }
    lastIndex = idx + raw.length;
  }
  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  if (richTokenCache.size < 2000) {
    richTokenCache.set(cacheKey, tokens);
  }
  return tokens;
}

const operatorsByCovenantMap = new Map<string, readonly PactOperator[]>();
for (const cov of PACT_COVENANTS) {
  const ops = PACT_OPERATORS
    .filter((op) => op.bonds.includes(cov.name))
    .sort((a, b) => a.tier - b.tier || a.price - b.price);
  operatorsByCovenantMap.set(cov.name, ops);
}

export function getOperatorsByCovenant(bondName: string): readonly PactOperator[] {
  return operatorsByCovenantMap.get(bondName) ?? [];
}

export function getAllOperatorsByCovenant(covenantName: string): { shop: PactOperator[]; assist: PactOperator[]; all: PactOperator[] } {
  const shop = [...getOperatorsByCovenant(covenantName)];
  const assist = PACT_ASSIST_OPERATORS.filter(op => op.bonds.includes(covenantName));
  return { shop, assist, all: [...shop, ...assist] };
}

export const PACT_COVENANT_SECTIONS: ReadonlyMap<string, readonly CovenantSection[]> = new Map(
  PACT_COVENANTS.map((c) => [c.id, parseCovenantSections(c.formula)]),
);
