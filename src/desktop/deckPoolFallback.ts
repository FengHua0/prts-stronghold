// 青逝痕 Tenkinoko 制作
import {
  modes, operator_pool_copies, pool_copies_by_player_count, pool_copies_by_tier, shop_equips,
} from '../../electron/prts_battle_core/stronghold_catalog.json';
import chessCatalog from '../data/strongholdChessCatalog.json';
import type { BattleReport, StrongholdChessCatalogShape } from './battleReportData';
import type { DeckPoolEquip, DeckPoolOperator, DeckPoolSnapshot, DeckPoolTierSummary } from './combatTelemetry';
import { getOperatorUpgradeNum } from './deckPoolMath';

type Mode = {
  is_single: boolean;
  capacity_unverified?: boolean;
  capacity_verified?: boolean;
  shop_slots: Record<number, { char: number; item: number; upgrade_price: number }>;
};
const modeRules = new Map<string, Mode>(Object.entries(modes));
const defaultSlots: Mode['shop_slots'] = modes.mode_multi_normal.shop_slots;
const byTier: Record<'single' | 'multi' | 'diy_personal', Record<number, number>> = pool_copies_by_tier;
const byPlayerCount: Record<number, Record<number, number>> = pool_copies_by_player_count;
const byOperator: Record<string, { single: number; multi: number }> = operator_pool_copies;

// 只取商店名单中的普通条目，保留 Python 目录顺序，不能把金装和合成专属装备当成可刷种类。
const { traps, trapMeta } = chessCatalog as unknown as StrongholdChessCatalogShape;
const shopEquips = shop_equips.map(({ identifier }) => {
  const [trapId, name] = traps[identifier];
  const [chessId, tier, , itemType, giveBondId] = trapMeta[identifier];
  return { trapId, chessId, name, tier, itemType, giveBondId };
});

function take(row: DeckPoolOperator | DeckPoolEquip, seat: number, copies: number) {
  row.takenBy[seat] = (row.takenBy[seat] ?? 0) + copies;
  row.takenTotal += copies;
}

// 对齐 MatchStats._build_deck_pool；输入是已经按战报赛季校准的席位，不能从其他席借用 DIY 映射。
export function buildDeckPoolFallback(report: BattleReport, seatCount: number): DeckPoolSnapshot | null {
  const lineups = Object.values(report.lineups);
  if (!lineups.some(lu => lu.squad.length || lu.deployed.length || lu.bench.length)) return null;

  const mode = modeRules.get(report.mode);
  const isSingle = mode?.is_single === true;
  const playerCount = isSingle ? 1 : seatCount >= 2 ? seatCount : 0;
  const kind = isSingle ? 'single' : 'multi';
  const verified = typeof mode?.is_single === 'boolean' && !mode.capacity_unverified && mode.capacity_verified !== false;
  const shopSlots: DeckPoolSnapshot['shopSlots'] = {};
  const tierSummary: DeckPoolTierSummary[] = [];
  for (let tier = 1; tier <= 6; tier++) {
    const slots = mode?.shop_slots[tier] ?? defaultSlots[tier];
    shopSlots[tier] = { char: slots.char, item: slots.item, upgradePrice: slots.upgrade_price };
    tierSummary.push({ tier, operatorKinds: 0, totalCopies: 0, takenCopies: 0, remainingCopies: 0, equipKinds: 0 });
  }

  const pool = new Map<string, DeckPoolOperator>();
  const uniqueShared = new Map<string, DeckPoolOperator | null>();
  const personalSlots = new Map<string, DeckPoolOperator>();
  function addOperator(charId: string, name: string, tier: number, personalSeat?: number, covenants: string[] = []) {
    const key = `${charId}:${tier}:${personalSeat ?? 0}`;
    const existing = pool.get(key);
    if (existing) {
      if (!existing.covenants.length) existing.covenants = covenants;
      return existing;
    }
    const totalCopies = personalSeat
      ? byTier.diy_personal[tier] ?? 0
      : byOperator[charId]?.[kind] ?? byPlayerCount[playerCount]?.[tier] ?? byTier[kind][tier];
    const op: DeckPoolOperator = {
      charId, name, tier, covenants, totalCopies, takenBy: {}, takenTotal: 0, remaining: null,
      ...(personalSeat ? { personalSeat } : {}), inShopSeats: [],
    };
    pool.set(key, op);
    return op;
  }

  for (const { seat, squad } of lineups) {
    for (const slot of squad) {
      const tier = Number(/^chess_char_([1-6])_/.exec(slot.chessId)?.[1]);
      if (!tier || slot.isBanned) continue;
      const personal = slot.chessId.includes('_diy');
      if (personal && seat !== report.self) continue;
      const op = addOperator(slot.charId, slot.name, tier, personal ? seat : undefined, slot.covenants);
      if (personal) {
        personalSlots.set(slot.chessId.replace(/_[ab]$/, ''), op);
      } else if (!uniqueShared.has(slot.charId)) {
        uniqueShared.set(slot.charId, op);
      } else if (uniqueShared.get(slot.charId) !== op) {
        uniqueShared.set(slot.charId, null);
      }
    }
  }

  function findOperator(seat: number, chessId: string, charId: string, tier: number) {
    if (chessId.includes('_diy')) {
      return seat === report.self ? personalSlots.get(chessId.replace(/_[ab]$/, '')) : undefined;
    }
    return pool.get(`${charId}:${tier}:0`) ?? uniqueShared.get(charId);
  }

  const equips = new Map<string, DeckPoolEquip>();
  for (const eq of shopEquips) {
    if (eq.giveBondId && report.bannedBonds?.includes(eq.giveBondId)) continue;
    equips.set(eq.trapId, { ...eq, takenBy: {}, takenTotal: 0, inShopSeats: [] });
    tierSummary[eq.tier - 1].equipKinds++;
  }
  for (const lu of lineups) {
    const { seat } = lu;
    if (seat in report.eliminated) continue;
    for (const piece of [...lu.deployed, ...lu.bench]) {
      const { charId, chessId, tier, name } = piece;
      let op = findOperator(seat, chessId, charId, tier);
      if (!op) {
        if (chessId.includes('_diy') || !charId || tier < 1 || tier > 6) continue;
        op = addOperator(charId, name, tier);
      }
      take(op, seat, piece.isGolden ? getOperatorUpgradeNum(op.charId, op.name) : 1);
    }
    for (const item of lu.equips) {
      const eq = equips.get(item.trapId);
      if (eq) take(eq, seat, item.isGolden ? 2 : 1);
    }
    for (const good of lu.shopGoods) {
      const row = good.kind === 'equip' ? good.trapId && equips.get(good.trapId)
        : good.charId && findOperator(seat, good.chessId ?? '', good.charId, good.tier);
      if (row && !row.inShopSeats.includes(seat)) row.inShopSeats.push(seat);
    }
  }

  const operators = [...pool.values()].sort((a, b) => a.tier - b.tier
    || (a.charId < b.charId ? -1 : a.charId > b.charId ? 1 : 0)
    || (a.personalSeat ?? 0) - (b.personalSeat ?? 0));
  for (const op of operators) {
    const summary = tierSummary[op.tier - 1];
    summary.operatorKinds++;
    summary.totalCopies += op.totalCopies;
    summary.takenCopies += op.takenTotal;
    if (verified && op.totalCopies > 0 && op.takenTotal <= op.totalCopies) {
      op.remaining = op.totalCopies - op.takenTotal;
      summary.remainingCopies += op.remaining;
    } else {
      summary.capacityUnverified = true;
    }
  }
  return { modeId: report.mode, isSingle, shopSlots, tierSummary, operators, equips: [...equips.values()] };
}
