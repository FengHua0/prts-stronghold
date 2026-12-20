// 青逝痕 Tenkinoko 制作
import { useEffect, useState } from 'react';
import { Minimize2, Power } from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { DesktopDialog } from './DesktopDialog';
import type { WindowCloseBehavior } from './battleReports';

export interface WindowCloseDialogProps {
  onPrefChanged?: (next: WindowCloseBehavior) => void;
}

export function WindowCloseDialog({ onPrefChanged }: WindowCloseDialogProps) {
  const api = typeof window !== 'undefined' ? window.electronAPI?.windowClose : undefined;
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api || typeof api.onRequest !== 'function') return;
    const unsubscribe = api.onRequest(() => {
      setRemember(false);
      setBusy(false);
      setOpen(true);
    });
    return () => {
      unsubscribe?.();
    };
  }, [api]);

  if (!api || !open) return null;

  const choose = async (action: 'minimize' | 'quit' | 'cancel') => {
    if (busy) return;
    setBusy(true);
    try {
      const shouldRemember = remember && (action === 'minimize' || action === 'quit');
      await api.respond({ action, remember: shouldRemember });
      if (shouldRemember) {
        onPrefChanged?.(action);
      }
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <DesktopDialog title={`关闭 ${PRODUCT_BRAND.shortName}`} onClose={() => void choose('cancel')}>
      <div className="d-close-dialog">
        <p className="d-close-dialog-desc">
          点击右上角 × 时，希望软件怎么做？
        </p>

        <div className="d-close-dialog-actions">
          <button
            type="button"
            className="d-close-choice is-minimize"
            disabled={busy}
            onClick={() => void choose('minimize')}
          >
            <span className="d-close-choice-icon"><Minimize2 size={18} /></span>
            <span className="d-close-choice-body">
              <strong>最小化到任务栏</strong>
              <small>保持后台战报抓包、悬浮窗与电台运行，可随时从任务栏恢复</small>
            </span>
          </button>

          <button
            type="button"
            className="d-close-choice is-quit"
            disabled={busy}
            onClick={() => void choose('quit')}
          >
            <span className="d-close-choice-icon"><Power size={18} /></span>
            <span className="d-close-choice-body">
              <strong>直接退出软件</strong>
              <small>完全关闭主窗口并停止后台抓包采集进程</small>
            </span>
          </button>
        </div>

        <label className="d-close-remember">
          <input
            type="checkbox"
            checked={remember}
            disabled={busy}
            onChange={(e) => setRemember(e.target.checked)}
          />
          <span>记住我的选择，下次点击右上角 × 不再提示</span>
        </label>

        <p className="d-close-dialog-hint">
          可在「版本与热更新」中修改此选择，或从顶栏菜单直接退出软件。
        </p>
      </div>
    </DesktopDialog>
  );
}
