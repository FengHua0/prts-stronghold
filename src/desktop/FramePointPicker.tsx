// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useState } from 'react';
import { fitFramePoints, frameBoxes, frameDraftAccepted, frameDraftPatch, visibleCalibration, type FrameFits, type FramePoint, type PickGrid } from './framePointFit';
import { DEFAULT_COMPANION_CALIBRATION, DEFAULT_SHOP_CALIBRATION, type CompanionCalibration } from './shopOverlayGeometry';
import { getGameOverlayBridge, type CalibrationTarget, type GameOverlayPrefsPatch } from './shopTargetStore';
import './framePicker.css';

export interface FramePointPickerProps {
  left: PickGrid;
  shop: PickGrid;
  initialLeft?: CompanionCalibration;
  initialShop?: CompanionCalibration;
  initialTarget: CalibrationTarget;
  pickId: number;
}

export function FramePointPicker({
  left, shop, initialTarget, pickId, initialLeft = DEFAULT_COMPANION_CALIBRATION, initialShop = DEFAULT_SHOP_CALIBRATION,
}: FramePointPickerProps) {
  // 人数、槽数与基准按本次取点冻结，下一轮的推送不能移动已核对的草稿。
  const [grids, setGrids] = useState({ left, shop });
  const [target, setTarget] = useState(initialTarget);
  const [initial] = useState(() => ({
    left: visibleCalibration(left, initialLeft), shop: visibleCalibration(shop, initialShop),
  }));
  const [fits, setFits] = useState<FrameFits>({});
  const [first, setFirst] = useState<FramePoint | null>(null);
  const [message, setMessage] = useState(() => initial.left !== initialLeft || initial.shop !== initialShop
    ? '已拉回屏内，可直接两点重定' : '');
  const draft = useMemo(() => frameDraftPatch(target, initial, fits, first), [target, initial, fits, first]);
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
      if (!reply || (reply.pickTarget && reply.pickId === pickId)) {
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

  const select = (next: CalibrationTarget = target) => {
    setTarget(next);
    setFirst(null);
    setMessage('');
  };
  const tap = (point: FramePoint) => {
    if (!first) { setFirst(point); setMessage(''); return; }
    const fit = fitFramePoints(grid, first, point);
    setFirst(null);
    if (!fit) {
      setFits({ ...fits, [target]: null });
      setMessage('点位不符，请核对数量');
      return;
    }
    const safe = visibleCalibration(grid, fit);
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
            onClick={() => void send({ pickAction: 'finish', confirmStandard: true })}>完成锁定</button>
          <button type="button" onClick={() => void send({ pickAction: 'reset' })}>重置默认</button>
          <button type="button" onClick={() => void send({ pickTarget: null })}>取消</button>
        </div>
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
