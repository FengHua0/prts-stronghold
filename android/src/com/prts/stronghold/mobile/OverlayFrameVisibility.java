package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.function.IntSupplier;

/**
 * Real-frame per-region positive-anchor visibility evaluator for Android overlays.
 * Uses zero scene blacklists:
 * 1. Global veto on invalid/black frames, Gaussian-blurred modals, full-screen dark modal scrims,
 *    and large opaque foreign windows covering the playfield.
 * 2. Independent positive strong anchors for the left teammate portrait column (compact 2/3/4-seat
 *    portrait pitch + active round clock + unoccluded playfield).
 * 3. Independent positive strong anchors for the bottom shop shelf (wallet gold + dark pill +
 *    neutral collapse control + >=3 card or empty NO-INFO slots). A full overview covers both layers.
 */
final class OverlayFrameVisibility {
    enum PixelOrder {
        RGBA,
        BGRA
    }

    static final class FrameVerdict {
        final boolean leftAllowed;
        final boolean shopAllowed;
        final boolean globalVeto;
        final String vetoReason;
        final String leftReason;
        final String shopReason;
        final int matchedPortraitSlots;
        final int matchedShopSlots;
        final boolean shopControlsPresent;
        final boolean shopAlignedPrices;
        final boolean exitClear;
        final boolean clockActive;
        final boolean clockLoading;
        final boolean teammateOverviewLikely;
        final float topEdgeDensity;
        final float bottomEdgeDensity;
        final float centerDarkRatio;
        final float lowerDarkRatio;
        final float exitCrimsonRatio;
        final float clockSkyCyanRatio;
        final AndroidOverlayGeometry.HorizontalInsets boardAnchor;
        final AndroidOverlayGeometry.HorizontalInsets shopAnchor;

        FrameVerdict(
            boolean leftAllowed,
            boolean shopAllowed,
            boolean globalVeto,
            String vetoReason,
            String leftReason,
            String shopReason,
            int matchedPortraitSlots,
            int matchedShopSlots,
            boolean shopControlsPresent,
            boolean shopAlignedPrices,
            boolean exitClear,
            boolean clockActive,
            boolean clockLoading,
            boolean teammateOverviewLikely,
            float topEdgeDensity,
            float bottomEdgeDensity,
            float centerDarkRatio,
            float lowerDarkRatio,
            float exitCrimsonRatio,
            float clockSkyCyanRatio,
            AndroidOverlayGeometry.HorizontalInsets boardAnchor,
            AndroidOverlayGeometry.HorizontalInsets shopAnchor
        ) {
            this.leftAllowed = leftAllowed;
            this.shopAllowed = shopAllowed;
            this.globalVeto = globalVeto;
            this.vetoReason = vetoReason;
            this.leftReason = leftReason;
            this.shopReason = shopReason;
            this.matchedPortraitSlots = matchedPortraitSlots;
            this.matchedShopSlots = matchedShopSlots;
            this.shopControlsPresent = shopControlsPresent;
            this.shopAlignedPrices = shopAlignedPrices;
            this.exitClear = exitClear;
            this.clockActive = clockActive;
            this.clockLoading = clockLoading;
            this.teammateOverviewLikely = teammateOverviewLikely;
            this.topEdgeDensity = topEdgeDensity;
            this.bottomEdgeDensity = bottomEdgeDensity;
            this.centerDarkRatio = centerDarkRatio;
            this.lowerDarkRatio = lowerDarkRatio;
            this.exitCrimsonRatio = exitCrimsonRatio;
            this.clockSkyCyanRatio = clockSkyCyanRatio;
            this.boardAnchor = boardAnchor;
            this.shopAnchor = shopAnchor;
        }

        boolean partialShelf() {
            return !globalVeto && !shopAllowed && !teammateOverviewLikely && shopControlsPresent && matchedShopSlots > 0;
        }
    }

    private static final class ClockResult {
        boolean active;
        boolean loading;
        float skyCyan;
    }

    private static final class ShopAnchorResult {
        boolean controls;
        boolean alignedPrices;
        int matchedSlots;
        AndroidOverlayGeometry.HorizontalInsets anchor;
        List<IntSupplier> illustratedRows;
    }

    private static final class PortraitResult {
        int matchedSlots;
        AndroidOverlayGeometry.HorizontalInsets anchor;
    }

    private OverlayFrameVisibility() {}

    // 无障碍按区域投票。缺失任一局内标志不能单独否决左栏。
    static int occlusion(ByteBuffer pixels, int w, int h, int stride, int left, int right,
            int cutLeft, int cutRight, boolean exitBlocked, boolean clockBlocked,
            int scale, OverlayVisibilityRules rules) {
        return occlusion(pixels, w, h, stride, left, right, cutLeft, cutRight, exitBlocked, clockBlocked, scale, 0, rules);
    }

    static int occlusion(ByteBuffer pixels, int w, int h, int stride, int left, int right,
            int cutLeft, int cutRight, boolean exitBlocked, boolean clockBlocked,
            int scale, int slots, OverlayVisibilityRules rules) {
        if (!rules.enabled) return OverlayOcclusion.CLEAR;
        if (pixels == null || w < 320 || h < 180 || stride < 4L * w
                || (h - 1L) * stride + 4L * w > pixels.limit()) return OverlayOcclusion.UNKNOWN;
        FrameVerdict v = evaluateRgbaFrame(pixels, pixels.limit(), w, h, stride, 4,
                left, right, cutLeft, cutRight, exitBlocked, clockBlocked, scale, slots, rules);
        if (v.globalVeto) {
            if ("all_black".equals(v.vetoReason)) return OverlayOcclusion.UNKNOWN;
            if ("settlement_banner".equals(v.vetoReason)) return OverlayOcclusion.SHOP;
            // 结算卡片也有成排边缘。HUD 全缺时，左停靠不能让暗幕借格线冒充裸棋盘。
            switch (v.vetoReason) {
                case "modal_blur":
                case "no_hud":
                    if (!bareBoard(pixels, w, h, stride, rules)) return OverlayOcclusion.HARD_BOTH;
                    if ("no_hud".equals(v.vetoReason) && v.centerDarkRatio >= rules.scrimCenterDarkMin)
                        return OverlayOcclusion.BOTH;
                    break;
                case "modal_dark_scrim":
                case "modal_center":
                case "shop_popup":
                case "foreign_occluder":
                    return OverlayOcclusion.HARD_BOTH;
                default:
                    return OverlayOcclusion.BOTH;
            }
        }
        // 确认退出时自身顶栏仍很锐利；中央与下方的大面积暗幕独立于边缘密度。
        if (v.teammateOverviewLikely || (v.centerDarkRatio >= rules.boardCenterDarkMax
                && v.lowerDarkRatio >= rules.boardLowerDarkMax)) return OverlayOcclusion.HARD_BOTH;
        int mask = v.shopAllowed ? OverlayOcclusion.CLEAR
                : v.partialShelf() ? OverlayOcclusion.WEAK_SHOP : OverlayOcclusion.SHOP;
        if ("detail".equals(v.leftReason)) return mask | OverlayOcclusion.HARD_LEFT;
        int natural = AndroidOverlayGeometry.resolveHorizontalInset(w, h, 0, 0, -1);
        for (int origin : uniqueInts(left, natural, cutLeft, 0)) {
            if (origin <= w * 0.14f && AndroidOverlayGeometry.detectDetailBlueBar(
                    pixels, pixels.limit(), w, h, stride, 4, origin)) {
                return mask | OverlayOcclusion.HARD_LEFT;
            }
        }
        return mask;
    }

    // 纯棋盘也可能没有 HUD。中央格线与横贯下方的整备区边界必须同时存在，
    // 不能把加载页的一条进度线或虚化弹窗后的零星轮廓当成棋盘。
    private static boolean bareBoard(ByteBuffer pixels, int w, int h, int stride, OverlayVisibilityRules rules) {
        int step = Math.max(1, Math.round(h / 135f));
        int dx = Math.min(step, w / 10) * 4;
        int tiles = 0;
        for (int row = 0; row < 28; row++) {
            int y = Math.round(h * (0.28f + 0.40f * row / 27));
            for (int col = 0; col < 48; col++) {
                int off = y * stride + Math.round(w * (0.15f + 0.70f * col / 47)) * 4;
                if (Math.abs(lum255(pixels, off, 0, 2) - lum255(pixels, off + dx, 0, 2))
                        >= rules.boardEdgeContrast) tiles++;
            }
        }
        if (tiles < 28 * 48 * rules.boardTileEdgeMin) return false;
        for (int row = 0; row < 64; row++) {
            int y = Math.round(h * (0.65f + 0.26f * row / 63));
            int edges = 0;
            for (int col = 0; col < 48; col++) {
                int off = y * stride + Math.round(w * (0.15f + 0.70f * col / 47)) * 4;
                if (Math.abs(lum255(pixels, off, 0, 2) - lum255(pixels, off + step * stride, 0, 2))
                        >= rules.boardEdgeContrast) edges++;
            }
            if (edges >= 48 * rules.boardRowEdgeMin) return true;
        }
        return false;
    }

    static FrameVerdict evaluateRgbaFrame(
        ByteBuffer buf,
        int limit,
        int w,
        int h,
        int rowStride,
        int pixelStride,
        int gameLeftInset,
        int gameRightInset,
        int cutLeft,
        int cutRight,
        boolean exitBlocked,
        boolean rightClockBlocked,
        int expectedUiScalePct,
        OverlayVisibilityRules rules
    ) {
        return evaluateRgbaFrame(buf, limit, w, h, rowStride, pixelStride, gameLeftInset, gameRightInset,
                cutLeft, cutRight, exitBlocked, rightClockBlocked, expectedUiScalePct, 0, rules);
    }

    static FrameVerdict evaluateRgbaFrame(ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride,
            int gameLeftInset, int gameRightInset, int cutLeft, int cutRight, boolean exitBlocked,
            boolean rightClockBlocked, int expectedUiScalePct, int slots, OverlayVisibilityRules rules) {
        return evaluateFrame(
            buf, limit, w, h, rowStride, pixelStride, PixelOrder.RGBA,
            gameLeftInset, gameRightInset, cutLeft, cutRight,
            exitBlocked, rightClockBlocked, expectedUiScalePct, slots, rules
        );
    }

    static FrameVerdict evaluateFrame(
        ByteBuffer buf,
        int limit,
        int w,
        int h,
        int rowStride,
        int pixelStride,
        PixelOrder order,
        int gameLeftInset,
        int gameRightInset,
        int cutLeft,
        int cutRight,
        boolean exitBlocked,
        boolean rightClockBlocked,
        int expectedUiScalePct,
        OverlayVisibilityRules rules
    ) {
        return evaluateFrame(buf, limit, w, h, rowStride, pixelStride, order, gameLeftInset, gameRightInset,
                cutLeft, cutRight, exitBlocked, rightClockBlocked, expectedUiScalePct, 0, rules);
    }

    private static FrameVerdict evaluateFrame(ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride,
            PixelOrder order, int gameLeftInset, int gameRightInset, int cutLeft, int cutRight, boolean exitBlocked,
            boolean rightClockBlocked, int expectedUiScalePct, int slots, OverlayVisibilityRules rules) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        if (buf == null || w < 320 || h < 180 || pixelStride < 3 || rowStride < (long) w * pixelStride) {
            return veto("invalid_buffer", 0f, 0f, 0f, 0f, 0f, 0f);
        }
        int safeLimit = Math.min(limit, buf.limit());
        if ((h - 1L) * rowStride + (w - 1L) * pixelStride + 3 > safeLimit) {
            return veto("invalid_buffer", 0f, 0f, 0f, 0f, 0f, 0f);
        }

        final int rOff = (order == PixelOrder.BGRA) ? 2 : 0;
        final int bOff = (order == PixelOrder.BGRA) ? 0 : 2;
        final int maxInset = Math.round(w * 0.14f);

        // 1. Measure physical black bars independently
        int blackLeft = measureBlackBarLeft(buf, safeLimit, w, h, rowStride, pixelStride, maxInset, rOff, bOff);
        int blackRight = measureBlackBarRight(buf, safeLimit, w, h, rowStride, pixelStride, maxInset, rOff, bOff);
        int naturalInset = AndroidOverlayGeometry.resolveHorizontalInset(w, h, 0, 0, -1);

        int effLeft = gameLeftInset >= 0 ? Math.min(maxInset, gameLeftInset) : Math.max(blackLeft, naturalInset);
        int effRight = gameRightInset >= 0 ? Math.min(maxInset, gameRightInset) : Math.max(blackRight, naturalInset);
        int effW = Math.max(1, w - effLeft - effRight);
        float baseScale = Math.min(effW / 1920f, h / 1080f);
        if (baseScale <= 0f) {
            return veto("invalid_scale", 0f, 0f, 0f, 0f, 0f, 0f);
        }
        float centerOriginX = effLeft + Math.max(0f, (effW - 1920f * baseScale) * 0.5f);
        float centerOriginY = Math.max(0f, (h - 1080f * baseScale) * 0.5f);

        // 2. All-black / fade-to-black screen veto
        float nonBlack = sampleNonBlackRatio(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            centerOriginX + cfg.roiCenterNonBlack[0] * baseScale,
            centerOriginY + cfg.roiCenterNonBlack[1] * baseScale,
            centerOriginX + cfg.roiCenterNonBlack[2] * baseScale,
            centerOriginY + cfg.roiCenterNonBlack[3] * baseScale,
            12, 8, cfg.nonBlackChannelMin
        );
        if (nonBlack < cfg.minCenterNonBlackRatio) {
            return veto("all_black", 0f, 0f, 1f, 1f, 0f, 0f);
        }

        OverlayTextures.Match texture = cfg.textures.classify(buf, w, h, rowStride, pixelStride, effLeft, effW);
        if (texture == OverlayTextures.Match.POPUP) {
            return veto("modal_texture", 0f, 0f, 0f, 0f, 0f, 0f);
        }
        if (settlementBanner(buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff, centerOriginX, centerOriginY, baseScale)) {
            return veto("settlement_banner", 0f, 0f, 0f, 0f, 0f, 0f);
        }

        // 3. Global Gaussian-blur modal veto (sharp gradient density in top & bottom perimeter bands)
        int edgeStep = Math.max(1, Math.round(2f * baseScale));
        float topEdge = sampleEdgeDensity(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            centerOriginX + cfg.roiBlurTop[0] * baseScale,
            cfg.roiBlurTop[1] * baseScale,
            centerOriginX + cfg.roiBlurTop[2] * baseScale,
            cfg.roiBlurTop[3] * baseScale,
            56, 14, edgeStep, cfg.blurEdgeGradThreshold
        );
        float botEdge = sampleEdgeDensity(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            centerOriginX + cfg.roiBlurBottom[0] * baseScale,
            h - (1080f - cfg.roiBlurBottom[1]) * baseScale,
            centerOriginX + cfg.roiBlurBottom[2] * baseScale,
            h - (1080f - cfg.roiBlurBottom[3]) * baseScale,
            56, 14, edgeStep, cfg.blurEdgeGradThreshold
        );
        // In combat the centered self selector survives flashes that wash out both bands.
        // Require its dark backing, white label and separate next-player chevron.
        boolean selector = ownCombatSelector(buf, safeLimit, w, h, rowStride, pixelStride,
            effLeft + effW * 0.5f, baseScale, cfg);
        boolean blurred = (topEdge < cfg.blurTopEdgeMax && botEdge < cfg.blurBottomEdgeMax)
                || Math.max(topEdge, botEdge) < cfg.blurMaxBandEdgeMax;
        if (blurred && !selector) {
            return veto("modal_blur", topEdge, botEdge, 0f, 0f, 0f, 0f);
        }

        // 4. Playfield darkness metrics (center & lower-mid playfield)
        float centerDark = sampleDarkRatio(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            centerOriginX + cfg.roiBoardCenter[0] * baseScale,
            centerOriginY + cfg.roiBoardCenter[1] * baseScale,
            centerOriginX + cfg.roiBoardCenter[2] * baseScale,
            centerOriginY + cfg.roiBoardCenter[3] * baseScale,
            32, 20, cfg.scrimDarkLumMax
        );
        float lowerDark = sampleDarkRatio(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            centerOriginX + cfg.roiBoardLower[0] * baseScale,
            centerOriginY + cfg.roiBoardLower[1] * baseScale,
            centerOriginX + cfg.roiBoardLower[2] * baseScale,
            centerOriginY + cfg.roiBoardLower[3] * baseScale,
            32, 14, cfg.scrimDarkLumMax
        );

        // 5. Top-left live HUD exit door chrome (checked across candidate left origins)
        float exitCrimson = 0f;
        if (!exitBlocked) {
            int[] leftCandidates = uniqueInts(effLeft, blackLeft, 0, Math.max(0, cutLeft), naturalInset);
            for (int candL : leftCandidates) {
                if (candL < 0 || candL > maxInset) continue;
                float sc = Math.min(Math.max(1, w - candL - Math.min(maxInset, Math.max(0, effRight))) / 1920f, h / 1080f);
                float ratio = sampleCrimsonExitRatio(
                    buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
                    candL + cfg.roiExitDoor[0] * sc,
                    cfg.roiExitDoor[1] * sc,
                    candL + cfg.roiExitDoor[2] * sc,
                    cfg.roiExitDoor[3] * sc,
                    14, 12
                );
                if (ratio > exitCrimson) exitCrimson = ratio;
            }
        }
        boolean exitClear = !exitBlocked && exitCrimson >= cfg.exitCrimsonMin;

        // 6. Top-right active clock anchor
        ClockResult clock = evaluateClock(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            uniqueInts(effRight, blackRight, 0, Math.max(0, cutRight), naturalInset),
            maxInset, cfg
        );

        // 7. Shop positive strong anchors (evaluated independently; still subject to global modal veto)
        ShopAnchorResult shop = evaluateShopAnchors(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            blackLeft, blackRight, effLeft, uniqueInts(effRight, blackRight, naturalInset, Math.max(0, cutRight), 0),
            maxInset, slots >= 4 && slots <= 6 ? slots : 0, cfg
        );
        boolean rawShopPositive = shop.controls && shop.matchedSlots >= cfg.shopMinSlots;
        boolean popup = (rawShopPositive || shop.illustratedRows != null) && centerDark > 0.3f
                && shopPopup(buf, safeLimit, w, h, rowStride, pixelStride, centerOriginX, centerOriginY, baseScale, cfg);
        if (rawShopPositive && popup) {
            return veto("shop_popup", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        }

        // 8. Global modal dark scrim / foreign dark window veto
        // Full-screen modal scrim dims/replaces top-left exit chrome AND darkens center playfield.
        // Teammate overview can leave the exit and shelf lit; check its board coverage below.
        if (!exitBlocked && !exitClear && centerDark >= cfg.scrimCenterDarkMin) {
            return veto("modal_dark_scrim", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        }
        if (exitBlocked && !rawShopPositive && centerDark >= cfg.scrimExitBlockedCenterDarkMin
                && (!clock.active || lowerDark >= cfg.scrimExitBlockedLowerDarkMin)) {
            return veto("modal_dark_scrim", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        }
        if (!rawShopPositive && centerDark >= cfg.foreignOccludeCenterDarkMin && lowerDark >= cfg.foreignOccludeLowerDarkMin) {
            return veto("foreign_occluder", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        }

        // 9. Left region positive strong anchors (compact 2/3/4-seat portrait column + active board + active clock)
        PortraitResult portraits = evaluatePortraitAnchors(
            buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
            blackLeft, blackRight, naturalInset, Math.max(0, cutLeft), Math.max(0, cutRight),
            effLeft, effRight, expectedUiScalePct, maxInset, selector || (rawShopPositive && shop.alignedPrices), cfg
        );

        boolean combat = selector && !rawShopPositive && portraits.matchedSlots >= cfg.minMatchedPortraits;
        if (blurred && !combat) return veto("modal_blur", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        boolean boardChromeOk = (exitClear || clock.active) && !clock.loading;
        if (exitBlocked && rightClockBlocked) {
            boardChromeOk = !clock.loading;
        }
        // A cyan clock animation is ambiguous. Require sharp controls at BOTH lower
        // corners and a clear central board; neither clock nor portraits alone suffice.
        if (!rawShopPositive && exitClear && portraits.matchedSlots >= cfg.minMatchedPortraits) {
            float[] m = cfg.roiModal;
            float modal = sampleDarkRatio(buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
                centerOriginX + m[0]*baseScale, centerOriginY + m[1]*baseScale,
                centerOriginX + m[2]*baseScale, centerOriginY + m[3]*baseScale, 40, 14, cfg.scrimDarkLumMax);
            if (modal >= cfg.modalDarkMax) return veto("modal_center", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
            float[] paper = cfg.roiPaper;
            int pale = 0;
            for (int y = 0; y < 18; y++) for (int x = 0; x < 28; x++) {
                int px = (int)(centerOriginX + (paper[0] + (paper[2]-paper[0])*(x+0.5f)/28)*baseScale);
                int py = (int)(centerOriginY + (paper[1] + (paper[3]-paper[1])*(y+0.5f)/18)*baseScale);
                if (px < 0 || px >= w || py < 0 || py >= h) continue;
                int off = py*rowStride + px*pixelStride;
                if (off < 0 || off + 2 >= safeLimit) continue;
                int r = buf.get(off+rOff)&255, g = buf.get(off+1)&255, b = buf.get(off+bOff)&255;
                if ((r+g+b)/3 >= cfg.paperMin && Math.max(r,Math.max(g,b))-Math.min(r,Math.min(g,b)) < cfg.paperSat) pale++;
            }
            if (!combat && pale >= 28*18*cfg.paperRatio) return veto("modal_light", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
            if (clock.loading) {
                boardChromeOk = modal < cfg.scrimCenterDarkMin;
                for (float[] area : new float[][]{cfg.roiExchange, cfg.roiReserve}) {
                    float origin = area == cfg.roiExchange ? effLeft : w - effRight - 1920f*baseScale;
                    float density = sampleEdgeDensity(buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
                        origin + area[0]*baseScale, h - (1080f-area[1])*baseScale,
                        origin + area[2]*baseScale, h - (1080f-area[3])*baseScale, 40, 20, edgeStep, cfg.blurEdgeGradThreshold);
                    if (density < cfg.combatEdgeMin) boardChromeOk = false;
                    if (area == cfg.roiExchange) {
                        float glyphs = 1f - sampleDarkRatio(buf, safeLimit, w, h, rowStride, pixelStride, rOff, bOff,
                            origin + area[0]*baseScale, h - (1080f-area[1])*baseScale,
                            origin + area[2]*baseScale, h - (1080f-area[3])*baseScale, 48, 32, cfg.hpWhiteLumMin);
                        if (glyphs < cfg.hpWhiteRatioMin) boardChromeOk = false;
                    }
                }
            }
        }
        boolean clockGateOk = combat || !cfg.requireActiveClock || boardChromeOk;
        boolean boardOpenOk = centerDark < cfg.boardCenterDarkMax && lowerDark < cfg.boardLowerDarkMax;
        boolean portraitsOk = portraits.matchedSlots >= cfg.minMatchedPortraits;
        boolean detail = texture == OverlayTextures.Match.DETAIL || thinCyanText(buf, safeLimit, w, h, rowStride, pixelStride,
                effLeft, baseScale, rOff, bOff);
        if (!detail && !exitClear && portraits.matchedSlots == 0 && !rawShopPositive
                && !clock.active && !selector) {
            return veto("no_hud", topEdge, botEdge, centerDark, lowerDark, exitCrimson, clock.skyCyan);
        }
        boolean leftAllowed = !detail && portraitsOk && clockGateOk && boardOpenOk;

        String leftReason;
        if (detail) {
            leftReason = "detail";
        } else if (leftAllowed) {
            leftReason = "ok";
        } else if (!portraitsOk) {
            leftReason = "no_portraits(" + portraits.matchedSlots + ")";
        } else if (!boardOpenOk) {
            leftReason = "board_occluded";
        } else {
            leftReason = clock.loading ? "clock_loading" : "no_board_chrome";
        }

        boolean teammateOverviewLikely = !leftAllowed && rawShopPositive && (centerDark >= cfg.boardCenterDarkMax || lowerDark >= cfg.boardLowerDarkMax);
        boolean shopAllowed = rawShopPositive && (!teammateOverviewLikely || cfg.allowShopDuringTeammateOverview);
        // 插画收起键只补显隐，不参与弹窗、左栏或坐标学习。旧网格有解时不再核对候选。
        if (shop.anchor == null && boardOpenOk && !popup && shop.illustratedRows != null) {
            for (IntSupplier row : shop.illustratedRows) {
                int paid = row.getAsInt();
                if (paid < 4) continue;
                shopAllowed = true;
                shop.controls = true;
                shop.matchedSlots = paid;
                break;
            }
        }
        String shopReason = shopAllowed ? "ok"
            : (!shop.controls ? "no_controls"
                : (shop.matchedSlots < cfg.shopMinSlots ? "few_slots(" + shop.matchedSlots + ")" : "overview_disallowed"));

        return new FrameVerdict(
            leftAllowed,
            shopAllowed,
            false,
            "",
            leftReason,
            shopReason,
            portraits.matchedSlots,
            shop.matchedSlots,
            shop.controls,
            shop.alignedPrices,
            exitClear,
            clock.active,
            clock.loading,
            teammateOverviewLikely,
            topEdge,
            botEdge,
            centerDark,
            lowerDark,
            exitCrimson,
            clock.skyCyan,
            leftAllowed ? portraits.anchor : null,
            shopAllowed ? shop.anchor : null
        );
    }

    private static int rgbSum(ByteBuffer buf, int i) {
        return (buf.get(i)&255) + (buf.get(i+1)&255) + (buf.get(i+2)&255);
    }

    private static int rgbOffset(int px, int py, int w, int h, int stride, int pixel, int safeLimit) {
        if (px < 0 || px >= w || py < 0 || py >= h) return -1;
        long off = (long) py * stride + (long) px * pixel;
        return off < 0 || off + 2 >= safeLimit ? -1 : (int) off;
    }

    // 在与 PC 一致的 384x216 参考网格上，逐列核对亮带上、下两条暗边。
    private static boolean settlementBanner(ByteBuffer buf, int safeLimit, int w, int h, int stride, int pixel,
            int rOff, int bOff, float ox, float oy, float scale) {
        int columns = 0, pale = 0, reward = 0;
        for (int x = 201; x < 260; x++) {
            int px = Math.round(ox + x*5*scale);
            int above = 0, below = 0;
            for (int y = 92; y < 126; y++) {
                int off = rgbOffset(px, Math.round(oy + y*5*scale), w, h, stride, pixel, safeLimit);
                if (off < 0) return false;
                int sum = rgbSum(buf, off);
                if (sum >= 420) {
                    int r = buf.get(off+rOff)&255, g = buf.get(off+1)&255, b = buf.get(off+bOff)&255;
                    if (Math.max(r,Math.max(g,b))-Math.min(r,Math.min(g,b)) < 48) pale++;
                    if (r-b > 35 && g-b > 25 && r > 150) reward++;
                }
                if (y < 97 || y >= 121) {
                    int otherY = y < 97 ? y - 12 : y + 11;
                    int other = rgbOffset(px, Math.round(oy + otherY*5*scale), w, h, stride, pixel, safeLimit);
                    if (other < 0) return false;
                    if (y < 97) above += sum - rgbSum(buf, other);
                    else below += sum - rgbSum(buf, other);
                }
            }
            if (above > 35*15 && below > 35*15) columns++;
        }
        // 回合奖励也使用同一张横幅，右侧另有黄色奖励格。
        return columns*100 >= 59*55 && pale*100 >= 59*34*55 && reward*100 < 59*34*8;
    }

    // 队友总览也有大片暗底，确认框还需中央文字或图标横跨多列。
    private static boolean shopPopup(ByteBuffer buf, int safeLimit, int w, int h, int stride, int pixel, float ox, float oy, float scale,
            OverlayVisibilityRules cfg) {
        int dark = 0, ink = 0;
        float[] m = cfg.roiModal;
        for (int x = 0; x < 77; x++) {
            int px = Math.round(ox + (m[0] + (x+0.5f)*(m[2]-m[0])/77)*scale);
            boolean text = false;
            for (int y = 0; y < 19; y++) {
                int py = Math.round(oy + (m[1] + (y+0.5f)*(m[3]-m[1])/19)*scale);
                int off = rgbOffset(px, py, w, h, stride, pixel, safeLimit);
                if (off < 0) return false;
                int sum = rgbSum(buf, off);
                if (sum < 3*cfg.scrimDarkLumMax) dark++;
                if (sum > 360) text = true;
            }
            if (text) ink++;
        }
        return dark >= 77*19*cfg.modalDarkMax && ink >= 12;
    }

    private static boolean thinCyanText(ByteBuffer buf, int safeLimit, int w, int h, int stride, int pixel, int left, float scale,
            int rOff, int bOff) {
        int dark = 0, cyan = 0, cores = 0;
        int[] heights = new int[80];
        for (int y = 150; y < 185; y++) {
            int py = Math.round(h - (216-y)*5*scale), run = 0;
            for (int x = 0; x < heights.length; x++) {
                int i = rgbOffset(left + Math.round((x+7)*5*scale), py, w, h, stride, pixel, safeLimit);
                if (i < 0) return false;
                int r = buf.get(i+rOff)&255, g = buf.get(i+1)&255, b = buf.get(i+bOff)&255;
                if (r+g+b < 150) dark++;
                boolean hit = b >= 145 && b-r > 80 && g-r > 40;
                if (hit) cyan++;
                // 统计 5x5 实心内核，排除雪地蓝冰。
                heights[x] = hit ? heights[x]+1 : 0;
                run = heights[x] >= 5 ? run+1 : 0;
                if (run >= 5) cores++;
            }
        }
        return dark >= 700 && cyan >= 196 && cores*8 < cyan;
    }

    private static FrameVerdict veto(
        String reason,
        float topEdge,
        float botEdge,
        float centerDark,
        float lowerDark,
        float exitCrimson,
        float clockSky
    ) {
        return new FrameVerdict(
            false, false, true, reason, "global_veto:" + reason, "global_veto:" + reason,
            0, 0, false, false, false, false, false, false,
            topEdge, botEdge, centerDark, lowerDark, exitCrimson, clockSky, null, null
        );
    }

    private static int measureBlackBarLeft(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int maxInset, int rOff, int bOff
    ) {
        int blackLeft = 0;
        for (int x = 0; x < maxInset; x++) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off + rOff) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + bOff) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackLeft = x + 1;
            else break;
        }
        return blackLeft;
    }

    private static int measureBlackBarRight(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int maxInset, int rOff, int bOff
    ) {
        int blackRight = 0;
        for (int x = w - 1; x >= w - maxInset; x--) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off + rOff) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + bOff) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackRight = w - x;
            else break;
        }
        return blackRight;
    }

    private static float sampleNonBlackRatio(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int rOff, int bOff,
        float x0, float y0, float x1, float y1, int nx, int ny, int minChannel
    ) {
        int hit = 0, total = 0;
        float dx = x1 - x0, dy = y1 - y0;
        if (dx <= 1f || dy <= 1f) return 0f;
        for (int iy = 0; iy < ny; iy++) {
            int py = clampIndex(Math.round(y0 + dy * (iy + 0.5f) / ny), h);
            int rowOff = py * rowStride;
            for (int ix = 0; ix < nx; ix++) {
                int px = clampIndex(Math.round(x0 + dx * (ix + 0.5f) / nx), w);
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off + rOff) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + bOff) & 0xff;
                if (r > minChannel || g > minChannel || b > minChannel) hit++;
                total++;
            }
        }
        return total > 0 ? (hit / (float) total) : 0f;
    }

    private static float sampleEdgeDensity(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int rOff, int bOff,
        float x0, float y0, float x1, float y1, int nx, int ny, int step, int gradThreshold
    ) {
        int sharp = 0, total = 0;
        float dx = x1 - x0, dy = y1 - y0;
        if (dx <= step || dy <= step) return 0f;
        for (int iy = 0; iy < ny; iy++) {
            int py = Math.round(y0 + dy * (iy + 0.5f) / ny);
            if (py < 0 || py + step >= h) continue;
            int rowOff = py * rowStride;
            int rowOffY = (py + step) * rowStride;
            for (int ix = 0; ix < nx; ix++) {
                int px = Math.round(x0 + dx * (ix + 0.5f) / nx);
                if (px < 0 || px + step >= w) continue;
                int o0 = rowOff + px * pixelStride;
                int ox = rowOff + (px + step) * pixelStride;
                int oy = rowOffY + px * pixelStride;
                if (o0 + 2 >= limit || ox + 2 >= limit || oy + 2 >= limit) continue;
                int l0 = lum255(buf, o0, rOff, bOff);
                int lx = lum255(buf, ox, rOff, bOff);
                int ly = lum255(buf, oy, rOff, bOff);
                if (Math.abs(lx - l0) + Math.abs(ly - l0) >= gradThreshold) sharp++;
                total++;
            }
        }
        return total > 0 ? (sharp / (float) total) : 0f;
    }

    private static float sampleDarkRatio(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int rOff, int bOff,
        float x0, float y0, float x1, float y1, int nx, int ny, int maxLum
    ) {
        int dark = 0, total = 0;
        float dx = x1 - x0, dy = y1 - y0;
        if (dx <= 1f || dy <= 1f) return 0f;
        for (int iy = 0; iy < ny; iy++) {
            int py = clampIndex(Math.round(y0 + dy * (iy + 0.5f) / ny), h);
            int rowOff = py * rowStride;
            for (int ix = 0; ix < nx; ix++) {
                int px = clampIndex(Math.round(x0 + dx * (ix + 0.5f) / nx), w);
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                if (lum255(buf, off, rOff, bOff) < maxLum) dark++;
                total++;
            }
        }
        return total > 0 ? (dark / (float) total) : 0f;
    }

    private static float sampleCrimsonExitRatio(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int rOff, int bOff,
        float x0, float y0, float x1, float y1, int nx, int ny
    ) {
        int hit = 0, total = 0;
        float dx = x1 - x0, dy = y1 - y0;
        if (dx <= 1f || dy <= 1f) return 0f;
        for (int iy = 0; iy < ny; iy++) {
            int py = Math.round(y0 + dy * (iy + 0.5f) / ny);
            if (py < 0 || py >= h) continue;
            int rowOff = py * rowStride;
            for (int ix = 0; ix < nx; ix++) {
                int px = Math.round(x0 + dx * (ix + 0.5f) / nx);
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off + rOff) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + bOff) & 0xff;
                if (AndroidOverlayGeometry.isCrimsonExitPixel(r, g, b)) hit++;
                total++;
            }
        }
        return total > 0 ? (hit / (float) total) : 0f;
    }

    private static ClockResult evaluateClock(
        ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int rOff, int bOff,
        int[] rightCandidates, int maxInset, OverlayVisibilityRules cfg
    ) {
        ClockResult best = new ClockResult();
        float bestSky = 0f;
        for (int candR : rightCandidates) {
            if (candR < 0 || candR > maxInset) continue;
            float sc = Math.min(Math.max(1, w - candR * 2) / 1920f, h / 1080f);
            float rightEdge = w - candR;
            float x0 = rightEdge - cfg.roiClockFromRight[0] * sc;
            float y0 = cfg.roiClockFromRight[1] * sc;
            float x1 = rightEdge - cfg.roiClockFromRight[2] * sc;
            float y1 = cfg.roiClockFromRight[3] * sc;
            if (x1 <= x0 + 2f || y1 <= y0 + 2f) continue;

            int white = 0, digitBlue = 0, amber = 0, skyCyan = 0, total = 0;
            final int nx = 20, ny = 14;
            for (int iy = 0; iy < ny; iy++) {
                int py = Math.round(y0 + (y1 - y0) * (iy + 0.5f) / ny);
                if (py < 0 || py >= h) continue;
                int rowOff = py * rowStride;
                for (int ix = 0; ix < nx; ix++) {
                    int px = Math.round(x0 + (x1 - x0) * (ix + 0.5f) / nx);
                    if (px < 0 || px >= w) continue;
                    int off = rowOff + px * pixelStride;
                    if (off + 2 >= limit) continue;
                    int r = buf.get(off + rOff) & 0xff;
                    int g = buf.get(off + 1) & 0xff;
                    int b = buf.get(off + bOff) & 0xff;
                    if (r > 175 && g > 175 && b > 175) white++;
                    if (b > 85 && r < 90 && (b - r) > 25) digitBlue++;
                    if (r > 170 && g > 120 && b < 80) amber++;
                    if (b > 165 && g > 130 && r < 105 && (b - r) > 70) skyCyan++;
                    total++;
                }
            }
            if (total < 40) continue;
            float wf = white / (float) total;
            float df = digitBlue / (float) total;
            float af = amber / (float) total;
            float sf = skyCyan / (float) total;
            if (sf > bestSky) bestSky = sf;
            if (sf >= cfg.clockSkyCyanMax && wf >= 0.25f) {
                best.loading = true;
            }
            boolean isActive = sf < cfg.clockSkyCyanMax
                && ((wf >= cfg.clockWhiteMin && df >= cfg.clockDigitBlueMin) || af >= cfg.clockAmberMin);
            if (isActive) {
                best.active = true;
                best.loading = false;
                best.skyCyan = sf;
                return best;
            }
        }
        best.skyCyan = bestSky;
        return best;
    }

    private static boolean isShopGold(int r, int g, int b) {
        return r > 155 && g >= 85 && g <= 235 && b < 110 && (r - b) > 75;
    }

    private static boolean ownCombatSelector(ByteBuffer buf, int limit, int w, int h, int stride, int pixel,
                                             float centerX, float sc, OverlayVisibilityRules cfg) {
        if (sc <= 0 || w < 400 * sc || h < 210 * sc) return false;
        int dark = 0, label = 0, arrow = 0;
        for (int y = 132; y <= 180; y += 3) {
            int row = (h - Math.round(y * sc)) * stride;
            for (int x = -60; x <= 340; x += 3) {
                if (x > 60 && x < 276) continue;
                int px = Math.round(centerX + x * sc);
                if (px < 0 || px >= w) return false;
                int i = row + px * pixel;
                if (i < 0 || i + 2 >= limit) return false;
                int v = (buf.get(i)&255) + (buf.get(i+1)&255) + (buf.get(i+2)&255);
                if (x <= 60 && v < 225) dark++;
                if (v > 600) {
                    if (Math.abs(x) <= 30) label++;
                    if (x >= 276) arrow++;
                }
            }
        }
        return dark >= cfg.selectorDark && label >= cfg.selectorLabel && arrow >= cfg.selectorArrow;
    }

    // 同一帧复用采样器。只在钱包和收起键都命中后检查格头及 LEVEL。
    private static final class ShopRegion {
        final ByteBuffer pixels;
        final int w, h, stride, pixel, red, blue;
        int dark, bright, gold, grey, cyan, navy, mid, min, max;
        float mean, saturation, variance;

        ShopRegion(ByteBuffer pixels, int w, int h, int stride, int pixel, int red, int blue) {
            this.pixels = pixels;
            this.w = w;
            this.h = h;
            this.stride = stride;
            this.pixel = pixel;
            this.red = red;
            this.blue = blue;
        }

        void sample(float x, float y, float width, float height, int nx, int ny) {
            dark = bright = gold = grey = cyan = navy = mid = max = 0;
            min = 255;
            int sum = 0, squares = 0, sat = 0;
            for (int row = 0; row < ny; row++) {
                int py = Math.round(y + (row + .5f) * height / ny);
                if (py < 0 || py >= h) continue;
                for (int col = 0; col < nx; col++) {
                    int px = Math.round(x + (col + .5f) * width / nx);
                    if (px < 0 || px >= w) continue;
                    int at = py * stride + px * pixel;
                    int r = pixels.get(at + red) & 255, g = pixels.get(at + 1) & 255, b = pixels.get(at + blue) & 255;
                    int lum = (77 * r + 150 * g + 29 * b) >> 8;
                    int spread = Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b));
                    sum += lum;
                    squares += lum * lum;
                    sat += spread;
                    min = Math.min(min, lum);
                    max = Math.max(max, lum);
                    if (lum < 48) dark++;
                    if (lum >= 48 && lum < 240) mid++;
                    if (lum > 145 && spread < 30) bright++;
                    if (spread <= 36) grey++;
                    if (isShopGold(r, g, b)) gold++;
                    if (g > 115 && g - r > 35 && b - r > 20) cyan++;
                    if (r < 72 && g < 92 && b >= 40 && b <= 160 && b - r > 10) navy++;
                }
            }
            float n = nx * ny;
            mean = sum / n;
            saturation = sat / n;
            variance = squares / n - mean * mean;
        }

        boolean level(float x, float y, float sc, float pitch, float height, int left, int contrast, int knownSlots) {
            for (int slots = knownSlots == 0 ? 4 : knownSlots; slots <= (knownSlots == 0 ? 6 : knownSlots); slots++) {
                float start = Math.max(left + 6, x - (slots - 1) * pitch - 160 * sc) + 24 * sc;
                sample(start, y + .22f * height, 102 * sc, .42f * height, 12, 10);
                if (bright < 27 || saturation > 34 || min > 80 || max < 160 || variance < 400) continue;
                float upper = mean;
                sample(start, y + .70f * height, 102 * sc, .23f * height, 10, 6);
                if (saturation <= 34 && mean >= 36 && mean <= 175 && upper - mean >= contrast) return true;
            }
            return false;
        }

        // 常规候选按全排边缘打分；插画候选只核对同槽已有付费双角的卡边。
        int gridEdges(float x, float y, float sc, float pitch, int slotMask) {
            int edges = 0;
            int pad = Math.max(1, Math.round(sc * 2));
            for (int slot = 0; slotMask != 0; slot++, slotMask >>>= 1) {
                if ((slotMask & 1) == 0) continue;
                int border = Math.round(x - slot * pitch);
                if (border < pad || border + pad * 2 >= w) continue;
                int hits = 0;
                for (int dy = 85; dy <= 205; dy += 30) {
                    int row = Math.round(y + dy * sc);
                    if (row < 0 || row >= h) continue;
                    int at = row * stride + border * pixel + 1;
                    int inner = pixels.get(at + pad * pixel) & 255;
                    if (Math.abs((pixels.get(at - pad * pixel) & 255) - inner) >= 30
                            && Math.abs((pixels.get(at + pad * 2 * pixel) & 255) - inner) <= 20) hits++;
                }
                if (hits >= 4) edges++;
            }
            return edges >= 3 ? edges : 0;
        }
    }

    private static ShopAnchorResult evaluateShopAnchors(
        ByteBuffer buf, int limit, int w, int h, int stride, int pixelStride, int rOff, int bOff,
        int blackLeft, int blackRight, int effLeft, int[] rightCandidates, int maxInset, int knownSlots, OverlayVisibilityRules cfg
    ) {
        ShopAnchorResult res = new ShopAnchorResult();
        ShopRegion region = new ShopRegion(buf, w, h, stride, pixelStride, rOff, bOff);
        int bestScore = 0;
        // Protocol slot zero is the rightmost card. Unknown widths may decide
        // occlusion from the four shared slots but must not learn a position.
        int slots = knownSlots == 0 ? 4 : knownSlots;
        int natural = AndroidOverlayGeometry.resolveHorizontalInset(w, h, 0, 0, -1);
        int slack = Math.max(2, Math.round(w * .012f));
        int preferred = rightCandidates[0];
        if (preferred <= slack) preferred = Math.max(blackRight, natural);
        for (int right : rightCandidates) {
            if (right < 0 || right > maxInset) continue;
            boolean trusted = Math.abs(preferred - right) <= slack;
            int left = blackLeft == 0 && blackRight == 0 && effLeft == right ? effLeft : blackLeft;
            float base = Math.min(Math.max(1, w - left - right) / 1920f, h / 1080f);
            if (base <= 0f) continue;
            for (int pct = 100; pct >= 90; pct--) {
                float k = pct / 90f, sc = base * k, anchor = (k - 1f) * base;
                float x = AndroidOverlayGeometry.lastShopX(w - right, sc, anchor);
                float pitch = AndroidOverlayGeometry.shopPitch(sc, anchor);
                float y = h - 272f * sc - 36f * anchor;
                int gold = 0, dark = 0, bright = 0, grey = 0;
                for (int iy = 0; iy < 8; iy++) {
                    for (int ix = 0; ix < 18; ix++) {
                        int px = Math.round(x + (228f + (ix + 0.5f) * 10f) * sc);
                        int py = Math.round(y + (iy + 0.5f) * 5f * sc);
                        if (px >= 0 && px < w && py >= 0 && py < h) {
                            int at = py * stride + px * pixelStride;
                            if (at + 2 < limit) {
                                int r = buf.get(at + rOff) & 0xff;
                                int g = buf.get(at + 1) & 0xff;
                                int b = buf.get(at + bOff) & 0xff;
                                if (isShopGold(r, g, b)) gold++;
                                if (r + g + b < 150) dark++;
                            }
                        }
                        int py2 = Math.round(h - (78f - (iy + 0.5f) * 5.7f) * sc);
                        if (px >= 0 && px < w && py2 >= 0 && py2 < h) {
                            int at2 = py2 * stride + px * pixelStride;
                            if (at2 + 2 < limit) {
                                int r = buf.get(at2 + rOff) & 0xff;
                                int g = buf.get(at2 + 1) & 0xff;
                                int b = buf.get(at2 + bOff) & 0xff;
                                int maxC = Math.max(r, Math.max(g, b));
                                int minC = Math.min(r, Math.min(g, b));
                                if (maxC - minC <= 36) {
                                    grey++;
                                    if (r + g + b > 450) bright++;
                                }
                            }
                        }
                    }
                }
                if (gold < cfg.walletGoldMin || dark < cfg.walletDarkMin
                        || bright < cfg.collapseBrightMin || bright > cfg.collapseBrightMax) continue;
                // Illustrated collapse buttons are not neutral grey. Require a strong wallet
                // and multiple independent card headers before accepting that variant.
                boolean illustrated = grey < cfg.collapseGreyMin;
                if (illustrated && (grey * 4 < cfg.collapseGreyMin * 3 || gold < cfg.walletGoldMin * 4)) continue;

                boolean level = region.level(x, y, sc, pitch, 262 * sc + 36 * anchor, left, cfg.levelContrastMin, knownSlots);
                int visSlots = 0, keyed = 0, prices = 0, free = 0, strongSlots = 0, paidMask = 0;
                for (int slot = 0; slot < slots; slot++) {
                    float cx = x - slot * pitch;
                    // V3.1 双角配对；免费青色 0 缺左上阶数时须另有卡头或升级按钮。
                    region.sample(cx + (cfg.priceOffsetV31 - 12) * sc, y, 24 * sc, 24 * sc, 8, 8);
                    boolean badge = (region.gold >= 4 && region.dark >= 13)
                            || (region.min < 85 && region.max >= 160 && region.grey >= 36);
                    region.sample(cx + (cfg.priceOffsetV31 - 15) * sc, y + 7 * sc, 22 * sc, 22 * sc, 11, 11);
                    boolean zero = region.cyan >= cfg.freeCyan && region.dark >= cfg.freeDark;
                    region.sample(cx + 4 * sc, y + 5 * sc, 42 * sc, 32 * sc, 8, 8);
                    boolean corner = region.dark >= 10 && region.max >= 150;
                    boolean paired = (badge || zero) && corner;
                    if (paired) keyed++;
                    if (illustrated && paired && !zero) paidMask |= 1 << slot;
                    region.sample(cx + 93 * sc, y + 7 * sc, 24 * sc, 24 * sc, 8, 8);
                    if (region.gold >= 4 && region.dark >= 32) prices++;
                    region.sample(cx + 23 * sc, y + 22.5f * sc, 36 * sc, 42 * sc, 6, 6);
                    boolean tier = region.dark >= cfg.cardTierDarkMin;
                    boolean freeCard = zero && (corner || tier || level);
                    if (freeCard) free++;
                    boolean darkHeader = region.dark >= 27;
                    float header = region.mean;
                    region.sample(cx + 30 * sc, y + 77 * sc, 144 * sc, 108 * sc, 6, 6);
                    boolean empty = tier && region.navy >= cfg.emptySlotNavyMin && region.mean <= 78;
                    boolean live = tier && region.mid >= cfg.cardMidInteriorMin;
                    if ((empty && region.navy >= 32) || (live && darkHeader && region.mean - header >= 45)) strongSlots++;
                    if (paired || freeCard || empty || live) visSlots++;
                }
                if (illustrated && free < 3) {
                    if (knownSlots >= 4 && res.anchor == null && Integer.bitCount(paidMask) >= 4) {
                        if (res.illustratedRows == null) res.illustratedRows = new ArrayList<>();
                        int mask = paidMask;
                        res.illustratedRows.add(() -> region.gridEdges(x, y, sc, pitch, mask));
                    }
                    continue;
                }
                res.controls = true;
                if (visSlots < cfg.shopMinSlots) {
                    // Partial evidence may delay a hide. It must never open or move the shelf.
                    if (trusted && res.anchor == null && (strongSlots > 0 || keyed > 0 || free > 0))
                        res.matchedSlots = Math.max(res.matchedSlots, visSlots);
                    continue;
                }
                boolean aligned = keyed >= 3 || prices >= 3 || free >= 3;
                // 错位的右边缘也能扫到钱包、收起键和三块地砖。每个候选必须独立自证。
                // 无价格或买空时，只认整排四格重复的深色格头与亮卡身 / 深蓝空槽。
                boolean structured = strongSlots >= 4 || keyed >= 3 || (aligned && level);
                if (!structured && !(trusted && (aligned || level))) continue;
                int score = (trusted ? 2000 : 0) + (aligned ? 800 : 0) + (level ? 400 : 0)
                        + visSlots * 100 + keyed * 50 + Math.min(gold, 24) + Math.min(bright, 24)
                        + region.gridEdges(x, y, sc, pitch, (1 << slots) - 1) * 72;
                if (score > bestScore) {
                    bestScore = score;
                    res.matchedSlots = visSlots;
                    res.alignedPrices = aligned;
                    res.anchor = new AndroidOverlayGeometry.HorizontalInsets(left, right, pct, left);
                }
            }
        }
        return res;
    }

    private static boolean portraitEdge(
        ByteBuffer buf, int limit, int stride, int pixelStride, int rOff, int bOff, int x, int y, int dx, int dy
    ) {
        int p = y * stride + x * pixelStride;
        int q = p + dy * stride + dx * pixelStride;
        if (p < 0 || p + 2 >= limit || q < 0 || q + 2 >= limit) return false;
        int r = buf.get(p + rOff) & 0xff;
        int g = buf.get(p + 1) & 0xff;
        int b = buf.get(p + bOff) & 0xff;
        int lo = Math.min(r, Math.min(g, b));
        if (lo < 155 || Math.max(r, Math.max(g, b)) - lo > 38) return false;
        int qr = buf.get(q + rOff) & 0xff;
        int qg = buf.get(q + 1) & 0xff;
        int qb = buf.get(q + bOff) & 0xff;
        return (qr + qg + qb) < 3 * (lo - 38);
    }

    private static PortraitResult evaluatePortraitAnchors(
        ByteBuffer buf, int limit, int w, int h, int stride, int pixelStride, int rOff, int bOff,
        int blackLeft, int blackRight, int naturalInset, int cutLeft, int cutRight,
        int effLeft, int effRight, int expectedUiScalePct, int maxInset, boolean strongUi, OverlayVisibilityRules cfg
    ) {
        PortraitResult result = new PortraitResult();
        int slack = Math.max(5, Math.round(w * 0.012f));

        // Pass 1: Strict 3-sided white square portrait scan (exact scale & origin discovery, KO-safe)
        double unit = Math.min(w / 1920.0, h / 1080.0);
        int gap = Math.max(2, (int) Math.round((strongUi ? 4 : 3) * unit));
        int tol = Math.max(2, (int) Math.round((strongUi ? 7 : 4) * unit));
        int step = Math.max(2, (int) Math.round(8 * unit));
        int endX = Math.min(w - gap - 1, (int) Math.round(w * 0.14 + 42 * unit));
        int bestQuality = 0;
        int bestEdgeMatches = 0;
        AndroidOverlayGeometry.HorizontalInsets bestEdgeAnchor = null;

        for (int x = Math.max(gap, (int) (14 * unit)); x <= endX; x++) {
            int votes = 0;
            int yStart = Math.max(0, (int) (h * 0.5 - 270 * unit));
            int yEnd = Math.min(h, (int) (h * 0.5 + 148 * unit));
            for (int y = yStart; y < yEnd; y += step) {
                if (portraitEdge(buf, limit, stride, pixelStride, rOff, bOff, x, y, -gap, 0)) votes++;
            }
            if (votes < 9) continue;
            for (int pct = 100; pct >= 90; pct--) {
                int origin = Math.max(0, (int) Math.round(x - 34.5 * unit * pct / 100.0));
                int right = AndroidOverlayGeometry.resolveVisualRight(origin, blackLeft, blackRight, maxInset, cutLeft, cutRight, slack);
                double sc = Math.min((w - origin - right) / 1920.0, unit) * pct / 100.0;
                origin = Math.max(0, (int) Math.round(x - 34.5 * sc));
                if (origin <= Math.max(2, 4 * unit)) origin = 0;
                if (origin > maxInset || sc <= 0) continue;
                int side = (int) Math.round(106.8 * sc);
                if (x + side + tol + gap >= w) continue;
                for (int count = 4; count >= 3; count--) {
                    int matches = 0, quality = 0;
                    for (int i = 0; i < count; i++) {
                        int top = (int) Math.round(h * 0.5 + (207.5 + (i + (4 - count) * 0.5) * 126.4 - 540.0) * sc);
                        if (top - gap - tol < 0 || top + side + tol + gap >= h) continue;
                        int vertical = 0, horizontal = 0, opposite = 0, topError = tol, sideError = tol;
                        for (int j = 1; j <= 9; j++) {
                            int pos = j * side / 10;
                            if (portraitEdge(buf, limit, stride, pixelStride, rOff, bOff, x, top + pos, -gap, 0)) vertical++;
                        }
                        if (vertical < 5) continue;
                        for (int d = -tol; d <= tol; d++) {
                            int row = 0, col = 0;
                            for (int j = 1; j <= 9; j++) {
                                int pos = j * side / 10;
                                if (portraitEdge(buf, limit, stride, pixelStride, rOff, bOff, x + pos, top + d, 0, -gap)) row++;
                                if (portraitEdge(buf, limit, stride, pixelStride, rOff, bOff, x + side + d, top + pos, gap, 0)) col++;
                            }
                            if (row > horizontal || (row == horizontal && Math.abs(d) < topError)) topError = Math.abs(d);
                            if (col > opposite || (col == opposite && Math.abs(d + 1) < sideError)) sideError = Math.abs(d + 1);
                            horizontal = Math.max(horizontal, row);
                            opposite = Math.max(opposite, col);
                        }
                        if (horizontal >= 5 && opposite >= 4) {
                            matches++;
                            quality += 16 * (vertical + horizontal + opposite) - 3 * topError - sideError;
                        }
                    }
                    if (pct % 5 == 0) quality++;
                    if (matches >= 2 && quality > bestQuality && origin + slack >= blackLeft) {
                        bestQuality = quality;
                        bestEdgeMatches = matches;
                        bestEdgeAnchor = AndroidOverlayGeometry.visualInsets(origin, pct, blackLeft, blackRight,
                                maxInset, cutLeft, cutRight, slack);
                    }
                }
            }
        }
        result.matchedSlots = bestEdgeMatches;
        result.anchor = bestEdgeAnchor;

        // Pass 2: HP-bar + contrasted outer rim scan (resilient when colored PRTS overlay/wireframe sits on portrait border)
        int[] originCandidates = uniqueInts(
            bestEdgeAnchor != null ? bestEdgeAnchor.leftInset : -1,
            effLeft, blackLeft, 0, cutLeft, naturalInset, strongUi ? (int)Math.round(5*unit) : -1
        );
        // Fine sampling is only safe with an independent combat or shelf anchor. Detail panels
        // otherwise produce incidental pairs of HP-like patterns at nearby scales.
        int edgeScale = bestEdgeAnchor == null ? -1 : bestEdgeAnchor.uiScale;
        int[] scaleCandidates = strongUi
                ? new int[]{expectedUiScalePct, edgeScale, 100, 98, 97, 95, 94, 93, 90}
                : uniqueInts(edgeScale, expectedUiScalePct >= 90 && expectedUiScalePct <= 100 ? expectedUiScalePct : -1,
                        100, 98, 95, 93, 90);
        int bestHpMatches = 0;
        for (int origin : originCandidates) {
            if (origin < 0 || origin > maxInset) continue;
            float baseSc = Math.min(Math.max(1, w - origin - Math.max(0, Math.min(maxInset, effRight))) / 1920f, h / 1080f);
            if (baseSc <= 0f) continue;
            int tested = 0;
            for (int pct : scaleCandidates) {
                if (pct < 90 || pct > 100 || (tested & (1 << (pct-90))) != 0) continue;
                tested |= 1 << (pct-90);
                float sc = baseSc * (pct / 100f);
                for (int count = 4; count >= 3; count--) {
                    int hits = 0;
                    for (int i = 0; i < count; i++) {
                        float slotTop = h * 0.5f + (207.0f + (i + (4 - count) * 0.5f) * 126.2f - 540.0f) * sc;
                        if (slotTop < 0f || slotTop + 110f * sc >= h) continue;
                        if (matchesPortraitHpAndRim(buf, limit, w, h, stride, pixelStride, rOff, bOff, origin, slotTop, sc, cfg)) {
                            hits++;
                        }
                    }
                    if (hits > bestHpMatches) {
                        bestHpMatches = hits;
                    }
                }
            }
        }
        if (bestHpMatches > result.matchedSlots) {
            result.matchedSlots = bestHpMatches;
        }
        return result;
    }

    private static boolean matchesPortraitHpAndRim(
        ByteBuffer buf, int limit, int w, int h, int stride, int pixelStride, int rOff, int bOff,
        int origin, float slotTop, float sc, OverlayVisibilityRules cfg
    ) {
        // 1. Bottom HP bar inside portrait: x = origin + 36..138*sc, y = slotTop + 84..109*sc
        float hx0 = origin + 36f * sc;
        float hx1 = origin + 138f * sc;
        float hy0 = slotTop + 84f * sc;
        float hy1 = slotTop + 109f * sc;
        final int nx = 20, ny = 8;
        int dark = 0, white = 0, blue = 0, total = 0;
        for (int iy = 0; iy < ny; iy++) {
            int py = Math.round(hy0 + (hy1 - hy0) * (iy + 0.5f) / ny);
            if (py < 0 || py >= h) continue;
            int rowOff = py * stride;
            for (int ix = 0; ix < nx; ix++) {
                int px = Math.round(hx0 + (hx1 - hx0) * (ix + 0.5f) / nx);
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off + rOff) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + bOff) & 0xff;
                int lum = (77 * r + 150 * g + 29 * b) >> 8;
                int sat = Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b));
                if (lum < cfg.hpDarkLumMax) dark++;
                if (lum > cfg.hpWhiteLumMin && sat < cfg.hpWhiteSatMax) white++;
                if (b > cfg.hpBlueMin && (b - r) > cfg.hpBlueDiffMin && g > cfg.hpBlueGreenMin) blue++;
                total++;
            }
        }
        if (total < 60) return false;
        if ((dark / (float) total) < cfg.hpDarkRatioMin
                || (white / (float) total) < cfg.hpWhiteRatioMin
                || (blue / (float) total) < cfg.hpBlueRatioMin) {
            return false;
        }

        // 2. Contrasted outer rim (left rim x=31..38*sc vs outside x=18..26*sc, right rim x=136..144*sc)
        float lSum = 0f, rSum = 0f, oSum = 0f;
        int samples = 0;
        for (int iy = 0; iy < 12; iy++) {
            int py = Math.round(slotTop + (10f + 85f * (iy + 0.5f) / 12f) * sc);
            if (py < 0 || py >= h) continue;
            int rowOff = py * stride;
            int lMax = maxChannelInSpan(buf, limit, w, rowOff, pixelStride, rOff, bOff,
                Math.round(origin + 29f * sc), Math.round(origin + 39f * sc));
            int rMax = maxChannelInSpan(buf, limit, w, rowOff, pixelStride, rOff, bOff,
                Math.round(origin + 135f * sc), Math.round(origin + 145f * sc));
            int oMean = meanChannelInSpan(buf, limit, w, rowOff, pixelStride, rOff, bOff,
                Math.round(origin + 16f * sc), Math.round(origin + 25f * sc));
            if (lMax >= 0 && rMax >= 0 && oMean >= 0) {
                lSum += lMax;
                rSum += rMax;
                oSum += oMean;
                samples++;
            }
        }
        if (samples < 6) return false;
        float lAvg = lSum / samples;
        float rAvg = rSum / samples;
        float oAvg = oSum / samples;
        return lAvg > cfg.rimBrightMin && rAvg > cfg.rimBrightMin && (lAvg - oAvg) > cfg.rimContrastMin;
    }

    private static int maxChannelInSpan(
        ByteBuffer buf, int limit, int w, int rowOff, int pixelStride, int rOff, int bOff, int x0, int x1
    ) {
        int a = Math.max(0, x0), b = Math.min(w - 1, Math.max(a, x1));
        int best = -1;
        for (int x = a; x <= b; x++) {
            int off = rowOff + x * pixelStride;
            if (off + 2 >= limit) continue;
            int r = buf.get(off + rOff) & 0xff;
            int g = buf.get(off + 1) & 0xff;
            int bl = buf.get(off + bOff) & 0xff;
            int mx = Math.max(r, Math.max(g, bl));
            if (mx > best) best = mx;
        }
        return best;
    }

    private static int meanChannelInSpan(
        ByteBuffer buf, int limit, int w, int rowOff, int pixelStride, int rOff, int bOff, int x0, int x1
    ) {
        int a = Math.max(0, x0), b = Math.min(w - 1, Math.max(a, x1));
        int sum = 0, cnt = 0;
        for (int x = a; x <= b; x++) {
            int off = rowOff + x * pixelStride;
            if (off + 2 >= limit) continue;
            int r = buf.get(off + rOff) & 0xff;
            int g = buf.get(off + 1) & 0xff;
            int bl = buf.get(off + bOff) & 0xff;
            sum += (r + g + bl) / 3;
            cnt++;
        }
        return cnt > 0 ? (sum / cnt) : -1;
    }

    private static int lum255(ByteBuffer buf, int off, int rOff, int bOff) {
        int r = buf.get(off + rOff) & 0xff;
        int g = buf.get(off + 1) & 0xff;
        int b = buf.get(off + bOff) & 0xff;
        return (77 * r + 150 * g + 29 * b) >> 8;
    }

    private static int clampIndex(int idx, int bound) {
        if (idx < 0) return 0;
        if (idx >= bound) return bound - 1;
        return idx;
    }

    private static int[] uniqueInts(int... values) {
        int[] out = new int[values.length];
        int count = 0;
        for (int v : values) {
            if (v < 0) continue;
            boolean dup = false;
            for (int j = 0; j < count; j++) {
                if (Math.abs(out[j] - v) <= 2) {
                    dup = true;
                    break;
                }
            }
            if (!dup) out[count++] = v;
        }
        int[] trimmed = new int[count];
        System.arraycopy(out, 0, trimmed, 0, count);
        return trimmed;
    }
}
