// 青逝痕 Tenkinoko 制作
import React, { useEffect, useState } from 'react';
import { fitFramePoints, type FramePoint, type PickGrid } from './framePointFit';
import { getGameOverlayBridge } from './shopTargetStore';
import './framePicker.css';

export interface FramePointPickerProps {
  grid: PickGrid;
  pickId: number;
  /** 当调用方已明确知道当前局人数/总槽数是否来自实时对局时可直接传入。 */
  countKnown?: boolean;
}

/** Only the native, timed pick session can enable mouse input on this window. */
export function FramePointPicker({ grid, pickId, countKnown }: FramePointPickerProps) {
  const left = grid.target === 'left';
  const minCount = left ? 2 : 4;
  const maxCount = left ? 4 : 6;
  const isSolo = left && grid.count === 1;
  const initialCount = Number.isInteger(grid.count) && grid.count >= minCount && grid.count <= maxCount
    ? grid.count
    : (left ? 4 : 6);
  // GameOverlayApp 未进对局时左框默认 4、商店默认 6；非默认合法值必为实时对局自动识别。
  const inferredKnown = !isSolo && (left ? (grid.count === 2 || grid.count === 3) : (grid.count === 4 || grid.count === 5));
  const [bridgeKnown, setBridgeKnown] = useState(false);
  const [manualCountOpen, setManualCountOpen] = useState(false);
  const [count, setCount] = useState(initialCount);
  const [points, setPoints] = useState<FramePoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    isSolo ? '单人模式仅 1 个头像，无需两点校准（右键或点「取消」退出）' : '',
  );

  useEffect(() => {
    if (countKnown !== undefined || inferredKnown || isSolo) return;
    const bridge = getGameOverlayBridge();
    if (!bridge?.getState) return;
    let alive = true;
    void bridge.getState().then(state => {
      if (!alive || !state) return;
      const liveKnown = left
        ? Boolean(state.hasCompanionContent && initialCount >= 2 && initialCount <= 4)
        : Boolean(state.hasShopContent && initialCount >= 4 && initialCount <= 6);
      if (liveKnown) setBridgeKnown(true);
    }).catch(() => {});
    return () => { alive = false; };
  }, [countKnown, inferredKnown, initialCount, isSolo, left]);

  const autoCountKnown = countKnown !== undefined ? countKnown : (inferredKnown || bridgeKnown);
  const showCountSelector = !autoCountKnown || manualCountOpen;
  const fit = points.length === 2 ? fitFramePoints({ ...grid, count }, points[0], points[1]) : null;
  const activeStep = fit ? 2 : points.length;
  const reset = () => { setPoints([]); setMessage(''); };
  const finish = async (save: boolean) => {
    if (busy || (save && !fit)) return;
    setBusy(true);
    setMessage(save ? '正在保存并锁定对齐参数…' : '正在退出点选…');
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
  const shortSteps = left
    ? ['1. 点最上头像', '2. 点最下头像', '3. 确认锁定']
    : ['1. 点最左卡槽', '2. 点最右卡槽', '3. 确认锁定'];
  const prompt = fit
    ? '已生成对齐预览框：核对套准后点「确认并锁定」，偏了可点「重选」'
    : `第 ${points.length + 1}/2 步：${points.length === 0 && showCountSelector ? `先核对${left ? '头像数' : '总槽数'}，再` : ''}点击「${step[points.length]}」中心`;
  return (
    <div className="go-point-picker" data-testid="frame-picker" data-auto-count={autoCountKnown ? '1' : '0'}
      onContextMenu={e => { e.preventDefault(); void finish(false); }}
      onClick={event => {
        if (busy || fit) return;
        const point = { x: event.clientX, y: event.clientY };
        if (points.length && !fitFramePoints({ ...grid, count }, points[0], point)) {
          setPoints([]);
          if (!showCountSelector) {
            setManualCountOpen(true);
            setMessage('两点未对齐或间距不符，已展开数量核对，请重新点选');
          } else {
            setMessage('两点未对齐或间距不符，请核对数量后重新点选');
          }
          return;
        }
        setMessage(''); setPoints([...points, point]);
      }}>
      <div className="go-pick-tools" onClick={event => event.stopPropagation()}>
        <div className="go-pick-head">
          <strong>{left ? '左框' : '商店框'} · 两点校准</strong>
          <div className="go-pick-steps" aria-label="校准进度">
            {shortSteps.map((label, idx) => (
              <span key={label} className={`go-pick-step${idx === activeStep ? ' is-current' : idx < activeStep ? ' is-done' : ''}`}>
                {label}
              </span>
            ))}
          </div>
          <span className="go-pick-status" role="status" data-testid="frame-picker-status">{message || prompt}</span>
        </div>
        <div className="go-pick-actions">
          {showCountSelector ? (
            <div className="go-pick-count-group" role="group" aria-label={left ? '头像数量' : '商店总槽数'}>
              {(left ? [2, 3, 4] : [4, 5, 6]).map(n => <button type="button" key={n} disabled={busy}
                aria-pressed={n === count} onClick={() => { reset(); setCount(n); }}>{n}{left ? '人' : '槽'}</button>)}
            </div>
          ) : (
            <div className="go-pick-auto-wrap">
              <span className="go-pick-auto-badge" data-testid="frame-picker-auto-count">
                自动识别 {count}{left ? '人' : '槽'}
              </span>
              <button type="button" className="go-pick-override-btn" data-testid="frame-picker-override-count"
                disabled={busy} onClick={() => setManualCountOpen(true)}>
                改{left ? '人数' : '槽数'}
              </button>
            </div>
          )}
          {points.length > 0 && <button type="button" disabled={busy} onClick={reset}>重选</button>}
          {fit && <button type="button" disabled={busy} className="go-pick-save" onClick={() => void finish(true)}>确认并锁定</button>}
          <button type="button" disabled={busy} onClick={() => void finish(false)}>取消</button>
        </div>
        <small>
          {showCountSelector
            ? (left ? '按画面头像数选择' : '空卡槽也计入总数')
            : `已按实时对局匹配 ${count}${left ? '人，无需手选' : '槽，无需手选'}`}
          {' · 右键取消 · 30 秒后自动退出'}
        </small>
      </div>
      {points.map((point, i) => <span className="go-pick-mark" key={i} style={{ left: point.x, top: point.y }}>{i + 1}</span>)}
      {fit?.boxes.map((box, i) => <div key={i} className="go-pick-box" style={{ left: box.x, top: box.y,
        width: box.width, height: box.height, borderColor: left ? 'var(--go-track-accent)' : 'var(--go-key-accent)' }} />)}
    </div>
  );
}
