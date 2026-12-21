import catalog from '../../data/funCalcCatalog.json';
import { buildOperatorSearchIndex, matchesOperatorQuery } from '../../data/operatorSearchAlias';
import official from '../../data/officialBattlefields.json';

export type Tool = 'stacks' | 'aegir';
export type Phase = 0 | 1; // 首领、中途，沿用 PRTSC1 编码
export type Grade = 0 | 1;
export type Direction = 0 | 1 | 2 | 3;
export type Slot = { id: string; p: number; d: Direction; lock: boolean };
export type Piece = Slot & { elite: Grade; bonus: string; gained: boolean };
export type Reference = { name: '苏苏洛' | '坚雷'; target: string };
export const eventLimits = {
  shop: [1, 6], refresh: [0, 99], recruits: [0, 99], spent: [0, 999],
  equipped: [0, 9], fallen: [0, 9], kills: [0, 999], previous: [0, 7],
} as const;
export type Events = Record<keyof typeof eventLimits, number>;
export interface Formation {
  tool: Tool;
  preset: number;
  title: string;
  map: string;
  phase: Phase;
  round: number;
  bond: string;
  focus: string | null;
  events: Events;
  base: Record<string, number>;
  team: Piece[];
  reserve: Piece[];
  seed: Slot[];
  layouts: Record<string, Slot[]>;
}

export const version = catalog.version;
export const effects = catalog.effects;
export const orbOnly = 'orb';
export const aegir = 'egirShip';
export const copies = new Set(['char_171_bldsk', 'char_1037_amiya3', 'char_332_archet']);
export const primary = (id: string) => id.split(':')[0];
export const maps = official.battlefields.map(m => ({
  code: m.code, name: m.shortName, terrain: m.specialTileLabel,
  variants: [
    { tiles: m.tiles.flat(), imageUrl: m.imageUrl, quad: m.boardQuad },
    { tiles: m.midTiles.flat(), imageUrl: m.midImageUrl, quad: m.midBoardQuad },
  ],
}));
export const mapKey = (map: string, phase: Phase) => `${map}:${phase}`;
export const fields = new Map<string, typeof maps[number]['variants'][number]>(
  maps.flatMap(m => m.variants.map((field, i) => [`${m.code}:${i}`, field] as const)));
export const fieldAt = (map: string, phase: Phase) => fields.get(mapKey(map, phase))!;
export const deployable = (kind: string) => kind === 'ground' || kind === 'high' || kind === 'special';
export const position = (p: number) => 'ABCDEFGHIJ'[p % 10] + (Math.floor(p / 10) + 1);

export const bonds = catalog.bonds.map(b => ({ ...b, imageUrl: `/assets/bonds/${b.bondId.replace(/Ship$/, '')}.png` }));
export const bondById = new Map(bonds.map(b => [b.bondId, b]));
export const bondNames: Record<string, string> = { ...catalog.labels, ...Object.fromEntries(bonds.map(b => [b.bondId, b.name])) };
// 同层数择一时沿用原型的盟约优先顺序，不用展示下标决定归属。
const priority = [aegir, 'skillfulShip', 'deputShip', 'docShip', 'arcaneShip', 'preciShip', 'kjeragShip', 'raidShip', 'lethaniaShip'];
export const bondIds = [...new Set([...priority.filter(id => bondById.has(id)), ...bondById.keys()])];
export const byBond = <T>(fn: (id: string) => T): Record<string, T> => Object.fromEntries(bondIds.map(id => [id, fn(id)]));

export type BattleParams = {
  garrison_event_key?: string;
  garrison_key: string;
  bond_type?: string;
  bond_id?: string;
  bond_add_count: number;
  kill_count?: number;
  check_cnt?: number;
  check_ab_flag?: number;
  bond_range_id?: string;
  switch_bond_id?: string;
} & ({ bond_add_as_tmp: 1 } | { bond_add_as_tmp?: 0; max_add_count_per_battle: number });
type Count = { count: number; bond?: string };
type RuleParams = {
  ADD_BOND: Count; ADD_BOND_CHESS_ALL: Count; ADD_BOND_POSITION: Count & { dir: string };
  ADD_BOND_POSITION_COUNT_SELL_PRICE: { dir: string; multi: number };
  ADD_BOND_METHOD: { bond: string; multi: number; max?: number;
    add_method: 'shoplv' | 'round_gain_char' | 'hand_count' | 'same_row' | 'same_bond_diff_lv' };
  ADD_BOND_UPGRADE_LAYER: Count & { max_count: number; delta_count: number };
  ADD_BOND_ACTIVATED_MOST_LAYER: Count;
  ADD_BOND_ROUND_COIN_COST: Count & { max: number; layer: number };
  ADD_BOND_BOARD_EQUIP_CHAR: Count;
  ADD_BOND_BOARD_SELL_PRICE: { bond: string; multi: number; max: number };
  ADD_BOND_IN_HAND: Count;
  GAIN_BOND_LAYER_BY_REFRESH_CNT: { bond: string; refresh_cnt: number; layer: number };
  ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER: { bond: string; multiplier: number; max_layer: number };
  ADD_ACTIVATED_BOND_BY_ALIVE_CHAR: Count & { max_count?: number };
  TRIGGER_ANOTHER: { count?: number }; TRIGGER_FRONT_COUNT: Count;
  FRONT_SAME_EFFECT_PREP_FIN: object;
  CONVERT_TEMP_BOND: Count; CONVERT_TEMP_BOND_BY_BOND_CHAR: Count & { bond2: string };
  battle: BattleParams;
  give: { check_bond_id?: string; give_garrison_id: string };
  boost: { max_factor?: number; range_id?: string; filter_bond_ids?: string; max_add?: number;
    ex_bond_cnt?: number; 'ex_bond_cnt[power]'?: number };
};
export type Rule = {
  [K in keyof RuleParams]: { event: string; kind: K; role: string; p: RuleParams[K] & { conditionkey?: string } }
    & (K extends 'give' ? { given: BattleParams | { extra_cnt: number } } : { given?: never })
}[keyof RuleParams];
type CatalogRule = Rule | { kind: 'pending'; event: string; role: string; mechanism: string };
type Operator = Omit<typeof catalog.units[number], 'rules'> & { rules: CatalogRule[][]; avatarUrl: string; search: string };
export const units: Operator[] = catalog.units.map(u => ({
  ...u, rules: u.rules as CatalogRule[][], avatarUrl: `/assets/avatars/头像_${u.name}.png`,
  search: buildOperatorSearchIndex(u.name, u.charId),
}));
const operators = new Map(units.map(u => [u.charId, u]));
export const unit = (id: string) => operators.get(primary(id))!;
export function isPieceId(id: string) {
  const charId = primary(id);
  return operators.has(charId) && (id === charId || copies.has(charId) && id === `${charId}:2`);
}
export const traits = (c: Piece) => unit(c.id).rules[c.elite].filter(r => r.kind !== 'pending');
export const reserveTrigger = (r: Rule) => r.p.conditionkey !== 'character_target_inboard'
  && (r.event === 'PREP_FIN' || r.event === 'REFRESH_SHOP' || r.event === 'GAIN');
export const hasBond = (id: string, bond: string) => unit(id).bonds.includes(bond);
export const belongs = (c: Piece, bond: string) => c.bonus === bond || hasBond(c.id, bond);
export const equipped = (c: Piece) => c.bonus !== '';
export const converted = (c: Piece) => equipped(c) && c.bonus !== orbOnly;
// 非叠层干员也能在整备区凑人数、提供盟约或作为替补，不扩大战场干员池。
export const inPool = (id: string, tool: Tool, hand = false) => tool === 'aegir'
  ? hasBond(id, aegir) : !hasBond(id, aegir) && (hand || unit(id).roles.length > 0);
export function pool(tool: Tool, query = '', bond?: string, role?: string, hand = false) {
  return units.filter(u => inPool(u.charId, tool, hand) && (!bond || u.bonds.includes(bond)) && (!role || u.roles.includes(role))
    && matchesOperatorQuery(u.search, query, u.charId));
}
export const transferOptions = (tool: Tool, id: string) => bonds.filter(b => b.recipe
  && (tool === 'aegir' || b.bondId !== aegir) && !hasBond(id, b.bondId));

export function classify(team: Piece[], reserve: Piece[] = []) {
  const harmony = team.some(c => belongs(c, 'maniShip'));
  const owned = team.concat(reserve);
  return byBond(id => {
    const bond = bondById.get(id)!;
    const members = bond.countsReserve ? owned : team;
    const count = new Set(members.filter(c => belongs(c, id)).map(c => primary(c.id))).size;
    return count && bond.core && harmony ? count + 1 : count;
  });
}
export const active = (id: string, counts: Record<string, number>) => counts[id] >= bondById.get(id)!.activeCount;
