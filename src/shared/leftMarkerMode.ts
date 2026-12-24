// 青逝痕 Tenkinoko 制作
import { useEffect } from 'react';
import type { HudLeftCompanionMode } from '../desktop/hudTelemetryViewModel';

const LAST_MODE = 'prts:hud-last-left-mode:v1';

// 原生用 off 表示关闭。这里只记上次回读的内容模式，不保存开关或临时显隐。
export function useRememberLeftMode(mode: HudLeftCompanionMode | undefined) {
  useEffect(() => {
    if (!mode || mode === 'off') return;
    try {
      localStorage.setItem(LAST_MODE, mode);
    } catch {
      // 存储不可用时仍允许关闭左标。
    }
  }, [mode]);
}

export function toggledLeftMode(current: HudLeftCompanionMode): HudLeftCompanionMode {
  if (current !== 'off') return 'off';
  try {
    const saved = localStorage.getItem(LAST_MODE);
    if (saved === 'bonds' || saved === 'leak' || saved === 'dps') return saved;
  } catch {
    // 首次使用或旧 WebView 禁用存储时沿用原生默认模式。
  }
  return 'auto';
}
