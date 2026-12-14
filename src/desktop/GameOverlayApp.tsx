// 青逝痕 Tenkinoko 制作
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { formatCovenantChipLabel } from './covenantBonds';
import { formatTelemetryTotal } from './combatTelemetry';
import { useDesktopTheme } from './desktopTheme';
import {
  HUD_BOSS_BELOW_THRESHOLD_TEXT,
  resolveWinStreakTier,
  stripStrategistOverlaySuffix,
  type HudCompanionOverlayPayload,
} from './hudTelemetryViewModel';
import {
  clampUiScalePercent,
  computeCompanionSlotGeometry,
  computeShopSlotRect,
  normalizeCompanionCalibration,
  normalizeOverlayTheme,
  normalizeShopCalibration,
  type CompanionCalibration,
  type OverlayAutoInsets,
  resolveOverlayUiScale,
  type OverlayThemeKey,
  type ShopCalibration,
} from './shopOverlayGeometry';
import {
  getGameOverlayBridge,
  subscribeGameOverlayState,
  type CalibrationState,
  type GameOverlayBridgeState,
  type GameOverlayPayloadPush,
  type GameOverlayRenderPayload,
  type ShopOverlayCardMarker,
} from './shopTargetStore';
import './shopOverlay.css';
import './companionBonds.css';
import { FramePointPicker } from './FramePointPicker';

export interface GameOverlayAppProps {
  initialPayload?: GameOverlayRenderPayload | null;
  initialCompanions?: HudCompanionOverlayPayload | null;
  initialCalibrationPreview?: boolean;
  initialDragging?: boolean;
  initialShopUiVisible?: boolean;
  initialCompanionUiVisible?: boolean;
  initialShopEnabled?: boolean;
  initialViewport?: { width: number; height: number };
  initialTheme?: OverlayThemeKey;
  demoMode?: boolean;
}

type GameOverlayExtendedPush = GameOverlayPayloadPush & {
  companions?: HudCompanionOverlayPayload | null;
  viewport?: {
    sceneGuard?: boolean; scenePaused?: boolean; exitCovered?: boolean;
    shopUiVisible?: boolean;
    companionUiVisible?: boolean;
    autoInsets?: OverlayAutoInsets | null;
    dpiScalePct?: number;
  } | null;
};

type GameOverlayExtendedState = GameOverlayBridgeState & {
  sceneGuard?: boolean; scenePaused?: boolean; exitCovered?: boolean;
  shopUiVisible?: boolean;
  companionUiVisible?: boolean;
};

export function buildDemoOverlayPayload(uiScale = 100): GameOverlayRenderPayload {
  const markers: ShopOverlayCardMarker[] = [
    {
      visualSlot: 1,
      kind: 'equip',
      name: '终极维式重锤',
      tier: 'key',
      badge: '★ 核心',
      subtag: '',
    },
    {
      visualSlot: 2,
      kind: 'operator',
      name: '风絮',
      tier: 'triple',
      badge: '★ 差1精锐',
      subtag: '已有2 · 余6',
    },
    {
      visualSlot: 3,
      kind: 'operator',
      name: '仇白',
      tier: 'track',
      badge: '拿牌',
      subtag: '已有1 · 余10',
    },
    {
      visualSlot: 4,
      kind: 'operator',
      name: '余',
      tier: 'covenant',
      badge: '凑·炎',
      subtag: '余9',
    },
    {
      visualSlot: 5,
      kind: 'operator',
      name: '砾',
      tier: 'hold',
      badge: '勿合',
      subtag: '已有2 · 余8',
    },
  ];
  return {
    matchKey: 'demo:mode_multi_hard:',
    active: true,
    shopMarkers: markers,
    upgradeTargetLevel: null,
    totalSlots: 5,
    uiScale: clampUiScalePercent(uiScale),
  };
}

function readDemoQueryOptions(): {
  isDemo: boolean;
  initialCal: boolean;
  initialScale: number | null;
  initialTheme: string | null;
} {
  if (typeof window === 'undefined' || !window.location?.search) {
    return { isDemo: false, initialCal: false, initialScale: null, initialTheme: null };
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const isDemo = params.get('overlay-demo') === '1';
    const initialCal = params.get('overlay-cal') === '1';
    const rawScale = params.get('overlay-scale');
    const parsedScale = rawScale !== null && rawScale !== '' ? Number(rawScale) : Number.NaN;
    const initialScale = Number.isFinite(parsedScale) ? clampUiScalePercent(parsedScale) : null;
    const rawTheme = params.get('overlay-theme')?.trim().toLowerCase() ?? '';
    const initialTheme = rawTheme
      ? (['endfield', 'protocol', 'ursus', 'closure', 'terminal'].includes(rawTheme) ? rawTheme : normalizeOverlayTheme(rawTheme))
      : null;
    return { isDemo, initialCal, initialScale, initialTheme };
  } catch {
    return { isDemo: false, initialCal: false, initialScale: null, initialTheme: null };
  }
}

export function resolveOverlayEnvelopeUiScale(
  envelope: Partial<Pick<GameOverlayPayloadPush, 'prefs' | 'payload'>> | null | undefined,
): number | null {
  const nextScale = envelope?.prefs?.uiScale ?? envelope?.payload?.uiScale;
  return typeof nextScale === 'number' && Number.isFinite(nextScale)
    ? clampUiScalePercent(nextScale)
    : null;
}

function isDirectRenderPayload(value: unknown): value is GameOverlayRenderPayload {
  return Boolean(
    value
    && typeof value === 'object'
    && Array.isArray((value as GameOverlayRenderPayload).shopMarkers)
    && typeof (value as GameOverlayRenderPayload).active === 'boolean',
  );
}

export const COMPANION_HIDE_GRACE_MS = 420;
export const SHOP_HIDE_GRACE_MS = 220;
const MIN_VALID_VIEWPORT_W = 160;
const MIN_VALID_VIEWPORT_H = 90;

function resolveInitialViewport(explicit?: { width: number; height: number }): { width: number; height: number } {
  if (explicit && explicit.width >= MIN_VALID_VIEWPORT_W && explicit.height >= MIN_VALID_VIEWPORT_H) {
    return { width: explicit.width, height: explicit.height };
  }
  if (typeof window !== 'undefined' && window.innerWidth >= MIN_VALID_VIEWPORT_W && window.innerHeight >= MIN_VALID_VIEWPORT_H) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  return { width: 1920, height: 1080 };
}

function sceneHint(view: { scenePaused?: boolean; exitCovered?: boolean }) {
  return view.scenePaused ? '浮层已临时暂停' : view.exitCovered ? '请移开遮住游戏左上角的浮窗' : '';
}

export const GameOverlayApp: React.FC<GameOverlayAppProps> = ({
  initialPayload,
  initialCompanions,
  initialCalibrationPreview,
  initialDragging = false,
  initialShopUiVisible = true,
  initialCompanionUiVisible = true,
  initialShopEnabled = true,
  initialViewport,
  initialTheme,
  demoMode,
}) => {
  const queryDemo = useMemo(() => readDemoQueryOptions(), []);
  const isDemo = Boolean(demoMode ?? queryDemo.isDemo);
  const isTelemetryLite = PRODUCT_BRAND.mode === 'telemetry';

  const [uiScale, setUiScale] = useState<number>(() =>
    clampUiScalePercent(initialPayload?.uiScale ?? queryDemo.initialScale ?? 100),
  );
  const [payload, setPayload] = useState<GameOverlayRenderPayload | null>(() => {
    if (initialPayload !== undefined) return initialPayload;
    if (isDemo) return buildDemoOverlayPayload(queryDemo.initialScale ?? 100);
    return null;
  });
  const [companions, setCompanions] = useState<HudCompanionOverlayPayload | null>(() => initialCompanions ?? null);
  const [syncedThemeId, setSyncedThemeId] = useState<string | null>(() => initialCompanions?.themeId ?? null);
  const [sceneNotice, setSceneNotice] = useState('');
  const [sceneGuard, setSceneGuard] = useState(false);
  const [shopUiVisible, setShopUiVisible] = useState<boolean>(initialShopUiVisible);
  const [companionUiVisible, setCompanionUiVisible] = useState<boolean>(initialCompanionUiVisible);
  const [shopEnabled, setShopEnabled] = useState<boolean>(initialShopEnabled);
  const [calibrationPreview, setCalibrationPreview] = useState<boolean>(() =>
    initialCalibrationPreview ?? queryDemo.initialCal,
  );
  const [isDragging, setIsDragging] = useState<boolean>(initialDragging);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() =>
    resolveInitialViewport(initialViewport),
  );
  const companionHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shopHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [calibrationState, setCalibrationState] = useState<CalibrationState>({});
  const [pickVisible, setPickVisible] = useState(false);
  const [autoInsets, setAutoInsets] = useState<OverlayAutoInsets | null>(null);
  const [shopInsets, setShopInsets] = useState<OverlayAutoInsets | null>(null);
  const [dpiScalePct, setDpiScalePct] = useState<number>(100);
  const desktopTheme = useDesktopTheme();
  const displayTheme = initialTheme ?? queryDemo.initialTheme ?? syncedThemeId ?? desktopTheme;
  const overlayTheme: OverlayThemeKey = normalizeOverlayTheme(displayTheme);

  // Ensure completely transparent, non-scrolling document root inside Electron overlay window
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const html = document.documentElement;
    const body = document.body;
    html.classList.add('prts-hud-transparent', 'prts-game-overlay');
    const prevHtmlBg = html.style.background;
    const prevBodyBg = body.style.background;
    html.style.background = 'transparent';
    body.style.background = 'transparent';
    return () => {
      html.classList.remove('prts-game-overlay');
      html.style.background = prevHtmlBg;
      body.style.background = prevBodyBg;
    };
  }, []);

  // Track window viewport resize + documentElement ResizeObserver so hidden-to-shown transitions never retain stale geometry
  useEffect(() => {
    if (typeof window === 'undefined' || initialViewport) return;
    let rafId = 0;
    const syncSize = () => {
      rafId = 0;
      const nextW = window.innerWidth;
      const nextH = window.innerHeight;
      if (nextW >= MIN_VALID_VIEWPORT_W && nextH >= MIN_VALID_VIEWPORT_H) {
        setViewport(prev => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
      }
    };
    const scheduleSync = () => {
      if (rafId) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(syncSize);
      } else {
        syncSize();
      }
    };
    syncSize();
    window.addEventListener('resize', scheduleSync);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
      observer = new ResizeObserver(() => {
        scheduleSync();
      });
      observer.observe(document.documentElement);
    }
    return () => {
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('resize', scheduleSync);
      observer?.disconnect();
    };
  }, [initialViewport]);

  // Connect Electron gameOverlay IPC bridge when not in isolated demo mode
  useEffect(() => {
    if (isDemo) return;
    const bridge = getGameOverlayBridge();
    if (!bridge) return;
    let alive = true;

    const clearCompanionHideTimer = () => {
      if (companionHideTimerRef.current !== null) {
        clearTimeout(companionHideTimerRef.current);
        companionHideTimerRef.current = null;
      }
    };

    const clearShopHideTimer = () => {
      if (shopHideTimerRef.current !== null) {
        clearTimeout(shopHideTimerRef.current);
        shopHideTimerRef.current = null;
      }
    };

    const applyCompanionVisibility = (nextVisible: boolean, strict = false) => {
      if (strict) {
        clearCompanionHideTimer();
        setCompanionUiVisible(nextVisible);
        return;
      }
      if (nextVisible) {
        clearCompanionHideTimer();
        setCompanionUiVisible(true);
        return;
      }
      if (companionHideTimerRef.current !== null) return;
      companionHideTimerRef.current = setTimeout(() => {
        companionHideTimerRef.current = null;
        if (alive) setCompanionUiVisible(false);
      }, COMPANION_HIDE_GRACE_MS);
    };

    const applyShopVisibility = (nextVisible: boolean, gridUnavailable: boolean) => {
      // A companion-only window can already be open on the first shop payload.
      // Do not spend the fade grace period drawing a default grid while the
      // detector is still warming up or the viewport has just been resized.
      if (!nextVisible && gridUnavailable) {
        clearShopHideTimer();
        setShopUiVisible(false);
        return;
      }
      if (nextVisible) {
        clearShopHideTimer();
        setShopUiVisible(true);
        return;
      }
      if (shopHideTimerRef.current !== null) return;
      shopHideTimerRef.current = setTimeout(() => {
        shopHideTimerRef.current = null;
        if (alive) setShopUiVisible(false);
      }, SHOP_HIDE_GRACE_MS);
    };

    const syncViewportFromWindowOrFallback = (fallbackW?: number, fallbackH?: number) => {
      if (initialViewport) return;
      if (typeof window !== 'undefined' && window.innerWidth >= MIN_VALID_VIEWPORT_W && window.innerHeight >= MIN_VALID_VIEWPORT_H) {
        const nextW = window.innerWidth;
        const nextH = window.innerHeight;
        setViewport(prev => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
        return;
      }
      if (
        typeof fallbackW === 'number'
        && typeof fallbackH === 'number'
        && fallbackW >= MIN_VALID_VIEWPORT_W
        && fallbackH >= MIN_VALID_VIEWPORT_H
      ) {
        setViewport(prev => (prev.width === fallbackW && prev.height === fallbackH ? prev : { width: fallbackW, height: fallbackH }));
      }
    };

    const syncCalibrationState = ({ activeCalibration, pickTarget, pickId, pickDraft, pickReset, companionPositionLocked, shopPositionLocked, visible }: CalibrationState & { visible?: boolean }) => {
      setCalibrationState({ activeCalibration, pickTarget, pickId, pickDraft, pickReset, companionPositionLocked, shopPositionLocked });
      setPickVisible(visible === true);
    };
    const applyBridgeState = (rawState: GameOverlayBridgeState | null | undefined) => {
      const state = rawState as GameOverlayExtendedState | null | undefined;
      if (!alive || !state) return;
      setSceneGuard(Boolean(state.sceneGuard));
      setSceneNotice(sceneHint(state));
      syncCalibrationState(state);
      if (typeof state.calibrationPreview === 'boolean') {
        setCalibrationPreview(state.calibrationPreview);
      }
      if (typeof state.dragging === 'boolean') {
        setIsDragging(state.dragging);
      }
      if (typeof state.shopUiVisible === 'boolean') {
        applyShopVisibility(state.shopUiVisible, Boolean(state.sceneGuard) || state.shopInsets === null);
      }
      if (typeof state.companionUiVisible === 'boolean') {
        applyCompanionVisibility(state.companionUiVisible, state.sceneGuard);
      }
      if (typeof state.prefs?.enabled === 'boolean') {
        setShopEnabled(state.prefs.enabled);
      } else if (typeof state.enabled === 'boolean') {
        setShopEnabled(state.enabled);
      }
      const nextScale = state.prefs?.uiScale ?? state.uiScale;
      if (typeof nextScale === 'number' && Number.isFinite(nextScale)) {
        setUiScale(clampUiScalePercent(nextScale));
      }
      if ('shopInsets' in state) setShopInsets(state.shopInsets ?? null);
      if ('autoInsets' in state) {
        setAutoInsets(state.autoInsets ?? null);
      }
      if (typeof state.dpiScalePct === 'number' && Number.isFinite(state.dpiScalePct) && state.dpiScalePct > 0) {
        setDpiScalePct(Math.round(state.dpiScalePct));
      }
      syncViewportFromWindowOrFallback(state.viewportWidth, state.viewportHeight);
    };

    const applyPush = (raw: GameOverlayPayloadPush | GameOverlayRenderPayload | null) => {
      if (!alive) return;
      if (!raw) {
        setPayload(null);
        return;
      }
      if (isDirectRenderPayload(raw)) {
        setPayload(raw);
        if (typeof raw.uiScale === 'number') setUiScale(clampUiScalePercent(raw.uiScale));
        syncViewportFromWindowOrFallback();
        return;
      }
      const envelope = raw as GameOverlayExtendedPush;
      syncCalibrationState(envelope);
      if ('payload' in envelope) {
        setPayload(envelope.payload ?? null);
      }
      if ('companions' in envelope) {
        const nextCompanions = envelope.companions ?? null;
        setCompanions(nextCompanions);
        if (nextCompanions?.themeId) {
          setSyncedThemeId(nextCompanions.themeId);
        }
      } else if (
        envelope.payload
        && typeof envelope.payload === 'object'
        && 'companions' in (envelope.payload as unknown as Record<string, unknown>)
      ) {
        const nextCompanions = ((envelope.payload as unknown as Record<string, unknown>).companions as HudCompanionOverlayPayload | null) ?? null;
        setCompanions(nextCompanions);
        if (nextCompanions?.themeId) {
          setSyncedThemeId(nextCompanions.themeId);
        }
      }
      if (typeof envelope.prefs?.enabled === 'boolean') {
        setShopEnabled(envelope.prefs.enabled);
      }
      if (envelope.viewport) {
        setSceneGuard(Boolean(envelope.viewport.sceneGuard));
        setSceneNotice(sceneHint(envelope.viewport));
      }
      if (typeof envelope.viewport?.shopUiVisible === 'boolean') {
        applyShopVisibility(envelope.viewport.shopUiVisible, Boolean(envelope.viewport.sceneGuard) || envelope.shopInsets === null);
      }
      if (typeof envelope.viewport?.companionUiVisible === 'boolean') {
        applyCompanionVisibility(envelope.viewport.companionUiVisible, envelope.viewport.sceneGuard);
      }
      if (typeof envelope.calibrationPreview === 'boolean') {
        setCalibrationPreview(envelope.calibrationPreview);
      }
      if (typeof envelope.dragging === 'boolean') {
        setIsDragging(envelope.dragging);
      }
      const nextScale = resolveOverlayEnvelopeUiScale(envelope);
      if (nextScale !== null) {
        setUiScale(nextScale);
      }
      if ('shopInsets' in envelope) setShopInsets(envelope.shopInsets ?? null);
      if ('autoInsets' in envelope || (envelope.viewport && 'autoInsets' in envelope.viewport)) {
        setAutoInsets(envelope.autoInsets ?? envelope.viewport?.autoInsets ?? null);
      }
      const nextDpi = envelope.dpiScalePct ?? envelope.viewport?.dpiScalePct;
      if (typeof nextDpi === 'number' && Number.isFinite(nextDpi) && nextDpi > 0) {
        setDpiScalePct(Math.round(nextDpi));
      }
      syncViewportFromWindowOrFallback(envelope.viewportWidth, envelope.viewportHeight);
    };

    const unsubscribe = subscribeGameOverlayState(bridge, applyBridgeState, applyPush);

    return () => {
      alive = false;
      clearCompanionHideTimer();
      clearShopHideTimer();
      unsubscribe();
    };
  }, [isDemo, initialViewport]);

  const effectiveUiScale = resolveOverlayUiScale(uiScale, autoInsets);
  const shopUiScale = resolveOverlayUiScale(uiScale, shopInsets);
  // GameOverlay runs in an isolated Electron session partition ('prts-game-overlay'); NEVER read localStorage here!
  // Always trust authoritative calibration & lockVisible forwarded via IPC from mainWindow / HUD 2.0.
  const { activeCalibration, pickTarget, pickId, pickDraft, pickReset } = calibrationState;
  const profile = pickDraft ?? activeCalibration;
  const companionCalibration: CompanionCalibration = normalizeCompanionCalibration(profile ? {
    offsetX: profile.companionOffsetX, offsetY: profile.companionOffsetY, scale: profile.companionScale,
  } : companions?.calibration ?? payload?.companionCalibration);
  const shopCalibration: ShopCalibration = normalizeShopCalibration(profile ? {
    offsetX: profile.shopOffsetX, offsetY: profile.shopOffsetY, scale: profile.shopScale,
  } : payload?.shopCalibration);
  const companionLockVisible = Boolean(companions?.lockVisible ?? payload?.companionLockVisible);
  const overlayScale = Math.min(viewport.width / 1920, viewport.height / 1080) * (effectiveUiScale / 100);
  const goScale = Math.min(viewport.width / 1920, viewport.height / 1080) * (shopUiScale / 90);
  const totalSlots = payload?.totalSlots ?? 5;
  // Trial outlines are independent of bought cards and must not reveal a closed or disabled shop.
  const showShopCards = shopEnabled && shopUiVisible;
  const activeMarkers = showShopCards && payload?.active ? payload.shopMarkers : [];
  const showCompanions = Boolean(
    (companionUiVisible || (!sceneGuard && (calibrationPreview || companionLockVisible)))
    && companions
    && companions.visible
    && companions.view !== 'off'
    && Array.isArray(companions.rows)
    && companions.rows.length > 0,
  );
  const hasCustomCompanionCal = companionCalibration.offsetX !== 0
    || companionCalibration.offsetY !== 0
    || companionCalibration.scale !== 100;
  const hasCustomShopCal = shopCalibration.offsetX !== 0
    || shopCalibration.offsetY !== 0
    || shopCalibration.scale !== 100;

  const calRows = Math.min(4, companions?.rows?.length || companions?.portraitSlots || 4);
  const calTotalSlots = payload && Number.isInteger(totalSlots) && totalSlots >= 4 && totalSlots <= 6 ? totalSlots : 6;
  const calFirstSlot = Math.max(0, 6 - calTotalSlots);
  const calSlots = useMemo(
    () => Array.from({ length: 6 - calFirstSlot }, (_, i) => calFirstSlot + i),
    [calFirstSlot],
  );

  if (pickTarget && pickId !== undefined && calibrationPreview) {
    if (!pickVisible && !pickDraft) return null;
    return <div className="go-root" data-theme={displayTheme}>
      <FramePointPicker key={pickId} pickId={pickId} initialTarget={pickTarget}
        left={{ ...viewport, target: 'left', theme: overlayTheme, count: Math.max(2, calRows),
          uiScale: pickReset ? 100 : effectiveUiScale, insets: pickReset ? null : autoInsets }}
        shop={{ ...viewport, target: 'shop', theme: overlayTheme, count: calTotalSlots, shopCorners: true,
          uiScale: pickReset ? 100 : shopUiScale, insets: pickReset ? null : shopInsets }}
        initialLeft={pickReset && !pickDraft ? undefined : companionCalibration}
        initialShop={pickReset && !pickDraft ? undefined : shopCalibration} />
    </div>;
  }

  return (
    <div
      className="go-root"
      data-theme={displayTheme}
      data-demo={isDemo ? '1' : '0'}
      style={{ '--go-scale': goScale.toFixed(4) } as React.CSSProperties}
    >
      {/* Board & Left 4-Teammate Avatar Frames + Top-Right Streaming Companion Layer (100% click-through) */}
      <div className="go-board-layer" data-layer="board" aria-hidden={!showCompanions || undefined}>
        {showCompanions && companions && (
          <div
            className="go-left-companions"
            data-testid="overlay-left-companions"
            data-bar-style={companions.style}
            data-view={companions.view}
            data-dragging={isDragging ? '1' : '0'}
          >
            {(() => {
              const finiteNonNeg = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);
              const visibleCompanionRows = companions.rows.slice(0, 4);
              const totalCompanionSlots = visibleCompanionRows.length;
              const maxLeakBarTotal = Math.max(
                1,
                ...visibleCompanionRows.map(r => finiteNonNeg(r.roundAssisted ?? r.assisted) + finiteNonNeg(r.roundLeaked ?? r.leaked)),
              );
              return visibleCompanionRows.map((row, slotIdx) => {
              const geom = computeCompanionSlotGeometry(
                slotIdx,
                viewport.width,
                viewport.height,
                effectiveUiScale,
                totalCompanionSlots,
                companionCalibration,
                autoInsets,
              );
              const shopTier = row.ko
                ? 0
                : (row.shopLevel && row.shopLevel > 0
                  ? Math.min(6, Math.max(1, Math.trunc(row.shopLevel)))
                  : 0);
              const avatarBadgeText = row.ko
                ? '淘汰'
                : (shopTier > 0 ? `${shopTier}本` : '备战');
              const winStreak = row.ko ? 0 : Math.max(0, Math.trunc(row.winStreak ?? 0));
              const streakTier = row.ko ? 0 : resolveWinStreakTier(winStreak);

              const safeLeaked = finiteNonNeg(row.leaked);
              const safeAssisted = finiteNonNeg(row.assisted);
              const intentBonds = Array.isArray(row.intentBonds) ? row.intentBonds : [];
              const safeBonds = Array.isArray(row.bonds) ? row.bonds : [];
              // Keep the same active chips in prep, leak and boss views. Never
              // turn an inactive intention's residual stacks into head count.
              const chips = (companions.view === 'bonds'
                ? [...safeBonds, ...intentBonds]
                : row.ko ? [] : safeBonds.length ? safeBonds : intentBonds.slice(0, 1)
              ).slice(0, 3);
              const bondLine = chips.length > 0 && (
                <div className={`go-cbar-bonds${chips.length === 3 ? ' is-dense' : ''}`}>
                  {chips.map(bond => (
                    <span
                      key={bond.name}
                      className={`go-cbar-bond-chip${bond.intent ? ' is-intent' : bond.clash ? ' is-clash' : ''}`}
                      data-clash={bond.clash ? '1' : '0'}
                      data-intent={bond.intent ? '1' : undefined}
                    >
                      {!isTelemetryLite && bond.slug && <img src={`/assets/bonds/${bond.slug}.png`} alt="" />}
                      <span>{bond.intent
                        ? `${bond.shortName}${bond.opCount ?? bond.count}/${bond.threshold ?? 3}`
                        : formatCovenantChipLabel({ ...bond, stacks: bond.stacks ?? 0, opCount: bond.opCount ?? 0 }, 'compact')
                      }{bond.clash ? '撞' : ''}</span>
                    </span>
                  ))}
                </div>
              );
              const currentRoundLeaked = finiteNonNeg(row.roundLeaked ?? row.leaked);
              const currentRoundAssisted = finiteNonNeg(row.roundAssisted ?? row.assisted);
              const leakKnown = row.roundLeakKnown ?? (row.roundLeaked !== undefined || currentRoundLeaked > 0);
              const assistKnown = row.roundAssistKnown ?? (row.roundAssisted !== undefined || currentRoundAssisted > 0);
              const isLeakAlert = companions.view === 'leak' && currentRoundLeaked > 0 && currentRoundLeaked > currentRoundAssisted;
              const prepBadge = companions.view === 'bonds' && !row.ko ? (row.prepReady ?? null) : null;
              const isPrepSolo = Boolean(prepBadge?.isSoloBottleneck);

              let stripContent: React.ReactNode;
              if (companions.view === 'bonds') {
                const deployedCount = finiteNonNeg(row.deployedCount);
                const benchCount = finiteNonNeg(row.benchCount);
                const goldenCount = finiteNonNeg(row.goldenCount);
                const hasBondsRow = chips.length > 0;
                const hasTopLeftMeta = Boolean(
                  row.ko
                  || row.strategist
                  || deployedCount > 0
                  || benchCount > 0
                  || !hasBondsRow,
                );
                const hasTopPills = safeLeaked > 0 || safeAssisted > 0 || Boolean(prepBadge);
                const showTopLine = hasTopLeftMeta || hasTopPills;

                stripContent = (
                  <>
                    {showTopLine && (
                      <div className="go-cbar-top">
                        <span className="go-cbar-meta-group">
                          {row.ko ? (
                            <span className="go-cbar-ko-txt">
                              {row.elimRound ? `R${String(row.elimRound).padStart(2, '0')}退场` : '已退场'}
                            </span>
                          ) : (
                            <>
                              {row.strategist && (
                                <span className="go-cbar-strat" title={row.strategist}>
                                  {stripStrategistOverlaySuffix(row.strategist)}
                                </span>
                              )}
                              {deployedCount > 0 ? (
                                <span className="go-cbar-pop">
                                  {deployedCount}人
                                  {goldenCount > 0 && <em className="go-cbar-gold">★{goldenCount}</em>}
                                </span>
                              ) : benchCount > 0 ? (
                                <span className="go-cbar-pop is-bench">备{benchCount}人</span>
                              ) : !hasBondsRow ? (
                                <span className="go-cbar-idle">选牌中</span>
                              ) : null}
                            </>
                          )}
                        </span>
                        {hasTopPills && (
                          <span className="go-cbar-pills">
                            {prepBadge && (
                              <span
                                className={`go-cbar-pill go-cbar-prep is-${prepBadge.state}`}
                                data-testid={`overlay-prep-badge-${row.seat}`}
                                data-prep-state={prepBadge.state}
                              >
                                {prepBadge.label}
                              </span>
                            )}
                            {safeLeaked > 0 && (
                              <span className="go-cbar-pill is-leak">漏-{safeLeaked}</span>
                            )}
                            {safeAssisted > 0 && (
                              <span className="go-cbar-pill is-assist">兜+{safeAssisted}</span>
                            )}
                          </span>
                        )}
                      </div>
                    )}
                    {bondLine}
                  </>
                );
              } else if (companions.view === 'leak') {
                const assisted = currentRoundAssisted;
                const leaked = currentRoundLeaked;
                const totalActivity = assisted + leaked;
                let assistPct = assisted > 0 ? Math.max(4, (assisted / maxLeakBarTotal) * 100) : 0;
                let leakPct = leaked > 0 ? Math.max(4, (leaked / maxLeakBarTotal) * 100) : 0;
                const sumPct = assistPct + leakPct;
                if (sumPct > 100) {
                  const scale = 100 / sumPct;
                  assistPct *= scale;
                  leakPct *= scale;
                }
                stripContent = (
                  <>
                    <div className="go-cbar-top is-wide">
                      {bondLine || (
                        <span className="go-cbar-meta-group">
                          <span className="go-cbar-strat">{stripStrategistOverlaySuffix(row.strategist) || (row.isSelf ? '我方' : '防线')}</span>
                        </span>
                      )}
                      {row.ko ? (
                        <span className="go-cbar-vals">
                          <span className="go-cbar-val is-ko">已淘汰</span>
                          {assisted > 0 && <span className="go-cbar-val is-assist">兜+{assisted}</span>}
                          {leaked > 0 && <span className="go-cbar-val is-leak">漏-{leaked}</span>}
                        </span>
                      ) : totalActivity === 0 ? (
                        <span className="go-cbar-val is-steady">{leakKnown ? '零漏稳守' : '待结算'}</span>
                      ) : (
                        <span className="go-cbar-vals">
                          <span className={`go-cbar-val is-assist${assisted === 0 ? ' is-zero' : ''}`}>
                            {assisted > 0 ? `兜+${assisted}` : assistKnown ? '兜0' : '兜—'}
                          </span>
                          <span className="go-cbar-val-sep" aria-hidden="true">·</span>
                          <span className={`go-cbar-val is-leak${leaked === 0 ? ' is-zero' : ''}`}>
                            {leaked > 0 ? `漏-${leaked}` : leakKnown ? '漏0' : '漏—'}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="go-cbar-meter is-dual" data-testid={`overlay-leak-bar-${row.seat}`}>
                      {totalActivity > 0 ? (
                        <>
                          {assistPct > 0 && (
                            <div
                              className="go-cbar-fill is-assist"
                              data-seg="assist"
                              style={{ width: `${assistPct.toFixed(1)}%` }}
                            />
                          )}
                          {leakPct > 0 && (
                            <div
                              className="go-cbar-fill is-leak"
                              data-seg="leak"
                              style={{ width: `${leakPct.toFixed(1)}%` }}
                            />
                          )}
                        </>
                      ) : !row.ko && leakKnown ? (
                        <div
                          className="go-cbar-fill is-assist"
                          data-seg="steady"
                          style={{ width: '14%' }}
                        />
                      ) : null}
                    </div>
                  </>
                );
              } else {
                const safeDamage = finiteNonNeg(row.damage);
                const safeShareRaw = Number.isFinite(row.sharePct) ? Math.max(0, Math.min(100, row.sharePct)) : 0;
                const pct = Math.floor(
                  Number.isFinite(row.bossHpPct as number)
                    ? Math.max(0, Math.min(100, row.bossHpPct as number))
                    : safeShareRaw,
                );
                const hasResidualCap = !row.ko && row.residualKind === 'cap' && typeof row.residualValue === 'number' && Number.isFinite(row.residualValue) && row.residualValue > 0;
                const hasResidualExact = !row.ko && row.residualKind === 'exact' && safeDamage > 0;
                const isBelow20 = !row.ko && !hasResidualCap && safeDamage > 0 && (row.below20Pct ?? (pct > 0 && pct < 20));
                const pctPrefix = row.isLowerBound ? '≥' : '';
                const capPct = hasResidualCap && typeof row.capBossHpPct === 'number' && Number.isFinite(row.capBossHpPct)
                  ? Math.max(0, Math.min(100, Math.floor(row.capBossHpPct)))
                  : null;
                const fillPct = hasResidualCap
                  ? (capPct !== null && capPct > 0 ? Math.min(100, Math.max(4, capPct * 2.1)) : 0)
                  : Math.min(100, Math.max(safeDamage > 0 ? 6 : 0, pct * 2.1));
                const anyTeamBossDmg = companions.rows.some(r => finiteNonNeg(r.damage) > 0);
                const isBelowThreshold = !row.ko && !hasResidualCap && safeDamage <= 0 && (row.bossBelowThreshold ?? anyTeamBossDmg);
                const isAwaitingBoss = !row.ko && !hasResidualCap && safeDamage <= 0 && !isBelowThreshold;
                const safeDamageText = typeof row.damageText === 'string' && row.damageText.trim() && !/NaN|Infinity|undefined/i.test(row.damageText)
                  ? row.damageText.trim()
                  : (safeDamage >= 10000 ? `${(safeDamage / 10000).toFixed(1)}万` : `${Math.round(safeDamage)}`);
                const cleanDmgText = safeDamageText.replace(/^[≥≤≈]\s*/, '');
                const formattedDamageText = hasResidualExact
                  ? `≈${cleanDmgText}`
                  : row.isLowerBound
                    ? (/^[≥≤≈]/.test(safeDamageText) ? safeDamageText : `≥${safeDamageText}`)
                    : safeDamageText;
                const dpsLabel = row.ko && safeDamage <= 0
                  ? '已淘汰'
                  : hasResidualCap
                    ? `≤${formatTelemetryTotal(row.residualValue!)}${capPct !== null ? ` · ≤${capPct}%` : ''}`
                    : isBelowThreshold
                      ? HUD_BOSS_BELOW_THRESHOLD_TEXT
                      : isAwaitingBoss
                        ? '待首领交战'
                        : row.ko
                          ? `淘汰 · ${formattedDamageText} (${pctPrefix}${pct}%)`
                          : `${formattedDamageText} · ${pctPrefix}${pct}%`;
                const dpsMuted = (row.ko && safeDamage <= 0) || hasResidualCap || isBelowThreshold || isAwaitingBoss;
                stripContent = (
                  <>
                    <div className="go-cbar-top is-wide">
                      {bondLine || (
                        <span className="go-cbar-meta-group">
                          <span className="go-cbar-strat">{stripStrategistOverlaySuffix(row.strategist) || (row.isSelf ? '我方' : '攻坚')}</span>
                        </span>
                      )}
                      <span
                        className={`go-cbar-dps${row.ko && row.damage <= 0 ? ' is-ko' : ''}${hasResidualCap ? ' is-cap' : ''}${isBelowThreshold ? ' is-threshold' : ''}${isAwaitingBoss ? ' is-await' : ''}`}
                        data-below-20={isBelow20 ? '1' : undefined}
                        style={dpsMuted ? undefined : { color: isBelow20 ? '#fbbf24' : row.color }}
                      >
                        {dpsLabel}
                      </span>
                    </div>
                    <div className="go-cbar-meter">
                      <div
                        className="go-cbar-fill"
                        style={{
                          width: `${fillPct}%`,
                          background: row.color,
                          opacity: hasResidualCap ? 0.42 : undefined,
                        }}
                      />
                    </div>
                  </>
                );
              }

              return (
                <React.Fragment key={`comp-seat-${row.seat}`}>
                  {/* 1. Tier-Reactive Native Avatar Frame + Top-Left Shop Level Corner Badge */}
                  <div
                    className={`go-avatar-frame${row.ko ? ' is-ko' : ''}`}
                    data-testid={`overlay-avatar-frame-${row.seat}`}
                    data-seat={row.seat}
                    data-self={row.isSelf ? '1' : '0'}
                    data-shop-tier={shopTier}
                    style={{
                      left: `${geom.avatar.x}px`,
                      top: `${geom.avatar.y}px`,
                      width: `${geom.avatar.width}px`,
                      height: `${geom.avatar.height}px`,
                    }}
                  >
                    {shopTier >= 3 && !row.ko && (
                      <>
                        <i className="go-av-corner is-tl" aria-hidden="true" />
                        <i className="go-av-corner is-tr" aria-hidden="true" />
                        <i className="go-av-corner is-bl" aria-hidden="true" />
                        <i className="go-av-corner is-br" aria-hidden="true" />
                      </>
                    )}
                    <span className="go-avatar-lvl-badge">{avatarBadgeText}</span>
                  </div>

                  {/* 2. Top-Aligned Upper-45% Streaming Companion Strip (background gradient reacts to win streak) */}
                  <div
                    className={`go-comp-row${companions.view === 'leak' ? ' is-leak-view' : ''}${isLeakAlert ? ' is-leak-alert' : ''}${isPrepSolo ? ' is-prep-solo' : ''}${row.ko ? ' is-ko' : ''}`}
                    data-testid={`overlay-comp-row-${row.seat}`}
                    data-seat={row.seat}
                    data-self={row.isSelf ? '1' : '0'}
                    data-streak-tier={streakTier}
                    data-win-streak={winStreak}
                    data-prep-solo={isPrepSolo ? '1' : undefined}
                    style={{
                      left: `${geom.strip.x}px`,
                      top: `${geom.strip.y}px`,
                      maxWidth: `${Math.max(geom.strip.width, Math.round(292 * overlayScale), 214)}px`,
                    }}
                  >
                    {stripContent}
                  </div>
                </React.Fragment>
              );
              });
            })()}
          </div>
        )}
      </div>

      {/* Shop marker & calibration layer */}
      <div
        className="go-shop-layer"
        data-layer="shop"
        data-dragging={isDragging ? '1' : '0'}
        data-calibrating={calibrationPreview ? '1' : '0'}
      >
        {/* Active shop card highlight frames */}
        {activeMarkers.map(marker => {
          const rect = computeShopSlotRect(
            marker.visualSlot,
            viewport.width,
            viewport.height,
            shopUiScale,
            overlayTheme,
            shopCalibration,
            shopInsets,
          );
          return (
            <div
              key={`${marker.visualSlot}:${marker.kind}:${marker.name}`}
              className="go-card-frame"
              data-tier={marker.tier}
              data-kind={marker.kind}
              data-slot={marker.visualSlot}
              style={{
                left: `${rect.x}px`,
                top: `${rect.y}px`,
                width: `${rect.width}px`,
                height: `${rect.height}px`,
              }}
            >
              <i className="go-corner is-tl" aria-hidden="true" />
              <i className="go-corner is-tr" aria-hidden="true" />
              <i className="go-corner is-bl" aria-hidden="true" />
              <i className="go-corner is-br" aria-hidden="true" />
              <div className="go-callout" data-tier={marker.tier}>
                <span className="go-callout-badge">{marker.badge}</span>
                <i className="go-callout-arrow" aria-hidden="true" />
              </div>
              {marker.subtag && (
                <span className="go-subtag">
                  {marker.subtag}
                </span>
              )}
            </div>
          );
        })}

        {/* Calibration wireframe preview (active shelf slots + left companion guides + top-right pill) */}
        {calibrationPreview && (
          <div
            className="go-cal-layer"
            data-testid="overlay-calibration"
            style={{
              '--go-cal-accent': 'var(--go-key-accent)', '--go-cal-ink': 'var(--go-key-text)',
              '--go-comp-accent': 'var(--go-track-accent)', '--go-comp-text': 'var(--go-track-text)',
            } as React.CSSProperties}
          >
            {companionUiVisible && Array.from({ length: calRows }, (_, slotIdx) => {
              const geom = computeCompanionSlotGeometry(
                slotIdx,
                viewport.width,
                viewport.height,
                effectiveUiScale,
                calRows,
                companionCalibration,
                autoInsets,
              );
              return (
                <div
                  key={`cal-comp-${slotIdx}`}
                  className="go-cal-slot is-companion"
                  data-testid={`overlay-cal-comp-${slotIdx}`}
                  style={{
                    left: `${geom.avatar.x}px`,
                    top: `${geom.avatar.y}px`,
                    width: `${geom.avatar.width}px`,
                    height: `${geom.avatar.height}px`,
                  }}
                >
                  <span className="go-cal-tag">左框 {slotIdx + 1}</span>
                </div>
              );
            })}
            {shopUiVisible && calSlots.map((slot, idx) => {
              const rect = computeShopSlotRect(
                slot,
                viewport.width,
                viewport.height,
                shopUiScale,
                overlayTheme,
                shopCalibration,
                shopInsets,
              );
              return (
                <div
                  key={`cal-slot-${slot}`}
                  className="go-cal-slot"
                  data-slot={slot}
                  style={{
                    left: `${rect.x}px`,
                    top: `${rect.y}px`,
                    width: `${rect.width}px`,
                    height: `${rect.height}px`,
                  }}
                >
                  <span className="go-cal-tag">卡槽 {idx + 1}</span>
                </div>
              );
            })}
            <div className="go-cal-pill" data-testid="overlay-cal-guide">
              <div className="go-cal-pill-head">
                <strong>校准框位</strong>
              </div>
              {sceneNotice ? <div role="status">{sceneNotice}</div> : <div className="go-cal-pill-legend">
                <span className="go-cal-swatch is-left"><i aria-hidden="true" />{companionUiVisible ? '青框 = 左侧队友头像' : '请回到自己的棋盘，显示队友栏'}</span>
                <span className="go-cal-swatch is-shop"><i aria-hidden="true" />{shopUiVisible ? '金框 = 底部商店卡槽' : '请在备战时展开商店'}</span>
              </div>}
              {isDemo && <div className="go-cal-pill-meta">
                双区对齐校准预览 · {Math.round(viewport.width)}×{Math.round(viewport.height)} @{dpiScalePct}% · UI {Math.round(effectiveUiScale)}%
                {shopUiScale !== effectiveUiScale ? ` · 商店 ${shopUiScale}%` : ''}
                {calibrationState.companionPositionLocked ? ' · 左框已锁定' : autoInsets?.locked ? ` · 自动锚点(${autoInsets.left}px)` : ''}
                {calibrationState.shopPositionLocked && ' · 商店已锁定'}
                {hasCustomCompanionCal && (
                  ` · 左框 X${companionCalibration.offsetX >= 0 ? `+${companionCalibration.offsetX}` : companionCalibration.offsetX} Y${companionCalibration.offsetY >= 0 ? `+${companionCalibration.offsetY}` : companionCalibration.offsetY} ${companionCalibration.scale}%`
                )}
                {hasCustomShopCal && (
                  ` · 商店 X${shopCalibration.offsetX >= 0 ? `+${shopCalibration.offsetX}` : shopCalibration.offsetX} Y${shopCalibration.offsetY >= 0 ? `+${shopCalibration.offsetY}` : shopCalibration.offsetY} ${shopCalibration.scale}%`
                )}
              </div>}
            </div>
          </div>
        )}
      </div>

      {/* Dev/QA interactive preview strip (ONLY rendered when ?overlay-demo=1 / demoMode) */}
      {isDemo && (
        <div className="go-demo-bar">
          <span>描框演示 · {viewport.width}×{viewport.height}</span>
          <button
            type="button"
            className={calibrationPreview ? 'is-active' : ''}
            onClick={() => setCalibrationPreview(prev => !prev)}
          >
            {calibrationPreview ? '关闭校准预览' : '开启校准预览'}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = effectiveUiScale >= 100 ? 90 : effectiveUiScale + 5;
              setUiScale(next);
              setPayload(prev => (prev ? { ...prev, uiScale: next } : buildDemoOverlayPayload(next)));
            }}
          >
            UI {Math.round(effectiveUiScale)}%
          </button>
        </div>
      )}
    </div>
  );
};

export default GameOverlayApp;
