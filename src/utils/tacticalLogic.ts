// 青逝痕 Tenkinoko 制作
import {
  ALL_CORE_COVENANT_NAMES,
  ALL_SUB_COVENANT_NAMES,
  BAN_SENSITIVE_OPERATORS,
  CompPhase,
  CovenantGuide,
  DirectionType,
  MetaCompGuide,
  StageLayout,
} from '../data/strongholdData';
import { ASSIST_OPERATORS } from '../data/assistOperators';
import { PACT_OPERATORS, PACT_WEAPONS } from '../data/pactEncyclopedia';
import { buildOperatorSearchIndex } from '../data/operatorSearchAlias';
import { AEGIR_HUNTERS_ID, AEGIR_PITH_ID, isAegirGuide } from '../data/aegirErosion';

const QUOTE_STRIP_RE = /["'“”‘’「」]/g;
const CORE_COVENANT_SET = new Set<string>(ALL_CORE_COVENANT_NAMES);
const ALL_KNOWN_COVENANTS: readonly string[] = [
  ...ALL_CORE_COVENANT_NAMES,
  ...ALL_SUB_COVENANT_NAMES,
].sort((a, b) => b.length - a.length);
const ALL_KNOWN_COVENANT_SET = new Set<string>(ALL_KNOWN_COVENANTS);
const HIDDEN_PACT_OPERATOR_NAMES = new Set<string>(['盟约·辅助干员', '暴躁铁皮']);
const LEGACY_OPERATOR_BONDS: Readonly<Record<string, readonly string[]>> = {
  矩: ['叙拉古', '奇迹'],
  乌有: ['炎', '投资人'],
};
const SHAPESHIFTER_NAME = '变形同构体';
const BOUND_EQUIP_TO_COVENANT: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const w of PACT_WEAPONS) {
    if (w.giveBond) map.set(w.name, w.giveBond);
  }
  return map;
})();
const BOUND_EQUIP_NAMES_DESC: readonly string[] = [...BOUND_EQUIP_TO_COVENANT.keys()]
  .sort((a, b) => b.length - a.length);
const ALL_WEAPON_NAMES_DESC: readonly string[] = [...new Set(PACT_WEAPONS.map(w => w.name).filter(Boolean))]
  .sort((a, b) => b.length - a.length);
const COVENANTS_WITH_SHOP_EMBLEM: ReadonlySet<string> = new Set(BOUND_EQUIP_TO_COVENANT.values());
const COVENANT_ENUM_PART = '(?:精准|坚守|灵巧|奥术|迅捷|不屈|远见|突袭|聚合|绝技|投资人|投资|奇迹|独行|助力|调和|协防干员|协防|精灵奥|精奥|精迅)';
const TITLE_NEG_PREFIX_RE = new RegExp(`(?:全?ban|被?禁|无视|不怕|不靠|不吃|缺)(?:${COVENANT_ENUM_PART}[、/+和与]?){0,3}$`, 'i');
const TITLE_NEG_SUFFIX_RE = new RegExp(`^(?:[、/+和与]?${COVENANT_ENUM_PART}){0,3}(?:全?ban|被?禁|受限|禁选)`, 'i');

export const COVENANT_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = {
  // 10 个核心盟约
  炎: ['yan', 'yanguo', 'yg', '炎国'],
  萨尔贡: ['saergong', 'seg', 'srg'],
  维多利亚: ['weiduoliya', 'wdly', 'wdl'],
  谢拉格: ['xielage', 'xlg'],
  阿戈尔: ['ageer', 'age', 'agr'],
  叙拉古: ['xulagu', 'xlg'],
  卡西米尔: ['kaximier', 'kxme', 'kxm'],
  乌萨斯: ['wusasi', 'wss', 'uss', 'ursus'],
  伊比利亚: ['yibiliya', 'ybly', 'ybl'],
  莱塔尼亚: ['laitaniya', 'ltny', 'ltn'],
  // 16 个附加盟约
  投资人: ['touziren', 'tzr', 'tz', '投资'],
  远见: ['yuanjian', 'yj'],
  调和: ['tiaohe', 'th'],
  精准: ['jingzhun', 'jz'],
  坚守: ['jianshou', 'js'],
  突袭: ['tuxi', 'tx'],
  奇迹: ['qiji', 'qj'],
  不屈: ['buqu', 'bq'],
  迅捷: ['xunjie', 'xj'],
  助力: ['zhuli', 'zl'],
  灵巧: ['lingqiao', 'lq'],
  协防干员: ['xiefangganyuan', 'xfgy', 'xiefang', 'xf', '协防'],
  独行: ['duxing', 'dx'],
  绝技: ['jueji', 'jj'],
  聚合: ['juhe', 'jh'],
  奥术: ['aoshu', 'as'],
};

function extractCovenantNamesFromText(text: string): string[] {
  if (!text) return [];
  const direct = Object.hasOwn(COVENANT_SEARCH_ALIASES, text) ? [text] : [];
  if (direct.length > 0) return direct;
  const matched: string[] = [];
  for (const cov of ALL_KNOWN_COVENANTS) {
    if (text.includes(cov) || (cov === '协防干员' && text.includes('协防'))) {
      matched.push(cov);
    }
  }
  return matched;
}

export function getCovenantSearchTokens(covenantNameOrText: string): string {
  const names = extractCovenantNamesFromText(covenantNameOrText);
  if (names.length === 0) return covenantNameOrText.toLowerCase();
  const tokens: string[] = [];
  for (const name of names) {
    tokens.push(name);
    const aliases = COVENANT_SEARCH_ALIASES[name];
    if (aliases) tokens.push(...aliases);
  }
  return tokens.join(' ').toLowerCase();
}

function aliasMatchesToken(aliases: readonly string[], token: string): boolean {
  if (!token) return false;
  return aliases.some(alias => alias === token || (token.length >= 2 && alias.startsWith(token)));
}

export function matchesCovenantQuery(
  covenantNameOrText: string,
  rawQuery: string,
  extraText = '',
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = `${covenantNameOrText} ${extraText}`.toLowerCase();
  const names = extractCovenantNamesFromText(covenantNameOrText);
  const aliasLists = names.map(name => COVENANT_SEARCH_ALIASES[name] ?? []);
  return q.split(/\s+/).every(token => {
    if (hay.includes(token)) return true;
    return aliasLists.some(aliases => aliasMatchesToken(aliases, token));
  });
}

export function matchCovenantsByQuery(rawQuery: string): string[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const results: string[] = [];
  for (const cov of ALL_KNOWN_COVENANTS) {
    const aliases = COVENANT_SEARCH_ALIASES[cov] ?? [];
    const covLower = cov.toLowerCase();
    const matched = tokens.every(tok => covLower.includes(tok) || aliasMatchesToken(aliases, tok));
    if (matched) results.push(cov);
  }
  return results;
}

export function normalizeBanOperatorName(raw: string): string {
  return raw ? raw.replace(QUOTE_STRIP_RE, '').trim() : '';
}

export interface BannableOperatorEntry {
  name: string;
  charId: string;
  tier: number;
  bonds: readonly string[];
  coreBonds: readonly string[];
  secondaryBonds: readonly string[];
  isPureSecondary: boolean;
  isMultiCore: boolean;
  searchIndex: string;
}

export const VISIBLE_BAN_OPERATORS: readonly BannableOperatorEntry[] = (() => {
  const list: BannableOperatorEntry[] = [];
  const seen = new Set<string>();
  for (const op of PACT_OPERATORS) {
    const rawOp = op as {
      name: string;
      bonds: readonly string[];
      charId?: string;
      tier?: number;
      isHidden?: boolean;
    };
    const key = normalizeBanOperatorName(rawOp.name);
    if (!key || rawOp.isHidden || HIDDEN_PACT_OPERATOR_NAMES.has(key) || seen.has(key)) continue;
    seen.add(key);
    const bonds = [...new Set(rawOp.bonds.filter(Boolean))];
    const coreBonds = bonds.filter(b => CORE_COVENANT_SET.has(b));
    const secondaryBonds = bonds.filter(b => !CORE_COVENANT_SET.has(b));
    const charId = typeof rawOp.charId === 'string' ? rawOp.charId : '';
    const tier = typeof rawOp.tier === 'number' && Number.isFinite(rawOp.tier) ? rawOp.tier : 0;
    list.push({
      name: rawOp.name,
      charId,
      tier,
      bonds,
      coreBonds,
      secondaryBonds,
      isPureSecondary: coreBonds.length === 0,
      isMultiCore: coreBonds.length > 1,
      searchIndex: buildOperatorSearchIndex(
        rawOp.name,
        charId,
        bonds.map(b => getCovenantSearchTokens(b)).join(' '),
      ),
    });
  }
  list.sort((a, b) => (a.tier || 99) - (b.tier || 99) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return list;
})();

export const ALL_BANNABLE_OPERATOR_NAMES: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    const clean = normalizeBanOperatorName(trimmed);
    if (trimmed) set.add(trimmed);
    if (clean) set.add(clean);
  };
  for (const op of VISIBLE_BAN_OPERATORS) add(op.name);
  for (const op of BAN_SENSITIVE_OPERATORS) add(op.name);
  return set;
})();

interface OperatorBondProfile {
  bonds: readonly string[];
  coreBonds: readonly string[];
  secondaryBonds: readonly string[];
  isHidden: boolean;
}

const OPERATOR_BOND_PROFILE_BY_NAME: ReadonlyMap<string, OperatorBondProfile> = (() => {
  const map = new Map<string, OperatorBondProfile>();
  const register = (rawName: string, bonds: readonly string[], isHidden = false) => {
    const clean = normalizeBanOperatorName(rawName);
    const unique = [...new Set(bonds.filter(Boolean))];
    const profile: OperatorBondProfile = {
      bonds: unique,
      coreBonds: unique.filter(b => CORE_COVENANT_SET.has(b)),
      secondaryBonds: unique.filter(b => !CORE_COVENANT_SET.has(b)),
      isHidden: isHidden || Boolean(clean && HIDDEN_PACT_OPERATOR_NAMES.has(clean)),
    };
    if (rawName) map.set(rawName, profile);
    if (clean) map.set(clean, profile);
  };
  for (const op of PACT_OPERATORS) register(op.name, op.bonds, Boolean(op.isHidden));
  for (const [name, , , covenant] of ASSIST_OPERATORS) {
    const clean = normalizeBanOperatorName(name);
    const existing = map.get(name) ?? map.get(clean);
    register(name, [...(existing?.bonds ?? []), covenant], existing?.isHidden ?? false);
  }
  for (const [legacyName, legacyBonds] of Object.entries(LEGACY_OPERATOR_BONDS)) {
    const clean = normalizeBanOperatorName(legacyName);
    if (!map.has(legacyName) && !map.has(clean)) {
      register(legacyName, legacyBonds, false);
    }
  }
  return map;
})();

const CORE_COVENANT_VISIBLE_OPS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const core of ALL_CORE_COVENANT_NAMES) map.set(core, []);
  for (const op of VISIBLE_BAN_OPERATORS) {
    for (const core of op.coreBonds) {
      map.get(core)?.push(normalizeBanOperatorName(op.name));
    }
  }
  return map;
})();

const SHOP_OPS_BY_COVENANT: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const cov of ALL_KNOWN_COVENANTS) map.set(cov, []);
  for (const op of VISIBLE_BAN_OPERATORS) {
    const clean = normalizeBanOperatorName(op.name);
    for (const bond of op.bonds) {
      let arr = map.get(bond);
      if (!arr) {
        arr = [];
        map.set(bond, arr);
      }
      arr.push(clean);
    }
  }
  return map;
})();

const ASSIST_OPS_BY_COVENANT: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const [name, , , covenant] of ASSIST_OPERATORS) {
    const clean = normalizeBanOperatorName(name);
    if (!clean || !covenant) continue;
    let arr = map.get(covenant);
    if (!arr) {
      arr = [];
      map.set(covenant, arr);
    }
    arr.push(clean);
  }
  return map;
})();

export interface ClassifiedBannedOperators {
  all: string[];
  independent: string[];
  implied: string[];
  impliedByCovenant: Record<string, string[]>;
}

/**
 * Classifies banned operators into:
 * - `independent`: pure-secondary operators (no core covenant), multi-core operators,
 *   or operators whose core covenant is NOT currently in `bannedCovenants` (high signal).
 * - `implied`: single-core operators whose sole core covenant IS already in `bannedCovenants`.
 */
export function classifyBannedOperators(
  bannedOperators: readonly string[],
  bannedCovenants: readonly string[],
): ClassifiedBannedOperators {
  const bannedCovSet = new Set(bannedCovenants);
  const independent: string[] = [];
  const implied: string[] = [];
  const impliedByCovenant: Record<string, string[]> = {};
  const seen = new Set<string>();

  for (const raw of bannedOperators) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const key = normalizeBanOperatorName(trimmed) || trimmed;
    if (seen.has(key)) continue;
    seen.add(key);

    const profile = OPERATOR_BOND_PROFILE_BY_NAME.get(trimmed) ?? OPERATOR_BOND_PROFILE_BY_NAME.get(key);
    if (profile && profile.coreBonds.length === 1 && bannedCovSet.has(profile.coreBonds[0])) {
      const core = profile.coreBonds[0];
      implied.push(trimmed);
      if (!impliedByCovenant[core]) impliedByCovenant[core] = [];
      impliedByCovenant[core].push(trimmed);
    } else {
      independent.push(trimmed);
    }
  }

  return {
    all: [...independent, ...implied],
    independent,
    implied,
    impliedByCovenant,
  };
}

function getOperatorBondProfile(opName: string): OperatorBondProfile | undefined {
  return OPERATOR_BOND_PROFILE_BY_NAME.get(opName)
    ?? OPERATOR_BOND_PROFILE_BY_NAME.get(normalizeBanOperatorName(opName));
}

function isOpBannedInSet(opName: string, bannedOpSet: ReadonlySet<string>): boolean {
  if (bannedOpSet.has(opName)) return true;
  const clean = normalizeBanOperatorName(opName);
  return Boolean(clean && bannedOpSet.has(clean));
}

function isOpImpliedByPenalizedCore(
  opName: string,
  bannedCovSet: ReadonlySet<string>,
  penalizedHardCoreSet: ReadonlySet<string>,
): boolean {
  const profile = getOperatorBondProfile(opName);
  if (!profile || profile.coreBonds.length === 0) return false;
  const allCoresBanned = profile.coreBonds.every(c => bannedCovSet.has(c) || penalizedHardCoreSet.has(c));
  if (!allCoresBanned) return false;
  return profile.coreBonds.some(c => penalizedHardCoreSet.has(c));
}

/**
 * Unified match availability check using the exact Stronghold Protocol ban semantics:
 * 1) Explicitly banned in `bannedOpNormSet` (normalized name).
 * 2) Strategy-passive hidden units (`isHidden: true`, e.g. “暴躁铁皮”, 盟约·辅助干员) are never in the shop pool
 *    and cannot be derived dead from `bannedCovSet`.
 * 3) Multi-core / core-bond operators: unavailable iff ALL core bonds are in `bannedCovSet` (`.every()`).
 * 4) Pure-secondary operators (`coreBonds.length === 0`): unavailable iff ALL secondary bonds are in `bannedCovSet` (`.every()`).
 */
export function isOperatorUnavailableInMatch(
  opName: string,
  bannedCovSet: ReadonlySet<string>,
  bannedOpNormSet: ReadonlySet<string>,
): boolean {
  const clean = normalizeBanOperatorName(opName);
  if ((clean && bannedOpNormSet.has(clean)) || (opName && bannedOpNormSet.has(opName))) {
    return true;
  }
  const profile = getOperatorBondProfile(opName);
  if (!profile || profile.isHidden || profile.bonds.length === 0) return false;
  if (profile.coreBonds.length > 0) {
    return profile.coreBonds.every(b => bannedCovSet.has(b));
  }
  return profile.secondaryBonds.length > 0 && profile.secondaryBonds.every(b => bannedCovSet.has(b));
}

function getCriticalOperatorBanImpact(
  opName: string,
  bannedCovSet: ReadonlySet<string>,
  bannedOpSet: ReadonlySet<string>,
  penalizedHardCoreSet: ReadonlySet<string>,
  penalizedSubSet: ReadonlySet<string>,
  checkPureSecondaryCovenants: boolean
): { unavailable: boolean; deduct: number; reason?: string } {
  const profile = getOperatorBondProfile(opName);
  const coreBonds = profile?.coreBonds ?? [];
  const secondaryBonds = profile?.secondaryBonds ?? [];

  if (isOpBannedInSet(opName, bannedOpSet)) {
    if (isOpImpliedByPenalizedCore(opName, bannedCovSet, penalizedHardCoreSet)) {
      return { unavailable: true, deduct: 0 };
    }
    const overlapPenalizedSub = coreBonds.length === 0 && secondaryBonds.some(b => penalizedSubSet.has(b));
    return {
      unavailable: true,
      deduct: overlapPenalizedSub ? 35 : 55,
      reason: `绝对核心【${opName}】被禁`,
    };
  }

  if (!profile || profile.isHidden || profile.bonds.length === 0) return { unavailable: false, deduct: 0 };

  if (coreBonds.length > 0) {
    // Multi-core `.every()` rule: only unavailable when ALL owning core covenants are banned.
    if (coreBonds.every(b => bannedCovSet.has(b))) {
      const alreadyCounted = coreBonds.some(b => penalizedHardCoreSet.has(b));
      return {
        unavailable: true,
        deduct: alreadyCounted ? 0 : 55,
        reason: alreadyCounted ? undefined : `绝对核心【${opName}】所属核心盟约【${coreBonds.join('/')}】被禁`,
      };
    }
    return { unavailable: false, deduct: 0 };
  }

  if (!checkPureSecondaryCovenants) return { unavailable: false, deduct: 0 };
  if (secondaryBonds.length > 0 && secondaryBonds.every(b => bannedCovSet.has(b))) {
    const overlapPenalizedSub = secondaryBonds.some(b => penalizedSubSet.has(b));
    return {
      unavailable: true,
      deduct: overlapPenalizedSub ? 35 : 55,
      reason: `绝对核心【${opName}】所属盟约【${secondaryBonds.join('/')}】被禁`,
    };
  }
  return { unavailable: false, deduct: 0 };
}

interface ParsedCompCovenant {
  name: string;
  count: number;
  isExplicitRequired: boolean;
  isExplicitOptional: boolean;
}

function parseCompCovenantEntries(covenants: readonly string[]): ParsedCompCovenant[] {
  const byName = new Map<string, ParsedCompCovenant>();
  const upsert = (entry: ParsedCompCovenant) => {
    const prev = byName.get(entry.name);
    if (!prev) {
      byName.set(entry.name, entry);
      return;
    }
    prev.count = Math.max(prev.count, entry.count);
    prev.isExplicitRequired = prev.isExplicitRequired || entry.isExplicitRequired;
    prev.isExplicitOptional = prev.isExplicitOptional && entry.isExplicitOptional;
  };

  for (const rawLabel of covenants) {
    const label = rawLabel.trim();
    if (!label) continue;
    const exact = /^(\d+)(.+?)(?:（(刚需|按需)）)?$/.exec(label);
    if (exact && ALL_KNOWN_COVENANT_SET.has(exact[2])) {
      upsert({
        name: exact[2],
        count: Number(exact[1]),
        isExplicitRequired: exact[3] === '刚需',
        isExplicitOptional: exact[3] === '按需',
      });
      continue;
    }
    const leadingCount = /^(\d+)/.exec(label);
    const count = leadingCount ? Number(leadingCount[1]) : 0;
    const isExplicitRequired = /刚需|\(核心\)|（核心）/.test(label);
    const isExplicitOptional = /按需|可选|过渡|可调整|分支|按来牌|优先|保命|经济|来源/.test(label);
    let remaining = label;
    for (const covName of ALL_KNOWN_COVENANTS) {
      if (remaining.includes(covName)) {
        upsert({ name: covName, count, isExplicitRequired, isExplicitOptional });
        remaining = remaining.split(covName).join(' ');
      }
    }
    if (!byName.has('协防干员') && remaining.includes('协防')) {
      upsert({ name: '协防干员', count, isExplicitRequired, isExplicitOptional });
    }
  }
  return [...byName.values()];
}

function titleRequiresSecondaryCovenant(title: string, cov: string): boolean {
  if (!title || !cov) return false;
  const tokens = cov === '协防干员'
    ? ['协防干员', '协防']
    : cov === '投资人'
      ? ['投资人', '投资']
      : [cov];
  for (const token of tokens) {
    let searchFrom = 0;
    let idx = title.indexOf(token, searchFrom);
    while (idx !== -1) {
      const before = title.slice(Math.max(0, idx - 18), idx);
      const after = title.slice(idx + token.length, idx + token.length + 18);
      if (!TITLE_NEG_PREFIX_RE.test(before) && !TITLE_NEG_SUFFIX_RE.test(after)) {
        return true;
      }
      searchFrom = idx + token.length;
      idx = title.indexOf(token, searchFrom);
    }
  }
  return false;
}

interface OperatorTerminalEquipInfo {
  hasShapeshifter: boolean;
  boundEquips: Array<{ equipName: string; giveBond: string }>;
  equipCount: number;
}

function extractTerminalOperatorEquips(
  phaseName: string,
  op: { name: string; note?: string },
  equipmentTips: readonly string[],
  useLegacyNotes: boolean,
): OperatorTerminalEquipInfo {
  const explicitEquips: string[] = [];
  const rawPrefix = `${phaseName} · ${op.name}：`;
  const normName = normalizeBanOperatorName(op.name);
  const normPrefix = `${phaseName} · ${normName}：`;
  for (const tip of equipmentTips) {
    let tail = '';
    if (tip.startsWith(rawPrefix)) tail = tip.slice(rawPrefix.length);
    else if (normName && tip.startsWith(normPrefix)) tail = tip.slice(normPrefix.length);
    if (!tail) continue;
    for (const part of tail.split(/[、,，+＋]/)) {
      const cleaned = part.trim();
      if (cleaned) explicitEquips.push(cleaned);
    }
  }

  const note = op.note ?? '';
  const allowNoteFallback = useLegacyNotes && explicitEquips.length === 0;
  const hasShapeshifter =
    explicitEquips.includes(SHAPESHIFTER_NAME)
    || (allowNoteFallback && /(?<!无|不带|没有|没|缺)(?:变形)?同构体/.test(note));

  const boundMap = new Map<string, string>();
  for (const eq of explicitEquips) {
    const bond = BOUND_EQUIP_TO_COVENANT.get(eq);
    if (bond && !boundMap.has(eq)) boundMap.set(eq, bond);
  }

  if (allowNoteFallback && note) {
    let noteCursor = note;
    for (const equipName of BOUND_EQUIP_NAMES_DESC) {
      const idx = noteCursor.indexOf(equipName);
      if (idx === -1) continue;
      const before = noteCursor.slice(Math.max(0, idx - 2), idx);
      if (!/(?:无|不带|没有|没|缺)$/.test(before)) {
        const bond = BOUND_EQUIP_TO_COVENANT.get(equipName);
        if (bond && !boundMap.has(equipName)) boundMap.set(equipName, bond);
      }
      noteCursor = noteCursor.split(equipName).join(' '.repeat(equipName.length));
    }
  }

  let equipCount = explicitEquips.length;
  if (equipCount === 0 && note) {
    let scanText = note;
    let found = 0;
    for (const weaponName of ALL_WEAPON_NAMES_DESC) {
      const idx = scanText.indexOf(weaponName);
      if (idx === -1) continue;
      const before = scanText.slice(Math.max(0, idx - 2), idx);
      if (!/(?:无|不带|没有|没|缺)$/.test(before)) found++;
      scanText = scanText.split(weaponName).join(' '.repeat(weaponName.length));
    }
    equipCount = found;
  }

  return {
    hasShapeshifter,
    boundEquips: [...boundMap.entries()].map(([equipName, giveBond]) => ({ equipName, giveBond })),
    equipCount,
  };
}

function resolveEffectiveTerminalPhase(
  comp: MetaCompGuide,
  usePreset: boolean,
  legacy: boolean,
): CompPhase | undefined {
  if (!comp.phases.length) return undefined;
  if (!usePreset) {
    return legacy ? [...comp.phases].reverse().find(p => p.fieldOperators.length > 0) : comp.phases.at(-1);
  }
  const r15PhaseName = getRecommendedPaceForRound(comp, 15).activePhaseName;
  return comp.phases.find(p => p.phaseName === r15PhaseName)
    ?? [...comp.phases].reverse().find(p => p.fieldOperators.length > 0)
    ?? comp.phases.at(-1);
}

function terminalShopLevel(shopTier: string): number | undefined {
  const match = /^([1-6一二三四五六])本$/.exec(shopTier);
  if (!match) return undefined;
  return Number(match[1]) || '一二三四五六'.indexOf(match[1]) + 1;
}

/** 沿用商店池顺序。只说明同盟约仍有牌，不推断技能、强度或可同时替换。 */
function survivingAlternatives(
  name: string, level: number, occupied: ReadonlySet<string>,
  bannedCovenants: ReadonlySet<string>, bannedOperators: ReadonlySet<string>,
): string[] {
  const profile = getOperatorBondProfile(name);
  if (!profile || profile.isHidden) return [];
  const bonds = profile.bonds.filter(bond => !bannedCovenants.has(bond));
  return VISIBLE_BAN_OPERATORS.filter(op =>
    op.tier > 0 && op.tier <= level + 1
    && op.bonds.some(bond => bonds.includes(bond))
    && !occupied.has(normalizeBanOperatorName(op.name))
    && !isOperatorUnavailableInMatch(op.name, bannedCovenants, bannedOperators),
  ).map(op => op.name);
}

/**
 * Converts Arknights operator facing arrows into Three.js / 2D rotation radians.
 * +X is Right ('→'), -X is Left ('←'), +Z is Down ('↓'), -Z is Up ('↑').
 */
export function directionToRadians(dir: DirectionType): {
  primaryYaw: number;
  secondaryYaw: number | null;
} {
  switch (dir) {
    case '→':
      return { primaryYaw: 0, secondaryYaw: null };
    case '↓':
      return { primaryYaw: -Math.PI / 2, secondaryYaw: null };
    case '↑':
      return { primaryYaw: Math.PI / 2, secondaryYaw: null };
    case '←':
      return { primaryYaw: Math.PI, secondaryYaw: null };
    case '→↓':
      return { primaryYaw: 0, secondaryYaw: -Math.PI / 2 };
  }
}

export function isInsideBossDangerZone(
  x: number,
  z: number,
  zone?: { minX: number; maxX: number; minZ: number; maxZ: number }
): boolean {
  if (!zone) return false;
  return x >= zone.minX && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ;
}

export interface StageRiskSummary {
  totalOperators: number;
  dpsCount: number;
  defenderCount: number;
  medicCount: number;
  exposedInBossZoneCount: number;
  frontlineEdgeCount: number;
}

export function getStageRiskSummary(layout: StageLayout): StageRiskSummary {
  let dpsCount = 0;
  let defenderCount = 0;
  let medicCount = 0;
  let exposedInBossZoneCount = 0;
  let frontlineEdgeCount = 0;

  for (const p of layout.placements) {
    if (p.role === '输出') dpsCount++;
    else if (p.role === '重装') defenderCount++;
    else if (p.role === '奶') medicCount++;

    if (isInsideBossDangerZone(p.x, p.z, layout.bossDangerZone)) {
      exposedInBossZoneCount++;
    }
    if (
      layout.bossDangerZone &&
      Math.abs(p.x - layout.bossDangerZone.minX) <= 1 &&
      p.z >= layout.bossDangerZone.minZ - 1 &&
      p.z <= layout.bossDangerZone.maxZ + 1
    ) {
      frontlineEdgeCount++;
    }
  }

  return {
    totalOperators: layout.placements.length,
    dpsCount,
    defenderCount,
    medicCount,
    exposedInBossZoneCount,
    frontlineEdgeCount,
  };
}

export function getRecommendedPaceForRound(
  comp: MetaCompGuide,
  currentRound: number
): {
  recommendedTier: number;
  currentAction: string;
  activePhaseName: string;
} {
  const clampedRound = Math.max(1, Math.min(15, currentRound));
  let matchedPace = comp.roundPace[0];

  for (const step of comp.roundPace) {
    if (clampedRound >= step.round) {
      matchedPace = step;
    }
  }

  const activePhase =
    comp.phases.find((phase) => {
      const range = phase.rounds.match(/^(\d+)\s*[~～-]\s*(\d+)回合/);
      return range && clampedRound >= Number(range[1]) &&
        (clampedRound <= Number(range[2]) || phase.rounds.includes('及之后'));
    }) ??
    // 未给明确回合的成型阶段由玩家选择，不按固定 R10 推入。
    [...comp.phases].reverse().find(phase => {
      const start = phase.rounds.match(/^(\d+)\s*[~～-]/);
      return start && clampedRound >= Number(start[1]);
    }) ?? comp.phases[0];

  return {
    recommendedTier: matchedPace ? matchedPace.tier : 1,
    currentAction: matchedPace ? matchedPace.action : '',
    activePhaseName: activePhase ? activePhase.phaseName : '',
  };
}

// Explicit mapping of each MetaCompGuide ID to its recommended priority CovenantGuide IDs (both Core and Sub)
const COMP_PRIORITY_COVENANT_MAP: Record<string, string[]> = {
  'kjerag-mechanist-greyy': ['kjerag', 'sub-dexterous', 'sub-bastion', 'sub-convergence'],
  [AEGIR_PITH_ID]: ['aegir', 'sub-harmony', 'sub-dexterous', 'sub-assault'],
  [AEGIR_HUNTERS_ID]: ['aegir', 'sub-dexterous', 'sub-assault'],
  'yan-slow-six-convergence': ['yan', 'sub-convergence', 'sub-dexterous', 'sub-miracle'],
  'yan-bison-shop-four': ['yan', 'sub-bastion', 'sub-dexterous', 'sub-convergence'],
  'suzuran-low-tier-acquisition': ['sub-precision', 'sub-bastion', 'sub-dexterous', 'kjerag'],
  'chiave-leithanien-refresh': ['leithanien', 'sub-precision', 'sub-arcane', 'sub-dexterous', 'sub-convergence', 'sub-miracle'],
  'iberia-low-tier-multibone': ['iberia', 'sub-precision', 'sub-dexterous', 'sub-convergence', 'sub-bastion'],
  'iberia-bastion-three-tier': ['iberia', 'sub-bastion', 'sub-convergence', 'sub-assist', 'sub-swift'],
  'kjerag-snowhunter-precision-swift': ['kjerag', 'sub-precision', 'sub-swift', 'sub-bastion', 'sub-convergence'],
  'iberia-chen-swift-survival': ['iberia', 'sub-precision', 'sub-swift', 'sub-convergence', 'sub-bastion'],
  'ursus-arcane-talulah': ['ursus', 'sub-arcane', 'sub-convergence', 'sub-precision'],
  'sargon-precision-arcane-three': ['sargon', 'sub-precision', 'sub-arcane', 'sub-dexterous', 'sub-convergence'],
  'siracusa-precision-six': ['siracusa', 'sub-precision', 'sub-foresight'],
  'siracusa-bastion-roberta': ['siracusa', 'sub-bastion', 'sub-assist'],
  'yan-double-chen-low-tier': ['yan', 'sub-dexterous', 'sub-convergence', 'sub-bastion'],
  'eunectes-two-tier-scopes': ['sub-dexterous', 'sub-miracle', 'sub-precision', 'sub-convergence', 'sub-defense-support', 'sub-unyielding'],
  'yan-suzuran-honeysuckle-economy': ['yan', 'siracusa', 'sub-investor', 'sub-precision', 'sub-bastion', 'sub-foresight', 'sub-miracle'],
  'kazimierz-gavial-blemishine': ['kazimierz', 'sub-unyielding', 'sub-assault'],
  'faith-mixer-fast-four': ['leithanien', 'sub-precision', 'sub-arcane', 'sub-convergence'],
  'kjerag-gnosis-warfarin-swift': ['kjerag', 'sub-swift', 'sub-convergence', 'sub-dexterous'],
  'iberia-precision-thorns': ['iberia', 'sub-precision', 'sub-convergence', 'sub-dexterous', 'sub-arcane'],
  'iberia-bluepoison-six': ['iberia', 'sub-precision', 'sub-dexterous', 'sub-convergence'],
  'ursus-gravel-machine': ['kazimierz', 'ursus', 'sub-unyielding', 'sub-defense-support', 'sub-miracle'],
  'fuzou-tier1-leithanien': ['leithanien', 'siracusa', 'sub-precision', 'sub-arcane', 'sub-convergence', 'sub-miracle', 'sub-foresight'],
  'eunectes-precision-arcane-big-ugly': ['leithanien', 'sub-precision', 'sub-dexterous', 'sub-arcane', 'sub-convergence', 'sub-miracle', 'sub-foresight', 'sub-defense-support'],
  'leithanien-shapeshifter-standard': ['leithanien', 'sub-precision', 'sub-dexterous', 'sub-arcane', 'sub-convergence', 'sub-miracle', 'sub-foresight'],
  'harmony-yan-victoria-chen': ['yan', 'victoria', 'sub-harmony', 'sub-dexterous', 'sub-bastion', 'sub-convergence', 'sub-precision'],
  'yan-bastion-chen-wang': ['yan', 'sub-convergence', 'sub-dexterous', 'sub-bastion', 'sub-investor'],
  'victoria-bastion-jessica': ['victoria', 'yan', 'sub-bastion', 'sub-dexterous', 'sub-arcane', 'sub-foresight'],
  'kazimierz-fartooth-6': ['kazimierz', 'sub-unyielding', 'sub-precision', 'sub-swift'],
  'kjerag-permafrost-3': ['kjerag', 'sub-dexterous', 'sub-precision', 'sub-swift', 'sub-foresight'],
  'minor-pact-dynasty-logos': ['leithanien', 'kjerag', 'sargon', 'sub-precision', 'sub-dexterous', 'sub-arcane', 'sub-foresight'],
  'sargon-pozy-pepe-swift': ['sargon', 'leithanien', 'sub-swift', 'sub-investor', 'sub-precision'],
  'jessica-precision-arcane-foresight': ['leithanien', 'sargon', 'ursus', 'sub-precision', 'sub-arcane', 'sub-foresight', 'sub-convergence'],
};

/**
 * Determines if a CovenantGuide is a recommended priority covenant for the selected MetaCompGuide.
 */
export function isCovenantRecommendedForComp(
  cov: CovenantGuide,
  comp: MetaCompGuide
): boolean {
  const mapped = COMP_PRIORITY_COVENANT_MAP[comp.id];
  if (mapped && mapped.includes(cov.id)) {
    return true;
  }
  const shortFaction = cov.name.split(' ')[0].replace('盟约', '').trim();
  return comp.covenants.some((c) => c.includes(shortFaction));
}

export interface CovenantFilterOptions {
  onlyCurrentCompPriority: boolean;
  activeComp: MetaCompGuide;
  onlyFavorites: boolean;
  favoriteIds: string[];
}

/**
 * Filters covenants according to:
 * 1) whether the user enabled "仅显示当前所选【阵容一图流】推荐优先级盟约"
 * 2) whether the user enabled "仅看已收藏盟约"
 */
export function filterCovenantGuides(
  covenants: CovenantGuide[],
  options: CovenantFilterOptions
): CovenantGuide[] {
  return covenants.filter((cov) => {
    if (
      options.onlyCurrentCompPriority &&
      !isCovenantRecommendedForComp(cov, options.activeComp)
    ) {
      return false;
    }
    if (options.onlyFavorites && !options.favoriteIds.includes(cov.id)) {
      return false;
    }
    return true;
  });
}

/**
 * Extracts concise visual tags from an operator's raw effect string so the UI
 * can show scannable graphic badges instead of walls of small text.
 */
export function extractConciseEffectBadges(effect: string): {
  triggerBadge: string;
  valueBadge: string;
  shortDesc: string;
} {
  let triggerBadge = '被动强化';
  const trigMatch = effect.match(/<([^>]+)>/);
  if (trigMatch) {
    triggerBadge = trigMatch[1]
      .replace('休整期结束时', '休整结束')
      .replace('进入休整期时', '进休整期')
      .replace('战斗开始时', '开战时')
      .replace('战斗结束时', '战斗结束');
  } else if (effect.includes('部署')) {
    triggerBadge = '部署触发';
  } else if (effect.includes('击倒')) {
    triggerBadge = '击倒触发';
  } else if (effect.includes('冻结') || effect.includes('寒冷')) {
    triggerBadge = '寒冷/冻结';
  }

  let valueBadge = '核心特效';
  const plusMatch = effect.match(/(\+\d+(?:\/\d+)?(?:%|层|秒|点)?)/);
  const minusMatch = effect.match(/(-\d+(?:\/\d+)?(?:%|秒)?)/);
  const multMatch = effect.match(/([12]倍\/[24]倍|1倍\/2倍|2倍)/);

  if (plusMatch) {
    valueBadge = plusMatch[1].includes('层') || plusMatch[1].includes('%') || plusMatch[1].includes('秒')
      ? `叠层 ${plusMatch[1]}`
      : `${plusMatch[1]}层`;
  } else if (minusMatch) {
    valueBadge = `再部署 ${minusMatch[1]}`;
  } else if (multMatch) {
    valueBadge = `售价 ${multMatch[1]}`;
  } else if (effect.includes('转化')) {
    valueBadge = '转永久层';
  } else if (effect.includes('免费刷新')) {
    valueBadge = '免费刷新';
  } else if (effect.includes('不融冰')) {
    valueBadge = '产不融冰';
  } else if (effect.includes('重锤')) {
    valueBadge = '产维式重锤';
  }

  const shortDesc = effect
    .replace(/<[^>]+>/g, '')
    .replace(/【叠层核心】|【前期叠层核心】|【中后期叠层核心】|【中期核心】|【四本真神】|【永冻核心】|【本家站场输出】|【本家输出终端】|【后期输出核心】|【叠层\+输出终端】/g, '')
    .replace(/（每(?:回合|场)至多[^）]+）/g, '')
    .trim();

  return {
    triggerBadge,
    valueBadge,
    shortDesc: shortDesc.length > 36 ? shortDesc.slice(0, 35) + '…' : shortDesc,
  };
}

// ---------------------------------------------------------------------------
// BAN / PICK AUTOMATIC OPTIMAL COMP MATCHING ENGINE
// ---------------------------------------------------------------------------
export interface BanPickState {
  bannedCovenants: string[];
  bannedOperators: string[];
  /** 仅本局完整禁选包可确认，不能从名单长度或 OCR 进度推断。 */
  confirmed?: boolean;
}

export interface CompBanEvaluation {
  comp: MetaCompGuide;
  score: number; // 0 to 100
  status: 'optimal' | 'viable' | 'blocked';
  statusLabel: string;
  blockedReasons: string[];
  safeHighlights: string[];
  pivotAdvice: string;
  /** 仅在传入本局持有信息时返回：被原型补位的终盘核心干员。 */
  unownedCoreOperators?: UnownedCoreReplacement[];
}

export interface UnownedCoreReplacement {
  name: string;
  substituteName: string;
}

export interface CompOwnershipContext {
  /** 本局检测到的原型替补关系。仅用于判断核心干员是否拥有，不写入禁用名单。 */
  unownedOperators?: readonly UnownedCoreReplacement[];
}

/**
 * Exact preset from User Image 3 (/assets/aistudio/e540b6bc8f2cdd41866ef02d4a9d7c33_263d6fd8.png):
 * Banned Core Covenants: 谢拉格, 卡西米尔, 乌萨斯, 伊比利亚, 莱塔尼亚
 * Banned Sub-Covenants: 精准, 助力, 突袭, 聚合, 奥术
 */
export const IMAGE3_DEFAULT_BAN_STATE: BanPickState = {
  bannedCovenants: [
    '谢拉格',
    '卡西米尔',
    '乌萨斯',
    '伊比利亚',
    '莱塔尼亚',
    '精准',
    '助力',
    '突袭',
    '聚合',
    '奥术',
  ],
  bannedOperators: [],
};

interface CompBanRuleProfile {
  hardRequiredCovenants: string[]; // 主阵营被禁 -55，关键附加盟约受限 -25
  softSupportCovenants: string[]; // 辅助盟约受限 -10，可调整组件
  criticalOperators: string[]; // 核心干员被禁 -55
  importantOperators: string[]; // 重要干员被禁 -19
  pivotTipWhenSoftBanned: string;
  setupCheck?: string; // 仅凭 Ban 不能确认的科研或来牌条件
}

const COMP_BAN_PROFILES: Record<string, CompBanRuleProfile> = {
  'kjerag-reprise-fast-four': {
    hardRequiredCovenants: ['谢拉格', '精准'], softSupportCovenants: ['聚合'],
    criticalOperators: [], importantOperators: ['雪猎', '空弦', '纯烬艾雅法拉'],
    pivotTipWhenSoftBanned: '用复奏在四本碰五阶；无谢转就不强走逻各斯，有有效迅捷与双镜再选雪猎。缺聚合优先补有效治疗。',
  },
  'kjerag-suzuran-snowhunter': {
    hardRequiredCovenants: ['谢拉格', '精准', '迅捷'], softSupportCovenants: ['坚守'],
    criticalOperators: ['雪猎', '承曦格雷伊'], importantOperators: ['耶拉', '青枳'],
    pivotTipWhenSoftBanned: '需要铃兰指令和二本核心对子。缺迅捷先稳场，不沿用双镜的关底预期；牌不顺转铃兰供冰或复奏速四。',
  },
  'yan-bison-victoria-research': {
    hardRequiredCovenants: ['炎', '维多利亚'], softSupportCovenants: ['坚守', '聚合', '灵巧'],
    criticalOperators: ['风絮', '涤火杰西卡', '赤刃明霄陈'], importantOperators: ['仇白', '余'],
    setupCheck: '科研：先守住四本炎，火陈与维转到手再合流',
    pivotTipWhenSoftBanned: '缺火陈、维转或装备用四本整店炎；别在中期同时硬凑三炎和三维。',
  },
  'sargon-victoria-mechanist': {
    hardRequiredCovenants: ['萨尔贡', '维多利亚'], softSupportCovenants: ['坚守', '聚合'],
    criticalOperators: ['异客', '涤火杰西卡'], importantOperators: [],
    setupCheck: '科研：四本确认异客装备循环与涤火杰西卡',
    pivotTipWhenSoftBanned: '精奥受限可以试。异客迟到先用免费换装找战力；缺输出时不靠堆坚守解决漏怪。',
  },
  'papyrus-pairs-pivot': {
    hardRequiredCovenants: [], softSupportCovenants: ['精准'],
    criticalOperators: [], importantOperators: [],
    setupCheck: '转线：四本开牌后再选莱塔尼亚或萨尔贡',
    pivotTipWhenSoftBanned: '按实际开到的五阶和道中生存转线；两家都不合适就保现有强阵，不能假定开出核心。',
  },
  'kjerag-mechanist-greyy': {
    hardRequiredCovenants: ['谢拉格', '灵巧'], softSupportCovenants: ['坚守', '聚合'],
    criticalOperators: ['承曦格雷伊'], importantOperators: ['耶拉', '初雪'],
    pivotTipWhenSoftBanned: '先选机械师策略，再确认格雷伊、手套和冰的来源。缺耶拉须实际拿到不融冰；灵巧受限或控场覆盖不够时，少追叠层，先补对空和输出。',
  },
  [AEGIR_PITH_ID]: {
    hardRequiredCovenants: ['阿戈尔'], softSupportCovenants: ['调和'],
    criticalOperators: ['克莱门莎'], importantOperators: ['安哲拉'],
    pivotTipWhenSoftBanned: 'Pith 先核对调和能否开出，再补阿戈尔人数。缺灵巧看有效突袭或装备；克莱门莎没来就保当前输出。',
  },
  [AEGIR_HUNTERS_ID]: {
    hardRequiredCovenants: ['阿戈尔'], softSupportCovenants: [],
    criticalOperators: ['克莱门莎'], importantOperators: ['安哲拉'],
    pivotTipWhenSoftBanned: '需选歌蕾蒂娅策略。精奥受限可走水月灵巧；克莱门莎没到先保当前输出，不为凑六阿戈尔提前拆阵。',
  },
  'yan-bison-shop-four': {
    hardRequiredCovenants: ['炎', '坚守', '灵巧', '聚合'], softSupportCovenants: ['投资人'],
    criticalOperators: ['风絮', '仇白', '华法琳'], importantOperators: ['余', '塞雷娅'],
    pivotTipWhenSoftBanned: '精奥受限可走；先确认炎、坚守、聚合和灵巧。拜松只买有收益的整店，缺四本核心就留过渡阵，塞雷娅到手再换位。',
  },
  'suzuran-low-tier-acquisition': {
    hardRequiredCovenants: ['精准', '坚守', '灵巧'], softSupportCovenants: ['谢拉格'],
    criticalOperators: ['承曦格雷伊', '雪猎'], importantOperators: ['耶拉', '云迹', '空弦'],
    pivotTipWhenSoftBanned: '需要铃兰指令；缺格雷伊或雪猎换路线，耶拉不可用则失去供冰分支。三本关键牌迟到不要死卡二本；迅捷不是前提。',
  },
  'chiave-leithanien-refresh': {
    hardRequiredCovenants: ['莱塔尼亚', '精准', '奥术'], softSupportCovenants: ['灵巧', '聚合', '奇迹'],
    criticalOperators: ['复奏'], importantOperators: ['云迹', '黑键', '纯烬艾雅法拉'],
    pivotTipWhenSoftBanned: '先核对禁叙保莱且复奏存活的特殊卡池；未满足时不能宣称被动必出复奏，改按现有牌走普通精奥莱。',
  },
  'iberia-low-tier-multibone': {
    hardRequiredCovenants: ['伊比利亚', '精准', '灵巧'], softSupportCovenants: ['聚合', '坚守'],
    criticalOperators: ['旅骨', '蓝毒', '空弦'], importantOperators: ['云迹', '承曦格雷伊', '海沫', '流明'],
    pivotTipWhenSoftBanned: '低本精锐与转职不到位先保三伊生存；灵巧受限核对实际存活卡，无法启动时换原有精准聚合或坚守兜底。',
  },
  'iberia-bastion-three-tier': {
    hardRequiredCovenants: ['伊比利亚'], softSupportCovenants: ['坚守', '聚合', '助力', '迅捷'],
    criticalOperators: ['旅骨', '蓝毒'], importantOperators: ['海沫', '流明', '温蒂'],
    pivotTipWhenSoftBanned: '精准受限仍可走坚守聚合，先核对蓝毒、旅骨。两名低阶伊已精锐仍缺四阶治疗或控制时及时升四，不等固定回合。',
  },
  'kjerag-snowhunter-precision-swift': {
    hardRequiredCovenants: ['谢拉格', '精准', '迅捷'], softSupportCovenants: ['坚守', '聚合'],
    criticalOperators: ['雪猎'], importantOperators: ['灵知', '空弦', '青枳'],
    pivotTipWhenSoftBanned: '雪猎被禁不能沿用本终端；精迅受限须核对实际叠层手，多个高阶来源缺失时先精准坚守过渡或换线，不以青枳保证迅捷层数。',
  },
  'iberia-chen-swift-survival': {
    hardRequiredCovenants: ['伊比利亚', '迅捷'], softSupportCovenants: ['精准', '聚合', '坚守'],
    criticalOperators: ['旅骨', '霍尔海雅'], importantOperators: ['流明', '温蒂', '青枳'],
    pivotTipWhenSoftBanned: '这是陈策略与迅捷转职条件分支；没有策略或转职时保原生存底座，或换蓝毒精准路线，不照抄二精准取舍。',
  },
  'ursus-arcane-talulah': {
    hardRequiredCovenants: ['乌萨斯', '奥术'], softSupportCovenants: ['聚合', '精准'],
    criticalOperators: [], importantOperators: ['塔露拉', '怒潮凛冬'],
    pivotTipWhenSoftBanned: '塔露拉没来先用怒潮凛冬等成熟输出，三奥术、前排和治疗要实际补齐；乌萨斯被禁时换其他阵营。',
  },
  'sargon-precision-arcane-three': {
    hardRequiredCovenants: ['萨尔贡', '精准', '奥术'], softSupportCovenants: ['灵巧', '聚合'],
    criticalOperators: ['鸿雪', '佩佩'], importantOperators: ['异客', '霍尔海雅'],
    pivotTipWhenSoftBanned: '这张卡为三萨精奥；缺五阶核心或对空不足时保持成熟精奥并换阵营，迅捷变体参考另一张萨尔贡卡。',
  },
  'siracusa-precision-six': {
    hardRequiredCovenants: ['叙拉古', '精准'], softSupportCovenants: ['远见'],
    criticalOperators: ['空弦', '伺夜'], importantOperators: ['贝洛内', '忍冬'],
    pivotTipWhenSoftBanned: '叙拉古被禁时换路线；精准受限先核对存活组件与转职，三本不能直接购买四阶支援。',
  },
  'siracusa-bastion-roberta': {
    hardRequiredCovenants: ['叙拉古', '坚守'], softSupportCovenants: ['助力'],
    criticalOperators: ['罗比菈塔', '贝洛内'], importantOperators: ['塞雷娅', '荒芜拉普兰德'],
    pivotTipWhenSoftBanned: '仅在坚守底座与本家终端到位时考虑；缺六叙保三坚守，核心不齐优先现有维或炎路线。',
  },
  'yan-double-chen-low-tier': {
    hardRequiredCovenants: ['炎', '灵巧', '聚合'], softSupportCovenants: ['坚守', '迅捷'],
    criticalOperators: ['赤刃明霄陈', '仇白'], importantOperators: ['华法琳', '风絮', '余'],
    pivotTipWhenSoftBanned: '火陈通过策略取得，四本不能直接购买；缺第二名火陈保原有输出，聚合受限时核对替代生存。',
  },
  'yan-slow-six-convergence': {
    hardRequiredCovenants: ['炎', '灵巧', '聚合'], softSupportCovenants: ['奇迹'],
    criticalOperators: ['华法琳'], importantOperators: ['云迹', '仇白', '风絮', '佩佩', '黍'],
    pivotTipWhenSoftBanned: '华法琳不可用时换线；云迹未到先保战力，火陈按策略实际取得，不要求双火陈。六炎人数不足保三炎聚合。',
  },
  'eunectes-two-tier-scopes': {
    hardRequiredCovenants: ['灵巧', '奇迹'], softSupportCovenants: ['精准', '聚合', '协防干员', '不屈'],
    criticalOperators: ['暴躁铁皮', '云迹', '承曦格雷伊'], importantOperators: [],
    pivotTipWhenSoftBanned: '核对存活的奇迹与灵巧组件；缺云迹改看卡西不屈，缺承曦格雷伊改看转职大丑，不继续照抄双六镜。通讯器出现与给卡选项分开判断，不能保证按时刷出。',
  },
  'yan-suzuran-honeysuckle-economy': {
    hardRequiredCovenants: ['炎', '叙拉古', '投资人', '精准'], softSupportCovenants: ['坚守', '远见', '奇迹', '灵巧'],
    criticalOperators: ['忍冬'], importantOperators: ['余', '仇白', '可露希尔'],
    pivotTipWhenSoftBanned: '忍冬循环没启动就先正常构筑，不预支免费刷新；远见或奇迹受限可减少经济分支，炎或叙拉古被Ban时改选其他路线。',
  },
  'kazimierz-gavial-blemishine': {
    hardRequiredCovenants: ['卡西米尔', '不屈', '突袭'], softSupportCovenants: [],
    criticalOperators: ['砾', '瑕光', '玛恩纳'], importantOperators: ['风丸'],
    pivotTipWhenSoftBanned: '先确认砾、瑕光与玛恩纳。R5–10 先补阻挡、对空和清怪；百炼嘉维尔指令保砾或当前扛线位，别等转职才补战力。',
  },
  'faith-mixer-fast-four': {
    hardRequiredCovenants: ['莱塔尼亚', '精准', '奥术'], softSupportCovenants: ['聚合'],
    criticalOperators: [], importantOperators: ['霍尔海雅', '黑键'],
    pivotTipWhenSoftBanned: '莱塔尼亚被禁时放弃本卡主线，保留搅拌机经济打法，改看坚守维多利亚或萨尔贡路线；精准/奥术受限时先核对存活组件。技能收入依当轮血线，不能保证5回合上四本。',
  },
  'kjerag-gnosis-warfarin-swift': {
    hardRequiredCovenants: ['谢拉格', '迅捷'], softSupportCovenants: ['聚合', '灵巧'],
    criticalOperators: ['灵知', '华法琳'], importantOperators: ['圣聆初雪'],
    pivotTipWhenSoftBanned: '雅雅与空弦受限时可考虑此路线，但灵知、华法琳与谢迅需可用；缺核心先保坚守聚合，灵巧流属于另一种取舍，不保证迅捷流同样成立。',
  },
  'iberia-precision-thorns': {
    hardRequiredCovenants: ['伊比利亚', '精准', '聚合'], softSupportCovenants: ['灵巧', '奥术'],
    criticalOperators: [], importantOperators: ['棘刺', '霍尔海雅', '流明', '承曦格雷伊'],
    pivotTipWhenSoftBanned: '先保3伊、3精准与聚合底座，灵巧位按云迹/佩佩来牌调整；普通棘刺是五阶，未到或被Ban时保留四本精准聚合主体，以已有输出过渡。',
  },
  'iberia-bluepoison-six': {
    hardRequiredCovenants: ['伊比利亚', '精准', '灵巧'], softSupportCovenants: ['聚合'],
    criticalOperators: ['蓝毒', '旅骨'], importantOperators: ['流明', '华法琳'],
    pivotTipWhenSoftBanned: '有足够转职再开6伊，否则保留3伊3精准聚合；灵巧、蓝毒或旅骨被Ban时不能照抄本路线，改看棘刺混搭或其他已成型体系。',
  },
  'victoria-bastion-jessica': {
    hardRequiredCovenants: ['维多利亚', '坚守'],
    softSupportCovenants: ['灵巧', '助力', '聚合'],
    criticalOperators: ['涤火杰西卡'],
    importantOperators: ['罗比菈塔', '白铁', '水灯心', '华法琳'],
    pivotTipWhenSoftBanned:
      '精准/奥术受限时可转3/6维多利亚与3坚守，灵巧、远见、助力按来牌补齐；聚合被Ban时需另补续航，并检查AOE、对空与Boss输出。',
  },
  'harmony-yan-victoria-chen': {
    hardRequiredCovenants: ['炎', '维多利亚', '灵巧', '坚守'],
    softSupportCovenants: ['调和', '聚合', '远见'],
    criticalOperators: ['仇白'],
    importantOperators: ['涤火杰西卡', '余', '华法琳', '缪尔赛思'],
    pivotTipWhenSoftBanned:
      '聚合受限时先核对存活成员，涤火杰西卡与余补阻挡，另补治疗。调和、转职与六阶终端实际取得后再接高本配置。',
  },
  'yan-bastion-chen-wang': {
    hardRequiredCovenants: ['炎', '聚合', '灵巧'],
    softSupportCovenants: ['坚守', '投资人'],
    criticalOperators: ['风絮'],
    importantOperators: ['余', '仇白', '华法琳', '赤刃明霄陈'],
    pivotTipWhenSoftBanned:
      '此卡为四本精锐风絮主线，余或仇白缺席时按已有输出和生存调整；火陈未到可用实际取得的精锐老鲤2技能。灵巧/聚合受限先核对存活组件，坚守与投资人按需，不保证核心按时到。',
  },
  'sargon-pozy-pepe-swift': {
    hardRequiredCovenants: ['萨尔贡', '迅捷'],
    softSupportCovenants: ['投资人', '灵巧', '精准'],
    criticalOperators: [],
    importantOperators: ['佩佩', '鸿雪', '华法琳', '塞雷娅'],
    pivotTipWhenSoftBanned:
      '萨尔贡与迅捷可用时，按佩佩、鸿雪等来牌选择三萨混搭或六萨；精准/奥术受限时重新检查输出，不把迅捷层数等同于Boss伤害。',
  },
  'eunectes-precision-arcane-big-ugly': {
    hardRequiredCovenants: ['精准', '协防干员'],
    softSupportCovenants: ['灵巧', '奥术', '聚合', '奇迹', '远见'],
    criticalOperators: ['暴躁铁皮', '缪尔赛思'],
    importantOperators: ['霍尔海雅', '空弦', '渡桥'],
    pivotTipWhenSoftBanned:
      '二本通讯器给大丑追精锐，但不保证商店按时刷出；这是远见经济与五本碰缪尔赛思的转职线，区别于云迹奇迹长停二本。霍尔海雅受限时再核对空弦、渡桥与黑键。',
  },
  'leithanien-shapeshifter-standard': {
    hardRequiredCovenants: ['莱塔尼亚', '精准', '奥术'],
    softSupportCovenants: ['灵巧', '聚合', '奇迹', '远见'],
    criticalOperators: ['霍尔海雅'],
    importantOperators: ['暴躁铁皮', '缪尔赛思', '黑键', '空弦'],
    pivotTipWhenSoftBanned:
      '注意：变形者集群策略下【霍尔海雅】不能被Ban！若大丑被Ban可选杰西卡策略走纯莱塔尼亚术师/逻各斯终端。',
  },
  'fuzou-tier1-leithanien': {
    hardRequiredCovenants: ['莱塔尼亚', '精准', '奥术'],
    softSupportCovenants: ['聚合', '灵巧', '奇迹', '远见'],
    criticalOperators: ['霍尔海雅'],
    importantOperators: ['黑键', '空弦', '华法琳', '佩佩', '承曦格雷伊'],
    pivotTipWhenSoftBanned:
      '新版两页稿以莱塔尼亚与霍尔海雅可用为前提。华法琳/佩佩受限可放弃灵巧换治疗；空弦可换鸿雪/迷迭香；承曦受限在放弃灵巧、放弃三聚合或五本碰转职三条分支中择一。核心不满足则换其他路线。',
  },
  'minor-pact-dynasty-logos': {
    hardRequiredCovenants: ['精准', '奥术'],
    softSupportCovenants: ['灵巧', '远见', '奇迹'],
    criticalOperators: [],
    importantOperators: ['逻各斯', '霍尔海雅', '空弦', '渡桥'],
    pivotTipWhenSoftBanned:
      '以精准、奥术稳场。缺灵巧补回转，缺远见保买牌钱；六阶逻各斯到手且有输出装再换主C。',
  },
  'ursus-gravel-machine': {
    hardRequiredCovenants: ['乌萨斯', '卡西米尔'],
    softSupportCovenants: ['不屈', '协防干员', '奇迹'],
    criticalOperators: ['砾', '暴躁铁皮'],
    importantOperators: ['塞雷娅', '玛恩纳'],
    pivotTipWhenSoftBanned:
      '核心依赖【砾】再部署与【卡西米尔+乌萨斯】转层机制；若卡西米尔或乌萨斯被Ban则无法启动自动沙砾机。',
  },
  'kazimierz-fartooth-6': {
    hardRequiredCovenants: ['卡西米尔'],
    softSupportCovenants: ['不屈', '精准', '迅捷'],
    criticalOperators: ['砾'],
    importantOperators: ['玛恩纳', '远牙'],
    pivotTipWhenSoftBanned:
      '必须未禁用【卡西米尔】与【砾】；若精准被Ban可改挂不屈+迅捷，靠玛恩纳与耀骑士临光吃满6卡西米尔层数。',
  },
  'kjerag-permafrost-3': {
    hardRequiredCovenants: ['谢拉格', '远见'],
    softSupportCovenants: ['灵巧', '精准', '迅捷'],
    criticalOperators: ['空弦'],
    importantOperators: ['耶拉', '初雪'],
    pivotTipWhenSoftBanned:
      '空弦戴冰，初雪覆盖冻结区；寒檀只补远见，可换其他远见干员。空弦不可用且有机械师、格雷伊时，改走机械师控场线。',
  },
  'jessica-precision-arcane-foresight': {
    hardRequiredCovenants: ['精准'],
    softSupportCovenants: ['奥术', '聚合', '远见', '灵巧', '协防干员'],
    criticalOperators: [],
    importantOperators: ['空弦', '霍尔海雅', '黑键', '承曦格雷伊'],
    pivotTipWhenSoftBanned:
      '先核对仍可用的精准检索目标与叠层手；远见、渡桥和单个空弦都非硬条件。精准受限须核对剩余成员，精奥核心不足就换线；大盟约可选，聚合/协防或治疗缺口需补，不能只看层数。',
  },
};

export function evaluateCompUnderBans(
  comp: MetaCompGuide,
  banState: BanPickState,
  ownership?: CompOwnershipContext,
): CompBanEvaluation {
  const confirmed = banState.confirmed === true;
  // 老调用方未传确认位时保留历史禁选预估。显式 false 只禁用替代，不改变刚需判定。
  const legacy = banState.confirmed === undefined;
  const usePreset = Object.hasOwn(COMP_BAN_PROFILES, comp.id);
  const terminalPhase = resolveEffectiveTerminalPhase(comp, usePreset, legacy);
  const parsedEntries = parseCompCovenantEntries(comp.covenants);
  const parsedByName = new Map(parsedEntries.map(entry => [entry.name, entry]));
  const terminalNames = new Set(terminalPhase?.fieldOperators.map(op => normalizeBanOperatorName(op.name)));
  let profile: CompBanRuleProfile = COMP_BAN_PROFILES[comp.id];
  let strictCoreOnly = false;
  let strictSoftSubCovenants: string[] = [];
  if (!usePreset) {
    const parsedHard = parsedEntries.filter(e => e.isExplicitRequired).map(e => e.name);
    const hardRequiredCovenants = parsedHard.length ? parsedHard
      : [...new Set(comp.banPolicy?.coreCovenants?.filter(Boolean))];
    const hardSet = new Set(hardRequiredCovenants);
    const nonHardSoft = parsedEntries.map(e => e.name).filter(name => !hardSet.has(name));
    strictCoreOnly = !legacy || (comp.banPolicy?.strictCoreOnly ?? true);
    strictSoftSubCovenants = strictCoreOnly ? nonHardSoft : [];
    const criticalOperators = [...new Set(comp.banPolicy?.criticalOperators
      ?? terminalPhase?.fieldOperators.filter(op => op.role === '核心').map(op => op.name))]
      .filter(name => terminalNames.has(normalizeBanOperatorName(name)));
    profile = {
      hardRequiredCovenants,
      softSupportCovenants: strictCoreOnly ? [] : nonHardSoft,
      importantOperators: [],
      criticalOperators,
      pivotTipWhenSoftBanned: strictCoreOnly
        ? '优先保留刚需盟约与必留干员，其他位置按来牌调整。'
        : '优先保留刚需盟约，按来牌替换按需组件。',
      setupCheck: !hardSet.size && !criticalOperators.length ? '未声明刚需，核心条件待确认' : undefined,
    };
  }

  const bannedCovSet = new Set(banState.bannedCovenants);
  const bannedOpSet = new Set<string>();
  const bannedOpNormSet = new Set<string>();
  for (const rawOp of banState.bannedOperators) {
    const trimmed = typeof rawOp === 'string' ? rawOp.trim() : '';
    if (!trimmed) continue;
    bannedOpSet.add(trimmed);
    const clean = normalizeBanOperatorName(trimmed);
    if (clean) {
      bannedOpSet.add(clean);
      bannedOpNormSet.add(clean);
    }
  }

  const unownedByNorm = new Map<string, UnownedCoreReplacement>();
  for (const item of ownership?.unownedOperators ?? []) {
    const cleanName = normalizeBanOperatorName(item.name);
    const substituteName = item.substituteName?.trim() || '原型干员';
    if (cleanName && !unownedByNorm.has(cleanName)) {
      unownedByNorm.set(cleanName, { name: item.name, substituteName });
    }
  }
  const coreOperatorNames = [...new Set([
    ...profile.criticalOperators,
    ...(terminalPhase?.fieldOperators
      .filter(op => /核心|主C/i.test(op.role ?? ''))
      .map(op => op.name) ?? []),
  ])];
  const unownedCoreOperators: UnownedCoreReplacement[] = [];
  for (const coreName of coreOperatorNames) {
    const cleanCore = normalizeBanOperatorName(coreName);
    if (!cleanCore || unownedByNorm.has(cleanCore) === false) continue;
    // 已禁用的核心由原禁用链路扣分与提示，避免同一干员重复计罚。
    if (isOperatorUnavailableInMatch(coreName, bannedCovSet, bannedOpNormSet)) continue;
    const replacement = unownedByNorm.get(cleanCore)!;
    if (!unownedCoreOperators.some(item => normalizeBanOperatorName(item.name) === cleanCore)) {
      unownedCoreOperators.push(replacement);
    }
  }

  let score = profile.setupCheck ? 80 : 100;
  const blockedReasons: string[] = [];
  const safeHighlights: string[] = [];
  let coreUnavailable = false;
  let majorityWiped = false;

  if (isAegirGuide(comp.id) && bannedCovSet.has('灵巧') && bannedCovSet.has('突袭')) {
    score -= 25;
    blockedReasons.push('灵巧与突袭均受限，需另找攻速来源');
  }

  if (comp.id === 'chiave-leithanien-refresh' && !bannedCovSet.has('叙拉古')) {
    score -= 20;
    blockedReasons.push('尚未满足禁叙保莱的特殊卡池，不能预期贾维被动稳定给复奏；按普通精奥莱准备备选');
  }

  const isChiaveBanSiracusa =
    legacy && !usePreset
    && /贾维/.test(comp.strategist || '')
    && /Ban叙|禁叙/i.test(comp.title || '');
  if (isChiaveBanSiracusa && !bannedCovSet.has('叙拉古')) {
    score -= 20;
    blockedReasons.push('尚未满足禁叙拉古特化卡池，复奏刷新率下降');
  }

  const papyrusLineBans = comp.id === 'papyrus-pairs-pivot'
    ? ['莱塔尼亚', '萨尔贡'].filter(name => bannedCovSet.has(name))
    : [];
  if (papyrusLineBans.length === 2) {
    score -= 55;
    coreUnavailable = true;
    blockedReasons.push('莱塔尼亚和萨尔贡均被禁，本卡两条出口都不可用');
  } else if (papyrusLineBans.length === 1) {
    blockedReasons.push(`主阵营【${papyrusLineBans[0]}】被禁，渡桥仅保留另一条出口`);
  }

  const hardRequiredSet = new Set(profile.hardRequiredCovenants);
  // 按需盟约本身不能推导出额外的终盘损失，筛商店候选仍用全部禁选。
  const impactCovenants = legacy ? bannedCovSet : new Set([...bannedCovSet].filter(c => hardRequiredSet.has(c)));
  const penalizedHardCoreSet = new Set<string>();
  const penalizedSubSet = new Set<string>();
  const absorbedHardSubSet = new Set<string>();
  const terminalOpEquipPairs = terminalPhase
    ? terminalPhase.fieldOperators.map(op => ({
        op,
        info: extractTerminalOperatorEquips(terminalPhase.phaseName, op, comp.equipmentTips, usePreset),
      }))
    : [];
  const hasHarmonyEntry = parsedEntries.some(e => e.name === '调和' && e.count >= 1);
  const terminalRawCoreCounts = new Map<string, number>();
  if (hasHarmonyEntry && terminalPhase && terminalPhase.fieldOperators.length > 0) {
    const rawCoreMembers = new Map<string, Set<string>>();
    const addRawCore = (core: string, opKey: string) => {
      let set = rawCoreMembers.get(core);
      if (!set) {
        set = new Set<string>();
        rawCoreMembers.set(core, set);
      }
      set.add(opKey);
    };
    for (let i = 0; i < terminalPhase.fieldOperators.length; i++) {
      const { op, info } = terminalOpEquipPairs[i];
      const opKey = normalizeBanOperatorName(op.name) || op.name;
      if (!opKey) continue;
      const opProfile = getOperatorBondProfile(op.name);
      for (const core of opProfile?.coreBonds ?? []) {
        addRawCore(core, opKey);
      }
      if (info.hasShapeshifter) {
        for (const { giveBond } of info.boundEquips) {
          if (CORE_COVENANT_SET.has(giveBond)) addRawCore(giveBond, opKey);
        }
      }
    }
    for (const [core, ops] of rawCoreMembers) {
      terminalRawCoreCounts.set(core, ops.size);
    }
  }
  const coreCount2Count = parsedEntries.filter(
    entry => CORE_COVENANT_SET.has(entry.name) && (
      entry.count === 2
      || (entry.count === 3 && hasHarmonyEntry && terminalRawCoreCounts.get(entry.name) === 2)
    ),
  ).length;
  const isHarmonyCollapse = coreCount2Count >= 2;
  const isPureSecondaryComp =
    !parsedEntries.some(entry => CORE_COVENANT_SET.has(entry.name) && entry.count >= 3)
    && !profile.hardRequiredCovenants.some(cov => CORE_COVENANT_SET.has(cov));

  {
    // L1 — Core Main Faction (10 core covenants) & L2-① — Hard-Required Secondary Covenants
    for (const hardCov of profile.hardRequiredCovenants) {
      const isMainFaction = CORE_COVENANT_SET.has(hardCov);
      const entry = parsedByName.get(hardCov);
      const legacyOmission = legacy && !usePreset && entry?.isExplicitRequired
        && comp.banPolicy?.coreCovenants && !comp.banPolicy.coreCovenants.includes(hardCov);
      if (legacyOmission && bannedCovSet.has(hardCov) && !(hardCov === '调和' && isHarmonyCollapse)) {
        if (isMainFaction && entry.count >= 3) {
          score -= 45;
          coreUnavailable = true;
          penalizedHardCoreSet.add(hardCov);
          blockedReasons.push(`主阵营【${hardCov}】被禁`);
        } else {
          const high = entry.count >= 3 || hardCov === '协防干员' || hardCov === '调和';
          score -= isMainFaction ? 25 : high ? 30 : 20;
          penalizedSubSet.add(hardCov);
          blockedReasons.push(`刚需词条【${hardCov}】受限，核对存活干员与组件`);
        }
        continue;
      }
      if (isMainFaction) {
        if (bannedCovSet.has(hardCov)) {
          score -= 55;
          coreUnavailable = true;
          penalizedHardCoreSet.add(hardCov);
          blockedReasons.push(`主阵营【${hardCov}】被禁`);
        } else if (bannedOpNormSet.size >= 3) {
          // 即使 bannedCovenants 为空（如 [♟] 先扫或特殊词条），若该核心阵营存活干员已不足 3 人，仍判定主阵营不可用
          const poolOps = CORE_COVENANT_VISIBLE_OPS.get(hardCov) ?? [];
          const surviving = poolOps.filter(op => !bannedOpNormSet.has(op)).length;
          if (poolOps.length >= 3 && surviving < 3) {
            score -= 55;
            coreUnavailable = true;
            penalizedHardCoreSet.add(hardCov);
            blockedReasons.push(`主阵营【${hardCov}】存活干员不足（仅剩${surviving}人）`);
          } else {
            safeHighlights.push(`${hardCov}可用`);
          }
        } else {
          safeHighlights.push(`${hardCov}可用`);
        }
      } else if (bannedCovSet.has(hardCov)) {
        if (hardCov === '调和' && isHarmonyCollapse) {
          score -= 45;
          coreUnavailable = true;
          penalizedSubSet.add('调和');
          blockedReasons.push('关键词条【调和】被禁，多组2人核心盟约无法激活');
        } else {
          const entryCount = entry?.count ?? 0;
          const isHighPrioritySub =
            isPureSecondaryComp
            || entryCount >= 4
            || (entryCount >= 3 && titleRequiresSecondaryCovenant(comp.title, hardCov));
          score -= isHighPrioritySub ? 35 : 25;
          penalizedSubSet.add(hardCov);
          blockedReasons.push(
            isHighPrioritySub
              ? `关键核心词条【${hardCov}】受限，核心羁绊与专属装失效（核对存活干员与转职）`
              : `关键附加盟约【${hardCov}】受限，核对存活干员与转职`,
          );
        }
      } else {
        safeHighlights.push(`${hardCov}可用`);
      }
    }

    if (legacy && !usePreset) {
      for (const entry of parsedEntries) {
        if (
          entry.isExplicitOptional
          || hardRequiredSet.has(entry.name)
          || penalizedHardCoreSet.has(entry.name)
          || penalizedSubSet.has(entry.name)
          || !bannedCovSet.has(entry.name)
        ) {
          continue;
        }
        if (entry.name === '调和' && entry.count >= 1 && isHarmonyCollapse) {
          score -= 45;
          coreUnavailable = true;
          penalizedSubSet.add('调和');
          blockedReasons.push('关键词条【调和】被禁，多组2人核心盟约无法激活');
        } else if (entry.count >= 4) {
          score -= 30;
          penalizedSubSet.add(entry.name);
          blockedReasons.push(`高阶词条【${entry.count}${entry.name}】受限`);
        } else if (
          entry.count >= 3
          || (entry.name === '协防干员' && entry.count >= 2)
          || (entry.name === '调和' && entry.count >= 1 && coreCount2Count === 1)
        ) {
          score -= 18;
          penalizedSubSet.add(entry.name);
          blockedReasons.push(`副引擎【${entry.count}${entry.name}】受限`);
        } else if (
          entry.count >= 2
          && !CORE_COVENANT_SET.has(entry.name)
          && titleRequiresSecondaryCovenant(comp.title, entry.name)
        ) {
          score -= 18;
          penalizedSubSet.add(entry.name);
          blockedReasons.push(`体系词条【${entry.name}】受限`);
        }
      }
    }

    // L2-④ — Non-strictCoreOnly Soft Support Covenants
    for (const softCov of legacy ? profile.softSupportCovenants : []) {
      if (penalizedHardCoreSet.has(softCov) || penalizedSubSet.has(softCov)) continue;
      if (bannedCovSet.has(softCov)) {
        if (softCov === '调和' && isHarmonyCollapse) {
          score -= 45;
          coreUnavailable = true;
          penalizedSubSet.add('调和');
          blockedReasons.push('关键词条【调和】被禁，多组2人核心盟约无法激活');
        } else {
          score -= 10;
          blockedReasons.push(`辅助词条【${softCov}】受限，检查替代组件`);
        }
      } else {
        safeHighlights.push(`${softCov}可用`);
      }
    }

    // L3 — Bound Shop Emblem (变形同构体 + giveBond) & Standalone Bound Equip Removal
    const terminalEquipInfoByOp = new Map<string, OperatorTerminalEquipInfo>();
    const chargedHolders = new Set<string>();
    if (terminalPhase) {
      const opEquipPairs = terminalOpEquipPairs;
      const penalizedEmblemBonds = new Set<string>();
      const penalizedStandaloneBonds = new Set<string>();

      for (const { op, info } of opEquipPairs) {
        const cleanName = normalizeBanOperatorName(op.name);
        if (cleanName) {
          const prev = terminalEquipInfoByOp.get(cleanName);
          if (!prev || info.equipCount > prev.equipCount) {
            terminalEquipInfoByOp.set(cleanName, info);
          }
        }
        if (!info.hasShapeshifter) continue;
        for (const { equipName, giveBond } of info.boundEquips) {
          if (
            !impactCovenants.has(giveBond)
            || penalizedHardCoreSet.has(giveBond)
            || penalizedEmblemBonds.has(giveBond)
          ) {
            continue;
          }
          penalizedEmblemBonds.add(giveBond);
          chargedHolders.add(cleanName);
          if (penalizedSubSet.has(giveBond)) {
            score -= 15;
            blockedReasons.push(`转职底材【${equipName}】移除，无法合成【${giveBond}】转职`);
          } else {
            score -= 28;
            blockedReasons.push(`转职底材【${equipName}】随【${giveBond}】被禁移除`);
          }
        }
      }

      for (const { op, info } of opEquipPairs) {
        if (info.hasShapeshifter) continue;
        for (const { equipName, giveBond } of info.boundEquips) {
          if (
            !impactCovenants.has(giveBond)
            || penalizedHardCoreSet.has(giveBond)
            || penalizedSubSet.has(giveBond)
            || penalizedEmblemBonds.has(giveBond)
            || penalizedStandaloneBonds.has(giveBond)
          ) {
            continue;
          }
          penalizedStandaloneBonds.add(giveBond);
          chargedHolders.add(normalizeBanOperatorName(op.name));
          score -= 10;
          blockedReasons.push(`专属装备【${equipName}】随【${giveBond}】被禁移除`);
        }
      }
    }

    // L4 — Explicit criticalOperators & importantOperators (with .every() fix & de-duplication)
    const accountedOpNormSet = new Set<string>();
    for (const critOp of profile.criticalOperators) {
      const cleanCrit = normalizeBanOperatorName(critOp);
      if (chargedHolders.has(cleanCrit) || accountedOpNormSet.has(cleanCrit)) continue;
      if (cleanCrit) accountedOpNormSet.add(cleanCrit);
      const impact = getCriticalOperatorBanImpact(
        critOp,
        impactCovenants,
        bannedOpSet,
        penalizedHardCoreSet,
        penalizedSubSet,
        true,
      );
      if (impact.unavailable) {
        score -= impact.deduct;
        coreUnavailable = true;
        if (impact.reason) blockedReasons.push(impact.reason);
      }
    }

    const occupied = new Set(terminalNames);
    for (const op of terminalPhase?.benchOperators ?? []) occupied.add(normalizeBanOperatorName(op.name));
    const level = terminalPhase && terminalShopLevel(terminalPhase.shopTier);
    const replaceable = new Set<string>();
    const accountAlternative = (name: string, clean: string) => {
      if (!confirmed || !terminalNames.has(clean)) return false;
      if (!level) {
        blockedReasons.push(`【${name}】被禁，替代条件待确认`);
        return false;
      }
      const pool = survivingAlternatives(name, level, occupied, bannedCovSet, bannedOpNormSet);
      if (!pool.length) return false;
      replaceable.add(clean);
      blockedReasons.push(`【${name}】被禁 → 可选替代【${pool.slice(0, 2).join('/')}】（同池存活 ${pool.length} 人，未验证）`);
      return true;
    };
    for (const impOp of profile.importantOperators) {
      const cleanImp = normalizeBanOperatorName(impOp);
      if (chargedHolders.has(cleanImp) || accountedOpNormSet.has(cleanImp)) continue;
      if (cleanImp) accountedOpNormSet.add(cleanImp);
      if (!isOperatorUnavailableInMatch(impOp, impactCovenants, bannedOpNormSet)) continue;
      if (isOpImpliedByPenalizedCore(impOp, impactCovenants, penalizedHardCoreSet)) continue;
      if (accountAlternative(impOp, cleanImp)) continue;
      const opProfile = getOperatorBondProfile(impOp);
      const overlappingHardSub = opProfile?.secondaryBonds.find(
        sub => penalizedSubSet.has(sub) && !absorbedHardSubSet.has(sub),
      );
      if (overlappingHardSub) {
        // 关键附加盟约已扣 -25/-35，单名可替代重要干员取 max 避免叠加误杀为不可玩
        absorbedHardSubSet.add(overlappingHardSub);
      } else {
        score -= 19;
      }
      blockedReasons.push(`关键卡【${impOp}】被禁`);
    }

    // L5 — Terminal Board Casualties & Untracked Equipped Main Carry Protection
    if (terminalPhase && terminalPhase.fieldOperators.length > 0) {
      const uniqueTerminalOps = new Map<string, { name: string; isCoreRole: boolean; equipCount: number }>();
      for (const op of terminalPhase.fieldOperators) {
        const clean = normalizeBanOperatorName(op.name);
        if (!clean) continue;
        const isCoreRole = op.role === '核心' || /核心|主C/i.test(op.role);
        const equipCount = terminalEquipInfoByOp.get(clean)?.equipCount ?? 0;
        const prev = uniqueTerminalOps.get(clean);
        if (!prev) {
          uniqueTerminalOps.set(clean, { name: op.name, isCoreRole, equipCount });
        } else {
          prev.isCoreRole = prev.isCoreRole || isCoreRole;
          prev.equipCount = Math.max(prev.equipCount, equipCount);
        }
      }

      const topCoverNormSet = new Set(
        profile.criticalOperators.length === 0
          ? (comp.coverOps ?? []).slice(0, 2).map(normalizeBanOperatorName).filter(Boolean)
          : [],
      );
      let totalDeadTerminal = 0;
      const deadPrimaryCarries: string[] = [];
      const deadRegularOps: string[] = [];

      for (const [clean, opInfo] of uniqueTerminalOps) {
        if (chargedHolders.has(clean) || replaceable.has(clean)) continue;
        if (!isOperatorUnavailableInMatch(opInfo.name, impactCovenants, bannedOpNormSet)) continue;
        if (
          accountedOpNormSet.has(clean)
          || isOpImpliedByPenalizedCore(opInfo.name, impactCovenants, penalizedHardCoreSet)
        ) {
          totalDeadTerminal++;
          continue;
        }
        if (accountAlternative(opInfo.name, clean)) continue;
        totalDeadTerminal++;
        const isPrimaryCarry =
          !usePreset
          && (opInfo.isCoreRole || opInfo.equipCount >= 2 || topCoverNormSet.has(clean));
        const opProfile = getOperatorBondProfile(opInfo.name);
        const demoteSubOverlapCarry =
          isPrimaryCarry
          && profile.criticalOperators.length > 0
          && Boolean(opProfile)
          && opProfile!.coreBonds.length === 0
          && opProfile!.secondaryBonds.some(b => penalizedSubSet.has(b));
        if (isPrimaryCarry && !demoteSubOverlapCarry) {
          deadPrimaryCarries.push(opInfo.name);
        } else {
          deadRegularOps.push(opInfo.name);
        }
      }

      if (deadPrimaryCarries.length > 0) {
        if (profile.criticalOperators.length === 0) {
          for (let i = 0; i < deadPrimaryCarries.length; i++) {
            score -= i === 0 ? 38 : 25;
            blockedReasons.push(`终盘主力【${deadPrimaryCarries[i]}】被禁`);
          }
          if (deadPrimaryCarries.length >= 2) {
            coreUnavailable = true;
          }
        } else {
          for (let i = 0; i < deadPrimaryCarries.length; i++) {
            score -= i === 0 ? 22 : 18;
            blockedReasons.push(`终盘主力【${deadPrimaryCarries[i]}】被禁`);
          }
        }
      }

      if (deadRegularOps.length > 0) {
        let regularDeduct = 0;
        if (deadRegularOps.length >= 4) {
          regularDeduct = 60;
          coreUnavailable = true;
        } else if (deadRegularOps.length === 3) {
          regularDeduct = 38;
        } else if (deadRegularOps.length === 2) {
          regularDeduct = 20;
        } else if (!usePreset || !legacy) {
          regularDeduct = 8;
        }
        if (regularDeduct > 0) {
          score -= regularDeduct;
          const preview = deadRegularOps.slice(0, 3).join('、') + (deadRegularOps.length > 3 ? '等' : '');
          blockedReasons.push(`终盘阵容折损 ${deadRegularOps.length} 人（${preview}）`);
        }
      }

      const majorityThreshold = Math.max(4, Math.ceil(uniqueTerminalOps.size * 0.5));
      if (totalDeadTerminal >= majorityThreshold) {
        coreUnavailable = true;
        majorityWiped = true;
      }
    }
    score -= Math.min(15, replaceable.size * 5);

    // L6 — Mathematical Covenant Headcount Deadlock
    const compUsesPith = /Pith/i.test(comp.strategist || '');
    const compUsesEunectes = /森蚺/.test(comp.strategist || '')
      || Boolean(terminalPhase?.fieldOperators.some(op => normalizeBanOperatorName(op.name) === '暴躁铁皮'));
    const harmonyAlive =
      !bannedCovSet.has('调和')
      && (!isOperatorUnavailableInMatch('魔王', bannedCovSet, bannedOpNormSet) || compUsesPith);

    for (const entry of parsedEntries) {
      if (
        entry.count < 3
        || (!legacy && !hardRequiredSet.has(entry.name))
        || bannedCovSet.has(entry.name)
        || penalizedHardCoreSet.has(entry.name)
      ) {
        continue;
      }
      const shopOps = SHOP_OPS_BY_COVENANT.get(entry.name) ?? [];
      let survivingShop = shopOps.filter(
        op => !isOperatorUnavailableInMatch(op, bannedCovSet, bannedOpNormSet),
      ).length;
      if (
        entry.name === '协防干员'
        && compUsesEunectes
        && !isOperatorUnavailableInMatch('暴躁铁皮', bannedCovSet, bannedOpNormSet)
      ) {
        survivingShop++;
      }
      const assistOps = ASSIST_OPS_BY_COVENANT.get(entry.name) ?? [];
      const survivingAssist = assistOps.filter(
        op => !isOperatorUnavailableInMatch(op, bannedCovSet, bannedOpNormSet),
      ).length;
      const emblemPossible = COVENANTS_WITH_SHOP_EMBLEM.has(entry.name) ? 2 : 0;
      const harmonyPossible = CORE_COVENANT_SET.has(entry.name) && harmonyAlive ? 1 : 0;
      const maxAchievable = survivingShop + Math.min(2, survivingAssist) + emblemPossible + harmonyPossible;

      if (maxAchievable < entry.count) {
        if (CORE_COVENANT_SET.has(entry.name) || entry.isExplicitRequired || hardRequiredSet.has(entry.name)) {
          score -= 45;
          coreUnavailable = true;
        } else {
          score -= 22;
        }
        blockedReasons.push(`【${entry.count}${entry.name}】存活人数不足（上限${maxAchievable}人）`);
      }
    }
  }

  if (unownedCoreOperators.length > 0) {
    score -= Math.min(40, 20 + (unownedCoreOperators.length - 1) * 10);
    blockedReasons.unshift(...unownedCoreOperators.map(item =>
      `核心干员【${item.name}】未拥有 → 由同特质原型【${item.substituteName}】入场（适配度下调）`,
    ));
  }

  const missing = !parsedEntries.length ? '无盟约'
    : !comp.phases.at(-1)?.fieldOperators.length ? '末阶段空' : '';
  if (missing) {
    blockedReasons.unshift(`资料不足：${missing}`);
    if (!legacy) score = Math.min(score, 80);
  } else if (profile.setupCheck) {
    blockedReasons.push(profile.setupCheck);
  }
  if (majorityWiped) {
    score = Math.min(score, 40);
  } else if (coreUnavailable) {
    score = Math.min(score, 45);
  }
  score = Math.max(0, Math.min(100, score));

  let status: 'optimal' | 'viable' | 'blocked' = 'optimal';
  let statusLabel = '关键禁用未命中';

  if (score >= 82) {
    status = 'optimal';
    statusLabel = score === 100 ? '适配100分 · 核心仍需看发牌' : `适配${score}分 · 优先考虑`;
  } else if (score >= 50) {
    status = 'viable';
    statusLabel = unownedCoreOperators.length > 0
      ? `适配${score}分 · 核心未拥有`
      : `适配${score}分 · 需调整组件`;
  } else {
    status = 'blocked';
    statusLabel = coreUnavailable
      ? `适配${score}分 · 核心被Ban`
      : unownedCoreOperators.length > 0
        ? `适配${score}分 · 核心未拥有`
        : `适配${score}分 · 构筑风险高`;
  }

  const bannedOptionalSubs = strictCoreOnly
    ? strictSoftSubCovenants.filter(
        cov => bannedCovSet.has(cov) && !penalizedSubSet.has(cov) && !penalizedHardCoreSet.has(cov),
      )
    : [];
  const basePivotAdvice = profile.pivotTipWhenSoftBanned;
  const rawPivotAdvice = bannedOptionalSubs.length > 0
    ? `按需副盟约【${bannedOptionalSubs.join('、')}】受限不影响核心；${basePivotAdvice}`
    : basePivotAdvice;
  const partialSecondaryCriticalOps =
    !confirmed && bannedOpNormSet.size === 0
      ? [...new Set(profile.criticalOperators.filter((critOp) => {
          const opProfile = getOperatorBondProfile(critOp);
          if (!opProfile || opProfile.isHidden || opProfile.coreBonds.length > 0 || opProfile.secondaryBonds.length < 2) {
            return false;
          }
          const bannedCount = opProfile.secondaryBonds.filter(b => bannedCovSet.has(b)).length;
          return bannedCount > 0 && bannedCount < opProfile.secondaryBonds.length;
        }))]
      : [];
  const unownedAdvice = unownedCoreOperators.length > 0
    ? `核心未拥有时将由同特质原型补位，请按原型实际技能与身板调整装备；${rawPivotAdvice}`
    : rawPivotAdvice;
  const pivotAdvice = partialSecondaryCriticalOps.length > 0
    ? `先切「本局禁用干员」确认【${partialSecondaryCriticalOps.join('、')}】未被禁；${unownedAdvice}`
    : unownedAdvice;

  return {
    comp,
    score,
    status,
    statusLabel: missing ? `资料不足：${missing}` : statusLabel,
    blockedReasons,
    safeHighlights: safeHighlights.slice(0, 4),
    pivotAdvice,
    ...(ownership ? { unownedCoreOperators } : {}),
  };
}

export function rankCompsByBanState(
  comps: MetaCompGuide[],
  banState: BanPickState,
  ownership?: CompOwnershipContext,
): CompBanEvaluation[] {
  const evaluations = comps.map((c) => evaluateCompUnderBans(c, banState, ownership));
  return evaluations.sort((a, b) => b.score - a.score);
}

