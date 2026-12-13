// 青逝痕 Tenkinoko 制作
import { OverlayDiagnosticButton } from '../shared/OverlayDiagnosticButton';
import { useEffect, useId, useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { CalibrationGuide } from '../shared/CalibrationGuide';
import {
  calibrationFrame,
  DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  resetCalibrationPatch,
  type AndroidCalibrationPatch,
  type CalibrationState,
  type CalibrationTarget,
} from './androidHudPrefs';

export interface MobileCalibrationProps extends Partial<CalibrationState> {
  cutoutMarginPct?: number;
  onSetCutoutMarginPct?: (pct: number) => void;
  onUpdateCalibration?: (patch: AndroidCalibrationPatch) => void;
  onTriggerCalibrationPreview?: (durationMs?: number) => void;
  calibrationError?: string;
}

const CUTOUT_MODES = [
  [-1, '自动', '自动适配挖孔和超宽屏'],
  [0, '0%无占位', '游戏画面延伸到挖孔区时使用'],
  [1, '仅挖孔侧', '仅避让摄像头挖孔所在一侧'],
  [2, '双侧对称', '左右两侧对称留白'],
] as const;

function CutoutControls({
  sheet = false, calibration = DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  cutoutMarginPct: margin = -1, onSetCutoutMarginPct: setMargin, onUpdateCalibration: update,
}: MobileCalibrationProps & { sheet?: boolean }) {
  const mode = margin < 0 ? calibration.cutoutMode : margin === 0 ? 0 : null;
  const stepper = setMargin && (
    <>
      <button type="button" className={sheet ? 'm-shop-cutout-btn' : undefined} aria-label="减小屏距"
        disabled={margin === 0} onClick={() => setMargin(Math.max(0, margin - 1))}>-</button>
      <span className={sheet ? 'm-shop-cutout-val' : 'm-ov-cutout-val'}>
        {margin < 0 ? (mode === 0 ? '无占位' : mode === 1 ? '单侧' : mode === 2 ? '对称' : '自动') : `${margin}%`}
      </span>
      <button type="button" className={sheet ? 'm-shop-cutout-btn' : undefined} aria-label="增大屏距"
        disabled={margin >= 12} onClick={() => setMargin(margin < 0 ? 1 : margin + 1)}>+</button>
    </>
  );
  return (
    <>
      {CUTOUT_MODES.map(([value, label, title]) => {
        if ((!update && value > 0) || (!sheet && value === 2)) return null;
        return (
          <button key={value} type="button" title={title} aria-pressed={mode === value}
            className={sheet ? `m-shop-cutout-btn${mode === value ? ' is-active' : ''}` : undefined}
            onClick={() => {
              // 显式模式会由原生清除旧屏距，不能再异步补写一次旧参数。
              if (update) update({ cutoutMode: value });
              else setMargin?.(value);
            }}>{label}</button>
        );
      })}
      {sheet && stepper ? <span className="m-shop-cutout-stepper">{stepper}</span> : stepper}
    </>
  );
}

// 两版悬浮窗的实时页和系统菜单使用相同的极简校准入口，高级屏距默认折叠。
function useDrawerGuide(open: boolean) {
  useEffect(() => {
    if (!open) return;
    const bridge = window.PRTSOverlay as { calibrationGuide?: (visible: boolean) => void } | undefined;
    bridge?.calibrationGuide?.(true);
    return () => bridge?.calibrationGuide?.(false);
  }, [open]);
}

export function OverlayCutoutControls(props: MobileCalibrationProps & { onOpenCalibration?: () => void; guideActive?: boolean }) {
  const [adjusting, setAdjusting] = useState(false);
  // A kept-alive tab retains its <details> state, but only the foreground control owns the native guide.
  useDrawerGuide(adjusting && props.guideActive !== false && !!props.onUpdateCalibration);
  const [previewNonce, setPreviewNonce] = useState(0);
  useEffect(() => {
    if (!previewNonce) return;
    const timer = window.setTimeout(() => setPreviewNonce(0), 8500);
    return () => window.clearTimeout(timer);
  }, [previewNonce]);
  if (!props.onSetCutoutMarginPct && !props.onUpdateCalibration) return null;
  const cal = props.calibration ?? DEFAULT_ANDROID_OVERLAY_CALIBRATION;
  const diag = props.diagnostics ?? {};
  const locked = Boolean(cal.leftPositionLocked || cal.shopPositionLocked);
  const detected = Boolean((diag.leftFitScale ?? 0) >= 90 || (diag.shopFitScale ?? 0) >= 90);
  const statusBadge = locked ? '已锁定' : cal.uiScalePct < 100 ? `手动${cal.uiScalePct}%` : detected ? '自动对齐' : '标准对齐';
  const triggerPreview = () => {
    setPreviewNonce(n => n + 1);
    props.onTriggerCalibrationPreview?.(8000);
  };
  if (!props.onUpdateCalibration) {
    return (
      <div className="m-ov-comp-ctrl-group">
        <span>屏距微调</span>
        <CutoutControls {...props} />
        {props.onTriggerCalibrationPreview && (
          <button type="button" title="在游戏画面显示 8 秒对齐试框（青框对左侧头像，金框对底部商店槽，不影响点击）"
            onClick={triggerPreview}>试框 8 秒</button>
        )}
      </div>
    );
  }
  return (
    <div className="m-ov-comp-ctrl-group m-ov-cal-quick-group">
      <span>框位对齐</span>
      <em className={`m-ov-cal-state-pill${locked ? ' is-locked' : ''}`}>{statusBadge}</em>
      {props.onTriggerCalibrationPreview && (
        <button type="button" title="在游戏画面显示 8 秒对齐试框（青框对左侧头像，金框对底部商店槽，不影响点击）"
          onClick={triggerPreview}>试框 8 秒</button>
      )}
      {props.onOpenCalibration && (
        <button type="button" className="m-ov-shop-lib-btn" data-testid="mobile-hud-calibration"
          onClick={props.onOpenCalibration}>框位校准</button>
      )}
      <details onToggle={event => setAdjusting(event.currentTarget.open)} className="m-ov-cutout-adv" data-testid="mobile-ov-cutout-advanced">
        <summary>屏距微调</summary>
        <div className="m-ov-cutout-adv-row">
          <CutoutControls {...props} />
        </div>
      </details>
      {previewNonce > 0 && (
        <span className="m-ov-cutout-hint" role="status">
          已请求 8 秒试框（不挡点击）：青框=左头像，金框=商店槽；偏了点「框位校准」。
        </span>
      )}
    </div>
  );
}

function CalibrationStep({ label, value, min, max, step, percent, onChange }: {
  label: string; value: number; min: number; max: number; step: number; percent?: boolean;
  onChange: (next: number) => void;
}) {
  return (
    <div className="m-shop-cal-item">
      <span>{label}</span>
      <button type="button" className="m-shop-cutout-btn" aria-label={`减小${label}`} disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - step))}>-</button>
      <strong className="m-shop-cutout-val">{value}{percent && '%'}</strong>
      <button type="button" className="m-shop-cutout-btn" aria-label={`增大${label}`} disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + step))}>+</button>
    </div>
  );
}

function Confirmation({ action, children, onConfirm, onCancel }: {
  action: string; children: string; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <div className="m-shop-cal-confirm" role="group" aria-label={action}>
      <span role="alert">{children}</span>
      <button type="button" className="m-shop-cutout-btn" onClick={onCancel}>取消</button>
      <button type="button" className="m-shop-cutout-btn is-active" onClick={onConfirm}>{action}</button>
    </div>
  );
}

const TARGETS = { left: '左框', shop: '商店框' } as const;

function CalibrationDrawer({ overlay, adjusted, settings, onUpdate, children }: {
  overlay: boolean;
  adjusted: boolean;
  settings: CalibrationState & MobileCalibrationProps;
  onUpdate: (patch: AndroidCalibrationPatch) => void;
  children: React.ReactNode;
}) {
  const { calibration: cal, diagnostics: diag, supportsLeftPositionLock: dual, supportsShopPositionLock } = settings;
  // R4 仅商店有锁，沿用它的直达操作；切换页签本身绝不写设置。
  const [target, setTarget] = useState<CalibrationTarget>(!dual && supportsShopPositionLock ? 'shop' : 'left');
  const [confirm, setConfirm] = useState<'standard' | 'all' | null>(null);
  const [actionHint, setActionHint] = useState('');
  const id = useId();
  const frame = calibrationFrame(settings, target, overlay);
  const left = target === 'left';
  const label = TARGETS[target];
  const point = left ? '头像中心' : '卡槽中心';
  // Older shells still use card centres and a separate confirm button.
  const pickHint = diag.manualPointPick
    ? `${left ? '点最上、最下的头像中心' : '点卡槽1左上角，再点末槽右下角'}。第二点后自动锁定并返回，可微调或撤销。`
    : `依次点选${left ? '最上、最下的' : '最左、最右的'}${point}，确认后锁定。`;
  const x = left ? 'leftOffsetXRef' : 'shopOffsetXRef';
  const y = left ? 'leftOffsetYRef' : 'shopOffsetYRef';
  const scale = left ? 'leftScalePct' : 'shopScalePct';
  const lock = left ? 'leftPositionLocked' : 'shopPositionLocked';
  const update = (patch: AndroidCalibrationPatch, hint = '') => {
    setConfirm(null);
    setActionHint(hint);
    onUpdate(patch);
  };
  useEffect(() => {
    if (!confirm) return;
    const timer = window.setTimeout(() => setConfirm(null), 6000);
    return () => window.clearTimeout(timer);
  }, [confirm]);
  useEffect(() => {
    if (!actionHint) return;
    const timer = window.setTimeout(() => setActionHint(''), 4500);
    return () => window.clearTimeout(timer);
  }, [actionHint]);
  useEffect(() => { setConfirm(null); setActionHint(''); }, [target, frame.ready, frame.fit, diag.calibrationScreen, settings.cutoutMarginPct,
    cal.uiScalePct, cal.cutoutMode, cal.leftOffsetXRef, cal.leftOffsetYRef, cal.leftScalePct, cal.leftPositionLocked,
    cal.shopOffsetXRef, cal.shopOffsetYRef, cal.shopScalePct, cal.shopPositionLocked]);

  const targetOffsetText = cal[x] !== 0 || cal[y] !== 0 || ((!left || dual) && cal[scale] !== 100)
    ? `X${cal[x] > 0 ? `+${cal[x]}` : cal[x]} Y${cal[y] > 0 ? `+${cal[y]}` : cal[y]}${!left || dual ? ` ${cal[scale]}%` : ''}`
    : adjusted ? '已微调' : '标准默认';

  return (
    <div className="m-shop-cal-drawer" data-testid="mobile-shop-cal-drawer">
      <div className="m-shop-cal-steps" data-testid="mobile-cal-wizard" aria-label="校准三步向导">
        <span className={`m-shop-cal-step-chip${!frame.locked ? ' is-current' : ' is-done'}`}>① 试框核对</span>
        <span className={`m-shop-cal-step-chip${frame.locked ? ' is-done' : ''}`}>② 两点校准</span>
        <span className={`m-shop-cal-step-chip${frame.locked ? ' is-done' : ''}`}>③ 套准锁定</span>
      </div>
      <div className="m-shop-cal-tabs" role="tablist" aria-label="选择校准框位">
        {(['left', 'shop'] as const).map(key => (
          <button type="button" role="tab" key={key} id={`${id}-${key}`} aria-controls={`${id}-frame`}
            data-testid={`mobile-cal-target-${key}`} aria-selected={key === target} tabIndex={key === target ? 0 : -1}
            onClick={() => setTarget(key)} onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const next = key === 'left' ? 'shop' : 'left';
              setTarget(next);
              document.getElementById(`${id}-${next}`)?.focus();
            }}>
            {key === target && <Check size={15} strokeWidth={3} aria-hidden="true" />}{TARGETS[key]}
          </button>
        ))}
      </div>
      <div className="m-shop-cal-grid">
        <div role="tabpanel" id={`${id}-frame`} aria-labelledby={`${id}-${target}`} className="m-shop-cal-frame">
          <div className="m-shop-cal-status">
            <strong role="status" data-testid="mobile-cal-status">{frame.status}</strong>
            {frame.supportsLock && (
              <button type="button" className={`m-shop-cutout-btn${frame.locked ? ' is-active' : ''}`}
                role="switch" aria-label="锁定位置" aria-checked={frame.locked} aria-describedby={`${id}-hint`}
                disabled={!frame.locked && !frame.ready} onClick={() => {
                  if (frame.locked) update({ [lock]: false }, `已发送解锁${label}请求，等待悬浮窗回执`);
                  else if (frame.fit === 0) setConfirm('standard');
                  else update({ [lock]: true }, `已发送锁定${label}请求，等待悬浮窗回执`);
                }}>
                {dual ? (frame.locked ? '解锁位置' : '锁定位置') : `锁定位置 · ${frame.locked ? '开' : '关'}`}
              </button>
            )}
          </div>
          {confirm === 'standard' && frame.ready && !frame.locked && frame.fit === 0 && (
            <Confirmation action="确认锁定标准" onCancel={() => setConfirm(null)}
              onConfirm={() => update(
                dual ? { [lock]: true, confirmStandard: true } : { shopPositionLocked: true },
                `已发送锁定${label}标准位置请求`,
              )}>
              {`未识别到${label}，确定锁定标准位置？`}
            </Confirmation>
          )}
          {dual && (
            <div className="m-shop-cal-actions">
              {overlay && (
                <button type="button" className="m-shop-cutout-btn is-pick-primary" disabled={!frame.ready || !!diag.calibrationPick} data-testid="mobile-cal-pick"
                  aria-describedby={`${id}-hint`}
                  onClick={() => update({ pickTarget: target })}>
                  {diag.calibrationPick ? '正在选点' : '两点校准'}
                </button>
              )}
              <button type="button" className="m-shop-cutout-btn" disabled={!frame.canUndo} data-testid="mobile-cal-undo"
                onClick={() => update({ undoCalibration: target }, `已发送撤销${label}微调请求`)}>撤销</button>
            </div>
          )}
          {actionHint && (
            <p role="status" className="m-shop-cal-notice" data-testid="mobile-cal-action-hint">{actionHint}</p>
          )}
          <p className="m-shop-cutout-hint" id={`${id}-hint`}>
            {dual ? (overlay ? pickHint : frame.locked ? '已锁定基准，仍可微调。解锁后恢复自动对齐。'
              : '在游戏悬浮窗中点「两点校准」，按提示取点。')
              : left ? '只调整左框位置。' : '只锁商店位置，不强制常显，仍可手调。'}
          </p>
        </div>

        <details className="m-shop-cal-adv" data-testid="mobile-cal-advanced">
          <summary className="m-shop-cal-adv-summary">
            <span>高级微调与屏距（X/Y/缩放 · UI缩放 · 屏距与重置）</span>
            <span className="m-shop-cal-adv-meta">
              <em>{targetOffsetText}</em>
              <ChevronDown size={14} className="m-shop-cal-adv-chevron" aria-hidden="true" />
            </span>
          </summary>
          <div className="m-shop-cal-adv-body">
            <div><OverlayDiagnosticButton className="m-shop-cutout-btn" /></div>
            <div className="m-shop-cal-fields">
              <CalibrationStep label={`${label}X`} value={cal[x]} step={4} min={-120} max={120}
                onChange={value => update({ [x]: value })} />
              <CalibrationStep label={`${label}Y`} value={cal[y]} step={4} min={-120} max={120}
                onChange={value => update({ [y]: value })} />
              {(!left || dual) && (
                <CalibrationStep label={`${label}缩放`} value={cal[scale]} step={2} min={85} max={115} percent
                  onChange={value => update({ [scale]: value })} />
              )}
            </div>
            {dual && (
              <div className="m-shop-cal-actions">
                <button type="button" className="m-shop-cutout-btn" data-testid="mobile-cal-reset"
                  onClick={() => update({ resetCalibration: target }, `已发送重置${label}请求`)}>仅重置{label}</button>
              </div>
            )}
            <div className="m-shop-cal-common">
              <div className="m-shop-cal-status">
                <strong>两框共用<span className="m-shop-cal-scroll-cue"> · 下方可调缩放与屏距</span></strong>
                <button type="button" className="m-shop-cutout-btn" disabled={!adjusted}
                  onClick={() => setConfirm('all')}>恢复标准</button>
              </div>
              {confirm === 'all' && (
                <Confirmation action="确认全部重置" onCancel={() => setConfirm(null)}
                  onConfirm={() => update(resetCalibrationPatch(supportsShopPositionLock, dual), '已发送恢复全部标准参数请求')}>
                  清除两框微调和位置锁，恢复自动屏距和默认缩放？
                </Confirmation>
              )}
              <CalibrationStep label="UI缩放" value={cal.uiScalePct} step={1} min={90} max={100} percent
                onChange={value => update({ uiScalePct: value })} />
              <div className="m-shop-cutout-row">
                <span className="m-shop-cutout-label">屏距</span>
                <CutoutControls {...settings} sheet onUpdateCalibration={patch => update(patch)} />
                {children}
              </div>
              {diag.screenWidth && diag.screenHeight && (
                <p className="m-shop-cal-diag">
                  {`${diag.screenWidth}×${diag.screenHeight} · 挖孔 ${diag.cutoutLeft ?? 0}/${diag.cutoutRight ?? 0}`}
                  {diag.autoInsetLocked && ` · 自动屏距 ${diag.autoInsetLeft ?? 0}/${diag.autoInsetRight ?? 0}`}
                </p>
              )}
            </div>
          </div>
        </details>
      </div>
    </div>
  );
}

export function MobileCalibrationPanel({
  product, overlay, expanded, setExpanded,
  cutoutMarginPct = -1, calibration = DEFAULT_ANDROID_OVERLAY_CALIBRATION, diagnostics = {},
  supportsShopPositionLock = false, supportsLeftPositionLock = false,
  onUpdateCalibration, onTriggerCalibrationPreview, onSetCutoutMarginPct, calibrationError,
}: MobileCalibrationProps & {
  product: 'full' | 'telemetry'; overlay: boolean; expanded: boolean; setExpanded: (value: boolean) => void;
}) {
  const settings = { calibration, diagnostics, supportsShopPositionLock, supportsLeftPositionLock, cutoutMarginPct, onSetCutoutMarginPct };
  const adjusted = cutoutMarginPct >= 0 || (Object.keys(calibration) as (keyof typeof calibration)[])
    .some(key => calibration[key] !== DEFAULT_ANDROID_OVERLAY_CALIBRATION[key]);
  useDrawerGuide(overlay && expanded && !!onUpdateCalibration);
  const alignment = typeof window === 'undefined' ? undefined : window.PRTSOverlay as {
    diagnostic?(): string;
    getAlignmentStatus?(): string;
    requestAlignment?(): void;
    stopAlignment?(): void;
  } | undefined;
  const [alignmentStatus, setAlignmentStatus] = useState('idle');
  useEffect(() => {
    if (!alignment?.getAlignmentStatus) return;
    const refresh = () => {
      if (document.hidden) return;
      try { setAlignmentStatus(alignment.getAlignmentStatus?.() ?? 'idle'); }
      catch { setAlignmentStatus('cancelled'); }
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [alignment]);
  const needsConsent = alignmentStatus === 'cancelled' || alignmentStatus === 'revoked';
  const sharing = alignment?.requestAlignment && alignment.getAlignmentStatus && (alignment.diagnostic || alignmentStatus === 'active' ||
    (cutoutMarginPct < 0 && calibration.cutoutMode === -1)) && (
    <button type="button" className={`m-shop-cutout-btn is-alignment${alignmentStatus === 'active' ? ' is-active' : ''}`}
      disabled={alignmentStatus === 'pending' || alignmentStatus === 'shared'}
      onClick={() => {
        try {
          if (alignmentStatus === 'active') alignment.stopAlignment?.();
          else { setAlignmentStatus('pending'); alignment.requestAlignment?.(); }
        } catch { setAlignmentStatus('cancelled'); }
      }}>
      {alignmentStatus === 'active' ? '停止校准共享' : alignmentStatus === 'shared' ? '已复用画面' :
        alignmentStatus === 'pending' ? '等待授权' : needsConsent ? '重新授权校准' : alignment.diagnostic ? '授权画面以显示贴框' : '可选：授权画面校准'}
    </button>
  );
  const [previewHintNonce, setPreviewHintNonce] = useState(0);
  useEffect(() => {
    if (!previewHintNonce) return;
    const timer = window.setTimeout(() => setPreviewHintNonce(0), 8500);
    return () => window.clearTimeout(timer);
  }, [previewHintNonce]);
  const notice = calibrationError || diagnostics.calibrationNotice;
  const canPreview = Boolean(overlay && onTriggerCalibrationPreview);
  const triggerPreview = () => {
    setPreviewHintNonce(n => n + 1);
    onTriggerCalibrationPreview?.(8000);
  };
  return (
    <>
      {onUpdateCalibration && !expanded && (
        <CalibrationGuide product={product} surface="android" adjusted={adjusted} canPreview={canPreview}
          onInspect={() => {
            setExpanded(true);
            if (canPreview) triggerPreview();
          }} />
      )}
      <div className="m-shop-cutout-block" data-testid="mobile-shop-cutout-row" aria-label="框位校准与屏距">
        <div className="m-shop-cutout-row" data-compact={!expanded && !!onUpdateCalibration}>
          {onUpdateCalibration ? (
            <button type="button" className={`m-shop-cutout-btn is-adjust${expanded ? ' is-active' : ''}`}
              aria-expanded={expanded} title={expanded ? '收起精调' : '位置微调'} data-testid="mobile-shop-cal-toggle"
              onClick={() => setExpanded(!expanded)}>
              框位校准{expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
          ) : (
            <>
              <span className="m-shop-cutout-label">屏距</span>
              <CutoutControls {...settings} sheet />
            </>
          )}
          {canPreview && (
            <button type="button" className="m-shop-cutout-btn is-wireframe" onClick={triggerPreview}
              title="在游戏画面显示 8 秒对齐试框（青框对左侧头像，金框对底部商店槽，不影响点击）">试框 8 秒</button>
          )}
          {expanded && onUpdateCalibration && (
            <button type="button" className="m-shop-cutout-btn" data-testid="mobile-cal-back-to-pool"
              onClick={() => setExpanded(false)}>返回选牌</button>
          )}
          {!expanded && sharing}
        </div>
        {previewHintNonce > 0 && !notice && (
          <p role="status" className="m-shop-cal-notice" data-testid="mobile-cal-preview-hint">
            已请求开启 8 秒对齐试框（不影响点击游戏）：青框对左侧头像，金框对底部商店槽；偏了可在下方微调或点「两点校准」。
          </p>
        )}
        {notice && <p role="status" className="m-shop-cal-notice">{notice}</p>}
        {expanded && onUpdateCalibration && (
          <CalibrationDrawer settings={settings} overlay={overlay} adjusted={adjusted} onUpdate={onUpdateCalibration}>
            {sharing}
          </CalibrationDrawer>
        )}
        {needsConsent && (
          <p className="m-shop-cutout-hint" role="status">
            {alignmentStatus === 'revoked' ? '屏幕共享已结束。' : '未开启屏幕共享。'}可在悬浮窗中手动试框。恢复自动描框请点「重新授权校准」。
          </p>
        )}
      </div>
    </>
  );
}
