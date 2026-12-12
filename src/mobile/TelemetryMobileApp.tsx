// 青逝痕 Tenkinoko 制作
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  ListTree,
  MessageSquarePlus,
  MessageSquareWarning,
  Palette,
  SlidersHorizontal,
  Type,
  User,
  Wifi,
  X,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { FeedbackTicketModal } from '../components/FeedbackTicketModal';
import { ImageLightboxModal } from '../components/ImageLightboxModal';
import { PlazaAuthModal } from '../components/PlazaAuthModal';
import {
  fetchFeedbackTickets,
  fetchMe,
  loadStoredPlazaSession,
  saveStoredPlazaSession,
  type PlazaSession,
} from '../shared/plazaApi';
import { applyDesktopTheme, readDesktopTheme, subscribeDesktopTheme, TERMINAL_THEMES, type DesktopThemeId } from '../desktop/desktopTheme';
import { applyFontScale, FONT_SCALES, readFontScale, subscribeFontScale, type FontScaleId } from '../shared/fontScale';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import type { BattleReport } from '../desktop/battleReportData';
import { CareerArchiveView } from '../desktop/CareerArchiveView';
import { extractCareerEntryFromMobileCapture } from '../desktop/careerLedger';
import { useCareerLedger } from '../desktop/useCareerLedger';
import { useMobileMetaTelemetryReporter } from '../desktop/useMetaTelemetryReporter';
import { TelemetryPrivacyToggle } from '../shared/TelemetryPrivacyToggle';
import { computeMobilePrepReadyState } from '../desktop/hudTelemetryViewModel';
import {
  buildLanJournalImportPayload,
  isSecondScreenActive,
  MobileLanPanel,
  useMobileLanHost,
  useMobileLanSync,
  useOverlayInputFocus,
} from './MobileLanPanel';
import {
  MobileBossRankCard,
  MobileCaptureToggle,
  MobileEnemyIcon,
  MobileLeakEnemiesPanel,
  MobileNextWavesPanel,
  MobileSeatCards,
  resolveMobileLeakEnemies,
  resolveMobileNextTwoWaves,
  useMobileCaptureSync,
  type MobileCaptureSeat,
  type MobileCaptureWave,
} from './MobileCapturePanel';
import './telemetryMobile.css';
import './mobileClosureTheme.css';
import './mobileTerminalThemes.css';
import '../desktop/careerArchive.css';
import { MobileHotUpdateControl, type MobileHotUpdateSummary } from './MobileHotUpdateControl';
import {
  readLocalShopOverlayPrefs,
  readShopTargetUserState,
  subscribeShopTargets,
} from '../desktop/shopTargetStore';
import {
  buildAndroidShopTargetsPayload,
  DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  MobileShopTargetSheet,
  type AndroidOverlayCalibration,
  type AndroidOverlayDiagnostics,
} from './MobileShopTargetSheet';
import { isOverlayRuntime } from './RoundSync';

const MatchReport = lazy(() => import('./MatchReport'));
const MobileSecondScreen = lazy(() =>
  import('./MobileSecondScreen').then(m => ({ default: m.MobileSecondScreen })),
);

type LiteMobileTab = 'live' | 'waves' | 'report';
export const MOBILE_LITE_UI_STATE_KEY = 'prts:mobile-lite-ui-state:v1';

interface MobileLiteUiSnapshot {
  tab?: LiteMobileTab;
  reportSubTab?: 'match' | 'career';
  cumulative?: boolean;
  selectedRound?: number;
  scrollByTab?: Partial<Record<LiteMobileTab, number>>;
}

function readMobileLiteUiState(): MobileLiteUiSnapshot | null {
  const tryRead = (store: Storage | undefined): MobileLiteUiSnapshot | null => {
    try {
      if (!store) return null;
      const raw = store.getItem(MOBILE_LITE_UI_STATE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object') return null;
      const validTabs = new Set<LiteMobileTab>(['live', 'waves', 'report']);
      const rawScroll = obj.scrollByTab && typeof obj.scrollByTab === 'object' ? (obj.scrollByTab as Record<string, unknown>) : null;
      const scrollByTab: Partial<Record<LiteMobileTab, number>> = {};
      if (rawScroll) {
        for (const t of ['live', 'waves', 'report'] as const) {
          const v = rawScroll[t];
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) scrollByTab[t] = Math.trunc(v);
        }
      }
      return {
        tab: typeof obj.tab === 'string' && validTabs.has(obj.tab as LiteMobileTab) ? (obj.tab as LiteMobileTab) : undefined,
        reportSubTab: obj.reportSubTab === 'career' ? 'career' : obj.reportSubTab === 'match' ? 'match' : undefined,
        cumulative: typeof obj.cumulative === 'boolean' ? obj.cumulative : undefined,
        selectedRound: typeof obj.selectedRound === 'number' && Number.isFinite(obj.selectedRound)
          ? Math.max(1, Math.min(15, Math.trunc(obj.selectedRound)))
          : undefined,
        scrollByTab,
      };
    } catch {
      return null;
    }
  };
  return tryRead(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)
    ?? tryRead(typeof localStorage !== 'undefined' ? localStorage : undefined);
}

function writeMobileLiteUiState(snapshot: MobileLiteUiSnapshot): void {
  const serialized = JSON.stringify(snapshot);
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(MOBILE_LITE_UI_STATE_KEY, serialized); } catch {}
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(MOBILE_LITE_UI_STATE_KEY, serialized); } catch {}
}

export default function TelemetryMobileApp() {
  const { capture, supported, start, stop, restart, poll: pollCapture } = useMobileCaptureSync();
  const careerLedger = useCareerLedger();
  useMobileMetaTelemetryReporter(capture);
  const captureCareerAnchorRef = useRef<{ serial: number; startedAt: number }>({ serial: -1, startedAt: 0 });
  const lastCareerSigRef = useRef<string>('');
  const currentCaptureMatchKey = useMemo(() => {
    if (!capture) return null;
    if (captureCareerAnchorRef.current.serial !== capture.matchSerial || captureCareerAnchorRef.current.startedAt === 0) {
      captureCareerAnchorRef.current = {
        serial: capture.matchSerial,
        startedAt: capture.updatedAt > 0 ? capture.updatedAt : Date.now(),
      };
    }
    const entry = extractCareerEntryFromMobileCapture(capture, captureCareerAnchorRef.current.startedAt);
    return entry?.matchKey ?? null;
  }, [capture]);
  useEffect(() => {
    if (!capture) return;
    const anchor = captureCareerAnchorRef.current.startedAt || capture.updatedAt || Date.now();
    const entry = extractCareerEntryFromMobileCapture(capture, anchor);
    if (!entry) return;
    const sig = JSON.stringify(entry);
    if (sig === lastCareerSigRef.current) return;
    lastCareerSigRef.current = sig;
    void careerLedger.upsertEntries([entry]);
  }, [capture, careerLedger.upsertEntries]);
  const availableMobileReportIds = useMemo(
    () => (currentCaptureMatchKey ? new Set([currentCaptureMatchKey]) : new Set<string>()),
    [currentCaptureMatchKey],
  );
  const lanSync = useMobileLanSync();
  const savedLiteUiRef = useRef<MobileLiteUiSnapshot | null | undefined>(undefined);
  if (savedLiteUiRef.current === undefined) {
    savedLiteUiRef.current = readMobileLiteUiState();
  }
  const savedLiteUi = savedLiteUiRef.current;
  const overlay = new URLSearchParams(window.location.search).get('overlay') === '1';
  const defaultLiteTab: LiteMobileTab = savedLiteUi?.tab ?? (window.PRTSCapture ? 'live' : 'report');
  const [tab, setTab] = useState<LiteMobileTab>(defaultLiteTab);
  const [reportSubTab, setReportSubTab] = useState<'match' | 'career'>(() => savedLiteUi?.reportSubTab ?? 'match');
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<LiteMobileTab>>(
    () => new Set<LiteMobileTab>([defaultLiteTab]),
  );
  const [cumulative, setCumulative] = useState(() => savedLiteUi?.cumulative ?? true);
  const [selectedRound, setSelectedRound] = useState(() => savedLiteUi?.selectedRound ?? 1);
  const lastLiteScopeSigRef = useRef<{ serial: number; settled: boolean }>({ serial: -1, settled: false });
  useEffect(() => {
    if (!capture) return;
    const serial = capture.matchSerial || 0;
    const settled = capture.phase === 'settle' || capture.phase === 'end';
    const prev = lastLiteScopeSigRef.current;
    const matchChanged = prev.serial >= 0 && serial > 0 && serial !== prev.serial;
    const enteredSettle = settled && !prev.settled;
    lastLiteScopeSigRef.current = { serial, settled };
    if (matchChanged || enteredSettle) {
      setCumulative(true);
    }
  }, [capture?.matchSerial, capture?.phase]);
  const [themeId, setThemeId] = useState<DesktopThemeId>(readDesktopTheme);
  useEffect(() => subscribeDesktopTheme(setThemeId), []);
  type LiteOverlayBridge = {
    getHudPrefsJson?(): string;
    setHudTheme?(theme: DesktopThemeId): void;
    setRibbonDock?(dock: 'center' | 'right' | 'left'): void;
    setLeftCompanionStyle?(style: 'minimal' | 'frosted'): void;
    setCutoutMarginPct?(pct: number): void;
    setShopTargets?(json: string): void;
    setShopHighlightEnabled?(enabled: boolean): void;
    setOverlayCalibration?(json: string): void;
    triggerCalibrationPreview?(durationMs: number): void;
    toggleLegacyBall?(): boolean;
  };
  const getLiteOverlayBridge = () =>
    (typeof window !== 'undefined' ? (window.PRTSOverlay as LiteOverlayBridge | undefined) : undefined);
  useEffect(() => {
    getLiteOverlayBridge()?.setHudTheme?.(themeId);
  }, [themeId]);
  const handleSelectTheme = (next: DesktopThemeId) => {
    const applied = applyDesktopTheme(next);
    setThemeId(applied);
    getLiteOverlayBridge()?.setHudTheme?.(applied);
  };
  const [liteHudPrefs, setLiteHudPrefs] = useState<{
    dock: 'center' | 'right' | 'left';
    leftStyle: 'minimal' | 'frosted';
    cutoutMarginPct: number;
    legacyBall: boolean;
    shopHighlight: boolean;
    calibration: AndroidOverlayCalibration;
    diagnostics: AndroidOverlayDiagnostics;
  }>(() => {
    const parseCal = (p: Record<string, unknown>): { calibration: AndroidOverlayCalibration; diagnostics: AndroidOverlayDiagnostics } => {
      const ci = (v: unknown, lo: number, hi: number, fb: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.trunc(v))) : fb;
      return {
        calibration: {
          uiScalePct: ci(p.calUiScale, 90, 100, DEFAULT_ANDROID_OVERLAY_CALIBRATION.uiScalePct),
          leftOffsetXRef: ci(p.calLeftX, -120, 120, 0),
          leftOffsetYRef: ci(p.calLeftY, -120, 120, 0),
          shopOffsetXRef: ci(p.calShopX, -120, 120, 0),
          shopOffsetYRef: ci(p.calShopY, -120, 120, 0),
          shopScalePct: ci(p.calShopScale, 85, 115, 100),
          cutoutMode: ci(p.calCutoutMode, -1, 2, -1) as -1 | 0 | 1 | 2,
        },
        diagnostics: {
          screenWidth: typeof p.screenWidth === 'number' && p.screenWidth > 0 ? Math.trunc(p.screenWidth) : undefined,
          screenHeight: typeof p.screenHeight === 'number' && p.screenHeight > 0 ? Math.trunc(p.screenHeight) : undefined,
          cutoutLeft: typeof p.cutoutLeft === 'number' ? Math.max(0, Math.trunc(p.cutoutLeft)) : undefined,
          cutoutRight: typeof p.cutoutRight === 'number' ? Math.max(0, Math.trunc(p.cutoutRight)) : undefined,
          autoInsetLocked: typeof p.autoInsetLocked === 'boolean' ? p.autoInsetLocked : undefined,
          autoInsetLeft: typeof p.autoInsetLeft === 'number' && p.autoInsetLeft >= 0 ? Math.trunc(p.autoInsetLeft) : undefined,
          autoInsetRight: typeof p.autoInsetRight === 'number' && p.autoInsetRight >= 0 ? Math.trunc(p.autoInsetRight) : undefined,
          targetCount: typeof p.targetCount === 'number' && p.targetCount >= 0 ? Math.trunc(p.targetCount) : undefined,
        },
      };
    };
    try {
      const raw = getLiteOverlayBridge()?.getHudPrefsJson?.();
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const extra = parseCal(parsed);
        return {
          dock: parsed.dock === 'left' || parsed.dock === 'right' ? parsed.dock : 'center',
          leftStyle: parsed.leftStyle === 'frosted' ? 'frosted' : 'minimal',
          cutoutMarginPct: typeof parsed.cutoutMarginPct === 'number' ? parsed.cutoutMarginPct : -1,
          legacyBall: Boolean(parsed.legacyBall),
          shopHighlight: typeof parsed.shopHighlight === 'boolean' ? parsed.shopHighlight : true,
          ...extra,
        };
      }
    } catch { /* ignore */ }
    return {
      dock: 'center',
      leftStyle: 'minimal',
      cutoutMarginPct: -1,
      legacyBall: false,
      shopHighlight: true,
      calibration: { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION },
      diagnostics: {},
    };
  });
  const [shopTargetSheetOpen, setShopTargetSheetOpen] = useState(false);
  const [shopTargetState, setShopTargetState] = useState(() => readShopTargetUserState());
  const [shopTargetPrefs, setShopTargetPrefs] = useState(() => readLocalShopOverlayPrefs());
  useEffect(() => subscribeShopTargets(() => {
    setShopTargetState(readShopTargetUserState());
    setShopTargetPrefs(readLocalShopOverlayPrefs());
  }), []);
  const handleSetLiteShopHighlight = useCallback((next: boolean) => {
    getLiteOverlayBridge()?.setShopHighlightEnabled?.(next);
    setLiteHudPrefs(prev => ({ ...prev, shopHighlight: next }));
  }, []);
  const handleSetLiteCutoutMarginPct = useCallback((pct: number) => {
    const clamped = pct < 0 ? -1 : Math.max(0, Math.min(12, Math.round(pct)));
    getLiteOverlayBridge()?.setCutoutMarginPct?.(clamped);
    setLiteHudPrefs(prev => ({ ...prev, cutoutMarginPct: clamped }));
  }, []);
  const handleUpdateLiteCalibration = useCallback((patch: Partial<AndroidOverlayCalibration>) => {
    getLiteOverlayBridge()?.setOverlayCalibration?.(JSON.stringify(patch));
    setLiteHudPrefs(prev => ({
      ...prev,
      cutoutMarginPct: patch.cutoutMode !== undefined ? -1 : prev.cutoutMarginPct,
      calibration: { ...prev.calibration, ...patch },
    }));
  }, []);
  const handleTriggerLiteCalibrationPreview = useCallback((durationMs = 8000) => {
    getLiteOverlayBridge()?.triggerCalibrationPreview?.(durationMs);
  }, []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHudPrefsChanged = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      if (!detail || typeof detail !== 'object') return;
      const obj = detail as Record<string, unknown>;
      const ci = (v: unknown, lo: number, hi: number, fb: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.trunc(v))) : fb;
      setLiteHudPrefs(prev => ({
        dock: obj.dock === 'left' || obj.dock === 'right' || obj.dock === 'center' ? obj.dock : prev.dock,
        leftStyle: obj.leftStyle === 'frosted' || obj.leftStyle === 'minimal' ? obj.leftStyle : prev.leftStyle,
        cutoutMarginPct: typeof obj.cutoutMarginPct === 'number' ? obj.cutoutMarginPct : prev.cutoutMarginPct,
        legacyBall: typeof obj.legacyBall === 'boolean' ? obj.legacyBall : prev.legacyBall,
        shopHighlight: typeof obj.shopHighlight === 'boolean' ? obj.shopHighlight : prev.shopHighlight,
        calibration: {
          uiScalePct: ci(obj.calUiScale, 90, 100, prev.calibration.uiScalePct),
          leftOffsetXRef: ci(obj.calLeftX, -120, 120, prev.calibration.leftOffsetXRef),
          leftOffsetYRef: ci(obj.calLeftY, -120, 120, prev.calibration.leftOffsetYRef),
          shopOffsetXRef: ci(obj.calShopX, -120, 120, prev.calibration.shopOffsetXRef),
          shopOffsetYRef: ci(obj.calShopY, -120, 120, prev.calibration.shopOffsetYRef),
          shopScalePct: ci(obj.calShopScale, 85, 115, prev.calibration.shopScalePct),
          cutoutMode: ci(obj.calCutoutMode, -1, 2, prev.calibration.cutoutMode) as -1 | 0 | 1 | 2,
        },
        diagnostics: {
          screenWidth: typeof obj.screenWidth === 'number' && obj.screenWidth > 0 ? Math.trunc(obj.screenWidth) : prev.diagnostics.screenWidth,
          screenHeight: typeof obj.screenHeight === 'number' && obj.screenHeight > 0 ? Math.trunc(obj.screenHeight) : prev.diagnostics.screenHeight,
          cutoutLeft: typeof obj.cutoutLeft === 'number' ? Math.max(0, Math.trunc(obj.cutoutLeft)) : prev.diagnostics.cutoutLeft,
          cutoutRight: typeof obj.cutoutRight === 'number' ? Math.max(0, Math.trunc(obj.cutoutRight)) : prev.diagnostics.cutoutRight,
          autoInsetLocked: typeof obj.autoInsetLocked === 'boolean' ? obj.autoInsetLocked : prev.diagnostics.autoInsetLocked,
          autoInsetLeft: typeof obj.autoInsetLeft === 'number' && obj.autoInsetLeft >= 0 ? Math.trunc(obj.autoInsetLeft) : prev.diagnostics.autoInsetLeft,
          autoInsetRight: typeof obj.autoInsetRight === 'number' && obj.autoInsetRight >= 0 ? Math.trunc(obj.autoInsetRight) : prev.diagnostics.autoInsetRight,
          targetCount: typeof obj.targetCount === 'number' && obj.targetCount >= 0 ? Math.trunc(obj.targetCount) : prev.diagnostics.targetCount,
        },
      }));
    };
    window.addEventListener('prts-hud-prefs-changed', onHudPrefsChanged);
    return () => window.removeEventListener('prts-hud-prefs-changed', onHudPrefsChanged);
  }, []);
  const lanHost = useMobileLanHost();
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const [sysMenuOpen, setSysMenuOpen] = useState(false);
  const [lanModal, setLanModal] = useState(false);
  const [authModalState, setAuthModalState] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [adminOpenTickets, setAdminOpenTickets] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [hotUpdateSummary, setHotUpdateSummary] = useState<MobileHotUpdateSummary | null>(null);
  const [hotUpdateOpenSignal, setHotUpdateOpenSignal] = useState(0);
  const tabScrollRef = useRef<Partial<Record<LiteMobileTab, number>>>({
    ...(savedLiteUi?.scrollByTab ?? {}),
  });
  const panelRefs = useRef<Partial<Record<LiteMobileTab, HTMLElement | null>>>({});

  const persistLiteUi = useCallback((override?: Partial<MobileLiteUiSnapshot>) => {
    writeMobileLiteUiState({
      tab,
      reportSubTab,
      cumulative,
      selectedRound,
      scrollByTab: tabScrollRef.current,
      ...override,
    });
  }, [cumulative, reportSubTab, selectedRound, tab]);

  useEffect(() => {
    persistLiteUi();
  }, [persistLiteUi]);

  const switchTab = useCallback((next: LiteMobileTab) => {
    setTab(next);
    setVisitedTabs(prev => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);

  useEffect(() => {
    const el = panelRefs.current[tab];
    if (!el) return;
    const targetTop = tabScrollRef.current[tab] ?? 0;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = targetTop;
    });
    return () => cancelAnimationFrame(raf);
  }, [tab]);

  useOverlayInputFocus(overlay);
  useEscapeLayer(sysMenuOpen, ESCAPE_PRIORITY.MODAL, () => setSysMenuOpen(false));
  useEscapeLayer(lanModal, ESCAPE_PRIORITY.MODAL, () => setLanModal(false));

  const secondScreenOn = isSecondScreenActive(lanSync.lan);
  useEffect(() => {
    window.PRTSDisplay?.setSecondScreenMode?.(secondScreenOn);
  }, [secondScreenOn]);

  const pollLan = lanSync.poll;
  useEffect(() => {
    const onExpanded = () => {
      setLightboxImage(null);
      pollCapture(true);
      pollLan(true);
    };
    const onVisibility = () => {
      if (isOverlayRuntime() || (typeof document !== 'undefined' && !document.hidden)) {
        pollCapture(true);
        pollLan(true);
      }
    };
    window.addEventListener('prts-overlay-expanded', onExpanded);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [pollCapture, pollLan]);

  const handleImportLanReport = useCallback((reportData: BattleReport) => {
    const raw = buildLanJournalImportPayload(reportData, lanSync.lan?.payload?.mobileCapture?.boss);
    if (!raw) return '当前尚无实战回合可导入';
    if (window.PRTSJournal?.importLanMatch?.(raw)) {
      return '已同步图形战报，可前往「战报」页存入相册';
    }
    return '请在安卓安装版中使用一键导入';
  }, [lanSync.lan?.payload?.mobileCapture?.boss]);

  useEffect(() => {
    const existing = loadStoredPlazaSession();
    if (!existing) return;
    let alive = true;
    void fetchMe(existing.token).then(user => {
      if (!alive) return;
      if (user) {
        const next: PlazaSession = { ...existing, user };
        saveStoredPlazaSession(next);
        setPlazaSession(next);
      } else {
        saveStoredPlazaSession(null);
        setPlazaSession(null);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!plazaSession?.user?.isAdmin) {
      setAdminOpenTickets(0);
      return;
    }
    let alive = true;
    void fetchFeedbackTickets(plazaSession.token, { scope: 'all', status: 'open' })
      .then(res => { if (alive) setAdminOpenTickets(res.openCount); })
      .catch(() => {});
    return () => { alive = false; };
  }, [plazaSession?.token, plazaSession?.user?.isAdmin]);

  const curRound = Math.max(1, Math.min(15, capture?.round || 1));
  const liteSelfShopLevel = useMemo(() => {
    if (!capture) return null;
    const selfSeatObj = capture.seats?.find(s => s.isSelf || s.seat === capture.selfSeat);
    const fromSeat = selfSeatObj?.shopLevel ?? 0;
    const fromMap = capture.selfSeat != null ? (capture.shopLevels?.[String(capture.selfSeat)] ?? 0) : 0;
    const best = Math.max(fromSeat, fromMap);
    return best > 0 ? best : null;
  }, [capture]);
  const liteShopTargetsJson = useMemo(() => {
    return JSON.stringify(buildAndroidShopTargetsPayload({
      comp: null,
      round: curRound,
      liveShopLevel: liteSelfShopLevel,
      bannedCovenants: capture?.bannedCovenants,
      bannedOperators: capture?.bannedOperators,
      enabled: liteHudPrefs.shopHighlight,
      userState: shopTargetState,
      prefs: shopTargetPrefs,
      productMode: 'telemetry',
    }));
  }, [
    curRound,
    liteSelfShopLevel,
    capture?.bannedCovenants,
    capture?.bannedOperators,
    liteHudPrefs.shopHighlight,
    shopTargetState,
    shopTargetPrefs,
  ]);
  const lastLiteShopTargetsRef = useRef<string>('');
  useEffect(() => {
    if (!liteShopTargetsJson) return;
    const bridge = getLiteOverlayBridge();
    if (!bridge?.setShopTargets) return;
    if (liteShopTargetsJson === lastLiteShopTargetsRef.current) return;
    lastLiteShopTargetsRef.current = liteShopTargetsJson;
    bridge.setShopTargets(liteShopTargetsJson);
  }, [liteShopTargetsJson]);
  const rounds = useMemo(() => (Array.isArray(capture?.rounds) ? capture.rounds : []), [capture?.rounds]);
  const allWaves: MobileCaptureWave[] = useMemo(() => (Array.isArray(capture?.allWaves) ? capture.allWaves : []), [capture?.allWaves]);
  const nextTwoWaves: MobileCaptureWave[] = useMemo(
    () => resolveMobileNextTwoWaves(capture, curRound),
    [capture, curRound],
  );

  const effectiveRound = cumulative ? 0 : Math.max(1, Math.min(curRound, selectedRound));

  // Build active 4-player display rows (cumulative OR selected single round)
  const displaySeats: MobileCaptureSeat[] = useMemo(() => {
    const baseSeats = Array.isArray(capture?.seats) ? capture.seats : [];
    if (cumulative || baseSeats.length === 0) return baseSeats;
    const roundRec = rounds.find(r => r.round === effectiveRound);
    const roundSeats = Array.isArray(roundRec?.seats) ? roundRec.seats : [];
    return baseSeats.map(s => {
      const cell = roundSeats.find(c => c.seat === s.seat);
      return {
        ...s,
        leaked: cell?.leaked ?? 0,
        assisted: cell?.assisted ?? 0,
        covered: cell?.covered ?? 0,
        escaped: cell?.escaped ?? 0,
      };
    });
  }, [capture?.seats, cumulative, effectiveRound, rounds]);

  const maxMetric = useMemo(
    () => Math.max(1, ...displaySeats.map(s => Math.max(s.leaked, s.assisted))),
    [displaySeats],
  );

  const leakEnemies = useMemo(
    () => resolveMobileLeakEnemies(capture, cumulative, effectiveRound, curRound),
    [capture, cumulative, effectiveRound, curRound],
  );

  const summaryTotals = useMemo(() => {
    if (cumulative) {
      return {
        leaks: capture?.leak?.cumLeaks ?? capture?.leak?.totalLeaks ?? 0,
        assisted: capture?.leak?.cumAssisted ?? capture?.leak?.assistKills ?? 0,
        escaped: capture?.leak?.cumEscaped ?? capture?.leak?.uncoveredLeaks ?? 0,
      };
    }
    const r = rounds.find(item => item.round === effectiveRound);
    return {
      leaks: r?.totalLeaks ?? 0,
      assisted: r?.totalAssisted ?? 0,
      escaped: r?.totalEscaped ?? 0,
    };
  }, [capture?.leak, cumulative, effectiveRound, rounds]);

  const boss = capture?.boss;

  const stepRound = (delta: number) => {
    if (cumulative) {
      setCumulative(false);
      setSelectedRound(curRound);
      return;
    }
    setSelectedRound(prev => Math.max(1, Math.min(curRound, prev + delta)));
  };

  if (secondScreenOn && lanSync.lan) {
    return (
      <>
        <MobileHotUpdateControl variant="lite" overlay={true} silent />
        <Suspense fallback={<div style={{ padding: 16 }}>正在载入双屏看板…</div>}>
          <MobileSecondScreen
            lan={lanSync.lan}
            onDisconnect={lanSync.disconnect}
            onImportReport={handleImportLanReport}
            productMode="telemetry"
          />
        </Suspense>
      </>
    );
  }

  return (
    <div className="mlite-root">
      <MobileHotUpdateControl
        variant="lite"
        overlay={overlay}
        headless
        externalOpenSignal={hotUpdateOpenSignal}
        onSummaryChange={setHotUpdateSummary}
      />
      <header className="mlite-topbar">
        <div className="mlite-brand">
          <span className="mlite-brand-chip">LITE</span>
          <span className="mlite-brand-name">{PRODUCT_BRAND.shortName}</span>
        </div>
        <div className="mlite-topbar-actions">
          <button
            type="button"
            className={`mlite-top-btn${liteHudPrefs.shopHighlight ? ' is-connected' : ''}`}
            aria-label="商店描框库（自选抓牌目标）"
            title="商店描框库（自选抓牌/装备/盟约）"
            onClick={() => setShopTargetSheetOpen(true)}
          >
            <Crosshair size={12} />
            <span>描框</span>
          </button>
          {(lanSync.supported || lanHost.supported) && (
            <button
              type="button"
              className={`mlite-top-btn is-lan${(lanSync.lan?.status === 'connected' || lanHost.hostState?.enabled) ? ' is-connected' : ''}`}
              aria-label="无线 / USB 副屏与投屏"
              title="无线 / USB 副屏与投屏"
              onClick={() => setLanModal(true)}
            >
              <Wifi size={12} />
              <span>
                {lanSync.lan?.status === 'connected'
                  ? '已连'
                  : lanHost.hostState?.enabled
                    ? `广播(${lanHost.hostState.peerCount})`
                    : '副屏'}
              </span>
            </button>
          )}
          {hotUpdateSummary?.hasUpdate && (
            <button
              type="button"
              className="mlite-top-btn is-alert is-hot-update"
              title={hotUpdateSummary.label}
              aria-label={hotUpdateSummary.label}
              onClick={() => setHotUpdateOpenSignal(n => n + 1)}
            >
              <Download size={12} />
              <span className="mlite-update-label-full">{hotUpdateSummary.label}</span>
              <span className="mlite-update-label-short">{hotUpdateSummary.isReady ? '重启' : '更新'}</span>
              <span className="m-menu-dot" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className={`mlite-top-btn d-ticket-top-btn${adminOpenTickets > 0 ? ' has-alert' : ''}`}
            aria-label="工单与意见反馈"
            title="工单与意见反馈"
            onClick={() => setTicketModalOpen(true)}
          >
            <MessageSquareWarning size={12} />
            <span>工单</span>
            {adminOpenTickets > 0 && <span className="m-menu-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="mlite-top-btn"
            aria-label="打开系统菜单"
            onClick={() => setSysMenuOpen(true)}
          >
            <SlidersHorizontal size={12} />
            <span>菜单</span>
            {(adminOpenTickets > 0 || hotUpdateSummary?.hasUpdate) && <span className="m-menu-dot" aria-hidden="true" />}
          </button>
        </div>
      </header>
      {/* Main Content Area (方案 1：精简三页签 实况 / 出怪 / 战报，Keep-Alive 切页保活与独立滚动) */}
      {(visitedTabs.has('live') || tab === 'live') && (
        <main
          className="mlite-tab-panel"
          hidden={tab !== 'live'}
          ref={el => { panelRefs.current.live = el; }}
          onScroll={e => { tabScrollRef.current.live = e.currentTarget.scrollTop; }}
        >
          <div className="mlite-body">
            <MobileCaptureToggle
              capture={capture}
              supported={supported}
              onStart={start}
              onStop={stop}
              onRestart={restart}
              variant="telemetry"
            />
            {overlay && typeof getLiteOverlayBridge()?.setCutoutMarginPct === 'function' && (
              <div className="mlite-panel mlite-ov-cutout-bar" data-testid="lite-overlay-cutout-bar" aria-label="去占位栏与屏距同步校准">
                <div className="m-ov-comp-ctrl-group">
                  <span>屏距微调</span>
                  <button
                    type="button"
                    aria-pressed={liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === -1}
                    title="自动适配挖孔/超宽屏"
                    onClick={() => {
                      handleSetLiteCutoutMarginPct(-1);
                      handleUpdateLiteCalibration({ cutoutMode: -1 });
                    }}
                  >
                    自动
                  </button>
                  <button
                    type="button"
                    aria-pressed={liteHudPrefs.cutoutMarginPct === 0 || (liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === 0)}
                    title="去掉游戏占位栏/全面屏延伸到挖孔区时点此归零，同时校准左框与商店描框"
                    onClick={() => {
                      if (typeof getLiteOverlayBridge()?.setOverlayCalibration === 'function') {
                        handleUpdateLiteCalibration({ cutoutMode: 0 });
                      } else {
                        handleSetLiteCutoutMarginPct(0);
                      }
                    }}
                  >
                    0%无占位
                  </button>
                  {typeof getLiteOverlayBridge()?.setOverlayCalibration === 'function' && (
                    <button
                      type="button"
                      aria-pressed={liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === 1}
                      title="仅避让摄像头挖孔所在一侧（解决单侧偏位）"
                      onClick={() => handleUpdateLiteCalibration({ cutoutMode: 1 })}
                    >
                      仅挖孔侧
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="减小屏距"
                    disabled={liteHudPrefs.cutoutMarginPct === 0}
                    onClick={() => handleSetLiteCutoutMarginPct(liteHudPrefs.cutoutMarginPct < 0 ? 0 : Math.max(0, liteHudPrefs.cutoutMarginPct - 1))}
                  >
                    -
                  </button>
                  <span className="m-ov-cutout-val">
                    {liteHudPrefs.cutoutMarginPct < 0
                      ? (liteHudPrefs.calibration.cutoutMode === 0 ? '无占位' : liteHudPrefs.calibration.cutoutMode === 1 ? '单侧' : liteHudPrefs.calibration.cutoutMode === 2 ? '对称' : '自动')
                      : `${liteHudPrefs.cutoutMarginPct}%`}
                  </span>
                  <button
                    type="button"
                    aria-label="增大屏距"
                    disabled={liteHudPrefs.cutoutMarginPct >= 12}
                    onClick={() => handleSetLiteCutoutMarginPct(liteHudPrefs.cutoutMarginPct < 0 ? 1 : Math.min(12, liteHudPrefs.cutoutMarginPct + 1))}
                  >
                    +
                  </button>
                  {typeof getLiteOverlayBridge()?.triggerCalibrationPreview === 'function' && (
                    <button
                      type="button"
                      title="在屏幕上叠加8秒左框与商店槽位对齐线框"
                      onClick={() => handleTriggerLiteCalibrationPreview(8000)}
                    >
                      线框8s
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 1. Scope Switch + High-Contrast Color Stat Pills */}
            <div className="mlite-scope-bar">
              <div className="mlite-scope-left">
                <div className="mlite-seg" role="group" aria-label="统计范围">
                  <button
                    type="button"
                    className={cumulative ? 'is-active' : ''}
                    onClick={() => setCumulative(true)}
                  >
                    累计
                  </button>
                  <button
                    type="button"
                    className={!cumulative ? 'is-active-round' : ''}
                    onClick={() => {
                      setCumulative(false);
                      setSelectedRound(curRound);
                    }}
                  >
                    单回合
                  </button>
                </div>
                <div className="mlite-stepper">
                  <button type="button" onClick={() => stepRound(-1)} aria-label="上一回合">
                    <ChevronLeft size={12} />
                  </button>
                  <span>{cumulative ? `R1-${String(curRound).padStart(2, '0')}` : `R${String(effectiveRound).padStart(2, '0')}`}</span>
                  <button type="button" onClick={() => stepRound(1)} aria-label="下一回合">
                    <ChevronRight size={12} />
                  </button>
                </div>
              </div>

              <div className="mlite-top-pills">
                <span className={`mlite-pill${summaryTotals.leaks > 0 ? ' is-leak' : ''}`}>漏 {summaryTotals.leaks}</span>
                <span className={`mlite-pill${summaryTotals.assisted > 0 ? ' is-assist' : ''}`}>兜 {summaryTotals.assisted}</span>
                <span className={`mlite-pill${summaryTotals.escaped > 0 ? ' is-escape' : ''}`}>
                  {summaryTotals.escaped > 0 ? `逃 ${summaryTotals.escaped}` : '零逃'}
                </span>
              </div>
            </div>

            {/* 2. 2x2 Four-Player Dual-Track Cards (+ HP + Shop Tier + Active Covenants) */}
            {displaySeats.length > 0 ? (
              <MobileSeatCards seats={displaySeats} maxMetric={maxMetric} prepReady={computeMobilePrepReadyState(capture)} />
            ) : (
              <section className="mlite-panel">
                <div className="mlite-empty">
                  {supported
                    ? '开启上方「本机实时抓包」进入对局后，自动显示 4 人双轨兜漏、本数与实时激活盟约'
                    : lanSync.supported
                      ? '当前环境未检测到安卓原生抓包桥（需在 Android 客户端 APK 内开启本机实时抓包）；可点击顶部「副屏」连接电脑端同步实时战报'
                      : '当前环境未检测到安卓原生抓包桥（需在 Android 客户端 APK 内开启本机实时抓包）；若需同步电脑对局，可在电脑端开启「副屏」扫码连接网页副屏'}
                </div>
              </section>
            )}

            {/* 2.5 Leaked Enemies Strip (本回合/累计高漏怪种) */}
            <MobileLeakEnemiesPanel
              enemies={leakEnemies}
              cumulative={cumulative}
              effectiveRound={effectiveRound}
              iconClassName="mlite-enemy-icon"
            />

            {/* 3. Next 2 Waves Forecast (未来两波怪潮预计) */}
            <MobileNextWavesPanel
              waves={nextTwoWaves}
              totalWavesCount={allWaves.length}
              onOpenAllWaves={() => switchTab('waves')}
              emptyText="等待服务端同步下两波出怪清单…"
              waveIconSize={14}
              iconClassName="mlite-enemy-icon"
            />

            {/* 4. Boss MMO Ranking & DPS Card (auto-shown during Boss stage) */}
            <MobileBossRankCard boss={boss} brand="telemetry" iconClassName="mlite-enemy-icon" />
          </div>
        </main>
      )}

      {(visitedTabs.has('waves') || tab === 'waves') && (
        <section
          className="mlite-tab-panel"
          hidden={tab !== 'waves'}
          aria-label="全波次出怪"
          ref={el => { panelRefs.current.waves = el; }}
          onScroll={e => { tabScrollRef.current.waves = e.currentTarget.scrollTop; }}
        >
          <div className="mlite-body">
            {!capture?.running && (
              <MobileCaptureToggle
                capture={capture}
                supported={supported}
                onStart={start}
                onStop={stop}
                onRestart={restart}
                variant="telemetry"
              />
            )}
            <section className="mlite-panel" aria-label="全波次出怪总览">
              <div className="mlite-panel-head">
                <span>// 全波次出怪总览（当前 R{String(curRound).padStart(2, '0')}）</span>
                <span style={{ color: '#94a3b8', fontWeight: 600 }}>已同步 {allWaves.length} 波</span>
              </div>
              {allWaves.length > 0 ? (
                allWaves.map(w => {
                  const isBoss = w.round >= 14;
                  const isCur = w.round === curRound;
                  const nextIdx = nextTwoWaves.findIndex(nw => nw.round === w.round);
                  const isPast = w.round < curRound;
                  const rowCls = isBoss
                    ? 'is-boss'
                    : isCur
                      ? 'is-cur'
                      : nextIdx === 0
                        ? 'is-next1'
                        : nextIdx === 1
                          ? 'is-next2'
                          : isPast
                            ? 'is-past'
                            : '';
                  return (
                    <div key={w.round} className={`mlite-wave-row ${rowCls}`}>
                      <span className="mlite-wave-badge">
                        {isBoss ? `R${w.round} BOSS` : nextIdx === 0 ? `▶ R${String(w.round).padStart(2, '0')}` : `R${String(w.round).padStart(2, '0')}`}
                      </span>
                      <div className="mlite-enemy-chips">
                        {(Array.isArray(w.enemies) ? w.enemies : []).map((e, eIdx) => (
                          <span key={`${w.round}-${e.id || e.name}-${eIdx}`} className="mlite-enemy-chip">
                            <MobileEnemyIcon id={e.id} size={14} className="mlite-enemy-icon" />
                            <span>{e.name}</span>
                            <b>×{e.count}</b>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="mlite-empty">尚未同步波次出怪表，进入卫戍对局后自动展开 R01–R15 怪物图标清单</div>
              )}
            </section>
          </div>
        </section>
      )}

      {(visitedTabs.has('report') || tab === 'report') && (
        <section
          className="mlite-tab-panel"
          hidden={tab !== 'report'}
          aria-label="对局战报"
          ref={el => { panelRefs.current.report = el; }}
          onScroll={e => { tabScrollRef.current.report = e.currentTarget.scrollTop; }}
        >
          <div className="mlite-body">
            <div className="d-report-domain-switch is-mobile" role="tablist" aria-label="战报视图切换">
              <div className="d-report-domain-tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected={reportSubTab === 'match'}
                  className={reportSubTab === 'match' ? 'is-active' : undefined}
                  onClick={() => setReportSubTab('match')}
                >
                  单局战报
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={reportSubTab === 'career'}
                  className={reportSubTab === 'career' ? 'is-active' : undefined}
                  onClick={() => setReportSubTab('career')}
                >
                  生涯档案
                  {careerLedger.activeCount > 0 && <i>{careerLedger.activeCount}</i>}
                </button>
              </div>
            </div>
            {reportSubTab === 'career' && (
              <CareerArchiveView
                compact
                entries={careerLedger.entries}
                loading={careerLedger.loading}
                backfillCount={careerLedger.backfillCount}
                availableReportIds={availableMobileReportIds}
                onJumpToReport={() => setReportSubTab('match')}
              />
            )}
            <div hidden={reportSubTab !== 'match'} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {rounds.length > 0 ? (
              <section className="mlite-panel" aria-label="本局回合漏兜矩阵">
                <div className="mlite-panel-head">
                  <span>// 本局 R01–R{String(curRound).padStart(2, '0')} 回合汇总</span>
                  <span style={{ color: '#94a3b8', fontWeight: 600 }}>
                    漏{capture?.leak?.cumLeaks ?? 0} · 兜{capture?.leak?.cumAssisted ?? 0} · 逃{capture?.leak?.cumEscaped ?? 0}
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="mlite-matrix-table">
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>回合</th>
                        {(Array.isArray(capture?.seats) ? capture.seats : []).map(s => (
                          <th key={s.seat} className={s.isSelf ? 'is-self-col' : undefined} title={s.name}>
                            <span className="mlite-matrix-seat-head">
                              {s.isSelf && <em className="mlite-matrix-me">我·</em>}
                              <span className="mlite-matrix-seat-name">{s.name}</span>
                            </span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...rounds].reverse().map(r => (
                        <tr key={r.round}>
                          <td style={{ textAlign: 'left', fontWeight: 800, color: r.totalEscaped > 0 ? '#ff8080' : '#cbd5e1' }}>
                            R{String(r.round).padStart(2, '0')}
                          </td>
                          {(Array.isArray(capture?.seats) ? capture.seats : []).map(s => {
                            const cell = (Array.isArray(r?.seats) ? r.seats : []).find(x => x.seat === s.seat);
                            if (!cell) {
                              return (
                                <td key={s.seat} className="is-elim-cell" title="该回合已淘汰或缺席">
                                  <span style={{ color: '#64748b' }}>—</span>
                                </td>
                              );
                            }
                            return (
                              <td key={s.seat}>
                                {cell.assisted === 0 && cell.leaked === 0 ? (
                                  <span style={{ color: '#475569' }}>0</span>
                                ) : (
                                  <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '2px 4px', justifyContent: 'center' }}>
                                    {cell.assisted > 0 && <b style={{ color: '#67e8f9' }}>兜+{cell.assisted}</b>}
                                    {cell.leaked > 0 && (
                                      <b style={{ color: cell.escaped > 0 ? '#ff8080' : '#fbbf24' }}>
                                        漏{cell.leaked}{cell.escaped > 0 ? `(逃${cell.escaped})` : ''}
                                      </b>
                                    )}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : (
              <section className="mlite-panel">
                <div className="mlite-empty">
                  {supported
                    ? '开启「实况」页本机抓包进入对局后，此处自动生成 R01–R15 回合漏兜汇总矩阵'
                    : lanSync.supported
                      ? '当前环境未接入安卓本机抓包桥；可点击顶部「副屏」同步电脑端数据，或展开下方手动记牌备用战报'
                      : '当前环境未接入安卓本机抓包桥；可展开下方手动记牌备用战报，或在安装 Android APK / 连接电脑网页副屏后自动生成 R01–R15 矩阵'}
                </div>
              </section>
            )}
            <details className="mlite-legacy-manual-report">
              <summary>手动记牌战报（旧版备用）</summary>
              <div className="mlite-legacy-manual-report-body">
                <Suspense fallback={<div style={{ padding: 16 }}>正在载入战报…</div>}>
                  <MatchReport sharedLanSync={lanSync} hasActiveComp={false} embedded />
                </Suspense>
              </div>
            </details>
            </div>
          </div>
        </section>
      )}

      {/* Fixed Bottom 3-Tab Navigation (方案 1：实况 / 出怪 / 战报) */}
      <nav className="mlite-bottom-nav" role="tablist" aria-label="战报仪底栏导航">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'live'}
          className={tab === 'live' ? 'is-active' : ''}
          onClick={() => switchTab('live')}
        >
          <Activity size={13} />实况
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'waves'}
          className={tab === 'waves' ? 'is-active' : ''}
          onClick={() => switchTab('waves')}
        >
          <ListTree size={13} />出怪
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'report'}
          className={tab === 'report' ? 'is-active' : ''}
          onClick={() => switchTab('report')}
        >
          <BookOpen size={13} />战报
        </button>
      </nav>

      {sysMenuOpen && (
        <div className="m-modal-backdrop" onClick={() => setSysMenuOpen(false)}>
          <section className="m-sysmenu-card" role="dialog" aria-modal="true" aria-label="系统与账号菜单" onClick={e => e.stopPropagation()}>
            <div className="m-sysmenu-head">
              <h2>战报仪菜单</h2>
              <button type="button" className="mlite-top-btn" aria-label="关闭菜单" onClick={() => setSysMenuOpen(false)}><X size={14} /></button>
            </div>
            <div className="m-sysmenu-scroll">
              <div className="m-sysmenu-theme-row">
                <span className="m-sysmenu-row-label"><Palette size={13} /><span>界面主题</span></span>
                <div className="m-sysmenu-theme-seg" role="radiogroup" aria-label="主题切换">
                  {TERMINAL_THEMES.map((t) => {
                    const active = themeId === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={active ? `is-active is-${t.id}` : undefined}
                        title={`${t.fullTitle}：${t.subtitle}`}
                        onClick={() => handleSelectTheme(t.id)}
                      >
                        <span className={`m-theme-swatch ${t.swatchClass}`} aria-hidden="true" />
                        <span>{t.shortLabel || t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="m-sysmenu-theme-row m-sysmenu-font-row">
                <span className="m-sysmenu-row-label"><Type size={13} /><span>字号大小</span></span>
                <div className="m-sysmenu-font-seg" role="radiogroup" aria-label="切换界面字号">
                  {FONT_SCALES.map((f) => {
                    const active = fontScale === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={active ? 'is-active' : undefined}
                        title={f.description}
                        onClick={() => setFontScale(applyFontScale(f.id))}
                      >
                        <strong>{f.shortLabel || f.label}</strong>
                        <small>{f.percentLabel}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
              {overlay && Boolean(getLiteOverlayBridge()?.setRibbonDock) && (
                <div className="m-sysmenu-theme-row">
                  <span className="m-sysmenu-row-label"><SlidersHorizontal size={13} /><span>悬浮伴生条与丝带</span></span>
                  <div className="m-ov-sysmenu-hud-grid">
                    <div className="m-ov-comp-ctrl-group">
                      <span>停靠</span>
                      {(['center', 'right', 'left'] as const).map(d => (
                        <button
                          key={d}
                          type="button"
                          aria-pressed={liteHudPrefs.dock === d}
                          onClick={() => {
                            getLiteOverlayBridge()?.setRibbonDock?.(d);
                            setLiteHudPrefs(prev => ({ ...prev, dock: d }));
                          }}
                        >
                          {d === 'center' ? '顶中' : d === 'right' ? '顶右' : '顶左'}
                        </button>
                      ))}
                    </div>
                    <div className="m-ov-comp-ctrl-group">
                      <span>伴生风</span>
                      <button
                        type="button"
                        aria-pressed={liteHudPrefs.leftStyle === 'minimal'}
                        onClick={() => {
                          getLiteOverlayBridge()?.setLeftCompanionStyle?.('minimal');
                          setLiteHudPrefs(prev => ({ ...prev, leftStyle: 'minimal' }));
                        }}
                      >
                        极简半透
                      </button>
                      <button
                        type="button"
                        aria-pressed={liteHudPrefs.leftStyle === 'frosted'}
                        onClick={() => {
                          getLiteOverlayBridge()?.setLeftCompanionStyle?.('frosted');
                          setLiteHudPrefs(prev => ({ ...prev, leftStyle: 'frosted' }));
                        }}
                      >
                        磨砂卡片
                      </button>
                    </div>
                    <div className="m-ov-comp-ctrl-group">
                      <span>屏距微调</span>
                      <button
                        type="button"
                        aria-pressed={liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === -1}
                        title="自动适配挖孔/超宽屏"
                        onClick={() => {
                          handleSetLiteCutoutMarginPct(-1);
                          handleUpdateLiteCalibration({ cutoutMode: -1 });
                        }}
                      >
                        自动
                      </button>
                      <button
                        type="button"
                        aria-pressed={liteHudPrefs.cutoutMarginPct === 0 || (liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === 0)}
                        title="去掉游戏占位栏/全面屏延伸到挖孔区时点此归零，同时校准左框与商店描框"
                        onClick={() => {
                          if (typeof getLiteOverlayBridge()?.setOverlayCalibration === 'function') {
                            handleUpdateLiteCalibration({ cutoutMode: 0 });
                          } else {
                            handleSetLiteCutoutMarginPct(0);
                          }
                        }}
                      >
                        0%无占位
                      </button>
                      {typeof getLiteOverlayBridge()?.setOverlayCalibration === 'function' && (
                        <button
                          type="button"
                          aria-pressed={liteHudPrefs.cutoutMarginPct < 0 && liteHudPrefs.calibration.cutoutMode === 1}
                          title="仅避让摄像头挖孔所在一侧（解决单侧偏位）"
                          onClick={() => handleUpdateLiteCalibration({ cutoutMode: 1 })}
                        >
                          仅挖孔侧
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="减小屏距"
                        disabled={liteHudPrefs.cutoutMarginPct === 0}
                        onClick={() => {
                          const next = liteHudPrefs.cutoutMarginPct < 0 ? 0 : Math.max(0, liteHudPrefs.cutoutMarginPct - 1);
                          handleSetLiteCutoutMarginPct(next);
                        }}
                      >
                        -
                      </button>
                      <span className="m-ov-cutout-val">
                        {liteHudPrefs.cutoutMarginPct < 0
                          ? (liteHudPrefs.calibration.cutoutMode === 0 ? '无占位' : liteHudPrefs.calibration.cutoutMode === 1 ? '单侧' : liteHudPrefs.calibration.cutoutMode === 2 ? '对称' : '自动')
                          : `${liteHudPrefs.cutoutMarginPct}%`}
                      </span>
                      <button
                        type="button"
                        aria-label="增大屏距"
                        disabled={liteHudPrefs.cutoutMarginPct >= 12}
                        onClick={() => {
                          const next = liteHudPrefs.cutoutMarginPct < 0 ? 1 : Math.min(12, liteHudPrefs.cutoutMarginPct + 1);
                          handleSetLiteCutoutMarginPct(next);
                        }}
                      >
                        +
                      </button>
                      {typeof getLiteOverlayBridge()?.triggerCalibrationPreview === 'function' && (
                        <button
                          type="button"
                          title="显示8秒左框与商店槽位对齐线框"
                          onClick={() => handleTriggerLiteCalibrationPreview(8000)}
                        >
                          线框8s
                        </button>
                      )}
                    </div>
                    <div className="m-ov-comp-ctrl-group">
                      <span>折叠形态</span>
                      <button
                        type="button"
                        aria-pressed={!liteHudPrefs.legacyBall}
                        onClick={() => {
                          if (!liteHudPrefs.legacyBall) return;
                          const next = Boolean(getLiteOverlayBridge()?.toggleLegacyBall?.());
                          setLiteHudPrefs(prev => ({ ...prev, legacyBall: next }));
                        }}
                      >
                        顶栏丝带
                      </button>
                      <button
                        type="button"
                        aria-pressed={liteHudPrefs.legacyBall}
                        onClick={() => {
                          if (liteHudPrefs.legacyBall) return;
                          const next = Boolean(getLiteOverlayBridge()?.toggleLegacyBall?.());
                          setLiteHudPrefs(prev => ({ ...prev, legacyBall: next }));
                        }}
                      >
                        缩为悬浮球
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <TelemetryPrivacyToggle variant="mobile" />
              <div className="m-sysmenu-list">
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setShopTargetSheetOpen(true); }}>
                  <Crosshair size={14} />
                  <span className="m-sysmenu-item-text">商店描框目标库</span>
                  <span className="m-sysmenu-badge">{liteHudPrefs.shopHighlight ? '已开' : '已关'}</span>
                </button>
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setTicketModalOpen(true); }}>
                  <MessageSquarePlus size={14} />
                  <span className="m-sysmenu-item-text">工单与意见反馈</span>
                  {adminOpenTickets > 0 ? <span className="m-sysmenu-badge is-alert">{adminOpenTickets} 待处理</span> : <span className="m-sysmenu-badge">截图 / 视频</span>}
                </button>
                {(lanSync.supported || lanHost.supported) && (
                  <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setLanModal(true); }}>
                    <Wifi size={14} />
                    <span className="m-sysmenu-item-text">无线 / USB 副屏与投屏</span>
                    <span className="m-sysmenu-badge">
                      {lanSync.lan?.status === 'connected'
                        ? '已连接'
                        : lanHost.hostState?.enabled
                          ? `广播中(${lanHost.hostState.peerCount})`
                          : '配对'}
                    </span>
                  </button>
                )}
                {window.PRTSUpdate && (
                  <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setHotUpdateOpenSignal(n => n + 1); }}>
                    <Download size={14} />
                    <span className="m-sysmenu-item-text">版本与热更新</span>
                    <span className={`m-sysmenu-badge${hotUpdateSummary?.hasUpdate ? ' is-alert' : ''}`}>{hotUpdateSummary?.label || '检查更新'}</span>
                  </button>
                )}
              </div>
              <button
                type="button"
                className="m-sysmenu-account"
                onClick={() => { setSysMenuOpen(false); setAuthModalState({ open: true }); }}
              >
                <span className="m-sysmenu-avatar"><User size={15} /></span>
                <span className="m-sysmenu-account-meta">
                  <strong>{plazaSession ? plazaSession.user.nickname : '登录 / 注册账号'}</strong>
                  <small>{plazaSession ? plazaSession.user.email : '登录后可提交反馈工单与附带截图/视频'}</small>
                </span>
              </button>
            </div>
          </section>
        </div>
      )}

      {lanModal && (
        <div className="m-modal-backdrop" onClick={() => setLanModal(false)}>
          <section className="m-confirm m-lan-modal" role="dialog" aria-modal="true" aria-label="无线副屏配对" onClick={e => e.stopPropagation()}>
            <div className="mr-modal-head">
              <strong>无线 / USB 副屏与投屏</strong>
              <button type="button" className="mlite-top-btn" aria-label="关闭无线副屏设置" onClick={() => setLanModal(false)}><X size={14} /></button>
            </div>
            <MobileLanPanel
              defaultExpanded
              sharedLan={lanSync.lan}
              onConnect={lanSync.connect}
              onDisconnect={lanSync.disconnect}
              sharedHost={lanHost.hostState}
              hostSupported={lanHost.supported}
              onToggleHost={lanHost.setEnabled}
              onRefreshHostPin={lanHost.refreshPin}
              onImportReport={handleImportLanReport}
            />
          </section>
        </div>
      )}

      {lightboxImage && (
        <ImageLightboxModal
          initialUrl={lightboxImage.url}
          initialTitle={lightboxImage.title}
          onClose={() => setLightboxImage(null)}
        />
      )}
      <PlazaAuthModal
        open={authModalState.open}
        session={plazaSession}
        hint={authModalState.hint}
        onSessionChange={next => setPlazaSession(next)}
        onClose={() => setAuthModalState({ open: false })}
      />
      <FeedbackTicketModal
        open={ticketModalOpen}
        session={plazaSession}
        activeTheme={themeId}
        onClose={() => setTicketModalOpen(false)}
        onRequireAuth={hint => setAuthModalState({ open: true, hint })}
        onOpenImage={(url, title) => setLightboxImage({ url, title })}
        onAdminOpenCountChange={setAdminOpenTickets}
      />
      <MobileShopTargetSheet
        open={shopTargetSheetOpen}
        onClose={() => setShopTargetSheetOpen(false)}
        productMode="telemetry"
        overlay={overlay}
        enabled={liteHudPrefs.shopHighlight}
        onToggleEnabled={handleSetLiteShopHighlight}
        round={curRound}
        liveShopLevel={liteSelfShopLevel}
        bannedCovenants={capture?.bannedCovenants}
        bannedOperators={capture?.bannedOperators}
        cutoutMarginPct={liteHudPrefs.cutoutMarginPct}
        onSetCutoutMarginPct={typeof getLiteOverlayBridge()?.setCutoutMarginPct === 'function' ? handleSetLiteCutoutMarginPct : undefined}
        calibration={liteHudPrefs.calibration}
        diagnostics={liteHudPrefs.diagnostics}
        onUpdateCalibration={typeof getLiteOverlayBridge()?.setOverlayCalibration === 'function' ? handleUpdateLiteCalibration : undefined}
        onTriggerCalibrationPreview={overlay && typeof getLiteOverlayBridge()?.triggerCalibrationPreview === 'function' ? handleTriggerLiteCalibrationPreview : undefined}
      />
    </div>
  );
}
