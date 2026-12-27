// 青逝痕 Tenkinoko 制作
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AppWindow,
  BarChart3,
  Bell,
  BellOff,
  ChevronDown,
  Crosshair,
  Download,
  FileDown,
  Gift,
  LayoutDashboard,
  Layers,
  ListTree,
  Maximize2,
  Megaphone,
  MessageSquarePlus,
  Minimize2,
  PanelTopClose,
  Pin,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Swords,
  Unlock,
  User,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { HUD_CMD_STORAGE_KEY, isHudNewMatchAction } from './hudCommandBridge';
import { FeedbackTicketModal } from '../components/FeedbackTicketModal';
import { ImageLightboxModal } from '../components/ImageLightboxModal';
import { PlazaAuthModal } from '../components/PlazaAuthModal';
import { useActivityCenter } from '../shared/activityApi';
import { useAnnouncementCenter } from '../shared/announcementApi';
import {
  fetchFeedbackTickets,
  fetchMe,
  loadStoredPlazaSession,
  PlazaApiError,
  saveStoredPlazaSession,
  type PlazaSession,
} from '../shared/plazaApi';
import {
  defaultBossRound,
  readBattleReport,
  reportProgress,
  type PreviewRoundFilter,
} from './battleReportData';
import { BossDamage, DarkSelectMenu, LeaderInlineBar } from './BattleReportPanels';
import { RoundMatrix } from './BattleReportRounds';
import { SpawnPreview } from './BattleReportSpawns';
import { BattleReportTelemetry } from './BattleReportTelemetry';
import { BattleReportDeckPool } from './BattleReportDeckPool';
import { BattleReportRoster } from './BattleReportRoster';
import { HotUpdateControl, type HotUpdateSummary } from './HotUpdateControl';
import { getLanSyncMenuPresentation, LanSyncDialog } from './LanSyncDialog';
import { NpcapSetupBanner } from './NpcapSetupBanner';
import { ReportStorageButton } from './ReportStorageDialog';
import { useReportPersistence } from './useReportPersistence';
import { useMetaTelemetryReporter } from './useMetaTelemetryReporter';
import { TelemetryPrivacyToggle } from '../shared/TelemetryPrivacyToggle';
import { RenderModeSetting } from './RenderModeSetting';
import { isSoloStageMode } from './combatTelemetry';
import { isCombatRound, summarizeBattleReport, type ReportSummary } from './battleReportExport';
import {
  emulatorShortLabel,
  isEmulatorClientSource,
  readHudAutoPassthrough,
  recordStorageId,
  reportWithPlayerNames,
  setReportPlayerNames,
  setReportSelfSeat,
  subscribeHudAutoPassthrough,
  updateLiveReport,
  writeHudAutoPassthrough,
  type BattleReportsBridge,
  type ClientSource,
  type HudOverlayState,
  type LanSyncState,
  type NpcapInstallState,
  type ReportFeed,
  type ReportRecords,
  type ReportSeat,
  type ReportStatus,
  type WindowLayoutState,
} from './battleReports';
import { LiteCockpitView, type LiteTab } from './LiteCockpitView';
import { buildHudCompanionOverlayData } from './hudTelemetryViewModel';
import { shopAlertExclusions } from './deckPoolAlerts';
import { ShopTargetModal } from './ShopTargetModal';
import { DesktopDialog } from './DesktopDialog';
import { TacticalEventSfxPanel } from './TacticalEventSfxPanel';
import { useTacticalEventSfx } from './tacticalRadio';
import { useShopOverlayController } from './useShopOverlayController';
import { applyDesktopTheme, readDesktopTheme, subscribeDesktopTheme, TERMINAL_THEMES, type DesktopThemeId } from './desktopTheme';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { applyFontScale, applyFontScaleKeyboardEvent, FONT_SCALES, readFontScale, subscribeFontScale, type FontScaleId } from '../shared/fontScale';
import { CareerArchiveView } from './CareerArchiveView';
import { useCareerLedger } from './useCareerLedger';
import { ExitApplicationMenuItem, WindowTitleBarControls } from './WindowTitleBarControls';
import './desktop.css';
import './battleReports.css';
import './careerArchive.css';
import './telemetryLite.css';
import './closureTheme.css';
import './terminalThemes.css';

const desktopAPI = window.electronAPI;
const ActivityCenterModal = React.lazy(() => import('../components/ActivityCenterModal'));
const AnnouncementCenterModal = React.lazy(() => import('../components/AnnouncementCenterModal'));
const BattleReportExportDialog = React.lazy(() =>
  import('./BattleReportExportDialog').then(module => ({ default: module.BattleReportExportDialog })),
);

const LITE_TABS: { id: LiteTab; label: string; Icon: typeof LayoutDashboard }[] = [
  { id: 'cockpit', label: '总览', Icon: LayoutDashboard },
  { id: 'rounds', label: '战报', Icon: Activity },
  { id: 'deck', label: '牌库', Icon: Layers },
  { id: 'telemetry', label: '伤害', Icon: BarChart3 },
  { id: 'boss', label: 'Boss', Icon: Swords },
  { id: 'preview', label: '出怪', Icon: ListTree },
];

const SHORT_STATUS: Record<ReportStatus, string> = {
  starting: '启动中',
  waiting: '待游戏',
  connecting: '待进局',
  listening: '待开局',
  permission: '需管理员',
  paused: '已暂停',
  unavailable: '不可用',
  incompatible: '未识别',
  failed: '异常',
};

const ERROR_TEXT: Partial<Record<ReportStatus, string>> = {
  permission: `实时采集需要以管理员身份运行 ${PRODUCT_BRAND.shortName}；历史战局仍可查阅与导出。`,
  unavailable: '未能在当前网络上采集；已有历史战局仍可查阅与导出。',
  incompatible: '当前游戏数据未能识别；已有历史战局仍可查阅与导出。',
  failed: `本地战报组件未启动，请重启 ${PRODUCT_BRAND.shortName}。`,
};

const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });

function isSameHudCoreState(prev: HudOverlayState | null, next: HudOverlayState | null): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.open === next.open
    && prev.locked === next.locked
    && prev.scale === next.scale
    && prev.collapsed === next.collapsed
    && prev.drawerCollapsed === next.drawerCollapsed
    && prev.leftMode === next.leftMode
    && prev.leftStyle === next.leftStyle
    && prev.shortcutAvailable === next.shortcutAvailable
    && prev.shortcut === next.shortcut
  );
}

const LiteTabPanel = React.memo(
  function LiteTabPanel({ active, children }: { active: boolean; children: React.ReactNode }) {
    return <div className="lite-tab-panel" hidden={!active}>{children}</div>;
  },
  (prev, next) => !prev.active && !next.active,
);

export default function TelemetryApp({
  previewApi,
  previewRail,
  onTogglePreviewRail,
}: {
  previewApi?: BattleReportsBridge;
  previewRail?: boolean;
  onTogglePreviewRail?(): void;
}) {
  const reportsApi = previewApi ?? desktopAPI?.battleReports;

  const [alwaysOnTop, setAlwaysOnTop] = useState(PRODUCT_BRAND.defaultAlwaysOnTop);
  const [desktopTheme, setDesktopTheme] = useState<DesktopThemeId>(readDesktopTheme);
  useEffect(() => subscribeDesktopTheme(setDesktopTheme), []);
  const handleSelectTheme = (next: DesktopThemeId) => {
    setDesktopTheme(applyDesktopTheme(next));
  };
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
  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const announcements = useAnnouncementCenter('win', plazaSession, setPlazaSession);
  const activityCenter = useActivityCenter(plazaSession, setPlazaSession);
  const [authModalState, setAuthModalState] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [adminOpenTickets, setAdminOpenTickets] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [sysMenuOpen, setSysMenuOpen] = useState(false);
  const sysMenuRef = useRef<HTMLDivElement>(null);
  const [hotUpdateSummary, setHotUpdateSummary] = useState<HotUpdateSummary | null>(null);
  const [hotUpdateOpenSignal, setHotUpdateOpenSignal] = useState(0);

  useEffect(() => {
    const existing = loadStoredPlazaSession();
    if (!existing) return;
    let alive = true;
    void fetchMe(existing.token).then(user => {
      if (!alive || loadStoredPlazaSession()?.token !== existing.token) return;
      const refreshed: PlazaSession = { ...existing, user };
      saveStoredPlazaSession(refreshed);
      setPlazaSession(refreshed);
    }).catch(error => {
      if (alive && error instanceof PlazaApiError && error.status === 401 && loadStoredPlazaSession()?.token === existing.token) {
        saveStoredPlazaSession(null);
        setPlazaSession(null);
      }
    });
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

  useEscapeLayer(sysMenuOpen, ESCAPE_PRIORITY.POPOVER, () => setSysMenuOpen(false));
  useEffect(() => {
    if (!sysMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (sysMenuRef.current && !sysMenuRef.current.contains(e.target as Node)) {
        setSysMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [sysMenuOpen]);
  const [windowMode, setWindowMode] = useState<'wide' | 'rail'>(previewRail ? 'rail' : 'wide');
  const [pinPending, setPinPending] = useState(false);
  const [layoutPending, setLayoutPending] = useState(false);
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
  const [lanState, setLanState] = useState<LanSyncState | null>(null);
  const [lanDialogOpen, setLanDialogOpen] = useState(false);
  const [hudAutoPassthrough, setHudAutoPassthrough] = useState(readHudAutoPassthrough);
  useEffect(() => subscribeHudAutoPassthrough(() => setHudAutoPassthrough(readHudAutoPassthrough())), []);

  const [records, setRecords] = useState<ReportRecords>({ history: [] });
  const reportStorage = useReportPersistence({ records, setRecords, disabled: Boolean(previewApi) });
  useMetaTelemetryReporter({ records, disabled: Boolean(previewApi) });
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [roundSubMode, setRoundSubMode] = useState<'match' | 'career'>('match');
  const [tab, setTab] = useState<LiteTab>('cockpit');
  const availableReportIds = useMemo(() => {
    const ids = new Set<string>();
    if (records.live) ids.add(recordStorageId(records.live));
    for (const item of records.history) ids.add(recordStorageId(item));
    return ids;
  }, [records.history, records.live]);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<LiteTab>>(() => new Set<LiteTab>(['cockpit']));
  const liteMainRef = useRef<HTMLElement>(null);
  const tabScrollTopRef = useRef<Partial<Record<LiteTab, number>>>({});
  const [status, setStatus] = useState<ReportStatus>('starting');
  const [failureReason, setFailureReason] = useState('');
  const [restarting, setRestarting] = useState(false);
  const [clientSource, setClientSource] = useState<ClientSource>('none');
  const [mumuPlacement, setMumuPlacement] = useState<'outside-right' | 'inside-right' | 'screen-right' | null>(null);
  const [captureTransport, setCaptureTransport] = useState<ReportFeed['captureTransport']>();
  const [npcapInstalled, setNpcapInstalled] = useState<boolean | undefined>(undefined);
  const [npcapInstall, setNpcapInstall] = useState<NpcapInstallState | undefined>(undefined);
  const [perspective, setPerspective] = useState<{ key: string; seat: ReportSeat } | null>(null);
  const [bossFilter, setBossFilter] = useState<{ key: string; round: number } | null>(null);
  const [previewFilter, setPreviewFilter] = useState<{ key: string; round: PreviewRoundFilter } | null>(null);
  const [exported, setExported] = useState<ReportSummary | null>(null);
  const [bansExpanded, setBansExpanded] = useState(false);
  useEscapeLayer(bansExpanded, ESCAPE_PRIORITY.POPOVER, () => setBansExpanded(false));
  const prevLiveKeyRef = useRef<string | undefined>(records.live?.key);

  useEffect(() => {
    setSysMenuOpen(false);
  }, [tab, windowMode]);

  useEffect(() => {
    if (previewRail !== undefined) setWindowMode(previewRail ? 'rail' : 'wide');
  }, [previewRail]);

  useEffect(() => {
    let mounted = true;
    const applyLayout = (next: WindowLayoutState) => {
      if (!mounted) return;
      setWindowMode(next.mode === 'rail' ? 'rail' : 'wide');
      setAlwaysOnTop(next.alwaysOnTop);
      if (next.clientSource !== undefined) setClientSource(next.clientSource);
      if (next.placement !== undefined) setMumuPlacement(next.placement ?? null);
    };
    let receivedHudPush = false;
    const offHud = desktopAPI?.hud?.onState(next => {
      receivedHudPush = true;
      if (mounted) setHudState(prev => (isSameHudCoreState(prev, next) ? prev : next));
    });
    const offLan = desktopAPI?.lanSync?.onState(next => {
      if (mounted) setLanState(next);
    });
    const offLayout = desktopAPI?.windowLayout?.onState?.(applyLayout);
    void desktopAPI?.hud?.getState().then(next => {
      if (mounted && !receivedHudPush) setHudState(prev => (isSameHudCoreState(prev, next) ? prev : next));
    }).catch(() => {});
    void desktopAPI?.lanSync?.getState().then(next => {
      if (mounted) setLanState(next);
    }).catch(() => {});
    void desktopAPI?.windowLayout?.getMode().then(applyLayout).catch(() => {});
    return () => {
      mounted = false;
      offHud?.();
      offLan?.();
      offLayout?.();
    };
  }, []);

  const lanMenu = getLanSyncMenuPresentation(lanState);
  const [reportEnded, setReportEnded] = useState(false);
  // 目录首次回传前不按默认路径重复加载生涯。读取失败时初始化也会结束。
  const careerLedger = useCareerLedger({ records, storageDir: reportStorage.config?.dir,
    disabled: reportStorage.initializing,
    recording: status === 'listening' && !reportEnded });
  const [feedSession, setFeedSession] = useState<string>();

  useEffect(() => {
    if (!reportsApi) return;
    let changed = false;
    let mounted = true;
    let latest: unknown;
    let latestRun: number | undefined;
    const accept = (feed: ReportFeed) => {
      setStatus(feed.status);
      setCaptureTransport(feed.captureTransport);
      setReportEnded(Boolean(feed.reportEnded));
      setFeedSession(feed.overlaySession);
      setFailureReason(feed.failureReason ?? '');
      setRestarting(Boolean(feed.restarting));
      if (feed.clientSource !== undefined) setClientSource(feed.clientSource);
      if (feed.npcapInstalled !== undefined) setNpcapInstalled(feed.npcapInstalled);
      if (feed.npcapInstall !== undefined) setNpcapInstall(feed.npcapInstall);
      if (latest === feed.report && latestRun === feed.reportRun) return;
      latest = feed.report;
      latestRun = feed.reportRun;
      try {
        const parsed = feed.report === null ? null : readBattleReport(feed.report, { assumeCurrentSeason: true });
        setRecords(previous => updateLiveReport(previous, parsed, feed.reportRun, Date.now()));
      } catch {
        setStatus('incompatible');
      }
    };
    const remove = reportsApi.onState(feed => { changed = true; accept(feed); });
    void reportsApi.getState().then(feed => { if (mounted && !changed) accept(feed); }).catch(() => {
      if (mounted && !changed) setStatus('failed');
    });
    return () => { mounted = false; remove(); };
  }, [reportsApi]);

  // 局末归档后停留复盘不白屏；新局开始自动切回实时局
  useEffect(() => {
    const prevKey = prevLiveKeyRef.current;
    const nextKey = records.live?.key;
    if (prevKey && !nextKey) {
      setOpenedKey(current => (current === null || current === prevKey ? prevKey : current));
    } else if (!prevKey && nextKey) {
      setOpenedKey(null);
    } else if (prevKey && nextKey && prevKey !== nextKey) {
      setOpenedKey(null);
    }
    prevLiveKeyRef.current = nextKey;
  }, [records.live?.key]);

  const toggleAlwaysOnTop = async () => {
    if (!desktopAPI || pinPending) return;
    setPinPending(true);
    try {
      setAlwaysOnTop(await desktopAPI.setAlwaysOnTop(!alwaysOnTop));
    } finally {
      setPinPending(false);
    }
  };

  const snapToMumu = async () => {
    if (!desktopAPI?.windowLayout?.snapToMumu || layoutPending) return;
    setLayoutPending(true);
    try {
      const next = await desktopAPI.windowLayout.snapToMumu();
      setWindowMode(next.mode === 'rail' ? 'rail' : 'wide');
      setAlwaysOnTop(next.alwaysOnTop);
      if (next.placement !== undefined) setMumuPlacement(next.placement ?? null);
    } finally {
      setLayoutPending(false);
    }
  };

  const collapseToHud = () => {
    if (!desktopAPI?.windowLayout?.collapseToHud) return;
    void desktopAPI.windowLayout.collapseToHud();
  };

  const toggleWindowMode = async () => {
    if (onTogglePreviewRail) {
      onTogglePreviewRail();
      return;
    }
    if (!desktopAPI?.windowLayout || layoutPending) return;
    setLayoutPending(true);
    try {
      const next = await desktopAPI.windowLayout.setMode(windowMode === 'rail' ? 'wide' : 'rail');
      setWindowMode(next.mode === 'rail' ? 'rail' : 'wide');
      setAlwaysOnTop(next.alwaysOnTop);
    } finally {
      setLayoutPending(false);
    }
  };

  const opened = openedKey === records.live?.key ? records.live : records.history.find(item => item.key === openedKey);
  const entry = opened ?? records.live ?? records.history[0];
  const report = entry && reportWithPlayerNames(entry);
  const liveReport = useMemo(
    () => (records.live ? reportWithPlayerNames(records.live) : null),
    [records.live],
  );
  const isLiveMatch = status === 'listening' && !reportEnded && Boolean(records.live?.report);
  const hudIsOpen = Boolean(hudState?.open);
  const hasShopOverlayUi = Boolean(desktopAPI?.gameOverlay || previewApi);
  const overlaySession = feedSession ?? records.live?.key;
  const shopOverlay = useShopOverlayController({
    sessionKey: overlaySession,
    liveReport,
    isLive: isLiveMatch,
    hasExplicitComp: false,
    comp: null,
    round: liveReport?.current ?? undefined,
    workshopLineup: null,
    bannedCovenants: liveReport?.bannedCovenants,
    productMode: 'telemetry',
  });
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
      parsed: isLiveMatch ? liveReport : null,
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
    liveReport,
    shopOverlay.prefs.companionOffsetX,
    shopOverlay.prefs.companionOffsetY,
    shopOverlay.prefs.companionScale,
    shopOverlay.prefs.companionLockVisible,
  ]);
  const handleOpenShopTargets = useCallback(() => {
    shopOverlay.openModal('pick');
  }, [shopOverlay.openModal]);
  const key = entry?.key ?? '';
  const replay = Boolean(entry && entry.key !== records.live?.key);
  const liveView = isLiveMatch && Boolean(records.live && entry?.key === records.live.key);
  const [eventSfxDialogOpen, setEventSfxDialogOpen] = useState(false);
  const excludedShopKeys = useMemo(() => new Set(shopAlertExclusions(shopOverlay.resolvedTargets)), [shopOverlay.resolvedTargets]);
  const lastPoolGuide = useRef('');
  useEffect(() => {
    if (!lanState?.enabled || !desktopAPI?.lanSync?.syncGuide) {
      lastPoolGuide.current = '';
      return;
    }
    const extra = { theme: desktopTheme, poolTargets: [...excludedShopKeys] };
    const signature = JSON.stringify(extra);
    if (signature === lastPoolGuide.current) return;
    lastPoolGuide.current = signature;
    void desktopAPI.lanSync.syncGuide({ extra })?.catch(() => {
      if (lastPoolGuide.current === signature) lastPoolGuide.current = '';
    });
  }, [desktopTheme, excludedShopKeys, lanState?.enabled]);
  const eventSfx = useTacticalEventSfx({
    report: liveReport,
    live: liveView,
    targetKeys: excludedShopKeys,
    isLiteBrand: true,
  });
  const canExport = Boolean(report && (report.rounds.some(isCombatRound) || (report.telemetry?.operators.length ?? 0) > 0));
  const soloStage = isSoloStageMode(report?.mode);
  const activeTab: LiteTab = soloStage ? 'telemetry' : tab;
  const visibleTabs = soloStage ? LITE_TABS.filter(t => t.id === 'telemetry') : LITE_TABS;
  const seat = perspective?.key === key ? perspective.seat : report?.self ?? null;
  const previewRound = previewFilter?.key === key ? previewFilter.round : replay ? 'all' : 'follow';
  const bossNumber = bossFilter?.key === key ? bossFilter.round : defaultBossRound(report);
  const bossEncounterReference = activeTab === 'boss' && report ? (
    <LeaderInlineBar report={report} round={bossNumber} />
  ) : null;
  const liveRound = report?.current || report?.rounds.at(-1)?.number || null;

  useEffect(() => {
    setVisitedTabs(prev => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  useEffect(() => {
    tabScrollTopRef.current = {};
    if (liteMainRef.current) liteMainRef.current.scrollTop = 0;
  }, [key]);

  useEffect(() => {
    if (liteMainRef.current) {
      liteMainRef.current.scrollTop = tabScrollTopRef.current[activeTab] ?? 0;
    }
  }, [activeTab, windowMode]);

  useEffect(() => {
    const hud = desktopAPI?.hud;
    const offAction = hud?.onAction?.((action) => {
      if (isHudNewMatchAction(action)) {
        setOpenedKey(null);
        setPerspective(null);
        setBossFilter(null);
        setPreviewFilter(null);
      }
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key !== HUD_CMD_STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as { type?: string };
        if (parsed?.type === 'new-match') {
          setOpenedKey(null);
          setPerspective(null);
          setBossFilter(null);
          setPreviewFilter(null);
        }
      } catch {
        // ignore malformed storage message
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      offAction?.();
      window.removeEventListener('storage', onStorage);
    };
  }, [desktopAPI?.hud]);

  const isEmulator = isEmulatorClientSource(clientSource);
  const emulatorLabel = emulatorShortLabel(clientSource);

  const showMissingDriver = npcapInstalled === false && !restarting && (status === 'waiting' || status === 'connecting');
  const statusTone = replay
    ? 'replay'
    : showMissingDriver || restarting
      ? 'warn'
      : liveView
        ? 'live'
        : ['permission', 'unavailable', 'incompatible', 'failed'].includes(status)
          ? 'error'
          : 'idle';

  const openRecord = (recordKey: string | null) => {
    setOpenedKey(recordKey);
    setPerspective(null);
    setBossFilter(null);
    setPreviewFilter(null);
  };

  const handleJumpToReport = useCallback((sourceReportId: string) => {
    const matched = (records.live && recordStorageId(records.live) === sourceReportId)
      ? records.live
      : records.history.find(item => recordStorageId(item) === sourceReportId);
    if (!matched) return;
    openRecord(matched.key === records.live?.key ? null : matched.key);
    setRoundSubMode('match');
    setTab('rounds');
  }, [records.history, records.live]);

  const showPreview = (round: PreviewRoundFilter) => {
    setPreviewFilter({ key, round });
    setTab('preview');
  };

  const selectBossRound = (round: number) => {
    if (round >= 1 && round <= 15) setBossFilter({ key, round });
  };

  const showHotUpdateBtn = Boolean(hotUpdateSummary?.hasUpdate);
  const showSnapBtn = Boolean(isEmulator && desktopAPI?.windowLayout?.snapToMumu);
  const showWindowModeBtn = Boolean(desktopAPI?.windowLayout || onTogglePreviewRail);
  const showCollapseHudBtn = Boolean(desktopAPI?.windowLayout?.collapseToHud && (isEmulator || windowMode === 'rail'));
  const showHudToggleBtn = Boolean(desktopAPI?.hud);
  const showUnlockHudBtn = Boolean(desktopAPI?.hud && hudState?.open && hudState?.locked && !hudAutoPassthrough);
  const hasMumuTools = showSnapBtn || showCollapseHudBtn || (isEmulator && showWindowModeBtn);
  const hasDenseTools = hasMumuTools || (showHotUpdateBtn && showUnlockHudBtn);
  const statusText = replay
    ? '回放'
    : showMissingDriver
      ? '未装 Npcap'
      : restarting
        ? '自动重连中…'
        : liveView
          ? (windowMode === 'rail' || hasDenseTools
              ? `${isEmulator ? `${emulatorLabel} · ` : ''}${liveRound !== null ? `R${String(liveRound).padStart(2, '0')} 记录中` : '记录中'}`
              : `${isEmulator ? `${emulatorLabel} · ` : ''}${liveRound !== null ? `记录中 R${String(liveRound).padStart(2, '0')}` : '记录中'}`)
          : isEmulator
            ? (['waiting', 'connecting', 'listening'].includes(status) ? `${emulatorLabel} · 待进局` : `${emulatorLabel} · ${SHORT_STATUS[status]}`)
            : SHORT_STATUS[status];
  const hotUpdateShortLabel = hotUpdateSummary?.isReady ? '重启生效' : '有更新';
  const hotUpdateTitle = hotUpdateSummary?.label
    ? `${hotUpdateSummary.label} · 点击查看并应用热更新`
    : '查看可用热更新并应用';
  const showingNpcapMissingBanner = Boolean(!previewApi && reportsApi?.installNpcap && npcapInstalled === false);
  const isDuplicateNpcapError = Boolean(
    showingNpcapMissingBanner
    && !restarting
    && failureReason
    && /(?:未检测到|未安装|缺少)\s*npcap|npcap\s*(?:驱动|未安装|缺失)/i.test(failureReason),
  );
  const showTopErrorBar = Boolean(!previewApi && (restarting || ERROR_TEXT[status]) && !isDuplicateNpcapError);

  return (
    <div className="lite-app desktop-app" data-window-mode={windowMode} data-active-tab={activeTab} data-dense-tools={hasDenseTools ? 'true' : undefined}>
      {/* Row 1: 40px Single-Row Master Instrument Bar */}
      <header className="lite-topbar" data-dense-tools={hasDenseTools ? 'true' : undefined}>
        <div className="lite-brand">
          <span className="lite-brand-chip">LITE</span>
          <span className="lite-brand-name font-display">{PRODUCT_BRAND.shortName}</span>
        </div>

        <span className="lite-status-pill" data-tone={statusTone} role="status" title={reportProgress(report, liveView).label}>
          <span className="lite-dot" aria-hidden="true" />
          <span>{statusText}</span>
        </span>

        <nav className="lite-nav" aria-label="战报仪视图">
          {visibleTabs.map(({ id, label, Icon }) => {
            const count = id === 'deck'
              ? report?.deckPool?.operators.length
              : id === 'telemetry'
                ? (report?.telemetry?.operators.length || undefined)
                : undefined;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={activeTab === id}
                onClick={() => {
                  if (id !== tab && id === 'preview') setPreviewFilter(null);
                  setTab(id);
                }}
              >
                <Icon size={13} />
                <span>{id === 'rounds' && replay ? '回放' : label}</span>
                {count ? <i>{count}</i> : null}
              </button>
            );
          })}
        </nav>

        <div className="lite-tools">
          <HotUpdateControl
            variant="lite"
            headless
            externalOpenSignal={hotUpdateOpenSignal}
            onSummaryChange={setHotUpdateSummary}
          />
          {showHotUpdateBtn && hotUpdateSummary && (
            <button
              type="button"
              className={`lite-tool-btn d-hotupdate-alert-btn${hotUpdateSummary.isReady ? ' is-ready' : ''}`}
              title={hotUpdateTitle}
              onClick={() => setHotUpdateOpenSignal(n => n + 1)}
            >
              <Download size={12} />
              <span>{hotUpdateShortLabel}</span>
            </button>
          )}
          <button
            type="button"
            className={`lite-tool-btn lite-secondary-tool${replay ? ' is-highlight' : ''}`}
            disabled={!canExport}
            aria-label="导出离线战报文档"
            title={canExport ? '导出离线战报文档 (HTML/PNG)' : '尚无实战回合可导出'}
            onClick={() => {
              if (entry && report && canExport) {
                setExported(summarizeBattleReport(entry, report, liveView, new Date()));
              }
            }}
          >
            <FileDown size={13} />
            <span>导出</span>
          </button>

          <button
            type="button"
            className={`lite-tool-btn lite-secondary-tool${eventSfx.activeRuleId ? ' is-highlight' : ''}`}
            aria-pressed={eventSfxDialogOpen}
            aria-label="关键事件提示音"
            title={eventSfx.config.enabled ? '关键事件提示音设置（已开启）' : '关键事件提示音设置（已关闭）'}
            onClick={() => {
              setSysMenuOpen(false);
              setEventSfxDialogOpen(true);
            }}
          >
            {eventSfx.config.enabled ? <Bell size={13} /> : <BellOff size={13} />}
            <span>提示音</span>
          </button>

          {showSnapBtn && (
            <button
              type="button"
              className={`lite-tool-btn lite-secondary-tool${mumuPlacement ? ' is-active' : ''}`}
              disabled={layoutPending}
              aria-label={`吸附到${emulatorLabel}窗口右侧`}
              title={mumuPlacement === 'inside-right' ? `重新吸附 ${emulatorLabel} 窗口（右侧空间不足，内侧叠放）` : `吸附定位到 ${emulatorLabel} 窗口右侧`}
              onClick={() => void snapToMumu()}
            >
              <Crosshair size={13} />
              <span>吸附</span>
            </button>
          )}

          {showWindowModeBtn && (
            <button
              type="button"
              className="lite-tool-btn lite-secondary-tool"
              aria-pressed={windowMode === 'rail'}
              aria-label={windowMode === 'rail' ? '切回宽屏视图' : '切到侧边栏视图'}
              disabled={layoutPending}
              title={
                windowMode === 'rail'
                  ? '切回宽屏视图（1180×740）'
                  : isEmulator
                    ? `切到侧边栏并吸附 ${emulatorLabel} 窗口右侧`
                    : '切到 460px 侧边栏贴在游戏旁边'
              }
              onClick={() => void toggleWindowMode()}
            >
              {windowMode === 'rail' ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
              <span>{windowMode === 'rail' ? '宽屏' : '侧边栏'}</span>
            </button>
          )}

          {showCollapseHudBtn && (
            <button
              type="button"
              className="lite-tool-btn lite-secondary-tool is-active"
              aria-label="收起至HUD"
              title="收起侧栏至模拟器顶部微缩悬浮条（点悬浮条「侧栏」随时展开）"
              onClick={collapseToHud}
            >
              <PanelTopClose size={13} />
              <span>收起至HUD</span>
            </button>
          )}

          {showHudToggleBtn && (
            <button
              type="button"
              className="lite-tool-btn lite-secondary-tool"
              aria-pressed={Boolean(hudState?.open)}
              aria-label={hudState?.open ? '隐藏悬浮窗' : '显示悬浮窗'}
              title="显示或隐藏悬浮窗（右键重置位置）"
              onClick={toggleHud}
              onContextMenu={(e) => {
                e.preventDefault();
                recallHud();
              }}
            >
              <AppWindow size={13} />
              <span>悬浮窗</span>
            </button>
          )}
          {desktopAPI?.lanSync && lanState && (
            <button
              type="button"
              className={`lite-tool-btn lite-secondary-tool d-lan-top-btn${lanMenu.isLive ? ' is-active is-live' : ''}`}
              aria-pressed={lanMenu.isLive}
              aria-label="无线网页副屏"
              title={lanMenu.isLive ? `${lanMenu.label}（${lanMenu.meta}，点击管理二维码与连接）` : '打开手机/平板无线网页副屏（扫码免装）'}
              onClick={() => {
                setSysMenuOpen(false);
                setLanDialogOpen(true);
              }}
            >
              <Smartphone size={13} />
              <span>副屏</span>
              {lanMenu.isLive && <span className="d-lan-live-dot" aria-hidden="true" />}
            </button>
          )}
          {showUnlockHudBtn && (
            <button
              type="button"
              className="lite-tool-btn is-highlight lite-unlock-hud-btn"
              title="悬浮窗当前处于鼠标穿透锁定状态，点击立即解锁穿透"
              aria-label="解锁悬浮窗鼠标穿透"
              onClick={() => {
                writeHudAutoPassthrough(false);
                void desktopAPI?.hud?.setLocked(false);
              }}
            >
              <Unlock size={13} />
              <span className="lite-unlock-label-full">解锁穿透</span>
              <span className="lite-unlock-label-short" aria-hidden="true">穿透</span>
            </button>
          )}

          {desktopAPI && (
            <button
              type="button"
              className="lite-tool-btn d-pin-icon-btn"
              aria-pressed={alwaysOnTop}
              disabled={pinPending}
              title={alwaysOnTop ? '已置顶（点击取消置顶）' : '切换系统窗口置顶'}
              aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              onClick={() => void toggleAlwaysOnTop()}
            >
              <Pin size={13} />
            </button>
          )}

          <button type="button" className="lite-tool-btn lite-secondary-tool d-ticket-top-btn" {...announcements.button}>
            <Megaphone size={12} /><span>公告</span>{announcements.badge}
          </button>
          <button type="button" className="lite-tool-btn lite-secondary-tool d-ticket-top-btn" {...activityCenter.button}>
            <Gift size={12} /><span>活动</span>{activityCenter.dots}
          </button>
          <button
            type="button"
            className={`lite-tool-btn lite-secondary-tool d-ticket-top-btn${adminOpenTickets > 0 ? ' has-alert' : ''}`}
            aria-label="提交反馈工单"
            title="提交 Bug 反馈与功能建议（支持 Ctrl+V 贴图 / 上传短视频）"
            onClick={() => setTicketModalOpen(true)}
          >
            <MessageSquarePlus size={12} />
            <span>工单</span>
            {adminOpenTickets > 0 && <span className="d-ticket-badge">{adminOpenTickets}</span>}
          </button>

          <div className="d-sysmenu-wrap" ref={sysMenuRef}>
            <button
              type="button"
              className={`lite-tool-btn d-sysmenu-trigger${sysMenuOpen ? ' is-open' : ''}${plazaSession ? ' is-authed' : ''}`}
              aria-expanded={sysMenuOpen}
              aria-haspopup="menu"
              title="账号、主题切换、工单反馈与版本更新"
              onClick={() => setSysMenuOpen(v => !v)}
            >
              {plazaSession ? <User size={12} /> : <SlidersHorizontal size={12} />}
              <span className="d-sysmenu-trigger-label">
                {plazaSession ? plazaSession.user.nickname : '菜单'}
              </span>
              {(adminOpenTickets > 0 || hotUpdateSummary?.hasUpdate) && (
                <span className="d-sysmenu-dot" aria-hidden="true" />
              )}
              <ChevronDown size={11} className={`d-sysmenu-chev${sysMenuOpen ? ' is-open' : ''}`} />
            </button>

            {sysMenuOpen && (
              <div className="d-sysmenu-popover" role="menu" aria-label="系统与账号菜单">
                <div className="d-sysmenu-account">
                  <div className="d-sysmenu-avatar" aria-hidden="true">
                    {plazaSession ? plazaSession.user.nickname.slice(0, 1).toUpperCase() : <User size={14} />}
                  </div>
                  <div className="d-sysmenu-account-meta">
                    <strong>{plazaSession ? plazaSession.user.nickname : '未登录社区账号'}</strong>
                    <small>{plazaSession ? plazaSession.user.email : '登录后可提交反馈工单与附件'}</small>
                  </div>
                  <button
                    type="button"
                    className="d-button d-small"
                    onClick={() => {
                      setSysMenuOpen(false);
                      setAuthModalState({ open: true });
                    }}
                  >
                    {plazaSession ? '管理' : '登录'}
                  </button>
                </div>

                <div className="d-sysmenu-section">
                  <span className="d-sysmenu-label">界面主题</span>
                  <div className="d-sysmenu-theme-seg" role="radiogroup" aria-label="主题切换">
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
                          onClick={() => handleSelectTheme(t.id)}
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
                    <MessageSquarePlus size={14} />
                    <span className="d-sysmenu-item-text">工单与意见反馈</span>
                    {adminOpenTickets > 0 ? (
                      <span className="d-sysmenu-item-meta is-hot">{adminOpenTickets} 待处理</span>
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

                  {desktopAPI?.lanSync && lanState && (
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

                  {desktopAPI?.hotUpdate && (
                    <button
                      type="button"
                      role="menuitem"
                      className="d-sysmenu-item"
                      onClick={() => {
                        setSysMenuOpen(false);
                        setHotUpdateOpenSignal(n => n + 1);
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
        </div>
        <WindowTitleBarControls compact hideMaximize={windowMode === 'rail'} className="lite-win-controls" />
      </header>

      {/* Row 2: 34px Compact Context Strip (History + Ban Covenants + 4-Seat Roster) */}
      <div className="lite-subbar d-report-shell">
        <DarkSelectMenu
          className="d-match-select"
          compact
          ariaLabel="选择对局"
          value={entry && entry.key !== records.live?.key ? entry.key : ''}
          options={[
            {
              value: '',
              label: `${records.live?.label ?? '实时战报'}（当前）`,
              sublabel: records.live ? (records.live.report.difficulty || '进行中') : SHORT_STATUS[status],
            },
            ...records.history.map(item => ({
              value: item.key,
              label: item.label,
              sublabel: [dateTime.format(item.seenAt), item.report.difficulty].filter(Boolean).join(' · '),
            })),
          ]}
          onChange={next => openRecord(next || null)}
        />

        <ReportStorageButton storage={reportStorage} history={records.history} hasLive={Boolean(records.live)} onSelect={k => openRecord(k)} compact />

        {report?.difficulty && <span className="lite-diff-badge">{report.difficulty}</span>}

        {report && report.bannedCovenants.length > 0 && (
          <div className="lite-bans" data-expanded={bansExpanded} aria-label="本局禁选盟约">
            <button
              type="button"
              className="lite-bans-toggle"
              aria-expanded={bansExpanded}
              onClick={() => setBansExpanded(v => !v)}
              title="点击展开或收起本局禁选盟约"
            >
              禁选 {report.bannedCovenants.length} 项 {bansExpanded ? '▴' : '▾'}
            </button>
            <div className="lite-bans-list">
              <span className="lite-bans-label">BAN</span>
              {report.bannedCovenants.map(name => (
                <span key={name} className="lite-ban-chip">{name}</span>
              ))}
            </div>
          </div>
        )}

        {entry && report && (
          <BattleReportRoster
            key={entry.key}
            entry={entry}
            report={report}
            seat={seat}
            onViewSeat={s => setPerspective({ key, seat: s })}
            onResetPerspective={() => setPerspective(null)}
            onSave={names => setRecords(previous => setReportPlayerNames(previous, entry.key, names))}
            onSetSelfSeat={value => {
              setRecords(previous => setReportSelfSeat(previous, entry.key, value));
              setPerspective(null);
            }}
          />
        )}
      </div>

      {mumuPlacement === 'inside-right' && (
        <div className="lite-inside-alert" role="status">
          <span>
            <AlertTriangle size={12} />
            当前内侧叠放于 {emulatorLabel} 右侧（桌面空间不足）
          </span>
          {desktopAPI?.windowLayout?.collapseToHud && (
            <button type="button" onClick={collapseToHud}>
              挡商店时点此收起至HUD ▸
            </button>
          )}
        </div>
      )}

      {/* Row 3: Scrollable Instrument Viewport */}
      <main
        ref={liteMainRef}
        className="lite-main"
        onScroll={(e) => {
          tabScrollTopRef.current[activeTab] = e.currentTarget.scrollTop;
        }}
      >
        <div className="lite-main-inner d-report-shell">
          {showTopErrorBar && (
            <div className="d-warning d-report-error" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
              <span>{failureReason || ERROR_TEXT[status]}</span>
              {reportsApi && (
                <span style={{ display: 'inline-flex', gap: '6px', flexShrink: 0 }}>
                  {!restarting && (
                    <button
                      type="button"
                      className="d-button d-small"
                      onClick={() => {
                        if (reportsApi.restart) void reportsApi.restart();
                        else void reportsApi.setEnabled(true);
                      }}
                    >
                      <RotateCcw size={13} />立即重启采集
                    </button>
                  )}
                  <button type="button" className="d-button d-small" onClick={() => void reportsApi.showDiagnostics()}>
                    查看诊断
                  </button>
                </span>
              )}
            </div>
          )}
          {!previewApi && reportsApi && (
            <NpcapSetupBanner api={reportsApi} npcapInstalled={npcapInstalled} installState={npcapInstall} />
          )}

          {!reportsApi ? (
            <section className="lite-card">
              <div className="lite-empty-inline">
                请在 Windows 桌面端运行 {PRODUCT_BRAND.name} 以启用本机实时采集，或在开发模式下打开 <code>?lite-demo</code> 预演。
              </div>
            </section>
          ) : (
            <>
              {(activeTab === 'cockpit' || visitedTabs.has('cockpit')) && (
                <LiteTabPanel active={activeTab === 'cockpit'}>
                  <LiteCockpitView
                    report={report}
                    seat={seat}
                    live={liveView}
                    status={status}
                    npcapInstalled={npcapInstalled}
                    captureTransport={captureTransport}
                    history={records.history}
                    onSelectRecord={openRecord}
                    onSelectSeat={s => setPerspective({ key, seat: s })}
                    onResetPerspective={() => setPerspective(null)}
                    onJumpTab={next => next === 'preview' ? showPreview('all') : setTab(next)}
                    onOpenHud={desktopAPI?.hud ? () => void desktopAPI.hud?.setOpen(true) : undefined}
                    shopOverlay={hasShopOverlayUi ? shopOverlay.barState : undefined}
                  />
                </LiteTabPanel>
              )}
              {(activeTab === 'rounds' || visitedTabs.has('rounds')) && (
                <LiteTabPanel active={activeTab === 'rounds'}>
                  <div className="d-report-domain-switch is-lite" role="tablist" aria-label="战报子视图">
                    <div className="d-report-domain-tabs">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={roundSubMode === 'match'}
                        className={roundSubMode === 'match' ? 'is-active' : undefined}
                        onClick={() => setRoundSubMode('match')}
                      >
                        单局战报
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={roundSubMode === 'career'}
                        className={roundSubMode === 'career' ? 'is-active' : undefined}
                        onClick={() => setRoundSubMode('career')}
                      >
                        生涯档案
                        {careerLedger.activeCount > 0 && <i>{careerLedger.activeCount}</i>}
                      </button>
                    </div>
                    <span className="d-report-domain-hint">
                      {roundSubMode === 'career' ? '个人卫戍生涯档案与默契统计' : '逐回合实时态势'}
                    </span>
                  </div>
                  {roundSubMode === 'career' ? (
                    <CareerArchiveView
                      entries={careerLedger.entries}
                      loading={reportStorage.initializing || careerLedger.loading}
                      backfillCount={careerLedger.backfillCount}
                      availableReportIds={availableReportIds}
                      onJumpToReport={handleJumpToReport}
                    />
                  ) : (
                    <RoundMatrix key={key} report={report} seat={seat} live={liveView} onPreview={() => showPreview('all')} />
                  )}
                </LiteTabPanel>
              )}
              {(activeTab === 'deck' || visitedTabs.has('deck')) && (
                <LiteTabPanel active={activeTab === 'deck'}>
                  <BattleReportDeckPool
                    key={key}
                    report={report}
                    onOpenShopTargets={hasShopOverlayUi ? handleOpenShopTargets : undefined}
                  />
                </LiteTabPanel>
              )}
              {(activeTab === 'telemetry' || visitedTabs.has('telemetry')) && (
                <LiteTabPanel active={activeTab === 'telemetry'}>
                  <BattleReportTelemetry key={key} report={report} />
                </LiteTabPanel>
              )}
              {(activeTab === 'boss' || visitedTabs.has('boss')) && (
                <LiteTabPanel active={activeTab === 'boss'}>
                  <BossDamage report={report} seat={seat} number={bossNumber} onRound={selectBossRound} reference={bossEncounterReference} onPreview={showPreview} />
                </LiteTabPanel>
              )}
              {(activeTab === 'preview' || visitedTabs.has('preview')) && (
                <LiteTabPanel active={activeTab === 'preview'}>
                  <SpawnPreview
                    key={key}
                    active={activeTab === 'preview'}
                    report={report}
                    live={liveView}
                    filter={previewRound}
                    onSelect={round => setPreviewFilter({ key, round })}
                  />
                </LiteTabPanel>
              )}
            </>
          )}
        </div>
      </main>

      {exported && (
        <React.Suspense fallback={null}>
          <BattleReportExportDialog report={exported} onClose={() => setExported(null)} />
        </React.Suspense>
      )}
      {lightboxImage && (
        <ImageLightboxModal
          initialUrl={lightboxImage.url}
          initialTitle={lightboxImage.title}
          onClose={() => setLightboxImage(null)}
        />
      )}
      {announcements.open && <React.Suspense fallback={null}>
        <AnnouncementCenterModal center={announcements} onOpenActivity={activityCenter.openActivity} />
      </React.Suspense>}
      {activityCenter.open && <React.Suspense fallback={null}>
        <ActivityCenterModal center={activityCenter} onRequireAuth={hint => setAuthModalState({ open: true, hint })} />
      </React.Suspense>}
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
        activeTheme={desktopTheme}
        onClose={() => setTicketModalOpen(false)}
        onRequireAuth={hint => setAuthModalState({ open: true, hint })}
        onOpenImage={(url, title) => setLightboxImage({ url, title })}
        onAdminOpenCountChange={setAdminOpenTickets}
      />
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
          report={liveReport}
          hasExplicitComp={false}
          comp={null}
          bannedCovenants={liveReport?.bannedCovenants}
          prefs={shopOverlay.prefs}
          onUpdatePrefs={shopOverlay.updatePrefs}
          safeGpu={shopOverlay.safeGpu}
          productMode="telemetry"
          initialView={shopOverlay.modalInitialView}
        />
      )}
      {eventSfxDialogOpen && (
        <DesktopDialog
          title="关键事件提示音"
          dialogClassName="d-sfx-lite-dialog"
          onClose={() => setEventSfxDialogOpen(false)}
        >
          <TacticalEventSfxPanel controller={eventSfx} isLiteBrand hasBgm={false} />
        </DesktopDialog>
      )}
    </div>
  );
}
