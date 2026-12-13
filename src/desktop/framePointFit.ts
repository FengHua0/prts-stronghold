// 青逝痕 Tenkinoko 制作
import {
  computeCompanionSlotGeometry, computeShopSlotRect, resolveEffectiveHorizontalInsets,
  type OverlayAutoInsets, type OverlayRect, type OverlayThemeKey,
} from './shopOverlayGeometry';
import type { CalibrationTarget } from './shopTargetStore';

export interface PickGrid {
  target: CalibrationTarget;
  width: number;
  height: number;
  uiScale: number;
  count: number;
  theme: OverlayThemeKey;
  insets?: OverlayAutoInsets | null;
}
export interface FramePoint { x: number; y: number }

// Invert the real renderer, not a second table of portrait and shop constants.
// Points refer to the first and last slot centres, including sold-out slots.
export function fitFramePoints(grid: PickGrid, a: FramePoint, b: FramePoint) {
  const { width, height, uiScale, target, count, theme, insets } = grid;
  const left = target === 'left';
  if (!Number.isInteger(count) || count < (left ? 2 : 4) || count > (left ? 4 : 6)
    || ![width, height, uiScale, a.x, a.y, b.x, b.y].every(Number.isFinite)
    || width < 160 || height < 90 || uiScale < 90 || uiScale > 100
    || [a,b].some(p => p.x < 0 || p.y < 0 || p.x >= width || p.y >= height)) return null;
  const rect = (i: number, scale: number, offsetX = 0, offsetY = 0): OverlayRect => left
    ? computeCompanionSlotGeometry(i, width, height, uiScale, count, { offsetX, offsetY, scale }, insets).avatar
    : computeShopSlotRect(i + 6 - count, width, height, uiScale, theme, { offsetX, offsetY, scale }, insets);
  const margins = resolveEffectiveHorizontalInsets(width, height, insets);
  const unit = Math.min((width - margins.left - margins.right) / 1920, height / 1080);
  const span = left ? b.y - a.y : b.x - a.x;
  const drift = left ? b.x - a.x : b.y - a.y;
  if (span <= 0 || Math.abs(drift) > Math.max(7, 26 * unit)) return null;
  const start = rect(0, 100), end = rect(count - 1, 100);
  const scale = Math.round(100 * span / (left ? end.y - start.y : end.x - start.x));
  if (scale < 85 || scale > 115) return null;
  const first = rect(0, scale), last = rect(count - 1, scale);
  const offsetX = Math.round((a.x + b.x - first.x - last.x - first.width) / (2 * unit));
  const offsetY = Math.round((a.y + b.y - first.y - last.y - first.height) / (2 * unit));
  if (Math.abs(offsetX) > 120 || Math.abs(offsetY) > 120) return null;
  const boxes = Array.from({ length: count }, (_, i) => rect(i, scale, offsetX, offsetY));
  return { offsetX, offsetY, scale, boxes };
}
