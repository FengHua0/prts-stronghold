package com.prts.stronghold.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Hot-readable rule configuration for Android native overlay visibility,
 * global modal/blur veto, calibration guard, and safe degradation.
 * Loaded from active hot-update slot or builtin APK assets at
 * {@code catalog/android-overlay-rules.json}.
 */
final class OverlayVisibilityRules {
    static final String ASSET_PATH = "catalog/android-overlay-rules.json";
    private static final int MAX_CONFIG_BYTES = 128 * 1024;
    private static final OverlayVisibilityRules DEFAULTS = buildDefaults();

    private static final Object CACHE_LOCK = new Object();
    private static String cachedSourceKey = null;
    private static OverlayVisibilityRules cachedRules = DEFAULTS;

    OverlayTextures textures = OverlayTextures.EMPTY;
    final boolean enabled;
    final int schemaVersion;
    final String source;

    // Timing
    final long probeIntervalMs;
    final long watchdogActiveIntervalMs;
    final long frameStallMs, recoveryDelayMs, probeBudgetMs;
    final long calibrationVerifyTimeoutMs;

    // Hysteresis
    final int leftShowFrames;
    final int leftHideFrames;
    final int shopShowFrames;
    final int shopHideFrames;
    final int modalHideFrames;

    // Safety switches
    final boolean safeDegradeOnBackground;
    final boolean safeDegradeOnFrameStall;
    final boolean safeDegradeOnAuthLost;
    // Retain the v1 rule for older shells. Explicit manual input is not a visual probe.
    final boolean calibrationRequireVisualAnchor;
    final boolean requireVisualAnchorWhenIdle;

    // Global modal/blur veto
    final float minCenterNonBlackRatio;
    final int nonBlackChannelMin;
    final int blurEdgeGradThreshold;
    final float blurTopEdgeMax;
    final float blurBottomEdgeMax;
    final float blurMaxBandEdgeMax;
    final int scrimDarkLumMax;
    final float scrimCenterDarkMin;
    final float scrimExitBlockedCenterDarkMin;
    final float scrimExitBlockedLowerDarkMin;
    final float foreignOccludeCenterDarkMin;
    final float foreignOccludeLowerDarkMin;
    final float exitCrimsonMin;

    // Left positive anchors
    final int minMatchedPortraits;
    final int hpDarkLumMax;
    final float hpDarkRatioMin;
    final int hpWhiteLumMin;
    final int hpWhiteSatMax;
    final float hpWhiteRatioMin;
    final int hpBlueMin;
    final int hpBlueDiffMin;
    final int hpBlueGreenMin;
    final float hpBlueRatioMin;
    final float rimBrightMin;
    final float rimContrastMin;
    final float boardCenterDarkMax;
    final float boardLowerDarkMax;
    final boolean requireActiveClock;
    final float clockSkyCyanMax;
    final float clockWhiteMin;
    final float clockDigitBlueMin;
    final float clockAmberMin;

    // Shop positive anchors
    final int shopMinSlots;
    final int walletGoldMin;
    final int walletDarkMin;
    final int collapseGreyMin;
    final int collapseBrightMin;
    final int collapseBrightMax;
    final int cardTierDarkMin;
    final int cardMidInteriorMin;
    final int emptySlotNavyMin;
    final boolean allowShopDuringTeammateOverview;

    // Reference 1920x1080 ROIs: [x0, y0, x1, y1] (clockFromRight: [dxFromRightStart, y0, dxFromRightEnd, y1])
    final float[] roiCenterNonBlack;
    final float[] roiBlurTop;
    final float[] roiBlurBottom;
    final float[] roiExitDoor;
    final float[] roiBoardCenter;
    final float[] roiBoardLower;
    final float[] roiClockFromRight, roiExchange, roiReserve, roiModal, roiPaper;
    final float combatEdgeMin, modalDarkMax, paperRatio;
    final int paperMin, paperSat;
    final int selectorDark, selectorLabel, selectorArrow, freeCyan, freeDark;

    private OverlayVisibilityRules(
        boolean enabled, int schemaVersion,
        String source,
        long probeIntervalMs,
        long watchdogActiveIntervalMs,
        long frameStallMs, long recoveryDelayMs, long probeBudgetMs,
        long calibrationVerifyTimeoutMs,
        int leftShowFrames,
        int leftHideFrames,
        int shopShowFrames,
        int shopHideFrames,
        int modalHideFrames,
        boolean safeDegradeOnBackground,
        boolean safeDegradeOnFrameStall,
        boolean safeDegradeOnAuthLost,
        boolean calibrationRequireVisualAnchor,
        boolean requireVisualAnchorWhenIdle,
        float minCenterNonBlackRatio,
        int nonBlackChannelMin,
        int blurEdgeGradThreshold,
        float blurTopEdgeMax,
        float blurBottomEdgeMax,
        float blurMaxBandEdgeMax,
        int scrimDarkLumMax,
        float scrimCenterDarkMin,
        float scrimExitBlockedCenterDarkMin,
        float scrimExitBlockedLowerDarkMin,
        float foreignOccludeCenterDarkMin,
        float foreignOccludeLowerDarkMin,
        float exitCrimsonMin,
        int minMatchedPortraits,
        int hpDarkLumMax,
        float hpDarkRatioMin,
        int hpWhiteLumMin,
        int hpWhiteSatMax,
        float hpWhiteRatioMin,
        int hpBlueMin,
        int hpBlueDiffMin,
        int hpBlueGreenMin,
        float hpBlueRatioMin,
        float rimBrightMin,
        float rimContrastMin,
        float boardCenterDarkMax,
        float boardLowerDarkMax,
        boolean requireActiveClock,
        float clockSkyCyanMax,
        float clockWhiteMin,
        float clockDigitBlueMin,
        float clockAmberMin,
        int shopMinSlots,
        int walletGoldMin,
        int walletDarkMin,
        int collapseGreyMin,
        int collapseBrightMin,
        int collapseBrightMax,
        int cardTierDarkMin,
        int cardMidInteriorMin,
        int emptySlotNavyMin,
        boolean allowShopDuringTeammateOverview,
        float[] roiCenterNonBlack,
        float[] roiBlurTop,
        float[] roiBlurBottom,
        float[] roiExitDoor,
        float[] roiBoardCenter,
        float[] roiBoardLower,
        float[] roiClockFromRight, float[] exchange, float[] reserve, float[] modal, float[] paper, float combatEdgeMin, float modalDarkMax, float paperRatio, int paperMin, int paperSat,
        int selectorDark, int selectorLabel, int selectorArrow, int freeCyan, int freeDark
    ) {
        this.enabled = enabled;
        this.schemaVersion = schemaVersion;
        this.source = source;
        this.probeIntervalMs = probeIntervalMs;
        this.watchdogActiveIntervalMs = watchdogActiveIntervalMs;
        this.frameStallMs = frameStallMs;
        this.recoveryDelayMs = recoveryDelayMs;
        this.probeBudgetMs = probeBudgetMs;
        this.calibrationVerifyTimeoutMs = calibrationVerifyTimeoutMs;
        this.leftShowFrames = leftShowFrames;
        this.leftHideFrames = leftHideFrames;
        this.shopShowFrames = shopShowFrames;
        this.shopHideFrames = shopHideFrames;
        this.modalHideFrames = modalHideFrames;
        this.safeDegradeOnBackground = safeDegradeOnBackground;
        this.safeDegradeOnFrameStall = safeDegradeOnFrameStall;
        this.safeDegradeOnAuthLost = safeDegradeOnAuthLost;
        this.calibrationRequireVisualAnchor = calibrationRequireVisualAnchor;
        this.requireVisualAnchorWhenIdle = requireVisualAnchorWhenIdle;
        this.minCenterNonBlackRatio = minCenterNonBlackRatio;
        this.nonBlackChannelMin = nonBlackChannelMin;
        this.blurEdgeGradThreshold = blurEdgeGradThreshold;
        this.blurTopEdgeMax = blurTopEdgeMax;
        this.blurBottomEdgeMax = blurBottomEdgeMax;
        this.blurMaxBandEdgeMax = blurMaxBandEdgeMax;
        this.scrimDarkLumMax = scrimDarkLumMax;
        this.scrimCenterDarkMin = scrimCenterDarkMin;
        this.scrimExitBlockedCenterDarkMin = scrimExitBlockedCenterDarkMin;
        this.scrimExitBlockedLowerDarkMin = scrimExitBlockedLowerDarkMin;
        this.foreignOccludeCenterDarkMin = foreignOccludeCenterDarkMin;
        this.foreignOccludeLowerDarkMin = foreignOccludeLowerDarkMin;
        this.exitCrimsonMin = exitCrimsonMin;
        this.minMatchedPortraits = minMatchedPortraits;
        this.hpDarkLumMax = hpDarkLumMax;
        this.hpDarkRatioMin = hpDarkRatioMin;
        this.hpWhiteLumMin = hpWhiteLumMin;
        this.hpWhiteSatMax = hpWhiteSatMax;
        this.hpWhiteRatioMin = hpWhiteRatioMin;
        this.hpBlueMin = hpBlueMin;
        this.hpBlueDiffMin = hpBlueDiffMin;
        this.hpBlueGreenMin = hpBlueGreenMin;
        this.hpBlueRatioMin = hpBlueRatioMin;
        this.rimBrightMin = rimBrightMin;
        this.rimContrastMin = rimContrastMin;
        this.boardCenterDarkMax = boardCenterDarkMax;
        this.boardLowerDarkMax = boardLowerDarkMax;
        this.requireActiveClock = requireActiveClock;
        this.clockSkyCyanMax = clockSkyCyanMax;
        this.clockWhiteMin = clockWhiteMin;
        this.clockDigitBlueMin = clockDigitBlueMin;
        this.clockAmberMin = clockAmberMin;
        this.shopMinSlots = shopMinSlots;
        this.walletGoldMin = walletGoldMin;
        this.walletDarkMin = walletDarkMin;
        this.collapseGreyMin = collapseGreyMin;
        this.collapseBrightMin = collapseBrightMin;
        this.collapseBrightMax = collapseBrightMax;
        this.cardTierDarkMin = cardTierDarkMin;
        this.cardMidInteriorMin = cardMidInteriorMin;
        this.emptySlotNavyMin = emptySlotNavyMin;
        this.allowShopDuringTeammateOverview = allowShopDuringTeammateOverview;
        this.roiCenterNonBlack = roiCenterNonBlack;
        this.roiBlurTop = roiBlurTop;
        this.roiBlurBottom = roiBlurBottom;
        this.roiExitDoor = roiExitDoor;
        this.roiBoardCenter = roiBoardCenter;
        this.roiBoardLower = roiBoardLower;
        this.roiClockFromRight = roiClockFromRight;
        this.roiExchange = exchange;
        this.roiReserve = reserve;
        this.roiModal = modal;
        this.roiPaper = paper;
        this.combatEdgeMin = combatEdgeMin;
        this.modalDarkMax = modalDarkMax;
        this.paperRatio = paperRatio; this.paperMin = paperMin; this.paperSat = paperSat;
        this.selectorDark = selectorDark; this.selectorLabel = selectorLabel; this.selectorArrow = selectorArrow;
        this.freeCyan = freeCyan; this.freeDark = freeDark;
    }

    private static OverlayVisibilityRules buildDefaults() {
        return new OverlayVisibilityRules(
            true, 1, "builtin-default",
            220L, 450L, 2600L, 4000L, 24L, 1400L,
            2, 1, 2, 1, 1,
            true, true, true, true, true,
            0.30f, 12, 34, 0.075f, 0.045f, 0.050f,
            55, 0.45f, 0.58f, 0.52f, 0.80f, 0.76f, 0.45f,
            2, 78, 0.30f, 165, 55, 0.04f, 115, 30, 75, 0.01f,
            130f, 40f, 0.55f, 0.50f, true, 0.08f, 0.35f, 0.10f, 0.25f,
            3, 2, 36, 88, 4, 104, 9, 14, 20, true,
            new float[]{576f, 378f, 1344f, 702f},
            new float[]{180f, 16f, 1620f, 140f},
            new float[]{180f, 820f, 1620f, 1040f},
            new float[]{42f, 34f, 144f, 120f},
            new float[]{420f, 260f, 1500f, 740f},
            new float[]{420f, 460f, 1500f, 740f},
            new float[]{200f, 38f, 90f, 112f},
            new float[]{10, 890, 275, 1075}, new float[]{1635, 810, 1915, 990},
            new float[]{575, 470, 1345, 660}, new float[]{1005, 470, 1300, 650}, 0.045f, 0.58f, 0.55f, 140, 48,
            380, 12, 14, 5, 32
        );
    }

    static OverlayVisibilityRules defaults() {
        return DEFAULTS;
    }

    static void clearCacheForTests() {
        synchronized (CACHE_LOCK) {
            cachedSourceKey = null;
            cachedRules = DEFAULTS;
        }
    }

    /**
     * Hot-reads {@code catalog/android-overlay-rules.json} from the active
     * {@link HotUpdateManager} slot first, falling back to builtin APK assets
     * and finally compile-time defaults. Automatically invalidates cache when
     * the hot-update slot or underlying file changes.
     */
    static OverlayVisibilityRules loadActive(Context context) {
        if (context == null) return DEFAULTS;
        try {
            HotUpdateManager manager = HotUpdateManager.getInstance(context);
            File slot = manager.currentSlot();
            String key = buildCacheKey(slot);
            synchronized (CACHE_LOCK) {
                if (key.equals(cachedSourceKey) && cachedRules != null) {
                    return cachedRules;
                }
            }
            OverlayVisibilityRules loaded = DEFAULTS;
            try (InputStream in = manager.openUiAsset(context, ASSET_PATH)) {
                loaded = loadFromStream(in, slot != null ? ("hot:" + slot.getName()) : "asset:" + ASSET_PATH);
                if (loaded != DEFAULTS) {
                    try (InputStream data = manager.openUiAsset(context, OverlayTextures.PATH)) {
                        loaded.textures = OverlayTextures.read(data);
                    } catch (IOException | IllegalArgumentException invalid) {
                        // A legacy slot can omit textures. Fall back to the packaged bank.
                        try (InputStream data = context.getAssets().open(OverlayTextures.PATH)) {
                            loaded.textures = OverlayTextures.read(data);
                        } catch (IOException | IllegalArgumentException ignored) {}
                    }
                }
            } catch (IOException ignored) {
                // Keep defaults when running against a legacy asset bundle
            }
            synchronized (CACHE_LOCK) {
                cachedSourceKey = key;
                cachedRules = loaded;
            }
            return loaded;
        } catch (Throwable ignored) {
            return DEFAULTS;
        }
    }

    /**
     * Loads directly from a hot-update slot root with fallback stream supplier,
     * enabling pure-JVM hot-reload unit testing without Android Context.
     */
    static OverlayVisibilityRules loadFromSlotOrFallback(File slotRoot, HotUpdateManager.Assets fallback) {
        String key = buildCacheKey(slotRoot);
        synchronized (CACHE_LOCK) {
            if (key.equals(cachedSourceKey) && cachedRules != null) {
                return cachedRules;
            }
        }
        OverlayVisibilityRules loaded = DEFAULTS;
        if (slotRoot != null) {
            try {
                File f = HotUpdateFiles.child(slotRoot, ASSET_PATH);
                if (f.isFile()) {
                    try (InputStream in = new FileInputStream(f)) {
                        loaded = loadFromStream(in, "hot:" + slotRoot.getName());
                    }
                } else if (fallback != null) {
                    try (InputStream in = fallback.open(ASSET_PATH)) {
                        loaded = loadFromStream(in, "asset:" + ASSET_PATH);
                    }
                }
            } catch (IOException ignored) {
                if (fallback != null) {
                    try (InputStream in = fallback.open(ASSET_PATH)) {
                        loaded = loadFromStream(in, "asset:" + ASSET_PATH);
                    } catch (IOException ignoredFallback) {}
                }
            }
        } else if (fallback != null) {
            try (InputStream in = fallback.open(ASSET_PATH)) {
                loaded = loadFromStream(in, "asset:" + ASSET_PATH);
            } catch (IOException ignored) {}
        }
        synchronized (CACHE_LOCK) {
            cachedSourceKey = key;
            cachedRules = loaded;
        }
        return loaded;
    }

    private static String buildCacheKey(File slot) {
        if (slot == null) return "builtin";
        try {
            File f = HotUpdateFiles.child(slot, ASSET_PATH);
            if (f.isFile()) {
                return slot.getAbsolutePath() + "|" + f.lastModified() + "|" + f.length();
            }
            return slot.getAbsolutePath() + "|missing";
        } catch (IOException invalid) {
            return "invalid";
        }
    }

    static OverlayVisibilityRules loadFromFile(File file) throws IOException {
        if (file == null || !file.isFile()) return DEFAULTS;
        try (InputStream in = new FileInputStream(file)) {
            OverlayVisibilityRules rules = loadFromStream(in, "file:" + file.getName());
            File bank = new File(file.getParentFile(), "overlay-textures.json");
            if (rules != DEFAULTS && bank.isFile()) {
                try (InputStream data = new FileInputStream(bank)) { rules.textures = OverlayTextures.read(data); }
            }
            return rules;
        }
    }

    static OverlayVisibilityRules loadFromStream(InputStream in, String sourceName) throws IOException {
        if (in == null) return DEFAULTS;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) {
            if (out.size() + n > MAX_CONFIG_BYTES) {
                return DEFAULTS;
            }
            out.write(buf, 0, n);
        }
        return fromJson(new String(out.toByteArray(), StandardCharsets.UTF_8), sourceName);
    }

    static OverlayVisibilityRules fromJson(String json) {
        return fromJson(json, "json");
    }

    static OverlayVisibilityRules fromJson(String json, String sourceName) {
        if (json == null || json.trim().isEmpty()) return DEFAULTS;
        try {
            JSONObject root = new JSONObject(json);
            int schema = root.optInt("schemaVersion", 1);
            if (schema != 1) return DEFAULTS;
            JSONObject timing = root.optJSONObject("timing");
            JSONObject hyst = root.optJSONObject("hysteresis");
            JSONObject safety = root.optJSONObject("safety");
            JSONObject veto = root.optJSONObject("globalVeto");
            JSONObject left = root.optJSONObject("leftAnchor");
            JSONObject shop = root.optJSONObject("shopAnchor");
            JSONObject rois = root.optJSONObject("rois");
            OverlayVisibilityRules d = DEFAULTS;

            return new OverlayVisibilityRules(
                optBool(root, "enabled", true), schema,
                sourceName != null ? sourceName : "json",
                clampLong(timing, "probeIntervalMs", d.probeIntervalMs, 80L, 1000L),
                clampLong(timing, "watchdogActiveIntervalMs", d.watchdogActiveIntervalMs, 150L, 2000L),
                clampLong(timing, "frameStallMs", d.frameStallMs, 800L, 10000L),
                clampLong(timing, "recoveryDelayMs", d.recoveryDelayMs, 2500L, 15000L),
                clampLong(timing, "probeBudgetMs", d.probeBudgetMs, 8L, 80L),
                clampLong(timing, "calibrationVerifyTimeoutMs", d.calibrationVerifyTimeoutMs, 400L, 5000L),

                clampInt(hyst, "leftShowFrames", d.leftShowFrames, 1, 6),
                clampInt(hyst, "leftHideFrames", d.leftHideFrames, 1, 6),
                clampInt(hyst, "shopShowFrames", d.shopShowFrames, 1, 6),
                clampInt(hyst, "shopHideFrames", d.shopHideFrames, 1, 6),
                clampInt(hyst, "modalHideFrames", d.modalHideFrames, 1, 3),

                optBool(safety, "safeDegradeOnBackground", d.safeDegradeOnBackground),
                optBool(safety, "safeDegradeOnFrameStall", d.safeDegradeOnFrameStall),
                optBool(safety, "safeDegradeOnAuthLost", d.safeDegradeOnAuthLost),
                optBool(safety, "calibrationRequireVisualAnchor", d.calibrationRequireVisualAnchor),
                optBool(safety, "requireVisualAnchorWhenIdle", d.requireVisualAnchorWhenIdle),

                clampFloat(veto, "minCenterNonBlackRatio", d.minCenterNonBlackRatio, 0.05f, 0.80f),
                clampInt(veto, "nonBlackChannelMin", d.nonBlackChannelMin, 4, 40),
                clampInt(veto, "blurEdgeGradThreshold", d.blurEdgeGradThreshold, 12, 80),
                clampFloat(veto, "blurTopEdgeMax", d.blurTopEdgeMax, 0.01f, 0.25f),
                clampFloat(veto, "blurBottomEdgeMax", d.blurBottomEdgeMax, 0.01f, 0.25f),
                clampFloat(veto, "blurMaxBandEdgeMax", d.blurMaxBandEdgeMax, 0.01f, 0.20f),
                clampInt(veto, "scrimDarkLumMax", d.scrimDarkLumMax, 25, 110),
                clampFloat(veto, "scrimCenterDarkMin", d.scrimCenterDarkMin, 0.25f, 0.90f),
                clampFloat(veto, "scrimExitBlockedCenterDarkMin", d.scrimExitBlockedCenterDarkMin, 0.35f, 0.95f),
                clampFloat(veto, "scrimExitBlockedLowerDarkMin", d.scrimExitBlockedLowerDarkMin, 0.30f, 0.95f),
                clampFloat(veto, "foreignOccludeCenterDarkMin", d.foreignOccludeCenterDarkMin, 0.55f, 0.98f),
                clampFloat(veto, "foreignOccludeLowerDarkMin", d.foreignOccludeLowerDarkMin, 0.50f, 0.98f),
                clampFloat(veto, "exitCrimsonMin", d.exitCrimsonMin, 0.15f, 0.85f),

                clampInt(left, "minMatchedPortraits", d.minMatchedPortraits, 1, 4),
                clampInt(left, "hpDarkLumMax", d.hpDarkLumMax, 35, 120),
                clampFloat(left, "hpDarkRatioMin", d.hpDarkRatioMin, 0.15f, 0.80f),
                clampInt(left, "hpWhiteLumMin", d.hpWhiteLumMin, 120, 235),
                clampInt(left, "hpWhiteSatMax", d.hpWhiteSatMax, 20, 100),
                clampFloat(left, "hpWhiteRatioMin", d.hpWhiteRatioMin, 0.01f, 0.30f),
                clampInt(left, "hpBlueMin", d.hpBlueMin, 70, 220),
                clampInt(left, "hpBlueDiffMin", d.hpBlueDiffMin, 12, 110),
                clampInt(left, "hpBlueGreenMin", d.hpBlueGreenMin, 40, 200),
                clampFloat(left, "hpBlueRatioMin", d.hpBlueRatioMin, 0.002f, 0.20f),
                clampFloat(left, "rimBrightMin", d.rimBrightMin, 80f, 220f),
                clampFloat(left, "rimContrastMin", d.rimContrastMin, 15f, 120f),
                clampFloat(left, "boardCenterDarkMax", d.boardCenterDarkMax, 0.25f, 0.90f),
                clampFloat(left, "boardLowerDarkMax", d.boardLowerDarkMax, 0.25f, 0.90f),
                optBool(left, "requireActiveClock", d.requireActiveClock),
                clampFloat(left, "clockSkyCyanMax", d.clockSkyCyanMax, 0.02f, 0.30f),
                clampFloat(left, "clockWhiteMin", d.clockWhiteMin, 0.15f, 0.80f),
                clampFloat(left, "clockDigitBlueMin", d.clockDigitBlueMin, 0.03f, 0.50f),
                clampFloat(left, "clockAmberMin", d.clockAmberMin, 0.10f, 0.80f),

                clampInt(shop, "minSlots", d.shopMinSlots, 1, 4),
                clampInt(shop, "walletGoldMin", d.walletGoldMin, 1, 30),
                clampInt(shop, "walletDarkMin", d.walletDarkMin, 12, 120),
                clampInt(shop, "collapseGreyMin", d.collapseGreyMin, 30, 140),
                clampInt(shop, "collapseBrightMin", d.collapseBrightMin, 2, 60),
                clampInt(shop, "collapseBrightMax", d.collapseBrightMax, 40, 144),
                clampInt(shop, "cardTierDarkMin", d.cardTierDarkMin, 4, 30),
                clampInt(shop, "cardMidInteriorMin", d.cardMidInteriorMin, 6, 34),
                clampInt(shop, "emptySlotNavyMin", d.emptySlotNavyMin, 8, 36),
                optBool(shop, "allowDuringTeammateOverview", d.allowShopDuringTeammateOverview),

                readRoi(rois, "centerNonBlack", d.roiCenterNonBlack, false),
                readRoi(rois, "blurTop", d.roiBlurTop, false),
                readRoi(rois, "blurBottom", d.roiBlurBottom, false),
                readRoi(rois, "exitDoor", d.roiExitDoor, false),
                readRoi(rois, "boardCenter", d.roiBoardCenter, false),
                readRoi(rois, "boardLower", d.roiBoardLower, false),
                readRoi(rois, "clockFromRight", d.roiClockFromRight, true),
                readRoi(rois, "exchange", d.roiExchange, false), readRoi(rois, "reserve", d.roiReserve, false),
                readRoi(rois, "modal", d.roiModal, false), readRoi(rois, "paper", d.roiPaper, false),
                clampFloat(left, "combatEdgeMin", d.combatEdgeMin, 0.02f, 0.4f),
                clampFloat(left, "modalDarkMax", d.modalDarkMax, 0.25f, 0.9f),
                clampFloat(veto, "paperRatio", d.paperRatio, 0.25f, 0.9f),
                clampInt(veto, "paperMin", d.paperMin, 100, 240), clampInt(veto, "paperSat", d.paperSat, 10, 100),
                clampInt(veto, "selectorDark", d.selectorDark, 250, 700),
                clampInt(veto, "selectorLabel", d.selectorLabel, 6, 100),
                clampInt(veto, "selectorArrow", d.selectorArrow, 6, 100),
                clampInt(shop, "freeCyan", d.freeCyan, 3, 40), clampInt(shop, "freeDark", d.freeDark, 16, 100)
            );
        } catch (JSONException ignored) {
            return DEFAULTS;
        }
    }

    private static boolean optBool(JSONObject o, String key, boolean fallback) {
        return o != null && o.has(key) ? o.optBoolean(key, fallback) : fallback;
    }

    private static int clampInt(JSONObject o, String key, int fallback, int min, int max) {
        if (o == null || !o.has(key)) return fallback;
        double v = o.optDouble(key, Double.NaN);
        if (!Double.isFinite(v)) return fallback;
        int n = (int) Math.round(v);
        return Math.max(min, Math.min(max, n));
    }

    private static long clampLong(JSONObject o, String key, long fallback, long min, long max) {
        if (o == null || !o.has(key)) return fallback;
        double v = o.optDouble(key, Double.NaN);
        if (!Double.isFinite(v)) return fallback;
        long n = Math.round(v);
        return Math.max(min, Math.min(max, n));
    }

    private static float clampFloat(JSONObject o, String key, float fallback, float min, float max) {
        if (o == null || !o.has(key)) return fallback;
        double v = o.optDouble(key, Double.NaN);
        if (!Double.isFinite(v)) return fallback;
        float f = (float) v;
        return Math.max(min, Math.min(max, f));
    }

    private static float[] readRoi(JSONObject o, String key, float[] fallback, boolean fromRight) {
        if (o == null) return fallback;
        JSONArray arr = o.optJSONArray(key);
        if (arr == null || arr.length() != 4) return fallback;
        float[] r = new float[4];
        for (int i = 0; i < 4; i++) {
            double v = arr.optDouble(i, Double.NaN);
            if (!Double.isFinite(v)) return fallback;
            r[i] = (float) v;
        }
        if (fromRight) {
            if (r[0] <= r[2] || r[1] >= r[3] || r[0] > 600f || r[2] < 0f || r[1] < 0f || r[3] > 1080f) {
                return fallback;
            }
        } else {
            if (r[0] >= r[2] || r[1] >= r[3] || r[0] < 0f || r[2] > 1920f || r[1] < 0f || r[3] > 1080f) {
                return fallback;
            }
        }
        return r;
    }
}
