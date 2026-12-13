// 青逝痕 Tenkinoko 制作
import type { DesktopThemeId } from '../desktop/desktopTheme';

export interface AndroidOverlayCalibration {
  uiScalePct: number;
  leftOffsetXRef: number;
  leftOffsetYRef: number;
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
  shopOffsetXRef: 0,
  shopOffsetYRef: 0,
  shopScalePct: 100,
  shopPositionLocked: false,
  cutoutMode: -1,
};

export interface AndroidOverlayDiagnostics {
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
  leftStyle: HudLeftStyle;
  widePanel: boolean;
  alphaIndex: number;
  alphaPct: number;
  legacyBall: boolean;
  theme: DesktopThemeId;
  shopHighlight: boolean;
  cutoutMarginPct: number;
  supportsShopPositionLock: boolean;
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
    leftStyle: 'minimal',
    widePanel: false,
    alphaIndex: 0,
    alphaPct: 100,
    legacyBall: false,
    theme: fallbackTheme,
    shopHighlight: true,
    cutoutMarginPct: -1,
    supportsShopPositionLock: false,
    calibration: { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION },
    diagnostics: {},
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
  const leftMode: HudLeftMode =
    obj.leftMode === 'auto' || obj.leftMode === 'bonds' || obj.leftMode === 'leak' || obj.leftMode === 'dps' || obj.leftMode === 'off'
      ? obj.leftMode
      : defaults.leftMode;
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
    ? (rawCutout < 0 ? -1 : Math.max(0, Math.min(12, Math.trunc(rawCutout))))
    : defaults.cutoutMarginPct;
  const clampInt = (val: unknown, min: number, max: number, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.trunc(val))) : fallback;
  const rawCutoutMode = clampInt(obj.calCutoutMode, -1, 2, defaults.calibration.cutoutMode) as -1 | 0 | 1 | 2;
  const calibration: AndroidOverlayCalibration = {
    uiScalePct: clampInt(obj.calUiScale, 90, 100, defaults.calibration.uiScalePct),
    leftOffsetXRef: clampInt(obj.calLeftX, -120, 120, defaults.calibration.leftOffsetXRef),
    leftOffsetYRef: clampInt(obj.calLeftY, -120, 120, defaults.calibration.leftOffsetYRef),
    shopOffsetXRef: clampInt(obj.calShopX, -120, 120, defaults.calibration.shopOffsetXRef),
    shopOffsetYRef: clampInt(obj.calShopY, -120, 120, defaults.calibration.shopOffsetYRef),
    shopScalePct: clampInt(obj.calShopScale, 85, 115, defaults.calibration.shopScalePct),
    shopPositionLocked: typeof obj.shopPositionLocked === 'boolean' ? obj.shopPositionLocked : defaults.calibration.shopPositionLocked,
    cutoutMode: rawCutoutMode,
  };
  const diagnostics: AndroidOverlayDiagnostics = {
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
    leftMode,
    leftStyle,
    widePanel: obj.widePanel === undefined ? defaults.widePanel : Boolean(obj.widePanel),
    alphaIndex,
    alphaPct,
    legacyBall: obj.legacyBall === undefined ? defaults.legacyBall : Boolean(obj.legacyBall),
    theme,
    shopHighlight,
    cutoutMarginPct,
    // 旧桥也有 setOverlayCalibration；仅以实际回传的布尔字段判定支持。
    supportsShopPositionLock: defaults.supportsShopPositionLock || typeof obj.shopPositionLocked === 'boolean',
    calibration,
    diagnostics,
  };
}

export function applyCalibrationPatch(prev: HudV2Prefs, patch: Partial<AndroidOverlayCalibration>): HudV2Prefs {
  return {
    ...prev,
    cutoutMarginPct: patch.cutoutMode !== undefined ? -1 : prev.cutoutMarginPct,
    calibration: { ...prev.calibration, ...patch },
  };
}

export function resetCalibrationPatch(supportsShopPositionLock: boolean): Partial<AndroidOverlayCalibration> {
  const patch: Partial<AndroidOverlayCalibration> = { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION };
  if (!supportsShopPositionLock) delete patch.shopPositionLocked;
  return patch;
}
