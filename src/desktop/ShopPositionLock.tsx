// 青逝痕 Tenkinoko 制作
import React, { useEffect, useState } from 'react';
import { Lock, Unlock, ScanLine, Undo2 } from 'lucide-react';
import { hasDetectedUiScale, resolveOverlayUiScale } from './shopOverlayGeometry';
import { getGameOverlayBridge, type CalibrationTarget, type GameOverlayBridgeState, type GameOverlayPrefsPatch, type ShopOverlayPrefs } from './shopTargetStore';
import './frameControls.css';

type FrameFeedback = { tone: 'ok' | 'warn'; text: string };
type FrameProps = {
  state?: GameOverlayBridgeState | null;
  target?: CalibrationTarget;
  compact?: boolean;
  onFeedback?: (feedback: FrameFeedback) => void;
};

function noWindow(state: FrameProps['state']) {
  return !state || !state.clientSource || state.clientSource === 'none' || state.safeGpu || state.available === false;
}

// A queued click or slider event belongs to the profile the user could actually see.
function frameGuard(state: FrameProps['state']) {
  return state?.clientSource && state.physicalWidth && state.physicalHeight
    ? { expectedFrame: { client: state.clientSource, width: state.physicalWidth, height: state.physicalHeight } }
    : {};
}

export function FrameSessionControls({ state, compact, onState }: FrameProps & {
  onState: (next: GameOverlayBridgeState) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = Boolean(state?.pickTarget);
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
        <button type="button" className={`${compact ? cls : 'st-cal-primary-btn'} frame-entry`} disabled={busy || !state?.pickDraft || !!state.pickPartial}
          onClick={() => void send({ pickId: state?.pickId, pickAction: 'finish', confirmStandard: true })}>完成锁定</button>
        <button type="button" className={cls} disabled={busy}
          onClick={() => void send({ pickId: state?.pickId, pickAction: 'reset' })}>重置默认</button>
        <button type="button" className={cls} disabled={busy}
          onClick={() => void send({ pickId: state?.pickId, pickTarget: null })}>取消</button>
      </> : (
        <button type="button" className={`${cls} frame-entry`} disabled={busy}
          data-testid={compact ? 'hud-v2-cal-btn' : 'modal-cal-btn'}
          onClick={() => void send({ pickAction: 'start', pickTarget: 'shop', ...frameGuard(state) })}>
          {failed ? '重试探测' : '校准框位'}
        </button>
      )}
      <span role="status">{error || (active ? label : state?.companionPositionLocked || state?.shopPositionLocked ? '已锁' : '自动')}</span>
    </div>
  );
}

const adjustmentKeys = new Set(['companionOffsetX', 'companionOffsetY', 'companionScale', 'shopOffsetX', 'shopOffsetY', 'shopScale']);

// Keep R4 local preferences as a fallback only. Both the HUD and the modal
// edit the same native profile, and only render values acknowledged by it.
export function useFrameEditing(state: FrameProps['state'], applyLegacy: (patch: Partial<ShopOverlayPrefs>) => void) {
  const [failedTarget, setFailedTarget] = useState<CalibrationTarget | null>(null);
  const [savedNotice, setSavedNotice] = useState<{ target: CalibrationTarget; text: string } | null>(null);
  const supported = typeof state?.companionPositionLocked === 'boolean';
  const disabled = Boolean((!state && getGameOverlayBridge()) || (supported && (noWindow(state) || state?.dragging || state?.pickTarget)));
  useEffect(() => { setFailedTarget(null); setSavedNotice(null); }, [state?.clientSource, state?.physicalWidth, state?.physicalHeight, disabled]);
  useEffect(() => {
    if (!savedNotice) return;
    const timer = window.setTimeout(() => setSavedNotice(null), 3500);
    return () => window.clearTimeout(timer);
  }, [savedNotice]);
  const apply = (patch: Partial<ShopOverlayPrefs>, reset?: CalibrationTarget) => {
    if (!Object.keys(patch).some(key => adjustmentKeys.has(key))) return applyLegacy(patch);
    if (disabled) return;
    const target: CalibrationTarget = reset ?? (Object.keys(patch).some(key => key.startsWith('companion')) ? 'left' : 'shop');
    const label = target === 'left' ? '左框' : '商店框';
    if (!supported) {
      applyLegacy(patch);
      setSavedNotice({ target, text: reset ? `已重置${label}微调` : `已更新${label}微调` });
      return;
    }
    setFailedTarget(null);
    const fail = () => {
      setSavedNotice(null);
      setFailedTarget(target);
    };
    const bridge = getGameOverlayBridge();
    if (!bridge) return fail();
    void bridge.updatePrefs({ ...frameGuard(state), ...(reset ? { resetCalibration: reset } : patch) }).then(reply => {
      if (!reply.activeCalibration || Object.entries(patch).some(([k, v]) => reply.activeCalibration?.[k as keyof typeof reply.activeCalibration] !== v)) {
        fail();
      } else {
        setSavedNotice({ target, text: reset ? `已重置${label}微调并解除位置锁` : `已保存${label}微调` });
      }
    }).catch(fail);
  };
  const reset = (target: CalibrationTarget) => apply(target === 'left'
    ? { companionOffsetX: 0, companionOffsetY: 0, companionScale: 100 }
    : { shopOffsetX: 0, shopOffsetY: 0, shopScale: 100 }, target);
  return {
    disabled,
    error: (target: CalibrationTarget) => failedTarget === target ? '未保存，请保持游戏窗口不动后重试' : '',
    notice: (target: CalibrationTarget) => (savedNotice?.target === target ? savedNotice.text : ''),
    apply,
    reset,
  };
}

export function frameStatus(state: FrameProps['state'], target: CalibrationTarget) {
  const left = target === 'left';
  if (state?.safeGpu) return '安全图形模式';
  if (state?.blockingReason === 'watcher-failed') return '检测失败';
  if (state?.blockingReason === 'minimized') return '游戏已最小化';
  if (noWindow(state) || !state) return '等待游戏窗口';
  if (state.dragging) return '等待窗口稳定';
  if (state.occluded || (state.pickTarget && state.calibrationPending)) return '请切回游戏';
  if (state.pickTarget) return '请在游戏画面点选';
  if (state.scenePaused) return '浮层已临时暂停';
  if (state.prtsOccluded) return '请移开设置窗或切回游戏';
  if (state.exitCovered) return '请移开遮住左上角的浮窗';
  if (state.sceneGuard && !(left ? state.companionUiVisible : state.shopUiVisible)) {
    if (!state.calibrationPreview && !(left ? state.hasCompanionContent : state.hasShopContent)) return '等待识别';
    return left ? '请回到己方棋盘，露出队友栏' : '请展开商店后再校准';
  }
  const anchor = left ? state.autoInsets : state.shopInsets;
  const locked = left ? state.companionPositionLocked : state.shopPositionLocked;
  const mode = locked ? '已锁定' : state.uiScale < 100 ? '手动缩放' : hasDetectedUiScale(anchor) ? '自动对齐' : '标准对齐';
  return `${mode} · ${resolveOverlayUiScale(state.uiScale, anchor)}%`;
}

export function FrameStatus({ state, target = 'shop' }: FrameProps) {
  return <span className="frame-fit-status" role="status" data-testid={`${target}-fit-status`}
    title="这里显示基准缩放，下方的独立微调会在此基础上生效。">{frameStatus(state, target)}</span>;
}

// A switch represents the native result, never just the last click. A deliberate
// second click lets someone without visual detection pin a hand-aligned preview.
export function ShopPositionLock({ locked, state, target = 'shop', compact = false, onFeedback }: FrameProps & { locked?: boolean }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const left = target === 'left';
  const label = left ? '左框' : '商店框';
  const anchor = left ? state?.autoInsets : state?.shopInsets;
  const needsConfirm = !locked && !hasDetectedUiScale(anchor) && typeof state?.companionPositionLocked === 'boolean';
  useEffect(() => {
    if (!confirm) return;
    const id = window.setTimeout(() => setConfirm(false), 5000);
    return () => window.clearTimeout(id);
  }, [confirm]);
  useEffect(() => { setConfirm(false); setFailed(false); }, [target, locked, state?.clientSource,
    state?.physicalWidth, state?.physicalHeight, state?.uiScale, needsConfirm]);
  if (typeof locked !== 'boolean') return null;
  const available = !state || (!noWindow(state) && !state.dragging);
  const style = compact ? 'd-hud-v2-cal-btn' : 'st-cal-preset-btn';
  const Icon = locked ? Lock : Unlock;
  return (
    <button type="button" className={`${style} frame-lock${locked ? ' is-active' : ''}`}
      data-testid={left ? 'companion-position-lock' : 'shop-position-lock'}
      aria-label={`${locked ? '解除' : '锁定'}${left ? '左框' : '商店'}位置${confirm ? '，确认锁定当前标准位置' : ''}`}
      aria-pressed={locked} disabled={pending || !available || Boolean(state?.pickTarget) || (!locked && state?.occluded)}
      title={!available ? '先打开游戏窗口再锁定。' : locked ? '解除后恢复自动对齐，仍保留手动微调。'
        : needsConfirm ? '尚无可靠识别结果。请先试框，再次点击会锁住当前标准位置和微调。' : '锁定当前基准，仍可微调。不会固定玩家或强制常显。'}
      onClick={async () => {
        if (needsConfirm && !confirm) {
          setConfirm(true);
          onFeedback?.({ tone: 'warn', text: `暂未识别到${label}基准：请先试框核对，再点一次「确认锁定当前？」` });
          return;
        }
        setPending(true); setFailed(false); setConfirm(false);
        try {
          const key = left ? 'companionPositionLocked' : 'shopPositionLocked';
          const reply = await getGameOverlayBridge()?.updatePrefs({ ...frameGuard(state), [key]: !locked, ...(needsConfirm ? { confirmStandard: true } : {}) });
          const ok = reply?.[key] === !locked;
          setFailed(!ok);
          onFeedback?.(ok
            ? { tone: 'ok', text: !locked ? `${label}位置已锁定，后续仍可微调或随时解锁` : `${label}已解除锁定，恢复自动对齐` }
            : { tone: 'warn', text: `${label}锁定状态未更新，请切回游戏窗口后重试` });
        } catch {
          setFailed(true);
          onFeedback?.({ tone: 'warn', text: `${label}锁定操作失败，请切回游戏窗口后重试` });
        } finally { setPending(false); }
      }}>
      <Icon size={12} aria-hidden />
      {failed ? '点击重试' : locked ? '解除锁定' : confirm ? '确认锁定当前？' : '锁定位置'}
    </button>
  );
}

export function FrameTools({
  state,
  target = 'shop',
  compact = false,
  showPick = true,
  showUndo = true,
  primaryPick = false,
  onFeedback,
}: FrameProps & { showPick?: boolean; showUndo?: boolean; primaryPick?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [target, state?.pickTarget, state?.clientSource]);
  if (typeof state?.companionPositionLocked !== 'boolean') return null;
  const style = compact ? 'd-hud-v2-cal-btn' : 'st-cal-preset-btn';
  const label = target === 'left' ? '左框' : '商店框';
  const undo = target === 'left' ? state.canUndoLeft : state.canUndoShop;
  const picking = state.pickTarget === target;
  const unavailable = noWindow(state) || state.dragging || Boolean(state.pickTarget);
  const description = target === 'left' ? '依次点击最上、最下两个头像的中心' : '依次点击最左、最右两个卡槽的中心';
  return <div className="frame-tools">
    {showPick && (
      <button type="button" className={`${style}${primaryPick ? ' is-pick-primary' : ''}${picking ? ' is-active' : ''}`}
        disabled={!picking && (unavailable || state.occluded || state.scenePaused || (state.sceneGuard && !state.prtsOccluded && !(target === 'left' ? state.companionUiVisible : state.shopUiVisible)))}
        data-testid={`${target}-two-point`} title={picking ? '取消点选，保留原有设置' : `${description}，预览确认后锁定`}
        onClick={async () => {
          try {
            const next = picking ? null : target;
            const reply = await getGameOverlayBridge()?.updatePrefs(picking ? { pickTarget: null, pickId: state.pickId } : { ...frameGuard(state), pickTarget: next });
            const ok = reply?.pickTarget === next;
            setFailed(!ok);
            onFeedback?.(ok
              ? { tone: 'ok', text: next ? `已进入${label}两点校准：请在游戏画面${description}` : '已取消点选，保留原有校准参数' }
              : { tone: 'warn', text: '无法切换两点校准，请切回游戏窗口后重试' });
          } catch {
            setFailed(true);
            onFeedback?.({ tone: 'warn', text: '两点校准启动失败，请切回游戏窗口后重试' });
          }
        }}><ScanLine size={12} aria-hidden />{picking ? '取消点选' : '两点校准'}</button>
    )}
    {showUndo && (
      <button type="button" className={style} disabled={unavailable || !undo} title="撤销这一组的上次微调或重置"
        data-testid={`${target}-undo`} onClick={async () => {
          try {
            const reply = await getGameOverlayBridge()?.updatePrefs({ ...frameGuard(state), undoCalibration: target });
            const ok = Boolean(reply) && !Boolean(target === 'left' ? reply?.canUndoLeft : reply?.canUndoShop);
            setFailed(!ok);
            onFeedback?.(ok
              ? { tone: 'ok', text: `已撤销${label}的上次微调` }
              : { tone: 'warn', text: '撤销未生效，请切回游戏窗口后重试' });
          } catch {
            setFailed(true);
            onFeedback?.({ tone: 'warn', text: '撤销操作失败，请切回游戏窗口后重试' });
          }
        }}><Undo2 size={12} aria-hidden />撤销</button>
    )}
    {failed && !onFeedback && <span role="status">请切回游戏重试</span>}
  </div>;
}
