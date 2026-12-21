// 青逝痕 Tenkinoko 制作
import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { shopSceneReasonText } from '../shared/overlaySceneReasons';
import { hasDetectedUiScale, resolveOverlayUiScale } from './shopOverlayGeometry';
import { getGameOverlayBridge, type CalibrationTarget, type GameOverlayBridgeState, type GameOverlayPrefsPatch, type ShopOverlayPrefs } from './shopTargetStore';
import './frameControls.css';

type FrameState = GameOverlayBridgeState | null;

function noWindow(state: GameOverlayBridgeState) {
  return !state.clientSource || state.clientSource === 'none' || state.safeGpu || !state.available;
}

// A queued click or slider event belongs to the profile the user could actually see.
function frameGuard(state: FrameState) {
  return state?.clientSource && state.physicalWidth && state.physicalHeight
    ? { expectedFrame: { client: state.clientSource, width: state.physicalWidth, height: state.physicalHeight } }
    : {};
}

export function FrameSessionControls({ state, compact, onState, target = 'shop' }: {
  state: FrameState;
  compact?: boolean;
  target?: CalibrationTarget;
  onState: (next: GameOverlayBridgeState) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = !!state?.pickTarget;
  const lockLabel = state?.companionPositionLocked
    ? state.shopPositionLocked ? '已锁' : '仅左锁'
    : state?.shopPositionLocked ? '仅店锁' : '自动';
  const failed = state?.blockingReason === 'watcher-failed';
  const label = state?.blockingReason === 'minimized' ? '游戏已最小化'
    : state?.clientSource === 'none' ? '等待游戏窗口'
      : state?.calibrationPending ? '切回游戏' : '校准中';
  const send = async (patch: GameOverlayPrefsPatch) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const bridge = getGameOverlayBridge();
      if (!bridge) { setError('悬浮窗未连接'); return; }
      const reply = await bridge.updatePrefs(patch);
      onState(reply);
      if (patch.pickAction === 'finish' && reply.pickTarget) setError('请先回到游戏');
      if (patch.pickAction === 'start' && !reply.pickTarget) setError('校准未启动');
    } catch { setError('操作失败，请重试'); }
    finally { setBusy(false); }
  };
  const cls = compact ? 'd-hud-v2-tool-btn' : 'st-head-btn';
  return (
    <div className="frame-session" data-active={active}>
      {active ? <>
        <button type="button" className={`${compact ? cls : 'st-cal-primary-btn'} frame-entry`} disabled={busy || !state.pickDraft || state.pickPartial}
          onClick={() => void send({ pickId: state.pickId, pickAction: 'finish', pickResetSeq: state.pickResetSeq, confirmStandard: true })}>
          {state.pickTarget && state.pickBases?.[state.pickTarget] === 'auto' ? '完成恢复' : '完成锁定'}
        </button>
        <button type="button" className={cls} disabled={busy}
          onClick={() => void send({ pickId: state.pickId, pickAction: 'reset',
            ...(state.pickResetSeq === undefined ? {} : { pickTarget: state.pickTarget, pickResetSeq: state.pickResetSeq }) })}>
          {state.pickResetSeq === undefined ? '重置默认' : state.pickTarget === 'left' ? '重置左框' : '重置商店'}
        </button>
        <button type="button" className={cls} disabled={busy}
          onClick={() => void send({ pickId: state.pickId, pickTarget: null })}>取消</button>
      </> : (
        <button type="button" className={`${cls} frame-entry`} disabled={busy}
          data-testid={compact ? 'hud-v2-cal-btn' : 'modal-cal-btn'}
          onClick={() => void send({ pickAction: 'start', pickTarget: target, ...frameGuard(state) })}>
          {failed ? '重试探测' : '校准框位'}
        </button>
      )}
      <span role="status">{error || (active ? label : lockLabel)}</span>
    </div>
  );
}

const adjustmentKeys = new Set(['companionOffsetX', 'companionOffsetY', 'companionScale', 'shopOffsetX', 'shopOffsetY', 'shopScale']);

// Keep R4 local preferences as a fallback only. Both the HUD and the modal
// edit the same native profile, and only render values acknowledged by it.
export function getFrameEditing(state: FrameState, applyLegacy: (patch: Partial<ShopOverlayPrefs>) => void) {
  const supported = typeof state?.companionPositionLocked === 'boolean';
  const disabled = state ? supported && (noWindow(state) || state.dragging || !!state.pickTarget) : !!getGameOverlayBridge();
  const apply = (patch: Partial<ShopOverlayPrefs>, reset?: CalibrationTarget) => {
    if (!Object.keys(patch).some(key => adjustmentKeys.has(key))) return applyLegacy(patch);
    if (disabled) return;
    if (!supported) return applyLegacy(patch);
    void getGameOverlayBridge()?.updatePrefs({ ...frameGuard(state), ...(reset ? { resetCalibration: reset } : patch) })
      .catch(error => console.warn('校准微调未保存', error));
  };
  const reset = (target: CalibrationTarget) => apply(target === 'left'
    ? { companionOffsetX: 0, companionOffsetY: 0, companionScale: 100 }
    : { shopOffsetX: 0, shopOffsetY: 0, shopScale: 100 }, target);
  return { disabled, apply, reset };
}

export function frameStatus(state: FrameState, target: CalibrationTarget) {
  const left = target === 'left';
  if (state?.safeGpu) return '安全图形模式';
  if (state?.blockingReason === 'watcher-failed') return '检测失败';
  if (state?.blockingReason === 'capture-failed') return '请恢复游戏窗口，正在重试';
  if (state?.blockingReason === 'minimized') return '游戏已最小化';
  if (!state || noWindow(state)) return '等待游戏窗口';
  if (state.dragging) return '等待窗口稳定';
  if (state.occluded || (state.pickTarget && state.calibrationPending)) return '请切回游戏';
  if (state.pickTarget) return '请在游戏画面微调或取点';
  if (state.scenePaused) return '浮层已临时暂停';
  if (state.prtsOccluded) return '请移开设置窗或切回游戏';
  if (state.exitCovered) return '请移开遮住左上角的浮窗';
  if (state.sceneGuard && !(left ? state.companionUiVisible : state.shopUiVisible)) {
    if (!(left ? state.hasCompanionContent : state.hasShopContent)) return '等待识别';
    return left ? '请回到己方棋盘，露出队友栏'
      : shopSceneReasonText(state.shopSceneReason) ?? '请展开商店后再校准';
  }
  const anchor = left ? state.autoInsets : state.shopInsets;
  const locked = left ? state.companionPositionLocked : state.shopPositionLocked;
  const mode = locked ? '已锁定' : state.uiScale < 100 ? '手动缩放' : hasDetectedUiScale(anchor) ? '自动对齐' : '标准对齐';
  return `${mode} · ${resolveOverlayUiScale(state.uiScale, anchor)}%`;
}

export function FrameStatus({ state, target }: { state: FrameState; target: CalibrationTarget }) {
  return <span className="frame-fit-status" role="status" data-testid={`${target}-fit-status`}
    title="这里显示基准缩放，下方的独立微调会在此基础上生效。">{frameStatus(state, target)}</span>;
}

export function FrameUndo({ state, target, onFeedback }: {
  state: FrameState;
  target: CalibrationTarget;
  onFeedback: (message: string) => void;
}) {
  if (typeof state?.companionPositionLocked !== 'boolean') return null;
  const label = target === 'left' ? '左框' : '商店框';
  const key = target === 'left' ? 'canUndoLeft' : 'canUndoShop';
  const disabled = noWindow(state) || state.dragging || !!state.pickTarget || !state[key];
  const undo = async () => {
    try {
      const reply = await getGameOverlayBridge()?.updatePrefs({ ...frameGuard(state), undoCalibration: target });
      onFeedback(reply?.[key] === false ? `已撤销${label}的上次微调` : '撤销未生效，请切回游戏窗口后重试');
    } catch {
      onFeedback('撤销操作失败，请切回游戏窗口后重试');
    }
  };
  return <div className="frame-tools">
    <button type="button" className="d-hud-v2-cal-btn" disabled={disabled} title="撤销这一组的上次微调或重置"
      data-testid={`${target}-undo`} onClick={undo}><Undo2 size={12} aria-hidden />撤销</button>
  </div>;
}
