import { useState } from 'react';

/** Keep the destructive action away from the original tap, even on a double tap. */
export function OverlayExit({ onExit }: { onExit: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return (
    <button type="button" className="m-sysmenu-item is-danger" onClick={() => setAsking(true)}>
      <span className="m-sysmenu-item-text">关闭悬浮球与面板</span>
      <span className="m-sysmenu-badge">退出</span>
    </button>
  );
  return <div className="m-sysmenu-exit-confirm" role="group" aria-label="确认关闭悬浮球">
    <button type="button" className="m-sysmenu-item" onClick={() => setAsking(false)}>取消，保留悬浮球</button>
    <p>关闭后需从主应用重新开启。只想隐藏面板，请点「收起」。</p>
    <button type="button" className="m-sysmenu-item is-danger" onClick={onExit}>确认关闭悬浮球</button>
  </div>;
}
