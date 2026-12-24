import {
  sanitizeWorkshopLineupLegacyImages,
  validLineup,
  type WorkshopLineup,
} from '../shared/lineupSchema';
import { computeLineupContentKey } from '../shared/lineupShareCode';
import { hasInlineLineupImage, isIdbImageRef, resolveLineupImageUrl } from './lineupImageStore';

const DRAFT_KEY = 'stronghold.workshop.draft.v1';
const SAVED_KEY = 'stronghold.workshop.lineups.v1';
export { SAVED_KEY as SAVED_WORKSHOP_LINEUPS_KEY };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface WorkshopDraft { lineup: WorkshopLineup; savedAt: string }

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const string = (v: unknown): v is string => typeof v === 'string';

export function parseImportedWorkshopLineupJson(json: string): WorkshopLineup {
  let value: unknown;
  try { value = JSON.parse(json); }
  catch { throw new Error('无法导入阵容：JSON 格式错误。'); }
  if (!validLineup(value)) throw new Error('无法导入阵容：版本或字段无效，请检查阶段、回合和站位数据。');
  return sanitizeWorkshopLineupLegacyImages(value).lineup;
}
export function exportWorkshopLineupJson(lineup: WorkshopLineup): string {
  try {
    if (validLineup(lineup)) return JSON.stringify(lineup, null, 2);
  } catch { /* 统一报告不可序列化的数据。 */ }
  throw new Error('无法导出阵容：阵容数据格式无效。');
}
export async function exportWorkshopLineupJsonAsync(lineup: WorkshopLineup): Promise<string> {
  if (!validLineup(lineup)) throw new Error('无法导出阵容：阵容数据格式无效。');
  let next = sanitizeWorkshopLineupLegacyImages(lineup).lineup;
  const imgUrl = next.summary.referenceImageUrl;
  if (next.summary.referenceImageSource === 'auto') {
    next = {
      ...next,
      summary: {
        build: next.summary.build,
        tempo: next.summary.tempo,
        gear: next.summary.gear,
        referenceImageUrl: '',
      },
    };
  } else if (isIdbImageRef(imgUrl)) {
    const resolved = await resolveLineupImageUrl(imgUrl);
    next = {
      ...next,
      summary: {
        ...next.summary,
        referenceImageUrl: resolved,
      },
    };
  }
  return JSON.stringify(next, null, 2);
}
export function loadWorkshopDraft(storage?: Store): WorkshopDraft | null {
  try {
    const value = JSON.parse((storage ?? localStorage).getItem(DRAFT_KEY) ?? 'null');
    return record(value) && string(value.savedAt) && validLineup(value.lineup)
      ? { savedAt: value.savedAt, lineup: sanitizeWorkshopLineupLegacyImages(value.lineup).lineup }
      : null;
  } catch { return null; }
}
export function saveWorkshopDraft(lineup: WorkshopLineup, storage?: Store): boolean {
  try {
    if (!validLineup(lineup) || hasInlineLineupImage(lineup)) return false;
    (storage ?? localStorage).setItem(DRAFT_KEY, JSON.stringify({
      lineup: sanitizeWorkshopLineupLegacyImages(lineup).lineup,
      savedAt: new Date().toISOString(),
    }));
    return true;
  } catch { return false; }
}
export function clearWorkshopDraft(storage?: Store): boolean {
  try { (storage ?? localStorage).removeItem(DRAFT_KEY); return true; }
  catch { return false; }
}
function readSaved(storage: Store): WorkshopLineup[] {
  const items: unknown = JSON.parse(storage.getItem(SAVED_KEY) ?? '[]');
  if (!Array.isArray(items) || !items.every(validLineup)) throw new Error('本地阵容库格式无效');
  return items.map(item => sanitizeWorkshopLineupLegacyImages(item).lineup);
}
export function loadSavedWorkshopLineups(storage?: Store): WorkshopLineup[] {
  try { return readSaved(storage ?? localStorage); } catch { return []; }
}
export function upsertSavedWorkshopLineup(lineup: WorkshopLineup, storage?: Store): boolean {
  try {
    if (!validLineup(lineup) || hasInlineLineupImage(lineup)) return false;
    const store = storage ?? localStorage;
    const cleaned = sanitizeWorkshopLineupLegacyImages(lineup).lineup;
    const rest = readSaved(store).filter(item => item.id !== cleaned.id);
    store.setItem(SAVED_KEY, JSON.stringify([{ ...cleaned, updatedAt: new Date().toISOString() }, ...rest]));
    return true;
  } catch { return false; }
}
export function saveWorkshopEditorLineup(lineup: WorkshopLineup, storage?: Store): boolean {
  // 先写恢复点，库写入失败时恢复原串，避免重启后误入未保存的副本。
  try {
    const store = storage ?? localStorage;
    const previous = store.getItem(DRAFT_KEY);
    if (!saveWorkshopDraft(lineup, store)) return false;
    if (upsertSavedWorkshopLineup(lineup, store)) return true;
    if (previous === null) store.removeItem(DRAFT_KEY);
    else store.setItem(DRAFT_KEY, previous);
    return false;
  } catch { return false; }
}
export function findDuplicateSavedWorkshopLineup(
  lineup: WorkshopLineup,
  storage?: Store,
): WorkshopLineup | null {
  try {
    if (!validLineup(lineup)) return null;
    const cleaned = sanitizeWorkshopLineupLegacyImages(lineup).lineup;
    const targetKey = computeLineupContentKey(cleaned);
    const saved = loadSavedWorkshopLineups(storage);
    return saved.find(item => item.id === cleaned.id || computeLineupContentKey(item) === targetKey) ?? null;
  } catch { return null; }
}
export function importSavedWorkshopLineup(
  lineup: WorkshopLineup,
  storage?: Store,
): { ok: boolean; duplicate: boolean; lineup: WorkshopLineup } {
  const existing = findDuplicateSavedWorkshopLineup(lineup, storage);
  if (existing) {
    return { ok: true, duplicate: true, lineup: existing };
  }
  const ok = upsertSavedWorkshopLineup(lineup, storage);
  return { ok, duplicate: false, lineup };
}
export function deleteSavedWorkshopLineup(id: string, storage?: Store): boolean {
  try {
    const store = storage ?? localStorage;
    store.setItem(SAVED_KEY, JSON.stringify(readSaved(store).filter(item => item.id !== id)));
    return true;
  } catch { return false; }
}
