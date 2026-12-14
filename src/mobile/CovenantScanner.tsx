// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScanLine, Square } from 'lucide-react';
import { isOverlayRuntime } from './RoundSync';
import { parseCovenantScan, type CovenantScan } from './covenantScan';

export function useCovenantScanner(
  appliedId: string | undefined,
  onApply: (scan: CovenantScan) => void,
  active = true,
) {
  const [scan, setScan] = useState<CovenantScan | null>(null);
  const [error, setError] = useState('');
  const [docHidden, setDocHidden] = useState(() => typeof document !== 'undefined' && Boolean(document.hidden));
  const lastRawRef = useRef('');
  const lastParsedRef = useRef<CovenantScan | null>(null);
  const native = window.PRTSScan;
  const read = useCallback((force = false) => {
    if (!native) return null;
    try {
      const raw = native.getState();
      if (!force && raw === lastRawRef.current) {
        return lastParsedRef.current;
      }
      lastRawRef.current = raw;
      const result = parseCovenantScan(raw);
      lastParsedRef.current = result;
      setScan(result);
      return result;
    } catch {
      setError('无法读取识别状态，请重新打开助手。');
      return null;
    }
  }, [native]);
  const overlayRuntime = isOverlayRuntime();
  const isScanning = scan?.status === 'scanning' || scan?.status === 'permission';
  const shouldPoll = active || isScanning || overlayRuntime;
  const pollIntervalMs = overlayRuntime && docHidden && !isScanning ? 1400 : (active || isScanning ? 320 : 1000);
  useEffect(() => {
    if (!native) return;
    const poll = (force = false) => {
      if (!force && !overlayRuntime && typeof document !== 'undefined' && document.hidden) return;
      const result = read(force);
      if (result?.status === 'ready' && result.id && result.id !== appliedId) onApply(result);
    };
    const onVisible = () => {
      const hidden = typeof document !== 'undefined' && Boolean(document.hidden);
      setDocHidden(hidden);
      if (!hidden) {
        poll(true);
      }
    };
    const onExpanded = () => {
      poll(true);
    };
    if (shouldPoll) {
      poll(false);
    }
    const timer = shouldPoll ? window.setInterval(() => poll(false), pollIntervalMs) : null;
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [native, read, appliedId, onApply, shouldPoll, overlayRuntime, pollIntervalMs]);
  const control = (action: 'start' | 'stop') => {
    try { setError(''); native?.[action](); read(true); }
    catch { setError('识别操作未完成，请重试。'); }
  };
  const applyPartial = (id: string) => {
    const current = read(true);
    if (current?.id === id && current.status === 'incomplete') onApply(current);
  };
  return {
    scan,
    error,
    control,
    applyPartial,
    available: Boolean(native),
  };
}

export function CovenantScanner({ appliedId, scanner }: { appliedId?: string; scanner: ReturnType<typeof useCovenantScanner> }) {
  const { scan, error, control, applyPartial, available } = scanner;
  const running = scan?.status === 'scanning' || scan?.status === 'permission';
  const targetCount = scan?.targetCount || 26;
  const modePrefix = scan?.modeLabel ? `${scan.modeLabel} ` : '';
  return <section className="m-card m-scan-card">
    <div className="m-scan-toolbar">
      <span>
        {running ? `识别中 · ${modePrefix}${scan?.seenCovenants.length || 0}/${targetCount}` : appliedId ? '本局盟约' : '打开游戏盟约总览'}
      </span>
      <div className="m-scan-actions">
        <button className={appliedId ? 'm-secondary' : 'm-primary'} disabled={!available || running} onClick={() => control('start')}><ScanLine size={15} /> {running ? '识别中' : appliedId ? '重扫' : '识别盟约'}</button>
        {running && <button className="m-secondary" onClick={() => control('stop')}><Square size={14} /> 停止</button>}
      </div>
    </div>
    {error && <p className="m-warning" role="alert">{error}</p>}
    {scan && scan.status !== 'idle' && scan.id !== appliedId && <div role="status" aria-live="polite">
      <p className="m-highlight">{scan.message}</p>
      {!scan.complete && scan.missingCovenants.length > 0 && <details><summary>未确认的盟约</summary><p>{scan.missingCovenants.join('、')}</p></details>}
      {scan.status === 'incomplete' && scan.seenCovenants.length > 0 && <><p className="m-warning">未读全的盟约不会自动视为已确认可用。可重新识别，或先按部分条件查看候选。</p>
        <button className="m-secondary m-wide" onClick={() => applyPartial(scan.id)}>{`先应用已识别结果（受限 ${scan.bannedCovenants.length} 项 · 可下滑补扫）`}</button></>}
    </div>}
  </section>;
}
