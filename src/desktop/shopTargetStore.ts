// 青逝痕 Tenkinoko 制作
import { PRODUCT_BRAND } from '../brand/productBrand';
import { PACT_ALL_OPERATORS, PACT_WEAPONS, type PactOperator, type PactWeapon } from '../data/pactEncyclopedia';
import type { MetaCompGuide } from '../data/strongholdData';
import type { WorkshopLineup, WorkshopStage, WorkshopUnit } from '../shared/lineupSchema';
import { shopSceneReasonText, type ShopSceneReason } from '../shared/overlaySceneReasons';
import type { BattleReport } from './battleReportData';
import type { DeckPoolOperator } from './combatTelemetry';
import { computeOperatorOdds, getOperatorUpgradeNum } from './deckPoolMath';
import {
  hasPersistedWishlist,
  readPersistedWishlist,
  seedWishlistFromShopTargets,
  subscribeWishlistChanges,
  WISHLIST_STORAGE_PREFIX,
  writePersistedWishlist,
  type PersistedWishlist,
} from './deckWishlistStorage';

export { seedWishlistFromShopTargets };
import {
  buildStaticCompGuideTacticalBrief,
  type GuideFeaturedLoadoutItem,
} from './compGuideTacticalBrief';
import { normalizeOperatorName } from './covenantBonds';
import {
  clampCompanionOffset,
  clampCompanionScalePercent,
  clampShopOffset,
  clampShopScalePercent,
  clampUiScalePercent,
  computeEffectiveTotalSlots,
  getShopSlotCounts,
  normalizeCompanionCalibration,
  normalizeShopCalibration,
  normalizeSlotOrderMode,
  resolveVisualShopSlots,
  type CompanionCalibration,
  type OverlayAutoInsets,
  type ShopCalibration,
  type ShopSlotLayoutHint,
  type ShopSlotOrderMode,
} from './shopOverlayGeometry';

export type ShopTargetTier = 'key' | 'track' | 'hold';

export interface ShopTargetEntry {
  id: string;
  kind: 'operator' | 'equip';
  name: string;
  tier: number;
  mode: ShopTargetTier;
}

export interface ResolvedShopTargetEntry extends ShopTargetEntry {
  source: 'comp' | 'custom' | 'wishlist';
}

export interface ShopTargetPreset {
  id: string;
  name: string;
  entries: ShopTargetEntry[];
  covenants: string[];
  covenantExcludedIds?: string[];
}

export interface ShopTargetCompOverride {
  customEntries: ShopTargetEntry[];
  mutedIds: string[];
  covenants: string[];
  covenantExcludedIds?: string[];
}

export interface ShopTargetUserState {
  customEntries: ShopTargetEntry[];
  mutedIds: string[];
  covenants: string[];
  covenantExcludedIds?: string[];
  presets: ShopTargetPreset[];
  compOverrides?: Record<string, ShopTargetCompOverride>;
}

export interface ShopOverlayPrefs {
  enabled: boolean;
  uiScale: number;
  companionOffsetX: number;
  companionOffsetY: number;
  companionScale: number;
  companionLockVisible: boolean;
  shopOffsetX: number;
  shopOffsetY: number;
  shopScale: number;
  shopProtocolPriority: boolean;
  keepVisibleWhenUnfocused: boolean;
  autoTriple: boolean;
  autoTrackBoardNonGold: boolean;
  stopOnGold: boolean;
  showSubtag: boolean;
  showSubtagProb: boolean;
  suggestUpgrade: boolean;
  slotOrderMode: ShopSlotOrderMode;
  shortcut: string;
}

export type ShopOverlayMarkerTier = 'triple' | 'key' | 'track' | 'covenant' | 'hold';

export interface ShopOverlayCardMarker {
  visualSlot: number;
  kind: 'operator' | 'equip';
  name: string;
  tier: ShopOverlayMarkerTier;
  badge: string;
  subtag: string;
}

export type ShopStage = 'no-battle' | 'disabled' | 'not-prep' | 'no-shelf' | 'no-hit' | 'filtered' | 'matched';

export interface GameOverlayRenderPayload {
  matchKey: string;
  shopStage?: ShopStage;
  filteredCount?: number;
  active: boolean;
  shopMarkers: ShopOverlayCardMarker[];
  upgradeTargetLevel: number | null;
  totalSlots: number;
  uiScale: number;
  companionCalibration?: CompanionCalibration;
  companionLockVisible?: boolean;
  shopCalibration?: ShopCalibration;
}

export type OverlayClientSource = 'pc' | 'mumu' | 'ldplayer' | 'emulator' | 'none';

export type GameOverlayBlockingReason =
  | 'safe-gpu'
  | 'watcher-failed'
  | 'minimized'
  | 'no-game-window'
  | 'occluded'
  | 'prts-occluded'
  | 'unfocused'
  | 'shop-disabled'
  | 'no-shop-targets'
  | 'capture-failed'
  | 'shop-visual-hidden'
  | 'ready';

export interface GameOverlayViewportState {
  clientSource: OverlayClientSource;
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  physicalRect?: { x: number; y: number; width: number; height: number };
  avoidRects?: number[][];
  dpiScalePct?: number;
  autoInsets?: OverlayAutoInsets | null;
  shopInsets?: OverlayAutoInsets | null;
  foreground: boolean;
  prtsFocused: boolean;
  occluded: boolean;
  prtsOccluded?: boolean;
  sceneGuard?: boolean;
  scenePaused?: boolean;
  exitCovered?: boolean;
  shopUiVisible?: boolean;
  companionUiVisible?: boolean;
  dragging: boolean;
}

export type CalibrationTarget = 'left' | 'shop';
export type FrameBasis = 'edge' | 'center' | 'auto' | 'detected';
export type FrameBases = Partial<Record<CalibrationTarget, FrameBasis>>;
export type FrameAdjustments = Pick<ShopOverlayPrefs,
  'companionOffsetX' | 'companionOffsetY' | 'companionScale' | 'shopOffsetX' | 'shopOffsetY' | 'shopScale'>;

// Old shells don't own per-window calibration. Do not copy a profile back to
// localStorage: that would overwrite the user's R4 fallback on another client.
export function frameAdjustments(prefs: ShopOverlayPrefs): FrameAdjustments {
  const { companionOffsetX, companionOffsetY, companionScale, shopOffsetX, shopOffsetY, shopScale } = prefs;
  return { companionOffsetX, companionOffsetY, companionScale, shopOffsetX, shopOffsetY, shopScale };
}

export function hasDesktopAdjustment(prefs: ShopOverlayPrefs): boolean {
  return prefs.uiScale !== 100 || prefs.companionOffsetX !== 0 || prefs.companionOffsetY !== 0
    || prefs.companionScale !== 100 || prefs.shopOffsetX !== 0 || prefs.shopOffsetY !== 0 || prefs.shopScale !== 100;
}

export interface CalibrationState {
  companionPositionLocked?: boolean;
  shopPositionLocked?: boolean;
  activeCalibration?: FrameAdjustments;
  canUndoLeft?: boolean;
  canUndoShop?: boolean;
  pickTarget?: CalibrationTarget | null;
  pickId?: number;
  pickDraft?: FrameAdjustments | null;
  pickPartial?: boolean;
  pickReset?: boolean;
  pickResetSeq?: number;
  pickBases?: FrameBases;
  pickTargets?: CalibrationTarget[];
  pickAutoInsets?: Partial<Record<CalibrationTarget, OverlayAutoInsets | null>>;
  pickStandardInsets?: OverlayAutoInsets | null;
}

export type GameOverlayPrefsPatch = Partial<ShopOverlayPrefs> & Pick<CalibrationState,
  'companionPositionLocked' | 'shopPositionLocked' | 'pickTarget' | 'pickId'> & {
    confirmStandard?: boolean;
    pickAction?: 'start' | 'draft' | 'reset' | 'finish';
    pickPartial?: boolean;
    pickTargets?: CalibrationTarget[];
    pickBases?: FrameBases;
    pickResetSeq?: number;
    resetCalibration?: CalibrationTarget;
    undoCalibration?: CalibrationTarget;
    seedCalibration?: FrameAdjustments;
    expectedFrame?: { client: OverlayClientSource; width: number; height: number };
  };

export interface GameOverlayBridgeState extends CalibrationState {
  shopSceneReason?: ShopSceneReason;
  shopSlots?: number;
  waitingForTarget?: boolean;
  shopStage?: ShopStage;
  filteredCount?: number;
  drawn?: { left: number; shop: number };
  available: boolean;
  reason?: string;
  blockingReason?: GameOverlayBlockingReason;
  safeGpu: boolean;
  enabled: boolean;
  shortcut: string;
  uiScale: number;
  autoTriple: boolean;
  autoTrackBoardNonGold?: boolean;
  stopOnGold: boolean;
  showSubtag: boolean;
  showSubtagProb?: boolean;
  suggestUpgrade: boolean;
  slotOrderMode: ShopSlotOrderMode;
  shopProtocolPriority?: boolean;
  keepVisibleWhenUnfocused?: boolean;
  prefs?: ShopOverlayPrefs;
  visible: boolean;
  calibrationPending?: boolean;
  hasVisibleContent: boolean;
  hasShopContent?: boolean;
  hasCompanionContent?: boolean;
  dragging: boolean;
  foreground?: boolean;
  prtsFocused?: boolean;
  occluded?: boolean;
  prtsOccluded?: boolean;
  sceneGuard?: boolean;
  scenePaused?: boolean;
  exitCovered?: boolean;
  shopUiVisible?: boolean;
  captureBackend?: 'wgc' | 'printwindow' | 'idle' | 'unavailable' | 'warming' | 'resizing';
  blockedBy?: string;
  avoidRects?: number[][];
  shopVisualConfirmed?: boolean;
  shopVisualDegraded?: boolean;
  companionUiVisible?: boolean;
  clientSource?: OverlayClientSource;
  viewportWidth?: number;
  viewportHeight?: number;
  physicalWidth?: number;
  physicalHeight?: number;
  dpiScalePct?: number;
  autoInsets?: OverlayAutoInsets | null;
  shopInsets?: OverlayAutoInsets | null;
  bounds?: { x: number; y: number; width: number; height: number } | null;
  shortcutAvailable?: boolean;
  watcherError?: string;
}

export function describeOverlayLayers(state: GameOverlayBridgeState): string {
  const scene = state.shopSceneReason !== 'idle' && shopSceneReasonText(state.shopSceneReason);
  const left = !state.hasCompanionContent ? '左标暂无数据'
    : !state.companionUiVisible ? '左标已避让'
    : state.drawn?.left ? `左标已绘制 ${state.drawn.left} 行` : '左标等待绘制';
  const shop = state.shopStage === 'disabled' ? '商店描框已关闭'
    : state.shopStage === 'no-battle' ? '等待本局对战数据'
    : state.shopStage === 'not-prep' ? '非备战阶段'
    : state.shopStage === 'no-shelf' ? '等待本局货架'
    : state.shopStage === 'no-hit' ? '货架暂无目标商品'
    : state.shopStage === 'filtered' ? `禁选已过滤 ${state.filteredCount ?? 0} 张，其余商品未命中`
    : !state.shopUiVisible ? (scene ? `已命中目标，${scene}` : '已命中目标，等待商店画面确认')
    : state.drawn?.shop ? `商店已绘制 ${state.drawn.shop} 格` : '已命中目标，等待绘制';
  if (state.pickTarget) return state.calibrationPending ? '等待游戏窗口稳定后开始校准' : '正在校准，请按提示取点';
  const slots = state.shopSlots && [4, 5, 6].includes(state.shopSlots) ? [`货架 ${state.shopSlots} 槽`] : [];
  return [left, ...slots, shop, ...(state.avoidRects?.length ? ['已避让局部遮挡'] : [])].join(' · ');
}

export interface GameOverlayPayloadPush extends CalibrationState {
  drawSeq?: number;
  payload: GameOverlayRenderPayload | null;
  viewport?: GameOverlayViewportState | null;
  clientSource?: OverlayClientSource;
  viewportWidth?: number;
  viewportHeight?: number;
  dpiScalePct?: number;
  autoInsets?: OverlayAutoInsets | null;
  shopInsets?: OverlayAutoInsets | null;
  prefs?: ShopOverlayPrefs;
  dragging?: boolean;
  visible?: boolean;
  updatedAt?: number;
}

export interface GameOverlayBridge {
  reportDraw?(receipt: { seq: number; left: number; shop: number }): Promise<boolean>;
  getState(): Promise<GameOverlayBridgeState>;
  updatePrefs(patch: GameOverlayPrefsPatch): Promise<GameOverlayBridgeState>;
  syncPayload(payload: GameOverlayRenderPayload | null): Promise<GameOverlayBridgeState>;
  onState(callback: (state: GameOverlayBridgeState) => void): () => void;
  onPayload(callback: (push: GameOverlayPayloadPush | GameOverlayRenderPayload | null) => void): () => void;
}

export const SHOP_TARGETS_STORAGE_KEY = 'prts:shop-targets:v1';
export const SHOP_OVERLAY_PREFS_STORAGE_KEY = 'prts:shop-overlay-prefs:v1';
export const SHOP_TARGETS_CHANGE_EVENT = 'prts-shop-targets-change';
export const MAX_SHOP_TARGET_PRESETS = 4;
export const MAX_SHOP_TARGET_ENTRIES = 24;
const MAX_COMP_DERIVED_EQUIPS = 4;

export const DEFAULT_SHOP_OVERLAY_PREFS: Readonly<ShopOverlayPrefs> = Object.freeze({
  enabled: true,
  uiScale: 100,
  companionOffsetX: 0,
  companionOffsetY: 0,
  companionScale: 100,
  companionLockVisible: false,
  shopOffsetX: 0,
  shopOffsetY: 0,
  shopScale: 100,
  shopProtocolPriority: true,
  keepVisibleWhenUnfocused: true,
  autoTriple: true,
  autoTrackBoardNonGold: true,
  stopOnGold: true,
  showSubtag: true,
  showSubtagProb: true,
  suggestUpgrade: true,
  slotOrderMode: 'auto',
  shortcut: '',
});

export function getGameOverlayBridge(): GameOverlayBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const api = (window as unknown as { electronAPI?: { gameOverlay?: GameOverlayBridge } }).electronAPI;
  return api?.gameOverlay;
}

// Subscribe before requesting the initial snapshot. A late reply must never
// overwrite a newer native lock, geometry, or visibility push.
export function subscribeGameOverlayState(
  bridge: Pick<GameOverlayBridge, 'onState' | 'onPayload' | 'getState'>,
  apply: (state: GameOverlayBridgeState) => void,
  onPayload?: Parameters<GameOverlayBridge['onPayload']>[0],
): () => void {
  let awaitingInitial = true;
  const offState = bridge.onState(state => {
    awaitingInitial = false;
    apply(state);
  });
  const offPayload = onPayload && bridge.onPayload(push => {
    if (push && 'viewport' in push && 'shopInsets' in push) awaitingInitial = false;
    onPayload(push);
  });
  void bridge.getState().then(state => {
    if (awaitingInitial) apply(state);
  }).catch(() => {});
  return () => {
    awaitingInitial = false;
    offPayload?.();
    offState();
  };
}

// ---------- Static Catalog Indexes (lightweight; never imports operatorReference.json) ----------

export const cleanEquipName = (raw: string): string =>
  raw.replace(/★$/g, '').replace(/[“”"'「」\s]/g, '').trim();

const OP_BY_CHAR_ID = new Map<string, PactOperator>();
const OP_BY_NORM_NAME = new Map<string, PactOperator>();
for (const op of PACT_ALL_OPERATORS) {
  if (op.charId && !OP_BY_CHAR_ID.has(op.charId)) OP_BY_CHAR_ID.set(op.charId, op);
  const norm = normalizeOperatorName(op.name);
  if (norm && !OP_BY_NORM_NAME.has(norm)) OP_BY_NORM_NAME.set(norm, op);
}

const WEAPON_BY_TRAP_ID = new Map<string, PactWeapon>();
const WEAPON_BY_CLEAN_NAME = new Map<string, PactWeapon>();
for (const weapon of PACT_WEAPONS) {
  if (weapon.trapId && !WEAPON_BY_TRAP_ID.has(weapon.trapId)) WEAPON_BY_TRAP_ID.set(weapon.trapId, weapon);
  const clean = cleanEquipName(weapon.name);
  if (clean) {
    const existing = WEAPON_BY_CLEAN_NAME.get(clean);
    if (!existing || (existing.name.endsWith('★') && !weapon.name.endsWith('★'))) {
      WEAPON_BY_CLEAN_NAME.set(clean, weapon);
    }
  }
}

const WEAPONS_LONGEST_FIRST: readonly { cleanName: string; weapon: PactWeapon }[] = [...WEAPON_BY_CLEAN_NAME.entries()]
  .map(([cleanName, weapon]) => ({ cleanName, weapon }))
  .sort((a, b) => b.cleanName.length - a.cleanName.length);

export function extractCanonicalEquipNamesFromTexts(texts: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawText of texts) {
    if (!rawText) continue;
    const directClean = cleanEquipName(rawText);
    const exactWeapon = directClean ? WEAPON_BY_CLEAN_NAME.get(directClean) : undefined;
    if (exactWeapon) {
      if (!exactWeapon.hideInShop && !seen.has(directClean)) {
        seen.add(directClean);
        out.push(exactWeapon.name.replace(/★$/, '').trim());
      }
      continue;
    }
    let remaining = rawText;
    for (const { cleanName, weapon } of WEAPONS_LONGEST_FIRST) {
      if (!remaining.includes(cleanName)) continue;
      remaining = remaining.replaceAll(cleanName, ' '.repeat(cleanName.length));
      if (weapon.hideInShop || seen.has(cleanName)) continue;
      seen.add(cleanName);
      out.push(weapon.name.replace(/★$/, '').trim());
    }
  }
  return out;
}

const ROMAN_TO_TIER: Readonly<Record<string, number>> = {
  I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6,
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6,
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6,
};

function parseTierNumber(raw?: string | number | null, fallback = 1): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(1, Math.min(6, Math.trunc(raw)));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase();
    if (Object.hasOwn(ROMAN_TO_TIER, trimmed)) return ROMAN_TO_TIER[trimmed];
    const m = /([1-6]|VI|IV|V|III|II|I|[一二三四五六])/.exec(trimmed);
    if (m && Object.hasOwn(ROMAN_TO_TIER, m[1])) return ROMAN_TO_TIER[m[1]];
  }
  return fallback;
}

function resolveCatalogOperator(nameOrId: string): PactOperator | undefined {
  if (!nameOrId) return undefined;
  const byId = OP_BY_CHAR_ID.get(nameOrId);
  if (byId) return byId;
  const norm = normalizeOperatorName(nameOrId);
  return norm ? OP_BY_NORM_NAME.get(norm) : undefined;
}

function resolveCatalogWeapon(trapIdOrName: string): PactWeapon | undefined {
  if (!trapIdOrName) return undefined;
  const byId = WEAPON_BY_TRAP_ID.get(trapIdOrName);
  if (byId) return byId;
  const clean = cleanEquipName(trapIdOrName);
  return clean ? WEAPON_BY_CLEAN_NAME.get(clean) : undefined;
}

// ---------- Normalization & Local Persistence ----------

function normalizeTargetTier(raw: unknown): ShopTargetTier {
  if (raw === 'key' || raw === 'hold') return raw;
  return 'track';
}

function sanitizeTargetEntry(raw: unknown): ShopTargetEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind === 'equip' ? 'equip' : 'operator';
  const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 80) : '';
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
  if (!id && !name) return null;
  const tier = parseTierNumber(typeof obj.tier === 'number' || typeof obj.tier === 'string' ? obj.tier : 1, 1);
  return {
    id: id || (kind === 'operator' ? normalizeOperatorName(name) : cleanEquipName(name)),
    kind,
    name: name || id,
    tier,
    mode: normalizeTargetTier(obj.mode),
  };
}

function dedupeTargetEntries(entries: readonly ShopTargetEntry[], limit = MAX_SHOP_TARGET_ENTRIES): ShopTargetEntry[] {
  const out: ShopTargetEntry[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.id}`;
    if (!entry.id || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizePreset(raw: unknown): ShopTargetPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : '';
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 32) : '';
  if (!id || !name) return null;
  const entries = Array.isArray(obj.entries)
    ? dedupeTargetEntries(obj.entries.flatMap(item => sanitizeTargetEntry(item) ?? []), MAX_SHOP_TARGET_ENTRIES)
    : [];
  const covenants = Array.isArray(obj.covenants)
    ? [...new Set(obj.covenants.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map(c => c.trim()))]
    : [];
  const covenantExcludedIds = Array.isArray(obj.covenantExcludedIds)
    ? [...new Set(obj.covenantExcludedIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 200)
    : [];
  return covenantExcludedIds.length > 0
    ? { id, name, entries, covenants, covenantExcludedIds }
    : { id, name, entries, covenants };
}

export function createEmptyShopTargetUserState(): ShopTargetUserState {
  return {
    customEntries: [],
    mutedIds: [],
    covenants: [],
    presets: [],
  };
}

export function normalizeShopTargetUserState(raw: unknown): ShopTargetUserState {
  if (!raw || typeof raw !== 'object') return createEmptyShopTargetUserState();
  const obj = raw as Record<string, unknown>;
  const customEntries = Array.isArray(obj.customEntries)
    ? dedupeTargetEntries(obj.customEntries.flatMap(item => sanitizeTargetEntry(item) ?? []), MAX_SHOP_TARGET_ENTRIES)
    : [];
  const mutedIds = Array.isArray(obj.mutedIds)
    ? [...new Set(obj.mutedIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 48)
    : [];
  const covenants = Array.isArray(obj.covenants)
    ? [...new Set(obj.covenants.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 12)
    : [];
  const covenantExcludedIds = Array.isArray(obj.covenantExcludedIds)
    ? [...new Set(obj.covenantExcludedIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 200)
    : [];
  const presets = Array.isArray(obj.presets)
    ? obj.presets.flatMap(item => sanitizePreset(item) ?? []).slice(0, MAX_SHOP_TARGET_PRESETS)
    : [];
  const rawOverrides = obj.compOverrides && typeof obj.compOverrides === 'object' && !Array.isArray(obj.compOverrides)
    ? (obj.compOverrides as Record<string, unknown>)
    : null;
  let compOverrides: Record<string, ShopTargetCompOverride> | undefined;
  if (rawOverrides) {
    const cleanOverrides: Record<string, ShopTargetCompOverride> = {};
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(rawOverrides)) {
      if (count >= 24) break;
      const compKey = rawKey.trim().slice(0, 80);
      if (!compKey || !rawVal || typeof rawVal !== 'object') continue;
      const ov = rawVal as Record<string, unknown>;
      const ovEntries = Array.isArray(ov.customEntries)
        ? dedupeTargetEntries(ov.customEntries.flatMap(item => sanitizeTargetEntry(item) ?? []), MAX_SHOP_TARGET_ENTRIES)
        : [];
      const ovMuted = Array.isArray(ov.mutedIds)
        ? [...new Set(ov.mutedIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 48)
        : [];
      const ovCovs = Array.isArray(ov.covenants)
        ? [...new Set(ov.covenants.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 12)
        : [];
      const ovCovExcluded = Array.isArray(ov.covenantExcludedIds)
        ? [...new Set(ov.covenantExcludedIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map(s => s.trim()))].slice(0, 200)
        : [];
      if (ovEntries.length > 0 || ovMuted.length > 0 || ovCovs.length > 0 || ovCovExcluded.length > 0) {
        cleanOverrides[compKey] = {
          customEntries: ovEntries,
          mutedIds: ovMuted,
          covenants: ovCovs,
          ...(ovCovExcluded.length > 0 ? { covenantExcludedIds: ovCovExcluded } : {}),
        };
        count++;
      }
    }
    if (count > 0) compOverrides = cleanOverrides;
  }
  return {
    customEntries,
    mutedIds,
    covenants,
    ...(covenantExcludedIds.length > 0 ? { covenantExcludedIds } : {}),
    presets,
    ...(compOverrides ? { compOverrides } : {}),
  };
}

export function normalizeShopOverlayPrefs(
  raw: unknown,
  fallback: ShopOverlayPrefs = DEFAULT_SHOP_OVERLAY_PREFS,
): ShopOverlayPrefs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawShortcut = typeof src.shortcut === 'string'
    ? src.shortcut.trim().slice(0, 48)
    : fallback.shortcut;
  const shortcut = rawShortcut === 'Alt+S' ? '' : rawShortcut;
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : fallback.enabled,
    uiScale: clampUiScalePercent(typeof src.uiScale === 'number' ? src.uiScale : fallback.uiScale),
    companionOffsetX: clampCompanionOffset(
      typeof src.companionOffsetX === 'number' ? src.companionOffsetX : fallback.companionOffsetX,
    ),
    companionOffsetY: clampCompanionOffset(
      typeof src.companionOffsetY === 'number' ? src.companionOffsetY : fallback.companionOffsetY,
    ),
    companionScale: clampCompanionScalePercent(
      typeof src.companionScale === 'number' ? src.companionScale : fallback.companionScale,
    ),
    companionLockVisible: typeof src.companionLockVisible === 'boolean'
      ? src.companionLockVisible
      : fallback.companionLockVisible,
    shopOffsetX: clampShopOffset(
      typeof src.shopOffsetX === 'number' ? src.shopOffsetX : fallback.shopOffsetX,
    ),
    shopOffsetY: clampShopOffset(
      typeof src.shopOffsetY === 'number' ? src.shopOffsetY : fallback.shopOffsetY,
    ),
    shopScale: clampShopScalePercent(
      typeof src.shopScale === 'number' ? src.shopScale : fallback.shopScale,
    ),
    shopProtocolPriority: typeof src.shopProtocolPriority === 'boolean'
      ? src.shopProtocolPriority
      : fallback.shopProtocolPriority,
    keepVisibleWhenUnfocused: typeof src.keepVisibleWhenUnfocused === 'boolean'
      ? src.keepVisibleWhenUnfocused
      : fallback.keepVisibleWhenUnfocused,
    autoTriple: typeof src.autoTriple === 'boolean' ? src.autoTriple : fallback.autoTriple,
    autoTrackBoardNonGold: typeof src.autoTrackBoardNonGold === 'boolean'
      ? src.autoTrackBoardNonGold
      : fallback.autoTrackBoardNonGold,
    stopOnGold: typeof src.stopOnGold === 'boolean' ? src.stopOnGold : fallback.stopOnGold,
    showSubtag: typeof src.showSubtag === 'boolean' ? src.showSubtag : fallback.showSubtag,
    showSubtagProb: typeof src.showSubtagProb === 'boolean' ? src.showSubtagProb : fallback.showSubtagProb,
    suggestUpgrade: typeof src.suggestUpgrade === 'boolean' ? src.suggestUpgrade : fallback.suggestUpgrade,
    slotOrderMode: src.slotOrderMode !== undefined
      ? normalizeSlotOrderMode(src.slotOrderMode)
      : fallback.slotOrderMode,
    shortcut,
  };
}

export function dispatchShopTargetsChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(SHOP_TARGETS_CHANGE_EVENT));
  } catch {
    // ignore in minimal environments
  }
}

let userStateCache: { storageRef: Storage | null; raw: string | null; parsed: ShopTargetUserState } | null = null;
let localPrefsCache: { storageRef: Storage | null; raw: string | null; parsed: ShopOverlayPrefs } | null = null;

export function readShopTargetUserState(): ShopTargetUserState {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SHOP_TARGETS_STORAGE_KEY);
      if (userStateCache && userStateCache.storageRef === localStorage && userStateCache.raw === raw) {
        return userStateCache.parsed;
      }
      const parsed = raw ? normalizeShopTargetUserState(JSON.parse(raw)) : createEmptyShopTargetUserState();
      userStateCache = { storageRef: localStorage, raw, parsed };
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return createEmptyShopTargetUserState();
}

export function writeShopTargetUserState(next: ShopTargetUserState): ShopTargetUserState {
  const clean = normalizeShopTargetUserState(next);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = JSON.stringify(clean);
      localStorage.setItem(SHOP_TARGETS_STORAGE_KEY, raw);
      userStateCache = { storageRef: localStorage, raw, parsed: clean };
    }
  } catch {
    userStateCache = null;
  }
  dispatchShopTargetsChanged();
  return clean;
}

export function readLocalShopOverlayPrefs(): ShopOverlayPrefs {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SHOP_OVERLAY_PREFS_STORAGE_KEY);
      if (localPrefsCache && localPrefsCache.storageRef === localStorage && localPrefsCache.raw === raw) {
        return localPrefsCache.parsed;
      }
      const parsed = raw
        ? normalizeShopOverlayPrefs(JSON.parse(raw), DEFAULT_SHOP_OVERLAY_PREFS)
        : { ...DEFAULT_SHOP_OVERLAY_PREFS };
      localPrefsCache = { storageRef: localStorage, raw, parsed };
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_SHOP_OVERLAY_PREFS };
}

export function writeLocalShopOverlayPrefs(patch: Partial<ShopOverlayPrefs>): ShopOverlayPrefs {
  const current = readLocalShopOverlayPrefs();
  const next = normalizeShopOverlayPrefs({ ...current, ...patch }, current);
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = JSON.stringify(next);
      localStorage.setItem(SHOP_OVERLAY_PREFS_STORAGE_KEY, raw);
      localPrefsCache = { storageRef: localStorage, raw, parsed: next };
    }
  } catch {
    localPrefsCache = null;
  }
  dispatchShopTargetsChanged();
  return next;
}

export function subscribeShopTargets(onChange: () => void): () => void {
  if (typeof window === 'undefined') {
    return subscribeWishlistChanges(onChange);
  }
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === SHOP_TARGETS_STORAGE_KEY) {
      userStateCache = null;
    }
    if (!ev.key || ev.key === SHOP_OVERLAY_PREFS_STORAGE_KEY) {
      localPrefsCache = null;
    }
    if (
      !ev.key
      || ev.key === SHOP_TARGETS_STORAGE_KEY
      || ev.key === SHOP_OVERLAY_PREFS_STORAGE_KEY
      || ev.key.startsWith(WISHLIST_STORAGE_PREFIX)
    ) {
      onChange();
    }
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(SHOP_TARGETS_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(SHOP_TARGETS_CHANGE_EVENT, onChange);
  };
}

// ---------- Bidirectional Sync with BattleReportDeckPool Wishlist ----------

export interface WishlistSyncOptions {
  addEntry?: Pick<ShopTargetEntry, 'id' | 'kind'>;
  addEntries?: readonly Pick<ShopTargetEntry, 'id' | 'kind'>[];
  removeEntry?: Pick<ShopTargetEntry, 'id' | 'kind'>;
  replaceWithEntries?: readonly Pick<ShopTargetEntry, 'id' | 'kind'>[];
  setMode?: { id: string; kind: 'operator' | 'equip'; mode: ShopTargetTier };
  clearAll?: boolean;
}

export function syncWishlistWithShopTargets(
  matchKey: string | undefined | null,
  options: WishlistSyncOptions,
): PersistedWishlist | null {
  if (!matchKey || matchKey === 'none') return null;

  if (options.clearAll) {
    const empty: PersistedWishlist = { chars: [], traps: [] };
    writePersistedWishlist(matchKey, empty);
    return empty;
  }

  if (options.replaceWithEntries) {
    const chars = [...new Set(
      options.replaceWithEntries.filter(e => e.kind === 'operator' && e.id).map(e => e.id),
    )];
    const traps = [...new Set(
      options.replaceWithEntries.filter(e => e.kind === 'equip' && e.id).map(e => e.id),
    )];
    const next: PersistedWishlist = { chars, traps };
    writePersistedWishlist(matchKey, next);
    return next;
  }

  const current = readPersistedWishlist(matchKey, true);
  let chars = [...current.chars];
  let traps = [...current.traps];
  const modes: Record<string, ShopTargetTier> = { ...(current.modes ?? {}) };
  let changed = false;

  const toAdd = [
    ...(options.addEntry ? [options.addEntry] : []),
    ...(options.addEntries ?? []),
  ];
  for (const item of toAdd) {
    if (!item.id) continue;
    if (item.kind === 'operator') {
      if (!chars.includes(item.id)) {
        chars.push(item.id);
        changed = true;
      }
    } else if (!traps.includes(item.id)) {
      traps.push(item.id);
      changed = true;
    }
  }

  if (options.removeEntry?.id) {
    const remId = options.removeEntry.id;
    if (options.removeEntry.kind === 'operator') {
      const filtered = chars.filter(id => id !== remId);
      if (filtered.length !== chars.length) {
        chars = filtered;
        changed = true;
      }
    } else {
      const filtered = traps.filter(id => id !== remId);
      if (filtered.length !== traps.length) {
        traps = filtered;
        changed = true;
      }
    }
    if (Object.hasOwn(modes, remId)) {
      delete modes[remId];
      changed = true;
    }
  }

  if (options.setMode?.id) {
    const { id, kind, mode } = options.setMode;
    if (kind === 'operator') {
      if (!chars.includes(id)) {
        chars.push(id);
        changed = true;
      }
    } else if (!traps.includes(id)) {
      traps.push(id);
      changed = true;
    }
    const cleanMode = kind === 'equip' && mode === 'hold' ? 'track' : mode;
    if (cleanMode === 'track') {
      if (Object.hasOwn(modes, id)) {
        delete modes[id];
        changed = true;
      }
    } else if (modes[id] !== cleanMode) {
      modes[id] = cleanMode;
      changed = true;
    }
  }

  const hasModes = Object.keys(modes).length > 0;
  const next: PersistedWishlist = {
    chars,
    traps,
    ...(hasModes ? { modes } : {}),
  };
  if (changed) {
    writePersistedWishlist(matchKey, next);
  }
  return next;
}

// seedWishlistFromShopTargets is defined in & re-exported from ./deckWishlistStorage.ts

export function onDeckPoolToggleWish(
  kind: 'operator' | 'equip',
  id: string,
  name: string,
  tier: number,
  added: boolean,
  optionsOrCompId?: string | {
    compId?: string;
    compTargetIds?: ReadonlySet<string> | readonly string[];
    matchKey?: string;
  },
): ShopTargetUserState {
  const cleanId = id.trim();
  const cleanName = (name || cleanId).trim();
  const state = readShopTargetUserState();
  if (!cleanId && !cleanName) return state;

  const opts = typeof optionsOrCompId === 'string'
    ? { compId: optionsOrCompId }
    : (optionsOrCompId ?? {});
  const compId = opts.compId?.trim() || '';
  const compSet = opts.compTargetIds
    ? (opts.compTargetIds instanceof Set ? opts.compTargetIds : new Set(opts.compTargetIds))
    : null;
  const candidate = {
    id: cleanId,
    kind,
    name: cleanName,
    tier: parseTierNumber(tier, 1),
  };

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    if (added) {
      const nextMuted = ov.mutedIds.filter(m => m !== cleanId);
      const isAlreadyCompDerived = Boolean(cleanId && compSet?.has(cleanId));
      const existsInCustom = ov.customEntries.some(e => entryMatchesTarget(e, candidate));
      let nextCustom = ov.customEntries;
      if (!isAlreadyCompDerived && !existsInCustom) {
        nextCustom = dedupeTargetEntries([
          ...ov.customEntries,
          { ...candidate, mode: 'track' },
        ]);
      }
      if (nextMuted.length === ov.mutedIds.length && nextCustom === ov.customEntries) {
        return state;
      }
      return writeShopTargetUserState(withCompTargetOverride(state, compId, {
        ...ov,
        mutedIds: nextMuted,
        customEntries: nextCustom,
      }));
    }

    const nextCustom = ov.customEntries.filter(e => !entryMatchesTarget(e, candidate));
    const shouldMute = Boolean(cleanId && (!compSet || compSet.has(cleanId)) && !ov.mutedIds.includes(cleanId));
    const nextMuted = shouldMute ? [...ov.mutedIds, cleanId] : ov.mutedIds;
    if (nextCustom.length === ov.customEntries.length && nextMuted.length === ov.mutedIds.length) {
      return state;
    }
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      customEntries: nextCustom,
      mutedIds: nextMuted,
    }));
  }

  // Freestyle / Lite mode: per-match wishlist holds one-match stars; never pollute permanent customEntries on add
  if (added) {
    if (!cleanId || !state.mutedIds.includes(cleanId)) return state;
    return writeShopTargetUserState({
      ...state,
      mutedIds: state.mutedIds.filter(m => m !== cleanId),
    });
  }

  const nextCustom = state.customEntries.filter(e => !entryMatchesTarget(e, candidate));
  const shouldMute = Boolean(cleanId && compSet?.has(cleanId) && !state.mutedIds.includes(cleanId));
  const nextMuted = shouldMute ? [...state.mutedIds, cleanId] : state.mutedIds;

  if (nextCustom.length === state.customEntries.length && nextMuted.length === state.mutedIds.length) {
    return state;
  }
  return writeShopTargetUserState({
    ...state,
    customEntries: nextCustom,
    mutedIds: nextMuted,
  });
}

export function onDeckPoolBatchAddWish(
  items: readonly Pick<ShopTargetEntry, 'kind' | 'id' | 'name' | 'tier'>[],
  options?: {
    compId?: string;
    compTargetIds?: ReadonlySet<string> | readonly string[];
    matchKey?: string;
  },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  if (!items.length) return state;

  const compId = options?.compId?.trim() || '';
  const compSet = options?.compTargetIds
    ? (options.compTargetIds instanceof Set ? options.compTargetIds : new Set(options.compTargetIds))
    : null;

  const cleanCandidates = items
    .map(item => ({
      id: item.id.trim(),
      kind: item.kind,
      name: (item.name || item.id).trim(),
      tier: parseTierNumber(item.tier, 1),
    }))
    .filter(c => Boolean(c.id || c.name));
  if (!cleanCandidates.length) return state;

  const candidateIds = new Set(cleanCandidates.map(c => c.id).filter(Boolean));

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const nextMuted = ov.mutedIds.filter(m => !candidateIds.has(m));
    const nextCustom = [...ov.customEntries];
    let customChanged = false;
    for (const candidate of cleanCandidates) {
      const isAlreadyCompDerived = Boolean(candidate.id && compSet?.has(candidate.id));
      const existsInCustom = nextCustom.some(e => entryMatchesTarget(e, candidate));
      if (!isAlreadyCompDerived && !existsInCustom) {
        nextCustom.push({ ...candidate, mode: 'track' });
        customChanged = true;
      }
    }
    if (nextMuted.length === ov.mutedIds.length && !customChanged) {
      return state;
    }
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      mutedIds: nextMuted,
      customEntries: dedupeTargetEntries(nextCustom, MAX_SHOP_TARGET_ENTRIES),
    }));
  }

  // Freestyle / Lite mode: un-mute any muted IDs in a single write (per-match wishlist handles one-match stars)
  const nextMuted = state.mutedIds.filter(m => !candidateIds.has(m));
  if (nextMuted.length === state.mutedIds.length) {
    return state;
  }
  return writeShopTargetUserState({
    ...state,
    mutedIds: nextMuted,
  });
}

export function onDeckPoolClearAllWish(
  compOrOptions?:
    | string
    | ReadonlySet<string>
    | readonly string[]
    | {
        compId?: string;
        compTargetIds?: ReadonlySet<string> | readonly string[];
      },
  currentCompEntries?: readonly Pick<ShopTargetEntry, 'id'>[] | ReadonlySet<string> | readonly string[],
): ShopTargetUserState {
  const state = readShopTargetUserState();

  const extractIds = (
    src?: readonly Pick<ShopTargetEntry, 'id'>[] | ReadonlySet<string> | readonly string[],
  ): string[] => {
    if (!src) return [];
    const list = src instanceof Set ? [...src] : [...src];
    return list
      .map(item => (typeof item === 'string' ? item : item?.id ?? ''))
      .map(id => id.trim())
      .filter(Boolean);
  };

  let compId = '';
  let targetIds: string[] = [];
  if (typeof compOrOptions === 'string') {
    compId = compOrOptions.trim();
    targetIds = extractIds(currentCompEntries);
  } else if (
    compOrOptions
    && typeof compOrOptions === 'object'
    && !(compOrOptions instanceof Set)
    && !Array.isArray(compOrOptions)
  ) {
    const opts = compOrOptions as { compId?: string; compTargetIds?: ReadonlySet<string> | readonly string[] };
    compId = opts.compId?.trim() || '';
    targetIds = extractIds(opts.compTargetIds ?? currentCompEntries);
  } else if (compOrOptions) {
    targetIds = extractIds(compOrOptions as ReadonlySet<string> | readonly string[]);
  }

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const extraMuted = targetIds.filter(id => !ov.mutedIds.includes(id));
    const nextMuted = extraMuted.length > 0 ? [...ov.mutedIds, ...extraMuted] : ov.mutedIds;
    if (ov.customEntries.length === 0 && extraMuted.length === 0) {
      return state;
    }
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      customEntries: [],
      mutedIds: nextMuted,
    }));
  }

  const extraMuted = targetIds.filter(id => !state.mutedIds.includes(id));
  const nextMuted = extraMuted.length > 0 ? [...state.mutedIds, ...extraMuted] : state.mutedIds;
  if (state.customEntries.length === 0 && extraMuted.length === 0) {
    return state;
  }
  return writeShopTargetUserState({
    ...state,
    customEntries: [],
    mutedIds: nextMuted,
  });
}

// ---------- High-Level Mutations ----------

export function nextShopTargetTier(mode: ShopTargetTier, kind: 'operator' | 'equip' = 'operator'): ShopTargetTier {
  if (mode === 'track') return 'key';
  if (mode === 'key') return kind === 'operator' ? 'hold' : 'track';
  return 'track';
}

function entryMatchesTarget(a: Pick<ShopTargetEntry, 'id' | 'kind' | 'name'>, b: Pick<ShopTargetEntry, 'id' | 'kind' | 'name'>): boolean {
  if (a.kind !== b.kind) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.kind === 'operator') {
    const na = normalizeOperatorName(a.name);
    const nb = normalizeOperatorName(b.name);
    return Boolean(na && nb && na === nb);
  }
  const ca = cleanEquipName(a.name);
  const cb = cleanEquipName(b.name);
  return Boolean(ca && cb && ca === cb);
}

function getCompTargetOverride(state: ShopTargetUserState, compId: string): ShopTargetCompOverride {
  const existing = state.compOverrides?.[compId];
  if (!existing) {
    return { customEntries: [], mutedIds: [], covenants: [], covenantExcludedIds: [] };
  }
  return {
    customEntries: existing.customEntries,
    mutedIds: existing.mutedIds,
    covenants: existing.covenants,
    covenantExcludedIds: existing.covenantExcludedIds ?? [],
  };
}

function withCompTargetOverride(
  state: ShopTargetUserState,
  compId: string,
  override: ShopTargetCompOverride,
): ShopTargetUserState {
  const nextOverrides: Record<string, ShopTargetCompOverride> = { ...(state.compOverrides ?? {}) };
  const cleanExcluded = (override.covenantExcludedIds ?? []).filter(Boolean);
  if (
    override.customEntries.length === 0
    && override.mutedIds.length === 0
    && override.covenants.length === 0
    && cleanExcluded.length === 0
  ) {
    delete nextOverrides[compId];
  } else {
    nextOverrides[compId] = {
      customEntries: override.customEntries,
      mutedIds: override.mutedIds,
      covenants: override.covenants,
      ...(cleanExcluded.length > 0 ? { covenantExcludedIds: cleanExcluded } : {}),
    };
  }
  return {
    ...state,
    compOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
  };
}

export function readActiveCovenantExcludedIds(
  state: ShopTargetUserState,
  compId?: string | null,
): readonly string[] {
  const cleanId = compId?.trim() || '';
  if (cleanId) {
    return state.compOverrides?.[cleanId]?.covenantExcludedIds ?? [];
  }
  return state.covenantExcludedIds ?? [];
}

export interface OperatorCovenantCoverage {
  /** First active non-banned covenant covering this operator, or null if none / banned */
  covenant: string | null;
  /** True when covered by an active covenant and NOT explicitly excluded */
  active: boolean;
  /** True when covered by an active covenant and explicitly excluded by user */
  excluded: boolean;
}

export function resolveOperatorCovenantCoverage(
  op: { id: string; charId?: string; name: string; bonds: readonly string[] },
  activeCovenants: readonly string[],
  bannedCovSet: ReadonlySet<string>,
  bannedOpSet: ReadonlySet<string>,
  excludedSet: ReadonlySet<string>,
  isBannedOverride?: boolean,
): OperatorCovenantCoverage {
  if (!activeCovenants.length || !op.bonds.length) {
    return { covenant: null, active: false, excluded: false };
  }
  const banned = isBannedOverride !== undefined
    ? isBannedOverride
    : isOperatorBlockedByBans(op.charId || op.id || op.name, bannedCovSet, bannedOpSet, op.bonds);
  if (banned) {
    return { covenant: null, active: false, excluded: false };
  }
  const matched = activeCovenants.find(c => Boolean(c) && !bannedCovSet.has(c) && op.bonds.includes(c)) ?? null;
  if (!matched) {
    return { covenant: null, active: false, excluded: false };
  }
  const norm = normalizeOperatorName(op.name);
  const excluded = excludedSet.has(op.id)
    || Boolean(op.charId && excludedSet.has(op.charId))
    || Boolean(norm && excludedSet.has(norm));
  return {
    covenant: matched,
    active: !excluded,
    excluded,
  };
}

function pruneCovenantExcludedIds(
  excludedIds: readonly string[],
  remainingCovenants: readonly string[],
  dynamicBondsByOpId?: ReadonlyMap<string, readonly string[]>,
): string[] {
  if (!excludedIds.length || !remainingCovenants.length) return [];
  const covSet = new Set(remainingCovenants);
  return excludedIds.filter(id => {
    const dynBonds = dynamicBondsByOpId?.get(id);
    if (dynBonds && dynBonds.length > 0) {
      return dynBonds.some(b => covSet.has(b));
    }
    const catOp = resolveCatalogOperator(id);
    if (!catOp || !catOp.bonds.length) return false;
    return catOp.bonds.some(b => covSet.has(b));
  });
}

export function resetCompTargetOverrides(compId: string): ShopTargetUserState {
  const cleanId = compId.trim();
  const state = readShopTargetUserState();
  if (!cleanId || !state.compOverrides?.[cleanId]) {
    return state;
  }
  const nextOverrides = { ...state.compOverrides };
  delete nextOverrides[cleanId];
  return writeShopTargetUserState({
    ...state,
    compOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
  });
}

export function toggleShopTargetEntry(
  candidate: Omit<ShopTargetEntry, 'mode'> & { mode?: ShopTargetTier },
  options?: {
    matchKey?: string;
    compDerivedIds?: ReadonlySet<string>;
    isCurrentlyActive?: boolean;
    compId?: string;
  },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const compId = options?.compId?.trim() || '';
  const isCompDerived = Boolean(options?.compDerivedIds?.has(candidate.id));

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const existsInCustom = ov.customEntries.some(e => entryMatchesTarget(e, candidate));
    const isMuted = ov.mutedIds.includes(candidate.id);
    const shouldRemove = options?.isCurrentlyActive ?? (existsInCustom || (isCompDerived && !isMuted));

    if (shouldRemove) {
      return removeOrMuteShopTarget(candidate, {
        matchKey: options?.matchKey,
        isCompDerived,
        compId,
      });
    }

    const nextMuted = ov.mutedIds.filter(id => id !== candidate.id);
    let nextCustom = ov.customEntries;
    if (!isCompDerived && !existsInCustom) {
      nextCustom = dedupeTargetEntries([
        ...ov.customEntries,
        {
          id: candidate.id,
          kind: candidate.kind,
          name: candidate.name,
          tier: parseTierNumber(candidate.tier, 1),
          mode: candidate.mode ?? 'track',
        },
      ]);
    }
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      mutedIds: nextMuted,
      customEntries: nextCustom,
      covenantExcludedIds: withoutManualTarget(ov.covenantExcludedIds, candidate),
    }));
  }

  const existsInCustom = state.customEntries.some(e => entryMatchesTarget(e, candidate));
  const isMuted = state.mutedIds.includes(candidate.id);
  const shouldRemove = options?.isCurrentlyActive ?? (existsInCustom || (isCompDerived && !isMuted));

  if (shouldRemove) {
    return removeOrMuteShopTarget(candidate, {
      matchKey: options?.matchKey,
      isCompDerived,
    });
  }

  const nextMuted = state.mutedIds.filter(id => id !== candidate.id);
  let nextCustom = state.customEntries;
  if (!isCompDerived && !existsInCustom) {
    nextCustom = dedupeTargetEntries([
      ...state.customEntries,
      {
        id: candidate.id,
        kind: candidate.kind,
        name: candidate.name,
        tier: parseTierNumber(candidate.tier, 1),
        mode: candidate.mode ?? 'track',
      },
    ]);
  }
  const saved = writeShopTargetUserState({
    ...state,
    mutedIds: nextMuted,
    customEntries: nextCustom,
    covenantExcludedIds: withoutManualTarget(state.covenantExcludedIds, candidate),
  });
  syncWishlistWithShopTargets(options?.matchKey, { addEntry: candidate });
  return saved;
}

export function cycleShopTargetMode(
  entry: ShopTargetEntry,
  options?: { matchKey?: string; compId?: string },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const compId = options?.compId?.trim() || '';
  const nextMode = nextShopTargetTier(entry.mode, entry.kind);

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const exists = ov.customEntries.some(e => entryMatchesTarget(e, entry));
    const nextCustom = exists
      ? ov.customEntries.map(e => (entryMatchesTarget(e, entry) ? { ...e, mode: nextMode } : e))
      : dedupeTargetEntries([
          ...ov.customEntries,
          {
            id: entry.id,
            kind: entry.kind,
            name: entry.name,
            tier: parseTierNumber(entry.tier, 1),
            mode: nextMode,
          },
        ]);
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      mutedIds: ov.mutedIds.filter(id => id !== entry.id),
      customEntries: nextCustom,
    }));
  }

  const exists = state.customEntries.some(e => entryMatchesTarget(e, entry));
  const liveMatchKey = options?.matchKey && options.matchKey !== 'none' ? options.matchKey : null;
  if (!exists && liveMatchKey) {
    const wl = readPersistedWishlist(liveMatchKey, true);
    const inWishlist = (entry.kind === 'operator' && wl.chars.includes(entry.id))
      || (entry.kind === 'equip' && wl.traps.includes(entry.id));
    if (inWishlist) {
      syncWishlistWithShopTargets(liveMatchKey, {
        setMode: { id: entry.id, kind: entry.kind, mode: nextMode },
      });
      return state;
    }
  }

  const nextCustom = exists
    ? state.customEntries.map(e => (entryMatchesTarget(e, entry) ? { ...e, mode: nextMode } : e))
    : dedupeTargetEntries([
        ...state.customEntries,
        {
          id: entry.id,
          kind: entry.kind,
          name: entry.name,
          tier: parseTierNumber(entry.tier, 1),
          mode: nextMode,
        },
      ]);
  const saved = writeShopTargetUserState({
    ...state,
    mutedIds: state.mutedIds.filter(id => id !== entry.id),
    customEntries: nextCustom,
  });
  syncWishlistWithShopTargets(options?.matchKey, { addEntry: entry });
  return saved;
}

export function removeOrMuteShopTarget(
  entry: Pick<ShopTargetEntry, 'id' | 'kind' | 'name'>,
  options?: {
    matchKey?: string;
    isCompDerived?: boolean;
    compId?: string;
    alsoExcludeFromCovenant?: boolean;
  },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const compId = options?.compId?.trim() || '';
  const shouldExcludeCov = Boolean(options?.alsoExcludeFromCovenant && entry.kind === 'operator' && entry.id);

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const nextCustom = ov.customEntries.filter(e => !entryMatchesTarget(e, entry));
    const nextMuted = options?.isCompDerived && entry.id && !ov.mutedIds.includes(entry.id)
      ? [...ov.mutedIds, entry.id]
      : ov.mutedIds;
    const prevExcluded = ov.covenantExcludedIds ?? [];
    const nextExcluded = shouldExcludeCov && !prevExcluded.includes(entry.id)
      ? [...prevExcluded, entry.id]
      : prevExcluded;
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      customEntries: nextCustom,
      mutedIds: nextMuted,
      covenantExcludedIds: nextExcluded,
    }));
  }

  const nextCustom = state.customEntries.filter(e => !entryMatchesTarget(e, entry));
  const nextMuted = options?.isCompDerived && entry.id && !state.mutedIds.includes(entry.id)
    ? [...state.mutedIds, entry.id]
    : state.mutedIds;
  const prevExcluded = state.covenantExcludedIds ?? [];
  const nextExcluded = shouldExcludeCov && !prevExcluded.includes(entry.id)
    ? [...prevExcluded, entry.id]
    : prevExcluded;
  const userStateChanged = nextCustom.length !== state.customEntries.length
    || nextMuted.length !== state.mutedIds.length
    || nextExcluded.length !== prevExcluded.length;
  const saved = userStateChanged
    ? writeShopTargetUserState({
        ...state,
        customEntries: nextCustom,
        mutedIds: nextMuted,
        ...(nextExcluded.length > 0 ? { covenantExcludedIds: nextExcluded } : { covenantExcludedIds: undefined }),
      })
    : state;
  syncWishlistWithShopTargets(options?.matchKey, { removeEntry: entry });
  return saved;
}

function withoutManualTarget(ids: string[] | undefined, entry: Pick<ShopTargetEntry, 'id' | 'name' | 'kind'>) {
  if (!ids?.length || entry.kind !== 'operator') return ids;
  const name = normalizeOperatorName(entry.name);
  return ids.filter(id => id !== entry.id && id !== name);
}

function updateCovenantExclusions(compId: string | undefined, update: (ids: string[]) => string[]) {
  const state = readShopTargetUserState();
  const scope = compId ? getCompTargetOverride(state, compId) : state;
  const covenantExcludedIds = update(scope.covenantExcludedIds ?? []);
  return writeShopTargetUserState(compId
    ? withCompTargetOverride(state, compId, { ...scope, covenantExcludedIds })
    : { ...state, covenantExcludedIds });
}

export function toggleShopTargetCovenantExclusion(
  operatorId: string,
  options?: { compId?: string; name?: string },
): ShopTargetUserState {
  const cleanId = operatorId.trim();
  if (!cleanId) return readShopTargetUserState();
  const name = normalizeOperatorName(options?.name);
  return updateCovenantExclusions(options?.compId?.trim(), ids =>
    ids.includes(cleanId) || ids.includes(name)
      ? ids.filter(id => id !== cleanId && id !== name)
      : [...ids, cleanId]);
}

export function restoreShopTargetCovenantExclusions(
  operators: readonly { id: string; name: string }[], compId?: string,
): ShopTargetUserState {
  const keys = new Set(operators.flatMap(op => [op.id, normalizeOperatorName(op.name)]));
  return updateCovenantExclusions(compId?.trim(), ids => ids.filter(id => !keys.has(id)));
}

export function toggleShopTargetCovenant(
  covenant: string,
  options?: { compId?: string; dynamicBondsByOpId?: ReadonlyMap<string, readonly string[]> },
): ShopTargetUserState {
  const clean = covenant.trim();
  const state = readShopTargetUserState();
  if (!clean) return state;
  const compId = options?.compId?.trim();
  const current = compId ? getCompTargetOverride(state, compId).covenants : state.covenants;
  return setShopTargetCovenants(current.includes(clean) ? current.filter(c => c !== clean) : [...current, clean], options);
}

export function setShopTargetCovenants(
  selected: readonly string[],
  options?: { compId?: string; dynamicBondsByOpId?: ReadonlyMap<string, readonly string[]> },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const compId = options?.compId?.trim();
  const scope = compId ? getCompTargetOverride(state, compId) : state;
  const covenants = [...new Set(selected.map(name => name.trim()).filter(Boolean))].slice(0, 12);
  const excluded = scope.covenantExcludedIds ?? [];
  const covenantExcludedIds = scope.covenants.some(c => !covenants.includes(c))
    ? pruneCovenantExcludedIds(excluded, covenants, options?.dynamicBondsByOpId)
    : excluded;
  return writeShopTargetUserState(compId
    ? withCompTargetOverride(state, compId, { ...scope, covenants, covenantExcludedIds })
    : { ...state, covenants, covenantExcludedIds });
}

export function resetShopTargetOverrides(
  matchKey?: string,
  options?: { compId?: string },
): ShopTargetUserState {
  const compId = options?.compId?.trim() || '';
  if (compId) {
    return resetCompTargetOverrides(compId);
  }
  const state = readShopTargetUserState();
  const saved = writeShopTargetUserState({
    ...state,
    customEntries: [],
    mutedIds: [],
    covenantExcludedIds: undefined,
  });
  syncWishlistWithShopTargets(matchKey, { clearAll: true });
  return saved;
}

export function clearAllShopTargets(
  matchKey?: string,
  options?: { compId?: string; compTargetIds?: ReadonlySet<string> | readonly string[] },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const compId = options?.compId?.trim() || '';
  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const extraMuted = options?.compTargetIds
      ? [...options.compTargetIds].filter(id => Boolean(id) && !ov.mutedIds.includes(id))
      : [];
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      customEntries: [],
      mutedIds: extraMuted.length > 0 ? [...ov.mutedIds, ...extraMuted] : ov.mutedIds,
      covenants: [],
      covenantExcludedIds: [],
    }));
  }
  const saved = writeShopTargetUserState({
    ...state,
    customEntries: [],
    mutedIds: [],
    covenants: [],
    covenantExcludedIds: undefined,
  });
  syncWishlistWithShopTargets(matchKey, { clearAll: true });
  return saved;
}

export function saveShopTargetPreset(
  rawName: string,
  entries: readonly ShopTargetEntry[],
  covenants: readonly string[],
  covenantExcludedIds?: readonly string[],
): ShopTargetUserState {
  const name = rawName.trim().slice(0, 28);
  const state = readShopTargetUserState();
  if (!name) return state;
  const id = `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const cleanExcluded = [...new Set((covenantExcludedIds ?? []).filter(Boolean))];
  const preset: ShopTargetPreset = {
    id,
    name,
    entries: dedupeTargetEntries(entries, MAX_SHOP_TARGET_ENTRIES),
    covenants: [...new Set(covenants.filter(Boolean))],
    ...(cleanExcluded.length > 0 ? { covenantExcludedIds: cleanExcluded } : {}),
  };
  const nextPresets = [...state.presets.slice(0, MAX_SHOP_TARGET_PRESETS - 1), preset];
  return writeShopTargetUserState({
    ...state,
    presets: nextPresets,
  });
}

export function applyShopTargetPreset(
  presetId: string,
  matchKey?: string,
  options?: { compId?: string },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const preset = state.presets.find(p => p.id === presetId);
  if (!preset) return state;
  const compId = options?.compId?.trim() || '';
  const presetExcluded = preset.covenantExcludedIds ? [...preset.covenantExcludedIds] : [];
  if (compId) {
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      customEntries: dedupeTargetEntries(preset.entries, MAX_SHOP_TARGET_ENTRIES),
      mutedIds: [],
      covenants: [...preset.covenants],
      covenantExcludedIds: presetExcluded,
    }));
  }
  const saved = writeShopTargetUserState({
    ...state,
    customEntries: dedupeTargetEntries(preset.entries, MAX_SHOP_TARGET_ENTRIES),
    mutedIds: [],
    covenants: [...preset.covenants],
    ...(presetExcluded.length > 0 ? { covenantExcludedIds: presetExcluded } : { covenantExcludedIds: undefined }),
  });
  syncWishlistWithShopTargets(matchKey, { replaceWithEntries: saved.customEntries });
  return saved;
}

export function deleteShopTargetPreset(presetId: string): ShopTargetUserState {
  const state = readShopTargetUserState();
  return writeShopTargetUserState({
    ...state,
    presets: state.presets.filter(p => p.id !== presetId),
  });
}

export function collectBoardTrackableOperators(
  report: BattleReport | null | undefined,
  options?: { nonGoldenOnly?: boolean },
): ShopTargetEntry[] {
  if (!report) return [];
  const selfSeat = report.self ?? (report.deckPool?.isSingle ? 1 : null);
  if (selfSeat === null) return [];
  const lineup = report.lineups[selfSeat];
  if (!lineup) return [];
  const allUnits = [...lineup.deployed, ...lineup.bench];
  if (!allUnits.length) return [];

  const goldenKeys = new Set<string>();
  for (const unit of allUnits) {
    if (unit.isGolden) {
      if (unit.charId) goldenKeys.add(unit.charId);
      const norm = normalizeOperatorName(unit.name);
      if (norm) goldenKeys.add(norm);
    }
  }

  const pickFrom = (skipGold: boolean): ShopTargetEntry[] => {
    const out: ShopTargetEntry[] = [];
    const seen = new Set<string>();
    for (const unit of allUnits) {
      const norm = normalizeOperatorName(unit.name);
      const cat = resolveCatalogOperator(unit.charId || unit.name);
      const id = unit.charId || cat?.charId || norm;
      if (!id || seen.has(id)) continue;
      if (skipGold && (unit.isGolden || goldenKeys.has(id) || (norm && goldenKeys.has(norm)))) continue;
      seen.add(id);
      out.push({
        id,
        kind: 'operator',
        name: cat?.name || unit.name || id,
        tier: parseTierNumber(unit.tier || cat?.tier, 1),
        mode: 'track',
      });
    }
    return out;
  };

  if (options?.nonGoldenOnly) {
    return pickFrom(true);
  }
  const nonGold = pickFrom(true);
  return nonGold.length > 0 ? nonGold : pickFrom(false);
}

export function trackBoardNonGoldenOperators(
  report: BattleReport | null | undefined,
  options?: {
    matchKey?: string;
    nonGoldenOnly?: boolean;
    compId?: string;
    existingCompEntries?: readonly ShopTargetEntry[];
  },
): ShopTargetUserState {
  const state = readShopTargetUserState();
  const boardEntries = collectBoardTrackableOperators(report, {
    nonGoldenOnly: options?.nonGoldenOnly ?? true,
  });
  if (!boardEntries.length) return state;

  const compId = options?.compId?.trim() || '';
  const boardIds = new Set(boardEntries.map(e => e.id));

  if (compId) {
    const ov = getCompTargetOverride(state, compId);
    const existingComp = options?.existingCompEntries ?? [];
    const existingCustom = [...ov.customEntries];
    for (const item of boardEntries) {
      // Never overwrite existing comp-derived entries (key / hold / track) or already-customized entries
      if (existingComp.some(e => entryMatchesTarget(e, item))) continue;
      if (existingCustom.some(e => entryMatchesTarget(e, item))) continue;
      existingCustom.push(item);
    }
    const nextMuted = ov.mutedIds.filter(id => !boardIds.has(id));
    if (nextMuted.length === ov.mutedIds.length && existingCustom.length === ov.customEntries.length) {
      return state;
    }
    return writeShopTargetUserState(withCompTargetOverride(state, compId, {
      ...ov,
      mutedIds: nextMuted,
      customEntries: dedupeTargetEntries(existingCustom, MAX_SHOP_TARGET_ENTRIES),
    }));
  }

  // Live Freestyle / Lite match: write ONLY into per-match wishlist (zero cross-match leak into permanent customEntries)
  const liveMatchKey = options?.matchKey && options.matchKey !== 'none' ? options.matchKey : null;
  if (liveMatchKey) {
    const nextMuted = state.mutedIds.filter(id => !boardIds.has(id));
    const saved = nextMuted.length !== state.mutedIds.length
      ? writeShopTargetUserState({ ...state, mutedIds: nextMuted })
      : state;
    syncWishlistWithShopTargets(liveMatchKey, { addEntries: boardEntries });
    return saved;
  }

  // Offline / no-matchKey fallback
  const existingCustom = [...state.customEntries];
  for (const item of boardEntries) {
    if (!existingCustom.some(e => entryMatchesTarget(e, item))) {
      existingCustom.push(item);
    }
  }
  return writeShopTargetUserState({
    ...state,
    mutedIds: state.mutedIds.filter(id => !boardIds.has(id)),
    customEntries: dedupeTargetEntries(existingCustom, MAX_SHOP_TARGET_ENTRIES),
  });
}

// ---------- Lineup Auto-Derivation ----------

function resolveCompPhaseForRound(comp: MetaCompGuide, currentRound: number): {
  phaseIndex: number;
  recommendedTier: number;
} {
  const clampedRound = Math.max(1, Math.min(15, Math.trunc(Number.isFinite(currentRound) ? currentRound : 1)));
  let matchedPace = comp.roundPace[0];
  for (const step of comp.roundPace) {
    if (clampedRound >= step.round) {
      matchedPace = step;
    }
  }

  let phaseIndex = comp.phases.findIndex(phase => {
    const range = phase.rounds.match(/^(\d+)\s*[~～-]\s*(\d+)(?:回合)?/);
    return Boolean(
      range
      && clampedRound >= Number(range[1])
      && (clampedRound <= Number(range[2]) || phase.rounds.includes('及之后')),
    );
  });

  if (phaseIndex < 0) {
    for (let i = comp.phases.length - 1; i >= 0; i--) {
      const start = comp.phases[i].rounds.match(/^(\d+)\s*[~～-]/);
      if (start && clampedRound >= Number(start[1])) {
        phaseIndex = i;
        break;
      }
    }
  }
  if (phaseIndex < 0) phaseIndex = 0;

  const phaseTier = comp.phases[phaseIndex]?.shopTier
    ? parseTierNumber(comp.phases[phaseIndex].shopTier, 1)
    : 1;

  return {
    phaseIndex,
    recommendedTier: matchedPace ? parseTierNumber(matchedPace.tier, phaseTier) : phaseTier,
  };
}

export function resolveCompRecommendedTier(
  comp: MetaCompGuide | null | undefined,
  round: number,
  workshopLineup?: WorkshopLineup | null,
): number | null {
  if (!comp) return null;
  const clampedRound = Math.max(1, Math.min(15, Math.trunc(Number.isFinite(round) ? round : 1)));
  if (comp.roundPace && comp.roundPace.length > 0) {
    return resolveCompPhaseForRound(comp, clampedRound).recommendedTier;
  }
  if (workshopLineup?.rounds && workshopLineup.rounds.length > 0) {
    let matched = workshopLineup.rounds[0];
    for (const r of workshopLineup.rounds) {
      if (clampedRound >= r.round) matched = r;
    }
    if (matched) return parseTierNumber(matched.level, 1);
  }
  if (comp.phases.length > 0) {
    return resolveCompPhaseForRound(comp, clampedRound).recommendedTier;
  }
  return null;
}

/** Full 的界面已处理协议、补扫和人工增删，不能把移除项从战报合并回来。
 * 未接管的字段和 Lite 沿用协议。不可解析的 ID、本人队伍 isBanned 仍是硬限制。 */
export function effectiveShopBans(
  report: Pick<BattleReport, 'bannedCovenants' | 'bannedOperators' | 'bannedCharIds'> | null | undefined,
  covenants?: readonly string[],
  operators?: readonly string[],
  full = true,
) {
  const names = (raw: readonly string[] | undefined, selected?: readonly string[]) =>
    [...new Set([...(full && selected !== undefined ? [] : raw ?? []), ...selected ?? []].filter(Boolean))];
  const bannedCovenants = names(report?.bannedCovenants, covenants);
  const bannedOperators = names(report?.bannedOperators, operators);
  const active = new Set(bannedOperators.map(normalizeOperatorName));
  const fromReport = new Set((report?.bannedOperators ?? []).map(normalizeOperatorName));
  const bannedCharIds = (report?.bannedCharIds ?? []).filter(id => {
    if (!full || operators === undefined) return true;
    const name = normalizeOperatorName(resolveCatalogOperator(id)?.name ?? '');
    return !name || !fromReport.has(name) || active.has(name);
  });
  return { bannedCovenants, bannedOperators, bannedCharIds };
}

export function isOperatorBlockedByBans(
  nameOrId: string,
  bannedCovSet: ReadonlySet<string>,
  bannedOpSet: ReadonlySet<string>,
  explicitCovenants?: readonly string[],
): boolean {
  const norm = normalizeOperatorName(nameOrId);
  const cat = resolveCatalogOperator(nameOrId);
  if (
    (norm && bannedOpSet.has(norm))
    || bannedOpSet.has(nameOrId)
    || (cat?.charId && bannedOpSet.has(cat.charId))
    || (cat?.name && bannedOpSet.has(normalizeOperatorName(cat.name)))
  ) {
    return true;
  }
  const bonds = explicitCovenants && explicitCovenants.length > 0 ? explicitCovenants : (cat?.bonds ?? []);
  if (bonds.length > 0 && bannedCovSet.size > 0 && bonds.every(b => bannedCovSet.has(b))) {
    return true;
  }
  return false;
}

function findWorkshopStageForRound(
  workshopLineup: WorkshopLineup | null | undefined,
  round: number,
  phaseIndex: number,
): WorkshopStage | undefined {
  if (!workshopLineup?.stages?.length) return undefined;
  return workshopLineup.stages.find(s => s.startRound <= round && round <= s.endRound)
    ?? workshopLineup.stages[phaseIndex]
    ?? workshopLineup.stages[0];
}

export interface DeriveCompShopTargetsInput {
  comp?: MetaCompGuide | null;
  hasExplicitComp?: boolean;
  round?: number;
  liveShopLevel?: number | null;
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  workshopLineup?: WorkshopLineup | null;
  featuredLoadouts?: readonly GuideFeaturedLoadoutItem[];
  productMode?: 'full' | 'telemetry';
}

const COMP_HOLD_NOTE_RE = /卡普通|卡普|勿合|禁三连|不精锐/;
const COMP_KEY_ROLE_RE = /核心|主C/;

/**
 * Automatically derives shop targets for an explicitly followed comp guide.
 * MUST return empty unless `hasExplicitComp === true && productMode === 'full'`.
 */
export function deriveCompShopTargets(input: DeriveCompShopTargetsInput): ShopTargetEntry[] {
  const productMode = input.productMode ?? PRODUCT_BRAND.mode;
  if (!input.hasExplicitComp || productMode !== 'full' || !input.comp) {
    return [];
  }

  const { comp, workshopLineup, featuredLoadouts } = input;
  const round = Math.max(1, Math.min(15, Math.trunc(Number.isFinite(input.round ?? 1) ? (input.round ?? 1) : 1)));
  const bannedCovSet = new Set((input.bannedCovenants ?? []).filter(Boolean));
  const bannedOpSet = new Set(
    (input.bannedOperators ?? []).flatMap(raw => {
      const norm = normalizeOperatorName(raw);
      return norm && norm !== raw ? [raw, norm] : [raw];
    }).filter(Boolean),
  );

  const { phaseIndex } = comp.phases.length > 0
    ? resolveCompPhaseForRound(comp, round)
    : { phaseIndex: 0 };
  const activePhase = comp.phases[phaseIndex];
  const nextPhase = comp.phases[phaseIndex + 1];
  const activeWorkshopStage = findWorkshopStageForRound(workshopLineup, round, phaseIndex);
  const activeStageIdx = activeWorkshopStage && workshopLineup?.stages?.length
    ? Math.max(0, workshopLineup.stages.indexOf(activeWorkshopStage))
    : 0;
  const nextWorkshopStage = workshopLineup?.stages?.[activeStageIdx + 1];

  const recommendedTier = resolveCompRecommendedTier(comp, round, workshopLineup)
    ?? (activeWorkshopStage?.recommendedLevel ? parseTierNumber(activeWorkshopStage.recommendedLevel, 1) : 1);
  const effectiveLiveShopLevel = typeof input.liveShopLevel === 'number' && Number.isFinite(input.liveShopLevel)
    ? Math.max(1, Math.min(6, Math.trunc(input.liveShopLevel)))
    : 0;
  const lookaheadMaxTier = Math.min(6, Math.max(recommendedTier, effectiveLiveShopLevel) + 2);

  // Build sets of explicit core, key, hold (elite === 1 / 卡普通), and stage-scoped operators
  const explicitCoreNormNames = new Set<string>();
  const keyNormNames = new Set<string>();
  const holdNormNames = new Set<string>();
  const earlierPhaseOps = new Set<string>();
  const currentPhaseOps = new Set<string>();
  const nextPhaseOps = new Set<string>();
  const registerName = (target: Set<string>, raw?: string) => {
    if (!raw) return;
    const norm = normalizeOperatorName(raw);
    if (norm) target.add(norm);
    const cat = resolveCatalogOperator(raw);
    if (cat?.charId) target.add(cat.charId);
    if (cat?.name) target.add(normalizeOperatorName(cat.name));
  };
  const hasNameInSet = (set: ReadonlySet<string>, raw?: string): boolean => {
    if (!raw) return false;
    const norm = normalizeOperatorName(raw);
    if (norm && set.has(norm)) return true;
    const cat = resolveCatalogOperator(raw);
    if (cat?.charId && set.has(cat.charId)) return true;
    if (cat?.name && set.has(normalizeOperatorName(cat.name))) return true;
    return false;
  };

  for (let i = 0; i < comp.phases.length; i++) {
    const phase = comp.phases[i];
    const bucket = i < phaseIndex
      ? earlierPhaseOps
      : i === phaseIndex
        ? currentPhaseOps
        : i === phaseIndex + 1
          ? nextPhaseOps
          : null;
    if (!bucket) continue;
    for (const op of phase.fieldOperators) registerName(bucket, op.name);
    for (const op of phase.benchOperators) registerName(bucket, op.name);
  }
  if (workshopLineup?.stages?.length) {
    for (let i = 0; i < workshopLineup.stages.length; i++) {
      const bucket = i < activeStageIdx
        ? earlierPhaseOps
        : i === activeStageIdx
          ? currentPhaseOps
          : i === activeStageIdx + 1
            ? nextPhaseOps
            : null;
      if (!bucket) continue;
      for (const unit of workshopLineup.stages[i].units) registerName(bucket, unit.opId);
    }
  }

  const isFinalPhase = comp.phases.length === 0 || phaseIndex === comp.phases.length - 1;
  const shouldIncludeKeyRef = (raw?: string): boolean => {
    if (!raw) return false;
    if (comp.phases.length === 0) return true;
    if (hasNameInSet(currentPhaseOps, raw) || hasNameInSet(nextPhaseOps, raw)) return true;
    if (isFinalPhase && !hasNameInSet(earlierPhaseOps, raw)) return true;
    return false;
  };

  // Explicit cores from current + immediate next phase only
  if (activePhase) {
    for (const op of activePhase.fieldOperators) {
      if (COMP_KEY_ROLE_RE.test(op.role || '')) {
        registerName(explicitCoreNormNames, op.name);
        registerName(keyNormNames, op.name);
      }
      if (COMP_HOLD_NOTE_RE.test(`${op.role ?? ''} ${op.note ?? ''}`)) {
        registerName(holdNormNames, op.name);
      }
    }
    for (const op of activePhase.benchOperators) {
      if (COMP_HOLD_NOTE_RE.test(op.note ?? '')) {
        registerName(holdNormNames, op.name);
      }
    }
  }
  if (nextPhase) {
    for (const op of nextPhase.fieldOperators) {
      if (COMP_KEY_ROLE_RE.test(op.role || '')) {
        registerName(explicitCoreNormNames, op.name);
        registerName(keyNormNames, op.name);
      }
    }
  }

  if (activeWorkshopStage) {
    for (const unit of activeWorkshopStage.units) {
      if (unit.isCore) {
        registerName(explicitCoreNormNames, unit.opId);
        registerName(keyNormNames, unit.opId);
      }
      if (unit.elite === 1 || COMP_HOLD_NOTE_RE.test(unit.note ?? '')) {
        registerName(holdNormNames, unit.opId);
      }
    }
  }
  if (nextWorkshopStage) {
    for (const unit of nextWorkshopStage.units) {
      if (unit.isCore) {
        registerName(explicitCoreNormNames, unit.opId);
        registerName(keyNormNames, unit.opId);
      }
    }
  }

  for (const name of comp.coverOps ?? []) {
    if (shouldIncludeKeyRef(name)) registerName(keyNormNames, name);
  }
  for (const name of comp.banPolicy?.criticalOperators ?? []) {
    if (shouldIncludeKeyRef(name)) registerName(keyNormNames, name);
  }

  type OpScope = 'current-field' | 'next-lookahead' | 'current-bench';
  const scopeRank: Readonly<Record<OpScope, number>> = {
    'current-field': 0,
    'next-lookahead': 1,
    'current-bench': 2,
  };
  const operatorEntries = new Map<string, { entry: ShopTargetEntry; scope: OpScope }>();

  const addOperator = (
    rawName: string,
    rawTier: string | number | undefined,
    preferredMode: ShopTargetTier,
    scope: OpScope,
  ) => {
    if (!rawName || !rawName.trim()) return;
    if (isOperatorBlockedByBans(rawName, bannedCovSet, bannedOpSet)) return;
    const cat = resolveCatalogOperator(rawName);
    const norm = normalizeOperatorName(rawName);
    const id = cat?.charId || norm;
    if (!id) return;
    const canonicalName = cat?.name || rawName.trim();
    const tier = parseTierNumber(cat?.tier ?? rawTier, 1);

    // Current-phase field operators are always included; bench & next-phase lookahead respect lookaheadMaxTier
    if (scope !== 'current-field' && tier > lookaheadMaxTier) return;

    const isExplicitCore = explicitCoreNormNames.has(id) || (norm ? explicitCoreNormNames.has(norm) : false);
    const isHold = (holdNormNames.has(id) || (norm ? holdNormNames.has(norm) : false) || preferredMode === 'hold')
      && !isExplicitCore;
    const isKey = !isHold && (keyNormNames.has(id) || (norm ? keyNormNames.has(norm) : false) || preferredMode === 'key');
    const mode: ShopTargetTier = isHold ? 'hold' : isKey ? 'key' : 'track';

    const existing = operatorEntries.get(id);
    if (!existing) {
      operatorEntries.set(id, {
        entry: { id, kind: 'operator', name: canonicalName, tier, mode },
        scope,
      });
      return;
    }

    const nextScope: OpScope = scopeRank[scope] < scopeRank[existing.scope] ? scope : existing.scope;
    let nextMode = existing.entry.mode;
    if (isHold && !isExplicitCore) {
      nextMode = 'hold';
    } else if (nextMode !== 'key' && mode === 'key') {
      nextMode = 'key';
    } else if (nextMode === 'track' && mode === 'hold') {
      nextMode = 'hold';
    }
    operatorEntries.set(id, {
      entry: { ...existing.entry, mode: nextMode },
      scope: nextScope,
    });
  };

  // 1. Current phase field operators (always included regardless of tier)
  if (activePhase) {
    for (const op of activePhase.fieldOperators) {
      const roleKey = COMP_KEY_ROLE_RE.test(op.role || '');
      const noteHold = !roleKey && COMP_HOLD_NOTE_RE.test(`${op.role ?? ''} ${op.note ?? ''}`);
      addOperator(op.name, op.tier, roleKey ? 'key' : noteHold ? 'hold' : 'track', 'current-field');
    }
  }

  // Current workshop stage units (always included regardless of tier; carries elite === 1 metadata)
  if (activeWorkshopStage) {
    for (const unit of activeWorkshopStage.units) {
      const unitHold = !unit.isCore && (unit.elite === 1 || COMP_HOLD_NOTE_RE.test(unit.note ?? ''));
      const mode: ShopTargetTier = unit.isCore ? 'key' : unitHold ? 'hold' : 'track';
      addOperator(unit.opId, unit.tier, mode, 'current-field');
    }
  }

  // 2. Immediate next-phase (phaseIndex + 1 / activeStageIdx + 1) lookahead core operators (tier <= lookaheadMaxTier)
  if (nextPhase) {
    for (const op of nextPhase.fieldOperators) {
      if (COMP_KEY_ROLE_RE.test(op.role || '')) {
        addOperator(op.name, op.tier, 'key', 'next-lookahead');
      }
    }
  }
  if (nextWorkshopStage) {
    for (const unit of nextWorkshopStage.units) {
      if (unit.isCore) {
        addOperator(unit.opId, unit.tier, 'key', 'next-lookahead');
      }
    }
  }
  for (const name of comp.coverOps ?? []) {
    if (shouldIncludeKeyRef(name)) addOperator(name, undefined, 'key', 'next-lookahead');
  }
  for (const name of comp.banPolicy?.criticalOperators ?? []) {
    if (shouldIncludeKeyRef(name)) addOperator(name, undefined, 'key', 'next-lookahead');
  }

  // 3. Current phase bench operators (tier <= lookaheadMaxTier)
  if (activePhase) {
    for (const op of activePhase.benchOperators) {
      const noteHold = COMP_HOLD_NOTE_RE.test(op.note ?? '');
      addOperator(op.name, op.tier, noteHold ? 'hold' : 'track', 'current-bench');
    }
  }

  // Equipment derivation: stage-explicit equips always allowed; non-stage comp-level equips gated by lookaheadMaxTier
  const extractLongestWeaponHits = (text: string): { weapon: PactWeapon; cleanName: string; pos: number }[] => {
    let remainingText = text;
    if (!remainingText) return [];
    const textHits: { weapon: PactWeapon; cleanName: string; pos: number }[] = [];
    for (const { cleanName, weapon } of WEAPONS_LONGEST_FIRST) {
      const pos = remainingText.indexOf(cleanName);
      if (pos < 0) continue;
      // Consume longest keyword first to prevent substring false positives (e.g. 终极维式重锤 vs 维式重锤)
      remainingText = remainingText.replaceAll(cleanName, ' '.repeat(cleanName.length));
      if (weapon.hideInShop) continue;
      textHits.push({ weapon, cleanName, pos });
    }
    textHits.sort((a, b) => a.pos - b.pos);
    return textHits;
  };

  const weaponKeyOf = (weapon: PactWeapon): string => weapon.trapId || cleanEquipName(weapon.name);

  // Stage-scoped operator notes & gearNote (never scans loose prose in activePhase.keyActions)
  const stageNotesCorpus = [
    ...(activePhase?.fieldOperators.map(o => o.note ?? '') ?? []),
    ...(activePhase?.benchOperators.map(o => o.note ?? '') ?? []),
    activeWorkshopStage?.gearNote ?? '',
  ].filter(Boolean).join('\n');

  const currentStageEquipKeys = new Set<string>();
  if (activeWorkshopStage) {
    for (const unit of activeWorkshopStage.units) {
      for (const eqName of unit.equips) {
        const w = resolveCatalogWeapon(eqName);
        if (w && !w.hideInShop) currentStageEquipKeys.add(weaponKeyOf(w));
      }
    }
  }
  if (stageNotesCorpus) {
    for (const hit of extractLongestWeaponHits(stageNotesCorpus)) {
      currentStageEquipKeys.add(weaponKeyOf(hit.weapon));
    }
  }

  // Identify equips that belong ONLY to other workshop stages (not activeStage and not summary.gear)
  const otherStageOnlyEquipKeys = new Set<string>();
  if (workshopLineup?.stages && workshopLineup.stages.length > 1) {
    const summaryGearKeys = new Set(
      extractLongestWeaponHits(workshopLineup.summary?.gear ?? '').map(h => weaponKeyOf(h.weapon)),
    );
    for (let i = 0; i < workshopLineup.stages.length; i++) {
      if (i === activeStageIdx) continue;
      const st = workshopLineup.stages[i];
      for (const unit of st.units) {
        for (const eqName of unit.equips) {
          const w = resolveCatalogWeapon(eqName);
          if (!w || w.hideInShop) continue;
          const k = weaponKeyOf(w);
          if (!currentStageEquipKeys.has(k) && !summaryGearKeys.has(k)) {
            otherStageOnlyEquipKeys.add(k);
          }
        }
      }
      if (st.gearNote) {
        for (const hit of extractLongestWeaponHits(st.gearNote)) {
          const k = weaponKeyOf(hit.weapon);
          if (!currentStageEquipKeys.has(k) && !summaryGearKeys.has(k)) {
            otherStageOnlyEquipKeys.add(k);
          }
        }
      }
    }
  }

  const resolvedFeaturedLoadouts: readonly GuideFeaturedLoadoutItem[] = featuredLoadouts !== undefined
    ? featuredLoadouts
    : (comp.phases.length > 0
      ? buildStaticCompGuideTacticalBrief({
          comp,
          phaseIndex,
          bans: {
            bannedCovenants: [...bannedCovSet],
            bannedOperators: [...(input.bannedOperators ?? [])],
          },
          evaluation: {
            comp,
            status: 'optimal',
            statusLabel: '',
            score: 100,
            blockedReasons: [],
            safeHighlights: [],
            pivotAdvice: '',
          },
        }).featuredLoadouts
      : []);

  const matchedEquips: { weapon: PactWeapon; priority: number; order: number }[] = [];
  const seenEquipIds = new Set<string>();
  const pushEquip = (trapIdOrName: string, priority: number, order: number, stageExplicit: boolean) => {
    const weapon = resolveCatalogWeapon(trapIdOrName);
    if (!weapon || weapon.hideInShop) return;
    const key = weaponKeyOf(weapon);
    if (!key || seenEquipIds.has(key)) return;
    if (!stageExplicit) {
      if (parseTierNumber(weapon.tier, 1) > lookaheadMaxTier) return;
      if (otherStageOnlyEquipKeys.has(key)) return;
    }
    seenEquipIds.add(key);
    matchedEquips.push({ weapon, priority, order });
  };

  const scanTextForEquips = (text: string, priority: number, stageExplicit: boolean, limit?: number) => {
    const textHits = extractLongestWeaponHits(text);
    const cappedHits = limit !== undefined ? textHits.slice(0, limit) : textHits;
    for (let i = 0; i < cappedHits.length; i++) {
      pushEquip(cappedHits[i].weapon.trapId || cappedHits[i].weapon.name, priority, i, stageExplicit);
    }
  };

  // 1. Explicit current workshop stage unit equips (highest priority, always allowed)
  if (activeWorkshopStage) {
    let idx = 0;
    for (const unit of activeWorkshopStage.units) {
      for (const eqName of unit.equips) {
        pushEquip(eqName, unit.isCore ? 0 : 1, idx++, true);
      }
    }
  }

  // 2. Explicit current-phase operator notes & activeWorkshopStage.gearNote
  if (stageNotesCorpus) {
    scanTextForEquips(stageNotesCorpus, 1, true);
  }

  // 3. Stage-bound or tier-eligible comp-level featuredLoadouts
  if (resolvedFeaturedLoadouts.length > 0) {
    const isAutoBrief = featuredLoadouts === undefined;
    const compTextForValidation = isAutoBrief
      ? [
          comp.coreHighlight,
          ...(comp.equipmentTips ?? []),
          ...comp.phases.flatMap(p => [
            ...p.keyActions,
            ...p.fieldOperators.map(o => o.note ?? ''),
            ...p.benchOperators.map(o => o.note ?? ''),
          ]),
        ].filter(Boolean).join('\n')
      : '';
    const longestCompHits = isAutoBrief ? extractLongestWeaponHits(compTextForValidation) : [];
    const longestCompPosByClean = new Map(longestCompHits.map(h => [h.cleanName, h.pos]));
    const morphWeapon = resolveCatalogWeapon('变形同构体');
    const morphStageExplicit = Boolean(
      stageNotesCorpus.includes('变形同构体')
      || (morphWeapon && currentStageEquipKeys.has(weaponKeyOf(morphWeapon))),
    );

    let idx = 0;
    let acceptedCompLevel = 0;

    for (const item of resolvedFeaturedLoadouts) {
      if (!item.stageBound && acceptedCompLevel >= 3 && (!isAutoBrief || item.kind === 'equip')) continue;
      // 超阶、隐藏或已入选的装备不占全局配装名额。
      const previousCount = matchedEquips.length;
      if (item.kind === 'transfer') {
        const cleanBase = cleanEquipName(item.baseEquipName);
        const explicitTransfer = !isAutoBrief
          || compTextForValidation.includes(`${item.targetCovenant}转`)
          || compTextForValidation.includes(`转${item.targetCovenant}`)
          || compTextForValidation.includes('变形同构体')
          || compTextForValidation.includes('转职');

        const baseWeapon = resolveCatalogWeapon(item.baseTrapId || item.baseEquipName);
        const baseStageExplicit = Boolean(
          item.stageBound && (
            !activeWorkshopStage
            || (baseWeapon && currentStageEquipKeys.has(weaponKeyOf(baseWeapon)))
            || (cleanBase && stageNotesCorpus.includes(cleanBase))
            || stageNotesCorpus.includes(`${item.targetCovenant}转`)
            || stageNotesCorpus.includes(`转${item.targetCovenant}`)
          ),
        );
        const priority = baseStageExplicit ? 0 : 2;

        if (isAutoBrief && !explicitTransfer && cleanBase && !longestCompPosByClean.has(cleanBase)) {
          // Reject false substring match (e.g. 维式重锤 inside 终极维式重锤) and prefer the true superstring weapon
          const superHit = longestCompHits.find(h => h.cleanName.includes(cleanBase) && h.cleanName !== cleanBase);
          if (superHit) {
            const superExplicit = currentStageEquipKeys.has(weaponKeyOf(superHit.weapon));
            pushEquip(superHit.weapon.trapId || superHit.weapon.name, superExplicit ? 0 : 2, superHit.pos, superExplicit);
            if (!item.stageBound && matchedEquips.length > previousCount) acceptedCompLevel++;
          }
          continue;
        }
        const order = isAutoBrief && cleanBase && longestCompPosByClean.has(cleanBase)
          ? longestCompPosByClean.get(cleanBase)!
          : idx++;
        pushEquip(item.baseTrapId || item.baseEquipName, priority, order, baseStageExplicit);
        if (explicitTransfer) {
          pushEquip('变形同构体', morphStageExplicit ? 0 : 2, order + 0.5, morphStageExplicit);
        }
      } else {
        const cleanName = cleanEquipName(item.name);
        const eqWeapon = resolveCatalogWeapon(item.trapId || item.name);
        const eqStageExplicit = Boolean(
          item.stageBound && (
            !activeWorkshopStage
            || (eqWeapon && currentStageEquipKeys.has(weaponKeyOf(eqWeapon)))
            || (cleanName && stageNotesCorpus.includes(cleanName))
          ),
        );
        const priority = eqStageExplicit ? 0 : 2;
        const order = isAutoBrief && cleanName && longestCompPosByClean.has(cleanName)
          ? longestCompPosByClean.get(cleanName)!
          : idx++;
        pushEquip(item.trapId || item.name, priority, order, eqStageExplicit);
      }
      if (!item.stageBound && matchedEquips.length > previousCount) acceptedCompLevel++;
    }
  }

  // 4. Fallback: only if stage equips + featuredLoadouts yielded 0 equips, pick at most top 2 tier-eligible from equipmentTips
  if (matchedEquips.length === 0 && comp.equipmentTips?.length) {
    scanTextForEquips(comp.equipmentTips.filter(Boolean).join('\n'), 2, false, 2);
  }

  matchedEquips.sort((a, b) => a.priority - b.priority || a.order - b.order);

  const equipEntries: ShopTargetEntry[] = matchedEquips.slice(0, MAX_COMP_DERIVED_EQUIPS).map((item, idx) => ({
    id: item.weapon.trapId || cleanEquipName(item.weapon.name),
    kind: 'equip',
    name: item.weapon.name.replace(/★$/, '').trim(),
    tier: parseTierNumber(item.weapon.tier, 1),
    mode: idx < 2 ? 'key' : 'track',
  }));

  // Strict priority order:
  // 1. Current-phase field key ops -> 2. Current-phase field track/hold ops ->
  // 3. Current-stage key equips -> 4. Next-phase lookahead key ops ->
  // 5. Current-phase bench ops & remaining track equips
  const opRecords = [...operatorEntries.values()];
  const currentFieldKeyOps = opRecords.filter(r => r.scope === 'current-field' && r.entry.mode === 'key').map(r => r.entry);
  const currentFieldOtherOps = opRecords.filter(r => r.scope === 'current-field' && r.entry.mode !== 'key').map(r => r.entry);
  const nextLookaheadKeyOps = opRecords.filter(r => r.scope === 'next-lookahead').map(r => r.entry);
  const currentBenchOps = opRecords.filter(r => r.scope === 'current-bench').map(r => r.entry);

  const ordered: ShopTargetEntry[] = [
    ...currentFieldKeyOps,
    ...currentFieldOtherOps,
    ...equipEntries.filter(e => e.mode === 'key'),
    ...nextLookaheadKeyOps,
    ...currentBenchOps,
    ...equipEntries.filter(e => e.mode !== 'key'),
  ];

  return dedupeTargetEntries(ordered, MAX_SHOP_TARGET_ENTRIES);
}

// ---------- Merging Comp + User Custom + Match Wishlist ----------

export function mergeShopTargets(
  compEntries: readonly ShopTargetEntry[],
  userState: ShopTargetUserState,
  wishlist?: PersistedWishlist | null,
  report?: BattleReport | null,
  options?: { hasExplicitComp?: boolean; compId?: string },
): ResolvedShopTargetEntry[] {
  const scopedCompId = options?.hasExplicitComp && options?.compId ? options.compId.trim() : '';
  const compOverride = scopedCompId ? userState.compOverrides?.[scopedCompId] : undefined;
  const mutedSet = new Set(scopedCompId ? (compOverride?.mutedIds ?? []) : userState.mutedIds);
  const activeCustomEntries = scopedCompId ? (compOverride?.customEntries ?? []) : userState.customEntries;
  const result: ResolvedShopTargetEntry[] = [];
  const indexByKey = new Map<string, number>();

  const keyOf = (kind: 'operator' | 'equip', id: string) => `${kind}:${id}`;

  // 1. Auto-derived comp entries (excluding muted)
  for (const entry of compEntries) {
    if (mutedSet.has(entry.id)) continue;
    const k = keyOf(entry.kind, entry.id);
    if (indexByKey.has(k)) continue;
    indexByKey.set(k, result.length);
    result.push({ ...entry, source: 'comp' });
  }

  // 2. User custom entries (scoped to compOverride when following an explicit comp, else freestyle global)
  for (const custom of activeCustomEntries) {
    const matchIdx = result.findIndex(item => entryMatchesTarget(item, custom));
    if (matchIdx >= 0) {
      result[matchIdx] = { ...result[matchIdx], mode: custom.mode };
      continue;
    }
    const k = keyOf(custom.kind, custom.id);
    if (indexByKey.has(k)) continue;
    indexByKey.set(k, result.length);
    result.push({ ...custom, source: 'custom' });
  }

  // 3. Per-match DeckPool wishlist entries (Freestyle / Lite only — never contaminates explicit comp targets)
  if (!scopedCompId && wishlist) {
    const poolOps = report?.deckPool?.operators ?? [];
    const poolEquips = report?.deckPool?.equips ?? [];

    for (const charId of wishlist.chars) {
      if (!charId || mutedSet.has(charId)) continue;
      if (result.some(e => e.kind === 'operator' && e.id === charId)) continue;
      const poolOp = poolOps.find(o => o.charId === charId);
      const catOp = OP_BY_CHAR_ID.get(charId);
      const name = poolOp?.name || catOp?.name || charId;
      const tier = parseTierNumber(poolOp?.tier ?? catOp?.tier, 1);
      if (result.some(e => e.kind === 'operator' && normalizeOperatorName(e.name) === normalizeOperatorName(name))) {
        continue;
      }
      const mode = normalizeTargetTier(wishlist.modes?.[charId]);
      result.push({ id: charId, kind: 'operator', name, tier, mode, source: 'wishlist' });
    }

    for (const trapId of wishlist.traps) {
      if (!trapId || mutedSet.has(trapId)) continue;
      if (result.some(e => e.kind === 'equip' && e.id === trapId)) continue;
      const poolEq = poolEquips.find(eq => eq.trapId === trapId);
      const catEq = WEAPON_BY_TRAP_ID.get(trapId);
      const name = (poolEq?.name || catEq?.name || trapId).replace(/★$/, '').trim();
      const tier = parseTierNumber(poolEq?.tier ?? catEq?.tier, 1);
      if (result.some(e => e.kind === 'equip' && cleanEquipName(e.name) === cleanEquipName(name))) {
        continue;
      }
      const rawMode = normalizeTargetTier(wishlist.modes?.[trapId]);
      const mode: ShopTargetTier = rawMode === 'hold' ? 'track' : rawMode;
      result.push({ id: trapId, kind: 'equip', name, tier, mode, source: 'wishlist' });
    }
  }

  return result.slice(0, MAX_SHOP_TARGET_ENTRIES);
}

// ---------- Game Overlay Render Payload Builder ----------

const maxObservedSlotsByRefresh = new Map<string, number>();
const MAX_OBSERVED_REFRESH_KEYS = 32;

export function resetSlotLayoutHintCache(): void {
  maxObservedSlotsByRefresh.clear();
}

export interface BuildGameOverlayPayloadInput {
  sessionKey?: string;
  report?: BattleReport | null;
  live: boolean;
  prefs: ShopOverlayPrefs;
  targets: readonly ShopTargetEntry[];
  covenants?: readonly string[];
  covenantExcludedIds?: readonly string[];
  hasExplicitComp?: boolean;
  comp?: MetaCompGuide | null;
  round?: number;
  workshopLineup?: WorkshopLineup | null;
  bannedOperators?: readonly string[];
  bannedCovenants?: readonly string[];
  prevSlotLayoutHint?: ShopSlotLayoutHint;
  productMode?: 'full' | 'telemetry';
}

export function buildGameOverlayPayload(input: BuildGameOverlayPayloadInput): GameOverlayRenderPayload {
  const { report, live, prefs, targets } = input;
  // The wishlist includes bans and mode. Drawing and slot history must survive both changing.
  const matchKey = input.sessionKey || report?.continuity || String(report?.match ?? 'none');
  const uiScale = clampUiScalePercent(prefs.uiScale);
  const companionCalibration = normalizeCompanionCalibration({
    offsetX: prefs.companionOffsetX,
    offsetY: prefs.companionOffsetY,
    scale: prefs.companionScale,
  });
  const shopCalibration = normalizeShopCalibration({
    offsetX: prefs.shopOffsetX,
    offsetY: prefs.shopOffsetY,
    scale: prefs.shopScale,
  });
  const companionLockVisible = Boolean(prefs.companionLockVisible);
  const selfSeat = report ? (report.self ?? (report.deckPool?.isSingle ? 1 : null)) : null;
  const selfLineup = selfSeat !== null ? report?.lineups?.[selfSeat] : undefined;
  const selfShopGoods = selfLineup?.shopGoods ?? [];
  const liveShopLevel = selfLineup?.shopLevel ?? 1;
  const slotCounts = getShopSlotCounts(report?.mode, liveShopLevel);
  const liveRound = report?.current ?? selfLineup?.round ?? 1;
  const goodsType = selfLineup?.goodsType ?? 0;
  const refreshKey = `${matchKey}|${selfSeat}|${liveRound}|${liveShopLevel}|${selfLineup?.refreshSeq ?? 0}|${goodsType}`;
  const prevObserved = maxObservedSlotsByRefresh.get(refreshKey) ?? 0;
  const effectiveTotalSlots = computeEffectiveTotalSlots(selfShopGoods, slotCounts, prevObserved);

  // 记录真实货架宽度，与是否画框分开。关闭描框后买空末格再开启时，不能把槽位整体挪动。
  const isPrepPhase = report?.livePhase === 'prep' || report?.livePhase === 'special_prep';
  const liveShelf = live && isPrepPhase && selfShopGoods.length > 0;
  if (liveShelf && effectiveTotalSlots > prevObserved) {
    if (!maxObservedSlotsByRefresh.has(refreshKey) && maxObservedSlotsByRefresh.size >= MAX_OBSERVED_REFRESH_KEYS) {
      const oldestKey = maxObservedSlotsByRefresh.keys().next().value;
      if (oldestKey !== undefined) maxObservedSlotsByRefresh.delete(oldestKey);
    }
    maxObservedSlotsByRefresh.set(refreshKey, effectiveTotalSlots);
  }
  if (!prefs.enabled || !report || !liveShelf) {
    return {
      matchKey,
      shopStage: !prefs.enabled ? 'disabled' : !live || !report ? 'no-battle' : !isPrepPhase ? 'not-prep' : 'no-shelf',
      active: false,
      shopMarkers: [],
      upgradeTargetLevel: null,
      totalSlots: effectiveTotalSlots,
      uiScale,
      companionCalibration,
      companionLockVisible,
      shopCalibration,
    };
  }

  const { items: visualGoods } = resolveVisualShopSlots(
    selfShopGoods,
    { ...slotCounts, totalSlots: effectiveTotalSlots },
    goodsType,
    prefs.slotOrderMode,
    input.prevSlotLayoutHint ?? null,
  );

  // Count owned normal & golden operators on self deployed + bench
  const ownedNormalByChar = new Map<string, number>();
  const ownedNormalByName = new Map<string, number>();
  const ownedGoldenByChar = new Map<string, number>();
  const ownedGoldenByName = new Map<string, number>();

  for (const unit of [...(selfLineup?.deployed ?? []), ...(selfLineup?.bench ?? [])]) {
    const norm = normalizeOperatorName(unit.name);
    if (unit.isGolden) {
      if (unit.charId) ownedGoldenByChar.set(unit.charId, (ownedGoldenByChar.get(unit.charId) ?? 0) + 1);
      if (norm) ownedGoldenByName.set(norm, (ownedGoldenByName.get(norm) ?? 0) + 1);
    } else {
      if (unit.charId) ownedNormalByChar.set(unit.charId, (ownedNormalByChar.get(unit.charId) ?? 0) + 1);
      if (norm) ownedNormalByName.set(norm, (ownedNormalByName.get(norm) ?? 0) + 1);
    }
  }

  // Count owned normal & golden (★) equips on self lineup
  const ownedEquipNormalByTrap = new Map<string, number>();
  const ownedEquipNormalByName = new Map<string, number>();
  const ownedEquipGoldenByTrap = new Map<string, number>();
  const ownedEquipGoldenByName = new Map<string, number>();
  for (const eq of selfLineup?.equips ?? []) {
    const clean = cleanEquipName(eq.name);
    const isGold = Boolean(eq.isGolden) || eq.name.trim().endsWith('★');
    if (isGold) {
      if (eq.trapId) ownedEquipGoldenByTrap.set(eq.trapId, (ownedEquipGoldenByTrap.get(eq.trapId) ?? 0) + 1);
      if (clean) ownedEquipGoldenByName.set(clean, (ownedEquipGoldenByName.get(clean) ?? 0) + 1);
    } else {
      if (eq.trapId) ownedEquipNormalByTrap.set(eq.trapId, (ownedEquipNormalByTrap.get(eq.trapId) ?? 0) + 1);
      if (clean) ownedEquipNormalByName.set(clean, (ownedEquipNormalByName.get(clean) ?? 0) + 1);
    }
  }

  // Pool remaining & covenant lookup for operators, keyed primarily by (charId, tier) to isolate DIY tier pools
  type PoolOpMeta = { remaining: number | null; totalCopies: number; covenants: string[]; poolOp: DeckPoolOperator };
  const poolOpByCharTier = new Map<string, PoolOpMeta>();
  const poolOpByChar = new Map<string, PoolOpMeta>();
  const poolOpByNameTier = new Map<string, PoolOpMeta>();
  const poolOpByName = new Map<string, PoolOpMeta>();
  for (const op of report.deckPool?.operators ?? []) {
    if (op.personalSeat != null && op.personalSeat !== selfSeat) continue;
    const info: PoolOpMeta = { remaining: op.remaining, totalCopies: op.totalCopies, covenants: op.covenants, poolOp: op };
    if (op.charId) {
      poolOpByCharTier.set(`${op.charId}:${op.tier}`, info);
      if (!poolOpByChar.has(op.charId)) poolOpByChar.set(op.charId, info);
    }
    const norm = normalizeOperatorName(op.name);
    if (norm) {
      poolOpByNameTier.set(`${norm}:${op.tier}`, info);
      if (!poolOpByName.has(norm)) poolOpByName.set(norm, info);
    }
  }

  const squadByChar = new Map<string, { covenants: string[]; isBanned: boolean }>();
  const squadByName = new Map<string, { covenants: string[]; isBanned: boolean }>();
  for (const sq of selfLineup?.squad ?? []) {
    const info = { covenants: sq.covenants, isBanned: sq.isBanned };
    if (sq.charId) squadByChar.set(sq.charId, info);
    const norm = normalizeOperatorName(sq.name);
    if (norm) squadByName.set(norm, info);
  }

  const bans = effectiveShopBans(report, input.bannedCovenants, input.bannedOperators, input.productMode === 'full');
  const bannedCovSet = new Set(bans.bannedCovenants);
  const bannedOpSet = new Set(
    [...bans.bannedCharIds, ...bans.bannedOperators].flatMap(raw => [raw, normalizeOperatorName(raw)]).filter(Boolean),
  );
  const selectedCovenants = (input.covenants ?? []).filter(c => Boolean(c) && !bannedCovSet.has(c));
  const covExcludedSet = new Set<string>(
    (input.covenantExcludedIds ?? []).flatMap(raw => {
      const clean = raw.trim();
      if (!clean) return [];
      const cat = resolveCatalogOperator(clean);
      const norm = cat ? normalizeOperatorName(cat.name) : normalizeOperatorName(clean);
      return [clean, ...(cat?.charId ? [cat.charId] : []), ...(norm ? [norm] : [])];
    }),
  );

  const formatSubtag = (
    ownedNormal: number,
    poolRemaining?: number,
    ownedGolden = 0,
    poolTotal?: number,
    perRollProb?: number | null,
  ): string => {
    if (!prefs.showSubtag) return '';
    const parts: string[] = [];
    if (ownedGolden > 0 && ownedNormal > 0) {
      parts.push(`已有${ownedGolden}★+${ownedNormal}`);
    } else if (ownedGolden > 0) {
      parts.push(`已有${ownedGolden}★`);
    } else if (ownedNormal > 0) {
      parts.push(`已有${ownedNormal}`);
    }
    if (poolRemaining !== undefined) {
      if (poolTotal !== undefined && poolTotal > 0) {
        const base = `余${poolRemaining}/${poolTotal}`;
        if (prefs.showSubtagProb && perRollProb !== null && perRollProb !== undefined) {
          parts.push(`${base} · ${(perRollProb * 100).toFixed(1)}%`);
        } else {
          parts.push(base);
        }
      } else {
        parts.push(`余${poolRemaining}`);
      }
    }
    return parts.join(' · ');
  };

  const trackBadge = '拿牌';
  const shopMarkers: ShopOverlayCardMarker[] = [];
  let filteredCount = 0;

  for (const { good, visualSlot } of visualGoods) {
    if (good.kind === 'equip') {
      const cleanName = cleanEquipName(good.name);
      const target = targets.find(t =>
        t.kind === 'equip'
        && ((good.trapId && t.id === good.trapId) || (cleanName && cleanEquipName(t.name) === cleanName)),
      );
      if (!target) continue;
      const ownedEquipNormal = Math.max(
        good.trapId ? (ownedEquipNormalByTrap.get(good.trapId) ?? 0) : 0,
        cleanName ? (ownedEquipNormalByName.get(cleanName) ?? 0) : 0,
      );
      const ownedEquipGolden = Math.max(
        good.trapId ? (ownedEquipGoldenByTrap.get(good.trapId) ?? 0) : 0,
        cleanName ? (ownedEquipGoldenByName.get(cleanName) ?? 0) : 0,
      );
      const tier: ShopOverlayMarkerTier = target.mode === 'key' ? 'key' : 'track';
      const badge = target.mode === 'key' ? '★ 核心' : trackBadge;
      shopMarkers.push({
        visualSlot,
        kind: 'equip',
        name: good.name,
        tier,
        badge,
        subtag: formatSubtag(ownedEquipNormal, undefined, ownedEquipGolden),
      });
      continue;
    }

    // Operator shelf card
    const normName = normalizeOperatorName(good.name);
    const ownedNormal = Math.max(
      good.charId ? (ownedNormalByChar.get(good.charId) ?? 0) : 0,
      normName ? (ownedNormalByName.get(normName) ?? 0) : 0,
    );
    const ownedGolden = Math.max(
      good.charId ? (ownedGoldenByChar.get(good.charId) ?? 0) : 0,
      normName ? (ownedGoldenByName.get(normName) ?? 0) : 0,
    );

    // Suppress operator marker when already golden and stopOnGold is enabled
    if (prefs.stopOnGold && ownedGolden >= 1) continue;

    const poolInfo = (good.charId ? poolOpByCharTier.get(`${good.charId}:${good.tier}`) : undefined)
      ?? (normName ? poolOpByNameTier.get(`${normName}:${good.tier}`) : undefined)
      ?? (good.charId ? poolOpByChar.get(good.charId) : undefined)
      ?? (normName ? poolOpByName.get(normName) : undefined);
    const squadInfo = (good.charId ? squadByChar.get(good.charId) : undefined)
      ?? (normName ? squadByName.get(normName) : undefined);
    const catOp = resolveCatalogOperator(good.charId || good.name);
    const opCovenants = poolInfo?.covenants?.length
      ? poolInfo.covenants
      : squadInfo?.covenants?.length
        ? squadInfo.covenants
        : (catOp?.bonds ?? []);

    // Guard banned operators BEFORE target matching so manually banned operators in Freestyle/Lite are never highlighted
    const isBanned = Boolean(squadInfo?.isBanned)
      || isOperatorBlockedByBans(good.charId || good.name, bannedCovSet, bannedOpSet, opCovenants);
    if (isBanned) {
      filteredCount++;
      continue;
    }

    const target = targets.find(t =>
      t.kind === 'operator'
      && ((good.charId && t.id === good.charId) || (normName && normalizeOperatorName(t.name) === normName)),
    );

    let perRollProb: number | null = null;
    if (prefs.showSubtag && prefs.showSubtagProb && report.deckPool && poolInfo?.poolOp && poolInfo.remaining !== null) {
      const odds = computeOperatorOdds(report.deckPool, poolInfo.poolOp, liveShopLevel, selfSeat);
      if (odds.unlocked && odds.oddsReliable) {
        perRollProb = odds.perRollProb;
      }
    }
    const subtag = formatSubtag(ownedNormal, poolInfo?.remaining ?? undefined, ownedGolden, poolInfo?.totalCopies, perRollProb);

    // 场上追踪只随实时持有量变化，不写入攻略、自选或心仪列表。
    const card = { visualSlot, kind: 'operator' as const, name: good.name, subtag };
    const need = Math.max(1, getOperatorUpgradeNum(good.charId, good.name) - 1);
    if (target?.mode === 'hold') {
      shopMarkers.push({ ...card, tier: 'hold', badge: ownedNormal >= need ? '勿合' : '留牌观察' });
    } else if (prefs.autoTriple && ownedGolden === 0 && ownedNormal >= need) {
      shopMarkers.push({ ...card, tier: 'triple', badge: '★ 差1精锐' });
    } else if (target?.mode === 'key') {
      shopMarkers.push({ ...card, tier: 'key', badge: '★ 核心' });
    } else if (target) {
      shopMarkers.push({ ...card, tier: 'track', badge: trackBadge });
    } else if (prefs.autoTrackBoardNonGold && ownedNormal >= 1 && ownedGolden === 0) {
      shopMarkers.push({ ...card, tier: 'track', badge: '场上追金' });
    } else if (ownedGolden === 0 && !covExcludedSet.has(good.charId ?? '') && !covExcludedSet.has(normName)) {
      const matchedCov = selectedCovenants.find(cov => opCovenants.includes(cov));
      if (matchedCov) shopMarkers.push({ ...card, tier: 'covenant', badge: `凑·${matchedCov}` });
    }
  }

  // 升本框已按实战反馈永久移除，仅当存在目标商品描框时激活覆层
  const upgradeTargetLevel: number | null = null;

  return {
    matchKey,
    shopStage: shopMarkers.length ? 'matched' : filteredCount ? 'filtered' : 'no-hit',
    filteredCount,
    active: shopMarkers.length > 0,
    shopMarkers,
    upgradeTargetLevel,
    totalSlots: effectiveTotalSlots,
    uiScale,
    companionCalibration,
    companionLockVisible,
    shopCalibration,
  };
}
