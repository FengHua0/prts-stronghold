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
import { OverlayHelp } from '../shared/OverlayHelp';
import { toggledLeftMode } from '../shared/leftMarkerMode';
import type { useAndroidHudPrefs } from './useAndroidHudPrefs';
import { normalizeOperatorName } from '../desktop/covenantBonds';
import { EquipIcon } from '../desktop/EquipIcon';
import { readPersistedWishlist, type PersistedWishlist } from '../desktop/deckWishlistStorage';
import type { MobileCaptureState } from './MobileCapturePanel';
import { mobileMatchState } from './mobileCaptureMatch';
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
  type ShopTargetTier,
  type ShopTargetUserState,
} from '../desktop/shopTargetStore';
import { MobileCalibrationPanel, type MobileCalibrationProps } from './MobileCalibrationPanel';
import {
  DEFAULT_ANDROID_OVERLAY_CALIBRATION,
  type AndroidOverlayCalibration,
  type AndroidOverlayDiagnostics,
} from './androidHudPrefs';
import './mobileShopTargetSheet.css';

export { DEFAULT_ANDROID_OVERLAY_CALIBRATION, type AndroidOverlayCalibration, type AndroidOverlayDiagnostics };

export function MobileFrameControls({ prefs, setLeftMode, setShopHighlight, switchError }:
  ReturnType<typeof useAndroidHudPrefs>['frameControls']) {
  if (!setLeftMode && !setShopHighlight) return <OverlayHelp android settings />;
  const left = prefs.leftMode !== 'off';
  return <div className="m-frame-controls" role="group" aria-label="画面开关">
    {setLeftMode && <button type="button" aria-label="队友标记" aria-pressed={left}
      onClick={() => setLeftMode(toggledLeftMode(prefs.leftMode))}>
      队友标记<span>{left ? '开' : '关'}</span>
    </button>}
    {setShopHighlight && <button type="button" aria-label="商店描框" aria-pressed={prefs.shopHighlight}
      onClick={() => setShopHighlight(!prefs.shopHighlight)}>
      商店描框<span>{prefs.shopHighlight ? '开' : '关'}</span>
    </button>}
    <OverlayHelp android />
    {switchError && <small role="alert">{switchError}</small>}
  </div>;
}

export function MobileShopControls({ enabled, onToggle, onOpen }: {
  enabled: boolean;
  onToggle?(enabled: boolean): void;
  onOpen(): void;
}) {
  return (
    <div className="m-shop-split" role="group" aria-label="商店描框">
      {onToggle && <button type="button" aria-pressed={enabled} onClick={() => onToggle(!enabled)}>
        {enabled ? '商店描框·开' : '商店描框·关'}
      </button>}
      <button type="button" aria-label="打开商店描框目标库" title="打开商店描框目标库" onClick={onOpen}>
        <Crosshair size={12} aria-hidden="true" />选牌
      </button>
    </div>
  );
}

// ---------- Shared Android Native Shop Highlight Payload ----------

export function cleanAndroidEquipName(raw: string): string {
  return raw
    .trim()
    .replace(/[★☆]+$/g, '')
    .replace(/[“”"'「」\s]+/g, '')
    .trim();
}

export interface AndroidShopTargetsPayload {
  liveRules?: {
    matchSerial: number;
    selected: string[];
    excluded: string[];
    bannedCovenants: string[];
    bannedOperators: string[];
  };
  coreNames: string[];
  transitionNames: string[];
  holdNames: string[];
  equipNames: string[];
  covenantNames: string[];
  bannedNames: string[];
  autoTriple: boolean;
  autoTrackBoardNonGold: boolean;
  stopOnGold: boolean;
  enabled: boolean;
}

export interface BuildAndroidShopTargetsInput {
  matchSerial?: number;
  comp?: MetaCompGuide | null;
  round: number;
  liveShopLevel?: number | null;
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  enabled: boolean;
  userState?: ShopTargetUserState | null;
  prefs?: Pick<ShopOverlayPrefs, 'autoTriple' | 'autoTrackBoardNonGold' | 'stopOnGold'> | null;
  productMode?: 'full' | 'telemetry';
}

export function mobileDeckMatchKey(capture: MobileCaptureState | null) {
  return capture && mobileMatchState(capture) === 'active' ? capture.matchKey : undefined;
}

export function useMobileShopTargets(capture: MobileCaptureState | null) {
  const matchKey = mobileDeckMatchKey(capture);
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeShopTargets(() => setRevision(n => n + 1)), []);
  return useMemo(() => ({
    matchKey,
    shopTargetState: readShopTargetUserState(),
    shopTargetPrefs: readLocalShopOverlayPrefs(),
    wishlist: matchKey ? readPersistedWishlist(matchKey, true) : undefined,
  }), [matchKey, revision]);
}

export function resolveMobileTargets(
  { comp, round, liveShopLevel, bannedCovenants, bannedOperators }: Omit<BuildAndroidShopTargetsInput, 'enabled'>,
  userState: ShopTargetUserState,
  wishlist?: PersistedWishlist,
) {
  const derived = comp ? deriveCompShopTargets({
    comp, hasExplicitComp: true, round, liveShopLevel, bannedCovenants, bannedOperators, productMode: 'full',
  }) : [];
  const targets = mergeShopTargets(derived, userState, wishlist, null, {
    hasExplicitComp: Boolean(comp), compId: comp?.id,
  });
  return { derived, targets };
}

export function buildAndroidShopTargetsPayload(input: BuildAndroidShopTargetsInput): AndroidShopTargetsPayload {
  const isFull = input.productMode !== 'telemetry';
  const activeComp = isFull ? (input.comp ?? null) : null;
  const userState = input.userState ?? createEmptyShopTargetUserState();
  const autoTriple = input.prefs?.autoTriple ?? true;
  const autoTrackBoardNonGold = input.prefs?.autoTrackBoardNonGold ?? true;
  const stopOnGold = input.prefs?.stopOnGold ?? true;
  // The native overlay can see a changed squad before the next WebView poll.
  // Defer covenant bans until it has the actual bonds of the card on sale.
  const filterCovenants = input.matchSerial === undefined ? input.bannedCovenants : undefined;

  // 现有底壳会持久化整份名单，matchSerial 仅约束禁选。当局心仪不下发为常驻描框目标。
  const { targets: resolved } = resolveMobileTargets({
    ...input, comp: activeComp, bannedCovenants: filterCovenants,
  }, userState);

  const bannedCovSet = new Set((input.bannedCovenants ?? []).filter(Boolean));
  const entryBans = filterCovenants ? bannedCovSet : new Set<string>();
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
      if (isOperatorBlockedByBans(entry.id || name, entryBans, bannedOpSet)) continue;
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
    ...(input.matchSerial !== undefined ? {
      liveRules: {
        matchSerial: input.matchSerial,
        selected: [...scopedCovenants],
        excluded: [...scopedExcludedSet],
        bannedCovenants: [...bannedCovSet],
        bannedOperators: [...bannedOpSet],
      },
    } : {}),
    coreNames,
    transitionNames: dedupTransition,
    holdNames: dedupHold,
    equipNames,
    covenantNames,
    bannedNames,
    autoTriple,
    autoTrackBoardNonGold,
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

export interface MobileShopTargetSheetProps extends MobileCalibrationProps {
  open: boolean;
  onClose: () => void;
  productMode: 'full' | 'telemetry';
  overlay?: boolean;
  enabled: boolean;
  onToggleEnabled?: (next: boolean) => void;
  comp?: MetaCompGuide | null;
  round?: number;
  liveShopLevel?: number | null;
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  initialCalibrationOpen?: boolean;
  matchKey?: string;
  wishlist?: PersistedWishlist;
}

export const MobileShopTargetSheet: React.FC<MobileShopTargetSheetProps> = (props) => {
  if (!props.open) return null;
  return <MobileShopTargetSheetOpen {...props} />;
};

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
  matchKey,
  wishlist,
  initialCalibrationOpen = false,
  ...calibrationProps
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
  // HUD receipts recreate the submit callback; they are not requests to reopen the drawer.
  const startInCalibration = !overlay && initialCalibrationOpen && !!calibrationProps.onUpdateCalibration;
  const [calDrawerOpen, setCalDrawerOpen] = useState(startInCalibration);
  const presetInputRef = useRef<HTMLInputElement>(null);

  useEscapeLayer(open, ESCAPE_PRIORITY.MODAL, onClose);

  useEffect(() => {
    if (startInCalibration) setCalDrawerOpen(true);
  }, [startInCalibration]);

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

  const { derived: compTargets, targets: resolvedTargets } = useMemo(() => resolveMobileTargets({
    comp: activeComp, round, liveShopLevel, bannedCovenants, bannedOperators,
  }, userState), [activeComp, round, liveShopLevel, bannedCovenants, bannedOperators, userState]);
  const matchWishes = activeComp ? undefined : wishlist;

  const compDerivedIds = useMemo(() => new Set(compTargets.map(t => t.id)), [compTargets]);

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

  const handleToggleRule = (key: 'autoTriple' | 'autoTrackBoardNonGold' | 'stopOnGold') => {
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
          matchKey,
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
      { compDerivedIds, isCurrentlyActive: false, compId: activeCompId, matchKey },
    ));
  };

  const handleToggleEquip = (eq: MobileCatalogEquip) => {
    const existing = selectedMap.get(`equip:${eq.id}`);
    setUserState(toggleShopTargetEntry(
      { id: eq.id, kind: 'equip', name: eq.name, tier: eq.tier, mode: 'track' },
      { compDerivedIds, isCurrentlyActive: Boolean(existing), compId: activeCompId, matchKey },
    ));
  };

  const handleCycleTarget = (entry: ResolvedShopTargetEntry) => {
    setUserState(cycleShopTargetMode(entry, { compId: activeCompId, matchKey }));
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
      matchKey,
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
            {onToggleEnabled && <button
              type="button"
              className={`m-shop-switch${enabled ? ' is-on' : ''}`}
              aria-pressed={enabled}
              onClick={() => onToggleEnabled(!enabled)}
            >
              <i className="m-shop-switch-dot" aria-hidden="true" />
              <span>{enabled ? '已开' : '已关'}</span>
            </button>}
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
        {(calibrationProps.onSetCutoutMarginPct || calibrationProps.onUpdateCalibration) && (
          <MobileCalibrationPanel {...calibrationProps} overlay={overlay}
            expanded={calDrawerOpen} setExpanded={setCalDrawerOpen} />
        )}
        {!calDrawerOpen && (
        <>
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
                onClick={() => setUserState(resetShopTargetOverrides(matchKey, { compId: activeCompId }))}
              >
                <RotateCcw size={11} /> 恢复默认
              </button>
            )}
            {totalActiveCount > 0 && (
              <button
                type="button"
                className="m-shop-mini-btn is-danger"
                onClick={() => setUserState(clearAllShopTargets(matchKey, {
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
            <span>差1追金</span>
          </button>
          <button
            type="button"
            className={`m-shop-rule-chip${localPrefs.autoTrackBoardNonGold ? ' is-active' : ''}`}
            aria-pressed={localPrefs.autoTrackBoardNonGold}
            onClick={() => handleToggleRule('autoTrackBoardNonGold')}
          >
            {localPrefs.autoTrackBoardNonGold && <Check size={11} aria-hidden="true" />}
            <span>盯场上未精锐</span>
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

        <div className="m-shop-presets-row" aria-label="常用自定义预设">
          {userState.presets.map(preset => (
            <div key={preset.id} className="m-shop-preset-chip">
              <button
                type="button"
                className="m-shop-preset-apply"
                onClick={() => setUserState(applyShopTargetPreset(preset.id, matchKey, { compId: activeCompId }))}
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
                        {!selected && !isCovSelected && !banned && matchWishes?.chars.includes(op.id) &&
                          <span className="m-shop-sel-badge">心仪</span>}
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
                      {!selected && matchWishes?.traps.includes(eq.id) && <span className="m-shop-eq-mark">心仪</span>}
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
        </>
        )}
        </div>
      </section>
    </div>
  );
};

export default MobileShopTargetSheet;
