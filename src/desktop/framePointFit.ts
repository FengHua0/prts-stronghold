// 青逝痕 Tenkinoko 制作
import {
  computeCompanionSlotGeometry, computeShopSlotRect, resolveEffectiveHorizontalInsets,
  type CompanionCalibration, type OverlayAutoInsets, type OverlayRect, type OverlayThemeKey,
} from './shopOverlayGeometry';
import type { CalibrationTarget, FrameBases, FrameBasis, GameOverlayBridgeState, GameOverlayPrefsPatch } from './shopTargetStore';

export interface PickGrid {
  target: CalibrationTarget;
  width: number;
  height: number;
  uiScale: number;
  count: number;
  theme: OverlayThemeKey;
  insets?: OverlayAutoInsets | null;
  standardInsets?: OverlayAutoInsets | null;
  autoInsets?: OverlayAutoInsets | null;
  configuredScale?: number;
  originalUiScale?: number;
}
export interface FramePoint { x: number; y: number }

// 未取点用原预览；null 表示本轮拟合失败，不能复用上一次成功的草稿。
export type FrameFits = Partial<Record<CalibrationTarget, CompanionCalibration | null>>;

export function frameDraftPatch(target: CalibrationTarget, initial: Record<CalibrationTarget, CompanionCalibration>,
  fits: FrameFits, first: FramePoint | null, bases?: FrameBases, resetSeq?: number) {
  const left = fits.left ?? initial.left, shop = fits.shop ?? initial.shop;
  return {
    pickAction: 'draft', pickTarget: target,
    ...(bases ? { pickBases: bases, pickResetSeq: resetSeq } : {}),
    pickTargets: (['left', 'shop'] as const).filter(key => fits[key]),
    pickPartial: first !== null || fits.left === null || fits.shop === null,
    companionOffsetX: left.offsetX, companionOffsetY: left.offsetY, companionScale: left.scale,
    shopOffsetX: shop.offsetX, shopOffsetY: shop.offsetY, shopScale: shop.scale,
  } satisfies GameOverlayPrefsPatch;
}

// 主进程也会在拒收草稿时返回当前状态，不能把上一次点选的回执当作已接管。
export function frameDraftAccepted(draft: ReturnType<typeof frameDraftPatch>, pickId: number,
  reply: Pick<GameOverlayBridgeState, 'pickId' | 'pickTarget' | 'pickDraft' | 'pickPartial' | 'calibrationPending' | 'pickBases' | 'pickResetSeq' | 'pickTargets'>) {
  const saved = reply.pickDraft;
  return reply.pickId === pickId && reply.pickTarget === draft.pickTarget && reply.calibrationPending === false
    && (!draft.pickBases || (draft.pickResetSeq === reply.pickResetSeq
      && reply.pickTargets?.length === draft.pickTargets.length && draft.pickTargets.every((t, i) => reply.pickTargets?.[i] === t)
      && draft.pickBases.left === reply.pickBases?.left && draft.pickBases.shop === reply.pickBases?.shop))
    && Boolean(reply.pickPartial) === draft.pickPartial && !!saved
    && saved.companionOffsetX === draft.companionOffsetX && saved.companionOffsetY === draft.companionOffsetY
    && saved.companionScale === draft.companionScale && saved.shopOffsetX === draft.shopOffsetX
    && saved.shopOffsetY === draft.shopOffsetY && saved.shopScale === draft.shopScale;
}

export function frameBoxes(grid: PickGrid, cal: CompanionCalibration) {
  const { count, width, height, uiScale, theme, insets } = grid;
  return Array.from({ length: count }, (_, i) => grid.target === 'left'
    ? computeCompanionSlotGeometry(i, width, height, uiScale, count, cal, insets).avatar
    : computeShopSlotRect(i + 6 - count, width, height, uiScale, theme, cal, insets));
}

export function visibleCalibration(grid: PickGrid, cal: CompanionCalibration): CompanionCalibration {
  const { width, height } = grid;
  // 校准保存后人数或商店等级仍会变，检查整排，不能只检查当前可见卡槽。
  const full = { ...grid, count: grid.target === 'left' ? 4 : 6 };
  const inside = (r: OverlayRect) => r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0
    && r.x + r.width <= width && r.y + r.height <= height;
  const boxes = frameBoxes(full, cal);
  if (boxes.every(inside)) return cal;
  const margins = resolveEffectiveHorizontalInsets(width, height, grid.insets);
  const unit = Math.min((width - margins.left - margins.right) / 1920, height / 1080);
  const first = boxes[0], last = boxes[boxes.length - 1];
  const move = (offset: number, start: number, end: number, limit: number) =>
    offset + Math.ceil(Math.max(0, -start) / unit) - Math.ceil(Math.max(0, end - limit) / unit);
  const moved = { scale: cal.scale,
    offsetX: move(cal.offsetX, first.x, last.x + last.width, width),
    offsetY: move(cal.offsetY, first.y, last.y + last.height, height) };
  if (Math.abs(moved.offsetX) <= 120 && Math.abs(moved.offsetY) <= 120 && frameBoxes(full, moved).every(inside)) return moved;
  return { offsetX: 0, offsetY: 0, scale: 100 };
}

// Invert the real renderer, not a second table of portrait and shop constants.
export function fitFramePoints(grid: PickGrid, a: FramePoint, b: FramePoint) {
  const { width, height, uiScale, target, count, theme, insets } = grid;
  const left = target === 'left';
  if (!Number.isInteger(count) || count < (left ? 2 : 4) || count > (left ? 4 : 6)
    || ![width, height, uiScale, a.x, a.y, b.x, b.y].every(Number.isFinite)
    || width < 160 || height < 90 || uiScale < 90 || uiScale > 100
    || [a,b].some(p => p.x < 0 || p.y < 0 || p.x >= width || p.y >= height)) return null;
  const rect = (i: number, scale: number): OverlayRect => left
    ? computeCompanionSlotGeometry(i, width, height, uiScale, count, { scale }, insets).avatar
    : computeShopSlotRect(i + 6 - count, width, height, uiScale, theme, { scale }, insets);
  const margins = resolveEffectiveHorizontalInsets(width, height, insets);
  const unit = Math.min((width - margins.left - margins.right) / 1920, height / 1080);
  const span = left ? b.y - a.y : b.x - a.x;
  const drift = left ? b.x - a.x : b.y - a.y;
  if (span <= 0 || (left ? Math.abs(drift) > Math.max(7, 26 * unit) : drift <= 0)) return null;
  const start = rect(0, 100), end = rect(count - 1, 100);
  const scale = Math.round(100 * span / (left ? end.y - start.y : end.x + end.width - start.x));
  if (scale < 85 || scale > 115) return null;
  const first = rect(0, scale), last = rect(count - 1, scale);
  if (!left && Math.abs(drift - last.height) > Math.max(7, 52 * unit)) return null;
  const offsetX = Math.round((a.x + b.x - first.x - last.x - first.width) / (2 * unit));
  const offsetY = Math.round((a.y + b.y - first.y - last.y - first.height) / (2 * unit));
  if (Math.abs(offsetX) > 120 || Math.abs(offsetY) > 120) return null;
  return { offsetX, offsetY, scale };
}

// A 3440×1440 client can place the portrait rail 273 physical pixels from
// the edge. Switch the physical basis before applying the bounded fine offset.
export function frameGridForBasis(grid: PickGrid, basis: FrameBasis): PickGrid {
  const insets = basis === 'edge' ? { left: 0, right: 0, locked: true }
    : basis === 'center' ? grid.standardInsets : grid.autoInsets ?? grid.standardInsets;
  const configured = grid.configuredScale ?? 100;
  const originalUiScale = grid.originalUiScale ?? grid.uiScale;
  const uiScale = basis === 'auto' || basis === 'detected'
    ? configured === 100 ? insets?.uiScale ?? 100 : configured
    : originalUiScale;
  return { ...grid, insets, uiScale, originalUiScale };
}

export function fitFramePlacement(grid: PickGrid, a: FramePoint, b: FramePoint, basis?: FrameBasis) {
  const current = fitFramePoints(grid, a, b);
  let best = current ? { grid, fit: current, basis: basis === 'auto' ? 'detected' as const : basis } : null;
  if (!grid.standardInsets?.left) return best;
  for (const candidate of ['edge', 'center'] as const) {
    const next = frameGridForBasis(grid, candidate);
    const fit = fitFramePoints(next, a, b);
    // Keep a measured asymmetric profile on a tie or a rounding difference.
    if (fit && (!best || Math.abs(fit.offsetX) + 1 < Math.abs(best.fit.offsetX))) {
      best = { grid: next, fit, basis: candidate };
    }
  }
  return best;
}
