// 青逝痕 Tenkinoko 制作
import type { ShopGood } from './combatTelemetry';

export type OverlayThemeKey = 'terminal' | 'ursus' | 'closure';
export type ShopSlotOrderMode = 'auto' | 'ltr' | 'rtl';
export type ShopSlotLayoutHint = 'equip-tail' | 'equip-head' | 'pre-aligned' | null;

export interface ShopSlotCounts {
  itemSlots: number;
  charSlots: number;
  totalSlots: number;
}

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompanionSlotGeometry {
  avatar: OverlayRect;
  strip: OverlayRect;
}

export interface CompanionCalibration {
  /** Horizontal offset in 1920x1080 reference pixels (-120..+120) */
  offsetX: number;
  /** Vertical offset in 1920x1080 reference pixels (-120..+120) */
  offsetY: number;
  /** Independent left-companion scale multiplier percentage (85..115, default 100) */
  scale: number;
}

export interface ShopCalibration {
  /** Horizontal offset in 1920x1080 reference pixels (-120..+120) */
  offsetX: number;
  /** Vertical offset in 1920x1080 reference pixels (-120..+120) */
  offsetY: number;
  /** Independent shop-slot scale multiplier percentage (85..115, default 100) */
  scale: number;
}

export interface OverlayAutoInsets {
  left: number;
  right: number;
  locked?: boolean;
  physicalLeft?: number;
  physicalRight?: number;
  uiScale?: number;
}

export const DEFAULT_COMPANION_CALIBRATION: Readonly<CompanionCalibration> = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  scale: 100,
});

export const DEFAULT_SHOP_CALIBRATION: Readonly<ShopCalibration> = Object.freeze({
  offsetX: 0,
  offsetY: 0,
  scale: 100,
});

export interface CompanionCalibrationPreset {
  id: 'default' | 'win2k_max' | 'win1080_max';
  label: string;
  shortLabel: string;
  description: string;
  calibration: Readonly<CompanionCalibration>;
}

export const COMPANION_CALIBRATION_PRESETS: readonly CompanionCalibrationPreset[] = Object.freeze([
  {
    id: 'default',
    label: '标准全屏',
    shortLabel: '标准',
    description: '16:9 / 16:10 / 21:9 全屏或无边框默认对齐',
    calibration: DEFAULT_COMPANION_CALIBRATION,
  },
  {
    id: 'win2k_max',
    label: '2K 窗口最大化',
    shortLabel: '2K窗口',
    description: '2560×1404 带标题栏最大化窗口左框右偏纠偏',
    calibration: Object.freeze({ offsetX: -25, offsetY: 0, scale: 95 }),
  },
  {
    id: 'win1080_max',
    label: '1080p 窗口最大化',
    shortLabel: '1080窗口',
    description: '1920×1009 带标题栏最大化窗口左框右偏纠偏',
    calibration: Object.freeze({ offsetX: -46, offsetY: 0, scale: 95 }),
  },
]);

export function clampCompanionOffset(value = 0): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-120, Math.min(120, Math.round(value)));
}

export function clampCompanionScalePercent(value = 100): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(85, Math.min(115, Math.round(value)));
}

export function normalizeCompanionCalibration(
  raw?: Partial<CompanionCalibration> | null,
): CompanionCalibration {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_COMPANION_CALIBRATION };
  }
  return {
    offsetX: clampCompanionOffset(typeof raw.offsetX === 'number' ? raw.offsetX : 0),
    offsetY: clampCompanionOffset(typeof raw.offsetY === 'number' ? raw.offsetY : 0),
    scale: clampCompanionScalePercent(typeof raw.scale === 'number' ? raw.scale : 100),
  };
}

export function clampShopOffset(value = 0): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-120, Math.min(120, Math.round(value)));
}

export function clampShopScalePercent(value = 100): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(85, Math.min(115, Math.round(value)));
}

export function normalizeShopCalibration(
  raw?: Partial<ShopCalibration> | null,
): ShopCalibration {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SHOP_CALIBRATION };
  }
  return {
    offsetX: clampShopOffset(typeof raw.offsetX === 'number' ? raw.offsetX : 0),
    offsetY: clampShopOffset(typeof raw.offsetY === 'number' ? raw.offsetY : 0),
    scale: clampShopScalePercent(typeof raw.scale === 'number' ? raw.scale : 100),
  };
}

export function hasDetectedUiScale(anchor?: OverlayAutoInsets | null): anchor is OverlayAutoInsets & { uiScale: number } {
  const value = anchor?.uiScale;
  return Boolean(anchor?.locked && typeof value === 'number' && Number.isInteger(value) && value >= 90 && value <= 100);
}

/** Manual non-default settings win. Never write visual estimates into preferences. */
export function resolveOverlayUiScale(configured: number, anchor?: OverlayAutoInsets | null): number {
  const manual = clampUiScalePercent(configured);
  return manual === 100 && hasDetectedUiScale(anchor) ? anchor.uiScale : manual;
}

export function resolveEffectiveHorizontalInsets(
  viewportW: number,
  viewportH: number,
  autoInsets?: OverlayAutoInsets | null,
): { left: number; right: number } {
  if (
    autoInsets
    && autoInsets.locked !== false
    && Number.isFinite(autoInsets.left)
    && Number.isFinite(autoInsets.right)
    && autoInsets.left >= 0
    && autoInsets.right >= 0
    && viewportW > 0
  ) {
    const maxInset = Math.round(viewportW * 0.14);
    const left = Math.min(maxInset, Math.round(autoInsets.left));
    const right = Math.min(maxInset, Math.round(autoInsets.right));
    if (viewportW - left - right >= Math.round(viewportW * 0.70)) {
      return { left, right };
    }
  }
  const uw = resolveUltraWideHorizontalInset(viewportW, viewportH);
  return { left: uw, right: uw };
}

/**
 * Mirrors Arknights PC ultrawide (>2.10 aspect, e.g. 21:9 2560x1080 / 3440x1440) horizontal UI safe-area inset.
 * Returns 0 on 16:9, 16:10, 3:2, and normal windowed aspect ratios (<= 2.10).
 */
export function resolveUltraWideHorizontalInset(viewportW: number, viewportH: number): number {
  if (!Number.isFinite(viewportW) || !Number.isFinite(viewportH) || viewportW <= 0 || viewportH <= 0) {
    return 0;
  }
  const aspect = viewportW / viewportH;
  if (aspect <= 2.10) return 0;
  const maxInset = Math.round(viewportW * 0.12);
  const raw = Math.round((viewportW - viewportH * 2.01) * 0.5);
  if (raw <= 0) return 0;
  return Math.min(maxInset, raw);
}

/** Clip only the parts physically behind other windows. Splitting into horizontal
 * bands keeps overlapping exclusions hidden (an even-odd hole would reopen them). */
export function overlayVisibleClip(rects: number[][] | undefined, width: number, height: number): string | undefined {
  if (!rects?.length || !(width > 0 && height > 0)) return undefined;
  const clipped = rects.slice(0, 12).filter(r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite))
    .map(([x, y, w, h]) => [Math.max(0, Math.floor(x * width)), Math.max(0, Math.floor(y * height)),
      Math.min(width, Math.ceil((x + w) * width)), Math.min(height, Math.ceil((y + h) * height))])
    .filter(([x, y, right, bottom]) => x < right && y < bottom)
    .sort((a, b) => a[0] - b[0]);
  if (!clipped.length) return undefined;
  const ys = [...new Set([0, height, ...clipped.flatMap(r => [r[1], r[3]])])].sort((a, b) => a - b);
  let path = '';
  for (let i = 1; i < ys.length; i++) {
    const y = ys[i - 1], bottom = ys[i];
    let x = 0;
    const emit = (right: number) => {
      if (right > x) path += `M${x} ${y}H${right}V${bottom}H${x}Z`;
    };
    for (const [left, top, right, end] of clipped) {
      if (top >= bottom || end <= y) continue;
      emit(left);
      x = Math.max(x, right);
    }
    emit(width);
  }
  return path ? `path("${path}")` : 'inset(100%)';
}

export interface ResolvedVisualShopGood {
  good: ShopGood;
  visualSlot: number;
}

export interface ResolveVisualShopSlotsResult {
  items: ResolvedVisualShopGood[];
  nextHint: ShopSlotLayoutHint;
}

const THEME_VERTICAL_BOUNDS: Readonly<Record<OverlayThemeKey, readonly [top: number, bottom: number]>> = {
  terminal: [808, 1070],
  ursus: [808, 1070],
  closure: [808, 1070],
};

const FUNNY_MODE_IDS = new Set<string>(['mode_multi_funny', 'mode_single_funny']);

export function clampUiScalePercent(uiScalePercent = 100): number {
  if (!Number.isFinite(uiScalePercent)) return 100;
  return Math.max(90, Math.min(100, uiScalePercent));
}

export function normalizeSlotOrderMode(raw: unknown): ShopSlotOrderMode {
  if (typeof raw !== 'string') return 'auto';
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'ltr'
    || normalized === 'left-to-right'
    || normalized === 'normal'
    || normalized === 'asc'
    || normalized === 'packet'
    || normalized === 'fixed'
  ) {
    return 'ltr';
  }
  if (
    normalized === 'rtl'
    || normalized === 'right-to-left'
    || normalized === 'reverse'
    || normalized === 'reversed'
    || normalized === 'desc'
  ) {
    return 'rtl';
  }
  return 'auto';
}

export function normalizeOverlayTheme(theme?: string | null): OverlayThemeKey {
  if (theme === 'ursus') return 'ursus';
  if (theme === 'closure') return 'closure';
  return 'terminal';
}

/**
 * Returns the active shop shelf slot counts for the given Stronghold mode and shop level.
 * Visual slots are right-aligned across indices 0..5 (firstVisual = 6 - totalSlots).
 */
export function getShopSlotCounts(modeId?: string, shopLevel = 1): ShopSlotCounts {
  const level = Number.isFinite(shopLevel) ? Math.trunc(shopLevel) : 1;
  if (level <= 1) {
    return { itemSlots: 1, charSlots: 3, totalSlots: 4 };
  }
  if (level <= 3) {
    return { itemSlots: 1, charSlots: 4, totalSlots: 5 };
  }
  if (level <= 5) {
    if (modeId && FUNNY_MODE_IDS.has(modeId)) {
      return { itemSlots: 1, charSlots: 4, totalSlots: 5 };
    }
    return { itemSlots: 1, charSlots: 5, totalSlots: 6 };
  }
  return { itemSlots: 1, charSlots: 5, totalSlots: 6 };
}

/**
 * Analytical bounding box for visual shop slot 0..5 within the game client viewport.
 */
export function computeShopSlotRect(
  visualSlot: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  theme: OverlayThemeKey = 'closure',
  shopCalibration?: Partial<ShopCalibration> | null,
  autoInsets?: OverlayAutoInsets | null,
): OverlayRect {
  const safeSlot = Math.max(0, Math.min(5, Number.isFinite(visualSlot) ? Math.trunc(visualSlot) : 0));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const clampedScale = clampUiScalePercent(uiScalePercent);
  const cal = normalizeShopCalibration(shopCalibration);
  const insets = resolveEffectiveHorizontalInsets(safeW, safeH, autoInsets);
  const effectiveW = Math.max(1, safeW - insets.left - insets.right);
  const rightEdge = Math.max(1, safeW - insets.right);
  const k = clampedScale / 90;
  const baseScale = Math.min(effectiveW / 1920, safeH / 1080);
  const scale = baseScale * k * (cal.scale / 100);
  const anchor = (k - 1) * baseScale * (cal.scale / 100);
  const [top, bottom] = THEME_VERTICAL_BOUNDS[theme] ?? THEME_VERTICAL_BOUNDS.closure;

  // 1080p: S5 moves 1461 -> 1406, while pitch grows 220 -> 243 (90 -> 100%).
  const pitch = 220 * scale - 13 * anchor;
  const x = rightEdge - 459 * scale - 36 * anchor - (5 - safeSlot) * pitch + cal.offsetX * baseScale;
  const y = safeH - (1080 - top) * scale - 36 * anchor + cal.offsetY * baseScale;
  const width = 210 * scale;
  const height = (bottom - top) * scale + 36 * anchor;

  return { x, y, width, height };
}

/**
 * Analytical bounding boxes for the 4 left-side multiplayer teammate portraits (`avatar`)
 * and their top-aligned upper-half streaming companion strip (`strip`).
 *
 * Calibrated from 2560x1425 (2048x1140 DIP @ 1.25x DPR) real-match capture:
 * - Native square portrait white borders in 1920x1080 Unity reference canvas:
 *   x = 34.9, width = 106.8, height = 106.8, top0 = 205.8, vertical pitch = 127.33.
 * - Right-side strip aligns 1:1 with `avatar.y`, starts 8.5 ref-px right of the portrait border,
 *   and occupies ONLY the upper ~45% (~48 ref-px) so the lower ~55% native status animations
 *   (●●○ preparing dots, sword combat icon, ✓ PERFECT! clear badge) remain 100% unobstructed.
 */
export function computeCompanionSlotGeometry(
  slotIndex: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  totalSlots = 4,
  calibration?: Partial<CompanionCalibration> | null,
  autoInsets?: OverlayAutoInsets | null,
): CompanionSlotGeometry {
  const clampedTotal = Math.max(1, Math.min(4, Number.isFinite(totalSlots) ? Math.trunc(totalSlots) : 4));
  const safeSlot = Math.max(0, Math.min(clampedTotal - 1, Number.isFinite(slotIndex) ? Math.trunc(slotIndex) : 0));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const cal = normalizeCompanionCalibration(calibration);
  const uiFactor = (clampUiScalePercent(uiScalePercent) / 100) * (cal.scale / 100);
  const insets = resolveEffectiveHorizontalInsets(safeW, safeH, autoInsets);
  const insetX = insets.left;
  const effectiveW = Math.max(1, safeW - insets.left - insets.right);
  const baseScale = Math.min(effectiveW / 1920, safeH / 1080);
  const scale = baseScale * uiFactor;

  const centerOffsetSlots = (4 - clampedTotal) * 0.5;
  const avatarYRef100 = 205.5 + (safeSlot + centerOffsetSlots) * 126.8;

  const rawAvatarX = insetX + 32.5 * scale + cal.offsetX * baseScale;
  const clampedAvatarX = Math.max(-120 * baseScale, rawAvatarX);
  const avatarX = Math.round(clampedAvatarX * 10) / 10;
  const avatarY = Math.round((safeH * 0.5 + (avatarYRef100 - 540) * scale + cal.offsetY * baseScale) * 10) / 10;
  const avatarSize = Math.round(109.2 * scale * 10) / 10;

  const stripX = Math.round((clampedAvatarX + (109.2 + 8.5) * scale) * 10) / 10;
  const stripWidth = Math.round(232 * scale * 10) / 10;
  const stripHeight = Math.round(48 * scale * 10) / 10;

  return {
    avatar: {
      x: avatarX,
      y: avatarY,
      width: avatarSize,
      height: avatarSize,
    },
    strip: {
      x: stripX,
      y: avatarY,
      width: stripWidth,
      height: stripHeight,
    },
  };
}

/**
 * Analytical bounding box for the in-game shop LEVEL / upgrade button located to the left
 * of the first visible card slot.
 */
export function computeUpgradeBoxRect(
  totalSlots: number,
  viewportW: number,
  viewportH: number,
  uiScalePercent = 100,
  theme: OverlayThemeKey = 'closure',
  shopCalibration?: Partial<ShopCalibration> | null,
  autoInsets?: OverlayAutoInsets | null,
): OverlayRect {
  const safeTotal = Math.max(1, Math.min(6, Number.isFinite(totalSlots) ? Math.trunc(totalSlots) : 5));
  const firstVisualSlot = Math.max(0, Math.min(5, 6 - safeTotal));
  const safeW = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1920;
  const safeH = Number.isFinite(viewportH) && viewportH > 0 ? viewportH : 1080;
  const firstCard = computeShopSlotRect(firstVisualSlot, safeW, safeH, uiScalePercent, theme, shopCalibration, autoInsets);

  const clampedScale = clampUiScalePercent(uiScalePercent);
  const cal = normalizeShopCalibration(shopCalibration);
  const insets = resolveEffectiveHorizontalInsets(safeW, safeH, autoInsets);
  const effectiveW = Math.max(1, safeW - insets.left - insets.right);
  const k = clampedScale / 90;
  const baseScale = Math.min(effectiveW / 1920, safeH / 1080);
  const scale = baseScale * k * (cal.scale / 100);
  const anchor = (k - 1) * baseScale * (cal.scale / 100);

  let width = 150 * scale;
  const centerX = firstCard.x - 85 * scale;
  let x = centerX - width / 2;
  const minLeft = insets.left + (safeW >= 640 ? 6 : Math.max(2, Math.round(6 * baseScale)));
  if (x < minLeft) {
    const clampedX = minLeft;
    const maxRightGap = Math.max(4, 6 * scale);
    const clampedWidth = Math.max(40 * scale, Math.min(width, firstCard.x - maxRightGap - clampedX));
    x = clampedX;
    width = Math.min(clampedWidth, Math.max(0, firstCard.x - 4 - clampedX));
  }
  const top = 808;
  const bottom = 1070;
  const y = safeH - (1080 - top) * scale - 36 * anchor + cal.offsetY * baseScale;
  const height = (bottom - top) * scale + 36 * anchor;

  return { x, y, width, height };
}

function clampVisualSlot(slot: number): number {
  if (!Number.isFinite(slot)) return 0;
  return Math.max(0, Math.min(5, Math.trunc(slot)));
}

/**
 * Computes the effective shelf slot count (up to 6) accounting for extra-slot effects
 * and preserving the peak count seen within the current refresh even after buying slot 5.
 */
export function computeEffectiveTotalSlots(
  shopGoods: readonly ShopGood[],
  slotCounts: ShopSlotCounts,
  prevObservedSlots = 0,
): number {
  const baseTotal = Math.max(1, Math.min(6, Math.trunc(slotCounts.totalSlots)));
  const prevTotal = Number.isFinite(prevObservedSlots) ? Math.trunc(prevObservedSlots) : 0;
  let maxObservedSlotPlusOne = 0;
  for (const good of shopGoods) {
    const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
    if (s >= 0 && s < 6 && s + 1 > maxObservedSlotPlusOne) {
      maxObservedSlotPlusOne = s + 1;
    }
  }
  return Math.min(6, Math.max(baseTotal, prevTotal, shopGoods.length, maxObservedSlotPlusOne));
}

/**
 * Maps protocol ShopGood.slot indices onto right-aligned visual slots 0..5.
 * In Arknights' AutoChessShopView, wire.py good.slot is ALWAYS right-to-left:
 * slot 0 -> visualSlot 5 (rightmost), slot 1 -> 4, ..., slot 5 -> 0 (leftmost).
 * 'ltr' mode is preserved solely as a manual compatibility fallback in calibration settings.
 */
export function resolveVisualShopSlots(
  shopGoods: readonly ShopGood[],
  slotCounts: ShopSlotCounts,
  _goodsType = 0,
  slotOrderMode: ShopSlotOrderMode = 'auto',
  prevHint: ShopSlotLayoutHint = null,
): ResolveVisualShopSlotsResult {
  if (!shopGoods.length) {
    return { items: [], nextHint: prevHint };
  }

  const mode = normalizeSlotOrderMode(slotOrderMode);

  if (mode === 'ltr') {
    const effectiveTotalSlots = computeEffectiveTotalSlots(shopGoods, slotCounts);
    const effectiveFirstVisual = Math.max(0, Math.min(5, 6 - effectiveTotalSlots));
    const slots = shopGoods.map(g => Math.trunc(Number.isFinite(g.slot) ? g.slot : 0));
    const maxSlot = Math.max(...slots);
    const items = shopGoods.map(good => {
      const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
      const visualSlot = maxSlot < effectiveTotalSlots
        ? clampVisualSlot(effectiveFirstVisual + s)
        : clampVisualSlot(s);
      return { good, visualSlot };
    });
    items.sort((a, b) => a.visualSlot - b.visualSlot);
    return { items, nextHint: null };
  }

  // Standard protocol mapping ('auto' and 'rtl'): slot 0 = rightmost visualSlot 5, descending leftward
  const items = shopGoods.map(good => {
    const s = Math.trunc(Number.isFinite(good.slot) ? good.slot : 0);
    return { good, visualSlot: clampVisualSlot(5 - s) };
  });
  items.sort((a, b) => a.visualSlot - b.visualSlot);
  return { items, nextHint: null };
}
