// 青逝痕 Tenkinoko 制作
import { OverlayDiagnosticButton } from '../shared/OverlayDiagnosticButton';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Crosshair, Lock, PanelRightOpen, RotateCcw, Skull, Unlock, X, Zap } from 'lucide-react';
import { DerivedText } from '../components/DerivedText';
import { CovenantEmblemSvg, TransferEquipmentSvg } from '../components/StrongholdSvgIcons';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import { PACT_ALL_OPERATORS, PACT_WEAPONS, ROMAN_TIER } from '../data/pactEncyclopedia';
import { strategiesFor } from '../data/operatorReferenceMeta';
import { META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { getPrimaryOperatorAvatar, resolveOperatorAvatars } from '../data/prtsAvatars';
import { CURRENT_SEQUENCE_ID, resolveCompSequence } from '../data/seasonMeta';
import { getActiveSeasonCatalog, subscribeSeasonCatalog } from '../data/seasonCatalog';
import { buildPlazaGuidesAndMaps, EMPTY_PLAZA_CACHE, loadCachedPlazaState, type PlazaCacheState } from '../shared/plazaSyncStore';
import { evaluateCompUnderBans, getRecommendedPaceForRound } from '../utils/tacticalLogic';
import {
  REPORT_SEATS,
  defaultBossRound,
  hasBossDamage,
  readBattleReport,
  reportBossRounds,
  reportLeader,
} from './battleReportData';
import { metricText } from './battleRoundOutcome';
import { buildDeckMatchKey, readPersistedWishlist, WISHLIST_STORAGE_PREFIX } from './BattleReportDeckPool';
import { seatDisplayText } from './BattleReportPanels';
import { EnemyAvatar } from './BattleReportSpawns';
import { CompactOperatorBadge } from './BattleReportTelemetry';
import { buildStaticCompGuideTacticalBrief } from './compGuideTacticalBrief';
import { EquipIcon } from './EquipIcon';
import { workshopLineupToMetaCompGuide, type WorkshopLineup } from './lineupWorkshopModel';
import { loadSavedWorkshopLineups } from './lineupWorkshopStorage';
import { formatTelemetryRate, formatTelemetryTotal, isNonOperatorEnvRow, isSoloMode, type DeckPoolOperator } from './combatTelemetry';
import { computeFlooredBossHpPct } from './bossAttribution';
import { maxRoundForMode } from './battleBanSync';
import { formatCovenantChipLabel, formatCovenantChipTitle, formatCovenantsTooltip, normalizeOperatorName } from './covenantBonds';
import { computeDeckPoolAlerts } from './deckPoolAlerts';
import { computeOperatorOdds } from './deckPoolMath';
import {
  HUD_BOSS_BELOW_THRESHOLD_TEXT,
  HUD_COLLAPSED_WINDOW_HEIGHT,
  HUD_PREP_REMINDERS_STORAGE_KEY,
  HUD_SCALE_SPECS,
  HUD_V2_GUIDE_FONT_DEFAULT_PX,
  HUD_V2_GUIDE_FONT_MAX_PX,
  HUD_V2_GUIDE_FONT_MIN_PX,
  HUD_V2_GUIDE_FONT_STEP_PX,
  HUD_V2_GUIDE_FONT_STORAGE_KEY,
  HUD_V2_GUIDE_HOLD_DELAY_MS,
  HUD_V2_GUIDE_HOLD_INTERVAL_MS,
  buildHudBossTeamData,
  buildHudCompanionOverlayData,
  buildHudLeakData,
  buildSeatTelemetryMetrics,
  buildHudMiniSummary,
  buildHudWavePlan,
  computeHudV2BossStageKey,
  computePrepReadyState,
  computePrepReminders,
  computeR1LoadoutMismatches,
  formatHudCnNumber,
  isBossSeatBelowThreshold,
  isHudPointInsideRect,
  mergeProtocolBossOperatorRows,
  readHudPrepRemindersEnabled,
  readHudV2GuideFontPx,
  resolveCovenantBondSlug,
  resolveHudChosenWaveRound,
  resolveHudLegacySyncLockTransition,
  resolveHudV2BossStageTransition,
  shouldAutoSwitchDpsOnHudV2Expand,
  stepHudV2GuideFontPx,
  tokenizeHudTacticalText,
  writeHudPrepRemindersEnabled,
  writeHudV2GuideFontPx,
  type HudDockPosition,
  type HudLeftCompanionMode,
} from './hudTelemetryViewModel';
import {
  PRTS_FONT_NUM,
  buildSmoothSplinePath,
  contrastInkForHex,
  formatAxisNumber,
  getThemeChartPalette,
  niceTicks,
  resolveSeatChartColor,
} from './prtsChartKit';
import {
  emulatorShortLabel,
  isEmulatorClientSource,
  writeHudAutoPassthrough,
  type HudOverlayState,
  type HudScale,
} from './battleReports';
import { readDesktopTheme, subscribeDesktopTheme, type DesktopThemeId } from './desktopTheme';
import {
  COMPANION_CALIBRATION_PRESETS,
  clampCompanionOffset,
  clampCompanionScalePercent,
  clampShopOffset,
  clampShopScalePercent,
} from './shopOverlayGeometry';
import {
  cleanEquipName,
  collectBoardTrackableOperators,
  cycleShopTargetMode,
  deriveCompShopTargets,
  isOperatorBlockedByBans,
  mergeShopTargets,
  readActiveCovenantExcludedIds,
  normalizeShopOverlayPrefs,
  readLocalShopOverlayPrefs,
  readShopTargetUserState,
  removeOrMuteShopTarget,
  resetShopTargetOverrides,
  resolveOperatorCovenantCoverage,
  SHOP_OVERLAY_PREFS_STORAGE_KEY,
  SHOP_TARGETS_CHANGE_EVENT,
  SHOP_TARGETS_STORAGE_KEY,
  toggleShopTargetCovenantExclusion,
  toggleShopTargetEntry,
  trackBoardNonGoldenOperators,
  writeLocalShopOverlayPrefs,
  subscribeGameOverlayState,
  type GameOverlayBridgeState,
  type ShopOverlayPrefs,
  type ShopTargetEntry,
  type ShopTargetTier,
} from './shopTargetStore';
import { FrameStatus, FrameTools, ShopPositionLock, useFrameEditing } from './ShopPositionLock';
import { CalibrationGuide, hasDesktopAdjustment } from '../shared/CalibrationGuide';
import './desktop.css';
import './battleReports.css';
import './closureTheme.css';
import './terminalThemes.css';

export type HudNormalPage = 'intel' | 'peers' | 'leak' | 'dps';
export type HudRibbonTab = 'round' | 'global' | 'equip' | 'waves' | 'telem' | 'targets' | 'intel' | 'stacks';
type HudTab = 'intel' | 'leak' | 'dps';
type HudDpsSub = 'team' | 'ops';

export const HUD_V2_TABS_LITE: ReadonlyArray<readonly [HudRibbonTab, string]> = [
  ['intel', '牌池·出怪'],
  ['telem', '漏兜·DPS'],
  ['targets', '描框预选'],
  ['stacks', '叠层曲线'],
];

export const HUD_V2_TABS_FULL: ReadonlyArray<readonly [HudRibbonTab, string]> = [
  ['round', '本回合跟打'],
  ['global', '全局跟打'],
  ['equip', '出装'],
  ['waves', '出怪预告'],
  ['telem', '漏兜·DPS'],
  ['targets', '描框预选'],
  ['stacks', '叠层曲线'],
];

export const HUD_V2_SESSION_STORAGE_KEY = 'prts:hud-v2-session-state:v1';

interface HudV2SessionSnapshot {
  matchKey?: string;
  ribbonTab?: HudRibbonTab;
  ribbonExpanded?: boolean;
  telemSubView?: 'auto' | 'leak' | 'dps';
  targetCatalogKind?: 'operator' | 'equip';
  targetTierFilter?: number;
  selectedStackBondId?: string;
  globalPhaseOverride?: number | null;
  showAllWaves?: boolean;
  leakCumulative?: boolean;
  leakSelectedRound?: number;
  r1GuardDismissedKey?: string | null;
}

const VALID_HUD_V2_TABS = new Set<HudRibbonTab>(['round', 'global', 'equip', 'waves', 'telem', 'targets', 'intel', 'stacks']);

function readSavedHudV2Session(isLiteBrand: boolean): HudV2SessionSnapshot | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(HUD_V2_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    const allowedTabs = isLiteBrand ? new Set<HudRibbonTab>(['intel', 'telem', 'targets', 'stacks']) : VALID_HUD_V2_TABS;
    const rawTab = typeof obj.ribbonTab === 'string' ? (obj.ribbonTab as HudRibbonTab) : undefined;
    const ribbonTab = rawTab && allowedTabs.has(rawTab) ? rawTab : undefined;
    const telemSubView = obj.telemSubView === 'auto' || obj.telemSubView === 'leak' || obj.telemSubView === 'dps'
      ? obj.telemSubView
      : undefined;
    return {
      matchKey: typeof obj.matchKey === 'string' ? obj.matchKey : undefined,
      ribbonTab,
      ribbonExpanded: typeof obj.ribbonExpanded === 'boolean' ? obj.ribbonExpanded : undefined,
      telemSubView,
      targetCatalogKind: obj.targetCatalogKind === 'equip' ? 'equip' : obj.targetCatalogKind === 'operator' ? 'operator' : undefined,
      targetTierFilter: typeof obj.targetTierFilter === 'number' && Number.isFinite(obj.targetTierFilter)
        ? Math.max(0, Math.min(6, Math.trunc(obj.targetTierFilter)))
        : undefined,
      selectedStackBondId: typeof obj.selectedStackBondId === 'string' ? obj.selectedStackBondId.slice(0, 80) : undefined,
      globalPhaseOverride: typeof obj.globalPhaseOverride === 'number' && Number.isFinite(obj.globalPhaseOverride)
        ? Math.max(0, Math.trunc(obj.globalPhaseOverride))
        : obj.globalPhaseOverride === null ? null : undefined,
      showAllWaves: typeof obj.showAllWaves === 'boolean' ? obj.showAllWaves : undefined,
      leakCumulative: typeof obj.leakCumulative === 'boolean' ? obj.leakCumulative : undefined,
      leakSelectedRound: typeof obj.leakSelectedRound === 'number' && Number.isFinite(obj.leakSelectedRound)
        ? Math.max(1, Math.min(15, Math.trunc(obj.leakSelectedRound)))
        : undefined,
      r1GuardDismissedKey: typeof obj.r1GuardDismissedKey === 'string'
        ? obj.r1GuardDismissedKey
        : obj.r1GuardDismissedKey === null ? null : undefined,
    };
  } catch {
    return null;
  }
}

function writeSavedHudV2Session(snapshot: HudV2SessionSnapshot): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(HUD_V2_SESSION_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage errors
  }
}

export function resolveHudV2EffectiveTab(
  ribbonTab: HudRibbonTab,
  isTelemetryProduct: boolean,
): HudRibbonTab {
  if (isTelemetryProduct) {
    return ribbonTab === 'telem' || ribbonTab === 'targets' || ribbonTab === 'stacks' ? ribbonTab : 'intel';
  }
  return ribbonTab === 'intel' ? 'round' : ribbonTab;
}

const HUD_PAGE_STORAGE_KEY = 'prts:hud-normal-page:v2';
const HUD_COLLAPSED_STORAGE_KEY = 'prts:hud-collapsed:v1';

const HUD_V2_DOCK_CYCLE: readonly HudDockPosition[] = ['center', 'right', 'left'];
const HUD_V2_DOCK_LABELS: Record<HudDockPosition, string> = {
  center: '顶中',
  right: '顶右',
  left: '顶左',
};
const ROMAN_TIER_TO_NUM: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
const HUD_TARGET_MODE_LABELS: Readonly<Record<ShopTargetTier, string>> = {
  key: '★关键',
  track: '追踪',
  hold: '卡普',
};
const HUD_NON_SHOP_FUSION_EQUIP_IDS = new Set<string>([
  'trap_1148_acarm148',
  'trap_1151_acarm151',
  'trap_1154_acarm154',
  'trap_1145_acarm145',
  'trap_1156_acarm156',
]);

const HUD_WEAPON_TIER_BY_TRAP_ID = new Map<string, number>();
const HUD_WEAPON_TIER_BY_NAME = new Map<string, number>();
for (const weapon of PACT_WEAPONS) {
  if (weapon.trapId && !HUD_WEAPON_TIER_BY_TRAP_ID.has(weapon.trapId)) {
    HUD_WEAPON_TIER_BY_TRAP_ID.set(weapon.trapId, weapon.tier);
  }
  const clean = cleanEquipName(weapon.name);
  if (clean && !HUD_WEAPON_TIER_BY_NAME.has(clean)) {
    HUD_WEAPON_TIER_BY_NAME.set(clean, weapon.tier);
  }
}

interface HudTargetCatalogOp {
  id: string;
  charId: string;
  name: string;
  tier: number;
  tierRoman: string;
  bonds: readonly string[];
}

interface HudTargetCatalogEquip {
  id: string;
  trapId: string;
  name: string;
  tier: number;
  tierRoman: string;
  giveBond: string;
}

const HUD_CATALOG_OPS: readonly HudTargetCatalogOp[] = (() => {
  const seen = new Set<string>();
  const out: HudTargetCatalogOp[] = [];
  for (const op of PACT_ALL_OPERATORS) {
    if (op.isHidden || !op.charId || seen.has(op.charId)) continue;
    seen.add(op.charId);
    out.push({
      id: op.charId,
      charId: op.charId,
      name: op.name,
      tier: op.tier,
      tierRoman: ROMAN_TIER[op.tier] ?? String(op.tier),
      bonds: op.bonds,
    });
  }
  return out.sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name, 'zh-Hans-CN'));
})();

const HUD_CATALOG_EQUIPS: readonly HudTargetCatalogEquip[] = (() => {
  const byClean = new Map<string, HudTargetCatalogEquip>();
  for (const w of PACT_WEAPONS) {
    if (w.hideInShop || !w.trapId || HUD_NON_SHOP_FUSION_EQUIP_IDS.has(w.trapId)) continue;
    const clean = w.name.replace(/★$/, '').trim();
    if (!clean) continue;
    const prev = byClean.get(clean);
    if (prev && w.name.endsWith('★')) continue;
    byClean.set(clean, {
      id: w.trapId,
      trapId: w.trapId,
      name: clean,
      tier: w.tier,
      tierRoman: ROMAN_TIER[w.tier] ?? String(w.tier),
      giveBond: w.giveBond || '',
    });
  }
  return [...byClean.values()].sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name, 'zh-Hans-CN'));
})();

function resolveHudEquipTier(opts: { trapId?: string; name?: string; tierNum?: number; tierRoman?: string }): { num: number; roman: string } {
  if (typeof opts.tierNum === 'number' && Number.isFinite(opts.tierNum) && opts.tierNum >= 1 && opts.tierNum <= 6) {
    const n = Math.trunc(opts.tierNum);
    return { num: n, roman: ROMAN_TIER[n] ?? String(n) };
  }
  const romanRaw = String(opts.tierRoman || '').trim().toUpperCase();
  if (romanRaw in ROMAN_TIER_TO_NUM) {
    const n = ROMAN_TIER_TO_NUM[romanRaw];
    return { num: n, roman: ROMAN_TIER[n] ?? romanRaw };
  }
  const digitMatch = romanRaw.match(/[1-6]/);
  if (digitMatch) {
    const n = Number(digitMatch[0]);
    return { num: n, roman: ROMAN_TIER[n] ?? String(n) };
  }
  if (opts.trapId && HUD_WEAPON_TIER_BY_TRAP_ID.has(opts.trapId)) {
    const n = HUD_WEAPON_TIER_BY_TRAP_ID.get(opts.trapId)!;
    return { num: n, roman: ROMAN_TIER[n] ?? String(n) };
  }
  const clean = opts.name ? cleanEquipName(opts.name) : '';
  if (clean && HUD_WEAPON_TIER_BY_NAME.has(clean)) {
    const n = HUD_WEAPON_TIER_BY_NAME.get(clean)!;
    return { num: n, roman: ROMAN_TIER[n] ?? String(n) };
  }
  return { num: 0, roman: '' };
}

function stripDerivedPrefix(raw: string): string {
  return String(raw || '').replace(/【推导】\s*/g, '').trim();
}

function readSavedHudCollapsed(): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(HUD_COLLAPSED_STORAGE_KEY) === '1';
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

function FoldTriangleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <span className={`d-hud-fold-icon${collapsed ? ' is-collapsed' : ''}`} aria-hidden="true">
      <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
        <path d="M1.6 2.75h6.8L5 7.95 1.6 2.75z" />
      </svg>
    </span>
  );
}

const HUD_SCALE_CYCLE: readonly HudScale[] = ['sm', 'md', 'lg'];
function nextHudScale(current: HudScale): HudScale {
  const idx = HUD_SCALE_CYCLE.indexOf(current);
  return HUD_SCALE_CYCLE[(idx + 1) % HUD_SCALE_CYCLE.length];
}

function normalizeHudState(
  raw: Partial<HudOverlayState> | null | undefined,
  fallbackScale?: HudScale,
): HudOverlayState {
  const rawGuide = raw?.guide && typeof raw.guide === 'object' ? raw.guide : undefined;
  return {
    ...raw,
    open: raw?.open ?? true,
    locked: Boolean(raw?.locked),
    scale: raw?.scale ?? fallbackScale ?? 'md',
    dock: raw?.dock === 'right' || raw?.dock === 'left' || raw?.dock === 'center' ? raw.dock : undefined,
    leftMode: raw?.leftMode === 'auto' || raw?.leftMode === 'bonds' || raw?.leftMode === 'leak' || raw?.leftMode === 'dps' || raw?.leftMode === 'off'
      ? raw.leftMode
      : undefined,
    leftStyle: raw?.leftStyle === 'minimal' || raw?.leftStyle === 'frosted' ? raw.leftStyle : undefined,
    alphaIndex: typeof raw?.alphaIndex === 'number' && Number.isFinite(raw.alphaIndex)
      ? Math.max(0, Math.min(2, Math.trunc(raw.alphaIndex)))
      : undefined,
    shortcut: raw?.shortcut || '',
    shortcutAvailable: raw?.shortcutAvailable ?? false,
    status: raw?.status || 'starting',
    report: raw?.report ?? null,
    guide: {
      round: typeof rawGuide?.round === 'number' && Number.isFinite(rawGuide.round) ? rawGuide.round : 1,
      compTitle: typeof rawGuide?.compTitle === 'string' ? rawGuide.compTitle : '',
      paceTip: typeof rawGuide?.paceTip === 'string' ? rawGuide.paceTip : '',
      suggestedOperators: Array.isArray(rawGuide?.suggestedOperators) ? rawGuide.suggestedOperators : [],
      selectedCompId: typeof rawGuide?.selectedCompId === 'string' ? rawGuide.selectedCompId : undefined,
      bannedCovenants: Array.isArray(rawGuide?.bannedCovenants) ? rawGuide.bannedCovenants : undefined,
      bannedOperators: Array.isArray(rawGuide?.bannedOperators) ? rawGuide.bannedOperators : undefined,
    },
  };
}

interface HudOpRow {
  key: string;
  seat?: number;
  charId?: string;
  name: string;
  owner?: string;
  isSelf?: boolean;
  damage: number;
  dps: number | null;
  share: number;
  bossHpPct?: number | null;
}

interface HudThemeTokens {
  surfaceLocked: string;
  surfaceSolid: string;
  bossLocked: string;
  bossSolid: string;
  leakAlertLocked: string;
  leakAlertSolid: string;
  headerBg: string;
  headerBorder: string;
  cardBg: string;
  cardBorder: string;
  trackBg: string;
  trackBorder: string;
  controlBg: string;
  controlBorder: string;
  capsuleBg: string;
  capsuleBorder: string;
  text: string;
  textSec: string;
  textMuted: string;
  accent: string;
  accentFg: string;
  secondary: string;
  secondaryFg: string;
  warn: string;
  warnFg: string;
  danger: string;
  safeBg: string;
}

function resolveHudThemeTokens(themeId: DesktopThemeId, isLiteBrand: boolean): HudThemeTokens {
  const chart = getThemeChartPalette(themeId);
  if (themeId === 'protocol') {
    return {
      surfaceLocked: 'rgba(9, 20, 23, 0.86)',
      surfaceSolid: 'rgba(11, 24, 27, 0.96)',
      bossLocked: 'rgba(28, 13, 17, 0.86)',
      bossSolid: 'rgba(24, 14, 18, 0.96)',
      leakAlertLocked: 'rgba(25, 19, 12, 0.86)',
      leakAlertSolid: 'rgba(22, 18, 13, 0.96)',
      headerBg: 'rgba(14, 30, 34, 0.96)',
      headerBorder: 'rgba(36, 71, 77, 0.88)',
      cardBg: '#102227',
      cardBorder: '#24474d',
      trackBg: '#081316',
      trackBorder: '#1b373e',
      controlBg: '#142a30',
      controlBorder: '#274f56',
      capsuleBg: '#091518',
      capsuleBorder: '#24474d',
      text: '#eafaf5',
      textSec: '#bde4dc',
      textMuted: '#88b3aa',
      accent: '#1de2b0',
      accentFg: '#061512',
      secondary: '#38bdf8',
      secondaryFg: '#061318',
      warn: '#fb923c',
      warnFg: '#140c06',
      danger: chart.crimson,
      safeBg: '#091214',
    };
  }
  if (themeId === 'ursus') {
    return {
      surfaceLocked: 'rgba(22, 16, 13, 0.87)',
      surfaceSolid: 'rgba(26, 19, 15, 0.96)',
      bossLocked: 'rgba(38, 15, 11, 0.88)',
      bossSolid: 'rgba(34, 14, 11, 0.96)',
      leakAlertLocked: 'rgba(36, 20, 11, 0.88)',
      leakAlertSolid: 'rgba(32, 18, 11, 0.96)',
      headerBg: 'rgba(34, 24, 19, 0.96)',
      headerBorder: 'rgba(84, 57, 46, 0.90)',
      cardBg: '#231915',
      cardBorder: '#52372c',
      trackBg: '#130e0b',
      trackBorder: '#3c2820',
      controlBg: '#2b1e19',
      controlBorder: '#5b3d31',
      capsuleBg: '#16100d',
      capsuleBorder: '#4f352a',
      text: '#fff4e8',
      textSec: '#e6d2c1',
      textMuted: '#b59a86',
      accent: '#f29b24',
      accentFg: '#180f0a',
      secondary: '#2dd4bf',
      secondaryFg: '#081a18',
      warn: '#ff9f1c',
      warnFg: '#180f0a',
      danger: chart.crimson,
      safeBg: '#130f0d',
    };
  }
  if (themeId === 'closure') {
    const accent = isLiteBrand ? '#1cf2ff' : '#ffd83d';
    return {
      surfaceLocked: 'rgba(11, 14, 42, 0.86)',
      surfaceSolid: 'rgba(14, 17, 50, 0.96)',
      bossLocked: 'rgba(36, 11, 34, 0.88)',
      bossSolid: 'rgba(30, 11, 34, 0.96)',
      leakAlertLocked: 'rgba(30, 14, 38, 0.87)',
      leakAlertSolid: 'rgba(26, 14, 38, 0.96)',
      headerBg: 'rgba(17, 22, 62, 0.96)',
      headerBorder: 'rgba(57, 75, 192, 0.90)',
      cardBg: '#14194a',
      cardBorder: '#394bc0',
      trackBg: '#090c28',
      trackBorder: '#273594',
      controlBg: '#1a205c',
      controlBorder: '#4559d6',
      capsuleBg: '#0a0d2a',
      capsuleBorder: '#394bc0',
      text: '#f2f6ff',
      textSec: '#cdd8fc',
      textMuted: '#92a5e8',
      accent,
      accentFg: '#080a20',
      secondary: '#1cf2ff',
      secondaryFg: '#080a20',
      warn: '#ff9f1c',
      warnFg: '#120c05',
      danger: chart.crimson,
      safeBg: '#080a20',
    };
  }
  const accent = '#ffe600';
  return {
    surfaceLocked: 'rgba(11, 14, 20, 0.84)',
    surfaceSolid: 'rgba(12, 16, 23, 0.96)',
    bossLocked: 'rgba(24, 10, 13, 0.84)',
    bossSolid: 'rgba(20, 10, 14, 0.96)',
    leakAlertLocked: 'rgba(24, 15, 8, 0.84)',
    leakAlertSolid: 'rgba(22, 14, 9, 0.96)',
    headerBg: 'rgba(15, 20, 29, 0.94)',
    headerBorder: 'rgba(45, 54, 68, 0.82)',
    cardBg: '#131a24',
    cardBorder: '#263142',
    trackBg: '#0b0f16',
    trackBorder: '#1f2a3a',
    controlBg: '#161c26',
    controlBorder: '#334155',
    capsuleBg: '#0c1017',
    capsuleBorder: '#2a3444',
    text: '#f1f5f9',
    textSec: '#cbd5e1',
    textMuted: '#94a3b8',
    accent,
    accentFg: isLiteBrand ? '#061318' : '#0b0d11',
    secondary: isLiteBrand ? '#22d3ee' : '#00e5ff',
    secondaryFg: '#061318',
    warn: '#ff7a00',
    warnFg: '#0b0d11',
    danger: chart.crimson,
    safeBg: '#0b0e14',
  };
}

function hudBarFill(hex: string, trackBg: string): string {
  return `linear-gradient(90deg, color-mix(in srgb, ${hex} 22%, ${trackBg}), color-mix(in srgb, ${hex} 34%, ${trackBg}))`;
}

const HUD_BAR_TEXT_SHADOW = '0 1px 2px rgba(0, 0, 0, 0.92), 0 0 3px rgba(0, 0, 0, 0.68)';

const hudPctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
function fmtHudPct(prob: number): string {
  if (prob <= 0) return '0%';
  if (prob < 0.001) return '<0.1%';
  return `${hudPctFmt.format(prob * 100)}%`;
}

function fmtMmSs(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function normalizeOpName(raw: string): string {
  const clean = normalizeOperatorName(raw);
  if (clean) return clean;
  const resolved = resolveOperatorAvatars(raw);
  if (resolved[0]?.cleanName) return resolved[0].cleanName;
  return raw.replace(/["“”'‘’「」『』]/g, '').trim();
}

function toHudTab(page: HudNormalPage): HudTab {
  if (page === 'peers' || page === 'leak') return 'leak';
  if (page === 'dps') return 'dps';
  return 'intel';
}

function readSavedHudTab(fallback: HudTab): HudTab {
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem(HUD_PAGE_STORAGE_KEY);
      if (v === 'intel' || v === 'leak' || v === 'dps') return v;
      if (v === 'peers') return 'leak';
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function HudTacticalText({ text }: { text: string }) {
  const segments = useMemo(() => tokenizeHudTacticalText(text), [text]);
  if (segments.length === 0) return null;
  return (
    <>
      {segments.map((seg, idx) => (
        seg.tone === 'plain'
          ? <React.Fragment key={idx}>{seg.text}</React.Fragment>
          : <span key={idx} className={`d-hud-v2-hl-${seg.tone}`} data-hl-tone={seg.tone}>{seg.text}</span>
      ))}
    </>
  );
}

export default function HudStripApp({
  previewState,
  initialPage = 'intel',
  previewScale,
  ribbonV2,
  initialExpanded = false,
  initialRibbonTab,
  initialCalibrationOpen = false,
  initialGameOverlayState = null,
}: {
  previewState?: HudOverlayState;
  initialPage?: HudNormalPage;
  previewScale?: HudScale;
  ribbonV2?: boolean;
  initialExpanded?: boolean;
  initialRibbonTab?: HudRibbonTab;
  initialCalibrationOpen?: boolean;
  initialGameOverlayState?: GameOverlayBridgeState | null;
}) {
  const isLiteBrand = PRODUCT_BRAND.mode === 'telemetry';
  const [themeId, setThemeId] = useState<DesktopThemeId>(readDesktopTheme);
  const chart = useMemo(() => getThemeChartPalette(themeId), [themeId]);
  const hudTheme = useMemo(() => resolveHudThemeTokens(themeId, isLiteBrand), [themeId, isLiteBrand]);
  const brandAccent = hudTheme.accent;
  const brandFg = hudTheme.accentFg;

  const hudApi = previewState ? undefined : window.electronAPI?.hud;
  const hasRibbonV2Native = typeof hudApi?.setDock === 'function';
  const isRibbonV2 = Boolean(
    ribbonV2
    || previewState?.dock !== undefined
    || previewState?.leftMode !== undefined
    || (!previewState && hasRibbonV2Native)
    || (!previewState && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('hud-v2') === '1'),
  );
  const gameOverlayApi = typeof window !== 'undefined' ? window.electronAPI?.gameOverlay : undefined;
  const [gameOverlayState, setGameOverlayState] = useState<GameOverlayBridgeState | null>(initialGameOverlayState);
  const [state, setState] = useState<HudOverlayState>(() =>
    normalizeHudState(previewState, previewScale),
  );
  const [localScale, setLocalScale] = useState<HudScale>(previewScale ?? previewState?.scale ?? 'md');
  const activeScale: HudScale = previewScale ?? state.scale ?? localScale ?? 'md';
  const scaleSpec = HUD_SCALE_SPECS[activeScale] ?? HUD_SCALE_SPECS.md;
  // 按 2K 基准缩放字号，sm 档下限 10.5px，彻底消灭蚂蚁字
  const fs = (baseMdPx: number) => `${Math.max(10.5, Math.round(baseMdPx * scaleSpec.ratio * 10) / 10)}px`;
  const [activeTab, setActiveTab] = useState<HudTab>(() =>
    previewState ? toHudTab(initialPage) : readSavedHudTab(toHudTab(initialPage)),
  );
  const savedHudV2Ref = useRef<HudV2SessionSnapshot | null | undefined>(undefined);
  if (savedHudV2Ref.current === undefined) {
    savedHudV2Ref.current = previewState ? null : readSavedHudV2Session(isLiteBrand);
  }
  const savedHudV2 = savedHudV2Ref.current;
  const [leakCumulative, setLeakCumulative] = useState<boolean>(() => savedHudV2?.leakCumulative ?? true);
  const [leakSelectedRound, setLeakSelectedRound] = useState<number>(() => savedHudV2?.leakSelectedRound ?? 1);
  const [dpsSub, setDpsSub] = useState<HudDpsSub>('team');
  const [showAllWaves, setShowAllWaves] = useState<boolean>(() => savedHudV2?.showAllWaves ?? false);
  const [paceTipExpanded, setPaceTipExpanded] = useState(false);
  const [expandedBondSeat, setExpandedBondSeat] = useState<number | null>(null);
  const [companionCalOpen, setCompanionCalOpen] = useState(initialCalibrationOpen);
  const [calNotice, setCalNotice] = useState('');
  const [calActionFeedback, setCalActionFeedback] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [calTarget, setCalTarget] = useState<'left' | 'shop'>('left');
  const [storageTick, setStorageTick] = useState(0);
  const [localCollapsed, setLocalCollapsed] = useState<boolean>(() =>
    previewState ? Boolean(previewState.collapsed) : readSavedHudCollapsed(),
  );
  const [localPeeking, setLocalPeeking] = useState(false);
  const [hoverBright, setHoverBright] = useState(false);
  const [autoPassthrough, setAutoPassthrough] = useState(false);
  const [manualLocked, setManualLocked] = useState(false);
  const autoPassthroughRef = useRef(false);
  const manualLockedRef = useRef(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const lastMouseClientRef = useRef<{ x: number; y: number } | null>(null);
  const inFlightAutoLockCountRef = useRef(0);
  const confirmedAutoLockOnMainRef = useRef(false);
  const lastSentContentHeightRef = useRef(0);
  const hoverTimerRef = useRef<number | null>(null);
  const autoSwitchedBossRoundRef = useRef(0);

  const isPreview = Boolean(previewState);
  const isSafeGpu = !isPreview && Boolean(state.safeGpu);
  const isSafeGpuRef = useRef(isSafeGpu);
  isSafeGpuRef.current = isSafeGpu;
  const isOverlaySafeGpu = Boolean(isSafeGpu || gameOverlayState?.safeGpu);
  const shopOverlayEnabled = gameOverlayState
    ? Boolean(gameOverlayState.prefs?.enabled ?? gameOverlayState.enabled)
    : true;

  useEffect(() => {
    if (!gameOverlayApi) return;
    return subscribeGameOverlayState(gameOverlayApi, setGameOverlayState);
  }, [gameOverlayApi]);

  const hasNativeCollapse = Boolean(hudApi?.setCollapsed);
  const hasNativePassthrough = typeof hudApi?.setPassthrough === 'function';
  const hasNativeContentHeight = typeof hudApi?.setContentHeight === 'function';
  const isCollapsed = hasNativeCollapse ? Boolean(state.collapsed) : localCollapsed;
  const isPeeking = isCollapsed && Boolean(state.peeking || localPeeking);
  const effectivelyCollapsed = isCollapsed && !isPeeking;
  const isUiLocked = previewState
    ? Boolean(state.locked)
    : Boolean(manualLocked || (!hasNativePassthrough && state.locked && !autoPassthrough && inFlightAutoLockCountRef.current === 0));

  const isCurrentPointInsidePanel = (pt: { x: number; y: number } | null): boolean => {
    if (!pt) return false;
    const rect = panelRef.current?.getBoundingClientRect();
    return isHudPointInsideRect(pt.x, pt.y, rect, 1);
  };

  const engageAutoPassthrough = (next: boolean) => {
    if (previewState || isSafeGpuRef.current || !hudApi || manualLockedRef.current) return;
    if (autoPassthroughRef.current === next) return;
    autoPassthroughRef.current = next;
    setAutoPassthrough(next);
    if (hasNativePassthrough) {
      writeHudAutoPassthrough(false);
      void hudApi.setPassthrough!(next);
    } else {
      confirmedAutoLockOnMainRef.current = false;
      writeHudAutoPassthrough(next);
      inFlightAutoLockCountRef.current += 1;
      void hudApi.setLocked(next)
        .then((res) => {
          if (next && autoPassthroughRef.current && res?.locked) {
            confirmedAutoLockOnMainRef.current = true;
          }
        })
        .finally(() => {
          inFlightAutoLockCountRef.current = Math.max(0, inFlightAutoLockCountRef.current - 1);
        });
    }
  };

  const handleRequestManualLock = () => {
    if (!hudApi || isUiLocked) return;
    manualLockedRef.current = true;
    setManualLocked(true);
    autoPassthroughRef.current = false;
    confirmedAutoLockOnMainRef.current = false;
    setAutoPassthrough(false);
    writeHudAutoPassthrough(false);
    if (hasNativePassthrough) void hudApi.setPassthrough!(false);
    void hudApi.setLocked(true);
  };

  const setCollapsedState = (nextCollapsed: boolean) => {
    setLocalPeeking(false);
    setHoverBright(false);
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (hasNativeCollapse && hudApi?.setCollapsed) {
      void hudApi.setCollapsed?.(nextCollapsed);
      return;
    }
    setLocalCollapsed(nextCollapsed);
    if (!previewState) {
      try {
        localStorage.setItem(HUD_COLLAPSED_STORAGE_KEY, nextCollapsed ? '1' : '0');
      } catch {
        // ignore storage errors
      }
    }
  };

  const handleToggleCollapsed = () => {
    if (isUiLocked) return;
    setCollapsedState(!isCollapsed);
  };

  const handleMiniMouseEnter = () => {
    if (isUiLocked) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setHoverBright(true);
    }, 500);
  };

  const handleMiniMouseLeave = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverBright(false);
  };

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);

  useEffect(() => {
    const unsubTheme = subscribeDesktopTheme(setThemeId);
    if (isPreview) {
      return () => unsubTheme();
    }
    document.documentElement.dataset.theme = themeId;
    if (isSafeGpu) {
      document.documentElement.classList.remove('prts-hud-transparent');
      document.documentElement.classList.add('prts-hud-safe-gpu');
      document.documentElement.style.background = hudTheme.safeBg;
      document.body.style.background = hudTheme.safeBg;
      return () => {
        unsubTheme();
        document.documentElement.classList.remove('prts-hud-safe-gpu');
        document.documentElement.style.background = '';
        document.body.style.background = '';
      };
    }
    document.documentElement.classList.remove('prts-hud-safe-gpu');
    document.documentElement.classList.add('prts-hud-transparent');
    document.documentElement.style.background = 'transparent';
    document.body.classList.remove('bg-[#0B0E14]');
    document.body.style.background = 'transparent';
    return () => {
      unsubTheme();
      document.documentElement.classList.remove('prts-hud-transparent');
      document.documentElement.style.background = '';
      document.body.style.background = '';
    };
  }, [hudTheme.safeBg, isPreview, isSafeGpu, themeId]);

  useEffect(() => {
    if (previewState) {
      setLocalCollapsed(Boolean(previewState.collapsed));
      setLocalPeeking(Boolean(previewState.peeking));
    }
  }, [previewState]);

  // 停用旧版 PC 自定义全局快捷键与按键窥视（兼容 3.1.2 / 3.0.1 现存原生壳，挂载时主动注销）
  useEffect(() => {
    if (previewState || !hudApi) return;
    void hudApi.setCollapseShortcut?.('');
    void hudApi.setPeekKey?.('off');
  }, [hudApi, previewState]);

  // 盟约展开弹层支持 Esc 与外部点击关闭
  useEffect(() => {
    if (expandedBondSeat === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setExpandedBondSeat(null);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-bond-popover="true"]')) {
        setExpandedBondSeat(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [expandedBondSeat]);

  useEffect(() => {
    if (previewState) {
      setState(normalizeHudState(previewState, previewScale));
      return;
    }
    if (!hudApi) return;
    let mounted = true;
    const syncState = (incoming: HudOverlayState | null | undefined) => {
      if (!mounted) return;
      const next = normalizeHudState(incoming, previewScale);
      isSafeGpuRef.current = Boolean(next.safeGpu);
      if (next.open === false) {
        manualLockedRef.current = false;
        setManualLocked(false);
        autoPassthroughRef.current = false;
        confirmedAutoLockOnMainRef.current = false;
        setAutoPassthrough(false);
        writeHudAutoPassthrough(false);
        lastSentContentHeightRef.current = 0;
        lastMouseClientRef.current = null;
        setState(next);
        return;
      }
      if (hasNativePassthrough) {
        const nextManual = Boolean(next.locked);
        const wasManual = manualLockedRef.current;
        manualLockedRef.current = nextManual;
        setManualLocked(nextManual);
        if (nextManual) {
          autoPassthroughRef.current = false;
          setAutoPassthrough(false);
        }
        writeHudAutoPassthrough(false);
        setState(next);
        if (wasManual && !nextManual) {
          engageAutoPassthrough(!isCurrentPointInsidePanel(lastMouseClientRef.current));
        }
        return;
      }
      if (next.locked && autoPassthroughRef.current) {
        confirmedAutoLockOnMainRef.current = true;
      }
      const transition = resolveHudLegacySyncLockTransition({
        nextLocked: Boolean(next.locked),
        autoPassthrough: autoPassthroughRef.current,
        manualLocked: manualLockedRef.current,
        inFlightAutoLockCount: inFlightAutoLockCountRef.current,
        confirmedAutoLockOnMain: confirmedAutoLockOnMainRef.current,
      });
      if (transition.action === 'reassert-auto-lock') {
        inFlightAutoLockCountRef.current += 1;
        void hudApi.setLocked(true)
          .then((res) => {
            if (autoPassthroughRef.current && res?.locked) {
              confirmedAutoLockOnMainRef.current = true;
            }
          })
          .finally(() => {
            inFlightAutoLockCountRef.current = Math.max(0, inFlightAutoLockCountRef.current - 1);
          });
        setState({ ...next, locked: true });
        return;
      }
      if (transition.action === 'promote-manual-lock') {
        manualLockedRef.current = true;
        setManualLocked(true);
        autoPassthroughRef.current = false;
        confirmedAutoLockOnMainRef.current = false;
        setAutoPassthrough(false);
        writeHudAutoPassthrough(false);
        void hudApi.setLocked(true);
        setState({ ...next, locked: true });
        return;
      }
      if (transition.action === 'clear-manual-lock') {
        manualLockedRef.current = false;
        setManualLocked(false);
        autoPassthroughRef.current = false;
        confirmedAutoLockOnMainRef.current = false;
        setAutoPassthrough(false);
        writeHudAutoPassthrough(false);
        setState(next);
        if (!isCurrentPointInsidePanel(lastMouseClientRef.current)) {
          engageAutoPassthrough(true);
        }
        return;
      }
      if (transition.action === 'enter-manual-lock') {
        manualLockedRef.current = true;
        setManualLocked(true);
        confirmedAutoLockOnMainRef.current = false;
        writeHudAutoPassthrough(false);
        setState(next);
        return;
      }
      setState(next);
    };
    // A push can arrive before the initial IPC reply, including on capture stop.
    let receivedPush = false;
    const remove = hudApi.onState(next => { receivedPush = true; syncState(next); });
    void hudApi.getState().then(next => { if (!receivedPush) syncState(next); }).catch(() => {});
    return () => {
      mounted = false;
      remove();
    };
  }, [hasNativePassthrough, hudApi, previewState]);

  useEffect(() => () => {
    writeHudAutoPassthrough(false);
  }, []);

  // 全模式自动透明穿透与动态窗口高度同步（兼容 3.0.0 旧底壳与 3.0.1 原生底壳）
  useEffect(() => {
    if (isRibbonV2) return;
    if (previewState || isSafeGpu || !hudApi || !state.open) {
      if (!previewState && isSafeGpu) {
        writeHudAutoPassthrough(false);
      }
      return;
    }
    lastSentContentHeightRef.current = 0;

    const syncLayoutAndHitTest = () => {
      const el = panelRef.current;
      const rect = el?.getBoundingClientRect();
      if (hasNativeContentHeight && !effectivelyCollapsed && rect && rect.height > 0) {
        const totalH = Math.ceil(rect.height + 6);
        if (totalH !== lastSentContentHeightRef.current) {
          lastSentContentHeightRef.current = totalH;
          void hudApi.setContentHeight!(totalH);
        }
      }
      if (!manualLockedRef.current) {
        const inside = isCurrentPointInsidePanel(lastMouseClientRef.current);
        engageAutoPassthrough(!inside);
      }
    };

    syncLayoutAndHitTest();

    const onMouseMove = (event: MouseEvent) => {
      lastMouseClientRef.current = { x: event.clientX, y: event.clientY };
      if (manualLockedRef.current) return;
      engageAutoPassthrough(!isCurrentPointInsidePanel(lastMouseClientRef.current));
    };

    const onMouseLeave = (event: MouseEvent) => {
      if (manualLockedRef.current || effectivelyCollapsed) return;
      const headerBottom = headerRef.current?.getBoundingClientRect().bottom ?? 34;
      const pt = { x: event.clientX, y: event.clientY };
      if (event.clientY > headerBottom + 4 && !isCurrentPointInsidePanel(pt)) {
        lastMouseClientRef.current = pt;
        engageAutoPassthrough(true);
      }
    };

    window.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('mouseleave', onMouseLeave);

    const observedEl = panelRef.current;
    let layoutRafId = 0;
    const scheduleLayoutSync = () => {
      if (layoutRafId) return;
      if (typeof requestAnimationFrame === 'function') {
        layoutRafId = requestAnimationFrame(() => {
          layoutRafId = 0;
          syncLayoutAndHitTest();
        });
      } else {
        syncLayoutAndHitTest();
      }
    };
    const ro = typeof ResizeObserver !== 'undefined' && observedEl
      ? new ResizeObserver(() => {
          scheduleLayoutSync();
        })
      : null;
    if (ro && observedEl) {
      ro.observe(observedEl);
    }

    return () => {
      if (layoutRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(layoutRafId);
      }
      window.removeEventListener('mousemove', onMouseMove, true);
      document.removeEventListener('mouseleave', onMouseLeave);
      ro?.disconnect();
    };
  }, [activeScale, effectivelyCollapsed, hasNativeContentHeight, hudApi, isSafeGpu, previewState, state.open, state.scale]);

  useEffect(() => {
    if (previewState) setActiveTab(toHudTab(initialPage));
  }, [initialPage, previewState]);

  useEffect(() => {
    if (previewState) return;
    const bump = () => setStorageTick(t => t + 1);
    const onStorage = (event: StorageEvent) => {
      if (event.key === HUD_PREP_REMINDERS_STORAGE_KEY) {
        setPrepRemindersEnabled(readHudPrepRemindersEnabled());
      }
      if (event.key === HUD_V2_GUIDE_FONT_STORAGE_KEY) {
        setGuideFontPx(readHudV2GuideFontPx());
      }
      if (
        !event.key
        || event.key.startsWith(WISHLIST_STORAGE_PREFIX)
        || event.key === SHOP_TARGETS_STORAGE_KEY
        || event.key === SHOP_OVERLAY_PREFS_STORAGE_KEY
      ) {
        bump();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(SHOP_TARGETS_CHANGE_EVENT, bump);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SHOP_TARGETS_CHANGE_EVENT, bump);
    };
  }, [previewState]);

  const handleSelectTab = (tab: HudTab) => {
    if (isUiLocked) return;
    setActiveTab(tab);
    setExpandedBondSeat(null);
    if (!previewState) {
      try {
        localStorage.setItem(HUD_PAGE_STORAGE_KEY, tab);
      } catch {
        // ignore storage errors
      }
    }
  };

  const parsed = useMemo(() => {
    try {
      return state.report ? readBattleReport(state.report, { assumeCurrentSeason: true }) : null;
    } catch {
      return null;
    }
  }, [state.report]);

  const latestReportRound = parsed?.rounds.at(-1);
  const latestRoundSettled = Boolean(
    latestReportRound
    && latestReportRound.phase !== 'end'
    && latestReportRound.phase !== 'settle'
    && (
      (latestReportRound.selfLeaks !== null && latestReportRound.selfLeaks >= 0)
      || (latestReportRound.unassignedSelfLeaks !== null && latestReportRound.unassignedSelfLeaks >= 0)
      || latestReportRound.assistsStatus === 'reported'
    )
  );
  const modeMax = maxRoundForMode(parsed?.mode ?? '');
  const fallbackReportRound = latestReportRound
    ? (latestRoundSettled && latestReportRound.number < modeMax
        ? (state.guide.round > latestReportRound.number ? state.guide.round : latestReportRound.number + 1)
        : latestReportRound.number)
    : (state.guide.round || 1);
  const roundNo = parsed?.current || fallbackReportRound || 1;
  const activeRound = parsed?.rounds.find(r => r.number === roundNo) ?? latestReportRound;
  const soloMode = isSoloMode(parsed?.mode);
  const selfSeat = parsed?.self ?? (soloMode ? 1 : null);
  const selfLineup = selfSeat !== null ? parsed?.lineups[selfSeat] : undefined;
  const resolveSeatShopLevel = (s: number | null) =>
    s !== null ? (Math.max(parsed?.lineups[s]?.shopLevel ?? 0, parsed?.shopLevels?.[s] ?? 0) || undefined) : undefined;
  const liveShopLevel = (selfSeat !== null ? (Math.max(selfLineup?.shopLevel ?? 0, parsed?.shopLevels?.[selfSeat] ?? 0) || undefined) : undefined)
    ?? REPORT_SEATS.map(resolveSeatShopLevel).find((v): v is number => v !== undefined)
    ?? 1;

  // 1. Per-operator DPS / damage rows (PC exclusive)
  const roundTele = parsed?.telemetry?.rounds[roundNo] ?? parsed?.telemetry ?? null;
  const bossRounds = useMemo(() => reportBossRounds(parsed ?? undefined), [parsed]);
  const primaryBossRound = bossRounds[0] ?? 14;
  const bossRoundSet = useMemo(() => new Set(bossRounds), [bossRounds]);
  const bossRoundNo = useMemo(() => (parsed ? defaultBossRound(parsed) : primaryBossRound), [parsed, primaryBossRound]);
  const bossRound = useMemo(
    () => parsed?.rounds.find(r => r.number === bossRoundNo) ?? (activeRound?.phase === 'boss' ? activeRound : undefined),
    [activeRound, bossRoundNo, parsed],
  );
  const bossTele = (bossRound ? parsed?.telemetry?.rounds[bossRound.number] : parsed?.telemetry?.rounds[bossRoundNo])
    ?? roundTele;
  const liveTelemetryTotal = useMemo(() => {
    if (!bossTele) return 0;
    const opsSum = bossTele.operators
      .filter(o => o.totalDamage > 0 && !isNonOperatorEnvRow(o.charId, o.name))
      .reduce((s, o) => s + o.totalDamage, 0);
    return Math.max(bossTele.teamTotalDamage > 0 ? bossTele.teamTotalDamage : 0, opsSum);
  }, [bossTele]);
  const opRows = useMemo<HudOpRow[]>(() => {
    const buildFromTele = (snap: typeof bossTele): HudOpRow[] => {
      if (!snap || snap.operators.length === 0) return [];
      const valid = [...snap.operators]
        .filter(o => o.totalDamage > 0 && !isNonOperatorEnvRow(o.charId, o.name))
        .sort((a, b) => b.totalDamage - a.totalDamage);
      const opsSum = valid.reduce((s, o) => s + o.totalDamage, 0);
      const total = Math.max(snap.teamTotalDamage > 0 ? snap.teamTotalDamage : 0, opsSum);
      return valid.map(op => ({
        key: `${op.seat ?? 0}:${op.charId}`,
        seat: op.seat ?? undefined,
        charId: op.charId,
        name: op.name,
        owner: !soloMode && op.seat && parsed ? seatDisplayText(op.seat, parsed) : undefined,
        isSelf: op.seat !== null && op.seat === selfSeat,
        damage: op.totalDamage,
        dps: op.activeDps ?? op.spanDps,
        share: total > 0 ? op.totalDamage / total : 0,
      }));
    };
    const isProtocolOnly = !bossTele || bossTele.coverage === 'protocol';
    if (!isProtocolOnly) {
      const rows = buildFromTele(bossTele);
      if (rows.length > 0) return rows;
    }
    if (parsed) {
      const candidateRounds = [bossRound, activeRound, ...bossRounds.map(n => parsed.rounds.find(r => r.number === n)).reverse()];
      const targetRound = candidateRounds.find(r => r && (r.bossOfficial.length > 0 || r.bossUplinkRows.length > 0));
      if (targetRound) {
        return mergeProtocolBossOperatorRows({
          officialHits: targetRound.bossOfficial,
          uplinkHits: targetRound.bossUplinkRows,
          bossHp: targetRound.bossHp && targetRound.bossHp > 0 ? targetRound.bossHp : null,
          normalizeName: normalizeOpName,
          resolveOwner: seat => (soloMode ? undefined : seatDisplayText(seat, parsed)),
          selfSeat,
        });
      }
    }
    return buildFromTele(bossTele);
  }, [activeRound, bossRound, bossRounds, bossTele, parsed, selfSeat, soloMode]);

  // 2. Boss 4-player MMO ranking + Boss HP bar
  const bossPool = parsed?.telemetry?.enemyPool?.boss ?? bossTele?.enemyPool?.boss ?? null;
  const bossLeader = useMemo(() => (parsed ? reportLeader(parsed, bossRound?.number ?? bossRoundNo) : null), [bossRound?.number, bossRoundNo, parsed]);

  const bossElapsedSec = useMemo<number | null>(() => {
    if (bossTele?.logicSeconds && bossTele.logicSeconds > 0) return bossTele.logicSeconds;
    const tl = bossTele?.timeline;
    if (tl && tl.length >= 2) {
      const span = tl[tl.length - 1].t - tl[0].t;
      if (span > 0) return span;
    }
    return null;
  }, [bossTele]);

  const bossTeamData = useMemo(
    () => buildHudBossTeamData({ parsed, bossRound, bossPool, bossLeader, bossElapsedSec, soloMode, selfSeat }),
    [bossElapsedSec, bossLeader, bossPool, bossRound, parsed, selfSeat, soloMode],
  );

  const isBossContext = Boolean(
    activeRound?.phase === 'boss'
    || (parsed && bossRounds.includes(roundNo) && (hasBossDamage(activeRound) || activeRound?.bossEnded || Boolean(bossPool)))
    || hasBossDamage(bossRound)
    || Boolean(bossPool)
    || opRows.length > 0,
  );

  // Auto-switch to DPS once per Boss round (never overrides user's subsequent clicks!)
  // In 4-player mode, prefer `team` (4人战况) whenever >=2 rooms/seats have live damage or server totals arrived.
  const activeBossSeatCount = bossTeamData.rows.filter(r => r.damage > 0).length;
  useEffect(() => {
    if (previewState) return;
    const activeBossActive = Boolean(
      activeRound?.phase === 'boss'
      || (parsed && bossRounds.includes(roundNo) && (hasBossDamage(activeRound) || Boolean(bossPool))),
    );
    if (activeBossActive && autoSwitchedBossRoundRef.current !== roundNo) {
      autoSwitchedBossRoundRef.current = roundNo;
      setActiveTab('dps');
      setDpsSub(
        !soloMode && (activeBossSeatCount >= 2 || (bossTeamData.hasServerTotals && bossTeamData.teamTotal > 0))
          ? 'team'
          : (opRows.length > 0 ? 'ops' : 'team'),
      );
    } else if (!activeBossActive && autoSwitchedBossRoundRef.current !== 0 && roundNo < primaryBossRound) {
      autoSwitchedBossRoundRef.current = 0;
    }
  }, [activeBossSeatCount, activeRound, bossPool, bossRounds, bossTeamData.hasServerTotals, bossTeamData.teamTotal, opRows.length, parsed, previewState, primaryBossRound, roundNo, soloMode]);

  // Keep leakSelectedRound synced to latest round when viewing cumulative
  useEffect(() => {
    if (leakCumulative) {
      setLeakSelectedRound(roundNo);
    }
  }, [leakCumulative, roundNo]);

  // 锁定鼠标穿透时自动收起全波次展开态与节奏提示展开态，防止锁定状态下卡在长视图
  useEffect(() => {
    if (isUiLocked) {
      if (showAllWaves) setShowAllWaves(false);
      if (paceTipExpanded) setPaceTipExpanded(false);
      if (expandedBondSeat !== null) setExpandedBondSeat(null);
    }
  }, [expandedBondSeat, isUiLocked, paceTipExpanded, showAllWaves]);

  useEffect(() => {
    setPaceTipExpanded(false);
  }, [state.guide.paceTip]);

  // 3. Intel Tab: Deck Pool tracked operators
  const matchKey = buildDeckMatchKey(parsed);
  const hasActiveCompGuide = !isLiteBrand && Boolean(state.guide.compTitle);
  const { trackedOps, trackedSource } = useMemo<{
    trackedOps: DeckPoolOperator[];
    trackedSource: 'wishlist' | 'comp' | 'hot';
  }>(() => {
    const pool = parsed?.deckPool;
    if (!pool || pool.operators.length === 0) return { trackedOps: [], trackedSource: 'hot' };
    const suggested = state.guide.suggestedOperators ?? [];
    if (hasActiveCompGuide) {
      if (suggested.length > 0) {
        const wanted = new Set(suggested.map(normalizeOpName).filter(Boolean));
        const matched: DeckPoolOperator[] = [];
        const seen = new Set<string>();
        for (const raw of suggested) {
          const clean = normalizeOpName(raw);
          if (!clean || !wanted.has(clean)) continue;
          const found = pool.operators.find(o => !seen.has(`${o.charId}:${o.tier}`) && (o.name === raw || normalizeOpName(o.name) === clean));
          if (found) {
            seen.add(`${found.charId}:${found.tier}`);
            matched.push(found);
          }
        }
        if (matched.length > 0) return { trackedOps: matched.slice(0, 4), trackedSource: 'comp' };
      }
    } else {
      const userState = previewState ? null : readShopTargetUserState();
      const saved = previewState ? { chars: [], traps: [] } : readPersistedWishlist(matchKey, storageTick >= 0);
      const freestyleTargets = userState
        ? mergeShopTargets([], userState, saved, parsed, { hasExplicitComp: false }).filter(t => t.kind === 'operator')
        : [];
      if (freestyleTargets.length > 0) {
        const matched: DeckPoolOperator[] = [];
        const seen = new Set<string>();
        for (const target of freestyleTargets) {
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
        if (matched.length > 0) return { trackedOps: matched.slice(0, 4), trackedSource: 'wishlist' };
      }
      if (saved.chars.length > 0) {
        const idSet = new Set(saved.chars);
        const matched = pool.operators.filter(o => idSet.has(o.charId));
        if (matched.length > 0) return { trackedOps: matched.slice(0, 4), trackedSource: 'wishlist' };
      }
      if (suggested.length > 0) {
        const wanted = new Set(suggested.map(normalizeOpName).filter(Boolean));
        const matched: DeckPoolOperator[] = [];
        const seen = new Set<string>();
        for (const raw of suggested) {
          const clean = normalizeOpName(raw);
          if (!clean || !wanted.has(clean)) continue;
          const found = pool.operators.find(o => !seen.has(`${o.charId}:${o.tier}`) && (o.name === raw || normalizeOpName(o.name) === clean));
          if (found) {
            seen.add(`${found.charId}:${found.tier}`);
            matched.push(found);
          }
        }
        if (matched.length > 0) return { trackedOps: matched.slice(0, 4), trackedSource: 'comp' };
      }
    }
    const ownDeployed = selfLineup?.deployed ?? [];
    if (ownDeployed.length > 0) {
      const preferredNames = [...ownDeployed]
        .sort((a, b) => Number(a.isGolden) - Number(b.isGolden) || b.tier - a.tier)
        .map(u => u.name);
      const boardMatched: DeckPoolOperator[] = [];
      const seen = new Set<string>();
      for (const name of preferredNames) {
        const hit = pool.operators.find(o => !seen.has(`${o.charId}:${o.tier}`) && o.name === name);
        if (hit) {
          seen.add(`${hit.charId}:${hit.tier}`);
          boardMatched.push(hit);
        }
      }
      if (boardMatched.length > 0) return { trackedOps: boardMatched.slice(0, 4), trackedSource: 'comp' };
    }
    const ranked = [...pool.operators].sort((a, b) => {
      const aShop = selfSeat !== null && a.inShopSeats.includes(selfSeat) ? 1 : 0;
      const bShop = selfSeat !== null && b.inShopSeats.includes(selfSeat) ? 1 : 0;
      if (aShop !== bShop) return bShop - aShop;
      const aUnlocked = a.tier <= liveShopLevel ? 1 : 0;
      const bUnlocked = b.tier <= liveShopLevel ? 1 : 0;
      if (aUnlocked !== bUnlocked) return bUnlocked - aUnlocked;
      if (a.remaining === 0 && b.remaining > 0) return -1;
      if (b.remaining === 0 && a.remaining > 0) return 1;
      return b.tier - a.tier || b.takenTotal - a.takenTotal;
    });
    return { trackedOps: ranked.slice(0, 4), trackedSource: 'hot' };
  }, [hasActiveCompGuide, liveShopLevel, matchKey, parsed, previewState, selfLineup?.deployed, selfSeat, state.guide.suggestedOperators, storageTick]);

  // 4. Intel Tab: Multi-Wave Full-Width Forecast (无终局锚点常驻，近2~3波防溢出)
  const fullGuideText = !isLiteBrand && state.guide.paceTip ? state.guide.paceTip : '';
  const { waveDisplayRows, spawnRound, spawnIsNext, allWaveRounds, firstUpcomingWave } = useMemo(() => {
    type WaveItem = { id: string; name: string; count: number | null; boss?: true };
    if (!parsed || (parsed.preview.length === 0 && !parsed.boss && !(bossRounds.length > 1 && parsed.hiddenBoss))) {
      return {
        waveDisplayRows: [] as ReturnType<typeof buildHudWavePlan>['displayRows'],
        spawnRound: roundNo,
        spawnIsNext: false,
        allWaveRounds: [] as Array<{ round: number; enemies: WaveItem[] }>,
        firstUpcomingWave: null as { round: number; enemies: WaveItem[] } | null,
      };
    }
    const planRows = parsed.preview.filter(p => p.kind === 'plan');
    const sourceRows = planRows.length > 0 ? planRows : parsed.preview;
    const byRound = new Map<number, Map<string, WaveItem>>();
    for (const sp of sourceRows) {
      const bucket = byRound.get(sp.round) ?? new Map<string, WaveItem>();
      const key = `${sp.boss ? '1' : '0'}:${sp.id}:${sp.name}`;
      const prev = bucket.get(key);
      if (!prev) bucket.set(key, { id: sp.id, name: sp.name, count: sp.count, boss: sp.boss });
      else if (sp.count !== null) prev.count = (prev.count ?? 0) + sp.count;
      byRound.set(sp.round, bucket);
    }
    const rawWaves = [...byRound.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([r, m]) => ({
        round: r,
        enemies: [...m.values()].sort((a, b) => Number(Boolean(b.boss)) - Number(Boolean(a.boss)) || (b.count ?? 0) - (a.count ?? 0)),
      }));
    const isSettled = activeRound?.phase === 'settle' || activeRound?.phase === 'end';
    const chosenRound = resolveHudChosenWaveRound({
      waveRounds: rawWaves.map(w => w.round),
      currentRound: roundNo,
      isSettled,
    });
    const primaryLeader = reportLeader(parsed, primaryBossRound);
    const hiddenBossRound = bossRounds.length > 1 ? bossRounds[1] : null;
    const secondaryLeader = hiddenBossRound !== null ? reportLeader(parsed, hiddenBossRound) : null;
    const plan = buildHudWavePlan({
      allWaveRounds: rawWaves,
      chosenRound,
      roundNo,
      scale: activeScale,
      hasGuideBanner: Boolean(fullGuideText),
      trackedOpCount: trackedOps.length,
      bossRounds,
      primaryLeader: primaryLeader
        ? { round: primaryBossRound, id: primaryLeader.id, name: primaryLeader.name }
        : null,
      hiddenLeader: secondaryLeader && hiddenBossRound !== null
        ? {
            round: hiddenBossRound,
            id: secondaryLeader.id,
            name: secondaryLeader.name,
            portraitId: hiddenBossRound === 15 && secondaryLeader.rounds[15]
              ? `${secondaryLeader.id}_2`
              : secondaryLeader.id,
          }
        : null,
    });
    const upcoming = plan.enrichedWaves.filter(w => w.round >= chosenRound);
    return {
      waveDisplayRows: plan.displayRows,
      spawnRound: chosenRound,
      spawnIsNext: chosenRound > roundNo,
      allWaveRounds: plan.enrichedWaves,
      firstUpcomingWave: upcoming[0] ?? plan.enrichedWaves.at(-1) ?? null,
    };
  }, [activeRound?.phase, activeScale, bossRounds, fullGuideText, parsed, primaryBossRound, roundNo, trackedOps.length]);

  // 5. Leak/Assist Tab (漏兜): 2×2 wide cards + active covenants + auto-collapsed zero-leak footer
  const leakData = useMemo(
    () => buildHudLeakData({ parsed, leakCumulative, leakSelectedRound, soloMode, selfSeat }),
    [leakCumulative, leakSelectedRound, parsed, selfSeat, soloMode],
  );

  // 快讯始终读当前回合，不受抽屉在看累计还是历史某回合的影响。
  const currentStats = useMemo(() => parsed ? buildSeatTelemetryMetrics(parsed, roundNo, soloMode) : null,
    [parsed, roundNo, soloMode]);
  const currentRoundLeakCount = currentStats?.team.leaks?.value ?? 0;

  // Effective tab & DPS sub-mode
  const effectiveTab: HudTab = !parsed
    ? 'intel'
    : (activeTab === 'leak' && soloMode)
      ? 'intel'
      : (activeTab === 'dps' && !isBossContext)
        ? 'intel'
        : activeTab;
  const effectiveDpsSub: HudDpsSub = (dpsSub === 'team' && (soloMode || bossTeamData.teamTotal === 0) && opRows.length > 0)
    ? 'ops'
    : (dpsSub === 'ops' && opRows.length === 0 && bossTeamData.teamTotal > 0)
      ? 'team'
      : dpsSub;

  // Theme-synchronized accents & panel backgrounds across all 4 desktop themes
  const isLeakAlert = effectiveTab === 'leak' && (!leakCumulative || leakData.totalEscaped > 0);
  const themeAccent = effectiveTab === 'dps'
    ? hudTheme.danger
    : effectiveTab === 'leak'
      ? (isLeakAlert ? hudTheme.warn : hudTheme.secondary)
      : brandAccent;
  const themeAccentFg = effectiveTab === 'dps'
    ? contrastInkForHex(hudTheme.danger)
    : effectiveTab === 'leak'
      ? (isLeakAlert ? hudTheme.warnFg : hudTheme.secondaryFg)
      : brandFg;
  const baseThemeBg = isUiLocked ? hudTheme.surfaceLocked : hudTheme.surfaceSolid;
  const shellBg = effectiveTab === 'dps'
    ? (isUiLocked ? hudTheme.bossLocked : hudTheme.bossSolid)
    : isLeakAlert
      ? (isUiLocked ? hudTheme.leakAlertLocked : hudTheme.leakAlertSolid)
      : baseThemeBg;

  const maxOpDisplay = activeScale === 'sm' ? 5 : 6;
  const displayedOpRows = useMemo(() => opRows.slice(0, maxOpDisplay), [maxOpDisplay, opRows]);
  const maxOpDamage = Math.max(1, ...displayedOpRows.map(o => o.damage));
  const maxTeamDamage = Math.max(1, ...bossTeamData.rows.map(r => r.damage));
  const emptyAlertCount = parsed?.deckPool ? trackedOps.filter(o => o.remaining === 0).length : 0;
  const isManualGuidePreview = Boolean(state.guide.round && state.guide.round !== roundNo);
  const shortcutBlocked = state.shortcutAvailable === false;
  const lockDisabled = Boolean(!state.canFocusMain && !hasNativePassthrough && shortcutBlocked);

  const maxSelectableRound = Math.max(1, Math.min(15, parsed?.current || parsed?.rounds.at(-1)?.number || roundNo || 15));
  const stepLeakRound = (delta: number) => {
    if (isUiLocked) return;
    if (leakCumulative) {
      setLeakCumulative(false);
      setLeakSelectedRound(maxSelectableRound);
      return;
    }
    setLeakSelectedRound(prev => Math.max(1, Math.min(maxSelectableRound, prev + delta)));
  };

  const badgeLabel = !parsed
    ? '待机'
    : effectiveTab === 'dps'
      ? `R${String(bossRound?.number ?? roundNo).padStart(2, '0')}·BOSS`
      : effectiveTab === 'leak'
        ? (leakCumulative ? `R1-${String(roundNo).padStart(2, '0')}` : `R${String(leakSelectedRound).padStart(2, '0')}`)
        : parsed.mode === 'mode_solo_stage'
          ? 'SOLO'
          : `R${String(roundNo).padStart(2, '0')}${liveShopLevel ? `·${liveShopLevel}本` : ''}`;

  const isAsciiBadge = /^[A-Z0-9·-]+$/.test(badgeLabel);
  const handleCycleScale = () => {
    if (isUiLocked) return;
    const next = nextHudScale(activeScale);
    setLocalScale(next);
    if (hudApi?.setScale) {
      void hudApi.setScale(next);
    }
  };
  const avatarOpSize = Math.round(18 * scaleSpec.ratio);
  const avatarEnemySize = Math.round(15 * scaleSpec.ratio);

  // ==================== PC HUD 2.0 (v9 Final · 3.1.2 Native Shell) ====================
  const initialHydratedExpanded = previewState ? initialExpanded : (savedHudV2?.ribbonExpanded ?? initialExpanded);
  const [ribbonExpanded, setRibbonExpanded] = useState<boolean>(initialHydratedExpanded);
  const [ribbonCardMounted, setRibbonCardMounted] = useState<boolean>(initialHydratedExpanded);
  const [ribbonClosing, setRibbonClosing] = useState<boolean>(false);
  const closeAnimTimerRef = useRef<number | null>(null);
  const [targetCatalogKind, setTargetCatalogKind] = useState<'operator' | 'equip'>(() => savedHudV2?.targetCatalogKind ?? 'operator');
  const [targetTierFilter, setTargetTierFilter] = useState<number>(() => savedHudV2?.targetTierFilter ?? 0);
  const [targetSearch, setTargetSearch] = useState<string>('');
  const [prepRemindersEnabled, setPrepRemindersEnabled] = useState<boolean>(() => readHudPrepRemindersEnabled());
  const [guideFontPx, setGuideFontPx] = useState<number>(() => (
    previewState ? HUD_V2_GUIDE_FONT_DEFAULT_PX : readHudV2GuideFontPx()
  ));
  const guideFontHoldDelayRef = useRef<number | null>(null);
  const guideFontHoldIntervalRef = useRef<number | null>(null);
  const guideFontPointerHandledRef = useRef(false);
  const stopGuideFontHold = useCallback(() => {
    if (guideFontHoldDelayRef.current !== null) {
      window.clearTimeout(guideFontHoldDelayRef.current);
      guideFontHoldDelayRef.current = null;
    }
    if (guideFontHoldIntervalRef.current !== null) {
      window.clearInterval(guideFontHoldIntervalRef.current);
      guideFontHoldIntervalRef.current = null;
    }
  }, []);
  useEffect(() => () => stopGuideFontHold(), [stopGuideFontHold]);
  const [selectedStackBondId, setSelectedStackBondId] = useState<string>(() => savedHudV2?.selectedStackBondId ?? '');
  const [showTempEnvelope, setShowTempEnvelope] = useState<boolean>(true);
  const [hoveredStackRound, setHoveredStackRound] = useState<number | null>(null);
  const [pinnedStackRound, setPinnedStackRound] = useState<number | null>(null);
  const stacksGradUid = useId().replace(/:/g, '');
  const initialIsLiveBoss = Boolean(
    parsed && (
      roundNo >= 14
      || activeRound?.phase === 'boss'
      || bossRoundSet.has(roundNo)
      || (parsed.livePhase ?? '').toLowerCase() === 'boss'
      || bossTeamData.teamTotal > 0
    ),
  );
  const [telemSubView, setTelemSubView] = useState<'auto' | 'leak' | 'dps'>(() => (
    initialIsLiveBoss ? 'dps' : (savedHudV2?.telemSubView ?? 'auto')
  ));
  const [ribbonTab, setRibbonTab] = useState<HudRibbonTab>(() =>
    initialRibbonTab ?? (initialIsLiveBoss ? 'telem' : (savedHudV2?.ribbonTab ?? (isLiteBrand ? 'intel' : 'round'))),
  );
  const [localDock, setLocalDock] = useState<HudDockPosition>(() => state.dock ?? 'center');
  const [localLeftMode, setLocalLeftMode] = useState<HudLeftCompanionMode>(() => state.leftMode ?? 'auto');
  const [globalPhaseOverride, setGlobalPhaseOverride] = useState<number | null>(() => savedHudV2?.globalPhaseOverride ?? null);
  const [localSelectedCompId, setLocalSelectedCompId] = useState<string>(() => state.guide.selectedCompId ?? '');
  const [seasonCatalog, setSeasonCatalog] = useState(() => getActiveSeasonCatalog());
  const [savedWorkshopLineups, setSavedWorkshopLineups] = useState<WorkshopLineup[]>(() => (
    !isLiteBrand ? loadSavedWorkshopLineups() : []
  ));
  const [plazaCache, setPlazaCache] = useState<PlazaCacheState>(EMPTY_PLAZA_CACHE);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const ribbonRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const lastRibbonSizeKeyRef = useRef('');
  const lastRibbonCompanionSigRef = useRef('');
  const lastBossAutoKeyRef = useRef('');

  const dock: HudDockPosition = state.dock ?? localDock;
  const leftMode: HudLeftCompanionMode = state.leftMode ?? localLeftMode;
  const leftEnabled = leftMode !== 'off';
  const isGhostDrag = Boolean(gameOverlayState?.dragging);

  useEffect(() => {
    if (state.dock) setLocalDock(state.dock);
    if (state.leftMode) setLocalLeftMode(state.leftMode);
  }, [state.dock, state.leftMode]);

  useEffect(() => {
    if (typeof state.guide.selectedCompId === 'string') {
      setLocalSelectedCompId(state.guide.selectedCompId);
    }
  }, [state.guide.selectedCompId]);

  useEffect(() => {
    setGlobalPhaseOverride(null);
  }, [localSelectedCompId]);

  useEffect(() => {
    if (isLiteBrand) return;
    const unsub = subscribeSeasonCatalog(() => setSeasonCatalog(getActiveSeasonCatalog()));
    setSavedWorkshopLineups(loadSavedWorkshopLineups());
    let alive = true;
    void loadCachedPlazaState().then((cached) => {
      if (alive && cached) setPlazaCache(cached);
    }).catch(() => {});
    return () => {
      alive = false;
      unsub();
    };
  }, [isLiteBrand]);

  const { seq1Comps, workshopByCompId } = useMemo(() => {
    if (isLiteBrand) {
      return { seq1Comps: [] as MetaCompGuide[], workshopByCompId: new Map<string, WorkshopLineup>() };
    }
    const wsMap = new Map<string, WorkshopLineup>();
    const customGuides: MetaCompGuide[] = [];
    for (const lineup of savedWorkshopLineups) {
      const g = workshopLineupToMetaCompGuide(lineup, seasonCatalog);
      if (resolveCompSequence(g.seasonId) !== CURRENT_SEQUENCE_ID) continue;
      customGuides.push(g);
      wsMap.set(g.id, lineup);
      if (lineup.id) wsMap.set(lineup.id, lineup);
      if (lineup.cloudCompId) wsMap.set(lineup.cloudCompId, lineup);
    }
    const builtinGuides = META_COMPS.filter(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID);
    const { plazaGuides } = buildPlazaGuidesAndMaps(plazaCache, seasonCatalog);
    const activePlazaGuides = plazaGuides.filter(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID);
    for (const item of Object.values(plazaCache.itemsById)) {
      if (item?.id && item.lineup) wsMap.set(item.id, item.lineup);
    }
    const merged: MetaCompGuide[] = [];
    const seen = new Set<string>();
    for (const comp of [...customGuides, ...builtinGuides, ...activePlazaGuides]) {
      if (!comp.id || seen.has(comp.id)) continue;
      seen.add(comp.id);
      merged.push(comp);
    }
    return { seq1Comps: merged, workshopByCompId: wsMap };
  }, [isLiteBrand, plazaCache, savedWorkshopLineups, seasonCatalog]);

  const activeRibbonComp = useMemo<MetaCompGuide | null>(() => {
    if (isLiteBrand) return null;
    if (localSelectedCompId) {
      const exactSeq1 = seq1Comps.find(c => c.id === localSelectedCompId);
      if (exactSeq1) return exactSeq1;
      const exactLegacy = META_COMPS.find(c => c.id === localSelectedCompId);
      if (exactLegacy) return exactLegacy;
    }
    if (state.guide.compTitle) {
      const byTitleSeq1 = seq1Comps.find(c => c.title === state.guide.compTitle);
      if (byTitleSeq1) return byTitleSeq1;
      const byTitleLegacy = META_COMPS.find(c => c.title === state.guide.compTitle);
      if (byTitleLegacy) return byTitleLegacy;
    }
    return null;
  }, [isLiteBrand, localSelectedCompId, seq1Comps, state.guide.compTitle]);

  const activeRibbonWorkshop = useMemo<WorkshopLineup | null>(
    () => (activeRibbonComp ? (workshopByCompId.get(activeRibbonComp.id) ?? null) : null),
    [activeRibbonComp, workshopByCompId],
  );

  const [r1GuardDismissedKey, setR1GuardDismissedKey] = useState<string | null>(() => savedHudV2?.r1GuardDismissedKey ?? null);
  const lastPersistedMatchKeyRef = useRef<string>(savedHudV2?.matchKey ?? '');
  useEffect(() => {
    if (!isRibbonV2 || previewState) return;
    if (matchKey && lastPersistedMatchKeyRef.current && matchKey !== lastPersistedMatchKeyRef.current) {
      setGlobalPhaseOverride(null);
      setSelectedStackBondId('');
      setLeakCumulative(true);
      setLeakSelectedRound(1);
    }
    if (matchKey) lastPersistedMatchKeyRef.current = matchKey;
  }, [isRibbonV2, matchKey, previewState]);
  useEffect(() => {
    if (!isRibbonV2 || previewState) return;
    writeSavedHudV2Session({
      matchKey,
      ribbonTab,
      ribbonExpanded,
      telemSubView,
      targetCatalogKind,
      targetTierFilter,
      selectedStackBondId,
      globalPhaseOverride,
      showAllWaves,
      leakCumulative,
      leakSelectedRound,
      r1GuardDismissedKey,
    });
  }, [
    globalPhaseOverride,
    isRibbonV2,
    leakCumulative,
    leakSelectedRound,
    matchKey,
    previewState,
    r1GuardDismissedKey,
    ribbonExpanded,
    ribbonTab,
    selectedStackBondId,
    showAllWaves,
    targetCatalogKind,
    targetTierFilter,
    telemSubView,
  ]);
  const isLiveHudReport = Boolean(parsed) && (Boolean(previewState) || state.status === 'listening');
  const r1LoadoutMismatches = useMemo(
    () => computeR1LoadoutMismatches({
      report: parsed,
      liveView: isLiveHudReport,
      guideLocked: Boolean(activeRibbonComp),
      workshopLineup: activeRibbonWorkshop,
      comp: activeRibbonComp,
    }),
    [activeRibbonComp, activeRibbonWorkshop, isLiveHudReport, parsed],
  );
  const showR1LoadoutGuard = !isLiteBrand && r1LoadoutMismatches.length > 0 && r1GuardDismissedKey !== matchKey;

  const prepReadyState = useMemo(
    () => computePrepReadyState(parsed, { live: isLiveHudReport }),
    [isLiveHudReport, parsed],
  );
  const prepReminders = useMemo(
    () => (isLiveHudReport ? computePrepReminders(parsed) : []),
    [isLiveHudReport, parsed],
  );
  const showPrepRemindersBar = prepRemindersEnabled && prepReminders.length > 0;

  const handleTogglePrepReminders = (next: boolean) => {
    setPrepRemindersEnabled(next);
    if (!previewState) {
      writeHudPrepRemindersEnabled(next);
    }
  };

  const bondStackCurves = useMemo(
    () => [...(parsed?.bondStackCurves ?? [])].sort(
      (a, b) => b.currentTotal - a.currentTotal || b.currentBase - a.currentBase || a.bondId.localeCompare(b.bondId),
    ),
    [parsed?.bondStackCurves],
  );

  const activeStackCurve = useMemo(() => {
    if (bondStackCurves.length === 0) return null;
    if (selectedStackBondId) {
      const found = bondStackCurves.find(c => c.bondId === selectedStackBondId);
      if (found) return found;
    }
    return bondStackCurves[0];
  }, [bondStackCurves, selectedStackBondId]);

  useEffect(() => {
    setHoveredStackRound(null);
    setPinnedStackRound(null);
  }, [activeStackCurve?.bondId, matchKey]);

  const effectiveRibbonRound = Math.max(1, Math.min(15, roundNo));
  const isRibbonBossRound = effectiveRibbonRound >= 14 || activeRound?.phase === 'boss' || bossRoundSet.has(effectiveRibbonRound);
  const livePhaseLower = (parsed?.livePhase ?? '').toLowerCase();
  const isLiveBossCombat = Boolean(
    parsed
    && (
      livePhaseLower === 'boss'
      || activeRound?.phase === 'boss'
      || bossTeamData.teamTotal > 0
      || (bossRound && bossRound.number === effectiveRibbonRound && (bossRound.bossStatus === 'combat' || bossRound.bossStatus === 'settlement'))
    ),
  );
  const isLiveBossRibbon = Boolean(
    parsed
    && (
      isRibbonBossRound
      || isLiveBossCombat
    ),
  );
  const isLiveCombatLeakRibbon = Boolean(
    parsed
    && !isLiveBossRibbon
    && (livePhaseLower === 'self' || livePhaseLower === 'combat' || livePhaseLower === 'assist'),
  );

  // Auto-switch expanded panel directly to「漏兜·DPS → 首领 DPS」when entering a Boss round or when Boss combat starts
  useEffect(() => {
    if (!isRibbonV2 || initialRibbonTab) return;
    const stageKey = computeHudV2BossStageKey({
      matchId: parsed?.match,
      round: effectiveRibbonRound,
      isBossRibbon: isLiveBossRibbon,
      isBossCombatActive: isLiveBossCombat,
    });
    const action = resolveHudV2BossStageTransition({
      prevStageKey: lastBossAutoKeyRef.current,
      nextStageKey: stageKey,
      isBossRibbon: isLiveBossRibbon,
    });
    if (action.nextStageKey === lastBossAutoKeyRef.current) return;
    lastBossAutoKeyRef.current = action.nextStageKey;
    if (action.switchToDps) {
      setRibbonTab('telem');
      setTelemSubView('dps');
    } else if (action.resetToDefault) {
      setRibbonTab(isLiteBrand ? 'intel' : 'round');
      setTelemSubView('auto');
    }
  }, [effectiveRibbonRound, initialRibbonTab, isLiteBrand, isLiveBossCombat, isLiveBossRibbon, isRibbonV2, parsed?.match]);

  const handleSelectRibbonTab = (nextTab: HudRibbonTab) => {
    setCompanionCalOpen(false);
    setRibbonTab(nextTab);
  };

  const activeCompPace = useMemo(
    () => (activeRibbonComp ? getRecommendedPaceForRound(activeRibbonComp, effectiveRibbonRound) : null),
    [activeRibbonComp, effectiveRibbonRound],
  );

  const activeCompPhaseIndex = useMemo(() => {
    if (!activeRibbonComp || activeRibbonComp.phases.length === 0) return 0;
    const matched = activeCompPace?.activePhaseName
      ? activeRibbonComp.phases.findIndex(p => p.phaseName === activeCompPace.activePhaseName)
      : -1;
    return matched >= 0 ? matched : 0;
  }, [activeCompPace?.activePhaseName, activeRibbonComp]);

  const activeCompPhase = activeRibbonComp?.phases[activeCompPhaseIndex] ?? activeRibbonComp?.phases[0] ?? null;

  const ribbonBans = useMemo(
    () => ({
      bannedCovenants: state.guide.bannedCovenants ?? [],
      bannedOperators: state.guide.bannedOperators ?? [],
    }),
    [state.guide.bannedCovenants, state.guide.bannedOperators],
  );

  const activeCompBrief = useMemo(
    () => (activeRibbonComp
      ? buildStaticCompGuideTacticalBrief({
          comp: activeRibbonComp,
          phaseIndex: activeCompPhaseIndex,
          bans: ribbonBans,
          evaluation: evaluateCompUnderBans(activeRibbonComp, ribbonBans),
          catalog: seasonCatalog,
        })
      : null),
    [activeCompPhaseIndex, activeRibbonComp, ribbonBans, seasonCatalog],
  );

  const roundPickOps = useMemo(() => {
    if (!activeRibbonComp) return [] as string[];
    const finalPhase = activeRibbonComp.phases[activeRibbonComp.phases.length - 1] ?? activeCompPhase;
    const curPhase = activeCompPhase ?? finalPhase;
    const seen = new Set<string>();
    const picks: string[] = [];
    for (const op of [...(curPhase?.fieldOperators ?? []), ...(curPhase?.benchOperators ?? []), ...(finalPhase?.fieldOperators ?? [])]) {
      const clean = normalizeOpName(op.name);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      picks.push(clean);
    }
    return picks;
  }, [activeCompPhase, activeRibbonComp]);

  const effectiveBannedCovs = useMemo(() => {
    const merged = new Set<string>([
      ...(parsed?.bannedCovenants ?? []),
      ...ribbonBans.bannedCovenants,
    ].filter(Boolean));
    return [...merged];
  }, [parsed?.bannedCovenants, ribbonBans.bannedCovenants]);

  const effectiveBannedOps = useMemo(() => {
    const merged = new Set<string>([
      ...(parsed?.bannedOperators ?? []),
      ...ribbonBans.bannedOperators,
    ].filter(Boolean));
    return [...merged];
  }, [parsed?.bannedOperators, ribbonBans.bannedOperators]);

  const bannedCovSet = useMemo(() => new Set(effectiveBannedCovs), [effectiveBannedCovs]);
  const bannedOpSet = useMemo(
    () => new Set([
      ...effectiveBannedOps.flatMap(n => [n, normalizeOpName(n)]),
      ...(parsed?.bannedCharIds ?? []),
    ].filter(Boolean)),
    [effectiveBannedOps, parsed?.bannedCharIds],
  );

  const compShopTargets = useMemo<ShopTargetEntry[]>(() => {
    if (!activeRibbonComp || isLiteBrand) return [];
    return deriveCompShopTargets({
      comp: activeRibbonComp,
      hasExplicitComp: true,
      round: effectiveRibbonRound,
      liveShopLevel: parsed ? liveShopLevel : null,
      workshopLineup: activeRibbonWorkshop,
      featuredLoadouts: activeCompBrief?.featuredLoadouts,
      bannedCovenants: effectiveBannedCovs,
      bannedOperators: effectiveBannedOps,
    });
  }, [
    activeCompBrief?.featuredLoadouts,
    activeRibbonComp,
    activeRibbonWorkshop,
    effectiveBannedCovs,
    effectiveBannedOps,
    effectiveRibbonRound,
    isLiteBrand,
    liveShopLevel,
    parsed,
  ]);

  const compDerivedIdSet = useMemo(
    () => new Set(compShopTargets.map(e => e.id)),
    [compShopTargets],
  );

  const hudShopUserState = useMemo(
    () => (previewState ? { customEntries: [], mutedIds: [], covenants: [], presets: [] } : readShopTargetUserState()),
    [previewState, storageTick],
  );

  const hudActiveCovenants = useMemo(
    () => (activeRibbonComp?.id
      ? (hudShopUserState.compOverrides?.[activeRibbonComp.id]?.covenants ?? [])
      : hudShopUserState.covenants),
    [activeRibbonComp?.id, hudShopUserState],
  );

  const hudCovenantExcludedSet = useMemo(
    () => new Set(readActiveCovenantExcludedIds(hudShopUserState, activeRibbonComp?.id)),
    [hudShopUserState, activeRibbonComp?.id],
  );

  const resolvedShopTargets = useMemo(() => {
    const wishlist = previewState ? null : readPersistedWishlist(matchKey, storageTick >= 0);
    return mergeShopTargets(compShopTargets, hudShopUserState, wishlist, parsed, {
      hasExplicitComp: Boolean(activeRibbonComp),
      compId: activeRibbonComp?.id,
    });
  }, [activeRibbonComp, compShopTargets, hudShopUserState, matchKey, parsed, previewState, storageTick]);

  const poolAlertTargetKeys = useMemo(() => {
    if (isLiteBrand) return [];
    const userState = previewState ? null : readShopTargetUserState();
    const scopedId = activeRibbonComp?.id?.trim() || '';
    const mutedIds = new Set<string>(
      userState
        ? (scopedId ? (userState.compOverrides?.[scopedId]?.mutedIds ?? []) : userState.mutedIds)
        : [],
    );
    const keys = new Set<string>();
    for (const t of resolvedShopTargets) {
      if (t.kind !== 'operator') continue;
      if (t.id) keys.add(t.id);
      if (t.name) keys.add(t.name);
    }
    if (!previewState && matchKey && matchKey !== 'none') {
      const wl = readPersistedWishlist(matchKey, storageTick >= 0);
      for (const charId of wl.chars) {
        if (charId && !mutedIds.has(charId)) keys.add(charId);
      }
    }
    for (const name of state.guide.suggestedOperators ?? []) {
      if (!name || mutedIds.has(name)) continue;
      const norm = normalizeOpName(name);
      if (norm && mutedIds.has(norm)) continue;
      keys.add(name);
    }
    return [...keys];
  }, [activeRibbonComp?.id, isLiteBrand, matchKey, previewState, resolvedShopTargets, state.guide.suggestedOperators, storageTick]);

  const deckPoolAlerts = useMemo(
    () =>
      computeDeckPoolAlerts({
        report: parsed,
        live: isLiveHudReport,
        targetKeys: poolAlertTargetKeys,
        isLiteBrand,
      }),
    [isLiteBrand, isLiveHudReport, parsed, poolAlertTargetKeys],
  );

  const miniSummary = useMemo(() => {
    const miniOps = trackedOps.slice(0, 2).map(op => {
      const odds = parsed?.deckPool ? computeOperatorOdds(parsed.deckPool, op, liveShopLevel) : null;
      return {
        name: op.name,
        remaining: op.remaining,
        oddsText: odds && odds.status !== 'locked' && odds.status !== 'empty' && odds.perRollProb > 0
          ? fmtHudPct(odds.perRollProb)
          : undefined,
      };
    });
    const firstWave = firstUpcomingWave
      ? {
          round: firstUpcomingWave.round,
          enemies: firstUpcomingWave.enemies.map(e => ({ name: e.name, count: e.count, boss: e.boss })),
        }
      : null;
    const topOp = opRows[0] ? { name: opRows[0].name, damage: opRows[0].damage, share: opRows[0].share } : null;
    const selfHp = selfSeat !== null ? parsed?.hp[selfSeat] : undefined;
    return buildHudMiniSummary({
      hasReport: Boolean(parsed),
      effectiveTab,
      isBossContext,
      soloMode,
      isLiteBrand,
      roundNo,
      liveShopLevel,
      selfSeat,
      selfHp,
      compTitle: state.guide.compTitle,
      bossRoundNo: bossRound?.number ?? bossRoundNo,
      bossElapsedSec,
      bossTeamData,
      topOp,
      telemetry: bossTele,
      telemetryTeamTotal: liveTelemetryTotal > 0 ? liveTelemetryTotal : null,
      leakData,
      leakCumulative,
      leakSelectedRound,
      trackedOps: miniOps,
      poolAlerts: deckPoolAlerts,
      nextWave: firstWave,
    });
  }, [
    bossElapsedSec,
    bossRound?.number,
    bossRoundNo,
    bossTeamData,
    bossTele,
    deckPoolAlerts,
    effectiveTab,
    isBossContext,
    isLiteBrand,
    leakCumulative,
    leakData,
    leakSelectedRound,
    liveShopLevel,
    liveTelemetryTotal,
    firstUpcomingWave,
    opRows,
    parsed,
    roundNo,
    selfSeat,
    soloMode,
    state.guide.compTitle,
    trackedOps,
  ]);

  const selectedTargetModeByKey = useMemo(() => {
    const map = new Map<string, ShopTargetTier>();
    for (const entry of resolvedShopTargets) {
      map.set(`${entry.kind}:${entry.id}`, entry.mode);
      if (entry.kind === 'operator') {
        const clean = normalizeOpName(entry.name);
        if (clean) map.set(`operator:name:${clean}`, entry.mode);
      } else {
        const clean = cleanEquipName(entry.name);
        if (clean) map.set(`equip:name:${clean}`, entry.mode);
      }
    }
    return map;
  }, [resolvedShopTargets]);

  const boardTrackableOps = useMemo(
    () => collectBoardTrackableOperators(parsed, { nonGoldenOnly: true }),
    [parsed],
  );

  const filteredTargetOps = useMemo(() => {
    const q = targetSearch.trim();
    return HUD_CATALOG_OPS.filter((item) => {
      if (targetTierFilter > 0 && item.tier !== targetTierFilter) return false;
      if (!q) return true;
      return matchesOperatorQuery(item.name, q) || item.bonds.some(b => b.includes(q));
    });
  }, [targetSearch, targetTierFilter]);

  const filteredTargetEquips = useMemo(() => {
    const q = targetSearch.trim().toLowerCase();
    return HUD_CATALOG_EQUIPS.filter((item) => {
      if (targetTierFilter > 0 && item.tier !== targetTierFilter) return false;
      if (!q) return true;
      return item.name.toLowerCase().includes(q) || item.giveBond.toLowerCase().includes(q);
    });
  }, [targetSearch, targetTierFilter]);

  const handleToggleShopTargetOp = (item: HudTargetCatalogOp) => {
    const existingMode = selectedTargetModeByKey.get(`operator:${item.id}`)
      ?? selectedTargetModeByKey.get(`operator:name:${normalizeOpName(item.name)}`);
    const banned = isOperatorBlockedByBans(item.id, bannedCovSet, bannedOpSet, item.bonds);
    const cov = resolveOperatorCovenantCoverage(
      { id: item.id, charId: item.id, name: item.name, bonds: item.bonds },
      hudActiveCovenants,
      bannedCovSet,
      bannedOpSet,
      hudCovenantExcludedSet,
      banned,
    );
    if (!previewState) {
      if (existingMode) {
        removeOrMuteShopTarget(
          { id: item.id, kind: 'operator', name: item.name },
          {
            matchKey,
            isCompDerived: compDerivedIdSet.has(item.id),
            compId: activeRibbonComp?.id,
            alsoExcludeFromCovenant: Boolean(cov.covenant),
          },
        );
      } else if (cov.covenant) {
        toggleShopTargetCovenantExclusion(item.id, { compId: activeRibbonComp?.id });
      } else {
        toggleShopTargetEntry(
          { id: item.id, kind: 'operator', name: item.name, tier: item.tier, mode: 'track' },
          {
            matchKey,
            compDerivedIds: compDerivedIdSet,
            isCurrentlyActive: false,
            compId: activeRibbonComp?.id,
          },
        );
      }
      setStorageTick(t => t + 1);
    }
  };

  const handleToggleShopTargetEquip = (item: HudTargetCatalogEquip) => {
    const existingMode = selectedTargetModeByKey.get(`equip:${item.id}`)
      ?? selectedTargetModeByKey.get(`equip:name:${cleanEquipName(item.name)}`);
    const candidate: ShopTargetEntry = {
      id: item.id,
      kind: 'equip',
      name: item.name,
      tier: item.tier,
      mode: existingMode ?? 'track',
    };
    if (!previewState) {
      toggleShopTargetEntry(candidate, {
        matchKey,
        compDerivedIds: compDerivedIdSet,
        isCurrentlyActive: Boolean(existingMode),
        compId: activeRibbonComp?.id,
      });
      setStorageTick(t => t + 1);
    }
  };

  const handleCycleTargetEntry = (entry: ShopTargetEntry) => {
    if (!previewState) {
      cycleShopTargetMode(entry, { matchKey, compId: activeRibbonComp?.id });
      setStorageTick(t => t + 1);
    }
  };

  const handleRemoveTargetEntry = (entry: ShopTargetEntry) => {
    if (!previewState) {
      let alsoExcludeFromCovenant = false;
      if (entry.kind === 'operator' && hudActiveCovenants.length > 0) {
        const matched = HUD_CATALOG_OPS.find(o => o.id === entry.id || normalizeOpName(o.name) === normalizeOpName(entry.name));
        if (matched) {
          alsoExcludeFromCovenant = hudActiveCovenants.some(c => !bannedCovSet.has(c) && matched.bonds.includes(c));
        }
      }
      removeOrMuteShopTarget(entry, {
        matchKey,
        isCompDerived: compDerivedIdSet.has(entry.id),
        compId: activeRibbonComp?.id,
        alsoExcludeFromCovenant,
      });
      setStorageTick(t => t + 1);
    }
  };

  const handleTrackBoardNonGolden = () => {
    if (previewState || boardTrackableOps.length === 0) return;
    trackBoardNonGoldenOperators(parsed, {
      matchKey,
      nonGoldenOnly: true,
      compId: activeRibbonComp?.id,
      existingCompEntries: compShopTargets,
    });
    setStorageTick(t => t + 1);
  };

  const handleResetTargetOverrides = () => {
    if (previewState) return;
    resetShopTargetOverrides(matchKey, { compId: activeRibbonComp?.id });
    setStorageTick(t => t + 1);
  };

  // Ghost drag: keep renderer & main-process passthrough state strictly in sync
  useEffect(() => {
    if (!isRibbonV2) return;
    if (!previewState && !isSafeGpu && hudApi?.setPassthrough) {
      engageAutoPassthrough(isGhostDrag);
    }
  }, [hudApi, isGhostDrag, isRibbonV2, isSafeGpu, previewState]);

  const setRibbonExpandedAnimated = (next: boolean, opts?: { preserveTab?: boolean }) => {
    if (closeAnimTimerRef.current !== null) {
      window.clearTimeout(closeAnimTimerRef.current);
      closeAnimTimerRef.current = null;
    }
    if (next) {
      if (
        !initialRibbonTab
        && shouldAutoSwitchDpsOnHudV2Expand({
          wasExpanded: ribbonExpanded,
          nextExpanded: true,
          isBossRibbon: isLiveBossRibbon || isRibbonBossRound,
          preserveTab: opts?.preserveTab,
        })
      ) {
        setRibbonTab('telem');
        setTelemSubView('dps');
      }
      setRibbonClosing(false);
      setRibbonCardMounted(true);
      setRibbonExpanded(true);
      return;
    }
    setRibbonExpanded(false);
    if (previewState || typeof window === 'undefined') {
      setRibbonClosing(false);
      setRibbonCardMounted(false);
      return;
    }
    setRibbonClosing(true);
    closeAnimTimerRef.current = window.setTimeout(() => {
      closeAnimTimerRef.current = null;
      setRibbonClosing(false);
      setRibbonCardMounted(false);
    }, 155);
  };

  useEffect(() => () => {
    if (closeAnimTimerRef.current !== null) {
      window.clearTimeout(closeAnimTimerRef.current);
      closeAnimTimerRef.current = null;
    }
  }, []);

  // Esc collapses expanded card in HUD 2.0
  useEffect(() => {
    if (!isRibbonV2 || !ribbonExpanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (companionCalOpen) {
          setCompanionCalOpen(false);
          return;
        }
        setRibbonExpandedAnimated(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [companionCalOpen, isRibbonV2, ribbonExpanded]);

  // HUD 2.0 unified-width tight window sizing (identical width collapsed & expanded so buttons never shift;
  // click-through is enabled ONLY during in-game operator ghost-drag or explicit manual lock)
  useEffect(() => {
    if (!isRibbonV2 || previewState || !hudApi || !state.open) return;
    lastRibbonSizeKeyRef.current = '';

    const syncRibbonBoundsAndHit = () => {
      const sRect = shellRef.current?.getBoundingClientRect() ?? ribbonRef.current?.getBoundingClientRect();
      if (hasNativeContentHeight && sRect && sRect.height > 0) {
        const availW = typeof window !== 'undefined' && window.screen?.availWidth ? window.screen.availWidth - 24 : 640;
        const unifiedW = Math.min(isLiteBrand ? 580 : 640, Math.max(460, availW));
        let targetH = Math.max(30, Math.ceil(sRect.height + 2));
        if (ribbonCardMounted) {
          targetH = Math.max(targetH, 120);
        }
        const clampedW = Math.max(320, Math.min(760, unifiedW));
        const clampedH = Math.max(30, Math.min(496, targetH));
        const key = `${clampedW}x${clampedH}`;
        if (key !== lastRibbonSizeKeyRef.current) {
          lastRibbonSizeKeyRef.current = key;
          void hudApi.setContentHeight!({ height: clampedH, width: clampedW, ribbon: true });
        }
      }
      if (!isSafeGpu && !manualLockedRef.current && hasNativePassthrough) {
        engageAutoPassthrough(isGhostDrag);
      }
    };

    syncRibbonBoundsAndHit();
    let roRafId = 0;
    const scheduleRibbonSync = () => {
      if (roRafId) return;
      if (typeof requestAnimationFrame === 'function') {
        roRafId = requestAnimationFrame(() => {
          roRafId = 0;
          syncRibbonBoundsAndHit();
        });
      } else {
        syncRibbonBoundsAndHit();
      }
    };
    const rafId = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(() => syncRibbonBoundsAndHit())
      : 0;

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => scheduleRibbonSync())
      : null;
    if (ro) {
      if (shellRef.current) ro.observe(shellRef.current);
      if (ribbonRef.current) ro.observe(ribbonRef.current);
      if (cardRef.current) ro.observe(cardRef.current);
    }

    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (roRafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(roRafId);
      ro?.disconnect();
    };
  }, [
    bondStackCurves.length,
    companionCalOpen,
    deckPoolAlerts.length,
    dock,
    hasNativeContentHeight,
    hasNativePassthrough,
    hudApi,
    isGhostDrag,
    isLiteBrand,
    isRibbonV2,
    isSafeGpu,
    prepReadyState?.soloBottleneckSeat,
    prepReminders.length,
    prepRemindersEnabled,
    previewState,
    ribbonCardMounted,
    ribbonExpanded,
    ribbonTab,
    selectedStackBondId,
    showPrepRemindersBar,
    showR1LoadoutGuard,
    showTempEnvelope,
    state.open,
    targetCatalogKind,
    targetTierFilter,
    telemSubView,
  ]);

  // Sync left 4-teammate companion bars directly from HUD 2.0 (preserving user-selected leftMode & leftStyle)
  useEffect(() => {
    if (!state.open) { lastRibbonCompanionSigRef.current = ''; return; }
    if (!isRibbonV2 || previewState || !gameOverlayApi?.syncCompanions) return;
    const localOverlayPrefs = readLocalShopOverlayPrefs();
    const companionPayload = buildHudCompanionOverlayData({
      parsed: isLiveHudReport ? parsed : null,
      mode: leftMode,
      style: state.leftStyle ?? 'minimal',
      themeId,
      calibration: {
        offsetX: localOverlayPrefs.companionOffsetX,
        offsetY: localOverlayPrefs.companionOffsetY,
        scale: localOverlayPrefs.companionScale,
      },
      lockVisible: localOverlayPrefs.companionLockVisible,
    });
    const sig = JSON.stringify(companionPayload);
    if (sig === lastRibbonCompanionSigRef.current) return;
    lastRibbonCompanionSigRef.current = sig;
    void gameOverlayApi.syncCompanions(companionPayload)?.catch(() => {
      // IPC 暂时失败时让下一份相同快照也能重发；不清掉已经更新的席位。
      if (lastRibbonCompanionSigRef.current === sig) lastRibbonCompanionSigRef.current = '';
    });
  }, [gameOverlayApi, isLiveHudReport, isRibbonV2, leftMode, parsed, previewState, state.leftStyle, state.open, storageTick, themeId]);

  const liveCompanionOverlayPrefs = useMemo<ShopOverlayPrefs>(
    () => normalizeShopOverlayPrefs(gameOverlayState?.activeCalibration, readLocalShopOverlayPrefs()),
    [storageTick, gameOverlayState?.activeCalibration],
  );
  const frameEdit = useFrameEditing(gameOverlayState, patch => {
    writeLocalShopOverlayPrefs(patch);
    setStorageTick(t => t + 1);
  });
  const patchHudCompanionPrefs = frameEdit.apply;
  useEffect(() => {
    if (gameOverlayState?.pickTarget) setCalTarget(gameOverlayState.pickTarget);
  }, [gameOverlayState?.pickTarget]);
  const leftFrame = calTarget === 'left';
  const frameLocked = leftFrame ? gameOverlayState?.companionPositionLocked : gameOverlayState?.shopPositionLocked;
  const hasLeftAdjustment = liveCompanionOverlayPrefs.companionOffsetX !== 0
    || liveCompanionOverlayPrefs.companionOffsetY !== 0 || liveCompanionOverlayPrefs.companionScale !== 100;
  const hasShopAdjustment = liveCompanionOverlayPrefs.shopOffsetX !== 0
    || liveCompanionOverlayPrefs.shopOffsetY !== 0 || liveCompanionOverlayPrefs.shopScale !== 100;
  const hasCustomCompanionCal = hasDesktopAdjustment(liveCompanionOverlayPrefs)
    || Boolean(gameOverlayState?.shopPositionLocked || gameOverlayState?.companionPositionLocked);
  useEffect(() => { setCalNotice(''); setCalActionFeedback(null); }, [gameOverlayState?.clientSource, gameOverlayState?.occluded, calTarget, companionCalOpen]);
  useEffect(() => {
    if (!calActionFeedback) return;
    const timer = window.setTimeout(() => setCalActionFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [calActionFeedback]);
  const isInspectingPreview = Boolean(gameOverlayState?.calibrationPreview && !gameOverlayState.pickTarget);
  const watcherFailed = gameOverlayState?.blockingReason === 'watcher-failed';
  const pendingPreview = Boolean(isInspectingPreview && gameOverlayState?.calibrationPending);
  const inspectPosition = async (cancel = false) => {
    setCompanionCalOpen(true);
    setCalNotice('');
    setCalActionFeedback(null);
    try {
      const next = await gameOverlayApi?.triggerCalibration(cancel ? 0 : 8000);
      if (next) setGameOverlayState(next);
      if (!next || next.calibrationPreview === cancel) {
        setCalNotice(next?.safeGpu ? '安全图形模式已停用覆层，请先在主窗恢复硬件加速' : '试框未启动，请重新打开悬浮窗');
      } else if (cancel) {
        setCalActionFeedback({ tone: 'ok', text: '已关闭对齐试框' });
      }
    } catch { setCalNotice('试框未启动，请重新打开悬浮窗'); }
  };
  const calGuideStatus = (() => {
    const err = calNotice || frameEdit.error(calTarget);
    if (err) return { tone: 'warn' as const, text: err, canClose: false };
    if (gameOverlayState?.pickTarget) {
      return {
        tone: 'ok' as const,
        text: `正在进行${gameOverlayState.pickTarget === 'left' ? '左框' : '商店框'}两点校准：请在游戏画面依次点选两端中心（右键或点「取消点选」退出）`,
        canClose: false,
      };
    }
    if (watcherFailed) {
      return { tone: 'warn' as const, text: '窗口探测服务已停止（可能被杀软拦截）：点「重试探测」重新拉起，若仍失败请重启软件', canClose: false };
    }
    if (isInspectingPreview) {
      if (pendingPreview || !gameOverlayState?.visible) {
        const reason = gameOverlayState?.blockingReason;
        if (reason === 'minimized') {
          return { tone: 'warn' as const, text: '游戏窗口已最小化：还原游戏窗口后即刻显示试框并开始 8 秒计时', canClose: false };
        }
        if (reason === 'no-game-window' || !gameOverlayState?.clientSource || gameOverlayState.clientSource === 'none') {
          return { tone: 'warn' as const, text: '未检测到游戏画面：请先打开明日方舟/模拟器（无边框或窗口化），切入画面后自动显示试框', canClose: false };
        }
        if (reason === 'occluded') {
          return { tone: 'warn' as const, text: '游戏画面被其他窗口遮挡：切回游戏窗口后立即显示试框并开始 8 秒计时', canClose: false };
        }
        return { tone: 'ok' as const, text: '正在准备试框图层：画面显示后才开始 8 秒计时，不影响点击游戏…', canClose: false };
      }
      return {
        tone: 'ok' as const,
        text: '试框已显示（8秒自动关闭·不挡点击）：青框对左头像，金框对商店槽；偏了点「两点校准」或展开下方微调，套准点「锁定位置」',
        canClose: true,
      };
    }
    if (calActionFeedback) {
      return { tone: calActionFeedback.tone, text: calActionFeedback.text, canClose: false };
    }
    const saved = frameEdit.notice(calTarget);
    if (saved) {
      return { tone: 'ok' as const, text: saved, canClose: false };
    }
    if (gameOverlayState?.blockingReason === 'minimized') {
      return { tone: 'warn' as const, text: '游戏窗口已最小化，恢复游戏窗口后即可试框与两点校准', canClose: false };
    }
    if (gameOverlayState && (!gameOverlayState.clientSource || gameOverlayState.clientSource === 'none')) {
      return { tone: 'warn' as const, text: '等待游戏窗口：先启动明日方舟或模拟器（无边框/窗口化）后即可试框校准', canClose: false };
    }
    if (frameLocked) {
      return { tone: 'ok' as const, text: `${leftFrame ? '左框' : '商店框'}已锁定基准；需要复查可点「试框 8 秒」，或解锁恢复自动对齐`, canClose: false };
    }
    return {
      tone: 'info' as const,
      text: '点「试框 8 秒」核对：青框对左头像，金框对商店槽；偏了点「两点校准」，套准后点「锁定位置」',
      canClose: false,
    };
  })();

  const handleSelectDock = (nextDock: HudDockPosition) => {
    setLocalDock(nextDock);
    void hudApi?.setDock?.(nextDock);
  };

  const handleToggleLeftMode = () => {
    const nextMode: HudLeftCompanionMode = leftEnabled ? 'off' : 'auto';
    setLocalLeftMode(nextMode);
    void hudApi?.setCompanionPrefs?.({ leftMode: nextMode });
  };

  const ribbonOpChips = useMemo(() => {
    if (isLiteBrand) return [];
    const fromRound = roundPickOps.slice(0, 3);
    if (fromRound.length > 0) return fromRound;
    const fromGuide = (state.guide.suggestedOperators ?? []).map(normalizeOpName).filter(Boolean).slice(0, 3);
    if (fromGuide.length > 0) return fromGuide;
    return trackedOps.slice(0, 3).map(o => o.name);
  }, [isLiteBrand, roundPickOps, state.guide.suggestedOperators, trackedOps]);

  if (isRibbonV2) {
    const ribbonLevelNum = parsed ? liveShopLevel : (activeCompPace?.recommendedTier ?? (effectiveRibbonRound >= 13 ? 6 : effectiveRibbonRound >= 10 ? 5 : 4));
    const ribbonRoundLabel = isRibbonBossRound
      ? `R${String(effectiveRibbonRound).padStart(2, '0')}·BOSS`
      : `R${String(effectiveRibbonRound).padStart(2, '0')}·${ribbonLevelNum}本`;
    const effectiveTabV2: HudRibbonTab = resolveHudV2EffectiveTab(ribbonTab, isLiteBrand);
    const currentSelf = currentStats?.cards.find(c => c.seat === selfSeat);
    const selfLeakCard = currentSelf && {
      leaked: currentSelf.leaks?.value ?? 0,
      assisted: currentSelf.assists?.value ?? 0,
      leakKnown: currentSelf.leaks !== undefined,
    };

    const renderEquipIconWithTier = (opts: {
      trapId?: string;
      name: string;
      tierNum?: number;
      tierRoman?: string;
      size?: number;
      forceTransferSvg?: boolean;
    }) => {
      const iconSize = opts.size ?? 30;
      const tier = resolveHudEquipTier({
        trapId: opts.trapId,
        name: opts.name,
        tierNum: opts.tierNum,
        tierRoman: opts.tierRoman,
      });
      return (
        <span
          className="d-hud-v2-eq-icon-wrap"
          title={tier.roman ? `${opts.name}（${tier.num}阶）` : opts.name}
        >
          {opts.forceTransferSvg || (!opts.trapId && opts.name === '变形同构体') ? (
            <TransferEquipmentSvg itemKey={opts.name} size={iconSize} />
          ) : (
            <EquipIcon trapId={opts.trapId} name={opts.name} size={iconSize} />
          )}
          {tier.roman && (
            <span className={`d-hud-v2-eq-tier is-t${tier.num}`}>{tier.roman}</span>
          )}
        </span>
      );
    };

    const renderWaveForecast = (showAll = false) => {
      const sourceRows = showAll && allWaveRounds.length > 0
        ? allWaveRounds
            .filter(w => w.round >= spawnRound)
            .map(w => ({
              key: `full-w-${w.round}`,
              round: w.round,
              badgeText: w.round === spawnRound
                ? (spawnIsNext ? `下R${String(w.round).padStart(2, '0')}` : `本R${String(w.round).padStart(2, '0')}`)
                : `R${String(w.round).padStart(2, '0')}`,
              isCurrent: w.round === spawnRound,
              isBossWave: w.round >= 14 || bossRoundSet.has(w.round) || w.enemies.some(e => e.boss),
              enemies: w.enemies,
            }))
        : waveDisplayRows.slice(0, showAll ? waveDisplayRows.length : 2).map((w, idx) => ({
            key: w.key,
            round: w.round,
            badgeText: w.badgeText,
            isCurrent: idx === 0,
            isBossWave: w.isBossWave,
            enemies: w.enemies,
          }));

      if (sourceRows.length === 0) {
        if (!showAll) return null;
        return (
          <div className="d-hud-v2-empty">
            等待对局出怪数据接入 · 开局后自动同步全部波次敌情与 R14/R15 首领预告
          </div>
        );
      }

      const primaryBossInfo = parsed ? reportLeader(parsed, primaryBossRound) : null;
      const hiddenBossRoundNo = bossRounds.length > 1 ? bossRounds[1] : null;
      const hiddenBossInfo = parsed && hiddenBossRoundNo !== null ? reportLeader(parsed, hiddenBossRoundNo) : null;

      return (
        <div className="d-hud-v2-panel-box">
          <div className="d-hud-v2-sec-head">
            <span>{showAll ? '// 后续波次出怪预告（实时对局同步）' : '// 近两波敌情预警'}</span>
            <span>{spawnIsNext ? `下波 R${String(spawnRound).padStart(2, '0')}` : `本波 R${String(spawnRound).padStart(2, '0')}`}</span>
          </div>

          {showAll && (primaryBossInfo || hiddenBossInfo) && (
            <div className="d-hud-v2-boss-preview-bar">
              {primaryBossInfo && (
                <span className="d-hud-v2-boss-preview-chip">
                  <EnemyAvatar id={primaryBossInfo.id} size={18} />
                  <b>R{String(primaryBossRound).padStart(2, '0')} 首领</b>
                  <span>{primaryBossInfo.name}</span>
                </span>
              )}
              {hiddenBossInfo && hiddenBossRoundNo !== null && (
                <span className="d-hud-v2-boss-preview-chip is-hidden">
                  <EnemyAvatar id={hiddenBossRoundNo === 15 && hiddenBossInfo.rounds[15] ? `${hiddenBossInfo.id}_2` : hiddenBossInfo.id} size={18} />
                  <b>R{String(hiddenBossRoundNo).padStart(2, '0')} 隐藏首领</b>
                  <span>{hiddenBossInfo.name}</span>
                </span>
              )}
            </div>
          )}

          <div className={`d-hud-v2-wave-list${showAll ? ' is-full' : ''}`}>
            {sourceRows.map((w) => (
              <div
                key={w.key}
                className={`d-hud-v2-wave-row${w.isCurrent ? ' is-now' : ''}${w.isBossWave ? ' is-boss' : ''}`}
              >
                <span className={`d-hud-v2-wave-badge${w.isBossWave ? ' is-boss' : ''}`}>{w.badgeText}</span>
                <div className="d-hud-v2-wave-enemies">
                  {w.enemies.slice(0, showAll ? 8 : 5).map((sp) => (
                    <span
                      key={`${w.key}-${sp.id}-${sp.name}`}
                      className={`d-hud-v2-enemy-chip${sp.boss ? ' is-boss' : ''}`}
                    >
                      <EnemyAvatar id={sp.id} size={showAll ? 18 : 14} />
                      <span>{sp.name}</span>
                      {sp.count !== null && <b style={{ color: sp.boss ? '#fecdd3' : 'var(--hud2-accent)' }}>×{sp.count}</b>}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    };

    const renderTargetsSection = () => (
      <div className="d-hud-v2-targets" data-testid="hud-v2-targets-panel">
        <div className="d-hud-v2-targets-bar">
          <div className="d-hud-v2-targets-actions">
            {gameOverlayApi && !isOverlaySafeGpu && (
              <button
                type="button"
                className={`d-hud-v2-tool-btn${shopOverlayEnabled ? ' is-active' : ''}`}
                onClick={() => void gameOverlayApi.updatePrefs({ enabled: !shopOverlayEnabled })}
              >
                <Crosshair size={10} aria-hidden="true" />
                <span>{shopOverlayEnabled ? '描框已开' : '描框已关'}</span>
              </button>
            )}
            <button
              type="button"
              className="d-hud-v2-tool-btn"
              disabled={boardTrackableOps.length === 0}
              title={boardTrackableOps.length > 0 ? `一键追踪场上 ${boardTrackableOps.length} 名未精锐干员` : '进入对局且场上有未精锐干员时可用'}
              onClick={handleTrackBoardNonGolden}
            >
              <Zap size={10} aria-hidden="true" />
              <span>盯场上未精锐{boardTrackableOps.length > 0 ? ` (${boardTrackableOps.length})` : ''}</span>
            </button>
            <button
              type="button"
              className="d-hud-v2-tool-btn"
              title="恢复默认推荐目标并清空自定义屏蔽"
              onClick={handleResetTargetOverrides}
            >
              <RotateCcw size={10} aria-hidden="true" />
              <span>重置默认</span>
            </button>
          </div>
          <span className="d-hud-v2-targets-count">已生效 {resolvedShopTargets.length} 项</span>
        </div>

        <div className="d-hud-v2-targets-active">
          {resolvedShopTargets.length > 0 ? (
            resolvedShopTargets.map((entry) => {
              const av = entry.kind === 'operator' ? getPrimaryOperatorAvatar(normalizeOpName(entry.name)) : null;
              return (
                <span key={`tg-act-${entry.kind}-${entry.id}`} className={`d-hud-v2-target-pill is-${entry.mode}`}>
                  <button
                    type="button"
                    className="d-hud-v2-target-pill-main"
                    title="点击切换高亮优先级：追踪(青) → ★关键(金) → 卡普(紫)"
                    onClick={() => handleCycleTargetEntry(entry)}
                  >
                    {entry.kind === 'operator' ? (
                      av && <img src={av} alt="" className="d-hud-v2-target-pill-av" />
                    ) : (
                      <EquipIcon trapId={entry.id} name={entry.name} size={15} />
                    )}
                    <span className="d-hud-v2-target-pill-name">{entry.name}</span>
                    <em className="d-hud-v2-target-pill-mode">{HUD_TARGET_MODE_LABELS[entry.mode]}</em>
                  </button>
                  <button
                    type="button"
                    className="d-hud-v2-target-pill-del"
                    aria-label={`移除 ${entry.name}`}
                    onClick={() => handleRemoveTargetEntry(entry)}
                  >
                    ×
                  </button>
                </span>
              );
            })
          ) : (
            <span className="d-hud-v2-targets-hint">当前无生效描框目标，点击下方干员或装备快速加入</span>
          )}
        </div>

        <div className="d-hud-v2-targets-filter">
          <div className="d-hud-v2-seg-group" role="tablist" aria-label="预选分类">
            <button
              type="button"
              role="tab"
              aria-selected={targetCatalogKind === 'operator'}
              className={`d-hud-v2-seg-btn${targetCatalogKind === 'operator' ? ' is-active' : ''}`}
              onClick={() => setTargetCatalogKind('operator')}
            >
              干员
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={targetCatalogKind === 'equip'}
              className={`d-hud-v2-seg-btn${targetCatalogKind === 'equip' ? ' is-active' : ''}`}
              onClick={() => setTargetCatalogKind('equip')}
            >
              装备
            </button>
          </div>

          <div className="d-hud-v2-tier-pills">
            {[0, 1, 2, 3, 4, 5, 6].map((t) => (
              <button
                key={`tf-${t}`}
                type="button"
                className={`d-hud-v2-tier-pill${targetTierFilter === t ? ' is-active' : ''}`}
                onClick={() => setTargetTierFilter(t)}
              >
                {t === 0 ? '全' : `${t}阶`}
              </button>
            ))}
          </div>

          <input
            type="text"
            className="d-hud-v2-targets-search"
            value={targetSearch}
            onChange={(e) => setTargetSearch(e.target.value)}
            placeholder={targetCatalogKind === 'operator' ? '搜干员/拼音/外号…' : '搜装备名/盟约…'}
          />
        </div>

        <div className="d-hud-v2-targets-grid">
          {targetCatalogKind === 'operator' ? (
            filteredTargetOps.slice(0, 60).map((item) => {
              const mode = selectedTargetModeByKey.get(`operator:${item.id}`)
                ?? selectedTargetModeByKey.get(`operator:name:${normalizeOpName(item.name)}`)
                ?? null;
              const banned = isOperatorBlockedByBans(item.id, bannedCovSet, bannedOpSet, item.bonds);
              const cov = resolveOperatorCovenantCoverage(
                { id: item.id, charId: item.id, name: item.name, bonds: item.bonds },
                hudActiveCovenants,
                bannedCovSet,
                bannedOpSet,
                hudCovenantExcludedSet,
                banned,
              );
              const isCovSelected = !mode && !banned && cov.active;
              const av = getPrimaryOperatorAvatar(item.name);
              return (
                <button
                  key={`tgo-${item.id}`}
                  type="button"
                  className={`d-hud-v2-tg-card${mode ? ` is-sel is-${mode}` : isCovSelected ? ' is-sel is-covenant' : ''}${banned ? ' is-banned' : ''}`}
                  disabled={banned && !mode}
                  title={
                    isCovSelected
                      ? `${item.name}（${item.tier}阶 · 凑·${cov.covenant}）· 点击单独排除`
                      : `${item.name}（${item.tier}阶 · ${item.bonds.join('/') || '协防'}）${banned ? ' · 本局受限' : ''}`
                  }
                  onClick={() => handleToggleShopTargetOp(item)}
                >
                  <div className="d-hud-v2-tg-thumb">
                    {av ? <img src={av} alt={item.name} loading="lazy" decoding="async" /> : <span>{item.name.slice(0, 2)}</span>}
                    <span className={`d-hud-v2-eq-tier is-t${item.tier}`}>{item.tierRoman}</span>
                    {mode ? (
                      <span className={`d-hud-v2-tg-check is-${mode}`}>
                        {mode === 'key' ? '★' : mode === 'hold' ? '卡' : '✓'}
                      </span>
                    ) : isCovSelected ? (
                      <span className="d-hud-v2-tg-check is-covenant">盟</span>
                    ) : null}
                    {banned && <span className="d-hud-v2-tg-ban">禁</span>}
                  </div>
                  <span className="d-hud-v2-tg-name">{item.name}</span>
                </button>
              );
            })
          ) : (
            filteredTargetEquips.slice(0, 60).map((item) => {
              const mode = selectedTargetModeByKey.get(`equip:${item.id}`)
                ?? selectedTargetModeByKey.get(`equip:name:${cleanEquipName(item.name)}`)
                ?? null;
              return (
                <button
                  key={`tge-${item.id}`}
                  type="button"
                  className={`d-hud-v2-tg-card is-equip${mode ? ` is-sel is-${mode}` : ''}`}
                  title={`${item.name}（${item.tier}阶装备${item.giveBond ? ` · ${item.giveBond}` : ''}）`}
                  onClick={() => handleToggleShopTargetEquip(item)}
                >
                  <div className="d-hud-v2-tg-thumb is-equip">
                    <EquipIcon trapId={item.trapId} name={item.name} size={30} />
                    <span className={`d-hud-v2-eq-tier is-t${item.tier}`}>{item.tierRoman}</span>
                    {mode && (
                      <span className={`d-hud-v2-tg-check is-${mode}`}>
                        {mode === 'key' ? '★' : '✓'}
                      </span>
                    )}
                  </div>
                  <span className="d-hud-v2-tg-name">{item.name}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );

    const renderTrackedDeckBox = () => {
      if (!parsed?.deckPool || trackedOps.length === 0) return null;
      return (
        <div className="d-hud-v2-panel-box">
          <div className="d-hud-v2-sec-head">
            <span>// 牌池余量与单刷率 · {liveShopLevel}本</span>
            <span style={{ color: emptyAlertCount > 0 ? 'var(--hud2-danger)' : 'var(--hud2-muted)' }}>
              {emptyAlertCount > 0 ? `池空告警 ${emptyAlertCount}` : `单刷 ${parsed.deckPool.shopSlots[liveShopLevel]?.char ?? 4} 格`}
            </span>
          </div>
          <div className="d-hud-v2-deck-grid">
            {trackedOps.slice(0, 6).map((op) => {
              const odds = computeOperatorOdds(parsed.deckPool!, op, liveShopLevel);
              const isEmpty = odds.status === 'empty' || op.remaining === 0;
              return (
                <div key={`v2-dk-${op.charId}-${op.tier}`} className={`d-hud-v2-deck-cell${isEmpty ? ' is-empty' : ''}`}>
                  <CompactOperatorBadge charId={op.charId} name={op.name} size={16} />
                  <span className="d-hud-v2-deck-name">{op.name}</span>
                  <span className="d-hud-v2-deck-val">
                    余{op.remaining}/{op.totalCopies}
                    {odds.perRollProb > 0 ? ` · ${fmtHudPct(odds.perRollProb)}` : ''}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      );
    };

    const renderTelemSection = () => {
      const hasAnyBossData = bossTeamData.teamTotal > 0 || opRows.length > 0 || isRibbonBossRound;
      const activeSub: 'leak' | 'dps' = telemSubView === 'auto'
        ? ((isLiveBossRibbon || isRibbonBossRound || bossTeamData.teamTotal > 0 || opRows.length > 0) ? 'dps' : 'leak')
        : telemSubView;
      const maxSeatLeakMetric = Math.max(
        1,
        ...leakData.cards.map(c => Math.max(c.leaked, c.assisted)),
      );

      if (!parsed || (leakData.cards.length === 0 && bossTeamData.rows.length === 0)) {
        return (
          <div className="d-hud-v2-empty">
            等待实时对局信号接入 · 开局后自动同步 2×2 四席盟约漏兜与首领 DPS 榜单
          </div>
        );
      }

      return (
        <>
          <div className="d-hud-v2-sec-head">
            <div className="d-hud-v2-seg-group" role="tablist" aria-label="战况子视图">
              {!soloMode && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSub === 'leak'}
                  className={`d-hud-v2-seg-btn${activeSub === 'leak' ? ' is-active' : ''}`}
                  onClick={() => setTelemSubView('leak')}
                >
                  四席漏兜{leakData.totalLeaks > 0 ? ` · 漏${leakData.totalLeaks}` : ''}
                </button>
              )}
              {(hasAnyBossData || soloMode) && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSub === 'dps' || soloMode}
                  className={`d-hud-v2-seg-btn${(activeSub === 'dps' || soloMode) ? ' is-active' : ''}`}
                  onClick={() => setTelemSubView('dps')}
                >
                  首领 DPS
                </button>
              )}
            </div>

            {activeSub === 'leak' && !soloMode ? (
              <div className="d-hud-v2-seg-group">
                <button
                  type="button"
                  className={`d-hud-v2-seg-btn${leakCumulative ? ' is-active' : ''}`}
                  onClick={() => setLeakCumulative(true)}
                >
                  累计
                </button>
                <button
                  type="button"
                  className={`d-hud-v2-seg-btn${!leakCumulative ? ' is-active' : ''}`}
                  onClick={() => { setLeakCumulative(false); setLeakSelectedRound(roundNo); }}
                >
                  单回合 R{String(leakSelectedRound).padStart(2, '0')}
                </button>
              </div>
            ) : (!soloMode && opRows.length > 0 && bossTeamData.teamTotal > 0) ? (
              <div className="d-hud-v2-seg-group">
                <button
                  type="button"
                  className={`d-hud-v2-seg-btn${effectiveDpsSub === 'team' ? ' is-active' : ''}`}
                  onClick={() => setDpsSub('team')}
                >
                  4人战况
                </button>
                <button
                  type="button"
                  className={`d-hud-v2-seg-btn${effectiveDpsSub === 'ops' ? ' is-active' : ''}`}
                  onClick={() => setDpsSub('ops')}
                >
                  单卡榜
                </button>
              </div>
            ) : null}
          </div>

          {activeSub === 'leak' && !soloMode ? (
            <>
              <div className="d-hud-v2-leak-grid">
                {leakData.cards.map((card) => {
                  const assistPct = card.assisted > 0 ? Math.min(100, Math.max(12, (card.assisted / maxSeatLeakMetric) * 100)) : 0;
                  const leakPct = card.leaked > 0 ? Math.min(100, Math.max(14, (card.leaked / maxSeatLeakMetric) * 100)) : 0;
                  return (
                    <div
                      key={`v2-lk-card-${card.seat}`}
                      className={`d-hud-v2-seat-card${card.isSelf ? ' is-self' : ''}${card.eliminated ? ' is-ko' : ''}`}
                    >
                      <div className="d-hud-v2-seat-head">
                        <span className="d-hud-v2-seat-title">
                          <b>{card.seat}席</b>
                          {card.isSelf && <em className="d-hud-v2-self-tag">我</em>}
                          <span className="d-hud-v2-seat-name">{card.label}</span>
                        </span>
                        {card.eliminated ? (
                          <span className="d-hud-v2-ko-tag">
                            {card.elimRound ? `R${card.elimRound}已淘汰` : '已淘汰'}
                          </span>
                        ) : card.hp !== undefined ? (
                          <span className={`d-hud-v2-hp-tag${card.hp <= 5 ? ' is-low' : ''}`}>♥ {card.hp}</span>
                        ) : null}
                      </div>

                      {card.bonds.shown.length > 0 && (
                        <div className="d-hud-v2-seat-bonds">
                          {card.bonds.shown.map((b) => {
                            const slug = resolveCovenantBondSlug(b.name);
                            return (
                              <span
                                key={`${card.seat}-${b.name}`}
                                className={`d-hud-v2-mini-bond${b.active ? ' is-on' : ''}`}
                                title={formatCovenantChipTitle(b)}
                              >
                                {!isLiteBrand && slug && <img src={`/assets/bonds/${slug}.png`} alt="" />}
                                <span>{formatCovenantChipLabel(b, 'compact')}</span>
                              </span>
                            );
                          })}
                          {card.bonds.hiddenCount > 0 && (
                            <span className="d-hud-v2-mini-bond">+{card.bonds.hiddenCount}</span>
                          )}
                        </div>
                      )}

                      {!card.eliminated ? (
                        <div className="d-hud-v2-seat-bars">
                          <div className="d-hud-v2-bar-line">
                            <span className="d-hud-v2-bar-lbl">兜</span>
                            <div className="d-hud-v2-meter">
                              <div className="d-hud-v2-fill" style={{ width: `${assistPct}%`, background: 'var(--hud2-ok)' }} />
                            </div>
                            <span className="d-hud-v2-bar-num" style={{ color: card.assisted > 0 ? 'var(--hud2-ok)' : 'var(--hud2-muted)' }}>
                              {card.assisted > 0 ? `+${card.assisted}` : card.assistKnown ? '0' : '—'}
                            </span>
                          </div>
                          <div className="d-hud-v2-bar-line">
                            <span className="d-hud-v2-bar-lbl">漏</span>
                            <div className="d-hud-v2-meter">
                              <div className="d-hud-v2-fill" style={{ width: `${leakPct}%`, background: card.escaped > 0 ? 'var(--hud2-danger)' : 'var(--hud2-warn)' }} />
                            </div>
                            <span className="d-hud-v2-bar-num" style={{ color: card.escaped > 0 ? '#fda4af' : card.leaked > 0 ? 'var(--hud2-warn)' : 'var(--hud2-muted)' }}>
                              {card.leaked > 0 ? `-${card.leaked}${card.escaped > 0 ? ` (逃${card.escaped})` : ''}` : card.leakKnown ? '0' : '—'}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="d-hud-v2-seat-ko-foot">
                          历史累计：{card.leaked > 0 ? `漏-${card.leaked}` : card.leakKnown ? '0漏' : '漏—'} · {card.assisted > 0 ? `兜+${card.assisted}` : card.assistKnown ? '0兜' : '兜—'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {leakData.enemies.length > 0 && (
                <div className="d-hud-v2-leak-enemies">
                  <span className="d-hud-v2-leak-enemies-lbl">
                    {leakCumulative ? `高漏怪种 (${leakData.totalLeaks})` : `R${String(leakSelectedRound).padStart(2, '0')} 漏怪`}
                  </span>
                  <div className="d-hud-v2-wave-enemies">
                    {leakData.enemies.slice(0, 5).map(e => (
                      <span key={e.id} className="d-hud-v2-enemy-chip">
                        <EnemyAvatar id={e.id} size={14} />
                        <span>{e.name.slice(0, 6)}</span>
                        <b style={{ color: '#fda4af' }}>×{e.count}</b>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Boss HP Header Bar */}
              <div className="d-hud-v2-boss-banner">
                {bossTeamData.bossEnemyId && <EnemyAvatar id={bossTeamData.bossEnemyId} size={20} />}
                <div className="d-hud-v2-boss-hp-track">
                  {(bossTeamData.hpPct !== null && bossTeamData.hpPct > 0) ? (
                    <div className="d-hud-v2-boss-hp-fill" style={{ width: `${bossTeamData.hpPct}%` }} />
                  ) : (!bossTeamData.defeated && bossTeamData.estRemainPct !== null && bossTeamData.estRemainPct > 0) ? (
                    <div className="d-hud-v2-boss-hp-fill" style={{ width: `${bossTeamData.estRemainPct}%` }} />
                  ) : null}
                  <span className="d-hud-v2-boss-hp-left">
                    {bossTeamData.defeated
                      ? `${bossTeamData.bossName} · 已击破`
                      : bossTeamData.hpPct !== null
                        ? `${bossTeamData.bossName} · HP ${bossTeamData.hpPct}%${bossTeamData.countdownSec !== null ? ` · 剩${Math.ceil(bossTeamData.countdownSec)}s` : ''}`
                        : `${bossTeamData.bossName || '首领伤害实时监测'}${bossTeamData.countdownSec !== null ? ` · 剩${Math.ceil(bossTeamData.countdownSec)}s` : ''}`}
                  </span>
                  <span className="d-hud-v2-boss-hp-right">
                    {bossTeamData.teamTotal > 0
                      ? `${soloMode ? '总伤' : '全队总伤'} ${formatHudCnNumber(bossTeamData.teamTotal)}${bossTeamData.teamDps ? ` · ${formatTelemetryRate(bossTeamData.teamDps)}` : ''}`
                      : liveTelemetryTotal > 0
                        ? `实时总伤 ${formatHudCnNumber(liveTelemetryTotal)}`
                        : '等待首领交战数据'}
                  </span>
                </div>
              </div>

              {(!soloMode && effectiveDpsSub === 'team' && bossTeamData.rows.length > 0) ? (
                <div className="d-hud-v2-dps-list">
                  {bossTeamData.rows.map((row) => {
                    const isKo = Boolean(
                      row.eliminated
                      || (parsed && (parsed.eliminated[row.seat] !== undefined || (parsed.hp[row.seat] !== undefined && parsed.hp[row.seat] <= 0))),
                    );
                    const hasResidualCap = !isKo && row.residualKind === 'cap' && row.residualValue !== null && row.residualValue !== undefined && row.residualValue > 0;
                    const capPct = hasResidualCap
                      ? computeFlooredBossHpPct(row.residualValue!, bossTeamData.bossMaxHp)
                      : null;
                    const seatColor = resolveSeatChartColor(chart, row.seat, row.isSelf);
                    const displayPct = Math.max(0, Math.min(100, Math.floor(row.displayPct)));
                    const isLowerBound = Boolean(row.isLowerBound);
                    const below20 = !isKo && !hasResidualCap && !soloMode && row.damage > 0 && displayPct > 0 && displayPct < 20;
                    const pct = !isKo && row.damage > 0 && maxTeamDamage > 0
                      ? Math.min(100, Math.max(5, (row.damage / maxTeamDamage) * 100))
                      : (!isKo ? 0 : (row.damage > 0 && maxTeamDamage > 0 ? Math.min(100, Math.max(4, (row.damage / maxTeamDamage) * 100)) : 0));
                    const lk = leakData.cards.find(c => c.seat === row.seat);
                    const belowThreshold = hasResidualCap
                      ? false
                      : isBossSeatBelowThreshold({
                          ko: isKo,
                          damage: row.damage,
                          teamTotal: bossTeamData.teamTotal,
                          bossStatus: bossRound?.bossStatus,
                          isBossActive: isLiveBossRibbon && (bossTeamData.teamTotal > 0 || bossRound?.bossStatus === 'combat' || livePhaseLower === 'boss'),
                        });
                    return (
                      <div key={`v2-dps-seat-${row.seat}`} className={`d-hud-v2-dps-row${isKo ? ' is-ko' : ''}`}>
                        {pct > 0 && (
                          <div
                            className="d-hud-v2-dps-bgfill"
                            style={{ width: `${pct}%`, background: hudBarFill(seatColor, hudTheme.trackBg), borderBottom: `2px solid ${seatColor}` }}
                          />
                        )}
                        <span className="d-hud-v2-dps-rank">{isKo ? 'KO' : `#${row.rank}`}</span>
                        {row.isSelf && <em className="d-hud-v2-self-tag">我</em>}
                        <span className="d-hud-v2-dps-name">{row.seat}席 · {row.label}</span>
                        {isKo && <span className="d-hud-v2-ko-tag">已淘汰</span>}
                        {lk && (lk.leaked > 0 || lk.assisted > 0) && (
                          <span className="d-hud-v2-dps-lk" style={{ color: lk.leaked > 0 ? '#fda4af' : '#6ee7b7' }}>
                            {lk.leaked > 0 ? `漏-${lk.leaked}` : `兜+${lk.assisted}`}
                          </span>
                        )}
                        {belowThreshold ? (
                          <span className="d-hud-v2-dps-threshold">{HUD_BOSS_BELOW_THRESHOLD_TEXT}</span>
                        ) : (isKo && row.damage <= 0) ? (
                          <span className="d-hud-v2-dps-threshold is-ko">—</span>
                        ) : hasResidualCap ? (
                          <>
                            <b className="d-hud-v2-dps-num" style={{ color: 'var(--hud2-muted)' }}>
                              ≤{formatHudCnNumber(row.residualValue!)}
                            </b>
                            <span className="d-hud-v2-dps-pct" style={{ color: 'var(--hud2-muted)' }}>
                              {bossTeamData.bossMaxHp && capPct !== null ? `≤${capPct}%` : '上限'}
                            </span>
                          </>
                        ) : (
                          <>
                            <b className="d-hud-v2-dps-num" style={{ color: row.damage > 0 ? '#f8fafc' : 'var(--hud2-muted)' }}>
                              {row.damage > 0 ? `${row.residualKind === 'exact' ? '≈' : isLowerBound ? '≥' : ''}${formatHudCnNumber(row.damage)}` : '待交战'}
                            </b>
                            <span
                              className="d-hud-v2-dps-pct"
                              data-below-20={below20 ? '1' : undefined}
                              style={below20 ? { color: hudTheme.warn } : undefined}
                            >
                              {row.damage > 0 ? `${isLowerBound ? '≥' : ''}${displayPct}%` : '—'}
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : opRows.length > 0 ? (
                <div className="d-hud-v2-dps-list">
                  {opRows.slice(0, 6).map((op, idx) => {
                    const barColor = op.seat ? resolveSeatChartColor(chart, op.seat, Boolean(op.isSelf)) : chart.series[idx % chart.series.length];
                    const pct = Math.min(100, Math.max(5, (op.damage / maxOpDamage) * 100));
                    return (
                      <div key={`v2-opdps-${op.key}`} className="d-hud-v2-dps-row">
                        <div
                          className="d-hud-v2-dps-bgfill"
                          style={{ width: `${pct}%`, background: hudBarFill(barColor, hudTheme.trackBg), borderBottom: `2px solid ${barColor}` }}
                        />
                        <span className="d-hud-v2-dps-rank">#{idx + 1}</span>
                        <CompactOperatorBadge charId={op.charId} name={op.name} size={17} />
                        <span className="d-hud-v2-dps-name">
                          {op.name}
                          {op.owner && <small> · {op.owner}</small>}
                        </span>
                        <b className="d-hud-v2-dps-num">{formatHudCnNumber(op.damage)}</b>
                        <span className="d-hud-v2-dps-pct">
                          {op.dps ? formatTelemetryRate(op.dps) : `${(op.share * 100).toFixed(0)}%`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="d-hud-v2-empty">尚未进入 R14+ 首领交战，可点击左上切换「四席漏兜」查看道中战况</div>
              )}
            </>
          )}
        </>
      );
    };

    const renderStacksSection = () => {
      if (!activeStackCurve) {
        return (
          <div className="d-hud-v2-empty d-hud-v2-stacks-empty" data-testid="hud-v2-stacks-empty">
            // 暂无盟约叠层采样 · 进入战斗触发叠层后实时绘制
          </div>
        );
      }

      const series = activeStackCurve.series.length > 0
        ? activeStackCurve.series
        : [{
            round: Math.max(1, roundNo),
            base: activeStackCurve.currentBase,
            temp: activeStackCurve.currentTemp,
            total: activeStackCurve.currentTotal,
            delta: activeStackCurve.peakDelta,
          }];

      const firstRound = series[0]?.round ?? 1;
      const lastRound = series[series.length - 1]?.round ?? firstRound;
      const topGen = activeStackCurve.generators[0] ?? null;

      const W = isLiteBrand ? 504 : 604;
      const H = 148;
      const padL = 36;
      const padR = 14;
      const padT = 12;
      const padB = 22;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const baselineY = padT + plotH;

      const maxDataY = Math.max(
        1,
        ...series.map(pt => (showTempEnvelope ? Math.max(pt.total, pt.base) : pt.base)),
      );
      const rawTicks = niceTicks(maxDataY, 4).ticks.map((v: number) => Math.max(0, Math.round(v)));
      const yTicks: number[] = Array.from(new Set(rawTicks)).sort((a, b) => a - b);
      if (yTicks.length === 0 || yTicks[0] !== 0) yTicks.unshift(0);
      if (yTicks[yTicks.length - 1] < maxDataY) yTicks.push(Math.ceil(maxDataY));
      const yMax = Math.max(1, yTicks[yTicks.length - 1]);

      const xForIndex = (idx: number) =>
        series.length <= 1 ? padL + plotW * 0.5 : padL + (idx / (series.length - 1)) * plotW;
      const yForVal = (val: number) =>
        baselineY - (Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

      const basePts = series.map((pt, idx) => ({ x: xForIndex(idx), y: yForVal(pt.base) }));
      const totalPts = series.map((pt, idx) => ({ x: xForIndex(idx), y: yForVal(pt.total) }));

      const baseLinePath = buildSmoothSplinePath(basePts);
      const totalLinePath = buildSmoothSplinePath(totalPts);
      const closeArea = (linePath: string, pts: Array<{ x: number; y: number }>) => {
        if (!linePath || pts.length < 2) return '';
        const first = pts[0];
        const last = pts[pts.length - 1];
        return `${linePath} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
      };
      const baseAreaPath = closeArea(baseLinePath, basePts);
      const totalAreaPath = closeArea(totalLinePath, totalPts);

      const activeRoundTarget = hoveredStackRound ?? pinnedStackRound;
      const activeIdx = activeRoundTarget !== null
        ? Math.max(0, series.findIndex(pt => pt.round === activeRoundTarget))
        : series.length - 1;
      const readoutPt = series[activeIdx] ?? series[series.length - 1];
      const readoutX = xForIndex(activeIdx);

      const xTickStep = series.length > 10 ? 2 : 1;
      const envGradId = `hud-stack-env-${stacksGradUid}`;
      const baseGradId = `hud-stack-base-${stacksGradUid}`;
      const topGenerators = activeStackCurve.generators.slice(0, 4);
      const maxGenShare = Math.max(1, ...topGenerators.map(g => g.sharePct || g.totalAdded));

      return (
        <div className="d-hud-v2-stacks" data-testid="hud-v2-stacks-panel">
          <div className="d-hud-v2-stacks-head">
            <div className="d-hud-v2-stacks-chips" role="tablist" aria-label="盟约叠层切换">
              {bondStackCurves.map((curve) => {
                const isSel = curve.bondId === activeStackCurve.bondId;
                return (
                  <button
                    key={curve.bondId}
                    type="button"
                    role="tab"
                    aria-selected={isSel}
                    className={`d-hud-v2-stack-chip${isSel ? ' is-active' : ''}`}
                    onClick={() => setSelectedStackBondId(curve.bondId)}
                  >
                    <span>{curve.name}</span>
                    <b>{curve.currentTotal}</b>
                  </button>
                );
              })}
            </div>
            <label className="d-hud-v2-stacks-toggle">
              <input
                type="checkbox"
                checked={showTempEnvelope}
                onChange={(e) => setShowTempEnvelope(e.target.checked)}
              />
              <span>显示临时层包络</span>
            </label>
          </div>

          <div className="d-hud-v2-stacks-kpis">
            <div className="d-hud-v2-stack-kpi">
              <span className="d-hud-v2-stack-kpi-lbl">当前总层</span>
              <strong className="d-hud-v2-stack-kpi-val" style={{ color: chart.blue }}>
                {activeStackCurve.currentTotal}
              </strong>
              <small className="d-hud-v2-stack-kpi-sub">
                永久 {activeStackCurve.currentBase} + 临时 {activeStackCurve.currentTemp}
              </small>
            </div>
            <div className="d-hud-v2-stack-kpi">
              <span className="d-hud-v2-stack-kpi-lbl">单回合峰值净增</span>
              <strong className="d-hud-v2-stack-kpi-val" style={{ color: chart.ochreBright }}>
                {activeStackCurve.peakDelta > 0 ? `+${activeStackCurve.peakDelta}` : '—'}
              </strong>
              <small className="d-hud-v2-stack-kpi-sub">
                {activeStackCurve.peakDelta > 0 && activeStackCurve.peakDeltaRound > 0
                  ? `R${String(activeStackCurve.peakDeltaRound).padStart(2, '0')}`
                  : '—'}
              </small>
            </div>
            <div className="d-hud-v2-stack-kpi">
              <span className="d-hud-v2-stack-kpi-lbl">头号产层发动机</span>
              <strong
                className="d-hud-v2-stack-kpi-val is-text"
                title={topGen ? `${topGen.name} · ${topGen.sharePct}%` : '回合结算驱动'}
              >
                {topGen ? `${topGen.name} · ${topGen.sharePct}%` : '回合结算驱动'}
              </strong>
              <small className="d-hud-v2-stack-kpi-sub">
                {topGen
                  ? `+${topGen.permAdded}永${topGen.tempAdded > 0 ? ` / +${topGen.tempAdded}临` : ''}`
                  : '备战/结算自动累计'}
              </small>
            </div>
            <div className="d-hud-v2-stack-kpi">
              <span className="d-hud-v2-stack-kpi-lbl">采样回合区间</span>
              <strong className="d-hud-v2-stack-kpi-val">
                R{String(firstRound).padStart(2, '0')}–R{String(lastRound).padStart(2, '0')}
              </strong>
              <small className="d-hud-v2-stack-kpi-sub">{series.length} 回合</small>
            </div>
          </div>

          <div className="d-hud-v2-stacks-chart-box">
            <svg
              className="d-hud-v2-stacks-svg"
              viewBox={`0 0 ${W} ${H}`}
              width="100%"
              height={H}
              role="img"
              aria-label={`${activeStackCurve.name} 叠层趋势图`}
            >
              <defs>
                <linearGradient id={envGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chart.ochre} stopOpacity={0.22} />
                  <stop offset="58%" stopColor={chart.ochre} stopOpacity={0.08} />
                  <stop offset="100%" stopColor={chart.ochre} stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id={baseGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={chart.blue} stopOpacity={0.54} />
                  <stop offset="55%" stopColor={chart.blue} stopOpacity={0.24} />
                  <stop offset="100%" stopColor={chart.blue} stopOpacity={0.03} />
                </linearGradient>
              </defs>

              {yTicks.map((tick) => {
                const ty = yForVal(tick);
                return (
                  <g key={`yt-${tick}`}>
                    <line
                      x1={padL}
                      y1={ty}
                      x2={W - padR}
                      y2={ty}
                      stroke={tick === 0 ? chart.axisLine : chart.gridLine}
                      strokeWidth={tick === 0 ? 1 : 0.75}
                    />
                    <text
                      x={padL - 5}
                      y={ty + 3}
                      textAnchor="end"
                      fill={chart.labelMuted}
                      fontSize={9.5}
                      fontFamily={PRTS_FONT_NUM}
                    >
                      {formatAxisNumber(tick)}
                    </text>
                  </g>
                );
              })}

              {showTempEnvelope && totalAreaPath && (
                <path d={totalAreaPath} fill={`url(#${envGradId})`} />
              )}
              {showTempEnvelope && totalLinePath && (
                <path
                  d={totalLinePath}
                  fill="none"
                  stroke={chart.ochre}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              )}

              {baseAreaPath && <path d={baseAreaPath} fill={`url(#${baseGradId})`} />}
              {baseLinePath && (
                <path
                  d={baseLinePath}
                  fill="none"
                  stroke={chart.blue}
                  strokeWidth={2}
                />
              )}

              <line
                x1={readoutX}
                y1={padT}
                x2={readoutX}
                y2={baselineY}
                stroke={chart.axisLine}
                strokeWidth={1}
                strokeDasharray="2 2"
              />

              {series.map((pt, idx) => {
                const isSelectedPt = idx === activeIdx;
                const bp = basePts[idx];
                const tp = totalPts[idx];
                const colWidth = series.length <= 1 ? plotW : plotW / Math.max(1, series.length - 1);
                const hitX = Math.max(padL, bp.x - colWidth / 2);
                const hitW = Math.min(W - padR - hitX, colWidth);
                const showXLabel = idx === 0 || idx === series.length - 1 || idx % xTickStep === 0;
                return (
                  <g key={`sp-${pt.round}`}>
                    {showXLabel && (
                      <text
                        x={bp.x}
                        y={H - 5}
                        textAnchor="middle"
                        fill={isSelectedPt ? chart.labelStrong : chart.labelMuted}
                        fontSize={9.5}
                        fontWeight={isSelectedPt ? 700 : 500}
                        fontFamily={PRTS_FONT_NUM}
                      >
                        R{String(pt.round).padStart(2, '0')}
                      </text>
                    )}
                    {showTempEnvelope && pt.temp > 0 && (
                      <circle
                        cx={tp.x}
                        cy={tp.y}
                        r={isSelectedPt ? 3 : 1.9}
                        fill={chart.ochre}
                        stroke={chart.plotBg}
                        strokeWidth={1}
                      />
                    )}
                    <circle
                      cx={bp.x}
                      cy={bp.y}
                      r={isSelectedPt ? 3.4 : 2.1}
                      fill={chart.blue}
                      stroke={chart.plotBg}
                      strokeWidth={1}
                    />
                    <rect
                      x={hitX}
                      y={padT}
                      width={Math.max(8, hitW)}
                      height={plotH}
                      fill="transparent"
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => setHoveredStackRound(pt.round)}
                      onMouseLeave={() => setHoveredStackRound(null)}
                      onClick={() => setPinnedStackRound(prev => (prev === pt.round ? null : pt.round))}
                    />
                  </g>
                );
              })}
            </svg>

            <div className="d-hud-v2-stacks-readout" data-testid="hud-v2-stacks-readout">
              <span>
                R{String(readoutPt.round).padStart(2, '0')} · 总计 {readoutPt.total} 层（永久 {readoutPt.base} / 临时 {readoutPt.temp}） · 本回合净增{' '}
                {readoutPt.delta >= 0 ? `+${readoutPt.delta}` : readoutPt.delta}
              </span>
              <span className="d-hud-v2-stacks-legend">
                <i style={{ background: chart.blue }} />永久层
                {showTempEnvelope && (
                  <>
                    <i className="is-dashed" style={{ borderColor: chart.ochre }} />含临时包络
                  </>
                )}
              </span>
            </div>
          </div>

          <div className="d-hud-v2-panel-box">
            <div className="d-hud-v2-sec-head">
              <span>// 本机产层发动机 TOP 4（本机实测归因）</span>
              <span>{topGenerators.length > 0 ? `共 ${activeStackCurve.generators.length} 个来源` : '回合结算驱动'}</span>
            </div>
            {topGenerators.length > 0 ? (
              <div className="d-hud-v2-stacks-gens">
                {topGenerators.map((gen) => {
                  const barPct = Math.max(8, Math.min(100, ((gen.sharePct || gen.totalAdded) / maxGenShare) * 100));
                  return (
                    <div key={`gen-${gen.charId || gen.name}`} className="d-hud-v2-stack-gen-row">
                      <span className="d-hud-v2-stack-gen-ico">
                        {gen.isEquip ? (
                          <EquipIcon trapId={gen.charId} name={gen.name} size={18} />
                        ) : (
                          <CompactOperatorBadge charId={gen.charId} name={gen.name} size={18} />
                        )}
                      </span>
                      <div className="d-hud-v2-stack-gen-main">
                        <div className="d-hud-v2-stack-gen-top">
                          <span className="d-hud-v2-stack-gen-name" title={gen.name}>{gen.name}</span>
                          <span className="d-hud-v2-stack-gen-num">
                            +{gen.permAdded}永{gen.tempAdded > 0 ? ` / +${gen.tempAdded}临` : ''} · {gen.sharePct}%
                          </span>
                        </div>
                        <div className="d-hud-v2-meter">
                          <div className="d-hud-v2-fill" style={{ width: `${barPct.toFixed(1)}%`, background: chart.blue }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="d-hud-v2-stacks-settle-note">
                本盟约层数由备战/回合结算自动增长，无战斗内干员独立触发帧
              </div>
            )}
          </div>
        </div>
      );
    };

    const primaryRoundDirective = activeRibbonComp
      ? (activeCompPace?.currentAction || state.guide.paceTip || activeRibbonComp.strategistTip || '按当前商店等级稳步搜核心牌')
      : '';
    const secondaryPhaseNote = (() => {
      const raw = activeCompPhase?.keyActions[0] || '';
      if (!raw) return '';
      const cleanA = stripDerivedPrefix(primaryRoundDirective).replace(/\s+/g, '');
      const cleanB = stripDerivedPrefix(raw).replace(/\s+/g, '');
      if (!cleanB || cleanA.includes(cleanB.slice(0, 10)) || cleanB.includes(cleanA.slice(0, 10))) return '';
      return raw;
    })();

    const showPrepSoloChip = Boolean(
      prepReadyState
      && prepReadyState.soloBottleneckSeat !== null
      && !isLiveBossRibbon
      && !isLiveCombatLeakRibbon,
    );
    const hasPoolAlertConcurrency = deckPoolAlerts.length > 0 && (showPrepSoloChip || prepReminders.length > 0);
    const showCompTitleInRibbon = !isLiteBrand && !hasPoolAlertConcurrency;
    const isGuideLockedBody = !isLiteBrand
      && Boolean(activeRibbonComp)
      && (effectiveTabV2 === 'global' || effectiveTabV2 === 'round' || effectiveTabV2 === 'equip');
    const stepGuideFontPxOnce = (delta: number) => {
      if (isUiLocked) return;
      setGuideFontPx((prev) => {
        const next = stepHudV2GuideFontPx(prev, delta);
        if (next === prev) {
          stopGuideFontHold();
          return prev;
        }
        if (!previewState) writeHudV2GuideFontPx(next);
        return next;
      });
    };
    const handleGuideFontPointerDown = (delta: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (isUiLocked) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((delta < 0 && guideFontPx <= HUD_V2_GUIDE_FONT_MIN_PX) || (delta > 0 && guideFontPx >= HUD_V2_GUIDE_FONT_MAX_PX)) {
        return;
      }
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore synthetic pointer events without active pointerId
      }
      stopGuideFontHold();
      guideFontPointerHandledRef.current = true;
      stepGuideFontPxOnce(delta);
      guideFontHoldDelayRef.current = window.setTimeout(() => {
        guideFontHoldDelayRef.current = null;
        guideFontHoldIntervalRef.current = window.setInterval(() => {
          stepGuideFontPxOnce(delta);
        }, HUD_V2_GUIDE_HOLD_INTERVAL_MS);
      }, HUD_V2_GUIDE_HOLD_DELAY_MS);
    };
    const handleGuideFontClick = (delta: number) => () => {
      if (guideFontPointerHandledRef.current) {
        guideFontPointerHandledRef.current = false;
        return;
      }
      stepGuideFontPxOnce(delta);
    };
    const handleResetGuideFontPx = () => {
      if (isUiLocked) return;
      stopGuideFontHold();
      setGuideFontPx(() => {
        if (!previewState) writeHudV2GuideFontPx(HUD_V2_GUIDE_FONT_DEFAULT_PX);
        return HUD_V2_GUIDE_FONT_DEFAULT_PX;
      });
    };
    const renderGuideFontStepper = (scopeTestId: string) => (
      <div
        className="d-hud-v2-font-ctrl"
        role="group"
        aria-label="攻略文本字号调节"
        data-testid={scopeTestId}
      >
        <button
          type="button"
          className="d-hud-v2-font-btn"
          data-testid={`${scopeTestId}-dec`}
          disabled={guideFontPx <= HUD_V2_GUIDE_FONT_MIN_PX}
          title={`缩小字号（最小 ${HUD_V2_GUIDE_FONT_MIN_PX}px，支持长按连调）`}
          aria-label="缩小字号"
          onPointerDown={handleGuideFontPointerDown(-HUD_V2_GUIDE_FONT_STEP_PX)}
          onPointerUp={stopGuideFontHold}
          onPointerCancel={stopGuideFontHold}
          onLostPointerCapture={stopGuideFontHold}
          onClick={handleGuideFontClick(-HUD_V2_GUIDE_FONT_STEP_PX)}
        >
          A-
        </button>
        <button
          type="button"
          className="d-hud-v2-font-val"
          data-testid={`${scopeTestId}-val`}
          title={`当前 ${guideFontPx}px（已自动记忆，点击恢复默认 ${HUD_V2_GUIDE_FONT_DEFAULT_PX}px）`}
          onClick={handleResetGuideFontPx}
        >
          {guideFontPx}px
        </button>
        <button
          type="button"
          className="d-hud-v2-font-btn"
          data-testid={`${scopeTestId}-inc`}
          disabled={guideFontPx >= HUD_V2_GUIDE_FONT_MAX_PX}
          title={`放大字号（最大 ${HUD_V2_GUIDE_FONT_MAX_PX}px，支持长按连调）`}
          aria-label="放大字号"
          onPointerDown={handleGuideFontPointerDown(HUD_V2_GUIDE_FONT_STEP_PX)}
          onPointerUp={stopGuideFontHold}
          onPointerCancel={stopGuideFontHold}
          onLostPointerCapture={stopGuideFontHold}
          onClick={handleGuideFontClick(HUD_V2_GUIDE_FONT_STEP_PX)}
        >
          A+
        </button>
      </div>
    );

    return (
      <div
        className="d-hud-v2-root"
        data-hud-version="v2"
        data-theme={themeId}
        data-brand={isLiteBrand ? 'lite' : 'full'}
        data-dock={dock}
        style={{
          '--hud2-guide-fs': `${guideFontPx}px`,
          '--hud2-guide-op-fs': `${Math.max(10, guideFontPx - 1)}px`,
          '--hud2-guide-op-name-fs': `${Math.max(10.5, guideFontPx - 0.5)}px`,
        } as React.CSSProperties}
      >
        {/* Unified PRTS Tactical HUD Terminal Shell (Compact Ribbon when collapsed, Full-Width Flush Panel when expanded) */}
        <div
          ref={shellRef}
          className={`d-hud-v2-shell${ribbonExpanded ? ' is-expanded' : ''}${isGhostDrag ? ' is-ghost-drag' : ''}`}
        >
          {/* Unified Top Header / Collapsed Top-Edge Ribbon (Draggable with Auto Position Memory) */}
          <div
            ref={ribbonRef}
            className={`d-hud-v2-ribbon${isGhostDrag ? ' is-ghost-drag' : ''}${isLiveBossRibbon ? ' is-boss-live' : ''}`}
            data-testid="hud-v2-ribbon"
            data-dock={dock}
            data-stage={isLiveBossRibbon ? 'boss' : isLiveCombatLeakRibbon ? 'combat' : 'prep'}
          >
            <span className="d-hud-v2-brand" title="按住此处或标题栏拖动位置（自动记忆）">
              <span className="d-hud-v2-grip" aria-hidden="true">⋮⋮</span>
              <span>{isLiteBrand ? 'LITE' : 'PRTS'}</span>
            </span>
            <span className={`d-hud-v2-round-step${isRibbonBossRound ? ' is-boss' : ''}`} data-testid="hud-v2-round-badge">
              <span>{ribbonRoundLabel}</span>
            </span>

            {!ribbonExpanded && isLiveBossRibbon ? (
              <button
                type="button"
                className="d-hud-v2-boss-ticker"
                data-testid="hud-v2-boss-ticker"
                title="点击直达首领 DPS 与四席战况详情"
                onClick={() => {
                  setRibbonTab('telem');
                  setTelemSubView('dps');
                  setRibbonExpandedAnimated(true);
                }}
              >
                {bossTeamData.bossEnemyId && (
                  <span className="d-hud-v2-boss-ico" aria-hidden="true">
                    <EnemyAvatar id={bossTeamData.bossEnemyId} size={16} />
                  </span>
                )}
                <span className="d-hud-v2-boss-name">{bossTeamData.bossName || '首领攻坚'}</span>
                {bossTeamData.defeated ? (
                  <span className="d-hud-v2-boss-hp is-ok">已击破</span>
                ) : bossTeamData.hpPct !== null ? (
                  <span className="d-hud-v2-boss-hp">HP {bossTeamData.hpPct}%</span>
                ) : null}
                {(bossTeamData.teamTotal > 0 || liveTelemetryTotal > 0) ? (
                  <>
                    <span className="d-hud-v2-boss-dmg">
                      总伤 {formatHudCnNumber(bossTeamData.teamTotal || liveTelemetryTotal)}
                      {bossTeamData.teamDps ? (
                        <span className="d-hud-v2-boss-dps"> · {formatTelemetryRate(bossTeamData.teamDps)}</span>
                      ) : null}
                    </span>
                    {(() => {
                      const selfBoss = bossTeamData.rows.find(r => r.isSelf);
                      if (!selfBoss || soloMode) return null;
                      if (selfBoss.damage > 0) {
                        const selfPct = Math.max(0, Math.min(100, Math.floor(selfBoss.displayPct)));
                        return (
                          <span className="d-hud-v2-boss-rank">
                            #{selfBoss.rank} 我 {selfBoss.isLowerBound ? '≥' : ''}{selfPct}%
                          </span>
                        );
                      }
                      if (selfBoss.residualKind === 'cap' && selfBoss.residualValue !== null && selfBoss.residualValue !== undefined && selfBoss.residualValue > 0) {
                        const selfCapPct = computeFlooredBossHpPct(selfBoss.residualValue, bossTeamData.bossMaxHp);
                        return (
                          <span className="d-hud-v2-boss-rank is-muted">
                            #{selfBoss.rank} 我 {selfCapPct !== null ? `≤${selfCapPct}%` : `≤${formatHudCnNumber(selfBoss.residualValue)}`}
                          </span>
                        );
                      }
                      return <span className="d-hud-v2-boss-rank is-muted">我 未达阈值</span>;
                    })()}
                  </>
                ) : (
                  <span className="d-hud-v2-boss-await">
                    待开战 · 接敌自动切DPS
                    {!soloMode && selfLeakCard && selfLeakCard.leaked > 0 ? ` · 我漏${selfLeakCard.leaked}` : ''}
                  </span>
                )}
              </button>
            ) : showCompTitleInRibbon ? (
              <span
                className={`d-hud-v2-comp-title${activeRibbonComp ? '' : ' is-unpicked'}`}
                data-testid="hud-v2-comp-title"
                title={activeRibbonComp ? `${activeRibbonComp.title}（按住拖动悬浮条位置）` : '尚未锁定阵容 · 可在主窗口选择阵容（按住拖动位置）'}
              >
                {activeRibbonComp ? activeRibbonComp.title : '未锁阵 · 主窗选阵'}
              </span>
            ) : isLiteBrand && deckPoolAlerts.length === 0 ? (
              <span className="d-hud-v2-lite-head">PRTS 卫戍终端[Lite] · 实时战术遥测</span>
            ) : null}

            {!isLiteBrand && !ribbonExpanded && !isLiveBossRibbon && isLiveCombatLeakRibbon && (
              <button
                type="button"
                className={`d-hud-v2-combat-chip${selfLeakCard && selfLeakCard.leaked > 0 ? ' is-alert' : ''}`}
                data-testid="hud-v2-combat-ticker"
                title="我方实时漏兜状态，点击查看四席详情"
                onClick={() => {
                  setRibbonTab('telem');
                  setTelemSubView('leak');
                  setRibbonExpandedAnimated(true, { preserveTab: true });
                }}
              >
                {!selfLeakCard
                  ? '交战同步中'
                  : selfLeakCard.leaked > 0
                    ? `⚠ 我漏-${selfLeakCard.leaked}${selfLeakCard.assisted > 0 ? ` · 兜+${selfLeakCard.assisted}` : ''}`
                    : selfLeakCard.assisted > 0
                      ? `我兜+${selfLeakCard.assisted}${selfLeakCard.leakKnown ? ' 稳守' : ''}`
                      : selfLeakCard.leakKnown ? '我方稳守' : '交战同步中'}
              </button>
            )}

            {!isLiteBrand && !ribbonExpanded && !isLiveBossRibbon && !isLiveCombatLeakRibbon && ribbonOpChips.length > 0 && prepReminders.length === 0 && !prepReadyState?.soloBottleneckSeat && deckPoolAlerts.length === 0 && (
              <span className="d-hud-v2-op-chips">
                {ribbonOpChips.map((opName, idx) => {
                  const avatar = getPrimaryOperatorAvatar(opName);
                  return (
                    <span
                      key={`rib-op-${opName}`}
                      className={`d-hud-v2-op-chip${idx === 0 ? ' is-key' : ''}`}
                      title={`本回合优先拿牌：${opName}`}
                    >
                      {avatar && <img src={avatar} alt="" />}
                      <span>{opName}</span>
                    </span>
                  );
                })}
              </span>
            )}

            {deckPoolAlerts.length > 0 && (
              <button
                type="button"
                className={`d-hud-v2-pool-alert-chip is-${deckPoolAlerts[0].severity}`}
                data-severity={deckPoolAlerts[0].severity}
                data-testid="hud-v2-pool-alert-chip"
                title={deckPoolAlerts.map(a => a.detailLabel).join('\n')}
                onClick={() => {
                  setRibbonTab(isLiteBrand ? 'intel' : 'round');
                  if (!ribbonExpanded) setRibbonExpandedAnimated(true, { preserveTab: true });
                }}
              >
                <span className="d-hud-v2-pool-alert-chip-label">{deckPoolAlerts[0].ribbonLabel}</span>
                {deckPoolAlerts.length > 1 && (
                  <em className="d-hud-v2-pool-alert-chip-count">+{deckPoolAlerts.length - 1}</em>
                )}
              </button>
            )}

            {isLiteBrand && deckPoolAlerts.length > 0 && !hasPoolAlertConcurrency && (
              <span className="d-hud-v2-ribbon-spacer" aria-hidden="true" />
            )}

            {showPrepSoloChip && prepReadyState && (
              <span
                className={`d-hud-v2-prep-solo${hasPoolAlertConcurrency ? ' is-compact' : ''}`}
                data-testid="hud-v2-prep-solo"
                title={`当前 ${prepReadyState.readyCount}/${prepReadyState.aliveCount} 席已就绪，仅剩 ${prepReadyState.soloBottleneckSeat}席未准备`}
              >
                {hasPoolAlertConcurrency
                  ? `${prepReadyState.readyCount}/${prepReadyState.aliveCount}·等${prepReadyState.soloBottleneckSeat}席`
                  : `${prepReadyState.readyCount}/${prepReadyState.aliveCount} · ${prepReadyState.soloBottleneckSeat}席未准备`}
              </span>
            )}

            {prepReminders.length > 0 && (
              <button
                type="button"
                className={`d-hud-v2-prep-rem-btn${prepRemindersEnabled ? ' is-on' : ' is-muted'}${hasPoolAlertConcurrency ? ' is-compact' : ''}`}
                data-testid="hud-v2-prep-reminders-toggle"
                aria-expanded={showPrepRemindersBar}
                title={
                  prepRemindersEnabled
                    ? `${prepReminders.map(r => r.label).join(' / ')}（点击静默关闭备战微提醒）`
                    : '点击重新展开备战微提醒'
                }
                onClick={() => handleTogglePrepReminders(!prepRemindersEnabled)}
              >
                {hasPoolAlertConcurrency
                  ? (prepRemindersEnabled
                    ? `${prepReminders[0].icon}×${prepReminders.length} ▴`
                    : `提醒(${prepReminders.length}) ▾`)
                  : (prepRemindersEnabled
                    ? `${prepReminders[0].shortLabel}${prepReminders.length > 1 ? ` +${prepReminders.length - 1}` : ''} ▴`
                    : `提醒已关 (${prepReminders.length}) ▾`)}
              </button>
            )}

            {/* Simple Binary Toggle for Left 4-Teammate Companion Bars (ON / OFF Only) */}
            <button
              type="button"
              className={`d-hud-v2-btn${leftEnabled ? ' is-on' : ''}`}
              data-testid="hud-v2-left-mode-btn"
              aria-pressed={leftEnabled}
              title={leftEnabled ? '左侧 4 队友伴生条已开启（点击关闭）' : '左侧 4 队友伴生条已关闭（点击开启）'}
              onClick={handleToggleLeftMode}
            >
              {leftEnabled ? '左标开' : '左标关'}
            </button>

            {gameOverlayApi && !isOverlaySafeGpu && (
              <button
                type="button"
                className={`d-hud-v2-btn${shopOverlayEnabled ? ' is-on' : ''}`}
                title={shopOverlayEnabled ? '商店描框已开启（点击关闭）' : '商店描框已关闭（点击开启）'}
                onClick={() => void gameOverlayApi.updatePrefs({ enabled: !shopOverlayEnabled })}
              >
                {shopOverlayEnabled ? '⊕描框' : '描框关'}
              </button>
            )}

            {!ribbonExpanded && !previewState && hudApi?.expandDrawer && !hasPoolAlertConcurrency && (
              <button
                type="button"
                className="d-hud-v2-btn"
                data-testid="hud-v2-collapsed-main-btn"
                title="切回主控制台查看完整沙盘与战报"
                onClick={() => void hudApi.expandDrawer!()}
              >
                主窗
              </button>
            )}

            <button
              type="button"
              className={`d-hud-v2-expand-btn${ribbonExpanded ? ' is-open' : ''}${!ribbonExpanded && isLiveBossRibbon ? ' is-boss' : ''}`}
              data-testid="hud-v2-expand-btn"
              aria-expanded={ribbonExpanded}
              onClick={() => {
                setRibbonExpandedAnimated(!ribbonExpanded);
              }}
            >
              {ribbonExpanded ? '收起 ▴' : (isLiveBossRibbon ? '首领战况 ▾' : isLiteBrand ? '战报/详情 ▾' : '阵容/详情 ▾')}
            </button>

            {!previewState && hudApi && (
              <button
                type="button"
                className="d-hud-v2-close-btn"
                title="关闭顶边悬浮终端"
                aria-label="关闭悬浮窗"
                onClick={() => void hudApi.setOpen(false)}
              >
                <X size={11} />
              </button>
            )}
          </div>

          {showPrepRemindersBar && (
            <div
              className={`d-hud-v2-prep-rem-bar${isGhostDrag ? ' is-ghost-drag' : ''}`}
              role="status"
              data-testid="hud-v2-prep-reminders-bar"
            >
              <div className="d-hud-v2-prep-rem-items">
                {prepReminders.map((item) => (
                  <span
                    key={item.id}
                    className={`d-hud-v2-prep-rem-item is-${item.tone}`}
                    data-reminder-id={item.id}
                  >
                    {item.label}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="d-hud-v2-prep-rem-mute"
                data-testid="hud-v2-prep-reminders-close"
                title="静默关闭备战微提醒（可随时在顶条重新打开）"
                onClick={() => handleTogglePrepReminders(false)}
              >
                ✕ 关闭提示
              </button>
            </div>
          )}

          {showR1LoadoutGuard && (
            <div className="d-hud-v2-r1-guard" role="alert" data-testid="hud-v2-r1-loadout-guard">
              <span className="d-hud-v2-r1-guard-tag">R1 技能/模组提示</span>
              <span
                className="d-hud-v2-r1-guard-text"
                title={r1LoadoutMismatches.map(m => m.reasonText).join('；')}
              >
                {r1LoadoutMismatches.map(m => m.reasonText).join(' · ')}
              </span>
              <button
                type="button"
                className="d-hud-v2-r1-guard-close"
                aria-label="关闭开局技能模组提醒"
                title="我知道了（本局不再提示）"
                onClick={() => setR1GuardDismissedKey(matchKey)}
              >
                <X size={10} />
              </button>
            </div>
          )}

          {/* Flush Full-Width PRTS Tactical Body with Mechanical Shutter Fold/Unfold Motion */}
          {ribbonCardMounted && (
            <section
              ref={cardRef}
              className={`d-hud-v2-card${ribbonClosing ? ' is-closing' : ' is-opening'}${isGhostDrag ? ' is-ghost-drag' : ''}`}
              data-testid="hud-v2-card"
              data-dock={dock}
            >
              {deckPoolAlerts.length > 0 && !(companionCalOpen && !isOverlaySafeGpu) && (
                <div
                  className={`d-hud-v2-pool-alert-bar is-${deckPoolAlerts[0].severity}`}
                  data-severity={deckPoolAlerts[0].severity}
                  data-testid="hud-v2-pool-alert-bar"
                  role="status"
                >
                  <div className="d-hud-v2-pool-alert-rows">
                    {deckPoolAlerts.slice(0, 2).map((alert) => (
                      <div key={`pool-alert-${alert.charId}-${alert.tier}`} className={`d-hud-v2-pool-alert-row is-${alert.severity}`}>
                        <span className="d-hud-v2-pool-alert-tag">
                          {alert.severity === 'empty' ? '库空' : '告急'}
                        </span>
                        <span className="d-hud-v2-pool-alert-text" title={alert.detailLabel}>
                          {alert.detailLabel}
                        </span>
                      </div>
                    ))}
                  </div>
                  {deckPoolAlerts.length > 2 && (
                    <span className="d-hud-v2-pool-alert-more">+{deckPoolAlerts.length - 2}</span>
                  )}
                </div>
              )}

              {/* Unified Single-Row Sub-Navigation: Direct Tabs on Left + Terminal Micro-Controls on Right */}
              <div className="d-hud-v2-subbar">
                <div className="d-hud-v2-tabs" role="tablist">
                  {(isLiteBrand ? HUD_V2_TABS_LITE : HUD_V2_TABS_FULL).map(([key, label]) => {
                    const isTabActive = !(companionCalOpen && !isOverlaySafeGpu) && effectiveTabV2 === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={isTabActive}
                        className={`d-hud-v2-tab${isTabActive ? ' is-active' : ''}`}
                        onClick={() => handleSelectRibbonTab(key)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="d-hud-v2-tools">
                  {!isOverlaySafeGpu && (
                    <button
                      type="button"
                      className={`d-hud-v2-tool-btn frame-entry${companionCalOpen ? ' is-active' : ''}`}
                      data-testid="hud-v2-cal-btn"
                      aria-expanded={companionCalOpen}
                      title="试框、分别校准和锁定左侧头像框与商店卡槽，或开启左框防闪"
                      onClick={() => { setCalNotice(''); setCompanionCalOpen(v => !v); }}
                    >
                      框位校准
                    </button>
                  )}
                  <button
                    type="button"
                    className="d-hud-v2-tool-btn"
                    data-testid="hud-v2-dock-btn"
                    title="复位到顶边停靠位置（顶中 / 顶右 / 顶左）并重置自定义拖动"
                    onClick={() => {
                      const nextIdx = (HUD_V2_DOCK_CYCLE.indexOf(dock) + 1) % HUD_V2_DOCK_CYCLE.length;
                      handleSelectDock(HUD_V2_DOCK_CYCLE[nextIdx]);
                    }}
                  >
                    {HUD_V2_DOCK_LABELS[dock]}
                  </button>
                  {hudApi?.expandDrawer && (
                    <button
                      type="button"
                      className="d-hud-v2-tool-btn"
                      data-testid="hud-v2-main-btn"
                      title="切回主控制台查看完整沙盘与战报"
                      onClick={() => void hudApi.expandDrawer!()}
                    >
                      主窗
                    </button>
                  )}
                </div>
              </div>

              {!isOverlaySafeGpu && gameOverlayApi?.triggerCalibration && !companionCalOpen && (
                <CalibrationGuide
                  product={PRODUCT_BRAND.mode}
                  surface="hud"
                  adjusted={hasCustomCompanionCal}
                  canPreview
                  onInspect={inspectPosition}
                />
              )}
              {companionCalOpen && !isOverlaySafeGpu && (() => {
                const curX = leftFrame ? liveCompanionOverlayPrefs.companionOffsetX : liveCompanionOverlayPrefs.shopOffsetX;
                const curY = leftFrame ? liveCompanionOverlayPrefs.companionOffsetY : liveCompanionOverlayPrefs.shopOffsetY;
                const curScale = leftFrame ? liveCompanionOverlayPrefs.companionScale : liveCompanionOverlayPrefs.shopScale;
                const curAdjusted = leftFrame ? hasLeftAdjustment : hasShopAdjustment;
                const advSummaryBadge = curAdjusted
                  ? `X${curX > 0 ? `+${curX}` : curX} Y${curY > 0 ? `+${curY}` : curY} ${curScale}%`
                  : leftFrame && liveCompanionOverlayPrefs.companionLockVisible
                    ? '防闪已开'
                    : '标准默认';
                const calWizardStep = gameOverlayState?.pickTarget ? 1 : frameLocked ? 2 : isInspectingPreview ? 0 : 0;
                return (
                <div className="d-hud-v2-cal-bar" data-testid="hud-v2-companion-cal-bar" role="region" aria-label="局内覆层实时微调">
                  <div className="d-hud-v2-cal-wizard-head" data-testid="hud-v2-cal-wizard">
                    <div className="d-hud-v2-cal-steps" aria-label="校准三步向导">
                      <span className={`d-hud-v2-cal-step-pill${calWizardStep === 0 ? ' is-current' : ' is-done'}`}>① 试框核对</span>
                      <span className={`d-hud-v2-cal-step-pill${calWizardStep === 1 ? ' is-current' : frameLocked ? ' is-done' : ''}`}>② 两点校准</span>
                      <span className={`d-hud-v2-cal-step-pill${frameLocked ? ' is-done' : ''}`}>③ 套准锁定</span>
                    </div>
                    <button
                      type="button"
                      className="d-hud-v2-cal-btn d-hud-v2-cal-done-btn"
                      data-testid="hud-v2-cal-close-btn"
                      onClick={() => setCompanionCalOpen(false)}
                    >
                      完成
                    </button>
                  </div>
                  <div className="d-hud-v2-cal-row frame-row-main">
                    <div className="frame-targets" role="group" aria-label="校准对象">
                      {(['left', 'shop'] as const).map(target => (
                        <button type="button" key={target} className="d-hud-v2-cal-btn"
                          aria-pressed={calTarget === target} data-testid={`hud-v2-cal-target-${target}`}
                          disabled={Boolean(gameOverlayState?.pickTarget && gameOverlayState.pickTarget !== target)}
                          onClick={() => setCalTarget(target)}>
                          {calTarget === target && <Check size={12} strokeWidth={3} aria-hidden />}
                          {target === 'left' ? '左框' : '商店框'}
                        </button>
                      ))}
                    </div>
                    <FrameStatus state={gameOverlayState} target={calTarget} />
                    {gameOverlayApi?.triggerCalibration && (
                      <button type="button" className="d-hud-v2-cal-btn is-accent" data-testid="hud-v2-cal-preview-btn"
                        title="在游戏画面显示 8 秒虚线试框（青框对左侧头像，金框对底部商店卡槽；不影响点击游戏，不改变描框开关）"
                        onClick={() => void inspectPosition(Boolean(pendingPreview && !watcherFailed))}>
                        <Crosshair size={12} aria-hidden />{watcherFailed
                          ? '重试探测'
                          : isInspectingPreview
                            ? pendingPreview ? '取消等待' : '续时 8 秒' : '试框 8 秒'}
                      </button>
                    )}
                    <FrameTools state={gameOverlayState} target={calTarget} compact showUndo={false} primaryPick onFeedback={setCalActionFeedback} />
                    <ShopPositionLock state={gameOverlayState} target={calTarget} locked={frameLocked} compact onFeedback={setCalActionFeedback} />
                  </div>
                  {calGuideStatus && (
                    <div className="d-hud-v2-cal-status-strip" data-tone={calGuideStatus.tone} data-testid="hud-v2-cal-status-strip" role="status">
                      <span>{calGuideStatus.text}</span>
                      {calGuideStatus.canClose && (
                        <button type="button" className="d-hud-v2-cal-btn" data-testid="hud-v2-cal-preview-stop"
                          onClick={() => void inspectPosition(true)}>
                          关闭试框
                        </button>
                      )}
                    </div>
                  )}
                  <details className="d-hud-v2-cal-adv" data-testid="hud-v2-cal-advanced">
                    <summary className="d-hud-v2-cal-adv-summary">
                      <span>高级微调（X/Y/缩放 · {leftFrame ? '预设/防闪 · ' : ''}撤销重置）</span>
                      <span className="d-hud-v2-cal-adv-meta">
                        <em>{advSummaryBadge}</em>
                        <ChevronDown size={12} className="cal-adv-chevron" aria-hidden />
                      </span>
                    </summary>
                    <div className="d-hud-v2-cal-adv-body">
                      <div><OverlayDiagnosticButton className="d-hud-v2-cal-btn" /></div>
                      <div className="d-hud-v2-cal-row frame-row-tools">
                        {leftFrame && <>
                          <div className="d-hud-v2-cal-presets" role="group" aria-label="左框预设">
                            <span className="d-hud-v2-cal-label">预设</span>
                            {COMPANION_CALIBRATION_PRESETS.map(preset => {
                              const { offsetX, offsetY, scale } = preset.calibration;
                              const active = liveCompanionOverlayPrefs.companionOffsetX === offsetX
                                && liveCompanionOverlayPrefs.companionOffsetY === offsetY
                                && liveCompanionOverlayPrefs.companionScale === scale;
                              return <button key={preset.id} type="button" className="d-hud-v2-cal-btn frame-preset"
                                aria-pressed={active} title={preset.description} disabled={frameEdit.disabled}
                                data-testid={`hud-v2-cal-preset-${preset.id}`}
                                onClick={() => patchHudCompanionPrefs({ companionOffsetX: offsetX, companionOffsetY: offsetY, companionScale: scale })}>
                                {preset.shortLabel}
                              </button>;
                            })}
                          </div>
                          <button type="button" className="d-hud-v2-cal-btn frame-flicker"
                            aria-pressed={liveCompanionOverlayPrefs.companionLockVisible} data-testid="hud-v2-cal-lock-btn"
                            title="忽略对局内短暂暗场的隐藏信号，不会锁定位置"
                            onClick={() => {
                              const next = !liveCompanionOverlayPrefs.companionLockVisible;
                              patchHudCompanionPrefs({ companionLockVisible: next });
                              setCalActionFeedback({ tone: 'ok', text: next ? '已开启左框防闪（忽略短暂暗场）' : '已关闭左框防闪' });
                            }}>
                            防闪 · {liveCompanionOverlayPrefs.companionLockVisible ? '开' : '关'}
                          </button>
                        </>}
                        {!leftFrame && <span className="d-hud-v2-cal-label">点最左、最右卡槽中心，空槽也算</span>}
                        <FrameTools state={gameOverlayState} target={calTarget} compact showPick={false} onFeedback={setCalActionFeedback} />
                      </div>
                      <div className="d-hud-v2-cal-row frame-row-steps">
                        {(['x', 'y', 'scale'] as const).map(axis => {
                          const scale = axis === 'scale';
                          const key = leftFrame
                            ? scale ? 'companionScale' : axis === 'x' ? 'companionOffsetX' : 'companionOffsetY'
                            : scale ? 'shopScale' : axis === 'x' ? 'shopOffsetX' : 'shopOffsetY';
                          const current = liveCompanionOverlayPrefs[key];
                          const clamp = leftFrame ? scale ? clampCompanionScalePercent : clampCompanionOffset
                            : scale ? clampShopScalePercent : clampShopOffset;
                          const step = (direction: number) => {
                            const next = clamp(current + direction * (scale ? 1 : 2));
                            const action = direction < 0 ? scale ? '缩小1%' : axis === 'x' ? '左移2' : '上移2'
                              : scale ? '放大1%' : axis === 'x' ? '右移2' : '下移2';
                            return <button type="button" className="d-hud-v2-cal-step" disabled={frameEdit.disabled || current === next}
                              aria-label={(leftFrame ? '左框' : '商店框') + action}
                              onClick={() => patchHudCompanionPrefs({ [key]: next })}>
                              {direction < 0 ? '−' : '+'}{scale ? '' : '2'}
                            </button>;
                          };
                          return <div className="d-hud-v2-cal-step-group" key={axis}>
                            <span className="d-hud-v2-cal-label">{scale ? '缩放' : axis.toUpperCase()}</span>
                            {step(-1)}
                            <span className="d-hud-v2-cal-val" data-testid={`hud-v2-cal-${leftFrame ? '' : 'shop-'}${axis}`}>
                              {scale ? current + '%' : current > 0 ? '+' + current : current}
                            </span>
                            {step(1)}
                          </div>;
                        })}
                        <button type="button" className="d-hud-v2-cal-btn" title="仅重置这一组的微调并解除位置锁"
                          disabled={frameEdit.disabled || (!frameLocked && !(leftFrame ? hasLeftAdjustment : hasShopAdjustment))}
                          onClick={() => frameEdit.reset(calTarget)}>
                          {leftFrame ? '重置左框' : '重置商店'}
                        </button>
                      </div>
                    </div>
                  </details>
                </div>
                );
              })()}

              {/* Full-Width PRTS Tactical Tab Body (hidden while calibrating so card pool / deck pool never stack) */}
              {(!companionCalOpen || isOverlaySafeGpu) && (
              <div
                key={effectiveTabV2}
                className={`d-hud-v2-body${isGuideLockedBody ? ' is-guide-locked' : ''}`}
                data-testid="hud-v2-body"
              >
                {effectiveTabV2 === 'intel' && isLiteBrand && (
                  <>
                    {renderTrackedDeckBox() ?? (
                      <div className="d-hud-v2-empty">
                        {waveDisplayRows.length > 0 ? '等待对局牌池余量快照接入…' : '等待对局牌池与出怪预告接入…'}
                      </div>
                    )}
                    {renderWaveForecast(false)}
                  </>
                )}

                {effectiveTabV2 === 'round' && !isLiteBrand && (
                  activeRibbonComp ? (
                    <>
                      <div className="d-hud-v2-directive" data-testid="hud-v2-directive">
                        <div className="d-hud-v2-directive-head">
                          <span className="d-hud-v2-directive-tag">
                            R{String(effectiveRibbonRound).padStart(2, '0')} · 参考{ribbonLevelNum}本
                          </span>
                          <span className="d-hud-v2-directive-head-label">// 本回合指引</span>
                          {renderGuideFontStepper('hud-v2-round-font')}
                        </div>
                        <div className="d-hud-v2-directive-scroll" data-testid="hud-v2-directive-scroll">
                          <div className="d-hud-v2-directive-main">
                            <span className="d-hud-v2-directive-txt">
                              <HudTacticalText text={stripDerivedPrefix(primaryRoundDirective)} />
                            </span>
                          </div>
                          {secondaryPhaseNote && (
                            <div className="d-hud-v2-directive-sub">
                              <span>阶段要点：</span>
                              <HudTacticalText text={stripDerivedPrefix(secondaryPhaseNote)} />
                            </div>
                          )}
                        </div>
                      </div>

                      {renderTrackedDeckBox()}
                    </>
                  ) : (
                    <div className="d-hud-v2-empty">
                      尚未锁定序列 I 阵容 · 请在主窗口选择阵容后自动同步本回合跟打策略与核心出装
                    </div>
                  )
                )}

                {effectiveTabV2 === 'global' && !isLiteBrand && (() => {
                  if (!activeRibbonComp) {
                    return (
                      <div className="d-hud-v2-empty" data-testid="hud-v2-global-empty">
                        尚未锁定序列 I 阵容 · 请在主窗口选择阵容后自动同步全局阶段规划与干员要点
                      </div>
                    );
                  }
                  const phases = activeRibbonComp.phases ?? [];
                  const selectedIdx = globalPhaseOverride !== null && globalPhaseOverride >= 0 && globalPhaseOverride < phases.length
                    ? globalPhaseOverride
                    : Math.min(activeCompPhaseIndex, Math.max(0, phases.length - 1));
                  const selectedPhase = phases[selectedIdx] ?? null;
                  const stratEntries = strategiesFor(activeRibbonComp.strategist || '');
                  const stratAvatar = stratEntries[0]?.image || '';
                  const coreOpSet = new Set<string>(
                    [
                      ...(activeRibbonComp.coverOps ?? []),
                      ...(activeRibbonComp.banPolicy?.criticalOperators ?? []),
                    ].map(normalizeOpName).filter(Boolean),
                  );
                  const stageGlyphs = ['①', '②', '③', '④', '⑤'];
                  const phaseActions = (selectedPhase?.keyActions ?? [])
                    .map(s => stripDerivedPrefix(s).replace(/[；;]+$/, ''))
                    .filter(Boolean);
                  const phaseActionsText = phaseActions
                    .map((s, idx) => (idx < phaseActions.length - 1 && !/[。！？!]$/.test(s) ? `${s}；` : s))
                    .join(' ');
                  const coreHighlightText = stripDerivedPrefix(activeRibbonComp.coreHighlight || '');
                  const stratTipText = stripDerivedPrefix(activeRibbonComp.strategistTip || '');
                  const prepWarnings = (activeCompBrief?.prepWarnings ?? []).map(stripDerivedPrefix).filter(Boolean).slice(0, 2);

                  return (
                    <div className="d-hud-v2-global" data-testid="hud-v2-global-panel">
                      <div className="d-hud-v2-global-meta">
                        {stratAvatar && (
                          <img src={stratAvatar} alt={activeRibbonComp.strategist} className="d-hud-v2-global-strat-av" />
                        )}
                        <span className="d-hud-v2-global-strat-name" title={activeRibbonComp.strategist}>
                          策略家 · {activeRibbonComp.strategist || '按来牌选择'}
                        </span>
                        <div className="d-hud-v2-global-covs">
                          {(activeRibbonComp.covenants ?? []).slice(0, 4).map((cov, idx) => (
                            <span key={`g-cov-${idx}-${cov}`} className="d-hud-v2-global-cov-chip">{cov}</span>
                          ))}
                        </div>
                        {activeRibbonComp.difficulty && (
                          <span className="d-hud-v2-global-diff">{activeRibbonComp.difficulty}</span>
                        )}
                      </div>

                      {phases.length > 0 && (
                        <div
                          className="d-hud-v2-global-stages"
                          role="tablist"
                          aria-label="阵容阶段切换"
                          style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(phases.length, 1), 4)}, minmax(0, 1fr))` }}
                        >
                          {phases.map((ph, idx) => {
                            const isSelected = idx === selectedIdx;
                            const isLiveCurrent = idx === activeCompPhaseIndex;
                            const subText = [ph.rounds, ph.shopTier].filter(Boolean).join(' · ');
                            return (
                              <button
                                key={`g-stage-${idx}-${ph.phaseName}`}
                                type="button"
                                role="tab"
                                aria-selected={isSelected}
                                data-testid={`hud-v2-global-stage-${idx}`}
                                className={`d-hud-v2-global-stage-btn${isSelected ? ' is-active' : ''}${isLiveCurrent ? ' is-current' : ''}`}
                                onClick={() => setGlobalPhaseOverride(idx)}
                              >
                                <span className="d-hud-v2-global-stage-title">
                                  <strong>{stageGlyphs[idx] ?? `${idx + 1}.`} {ph.phaseName}</strong>
                                  {isLiveCurrent && <em className="d-hud-v2-global-now">当前</em>}
                                </span>
                                {subText && <small title={subText}>{subText}</small>}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {selectedPhase && (selectedPhase.fieldOperators?.length ?? 0) > 0 && (
                        <div
                          key={`g-ops-${selectedIdx}`}
                          className="d-hud-v2-global-ops"
                          data-testid="hud-v2-global-ops"
                        >
                          {selectedPhase.fieldOperators.map((op, idx) => {
                            const cleanName = normalizeOpName(op.name);
                            const avatar = cleanName ? getPrimaryOperatorAvatar(cleanName) : null;
                            const isCore = coreOpSet.has(cleanName) || /核心|主C/.test(op.role || '');
                            const noteText = stripDerivedPrefix(op.note || '');
                            const mono = (Array.from(cleanName || op.name || '?')[0] || '?');
                            return (
                              <div
                                key={`g-op-${selectedIdx}-${idx}-${op.name}`}
                                className={`d-hud-v2-global-op${isCore ? ' is-core' : ''}`}
                              >
                                {avatar ? (
                                  <img src={avatar} alt={op.name} className="d-hud-v2-global-op-av" />
                                ) : (
                                  <span className="d-hud-v2-global-op-av is-fallback" aria-hidden="true">{mono}</span>
                                )}
                                <div className="d-hud-v2-global-op-body">
                                  <div className="d-hud-v2-global-op-top">
                                    <span className="d-hud-v2-global-op-name">{op.name}</span>
                                    {op.tier && <span className="d-hud-v2-global-op-tier">{op.tier}</span>}
                                  </div>
                                  {op.role && <div className="d-hud-v2-global-op-role">{op.role}</div>}
                                  {noteText && (
                                    <div className="d-hud-v2-global-op-note">
                                      <HudTacticalText text={noteText} />
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {selectedPhase && (selectedPhase.benchOperators?.length ?? 0) > 0 && (
                        <div className="d-hud-v2-global-bench">
                          <span className="d-hud-v2-global-bench-tag">整备摇摆</span>
                          <div className="d-hud-v2-global-bench-list">
                            {selectedPhase.benchOperators.map((op, idx) => {
                              const cleanName = normalizeOpName(op.name);
                              const avatar = cleanName ? getPrimaryOperatorAvatar(cleanName) : null;
                              const noteText = stripDerivedPrefix(op.note || '');
                              return (
                                <span
                                  key={`g-bench-${selectedIdx}-${idx}-${op.name}`}
                                  className="d-hud-v2-global-bench-chip"
                                  title={noteText ? `${op.name}：${noteText}` : op.name}
                                >
                                  {avatar && <img src={avatar} alt={op.name} />}
                                  <b>{op.name}</b>
                                  {op.tier && <em>{op.tier}</em>}
                                  {noteText && <span>{noteText}</span>}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="d-hud-v2-global-notes" data-testid="hud-v2-global-notes">
                        <div className="d-hud-v2-global-notes-head">
                          <span className="d-hud-v2-global-notes-title">
                            // 运营要点{selectedPhase?.phaseName ? ` · ${selectedPhase.phaseName}` : ''}
                          </span>
                          {renderGuideFontStepper('hud-v2-global-font')}
                        </div>
                        <div
                          key={`g-notes-${selectedIdx}`}
                          className="d-hud-v2-global-notes-scroll"
                          data-testid="hud-v2-global-notes-scroll"
                        >
                          {selectedPhase?.covenantTarget && (
                            <div className="d-hud-v2-global-note-line">
                              <b>目标盟约：</b>
                              <span><HudTacticalText text={stripDerivedPrefix(selectedPhase.covenantTarget)} /></span>
                            </div>
                          )}
                          {phaseActionsText && (
                            <div className="d-hud-v2-global-note-line">
                              <b>阶段运营：</b>
                              <span><HudTacticalText text={phaseActionsText} /></span>
                            </div>
                          )}
                          {coreHighlightText && (
                            <div className="d-hud-v2-global-note-line">
                              <b>全局思路：</b>
                              <span><HudTacticalText text={coreHighlightText} /></span>
                            </div>
                          )}
                          {stratTipText && (
                            <div className="d-hud-v2-global-note-line">
                              <b>策略要点：</b>
                              <span><HudTacticalText text={stratTipText} /></span>
                            </div>
                          )}
                          {prepWarnings.length > 0 && (
                            <div className="d-hud-v2-global-warn" role="note">
                              <b>避坑</b>
                              <span><HudTacticalText text={prepWarnings.join(' · ')} /></span>
                            </div>
                          )}
                          {!selectedPhase?.covenantTarget && !phaseActionsText && !coreHighlightText && !stratTipText && prepWarnings.length === 0 && (
                            <div className="d-hud-v2-global-note-empty">暂无阶段运营备注</div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {effectiveTabV2 === 'equip' && !isLiteBrand && (
                  activeRibbonComp ? (
                    <>
                      <div className="d-hud-v2-sec-head">
                        <span>// 核心出装与转职合成公式（实机图鉴 · 含等阶标）</span>
                        <span>按优先级排列</span>
                      </div>

                      {(activeCompBrief?.featuredLoadouts?.length ?? 0) > 0 ? (
                        <div className="d-hud-v2-loadout-grid">
                          {activeCompBrief!.featuredLoadouts.slice(0, 6).map((item) => {
                            if (item.kind === 'transfer') {
                              const recName = item.recipients[0] ? normalizeOpName(item.recipients[0]) : '';
                              const recAvatar = recName ? getPrimaryOperatorAvatar(recName) : null;
                              const baseTier = resolveHudEquipTier({
                                trapId: item.baseTrapId,
                                name: item.baseEquipName,
                                tierRoman: item.equipTier,
                              });
                              return (
                                <div key={`v2-tr-${item.id}`} className="d-hud-v2-loadout is-transfer">
                                  <div className="d-hud-v2-formula-wrap">
                                    <div className="d-hud-v2-formula">
                                      {renderEquipIconWithTier({
                                        name: '变形同构体',
                                        tierNum: 6,
                                        tierRoman: 'VI',
                                        size: 28,
                                        forceTransferSvg: true,
                                      })}
                                      <span className="d-hud-v2-formula-sym">+</span>
                                      {renderEquipIconWithTier({
                                        trapId: item.baseTrapId || undefined,
                                        name: item.baseEquipName,
                                        tierNum: baseTier.num || undefined,
                                        tierRoman: baseTier.roman || item.equipTier,
                                        size: 28,
                                      })}
                                      <span className="d-hud-v2-formula-sym">→</span>
                                      <span className="d-hud-v2-formula-target">
                                        <CovenantEmblemSvg name={item.targetCovenant} size={13} />
                                        <b>{item.targetCovenant}转</b>
                                      </span>
                                    </div>
                                    <div className="d-hud-v2-formula-caption">
                                      底材：{baseTier.roman ? `${baseTier.roman}阶 ` : ''}{item.baseEquipName}
                                      {item.freeSources.length > 0 ? ` · ${item.freeSources[0]}白送` : ''}
                                    </div>
                                  </div>
                                  <div className="d-hud-v2-loadout-right">
                                    {recAvatar && <img src={recAvatar} alt={recName} className="d-hud-v2-mini-av" />}
                                    <div className="d-hud-v2-loadout-meta">
                                      <span>{item.recipients.length > 0 ? `给 ${item.recipients.slice(0, 2).join('/')}` : '凑盟约转职'}</span>
                                    </div>
                                  </div>
                                </div>
                              );
                            }
                            const holder = item.holderOp ? normalizeOpName(item.holderOp) : '';
                            const opAvatar = holder ? getPrimaryOperatorAvatar(holder) : null;
                            const eqTier = resolveHudEquipTier({
                              trapId: item.trapId,
                              name: item.name,
                              tierNum: item.tier,
                            });
                            return (
                              <div key={`v2-eq-${item.trapId || item.name}-${holder}`} className="d-hud-v2-loadout">
                                <div className="d-hud-v2-loadout-left">
                                  {opAvatar && <img src={opAvatar} alt={holder} />}
                                  <div style={{ minWidth: 0 }}>
                                    <div className="d-hud-v2-loadout-title">{holder || item.category || '主力装配'}</div>
                                    <div className="d-hud-v2-loadout-sub">{stripDerivedPrefix(item.summary || `${eqTier.num || item.tier}阶装备`)}</div>
                                  </div>
                                </div>
                                <div className="d-hud-v2-loadout-eq">
                                  {renderEquipIconWithTier({
                                    trapId: item.trapId,
                                    name: item.name,
                                    tierNum: eqTier.num || item.tier,
                                    size: 28,
                                  })}
                                  <div className="d-hud-v2-loadout-eq-txt">
                                    <span>{item.name}</span>
                                    {(eqTier.num || item.tier) > 0 && <small>{eqTier.roman || `${item.tier}阶`} · {eqTier.num || item.tier}阶</small>}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="d-hud-v2-empty">该阵容暂未配置指定装备条目</div>
                      )}

                      {(activeCompBrief?.equipmentBullets?.length ?? 0) > 0 && (
                        <div className="d-hud-v2-equip-notes" data-testid="hud-v2-equip-notes">
                          <div className="d-hud-v2-equip-notes-head">
                            <span className="d-hud-v2-equip-notes-title">// 出装要点与避坑</span>
                            {renderGuideFontStepper('hud-v2-equip-font')}
                          </div>
                          <div className="d-hud-v2-equip-notes-scroll" data-testid="hud-v2-equip-notes-scroll">
                            {activeCompBrief!.equipmentBullets.map((tip, idx) => (
                              <div key={`eq-tip-${idx}`} className="d-hud-v2-equip-note">
                                <HudTacticalText text={stripDerivedPrefix(tip)} />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="d-hud-v2-empty">请先在主窗口锁定阵容以查看核心装备与转职合成推荐</div>
                  )
                )}

                {effectiveTabV2 === 'waves' && !isLiteBrand && renderWaveForecast(true)}

                {effectiveTabV2 === 'targets' && renderTargetsSection()}

                {effectiveTabV2 === 'telem' && renderTelemSection()}

                {effectiveTabV2 === 'stacks' && renderStacksSection()}
              </div>
              )}
            </section>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-theme={themeId}
      style={{
        width: previewState ? `${scaleSpec.width}px` : '100vw',
        height: previewState ? `${effectivelyCollapsed ? HUD_COLLAPSED_WINDOW_HEIGHT : scaleSpec.height}px` : (isSafeGpu ? '100vh' : 'auto'),
        maxHeight: previewState ? undefined : `${effectivelyCollapsed ? HUD_COLLAPSED_WINDOW_HEIGHT : scaleSpec.height}px`,
        boxSizing: 'border-box',
        padding: '3px 4px',
        background: isSafeGpu ? hudTheme.safeBg : 'transparent',
        userSelect: 'none',
        overflow: 'hidden',
        fontFamily: 'var(--font-sans)',
        fontVariantNumeric: 'tabular-nums',
        WebkitFontSmoothing: 'antialiased',
        ['--hud-brand-accent' as string]: brandAccent,
      }}
    >
      {effectivelyCollapsed ? (
        <div
          ref={(el) => { panelRef.current = el; }}
          className={`d-hud-mini-bar${isUiLocked ? ' is-locked' : ''}${hoverBright && !isUiLocked ? ' is-hover-bright' : ''}`}
          data-tone={miniSummary.tone}
          data-brand={isLiteBrand ? 'lite' : 'full'}
          data-stage={miniSummary.stage}
          onDoubleClick={handleToggleCollapsed}
          onMouseEnter={handleMiniMouseEnter}
          onMouseLeave={handleMiniMouseLeave}
          style={{ fontSize: fs(12), WebkitAppRegion: isUiLocked ? 'no-drag' : 'drag' } as React.CSSProperties}
        >
          <button
            type="button"
            className={`d-hud-fold-btn${isUiLocked ? ' is-locked' : ''}`}
            data-hud-fold-btn="true"
            aria-expanded="false"
            aria-label="展开悬浮窗"
            title={isUiLocked ? '已穿透 · 回主窗解锁' : '展开完整面板（或双击迷你条）'}
            onClick={(e) => {
              e.stopPropagation();
              handleToggleCollapsed();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <FoldTriangleIcon collapsed={true} />
          </button>

          <div className="d-hud-mini-metrics">
            {miniSummary.segments.map((seg, idx) => (
              <React.Fragment key={seg.key}>
                {idx > 0 && <span className="d-hud-mini-sep" aria-hidden="true" />}
                <span
                  className={`d-hud-mini-seg${seg.shrink ? ' is-shrink' : ''}`}
                  data-tone={seg.tone}
                >
                  {seg.prefix && <span className="d-hud-mini-prefix">{seg.prefix}</span>}
                  <span className="d-hud-mini-val">{seg.value}</span>
                  {seg.suffix && <span className="d-hud-mini-suffix">{seg.suffix}</span>}
                </span>
              </React.Fragment>
            ))}
          </div>

          <div className="d-hud-mini-actions" onDoubleClick={(e) => e.stopPropagation()}>
            {isUiLocked ? (
              <span
                className="d-hud-mini-locked-badge"
                title="回主窗口或贴边抽屉点「解锁穿透」恢复"
                style={{
                  fontSize: fs(10.5),
                  fontWeight: 700,
                  color: themeAccent,
                  padding: '0 6px',
                  borderRadius: '2px',
                  border: `1px solid color-mix(in srgb, ${brandAccent} 45%, transparent)`,
                  background: `color-mix(in srgb, ${brandAccent} 12%, transparent)`,
                  whiteSpace: 'nowrap',
                  lineHeight: 1.4,
                }}
              >
                已穿透 · 回主窗解锁
              </span>
            ) : (
              <button
                type="button"
                className="d-hud-mini-action-btn"
                aria-label="关闭悬浮条"
                title="关闭悬浮条"
                onClick={(e) => {
                  e.stopPropagation();
                  void hudApi?.setOpen(false);
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      ) : (
      <section
        ref={(el) => { panelRef.current = el; }}
        className="d-hud-panel"
        data-theme={themeId}
        data-tab={effectiveTab}
        style={{
          height: isSafeGpu ? '100%' : 'auto',
          maxHeight: isSafeGpu ? '100%' : `${scaleSpec.height - 6}px`,
          display: 'flex',
          flexDirection: 'column',
          background: shellBg,
          border: `1px solid ${isUiLocked ? `${themeAccent}66` : `${themeAccent}99`}`,
          borderLeft: `3px solid ${themeAccent}`,
          borderRadius: '2px',
          color: hudTheme.text,
          overflow: 'hidden',
        }}
      >
        {/* Top Compact Header (Left toggle anchor strictly aligned with collapsed mini-bar at Δx=0, Δy=0) */}
        <header
          ref={headerRef}
          onDoubleClick={handleToggleCollapsed}
          style={{
            flex: 'none',
            height: '29px',
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            padding: '0 8px 0 6px',
            background: hudTheme.headerBg,
            borderBottom: `1px solid ${hudTheme.headerBorder}`,
            WebkitAppRegion: isUiLocked ? 'no-drag' : 'drag',
            fontFamily: 'var(--font-sans)',
            fontSize: fs(12),
          } as React.CSSProperties}
        >
          <button
            type="button"
            className={`d-hud-fold-btn${isUiLocked ? ' is-locked' : ''}`}
            data-hud-fold-btn="true"
            aria-expanded="true"
            aria-label="折叠为迷你条"
            title="折叠为单行迷你条（或双击标题栏）"
            onClick={(e) => {
              e.stopPropagation();
              handleToggleCollapsed();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <FoldTriangleIcon collapsed={false} />
          </button>

          <span
            style={{
              padding: '1px 6px',
              background: themeAccent,
              color: themeAccentFg,
              fontFamily: isAsciiBadge ? 'var(--font-mono)' : 'var(--font-sans)',
              fontWeight: 800,
              fontSize: fs(11.5),
              lineHeight: 1.25,
              borderRadius: '2px',
              flexShrink: 0,
            }}
          >
            {badgeLabel}
          </span>

          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: hudTheme.textSec, fontFamily: 'var(--font-sans)', fontSize: fs(12), fontWeight: 600 }}>
            {effectiveTab === 'dps'
              ? bossTeamData.bossName
              : [state.guide.compTitle, parsed?.difficulty].filter(Boolean).join(' · ') || `${PRODUCT_BRAND.shortName} 战术悬浮条`}
          </span>

          {isPeeking && (
            <span style={{ color: chart.ochreBright, fontSize: fs(10.5), fontWeight: 700, padding: '1px 5px', border: `1px solid color-mix(in srgb, ${chart.ochre} 45%, transparent)`, borderRadius: '2px', background: `color-mix(in srgb, ${chart.ochre} 12%, transparent)`, flexShrink: 0, whiteSpace: 'nowrap' }}>
              窥视
            </span>
          )}

          {/* Unified Mode Capsule */}
          {parsed && !isUiLocked && (
            <div
              role="tablist"
              aria-label="悬浮条视图切换"
              onDoubleClick={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: hudTheme.capsuleBg,
                border: `1px solid ${hudTheme.capsuleBorder}`,
                borderRadius: '2px',
                padding: '1px',
                gap: '1px',
                flexShrink: 0,
                WebkitAppRegion: 'no-drag',
              } as React.CSSProperties}
            >
              {([
                ['intel', '情报', brandAccent, brandFg],
                ...(!soloMode ? [['leak', currentRoundLeakCount > 0 ? `漏兜·${currentRoundLeakCount}` : '漏兜', currentRoundLeakCount > 0 ? hudTheme.warn : hudTheme.secondary, currentRoundLeakCount > 0 ? hudTheme.warnFg : hudTheme.secondaryFg] as const] : []),
                ...(isBossContext ? [['dps', 'DPS', hudTheme.danger, contrastInkForHex(hudTheme.danger)] as const] : []),
              ] as ReadonlyArray<readonly [HudTab, string, string, string]>).map(([id, label, activeBg, activeFg]) => {
                const active = effectiveTab === id;
                const isAsciiTab = id === 'dps';
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => handleSelectTab(id)}
                    style={{
                      padding: '2px 7px',
                      fontFamily: isAsciiTab ? 'var(--font-mono)' : 'var(--font-sans)',
                      fontSize: fs(11.5),
                      fontWeight: 700,
                      border: 'none',
                      borderRadius: '1px',
                      cursor: 'pointer',
                      lineHeight: 1.25,
                      color: active ? activeFg : hudTheme.textMuted,
                      background: active ? activeBg : 'transparent',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {isUiLocked ? (
            <span
              title="回主窗口或贴边抽屉点「解锁穿透」恢复"
              style={{ color: themeAccent, fontSize: fs(11), fontFamily: 'var(--font-sans)', flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              已穿透
            </span>
          ) : (
            <div
              onDoubleClick={(e) => e.stopPropagation()}
              style={{ display: 'inline-flex', gap: '3px', flexShrink: 0, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              {gameOverlayApi && !isOverlaySafeGpu && (
                <button
                  type="button"
                  aria-pressed={shopOverlayEnabled}
                  onClick={() => {
                    void gameOverlayApi.updatePrefs({ enabled: !shopOverlayEnabled })
                      .then(next => { if (next) setGameOverlayState(next); })
                      .catch(() => {});
                  }}
                  title={shopOverlayEnabled
                    ? '商店描框已开启（点击关闭）'
                    : '商店描框已关闭（点击开启）'}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: activeScale === 'sm' ? '2px 5px' : '2px 6px',
                    fontFamily: 'var(--font-sans)',
                    fontSize: fs(11),
                    fontWeight: 700,
                    lineHeight: 1.25,
                    color: shopOverlayEnabled ? chart.sage : hudTheme.textMuted,
                    border: `1px solid ${shopOverlayEnabled ? `color-mix(in srgb, ${chart.sage} 58%, transparent)` : hudTheme.controlBorder}`,
                    background: shopOverlayEnabled ? `color-mix(in srgb, ${chart.sage} 16%, transparent)` : hudTheme.controlBg,
                    borderRadius: '2px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Crosshair size={11} />
                  <span>{shopOverlayEnabled ? '描框' : '描框关'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleCycleScale}
                title={`切换尺寸：小 / 中 / 大（当前：${scaleSpec.label} ${scaleSpec.width}×${scaleSpec.height}）`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '2px 6px',
                  fontFamily: 'var(--font-sans)',
                  fontSize: fs(11),
                  fontWeight: 700,
                  lineHeight: 1.25,
                  color: hudTheme.textSec,
                  border: `1px solid ${hudTheme.controlBorder}`,
                  background: hudTheme.controlBg,
                  borderRadius: '2px',
                  cursor: 'pointer',
                }}
              >
                {scaleSpec.label}
              </button>
              {Boolean(hudApi?.expandDrawer) && (isEmulatorClientSource(state.clientSource) || Boolean(state.drawerCollapsed) || Boolean(state.canFocusMain)) && (() => {
                const isDrawerContext = isEmulatorClientSource(state.clientSource) || Boolean(state.drawerCollapsed);
                const expandLabel = isDrawerContext ? (isLiteBrand ? '侧栏' : '抽屉') : '主窗';
                const expandTitle = isDrawerContext
                  ? (isLiteBrand ? `展开右侧 ${emulatorShortLabel(state.clientSource)} 战报窄栏` : `展开右侧 ${emulatorShortLabel(state.clientSource)} 战术抽屉`)
                  : '展开 / 聚焦主控制台窗口';
                return (
                  <button
                    type="button"
                    onClick={() => void hudApi?.expandDrawer?.()}
                    title={expandTitle}
                    aria-label={expandTitle}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      padding: activeScale === 'sm' ? '2px 5px' : '2px 6px',
                      fontFamily: 'var(--font-sans)',
                      fontSize: fs(11.5),
                      fontWeight: 600,
                      lineHeight: 1.25,
                      color: hudTheme.secondary,
                      border: `1px solid color-mix(in srgb, ${hudTheme.secondary} 52%, transparent)`,
                      background: `color-mix(in srgb, ${hudTheme.secondary} 14%, transparent)`,
                      borderRadius: '2px',
                      cursor: 'pointer',
                    }}
                  >
                    <PanelRightOpen size={11} />
                    {activeScale !== 'sm' && <span>{expandLabel}</span>}
                  </button>
                );
              })()}
              <button
                type="button"
                disabled={lockDisabled}
                onClick={() => {
                  if (!lockDisabled) handleRequestManualLock();
                }}
                title="锁定鼠标穿透（回主窗口或贴边抽屉点「解锁穿透」恢复）"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  padding: '2px 6px',
                  fontFamily: 'var(--font-sans)',
                  fontSize: fs(11.5),
                  fontWeight: 600,
                  lineHeight: 1.25,
                  color: brandAccent,
                  border: `1px solid color-mix(in srgb, ${brandAccent} 48%, transparent)`,
                  background: `color-mix(in srgb, ${brandAccent} 12%, transparent)`,
                  borderRadius: '2px',
                  cursor: lockDisabled ? 'not-allowed' : 'pointer',
                  opacity: lockDisabled ? 0.45 : 1,
                }}
              >
                <Lock size={11} />穿透
              </button>
              <button
                type="button"
                onClick={() => void hudApi?.setOpen(false)}
                title="关闭悬浮条"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '2px 5px',
                  color: hudTheme.textMuted,
                  border: `1px solid ${hudTheme.controlBorder}`,
                  background: hudTheme.controlBg,
                  borderRadius: '2px',
                  cursor: 'pointer',
                }}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </header>

        {/* Scrollable Tactical Body */}
        <div
          className="d-hud-scroll"
          style={{
            flex: isSafeGpu ? '1 1 auto' : '0 1 auto',
            minHeight: 0,
            overflowY: Boolean(parsed) && effectiveTab === 'intel' && showAllWaves && !isUiLocked ? 'auto' : 'hidden',
            overflowX: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            fontFamily: 'var(--font-sans)',
          }}
        >
          {showR1LoadoutGuard && parsed && (
            <div
              role="alert"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '3px 8px',
                background: 'color-mix(in srgb, var(--partial, #f59e0b) 16%, transparent)',
                borderBottom: `1px solid color-mix(in srgb, var(--partial, #f59e0b) 48%, transparent)`,
                borderLeft: '3px solid var(--partial, #f59e0b)',
                fontSize: fs(11),
                lineHeight: 1.25,
                color: hudTheme.text,
                flexShrink: 0,
              }}
            >
              <b style={{ color: hudTheme.warn, flexShrink: 0 }}>R1 提示</b>
              <span
                style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                title={r1LoadoutMismatches.map(m => m.reasonText).join('；')}
              >
                {r1LoadoutMismatches.map(m => m.reasonText).join(' · ')}
              </span>
              {!isUiLocked && (
                <button
                  type="button"
                  aria-label="关闭开局技能模组提醒"
                  onClick={() => setR1GuardDismissedKey(matchKey)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: hudTheme.textSec,
                    cursor: 'pointer',
                    padding: '0 2px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          )}
          {!parsed ? (
            !isLiteBrand && state.guide?.compTitle ? (
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  padding: '7px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '6px',
                  overflow: 'hidden',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', minHeight: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                    <span
                      style={{
                        padding: '1px 6px',
                        borderRadius: '2px',
                        background: `color-mix(in srgb, ${brandAccent} 16%, transparent)`,
                        border: `1px solid color-mix(in srgb, ${brandAccent} 48%, transparent)`,
                        color: brandAccent,
                        fontFamily: 'var(--font-mono)',
                        fontSize: fs(11),
                        fontWeight: 800,
                        flexShrink: 0,
                      }}
                    >
                      R{String(state.guide.round || 1).padStart(2, '0')} 跟打
                    </span>
                    <strong
                      style={{
                        fontSize: fs(12.5),
                        color: hudTheme.text,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}
                    >
                      {state.guide.compTitle}
                    </strong>
                  </div>

                  {state.guide.paceTip && (
                    <p
                      style={{
                        margin: 0,
                        fontSize: fs(12),
                        lineHeight: 1.42,
                        color: hudTheme.textSec,
                        display: '-webkit-box',
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                      title={state.guide.paceTip}
                    >
                      {state.guide.paceTip}
                    </p>
                  )}

                  {(state.guide.suggestedOperators?.length ?? 0) > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', paddingTop: '2px' }}>
                      {(state.guide.suggestedOperators ?? []).slice(0, 6).map(opName => (
                        <span
                          key={opName}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '2px 6px 2px 3px',
                            borderRadius: '2px',
                            background: hudTheme.cardBg,
                            border: `1px solid ${hudTheme.cardBorder}`,
                            fontSize: fs(11),
                            color: hudTheme.textSec,
                          }}
                        >
                          <CompactOperatorBadge name={opName} size={avatarOpSize} />
                          <span>{opName}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', color: hudTheme.textMuted, fontSize: fs(11), borderTop: `1px solid ${hudTheme.headerBorder}`, paddingTop: '4px' }}>
                  <Unlock size={11} />
                  <span>等待对局实时信号…（进局自动同步牌池、出怪与 4 人漏兜）</span>
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px', color: hudTheme.textMuted, fontFamily: 'var(--font-sans)', fontSize: fs(12), gap: '6px' }}>
                <Unlock size={13} />
                等待对局实时信号 · 自动同步牌池、双波出怪、4 人漏兜盟约与 Boss DPS
              </div>
            )
          ) : effectiveTab === 'dps' ? (
            /* ===== TAB 3: Boss MMO Damage Meter & Live DPS ([4人榜 | 干员DPS]) ===== */
            <div style={{ flex: '1 0 auto', padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minHeight: `${Math.round(24 * scaleSpec.ratio)}px` }}>
                {bossTeamData.bossEnemyId && <EnemyAvatar id={bossTeamData.bossEnemyId} size={Math.round(22 * scaleSpec.ratio)} />}
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    position: 'relative',
                    height: `${Math.round(22 * scaleSpec.ratio)}px`,
                    background: `color-mix(in srgb, ${hudTheme.danger} 14%, ${hudTheme.trackBg})`,
                    border: `1px solid color-mix(in srgb, ${hudTheme.danger} 55%, transparent)`,
                    borderRadius: '2px',
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                    padding: '0 8px',
                    fontFamily: 'var(--font-sans)',
                    fontSize: fs(11.5),
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {bossTeamData.hpPct !== null && bossTeamData.hpPct > 0 ? (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: `${bossTeamData.hpPct}%`,
                        background: `linear-gradient(90deg, color-mix(in srgb, ${hudTheme.danger} 78%, #000000), color-mix(in srgb, ${hudTheme.warn} 72%, #000000))`,
                        opacity: 0.52,
                      }}
                    />
                  ) : !bossTeamData.defeated && bossTeamData.estRemainPct !== null && bossTeamData.estRemainPct > 0 ? (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: `${bossTeamData.estRemainPct}%`,
                        background: `linear-gradient(90deg, color-mix(in srgb, ${hudTheme.danger} 58%, transparent), color-mix(in srgb, ${hudTheme.warn} 38%, transparent))`,
                        transition: 'width 0.35s ease',
                      }}
                    />
                  ) : null}
                  <span style={{ position: 'relative', color: bossTeamData.defeated ? chart.sage : '#f8fafc', fontWeight: 700, whiteSpace: 'nowrap', textShadow: HUD_BAR_TEXT_SHADOW }}>
                    {bossTeamData.defeated
                      ? 'BOSS 已击破 · 0%'
                      : bossTeamData.hpPct !== null
                        ? `BOSS HP ${bossTeamData.hpPct}% · 余 ${formatTelemetryTotal(bossTeamData.bossHp ?? 0)}${bossTeamData.countdownSec !== null ? ` · 剩${Math.ceil(bossTeamData.countdownSec)}s` : ''}`
                        : bossTeamData.bossMaxHp !== null
                          ? `BOSS 总血 ${formatTelemetryTotal(bossTeamData.bossMaxHp)}${bossTeamData.observedPct > 0 ? ` · 已打${bossTeamData.observedPct}%` : ''}${bossTeamData.countdownSec !== null ? ` · 剩${Math.ceil(bossTeamData.countdownSec)}s` : ''}`
                          : 'BOSS 伤害统计'}
                  </span>
                  <span style={{ position: 'relative', color: '#e0f2fe', fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: HUD_BAR_TEXT_SHADOW }}>
                    {(() => {
                      const elapsedSuffix = fmtMmSs(bossElapsedSec) ? ` · ${fmtMmSs(bossElapsedSec)}` : '';
                      if (bossTeamData.hasServerTotals && bossTeamData.teamTotal > 0) {
                        return `${soloMode ? '总伤' : '4人总伤'} ${formatTelemetryTotal(bossTeamData.teamTotal)}${bossTeamData.teamDps ? ` · ${formatTelemetryRate(bossTeamData.teamDps)}` : ''}${elapsedSuffix}`;
                      }
                      if (!soloMode && bossTeamData.teamTotal > 0) {
                        if (bossTeamData.selfUplinkTotal > 0 && bossTeamData.teamTotal > bossTeamData.selfUplinkTotal) {
                          return `4人已计 ${formatTelemetryTotal(bossTeamData.teamTotal)}（我 ${formatTelemetryTotal(bossTeamData.selfUplinkTotal)}）${elapsedSuffix}`;
                        }
                        if (bossTeamData.selfUplinkTotal > 0) {
                          return `本家 ${formatTelemetryTotal(bossTeamData.selfUplinkTotal)}${elapsedSuffix}`;
                        }
                        return `4人已计 ${formatTelemetryTotal(bossTeamData.teamTotal)}${elapsedSuffix}`;
                      }
                      if (soloMode && bossTeamData.selfUplinkTotal > 0) {
                        return `总伤 ${formatTelemetryTotal(bossTeamData.selfUplinkTotal)}${elapsedSuffix}`;
                      }
                      if (liveTelemetryTotal > 0) {
                        return `${soloMode ? '总伤' : '实时总伤'} ${formatTelemetryTotal(liveTelemetryTotal)}${elapsedSuffix}`;
                      }
                      if (opRows.length > 0) {
                        return `单卡 ${formatTelemetryTotal(opRows.reduce((s, o) => s + o.damage, 0))}`;
                      }
                      return '等待伤害';
                    })()}
                  </span>
                </div>

                {!soloMode && opRows.length > 0 && bossTeamData.teamTotal > 0 && !isUiLocked && (
                  <div
                    style={{
                      display: 'inline-flex',
                      background: hudTheme.capsuleBg,
                      border: `1px solid color-mix(in srgb, ${hudTheme.danger} 45%, ${hudTheme.capsuleBorder})`,
                      borderRadius: '2px',
                      padding: '1px',
                      gap: '1px',
                      flexShrink: 0,
                    }}
                  >
                    {([
                      ['team', bossTeamData.hasServerTotals ? '4人结算' : '4人战况'],
                      ['ops', '单卡榜'],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setDpsSub(id)}
                        style={{
                          padding: '2px 6px',
                          fontFamily: 'var(--font-sans)',
                          fontSize: fs(11.5),
                          fontWeight: 700,
                          lineHeight: 1.25,
                          border: 'none',
                          borderRadius: '1px',
                          cursor: 'pointer',
                          color: effectiveDpsSub === id ? contrastInkForHex(hudTheme.danger) : chart.crimsonBright,
                          background: effectiveDpsSub === id ? hudTheme.danger : 'transparent',
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {effectiveDpsSub === 'team' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {(() => {
                    const rowH = Math.round(30 * scaleSpec.ratio);
                    return bossTeamData.rows.map(row => {
                      const isElim = Boolean(row.eliminated);
                      const hasResidualCap = !isElim && row.residualKind === 'cap' && row.residualValue !== null && row.residualValue !== undefined && row.residualValue > 0;
                      const capPct = hasResidualCap
                        ? computeFlooredBossHpPct(row.residualValue!, bossTeamData.bossMaxHp)
                        : null;
                      const pct = !isElim && row.damage > 0 ? Math.max(4, (row.damage / maxTeamDamage) * 100) : 0;
                      const seatHex = resolveSeatChartColor(chart, row.seat, row.isSelf);
                      const barBg = hudBarFill(seatHex, hudTheme.trackBg);
                      const isLowerBound = Boolean(row.isLowerBound ?? (row.sourceKind === 'milestone' || row.sourceKind === 'top3'));
                      const displayPct = Math.max(0, Math.min(100, Math.floor(row.displayPct)));
                      const below20 = !isElim && !hasResidualCap && !soloMode && row.damage > 0 && displayPct > 0 && displayPct < 20;
                      return (
                        <div
                          key={row.seat}
                          data-eliminated={isElim ? 'true' : undefined}
                          style={{
                            position: 'relative',
                            height: `${rowH}px`,
                            background: isElim ? `color-mix(in srgb, ${hudTheme.cardBg} 60%, transparent)` : hudTheme.cardBg,
                            border: `1px solid ${!isElim && row.isSelf ? `${brandAccent}aa` : hudTheme.cardBorder}`,
                            borderRadius: '2px',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            padding: '0 8px',
                            gap: '6px',
                            opacity: isElim ? 0.58 : 1,
                            fontFamily: 'var(--font-sans)',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {pct > 0 && (
                            <div
                              style={{
                                position: 'absolute',
                                left: 0,
                                top: 0,
                                bottom: 0,
                                width: `${pct}%`,
                                background: barBg,
                                boxShadow: `inset 0 -2px 0 color-mix(in srgb, ${seatHex} 88%, transparent)`,
                                pointerEvents: 'none',
                              }}
                            >
                              <span
                                aria-hidden="true"
                                style={{
                                  position: 'absolute',
                                  right: 0,
                                  bottom: 0,
                                  width: '2px',
                                  height: '4px',
                                  background: seatHex,
                                }}
                              />
                            </div>
                          )}
                          <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: fs(11.5), fontWeight: 800, color: isElim ? hudTheme.textMuted : (row.rank === 1 || row.isSelf ? '#f8fafc' : '#cbd5e1'), textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '22px' }}>
                            {isElim ? <Skull size={12} aria-hidden="true" /> : `#${row.rank}`}
                          </span>
                          {row.isSelf && (
                            <small style={{ position: 'relative', padding: '1px 4px', fontFamily: 'var(--font-sans)', fontSize: fs(11), lineHeight: 1.15, fontWeight: 800, background: brandAccent, color: brandFg, borderRadius: '2px', boxShadow: '0 1px 2px rgba(0, 0, 0, 0.48)' }}>
                              我
                            </small>
                          )}
                          <strong style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: row.isSelf ? 700 : 600, color: isElim ? hudTheme.textMuted : '#f8fafc', textDecoration: isElim ? 'line-through' : undefined, textShadow: HUD_BAR_TEXT_SHADOW }}>
                            {row.label}
                          </strong>
                          {isElim ? (
                            <span
                              style={{
                                position: 'relative',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '3px',
                                padding: '1px 6px',
                                borderRadius: '2px',
                                border: `1px dashed ${hudTheme.cardBorder}`,
                                background: 'rgba(6, 10, 16, 0.56)',
                                fontFamily: 'var(--font-sans)',
                                fontSize: fs(11),
                                fontWeight: 600,
                                color: hudTheme.textMuted,
                                whiteSpace: 'nowrap',
                                flexShrink: 0,
                              }}
                            >
                              R{row.elimRound}阵亡
                            </span>
                          ) : (
                            <>
                              {!bossTeamData.hasServerTotals && row.sourceKind !== 'none' && (
                                <span style={{ position: 'relative', fontFamily: 'var(--font-sans)', fontSize: fs(10.5), color: row.sourceKind === 'uplink' && row.isSelf ? '#f8fafc' : row.sourceKind === 'milestone' ? '#bae6fd' : '#e2e8f0', textShadow: HUD_BAR_TEXT_SHADOW, padding: '0 4px', borderRadius: '2px', border: `1px solid ${hudTheme.cardBorder}`, background: 'rgba(6, 10, 16, 0.78)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                                  {row.sourceKind === 'uplink'
                                    ? (row.isSelf ? '本家' : '实时')
                                    : row.sourceKind === 'top3'
                                      ? '前3单卡'
                                      : row.sourceKind === 'half_field_exact' || row.sourceKind === 'residual_exact'
                                        ? '推算'
                                        : '达标'}
                                </span>
                              )}
                              <b style={{ position: 'relative', fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: 800, color: row.damage > 0 ? '#f8fafc' : hudTheme.textMuted, textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '54px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                {hasResidualCap
                                  ? `≤${formatHudCnNumber(row.residualValue!)}`
                                  : row.damage > 0
                                    ? `${row.residualKind === 'exact' ? '≈' : isLowerBound ? '≥' : ''}${formatTelemetryTotal(row.damage)}`
                                    : (bossTeamData.hasServerTotals ? '0' : '待结算')}
                              </b>
                              {row.dps !== null && (
                                <span style={{ position: 'relative', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), fontWeight: row.isSelf ? 700 : 600, color: row.isSelf ? '#bae6fd' : '#e2e8f0', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '58px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                  {formatTelemetryRate(row.dps)}
                                </span>
                              )}
                              <span
                                data-below-20={below20 ? '1' : undefined}
                                style={{ position: 'relative', fontFamily: 'var(--font-mono)', fontSize: fs(12), fontWeight: 700, color: hasResidualCap ? hudTheme.textMuted : below20 ? hudTheme.warn : '#f8fafc', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '48px', textAlign: 'right' }}
                              >
                                {hasResidualCap
                                  ? (bossTeamData.bossMaxHp && capPct !== null ? `≤${capPct}%` : '上限')
                                  : row.damage > 0 || row.flooredBossHpPct !== null
                                    ? `${bossTeamData.bossMaxHp ? '血' : ''}${isLowerBound ? '≥' : ''}${displayPct}%`
                                    : '—'}
                              </span>
                            </>
                          )}
                        </div>
                      );
                    });
                  })()}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: displayedOpRows.length >= 5 ? '3px' : '4px' }}>
                  {displayedOpRows.map((op, i) => {
                    const pct = Math.max(4, (op.damage / maxOpDamage) * 100);
                    const rowH = Math.round((displayedOpRows.length >= 5 ? 26 : 29) * scaleSpec.ratio);
                    const barHex = !soloMode && op.seat !== undefined
                      ? resolveSeatChartColor(chart, op.seat, Boolean(op.isSelf))
                      : chart.series[i % chart.series.length];
                    const barBg = hudBarFill(barHex, hudTheme.trackBg);
                    return (
                      <div
                        key={op.key}
                        style={{
                          position: 'relative',
                          height: `${rowH}px`,
                          background: hudTheme.cardBg,
                          border: `1px solid ${i === 0 ? `color-mix(in srgb, ${barHex} 68%, transparent)` : hudTheme.cardBorder}`,
                          borderRadius: '2px',
                          overflow: 'hidden',
                          display: 'flex',
                          alignItems: 'center',
                          padding: '0 8px',
                          gap: '6px',
                          fontFamily: 'var(--font-sans)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <div
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            bottom: 0,
                            width: `${pct}%`,
                            background: barBg,
                            boxShadow: `inset 0 -2px 0 color-mix(in srgb, ${barHex} 88%, transparent)`,
                            pointerEvents: 'none',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              right: 0,
                              bottom: 0,
                              width: '2px',
                              height: '4px',
                              background: barHex,
                            }}
                          />
                        </div>
                        <span style={{ position: 'relative', fontFamily: 'var(--font-mono)', fontSize: fs(11.5), fontWeight: 800, color: i === 0 ? '#f8fafc' : '#cbd5e1', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '22px' }}>
                          #{i + 1}
                        </span>
                        <span style={{ position: 'relative', display: 'inline-flex' }}>
                          <CompactOperatorBadge name={op.name} charId={op.charId} size={avatarOpSize} />
                        </span>
                        <strong style={{ position: 'relative', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: 700, color: '#f8fafc', textShadow: HUD_BAR_TEXT_SHADOW }}>
                          {op.name}
                          {op.owner && (
                            <span style={{ marginLeft: '5px', fontSize: fs(10.5), fontWeight: op.isSelf ? 650 : 500, color: op.isSelf ? '#bae6fd' : '#e2e8f0', textShadow: HUD_BAR_TEXT_SHADOW }}>
                              · {op.owner}
                            </span>
                          )}
                        </strong>
                        <b style={{ position: 'relative', fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: 800, color: '#f8fafc', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '54px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {formatTelemetryTotal(op.damage)}
                        </b>
                        <span style={{ position: 'relative', fontFamily: op.dps !== null ? 'var(--font-sans)' : 'var(--font-mono)', fontSize: fs(11.5), fontWeight: i === 0 ? 700 : 600, color: i === 0 ? '#bae6fd' : '#e2e8f0', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '58px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {op.dps !== null
                            ? formatTelemetryRate(op.dps)
                            : op.bossHpPct !== null && op.bossHpPct !== undefined
                              ? `血${Math.max(0, Math.min(100, Math.floor(op.bossHpPct)))}%`
                              : `${(op.share * 100).toFixed(1)}%`}
                        </span>
                        {op.dps !== null && (
                          <span style={{ position: 'relative', fontFamily: 'var(--font-mono)', fontSize: fs(12), fontWeight: 700, color: '#f8fafc', textShadow: HUD_BAR_TEXT_SHADOW, minWidth: '42px', textAlign: 'right' }}>
                            {(op.share * 100).toFixed(1)}%
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : effectiveTab === 'leak' ? (() => {
            const leakCompactSm = activeScale === 'sm' && leakData.enemies.length > 0;
            return (
            /* ===== TAB 2: 漏兜 2×2 紧凑宽卡（含 4 人已激活盟约）+ 零漏自动折叠底栏 ===== */
            <div style={{ flex: '1 0 auto', padding: leakCompactSm ? '3px 8px' : '4px 8px', display: 'flex', flexDirection: 'column', gap: leakCompactSm ? '2px' : '3px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minHeight: `${Math.round(20 * scaleSpec.ratio)}px` }}>
                <div
                  style={{
                    display: 'inline-flex',
                    background: hudTheme.capsuleBg,
                    border: `1px solid ${hudTheme.capsuleBorder}`,
                    borderRadius: '2px',
                    padding: '1px',
                    gap: '1px',
                  }}
                >
                  <button
                    type="button"
                    disabled={isUiLocked}
                    onClick={() => setLeakCumulative(true)}
                    style={{
                      padding: '1px 7px',
                      fontFamily: 'var(--font-sans)',
                      fontSize: fs(11.5),
                      fontWeight: 700,
                      lineHeight: 1.2,
                      border: 'none',
                      borderRadius: '1px',
                      cursor: isUiLocked ? 'default' : 'pointer',
                      background: leakCumulative ? hudTheme.secondary : 'transparent',
                      color: leakCumulative ? hudTheme.secondaryFg : hudTheme.textMuted,
                    }}
                  >
                    累计
                  </button>
                  <button
                    type="button"
                    disabled={isUiLocked}
                    onClick={() => { setLeakCumulative(false); setLeakSelectedRound(roundNo); }}
                    style={{
                      padding: '1px 7px',
                      fontFamily: 'var(--font-sans)',
                      fontSize: fs(11.5),
                      fontWeight: 700,
                      lineHeight: 1.2,
                      border: 'none',
                      borderRadius: '1px',
                      cursor: isUiLocked ? 'default' : 'pointer',
                      background: !leakCumulative ? hudTheme.warn : 'transparent',
                      color: !leakCumulative ? hudTheme.warnFg : hudTheme.textMuted,
                    }}
                  >
                    单回合
                  </button>
                </div>

                {!isUiLocked && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    <button
                      type="button"
                      onClick={() => stepLeakRound(-1)}
                      title="上一回合"
                      style={{ display: 'inline-grid', placeItems: 'center', width: '18px', height: '18px', padding: 0, background: hudTheme.controlBg, border: `1px solid ${hudTheme.controlBorder}`, color: brandAccent, borderRadius: '2px', cursor: 'pointer' }}
                    >
                      <ChevronLeft size={12} />
                    </button>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: fs(11.5), fontWeight: 700, color: hudTheme.text, minWidth: '40px', textAlign: 'center', lineHeight: 1.2 }}>
                      {leakCumulative ? `R1-${roundNo}` : `R${String(leakSelectedRound).padStart(2, '0')}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => stepLeakRound(1)}
                      title="下一回合"
                      style={{ display: 'inline-grid', placeItems: 'center', width: '18px', height: '18px', padding: 0, background: hudTheme.controlBg, border: `1px solid ${hudTheme.controlBorder}`, color: brandAccent, borderRadius: '2px', cursor: 'pointer' }}
                    >
                      <ChevronRight size={12} />
                    </button>
                  </div>
                )}

                <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), lineHeight: 1.3, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                  <span
                    style={{
                      padding: '0 6px',
                      borderRadius: '2px',
                      background: leakData.totalLeaks > 0 ? `color-mix(in srgb, ${chart.ochre} 20%, transparent)` : hudTheme.cardBg,
                      border: `1px solid ${leakData.totalLeaks > 0 ? `color-mix(in srgb, ${chart.ochre} 78%, transparent)` : hudTheme.cardBorder}`,
                      color: leakData.totalLeaks > 0 ? chart.ochreBright : hudTheme.textMuted,
                    }}
                  >
                    漏 {leakData.totalLeaks || (leakData.leaksKnown ? 0 : '—')}
                  </span>
                  <span
                    style={{
                      padding: '0 6px',
                      borderRadius: '2px',
                      background: leakData.totalAssisted > 0 ? `color-mix(in srgb, ${chart.blue} 18%, transparent)` : hudTheme.cardBg,
                      border: `1px solid ${leakData.totalAssisted > 0 ? `color-mix(in srgb, ${chart.blue} 78%, transparent)` : hudTheme.cardBorder}`,
                      color: leakData.totalAssisted > 0 ? chart.blue : hudTheme.textMuted,
                    }}
                  >
                    兜 {leakData.totalAssisted || (leakData.assistsKnown ? 0 : '—')}
                  </span>
                  <span
                    style={{
                      padding: '0 6px',
                      borderRadius: '2px',
                      background: leakData.totalEscaped > 0 ? `color-mix(in srgb, ${chart.crimson} 24%, transparent)` : hudTheme.cardBg,
                      border: `1px solid ${leakData.totalEscaped > 0 ? `color-mix(in srgb, ${chart.crimson} 85%, transparent)` : hudTheme.cardBorder}`,
                      color: leakData.totalEscaped > 0 ? chart.crimsonBright : hudTheme.textMuted,
                    }}
                  >
                    {leakData.totalEscaped > 0 ? `逃 ${leakData.totalEscaped}` : leakData.escapesKnown ? '零逃' : '逃 —'}
                  </span>
                </div>
              </div>

              {/* 2×2 Wide Player Cards (昵称 + ♥HP + 本数 + 实时盟约 + 双轨 兜/漏) */}
              <div style={{ display: 'grid', gridTemplateColumns: soloMode ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))', gap: leakCompactSm ? '2px 4px' : '3px 4px' }}>
                {(() => {
                  const maxMetric = Math.max(1, ...leakData.cards.map(c => Math.max(c.leaked, c.assisted)));
                  const bondPad = activeScale === 'sm' ? '0 3px' : '0 4px';
                  const bondGap = activeScale === 'sm' ? '2px' : '3px';
                  return leakData.cards.map((card, cardIdx) => {
                    const assistPct = (card.assisted / maxMetric) * 100;
                    const coveredPct = (card.covered / maxMetric) * 100;
                    const escapedPct = (card.escaped / maxMetric) * 100;
                    const leakDisplay = card.leaked === 0
                      ? card.leakKnown ? '0' : '—'
                      : metricText({ value: card.leaked, quality: card.leakQuality });
                    const allBondsTitle = formatCovenantsTooltip(card.bonds.all);
                    const bondsExpanded = !isUiLocked && expandedBondSeat === card.seat && card.bonds.all.length > 0;
                    return (
                      <div
                        key={card.seat}
                        style={{
                          position: 'relative',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: leakCompactSm ? '1px' : '1.5px',
                          padding: leakCompactSm ? '2px 6px' : '3px 6px',
                          lineHeight: leakCompactSm ? 1.18 : 1.25,
                          background: card.eliminated
                            ? `color-mix(in srgb, ${hudTheme.cardBg} 58%, transparent)`
                            : card.isSelf
                              ? `color-mix(in srgb, ${brandAccent} 10%, ${hudTheme.cardBg})`
                              : card.escaped > 0
                                ? `color-mix(in srgb, ${chart.crimson} 12%, ${hudTheme.cardBg})`
                                : hudTheme.cardBg,
                          border: `1px solid ${card.isSelf ? `${brandAccent}99` : card.escaped > 0 ? `color-mix(in srgb, ${chart.crimson} 55%, transparent)` : hudTheme.cardBorder}`,
                          borderRadius: '2px',
                          opacity: card.eliminated ? 0.58 : 1,
                          fontFamily: 'var(--font-sans)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0, flex: 1 }}>
                            {card.isSelf && (
                              <small style={{ padding: '0 4px', fontFamily: 'var(--font-sans)', fontSize: fs(11), lineHeight: 1.2, fontWeight: 800, background: brandAccent, color: brandFg, borderRadius: '2px', flexShrink: 0 }}>
                                我
                              </small>
                            )}
                            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: card.isSelf ? 700 : 600, color: card.isSelf ? brandAccent : hudTheme.text }}>
                              {card.label}
                            </span>
                          </div>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0, fontFamily: 'var(--font-sans)', fontSize: fs(11.5) }}>
                            {card.eliminated ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px', color: chart.crimsonBright, fontWeight: 700, fontSize: fs(11) }}>
                                <Skull size={11} />R{card.elimRound}出局
                              </span>
                            ) : (
                              <>
                                <b style={{ fontFamily: 'var(--font-mono)', fontSize: fs(11.5), color: (card.hp ?? 99) <= 5 ? chart.crimsonBright : (card.hp ?? 0) >= 15 ? chart.sage : hudTheme.textSec }}>
                                  ♥{card.hp ?? '—'}
                                </b>
                                {card.shopLevel && (
                                  <span style={{ padding: '0 4px', borderRadius: '2px', background: `color-mix(in srgb, ${hudTheme.secondary} 14%, transparent)`, border: `1px solid color-mix(in srgb, ${hudTheme.secondary} 45%, transparent)`, color: hudTheme.secondary, fontFamily: 'var(--font-sans)', fontWeight: 700, fontSize: fs(11), lineHeight: 1.2 }}>
                                    {card.shopLevel}本
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {!card.eliminated && card.bonds.shown.length > 0 && (
                          <div
                            title={allBondsTitle}
                            style={{ display: 'flex', alignItems: 'center', gap: bondGap, overflow: 'hidden', flexWrap: 'nowrap', minWidth: 0 }}
                          >
                            {card.bonds.shown.map(b => {
                              const isMax = b.tierTone === 'max';
                              const isHigh = b.tierTone === 'high';
                              return (
                                <span
                                  key={b.name}
                                  data-tier={b.tierTone ?? 'normal'}
                                  title={formatCovenantChipTitle(b)}
                                  style={{
                                    padding: bondPad,
                                    fontFamily: 'var(--font-sans)',
                                    fontSize: fs(10.5),
                                    lineHeight: 1.22,
                                    fontWeight: 700,
                                    fontVariantNumeric: 'tabular-nums',
                                    borderRadius: '2px',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                    background: isMax
                                      ? `linear-gradient(90deg, color-mix(in srgb, ${chart.ochre} 32%, transparent), color-mix(in srgb, ${brandAccent} 22%, transparent))`
                                      : isHigh
                                        ? `color-mix(in srgb, ${chart.ochre} 18%, transparent)`
                                        : b.active
                                          ? `color-mix(in srgb, ${hudTheme.secondary} 16%, transparent)`
                                          : `color-mix(in srgb, ${hudTheme.textMuted} 16%, transparent)`,
                                    border: `1px solid ${isMax
                                      ? chart.ochre
                                      : isHigh
                                        ? `color-mix(in srgb, ${chart.ochre} 72%, transparent)`
                                        : b.active
                                          ? `color-mix(in srgb, ${hudTheme.secondary} 48%, transparent)`
                                          : `color-mix(in srgb, ${hudTheme.textMuted} 34%, transparent)`}`,
                                    color: isMax ? chart.ochreBright : isHigh ? chart.ochre : b.active ? hudTheme.secondary : hudTheme.textSec,
                                  }}
                                >
                                  {formatCovenantChipLabel(b, 'narrow')}
                                </span>
                              );
                            })}
                            {card.bonds.hiddenCount > 0 && (
                              isUiLocked ? (
                                <span
                                  title={allBondsTitle}
                                  style={{
                                    padding: bondPad,
                                    fontSize: fs(10.5),
                                    lineHeight: 1.22,
                                    fontWeight: 800,
                                    borderRadius: '2px',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                    color: hudTheme.secondary,
                                    background: `color-mix(in srgb, ${hudTheme.secondary} 14%, transparent)`,
                                    border: `1px solid color-mix(in srgb, ${hudTheme.secondary} 45%, transparent)`,
                                    fontFamily: 'var(--font-mono)',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  +{card.bonds.hiddenCount}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  data-bond-popover="true"
                                  title={allBondsTitle}
                                  onClick={() => setExpandedBondSeat(prev => (prev === card.seat ? null : card.seat))}
                                  style={{
                                    padding: bondPad,
                                    fontSize: fs(10.5),
                                    lineHeight: 1.22,
                                    fontWeight: 800,
                                    borderRadius: '2px',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                    cursor: 'pointer',
                                    color: bondsExpanded ? contrastInkForHex(hudTheme.secondary) : hudTheme.secondary,
                                    background: bondsExpanded ? hudTheme.secondary : `color-mix(in srgb, ${hudTheme.secondary} 16%, transparent)`,
                                    border: `1px solid color-mix(in srgb, ${hudTheme.secondary} 55%, transparent)`,
                                    fontFamily: 'var(--font-mono)',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  +{card.bonds.hiddenCount}
                                </button>
                              )
                            )}
                          </div>
                        )}

                        {bondsExpanded && (
                          <div
                            role="dialog"
                            data-bond-popover="true"
                            aria-label={`${card.label} 全部盟约`}
                            onClick={() => setExpandedBondSeat(null)}
                            style={{
                              position: 'absolute',
                              ...(cardIdx < 2 ? { top: '20px' } : { bottom: '20px' }),
                              left: '4px',
                              right: '4px',
                              zIndex: 20,
                              padding: '4px 6px',
                              background: hudTheme.surfaceSolid,
                              border: `1px solid color-mix(in srgb, ${chart.ochre} 68%, transparent)`,
                              borderRadius: '2px',
                              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.72)',
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: '3px',
                              cursor: 'pointer',
                            }}
                          >
                            {card.bonds.all.map(b => (
                              <span
                                key={b.name}
                                title={formatCovenantChipTitle(b)}
                                style={{
                                  padding: '0 4px',
                                  borderRadius: '2px',
                                  fontSize: fs(10.5),
                                  lineHeight: 1.25,
                                  fontWeight: 700,
                                  whiteSpace: 'nowrap',
                                  fontVariantNumeric: 'tabular-nums',
                                  background: b.tierTone === 'max'
                                    ? `color-mix(in srgb, ${chart.ochre} 28%, transparent)`
                                    : b.tierTone === 'high'
                                      ? `color-mix(in srgb, ${chart.ochre} 16%, transparent)`
                                      : `color-mix(in srgb, ${hudTheme.secondary} 14%, transparent)`,
                                  border: `1px solid ${b.tierTone === 'max' || b.tierTone === 'high' ? `color-mix(in srgb, ${chart.ochre} 68%, transparent)` : `color-mix(in srgb, ${hudTheme.secondary} 45%, transparent)`}`,
                                  color: b.tierTone === 'max' ? chart.ochreBright : b.tierTone === 'high' ? chart.ochre : hudTheme.secondary,
                                }}
                              >
                                {formatCovenantChipLabel(b, 'full')}
                              </span>
                            ))}
                          </div>
                        )}

                        {!card.eliminated && (
                          <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), lineHeight: 1.2, fontWeight: 700 }}>
                              <span style={{ color: card.assisted > 0 ? chart.blue : hudTheme.textMuted, flexShrink: 0 }}>兜</span>
                              <div style={{ flex: 1, height: '5px', background: hudTheme.trackBg, border: `1px solid ${hudTheme.trackBorder}`, borderRadius: '2px', overflow: 'hidden', display: 'flex' }}>
                                {assistPct > 0 && <span style={{ width: `${assistPct}%`, background: chart.blue }} />}
                              </div>
                              <span style={{ fontFamily: 'var(--font-mono)', color: card.assisted > 0 ? chart.blue : hudTheme.textMuted, flexShrink: 0, minWidth: '22px', textAlign: 'right' }}>
                                {card.assisted > 0 ? `+${card.assisted}` : card.assistKnown ? '0' : '—'}
                              </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), lineHeight: 1.2, fontWeight: 700 }}>
                              <span style={{ color: card.escaped > 0 ? chart.crimsonBright : card.leaked > 0 ? chart.ochreBright : hudTheme.textMuted, flexShrink: 0 }}>漏</span>
                              <div style={{ flex: 1, height: '5px', background: hudTheme.trackBg, border: `1px solid ${hudTheme.trackBorder}`, borderRadius: '2px', overflow: 'hidden', display: 'flex' }}>
                                {coveredPct > 0 && <span style={{ width: `${coveredPct}%`, background: hudTheme.warn }} />}
                                {escapedPct > 0 && <span style={{ width: `${escapedPct}%`, background: chart.crimson }} />}
                              </div>
                              <span style={{ fontFamily: 'var(--font-sans)', flexShrink: 0, minWidth: '22px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                {card.leaked === 0 ? (
                                  <span style={{ color: hudTheme.textMuted }}>{leakDisplay}</span>
                                ) : card.escaped === 0 ? (
                                  <span style={{ color: chart.ochreBright }}>{leakDisplay}</span>
                                ) : (
                                  <>
                                    <span style={{ color: chart.ochreBright }}>{leakDisplay}</span>
                                    <span style={{ color: chart.crimsonBright, marginLeft: '3px' }}>逃{card.escaped}</span>
                                  </>
                                )}
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>

              {/* Auto-Collapsed Bottom Leaked Enemy Icons (hidden when 0 leaked enemies!) */}
              {leakData.enemies.length > 0 && (() => {
                const maxEnemies = activeScale === 'sm' ? 3 : 4;
                const restCount = leakData.enemies.length - maxEnemies;
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px', padding: leakCompactSm ? '1px 6px' : '1.5px 6px', background: 'rgba(255,77,79,0.08)', border: '1px solid rgba(255,77,79,0.28)', borderRadius: '2px', minHeight: leakCompactSm ? '18px' : '20px', lineHeight: 1.2 }}>
                    <span style={{ fontFamily: 'var(--font-sans)', fontSize: fs(11.5), fontWeight: 700, color: '#fb923c', flexShrink: 0 }}>
                      {leakCumulative ? `累计高漏(${leakData.totalLeaks})` : `R${String(leakSelectedRound).padStart(2, '0')}漏怪`}
                    </span>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden' }}>
                      {leakData.enemies.slice(0, maxEnemies).map(e => (
                        <span
                          key={e.id}
                          title={`${e.name} ×${e.count}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            minWidth: 0,
                            padding: '0.5px 5px 0.5px 2px',
                            background: '#221215',
                            border: '1px solid rgba(255, 77, 79, 0.45)',
                            borderRadius: '2px',
                            fontFamily: 'var(--font-sans)',
                            fontSize: fs(11.5),
                            color: '#e2e8f0',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                            <EnemyAvatar id={e.id} size={avatarEnemySize} />
                          </span>
                          <span title={e.name} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {e.name.length > 5 ? e.name.slice(0, 5) : e.name}
                          </span>
                          <b style={{ fontFamily: 'var(--font-mono)', color: '#fca5a5', fontSize: fs(11), flexShrink: 0 }}>×{e.count}</b>
                        </span>
                      ))}
                      {restCount > 0 && (
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: fs(11), color: '#94a3b8', flexShrink: 0 }}>
                          +{restCount}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
            );
          })() : (
            /* ===== TAB 1: 情报（心仪牌池 + 未来两/三波单行同屏预报 + Full 节奏提示）===== */
            <>
              {fullGuideText && (
                <div
                  role={!isUiLocked ? 'button' : undefined}
                  tabIndex={!isUiLocked ? 0 : undefined}
                  aria-expanded={!isUiLocked ? paceTipExpanded : undefined}
                  onClick={() => {
                    if (!isUiLocked) setPaceTipExpanded(v => !v);
                  }}
                  onKeyDown={(e) => {
                    if (!isUiLocked && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      setPaceTipExpanded(v => !v);
                    }
                  }}
                  style={{
                    flex: 'none',
                    padding: activeScale === 'sm' ? '3px 8px' : '4px 8px',
                    borderBottom: `1px solid ${hudTheme.headerBorder}`,
                    background: paceTipExpanded ? `color-mix(in srgb, ${brandAccent} 12%, transparent)` : `color-mix(in srgb, ${brandAccent} 6%, transparent)`,
                    fontFamily: 'var(--font-sans)',
                    fontSize: fs(11.5),
                    lineHeight: activeScale === 'sm' ? 1.32 : 1.38,
                    color: hudTheme.text,
                    cursor: isUiLocked ? 'default' : 'pointer',
                    ...(paceTipExpanded
                      ? {}
                      : {
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }),
                  }}
                  title={
                    isManualGuidePreview
                      ? `[R${String(state.guide.round).padStart(2, '0')} 手动预览] ${fullGuideText}`
                      : isUiLocked
                        ? fullGuideText
                        : `${fullGuideText}（点击${paceTipExpanded ? '收起' : '展开全文'}）`
                  }
                >
                  {isManualGuidePreview && (
                    <span style={{ color: brandAccent, fontWeight: 800, marginRight: '5px' }}>
                      [R{String(state.guide.round).padStart(2, '0')} 手动预览]
                    </span>
                  )}
                  {fullGuideText}
                </div>
              )}

              <div style={{ flex: '1 0 auto', padding: activeScale === 'sm' ? '4px 8px' : '5px 8px', display: 'flex', flexDirection: 'column', gap: activeScale === 'sm' ? '4px' : '6px' }}>
                {parsed.deckPool && trackedOps.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), color: hudTheme.textMuted }}>
                      <span style={{ color: chart.blue, fontWeight: 700 }}>
                        {trackedSource === 'wishlist'
                          ? `// 心仪牌池 · ${liveShopLevel}本`
                          : trackedSource === 'comp'
                            ? `// 核心牌池 · ${liveShopLevel}本`
                            : `// 热门牌池 · ${liveShopLevel}本`}
                      </span>
                      <span style={{ fontFamily: 'var(--font-sans)', color: emptyAlertCount > 0 ? chart.crimsonBright : hudTheme.textMuted }}>
                        {emptyAlertCount > 0 ? `池空告警 ${emptyAlertCount}` : `单刷 ${parsed.deckPool.shopSlots[liveShopLevel]?.char ?? 4} 格`}
                      </span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '4px' }}>
                      {trackedOps.map(op => {
                        const odds = computeOperatorOdds(parsed.deckPool!, op, liveShopLevel);
                        const inSelfShop = selfSeat !== null && op.inShopSeats.includes(selfSeat);
                        const isEmpty = odds.status === 'empty' || op.remaining === 0;
                        const isLocked = odds.status === 'locked';
                        return (
                          <div
                            key={`${op.charId}:${op.tier}`}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                              padding: activeScale === 'sm' ? '3px 6px 3px 4px' : '3.5px 6px 3.5px 4px',
                              background: isEmpty ? `color-mix(in srgb, ${chart.crimson} 12%, ${hudTheme.cardBg})` : inSelfShop ? `color-mix(in srgb, ${chart.ochre} 12%, ${hudTheme.cardBg})` : hudTheme.cardBg,
                              border: `1px solid ${isEmpty ? `color-mix(in srgb, ${chart.crimson} 54%, transparent)` : inSelfShop ? `color-mix(in srgb, ${chart.ochre} 50%, transparent)` : hudTheme.cardBorder}`,
                              borderLeft: isEmpty ? `2px solid ${chart.crimson}` : inSelfShop ? `2px solid ${chart.ochre}` : `2px solid ${hudTheme.controlBorder}`,
                              borderRadius: '2px',
                              minWidth: 0,
                              fontFamily: 'var(--font-sans)',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            <CompactOperatorBadge name={op.name} charId={op.charId} size={avatarOpSize} />
                            <span style={{ color: isEmpty ? chart.crimsonBright : hudTheme.text, fontFamily: 'var(--font-sans)', fontSize: fs(12.5), fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                              {op.name}
                            </span>
                            {inSelfShop ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0, fontFamily: 'var(--font-sans)', fontSize: fs(11.5) }}>
                                <b style={{ color: chart.ochreBright }}>在售</b>
                                <small style={{ fontSize: fs(11.5), color: hudTheme.textMuted }}>剩{op.remaining}</small>
                              </span>
                            ) : isEmpty ? (
                              <span style={{ flexShrink: 0, color: chart.crimsonBright, fontFamily: 'var(--font-sans)', fontSize: fs(11.5), fontWeight: 700 }}>
                                池空 0/{op.totalCopies}
                              </span>
                            ) : isLocked ? (
                              <span style={{ flexShrink: 0, color: hudTheme.textMuted, fontFamily: 'var(--font-sans)', fontSize: fs(11.5) }}>
                                {odds.tripleDiscoverProb !== null
                                  ? `三连${fmtHudPct(odds.tripleDiscoverProb)}`
                                  : `${op.tier}本 剩${op.remaining}`}
                              </span>
                            ) : (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0, fontFamily: 'var(--font-sans)', fontSize: fs(11.5) }}>
                                <small style={{ fontSize: fs(11.5), color: hudTheme.textMuted }}>剩{op.remaining}</small>
                                <b style={{ fontFamily: 'var(--font-mono)', fontSize: fs(12), color: odds.perRollProb >= 0.25 ? chart.ochreBright : chart.blue }}>
                                  {fmtHudPct(odds.perRollProb)}
                                </b>
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {waveDisplayRows.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: 'var(--font-sans)', fontSize: fs(11.5), color: hudTheme.textMuted }}>
                      <span style={{ color: hudTheme.secondary, fontWeight: 700 }}>
                        {showAllWaves
                          ? `// 全波次出怪 · ${allWaveRounds.length} 波`
                          : `// 近期出怪 · ${waveDisplayRows.map(w => `R${w.round}`).join(' · ')}`}
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                        {allWaveRounds.length > 1 && !isUiLocked && (
                          <button
                            type="button"
                            onClick={() => setShowAllWaves(v => !v)}
                            style={{
                              padding: '1px 6px',
                              fontFamily: 'var(--font-sans)',
                              fontSize: fs(11),
                              fontWeight: 700,
                              borderRadius: '2px',
                              cursor: 'pointer',
                              border: `1px solid color-mix(in srgb, ${hudTheme.secondary} 55%, transparent)`,
                              background: showAllWaves ? hudTheme.secondary : `color-mix(in srgb, ${hudTheme.secondary} 14%, transparent)`,
                              color: showAllWaves ? hudTheme.secondaryFg : hudTheme.secondary,
                            }}
                          >
                            {showAllWaves ? '收起' : `完整(${allWaveRounds.length})`}
                          </button>
                        )}
                      </div>
                    </div>

                    {showAllWaves ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        {allWaveRounds.map(w => {
                          const isCur = w.round === roundNo;
                          const isNext = w.round === spawnRound && spawnIsNext;
                          const isBossWave = bossRoundSet.has(w.round) || w.enemies.some(e => e.boss);
                          const isPast = w.round < roundNo;
                          return (
                            <div
                              key={w.round}
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '5px',
                                padding: '3px 5px',
                                background: isCur ? `color-mix(in srgb, ${brandAccent} 10%, ${hudTheme.cardBg})` : isNext ? `color-mix(in srgb, ${hudTheme.secondary} 10%, ${hudTheme.cardBg})` : isBossWave ? `color-mix(in srgb, ${chart.crimson} 12%, ${hudTheme.cardBg})` : hudTheme.cardBg,
                                borderLeft: `2px solid ${isBossWave ? chart.crimson : isCur ? brandAccent : isNext ? hudTheme.secondary : hudTheme.cardBorder}`,
                                opacity: isPast ? 0.55 : 1,
                              }}
                            >
                              <span
                                style={{
                                  flexShrink: 0,
                                  minWidth: '34px',
                                  textAlign: 'center',
                                  padding: '1px 4px',
                                  borderRadius: '2px',
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: fs(11),
                                  fontWeight: 800,
                                  background: isBossWave ? chart.crimson : isCur ? brandAccent : isNext ? hudTheme.secondary : hudTheme.controlBg,
                                  color: isBossWave ? contrastInkForHex(chart.crimson) : isCur ? brandFg : isNext ? hudTheme.secondaryFg : hudTheme.textSec,
                                }}
                              >
                                R{String(w.round).padStart(2, '0')}
                              </span>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', flex: 1, minWidth: 0 }}>
                                {w.enemies.map(sp => (
                                  <span
                                    key={`${w.round}-${sp.id}-${sp.name}`}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px',
                                      padding: '1px 5px 1px 2px',
                                      background: hudTheme.trackBg,
                                      border: `1px solid ${sp.boss ? `color-mix(in srgb, ${chart.crimson} 58%, transparent)` : hudTheme.cardBorder}`,
                                      borderRadius: '2px',
                                      fontFamily: 'var(--font-sans)',
                                      fontSize: fs(11.5),
                                      color: hudTheme.text,
                                    }}
                                  >
                                    <EnemyAvatar id={sp.id} size={avatarEnemySize} />
                                    <span>{sp.name}</span>
                                    {sp.count !== null && (
                                      <b style={{ fontFamily: 'var(--font-mono)', color: sp.boss ? chart.crimsonBright : brandAccent, fontSize: fs(11) }}>
                                        ×{sp.count}
                                      </b>
                                    )}
                                  </span>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      /* Full-Width Multi-Wave Stack: 近 2~3 波逐行全宽；单波残局有留白时适度折行 */
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                        {waveDisplayRows.map((w, idx) => {
                          const shownEnemies = w.enemies.slice(0, w.maxItems);
                          const hiddenWaves = w.enemies.length - shownEnemies.length;
                          return (
                            <div
                              key={w.key}
                              style={{
                                display: 'flex',
                                alignItems: w.wrapAll ? 'flex-start' : 'center',
                                gap: '5px',
                                padding: '3px 5px',
                                background: w.isBossWave
                                  ? `color-mix(in srgb, ${chart.crimson} 12%, ${hudTheme.cardBg})`
                                  : idx === 0
                                    ? `color-mix(in srgb, ${hudTheme.secondary} 10%, ${hudTheme.cardBg})`
                                    : hudTheme.cardBg,
                                border: `1px solid ${w.isBossWave ? `color-mix(in srgb, ${chart.crimson} 48%, transparent)` : idx === 0 ? `color-mix(in srgb, ${hudTheme.secondary} 45%, transparent)` : hudTheme.cardBorder}`,
                                borderRadius: '2px',
                                minWidth: 0,
                                overflow: 'hidden',
                              }}
                            >
                              <span
                                style={{
                                  flexShrink: 0,
                                  minWidth: '42px',
                                  textAlign: 'center',
                                  padding: '1px 5px',
                                  borderRadius: '2px',
                                  fontFamily: 'var(--font-sans)',
                                  fontSize: fs(10.5),
                                  fontWeight: 800,
                                  background: w.isBossWave ? chart.crimson : idx === 0 ? hudTheme.secondary : hudTheme.controlBg,
                                  color: w.isBossWave ? contrastInkForHex(chart.crimson) : idx === 0 ? hudTheme.secondaryFg : hudTheme.textSec,
                                  whiteSpace: 'nowrap',
                                  marginTop: w.wrapAll ? '1px' : 0,
                                }}
                              >
                                {w.badgeText}
                              </span>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  flexWrap: w.wrapAll ? 'wrap' : 'nowrap',
                                  gap: '3.5px',
                                  overflow: 'hidden',
                                  flex: 1,
                                  minWidth: 0,
                                }}
                              >
                                {shownEnemies.map(sp => (
                                  <span
                                    key={`${w.key}-${sp.id}-${sp.name}`}
                                    title={`${sp.name}${sp.count !== null ? ` ×${sp.count}` : ''}`}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px',
                                      minWidth: 0,
                                      flex: w.wrapAll ? '0 0 auto' : '0 1 auto',
                                      maxWidth: w.wrapAll ? '100%' : undefined,
                                      padding: '1px 5px 1px 2px',
                                      background: sp.boss ? `color-mix(in srgb, ${chart.crimson} 26%, ${hudTheme.trackBg})` : hudTheme.trackBg,
                                      border: `1px solid ${sp.boss ? `color-mix(in srgb, ${chart.crimson} 65%, transparent)` : hudTheme.cardBorder}`,
                                      borderRadius: '2px',
                                      fontFamily: 'var(--font-sans)',
                                      fontSize: fs(11.5),
                                      color: sp.boss ? '#ffe4e6' : hudTheme.text,
                                      fontWeight: sp.boss ? 700 : 500,
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                    }}
                                  >
                                    <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                                      <EnemyAvatar id={sp.id} size={avatarEnemySize} />
                                    </span>
                                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {sp.name}
                                    </span>
                                    {sp.count !== null && (
                                      <b style={{ fontFamily: 'var(--font-mono)', color: sp.boss ? chart.crimsonBright : brandAccent, fontSize: fs(11), flexShrink: 0 }}>
                                        ×{sp.count}
                                      </b>
                                    )}
                                  </span>
                                ))}
                                {hiddenWaves > 0 && (
                                  <span
                                    title={w.enemies.slice(w.maxItems).map(e => `${e.name}${e.count !== null ? `×${e.count}` : ''}`).join('、')}
                                    style={{ fontSize: fs(11), color: hudTheme.textMuted, fontFamily: 'var(--font-mono)', flexShrink: 0 }}
                                  >
                                    +{hiddenWaves}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {!parsed.deckPool && waveDisplayRows.length === 0 && (
                  <span style={{ color: hudTheme.textMuted, fontFamily: 'var(--font-sans)', fontSize: fs(12) }}>
                    等待牌池与出怪预告同步 · 可随时切「漏兜」查 4 人数据，Boss 战自动切 MMO DPS 榜
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </section>
      )}
    </div>
  );
}
