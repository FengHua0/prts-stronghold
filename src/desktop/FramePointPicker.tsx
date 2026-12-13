// 青逝痕 Tenkinoko 制作
import React, { useState } from 'react';
import { fitFramePoints, type FramePoint, type PickGrid } from './framePointFit';
import { getGameOverlayBridge } from './shopTargetStore';
import './framePicker.css';

/** Only the native, timed pick session can enable mouse input on this window. */
export function FramePointPicker({ grid, pickId }: { grid: PickGrid; pickId: number }) {
  const left = grid.target === 'left';
  const [count, setCount] = useState(grid.count);
  const [points, setPoints] = useState<FramePoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const fit = points.length === 2 ? fitFramePoints({ ...grid, count }, points[0], points[1]) : null;
  const reset = () => { setPoints([]); setMessage(''); };
  const finish = async (save: boolean) => {
    if (busy || (save && !fit)) return;
    setBusy(true);
    try {
      const reply = await getGameOverlayBridge()?.updatePrefs(save && fit ? {
        pickId, confirmStandard: true,
        ...(left ? { companionOffsetX: fit.offsetX, companionOffsetY: fit.offsetY,
          companionScale: fit.scale, companionPositionLocked: true }
          : { shopOffsetX: fit.offsetX, shopOffsetY: fit.offsetY, shopScale: fit.scale, shopPositionLocked: true }),
      } : { pickId, pickTarget: null });
      if (!reply || (reply.pickTarget && reply.pickId === pickId)) setMessage('操作未完成，请重试或取消');
    } catch { setMessage('操作失败，请重试或等待自动退出'); }
    finally { setBusy(false); }
  };
  const step = left ? ['最上方队友头像', '最下方队友头像'] : ['底部最左侧卡槽', '底部最右侧卡槽'];
  const prompt = fit
    ? '已生成对齐预览框：核对套准后点「确认并锁定」，偏了可点「重选」'
    : `第 ${points.length + 1}/2 步：${points.length === 0 ? `先核对${left ? '头像数' : '总槽数'}，再` : ''}点击「${step[points.length]}」中心`;
  return (
    <div className="go-point-picker" data-testid="frame-picker" onContextMenu={e => { e.preventDefault(); void finish(false); }}
      onClick={event => {
        if (busy || fit) return;
        const point = { x: event.clientX, y: event.clientY };
        if (points.length && !fitFramePoints({ ...grid, count }, points[0], point)) {
          setPoints([]); setMessage('两点未对齐或间距不符，请核对数量后重新点选'); return;
        }
        setMessage(''); setPoints([...points, point]);
      }}>
      <div className="go-pick-tools" onClick={event => event.stopPropagation()}>
        <div className="go-pick-head">
          <strong>{left ? '左框' : '商店框'} · 两点校准</strong>
          <span role="status">{message || prompt}</span>
        </div>
        <div className="go-pick-actions">
          <div role="group" aria-label={left ? '头像数量' : '商店总槽数'}>
            {(left ? [2, 3, 4] : [4, 5, 6]).map(n => <button type="button" key={n} disabled={busy}
              aria-pressed={n === count} onClick={() => { reset(); setCount(n); }}>{n}{left ? '人' : '槽'}</button>)}
          </div>
          {points.length > 0 && <button type="button" disabled={busy} onClick={reset}>重选</button>}
          {fit && <button type="button" disabled={busy} className="go-pick-save" onClick={() => void finish(true)}>确认并锁定</button>}
          <button type="button" disabled={busy} onClick={() => void finish(false)}>取消</button>
        </div>
        <small>{left ? '按画面头像数选择' : '空卡槽也计入总数'} · 右键取消 · 30 秒后自动退出</small>
      </div>
      {points.map((point, i) => <span className="go-pick-mark" key={i} style={{ left: point.x, top: point.y }}>{i + 1}</span>)}
      {fit?.boxes.map((box, i) => <div key={i} className="go-pick-box" style={{ left: box.x, top: box.y,
        width: box.width, height: box.height, borderColor: left ? 'var(--go-track-accent)' : 'var(--go-key-accent)' }} />)}
    </div>
  );
}
