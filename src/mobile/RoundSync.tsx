// 青逝痕 Tenkinoko 制作
import { usePanelVisible } from './usePanelVisible';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ScanLine, X } from 'lucide-react';
import { mobileMatchState } from './mobileCaptureMatch';
import type { MobileCaptureState } from './MobileCapturePanel';

interface RoundScan {
  id: string; status: 'idle' | 'permission' | 'capturing' | 'calibrating' | 'scanning' | 'paused' | 'stopped' | 'error';
  message: string; round: number; sequence: number;
}
interface Region { left: number; top: number; right: number; bottom: number }
declare global {
  interface Window { PRTSRound?: {
    start(): void; stop(): void; pause(): void; resume(): void;
    getState(): string; getPreview(): string; setRegion(left: number, top: number, right: number, bottom: number): void;
  } }
}

export interface RoundSyncProgress {
  id: string; handled: string; synchronized: boolean; pending: number | null;
  blockOverlayRound?: boolean;
  stoppedScanId?: string;
}

export function resetRoundSync(progress: RefObject<RoundSyncProgress>, blockOverlayRound: boolean) {
  window.PRTSRound?.stop();
  // 原生 stop 异步执行，旧一轮识别结果可能还在返回途中。
  progress.current = {
    id: '', handled: '', synchronized: false, pending: null, blockOverlayRound,
    stoppedScanId: progress.current.id || progress.current.stoppedScanId,
  };
}

export interface ParsedOverlayExpandEvent {
  round: number | null;
  manualStepped: boolean;
  stripTab?: 'guide' | 'intel' | 'dps';
  hasComp?: boolean;
}

export function parseOverlayExpandEvent(detail: unknown): ParsedOverlayExpandEvent {
  let obj: Record<string, unknown> | null = null;
  let rawRound: unknown = detail;
  if (typeof detail === 'string') {
    const trimmed = detail.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
          rawRound = obj.round;
        }
      } catch {
        rawRound = null;
      }
    }
  } else if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    obj = detail as Record<string, unknown>;
    rawRound = obj.round;
  }
  const num = typeof rawRound === 'number'
    ? rawRound
    : typeof rawRound === 'string' && rawRound.trim() !== ''
      ? Number(rawRound)
      : Number.NaN;
  const round = Number.isFinite(num) && Math.trunc(num) >= 1 && Math.trunc(num) <= 15
    ? Math.trunc(num)
    : null;
  const manualStepped = Boolean(obj?.manualStepped);
  const stripTab = obj?.stripTab === 'guide' || obj?.stripTab === 'intel' || obj?.stripTab === 'dps'
    ? obj.stripTab
    : undefined;
  const hasComp = typeof obj?.hasComp === 'boolean' ? obj.hasComp : undefined;
  return { round, manualStepped, stripTab, hasComp };
}

export function readBestNativeLiveRound(eventDetail?: unknown, progress?: RoundSyncProgress): number | null {
  if (typeof window === 'undefined') return null;
  const candidates: number[] = [];
  const pushValid = (raw: unknown) => {
    const num = typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : Number.NaN;
    if (Number.isFinite(num)) {
      const r = Math.trunc(num);
      if (r >= 1 && r <= 15) candidates.push(r);
    }
  };
  if (window.PRTSCapture) {
    try {
      const cap = JSON.parse(window.PRTSCapture.getState()) as MobileCaptureState;
      // 旧展开事件和丝带可能仍是上局末回合；停抓后只采信独立的回合识别。
      if (cap.running) return mobileMatchState(cap) === 'active' && cap.round >= 1 && cap.round <= 15 ? cap.round : null;
    } catch {
      return null;
    }
  } else if (!progress?.blockOverlayRound) {
    pushValid(parseOverlayExpandEvent(eventDetail).round);
    try {
      pushValid(window.PRTSOverlay?.getCurrentRound?.());
    } catch {}
  }
  try {
    const rawRound = window.PRTSRound?.getState?.();
    if (rawRound) {
      const scan = JSON.parse(rawRound) as RoundScan;
      if (scan?.status === 'scanning' && !(progress?.stoppedScanId && progress.stoppedScanId === scan.id)) {
        pushValid(scan.round);
      }
    }
  } catch {}
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

export function isOverlayRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('overlay') === '1';
  } catch {
    return false;
  }
}

export interface RoundScannerController {
  scan: RoundScan | null;
  preview: string;
  pending: number | null;
  setPending(value: number | null): void;
  close(): void;
}

export function takeScannedRound(progress: RoundSyncProgress, scan: RoundScan, round: number, capture?: MobileCaptureState | null) {
  if (progress.id !== scan.id) {
    progress.id = scan.id;
    progress.handled = '';
    progress.synchronized = false;
    progress.pending = null;
  }
  if (scan.status !== 'scanning' || scan.round < 1 || scan.round > 15 || scan.id === progress.stoppedScanId
      || (capture && capture.round >= 1 && mobileMatchState(capture) === 'active')) {
    progress.pending = null;
    return null;
  }
  const token = `${scan.id}:${scan.sequence}`;
  if (progress.handled === token) return null;
  progress.handled = token;
  const auto = !progress.synchronized || scan.round === round || scan.round === round + 1;
  progress.synchronized = true;
  progress.pending = auto ? null : scan.round;
  return auto ? scan.round : null;
}

export function useRoundScannerSync(
  round: number,
  progress: RefObject<RoundSyncProgress>,
  onRound: (round: number) => void,
  enabled = true,
  compId?: string | null,
  capture?: MobileCaptureState | null,
): RoundScannerController {
  const [scan, setScan] = useState<RoundScan | null>(null);
  const [preview, setPreview] = useState('');
  const [pending, updatePending] = useState<number | null>(progress.current.pending);
  const visible = usePanelVisible();
  const lastRawRef = useRef('');
  const lastPreviewRef = useRef('');
  const prevCompIdRef = useRef<string | null | undefined>(compId);
  const onRoundRef = useRef(onRound);
  onRoundRef.current = onRound;
  const setPending = useCallback((value: number | null) => {
    progress.current.pending = value;
    updatePending(value);
  }, [progress]);
  const native = typeof window !== 'undefined' ? window.PRTSRound : undefined;
  const overlayRuntime = isOverlayRuntime();

  useEffect(() => {
    if (!enabled) {
      lastRawRef.current = '';
      setScan(null);
      return;
    }
    if (!native) return;
    const poll = (force = false) => {
      if (!force && !overlayRuntime && typeof document !== 'undefined' && document.hidden) return;
      try {
        const raw = native.getState();
        if (!force && raw === lastRawRef.current) return;
        lastRawRef.current = raw;
        const state: RoundScan = JSON.parse(raw);
        if (!state || typeof state.id !== 'string' || typeof state.sequence !== 'number') return;
        setScan(state);
        if (state.status === 'calibrating') {
          const nextPreview = native.getPreview();
          if (nextPreview !== lastPreviewRef.current) {
            lastPreviewRef.current = nextPreview;
            setPreview(nextPreview);
          }
        } else if (lastPreviewRef.current !== '') {
          lastPreviewRef.current = '';
          setPreview('');
        }
      } catch {
        setScan({ id: '', status: 'error', round: 0, sequence: 0, message: '回合识别暂不可用，请重新开启。' });
      }
    };
    const resetAndPoll = () => {
      lastRawRef.current = '';
      progress.current.synchronized = false;
      progress.current.handled = '';
      progress.current.pending = null;
      updatePending(null);
      poll(true);
    };
    const onExpanded = (ev: Event) => {
      const parsed = parseOverlayExpandEvent((ev as CustomEvent).detail);
      if (parsed.manualStepped && parsed.round !== null) {
        try { native.pause(); } catch {}
        lastRawRef.current = '';
        poll(true);
        return;
      }
      resetAndPoll();
    };
    if (visible) poll(false);
    const timer = visible ? window.setInterval(() => poll(false), 700) : null;
    window.addEventListener('prts-overlay-expanded', onExpanded);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
    };
  }, [enabled, native, overlayRuntime, visible, progress]);

  useEffect(() => {
    if (prevCompIdRef.current !== compId) {
      prevCompIdRef.current = compId;
      progress.current.handled = '';
      progress.current.synchronized = false;
      setPending(null);
    }
    if (!enabled || !scan) return;
    const next = takeScannedRound(progress.current, scan, round, capture);
    updatePending(progress.current.pending);
    if (next !== null) onRoundRef.current(next);
  }, [capture, compId, enabled, progress, round, scan, setPending]);

  const close = useCallback(() => {
    native?.stop();
    lastPreviewRef.current = '';
    setPreview('');
  }, [native]);

  return useMemo(() => ({
    scan,
    preview,
    pending,
    setPending,
    close,
  }), [scan, preview, pending, setPending, close]);
}

export function RoundSync({
  round,
  progress,
  onRound,
  onSync,
  sync,
}: {
  round: number;
  progress: RefObject<RoundSyncProgress>;
  onRound(round: number): void;
  onSync?(): void;
  sync?: RoundScannerController;
}) {
  const [menu, setMenu] = useState(false);
  const [region, setRegion] = useState<Region | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const native = window.PRTSRound;
  const internal = useRoundScannerSync(round, progress, onRound, !sync);
  const { scan, preview, pending, setPending, close: closeScan } = sync ?? internal;
  const enabled = scan && ['scanning', 'paused', 'permission', 'capturing', 'calibrating'].includes(scan.status);
  const close = () => { closeScan(); setRegion(null); };
  return <>
    <button className="m-auto-round" data-pending={pending !== null} aria-label="回合自动同步设置" title="回合自动同步设置" onClick={() => { onSync?.(); setMenu(true); }}><ScanLine size={14} /><span>{pending ? `识别 R${pending}` : scan?.status === 'paused' ? '同步已暂停' : scan?.status === 'scanning' ? '自动回合' : '回合同步'}</span></button>
    {menu && !preview && <div className="m-modal-backdrop" onClick={() => setMenu(false)}><section className="m-confirm" role="dialog" aria-modal="true" aria-label="回合自动同步" onClick={e => e.stopPropagation()}>
      <button className="m-icon-button m-close" aria-label="关闭同步设置" onClick={() => setMenu(false)}><X size={18} /></button><h2>回合自动同步</h2>
      <p>在游戏对局中开启，框选只含回合数字的小区域。每 0.9 秒低耗检测一次，连续三次一致即同步；侧边抽屉不遮挡回合区时展开也能实时跟进。</p>
      <p className="m-muted">{scan?.message || '回合识别需要屏幕共享，停止同步后自动关闭。'}</p>
      {pending && <button className="m-primary m-wide" onClick={() => { onRound(pending); setPending(null); setMenu(false); }}>确认同步到 R{pending}</button>}
      {enabled ? <div className="m-two-buttons">
        <button className="m-secondary" onClick={close}>停止同步</button>
        {scan.status === 'scanning' && <button className="m-secondary" onClick={() => native?.pause()}>暂停同步</button>}
        {scan.status === 'paused' && <button className="m-primary" onClick={() => { native?.resume(); setMenu(false); }}>继续自动跟进</button>}
      </div>
        : <button className="m-primary m-wide" disabled={!native} onClick={() => { setRegion(null); native?.start(); setMenu(false); }}>开启并框选回合</button>}
      {!native && <small>自动截屏仅在 Android 安装版可用。</small>}
    </section></div>}
    {preview && <div className="m-modal-backdrop m-calibration"><section className="m-confirm" role="dialog" aria-modal="true" aria-label="框选游戏回合数字"><header><strong>框住游戏回合数字，避开计时和金币</strong><button className="m-icon-button" aria-label="取消回合识别" onClick={close}><X size={18} /></button></header>
      <div className="m-capture-preview" onPointerDown={e => {
        const box = e.currentTarget.getBoundingClientRect(); origin.current = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
        e.currentTarget.setPointerCapture(e.pointerId); setRegion(null);
      }} onPointerMove={e => {
        if (!origin.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const box = e.currentTarget.getBoundingClientRect(); const x = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)); const y = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
        setRegion({ left: Math.min(x, origin.current.x), top: Math.min(y, origin.current.y), right: Math.max(x, origin.current.x), bottom: Math.max(y, origin.current.y) });
      }} onPointerUp={() => { origin.current = null; }}>
        <img src={`data:image/jpeg;base64,${preview}`} alt="游戏截图，拖动框选回合数字" draggable={false} />
        {region && <span style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`, width: `${(region.right - region.left) * 100}%`, height: `${(region.bottom - region.top) * 100}%` }} />}
      </div><div className="m-two-buttons"><button className="m-secondary" onClick={close}>取消</button><button className="m-primary" disabled={!region || region.right - region.left < .008 || region.bottom - region.top < .008} onClick={() => {
        if (region) { native?.setRegion(region.left, region.top, region.right, region.bottom); setRegion(null); setMenu(false); }
      }}>用此区域同步</button></div>
    </section></div>}
  </>;
}
