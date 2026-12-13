// 青逝痕 Tenkinoko 制作
import { OverlayDiagnosticButton } from '../shared/OverlayDiagnosticButton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Plus,
  RotateCcw,
  Search,
  Settings2,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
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
import type { WorkshopLineup } from '../shared/lineupSchema';
import type { BattleReport } from './battleReportData';
import { buildDeckMatchKey, readPersistedWishlist } from './deckWishlistStorage';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import type { GuideFeaturedLoadoutItem } from './compGuideTacticalBrief';
import { normalizeOperatorName } from './covenantBonds';
import { EquipIcon } from './EquipIcon';
import {
  COMPANION_CALIBRATION_PRESETS,
  clampCompanionOffset,
  clampCompanionScalePercent,
  clampShopOffset,
  clampShopScalePercent,
  clampUiScalePercent,
  type ShopSlotOrderMode,
} from './shopOverlayGeometry';
import {
  applyShopTargetPreset,
  clearAllShopTargets,
  collectBoardTrackableOperators,
  cycleShopTargetMode,
  deleteShopTargetPreset,
  deriveCompShopTargets,
  getGameOverlayBridge,
  isOperatorBlockedByBans,
  MAX_SHOP_TARGET_PRESETS,
  mergeShopTargets,
  normalizeShopOverlayPrefs,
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
  trackBoardNonGoldenOperators,
  writeLocalShopOverlayPrefs,
  subscribeGameOverlayState,
  type GameOverlayBridgeState,
  type ResolvedShopTargetEntry,
  type ShopOverlayPrefs,
  type ShopTargetEntry,
  type ShopTargetTier,
  type ShopTargetUserState,
} from './shopTargetStore';
import { FrameStatus, FrameTools, ShopPositionLock, useFrameEditing } from './ShopPositionLock';
import { CalibrationGuide, hasDesktopAdjustment } from '../shared/CalibrationGuide';
import './shopOverlay.css';

// ---------- Precomputed Lightweight Catalog Lists (no operatorReference.json) ----------

interface CatalogOperatorItem {
  id: string;
  charId: string;
  name: string;
  tier: number;
  tierRoman: string;
  bonds: readonly string[];
  isAssist: boolean;
  isMercenary: boolean;
  searchIndex: string;
}

interface CatalogEquipItem {
  id: string;
  trapId: string;
  name: string;
  tier: number;
  tierRoman: string;
  giveBond: string;
  searchText: string;
}

let cachedCatalogOperators: readonly CatalogOperatorItem[] | null = null;

function getCatalogOperators(): readonly CatalogOperatorItem[] {
  if (cachedCatalogOperators) return cachedCatalogOperators;
  const seen = new Set<string>();
  const list: CatalogOperatorItem[] = [];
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
      isMercenary: op.triggerKind === '自选外援',
      searchIndex: buildOperatorSearchIndex(op.name, op.charId, op.bonds.join(' ')),
    });
  }
  list.sort((a, b) => a.tier - b.tier || Number(a.isAssist) - Number(b.isAssist) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  cachedCatalogOperators = list;
  return list;
}

// 5 2-item synthesis-only fusion equips absent from stronghold_catalog.json shop_equips (never rollable in shop)
const NON_SHOP_FUSION_EQUIP_IDS = new Set<string>([
  'trap_1148_acarm148', // 不退者卫护系统
  'trap_1151_acarm151', // 动能轰击弩
  'trap_1154_acarm154', // 汲取者之镰
  'trap_1145_acarm145', // 驱逐者防暴装备
  'trap_1156_acarm156', // 天马之耀
]);

export const CATALOG_EQUIPS: readonly CatalogEquipItem[] = (() => {
  const byClean = new Map<string, CatalogEquipItem>();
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
  return [...byClean.values()].sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name, 'zh-Hans-CN'));
})();

const CORE_COVENANTS = PACT_COVENANTS.filter(c => c.kind === 'core');
const SUB_COVENANTS = PACT_COVENANTS.filter(c => c.kind === 'sub');

const MODE_LABELS: Readonly<Record<ShopTargetTier, string>> = {
  key: '★关键',
  track: '追踪',
  hold: '卡普',
};

const SLOT_ORDER_OPTIONS: readonly { value: ShopSlotOrderMode; label: string }[] = [
  { value: 'auto', label: '自动 (标准右起)' },
  { value: 'rtl', label: '右起 (标准)' },
  { value: 'ltr', label: '左起 (兼容备用)' },
];

// ---------- Memoized Catalog Cards ----------

interface OpCardProps {
  item: CatalogOperatorItem;
  selectedMode: ShopTargetTier | null;
  covenantMatch?: string | null;
  covenantExcluded?: boolean;
  banned: boolean;
  onSelect: (item: CatalogOperatorItem) => void;
}

const CatalogOperatorCard = React.memo<OpCardProps>(({
  item,
  selectedMode,
  covenantMatch = null,
  covenantExcluded = false,
  banned,
  onSelect,
}) => {
  const isCovenantSelected = !selectedMode && !banned && Boolean(covenantMatch);
  const effectiveSelected = Boolean(selectedMode || isCovenantSelected);
  const effectiveMode = selectedMode ?? (isCovenantSelected ? 'covenant' : '');
  const isDisabled = banned && !selectedMode;
  return (
    <button
      type="button"
      className="st-grid-card"
      data-selected={effectiveSelected ? '1' : '0'}
      data-mode={effectiveMode}
      data-covenant-excluded={covenantExcluded ? '1' : '0'}
      data-banned={banned ? '1' : '0'}
      disabled={isDisabled}
      onClick={() => onSelect(item)}
      title={
        isDisabled
          ? '本局已受限禁选'
          : isCovenantSelected
            ? `${item.name}（${item.tier}阶 · ${item.bonds.join('/') || '协防'}）· 因勾选盟约「${covenantMatch}」自动选中，点击可单独排除`
            : covenantExcluded
              ? `${item.name}（${item.tier}阶 · ${item.bonds.join('/') || '协防'}）· 已从已选盟约中排除，点击恢复勾选`
              : `${item.name}（${item.tier}阶 · ${item.bonds.join('/') || '协防'}）${banned ? ' · 本局已受限禁选（点击移除）' : ''}`
      }
    >
      <div className="st-grid-thumb">
        <OperatorAvatar
          name={item.name}
          tier={item.tierRoman}
          size="sm"
          showName={false}
          showTier={true}
          className="st-op-avatar"
        />
        {effectiveSelected && (
          <span className="st-grid-check" data-mode={effectiveMode} aria-hidden="true">
            <Check size={11} strokeWidth={3} />
          </span>
        )}
        {isCovenantSelected && covenantMatch && (
          <span className="st-grid-cov-tag">凑·{covenantMatch}</span>
        )}
        {banned && <span className="st-grid-banned">受限</span>}
      </div>
      <span className="st-grid-name">{item.name}</span>
    </button>
  );
});

interface EquipCardProps {
  item: CatalogEquipItem;
  selectedMode: ShopTargetTier | null;
  onSelect: (item: CatalogEquipItem) => void;
}

const CatalogEquipCard = React.memo<EquipCardProps>(({ item, selectedMode, onSelect }) => (
  <button
    type="button"
    className="st-grid-card is-equip"
    data-selected={selectedMode ? '1' : '0'}
    data-mode={selectedMode ?? ''}
    onClick={() => onSelect(item)}
    title={`${item.name}（${item.tier}阶装备${item.giveBond ? ` · ${item.giveBond}` : ''}）`}
  >
    <div className="st-grid-thumb is-equip">
      <EquipIcon trapId={item.trapId} name={item.name} size={42} className="st-equip-icon" />
      <span className={`st-equip-tier t-${item.tier}`}>{item.tierRoman}</span>
      {selectedMode && (
        <span className="st-grid-check" data-mode={selectedMode} aria-hidden="true">
          <Check size={11} strokeWidth={3} />
        </span>
      )}
    </div>
    <span className="st-grid-name">{item.name}</span>
  </button>
));

// ---------- Inline Compact Bar (for MetaCompsView / DesktopCompGuide / LiteCockpitView) ----------

export interface ShopTargetInlineBarProps {
  variant: 'picker' | 'guide' | 'lite' | 'drawer';
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  onOpenModal: () => void;
  targets: readonly ResolvedShopTargetEntry[];
  covenants: readonly string[];
  hasExplicitComp?: boolean;
  compTitle?: string;
  syncRound?: number | null;
  shortcut?: string;
  safeGpu?: boolean;
  onRelaunchNormalGpu?: () => void | Promise<unknown>;
  className?: string;
}

export const ShopTargetInlineBar: React.FC<ShopTargetInlineBarProps> = ({
  variant,
  enabled,
  onToggleEnabled,
  onOpenModal,
  targets,
  covenants,
  hasExplicitComp = false,
  compTitle = '',
  syncRound = null,
  safeGpu = false,
  onRelaunchNormalGpu,
  className = '',
}) => {
  const [relaunchingGpu, setRelaunchingGpu] = useState(false);
  const nativeRelaunchNormalGpu = typeof window !== 'undefined'
    && typeof window.electronAPI?.relaunchNormalGpu === 'function'
    ? window.electronAPI.relaunchNormalGpu
    : undefined;
  const relaunchHandler = onRelaunchNormalGpu ?? nativeRelaunchNormalGpu;
  const canRelaunchNormalGpu = Boolean(relaunchHandler);
  const handleRelaunchNormalGpu = () => {
    if (!relaunchHandler || relaunchingGpu) return;
    setRelaunchingGpu(true);
    try {
      const res = relaunchHandler();
      if (res && typeof (res as Promise<unknown>).catch === 'function') {
        void (res as Promise<unknown>).catch(() => setRelaunchingGpu(false));
      }
    } catch {
      setRelaunchingGpu(false);
    }
  };
  const previewMax = variant === 'guide' ? 6 : variant === 'lite' ? 4 : 3;
  const previewTargets = targets.slice(0, previewMax);
  const overflowCount = Math.max(0, targets.length - previewTargets.length);
  const covSummary = covenants.length > 0
    ? `凑·${covenants.slice(0, 2).join('/')}${covenants.length > 2 ? `+${covenants.length - 2}` : ''}`
    : '';
  const isCalmPicker = variant === 'picker' && !hasExplicitComp && targets.length === 0 && covenants.length === 0;

  return (
    <div
      className={`st-inline-bar is-${variant}${isCalmPicker ? ' is-calm' : ''} ${className}`.trim()}
      data-enabled={enabled && !safeGpu ? '1' : '0'}
      data-safe-gpu={safeGpu ? '1' : '0'}
    >
      <div className="st-inline-left">
        <span className="st-inline-title">
          <Crosshair size={13} />
          <span>商店描框</span>
        </span>
        <button
          type="button"
          className="st-toggle-pill is-compact"
          aria-pressed={enabled && !safeGpu}
          disabled={safeGpu}
          onClick={() => onToggleEnabled(!enabled)}
          title={safeGpu ? '安全图形模式下不可用透明覆层' : '点击开关游戏内商店描框'}
        >
          <i className="st-toggle-dot" aria-hidden="true" />
          <span>{safeGpu ? '安全模式' : enabled ? '已开' : '已关'}</span>
        </button>
      </div>

      <div className="st-inline-summary">
        {safeGpu ? (
          <div className="st-inline-safe-gpu">
            <span
              className="st-inline-placeholder"
              title={canRelaunchNormalGpu
                ? '安全图形模式已停用覆层；若此前仅为偶发崩溃，可点右侧按钮恢复标准模式并重启'
                : '安全图形模式已停用覆层；请升级新版底壳或删除数据目录下 startup-prefs.json 后重启'}
            >
              安全图形模式已停用覆层
            </span>
            {canRelaunchNormalGpu && (
              <button
                type="button"
                className="st-safe-gpu-recover-btn"
                disabled={relaunchingGpu}
                onClick={handleRelaunchNormalGpu}
                title="清除安全图形模式并重启终端；若本机显卡环境仍异常，终端将自动退回安全模式"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>
                  {relaunchingGpu
                    ? '重启中…'
                    : variant === 'drawer' || variant === 'lite'
                      ? '恢复标准模式'
                      : '恢复标准模式并重启'}
                </span>
              </button>
            )}
          </div>
        ) : targets.length === 0 && covenants.length === 0 ? (
          <span
            className="st-inline-placeholder"
            title={variant === 'picker' && !hasExplicitComp ? '选定右侧阵容后自动在游戏商店高亮目标卡' : undefined}
          >
            {variant === 'guide' && hasExplicitComp && compTitle
              ? `已跟打「${compTitle}」`
              : variant === 'picker' && !hasExplicitComp
                ? '选定右侧阵容后自动在游戏商店高亮目标卡'
                : '选定目标牌，商店自动描框'}
          </span>
        ) : (
          <div className="st-inline-chips">
            {hasExplicitComp && (
              <span className="st-mini-sync-tag">
                {syncRound && syncRound >= 1 ? `跟随实局 R${syncRound}` : '跟随本阶'}
              </span>
            )}
            {previewTargets.map(item => (
              <span
                key={`${item.kind}:${item.id}`}
                className="st-mini-chip"
                data-mode={item.mode}
                data-kind={item.kind}
                title={item.name}
              >
                {item.mode === 'key' ? '★' : ''}
                {item.name}
              </span>
            ))}
            {overflowCount > 0 && <span className="st-mini-more">+{overflowCount}</span>}
            {covenants.length > 0 && (
              <span
                className="st-mini-cov"
                title={`过渡可抓盟约：${covenants.join('、')}`}
              >
                {covSummary}
              </span>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        className="st-inline-action"
        onClick={onOpenModal}
      >
        {targets.length > 0 || covenants.length > 0 ? '改目标' : isCalmPicker ? '设置' : '定目标'}
      </button>
    </div>
  );
};

// ---------- Main One-Screen Centered Modal ----------

export interface ShopTargetModalProps {
  open: boolean;
  onClose: () => void;
  report?: BattleReport | null;
  matchKey?: string;
  hasExplicitComp?: boolean;
  comp?: MetaCompGuide | null;
  round?: number;
  workshopLineup?: WorkshopLineup | null;
  featuredLoadouts?: readonly GuideFeaturedLoadoutItem[];
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  prefs?: ShopOverlayPrefs;
  onUpdatePrefs?: (patch: Partial<ShopOverlayPrefs>) => void | Promise<unknown>;
  onTriggerCalibration?: (durationMs?: number) => void | Promise<unknown>;
  safeGpu?: boolean;
  onRelaunchNormalGpu?: () => void | Promise<unknown>;
  productMode?: 'full' | 'telemetry';
  initialView?: 'pick' | 'calibrate';
  initialBridgeState?: GameOverlayBridgeState | null;
}

export const ShopTargetModal: React.FC<ShopTargetModalProps> = (props) => {
  if (!props.open) return null;
  return <ShopTargetModalOpen {...props} />;
};

const ShopTargetModalOpen: React.FC<ShopTargetModalProps> = ({
  open,
  onClose,
  report = null,
  matchKey: matchKeyProp,
  hasExplicitComp = false,
  comp = null,
  round,
  workshopLineup = null,
  featuredLoadouts,
  bannedCovenants: bannedCovenantsProp,
  bannedOperators: bannedOperatorsProp,
  prefs: prefsProp,
  onUpdatePrefs,
  onTriggerCalibration,
  safeGpu = false,
  onRelaunchNormalGpu,
  productMode,
  initialView = 'pick',
  initialBridgeState = null,
}) => {
  const effectiveMode = productMode ?? PRODUCT_BRAND.mode;
  const isFullMode = effectiveMode === 'full';
  const matchKey = matchKeyProp ?? buildDeckMatchKey(report);

  const [relaunchingGpu, setRelaunchingGpu] = useState(false);
  const nativeRelaunchNormalGpu = typeof window !== 'undefined'
    && typeof window.electronAPI?.relaunchNormalGpu === 'function'
    ? window.electronAPI.relaunchNormalGpu
    : undefined;
  const relaunchHandler = onRelaunchNormalGpu ?? nativeRelaunchNormalGpu;
  const canRelaunchNormalGpu = Boolean(relaunchHandler);
  const handleRelaunchNormalGpu = () => {
    if (!relaunchHandler || relaunchingGpu) return;
    setRelaunchingGpu(true);
    try {
      const res = relaunchHandler();
      if (res && typeof (res as Promise<unknown>).catch === 'function') {
        void (res as Promise<unknown>).catch(() => setRelaunchingGpu(false));
      }
    } catch {
      setRelaunchingGpu(false);
    }
  };

  const [view, setView] = useState<'pick' | 'calibrate'>(initialView);
  const [userState, setUserState] = useState<ShopTargetUserState>(() => readShopTargetUserState());
  const [localPrefs, setLocalPrefs] = useState<ShopOverlayPrefs>(() => readLocalShopOverlayPrefs());
  const [wishTick, setWishTick] = useState(0);

  const [catalogTab, setCatalogTab] = useState<'operator' | 'equip'>('operator');
  const [tierFilter, setTierFilter] = useState<number | 'all'>('all');
  const [query, setQuery] = useState('');
  const [showSubCovenants, setShowSubCovenants] = useState(false);

  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [calFeedback, setCalFeedback] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [liveBridgeState, setLiveBridgeState] = useState<GameOverlayBridgeState | null>(initialBridgeState);
  const calTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const presetInputRef = useRef<HTMLInputElement>(null);

  const effectivePrefs = useMemo(
    () => normalizeShopOverlayPrefs(liveBridgeState?.activeCalibration,
      normalizeShopOverlayPrefs(prefsProp ?? localPrefs, readLocalShopOverlayPrefs())),
    [prefsProp, localPrefs, liveBridgeState?.activeCalibration],
  );

  // Reset subview cleanly when reopened
  useEffect(() => {
    if (open) {
      setView(initialView);
      setSavingPreset(false);
      setPresetName('');
    }
  }, [open, initialView]);

  // Sync user targets & wishlist changes across components/tabs
  useEffect(() => {
    if (!open) return;
    setUserState(readShopTargetUserState());
    setWishTick(t => t + 1);
    return subscribeShopTargets(() => {
      setUserState(readShopTargetUserState());
      setLocalPrefs(readLocalShopOverlayPrefs());
      setWishTick(t => t + 1);
    });
  }, [open, matchKey]);

  // Sync IPC state & diagnostics on open
  useEffect(() => {
    if (!open) { setLiveBridgeState(null); return; }
    const bridge = getGameOverlayBridge();
    if (!bridge) return;
    let alive = true;
    const apply = (state: GameOverlayBridgeState | null | undefined) => {
      if (!alive || !state) return;
      setLiveBridgeState(state);
      if (!prefsProp) {
        const next = normalizeShopOverlayPrefs(state.prefs ?? state, readLocalShopOverlayPrefs());
        setLocalPrefs(next);
      }
    };
    const off = subscribeGameOverlayState(bridge, apply);
    return () => {
      alive = false;
      off();
    };
  }, [open, prefsProp]);

  // Close on Escape via unified priority stack (cancels preset input first if active)
  const handleEscapeDismiss = useCallback(() => {
    if (savingPreset) {
      setSavingPreset(false);
      setPresetName('');
      return;
    }
    onClose();
  }, [onClose, savingPreset]);
  useEscapeLayer(open, ESCAPE_PRIORITY.MODAL, handleEscapeDismiss);

  useEffect(() => {
    if (savingPreset) {
      presetInputRef.current?.focus();
    }
  }, [savingPreset]);

  useEffect(() => {
    return () => {
      if (calTimerRef.current) clearTimeout(calTimerRef.current);
    };
  }, []);

  const effectiveBannedCovenants = useMemo(() => {
    const merged = new Set<string>([
      ...(report?.bannedCovenants ?? []),
      ...(bannedCovenantsProp ?? []),
    ].filter(Boolean));
    return [...merged];
  }, [report?.bannedCovenants, bannedCovenantsProp]);

  const effectiveBannedOperators = useMemo(() => {
    const merged = new Set<string>([
      ...(report?.bannedOperators ?? []),
      ...(bannedOperatorsProp ?? []),
    ].filter(Boolean));
    return [...merged];
  }, [report?.bannedOperators, bannedOperatorsProp]);

  const bannedCovSet = useMemo(() => new Set(effectiveBannedCovenants), [effectiveBannedCovenants]);
  const bannedOpSet = useMemo(
    () => new Set([
      ...effectiveBannedOperators.flatMap(n => [n, normalizeOperatorName(n)]),
      ...(report?.bannedCharIds ?? []),
    ].filter(Boolean)),
    [effectiveBannedOperators, report?.bannedCharIds],
  );

  const selfSeat = report ? (report.self ?? (report.deckPool?.isSingle ? 1 : null)) : null;
  const selfLineup = selfSeat !== null ? report?.lineups?.[selfSeat] : undefined;
  const liveShopLevel = selfLineup?.shopLevel ?? null;
  const effectiveRound = round ?? report?.current ?? 1;
  const showCompSync = isFullMode && hasExplicitComp && Boolean(comp);
  const activeCompId = showCompSync && comp?.id ? comp.id : undefined;

  const { catalogOperators, squadBannedSet, dynamicCovenantsByOp } = useMemo(() => {
    const baseCatalogOperators = getCatalogOperators();
    const seenIds = new Set(baseCatalogOperators.map(o => o.charId));
    const seenNames = new Set(baseCatalogOperators.map(o => normalizeOperatorName(o.name)).filter(Boolean));
    const extras: CatalogOperatorItem[] = [];
    const bannedInSquad = new Set<string>();
    const dynCovMap = new Map<string, readonly string[]>();

    const unitTierByChar = new Map<string, number>();
    for (const u of [...(selfLineup?.deployed ?? []), ...(selfLineup?.bench ?? [])]) {
      if (u.charId && u.tier >= 1 && u.tier <= 6 && !unitTierByChar.has(u.charId)) {
        unitTierByChar.set(u.charId, u.tier);
      }
    }

    for (const op of report?.deckPool?.operators ?? []) {
      const norm = normalizeOperatorName(op.name);
      if (op.covenants.length > 0) {
        if (op.charId && !dynCovMap.has(op.charId)) dynCovMap.set(op.charId, op.covenants);
        if (norm && !dynCovMap.has(norm)) dynCovMap.set(norm, op.covenants);
      }
      if (!op.charId || seenIds.has(op.charId) || (norm && seenNames.has(norm))) continue;
      seenIds.add(op.charId);
      if (norm) seenNames.add(norm);
      const safeTier = Math.max(1, Math.min(6, Math.trunc(op.tier || 5)));
      const displayName = op.name || op.charId;
      extras.push({
        id: op.charId,
        charId: op.charId,
        name: displayName,
        tier: safeTier,
        tierRoman: ROMAN_TIER[safeTier] ?? String(safeTier),
        bonds: op.covenants,
        isAssist: true,
        isMercenary: safeTier >= 5,
        searchIndex: buildOperatorSearchIndex(displayName, op.charId, op.covenants.join(' ')),
      });
    }

    for (const sq of selfLineup?.squad ?? []) {
      const norm = normalizeOperatorName(sq.name);
      if (sq.isBanned) {
        if (sq.charId) bannedInSquad.add(sq.charId);
        if (norm) bannedInSquad.add(norm);
      }
      if (sq.covenants.length > 0) {
        if (sq.charId && !dynCovMap.has(sq.charId)) dynCovMap.set(sq.charId, sq.covenants);
        if (norm && !dynCovMap.has(norm)) dynCovMap.set(norm, sq.covenants);
      }
      if (!sq.charId || seenIds.has(sq.charId) || (norm && seenNames.has(norm))) continue;
      seenIds.add(sq.charId);
      if (norm) seenNames.add(norm);
      const safeTier = Math.max(1, Math.min(6, Math.trunc(unitTierByChar.get(sq.charId) ?? 5)));
      const displayName = sq.name || sq.charId;
      extras.push({
        id: sq.charId,
        charId: sq.charId,
        name: displayName,
        tier: safeTier,
        tierRoman: ROMAN_TIER[safeTier] ?? String(safeTier),
        bonds: sq.covenants,
        isAssist: true,
        isMercenary: safeTier >= 5,
        searchIndex: buildOperatorSearchIndex(displayName, sq.charId, sq.covenants.join(' ')),
      });
    }

    if (extras.length === 0) {
      return {
        catalogOperators: baseCatalogOperators,
        squadBannedSet: bannedInSquad,
        dynamicCovenantsByOp: dynCovMap,
      };
    }

    const merged = [...baseCatalogOperators, ...extras].sort(
      (a, b) => a.tier - b.tier || Number(a.isAssist) - Number(b.isAssist) || a.name.localeCompare(b.name, 'zh-Hans-CN'),
    );
    return {
      catalogOperators: merged,
      squadBannedSet: bannedInSquad,
      dynamicCovenantsByOp: dynCovMap,
    };
  }, [report?.deckPool?.operators, selfLineup?.squad, selfLineup?.deployed, selfLineup?.bench]);

  const compTargets = useMemo<ShopTargetEntry[]>(
    () => deriveCompShopTargets({
      comp,
      hasExplicitComp: showCompSync,
      round: effectiveRound,
      liveShopLevel,
      bannedCovenants: effectiveBannedCovenants,
      bannedOperators: effectiveBannedOperators,
      workshopLineup,
      featuredLoadouts,
      productMode: effectiveMode,
    }),
    [
      comp,
      showCompSync,
      effectiveRound,
      liveShopLevel,
      effectiveBannedCovenants,
      effectiveBannedOperators,
      workshopLineup,
      featuredLoadouts,
      effectiveMode,
    ],
  );

  const compTargetIdSet = useMemo(() => new Set(compTargets.map(t => t.id)), [compTargets]);

  const wishlist = useMemo(
    () => (matchKey && matchKey !== 'none' ? readPersistedWishlist(matchKey, true) : null),
    [matchKey, wishTick],
  );

  const resolvedTargets = useMemo(
    () => mergeShopTargets(compTargets, userState, wishlist, report, {
      hasExplicitComp: showCompSync,
      compId: activeCompId,
    }),
    [compTargets, userState, wishlist, report, showCompSync, activeCompId],
  );

  const activeCovenants = useMemo(
    () => (activeCompId
      ? (userState.compOverrides?.[activeCompId]?.covenants ?? [])
      : userState.covenants),
    [activeCompId, userState.compOverrides, userState.covenants],
  );

  const activeCovenantExcludedIds = useMemo(
    () => readActiveCovenantExcludedIds(userState, activeCompId),
    [userState, activeCompId],
  );

  const covenantExcludedSet = useMemo(
    () => new Set(activeCovenantExcludedIds),
    [activeCovenantExcludedIds],
  );

  const covenantCoverageStats = useMemo(() => {
    if (activeCovenants.length === 0) return { covered: 0, excluded: 0 };
    let covered = 0;
    let excluded = 0;
    for (const item of catalogOperators) {
      const normItemName = normalizeOperatorName(item.name);
      const banned = squadBannedSet.has(item.charId)
        || Boolean(normItemName && squadBannedSet.has(normItemName))
        || isOperatorBlockedByBans(item.charId, bannedCovSet, bannedOpSet, item.bonds);
      const cov = resolveOperatorCovenantCoverage(
        item,
        activeCovenants,
        bannedCovSet,
        bannedOpSet,
        covenantExcludedSet,
        banned,
      );
      if (cov.active) covered += 1;
      else if (cov.excluded) excluded += 1;
    }
    return { covered, excluded };
  }, [activeCovenants, catalogOperators, squadBannedSet, bannedCovSet, bannedOpSet, covenantExcludedSet]);

  const activeModeByOpKey = useMemo(() => {
    const map = new Map<string, ShopTargetTier>();
    for (const t of resolvedTargets) {
      if (t.kind !== 'operator') continue;
      map.set(t.id, t.mode);
      const norm = normalizeOperatorName(t.name);
      if (norm) map.set(norm, t.mode);
    }
    return map;
  }, [resolvedTargets]);

  const activeModeByEquipKey = useMemo(() => {
    const map = new Map<string, ShopTargetTier>();
    for (const t of resolvedTargets) {
      if (t.kind !== 'equip') continue;
      map.set(t.id, t.mode);
      map.set(t.name.replace(/★$/, '').trim(), t.mode);
    }
    return map;
  }, [resolvedTargets]);

  const boardNonGoldCount = useMemo(
    () => collectBoardTrackableOperators(report, { nonGoldenOnly: true }).length,
    [report],
  );

  const activeCompOverride = activeCompId ? userState.compOverrides?.[activeCompId] : undefined;
  const hasOverrides = activeCompId
    ? Boolean(
        (activeCompOverride?.mutedIds.length ?? 0) > 0
        || (activeCompOverride?.customEntries.length ?? 0) > 0
        || (activeCompOverride?.covenants.length ?? 0) > 0
        || (activeCompOverride?.covenantExcludedIds?.length ?? 0) > 0,
      )
    : (userState.mutedIds.length > 0 || userState.customEntries.length > 0 || (userState.covenantExcludedIds?.length ?? 0) > 0);
  const wishlistCount = (wishlist?.chars.length ?? 0) + (wishlist?.traps.length ?? 0);
  const hasAnyClearable = userState.customEntries.length > 0 || userState.covenants.length > 0 || wishlistCount > 0;
  const canSavePreset = userState.presets.length < MAX_SHOP_TARGET_PRESETS
    && (resolvedTargets.length > 0 || activeCovenants.length > 0);
  const hasQuickRowContent = showCompSync
    || boardNonGoldCount > 0
    || userState.presets.length > 0
    || canSavePreset
    || hasAnyClearable;

  const applyLegacyPatch = useCallback((patch: Partial<ShopOverlayPrefs>) => {
    if (onUpdatePrefs) {
      setLocalPrefs(prev => normalizeShopOverlayPrefs({ ...prev, ...patch }, prev));
      void onUpdatePrefs(patch);
      return;
    }
    const nextLocal = writeLocalShopOverlayPrefs(patch);
    setLocalPrefs(nextLocal);
    const bridge = getGameOverlayBridge();
    if (bridge) {
      void bridge.updatePrefs(patch).catch(() => {});
    }
  }, [onUpdatePrefs]);

  const frameEdit = useFrameEditing(liveBridgeState, applyLegacyPatch);
  const applyPrefPatch = frameEdit.apply;
  const isInspecting = liveBridgeState?.calibrationPreview && !liveBridgeState.pickTarget;
  useEffect(() => {
    setCalFeedback(null);
  }, [open, liveBridgeState?.clientSource, isInspecting]);

  const showCalActionFeedback = useCallback((fb: { tone: 'ok' | 'warn'; text: string }) => {
    setCalFeedback(fb);
    if (calTimerRef.current) clearTimeout(calTimerRef.current);
    calTimerRef.current = setTimeout(() => {
      calTimerRef.current = null;
      setCalFeedback(null);
    }, 5000);
  }, []);

  const handleTriggerCalibration = useCallback(async (cancel = false) => {
    // 试框是临时图层，不更改玩家是否启用描框的选择。
    let state: GameOverlayBridgeState | null = null;
    try {
      const raw = onTriggerCalibration
        ? await onTriggerCalibration(cancel ? 0 : 8000)
        : await getGameOverlayBridge()?.triggerCalibration(cancel ? 0 : 8000);
      if (raw && typeof raw === 'object' && 'visible' in raw) {
        state = raw as GameOverlayBridgeState;
        setLiveBridgeState(state);
      }
    } catch {
      state = null;
    }
    if (!state || Boolean(state.calibrationPreview) === cancel) {
      setCalFeedback({ tone: 'warn', text: state?.safeGpu ? '请先恢复硬件加速。' : '未能启动试框，请重新打开悬浮窗。' });
    } else if (cancel) {
      setCalFeedback({ tone: 'ok', text: '已关闭对齐试框。' });
    } else {
      setCalFeedback(null);
    }
    if (calTimerRef.current) clearTimeout(calTimerRef.current);
    calTimerRef.current = setTimeout(() => {
      calTimerRef.current = null;
      setCalFeedback(null);
    }, 8000);
  }, [onTriggerCalibration]);

  const handleToggleOperator = useCallback((item: CatalogOperatorItem) => {
    const normItemName = normalizeOperatorName(item.name);
    const isCurrentlyActive = activeModeByOpKey.has(item.id) || activeModeByOpKey.has(normItemName);
    const banned = squadBannedSet.has(item.charId)
      || Boolean(normItemName && squadBannedSet.has(normItemName))
      || isOperatorBlockedByBans(item.charId, bannedCovSet, bannedOpSet, item.bonds);
    const cov = resolveOperatorCovenantCoverage(
      item,
      activeCovenants,
      bannedCovSet,
      bannedOpSet,
      covenantExcludedSet,
      banned,
    );
    if (isCurrentlyActive) {
      const next = removeOrMuteShopTarget(
        { id: item.id, kind: 'operator', name: item.name },
        {
          matchKey,
          isCompDerived: compTargetIdSet.has(item.id),
          compId: activeCompId,
          alsoExcludeFromCovenant: Boolean(cov.covenant),
        },
      );
      setUserState(next);
      return;
    }
    if (cov.covenant) {
      setUserState(toggleShopTargetCovenantExclusion(item.id, { compId: activeCompId }));
      return;
    }
    const next = toggleShopTargetEntry(
      { id: item.id, kind: 'operator', name: item.name, tier: item.tier },
      { matchKey, compDerivedIds: compTargetIdSet, isCurrentlyActive: false, compId: activeCompId },
    );
    setUserState(next);
  }, [
    activeModeByOpKey,
    squadBannedSet,
    bannedCovSet,
    bannedOpSet,
    activeCovenants,
    covenantExcludedSet,
    matchKey,
    compTargetIdSet,
    activeCompId,
  ]);

  const handleToggleEquip = useCallback((item: CatalogEquipItem) => {
    const isCurrentlyActive = activeModeByEquipKey.has(item.id) || activeModeByEquipKey.has(item.name);
    const next = toggleShopTargetEntry(
      { id: item.id, kind: 'equip', name: item.name, tier: item.tier },
      { matchKey, compDerivedIds: compTargetIdSet, isCurrentlyActive, compId: activeCompId },
    );
    setUserState(next);
  }, [activeModeByEquipKey, matchKey, compTargetIdSet, activeCompId]);

  const handleCyclePill = useCallback((entry: ResolvedShopTargetEntry) => {
    setUserState(cycleShopTargetMode(entry, { matchKey, compId: activeCompId }));
  }, [matchKey, activeCompId]);

  const handleRemovePill = useCallback((entry: ResolvedShopTargetEntry) => {
    let alsoExcludeFromCovenant = false;
    if (entry.kind === 'operator' && activeCovenants.length > 0) {
      const normName = normalizeOperatorName(entry.name);
      const bonds = dynamicCovenantsByOp.get(entry.id)
        ?? (normName ? dynamicCovenantsByOp.get(normName) : undefined)
        ?? catalogOperators.find(op => op.id === entry.id || normalizeOperatorName(op.name) === normName)?.bonds
        ?? [];
      alsoExcludeFromCovenant = activeCovenants.some(c => !bannedCovSet.has(c) && bonds.includes(c));
    }
    setUserState(removeOrMuteShopTarget(entry, {
      matchKey,
      isCompDerived: entry.source === 'comp' || compTargetIdSet.has(entry.id),
      compId: activeCompId,
      alsoExcludeFromCovenant,
    }));
  }, [matchKey, compTargetIdSet, activeCompId, activeCovenants, dynamicCovenantsByOp, catalogOperators, bannedCovSet]);

  const handleToggleCovenant = useCallback((covenantName: string) => {
    setUserState(toggleShopTargetCovenant(covenantName, {
      compId: activeCompId,
      dynamicBondsByOpId: dynamicCovenantsByOp,
    }));
  }, [activeCompId, dynamicCovenantsByOp]);

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = presetName.trim();
    if (!trimmed) return;
    const next = saveShopTargetPreset(trimmed, resolvedTargets, activeCovenants, activeCovenantExcludedIds);
    setUserState(next);
    setPresetName('');
    setSavingPreset(false);
  };

  const filteredOperators = useMemo(() => {
    const q = query.trim();
    return catalogOperators.filter(op => {
      if (tierFilter !== 'all') {
        const matchTier = op.tier === tierFilter
          || ((tierFilter === 5 || tierFilter === 6) && op.isMercenary);
        if (!matchTier) return false;
      }
      if (q && !matchesOperatorQuery(op.searchIndex, q, op.charId)) return false;
      return true;
    });
  }, [catalogOperators, tierFilter, query]);

  const filteredEquips = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CATALOG_EQUIPS.filter(eq => {
      if (tierFilter !== 'all' && eq.tier !== tierFilter) return false;
      if (q && !eq.searchText.includes(q)) return false;
      return true;
    });
  }, [tierFilter, query]);

  const selectedSubCovenants = useMemo(
    () => SUB_COVENANTS.filter(c => activeCovenants.includes(c.name)),
    [activeCovenants],
  );

  if (!open) return null;

  return (
    <div
      className="st-modal-backdrop"
      role="presentation"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="st-modal"
        role="dialog"
        aria-modal="true"
        aria-label="商店抓牌描框"
        data-product-mode={effectiveMode}
      >
        {/* Header */}
        <header className="st-modal-head">
          <div className="st-modal-head-left">
            <h2 className="st-modal-title">
              <Crosshair size={16} />
              <span>商店抓牌描框</span>
            </h2>
            <button
              type="button"
              className="st-toggle-pill"
              aria-pressed={effectivePrefs.enabled && !safeGpu}
              disabled={safeGpu}
              onClick={() => applyPrefPatch({ enabled: !effectivePrefs.enabled })}
              title={safeGpu ? '安全图形模式已停用透明覆层' : '点击开关游戏内商店描框'}
            >
              <i className="st-toggle-dot" aria-hidden="true" />
              <span>{safeGpu ? '安全模式停用' : effectivePrefs.enabled ? '已开启' : '已关闭'}</span>
            </button>
          </div>

          <div className="st-modal-head-right">
            <button
              type="button"
              className="st-head-btn"
              onClick={() => setView(v => (v === 'pick' ? 'calibrate' : 'pick'))}
            >
              {view === 'pick' ? (
                <>
                  <Settings2 size={14} />
                  <span>框位校准</span>
                </>
              ) : (
                <>
                  <ArrowLeft size={14} />
                  <span>返回选牌</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="st-close-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {safeGpu && (
          <div className="st-safe-gpu-banner" role="status">
            <div className="st-safe-gpu-banner-copy">
              <strong>当前处于安全图形模式（硬件加速与透明覆层已停用）</strong>
              <span>
                {canRelaunchNormalGpu
                  ? '若此前仅为偶发显卡驱动或远控/注入组件崩溃，可尝试恢复标准模式；若环境仍异常会自动退回安全模式。'
                  : '当前底壳不支持一键恢复，请升级新版客户端或删除数据目录下的 startup-prefs.json 后重启恢复。'}
              </span>
            </div>
            {canRelaunchNormalGpu && (
              <button
                type="button"
                className="st-safe-gpu-recover-btn is-modal"
                disabled={relaunchingGpu}
                onClick={handleRelaunchNormalGpu}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>{relaunchingGpu ? '正在重启…' : '恢复标准模式并重启'}</span>
              </button>
            )}
          </div>
        )}

        {!safeGpu && view !== 'calibrate' && (onTriggerCalibration || getGameOverlayBridge()?.triggerCalibration) && (
          <CalibrationGuide
            product={effectiveMode}
            surface="desktop"
            adjusted={hasDesktopAdjustment(effectivePrefs) || Boolean(liveBridgeState?.companionPositionLocked || liveBridgeState?.shopPositionLocked)}
            canPreview
            onInspect={() => { setView('calibrate'); return handleTriggerCalibration(); }}
          />
        )}
        {view === 'pick' ? (
          <div className="st-modal-body">
            {/* Row 1: Quick Actions */}
            {hasQuickRowContent && (
            <div className="st-quick-row">
              {showCompSync && comp ? (
                <>
                  <span className="st-comp-sync-badge">
                    已自动同步「{comp.title}」本阶段目标
                  </span>
                  {hasOverrides && (
                    <button
                      type="button"
                      className="st-action-chip"
                      onClick={() => setUserState(resetShopTargetOverrides(matchKey, { compId: activeCompId }))}
                    >
                      <RotateCcw size={12} />
                      <span>恢复默认</span>
                    </button>
                  )}
                  {boardNonGoldCount > 0 && (
                    <button
                      type="button"
                      className="st-action-chip is-accent"
                      onClick={() => setUserState(trackBoardNonGoldenOperators(report, {
                        matchKey,
                        nonGoldenOnly: true,
                        compId: activeCompId,
                        existingCompEntries: compTargets,
                      }))}
                    >
                      <Zap size={12} />
                      <span>盯场上未精锐 ({boardNonGoldCount})</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  {boardNonGoldCount > 0 && (
                    <button
                      type="button"
                      className="st-action-chip is-accent"
                      onClick={() => setUserState(trackBoardNonGoldenOperators(report, {
                        matchKey,
                        nonGoldenOnly: true,
                      }))}
                    >
                      <Zap size={12} />
                      <span>盯场上未精锐 ({boardNonGoldCount})</span>
                    </button>
                  )}

                  {userState.presets.map(preset => (
                    <span key={preset.id} className="st-preset-pill">
                      <button
                        type="button"
                        className="st-preset-apply"
                        onClick={() => setUserState(applyShopTargetPreset(preset.id, matchKey))}
                        title={`一键套用方案「${preset.name}」（${preset.entries.length}目标${preset.covenants.length ? ` · ${preset.covenants.length}盟约` : ''}）`}
                      >
                        {preset.name}
                      </button>
                      <button
                        type="button"
                        className="st-preset-del"
                        aria-label={`删除方案 ${preset.name}`}
                        onClick={() => setUserState(deleteShopTargetPreset(preset.id))}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}

                  {canSavePreset && (
                    savingPreset ? (
                      <form className="st-preset-form" onSubmit={handleSavePreset}>
                        <input
                          ref={presetInputRef}
                          type="text"
                          value={presetName}
                          maxLength={20}
                          onChange={e => setPresetName(e.target.value)}
                          placeholder="方案名称…"
                          aria-label="常用方案名称"
                        />
                        <button type="submit" className="st-action-chip is-accent" disabled={!presetName.trim()}>
                          保存
                        </button>
                        <button
                          type="button"
                          className="st-action-chip"
                          onClick={() => {
                            setSavingPreset(false);
                            setPresetName('');
                          }}
                        >
                          取消
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="st-action-chip"
                        onClick={() => setSavingPreset(true)}
                      >
                        <Plus size={12} />
                        <span>存为常用</span>
                      </button>
                    )
                  )}

                  {hasAnyClearable && (
                    <button
                      type="button"
                      className="st-action-chip is-danger"
                      onClick={() => setUserState(clearAllShopTargets(matchKey))}
                    >
                      <Trash2 size={12} />
                      <span>清空</span>
                    </button>
                  )}
                </>
              )}
            </div>
            )}

            {/* Row 2: Active Targets + Covenant Filter */}
            <div className="st-active-panel">
              <div className="st-active-head">
                <strong>已盯目标 ({resolvedTargets.length})</strong>
                <span className="st-active-hint">
                  点标签切换：追踪(青) → ★关键(金) → 卡普(紫·防三连)
                </span>
              </div>

              {resolvedTargets.length === 0 ? (
                <div className="st-active-empty">
                  点击下方干员或装备即可加入目标，进游戏休整期商店会自动高亮描框。
                </div>
              ) : (
                <div className="st-pill-list">
                  {resolvedTargets.map(entry => {
                    const normEntryName = entry.kind === 'operator' ? normalizeOperatorName(entry.name) : '';
                    const entryCovs = entry.kind === 'operator'
                      ? (dynamicCovenantsByOp.get(entry.id) ?? (normEntryName ? dynamicCovenantsByOp.get(normEntryName) : undefined))
                      : undefined;
                    const entryBanned = entry.kind === 'operator'
                      && (
                        squadBannedSet.has(entry.id)
                        || Boolean(normEntryName && squadBannedSet.has(normEntryName))
                        || isOperatorBlockedByBans(entry.id || entry.name, bannedCovSet, bannedOpSet, entryCovs)
                      );
                    return (
                    <span
                      key={`${entry.kind}:${entry.id}`}
                      className="st-target-pill"
                      data-mode={entry.mode}
                      data-source={entry.source}
                      data-banned={entryBanned ? '1' : '0'}
                    >
                      <button
                        type="button"
                        className="st-pill-main"
                        onClick={() => handleCyclePill(entry)}
                        title={
                          entryBanned
                            ? `${entry.name}（本局已受限禁选，描框已自动跳过；可点右侧 × 移除）`
                            : `左键切换描框优先级（当前：${MODE_LABELS[entry.mode]}）`
                        }
                      >
                        {entry.kind === 'operator' ? (
                          <OperatorAvatar
                            name={entry.name}
                            size="sm"
                            showName={false}
                            showTier={false}
                            className="st-pill-avatar"
                          />
                        ) : (
                          <EquipIcon trapId={entry.id} name={entry.name} size={22} className="st-pill-equip" />
                        )}
                        <span className="st-pill-name">{entry.name}</span>
                        {entryBanned ? (
                          <span className="st-pill-tag is-banned">受限</span>
                        ) : (
                          <span className="st-pill-tag" data-mode={entry.mode}>
                            {MODE_LABELS[entry.mode]}
                          </span>
                        )}
                        {entry.source === 'comp' && (
                          <i className="st-pill-comp-dot" title="来自当前跟打阵容" aria-label="阵容自动同步" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="st-pill-remove"
                        aria-label={`移除 ${entry.name}`}
                        onClick={() => handleRemovePill(entry)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                    );
                  })}
                </div>
              )}

              {/* Covenant transition chips */}
              <div className="st-cov-section">
                <div className="st-cov-row">
                  <span className="st-cov-label">
                    过渡可抓盟约
                    {activeCovenants.length > 0 && (
                      <em className="st-cov-coverage-meta" data-testid="shop-cov-coverage-meta">
                        已勾 {covenantCoverageStats.covered} 人
                        {covenantCoverageStats.excluded > 0 ? ` · 排除 ${covenantCoverageStats.excluded}` : ''}
                      </em>
                    )}
                  </span>
                  <div className="st-cov-chips">
                    {CORE_COVENANTS.map(cov => {
                      const active = activeCovenants.includes(cov.name);
                      const banned = bannedCovSet.has(cov.name);
                      const disabled = banned && !active;
                      return (
                        <button
                          key={cov.id}
                          type="button"
                          className="st-cov-chip"
                          aria-pressed={active}
                          data-banned={banned ? '1' : '0'}
                          disabled={disabled}
                          onClick={() => handleToggleCovenant(cov.name)}
                          title={
                            disabled
                              ? '本局已禁选该盟约'
                              : banned
                                ? `${cov.name}（本局已禁选，点击取消选中）`
                                : active
                                  ? `取消勾选「${cov.name}」（保留跟打与手动已选干员）`
                                  : `勾选「${cov.name}」全部未受限干员（可在下方网格单点排除个别干员）`
                          }
                        >
                          {isFullMode && <CovenantEmblemSvg name={cov.name} size={13} />}
                          <span>{cov.name}</span>
                          {active && banned && <span className="st-cov-ban-tag">受限</span>}
                        </button>
                      );
                    })}
                    {!showSubCovenants && selectedSubCovenants.map(cov => {
                      const banned = bannedCovSet.has(cov.name);
                      return (
                      <button
                        key={cov.id}
                        type="button"
                        className="st-cov-chip is-sub"
                        aria-pressed={true}
                        data-banned={banned ? '1' : '0'}
                        onClick={() => handleToggleCovenant(cov.name)}
                        title={
                          banned
                            ? `${cov.name}（本局已禁选，点击取消选中）`
                            : `取消勾选「${cov.name}」（保留跟打与手动已选干员）`
                        }
                      >
                        {isFullMode && <CovenantEmblemSvg name={cov.name} size={13} />}
                        <span>{cov.name}</span>
                        {banned && <span className="st-cov-ban-tag">受限</span>}
                      </button>
                      );
                    })}
                    <button
                      type="button"
                      className="st-cov-expand"
                      onClick={() => setShowSubCovenants(v => !v)}
                    >
                      {showSubCovenants ? (
                        <>
                          <span>收起附加盟约</span>
                          <ChevronUp size={12} />
                        </>
                      ) : (
                        <>
                          <span>附加盟约</span>
                          <ChevronDown size={12} />
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {showSubCovenants && (
                  <div className="st-cov-sub-row">
                    {SUB_COVENANTS.map(cov => {
                      const active = activeCovenants.includes(cov.name);
                      const banned = bannedCovSet.has(cov.name);
                      const disabled = banned && !active;
                      return (
                        <button
                          key={cov.id}
                          type="button"
                          className="st-cov-chip is-sub"
                          aria-pressed={active}
                          data-banned={banned ? '1' : '0'}
                          disabled={disabled}
                          onClick={() => handleToggleCovenant(cov.name)}
                          title={
                            disabled
                              ? '本局已禁选该盟约'
                              : banned
                                ? `${cov.name}（本局已禁选，点击取消选中）`
                                : active
                                  ? `取消勾选「${cov.name}」（保留跟打与手动已选干员）`
                                  : `勾选「${cov.name}」全部未受限干员（可在下方网格单点排除个别干员）`
                          }
                        >
                          {isFullMode && <CovenantEmblemSvg name={cov.name} size={13} />}
                          <span>{cov.name}</span>
                          {active && banned && <span className="st-cov-ban-tag">受限</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Row 3: Catalog Grid */}
            <div className="st-catalog-panel">
              <div className="st-catalog-toolbar">
                <div className="st-seg-group" role="group" aria-label="目标类型">
                  <button
                    type="button"
                    aria-pressed={catalogTab === 'operator'}
                    onClick={() => setCatalogTab('operator')}
                  >
                    干员
                  </button>
                  <button
                    type="button"
                    aria-pressed={catalogTab === 'equip'}
                    onClick={() => setCatalogTab('equip')}
                  >
                    装备
                  </button>
                </div>

                <label className="st-search-box">
                  <Search size={13} />
                  <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={catalogTab === 'operator' ? '搜干员 / 拼音首字母 / 俗称…' : '搜装备名称 / 盟约…'}
                  />
                  {query && (
                    <button
                      type="button"
                      className="st-search-clear"
                      aria-label="清空搜索"
                      onClick={() => setQuery('')}
                    >
                      <X size={12} />
                    </button>
                  )}
                </label>

                <div className="st-tier-pills" role="group" aria-label="按等阶筛选">
                  <button
                    type="button"
                    aria-pressed={tierFilter === 'all'}
                    onClick={() => setTierFilter('all')}
                  >
                    全部
                  </button>
                  {[1, 2, 3, 4, 5, 6].map(tier => (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={tierFilter === tier}
                      onClick={() => setTierFilter(tier)}
                    >
                      {tier}阶
                    </button>
                  ))}
                </div>
              </div>

              <div className="st-catalog-scroll">
                {catalogTab === 'operator' ? (
                  filteredOperators.length > 0 ? (
                    <div className="st-catalog-grid">
                      {filteredOperators.map(item => {
                        const selectedMode = activeModeByOpKey.get(item.id)
                          ?? activeModeByOpKey.get(normalizeOperatorName(item.name))
                          ?? null;
                        const normItemName = normalizeOperatorName(item.name);
                        const banned = squadBannedSet.has(item.charId)
                          || Boolean(normItemName && squadBannedSet.has(normItemName))
                          || isOperatorBlockedByBans(item.charId, bannedCovSet, bannedOpSet, item.bonds);
                        const cov = resolveOperatorCovenantCoverage(
                          item,
                          activeCovenants,
                          bannedCovSet,
                          bannedOpSet,
                          covenantExcludedSet,
                          banned,
                        );
                        return (
                          <CatalogOperatorCard
                            key={item.id}
                            item={item}
                            selectedMode={selectedMode}
                            covenantMatch={cov.active ? cov.covenant : null}
                            covenantExcluded={cov.excluded}
                            banned={banned}
                            onSelect={handleToggleOperator}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <div className="st-grid-empty">未找到匹配的干员</div>
                  )
                ) : filteredEquips.length > 0 ? (
                  <div className="st-catalog-grid">
                    {filteredEquips.map(item => {
                      const selectedMode = activeModeByEquipKey.get(item.id)
                        ?? activeModeByEquipKey.get(item.name)
                        ?? null;
                      return (
                        <CatalogEquipCard
                          key={item.id}
                          item={item}
                          selectedMode={selectedMode}
                          onSelect={handleToggleEquip}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <div className="st-grid-empty">未找到匹配的装备</div>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Calibration Subview */
          <div className="st-cal-body">
            {(() => {
              if ((!liveBridgeState?.clientSource || liveBridgeState.clientSource === 'none')
                && !liveBridgeState?.safeGpu && liveBridgeState?.blockingReason !== 'watcher-failed'
                && liveBridgeState?.blockingReason !== 'minimized') {
                return (
                  <div className="st-cal-feedback" data-tone="warn" data-testid="overlay-diag-banner" role="status">
                    等待游戏窗口 · 打开游戏后自动识别，建议使用无边框窗口或窗口模式。
                  </div>
                );
              }
              const srcLabel = liveBridgeState?.clientSource === 'pc'
                ? 'PC 官服/B服'
                : liveBridgeState?.clientSource === 'mumu'
                  ? 'MuMu 模拟器'
                  : liveBridgeState?.clientSource === 'ldplayer'
                    ? '雷电模拟器'
                    : liveBridgeState?.clientSource === 'emulator'
                      ? '模拟器'
                      : '未检测到游戏窗口';
              const resText = liveBridgeState?.physicalWidth && liveBridgeState?.physicalHeight
                ? `${liveBridgeState.physicalWidth}×${liveBridgeState.physicalHeight} @${liveBridgeState.dpiScalePct || 100}%`
                : (liveBridgeState?.viewportWidth && liveBridgeState?.viewportHeight
                  ? `${liveBridgeState.viewportWidth}×${liveBridgeState.viewportHeight}`
                  : '待检测');
              const diagText = liveBridgeState?.safeGpu
                ? '安全图形模式已停用透明覆层，可点上方「恢复标准模式并重启」尝试恢复'
                : liveBridgeState?.blockingReason === 'watcher-failed'
                  ? '窗口探测服务已停止（可能被杀软拦截），点击下方「重试探测」重新拉起'
                  : liveBridgeState?.blockingReason === 'minimized'
                    ? '游戏窗口已最小化，恢复窗口后自动叠加'
                    : liveBridgeState?.blockingReason === 'no-game-window'
                      ? '请先启动明日方舟（设置画面为「无边框窗口化」或「窗口化」，独占全屏无法叠加）'
                      : liveBridgeState?.blockingReason === 'occluded'
                        ? '游戏画面正被其他窗口遮挡，切回游戏即刻显示'
                        : liveBridgeState?.shopVisualDegraded
                          ? '暂未识别到商店，已按对局数据提示目标（收起商店时仍可能显示）'
                          : '已识别窗口 · 位置按客户端和窗口分辨率分别保存。';
              const diagTone = liveBridgeState?.safeGpu
                || liveBridgeState?.blockingReason === 'watcher-failed'
                || liveBridgeState?.blockingReason === 'no-game-window'
                || liveBridgeState?.blockingReason === 'occluded'
                || liveBridgeState?.blockingReason === 'minimized'
                ? 'warn'
                : 'ok';
              return (
                <div className="st-cal-feedback" data-tone={diagTone} data-testid="overlay-diag-banner" role="status">
                  <strong>{srcLabel}</strong> · {resText} — {diagText}
                </div>
              );
            })()}
            <section className="st-cal-card st-cal-wizard" data-testid="modal-cal-wizard">
              <header className="st-cal-card-head">
                <h3>框位校准向导</h3>
                <span className="st-cal-scale-val">基准 {Math.round(effectivePrefs.uiScale)}%</span>
              </header>
              <div className="st-cal-steps" aria-label="校准三步流程">
                <span className={`st-cal-step-chip${!liveBridgeState?.pickTarget && !(liveBridgeState?.shopPositionLocked && liveBridgeState?.companionPositionLocked) ? ' is-current' : ' is-done'}`}>
                  ① 试框核对（青=左头像 · 金=商店槽）
                </span>
                <span className={`st-cal-step-chip${liveBridgeState?.pickTarget ? ' is-current' : (liveBridgeState?.shopPositionLocked || liveBridgeState?.companionPositionLocked) ? ' is-done' : ''}`}>
                  ② 偏了用两点校准
                </span>
                <span className={`st-cal-step-chip${liveBridgeState?.shopPositionLocked && liveBridgeState?.companionPositionLocked ? ' is-done' : ''}`}>
                  ③ 套准锁定位置
                </span>
              </div>

              <div className="st-cal-actions">
                {(() => {
                  const watcherFailed = liveBridgeState?.blockingReason === 'watcher-failed';
                  const cancelPending = Boolean(isInspecting && liveBridgeState?.calibrationPending && !watcherFailed);
                  return (
                    <>
                      <button
                        type="button"
                        className="st-cal-primary-btn"
                        disabled={safeGpu || Boolean(liveBridgeState?.safeGpu)}
                        onClick={() => void handleTriggerCalibration(cancelPending)}
                      >
                        <Crosshair size={14} />
                        <span>{watcherFailed ? '重试探测' : isInspecting ? liveBridgeState?.calibrationPending ? '取消等待试框' : '续时 8 秒' : '在游戏窗口显示校准框 (8秒)'}</span>
                      </button>
                      {isInspecting && !liveBridgeState?.calibrationPending && !watcherFailed && (
                        <button
                          type="button"
                          className="st-cal-preset-btn"
                          onClick={() => void handleTriggerCalibration(true)}
                        >
                          关闭试框
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>
              {(isInspecting || liveBridgeState?.blockingReason === 'watcher-failed') && (() => {
                const reason = liveBridgeState?.blockingReason;
                const noGame = reason === 'no-game-window' || !liveBridgeState?.clientSource || liveBridgeState.clientSource === 'none';
                const isPending = Boolean(liveBridgeState?.calibrationPending || !liveBridgeState?.visible);
                const blockedText = reason === 'watcher-failed'
                  ? '窗口探测服务已停止（可能被安全软件拦截）：点上方「重试探测」重新拉起，若仍失败请重启软件。'
                  : reason === 'minimized'
                    ? '游戏窗口已最小化：还原游戏窗口后即刻显示试框并开始 8 秒计时。'
                    : noGame
                      ? '未检测到游戏窗口：请先启动明日方舟或模拟器（无边框窗口化 / 窗口化），切入画面后会自动显示试框。'
                      : isPending
                        ? (liveBridgeState?.occluded
                          ? '游戏画面被其他窗口遮挡：切回游戏画面后立即显示试框并开始 8 秒计时。'
                          : '正在准备试框图层，显示在游戏画面后才开始 8 秒计时（不影响点击游戏）。')
                        : liveBridgeState?.prtsOccluded
                          ? '试框已在画面上显示（8 秒自动关闭 · 不影响点击游戏）：青框对左侧头像，金框对底部商店槽；移开或最小化主窗即可查看全图，微调会自动续时。'
                          : '试框已显示（8 秒自动关闭 · 不影响点击游戏）：青框对准左侧头像，金框对准底部商店卡槽；若偏移可点下方「两点校准」或展开高级微调，套准后点「锁定位置」。';
                const tone = (reason === 'watcher-failed' || reason === 'minimized' || noGame || (isPending && liveBridgeState?.occluded)) ? 'warn' : 'ok';
                return (
                  <div className="st-cal-feedback" data-tone={tone} data-testid="modal-cal-preview-status" role="status">
                    {blockedText}
                  </div>
                );
              })()}
              {calFeedback && (
                <div className="st-cal-feedback" data-tone={calFeedback.tone} data-testid="modal-cal-action-feedback" role="status">
                  {calFeedback.text}
                </div>
              )}
              {!isInspecting && !calFeedback && liveBridgeState?.blockingReason !== 'watcher-failed' && !safeGpu && !liveBridgeState?.safeGpu && (
                <div className="st-cal-feedback" data-tone="info" role="status">
                  {liveBridgeState?.pickTarget
                    ? `正在进行${liveBridgeState.pickTarget === 'left' ? '左框' : '商店框'}两点校准：请切回游戏画面依次点选两端中心（右键可取消）。`
                    : liveBridgeState?.shopPositionLocked && liveBridgeState?.companionPositionLocked
                      ? '商店框与左框均已锁定基准，随时可点上方按钮试框复查或解锁。'
                      : '点上方按钮在游戏内核对试框（不挡点击）；若偏移，直接点下方「两点校准」，套准后锁定即可。'}
                </div>
              )}

              <div className="st-cal-quick-list">
                <div className="st-cal-preset-row frame-actions st-cal-quick-row" data-testid="modal-cal-quick-shop">
                  <span className="st-cal-target-tag is-shop">商店框 · 金框</span>
                  <FrameStatus state={liveBridgeState} target="shop" />
                  <ShopPositionLock state={liveBridgeState} target="shop" locked={liveBridgeState?.shopPositionLocked} onFeedback={showCalActionFeedback} />
                  <FrameTools state={liveBridgeState} target="shop" primaryPick onFeedback={showCalActionFeedback} />
                </div>
                {(frameEdit.error('shop') || frameEdit.notice('shop')) && (
                  <div role="status" className="st-cal-feedback" data-tone={frameEdit.error('shop') ? 'warn' : 'ok'}>
                    {frameEdit.error('shop') || frameEdit.notice('shop')}
                  </div>
                )}

                <div className="st-cal-preset-row frame-actions st-cal-quick-row" data-testid="modal-cal-quick-left">
                  <span className="st-cal-target-tag is-left">左框 · 青框</span>
                  <FrameStatus state={liveBridgeState} target="left" />
                  <ShopPositionLock state={liveBridgeState} target="left" locked={liveBridgeState?.companionPositionLocked} onFeedback={showCalActionFeedback} />
                  <FrameTools state={liveBridgeState} target="left" primaryPick onFeedback={showCalActionFeedback} />
                </div>
                {(frameEdit.error('left') || frameEdit.notice('left')) && (
                  <div role="status" className="st-cal-feedback" data-tone={frameEdit.error('left') ? 'warn' : 'ok'}>
                    {frameEdit.error('left') || frameEdit.notice('left')}
                  </div>
                )}
              </div>
            </section>

            <details className="st-cal-fold" data-testid="modal-cal-advanced-fold">
              <summary className="st-cal-fold-summary">
                <span>高级微调参数（界面缩放 · 商店/左框 X/Y/缩放 · 预设与防闪）</span>
                <span className="st-cal-fold-meta">
                  <em>{hasDesktopAdjustment(effectivePrefs) ? `已微调 · ${Math.round(effectivePrefs.uiScale)}%` : `标准默认 · ${Math.round(effectivePrefs.uiScale)}%`}</em>
                  <ChevronDown size={14} className="st-cal-fold-chevron" aria-hidden="true" />
                </span>
              </summary>
              <div className="st-cal-fold-body">
                <div><OverlayDiagnosticButton className="st-cal-preset-btn" /></div>
                <section className="st-cal-card">
                  <header className="st-cal-card-head">
                    <h3>全局游戏内界面缩放</h3>
                    <span className="st-cal-scale-val">{Math.round(effectivePrefs.uiScale)}%</span>
                  </header>
                  <p className="st-cal-desc">
                    100% 自动匹配，调低则两框共用手动缩放。锁定基准后仍可单独微调偏移与缩放。
                  </p>
                  <div className="st-slider-row">
                    <span className="st-slider-label">游戏内界面缩放</span>
                    <span className="st-slider-bound">90%</span>
                    <input
                      type="range"
                      min={90}
                      max={100}
                      step={1}
                      value={clampUiScalePercent(effectivePrefs.uiScale)}
                      aria-label="游戏内界面缩放"
                      disabled={safeGpu || Boolean(liveBridgeState?.safeGpu || liveBridgeState?.pickTarget)}
                      onChange={e => applyPrefPatch({ uiScale: Number(e.target.value) })}
                    />
                    <span className="st-slider-bound">100%</span>
                  </div>
                </section>

                <section className="st-cal-card" data-testid="shop-calibration-card">
                  <header className="st-cal-card-head">
                    <h3>商店描框独立微调</h3>
                    <button type="button" className="st-cal-reset-btn" title="仅重置本组微调并解除位置锁"
                      disabled={frameEdit.disabled || (!liveBridgeState?.shopPositionLocked
                        && clampShopOffset(effectivePrefs.shopOffsetX) === 0
                        && clampShopOffset(effectivePrefs.shopOffsetY) === 0
                        && clampShopScalePercent(effectivePrefs.shopScale) === 100)}
                      onClick={() => frameEdit.reset('shop')}>
                      <RotateCcw size={12} />重置商店
                    </button>
                  </header>
                  <fieldset disabled={frameEdit.disabled} className="frame-fields" aria-label="商店卡槽微调">
                    <div className="st-slider-row">
                      <span className="st-slider-label">商店左右 X</span>
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="商店框左移2"
                        onClick={() => applyPrefPatch({
                          shopOffsetX: clampShopOffset(effectivePrefs.shopOffsetX - 2),
                        })}
                      >
                        -2
                      </button>
                      <input
                        type="range"
                        min={-120}
                        max={120}
                        step={1}
                        value={clampShopOffset(effectivePrefs.shopOffsetX)}
                        aria-label="商店框左右偏移"
                        onChange={e => applyPrefPatch({ shopOffsetX: clampShopOffset(Number(e.target.value)) })}
                      />
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="商店框右移2"
                        onClick={() => applyPrefPatch({
                          shopOffsetX: clampShopOffset(effectivePrefs.shopOffsetX + 2),
                        })}
                      >
                        +2
                      </button>
                      <span className="st-cal-num-val" data-testid="shop-offset-x-val">
                        {clampShopOffset(effectivePrefs.shopOffsetX) > 0
                          ? `+${clampShopOffset(effectivePrefs.shopOffsetX)}`
                          : `${clampShopOffset(effectivePrefs.shopOffsetX)}`}
                      </span>
                    </div>

                    <div className="st-slider-row">
                      <span className="st-slider-label">商店上下 Y</span>
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="商店框上移2"
                        onClick={() => applyPrefPatch({
                          shopOffsetY: clampShopOffset(effectivePrefs.shopOffsetY - 2),
                        })}
                      >
                        -2
                      </button>
                      <input
                        type="range"
                        min={-120}
                        max={120}
                        step={1}
                        value={clampShopOffset(effectivePrefs.shopOffsetY)}
                        aria-label="商店框上下偏移"
                        onChange={e => applyPrefPatch({ shopOffsetY: clampShopOffset(Number(e.target.value)) })}
                      />
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="商店框下移2"
                        onClick={() => applyPrefPatch({
                          shopOffsetY: clampShopOffset(effectivePrefs.shopOffsetY + 2),
                        })}
                      >
                        +2
                      </button>
                      <span className="st-cal-num-val" data-testid="shop-offset-y-val">
                        {clampShopOffset(effectivePrefs.shopOffsetY) > 0
                          ? `+${clampShopOffset(effectivePrefs.shopOffsetY)}`
                          : `${clampShopOffset(effectivePrefs.shopOffsetY)}`}
                      </span>
                    </div>

                    <div className="st-slider-row">
                      <span className="st-slider-label">商店独立缩放</span>
                      <span className="st-slider-bound">85%</span>
                      <input
                        type="range"
                        min={85}
                        max={115}
                        step={1}
                        value={clampShopScalePercent(effectivePrefs.shopScale)}
                        aria-label="商店独立缩放"
                        onChange={e => applyPrefPatch({ shopScale: clampShopScalePercent(Number(e.target.value)) })}
                      />
                      <span className="st-slider-bound">115%</span>
                      <span className="st-cal-num-val" data-testid="shop-scale-val">
                        {clampShopScalePercent(effectivePrefs.shopScale)}%
                      </span>
                    </div>
                  </fieldset>
                </section>

                <section className="st-cal-card" data-testid="companion-calibration-card">
                  <header className="st-cal-card-head">
                    <h3>左侧队友伴生框微调</h3>
                    <button type="button" className="st-cal-reset-btn" title="仅重置本组微调并解除位置锁"
                      disabled={frameEdit.disabled || (!liveBridgeState?.companionPositionLocked
                        && clampCompanionOffset(effectivePrefs.companionOffsetX) === 0
                        && clampCompanionOffset(effectivePrefs.companionOffsetY) === 0
                        && clampCompanionScalePercent(effectivePrefs.companionScale) === 100)}
                      onClick={() => frameEdit.reset('left')}>
                      <RotateCcw size={12} />重置左框
                    </button>
                  </header>
                  <fieldset disabled={frameEdit.disabled} className="frame-fields" aria-label="左侧头像微调">
                    <div className="st-cal-preset-row" role="group" aria-label="常见窗口左框一键纠偏">
                      <span className="st-cal-preset-label">快捷纠偏</span>
                      {COMPANION_CALIBRATION_PRESETS.map((preset) => {
                        const isActive = clampCompanionOffset(effectivePrefs.companionOffsetX) === preset.calibration.offsetX
                          && clampCompanionOffset(effectivePrefs.companionOffsetY) === preset.calibration.offsetY
                          && clampCompanionScalePercent(effectivePrefs.companionScale) === preset.calibration.scale;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            className={`st-cal-preset-btn${isActive ? ' is-active' : ''}`}
                            aria-pressed={isActive}
                            title={preset.description}
                            data-testid={`companion-cal-preset-${preset.id}`}
                            onClick={() => applyPrefPatch({
                              companionOffsetX: preset.calibration.offsetX,
                              companionOffsetY: preset.calibration.offsetY,
                              companionScale: preset.calibration.scale,
                            })}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="st-slider-row">
                      <span className="st-slider-label">左右偏移 X</span>
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="左框左移2"
                        onClick={() => applyPrefPatch({
                          companionOffsetX: clampCompanionOffset(effectivePrefs.companionOffsetX - 2),
                        })}
                      >
                        -2
                      </button>
                      <input
                        type="range"
                        min={-120}
                        max={120}
                        step={1}
                        value={clampCompanionOffset(effectivePrefs.companionOffsetX)}
                        aria-label="左框左右偏移"
                        onChange={e => applyPrefPatch({ companionOffsetX: clampCompanionOffset(Number(e.target.value)) })}
                      />
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="左框右移2"
                        onClick={() => applyPrefPatch({
                          companionOffsetX: clampCompanionOffset(effectivePrefs.companionOffsetX + 2),
                        })}
                      >
                        +2
                      </button>
                      <span className="st-cal-num-val" data-testid="companion-offset-x-val">
                        {clampCompanionOffset(effectivePrefs.companionOffsetX) > 0
                          ? `+${clampCompanionOffset(effectivePrefs.companionOffsetX)}`
                          : `${clampCompanionOffset(effectivePrefs.companionOffsetX)}`}
                      </span>
                    </div>

                    <div className="st-slider-row">
                      <span className="st-slider-label">上下偏移 Y</span>
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="左框上移2"
                        onClick={() => applyPrefPatch({
                          companionOffsetY: clampCompanionOffset(effectivePrefs.companionOffsetY - 2),
                        })}
                      >
                        -2
                      </button>
                      <input
                        type="range"
                        min={-120}
                        max={120}
                        step={1}
                        value={clampCompanionOffset(effectivePrefs.companionOffsetY)}
                        aria-label="左框上下偏移"
                        onChange={e => applyPrefPatch({ companionOffsetY: clampCompanionOffset(Number(e.target.value)) })}
                      />
                      <button
                        type="button"
                        className="st-cal-step-btn"
                        aria-label="左框下移2"
                        onClick={() => applyPrefPatch({
                          companionOffsetY: clampCompanionOffset(effectivePrefs.companionOffsetY + 2),
                        })}
                      >
                        +2
                      </button>
                      <span className="st-cal-num-val" data-testid="companion-offset-y-val">
                        {clampCompanionOffset(effectivePrefs.companionOffsetY) > 0
                          ? `+${clampCompanionOffset(effectivePrefs.companionOffsetY)}`
                          : `${clampCompanionOffset(effectivePrefs.companionOffsetY)}`}
                      </span>
                    </div>

                    <div className="st-slider-row">
                      <span className="st-slider-label">左框独立缩放</span>
                      <span className="st-slider-bound">85%</span>
                      <input
                        type="range"
                        min={85}
                        max={115}
                        step={1}
                        value={clampCompanionScalePercent(effectivePrefs.companionScale)}
                        aria-label="左框独立缩放"
                        onChange={e => applyPrefPatch({ companionScale: clampCompanionScalePercent(Number(e.target.value)) })}
                      />
                      <span className="st-slider-bound">115%</span>
                      <span className="st-cal-num-val" data-testid="companion-scale-val">
                        {clampCompanionScalePercent(effectivePrefs.companionScale)}%
                      </span>
                    </div>
                  </fieldset>
                  <label className="st-check-item st-cal-antiflicker" data-testid="companion-lock-visible-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(effectivePrefs.companionLockVisible)}
                      onChange={e => applyPrefPatch({ companionLockVisible: e.target.checked })}
                    />
                    <span>左框防闪（忽略短暂暗场，不锁定位置）</span>
                  </label>
                </section>
              </div>
            </details>

            <details className="st-cal-fold" data-testid="modal-cal-rules-fold">
              <summary className="st-cal-fold-summary">
                <span>高级描框规则与槽位排列</span>
                <span className="st-cal-fold-meta">
                  <em>
                    {effectivePrefs.autoTriple ? '差1追金' : '关闭追金'} · {SLOT_ORDER_OPTIONS.find(opt => opt.value === effectivePrefs.slotOrderMode)?.label ?? '自动'}
                  </em>
                  <ChevronDown size={14} className="st-cal-fold-chevron" aria-hidden="true" />
                </span>
              </summary>
              <div className="st-cal-fold-body">
                <section className="st-cal-card">
                  <header className="st-cal-card-head">
                    <h3>描框规则与槽位排列</h3>
                  </header>

                  <div className="st-check-list">
                    <label className="st-check-item" data-testid="shop-protocol-priority-toggle">
                      <input
                        type="checkbox"
                        checked={Boolean(effectivePrefs.shopProtocolPriority)}
                        onChange={e => applyPrefPatch({ shopProtocolPriority: e.target.checked })}
                      />
                      <span>商店识别失败时按对局数据描框（适用于 HDR 或色彩滤镜，收起商店后也可能显示）</span>
                    </label>

                    <label className="st-check-item" data-testid="keep-visible-unfocused-toggle">
                      <input
                        type="checkbox"
                        checked={Boolean(effectivePrefs.keepVisibleWhenUnfocused)}
                        onChange={e => applyPrefPatch({ keepVisibleWhenUnfocused: e.target.checked })}
                      />
                      <span>双屏点击副屏保持显示（游戏未被其他窗口遮挡时，切去副屏聊天/查攻略不隐藏覆层）</span>
                    </label>

                    {!isFullMode && (
                      <label className="st-check-item" data-testid="lite-auto-triple-any-toggle">
                        <input
                          type="checkbox"
                          checked={Boolean(effectivePrefs.liteAutoTripleAnyPair)}
                          onChange={e => applyPrefPatch({ liteAutoTripleAnyPair: e.target.checked })}
                        />
                        <span>无预选目标时自动高亮场上已有 2 张的干员（差1精锐）</span>
                      </label>
                    )}

                    <label className="st-check-item">
                      <input
                        type="checkbox"
                        checked={effectivePrefs.autoTriple}
                        onChange={e => applyPrefPatch({ autoTriple: e.target.checked })}
                      />
                      <span>目标干员场上已有 2 张普通卡时自动升格金框「差1精锐」</span>
                    </label>

                    <label className="st-check-item">
                      <input
                        type="checkbox"
                        checked={effectivePrefs.stopOnGold}
                        onChange={e => applyPrefPatch({ stopOnGold: e.target.checked })}
                      />
                      <span>已精锐干员自动停标</span>
                    </label>

                    <label className="st-check-item">
                      <input
                        type="checkbox"
                        checked={effectivePrefs.showSubtag}
                        onChange={e => applyPrefPatch({ showSubtag: e.target.checked })}
                      />
                      <span>显示右下角持有数与牌池余量</span>
                    </label>

                    <label className="st-check-item">
                      <input
                        type="checkbox"
                        checked={effectivePrefs.showSubtagProb}
                        disabled={!effectivePrefs.showSubtag}
                        onChange={e => applyPrefPatch({ showSubtagProb: e.target.checked })}
                      />
                      <span>副标显示单刷概率</span>
                    </label>
                  </div>

                  <div className="st-slot-order-row">
                    <span className="st-slot-order-label">卡槽排列</span>
                    <div className="st-seg-group" role="group" aria-label="卡槽排列方式">
                      {SLOT_ORDER_OPTIONS.map(opt => (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={effectivePrefs.slotOrderMode === opt.value}
                          onClick={() => applyPrefPatch({ slotOrderMode: opt.value })}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </div>
            </details>
          </div>
        )}
      </section>
    </div>
  );
};

export default ShopTargetModal;
