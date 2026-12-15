// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ScanLine, X } from 'lucide-react';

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

export interface RoundSyncProgress { id: string; handled: string; synchronized: boolean; pending: number | null }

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

export function readBestNativeLiveRound(eventDetail?: unknown): number | null {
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
  const parsedDetail = parseOverlayExpandEvent(eventDetail);
  if (parsedDetail.round !== null) candidates.push(parsedDetail.round);
  try {
    pushValid(window.PRTSOverlay?.getCurrentRound?.());
  } catch {}
  try {
    const rawCap = window.PRTSCapture?.getState?.();
    if (rawCap) {
      const cap = JSON.parse(rawCap) as { running?: boolean; round?: number; phase?: string };
      // 局末展开事件和悬浮条仍可能携带同一局的末回合。
      if (cap?.running && cap.phase === 'end') return null;
      if (cap?.running && typeof cap.round === 'number' && cap.round >= 1) {
        pushValid(cap.round);
      }
    }
  } catch {}
  try {
    const rawRound = window.PRTSRound?.getState?.();
    if (rawRound) {
      const scan = JSON.parse(rawRound) as { status?: string; round?: number };
      if (scan?.status === 'scanning' && typeof scan.round === 'number' && scan.round >= 1) {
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

export function useRoundScannerSync(
  round: number,
  progress: RefObject<RoundSyncProgress>,
  onRound: (round: number) => void,
  enabled = true,
  compId?: string | null,
): RoundScannerController {
  const [scan, setScan] = useState<RoundScan | null>(null);
  const [preview, setPreview] = useState('');
  const [pending, updatePending] = useState<number | null>(progress.current.pending);
  const [docHidden, setDocHidden] = useState(() => typeof document !== 'undefined' && Boolean(document.hidden));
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
  const isActiveScan = Boolean(
    scan && ['permission', 'capturing', 'calibrating', 'scanning'].includes(scan.status),
  );
  const overlayRuntime = isOverlayRuntime();
  const pollIntervalMs = overlayRuntime && docHidden && !isActiveScan ? 1400 : 700;

  useEffect(() => {
    if (!native || !enabled) return;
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
    const onVisibility = () => {
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      setDocHidden(hidden);
      if (!hidden) {
        resetAndPoll();
      }
    };
    poll(false);
    const timer = window.setInterval(() => poll(false), pollIntervalMs);
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [enabled, native, overlayRuntime, pollIntervalMs, progress]);

  useEffect(() => {
    if (prevCompIdRef.current !== compId) {
      prevCompIdRef.current = compId;
      progress.current.handled = '';
      progress.current.synchronized = false;
      setPending(null);
    }
    if (!enabled || !scan) return;
    if (progress.current.id !== scan.id) {
      progress.current = { id: scan.id, handled: '', synchronized: false, pending: null };
      setPending(null);
    }
    if (scan.status === 'paused' || scan.status === 'stopped' || scan.status === 'idle') {
      setPending(null);
      return;
    }
    if (scan.status !== 'scanning' || scan.round < 1 || scan.round > 15) return;
    const token = `${scan.id}:${scan.sequence}`;
    if (progress.current.handled === token) return;
    progress.current.handled = token;
    if (!progress.current.synchronized || scan.round === round || scan.round === round + 1) {
      onRoundRef.current(scan.round);
      setPending(null);
    } else {
      setPending(scan.round);
    }
    progress.current.synchronized = true;
  }, [compId, enabled, progress, round, scan, setPending]);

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
      {enabled ? <div className="m-two-buttons"><button className="m-secondary" onClick={close}>停止同步</button>{scan.status === 'paused' && <button className="m-primary" onClick={() => { native?.resume(); setMenu(false); }}>继续自动跟进</button>}</div>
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
