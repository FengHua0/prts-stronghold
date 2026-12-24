// 青逝痕 Tenkinoko 制作
import { startTransition, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Ban,
  BarChart3,
  BookOpen,
  BookOpenText,
  Check,
  ChevronDown,
  Compass,
  Crown,
  Download,
  ExternalLink,
  Eye,
  Gift,
  MessageSquare,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Skull,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Upload,
  User,
  Users,
  WifiOff,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  ALL_CORE_COVENANT_NAMES,
  ALL_SUB_COVENANT_NAMES,
  META_COMPS,
  TRANSFER_ITEM_RECIPES,
  type MetaCompGuide,
  type OperatorPlacement,
} from '../data/strongholdData';
import type { SeasonCatalog } from '../data/seasonCatalog';
import {
  CURRENT_SEASON_ID,
  CURRENT_SEQUENCE_ID,
  HOME_CATALOG_SUMMARY,
  PACT_BOSS_COUNT,
  SEQUENCE_OPTIONS,
  isShareCodeInputLite,
  resolveCompSequence,
  type CompSequenceId,
} from '../data/seasonMeta';
import {
  classifyBannedOperators,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
  type BanPickState,
} from '../utils/tacticalLogic';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import {
  filterAndSortEvaluations,
  loadFavoriteCompIds,
  resolveCompSourceKind,
  saveFavoriteCompIds,
  toggleCompSourceFilter,
  type CompSortMode,
  type CompSourceFilterState,
  type CompSourceTag,
} from '../desktop/compFavorites';
import type { WorkshopFormation, WorkshopLineup } from '../desktop/lineupWorkshopModel';
import { migrateInlineLineupImages, migrateSingleLineup } from '../desktop/lineupImageStore';
import {
  deleteSavedWorkshopLineup,
  importSavedWorkshopLineup,
  loadSavedWorkshopLineups,
  parseImportedWorkshopLineupJson,
  upsertSavedWorkshopLineup,
} from '../desktop/lineupWorkshopStorage';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { summarizeBlockedReasons } from '../components/guidePresentation';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { EquipIcon } from '../desktop/EquipIcon';
import type { PactReferenceTab } from '../components/PactEncyclopediaHub';
import {
  fetchMe,
  fetchPlazaCompDetail,
  loadStoredPlazaSession,
  PlazaApiError,
  saveStoredPlazaSession,
  votePlazaComp,
  type PlazaCompRecord,
  type PlazaSession,
} from '../shared/plazaApi';
import type { PlazaCacheState } from '../shared/plazaSyncStore';
import {
  applyOptimisticFavoriteCache,
  reconcileSyncedCacheWithFavoriteGuards,
  restoreFavoriteCacheSnapshot,
  setLocalFavoriteInList,
  type FavoriteMutationGuard,
} from './plazaFavoriteSync';
import {
  LiveTelemetryHudPreview,
  PlazaDownloadSection,
  PlazaFeaturesShowcase,
  PlazaProductMatrix,
  PlazaStatsRibbon,
  PlazaVisualWorld,
} from './plazaHomeSections';
import { signalPlazaAppReady } from './PlazaBootOverlay';
import { PlazaSponsorMarquee } from './PlazaSponsorMarquee';
import { WebCompCard } from './WebCompCard';
import {
  TERMINAL_THEMES,
  getTerminalThemeMeta,
  isTerminalThemeId,
  normalizeTerminalTheme,
  type TerminalThemeId,
} from '../shared/terminalThemes';
import {
  applyFontScale,
  applyFontScaleKeyboardEvent,
  FONT_SCALES,
  getFontScaleMeta,
  readFontScale,
  subscribeFontScale,
  type FontScaleId,
} from '../shared/fontScale';
import {
  PlazaAnnouncementBar,
  PlazaAnnouncementDialog,
  readAnnouncementDismissed,
  writeAnnouncementDismissed,
} from './PlazaAnnouncement';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { useActivityCenter } from '../shared/activityApi';
import { lazyWithRetry, PlazaChunkBoundary } from './lazyWithRetry';
import { parsePlazaRoute, type PlazaRoute } from './plazaRoute';
import { parsePlazaFilterQuery, type MetaPlazaJumpTarget } from './metaApi';
import closureChibiUrl from './assets/closure-chibi.webp';

const loadPactEncyclopediaHub = () =>
  import('../components/PactEncyclopediaHub').then(m => ({ default: m.PactEncyclopediaHub }));
const loadPlazaBoardView = () =>
  import('./PlazaBoardView').then(m => ({ default: m.PlazaBoardView }));
const loadPlazaMetaView = () =>
  import('./PlazaMetaView').then(m => ({ default: m.PlazaMetaView }));
const loadSeasonCatalogModule = () => import('../data/seasonCatalog');
const loadWorkshopModelModule = () => import('../desktop/lineupWorkshopModel');
const loadPlazaSyncStoreModule = () => import('../shared/plazaSyncStore');
const loadLineupShareCodeModule = () => import('../shared/lineupShareCode');

const EMPTY_PLAZA_CACHE: PlazaCacheState = {
  lastSyncAt: '',
  itemsById: {},
  likedIds: [],
  favoritedIds: [],
};

type VotePlazaCompWithActive = (
  token: string,
  compId: string,
  kind: 'upvote' | 'favorite' | 'report',
  desiredActive?: boolean,
) => ReturnType<typeof votePlazaComp>;
const callVotePlazaComp = votePlazaComp as VotePlazaCompWithActive;

const HOME_FALLBACK_CATALOG = {
  seasonId: HOME_CATALOG_SUMMARY.seasonId,
  seasonLabel: HOME_CATALOG_SUMMARY.seasonLabel,
  coreCovenants: ALL_CORE_COVENANT_NAMES,
  subCovenants: ALL_SUB_COVENANT_NAMES,
  bondIdToCovenant: {},
  charIdToOperator: {},
  covenantThresholds: {},
  operators: [],
  operatorByName: new Map(),
  equips: HOME_CATALOG_SUMMARY.previewEquips,
  strategists: HOME_CATALOG_SUMMARY.previewStrategists,
  maps: HOME_CATALOG_SUMMARY.previewMaps,
} as unknown as SeasonCatalog;

const WebLineupEditor = lazyWithRetry(() =>
  import('./WebLineupEditor').then(m => ({ default: m.WebLineupEditor })),
);
const PactEncyclopediaHub = lazyWithRetry(loadPactEncyclopediaHub);
const PlazaBoardView = lazyWithRetry(loadPlazaBoardView);
const PlazaMetaView = lazyWithRetry(loadPlazaMetaView);
const PlazaDocsView = lazyWithRetry(() => import('./docs/PlazaDocsView'));
const WebCompDetailView = lazyWithRetry(() =>
  import('./WebCompDetailView').then(m => ({ default: m.WebCompDetailView })),
);
const ClientDownloadDialog = lazyWithRetry(() =>
  import('./ClientDownloadDialog').then(m => ({ default: m.ClientDownloadDialog })),
);
const ActivityCenterModal = lazyWithRetry(() => import('../components/ActivityCenterModal'));
const PlazaAuthModal = lazyWithRetry(() =>
  import('../components/PlazaAuthModal').then(m => ({ default: m.PlazaAuthModal })),
);
const ImageLightboxModal = lazyWithRetry(() =>
  import('../components/ImageLightboxModal').then(m => ({ default: m.ImageLightboxModal })),
);

const MOTION_STORAGE_KEY = 'prts-plaza-motion';
const THEME_STORAGE_KEY = 'prts-plaza-theme-v2';
const AFDIAN_URL = 'https://afdian.com/a/PRTS325';

function readInitialMotionEnabled(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.motion) {
    return document.documentElement.dataset.motion !== 'off';
  }
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(MOTION_STORAGE_KEY) : null;
    if (saved === 'off') return false;
    if (saved === 'on') return true;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return true;
}

function readInitialTheme(): TerminalThemeId {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme) {
    return normalizeTerminalTheme(document.documentElement.dataset.theme);
  }
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (isTerminalThemeId(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return 'closure';
}

function useIsDesktopViewport(breakpoint = 960): boolean {
  const [wide, setWide] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= breakpoint));
  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= breakpoint);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [breakpoint]);
  return wide;
}

const SORT_OPTIONS: readonly { id: CompSortMode; label: string }[] = [
  { id: 'likes', label: '点赞最多' },
  { id: 'fit', label: '适配优先' },
  { id: 'comments', label: '评论最多' },
  { id: 'date', label: '最新发布' },
];

const INITIAL_PLAZA_SOURCE_FILTER: CompSourceFilterState = { all: false, tags: ['online'] };
const LOCAL_SOURCE_FILTER: CompSourceFilterState = { all: false, tags: ['local'] };
const SOURCE_FILTER_ITEMS: readonly { id: CompSourceTag; label: string }[] = [
  { id: 'local', label: '本地与内置' },
  { id: 'online', label: '线上共创' },
  { id: 'favorite', label: '☆ 收藏' },
];

const ALL_26_COVENANTS = [...ALL_CORE_COVENANT_NAMES, ...ALL_SUB_COVENANT_NAMES];
const PLAZA_BATCH_SIZE = 24;
const WEB_THEME_SUBTITLE_COPY: Partial<Record<TerminalThemeId, string>> = {
  ursus: '卫戍模拟中的乌萨斯工人团体，全员都是大嗓门。',
  closure: '管理卫戍协议模拟系统的罗德岛大开发者。',
};

function stripMarkdownBold(text: string): string {
  if (!text || !text.includes('**')) return text;
  return text.replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/\*\*/g, '');
}

function cleanCompCardText(comp: MetaCompGuide): MetaCompGuide {
  const titleClean = stripMarkdownBold(comp.title);
  const subtitleClean = stripMarkdownBold(comp.subtitle);
  const highlightClean = stripMarkdownBold(comp.coreHighlight);
  const stratTipClean = stripMarkdownBold(comp.strategistTip);
  const tipsDirty = comp.equipmentTips.some(t => t.includes('**'));
  const phasesDirty = comp.phases.some(p => p.keyActions.some(a => a.includes('**')));
  const paceDirty = comp.roundPace.some(r => r.action.includes('**'));
  if (
    titleClean === comp.title
    && subtitleClean === comp.subtitle
    && highlightClean === comp.coreHighlight
    && stratTipClean === comp.strategistTip
    && !tipsDirty
    && !phasesDirty
    && !paceDirty
  ) {
    return comp;
  }
  return {
    ...comp,
    title: titleClean,
    subtitle: subtitleClean,
    coreHighlight: highlightClean,
    strategistTip: stratTipClean,
    equipmentTips: tipsDirty ? comp.equipmentTips.map(stripMarkdownBold) : comp.equipmentTips,
    phases: phasesDirty
      ? comp.phases.map(p => (
        p.keyActions.some(a => a.includes('**'))
          ? { ...p, keyActions: p.keyActions.map(stripMarkdownBold) }
          : p
      ))
      : comp.phases,
    roundPace: paceDirty
      ? comp.roundPace.map(r => (r.action.includes('**') ? { ...r, action: stripMarkdownBold(r.action) } : r))
      : comp.roundPace,
  };
}

async function copyShareTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea + execCommand('copy')
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const host = (document.activeElement?.closest('dialog[open]') as HTMLElement | null) ?? document.body;
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  host.appendChild(ta);
  let copied = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    ta.remove();
    try {
      prevActive?.focus({ preventScroll: true });
    } catch {
      // ignore focus restore errors
    }
  }
  return copied;
}

export function PlazaApp() {
  const isDesktopViewport = useIsDesktopViewport(960);
  const [motionEnabled, setMotionEnabled] = useState<boolean>(readInitialMotionEnabled);
  const [theme, setTheme] = useState<TerminalThemeId>(readInitialTheme);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themePickerRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const [navFade, setNavFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const next = applyFontScaleKeyboardEvent(e, { releaseAtBoundary: true });
      if (next) setFontScale(next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  const [route, setRoute] = useState<PlazaRoute>(() =>
    parsePlazaRoute(window.location),
  );
  const [visitedViews, setVisitedViews] = useState<ReadonlySet<PlazaRoute['view']>>(
    () => new Set([route.view]),
  );
  const isViewMounted = (view: PlazaRoute['view']) => route.view === view || visitedViews.has(view);
  const [wikiTab, setWikiTab] = useState<PactReferenceTab>(() =>
    route.view === 'wiki' ? route.tab : 'operators',
  );
  const transitionRuleRef = useRef<HTMLDivElement>(null);
  const [showBackTop, setShowBackTop] = useState(false);
  const progressRef = useRef<HTMLDivElement>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const pendingScrollTargetRef = useRef<string | null>(null);
  const routeRef = useRef(route);
  routeRef.current = route;
  const plazaScrollYRef = useRef(0);
  const restorePlazaScrollRef = useRef(false);

  useEffect(() => {
    setVisitedViews(prev => (prev.has(route.view) ? prev : new Set([...prev, route.view])));
    if (route.view === 'wiki') {
      setWikiTab(route.tab);
    }
  }, [route]);

  const syncNavFade = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const overflow = el.scrollWidth - el.clientWidth > 2;
    const left = overflow && el.scrollLeft > 2;
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setNavFade(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    syncNavFade();
    const onScroll = () => syncNavFade();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onScroll);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      ro?.disconnect();
    };
  }, [syncNavFade, fontScale]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const rafId = window.requestAnimationFrame(() => {
      if (nav.scrollWidth > nav.clientWidth + 2) {
        const activeBtn = nav.querySelector<HTMLElement>('button[aria-current="page"]');
        activeBtn?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: motionEnabled ? 'smooth' : 'auto' });
      }
      syncNavFade();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [route.view, fontScale, motionEnabled, syncNavFade]);

  const [seasonCatalog, setSeasonCatalog] = useState<SeasonCatalog | null>(null);
  const [workshopModelMod, setWorkshopModelMod] = useState<typeof import('../desktop/lineupWorkshopModel') | null>(null);
  const [plazaSyncMod, setPlazaSyncMod] = useState<typeof import('../shared/plazaSyncStore') | null>(null);
  const plazaSyncModRef = useRef<typeof import('../shared/plazaSyncStore') | null>(null);
  plazaSyncModRef.current = plazaSyncMod;
  const catalogBootPromiseRef = useRef<Promise<{
    catalog: SeasonCatalog;
    workshopModel: typeof import('../desktop/lineupWorkshopModel');
  }> | null>(null);
  const catalogUnsubRef = useRef<(() => void) | null>(null);

  const ensureCatalogAndWorkshop = useCallback(() => {
    if (!catalogBootPromiseRef.current) {
      catalogBootPromiseRef.current = Promise.all([loadSeasonCatalogModule(), loadWorkshopModelModule()])
        .then(([catalogMod, wmMod]) => {
          const current = catalogMod.getActiveSeasonCatalog();
          setSeasonCatalog(current);
          setWorkshopModelMod(() => wmMod);
          if (!catalogUnsubRef.current) {
            catalogUnsubRef.current = catalogMod.subscribeSeasonCatalog(() => {
              setSeasonCatalog(catalogMod.getActiveSeasonCatalog());
            });
          }
          return { catalog: current, workshopModel: wmMod };
        })
        .catch(err => {
          catalogBootPromiseRef.current = null;
          throw err;
        });
    }
    return catalogBootPromiseRef.current;
  }, []);

  useEffect(() => {
    signalPlazaAppReady();
  }, []);

  useEffect(() => () => {
    catalogUnsubRef.current?.();
    catalogUnsubRef.current = null;
  }, []);

  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const plazaAccountSeq = useRef(0);
  const [authModal, setAuthModal] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [noticeDismissed, setNoticeDismissed] = useState<boolean>(readAnnouncementDismissed);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [plazaCache, setPlazaCache] = useState<PlazaCacheState>(EMPTY_PLAZA_CACHE);
  const plazaCacheRef = useRef<PlazaCacheState>(plazaCache);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncAlertDismissed, setSyncAlertDismissed] = useState(false);
  const [savedLocalLineups, setSavedLocalLineups] = useState<WorkshopLineup[]>(() => loadSavedWorkshopLineups());
  useEffect(() => {
    void migrateInlineLineupImages().then(changed => {
      if (changed) setSavedLocalLineups(loadSavedWorkshopLineups());
    });
  }, []);
  const [localFavorites, setLocalFavorites] = useState<string[]>(() => loadFavoriteCompIds());
  const localFavoritesRef = useRef<string[]>(localFavorites);
  const favoriteSeqRef = useRef(0);
  const favoriteGuardRef = useRef<Map<string, FavoriteMutationGuard>>(new Map());
  const favoriteChainRef = useRef<Map<string, Promise<void>>>(new Map());

  useEffect(() => {
    plazaCacheRef.current = plazaCache;
  }, [plazaCache]);

  useEffect(() => {
    localFavoritesRef.current = localFavorites;
  }, [localFavorites]);

  // Home Hero & Pulse State
  const [siteVisits, setSiteVisits] = useState<number>();
  const [heroConsoleTab, setHeroConsoleTab] = useState<'ban' | 'telemetry'>('ban');
  const [heroSequenceManual, setHeroSequenceManual] = useState<CompSequenceId | null>(null);
  const [pulseStart, setPulseStart] = useState(0);

  // Ban & Plaza Filter state
  const [banState, setBanState] = useState<BanPickState>({ bannedCovenants: [], bannedOperators: [], confirmed: false });
  const [banPanelOpen, setBanPanelOpen] = useState(false);
  const [opBanFoldOpen, setOpBanFoldOpen] = useState(false);
  const [opBanModalOpen, setOpBanModalOpen] = useState(false);
  const [opBanQuery, setOpBanQuery] = useState('');
  const [opBanScope, setOpBanScope] = useState<'banned' | 'secondary' | 'all'>('all');
  const [opBanTier, setOpBanTier] = useState<number>(0);
  const [homeShowSubBans, setHomeShowSubBans] = useState(false);
  const [homeSpotlightTab, setHomeSpotlightTab] = useState<'hot' | 'easy' | 'mid' | 'hard' | 'community'>('hot');
  const [sequence, setSequence] = useState<CompSequenceId>(CURRENT_SEQUENCE_ID);
  const [sourceFilter, setSourceFilter] = useState<CompSourceFilterState>(INITIAL_PLAZA_SOURCE_FILTER);
  const [coreCovFilter, setCoreCovFilter] = useState<string>(() =>
    route.view === 'plaza' ? parsePlazaFilterQuery(window.location.search).covenant : '',
  );
  const [difficulty, setDifficulty] = useState('全部');
  const [sortMode, setSortMode] = useState<CompSortMode>('likes');
  const [searchQuery, setSearchQuery] = useState(() =>
    route.view === 'plaza' ? parsePlazaFilterQuery(window.location.search).query : '',
  );
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [visibleCompCount, setVisibleCompCount] = useState(PLAZA_BATCH_SIZE);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  // Detail & Wiki state
  const [currentRound, setCurrentRound] = useState(1);
  const [wikiMapId, setWikiMapId] = useState<string>('bf-01');
  const [wikiStageMode, setWikiStageMode] = useState<'道中' | 'Boss战'>('道中');
  const [wikiPlacement, setWikiPlacement] = useState<OperatorPlacement | null>(null);

  // Modals
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [shareText, setShareText] = useState('');
  const [shareError, setShareError] = useState('');
  const [shareDuplicateId, setShareDuplicateId] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareExportModal, setShareExportModal] = useState<{
    code: string;
    mode: 'short' | 'offline';
    message: string;
  } | null>(null);
  const [shareExportHint, setShareExportHint] = useState('');
  const shareExportTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [toast, setToast] = useState('');
  const [workshopEditReq, setWorkshopEditReq] = useState<{
    lineupId?: string;
    useDefaultTemplate?: boolean;
    nonce: number;
  } | null>(null);
  const [directLoadedComp, setDirectLoadedComp] = useState<PlazaCompRecord | null>(null);

  const heroBgUrl = seasonCatalog?.maps.find(m => m.imageUrl)?.imageUrl ?? HOME_CATALOG_SUMMARY.heroBgUrl;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.motion = motionEnabled ? 'on' : 'off';
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, motionEnabled ? 'on' : 'off');
    } catch {
      // ignore storage errors
    }
  }, [motionEnabled]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', getTerminalThemeMeta(theme).metaThemeColor);
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEscapeLayer(themeMenuOpen, ESCAPE_PRIORITY.POPOVER, () => setThemeMenuOpen(false));

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (themePickerRef.current && !themePickerRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [themeMenuOpen]);

  const toggleMotion = useCallback(() => {
    setMotionEnabled(prev => {
      const next = !prev;
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.motion = next ? 'on' : 'off';
      }
      return next;
    });
  }, []);

  // Top 2px reading progress bar + back-to-top visibility
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId: number | null = null;

    const updateProgress = () => {
      rafId = null;
      const doc = document.documentElement;
      const scrollable = doc.scrollHeight - window.innerHeight;
      const ratio = scrollable <= 0 ? 0 : Math.min(1, Math.max(0, window.scrollY / scrollable));
      if (progressRef.current) {
        progressRef.current.style.transform = `scaleX(${ratio})`;
      }
      if (routeRef.current.view === 'plaza' && !restorePlazaScrollRef.current) {
        plazaScrollYRef.current = window.scrollY;
      }
      setShowBackTop(window.scrollY > 360);
    };

    updateProgress();

    const onScrollOrResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateProgress);
    };

    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [route.view]);

  // Scroll reveal for .wp-reveal elements (with immediate viewport check + scroll fallback so
  // keep-alive mounts or fast scrolling can never leave sections stuck at opacity: 0)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('.wp-reveal')).filter(
      node => !node.closest('[hidden]'),
    );
    if (!nodes.length) return;

    if (!motionEnabled || typeof IntersectionObserver === 'undefined') {
      for (const node of nodes) node.classList.add('is-visible');
      return;
    }

    const revealInViewport = (): boolean => {
      const thresholdY = window.innerHeight + 140;
      let pending = 0;
      for (const node of nodes) {
        if (node.classList.contains('is-visible')) continue;
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.top <= thresholdY) {
          node.classList.add('is-visible');
          observer.unobserve(node);
        } else {
          pending += 1;
        }
      }
      return pending === 0;
    };

    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.boundingClientRect.top <= window.innerHeight + 140) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0, rootMargin: '120px 0px 140px 0px' },
    );

    for (const node of nodes) {
      if (!node.classList.contains('is-visible')) {
        observer.observe(node);
      }
    }

    let rafId: number | null = null;
    const scheduleSweep = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (revealInViewport()) {
          window.removeEventListener('scroll', scheduleSweep);
          window.removeEventListener('resize', scheduleSweep);
        }
      });
    };

    if (!revealInViewport()) {
      scheduleSweep();
      window.addEventListener('scroll', scheduleSweep, { passive: true });
      window.addEventListener('resize', scheduleSweep, { passive: true });
    }

    return () => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleSweep);
      window.removeEventListener('resize', scheduleSweep);
    };
  }, [motionEnabled, route.view, visitedViews]);

  // 26-covenant bottom strip pulse rotation (every 2400ms)
  useEffect(() => {
    if (!motionEnabled || route.view !== 'home') return;
    const timer = window.setInterval(() => {
      setPulseStart(prev => (prev + 4) % ALL_26_COVENANTS.length);
    }, 2400);
    return () => window.clearInterval(timer);
  }, [motionEnabled, route.view]);

  useEffect(() => () => {
    if (transitionTimerRef.current !== null) window.clearTimeout(transitionTimerRef.current);
  }, []);

  // 按需悬停预热图鉴分包，避免首屏加载期与 /v1/comps/sync 及头像抢占弱网带宽
  const prefetchWikiChunk = useCallback(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return;
    void loadPactEncyclopediaHub().catch(() => {});
  }, []);

  const prefetchBoardChunk = useCallback(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return;
    void loadPlazaBoardView().catch(() => {});
  }, []);

  const prefetchMetaChunk = useCallback(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') return;
    void loadPlazaMetaView().catch(() => {});
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2800);
  }, []);

  const selectTheme = useCallback((next: TerminalThemeId) => {
    const normalized = normalizeTerminalTheme(next);
    const meta = getTerminalThemeMeta(normalized);
    setTheme(normalized);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = normalized;
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute('content', meta.metaThemeColor);
      }
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // ignore storage errors
    }
    setThemeMenuOpen(false);
    notify(`已切换至「${meta.fullTitle}」主题`);
  }, [notify]);

  const triggerTransitionRule = useCallback(() => {
    if (!motionEnabled) return;
    transitionRuleRef.current?.classList.add('is-active');
    if (transitionTimerRef.current !== null) window.clearTimeout(transitionTimerRef.current);
    transitionTimerRef.current = window.setTimeout(() => {
      transitionTimerRef.current = null;
      transitionRuleRef.current?.classList.remove('is-active');
    }, 320);
  }, [motionEnabled]);

  const navigate = useCallback((
    nextPath: string,
    options?: { scrollToId?: string; restoreScroll?: boolean; resetScroll?: boolean },
  ) => {
    const prevView = routeRef.current.view;
    if (prevView === 'plaza') {
      plazaScrollYRef.current = window.scrollY;
    }
    window.history.pushState({}, '', nextPath);
    const url = new URL(nextPath, window.location.origin);
    const nextRoute = parsePlazaRoute(url);
    routeRef.current = nextRoute;
    if (nextRoute.view === 'plaza') {
      pendingScrollTargetRef.current = null;
      if (options?.resetScroll || prevView === 'plaza') {
        plazaScrollYRef.current = 0;
        restorePlazaScrollRef.current = false;
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      } else if (options?.restoreScroll || prevView === 'comp') {
        restorePlazaScrollRef.current = true;
      } else {
        restorePlazaScrollRef.current = false;
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
    } else if (options?.scrollToId) {
      pendingScrollTargetRef.current = options.scrollToId;
      restorePlazaScrollRef.current = false;
    } else {
      pendingScrollTargetRef.current = null;
      restorePlazaScrollRef.current = false;
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
    startTransition(() => {
      setRoute(nextRoute);
    });
    triggerTransitionRule();
  }, [triggerTransitionRule]);

  useLayoutEffect(() => {
    if (route.view !== 'plaza' || !restorePlazaScrollRef.current) return;
    const targetY = plazaScrollYRef.current;
    window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
    const rafId = window.requestAnimationFrame(() => {
      if (routeRef.current.view === 'plaza' && Math.abs(window.scrollY - targetY) > 2) {
        window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
      }
      restorePlazaScrollRef.current = false;
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      restorePlazaScrollRef.current = false;
    };
  }, [route.view]);

  useEffect(() => {
    if (!pendingScrollTargetRef.current || route.view !== 'home') return;
    const targetId = pendingScrollTargetRef.current;
    pendingScrollTargetRef.current = null;
    window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: motionEnabled ? 'smooth' : 'auto' });
    });
  }, [motionEnabled, route.view]);

  useEffect(() => {
    const onPop = () => {
      const prevView = routeRef.current.view;
      if (prevView === 'plaza') {
        plazaScrollYRef.current = window.scrollY;
      }
      const nextRoute = parsePlazaRoute(window.location);
      routeRef.current = nextRoute;
      if (nextRoute.view === 'plaza') {
        const parsedQuery = parsePlazaFilterQuery(window.location.search);
        if (parsedQuery.covenant || parsedQuery.query) {
          setCoreCovFilter(parsedQuery.covenant);
          setSearchQuery(parsedQuery.query);
          setDifficulty('全部');
        }
      }
      if (nextRoute.view === 'plaza' && prevView === 'comp') {
        restorePlazaScrollRef.current = true;
      } else if (nextRoute.view !== 'plaza') {
        restorePlazaScrollRef.current = false;
      }
      startTransition(() => {
        setRoute(nextRoute);
      });
      triggerTransitionRule();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [triggerTransitionRule]);

  const applySyncedPlazaCache = useCallback((
    synced: PlazaCacheState,
    syncMod: typeof import('../shared/plazaSyncStore'),
    syncStartedAt: number,
  ) => {
    const { cache, patched } = reconcileSyncedCacheWithFavoriteGuards(
      synced,
      favoriteGuardRef.current,
      syncStartedAt,
    );
    plazaCacheRef.current = cache;
    setPlazaCache(cache);
    if (patched) {
      void syncMod.saveCachedPlazaState(cache);
    }
  }, []);

  const refreshPlaza = useCallback(async (forceFull = false, tokenOverride?: string | null) => {
    const account = plazaAccountSeq.current;
    const token = tokenOverride !== undefined ? tokenOverride : plazaSession?.token;
    setSyncing(true);
    try {
      const syncMod = plazaSyncModRef.current ?? await loadPlazaSyncStoreModule();
      if (account !== plazaAccountSeq.current) return;
      setPlazaSyncMod(prev => prev ?? syncMod);
      const syncStartedAt = Date.now();
      const next = await syncMod.syncPlazaCacheIncremental({ token, forceFull });
      if (account !== plazaAccountSeq.current) return;
      applySyncedPlazaCache(next, syncMod, syncStartedAt);
      setSyncError(null);
      setSyncAlertDismissed(false);
    } catch (err) {
      if (account !== plazaAccountSeq.current) return;
      setSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
      setSyncAlertDismissed(false);
    } finally {
      if (account === plazaAccountSeq.current) setSyncing(false);
    }
  }, [applySyncedPlazaCache, plazaSession?.token]);

  const handlePlazaSessionChange = useCallback((next: PlazaSession | null) => {
    plazaAccountSeq.current++;
    favoriteGuardRef.current.clear();
    favoriteChainRef.current.clear();
    const cache = { ...plazaCacheRef.current, likedIds: [], favoritedIds: [] };
    plazaCacheRef.current = cache;
    setPlazaCache(cache);
    setPlazaSession(next);
    void refreshPlaza(true, next?.token ?? null);
  }, [refreshPlaza]);
  const activityCenter = useActivityCenter(plazaSession, handlePlazaSessionChange);

  useEffect(() => {
    let cancelled = false;
    void loadPlazaSyncStoreModule().then(syncMod => {
      if (cancelled) return;
      setPlazaSyncMod(() => syncMod);
      const cacheLoadStartedAt = Date.now();
      void syncMod.loadCachedPlazaState().then(cached => {
        if (cancelled || plazaAccountSeq.current !== 0) return;
        applySyncedPlazaCache(cached, syncMod, cacheLoadStartedAt);
        void refreshPlaza(false, loadStoredPlazaSession()?.token ?? null);
      });
    }).catch(() => {});
    const stored = loadStoredPlazaSession();
    if (stored?.token) {
      void fetchMe(stored.token).then(user => {
        if (cancelled || loadStoredPlazaSession()?.token !== stored.token) return;
        const next: PlazaSession = { ...stored, user };
        saveStoredPlazaSession(next);
        setPlazaSession(next);
      }).catch(err => {
        if (!cancelled && loadStoredPlazaSession()?.token === stored.token && err instanceof PlazaApiError && err.status === 401) {
          saveStoredPlazaSession(null);
          handlePlazaSessionChange(null);
        }
      });
    }
    return () => { cancelled = true; };
  }, []);

  const hasCommunityCacheItems = useMemo(
    () => Object.values(plazaCache.itemsById).some(item => item.sourceKind !== 'builtin'),
    [plazaCache.itemsById],
  );

  useEffect(() => {
    if (
      route.view === 'plaza'
      || route.view === 'meta'
      || route.view === 'comp'
      || route.view === 'workshop'
      || route.view === 'wiki'
      || opBanModalOpen
      || savedLocalLineups.length > 0
      || directLoadedComp !== null
      || hasCommunityCacheItems
    ) {
      void ensureCatalogAndWorkshop().catch(() => {});
    }
  }, [directLoadedComp, ensureCatalogAndWorkshop, hasCommunityCacheItems, opBanModalOpen, route.view, savedLocalLineups.length]);

  const { plazaGuides, plazaMapPositions, builtinStatsById } = useMemo(() => {
    if (plazaSyncMod && seasonCatalog) {
      return plazaSyncMod.buildPlazaGuidesAndMaps(plazaCache, seasonCatalog);
    }
    const stats: Record<string, { likeCount: number; commentCount: number; favoriteCount: number; updatedAt: string }> = {};
    for (const record of Object.values(plazaCache.itemsById)) {
      if (record.sourceKind === 'builtin') {
        stats[record.id] = {
          likeCount: record.likeCount,
          commentCount: record.commentCount,
          favoriteCount: record.favoriteCount,
          updatedAt: record.updatedAt,
        };
      }
    }
    return {
      plazaGuides: [] as MetaCompGuide[],
      plazaMapPositions: {} as Record<string, Record<string, WorkshopFormation[]>>,
      builtinStatsById: stats,
    };
  }, [plazaCache, plazaSyncMod, seasonCatalog]);
  const localGuides = useMemo(
    () => (workshopModelMod && seasonCatalog
      ? savedLocalLineups.map(l => workshopModelMod.workshopLineupToMetaCompGuide(l, seasonCatalog))
      : []),
    [savedLocalLineups, seasonCatalog, workshopModelMod],
  );
  const enrichedBuiltins = useMemo(
    () => META_COMPS.map(c => {
      const s = builtinStatsById[c.id];
      return s ? { ...c, likeCount: s.likeCount, commentCount: s.commentCount, favoriteCount: s.favoriteCount } : c;
    }),
    [builtinStatsById],
  );

  const allComps = useMemo(() => {
    const base = [...localGuides, ...plazaGuides, ...enrichedBuiltins].map(cleanCompCardText);
    if (directLoadedComp && workshopModelMod && seasonCatalog && !base.some(c => c.id === directLoadedComp.id)) {
      const converted = workshopModelMod.workshopLineupToMetaCompGuide(directLoadedComp.lineup, seasonCatalog);
      return [cleanCompCardText({
        ...converted,
        id: directLoadedComp.id,
        cloudCompId: directLoadedComp.id,
        sourceKind: directLoadedComp.sourceKind,
        authorNickname: directLoadedComp.authorNickname,
        likeCount: directLoadedComp.likeCount,
        commentCount: directLoadedComp.commentCount,
        favoriteCount: directLoadedComp.favoriteCount,
        updatedAt: directLoadedComp.updatedAt,
      }), ...base];
    }
    return base;
  }, [directLoadedComp, enrichedBuiltins, localGuides, plazaGuides, seasonCatalog, workshopModelMod]);

  const allMapPositions = useMemo<Record<string, Record<string, WorkshopFormation[]>>>(() => ({
    ...plazaMapPositions,
    ...Object.fromEntries(savedLocalLineups.map(l => [l.id.startsWith('workshop-') ? l.id : `workshop-${l.id}`, l.mapPositions])),
    ...(directLoadedComp?.lineup.mapPositions ? { [directLoadedComp.id]: directLoadedComp.lineup.mapPositions } : {}),
  }), [directLoadedComp, plazaMapPositions, savedLocalLineups]);

  useEffect(() => {
    if (route.view !== 'comp') return;
    if (allComps.some(c => c.id === route.compId)) return;
    let cancelled = false;
    void fetchPlazaCompDetail(route.compId, plazaSession?.token).then(res => {
      if (!cancelled) setDirectLoadedComp(res.item);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [allComps, plazaSession?.token, route]);

  const mergedFavorites = useMemo(
    () => new Set(plazaSession ? [...localFavorites, ...plazaCache.favoritedIds] : localFavorites),
    [localFavorites, plazaCache.favoritedIds, plazaSession],
  );
  const likedSet = useMemo(() => new Set(plazaCache.likedIds), [plazaCache.likedIds]);

  const totalBanCount = banState.bannedCovenants.length + banState.bannedOperators.length;
  const prevBanCountRef = useRef(totalBanCount);
  useEffect(() => {
    const prev = prevBanCountRef.current;
    prevBanCountRef.current = totalBanCount;
    if (prev === 0 && totalBanCount > 0) {
      setSortMode('fit');
    }
  }, [totalBanCount]);
  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(banState.bannedOperators, banState.bannedCovenants),
    [banState.bannedOperators, banState.bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(banState.bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [banState.bannedOperators],
  );
  const plazaBanOperators = useMemo(() => {
    const byName = seasonCatalog?.operatorByName;
    if (!byName) return VISIBLE_BAN_OPERATORS;
    const enriched = VISIBLE_BAN_OPERATORS.map(op => {
      if (op.tier > 0 && op.charId) return op;
      const meta = byName.get(op.name) ?? byName.get(normalizeBanOperatorName(op.name));
      if (!meta) return op;
      return {
        ...op,
        charId: op.charId || meta.charId || '',
        tier: op.tier > 0 ? op.tier : meta.tier,
      };
    });
    enriched.sort((a, b) => (a.tier || 99) - (b.tier || 99) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return enriched;
  }, [seasonCatalog]);
  const hasOpTierMeta = useMemo(() => plazaBanOperators.some(op => op.tier > 0), [plazaBanOperators]);
  const pureSecondaryOpCount = useMemo(
    () => plazaBanOperators.filter(op => op.isPureSecondary).length,
    [plazaBanOperators],
  );
  const filteredModalBanOps = useMemo(() => {
    const q = opBanQuery.trim();
    return plazaBanOperators.filter(op => {
      if (opBanScope === 'banned' && !bannedOpNormSet.has(normalizeBanOperatorName(op.name))) return false;
      if (opBanScope === 'secondary' && !op.isPureSecondary) return false;
      if (opBanTier > 0 && op.tier !== opBanTier) return false;
      if (q && !matchesOperatorQuery(op.searchIndex, q)) return false;
      return true;
    });
  }, [plazaBanOperators, opBanQuery, opBanScope, opBanTier, bannedOpNormSet]);

  useEffect(() => {
    if (banState.bannedOperators.length === 0) setOpBanFoldOpen(false);
  }, [banState.bannedOperators.length]);

  const evaluations = useMemo(() => rankCompsByBanState(allComps, banState), [allComps, banState]);

  const sequenceCounts = useMemo(() => {
    let seq1 = 0;
    let seq0 = 0;
    for (const ev of evaluations) {
      if (resolveCompSequence(ev.comp.seasonId) === 'seq1') seq1++;
      else seq0++;
    }
    return { seq1, seq0 };
  }, [evaluations]);

  const activeHomeSequence: CompSequenceId = heroSequenceManual ?? CURRENT_SEQUENCE_ID;

  const homeSeqEvaluations = useMemo(
    () => evaluations.filter(ev => resolveCompSequence(ev.comp.seasonId) === activeHomeSequence),
    [activeHomeSequence, evaluations],
  );

  const plazaSeqEvaluations = useMemo(
    () => evaluations.filter(ev => resolveCompSequence(ev.comp.seasonId) === sequence),
    [evaluations, sequence],
  );

  const plazaSourceCounts = useMemo(() => {
    let local = 0;
    let online = 0;
    let favorite = 0;
    for (const ev of plazaSeqEvaluations) {
      const kind = resolveCompSourceKind(ev.comp);
      if (kind === 'plaza') online++;
      else local++;
      if (mergedFavorites.has(ev.comp.id)) favorite++;
    }
    return { all: plazaSeqEvaluations.length, local, online, favorite };
  }, [mergedFavorites, plazaSeqEvaluations]);

  const coreCovCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const cov of ALL_CORE_COVENANT_NAMES) {
      counts.set(cov, plazaSeqEvaluations.filter(ev => ev.comp.covenants.some(c => c.includes(cov))).length);
    }
    return counts;
  }, [plazaSeqEvaluations]);

  const filtered = useMemo(() => {
    const base = filterAndSortEvaluations(evaluations, {
      sequence,
      difficulty,
      sourceFilter,
      sortMode,
      searchQuery: deferredSearchQuery,
      favoriteIds: mergedFavorites,
    });
    if (!coreCovFilter) return base;
    return base.filter(ev => ev.comp.covenants.some(c => c.includes(coreCovFilter)));
  }, [
    coreCovFilter,
    deferredSearchQuery,
    difficulty,
    evaluations,
    mergedFavorites,
    sequence,
    sortMode,
    sourceFilter,
  ]);

  useEffect(() => {
    setVisibleCompCount(PLAZA_BATCH_SIZE);
  }, [banState, coreCovFilter, deferredSearchQuery, difficulty, sequence, sortMode, sourceFilter]);

  const visibleFiltered = useMemo(
    () => filtered.slice(0, visibleCompCount),
    [filtered, visibleCompCount],
  );
  const hasMoreComps = visibleCompCount < filtered.length;

  useEffect(() => {
    if (route.view !== 'plaza' || !hasMoreComps) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisibleCompCount(prev => Math.min(filtered.length, prev + PLAZA_BATCH_SIZE));
        }
      },
      { rootMargin: '320px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filtered.length, hasMoreComps, route.view]);

  const mobileFilterSummary = useMemo(() => {
    const seqLabel = sequence === 'seq1' ? '序列I' : '序列0';
    const srcLabel = sourceFilter.tags[0] === 'local'
      ? '本地'
      : sourceFilter.tags[0] === 'favorite'
        ? '收藏'
        : '线上';
    const diffLabel = difficulty === '全部' ? '' : `·${difficulty.slice(0, 2)}`;
    return `${seqLabel}·${srcLabel}${diffLabel}`;
  }, [difficulty, sequence, sourceFilter.tags]);
  const mobileSecondaryFilterActive = sequence !== CURRENT_SEQUENCE_ID
    || sourceFilter.tags[0] !== 'online'
    || difficulty !== '全部';

  const homeQuickPicks = useMemo(() => homeSeqEvaluations.slice(0, 3), [homeSeqEvaluations]);

  const homeSeqPlazaCount = useMemo(
    () => homeSeqEvaluations.filter(ev => resolveCompSourceKind(ev.comp) === 'plaza').length,
    [homeSeqEvaluations],
  );

  const homeSpotlightComps = useMemo(() => {
    if (homeSpotlightTab === 'easy') {
      return homeSeqEvaluations.filter(ev => ev.comp.difficulty === '新手轮椅').slice(0, 6);
    }
    if (homeSpotlightTab === 'mid') {
      return homeSeqEvaluations.filter(ev => ev.comp.difficulty === '进阶公式').slice(0, 6);
    }
    if (homeSpotlightTab === 'hard') {
      return homeSeqEvaluations.filter(ev => ev.comp.difficulty === '高难上限').slice(0, 6);
    }
    if (homeSpotlightTab === 'community') {
      const online = homeSeqEvaluations.filter(ev => resolveCompSourceKind(ev.comp) === 'plaza');
      return (online.length ? online : homeSeqEvaluations).slice(0, 6);
    }
    return [...homeSeqEvaluations]
      .sort((a, b) => (b.comp.likeCount ?? 0) - (a.comp.likeCount ?? 0))
      .slice(0, 6);
  }, [homeSeqEvaluations, homeSpotlightTab]);

  const activeOperatorsCount = useMemo(
    () => (seasonCatalog ? seasonCatalog.operators.filter(o => !o.retired).length : HOME_CATALOG_SUMMARY.activeOperatorsCount),
    [seasonCatalog],
  );

  const pulsingCovSet = useMemo(() => {
    if (!motionEnabled) return new Set<string>();
    const set = new Set<string>();
    for (let i = 0; i < 4; i++) {
      set.add(ALL_26_COVENANTS[(pulseStart + i) % ALL_26_COVENANTS.length]);
    }
    return set;
  }, [motionEnabled, pulseStart]);

  const handleCommentCountChange = useCallback((id: string, count: number) => {
    void (plazaSyncMod ? Promise.resolve(plazaSyncMod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCommentCount(prev, id, count);
        if (next !== prev) void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, [plazaSyncMod]);

  const handleRequireAuth = useCallback((hint?: string) => {
    setAuthModal({ open: true, hint });
  }, []);

  const handleToggleBan = useCallback((name: string) => {
    setBanState(prev => ({
      ...prev,
      confirmed: false,
      bannedCovenants: prev.bannedCovenants.includes(name)
        ? prev.bannedCovenants.filter(x => x !== name)
        : [...prev.bannedCovenants, name],
    }));
  }, []);

  const handleToggleBanOperator = useCallback((name: string) => {
    const key = normalizeBanOperatorName(name);
    if (!key) return;
    setBanState(prev => {
      const exists = prev.bannedOperators.some(x => normalizeBanOperatorName(x) === key);
      return {
        ...prev,
        confirmed: false,
        bannedOperators: exists
          ? prev.bannedOperators.filter(x => normalizeBanOperatorName(x) !== key)
          : [...prev.bannedOperators, name],
      };
    });
  }, []);

  const handleClearBannedOperators = useCallback(() => {
    setBanState(prev => ({ ...prev, bannedOperators: [], confirmed: false }));
  }, []);

  const confirmBans = totalBanCount > 0 && (
    <label className="d-muted">
      <input type="checkbox" checked={banState.confirmed === true}
        onChange={e => setBanState({ ...banState, confirmed: e.currentTarget.checked })} />
      禁选名单已完整
    </label>
  );

  const handleToggleFavorite = useCallback((compId: string) => {
    const account = plazaAccountSeq.current;
    const prevLocal = localFavoritesRef.current;
    const prevCache = plazaCacheRef.current;
    const prevLocalHas = prevLocal.includes(compId);
    const token = plazaSession?.token;
    const prevCloudHas = Boolean(token && prevCache.favoritedIds.includes(compId));
    const desiredActive = !(prevLocalHas || prevCloudHas);
    const prevFavoriteCount = prevCache.itemsById[compId]?.favoriteCount;

    const nextLocal = saveFavoriteCompIds(setLocalFavoriteInList(prevLocal, compId, desiredActive));
    localFavoritesRef.current = nextLocal;
    setLocalFavorites(nextLocal);

    if (!token || compId.startsWith('workshop-')) return;

    const optimisticCache = applyOptimisticFavoriteCache(prevCache, compId, desiredActive);
    plazaCacheRef.current = optimisticCache;
    setPlazaCache(prev => {
      const next = applyOptimisticFavoriteCache(prev, compId, desiredActive);
      plazaCacheRef.current = next;
      return next;
    });

    const reqSeq = ++favoriteSeqRef.current;
    if (prevCloudHas === desiredActive) {
      favoriteGuardRef.current.set(compId, {
        desired: desiredActive,
        seq: reqSeq,
        inFlight: false,
        mutatedAt: Date.now(),
        favoriteCount: prevFavoriteCount,
      });
      return;
    }

    const optimisticFavoriteCount = optimisticCache.itemsById[compId]?.favoriteCount;
    favoriteGuardRef.current.set(compId, {
      desired: desiredActive,
      seq: reqSeq,
      inFlight: true,
      mutatedAt: Date.now(),
      favoriteCount: optimisticFavoriteCount,
    });

    const prevChain = favoriteChainRef.current.get(compId) ?? Promise.resolve();
    const nextChain = prevChain.catch(() => {}).then(async () => {
      if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;
      try {
        const res = await callVotePlazaComp(token, compId, 'favorite', desiredActive);
        const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule();
        setPlazaSyncMod(prev => prev ?? syncMod);
        if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;

        const syncedLocal = saveFavoriteCompIds(
          setLocalFavoriteInList(localFavoritesRef.current, compId, res.active),
        );
        localFavoritesRef.current = syncedLocal;
        setLocalFavorites(syncedLocal);

        setPlazaCache(prev => {
          const next = syncMod.applyLocalPlazaVotePatch(prev, compId, {
            kind: 'favorite',
            active: res.active,
            likeCount: res.likeCount,
            favoriteCount: res.favoriteCount,
          });
          plazaCacheRef.current = next;
          void syncMod.saveCachedPlazaState(next);
          return next;
        });
        setDirectLoadedComp(prev =>
          prev && prev.id === compId
            ? { ...prev, likeCount: res.likeCount, favoriteCount: res.favoriteCount }
            : prev,
        );
        favoriteGuardRef.current.set(compId, {
          desired: res.active,
          seq: reqSeq,
          inFlight: false,
          mutatedAt: Date.now(),
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
      } catch (err) {
        if (favoriteGuardRef.current.get(compId)?.seq !== reqSeq) return;
        favoriteGuardRef.current.delete(compId);

        const rolledBackLocal = saveFavoriteCompIds(
          setLocalFavoriteInList(localFavoritesRef.current, compId, prevLocalHas),
        );
        localFavoritesRef.current = rolledBackLocal;
        setLocalFavorites(rolledBackLocal);

        const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule().catch(() => null);
        if (account !== plazaAccountSeq.current) return;
        if (syncMod) {
          setPlazaSyncMod(prev => prev ?? syncMod);
        }
        setPlazaCache(prev => {
          const restored = restoreFavoriteCacheSnapshot(prev, compId, prevCloudHas, prevFavoriteCount);
          plazaCacheRef.current = restored;
          if (syncMod) {
            void syncMod.saveCachedPlazaState(restored);
          }
          return restored;
        });

        if (err instanceof PlazaApiError && err.status === 401) {
          saveStoredPlazaSession(null);
          handlePlazaSessionChange(null);
          notify('登录状态已过期，请重新登录后同步收藏');
        } else {
          notify(err instanceof Error && err.message ? `收藏同步失败：${err.message}` : '收藏操作失败，请检查网络后重试');
        }
      }
    }).finally(() => {
      if (favoriteChainRef.current.get(compId) === nextChain) {
        favoriteChainRef.current.delete(compId);
      }
    });
    favoriteChainRef.current.set(compId, nextChain);
  }, [handlePlazaSessionChange, notify, plazaSession?.token, plazaSyncMod]);

  const handleToggleLike = useCallback((compId: string) => {
    if (!plazaSession?.token) {
      setAuthModal({ open: true, hint: '登录社区账号后即可为阵容点赞' });
      return;
    }
    if (compId.startsWith('workshop-')) return;
    const account = plazaAccountSeq.current;
    const desiredActive = !plazaCacheRef.current.likedIds.includes(compId);
    void callVotePlazaComp(plazaSession.token, compId, 'upvote', desiredActive).then(async res => {
      const syncMod = plazaSyncMod ?? await loadPlazaSyncStoreModule();
      if (account !== plazaAccountSeq.current) return;
      setPlazaSyncMod(prev => prev ?? syncMod);
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaVotePatch(prev, compId, {
          kind: 'upvote',
          active: res.active,
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
        plazaCacheRef.current = next;
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
      setDirectLoadedComp(prev =>
        prev && prev.id === compId
          ? { ...prev, likeCount: res.likeCount, favoriteCount: res.favoriteCount }
          : prev,
      );
    }).catch(err => {
      if (account !== plazaAccountSeq.current) return;
      if (err instanceof PlazaApiError && err.status === 401) {
        saveStoredPlazaSession(null);
        handlePlazaSessionChange(null);
        notify('登录状态已过期，请重新登录后再点赞');
      } else {
        notify(err instanceof Error && err.message ? `点赞失败：${err.message}` : '点赞操作失败，请检查网络后重试');
      }
    });
  }, [handlePlazaSessionChange, notify, plazaSession?.token, plazaSyncMod]);

  const closeShareExportModal = useCallback(() => {
    setShareExportModal(null);
    setShareExportHint('');
  }, []);

  const handleSelectAllShareExport = useCallback(() => {
    const el = shareExportTextareaRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, el.value.length);
    setShareExportHint('已全选分享码，请按 Ctrl+C（Mac 按 ⌘+C）或长按复制');
  }, []);

  useEffect(() => {
    if (!shareExportModal) return;
    const syncAndSelectAll = () => {
      const el = shareExportTextareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const nextHeight = Math.min(Math.max(el.scrollHeight + 4, 136), 280);
      el.style.height = `${nextHeight}px`;
      el.focus({ preventScroll: true });
      el.select();
      el.setSelectionRange(0, el.value.length);
    };
    syncAndSelectAll();
    const raf = window.requestAnimationFrame(syncAndSelectAll);
    return () => window.cancelAnimationFrame(raf);
  }, [shareExportModal]);

  const handleCopyShareCode = useCallback(async (comp: MetaCompGuide) => {
    let shareResult: { code: string; mode: 'short' | 'offline'; message: string };
    try {
      const [{ catalog, workshopModel }, shareMod] = await Promise.all([
        ensureCatalogAndWorkshop(),
        loadLineupShareCodeModule(),
      ]);
      const lineup = workshopModel.metaCompGuideToWorkshopLineup(comp, catalog, {
        targetSeasonId: comp.seasonId || (resolveCompSequence(comp.seasonId) === 'seq0' ? 'seq0' : undefined),
      });
      shareResult = await shareMod.createPreferredShareCode(lineup);
    } catch {
      notify('生成分享码失败，请稍后重试');
      return;
    }
    const copied = await copyShareTextWithFallback(shareResult.message);
    if (copied) {
      notify(
        shareResult.mode === 'short'
          ? `已复制 13 字短分享码 ${shareResult.code}，可直接发群聊或导入客户端`
          : '已复制 PRTS1 离线分享码，可直接导入客户端',
      );
      return;
    }
    setShareExportHint('');
    setShareExportModal(shareResult);
  }, [ensureCatalogAndWorkshop, notify]);

  const handleDeleteLocalLineup = useCallback((compId: string) => {
    const bareId = compId.replace(/^workshop-/, '');
    const current = loadSavedWorkshopLineups();
    const target = current.find(
      item => item.id === compId || item.id === bareId || `workshop-${item.id}` === compId,
    );
    if (!target) return;
    if (deleteSavedWorkshopLineup(target.id)) {
      setSavedLocalLineups(loadSavedWorkshopLineups());
      notify(`已删除本地阵容「${target.title || '未命名阵容'}」`);
    }
  }, [notify]);

  const handleSelectComp = useCallback((compId: string) => {
    setCurrentRound(1);
    navigate(`/comp/${encodeURIComponent(compId)}`);
  }, [navigate]);

  const handleEditLocalDraft = useCallback((compId: string) => {
    const normalizedId = compId.startsWith('workshop-') ? compId : `workshop-${compId}`;
    setWorkshopEditReq(prev => ({ lineupId: normalizedId, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate(`/workshop?edit=${encodeURIComponent(normalizedId)}`);
  }, [navigate]);

  const handleCloneToWorkshop = useCallback(async (comp: MetaCompGuide) => {
    const { catalog, workshopModel } = await ensureCatalogAndWorkshop();
    const cloned = workshopModel.metaCompGuideToWorkshopLineup(comp, catalog, { targetSeasonId: CURRENT_SEASON_ID });
    cloned.title = `${comp.title} · 复刻`;
    delete cloned.cloudCompId;
    upsertSavedWorkshopLineup(cloned);
    setSavedLocalLineups(loadSavedWorkshopLineups());
    const nextId = cloned.id.startsWith('workshop-') ? cloned.id : `workshop-${cloned.id}`;
    setWorkshopEditReq(prev => ({ lineupId: nextId, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate(`/workshop?edit=${encodeURIComponent(nextId)}`);
  }, [ensureCatalogAndWorkshop, navigate]);

  const handleOpenWorkshopWithDefaultTemplate = useCallback(() => {
    setWorkshopEditReq(prev => ({ useDefaultTemplate: true, nonce: (prev?.nonce ?? 0) + 1 }));
    navigate('/workshop');
  }, [navigate]);

  const closeImportDialog = useCallback(() => {
    setImportOpen(false);
    setShareText('');
    setShareError('');
    setShareDuplicateId(null);
  }, []);

  const handleImportShareSubmit = async () => {
    const rawInput = shareText.trim();
    if (!rawInput || shareBusy) return;
    const invalidShareMsg = '无法识别该分享码：请粘贴完整的 PRTS# 短码、PRTS1- 离线分享码或导出的阵容 JSON 数据';
    setShareBusy(true);
    setShareError('');
    setShareDuplicateId(null);
    try {
      let parsed: WorkshopLineup;
      if (isShareCodeInputLite(rawInput)) {
        const [{ catalog }, shareMod] = await Promise.all([
          ensureCatalogAndWorkshop(),
          loadLineupShareCodeModule(),
        ]);
        parsed = await shareMod.importLineupFromShareInput(rawInput, catalog.maps.map(m => m.id));
      } else {
        let jsonObj: unknown = null;
        if (rawInput.startsWith('{')) {
          try {
            jsonObj = JSON.parse(rawInput);
          } catch {
            jsonObj = null;
          }
        }
        if (!jsonObj || typeof jsonObj !== 'object' || Array.isArray(jsonObj)) {
          throw new Error(invalidShareMsg);
        }
        parsed = parseImportedWorkshopLineupJson(rawInput);
      }
      const res = importSavedWorkshopLineup((await migrateSingleLineup(parsed)).lineup);
      if (!res.ok) {
        throw new Error('保存到浏览器本地失败');
      }
      const targetId = res.lineup.id.startsWith('workshop-') ? res.lineup.id : `workshop-${res.lineup.id}`;
      if (res.duplicate) {
        setShareDuplicateId(targetId);
        setShareError('该分享码阵容已在本地阵容库中，已避免重复导入');
        setSequence(resolveCompSequence(res.lineup.seasonId));
        setSourceFilter(LOCAL_SOURCE_FILTER);
        return;
      }
      setSavedLocalLineups(loadSavedWorkshopLineups());
      closeImportDialog();
      setSequence(resolveCompSequence(res.lineup.seasonId));
      setSourceFilter(LOCAL_SOURCE_FILTER);
      navigate(`/comp/${encodeURIComponent(targetId)}`);
      notify(`已导入阵容「${res.lineup.title || '未命名阵容'}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setShareError(!msg || /JSON\s*格式/i.test(msg) ? invalidShareMsg : msg);
    } finally {
      setShareBusy(false);
    }
  };

  const handleClickPulseCovenant = useCallback((name: string) => {
    const isCore = (ALL_CORE_COVENANT_NAMES as readonly string[]).includes(name);
    if (isCore) {
      setCoreCovFilter(name);
      setSearchQuery('');
    } else {
      setCoreCovFilter('');
      setSearchQuery(name);
    }
    navigate('/plaza', { resetScroll: true });
  }, [navigate]);

  const handleJumpToPlazaFromMeta = useCallback((target: MetaPlazaJumpTarget) => {
    const covenant = target.covenant?.trim() ?? '';
    const query = target.query?.trim() ?? '';
    setCoreCovFilter(covenant);
    setSearchQuery(query);
    setDifficulty('全部');
    setSourceFilter(sequence === 'seq0' ? LOCAL_SOURCE_FILTER : INITIAL_PLAZA_SOURCE_FILTER);
    const params = new URLSearchParams();
    if (covenant) params.set('covenant', covenant);
    if (query) params.set('q', query);
    const qs = params.toString();
    navigate(qs ? `/plaza?${qs}` : '/plaza', { resetScroll: true });
  }, [navigate, sequence]);

  const activeComp = route.view === 'comp'
    ? allComps.find(c => c.id === route.compId) ?? null
    : null;

  useEffect(() => {
    let nextTitle = 'PRTS Stronghold · 明日方舟卫戍协议战术门户与阵容广场';
    if (route.view === 'plaza') {
      nextTitle = '阵容广场 · PRTS Stronghold';
    } else if (route.view === 'meta') {
      nextTitle = '全服环境周报 · PRTS Stronghold';
    } else if (route.view === 'comp') {
      nextTitle = activeComp?.title
        ? `${activeComp.title} · PRTS Stronghold`
        : '阵容详情 · PRTS Stronghold';
    } else if (route.view === 'workshop') {
      nextTitle = '在线配阵工坊 · PRTS Stronghold';
    } else if (route.view === 'wiki') {
      nextTitle = '卫戍图鉴百科 · PRTS Stronghold';
    } else if (route.view === 'board') {
      nextTitle = '共创留言板 · PRTS Stronghold';
    } else if (route.view === 'docs') {
      nextTitle = '使用手册 · PRTS Stronghold';
    }
    document.title = nextTitle;
  }, [route.view, activeComp?.title]);

  const handleOpenLightboxImage = useCallback((url: string, title: string) => {
    setLightboxImage({ url, title });
  }, []);

  const handleWikiTabChange = useCallback((tab: PactReferenceTab) => {
    navigate(`/wiki?tab=${encodeURIComponent(tab)}`);
  }, [navigate]);

  const handlePlazaCompPublished = useCallback((item: PlazaCompRecord) => {
    const mod = plazaSyncModRef.current;
    void (mod ? Promise.resolve(mod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCompUpsert(prev, item);
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, []);

  const handlePlazaCompDeleted = useCallback((compId: string) => {
    const mod = plazaSyncModRef.current;
    void (mod ? Promise.resolve(mod) : loadPlazaSyncStoreModule()).then(syncMod => {
      setPlazaCache(prev => {
        const next = syncMod.applyLocalPlazaCompDelete(prev, compId);
        void syncMod.saveCachedPlazaState(next);
        return next;
      });
    }).catch(() => {});
  }, []);

  const handleOpenImportFromShowcase = useCallback(() => {
    setShareError('');
    setShareDuplicateId(null);
    setImportOpen(true);
  }, []);

  const handleOpenDownloadFromShowcase = useCallback(() => {
    setDownloadOpen(true);
  }, []);

  const homeSampleCompId = homeSeqEvaluations[0]?.comp.id ?? plazaSeqEvaluations[0]?.comp.id ?? null;
  const handleOpenSampleCompFromShowcase = useCallback(() => {
    if (homeSampleCompId) handleSelectComp(homeSampleCompId);
    else navigate('/plaza');
  }, [handleSelectComp, homeSampleCompId, navigate]);

  const routeEditLineupId = route.view === 'workshop' ? route.editLineupId : undefined;
  const effectiveWorkshopEditReq = useMemo(
    () => workshopEditReq ?? (routeEditLineupId ? { lineupId: routeEditLineupId, nonce: 0 } : null),
    [workshopEditReq, routeEditLineupId],
  );
  const consumeWorkshopEditRequest = useCallback(() => {
    setWorkshopEditReq(null);
    // 编辑链接只用于首次定位，刷新应恢复最近一次切换后的草稿。
    if (routeRef.current.view !== 'workshop' || !routeRef.current.editLineupId) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('edit');
    window.history.replaceState(window.history.state, '', url);
    setRoute(parsePlazaRoute(url));
  }, []);

  return (
    <div className="wp-shell">
      <PlazaVisualWorld isHome={route.view === 'home'} motionEnabled={motionEnabled} />

      {/* Top 2px Reading Progress Bar */}
      {route.view !== 'docs' && <div ref={progressRef} className="wp-reading-progress" aria-hidden="true" />}
      {/* Route Transition 1px Sweep Rule */}
      <div ref={transitionRuleRef} className="wp-transition-rule" aria-hidden="true" />

      <header className="wp-header">
        <button type="button" className="wp-brand" aria-label="PRTS Stronghold 首页" onClick={() => navigate('/')}>
          <span className="wp-brand-mark">PRTS</span>
          <span className="wp-brand-text">
            <strong>PRTS Stronghold</strong>
            <small>卫戍协议 · 序列 I</small>
          </span>
        </button>

        <nav
          ref={navRef}
          className="wp-nav"
          aria-label="网页广场导航"
          data-fade-left={navFade.left ? 'true' : undefined}
          data-fade-right={navFade.right ? 'true' : undefined}
        >
          <button
            type="button"
            aria-current={route.view === 'home' ? 'page' : undefined}
            onClick={() => navigate('/')}
          >
            <em className="wp-nav-idx">00</em>
            <span>首页</span>
          </button>
          <button
            type="button"
            aria-current={route.view === 'plaza' || route.view === 'comp' ? 'page' : undefined}
            onClick={() => navigate('/plaza')}
          >
            <em className="wp-nav-idx">01</em>
            <span className="wp-label-full">阵容广场</span>
            <span className="wp-label-short">阵容</span>
          </button>
          <button
            type="button"
            className="wp-nav-desktop-only"
            aria-current={route.view === 'workshop' ? 'page' : undefined}
            title={!isDesktopViewport ? '在线配阵工坊仅支持桌面端浏览器' : undefined}
            onClick={() => navigate('/workshop')}
          >
            <em className="wp-nav-idx">02</em>
            <Wrench size={13} />
            <span className="wp-label-full">在线配阵</span>
            <span className="wp-label-short">配阵</span>
            <em className="wp-nav-pc-tag" aria-hidden="true">PC</em>
          </button>
          <button
            type="button"
            aria-current={route.view === 'wiki' ? 'page' : undefined}
            onMouseEnter={prefetchWikiChunk}
            onFocus={prefetchWikiChunk}
            onClick={() => navigate('/wiki?tab=operators')}
          >
            <em className="wp-nav-idx">03</em>
            <BookOpen size={13} />
            <span className="wp-label-full">卫戍图鉴</span>
            <span className="wp-label-short">图鉴</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (route.view === 'home') {
                document.getElementById('download')?.scrollIntoView({ behavior: motionEnabled ? 'smooth' : 'auto' });
              } else {
                navigate('/', { scrollToId: 'download' });
              }
            }}
          >
            <em className="wp-nav-idx">04</em>
            <Download size={13} />
            <span className="wp-label-full">客户端下载</span>
            <span className="wp-label-short">下载</span>
          </button>
          <button
            type="button"
            aria-current={route.view === 'board' ? 'page' : undefined}
            onMouseEnter={prefetchBoardChunk}
            onFocus={prefetchBoardChunk}
            onClick={() => navigate('/board')}
          >
            <em className="wp-nav-idx">05</em>
            <MessageSquare size={13} />
            <span>留言板</span>
          </button>
          <button
            type="button"
            aria-current={route.view === 'meta' ? 'page' : undefined}
            onMouseEnter={prefetchMetaChunk}
            onFocus={prefetchMetaChunk}
            onClick={() => navigate('/meta')}
          >
            <em className="wp-nav-idx">06</em>
            <BarChart3 size={13} />
            <span className="wp-label-full">环境周报</span>
            <span className="wp-label-short">周报</span>
          </button>
          <button type="button" aria-current={route.view === 'docs' ? 'page' : undefined} onClick={() => navigate('/docs')}>
            <em className="wp-nav-idx">07</em>
            <BookOpenText size={13} />
            <span className="wp-label-full">使用手册</span>
            <span className="wp-label-short">手册</span>
          </button>
        </nav>

        <div className="wp-header-tools">
          {(() => {
            const activeThemeMeta = getTerminalThemeMeta(theme);
            return (
              <div className="wp-theme-picker-wrap" ref={themePickerRef}>
                <button
                  type="button"
                  className={`d-button d-small wp-theme-btn is-${theme}${themeMenuOpen ? ' is-open' : ''}`}
                  aria-expanded={themeMenuOpen}
                  aria-haspopup="menu"
                  title={`当前主题：${activeThemeMeta.fullTitle} · 字号：${getFontScaleMeta(fontScale).label}（切换终端主题与护眼字号）`}
                  onClick={() => setThemeMenuOpen(v => !v)}
                >
                  <span className={`wp-theme-swatch ${activeThemeMeta.swatchClass}`} aria-hidden="true" />
                  <span className="wp-label-full">{activeThemeMeta.label}</span>
                  <span className="wp-label-short">{activeThemeMeta.shortLabel}</span>
                  {fontScale !== 'std' && (
                    <em className="wp-font-pill">
                      <span className="wp-font-pill-full">{getFontScaleMeta(fontScale).shortLabel}</span>
                      <span className="wp-font-pill-mini">{fontScale === 'xl' ? '·超' : '·大'}</span>
                    </em>
                  )}
                  <ChevronDown size={11} className={`wp-theme-chev${themeMenuOpen ? ' is-open' : ''}`} aria-hidden="true" />
                </button>
                {themeMenuOpen && (
                  <div className="wp-theme-popover" role="menu" aria-label="选择终端主题与字号">
                    {TERMINAL_THEMES.map((t) => {
                      const active = theme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          className={`wp-theme-opt is-${t.id}${active ? ' is-active' : ''}`}
                          onClick={() => selectTheme(t.id)}
                        >
                          <span className={`wp-theme-swatch ${t.swatchClass}`} aria-hidden="true" />
                          <span className="wp-theme-opt-text">
                            <strong>{t.fullTitle}</strong>
                            <small>{WEB_THEME_SUBTITLE_COPY[t.id] ?? t.subtitle}</small>
                          </span>
                          {active && <Check size={13} className="wp-theme-opt-check" aria-hidden="true" />}
                        </button>
                      );
                    })}
                    <div className="wp-font-scale-box">
                      <div className="wp-font-scale-head">
                        <span>阅读字号</span>
                        <kbd>Ctrl ± / 0</kbd>
                      </div>
                      <div className="wp-font-scale-seg" role="radiogroup" aria-label="切换阅读字号">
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
                              <strong>{f.label}</strong>
                              <small>{f.percentLabel}</small>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
          <button
            type="button"
            className={`d-button d-small wp-motion-btn${motionEnabled ? ' is-on' : ' is-off'}`}
            aria-pressed={motionEnabled}
            aria-label={motionEnabled ? '切换动效模式（当前开）' : '切换动效模式（当前关）'}
            title="切换动效模式（保留/关闭快门、轨道动画与滚动揭示）"
            onClick={toggleMotion}
          >
            <span className="wp-motion-dot" aria-hidden="true" />
            <span className="wp-label-full">{motionEnabled ? '动效 开' : '动效 关'}</span>
            <span className="wp-label-short">动效</span>
          </button>
          <button
            type="button"
            className="d-button d-small wp-share-btn"
            title="导入 / 导出分享码"
            aria-label="分享码"
            onClick={() => { setShareError(''); setShareDuplicateId(null); setImportOpen(true); }}
          >
            <Upload size={13} />
            <span className="wp-share-label">分享码</span>
          </button>
          <button
            type="button"
            className="d-button d-small wp-download-btn"
            title="客户端下载与官方 QQ 群"
            aria-label="下载 / QQ群"
            onClick={() => setDownloadOpen(true)}
          >
            <Download size={13} />
            <span className="wp-label-full">下载 / QQ群</span>
            <span className="wp-label-short">下载</span>
          </button>
          <button type="button" className="d-button d-small" {...activityCenter.button}>
            <Gift size={14} />{activityCenter.dots}
          </button>
          <button
            type="button"
            className={`d-button d-small p-account-btn${plazaSession ? ' is-pinned' : ''}`}
            title={plazaSession ? plazaSession.user.nickname : '登录 / 注册'}
            aria-label={plazaSession ? plazaSession.user.nickname : '登录 / 注册'}
            onClick={() => setAuthModal({ open: true })}
          >
            <User size={13} />
            {plazaSession ? (
              <span className="wp-account-name">{plazaSession.user.nickname}</span>
            ) : (
              <>
                <span className="wp-label-full">登录 / 注册</span>
                <span className="wp-label-short">登录</span>
              </>
            )}
          </button>
        </div>
      </header>

      {!noticeDismissed && route.view !== 'workshop' && (
        <PlazaAnnouncementBar
          isDesktopViewport={isDesktopViewport}
          onOpenDetail={() => setNoticeOpen(true)}
          onOpenWorkshop={() => navigate('/workshop')}
          onDismiss={() => {
            writeAnnouncementDismissed();
            setNoticeDismissed(true);
            notify('公告已收起，可在页面底部随时重新查看');
          }}
        />
      )}

      {toast && <div className="wp-toast" role="status">{toast}</div>}

      <div className="wp-view-stage">
        {/* 1. HOME LANDING PAGE (Keep-Alive) */}
        {isViewMounted('home') && (
          <main className="wp-home" hidden={route.view !== 'home'}>
            <section className="wp-landing-hero">
              {heroBgUrl && <div className="wp-hero-bg" style={{ backgroundImage: `url(${heroBgUrl})` }} aria-hidden="true" />}
              <div className="wp-hero-scrim" aria-hidden="true" />
              <div className="wp-hero-grid-overlay" aria-hidden="true" />

              <div className="wp-hero-split">
                {/* Left Portal Intro */}
                <div className="wp-hero-intro">
                  <div className="wp-hero-status">
                    <div className="wp-hero-kicker">
                      <span className="wp-kicker-dot" />
                      <span>明日方舟 · 卫戍协议 · 序列 I</span>
                    </div>
                    {siteVisits !== undefined && (
                      <span className="wp-site-visits">
                        <Eye size={15} aria-hidden="true" />
                        访问
                        <strong>{siteVisits.toLocaleString('zh-CN')}</strong>
                      </span>
                    )}
                  </div>

                  <h1 className="wp-landing-title">
                    <span>开局十秒定体系</span>
                    <em>禁选排阵 · 回合跟打 · 在线配阵</em>
                  </h1>

                  <div className="wp-landing-actions">
                    <button type="button" className="wp-endfield-btn wp-hero-primary" onClick={() => navigate('/plaza')}>
                      <span className="wp-endfield-chevron" aria-hidden="true" />
                      <span>进入阵容广场</span>
                      <ArrowRight size={15} />
                    </button>
                    <button
                      type="button"
                      className="wp-cta-secondary wp-cta-desktop-only"
                      title={!isDesktopViewport ? '在线配阵工坊仅支持桌面端浏览器' : undefined}
                      onClick={() => navigate('/workshop')}
                    >
                      <Wrench size={15} />
                      <span>在线配阵</span>
                      <em className="wp-cta-pc-tag" aria-hidden="true">PC</em>
                    </button>
                    <button type="button" className="wp-cta-ghost" onClick={() => setDownloadOpen(true)}>
                      <Download size={15} />
                      <span>网盘 / QQ群 1042680905</span>
                    </button>
                  </div>

                  <div className="wp-hero-visual-strip" aria-label="图鉴快速直达">
                    <button
                      type="button"
                      className="wp-hero-vis-pill"
                      onClick={() => navigate('/wiki?tab=operators')}
                    >
                      <span className="wp-hero-vis-thumbs">
                        {(['诗怀雅', '截云', '镜匠', '莫菲丝'] as const).map(name => (
                          <OperatorAvatar key={name} name={name} size="sm" showName={false} showTier={false} />
                        ))}
                      </span>
                      <span className="wp-hero-vis-label">{activeOperatorsCount} 干员</span>
                    </button>

                    <button
                      type="button"
                      className="wp-hero-vis-pill"
                      onClick={() => navigate('/wiki?tab=weapons')}
                    >
                      <span className="wp-hero-vis-thumbs">
                        {(seasonCatalog?.equips ?? HOME_CATALOG_SUMMARY.previewEquips).slice(0, 3).map(eq => (
                          <EquipIcon key={eq.id} trapId={eq.trapId} name={eq.name} size={24} />
                        ))}
                      </span>
                      <span className="wp-hero-vis-label">{seasonCatalog ? seasonCatalog.equips.length : HOME_CATALOG_SUMMARY.equipsCount} 装备</span>
                    </button>

                    <button
                      type="button"
                      className="wp-hero-vis-pill"
                      onClick={() => navigate('/wiki?tab=bosses')}
                    >
                      <span className="wp-hero-vis-thumbs">
                        <img
                          src={heroBgUrl}
                          alt={seasonCatalog?.maps[0]?.shortName || HOME_CATALOG_SUMMARY.previewMaps[0].shortName || '官方战场'}
                          className="wp-hero-vis-map"
                          loading="lazy"
                          decoding="async"
                        />
                      </span>
                      <span className="wp-hero-vis-label">{seasonCatalog ? seasonCatalog.maps.length : HOME_CATALOG_SUMMARY.mapsCount} 战场 / {PACT_BOSS_COUNT} 首领</span>
                    </button>
                  </div>

                  <a
                    className="wp-afdian-card"
                    href={AFDIAN_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="前往爱发电赞助 PRTS Stronghold 公益维护"
                  >
                    <div className="wp-afdian-bg-fx" aria-hidden="true" />
                    <div className="wp-afdian-content">
                      <span className="wp-afdian-badge">
                        <Zap size={12} />
                        <span>爱发电 · 公益资助</span>
                      </span>
                      <strong className="wp-afdian-title">为 PRTS 公益站充电</strong>
                      <p className="wp-afdian-desc">
                        <span>赞助服务器与工具维护，</span>
                        <span className="wp-afdian-desc-tail">用爱发电持续更新</span>
                      </p>
                      <span className="wp-afdian-cta">
                        <span>前往爱发电</span>
                        <ExternalLink size={13} />
                      </span>
                    </div>
                    <img
                      src={closureChibiUrl}
                      alt="全能的可露希尔 Q版立绘"
                      className="wp-afdian-mascot"
                      decoding="async"
                    />
                  </a>
                </div>

                {/* Right Dual-Mode Console */}
                <aside className="wp-quick-finder wp-hero-console" aria-label="交互式双模态战术控制台">
                  <div className="wp-console-tabs" role="tablist" aria-label="控制台模式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={heroConsoleTab === 'ban'}
                      onClick={() => setHeroConsoleTab('ban')}
                    >
                      <span>开局禁选</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={heroConsoleTab === 'telemetry'}
                      onClick={() => setHeroConsoleTab('telemetry')}
                    >
                      <span>实局与概率</span>
                    </button>
                  </div>

                  {heroConsoleTab === 'ban' ? (
                    <>
                      <div className="wp-qf-head">
                        <div>
                          <h2>开局禁选速查</h2>
                        </div>

                        <div className="wp-qf-head-right">
                          <div className="wp-seq-mini" role="group" aria-label="首页速查版本序列">
                            {SEQUENCE_OPTIONS.map(opt => (
                              <button
                                key={opt.id}
                                type="button"
                                aria-pressed={activeHomeSequence === opt.id}
                                onClick={() => setHeroSequenceManual(opt.id)}
                              >
                                {opt.label} ({opt.id === 'seq1' ? sequenceCounts.seq1 : sequenceCounts.seq0})
                              </button>
                            ))}
                          </div>
                          {totalBanCount > 0 && (
                            <button
                              type="button"
                              className="d-text-button"
                              onClick={() => setBanState({ bannedCovenants: [], bannedOperators: [], confirmed: false })}
                            >
                              清空 ({totalBanCount})
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="wp-qf-chips" aria-label="十大核心盟约快捷禁用">
                        {ALL_CORE_COVENANT_NAMES.map(name => {
                          const active = banState.bannedCovenants.includes(name);
                          return (
                            <button
                              key={name}
                              type="button"
                              className={`wp-emblem-chip is-core${active ? ' is-banned' : ''}`}
                              aria-pressed={active}
                              onClick={() => handleToggleBan(name)}
                            >
                              <CovenantEmblemSvg name={name} size={14} />
                              <span>{name}</span>
                              {active && <X size={11} />}
                            </button>
                          );
                        })}
                      </div>

                      <div className="wp-qf-sub-toggle">
                        <button type="button" className="d-text-button" onClick={() => setHomeShowSubBans(v => !v)}>
                          {homeShowSubBans ? '收起 16 个附加盟约 ▲' : '展开 16 个附加盟约 ▼'}
                        </button>
                        <button
                          type="button"
                          className={`d-text-button wp-qf-op-ban-btn${banState.bannedOperators.length > 0 ? ' is-active' : ''}`}
                          onClick={() => {
                            setOpBanScope(banState.bannedOperators.length > 0 ? 'banned' : 'all');
                            setOpBanModalOpen(true);
                          }}
                        >
                          <Ban size={11} />
                          <span>
                            禁用干员{banState.bannedOperators.length > 0 ? ` (${banState.bannedOperators.length})` : ''}
                          </span>
                        </button>
                      </div>

                      {confirmBans}
                      {homeShowSubBans && (
                        <div className="wp-qf-chips is-sub">
                          {ALL_SUB_COVENANT_NAMES.map(name => {
                            const active = banState.bannedCovenants.includes(name);
                            return (
                              <button
                                key={name}
                                type="button"
                                className={`wp-emblem-chip${active ? ' is-banned' : ''}`}
                                aria-pressed={active}
                                onClick={() => handleToggleBan(name)}
                              >
                                <CovenantEmblemSvg name={name} size={13} />
                                <span>{name}</span>
                                {active && <X size={10} />}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="wp-qf-results">
                        <div className="wp-qf-res-head">
                          <strong>
                            {totalBanCount > 0
                              ? `${activeHomeSequence === 'seq1' ? '序列 I' : '序列 0'} 禁选下最稳推荐（Top 3）`
                              : `${activeHomeSequence === 'seq1' ? '序列 I' : '序列 0'} 首选阵容（Top 3）`}
                          </strong>
                          <button
                            type="button"
                            className="d-text-button"
                            onClick={() => {
                              setSequence(activeHomeSequence);
                              navigate('/plaza', { resetScroll: true });
                            }}
                          >
                            完整排序 →
                          </button>
                        </div>
                        <div className="wp-qf-list">
                          {homeQuickPicks.length > 0 ? (
                            homeQuickPicks.map(ev => {
                              const mainOps = ev.comp.coverOps?.slice(0, 4)
                                ?? ev.comp.phases.at(-1)?.fieldOperators.slice(0, 4).map(o => o.name)
                                ?? [];
                              return (
                                <button
                                  key={ev.comp.id}
                                  type="button"
                                  className="wp-qf-item"
                                  onClick={() => handleSelectComp(ev.comp.id)}
                                >
                                  <div className="wp-qf-item-main">
                                    <div className="wp-qf-item-top">
                                      <span className={`wc-diff ${ev.comp.difficulty === '新手轮椅' ? 'is-easy' : ev.comp.difficulty === '高难上限' ? 'is-hard' : 'is-mid'}`}>
                                        {ev.comp.difficulty}
                                      </span>
                                      {totalBanCount > 0 && (
                                        <span className={`wp-qf-fit is-${ev.status}`}>{ev.statusLabel}</span>
                                      )}
                                    </div>
                                    <strong>{ev.comp.title}</strong>
                                    <small>
                                      {totalBanCount > 0
                                        ? summarizeBlockedReasons(ev.blockedReasons, ev.comp.subtitle)
                                        : ev.comp.subtitle}
                                    </small>
                                  </div>
                                  <div className="wp-qf-item-ops">
                                    {mainOps.map(opName => (
                                      <OperatorAvatar key={opName} name={opName} size="sm" showName={false} showTier={false} />
                                    ))}
                                  </div>
                                </button>
                              );
                            })
                          ) : (
                            <div className="wp-qf-empty">
                              <span>当前「序列 I」暂无已录入阵容，可套用默认模板创作或切回「序列 0」查阅经典公式。</span>
                              <div className="d-inline">
                                <button type="button" className="d-button d-small" onClick={() => setHeroSequenceManual('seq0')}>
                                  看序列 0 ({sequenceCounts.seq0})
                                </button>
                                {isDesktopViewport && (
                                  <button type="button" className="d-button d-small d-primary" onClick={handleOpenWorkshopWithDefaultTemplate}>
                                    用默认模板创作
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <LiveTelemetryHudPreview catalog={seasonCatalog} />
                  )}
                </aside>
              </div>

              {/* Hero Bottom 26-Covenant Emblem Pulse Strip */}
              <div className="wp-hero-cov-strip" aria-label="26 盟约快速体系直达">
                <span className="wp-cov-strip-label">26 盟约速查 · 点击直达对应阵容</span>
                <div className="wp-cov-strip-items">
                  {ALL_26_COVENANTS.map((name, idx) => {
                    const isCore = idx < ALL_CORE_COVENANT_NAMES.length;
                    const pulsing = pulsingCovSet.has(name);
                    return (
                      <button
                        key={name}
                        type="button"
                        className={`wp-cov-pulse-item${isCore ? ' is-core' : ' is-sub'}${pulsing ? ' is-pulsing' : ''}`}
                        title={isCore ? `进入广场筛选核心盟约：${name}` : `进入广场搜索附加盟约：${name}`}
                        onClick={() => handleClickPulseCovenant(name)}
                      >
                        <CovenantEmblemSvg name={name} size={14} />
                        <span>{name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Full-Bleed Sponsor Appreciation Marquee Ribbon */}
            <PlazaSponsorMarquee afdianUrl={AFDIAN_URL} motionEnabled={motionEnabled} onSiteVisits={setSiteVisits} />

            <div className="wp-home-body">
              {/* 1. 5-Column Stats Ribbon */}
              <PlazaStatsRibbon catalog={seasonCatalog} totalCompsCount={sequenceCounts.seq1 > 0 ? sequenceCounts.seq1 : 57} />

              {/* 2. 5-Channel Features Showcase */}
              <PlazaFeaturesShowcase
                catalog={seasonCatalog}
                motionEnabled={motionEnabled}
                compsCount={sequenceCounts.seq1 > 0 ? sequenceCounts.seq1 : 57}
                onNavigate={navigate}
                onOpenImport={handleOpenImportFromShowcase}
                onOpenDownload={handleOpenDownloadFromShowcase}
                onOpenSampleComp={handleOpenSampleCompFromShowcase}
              />

              {/* 3. Spotlight Comps */}
              <section className="wp-section wp-reveal">
                <div className="wp-section-head">
                  <div>
                    <h2 className="wp-plate-heading">热门与分流派阵容速览</h2>
                  </div>
                  <div className="wp-section-tools">
                    <div className="d-tabs d-sequence-tabs" role="group" aria-label="速览版本序列">
                      {SEQUENCE_OPTIONS.map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={activeHomeSequence === opt.id}
                          onClick={() => setHeroSequenceManual(opt.id)}
                        >
                          <span>{opt.label}</span>
                          <small className="d-seq-badge">{opt.id === 'seq1' ? sequenceCounts.seq1 : sequenceCounts.seq0}</small>
                        </button>
                      ))}
                    </div>
                    <div className="d-tabs" role="tablist">
                      <button type="button" aria-pressed={homeSpotlightTab === 'hot'} onClick={() => setHomeSpotlightTab('hot')}>综合热门</button>
                      <button type="button" aria-pressed={homeSpotlightTab === 'easy'} onClick={() => setHomeSpotlightTab('easy')}>新手轮椅</button>
                      <button type="button" aria-pressed={homeSpotlightTab === 'mid'} onClick={() => setHomeSpotlightTab('mid')}>进阶公式</button>
                      <button type="button" aria-pressed={homeSpotlightTab === 'hard'} onClick={() => setHomeSpotlightTab('hard')}>高难上限</button>
                      {homeSeqPlazaCount > 0 && (
                        <button type="button" aria-pressed={homeSpotlightTab === 'community'} onClick={() => setHomeSpotlightTab('community')}>
                          玩家共创 ({homeSeqPlazaCount})
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="d-button d-small"
                      onClick={() => {
                        setSequence(activeHomeSequence);
                        navigate('/plaza', { resetScroll: true });
                      }}
                    >
                      全部 {activeHomeSequence === 'seq1' ? (sequenceCounts.seq1 || 57) : sequenceCounts.seq0} 套{activeHomeSequence === 'seq1' ? '序列 I ' : '序列 0 '}阵容 <ArrowRight size={12} />
                    </button>
                  </div>
                </div>
                <div className="wp-grid">
                  {homeSpotlightComps.map((ev, idx) => (
                    <WebCompCard
                      key={ev.comp.id}
                      evaluation={ev}
                      rankIndex={idx}
                      banState={banState}
                      catalog={seasonCatalog ?? HOME_FALLBACK_CATALOG}
                      isFavorite={mergedFavorites.has(ev.comp.id)}
                      onToggleFavorite={handleToggleFavorite}
                      onCopyShareCode={c => void handleCopyShareCode(c)}
                      onDeleteLocal={handleDeleteLocalLineup}
                      onSelect={handleSelectComp}
                    />
                  ))}
                  {!homeSpotlightComps.length && (
                    <div className="d-panel wp-empty">
                      <p>当前筛选下「{activeHomeSequence === 'seq1' ? '序列 I' : '序列 0'}」暂无匹配阵容。</p>
                      <div className="d-inline">
                        {activeHomeSequence === 'seq1' && (
                          <button type="button" className="d-button d-small" onClick={() => setHeroSequenceManual('seq0')}>
                            查看序列 0 历史经典阵容 ({sequenceCounts.seq0} 套)
                          </button>
                        )}
                        {isDesktopViewport && (
                          <button type="button" className="d-button d-primary d-small" onClick={handleOpenWorkshopWithDefaultTemplate}>
                            <Sparkles size={13} />套用官方默认模板创作序列 I 阵容
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* 4. Encyclopedia Quick-Access Cards */}
              <section className="wp-section wp-reveal">
                <div className="wp-section-head">
                  <div>
                    <h2 className="wp-plate-heading">卫戍协议图鉴直达</h2>
                  </div>
                  <button type="button" className="d-button d-small" onClick={() => navigate('/wiki?tab=operators')}>
                    打开完整百科 <ArrowRight size={12} />
                  </button>
                </div>

                <div className="wp-wiki-grid">
                  <button type="button" className="wp-wiki-entry" onClick={() => navigate('/wiki?tab=operators')}>
                    <div className="wp-wiki-entry-top">
                      <span className="wp-feature-icon is-gold"><Users size={19} /></span>
                      <div>
                        <strong>干员图鉴</strong>
                        <small>{activeOperatorsCount} 名干员 · 普通/精锐对比与技能</small>
                      </div>
                    </div>
                    <div className="wp-wiki-thumbs">
                      {(['诗怀雅', '维什戴尔', '玛恩纳', '莫菲丝'] as const).map(name => (
                        <OperatorAvatar key={name} name={name} size="sm" showName={false} showTier={false} />
                      ))}
                    </div>
                  </button>

                  <button type="button" className="wp-wiki-entry" onClick={() => navigate('/wiki?tab=weapons')}>
                    <div className="wp-wiki-entry-top">
                      <span className="wp-feature-icon is-cyan"><Swords size={19} /></span>
                      <div>
                        <strong>装备与转职</strong>
                        <small>{seasonCatalog ? seasonCatalog.equips.length : HOME_CATALOG_SUMMARY.equipsCount} 件装备 · {TRANSFER_ITEM_RECIPES.length} 条转职合成公式</small>
                      </div>
                    </div>
                    <div className="wp-wiki-thumbs">
                      {(seasonCatalog?.equips ?? HOME_CATALOG_SUMMARY.previewEquips).slice(0, 4).map(eq => (
                        <EquipIcon key={eq.id} trapId={eq.trapId} name={eq.name} size={32} />
                      ))}
                    </div>
                  </button>

                  <button type="button" className="wp-wiki-entry" onClick={() => navigate('/wiki?tab=strategies')}>
                    <div className="wp-wiki-entry-top">
                      <span className="wp-feature-icon is-emerald"><Crown size={19} /></span>
                      <div>
                        <strong>策略家图鉴</strong>
                        <small>{seasonCatalog ? seasonCatalog.strategists.length : HOME_CATALOG_SUMMARY.strategistsCount} 名策略家 · 开局机制与推荐流派</small>
                      </div>
                    </div>
                    <div className="wp-wiki-thumbs">
                      {(seasonCatalog?.strategists ?? HOME_CATALOG_SUMMARY.previewStrategists).slice(0, 4).map(s => (
                        <img
                          key={s.id}
                          src={s.image}
                          alt={s.name}
                          className="wp-wiki-strat-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                      ))}
                    </div>
                  </button>

                  <button type="button" className="wp-wiki-entry" onClick={() => navigate('/wiki?tab=bosses')}>
                    <div className="wp-wiki-entry-top">
                      <span className="wp-feature-icon is-violet"><Skull size={19} /></span>
                      <div>
                        <strong>首领数值档案</strong>
                        <small>{PACT_BOSS_COUNT} 名常规与隐秘首领 · 多档血量机制</small>
                      </div>
                    </div>
                    <div className="wp-wiki-thumbs is-scenes">
                      {(seasonCatalog?.maps ?? HOME_CATALOG_SUMMARY.previewMaps).filter(m => Boolean(m.imageUrl)).slice(0, 2).map(map => (
                        <img
                          key={map.id}
                          src={map.imageUrl}
                          alt={map.shortName || '官方战场'}
                          className="wp-wiki-scene-thumb"
                          loading="lazy"
                          decoding="async"
                        />
                      ))}
                    </div>
                  </button>
                </div>
              </section>

              {/* 5. Four-Terminal Product Matrix */}
              <PlazaProductMatrix />

              {/* 6. Release Baseline & Dual Download Channels */}
              <PlazaDownloadSection onCopied={notify} />
            </div>
          </main>
        )}

        {/* 2. PLAZA BROWSE PAGE (Keep-Alive) */}
        {isViewMounted('plaza') && (
          <main className="wp-main" hidden={route.view !== 'plaza'}>
            <section className="wp-plaza-banner">
              {heroBgUrl && <div className="wp-plaza-banner-bg" style={{ backgroundImage: `url(${heroBgUrl})` }} aria-hidden="true" />}
              <div className="wp-plaza-banner-inner">
                <div>
                  <h1>开放阵容广场</h1>
                  <p>切换序列 I / 序列 0 版本库、按核心阵营快筛，或模拟本局 Ban 选实时重排最稳可玩路线</p>
                </div>
                <div className="wp-hero-cta">
                  <button
                    type="button"
                    className={`d-button d-small${totalBanCount > 0 ? ' is-pinned' : ''}`}
                    aria-expanded={banPanelOpen}
                    onClick={() => setBanPanelOpen(v => !v)}
                  >
                    <Ban size={13} />
                    <span>本局 Ban 选模拟 ({totalBanCount})</span>
                  </button>
                  {isDesktopViewport && (
                    <button type="button" className="d-button d-primary d-small" onClick={() => navigate('/workshop')}>
                      <Plus size={13} />创作并发布新阵容
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* 10 Core Covenant Visual Faction Filter Strip */}
            <section className="wp-faction-strip d-panel" aria-label="核心阵营体系快筛">
              <button
                type="button"
                className={`wp-faction-pill${coreCovFilter === '' ? ' is-active' : ''}`}
                aria-pressed={coreCovFilter === ''}
                onClick={() => setCoreCovFilter('')}
              >
                <Compass size={15} />
                <span>全部体系</span>
                <small>{plazaSeqEvaluations.length}</small>
              </button>
              {ALL_CORE_COVENANT_NAMES.map(cov => {
                const active = coreCovFilter === cov;
                const banned = banState.bannedCovenants.includes(cov);
                const count = coreCovCounts.get(cov) ?? 0;
                return (
                  <button
                    key={cov}
                    type="button"
                    className={`wp-faction-pill${active ? ' is-active' : ''}${banned ? ' is-banned' : ''}`}
                    aria-pressed={active}
                    title={banned ? `${cov}（本局已 Ban）` : `只看包含 ${cov} 的阵容`}
                    onClick={() => setCoreCovFilter(prev => (prev === cov ? '' : cov))}
                  >
                    <CovenantEmblemSvg name={cov} size={15} />
                    <span>{cov}</span>
                    <small>{count}</small>
                  </button>
                );
              })}
            </section>

            {/* Ban Simulation Drawer */}
            {(banPanelOpen || totalBanCount > 0) && (
              <section className="wp-ban-bar d-panel">
                <div className="wp-ban-bar-head">
                  <strong style={{ fontSize: 13, textWrap: 'balance' }}>本局禁选</strong>
                  {confirmBans}
                  {totalBanCount > 0 && (
                    <div className="wp-active-bans">
                      {banState.bannedCovenants.map(name => (
                        <button key={name} type="button" className="wp-emblem-chip is-banned" onClick={() => handleToggleBan(name)}>
                          <CovenantEmblemSvg name={name} size={13} />
                          <span>{name}</span>
                          <X size={11} />
                        </button>
                      ))}
                      <button type="button" className="d-text-button" onClick={() => setBanState({ bannedCovenants: [], bannedOperators: [], confirmed: false })}>
                        清空 Ban 选
                      </button>
                    </div>
                  )}
                  <button type="button" className="d-text-button" style={{ marginLeft: 'auto' }} onClick={() => setBanPanelOpen(v => !v)}>
                    {banPanelOpen ? '收起盟约面板' : `展开全部 ${ALL_CORE_COVENANT_NAMES.length + ALL_SUB_COVENANT_NAMES.length} 盟约`}
                  </button>
                </div>
                <div className="wp-op-ban-fold">
                  <div className="wp-op-ban-bar">
                    {banState.bannedOperators.length > 0 ? (
                      <button
                        type="button"
                        className="wp-op-ban-toggle"
                        aria-expanded={opBanFoldOpen}
                        onClick={() => setOpBanFoldOpen(v => !v)}
                      >
                        <ChevronDown size={13} className={opBanFoldOpen ? 'is-open' : undefined} />
                        <span>本局禁用干员</span>
                        <strong>{banState.bannedOperators.length} 人</strong>
                        {classifiedBannedOps.independent.length > 0 && (
                          <em>· 独立/附加 {classifiedBannedOps.independent.length}</em>
                        )}
                      </button>
                    ) : (
                      <span className="wp-op-ban-label">
                        本局禁用干员 · 0 人（{plazaBanOperators.length} 名可禁常规干员，不含 2 名免禁特殊单位）
                      </span>
                    )}
                    <button
                      type="button"
                      className="d-text-button wp-op-ban-pick"
                      onClick={() => {
                        setOpBanScope(banState.bannedOperators.length > 0 ? 'banned' : 'all');
                        setOpBanModalOpen(true);
                      }}
                    >
                      {banState.bannedOperators.length > 0 ? `全部 ${plazaBanOperators.length}` : '选择干员'}
                    </button>
                  </div>
                  {opBanFoldOpen && banState.bannedOperators.length > 0 && (
                    <div className="wp-op-ban-inline">
                      {classifiedBannedOps.independent.map(name => (
                        <button
                          key={name}
                          type="button"
                          className="wp-op-ban-pill"
                          aria-label={`移除禁用干员 ${name}`}
                          onClick={() => handleToggleBanOperator(name)}
                        >
                          <OperatorAvatar name={name} size="sm" showName={false} showTier={false} />
                          <span>{name}</span>
                          <X size={11} />
                        </button>
                      ))}
                      {classifiedBannedOps.implied.length > 0 && (
                        <button
                          type="button"
                          className="wp-op-ban-implied"
                          onClick={() => {
                            setOpBanScope('banned');
                            setOpBanModalOpen(true);
                          }}
                        >
                          + 其余 {classifiedBannedOps.implied.length} 名核心盟约连带干员（点「全部」查看）
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {banPanelOpen && (
                  <div className="wp-ban-groups">
                    <div className="wp-ban-chips">
                      {ALL_CORE_COVENANT_NAMES.map(name => {
                        const active = banState.bannedCovenants.includes(name);
                        return (
                          <button
                            key={name}
                            type="button"
                            className={`wp-emblem-chip is-core${active ? ' is-banned' : ''}`}
                            aria-pressed={active}
                            onClick={() => handleToggleBan(name)}
                          >
                            <CovenantEmblemSvg name={name} size={14} />
                            <span>{name}</span>
                            {active && <Ban size={11} />}
                          </button>
                        );
                      })}
                    </div>
                    <div className="wp-ban-chips">
                      {ALL_SUB_COVENANT_NAMES.map(name => {
                        const active = banState.bannedCovenants.includes(name);
                        return (
                          <button
                            key={name}
                            type="button"
                            className={`wp-emblem-chip${active ? ' is-banned' : ''}`}
                            aria-pressed={active}
                            onClick={() => handleToggleBan(name)}
                          >
                            <CovenantEmblemSvg name={name} size={13} />
                            <span>{name}</span>
                            {active && <Ban size={10} />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Filters & Search Toolbar */}
            <section className={`wp-toolbar d-panel${mobileFiltersOpen ? ' is-filters-open' : ''}`}>
              <div className="wp-filter-row">
                <div className="wp-filter-left">
                  {/* Sequence I / Sequence 0 Switcher */}
                  <div className="d-tabs d-sequence-tabs" role="radiogroup" aria-label="版本序列筛选">
                    {SEQUENCE_OPTIONS.map(opt => {
                      const cnt = opt.id === 'seq1' ? sequenceCounts.seq1 : sequenceCounts.seq0;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={sequence === opt.id}
                          title={`${opt.label}（${opt.seasonLabel}）`}
                          onClick={() => {
                            setSequence(opt.id);
                            if (opt.id === 'seq0' && sourceFilter.tags[0] === 'online') {
                              setSourceFilter(LOCAL_SOURCE_FILTER);
                            } else if (opt.id === 'seq1' && sourceFilter.tags[0] === 'local') {
                              setSourceFilter(INITIAL_PLAZA_SOURCE_FILTER);
                            }
                          }}
                        >
                          <span>{opt.label}</span>
                          <small className="d-seq-badge">{opt.badge}</small>
                          <small className="wp-seq-count">({cnt})</small>
                        </button>
                      );
                    })}
                  </div>

                  {/* Exclusive 3-Mode Source Filter (aligned with desktop 83e9d2b) */}
                  <div className="d-tabs d-source-tabs" role="radiogroup" aria-label="来源筛选">
                    {SOURCE_FILTER_ITEMS.map(item => {
                      const cnt = item.id === 'local'
                        ? plazaSourceCounts.local
                        : item.id === 'online'
                          ? plazaSourceCounts.online
                          : plazaSourceCounts.favorite;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={!sourceFilter.all && sourceFilter.tags.includes(item.id)}
                          onClick={() => setSourceFilter(prev => toggleCompSourceFilter(prev, item.id))}
                        >
                          {item.label} ({cnt})
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="d-tabs" role="group" aria-label="难度筛选">
                  {['全部', '新手轮椅', '进阶公式', '高难上限'].map(d => (
                    <button key={d} type="button" aria-pressed={difficulty === d} onClick={() => setDifficulty(d)}>
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div className="wp-search-row">
                <label className="wp-search-box">
                  <Search size={14} />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="搜索阵容名、干员（如 砾 / 玛恩纳 / 火陈）、盟约或策略家…"
                  />
                  {searchQuery && (
                    <button type="button" className="d-text-button" aria-label="清除搜索" onClick={() => setSearchQuery('')}>
                      <X size={13} />
                    </button>
                  )}
                </label>

                <button
                  type="button"
                  className={`d-button d-small wp-mobile-filter-btn${mobileFiltersOpen ? ' is-open' : ''}${mobileSecondaryFilterActive ? ' is-active' : ''}`}
                  aria-expanded={mobileFiltersOpen}
                  aria-label="展开或收起版本、来源与难度筛选"
                  onClick={() => setMobileFiltersOpen(v => !v)}
                >
                  <SlidersHorizontal size={13} />
                  <span>筛选</span>
                  <em className="wp-mobile-filter-badge">{mobileFilterSummary}</em>
                  <ChevronDown size={12} className={mobileFiltersOpen ? 'is-open' : undefined} />
                </button>

                <div className="wp-sort-pills" role="group" aria-label="排序方式">
                  {SORT_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={sortMode === opt.id}
                      onClick={() => setSortMode(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  className="d-button d-small wp-refresh-btn"
                  disabled={syncing}
                  aria-label={syncing ? '正在同步阵容' : '刷新阵容广场'}
                  onClick={() => void refreshPlaza(false)}
                >
                  <RefreshCw size={12} className={syncing ? 'p-spin' : undefined} />
                  <span>{syncing ? '同步中' : '刷新'}</span>
                </button>
              </div>
            </section>

            <section className="wp-grid" aria-label="阵容广场列表">
              {syncError && !syncAlertDismissed && (filtered.length > 0 || (sourceFilter.all ? 'all' : sourceFilter.tags[0]) !== 'online') && (
                <div className="wp-sync-alert" role="status" aria-live="polite">
                  <div className="wp-sync-alert-copy" title={syncError}>
                    <WifiOff size={14} className="wp-sync-alert-icon" aria-hidden="true" />
                    <span>当前网络离线或同步暂不可用，正在展示内置阵容快照</span>
                  </div>
                  <div className="wp-sync-alert-actions">
                    <button
                      type="button"
                      className="d-button d-small wp-sync-retry-btn"
                      disabled={syncing}
                      onClick={() => void refreshPlaza(false)}
                    >
                      <RefreshCw size={12} className={syncing ? 'p-spin' : undefined} />
                      <span>{syncing ? '重试中…' : '重试同步'}</span>
                    </button>
                    <button
                      type="button"
                      className="wp-sync-close-btn"
                      aria-label="关闭离线提示"
                      title="关闭提示"
                      onClick={() => setSyncAlertDismissed(true)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              )}
              {visibleFiltered.map((ev, index) => (
                <WebCompCard
                  key={ev.comp.id}
                  evaluation={ev}
                  rankIndex={index}
                  banState={banState}
                  catalog={seasonCatalog ?? HOME_FALLBACK_CATALOG}
                  isFavorite={mergedFavorites.has(ev.comp.id)}
                  onToggleFavorite={handleToggleFavorite}
                  onCopyShareCode={c => void handleCopyShareCode(c)}
                  onDeleteLocal={handleDeleteLocalLineup}
                  onSelect={handleSelectComp}
                />
              ))}
              {hasMoreComps && (
                <div ref={loadMoreSentinelRef} className="wp-load-more-wrap">
                  <button
                    type="button"
                    className="d-button wp-load-more-btn"
                    onClick={() => setVisibleCompCount(prev => Math.min(filtered.length, prev + PLAZA_BATCH_SIZE))}
                  >
                    <span>加载更多阵容（已显示 {visibleFiltered.length} / {filtered.length} 套）</span>
                  </button>
                </div>
              )}
              {!filtered.length && (() => {
                const activeSourceTag = sourceFilter.all ? 'all' : sourceFilter.tags[0];
                const currentChannelPoolCount = activeSourceTag === 'online'
                  ? plazaSourceCounts.online
                  : activeSourceTag === 'local'
                    ? plazaSourceCounts.local
                    : activeSourceTag === 'favorite'
                      ? plazaSourceCounts.favorite
                      : plazaSourceCounts.all;
                const channelLabel = activeSourceTag === 'online'
                  ? '线上共创'
                  : activeSourceTag === 'local'
                    ? '本地与内置'
                    : activeSourceTag === 'favorite'
                      ? '我的收藏'
                      : '全部通道';
                const hasNarrowFilters = Boolean(
                  searchQuery.trim() || deferredSearchQuery.trim() || coreCovFilter || difficulty !== '全部',
                );
                const clearNarrowFilters = () => {
                  setCoreCovFilter('');
                  setDifficulty('全部');
                  setSearchQuery('');
                };

                if (activeSourceTag === 'online' && syncError) {
                  return sequence === 'seq1' ? (
                    <div className="d-panel wp-empty wp-empty-seq1 is-error" role="alert">
                      <strong>无法连接社区广场，暂未拉取到序列 I 线上阵容</strong>
                      <p>{syncError}</p>
                      <div className="d-inline" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button
                          type="button"
                          className="d-button d-primary d-small"
                          disabled={syncing}
                          onClick={() => void refreshPlaza(false)}
                        >
                          <RefreshCw size={13} className={syncing ? 'p-spin' : undefined} />
                          <span>{syncing ? '正在重连…' : '重试同步'}</span>
                        </button>
                        <button
                          type="button"
                          className="d-button d-small"
                          onClick={() => {
                            setSequence('seq0');
                            setSourceFilter(LOCAL_SOURCE_FILTER);
                          }}
                        >
                          查看序列 0 历史经典阵容 ({sequenceCounts.seq0} 套)
                        </button>
                        {isDesktopViewport && (
                          <button
                            type="button"
                            className="d-button d-small"
                            onClick={handleOpenWorkshopWithDefaultTemplate}
                          >
                            <Sparkles size={13} />套用官方默认模板创作序列 I 阵容
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="d-panel wp-empty is-error" role="alert">
                      <strong>无法连接社区广场</strong>
                      <p>{syncError}</p>
                      <div className="d-inline">
                        <button
                          type="button"
                          className="d-button d-primary d-small"
                          disabled={syncing}
                          onClick={() => void refreshPlaza(false)}
                        >
                          <RefreshCw size={13} className={syncing ? 'p-spin' : undefined} />
                          <span>{syncing ? '正在重连…' : '重试同步'}</span>
                        </button>
                        <button
                          type="button"
                          className="d-button d-small"
                          onClick={() => setSourceFilter(LOCAL_SOURCE_FILTER)}
                        >
                          切回序列 0 本地与内置 ({plazaSourceCounts.local} 套)
                        </button>
                      </div>
                    </div>
                  );
                }

                if (currentChannelPoolCount > 0) {
                  return (
                    <div className="d-panel wp-empty wp-empty-seq1">
                      <strong>
                        {`${sequence === 'seq1' ? '序列 I' : '序列 0'} · ${channelLabel}未找到匹配阵容`}
                      </strong>
                      <p>
                        当前通道共有 {currentChannelPoolCount} 套阵容，未命中当前搜索词或筛选条件；可清空搜索词、重置难度或放宽盟约筛选重试。
                      </p>
                      <div className="d-inline" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button
                          type="button"
                          className="d-button d-primary d-small"
                          onClick={clearNarrowFilters}
                        >
                          清空筛选
                        </button>
                        {sequence === 'seq1' && sequenceCounts.seq0 > 0 && (
                          <button
                            type="button"
                            className="d-button d-small"
                            onClick={() => {
                              setSequence('seq0');
                              setSourceFilter(LOCAL_SOURCE_FILTER);
                            }}
                          >
                            查看序列 0 历史经典阵容 ({sequenceCounts.seq0} 套)
                          </button>
                        )}
                        {isDesktopViewport && (
                          <button type="button" className="d-button d-small" onClick={() => navigate('/workshop')}>
                            <Plus size={13} />去在线配阵创作新阵容
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }

                if (sequence === 'seq1') {
                  return (
                    <div className="d-panel wp-empty wp-empty-seq1">
                      <strong>
                        {activeSourceTag === 'online'
                          ? '序列 I 线上社区暂无已收录阵容'
                          : activeSourceTag === 'favorite'
                            ? '序列 I 尚未收藏任何阵容'
                            : '当前「序列 I」本地暂无该版本阵容'}
                      </strong>
                      <p>
                        {activeSourceTag === 'online'
                          ? `旧版 ${sequenceCounts.seq0} 套官方公式与经典阵容已归档至「序列 0」；你可以切回「序列 0」查阅经典阵容，或基于官方「默认模板」直接创作序列 I 新版阵容。`
                          : activeSourceTag === 'favorite'
                            ? '在阵容卡片或详情页点击「☆ 收藏」即可归档常用路线；你也可以先切回「线上共创」或「序列 0」浏览推荐阵容。'
                            : `旧版 ${sequenceCounts.seq0} 套官方公式与经典阵容已归档至「序列 0」；你可以切回「线上共创」或「序列 0」查阅，也可基于官方「默认模板」直接创作序列 I 新版阵容。`}
                      </p>
                      <div className="d-inline" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                        {activeSourceTag !== 'online' && plazaSourceCounts.online > 0 && (
                          <button
                            type="button"
                            className="d-button d-primary d-small"
                            onClick={() => setSourceFilter(INITIAL_PLAZA_SOURCE_FILTER)}
                          >
                            查看序列 I 线上共创 ({plazaSourceCounts.online} 套)
                          </button>
                        )}
                        <button
                          type="button"
                          className="d-button d-small"
                          onClick={() => {
                            setSequence('seq0');
                            setSourceFilter(LOCAL_SOURCE_FILTER);
                          }}
                        >
                          查看序列 0 历史经典阵容 ({sequenceCounts.seq0} 套)
                        </button>
                        {isDesktopViewport && (
                          <button
                            type="button"
                            className="d-button d-primary d-small"
                            onClick={handleOpenWorkshopWithDefaultTemplate}
                          >
                            <Sparkles size={13} />套用官方默认模板创作序列 I 阵容
                          </button>
                        )}
                        {hasNarrowFilters && (
                          <button type="button" className="d-button d-small" onClick={clearNarrowFilters}>
                            清空筛选
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="d-panel wp-empty">
                    <strong>
                      {activeSourceTag === 'favorite' ? '序列 0 尚未收藏任何阵容' : `序列 0 · ${channelLabel}暂无阵容`}
                    </strong>
                    <p>
                      {activeSourceTag === 'favorite'
                        ? `可切回「本地与内置」浏览并收藏 ${plazaSourceCounts.local} 套序列 0 历史经典阵容。`
                        : `可切回「本地与内置」查阅 ${plazaSourceCounts.local} 套序列 0 官方公式与经典阵容。`}
                    </p>
                    <div className="d-inline" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                      {activeSourceTag !== 'local' && (
                        <button
                          type="button"
                          className="d-button d-primary d-small"
                          onClick={() => setSourceFilter(LOCAL_SOURCE_FILTER)}
                        >
                          切回序列 0 本地与内置 ({plazaSourceCounts.local} 套)
                        </button>
                      )}
                      {hasNarrowFilters && (
                        <button type="button" className="d-button d-small" onClick={clearNarrowFilters}>
                          清空筛选
                        </button>
                      )}
                      {isDesktopViewport && (
                        <button type="button" className="d-button d-small" onClick={() => navigate('/workshop')}>
                          <Plus size={13} />去在线配阵创作新阵容
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </section>
          </main>
        )}

        {/* 3. WEB-NATIVE COMP DETAIL / FOLLOW-ALONG */}
        {route.view === 'comp' && (
          <main className="wp-detail-wrap">
            {!activeComp || !seasonCatalog ? (
              <div className="d-panel wp-empty">
                <p>正在加载阵容详情，或该阵容已被下架…</p>
                <button type="button" className="d-button d-small" onClick={() => navigate('/plaza')}>返回阵容广场</button>
              </div>
            ) : (
              <PlazaChunkBoundary label="阵容详情页">
                <Suspense fallback={<div className="d-panel wp-empty">正在加载阵容详情…</div>}>
                  <WebCompDetailView
                    comp={activeComp}
                    bans={banState}
                    catalog={seasonCatalog}
                    round={currentRound}
                    onRound={setCurrentRound}
                    onBack={() => navigate('/plaza', { restoreScroll: true })}
                    onOpenImage={(url, title) => setLightboxImage({ url, title })}
                    customMapPositions={allMapPositions[activeComp.id]}
                    onCopyShareCode={() => void handleCopyShareCode(activeComp)}
                    onCloneToWorkshop={() => void handleCloneToWorkshop(activeComp)}
                    onEditWorkshop={
                      activeComp.id.startsWith('workshop-')
                        ? () => handleEditLocalDraft(activeComp.id)
                        : undefined
                    }
                    isDesktopViewport={isDesktopViewport}
                    isFavorite={mergedFavorites.has(activeComp.id)}
                    onToggleFavorite={() => handleToggleFavorite(activeComp.id)}
                    isLiked={likedSet.has(activeComp.cloudCompId || activeComp.id)}
                    onToggleLike={() => handleToggleLike(activeComp.cloudCompId || activeComp.id)}
                    plazaSession={plazaSession}
                    onRequireAuth={handleRequireAuth}
                    onCommentCountChange={handleCommentCountChange}
                  />
                </Suspense>
              </PlazaChunkBoundary>
            )}
          </main>
        )}

        {/* 4. WEB-NATIVE SPLIT LINEUP BUILDER (/workshop, Keep-Alive) */}
        {isViewMounted('workshop') && (
          <main className="wp-workshop-wrap" hidden={route.view !== 'workshop'}>
            {!isDesktopViewport ? (
              <div className="d-panel wp-desktop-only-gate">
                <Monitor size={34} />
                <h2>在线可视化配阵工坊仅开放电脑端浏览器</h2>
                <p>为了保证双栏干员/装备图鉴点选、多阶段编队、2.5D 官方战场站位与实时卡片预览体验，手机端暂仅支持查阵容、模拟 Ban 选、跟打与百科查阅。</p>
                <div className="d-inline">
                  <button type="button" className="d-button d-primary" onClick={() => navigate('/plaza')}>返回阵容广场</button>
                  <button type="button" className="d-button" onClick={() => setDownloadOpen(true)}>
                    <Download size={14} />下载客户端（夸克网盘 / QQ群）
                  </button>
                </div>
              </div>
            ) : (
              <PlazaChunkBoundary label="在线配阵工坊">
                <Suspense fallback={<div className="d-panel wp-empty">正在加载可视化配阵工坊…</div>}>
                  <WebLineupEditor
                    visible={route.view === 'workshop'}
                    savedLineups={savedLocalLineups}
                    onSavedLineupsChange={setSavedLocalLineups}
                    onGoToComp={handleSelectComp}
                    onOpenImage={handleOpenLightboxImage}
                    editRequest={effectiveWorkshopEditReq}
                    onEditRequestHandled={consumeWorkshopEditRequest}
                    plazaComps={plazaGuides}
                    plazaSession={plazaSession}
                    onRequireAuth={handleRequireAuth}
                    onPlazaCompPublished={handlePlazaCompPublished}
                    onPlazaCompDeleted={handlePlazaCompDeleted}
                  />
                </Suspense>
              </PlazaChunkBoundary>
            )}
          </main>
        )}

        {/* 5. WEB ENCYCLOPEDIA (/wiki, Keep-Alive) */}
        {isViewMounted('wiki') && (
          <main className="wp-wiki-wrap" hidden={route.view !== 'wiki'}>
            <PlazaChunkBoundary label="卫戍协议全资料图鉴">
              <Suspense fallback={<div className="d-panel wp-empty">正在加载卫戍协议全资料图鉴…</div>}>
                <div className="wp-wiki-frame">
                  <PactEncyclopediaHub
                    visible={route.view === 'wiki'}
                    activeTab={wikiTab}
                    onChangeTab={handleWikiTabChange}
                    selectedCompId=""
                    onSelectCompId={handleSelectComp}
                    bannedCovenants={banState.bannedCovenants}
                    selectedMapId={wikiMapId}
                    onSelectMapId={setWikiMapId}
                    stageMode={wikiStageMode}
                    onChangeStageMode={setWikiStageMode}
                    selectedPlacement={wikiPlacement}
                    onSelectPlacement={setWikiPlacement}
                    onOpenImage={handleOpenLightboxImage}
                  />
                </div>
              </Suspense>
            </PlazaChunkBoundary>
          </main>
        )}

        {/* 6. COMMUNITY BOARD & PRIVATE TICKETS (/board, Keep-Alive) */}
        {isViewMounted('board') && (
          <main className="wp-board-wrap" hidden={route.view !== 'board'}>
            <PlazaChunkBoundary label="共创留言板">
              <Suspense fallback={<div className="d-panel wp-empty">正在加载共创留言板…</div>}>
                <PlazaBoardView
                  privateEntry={route.view === 'board' && route.privateEntry}
                  plazaSession={plazaSession}
                  activeTheme={theme}
                  onRequireAuth={handleRequireAuth}
                  onOpenImage={handleOpenLightboxImage}
                  onNotify={notify}
                />
              </Suspense>
            </PlazaChunkBoundary>
          </main>
        )}

        {/* 7. GLOBAL ANONYMOUS META REPORT (/meta, Keep-Alive) */}
        {isViewMounted('meta') && (
          <main className="wp-meta-wrap" hidden={route.view !== 'meta'}>
            <PlazaChunkBoundary label="全服环境周报">
              <Suspense fallback={<div className="d-panel wp-empty">正在加载全服环境周报…</div>}>
                <PlazaMetaView
                  sequence={sequence}
                  onChangeSequence={setSequence}
                  catalog={seasonCatalog}
                  onJumpToPlaza={handleJumpToPlazaFromMeta}
                  onOpenDownload={() => setDownloadOpen(true)}
                />
              </Suspense>
            </PlazaChunkBoundary>
          </main>
        )}
        {route.view === 'docs' && (
          <PlazaChunkBoundary label="使用手册">
            <Suspense fallback={<div className="wp-empty">正在加载使用手册…</div>}>
              <PlazaDocsView route={route} navigate={navigate} />
            </Suspense>
          </PlazaChunkBoundary>
        )}
      </div>

      {/* Back to Top Floating Button */}
      {showBackTop && (
        <button
          type="button"
          className="wp-back-top"
          aria-label="返回顶部"
          title="返回顶部"
          onClick={() => window.scrollTo({ top: 0, behavior: motionEnabled ? 'smooth' : 'auto' })}
        >
          <ArrowUp size={15} />
          <span>顶部</span>
        </button>
      )}

      <footer className="wp-footer">
        <div className="wp-footer-left">
          <span>PRTS Stronghold · 明日方舟《卫戍协议》开源战术辅助与社区阵容广场</span>
          <button type="button" className="d-text-button" onClick={() => setDownloadOpen(true)}>
            夸克网盘 / 官方 QQ 群 1042680905
          </button>
          <button type="button" className="d-text-button" onClick={() => setNoticeOpen(true)}>
            站点公告
          </button>
          <a
            className="d-text-button wp-footer-link"
            href="https://linux.do/"
            target="_blank"
            rel="noopener noreferrer"
          >
            友链：LINUX DO
          </a>
        </div>
        <span>青逝痕 Tenkinoko 制作 · 仅作玩家战术交流工具，非鹰角网络官方站点</span>
      </footer>

      {opBanModalOpen && (
        <DesktopDialog
          title={`本局禁用干员筛选（已禁 ${banState.bannedOperators.length} / ${plazaBanOperators.length}）`}
          onClose={() => setOpBanModalOpen(false)}
        >
          <div className="d-ban-op-modal wp-op-ban-modal">
            <p className="wp-op-ban-note">
              当前收录 {plazaBanOperators.length} 名可禁常规干员（不含 2 名免禁特殊单位），支持按名称、拼音、俗称或所属盟约筛选。
            </p>
            <div className="d-ban-op-modal-tools">
              <label className="d-ban-op-search">
                <Search size={13} />
                <input
                  type="search"
                  value={opBanQuery}
                  onChange={e => setOpBanQuery(e.target.value)}
                  placeholder="搜索干员名、拼音、黑话或所属盟约…"
                />
                {opBanQuery && (
                  <button type="button" className="d-text-button" aria-label="清除搜索" onClick={() => setOpBanQuery('')}>
                    <X size={12} />
                  </button>
                )}
              </label>
              <div className="d-ban-op-scope-tabs" role="tablist" aria-label="禁用干员范围">
                <button
                  type="button"
                  role="tab"
                  aria-selected={opBanScope === 'banned'}
                  onClick={() => setOpBanScope('banned')}
                >
                  已禁用 ({banState.bannedOperators.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={opBanScope === 'secondary'}
                  onClick={() => setOpBanScope('secondary')}
                >
                  纯附加 ({pureSecondaryOpCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={opBanScope === 'all'}
                  onClick={() => setOpBanScope('all')}
                >
                  全部 {plazaBanOperators.length}
                </button>
                {banState.bannedOperators.length > 0 && (
                  <button type="button" className="d-text-button" onClick={handleClearBannedOperators}>
                    清空禁用干员
                  </button>
                )}
              </div>
              {hasOpTierMeta && (
                <div className="d-ban-op-tier-row" role="group" aria-label="按等阶筛选">
                  {[
                    [0, '全阶'],
                    [1, 'I'],
                    [2, 'II'],
                    [3, 'III'],
                    [4, 'IV'],
                    [5, 'V'],
                    [6, 'VI'],
                  ].map(([tier, label]) => (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={opBanTier === tier}
                      onClick={() => setOpBanTier(tier as number)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="d-ban-operator-grid">
              {filteredModalBanOps.length > 0 ? filteredModalBanOps.map(op => {
                const active = bannedOpNormSet.has(normalizeBanOperatorName(op.name));
                return (
                  <button
                    key={op.charId || op.name}
                    type="button"
                    className={`d-ban-op-card${active ? ' is-banned' : ''}`}
                    aria-pressed={active}
                    onClick={() => handleToggleBanOperator(op.name)}
                  >
                    <OperatorAvatar name={op.name} size="sm" showName={false} showTier={false} />
                    <span className="d-ban-op-card-meta">
                      <strong>{op.name}</strong>
                      <small>{op.tier > 0 ? `${op.tier}阶 · ` : ''}{op.bonds.slice(0, 2).join('/') || '外援'}</small>
                    </span>
                    <span className="d-ban-op-card-tag">{active ? '已禁' : '可用'}</span>
                  </button>
                );
              }) : (
                <p className="d-ban-op-empty">
                  {opBanScope === 'banned' ? '尚未选择禁用干员，可切换至「纯附加」或「全部」搜索勾选。' : '没有符合当前筛选条件的干员。'}
                </p>
              )}
            </div>
          </div>
        </DesktopDialog>
      )}

      {importOpen && (
        <DesktopDialog title="导入分享码 / 阵容数据" onClose={closeImportDialog}>
          <p className="d-muted" style={{ margin: '0 0 8px' }}>
            粘贴群聊中的 13 字「PRTS#...」短分享码、离线分享码或导出数据，即可一键保存至本地阵容库并开始逐回合跟打。
          </p>
          <textarea
            className="w-textarea wp-share-textarea"
            rows={6}
            value={shareText}
            onChange={e => { setShareText(e.target.value); setShareError(''); setShareDuplicateId(null); }}
            placeholder="粘贴【PRTS阵容 · ...】PRTS#XXXXXXXX、离线码或导出数据"
          />
          {shareError && (
            <p
              role={shareDuplicateId ? 'status' : 'alert'}
              style={{ color: shareDuplicateId ? '#34d399' : '#ff9690', margin: '6px 0 0' }}
            >
              {shareError}
            </p>
          )}
          <div className="d-inline" style={{ marginTop: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button type="button" className="d-button" onClick={closeImportDialog}>
              取消
            </button>
            {shareDuplicateId && (
              <button
                type="button"
                className="d-button d-primary"
                onClick={() => {
                  const target = shareDuplicateId;
                  closeImportDialog();
                  navigate(`/comp/${encodeURIComponent(target)}`);
                }}
              >
                直接打开已存阵容
              </button>
            )}
            <button
              type="button"
              className={shareDuplicateId ? 'd-button' : 'd-button d-primary'}
              disabled={!shareText.trim() || shareBusy}
              onClick={() => void handleImportShareSubmit()}
            >
              {shareBusy ? '解析中…' : '导入并查看'}
            </button>
          </div>
        </DesktopDialog>
      )}

      {shareExportModal && (
        <DesktopDialog title="复制分享码" onClose={closeShareExportModal}>
          <p className="d-muted" style={{ margin: '0 0 8px' }}>
            {shareExportModal.mode === 'short'
              ? `当前环境限制自动写入剪贴板，已生成 13 字短分享码（${shareExportModal.code}）。请直接按 Ctrl+C（Mac 按 ⌘+C）或长按下方内容复制：`
              : '当前环境限制自动写入剪贴板，已生成 PRTS1 离线分享码。请直接按 Ctrl+C（Mac 按 ⌘+C）或长按下方内容复制：'}
          </p>
          <textarea
            ref={shareExportTextareaRef}
            className="w-textarea wp-share-textarea wp-share-textarea-readonly"
            rows={6}
            readOnly
            autoFocus
            aria-label="导出的阵容分享码"
            value={shareExportModal.message}
            onFocus={e => e.currentTarget.select()}
            onClick={e => e.currentTarget.select()}
          />
          {shareExportHint && (
            <p role="status" className="wp-share-export-hint">
              {shareExportHint}
            </p>
          )}
          <div className="d-inline" style={{ marginTop: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button type="button" className="d-button d-primary" onClick={handleSelectAllShareExport}>
              一键全选
            </button>
            <button type="button" className="d-button" onClick={closeShareExportModal}>
              关闭
            </button>
          </div>
        </DesktopDialog>
      )}

      {downloadOpen && (
        <Suspense fallback={null}>
          <ClientDownloadDialog
            open={downloadOpen}
            onClose={() => setDownloadOpen(false)}
            onCopied={notify}
          />
        </Suspense>
      )}

      {noticeOpen && (
        <PlazaAnnouncementDialog
          open={noticeOpen}
          isDesktopViewport={isDesktopViewport}
          onClose={() => setNoticeOpen(false)}
          onOpenWorkshop={() => {
            setNoticeOpen(false);
            navigate('/workshop');
          }}
          onOpenPlaza={() => {
            setNoticeOpen(false);
            navigate('/plaza');
          }}
          onOpenDownload={() => {
            setNoticeOpen(false);
            setDownloadOpen(true);
          }}
        />
      )}

      {lightboxImage && (
        <Suspense fallback={null}>
          <ImageLightboxModal
            initialUrl={lightboxImage.url}
            initialTitle={lightboxImage.title}
            onClose={() => setLightboxImage(null)}
          />
        </Suspense>
      )}

      {activityCenter.open && <PlazaChunkBoundary label="活动中心" onError={activityCenter.close}>
        <Suspense fallback={null}>
          <ActivityCenterModal center={activityCenter} onRequireAuth={handleRequireAuth} />
        </Suspense>
      </PlazaChunkBoundary>}
      {authModal.open && (
        <Suspense fallback={null}>
          <PlazaAuthModal
            open={authModal.open}
            session={plazaSession}
            hint={authModal.hint}
            onSessionChange={handlePlazaSessionChange}
            onClose={() => setAuthModal({ open: false })}
          />
        </Suspense>
      )}
    </div>
  );
}
