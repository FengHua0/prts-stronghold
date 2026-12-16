// 青逝痕 Tenkinoko 制作
import { REPORT_SEATS, type BattleReport } from './battleReportData';
import { isArchivedBattleReport } from './battleReports';
import { normalizeOperatorName } from './covenantBonds';
import { computeOperatorOdds, getOperatorUpgradeNum } from './deckPoolMath';
import { isOperatorBlockedByBans, type ShopTargetEntry } from './shopTargetStore';

export type DeckPoolAlertSeverity = 'empty' | 'scarce';

export interface DeckPoolAlertPeer {
  seat: number;
  name: string;
  count: number;
}

export interface DeckPoolAlertItem {
  charId: string;
  name: string;
  tier: number;
  severity: DeckPoolAlertSeverity;
  remaining: number;
  totalCopies: number;
  perRollProb: number | null;
  fiveRollProb: number | null;
  expectedRolls: number | null;
  selfOwned: number;
  peers: DeckPoolAlertPeer[];
  reason: 'chase-gold' | 'target';
  ribbonLabel: string;
  detailLabel: string;
}

export interface ChaseGoldTargetsResult {
  chaseGold: Set<string>;
  ownedGolden: Set<string>;
}

function resolveSelfSeat(report: BattleReport | null): number | null {
  if (!report) return null;
  return report.self ?? (report.deckPool?.isSingle ? 1 : null);
}

function collectBoardNormalMaps(report: BattleReport | null): {
  byChar: Map<string, number>;
  byName: Map<string, number>;
  namesByChar: Map<string, string>;
  charsByName: Map<string, string>;
  ownedGolden: Set<string>;
} {
  const byChar = new Map<string, number>();
  const byName = new Map<string, number>();
  const namesByChar = new Map<string, string>();
  const charsByName = new Map<string, string>();
  const ownedGolden = new Set<string>();

  const selfSeat = resolveSelfSeat(report);
  const lineup = selfSeat !== null ? report?.lineups[selfSeat] : undefined;
  if (!lineup) {
    return { byChar, byName, namesByChar, charsByName, ownedGolden };
  }

  for (const unit of [...(lineup.deployed ?? []), ...(lineup.bench ?? [])]) {
    const cid = unit.charId?.trim() || '';
    const norm = normalizeOperatorName(unit.name);
    if (unit.isGolden) {
      if (cid) ownedGolden.add(cid);
      if (norm) ownedGolden.add(norm);
      continue;
    }
    if (cid) {
      byChar.set(cid, (byChar.get(cid) ?? 0) + 1);
      if (norm && !namesByChar.has(cid)) namesByChar.set(cid, norm);
    }
    if (norm) {
      byName.set(norm, (byName.get(norm) ?? 0) + 1);
      if (cid && !charsByName.has(norm)) charsByName.set(norm, cid);
    }
  }

  return { byChar, byName, namesByChar, charsByName, ownedGolden };
}

/**
 * 按普通卡合成数量判定差一精锐，已精锐的干员不重复追金。
 */
export function collectChaseGoldTargets(report: BattleReport | null): ChaseGoldTargetsResult {
  const { byChar, byName, namesByChar, charsByName, ownedGolden } = collectBoardNormalMaps(report);
  const chaseGold = new Set<string>();

  for (const [cid, count] of byChar) {
    const norm = namesByChar.get(cid);
    if (!ownedGolden.has(cid) && !ownedGolden.has(norm ?? '') && count >= Math.max(1, getOperatorUpgradeNum(cid, norm) - 1)) {
      chaseGold.add(cid);
      if (norm) chaseGold.add(norm);
    }
  }
  for (const [norm, count] of byName) {
    const cid = charsByName.get(norm);
    if (!ownedGolden.has(cid ?? '') && !ownedGolden.has(norm) && count >= Math.max(1, getOperatorUpgradeNum(cid, norm) - 1)) {
      chaseGold.add(norm);
      if (cid) chaseGold.add(cid);
    }
  }

  return { chaseGold, ownedGolden };
}

// Keep exclusions alongside the existing string keys, including across the LAN
// bridge. A resolved hold always wins over a separate wish for the same operator.
const EXCLUDE_PREFIX = 'exclude:';
const EXCLUDE_COVENANT = 'exclude-covenant:';

export function shopAlertTargetKey(entry: ShopTargetEntry): string {
  const key = entry.id || entry.name;
  return entry.mode === 'hold' ? EXCLUDE_PREFIX + key : key;
}

export function buildLanPoolTargets(entries: readonly ShopTargetEntry[], wishlist: readonly string[], suggested: readonly string[]): string[] {
  const operators = entries.filter(entry => entry.kind === 'operator');
  // 心愿单和攻略推荐也可能带回同一名留牌干员。只给他保留一个排除键。
  const held = new Set(operators.filter(entry => entry.mode === 'hold').flatMap(entry => [entry.id.trim(), entry.name.trim()]));
  const keys = new Set<string>();
  function push(raw: string) {
    const key = raw.trim();
    if (key && !held.has(key) && keys.size < 24) keys.add(key);
  }
  for (const entry of operators) push(shopAlertTargetKey(entry));
  for (const id of wishlist) push(id);
  for (const name of suggested) push(name);
  for (const entry of operators) if (entry.mode !== 'hold') push(entry.name);
  return [...keys];
}

export function shopAlertExclusions(entries: readonly ShopTargetEntry[], banned: readonly string[] = [], covenants: readonly string[] = []): string[] {
  const held = entries.filter(entry => entry.kind === 'operator' && entry.mode === 'hold');
  // Keep the first 24 keys usable even when every LAN slot is held.
  const keys = new Set(held.map(shopAlertTargetKey));
  for (const name of [...banned, ...held.map(entry => entry.name)]) if (name) keys.add(EXCLUDE_PREFIX + name);
  for (const name of covenants) if (name) keys.add(EXCLUDE_COVENANT + name);
  return [...keys];
}

export function resolveShopAlertKeys(report: BattleReport, keys: Iterable<string> = [], isLiteBrand = false, bannedCovenants: readonly string[] = []) {
  const excluded = new Set(report.bannedCharIds);
  const covenants = new Set([...(report.bannedCovenants ?? []), ...bannedCovenants]);
  for (const name of report.bannedOperators ?? []) excluded.add(normalizeOperatorName(name));
  const targets = new Set<string>();
  for (const raw of keys) {
    if (typeof raw !== 'string') continue;
    if (raw.startsWith(EXCLUDE_COVENANT)) {
      covenants.add(raw.slice(EXCLUDE_COVENANT.length));
      continue;
    }
    const blocked = raw.startsWith(EXCLUDE_PREFIX);
    if (isLiteBrand && !blocked) continue;
    const key = (blocked ? raw.slice(EXCLUDE_PREFIX.length) : raw).trim();
    if (!key) continue;
    const set = blocked ? excluded : targets;
    set.add(key);
    const norm = normalizeOperatorName(key);
    if (norm) set.add(norm);
  }
  const self = resolveSelfSeat(report);
  const squad = self == null ? undefined : report.lineups[self]?.squad;
  function isBlocked(cid: string, name: string, bonds?: readonly string[]) {
    if (excluded.has(cid) || excluded.has(name)) return true;
    const slot = squad?.find(s => cid ? s.charId === cid : normalizeOperatorName(s.name) === name);
    return Boolean(slot?.isBanned) || (covenants.size > 0 && isOperatorBlockedByBans(
      cid || name, covenants, excluded, bonds?.length ? bonds : slot?.covenants,
    ));
  }
  return { excluded, targets, isBlocked };
}

/**
 * 单一真源公共牌库告警引擎：
 * 仅在实时对局备战期（prep / special_prep）且存在目标剩余 <= 1 时返回告警；
 * 牌池充裕（remaining >= 2）、非备战期或非实时回放一律返回空数组，保持零打扰。
 */
export function computeDeckPoolAlerts(input: {
  report: BattleReport | null;
  live?: boolean;
  targetKeys?: Iterable<string>;
  bannedCovenants?: readonly string[];
  isLiteBrand?: boolean;
}): DeckPoolAlertItem[] {
  const { report, live, targetKeys, isLiteBrand = false } = input;
  if (!report || !report.deckPool || !live || isArchivedBattleReport(report)) {
    return [];
  }

  const latestRound = report.rounds.at(-1);
  const phase = (report.livePhase || latestRound?.phase || '').toLowerCase();
  if (phase !== 'prep' && phase !== 'special_prep') {
    return [];
  }

  const selfSeat = resolveSelfSeat(report);
  const selfLineup = selfSeat !== null ? report.lineups[selfSeat] : undefined;
  const liveShopLevel = (selfSeat !== null
    ? (Math.max(selfLineup?.shopLevel ?? 0, report.shopLevels?.[selfSeat] ?? 0) || undefined)
    : undefined)
    ?? Object.values(report.lineups ?? {}).find(l => l.shopLevel)?.shopLevel
    ?? 1;

  const { byChar, byName, ownedGolden } = collectBoardNormalMaps(report);
  const { chaseGold } = collectChaseGoldTargets(report);
  const { isBlocked, targets: normalizedTargets } = resolveShopAlertKeys(report, targetKeys, isLiteBrand, input.bannedCovenants);

  const alerts: DeckPoolAlertItem[] = [];

  for (const op of report.deckPool.operators) {
    if (op.personalSeat && op.personalSeat !== selfSeat) continue;
    const normName = normalizeOperatorName(op.name);
    const isChaseGold = chaseGold.has(op.charId) || (normName ? chaseGold.has(normName) : false);
    const isTarget = !isLiteBrand && (
      normalizedTargets.has(op.charId)
      || normalizedTargets.has(op.name)
      || (normName ? normalizedTargets.has(normName) : false)
    );

    if (!isChaseGold && !isTarget) continue;

    const isOwnedGolden = ownedGolden.has(op.charId) || (normName ? ownedGolden.has(normName) : false);
    if (isOwnedGolden || isBlocked(op.charId, normName, op.covenants) || op.remaining === null) continue;

    const odds = computeOperatorOdds(report.deckPool, op, liveShopLevel, selfSeat);
    if (!odds.unlocked) continue;
    if (op.remaining >= 2) continue;

    const remaining = Math.max(0, op.remaining);
    const severity: DeckPoolAlertSeverity = remaining === 0 ? 'empty' : 'scarce';
    const peers: DeckPoolAlertPeer[] = REPORT_SEATS
      .filter(s => s !== selfSeat && (op.takenBy[s] ?? 0) > 0)
      .map(s => ({
        seat: s,
        name: report.names[s]?.trim() || `${s}席`,
        count: op.takenBy[s]!,
      }));

    const boardNormalCount = Math.max(
      byChar.get(op.charId) ?? 0,
      normName ? (byName.get(normName) ?? 0) : 0,
    );
    const selfOwned = Math.max(
      selfSeat !== null ? (op.takenBy[selfSeat] ?? 0) : 0,
      boardNormalCount,
    );

    const pct = odds.oddsReliable ? `${(odds.perRollProb * 100).toFixed(1)}%` : '';
    const fivePct = odds.oddsReliable ? `${(odds.fiveRollProb * 100).toFixed(1)}%` : '';
    const peersText = peers.map(p => `${p.name}×${p.count}`).join('、');

    const ribbonLabel = severity === 'empty'
      ? `✕ ${op.name} 库空(0/${op.totalCopies})`
      : `⚠ ${op.name} 告急(余1/${op.totalCopies}${pct ? ` · ${pct}` : ''})`;

    const detailLabel = severity === 'empty'
      ? `${op.name} ${op.personalSeat ? '个人' : '公共'}池已空 (0/${op.totalCopies})${peersText ? ` · 队友持有 ${peersText}` : ''} · 建议停 D`
      : `${op.name} 牌池告急 (余1/${op.totalCopies}${pct ? ` · 单刷 ${pct} / 5刷 ${fivePct}` : ''})${peersText ? ` · 队友持有 ${peersText}` : ''}${op.personalSeat ? '' : ' · 注意防抢完'}`;

    alerts.push({
      charId: op.charId,
      name: op.name,
      tier: op.tier,
      severity,
      remaining,
      totalCopies: op.totalCopies,
      perRollProb: odds.perRollProb,
      fiveRollProb: odds.fiveRollProb,
      expectedRolls: odds.expectedRolls,
      selfOwned,
      peers,
      reason: isChaseGold ? 'chase-gold' : 'target',
      ribbonLabel,
      detailLabel,
    });
  }

  alerts.sort((a, b) => {
    const sevDiff = (a.severity === 'empty' ? 0 : 1) - (b.severity === 'empty' ? 0 : 1);
    if (sevDiff !== 0) return sevDiff;
    if (b.tier !== a.tier) return b.tier - a.tier;
    const reasonDiff = (a.reason === 'chase-gold' ? 0 : 1) - (b.reason === 'chase-gold' ? 0 : 1);
    if (reasonDiff !== 0) return reasonDiff;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });

  return alerts;
}
