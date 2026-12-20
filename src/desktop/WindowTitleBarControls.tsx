// 青逝痕 Tenkinoko 制作
import { useEffect, useState } from 'react';
import { Power } from 'lucide-react';

export function ExitApplicationMenuItem() {
  const api = typeof window !== 'undefined' ? window.electronAPI?.windowClose : undefined;
  if (!api?.respond) return null;
  return (
    <button
      type="button" role="menuitem" className="d-sysmenu-item"
      onClick={() => void api.respond({ action: 'quit', remember: false })}
    >
      <Power size={14} />
      <span className="d-sysmenu-item-text">退出软件</span>
    </button>
  );
}

export interface WindowTitleBarControlsProps {
  compact?: boolean;
  hideMaximize?: boolean;
  className?: string;
}

/**
 * Integrated PRTS-themed Windows title-bar controls (Minimize / Maximize-Restore / Close).
 * Automatically renders only when running inside a desktop shell that enables merged titlebar
 * (`window.electronAPI.windowControls.mergedTitleBar === true`), keeping older shells untouched.
 */
export function WindowTitleBarControls({
  compact = false,
  hideMaximize = false,
  className = '',
}: WindowTitleBarControlsProps) {
  const api = typeof window !== 'undefined' ? window.electronAPI?.windowControls : undefined;
  const enabled = Boolean(api?.mergedTitleBar);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!enabled || !api) return;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.mergedTitlebar = '1';
    }
    let alive = true;
    void api.getState?.().then(state => {
      if (alive && state && typeof state.maximized === 'boolean') {
        setMaximized(state.maximized);
      }
    }).catch(() => {});
    const off = api.onMaximizedChange?.(next => {
      if (alive) setMaximized(Boolean(next));
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [api, enabled]);

  if (!enabled || !api) return null;

  return (
    <div
      className={`d-win-controls${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="窗口控制"
      data-testid="window-titlebar-controls"
    >
      <button
        type="button"
        className="d-win-ctrl-btn is-minimize"
        aria-label="最小化"
        title="最小化"
        onClick={() => void api.minimize?.()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <line x1="0.5" y1="5" x2="9.5" y2="5" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </button>

      {!hideMaximize && (
        <button
          type="button"
          className="d-win-ctrl-btn is-maximize"
          aria-label={maximized ? '还原窗口' : '最大化'}
          title={maximized ? '还原窗口' : '最大化'}
          onClick={() => {
            void api.toggleMaximize?.().then(next => {
              if (typeof next === 'boolean') setMaximized(next);
            }).catch(() => {});
          }}
        >
          {maximized ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M3 2.5V1h6v6H7.5M1 3h6v6H1V3Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.1"
              />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="8"
                height="8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.15"
              />
            </svg>
          )}
        </button>
      )}

      <button
        type="button"
        className="d-win-ctrl-btn is-close"
        aria-label="关闭窗口"
        title="关闭"
        onClick={() => void api.close?.()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path
            d="M1.25 1.25L8.75 8.75M8.75 1.25L1.25 8.75"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="square"
          />
        </svg>
      </button>
    </div>
  );
}
