// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useState } from 'react';
import { fitFramePlacement, frameBoxes, frameDraftAccepted, frameDraftPatch, frameGridForBasis, visibleCalibration, type FrameFits, type FramePoint, type PickGrid } from './framePointFit';
import { DEFAULT_COMPANION_CALIBRATION, DEFAULT_SHOP_CALIBRATION, type CompanionCalibration } from './shopOverlayGeometry';
import { getGameOverlayBridge, type CalibrationTarget, type FrameBases, type FrameBasis, type GameOverlayPrefsPatch } from './shopTargetStore';
import './framePicker.css';

export interface FramePointPickerProps {
  left: PickGrid;
  shop: PickGrid;
  initialLeft?: CompanionCalibration;
  initialShop?: CompanionCalibration;
  initialTarget: CalibrationTarget;
  pickId: number;
  resetSeq?: number;
}

export function FramePointPicker({
  left, shop, initialTarget, pickId, resetSeq, initialLeft = DEFAULT_COMPANION_CALIBRATION, initialShop = DEFAULT_SHOP_CALIBRATION,
}: FramePointPickerProps) {
  // 人数、槽数与基准按本次取点冻结，下一轮的推送不能移动已核对的草稿。
  const [grids, setGrids] = useState({ left, shop });
  const [target, setTarget] = useState(initialTarget);
  const [initial] = useState(() => ({
    left: visibleCalibration(left, initialLeft), shop: visibleCalibration(shop, initialShop),
  }));
  const [fits, setFits] = useState<FrameFits>({});
  const [bases, setBases] = useState<FrameBases>({});
  const [appliedReset, setAppliedReset] = useState(resetSeq === undefined ? undefined : 0);
  const [first, setFirst] = useState<FramePoint | null>(null);
  const [message, setMessage] = useState(() => initial.left !== initialLeft || initial.shop !== initialShop
    ? '已拉回屏内，可直接两点重定' : '');
  const draft = useMemo(() => frameDraftPatch(target, initial, fits, first,
    appliedReset === undefined ? undefined : bases, appliedReset), [target, initial, fits, first, bases, appliedReset]);
  const [ack, setAck] = useState<{ draft: typeof draft; status: 'ready' | 'failed' } | null>(null);
  const connection = ack?.draft === draft ? ack.status : 'waiting';
  const error = fits.left === null ? '请重新点选左框' : fits.shop === null ? '请重新点选商店框' : '';
  const grid = grids[target];
  const isLeft = target === 'left';
  const prompt = isLeft ? (first ? '点最下头像中心' : '点最上头像中心')
    : (first ? `点卡槽${grid.count}右下角` : '点卡槽1左上角');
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

  const chooseBasis = (basis: FrameBasis, group = target) => {
    setFirst(null);
    const next = frameGridForBasis(grids[group], basis);
    setGrids(prev => ({ ...prev, [group]: next }));
    setBases(prev => ({ ...prev, [group]: basis }));
    setFits(prev => ({ ...prev, [group]: basis === 'auto' ? { offsetX: 0, offsetY: 0, scale: 100 }
      : visibleCalibration(next, { ...(prev[group] ?? initial[group]), offsetX: 0 }) }));
    setMessage(basis === 'auto' ? '本组已恢复自动，完成后生效' : '请核对框位，也可以重新取点');
  };
  // The main window and HUD can also request a reset. Preserve the other draft.
  useEffect(() => {
    if (resetSeq === undefined || (appliedReset ?? 0) >= resetSeq) return;
    setAppliedReset(resetSeq);
    chooseBasis('auto', initialTarget);
  }, [resetSeq, appliedReset, initialTarget]);

  const select = (next: CalibrationTarget = target) => {
    setTarget(next);
    setFirst(null);
    setMessage('');
  };
  const tap = (point: FramePoint) => {
    if (!first) { setFirst(point); setMessage(''); return; }
    const placement = fitFramePlacement(grid, first, point, bases[target]);
    setFirst(null);
    if (!placement) {
      setFits({ ...fits, [target]: null });
      setMessage('点位超出范围，请核对数量和取点位置');
      return;
    }
    const { grid: fittedGrid, fit, basis } = placement;
    setGrids({ ...grids, [target]: fittedGrid });
    if (basis) setBases({ ...bases, [target]: basis });
    const safe = visibleCalibration(fittedGrid, fit);
    setFits({ ...fits, [target]: safe });
    setMessage(safe === fit ? '已套准，可重新点选' : '已拉回屏内，可直接两点重定');
  };
  return (
    <div className="go-point-picker" data-testid="frame-picker"
      onContextMenu={event => { event.preventDefault(); void send({ pickTarget: null }); }}
      onClick={event => { if (connection === 'ready') tap({ x: event.clientX, y: event.clientY }); }}>
      <div className="go-pick-tools" onClick={event => event.stopPropagation()}>
        <div className="go-pick-actions">
          <button type="button" aria-pressed={!isLeft} onClick={() => select('shop')}>商店框</button>
          <button type="button" aria-pressed={isLeft} onClick={() => select('left')}>左框</button>
          <button type="button" onClick={() => {
            select();
            const count = grid.count === (isLeft ? 4 : 6) ? (isLeft ? 2 : 4) : grid.count + 1;
            setGrids({ ...grids, [target]: { ...grid, count } });
            if (fits[target]) setFits({ ...fits, [target]: null });
          }}>{grid.count}{isLeft ? '人' : '槽'} ▸</button>
          <button type="button" className="go-pick-save" disabled={draft.pickPartial || connection !== 'ready'}
            onClick={() => void send({ pickAction: 'finish', pickResetSeq: appliedReset, confirmStandard: true })}>完成锁定</button>
          <button type="button" disabled={resetSeq !== undefined && connection !== 'ready'}
            onClick={() => void send({ pickAction: 'reset',
              ...(resetSeq === undefined ? {} : { pickTarget: target, pickResetSeq: appliedReset }) })}>
            {resetSeq === undefined ? '重置默认' : isLeft ? '重置左框' : '重置商店'}
          </button>
          <button type="button" onClick={() => void send({ pickTarget: null })}>取消</button>
        </div>
        {!!grid.standardInsets?.left && (
          <div className="go-pick-actions" role="group" aria-label={isLeft ? '左框对齐方式' : '商店对齐方式'}>
            <span>{isLeft ? '左框位置' : '商店位置'}</span>
            <button type="button" aria-pressed={grid.insets?.left === 0} onClick={() => chooseBasis('edge')}>贴边</button>
            <button type="button" aria-pressed={grid.insets?.left === grid.standardInsets.left}
              onClick={() => chooseBasis('center')}>居中</button>
          </div>
        )}
        <span className="go-pick-status" role="status">
          {connection === 'failed' ? '未接管点击，请从主窗口取消后重试'
            : connection === 'waiting' ? '正在准备校准，请稍候' : message || (first ? prompt : error || prompt)}
        </span>
        <span className="go-pick-help">{connection === 'waiting' ? prompt + ' · ' : ''}
          {isLeft ? '按头像从上到下取点' : '只数商品，不含升级格'} · 空白处右键取消
        </span>
      </div>
      {(['left', 'shop'] as const).map(key => frameBoxes(grids[key], fits[key] ?? initial[key]).map((box, i) => (
        <div key={key + i} className="go-pick-box" data-frame={key}
          style={{ left: box.x, top: box.y, width: box.width, height: box.height,
            color: key === 'left' ? 'var(--go-comp-sec)' : 'var(--go-key-accent)' }}>{i + 1}</div>
      )))}
      {first && <span className="go-pick-mark" style={{ left: first.x, top: first.y }}>1</span>}
    </div>
  );
}
