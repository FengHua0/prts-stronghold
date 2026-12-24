// 青逝痕 Tenkinoko 制作
import { usePanelVisible } from './usePanelVisible';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopThemeId } from '../desktop/desktopTheme';
import { useRememberLeftMode } from '../shared/leftMarkerMode';
import {
  mergeHudReceipt,
  parseHudPrefsJson,
  sendCalibrationPatch,
  type AndroidCalibrationPatch,
  type AndroidHudBridge,
  type HudLeftMode,
} from './androidHudPrefs';

function snapshot(bridge?: AndroidHudBridge) {
  try { return bridge?.getHudPrefsJson?.(); } catch { return undefined; }
}

export function listenForDrawerWake() {
  let frame: number | undefined;
  let restore: (() => void) | undefined;
  const wake = () => {
    if (frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      const root = document.getElementById('root');
      if (!root) { frame = undefined; return; }
      // 只改变合成提示，不改变实际透明度或 fixed 子元素的定位基准。
      const previous = root.style.willChange;
      root.style.willChange = 'opacity';
      restore = () => { root.style.willChange = previous; };
      frame = window.requestAnimationFrame(() => {
        restore?.();
        restore = undefined;
        frame = undefined;
        window.dispatchEvent(new Event('resize'));
      });
    });
  };
  window.addEventListener('prts-overlay-expanded', wake);
  window.addEventListener('prts-overlay-wake', wake);
  return () => {
    window.removeEventListener('prts-overlay-expanded', wake);
    window.removeEventListener('prts-overlay-wake', wake);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    restore?.();
  };
}

export function useAndroidHudPrefs(
  bridge: AndroidHudBridge | undefined, theme: DesktopThemeId, overlay: boolean, sheetOpen: boolean,
) {
  const [hudPrefs, setHudPrefs] = useState(() => parseHudPrefsJson(snapshot(bridge), theme));
  useRememberLeftMode(hudPrefs.hasLeftMode ? hudPrefs.leftMode : undefined);
  const [switchError, setSwitchError] = useState('');
  const [calibrationError, setCalibrationError] = useState('');
  const lastSnapshot = useRef<string | undefined>(undefined);
  useEffect(() => overlay ? listenForDrawerWake() : undefined, [overlay]);
  const refresh = useCallback((detail?: unknown) => {
    const raw = snapshot(bridge);
    if (detail === undefined && raw === lastSnapshot.current) return;
    lastSnapshot.current = raw;
    setHudPrefs(prev => mergeHudReceipt(prev, detail, raw));
  }, [bridge]);

  useEffect(() => {
    const onChanged = (event: Event) => refresh((event as CustomEvent).detail);
    const reread = () => refresh();
    window.addEventListener('prts-hud-prefs-changed', onChanged);
    window.addEventListener('prts-overlay-expanded', reread);
    window.addEventListener('focus', reread);
    return () => {
      window.removeEventListener('prts-hud-prefs-changed', onChanged);
      window.removeEventListener('prts-overlay-expanded', reread);
      window.removeEventListener('focus', reread);
    };
  }, [refresh]);

  const visible = usePanelVisible();
  useEffect(() => {
    if (!visible) return;
    setCalibrationError('');
    if (!bridge?.getHudPrefsJson) return;
    // 主应用不一定收到悬浮窗事件；恢复可见时同步开关，只有打开选牌库才轮询。
    refresh();
    if (!sheetOpen) return;
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [sheetOpen, bridge, refresh, visible]);

  const changeSwitch = (write: () => void) => {
    try {
      write();
      setSwitchError('');
    } catch {
      setSwitchError('开关未保存，请重新打开悬浮窗。');
    }
    refresh();
  };
  const setLeftMode = bridge?.getHudPrefsJson && bridge.setLeftCompanionMode && hudPrefs.hasLeftMode
    ? (mode: HudLeftMode) => changeSwitch(() => bridge.setLeftCompanionMode!(mode))
    : undefined;
  const setShopHighlight = bridge?.getHudPrefsJson && bridge.setShopHighlightEnabled && hudPrefs.hasShopHighlight
    ? (enabled: boolean) => changeSwitch(() => bridge.setShopHighlightEnabled!(enabled))
    : undefined;

  const submit = (send: () => boolean) => {
    let accepted = false;
    try {
      accepted = send();
      setCalibrationError(accepted ? '' : '画面或设置已变化，请重新确认。');
    } catch {
      setCalibrationError('校准未完成，请重新打开悬浮窗。');
    }
    refresh();
    return accepted;
  };
  const onUpdateCalibration = bridge?.getHudPrefsJson && bridge.setOverlayCalibration
    ? (patch: AndroidCalibrationPatch) => submit(() => sendCalibrationPatch(bridge, hudPrefs, overlay, patch))
    : undefined;
  const setCutoutMargin = (pct: number) => submit(() => {
    if (!bridge?.setCutoutMarginPct) return false;
    const cutoutMarginPct = Math.max(-1, Math.min(12, Math.trunc(pct)));
    if (hudPrefs.diagnostics.calibrationScreen && bridge.setOverlayCalibration) {
      return sendCalibrationPatch(bridge, hudPrefs, overlay, { cutoutMarginPct });
    }
    bridge.setCutoutMarginPct(cutoutMarginPct);
    return true;
  });

  return {
    hudPrefs, setHudPrefs,
    frameControls: { prefs: hudPrefs, setLeftMode, setShopHighlight, switchError },
    collapsedFrameProps: { bridge, prefs: hudPrefs, refresh },
    calibrationProps: {
      cutoutMarginPct: hudPrefs.cutoutMarginPct,
      onSetCutoutMarginPct: bridge?.setCutoutMarginPct ? setCutoutMargin : undefined,
      supportsShopPositionLock: hudPrefs.supportsShopPositionLock,
      supportsLeftPositionLock: hudPrefs.supportsLeftPositionLock,
      calibration: hudPrefs.calibration,
      diagnostics: hudPrefs.diagnostics,
      calibrationError,
      onUpdateCalibration,
    },
  };
}
