// 青逝痕 Tenkinoko 制作
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AppWindow,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Crosshair,
  Download,
  FileDown,
  Layers,
  LayoutDashboard,
  Maximize2,
  MessageSquarePlus,
  Palette,
  PanelTopClose,
  Pin,
  Radio,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Stethoscope,
  Unlock,
  X,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { WindowTitleBarControls } from './WindowTitleBarControls';
import { TacticalRichText } from '../components/TacticalRichText';
import type { SharedReportViewState } from './BattleReportsView';
import { loadoutSummary } from '../components/guidePresentation';
import { OperatorAvatar } from '../components/OperatorAvatar';
import {
  ALL_CORE_COVENANT_NAMES,
  ALL_SUB_COVENANT_NAMES,
  META_COMPS,
  type MetaCompGuide,
} from '../data/strongholdData';
import { CURRENT_SEQUENCE_ID, resolveCompSequence } from '../data/seasonCatalog';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { isCorrection, roundGuideTargets, roundTierBadge } from '../mobile/guideContent';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import {
  classifyBannedOperators,
  getRecommendedPaceForRound,
  matchesCovenantQuery,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
  type BanPickState,
} from '../utils/tacticalLogic';
import { detectUnownedOperatorsFromReport } from '../utils/operatorOwnership';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { deriveBanScanDisplay, type BattleBanSyncState } from './battleBanSync';
import {
  defaultBossRound,
  groupForecastWaves,
  reportBossRounds,
  REPORT_ROUNDS,
  type PreviewRoundFilter,
} from './battleReportData';
import { BattleReportDeckPool } from './BattleReportDeckPool';
import {
  buildDeckMatchKey,
  readPersistedWishlist,
  WISHLIST_STORAGE_PREFIX,
} from './deckWishlistStorage';
import { isCombatRound, summarizeBattleReport, type ReportSummary } from './battleReportExport';
import { BattleReportExportDialog } from './BattleReportExportDialog';
import { BossDamage, seatDisplayText } from './BattleReportPanels';
import { RoundMatrix } from './BattleReportRounds';
import { EnemyAvatar, SpawnPreview } from './BattleReportSpawns';
import { BattleReportTelemetry, CompactOperatorBadge } from './BattleReportTelemetry';
import { SeatTelemetryStrip } from './SeatTelemetryStrip';
import {
  emulatorShortLabel,
  isEmulatorClientSource,
  readHudAutoPassthrough,
  reportWithPlayerNames,
  subscribeHudAutoPassthrough,
  writeHudAutoPassthrough,
  captureChannel,
  type BattleReportsBridge,
  type ReportFeed,
  type ClientSource,
  type HudOverlayState,
  type MumuWindowBounds,
  type NpcapInstallState,
  type ReportRecords,
  type ReportSeat,
  type ReportStatus,
} from './battleReports';
import { isSoloMode, type DeckPoolOperator } from './combatTelemetry';
import { computeOperatorOdds } from './deckPoolMath';
import { HotUpdateControl, type HotUpdateSummary } from './HotUpdateControl';
import { NpcapSetupBanner } from './NpcapSetupBanner';
import { ShopTargetInlineBar } from './ShopTargetModal';
import { extractCanonicalEquipNamesFromTexts, SHOP_TARGETS_STORAGE_KEY } from './shopTargetStore';
import type { ShopOverlayBarState } from './useShopOverlayController';
import { applyDesktopTheme, getTerminalThemeMeta, nextTerminalTheme, readDesktopTheme, subscribeDesktopTheme, type DesktopThemeId } from './desktopTheme';
import {
  applyFontScale,
  applyFontScaleKeyboardEvent,
  getFontScaleMeta,
  nextFontScale,
  readFontScale,
  subscribeFontScale,
  type FontScaleId,
} from '../shared/fontScale';
import './desktop.css';
import './battleReports.css';
import './mumuDrawer.css';
import './closureTheme.css';
import './terminalThemes.css';

type DrawerTab = 'overview' | 'guide' | 'deck' | 'report';
type ReportSubTab = 'rounds' | 'boss' | 'telemetry' | 'preview';

const pctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const EMPTY_STRING_LIST: string[] = [];

function fmtPct(prob: number): string {
  if (prob <= 0) return '0%';
  if (prob < 0.001) return '<0.1%';
  return `${pctFmt.format(prob * 100)}%`;
}

function normalizeOpName(raw: string): string {
  const resolved = resolveOperatorAvatars(raw);
  if (resolved[0]?.cleanName) return resolved[0].cleanName;
  return raw.replace(/["“”'‘’「」『』]/g, '').trim();
}

function cleanOpLabel(raw: string): string {
  return raw.replace(/["“”'‘’「」『』]/g, '').trim();
}

function formatCompactFitBadge(ev: { status: 'optimal' | 'viable' | 'blocked'; score: number }): string {
  if (ev.status === 'optimal') return `适配 ${ev.score}分`;
  if (ev.status === 'viable') return `${ev.score}分·可调`;
  return `${ev.score}分·受限`;
}

export interface MumuDrawerAppProps {
  visible?: boolean;
  records: ReportRecords;
  reportStatus: ReportStatus;
  failureReason?: string;
  restarting?: boolean;
  clientSource: ClientSource;
  mumuWindow?: MumuWindowBounds | null;
  placement?: 'outside-right' | 'inside-right' | 'screen-right' | null;
  captureTransport?: ReportFeed['captureTransport'];
  npcapInstalled?: boolean;
  npcapInstall?: NpcapInstallState;
  reportsApi?: BattleReportsBridge;
  banState: BanPickState;
  onChangeBanState: React.Dispatch<React.SetStateAction<BanPickState>>;
  banSync: BattleBanSyncState;
  onResyncBans(): void;
  onScanWindow?(): void;
  onAcceptOcr?(): void;
  onClearBans(): Promise<void>;
  selectedCompId: string;
  onSelectCompId(id: string): void;
  onExitComp?(): void;
  currentRound: number;
  autoFollowRound: boolean;
  onToggleAutoFollow(): void;
  onChangeRound(round: number): void;
  hudState: HudOverlayState | null;
  alwaysOnTop?: boolean;
  pinPending?: boolean;
  onToggleAlwaysOnTop?(): void;
  onSnapMumu?(): void;
  onExpandWide?(): void;
  onCollapseToHud?(): void;
  onShowDiagnostics?(): void;
  customComps?: MetaCompGuide[];
  plazaComps?: MetaCompGuide[];
  plazaSyncError?: string | null;
  plazaSyncing?: boolean;
  onRefreshPlaza?(): void;
  onOpenTickets?(): void;
  onOpenLanSync?(): void;
  hotUpdateSummary?: HotUpdateSummary | null;
  onOpenHotUpdate?(): void;
  lanEnabled?: boolean;
  guideStage?: 'picker' | 'detail';
  shopOverlay?: ShopOverlayBarState;
  sharedReportView?: SharedReportViewState;
  sourceDomain?: 'guide' | 'workshop' | 'reports' | 'reference' | 'fun';
}

export default function MumuDrawerApp({
  visible = true,
  records,
  reportStatus,
  failureReason,
  restarting,
  clientSource,
  placement,
  captureTransport,
  npcapInstalled,
  npcapInstall,
  reportsApi,
  banState,
  onChangeBanState,
  banSync,
  onResyncBans,
  onScanWindow,
  onAcceptOcr,
  onClearBans,
  selectedCompId,
  onSelectCompId,
  onExitComp,
  currentRound,
  autoFollowRound,
  onToggleAutoFollow,
  onChangeRound,
  hudState,
  alwaysOnTop = false,
  pinPending = false,
  onToggleAlwaysOnTop,
  onSnapMumu,
  onExpandWide,
  onCollapseToHud,
  onShowDiagnostics,
  customComps,
  plazaComps,
  plazaSyncError,
  plazaSyncing = false,
  onRefreshPlaza,
  onOpenTickets,
  onOpenLanSync,
  hotUpdateSummary,
  onOpenHotUpdate,
  lanEnabled = false,
  guideStage = 'picker',
  shopOverlay,
  sharedReportView,
  sourceDomain,
}: MumuDrawerAppProps) {
  const [desktopTheme, setDesktopTheme] = useState<DesktopThemeId>(readDesktopTheme);
  useEffect(() => subscribeDesktopTheme(setDesktopTheme), []);
  const handleToggleTheme = () => {
    setDesktopTheme(applyDesktopTheme(nextTerminalTheme(desktopTheme)));
  };
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const next = applyFontScaleKeyboardEvent(e);
      if (next) setFontScale(next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);
  const initialLiveMatch = Boolean(records.live?.report && records.live.report.rounds.length > 0);
  const initialDrawerTab: DrawerTab = sourceDomain === 'reports'
    ? 'report'
    : (initialLiveMatch ? 'overview' : 'guide');
  const [activeTab, setActiveTab] = useState<DrawerTab>(initialDrawerTab);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<DrawerTab>>(
    () => new Set<DrawerTab>([initialDrawerTab]),
  );
  const prevVisibleRef = useRef<boolean>(visible);
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!wasVisible && visible && sourceDomain === 'reports') {
      setVisitedTabs(prev => (prev.has('report') ? prev : new Set([...prev, 'report'])));
      setActiveTab('report');
    }
  }, [sourceDomain, visible]);
  const activeTabRef = useRef<DrawerTab>(activeTab);
  activeTabRef.current = activeTab;
  const autoSwitchedMatchKeyRef = useRef<string | null>(
    initialLiveMatch && records.live?.key ? records.live.key : null,
  );
  const [localReportSubTab, setLocalReportSubTab] = useState<ReportSubTab>('rounds');
  const reportSubTab: ReportSubTab = sharedReportView && sharedReportView.tab !== 'deck'
    ? sharedReportView.tab
    : localReportSubTab;
  const setReportSubTab = useCallback((nextSub: ReportSubTab) => {
    setLocalReportSubTab(nextSub);
    sharedReportView?.setTab(nextSub);
  }, [sharedReportView]);
  const [visitedReportSubTabs, setVisitedReportSubTabs] = useState<ReadonlySet<ReportSubTab>>(() => new Set<ReportSubTab>([reportSubTab]));
  useEffect(() => {
    setVisitedReportSubTabs(prev => (prev.has(reportSubTab) ? prev : new Set([...prev, reportSubTab])));
  }, [reportSubTab]);
  const bodyRef = useRef<HTMLElement>(null);
  const tabScrollRef = useRef<Record<DrawerTab, number>>({
    overview: 0,
    guide: 0,
    deck: 0,
    report: 0,
  });

  const switchDrawerTab = useCallback((nextTab: DrawerTab) => {
    if (bodyRef.current) {
      tabScrollRef.current[activeTab] = bodyRef.current.scrollTop;
    }
    setVisitedTabs(prev => (prev.has(nextTab) ? prev : new Set([...prev, nextTab])));
    setActiveTab(nextTab);
  }, [activeTab]);

  const switchReportSubTab = useCallback((nextSub: ReportSubTab) => {
    setVisitedReportSubTabs(prev => (prev.has(nextSub) ? prev : new Set([...prev, nextSub])));
    setReportSubTab(nextSub);
    tabScrollRef.current.report = 0;
    if (activeTabRef.current === 'report' && bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [setReportSubTab]);

  const liveRecordKey = records.live?.key ?? null;
  const liveRecordHasRounds = Boolean(records.live?.report && records.live.report.rounds.length > 0);
  useEffect(() => {
    if (!liveRecordKey || !liveRecordHasRounds) return;
    if (autoSwitchedMatchKeyRef.current === liveRecordKey) return;
    // 记录新局 key，不再强制切回 overview 打断用户正在浏览的 战报(report) / 攻略(guide) / 牌库(deck)
    autoSwitchedMatchKeyRef.current = liveRecordKey;
  }, [liveRecordHasRounds, liveRecordKey]);

  useEffect(() => {
    if (visible && bodyRef.current) {
      bodyRef.current.scrollTop = tabScrollRef.current[activeTab] ?? 0;
    }
  }, [activeTab, visible]);

  useEffect(() => {
    if (activeTabRef.current === 'report' && bodyRef.current) {
      tabScrollRef.current.report = 0;
      bodyRef.current.scrollTop = 0;
    }
  }, [reportSubTab]);

  const [localOpenedKey, setLocalOpenedKey] = useState<string | null>(null);
  const openedKey = sharedReportView ? sharedReportView.openedKey : localOpenedKey;
  const setOpenedKey = sharedReportView ? sharedReportView.setOpenedKey : setLocalOpenedKey;
  const [localPerspective, setLocalPerspective] = useState<{ key: string; seat: ReportSeat } | null>(null);
  const perspective = sharedReportView ? sharedReportView.perspective : localPerspective;
  const setPerspective = sharedReportView ? sharedReportView.setPerspective : setLocalPerspective;
  const [localBossFilter, setLocalBossFilter] = useState<{ key: string; round: number } | null>(null);
  const bossFilter = sharedReportView ? sharedReportView.bossFilter : localBossFilter;
  const setBossFilter = sharedReportView ? sharedReportView.setBossFilter : setLocalBossFilter;
  const [localPreviewFilter, setLocalPreviewFilter] = useState<{ key: string; round: PreviewRoundFilter } | null>(null);
  const previewFilter = sharedReportView ? sharedReportView.previewFilter : localPreviewFilter;
  const setPreviewFilter = sharedReportView ? sharedReportView.setPreviewFilter : setLocalPreviewFilter;
  const [exported, setExported] = useState<ReportSummary | null>(null);
  useEffect(() => {
    if (!visible) {
      setExported(null);
    }
  }, [visible]);
  const [phaseOverride, setPhaseOverride] = useState<number | null>(null);
  const [banPanelOpen, setBanPanelOpen] = useState(false);
  const [compSearchQuery, setCompSearchQuery] = useState('');
  const [compSwitcherOpen, setCompSwitcherOpen] = useState(false);
  const [showLegacySeq0, setShowLegacySeq0] = useState(false);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const compSwitcherRef = useRef<HTMLDivElement>(null);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const [opBanExpanded, setOpBanExpanded] = useState(false);
  const [opBanScope, setOpBanScope] = useState<'banned' | 'pure' | 'all'>('banned');
  const [opBanQuery, setOpBanQuery] = useState('');
  const [wishTick, setWishTick] = useState(0);
  const [hudAutoPassthrough, setHudAutoPassthrough] = useState(readHudAutoPassthrough);
  useEffect(() => subscribeHudAutoPassthrough(() => setHudAutoPassthrough(readHudAutoPassthrough())), []);
  const prevLiveKeyRef = useRef<string | undefined>(records.live?.key);

  useEscapeLayer(
    visible && activeTab === 'guide' && guideStage === 'detail' && Boolean(onExitComp),
    ESCAPE_PRIORITY.GUIDE,
    () => onExitComp?.(),
    { allowMouseBack: true },
  );
  useEscapeLayer(visible && compSwitcherOpen, ESCAPE_PRIORITY.POPOVER, () => setCompSwitcherOpen(false));
  useEscapeLayer(visible && historyMenuOpen, ESCAPE_PRIORITY.POPOVER, () => setHistoryMenuOpen(false));

  useEffect(() => {
    if (!compSwitcherOpen && !historyMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (compSwitcherOpen && compSwitcherRef.current && target && !compSwitcherRef.current.contains(target)) {
        setCompSwitcherOpen(false);
      }
      if (historyMenuOpen && historyMenuRef.current && target && !historyMenuRef.current.contains(target)) {
        setHistoryMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [compSwitcherOpen, historyMenuOpen]);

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

  useEffect(() => {
    const bump = () => setWishTick(t => t + 1);
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key.startsWith(WISHLIST_STORAGE_PREFIX) || ev.key === SHOP_TARGETS_STORAGE_KEY) {
        bump();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('prts-shop-targets-change', bump);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('prts-shop-targets-change', bump);
    };
  }, []);

  useEffect(() => {
    if (activeTab === 'overview') {
      setWishTick(t => t + 1);
    }
  }, [activeTab]);

  useEffect(() => {
    setPhaseOverride(null);
  }, [selectedCompId, currentRound]);

  const opened = openedKey === records.live?.key ? records.live : records.history.find(item => item.key === openedKey);
  const entry = opened ?? records.live ?? records.history[0];
  const report = entry ? reportWithPlayerNames(entry) : undefined;
  const unownedOperatorEvidence = useMemo(
    () => detectUnownedOperatorsFromReport(report),
    [report],
  );
  const ownershipContext = useMemo(
    () => ({ unownedOperators: unownedOperatorEvidence }),
    [unownedOperatorEvidence],
  );
  const entryKey = entry?.key ?? '';
  const replay = Boolean(entry && entry.key !== records.live?.key);
  const liveView = reportStatus === 'listening' && Boolean(records.live && entry?.key === records.live.key);
  const solo = isSoloMode(report?.mode);
  const selfSeat = report?.self ?? (solo ? 1 : null);
  const seat = perspective?.key === entryKey ? perspective.seat : report?.self ?? null;
  const liveRound = report?.current || report?.rounds.at(-1)?.number || null;
  const resolvedShopLevel = (seat !== null ? report?.lineups[seat]?.shopLevel : undefined)
    ?? (selfSeat !== null ? report?.lineups[selfSeat]?.shopLevel : undefined)
    ?? Object.values(report?.lineups ?? {}).find(l => l.shopLevel)?.shopLevel
    ?? null;
  const liveShopLevel = resolvedShopLevel ?? 1;

  const allComps = useMemo(() => {
    const merged: MetaCompGuide[] = [];
    const seen = new Set<string>();
    for (const item of [...(customComps ?? []), ...(plazaComps ?? []), ...META_COMPS]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }, [customComps, plazaComps]);

  const drawerTargetSeq = showLegacySeq0 ? ('seq0' as const) : CURRENT_SEQUENCE_ID;
  const drawerScopedComps = useMemo(
    () => allComps.filter(c => resolveCompSequence(c.seasonId) === drawerTargetSeq),
    [allComps, drawerTargetSeq],
  );

  const evaluations = useMemo(() => rankCompsByBanState(drawerScopedComps, banState, ownershipContext), [drawerScopedComps, banState, ownershipContext]);
  const allEvaluations = useMemo(() => rankCompsByBanState(allComps, banState, ownershipContext), [allComps, banState, ownershipContext]);
  const activeEval = (guideStage === 'detail' && selectedCompId
    ? (evaluations.find(ev => ev.comp.id === selectedCompId) ?? allEvaluations.find(ev => ev.comp.id === selectedCompId))
    : (selectedCompId ? evaluations.find(ev => ev.comp.id === selectedCompId) : undefined))
    ?? evaluations[0]
    ?? allEvaluations[0];
  const activeComp = activeEval.comp;
  const filteredDrawerEvals = useMemo(() => {
    const kw = compSearchQuery.trim().toLowerCase();
    if (!kw) return evaluations;
    return evaluations.filter(ev =>
      ev.comp.title.toLowerCase().includes(kw)
      || ev.comp.covenants.some(c => matchesCovenantQuery(c, kw))
      || ev.comp.phases.some(p => p.fieldOperators.some(op => op.name.toLowerCase().includes(kw))),
    );
  }, [compSearchQuery, evaluations]);
  const pace = useMemo(() => getRecommendedPaceForRound(activeComp, currentRound), [activeComp, currentRound]);
  const tierLabel = roundTierBadge(activeComp.roundPace, currentRound).label;
  const automaticPhaseIdx = Math.max(0, activeComp.phases.findIndex(p => p.phaseName === pace.activePhaseName));
  const phaseIndex = phaseOverride ?? automaticPhaseIdx;
  const activePhase = activeComp.phases[phaseIndex] || activeComp.phases[0];
  const paceActionText = pace.currentAction || activeComp.strategistTip;
  const focusedOps = phaseOverride === null ? roundGuideTargets(activeComp, activePhase, paceActionText, pace.recommendedTier).focused : null;
  const handleSelectPhasePill = useCallback((idx: number, roundsText: string) => {
    const nums = roundsText.match(/\d+/g)?.map(n => Number(n)).filter(n => Number.isFinite(n) && n >= 1 && n <= 15) ?? [];
    if (nums.length > 0) {
      const start = nums[0];
      const end = nums.length >= 2 ? Math.max(start, nums[nums.length - 1]) : start;
      if (currentRound < start || currentRound > end) {
        onChangeRound(start);
        const nextPace = getRecommendedPaceForRound(activeComp, start);
        const nextAuto = Math.max(0, activeComp.phases.findIndex(p => p.phaseName === nextPace.activePhaseName));
        setPhaseOverride(idx === nextAuto ? null : idx);
        return;
      }
    }
    setPhaseOverride(idx === automaticPhaseIdx ? null : idx);
  }, [activeComp, automaticPhaseIdx, currentRound, onChangeRound]);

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

  const matchKey = buildDeckMatchKey(report ?? null);
  const { trackedOps, trackedSource } = useMemo<{
    trackedOps: DeckPoolOperator[];
    trackedSource: 'wishlist' | 'comp' | 'hot';
  }>(() => {
    const pool = report?.deckPool;
    if (!pool || pool.operators.length === 0) {
      return { trackedOps: [], trackedSource: 'hot' };
    }
    const overlayOpTargets = (shopOverlay?.targets ?? []).filter(t => t.kind === 'operator');
    if (overlayOpTargets.length > 0) {
      const matched: DeckPoolOperator[] = [];
      const seen = new Set<string>();
      for (const target of overlayOpTargets) {
        const clean = normalizeOpName(target.name);
        const found = pool.operators.find(o => {
          const key = `${o.charId}:${o.tier}`;
          if (seen.has(key)) return false;
          return o.charId === target.id || (clean && normalizeOpName(o.name) === clean);
        });
        if (found) {
          seen.add(`${found.charId}:${found.tier}`);
          matched.push(found);
        }
      }
      if (matched.length > 0) {
        return {
          trackedOps: matched.slice(0, 6),
          trackedSource: guideStage === 'detail' ? 'comp' : 'wishlist',
        };
      }
    }
    const saved = readPersistedWishlist(matchKey, wishTick >= 0);
    if (saved.chars.length > 0) {
      const charSet = new Set(saved.chars);
      const matched = pool.operators.filter(o => charSet.has(o.charId));
      if (matched.length > 0) {
        return { trackedOps: matched.slice(0, 6), trackedSource: 'wishlist' };
      }
    }
    if (guideStage === 'detail' && suggestedOperatorNames.length > 0) {
      const matched: DeckPoolOperator[] = [];
      const seen = new Set<string>();
      for (const raw of suggestedOperatorNames) {
        const clean = normalizeOpName(raw);
        if (!clean) continue;
        const found = pool.operators.find(o => !seen.has(o.charId) && (o.name === raw || normalizeOpName(o.name) === clean));
        if (found) {
          seen.add(found.charId);
          matched.push(found);
        }
      }
      if (matched.length > 0) {
        return { trackedOps: matched.slice(0, 6), trackedSource: 'comp' };
      }
    }
    const hot = [...pool.operators]
      .sort((a, b) => {
        const aShop = selfSeat !== null && a.inShopSeats.includes(selfSeat) ? 1 : 0;
        const bShop = selfSeat !== null && b.inShopSeats.includes(selfSeat) ? 1 : 0;
        if (aShop !== bShop) return bShop - aShop;
        const aOpen = a.tier <= liveShopLevel ? 1 : 0;
        const bOpen = b.tier <= liveShopLevel ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        return b.tier - a.tier || b.takenTotal - a.takenTotal;
      })
      .slice(0, 5);
    return { trackedOps: hot, trackedSource: 'hot' };
  }, [guideStage, liveShopLevel, matchKey, report?.deckPool, selfSeat, shopOverlay?.targets, suggestedOperatorNames, wishTick]);

  const waveWarning = useMemo(() => {
    if (!report?.preview.length) return null;
    const { waves: allWaveRounds, source } = groupForecastWaves(report.preview);
    if (!source.length) return null;
    const refRound = liveRound ?? currentRound;
    const curRoundObj = report.rounds.find(r => r.number === refRound);
    const settled = curRoundObj?.phase === 'settle' || curRoundObj?.phase === 'end';
    const targetRound = settled && allWaveRounds.some(w => w.round === refRound + 1) ? refRound + 1 : refRound;
    const upcoming = allWaveRounds.filter(w => w.round >= targetRound).slice(0, 2);
    return {
      waves: upcoming,
      refRound,
      isBattle: source[0].kind === 'battle',
      totalWaves: allWaveRounds.length,
    };
  }, [currentRound, liveRound, report]);

  const canExport = Boolean(report && (report.rounds.some(isCombatRound) || (report.telemetry?.operators.length ?? 0) > 0));
  const bossNumber = bossFilter?.key === entryKey ? bossFilter.round : defaultBossRound(report);
  const previewRound = previewFilter?.key === entryKey ? previewFilter.round : replay ? 'all' : 'follow';
  const showPreview = (round: PreviewRoundFilter = 'all') => {
    setPreviewFilter({ key: entryKey, round });
    switchReportSubTab('preview');
  };

  const isEmulator = isEmulatorClientSource(clientSource);
  const emulatorLabel = emulatorShortLabel(clientSource);
  const hasActiveReport = Boolean(report && (report.rounds.length > 0 || resolvedShopLevel !== null));
  const topRoundLabel = hasActiveReport
    ? `R${liveRound ?? currentRound}${resolvedShopLevel !== null ? ` · ${resolvedShopLevel}本` : ''}`
    : `${emulatorLabel} 待进局`;
  const deckShopSuffix = report && resolvedShopLevel !== null ? ` · ${resolvedShopLevel}本` : '';
  const showRestartCapture = Boolean(reportStatus === 'failed' && reportsApi?.restart);
  const showUnlockHud = Boolean(window.electronAPI?.hud && hudState?.open && hudState?.locked && !hudAutoPassthrough);
  const hasFooterUrgentAction = showRestartCapture || showUnlockHud;

  const channel = captureChannel(reportStatus, npcapInstalled, captureTransport);
  const footerTone = restarting || channel.tone === 'error' || channel.tone === 'warn'
    ? 'warn' : isEmulator && reportStatus === 'listening' ? 'live' : 'idle';
  const footerText = restarting ? (failureReason || '采集自动重连中…')
    : reportStatus === 'permission' ? '需管理员权限'
    : reportStatus === 'failed' ? '采集中断（不影响游戏）'
    : reportStatus === 'paused' || reportStatus === 'unavailable' || reportStatus === 'incompatible'
      ? `采集${channel.label}`
    : reportStatus === 'listening' ? `${isEmulator ? emulatorLabel : '协议'}监听中 · ${channel.label}`
    : reportStatus === 'connecting' ? `连接中 · ${channel.label}`
    : npcapInstalled === false ? '未检测到 Npcap' : isEmulator ? `${emulatorLabel} 待进局` : '待进局';

  const toggleBanCovenant = (name: string) => {
    onChangeBanState(prev => ({
      ...prev,
      bannedCovenants: prev.bannedCovenants.includes(name)
        ? prev.bannedCovenants.filter(item => item !== name)
        : [...prev.bannedCovenants, name],
    }));
  };

  const toggleBanOperator = (name: string) => {
    const targetNorm = normalizeBanOperatorName(name) || name;
    onChangeBanState(prev => {
      const exists = prev.bannedOperators.some(item => (normalizeBanOperatorName(item) || item) === targetNorm);
      return {
        ...prev,
        bannedOperators: exists
          ? prev.bannedOperators.filter(item => (normalizeBanOperatorName(item) || item) !== targetNorm)
          : [...prev.bannedOperators, name],
      };
    });
  };

  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(banState.bannedOperators, banState.bannedCovenants),
    [banState.bannedOperators, banState.bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(banState.bannedOperators.map(n => normalizeBanOperatorName(n) || n)),
    [banState.bannedOperators],
  );
  const unownedOpNormSet = useMemo(
    () => new Set(unownedOperatorEvidence
      .map(item => normalizeBanOperatorName(item.name)).filter(Boolean)),
    [unownedOperatorEvidence],
  );
  const unownedEvidenceByNorm = useMemo(
    () => new Map(unownedOperatorEvidence
      .map(item => [normalizeBanOperatorName(item.name), item] as const)
      .filter(([key]) => Boolean(key))),
    [unownedOperatorEvidence],
  );
  const drawerOpCandidates = useMemo(() => {
    const q = opBanQuery.trim();
    if (q) {
      return VISIBLE_BAN_OPERATORS.filter(op => matchesOperatorQuery(op.searchIndex, q, op.charId)).map(op => op.name);
    }
    if (opBanScope === 'banned') {
      return classifiedBannedOps.all;
    }
    if (opBanScope === 'pure') {
      return VISIBLE_BAN_OPERATORS.filter(op => op.isPureSecondary).map(op => op.name);
    }
    return VISIBLE_BAN_OPERATORS.map(op => op.name);
  }, [classifiedBannedOps.all, opBanQuery, opBanScope]);

  const hudOpenIntent = useRef<{ open: boolean } | null>(null);
  const toggleHudWindow = async () => {
    const hudApi = window.electronAPI?.hud;
    if (!hudApi) return;
    const intent = { open: !(hudOpenIntent.current?.open ?? hudState?.open) };
    hudOpenIntent.current = intent;
    try {
      await hudApi.setOpen(intent.open);
    } finally {
      if (hudOpenIntent.current === intent) hudOpenIntent.current = null;
    }
  };

  const scanDisplay = deriveBanScanDisplay(banSync);
  const scanPhase = scanDisplay.phase;
  const busyManualScan = banSync.ocrStatus === 'scanning' && banSync.ocrSource !== 'auto';
  const busyAnyScan = scanPhase === 'detected' || scanPhase === 'scanning';
  const syncedOps = banSync.bannedOperators ?? [];
  const syncedOpCount = syncedOps.length || (banSync.ocrBannedOperatorCount ?? 0);
  const noDownlinkFallback = Boolean(
    banSync.matchKey && !banSync.hasDownlink && banSync.npcapInstalled === false && banSync.bannedCovenants.length === 0 && syncedOpCount === 0,
  );
  const hasSyncedResult = banSync.bannedCovenants.length > 0
    || syncedOpCount > 0
    || banSync.syncSource === 'ocr'
    || (banSync.syncSource === 'packet' && Boolean(banSync.matchKey) && !noDownlinkFallback);
  const sameCovAsSynced = banState.bannedCovenants.length === banSync.bannedCovenants.length
    && banSync.bannedCovenants.every(name => banState.bannedCovenants.includes(name));
  const sameOpsAsSynced = banState.bannedOperators.length === syncedOps.length
    && syncedOps.every(op => bannedOpNormSet.has(normalizeBanOperatorName(op) || op));
  const sameAsSynced = hasSyncedResult && sameCovAsSynced && sameOpsAsSynced;
  const drawerOcrNotice = (banSync.ocrStatus === 'incomplete' || banSync.ocrStatus === 'error') && banSync.ocrMessage;
  const showDrawerProgress = busyAnyScan || (banSync.syncSource === 'ocr' && (banSync.ocrProgress > 0 || banSync.ocrSeenCount > 0));
  let drawerProgressTone: 'is-detected' | 'is-scanning' | 'is-complete' | 'is-partial';
  let drawerProgressValue: number;
  let drawerProgressLabel: string;
  if (scanPhase === 'detected') {
    drawerProgressTone = 'is-detected';
    drawerProgressValue = banSync.ocrVisualStage === 'detected' ? 28 : Math.max(24, Math.min(42, banSync.ocrProgress || 28));
    drawerProgressLabel = '监测到新局 · 正在锁定开局画面…';
  } else if (scanPhase === 'scanning') {
    drawerProgressTone = 'is-scanning';
    drawerProgressValue = banSync.ocrVisualStage === 'scanning'
      ? 64
      : (banSync.ocrSource === 'auto'
        ? Math.max(52, Math.min(94, banSync.ocrProgress || 64))
        : Math.max(12, Math.min(96, banSync.ocrProgress || 25)));
    drawerProgressLabel = banSync.ocrVisualStage === 'scanning'
      ? '检测 Ban 位中…'
      : (banSync.ocrStageLabel
        && !banSync.ocrStageLabel.includes('读全')
        && !banSync.ocrStageLabel.includes('完毕')
        ? banSync.ocrStageLabel
        : (banSync.ocrSource === 'auto' ? '检测 Ban 位中…' : '暂时隐藏悬浮窗并识别…'));
  } else if (scanPhase === 'complete') {
    drawerProgressTone = 'is-complete';
    drawerProgressValue = 100;
    drawerProgressLabel = banSync.ocrStageLabel.includes('18/18')
      ? `Ban 位检测完毕 · 18/18（${banSync.bannedCovenants.length} 项受限）`
      : `Ban 位检测完毕 · 26/26（${banSync.bannedCovenants.length} 项受限）`;
  } else {
    drawerProgressTone = 'is-partial';
    drawerProgressValue = Math.max(0, Math.min(96, banSync.ocrProgress || Math.round((banSync.ocrSeenCount / 26) * 100)));
    drawerProgressLabel = banSync.ocrStageLabel || `已识别 ${banSync.ocrSeenCount}/26`;
  }

  return (
    <div className="mumu-drawer desktop-app" data-placement={placement || 'screen-right'}>
      {/* 1. 38px Top Bar */}
      <header className="mumu-topbar">
        <div className="mumu-topbar-left">
          <span className="mumu-brand-chip">{PRODUCT_BRAND.shortName}</span>
          <span
            className="mumu-source-pill"
            data-mumu={isEmulator}
            data-live={liveView}
            title={placement === 'inside-right' ? `右侧空间不足，已叠放至 ${emulatorLabel} 内侧最右` : `已吸附 ${emulatorLabel} 窗口`}
          >
            <span className="mumu-dot" aria-hidden="true" />
            <span>{topRoundLabel}</span>
          </span>
        </div>

        <div className="mumu-top-actions">
          {onOpenHotUpdate ? (
            hotUpdateSummary?.hasUpdate && (
              <button
                type="button"
                data-testid="hot-update-trigger"
                className={`d-hotupdate-btn is-compact ${hotUpdateSummary.isReady ? 'is-ready' : 'is-available'}`}
                title="发现可用更新，点击查看详情"
                onClick={onOpenHotUpdate}
              >
                <Download size={11} />
                <span>{hotUpdateSummary.isReady ? '重启更新' : '热更新'}</span>
              </button>
            )
          ) : (
            <HotUpdateControl variant="compact" suppressCloseDialog />
          )}
          {showUnlockHud && (
            <button
              type="button"
              className="mumu-top-btn is-yellow"
              onClick={() => {
                writeHudAutoPassthrough(false);
                void window.electronAPI?.hud?.setLocked(false);
              }}
              title="悬浮窗当前已开启鼠标穿透，点击立即恢复可点状态"
            >
              <Unlock size={11} />
              <span>解锁穿透</span>
            </button>
          )}
          {onToggleAlwaysOnTop && (
            <button
              type="button"
              className={`mumu-top-btn is-compact-icon${alwaysOnTop ? ' is-pinned' : ''}`}
              aria-pressed={alwaysOnTop}
              aria-label={alwaysOnTop ? '取消窗口置顶' : '置顶窗口'}
              disabled={pinPending}
              onClick={onToggleAlwaysOnTop}
              title={alwaysOnTop ? '取消窗口置顶（切换其他软件时不再遮挡）' : `置顶窗口（${emulatorLabel} 全屏叠放时建议开启）`}
            >
              <Pin size={11} />
              <span>{alwaysOnTop ? '已置顶' : '置顶'}</span>
            </button>
          )}
          {onSnapMumu && (
            <button
              type="button"
              className="mumu-top-btn is-compact-icon"
              aria-label={`重新吸附定位到 ${emulatorLabel} 窗口`}
              onClick={onSnapMumu}
              title={`重新吸附定位到 ${emulatorLabel} 窗口右侧`}
            >
              <Crosshair size={11} />
              <span>吸附</span>
            </button>
          )}
          {onExpandWide && (
            <button
              type="button"
              className="mumu-top-btn is-yellow is-compact-icon"
              aria-label="切回标准 3 域战术终端"
              onClick={onExpandWide}
              title="切回标准 3 域战术终端"
            >
              <Maximize2 size={11} />
              <span>全屏</span>
            </button>
          )}
          {onCollapseToHud && (
            <button
              type="button"
              className="mumu-top-btn"
              onClick={onCollapseToHud}
              title={`收起到 ${emulatorLabel} 顶部微缩悬浮条`}
            >
              <PanelTopClose size={11} />
              <span>收起</span>
            </button>
          )}
          <WindowTitleBarControls compact hideMaximize />
        </div>
      </header>

      {/* 2. 32px 4 Tactical Tabs */}
      <nav className="mumu-tabs" role="tablist" aria-label={`${emulatorLabel} 战术抽屉标签`}>
        {([
          ['overview', '总览', LayoutDashboard],
          ['guide', '跟打', Compass],
          ['deck', '牌库', Layers],
          ['report', '战报', Activity],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => switchDrawerTab(id)}
          >
            <Icon size={12} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {placement === 'inside-right' && (
        <div className="mumu-inside-alert" role="status">
          <span>
            <AlertTriangle size={11} />
            当前内侧叠放于 {emulatorLabel} 右侧（空间不足）
          </span>
          {onCollapseToHud && (
            <button type="button" onClick={onCollapseToHud}>
              挡商店时收起至HUD ▸
            </button>
          )}
        </div>
      )}

      {plazaSyncError && (
        <div className="mumu-sync-alert" role="alert" title={plazaSyncError}>
          <span>
            <AlertTriangle size={11} />
            线上阵容同步失败：{plazaSyncError}
          </span>
          {onRefreshPlaza && (
            <button type="button" disabled={plazaSyncing} onClick={onRefreshPlaza}>
              {plazaSyncing ? '同步中…' : '重试同步'}
            </button>
          )}
        </div>
      )}

      {/* 3. Scrollable Content Area (4-tab lazy-mount + hidden keep-alive) */}
      <main
        ref={bodyRef}
        className="mumu-body"
        onScroll={e => {
          tabScrollRef.current[activeTab] = e.currentTarget.scrollTop;
        }}
      >
        {visitedTabs.has('overview') && (
          <div className="mumu-tab-panel" hidden={activeTab !== 'overview'}>
            {/* 本回合节奏黄条 / 未锁阵引导卡 */}
            {guideStage === 'detail' ? (
              <button
                type="button"
                className="mumu-pace-banner"
                onClick={() => switchDrawerTab('guide')}
                title="点击前往「跟打」查看完整阵容与站位"
              >
                <div className="mumu-pace-top">
                  <span className="mumu-pace-badge">
                    R{currentRound} · 推荐 {tierLabel}
                  </span>
                  <span className="mumu-pace-comp">{activeComp.title}</span>
                </div>
                <p className="mumu-pace-text">
                  <TacticalRichText text={paceActionText} />
                </p>
              </button>
            ) : (
              <button
                type="button"
                className="mumu-pace-banner is-unlocked"
                onClick={() => switchDrawerTab('guide')}
                title="点击前往「跟打」按本局禁选挑选推荐阵容"
              >
                <div className="mumu-pace-top">
                  <span className="mumu-pace-badge">未锁定跟打阵容</span>
                  <span className="mumu-pace-cta">去挑阵容 <ChevronRight size={12} /></span>
                </div>
                <p className="mumu-pace-text">
                  点此按本局禁选挑一套推荐阵容
                </p>
              </button>
            )}

            {shopOverlay && (
              <ShopTargetInlineBar
                variant="drawer"
                enabled={shopOverlay.enabled}
                onToggleEnabled={shopOverlay.onToggleEnabled}
                onOpenModal={() => shopOverlay.onOpenModal('pick')}
                targets={shopOverlay.targets}
                covenants={shopOverlay.covenants}
                hasExplicitComp={guideStage === 'detail'}
                compTitle={guideStage === 'detail' ? activeComp.title : ''}
                syncRound={shopOverlay.syncRound}
                shortcut=""
                safeGpu={shopOverlay.safeGpu}
                className="mumu-shop-bar"
              />
            )}

            {/* 四席态势 2×2（统一无「稳」双轨 兜/漏 + 实时已激活盟约 + 累计/单轮切换） */}
            {!report ? (
              <section className="mumu-card" aria-label="四席态势">
                <header className="mumu-card-head">
                  <span className="mumu-card-title">
                    <b className="mumu-slash">//</b>四席态势
                  </span>
                </header>
                <p className="mumu-muted">
                  等待 {emulatorLabel} 进入卫戍对局，进局后自动同步四席双轨兜漏、血量、本数与实时已激活盟约。
                </p>
              </section>
            ) : (
              <SeatTelemetryStrip
                report={report}
                focusSeat={seat}
                live={liveView}
                onSelectSeat={s => {
                  if (solo) return;
                  setPerspective(prev => (prev?.key === entryKey && prev.seat === s ? null : { key: entryKey, seat: s }));
                }}
                onResetPerspective={() => setPerspective(null)}
                layout="grid-2x2"
                compact
                title={solo ? '单兵态势' : '四席态势'}
              />
            )}

            {/* 心仪牌池实时追踪 */}
            <section className="mumu-card" aria-label="心仪牌池实时追踪">
              <header className="mumu-card-head">
                <span className="mumu-card-title">
                  <b className="mumu-slash">//</b>
                  {trackedSource === 'wishlist'
                    ? `心仪牌池${deckShopSuffix}`
                    : trackedSource === 'comp'
                      ? `阵容核心追踪${deckShopSuffix}`
                      : `牌池实时追踪${deckShopSuffix}`}
                </span>
                <button
                  type="button"
                  className="mumu-link-btn"
                  onClick={() => switchDrawerTab('deck')}
                >
                  牌库选卡 <ChevronRight size={11} />
                </button>
              </header>

              {!report?.deckPool || trackedOps.length === 0 ? (
                <p className="mumu-muted">
                  进入对局收到开局场景后，自动追踪心仪或当前阵容核心干员余量与单刷率。
                </p>
              ) : (
                <div className="mumu-wish-list">
                  {trackedOps.map(op => {
                    const odds = computeOperatorOdds(report.deckPool!, op, liveShopLevel, selfSeat);
                    const inShop = selfSeat !== null && op.inShopSeats.includes(selfSeat);
                    const isEmpty = odds.status === 'empty' || op.remaining === 0;
                    const isLocked = odds.status === 'locked';
                    return (
                      <div
                        key={`${op.charId}:${op.tier}:${op.personalSeat ?? 0}`}
                        className="mumu-wish-row"
                        data-shop={inShop}
                        data-empty={isEmpty}
                      >
                        <CompactOperatorBadge name={op.name} size={22} />
                        <span className="mumu-wish-ident">
                          <strong>{cleanOpLabel(op.name)}</strong>
                          {inShop && <span className="mumu-shop-tag">在售</span>}
                        </span>
                        <span className="mumu-wish-rem">
                          {op.remaining === null ? `已抽 ${op.takenTotal}` : `剩 ${op.remaining}/${op.totalCopies}`}
                        </span>
                        {op.remaining === null ? (
                          <span className="mumu-wish-odds">容量待核</span>
                        ) : isEmpty ? (
                          <span className="mumu-wish-odds is-empty">池空</span>
                        ) : isLocked ? (
                          <span className="mumu-wish-odds is-locked">
                            {odds.tripleDiscoverProb !== null ? `三连 ${fmtPct(odds.tripleDiscoverProb)}` : `${op.tier}本解锁`}
                          </span>
                        ) : !odds.oddsReliable ? (
                          <span className="mumu-wish-odds">牌池待核</span>
                        ) : (
                          <span className="mumu-wish-odds">{fmtPct(odds.perRollProb)}</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Npcap 紧凑横幅（未安装时显示）+ 本波出怪预警卡 */}
            {npcapInstalled === false && reportsApi && (
              <NpcapSetupBanner
                api={reportsApi}
                npcapInstalled={npcapInstalled}
                installState={npcapInstall}
                compact
              />
            )}

            <section className="mumu-card" aria-label="未来两波出怪预警">
              <header className="mumu-card-head">
                <span className="mumu-card-title">
                  <b className="mumu-slash">//</b>
                  {waveWarning?.isBattle ? '实战编排' : waveWarning && waveWarning.waves.length >= 2
                    ? `未来两波出怪 (R${waveWarning.waves[0].round} + R${waveWarning.waves[1].round})`
                    : waveWarning && waveWarning.waves.length === 1
                      ? `R${waveWarning.waves[0].round} 出怪预告`
                      : '未来两波出怪预警'}
                </span>
                {waveWarning && waveWarning.totalWaves > 0 && (
                  <button
                    type="button"
                    className="mumu-link-btn"
                    onClick={() => {
                      showPreview();
                      switchDrawerTab('report');
                    }}
                  >
                    完整({waveWarning.totalWaves}) <ChevronRight size={11} />
                  </button>
                )}
              </header>

              {!waveWarning || waveWarning.waves.length === 0 ? (
                <p className="mumu-muted">{waveWarning ? '本波及后续暂无预告，可查看已收到的波次。' : '等待对局同步出怪预告…'}</p>
              ) : (
                <div className="mumu-dual-waves">
                  {waveWarning.waves.map((w, idx) => {
                    const isBoss = reportBossRounds(report).includes(w.round) || w.enemies.some(i => i.boss);
                    return (
                      <div
                        key={w.round}
                        className="mumu-wave-line"
                        data-boss={isBoss}
                        data-primary={idx === 0}
                      >
                        <span className="mumu-wave-badge">
                          {w.round === waveWarning.refRound ? '本' : w.round === waveWarning.refRound + 1 ? '下' : ''}R{String(w.round).padStart(2, '0')}
                        </span>
                        <div className="mumu-spawn-chips">
                          {w.enemies.slice(0, 6).map(sp => (
                            <span
                              key={`${w.round}:${sp.id}:${sp.name}`}
                              className="mumu-spawn-chip"
                              data-boss={Boolean(sp.boss)}
                            >
                              <EnemyAvatar id={sp.id} size={15} />
                              <span>{sp.name}</span>
                              {sp.count !== null && <b>×{sp.count}</b>}
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {visitedTabs.has('guide') && (
          <div className="mumu-tab-panel" hidden={activeTab !== 'guide'}>
            {/* 1. Compact 1-Line Collapsible Ban Summary Bar (~36px collapsed by default) */}
            <section className="mumu-card mumu-ban-compact-card" aria-label="禁选同步">
              <div className="mumu-ban-compact-row">
                <span
                  className={`mumu-ban-compact-status${hasSyncedResult ? ' is-synced' : ''}`}
                  title={banState.bannedCovenants.length > 0 ? `受限盟约：${banState.bannedCovenants.join('、')}` : '进入游戏 1/3 确认信息自动识别禁选'}
                >
                  {busyAnyScan ? (
                    <>
                      <Radio size={12} color="#00e5ff" />
                      <span>{scanPhase === 'detected' ? '监测到新局…' : '检测禁选中…'}</span>
                    </>
                  ) : banState.bannedCovenants.length > 0 || classifiedBannedOps.all.length > 0 ? (
                    <>
                      <Check size={12} className="mumu-ban-ok-icon" />
                      <span>
                        {banSync.packetPartial ? '部分同步' : '已同步'} {banState.bannedCovenants.length}受限
                        {classifiedBannedOps.all.length > 0 ? ` · ${classifiedBannedOps.all.length}禁干员` : ''}
                      </span>
                    </>
                  ) : (
                    <>
                      <Check size={12} className="mumu-ban-ok-icon" />
                      <span>{banSync.packetPartial ? '禁选已部分同步' : hasSyncedResult ? '已同步 · 无禁选' : '自动禁选监测就绪'}</span>
                    </>
                  )}
                </span>
                <div className="mumu-ban-compact-actions">
                  <button
                    type="button"
                    className={`mumu-mini-ctrl${banPanelOpen ? ' is-active' : ''}`}
                    aria-expanded={banPanelOpen}
                    onClick={() => setBanPanelOpen(v => !v)}
                  >
                    <span>{banPanelOpen ? '收起' : '展开核对'}</span>
                    <ChevronDown size={11} className={banPanelOpen ? 'is-open' : undefined} />
                  </button>
                  {onScanWindow && (
                    <button
                      type="button"
                      className="mumu-mini-ctrl is-primary"
                      disabled={!banSync.ocrAvailable || busyManualScan}
                      onClick={() => void onScanWindow()}
                      title={`截取 ${emulatorLabel} 游戏窗口识别开局受限盟约`}
                    >
                      <ScanLine size={11} />
                      <span>{busyManualScan ? '识别中' : '识别'}</span>
                    </button>
                  )}
                </div>
              </div>

              {banSync.ocrNotice && (
                <div className="mumu-ban-actions" role="status">
                  <span>{banSync.ocrNotice}</span>
                  {banSync.ocrPreviewId && onAcceptOcr && (
                    <button type="button" className="mumu-btn" onClick={onAcceptOcr}>采用本次识别</button>
                  )}
                </div>
              )}
              {drawerOcrNotice && <div role="status">{drawerOcrNotice}</div>}
              {showDrawerProgress && (
                <div
                  className={`d-ocr-progress ${drawerProgressTone}`}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={drawerProgressValue}
                  aria-label={drawerProgressLabel}
                >
                  <div className="d-ocr-progress-head">
                    <span>{drawerProgressLabel}</span>
                    <b>{drawerProgressValue}%</b>
                  </div>
                  <div className="d-ocr-progress-track">
                    <i className="d-ocr-progress-fill" style={{ width: `${drawerProgressValue}%` }} />
                  </div>
                </div>
              )}

              <div className="mumu-ban-expand-body" hidden={!banPanelOpen}>
                <div className="mumu-ban-actions">
                  {hasSyncedResult && !sameAsSynced && (
                    <button type="button" className="mumu-btn" onClick={onResyncBans}>
                      同步自动结果
                    </button>
                  )}
                  {(banState.bannedCovenants.length > 0 || banState.bannedOperators.length > 0) && (
                    <button type="button" className="mumu-btn" onClick={() => void onClearBans()}>
                      <RotateCcw size={11} />清空
                    </button>
                  )}
                </div>

                {banState.bannedCovenants.length > 0 ? (
                  <div className="mumu-ban-chips" aria-label="已禁盟约">
                    {banState.bannedCovenants.map(name => (
                      <button
                        key={name}
                        type="button"
                        className="mumu-ban-chip"
                        onClick={() => toggleBanCovenant(name)}
                        title="点击取消禁用"
                      >
                        <Ban size={10} />
                        <span>{name}</span>
                        <span>×</span>
                      </button>
                    ))}
                  </div>
                ) : !drawerOcrNotice && (
                  <p className="mumu-muted">
                    {banSync.ocrMessage || '进入「1/3 确认本局信息」自动检测 Ban 位，也可下方手动切换。'}
                  </p>
                )}

                {classifiedBannedOps.all.length > 0 && (
                  <div className="mumu-op-ban-wrap">
                    <div className="mumu-op-ban-bar">
                      <span className="mumu-op-ban-summary">
                        <Ban size={11} />
                        <span>禁用干员 {classifiedBannedOps.all.length}</span>
                        {classifiedBannedOps.independent.length > 0 && classifiedBannedOps.independent.length < classifiedBannedOps.all.length && (
                          <em className="mumu-op-ind-badge">独立 {classifiedBannedOps.independent.length}</em>
                        )}
                      </span>
                      <button
                        type="button"
                        className="mumu-op-ban-toggle"
                        aria-expanded={opBanExpanded}
                        onClick={() => {
                          setOpBanExpanded(v => {
                            const next = !v;
                            if (next) setOpBanScope('banned');
                            return next;
                          });
                        }}
                      >
                        <span>{opBanExpanded ? '收起' : '展开/编辑'}</span>
                        <ChevronDown size={11} className={opBanExpanded ? 'is-open' : undefined} />
                      </button>
                    </div>
                    {opBanExpanded && (
                      <div className="mumu-op-ban-panel">
                        <div className="mumu-op-ban-tools">
                          <label className="mumu-op-ban-search">
                            <Search size={11} aria-hidden="true" />
                            <input
                              type="search"
                              aria-label="搜索禁用干员"
                              value={opBanQuery}
                              onChange={e => setOpBanQuery(e.target.value)}
                              placeholder="搜干员 / 拼音…"
                            />
                            {opBanQuery && (
                              <button type="button" aria-label="清空干员搜索" onClick={() => setOpBanQuery('')}>
                                <X size={10} />
                              </button>
                            )}
                          </label>
                          <div className="mumu-op-ban-tabs" role="tablist">
                            <button type="button" role="tab" aria-selected={opBanScope === 'banned'} aria-pressed={opBanScope === 'banned'} onClick={() => setOpBanScope('banned')}>
                              已禁({classifiedBannedOps.all.length})
                            </button>
                            <button type="button" role="tab" aria-selected={opBanScope === 'pure'} aria-pressed={opBanScope === 'pure'} onClick={() => setOpBanScope('pure')}>
                              纯附加
                            </button>
                            <button type="button" role="tab" aria-selected={opBanScope === 'all'} aria-pressed={opBanScope === 'all'} onClick={() => setOpBanScope('all')}>
                              全部
                            </button>
                          </div>
                        </div>
                        <div className="mumu-op-ban-scroll">
                          {drawerOpCandidates.map(name => {
                            const normName = normalizeBanOperatorName(name) || name;
                            const active = bannedOpNormSet.has(normName);
                            const unowned = !active && unownedOpNormSet.has(normName);
                            return (
                              <button
                                key={name}
                                type="button"
                                className={`mumu-op-chip${active ? ' is-banned' : unowned ? ' is-unowned' : ''}`}
                                aria-pressed={active}
                                onClick={() => toggleBanOperator(name)}
                              >
                                <span>{cleanOpLabel(name)}</span>
                                {active ? <X size={9} /> : unowned ? <em className="mumu-op-chip-unowned">未拥有</em> : null}
                              </button>
                            );
                          })}
                          {drawerOpCandidates.length === 0 && (
                            <span className="mumu-muted">未找到匹配干员</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="mumu-ban-toggle-grid">
                  {[...ALL_CORE_COVENANT_NAMES, ...ALL_SUB_COVENANT_NAMES].map(name => {
                    const active = banState.bannedCovenants.includes(name);
                    return (
                      <button
                        key={name}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleBanCovenant(name)}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* 2. Front-and-center above the fold: Unlocked Recommended Comps OR Locked Round-by-Round Guide */}
            {guideStage !== 'detail' ? (
              <section className="mumu-card mumu-rec-section" aria-label="推荐本局阵容">
                <header className="mumu-card-head">
                  <span className="mumu-card-title">
                    <b className="mumu-slash">//</b>
                    {showLegacySeq0 ? '序列 0 历史归档' : '序列 I 推荐阵容'}
                    <small className="mumu-rec-count">({filteredDrawerEvals.length})</small>
                  </span>
                  <div className="mumu-top-actions">
                    {onRefreshPlaza && (
                      <button
                        type="button"
                        className="mumu-mini-ctrl"
                        disabled={plazaSyncing}
                        onClick={onRefreshPlaza}
                        title="同步社区最新序列 I 阵容"
                      >
                        <RefreshCw size={10} className={plazaSyncing ? 'p-spin' : undefined} />
                        <span>{plazaSyncing ? '同步中' : '刷新'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={`mumu-mini-ctrl${showLegacySeq0 ? ' is-active' : ''}`}
                      onClick={() => setShowLegacySeq0(v => !v)}
                      title={showLegacySeq0 ? '切回当前版本序列 I 阵容池' : '切换到历史序列 0 旧版归档池（不与序列 I 混排）'}
                    >
                      <span>{showLegacySeq0 ? '切回序列 I' : '历史序列 0'}</span>
                    </button>
                  </div>
                </header>

                <label className="mumu-comp-search">
                  <Search size={12} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索推荐阵容"
                    value={compSearchQuery}
                    onChange={e => setCompSearchQuery(e.target.value)}
                    placeholder="搜阵容名 / 核心干员 / 盟约…"
                  />
                  {compSearchQuery && (
                    <button type="button" aria-label="清空搜索" onClick={() => setCompSearchQuery('')}>
                      <X size={11} />
                    </button>
                  )}
                </label>

                {filteredDrawerEvals.length === 0 ? (
                  <div className="mumu-rec-empty">
                    <p className="mumu-muted">
                      {compSearchQuery.trim()
                        ? '未找到匹配的推荐阵容，可清空关键词重试。'
                        : '暂未拉取到序列 I 推荐阵容，可点上方「刷新」或切换到「历史序列 0」。'}
                    </p>
                  </div>
                ) : (
                  <div className="mumu-rec-list">
                    {filteredDrawerEvals.map((ev, idx) => {
                      const c = ev.comp;
                      const previewOps = c.coverOps?.length
                        ? c.coverOps.slice(0, 4)
                        : (c.phases.at(-1)?.fieldOperators.slice(0, 4).map(o => o.name) ?? []);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className="mumu-rec-card"
                          onClick={() => onSelectCompId(c.id)}
                        >
                          <div className="mumu-rec-card-top">
                            <span className="mumu-rec-rank">#{idx + 1}</span>
                            <strong className="mumu-rec-title">{c.title}</strong>
                            <span className={`mumu-fit-pill is-${ev.status}`} title={ev.statusLabel}>
                              {formatCompactFitBadge(ev)}
                            </span>
                          </div>
                          <div className="mumu-rec-card-bottom">
                            <span className="mumu-rec-ops">
                              {previewOps.map(opName => (
                                <span key={opName} className="mumu-rec-op-chip">
                                  <CompactOperatorBadge name={opName} size={18} />
                                  <span>{cleanOpLabel(opName)}</span>
                                </span>
                              ))}
                            </span>
                            <span className="mumu-rec-diff">{c.difficulty}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {shopOverlay && (
                  <ShopTargetInlineBar
                    variant="drawer"
                    enabled={shopOverlay.enabled}
                    onToggleEnabled={shopOverlay.onToggleEnabled}
                    onOpenModal={() => shopOverlay.onOpenModal('pick')}
                    targets={shopOverlay.targets}
                    covenants={shopOverlay.covenants}
                    hasExplicitComp={false}
                    compTitle=""
                    syncRound={shopOverlay.syncRound}
                    shortcut=""
                    safeGpu={shopOverlay.safeGpu}
                    className="mumu-shop-bar"
                  />
                )}
              </section>
            ) : (
              <>
                <section className="mumu-card" aria-label="阵容与回合跟打">
                  <div className="mumu-locked-head">
                    <div className="mumu-locked-title-col">
                      <strong className="mumu-locked-title" title={activeComp.title}>{activeComp.title}</strong>
                      <span className={`mumu-fit-pill is-${activeEval.status}`} title={activeEval.statusLabel}>
                        {formatCompactFitBadge(activeEval)}
                      </span>
                    </div>
                    <div className="mumu-locked-actions" ref={compSwitcherRef}>
                      <button
                        type="button"
                        className={`mumu-mini-ctrl${compSwitcherOpen ? ' is-active' : ''}`}
                        aria-expanded={compSwitcherOpen}
                        aria-haspopup="listbox"
                        onClick={() => {
                          setCompSwitcherOpen(v => !v);
                          setCompSearchQuery('');
                        }}
                      >
                        <span>换阵</span>
                        <ChevronDown size={11} className={compSwitcherOpen ? 'is-open' : undefined} />
                      </button>
                      {onExitComp && (
                        <button
                          type="button"
                          className="mumu-mini-ctrl"
                          onClick={() => {
                            setCompSwitcherOpen(false);
                            onExitComp();
                          }}
                          title="返回推荐阵容列表"
                        >
                          <span>列表</span>
                        </button>
                      )}
                      {compSwitcherOpen && (
                        <div className="mumu-switcher-popover" role="listbox" aria-label="快速切换跟打阵容">
                          <label className="mumu-comp-search">
                            <Search size={11} aria-hidden="true" />
                            <input
                              type="search"
                              value={compSearchQuery}
                              onChange={e => setCompSearchQuery(e.target.value)}
                              placeholder="搜阵容 / 干员 / 盟约…"
                            />
                            {compSearchQuery && (
                              <button type="button" aria-label="清空" onClick={() => setCompSearchQuery('')}>
                                <X size={10} />
                              </button>
                            )}
                          </label>
                          <div className="mumu-switcher-list">
                            {filteredDrawerEvals.map(ev => (
                              <button
                                key={ev.comp.id}
                                type="button"
                                role="option"
                                aria-selected={ev.comp.id === activeComp.id}
                                className={`mumu-switcher-opt${ev.comp.id === activeComp.id ? ' is-current' : ''}`}
                                onClick={() => {
                                  setCompSwitcherOpen(false);
                                  setCompSearchQuery('');
                                  onSelectCompId(ev.comp.id);
                                }}
                              >
                                <span>{ev.comp.title}</span>
                                <em className={`mumu-fit-pill is-${ev.status}`}>{ev.score}分</em>
                              </button>
                            ))}
                            {filteredDrawerEvals.length === 0 && (
                              <p className="mumu-muted" style={{ padding: 6, textAlign: 'center' }}>未找到匹配阵容</p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {activeEval.blockedReasons.length > 0 && (
                    <p className="mumu-muted" style={{ color: activeEval.status === 'blocked' ? '#fca5a5' : '#fbbf24' }}>
                      <ShieldAlert size={11} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
                      {activeEval.blockedReasons[0]}
                    </p>
                  )}

                  {shopOverlay && (
                    <ShopTargetInlineBar
                      variant="drawer"
                      enabled={shopOverlay.enabled}
                      onToggleEnabled={shopOverlay.onToggleEnabled}
                      onOpenModal={() => shopOverlay.onOpenModal('pick')}
                      targets={shopOverlay.targets}
                      covenants={shopOverlay.covenants}
                      hasExplicitComp={true}
                      compTitle={activeComp.title}
                      syncRound={shopOverlay.syncRound}
                      shortcut=""
                      safeGpu={shopOverlay.safeGpu}
                      className="mumu-shop-bar"
                    />
                  )}

                  <div className="mumu-card-head" style={{ marginTop: 2 }}>
                    <span className="mumu-pace-badge">R{currentRound} · 推荐 {tierLabel}</span>
                    <button
                      type="button"
                      className={`mumu-foot-btn${autoFollowRound ? ' is-active' : ''}`}
                      onClick={onToggleAutoFollow}
                      title={banSync.liveRound ? `实局当前 R${banSync.liveRound}` : '开启后将自动跟随战报回合'}
                    >
                      {autoFollowRound ? (banSync.liveRound ? `自动跟随 R${banSync.liveRound}` : '自动跟随中') : '手动固定回合'}
                    </button>
                  </div>

                  <div className="mumu-round-grid" role="group" aria-label="快捷选择回合">
                    {REPORT_ROUNDS.map(r => (
                      <button
                        key={r}
                        type="button"
                        data-live-round={liveRound === r ? 'true' : undefined}
                        aria-pressed={currentRound === r}
                        onClick={() => onChangeRound(r)}
                      >
                        R{r}
                      </button>
                    ))}
                  </div>

                  <div className="mumu-pace-banner" style={{ cursor: 'default' }}>
                    <p className="mumu-pace-text">
                      <TacticalRichText text={paceActionText} />
                    </p>
                  </div>
                </section>

                {/* 当前阶段场上/备战干员头像 & 装备/转职提示 */}
                <section className="mumu-card" aria-label="阶段阵型与配装">
                  <header className="mumu-card-head">
                    <span className="mumu-card-title">
                      <b className="mumu-slash">//</b>{activePhase.phaseName}
                    </span>
                    <span className="mumu-muted">{activePhase.shopTier}</span>
                  </header>

                  {activeComp.phases.length > 1 && (
                    <div className="mumu-phase-pills">
                      {activeComp.phases.map((p, idx) => (
                        <button
                          key={p.phaseName}
                          type="button"
                          aria-pressed={phaseIndex === idx}
                          onClick={() => handleSelectPhasePill(idx, p.rounds)}
                        >
                          {p.rounds}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="mumu-field-ops">
                    {activePhase.fieldOperators.map((op, idx) => {
                      const opParts = op.name.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
                      const isBanned = opParts.length > 0 && opParts.every(p => bannedOpNormSet.has(p));
                      const isUnowned = !isBanned && opParts.length > 0 && opParts.every(p => unownedOpNormSet.has(p));
                      const replacement = isUnowned ? unownedEvidenceByNorm.get(opParts[0]) : undefined;
                      return (
                        <div
                          key={`${op.name}-${idx}`}
                          className={`mumu-op-box${focusedOps?.has(op) ? ' is-focused' : ''}${isBanned ? ' is-banned' : isUnowned ? ' is-unowned' : ''}`}
                          title={`${op.note || op.role}${isBanned ? '（本局已禁用）' : isUnowned ? `（未拥有${replacement ? `，原型${replacement.substituteName}` : ''}）` : ''}`}
                        >
                          <OperatorAvatar name={replacement?.substituteName ?? cleanOpLabel(op.name)} tier={op.tier} size="sm" eager />
                          {isBanned && <span className="mumu-op-ban-tag">禁</span>}
                          {isUnowned && <span className="mumu-op-ban-tag is-unowned">未拥有</span>}
                          {op.note && <span className="mumu-op-note">{op.note}</span>}
                        </div>
                      );
                    })}
                  </div>

                  {activePhase.benchOperators.length > 0 && (
                    <div className="mumu-bench-row">
                      <span className="mumu-muted" style={{ flex: 'none' }}>整备：</span>
                      {activePhase.benchOperators.map((op, idx) => (
                        <OperatorAvatar key={`${op.name}-${idx}`} name={unownedEvidenceByNorm.get(normalizeBanOperatorName(cleanOpLabel(op.name)))?.substituteName ?? cleanOpLabel(op.name)} tier={op.tier} size="sm" showTier={false} />
                      ))}
                    </div>
                  )}

                  <div style={{ paddingTop: 4, borderTop: '1px dashed var(--mumu-line-soft)' }}>
                    <p className="mumu-muted" style={{ color: '#ffe600', fontWeight: 650, marginBottom: 4 }}>
                      <Sparkles size={11} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
                      {loadoutSummary(activeComp)}
                    </p>
                    <ul className="mumu-tips-list">
                      {activeComp.equipmentTips.filter(t => !isCorrection(t)).slice(0, 3).map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                </section>
              </>
            )}
          </div>
        )}

        {visitedTabs.has('deck') && (
          <div className="mumu-tab-panel" hidden={activeTab !== 'deck'}>
            <BattleReportDeckPool
              key={entryKey}
              report={report}
              suggestedOperatorNames={guideStage === 'detail' ? suggestedOperatorNames : EMPTY_STRING_LIST}
              suggestedEquipNames={guideStage === 'detail' ? suggestedEquipNames : EMPTY_STRING_LIST}
              compTitle={guideStage === 'detail' ? activeComp.title : ''}
              activeCompId={guideStage === 'detail' ? activeComp.id : undefined}
              compTargetIds={shopOverlay?.compTargetIds}
              resolvedTargetIds={guideStage === 'detail' && shopOverlay ? shopOverlay.targets.map(t => t.id) : undefined}
              onOpenShopTargets={shopOverlay ? () => shopOverlay.onOpenModal('pick') : undefined}
            />
          </div>
        )}

        {visitedTabs.has('report') && (
          <div className="mumu-tab-panel" hidden={activeTab !== 'report'}>
            <div className="mumu-report-bar">
              <div className="mumu-seg" role="tablist" aria-label="战报子视图">
                {([
                  ['rounds', '回合'],
                  ['boss', 'Boss'],
                  ['telemetry', '伤害'],
                  ['preview', '出怪'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={reportSubTab === id}
                    aria-pressed={reportSubTab === id}
                    onClick={() => {
                      if (id === 'preview' && reportSubTab !== id) setPreviewFilter(null);
                      switchReportSubTab(id);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="mumu-top-actions">
                <button
                  type="button"
                  className="mumu-btn"
                  disabled={!canExport}
                  onClick={() => {
                    if (entry && report && canExport) {
                      setExported(summarizeBattleReport(entry, report, liveView, new Date()));
                    }
                  }}
                  title={canExport ? '导出战报文档' : '尚无实战回合可导出'}
                >
                  <FileDown size={11} />
                  <span>导出战报</span>
                </button>
                <button
                  type="button"
                  className="mumu-btn"
                  onClick={() => {
                    if (onShowDiagnostics) onShowDiagnostics();
                    else void reportsApi?.showDiagnostics();
                  }}
                  title="打开战报采集诊断"
                >
                  <Stethoscope size={11} />
                  <span>诊断</span>
                </button>
              </div>
            </div>

            {records.history.length > 0 && (
              <div className="mumu-history-wrap" ref={historyMenuRef}>
                <button
                  type="button"
                  className={`mumu-history-trigger${historyMenuOpen ? ' is-open' : ''}`}
                  aria-label="选择战报对局"
                  aria-expanded={historyMenuOpen}
                  aria-haspopup="listbox"
                  onClick={() => setHistoryMenuOpen(v => !v)}
                >
                  <span className="mumu-history-label">
                    {entry && entry.key !== records.live?.key
                      ? `${entry.label} · ${dateTime.format(entry.seenAt)}${entry.report.difficulty ? ` · ${entry.report.difficulty}` : ''}`
                      : `${records.live?.label ?? '实时战报'}（当前）`}
                  </span>
                  <ChevronDown size={12} className={historyMenuOpen ? 'is-open' : undefined} />
                </button>
                {historyMenuOpen && (
                  <div className="mumu-history-popover" role="listbox" aria-label="战报历史对局">
                    <button
                      type="button"
                      role="option"
                      aria-selected={!openedKey || openedKey === records.live?.key}
                      className={`mumu-switcher-opt${!openedKey || openedKey === records.live?.key ? ' is-current' : ''}`}
                      onClick={() => {
                        setOpenedKey(null);
                        setHistoryMenuOpen(false);
                      }}
                    >
                      <span>{records.live?.label ?? '实时战报'}（当前）</span>
                    </button>
                    {records.history.map(item => (
                      <button
                        key={item.key}
                        type="button"
                        role="option"
                        aria-selected={entry?.key === item.key}
                        className={`mumu-switcher-opt${entry?.key === item.key ? ' is-current' : ''}`}
                        onClick={() => {
                          setOpenedKey(item.key);
                          setHistoryMenuOpen(false);
                        }}
                      >
                        <span>
                          {item.label} · {dateTime.format(item.seenAt)}{item.report.difficulty ? ` · ${item.report.difficulty}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {report && !solo && seat !== null && seat !== report.self && (
              <div className="mumu-perspective-bar" role="status">
                <span>
                  当前查看：<strong>{seatDisplayText(seat, report)}</strong> 视角
                </span>
                <button
                  type="button"
                  className="mumu-mini-ctrl is-active"
                  onClick={() => setPerspective(null)}
                >
                  回我视角
                </button>
              </div>
            )}

            <div className="d-report-shell">
              {visitedReportSubTabs.has('rounds') && (
                <div className="mumu-subtab-panel" hidden={reportSubTab !== 'rounds'}>
                  <RoundMatrix
                    key={entryKey}
                    report={report}
                    seat={seat}
                    live={liveView}
                    onPreview={() => showPreview()}
                  />
                </div>
              )}
              {visitedReportSubTabs.has('boss') && (
                <div className="mumu-subtab-panel" hidden={reportSubTab !== 'boss'}>
                  <BossDamage
                    report={report}
                    seat={seat}
                    number={bossNumber}
                    onRound={round => {
                      if (round >= 1 && round <= 15) setBossFilter({ key: entryKey, round });
                    }}
                    reference={null}
                    onPreview={showPreview}
                  />
                </div>
              )}
              {visitedReportSubTabs.has('telemetry') && (
                <div className="mumu-subtab-panel" hidden={reportSubTab !== 'telemetry'}>
                  <BattleReportTelemetry key={entryKey} report={report} />
                </div>
              )}
              {visitedReportSubTabs.has('preview') && (
                <div className="mumu-subtab-panel" hidden={reportSubTab !== 'preview'}>
                  <SpawnPreview
                    key={entryKey}
                    active={activeTab === 'report' && reportSubTab === 'preview'}
                    report={report}
                    live={liveView}
                    filter={previewRound}
                    onSelect={round => setPreviewFilter({ key: entryKey, round })}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* 4. 28px Bottom Bar */}
      <footer className="mumu-footer">
        <span className="mumu-foot-status" data-tone={footerTone} title={restarting ? footerText : channel.detail}>
          <span className="mumu-dot" aria-hidden="true" />
          <span className="mumu-foot-status-text">{footerText}</span>
        </span>
        <div className="mumu-foot-actions">
          {showRestartCapture && (
            <button
              type="button"
              className="mumu-foot-btn is-active"
              onClick={() => void reportsApi?.restart?.()}
              title={failureReason || '一键重启本地战报采集进程'}
            >
              重启采集
            </button>
          )}
          {(() => {
            const themeMeta = getTerminalThemeMeta(desktopTheme);
            return (
              <button
                type="button"
                className={`mumu-foot-btn${desktopTheme !== 'endfield' ? ' is-active' : ''}`}
                onClick={handleToggleTheme}
                title={`当前：${themeMeta.fullTitle}（点击轮换四套终端主题）`}
              >
                <Palette size={10} className="mumu-foot-ico" aria-hidden="true" />
                <span>{themeMeta.shortLabel}</span>
              </button>
            );
          })()}
          <button
            type="button"
            className={`mumu-foot-btn mumu-foot-font-btn${fontScale !== 'std' ? ' is-active' : ''}`}
            onClick={() => setFontScale(applyFontScale(nextFontScale(fontScale)))}
            title={`当前字号：${getFontScaleMeta(fontScale).label}（点击切换 标准 / 护眼大字 / 超大字）`}
          >
            {fontScale === 'std' ? (
              'Aa'
            ) : (
              <>
                <span>Aa</span>
                <span className="mumu-foot-font-dot" aria-hidden="true">·</span>
                <span>{getFontScaleMeta(fontScale).shortLabel}</span>
              </>
            )}
          </button>
          {onOpenTickets && (
            <button
              type="button"
              className="mumu-foot-btn"
              onClick={onOpenTickets}
              title="提交意见建议 / Bug 反馈工单"
            >
              <MessageSquarePlus size={10} className="mumu-foot-ico" aria-hidden="true" />
              <span>工单</span>
            </button>
          )}
          {onOpenLanSync && (
            <button
              type="button"
              className={`mumu-foot-btn${lanEnabled ? ' is-active' : ''}`}
              onClick={onOpenLanSync}
              title={lanEnabled ? '无线网页副屏广播运行中（点击查看配对码）' : '开启无线网页副屏'}
            >
              <Smartphone size={10} className="mumu-foot-ico" aria-hidden="true" />
              <span>副屏</span>
            </button>
          )}
          {window.electronAPI?.hud && (
            <button
              type="button"
              className={`mumu-foot-btn${hudState?.open ? ' is-active' : ''}`}
              onClick={() => void toggleHudWindow()}
              onContextMenu={(event) => {
                event.preventDefault();
                void window.electronAPI?.hud?.recall?.();
              }}
              title="开关游戏悬浮窗（支持一键折叠单行迷你条；右键强制召回至当前屏幕）"
            >
              <AppWindow size={10} className="mumu-foot-ico" aria-hidden="true" />
              <span>悬浮窗</span>
            </button>
          )}
          {showUnlockHud && (
            <button
              type="button"
              className="mumu-foot-btn is-active"
              onClick={() => {
                writeHudAutoPassthrough(false);
                void window.electronAPI?.hud?.setLocked(false);
              }}
              title="悬浮窗当前已开启鼠标穿透，点击立即恢复可点状态"
            >
              <Unlock size={10} className="mumu-foot-ico" aria-hidden="true" />
              <span>解锁穿透</span>
            </button>
          )}
          {onExpandWide && (
            <button
              type="button"
              className="mumu-foot-btn"
              onClick={onExpandWide}
              title="切换回完整三栏桌面视图"
            >
              <span>完整版</span>
            </button>
          )}
        </div>
      </footer>

      {exported && <BattleReportExportDialog report={exported} onClose={() => setExported(null)} />}
    </div>
  );
}
