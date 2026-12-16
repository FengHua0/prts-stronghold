// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Radio, RefreshCw, Wifi } from 'lucide-react';
import { usePanelVisible } from './usePanelVisible';
import type { MobileCaptureState } from './MobileCapturePanel';
import { copyTextWithFallback } from '../shared/clipboard';
import { encodeQrCode, renderQrSvgPath } from '../shared/qrCode';
import { buildLanCompanionUrl, pickSelectedLanIp } from './webCompanionModel';

export interface MobileLanPayload {
  seq: number;
  at: number;
  hostKind?: string;
  product?: string;
  productName?: string;
  status?: string;
  reportEnded?: boolean;
  guide?: {
    bannedCovenants?: string[];
    bannedOperators?: string[];
    currentRound?: number;
    selectedCompId?: string;
    compTitle?: string;
    paceTip?: string;
    extra?: Record<string, unknown>;
  };
  report?: unknown;
  mobileCapture?: MobileCaptureState | null;
}

export interface MobileLanBridgeState {
  active: boolean;
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  host: string;
  port: number;
  error: string;
  lastSyncAt: number;
  peerProduct: string;
  payload: MobileLanPayload | null;
}

export interface MobileLanHostState {
  enabled: boolean;
  webCompanion: boolean;
  port: number;
  pin: string;
  addresses: string[];
  peerCount: number;
  lastSyncAt: number;
  error: string;
}

declare global {
  interface Window {
    PRTSLanHost?: {
      getState(): string;
      setEnabled(enabled: boolean): string;
      refreshPin(): string;
      openNetworkSettings?(): boolean;
      openHotspotSettings?(): boolean;
      syncGuide(guideJson: string): void;
    };
    PRTSOverlay?: {
      getCurrentRound?(): number;
      updateStrip(round: number, headline: string, detail: string): void;
      updateStripFull?(round: number, tier: number, headline: string, grabHint: string, detail: string): void;
      updateStripV2?(
        round: number, tier: number, prevTier: number, headline: string, grabHint: string,
        progressText: string, banWarning: string, reserved: string, fallbackAdvice: string, detail: string,
      ): void;
      enterStrip(locked: boolean): void;
      setFocusable?(focusable: boolean): void;
      occlusionStatus?(): number;
      openAccessibilitySettings?(): void;
      openAppInfo?(): void;
      stopScreenShare?(): void;
    };
  }
}

function parseLanHostState(raw: string | undefined): MobileLanHostState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MobileLanHostState>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      enabled: Boolean(parsed.enabled),
      webCompanion: parsed.webCompanion === true,
      port: typeof parsed.port === 'number' && Number.isFinite(parsed.port) ? parsed.port : 39527,
      pin: typeof parsed.pin === 'string' ? parsed.pin : '',
      addresses: Array.isArray(parsed.addresses) ? parsed.addresses.filter((x): x is string => typeof x === 'string') : [],
      peerCount: typeof parsed.peerCount === 'number' && Number.isFinite(parsed.peerCount) ? parsed.peerCount : 0,
      lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : 0,
      error: typeof parsed.error === 'string' ? parsed.error : '',
    };
  } catch {
    return null;
  }
}

function textTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    const field = el as HTMLInputElement | HTMLTextAreaElement;
    return !field.disabled && !field.readOnly && !field.matches(':disabled')
      && (el.tagName === 'TEXTAREA' || ['text', 'search', 'tel', 'url', 'email', 'password', 'number'].includes(field.type));
  }
  return el.isContentEditable || Boolean(el.closest('[contenteditable]:not([contenteditable="false"])'));
}

export function listenForOverlayInput(doc: Document, setFocusable: (value: boolean) => void) {
  const down = (event: Event) => setFocusable(textTarget(event.target));
  const focus = (event: FocusEvent) => { if (textTarget(event.target)) setFocusable(true); };
  const blur = (event: FocusEvent) => {
    if (textTarget(event.target) && !textTarget(event.relatedTarget)) setFocusable(false);
  };
  const cancel = () => { if (!textTarget(doc.activeElement)) setFocusable(false); };
  doc.addEventListener('pointerdown', down, true);
  doc.addEventListener('touchstart', down, { capture: true, passive: true });
  doc.addEventListener('pointercancel', cancel, true);
  doc.addEventListener('touchcancel', cancel, true);
  doc.addEventListener('focusin', focus, true);
  doc.addEventListener('focusout', blur, true);
  return () => {
    doc.removeEventListener('pointerdown', down, true);
    doc.removeEventListener('touchstart', down, true);
    doc.removeEventListener('pointercancel', cancel, true);
    doc.removeEventListener('touchcancel', cancel, true);
    doc.removeEventListener('focusin', focus, true);
    doc.removeEventListener('focusout', blur, true);
    setFocusable(false);
  };
}

export function useOverlayInputFocus(overlay: boolean) {
  useEffect(() => {
    if (!overlay || !window.PRTSOverlay?.setFocusable) return;
    return listenForOverlayInput(document, value => window.PRTSOverlay?.setFocusable?.(value));
  }, [overlay]);
}

export function useMobileLanHost() {
  const bridge = typeof window !== 'undefined' ? window.PRTSLanHost : undefined;
  const [initialRaw] = useState(() => {
    if (!bridge) return '';
    try { return bridge.getState() || ''; } catch { return ''; }
  });
  const [hostState, setHostState] = useState<MobileLanHostState | null>(() => parseLanHostState(initialRaw));
  const lastRawRef = useRef(initialRaw);
  const lastGuideJsonRef = useRef('');
  const hostActive = Boolean(hostState?.enabled);
  const visible = usePanelVisible();

  const poll = useCallback((force = false) => {
    if (!bridge) return;
    if (!force && document.hidden) return;
    try {
      const raw = bridge.getState();
      if (!force && (!raw || raw === lastRawRef.current)) return;
      lastRawRef.current = raw;
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
    } catch {
      // ignore bridge parse error
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge || !visible) return;
    poll(false);
    if (!hostActive) return;
    const timer = window.setInterval(() => poll(false), 1000);
    return () => window.clearInterval(timer);
  }, [bridge, poll, hostActive, visible]);

  const setEnabled = useCallback((enabled: boolean) => {
    if (!bridge) return null;
    try {
      if (enabled) lastGuideJsonRef.current = '';
      const raw = bridge.setEnabled(enabled);
      lastRawRef.current = raw || '';
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
      return next;
    } catch {
      return null;
    }
  }, [bridge]);

  const refreshPin = useCallback(() => {
    if (!bridge) return null;
    try {
      const raw = bridge.refreshPin();
      lastRawRef.current = raw || '';
      const next = parseLanHostState(raw);
      if (next) setHostState(next);
      return next;
    } catch {
      return null;
    }
  }, [bridge]);

  const syncGuide = useCallback((guide: {
    bannedCovenants?: string[];
    currentRound?: number;
    selectedCompId?: string;
    compTitle?: string;
    paceTip?: string;
  }) => {
    if (!bridge) return;
    const payload = JSON.stringify({
      bannedCovenants: Array.isArray(guide.bannedCovenants) ? guide.bannedCovenants : [],
      currentRound: typeof guide.currentRound === 'number' && Number.isFinite(guide.currentRound)
        ? Math.max(1, Math.min(15, Math.trunc(guide.currentRound)))
        : 1,
      selectedCompId: guide.selectedCompId ?? '',
      compTitle: guide.compTitle ?? '',
      paceTip: guide.paceTip ?? '',
    });
    if (payload === lastGuideJsonRef.current) return;
    lastGuideJsonRef.current = payload;
    try {
      bridge.syncGuide(payload);
    } catch {
      // ignore bridge write error
    }
  }, [bridge]);

  return {
    hostState,
    supported: Boolean(bridge),
    setEnabled,
    refreshPin,
    syncGuide,
    poll,
  };
}

export function MobileLanPanel({
  sharedHost: host, hostSupported, onToggleHost, onRefreshHostPin, defaultExpanded = false,
}: {
  sharedHost: MobileLanHostState | null;
  hostSupported: boolean;
  onToggleHost: (enabled: boolean) => MobileLanHostState | null;
  onRefreshHostPin: () => MobileLanHostState | null;
  defaultExpanded?: boolean;
}) {
  const [selected, setSelected] = useState('');
  const [feedback, setFeedback] = useState('');
  const [expanded, setExpanded] = useState(defaultExpanded);
  const ip = pickSelectedLanIp(host?.addresses ?? [], selected);
  const url = useMemo(() => {
    if (!expanded || !host?.enabled || !host.webCompanion || !ip || !/^\d{4}$/.test(host.pin)) return '';
    const link = new URL(buildLanCompanionUrl(ip, host.port, host.pin));
    link.pathname = '/companion';
    return link.href;
  }, [expanded, host?.enabled, host?.webCompanion, host?.port, host?.pin, ip]);
  const qr = useMemo(() => url ? renderQrSvgPath(encodeQrCode(url, 'M').modules, 4) : null, [url]);
  useEffect(() => setFeedback(''), [url]);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  if (!hostSupported) return null;
  const enabled = Boolean(host?.enabled);
  const toggle = () => {
    if (!onToggleHost(!enabled)) setFeedback('主机状态更新失败，请重试');
  };
  const bridge = typeof window !== 'undefined' ? window.PRTSLanHost : undefined;
  const openSettings = (kind: 'wifi' | 'hotspot') => {
    try {
      if (kind === 'wifi' ? bridge?.openNetworkSettings?.() : bridge?.openHotspotSettings?.()) return;
    } catch { /* 系统设置不可用 */ }
    setFeedback(`请在系统设置中打开${kind === 'wifi' ? ' Wi-Fi' : '个人热点'}`);
  };
  return (
    <section className="m-lan-web-host">
      {!defaultExpanded && (
        <button type="button" className="m-secondary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Wifi size={15} />无线网页副屏主机{enabled && ` · 已连 ${host?.peerCount} 台`}
        </button>
      )}
      {expanded && <>
        <div className={`m-lan-host-status${enabled ? ' is-active' : ''}`}>
          <strong className="m-lan-host-status-title">
            <Wifi size={15} />
            <span>{enabled ? `已连接 ${host?.peerCount} 台` : '主机未开启'}</span>
          </strong>
          {(host?.webCompanion || enabled) && (
            <button type="button" className={`${enabled ? 'm-secondary' : 'm-primary'} m-lan-host-toggle-btn`} onClick={toggle}>
              {enabled ? '关闭主机' : '开启主机'}
            </button>
          )}
        </div>
        {host?.error && <div className="m-warning" role="alert">{host.error}</div>}
        {!host?.webCompanion ? (
          <div className="m-muted">{host ? '当前安装版本不支持无线网页副屏主机。' : '暂时无法读取主机状态。'}</div>
        ) : <>
          {enabled && !ip ? (
            <div className="m-warning">
              <strong>未找到局域网地址</strong>
              <div>① 两台设备连接同一 Wi-Fi，或开启手机个人热点并让另一台设备连接。</div>
              <div>② 返回本页，副屏地址会自动刷新。</div>
              <div className="m-lan-ip-list">
                {bridge?.openNetworkSettings && <button className="m-secondary" type="button"
                  onClick={() => openSettings('wifi')}><Wifi size={14} />Wi-Fi 设置</button>}
                {bridge?.openHotspotSettings && <button className="m-secondary" type="button"
                  onClick={() => openSettings('hotspot')}><Radio size={14} />个人热点设置</button>}
              </div>
            </div>
          ) : <div className="m-muted">另一台设备连同一 Wi-Fi，用微信或浏览器扫码查看本机对局。</div>}
          {qr && <div className="m-lan-qr-layout">
            <svg className="m-lan-qr" role="img" aria-label={`无线网页副屏二维码：${url}`}
              viewBox={`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`} shapeRendering="crispEdges">
              <rect width="100%" height="100%" fill="white" />
              <path fill="black" d={qr.pathData} />
            </svg>
            <div className="m-lan-host-addr-col">
              {host.addresses.length > 1 && (
                <div className="m-lan-ip-list" role="group" aria-label="选择主机地址">
                  {host.addresses.map(addr => (
                    <button key={addr} type="button" className="m-secondary m-lan-ip-btn"
                      aria-pressed={ip === addr} onClick={() => setSelected(addr)}>
                      {ip === addr && <Check size={12} />}{addr}
                    </button>
                  ))}
                </div>
              )}
              <code className="m-lan-link">{url}</code>
              <button type="button" className="m-secondary" onClick={async () => {
                setFeedback(await copyTextWithFallback(url) ? '链接已复制' : '复制失败，请长按链接复制');
              }}><Copy size={14} />复制链接</button>
              <button type="button" className="m-secondary" onClick={() => {
                if (!onRefreshHostPin()) setFeedback('换码失败，请重试');
              }}><RefreshCw size={14} />换配对码</button>
            </div>
          </div>}
        </>}
        {feedback && <div className="m-muted" role="status">{feedback}</div>}
      </>}
    </section>
  );
}
