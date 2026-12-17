import { useEffect, useState } from 'react';
import { EyeOff, Info, Settings } from 'lucide-react';

function status() {
  try { return window.PRTSOverlay?.occlusionStatus?.() ?? -1; }
  catch { return -1; }
}

function serviceName() {
  const bridge = window.PRTSOverlay as (Window['PRTSOverlay'] & { occlusionAppName?(): string });
  try {
    const name = bridge?.occlusionAppName?.();
    return name ? `「${name}」` : '本应用';
  } catch { return '本应用'; }
}

export function OcclusionSettings() {
  const [state, setState] = useState(status);
  const [name] = useState(serviceName);
  useEffect(() => {
    const sync = () => setState(status());
    window.addEventListener('focus', sync);
    window.addEventListener('prts-hud-prefs-changed', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('prts-hud-prefs-changed', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  if (state < 0) return null;
  const active = state === 1;
  const disconnected = state === 2;
  const action = active ? '管理设置' : disconnected ? '去重新开启' : '前往设置';
  return (
    <details className="m-sysmenu-theme-row m-occlusion" onToggle={e => {
      if (e.currentTarget.open) setState(status());
    }}>
      <summary><EyeOff size={14} /> 智能避让 · <span className={disconnected ? 'is-disconnected' : undefined}>
        {active ? '已开启' : disconnected ? '服务已断开' : '未开启（可选）'}
      </span></summary>
      {disconnected && <p className="is-disconnected">系统仍保留授权。请在无障碍设置中关闭后再开启一次，其他功能可正常使用。</p>}
      <strong>开启后有什么用？</strong>
      <p>查看干员、装置或盟约详情时，左侧信息栏会隐藏，关闭后恢复。同盟总览、交流面板和弹窗也会自动避让。切出游戏时隐藏助手，回来后恢复。</p>
      <strong>不开启可以吗？</strong>
      <p>可以。抓包战报、左侧信息栏、商店描框和校准记忆照常使用。挡住画面时点顶栏「藏左」，看完点「显左」。</p>
      <strong>为什么需要无障碍权限？</strong>
      <p>只用来判断是否在《明日方舟》中、有没有需要避让的界面，以便隐藏或恢复助手。</p>
      <strong>隐私与安全</strong>
      <p>不持续录屏。只在对局中点击后临时识别画面，在本机判断后立即丢弃，不保存、不上传。不读取聊天内容或窗口文字，不自动点击或操作游戏。</p>
      <strong>如何开启或关闭？</strong>
      <p>在系统无障碍设置中找到{name}，打开开关并确认授权，随时可以在同一处关闭。</p>
      <button type="button" className="m-sysmenu-item" onClick={() => window.PRTSOverlay?.openAccessibilitySettings?.()}><Settings size={15} />{action}</button>
      <details>
        <summary>服务断开或提示「受限设置」？</summary>
        <p>从最近任务划掉应用后若服务断开，可开启后台保活，或到无障碍设置重新开启一次。</p>
        <p>Android 13 及以上如提示「受限设置」，请先确认信任此应用。</p>
        <ol><li>在应用信息右上角点「⋮」，选择「允许受限设置」。</li><li>返回无障碍设置，开启{name}。</li></ol>
        <button type="button" className="m-sysmenu-item" onClick={() => window.PRTSOverlay?.openAppInfo?.()}><Info size={15} />打开应用信息</button>
      </details>
    </details>
  );
}
