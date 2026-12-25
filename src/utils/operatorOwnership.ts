import strongholdChessCatalogJson from '../data/strongholdChessCatalog.json';

export interface UnownedOperatorEvidence {
  /** 预设槽位原本对应的干员。 */
  name: string;
  charId: string;
  /** 本局实际填入该槽位的干员；与预设不同即表示原干员被原型等替补。 */
  substituteName: string;
  substituteCharId: string;
  chessId: string;
}

type ChessCatalogShape = {
  chess: Record<string, [string, string, string, number, boolean]>;
};

const CHESS_CATALOG = strongholdChessCatalogJson as unknown as ChessCatalogShape;

function stripChessGrade(chessId: string): string {
  return chessId.trim().replace(/_[ab]$/i, '').toLowerCase();
}

const presetByChess = new Map<string, { charId: string; name: string }>();
const presetCharIds = new Set<string>();
for (const [chessId, charId, name] of Object.values(CHESS_CATALOG.chess)) {
  if (!chessId || !charId || !name) continue;
  const cleanCharId = charId.trim().toLowerCase();
  presetByChess.set(stripChessGrade(chessId), { charId: cleanCharId, name });
  presetCharIds.add(cleanCharId);
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const asText = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

function comparableName(name: string): string {
  return name.replace(/[“”"'\s·・]/g, '').toLowerCase();
}

/**
 * 从本席编队读出“预设干员仍在场、但实际入场的是另一名干员”的槽位。
 *
 * 卫戍协议会用原型干员填补玩家未持有的预设干员；好友同名助战、已持有干员和特许干员
 * 都保留原 char_id，因此不会被误判。DIY 槽位没有预设干员映射，也不参与推断。
 */
export function detectUnownedOperatorsFromLineups(
  lineups: unknown,
  selfSeat: number | null | undefined,
): UnownedOperatorEvidence[] {
  if (!Number.isInteger(selfSeat) || selfSeat! < 1 || selfSeat! > 4) return [];
  const root = asObject(lineups);
  const lineup = asObject(root?.[selfSeat!] ?? root?.[String(selfSeat)]);
  const squad = lineup?.squad;
  if (!Array.isArray(squad)) return [];

  const found: UnownedOperatorEvidence[] = [];
  const seen = new Set<string>();
  for (const rawSlot of squad) {
    const slot = asObject(rawSlot);
    if (!slot || slot.is_banned === true || slot.isBanned === true) continue;
    const chessId = asText(slot.chess_id ?? slot.chessId);
    const actualCharId = asText(slot.char_id ?? slot.charId);
    if (!chessId || !actualCharId) continue;

    const preset = presetByChess.get(stripChessGrade(chessId));
    if (!preset || preset.charId === actualCharId.toLowerCase()) continue;
    // 历史赛季会复用棋位编号。若实际入场的是另一个常规预设干员，更像是旧目录映射，
    // 不能据此断言原槽位干员被原型替补；原型干员本身不在常规预设集合中。
    if (presetCharIds.has(actualCharId.toLowerCase())) continue;

    const actualName = asText(slot.name) || asText(slot.substitute_name ?? slot.substituteName);
    // 极少数旧快照会保留不同的内部 ID 但仍是同一名干员；名称一致时不判为未拥有。
    if (actualName && comparableName(actualName) === comparableName(preset.name)) continue;
    if (seen.has(preset.charId)) continue;
    seen.add(preset.charId);

    found.push({
      name: preset.name,
      charId: preset.charId,
      substituteName: actualName || actualCharId,
      substituteCharId: actualCharId,
      chessId,
    });
  }
  return found;
}

export function detectUnownedOperatorsFromReport(
  rawReport: unknown,
  explicitSelfSeat?: number | null,
): UnownedOperatorEvidence[] {
  const root = asObject(rawReport);
  if (!root) return [];
  const capture = asObject(root.capture);
  const candidates = [
    explicitSelfSeat,
    root.self,
    capture?.self,
    capture?.selfSeat,
  ];
  const selfSeat = candidates.find(value => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4) as number | undefined;
  return detectUnownedOperatorsFromLineups(root.lineups, selfSeat);
}

export function unownedOperatorNameSet(
  evidence: readonly UnownedOperatorEvidence[],
): Set<string> {
  return new Set(evidence.map(item => item.name).filter(Boolean));
}
