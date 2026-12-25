// 青逝痕 Tenkinoko 制作
import type { HotUpdateState } from '../desktop/battleReports';

const STORAGE_KEY = 'prts-hot-update-prompt:v1';

export interface HotUpdatePromptRecord {
  lastDate: string;
  lastVersionKey: string;
}

export interface HotUpdatePromptDecision {
  shouldOpen: boolean;
  versionKey: string | null;
  today: string;
}

export function formatLocalDateKey(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Builds a stable identifier for the currently actionable update so a newly pushed patch
 * immediately produces a distinct key and triggers the prompt once.
 */
export function buildHotUpdatePromptKey(state: HotUpdateState | null | undefined): string | null {
  if (!state) return null;
  if (state.availableUi?.version) {
    const hashPrefix = state.availableUi.sha256 ? state.availableUi.sha256.slice(0, 12).toLowerCase() : '';
    return `ui:${state.availableUi.version}:${hashPrefix}`;
  }
  if (state.stagedUiVersion && state.activeKind !== 'pending') {
    return `ready:${state.stagedUiVersion}`;
  }
  if (state.nativeUpdate?.version) {
    return `native:${state.nativeUpdate.version}`;
  }
  return null;
}

export function readHotUpdatePromptRecord(storage?: Pick<Storage, 'getItem'> | null): HotUpdatePromptRecord | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = store?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HotUpdatePromptRecord>;
    if (typeof parsed?.lastDate === 'string' && typeof parsed?.lastVersionKey === 'string') {
      return { lastDate: parsed.lastDate, lastVersionKey: parsed.lastVersionKey };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function markHotUpdatePrompted(
  versionKey: string,
  now: Date = new Date(),
  storage?: Pick<Storage, 'setItem'> | null,
): HotUpdatePromptRecord {
  const record: HotUpdatePromptRecord = {
    lastDate: formatLocalDateKey(now),
    lastVersionKey: versionKey,
  };
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    store?.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // ignore storage errors
  }
  return record;
}

/**
 * Only auto-prompts when:
 * 1) An actionable update is available (and not currently downloading), AND
 * 2) Either it's a newly pushed version we haven't prompted for yet, OR
 *    it's the first time opening the app today (local calendar day changed).
 */
export function shouldAutoPromptHotUpdate(
  state: HotUpdateState | null | undefined,
  stored: HotUpdatePromptRecord | null,
  now: Date = new Date(),
): HotUpdatePromptDecision {
  const today = formatLocalDateKey(now);
  if (!state || state.updatesDisabled || state.status === 'downloading') {
    return { shouldOpen: false, versionKey: null, today };
  }
  const versionKey = buildHotUpdatePromptKey(state);
  if (!versionKey) {
    return { shouldOpen: false, versionKey: null, today };
  }
  const isNewlyPushed = stored?.lastVersionKey !== versionKey;
  const isFirstOpenToday = stored?.lastDate !== today;
  return {
    shouldOpen: isNewlyPushed || isFirstOpenToday,
    versionKey,
    today,
  };
}
