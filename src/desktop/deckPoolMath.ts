// 青逝痕 Tenkinoko 制作
/**
 * Clean-room Stronghold shared/solo deck-pool probability & comparison calculator.
 * Uses exact hypergeometric without-replacement roll probability per shop slot count.
 */

import type { DeckPoolEquip, DeckPoolOperator, DeckPoolSnapshot } from './combatTelemetry';
import chessCatalog from '../data/strongholdChessCatalog.json';
import { normalizeOperatorName } from './covenantBonds';

const upgradeCounts: Readonly<Record<string, number>> = chessCatalog.upgradeNumByCharId;
const upgradeByName = new Map<string, number>();
for (const [, id, name] of Object.values(chessCatalog.chess)) {
  if (typeof id === 'string' && typeof name === 'string' && upgradeCounts[id]) {
    upgradeByName.set(normalizeOperatorName(name), upgradeCounts[id]);
  }
}

export function getOperatorUpgradeNum(charId?: string | null, name?: string): number {
  return (charId && upgradeCounts[charId]) || upgradeByName.get(normalizeOperatorName(name ?? '')) || 3;
}

type RollProbabilities = {
  oddsReliable: true;
  singleSlotProb: number;
  perRollProb: number;
  fiveRollProb: number;
  tenRollProb: number;
} | {
  oddsReliable: false;
  singleSlotProb: null;
  perRollProb: null;
  fiveRollProb: null;
  tenRollProb: null;
};

export type OperatorRollOdds = RollProbabilities & {
  operator: DeckPoolOperator;
  unlocked: boolean;
  unlockTier: number;
  expectedRolls: number | null;
  nextTierRollProb: number | null;
  tripleDiscoverProb: number | null;
  status: 'locked' | 'empty' | 'scarce' | 'healthy' | 'unverified';
};

export interface EquipRollOdds {
  equip: DeckPoolEquip;
  unlocked: boolean;
  unlockTier: number;
  perRollProb: number;
  fiveRollProb: number;
  expectedRolls: number | null;
}

export type WishlistSummary = {
  shopLevel: number;
  charSlots: number;
  itemSlots: number;
  availablePoolCopies: number;
  availableEquipKinds: number;
  wishlistOperatorRemaining: number;
  anyWishOperatorExpectedRolls: number | null;
  nextLevelShopLevel: number | null;
  nextLevelAnyWishPerRoll: number | null;
  anyWishEquipPerRoll: number;
  operatorOdds: OperatorRollOdds[];
  equipOdds: EquipRollOdds[];
} & (
  | { oddsReliable: true; anyWishOperatorPerRoll: number; anyWishOperatorFiveRolls: number }
  | { oddsReliable: false; anyWishOperatorPerRoll: null; anyWishOperatorFiveRolls: null }
);

/**
 * Exact probability of drawing at least 1 target card out of `slots` draws
 * without replacement from a pool of `poolTotal` cards containing `targetCount` targets.
 */
export function hypergeometricAtLeastOne(poolTotal: number, targetCount: number, slots: number): number {
  if (poolTotal <= 0 || targetCount <= 0 || slots <= 0) return 0;
  if (targetCount >= poolTotal) return 1;
  const draws = Math.min(slots, poolTotal);
  if (poolTotal - targetCount < draws) return 1;
  let missProb = 1;
  for (let i = 0; i < draws; i++) {
    missProb *= (poolTotal - targetCount - i) / (poolTotal - i);
  }
  return Math.max(0, Math.min(1, 1 - missProb));
}

export function repeatedRollProb(perRollProb: number, rolls: number): number {
  if (perRollProb <= 0 || rolls <= 0) return 0;
  if (perRollProb >= 1) return 1;
  return Math.max(0, Math.min(1, 1 - (1 - perRollProb) ** rolls));
}

// 已核张数仍可展示，只有当前可刷范围内的每一行都已核实才能用作概率分母。
function poolAvailability(pool: DeckPoolSnapshot, minTier: number, maxTier: number, selfSeat?: number | null) {
  let copies = 0;
  let reliable = true;
  for (const op of pool.operators) {
    if (op.tier < minTier || op.tier > maxTier) continue;
    if (op.personalSeat != null && op.personalSeat !== selfSeat) {
      if (selfSeat == null) reliable = false;
      continue;
    }
    if (op.remaining === null) reliable = false;
    else copies += op.remaining;
  }
  return { copies, reliable };
}

export function poolCopiesUpToTier(pool: DeckPoolSnapshot, maxTier: number, selfSeat?: number | null): number {
  return poolAvailability(pool, 1, maxTier, selfSeat).copies;
}

export function poolCopiesAtExactTier(pool: DeckPoolSnapshot, tier: number, selfSeat?: number | null): number {
  return poolAvailability(pool, tier, tier, selfSeat).copies;
}

export function computeOperatorOdds(
  pool: DeckPoolSnapshot,
  op: DeckPoolOperator,
  shopLevel: number,
  selfSeat?: number | null,
): OperatorRollOdds {
  const level = Math.max(1, Math.min(6, Math.trunc(shopLevel)));
  const slots = pool.shopSlots[level]?.char ?? 4;
  const unlocked = op.tier <= level;
  if (op.remaining === null) {
    return {
      operator: op, unlocked, unlockTier: op.tier, status: 'unverified',
      oddsReliable: false, singleSlotProb: null, perRollProb: null, fiveRollProb: null, tenRollProb: null,
      expectedRolls: null, nextTierRollProb: null, tripleDiscoverProb: null,
    };
  }
  const mine = op.personalSeat == null || op.personalSeat === selfSeat;
  const current = poolAvailability(pool, 1, level, selfSeat);
  const oddsReliable = mine && current.reliable;
  const perRollProb = !oddsReliable ? null : unlocked ? hypergeometricAtLeastOne(current.copies, op.remaining, slots) : 0;
  const expectedRolls = perRollProb !== null && perRollProb > 0 ? 1 / perRollProb : null;

  const targetNextLevel = unlocked ? (level < 6 ? level + 1 : null) : op.tier;
  let nextTierRollProb: number | null = null;
  if (mine && targetNextLevel !== null) {
    const nextSlots = pool.shopSlots[targetNextLevel]?.char ?? 5;
    const next = poolAvailability(pool, 1, targetNextLevel, selfSeat);
    if (next.reliable) nextTierRollProb = hypergeometricAtLeastOne(next.copies, op.remaining, nextSlots);
  }

  // Triple promotion discovers 3 choices from tier = min(6, shopLevel + 1)
  const discoverTier = Math.min(6, level + 1);
  let tripleDiscoverProb: number | null = null;
  if (mine && op.tier === discoverTier && op.remaining > 0) {
    const exact = poolAvailability(pool, discoverTier, discoverTier, selfSeat);
    if (exact.reliable) tripleDiscoverProb = hypergeometricAtLeastOne(exact.copies, op.remaining, 3);
  }

  const status: OperatorRollOdds['status'] = !unlocked
    ? 'locked'
    : op.remaining <= 0
      ? 'empty'
      : op.remaining <= Math.max(1, Math.floor(op.totalCopies * 0.25))
        ? 'scarce'
        : 'healthy';

  return {
    operator: op,
    unlocked,
    unlockTier: op.tier,
    ...(perRollProb === null ? {
      oddsReliable: false as const, singleSlotProb: null, perRollProb: null, fiveRollProb: null, tenRollProb: null,
    } : {
      oddsReliable: true as const,
      singleSlotProb: unlocked && current.copies > 0 ? op.remaining / current.copies : 0,
      perRollProb,
      fiveRollProb: repeatedRollProb(perRollProb, 5),
      tenRollProb: repeatedRollProb(perRollProb, 10),
    }),
    expectedRolls,
    nextTierRollProb,
    tripleDiscoverProb,
    status,
  };
}

export function computeEquipOdds(
  pool: DeckPoolSnapshot,
  equip: DeckPoolEquip,
  shopLevel: number,
): EquipRollOdds {
  const level = Math.max(1, Math.min(6, Math.trunc(shopLevel)));
  const itemSlots = pool.shopSlots[level]?.item ?? 1;
  const availEquips = pool.equips.filter(eq => eq.tier >= 1 && eq.tier <= level).length;
  const unlocked = equip.tier <= level;
  const perRollProb = unlocked && availEquips > 0
    ? hypergeometricAtLeastOne(availEquips, 1, itemSlots)
    : 0;
  return {
    equip,
    unlocked,
    unlockTier: equip.tier,
    perRollProb,
    fiveRollProb: repeatedRollProb(perRollProb, 5),
    expectedRolls: perRollProb > 0 ? 1 / perRollProb : null,
  };
}

export function computeWishlistSummary(
  pool: DeckPoolSnapshot,
  shopLevel: number,
  wishCharIds: ReadonlySet<string>,
  wishTrapIds: ReadonlySet<string>,
  selfSeat?: number | null,
): WishlistSummary {
  const level = Math.max(1, Math.min(6, Math.trunc(shopLevel)));
  const charSlots = pool.shopSlots[level]?.char ?? 4;
  const itemSlots = pool.shopSlots[level]?.item ?? 1;
  const { copies: availablePoolCopies, reliable: oddsReliable } = poolAvailability(pool, 1, level, selfSeat);
  const availableEquipKinds = pool.equips.filter(eq => eq.tier >= 1 && eq.tier <= level).length;

  const wishedOps = pool.operators.filter(op => wishCharIds.has(op.charId)
    && (op.personalSeat == null || selfSeat == null || op.personalSeat === selfSeat));
  const operatorOdds = wishedOps.map(op => computeOperatorOdds(pool, op, level, selfSeat));
  const wishlistOperatorRemaining = wishedOps
    .filter(op => op.tier <= level && (op.personalSeat == null || op.personalSeat === selfSeat))
    .reduce((sum, op) => sum + (op.remaining ?? 0), 0);

  const anyWishOperatorPerRoll = oddsReliable ? hypergeometricAtLeastOne(availablePoolCopies, wishlistOperatorRemaining, charSlots) : null;
  const anyWishOperatorExpectedRolls = anyWishOperatorPerRoll !== null && anyWishOperatorPerRoll > 0 ? 1 / anyWishOperatorPerRoll : null;

  const nextLevelShopLevel = level < 6 ? level + 1 : null;
  let nextLevelAnyWishPerRoll: number | null = null;
  if (nextLevelShopLevel !== null && wishedOps.length > 0) {
    const nextSlots = pool.shopSlots[nextLevelShopLevel]?.char ?? 5;
    const next = poolAvailability(pool, 1, nextLevelShopLevel, selfSeat);
    const nextWishRem = wishedOps
      .filter(op => op.tier <= nextLevelShopLevel)
      .reduce((sum, op) => sum + (op.remaining ?? 0), 0);
    if (next.reliable) nextLevelAnyWishPerRoll = hypergeometricAtLeastOne(next.copies, nextWishRem, nextSlots);
  }

  const wishedEquips = pool.equips.filter(eq => wishTrapIds.has(eq.trapId));
  const equipOdds = wishedEquips.map(eq => computeEquipOdds(pool, eq, level));
  const unlockedWishEquipCount = wishedEquips.filter(eq => eq.tier <= level).length;
  const anyWishEquipPerRoll = availableEquipKinds > 0
    ? hypergeometricAtLeastOne(availableEquipKinds, unlockedWishEquipCount, itemSlots)
    : 0;

  return {
    shopLevel: level,
    charSlots,
    itemSlots,
    availablePoolCopies,
    availableEquipKinds,
    wishlistOperatorRemaining,
    ...(anyWishOperatorPerRoll === null ? {
      oddsReliable: false as const, anyWishOperatorPerRoll: null, anyWishOperatorFiveRolls: null,
    } : {
      oddsReliable: true as const, anyWishOperatorPerRoll, anyWishOperatorFiveRolls: repeatedRollProb(anyWishOperatorPerRoll, 5),
    }),
    anyWishOperatorExpectedRolls,
    nextLevelShopLevel,
    nextLevelAnyWishPerRoll,
    anyWishEquipPerRoll,
    operatorOdds,
    equipOdds,
  };
}
