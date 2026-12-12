// 青逝痕 Tenkinoko 制作
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Crosshair,
  Download,
  Import,
  MessageSquarePlus,
  MessageSquareWarning,
  Palette,
  Search,
  ShieldBan,
  SlidersHorizontal,
  Star,
  Type,
  User,
  Wifi,
  X,
} from 'lucide-react';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES, META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { buildOperatorSearchIndex, matchesOperatorQuery } from '../data/operatorSearchAlias';
import { CURRENT_SEQUENCE_ID, getActiveSeasonCatalog, resolveCompSequence } from '../data/seasonCatalog';
import {
  classifyBannedOperators,
  evaluateCompUnderBans,
  getRecommendedPaceForRound,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
} from '../utils/tacticalLogic';
import { MOBILE_FAVORITES_KEY, MOBILE_SESSION_KEY, mobileReducer, restoreFavorites, restoreSession, toggleFavoriteId, type OperatorOwnership } from './mobileSession';
import { useCovenantScanner } from './CovenantScanner';
import type { CovenantScan } from './covenantScan';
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
  type AndroidShopTargetsPayload,
} from './MobileShopTargetSheet';
export { buildAndroidShopTargetsPayload, type AndroidShopTargetsPayload };
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { mentionedOperators, roundOperators } from './guideContent';
import {
  buildLanJournalImportPayload,
  isSecondScreenActive,
  MobileLanPanel,
  useMobileLanHost,
  useMobileLanSync,
  useOverlayInputFocus,
} from './MobileLanPanel';
import { readBattleReport, type BattleReport } from '../desktop/battleReportData';
import { CareerArchiveView } from '../desktop/CareerArchiveView';
import { extractCareerEntryFromMobileCapture } from '../desktop/careerLedger';
import { useCareerLedger } from '../desktop/useCareerLedger';
import { useMobileMetaTelemetryReporter } from '../desktop/useMetaTelemetryReporter';
import { TelemetryPrivacyToggle } from '../shared/TelemetryPrivacyToggle';
import { computeMobilePrepReadyState } from '../desktop/hudTelemetryViewModel';
import {
  MobileBossRankCard,
  MobileCaptureToggle,
  MobileLeakEnemiesPanel,
  MobileNextWavesPanel,
  MobileSeatCards,
  resolveMobileLeakEnemies,
  resolveMobileNextTwoWaves,
  useMobileCaptureSync,
} from './MobileCapturePanel';
import { isOverlayRuntime, parseOverlayExpandEvent, readBestNativeLiveRound, useRoundScannerSync, type RoundSyncProgress } from './RoundSync';
import { StrategyBadge } from '../components/StrategyBadge';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { loadoutSummary, summarizeBlockedReasons } from '../components/guidePresentation';

const MobileReference = lazy(() =>
  import('./MobileReference').then(m => ({ default: m.MobileReference })),
);
const MobileGuide = lazy(() =>
  import('./MobileGuide').then(m => ({ default: m.MobileGuide })),
);
const MatchReport = lazy(() => import('./MatchReport'));
const MobileSecondScreen = lazy(() =>
  import('./MobileSecondScreen').then(m => ({ default: m.MobileSecondScreen })),
);
import { FeedbackTicketModal } from '../components/FeedbackTicketModal';
import { PlazaAuthModal } from '../components/PlazaAuthModal';
import {
  fetchFeedbackTickets,
  fetchMe,
  loadStoredPlazaSession,
  saveStoredPlazaSession,
  type PlazaSession,
} from '../shared/plazaApi';
import {
  buildPlazaGuidesAndMaps,
  EMPTY_PLAZA_CACHE,
  loadCachedPlazaState,
  syncPlazaCacheIncremental,
  type PlazaCacheState,
} from '../shared/plazaSyncStore';
import { importLineupFromShareInput } from '../shared/lineupShareCode';
import { workshopLineupToMetaCompGuide } from '../desktop/lineupWorkshopModel';
import { applyDesktopTheme, getTerminalThemeMeta, nextTerminalTheme, readDesktopTheme, subscribeDesktopTheme, TERMINAL_THEMES, type DesktopThemeId } from '../desktop/desktopTheme';
import { applyFontScale, FONT_SCALES, readFontScale, subscribeFontScale, type FontScaleId } from '../shared/fontScale';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import './mobile.css';
import '../desktop/careerArchive.css';
import { MobileHotUpdateControl, type MobileHotUpdateSummary } from './MobileHotUpdateControl';
import './telemetryMobile.css';
import './mobileClosureTheme.css';
import './mobileTerminalThemes.css';

const MOBILE_IMPORTED_COMPS_KEY = 'prts-mobile-imported-comps-v1';
export const MOBILE_UI_STATE_KEY = 'prts:mobile-ui-state:v1';

interface MobileUiStateSnapshot {
  ovTab?: OverlayDrawerTab;
  planPool?: PlanPoolTab;
  difficulty?: string;
  planQuery?: string;
  reportCum?: boolean;
  reportRound?: number;
  reportSubTab?: 'match' | 'career';
  scrollByStep?: Partial<Record<MobileStep, number>>;
}

function readMobileUiState(): MobileUiStateSnapshot | null {
  const tryRead = (store: Storage | undefined): MobileUiStateSnapshot | null => {
    try {
      if (!store) return null;
      const raw = store.getItem(MOBILE_UI_STATE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object') return null;
      const validOvTabs = new Set<OverlayDrawerTab>(['round', 'roster', 'equip', 'board', 'telem']);
      const validPools = new Set<PlanPoolTab>(['s1', 'local', 's0']);
      const rawScroll = obj.scrollByStep && typeof obj.scrollByStep === 'object' ? (obj.scrollByStep as Record<string, unknown>) : null;
      const scrollByStep: Partial<Record<MobileStep, number>> = {};
      if (rawScroll) {
        for (const step of ['ban', 'plans', 'guide', 'report', 'library'] as const) {
          const v = rawScroll[step];
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) scrollByStep[step] = Math.trunc(v);
        }
      }
      return {
        ovTab: typeof obj.ovTab === 'string' && validOvTabs.has(obj.ovTab as OverlayDrawerTab) ? (obj.ovTab as OverlayDrawerTab) : undefined,
        planPool: typeof obj.planPool === 'string' && validPools.has(obj.planPool as PlanPoolTab) ? (obj.planPool as PlanPoolTab) : undefined,
        difficulty: typeof obj.difficulty === 'string' ? obj.difficulty.slice(0, 24) : undefined,
        planQuery: typeof obj.planQuery === 'string' ? obj.planQuery.slice(0, 80) : undefined,
        reportCum: typeof obj.reportCum === 'boolean' ? obj.reportCum : undefined,
        reportRound: typeof obj.reportRound === 'number' && Number.isFinite(obj.reportRound) ? Math.max(1, Math.min(15, Math.trunc(obj.reportRound))) : undefined,
        reportSubTab: obj.reportSubTab === 'career' ? 'career' : obj.reportSubTab === 'match' ? 'match' : undefined,
        scrollByStep,
      };
    } catch {
      return null;
    }
  };
  return tryRead(typeof sessionStorage !== 'undefined' ? sessionStorage : undefined)
    ?? tryRead(typeof localStorage !== 'undefined' ? localStorage : undefined);
}

function writeMobileUiState(snapshot: MobileUiStateSnapshot): void {
  const serialized = JSON.stringify(snapshot);
  try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(MOBILE_UI_STATE_KEY, serialized); } catch {}
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(MOBILE_UI_STATE_KEY, serialized); } catch {}
}

function detectLandscapeViewport(): boolean {
  if (typeof window === 'undefined') return true;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return true;
  return w >= h;
}

function syncHorizontalScrollFade(el: HTMLElement | null) {
  if (!el) return;
  const maxScroll = el.scrollWidth - el.clientWidth;
  if (maxScroll <= 2) {
    el.removeAttribute('data-fade-left');
    el.removeAttribute('data-fade-right');
    return;
  }
  if (el.scrollLeft > 4) el.setAttribute('data-fade-left', 'true');
  else el.removeAttribute('data-fade-left');
  if (el.scrollLeft < maxScroll - 4) el.setAttribute('data-fade-right', 'true');
  else el.removeAttribute('data-fade-right');
}

function revealActiveHorizontalItem(el: HTMLElement | null) {
  if (!el) return;
  if (el.scrollWidth > el.clientWidth + 2) {
    const active = el.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"], .is-active');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }
  syncHorizontalScrollFade(el);
}

type MobileStep = 'ban' | 'plans' | 'guide' | 'report' | 'library';
type PlanPoolTab = 's1' | 's0' | 'local';
type OverlayDrawerTab = 'round' | 'roster' | 'equip' | 'board' | 'telem';
type HudDock = 'center' | 'right' | 'left';
type HudLeftMode = 'auto' | 'bonds' | 'leak' | 'dps' | 'off';
type HudLeftStyle = 'minimal' | 'frosted';

interface HudV2Prefs {
  dock: HudDock;
  leftMode: HudLeftMode;
  leftStyle: HudLeftStyle;
  widePanel: boolean;
  alphaIndex: number;
  alphaPct: number;
  legacyBall: boolean;
  theme: DesktopThemeId;
  shopHighlight: boolean;
  cutoutMarginPct: number;
  calibration: AndroidOverlayCalibration;
  diagnostics: AndroidOverlayDiagnostics;
}

interface PrtsOverlayHudV2Bridge {
  getCurrentRound?(): number;
  updateStrip?(round: number, headline: string, detail: string): void;
  updateStripFull?(round: number, tier: number, headline: string, grabHint: string, detail: string): void;
  updateStripV2?(
    round: number, tier: number, prevTier: number, headline: string, grabHint: string,
    progressText: string, banWarning: string, loadoutHint: string, fallbackAdvice: string, detail: string,
  ): void;
  enterStrip?(locked: boolean): void;
  setFocusable?(focusable: boolean): void;
  stopScreenShare?(): void;
  getHudPrefsJson?(): string;
  setRibbonDock?(dock: HudDock): void;
  setLeftCompanionMode?(mode: HudLeftMode): void;
  setLeftCompanionStyle?(style: HudLeftStyle): void;
  setHudTheme?(theme: DesktopThemeId): void;
  toggleWidePanel?(): boolean;
  cyclePanelAlpha?(): number;
  toggleLegacyBall?(): boolean;
  collapseDrawer?(): void;
  stopOverlay?(): void;
  setShopTargets?(json: string): void;
  setShopHighlightEnabled?(enabled: boolean): void;
  setCutoutMarginPct?(pct: number): void;
  setOverlayCalibration?(json: string): void;
  triggerCalibrationPreview?(durationMs: number): void;
}

function getOverlayBridge(): PrtsOverlayHudV2Bridge | undefined {
  return typeof window !== 'undefined'
    ? (window.PRTSOverlay as PrtsOverlayHudV2Bridge | undefined)
    : undefined;
}

const HUD_DOCK_ORDER: readonly HudDock[] = ['center', 'right', 'left'];
const HUD_DOCK_LABELS: Record<HudDock, string> = { center: '顶中', right: '顶右', left: '顶左' };
const HUD_LEFT_MODE_OPTIONS: ReadonlyArray<{ id: HudLeftMode; label: string }> = [
  { id: 'auto', label: '自动' },
  { id: 'bonds', label: '盟约' },
  { id: 'leak', label: '漏兜' },
  { id: 'dps', label: 'DPS' },
  { id: 'off', label: '关' },
];
const OVERLAY_TABS: ReadonlyArray<{ id: OverlayDrawerTab; label: string }> = [
  { id: 'round', label: '本回合跟打' },
  { id: 'roster', label: '完整阵容' },
  { id: 'equip', label: '出装' },
  { id: 'board', label: '站位·全程' },
  { id: 'telem', label: '漏兜·DPS' },
];

export function parseHudPrefsJson(raw: unknown, fallbackTheme: DesktopThemeId = 'closure'): HudV2Prefs {
  const defaults: HudV2Prefs = {
    dock: 'center',
    leftMode: 'auto',
    leftStyle: 'minimal',
    widePanel: false,
    alphaIndex: 0,
    alphaPct: 100,
    legacyBall: false,
    theme: fallbackTheme,
    shopHighlight: true,
    cutoutMarginPct: -1,
    calibration: { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION },
    diagnostics: {},
  };
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return defaults;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return defaults;
  const dock: HudDock = obj.dock === 'right' || obj.dock === 'left' || obj.dock === 'center' ? obj.dock : defaults.dock;
  const leftMode: HudLeftMode =
    obj.leftMode === 'auto' || obj.leftMode === 'bonds' || obj.leftMode === 'leak' || obj.leftMode === 'dps' || obj.leftMode === 'off'
      ? obj.leftMode
      : defaults.leftMode;
  const leftStyle: HudLeftStyle = obj.leftStyle === 'frosted' || obj.leftStyle === 'minimal' ? obj.leftStyle : defaults.leftStyle;
  const alphaIndex = typeof obj.alphaIndex === 'number' && Number.isFinite(obj.alphaIndex)
    ? Math.max(0, Math.min(2, Math.trunc(obj.alphaIndex)))
    : defaults.alphaIndex;
  const alphaPct = typeof obj.alphaPct === 'number' && Number.isFinite(obj.alphaPct)
    ? Math.trunc(obj.alphaPct)
    : (alphaIndex === 1 ? 86 : alphaIndex === 2 ? 72 : 100);
  const theme: DesktopThemeId =
    obj.theme === 'closure' || obj.theme === 'protocol' || obj.theme === 'ursus' || obj.theme === 'endfield'
      ? obj.theme
      : defaults.theme;
  const shopHighlight = typeof obj.shopHighlight === 'boolean' ? obj.shopHighlight : defaults.shopHighlight;
  const rawCutout = obj.cutoutMarginPct;
  const cutoutMarginPct = typeof rawCutout === 'number' && Number.isFinite(rawCutout)
    ? (rawCutout < 0 ? -1 : Math.max(0, Math.min(12, Math.trunc(rawCutout))))
    : defaults.cutoutMarginPct;
  const clampInt = (val: unknown, min: number, max: number, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.trunc(val))) : fallback;
  const rawCutoutMode = clampInt(obj.calCutoutMode, -1, 2, -1) as -1 | 0 | 1 | 2;
  const calibration: AndroidOverlayCalibration = {
    uiScalePct: clampInt(obj.calUiScale, 90, 100, DEFAULT_ANDROID_OVERLAY_CALIBRATION.uiScalePct),
    leftOffsetXRef: clampInt(obj.calLeftX, -120, 120, DEFAULT_ANDROID_OVERLAY_CALIBRATION.leftOffsetXRef),
    leftOffsetYRef: clampInt(obj.calLeftY, -120, 120, DEFAULT_ANDROID_OVERLAY_CALIBRATION.leftOffsetYRef),
    shopOffsetXRef: clampInt(obj.calShopX, -120, 120, DEFAULT_ANDROID_OVERLAY_CALIBRATION.shopOffsetXRef),
    shopOffsetYRef: clampInt(obj.calShopY, -120, 120, DEFAULT_ANDROID_OVERLAY_CALIBRATION.shopOffsetYRef),
    shopScalePct: clampInt(obj.calShopScale, 85, 115, DEFAULT_ANDROID_OVERLAY_CALIBRATION.shopScalePct),
    cutoutMode: rawCutoutMode,
  };
  const diagnostics: AndroidOverlayDiagnostics = {
    screenWidth: typeof obj.screenWidth === 'number' && obj.screenWidth > 0 ? Math.trunc(obj.screenWidth) : undefined,
    screenHeight: typeof obj.screenHeight === 'number' && obj.screenHeight > 0 ? Math.trunc(obj.screenHeight) : undefined,
    cutoutLeft: typeof obj.cutoutLeft === 'number' ? Math.max(0, Math.trunc(obj.cutoutLeft)) : undefined,
    cutoutRight: typeof obj.cutoutRight === 'number' ? Math.max(0, Math.trunc(obj.cutoutRight)) : undefined,
    autoInsetLocked: typeof obj.autoInsetLocked === 'boolean' ? obj.autoInsetLocked : undefined,
    autoInsetLeft: typeof obj.autoInsetLeft === 'number' && obj.autoInsetLeft >= 0 ? Math.trunc(obj.autoInsetLeft) : undefined,
    autoInsetRight: typeof obj.autoInsetRight === 'number' && obj.autoInsetRight >= 0 ? Math.trunc(obj.autoInsetRight) : undefined,
    targetCount: typeof obj.targetCount === 'number' && obj.targetCount >= 0 ? Math.trunc(obj.targetCount) : undefined,
  };
  return {
    dock,
    leftMode,
    leftStyle,
    widePanel: Boolean(obj.widePanel),
    alphaIndex,
    alphaPct,
    legacyBall: Boolean(obj.legacyBall),
    theme,
    shopHighlight,
    cutoutMarginPct,
    calibration,
    diagnostics,
  };
}

export type MobileCompScoreTier = 'tier-s' | 'tier-a' | 'tier-b' | 'tier-c';

export function resolveCompScoreTier(
  score: number,
  status?: 'optimal' | 'viable' | 'blocked',
): MobileCompScoreTier {
  if (status === 'blocked' || !Number.isFinite(score) || score < 65) return 'tier-c';
  if (score >= 95) return 'tier-s';
  if (score >= 82) return 'tier-a';
  return 'tier-b';
}
const EMPTY_OWNED_MAP: Record<string, OperatorOwnership> = {};
const opSearchIndexCache = new Map<string, string>();
function canonicalOpName(rawName: string): string {
  return resolveOperatorAvatars(rawName)[0]?.cleanName || rawName;
}
function getCachedOpSearchIndex(name: string): string {
  let idx = opSearchIndexCache.get(name);
  if (idx === undefined) {
    idx = buildOperatorSearchIndex(name, '');
    opSearchIndexCache.set(name, idx);
  }
  return idx;
}
function buildCompSearchIndex(comp: MetaCompGuide): string {
  const parts: string[] = [
    comp.title,
    comp.subtitle || '',
    comp.strategist || '',
    comp.difficulty || '',
    comp.authorNickname || '',
    ...(comp.covenants || []),
  ];
  const seenOps = new Set<string>();
  for (const phase of comp.phases || []) {
    for (const op of [...(phase.fieldOperators || []), ...(phase.benchOperators || [])]) {
      const resolved = resolveOperatorAvatars(op.name);
      if (resolved.length > 0) {
        for (const item of resolved) {
          const clean = item.cleanName || op.name;
          if (!seenOps.has(clean)) {
            seenOps.add(clean);
            parts.push(getCachedOpSearchIndex(clean));
          }
        }
      } else if (!seenOps.has(op.name)) {
        seenOps.add(op.name);
        parts.push(getCachedOpSearchIndex(op.name));
      }
    }
  }
  return parts.filter(Boolean).join(' ').toLowerCase();
}

export { readBestNativeLiveRound };

function loadMobileImportedComps(): MetaCompGuide[] {
  try {
    const raw = localStorage.getItem(MOBILE_IMPORTED_COMPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export interface MobileAppProps {
  initialOvPickerOpen?: boolean;
  initialOvPickerPool?: PlanPoolTab;
}

export default function MobileApp(props: MobileAppProps) {
  const [session, dispatch] = useReducer(mobileReducer, null, () => {
    try { return restoreSession(localStorage.getItem(MOBILE_SESSION_KEY)); } catch { return restoreSession(null); }
  });
  const [favorites, setFavorites] = useState<string[]>(() => {
    try { return restoreFavorites(localStorage.getItem(MOBILE_FAVORITES_KEY)); } catch { return []; }
  });
  const [storageError, setStorageError] = useState(false);
  const [operatorQuery, setOperatorQuery] = useState('');
  const [opBanExpanded, setOpBanExpanded] = useState(false);
  const [opPickerOpen, setOpPickerOpen] = useState(false);
  const [opPickerScope, setOpPickerScope] = useState<'banned' | 'secondary' | 'all'>('all');
  const [opPickerLimit, setOpPickerLimit] = useState(36);
  const savedMobileUiRef = useRef<MobileUiStateSnapshot | null | undefined>(undefined);
  if (savedMobileUiRef.current === undefined) {
    savedMobileUiRef.current = readMobileUiState();
  }
  const savedMobileUi = savedMobileUiRef.current;
  const [difficulty, setDifficulty] = useState(() => savedMobileUi?.difficulty ?? '全部');
  const [planPool, setPlanPool] = useState<PlanPoolTab>(() => savedMobileUi?.planPool ?? 's1');
  const [planQuery, setPlanQuery] = useState(() => savedMobileUi?.planQuery ?? '');
  const [isLandscapeViewport, setIsLandscapeViewport] = useState<boolean>(detectLandscapeViewport);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsLandscapeViewport(detectLandscapeViewport());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);
  const planSearchInputRef = useRef<HTMLInputElement>(null);
  const planPoolSegRef = useRef<HTMLDivElement>(null);
  const difficultyChipsRef = useRef<HTMLDivElement>(null);
  const correctionContentRef = useRef<HTMLDivElement>(null);
  const opPickerSectionRef = useRef<HTMLElement>(null);
  const scrollToOpPickerRef = useRef(false);
  const [themeId, setThemeId] = useState<DesktopThemeId>(readDesktopTheme);
  useEffect(() => subscribeDesktopTheme(setThemeId), []);
  const overlay = isOverlayRuntime();
  const overlayBridge = getOverlayBridge();
  const hasNativeOverlayBridge = Boolean(overlayBridge && typeof overlayBridge.getHudPrefsJson === 'function');
  const hasNativeHudV2 = Boolean(overlay && hasNativeOverlayBridge);
  const [hudPrefs, setHudPrefs] = useState<HudV2Prefs>(() => {
    const initialTheme = readDesktopTheme();
    if (!overlayBridge?.getHudPrefsJson) {
      return parseHudPrefsJson(null, initialTheme);
    }
    try {
      return parseHudPrefsJson(overlayBridge.getHudPrefsJson(), initialTheme);
    } catch {
      return parseHudPrefsJson(null, initialTheme);
    }
  });
  const [ovTab, setOvTab] = useState<OverlayDrawerTab>(() => savedMobileUi?.ovTab ?? 'round');
  const [ovPickerOpen, setOvPickerOpen] = useState(() => Boolean(props?.initialOvPickerOpen));
  const [ovPickerPool, setOvPickerPool] = useState<PlanPoolTab>(() => props?.initialOvPickerPool ?? 's1');
  const [ovPickerQuery, setOvPickerQuery] = useState('');
  const ovSearchInputRef = useRef<HTMLInputElement>(null);
  const handleSelectTheme = useCallback((next: DesktopThemeId) => {
    const applied = applyDesktopTheme(next);
    setThemeId(applied);
    if (overlay) {
      getOverlayBridge()?.setHudTheme?.(applied);
      setHudPrefs(prev => ({ ...prev, theme: applied }));
    }
  }, [overlay]);
  useEffect(() => {
    if (!overlay) return;
    getOverlayBridge()?.setHudTheme?.(themeId);
  }, [overlay, themeId]);
  useEffect(() => {
    if (!hasNativeOverlayBridge || typeof window === 'undefined') return;
    const onHudPrefsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      setHudPrefs(prev => parseHudPrefsJson(detail, prev.theme));
    };
    window.addEventListener('prts-hud-prefs-changed', onHudPrefsChanged);
    return () => window.removeEventListener('prts-hud-prefs-changed', onHudPrefsChanged);
  }, [hasNativeOverlayBridge]);
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const [plazaCache, setPlazaCache] = useState<PlazaCacheState>(EMPTY_PLAZA_CACHE);
  const [plazaSyncing, setPlazaSyncing] = useState(false);
  const [plazaSyncError, setPlazaSyncError] = useState<string | null>(null);
  const [importedComps, setImportedComps] = useState<MetaCompGuide[]>(loadMobileImportedComps);
  const [sysMenuOpen, setSysMenuOpen] = useState(false);
  const [authModalState, setAuthModalState] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [adminOpenTickets, setAdminOpenTickets] = useState(0);
  const [hotUpdateSummary, setHotUpdateSummary] = useState<MobileHotUpdateSummary | null>(null);
  const [hotUpdateOpenSignal, setHotUpdateOpenSignal] = useState(0);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareInput, setShareInput] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState('');
  const [image, setImage] = useState<{ url: string; title: string } | null>(null);
  const [zoom, setZoom] = useState(100);
  const [help, setHelp] = useState(false);
  const [lanModal, setLanModal] = useState(false);
  const [shopTargetSheetOpen, setShopTargetSheetOpen] = useState(false);
  const [shopTargetState, setShopTargetState] = useState(() => readShopTargetUserState());
  const [shopTargetPrefs, setShopTargetPrefs] = useState(() => readLocalShopOverlayPrefs());
  useEffect(() => subscribeShopTargets(() => {
    setShopTargetState(readShopTargetUserState());
    setShopTargetPrefs(readLocalShopOverlayPrefs());
  }), []);
  const [ovForceArmed, setOvForceArmed] = useState(false);
  useEffect(() => {
    if (!ovForceArmed) return;
    const t = window.setTimeout(() => setOvForceArmed(false), 5000);
    return () => window.clearTimeout(t);
  }, [ovForceArmed]);
  const [correcting, setCorrecting] = useState(false);
  const [reportCum, setReportCum] = useState(() => savedMobileUi?.reportCum ?? true);
  const [reportRound, setReportRound] = useState(() => savedMobileUi?.reportRound ?? 1);
  const [reportSubTab, setReportSubTab] = useState<'match' | 'career'>(() => savedMobileUi?.reportSubTab ?? 'match');
  const [visitedSteps, setVisitedSteps] = useState<ReadonlySet<MobileStep>>(
    () => new Set<MobileStep>([session.step]),
  );
  useEffect(() => {
    setVisitedSteps(prev => {
      if (prev.has(session.step)) return prev;
      const next = new Set(prev);
      next.add(session.step);
      return next;
    });
  }, [session.step]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let timerId: number | null = null;
    const preheat = () => {
      void import('./MobileGuide');
      void import('./MobileReference');
    };
    if (typeof w.requestIdleCallback === 'function') {
      idleId = w.requestIdleCallback(preheat, { timeout: 1500 });
    } else {
      timerId = window.setTimeout(preheat, 1000);
    }
    return () => {
      if (idleId !== null && typeof w.cancelIdleCallback === 'function') {
        w.cancelIdleCallback(idleId);
      }
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);
  const scrollRef = useRef<HTMLElement>(null);
  const scrollPositionsRef = useRef<Partial<Record<MobileStep, number>>>({
    ...(savedMobileUi?.scrollByStep ?? {}),
  });
  const prevStepRef = useRef<MobileStep>(session.step);
  const prevCompIdRef = useRef<string | undefined>(session.compId);
  const lastManualStepAtRef = useRef(0);
  const bootRoundCaughtUpRef = useRef(false);
  const roundSyncProgress = useRef<RoundSyncProgress>({ id: '', handled: '', synchronized: false, pending: null });

  const refreshPlaza = useCallback(async (forceFull = false, tokenOverride?: string | null) => {
    const token = tokenOverride !== undefined ? tokenOverride : plazaSession?.token;
    setPlazaSyncing(true);
    setPlazaSyncError(null);
    try {
      const synced = await syncPlazaCacheIncremental({ token, forceFull });
      setPlazaCache(synced);
      setPlazaSyncError(null);
    } catch (err) {
      setPlazaSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
    } finally {
      setPlazaSyncing(false);
    }
  }, [plazaSession?.token]);

  useEffect(() => {
    let alive = true;
    const existing = loadStoredPlazaSession();
    if (existing) {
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
    }
    void loadCachedPlazaState().then(cached => {
      if (!alive) return;
      setPlazaCache(cached);
      setPlazaSyncing(true);
      void syncPlazaCacheIncremental({ token: existing?.token ?? null }).then(synced => {
        if (alive) {
          setPlazaCache(synced);
          setPlazaSyncError(null);
        }
      }).catch(err => {
        if (alive) {
          setPlazaSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
        }
      }).finally(() => {
        if (alive) setPlazaSyncing(false);
      });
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

  const seasonCatalog = useMemo(() => getActiveSeasonCatalog(), []);
  const { plazaGuides } = useMemo(
    () => buildPlazaGuidesAndMaps(plazaCache, seasonCatalog),
    [plazaCache, seasonCatalog],
  );
  const allComps = useMemo(() => {
    const merged: MetaCompGuide[] = [];
    const seen = new Set<string>();
    for (const item of [...importedComps, ...plazaGuides, ...META_COMPS]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }, [importedComps, plazaGuides]);

  const handleImportShareCode = async () => {
    const raw = shareInput.trim();
    if (!raw || shareBusy) return;
    setShareBusy(true);
    setShareError('');
    try {
      const lineup = await importLineupFromShareInput(raw);
      const guide = workshopLineupToMetaCompGuide(lineup, seasonCatalog);
      setImportedComps(prev => {
        const next = [guide, ...prev.filter(item => item.id !== guide.id)].slice(0, 30);
        try { localStorage.setItem(MOBILE_IMPORTED_COMPS_KEY, JSON.stringify(next)); } catch {}
        return next;
      });
      setShareModalOpen(false);
      setShareInput('');
      dispatch({ type: 'choose', id: guide.id });
    } catch (err) {
      setShareError(err instanceof Error ? err.message : '无法解析分享码，请核对后重试');
    } finally {
      setShareBusy(false);
    }
  };

  const comp = useMemo(() => allComps.find(item => item.id === session.compId), [allComps, session.compId]);
  const round = comp ? session.rounds[comp.id] || 1 : 1;
  const compIdRef = useRef<string | undefined>(comp?.id);
  compIdRef.current = comp?.id;
  const stepRef = useRef<MobileStep>(session.step);
  stepRef.current = session.step;
  const ownedMapForComp = useMemo(
    () => (comp ? session.ownedOperators?.[comp.id] ?? EMPTY_OWNED_MAP : EMPTY_OWNED_MAP),
    [comp, session.ownedOperators],
  );
  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const compSearchIndexById = useMemo(
    () => new Map(allComps.map(item => [item.id, buildCompSearchIndex(item)])),
    [allComps],
  );
  const matchesPlanSearch = useCallback((compId: string, query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return true;
    const indexText = compSearchIndexById.get(compId) ?? '';
    return matchesOperatorQuery(indexText, trimmed);
  }, [compSearchIndexById]);
  const ranked = useMemo(() => rankCompsByBanState(allComps, session.bans), [allComps, session.bans]);
  const available = useMemo(() => {
    const viable = ranked.filter(item => item.status !== 'blocked');
    return [...viable].sort((a, b) => Number(favSet.has(b.comp.id)) - Number(favSet.has(a.comp.id)));
  }, [ranked, favSet]);
  const s1Pool = useMemo(
    () => available.filter(item => resolveCompSequence(item.comp.seasonId) === CURRENT_SEQUENCE_ID && item.comp.sourceKind !== 'custom'),
    [available],
  );
  const s0Pool = useMemo(
    () => available.filter(item => resolveCompSequence(item.comp.seasonId) !== CURRENT_SEQUENCE_ID && item.comp.sourceKind !== 'custom'),
    [available],
  );
  const localPool = useMemo(
    () => available.filter(item => item.comp.sourceKind === 'custom'),
    [available],
  );
  const banPreviewPool = useMemo(
    () => available.filter(item => resolveCompSequence(item.comp.seasonId) === CURRENT_SEQUENCE_ID),
    [available],
  );
  const activePlanPool = planPool === 's1' ? s1Pool : planPool === 's0' ? s0Pool : localPool;
  const filtered = useMemo(() => activePlanPool.filter(item => {
    if (difficulty === '已收藏' && !favSet.has(item.comp.id)) return false;
    if (difficulty !== '全部' && difficulty !== '已收藏' && item.comp.difficulty !== difficulty) return false;
    if (planQuery.trim() && !matchesPlanSearch(item.comp.id, planQuery)) return false;
    return true;
  }), [activePlanPool, difficulty, favSet, planQuery, matchesPlanSearch]);
  const otherPoolSearchHits = useMemo(() => {
    const q = planQuery.trim();
    if (!q || filtered.length > 0) return [];
    const pools: Array<{ id: PlanPoolTab; label: string; count: number }> = [
      { id: 's1', label: '序列I 推荐', count: s1Pool.filter(item => matchesPlanSearch(item.comp.id, q)).length },
      { id: 's0', label: '序列0 历史', count: s0Pool.filter(item => matchesPlanSearch(item.comp.id, q)).length },
      { id: 'local', label: '我的本地', count: localPool.filter(item => matchesPlanSearch(item.comp.id, q)).length },
    ];
    return pools.filter(p => p.id !== planPool && p.count > 0);
  }, [planQuery, filtered.length, planPool, s1Pool, s0Pool, localPool, matchesPlanSearch]);
  const ovPickerSourcePool = ovPickerPool === 's1' ? s1Pool : ovPickerPool === 's0' ? s0Pool : localPool;
  const ovFilteredComps = useMemo(() => {
    const q = ovPickerQuery.trim();
    if (!q) return ovPickerSourcePool;
    return ovPickerSourcePool.filter(item => matchesPlanSearch(item.comp.id, q));
  }, [ovPickerSourcePool, ovPickerQuery, matchesPlanSearch]);
  const blocked = useMemo(() => ranked.filter(item => {
    if (item.status !== 'blocked') return false;
    if (planPool === 'local') {
      if (item.comp.sourceKind !== 'custom') return false;
    } else if (planPool === 's1') {
      if (resolveCompSequence(item.comp.seasonId) !== CURRENT_SEQUENCE_ID || item.comp.sourceKind === 'custom') return false;
    } else {
      if (resolveCompSequence(item.comp.seasonId) === CURRENT_SEQUENCE_ID || item.comp.sourceKind === 'custom') return false;
    }
    if (planQuery.trim() && !matchesPlanSearch(item.comp.id, planQuery)) return false;
    return true;
  }), [ranked, planPool, planQuery, matchesPlanSearch]);
  const banCount = session.bans.bannedCovenants.length + session.bans.bannedOperators.length;
  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(session.bans.bannedOperators, session.bans.bannedCovenants),
    [session.bans.bannedOperators, session.bans.bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(session.bans.bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [session.bans.bannedOperators],
  );
  const pureSecondaryOpCount = useMemo(
    () => VISIBLE_BAN_OPERATORS.filter(op => op.isPureSecondary).length,
    [],
  );
  const filteredPickerOperators = useMemo(() => {
    const q = operatorQuery.trim();
    return VISIBLE_BAN_OPERATORS.filter(op => {
      if (opPickerScope === 'banned' && !bannedOpNormSet.has(normalizeBanOperatorName(op.name))) return false;
      if (opPickerScope === 'secondary' && !op.isPureSecondary) return false;
      if (q && !matchesOperatorQuery(op.searchIndex, q)) return false;
      return true;
    });
  }, [operatorQuery, opPickerScope, bannedOpNormSet]);
  const visiblePickerOperators = useMemo(
    () => (opPickerLimit < filteredPickerOperators.length ? filteredPickerOperators.slice(0, opPickerLimit) : filteredPickerOperators),
    [filteredPickerOperators, opPickerLimit],
  );
  useEffect(() => {
    setOpPickerLimit(36);
  }, [operatorQuery, opPickerScope, opPickerOpen]);
  useEffect(() => {
    if (!correcting || !opPickerOpen || !scrollToOpPickerRef.current) return;
    scrollToOpPickerRef.current = false;
    const raf = requestAnimationFrame(() => {
      const section = opPickerSectionRef.current;
      const container = correctionContentRef.current;
      if (section && container) {
        const delta = section.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop = Math.max(0, container.scrollTop + delta - 8);
      } else {
        section?.scrollIntoView?.({ block: 'start' });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [correcting, opPickerOpen]);
  useEffect(() => {
    if (session.step !== 'plans') return;
    const raf = requestAnimationFrame(() => {
      revealActiveHorizontalItem(planPoolSegRef.current);
      revealActiveHorizontalItem(difficultyChipsRef.current);
    });
    const onResize = () => {
      syncHorizontalScrollFade(planPoolSegRef.current);
      syncHorizontalScrollFade(difficultyChipsRef.current);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [session.step, planPool, difficulty, s1Pool.length, s0Pool.length, localPool.length]);

  useEffect(() => {
    if (session.bans.bannedOperators.length === 0) setOpBanExpanded(false);
  }, [session.bans.bannedOperators.length]);
  useEscapeLayer(ovPickerOpen, ESCAPE_PRIORITY.POPOVER, () => setOvPickerOpen(false));
  useEscapeLayer(Boolean(image), ESCAPE_PRIORITY.LIGHTBOX, () => setImage(null));
  useEscapeLayer(sysMenuOpen, ESCAPE_PRIORITY.MODAL, () => setSysMenuOpen(false));
  useEscapeLayer(shareModalOpen, ESCAPE_PRIORITY.MODAL, () => setShareModalOpen(false));
  useEscapeLayer(lanModal, ESCAPE_PRIORITY.MODAL, () => setLanModal(false));
  useEscapeLayer(help, ESCAPE_PRIORITY.MODAL, () => setHelp(false));
  const toggleFavorite = useCallback((id: string) => setFavorites(prev => toggleFavoriteId(prev, id)), []);
  const manualRound = useCallback((value: number) => {
    window.PRTSRound?.pause();
    dispatch({ type: 'round', round: value });
  }, []);
  const openImage = useCallback((url: string, title: string) => { setZoom(100); setImage({ url, title }); }, []);
  const handleGuideRound = useCallback((value: number) => dispatch({ type: 'round', round: value }), []);
  const handleRoundSync = useCallback((nextRound: number) => dispatch({ type: 'round', round: nextRound }), []);
  const handleToggleOwned = useCallback((name: string) => {
    if (!compIdRef.current) return;
    dispatch({ type: 'toggleOwned', compId: compIdRef.current, name });
  }, []);
  const handleClearOwned = useCallback(() => {
    if (!compIdRef.current) return;
    dispatch({ type: 'clearOwned', compId: compIdRef.current });
  }, []);
  const handleGuideBack = useCallback(() => dispatch({ type: 'step', step: 'plans' }), []);
  const handleRequireAuth = useCallback((hint?: string) => setAuthModalState({ open: true, hint }), []);
  const resetRoundSync = useCallback(() => {
    window.PRTSRound?.stop();
    roundSyncProgress.current = { id: '', handled: '', synchronized: false, pending: null };
  }, []);
  const applyScan = useCallback((scan: CovenantScan) => {
    if (scan.status === 'ready') {
      resetRoundSync();
      setHelp(false);
      setImage(null);
      if (overlay) {
        setOvPickerPool('s1');
        setOvPickerOpen(true);
      }
    }
    dispatch({ type: 'applyScan', scan });
    setCorrecting(false);
  }, [overlay, resetRoundSync]);
  useCovenantScanner(session.scanId, applyScan, overlay ? ovPickerOpen : session.step === 'ban');
  const roundSync = useRoundScannerSync(round, roundSyncProgress, handleRoundSync, Boolean(comp), comp?.id ?? null);
  useEffect(() => {
    if (bootRoundCaughtUpRef.current || !comp) return;
    bootRoundCaughtUpRef.current = true;
    if (round === 1) {
      const nativeR = readBestNativeLiveRound();
      if (nativeR !== null && nativeR > 1 && nativeR <= 15) {
        dispatch({ type: 'round', round: nativeR });
      }
    }
  }, [comp, round]);
  const stripPayload = useMemo(() => {
    if (!comp) return null;
    const pace = getRecommendedPaceForRound(comp, round);
    const prevTier = round > 1 ? getRecommendedPaceForRound(comp, round - 1).recommendedTier : pace.recommendedTier;
    const phases = comp.phases?.length ? comp.phases : [];
    const automaticPhaseIndex = Math.max(0, phases.findIndex(item => item.phaseName === pace.activePhaseName));
    const activePhase = phases[automaticPhaseIndex] || phases[0];
    const rawAction = pace.currentAction || comp.strategistTip || '按当前经济与来牌节奏稳步过渡。';
    const action = rawAction.replace(/(?:【推导】|\[推导\]|（推导）|\(推导\))\s*/g, '').trim();
    const relevant = activePhase ? roundOperators(comp, activePhase, action) : [];
    const named = mentionedOperators(action);
    const operators = activePhase
      ? [...(named.length ? relevant : []), ...(activePhase.fieldOperators || []).filter(op => !named.includes(op.name))].slice(0, 4)
      : [];
    const currentRoundSet = new Set<string>();
    for (const op of operators) currentRoundSet.add(canonicalOpName(op.name));
    const currentRoundNames = [...currentRoundSet];
    const seenPhase = new Set<string>();
    const phaseTargets: string[] = [];
    for (const op of activePhase?.fieldOperators || []) {
      const clean = canonicalOpName(op.name);
      if (seenPhase.has(clean)) continue;
      seenPhase.add(clean);
      phaseTargets.push(clean);
    }
    const ownedCount = phaseTargets.filter(name => Boolean(ownedMapForComp[name])).length;
    const missingPhaseOps = phaseTargets.filter(name => !ownedMapForComp[name]);
    const priorityMissing = currentRoundNames.filter(n => !ownedMapForComp[n]);
    const pool = priorityMissing.length > 0 ? priorityMissing : missingPhaseOps;
    const grabHint = pool.length > 0
      ? pool.slice(0, 4).join(' · ')
      : phaseTargets.length > 0
        ? '本阶段核心已齐 · 追精锐'
        : '';
    const progressText = phaseTargets.length > 0
      ? (ownedCount >= phaseTargets.length ? `✓ 齐牌 ${ownedCount}/${phaseTargets.length}` : `核心 ${ownedCount}/${phaseTargets.length}`)
      : '';
    const evaluation = evaluateCompUnderBans(comp, session.bans);
    const banWarning = evaluation.blockedReasons.length > 0
      ? summarizeBlockedReasons(evaluation.blockedReasons, evaluation.statusLabel)
      : '';
    const loadout = loadoutSummary(comp);
    const fallbackAdvice = evaluation.pivotAdvice
      ? `${evaluation.pivotAdvice}；应急止损：①停升本 D 牌提即时战力 ②散件装备全穿上 ③备战留快活拦漏`
      : '应急止损：①停升本把钱 D 完提即时战力 ②散件装备立即全穿上不留备战席 ③主核卡死时转副核保血稳前四';
    return {
      round,
      tier: pace.recommendedTier,
      prevTier,
      title: comp.title,
      grabHint,
      progressText,
      banWarning,
      loadoutHint: loadout,
      fallbackAdvice,
      action,
    };
  }, [comp, round, ownedMapForComp, session.bans]);
  useEffect(() => {
    if (!stripPayload) return;
    if (!(overlay || (typeof document !== 'undefined' && !document.hidden))) return;
    if (window.PRTSOverlay?.updateStripV2) {
      window.PRTSOverlay.updateStripV2(
        stripPayload.round,
        stripPayload.tier,
        stripPayload.prevTier,
        stripPayload.title,
        stripPayload.grabHint,
        stripPayload.progressText,
        stripPayload.banWarning,
        stripPayload.loadoutHint,
        stripPayload.fallbackAdvice,
        stripPayload.action,
      );
    } else if (window.PRTSOverlay?.updateStripFull) {
      window.PRTSOverlay.updateStripFull(
        stripPayload.round,
        stripPayload.tier,
        stripPayload.title,
        stripPayload.grabHint,
        stripPayload.action,
      );
    } else {
      window.PRTSOverlay?.updateStrip?.(stripPayload.round, stripPayload.title, stripPayload.action);
    }
  }, [overlay, stripPayload]);
  const handleLanSync = useCallback((data: {
    bannedCovenants: string[];
    bannedOperators?: string[];
    round: number;
    selectedCompId?: string;
  }) => {
    dispatch({ type: 'applyLanSync', ...data });
  }, []);
  const handleCaptureSync = useCallback((data: {
    matchSerial: number;
    bansConfirmed: boolean;
    bannedCovenants: string[];
    bannedOperators?: string[];
    round: number;
  }) => {
    dispatch({ type: 'applyCaptureSync', ...data });
  }, []);
  const lanSync = useMobileLanSync(handleLanSync);
  const lanHost = useMobileLanHost();
  const captureSync = useMobileCaptureSync(handleCaptureSync);
  const liveShopLevel = useMemo(() => {
    const cap = captureSync.capture;
    if (!cap) return null;
    const selfSeatObj = cap.seats?.find(s => s.isSelf || s.seat === cap.selfSeat);
    const fromSeat = selfSeatObj?.shopLevel ?? 0;
    const fromMap = cap.selfSeat != null ? (cap.shopLevels?.[String(cap.selfSeat)] ?? 0) : 0;
    const best = Math.max(fromSeat, fromMap);
    return best > 0 ? best : null;
  }, [captureSync.capture]);
  const androidShopTargetsJson = useMemo(() => {
    return JSON.stringify(buildAndroidShopTargetsPayload({
      comp,
      round,
      liveShopLevel,
      bannedCovenants: session.bans.bannedCovenants,
      bannedOperators: session.bans.bannedOperators,
      enabled: hudPrefs.shopHighlight,
      userState: shopTargetState,
      prefs: shopTargetPrefs,
      productMode: 'full',
    }));
  }, [
    comp,
    round,
    liveShopLevel,
    session.bans.bannedCovenants,
    session.bans.bannedOperators,
    hudPrefs.shopHighlight,
    shopTargetState,
    shopTargetPrefs,
  ]);
  const lastSentShopTargetsRef = useRef<string>('');
  useEffect(() => {
    if (!androidShopTargetsJson) return;
    const bridge = getOverlayBridge();
    if (!bridge?.setShopTargets) return;
    if (androidShopTargetsJson === lastSentShopTargetsRef.current) return;
    lastSentShopTargetsRef.current = androidShopTargetsJson;
    bridge.setShopTargets(androidShopTargetsJson);
  }, [androidShopTargetsJson]);
  const lastReportScopeSigRef = useRef<{ serial: number; settled: boolean }>({ serial: -1, settled: false });
  useEffect(() => {
    const cap = captureSync.capture;
    if (!cap) return;
    const serial = cap.matchSerial || 0;
    const settled = cap.phase === 'settle' || cap.phase === 'end';
    const prev = lastReportScopeSigRef.current;
    const matchChanged = prev.serial >= 0 && serial > 0 && serial !== prev.serial;
    const enteredSettle = settled && !prev.settled;
    lastReportScopeSigRef.current = { serial, settled };
    if (matchChanged || enteredSettle) {
      setReportCum(true);
    }
  }, [captureSync.capture?.matchSerial, captureSync.capture?.phase]);
  const careerLedger = useCareerLedger();
  useMobileMetaTelemetryReporter(captureSync.capture);
  const captureCareerAnchorRef = useRef<{ serial: number; startedAt: number }>({ serial: -1, startedAt: 0 });
  const lastCareerSigRef = useRef<string>('');
  const currentCaptureMatchKey = useMemo(() => {
    const cap = captureSync.capture;
    if (!cap) return null;
    if (captureCareerAnchorRef.current.serial !== cap.matchSerial || captureCareerAnchorRef.current.startedAt === 0) {
      captureCareerAnchorRef.current = {
        serial: cap.matchSerial,
        startedAt: cap.updatedAt > 0 ? cap.updatedAt : Date.now(),
      };
    }
    const entry = extractCareerEntryFromMobileCapture(cap, captureCareerAnchorRef.current.startedAt);
    return entry?.matchKey ?? null;
  }, [captureSync.capture]);
  useEffect(() => {
    const cap = captureSync.capture;
    if (!cap) return;
    const anchor = captureCareerAnchorRef.current.startedAt || cap.updatedAt || Date.now();
    const entry = extractCareerEntryFromMobileCapture(cap, anchor);
    if (!entry) return;
    const sig = JSON.stringify(entry);
    if (sig === lastCareerSigRef.current) return;
    lastCareerSigRef.current = sig;
    void careerLedger.upsertEntries([entry]);
  }, [captureSync.capture, careerLedger.upsertEntries]);
  const availableMobileReportIds = useMemo(
    () => (currentCaptureMatchKey ? new Set([currentCaptureMatchKey]) : new Set<string>()),
    [currentCaptureMatchKey],
  );
  const lastLanOpsSeqRef = useRef<number>(0);
  useEffect(() => {
    const payload = lanSync.lan?.status === 'connected' ? lanSync.lan.payload : null;
    if (!payload || payload.seq === lastLanOpsSeqRef.current) return;
    lastLanOpsSeqRef.current = payload.seq;
    let reportBans: string[] = [];
    let reportOps: string[] = [];
    let reportRound = 0;
    try {
      if (payload.report) {
        const parsed = readBattleReport(payload.report, { assumeCurrentSeason: true });
        reportBans = parsed.bannedCovenants;
        reportOps = parsed.bannedOperators;
        reportRound = parsed.current || parsed.rounds.at(-1)?.number || 0;
      }
    } catch {}
    const guideOpsRaw = (payload.guide as { bannedOperators?: unknown } | undefined)?.bannedOperators;
    const guideOps = Array.isArray(guideOpsRaw)
      ? guideOpsRaw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 160)
      : [];
    const bannedOperators = reportOps.length > 0 ? reportOps : guideOps;
    if (bannedOperators.length === 0) return;
    const bannedCovenants = reportBans.length > 0 ? reportBans : (payload.guide?.bannedCovenants ?? []);
    const syncRound = reportRound || payload.guide?.currentRound || 1;
    dispatch({
      type: 'applyLanSync',
      bannedCovenants,
      bannedOperators,
      round: syncRound,
      selectedCompId: payload.guide?.selectedCompId,
    });
  }, [lanSync.lan]);
  const lastCaptureOpsSigRef = useRef<string>('');
  useEffect(() => {
    const cap = captureSync.capture;
    if (!cap) return;
    const rawOps = (cap as { bannedOperators?: unknown }).bannedOperators;
    if (!Array.isArray(rawOps)) return;
    const ops = rawOps.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 160);
    if (ops.length === 0) return;
    const sig = `${cap.matchSerial}|${ops.join(',')}`;
    if (sig === lastCaptureOpsSigRef.current) return;
    lastCaptureOpsSigRef.current = sig;
    dispatch({
      type: 'applyCaptureSync',
      matchSerial: cap.matchSerial || 1,
      bansConfirmed: Boolean(cap.bansConfirmed),
      bannedCovenants: cap.bannedCovenants ?? [],
      bannedOperators: ops,
      round: cap.round || 0,
    });
  }, [captureSync.capture]);
  const secondScreenOn = isSecondScreenActive(lanSync.lan);
  useEffect(() => {
    window.PRTSDisplay?.setSecondScreenMode?.(secondScreenOn);
  }, [secondScreenOn]);
  useEffect(() => {
    if (!lanHost.hostState?.enabled) return;
    const activeGuideComp = comp || banPreviewPool[0]?.comp || s1Pool[0]?.comp;
    const activeGuideRound = comp ? round : (session.liveRound || session.captureRound || 1);
    const pace = activeGuideComp ? getRecommendedPaceForRound(activeGuideComp, activeGuideRound) : null;
    const rawPaceTip = pace
      ? `推荐 ${pace.recommendedTier} 本 · ${pace.currentAction || activeGuideComp.strategistTip}`
      : '';
    const paceTip = rawPaceTip.replace(/(?:【推导】|\[推导\]|（推导）|\(推导\))\s*/g, '').trim();
    lanHost.syncGuide({
      bannedCovenants: session.bans.bannedCovenants,
      currentRound: activeGuideRound,
      selectedCompId: comp?.id || '',
      compTitle: comp?.title || '',
      paceTip,
    });
  }, [
    lanHost.hostState?.enabled,
    lanHost.syncGuide,
    session.bans.bannedCovenants,
    session.liveRound,
    session.captureRound,
    comp,
    round,
    available,
  ]);
  const handleImportLanReport = useCallback((reportData: BattleReport) => {
    const raw = buildLanJournalImportPayload(reportData, lanSync.lan?.payload?.mobileCapture?.boss);
    if (!raw) return '当前尚无实战回合可导入';
    if (window.PRTSJournal?.importLanMatch?.(raw)) {
      return '已同步图形战报，可前往「战报」页存入相册';
    }
    return '请在安卓安装版中使用一键导入';
  }, [lanSync.lan?.payload?.mobileCapture?.boss]);

  useEffect(() => {
    writeMobileUiState({
      ovTab,
      planPool,
      difficulty,
      planQuery,
      reportCum,
      reportRound,
      reportSubTab,
      scrollByStep: scrollPositionsRef.current,
    });
  }, [difficulty, ovTab, planPool, planQuery, reportCum, reportRound, reportSubTab]);

  useEffect(() => {
    if (session.step === 'guide') return;
    const el = scrollRef.current;
    const savedTop = scrollPositionsRef.current[session.step] ?? 0;
    if (!el || savedTop <= 0) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = savedTop;
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(MOBILE_SESSION_KEY, JSON.stringify(session)); setStorageError(false); }
    catch { setStorageError(true); }
  }, [session]);
  useEffect(() => {
    try { localStorage.setItem(MOBILE_FAVORITES_KEY, JSON.stringify(favorites)); } catch {}
  }, [favorites]);
  const handleMainScroll = useCallback((ev: React.UIEvent<HTMLElement>) => {
    if (session.step === 'guide') return;
    scrollPositionsRef.current[session.step] = ev.currentTarget.scrollTop;
    writeMobileUiState({
      ovTab,
      planPool,
      difficulty,
      planQuery,
      reportCum,
      reportRound,
      reportSubTab,
      scrollByStep: scrollPositionsRef.current,
    });
  }, [difficulty, ovTab, planPool, planQuery, reportCum, reportRound, reportSubTab, session.step]);
  useEffect(() => {
    const prevStep = prevStepRef.current;
    const prevCompId = prevCompIdRef.current;
    prevStepRef.current = session.step;
    prevCompIdRef.current = session.compId;
    const el = scrollRef.current;
    if (!el) return;
    if (session.step === 'guide' || (prevStep === session.step && prevCompId !== session.compId)) {
      el.scrollTo({ top: 0 });
      return;
    }
    if (prevStep !== session.step) {
      const targetTop = scrollPositionsRef.current[session.step] ?? 0;
      const raf = requestAnimationFrame(() => {
        el.scrollTop = targetTop;
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [session.step, session.compId]);

  useOverlayInputFocus(overlay);

  // 悬浮窗从球/条重新展开或页面恢复可见时同步实局回合与解除连续性死锁；监听战术迷你条的 ◀ ▶ 回合步进
  useEffect(() => {
    const syncNativeWakeRound = (detail?: unknown) => {
      const parsed = parseOverlayExpandEvent(detail);
      roundSyncProgress.current.synchronized = false;
      roundSyncProgress.current.handled = '';
      roundSyncProgress.current.pending = null;
      if (parsed.manualStepped && parsed.round !== null) {
        lastManualStepAtRef.current = Date.now();
        window.PRTSRound?.pause();
        dispatch({ type: 'round', round: parsed.round });
      } else {
        const bestRound = readBestNativeLiveRound(parsed.round ?? detail);
        if (bestRound !== null && bestRound >= 1) {
          dispatch({ type: 'round', round: bestRound });
        }
      }
      if (parsed.stripTab === 'dps') {
        setOvTab('telem');
        if (!overlay) {
          dispatch({ type: 'step', step: 'report' });
        }
      } else if (parsed.stripTab === 'guide') {
        if (compIdRef.current) {
          dispatch({ type: 'step', step: 'guide' });
        } else if (stepRef.current === 'library' || stepRef.current === 'report') {
          dispatch({ type: 'step', step: 'ban' });
        }
      }
    };
    const onExpanded = (ev: Event) => {
      setImage(null);
      syncNativeWakeRound((ev as CustomEvent).detail);
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        if (Date.now() - lastManualStepAtRef.current > 1500) {
          syncNativeWakeRound();
        }
      }
    };
    const onStripRound = (ev: Event) => {
      const next = Number((ev as CustomEvent).detail);
      if (!Number.isFinite(next) || next < 1 || next > 15) return;
      lastManualStepAtRef.current = Date.now();
      const targetRound = Math.trunc(next);
      try {
        const rawRound = window.PRTSRound?.getState?.();
        if (rawRound) {
          const scan = JSON.parse(rawRound) as { status?: string; round?: number };
          if (scan?.status === 'scanning' && typeof scan.round === 'number' && scan.round >= 1) {
            if (targetRound < scan.round) {
              window.PRTSRound?.pause();
            } else {
              window.PRTSRound?.resume();
            }
          } else if (scan?.status === 'paused' && typeof scan.round === 'number' && scan.round >= 1 && targetRound >= scan.round) {
            window.PRTSRound?.resume();
          }
        }
      } catch {}
      dispatch({ type: 'round', round: targetRound });
    };
    window.addEventListener('prts-overlay-expanded', onExpanded);
    window.addEventListener('prts-strip-round', onStripRound);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      window.removeEventListener('prts-overlay-expanded', onExpanded);
      window.removeEventListener('prts-strip-round', onStripRound);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, []);

  const banButtons = (names: readonly string[], group: 'bannedCovenants' | 'bannedOperators') => <div className="m-ban-grid">
    {names.map(name => <button key={name} aria-pressed={session.bans[group].includes(name)}
      className={`m-ban ${session.bans[group].includes(name) ? 'is-banned' : ''}`}
      onClick={() => dispatch({ type: 'ban', group, name })}>
      <span>{name}</span><span className="m-ban-mark">{session.bans[group].includes(name) ? '受限' : group === 'bannedCovenants' && session.scanId && !session.confirmedCovenants?.includes(name) ? '未确认' : '可用'}</span>
    </button>)}
  </div>;

  const guiding = session.step === 'guide' && Boolean(comp);
  if (secondScreenOn && lanSync.lan) {
    return (
      <>
        <MobileHotUpdateControl variant="full" overlay={true} silent />
        <Suspense fallback={<div style={{ padding: 16 }}>正在载入双屏看板…</div>}>
          <MobileSecondScreen
            lan={lanSync.lan}
            onDisconnect={lanSync.disconnect}
            onImportReport={handleImportLanReport}
            comps={allComps}
            productMode={lanSync.lan.payload?.product === 'telemetry' ? 'telemetry' : 'full'}
          />
        </Suspense>
      </>
    );
  }
  const handleToggleWidePanel = () => {
    const bridge = getOverlayBridge();
    if (!bridge?.toggleWidePanel) return;
    const next = Boolean(bridge.toggleWidePanel());
    setHudPrefs(prev => ({ ...prev, widePanel: next }));
  };
  const handleCycleAlpha = () => {
    const bridge = getOverlayBridge();
    if (!bridge?.cyclePanelAlpha) return;
    const pct = bridge.cyclePanelAlpha();
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      setHudPrefs(prev => ({ ...prev, alphaPct: pct, alphaIndex: pct <= 75 ? 2 : pct <= 90 ? 1 : 0 }));
    }
  };
  const handleToggleLegacyBall = () => {
    const bridge = getOverlayBridge();
    if (!bridge?.toggleLegacyBall) return;
    const next = Boolean(bridge.toggleLegacyBall());
    setHudPrefs(prev => ({ ...prev, legacyBall: next }));
  };
  const handleCycleDock = () => {
    const bridge = getOverlayBridge();
    if (!bridge?.setRibbonDock) return;
    const idx = HUD_DOCK_ORDER.indexOf(hudPrefs.dock);
    const next = HUD_DOCK_ORDER[(idx + 1) % HUD_DOCK_ORDER.length];
    bridge.setRibbonDock(next);
    setHudPrefs(prev => ({ ...prev, dock: next }));
  };
  const handleSelectLeftMode = (mode: HudLeftMode) => {
    getOverlayBridge()?.setLeftCompanionMode?.(mode);
    setHudPrefs(prev => ({ ...prev, leftMode: mode }));
  };
  const handleSelectLeftStyle = (style: HudLeftStyle) => {
    getOverlayBridge()?.setLeftCompanionStyle?.(style);
    setHudPrefs(prev => ({ ...prev, leftStyle: style }));
  };
  const handleSetShopHighlightEnabled = (enabled: boolean) => {
    getOverlayBridge()?.setShopHighlightEnabled?.(enabled);
    setHudPrefs(prev => ({ ...prev, shopHighlight: enabled }));
  };
  const handleSetCutoutMarginPct = (pct: number) => {
    const clamped = pct < 0 ? -1 : Math.max(0, Math.min(12, Math.trunc(pct)));
    getOverlayBridge()?.setCutoutMarginPct?.(clamped);
    setHudPrefs(prev => ({ ...prev, cutoutMarginPct: clamped }));
  };
  const handleUpdateOverlayCalibration = (patch: Partial<AndroidOverlayCalibration>) => {
    getOverlayBridge()?.setOverlayCalibration?.(JSON.stringify(patch));
    setHudPrefs(prev => ({
      ...prev,
      cutoutMarginPct: patch.cutoutMode !== undefined ? -1 : prev.cutoutMarginPct,
      calibration: { ...prev.calibration, ...patch },
    }));
  };
  const handleTriggerCalibrationPreview = (durationMs = 8000) => {
    getOverlayBridge()?.triggerCalibrationPreview?.(durationMs);
  };
  const handleCollapseDrawer = () => {
    setOvPickerOpen(false);
    const bridge = getOverlayBridge();
    if (bridge?.collapseDrawer) bridge.collapseDrawer();
    else bridge?.enterStrip?.(false);
  };
  const handleOverlayPickComp = (id: string) => {
    dispatch({ type: 'choose', id });
    setOvPickerOpen(false);
    setOvPickerQuery('');
    if (ovTab === 'telem') setOvTab('round');
  };

  const renderOverlayTelemBody = () => {
    const cap = captureSync.capture;
    const capRound = Math.max(1, Math.min(15, cap?.round || round || 1));
    const capRounds = Array.isArray(cap?.rounds) ? cap.rounds : [];
    const effRound = reportCum ? 0 : Math.max(1, Math.min(capRound, reportRound));
    const baseSeats = Array.isArray(cap?.seats) ? cap.seats : [];
    const dispSeats = reportCum || baseSeats.length === 0
      ? baseSeats
      : baseSeats.map(s => {
          const roundRec = capRounds.find(r => r.round === effRound);
          const cell = (Array.isArray(roundRec?.seats) ? roundRec.seats : []).find(c => c.seat === s.seat);
          return {
            ...s,
            leaked: cell?.leaked ?? 0,
            assisted: cell?.assisted ?? 0,
            covered: cell?.covered ?? 0,
            escaped: cell?.escaped ?? 0,
          };
        });
    const maxM = Math.max(1, ...dispSeats.map(s => Math.max(s.leaked, s.assisted)));
    const curRec = capRounds.find(r => r.round === effRound);
    const totLeak = reportCum ? (cap?.leak?.cumLeaks ?? cap?.leak?.totalLeaks ?? 0) : (curRec?.totalLeaks ?? 0);
    const totAssist = reportCum ? (cap?.leak?.cumAssisted ?? cap?.leak?.assistKills ?? 0) : (curRec?.totalAssisted ?? 0);
    const totEsc = reportCum ? (cap?.leak?.cumEscaped ?? cap?.leak?.uncoveredLeaks ?? 0) : (curRec?.totalEscaped ?? 0);
    const leakEnemies = resolveMobileLeakEnemies(cap, reportCum, effRound, capRound);
    const nextTwoWaves = resolveMobileNextTwoWaves(cap, capRound);
    const boss = cap?.boss;
    const hasBossMetrics = Boolean(boss && ((boss.teamDamage ?? 0) > 0 || (boss.hp ?? -1) >= 0));

    return (
      <div className="m-ov-telem mlite-full-brand">
        <MobileCaptureToggle
          capture={cap}
          supported={captureSync.supported}
          onStart={captureSync.start}
          onStop={captureSync.stop}
          onRestart={captureSync.restart}
        />
        {hasNativeHudV2 && (
          <div className="m-ov-companion-ctrl" aria-label="左侧 4 队友伴生条控制">
            <div className="m-ov-comp-ctrl-group">
              <span>左标</span>
              {HUD_LEFT_MODE_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={hudPrefs.leftMode === opt.id}
                  onClick={() => handleSelectLeftMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="m-ov-comp-ctrl-group">
              <span>风格</span>
              <button
                type="button"
                aria-pressed={hudPrefs.leftStyle === 'minimal'}
                onClick={() => handleSelectLeftStyle('minimal')}
              >
                极简半透
              </button>
              <button
                type="button"
                aria-pressed={hudPrefs.leftStyle === 'frosted'}
                onClick={() => handleSelectLeftStyle('frosted')}
              >
                磨砂卡片
              </button>
            </div>
            <div className="m-ov-hud-shop-row">
              <div className="m-ov-comp-ctrl-group">
                <span>商店描框</span>
                <button
                  type="button"
                  aria-pressed={hudPrefs.shopHighlight}
                  onClick={() => handleSetShopHighlightEnabled(true)}
                >
                  开
                </button>
                <button
                  type="button"
                  aria-pressed={!hudPrefs.shopHighlight}
                  onClick={() => handleSetShopHighlightEnabled(false)}
                >
                  关
                </button>
                <button
                  type="button"
                  className="m-ov-shop-lib-btn"
                  onClick={() => setShopTargetSheetOpen(true)}
                >
                  定目标
                </button>
              </div>
              <div className="m-ov-comp-ctrl-group">
                <span>屏距微调</span>
                <button
                  type="button"
                  aria-pressed={hudPrefs.cutoutMarginPct < 0 && hudPrefs.calibration.cutoutMode === -1}
                  title="自动适配挖孔/超宽屏（开启盟约或回合识别后可按画面自动同步占位栏）"
                  onClick={() => {
                    handleSetCutoutMarginPct(-1);
                    handleUpdateOverlayCalibration({ cutoutMode: -1 });
                  }}
                >
                  自动
                </button>
                <button
                  type="button"
                  aria-pressed={hudPrefs.cutoutMarginPct === 0 || (hudPrefs.cutoutMarginPct < 0 && hudPrefs.calibration.cutoutMode === 0)}
                  title="去掉游戏占位栏/全面屏延伸到挖孔区时点此归零，同时校准左框与商店描框"
                  onClick={() => {
                    if (typeof getOverlayBridge()?.setOverlayCalibration === 'function') {
                      handleUpdateOverlayCalibration({ cutoutMode: 0 });
                    } else {
                      handleSetCutoutMarginPct(0);
                    }
                  }}
                >
                  0%无占位
                </button>
                {typeof overlayBridge?.setOverlayCalibration === 'function' && (
                  <button
                    type="button"
                    aria-pressed={hudPrefs.cutoutMarginPct < 0 && hudPrefs.calibration.cutoutMode === 1}
                    title="仅避让摄像头挖孔所在一侧（解决单侧偏位）"
                    onClick={() => handleUpdateOverlayCalibration({ cutoutMode: 1 })}
                  >
                    仅挖孔侧
                  </button>
                )}
                <button
                  type="button"
                  aria-label="减小屏距"
                  disabled={hudPrefs.cutoutMarginPct === 0}
                  onClick={() => handleSetCutoutMarginPct(hudPrefs.cutoutMarginPct < 0 ? 0 : Math.max(0, hudPrefs.cutoutMarginPct - 1))}
                >
                  -
                </button>
                <span className="m-ov-cutout-val">
                  {hudPrefs.cutoutMarginPct < 0
                    ? (hudPrefs.calibration.cutoutMode === 0 ? '无占位' : hudPrefs.calibration.cutoutMode === 1 ? '单侧' : hudPrefs.calibration.cutoutMode === 2 ? '对称' : '自动')
                    : `${hudPrefs.cutoutMarginPct}%`}
                </span>
                <button
                  type="button"
                  aria-label="增大屏距"
                  disabled={hudPrefs.cutoutMarginPct >= 12}
                  onClick={() => handleSetCutoutMarginPct(hudPrefs.cutoutMarginPct < 0 ? 1 : Math.min(12, hudPrefs.cutoutMarginPct + 1))}
                >
                  +
                </button>
                {typeof overlayBridge?.triggerCalibrationPreview === 'function' && (
                  <button
                    type="button"
                    className="m-ov-shop-lib-btn"
                    title="显示8秒左框与商店槽位对齐线框"
                    onClick={() => handleTriggerCalibrationPreview(8000)}
                  >
                    线框8s
                  </button>
                )}
              </div>
              <div className="m-ov-cutout-hint">
                去掉游戏占位栏、单侧挖孔偏位或 UI 缩放偏移时，点「线框8s」并在「定目标 → 精调」中同步校准
              </div>
            </div>
          </div>
        )}
        {dispSeats.length > 0 ? (
          <>
            <div className="mlite-scope-bar">
              <div className="mlite-scope-left">
                <div className="mlite-seg" role="group" aria-label="漏兜统计范围">
                  <button type="button" className={reportCum ? 'is-active' : ''} onClick={() => setReportCum(true)}>累计</button>
                  <button type="button" className={!reportCum ? 'is-active-round' : ''} onClick={() => { setReportCum(false); setReportRound(capRound); }}>单回合</button>
                </div>
                <div className="mlite-stepper">
                  <button type="button" aria-label="上一回合" onClick={() => { if (reportCum) { setReportCum(false); setReportRound(capRound); } else setReportRound(p => Math.max(1, p - 1)); }}><ChevronLeft size={12} /></button>
                  <span>{reportCum ? `R1-${String(capRound).padStart(2, '0')}` : `R${String(effRound).padStart(2, '0')}`}</span>
                  <button type="button" aria-label="下一回合" onClick={() => { if (reportCum) { setReportCum(false); setReportRound(capRound); } else setReportRound(p => Math.min(capRound, p + 1)); }}><ChevronRight size={12} /></button>
                </div>
              </div>
              <div className="mlite-top-pills">
                <span className={`mlite-pill${totLeak > 0 ? ' is-leak' : ''}`}>漏 {totLeak}</span>
                <span className={`mlite-pill${totAssist > 0 ? ' is-assist' : ''}`}>兜 {totAssist}</span>
                <span className={`mlite-pill${totEsc > 0 ? ' is-escape' : ''}`}>{totEsc > 0 ? `逃 ${totEsc}` : '零逃'}</span>
              </div>
            </div>
            <MobileSeatCards seats={dispSeats} maxMetric={maxM} prepReady={computeMobilePrepReadyState(cap)} />
            <MobileLeakEnemiesPanel
              enemies={leakEnemies}
              cumulative={reportCum}
              effectiveRound={effRound}
              iconClassName="m-enemy-icon"
            />
            {nextTwoWaves.length > 0 && (
              <MobileNextWavesPanel
                waves={nextTwoWaves}
                totalWavesCount={cap?.allWaves?.length ?? 0}
                waveIconSize={14}
                iconClassName="m-enemy-icon"
              />
            )}
            <MobileBossRankCard boss={boss} brand="full" iconClassName="m-enemy-icon" />
            {!hasBossMetrics && (
              <p className="m-ov-telem-note">进入 R14+ 首领战后自动展示 4 人实时 DPS 占比排行。</p>
            )}
          </>
        ) : (
          <div className="m-ov-empty-card">
            <h3>{cap?.running ? '本机抓包运行中 · 等待进入联机对局' : '开启本机抓包查看 4 席实时漏兜与首领 DPS'}</h3>
            <p className="m-muted">
              {captureSync.supported
                ? '无需 Root，开启上方本机抓包后将自动同步 26 项禁选、4 队友本数与激活盟约、实时漏怪协防条及 R14+ 首领 4 人伤害排行。'
                : '实时抓包仅在 Android 客户端悬浮窗中可用。'}
            </p>
            {captureSync.supported && !cap?.running && (
              <button type="button" className="m-primary m-wide" onClick={captureSync.start}>
                <Activity size={14} /> 开启本机实时抓包
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const canCollapseDrawer = Boolean(overlayBridge && (typeof overlayBridge.collapseDrawer === 'function' || typeof overlayBridge.enterStrip === 'function'));
  const showOvCaptureBanner = overlay
    && typeof window !== 'undefined'
    && Boolean(window.PRTSCapture)
    && (captureSync.capture ? !captureSync.capture.running : !window.PRTSCapture?.isRunning?.());

  return <div className={`mobile-app ${overlay ? 'is-overlay is-overlay-hud-v2' : ''}${!overlay && guiding ? ' is-guiding' : ''}`}>
    <MobileHotUpdateControl
      variant="full"
      overlay={overlay}
      headless
      externalOpenSignal={hotUpdateOpenSignal}
      onSummaryChange={setHotUpdateSummary}
    />
    {overlay ? (
      <>
        <header className="m-ov-topbar">
          <button
            type="button"
            className={`m-ov-comp-capsule${ovPickerOpen ? ' is-open' : ''}`}
            aria-expanded={ovPickerOpen}
            aria-label="切换或搜索本局阵容"
            title={comp ? `${comp.title} · 点击换阵` : '点击选择本局序列 I 阵容'}
            onClick={() => setOvPickerOpen(v => !v)}
          >
            <span className="m-ov-comp-title">{comp ? comp.title : '选择本局阵容'}</span>
            <span className="m-ov-comp-swap">⇄ 换阵</span>
          </button>

          <div className="m-ov-tools">
            <button
              type="button"
              className={`m-ov-tool-btn is-shop${hudPrefs.shopHighlight ? ' is-active' : ''}`}
              aria-label="打开商店描框目标库（自定义抓牌、装备与凑盟约）"
              title="商店描框库（自由选牌 / 装备 / 凑盟约）"
              onClick={() => setShopTargetSheetOpen(true)}
            >
              <Crosshair size={12} aria-hidden="true" />
              <span>描框</span>
            </button>
            {hasNativeHudV2 && (
              <>
                {isLandscapeViewport && (
                  <button
                    type="button"
                    className={`m-ov-tool-btn${hudPrefs.widePanel ? ' is-active' : ''}`}
                    title="切换侧边抽屉宽度（窄窗 / 宽窗）"
                    onClick={handleToggleWidePanel}
                  >
                    {hudPrefs.widePanel ? '窄窗' : '宽窗'}
                  </button>
                )}
                <button
                  type="button"
                  className="m-ov-tool-btn"
                  title="循环切换抽屉透明度（100% / 86% / 72%）"
                  onClick={handleCycleAlpha}
                >
                  {hudPrefs.alphaPct}%
                </button>
              </>
            )}
            <button
              type="button"
              className="m-ov-tool-btn m-ov-tool-icon"
              aria-label="打开终端菜单（主题、字号、丝带停靠与悬浮入口设置）"
              title="主题、字号、丝带停靠与更多设置"
              onClick={() => setSysMenuOpen(true)}
            >
              <SlidersHorizontal size={14} strokeWidth={2.1} />
            </button>
            {canCollapseDrawer && (
              <button
                type="button"
                className="m-ov-tool-btn is-close"
                title="收起侧边抽屉回到顶边丝带"
                onClick={handleCollapseDrawer}
              >
                收起
              </button>
            )}
          </div>
        </header>

        {showOvCaptureBanner && (() => {
          const capErr = captureSync.capture?.status === 'error' ? captureSync.capture.message : '';
          const isVpnConflict = Boolean(capErr && /加速器|其他 VPN|梯子/.test(capErr));
          return (
            <div className={`m-ov-capture-banner${capErr ? ' is-error' : ''}`} role={capErr ? 'alert' : 'status'}>
              <span className="m-ov-capture-banner-text">
                {capErr || '未开启本机抓包 · 回合/左框/商店描框暂不同步'}
              </span>
              <div className="m-ov-capture-banner-actions">
                {isVpnConflict && window.PRTSCapture?.startForce && (
                  <button
                    type="button"
                    className={`m-ov-capture-banner-btn is-force${ovForceArmed ? ' is-armed' : ''}`}
                    onClick={() => {
                      if (!ovForceArmed) {
                        setOvForceArmed(true);
                        return;
                      }
                      setOvForceArmed(false);
                      window.PRTSCapture?.startForce?.();
                      captureSync.poll(true);
                    }}
                  >
                    {ovForceArmed ? '确认顶掉梯子' : '强行接管'}
                  </button>
                )}
                <button
                  type="button"
                  className="m-ov-capture-banner-btn"
                  onClick={() => {
                    setOvForceArmed(false);
                    if (capErr && window.PRTSCapture?.restart) {
                      window.PRTSCapture.restart();
                      captureSync.poll(true);
                    } else if (window.PRTSCapture?.start) {
                      window.PRTSCapture.start();
                      captureSync.poll(true);
                    }
                  }}
                >
                  {capErr ? '重试' : '开启抓包'}
                </button>
              </div>
            </div>
          );
        })()}

        {ovPickerOpen && (
          <section className="m-ov-picker-sheet" aria-label="内联换阵面板">
            <div className="m-ov-picker-search-row">
              <div className="m-ov-picker-input-wrap">
                <Search size={12} className="m-ov-picker-search-icon" aria-hidden="true" />
                <input
                  ref={ovSearchInputRef}
                  type="search"
                  className="m-ov-picker-input"
                  aria-label="搜索序列 I 阵容或干员名"
                  placeholder="搜序列 I 阵容 / 干员名（支持拼音外号）…"
                  value={ovPickerQuery}
                  onChange={e => setOvPickerQuery(e.target.value)}
                />
                {ovPickerQuery && (
                  <button
                    type="button"
                    className="m-ov-picker-clear"
                    aria-label="清空换阵搜索"
                    onMouseDown={e => e.preventDefault()}
                    onPointerDown={e => e.preventDefault()}
                    onClick={() => { setOvPickerQuery(''); ovSearchInputRef.current?.focus(); }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            </div>
            <div className="m-ov-picker-bar">
              <div className="m-ov-picker-pools" role="tablist" aria-label="换阵序列池">
                <button type="button" role="tab" aria-selected={ovPickerPool === 's1'} onClick={() => setOvPickerPool('s1')}>
                  序列I ({s1Pool.length})
                </button>
                <button type="button" role="tab" aria-selected={ovPickerPool === 'local'} onClick={() => setOvPickerPool('local')}>
                  本地 ({localPool.length})
                </button>
                <button type="button" role="tab" aria-selected={ovPickerPool === 's0'} onClick={() => setOvPickerPool('s0')}>
                  序列0 ({s0Pool.length})
                </button>
              </div>
              <div className="m-ov-picker-quick-actions">
                <button
                  type="button"
                  className={`m-ov-picker-chip${banCount > 0 ? ' is-ban-active' : ''}`}
                  onClick={() => { scrollToOpPickerRef.current = false; setCorrecting(true); }}
                >
                  {banCount > 0 && <span className="m-ban-dot" aria-hidden="true" />}
                  禁选({banCount})
                </button>
                <button type="button" className="m-ov-picker-chip" onClick={() => { setShareError(''); setShareModalOpen(true); }}>
                  分享码
                </button>
              </div>
            </div>
            <div className="m-ov-picker-list">
              {ovFilteredComps.length > 0 ? ovFilteredComps.slice(0, 30).map(({ comp: item, score, status, statusLabel, blockedReasons }) => {
                const isCur = item.id === session.compId;
                const isFav = favSet.has(item.id);
                const mainOps = item.phases[item.phases.length - 1]?.fieldOperators?.slice(0, 4).map(o => canonicalOpName(o.name)).join('/') || '';
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`m-ov-picker-item${isCur ? ' is-cur' : ''}`}
                    onClick={() => handleOverlayPickComp(item.id)}
                  >
                    <div className="m-ov-picker-item-main">
                      <strong>{isFav ? '★ ' : ''}{item.title}</strong>
                      <small>{item.difficulty}{blockedReasons.length > 0 ? ` · ${summarizeBlockedReasons(blockedReasons, statusLabel)}` : ''}{mainOps ? ` · ${mainOps}` : ''}</small>
                    </div>
                    <span className={`m-score-badge is-${resolveCompScoreTier(score, status)}`}>{score}分</span>
                    <span className="m-ov-picker-item-action">{isCur ? '当前' : '切换'}</span>
                  </button>
                );
              }) : (
                <div className="m-ov-picker-empty">
                  {ovPickerQuery.trim()
                    ? `未找到匹配「${ovPickerQuery.trim()}」的阵容，可切换上方序列池查找。`
                    : ovPickerPool === 'local'
                      ? '暂无本地导入阵容，可点右上「分享码」导入。'
                      : '当前序列暂无可用推荐阵容，可点「禁选」核对受限项。'}
                </div>
              )}
            </div>
          </section>
        )}

        <nav className="m-ov-tabs" role="tablist" aria-label="悬浮抽屉五页签">
          {OVERLAY_TABS.map(tabItem => (
            <button
              key={tabItem.id}
              type="button"
              role="tab"
              aria-selected={ovTab === tabItem.id}
              className={`m-ov-tab${ovTab === tabItem.id ? ' is-active' : ''}`}
              onClick={() => setOvTab(tabItem.id)}
            >
              {tabItem.label}
            </button>
          ))}
        </nav>

        {storageError && <p role="alert" className="m-warning">本机未能保存进度，关闭前请记下当前回合。</p>}

        <main className="m-ov-body">
          {ovTab === 'telem' ? (
            renderOverlayTelemBody()
          ) : comp ? (
            <Suspense fallback={<div style={{ padding: 14 }}>正在载入攻略…</div>}>
              <MobileGuide
                overlayMode
                overlayTab={ovTab}
                comp={comp}
                round={round}
                bans={session.bans}
                ownedMap={ownedMapForComp}
                liveCapture={captureSync.capture}
                seasonCatalog={seasonCatalog}
                roundSyncProgress={roundSyncProgress}
                roundSync={roundSync}
                onRound={handleGuideRound}
                onToggleOwned={handleToggleOwned}
                onClearOwned={handleClearOwned}
                onBack={() => setOvPickerOpen(true)}
                onOpenImage={openImage}
                onStartCapture={captureSync.start}
                captureSupported={captureSync.supported}
                plazaSession={plazaSession}
                onRequireAuth={handleRequireAuth}
              />
            </Suspense>
          ) : (
            <div className="m-ov-empty-card">
              <h3>尚未选择本局跟打阵容</h3>
              <p className="m-muted">点左上角金色「选择本局阵容 ⇄ 换阵」或下方快捷推荐即可进入全流程跟打，也可切「漏兜·DPS」看 4 席实况。</p>
              <div className="m-ov-empty-actions">
                <button
                  type="button"
                  className={`m-ov-picker-chip${banCount > 0 ? ' is-ban-active' : ''}`}
                  onClick={() => { scrollToOpPickerRef.current = false; setCorrecting(true); }}
                >
                  {banCount > 0 && <span className="m-ban-dot" aria-hidden="true" />}
                  {banCount > 0 ? `禁选(${banCount})` : '核对禁选'}
                </button>
                <button type="button" className="m-ov-inline-cta" onClick={() => setOvPickerOpen(true)}>
                  打开换阵搜索
                </button>
                <button
                  type="button"
                  className="m-ov-picker-chip"
                  onClick={() => setShopTargetSheetOpen(true)}
                >
                  <Crosshair size={11} aria-hidden="true" /> 自定义描框库
                </button>
              </div>
              {banPreviewPool.length > 0 && (
                <div className="m-ov-picker-list" style={{ maxHeight: 'none' }}>
                  {banPreviewPool.slice(0, 4).map(({ comp: item, score, status }) => (
                    <button key={item.id} type="button" className="m-ov-picker-item" onClick={() => handleOverlayPickComp(item.id)}>
                      <div className="m-ov-picker-item-main">
                        <strong>{item.title}</strong>
                        <small>{item.difficulty} · {item.covenants.slice(0, 3).join(' / ')}</small>
                      </div>
                      <span className={`m-score-badge is-${resolveCompScoreTier(score, status)}`}>{score}分</span>
                      <span className="m-ov-picker-item-action">跟打</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </>
    ) : (
      <>
    <header className="m-workbar" hidden={guiding}><strong>{session.step === 'ban' ? '识别与推荐' : session.step === 'plans' ? '选择方案' : session.step === 'report' ? '局内战报与导出' : '随行资料库'}</strong>
      {hotUpdateSummary?.hasUpdate && (
        <button
          type="button"
          className="m-icon-button m-menu-trigger"
          aria-label="发现可用更新"
          title={hotUpdateSummary.label}
          onClick={() => setHotUpdateOpenSignal(n => n + 1)}
        >
          <Download size={16} />
          <span className="m-menu-dot" aria-hidden="true" />
        </button>
      )}
      {(lanSync.supported || lanHost.supported) && <button className={`m-icon-button m-lan-trigger${(lanSync.lan?.status === 'connected' || lanHost.hostState?.enabled) ? ' is-connected' : ''}`} aria-label="无线副屏与投屏配对" title="无线副屏与投屏配对" onClick={() => setLanModal(true)}><Wifi size={16} /></button>}
      <button
        type="button"
        className="m-icon-button"
        aria-label="商店描框目标库"
        title="商店描框目标库（自定义抓牌/装备/盟约预设）"
        onClick={() => setShopTargetSheetOpen(true)}
      >
        <Crosshair size={16} />
      </button>
      <button
        type="button"
        className={`m-workbar-ticket-btn${adminOpenTickets > 0 ? ' has-alert' : ''}`}
        aria-label="工单与意见反馈"
        title="工单与意见反馈"
        onClick={() => setTicketModalOpen(true)}
      >
        <MessageSquareWarning size={14} />
        <span>工单</span>
        {adminOpenTickets > 0 && <span className="m-menu-dot" aria-hidden="true" />}
      </button>
      <button
        type="button"
        className="m-icon-button m-menu-trigger"
        aria-label="打开菜单（主题、账号、工单与帮助）"
        title="菜单"
        onClick={() => setSysMenuOpen(true)}
      >
        <SlidersHorizontal size={16} />
        {(adminOpenTickets > 0 || hotUpdateSummary?.hasUpdate) && <span className="m-menu-dot" aria-hidden="true" />}
      </button>
    </header>
    {storageError && <p role="alert" className="m-warning">本机未能保存进度，关闭前请记下当前回合。</p>}
    <main className={`m-scroll ${session.step === 'guide' ? 'is-guide' : session.step === 'ban' ? 'is-scan' : session.step === 'library' ? 'is-library' : ''}`} ref={scrollRef} onScroll={handleMainScroll}>
      {(visitedSteps.has('ban') || session.step === 'ban') && (
        <div className="m-step-panel" hidden={session.step !== 'ban'}>
          <div className="m-scan-layout"><section className="m-scan-controls" aria-label="识别与校正">
        <MobileCaptureToggle
          capture={captureSync.capture}
          supported={captureSync.supported}
          onStart={captureSync.start}
          onStop={captureSync.stop}
          onRestart={captureSync.restart}
        />
        {!overlay && <MobileLanPanel
          sharedLan={lanSync.lan}
          onConnect={lanSync.connect}
          onDisconnect={lanSync.disconnect}
          sharedHost={lanHost.hostState}
          hostSupported={lanHost.supported}
          onToggleHost={lanHost.setEnabled}
          onRefreshHostPin={lanHost.refreshPin}
        />}
        <div className="m-ban-result"><div className="m-result-heading"><strong>{session.scanComplete ? '26 项已确认' : session.scanId ? `已确认 ${session.confirmedCovenants?.length || 0}/26` : '本局条件'} · {session.bans.bannedCovenants.length} 盟约{session.bans.bannedOperators.length > 0 ? ` · ${session.bans.bannedOperators.length} 干员` : ''}</strong><button className="m-text-button" aria-expanded={correcting} onClick={() => { scrollToOpPickerRef.current = false; setCorrecting(true); }}>补录 / 校正</button></div>
          <div className="m-restricted-chips">{session.bans.bannedCovenants.map(name => <button key={name} onClick={() => dispatch({ type: 'ban', group: 'bannedCovenants', name })} aria-label={`将${name}改为可用`}>{name}<X size={12} /></button>)}</div>
          {session.bans.bannedOperators.length > 0 && (
            <div className="m-op-ban-fold">
              <div className="m-op-ban-bar">
                <button
                  type="button"
                  className="m-op-ban-toggle"
                  aria-expanded={opBanExpanded}
                  onClick={() => setOpBanExpanded(v => !v)}
                >
                  <ChevronDown size={14} className={opBanExpanded ? 'is-open' : undefined} />
                  <span>禁用干员</span>
                  <strong>{session.bans.bannedOperators.length} 人</strong>
                  {classifiedBannedOps.independent.length > 0 && (
                    <em>独立 {classifiedBannedOps.independent.length}</em>
                  )}
                </button>
                <button
                  type="button"
                  className="m-text-button m-op-ban-edit"
                  onClick={() => {
                    scrollToOpPickerRef.current = true;
                    setOpPickerScope('banned');
                    setOpPickerOpen(true);
                    setCorrecting(true);
                  }}
                >
                  管理
                </button>
              </div>
              {opBanExpanded && (
                <div className="m-op-ban-inline">
                  {classifiedBannedOps.independent.map(name => (
                    <button
                      key={name}
                      type="button"
                      className="m-op-ban-chip"
                      aria-label={`移除禁用干员 ${name}`}
                      onClick={() => dispatch({ type: 'ban', group: 'bannedOperators', name })}
                    >
                      <OperatorAvatar name={name} size="sm" showName={false} showTier={false} />
                      <span>{name}</span>
                      <X size={11} />
                    </button>
                  ))}
                  {classifiedBannedOps.implied.length > 0 && (
                    <button
                      type="button"
                      className="m-op-ban-implied"
                      onClick={() => {
                        scrollToOpPickerRef.current = true;
                        setOpPickerScope('banned');
                        setOpPickerOpen(true);
                        setCorrecting(true);
                      }}
                    >
                      + 其余 {classifiedBannedOps.implied.length} 名核心盟约连带干员
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {session.scanComplete === false && <p className="m-warning">仍有 {26 - (session.confirmedCovenants?.length || 0)} 项未确认，以下仅为候选，请补录或重新识别。</p>}
        </section><section className="m-recommendations" aria-label="本局推荐方案">
        <div className="m-quick-plans">{banPreviewPool.slice(0, 2).map(({ comp: item, statusLabel, blockedReasons }, index) => {
          const isFav = favSet.has(item.id);
          return <div key={item.id} className={`m-quick-plan-row ${index === 0 ? 'is-first' : ''}${isFav ? ' is-fav' : ''}`}>
            <button className="m-quick-plan" onClick={() => dispatch({ type: 'choose', id: item.id })}>
              <span className={`m-quick-rank${isFav ? ' is-fav' : ''}`}>{isFav ? '★收藏' : session.scanComplete ? (index === 0 ? '首选' : '备选') : '候选'}</span>
              <span><strong title={item.title}>{item.title}</strong><StrategyBadge text={item.strategist} /><small>{summarizeBlockedReasons(blockedReasons, statusLabel)} · {item.difficulty}</small></span>
              <ArrowRight size={17} />
            </button>
            <button type="button" className={`m-star-btn${isFav ? ' is-active' : ''}`} aria-pressed={isFav} aria-label={isFav ? `取消收藏 ${item.title}` : `收藏 ${item.title}`} title={isFav ? '取消收藏' : '收藏并置顶'} onClick={() => toggleFavorite(item.id)}>
              <Star size={14} fill={isFav ? 'currentColor' : 'none'} />
            </button>
          </div>;
        })}</div>
        {banPreviewPool.length === 0 && (
          <p className="m-notice">
            {plazaSyncing
              ? '正在同步社区广场最新序列 I 攻略方案…'
              : '暂未匹配到可用的序列 I 方案，可点下方进入「方案」刷新线上库或查看受限说明。'}
          </p>
        )}
        <button
          className="m-text-button m-wide"
          onClick={() => {
            dispatch({ type: 'step', step: 'plans' });
          }}
        >
          查看全部序列 I 方案{banPreviewPool.length > 0 ? ` · ${banPreviewPool.length} 套候选` : ''} <ArrowRight size={16} />
        </button>
        </section></div>
        </div>
      )}

      {(visitedSteps.has('plans') || session.step === 'plans') && (
        <div className="m-step-panel" hidden={session.step !== 'plans'}>
        <div className="m-plans-search-bar">
          <Search size={14} className="m-plans-search-icon" aria-hidden="true" />
          <input
            ref={planSearchInputRef}
            type="search"
            className="m-plans-search-input"
            aria-label="搜索阵容方案"
            placeholder="搜阵容名 / 干员（支持拼音外号）/ 盟约"
            value={planQuery}
            onChange={e => setPlanQuery(e.target.value)}
          />
          {planQuery && (
            <button
              type="button"
              className="m-plans-search-clear"
              aria-label="清空搜索"
              onMouseDown={e => e.preventDefault()}
              onPointerDown={e => e.preventDefault()}
              onClick={() => {
                setPlanQuery('');
                planSearchInputRef.current?.focus();
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="m-plans-source-row">
          <div
            ref={planPoolSegRef}
            className="m-season-seg m-plan-pool-seg m-scroll-fade"
            role="tablist"
            aria-label="阵容来源与序列"
            onScroll={e => syncHorizontalScrollFade(e.currentTarget)}
          >
            <button
              type="button"
              role="tab"
              aria-selected={planPool === 's1'}
              className={planPool === 's1' ? 'is-active' : ''}
              onClick={() => setPlanPool('s1')}
            >
              序列I 推荐 ({s1Pool.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={planPool === 's0'}
              className={planPool === 's0' ? 'is-active' : ''}
              onClick={() => setPlanPool('s0')}
            >
              序列0 历史 ({s0Pool.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={planPool === 'local'}
              className={planPool === 'local' ? 'is-active' : ''}
              onClick={() => setPlanPool('local')}
            >
              我的本地 ({localPool.length})
            </button>
          </div>
          <button
            type="button"
            className="m-share-btn"
            onClick={() => { setShareError(''); setShareModalOpen(true); }}
          >
            <Import size={13} />
            <span>分享码</span>
          </button>
        </div>
        <div className="m-plans-compact-bar">
          <button
            className={`m-compact-back${banCount > 0 ? ' is-ban-active' : ''}`}
            onClick={() => dispatch({ type: 'step', step: 'ban' })}
          >
            <ArrowLeft size={13} /> 校正({banCount}禁)
          </button>
          <span className="m-compact-count">可用 {filtered.length} 套</span>
          <div
            ref={difficultyChipsRef}
            className="m-chips m-chips-compact m-scroll-fade"
            aria-label="阵容难度"
            onScroll={e => syncHorizontalScrollFade(e.currentTarget)}
          >
            {([
              ['全部', '全部'],
              ['已收藏', favorites.length > 0 ? `★${favorites.length}` : '★收藏'],
              ['新手轮椅', '新手'],
              ['进阶公式', '进阶'],
              ['高难上限', '高难'],
            ] as const).map(([key, label]) => (
              <button key={key} aria-pressed={difficulty === key} onClick={() => setDifficulty(key)}>{label}</button>
            ))}
          </div>
        </div>
        {session.scanComplete === false && <p className="m-warning">本次盟约尚未读全，以下为候选方案。</p>}
        {plazaSyncError && planPool === 's1' && filtered.length > 0 && (
          <div className="m-warning" role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ flex: 1, minWidth: 0 }}>线上刷新失败：{plazaSyncError}</span>
            <button
              type="button"
              className="m-text-button"
              style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
              disabled={plazaSyncing}
              onClick={() => void refreshPlaza(false)}
            >
              {plazaSyncing ? '重试中…' : '重试'}
            </button>
          </div>
        )}
        {filtered.length === 0 && (
          planQuery.trim() ? (
            <div className="m-card">
              <h2>未找到匹配「{planQuery.trim()}」的阵容</h2>
              <p>可清空搜索词、放宽难度筛选，或在其它版本池中查找。</p>
              <div className="m-empty-actions">
                <button type="button" className="m-secondary" onClick={() => { setPlanQuery(''); setDifficulty('全部'); }}>
                  清空搜索与筛选
                </button>
                {otherPoolSearchHits.map(hit => (
                  <button
                    key={hit.id}
                    type="button"
                    className="m-primary"
                    onClick={() => { setPlanPool(hit.id); setDifficulty('全部'); }}
                  >
                    在「{hit.label}」查看 ({hit.count})
                  </button>
                ))}
              </div>
            </div>
          ) : planPool === 's1' && plazaSyncing ? (
            <div className="m-card">
              <h2>正在同步序列 I 推荐阵容…</h2>
              <p>首次同步需要几秒钟，也可先查看经典 序列 0 历史公式。</p>
              <div className="m-empty-actions">
                <button type="button" className="m-secondary" onClick={() => { setPlanPool('s0'); setDifficulty('全部'); }}>
                  查看序列0 历史 ({s0Pool.length})
                </button>
              </div>
            </div>
          ) : planPool === 's1' && plazaSyncError ? (
            <div className="m-card" role="alert">
              <h2>无法连接社区广场</h2>
              <p>{plazaSyncError}</p>
              <div className="m-empty-actions">
                <button type="button" className="m-primary" disabled={plazaSyncing} onClick={() => void refreshPlaza(false)}>
                  {plazaSyncing ? '正在重连…' : '重试同步'}
                </button>
                <button type="button" className="m-secondary" onClick={() => { setPlanPool('s0'); setDifficulty('全部'); }}>
                  查看序列0 历史 ({s0Pool.length})
                </button>
              </div>
            </div>
          ) : planPool === 'local' ? (
            <div className="m-card">
              <h2>{difficulty === '已收藏' ? '本地暂无已收藏阵容' : '还没有导入本地阵容'}</h2>
              <p>点击右上角「分享码」粘贴 PRTS# 超短码或离线长码，导入后即可在「我的本地」随时跟打。</p>
              <div className="m-empty-actions">
                <button type="button" className="m-primary" onClick={() => { setShareError(''); setShareModalOpen(true); }}>
                  导入分享码
                </button>
                <button type="button" className="m-secondary" onClick={() => { setPlanPool(s1Pool.length > 0 ? 's1' : 's0'); setDifficulty('全部'); }}>
                  {s1Pool.length > 0 ? `查看序列I 推荐 (${s1Pool.length})` : `查看序列0 历史 (${s0Pool.length})`}
                </button>
              </div>
            </div>
          ) : (
            <div className="m-card">
              <h2>{difficulty === '已收藏' ? '当前版本池没有已收藏阵容' : planPool === 's1' ? '当前筛选暂无序列 I 推荐阵容' : '当前筛选暂无可用历史阵容'}</h2>
              <p>{difficulty === '已收藏' ? '点击任意方案右上角星标即可收藏并置顶。' : '可切换版本池、放宽难度筛选或导入分享码。'}</p>
              <div className="m-empty-actions">
                {difficulty !== '全部' ? (
                  <button type="button" className="m-secondary" onClick={() => setDifficulty('全部')}>
                    显示全部难度
                  </button>
                ) : (
                  <button type="button" className="m-secondary" onClick={() => { setPlanPool(planPool === 's1' ? 's0' : 's1'); setDifficulty('全部'); }}>
                    {planPool === 's1' ? `查看序列0 历史 (${s0Pool.length})` : `查看序列I 推荐 (${s1Pool.length})`}
                  </button>
                )}
                <button type="button" className="m-primary" onClick={() => { setShareError(''); setShareModalOpen(true); }}>
                  导入分享码
                </button>
              </div>
            </div>
          )
        )}
        <div className="m-plan-grid m-plan-grid-compact">{filtered.map(({ comp: item, score, status, statusLabel, blockedReasons, pivotAdvice }, index) => {
          const mainPhase = getRecommendedPaceForRound(item, 15).activePhaseName;
          const previewOps = item.phases.find(phase => phase.phaseName === mainPhase)?.fieldOperators || [];
          const isFav = favSet.has(item.id);
          const resumedRound = session.rounds[item.id];
          return <article
            className={`m-card m-plan m-plan-compact${isFav ? ' is-fav' : ''}${session.compId === item.id ? ' is-selected' : ''}`}
            key={item.id}
            onClick={(ev) => {
              if ((ev.target as HTMLElement).closest('button,details,summary')) return;
              dispatch({ type: 'choose', id: item.id });
            }}
          >
            <div className="m-plan-toprow">
              <span className="m-plan-rank">{String(index + 1).padStart(2, '0')}</span>
              <h2 className="m-plan-title" title={item.title}>{item.title}</h2>
              <strong className={`m-plan-score m-score-badge is-${resolveCompScoreTier(score, status)}`}>{score}分</strong>
              <button type="button" className={`m-star-btn m-star-sm${isFav ? ' is-active' : ''}`} aria-pressed={isFav} aria-label={isFav ? `取消收藏 ${item.title}` : `收藏 ${item.title}`} title={isFav ? '取消收藏' : '收藏并置顶'} onClick={() => toggleFavorite(item.id)}>
                <Star size={12} fill={isFav ? 'currentColor' : 'none'} />
              </button>
              <button type="button" className="m-plan-go" aria-label={`选择方案 ${item.title}`} onClick={() => dispatch({ type: 'choose', id: item.id })}>
                {resumedRound ? `R${resumedRound}` : '跟打'}<ArrowRight size={12} />
              </button>
            </div>
            <div className="m-plan-subrow">
              <StrategyBadge text={item.strategist} compact />
              <span className="m-plan-diff">{item.difficulty}</span>
              <div className="m-tags m-tags-compact">{item.covenants.map(cov => <span key={cov}>{cov}</span>)}</div>
            </div>
            <div className="m-plan-avatars m-plan-avatars-compact" aria-label="主阵容预览">
              {previewOps.map((op, i) => <OperatorAvatar key={`${op.name}-${i}`} name={op.name} tier={op.tier} size="sm" eager={index < 8} />)}
            </div>
            {blockedReasons.length > 0 && <details className="m-notice m-notice-compact"><summary>{summarizeBlockedReasons(blockedReasons, statusLabel)}</summary><ul>{blockedReasons.map(line => <li key={line}>{line}</li>)}</ul><p>{pivotAdvice}</p></details>}
          </article>;
        })}</div>
        {blocked.length > 0 && <details className="m-card m-blocked-fold"><summary>受限方案 <span>{blocked.length} 套</span><ChevronDown size={15} /></summary>{blocked.map(item => <div className="m-blocked" key={item.comp.id}><div className="m-blocked-head"><h3>{item.comp.title}</h3><span className={`m-score-badge is-${resolveCompScoreTier(item.score, item.status)}`}>{item.score}分</span></div><ul>{item.blockedReasons.map(line => <li key={line}>{line}</li>)}</ul><p>{item.pivotAdvice}</p><button className="m-secondary m-wide" onClick={() => dispatch({ type: 'choose', id: item.comp.id })}>查看攻略与限制</button></div>)}</details>}
        </div>
      )}

      {(visitedSteps.has('guide') || session.step === 'guide') && (
        <div className="m-step-panel is-guide-panel" hidden={session.step !== 'guide'}>
          {!comp ? (
            <div className="m-card" style={{ marginTop: 8 }}>
              <h2>正在载入方案数据…</h2>
              <p className="m-muted">若该线上方案已被作者删除或尚未同步完成，可返回列表重新选择。</p>
              <button type="button" className="m-primary m-wide" style={{ marginTop: 8 }} onClick={() => dispatch({ type: 'step', step: 'plans' })}>
                返回选择方案
              </button>
            </div>
          ) : (
            <Suspense fallback={<div style={{ padding: 16 }}>正在载入攻略界面…</div>}>
              <MobileGuide
                comp={comp}
                round={round}
                bans={session.bans}
                ownedMap={ownedMapForComp}
                liveCapture={captureSync.capture}
                roundSyncProgress={roundSyncProgress}
                roundSync={roundSync}
                onRound={handleGuideRound}
                onToggleOwned={handleToggleOwned}
                onClearOwned={handleClearOwned}
                onBack={handleGuideBack}
                onOpenImage={openImage}
                onOpenMenu={() => setSysMenuOpen(true)}
                hasMenuAlert={Boolean(adminOpenTickets > 0 || hotUpdateSummary?.hasUpdate)}
                plazaSession={plazaSession}
                onRequireAuth={handleRequireAuth}
              />
            </Suspense>
          )}
        </div>
      )}

      {(visitedSteps.has('report') || session.step === 'report') && (
        <div className="m-step-panel" hidden={session.step !== 'report'}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
            <div hidden={reportSubTab !== 'match'}>
          {(() => {
        const cap = captureSync.capture;
        const capRound = Math.max(1, Math.min(15, cap?.round || round || 1));
        const capRounds = Array.isArray(cap?.rounds) ? cap.rounds : [];
        const effRound = reportCum ? 0 : Math.max(1, Math.min(capRound, reportRound));
        const baseSeats = Array.isArray(cap?.seats) ? cap.seats : [];
        const dispSeats = reportCum || baseSeats.length === 0
          ? baseSeats
          : baseSeats.map(s => {
              const roundRec = capRounds.find(r => r.round === effRound);
              const cell = (Array.isArray(roundRec?.seats) ? roundRec.seats : []).find(c => c.seat === s.seat);
              return {
                ...s,
                leaked: cell?.leaked ?? 0,
                assisted: cell?.assisted ?? 0,
                covered: cell?.covered ?? 0,
                escaped: cell?.escaped ?? 0,
              };
            });
        const maxM = Math.max(1, ...dispSeats.map(s => Math.max(s.leaked, s.assisted)));
        const curRec = capRounds.find(r => r.round === effRound);
        const totLeak = reportCum ? (cap?.leak?.cumLeaks ?? cap?.leak?.totalLeaks ?? 0) : (curRec?.totalLeaks ?? 0);
        const totAssist = reportCum ? (cap?.leak?.cumAssisted ?? cap?.leak?.assistKills ?? 0) : (curRec?.totalAssisted ?? 0);
        const totEsc = reportCum ? (cap?.leak?.cumEscaped ?? cap?.leak?.uncoveredLeaks ?? 0) : (curRec?.totalEscaped ?? 0);
        const leakEnemies = resolveMobileLeakEnemies(cap, reportCum, effRound, capRound);
        const nextTwoWaves = resolveMobileNextTwoWaves(cap, capRound);
        const boss = cap?.boss;
        return (
          <div className="mlite-full-brand" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <MobileCaptureToggle
              capture={cap}
              supported={captureSync.supported}
              onStart={captureSync.start}
              onStop={captureSync.stop}
              onRestart={captureSync.restart}
            />
            {!captureSync.supported && dispSeats.length === 0 && (
              <section className="mlite-panel" role="note" aria-label="本机抓包环境提示">
                <div className="mlite-empty">
                  {(lanSync.supported || lanHost.supported)
                    ? '当前环境未检测到安卓原生抓包桥（本机实时战报需在 Android 客户端 APK 中启用）。可在右上角菜单连接电脑端「无线副屏」，或使用下方手动记牌战报。'
                    : '当前环境未检测到安卓原生抓包桥（本机实时战报需在 Android 客户端 APK 中启用）。可使用下方手动记牌战报，或在电脑端开启「副屏」扫码连接网页副屏。'}
                </div>
              </section>
            )}
            {dispSeats.length > 0 && (
              <>
                <div className="mlite-scope-bar">
                  <div className="mlite-scope-left">
                    <div className="mlite-seg" role="group" aria-label="统计范围">
                      <button type="button" className={reportCum ? 'is-active' : ''} onClick={() => setReportCum(true)}>累计</button>
                      <button type="button" className={!reportCum ? 'is-active-round' : ''} onClick={() => { setReportCum(false); setReportRound(capRound); }}>单回合</button>
                    </div>
                    <div className="mlite-stepper">
                      <button type="button" aria-label="上一回合" onClick={() => { if (reportCum) { setReportCum(false); setReportRound(capRound); } else setReportRound(p => Math.max(1, p - 1)); }}><ChevronLeft size={12} /></button>
                      <span>{reportCum ? `R1-${String(capRound).padStart(2, '0')}` : `R${String(effRound).padStart(2, '0')}`}</span>
                      <button type="button" aria-label="下一回合" onClick={() => { if (reportCum) { setReportCum(false); setReportRound(capRound); } else setReportRound(p => Math.min(capRound, p + 1)); }}><ChevronRight size={12} /></button>
                    </div>
                  </div>
                  <div className="mlite-top-pills">
                    <span className={`mlite-pill${totLeak > 0 ? ' is-leak' : ''}`}>漏 {totLeak}</span>
                    <span className={`mlite-pill${totAssist > 0 ? ' is-assist' : ''}`}>兜 {totAssist}</span>
                    <span className={`mlite-pill${totEsc > 0 ? ' is-escape' : ''}`}>{totEsc > 0 ? `逃 ${totEsc}` : '零逃'}</span>
                  </div>
                </div>
                <MobileSeatCards seats={dispSeats} maxMetric={maxM} prepReady={computeMobilePrepReadyState(cap)} />
              </>
            )}
            <MobileLeakEnemiesPanel
              enemies={leakEnemies}
              cumulative={reportCum}
              effectiveRound={effRound}
              iconClassName="m-enemy-icon"
            />
            {(nextTwoWaves.length > 0 || Boolean(cap?.running)) && (
              <MobileNextWavesPanel
                waves={nextTwoWaves}
                totalWavesCount={cap?.allWaves?.length ?? 0}
                emptyText={cap?.running ? '等待服务端同步下两波出怪清单…' : undefined}
                waveIconSize={15}
                iconClassName="m-enemy-icon"
              />
            )}
            <MobileBossRankCard boss={boss} brand="full" iconClassName="m-enemy-icon" />
            {dispSeats.length > 0 && capRounds.length > 0 && (
              <section className="mlite-panel mlite-matrix-panel" aria-label="本局回合漏兜矩阵">
                <div className="mlite-panel-head mlite-matrix-head">
                  <span className="mlite-matrix-title">// R01–R{String(capRound).padStart(2, '0')} 回合漏兜矩阵</span>
                  <span className="mlite-matrix-summary">
                    <span className="mlite-matrix-stat">漏{cap?.leak?.cumLeaks ?? 0}</span>
                    <span aria-hidden="true">·</span>
                    <span className="mlite-matrix-stat">兜{cap?.leak?.cumAssisted ?? 0}</span>
                    <span aria-hidden="true">·</span>
                    <span className="mlite-matrix-stat">逃{cap?.leak?.cumEscaped ?? 0}</span>
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table className="mlite-matrix-table">
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>回合</th>
                        {baseSeats.map(s => (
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
                      {[...capRounds].reverse().map(r => (
                        <tr key={r.round}>
                          <td style={{ textAlign: 'left', fontWeight: 800, color: r.totalEscaped > 0 ? '#ff8080' : '#cbd5e1' }}>R{String(r.round).padStart(2, '0')}</td>
                          {baseSeats.map(s => {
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
                                    {cell.leaked > 0 && <b style={{ color: cell.escaped > 0 ? '#ff8080' : '#fbbf24' }}>漏{cell.leaked}{cell.escaped > 0 ? `(逃${cell.escaped})` : ''}</b>}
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
            )}
            <details className="m-legacy-manual-report">
              <summary>手动记牌战报（旧版备用）</summary>
              <div className="m-legacy-manual-report-body">
                <Suspense fallback={<div style={{ padding: 16 }}>正在载入战报…</div>}>
                  <MatchReport sharedLanSync={lanSync} hasActiveComp={Boolean(comp)} embedded />
                </Suspense>
              </div>
            </details>
          </div>
        );
      })()}
            </div>
          </div>
        </div>
      )}
      {(visitedSteps.has('library') || session.step === 'library') && (
        <div className="m-step-panel m-library-keepalive" hidden={session.step !== 'library'}>
          <Suspense fallback={<div style={{ padding: 16 }}>正在载入资料库…</div>}>
            <MobileReference bans={session.bans} onOpenImage={openImage} />
          </Suspense>
        </div>
      )}
    </main>
    {guiding && <div className="m-round-controls"><button className="m-secondary chamfer-box" aria-label="上一回合" disabled={round <= 1} onClick={() => manualRound(round - 1)}><ArrowLeft size={17} /><span>上一回合</span></button><button className="m-primary chamfer-box" aria-label="下一回合" disabled={round >= 15} onClick={() => manualRound(round + 1)}><span>{round === 15 ? '已到终盘' : '下一回合'}</span><ArrowRight size={17} /></button></div>}
    <nav className="m-bottom-nav" aria-label="手机导航">{([
      ['ban', '识别', ShieldBan], ['plans', '方案', Crosshair], ['guide', '跟进', Check], ['report', '战报', Activity], ['library', '资料', BookOpen],
    ] as const).map(([step, title, Icon]) => (
      <button
        key={step}
        aria-current={session.step === step ? 'page' : undefined}
        onClick={() => {
          if (step === 'guide' && !session.compId) {
            const fallbackId = filtered[0]?.comp.id
              || banPreviewPool[0]?.comp.id
              || (planPool === 's0' ? s0Pool[0]?.comp.id : undefined);
            if (fallbackId) {
              dispatch({ type: 'choose', id: fallbackId });
              return;
            }
          }
          dispatch({ type: 'step', step });
        }}
      >
        <Icon size={19} /><span>{title}</span>
      </button>
    ))}</nav>
      </>
    )}
    <dialog className="m-correction-dialog" ref={element => { if (!element) return; if (correcting && !element.open) element.showModal(); else if (!correcting && element.open) element.close(); }} onClose={() => setCorrecting(false)} onClick={e => { if (e.target === e.currentTarget) setCorrecting(false); }} aria-label="核对盟约与干员">
      <header><strong>核对盟约与干员 · {banCount} 项受限</strong><button className="m-icon-button" aria-label="关闭校正" onClick={() => setCorrecting(false)}><X size={16} /></button></header>
      <div className="m-correction-content" ref={correctionContentRef}>
        <div className="m-ban-sections">
          <section className="m-card"><h2>核心盟约 <small>10</small></h2>{banButtons(ALL_CORE_COVENANT_NAMES, 'bannedCovenants')}</section>
          <section className="m-card"><h2>附加盟约 <small>16</small></h2>{banButtons(ALL_SUB_COVENANT_NAMES, 'bannedCovenants')}<p className="m-footnote">附加盟约被 Ban 时仍需核对存活干员与转职，推荐会保留可调整的方案。</p></section>
        </div>
        <section className="m-card m-op-picker-card" ref={opPickerSectionRef}>
          <button
            type="button"
            className="m-op-picker-summary"
            aria-expanded={opPickerOpen}
            onClick={() => setOpPickerOpen(v => !v)}
          >
            <strong>禁用干员（全 {VISIBLE_BAN_OPERATORS.length} 名）</strong>
            <span>{session.bans.bannedOperators.length} 项已禁</span>
            <ChevronDown size={16} className={opPickerOpen ? 'is-open' : undefined} />
          </button>
          {opPickerOpen && (
            <>
              <input className="m-input" aria-label="搜索禁用干员" placeholder="搜索干员 / 拼音 / 黑话 / 盟约" value={operatorQuery} onChange={e => setOperatorQuery(e.target.value)} />
              <div className="m-op-ban-tabs" role="tablist" aria-label="禁用干员范围">
                <button type="button" role="tab" aria-selected={opPickerScope === 'banned'} onClick={() => setOpPickerScope('banned')}>
                  已禁 ({session.bans.bannedOperators.length})
                </button>
                <button type="button" role="tab" aria-selected={opPickerScope === 'secondary'} onClick={() => setOpPickerScope('secondary')}>
                  纯附加 ({pureSecondaryOpCount})
                </button>
                <button type="button" role="tab" aria-selected={opPickerScope === 'all'} onClick={() => setOpPickerScope('all')}>
                  全部 ({VISIBLE_BAN_OPERATORS.length})
                </button>
              </div>
              <div
                className="m-op-picker-grid"
                onScroll={e => {
                  if (visiblePickerOperators.length >= filteredPickerOperators.length) return;
                  const el = e.currentTarget;
                  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
                    setOpPickerLimit(n => Math.min(filteredPickerOperators.length, n + 36));
                  }
                }}
              >
                {visiblePickerOperators.length > 0 ? (
                  <>
                    {visiblePickerOperators.map(op => {
                      const isBanned = bannedOpNormSet.has(normalizeBanOperatorName(op.name));
                      return (
                        <button
                          key={op.charId || op.name}
                          type="button"
                          aria-pressed={isBanned}
                          className={`m-op-picker-btn${isBanned ? ' is-banned' : ''}`}
                          onClick={() => dispatch({ type: 'ban', group: 'bannedOperators', name: op.name })}
                        >
                          <OperatorAvatar name={op.name} size="sm" showName={false} showTier={false} />
                          <span className="m-op-picker-meta">
                            <strong>{op.name}</strong>
                            <small>{op.tier > 0 ? `${op.tier}阶 · ` : ''}{op.bonds.slice(0, 2).join('/') || '外援'}</small>
                          </span>
                          <span className="m-ban-mark">{isBanned ? '已禁' : '可用'}</span>
                        </button>
                      );
                    })}
                    {visiblePickerOperators.length < filteredPickerOperators.length && (
                      <div className="m-op-picker-more">
                        <button
                          type="button"
                          className="m-secondary"
                          onClick={() => setOpPickerLimit(n => Math.min(filteredPickerOperators.length, n + 36))}
                        >
                          加载更多（{visiblePickerOperators.length}/{filteredPickerOperators.length}）
                        </button>
                        <button
                          type="button"
                          className="m-secondary"
                          onClick={() => setOpPickerLimit(filteredPickerOperators.length)}
                        >
                          展开全部
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="m-muted m-op-picker-empty">
                    {opPickerScope === 'banned' ? '当前尚未禁用任何干员，可切到「纯附加」或「全部」勾选。' : '未找到匹配的干员。'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
        {banCount > 0 && <button className="m-text-button" onClick={() => { window.PRTSScan?.reset(); dispatch({ type: 'clearBans' }); }}>清空 Ban 选择</button>}
      </div>
    </dialog>
    {help && <div className="m-modal-backdrop" onClick={() => setHelp(false)}><section className="m-confirm" role="dialog" aria-modal="true" aria-label="使用帮助" onClick={e => e.stopPropagation()}><button className="m-icon-button m-close" aria-label="关闭帮助" onClick={() => setHelp(false)}><X size={18} /></button><h2>识别 → 选方案 → 跟进</h2><p><b>本机实时抓包（免 Root）</b>：开启后仅旁路解析明日方舟对局 TCP 帧，自动同步本局 Ban、回合、<b>下回合出怪种类</b>与<b>实时漏怪/协防兜底数</b>（与系统梯子/加速器互斥，建议进局前开启，不点开启则保持纯离线模式）。</p><p><b>悬浮入口与自动同步</b>：进游默认显示顶栏与左侧 4 席伴生条，点顶栏「收球」缩为迷你悬浮球；单击悬浮球展开顶栏，点顶栏展开侧边抽屉，切回桌面自动收球；开启本机抓包后自动同步禁选、回合、左框与商店描框。</p><p><b>核心打卡与分享码</b>：点击干员角标打卡（<b>✓ 已到手 / ★ 已精锐</b>）同步缺卡清单；支持一键导入 <b>PRTS#</b> 超短分享码直达跟打；常用阵容可点星标收藏置顶。</p></section></div>}
    {sysMenuOpen && (
      <div className="m-modal-backdrop" onClick={() => setSysMenuOpen(false)}>
        <section className="m-sysmenu-card" role="dialog" aria-modal="true" aria-label="系统与账号菜单" onClick={e => e.stopPropagation()}>
          <div className="m-sysmenu-head">
            <h2>终端菜单</h2>
            <button type="button" className="m-icon-button" aria-label="关闭菜单" onClick={() => setSysMenuOpen(false)}><X size={16} /></button>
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
            {overlay && hasNativeHudV2 && (
              <div className="m-sysmenu-theme-row">
                <span className="m-sysmenu-row-label"><SlidersHorizontal size={13} /><span>悬浮伴生条与丝带</span></span>
                <div className="m-ov-sysmenu-hud-grid">
                  <div className="m-ov-comp-ctrl-group">
                    <span>停靠</span>
                    {HUD_DOCK_ORDER.map(d => (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={hudPrefs.dock === d}
                        onClick={() => {
                          getOverlayBridge()?.setRibbonDock?.(d);
                          setHudPrefs(prev => ({ ...prev, dock: d }));
                        }}
                      >
                        {HUD_DOCK_LABELS[d]}
                      </button>
                    ))}
                  </div>
                  <div className="m-ov-comp-ctrl-group">
                    <span>伴生风</span>
                    <button type="button" aria-pressed={hudPrefs.leftStyle === 'minimal'} onClick={() => handleSelectLeftStyle('minimal')}>
                      极简半透
                    </button>
                    <button type="button" aria-pressed={hudPrefs.leftStyle === 'frosted'} onClick={() => handleSelectLeftStyle('frosted')}>
                      磨砂卡片
                    </button>
                  </div>
                  <div className="m-ov-comp-ctrl-group">
                    <span>屏距微调</span>
                    <button
                      type="button"
                      aria-pressed={hudPrefs.cutoutMarginPct < 0}
                      title="自动适配挖孔/超宽屏"
                      onClick={() => handleSetCutoutMarginPct(-1)}
                    >
                      自动
                    </button>
                    <button
                      type="button"
                      aria-pressed={hudPrefs.cutoutMarginPct === 0}
                      title="去掉游戏占位栏/全面屏延伸到挖孔区时点此归零，同时校准左框与商店描框"
                      onClick={() => handleSetCutoutMarginPct(0)}
                    >
                      0%无占位
                    </button>
                    <button
                      type="button"
                      aria-label="减小屏距"
                      disabled={hudPrefs.cutoutMarginPct === 0}
                      onClick={() => handleSetCutoutMarginPct(hudPrefs.cutoutMarginPct < 0 ? 0 : Math.max(0, hudPrefs.cutoutMarginPct - 1))}
                    >
                      -
                    </button>
                    <span className="m-ov-cutout-val">
                      {hudPrefs.cutoutMarginPct < 0 ? '自动' : `${hudPrefs.cutoutMarginPct}%`}
                    </span>
                    <button
                      type="button"
                      aria-label="增大屏距"
                      disabled={hudPrefs.cutoutMarginPct >= 12}
                      onClick={() => handleSetCutoutMarginPct(hudPrefs.cutoutMarginPct < 0 ? 1 : Math.min(12, hudPrefs.cutoutMarginPct + 1))}
                    >
                      +
                    </button>
                  </div>
                  <div className="m-ov-comp-ctrl-group">
                    <span>折叠形态</span>
                    <button type="button" aria-pressed={!hudPrefs.legacyBall} onClick={() => { if (hudPrefs.legacyBall) handleToggleLegacyBall(); }}>
                      顶栏丝带
                    </button>
                    <button type="button" aria-pressed={hudPrefs.legacyBall} onClick={() => { if (!hudPrefs.legacyBall) handleToggleLegacyBall(); }}>
                      缩为悬浮球
                    </button>
                  </div>
                </div>
              </div>
            )}
            <TelemetryPrivacyToggle variant="mobile" />
            <div className="m-sysmenu-list">
              <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setTicketModalOpen(true); }}>
                <MessageSquarePlus size={14} />
                <span className="m-sysmenu-item-text">工单与意见反馈</span>
                {adminOpenTickets > 0 ? <span className="m-sysmenu-badge is-alert">{adminOpenTickets} 待处理</span> : <span className="m-sysmenu-badge">截图 / 视频</span>}
              </button>
              {(lanSync.supported || lanHost.supported) && (
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setLanModal(true); }}>
                  <Wifi size={14} />
                  <span className="m-sysmenu-item-text">无线 / USB 副屏与投屏</span>
                  <span className="m-sysmenu-badge">{lanSync.lan?.status === 'connected' ? '已连接' : lanHost.hostState?.enabled ? `广播中(${lanHost.hostState.peerCount})` : '配对'}</span>
                </button>
              )}
              {window.PRTSUpdate && (
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setHotUpdateOpenSignal(n => n + 1); }}>
                  <Download size={14} />
                  <span className="m-sysmenu-item-text">版本与热更新</span>
                  <span className={`m-sysmenu-badge${hotUpdateSummary?.hasUpdate ? ' is-alert' : ''}`}>{hotUpdateSummary?.label || '检查更新'}</span>
                </button>
              )}
              <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setHelp(true); }}>
                <CircleHelp size={14} />
                <span className="m-sysmenu-item-text">使用帮助</span>
              </button>
              {overlay && window.PRTSScan?.isProjectionReady?.() && (
                <button
                  type="button"
                  className="m-sysmenu-item"
                  onClick={() => {
                    setSysMenuOpen(false);
                    getOverlayBridge()?.stopScreenShare?.();
                  }}
                >
                  <X size={14} />
                  <span className="m-sysmenu-item-text">关闭屏幕共享待机</span>
                  <span className="m-sysmenu-badge">省电</span>
                </button>
              )}
              {overlay && getOverlayBridge()?.stopOverlay && (
                <button
                  type="button"
                  className="m-sysmenu-item is-danger"
                  onClick={() => {
                    setSysMenuOpen(false);
                    getOverlayBridge()?.stopOverlay?.();
                  }}
                >
                  <X size={14} />
                  <span className="m-sysmenu-item-text">关闭悬浮助手</span>
                  <span className="m-sysmenu-badge">退出</span>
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
                <strong>{plazaSession ? plazaSession.user.nickname : '登录 / 注册社区账号'}</strong>
                <small>{plazaSession ? plazaSession.user.email : '登录后可提交反馈工单、发表阵容评论'}</small>
              </span>
            </button>
          </div>
        </section>
      </div>
    )}
    {shareModalOpen && (
      <div className="m-modal-backdrop" onClick={() => setShareModalOpen(false)}>
        <section className="m-sysmenu-card" role="dialog" aria-modal="true" aria-label="导入阵容分享码" onClick={e => e.stopPropagation()}>
          <div className="m-sysmenu-head">
            <h2>导入阵容分享码</h2>
            <button type="button" className="m-icon-button" aria-label="关闭" onClick={() => setShareModalOpen(false)}><X size={16} /></button>
          </div>
          <p className="m-muted" style={{ margin: 0, fontSize: 12 }}>支持粘贴 13 字超短码（PRTS#XXXXXXXX）或离线长码（PRTS1-），导入后立即跟打。</p>
          <textarea
            className="m-share-textarea"
            placeholder="粘贴分享码，例如 PRTS#PHX8JRLZ"
            value={shareInput}
            onChange={e => setShareInput(e.target.value)}
          />
          {shareError && <p role="alert" style={{ color: '#fca5a5', fontSize: 12, margin: 0 }}>{shareError}</p>}
          <div className="m-two-buttons" style={{ margin: 0 }}>
            <button type="button" className="m-secondary" onClick={() => setShareModalOpen(false)}>取消</button>
            <button type="button" className="m-primary" disabled={shareBusy || !shareInput.trim()} onClick={() => void handleImportShareCode()}>
              {shareBusy ? '解析中…' : '导入并跟打'}
            </button>
          </div>
        </section>
      </div>
    )}
    {lanModal && (
      <div className="m-modal-backdrop" onClick={() => setLanModal(false)}>
        <section className="m-confirm m-lan-modal" role="dialog" aria-modal="true" aria-label="无线副屏配对" onClick={e => e.stopPropagation()}>
          <div className="m-lan-modal-head">
            <h2>无线 / USB 副屏与平板投屏</h2>
            <button type="button" className="m-icon-button m-close" aria-label="关闭无线副屏设置" onClick={() => setLanModal(false)}><X size={18} /></button>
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
          />
        </section>
      </div>
    )}
    {image && <section className="m-image-modal" role="dialog" aria-modal="true" aria-label={image.title}><header><button className="m-icon-button" aria-label="关闭原图" onClick={() => setImage(null)}><X /></button><strong>{image.title}</strong><button className="m-secondary" onClick={() => setZoom(zoom >= 250 ? 100 : zoom + 50)}>{zoom}%</button></header><div className="m-image-scroll"><img src={image.url} alt={image.title} style={{ width: `${zoom}%`, maxWidth: 'none' }} /></div><p>拖动查看长图 · 点击比例放大 · 支持双指缩放</p></section>}
    <PlazaAuthModal
      open={authModalState.open}
      session={plazaSession}
      hint={authModalState.hint}
      onSessionChange={next => {
        setPlazaSession(next);
        void refreshPlaza(true, next?.token ?? null);
      }}
      onClose={() => setAuthModalState({ open: false })}
    />
    <FeedbackTicketModal
      open={ticketModalOpen}
      session={plazaSession}
      activeTheme={themeId}
      onClose={() => setTicketModalOpen(false)}
      onRequireAuth={hint => setAuthModalState({ open: true, hint })}
      onOpenImage={openImage}
      onAdminOpenCountChange={setAdminOpenTickets}
    />
    <MobileShopTargetSheet
      open={shopTargetSheetOpen}
      onClose={() => setShopTargetSheetOpen(false)}
      productMode="full"
      overlay={overlay}
      enabled={hudPrefs.shopHighlight}
      onToggleEnabled={handleSetShopHighlightEnabled}
      comp={comp}
      round={round}
      liveShopLevel={liveShopLevel}
      bannedCovenants={session.bans.bannedCovenants}
      bannedOperators={session.bans.bannedOperators}
      cutoutMarginPct={hudPrefs.cutoutMarginPct}
      onSetCutoutMarginPct={hasNativeOverlayBridge ? handleSetCutoutMarginPct : undefined}
      calibration={hudPrefs.calibration}
      diagnostics={hudPrefs.diagnostics}
      onUpdateCalibration={hasNativeOverlayBridge && typeof overlayBridge?.setOverlayCalibration === 'function' ? handleUpdateOverlayCalibration : undefined}
      onTriggerCalibrationPreview={overlay && typeof overlayBridge?.triggerCalibrationPreview === 'function' ? handleTriggerCalibrationPreview : undefined}
    />
  </div>;
}
