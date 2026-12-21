// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Globe,
  Link2,
  Lock,
  Palette,
  QrCode,
  Radio,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { BattleReportExportDialog } from '../desktop/BattleReportExportDialog';
import { isCombatRound, summarizeBattleReport, type ReportSummary } from '../desktop/battleReportExport';
import type { BattleReport } from '../desktop/battleReportData';
import {
  applyDesktopTheme,
  readDesktopTheme,
  subscribeDesktopTheme,
  TERMINAL_THEMES,
  type DesktopThemeId,
} from '../desktop/desktopTheme';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import {
  applyFontScale,
  FONT_SCALES,
  readFontScale,
  subscribeFontScale,
  type FontScaleId,
} from '../shared/fontScale';
import { FALLBACK_API_BASE, PLAZA_WEB_DEFAULT_ORIGIN, PRIMARY_API_BASE } from '../shared/prtsEndpoints';
import { decryptCompanionFrameWeb } from './cloudCompanionCrypto';
import type { MobileLanBridgeState, MobileLanPayload } from './MobileLanPanel';
import { MobileSecondScreen } from './MobileSecondScreen';
import {
  DEFAULT_COMPANION_PORT,
  WEB_COMPANION_ORIENT_KEY,
  buildCloudCompanionUrl,
  cloudPollDelayMs,
  extractCloudCompanionCredentials,
  extractInitialWebPin,
  isSecondScreenActive,
  normalizeCompanionOrientation,
  normalizePinDigits,
  parseLanCompanionInput,
  readGuideExtraTheme,
  resolveCompanionStageLayout,
  toggleCompanionOrientation,
  type CloudCompanionCredentials,
  type WebCompanionOrientationMode,
} from './webCompanionModel';
import '../desktop/desktop.css';
import '../desktop/battleReports.css';
import '../desktop/closureTheme.css';
import '../desktop/terminalThemes.css';
import './mobile.css';
import './telemetryMobile.css';
import './mobileClosureTheme.css';
import './mobileTerminalThemes.css';
import './webCompanion.css';

declare const __PRODUCT_MODE__: 'full' | 'telemetry';

const PIN_SESSION_KEY = 'prts-web-companion-pin-v1';
const CLOUD_SESSION_KEY = 'prts-cloud-companion-cred-v1';
const CLOUD_PEER_ID_SESSION_KEY = 'prts-cloud-companion-peer-v1';
const THEME_OVERRIDE_SESSION_KEY = 'prts-web-companion-theme-override-v1';
const CLOUD_API_BASES = [PRIMARY_API_BASE, FALLBACK_API_BASE] as const;
const CLOUD_WS_BASE = PRIMARY_API_BASE.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
const CLOUD_WS_CONNECT_TIMEOUT_MS = 3500;
const CLOUD_HTTP_TIMEOUT_MS = 4200;

function disconnectCloudPeer(base: string, roomId: string, peerId: string, signal?: AbortSignal) {
  return fetch(`${base}/v1/companion/room/${encodeURIComponent(roomId)}/disconnect?peer=${encodeURIComponent(peerId)}`, {
    method: 'POST', cache: 'no-store', keepalive: !signal, signal,
  });
}

function getOrCreateCloudPeerId(): string {
  const existing = safeSessionGet(CLOUD_PEER_ID_SESSION_KEY);
  if (/^[0-9a-f]{32}$/.test(existing)) return existing;
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  safeSessionSet(CLOUD_PEER_ID_SESSION_KEY, hex);
  return hex;
}

function scrubHashFromLocation(): void {
  try {
    if (typeof window === 'undefined' || !window.location.hash) return;
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch {
    // ignore history errors in restricted WebViews
  }
}

const ORIENTATION_OPTIONS: readonly {
  id: WebCompanionOrientationMode;
  label: string;
  sub: string;
}[] = [
  { id: 'landscape', label: '横屏', sub: '默认横握' },
  { id: 'landscape-ccw', label: '反向横屏', sub: '翻转180°' },
  { id: 'portrait', label: '竖屏', sub: '单手浏览' },
];

function safeSessionGet(key: string): string {
  try {
    return typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(key) || '') : '';
  } catch {
    return '';
  }
}

function safeSessionSet(key: string, value: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // ignore private browsing storage errors
  }
}

function safeOrientationGet(): WebCompanionOrientationMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(WEB_COMPANION_ORIENT_KEY);
      if (stored) return normalizeCompanionOrientation(stored);
    }
  } catch {
    // fall back to sessionStorage when localStorage is blocked
  }
  return normalizeCompanionOrientation(safeSessionGet(WEB_COMPANION_ORIENT_KEY));
}

function safeOrientationSet(mode: WebCompanionOrientationMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WEB_COMPANION_ORIENT_KEY, mode);
    }
  } catch {
    // fall back to sessionStorage when localStorage is blocked
  }
  safeSessionSet(WEB_COMPANION_ORIENT_KEY, mode);
}

function readViewportSize(): { vw: number; vh: number } {
  if (typeof window === 'undefined') return { vw: 844, vh: 390 };
  const vw = Math.max(1, Math.round(window.innerWidth || document.documentElement.clientWidth || 1));
  const vh = Math.max(1, Math.round(window.innerHeight || document.documentElement.clientHeight || 1));
  return { vw, vh };
}

function resolveInitialEndpoint(): { origin: string; host: string; port: number } {
  const sp = new URLSearchParams(window.location.search);
  const hostOverride = sp.get('host') || sp.get('target') || '';
  const parsedOverride = hostOverride ? parseLanCompanionInput(hostOverride) : null;
  if (parsedOverride) {
    const [h, p] = parsedOverride.hostPort.split(':');
    const portNum = Number(p) || DEFAULT_COMPANION_PORT;
    return {
      origin: `http://${h}:${portNum}`,
      host: h,
      port: portNum,
    };
  }
  const host = window.location.hostname || '127.0.0.1';
  const port = Number(window.location.port) || (window.location.protocol === 'https:' ? 443 : 80);
  return {
    origin: window.location.origin,
    host,
    port,
  };
}

export default function WebCompanionApp() {
  const endpoint = useMemo(resolveInitialEndpoint, []);
  const isCloudOrigin = useMemo(
    () => typeof window !== 'undefined' && !window.__PRTS_LAN_WEB__
      && window.location.pathname.replace(/\/+$/, '') === '/companion',
    [],
  );
  const hasExplicitLanHostOverride = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const sp = new URLSearchParams(window.location.search);
    return Boolean((sp.get('host') || sp.get('target') || '').trim());
  }, []);
  const showLanPinForm = !isCloudOrigin || hasExplicitLanHostOverride;
  const initialCloudCreds = useMemo(
    () => extractCloudCompanionCredentials(window.location.hash, safeSessionGet(CLOUD_SESSION_KEY)),
    [],
  );
  const initialPin = useMemo(
    () => (initialCloudCreds ? '' : extractInitialWebPin(window.location.search, window.location.hash, safeSessionGet(PIN_SESSION_KEY))),
    [initialCloudCreds],
  );

  const [pinInput, setPinInput] = useState<string>(initialPin);
  const [cloudLinkInput, setCloudLinkInput] = useState<string>('');
  const [activePin, setActivePin] = useState<string>(initialPin);
  const [activeCloudCreds, setActiveCloudCreds] = useState<CloudCompanionCredentials | null>(initialCloudCreds);
  const [cloudTransport, setCloudTransport] = useState<'ws' | 'http'>('ws');
  const [cloudWaitingRoom, setCloudWaitingRoom] = useState<boolean>(false);
  const [active, setActive] = useState<boolean>(() => Boolean(initialCloudCreds || initialPin));
  const [lan, setLan] = useState<MobileLanBridgeState>(() => ({
    active: Boolean(initialCloudCreds || initialPin),
    status: initialCloudCreds || initialPin ? 'connecting' : 'idle',
    host: initialCloudCreds ? '跨网加密 · 实时' : endpoint.host,
    port: initialCloudCreds ? 443 : endpoint.port,
    error: '',
    lastSyncAt: 0,
    peerProduct: '',
    payload: null,
  }));
  const [exportedReport, setExportedReport] = useState<ReportSummary | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [themeId, setThemeId] = useState<DesktopThemeId>(readDesktopTheme);
  const [fontScale, setFontScale] = useState<FontScaleId>(readFontScale);
  const [followHostTheme, setFollowHostTheme] = useState<boolean>(() => safeSessionGet(THEME_OVERRIDE_SESSION_KEY) !== '1');
  const [orientationMode, setOrientationMode] = useState<WebCompanionOrientationMode>(safeOrientationGet);
  const [viewport, setViewport] = useState<{ vw: number; vh: number }>(readViewportSize);

  const inFlightRef = useRef(false);
  const hasConnectedRef = useRef(false);
  const latestPayloadRef = useRef<MobileLanPayload | null>(null);
  const latestSeqRef = useRef<number | null>(null);
  const latestAtRef = useRef<number | null>(null);
  const cloudLastFrameSeqRef = useRef<number>(0);
  const cloudHasPayloadRef = useRef<boolean>(false);
  const cloudTransportRef = useRef<'ws' | 'http'>('ws');
  const cloudBaseIndexRef = useRef<number>(0);
  const cloudWsRef = useRef<WebSocket | null>(null);
  const followHostThemeRef = useRef(followHostTheme);
  followHostThemeRef.current = followHostTheme;

  useEffect(() => subscribeDesktopTheme(setThemeId), []);
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEscapeLayer(appearanceOpen, ESCAPE_PRIORITY.POPOVER, () => setAppearanceOpen(false));

  useEffect(() => {
    document.title = `${PRODUCT_BRAND.shortName} · 无线网页副屏`;
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-wc-active', 'true');
    return () => {
      document.documentElement.removeAttribute('data-wc-active');
    };
  }, []);

  useEffect(() => {
    let rafId: number | null = null;
    const syncViewport = () => {
      const next = readViewportSize();
      setViewport(prev => (prev.vw === next.vw && prev.vh === next.vh ? prev : next));
    };
    const onResize = () => {
      syncViewport();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncViewport();
      });
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    syncViewport();
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, []);

  // Keep mobile / tablet screen awake when supported by browser context
  useEffect(() => {
    if (!active || lan.status !== 'connected') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
    };
    if (!nav.wakeLock?.request) return;
    let sentinel: { release(): Promise<void> } | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (cancelled || document.hidden || sentinel) return;
      try {
        sentinel = await nav.wakeLock!.request('screen');
      } catch {
        sentinel = null;
      }
    };
    void acquire();

    const onVisibility = () => {
      if (document.hidden) {
        sentinel = null;
      } else {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      void sentinel?.release?.().catch(() => {});
    };
  }, [active, lan.status]);

  const clearPinFromUrl = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      let changed = false;
      for (const key of ['pin', 'p']) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      }
      if (url.hash) {
        const cleanHash = url.hash.replace(/^#/, '').trim();
        if (/^\d{4}$/.test(cleanHash)) {
          url.hash = '';
          changed = true;
        } else {
          const hp = new URLSearchParams(cleanHash);
          if (hp.has('pin') || hp.has('p')) {
            hp.delete('pin');
            hp.delete('p');
            const nextHash = hp.toString();
            url.hash = nextHash ? `#${nextHash}` : '';
            changed = true;
          }
        }
      }
      if (changed) {
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore history errors in restricted WebViews
    }
  }, []);

  const syncPinToUrlAndSession = useCallback((validPin: string) => {
    safeSessionSet(PIN_SESSION_KEY, validPin);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('pin') !== validPin) {
        url.searchParams.set('pin', validPin);
        url.searchParams.delete('p');
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // ignore history errors in restricted WebViews
    }
  }, []);

  const connectWithCloudCredentials = useCallback((creds: CloudCompanionCredentials) => {
    if (typeof window !== 'undefined' && !globalThis.crypto?.subtle) {
      const httpsTarget = buildCloudCompanionUrl(PLAZA_WEB_DEFAULT_ORIGIN, creds.roomId, creds.keyBase64Url);
      if (httpsTarget) {
        window.location.assign(httpsTarget);
        return;
      }
    }
    safeSessionSet(CLOUD_SESSION_KEY, JSON.stringify(creds));
    scrubHashFromLocation();
    hasConnectedRef.current = false;
    latestPayloadRef.current = null;
    latestSeqRef.current = null;
    latestAtRef.current = null;
    cloudLastFrameSeqRef.current = 0;
    cloudHasPayloadRef.current = false;
    cloudTransportRef.current = 'ws';
    setCloudTransport('ws');
    setCloudWaitingRoom(false);
    setActivePin('');
    setCloudLinkInput('');
    setActiveCloudCreds(creds);
    setActive(true);
    setLan({
      active: true,
      status: 'connecting',
      host: '跨网加密 · 实时',
      port: 443,
      error: '',
      lastSyncAt: 0,
      peerProduct: '',
      payload: null,
    });
  }, []);

  const connectWithCloudLink = useCallback((rawLink: string) => {
    const creds = extractCloudCompanionCredentials(rawLink);
    if (!creds) {
      setLan(prev => ({
        ...prev,
        active: false,
        status: 'error',
        error: '无法识别跨网加密副屏链接（请粘贴电脑端复制的完整 #room=...&k=... 链接）',
      }));
      return false;
    }
    connectWithCloudCredentials(creds);
    return true;
  }, [connectWithCloudCredentials]);

  // Persist initial hash credentials to sessionStorage and wipe plaintext #room=&k= from address bar
  useEffect(() => {
    const fromHash = extractCloudCompanionCredentials(window.location.hash);
    if (fromHash) {
      safeSessionSet(CLOUD_SESSION_KEY, JSON.stringify(fromHash));
      scrubHashFromLocation();
    }
    const onHashChange = () => {
      const next = extractCloudCompanionCredentials(window.location.hash);
      if (next) {
        connectWithCloudCredentials(next);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [connectWithCloudCredentials]);

  const connectWithPin = useCallback((rawPin: string) => {
    const cloudFromInput = extractCloudCompanionCredentials(rawPin);
    if (cloudFromInput) {
      connectWithCloudCredentials(cloudFromInput);
      return;
    }
    const clean = normalizePinDigits(rawPin);
    if (!clean) {
      setLan(prev => ({
        ...prev,
        active: false,
        status: 'error',
        error: '请输入主机显示的 4 位数字配对码',
      }));
      return;
    }
    safeSessionSet(CLOUD_SESSION_KEY, '');
    setActiveCloudCreds(null);
    setCloudWaitingRoom(false);
    setPinInput(clean);
    setActivePin(clean);
    setActive(true);
    setLan(prev => ({
      ...prev,
      active: true,
      host: endpoint.host,
      port: endpoint.port,
      status: prev.payload ? 'reconnecting' : 'connecting',
      error: '',
    }));
  }, [connectWithCloudCredentials, endpoint.host, endpoint.port]);

  const disconnect = useCallback(() => {
    const pinToDisconnect = activePin;
    const cloudToDisconnect = activeCloudCreds;
    setActive(false);
    setActivePin('');
    setActiveCloudCreds(null);
    setCloudWaitingRoom(false);
    hasConnectedRef.current = false;
    latestPayloadRef.current = null;
    latestSeqRef.current = null;
    latestAtRef.current = null;
    cloudLastFrameSeqRef.current = 0;
    cloudHasPayloadRef.current = false;
    setAppearanceOpen(false);
    if (cloudWsRef.current) {
      try {
        cloudWsRef.current.close();
      } catch {
        // ignore close errors
      }
      cloudWsRef.current = null;
    }
    safeSessionSet(CLOUD_SESSION_KEY, '');
    scrubHashFromLocation();
    setLan(prev => ({
      ...prev,
      active: false,
      host: isCloudOrigin ? '跨网加密 · 实时' : endpoint.host,
      port: isCloudOrigin ? 443 : endpoint.port,
      status: 'idle',
      error: '',
      payload: null,
    }));
    if (cloudToDisconnect) {
      const peerId = getOrCreateCloudPeerId();
      const base = CLOUD_API_BASES[cloudBaseIndexRef.current] || PRIMARY_API_BASE;
      void disconnectCloudPeer(base, cloudToDisconnect.roomId, peerId).catch(() => {});
    } else if (pinToDisconnect) {
      void fetch(`${endpoint.origin}/api/v1/disconnect?pin=${encodeURIComponent(pinToDisconnect)}`, {
        method: 'GET',
        cache: 'no-store',
        keepalive: true,
      }).catch(() => {});
    }
  }, [activeCloudCreds, activePin, endpoint.host, endpoint.origin, endpoint.port, isCloudOrigin]);

  // Cross-network E2EE receiver: WS primary channel (3.5s connect budget) -> HTTPS binary polling fallback
  useEffect(() => {
    if (!active || !activeCloudCreds) return;
    let disposed = false;
    const creds = activeCloudCreds;
    const peerId = getOrCreateCloudPeerId();
    let ws: WebSocket | null = null;
    let wsConnectTimer: number | null = null;
    let httpTimer: number | null = null;
    let httpActive = false;
    let httpRequest: AbortController | null = null;
    let lastPollAt = 0;
    let retryWsAt = 0;
    let httpFailures = 0;
    let decryptFailures = 0;
    let frameQueue: Promise<void> = Promise.resolve();

    const clearWsTimer = () => {
      if (wsConnectTimer !== null) {
        window.clearTimeout(wsConnectTimer);
        wsConnectTimer = null;
      }
    };

    const scheduleHttp = () => {
      if (disposed || !httpActive) return;
      if (httpTimer !== null) window.clearTimeout(httpTimer);
      httpTimer = window.setTimeout(() => {
        httpTimer = null;
        void pollHttpOnce();
      }, cloudPollDelayMs(document.hidden, httpFailures, lastPollAt, Date.now()));
    };

    const enqueueBinaryFrame = (rawBuf: ArrayBuffer | Uint8Array) => {
      frameQueue = frameQueue.then(async () => {
        if (disposed) return;
        try {
          const { frameSeq, payload } = await decryptCompanionFrameWeb<MobileLanPayload>(
            rawBuf,
            creds.roomId,
            creds.keyBase64Url,
          );
          if (disposed) return;
          if (frameSeq <= cloudLastFrameSeqRef.current) {
            return;
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('INVALID_COMPANION_PAYLOAD');
          }

          cloudLastFrameSeqRef.current = frameSeq;
          decryptFailures = 0;
          httpFailures = 0;
          cloudHasPayloadRef.current = true;
          hasConnectedRef.current = true;
          latestPayloadRef.current = payload;
          setCloudWaitingRoom(false);

          if (followHostThemeRef.current) {
            const hostTheme = readGuideExtraTheme(payload.guide);
            if (hostTheme) {
              setThemeId(applyDesktopTheme(hostTheme));
            }
          }

          setLan({
            active: true,
            status: 'connected',
            host: cloudTransportRef.current === 'ws' ? '跨网加密 · 实时' : '跨网加密 · HTTPS',
            port: 443,
            error: '',
            lastSyncAt: Date.now(),
            peerProduct: payload.productName || '',
            payload,
          });
        } catch (err) {
          if (disposed) return;
          const errCode = err instanceof Error ? err.message : '';
          if (errCode === 'WEBCRYPTO_UNAVAILABLE' || errCode === 'DECOMPRESSION_STREAM_UNAVAILABLE') {
            safeSessionSet(CLOUD_SESSION_KEY, '');
            setCloudWaitingRoom(false);
            setActiveCloudCreds(null);
            setActive(false);
            setLan(prev => ({
              ...prev,
              active: false,
              status: 'error',
              error: errCode === 'WEBCRYPTO_UNAVAILABLE'
                ? '当前非 HTTPS 安全上下文无法启用端到端解密，请直接扫码打开 https://plaza.prts325.top/companion'
                : '当前浏览器版本过旧（缺少流式解压支持），请使用系统自带 Safari / Chrome 现代浏览器打开',
              payload: null,
            }));
            return;
          }
          decryptFailures += 1;
          if (!cloudHasPayloadRef.current && decryptFailures >= 2) {
            safeSessionSet(CLOUD_SESSION_KEY, '');
            setCloudWaitingRoom(false);
            setActiveCloudCreds(null);
            setActive(false);
            setLan(prev => ({
              ...prev,
              active: false,
              status: 'error',
              error: '端到端密钥校验失败或电脑端已换码重置，请重新扫电脑端最新二维码',
              payload: null,
            }));
          }
        }
      });
    };

    const stopForClosedRoom = () => {
      if (disposed) return;
      disposed = true;
      httpActive = false;
      clearWsTimer();
      if (httpTimer !== null) {
        window.clearTimeout(httpTimer);
        httpTimer = null;
      }
      safeSessionSet(CLOUD_SESSION_KEY, '');
      setCloudWaitingRoom(false);
      setActiveCloudCreds(null);
      setActive(false);
      setLan(prev => ({
        ...prev,
        active: false,
        status: 'error',
        error: '电脑端已停止跨网副屏或已重置密钥换码，请重新扫电脑端最新二维码',
        payload: null,
      }));
    };

    const stopForRoomFull = () => {
      if (disposed) return;
      disposed = true;
      httpActive = false;
      clearWsTimer();
      if (httpTimer !== null) {
        window.clearTimeout(httpTimer);
        httpTimer = null;
      }
      setCloudWaitingRoom(false);
      setActive(false);
      setLan(prev => ({
        ...prev,
        active: false,
        status: 'error',
        error: '当前加密房间已达 2 台副屏上限，请先断开其他闲置副屏或让电脑端重置密钥',
      }));
    };

    const pollHttpOnce = async () => {
      if (disposed || !httpActive) return;
      if (!document.hidden && Date.now() >= retryWsAt && typeof WebSocket === 'function') {
        // 中继分开计算 HTTP 和 WS 席位，先释放自己的 HTTP 席位再重连。
        httpActive = false;
        const controller = httpRequest = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), CLOUD_HTTP_TIMEOUT_MS);
        await disconnectCloudPeer(CLOUD_API_BASES[cloudBaseIndexRef.current], creds.roomId, peerId, controller.signal).catch(() => {});
        window.clearTimeout(timeout);
        httpRequest = null;
        if (!disposed) connectWs();
        return;
      }
      try {
        const startIdx = cloudBaseIndexRef.current % CLOUD_API_BASES.length;
        for (let attempt = 0; attempt < CLOUD_API_BASES.length; attempt++) {
          if (disposed || !httpActive) return;
          const candidateIdx = (startIdx + attempt) % CLOUD_API_BASES.length;
          const base = CLOUD_API_BASES[candidateIdx];
          const controller = httpRequest = new AbortController();
          const timeout = window.setTimeout(() => controller.abort(), CLOUD_HTTP_TIMEOUT_MS);
          try {
            const url = `${base}/v1/companion/room/${encodeURIComponent(creds.roomId)}/frame?since=${cloudLastFrameSeqRef.current}&peer=${encodeURIComponent(peerId)}`;
            const res = await fetch(url, {
              method: 'GET',
              cache: 'no-store',
              signal: controller.signal,
            });
            if (disposed || !httpActive) return;

            if (res.status === 204) {
              cloudBaseIndexRef.current = candidateIdx;
              httpFailures = 0;
              const roomStatus = (res.headers.get('X-PRTS-Room-Status') || '').toLowerCase();
              const remoteSeqRaw = res.headers.get('X-PRTS-Frame-Seq');
              const remoteSeq = remoteSeqRaw !== null ? Number(remoteSeqRaw) : cloudLastFrameSeqRef.current;
              if (
                roomStatus === 'closed'
                || (cloudHasPayloadRef.current && (roomStatus === 'waiting' || (Number.isFinite(remoteSeq) && remoteSeq < cloudLastFrameSeqRef.current)))
              ) {
                stopForClosedRoom();
                return;
              }
              if (!cloudHasPayloadRef.current) {
                setCloudWaitingRoom(true);
                setLan(prev => ({
                  ...prev,
                  active: true,
                  status: 'connecting',
                  host: '跨网加密 · HTTPS',
                  port: 443,
                  error: '',
                }));
              } else {
                setLan(prev => ({
                  ...prev,
                  active: true,
                  status: 'connected',
                  host: '跨网加密 · HTTPS',
                  port: 443,
                  error: '',
                }));
              }
              return;
            }

            if (res.status === 200) {
              cloudBaseIndexRef.current = candidateIdx;
              const buf = await res.arrayBuffer();
              if (disposed || !httpActive) return;
              httpFailures = 0;
              enqueueBinaryFrame(buf);
              return;
            }

            if (res.status === 400) {
              httpActive = false;
              safeSessionSet(CLOUD_SESSION_KEY, '');
              setCloudWaitingRoom(false);
              setActiveCloudCreds(null);
              setActive(false);
              setLan(prev => ({
                ...prev,
                active: false,
                status: 'error',
                error: '加密房间链接无效，请重新扫码接入',
                payload: null,
              }));
              return;
            }

            if (res.status === 410) {
              stopForClosedRoom();
              return;
            }

            if (res.status === 404) {
              cloudBaseIndexRef.current = candidateIdx;
              httpFailures += 1;
              if (!cloudHasPayloadRef.current) {
                setCloudWaitingRoom(true);
                setLan(prev => ({
                  ...prev,
                  active: true,
                  status: 'connecting',
                  error: '',
                }));
              } else {
                setLan(prev => ({
                  ...prev,
                  active: true,
                  status: 'reconnecting',
                  error: '电脑端暂停推送或网络切换中，正在自动重连…',
                }));
              }
              return;
            }

            if (res.status === 429) {
              stopForRoomFull();
              return;
            }
          } catch {
            // 当前线路失败，继续尝试另一条。
          } finally {
            window.clearTimeout(timeout);
          }
        }

        if (disposed || !httpActive) return;
        httpFailures += 1;
        if (cloudHasPayloadRef.current || httpFailures >= 3) {
          setLan(prev => ({
            ...prev,
            active: true,
            status: 'reconnecting',
            error: '跨网中继网络波动，正在自动切换线路重连…',
          }));
        }
      } finally {
        httpRequest = null;
        lastPollAt = Date.now();
        scheduleHttp();
      }
    };

    const startHttpPolling = () => {
      if (disposed || httpActive) return;
      httpActive = true;
      retryWsAt = Date.now() + 60_000;
      cloudTransportRef.current = 'http';
      setCloudTransport('http');
      scheduleHttp();
    };

    const fallbackToHttp = () => {
      if (disposed || httpActive) return;
      clearWsTimer();
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        if (cloudWsRef.current === ws) cloudWsRef.current = null;
        ws = null;
      }
      if (cloudHasPayloadRef.current) {
        setLan(prev => ({
          ...prev,
          active: true,
          status: 'reconnecting',
          error: '实时通道受限，已自动切入 HTTPS 兼容通道…',
        }));
      }
      startHttpPolling();
    };

    function connectWs() {
      const recovering = cloudTransportRef.current === 'http';
      try {
        const wsUrl = `${CLOUD_WS_BASE}/v1/companion/ws?room=${encodeURIComponent(creds.roomId)}&role=peer`;
        const socket = ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        cloudWsRef.current = ws;

        wsConnectTimer = window.setTimeout(() => {
          if (!disposed && ws && ws.readyState !== WebSocket.OPEN) {
            fallbackToHttp();
          }
        }, CLOUD_WS_CONNECT_TIMEOUT_MS);

        ws.onopen = () => {
          if (disposed || ws !== socket) return;
          clearWsTimer();
          httpFailures = 0;
          cloudTransportRef.current = 'ws';
          setCloudTransport('ws');
          if (!cloudHasPayloadRef.current) {
            setCloudWaitingRoom(true);
          }
        };

        ws.onmessage = event => {
          if (disposed || ws !== socket) return;
          const raw = event.data;
          if (raw instanceof ArrayBuffer) {
            enqueueBinaryFrame(raw);
          } else if (ArrayBuffer.isView(raw)) {
            enqueueBinaryFrame(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
          } else if (typeof Blob !== 'undefined' && raw instanceof Blob) {
            void raw.arrayBuffer().then(buf => {
              if (!disposed && ws === socket) enqueueBinaryFrame(buf);
            }).catch(() => {});
          }
        };

        ws.onerror = () => {
          fallbackToHttp();
        };

        ws.onclose = (ev) => {
          if (ev.code === 4410 || (ev.code === 1000 && ev.reason === 'Room closed')) {
            stopForClosedRoom();
            return;
          }
          if (ev.code === 4429 && !recovering) {
            stopForRoomFull();
            return;
          }
          fallbackToHttp();
        };
      } catch {
        fallbackToHttp();
      }
    }
    if (typeof WebSocket === 'function') connectWs();
    else startHttpPolling();

    const onWake = () => {
      if (httpTimer !== null) scheduleHttp();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      disposed = true;
      clearWsTimer();
      httpRequest?.abort();
      if (httpTimer !== null) window.clearTimeout(httpTimer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      window.removeEventListener('focus', onWake);
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        if (cloudWsRef.current === ws) cloudWsRef.current = null;
      }
    };
  }, [active, activeCloudCreds]);

  // Live 1s polling state machine with visibility wake-up, initial retry budget, and non-overlapping guard
  useEffect(() => {
    if (!active || !activePin || activeCloudCreds) return;
    let disposed = false;
    let timerId: number | null = null;
    let initialFailures = 0;

    const scheduleNext = (delayMs: number) => {
      if (disposed) return;
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        timerId = null;
        void pollOnce();
      }, delayMs);
    };

    const pollOnce = async () => {
      if (disposed) return;
      if (inFlightRef.current) {
        scheduleNext(600);
        return;
      }
      inFlightRef.current = true;
      const controller = new AbortController();
      const timeoutMs = hasConnectedRef.current ? 3500 : 5000;
      const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(`${endpoint.origin}/api/v1/state?pin=${encodeURIComponent(activePin)}`, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        window.clearTimeout(timeout);
        if (disposed) return;

        if (res.status === 401 || res.status === 403) {
          safeSessionSet(PIN_SESSION_KEY, '');
          clearPinFromUrl();
          hasConnectedRef.current = false;
          latestPayloadRef.current = null;
          latestSeqRef.current = null;
          latestAtRef.current = null;
          setPinInput('');
          setActivePin('');
          setActive(false);
          setLan(prev => ({
            ...prev,
            active: false,
            status: 'error',
            error: res.status === 403
              ? '访问被拒绝或配对码已失效，请重新扫码或输入最新配对码'
              : '4 位配对码不正确或主机已换码，请重新扫码或输入最新配对码',
            payload: null,
          }));
          return;
        }

        if (res.status === 429) {
          latestSeqRef.current = null;
          latestAtRef.current = null;
          setActivePin('');
          setActive(false);
          setLan(prev => ({
            ...prev,
            active: false,
            status: 'error',
            error: '配对码尝试次数过多，请稍候再试',
          }));
          return;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const data = (await res.json()) as MobileLanPayload & { ok?: boolean };
        if (disposed) return;
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('INVALID_COMPANION_PAYLOAD');
        }

        const incomingSeq = typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : null;
        const incomingAt = typeof data.at === 'number' && Number.isFinite(data.at) ? data.at : null;
        if (
          incomingSeq !== null
          && latestSeqRef.current !== null
          && incomingSeq < latestSeqRef.current
        ) {
          // Only allow seq reset if host genuinely restarted with a significantly newer timestamp (>5s)
          const isHostRestart = incomingAt !== null
            && latestAtRef.current !== null
            && incomingAt > latestAtRef.current + 5000;
          if (!isHostRestart) {
            scheduleNext(document.hidden ? 3500 : 1000);
            return;
          }
        }

        initialFailures = 0;
        hasConnectedRef.current = true;
        latestPayloadRef.current = data;
        if (incomingSeq !== null) latestSeqRef.current = incomingSeq;
        if (incomingAt !== null) latestAtRef.current = incomingAt;
        syncPinToUrlAndSession(activePin);

        if (followHostThemeRef.current) {
          const hostTheme = readGuideExtraTheme(data.guide);
          if (hostTheme) {
            setThemeId(applyDesktopTheme(hostTheme));
          }
        }

        setLan({
          active: true,
          status: 'connected',
          host: endpoint.host,
          port: endpoint.port,
          error: '',
          lastSyncAt: Date.now(),
          peerProduct: data.productName || '',
          payload: data,
        });
        scheduleNext(document.hidden ? 3500 : 1000);
      } catch {
        window.clearTimeout(timeout);
        if (disposed) return;
        if (hasConnectedRef.current && latestPayloadRef.current) {
          setLan(prev => ({
            ...prev,
            active: true,
            status: 'reconnecting',
            error: '网络波动或主机暂停广播，正在自动重连…',
          }));
          scheduleNext(document.hidden ? 4000 : 1600);
        } else if (initialFailures < 2) {
          initialFailures += 1;
          scheduleNext(700);
        } else {
          setActivePin('');
          setActive(false);
          setLan(prev => ({
            ...prev,
            active: false,
            status: 'error',
            error: '无法连接主机，请确认主机已开启副屏且两台设备连接同一 Wi-Fi 或热点',
          }));
        }
      } finally {
        inFlightRef.current = false;
      }
    };

    void pollOnce();

    const onWake = () => {
      if (!document.hidden && !disposed) {
        void pollOnce();
      }
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [active, activeCloudCreds, activePin, clearPinFromUrl, endpoint.host, endpoint.origin, endpoint.port, syncPinToUrlAndSession]);

  const effectiveProductMode: 'full' | 'telemetry' = lan.payload?.product === 'telemetry'
    ? 'telemetry'
    : lan.payload?.product === 'stronghold'
      ? 'full'
      : (typeof __PRODUCT_MODE__ !== 'undefined' && __PRODUCT_MODE__ === 'telemetry' ? 'telemetry' : 'full');

  const handleExportReport = useCallback((report: BattleReport) => {
    const hasData = report.rounds.some(isCombatRound) || (report.telemetry?.operators?.length ?? 0) > 0;
    if (!hasData) return false;
    const summary = summarizeBattleReport(
      {
        label: report.difficulty ? `无线网页副屏_${report.difficulty}` : '无线网页副屏实时战局',
        seenAt: Date.now(),
      },
      report,
      !lan.payload?.reportEnded,
      new Date(),
    );
    setExportedReport(summary);
    return '已打开战报预览，可下载高清长图或离线文档';
  }, [lan.payload?.reportEnded]);

  const handleSelectManualTheme = (next: DesktopThemeId) => {
    setFollowHostTheme(false);
    safeSessionSet(THEME_OVERRIDE_SESSION_KEY, '1');
    setThemeId(applyDesktopTheme(next));
  };

  const handleEnableFollowTheme = () => {
    setFollowHostTheme(true);
    safeSessionSet(THEME_OVERRIDE_SESSION_KEY, '');
    const hostTheme = readGuideExtraTheme(lan.payload?.guide);
    if (hostTheme) {
      setThemeId(applyDesktopTheme(hostTheme));
    }
  };

  const handleSelectOrientation = useCallback((next: WebCompanionOrientationMode) => {
    const normalized = normalizeCompanionOrientation(next);
    setOrientationMode(normalized);
    safeOrientationSet(normalized);
  }, []);

  const handleToggleOrientation = useCallback(() => {
    setOrientationMode(prev => {
      const next = toggleCompanionOrientation(prev);
      safeOrientationSet(next);
      return next;
    });
  }, []);

  const stageLayout = useMemo(
    () => resolveCompanionStageLayout(orientationMode, viewport.vw, viewport.vh),
    [orientationMode, viewport.vw, viewport.vh],
  );
  const isLandscapePref = orientationMode !== 'portrait';
  const showLiveScreen = active && isSecondScreenActive(lan);
  const isConnecting = active && lan.status === 'connecting';
  const isLite = effectiveProductMode === 'telemetry';

  return (
    <div
      className="wc-orient-viewport"
      style={{
        ['--wc-vw' as string]: `${viewport.vw}px`,
        ['--wc-vh' as string]: `${viewport.vh}px`,
        ['--wc-stage-w' as string]: `${stageLayout.stageWidth}px`,
        ['--wc-stage-h' as string]: `${stageLayout.stageHeight}px`,
      }}
    >
      <div
        className="wc-orient-stage"
        data-rot={stageLayout.rotation}
        data-orient-mode={orientationMode}
      >
        {showLiveScreen ? (
          <>
            <MobileSecondScreen
              lan={lan}
              onDisconnect={disconnect}
              onImportReport={handleExportReport}
              exportButtonLabel="导战报"
              productMode={effectiveProductMode}
              orientationMode={orientationMode}
              extraActions={
                <>
                  <button
                    type="button"
                    className="ms-act-btn wc-orient-trigger"
                    aria-label={isLandscapePref ? '切换为竖屏模式' : '切换为横屏模式'}
                    title={isLandscapePref ? '当前为横屏模式，点击切换为竖屏浏览' : '当前为竖屏模式，点击切换为横屏驾驶舱'}
                    onClick={handleToggleOrientation}
                  >
                    <RotateCw size={12} />
                    <span className="wc-orient-label">{isLandscapePref ? '竖屏' : '横屏'}</span>
                  </button>
                  <button
                    type="button"
                    className="ms-act-btn wc-appear-trigger"
                    aria-label="切换副屏主题与字号"
                    aria-expanded={appearanceOpen}
                    title="切换副屏主题与字号大小"
                    onClick={() => setAppearanceOpen(v => !v)}
                  >
                    <Palette size={12} />
                    <span className="wc-appear-label">外观</span>
                  </button>
                </>
              }
            />

            {appearanceOpen && (
              <div className="wc-sheet-backdrop" role="presentation" onClick={() => setAppearanceOpen(false)}>
                <section
                  className="wc-appear-sheet"
                  role="dialog"
                  aria-modal="true"
                  aria-label="无线网页副屏外观与字号设置"
                  onClick={e => e.stopPropagation()}
                >
                  <header className="wc-appear-head">
                    <strong>
                      <Palette size={14} />
                      <span>无线网页副屏外观与字号</span>
                    </strong>
                    <button
                      type="button"
                      className="ms-ban-ops-close"
                      aria-label="关闭外观设置"
                      onClick={() => setAppearanceOpen(false)}
                    >
                      <X size={14} />
                    </button>
                  </header>

                  <div className="wc-appear-body">
                    <div className="wc-appear-group">
                      <small>屏幕方向</small>
                      <div className="wc-orient-grid" role="radiogroup" aria-label="选择屏幕方向">
                        {ORIENTATION_OPTIONS.map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={orientationMode === opt.id}
                            title={`${opt.label}（${opt.sub}）`}
                            className={`wc-orient-btn${orientationMode === opt.id ? ' is-current' : ''}`}
                            onClick={() => handleSelectOrientation(opt.id)}
                          >
                            <strong>{opt.label}</strong>
                            <small>{opt.sub}</small>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="wc-appear-group">
                      <div className="wc-appear-group-head">
                        <small>终端主题</small>
                        <button
                          type="button"
                          className={`wc-follow-chip${followHostTheme ? ' is-active' : ''}`}
                          onClick={handleEnableFollowTheme}
                        >
                          {followHostTheme ? <Check size={11} /> : null}
                          <span>跟随主机</span>
                        </button>
                      </div>
                      <div className="wc-theme-grid" role="radiogroup" aria-label="选择终端主题">
                        {TERMINAL_THEMES.map(t => {
                          const checked = !followHostTheme && themeId === t.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              role="radio"
                              aria-checked={checked}
                              title={t.fullTitle}
                              className={`wc-theme-btn${themeId === t.id ? ' is-current' : ''}`}
                              onClick={() => handleSelectManualTheme(t.id)}
                            >
                              <span className={`d-theme-swatch ${t.swatchClass}`} aria-hidden="true" />
                              <span>{t.shortLabel}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="wc-appear-group">
                      <small>显示字号</small>
                      <div className="wc-font-grid" role="radiogroup" aria-label="选择字号大小">
                        {FONT_SCALES.map(f => (
                          <button
                            key={f.id}
                            type="button"
                            role="radio"
                            aria-checked={fontScale === f.id}
                            title={f.description}
                            className={`wc-font-btn${fontScale === f.id ? ' is-current' : ''}`}
                            onClick={() => setFontScale(applyFontScale(f.id))}
                          >
                            <strong>{f.shortLabel}</strong>
                            <small>{f.percentLabel}</small>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {exportedReport && (
              <BattleReportExportDialog
                report={exportedReport}
                onClose={() => setExportedReport(null)}
              />
            )}
          </>
        ) : (
          <div className="wc-pair-root" data-product={isLite ? 'telemetry' : 'full'}>
            <main className="wc-pair-card" aria-label="无线网页副屏配对">
              <header className="wc-pair-head">
                <div className="wc-pair-brand">
                  <span className="wc-pair-chip">{isLite ? 'LITE' : PRODUCT_BRAND.shortName}</span>
                  <div>
                    <h1>无线网页副屏</h1>
                    <small>免安装客户端 · 支持 iPhone / iPad / 安卓浏览器实时同步</small>
                  </div>
                </div>
                <div className="wc-pair-head-tools">
                  <span
                    className="wc-host-badge"
                    title={activeCloudCreds || isCloudOrigin ? '跨网端到端 AES-256-GCM 加密通道' : '当前连接的主机局域网地址'}
                  >
                    {activeCloudCreds || isCloudOrigin ? <Lock size={12} /> : <Wifi size={12} />}
                    <code>{activeCloudCreds || isCloudOrigin ? 'E2EE 跨网加密' : `${endpoint.host}:${endpoint.port}`}</code>
                  </span>
                  <button
                    type="button"
                    className="wc-pair-orient-btn"
                    aria-label={isLandscapePref ? '切换为竖屏模式' : '切换为横屏模式'}
                    title={isLandscapePref ? '当前为横屏模式，点击切换为竖屏浏览' : '当前为竖屏模式，点击切换为横屏驾驶舱'}
                    onClick={handleToggleOrientation}
                  >
                    <RotateCw size={12} />
                    <span>{isLandscapePref ? '竖屏' : '横屏'}</span>
                  </button>
                </div>
              </header>

              {isConnecting ? (
                <div className="wc-connecting-box" role="status">
                  <Radio size={20} className="wc-pulse-icon" />
                  <div className="wc-connecting-copy">
                    {activeCloudCreds ? (
                      cloudWaitingRoom ? (
                        <>
                          <strong>已连入加密房间 · 等待电脑端推送对局态势…</strong>
                          <small>
                            端到端 AES-256-GCM 加密就绪（{cloudTransport === 'ws' ? '实时通道' : 'HTTPS 兼容通道'}），电脑端推送后将自动进入无线网页副屏
                          </small>
                        </>
                      ) : (
                        <>
                          <strong>正在通过跨网加密通道连接无线网页副屏…</strong>
                          <small>正在建立端到端加密通道并拉取对局态势…</small>
                        </>
                      )
                    ) : (
                      <>
                        <strong>正在连接主机的无线网页副屏…</strong>
                        <small>正在校验安全配对码并拉取对局态势（{endpoint.host}:{endpoint.port}）</small>
                      </>
                    )}
                  </div>
                  {activeCloudCreds && (
                    <button
                      type="button"
                      className="wc-cancel-inline"
                      onClick={disconnect}
                    >
                      更换配对
                    </button>
                  )}
                </div>
              ) : (
                <div className="wc-pair-forms">
                  {isCloudOrigin && (
                    <form
                      className="wc-pair-form wc-cloud-form"
                      onSubmit={e => {
                        e.preventDefault();
                        connectWithCloudLink(cloudLinkInput);
                      }}
                    >
                      <label className="wc-pin-label" htmlFor="wc-cloud-link-input">
                        <span>粘贴跨网加密副屏链接（校园网 / 5G）</span>
                        <small>密钥仅留本地解密，不经过服务器</small>
                      </label>
                      <div className="wc-pin-row">
                        <input
                          id="wc-cloud-link-input"
                          className="wc-cloud-link-input"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="https://plaza.prts325.top/companion#room=...&k=..."
                          value={cloudLinkInput}
                          onChange={e => setCloudLinkInput(e.target.value)}
                          onPaste={e => {
                            const text = e.clipboardData?.getData('text') || '';
                            const parsed = extractCloudCompanionCredentials(text);
                            if (parsed) {
                              e.preventDefault();
                              connectWithCloudCredentials(parsed);
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="wc-connect-btn"
                          disabled={!cloudLinkInput.trim()}
                        >
                          <Globe size={15} />
                          <span>加密接入</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {showLanPinForm && (
                  <form
                    className="wc-pair-form"
                    onSubmit={e => {
                      e.preventDefault();
                      connectWithPin(pinInput);
                    }}
                  >
                    <label className="wc-pin-label" htmlFor="wc-pin-input">
                      <span>输入主机 4 位配对码（同 Wi-Fi）</span>
                      <small>重新扫主机二维码可自动连接</small>
                    </label>

                    <div className="wc-pin-row">
                      <input
                        id="wc-pin-input"
                        className="wc-pin-input"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        autoComplete="one-time-code"
                        maxLength={4}
                        placeholder="4位配对码"
                        value={pinInput}
                        onPaste={e => {
                          const text = e.clipboardData?.getData('text') || '';
                          const parsed = extractCloudCompanionCredentials(text);
                          if (parsed) {
                            e.preventDefault();
                            connectWithCloudCredentials(parsed);
                          }
                        }}
                        onChange={e => {
                          const next = e.target.value.replace(/\D/g, '').slice(0, 4);
                          setPinInput(next);
                          if (next.length === 4 && next !== activePin) {
                            connectWithPin(next);
                          }
                        }}
                      />
                      <button
                        type="submit"
                        className="wc-connect-btn"
                        disabled={pinInput.length !== 4}
                      >
                        <Link2 size={15} />
                        <span>连接实时副屏</span>
                      </button>
                    </div>
                  </form>
                  )}

                  {!isCloudOrigin && (
                    <form
                      className="wc-pair-form wc-cloud-form"
                      onSubmit={e => {
                        e.preventDefault();
                        connectWithCloudLink(cloudLinkInput);
                      }}
                    >
                      <label className="wc-pin-label" htmlFor="wc-cloud-link-input">
                        <span>或粘贴跨网加密副屏链接（校园网 / 5G）</span>
                        <small>支持免同网段扫码/粘贴一键接入</small>
                      </label>
                      <div className="wc-pin-row">
                        <input
                          id="wc-cloud-link-input"
                          className="wc-cloud-link-input"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="粘贴 #room=...&k=... 跨网链接"
                          value={cloudLinkInput}
                          onChange={e => setCloudLinkInput(e.target.value)}
                          onPaste={e => {
                            const text = e.clipboardData?.getData('text') || '';
                            const parsed = extractCloudCompanionCredentials(text);
                            if (parsed) {
                              e.preventDefault();
                              connectWithCloudCredentials(parsed);
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="wc-connect-btn wc-cloud-connect-btn"
                          disabled={!cloudLinkInput.trim()}
                        >
                          <Globe size={14} />
                          <span>跨网接入</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {lan.error && (
                    <div className="wc-error-banner" role="alert">
                      <ShieldAlert size={15} />
                      <span>{lan.error}</span>
                      {activeCloudCreds ? (
                        <button
                          type="button"
                          className="wc-retry-inline"
                          onClick={() => connectWithCloudCredentials(activeCloudCreds)}
                        >
                          <RefreshCw size={12} />重试
                        </button>
                      ) : pinInput.length === 4 ? (
                        <button
                          type="button"
                          className="wc-retry-inline"
                          onClick={() => connectWithPin(pinInput)}
                        >
                          <RefreshCw size={12} />重试
                        </button>
                      ) : null}
                    </div>
                  )}

                  <div className="wc-tips-grid">
                    <div className="wc-tip-item">
                      <QrCode size={15} />
                      <span>{isCloudOrigin ? '在电脑端打开跨网副屏，用手机相机或微信扫码。' : '两台设备连接同一 Wi-Fi，用微信或浏览器扫描主机二维码。'}</span>
                    </div>
                    <div className="wc-tip-item">
                      <Smartphone size={15} />
                      <span>默认横屏双栏展示，顶栏可随时一键切换横屏 / 竖屏，支持高清战报长图直接下载保存。</span>
                    </div>
                  </div>
                </div>
              )}

              <footer className="wc-pair-foot">
                <div className="wc-foot-themes" role="radiogroup" aria-label="界面主题">
                  {TERMINAL_THEMES.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={themeId === t.id}
                      className={`wc-mini-theme${themeId === t.id ? ' is-current' : ''}`}
                      onClick={() => handleSelectManualTheme(t.id)}
                    >
                      <span className={`d-theme-swatch ${t.swatchClass}`} aria-hidden="true" />
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
                <div className="wc-foot-fonts" role="radiogroup" aria-label="字号大小">
                  {FONT_SCALES.map(f => (
                    <button
                      key={f.id}
                      type="button"
                      role="radio"
                      aria-checked={fontScale === f.id}
                      className={`wc-mini-font${fontScale === f.id ? ' is-current' : ''}`}
                      onClick={() => setFontScale(applyFontScale(f.id))}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </footer>
            </main>
          </div>
        )}
      </div>
    </div>
  );
}
