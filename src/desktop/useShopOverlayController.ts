// 青逝痕 Tenkinoko 制作
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import type { MetaCompGuide } from '../data/strongholdData';
import type { WorkshopLineup } from '../shared/lineupSchema';
import type { BattleReport } from './battleReportData';
import { buildDeckMatchKey, readPersistedWishlist, seedWishlistFromShopTargets } from './deckWishlistStorage';
import type { GuideFeaturedLoadoutItem } from './compGuideTacticalBrief';
import {
  buildGameOverlayPayload,
  deriveCompShopTargets,
  getGameOverlayBridge,
  frameAdjustments,
  mergeShopTargets,
  normalizeShopOverlayPrefs,
  readActiveCovenantExcludedIds,
  readLocalShopOverlayPrefs,
  readShopTargetUserState,
  resetCompTargetOverrides,
  subscribeShopTargets,
  writeLocalShopOverlayPrefs,
  subscribeGameOverlayState,
  type GameOverlayBridgeState,
  type GameOverlayRenderPayload,
  type ResolvedShopTargetEntry,
  type ShopOverlayPrefs,
  type ShopTargetUserState,
} from './shopTargetStore';

export interface ShopOverlayBarState {
  enabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  onOpenModal: (view?: 'pick' | 'calibrate') => void;
  targets: readonly ResolvedShopTargetEntry[];
  covenants: readonly string[];
  shortcut?: string;
  safeGpu: boolean;
  syncRound?: number | null;
  compTargetIds?: readonly string[];
}

export interface UseShopOverlayControllerOptions {
  liveReport?: BattleReport | null;
  sessionKey?: string;
  isLive: boolean;
  hasExplicitComp: boolean;
  comp?: MetaCompGuide | null;
  round?: number;
  liveRound?: number | null;
  workshopLineup?: WorkshopLineup | null;
  featuredLoadouts?: readonly GuideFeaturedLoadoutItem[];
  bannedCovenants?: readonly string[];
  bannedOperators?: readonly string[];
  productMode?: 'full' | 'telemetry';
}

export interface ShopOverlayController {
  available: boolean;
  hasBridge: boolean;
  bridgeState: GameOverlayBridgeState | null;
  prefs: ShopOverlayPrefs;
  safeGpu: boolean;
  compTargetIds: readonly string[];
  resolvedTargets: readonly ResolvedShopTargetEntry[];
  covenants: readonly string[];
  payload: GameOverlayRenderPayload;
  modalOpen: boolean;
  modalInitialView: 'pick' | 'calibrate';
  openModal: (view?: 'pick' | 'calibrate') => void;
  closeModal: () => void;
  updatePrefs: (patch: Partial<ShopOverlayPrefs>) => Promise<GameOverlayBridgeState | null>;
  triggerCalibration: (durationMs?: number) => Promise<GameOverlayBridgeState | null>;
  barState: ShopOverlayBarState;
}

export function filterActiveCovenantsByBans(
  covenants: readonly string[],
  bannedCovenants?: readonly string[],
): string[] {
  if (!covenants.length) return [];
  const bannedSet = new Set((bannedCovenants ?? []).filter(Boolean));
  return covenants.filter(c => Boolean(c) && !bannedSet.has(c));
}

export function resolveCompTransitionResetId(
  prev: { showCompSync: boolean; compId: string },
  next: { showCompSync: boolean; compId: string },
): string | null {
  if (!next.showCompSync || !next.compId) return null;
  if (!prev.showCompSync) return next.compId;
  if (prev.compId && prev.compId !== next.compId) return next.compId;
  return null;
}

function isSameOverlayBridgeUiState(
  prev: GameOverlayBridgeState | null,
  next: GameOverlayBridgeState | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.available === next.available
    && prev.reason === next.reason
    && prev.blockingReason === next.blockingReason
    && prev.safeGpu === next.safeGpu
    && prev.enabled === next.enabled
    && prev.shortcut === next.shortcut
    && prev.shortcutAvailable === next.shortcutAvailable
    && prev.uiScale === next.uiScale
    && prev.autoTriple === next.autoTriple
    && prev.stopOnGold === next.stopOnGold
    && prev.showSubtag === next.showSubtag
    && prev.showSubtagProb === next.showSubtagProb
    && prev.suggestUpgrade === next.suggestUpgrade
    && prev.slotOrderMode === next.slotOrderMode
    && prev.shopPositionLocked === next.shopPositionLocked
    && prev.companionPositionLocked === next.companionPositionLocked
    && prev.canUndoLeft === next.canUndoLeft && prev.canUndoShop === next.canUndoShop
    && prev.pickId === next.pickId && prev.pickTarget === next.pickTarget
    && JSON.stringify(prev.activeCalibration) === JSON.stringify(next.activeCalibration)
    && prev.shopProtocolPriority === next.shopProtocolPriority
    && prev.keepVisibleWhenUnfocused === next.keepVisibleWhenUnfocused
    && prev.calibrationPreview === next.calibrationPreview
    && prev.calibrationPending === next.calibrationPending
    && prev.visible === next.visible
    && prev.clientSource === next.clientSource
    && prev.physicalWidth === next.physicalWidth
    && prev.physicalHeight === next.physicalHeight
    && prev.dpiScalePct === next.dpiScalePct
    && prev.shopVisualDegraded === next.shopVisualDegraded
    && prev.autoInsets?.locked === next.autoInsets?.locked
    && prev.autoInsets?.left === next.autoInsets?.left
    && prev.autoInsets?.right === next.autoInsets?.right
    && prev.autoInsets?.uiScale === next.autoInsets?.uiScale
    && prev.shopInsets?.uiScale === next.shopInsets?.uiScale
    && prev.shopInsets?.right === next.shopInsets?.right
  );
}

export function useShopOverlayController(options: UseShopOverlayControllerOptions): ShopOverlayController {
  const {
    liveReport = null,
    sessionKey,
    isLive,
    hasExplicitComp,
    comp = null,
    round,
    liveRound,
    workshopLineup = null,
    featuredLoadouts,
    bannedCovenants,
    bannedOperators,
    productMode,
  } = options;

  const bridge = getGameOverlayBridge();
  const effectiveMode = productMode ?? PRODUCT_BRAND.mode;

  const [bridgeState, setBridgeState] = useState<GameOverlayBridgeState | null>(null);
  const [prefs, setPrefs] = useState<ShopOverlayPrefs>(() => readLocalShopOverlayPrefs());
  const [userState, setUserState] = useState<ShopTargetUserState>(() => readShopTargetUserState());
  const [wishTick, setWishTick] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialView, setModalInitialView] = useState<'pick' | 'calibrate'>('pick');

  const clearedLegacyShortcutRef = useRef(false);
  const seededCalibration = useRef(false);

  // Subscribe to Electron gameOverlay IPC state when available
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const applyState = (state: GameOverlayBridgeState | null | undefined) => {
      if (!alive || !state) return;
      const rawShortcut = (state.prefs?.shortcut ?? state.shortcut ?? '').trim();
      if (rawShortcut === 'Alt+S' && !clearedLegacyShortcutRef.current) {
        clearedLegacyShortcutRef.current = true;
        void bridge.updatePrefs({ shortcut: '' }).catch(() => {});
      }
      setBridgeState(prev => (isSameOverlayBridgeUiState(prev, state) ? prev : state));
      const localPrefs = readLocalShopOverlayPrefs();
      if (!seededCalibration.current && typeof state.companionPositionLocked === 'boolean') {
        seededCalibration.current = true;
        void bridge.updatePrefs({ seedCalibration: frameAdjustments(localPrefs) })
          .catch(() => { seededCalibration.current = false; });
      }
      const nextPrefs = normalizeShopOverlayPrefs(state.prefs ?? state, localPrefs);
      setPrefs(prev => (JSON.stringify(prev) === JSON.stringify(nextPrefs) ? prev : nextPrefs));
      if (localPrefs.enabled !== nextPrefs.enabled || localPrefs.shortcut !== nextPrefs.shortcut) {
        writeLocalShopOverlayPrefs({ enabled: nextPrefs.enabled, shortcut: nextPrefs.shortcut });
      }
    };
    const off = subscribeGameOverlayState(bridge, applyState);
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  // Subscribe to same-window custom events & cross-window storage updates
  useEffect(() => {
    return subscribeShopTargets(() => {
      setUserState(readShopTargetUserState());
      const nextLocal = readLocalShopOverlayPrefs();
      if (!bridge) {
        setPrefs(prev => (JSON.stringify(prev) === JSON.stringify(nextLocal) ? prev : nextLocal));
      } else {
        setPrefs(prev => (
          prev.showSubtagProb === nextLocal.showSubtagProb
          && prev.companionOffsetX === nextLocal.companionOffsetX
          && prev.companionOffsetY === nextLocal.companionOffsetY
          && prev.companionScale === nextLocal.companionScale
          && prev.companionLockVisible === nextLocal.companionLockVisible
          && prev.shopOffsetX === nextLocal.shopOffsetX
          && prev.shopOffsetY === nextLocal.shopOffsetY
          && prev.shopScale === nextLocal.shopScale
          && prev.liteAutoTripleAnyPair === nextLocal.liteAutoTripleAnyPair
            ? prev
            : {
                ...prev,
                showSubtagProb: nextLocal.showSubtagProb,
                companionOffsetX: nextLocal.companionOffsetX,
                companionOffsetY: nextLocal.companionOffsetY,
                companionScale: nextLocal.companionScale,
                companionLockVisible: nextLocal.companionLockVisible,
                shopOffsetX: nextLocal.shopOffsetX,
                shopOffsetY: nextLocal.shopOffsetY,
                shopScale: nextLocal.shopScale,
                liteAutoTripleAnyPair: nextLocal.liteAutoTripleAnyPair,
              }
        ));
      }
      setWishTick(t => t + 1);
    });
  }, [bridge]);

  const effectiveBannedCovenants = useMemo(() => {
    const merged = new Set<string>(
      [...(liveReport?.bannedCovenants ?? []), ...(bannedCovenants ?? [])].filter(Boolean),
    );
    return [...merged];
  }, [liveReport?.bannedCovenants, bannedCovenants]);

  const effectiveBannedOperators = useMemo(() => {
    const merged = new Set<string>(
      [...(liveReport?.bannedOperators ?? []), ...(bannedOperators ?? [])].filter(Boolean),
    );
    return [...merged];
  }, [liveReport?.bannedOperators, bannedOperators]);

  const matchKey = useMemo(() => buildDeckMatchKey(liveReport), [liveReport]);
  const selfSeat = liveReport ? (liveReport.self ?? (liveReport.deckPool?.isSingle ? 1 : null)) : null;
  const liveShopLevel = selfSeat !== null ? (liveReport?.lineups?.[selfSeat]?.shopLevel ?? null) : null;
  const syncRound = isLive
    ? (liveRound && liveRound >= 1
      ? liveRound
      : liveReport?.current && liveReport.current >= 1
        ? liveReport.current
        : null)
    : null;
  const effectiveRound = round ?? syncRound ?? liveReport?.current ?? 1;
  const showCompSync = effectiveMode === 'full' && hasExplicitComp && Boolean(comp);
  const activeCompId = showCompSync && comp?.id ? comp.id : undefined;

  // Automatically reset comp-scoped overrides whenever the user enters a comp (including cancel & re-select)
  // or switches directly to another comp, keeping freestyle customEntries untouched.
  const prevCompSyncRef = useRef<{ showCompSync: boolean; compId: string }>({
    showCompSync,
    compId: activeCompId ?? '',
  });
  const pendingCompResetId = resolveCompTransitionResetId(
    prevCompSyncRef.current,
    { showCompSync, compId: activeCompId ?? '' },
  );
  const effectiveUserState = useMemo(() => {
    if (!pendingCompResetId || !userState.compOverrides?.[pendingCompResetId]) {
      return userState;
    }
    const nextOverrides = { ...userState.compOverrides };
    delete nextOverrides[pendingCompResetId];
    return {
      ...userState,
      compOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
    };
  }, [pendingCompResetId, userState]);

  useEffect(() => {
    const next = { showCompSync, compId: activeCompId ?? '' };
    const resetId = resolveCompTransitionResetId(prevCompSyncRef.current, next);
    prevCompSyncRef.current = next;
    if (resetId) {
      const current = readShopTargetUserState();
      if (current.compOverrides?.[resetId]) {
        setUserState(resetCompTargetOverrides(resetId));
      }
    }
  }, [showCompSync, activeCompId]);

  const compTargets = useMemo(
    () =>
      deriveCompShopTargets({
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

  const compTargetIds = useMemo(() => compTargets.map(t => t.id), [compTargets]);

  // Auto-seed per-match DeckPool wishlist once from standby customEntries when match begins (Freestyle/Lite only)
  useEffect(() => {
    if (hasExplicitComp || showCompSync || !matchKey || matchKey === 'none') return;
    if (seedWishlistFromShopTargets(matchKey, effectiveUserState)) {
      setWishTick(t => t + 1);
    }
  }, [hasExplicitComp, showCompSync, matchKey, effectiveUserState]);

  const wishlist = useMemo(
    () => (matchKey && matchKey !== 'none' ? readPersistedWishlist(matchKey, true) : null),
    [matchKey, wishTick],
  );

  const resolvedTargets = useMemo(
    () => mergeShopTargets(compTargets, effectiveUserState, wishlist, liveReport, {
      hasExplicitComp: showCompSync,
      compId: activeCompId,
    }),
    [compTargets, effectiveUserState, wishlist, liveReport, showCompSync, activeCompId],
  );

  const activeCovenants = useMemo(
    () => (activeCompId
      ? (effectiveUserState.compOverrides?.[activeCompId]?.covenants ?? [])
      : effectiveUserState.covenants),
    [activeCompId, effectiveUserState.compOverrides, effectiveUserState.covenants],
  );

  const activeCovenantExcludedIds = useMemo(
    () => readActiveCovenantExcludedIds(effectiveUserState, activeCompId),
    [effectiveUserState, activeCompId],
  );

  const visibleCovenants = useMemo(
    () => filterActiveCovenantsByBans(activeCovenants, effectiveBannedCovenants),
    [activeCovenants, effectiveBannedCovenants],
  );

  const payload = useMemo<GameOverlayRenderPayload>(
    () =>
      buildGameOverlayPayload({
        report: isLive ? liveReport : null,
        sessionKey,
        live: isLive,
        prefs,
        targets: resolvedTargets,
        covenants: activeCovenants,
        covenantExcludedIds: activeCovenantExcludedIds,
        hasExplicitComp: showCompSync,
        comp,
        round: effectiveRound,
        workshopLineup,
        bannedCovenants: effectiveBannedCovenants,
        bannedOperators: effectiveBannedOperators,
        productMode: effectiveMode,
      }),
    [
      liveReport,
      sessionKey,
      isLive,
      prefs,
      resolvedTargets,
      activeCovenants,
      activeCovenantExcludedIds,
      showCompSync,
      comp,
      effectiveRound,
      workshopLineup,
      effectiveBannedCovenants,
      effectiveBannedOperators,
      effectiveMode,
    ],
  );

  // Sync render payload to Electron main process only when structurally changed
  const lastSyncedJsonRef = useRef<string>('');
  useEffect(() => {
    if (!bridge) {
      lastSyncedJsonRef.current = '';
      return;
    }
    const json = JSON.stringify(payload);
    if (json === lastSyncedJsonRef.current) return;
    lastSyncedJsonRef.current = json;
    void bridge.syncPayload(payload).catch(() => {
      if (lastSyncedJsonRef.current === json) lastSyncedJsonRef.current = '';
    });
  }, [bridge, payload]);

  const openModal = useCallback((view: 'pick' | 'calibrate' = 'pick') => {
    setModalInitialView(view);
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  const updatePrefs = useCallback(
    async (patch: Partial<ShopOverlayPrefs>): Promise<GameOverlayBridgeState | null> => {
      const localNext = writeLocalShopOverlayPrefs(patch);
      setPrefs(prev => normalizeShopOverlayPrefs({ ...prev, ...patch }, localNext));
      if (!bridge) return null;
      const hasNativeKey =
        patch.enabled !== undefined
        || patch.uiScale !== undefined
        || patch.autoTriple !== undefined
        || patch.stopOnGold !== undefined
        || patch.showSubtag !== undefined
        || patch.suggestUpgrade !== undefined
        || patch.slotOrderMode !== undefined
        || patch.shopProtocolPriority !== undefined
        || patch.keepVisibleWhenUnfocused !== undefined
        || patch.shortcut !== undefined;
      if (!hasNativeKey) return null;
      try {
        const nextState = await bridge.updatePrefs(patch);
        if (nextState) {
          setBridgeState(prev => (isSameOverlayBridgeUiState(prev, nextState) ? prev : nextState));
          setPrefs(normalizeShopOverlayPrefs(nextState.prefs ?? nextState, readLocalShopOverlayPrefs()));
        }
        return nextState ?? null;
      } catch {
        return null;
      }
    },
    [bridge],
  );

  const triggerCalibration = useCallback(
    async (durationMs = 8000): Promise<GameOverlayBridgeState | null> => {
      if (!bridge) return null;
      try {
        const nextState = await bridge.triggerCalibration(durationMs);
        if (nextState) {
          setBridgeState(prev => (isSameOverlayBridgeUiState(prev, nextState) ? prev : nextState));
        }
        return nextState ?? null;
      } catch {
        return null;
      }
    },
    [bridge],
  );

  const toggleEnabled = useCallback(
    (next: boolean) => {
      void updatePrefs({ enabled: next });
    },
    [updatePrefs],
  );

  const safeGpu = Boolean(bridgeState?.safeGpu);
  const available = Boolean(bridgeState ? bridgeState.available : bridge);

  const barState = useMemo<ShopOverlayBarState>(
    () => ({
      enabled: prefs.enabled,
      onToggleEnabled: toggleEnabled,
      onOpenModal: openModal,
      targets: resolvedTargets,
      covenants: visibleCovenants,
      shortcut: prefs.shortcut ?? '',
      safeGpu,
      syncRound,
      compTargetIds,
    }),
    [prefs.enabled, prefs.shortcut, toggleEnabled, openModal, resolvedTargets, visibleCovenants, safeGpu, syncRound, compTargetIds],
  );

  return {
    available,
    hasBridge: Boolean(bridge),
    bridgeState,
    prefs,
    safeGpu,
    compTargetIds,
    resolvedTargets,
    covenants: visibleCovenants,
    payload,
    modalOpen,
    modalInitialView,
    openModal,
    closeModal,
    updatePrefs,
    triggerCalibration,
    barState,
  };
}
