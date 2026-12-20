import { clonePlainData } from '../shared/clonePlainData';
import { buildOperatorSearchIndex } from './operatorSearchAlias';
import officialBattlefields from './officialBattlefields.json';
import { ASSIST_OPERATORS } from './assistOperators';
import { OPERATOR_CATALOG_META } from './operatorReferenceMeta';
import { PACT_COVENANTS, PACT_OPERATORS, PACT_STRATEGIES, PACT_WEAPONS } from './pactEncyclopedia';
import {
  type CompSequenceId,
  CURRENT_SEASON_ID,
  CURRENT_SEQUENCE_ID,
  SEQUENCE_OPTIONS,
  resolveCompSequence,
} from './seasonMeta';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES, TACTICAL_MAPS, TRANSFER_ITEM_RECIPES, type TileKind } from './strongholdData';

export { type CompSequenceId, CURRENT_SEASON_ID, CURRENT_SEQUENCE_ID, SEQUENCE_OPTIONS, resolveCompSequence };

export interface SeasonOperatorEntry {
  name: string; charId: string; tier: number; tierRoman: 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI';
  price: number; covenants: string[]; defaultSkill: 1 | 2 | 3; skillNames: string[];
  normal: string; elite: string; triggerLabel: string; elevation: 'ground' | 'high' | 'both';
  searchKeys: string; retired?: boolean; isAssist?: boolean;
}
export interface SeasonEquipEntry {
  id: string; trapId: string; name: string; tier: number; price: number;
  category: '转职装备' | '核心装备'; covenant?: string; recipeText?: string; normalDesc: string; eliteDesc: string;
}
export interface SeasonStrategistEntry {
  id: string; name: string; title: string; bandType: string; relateBonds: string[]; effect: string; image: string;
}
export type OfficialTileFeatureKind = 'platform' | 'infection' | 'mire' | 'duel' | 'speedup' | 'crate' | 'stairs' | 'wall';
export interface OfficialTileFeature { kind: OfficialTileFeatureKind; label: string }
export type BoardQuad = readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]];
export interface SeasonMapEntry {
  id: string; name: string; shortName: string; region: string; imageUrl: string; isBossArena: boolean; tiles: TileKind[][];
  bossDangerZone?: { minX: number; maxX: number; minZ: number; maxZ: number };
  code?: string;
  midImageUrl?: string;
  midTiles?: TileKind[][];
  hasMidDiff?: boolean;
  specialTileLabel?: string;
  tileFeatures?: Record<string, OfficialTileFeature>;
  midTileFeatures?: Record<string, OfficialTileFeature>;
  imageWidth?: number;
  imageHeight?: number;
  boardQuad?: BoardQuad;
  midBoardQuad?: BoardQuad;
}
export interface SeasonDataPatch {
  seasonId?: string; seasonLabel?: string; bondIdToCovenant?: Record<string, string>; charIdToOperator?: Record<string, string>;
  covenantThresholds?: Record<string, number>;
  overrideTelemetryBonds?: boolean;
  coreCovenants?: string[]; subCovenants?: string[];
  benchActivatableCovenants?: string[]; shortCovenantLabels?: Record<string, string>;
  operators?: Record<string, Partial<SeasonOperatorEntry>>;
  retiredOperators?: string[]; equips?: SeasonEquipEntry[]; strategists?: SeasonStrategistEntry[];
}
export interface SeasonCatalog {
  overrideTelemetryBonds: boolean;
  seasonId: string; seasonLabel: string; coreCovenants: readonly string[]; subCovenants: readonly string[];
  benchActivatableCovenants: readonly string[]; shortCovenantLabels: Record<string, string>;
  bondIdToCovenant: Record<string, string>; charIdToOperator: Record<string, string>; covenantThresholds: Record<string, number>;
  operators: SeasonOperatorEntry[]; operatorByName: ReadonlyMap<string, SeasonOperatorEntry>;
  equips: SeasonEquipEntry[]; strategists: SeasonStrategistEntry[]; maps: SeasonMapEntry[];
}

export const DEFAULT_BENCH_ACTIVATABLE_COVENANTS: readonly string[] = ['远见', '奇迹', '投资人'];

export const DEFAULT_SHORT_COVENANT_LABELS: Readonly<Record<string, string>> = {
  萨尔贡: '萨尔',
  阿戈尔: '阿戈',
  叙拉古: '叙拉',
  卡西米尔: '卡西',
  维多利亚: '维多',
  谢拉格: '谢拉',
  乌萨斯: '乌萨',
  伊比利亚: '伊比',
  莱塔尼亚: '莱塔',
  投资人: '投资',
  协防干员: '协防',
};

export const romanTiers = ['I', 'II', 'III', 'IV', 'V', 'VI'] as const;

const baselineOperators: SeasonOperatorEntry[] = PACT_OPERATORS.map(op => {
  const meta = OPERATOR_CATALOG_META[op.name.replace(/[“”]/g, '')];
  return {
    name: op.name, charId: op.charId, tier: op.tier, tierRoman: romanTiers[op.tier - 1], price: op.price,
    covenants: op.bonds, defaultSkill: Math.max(1, Math.min(3, op.skillIndex)) as 1 | 2 | 3,
    skillNames: meta?.skillNames ?? [], elevation: meta?.elevation ?? 'ground',
    normal: op.normalDesc, elite: op.eliteDesc, triggerLabel: op.triggerLabel, searchKeys: '',
  };
});
const assistOperators: SeasonOperatorEntry[] = ASSIST_OPERATORS.map(([name, charId, tier, covenant, elevation]) => ({
  name, charId, tier, tierRoman: romanTiers[tier - 1], price: tier, covenants: [covenant], elevation,
  isAssist: true, defaultSkill: 3, skillNames: OPERATOR_CATALOG_META[name]?.skillNames ?? [],
  normal: '自选外援（V/VI阶自选编队可用）：无专属卫戍特质，按自身势力归属核心盟约或协防干员。',
  elite: '精锐状态仅提升基础属性与技能等级，无专属卫戍特质。', triggerLabel: '自选外援', searchKeys: '',
}));
const baselineEquips: SeasonEquipEntry[] = PACT_WEAPONS.map(w => {
  const recipe = TRANSFER_ITEM_RECIPES.find(r => r.baseEquipmentName === w.name);
  return {
    id: w.id, trapId: w.trapId, name: w.name, tier: w.tier, price: w.price, normalDesc: w.normalDesc, eliteDesc: w.eliteDesc,
    category: w.canGiveBond || w.giveBond ? '转职装备' : '核心装备', covenant: w.giveBond || undefined,
    recipeText: recipe && `变形同构体 + ${recipe.baseEquipmentName} → ${recipe.targetCovenant}转职。\n${recipe.tacticalNote}`,
  };
});
function mergeEntries<T extends {id: string}>(base: readonly T[], overlay: readonly T[] = []): T[] {
  return clonePlainData([...new Map([...base, ...overlay].map(item => [item.id, item])).values()]);
}
export function buildSeasonCatalog(patch: SeasonDataPatch | null = {}): SeasonCatalog {
  const p = patch ?? {};
  const byName = new Map([...baselineOperators, ...assistOperators].map(op => [op.name, op]));
  for (const [key, update] of Object.entries(p.operators ?? {})) {
    const previous = byName.get(key);
    const name = update.name ?? previous?.name ?? key;
    const tier = update.tier ?? previous?.tier ?? 1;
    if (name !== key) byName.delete(key);
    byName.set(name, {
      charId: '', price: 0, covenants: [], defaultSkill: 1, skillNames: [], normal: '', elite: '', triggerLabel: '',
      elevation: 'both', searchKeys: '', ...previous, ...update, name, tier,
      tierRoman: update.tierRoman ?? romanTiers[tier - 1],
    });
  }
  const retired = new Set(p.retiredOperators);
  const operators = Array.from(byName.values(), op => ({
    ...op,
    covenants: [...op.covenants],
    skillNames: [...op.skillNames],
    searchKeys: buildOperatorSearchIndex(op.name, op.charId, `${op.covenants.join(' ')} ${op.triggerLabel} ${op.searchKeys}`),
    retired: retired.has(op.name) || retired.has(op.charId) || op.retired,
  }));
  return {
    seasonId: p.seasonId ?? CURRENT_SEASON_ID, seasonLabel: p.seasonLabel ?? SEQUENCE_OPTIONS[0].seasonLabel,
    overrideTelemetryBonds: p.overrideTelemetryBonds === true,
    coreCovenants: p.coreCovenants?.length ? [...new Set(p.coreCovenants)] : [...ALL_CORE_COVENANT_NAMES],
    subCovenants: p.subCovenants?.length ? [...new Set(p.subCovenants)] : [...ALL_SUB_COVENANT_NAMES],
    benchActivatableCovenants: p.benchActivatableCovenants ? [...new Set(p.benchActivatableCovenants)] : [...DEFAULT_BENCH_ACTIVATABLE_COVENANTS],
    shortCovenantLabels: { ...DEFAULT_SHORT_COVENANT_LABELS, ...p.shortCovenantLabels },
    bondIdToCovenant: {...Object.fromEntries(PACT_COVENANTS.map(c => [c.id, c.name])), ...p.bondIdToCovenant},
    charIdToOperator: {...Object.fromEntries(operators.filter(op => op.charId).map(op => [op.charId, op.name])), ...p.charIdToOperator},
    covenantThresholds: {...Object.fromEntries(PACT_COVENANTS.map(c => [c.name, c.activeCount])), ...p.covenantThresholds},
    operators, operatorByName: new Map(operators.map(op => [op.name, op])),
    equips: mergeEntries(baselineEquips, p.equips), strategists: mergeEntries<SeasonStrategistEntry>(PACT_STRATEGIES, p.strategists),
    maps: officialBattlefields.battlefields.map(map => clonePlainData({
      ...map,
      isBossArena: true,
      tiles: map.tiles as TileKind[][],
      midTiles: map.midTiles as TileKind[][],
      tileFeatures: map.tileFeatures as unknown as Record<string, OfficialTileFeature>,
      midTileFeatures: map.midTileFeatures as unknown as Record<string, OfficialTileFeature>,
      imageWidth: officialBattlefields.imageWidth,
      imageHeight: officialBattlefields.imageHeight,
      boardQuad: (map.boardQuad ?? officialBattlefields.boardQuad) as unknown as BoardQuad,
      midBoardQuad: (map.midBoardQuad ?? map.boardQuad ?? officialBattlefields.boardQuad) as unknown as BoardQuad,
    })),
  };
}

let active: SeasonCatalog;
let patchKey = 'null';
const listeners = new Set<() => void>();
type JsonObject = Record<string, unknown>;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const string = (v: unknown) => typeof v === 'string';
const strings = (v: unknown) => Array.isArray(v) && v.every(string);
const integer = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const tier = (v: unknown) => integer(v) && Number(v) >= 1 && Number(v) <= 6;
const dictionary = (v: unknown, valid: (v: unknown) => boolean) => object(v) && Object.values(v).every(valid);
function validPatch(v: unknown): v is SeasonDataPatch {
  if (!object(v)) return false;
  const optional = (o: JsonObject, k: string, test: (v: unknown) => boolean) => o[k] === undefined || test(o[k]);
  const operator = (o: unknown) => object(o)
    && ['name','charId','normal','elite','triggerLabel','searchKeys'].every(k => optional(o,k,string))
    && ['skillNames','covenants'].every(k => optional(o,k,strings))
    && optional(o,'price',integer) && optional(o,'tier',tier) && optional(o,'tierRoman',r => romanTiers.some(t => t === r))
    && optional(o,'defaultSkill',s => [1,2,3].some(n => n === s)) && optional(o,'retired',r => typeof r === 'boolean')
    && optional(o,'isAssist',v => typeof v === 'boolean')
    && optional(o,'elevation',e => ['ground','high','both'].some(t => t === e));
  const equip = (e: unknown) => object(e) && ['id','name','trapId','normalDesc','eliteDesc'].every(k => string(e[k]))
    && integer(e.price) && tier(e.tier) && (e.category === '转职装备' || e.category === '核心装备')
    && optional(e,'covenant',string) && optional(e,'recipeText',string);
  const strategist = (s: unknown) => object(s) && ['id','name','title','bandType','effect','image'].every(k => string(s[k])) && strings(s.relateBonds);
  return optional(v,'overrideTelemetryBonds',flag => typeof flag === 'boolean')
    && ['seasonId','seasonLabel'].every(k => optional(v,k,string))
    && ['bondIdToCovenant','charIdToOperator','shortCovenantLabels'].every(k => optional(v,k,d => dictionary(d,string)))
    && ['coreCovenants','subCovenants','benchActivatableCovenants','retiredOperators'].every(k => optional(v,k,strings))
    && optional(v,'covenantThresholds',d => dictionary(d,integer)) && optional(v,'operators',d => dictionary(d,operator))
    && optional(v,'equips',a => Array.isArray(a) && a.every(equip))
    && optional(v,'strategists',a => Array.isArray(a) && a.every(strategist));
}
export function getActiveSeasonCatalog() { return active ??= buildSeasonCatalog(); }
export function applyRuntimeSeasonPatch(activeData: Record<string, unknown> | null | undefined): SeasonCatalog {
  const patch = activeData?.seasonPatch;
  if (patch != null && !validPatch(patch)) return getActiveSeasonCatalog();
  const key = JSON.stringify(patch ?? null);
  if (key !== patchKey) {
    active = buildSeasonCatalog(patch as SeasonDataPatch | undefined);
    patchKey = key;
    for (const listener of listeners) listener();
  }
  return getActiveSeasonCatalog();
}
export function subscribeSeasonCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

type UpdateSnapshot = {activeData: Record<string, unknown> | null};
export function connectSeasonCatalog(bridge: {
  getState(): Promise<UpdateSnapshot>;
  onState(callback: (state: UpdateSnapshot) => void): () => void;
}) {
  let awaitingInitial = true;
  const unsubscribe = bridge.onState(state => {
    awaitingInitial = false;
    applyRuntimeSeasonPatch(state.activeData);
  });
  void bridge.getState().then(state => {
    if (awaitingInitial) applyRuntimeSeasonPatch(state.activeData);
  }).catch(() => {});
  return () => { awaitingInitial = false; unsubscribe(); };
}
