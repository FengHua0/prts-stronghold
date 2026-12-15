import { useEffect, useState } from 'react';
import { EyeOff } from 'lucide-react';

function status() {
  try { return window.PRTSOverlay?.occlusionStatus?.() ?? -1; }
  catch { return -1; }
}

export function OcclusionSettings() {
  const [enabled, setEnabled] = useState(status);
  useEffect(() => {
    const sync = () => setEnabled(status());
    window.addEventListener('focus', sync);
    window.addEventListener('prts-hud-prefs-changed', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('prts-hud-prefs-changed', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  if (enabled < 0) return null;
  return (
    <details className="m-sysmenu-theme-row m-occlusion">
      <summary><EyeOff size={14} /> 无障碍智能避让 · {enabled ? '已开启' : '未开启（可选）'}</summary>
      <p>只在游戏对局中点击后临时看两帧，遇到干员或装置详情、同盟总览、弹窗时让左标躲开，切出游戏就隐藏浮窗。不持续录屏，避免录屏发热和隐藏通知内容。</p>
      <p>画面只在本机判断，随即丢弃。不读取聊天或隐私文字，不模拟点击，不干预游戏。</p>
      <p>不开也能抓包看战报、显示左标、商店描框、记住校准和离局自动隐藏。看详情时手动点顶栏「藏左」，看完点「显左」。</p>
      <p>Android 13 及以上若提示「受限设置」：</p>
      <ol><li>打开应用信息 → 右上角三点 → 允许受限设置。</li><li>返回无障碍设置，再开启本应用。</li></ol>
      <button type="button" className="m-sysmenu-item" onClick={() => window.PRTSOverlay?.openAccessibilitySettings?.()}>前往无障碍设置</button>
      <button type="button" className="m-sysmenu-item" onClick={() => window.PRTSOverlay?.openAppInfo?.()}>打开应用信息</button>
    </details>
  );
}
