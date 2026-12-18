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
      <p>开启后，助手会在你操作游戏、回合切换、退出对局等关键时刻，短暂识别游戏画面，自动隐藏可能遮挡游戏内容的助手信息，并在合适时恢复显示。</p>
      <p>部分识别会在游戏自动切换阶段时触发，无须手动点击。</p>
      <p>切出游戏时隐藏助手，回来后恢复。</p>
      <strong>不开启可以吗？</strong>
      <p>此功能为可选功能，关闭后仍可正常使用助手的基础功能。</p>
      <p>挡住画面时，点顶栏「隐藏左栏」，看完再点「显示左栏」。</p>
      <strong>为什么需要无障碍权限？</strong>
      <p>只用来判断是否在《明日方舟》中、有没有需要避让的界面，以便隐藏或恢复助手。</p>
      <strong>隐私与安全</strong>
      <p>画面仅在本机临时处理，识别完成后立即丢弃，不持续录屏，不保存或上传画面，不代替玩家操作游戏。</p>
      <p>不读取聊天内容或窗口文字。</p>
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
