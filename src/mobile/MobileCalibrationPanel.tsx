// 青逝痕 Tenkinoko 制作
import { useState } from 'react';
import { Minus, Plus, SlidersHorizontal } from 'lucide-react';
import { OverlayDiagnosticButton } from '../shared/OverlayDiagnosticButton';
import {
  DEFAULT_ANDROID_OVERLAY_CALIBRATION, resetCalibrationPatch,
  type AndroidCalibrationPatch, type CalibrationState,
} from './androidHudPrefs';

export interface MobileCalibrationProps extends Partial<CalibrationState> {
  cutoutMarginPct?: number;
  onSetCutoutMarginPct?: (pct: number) => void;
  onUpdateCalibration?: (patch: AndroidCalibrationPatch) => void;
  calibrationError?: string;
}

export function CalibrationMenuButton({ overlay, calibration, diagnostics, calibrationError, onUpdateCalibration, onOpen }: {
  overlay: boolean;
  onOpen: () => void;
  onUpdateCalibration?: (patch: AndroidCalibrationPatch) => boolean;
  calibrationError: string;
} & Pick<CalibrationState, 'calibration' | 'diagnostics'>) {
  if (!onUpdateCalibration) return null;
  const hint = overlay && calibrationError && (!diagnostics.calibrationReady
    ? '请在横屏游戏中打开悬浮窗后重试。'
    : diagnostics.calibrationPick ? '校准已开启，请先完成或取消。' : calibrationError);
  return (
    <button type="button" className="m-sysmenu-item" data-testid="mobile-menu-calibration"
      onClick={event => {
        if (!overlay || onUpdateCalibration({ pickTarget: 'shop' })) return onOpen();
        const button = event.currentTarget;
        // 横屏抽屉里按钮常贴着底边，提示换行后也要完整可见。
        requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }));
      }}>
      <SlidersHorizontal size={14} />
      <span className="m-sysmenu-item-text">校准框位{hint && <small role="status">{hint}</small>}</span>
      <span className="m-sysmenu-badge">{calibration.leftPositionLocked || calibration.shopPositionLocked ? '已锁' : '自动'}</span>
    </button>
  );
}

function CutoutControls({
  calibration = DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  cutoutMarginPct: margin = -1, onSetCutoutMarginPct: setMargin, onUpdateCalibration: update,
}: MobileCalibrationProps) {
  const mode = margin < 0 ? calibration.cutoutMode : margin === 0 ? 0 : null;
  const modes = [[-1, '自动'], [0, '0%无占位'], [1, '仅挖孔侧'], [2, '双侧对称']] as const;
  return (
    <div className="m-shop-cutout-row">
      {modes.map(([value, label]) => (!update && value > 0) ? null : (
        <button key={value} type="button" aria-pressed={mode === value}
          className={`m-shop-cutout-btn${mode === value ? ' is-active' : ''}`}
          onClick={() => update ? update({ cutoutMode: value }) : setMargin?.(value)}>{label}</button>
      ))}
      {setMargin && (
        <span className="m-shop-cutout-stepper">
          <button type="button" className="m-shop-cutout-btn" aria-label="减小屏距" disabled={margin === 0}
            onClick={() => setMargin(Math.max(0, margin - 1))}><Minus size={14} /></button>
          <span className="m-shop-cutout-val">
            {margin < 0 ? (mode === 0 ? '无占位' : mode === 1 ? '单侧' : mode === 2 ? '对称' : '自动') : `${margin}%`}
          </span>
          <button type="button" className="m-shop-cutout-btn" aria-label="增大屏距" disabled={margin >= 12}
            onClick={() => setMargin(margin < 0 ? 1 : margin + 1)}><Plus size={14} /></button>
        </span>
      )}
    </div>
  );
}

function CalibrationEntry({ sheet, onClick, calibration, diagnostics, expanded }: MobileCalibrationProps & {
  sheet?: boolean; onClick: () => void; expanded?: boolean;
}) {
  const left = calibration?.leftPositionLocked;
  const shop = calibration?.shopPositionLocked;
  const label = left ? (shop ? '已锁' : '仅左锁') : (shop ? '仅店锁' : '自动');
  return (
    <>
      <button type="button" className={sheet ? 'm-shop-cutout-btn is-adjust' : 'm-ov-shop-lib-btn'}
        aria-expanded={expanded} disabled={!!diagnostics?.calibrationPick}
        data-testid={sheet ? 'mobile-shop-cal-toggle' : 'mobile-hud-calibration'} onClick={onClick}>校准框位</button>
      <em className={`m-ov-cal-state-pill${left || shop ? ' is-locked' : ''}`}>{label}</em>
    </>
  );
}

export function OverlayCutoutControls(props: MobileCalibrationProps) {
  const update = props.onUpdateCalibration;
  if (!update) return props.onSetCutoutMarginPct ? <CutoutControls {...props} /> : null;
  const notice = props.calibrationError || props.diagnostics?.calibrationNotice;
  return (
    <div className="m-ov-comp-ctrl-group">
      <CalibrationEntry {...props} onClick={() => update({ pickTarget: 'shop' })} />
      {notice && <span className="m-ov-cutout-hint" role="status">{notice}</span>}
    </div>
  );
}

export function MobileCalibrationPanel(props: MobileCalibrationProps & {
  overlay: boolean; expanded: boolean; setExpanded: (value: boolean) => void;
}) {
  const { overlay, expanded, setExpanded, onUpdateCalibration: update, diagnostics } = props;
  const [confirm, setConfirm] = useState(false);
  const notice = props.calibrationError || diagnostics?.calibrationNotice;
  return (
    <div className="m-shop-cutout-block" data-testid="mobile-shop-cutout-row" aria-label="校准与屏距">
      {update ? (
        <div className="m-shop-cutout-row">
          <CalibrationEntry {...props} sheet expanded={overlay ? undefined : expanded} onClick={() => {
            if (overlay) update({ pickTarget: 'shop' });
            else { setConfirm(false); setExpanded(!expanded); }
          }} />
        </div>
      ) : <CutoutControls {...props} />}
      {notice && <p role="status" className="m-shop-cal-notice">{notice}</p>}
      {!overlay && expanded && update && (
        <div className="m-shop-cal-drawer" data-testid="mobile-shop-cal-drawer">
          <p role="status" className="m-shop-cutout-hint">请在游戏悬浮窗内点「校准框位」，选左框或商店框，长按可连续微调。锁定只保存当前组。</p>
          <div className="m-shop-cal-actions">
            {props.supportsLeftPositionLock && props.calibration?.leftPositionLocked && (
              <button type="button" className="m-shop-cutout-btn" onClick={() => update({ resetCalibration: 'left' })}>左框恢复自动</button>
            )}
            {props.supportsLeftPositionLock && props.calibration?.shopPositionLocked && (
              <button type="button" className="m-shop-cutout-btn" onClick={() => update({ resetCalibration: 'shop' })}>商店框恢复自动</button>
            )}
            <button type="button" className="m-shop-cutout-btn" onClick={() => setExpanded(false)}>返回选牌</button>
          </div>
          <details className="m-shop-cal-adv" onToggle={e => { if (!e.currentTarget.open) setConfirm(false); }}>
            <summary className="m-shop-cal-adv-summary">屏距微调与全部重置（高级）</summary>
            <div className="m-shop-cal-adv-body">
              <p className="m-shop-cutout-hint">更改屏距会同时解除左框和商店框的位置锁。只调一组时，请用悬浮窗的「校准框位」。</p>
              <CutoutControls {...props} />
              {confirm ? (
                <div className="m-shop-cal-confirm">
                  <span role="alert">清除两框微调和位置锁，恢复自动屏距和默认缩放？</span>
                  <button type="button" className="m-shop-cutout-btn" onClick={() => setConfirm(false)}>取消</button>
                  <button type="button" className="m-shop-cutout-btn is-active" onClick={() => {
                    update(resetCalibrationPatch(props.supportsShopPositionLock, props.supportsLeftPositionLock));
                    setConfirm(false);
                  }}>确认全部重置</button>
                </div>
              ) : (
                <button type="button" className="m-shop-cutout-btn" onClick={() => setConfirm(true)}>重置默认</button>
              )}
              {diagnostics?.canUndoLeft && <button type="button" className="m-shop-cutout-btn"
                onClick={() => update({ undoCalibration: 'left' })}>撤销左框调整</button>}
              {diagnostics?.canUndoShop && <button type="button" className="m-shop-cutout-btn"
                onClick={() => update({ undoCalibration: 'shop' })}>撤销商店调整</button>}
              <OverlayDiagnosticButton className="m-shop-cutout-btn" />
            </div>
          </details>
        </div>
      )}
    </div>
  );
}
