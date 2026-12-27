// 青逝痕 Tenkinoko 制作
import React, { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, ChevronDown, Crosshair, Download, Gift, Megaphone, MessageSquareWarning, PanelRight, Pin, Settings2, Smartphone, Unlock, User } from 'lucide-react';
import { useActivityCenter } from './shared/activityApi';
import { useAnnouncementCenter } from './shared/announcementApi';
import { HUD_CMD_STORAGE_KEY, isHudNewMatchAction } from './desktop/hudCommandBridge';
import type { SharedReportTab, SharedReportViewState } from './desktop/BattleReportsView';
import type { PreviewRoundFilter, ReportSeat } from './desktop/battleReportData';
import { PRODUCT_BRAND } from './brand/productBrand';
import { ExitApplicationMenuItem, WindowTitleBarControls } from './desktop/WindowTitleBarControls';
import {
  META_COMPS,
  OperatorPlacement,
  TACTICAL_MAPS,
  TacticalMapData,
} from './data/strongholdData';
import { CURRENT_SEQUENCE_ID, resolveCompSequence } from './data/seasonMeta';
import { MetaCompsView } from './components/MetaCompsView';
import type { PactReferenceTab } from './components/PactEncyclopediaHub';
import { ESCAPE_PRIORITY, useEscapeLayer } from './shared/escapeStack';
import {
  deletePlazaComp,
  fetchFeedbackTickets,
  fetchMe,
  loadStoredPlazaSession,
  PlazaApiError,
  saveStoredPlazaSession,
  votePlazaComp,
  type PlazaCompRecord,
  type PlazaSession,
} from './shared/plazaApi';
import {
  applyLocalPlazaCommentCount,
  applyLocalPlazaCompDelete,
  applyLocalPlazaCompUpsert,
  applyLocalPlazaVotePatch,
  buildPlazaGuidesAndMaps,
  clearPlazaVoteMutationIfCurrent,
  EMPTY_PLAZA_CACHE,
  loadCachedPlazaState,
  recordPlazaVoteMutation,
  saveCachedPlazaState,
  syncPlazaCacheIncremental,
  type PlazaCacheState,
} from './shared/plazaSyncStore';
import {
  applyManualGuideRound,
  catchUpGuideRoundOnExpand,
  decideBanSyncAction,
  deriveBanScanDisplay,
  reconcileLiveGuideRound,
  useBattleBanSync,
  type BanSyncSource,
  type CurrentGuideSyncState,
  type GuideStage,
} from './desktop/battleBanSync';
import { readBattleReport } from './desktop/battleReportData';
import {
  emulatorShortLabel,
  isEmulatorClientSource,
  readHudAutoPassthrough,
  reportWithPlayerNames,
  subscribeHudAutoPassthrough,
  updateLiveReport,
  writeHudAutoPassthrough,
  type ClientSource,
  type HudOverlayState,
  type LanSyncState,
  type MumuWindowBounds,
  type NpcapInstallState,
  type ReportFeed,
  type ReportRecords,
  type ReportStatus,
  type WindowLayoutMode,
  type WindowLayoutState,
} from './desktop/battleReports';
import { demoReport, type DemoScene } from './desktop/demo/battleReportFixture';
import { HotUpdateControl, type HotUpdateSummary } from './desktop/HotUpdateControl';
import { useReportPersistence } from './desktop/useReportPersistence';
import { useMetaTelemetryReporter } from './desktop/useMetaTelemetryReporter';
import { TelemetryPrivacyToggle } from './shared/TelemetryPrivacyToggle';
import { RenderModeSetting } from './desktop/RenderModeSetting';
import { getLanSyncMenuPresentation, LanSyncDialog } from './desktop/LanSyncDialog';
import { buildSlimCompSnapshot } from './mobile/webCompanionModel';
import { ShopTargetModal } from './desktop/ShopTargetModal';
import { buildDeckMatchKey, readPersistedWishlist } from './desktop/deckWishlistStorage';
import { buildLanPoolTargets, shopAlertExclusions } from './desktop/deckPoolAlerts';
import { effectiveShopBans, extractCanonicalEquipNamesFromTexts } from './desktop/shopTargetStore';
import { buildHudCompanionOverlayData } from './desktop/hudTelemetryViewModel';
import { useShopOverlayController } from './desktop/useShopOverlayController';
import { getActiveSeasonCatalog, subscribeSeasonCatalog } from './data/seasonCatalog';
import { workshopLineupToMetaCompGuide, type WorkshopLineup } from './desktop/lineupWorkshopModel';
import { deleteSavedWorkshopLineup, importSavedWorkshopLineup, loadSavedWorkshopLineups, upsertSavedWorkshopLineup } from './desktop/lineupWorkshopStorage';
import { migrateInlineLineupImages } from './desktop/lineupImageStore';
import { loadFavoriteCompIds, setFavoriteCompId } from './desktop/compFavorites';
import { useTacticalRadio } from './desktop/tacticalRadio';
import { applyDesktopTheme, readDesktopTheme, subscribeDesktopTheme, TERMINAL_THEMES, type DesktopThemeId } from './desktop/desktopTheme';
import {
  applyFontScale,
  applyFontScaleKeyboardEvent,
  FONT_SCALES,
  readFontScale,
  subscribeFontScale,
  type FontScaleId,
} from './shared/fontScale';
import { BanPickState, getRecommendedPaceForRound, normalizeBanOperatorName } from './utils/tacticalLogic';
import './desktop/desktop.css';
import './desktop/mumuDrawer.css';
import './desktop/lineupWorkshop.css';
import './desktop/closureTheme.css';
import './desktop/terminalThemes.css';

type PrimaryDomain = 'guide' | 'workshop' | 'reports' | 'reference' | 'fun';
type ReferenceTab = PactReferenceTab | 'transfers';

const desktopAPI = window.electronAPI;
const EMPTY_STRING_LIST: string[] = [];
const BattleReportsView = lazy(() => import('./desktop/BattleReportsView'));
const LineupWorkshopView = lazy(() => import('./desktop/LineupWorkshopView'));
const PactEncyclopediaHub = lazy(() => import('./components/PactEncyclopediaHub').then(m => ({ default: m.PactEncyclopediaHub })));
const FunToolsView = lazy(() => import('./desktop/FunToolsView').then(m => ({ default: m.FunToolsView })));
const MumuDrawerApp = lazy(() => import('./desktop/MumuDrawerApp'));
const ImageLightboxModal = lazy(() => import('./components/ImageLightboxModal').then(m => ({ default: m.ImageLightboxModal })));
const PlazaAuthModal = lazy(() => import('./components/PlazaAuthModal').then(m => ({ default: m.PlazaAuthModal })));
const ActivityCenterModal = lazy(() => import('./components/ActivityCenterModal'));
const AnnouncementCenterModal = lazy(() => import('./components/AnnouncementCenterModal'));
const FeedbackTicketModal = lazy(() => import('./components/FeedbackTicketModal').then(m => ({ default: m.FeedbackTicketModal })));

const prewarmedDomainChunks = new Set<PrimaryDomain>();
function prewarmDomainChunk(domain: PrimaryDomain): void {
  if (domain === 'guide' || prewarmedDomainChunks.has(domain)) return;
  prewarmedDomainChunks.add(domain);
  if (domain === 'workshop') {
    void import('./desktop/LineupWorkshopView').catch(() => { prewarmedDomainChunks.delete('workshop'); });
  } else if (domain === 'reports') {
    void import('./desktop/BattleReportsView').catch(() => { prewarmedDomainChunks.delete('reports'); });
  } else if (domain === 'reference') {
    void import('./components/PactEncyclopediaHub').catch(() => { prewarmedDomainChunks.delete('reference'); });
  } else if (domain === 'fun') {
    void import('./desktop/FunToolsView').catch(() => { prewarmedDomainChunks.delete('fun'); });
  }
}

function isSameHudCoreState(prev: HudOverlayState | null, next: HudOverlayState | null): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.open === next.open
    && prev.locked === next.locked
    && prev.scale === next.scale
    && prev.dock === next.dock
    && prev.leftMode === next.leftMode
    && prev.leftStyle === next.leftStyle
    && prev.alphaIndex === next.alphaIndex
    && prev.collapsed === next.collapsed
    && prev.drawerCollapsed === next.drawerCollapsed
    && prev.shortcutAvailable === next.shortcutAvailable
    && prev.shortcut === next.shortcut
  );
}

const DomainKeepAlivePanel = React.memo(
  function DomainKeepAlivePanel({
    active,
    className,
    children,
  }: {
    active: boolean;
    className?: string;
    children: React.ReactNode;
  }) {
    return <div className={className} hidden={!active}>{children}</div>;
  },
  (prev, next) => !prev.active && !next.active,
);

const mumuDemoParam = typeof window !== 'undefined'
  ? new URLSearchParams(window.location.search).get('mumu-demo')
  : null;
const isMumuDemo = mumuDemoParam !== null;
const isShopDemo = import.meta.env.DEV
  && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('shop-demo') === '1';
const mumuDemoScene: DemoScene = (
  mumuDemoParam === 'coop_boss'
  || mumuDemoParam === 'quick_r9'
  || mumuDemoParam === 'settled'
  || mumuDemoParam === 'assisting'
  || mumuDemoParam === 'opening'
  || mumuDemoParam === 'solo_dps'
  || mumuDemoParam === 'coop_elim'
) ? mumuDemoParam : 'coop_elim';

export default function App() {
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinPending, setPinPending] = useState(false);
  const [pinError, setPinError] = useState('');
  const toggleAlwaysOnTop = async () => {
    if (!desktopAPI || pinPending) return;
    setPinPending(true);
    setPinError('');
    try { setAlwaysOnTop(await desktopAPI.setAlwaysOnTop(!alwaysOnTop)); }
    catch { setPinError('置顶失败'); }
    finally { setPinPending(false); }
  };

  const [activeDomain, setActiveDomain] = useState<PrimaryDomain>('guide');
  const [pendingDomain, setPendingDomain] = useState<PrimaryDomain>('guide');
  const [hasOpenedReference, setHasOpenedReference] = useState(false);
  const [hasOpenedWorkshop, setHasOpenedWorkshop] = useState(false);
  const [hasOpenedReports, setHasOpenedReports] = useState(false);
  const [hasOpenedFun, setHasOpenedFun] = useState(false);
  const [referenceTab, setReferenceTab] = useState<PactReferenceTab>('operators');
  const [seasonCatalog, setSeasonCatalog] = useState(() => getActiveSeasonCatalog());
  useEffect(() => subscribeSeasonCatalog(() => setSeasonCatalog(getActiveSeasonCatalog())), []);
  const [savedWorkshopLineups, setSavedWorkshopLineups] = useState<WorkshopLineup[]>(() => loadSavedWorkshopLineups());
  const [favoriteCompIds, setFavoriteCompIds] = useState<string[]>(() => loadFavoriteCompIds());
  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const [authModalState, setAuthModalState] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [adminOpenTickets, setAdminOpenTickets] = useState(0);
  const [sysMenuOpen, setSysMenuOpen] = useState(false);
  const sysMenuRef = useRef<HTMLDivElement>(null);
  const [hotUpdateSignal, setHotUpdateSignal] = useState(0);
  const [hotUpdateSummary, setHotUpdateSummary] = useState<HotUpdateSummary | null>(null);
  const [desktopTheme, setDesktopTheme] = useState<DesktopThemeId>(readDesktopTheme);
  useEffect(() => subscribeDesktopTheme(setDesktopTheme), []);
  const setAppTheme = useCallback((next: DesktopThemeId) => {
    setDesktopTheme(applyDesktopTheme(next));
  }, []);
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const next = applyFontScaleKeyboardEvent(e);
      if (next) setFontScale(next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useEscapeLayer(sysMenuOpen, ESCAPE_PRIORITY.POPOVER, () => setSysMenuOpen(false));
  useEffect(() => {
    if (!sysMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (sysMenuRef.current && !sysMenuRef.current.contains(e.target as Node)) {
        setSysMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [sysMenuOpen]);
  useEffect(() => {
    if (!plazaSession?.token || !plazaSession.user?.isAdmin) {
      setAdminOpenTickets(0);
      return;
    }
    let cancelled = false;
    void fetchFeedbackTickets(plazaSession.token, { scope: 'all', status: 'open' })
      .then(res => { if (!cancelled) setAdminOpenTickets(res.openCount); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [plazaSession?.token, plazaSession?.user?.isAdmin]);
  const [plazaCache, setPlazaCache] = useState<PlazaCacheState>(EMPTY_PLAZA_CACHE);
  const [plazaSyncing, setPlazaSyncing] = useState(false);
  const [plazaSyncError, setPlazaSyncError] = useState<string | null>(null);
  const plazaSyncSeqRef = useRef(0);

  const openAuthModal = useCallback((hint?: string) => {
    setAuthModalState({ open: true, hint });
  }, []);

  const refreshPlaza = useCallback(async (forceFull = false, tokenOverride?: string | null) => {
    const seq = ++plazaSyncSeqRef.current;
    const token = tokenOverride !== undefined ? tokenOverride : plazaSession?.token;
    setPlazaSyncing(true);
    setPlazaSyncError(null);
    try {
      const next = await syncPlazaCacheIncremental({ token, forceFull });
      if (seq !== plazaSyncSeqRef.current) return;
      setPlazaCache(next);
      setPlazaSyncError(null);
    } catch (err) {
      if (seq !== plazaSyncSeqRef.current) return;
      setPlazaSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
    } finally {
      if (seq === plazaSyncSeqRef.current) {
        setPlazaSyncing(false);
      }
    }
  }, [plazaSession?.token]);

  const voteReqSeqRef = useRef<Map<string, number>>(new Map());
  const handlePlazaSessionChange = useCallback((next: PlazaSession | null) => {
    voteReqSeqRef.current.clear();
    setPlazaCache(prev => ({ ...prev, likedIds: [], favoritedIds: [] }));
    setPlazaSession(next);
    void refreshPlaza(true, next?.token ?? null);
  }, [refreshPlaza]);

  useEffect(() => {
    void migrateInlineLineupImages().then(changed => {
      if (changed > 0) setSavedWorkshopLineups(loadSavedWorkshopLineups());
    });
    let cancelled = false;
    void loadCachedPlazaState().then(cached => {
      if (cancelled || plazaSyncSeqRef.current !== 0) return;
      setPlazaCache(cached);
      const seq = ++plazaSyncSeqRef.current;
      setPlazaSyncing(true);
      void syncPlazaCacheIncremental({ token: loadStoredPlazaSession()?.token }).then(synced => {
        if (!cancelled && seq === plazaSyncSeqRef.current) {
          setPlazaCache(synced);
          setPlazaSyncError(null);
        }
      }).catch(err => {
        if (!cancelled && seq === plazaSyncSeqRef.current) {
          setPlazaSyncError(err instanceof Error && err.message ? err.message : '无法连接社区服务器，请检查网络或稍后重试');
        }
      }).finally(() => {
        if (!cancelled && seq === plazaSyncSeqRef.current) {
          setPlazaSyncing(false);
        }
      });
    });
    const stored = loadStoredPlazaSession();
    if (stored?.token) {
      void fetchMe(stored.token).then(user => {
        if (cancelled || loadStoredPlazaSession()?.token !== stored.token || !user?.id) return;
        const next: PlazaSession = { ...stored, user };
        saveStoredPlazaSession(next);
        setPlazaSession(next);
      }).catch(err => {
        if (cancelled || loadStoredPlazaSession()?.token !== stored.token) return;
        if (err instanceof PlazaApiError && err.status === 401) {
          saveStoredPlazaSession(null);
          handlePlazaSessionChange(null);
        }
      });
    }
    return () => { cancelled = true; };
  }, []);

  const mergedFavoriteIds = useMemo(() => {
    if (!plazaSession) return favoriteCompIds;
    return Array.from(new Set([...favoriteCompIds, ...plazaCache.favoritedIds]));
  }, [favoriteCompIds, plazaCache.favoritedIds, plazaSession]);

  const handleToggleFavoriteComp = useCallback((compId: string) => {
    const prevLocalHas = favoriteCompIds.includes(compId);
    const prevCloudHas = Boolean(plazaSession && plazaCache.favoritedIds.includes(compId));
    const currentlyFavorited = plazaSession ? (prevLocalHas || prevCloudHas) : prevLocalHas;
    const desiredActive = !currentlyFavorited;

    setFavoriteCompIds(setFavoriteCompId(compId, desiredActive));
    if (!plazaSession?.token || compId.startsWith('workshop-')) return;

    const reqKey = `fav:${compId}`;
    const mutSeq = recordPlazaVoteMutation(compId, 'favorite', desiredActive);
    voteReqSeqRef.current.set(reqKey, mutSeq);
    const prevFavCount = plazaCache.itemsById[compId]?.favoriteCount;

    setPlazaCache(prev => {
      const existing = prev.itemsById[compId];
      const nextFavCount = existing && prevCloudHas !== desiredActive
        ? Math.max(0, existing.favoriteCount + (desiredActive ? 1 : -1))
        : existing?.favoriteCount;
      const next = applyLocalPlazaVotePatch(prev, compId, {
        kind: 'favorite',
        active: desiredActive,
        favoriteCount: nextFavCount,
      });
      void saveCachedPlazaState(next);
      return next;
    });

    if (plazaCache.lastSyncAt !== '' && prevCloudHas === desiredActive) {
      return;
    }

    void votePlazaComp(plazaSession.token, compId, 'favorite', desiredActive).then(res => {
      if (voteReqSeqRef.current.get(reqKey) !== mutSeq) return;
      if (res.active !== desiredActive) {
        recordPlazaVoteMutation(compId, 'favorite', res.active);
      }
      setFavoriteCompIds(setFavoriteCompId(compId, res.active));
      setPlazaCache(prev => {
        const next = applyLocalPlazaVotePatch(prev, compId, {
          kind: 'favorite',
          active: res.active,
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
        void saveCachedPlazaState(next);
        return next;
      });
    }).catch(err => {
      if (voteReqSeqRef.current.get(reqKey) !== mutSeq) return;
      clearPlazaVoteMutationIfCurrent(compId, 'favorite', mutSeq);
      setFavoriteCompIds(setFavoriteCompId(compId, prevLocalHas));
      setPlazaCache(prev => {
        const next = applyLocalPlazaVotePatch(prev, compId, {
          kind: 'favorite',
          active: prevCloudHas,
          favoriteCount: prevFavCount,
        });
        void saveCachedPlazaState(next);
        return next;
      });
      if (err instanceof PlazaApiError && err.status === 401) {
        saveStoredPlazaSession(null);
        handlePlazaSessionChange(null);
        openAuthModal('登录已过期，请重新登录后同步收藏');
      }
    });
  }, [favoriteCompIds, handlePlazaSessionChange, openAuthModal, plazaCache.favoritedIds, plazaCache.itemsById, plazaCache.lastSyncAt, plazaSession]);

  const handleToggleLikeComp = useCallback((compId: string) => {
    if (!plazaSession?.token) {
      openAuthModal('登录社区账号后即可为阵容点赞');
      return;
    }
    if (compId.startsWith('workshop-')) return;
    const desiredLike = !plazaCache.likedIds.includes(compId);
    const reqKey = `like:${compId}`;
    const mutSeq = recordPlazaVoteMutation(compId, 'upvote', desiredLike);
    voteReqSeqRef.current.set(reqKey, mutSeq);

    void votePlazaComp(plazaSession.token, compId, 'upvote', desiredLike).then(res => {
      if (voteReqSeqRef.current.get(reqKey) !== mutSeq) return;
      if (res.active !== desiredLike) {
        recordPlazaVoteMutation(compId, 'upvote', res.active);
      }
      setPlazaCache(prev => {
        const next = applyLocalPlazaVotePatch(prev, compId, {
          kind: 'upvote',
          active: res.active,
          likeCount: res.likeCount,
          favoriteCount: res.favoriteCount,
        });
        void saveCachedPlazaState(next);
        return next;
      });
    }).catch(err => {
      if (voteReqSeqRef.current.get(reqKey) !== mutSeq) return;
      clearPlazaVoteMutationIfCurrent(compId, 'upvote', mutSeq);
      if (err instanceof PlazaApiError && err.status === 401) {
        saveStoredPlazaSession(null);
        handlePlazaSessionChange(null);
        openAuthModal('登录已过期，请重新登录后点赞');
      }
    });
  }, [handlePlazaSessionChange, openAuthModal, plazaCache.likedIds, plazaSession?.token]);

  const handleCommentCountChange = useCallback((compId: string, count: number) => {
    setPlazaCache(prev => {
      const next = applyLocalPlazaCommentCount(prev, compId, count);
      if (next !== prev) void saveCachedPlazaState(next);
      return next;
    });
  }, []);

  const handlePlazaCompPublished = useCallback((item: PlazaCompRecord) => {
    setPlazaCache(prev => {
      const next = applyLocalPlazaCompUpsert(prev, item);
      void saveCachedPlazaState(next);
      return next;
    });
  }, []);

  const handlePlazaCompDeleted = useCallback((compId: string) => {
    setPlazaCache(prev => {
      const next = applyLocalPlazaCompDelete(prev, compId);
      void saveCachedPlazaState(next);
      return next;
    });
  }, []);
  const handleImportShareLineup = useCallback((lineup: WorkshopLineup): { ok: boolean; duplicate: boolean; lineupId?: string } => {
    const res = importSavedWorkshopLineup(lineup);
    if (!res.ok) return { ok: false, duplicate: false };
    if (!res.duplicate) {
      setSavedWorkshopLineups(loadSavedWorkshopLineups());
    }
    setSelectedCompId(res.lineup.id.startsWith('workshop-') ? res.lineup.id : `workshop-${res.lineup.id}`);
    return { ok: true, duplicate: res.duplicate, lineupId: res.lineup.id };
  }, []);
  const handleDeleteLocalLineup = useCallback((compId: string) => {
    const bareId = compId.replace(/^workshop-/, '');
    const current = loadSavedWorkshopLineups();
    const target = current.find(item => item.id === compId || item.id === bareId || `workshop-${item.id}` === compId);
    if (!target) return;
    if (deleteSavedWorkshopLineup(target.id)) {
      setSavedWorkshopLineups(loadSavedWorkshopLineups());
      setSelectedCompId(prev => {
        if (prev === compId || prev === target.id || prev === `workshop-${target.id}`) {
          setGuideStage('picker');
          return '';
        }
        return prev;
      });
    }
  }, []);
  const handleDeleteOnlineComp = useCallback(async (compId: string) => {
    if (!plazaSession?.token) {
      openAuthModal('请先登录原发布账号或管理员账号后再下架线上阵容');
      throw new Error('请先登录社区账号');
    }
    await deletePlazaComp(plazaSession.token, compId);
    handlePlazaCompDeleted(compId);
    const localList = loadSavedWorkshopLineups();
    let changed = false;
    for (const item of localList) {
      if (item.cloudCompId === compId) {
        const unlinked = { ...item };
        delete unlinked.cloudCompId;
        if (upsertSavedWorkshopLineup(unlinked)) changed = true;
      }
    }
    if (changed) setSavedWorkshopLineups(loadSavedWorkshopLineups());
    setSelectedCompId(prev => {
      if (prev === compId) {
        setGuideStage('picker');
        return '';
      }
      return prev;
    });
  }, [handlePlazaCompDeleted, openAuthModal, plazaSession?.token]);
  const [workshopEditRequest, setWorkshopEditRequest] = useState<{ lineupId?: string; lineup?: WorkshopLineup; useDefaultTemplate?: boolean; nonce: number } | null>(null);
  const switchDomain = useCallback((next: PrimaryDomain) => {
    prewarmDomainChunk(next);
    setPendingDomain(next);
    startTransition(() => {
      if (next === 'reference') setHasOpenedReference(true);
      if (next === 'workshop') setHasOpenedWorkshop(true);
      if (next === 'reports') setHasOpenedReports(true);
      if (next === 'fun') setHasOpenedFun(true);
      setActiveDomain(next);
    });
  }, []);
  const handleOpenImage = useCallback((url: string, title: string) => {
    setLightboxImage({ url, title });
  }, []);
  const [selectedMapId, setSelectedMapId] = useState<string>(TACTICAL_MAPS[0].id);
  const [stageMode, setStageMode] = useState<'道中' | 'Boss战'>('Boss战');

  // Shared game companion state across views (empty string = unlocked; defaults strictly to Sequence I when resolving activeComp)
  const [selectedCompId, setSelectedCompId] = useState<string>('');
  const [currentRound, setCurrentRound] = useState<number>(1);
  const [autoFollowRound, setAutoFollowRound] = useState<boolean>(true);
  const [banState, setBanState] = useState<BanPickState>({ bannedCovenants: [], bannedOperators: [], confirmed: false });
  const manualBanDiffRef = useRef<{
    addedOperators: Map<string, string>;
    removedOperators: Set<string>;
    addedCovenants: Set<string>;
    removedCovenants: Set<string>;
  }>({
    addedOperators: new Map(),
    removedOperators: new Set(),
    addedCovenants: new Set(),
    removedCovenants: new Set(),
  });
  const clearManualBanDiff = useCallback(() => {
    manualBanDiffRef.current.addedOperators.clear();
    manualBanDiffRef.current.removedOperators.clear();
    manualBanDiffRef.current.addedCovenants.clear();
    manualBanDiffRef.current.removedCovenants.clear();
  }, []);
  const handleManualBanStateChange = useCallback<React.Dispatch<React.SetStateAction<BanPickState>>>(updater => {
    setBanState(prev => {
      const next = { ...(typeof updater === 'function' ? updater(prev) : updater), confirmed: false };
      const diff = manualBanDiffRef.current;
      const prevCovSet = new Set(prev.bannedCovenants);
      const nextCovSet = new Set(next.bannedCovenants);
      for (const c of nextCovSet) {
        if (!prevCovSet.has(c)) {
          diff.addedCovenants.add(c);
          diff.removedCovenants.delete(c);
        }
      }
      for (const c of prevCovSet) {
        if (!nextCovSet.has(c)) {
          diff.removedCovenants.add(c);
          diff.addedCovenants.delete(c);
        }
      }
      const prevOpMap = new Map<string, string>();
      for (const op of prev.bannedOperators) {
        const k = normalizeBanOperatorName(op) || op;
        if (k) prevOpMap.set(k, op);
      }
      const nextOpMap = new Map<string, string>();
      for (const op of next.bannedOperators) {
        const k = normalizeBanOperatorName(op) || op;
        if (k) nextOpMap.set(k, op);
      }
      for (const [k, raw] of nextOpMap) {
        if (!prevOpMap.has(k)) {
          diff.addedOperators.set(k, raw);
          diff.removedOperators.delete(k);
        }
      }
      for (const k of prevOpMap.keys()) {
        if (!nextOpMap.has(k)) {
          diff.removedOperators.add(k);
          diff.addedOperators.delete(k);
        }
      }
      guideSyncRef.current = { ...guideSyncRef.current, banState: next };
      return next;
    });
  }, []);
  const [guideStage, setGuideStage] = useState<GuideStage>('picker');
  const [matchSyncId, setMatchSyncId] = useState('');
  const [matchSyncSource, setMatchSyncSource] = useState<BanSyncSource | null>(null);
  const manualCompPreselectedRef = useRef(false);
  const banSyncStateRef = useRef<{ syncSource: 'packet' | 'ocr' | null; liveRound: number | null }>({
    syncSource: null,
    liveRound: null,
  });
  const guideSyncRef = useRef<CurrentGuideSyncState>({
    matchSyncId,
    matchSyncSource,
    banState,
    currentRound,
    stage: guideStage,
  });
  useEffect(() => {
    guideSyncRef.current = {
      matchSyncId,
      matchSyncSource,
      banState,
      currentRound,
      stage: guideStage,
    };
  }, [matchSyncId, matchSyncSource, banState, currentRound, guideStage]);

  const [windowMode, setWindowMode] = useState<WindowLayoutMode>(isMumuDemo ? 'mumu-drawer' : 'wide');
  const announcements = useAnnouncementCenter('win', plazaSession, handlePlazaSessionChange, windowMode !== 'mumu-drawer');
  const activityCenter = useActivityCenter(plazaSession, handlePlazaSessionChange, windowMode !== 'mumu-drawer');
  const [sharedReportOpenedKey, setSharedReportOpenedKey] = useState<string | null>(null);
  const [sharedReportTab, setSharedReportTab] = useState<SharedReportTab>('rounds');
  const [sharedReportPerspective, setSharedReportPerspective] = useState<{ key: string; seat: ReportSeat } | null>(null);
  const [sharedReportBossFilter, setSharedReportBossFilter] = useState<{ key: string; round: number } | null>(null);
  const [sharedReportPreviewFilter, setSharedReportPreviewFilter] = useState<{ key: string; round: PreviewRoundFilter } | null>(null);
  const sharedReportView = useMemo<SharedReportViewState>(() => ({
    openedKey: sharedReportOpenedKey,
    setOpenedKey: setSharedReportOpenedKey,
    tab: sharedReportTab,
    setTab: setSharedReportTab,
    perspective: sharedReportPerspective,
    setPerspective: setSharedReportPerspective,
    bossFilter: sharedReportBossFilter,
    setBossFilter: setSharedReportBossFilter,
    previewFilter: sharedReportPreviewFilter,
    setPreviewFilter: setSharedReportPreviewFilter,
  }), [
    sharedReportBossFilter,
    sharedReportOpenedKey,
    sharedReportPerspective,
    sharedReportPreviewFilter,
    sharedReportTab,
  ]);
  const [hasOpenedMumuDrawer, setHasOpenedMumuDrawer] = useState<boolean>(isMumuDemo);
  useEffect(() => {
    if (windowMode === 'mumu-drawer') setHasOpenedMumuDrawer(true);
  }, [windowMode]);
  const [mumuPlacement, setMumuPlacement] = useState<'outside-right' | 'inside-right' | 'screen-right' | null>(
    isMumuDemo ? 'outside-right' : null,
  );
  const [clientSource, setClientSource] = useState<ClientSource>(isMumuDemo ? 'mumu' : 'none');
  const [mumuWindow, setMumuWindow] = useState<MumuWindowBounds | null>(null);
  const [reportStatus, setReportStatus] = useState<ReportStatus>(isMumuDemo ? 'listening' : 'starting');
  const [npcapInstalled, setNpcapInstalled] = useState<boolean | undefined>(isMumuDemo ? true : undefined);
  const [npcapInstall, setNpcapInstall] = useState<NpcapInstallState | undefined>(undefined);
  const [latestFeed, setLatestFeed] = useState<ReportFeed | null>(() => (
    isMumuDemo
      ? { status: 'listening', report: demoReport(mumuDemoScene), reportRun: 1, clientSource: 'mumu', npcapInstalled: true }
      : null
  ));
  const [records, setRecords] = useState<ReportRecords>(() => {
    if (!isMumuDemo) return { history: [] };
    try {
      const parsed = readBattleReport(demoReport(mumuDemoScene));
      return {
        live: { key: 'demo:mumu', report: parsed, label: 'MuMu 演示战报', seenAt: Date.now() },
        history: [],
      };
    } catch {
      return { history: [] };
    }
  });
  const reportStorage = useReportPersistence({ records, setRecords, disabled: isMumuDemo });
  useMetaTelemetryReporter({ records, disabled: isMumuDemo });

  useEffect(() => {
    if (isMumuDemo) return;
    const reportsApi = desktopAPI?.battleReports;
    if (!reportsApi) return;
    let changed = false;
    let mounted = true;
    let latestReport: unknown;
    let latestRun: number | undefined;
    let latestEnded: boolean | undefined;
    let prevStatus: ReportStatus | undefined;
    let prevClientSource: ClientSource | undefined;
    let prevNpcapInstalled: boolean | undefined;
    let prevTransport: ReportFeed['captureTransport'];
    let prevRestarting: boolean | undefined;
    let prevFailureReason: string | undefined;
    let prevMumuKey = '';
    const accept = (feed: ReportFeed) => {
      if (!mounted) return;
      const mumuKey = feed.mumuWindow
        ? `${feed.mumuWindow.x},${feed.mumuWindow.y},${feed.mumuWindow.width},${feed.mumuWindow.height}`
        : '';
      const metaChanged = latestEnded !== feed.reportEnded || prevStatus !== feed.status
        || prevClientSource !== feed.clientSource
        || prevNpcapInstalled !== feed.npcapInstalled
        || prevTransport !== feed.captureTransport
        || prevRestarting !== feed.restarting
        || prevFailureReason !== feed.failureReason
        || prevMumuKey !== mumuKey
        || feed.npcapInstall !== undefined;
      const reportChanged = latestReport !== feed.report || latestRun !== feed.reportRun;
      if (!metaChanged && !reportChanged) return;
      prevStatus = feed.status;
      latestEnded = feed.reportEnded;
      prevClientSource = feed.clientSource;
      prevNpcapInstalled = feed.npcapInstalled;
      prevTransport = feed.captureTransport;
      prevRestarting = feed.restarting;
      prevFailureReason = feed.failureReason;
      prevMumuKey = mumuKey;
      setLatestFeed(feed);
      setReportStatus(feed.status);
      if (feed.clientSource !== undefined) setClientSource(feed.clientSource);
      if (feed.mumuWindow !== undefined) setMumuWindow(feed.mumuWindow ?? null);
      if (feed.npcapInstalled !== undefined) setNpcapInstalled(feed.npcapInstalled);
      if (feed.npcapInstall !== undefined) setNpcapInstall(feed.npcapInstall);
      if (!reportChanged) return;
      latestReport = feed.report;
      latestRun = feed.reportRun;
      try {
        const parsed = feed.report === null ? null : readBattleReport(feed.report, { assumeCurrentSeason: true });
        setRecords(previous => updateLiveReport(previous, parsed, feed.reportRun, Date.now()));
      } catch {
        setReportStatus('incompatible');
      }
    };
    const remove = reportsApi.onState(feed => {
      changed = true;
      accept(feed);
    });
    void reportsApi.getState().then(feed => {
      if (mounted && !changed) accept(feed);
    }).catch(() => {
      if (mounted && !changed) {
        setReportStatus('failed');
        setLatestFeed({ status: 'failed', report: null, reportRun: 0 });
      }
    });
    return () => {
      mounted = false;
      remove();
    };
  }, []);

  useEffect(() => {
    if (isMumuDemo) return;
    const layoutApi = desktopAPI?.windowLayout;
    if (!layoutApi) return;
    let mounted = true;
    const applyLayout = (next: WindowLayoutState) => {
      if (!mounted) return;
      setWindowMode(next.mode);
      setAlwaysOnTop(next.alwaysOnTop);
      if (next.clientSource !== undefined) setClientSource(next.clientSource);
      if (next.mumuWindow !== undefined) setMumuWindow(next.mumuWindow ?? null);
      if (next.placement !== undefined) setMumuPlacement(next.placement ?? null);
    };
    const offLayout = layoutApi.onState?.(applyLayout);
    void layoutApi.getMode().then(applyLayout).catch(() => {});
    return () => {
      mounted = false;
      offLayout?.();
    };
  }, []);

  const { sync: banSync, resync: resyncBans, reset: resetBanSync, scanWindow, scanClipboard, acceptPreview } = useBattleBanSync(value => {
    const diff = manualBanDiffRef.current;
    const action = decideBanSyncAction(value, {
      ...guideSyncRef.current,
      preserveCompOnNewMatchPacket: manualCompPreselectedRef.current,
      manualAddedOperators: [...diff.addedOperators.values()],
      manualRemovedOperators: [...diff.removedOperators],
      manualAddedCovenants: [...diff.addedCovenants],
      manualRemovedCovenants: [...diff.removedCovenants],
    });
    if (action.isNewMatch || value.manualResync) {
      clearManualBanDiff();
    }
    if (action.isNewMatch && value.source === 'packet') {
      manualCompPreselectedRef.current = false;
    }
    const nextRound = action.resetCompAndRound ? (value.liveRound ?? 1) : guideSyncRef.current.currentRound;
    guideSyncRef.current = {
      matchSyncId: action.nextMatchSyncId,
      matchSyncSource: action.nextMatchSyncSource,
      banState: action.nextBanState,
      currentRound: nextRound,
      stage: action.nextStage,
    };
    setBanState(action.nextBanState);
    setMatchSyncId(action.nextMatchSyncId);
    setMatchSyncSource(action.nextMatchSyncSource);
    if (action.resetCompAndRound) {
      if (!action.preserveSelectedComp) {
        setSelectedCompId('');
      }
      setCurrentRound(nextRound);
      setAutoFollowRound(true);
      setGuideStage(action.nextStage);
    }
  }, desktopAPI?.battleReports || isMumuDemo ? { externalFeed: latestFeed } : undefined);
  banSyncStateRef.current = { syncSource: banSync.syncSource, liveRound: banSync.liveRound };

  const handleSelectCompId = useCallback((id: string) => {
    setSelectedCompId(id);
    const liveSync = banSyncStateRef.current;
    const isPreselectingBeforeNextPacket =
      liveSync.syncSource !== 'packet'
      || liveSync.liveRound === null
      || (liveSync.liveRound >= 2 && guideSyncRef.current.stage === 'picker');
    manualCompPreselectedRef.current = isPreselectingBeforeNextPacket;
  }, []);

  const handleGuideStageChange = useCallback((nextStage: GuideStage) => {
    if (nextStage === 'picker') {
      manualCompPreselectedRef.current = false;
    }
    setGuideStage(nextStage);
  }, []);

  const prevLiveRoundRef = useRef<number | null>(null);
  const roundFollowRef = useRef({ currentRound, autoFollowRound });
  roundFollowRef.current = { currentRound, autoFollowRound };

  useEffect(() => {
    const prevLive = prevLiveRoundRef.current;
    const nextLive = banSync.liveRound;
    prevLiveRoundRef.current = nextLive;
    if (prevLive !== null && nextLive !== null && nextLive > prevLive) {
      manualCompPreselectedRef.current = false;
    }
    const nextState = reconcileLiveGuideRound(roundFollowRef.current, prevLive, nextLive);
    if (nextState.currentRound !== roundFollowRef.current.currentRound) {
      setCurrentRound(nextState.currentRound);
    }
    if (nextState.autoFollowRound !== roundFollowRef.current.autoFollowRound) {
      setAutoFollowRound(nextState.autoFollowRound);
    }
  }, [autoFollowRound, banSync.liveRound]);

  const handleManualRound = useCallback((nextRound: number) => {
    const nextState = applyManualGuideRound(nextRound, banSync.liveRound);
    setCurrentRound(nextState.currentRound);
    setAutoFollowRound(nextState.autoFollowRound);
  }, [banSync.liveRound]);

  const toggleAutoFollow = useCallback(() => {
    setAutoFollowRound(prev => {
      const next = !prev;
      if (next && banSync.liveRound !== null) setCurrentRound(banSync.liveRound);
      return next;
    });
  }, [banSync.liveRound]);

  const clearBans = useCallback(async () => {
    resetBanSync();
    clearManualBanDiff();
    manualCompPreselectedRef.current = false;
    prevLiveRoundRef.current = null;
    const emptyBanState: BanPickState = { bannedCovenants: [], bannedOperators: [], confirmed: false };
    guideSyncRef.current = {
      matchSyncId: '',
      matchSyncSource: null,
      banState: emptyBanState,
      currentRound: 1,
      stage: 'picker',
    };
    setBanState(emptyBanState);
    setMatchSyncId('');
    setMatchSyncSource(null);
    setGuideStage('picker');
    setSelectedCompId('');
    setCurrentRound(1);
    setAutoFollowRound(true);
  }, [clearManualBanDiff, resetBanSync]);

  useEffect(() => {
    setSysMenuOpen(false);
  }, [activeDomain, windowMode]);

  const openReference = useCallback((tab: ReferenceTab) => {
    prewarmDomainChunk('reference');
    setPendingDomain('reference');
    startTransition(() => {
      setHasOpenedReference(true);
      setReferenceTab(tab === 'transfers' ? 'weapons' : tab);
      setActiveDomain('reference');
    });
  }, []);

  const handleJumpTo2DMap = useCallback(() => openReference('tactical'), [openReference]);
  const handleJumpToPriorityCovenants = useCallback(() => openReference('covenants'), [openReference]);
  const handleJumpToTransfers = useCallback(() => openReference('transfers'), [openReference]);
  const handleRefreshPlaza = useCallback(() => {
    void refreshPlaza(false);
  }, [refreshPlaza]);

  const openWorkshop = useCallback((editLineupId?: string) => {
    prewarmDomainChunk('workshop');
    setPendingDomain('workshop');
    setWorkshopEditRequest(prev => ({ lineupId: editLineupId, nonce: (prev?.nonce ?? 0) + 1 }));
    startTransition(() => {
      setHasOpenedWorkshop(true);
      setActiveDomain('workshop');
    });
  }, []);

  const openWorkshopTemplate = useCallback(() => {
    prewarmDomainChunk('workshop');
    setPendingDomain('workshop');
    setWorkshopEditRequest(prev => ({ useDefaultTemplate: true, nonce: (prev?.nonce ?? 0) + 1 }));
    startTransition(() => {
      setHasOpenedWorkshop(true);
      setActiveDomain('workshop');
    });
  }, []);

  const handleCloneLineupSaved = useCallback(() => {
    setSavedWorkshopLineups(loadSavedWorkshopLineups());
  }, []);

  const handleCloneLineupEdit = useCallback((lineup: WorkshopLineup) => {
    setSavedWorkshopLineups(loadSavedWorkshopLineups());
    prewarmDomainChunk('workshop');
    setPendingDomain('workshop');
    setWorkshopEditRequest(prev => ({
      lineupId: lineup.id,
      lineup,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    startTransition(() => {
      setHasOpenedWorkshop(true);
      setActiveDomain('workshop');
    });
  }, []);

  const handleGoToGuideFromWorkshop = useCallback((compId: string) => {
    handleSelectCompId(compId);
    setGuideStage('detail');
    setPendingDomain('guide');
    startTransition(() => setActiveDomain('guide'));
  }, [handleSelectCompId]);

  const customComps = useMemo(
    () => savedWorkshopLineups.map(l => workshopLineupToMetaCompGuide(l, seasonCatalog)),
    [savedWorkshopLineups, seasonCatalog],
  );
  const { plazaGuides, plazaMapPositions, builtinStatsById } = useMemo(
    () => buildPlazaGuidesAndMaps(plazaCache, seasonCatalog),
    [plazaCache, seasonCatalog],
  );
  const allComps = useMemo(
    () => [...customComps, ...plazaGuides, ...META_COMPS],
    [customComps, plazaGuides],
  );
  const workshopMapPositions = useMemo(
    () => ({
      ...plazaMapPositions,
      ...Object.fromEntries(savedWorkshopLineups.map(l => [l.id.startsWith('workshop-') ? l.id : `workshop-${l.id}`, l.mapPositions])),
    }),
    [plazaMapPositions, savedWorkshopLineups],
  );

  const defaultSeq1Comp = useMemo(
    () => plazaGuides.find(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID)
      ?? customComps.find(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID)
      ?? allComps[0]
      ?? META_COMPS[0],
    [allComps, customComps, plazaGuides],
  );
  const activeComp = (selectedCompId ? allComps.find((c) => c.id === selectedCompId) : undefined) || defaultSeq1Comp;
  const activeMap: TacticalMapData =
    TACTICAL_MAPS.find((m) => m.id === selectedMapId) || TACTICAL_MAPS[0];
  const currentLayout =
    stageMode === '道中' ? activeMap.midStage : activeMap.bossStage;

  const [selectedPlacement, setSelectedPlacement] =
    useState<OperatorPlacement | null>(currentLayout.placements[0] || null);

  useEffect(() => {
    const layout = stageMode === '道中' ? activeMap.midStage : activeMap.bossStage;
    setSelectedPlacement(layout.placements[0] || null);
  }, [selectedMapId, stageMode, activeMap]);

  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    title: string;
  } | null>(null);
  const [hudState, setHudState] = useState<HudOverlayState | null>(null);
  const hudOpenIntent = useRef<{ open: boolean } | null>(null);
  const toggleHud = () => {
    setSysMenuOpen(false);
    const hud = desktopAPI?.hud;
    if (!hud) return;
    const intent = { open: !(hudOpenIntent.current?.open ?? hudState?.open) };
    hudOpenIntent.current = intent;
    void hud.setOpen(intent.open).finally(() => {
      if (hudOpenIntent.current === intent) hudOpenIntent.current = null;
    });
  };
  const recallHud = () => {
    setSysMenuOpen(false);
    const hud = desktopAPI?.hud;
    if (hud?.recall) void hud.recall();
    else {
      void hud?.setDock?.('center');
      void hud?.setOpen(true);
    }
  };
  const [hudAutoPassthrough, setHudAutoPassthrough] = useState(readHudAutoPassthrough);
  useEffect(() => subscribeHudAutoPassthrough(() => setHudAutoPassthrough(readHudAutoPassthrough())), []);
  const [lanState, setLanState] = useState<LanSyncState | null>(null);
  const [lanDialogOpen, setLanDialogOpen] = useState(false);
  const prevExpandStateRef = useRef({
    windowMode,
    hudOpen: Boolean(hudState?.open),
    drawerCollapsed: Boolean(hudState?.drawerCollapsed),
  });

  useEffect(() => {
    const prev = prevExpandStateRef.current;
    const hudOpen = Boolean(hudState?.open);
    const drawerCollapsed = Boolean(hudState?.drawerCollapsed);
    const expandedToWide = prev.windowMode !== 'wide' && windowMode === 'wide';
    const expandedFromMiniOrHud = (prev.drawerCollapsed && !drawerCollapsed) || (prev.hudOpen && !hudOpen);
    prevExpandStateRef.current = { windowMode, hudOpen, drawerCollapsed };
    if (expandedToWide || expandedFromMiniOrHud) {
      const nextFollow = catchUpGuideRoundOnExpand(roundFollowRef.current, banSync.liveRound);
      if (nextFollow.currentRound !== roundFollowRef.current.currentRound) {
        setCurrentRound(nextFollow.currentRound);
      }
      if (nextFollow.autoFollowRound !== roundFollowRef.current.autoFollowRound) {
        setAutoFollowRound(nextFollow.autoFollowRound);
      }
    }
  }, [windowMode, hudState?.open, hudState?.drawerCollapsed, banSync.liveRound]);

  useEffect(() => {
    const hud = desktopAPI?.hud;
    const lan = desktopAPI?.lanSync;
    let mounted = true;
    let receivedHudPush = false;
    const offHud = hud?.onState(next => {
      receivedHudPush = true;
      if (mounted) setHudState(prev => (isSameHudCoreState(prev, next) ? prev : next));
    });
    const offLan = lan?.onState(next => { if (mounted) setLanState(next); });
    void hud?.getState().then(next => {
      if (mounted && !receivedHudPush) setHudState(prev => (isSameHudCoreState(prev, next) ? prev : next));
    }).catch(() => {});
    void lan?.getState().then(next => { if (mounted) setLanState(next); }).catch(() => {});
    return () => {
      mounted = false;
      offHud?.();
      offLan?.();
    };
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== HUD_CMD_STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as { type?: string };
        if (parsed?.type === 'new-match') {
          void clearBans();
        }
      } catch {
        // ignore malformed bridge message
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearBans]);

  useEffect(() => {
    const hud = desktopAPI?.hud;
    if (!hud?.onAction) return;
    return hud.onAction((action) => {
      if (!action || typeof action !== 'object') return;
      if (isHudNewMatchAction(action)) {
        void clearBans();
        return;
      }
      if (action.type === 'select-comp') {
        const compId = typeof action.compId === 'string' ? action.compId.trim() : '';
        if (compId) {
          handleSelectCompId(compId);
          setGuideStage('detail');
        } else {
          setSelectedCompId('');
          setGuideStage('picker');
        }
        return;
      }
      if (action.type === 'set-round' && typeof action.round === 'number' && Number.isFinite(action.round)) {
        handleManualRound(Math.max(1, Math.min(15, Math.trunc(action.round))));
        return;
      }
      if (action.type === 'scan-covenant') {
        void scanWindow();
      }
    });
  }, [clearBans, handleManualRound, handleSelectCompId, scanWindow]);

  useEffect(() => {
    if (isMumuDemo || windowMode === 'mumu-drawer') return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const timers: number[] = [];
    const idleIds: number[] = [];
    const schedule = (delayMs: number, domain: PrimaryDomain) => {
      const t = window.setTimeout(() => {
        if (typeof win.requestIdleCallback === 'function') {
          idleIds.push(win.requestIdleCallback(() => prewarmDomainChunk(domain), { timeout: 1000 }));
        } else {
          prewarmDomainChunk(domain);
        }
      }, delayMs);
      timers.push(t);
    };
    schedule(2200, 'workshop');
    if (desktopAPI?.battleReports) schedule(3800, 'reports');
    schedule(5400, 'reference');
    schedule(6800, 'fun');
    return () => {
      for (const t of timers) window.clearTimeout(t);
      for (const id of idleIds) win.cancelIdleCallback?.(id);
    };
  }, [windowMode]);

  const suggestedOperatorNames = useMemo(
    () => [
      ...new Set(
        activeComp.phases.flatMap(p => [
          ...p.fieldOperators.map(o => o.name),
          ...p.benchOperators.map(o => o.name),
        ]),
      ),
    ],
    [activeComp],
  );
  const suggestedEquipNames = useMemo(
    () => extractCanonicalEquipNamesFromTexts(activeComp.equipmentTips),
    [activeComp.equipmentTips],
  );

  const liveReportWithNames = useMemo(
    () => (records.live ? reportWithPlayerNames(records.live) : null),
    [records.live],
  );

  const activeWorkshopLineup = useMemo(
    () =>
      savedWorkshopLineups.find(
        l => l.id === activeComp.id || `workshop-${l.id}` === activeComp.id || l.cloudCompId === activeComp.id,
      )
      ?? plazaCache.itemsById[activeComp.id]?.lineup
      ?? null,
    [savedWorkshopLineups, plazaCache.itemsById, activeComp.id],
  );

  const isLiveMatch = reportStatus === 'listening' && !latestFeed?.reportEnded && Boolean(records.live?.report);
  const rawLiveRound = liveReportWithNames?.current
    ?? banSync.liveRound
    ?? liveReportWithNames?.rounds.at(-1)?.number
    ?? null;
  const liveMatchRound = isLiveMatch && rawLiveRound !== null && rawLiveRound >= 1 ? rawLiveRound : null;
  const overlayEffectiveRound = liveMatchRound ?? currentRound;

  const hasShopOverlayUi = Boolean(desktopAPI?.gameOverlay || isMumuDemo || isShopDemo);
  const overlaySession = latestFeed?.overlaySession ?? records.live?.key;
  const shopOverlay = useShopOverlayController({
    sessionKey: overlaySession,
    liveReport: liveReportWithNames,
    isLive: isLiveMatch,
    hasExplicitComp: guideStage === 'detail',
    comp: activeComp,
    round: overlayEffectiveRound,
    liveRound: liveMatchRound,
    workshopLineup: activeWorkshopLineup,
    bannedCovenants: banState.bannedCovenants,
    bannedOperators: banState.bannedOperators,
    productMode: 'full',
  });
  const activeCompIdForSync = guideStage === 'detail' ? activeComp.id : undefined;
  const resolvedTargetIdsForSync = useMemo(
    () => (hasShopOverlayUi && guideStage === 'detail' ? shopOverlay.resolvedTargets.map(t => t.id) : undefined),
    [hasShopOverlayUi, guideStage, shopOverlay.resolvedTargets],
  );
  const handleOpenShopTargets = useCallback(() => {
    shopOverlay.openModal('pick');
  }, [shopOverlay.openModal]);

  const hudSuggestedOperators = useMemo(() => {
    if (guideStage !== 'detail') return EMPTY_STRING_LIST;
    if (hasShopOverlayUi) {
      return [
        ...new Set(
          shopOverlay.resolvedTargets
            .filter(t => t.kind === 'operator')
            .map(t => t.name)
            .filter(Boolean),
        ),
      ];
    }
    return suggestedOperatorNames;
  }, [guideStage, hasShopOverlayUi, shopOverlay.resolvedTargets, suggestedOperatorNames]);

  const lanPoolTargets = useMemo(() => {
    const wlMatchKey = buildDeckMatchKey(liveReportWithNames);
    const wishlist = wlMatchKey === 'none' ? [] : readPersistedWishlist(wlMatchKey, true).chars;
    return buildLanPoolTargets(shopOverlay.resolvedTargets, wishlist, hudSuggestedOperators);
  }, [hudSuggestedOperators, liveReportWithNames, shopOverlay.resolvedTargets]);

  const radioPoolTargetKeys = useMemo(() => {
    const keys = new Set(shopAlertExclusions(shopOverlay.resolvedTargets, banState.bannedOperators, banState.bannedCovenants));
    for (const target of shopOverlay.resolvedTargets) {
      if (target.kind !== 'operator') continue;
      if (target.id) keys.add(target.id);
      if (target.name) keys.add(target.name);
    }
    const wlMatchKey = buildDeckMatchKey(liveReportWithNames);
    if (wlMatchKey !== 'none') {
      for (const charId of readPersistedWishlist(wlMatchKey, true).chars) {
        if (charId) keys.add(charId);
      }
    }
    if (guideStage === 'detail') {
      for (const name of hudSuggestedOperators) {
        if (name) keys.add(name);
      }
    }
    return keys;
  }, [banState.bannedCovenants, banState.bannedOperators, guideStage, hudSuggestedOperators, liveReportWithNames, shopOverlay.resolvedTargets]);

  // Keep the archived report and wishlist identity untouched. Alerts use the same bans as the shop.
  const alertReport = useMemo(() => liveReportWithNames ? {
    ...liveReportWithNames, ...effectiveShopBans(liveReportWithNames, banState.bannedCovenants, banState.bannedOperators),
  } : null, [liveReportWithNames, banState.bannedCovenants, banState.bannedOperators]);
  const tacticalRadio = useTacticalRadio({
    report: alertReport,
    banSync,
    poolTargetKeys: radioPoolTargetKeys,
    isLiveReport: isLiveMatch,
  });

  const lastHudGuideSigRef = useRef('');
  const lastLanGuideSigRef = useRef('');
  const hudIsOpen = Boolean(hudState?.open);
  const lanIsEnabled = Boolean(lanState?.enabled);
  const lanMenu = getLanSyncMenuPresentation(lanState);

  useEffect(() => {
    if (!hudIsOpen) {
      lastHudGuideSigRef.current = '';
    }
    if (!lanIsEnabled) {
      lastLanGuideSigRef.current = '';
    }
    if (!hudIsOpen && !lanIsEnabled) return;

    const hasChosenComp = guideStage === 'detail';
    const pace = getRecommendedPaceForRound(activeComp, currentRound);
    const fullAction = (pace.currentAction || activeComp.strategistTip).replace(/^【推导】\s*/, '');
    const paceTip = `推荐 ${pace.recommendedTier} 本 · ${fullAction}`;

    if (hudIsOpen && desktopAPI?.hud?.syncGuide) {
      const hudPayload = {
        round: currentRound,
        compTitle: hasChosenComp ? activeComp.title : '',
        paceTip: hasChosenComp ? paceTip : '',
        suggestedOperators: hudSuggestedOperators,
        selectedCompId: hasChosenComp ? activeComp.id : '',
        bannedCovenants: banState.bannedCovenants,
        bannedOperators: banState.bannedOperators,
      };
      const hudSig = JSON.stringify(hudPayload);
      if (hudSig !== lastHudGuideSigRef.current) {
        lastHudGuideSigRef.current = hudSig;
        void desktopAPI.hud.syncGuide(hudPayload)?.catch(() => {});
      }
    }

    if (lanIsEnabled && desktopAPI?.lanSync?.syncGuide) {
      const lanPayload = {
        bannedCovenants: banState.bannedCovenants,
        bannedOperators: banState.bannedOperators,
        currentRound,
        selectedCompId: hasChosenComp ? activeComp.id : '',
        compTitle: hasChosenComp ? activeComp.title : '',
        paceTip: hasChosenComp ? paceTip : '',
        extra: {
          theme: desktopTheme,
          ...(hasChosenComp ? { activeComp: buildSlimCompSnapshot(activeComp) } : {}),
          poolTargets: lanPoolTargets,
        },
      };
      const lanSig = JSON.stringify(lanPayload);
      if (lanSig !== lastLanGuideSigRef.current) {
        lastLanGuideSigRef.current = lanSig;
        void desktopAPI.lanSync.syncGuide(lanPayload)?.catch(() => {});
      }
    }
  }, [activeComp, banState.bannedCovenants, banState.bannedOperators, currentRound, desktopTheme, guideStage, hudIsOpen, hudSuggestedOperators, lanIsEnabled, lanPoolTargets, selectedCompId]);

  const lastCompanionSigRef = useRef('');
  useEffect(() => {
    const syncCompanions = desktopAPI?.gameOverlay?.syncCompanions;
    if (!syncCompanions) return;
    // When HUD 2.0 is open, HudStripApp owns live companion sync; avoid dual-writer race & duplicate JSON.stringify
    if (hudIsOpen) {
      lastCompanionSigRef.current = '';
      return;
    }
    const payload = buildHudCompanionOverlayData({
      matchKey: overlaySession,
      parsed: isLiveMatch ? liveReportWithNames : null,
      mode: hudState?.leftMode ?? 'auto',
      style: hudState?.leftStyle ?? 'minimal',
      themeId: desktopTheme,
      calibration: {
        offsetX: shopOverlay.prefs.companionOffsetX,
        offsetY: shopOverlay.prefs.companionOffsetY,
        scale: shopOverlay.prefs.companionScale,
      },
      lockVisible: shopOverlay.prefs.companionLockVisible,
    });
    const sig = JSON.stringify(payload);
    if (sig === lastCompanionSigRef.current) return;
    lastCompanionSigRef.current = sig;
    void syncCompanions(payload)?.catch(() => {
      if (lastCompanionSigRef.current === sig) lastCompanionSigRef.current = '';
    });
  }, [
    desktopTheme,
    hudIsOpen,
    hudState?.leftMode,
    hudState?.leftStyle,
    isLiveMatch,
    overlaySession,
    liveReportWithNames,
    shopOverlay.prefs.companionOffsetX,
    shopOverlay.prefs.companionOffsetY,
    shopOverlay.prefs.companionScale,
    shopOverlay.prefs.companionLockVisible,
  ]);

  const battleReportsShared = useMemo(() => ({
    records,
    setRecords,
    storage: reportStorage,
    status: reportStatus,
    reportEnded: latestFeed?.reportEnded,
    captureTransport: latestFeed?.captureTransport,
    npcapInstalled,
    npcapInstall,
    failureReason: latestFeed?.failureReason,
    restarting: latestFeed?.restarting,
  }), [latestFeed?.failureReason, latestFeed?.restarting, latestFeed?.reportEnded, latestFeed?.captureTransport, npcapInstall, npcapInstalled, records, reportStatus, reportStorage]);

  const fallbackReportsApi = useMemo(() => ({
    getState: async () => latestFeed ?? { status: reportStatus, report: null, reportRun: 1 },
    showDiagnostics: async () => {},
    setEnabled: async () => latestFeed ?? { status: reportStatus, report: null, reportRun: 1 },
    onState: () => () => {},
  }), [latestFeed, reportStatus]);

  const showMissingDriver = banSync.npcapInstalled === false && !latestFeed?.restarting
    && (banSync.status === 'waiting' || banSync.status === 'connecting');
  const telemetryTone = showMissingDriver ? 'warn'
    : latestFeed?.restarting ? 'warn'
      : banSync.status === 'listening' ? 'live'
        : ['permission', 'unavailable', 'incompatible', 'failed'].includes(banSync.status) ? 'error'
          : 'idle';
  const preMatchPhase = banSync.liveRound === null
    && ['listening', 'connecting', 'waiting'].includes(banSync.status)
    ? deriveBanScanDisplay(banSync).phase
    : null;
  const preMatchOcrLabel = preMatchPhase === 'detected'
    ? '监测到新局…'
    : preMatchPhase === 'scanning'
      ? '检测 Ban 位中…'
      : preMatchPhase === 'complete'
        ? `Ban 位检测完毕 · ${banSync.bannedCovenants.length} 禁选`
        : preMatchPhase === 'verified'
          ? `Ban 位已复核 · ${banSync.bannedCovenants.length} 禁选`
          : preMatchPhase === 'partial' && banSync.packetPartial
            ? '禁选已部分同步'
            : preMatchPhase === 'partial'
              ? (banSync.ocrSeenCount === 0 && (banSync.ocrBannedOperatorCount ?? 0) > 0
                ? `已识 ${banSync.ocrBannedOperatorCount} 禁选干员`
                : `待补齐 Ban 位 · ${banSync.ocrSeenCount}/26`)
              : null;
  const telemetryLabel = showMissingDriver ? '未装 Npcap'
    : latestFeed?.restarting ? '自动重连中…'
      : banSync.status === 'listening' && banSync.liveRound !== null
        ? `记录中 · R${String(banSync.liveRound).padStart(2, '0')}`
        : preMatchOcrLabel
          ?? (banSync.status === 'listening' ? '自动监测中 · 待开局'
            : banSync.status === 'connecting' ? '自动监测中 · 待进局'
              : banSync.status === 'waiting' ? '待游戏启动'
                : banSync.status === 'permission' ? '需管理员'
                  : banSync.status === 'failed' ? '采集中断 · 点此恢复'
                    : banSync.status === 'incompatible' ? '待适配新版'
                      : banSync.status === 'unavailable' ? '环境受限'
                        : banSync.status === 'paused' ? '已暂停' : '等待开局');

  return (
    <>
      <HotUpdateControl
        variant="desktop"
        headless
        externalOpenSignal={hotUpdateSignal}
        onSummaryChange={setHotUpdateSummary}
      />

      {hasOpenedMumuDrawer && (
        <div className="d-mode-keepalive" hidden={windowMode !== 'mumu-drawer'}>
          <Suspense fallback={<div className="mumu-drawer desktop-app d-muted" style={{ padding: 16 }}>正在加载战术抽屉…</div>}>
            <MumuDrawerApp
              visible={windowMode === 'mumu-drawer'}
              records={records}
              reportStatus={reportStatus}
              failureReason={latestFeed?.failureReason}
              restarting={latestFeed?.restarting}
              clientSource={clientSource}
              mumuWindow={mumuWindow}
              placement={mumuPlacement}
              captureTransport={latestFeed?.captureTransport}
              npcapInstalled={npcapInstalled}
              npcapInstall={npcapInstall}
              reportsApi={desktopAPI?.battleReports}
              banState={banState}
              onChangeBanState={handleManualBanStateChange}
              banSync={banSync}
              onResyncBans={resyncBans}
              onScanWindow={scanWindow}
              onAcceptOcr={acceptPreview}
              onClearBans={clearBans}
              selectedCompId={selectedCompId}
              onSelectCompId={id => {
                handleSelectCompId(id);
                setGuideStage('detail');
              }}
              onExitComp={() => handleGuideStageChange('picker')}
              currentRound={currentRound}
              autoFollowRound={autoFollowRound}
              onToggleAutoFollow={toggleAutoFollow}
              onChangeRound={handleManualRound}
              hudState={hudState}
              alwaysOnTop={alwaysOnTop}
              pinPending={pinPending}
              onToggleAlwaysOnTop={desktopAPI ? toggleAlwaysOnTop : undefined}
              onSnapMumu={desktopAPI?.windowLayout?.snapToMumu ? () => void desktopAPI.windowLayout?.snapToMumu?.() : undefined}
              onExpandWide={() => {
                if (desktopAPI?.windowLayout) void desktopAPI.windowLayout.setMode('wide');
                else setWindowMode('wide');
              }}
              onCollapseToHud={desktopAPI?.windowLayout?.collapseToHud ? () => void desktopAPI.windowLayout?.collapseToHud?.() : undefined}
              customComps={customComps}
              plazaComps={plazaGuides}
              plazaSyncError={plazaSyncError}
              plazaSyncing={plazaSyncing}
              onRefreshPlaza={() => void refreshPlaza(true)}
              onOpenTickets={() => setTicketModalOpen(true)}
              onOpenLanSync={desktopAPI?.lanSync ? () => setLanDialogOpen(true) : undefined}
              hotUpdateSummary={hotUpdateSummary}
              onOpenHotUpdate={() => setHotUpdateSignal(s => s + 1)}
              lanEnabled={Boolean(lanState?.enabled)}
              guideStage={guideStage}
              shopOverlay={hasShopOverlayUi ? shopOverlay.barState : undefined}
              sharedReportView={sharedReportView}
              sourceDomain={activeDomain}
            />
          </Suspense>
        </div>
      )}

      <div className="desktop-app relative w-screen h-screen overflow-hidden select-none" hidden={windowMode === 'mumu-drawer'}>
      {/* 1. Unified PRTS × Endfield 3-Domain Top Header */}
      <header className="d-global-header">
        <button
          type="button"
          onClick={() => switchDomain('guide')}
          className="d-wordmark font-display"
        >
          <span className="d-brand-chip">{PRODUCT_BRAND.shortName}</span>
          <span>卫戍终端</span>
        </button>

        <nav aria-label="主导航" className="d-global-nav">
          <button
            type="button"
            aria-current={pendingDomain === 'guide' ? 'page' : undefined}
            onClick={() => switchDomain('guide')}
          >
            <span className="d-nav-code">01</span>战术跟打
          </button>
          <button
            type="button"
            aria-current={pendingDomain === 'workshop' ? 'page' : undefined}
            onMouseEnter={() => prewarmDomainChunk('workshop')}
            onPointerDown={() => prewarmDomainChunk('workshop')}
            onClick={() => switchDomain('workshop')}
            title="阵容工坊：双视图创作、禁选适配预览与全地图站位配置"
          >
            <span className="d-nav-code">02</span>阵容工坊
          </button>
          {(desktopAPI?.battleReports || isMumuDemo) && (
            <button
              type="button"
              aria-current={pendingDomain === 'reports' ? 'page' : undefined}
              onMouseEnter={() => prewarmDomainChunk('reports')}
              onPointerDown={() => prewarmDomainChunk('reports')}
              onClick={() => switchDomain('reports')}
            >
              <span className="d-nav-code">03</span>实时战报
            </button>
          )}
          <button
            type="button"
            aria-current={pendingDomain === 'reference' ? 'page' : undefined}
            onMouseEnter={() => prewarmDomainChunk('reference')}
            onPointerDown={() => prewarmDomainChunk('reference')}
            onClick={() => switchDomain('reference')}
          >
            <span className="d-nav-code">{desktopAPI?.battleReports || isMumuDemo ? '04' : '03'}</span>战术资料
          </button>
          <button
            type="button"
            aria-current={pendingDomain === 'fun' ? 'page' : undefined}
            className={tacticalRadio.isPlaying ? 'is-radio-live' : undefined}
            onMouseEnter={() => prewarmDomainChunk('fun')}
            onPointerDown={() => prewarmDomainChunk('fun')}
            onClick={() => switchDomain('fun')}
            title={tacticalRadio.isPlaying ? `战术电台播放中：${tacticalRadio.activeTrackLabel}` : '趣味工具栏（战术电台 / 动态 BGM 等小工具）'}
          >
            <span className="d-nav-code">{desktopAPI?.battleReports || isMumuDemo ? '05' : '04'}</span>趣味工具
            {tacticalRadio.isPlaying && <span className="d-nav-live-dot" aria-hidden="true" />}
          </button>
        </nav>

        <div className="d-header-tools">
          {desktopAPI?.battleReports && (
            <button
              type="button"
              className="d-live-pill"
              data-tone={telemetryTone}
              onClick={() => switchDomain('reports')}
              title="点击前往实时战报与采集状态"
            >
              <span className="d-dot" aria-hidden="true" />
              <span>{telemetryLabel}</span>
            </button>
          )}
            {hotUpdateSummary?.hasUpdate && (
            <button
              type="button"
              onClick={() => {
                setSysMenuOpen(false);
                setHotUpdateSignal(s => s + 1);
              }}
              title="发现可用热更新，点击查看详情"
              className={`d-button d-small d-hotupdate-alert-btn${hotUpdateSummary.isReady ? ' is-ready' : ''}`}
            >
              <Download size={12} />
              <span>{hotUpdateSummary.isReady ? '重启更新' : '有更新'}</span>
            </button>
          )}
          {(desktopAPI?.windowLayout || isMumuDemo) && (
            <button
              type="button"
              onClick={() => {
                setSysMenuOpen(false);
                if (desktopAPI?.windowLayout) void desktopAPI.windowLayout.setMode('mumu-drawer');
                else setWindowMode('mumu-drawer');
              }}
              title={
                isEmulatorClientSource(clientSource)
                  ? `切换到 ${emulatorShortLabel(clientSource)} 右侧贴边战术抽屉`
                  : '切换到紧凑侧边战术抽屉（416px）'
              }
              className="d-button d-small d-mumu-switch-btn"
            >
              <PanelRight size={13} />
              <span>
                {isEmulatorClientSource(clientSource)
                  ? (clientSource === 'ldplayer' ? '雷电抽屉' : `${emulatorShortLabel(clientSource)} 抽屉`)
                  : '侧边抽屉'}
              </span>
            </button>
          )}
          {desktopAPI?.hud && (
            <button
              type="button"
              onClick={toggleHud}
              onContextMenu={(e) => {
                e.preventDefault();
                recallHud();
              }}
              aria-pressed={Boolean(hudState?.open)}
              title="显示或隐藏悬浮窗（右键重置位置）"
              className={`d-button d-small d-pin-btn${hudState?.open ? ' is-pinned' : ''}`}
            >
              <AppWindow size={13} />
              <span>悬浮窗</span>
            </button>
          )}
          {desktopAPI?.lanSync && (
            <button
              type="button"
              onClick={() => {
                setSysMenuOpen(false);
                setLanDialogOpen(true);
              }}
              aria-pressed={lanMenu.isLive}
              title={lanMenu.isLive ? `${lanMenu.label}（${lanMenu.meta}，点击管理二维码与连接）` : '打开手机/平板无线网页副屏（扫码免装）'}
              className={`d-button d-small d-lan-top-btn${lanMenu.isLive ? ' is-live' : ''}`}
            >
              <Smartphone size={13} />
              <span>副屏</span>
              {lanMenu.isLive && <span className="d-lan-live-dot" aria-hidden="true" />}
            </button>
          )}
          {desktopAPI?.hud && hudState?.open && hudState?.locked && !hudAutoPassthrough && (
            <button
              type="button"
              onClick={() => {
                setSysMenuOpen(false);
                writeHudAutoPassthrough(false);
                void desktopAPI.hud?.setLocked(false);
              }}
              title="悬浮窗当前已开启鼠标穿透，点击立即恢复可点状态"
              className="d-button d-small d-unlock-hud-btn"
            >
              <Unlock size={12} />
              <span>解锁穿透</span>
            </button>
          )}
          {desktopAPI && (
            <button
              type="button"
              onClick={() => {
                setSysMenuOpen(false);
                void toggleAlwaysOnTop();
              }}
              disabled={pinPending}
              aria-pressed={alwaysOnTop}
              aria-label={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
              title={pinError || (alwaysOnTop ? '已置顶（点击取消）' : '切换系统窗口置顶')}
              className={`d-icon d-pin-icon-btn${alwaysOnTop ? ' is-pinned' : ''}`}
            >
              <Pin size={13} />
            </button>
          )}
          {windowMode !== 'mumu-drawer' && <button type="button" className="d-button d-small d-ticket-top-btn" {...announcements.button}>
            <Megaphone size={13} /><span>公告</span>{announcements.badge}
          </button>}
          {activityCenter.enabled && <button type="button" className="d-button d-small d-ticket-top-btn" {...activityCenter.button}>
            <Gift size={13} /><span>活动</span>{activityCenter.dots}
          </button>}
          <button
            type="button"
            className={`d-button d-small d-ticket-top-btn${adminOpenTickets > 0 ? ' has-alert' : ''}`}
            onClick={() => {
              setSysMenuOpen(false);
              setTicketModalOpen(true);
            }}
            title="提交 Bug 反馈与功能建议（支持 Ctrl+V 贴图 / 上传短视频）"
          >
            <MessageSquareWarning size={13} />
            <span>工单</span>
            {adminOpenTickets > 0 && <span className="d-ticket-badge">{adminOpenTickets}</span>}
          </button>

          <div className="d-sysmenu-wrap" ref={sysMenuRef}>
            <button
              type="button"
              className={`d-button d-small d-sysmenu-trigger${sysMenuOpen ? ' is-open' : ''}${plazaSession ? ' is-authed' : ''}`}
              aria-expanded={sysMenuOpen}
              aria-haspopup="menu"
              onClick={() => setSysMenuOpen(v => !v)}
              title="账号、主题切换、工单反馈与终端设置"
            >
              {plazaSession ? <User size={13} /> : <Settings2 size={13} />}
              <span className="d-sysmenu-name">{plazaSession ? plazaSession.user.nickname : '菜单'}</span>
              {(adminOpenTickets > 0 || hotUpdateSummary?.hasUpdate) && (
                <span className="d-sysmenu-dot" aria-hidden="true" />
              )}
              <ChevronDown size={12} className={`d-sysmenu-caret${sysMenuOpen ? ' is-open' : ''}`} />
            </button>

            {sysMenuOpen && (
              <div className="d-sysmenu-popover" role="menu">
                <div className="d-sysmenu-account">
                  <div className="d-sysmenu-avatar" aria-hidden="true">
                    {plazaSession ? (Array.from(String(plazaSession.user?.nickname || '?'))[0] || '?').toUpperCase() : <User size={14} />}
                  </div>
                  <div className="d-sysmenu-account-meta">
                    <strong>{plazaSession ? String(plazaSession.user?.nickname || '已登录用户') : '未登录社区账号'}</strong>
                    <small>{plazaSession ? String(plazaSession.user?.email || '') : '登录后可发阵、评论与提交工单'}</small>
                  </div>
                  <button
                    type="button"
                    className="d-button d-small"
                    onClick={() => {
                      setSysMenuOpen(false);
                      openAuthModal();
                    }}
                  >
                    {plazaSession ? '管理' : '登录'}
                  </button>
                </div>

                <div className="d-sysmenu-section">
                  <span className="d-sysmenu-label">界面主题</span>
                  <div className="d-sysmenu-theme-seg" role="radiogroup" aria-label="切换终端主题">
                    {TERMINAL_THEMES.map((t) => {
                      const active = desktopTheme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={active ? `is-active is-${t.id}` : undefined}
                          title={`${t.fullTitle}：${t.subtitle}`}
                          onClick={() => setAppTheme(t.id)}
                        >
                          <span className={`d-theme-swatch ${t.swatchClass}`} aria-hidden="true" />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="d-sysmenu-section">
                  <div className="d-sysmenu-label-row">
                    <span className="d-sysmenu-label">字号大小</span>
                    <kbd className="d-sysmenu-kbd">Ctrl ± / 0</kbd>
                  </div>
                  <div className="d-sysmenu-font-seg" role="radiogroup" aria-label="切换界面字号">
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

                <RenderModeSetting busy={reportStorage.busy || reportStorage.initializing} />
                <TelemetryPrivacyToggle variant="desktop" />

                <div className="d-sysmenu-list">
                  {desktopAPI?.hud && (
                    <button type="button" role="menuitem" className="d-sysmenu-item" onClick={recallHud}>
                      <AppWindow size={14} />
                      <span className="d-sysmenu-item-text">重置悬浮窗位置</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="d-sysmenu-item"
                    onClick={() => {
                      setSysMenuOpen(false);
                      setTicketModalOpen(true);
                    }}
                  >
                    <MessageSquareWarning size={14} />
                    <span className="d-sysmenu-item-text">工单与意见反馈</span>
                    {adminOpenTickets > 0 ? (
                      <span className="d-ticket-badge">{adminOpenTickets}</span>
                    ) : (
                      <span className="d-sysmenu-item-meta">截图 / 视频</span>
                    )}
                  </button>

                  {hasShopOverlayUi && (
                    <button
                      type="button"
                      role="menuitem"
                      className="d-sysmenu-item"
                      onClick={() => {
                        setSysMenuOpen(false);
                        shopOverlay.openModal('pick');
                      }}
                    >
                      <Crosshair size={14} />
                      <span className="d-sysmenu-item-text">商店描框与位置校准</span>
                      <span className={`d-sysmenu-item-meta${shopOverlay.prefs.enabled && !shopOverlay.safeGpu ? ' is-live' : ''}`}>
                        {shopOverlay.safeGpu ? '安全模式' : shopOverlay.prefs.enabled ? '已开启' : '已关闭'}
                      </span>
                    </button>
                  )}

                  {desktopAPI?.lanSync && (
                    <button
                      type="button"
                      role="menuitem"
                      className="d-sysmenu-item"
                      onClick={() => {
                        setSysMenuOpen(false);
                        setLanDialogOpen(true);
                      }}
                    >
                      <Smartphone size={14} />
                      <span className="d-sysmenu-item-text">{lanMenu.label}</span>
                      <span className={`d-sysmenu-item-meta${lanMenu.isLive ? ' is-live' : ''}`}>
                        {lanMenu.meta}
                      </span>
                    </button>
                  )}

                  {desktopAPI?.hotUpdate && hotUpdateSummary?.label !== '更新已禁用' && (
                    <button
                      type="button"
                      role="menuitem"
                      className="d-sysmenu-item"
                      onClick={() => {
                        setSysMenuOpen(false);
                        setHotUpdateSignal(s => s + 1);
                      }}
                    >
                      <Download size={14} />
                      <span className="d-sysmenu-item-text">版本与热更新</span>
                      <span className={`d-sysmenu-item-meta${hotUpdateSummary?.hasUpdate ? ' is-hot' : ''}`}>
                        {hotUpdateSummary?.label || '检查更新'}
                      </span>
                    </button>
                  )}
                  <ExitApplicationMenuItem />
                </div>
              </div>
            )}
          </div>
          <WindowTitleBarControls />
        </div>
      </header>

      {/* 2. Domain 01: Tactical Guide (Picker + Round-by-Round) */}
      <MetaCompsView
        visible={windowMode !== 'mumu-drawer' && activeDomain === 'guide'}
        stage={guideStage}
        onStageChange={handleGuideStageChange}
        banState={banState}
        onChangeBanState={handleManualBanStateChange}
        banSync={banSync}
        onResyncBans={resyncBans}
        onScanWindow={scanWindow}
        onScanClipboard={scanClipboard}
        onAcceptOcr={acceptPreview}
        onClearBans={clearBans}
        selectedCompId={selectedCompId}
        onSelectCompId={handleSelectCompId}
        currentRound={currentRound}
        liveRound={banSync.liveRound}
        liveReport={windowMode !== 'mumu-drawer' && activeDomain === 'guide' ? (records.live?.report ?? null) : null}
        autoFollowRound={autoFollowRound}
        onToggleAutoFollow={toggleAutoFollow}
        onChangeRound={handleManualRound}
        onOpenImage={handleOpenImage}
        onJumpTo2DMap={handleJumpTo2DMap}
        onJumpToPriorityCovenants={handleJumpToPriorityCovenants}
        onJumpToTransfers={handleJumpToTransfers}
        customComps={customComps}
        plazaComps={plazaGuides}
        builtinStatsById={builtinStatsById}
        workshopMapPositions={workshopMapPositions}
        onOpenWorkshop={openWorkshop}
        onOpenWorkshopTemplate={openWorkshopTemplate}
        favoriteCompIds={mergedFavoriteIds}
        onToggleFavoriteComp={handleToggleFavoriteComp}
        likedCompIds={plazaCache.likedIds}
        onToggleLikeComp={handleToggleLikeComp}
        plazaSession={plazaSession}
        onRequireAuth={openAuthModal}
        onCommentCountChange={handleCommentCountChange}
        onRefreshPlaza={handleRefreshPlaza}
        plazaSyncing={plazaSyncing}
        plazaSyncError={plazaSyncError}
        onImportShareLineup={handleImportShareLineup}
        onDeleteLocalLineup={handleDeleteLocalLineup}
        onDeleteOnlineComp={handleDeleteOnlineComp}
        shopOverlay={hasShopOverlayUi ? shopOverlay.barState : undefined}
      />

      {/* 3. Domain 03: Live Battle Reports (lazy-mounted once, kept alive across tab switches) */}
      {(desktopAPI?.battleReports || isMumuDemo) && hasOpenedReports && (
        <DomainKeepAlivePanel className="d-domain-shell" active={windowMode !== 'mumu-drawer' && activeDomain === 'reports'}>
          <Suspense fallback={activeDomain === 'reports' && <main className="desktop-page d-muted">正在打开战报…</main>}>
            <BattleReportsView
              api={desktopAPI?.battleReports ?? fallbackReportsApi}
              visible={windowMode !== 'mumu-drawer' && activeDomain === 'reports'}
              compTitle={guideStage === 'detail' ? activeComp.title : ''}
              activeCompId={activeCompIdForSync}
              suggestedOperatorNames={guideStage === 'detail' ? suggestedOperatorNames : EMPTY_STRING_LIST}
              suggestedEquipNames={guideStage === 'detail' ? suggestedEquipNames : EMPTY_STRING_LIST}
              compTargetIds={hasShopOverlayUi ? shopOverlay.compTargetIds : undefined}
              resolvedTargetIds={resolvedTargetIdsForSync}
              onOpenShopTargets={hasShopOverlayUi ? handleOpenShopTargets : undefined}
              onCloneLineupSaved={handleCloneLineupSaved}
              onCloneLineupEdit={handleCloneLineupEdit}
              shared={battleReportsShared}
              sharedView={sharedReportView}
            />
          </Suspense>
        </DomainKeepAlivePanel>
      )}

      {/* 4. Domain 04: Tactical Reference Hub (lazy-mounted once, kept alive to prevent tab-switch lag) */}
      {hasOpenedReference && (
        <DomainKeepAlivePanel className="d-ref-shell d-domain-shell" active={windowMode !== 'mumu-drawer' && activeDomain === 'reference'}>
          <Suspense fallback={activeDomain === 'reference' && <main className="desktop-page d-muted">正在加载战术资料…</main>}>
            <PactEncyclopediaHub
              visible={windowMode !== 'mumu-drawer' && activeDomain === 'reference'}
              activeTab={referenceTab}
              onChangeTab={setReferenceTab}
              selectedCompId={selectedCompId}
              onSelectCompId={setSelectedCompId}
              bannedCovenants={banState.bannedCovenants}
              selectedMapId={selectedMapId}
              onSelectMapId={setSelectedMapId}
              stageMode={stageMode}
              onChangeStageMode={setStageMode}
              selectedPlacement={selectedPlacement}
              onSelectPlacement={setSelectedPlacement}
              onOpenImage={handleOpenImage}
            />
          </Suspense>
        </DomainKeepAlivePanel>
      )}

      {/* 4b. Domain 05: Fun Tools Hub (Tactical Radio & Future Mini-Tools) */}
      {hasOpenedFun && (
        <DomainKeepAlivePanel className="d-domain-shell" active={windowMode !== 'mumu-drawer' && activeDomain === 'fun'}>
          <Suspense fallback={activeDomain === 'fun' && <main className="desktop-page d-muted">正在加载趣味工具…</main>}>
            <FunToolsView
              visible={windowMode !== 'mumu-drawer' && activeDomain === 'fun'}
              radio={tacticalRadio}
            />
          </Suspense>
        </DomainKeepAlivePanel>
      )}

      {/* 2b. Domain 02: Lineup Workshop (lazy-mounted once, kept alive across tab switches) */}
      {hasOpenedWorkshop && (
        <DomainKeepAlivePanel className="d-domain-shell" active={windowMode !== 'mumu-drawer' && activeDomain === 'workshop'}>
          <Suspense fallback={activeDomain === 'workshop' && <main className="desktop-page d-muted">正在打开阵容工坊…</main>}>
            <LineupWorkshopView
              visible={windowMode !== 'mumu-drawer' && activeDomain === 'workshop'}
              savedLineups={savedWorkshopLineups}
              onSavedLineupsChange={setSavedWorkshopLineups}
              onGoToGuide={handleGoToGuideFromWorkshop}
              onOpenImage={handleOpenImage}
              editRequest={workshopEditRequest}
              plazaComps={plazaGuides}
              plazaSession={plazaSession}
              onRequireAuth={openAuthModal}
              onPlazaCompPublished={handlePlazaCompPublished}
              onPlazaCompDeleted={handlePlazaCompDeleted}
            />
          </Suspense>
        </DomainKeepAlivePanel>
      )}
      </div>

      {/* 5. Shared Modals (active across both wide and mumu-drawer window modes) */}
      {lightboxImage && (
        <Suspense fallback={null}>
          <ImageLightboxModal
            initialUrl={lightboxImage.url}
            initialTitle={lightboxImage.title}
            onClose={() => setLightboxImage(null)}
          />
        </Suspense>
      )}
      {announcements.open && <Suspense fallback={null}>
        <AnnouncementCenterModal center={announcements} onOpenActivity={activityCenter.openActivity} />
      </Suspense>}
      {activityCenter.open && <Suspense fallback={null}>
        <ActivityCenterModal center={activityCenter} onRequireAuth={openAuthModal} />
      </Suspense>}
      {authModalState.open && (
        <Suspense fallback={null}>
          <PlazaAuthModal
            open={authModalState.open}
            session={plazaSession}
            hint={authModalState.hint}
            onSessionChange={handlePlazaSessionChange}
            onClose={() => setAuthModalState({ open: false })}
          />
        </Suspense>
      )}
      {ticketModalOpen && (
        <Suspense fallback={null}>
          <FeedbackTicketModal
            open={ticketModalOpen}
            session={plazaSession}
            activeTheme={desktopTheme}
            onClose={() => setTicketModalOpen(false)}
            onRequireAuth={openAuthModal}
            onOpenImage={handleOpenImage}
            onAdminOpenCountChange={setAdminOpenTickets}
          />
        </Suspense>
      )}
      {desktopAPI?.lanSync && lanState && (
        <LanSyncDialog
          open={lanDialogOpen}
          state={lanState}
          api={desktopAPI.lanSync}
          onClose={() => setLanDialogOpen(false)}
        />
      )}
      {hasShopOverlayUi && (
        <ShopTargetModal
          open={shopOverlay.modalOpen}
          leftMode={hudState?.leftMode}
          onClose={shopOverlay.closeModal}
          report={liveReportWithNames}
          hasExplicitComp={guideStage === 'detail'}
          comp={activeComp}
          round={overlayEffectiveRound}
          workshopLineup={activeWorkshopLineup}
          bannedCovenants={banState.bannedCovenants}
          bannedOperators={banState.bannedOperators}
          prefs={shopOverlay.prefs}
          onUpdatePrefs={shopOverlay.updatePrefs}
          safeGpu={shopOverlay.safeGpu}
          productMode="full"
          initialView={shopOverlay.modalInitialView}
        />
      )}
    </>
  );
}
