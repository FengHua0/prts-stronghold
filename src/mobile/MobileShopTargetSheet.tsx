// 青逝痕 Tenkinoko 制作
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crosshair,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { buildOperatorSearchIndex, matchesOperatorQuery } from '../data/operatorSearchAlias';
import {
  PACT_ALL_OPERATORS,
  PACT_COVENANTS,
  PACT_WEAPONS,
  ROMAN_TIER,
} from '../data/pactEncyclopedia';
import type { MetaCompGuide } from '../data/strongholdData';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { normalizeOperatorName } from '../desktop/covenantBonds';
import { EquipIcon } from '../desktop/EquipIcon';
import {
  applyShopTargetPreset,
  clearAllShopTargets,
  createEmptyShopTargetUserState,
  cycleShopTargetMode,
  deleteShopTargetPreset,
  deriveCompShopTargets,
  isOperatorBlockedByBans,
  MAX_SHOP_TARGET_PRESETS,
  mergeShopTargets,
  readActiveCovenantExcludedIds,
  readLocalShopOverlayPrefs,
  readShopTargetUserState,
  removeOrMuteShopTarget,
  resetShopTargetOverrides,
  resolveOperatorCovenantCoverage,
  saveShopTargetPreset,
  subscribeShopTargets,
  toggleShopTargetCovenant,
  toggleShopTargetCovenantExclusion,
  toggleShopTargetEntry,
  writeLocalShopOverlayPrefs,
  type ResolvedShopTargetEntry,
  type ShopOverlayPrefs,
  type ShopTargetEntry,
  type ShopTargetTier,
  type ShopTargetUserState,
} from '../desktop/shopTargetStore';
import { useOverlayInputFocus } from './MobileLanPanel';
import { CalibrationGuide } from '../shared/CalibrationGuide';
import {
  DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  resetCalibrationPatch,
  type AndroidOverlayCalibration,
  type AndroidOverlayDiagnostics,
} from './androidHudPrefs';
import './mobileShopTargetSheet.css';

export { DEFAULT_ANDROID_OVERLAY_CALIBRATION, type AndroidOverlayCalibration, type AndroidOverlayDiagnostics };

// ---------- Shared Android Native Shop Highlight Payload ----------

export function cleanAndroidEquipName(raw: string): string {
  return raw
    .trim()
    .replace(/[★☆]+$/g, '')
    .replace(/[“”"'「」\s]+/g, '')
    .trim();
}

export interface AndroidShopTargetsPayload {
  coreNames: string[];
  transitionNames: string[];
  holdNames: string[];
  equipNames: string[];
  covenantNames: string[];
  bannedNames: string[];
  autoTriple: boolean;
  stopOnGold: boolean;
  enabled: boolean;
}

export interface BuildAndroidShopTargetsInput {
  comp?: MetaCompGuide | null;
  round: number;
  liveShopLevel?: number | null;
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  enabled: boolean;
  userState?: ShopTargetUserState | null;
  prefs?: Pick<ShopOverlayPrefs, 'autoTriple' | 'stopOnGold'> | null;
  productMode?: 'full' | 'telemetry';
}

export function buildAndroidShopTargetsPayload(input: BuildAndroidShopTargetsInput): AndroidShopTargetsPayload {
  const isFull = input.productMode !== 'telemetry';
  const activeComp = isFull ? (input.comp ?? null) : null;
  const userState = input.userState ?? createEmptyShopTargetUserState();
  const autoTriple = input.prefs?.autoTriple ?? true;
  const stopOnGold = input.prefs?.stopOnGold ?? true;

  const compTargets = activeComp
    ? deriveCompShopTargets({
        comp: activeComp,
        hasExplicitComp: true,
        round: input.round,
        liveShopLevel: input.liveShopLevel,
        bannedCovenants: input.bannedCovenants,
        bannedOperators: input.bannedOperators,
        productMode: 'full',
      })
    : [];

  const resolved = mergeShopTargets(compTargets, userState, null, null, {
    hasExplicitComp: Boolean(activeComp),
    compId: activeComp?.id,
  });

  const bannedCovSet = new Set((input.bannedCovenants ?? []).filter(Boolean));
  const bannedOpSet = new Set((input.bannedOperators ?? []).flatMap(name => {
    const clean = normalizeOperatorName(name);
    return clean && clean !== name ? [name, clean] : [name];
  }));

  const coreNames: string[] = [];
  const coreSet = new Set<string>();
  const transitionNames: string[] = [];
  const transitionSet = new Set<string>();
  const holdNames: string[] = [];
  const holdSet = new Set<string>();
  const equipNames: string[] = [];
  const equipSet = new Set<string>();

  for (const entry of resolved) {
    const name = entry.name.trim();
    if (!name) continue;
    if (entry.kind === 'operator') {
      if (isOperatorBlockedByBans(entry.id || name, bannedCovSet, bannedOpSet)) continue;
      if (entry.mode === 'key') {
        if (!coreSet.has(name)) {
          coreSet.add(name);
          coreNames.push(name);
        }
      } else if (entry.mode === 'hold') {
        if (!holdSet.has(name)) {
          holdSet.add(name);
          holdNames.push(name);
        }
      } else if (!transitionSet.has(name)) {
        transitionSet.add(name);
        transitionNames.push(name);
      }
    } else if (entry.kind === 'equip') {
      const cleanEquip = cleanAndroidEquipName(name);
      if (cleanEquip && !equipSet.has(cleanEquip)) {
        equipSet.add(cleanEquip);
        equipNames.push(cleanEquip);
      }
    }
  }

  const dedupTransition = transitionNames.filter(name => !coreSet.has(name));
  const dedupTransitionSet = new Set(dedupTransition);
  const dedupHold = holdNames.filter(name => !coreSet.has(name) && !dedupTransitionSet.has(name));
  const dedupHoldSet = new Set(dedupHold);

  const scopedCovenants = activeComp?.id
    ? (userState.compOverrides?.[activeComp.id]?.covenants ?? [])
    : (userState.covenants ?? []);
  const activeCovenantSet = new Set(scopedCovenants.filter(c => Boolean(c) && !bannedCovSet.has(c)));
  const scopedExcludedSet = new Set(readActiveCovenantExcludedIds(userState, activeComp?.id));

  const covenantNames: string[] = [];
  const covenantNameSet = new Set<string>();
  if (activeCovenantSet.size > 0) {
    for (const op of PACT_ALL_OPERATORS) {
      if (op.isHidden || !op.name) continue;
      if (coreSet.has(op.name) || dedupTransitionSet.has(op.name) || dedupHoldSet.has(op.name)) continue;
      if (covenantNameSet.has(op.name)) continue;
      if (!op.bonds.some(b => activeCovenantSet.has(b))) continue;
      if (isOperatorBlockedByBans(op.charId || op.name, bannedCovSet, bannedOpSet, op.bonds)) continue;
      const normName = normalizeOperatorName(op.name);
      if (scopedExcludedSet.has(op.charId) || (normName && scopedExcludedSet.has(normName))) continue;
      covenantNameSet.add(op.name);
      covenantNames.push(op.name);
    }
  }

  const bannedNames: string[] = [];
  const bannedNameSet = new Set<string>();
  const addBannedName = (rawName: string) => {
    const clean = normalizeOperatorName(rawName) || rawName.trim();
    if (!clean || bannedNameSet.has(clean)) return;
    bannedNameSet.add(clean);
    bannedNames.push(clean);
  };
  for (const rawBan of input.bannedOperators ?? []) {
    if (rawBan) addBannedName(rawBan);
  }
  if (bannedCovSet.size > 0 || bannedOpSet.size > 0) {
    for (const op of PACT_ALL_OPERATORS) {
      if (op.isHidden || !op.name) continue;
      if (isOperatorBlockedByBans(op.charId || op.name, bannedCovSet, bannedOpSet, op.bonds)) {
        addBannedName(op.name);
      }
    }
  }

  return {
    coreNames,
    transitionNames: dedupTransition,
    holdNames: dedupHold,
    equipNames,
    covenantNames,
    bannedNames,
    autoTriple,
    stopOnGold,
    enabled: input.enabled,
  };
}

// ---------- Precomputed Catalog (matching PC ShopTargetModal 1:1) ----------

interface MobileCatalogOperator {
  id: string;
  charId: string;
  name: string;
  tier: number;
  tierRoman: string;
  bonds: readonly string[];
  isAssist: boolean;
  searchIndex: string;
}

interface MobileCatalogEquip {
  id: string;
  trapId: string;
  name: string;
  tier: number;
  tierRoman: string;
  giveBond: string;
  searchText: string;
}

let cachedOps: readonly MobileCatalogOperator[] | null = null;
function getMobileCatalogOperators(): readonly MobileCatalogOperator[] {
  if (cachedOps) return cachedOps;
  const seen = new Set<string>();
  const list: MobileCatalogOperator[] = [];
  for (const op of PACT_ALL_OPERATORS) {
    if (op.isHidden || !op.charId || seen.has(op.charId)) continue;
    seen.add(op.charId);
    list.push({
      id: op.charId,
      charId: op.charId,
      name: op.name,
      tier: op.tier,
      tierRoman: ROMAN_TIER[op.tier] ?? String(op.tier),
      bonds: op.bonds,
      isAssist: Boolean(op.isAssist),
      searchIndex: buildOperatorSearchIndex(op.name, op.charId, op.bonds.join(' ')),
    });
  }
  list.sort((a, b) => a.tier - b.tier || Number(a.isAssist) - Number(b.isAssist) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  cachedOps = list;
  return list;
}

const NON_SHOP_FUSION_EQUIP_IDS = new Set<string>([
  'trap_1148_acarm148',
  'trap_1151_acarm151',
  'trap_1154_acarm154',
  'trap_1145_acarm145',
  'trap_1156_acarm156',
]);

let cachedEquips: readonly MobileCatalogEquip[] | null = null;
function getMobileCatalogEquips(): readonly MobileCatalogEquip[] {
  if (cachedEquips) return cachedEquips;
  const byClean = new Map<string, MobileCatalogEquip>();
  for (const w of PACT_WEAPONS) {
    if (w.hideInShop || !w.trapId || NON_SHOP_FUSION_EQUIP_IDS.has(w.trapId)) continue;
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
      searchText: `${clean} ${w.giveBond || ''}`.toLowerCase(),
    });
  }
  cachedEquips = [...byClean.values()].sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  return cachedEquips;
}

const CORE_COVENANTS = PACT_COVENANTS.filter(c => c.kind === 'core');
const SUB_COVENANTS = PACT_COVENANTS.filter(c => c.kind === 'sub');

const MODE_LABELS: Readonly<Record<ShopTargetTier, string>> = {
  key: '★核心',
  track: '追踪',
  hold: '留牌',
};

// ---------- Mobile Shop Target Sheet Component ----------

export interface MobileShopTargetSheetProps {
  open: boolean;
  onClose: () => void;
  productMode: 'full' | 'telemetry';
  overlay?: boolean;
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  comp?: MetaCompGuide | null;
  round?: number;
  liveShopLevel?: number | null;
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  cutoutMarginPct?: number;
  onSetCutoutMarginPct?: (pct: number) => void;
  supportsShopPositionLock?: boolean;
  calibration?: AndroidOverlayCalibration;
  diagnostics?: AndroidOverlayDiagnostics;
  onUpdateCalibration?: (patch: Partial<AndroidOverlayCalibration>) => void;
  onTriggerCalibrationPreview?: (durationMs?: number) => void;
}

export const MobileShopTargetSheet: React.FC<MobileShopTargetSheetProps> = (props) => {
  if (!props.open) return null;
  return <MobileShopTargetSheetOpen {...props} />;
};

export function ShopPositionLock({
  calibration, supportsShopPositionLock, onUpdateCalibration,
}: Pick<MobileShopTargetSheetProps, 'calibration' | 'supportsShopPositionLock' | 'onUpdateCalibration'>) {
  const hintId = React.useId();
  const locked = calibration?.shopPositionLocked;
  if (!supportsShopPositionLock || !onUpdateCalibration || typeof locked !== 'boolean') return null;
  return (
    <div className="m-shop-cal-diag">
      <button
        type="button"
        className={`m-shop-cutout-btn${locked ? ' is-active' : ''}`}
        role="switch"
        aria-label="锁定位置"
        aria-checked={locked}
        aria-describedby={hintId}
        onClick={() => onUpdateCalibration({ shopPositionLocked: !locked })}
      >
        锁定位置 · {locked ? '开' : '关'}
      </button>
      <p id={hintId} className="m-shop-cutout-hint">只锁商店位置，不强制常显，仍可手调。</p>
    </div>
  );
}

const MobileShopTargetSheetOpen: React.FC<MobileShopTargetSheetProps> = ({
  open,
  onClose,
  productMode,
  overlay = false,
  enabled,
  onToggleEnabled,
  comp = null,
  round = 1,
  liveShopLevel = null,
  bannedCovenants = [],
  bannedOperators = [],
  cutoutMarginPct = -1,
  onSetCutoutMarginPct,
  supportsShopPositionLock = false,
  calibration = DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  diagnostics,
  onUpdateCalibration,
  onTriggerCalibrationPreview,
}) => {
  const isFull = productMode === 'full';
  const activeComp = isFull ? comp : null;
  const activeCompId = activeComp?.id;

  const [userState, setUserState] = useState<ShopTargetUserState>(() => readShopTargetUserState());
  const [localPrefs, setLocalPrefs] = useState<ShopOverlayPrefs>(() => readLocalShopOverlayPrefs());
  const [catalogTab, setCatalogTab] = useState<'operator' | 'equip' | 'covenant'>('operator');
  const [tierFilter, setTierFilter] = useState<number | 'all'>('all');
  const [query, setQuery] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [calDrawerOpen, setCalDrawerOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const adjusted = cutoutMarginPct >= 0 || (Object.keys(DEFAULT_ANDROID_OVERLAY_CALIBRATION) as (keyof AndroidOverlayCalibration)[])
    .some(key => calibration[key] !== DEFAULT_ANDROID_OVERLAY_CALIBRATION[key]);
  useEffect(() => {
    if (!confirmReset) return;
    const timeout = window.setTimeout(() => setConfirmReset(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [confirmReset]);
  useEffect(() => { setConfirmReset(false); }, [cutoutMarginPct, calibration.cutoutMode, calibration.uiScalePct,
    calibration.leftOffsetXRef, calibration.leftOffsetYRef, calibration.shopOffsetXRef, calibration.shopOffsetYRef,
    calibration.shopScalePct, calibration.shopPositionLocked]);
  const alignment = typeof window === 'undefined' ? undefined : window.PRTSOverlay as {
    getAlignmentStatus?(): string;
    requestAlignment?(): void;
    stopAlignment?(): void;
  } | undefined;
  const [alignmentStatus, setAlignmentStatus] = useState('idle');
  useEffect(() => {
    if (!alignment?.getAlignmentStatus) return;
    const refresh = () => {
      if (document.hidden) return;
      try { setAlignmentStatus(alignment.getAlignmentStatus?.() ?? 'idle'); }
      catch { setAlignmentStatus('cancelled'); }
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [alignment]);
  const presetInputRef = useRef<HTMLInputElement>(null);

  useOverlayInputFocus(open && overlay);
  useEscapeLayer(open, ESCAPE_PRIORITY.MODAL, onClose);

  useEffect(() => subscribeShopTargets(() => {
    setUserState(readShopTargetUserState());
    setLocalPrefs(readLocalShopOverlayPrefs());
  }), []);

  useEffect(() => {
    if (savingPreset) {
      presetInputRef.current?.focus();
    }
  }, [savingPreset]);

  const bannedCovSet = useMemo(() => new Set(bannedCovenants.filter(Boolean)), [bannedCovenants]);
  const bannedOpSet = useMemo(
    () => new Set(bannedOperators.flatMap(name => {
      const clean = normalizeOperatorName(name);
      return clean && clean !== name ? [name, clean] : [name];
    })),
    [bannedOperators],
  );

  const compTargets = useMemo<ShopTargetEntry[]>(() => {
    if (!activeComp) return [];
    return deriveCompShopTargets({
      comp: activeComp,
      hasExplicitComp: true,
      round,
      liveShopLevel,
      bannedCovenants,
      bannedOperators,
      productMode: 'full',
    });
  }, [activeComp, bannedCovenants, bannedOperators, liveShopLevel, round]);

  const compDerivedIds = useMemo(() => new Set(compTargets.map(t => t.id)), [compTargets]);

  const resolvedTargets = useMemo<ResolvedShopTargetEntry[]>(
    () => mergeShopTargets(compTargets, userState, null, null, {
      hasExplicitComp: Boolean(activeComp),
      compId: activeCompId,
    }),
    [activeComp, activeCompId, compTargets, userState],
  );

  const selectedMap = useMemo(() => {
    const map = new Map<string, ResolvedShopTargetEntry>();
    for (const item of resolvedTargets) {
      map.set(`${item.kind}:${item.id}`, item);
    }
    return map;
  }, [resolvedTargets]);

  const activeCovenants = useMemo(() => {
    if (activeCompId) {
      return userState.compOverrides?.[activeCompId]?.covenants ?? [];
    }
    return userState.covenants ?? [];
  }, [activeCompId, userState.compOverrides, userState.covenants]);

  const activeCovenantExcludedIds = useMemo(
    () => readActiveCovenantExcludedIds(userState, activeCompId),
    [userState, activeCompId],
  );

  const covenantExcludedSet = useMemo(
    () => new Set(activeCovenantExcludedIds),
    [activeCovenantExcludedIds],
  );

  const activeCompOverride = activeCompId ? userState.compOverrides?.[activeCompId] : undefined;
  const hasCompOverrides = Boolean(
    activeCompId
    && activeCompOverride
    && (activeCompOverride.customEntries.length > 0
      || activeCompOverride.mutedIds.length > 0
      || activeCompOverride.covenants.length > 0
      || (activeCompOverride.covenantExcludedIds?.length ?? 0) > 0),
  );

  const allOperators = useMemo(() => getMobileCatalogOperators(), []);
  const allEquips = useMemo(() => getMobileCatalogEquips(), []);

  const covenantCoverageStats = useMemo(() => {
    if (activeCovenants.length === 0) return { covered: 0, excluded: 0 };
    let covered = 0;
    let excluded = 0;
    for (const op of allOperators) {
      const cov = resolveOperatorCovenantCoverage(
        op,
        activeCovenants,
        bannedCovSet,
        bannedOpSet,
        covenantExcludedSet,
      );
      if (cov.active) covered += 1;
      else if (cov.excluded) excluded += 1;
    }
    return { covered, excluded };
  }, [activeCovenants, allOperators, bannedCovSet, bannedOpSet, covenantExcludedSet]);

  const filteredOperators = useMemo(() => {
    const q = query.trim();
    return allOperators.filter(op => {
      if (tierFilter !== 'all' && op.tier !== tierFilter) return false;
      if (q && !matchesOperatorQuery(op.searchIndex, q)) return false;
      return true;
    });
  }, [allOperators, query, tierFilter]);

  const filteredEquips = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allEquips.filter(eq => {
      if (tierFilter !== 'all' && eq.tier !== tierFilter) return false;
      if (q && !eq.searchText.includes(q)) return false;
      return true;
    });
  }, [allEquips, query, tierFilter]);

  const handleToggleRule = (key: 'autoTriple' | 'stopOnGold') => {
    const next = writeLocalShopOverlayPrefs({ [key]: !localPrefs[key] });
    setLocalPrefs(next);
  };

  const handleToggleOperator = (op: MobileCatalogOperator) => {
    const existing = selectedMap.get(`operator:${op.id}`);
    const cov = resolveOperatorCovenantCoverage(
      op,
      activeCovenants,
      bannedCovSet,
      bannedOpSet,
      covenantExcludedSet,
    );
    if (existing) {
      setUserState(removeOrMuteShopTarget(
        { id: op.id, kind: 'operator', name: op.name },
        {
          isCompDerived: compDerivedIds.has(op.id),
          compId: activeCompId,
          alsoExcludeFromCovenant: Boolean(cov.covenant),
        },
      ));
      return;
    }
    if (cov.covenant) {
      setUserState(toggleShopTargetCovenantExclusion(op.id, { compId: activeCompId }));
      return;
    }
    setUserState(toggleShopTargetEntry(
      { id: op.id, kind: 'operator', name: op.name, tier: op.tier, mode: 'track' },
      { compDerivedIds, isCurrentlyActive: false, compId: activeCompId },
    ));
  };

  const handleToggleEquip = (eq: MobileCatalogEquip) => {
    const existing = selectedMap.get(`equip:${eq.id}`);
    setUserState(toggleShopTargetEntry(
      { id: eq.id, kind: 'equip', name: eq.name, tier: eq.tier, mode: 'track' },
      { compDerivedIds, isCurrentlyActive: Boolean(existing), compId: activeCompId },
    ));
  };

  const handleCycleTarget = (entry: ResolvedShopTargetEntry) => {
    setUserState(cycleShopTargetMode(entry, { compId: activeCompId }));
  };

  const handleRemoveTarget = (entry: ResolvedShopTargetEntry) => {
    let alsoExcludeFromCovenant = false;
    if (entry.kind === 'operator' && activeCovenants.length > 0) {
      const matchedOp = allOperators.find(o => o.id === entry.id || normalizeOperatorName(o.name) === normalizeOperatorName(entry.name));
      if (matchedOp) {
        alsoExcludeFromCovenant = activeCovenants.some(c => !bannedCovSet.has(c) && matchedOp.bonds.includes(c));
      }
    }
    setUserState(removeOrMuteShopTarget(entry, {
      isCompDerived: compDerivedIds.has(entry.id),
      compId: activeCompId,
      alsoExcludeFromCovenant,
    }));
  };

  const handleToggleCovenant = (name: string) => {
    setUserState(toggleShopTargetCovenant(name, { compId: activeCompId }));
  };

  const handleSavePreset = () => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    setUserState(saveShopTargetPreset(trimmed, resolvedTargets, activeCovenants, activeCovenantExcludedIds));
    setPresetName('');
    setSavingPreset(false);
  };

  const totalActiveCount = resolvedTargets.length + activeCovenants.length;

  return (
    <div
      className={`m-shop-backdrop${overlay ? ' is-overlay' : ''}`}
      role="presentation"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="m-shop-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="商店描框目标库"
        data-product-mode={productMode}
      >
        <header className="m-shop-head">
          <div className="m-shop-head-left">
            <Crosshair size={14} aria-hidden="true" />
            <strong>商店描框库</strong>
            <button
              type="button"
              className={`m-shop-switch${enabled ? ' is-on' : ''}`}
              aria-pressed={enabled}
              onClick={() => onToggleEnabled(!enabled)}
            >
              <i className="m-shop-switch-dot" aria-hidden="true" />
              <span>{enabled ? '已开' : '已关'}</span>
            </button>
          </div>
          <button
            type="button"
            className="m-shop-close"
            aria-label="关闭商店描框库"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div className={`m-shop-body-wrap${calDrawerOpen ? ' is-adjusting' : ''}`}>
        {onUpdateCalibration && (
          <CalibrationGuide
            product={productMode}
            surface="android"
            adjusted={adjusted}
            canPreview={Boolean(overlay && onTriggerCalibrationPreview)}
            onInspect={() => {
              setCalDrawerOpen(true);
              if (overlay) onTriggerCalibrationPreview?.(8000);
            }}
          />
        )}
        <div className="m-shop-meta-bar">
          <span className="m-shop-mode-copy">
            {activeComp
              ? `已同步「${activeComp.title}」R${round} · 可加减或切档`
              : isFull
                ? '自由模式 · 不跟打也能自选任意抓牌/装备/盟约'
                : '自由选牌 · 自选干员/装备/盟约 + 差1追金自动亮框'}
          </span>
          <div className="m-shop-meta-actions">
            {hasCompOverrides && (
              <button
                type="button"
                className="m-shop-mini-btn"
                onClick={() => setUserState(resetShopTargetOverrides(undefined, { compId: activeCompId }))}
              >
                <RotateCcw size={11} /> 恢复默认
              </button>
            )}
            {totalActiveCount > 0 && (
              <button
                type="button"
                className="m-shop-mini-btn is-danger"
                onClick={() => setUserState(clearAllShopTargets(undefined, {
                  compId: activeCompId,
                  compTargetIds: compDerivedIds,
                }))}
              >
                <Trash2 size={11} /> 清空
              </button>
            )}
          </div>
        </div>

        <div className="m-shop-rules-row">
          <button
            type="button"
            className={`m-shop-rule-chip${localPrefs.autoTriple ? ' is-active' : ''}`}
            aria-pressed={localPrefs.autoTriple}
            onClick={() => handleToggleRule('autoTriple')}
          >
            {localPrefs.autoTriple && <Check size={11} aria-hidden="true" />}
            <span>差1追金自动框</span>
          </button>
          <button
            type="button"
            className={`m-shop-rule-chip${localPrefs.stopOnGold ? ' is-active' : ''}`}
            aria-pressed={localPrefs.stopOnGold}
            onClick={() => handleToggleRule('stopOnGold')}
          >
            {localPrefs.stopOnGold && <Check size={11} aria-hidden="true" />}
            <span>精锐后停框</span>
          </button>
          <span className="m-shop-count-tag">共 {totalActiveCount} 项</span>
        </div>

        {(onSetCutoutMarginPct || onUpdateCalibration) && (
          <div className="m-shop-cutout-block" data-testid="mobile-shop-cutout-row" aria-label="游戏去占位栏与屏距同步校准">
            <div className="m-shop-cutout-row" data-compact={Boolean(onUpdateCalibration && !calDrawerOpen)}
              data-idle={alignmentStatus === 'idle'}>
              <span className="m-shop-cutout-label" title="适配全面屏挖孔、单侧占位、双侧对称及游戏内UI缩放">
                {onUpdateCalibration && !calDrawerOpen ? (adjusted ? '已微调' : '标准对齐') : '屏距校准'}
              </span>
              <button
                type="button"
                className={`m-shop-cutout-btn${cutoutMarginPct < 0 && calibration.cutoutMode === -1 ? ' is-active' : ''}`}
                aria-pressed={cutoutMarginPct < 0 && calibration.cutoutMode === -1}
                onClick={() => {
                  onSetCutoutMarginPct?.(-1);
                  onUpdateCalibration?.({ cutoutMode: -1 });
                }}
              >
                自动
              </button>
              <button
                type="button"
                className={`m-shop-cutout-btn${cutoutMarginPct === 0 || (cutoutMarginPct < 0 && calibration.cutoutMode === 0) ? ' is-active' : ''}`}
                aria-pressed={cutoutMarginPct === 0 || (cutoutMarginPct < 0 && calibration.cutoutMode === 0)}
                title="去掉游戏占位栏/全面屏延伸到挖孔区时点此归零，同时校准左框与商店描框"
                onClick={() => {
                  if (onUpdateCalibration) onUpdateCalibration({ cutoutMode: 0 });
                  else onSetCutoutMarginPct?.(0);
                }}
              >
                0%无占位
              </button>
              {onUpdateCalibration && (
                <>
                  <button
                    type="button"
                    className={`m-shop-cutout-btn${cutoutMarginPct < 0 && calibration.cutoutMode === 1 ? ' is-active' : ''}`}
                    aria-pressed={cutoutMarginPct < 0 && calibration.cutoutMode === 1}
                    title="仅避让摄像头挖孔所在一侧（解决单侧偏位）"
                    onClick={() => onUpdateCalibration({ cutoutMode: 1 })}
                  >
                    仅挖孔侧
                  </button>
                  <button
                    type="button"
                    className={`m-shop-cutout-btn${cutoutMarginPct < 0 && calibration.cutoutMode === 2 ? ' is-active' : ''}`}
                    aria-pressed={cutoutMarginPct < 0 && calibration.cutoutMode === 2}
                    title="强制左右双侧对称留白"
                    onClick={() => onUpdateCalibration({ cutoutMode: 2 })}
                  >
                    双侧对称
                  </button>
                </>
              )}
              {onSetCutoutMarginPct && (
                <span className="m-shop-cutout-stepper">
                  <button
                    type="button"
                    className="m-shop-cutout-btn"
                    aria-label="减小屏距"
                    disabled={cutoutMarginPct === 0}
                    onClick={() => onSetCutoutMarginPct(cutoutMarginPct < 0 ? 0 : Math.max(0, cutoutMarginPct - 1))}
                  >
                    -
                  </button>
                  <span className="m-shop-cutout-val">
                    {cutoutMarginPct < 0
                      ? (calibration.cutoutMode === 0 ? '无占位' : calibration.cutoutMode === 1 ? '单侧' : calibration.cutoutMode === 2 ? '对称' : '自动')
                      : `${cutoutMarginPct}%`}
                  </span>
                  <button
                    type="button"
                    className="m-shop-cutout-btn"
                    aria-label="增大屏距"
                    disabled={cutoutMarginPct >= 12}
                    onClick={() => onSetCutoutMarginPct(cutoutMarginPct < 0 ? 1 : Math.min(12, cutoutMarginPct + 1))}
                  >
                    +
                  </button>
                </span>
              )}
              {alignment?.requestAlignment && alignment.getAlignmentStatus && (alignmentStatus === 'active' ||
                (cutoutMarginPct < 0 && calibration.cutoutMode === -1)) && (
                <button
                  type="button"
                  className={`m-shop-cutout-btn is-alignment${alignmentStatus === 'active' ? ' is-active' : ''}`}
                  disabled={alignmentStatus === 'pending' || alignmentStatus === 'shared'}
                  onClick={() => {
                    try {
                      if (alignmentStatus === 'active') alignment.stopAlignment?.();
                      else { setAlignmentStatus('pending'); alignment.requestAlignment?.(); }
                    } catch { setAlignmentStatus('cancelled'); }
                  }}
                >
                  {alignmentStatus === 'active' ? '停止校准共享' : alignmentStatus === 'shared' ? '已复用画面' :
                    alignmentStatus === 'pending' ? '等待授权' : alignmentStatus === 'cancelled' ? '重新授权校准' : '授权画面校准'}
                </button>
              )}
              {overlay && onTriggerCalibrationPreview && (
                <button
                  type="button"
                  className="m-shop-cutout-btn is-wireframe"
                  onClick={() => onTriggerCalibrationPreview(8000)}
                  title="在屏幕上叠加8秒青色左框与金色商店槽对齐线框"
                >
                  试框 8 秒
                </button>
              )}
              {onUpdateCalibration && (
                <button
                  type="button"
                  className={`m-shop-cutout-btn is-adjust${calDrawerOpen ? ' is-active' : ''}`}
                  aria-expanded={calDrawerOpen}
                  onClick={() => { setConfirmReset(false); setCalDrawerOpen(prev => !prev); }}
                >
                  {calDrawerOpen ? '收起精调 ▴' : '位置微调 ▾'}
                </button>
              )}
            </div>
            {alignmentStatus === 'cancelled' && (
              <p className="m-shop-cutout-hint" role="status">未开启屏幕共享，仍按屏幕参数对齐。若系统未弹窗，请从主应用授权。</p>
            )}
            {calDrawerOpen && onUpdateCalibration && (
              <div className="m-shop-cal-drawer" data-testid="mobile-shop-cal-drawer">
                <div className="m-shop-cal-diag">
                  <span>
                    {diagnostics?.screenWidth && diagnostics?.screenHeight
                      ? `${diagnostics.screenWidth}×${diagnostics.screenHeight} · 挖孔 L${diagnostics.cutoutLeft ?? 0}/R${diagnostics.cutoutRight ?? 0}`
                      : '打开悬浮窗后自动采集屏参'}
                    {diagnostics?.autoInsetLocked
                      ? ` · 自动锚点 L${diagnostics.autoInsetLeft ?? 0}/R${diagnostics.autoInsetRight ?? 0}`
                      : ' · 按屏幕参数对齐'}
                    {` · 目标 ${totalActiveCount} 项`}
                  </span>
                  <button
                    type="button"
                    className="m-shop-cutout-btn"
                    disabled={!adjusted}
                    onClick={() => {
                      if (!confirmReset) { setConfirmReset(true); return; }
                      setConfirmReset(false);
                      onUpdateCalibration(resetCalibrationPatch(supportsShopPositionLock));
                    }}
                  >
                    {confirmReset ? '确认全部重置' : '恢复标准'}
                  </button>
                </div>
                <p className="m-shop-cutout-hint">有游戏画面授权时可自动识别，未授权时按屏幕与挖孔位置对齐。UI 缩放低于 100% 时优先使用手动值。</p>
                <div className="m-shop-cal-grid">
                  <div className="m-shop-cal-item">
                    <span>UI缩放</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      disabled={calibration.uiScalePct <= 90}
                      onClick={() => onUpdateCalibration({ uiScalePct: Math.max(90, calibration.uiScalePct - 1) })}
                    >
                      -
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.uiScalePct}%</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      disabled={calibration.uiScalePct >= 100}
                      onClick={() => onUpdateCalibration({ uiScalePct: Math.min(100, calibration.uiScalePct + 1) })}
                    >
                      +
                    </button>
                  </div>
                  <div className="m-shop-cal-item">
                    <span>左框X</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ leftOffsetXRef: Math.max(-120, calibration.leftOffsetXRef - 4) })}
                    >
                      -4
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.leftOffsetXRef}</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ leftOffsetXRef: Math.min(120, calibration.leftOffsetXRef + 4) })}
                    >
                      +4
                    </button>
                  </div>
                  <div className="m-shop-cal-item">
                    <span>左框Y</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ leftOffsetYRef: Math.max(-120, calibration.leftOffsetYRef - 4) })}
                    >
                      -4
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.leftOffsetYRef}</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ leftOffsetYRef: Math.min(120, calibration.leftOffsetYRef + 4) })}
                    >
                      +4
                    </button>
                  </div>
                  <div className="m-shop-cal-item">
                    <span>商店X</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ shopOffsetXRef: Math.max(-120, calibration.shopOffsetXRef - 4) })}
                    >
                      -4
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.shopOffsetXRef}</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ shopOffsetXRef: Math.min(120, calibration.shopOffsetXRef + 4) })}
                    >
                      +4
                    </button>
                  </div>
                  <div className="m-shop-cal-item">
                    <span>商店Y</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ shopOffsetYRef: Math.max(-120, calibration.shopOffsetYRef - 4) })}
                    >
                      -4
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.shopOffsetYRef}</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      onClick={() => onUpdateCalibration({ shopOffsetYRef: Math.min(120, calibration.shopOffsetYRef + 4) })}
                    >
                      +4
                    </button>
                  </div>
                  <div className="m-shop-cal-item">
                    <span>商店宽</span>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      disabled={calibration.shopScalePct <= 85}
                      onClick={() => onUpdateCalibration({ shopScalePct: Math.max(85, calibration.shopScalePct - 2) })}
                    >
                      -
                    </button>
                    <strong className="m-shop-cutout-val">{calibration.shopScalePct}%</strong>
                    <button
                      type="button"
                      className="m-shop-cutout-btn"
                      disabled={calibration.shopScalePct >= 115}
                      onClick={() => onUpdateCalibration({ shopScalePct: Math.min(115, calibration.shopScalePct + 2) })}
                    >
                      +
                    </button>
                  </div>
                </div>
                <ShopPositionLock
                  calibration={calibration}
                  supportsShopPositionLock={supportsShopPositionLock}
                  onUpdateCalibration={onUpdateCalibration}
                />
              </div>
            )}
          </div>
        )}

        <div className="m-shop-presets-row" aria-label="常用自定义预设">
          {userState.presets.map(preset => (
            <div key={preset.id} className="m-shop-preset-chip">
              <button
                type="button"
                className="m-shop-preset-apply"
                onClick={() => setUserState(applyShopTargetPreset(preset.id, undefined, { compId: activeCompId }))}
                title={`套用预设「${preset.name}」（${preset.entries.length}牌/${preset.covenants.length}盟约）`}
              >
                {preset.name}
              </button>
              <button
                type="button"
                className="m-shop-preset-del"
                aria-label={`删除预设 ${preset.name}`}
                onClick={() => setUserState(deleteShopTargetPreset(preset.id))}
              >
                <X size={10} />
              </button>
            </div>
          ))}
          {savingPreset ? (
            <form
              className="m-shop-preset-form"
              onSubmit={e => {
                e.preventDefault();
                handleSavePreset();
              }}
            >
              <input
                ref={presetInputRef}
                type="text"
                className="m-shop-preset-input"
                maxLength={18}
                placeholder="预设名，如 炎国抓牌"
                value={presetName}
                onChange={e => setPresetName(e.target.value)}
              />
              <button type="submit" className="m-shop-mini-btn is-accent">存</button>
              <button type="button" className="m-shop-mini-btn" onClick={() => { setSavingPreset(false); setPresetName(''); }}>取消</button>
            </form>
          ) : (
            totalActiveCount > 0 && userState.presets.length < MAX_SHOP_TARGET_PRESETS && (
              <button
                type="button"
                className="m-shop-mini-btn is-accent"
                onClick={() => setSavingPreset(true)}
              >
                <Plus size={11} /> 存为预设
              </button>
            )
          )}
        </div>

        {totalActiveCount > 0 && (
          <div className="m-shop-tray" aria-label="当前生效的描框目标">
            {resolvedTargets.map(entry => {
              const banned = entry.kind === 'operator'
                && isOperatorBlockedByBans(entry.id || entry.name, bannedCovSet, bannedOpSet);
              return (
                <div
                  key={`${entry.kind}:${entry.id}`}
                  className={`m-shop-pill is-${entry.mode}${entry.kind === 'equip' ? ' is-equip' : ''}${banned ? ' is-banned' : ''}`}
                >
                  <button
                    type="button"
                    className="m-shop-pill-main"
                    onClick={() => handleCycleTarget(entry)}
                    title="点击切换高亮优先级（★核心 / 追踪 / 留牌）"
                  >
                    <span className="m-shop-pill-tag">{entry.kind === 'equip' ? '装' : MODE_LABELS[entry.mode]}</span>
                    <span className="m-shop-pill-name">{entry.name}</span>
                    {banned && <span className="m-shop-pill-ban">禁</span>}
                  </button>
                  <button
                    type="button"
                    className="m-shop-pill-x"
                    aria-label={`移除 ${entry.name}`}
                    onClick={() => handleRemoveTarget(entry)}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
            {activeCovenants.map(cov => {
              const banned = bannedCovSet.has(cov);
              return (
                <div key={`cov:${cov}`} className={`m-shop-pill is-cov${banned ? ' is-banned' : ''}`}>
                  <span className="m-shop-pill-main">
                    <span className="m-shop-pill-tag">凑</span>
                    <span className="m-shop-pill-name">{cov}</span>
                    {banned && <span className="m-shop-pill-ban">禁</span>}
                  </span>
                  <button
                    type="button"
                    className="m-shop-pill-x"
                    aria-label={`移除盟约 ${cov}`}
                    onClick={() => handleToggleCovenant(cov)}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="m-shop-controls">
          <div className="m-shop-tabs" role="tablist" aria-label="描框目标库分类">
            <button
              type="button"
              role="tab"
              aria-selected={catalogTab === 'operator'}
              className={catalogTab === 'operator' ? 'is-active' : ''}
              onClick={() => setCatalogTab('operator')}
            >
              干员 ({allOperators.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={catalogTab === 'equip'}
              className={catalogTab === 'equip' ? 'is-active' : ''}
              onClick={() => setCatalogTab('equip')}
            >
              装备 ({allEquips.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={catalogTab === 'covenant'}
              className={catalogTab === 'covenant' ? 'is-active' : ''}
              onClick={() => setCatalogTab('covenant')}
            >
              凑盟约 ({activeCovenants.length})
            </button>
          </div>

          {catalogTab !== 'covenant' && (
            <div className="m-shop-filter-row">
              <div className="m-shop-search-wrap">
                <Search size={12} aria-hidden="true" />
                <input
                  type="search"
                  className="m-shop-search-input"
                  aria-label={catalogTab === 'operator' ? '搜索干员名、拼音或外号' : '搜索装备名或所属盟约'}
                  placeholder={catalogTab === 'operator' ? '搜干员 / 拼音 / 俗称 / 盟约…' : '搜装备名 / 附带盟约…'}
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="m-shop-search-clear"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <div className="m-shop-tiers" role="group" aria-label="按阶数筛选">
                <button
                  type="button"
                  className={tierFilter === 'all' ? 'is-active' : ''}
                  onClick={() => setTierFilter('all')}
                >
                  全部
                </button>
                {[1, 2, 3, 4, 5, 6].map(t => (
                  <button
                    key={t}
                    type="button"
                    className={tierFilter === t ? 'is-active' : ''}
                    onClick={() => setTierFilter(t)}
                  >
                    {t}本
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="m-shop-catalog-body">
          {catalogTab === 'operator' && (
            filteredOperators.length > 0 ? (
              <div className="m-shop-op-grid">
                {filteredOperators.map(op => {
                  const selected = selectedMap.get(`operator:${op.id}`);
                  const banned = isOperatorBlockedByBans(op.charId, bannedCovSet, bannedOpSet, op.bonds);
                  const cov = resolveOperatorCovenantCoverage(
                    op,
                    activeCovenants,
                    bannedCovSet,
                    bannedOpSet,
                    covenantExcludedSet,
                    banned,
                  );
                  const isCovSelected = !selected && !banned && cov.active;
                  const disabled = banned && !selected;
                  return (
                    <button
                      key={op.id}
                      type="button"
                      disabled={disabled}
                      data-mode={selected ? selected.mode : isCovSelected ? 'covenant' : ''}
                      data-covenant-excluded={cov.excluded ? '1' : '0'}
                      className={`m-shop-op-card${selected ? ` is-sel is-${selected.mode}` : isCovSelected ? ' is-sel is-covenant' : ''}${banned ? ' is-banned' : ''}`}
                      onClick={() => handleToggleOperator(op)}
                    >
                      <div className="m-shop-op-avatar">
                        <OperatorAvatar name={op.name} tier={op.tierRoman} size="sm" showName={false} showTier={false} />
                        <span className="m-shop-tier-tag">{op.tier}</span>
                        {selected && <span className="m-shop-sel-badge">{MODE_LABELS[selected.mode]}</span>}
                        {isCovSelected && cov.covenant && (
                          <span className="m-shop-sel-badge is-covenant">凑·{cov.covenant}</span>
                        )}
                        {!selected && banned && <span className="m-shop-ban-badge">受限</span>}
                      </div>
                      <span className="m-shop-op-name">{op.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="m-shop-empty">未找到匹配「{query.trim()}」的干员</p>
            )
          )}

          {catalogTab === 'equip' && (
            filteredEquips.length > 0 ? (
              <div className="m-shop-eq-grid">
                {filteredEquips.map(eq => {
                  const selected = selectedMap.get(`equip:${eq.id}`);
                  return (
                    <button
                      key={eq.id}
                      type="button"
                      className={`m-shop-eq-card${selected ? ` is-sel is-${selected.mode}` : ''}`}
                      onClick={() => handleToggleEquip(eq)}
                    >
                      <EquipIcon trapId={eq.trapId} name={eq.name} size={24} />
                      <div className="m-shop-eq-info">
                        <strong>{eq.name}</strong>
                        <small>{eq.tier}本{eq.giveBond ? ` · ${eq.giveBond}` : ''}</small>
                      </div>
                      {selected && <span className="m-shop-eq-mark">已选</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="m-shop-empty">未找到匹配「{query.trim()}」的装备</p>
            )
          )}

          {catalogTab === 'covenant' && (
            <div className="m-shop-cov-sections">
              {activeCovenants.length > 0 && (
                <div className="m-shop-cov-summary" data-testid="mobile-cov-coverage-summary">
                  已选 {activeCovenants.length} 个盟约 · 已勾 {covenantCoverageStats.covered} 名未受限干员
                  {covenantCoverageStats.excluded > 0 ? `（已排除 ${covenantCoverageStats.excluded}）` : ''}
                  ，切回「干员」页可单点排除；取消盟约会保留跟打与手动已选干员。
                </div>
              )}
              <div className="m-shop-cov-group">
                <h4>核心阵营盟约（选中后自动勾选该盟约全部未受限干员）</h4>
                <div className="m-shop-cov-grid">
                  {CORE_COVENANTS.map(cov => {
                    const selected = activeCovenants.includes(cov.name);
                    const banned = bannedCovSet.has(cov.name);
                    return (
                      <button
                        key={cov.name}
                        type="button"
                        disabled={banned && !selected}
                        aria-pressed={selected}
                        className={`m-shop-cov-btn${selected ? ' is-sel' : ''}${banned ? ' is-banned' : ''}`}
                        onClick={() => handleToggleCovenant(cov.name)}
                      >
                        <CovenantEmblemSvg name={cov.name} size={14} />
                        <span>{cov.name}</span>
                        {banned && <small>禁</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="m-shop-cov-group">
                <h4>辅助 / 职业盟约</h4>
                <div className="m-shop-cov-grid">
                  {SUB_COVENANTS.map(cov => {
                    const selected = activeCovenants.includes(cov.name);
                    const banned = bannedCovSet.has(cov.name);
                    return (
                      <button
                        key={cov.name}
                        type="button"
                        disabled={banned && !selected}
                        aria-pressed={selected}
                        className={`m-shop-cov-btn${selected ? ' is-sel' : ''}${banned ? ' is-banned' : ''}`}
                        onClick={() => handleToggleCovenant(cov.name)}
                      >
                        <CovenantEmblemSvg name={cov.name} size={14} />
                        <span>{cov.name}</span>
                        {banned && <small>禁</small>}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
        </div>
      </section>
    </div>
  );
};

export default MobileShopTargetSheet;
