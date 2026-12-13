package com.prts.stronghold.mobile;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * Comprehensive unit test suite for Android native overlay:
 * - Hot-read rules config (public/catalog/android-overlay-rules.json + slot reload + clamping)
 * - Per-region positive strong-anchor visibility (left & shop independent)
 * - Global modal dark scrim & Gaussian blur veto
 * - Teammate overview allowing independent shop
 * - Calibration empty-ground blind-draw prevention
 * - Background / frame-stall / authorization-loss safe fail-closed degradation
 * - Android 12+ click-through & docked ribbon overlap bounds invariants
 */
public final class OverlayVisibilityRulesTest {
    private static int checks;

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        testCaptureRecoveryAndGuides();
        testTextureBank();
        testHotReadRulesAndClamping();
        testFramePositiveAnchorsAndVetoes();
        testHysteresisAndSafeDegradation();
        testCalibrationNoBlindDraw();
        testOverlayServiceAuthLossTransition();
        testClickThroughAndDockedRibbonBounds();
        System.out.println("OverlayVisibilityRules: " + checks + " checks passed");
    }

    private static void testCaptureRecoveryAndGuides() {
        OverlayVisibilityController.FrameHealth health = new OverlayVisibilityController.FrameHealth();
        health.reset(1000);
        check(!health.needsRebind(4999, 0, 4000, true), "first-frame grace");
        check(health.needsRebind(5000, 0, 4000, true), "first surface rebind");
        check(!health.needsRebind(12999, 0, 4000, true), "backoff");
        check(health.needsRebind(13000, 0, 4000, true) && health.needsRebind(29000, 0, 4000, true), "bounded backoff");
        check(!health.needsRebind(100000, 0, 4000, true), "stop after three attempts");
        check(!health.needsRebind(100010, 100005, 4000, true), "new frame resets budget");
        check(health.needsRebind(104005, 100005, 4000, true), "retry after new stall");
        check(!health.needsRebind(150000, 100005, 4000, false), "no recovery offscreen");
        OverlayVisibilityController c = new OverlayVisibilityController();
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        check("未授权".equals(c.leftStatus()) && c.guidePlan(true).drawLeft && c.guidePlan(true).drawShop,
                "explicit guide draws both without capture while business overlay stays off");
        c.onProjectionStarted(1, 1000);
        check("识别中".equals(c.leftStatus()), "first frame not reported as avoidance");
        c.observeVerdict(1, verdict(true, false, false, ""), 1100, rules);
        c.observeVerdict(1, verdict(true, false, false, ""), 1200, rules);
        check(c.observeVerdict(1, verdict(false, false, false, "no_board_chrome"), 1300, rules).leftVisible,
                "one uncertain sample cannot blink the strip");
        check(!c.observeVerdict(1, verdict(false, false, true, "modal_texture"), 1400, rules).leftVisible
                && c.guidePlan(true).drawLeft && c.guidePlan(true).drawShop, "modal veto immediate, guide independent");
        check(c.checkStall(5000, rules) && "恢复中".equals(c.leftStatus()) && c.guidePlan(true).canStart, "stall is not a modal");
        check(c.stalled(5001, rules), "pick still observes an existing stall");
        c.markCleanFrameRequiredFrom(5010);
        check(c.evaluateCalibrationPlan(true, true, true, true, true, 5011, rules).waitForFreshFrame,
                "drawer pause cannot reject a pick or approve a stale frame");
        c.onProjectionAuthLost(2, 5100);
        c.markCleanFrameRequiredFrom(5110);
        check("重新授权".equals(c.leftStatus()) && c.guidePlan(true).canStart && !c.guidePlan(false).canStart,
                "revoked token never required for a safe guide");
        AndroidOverlayGeometry.ScreenLayout layout = AndroidOverlayGeometry.computeScreenLayout(2750,1260,126,0,-1,2.4f,-1,-1,1);
        check(layout.gameLeft == 126 && layout.gameW == 2624, "asymmetric notch is not doubled");
    }

    private static void testTextureBank() throws Exception {
        byte[] bytes = Files.readAllBytes(new File("public/" + OverlayTextures.PATH).toPath());
        OverlayTextures textures = OverlayTextures.read(new ByteArrayInputStream(bytes));
        org.json.JSONObject cfg = new org.json.JSONObject(new String(bytes, StandardCharsets.UTF_8));
        org.json.JSONArray rows = cfg.getJSONArray("templates");
        int pitch = 1200 * 4 + 32;
        ByteBuffer rgba = ByteBuffer.allocate(pitch * 688);
        check(!textures.veto(rgba,1200,688,pitch,4,0,1200), "constant pixels are not a match");
        for (int i=0; i<2; i++) {
            org.json.JSONArray row = rows.getJSONArray(i);
            byte[] gray = java.util.Base64.getDecoder().decode(row.getString(9));
            for (int k=0; k<gray.length; k++) {
                int x = row.getInt(1)+k%row.getInt(3)*row.getInt(5)+2;
                int y = 344+row.getInt(2)+k/row.getInt(3)*row.getInt(5)-3;
                for (int c=0; c<3; c++) rgba.put(y*pitch+x*4+c, gray[k]);
            }
            check(textures.veto(rgba,1200,688,pitch,4,0,1200) == (i==1), "two shifted labels required");
        }
        org.json.JSONArray banner = rows.getJSONArray(rows.length()-1);
        byte[] image = java.util.Base64.getDecoder().decode(banner.getString(9));
        ByteBuffer center = ByteBuffer.allocate(384*216*4);
        for (int k=0; k<image.length; k++) {
            int pos = (banner.getInt(2)+k/banner.getInt(3))*384+banner.getInt(1)+k%banner.getInt(3);
            for (int c=0; c<3; c++) center.put(pos*4+c, image[k]);
        }
        check(textures.veto(center,384,216,384*4,4,0,384), "independent center banner");
        rows.getJSONArray(0).put(3,9999);
        try {
            OverlayTextures.read(new ByteArrayInputStream(cfg.toString().getBytes(StandardCharsets.UTF_8)));
            throw new AssertionError("oversize template accepted");
        } catch (java.io.IOException expected) { checks++; }
    }

    private static void testHotReadRulesAndClamping() throws Exception {
        OverlayVisibilityRules.clearCacheForTests();
        // 1. Load actual repository rules JSON
        File repoRules = new File("public/catalog/android-overlay-rules.json");
        if (repoRules.isFile()) {
            OverlayVisibilityRules loaded = OverlayVisibilityRules.loadFromFile(repoRules);
            check(loaded.schemaVersion == 1, "rules schemaVersion=1");
            check(loaded.safeDegradeOnBackground && loaded.safeDegradeOnFrameStall && loaded.safeDegradeOnAuthLost,
                "all safe-degrade switches enabled by default");
            check(loaded.calibrationRequireVisualAnchor, "calibration requires visual anchor by default");
            check(loaded.allowShopDuringTeammateOverview, "teammate overview allows independent shop");
            check(loaded.minMatchedPortraits == 2 && loaded.shopMinSlots == 3, "positive strong anchor minimums");
            check(loaded.frameStallMs >= 1500L && loaded.probeIntervalMs >= 150L, "sane timing bounds");
        }

        // 2. Hot-update slot takes precedence over builtin assets and reloads automatically on modification
        File tmpRoot = Files.createTempDirectory("prts-overlay-rules-test").toFile();
        try {
            String builtinJson = "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":2400},\"hysteresis\":{\"leftShowFrames\":2}}";
            HotUpdateManager.Assets builtin = name -> new ByteArrayInputStream(builtinJson.getBytes(StandardCharsets.UTF_8));

            OverlayVisibilityRules fromBuiltin = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(fromBuiltin.frameStallMs == 2400L && fromBuiltin.source.startsWith("asset:"), "falls back to builtin when slot lacks rules");

            File catalogDir = new File(tmpRoot, "catalog");
            catalogDir.mkdirs();
            File slotFile = new File(catalogDir, "android-overlay-rules.json");
            String hotV1 = "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":3100},\"hysteresis\":{\"leftShowFrames\":3},\"safety\":{\"calibrationRequireVisualAnchor\":false}}";
            Files.write(slotFile.toPath(), hotV1.getBytes(StandardCharsets.UTF_8));

            OverlayVisibilityRules fromHotV1 = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(fromHotV1.frameStallMs == 3100L && fromHotV1.leftShowFrames == 3 && !fromHotV1.calibrationRequireVisualAnchor
                    && fromHotV1.source.startsWith("hot:"), "hot-update slot overrides builtin rules");

            String hotV2 = "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":1900},\"hysteresis\":{\"leftShowFrames\":1},\"safety\":{\"calibrationRequireVisualAnchor\":true}}";
            Files.write(slotFile.toPath(), hotV2.getBytes(StandardCharsets.UTF_8));
            slotFile.setLastModified(slotFile.lastModified() + 2000L);

            OverlayVisibilityRules fromHotV2 = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(fromHotV2.frameStallMs == 1900L && fromHotV2.leftShowFrames == 1 && fromHotV2.calibrationRequireVisualAnchor,
                "hot-reload detects updated file inside slot");

            // 3. Malformed JSON, wrong schema, and extreme out-of-range values safely clamp/fallback
            OverlayVisibilityRules badJson = OverlayVisibilityRules.fromJson("{not valid json");
            check(badJson == OverlayVisibilityRules.defaults(), "malformed JSON falls back to defaults");
            OverlayVisibilityRules badSchema = OverlayVisibilityRules.fromJson("{\"schemaVersion\":99}");
            check(badSchema == OverlayVisibilityRules.defaults(), "unsupported schema falls back to defaults");
            OverlayVisibilityRules clamped = OverlayVisibilityRules.fromJson(
                "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":-5,\"probeIntervalMs\":1},"
                + "\"leftAnchor\":{\"minMatchedPortraits\":0},\"shopAnchor\":{\"minSlots\":99},"
                + "\"rois\":{\"blurTop\":[500,500,100,100]}}");
            check(clamped.frameStallMs == 800L && clamped.probeIntervalMs == 80L, "timing clamped to safe minimums");
            check(clamped.minMatchedPortraits == 1 && clamped.shopMinSlots == 4, "anchor counts clamped to safe bounds");
            check(clamped.roiBlurTop[0] == 180f && clamped.roiBlurTop[2] == 1620f, "invalid ROI falls back to default");
        } finally {
            HotUpdateFiles.removeSlot(tmpRoot);
            OverlayVisibilityRules.clearCacheForTests();
        }
    }

    private static void fillRect(ByteBuffer buf, int stride, int w, int h, int x0, int y0, int x1, int y1,
                                 int r, int g, int b, boolean bgra) {
        int ax = Math.max(0, x0), bx = Math.min(w, x1);
        int ay = Math.max(0, y0), by = Math.min(h, y1);
        byte c0 = (byte) (bgra ? b : r);
        byte c1 = (byte) g;
        byte c2 = (byte) (bgra ? r : b);
        for (int y = ay; y < by; y++) {
            int row = y * stride;
            for (int x = ax; x < bx; x++) {
                int off = row + x * 4;
                buf.put(off, c0);
                buf.put(off + 1, c1);
                buf.put(off + 2, c2);
                buf.put(off + 3, (byte) 255);
            }
        }
    }

    private static void paintCheckerTextures(ByteBuffer buf, int stride, int w, int h, int baseR, int baseG, int baseB,
                                             int contrast, boolean bgra) {
        for (int y = 0; y < h; y++) {
            int row = y * stride;
            for (int x = 0; x < w; x++) {
                int delta = (((x / 6) + (y / 6)) & 1) == 0 ? contrast : -contrast;
                int r = Math.max(0, Math.min(255, baseR + delta));
                int g = Math.max(0, Math.min(255, baseG + delta));
                int b = Math.max(0, Math.min(255, baseB + delta));
                int off = row + x * 4;
                buf.put(off, (byte) (bgra ? b : r));
                buf.put(off + 1, (byte) g);
                buf.put(off + 2, (byte) (bgra ? r : b));
                buf.put(off + 3, (byte) 255);
            }
        }
    }

    private static void paintExitDoor(ByteBuffer buf, int stride, int w, int h, int leftInset, float sc, boolean bgra) {
        fillRect(buf, stride, w, h,
            leftInset + Math.round(42 * sc), Math.round(34 * sc),
            leftInset + Math.round(144 * sc), Math.round(120 * sc),
            168, 26, 32, bgra);
    }

    private static void paintClock(ByteBuffer buf, int stride, int w, int h, int rightInset, float sc,
                                   String mode, boolean bgra) {
        int rightEdge = w - rightInset;
        int x0 = Math.round(rightEdge - 200 * sc);
        int x1 = Math.round(rightEdge - 90 * sc);
        int y0 = Math.round(38 * sc);
        int y1 = Math.round(112 * sc);
        if ("white".equals(mode)) {
            fillRect(buf, stride, w, h, x0, y0, x1, y1, 228, 232, 238, bgra);
            fillRect(buf, stride, w, h, x0 + Math.round(25 * sc), y0 + Math.round(16 * sc),
                x0 + Math.round(52 * sc), y1 - Math.round(16 * sc), 40, 82, 165, bgra);
        } else if ("amber".equals(mode)) {
            fillRect(buf, stride, w, h, x0, y0, x1, y1, 224, 168, 38, bgra);
        } else if ("loading".equals(mode)) {
            fillRect(buf, stride, w, h, x0, y0, x1, y1, 220, 232, 240, bgra);
            fillRect(buf, stride, w, h, x0 + Math.round(16 * sc), y0 + Math.round(18 * sc),
                x1 - Math.round(16 * sc), y0 + Math.round(52 * sc), 55, 190, 245, bgra);
        } else {
            fillRect(buf, stride, w, h, x0, y0, x1, y1, 46, 52, 60, bgra);
        }
    }

    private static void paintPortraits(ByteBuffer buf, int stride, int w, int h, int leftInset, float sc,
                                       int count, int rimR, int rimG, int rimB, boolean bgra) {
        for (int i = 0; i < count; i++) {
            int top = Math.round(h * 0.5f + (207.5f + (i + (4 - count) * 0.5f) * 126.2f - 540f) * sc);
            int x = leftInset + Math.round(34f * sc);
            int side = Math.round(107f * sc);
            // Dark outer gutter
            fillRect(buf, stride, w, h, Math.max(0, x - Math.round(18 * sc)), top - 4, x, top + side + 4, 24, 28, 34, bgra);
            // Rim + portrait interior
            fillRect(buf, stride, w, h, x, top, x + side, top + side, rimR, rimG, rimB, bgra);
            fillRect(buf, stride, w, h, x + 3, top + 3, x + side - 3, top + side - 3, 95, 76, 118, bgra);
            // Bottom HP bar: dark backdrop + blue rook icon + crisp white digits
            int hpTop = top + Math.round(85 * sc);
            fillRect(buf, stride, w, h, x + 2, hpTop, x + side - 2, top + side - 1, 18, 22, 30, bgra);
            fillRect(buf, stride, w, h, x + Math.round(18 * sc), hpTop + 3, x + Math.round(36 * sc), top + side - 3, 45, 142, 225, bgra);
            fillRect(buf, stride, w, h, x + Math.round(48 * sc), hpTop + 4, x + Math.round(82 * sc), top + side - 4, 238, 242, 248, bgra);
        }
    }

    private static void paintShopShelf(ByteBuffer buf, int stride, int w, int h, int rightInset, float base,
                                       int uiScalePct, int liveCards, int emptySlots, boolean bgra) {
        float sc = base * uiScalePct / 90f;
        float x = (w - rightInset) - 459f * sc - 72f * (sc - base);
        float y = h - 272f * sc - 36f * (sc - base);
        int ctrlX = Math.round(x + 228f * sc);
        // Wallet dark pill + gold coin
        fillRect(buf, stride, w, h, ctrlX, Math.round(y), ctrlX + Math.round(182 * sc), Math.round(y + 42 * sc), 12, 14, 18, bgra);
        fillRect(buf, stride, w, h, ctrlX + Math.round(24 * sc), Math.round(y + 4 * sc),
            ctrlX + Math.round(62 * sc), Math.round(y + 34 * sc), 235, 178, 36, bgra);
        // Collapse button neutral dark panel + bright glyph
        fillRect(buf, stride, w, h, ctrlX, h - Math.round(82 * sc), ctrlX + Math.round(182 * sc), h - Math.round(28 * sc), 38, 40, 44, bgra);
        fillRect(buf, stride, w, h, ctrlX + Math.round(28 * sc), h - Math.round(68 * sc),
            ctrlX + Math.round(98 * sc), h - Math.round(46 * sc), 228, 230, 232, bgra);

        for (int slot = 0; slot < Math.min(4, liveCards + emptySlots); slot++) {
            int sx = Math.round(x - slot * 220f * sc);
            if (slot < liveCards) {
                fillRect(buf, stride, w, h, sx, Math.round(y), sx + Math.round(210 * sc), Math.round(y + 248 * sc), 130, 134, 142, bgra);
                fillRect(buf, stride, w, h, sx + Math.round(18 * sc), Math.round(y + 18 * sc),
                    sx + Math.round(66 * sc), Math.round(y + 72 * sc), 18, 20, 24, bgra);
            } else {
                // Dark navy NO-INFO empty slot
                fillRect(buf, stride, w, h, sx, Math.round(y), sx + Math.round(210 * sc), Math.round(y + 248 * sc), 28, 44, 86, bgra);
            }
        }
    }

    private static void testFramePositiveAnchorsAndVetoes() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        int w = 1920, h = 1080, stride = w * 4 + 32;

        // 1. Prep board (RGBA padded + BGRA): 2 live cards + 2 NO-INFO empty slots, colored PRTS rim on portraits -> L=1, S=1
        for (boolean bgra : new boolean[]{false, true}) {
            ByteBuffer prep = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(prep, stride, w, h, 152, 138, 108, 26, bgra);
            paintExitDoor(prep, stride, w, h, 0, 1f, bgra);
            paintClock(prep, stride, w, h, 0, 1f, "white", bgra);
            paintPortraits(prep, stride, w, h, 0, 1f, 4, 48, 215, 240, bgra); // colored cyan rim (PRTS overlay self-capture)
            paintShopShelf(prep, stride, w, h, 0, 1f, 100, 2, 2, bgra);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateFrame(
                prep, prep.limit(), w, h, stride, 4,
                bgra ? OverlayFrameVisibility.PixelOrder.BGRA : OverlayFrameVisibility.PixelOrder.RGBA,
                0, 0, 0, 0, false, false, 100, rules);
            check(!v.globalVeto && v.leftAllowed && v.shopAllowed && v.matchedPortraitSlots >= 4 && v.matchedShopSlots == 4,
                "prep board passes both left and shop positive anchors (bgra=" + bgra + ")");
        }

        // 2. Combat board (no shop, TV blink dark/off): L=1, S=0
        {
            ByteBuffer combat = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(combat, stride, w, h, 146, 134, 102, 26, false);
            paintExitDoor(combat, stride, w, h, 0, 1f, false);
            paintClock(combat, stride, w, h, 0, 1f, "off", false);
            paintPortraits(combat, stride, w, h, 0, 1f, 3, 240, 240, 240, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                combat, combat.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(!v.globalVeto && v.leftAllowed && !v.shopAllowed,
                "combat board with TV blink keeps left visible and hides shop");
        }

        // 3. Teammate Overview: exit crisp, center+lower covered by dark teammate cards, shop open -> L=0, S=1!
        {
            ByteBuffer overview = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(overview, stride, w, h, 146, 134, 102, 26, false);
            paintExitDoor(overview, stride, w, h, 0, 1f, false);
            paintClock(overview, stride, w, h, 0, 1f, "white", false);
            // Dark horizontal teammate summary rows covering board center & lower-mid
            fillRect(overview, stride, w, h, 150, 190, 1840, 745, 22, 26, 34, false);
            paintShopShelf(overview, stride, w, h, 0, 1f, 100, 1, 3, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                overview, overview.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(!v.globalVeto && !v.leftAllowed && v.shopAllowed && v.teammateOverviewLikely,
                "teammate overview hides left while independently allowing shop");
            // Same even when ribbon is docked left (exitBlocked=true)
            OverlayFrameVisibility.FrameVerdict vBlocked = OverlayFrameVisibility.evaluateRgbaFrame(
                overview, overview.limit(), w, h, stride, 4, 0, 0, 0, 0, true, false, 100, rules);
            check(!vBlocked.globalVeto && !vBlocked.leftAllowed && vBlocked.shopAllowed,
                "teammate overview with left-docked ribbon still allows independent shop");
        }

        // 4. Global Gaussian Blur Modal (smooth blurred gradients top & bottom, even with exit/center blobs) -> globalVeto!
        {
            ByteBuffer blurred = ByteBuffer.allocate(stride * h);
            fillRect(blurred, stride, w, h, 0, 0, w, h, 96, 88, 76, false);
            fillRect(blurred, stride, w, h, 0, 290, w, 720, 16, 18, 22, false);
            paintExitDoor(blurred, stride, w, h, 0, 1f, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                blurred, blurred.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(v.globalVeto && "modal_blur".equals(v.vetoReason) && !v.leftAllowed && !v.shopAllowed,
                "Gaussian-blurred modal triggers global blur veto");
        }

        // 5. Global Modal Dark Scrim (Equipment Supply: exit dimmed/gone + dark center cards, even if portraits still present!) -> globalVeto!
        {
            ByteBuffer supply = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(supply, stride, w, h, 42, 40, 38, 20, false);
            fillRect(supply, stride, w, h, 260, 140, 1680, 960, 20, 22, 26, false);
            paintPortraits(supply, stride, w, h, 0, 1f, 4, 230, 230, 230, false);
            paintShopShelf(supply, stride, w, h, 0, 1f, 100, 2, 2, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                supply, supply.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(v.globalVeto && "modal_dark_scrim".equals(v.vetoReason) && !v.leftAllowed && !v.shopAllowed,
                "modal dark scrim globally vetoes BOTH left and shop even if portraits/shop peek behind");
        }

        // 6. Foreign dark window covering center (shop closed, exit & portraits still peeking on far left) -> globalVeto!
        {
            ByteBuffer foreign = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(foreign, stride, w, h, 150, 138, 108, 26, false);
            paintExitDoor(foreign, stride, w, h, 0, 1f, false);
            paintPortraits(foreign, stride, w, h, 0, 1f, 4, 240, 240, 240, false);
            fillRect(foreign, stride, w, h, 310, 180, 1520, 760, 18, 20, 28, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                foreign, foreign.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(v.globalVeto && "foreign_occluder".equals(v.vetoReason) && !v.leftAllowed && !v.shopAllowed,
                "foreign dark window triggers global occluder veto");
        }

        // 7. Battle-end / transition loading clock (>>> LOADING sky cyan) -> L=0, S=0
        {
            ByteBuffer loading = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(loading, stride, w, h, 128, 118, 94, 24, false);
            paintExitDoor(loading, stride, w, h, 0, 1f, false);
            paintClock(loading, stride, w, h, 0, 1f, "loading", false);
            paintPortraits(loading, stride, w, h, 0, 1f, 4, 240, 240, 240, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                loading, loading.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(!v.leftAllowed && !v.shopAllowed && v.clockLoading,
                "battle-end / transition loading clock suppresses left companion");
        }

        // 8. Collapsed shop (wallet + button present, 0 shelf slots) -> S=0
        {
            ByteBuffer collapsed = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(collapsed, stride, w, h, 150, 138, 108, 26, false);
            paintExitDoor(collapsed, stride, w, h, 0, 1f, false);
            paintClock(collapsed, stride, w, h, 0, 1f, "amber", false);
            paintPortraits(collapsed, stride, w, h, 0, 1f, 2, 240, 240, 240, false);
            paintShopShelf(collapsed, stride, w, h, 0, 1f, 100, 0, 0, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                collapsed, collapsed.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(v.leftAllowed && !v.shopAllowed && v.shopControlsPresent && v.matchedShopSlots == 0,
                "collapsed shop (controls only, 0 slots) does not draw shop highlights; 2-player urgent amber clock allows left");
        }

        // 9. Dark map (bf-05 style: dark far-left cliff edge, illuminated mid-board) + 20:9 asymmetric left notch bar -> L=1, S=1
        {
            int uwW = 2400, uwH = 1080, uwStride = uwW * 4;
            int notchL = 120;
            ByteBuffer darkMap = ByteBuffer.allocate(uwStride * uwH);
            paintCheckerTextures(darkMap, uwStride, uwW, uwH, 128, 120, 118, 22, false);
            fillRect(darkMap, uwStride, uwW, uwH, 0, 0, notchL, uwH, 0, 0, 0, false); // left black bar
            fillRect(darkMap, uwStride, uwW, uwH, notchL + 150, 200, notchL + 410, 700, 32, 34, 42, false); // dark left cliff on bf-05
            paintExitDoor(darkMap, uwStride, uwW, uwH, notchL, 1f, false);
            paintClock(darkMap, uwStride, uwW, uwH, 0, 1f, "white", false);
            paintPortraits(darkMap, uwStride, uwW, uwH, notchL, 0.95f, 4, 240, 240, 240, false);
            paintShopShelf(darkMap, uwStride, uwW, uwH, 0, 1f, 95, 3, 1, false);
            OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(
                darkMap, darkMap.limit(), uwW, uwH, uwStride, 4, notchL, 0, notchL, 0, false, false, 95, rules);
            check(!v.globalVeto && v.leftAllowed && v.shopAllowed,
                "dark map left cliff + 20:9 left notch bar + 95% UI scale passes cleanly");
        }

        // 10. All-black & invalid buffer -> globalVeto
        {
            ByteBuffer black = ByteBuffer.allocate(stride * h);
            OverlayFrameVisibility.FrameVerdict vb = OverlayFrameVisibility.evaluateRgbaFrame(
                black, black.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(vb.globalVeto && "all_black".equals(vb.vetoReason), "all-black frame vetoed");
            OverlayFrameVisibility.FrameVerdict vi = OverlayFrameVisibility.evaluateRgbaFrame(
                black, 64, w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
            check(vi.globalVeto && "invalid_buffer".equals(vi.vetoReason), "truncated buffer vetoed");
        }
    }

    private static OverlayFrameVisibility.FrameVerdict verdict(boolean left, boolean shop, boolean globalVeto, String reason) {
        return new OverlayFrameVisibility.FrameVerdict(
            left, shop, globalVeto, reason, left ? "ok" : reason, shop ? "ok" : reason,
            left ? 4 : 0, shop ? 4 : 0, shop, false, !globalVeto, left, false,
            !globalVeto && !left && shop, 0.25f, 0.15f, 0.10f, 0.10f, 0.80f, 0.01f, null, null);
    }

    private static void testHysteresisAndSafeDegradation() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        OverlayVisibilityController ctrl = new OverlayVisibilityController();
        long gen = 10L;

        // Starts IDLE: pure VPN mode allowed unless requireVisualAnchorWhenIdle=true
        check(!ctrl.isLeftAllowed(100L, rules) && !ctrl.isShopAllowed(100L, rules),
            "IDLE must not show unverified frames");

        // Projection started -> fail-closed until positive-anchor frames confirm
        ctrl.onProjectionStarted(gen, 1000L);
        check(!ctrl.isLeftAllowed(1000L, rules) && !ctrl.isShopAllowed(1000L, rules),
            "ACTIVE starts fail-closed until positive anchors observed");

        // Frame 1 prep: both require two positive samples
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 1220L, rules);
        check(!ctrl.isLeftAllowed(1220L, rules) && !ctrl.isShopAllowed(1220L, rules), "left debounces 1st show tick");
        // Frame 2 prep: both visible
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 1440L, rules);
        check(ctrl.isLeftAllowed(1440L, rules) && ctrl.isShopAllowed(1440L, rules), "both visible after hysteresis");

        OverlayVisibilityRules paused = OverlayVisibilityRules.fromJson("{\"schemaVersion\":1,\"enabled\":false}");
        check(!ctrl.isLeftAllowed(1441L, paused) && !ctrl.isShopAllowed(1441L, paused)
            && !ctrl.evaluateCalibrationPlan(null, true, true, true, true, 1441L, paused).canStart, "signed pause closes both regions and calibration");
        check(!ctrl.evaluateCalibrationPlan(null, false, false, true, false, 1441L, rules).canStart, "no match despite similar screen");
        ctrl.observeVerdict(gen, verdict(false, false, true, "old"), 1100L, rules);
        check(ctrl.isLeftAllowed(1442L, rules), "out of order frame ignored");
        // Stale generation frame ignored
        ctrl.observeVerdict(gen - 1L, verdict(false, false, true, "modal_blur"), 1500L, rules);
        check(ctrl.isLeftAllowed(1500L, rules) && ctrl.isShopAllowed(1500L, rules), "stale generation ignored");

        // Teammate overview (left=false, shop=true): left hides immediately, shop stays visible!
        ctrl.observeVerdict(gen, verdict(false, true, false, "overview"), 1660L, rules);
        check(!ctrl.isLeftAllowed(1660L, rules) && ctrl.isShopAllowed(1660L, rules), "negative evidence clears immediately");
        ctrl.observeVerdict(gen, verdict(false, true, false, "overview"), 1880L, rules);
        check(!ctrl.isLeftAllowed(1880L, rules) && ctrl.isShopAllowed(1880L, rules),
            "teammate overview hides left while keeping shop independently visible");

        // Return to prep -> left recovers
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 2100L, rules);
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 2320L, rules);
        check(ctrl.isLeftAllowed(2320L, rules) && ctrl.isShopAllowed(2320L, rules), "prep recovers left");

        // Global modal blur/scrim -> IMMEDIATE hide in 1 tick (modalHideFrames=1)
        ctrl.observeVerdict(gen, verdict(false, false, true, "modal_blur"), 2540L, rules);
        check(!ctrl.isLeftAllowed(2540L, rules) && !ctrl.isShopAllowed(2540L, rules),
            "global modal veto hides both regions immediately");

        // Recover back to prep
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 2760L, rules);
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 2980L, rules);
        check(ctrl.isLeftAllowed(2980L, rules) && ctrl.isShopAllowed(2980L, rules), "recovered after modal closed");

        // Frame stall past frameStallMs -> safe fail-closed degradation!
        long stalledAt = 2980L + rules.frameStallMs + 50L;
        check(!ctrl.isLeftAllowed(stalledAt, rules) && !ctrl.isShopAllowed(stalledAt, rules)
                && ctrl.state() == OverlayVisibilityController.CaptureState.STALLED,
            "frame stall safely degrades both regions to hidden");

        // A ribbon click or another HUD reader may have detected the stall first.
        check(!ctrl.checkStall(stalledAt + 1L, rules) && ctrl.consumeStallRefresh(stalledAt + 2L, rules),
            "ordinary watchdog still withdraws both windows after a ribbon query");
        check(!ctrl.consumeStallRefresh(stalledAt + 3L, rules) && ctrl.stalled(stalledAt + 4L, rules),
            "refresh once per stall without masking the picker timeout");

        // Fresh frames resume -> automatically recovers from STALLED
        ctrl.observeVerdict(gen, verdict(true, false, false, ""), stalledAt + 200L, rules);
        ctrl.observeVerdict(gen, verdict(true, false, false, ""), stalledAt + 420L, rules);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.ACTIVE
                && ctrl.isLeftAllowed(stalledAt + 420L, rules) && !ctrl.isShopAllowed(stalledAt + 420L, rules),
            "fresh combat frames auto-recover left without showing closed shop");

        // Background cut -> immediate fail-closed; foreground resume stays closed until fresh frames
        gen++;
        ctrl.onBackgrounded(gen, stalledAt + 600L);
        check(!ctrl.isLeftAllowed(stalledAt + 600L, rules) && !ctrl.isShopAllowed(stalledAt + 600L, rules)
                && ctrl.state() == OverlayVisibilityController.CaptureState.BACKGROUNDED,
            "background hides both regions immediately");
        gen++;
        ctrl.onForegroundResumed(gen, stalledAt + 900L);
        check(!ctrl.isLeftAllowed(stalledAt + 900L, rules) && !ctrl.isShopAllowed(stalledAt + 900L, rules),
            "foreground resume stays closed until fresh frames confirm");
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), stalledAt + 1100L, rules);
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), stalledAt + 1320L, rules);
        check(ctrl.isLeftAllowed(stalledAt + 1320L, rules) && ctrl.isShopAllowed(stalledAt + 1320L, rules),
            "confirmed foreground frames re-enable overlays");

        // Authorization lost (MediaProjection onStop) -> fail-closed AUTH_LOST, cannot accept frames until re-authorized
        gen++;
        ctrl.onProjectionAuthLost(gen, stalledAt + 1500L);
        check(!ctrl.isLeftAllowed(stalledAt + 1500L, rules) && !ctrl.isShopAllowed(stalledAt + 1500L, rules)
                && ctrl.state() == OverlayVisibilityController.CaptureState.AUTH_LOST,
            "auth loss degrades both regions fail-closed");
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), stalledAt + 1700L, rules);
        check(!ctrl.isLeftAllowed(stalledAt + 1700L, rules) && !ctrl.isShopAllowed(stalledAt + 1700L, rules),
            "AUTH_LOST ignores stray verdicts until fresh authorization");
    }

    private static void testCalibrationNoBlindDraw() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        OverlayVisibilityController ctrl = new OverlayVisibilityController();

        // 1. IDLE with default calibrationRequireVisualAnchor=true -> NEVER blind-draws
        OverlayVisibilityController.CalibrationPlan pIdle = ctrl.evaluateCalibrationPlan(
            null, true, true, true, true, 1000L, rules);
        check(!pIdle.canStart && !pIdle.waitForFreshFrame && !pIdle.drawLeft && !pIdle.drawShop && !pIdle.blockNotice.isEmpty(),
            "IDLE refuses empty-ground calibration when visual anchor required");

        // 2. IDLE with config calibrationRequireVisualAnchor=false -> still strictly forbids empty ground!
        OverlayVisibilityRules noVisualReq = OverlayVisibilityRules.fromJson(
            "{\"schemaVersion\":1,\"safety\":{\"calibrationRequireVisualAnchor\":false}}");
        OverlayVisibilityController.CalibrationPlan pNoMatch = ctrl.evaluateCalibrationPlan(
            null, false, false, true, false, 1000L, noVisualReq);
        check(!pNoMatch.canStart, "no-match lobby refuses wireframe even without visual requirement");
        OverlayVisibilityController.CalibrationPlan pCombatShop = ctrl.evaluateCalibrationPlan(
            Boolean.FALSE, true, true, true, false, 1000L, noVisualReq);
        check(!pCombatShop.canStart, "combat phase refuses shop pick even without visual requirement");
        OverlayVisibilityController.CalibrationPlan pCombatWire = ctrl.evaluateCalibrationPlan(
            null, true, true, true, false, 1000L, noVisualReq);
        check(!pCombatWire.canStart && !pCombatWire.drawLeft && !pCombatWire.drawShop,
            "unverified combat never draws either region");

        // 3. ACTIVE just after drawer collapse -> waits for clean unobstructed frame (zero blind draw while waiting!)
        long gen = 1L;
        ctrl.onProjectionStarted(gen, 2000L);
        ctrl.markCleanFrameRequiredFrom(2100L);
        OverlayVisibilityController.CalibrationPlan pWait = ctrl.evaluateCalibrationPlan(
            null, true, true, true, true, 2100L, rules);
        check(!pWait.canStart && pWait.waitForFreshFrame && !pWait.drawLeft && !pWait.drawShop,
            "waits for fresh unobstructed frame after drawer collapse");

        // 4. Fresh combat frame (L=1, S=0) -> wireframe draws left only; shop pick refused; left pick allowed
        ctrl.observeVerdict(gen, verdict(true, false, false, ""), 2320L, rules);
        OverlayVisibilityController.CalibrationPlan pActCombat = ctrl.evaluateCalibrationPlan(
            null, true, true, true, false, 2350L, rules);
        check(pActCombat.canStart && pActCombat.drawLeft && !pActCombat.drawShop,
            "verified combat frame draws left wireframe only, zero shop empty-ground boxes");
        check(!ctrl.evaluateCalibrationPlan(Boolean.FALSE, true, true, true, false, 2350L, rules).canStart,
            "verified combat frame refuses shop two-point pick");
        check(ctrl.evaluateCalibrationPlan(Boolean.TRUE, true, true, true, false, 2350L, rules).canStart,
            "verified combat frame allows left two-point pick");

        // 5. Fresh teammate overview frame (L=0, S=1) -> wireframe draws shop only; left pick refused; shop pick allowed
        ctrl.observeVerdict(gen, verdict(false, true, false, "overview"), 2540L, rules);
        OverlayVisibilityController.CalibrationPlan pOverview = ctrl.evaluateCalibrationPlan(
            null, true, true, true, true, 2560L, rules);
        check(pOverview.canStart && !pOverview.drawLeft && pOverview.drawShop,
            "teammate overview draws shop wireframe only");
        check(!ctrl.evaluateCalibrationPlan(Boolean.TRUE, true, true, true, true, 2560L, rules).canStart,
            "teammate overview refuses left pick");
        check(ctrl.evaluateCalibrationPlan(Boolean.FALSE, true, true, true, true, 2560L, rules).canStart,
            "teammate overview allows shop pick");

        // 6. Global modal / blur veto -> ALL calibration blocked
        ctrl.observeVerdict(gen, verdict(false, false, true, "modal_dark_scrim"), 2760L, rules);
        check(!ctrl.evaluateCalibrationPlan(null, true, true, true, true, 2780L, rules).canStart,
            "modal dark scrim blocks calibration wireframe");

        // 7. Frame stall / background / auth loss -> ALL calibration blocked
        ctrl.observeVerdict(gen, verdict(true, true, false, ""), 3000L, rules);
        check(ctrl.evaluateCalibrationPlan(null, true, true, true, true, 3050L, rules).canStart, "fresh prep allows both");
        check(!ctrl.evaluateCalibrationPlan(null, true, true, true, true, 3000L + rules.frameStallMs + 100L, rules).canStart,
            "stalled frame blocks calibration");
        ctrl.onBackgrounded(++gen, 7000L);
        check(!ctrl.evaluateCalibrationPlan(null, true, true, true, true, 7050L, rules).canStart,
            "backgrounded capture blocks calibration");
        ctrl.onProjectionAuthLost(++gen, 7200L);
        check(!ctrl.evaluateCalibrationPlan(null, true, true, true, true, 7250L, rules).canStart,
            "auth loss blocks calibration");
    }

    private static void testOverlayServiceAuthLossTransition() {
        OverlayService.resetHudPrefsForTests();
        OverlayVisibilityController ctrl = OverlayService.visibilityControllerForTests();
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();

        OverlayService.onVisualProjectionStarted(1000L);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.ACTIVE, "projection start activates controller");

        // Shared app goes to background, then system revokes MediaProjection (onStop)
        OverlayService.onSharedContentVisibility(false);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.BACKGROUNDED, "background sets BACKGROUNDED");
        OverlayService.onVisualProjectionStopped(false, true);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.AUTH_LOST
                && !ctrl.isLeftAllowed(1500L, rules) && !ctrl.isShopAllowed(1500L, rules),
            "system revocation after background degrades to AUTH_LOST without falsely restoring visibility");

        check("revoked".equals(CovenantScanService.alignmentStatus()) && ctrl.guidePlan(true).drawShop,
            "the calibration panel reports lost consent without disabling manual guides");

        // Explicit user stop resets to IDLE
        OverlayService.onVisualProjectionStarted(2000L);
        OverlayService.onVisualProjectionStopped(true, false);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.IDLE && "idle".equals(CovenantScanService.alignmentStatus()),
            "user-initiated stop returns to IDLE without a reauthorization warning");
        OverlayService.resetHudPrefsForTests();
    }

    private static void testClickThroughAndDockedRibbonBounds() {
        // 1. Docked ribbon bounds accurately compute physical X for left, center, and right docks
        AndroidOverlayGeometry.RectInt leftR = AndroidOverlayGeometry.computeDockedRibbonBounds("left", 30, 20, 420, 72, 2400, 108, 0);
        AndroidOverlayGeometry.RectInt centerR = AndroidOverlayGeometry.computeDockedRibbonBounds("center", 0, 20, 420, 72, 2400, 108, 0);
        AndroidOverlayGeometry.RectInt rightR = AndroidOverlayGeometry.computeDockedRibbonBounds("right", 40, 20, 420, 72, 2400, 108, 0);
        check(leftR != null && leftR.x == 138, "left-docked ribbon honors left cutout + margin");
        check(centerR != null && centerR.x == 108 + (2400 - 108 - 420) / 2, "center-docked ribbon centers within usable width");
        check(rightR != null && rightR.x == 2400 - 40 - 420, "right-docked ribbon aligns flush right");

        // 2. Overlap budget across 4 pass-through windows (left + shop + locked ribbon + calibration preview)
        AndroidOverlayGeometry.RectInt fullCal = new AndroidOverlayGeometry.RectInt(0, 0, 2400, 1080);
        AndroidOverlayGeometry.RectInt leftBox = new AndroidOverlayGeometry.RectInt(150, 20, 380, 620);
        AndroidOverlayGeometry.RectInt shopBox = new AndroidOverlayGeometry.RectInt(150, 560, 1200, 320);
        AndroidOverlayGeometry.RectInt[] all4 = new AndroidOverlayGeometry.RectInt[]{ leftBox, shopBox, leftR, fullCal };
        int maxDepth = AndroidOverlayGeometry.maxOverlapDepthForIndex(all4, 0);
        check(maxDepth == 3, "triple overlap detected accurately with left-docked ribbon");

        final int NOT_TOUCHABLE = 16, NOT_FOCUSABLE = 8, NOT_TOUCH_MODAL = 32;
        int validFlags = NOT_TOUCHABLE | NOT_FOCUSABLE | NOT_TOUCH_MODAL;
        for (float maxCap : new float[]{ 0.8f, 0.5f, 0.25f }) {
            for (int depth = 1; depth <= 4; depth++) {
                float alpha = AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, maxCap, depth);
                check(AndroidOverlayGeometry.isPassThroughWindowSafe(validFlags, NOT_TOUCHABLE, NOT_FOCUSABLE, NOT_TOUCH_MODAL, alpha, maxCap, depth),
                    "pass-through alpha stays strictly safe for cap=" + maxCap + " depth=" + depth);
            }
        }
        check(!AndroidOverlayGeometry.isPassThroughWindowSafe(NOT_FOCUSABLE | NOT_TOUCH_MODAL, NOT_TOUCHABLE, NOT_FOCUSABLE, NOT_TOUCH_MODAL, 0.5f, 0.8f, 1),
            "missing FLAG_NOT_TOUCHABLE fails click-through safety check");
        check(!AndroidOverlayGeometry.isPassThroughWindowSafe(validFlags, NOT_TOUCHABLE, NOT_FOCUSABLE, NOT_TOUCH_MODAL, 0.5f, 0f, 1),
            "zero maxObscuringOpacity fails click-through safety check");
        check(!AndroidOverlayGeometry.isPassThroughWindowSafe(validFlags, NOT_TOUCHABLE, NOT_FOCUSABLE, NOT_TOUCH_MODAL, 0.79f, 0.8f, 2),
            "unreduced 0.79 double overlap (combined 0.956 > 0.8) fails click-through safety check");
    }
}
