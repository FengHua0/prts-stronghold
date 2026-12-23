import React, { useState } from 'react';
import type { RenderMode } from './battleReports';

const modes = [
  { id: 'default', label: '默认', title: '使用系统色彩和默认硬件合成' },
  { id: 'srgb', label: 'sRGB', title: '固定为 sRGB 色彩，适用于窗口变色' },
  { id: 'compat', label: '兼容', title: '固定为 sRGB 并改用软件合成，适用于窗口闪烁，可能增加 CPU 占用' },
] as const;

export function RenderModeSetting({ busy }: { busy: boolean }) {
  const api = window.electronAPI?.renderCompatibility;
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState('');
  if (api?.supported !== true || !api.onFlushReports) return null;

  const change = async (mode: RenderMode) => {
    if (mode === api.mode) return;
    setSwitching(true);
    setError(await api.restart(mode).catch(() => '无法切换渲染模式，请稍后重试。'));
    setSwitching(false);
  };

  return (
    <div className="d-sysmenu-section">
      <div className="d-sysmenu-label-row">
        <span className="d-sysmenu-label">渲染兼容模式</span>
        <span className="d-sysmenu-label">重启生效</span>
      </div>
      <div className="d-sysmenu-font-seg" role="radiogroup" aria-label="渲染兼容模式" style={{ borderRadius: 2 }}>
        {modes.map(({ id, label, title }) => (
          <button key={id} type="button" role="radio" title={title} aria-checked={api.mode === id}
            className={api.mode === id ? 'is-active' : undefined} style={{ borderRadius: 2 }}
            disabled={busy || switching} onClick={() => void change(id)}>
            <strong>{label}</strong>
          </button>
        ))}
      </div>
      {error && <span role="alert" style={{ color: 'var(--accent-danger)', fontSize: 12 }}>{error}</span>}
    </div>
  );
}
