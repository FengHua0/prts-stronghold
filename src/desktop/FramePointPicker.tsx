// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fitFramePlacement, frameBoxes, frameDraftAccepted, frameGridForBasis, visibleCalibration, type FramePoint, type PickGrid } from './framePointFit';
import { frameMoveSteps, nudgeFrame, selectedFrameDraft, type FrameEdit } from './framePickerEdit';
import { DEFAULT_COMPANION_CALIBRATION, DEFAULT_SHOP_CALIBRATION, type CompanionCalibration } from './shopOverlayGeometry';
import { getGameOverlayBridge, type CalibrationTarget, type FrameBasis, type GameOverlayPrefsPatch } from './shopTargetStore';
import './framePicker.css';

export interface FramePointPickerProps {
  left: PickGrid;
  shop: PickGrid;
  initialLeft?: CompanionCalibration;
  initialShop?: CompanionCalibration;
  initialTarget: CalibrationTarget;
  leftLocked?: boolean;
  shopLocked?: boolean;
  pickId: number;
  resetSeq?: number;
}

export function FramePointPicker({
  left, shop, initialTarget, leftLocked, shopLocked, pickId, resetSeq, initialLeft = DEFAULT_COMPANION_CALIBRATION, initialShop = DEFAULT_SHOP_CALIBRATION,
}: FramePointPickerProps) {
  // 人数、槽数与基准按本次取点冻结，下一轮的推送不能移动已核对的草稿。
  const [original] = useState({ left, shop });
  const [target, setTarget] = useState(initialTarget);
  const [initial] = useState(() => ({
    left: visibleCalibration(left, initialLeft), shop: visibleCalibration(shop, initialShop),
  }));
  const [edits, setEdits] = useState<Record<CalibrationTarget, FrameEdit>>({ left: { grid: left }, shop: { grid: shop } });
  const [appliedReset, setAppliedReset] = useState(resetSeq === undefined ? undefined : 0);
  // undefined 为微调，null 等待第一点。取点未完成时，主窗口同样不能保存旧草稿。
  const [first, setFirst] = useState<FramePoint | null>();
  const [percent, setPercent] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [atSide, setAtSide] = useState(false);
  const [message, setMessage] = useState(() => initial.left !== initialLeft || initial.shop !== initialShop
    ? '已拉回屏内，可直接两点重定' : '');
  const edit = edits[target];
  const grid = edit.grid;
  const fit = edit.fit ?? initial[target];
  const isLeft = target === 'left';
  const label = isLeft ? '左框' : '商店框';
  const locked = isLeft ? leftLocked : shopLocked;
  const picking = first !== undefined;
  // 连调只在本窗口预览，按住期间冻结确认，松手一次同步，避免每步刷新主窗口和 HUD。
  const [holdStart, setHoldStart] = useState<FrameEdit>();
  const pending = picking || !!holdStart;
  const sharedEdit = holdStart ?? edit;
  const draft = useMemo(() => selectedFrameDraft(initial, sharedEdit, pending, appliedReset),
    [initial, sharedEdit, pending, appliedReset]);
  const [ack, setAck] = useState<{ draft: typeof draft; status: 'ready' | 'failed' } | null>(null);
  const connection = ack?.draft === draft ? ack.status : 'waiting';
  const prompt = isLeft ? (first ? '点最下头像中心' : '点最上头像中心')
    : (first ? `点卡槽${grid.count}右下角` : '点卡槽1左上角');
  const hold = useRef<number | undefined>(undefined);
  const stopHold = useCallback(() => {
    window.clearTimeout(hold.current);
    hold.current = undefined;
    setHoldStart(undefined);
    setComparing(false);
  }, []);
  useEffect(() => {
    window.addEventListener('pointerup', stopHold);
    window.addEventListener('pointercancel', stopHold);
    window.addEventListener('blur', stopHold);
    document.addEventListener('visibilitychange', stopHold);
    return () => {
      window.clearTimeout(hold.current);
      window.removeEventListener('pointerup', stopHold);
      window.removeEventListener('pointercancel', stopHold);
      window.removeEventListener('blur', stopHold);
      document.removeEventListener('visibilitychange', stopHold);
    };
  }, [stopHold]);
  const send = async (patch: GameOverlayPrefsPatch) => {
    try {
      const reply = await getGameOverlayBridge()?.updatePrefs({ ...patch, pickId });
      if (!reply || (patch.pickAction === 'finish' && reply.pickTarget && reply.pickId === pickId)) {
        setMessage('未完成，请重试');
      }
    } catch { setMessage('校准未完成，请重试'); }
  };
  useEffect(() => {
    // 低速启动时窗口可能已显示，但主进程尚未接收首份草稿。只补交本会话的最新草稿。
    let alive = true;
    let timer: number | undefined;
    const delays = [120, 360, 900];
    const timeout = window.setTimeout(() => {
      alive = false;
      window.clearTimeout(timer);
      setAck({ draft, status: 'failed' });
    }, 5000);
    const submit = async (attempt: number) => {
      const reply = await getGameOverlayBridge()?.updatePrefs({ ...draft, pickId }).catch(() => undefined);
      if (!alive) return;
      if (reply && (reply.pickId !== pickId || !reply.pickTarget)) {
        window.clearTimeout(timeout);
        return;
      }
      if (reply && frameDraftAccepted(draft, pickId, reply)) {
        window.clearTimeout(timeout);
        setAck({ draft, status: 'ready' });
      } else if (attempt < delays.length) {
        timer = window.setTimeout(() => void submit(attempt + 1), delays[attempt]);
      } else {
        window.clearTimeout(timeout);
        setAck({ draft, status: 'failed' });
      }
    };
    void submit(0);
    return () => { alive = false; window.clearTimeout(timer); window.clearTimeout(timeout); };
  }, [draft, pickId]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 2500);
    return () => window.clearTimeout(timer);
  }, [message]);

  const replace = (next: FrameEdit) => {
    setEdits(prev => ({ ...prev, [next.grid.target]: next }));
    setFirst(undefined);
    setMessage('');
  };
  const chooseBasis = (basis: FrameBasis, group = target) => {
    stopHold();
    const previous = edits[group];
    const next = frameGridForBasis(previous.grid, basis);
    const cal = basis === 'auto' ? { offsetX: 0, offsetY: 0, scale: 100 }
      : visibleCalibration(next, { ...(previous.fit ?? initial[group]), offsetX: 0 });
    replace({ grid: next, fit: cal, basis, previous });
    setMessage(basis === 'auto' ? '本组已恢复自动，完成后生效' : '请核对框位，也可以重新取点');
  };
  // 主窗口或 HUD 也可请求重置。沿用主进程的校准会话和重置序号。
  useEffect(() => {
    if (resetSeq === undefined || (appliedReset ?? 0) >= resetSeq) return;
    setAppliedReset(resetSeq);
    setTarget(initialTarget);
    chooseBasis('auto', initialTarget);
  }, [resetSeq, appliedReset, initialTarget]);

  const select = (next: CalibrationTarget) => {
    stopHold();
    setTarget(next);
    setFirst(undefined);
    setMessage('');
  };
  const tap = (point: FramePoint) => {
    if (!first) { setFirst(point); setMessage(''); return; }
    const placement = fitFramePlacement(grid, first, point, edit.basis);
    if (!placement) {
      if (edit.fit !== null) replace({ grid, fit: null, basis: edit.basis, previous: edit });
      setFirst(null);
      setMessage('点位超出范围，请核对数量和取点位置');
      return;
    }
    const safe = visibleCalibration(placement.grid, placement.fit);
    replace({ grid: placement.grid, fit: safe, basis: placement.basis, previous: edit });
    setMessage(safe === placement.fit ? '已套准，可继续微调' : '已拉回屏内，可直接两点重定');
  };
  const steps = frameMoveSteps(grid, percent);
  const stepButton = (key: keyof CompanionCalibration, delta: number, text: string, action: string) => {
    const step = (current: FrameEdit) => nudgeFrame(current, initial[target], key, delta, edit);
    const next = step(edit);
    return <button type="button" aria-label={label + action} disabled={!next}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || !next) return;
        stopHold();
        replace(next);
        const repeat = (current: FrameEdit) => {
          const value = step(current);
          if (!value) { stopHold(); return; }
          setHoldStart(edit);
          replace(value);
          hold.current = window.setTimeout(() => repeat(value), 85);
        };
        hold.current = window.setTimeout(() => repeat(next), 350);
      }}
      onPointerLeave={stopHold}
      onClick={event => { if (event.detail === 0 && next) replace(next); }}>{text}</button>;
  };
  const mode = comparing ? '原位置' : edit.fit === null ? '请重新取点'
    : edit.basis === 'auto' ? '待恢复自动' : edit.fit ? '微调草稿' : locked ? '位置已锁定' : '自动对齐';
  const countLabel = isLeft ? '人' : '槽';
  return (
    <div className="go-point-picker" data-testid="frame-picker"
      onContextMenu={event => { event.preventDefault(); void send({ pickTarget: null }); }}
      onPointerDown={event => {
        // 从按钮拖出后松开也会向公共父级派发 click。仅接受真正从画面开始的取点。
        if (event.target === event.currentTarget && event.isPrimary && event.button === 0 && connection === 'ready') {
          tap({ x: event.clientX, y: event.clientY });
        }
      }}>
      <div className="go-pick-tools" data-side={atSide} data-target={target}
        onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
        <div className="go-pick-actions go-pick-head">
          <button type="button" aria-pressed={isLeft} onClick={() => select('left')}>左框</button>
          <button type="button" aria-pressed={!isLeft} onClick={() => select('shop')}>商店框</button>
          <span>{mode}</span>
          <button type="button" onClick={() => setAtSide(!atSide)}>{atSide ? '移回中间' : '工具靠右'}</button>
        </div>
        <div className="go-pick-actions go-pick-commit">
          <button type="button" className="go-pick-save" disabled={draft.pickPartial || comparing || connection !== 'ready'}
            onClick={() => void send({ pickAction: 'finish', pickResetSeq: appliedReset, confirmStandard: true })}>
            {edit.basis === 'auto' ? '完成恢复' : '完成锁定'}</button>
          <button type="button" disabled={resetSeq !== undefined && connection !== 'ready'}
            title="本组恢复自动，完成后才生效"
            onClick={() => void send({ pickAction: 'reset',
              ...(resetSeq === undefined ? {} : { pickTarget: target, pickResetSeq: appliedReset }) })}>
            {resetSeq === undefined ? '重置默认' : isLeft ? '重置左框' : '重置商店'}
          </button>
          <button type="button" onClick={() => void send({ pickTarget: null })}>取消</button>
          <span>仅保存{label}</span>
        </div>
        <div className="go-pick-editor">
          {picking ? (
            <div className="go-pick-actions" role="group" aria-label={isLeft ? '对局人数' : '商品槽数'}>
              <span>{isLeft ? '选择人数' : '选择槽数'}</span>
              {(isLeft ? [2, 3, 4] : [4, 5, 6]).map(count => <button key={count} type="button"
                aria-pressed={grid.count === count} onClick={() => {
                  replace({ ...edit, grid: { ...grid, count } });
                  setFirst(null);
                }}>{count}{countLabel}</button>)}
            </div>
          ) : (
            <div className="go-pick-actions go-pick-steps">
              <span>位置</span>
              {stepButton('offsetX', -steps.offsetX, '←', '左移')}
              {stepButton('offsetX', steps.offsetX, '→', '右移')}
              {stepButton('offsetY', -steps.offsetY, '↑', '上移')}
              {stepButton('offsetY', steps.offsetY, '↓', '下移')}
              <span className="go-pick-value">X {fit.offsetX}　Y {fit.offsetY}</span>
              <button type="button" aria-pressed={percent} onClick={() => setPercent(!percent)}>百分比</button>
            </div>
          )}
          {!picking && <div className="go-pick-actions go-pick-steps">
            <span>大小</span>
            {stepButton('scale', -1, '−', '缩小1%')}
            <span className="go-pick-scale">{fit.scale}%</span>
            {stepButton('scale', 1, '＋', '放大1%')}
            <span className="go-pick-step-size">{percent ? `每步约 0.1% · 横 ${steps.offsetX} / 纵 ${steps.offsetY}` : '长按连续微调'}</span>
          </div>}
          <div className="go-pick-actions">
            <button type="button" aria-pressed={picking} onClick={() => {
              setFirst(picking ? undefined : null);
              setMessage('');
            }}>{picking ? '返回微调' : '两点重定'}</button>
            <button type="button" aria-pressed={comparing}
              onPointerDown={event => { if (event.isPrimary && event.button === 0) setComparing(true); }}
              onPointerLeave={stopHold}>按住看原位置</button>
            <button type="button" disabled={!picking && !edit.previous}
              onClick={() => {
                if (first) { setFirst(null); setMessage(''); }
                else if (edit.previous && (!picking || edit.fit === null)) replace(edit.previous);
                else select(target);
              }}>撤销</button>
            {!!grid.standardInsets?.left && !picking && <>
              <button type="button" aria-pressed={grid.insets?.left === 0} onClick={() => chooseBasis('edge')}>贴边</button>
              <button type="button" aria-pressed={grid.insets?.left === grid.standardInsets.left}
                onClick={() => chooseBasis('center')}>居中</button>
            </>}
          </div>
          <div className="go-pick-guide">
            <span className="go-pick-status" role="status">
              {connection === 'failed' ? '未接管点击，请从主窗口取消后重试'
                : !ack ? '正在准备校准，请稍候' : message || (picking ? prompt : '')}
            </span>
            <span className="go-pick-help">
              {(!ack || !picking) && `${prompt} · `}
              {isLeft ? (picking ? '从上到下取点' : '再点最下头像中心') : (picking ? '空槽计入，升级格不计' : '末槽右下角 · 空槽计入，升级格不计')} · 空白处右键取消
            </span>
          </div>
        </div>
      </div>
      {(['left', 'shop'] as const).map(key => {
        const active = target === key;
        const preview = active && !comparing;
        return frameBoxes(preview ? grid : original[key], preview ? fit : initial[key]).map((box, i) => (
          <div key={key + i} className="go-pick-box" data-frame={key} data-active={active}
            style={{ left: box.x, top: box.y, width: box.width, height: box.height,
              color: key === 'left' ? 'var(--go-comp-sec)' : 'var(--go-key-accent)' }}>{i + 1}</div>
        ));
      })}
      {first && !comparing && <span className="go-pick-mark" style={{ left: first.x, top: first.y }}>1</span>}
    </div>
  );
}
