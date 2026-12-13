// 青逝痕 Tenkinoko 制作
import React, { useState } from 'react';
import { getGameOverlayBridge } from './shopTargetStore';

// Both surfaces subscribe to the same native state. Older shells do not support
// position locking: never offer a switch that can only update a local preference.
export function ShopPositionLock({ locked, compact = false }: { locked?: boolean; compact?: boolean }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (typeof locked !== 'boolean') return null;
  const style = compact ? 'd-hud-v2-cal-btn' : 'st-cal-preset-btn';
  return (
    <button
      type="button"
      className={style + (locked ? ' is-active' : '')}
      data-testid="shop-position-lock"
      aria-label="锁定商店位置"
      aria-pressed={locked}
      disabled={pending}
      title={locked ? '点击解除锁定，恢复自动对齐。' : '锁住当前商店位置，仍可手动微调。'}
      onClick={async () => {
        setPending(true);
        setFailed(false);
        try {
          const next = !locked;
          const reply = await getGameOverlayBridge()?.updatePrefs({ shopPositionLocked: next });
          setFailed(reply?.shopPositionLocked !== next);
        } catch { setFailed(true); }
        finally { setPending(false); }
      }}
    >
      {failed ? '点击重试' : locked ? '解除锁定' : '锁定位置'}
    </button>
  );
}
