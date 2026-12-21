// 青逝痕 Tenkinoko 制作
import { frameDraftPatch, visibleCalibration, type PickGrid } from './framePointFit';
import { resolveEffectiveHorizontalInsets, type CompanionCalibration } from './shopOverlayGeometry';
import type { CalibrationTarget, FrameBasis } from './shopTargetStore';

export interface FrameEdit {
  grid: PickGrid;
  fit?: CompanionCalibration | null;
  basis?: FrameBasis;
  previous?: FrameEdit;
}

export function frameMoveSteps({ width, height, insets }: PickGrid, percent: boolean) {
  if (!percent) return { offsetX: 1, offsetY: 1 };
  const margins = resolveEffectiveHorizontalInsets(width, height, insets);
  const usable = width - margins.left - margins.right;
  const unit = Math.min(usable / 1920, height / 1080);
  return { offsetX: Math.round(usable * .001 / unit), offsetY: Math.round(height * .001 / unit) };
}

// 同一次长按的所有微调都指向按下之前的草稿。恢复自动后再微调，须改回可锁定的实测基准。
export function nudgeFrame(edit: FrameEdit, initial: CompanionCalibration, key: keyof CompanionCalibration,
  delta: number, previous = edit): FrameEdit | null {
  const fit = edit.fit ?? initial;
  const [min, max] = key === 'scale' ? [85, 115] : [-120, 120];
  const value = Math.min(max, Math.max(min, fit[key] + delta));
  if (value === fit[key]) return null;
  const next = { ...fit, [key]: value };
  if (visibleCalibration(edit.grid, next) !== next) return null;
  return { grid: edit.grid, basis: edit.basis === 'auto' ? 'detected' : edit.basis, fit: next, previous };
}

// 未选中的组保留在本次界面内，仅把当前组交给主进程确认，切组后不会误写另一份草稿。
export function selectedFrameDraft(initial: Record<CalibrationTarget, CompanionCalibration>,
  { grid: { target }, fit, basis }: FrameEdit, picking: boolean, resetSeq?: number) {
  const draft = frameDraftPatch(target, initial, { [target]: fit }, null,
    resetSeq === undefined ? undefined : basis ? { [target]: basis } : {}, resetSeq);
  return { ...draft, pickPartial: picking || draft.pickPartial };
}
