import { OverlayExit } from './OverlayExit';
// 青逝痕 Tenkinoko 制作
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Gift,
  Layers,
  ListTree,
  Megaphone,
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
import { consumeHomeAction, homeBridge } from './homeAction';
import { MobileHomePanels } from './MobileHomePanels';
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
import { applyDesktopTheme, readDesktopTheme, subscribeDesktopTheme, TERMINAL_THEMES, type DesktopThemeId } from '../desktop/desktopTheme';
import { applyFontScale, FONT_SCALES, readFontScale, subscribeFontScale, type FontScaleId } from '../shared/fontScale';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { CareerArchiveView } from '../desktop/CareerArchiveView';
import { useMobileCareerLedger } from './useMobileCareerLedger';
import { useMobileMetaTelemetryReporter } from '../desktop/useMetaTelemetryReporter';
import { TelemetryPrivacyToggle } from '../shared/TelemetryPrivacyToggle';
import { computeMobilePrepReadyState } from '../desktop/hudTelemetryViewModel';
import {
  MobileLanPanel,
  useMobileLanHost,
  useOverlayInputFocus,
} from './MobileLanPanel';
import {
  MobileBossRankCard,
  MobileCaptureToggle,
  MobileEnemyIcon,
  MobileLeakEnemiesPanel,
  MobileNextWavesPanel,
  MobileSeatCards,
  describeMobileWaveCoverage,
  resolveMobileLeakEnemies,
  resolveMobileWaves,
  useMobileCaptureSync,
  type MobileCaptureWave,
} from './MobileCapturePanel';
import { buildMobileReportMetrics, MobileLeakPills, MobileReportMatrix } from './MobileReportMatrix';
import './telemetryMobile.css';
import './mobileClosureTheme.css';
import './mobileTerminalThemes.css';
import '../desktop/careerArchive.css';
import { MobileHotUpdateControl, type MobileHotUpdateSummary } from './MobileHotUpdateControl';
import type { AndroidHudBridge } from './androidHudPrefs';
import { useAndroidHudPrefs } from './useAndroidHudPrefs';
import { CollapsedFrameControls } from './CollapsedFrameControls';
import { OverlayHelp } from '../shared/OverlayHelp';
import { OcclusionSettings } from './OcclusionSettings';
import { CalibrationMenuButton, OverlayCutoutControls } from './MobileCalibrationPanel';
import {
  buildAndroidShopTargetsPayload,
  MobileFrameControls,
  MobileShopControls,
  MobileShopTargetSheet,
  useMobileShopTargets,
} from './MobileShopTargetSheet';
import { isOverlayRuntime } from './RoundSync';

const MatchReport = lazy(() => import('./MatchReport'));
const MobileDeckPool = lazy(() => import('./MobileDeckPool'));
const ActivityCenterModal = lazy(() => import('../components/ActivityCenterModal'));
const AnnouncementCenterModal = lazy(() => import('../components/AnnouncementCenterModal'));

type LiteMobileTab = 'live' | 'waves' | 'deck' | 'report';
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
      const validTabs = new Set<LiteMobileTab>(['live', 'waves', 'deck', 'report']);
      const rawScroll = obj.scrollByTab && typeof obj.scrollByTab === 'object' ? (obj.scrollByTab as Record<string, unknown>) : null;
      const scrollByTab: Partial<Record<LiteMobileTab, number>> = {};
      if (rawScroll) {
        for (const t of validTabs) {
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
  const home = homeBridge();
  return home ? <MobileHomePanels variant="lite" bridge={home} /> : <TelemetryWorkspace />;
}

function TelemetryWorkspace() {
  const { capture, supported, start, stop, restart, poll: pollCapture } = useMobileCaptureSync();
  const { careerLedger, availableMobileReportIds } = useMobileCareerLedger(capture);
  useMobileMetaTelemetryReporter(capture);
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
  type LiteOverlayBridge = AndroidHudBridge & {
    stopOverlay?(): void;
    setHudTheme?(theme: DesktopThemeId): void;
    setHudFontScale?(scale: FontScaleId): void;
    setRibbonDock?(dock: 'center' | 'right' | 'left'): void;
    setLeftCompanionStyle?(style: 'minimal' | 'frosted'): void;
    setShopTargets?(json: string): void;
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
  const [shopTargetSheet, setShopTargetSheet] = useState<'targets' | 'calibration' | null>(null);
  const { hudPrefs: liteHudPrefs, setHudPrefs: setLiteHudPrefs, calibrationProps, collapsedFrameProps, frameControls } =
    useAndroidHudPrefs(getLiteOverlayBridge(), themeId, overlay, !!shopTargetSheet);
  const { matchKey, wishlist, shopTargetState, shopTargetPrefs } = useMobileShopTargets(capture);
  const lanHost = useMobileLanHost();
  const [fontScale, setFontScale] = useState<FontScaleId>(() => readFontScale());
  useEffect(() => subscribeFontScale(setFontScale), []);
  useEffect(() => { getLiteOverlayBridge()?.setHudFontScale?.(fontScale); }, [fontScale]);
  const [plazaSession, setPlazaSession] = useState<PlazaSession | null>(() => loadStoredPlazaSession());
  const announcements = useAnnouncementCenter('android', plazaSession, setPlazaSession, !overlay);
  const activityCenter = useActivityCenter(plazaSession, setPlazaSession, !overlay);
  const [sysMenuOpen, setSysMenuOpen] = useState(false);
  const [lanModal, setLanModal] = useState(false);
  const [authModalState, setAuthModalState] = useState<{ open: boolean; hint?: string }>({ open: false });
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [adminOpenTickets, setAdminOpenTickets] = useState(0);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);
  const [hotUpdateSummary, setHotUpdateSummary] = useState<MobileHotUpdateSummary | null>(null);
  const [hotUpdateOpenSignal, setHotUpdateOpenSignal] = useState(0);
  useEffect(() => {
    switch (consumeHomeAction()) {
      case 'activity': activityCenter.openActivity(); break;
      case 'feedback': setTicketModalOpen(true); break;
      case 'account': setAuthModalState({ open: true }); break;
      case 'lan': setLanModal(true); break;
      case 'update': setHotUpdateOpenSignal(n => n + 1); break;
      case 'report': setTab('report'); setReportSubTab('match'); break;
    }
  }, []);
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

  useEffect(() => {
    const onExpanded = () => {
      setLightboxImage(null);
      pollCapture(true);
    };
    const onVisibility = () => {
      if (isOverlayRuntime() || (typeof document !== 'undefined' && !document.hidden)) {
        pollCapture(true);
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
  }, [pollCapture]);

  useEffect(() => {
    const existing = loadStoredPlazaSession();
    if (!existing) return;
    let alive = true;
    void fetchMe(existing.token).then(user => {
      if (!alive || loadStoredPlazaSession()?.token !== existing.token) return;
      const next: PlazaSession = { ...existing, user };
      saveStoredPlazaSession(next);
      setPlazaSession(next);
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
      matchSerial: capture?.matchSerial ?? 0,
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
    capture?.matchSerial,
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
  const allWaves: MobileCaptureWave[] = useMemo(() => resolveMobileWaves(capture), [capture]);

  const effectiveRound = cumulative ? 0 : Math.max(1, Math.min(curRound, selectedRound));

  const { displaySeats, maxMetric, totals } = useMemo(
    () => buildMobileReportMetrics(capture, effectiveRound), [capture, effectiveRound],
  );

  const leakEnemies = useMemo(
    () => resolveMobileLeakEnemies(capture, cumulative, effectiveRound, curRound),
    [capture, cumulative, effectiveRound, curRound],
  );

  const boss = capture?.boss;

  const stepRound = (delta: number) => {
    if (cumulative) {
      setCumulative(false);
      setSelectedRound(curRound);
      return;
    }
    setSelectedRound(prev => Math.max(1, Math.min(curRound, prev + delta)));
  };

  return (
    <div className="mlite-root" data-overlay={overlay ? '1' : undefined}>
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
          <MobileShopControls enabled={liteHudPrefs.shopHighlight} onToggle={overlay ? undefined : frameControls.setShopHighlight}
            onOpen={() => setShopTargetSheet('targets')} />
          {lanHost.supported && (
            <button
              type="button"
              className={`mlite-top-btn is-lan${lanHost.hostState?.enabled ? ' is-connected' : ''}`}
              aria-label="无线网页副屏主机"
              title="无线网页副屏主机"
              onClick={() => setLanModal(true)}
            >
              <Wifi size={12} />
              <span>
                {lanHost.hostState?.enabled ? `已连 ${lanHost.hostState.peerCount} 台` : '副屏'}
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
          {!overlay && <button type="button" className="mlite-top-btn" {...announcements.button}>
            <Megaphone size={14} />{announcements.badge}
          </button>}
          {!overlay && <button type="button" className="mlite-top-btn d-ticket-top-btn" {...activityCenter.button}>
            <Gift size={12} /><span>活动</span>{activityCenter.dots}
          </button>}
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
      {overlay && <MobileFrameControls {...frameControls} />}
      {/* 切页保活，独立滚动 */}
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
            {overlay && (calibrationProps.onSetCutoutMarginPct || calibrationProps.onUpdateCalibration) && (
              <div className="mlite-panel mlite-ov-cutout-bar" data-testid="lite-overlay-cutout-bar" aria-label="去占位栏与屏距同步校准">
                <OverlayCutoutControls {...calibrationProps} />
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

              <MobileLeakPills totals={totals} />
            </div>

            {/* 2. 2x2 Four-Player Dual-Track Cards (+ HP + Shop Tier + Active Covenants) */}
            {displaySeats.length > 0 ? (
              <MobileSeatCards seats={displaySeats} maxMetric={maxMetric} prepReady={computeMobilePrepReadyState(capture)} />
            ) : (
              <section className="mlite-panel">
                <div className="mlite-empty">
                  {supported
                    ? '开启上方「本机实时抓包」进入对局后，自动显示 4 人双轨兜漏、本数与实时激活盟约'
                    : '当前环境不支持本机抓包。可用微信、浏览器扫描主机二维码查看对局。'}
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

            <MobileNextWavesPanel
              waves={allWaves}
              currentRound={curRound}
              onOpenAllWaves={() => switchTab('waves')}
              emptyText="尚未收到出怪预告，收到后会自动显示。"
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
              </div>
              {allWaves.length > 0 && <small className="mlite-wave-coverage">{describeMobileWaveCoverage(allWaves)}</small>}
              {allWaves.length > 0 ? (
                allWaves.map(w => {
                  const isBoss = w.bossWave;
                  const isCur = w.round === curRound;
                  const nextIdx = capture?.nextTwoWaves?.findIndex(nw => nw.round === w.round) ?? -1;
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
                <div className="mlite-empty">尚未收到出怪预告。进入对局后，已知波次会在这里按回合显示。</div>
              )}
            </section>
          </div>
        </section>
      )}

      {visitedTabs.has('deck') && <section className="m-deck-panel" hidden={tab !== 'deck'} aria-label="牌库">
        <Suspense fallback={<div className="m-deck-empty">正在载入牌库…</div>}>
          <MobileDeckPool active={tab === 'deck'} capture={capture} round={curRound} liveShopLevel={liteSelfShopLevel}
            userState={shopTargetState} wishlist={wishlist} bannedCovenants={capture?.bannedCovenants} bannedOperators={capture?.bannedOperators} />
        </Suspense>
      </section>}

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
              <MobileReportMatrix capture={capture} lite />
            ) : (
              <section className="mlite-panel">
                <div className="mlite-empty">
                  {supported
                    ? '开启「实况」页本机抓包进入对局后，此处自动生成 R01–R15 回合漏兜汇总矩阵'
                    : '当前环境不支持本机抓包。可使用下方手动记牌战报，或用微信、浏览器扫描主机二维码查看对局。'}
                </div>
              </section>
            )}
            <details className="mlite-legacy-manual-report">
              <summary>手动记牌战报（旧版备用）</summary>
              <div className="mlite-legacy-manual-report-body">
                <Suspense fallback={<div style={{ padding: 16 }}>正在载入战报…</div>}>
                  <MatchReport hasActiveComp={false} embedded />
                </Suspense>
              </div>
            </details>
            </div>
          </div>
        </section>
      )}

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
          aria-selected={tab === 'deck'}
          className={tab === 'deck' ? 'is-active' : ''}
          onClick={() => switchTab('deck')}
        >
          <Layers size={13} />牌库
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
              <MobileFrameControls {...frameControls} />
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
              <OcclusionSettings />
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
              <CollapsedFrameControls {...collapsedFrameProps} />
              {(frameControls.setLeftMode || frameControls.setShopHighlight) && <OverlayHelp android settings />}
              <TelemetryPrivacyToggle variant="mobile" />
              <div className="m-sysmenu-list">
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setShopTargetSheet('targets'); }}>
                  <Crosshair size={14} />
                  <span className="m-sysmenu-item-text">商店描框目标库</span>
                  {liteHudPrefs.hasShopHighlight && <span className="m-sysmenu-badge">{liteHudPrefs.shopHighlight ? '已开' : '已关'}</span>}
                </button>
                <CalibrationMenuButton {...calibrationProps} overlay={overlay} onOpen={() => {
                  setSysMenuOpen(false);
                  if (!overlay) setShopTargetSheet('calibration');
                }} />
                {!overlay && <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); activityCenter.openActivity(); }}>
                  <Gift size={14} /><span className="m-sysmenu-item-text">活动中心</span>
                  {activityCenter.hasBadge && <span className="m-sysmenu-badge is-alert">有新动态</span>}
                </button>}
                <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setTicketModalOpen(true); }}>
                  <MessageSquarePlus size={14} />
                  <span className="m-sysmenu-item-text">工单与意见反馈</span>
                  {adminOpenTickets > 0 ? <span className="m-sysmenu-badge is-alert">{adminOpenTickets} 待处理</span> : <span className="m-sysmenu-badge">截图 / 视频</span>}
                </button>
                {lanHost.supported && (
                  <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setLanModal(true); }}>
                    <Wifi size={14} />
                    <span className="m-sysmenu-item-text">无线网页副屏主机</span>
                    <span className="m-sysmenu-badge">
                      {lanHost.hostState?.enabled ? `已连 ${lanHost.hostState.peerCount} 台` : '未开启'}
                    </span>
                  </button>
                )}
                {window.PRTSUpdate && hotUpdateSummary?.label !== '更新已禁用' && (
                  <button type="button" className="m-sysmenu-item" onClick={() => { setSysMenuOpen(false); setHotUpdateOpenSignal(n => n + 1); }}>
                    <Download size={14} />
                    <span className="m-sysmenu-item-text">版本与热更新</span>
                    <span className={`m-sysmenu-badge${hotUpdateSummary?.hasUpdate ? ' is-alert' : ''}`}>{hotUpdateSummary?.label || '检查更新'}</span>
                  </button>
                )}
              {overlay && getLiteOverlayBridge()?.stopOverlay && (
                <OverlayExit onExit={() => {
                  setSysMenuOpen(false);
                  getLiteOverlayBridge()?.stopOverlay?.();
                }} />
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
          <section className="m-confirm m-lan-modal" role="dialog" aria-modal="true" aria-label="无线网页副屏配对" onClick={e => e.stopPropagation()}>
            <div className="mr-modal-head">
              <strong>无线网页副屏主机</strong>
              <button type="button" className="mlite-top-btn" aria-label="关闭无线网页副屏设置" onClick={() => setLanModal(false)}><X size={14} /></button>
            </div>
            <MobileLanPanel
              defaultExpanded
              sharedHost={lanHost.hostState}
              hostSupported={lanHost.supported}
              onToggleHost={lanHost.setEnabled}
              onRefreshHostPin={lanHost.refreshPin}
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
      {announcements.open && <Suspense fallback={null}>
        <AnnouncementCenterModal center={announcements} onOpenActivity={activityCenter.openActivity} />
      </Suspense>}
      {activityCenter.open && <Suspense fallback={null}>
        <ActivityCenterModal center={activityCenter} onRequireAuth={hint => setAuthModalState({ open: true, hint })} />
      </Suspense>}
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
        open={!!shopTargetSheet}
        initialCalibrationOpen={shopTargetSheet === 'calibration'}
        onClose={() => setShopTargetSheet(null)}
        productMode="telemetry"
        overlay={overlay}
        matchKey={matchKey}
        wishlist={wishlist}
        enabled={liteHudPrefs.shopHighlight}
        onToggleEnabled={frameControls.setShopHighlight}
        round={curRound}
        liveShopLevel={liteSelfShopLevel}
        bannedCovenants={capture?.bannedCovenants}
        bannedOperators={capture?.bannedOperators}
        {...calibrationProps}
      />
    </div>
  );
}
