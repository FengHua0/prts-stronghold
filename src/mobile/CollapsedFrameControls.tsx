// 青逝痕 Tenkinoko 制作
import React, { useState } from 'react';
import type { AndroidHudBridge, HudV2Prefs } from './androidHudPrefs';

interface Props {
  bridge?: AndroidHudBridge;
  prefs: HudV2Prefs;
  refresh: () => void;
}

export function CollapsedFrameControls({ bridge, prefs, refresh }: Props) {
  const [failed, setFailed] = useState(false);
  if (!bridge?.getHudPrefsJson || (!bridge.setShowLeftWhenCollapsed && !bridge.setShowShopWhenCollapsed)) return null;

  const toggle = (write: () => void) => {
    try {
      write();
      refresh(); // 只采信原生回读，不同时改变左侧模式或商店描框总开关。
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="m-sysmenu-theme-row m-collapse-frames">
      <div className="m-collapse-choices" role="group" aria-label="收球后保留">
        <span className="m-sysmenu-row-label">收球后保留</span>
        {bridge.setShowLeftWhenCollapsed && (
          <button type="button" aria-label="收球后保留左框" aria-pressed={prefs.showLeftWhenCollapsed}
            onClick={() => toggle(() => bridge.setShowLeftWhenCollapsed?.(!prefs.showLeftWhenCollapsed))}>
            左框 · {prefs.showLeftWhenCollapsed ? '开' : '关'}
          </button>
        )}
        {bridge.setShowShopWhenCollapsed && (
          <button type="button" aria-label="收球后保留商店框" aria-pressed={prefs.showShopWhenCollapsed}
            onClick={() => toggle(() => bridge.setShowShopWhenCollapsed?.(!prefs.showShopWhenCollapsed))}>
            商店框 · {prefs.showShopWhenCollapsed ? '开' : '关'}
          </button>
        )}
      </div>
      <small role="status">{failed ? '保存失败，请重新打开悬浮窗。' :
        prefs.leftMode === 'off' && prefs.showLeftWhenCollapsed ? '左侧信息已关闭，开启后才能保留左框。' :
        !prefs.shopHighlight && prefs.showShopWhenCollapsed ? '商店描框已关闭，开启后才能保留商店框。' :
        '横屏多人对局可保留左框。收起面板后仍按本局设置显示。'}</small>
    </div>
  );
}
