// 青逝痕 Tenkinoko 制作
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Ban,
  BookOpen,
  Cpu,
  Download,
  Flame,
  Heart,
  Layers,
  LayoutGrid,
  Radio,
  ShieldAlert,
  Skull,
  Swords,
  Unlink,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { CURRENT_SEQUENCE_ID, getActiveSeasonCatalog, resolveCompSequence } from '../data/seasonCatalog';
import { buildPlazaGuidesAndMaps, loadCachedPlazaState } from '../shared/plazaSyncStore';
import {
  classifyBannedOperators,
  evaluateCompUnderBans,
  getRecommendedPaceForRound,
  normalizeBanOperatorName,
  rankCompsByBanState,
} from '../utils/tacticalLogic';
import { detectUnownedOperatorsFromReport } from '../utils/operatorOwnership';
import { DerivedText } from '../components/DerivedText';
import { summarizeBlockedReasons } from '../components/guidePresentation';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import {
  defaultBossRound,
  isNormalSpawn,
  readBattleReport,
  REPORT_SEATS,
  roundMetrics,
  type BattleReport,
} from '../desktop/battleReportData';
import { BattleReportDeckPool } from '../desktop/BattleReportDeckPool';
import { extractCanonicalEquipNamesFromTexts } from '../desktop/shopTargetStore';
import { BossDamage, LeaderInlineBar, seatDisplayText } from '../desktop/BattleReportPanels';
import { RoundMatrix } from '../desktop/BattleReportRounds';
import { BattleReportTelemetry, CompactOperatorBadge } from '../desktop/BattleReportTelemetry';
import { EquipIcon } from '../desktop/EquipIcon';
import { formatTelemetryRate, formatTelemetryTotal, isSoloMode } from '../desktop/combatTelemetry';
import { formatCovenantChipLabel, formatCovenantChipTitle, visibleSeatCovenants } from '../desktop/covenantBonds';
import { computeDeckPoolAlerts, shopAlertExclusions } from '../desktop/deckPoolAlerts';
import { computeMobilePrepReadyState, computePrepReadyState } from '../desktop/hudTelemetryViewModel';
import { formatModuleBadgeLabel, resolveUniequipModule } from '../data/uniequipModuleMap';
import { formatMobileBondLabel, formatMobileBondTitle, shouldEmitMobileAutoSync, visibleMobileBonds, type MobileCaptureState } from './MobileCapturePanel';
import { matchesConfirmedBans, reportBanFields } from '../desktop/banSyncEvidence';
import { useDesktopTheme } from '../desktop/desktopTheme';
import { getThemeChartPalette, PRTS_CHART } from '../desktop/prtsChartKit';
import { PRODUCT_BRAND } from '../brand/productBrand';
import type { MobileLanBridgeState, MobileLanPayload } from './MobileLanPanel';
import { readGuideExtraComp, type WebCompanionOrientationMode } from './webCompanionModel';
import '../desktop/battleReports.css';
import './secondScreen.css';

export type SecondScreenTab = 'overview' | 'lineup' | 'deck' | 'rounds' | 'combat';
export type SecondScreenCombatSub = 'telemetry' | 'boss';

export const SECOND_SCREEN_UI_STORAGE_KEY = 'prts:second-screen-ui:v1';

export interface SecondScreenUiSnapshot {
  tab: SecondScreenTab;
  combatSub: SecondScreenCombatSub;
  matchSig: string;
  bossRoundPick: number | null;
  guideRoundOverride: number | null;
  scrollByTab: Partial<Record<SecondScreenTab, number>>;
}

const VALID_TABS: readonly SecondScreenTab[] = ['overview', 'lineup', 'deck', 'rounds', 'combat'];

function isValidSecondScreenTab(raw: unknown): raw is SecondScreenTab {
  return typeof raw === 'string' && (VALID_TABS as readonly string[]).includes(raw);
}

function normalizeRoundPick(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  return raw >= 1 && raw <= 15 ? raw : null;
}

function normalizeScrollByTab(raw: unknown): Partial<Record<SecondScreenTab, number>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: Partial<Record<SecondScreenTab, number>> = {};
  for (const key of VALID_TABS) {
    const val = record[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out[key] = Math.round(val);
    }
  }
  return out;
}

export function computeSecondScreenMatchSig(
  report: BattleReport | null,
  mobileCapture: MobileCaptureState | null,
  guide?: MobileLanPayload['guide'] | null,
): string {
  if (report) {
    if (report.match !== null && report.match !== undefined && Number.isFinite(report.match)) {
      return `report:${report.match}|${report.mode || ''}|${report.self ?? ''}`;
    }
    const namesSig = REPORT_SEATS.map(s => report.names[s] || '').join(',');
    const banSig = [...report.bannedCovenants].sort().join(',');
    return `report:nomatch|${report.mode || ''}|${report.difficulty || ''}|${report.boss || ''}|${report.self ?? ''}|${namesSig}|${banSig}`;
  }
  if (mobileCapture) {
    const banSig = [...(mobileCapture.bannedCovenants ?? [])].sort().join(',');
    return `capture:${mobileCapture.matchSerial || 0}|${mobileCapture.selfSeat || 0}|${banSig}`;
  }
  if (guide && (guide.selectedCompId || guide.compTitle || (guide.bannedCovenants?.length ?? 0) > 0)) {
    const banSig = [...(guide.bannedCovenants ?? [])].sort().join(',');
    return `guide:${guide.selectedCompId || ''}|${guide.compTitle || ''}|${banSig}`;
  }
  return '';
}

function resolveSessionStorage(override?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (override !== undefined) return override;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function readSecondScreenUiSnapshot(options: {
  productMode?: 'full' | 'telemetry';
  matchSig?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
} = {}): SecondScreenUiSnapshot {
  const productMode = options.productMode ?? 'full';
  const currentMatchSig = typeof options.matchSig === 'string' ? options.matchSig : '';
  const fallback: SecondScreenUiSnapshot = {
    tab: 'overview',
    combatSub: 'telemetry',
    matchSig: currentMatchSig,
    bossRoundPick: null,
    guideRoundOverride: null,
    scrollByTab: {},
  };
  const storage = resolveSessionStorage(options.storage);
  if (!storage) return fallback;
  try {
    const rawText = storage.getItem(SECOND_SCREEN_UI_STORAGE_KEY);
    if (!rawText) return fallback;
    const parsed = JSON.parse(rawText) as Partial<Record<keyof SecondScreenUiSnapshot, unknown>> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    let tab: SecondScreenTab = isValidSecondScreenTab(parsed.tab) ? parsed.tab : 'overview';
    if (productMode === 'telemetry' && tab === 'lineup') {
      tab = 'overview';
    }
    const combatSub: SecondScreenCombatSub = parsed.combatSub === 'boss' ? 'boss' : 'telemetry';
    const savedMatchSig = typeof parsed.matchSig === 'string' ? parsed.matchSig : '';
    const sameMatch = currentMatchSig !== '' && savedMatchSig === currentMatchSig;
    return {
      tab,
      combatSub,
      matchSig: currentMatchSig || savedMatchSig,
      bossRoundPick: sameMatch ? normalizeRoundPick(parsed.bossRoundPick) : null,
      guideRoundOverride: sameMatch ? normalizeRoundPick(parsed.guideRoundOverride) : null,
      scrollByTab: normalizeScrollByTab(parsed.scrollByTab),
    };
  } catch {
    return fallback;
  }
}

export function writeSecondScreenUiSnapshot(
  snapshot: SecondScreenUiSnapshot,
  storageOverride?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null,
): void {
  const storage = resolveSessionStorage(storageOverride);
  if (!storage) return;
  try {
    const payload: SecondScreenUiSnapshot = {
      tab: isValidSecondScreenTab(snapshot.tab) ? snapshot.tab : 'overview',
      combatSub: snapshot.combatSub === 'boss' ? 'boss' : 'telemetry',
      matchSig: typeof snapshot.matchSig === 'string' ? snapshot.matchSig : '',
      bossRoundPick: normalizeRoundPick(snapshot.bossRoundPick),
      guideRoundOverride: normalizeRoundPick(snapshot.guideRoundOverride),
      scrollByTab: normalizeScrollByTab(snapshot.scrollByTab),
    };
    storage.setItem(SECOND_SCREEN_UI_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota / private mode errors
  }
}

const TIER_ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] as const;
const MOBILE_IMPORTED_COMPS_KEY = 'prts-mobile-imported-comps-v1';
const SEAT_UNIT_COLLAPSE_LIMIT = 8;

function readGuideBannedOperators(guide: unknown): string[] {
  const raw = (guide as { bannedOperators?: unknown } | undefined)?.bannedOperators;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    const key = normalizeBanOperatorName(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 160) break;
  }
  return out;
}

type MobileBossPayload = NonNullable<NonNullable<MobileLanBridgeState['payload']>['mobileCapture']>['boss'];

function MobileBossPlayersCard({
  boss,
  showHpBar = true,
  headerAction,
}: {
  boss: NonNullable<MobileBossPayload>;
  showHpBar?: boolean;
  headerAction?: React.ReactNode;
}) {
  const themeId = useDesktopTheme();
  const chart = getThemeChartPalette(themeId);
  const secondaryBarColor = themeId === 'ursus' ? '#e06a3b' : chart.blue;
  const players = boss.players ?? [];
  const maxDmg = Math.max(1, ...players.map(p => p.damage || 0));
  return (
    <section className="ms-card" aria-label="Boss 战 4 人伤害与 DPS 排行">
      <header className="ms-card-head">
        <span className="ms-boss-head-title"><b className="d-prts-slash">//</b>{boss.name || '首领'} · Boss 伤害与 DPS 排行</span>
        {headerAction ?? (
          <small>
            全队 {formatTelemetryTotal(boss.teamDamage)}
            {boss.teamDps > 0 ? ` (${formatTelemetryRate(boss.teamDps)})` : ''}
          </small>
        )}
      </header>
      {showHpBar && (boss.maxHp > 0 || boss.teamDamage > 0) && (
        <div className="ms-boss-mini-hp">
          <div>
            <span>
              <Flame size={11} />
              {boss.name || '首领'}
              {boss.hpPct >= 0 ? ` · HP ${boss.hpPct}%` : ''}
            </span>
            <b>
              全队 {formatTelemetryTotal(boss.teamDamage)}
              {boss.teamDps > 0 ? ` (${formatTelemetryRate(boss.teamDps)})` : ''}
            </b>
          </div>
          {boss.maxHp > 0 && (
            <span className="ms-hp-bar">
              <i style={{ width: `${Math.max(0, Math.min(100, (boss.hp / boss.maxHp) * 100))}%` }} />
            </span>
          )}
        </div>
      )}
      <div className="ms-op-bars">
        {players.map((p, idx) => {
          const rawPct = typeof p.bossHpPct === 'number' && Number.isFinite(p.bossHpPct)
            ? p.bossHpPct
            : (Number.isFinite(p.sharePct) ? p.sharePct : 0);
          const pct = Math.max(0, Math.min(100, Math.floor(rawPct)));
          return (
            <div key={p.seat} className="ms-boss-player-row">
              <small>#{p.rank}</small>
              <strong data-self={p.isSelf}>{p.isSelf ? '我·' : ''}{p.name}</strong>
              <span className="ms-bar-track">
                <i
                  style={{
                    width: `${Math.max(5, ((p.damage || 0) / maxDmg) * 100)}%`,
                    background: p.isSelf ? chart.ochre : idx === 0 ? (themeId === 'ursus' ? '#d97706' : chart.sage) : secondaryBarColor,
                  }}
                />
              </span>
              <b>{formatTelemetryTotal(p.damage || 0)}</b>
              <em>{p.dps > 0 ? formatTelemetryRate(p.dps) : ''}</em>
              <span className="ms-share">{pct}%</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function loadMobileImportedCompsFallback(): MetaCompGuide[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(MOBILE_IMPORTED_COMPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function MobileSecondScreen({
  lan,
  onDisconnect,
  onImportReport,
  productMode = 'full',
  comps,
  extraActions,
  exportButtonLabel = '存战报',
  orientationMode,
}: {
  lan: MobileLanBridgeState;
  onDisconnect(): void;
  onImportReport?: (report: BattleReport) => string | boolean | void;
  productMode?: 'full' | 'telemetry';
  comps?: readonly MetaCompGuide[];
  extraActions?: React.ReactNode;
  exportButtonLabel?: string;
  orientationMode?: WebCompanionOrientationMode;
}) {
  const themeId = useDesktopTheme();
  const chart = getThemeChartPalette(themeId);
  const opBarSecondary = themeId === 'ursus' ? '#e06a3b' : chart.blue || PRTS_CHART.blue;

  const report = useMemo<BattleReport | null>(() => {
    try {
      return lan.payload?.report ? readBattleReport(lan.payload.report, { assumeCurrentSeason: true }) : null;
    } catch {
      return null;
    }
  }, [lan.payload?.report]);

  const guide = lan.payload?.guide;
  const mobileCapture = lan.payload?.mobileCapture ?? null;
  const matchSig = useMemo(
    () => computeSecondScreenMatchSig(report, mobileCapture, guide),
    [report, mobileCapture, guide],
  );
  const initialUiRef = useRef<SecondScreenUiSnapshot | null>(null);
  if (initialUiRef.current === null) {
    initialUiRef.current = readSecondScreenUiSnapshot({ productMode, matchSig });
  }

  const [tab, setTab] = useState<SecondScreenTab>(() => initialUiRef.current!.tab);
  const [combatSub, setCombatSub] = useState<SecondScreenCombatSub>(() => initialUiRef.current!.combatSub);
  const [bossRoundPick, setBossRoundPick] = useState<number | null>(() => initialUiRef.current!.bossRoundPick);
  const [guideRoundOverride, setGuideRoundOverride] = useState<number | null>(() => initialUiRef.current!.guideRoundOverride);
  const [fallbackExtraComps, setFallbackExtraComps] = useState<MetaCompGuide[]>([]);
  const [banOpsSheetOpen, setBanOpsSheetOpen] = useState(false);
  const [expandedSeats, setExpandedSeats] = useState<Record<number, boolean>>({});
  const [confirmExit, setConfirmExit] = useState(false);
  const [saveNotice, setSaveNotice] = useState('');
  const mainScrollRef = useRef<HTMLElement>(null);
  const tabScrollRef = useRef<Partial<Record<SecondScreenTab, number>>>({ ...initialUiRef.current!.scrollByTab });
  const tabRef = useRef<SecondScreenTab>(tab);
  tabRef.current = tab;
  const matchSigRef = useRef<string>(matchSig);
  const hadMatchRef = useRef<boolean>(matchSig !== '');
  const isRestoringScrollRef = useRef<boolean>(false);
  const restoreRafRef = useRef<number | null>(null);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const uiStateRef = useRef({
    tab,
    combatSub,
    matchSig,
    bossRoundPick,
    guideRoundOverride,
  });
  uiStateRef.current = {
    tab,
    combatSub,
    matchSig,
    bossRoundPick,
    guideRoundOverride,
  };

  const persistUiNow = useCallback((nextTab?: SecondScreenTab) => {
    const cur = uiStateRef.current;
    if (cur.matchSig === '' && !hadMatchRef.current) {
      const probe = readSecondScreenUiSnapshot({ productMode, matchSig: '' });
      const preserved = probe.matchSig
        ? readSecondScreenUiSnapshot({ productMode, matchSig: probe.matchSig })
        : probe;
      writeSecondScreenUiSnapshot({
        tab: nextTab ?? cur.tab,
        combatSub: cur.combatSub,
        matchSig: preserved.matchSig,
        bossRoundPick: preserved.bossRoundPick,
        guideRoundOverride: preserved.guideRoundOverride,
        scrollByTab: tabScrollRef.current,
      });
      return;
    }
    writeSecondScreenUiSnapshot({
      tab: nextTab ?? cur.tab,
      combatSub: cur.combatSub,
      matchSig: cur.matchSig,
      bossRoundPick: cur.bossRoundPick,
      guideRoundOverride: cur.guideRoundOverride,
      scrollByTab: tabScrollRef.current,
    });
  }, [productMode]);

  const selectTab = useCallback((nextTab: SecondScreenTab) => {
    const normalized: SecondScreenTab = productMode === 'telemetry' && nextTab === 'lineup'
      ? 'overview'
      : nextTab;
    const prevTab = tabRef.current;
    const el = mainScrollRef.current;
    if (el && normalized !== prevTab && !isRestoringScrollRef.current) {
      tabScrollRef.current[prevTab] = Math.max(0, Math.round(el.scrollTop));
    }
    if (normalized !== prevTab) {
      persistUiNow(normalized);
      setTab(normalized);
    }
  }, [persistUiNow, productMode]);

  const restoreTabScroll = useCallback((targetTab: SecondScreenTab) => {
    const el = mainScrollRef.current;
    if (!el) return;
    const targetTop = tabScrollRef.current[targetTab] ?? 0;
    isRestoringScrollRef.current = true;
    el.scrollTop = targetTop;
    el.scrollLeft = 0;
    if (restoreRafRef.current !== null) {
      window.cancelAnimationFrame(restoreRafRef.current);
    }
    restoreRafRef.current = window.requestAnimationFrame(() => {
      restoreRafRef.current = null;
      const curEl = mainScrollRef.current;
      if (curEl) {
        curEl.scrollTop = tabScrollRef.current[tabRef.current] ?? 0;
        curEl.scrollLeft = 0;
      }
      window.requestAnimationFrame(() => {
        isRestoringScrollRef.current = false;
      });
    });
  }, []);

  useLayoutEffect(() => {
    restoreTabScroll(tab);
  }, [tab, orientationMode, restoreTabScroll]);

  useEffect(() => {
    const el = mainScrollRef.current;
    if (!el) return;
    let lastW = Math.round(el.clientWidth);
    let lastH = Math.round(el.clientHeight);

    const handleStageResize = () => {
      const nextW = Math.round(el.clientWidth);
      const nextH = Math.round(el.clientHeight);
      if (nextW === lastW && nextH === lastH) return;
      lastW = nextW;
      lastH = nextH;
      restoreTabScroll(tabRef.current);
    };

    const ro = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => handleStageResize())
      : null;
    ro?.observe(el);

    const stageEl = el.closest('.wc-orient-stage');
    const mo = stageEl && typeof MutationObserver === 'function'
      ? new MutationObserver(() => restoreTabScroll(tabRef.current))
      : null;
    if (mo && stageEl) {
      mo.observe(stageEl, {
        attributes: true,
        attributeFilter: ['data-orient-mode', 'data-rot'],
      });
    }

    return () => {
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [restoreTabScroll]);

  useEffect(() => {
    const prevSig = matchSigRef.current;
    if (prevSig === matchSig) return;
    matchSigRef.current = matchSig;
    if (matchSig !== '') {
      hadMatchRef.current = true;
    }
    if (prevSig === '' && matchSig !== '') {
      const restored = readSecondScreenUiSnapshot({ productMode, matchSig });
      setBossRoundPick(restored.bossRoundPick);
      setGuideRoundOverride(restored.guideRoundOverride);
      return;
    }
    setBossRoundPick(null);
    setGuideRoundOverride(null);
  }, [matchSig, productMode]);

  useEffect(() => {
    persistUiNow();
  }, [tab, combatSub, matchSig, bossRoundPick, guideRoundOverride, persistUiNow]);

  useEffect(() => {
    const flushScroll = () => {
      const el = mainScrollRef.current;
      if (el && !isRestoringScrollRef.current) {
        tabScrollRef.current[tabRef.current] = Math.max(0, Math.round(el.scrollTop));
      }
      persistUiNow();
    };
    window.addEventListener('pagehide', flushScroll);
    return () => {
      window.removeEventListener('pagehide', flushScroll);
      flushScroll();
    };
  }, [persistUiNow]);

  useEffect(() => {
    if (productMode !== 'full' || (comps && comps.length > 0)) return;
    let alive = true;
    const imported = loadMobileImportedCompsFallback();
    if (imported.length > 0) {
      setFallbackExtraComps(imported);
    }
    void loadCachedPlazaState()
      .then(cached => {
        if (!alive) return;
        const { plazaGuides } = buildPlazaGuidesAndMaps(cached, getActiveSeasonCatalog());
        const merged: MetaCompGuide[] = [];
        const seen = new Set<string>();
        for (const item of [...imported, ...plazaGuides]) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          merged.push(item);
        }
        if (merged.length > 0) {
          setFallbackExtraComps(merged);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [comps, productMode]);

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
    }
    if (scrollSaveTimerRef.current !== null) {
      window.clearTimeout(scrollSaveTimerRef.current);
    }
    if (restoreRafRef.current !== null) {
      window.cancelAnimationFrame(restoreRafRef.current);
    }
  }, []);
  useEscapeLayer(banOpsSheetOpen, ESCAPE_PRIORITY.MODAL, () => setBanOpsSheetOpen(false));

  const mobileBoss = mobileCapture?.boss ?? null;
  const mobileBossPlayers = mobileBoss?.players ?? [];
  const isAndroidHost = lan.payload?.hostKind === 'android';
  const solo = isSoloMode(report?.mode);
  const selfSeat = report?.self ?? (solo ? 1 : 1);
  const liveRound = report?.current || report?.rounds.at(-1)?.number || mobileCapture?.round || guide?.currentRound || 1;
  const selfLineup = report ? report.lineups[selfSeat] : undefined;
  const selfHp = report ? report.hp[selfSeat] : undefined;
  const bannedCovenants = useMemo(
    () => [...new Set([...(report?.bannedCovenants ?? []), ...(guide?.bannedCovenants ?? [])])],
    [report?.bannedCovenants, guide?.bannedCovenants],
  );
  const bannedOperators = useMemo(
    () => [...new Set([...(report?.bannedOperators ?? []), ...readGuideBannedOperators(guide)])],
    [report?.bannedOperators, guide],
  );
  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(bannedOperators, bannedCovenants),
    [bannedOperators, bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [bannedOperators],
  );
  const unownedOperatorEvidence = useMemo(
    () => detectUnownedOperatorsFromReport(report, selfSeat),
    [report, selfSeat],
  );
  const ownershipContext = useMemo(
    () => ({ unownedOperators: unownedOperatorEvidence }),
    [unownedOperatorEvidence],
  );
  const unownedOpNormSet = useMemo(
    () => new Set(unownedOperatorEvidence
      .map(item => normalizeBanOperatorName(item.name)).filter(Boolean)),
    [unownedOperatorEvidence],
  );

  useEffect(() => {
    if (productMode === 'telemetry' && tab === 'lineup') {
      selectTab('overview');
    }
  }, [productMode, tab, selectTab]);

  useEffect(() => {
    if (bannedOperators.length === 0) setBanOpsSheetOpen(false);
  }, [bannedOperators.length]);

  const syncedHostComp = useMemo(() => readGuideExtraComp(guide), [guide]);

  const mergedComps = useMemo(() => {
    const merged: MetaCompGuide[] = [];
    const seen = new Set<string>();
    for (const item of [...(syncedHostComp ? [syncedHostComp] : []), ...(comps ?? []), ...fallbackExtraComps, ...META_COMPS]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }, [comps, fallbackExtraComps, syncedHostComp]);

  const scoringBans = useMemo(() => {
    const bans = { bannedCovenants, bannedOperators };
    const fields = mobileCapture && shouldEmitMobileAutoSync(mobileCapture) ? {
      confirmed: mobileCapture.bansConfirmed, covenants: mobileCapture.bannedCovenants, operators: mobileCapture.bannedOperators,
    } : reportBanFields(lan.payload?.report, report);
    return { ...bans, confirmed: matchesConfirmedBans(bans, fields) };
  }, [bannedCovenants, bannedOperators, mobileCapture, lan.payload?.report, report]);
  const hostCompLocked = Boolean(guide?.selectedCompId || guide?.compTitle);
  const activeComp = useMemo(() => {
    if (guide?.selectedCompId) {
      const exact = mergedComps.find(c => c.id === guide.selectedCompId);
      if (exact) return exact;
    }
    if (guide?.compTitle) {
      const byTitle = mergedComps.find(c => c.title === guide.compTitle);
      if (byTitle) return byTitle;
    }
    const seq1Pool = mergedComps.filter(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID);
    const defaultPool = seq1Pool.length > 0 ? seq1Pool : mergedComps;
    const ranked = rankCompsByBanState(defaultPool, scoringBans, ownershipContext);
    return ranked.find(item => item.status !== 'blocked')?.comp ?? defaultPool[0] ?? META_COMPS[0];
  }, [guide?.selectedCompId, guide?.compTitle, mergedComps, ownershipContext, scoringBans]);

  const compEvaluation = useMemo(
    () => evaluateCompUnderBans(activeComp, scoringBans, ownershipContext),
    [activeComp, ownershipContext, scoringBans],
  );

  const prevLiveRoundRef = useRef<number>(liveRound);
  useEffect(() => {
    const prev = prevLiveRoundRef.current;
    prevLiveRoundRef.current = liveRound;
    if (guideRoundOverride !== null && liveRound !== prev && (liveRound >= guideRoundOverride || liveRound < prev)) {
      setGuideRoundOverride(null);
    }
  }, [liveRound, guideRoundOverride]);

  const guideRound = guideRoundOverride ?? Math.max(1, Math.min(15, liveRound));
  const pace = useMemo(() => getRecommendedPaceForRound(activeComp, guideRound), [activeComp, guideRound]);
  const activePhase = useMemo(
    () => activeComp.phases.find(p => p.phaseName === pace.activePhaseName) ?? activeComp.phases[0],
    [activeComp, pace.activePhaseName],
  );

  const hasSyncedComp = productMode === 'full' && Boolean(guide?.compTitle);
  const suggestedOperatorNames = useMemo(
    () => (hasSyncedComp
      ? [...new Set(activeComp.phases.flatMap(p => [...p.fieldOperators.map(o => o.name), ...p.benchOperators.map(o => o.name)]))]
      : []),
    [activeComp, hasSyncedComp],
  );
  const suggestedEquipNames = useMemo(
    () => (hasSyncedComp ? extractCanonicalEquipNamesFromTexts(activeComp.equipmentTips) : []),
    [activeComp.equipmentTips, hasSyncedComp],
  );

  const bossRound = bossRoundPick ?? defaultBossRound(report ?? undefined);

  const topOps = useMemo(
    () => (report?.telemetry?.operators ?? []).filter(o => o.totalDamage > 0).slice(0, 5),
    [report],
  );
  const maxOpDmg = Math.max(1, ...topOps.map(o => o.totalDamage));
  const bossPool = report?.telemetry?.enemyPool?.boss;

  const upcomingSpawns = useMemo(() => {
    const planSpawns = (report?.preview ?? []).filter(p => p.round === liveRound && p.kind === 'plan' && isNormalSpawn(p)).slice(0, 6);
    if (planSpawns.length > 0) return planSpawns;
    const capForecast = mobileCapture?.forecastEnemies ?? [];
    if (capForecast.length > 0) {
      return capForecast.slice(0, 6).map(e => ({ id: e.id || e.name, name: e.name, count: e.count }));
    }
    return [];
  }, [report, liveRound, mobileCapture?.forecastEnemies]);

  const seatSummaries = useMemo(() => {
    if (!report) return [];
    const seats = solo ? ([1] as const) : REPORT_SEATS;
    return seats.map(seat => {
      const elim = report.eliminated[seat];
      const hp = report.hp[seat];
      const lineup = report.lineups[seat];
      let leaks = 0;
      let assists = 0;
      for (const r of report.rounds) {
        if (elim !== undefined && r.number > elim) continue;
        const [lk, as] = roundMetrics(r, seat, report.self);
        leaks += lk?.value ?? 0;
        assists += as?.value ?? 0;
      }
      return { seat, elim, hp, lineup, leaks, assists };
    });
  }, [report, solo]);

  const teamTotals = useMemo(() => {
    let leaks = 0;
    let assists = 0;
    for (const s of seatSummaries) {
      leaks += s.leaks;
      assists += s.assists;
    }
    return { leaks, assists };
  }, [seatSummaries]);

  const tabs: { id: SecondScreenTab; label: string; icon: typeof LayoutGrid; badge?: string | number }[] = productMode === 'full'
    ? [
      { id: 'overview', label: '态势总览', icon: LayoutGrid },
      { id: 'lineup', label: '阵容攻略', icon: BookOpen },
      { id: 'deck', label: '当局牌库', icon: Layers, badge: report?.deckPool?.operators.length },
      { id: 'rounds', label: '战报兜底', icon: Activity, badge: report?.rounds.length || undefined },
      { id: 'combat', label: '伤害·Boss', icon: Swords, badge: topOps.length || mobileBossPlayers.length || undefined },
    ]
    : [
      { id: 'overview', label: '态势总览', icon: LayoutGrid },
      { id: 'deck', label: '当局牌库', icon: Layers, badge: report?.deckPool?.operators.length },
      { id: 'rounds', label: '战报兜底', icon: Activity, badge: report?.rounds.length || undefined },
      { id: 'combat', label: '伤害·Boss', icon: Swords, badge: topOps.length || mobileBossPlayers.length || undefined },
    ];

  const isTelemetryBrand = productMode === 'telemetry' || PRODUCT_BRAND.mode === 'telemetry';
  const brandChipLabel = isTelemetryBrand ? 'LITE' : PRODUCT_BRAND.shortName;
  const brandTitle = isTelemetryBrand
    ? (PRODUCT_BRAND.mode === 'telemetry' ? PRODUCT_BRAND.name : 'PRTS 卫戍终端[Lite]')
    : PRODUCT_BRAND.name;
  const isReconnecting = lan.status === 'reconnecting';
  const reportEnded = Boolean(lan.payload?.reportEnded);
  const isLiveSecondScreen = Boolean(report && !reportEnded && lan.status === 'connected');
  const prepReady = useMemo(() => {
    if (!isLiveSecondScreen) return null;
    return computePrepReadyState(report, { live: true })
      ?? computeMobilePrepReadyState(mobileCapture, { live: true });
  }, [isLiveSecondScreen, mobileCapture, report]);
  const lanPoolTargets = useMemo<string[]>(() => {
    const raw = guide?.extra && typeof guide.extra === 'object'
      ? (guide.extra as { poolTargets?: unknown }).poolTargets
      : undefined;
    const targets = Array.isArray(raw) ? raw
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map(item => item.trim())
      .slice(0, 24) : [];
    return [...targets, ...shopAlertExclusions([], bannedOperators)];
  }, [guide?.extra, bannedOperators]);
  const poolAlerts = useMemo(
    () => computeDeckPoolAlerts({
      report,
      live: Boolean(lan.payload && !reportEnded),
      targetKeys: lanPoolTargets,
      bannedCovenants,
      isLiteBrand: isTelemetryBrand,
    }),
    [isTelemetryBrand, lan.payload, lanPoolTargets, bannedCovenants, report, reportEnded],
  );
  const hasLiveMatch = Boolean(report || (mobileCapture && ((mobileCapture.round ?? 0) > 0 || mobileCapture.running)));
  const statusText = isReconnecting
    ? '重连中…'
    : !hasLiveMatch
      ? '待开局'
      : reportEnded
        ? `回放 · R${String(liveRound).padStart(2, '0')}`
        : `LIVE · R${String(liveRound).padStart(2, '0')}`;

  return (
    <div className="ms-root" data-reconnecting={isReconnecting} data-product={isTelemetryBrand ? 'telemetry' : 'full'}>
      {/* Fixed Compact Landscape Top Tactical Bar (40px) */}
      <header className="ms-topbar" data-tab-count={tabs.length}>
        <div className="ms-brand">
          <span className="ms-chip" title={brandTitle}>{brandChipLabel}</span>
          <span className="ms-live-pill" data-tone={isReconnecting ? 'warn' : hasLiveMatch && !reportEnded ? 'live' : 'idle'}>
            <i />
            {statusText}
          </span>
          {report?.difficulty && <span className="ms-meta-tag is-diff">{report.difficulty}</span>}
          {selfLineup?.shopLevel && <span className="ms-meta-tag is-ochre">{selfLineup.shopLevel}本</span>}
          {selfHp !== undefined && (
            <span className="ms-meta-tag" data-low={selfHp <= 5}>
              <Heart size={10} />{selfHp}
            </span>
          )}
          {bannedOperators.length > 0 && (
            <button
              type="button"
              className="ms-meta-tag is-ban-ops"
              aria-expanded={banOpsSheetOpen}
              title={`本局禁用干员 ${bannedOperators.length} 人（独立/附加 ${classifiedBannedOps.independent.length} 人），点击查看名单`}
              onClick={() => setBanOpsSheetOpen(v => !v)}
            >
              <Ban size={10} />
              <span>禁<span className="ms-ban-ops-word">干员</span> {bannedOperators.length}</span>
            </button>
          )}
        </div>

        <nav className="ms-nav" aria-label="无线网页副屏模块切换">
          {tabs.map(item => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="ms-tab"
                aria-pressed={tab === item.id}
                onClick={() => {
                  selectTab(item.id);
                  if (confirmExit) {
                    setConfirmExit(false);
                    if (exitTimerRef.current !== null) {
                      window.clearTimeout(exitTimerRef.current);
                      exitTimerRef.current = null;
                    }
                  }
                }}
              >
                <Icon size={13} />
                <span>{item.label}</span>
                {item.badge !== undefined && <em>{item.badge}</em>}
              </button>
            );
          })}
        </nav>

        <div className="ms-actions">
          {onImportReport && report && (
            <>
              <button
                type="button"
                className="ms-act-btn is-save"
                title="导出本局战报"
                onClick={() => {
                  if (confirmExit) {
                    setConfirmExit(false);
                    if (exitTimerRef.current !== null) {
                      window.clearTimeout(exitTimerRef.current);
                      exitTimerRef.current = null;
                    }
                  }
                  const res = onImportReport(report);
                  const msg = typeof res === 'string'
                    ? res
                    : res === false
                      ? '当前尚无实战回合可导入'
                      : '已同步战报，可前往战报页导出相册';
                  setSaveNotice(msg);
                  if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
                  noticeTimerRef.current = window.setTimeout(() => setSaveNotice(''), 2600);
                }}
              >
                <Download size={12} />
                <span>{exportButtonLabel}</span>
              </button>
              <span className="ms-actions-divider" aria-hidden="true" />
            </>
          )}
          {extraActions}
          <button
            type="button"
            className={`ms-act-btn is-exit${confirmExit ? ' is-confirming' : ''}`}
            title={confirmExit ? '再次点击确认断开无线网页副屏' : '断开无线网页副屏并返回配对页'}
            aria-label={confirmExit ? '再次点击确认断开无线网页副屏' : '断开无线网页副屏'}
            onClick={() => {
              if (confirmExit) {
                if (exitTimerRef.current !== null) {
                  window.clearTimeout(exitTimerRef.current);
                  exitTimerRef.current = null;
                }
                setConfirmExit(false);
                onDisconnect();
                return;
              }
              setConfirmExit(true);
              if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
              exitTimerRef.current = window.setTimeout(() => {
                setConfirmExit(false);
                exitTimerRef.current = null;
              }, 3500);
            }}
          >
            <Unlink size={12} />
            <span>{confirmExit ? '再点断开' : '断开'}</span>
          </button>
        </div>
      </header>

      {/* Main Horizontal Viewport Body */}
      <main
        className="ms-body"
        ref={mainScrollRef}
        onScroll={e => {
          if (isRestoringScrollRef.current) return;
          tabScrollRef.current[tabRef.current] = Math.max(0, Math.round(e.currentTarget.scrollTop));
          if (scrollSaveTimerRef.current !== null) {
            window.clearTimeout(scrollSaveTimerRef.current);
          }
          scrollSaveTimerRef.current = window.setTimeout(() => {
            scrollSaveTimerRef.current = null;
            persistUiNow();
          }, 120);
        }}
      >
        <div className="ms-tab-pane" hidden={tab !== 'overview'}>
          <div className="ms-overview-grid">
            {/* Left Column: Current Tactical Guide (full) or Live Telemetry Summary (telemetry) + Live Combat / Standby Radar */}
            <div className="ms-col">
              {productMode === 'full' ? (
                <section className="ms-card is-accent">
                  <header className="ms-card-head">
                    <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>R{String(liveRound).padStart(2, '0')} 当前战术节奏</span>
                    <span className="ms-head-right">
                      {!hostCompLocked && (
                        <span className="ms-fallback-tag">默认首推（主机未锁阵）</span>
                      )}
                      <small title={guide?.compTitle || activeComp.title}>{guide?.compTitle || activeComp.title}</small>
                    </span>
                  </header>
                  <p className="ms-pace-copy">
                    {guide?.paceTip ? (
                      <DerivedText text={guide.paceTip} />
                    ) : (
                      <>推荐 {pace.recommendedTier} 本 · <DerivedText text={pace.currentAction || activeComp.strategistTip} /></>
                    )}
                  </p>
                  {(bannedCovenants.length > 0 || bannedOperators.length > 0) && (
                    <div className="ms-ban-strip">
                      {bannedCovenants.length > 0 && <small>受限盟约</small>}
                      {bannedCovenants.map(name => <span key={name}>{name}</span>)}
                      {bannedOperators.length > 0 && (
                        <button
                          type="button"
                          className="ms-ban-ops-chip"
                          onClick={() => setBanOpsSheetOpen(true)}
                        >
                          <Ban size={10} />
                          <span>
                            禁干员 {bannedOperators.length} 人
                            {classifiedBannedOps.independent.length > 0 ? ` · 独立 ${classifiedBannedOps.independent.length}` : ''}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                  {compEvaluation.blockedReasons.length > 0 && (
                    <div className="ms-ban-warn" role="alert">
                      <div className="ms-ban-warn-head">
                        <ShieldAlert size={13} />
                        <strong>{summarizeBlockedReasons(compEvaluation.blockedReasons, compEvaluation.statusLabel)}</strong>
                      </div>
                      {compEvaluation.pivotAdvice && <p>{compEvaluation.pivotAdvice}</p>}
                    </div>
                  )}
                </section>
              ) : (
                <section className="ms-card is-accent" aria-label="战报与出怪实时态势">
                  <header className="ms-card-head">
                    <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>R{String(liveRound).padStart(2, '0')} 战报与出怪实时态势</span>
                    <small>
                      {report
                        ? `${report.rounds.length} 回合 · ${solo ? '独立模拟' : '同盟模拟'}${report.difficulty ? ` · ${report.difficulty}` : ''}`
                        : '待开局同步'}
                    </small>
                  </header>
                  {report ? (
                    <>
                      <div className="ms-tele-overview-kpis">
                        <div>
                          <small>我方本数</small>
                          <b className="is-tier">{selfLineup?.shopLevel ? `${selfLineup.shopLevel}本` : '—'}</b>
                        </div>
                        <div>
                          <small>当前生命</small>
                          <b className={selfHp !== undefined && selfHp <= 5 ? 'is-loss' : 'is-hp'}>
                            {selfHp !== undefined ? selfHp : '—'}
                          </b>
                        </div>
                        <div>
                          <small>{solo ? '累计漏怪' : '全队漏怪'}</small>
                          <b className={teamTotals.leaks > 0 ? 'is-loss' : 'is-clean'}>{teamTotals.leaks}</b>
                        </div>
                        {!solo && (
                          <div>
                            <small>全队兜底</small>
                            <b className="is-help">+{teamTotals.assists}</b>
                          </div>
                        )}
                      </div>
                      {upcomingSpawns.length > 0 && (topOps.length > 0 || mobileBossPlayers.length > 0) && (
                        <div className="ms-tele-overview-spawns">
                          <small>R{liveRound} 本波预告</small>
                          <div className="ms-spawn-chips">
                            {upcomingSpawns.map((sp, i) => (
                              <span key={`${sp.id}-${i}`}>
                                {sp.name}<b>×{sp.count ?? '?'}</b>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="ms-pace-copy">
                      纯净版无线网页副屏已就绪，进入卫戍对局后自动同步四席血量、漏怪兜底、本波出怪与首领伤害。
                    </p>
                  )}
                  {(bannedCovenants.length > 0 || bannedOperators.length > 0) && (
                    <div className="ms-ban-strip">
                      {bannedCovenants.length > 0 && <small>本局受限盟约</small>}
                      {bannedCovenants.map(name => <span key={name}>{name}</span>)}
                      {bannedOperators.length > 0 && (
                        <button
                          type="button"
                          className="ms-ban-ops-chip"
                          onClick={() => setBanOpsSheetOpen(true)}
                        >
                          <Ban size={10} />
                          <span>
                            禁干员 {bannedOperators.length} 人
                            {classifiedBannedOps.independent.length > 0 ? ` · 独立 ${classifiedBannedOps.independent.length}` : ''}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {!report && mobileBossPlayers.length === 0 ? (
                <section className="ms-card ms-standby-card">
                  <div className="ms-standby-top">
                    <Radio size={18} className="ms-radar-icon" />
                    <div>
                      <strong>
                        已连接{isAndroidHost ? '安卓' : '电脑'}主机 · {lan.peerProduct || brandTitle}
                      </strong>
                      <small>{lan.host}:{lan.port} · 等待游戏进入卫戍对局</small>
                    </div>
                  </div>
                  <p className="ms-standby-desc">
                    进入对局后，本屏将自动同步实时回合承压、队友漏怪兜底、{isAndroidHost ? 'Boss 战 4 人伤害与 DPS 排行' : '当局干员/装备牌池余量与抽卡概率，以及 Boss 伤害曲线'}。顶部标签可随时自由切换。
                  </p>
                  <div className="ms-standby-shortcuts">
                    {productMode === 'full' && (
                      <button type="button" className="ms-quick-btn" onClick={() => selectTab('lineup')}>
                        <BookOpen size={13} />先看当前阵容路线
                      </button>
                    )}
                    <button type="button" className="ms-quick-btn" onClick={() => selectTab('deck')}>
                      <Layers size={13} />查看当局牌库
                    </button>
                  </div>
                </section>
              ) : topOps.length > 0 ? (
                <section className="ms-card">
                  <header className="ms-card-head">
                    <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>实时伤害排行</span>
                    <button type="button" className="ms-link-btn" onClick={() => selectTab('combat')}>
                      完整曲线 →
                    </button>
                  </header>
                  {bossPool && bossPool.maxHp > 0 && (
                    <div className="ms-boss-mini-hp">
                      <div>
                        <span><Flame size={11} />{bossPool.name}</span>
                        <b>{formatTelemetryTotal(bossPool.hp)} / {formatTelemetryTotal(bossPool.maxHp)}</b>
                      </div>
                      <span className="ms-hp-bar">
                        <i style={{ width: `${Math.min(100, (bossPool.hp / bossPool.maxHp) * 100)}%` }} />
                      </span>
                    </div>
                  )}
                  <div className="ms-op-bars">
                    {topOps.map((op, idx) => (
                      <div key={`${op.seat ?? 0}:${op.charId}`} className="ms-op-row">
                        <small>#{idx + 1}</small>
                        <CompactOperatorBadge name={op.name} size={20} />
                        <strong>{op.name}</strong>
                        <span className="ms-bar-track">
                          <i
                            style={{
                              width: `${Math.max(5, (op.totalDamage / maxOpDmg) * 100)}%`,
                              background: idx === 0 ? chart.ochre : opBarSecondary,
                            }}
                          />
                        </span>
                        <b>{formatTelemetryTotal(op.totalDamage)}</b>
                        <em>{op.activeDps != null ? formatTelemetryRate(op.activeDps) : ''}</em>
                      </div>
                    ))}
                  </div>
                </section>
              ) : mobileBoss && mobileBossPlayers.length > 0 ? (
                <MobileBossPlayersCard
                  boss={mobileBoss}
                  headerAction={
                    <button type="button" className="ms-link-btn" onClick={() => selectTab('combat')}>
                      完整明细 →
                    </button>
                  }
                />
              ) : (
                <section className="ms-card">
                  <header className="ms-card-head">
                    <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>R{liveRound} 本波出怪预告</span>
                    <button type="button" className="ms-link-btn" onClick={() => selectTab('rounds')}>
                      战报明细 →
                    </button>
                  </header>
                  {upcomingSpawns.length > 0 ? (
                    <div className="ms-spawn-chips">
                      {upcomingSpawns.map((sp, i) => (
                        <span key={`${sp.id}-${i}`}>
                          {sp.name}<b>×{sp.count ?? '?'}</b>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="ms-muted">
                      {productMode === 'full'
                        ? '本波出怪预告暂未到达，可切换至「当局牌库」查抽卡概率或「阵容攻略」核对站位。'
                        : '本波出怪预告暂未到达，可切换至「当局牌库」查抽卡概率或「战报兜底」核对逐波明细。'}
                    </p>
                  )}
                </section>
              )}
            </div>

            {/* Right Column: Live 4-Seat Status / Self Board + Quick Deck Pool Summary */}
            <div className="ms-col">
              {report ? (
                <>
                  <section className="ms-card">
                    <header className="ms-card-head">
                      <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>{solo ? '单兵实时态势' : '四席实时态势'}</span>
                      <span className="ms-head-right">
                        {prepReady && (
                          <span
                            className="ms-prep-progress"
                            data-testid="ms-prep-summary"
                            data-solo={prepReady.soloBottleneckSeat !== null ? 'true' : undefined}
                          >
                            准备进度 {prepReady.readyCount}/{prepReady.aliveCount}
                            {prepReady.soloBottleneckSeat !== null ? ` · ${prepReady.soloBottleneckSeat}号未准备` : ''}
                          </span>
                        )}
                        <small>{report.rounds.length} 回合已录</small>
                      </span>
                    </header>
                    {poolAlerts.length > 0 && (
                      <div
                        className={`ms-pool-alert-strip is-${poolAlerts[0].severity}`}
                        data-severity={poolAlerts[0].severity}
                        data-testid="ms-pool-alert-strip"
                        role="status"
                      >
                        {poolAlerts.slice(0, 2).map((alert) => (
                          <div key={`ms-pa-${alert.charId}-${alert.tier}`} className={`ms-pool-alert-row is-${alert.severity}`}>
                            <span className="ms-pool-alert-tag">{alert.severity === 'empty' ? '库空' : '告急'}</span>
                            <span className="ms-pool-alert-text">{alert.detailLabel}</span>
                          </div>
                        ))}
                        {poolAlerts.length > 2 && (
                          <small className="ms-pool-alert-more">另有 {poolAlerts.length - 2} 项牌池告警</small>
                        )}
                      </div>
                    )}
                    <div className="ms-seat-list">
                      {seatSummaries.map(({ seat, elim, hp, lineup, leaks, assists }) => {
                        const isSelf = seat === report.self;
                        const eliminated = elim !== undefined;
                        const seatPrep = !eliminated ? (prepReady?.bySeat[seat] ?? null) : null;
                        const deployed = lineup?.deployed ?? [];
                        const isExpanded = Boolean(expandedSeats[seat]);
                        const hasOverflow = deployed.length > SEAT_UNIT_COLLAPSE_LIMIT;
                        const visibleUnits = hasOverflow && !isExpanded
                          ? deployed.slice(0, SEAT_UNIT_COLLAPSE_LIMIT)
                          : deployed;
                        const overflowUnits = hasOverflow ? deployed.slice(SEAT_UNIT_COLLAPSE_LIMIT) : [];
                        const overflowNames = overflowUnits
                          .map(u => `${u.name}${u.isGolden ? '★' : ''}`)
                          .join('、');
                        return (
                          <div
                            key={seat}
                            className="ms-seat-item"
                            data-self={isSelf}
                            data-elim={eliminated}
                            data-prep-solo={seatPrep?.isSoloBottleneck ? 'true' : undefined}
                          >
                            <div className="ms-seat-top">
                              <span className="ms-seat-name" title={seatDisplayText(seat, report)}>
                                <span className="ms-seat-name-text">{seatDisplayText(seat, report)}</span>
                                {isSelf && <em>我</em>}
                              </span>
                              <div className="ms-seat-nums">
                                {seatPrep && (
                                  <small
                                    className={`ms-prep-badge is-${seatPrep.state}`}
                                    data-testid={`ms-prep-badge-${seat}`}
                                    data-prep-state={seatPrep.state}
                                  >
                                    {seatPrep.label}
                                  </small>
                                )}
                                {lineup?.shopLevel && <small className="is-tier">{lineup.shopLevel}本</small>}
                                {eliminated ? (
                                  <small className="is-dead"><Skull size={10} />R{elim}阵亡</small>
                                ) : hp !== undefined ? (
                                  <small className="is-hp"><Heart size={10} />{hp}</small>
                                ) : null}
                                <small className={leaks > 0 ? 'is-loss' : 'is-clean'}>漏 {leaks}</small>
                                {!solo && <small className="is-help">兜 +{assists}</small>}
                              </div>
                            </div>
                            {deployed.length > 0 && (
                              <div className="ms-seat-units">
                                {visibleUnits.map(u => (
                                  <span key={u.instId} className={u.isGolden ? 'is-gold' : ''}>
                                    <CompactOperatorBadge name={u.name} size={16} />
                                    {u.name}{u.isGolden ? '★' : ''}
                                  </span>
                                ))}
                                {hasOverflow && (
                                  <button
                                    type="button"
                                    className={`ms-seat-units-more${isExpanded ? ' is-expanded' : ''}`}
                                    aria-expanded={isExpanded}
                                    title={isExpanded ? '收起至前 8 名在场干员' : `其余 ${overflowUnits.length} 名在场干员：${overflowNames}（点击展开全部）`}
                                    aria-label={isExpanded ? '收起在场干员' : `展开查看其余 ${overflowUnits.length} 名在场干员：${overflowNames}`}
                                    onClick={() => setExpandedSeats(prev => ({ ...prev, [seat]: !prev[seat] }))}
                                  >
                                    {isExpanded ? '收起' : `+${overflowUnits.length}`}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {report.deckPool && (
                    <section className="ms-card ms-pool-glance">
                      <header className="ms-card-head">
                        <span className="ms-card-title-nowrap"><b className="d-prts-slash">//</b>当局牌池速览</span>
                        <button type="button" className="ms-link-btn" onClick={() => selectTab('deck')}>
                          概率计算器 →
                        </button>
                      </header>
                      <div className="ms-tier-mini-grid">
                        {report.deckPool.tierSummary.map(ts => {
                          const unlocked = ts.tier <= (selfLineup?.shopLevel ?? 1);
                          return (
                            <div key={ts.tier} data-locked={!unlocked}>
                              <small>{TIER_ROMAN[ts.tier]}本</small>
                              <b>{ts.capacityUnverified ? `已抽 ${ts.takenCopies}` : <>{ts.remainingCopies}<em>/{ts.totalCopies}</em></>}</b>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              ) : productMode === 'full' ? (
                <section className="ms-card">
                  <header className="ms-card-head">
                    <span><b className="d-prts-slash">//</b>当前核心阵容预览 · {activeComp.title}</span>
                    <span className="ms-head-right">
                      {!hostCompLocked && (
                        <span className="ms-fallback-tag">默认首推（主机未锁阵）</span>
                      )}
                      <small>{activeComp.strategist}</small>
                    </span>
                  </header>
                  <div className="ms-core-ops">
                    {(activePhase?.fieldOperators ?? []).map((op, idx) => {
                      const normOp = normalizeBanOperatorName(op.name);
                      const isBannedOp = bannedOpNormSet.has(normOp);
                      const isUnownedOp = !isBannedOp && unownedOpNormSet.has(normOp);
                      const displayTier = resolveOperatorAvatars(op.name)[0]?.canonicalTier || op.tier;
                      return (
                        <div key={`${op.name}-${idx}`} className={`ms-core-op-chip${isBannedOp ? ' is-banned' : isUnownedOp ? ' is-unowned' : ''}`}>
                          <CompactOperatorBadge name={op.name} size={22} />
                          <div>
                            <strong>{op.name}{isBannedOp ? ' · 禁' : isUnownedOp ? ' · 未拥有' : ''}</strong>
                            <small>{displayTier}阶 · {op.role}</small>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="ms-muted" style={{ marginTop: '6px' }}>{activeComp.coreHighlight}</p>
                </section>
              ) : (
                <section className="ms-card" aria-label="实时战报监测模块">
                  <header className="ms-card-head">
                    <span><b className="d-prts-slash">//</b>实时战报监测待命</span>
                    <small>纯净战报模式</small>
                  </header>
                  <p className="ms-muted">
                    进入对局后将自动展开四席实时血量、本数、漏怪与协防兜底记录、当局共享牌池概率及首领伤害剖析。
                  </p>
                  <div className="ms-standby-shortcuts">
                    <button type="button" className="ms-quick-btn" onClick={() => selectTab('rounds')}>
                      <Activity size={13} />战报兜底矩阵
                    </button>
                    <button type="button" className="ms-quick-btn" onClick={() => selectTab('combat')}>
                      <Swords size={13} />伤害与首领剖析
                    </button>
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>

        {productMode === 'full' && (
        <div className="ms-tab-pane" hidden={tab !== 'lineup'}>
          <div className="ms-lineup-grid">
            {/* Left: Live PC Board, Bench, Equips & Shop Shelf */}
            <section className="ms-card">
              <header className="ms-card-head">
                <span><b className="d-prts-slash">//</b>{isAndroidHost ? '安卓实时场内态势与激活盟约' : 'PC 实时场内阵容与商店货架'}</span>
                <small>{report ? `${Object.keys(report.lineups).length} 席快照` : '等待开局'}</small>
              </header>
              {report && Object.keys(report.lineups).length > 0 ? (
                <div className="ms-live-boards">
                  {(solo ? [1] : REPORT_SEATS).filter(s => report.lineups[s]).map(s => {
                    const info = report.lineups[s];
                    const elim = report.eliminated[s];
                    const seatBonds = visibleSeatCovenants(info, report.deckPool, 8);
                    const mobileBonds = visibleMobileBonds(mobileCapture?.seats?.find(ms => ms.seat === s)?.bonds, 8);
                    return (
                      <article key={s} className="ms-board-card" data-self={s === report.self} data-elim={elim !== undefined}>
                        <div className="ms-board-head">
                          <strong title={seatDisplayText(s, report)}>
                            <span className="ms-seat-name-text">{seatDisplayText(s, report)}</span>
                            {s === report.self && <em>我</em>}
                          </strong>
                          <div>
                            {info.shopLevel && <span className="ms-tag is-ochre">{info.shopLevel}本</span>}
                            {info.strategist && <span className="ms-tag">{info.strategist}</span>}
                            {elim !== undefined && <span className="ms-tag is-dead">R{elim}阵亡</span>}
                          </div>
                        </div>
                        {seatBonds.shown.length > 0 ? (
                          <div className="ms-board-row">
                            <small>盟约</small>
                            <div>
                              {seatBonds.shown.map(b => (
                                <span key={b.name} className="ms-tag is-ochre" title={formatCovenantChipTitle(b)}>
                                  {formatCovenantChipLabel(b, 'full')}
                                </span>
                              ))}
                              {seatBonds.hiddenCount > 0 && (
                                <span
                                  className="ms-seat-units-more"
                                  title={`其余激活盟约：${seatBonds.all.slice(8).map(b => formatCovenantChipLabel(b, 'full')).join('、')}`}
                                >
                                  +{seatBonds.hiddenCount}
                                </span>
                              )}
                            </div>
                          </div>
                        ) : info.deployed.length === 0 && mobileBonds.shown.length > 0 && (
                          <div className="ms-board-row">
                            <small>盟约</small>
                            <div>
                              {mobileBonds.shown.map(b => (
                                <span key={b.name} className="ms-tag is-ochre" title={formatMobileBondTitle(b)}>
                                  {formatMobileBondLabel(b)}
                                </span>
                              ))}
                              {mobileBonds.hiddenCount > 0 && (
                                <span
                                  className="ms-seat-units-more"
                                  title={`其余激活盟约：${mobileBonds.all.slice(8).map(formatMobileBondLabel).join('、')}`}
                                >
                                  +{mobileBonds.hiddenCount}
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                        {info.deployed.length > 0 && (
                          <div className="ms-board-row">
                            <small>在场</small>
                            <div>
                              {info.deployed.map(u => {
                                const sk = u.skillIndex && u.skillIndex >= 1 && u.skillIndex <= 3 ? `S${u.skillIndex}` : '';
                                const mod = formatModuleBadgeLabel(resolveUniequipModule(u.uniequipId));
                                const meta = [sk, mod].filter(Boolean).join('·');
                                return (
                                  <span key={u.instId} className={`ms-unit-pill${u.isGolden ? ' is-gold' : ''}`}>
                                    <CompactOperatorBadge name={u.name} size={18} />
                                    {u.name}{u.isGolden ? '★' : ''}
                                    {meta && <small style={{ opacity: 0.78, marginLeft: 3 }}>{meta}</small>}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {info.bench.length > 0 && (
                          <div className="ms-board-row">
                            <small>整备</small>
                            <div>
                              {info.bench.map(u => (
                                <span key={u.instId} className="ms-unit-pill is-bench">
                                  <CompactOperatorBadge name={u.name} size={16} />
                                  {u.name}{u.isGolden ? '★' : ''}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {info.equips.length > 0 && (
                          <div className="ms-board-row">
                            <small>装备</small>
                            <div>
                              {info.equips.map(eq => (
                                <span key={eq.instId} className={`ms-equip-pill${eq.isGolden ? ' is-gold' : ''}`}>
                                  <EquipIcon trapId={eq.trapId} name={eq.name} size={15} />
                                  <span>{eq.name}{eq.isGolden ? '★' : ''}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {s === report.self && info.shopGoods.length > 0 && (
                          <div className="ms-board-row">
                            <small>货架</small>
                            <div>
                              {info.shopGoods.map(g => (
                                <span key={`${g.slot}-${g.name}`} className="ms-shop-pill">
                                  {g.kind === 'operator'
                                    ? <CompactOperatorBadge name={g.name} size={15} />
                                    : <EquipIcon trapId={g.trapId} name={g.name} size={15} />}
                                  <span>{g.name}</span>
                                  <em>{g.price}金</em>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ms-empty-box">
                  <Users size={16} />
                  <span>进入卫戍协议对局后，此处实时同步你与队友的在场棋子、整备席、装备与当前商店货架。</span>
                </div>
              )}
            </section>

            {/* Right: Active Guide Plan & R1-R15 Round Pace Browser */}
            <section className="ms-card">
              <header className="ms-card-head">
                <span><b className="d-prts-slash">//</b>{activeComp.title} · 阶段指引</span>
                <span className="ms-head-right">
                  {!hostCompLocked && <span className="ms-fallback-tag">默认首推（主机未锁阵）</span>}
                  <small>{activeComp.strategist}</small>
                </span>
              </header>
              {compEvaluation.blockedReasons.length > 0 && (
                <div className="ms-ban-warn" role="alert">
                  <div className="ms-ban-warn-head">
                    <ShieldAlert size={13} />
                    <strong>{summarizeBlockedReasons(compEvaluation.blockedReasons, compEvaluation.statusLabel)}</strong>
                  </div>
                  {compEvaluation.pivotAdvice && <p>{compEvaluation.pivotAdvice}</p>}
                </div>
              )}
              <div className="ms-round-strip" role="group" aria-label="快速浏览回合攻略">
                {Array.from({ length: 15 }, (_, i) => i + 1).map(n => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={guideRound === n}
                    data-live={n === liveRound}
                    onClick={() => setGuideRoundOverride(n === liveRound ? null : n)}
                  >
                    R{n}
                  </button>
                ))}
              </div>
              <div className="ms-guide-box">
                <div className="ms-guide-phase">
                  <b>R{guideRound} · 推荐 {pace.recommendedTier} 本</b>
                  <span className="ms-guide-phase-right">
                    {guideRoundOverride !== null && (
                      <button
                        type="button"
                        className="ms-link-btn"
                        onClick={() => setGuideRoundOverride(null)}
                      >
                        回实时 R{liveRound}
                      </button>
                    )}
                    <small>{pace.activePhaseName}</small>
                  </span>
                </div>
                <p><DerivedText text={pace.currentAction || activeComp.strategistTip} /></p>
              </div>
              <div className="ms-core-ops">
                {(activePhase?.fieldOperators ?? []).map((op, i) => {
                  const normOp = normalizeBanOperatorName(op.name);
                  const isBannedOp = bannedOpNormSet.has(normOp);
                  const isUnownedOp = !isBannedOp && unownedOpNormSet.has(normOp);
                  const displayTier = resolveOperatorAvatars(op.name)[0]?.canonicalTier || op.tier;
                  return (
                    <div key={`${op.name}-${i}`} className={`ms-core-op-chip${isBannedOp ? ' is-banned' : isUnownedOp ? ' is-unowned' : ''}`}>
                      <CompactOperatorBadge name={op.name} size={22} />
                      <div>
                        <strong>{op.name}{isBannedOp ? ' · 禁' : isUnownedOp ? ' · 未拥有' : ''}</strong>
                        <small>{displayTier}阶 · {op.role}</small>
                      </div>
                    </div>
                  );
                })}
              </div>
              {activeComp.equipmentTips.length > 0 && (
                <div className="ms-board-row" style={{ marginTop: '6px' }}>
                  <small>装备</small>
                  <div style={{ display: 'grid', gap: '3px', width: '100%' }}>
                    {activeComp.equipmentTips.slice(0, 4).map(tip => (
                      <span key={tip} className="ms-muted" style={{ fontSize: '11px', lineHeight: 1.4 }}>
                        · {tip}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
        )}

        <div className="ms-tab-pane" hidden={tab !== 'deck'}>
          <div className="d-report-shell ms-embed-shell">
            <BattleReportDeckPool
              report={report ?? undefined}
              suggestedOperatorNames={suggestedOperatorNames}
              suggestedEquipNames={suggestedEquipNames}
              compTitle={hasSyncedComp ? (guide?.compTitle || activeComp.title) : ''}
            />
          </div>
        </div>

        <div className="ms-tab-pane" hidden={tab !== 'rounds'}>
          <div className="d-report-shell ms-embed-shell">
            <RoundMatrix
              report={report ?? undefined}
              seat={selfSeat}
              live={!reportEnded && lan.status === 'connected'}
              onPreview={() => selectTab('overview')}
            />
          </div>
        </div>

        <div className="ms-tab-pane" hidden={tab !== 'combat'}>
          <div className="d-report-shell ms-embed-shell">
            <div className="ms-sub-switch">
              <button
                type="button"
                aria-pressed={combatSub === 'telemetry'}
                onClick={() => setCombatSub('telemetry')}
              >
                <Cpu size={13} />干员伤害与秒伤曲线
              </button>
              <button
                type="button"
                aria-pressed={combatSub === 'boss'}
                onClick={() => setCombatSub('boss')}
              >
                <Swords size={13} />Boss 伤害剖析
              </button>
            </div>
            {combatSub === 'telemetry' ? (
              topOps.length === 0 && mobileBoss && mobileBossPlayers.length > 0 ? (
                <MobileBossPlayersCard boss={mobileBoss} />
              ) : (
                <BattleReportTelemetry report={report ?? undefined} />
              )
            ) : !report?.rounds.some(r => Object.keys(r.bossDamage).length || r.bossOfficial.length) && mobileBoss && mobileBossPlayers.length > 0 ? (
              <MobileBossPlayersCard boss={mobileBoss} showHpBar={false} />
            ) : (
              <BossDamage
                report={report ?? undefined}
                seat={selfSeat}
                number={bossRound}
                onRound={setBossRoundPick}
                onPreview={() => selectTab('overview')}
                reference={report && (
                  <LeaderInlineBar report={report} round={bossRound} />
                )}
              />
            )}
          </div>
        </div>
      </main>

      {banOpsSheetOpen && bannedOperators.length > 0 && (
        <div
          className="ms-ban-ops-backdrop"
          role="presentation"
          onClick={() => setBanOpsSheetOpen(false)}
        >
          <section
            className="ms-ban-ops-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="本局禁用干员名单"
            onClick={e => e.stopPropagation()}
          >
            <header className="ms-ban-ops-head">
              <strong>
                <Ban size={13} />
                <span>本局禁用干员 · {bannedOperators.length} 人</span>
              </strong>
              <button
                type="button"
                className="ms-ban-ops-close"
                aria-label="关闭禁用干员名单"
                onClick={() => setBanOpsSheetOpen(false)}
              >
                <X size={14} />
              </button>
            </header>
            <div className="ms-ban-ops-body">
              {classifiedBannedOps.independent.length > 0 && (
                <div className="ms-ban-ops-section">
                  <small>独立 / 附加禁选 ({classifiedBannedOps.independent.length})</small>
                  <div className="ms-ban-ops-chips">
                    {classifiedBannedOps.independent.map(name => (
                      <span key={name} className="ms-ban-op-pill is-independent">
                        <CompactOperatorBadge name={name} size={18} />
                        <span>{name}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {classifiedBannedOps.implied.length > 0 && (
                <div className="ms-ban-ops-section">
                  <small>核心盟约连带禁用 ({classifiedBannedOps.implied.length})</small>
                  <div className="ms-ban-ops-groups">
                    {Object.entries(classifiedBannedOps.impliedByCovenant).map(([cov, names]) => (
                      <div key={cov} className="ms-ban-ops-group">
                        <em>{cov} ({names.length})</em>
                        <div className="ms-ban-ops-chips">
                          {names.map(name => (
                            <span key={name} className="ms-ban-op-pill">
                              <CompactOperatorBadge name={name} size={16} />
                              <span>{name}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {(isReconnecting || saveNotice) && (
        <div className="ms-toast" role="status">
          {isReconnecting ? (
            <>
              <ShieldAlert size={13} />
              <span>{lan.error || '正在重连主端…'}</span>
              <Wifi size={12} />
            </>
          ) : (
            <span>{saveNotice}</span>
          )}
        </div>
      )}
    </div>
  );
}
