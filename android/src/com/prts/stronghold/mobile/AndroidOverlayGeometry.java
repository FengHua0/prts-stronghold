package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;

final class AndroidOverlayGeometry {
    static class HorizontalInsets {
        final int leftInset, rightInset, uiScale, shopLeft;
        HorizontalInsets(int leftInset, int rightInset) {
            this(leftInset, rightInset, 0, leftInset);
        }
        HorizontalInsets(int leftInset, int rightInset, int uiScale, int shopLeft) {
            this.leftInset = leftInset;
            this.rightInset = rightInset;
            this.uiScale = uiScale;
            this.shopLeft = shopLeft;
        }
    }

    static final class OverlayCalibration {
        static final OverlayCalibration DEFAULT = new OverlayCalibration(100, 0, 0, 0, 0, 100, -1);
        final int uiScalePct;       // 90..100
        final int leftOffsetXRef;   // -120..120
        final int leftOffsetYRef;   // -120..120
        final int shopOffsetXRef;   // -120..120
        final int shopOffsetYRef;   // -120..120
        final int leftScalePct;     // 85..115
        final int shopScalePct;     // 85..115
        /** -1=auto(detected/symmetric), 0=edge-to-edge(0%), 1=cutout-side-only, 2=symmetric */
        final int cutoutMode;

        OverlayCalibration(int uiScalePct, int leftOffsetXRef, int leftOffsetYRef,
                int shopOffsetXRef, int shopOffsetYRef, int shopScalePct, int cutoutMode) {
            this(uiScalePct, leftOffsetXRef, leftOffsetYRef, 100, shopOffsetXRef, shopOffsetYRef, shopScalePct, cutoutMode);
        }

        OverlayCalibration(int uiScalePct, int leftOffsetXRef, int leftOffsetYRef, int leftScalePct,
                int shopOffsetXRef, int shopOffsetYRef, int shopScalePct, int cutoutMode) {
            this.leftScalePct = Math.max(85, Math.min(115, leftScalePct));
            this.uiScalePct = Math.max(90, Math.min(100, uiScalePct));
            this.leftOffsetXRef = Math.max(-120, Math.min(120, leftOffsetXRef));
            this.leftOffsetYRef = Math.max(-120, Math.min(120, leftOffsetYRef));
            this.shopOffsetXRef = Math.max(-120, Math.min(120, shopOffsetXRef));
            this.shopOffsetYRef = Math.max(-120, Math.min(120, shopOffsetYRef));
            this.shopScalePct = Math.max(85, Math.min(115, shopScalePct));
            this.cutoutMode = Math.max(-1, Math.min(2, cutoutMode));
        }

        OverlayCalibration withDetectedScale(int pct) {
            return uiScalePct == 100 && pct >= 90 && pct < 100 ? withUiScale(pct) : this;
        }

        private OverlayCalibration withUiScale(int pct) {
            if (uiScalePct == pct) return this;
            return new OverlayCalibration(pct, leftOffsetXRef, leftOffsetYRef, leftScalePct,
                    shopOffsetXRef, shopOffsetYRef, shopScalePct, cutoutMode);
        }

        float leftFactor() { return uiScalePct * leftScalePct / 10000f; }

        OverlayCalibration withGroup(boolean left, int x, int y, int scale) {
            return left ? new OverlayCalibration(uiScalePct, x, y, scale, shopOffsetXRef, shopOffsetYRef, shopScalePct, cutoutMode)
                    : new OverlayCalibration(uiScalePct, leftOffsetXRef, leftOffsetYRef, leftScalePct, x, y, scale, cutoutMode);
        }

        boolean isDefault() {
            return uiScalePct == 100 && leftOffsetXRef == 0 && leftOffsetYRef == 0 && leftScalePct == 100
                && shopOffsetXRef == 0 && shopOffsetYRef == 0 && shopScalePct == 100 && cutoutMode == -1;
        }
    }

    static String cleanEquipName(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        while (s.endsWith("★")) s = s.substring(0, s.length() - 1).trim();
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '“' || ch == '”' || ch == '"' || ch == '\'' || ch == '「' || ch == '」' || Character.isWhitespace(ch)) continue;
            sb.append(ch);
        }
        return sb.toString().trim();
    }

    // The projection can be a proportional downscale of a full-screen app.
    // Reject cropped/rotated windows whose point of origin cannot be recovered.
    static boolean matchesDisplay(int sourceW, int sourceH, int displayW, int displayH) {
        if (sourceW <= 0 || sourceH <= 0 || displayW <= 0 || displayH <= 0) return false;
        // isWideHudCanvas is checked on the display, not on the downsampled frame.
        long tolerance = Math.max(Math.max(displayW, sourceW), Math.max(displayH, sourceH));
        return Math.abs((long)sourceW * displayH - (long)displayW * sourceH) <= tolerance;
    }

    /**
     * Converts visual horizontal insets detected on a downsampled MediaProjection frame (e.g. 1920x864)
     * back into real physical display pixels (e.g. 2400x1080) so OverlayService screenLayout() matches 100%.
     */
    static HorizontalInsets scaleDetectedInsetsToScreen(
        int captureW,
        int captureH,
        int screenW,
        int screenH,
        HorizontalInsets detected
    ) {
        if (detected == null || !matchesDisplay(captureW, captureH, screenW, screenH)) return null;
        float ratio = screenW / (float) captureW;
        int maxInset = Math.round(screenW * 0.14f);
        int realL = Math.max(0, Math.min(maxInset, Math.round(detected.leftInset * ratio)));
        int realR = Math.max(0, Math.min(maxInset, Math.round(detected.rightInset * ratio)));
        int shopLeft = Math.max(0, Math.min(maxInset, Math.round(detected.shopLeft * ratio)));
        return new HorizontalInsets(realL, realR, detected.uiScale, shopLeft);
    }

    static final class HorizontalInsetStabilizer {
        private int lastW = -1, lastH = -1;
        private HorizontalInsets candidate, committed;
        private int streak;
        private long generation = -1;

        void reset() {
            lastW = lastH = -1;
            candidate = committed = null;
            streak = 0;
        }

        void setGeneration(long value) {
            if (value != generation) { reset(); generation = value; }
        }

        void freeze() { streak = 0; }

        private static boolean agrees(HorizontalInsets a, HorizontalInsets b, int tolerance) {
            return a != null && b != null && a.uiScale == b.uiScale
                && Math.abs(a.leftInset - b.leftInset) <= tolerance
                && Math.abs(a.rightInset - b.rightInset) <= tolerance
                && Math.abs(a.shopLeft - b.shopLeft) <= tolerance;
        }

        // A frozen frame (drawer, overlay or rotation) is not a failed board sample.
        // Missing edges (including a long occlusion) are not evidence of movement.
        HorizontalInsets update(int w, int h, HorizontalInsets sample) {
            return update(w, h, sample, 3);
        }

        private HorizontalInsets update(int w, int h, HorizontalInsets sample, int required) {
            if (w != lastW || h != lastH) { reset(); lastW = w; lastH = h; }
            if (sample == null || sample.leftInset < 0 || (committed != null && committed.uiScale > 0 && sample.uiScale == 0)) {
                freeze();
                return null;
            }
            if (streak == 0 || !agrees(candidate, sample, 8)) {
                candidate = sample;
                streak = 1;
            } else if (streak < required) streak++;
            if (streak < required || agrees(committed, candidate, 4)) return null;
            committed = candidate;
            return committed;
        }
    }

    static final long SHOP_SAMPLE_GAP_MS = 750L;
    static final long DETAIL_SAMPLE_STALE_MS = 2800L;

    // fit=0 尚无物理坐标；竖屏编辑和撤销期间保留锁定时的基准。
    static final class StandardPin extends HorizontalInsets {
        final int margin, mode, ui;
        StandardPin(int margin, int mode, int ui) {
            super(0, 0);
            this.margin = margin; this.mode = mode; this.ui = ui;
        }
    }

    static class Position {
        static final StandardPin STANDARD = new StandardPin(-1, -1, 100);
        private HorizontalInsets pinned;
        HorizontalInsets anchor;
        boolean confirmed;

        boolean locked() { return pinned != null; }
        HorizontalInsets pin() { return pinned; }
        HorizontalInsets fit() { return locked() ? (pinned instanceof StandardPin ? null : pinned) : anchor; }
        int fitScale() {
            HorizontalInsets fit = fit();
            return (locked() || confirmed) && fit != null ? fit.uiScale : 0;
        }
        int detectedScale() { return confirmed ? anchor.uiScale : 0; }

        boolean hasAutomatic() { return anchor != null; }
        void resetAutomatic() { anchor = null; confirmed = false; }
        void restore(HorizontalInsets pin) { resetAutomatic(); pinned = pin; }

        boolean lock(boolean confirmStandard, ShopLayout displayed) {
            if (locked()) return true;
            // A delayed confirm for the standard grid cannot silently pin a
            // newly accepted fit (or vice versa).
            if ((fitScale() == 0) != confirmStandard) return false;
            pinned = displayed.physicalBase();
            return true;
        }

        void unlock() {
            if (!locked()) return;
            HorizontalInsets last = fit();
            restore(null);
            // Keep rendering in place until new evidence arrives, but don't
            // advertise the stale reading as a newly completed measurement.
            anchor = last;
        }

        void acceptBoard(HorizontalInsets sample) {
            if (locked() || sample == null || sample.leftInset < 0 || (confirmed && sample.uiScale == 0)) return;
            anchor = sample;
            confirmed = sample.uiScale >= 90 && sample.uiScale <= 100;
        }

        ShopLayout resolve(int w, int h, int cutL, int cutR, int margin, float density, OverlayCalibration cal) {
            HorizontalInsets fit = fit();
            // 撤销只恢复本组；另一组仍使用新的全局设置。
            if (locked() && fit != null) {
                return new ShopLayout(computeScreenLayout(w, h, cutL, cutR, -1, density, fit.leftInset, fit.rightInset),
                        cal.withUiScale(fit.uiScale));
            }
            ScreenLayout layout = computeScreenLayout(w, h, cutL, cutR, margin, density,
                    fit == null ? -1 : fit.leftInset, fit == null ? -1 : fit.rightInset, cal.cutoutMode);
            return new ShopLayout(layout, fit == null ? cal : cal.withDetectedScale(fit.uiScale));
        }
    }

    // A board-derived hint can help with initial display, but only readings from
    // the shelf itself count as a completed measurement for the shop lock.
    static final class ShopPosition extends Position {
        private final HorizontalInsetStabilizer pending = new HorizontalInsetStabilizer();
        private long lastSample;

        void freeze() { pending.freeze(); }
        @Override void resetAutomatic() { super.resetAutomatic(); pending.reset(); }

        boolean hint(HorizontalInsets board) {
            if (locked() || anchor != null || board == null || board.uiScale <= 0) return false;
            anchor = new HorizontalInsets(board.shopLeft, board.rightInset, board.uiScale, board.shopLeft);
            return true;
        }

        void observe(int w, int h, HorizontalInsets sample, long now) {
            observe(w, h, sample, now, false);
        }

        void observe(int w, int h, HorizontalInsets sample, long now, boolean alignedPrices) {
            if (locked()) return;
            if (sample == null || sample.leftInset < 0 || sample.uiScale < 90 || sample.uiScale > 100) { freeze(); return; }
            // Relearn a real in-game UI change only from a sustained price row.
            // Left-only changes (spectators, portraits) are never shelf movement.
            if (confirmed && (!alignedPrices || (sample.uiScale == anchor.uiScale
                    && Math.abs(sample.rightInset - anchor.rightInset) <= 8))) {
                freeze();
                return;
            }
            if (now - lastSample > SHOP_SAMPLE_GAP_MS) freeze();
            lastSample = now;
            HorizontalInsets fit = pending.update(w, h, sample, confirmed ? 5 : 3);
            if (fit != null) { anchor = fit; confirmed = true; freeze(); }
        }
    }

    static final class ShopLayout {
        final ScreenLayout layout;
        final OverlayCalibration cal;
        ShopLayout(ScreenLayout layout, OverlayCalibration cal) { this.layout = layout; this.cal = cal; }

        HorizontalInsets physicalBase() {
            return new HorizontalInsets(layout.gameLeft, layout.fullW - layout.gameLeft - layout.gameW,
                    cal.uiScalePct, layout.gameLeft);
        }
    }

    // A missing grid alone says nothing: cards may be sold, covered or in flight.
    // Only repeated live board evidence after an open shelf can signal collapse.
    static final class ShopVisibility {
        private static final long EVIDENCE_TTL_MS = 1500L;
        private boolean seenOpen;
        private int closedFrames, detailFrames;
        private long lastFrame;
        private volatile long hiddenUntil;

        boolean hidden(long now) { return now < hiddenUntil; }
        void freeze() { closedFrames = detailFrames = 0; }
        void reset() { freeze(); seenOpen = false; hiddenUntil = 0; }

        void observe(long now, boolean board, boolean detail, boolean controls) {
            if (now - lastFrame > SHOP_SAMPLE_GAP_MS) freeze();
            lastFrame = now;
            if (detail) {
                closedFrames = 0;
                if (++detailFrames >= 2) hiddenUntil = now + EVIDENCE_TTL_MS;
            } else if (controls) {
                freeze();
                seenOpen = true;
                hiddenUntil = 0;
            } else if (seenOpen && board) {
                detailFrames = 0;
                if (++closedFrames >= 3) hiddenUntil = now + EVIDENCE_TTL_MS;
            } else freeze();
        }
    }

    static final class RectInt {
        final int x, y, width, height;
        RectInt(int x, int y, int width, int height) {
            this.x = x;
            this.y = y;
            this.width = width;
            this.height = height;
        }
    }

    static final class ScreenLayout {
        final int fullW, fullH, gameLeft, gameW, gameH;
        final float scale;
        final boolean landscape;
        ScreenLayout(int fullW, int fullH, int gameLeft, int gameW, int gameH, float scale, boolean landscape) {
            this.fullW = fullW;
            this.fullH = fullH;
            this.gameLeft = gameLeft;
            this.gameW = gameW;
            this.gameH = gameH;
            this.scale = scale;
            this.landscape = landscape;
        }
    }

    static boolean isWideHudCanvas(int fullW, int fullH, float density) {
        if (fullW > fullH) return true;
        float d = density > 0f ? density : 0f;
        return d > 0f && Math.min(fullW, fullH) / d >= 580f;
    }

    static int resolveHorizontalInset(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        if (manualMarginPct >= 0) return Math.round(fullW * (Math.min(12, manualMarginPct) / 100f));
        int maxInset = Math.round(fullW * 0.12f);
        int rawCutout = Math.max(0, Math.max(cutoutLeft, cutoutRight));
        int cutoutInset = rawCutout > 0 ? Math.min(rawCutout, maxInset) : 0;
        int ultraWideInset = 0;
        if (fullH > 0 && (float) fullW / fullH > 2.10f) {
            ultraWideInset = Math.min(maxInset, Math.max(0, Math.round((fullW - fullH * 2.01f) * 0.5f)));
        }
        return Math.max(cutoutInset, ultraWideInset);
    }

    static ScreenLayout computeScreenLayout(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct) {
        return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct, 0f);
    }

    static ScreenLayout computeScreenLayout(int fullW, int fullH, int cutoutLeft, int cutoutRight, int manualMarginPct, float density) {
        return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct, density, -1, -1);
    }

    static ScreenLayout computeScreenLayout(
        int fullW,
        int fullH,
        int cutoutLeft,
        int cutoutRight,
        int manualMarginPct,
        float density,
        int autoLeftInset,
        int autoRightInset
    ) {
        boolean landscape = isWideHudCanvas(fullW, fullH, density);
        int leftInset;
        int rightInset;
        if (!landscape) {
            leftInset = 0;
            rightInset = 0;
        } else if (manualMarginPct >= 0) {
            int manual = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct);
            leftInset = manual;
            rightInset = manual;
        } else if (autoLeftInset >= 0 && autoRightInset >= 0) {
            int maxInset = Math.round(fullW * 0.14f);
            leftInset = Math.max(0, Math.min(maxInset, autoLeftInset));
            rightInset = Math.max(0, Math.min(maxInset, autoRightInset));
            if (fullW - leftInset - rightInset < Math.round(fullW * 0.70f)) {
                int fallback = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, -1);
                leftInset = fallback;
                rightInset = fallback;
            }
        } else {
            int resolved = resolveHorizontalInset(fullW, fullH, cutoutLeft, cutoutRight, -1);
            leftInset = resolved;
            rightInset = resolved;
        }
        int gameW = Math.max(1, fullW - leftInset - rightInset), gameH = Math.max(1, fullH);
        return new ScreenLayout(fullW, fullH, leftInset, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), landscape);
    }

    static ScreenLayout computeScreenLayout(
        int fullW,
        int fullH,
        int cutoutLeft,
        int cutoutRight,
        int manualMarginPct,
        float density,
        int autoLeftInset,
        int autoRightInset,
        int cutoutMode
    ) {
        boolean landscape = isWideHudCanvas(fullW, fullH, density);
        // 自动模式只有拿到成对实测值才允许不对称；否则正反横屏共用同一安全区。
        if (!landscape || manualMarginPct >= 0 || cutoutMode == -1) {
            return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, manualMarginPct, density, autoLeftInset, autoRightInset);
        }
        if (cutoutMode == 2) {
            return computeScreenLayout(fullW, fullH, cutoutLeft, cutoutRight, -1, density, -1, -1);
        }
        if (cutoutMode == 0) {
            int gameW = Math.max(1, fullW), gameH = Math.max(1, fullH);
            return new ScreenLayout(fullW, fullH, 0, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), true);
        }
        int maxInset = Math.round(fullW * 0.12f);
        int leftInset = Math.max(0, Math.min(maxInset, cutoutLeft));
        int rightInset = Math.max(0, Math.min(maxInset, cutoutRight));
        int gameW = Math.max(1, fullW - leftInset - rightInset), gameH = Math.max(1, fullH);
        return new ScreenLayout(fullW, fullH, leftInset, gameW, gameH, Math.min(gameW / 1920f, gameH / 1080f), true);
    }

    private static boolean portraitEdge(ByteBuffer buf, int stride, int pixelStride, int x, int y, int dx, int dy) {
        int p = y * stride + x * pixelStride;
        int r = buf.get(p) & 255, g = buf.get(p+1) & 255, b = buf.get(p+2) & 255;
        int lo = Math.min(r, Math.min(g, b));
        if (lo < 155 || Math.max(r, Math.max(g, b)) - lo > 38) return false;
        int q = p + dy * stride + dx * pixelStride;
        return (buf.get(q) & 255) + (buf.get(q+1) & 255) + (buf.get(q+2) & 255) < 3 * (lo - 38);
    }

    // Keep the two-square/pitch check in sync with the desktop watcher. No bitmap copies.
    private static HorizontalInsets detectPortraitAnchor(ByteBuffer buf, int w, int h, int stride, int pixelStride,
            int blackLeft, int blackRight, int cutL, int cutR, int slack, int maxInset) {
        HorizontalInsets result = null;
        double unit = Math.min(w / 1920.0, h / 1080.0);
        int gap = Math.max(2, (int)Math.round(3 * unit));
        int tol = Math.max(2, (int)Math.round(4 * unit));
        int step = Math.max(2, (int)Math.round(8 * unit));
        int endX = Math.min(w - gap - 1, (int)Math.round(w * 0.14 + 42 * unit));
        int best = 0;
        for (int x = Math.max(gap, (int)(14 * unit)); x <= endX; x++) {
            int votes = 0;
            for (int y = Math.max(0, (int)(h * 0.5 - 270 * unit)); y < Math.min(h, h * 0.5 + 148 * unit); y += step) {
                if (portraitEdge(buf, stride, pixelStride, x, y, -gap, 0)) votes++;
            }
            if (votes < 9) continue;
            for (int pct = 100; pct >= 90; pct--) {
                int origin = Math.max(0, (int)Math.round(x - 34.5 * unit * pct / 100.0));
                int right = resolveVisualRight(origin, blackLeft, blackRight, maxInset, cutL, cutR, slack);
                double sc = Math.min((w - origin - right) / 1920.0, unit) * pct / 100.0;
                origin = Math.max(0, (int)Math.round(x - 34.5 * sc));
                if (origin <= Math.max(2, 4 * unit)) origin = 0;
                if (origin > w * 0.14 || sc <= 0) continue;
                int side = (int)Math.round(106.8 * sc);
                if (x + side + tol + gap >= w) continue;
                // Two-player positions are the middle two rows of the four-player grid.
                for (int count = 4; count >= 3; count--) {
                    int matches = 0, quality = 0;
                    for (int i = 0; i < count; i++) {
                        int top = (int)Math.round(h * 0.5 + (207.5 + (i + (4-count)*0.5) * 126.4 - 540) * sc);
                        if (top - gap - tol < 0 || top + side + tol + gap >= h) continue;
                        int vertical = 0, horizontal = 0, opposite = 0, topError = tol, sideError = tol;
                        for (int j = 1; j <= 9; j++) {
                            int pos = j * side / 10;
                            if (portraitEdge(buf, stride, pixelStride, x, top + pos, -gap, 0)) vertical++;
                        }
                        if (vertical < 5) continue;
                        for (int d = -tol; d <= tol; d++) {
                            int row = 0, col = 0;
                            for (int j = 1; j <= 9; j++) {
                                int pos = j * side / 10;
                                if (portraitEdge(buf, stride, pixelStride, x + pos, top + d, 0, -gap)) row++;
                                if (portraitEdge(buf, stride, pixelStride, x + side + d, top + pos, gap, 0)) col++;
                            }
                            if (row > horizontal || (row == horizontal && Math.abs(d) < topError)) topError = Math.abs(d);
                            if (col > opposite || (col == opposite && Math.abs(d + 1) < sideError)) sideError = Math.abs(d + 1);
                            horizontal = Math.max(horizontal, row);
                            opposite = Math.max(opposite, col);
                        }
                        if (horizontal >= 5 && opposite >= 4) {
                            matches++;
                            // Neighbouring one-percent grids can pass the same tolerance.
                            quality += 16 * (vertical + horizontal + opposite) - 3 * topError - sideError;
                        }
                    }
                    if (pct % 5 == 0) quality++; // prefer the original presets on exact ties
                    if (matches >= 2 && quality > best) {
                        result = new HorizontalInsets(origin, right, pct, blackLeft); best = quality;
                    }
                }
            }
        }
        return result;
    }

    /**
     * Automatically detects the true left/right horizontal UI insets directly from a captured RGBA game frame:
     * 1. Guards against all-black loading/fade screens via center brightness sampling.
     * 2. Measures asymmetric pure-black system placeholder / notch bars on left & right independently.
     * 3. Prefer repeated avatar edges; an exit-only hint never establishes a UI scale.
     */
    static HorizontalInsets detectHorizontalUiInsets(
        ByteBuffer buf,
        int limit,
        int w,
        int h,
        int rowStride,
        int pixelStride
    ) {
        return detectHorizontalUiInsets(buf, limit, w, h, rowStride, pixelStride, 0, 0, false);
    }

    static HorizontalInsets detectHorizontalUiInsets(ByteBuffer buf, int limit, int w, int h, int rowStride,
            int pixelStride, int cutoutLeft, int cutoutRight, boolean exitCovered) {
        if (buf == null || w < 320 || h < 180 || pixelStride < 3 || rowStride < (long) w * pixelStride
                || (h - 1L) * rowStride + (w - 1L) * pixelStride + 3 > Math.min(limit, buf.limit())) return null;
        int maxInset = Math.round(w * 0.14f);

        // 1. Center non-black check: ignore all-black loading / transition frames
        int centerNonBlack = 0, centerTotal = 0;
        for (int iy = 0; iy < 6; iy++) {
            int py = Math.round(h * (0.35f + 0.30f * iy / 5f));
            if (py < 0 || py >= h) continue;
            int rowOff = py * rowStride;
            for (int ix = 0; ix < 8; ix++) {
                int px = Math.round(w * (0.30f + 0.40f * ix / 7f));
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + 2) & 0xff;
                if (r > 12 || g > 12 || b > 12) centerNonBlack++;
                centerTotal++;
            }
        }
        if (centerTotal < 24 || centerNonBlack * 10 < centerTotal * 3) {
            return null;
        }

        // 2. Measure independent left & right pure-black system placeholder bars (if any)
        int blackLeft = 0;
        for (int x = 0; x < maxInset; x++) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + 2) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackLeft = x + 1;
            else break;
        }
        int blackRight = 0;
        for (int x = w - 1; x >= w - maxInset; x--) {
            int blk = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round(h * (0.20f + 0.60f * iy / 11f));
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off) & 0xff) <= 8 && (buf.get(off + 1) & 0xff) <= 8 && (buf.get(off + 2) & 0xff) <= 8) {
                    blk++;
                }
            }
            if (blk >= 11) blackRight = w - x;
            else break;
        }

        int slack = Math.max(5, Math.round(w * 0.012f));
        HorizontalInsets portraits = detectPortraitAnchor(buf, w, h, rowStride, pixelStride,
                blackLeft, blackRight, cutoutLeft, cutoutRight, slack, maxInset);
        if (portraits != null && portraits.leftInset + slack >= blackLeft) {
            return visualInsets(portraits.leftInset, portraits.uiScale, blackLeft, blackRight, maxInset, cutoutLeft, cutoutRight, slack);
        }
        if (exitCovered) return null;

        // 3. Locate the solid crimson exit door box in the top-left HUD strip (y_ref = 36..118)
        float baseScale = Math.min(Math.max(1, w - blackLeft - blackRight) / 1920f, h / 1080f);
        if (baseScale <= 0f) return null;
        int scanEnd = Math.min(w - 1, blackLeft + maxInset + Math.round(185f * baseScale));
        int stepX = Math.max(1, (int) Math.floor(baseScale));
        int minDoorW = Math.max(12, Math.round(56f * baseScale));
        int maxDoorW = Math.max(minDoorW + 8, Math.round(115f * baseScale));
        int maxGap = Math.max(3, Math.round(6f * baseScale));

        int runStart = -1, runEnd = -1, bestStart = -1, bestEnd = -1, gap = 0;
        for (int x = blackLeft; x <= scanEnd; x += stepX) {
            int crim = 0;
            for (int iy = 0; iy < 12; iy++) {
                int py = Math.round((36f + 82f * (iy + 0.5f) / 12f) * baseScale);
                if (py < 0 || py >= h) continue;
                int off = py * rowStride + x * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + 2) & 0xff;
                if (isCrimsonExitPixel(r, g, b)) crim++;
            }
            if (crim >= 5) {
                if (runStart < 0) runStart = x;
                runEnd = x;
                gap = 0;
            } else if (runStart >= 0) {
                gap += stepX;
                if (gap > maxGap) {
                    int rw = runEnd - runStart + 1;
                    if (rw >= minDoorW && rw <= maxDoorW) {
                        bestStart = runStart;
                        bestEnd = runEnd;
                        break;
                    }
                    runStart = -1;
                    runEnd = -1;
                    gap = 0;
                }
            }
        }
        if (bestStart < 0 && runStart >= 0) {
            int rw = runEnd - runStart + 1;
            if (rw >= minDoorW && rw <= maxDoorW) {
                bestStart = runStart;
                bestEnd = runEnd;
            }
        }
        if (bestStart < 0) return null;

        // The exit icon is only a fallback; its centre varies by client and theme.
        float doorCenter = (bestStart + bestEnd) * 0.5f;
        int rawLeft = Math.round(doorCenter - 105.6f * baseScale);
        if (rawLeft > maxInset + stepX || rawLeft < blackLeft - slack) return null;
        int internalMargin = Math.max(0, Math.min(maxInset, rawLeft - blackLeft));
        // Snap tiny noise (<= 6px) near 0 cleanly to 0 when no black bar exists
        if (internalMargin <= 6) internalMargin = 0;
        int uiLeft = Math.min(maxInset, blackLeft + internalMargin);
        return visualInsets(uiLeft, 0, blackLeft, blackRight, maxInset, cutoutLeft, cutoutRight, slack);
    }

    static HorizontalInsets visualInsets(int left, int scale, int blackLeft, int blackRight,
            int maxInset, int cutL, int cutR, int slack) {
        int right = resolveVisualRight(left, blackLeft, blackRight, maxInset, cutL, cutR, slack);
        // 对称缩进也改变窄屏商店的可用宽度，单侧避孔则不影响另一侧。
        int shopLeft = blackLeft == 0 && blackRight == 0 && right == left ? left : blackLeft;
        return new HorizontalInsets(left, right, scale, shopLeft);
    }

    static int resolveVisualRight(int left, int blackLeft, int blackRight, int maxInset, int cutL, int cutR, int slack) {
        if (blackLeft > 0 || blackRight > 0) return Math.min(maxInset, blackRight);
        if (cutL > 0 && cutR == 0 && Math.abs(left - cutL) <= slack) return 0;
        return Math.max(0, Math.min(maxInset, left));
    }

    private static boolean isShopGold(int r, int g, int b) {
        return r > 155 && g >= 85 && g <= 235 && b < 110 && r - b > 75;
    }

    static float shopPitch(float sc, float anchor) { return 220f * sc - 13f * anchor; }
    static float lastShopX(int right, float sc, float anchor) { return right - 459f * sc - 36f * anchor; }

    private static int shopPriceScore(ByteBuffer buf, int w, int h, int stride, int pixelStride,
            float x, float y, float sc, int center) {
        // Keep the 8x8 samples inside the price badge. The gold rim at the
        // sides/top otherwise votes as a centred digit on the adjacent 1% grid.
        int gold = 0, dark = 0, moment = 0;
        for (int iy = 0; iy < 8; iy++) for (int ix = 0; ix < 8; ix++) {
            int px = Math.round(x + (center - 7 + ix * 2) * sc);
            int py = Math.round(y + (11 + (iy + 0.5f) * 2) * sc);
            if (px < 0 || px >= w || py < 0 || py >= h) return 0;
            int at = py * stride + px * pixelStride;
            int r = buf.get(at) & 255, g = buf.get(at+1) & 255, b = buf.get(at+2) & 255;
            if (isShopGold(r, g, b)) { gold++; moment += 2 * ix - 7; }
            if (r + g + b < 150) dark++;
        }
        return gold >= 4 && dark >= 32 ? 8 - Math.abs(moment) / gold : 0;
    }

    private static int priceRowScore(ByteBuffer buf, int w, int h, int stride, int pixelStride,
            float x, float y, float sc, float pitch, int center) {
        int prices = 0, alignment = 0;
        for (int slot = 0; slot < 4; slot++) {
            int score = shopPriceScore(buf, w, h, stride, pixelStride, x - slot * pitch, y, sc, center);
            if (score > 0) { prices++; alignment += score; }
        }
        return prices >= 3 ? alignment : 0;
    }

    static final class ShopProbe {
        boolean controls, alignedPrices;
        HorizontalInsets anchor;
    }

    // Shelf measurements are independent from the portrait fit. Only accept a grid
    // supported by the wallet, collapse control AND at least three card interiors.
    // Failed visual reads do not suppress protocol-based highlights.
    static HorizontalInsets detectShopAnchor(ByteBuffer buf, int w, int h, int stride, int pixelStride,
            HorizontalInsets board, int cutRight) {
        return probeShop(buf, w, h, stride, pixelStride, board, cutRight).anchor;
    }

    static ShopProbe probeShop(ByteBuffer buf, int w, int h, int stride, int pixelStride,
            HorizontalInsets board, int cutRight) {
        ShopProbe probe = new ShopProbe();
        if (buf == null || w < 320 || h < 180 || pixelStride < 3 || stride < (long)w * pixelStride
                || (h - 1L) * stride + (w - 1L) * pixelStride + 3 > buf.limit()) return probe;
        int left = board == null ? 0 : board.shopLeft;
        int natural = resolveHorizontalInset(w, h, 0, 0, -1);
        int[] options = { board == null ? natural : board.rightInset, 0, natural, cutRight };
        int best = 0;
        for (int i = 0; i < options.length; i++) {
            int right = options[i];
            if (right < 0 || right > w * 0.14) continue;
            boolean duplicate = false;
            for (int j = 0; j < i; j++) if (Math.abs(options[j] - right) <= 3) duplicate = true;
            if (duplicate) continue;
            float base = Math.min((w - left - right) / 1920f, h / 1080f);
            for (int pct = 100; pct >= 90; pct--) {
                float k = pct / 90f, sc = base * k, anchor = (k - 1f) * base;
                float x = lastShopX(w - right, sc, anchor), pitch = shopPitch(sc, anchor);
                float y = h - 272f * sc - 36f * anchor;
                int gold = 0, dark = 0, bright = 0, grey = 0;
                for (int iy = 0; iy < 8; iy++) for (int ix = 0; ix < 18; ix++) {
                    int px = Math.round(x + (228f + (ix + 0.5f) * 10f) * sc);
                    int py = Math.round(y + (iy + 0.5f) * 5f * sc);
                    if (px < 0 || px >= w || py < 0 || py >= h) continue;
                    int at = py * stride + px * pixelStride;
                    int r = buf.get(at) & 255, g = buf.get(at+1) & 255, b = buf.get(at+2) & 255;
                    if (isShopGold(r, g, b)) gold++;
                    if (r + g + b < 150) dark++;
                    py = Math.round(h - (78f - (iy + 0.5f) * 5.7f) * sc);
                    if (py < 0 || py >= h) continue;
                    at = py * stride + px * pixelStride;
                    r = buf.get(at) & 255; g = buf.get(at+1) & 255; b = buf.get(at+2) & 255;
                    if (Math.max(r, Math.max(g,b)) - Math.min(r, Math.min(g,b)) <= 36) {
                        grey++;
                        if (r + g + b > 450) bright++;
                    }
                }
                if (gold < 2 || dark < 36 || grey < 88 || bright < 4 || bright > 104) continue;
                probe.controls = true;
                int cards = 0, headers = 0;
                for (int slot = 0; slot < 4; slot++) {
                    int tier = 0, mid = 0;
                    float slotX = x - slot * pitch;
                    for (int iy = 0; iy < 6; iy++) for (int ix = 0; ix < 6; ix++) {
                        int px = Math.round(slotX + (26 + ix * 6) * sc);
                        int py = Math.round(y + (26 + iy * 7) * sc);
                        if (px < 0 || px >= w || py < 0 || py >= h) continue;
                        int at = py * stride + px * pixelStride;
                        if ((buf.get(at) & 255) + (buf.get(at+1) & 255) + (buf.get(at+2) & 255) < 150) tier++;
                        px = Math.round(slotX + (42 + ix * 24) * sc);
                        py = Math.round(y + (86 + iy * 18) * sc);
                        if (px < 0 || px >= w || py < 0 || py >= h) continue;
                        at = py * stride + px * pixelStride;
                        int lum = (buf.get(at) & 255) + (buf.get(at+1) & 255) + (buf.get(at+2) & 255);
                        if (lum >= 144 && lum < 720) mid++;
                    }
                    if (tier >= 9 && mid >= 14) { cards++; headers += tier; }
                }
                if (cards < 3) continue;
                // 新旧价格位必须各自成排，不能跨版本拼出三张卡。
                int alignment = Math.max(
                        priceRowScore(buf, w, h, stride, pixelStride, x, y, sc, pitch, OverlayVisibilityRules.defaults().priceOffsetV31),
                        priceRowScore(buf, w, h, stride, pixelStride, x, y, sc, pitch, 105));
                // Rank valid shelves by centred price digits, then by header coverage.
                int score = (alignment > 0 ? 2000 + alignment * 20 : 0) + cards * 300 + headers
                        + Math.min(gold, 24) + Math.min(bright, 24) + (pct % 5 == 0 ? 1 : 0);
                if (score > best) {
                    best = score;
                    probe.alignedPrices = alignment > 0;
                    probe.anchor = new HorizontalInsets(left, right, pct, left);
                }
            }
        }
        return probe;
    }

    static int previewRows(int populated) { return populated >= 2 ? Math.min(4, populated) : 4; }

    static boolean isRectInsideScreen(RectInt r, int w, int h) {
        return r != null && r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0
                && r.x <= w - r.width && r.y <= h - r.height;
    }

    static RectInt clampRectToScreen(RectInt r, int w, int h) {
        if (isRectInsideScreen(r, w, h)) return r;
        int width = Math.min(w, Math.max(1, r.width)), height = Math.min(h, Math.max(1, r.height));
        return new RectInt(Math.max(0, Math.min(w - width, r.x)), Math.max(0, Math.min(h - height, r.y)), width, height);
    }

    // 保留整组间距。先检查未裁剪的首尾框，只有越界组才重锚，另一组和自动识别值不变。
    static OverlayCalibration clampCalibrationToScreen(ScreenLayout l, OverlayCalibration c, boolean left) {
        RectInt a = left ? rawAvatar(l, 0, 4, c) : rawShopSlot(l, 0, c);
        RectInt b = left ? rawAvatar(l, 3, 4, c) : rawShopSlot(l, 5, c);
        if (isRectInsideScreen(a, l.fullW, l.fullH) && isRectInsideScreen(b, l.fullW, l.fullH)) return c;
        int dx = Math.max(0, -a.x) - Math.max(0, b.x + b.width - l.fullW);
        int dy = Math.max(0, -a.y) - Math.max(0, b.y + b.height - l.fullH);
        int x = (left ? c.leftOffsetXRef : c.shopOffsetXRef) + Integer.signum(dx) * (int)Math.ceil(Math.abs(dx) / l.scale);
        int y = (left ? c.leftOffsetYRef : c.shopOffsetYRef) + Integer.signum(dy) * (int)Math.ceil(Math.abs(dy) / l.scale);
        OverlayCalibration moved = c.withGroup(left, x, y, left ? c.leftScalePct : c.shopScalePct);
        a = left ? rawAvatar(l, 0, 4, moved) : rawShopSlot(l, 0, moved);
        b = left ? rawAvatar(l, 3, 4, moved) : rawShopSlot(l, 5, moved);
        return isRectInsideScreen(a, l.fullW, l.fullH) && isRectInsideScreen(b, l.fullW, l.fullH)
                ? moved : c.withGroup(left, 0, 0, 100);
    }

    static RectInt shopGestureExclusion(int w, int h, int corner, int side, int depth) {
        int x = Math.max(0, Math.min(w - 1, corner - side));
        int y = Math.max(0, h - Math.max(1, depth));
        return new RectInt(x, y, w - x, h - y);
    }

    static int leftCompanionX(ScreenLayout layout) {
        return leftCompanionX(layout, OverlayCalibration.DEFAULT);
    }
    static int leftCompanionX(ScreenLayout layout, OverlayCalibration cal) {
        OverlayCalibration c = clampCalibrationToScreen(layout, cal, true);
        float uiFactor = c.leftFactor();
        return Math.max(0, Math.min(layout.fullW - 1, layout.gameLeft
                + Math.round(150.2f * layout.scale * uiFactor + c.leftOffsetXRef * layout.scale)));
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex) {
        return leftCompanionSlotY(layout, slotIndex, 4);
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex, int totalSlots) {
        int clampedTotal = Math.max(1, Math.min(4, totalSlots));
        int clampedSlot = Math.max(0, Math.min(clampedTotal - 1, slotIndex));
        float centerOffsetSlots = (4 - clampedTotal) * 0.5f;
        float excessY = Math.max(0f, layout.fullH - 1080f * layout.scale);
        return Math.round(excessY * 0.5f + (207f + (clampedSlot + centerOffsetSlots) * 126.2f) * layout.scale);
    }
    static int leftCompanionSlotY(ScreenLayout layout, int slotIndex, int totalSlots, OverlayCalibration cal) {
        return Math.max(0, Math.min(layout.fullH - 1, rawSlotY(layout, slotIndex, totalSlots, cal)));
    }
    private static int rawSlotY(ScreenLayout layout, int slotIndex, int totalSlots, OverlayCalibration c) {
        int clampedTotal = Math.max(1, Math.min(4, totalSlots));
        int clampedSlot = Math.max(0, Math.min(clampedTotal - 1, slotIndex));
        float centerOffsetSlots = (4 - clampedTotal) * 0.5f;
        float uiFactor = c.leftFactor();
        float effScale = layout.scale * uiFactor;
        float avatarYRef = 207f + (clampedSlot + centerOffsetSlots) * 126.2f;
        return Math.round(layout.fullH * 0.5f + (avatarYRef - 540f) * effScale + c.leftOffsetYRef * layout.scale);
    }
    static int leftCompanionSlotPitch(ScreenLayout layout) {
        return leftCompanionSlotPitch(layout, OverlayCalibration.DEFAULT);
    }
    static int leftCompanionSlotPitch(ScreenLayout layout, OverlayCalibration cal) {
        return Math.max(1, Math.round(126.2f * layout.scale * cal.leftFactor()));
    }
    static RectInt leftCompanionAvatarRect(ScreenLayout layout, int slotIndex, int totalSlots, OverlayCalibration cal) {
        return clampRectToScreen(rawAvatar(layout, slotIndex, totalSlots, cal), layout.fullW, layout.fullH);
    }
    private static RectInt rawAvatar(ScreenLayout layout, int slotIndex, int totalSlots, OverlayCalibration c) {
        float effScale = layout.scale * c.leftFactor();
        int size = Math.max(8, Math.round(109.2f * effScale));
        int x = layout.gameLeft + Math.round(32.5f * effScale + c.leftOffsetXRef * layout.scale);
        int y = rawSlotY(layout, slotIndex, totalSlots, c);
        return new RectInt(x, y, size, size);
    }
    static boolean isCrimsonExitPixel(int r, int g, int b) {
        return r >= 48 && (r - g) >= 25 && (r - b) >= 25 && (10 * r) >= (18 * g) && (10 * r) >= (18 * b);
    }
    static boolean isDetailBlueBarPixel(int r, int g, int b) {
        return (b >= 165 && b - r >= 90 && g >= 85 && g <= 230 && r <= 95)
                || (b >= 130 && r <= 35 && g - r >= 52 && b - g >= 48 && b - r >= 110);
    }
    private static boolean hasDualSideDetailBlueRow(ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int py, int offsetX, float xScale) {
        if (py < 0 || py >= h) return false;
        int rowOff = py * rowStride;
        int edgeHit = 0, edgeTot = 0;
        for (int e = 0; e < 3; e++) {
            int px = Math.round(offsetX + (6f + e * 9f) * xScale);
            int off = rowOff + px * pixelStride;
            if (px < 0 || px >= w || off + 2 >= limit) continue;
            if (isDetailBlueBarPixel(buf.get(off) & 0xff, buf.get(off + 1) & 0xff, buf.get(off + 2) & 0xff)) edgeHit++;
            edgeTot++;
        }
        if (edgeTot < 2 || edgeHit < 2) return false;
        int lHit = 0, lTot = 0, rHit = 0, rTot = 0;
        for (int i = 0; i < 6; i++) {
            int px = Math.round(offsetX + (20f + 680f * (i + 0.5f) / 24f) * xScale);
            int off = rowOff + px * pixelStride;
            if (px < 0 || px >= w || off + 2 >= limit) continue;
            if (isDetailBlueBarPixel(buf.get(off) & 0xff, buf.get(off + 1) & 0xff, buf.get(off + 2) & 0xff)) lHit++;
            lTot++;
        }
        for (int i = 15; i < 23; i++) {
            int px = Math.round(offsetX + (20f + 680f * (i + 0.5f) / 24f) * xScale);
            int off = rowOff + px * pixelStride;
            if (px < 0 || px >= w || off + 2 >= limit) continue;
            if (isDetailBlueBarPixel(buf.get(off) & 0xff, buf.get(off + 1) & 0xff, buf.get(off + 2) & 0xff)) rHit++;
            rTot++;
        }
        return lTot >= 4 && lHit >= 4 && rTot >= 5 && rHit >= 4;
    }

    static boolean detectDetailBlueBar(ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int offsetX) {
        if (buf == null || w <= 0 || h <= 0 || pixelStride < 3 || rowStride < (long) w * pixelStride) return false;
        limit = Math.min(limit, buf.limit());
        if ((h - 1L) * rowStride + (w - 1L) * pixelStride + 3 > limit) return false;
        int gameW = Math.max(1, w - Math.max(0, offsetX) * 2);
        float xScale = Math.min(gameW / 1920f, h / 1080f);
        float yScale = h / 1080f;
        if (xScale <= 0f || yScale <= 0f) return false;
        for (int yRef = 430; yRef <= 735; yRef += 3) {
            int py = Math.round(yRef * yScale);
            if (py < 0 || py >= h) continue;
            int rowOff = py * rowStride;
            int rHit = 0, rTot = 0;
            for (int i = 0; i < 12; i++) {
                int px = Math.round(offsetX + (380f + 300f * (i + 0.5f) / 12f) * xScale);
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                if ((buf.get(off+2)&255) >= 165 && isDetailBlueBarPixel(buf.get(off) & 0xff, buf.get(off + 1) & 0xff, buf.get(off + 2) & 0xff)) rHit++;
                rTot++;
            }
            if (rTot < 6) continue;

            // 头像描边和蓝色目标点在结算画面会共线；匹配无遮挡连续蓝条，
            // 或当自身第 3 席伴生条遮住中段时匹配贴左边沿且厚度 >= 6 ref-px 的双侧蓝条。
            int run = 0;
            boolean matched = false;
            for (int i = 0; rHit >= rTot * 0.35f && i < 24; i++) {
                int px = Math.round(offsetX + (20f + 680f * (i + 0.5f) / 24f) * xScale);
                int off = rowOff + px * pixelStride;
                if (px < 0 || px >= w || off + 2 >= limit) { run = 0; continue; }
                if ((buf.get(off+2)&255) >= 165 && isDetailBlueBarPixel(buf.get(off) & 0xff, buf.get(off + 1) & 0xff, buf.get(off + 2) & 0xff)) {
                    run++;
                    if (run >= 8 && i >= 15 && i - run + 1 <= 6) { matched = true; break; }
                } else run = 0;
            }
            if (!matched && rHit >= rTot * 0.35f) {
                int py2 = Math.round((yRef + 6) * yScale);
                matched = hasDualSideDetailBlueRow(buf, limit, w, h, rowStride, pixelStride, py, offsetX, xScale)
                        && hasDualSideDetailBlueRow(buf, limit, w, h, rowStride, pixelStride, py2, offsetX, xScale);
            }
            // 残血时只剩贴边的短条，数值蓝标签位于其右下方。要求上下两行都有厚度，排除自绘头像边线。
            float darkMin = matched ? 0.45f : 0.50f;
            if (!matched) {
                int edgeY = Math.round((yRef + 6) * yScale);
                int labelY = Math.round((yRef + 12) * yScale);
                int labelBottom = Math.round((yRef + 18) * yScale);
                if (edgeY < 0 || edgeY >= h || labelY < 0 || labelY >= h || labelBottom < 0 || labelBottom >= h) continue;
                int edge = 0;
                for (int x = 5; x <= 29; x += 8) {
                    int px = Math.round(offsetX + x * xScale);
                    int off = rowOff + px * pixelStride;
                    int below = edgeY * rowStride + px * pixelStride;
                    if (px >= 0 && px < w && below + 2 < limit && (buf.get(off)&255) <= 45
                            && (buf.get(off+2)&255) - (buf.get(off+1)&255) >= 45
                            && isDetailBlueBarPixel(buf.get(off)&255, buf.get(off+1)&255, buf.get(off+2)&255)
                            && isDetailBlueBarPixel(buf.get(below)&255, buf.get(below+1)&255, buf.get(below+2)&255)) edge++;
                }
                if (edge < 2) continue;
                int label = 0;
                for (int x = 200; x <= 700; x += 6) {
                    int px = Math.round(offsetX + x * xScale);
                    if (px < 0 || px >= w) continue;
                    int off = labelY * rowStride + px * pixelStride;
                    int below = labelBottom * rowStride + px * pixelStride;
                    if (below + 2 < limit
                            && isDetailBlueBarPixel(buf.get(off)&255, buf.get(off+1)&255, buf.get(off+2)&255)
                            && isDetailBlueBarPixel(buf.get(below)&255, buf.get(below+1)&255, buf.get(below+2)&255)) label++;
                }
                // 960px 缩图的短条可能只剩两个边缘采样点，此时须同时有强数值标签和暗底。
                if (label < (edge == 2 ? 12 : 9)) continue;
                if (edge == 2) darkMin = 0.60f;
            }

            int darkCnt = 0, darkTot = 0;
            for (int dy = 26; dy <= 58; dy += 16) {
                int pyD = Math.round((yRef + dy) * yScale);
                if (pyD < 0 || pyD >= h) continue;
                int dRowOff = pyD * rowStride;
                for (int ix = 0; ix < 10; ix++) {
                    int pxD = Math.round(offsetX + (60f + 600f * (ix + 0.5f) / 10f) * xScale);
                    if (pxD < 0 || pxD >= w) continue;
                    int off = dRowOff + pxD * pixelStride;
                    if (off + 2 >= limit) continue;
                    float lum = 0.299f * (buf.get(off) & 0xff) + 0.587f * (buf.get(off + 1) & 0xff) + 0.114f * (buf.get(off + 2) & 0xff);
                    if (lum <= 115f) darkCnt++;
                    darkTot++;
                }
            }
            if (darkTot >= 10 && (darkCnt / (float) darkTot) >= darkMin) return true;
        }
        return false;
    }

    static final class BoardHudProbeState {
        boolean boardAnchorSeenOnce;
        int hideStreak;
        boolean hidden;

        void reset() {
            boardAnchorSeenOnce = false;
            hideStreak = 0;
            hidden = false;
        }

        boolean update(boolean exitDoorBlockedByHud, float crimsonPct, boolean blueBarDetected) {
            if (blueBarDetected) {
                if (!exitDoorBlockedByHud && crimsonPct >= 0.22f) {
                    boardAnchorSeenOnce = true;
                }
                hideStreak++;
                if (hideStreak >= 2) hidden = true;
                return hidden;
            }
            // Only a confirmed detail panel hides the strip; the exit icon can
            // disappear during spectating or under a docked HUD.
            if (!exitDoorBlockedByHud && crimsonPct >= 0.22f) boardAnchorSeenOnce = true;
            hideStreak = 0;
            hidden = false;
            return false;
        }
    }
    static int resolveVisualShopSlot(int protocolSlot) {
        return Math.max(0, Math.min(5, 5 - protocolSlot));
    }
    static RectInt computeShopSlotRect(ScreenLayout layout, int visualSlot) {
        return computeShopSlotRect(layout, visualSlot, OverlayCalibration.DEFAULT);
    }
    static RectInt computeShopSlotRect(ScreenLayout layout, int visualSlot, OverlayCalibration cal) {
        return clampRectToScreen(rawShopSlot(layout, visualSlot, clampCalibrationToScreen(layout, cal, false)),
                layout.fullW, layout.fullH);
    }
    static RectInt rawShopSlot(ScreenLayout layout, int visualSlot, OverlayCalibration c) {
        int slot = Math.max(0, Math.min(5, visualSlot));
        float k = c.uiScalePct / 90f;
        float shopMul = c.shopScalePct / 100f;
        float sc = layout.scale * k * shopMul;
        float anchor = (k - 1f) * layout.scale * shopMul;
        int right = layout.gameLeft + layout.gameW;
        return new RectInt(
            Math.round(lastShopX(right, sc, anchor) - (5 - slot) * shopPitch(sc, anchor) + c.shopOffsetXRef * layout.scale),
            Math.round(layout.fullH - 272f * sc - 36f * anchor + c.shopOffsetYRef * layout.scale),
            Math.max(1, Math.round(210f * sc)),
            Math.max(1, Math.round(262f * sc + 36f * anchor))
        );
    }
    static RectInt computeShopStripBounds(ScreenLayout layout) {
        return computeShopStripBounds(layout, OverlayCalibration.DEFAULT);
    }
    static RectInt computeShopStripBounds(ScreenLayout layout, OverlayCalibration cal) {
        RectInt first = computeShopSlotRect(layout, 0, cal), last = computeShopSlotRect(layout, 5, cal);
        int x = Math.max(0, first.x - 6), y = Math.max(0, first.y - 6);
        return new RectInt(x, y, Math.max(0, Math.min(layout.fullW, last.x + last.width + 6) - x),
            Math.max(0, Math.min(layout.fullH, first.y + first.height + 6) - y));
    }

    static boolean rectsOverlap(RectInt a, RectInt b) {
        if (a == null || b == null || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
        return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    }

    static RectInt rectIntersection(RectInt a, RectInt b) {
        if (!rectsOverlap(a, b)) return null;
        int x = Math.max(a.x, b.x);
        int y = Math.max(a.y, b.y);
        int r = Math.min(a.x + a.width, b.x + b.width);
        int bot = Math.min(a.y + a.height, b.y + b.height);
        return (r > x && bot > y) ? new RectInt(x, y, r - x, bot - y) : null;
    }

    /**
     * Returns the maximum number of pass-through overlay rectangles (including {@code rects[index]})
     * that share at least one common pixel, so every overlapping point respects Android 12+'s
     * combined obscuring opacity limit.
     */
    static int maxOverlapDepthForIndex(RectInt[] rects, int index) {
        if (rects == null || index < 0 || index >= rects.length) return 0;
        RectInt base = rects[index];
        if (base == null || base.width <= 0 || base.height <= 0) return 0;
        return maxOverlapDepthSearch(rects, index, 0, base, 1);
    }

    private static int maxOverlapDepthSearch(RectInt[] rects, int selfIndex, int cursor, RectInt current, int depth) {
        int best = depth;
        for (int i = cursor; i < rects.length; i++) {
            if (i == selfIndex) continue;
            RectInt inter = rectIntersection(current, rects[i]);
            if (inter != null) {
                int candidate = maxOverlapDepthSearch(rects, selfIndex, i + 1, inter, depth + 1);
                if (candidate > best) best = candidate;
            }
        }
        return best;
    }

    /**
     * Computes a per-window alpha for {@code layerCount} overlapping {@code FLAG_NOT_TOUCHABLE}
     * overlay windows from the same UID such that {@code 1 - (1 - alpha)^layerCount <= maxObscuringOpacity}.
     */
    static float passThroughOverlayAlpha(float desiredAlpha, float maxObscuringOpacity, int layerCount) {
        if (maxObscuringOpacity <= 0f || desiredAlpha <= 0f) return 0f;
        int n = Math.max(1, layerCount);
        double cap = Math.max(0.0d, Math.min(1.0d, maxObscuringOpacity));
        double perLayer = n == 1
            ? Math.max(0.0d, cap - 0.005d)
            : Math.max(0.0d, 1.0d - Math.pow(Math.max(0.0d, 1.0d - cap), 1.0d / n) - 0.015d);
        if (perLayer <= 0.001d) {
            perLayer = n == 1
                ? cap * 0.95d
                : (1.0d - Math.pow(Math.max(0.0d, 1.0d - cap), 1.0d / n)) * 0.95d;
        }
        float limit = (float) Math.max(0.0d, Math.min(cap, perLayer));
        return Math.min(desiredAlpha, limit);
    }

    /**
     * Resolves a top-docked ribbon window's physical screen rectangle across
     * {@code "left"}, {@code "center"}, and {@code "right"} dock modes so
     * Android 12+ overlapping opacity budgets match true on-screen coordinates.
     */
    static RectInt computeDockedRibbonBounds(
        String dock, int marginX, int y, int width, int height,
        int fullW, int cutoutLeft, int cutoutRight
    ) {
        if (width <= 0 || height <= 0 || fullW <= 0) return null;
        int safeL = Math.max(0, cutoutLeft);
        int safeR = Math.max(0, cutoutRight);
        int usableW = Math.max(width, fullW - safeL - safeR);
        int screenX;
        if ("right".equals(dock)) {
            screenX = Math.max(safeL, fullW - safeR - marginX - width);
        } else if ("left".equals(dock)) {
            screenX = Math.min(Math.max(safeL, fullW - safeR - width), safeL + Math.max(0, marginX));
        } else {
            screenX = safeL + Math.max(0, (usableW - width) / 2);
        }
        return new RectInt(screenX, Math.max(0, y), width, height);
    }

    /**
     * Verifies Android 12+ pass-through overlay safety invariants:
     * window must carry NOT_TOUCHABLE | NOT_FOCUSABLE | NOT_TOUCH_MODAL,
     * and the combined opacity of {@code overlapDepth} co-located layers must not
     * exceed {@code maxObscuringOpacity}.
     */
    static boolean isPassThroughWindowSafe(
        int flags,
        int notTouchableFlag,
        int notFocusableFlag,
        int notTouchModalFlag,
        float appliedAlpha,
        float maxObscuringOpacity,
        int overlapDepth
    ) {
        if ((flags & notTouchableFlag) == 0 || (flags & notFocusableFlag) == 0 || (flags & notTouchModalFlag) == 0) {
            return false;
        }
        if (maxObscuringOpacity <= 0f || appliedAlpha < 0f || appliedAlpha > 1f) {
            return false;
        }
        int n = Math.max(1, overlapDepth);
        double combined = 1.0d - Math.pow(Math.max(0.0d, 1.0d - appliedAlpha), n);
        return combined <= maxObscuringOpacity + 1e-5d;
    }
}
