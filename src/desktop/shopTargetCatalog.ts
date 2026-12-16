import { buildOperatorSearchIndex, matchesOperatorQuery } from '../data/operatorSearchAlias';
import { PACT_ALL_OPERATORS, ROMAN_TIER } from '../data/pactEncyclopedia';
import { matchCovenantsByQuery } from '../utils/tacticalLogic';
import type { BattleReport } from './battleReportData';
import { normalizeOperatorName } from './covenantBonds';
import { isOperatorBlockedByBans } from './shopTargetStore';

function operator(charId: string, name: string, tier: number, bonds: readonly string[], isAssist: boolean, isMercenary: boolean) {
  return {
    id: charId, charId, name, tier, bonds, isAssist, isMercenary,
    tierRoman: ROMAN_TIER[tier] ?? String(tier),
    searchIndex: buildOperatorSearchIndex(name, charId, bonds.join(' ')),
  };
}

export type CatalogOperatorItem = ReturnType<typeof operator>;

export function filterShopTargetOperators(items: readonly CatalogOperatorItem[], tier: number, query: string, covenant: string | null) {
  const q = query.trim();
  const matches = new Set(matchCovenantsByQuery(q));
  return items.filter(op =>
    (!tier || op.tier === tier) && (!covenant || op.bonds.includes(covenant)) &&
    (!q || matchesOperatorQuery(op.searchIndex, q, op.charId) || op.bonds.some(b => matches.has(b))));
}

function compare(a: CatalogOperatorItem, b: CatalogOperatorItem) {
  return a.tier - b.tier || Number(a.isAssist) - Number(b.isAssist) || a.name.localeCompare(b.name, 'zh-Hans-CN');
}

const baseOperators = new Map<string, CatalogOperatorItem>();
for (const op of PACT_ALL_OPERATORS) {
  if (op.isHidden || !op.charId || baseOperators.has(op.charId)) continue;
  baseOperators.set(op.charId, operator(op.charId, op.name, op.tier, op.bonds, Boolean(op.isAssist), op.triggerKind === '自选外援'));
}
const catalog = [...baseOperators.values()].sort(compare);

export function buildShopTargetCatalog(
  report: BattleReport | null | undefined,
  bannedCovSet: ReadonlySet<string>,
  bannedOpSet: ReadonlySet<string>,
) {
  const self = report?.self ?? (report?.deckPool?.isSingle ? 1 : null);
  const lineup = self === null ? undefined : report?.lineups?.[self];
  const tiers = new Map<string, number>();
  for (const u of [...(lineup?.deployed ?? []), ...(lineup?.bench ?? [])]) {
    if (u.charId && u.tier >= 1 && u.tier <= 6 && !tiers.has(u.charId)) tiers.set(u.charId, u.tier);
  }
  const seenIds = new Set(baseOperators.keys());
  const seenNames = new Set(catalog.map(o => normalizeOperatorName(o.name)).filter(Boolean));
  const dynamicCovenantsByOp = new Map<string, readonly string[]>();
  const squadBannedSet = new Set<string>();
  const otherSeatOnly = new Set<string>();
  const extras: CatalogOperatorItem[] = [];
  function add(charId: string, name: string, bonds: readonly string[], tier: number, banned = false, exactTier = false) {
    otherSeatOnly.delete(charId);
    const norm = normalizeOperatorName(name);
    for (const key of [charId, norm]) {
      if (!key) continue;
      if (banned) squadBannedSet.add(key);
      if (bonds.length && (exactTier || !dynamicCovenantsByOp.has(key))) dynamicCovenantsByOp.set(key, bonds);
    }
    if (!charId || seenIds.has(charId) || (norm && seenNames.has(norm))) return;
    seenIds.add(charId);
    if (norm) seenNames.add(norm);
    const safeTier = Math.max(1, Math.min(6, Math.trunc(tier || 5)));
    extras.push(operator(charId, name || charId, safeTier, bonds, true, safeTier >= 5));
  }
  const pool = report?.deckPool?.operators ?? [];
  for (const op of pool) {
    if (op.personalSeat != null && op.personalSeat !== self) otherSeatOnly.add(op.charId);
  }
  for (const op of pool) {
    if (op.personalSeat != null && op.personalSeat !== self) continue;
    const tier = baseOperators.get(op.charId)?.tier ?? tiers.get(op.charId);
    add(op.charId, op.name, op.covenants, op.tier, false, tier === op.tier);
  }
  for (const sq of lineup?.squad ?? []) add(sq.charId, sq.name, sq.covenants, tiers.get(sq.charId) ?? 5, sq.isBanned);

  // 与商店判定一致：本席牌池优先，其次阵容，最后才用图鉴；搜索、计数与禁选共用同一行。
  const items = extras.length ? [...catalog, ...extras].sort(compare) : catalog;
  const catalogOperators = items.filter(item => !otherSeatOnly.has(item.id)).map(item => {
    const bonds = dynamicCovenantsByOp.get(item.id) ?? dynamicCovenantsByOp.get(normalizeOperatorName(item.name));
    if (!bonds || bonds === item.bonds) return item;
    dynamicCovenantsByOp.set(item.id, bonds);
    return operator(item.id, item.name, item.tier, bonds, item.isAssist, item.isMercenary);
  });
  const blockedIds = new Set<string>();
  const counts = new Map<string, number>();
  for (const item of catalogOperators) {
    const norm = normalizeOperatorName(item.name);
    if (squadBannedSet.has(item.id) || squadBannedSet.has(norm) || bannedOpSet.has(norm)
        || isOperatorBlockedByBans(item.id, bannedCovSet, bannedOpSet, item.bonds)) {
      blockedIds.add(item.id);
      continue;
    }
    for (const bond of new Set(item.bonds)) {
      if (!bannedCovSet.has(bond)) counts.set(bond, (counts.get(bond) ?? 0) + 1);
    }
  }
  return { catalogOperators, squadBannedSet, dynamicCovenantsByOp, blockedIds, counts };
}
