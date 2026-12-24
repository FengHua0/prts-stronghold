// 青逝痕 Tenkinoko 制作
import type { DesktopThemeId } from '../desktop/desktopTheme';

export interface AndroidOverlayCalibration {
  uiScalePct: number;
  leftOffsetXRef: number;
  leftOffsetYRef: number;
  leftScalePct: number;
  leftPositionLocked: boolean;
  shopOffsetXRef: number;
  shopOffsetYRef: number;
  shopScalePct: number;
  shopPositionLocked: boolean;
  cutoutMode: -1 | 0 | 1 | 2;
}

export const DEFAULT_ANDROID_OVERLAY_CALIBRATION: AndroidOverlayCalibration = {
  uiScalePct: 100,
  leftOffsetXRef: 0,
  leftOffsetYRef: 0,
  leftScalePct: 100,
  leftPositionLocked: false,
  shopOffsetXRef: 0,
  shopOffsetYRef: 0,
  shopScalePct: 100,
  shopPositionLocked: false,
  cutoutMode: -1,
};

export type CalibrationTarget = 'left' | 'shop';

// 一次只提交改动的值或单条指令，指令和确认位不能混进持久化设置。
export type AndroidCalibrationPatch =
  | (Partial<AndroidOverlayCalibration> & { confirmStandard?: true })
  | { cutoutMarginPct: number }
  | { resetCalibration: CalibrationTarget }
  | { undoCalibration: CalibrationTarget }
  | { pickTarget: CalibrationTarget };

export interface AndroidOverlayDiagnostics {
  canUndoLeft?: boolean;
  canUndoShop?: boolean;
  calibrationScreen?: string;
  leftHintScale?: number;
  shopHintScale?: number;
  leftFitScale?: number;
  shopFitScale?: number;
  calibrationReady?: boolean;
  manualPointPick?: boolean;
  calibrationPick?: CalibrationTarget | '';
  calibrationNotice?: string;
  screenWidth?: number;
  screenHeight?: number;
  cutoutLeft?: number;
  cutoutRight?: number;
  autoInsetLocked?: boolean;
  autoInsetLeft?: number;
  autoInsetRight?: number;
  targetCount?: number;
}

export type HudDock = 'center' | 'right' | 'left';
export type HudLeftMode = 'auto' | 'bonds' | 'leak' | 'dps' | 'off';
export type HudLeftStyle = 'minimal' | 'frosted';

export interface HudV2Prefs {
  dock: HudDock;
  leftMode: HudLeftMode;
  hasLeftMode: boolean;
  hasShopHighlight: boolean;
  leftStyle: HudLeftStyle;
  widePanel: boolean;
  alphaIndex: number;
  alphaPct: number;
  legacyBall: boolean;
  showLeftWhenCollapsed: boolean;
  showShopWhenCollapsed: boolean;
  theme: DesktopThemeId;
  shopHighlight: boolean;
  cutoutMarginPct: number;
  supportsShopPositionLock: boolean;
  supportsLeftPositionLock: boolean;
  calibration: AndroidOverlayCalibration;
  diagnostics: AndroidOverlayDiagnostics;
}

// 首次读取用标准值；变更通知可能只带一个字段，其余沿用当前值。
export function parseHudPrefsJson(
  raw: unknown,
  fallbackTheme: DesktopThemeId = 'closure',
  previous?: HudV2Prefs,
): HudV2Prefs {
  const defaults: HudV2Prefs = previous ?? {
    dock: 'center',
    leftMode: 'auto',
    hasLeftMode: false,
    hasShopHighlight: false,
    leftStyle: 'minimal',
    widePanel: false,
    alphaIndex: 0,
    alphaPct: 100,
    legacyBall: false,
    showLeftWhenCollapsed: true,
    showShopWhenCollapsed: true,
    theme: fallbackTheme,
    shopHighlight: true,
    cutoutMarginPct: -1,
    supportsShopPositionLock: false,
    supportsLeftPositionLock: false,
    calibration: { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION },
    diagnostics: {
      canUndoLeft: false, canUndoShop: false, leftFitScale: 0, shopFitScale: 0,
      calibrationReady: false, manualPointPick: false, calibrationPick: '', calibrationNotice: '',
    },
  };
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return defaults;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return defaults;
  const dock: HudDock = obj.dock === 'right' || obj.dock === 'left' || obj.dock === 'center' ? obj.dock : defaults.dock;
  const leftMode =
    obj.leftMode === 'auto' || obj.leftMode === 'bonds' || obj.leftMode === 'leak' || obj.leftMode === 'dps' || obj.leftMode === 'off'
      ? obj.leftMode
      : undefined;
  const leftStyle: HudLeftStyle = obj.leftStyle === 'frosted' || obj.leftStyle === 'minimal' ? obj.leftStyle : defaults.leftStyle;
  const alphaIndex = typeof obj.alphaIndex === 'number' && Number.isFinite(obj.alphaIndex)
    ? Math.max(0, Math.min(2, Math.trunc(obj.alphaIndex)))
    : defaults.alphaIndex;
  const alphaPct = typeof obj.alphaPct === 'number' && Number.isFinite(obj.alphaPct)
    ? Math.trunc(obj.alphaPct)
    : typeof obj.alphaIndex === 'number' ? (alphaIndex === 1 ? 86 : alphaIndex === 2 ? 72 : 100) : defaults.alphaPct;
  const theme: DesktopThemeId =
    obj.theme === 'closure' || obj.theme === 'protocol' || obj.theme === 'ursus' || obj.theme === 'endfield'
      ? obj.theme
      : defaults.theme;
  const shopHighlight = typeof obj.shopHighlight === 'boolean' ? obj.shopHighlight : defaults.shopHighlight;
  const rawCutout = obj.cutoutMarginPct;
  const cutoutMarginPct = typeof rawCutout === 'number' && Number.isFinite(rawCutout)
    ? (rawCutout < 0 ? -1 : Math.min(12, Math.trunc(rawCutout)))
    : defaults.cutoutMarginPct;
  const clampInt = (val: unknown, min: number, max: number, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.trunc(val))) : fallback;
  const rawCutoutMode = clampInt(obj.calCutoutMode, -1, 2, defaults.calibration.cutoutMode) as -1 | 0 | 1 | 2;
  const calibration: AndroidOverlayCalibration = {
    uiScalePct: clampInt(obj.calUiScale, 90, 100, defaults.calibration.uiScalePct),
    leftOffsetXRef: clampInt(obj.calLeftX, -120, 120, defaults.calibration.leftOffsetXRef),
    leftOffsetYRef: clampInt(obj.calLeftY, -120, 120, defaults.calibration.leftOffsetYRef),
    leftScalePct: clampInt(obj.calLeftScale, 85, 115, defaults.calibration.leftScalePct),
    leftPositionLocked: typeof obj.leftPositionLocked === 'boolean' ? obj.leftPositionLocked : defaults.calibration.leftPositionLocked,
    shopOffsetXRef: clampInt(obj.calShopX, -120, 120, defaults.calibration.shopOffsetXRef),
    shopOffsetYRef: clampInt(obj.calShopY, -120, 120, defaults.calibration.shopOffsetYRef),
    shopScalePct: clampInt(obj.calShopScale, 85, 115, defaults.calibration.shopScalePct),
    shopPositionLocked: typeof obj.shopPositionLocked === 'boolean' ? obj.shopPositionLocked : defaults.calibration.shopPositionLocked,
    cutoutMode: rawCutoutMode,
  };
  const prior = defaults.diagnostics;
  const fitScale = (value: unknown, fallback = 0) =>
    value === undefined ? fallback : typeof value === 'number' && Number.isInteger(value) && value >= 90 && value <= 100 ? value : 0;
  const diagnostics: AndroidOverlayDiagnostics = {
    canUndoLeft: typeof obj.canUndoLeft === 'boolean' ? obj.canUndoLeft : prior.canUndoLeft ?? false,
    canUndoShop: typeof obj.canUndoShop === 'boolean' ? obj.canUndoShop : prior.canUndoShop ?? false,
    calibrationScreen: typeof obj.calibrationScreen === 'string' ? obj.calibrationScreen : prior.calibrationScreen,
    leftHintScale: fitScale(obj.leftHintScale, prior.leftHintScale),
    shopHintScale: fitScale(obj.shopHintScale, prior.shopHintScale),
    leftFitScale: fitScale(obj.leftFitScale, prior.leftFitScale),
    shopFitScale: fitScale(obj.shopFitScale, prior.shopFitScale),
    calibrationReady: typeof obj.calibrationReady === 'boolean' ? obj.calibrationReady : prior.calibrationReady ?? false,
    manualPointPick: typeof obj.manualPointPick === 'boolean' ? obj.manualPointPick : prior.manualPointPick ?? false,
    calibrationPick: obj.calibrationPick === 'left' || obj.calibrationPick === 'shop' || obj.calibrationPick === ''
      ? obj.calibrationPick : prior.calibrationPick ?? '',
    calibrationNotice: typeof obj.calibrationNotice === 'string' ? obj.calibrationNotice.trim() : prior.calibrationNotice ?? '',
    screenWidth: typeof obj.screenWidth === 'number' && obj.screenWidth > 0 ? Math.trunc(obj.screenWidth) : defaults.diagnostics.screenWidth,
    screenHeight: typeof obj.screenHeight === 'number' && obj.screenHeight > 0 ? Math.trunc(obj.screenHeight) : defaults.diagnostics.screenHeight,
    cutoutLeft: typeof obj.cutoutLeft === 'number' ? Math.max(0, Math.trunc(obj.cutoutLeft)) : defaults.diagnostics.cutoutLeft,
    cutoutRight: typeof obj.cutoutRight === 'number' ? Math.max(0, Math.trunc(obj.cutoutRight)) : defaults.diagnostics.cutoutRight,
    autoInsetLocked: typeof obj.autoInsetLocked === 'boolean' ? obj.autoInsetLocked : defaults.diagnostics.autoInsetLocked,
    autoInsetLeft: typeof obj.autoInsetLeft === 'number'
      ? (obj.autoInsetLeft >= 0 ? Math.trunc(obj.autoInsetLeft) : undefined) : defaults.diagnostics.autoInsetLeft,
    autoInsetRight: typeof obj.autoInsetRight === 'number'
      ? (obj.autoInsetRight >= 0 ? Math.trunc(obj.autoInsetRight) : undefined) : defaults.diagnostics.autoInsetRight,
    targetCount: typeof obj.targetCount === 'number' && obj.targetCount >= 0 ? Math.trunc(obj.targetCount) : defaults.diagnostics.targetCount,
  };
  return {
    dock,
    leftMode: leftMode ?? defaults.leftMode,
    hasLeftMode: defaults.hasLeftMode || leftMode !== undefined,
    hasShopHighlight: defaults.hasShopHighlight || typeof obj.shopHighlight === 'boolean',
    leftStyle,
    widePanel: obj.widePanel === undefined ? defaults.widePanel : Boolean(obj.widePanel),
    alphaIndex,
    alphaPct,
    legacyBall: obj.legacyBall === undefined ? defaults.legacyBall : Boolean(obj.legacyBall),
    showLeftWhenCollapsed: typeof obj.showLeftWhenCollapsed === 'boolean' ? obj.showLeftWhenCollapsed : defaults.showLeftWhenCollapsed,
    showShopWhenCollapsed: typeof obj.showShopWhenCollapsed === 'boolean' ? obj.showShopWhenCollapsed : defaults.showShopWhenCollapsed,
    theme,
    shopHighlight,
    cutoutMarginPct,
    // 旧桥也有 setOverlayCalibration；仅以实际回传的布尔字段判定支持。
    supportsLeftPositionLock: defaults.supportsLeftPositionLock || typeof obj.leftPositionLocked === 'boolean',
    supportsShopPositionLock: defaults.supportsShopPositionLock || typeof obj.shopPositionLocked === 'boolean',
    calibration,
    diagnostics,
  };
}

export function resetCalibrationPatch(supportsShopPositionLock = false, supportsLeftPositionLock = false): Partial<AndroidOverlayCalibration> {
  const patch: Partial<AndroidOverlayCalibration> = { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION };
  if (!supportsShopPositionLock) delete patch.shopPositionLocked;
  if (!supportsLeftPositionLock) {
    delete patch.leftScalePct;
    delete patch.leftPositionLocked;
  }
  return patch;
}

export type CalibrationState = Pick<HudV2Prefs, 'supportsLeftPositionLock' | 'supportsShopPositionLock' | 'calibration' | 'diagnostics'>;

export function calibrationFrame(state: CalibrationState, target: CalibrationTarget, overlay: boolean) {
  const { calibration, diagnostics, supportsLeftPositionLock: dual } = state;
  const left = target === 'left';
  const locked = left ? calibration.leftPositionLocked : calibration.shopPositionLocked;
  const fit = (left ? diagnostics.leftFitScale : diagnostics.shopFitScale) ?? 0;
  // 旧桥没有逐框识别结果，也不能拿共享挖孔锚点冒充商店识别比例。
  const ready = dual ? diagnostics.calibrationReady === true
    : Boolean(diagnostics.screenWidth && diagnostics.screenHeight && diagnostics.autoInsetLocked);
  // 撤销可恢复独立于当前全局设置的物理锁；未锁时手动 UI 缩放优先。
  const manual = calibration.uiScalePct !== 100;
  const hint = (left ? diagnostics.leftHintScale : diagnostics.shopHintScale) ?? 0;
  const detected = fit > 0;
  const baseScale = (locked || !manual) && detected ? fit : calibration.uiScalePct;
  const status = locked ? `已锁定 · ${baseScale}%`
    : !ready ? (overlay ? '等待游戏' : '打开悬浮窗')
    : manual ? `手动缩放 · ${baseScale}%`
    : detected ? `自动对齐 · ${baseScale}%` : hint ? `暂估对齐 · ${hint}%` : '标准对齐';
  return {
    locked, ready, status, fit,
    supportsLock: left ? dual : state.supportsShopPositionLock,
    canUndo: (left ? diagnostics.canUndoLeft : diagnostics.canUndoShop) === true,
  };
}

export interface AndroidHudBridge {
  getHudPrefsJson?(): string;
  setLeftCompanionMode?(mode: HudLeftMode): void;
  setShopHighlightEnabled?(enabled: boolean): void;
  setShowLeftWhenCollapsed?(enabled: boolean): void;
  setShowShopWhenCollapsed?(enabled: boolean): void;
  setCutoutMarginPct?(pct: number): void;
  setOverlayCalibration?(json: string): void;
}

// 通知可能是增量，也可能是延迟送达的旧快照。冲突字段以此刻的原生读数为准。
export function mergeHudReceipt(previous: HudV2Prefs, detail: unknown, snapshot: unknown): HudV2Prefs {
  const delta = parseHudPrefsJson(detail, previous.theme, previous);
  return parseHudPrefsJson(snapshot, delta.theme, delta);
}

// 返回值只表示已发出指令；是否生效必须看回执，不将指令合并进 UI 状态。
export function sendCalibrationPatch(
  bridge: AndroidHudBridge, displayed: CalibrationState, overlay: boolean, patch: AndroidCalibrationPatch,
): boolean {
  if (!bridge.setOverlayCalibration) return false;
  const dual = displayed.supportsLeftPositionLock;
  if (!dual && ('leftScalePct' in patch || 'leftPositionLocked' in patch || 'confirmStandard' in patch
    || 'pickTarget' in patch || 'resetCalibration' in patch || 'undoCalibration' in patch)) return false;
  if ('shopPositionLocked' in patch && !displayed.supportsShopPositionLock) return false;
  if ('pickTarget' in patch && !overlay) return false;

  const lockTarget = 'leftPositionLocked' in patch && patch.leftPositionLocked ? 'left'
    : 'shopPositionLocked' in patch && patch.shopPositionLocked ? 'shop' : undefined;
  const expectedScreen = displayed.diagnostics.calibrationScreen;
  if ('cutoutMarginPct' in patch && !expectedScreen) return false;
  if (expectedScreen || lockTarget || 'pickTarget' in patch || 'undoCalibration' in patch) {
    // 从显示到点击之间游戏可能已切到后台，不能沿用过期 ready 或给新识别结果套用旧确认。
    const current = parseHudPrefsJson(bridge.getHudPrefsJson?.());
    if (dual !== current.supportsLeftPositionLock || expectedScreen !== current.diagnostics.calibrationScreen) return false;
    if ('pickTarget' in patch && (!current.diagnostics.calibrationReady || current.diagnostics.calibrationPick)) return false;
    if ('undoCalibration' in patch && !calibrationFrame(current, patch.undoCalibration, overlay).canUndo) return false;
    if (lockTarget) {
      const frame = calibrationFrame(current, lockTarget, overlay);
      if (!frame.supportsLock || !frame.ready || frame.locked
        || frame.fit !== calibrationFrame(displayed, lockTarget, overlay).fit
        || (dual && (frame.fit === 0) !== ('confirmStandard' in patch && patch.confirmStandard === true))) return false;
    }
  }
  bridge.setOverlayCalibration(JSON.stringify({
    ...patch, ...(expectedScreen ? { expectedScreen } : {}),
  }));
  return true;
}
