// 青逝痕 Tenkinoko 制作
import React, { useEffect, useState } from 'react';
import type { ShopOverlayPrefs } from '../desktop/shopTargetStore';
import './calibrationGuide.css';

export function hasDesktopAdjustment(prefs: ShopOverlayPrefs): boolean {
  return prefs.uiScale !== 100 || prefs.companionOffsetX !== 0 || prefs.companionOffsetY !== 0
    || prefs.companionScale !== 100 || prefs.shopOffsetX !== 0 || prefs.shopOffsetY !== 0 || prefs.shopScale !== 100;
}

interface CalibrationGuideProps {
  product: 'full' | 'telemetry';
  surface: 'desktop' | 'hud' | 'android';
  adjusted: boolean;
  canPreview: boolean;
  onInspect: () => void | Promise<void>;
}

// 只记“已看过”，不将打开、预览或关闭引导当成重置参数/授权的操作。
export function CalibrationGuide({ product, surface, adjusted, canPreview, onInspect }: CalibrationGuideProps) {
  const mobile = surface === 'android';
  const key = 'prts:alignment-guide:v1:' + product + (mobile ? ':mobile' : ':pc');
  const [done, setDone] = useState(() => {
    try { return window.localStorage.getItem(key) === '1'; } catch { return false; }
  });
  const [error, setError] = useState(false);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key) setDone(event.newValue === '1');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  if (done) return null;
  return (
    <aside className="calibration-guide" data-surface={surface} data-testid="calibration-guide" aria-label="首次对齐">
      <div className="calibration-guide-copy">
        <strong>{adjusted ? '沿用你的微调' : '标准对齐'}</strong>
        <span>{error ? '暂时无法预览，请重新打开悬浮窗。' : canPreview
          ? '三步速校：① 点「试框 8 秒」核对（青框=左头像，金框=商店槽，不挡点击）→ ② 偏了用两点校准 → ③ 套准锁定。'
          : adjusted ? '已保留原位置和缩放。偏了再到悬浮窗试框核对。'
            : '调整位置无需授权。安卓贴框需先授权画面，再回到己方棋盘试框。'}</span>
      </div>
      <div className="calibration-guide-actions">
        <button type="button" data-testid="calibration-inspect" onClick={async () => {
          setError(false);
          try { await onInspect(); } catch { setError(true); }
        }}>{canPreview ? '试框 8 秒' : '位置微调'}</button>
        <button type="button" data-testid="calibration-finish" onClick={() => {
          try { window.localStorage.setItem(key, '1'); } catch { /* 无持久化时仍可在本次使用中关闭。 */ }
          setDone(true);
        }}>{adjusted ? '保留设置' : '就用标准'}</button>
      </div>
    </aside>
  );
}
