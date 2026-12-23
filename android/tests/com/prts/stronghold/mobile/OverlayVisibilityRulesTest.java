package com.prts.stronghold.mobile;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collections;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Comprehensive unit test suite for Android native overlay:
 * - Hot-read rules config (public/catalog/android-overlay-rules.json + slot reload + clamping)
 * - Per-region positive strong-anchor visibility (left & shop independent)
 * - Global modal dark scrim & Gaussian blur veto
 * - Teammate overview vs. detail with an independently visible shop
 * - Manual calibration and live HUD isolation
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
        testCaptureRecoveryAndPicking();
        testTextureBank();
        testHotReadRulesAndClamping();
        testOcclusionLimits();
        testShopStructure();
        testKnownShelfGrid();
        testIllustratedPaidShelf();
        testClockCandidatesAndAsymmetricSelector();
        testFramePositiveAnchorsAndVetoes();
        testRepeatedScrimTransitions();
        testOddFrameBoundsAndChannelOrder();
        testHysteresisAndSafeDegradation();
        testManualCalibrationIsolation();
        testOverlayServiceAuthLossTransition();
        testClickThroughAndDockedRibbonBounds();
        System.out.println("OverlayVisibilityRules: " + checks + " checks passed");
    }

    private static void testCaptureRecoveryAndPicking() {
        check(CovenantScanService.optionalFitDue("round", true, false, 300)
                && !CovenantScanService.optionalFitDue("round", true, false, 299), "optional measurement is throttled");
        check(!CovenantScanService.optionalFitDue("covenant", true, false, 900)
                && !CovenantScanService.optionalFitDue("round", false, false, 900)
                && !CovenantScanService.optionalFitDue("round", true, true, 900), "no measurement outside visible round scanning");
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
        check("隐藏左栏".equals(c.leftStatus()) && c.canPick(true, true, rules),
                "manual picking and protocol overlays work without capture");
        c.onProjectionStarted(1, 1000);
        check("识别中".equals(c.leftStatus()), "first frame not reported as avoidance");
        c.observeVerdict(1, verdict(true, false, false, ""), 1100, rules);
        c.observeVerdict(1, verdict(true, false, false, ""), 1200, rules);
        check(c.observeVerdict(1, verdict(false, false, false, "no_board_chrome"), 1300, rules).leftVisible,
                "one uncertain sample cannot blink the strip");
        check(!c.observeVerdict(1, verdict(false, false, true, "modal_texture"), 1400, rules).leftVisible
                && c.canPick(true, true, rules), "modal veto immediate, picking independent");
        check("自动避让中".equals(c.leftStatus()), "modal reports automatic avoidance");
        check(c.checkStall(5000, rules) && "隐藏左栏".equals(c.leftStatus()) && c.canPick(true, true, rules), "stall is not a modal");
        check(c.stalled(5001, rules), "an existing stall remains observable");
        c.markCleanFrameRequiredFrom(5010);
        check(c.canPick(true, true, rules) && !c.isLeftAllowed(5011, rules) && !c.isShopAllowed(5011, rules),
                "drawer pause cannot reject a manual pick or approve an old frame");
        c.onProjectionAuthLost(2, 5100);
        c.markCleanFrameRequiredFrom(5110);
        check("隐藏左栏".equals(c.leftStatus()) && c.canPick(true, true, rules) && !c.canPick(false, true, rules),
                "manual picking after revocation still requires a usable screen");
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
        check(textures.classify(rgba,1200,688,pitch,4,0,1200) == OverlayTextures.Match.CLEAR, "constant pixels are not a match");
        for (int i=0; i<2; i++) {
            org.json.JSONArray row = rows.getJSONArray(i);
            byte[] gray = java.util.Base64.getDecoder().decode(row.getString(9));
            for (int k=0; k<gray.length; k++) {
                int x = row.getInt(1)+k%row.getInt(3)*row.getInt(5)+2;
                int y = 344+row.getInt(2)+k/row.getInt(3)*row.getInt(5)-3;
                for (int c=0; c<3; c++) rgba.put(y*pitch+x*4+c, gray[k]);
            }
            check(textures.classify(rgba,1200,688,pitch,4,0,1200) ==
                    (i==1 ? OverlayTextures.Match.DETAIL : OverlayTextures.Match.CLEAR), "two shifted labels required");
        }
        org.json.JSONArray banner = rows.getJSONArray(rows.length()-1);
        byte[] image = java.util.Base64.getDecoder().decode(banner.getString(9));
        ByteBuffer center = ByteBuffer.allocate(384*216*4);
        for (int k=0; k<image.length; k++) {
            int pos = (banner.getInt(2)+k/banner.getInt(3))*384+banner.getInt(1)+k%banner.getInt(3);
            for (int c=0; c<3; c++) center.put(pos*4+c, image[k]);
        }
        check(textures.classify(center,384,216,384*4,4,0,384) == OverlayTextures.Match.POPUP, "independent center banner");
        rows.getJSONArray(0).put(3,9999);
        try {
            OverlayTextures.read(new ByteArrayInputStream(cfg.toString().getBytes(StandardCharsets.UTF_8)));
            throw new AssertionError("oversize template accepted");
        } catch (java.io.IOException expected) { checks++; }
    }

    private static void testHotReadRulesAndClamping() throws Exception {
        OverlayVisibilityRules.invalidateCache();
        // 1. Load actual repository rules JSON
        File repoRules = new File("public/catalog/android-overlay-rules.json");
        check(repoRules.isFile(), "missing packaged Android rules");
        OverlayVisibilityRules packagedRules = OverlayVisibilityRules.loadFromFile(repoRules);
        JSONObject catalog = new JSONObject(new String(Files.readAllBytes(repoRules.toPath()), StandardCharsets.UTF_8));
        JSONObject shop = catalog.getJSONObject("shopAnchor");
        JSONObject occlusion = catalog.getJSONObject("occlusion");
        check(occlusion.getLong("firstMs") == 60 && occlusion.getLong("secondMs") == 420
                && occlusion.getBoolean("fastHideEnabled") && occlusion.getJSONArray("extraOverlayPackages").length() == 0
                && occlusion.getJSONObject("extraOverlayClassesByPackage").length() == 0, "explicit production occlusion defaults");
        OverlayVisibilityRules builtinRules = OverlayVisibilityRules.defaults();
        check(shop.getInt("priceOffsetV31") == builtinRules.priceOffsetV31 && shop.getInt("levelContrastMin") == builtinRules.levelContrastMin,
                "packaged V3.1 and LEVEL fields explicitly match builtins");
        OverlayVisibilityRules custom = OverlayVisibilityRules.fromJson("{\"schemaVersion\":1,\"shopAnchor\":"
                + "{\"priceOffsetV31\":148,\"levelContrastMin\":29}}");
        check(custom.priceOffsetV31 == 148 && custom.levelContrastMin == 29, "active slot overrides both anchor parameters");
        check(custom.occlusion == builtinRules.occlusion, "old slot without occlusion inherits native defaults");
        check("file:android-overlay-rules.json".equals(packagedRules.source), "actual catalog parsed without falling back");
        for (OverlayVisibilityRules loaded : new OverlayVisibilityRules[]{packagedRules, OverlayVisibilityRules.defaults()}) {
            check(loaded.occlusion.firstMs == 60 && loaded.occlusion.secondMs == 420 && loaded.occlusion.fastHideEnabled
                    && loaded.occlusion.extraOverlayPackages.isEmpty() && loaded.occlusion.extraOverlayClassesByPackage.isEmpty(),
                    "matching occlusion defaults: " + loaded.source);
            check(loaded.schemaVersion == 1, "rules schemaVersion=1");
            check(loaded.safeDegradeOnBackground && !loaded.safeDegradeOnFrameStall && !loaded.safeDegradeOnAuthLost
                    && !loaded.requireVisualAnchorWhenIdle && !loaded.calibrationRequireVisualAnchor, "protocol defaults " + loaded.source);
            OverlayVisibilityController ctrl = new OverlayVisibilityController();
            checkProtocolAllowed(ctrl, loaded, 1000);
            ctrl.onBackgrounded(1, 1100);
            ctrl.onBackgrounded(2, 1200);
            check(!ctrl.isLeftAllowed(1200, loaded) && !ctrl.isShopAllowed(1200, loaded)
                    && "后台".equals(ctrl.leftStatus(loaded)), "idle background hides both " + loaded.source);
            ctrl.onForegroundResumed(3, 1300);
            check(!ctrl.hasActiveCapture(), "foreground cannot create a projection");
            checkProtocolAllowed(ctrl, loaded, 1300);
            ctrl.onProjectionStarted(4, 1400);
            checkProtocolAllowed(ctrl, loaded, 1401 + loaded.frameStallMs);
            ctrl.onProjectionAuthLost(5, 1500 + loaded.frameStallMs);
            checkProtocolAllowed(ctrl, loaded, 1501 + loaded.frameStallMs);
            ctrl.onBackgrounded(6, 1600 + loaded.frameStallMs);
            check(!ctrl.isLeftAllowed(1700 + loaded.frameStallMs, loaded)
                    && !ctrl.isShopAllowed(1700 + loaded.frameStallMs, loaded), "revoked background hides both");
            ctrl.onForegroundResumed(7, 1800 + loaded.frameStallMs);
            checkProtocolAllowed(ctrl, loaded, 1801 + loaded.frameStallMs);
            check(!loaded.allowShopDuringTeammateOverview && loaded.boardTileEdgeMin == 0.12f
                    && loaded.boardRowEdgeMin == 0.56f && loaded.boardEdgeContrast == 25, "overview and board defaults " + loaded.source);
            check(loaded.paperMin == 210 && loaded.paperSat == 24, "exclude snow and balloon avenue");
            check(loaded.minMatchedPortraits == 2 && loaded.shopMinSlots == 3, "positive strong anchor minimums");
            check(loaded.frameStallMs >= 1500L && loaded.probeIntervalMs >= 150L, "sane timing bounds");
        }

        // 2. Hot-update slot takes precedence over builtin assets and reloads automatically on modification
        File tmpRoot = Files.createTempDirectory("prts-overlay-rules-test").toFile();
        try {
            String builtinJson = "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":2400},\"hysteresis\":{\"leftShowFrames\":2}}";
            HotUpdateManager.Assets builtin = name -> {
                if (!OverlayVisibilityRules.ASSET_PATH.equals(name)) throw new java.io.FileNotFoundException(name);
                return new ByteArrayInputStream(builtinJson.getBytes(StandardCharsets.UTF_8));
            };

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

            String hotV2 = "{\"schemaVersion\":1,\"timing\":{\"frameStallMs\":1900},\"hysteresis\":{\"leftShowFrames\":1},"
                    + "\"safety\":{\"calibrationRequireVisualAnchor\":true},\"occlusion\":{\"firstMs\":130,\"secondMs\":700,\"fastHideEnabled\":false}}";
            Files.write(slotFile.toPath(), hotV2.getBytes(StandardCharsets.UTF_8));
            slotFile.setLastModified(slotFile.lastModified() + 2000L);

            OverlayVisibilityRules fromHotV2 = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(fromHotV2.frameStallMs == 1900L && fromHotV2.leftShowFrames == 1 && fromHotV2.calibrationRequireVisualAnchor,
                "hot-reload detects updated file inside slot");
            OverlayVisibilityRules.OcclusionRules hot = OverlayVisibilityRules.loadActiveSlot(tmpRoot, builtin).occlusion;
            check(hot.firstMs == 130 && hot.secondMs == 700 && !hot.fastHideEnabled
                    && hot == OverlayVisibilityRules.loadActiveSlot(tmpRoot, builtin).occlusion, "active slot reuses bounded occlusion rules");

            File bank = new File(tmpRoot, OverlayTextures.PATH);
            byte[] textures = Files.readAllBytes(new File("public/" + OverlayTextures.PATH).toPath());
            Files.write(bank.toPath(), textures);
            OverlayVisibilityRules withBank = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(withBank != fromHotV2 && withBank.textures.fastMs > 0, "adding only textures invalidates the file cache");
            check(withBank == OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin), "unchanged file pair hits cache");
            Files.write(bank.toPath(), "{\"schema\":1,\"enabled\":false}".getBytes(StandardCharsets.UTF_8));
            OverlayVisibilityRules disabled = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, builtin);
            check(disabled != withBank && disabled.textures == OverlayTextures.EMPTY, "texture-only update disables the bank");

            Files.delete(slotFile.toPath());
            Files.write(bank.toPath(), textures);
            OverlayVisibilityRules defaults = OverlayVisibilityRules.loadFromSlotOrFallback(tmpRoot, null);
            check(defaults != OverlayVisibilityRules.defaults() && defaults.textures.fastMs > 0
                && OverlayVisibilityRules.defaults().textures == OverlayTextures.EMPTY, "texture-only slot cannot mutate shared defaults");

            OverlayVisibilityRules active = OverlayVisibilityRules.loadActiveSlot(tmpRoot, builtin);
            check(active.frameStallMs == 2400 && active.textures.fastMs > 0, "packaged rules with active slot textures");
            File sameSlot = new File(tmpRoot.getPath()) {
                @Override public File getCanonicalFile() { throw new AssertionError("cache hit resolved a path"); }
            };
            check(active == OverlayVisibilityRules.loadActiveSlot(sameSlot, name -> {
                throw new AssertionError("cache hit reopened an asset");
            }), "active cache is keyed by path, not File identity");
            OverlayVisibilityRules packaged = OverlayVisibilityRules.loadActiveSlot(null, builtin);
            check(packaged != active && packaged.textures == OverlayTextures.EMPTY, "returning to builtin drops slot textures");
            OverlayVisibilityRules switched = OverlayVisibilityRules.loadActiveSlot(tmpRoot, builtin);
            check(switched != active && switched.textures.fastMs > 0, "switching back reloads both files");
            OverlayVisibilityRules.invalidateCache();
            check(switched != OverlayVisibilityRules.loadActiveSlot(tmpRoot, builtin), "explicit invalidation reloads the same slot");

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
            OverlayVisibilityRules.invalidateCache();
        }
    }

    private static void testOcclusionLimits() {
        for (int[] row : new int[][]{{-1, -1, 20, 120}, {999, 5000, 400, 1200}, {401, 120, 400, 460}}) {
            OverlayVisibilityRules.OcclusionRules timing = OverlayVisibilityRules.fromJson(
                    "{\"occlusion\":{\"firstMs\":" + row[0] + ",\"secondMs\":" + row[1] + "}}").occlusion;
            check(timing.firstMs == row[2] && timing.secondMs == row[3], "bounded pair and separation " + row[0]);
        }
        check(OverlayVisibilityRules.fromJson("{\"occlusion\":{\"firstMs\":400}}").occlusion.secondMs == 460,
                "missing second delay still honors separation");
        String longPart = String.join("", Collections.nCopies(65, "x"));
        String longPkg = "com." + longPart + longPart;
        JSONArray packages = new JSONArray().put("com.vendor.svc").put("").put("com.bad-name").put("com.*")
                .put("com..bad").put(longPkg).put(234);
        JSONArray parts = new JSONArray().put("  HelperBar  ").put("  ab  ").put(longPart).put(123).put(JSONObject.NULL);
        JSONObject classes = new JSONObject().put("com.vendor.panel", parts).put("*", parts).put(longPkg, parts)
                .put("com.vendor.empty", new JSONArray().put("ab"));
        for (String game : OverlayOcclusion.GAMES) {
            packages.put(game);
            classes.put(game, parts);
        }
        JSONObject config = new JSONObject().put("occlusion", new JSONObject()
                .put("extraOverlayPackages", packages).put("extraOverlayClassesByPackage", classes));
        OverlayVisibilityRules.OcclusionRules rules = OverlayVisibilityRules.fromJson(config.toString()).occlusion;
        check(rules.extraOverlayPackages.equals(Collections.singleton("com.vendor.svc")), "reject invalid and game packages");
        check(rules.extraOverlayClassesByPackage.equals(Collections.singletonMap("com.vendor.panel", Collections.singleton("helperbar"))),
                "reject wildcard/game keys and invalid or non-string substrings");
        for (int i = 0; i < 40; i++) {
            packages.put("com.vendor.pkg" + i);
            classes.put("com.vendor.class" + i, parts);
            parts.put("helper" + i);
        }
        rules = OverlayVisibilityRules.fromJson(config.toString()).occlusion;
        check(rules.extraOverlayPackages.size() == 32 && rules.extraOverlayClassesByPackage.size() == 16
                && rules.extraOverlayClassesByPackage.values().stream().allMatch(values -> values.size() == 12),
                "cap packages, class tables and per-package substrings independently");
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

    static void paintPortraits(ByteBuffer buf, int stride, int w, int h, int leftInset, float sc,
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

    static void paintShopShelf(ByteBuffer buf, int stride, int w, int h, int rightInset, float base,
                                       int uiScalePct, int liveCards, int emptySlots, boolean bgra) {
        float k = uiScalePct / 90f, sc = base * k, anchor = (k - 1f) * base;
        float x = AndroidOverlayGeometry.lastShopX(w - rightInset, sc, anchor);
        float pitch = AndroidOverlayGeometry.shopPitch(sc, anchor);
        float y = h - 272f * sc - 36f * anchor;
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
            int sx = Math.round(x - slot * pitch);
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

    private static void paintPairedCard(ByteBuffer image, int stride, int w, int h, float x, float y, float sc) {
        // Grey price and separate tier glyph, drawn independently of the native grid calculator.
        for (int[] box : new int[][]{{0,0,210,248,120}, {4,3,56,63,20}, {13,10,28,23,230},
                {140,0,170,24,20}, {151,6,161,22,215}}) {
            fillRect(image, stride, w, h, Math.round(x + box[0] * sc), Math.round(y + box[1] * sc),
                    Math.round(x + box[2] * sc), Math.round(y + box[3] * sc), box[4], box[4], box[4], false);
        }
    }

    private static void testKnownShelfGrid() throws Exception {
        OverlayVisibilityRules rules = OverlayVisibilityRules.loadFromFile(new File("public/" + OverlayVisibilityRules.ASSET_PATH));
        for (int w : new int[]{960, 1920}) {
            int h = w * 9 / 16, stride = w * 4 + 32;
            float base = w / 1920f;
            ByteBuffer image = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(image, stride, w, h, 120, 120, 120, 32, false);
            paintExitDoor(image, stride, w, h, 0, base, false);
            for (int slots = 4; slots <= 6; slots++) for (int pct = 90; pct <= 100; pct++) {
                float sc = base * pct / 90f;
                float end = w - (459 + 5.5f * (pct - 90)) * base, pitch = (220 + 2.3f * (pct - 90)) * base;
                float y = h - (272 + 308 * (pct - 90) / 90f) * base;
                fillRect(image, stride, w, h, 0, Math.round(h - 320 * base), w, h, 79, 79, 79, false);
                paintShopShelf(image, stride, w, h, 0, base, pct, 0, 0, false);
                // Empty middle positions have no texture. Do not collapse them after a purchase.
                for (int i : new int[]{0, slots - 2, slots - 1}) paintPairedCard(image, stride, w, h, end - pitch * i, y, sc);
                OverlayFrameVisibility.FrameVerdict found = OverlayFrameVisibility.evaluateRgbaFrame(image, image.limit(),
                        w, h, stride, 4, 0, 0, 0, 0, false, false, 100, slots, rules);
                String sample = w + " / " + slots + " cards / " + pct;
                check(found.shopAllowed && found.shopAlignedPrices && found.shopAnchor.uiScale == pct
                        && found.shopAnchor.rightInset == 0, "sparse shelf position " + sample);
                check(OverlayFrameVisibility.occlusion(image, w, h, stride, 0, 0, 0, 0, false, false, 100, slots, rules)
                        == OverlayOcclusion.CLEAR, "accessibility can see the same sparse shelf " + sample);
                if (slots > 4) {
                    OverlayFrameVisibility.FrameVerdict unknown = OverlayFrameVisibility.evaluateRgbaFrame(image, image.limit(),
                            w, h, stride, 4, 0, 0, 0, 0, false, false, 100, 0, rules);
                    check(!unknown.shopAllowed && unknown.shopAnchor == null, "do not assume a fifth/sixth slot " + sample);
                }
            }
            // A third card-shaped patch in the upgrade position cannot complete a four-slot shelf.
            fillRect(image, stride, w, h, 0, Math.round(h - 320 * base), w, h, 79, 79, 79, false);
            paintShopShelf(image, stride, w, h, 0, base, 90, 0, 0, false);
            for (int i : new int[]{0, 3, 4}) paintPairedCard(image, stride, w, h, w - (459 + 220 * i) * base, h - 272 * base, base);
            OverlayFrameVisibility.FrameVerdict partial = OverlayFrameVisibility.evaluateRgbaFrame(image, image.limit(),
                    w, h, stride, 4, 0, 0, 0, 0, false, false, 90, 4, rules);
            check(partial.partialShelf() && partial.shopAnchor == null, "upgrade patch is outside the shop");
            check(OverlayFrameVisibility.occlusion(image, w, h, stride, 0, 0, 0, 0, false, false, 90, 4, rules)
                    == OverlayOcclusion.WEAK_SHOP, "two matched cards are partial evidence");
            OverlayVisibilityController controller = new OverlayVisibilityController();
            controller.onProjectionStarted(1, 1000);
            controller.observeVerdict(1, verdict(true, true, false, ""), 1100, rules);
            controller.observeVerdict(1, verdict(true, true, false, ""), 1200, rules);
            check(controller.observeVerdict(1, partial, 1300, rules).shopVisible
                    && !controller.observeVerdict(1, partial, 1400, rules).shopVisible, "single weak sample cannot blink the shop");
        }
    }

    private static void paintIllustratedButton(ByteBuffer image, int stride, int w, int h, float x, float sc) {
        int top = h - Math.round(86 * sc), bottom = h - Math.round(24 * sc);
        fillRect(image, stride, w, h, Math.round(x + 214 * sc), top, w, bottom, 52, 105, 180, false);
        fillRect(image, stride, w, h, Math.round(x + 228 * sc), top, Math.round(x + 322 * sc), bottom,
                38, 40, 44, false);
        fillRect(image, stride, w, h, Math.round(x + 252 * sc), h - Math.round(68 * sc),
                Math.round(x + 305 * sc), h - Math.round(46 * sc), 228, 230, 232, false);
    }

    private static void testIllustratedPaidShelf() throws Exception {
        for (OverlayVisibilityRules rules : new OverlayVisibilityRules[]{OverlayVisibilityRules.defaults(),
                OverlayVisibilityRules.loadFromFile(new File("public/" + OverlayVisibilityRules.ASSET_PATH))}) {
            testCompetingShopAnchors(rules);
            for (int w : new int[]{960, 1920}) {
                int h = w * 9 / 16, stride = w * 4 + 32;
                float base = w / 1920f;
                ByteBuffer image = ByteBuffer.allocate(stride * h);
                paintCheckerTextures(image, stride, w, h, 120, 120, 120, 32, false);
                paintExitDoor(image, stride, w, h, 0, base, false);
                for (int pct = 90; pct <= 100; pct++) {
                    float sc = base * pct / 90f;
                    float x = w - (459 + 5.5f * (pct - 90)) * base, pitch = (220 + 2.3f * (pct - 90)) * base;
                    float y = h - (272 + 308 * (pct - 90) / 90f) * base;
                    fillRect(image, stride, w, h, 0, Math.round(h - 320 * base), w, h, 70, 70, 70, false);
                    paintShopShelf(image, stride, w, h, 0, base, pct, 0, 0, false);
                    paintIllustratedButton(image, stride, w, h, x, sc);
                    for (int i = 0; i < 4; i++) paintPairedCard(image, stride, w, h, x - pitch * i, y, sc);
                    for (int slots : new int[]{0, 4, 5, 6}) {
                        String sample = w + "/" + pct + "/" + slots;
                        OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateRgbaFrame(image,
                                image.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, pct, slots, rules);
                        check(v.shopAllowed == (slots != 0) && !v.globalVeto && !v.leftAllowed
                                && v.shopAnchor == null && !v.shopAlignedPrices, "visibility only " + sample + ": " + v.shopReason);
                        check(OverlayFrameVisibility.occlusion(image, w, h, stride, 0, 0, 0, 0, false, false, pct, slots, rules)
                                == (slots == 0 ? OverlayOcclusion.SHOP : OverlayOcclusion.CLEAR), "paid mask " + sample);
                        if (slots == 5 && pct == 100) {
                            AndroidOverlayGeometry.ShopPosition position = new AndroidOverlayGeometry.ShopPosition();
                            AndroidOverlayGeometry.HorizontalInsets old = new AndroidOverlayGeometry.HorizontalInsets(0, 0, 90, 0);
                            for (int i = 0; i < 3; i++) position.observe(w, h, old, i * 240);
                            for (int i = 3; i < 10; i++) position.observe(w, h, v.shopAnchor, i * 240, v.shopAlignedPrices);
                            check(position.fit() == old, "visibility-only samples cannot reseat a calibrated shop");
                        }
                    }
                    // 第四格有双角无卡边，第五格有卡边无双角；不得跨格凑四票。
                    fillRect(image, stride, w, h, Math.round(x - 3 * pitch - 4 * sc), Math.round(y + 75 * sc),
                            Math.round(x - 3 * pitch + 10 * sc), h, 120, 120, 120, false);
                    fillRect(image, stride, w, h, Math.round(x - 4 * pitch), Math.round(y + 75 * sc),
                            Math.round(x - 4 * pitch + 40 * sc), h, 120, 120, 120, false);
                    check(OverlayFrameVisibility.occlusion(image, w, h, stride, 0, 0, 0, 0, false, false, pct, 5, rules)
                            == OverlayOcclusion.SHOP, "mismatched edges " + w + "/" + pct);
                }
                paintPairedCard(image, stride, w, h, w - 1243 * base, h - 308 * base, base * 100 / 90);
                fillRect(image, stride, w, h, 0, 0, w, Math.round(h - 320 * base), 20, 22, 26, false);
                OverlayFrameVisibility.FrameVerdict veto = OverlayFrameVisibility.evaluateRgbaFrame(image,
                        image.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, 5, rules);
                check(veto.globalVeto && !veto.shopAllowed && !veto.leftAllowed, "illustration cannot bypass a dark scrim");
            }
        }
    }

    private static void testCompetingShopAnchors(OverlayVisibilityRules rules) {
        // 两套控制区相隔一格。先搜索到的插画排有四张卡，常规排还会匹配右侧一格。
        int w = 2400, h = 1080, stride = w * 4, inset = 243;
        float x = w - inset - 514, sc = 100 / 90f;
        ByteBuffer image = ByteBuffer.allocate(stride * h);
        paintCheckerTextures(image, stride, w, h, 120, 120, 120, 32, false);
        paintExitDoor(image, stride, w, h, 0, 1, false);
        fillRect(image, stride, w, h, 0, h - 320, w, h, 70, 70, 70, false);
        paintShopShelf(image, stride, w, h, inset, 1, 100, 0, 0, false);
        paintIllustratedButton(image, stride, w, h, x, sc);
        for (int i = 0; i < 4; i++) paintPairedCard(image, stride, w, h, x - inset * i, h - 306, sc);
        OverlayFrameVisibility.FrameVerdict only = OverlayFrameVisibility.evaluateRgbaFrame(image,
                image.limit(), w, h, stride, 4, 0, inset, 0, 0, false, false, 100, 5, rules);
        check(only.shopAllowed && only.matchedShopSlots == 4 && only.shopAnchor == null, "illustrated row qualifies alone");
        paintShopShelf(image, stride, w, h, 0, 1, 100, 0, 0, false);
        OverlayFrameVisibility.FrameVerdict both = OverlayFrameVisibility.evaluateRgbaFrame(image,
                image.limit(), w, h, stride, 4, 0, inset, 0, 0, false, false, 100, 5, rules);
        check(both.shopAllowed && both.shopAlignedPrices && both.matchedShopSlots == 5
                && both.shopAnchor != null && both.shopAnchor.rightInset == 0 && both.shopAnchor.uiScale == 100,
                "illustrated row must not displace an existing five-slot anchor");
    }

    private static void testFullScalePairs(OverlayVisibilityRules rules) {
        int w = 1920, h = 1080, stride = w * 4;
        ByteBuffer buf = ByteBuffer.allocate(stride * h);
        paintCheckerTextures(buf, stride, w, h, 150, 136, 106, 26, false);
        paintExitDoor(buf, stride, w, h, 0, 1, false);
        paintShopShelf(buf, stride, w, h, 0, 1, 100, 3, 0, false);
        // 独立的 1080p 实坐标，阶数亮字靠右，旧网格向左偏移后采不到。
        for (int x : new int[]{920, 1163, 1406}) {
            fillRect(buf, stride, w, h, x + 150, 774, x + 190, 809, 14, 16, 18, false);
            fillRect(buf, stride, w, h, x + 168, 778, x + 177, 798, 235, 178, 36, false);
            if (x != 920) fillRect(buf, stride, w, h, x + 45, 795, x + 51, 807, 236, 236, 236, false);
        }
        OverlayFrameVisibility.FrameVerdict partial = OverlayFrameVisibility.evaluateRgbaFrame(
                buf, buf.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
        check(partial.shopControlsPresent && !partial.shopAllowed && !partial.shopAlignedPrices,
                "three prices but only two paired tier glyphs");
        fillRect(buf, stride, w, h, 965, 795, 971, 807, 236, 236, 236, false);
        OverlayFrameVisibility.FrameVerdict full = OverlayFrameVisibility.evaluateRgbaFrame(
                buf, buf.limit(), w, h, stride, 4, 0, 0, 0, 0, false, false, 100, rules);
        check(full.shopAllowed && full.shopAlignedPrices && full.shopAnchor.uiScale == 100,
                "three paired V3.1 badges identify the 100% grid");
    }

    private static void testShopStructure() throws Exception {
        for (OverlayVisibilityRules rules : new OverlayVisibilityRules[]{OverlayVisibilityRules.defaults(),
                OverlayVisibilityRules.loadFromFile(new File("public/" + OverlayVisibilityRules.ASSET_PATH))}) {
            testFullScalePairs(rules);
            for (int[] layout : new int[][]{{1920,1080,0,0}, {1920,1280,0,0}, {2400,1080,120,120}, {2400,1080,120,0}}) {
                int w = layout[0], h = layout[1], stride = w * 4, inset = layout[2], right = layout[3];
                ByteBuffer buf = ByteBuffer.allocate(stride * h);
                paintCheckerTextures(buf, stride, w, h, 150, 136, 106, 26, false);
                paintExitDoor(buf, stride, w, h, inset, 1, false);
                int x = w - right - 459, y = h - 272;
                paintShopShelf(buf, stride, w, h, right, 1f, 90, 0, 0, false);
                for (int slot = 0; slot < 3; slot++) {
                    int cx = x - 220 * slot;
                    fillRect(buf,stride,w,h,cx+139,y,cx+171,y+31,14,16,18,false);
                    fillRect(buf,stride,w,h,cx+151,y+4,cx+159,y+22,10,195,230,false);
                }
                OverlayFrameVisibility.FrameVerdict cyan = OverlayFrameVisibility.evaluateRgbaFrame(buf,buf.limit(),
                        w,h,stride,4,inset,inset,inset,0,false,false,90,rules);
                check(cyan.shopControlsPresent && !cyan.shopAllowed && !cyan.shopAlignedPrices
                        && cyan.matchedShopSlots == 0, "three cyan badges without shelf structure are not free cards");
                paintShopShelf(buf, stride, w, h, right, 1f, 90, 3, 0, false);
                OverlayFrameVisibility.FrameVerdict weak = OverlayFrameVisibility.evaluateRgbaFrame(buf, buf.limit(),
                        w,h,stride,4,inset,inset,inset,0,false,false,90,rules);
                check(weak.shopControlsPresent && !weak.shopAllowed && weak.shopAnchor == null,
                        "wallet, collapse and three weak tiles cannot open a shop");
                int up = x - 820;
                fillRect(buf,stride,w,h,up,y+54,up+150,y+170,200,200,202,false);
                fillRect(buf,stride,w,h,up+54,y+55,up+85,y+170,36,36,36,false);
                fillRect(buf,stride,w,h,up,y+175,up+150,y+250,82,82,82,false);
                OverlayFrameVisibility.FrameVerdict level = OverlayFrameVisibility.evaluateRgbaFrame(buf, buf.limit(),
                        w,h,stride,4,inset,inset,inset,0,false,false,90,rules);
                check(level.shopAllowed == (inset == right) && !level.shopAlignedPrices,
                        "LEVEL supports only a trusted grid without prices: " + w + "/" + right);
                fillRect(buf,stride,w,h,up,y+54,up+150,y+250,130,130,130,false);
                for (int slot = 0; slot < 3; slot++) {
                    int cx = x - 220 * slot;
                    fillRect(buf,stride,w,h,cx+139,y,cx+171,y+31,14,16,18,false);
                    fillRect(buf,stride,w,h,cx+151,y+4,cx+159,y+22,235,178,36,false);
                }
                check(!OverlayFrameVisibility.evaluateRgbaFrame(buf,buf.limit(),w,h,stride,4,inset,inset,inset,0,
                        false,false,90,rules).shopAllowed, "price without tier glyph is not a V3.1 pair");
                for (int slot = 0; slot < 3; slot++) {
                    int cx = x - 220 * slot;
                    fillRect(buf,stride,w,h,cx+21,y+18,cx+31,y+29,236,236,236,false);
                }
                OverlayFrameVisibility.FrameVerdict paired = OverlayFrameVisibility.evaluateRgbaFrame(buf,buf.limit(),
                        w,h,stride,4,inset,inset,inset,0,false,false,90,rules);
                check(paired.shopAllowed && paired.shopAlignedPrices && paired.shopAnchor.rightInset == right,
                        "three V3.1 pairs independently identify " + w + "/" + right);
                for (int slot = 0; slot < 3; slot++) {
                    int cx = x - 220 * slot;
                    fillRect(buf,stride,w,h,cx+151,y+4,cx+159,y+22,10,195,230,false);
                }
                OverlayFrameVisibility.FrameVerdict free = OverlayFrameVisibility.evaluateRgbaFrame(buf,buf.limit(),
                        w,h,stride,4,inset,inset,inset,0,false,false,90,rules);
                check(free.shopAllowed && free.shopAlignedPrices && free.shopAnchor.rightInset == right,
                        "cyan free prices with tier glyphs keep the correct grid");
            }
        }
    }

    private static void testClockCandidatesAndAsymmetricSelector() throws Exception {
        OverlayVisibilityRules rules = OverlayVisibilityRules.loadFromFile(new File("public/" + OverlayVisibilityRules.ASSET_PATH));
        int w = 2400, h = 1080, stride = w * 4;
        ByteBuffer prep = ByteBuffer.allocate(stride * h);
        paintCheckerTextures(prep, stride, w, h, 152, 138, 108, 26, false);
        paintPortraits(prep, stride, w, h, 0, 1f, 4, 240, 240, 240, false);
        paintShopShelf(prep, stride, w, h, 0, 1f, 100, 2, 2, false);
        paintClock(prep, stride, w, h, 160, 1f, "loading", false);
        paintClock(prep, stride, w, h, 0, 1f, "white", false);
        OverlayFrameVisibility.FrameVerdict clock = OverlayFrameVisibility.evaluateRgbaFrame(
            prep, prep.limit(), w, h, stride, 4, 0, 160, 0, 0, false, false, 100, rules);

        w = 2750; h = 1260; stride = w * 4 + 32;
        int cutLeft = 126, center = 1438;
        float sc = h / 1080f;
        ByteBuffer combat = ByteBuffer.allocate(stride * h);
        fillRect(combat, stride, w, h, cutLeft, 0, w, h, 142, 134, 116, false);
        paintPortraits(combat, stride, w, h, cutLeft, sc, 4, 240, 240, 240, false);
        // 闪光冲淡上下边缘，只剩有效画面中间的深色底、白字与右箭头。
        fillRect(combat, stride, w, h, center - 72, h - 212, center + 72, h - 150, 22, 22, 22, false);
        fillRect(combat, stride, w, h, center - 12, h - 191, center + 12, h - 171, 244, 244, 244, false);
        fillRect(combat, stride, w, h, center + 350, h - 191, center + 370, h - 171, 244, 244, 244, false);
        OverlayFrameVisibility.FrameVerdict selector = OverlayFrameVisibility.evaluateRgbaFrame(
            combat, combat.limit(), w, h, stride, 4, cutLeft, 0, cutLeft, 0, false, false, 100, rules);
        check(clock.clockActive && !clock.clockLoading && clock.leftAllowed && clock.shopAllowed,
            "live clock after loading candidate: active=" + clock.clockActive + " loading=" + clock.clockLoading
                + " left=" + clock.leftReason + " shop=" + clock.shopReason);
        check(selector.leftAllowed && !selector.shopAllowed, "asymmetric selector: " + selector.leftReason);
    }

    private static void testOddFrameBoundsAndChannelOrder() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        for (int[] size : new int[][]{{721, 676}, {321, 809}, {961, 381}}) {
            int w = size[0], h = size[1], stride = w * 4 + 12;
            ByteBuffer frame = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(frame, stride, w, h, 152, 138, 108, 26, false);
            int limit = (h - 1) * stride + w * 4 - 1;
            frame.limit(limit);
            for (OverlayFrameVisibility.PixelOrder order : OverlayFrameVisibility.PixelOrder.values()) {
                OverlayFrameVisibility.FrameVerdict v = OverlayFrameVisibility.evaluateFrame(frame, limit,
                        w, h, stride, 4, order, 53, 7, 53, 7, false, false, 100, rules);
                check(!"invalid_buffer".equals(v.vetoReason), "valid padded narrow/folded frame " + order);
                check("invalid_buffer".equals(OverlayFrameVisibility.evaluateFrame(frame, limit-1,
                        w, h, stride, 4, order, 0, 0, 0, 0, false, false, 100, rules).vetoReason), "truncated frame");
            }
            check(!AndroidOverlayGeometry.detectDetailBlueBar(frame, limit-1, w, h, stride, 4, 0), "short detail buffer");
            check(OverlayFrameVisibility.occlusion(frame, w, h, stride, 0, 0, 0, 0, false, false, 100, rules)
                    == OverlayOcclusion.UNKNOWN, "incomplete RGBA cannot restore a hidden layer");
        }
        for (boolean bgra : new boolean[]{false, true}) {
            int w = 384, h = 216, stride = w * 4;
            ByteBuffer frame = ByteBuffer.allocate(stride * h);
            OverlayFrameVisibility.PixelOrder order = bgra ? OverlayFrameVisibility.PixelOrder.BGRA : OverlayFrameVisibility.PixelOrder.RGBA;
            fillRect(frame, stride, w, h, 0, 0, w, h, 60, 60, 60, bgra);
            fillRect(frame, stride, w, h, 201, 92, 260, 126, 230, 230, 230, bgra);
            check("settlement_banner".equals(OverlayFrameVisibility.evaluateFrame(frame, frame.limit(), w, h,
                    stride, 4, order, 0, 0, 0, 0, false, false, 100, rules).vetoReason), "plain banner " + order);
            if (!bgra) check(OverlayFrameVisibility.occlusion(frame, w, h, stride, 0, 0, 0, 0, false, false, 100, rules)
                    == OverlayOcclusion.SHOP, "normal broadcast only withholds the shelf");
            fillRect(frame, stride, w, h, 245, 92, 260, 126, 236, 192, 72, bgra);
            check(!"settlement_banner".equals(OverlayFrameVisibility.evaluateFrame(frame, frame.limit(), w, h,
                    stride, 4, order, 0, 0, 0, 0, false, false, 100, rules).vetoReason), "yellow reward " + order);
        }
        int w = 960, h = 540, stride = w * 4;
        ByteBuffer frame = ByteBuffer.allocate(stride * h);
        paintCheckerTextures(frame, stride, w, h, 152, 138, 108, 17, false);
        fillRect(frame, stride, w, h, 0, 247, 9, 251, 12, 90, 145, false);
        fillRect(frame, stride, w, h, 155, 253, 198, 258, 0, 159, 255, false);
        check(!AndroidOverlayGeometry.detectDetailBlueBar(frame, frame.limit(), w, h, stride, 4, 0), "weak edge needs dark background");
        fillRect(frame, stride, w, h, 0, 259, 350, 280, 38, 40, 44, false);
        check(OverlayFrameVisibility.occlusion(frame, w, h, stride, 0, 0, 0, 0, false, false, 100, rules)
                == OverlayOcclusion.HARD_BOTH, "960px short edge + strong label and dark background hides both");
        fillRect(frame, stride, w, h, 185, 253, 198, 258, 38, 40, 44, false);
        check(!AndroidOverlayGeometry.detectDetailBlueBar(frame, frame.limit(), w, h, stride, 4, 0), "weak edge needs strong label");
    }

    private static void testRepeatedScrimTransitions() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.loadFromSlotOrFallback(new File("public"), null);
        check("hot:public".equals(rules.source) && rules.textures != OverlayTextures.EMPTY, "load both scene catalogs");
        int w = 1920, h = 1080, stride = w * 4 + 32;
        ByteBuffer frame = ByteBuffer.allocate(stride * h);
        paintCheckerTextures(frame, stride, w, h, 152, 138, 108, 26, false);
        paintClock(frame, stride, w, h, 0, 1f, "white", false);
        paintPortraits(frame, stride, w, h, 0, 1f, 4, 48, 215, 240, false);
        paintShopShelf(frame, stride, w, h, 0, 1f, 100, 2, 2, false);
        OverlayFrameVisibility.FrameVerdict[] frames = new OverlayFrameVisibility.FrameVerdict[3];
        int[] votes = new int[3];
        for (int i = 0; i < 3; i++) {
            // Keep the same clock, rail and shop. First darken 9/20 of the sampled board,
            // then restore just the exit button on that dark board.
            if (i == 1) fillRect(frame, stride, w, h, 420, 260, 1500, 480, 22, 26, 30, false);
            if (i == 2) paintExitDoor(frame, stride, w, h, 0, 1f, false);
            frames[i] = OverlayFrameVisibility.evaluateRgbaFrame(frame, frame.limit(), w, h, stride, 4,
                    0, 0, 0, 0, false, false, 100, rules);
            ByteBuffer small = ByteBuffer.allocate(w * h);
            for (int y = 1; y < h; y += 2) for (int x = 1; x < w; x += 2)
                small.putInt(frame.getInt(y * stride + x * 4));
            small.flip();
            votes[i] = OverlayFrameVisibility.occlusion(small, w/2, h/2, w*2, 0, 0, 0, 0, false, false, 100, rules);
            check(frames[i].exitClear == (i == 2), "only the final frame has a red exit");
            if (i == 1) {
                check(frames[i].globalVeto && "modal_dark_scrim".equals(frames[i].vetoReason)
                        && votes[i] == OverlayOcclusion.HARD_BOTH, "dim board plus missing exit vetoes both paths");
            } else {
                check(frames[i].leftAllowed && frames[i].shopAllowed && !frames[i].globalVeto
                        && votes[i] == OverlayOcclusion.CLEAR, "bright without exit or dim with exit: " + i);
            }
        }
        // A single clean observation between vetoes is not enough to reopen either layer.
        int[] sequence = {0, 2, 1, 2, 1, 2, 2, 1, 2, 2};
        boolean[] visible = {false, true, false, false, false, false, true, false, false, true};
        OverlayVisibilityController projection = new OverlayVisibilityController();
        projection.onProjectionStarted(1, 1000);
        for (int i = 0; i < sequence.length; i++) {
            OverlayVisibilityController.UpdateResult result = projection.observeVerdict(1, frames[sequence[i]],
                    1000L + (i + 1) * rules.probeIntervalMs, rules);
            check(result.leftVisible == visible[i] && result.shopVisible == visible[i], "projection transition " + i);
        }
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk, () -> rules.occlusion);
            for (int i = 0; i < sequence.length; i++) {
                long now = 1000L + i * (sdk == 30 ? 1050 : 360);
                gate.touch(now - rules.occlusion.firstMs);
                check(gate.begin(now), "scheduled shot " + sdk + "/" + i);
                gate.complete(now, votes[sequence[i]], false);
                boolean hidden = i > 0 && !visible[i];
                check(gate.leftHidden() == hidden && gate.shopHidden() == hidden, "accessibility transition " + sdk + "/" + i);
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
            if (!bgra) {
                fillRect(prep, stride, w, h, 0, 505, 680, 620, 38, 40, 44, false);
                fillRect(prep, stride, w, h, 0, 490, 310, 503, 12, 90, 145, false);
                check(OverlayFrameVisibility.occlusion(prep,w,h,stride,0,0,0,0,false,false,100,rules)
                        == OverlayOcclusion.CLEAR, "blue edge alone is not detail");
                fillRect(prep, stride, w, h, 310, 502, 454, 539, 0, 159, 255, false);
                check(OverlayFrameVisibility.occlusion(prep,w,h,stride,0,0,0,0,false,false,100,rules)
                        == OverlayOcclusion.HARD_LEFT, "low HP detail keeps shelf");
            }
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
            check(OverlayFrameVisibility.occlusion(combat,w,h,stride,0,0,0,0,false,false,100,rules)
                    == OverlayOcclusion.SHOP, "no shelf during combat");
            check(OverlayFrameVisibility.occlusion(combat,w,h,stride,0,0,0,0,true,false,100,rules)
                    == OverlayOcclusion.SHOP, "portraits keep the left-docked combat board visible");
        }

        // 3. Teammate overview: the visible shelf underneath is not interactive.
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
            check(!v.globalVeto && !v.leftAllowed && !v.shopAllowed && v.teammateOverviewLikely,
                "teammate overview hides both even with four shelf slots");
            // Same even when ribbon is docked left (exitBlocked=true)
            OverlayFrameVisibility.FrameVerdict vBlocked = OverlayFrameVisibility.evaluateRgbaFrame(
                overview, overview.limit(), w, h, stride, 4, 0, 0, 0, 0, true, false, 100, rules);
            check(!vBlocked.globalVeto && !vBlocked.leftAllowed && !vBlocked.shopAllowed,
                "teammate overview with left-docked ribbon still hides shop");
            check(OverlayFrameVisibility.occlusion(overview,w,h,stride,0,0,0,0,false,false,100,rules)
                    == OverlayOcclusion.HARD_BOTH, "overview mask");
            fillRect(overview, stride, w, h, 800, 550, 1100, 580, 220, 220, 220, false);
            check(OverlayFrameVisibility.occlusion(overview,w,h,stride,0,0,0,0,false,false,100,rules)
                    == OverlayOcclusion.HARD_BOTH, "confirmation on top of the shelf");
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
            check(OverlayFrameVisibility.occlusion(collapsed,w,h,stride,0,0,0,0,false,false,100,rules)
                    == OverlayOcclusion.SHOP, "collapsed controls must not reopen the shop");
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
        {
            ByteBuffer loading = ByteBuffer.allocate(stride * h);
            paintCheckerTextures(loading, stride, w, h, 60, 60, 60, 35, false);
            check(OverlayFrameVisibility.occlusion(loading,w,h,stride,0,0,0,0,true,false,100,rules)
                    == OverlayOcclusion.BOTH, "dark result cards with grid-like edges are not a bare board");
            paintCheckerTextures(loading, stride, w, h, 130, 110, 100, 28, false);
            check(OverlayFrameVisibility.occlusion(loading,w,h,stride,0,0,0,0,true,false,100,rules)
                    == OverlayOcclusion.SHOP, "unobscured bare board stays visible under left dock");
            fillRect(loading, stride, w, h, 0, 250, w, 800, 115, 115, 115, false);
            check(OverlayFrameVisibility.occlusion(loading,w,h,stride,0,0,0,0,false,false,100,rules)
                    == OverlayOcclusion.HARD_BOTH, "loading background without any HUD anchors");
            check(OverlayFrameVisibility.occlusion(loading,w,h,stride,0,0,0,0,true,false,100,rules)
                    == OverlayOcclusion.HARD_BOTH, "left dock cannot exempt loading from the missing-HUD check");
        }
    }

    private static OverlayFrameVisibility.FrameVerdict verdict(boolean left, boolean shop, boolean globalVeto, String reason) {
        return new OverlayFrameVisibility.FrameVerdict(
            left, shop, globalVeto, reason, left ? "ok" : reason, shop ? "ok" : reason,
            left ? 4 : 0, shop ? 4 : 0, shop, false, !globalVeto, left, false,
            !globalVeto && !left && shop, 0.25f, 0.15f, 0.10f, 0.10f, 0.80f, 0.01f, null, null);
    }

    private static void checkProtocolAllowed(OverlayVisibilityController ctrl, OverlayVisibilityRules rules, long now) {
        check(ctrl.isLeftAllowed(now, rules) && ctrl.isShopAllowed(now, rules)
                && "隐藏左栏".equals(ctrl.leftStatus(rules)) && !ctrl.isAutoHiddenForLeft(now, rules),
                "protocol overlays available " + ctrl.state() + " " + rules.source);
    }

    private static void testHysteresisAndSafeDegradation() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.fromJson("{\"schemaVersion\":1,\"safety\":{"
                + "\"requireVisualAnchorWhenIdle\":true,\"safeDegradeOnFrameStall\":true,\"safeDegradeOnAuthLost\":true}}");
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
            && !ctrl.canPick(true, true, paused), "signed pause closes both regions and calibration");
        check(!ctrl.canPick(true, false, rules), "screen evidence alone cannot arm a picker");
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
        ctrl.observeVerdict(gen, verdict(false, false, true, "settlement_banner"), 2400L, rules);
        check(ctrl.isLeftAllowed(2400L, rules) && !ctrl.isShopAllowed(2400L, rules), "round OCR banner only stops shelf");

        // Global modal blur/scrim -> IMMEDIATE hide in 1 tick (modalHideFrames=1)
        ctrl.observeVerdict(gen, verdict(false, false, true, "modal_blur"), 2540L, rules);
        check(!ctrl.isLeftAllowed(2540L, rules) && !ctrl.isShopAllowed(2540L, rules),
            "global modal veto hides both regions immediately");
        ctrl.observeVerdict(gen, verdict(false, false, true, "settlement_banner"), 2600L, rules);
        check(!ctrl.isLeftAllowed(2600L, rules), "banner cannot release a hidden left");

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
            "refresh once per stall even across repeated queries");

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

    private static void testManualCalibrationIsolation() {
        OverlayVisibilityController ctrl = new OverlayVisibilityController();
        OverlayVisibilityRules rules = OverlayVisibilityRules.defaults();
        check(!ctrl.canPick(false, true, rules), "unusable display cannot intercept touches");
        check(!ctrl.canPick(true, false, rules), "no touch layer from main app or hidden drawer");
        check(ctrl.canPick(true, true, rules), "manual pick starts without projection or match");
        checkProtocolAllowed(ctrl, rules, 1000);
        ctrl.onProjectionStarted(1, 2000);
        ctrl.markCleanFrameRequiredFrom(2100);
        check(ctrl.canPick(true, true, rules), "manual pick never waits on a clean frame");
        ctrl.observeVerdict(1, verdict(true, true, false, ""), 2099, rules);
        check(!ctrl.isLeftAllowed(2100, rules) && !ctrl.isShopAllowed(2100, rules), "pre-drawer frame cannot revive HUD");
        ctrl.observeVerdict(1, verdict(true, false, false, ""), 2200, rules);
        ctrl.observeVerdict(1, verdict(true, false, false, ""), 2400, rules);
        check(ctrl.isLeftAllowed(2400, rules) && !ctrl.isShopAllowed(2400, rules), "ordinary combat hides closed shop");
        check(ctrl.canPick(true, true, rules), "combat does not need to expose the shop for manual geometry");
        ctrl.observeVerdict(1, verdict(false, true, false, "overview"), 2600, rules);
        ctrl.observeVerdict(1, verdict(false, true, false, "overview"), 2800, rules);
        check(!ctrl.isLeftAllowed(2800, rules) && ctrl.isShopAllowed(2800, rules), "overview permits only ordinary shop");
        ctrl.observeVerdict(1, verdict(false, false, true, "modal_dark_scrim"), 3000, rules);
        check(!ctrl.isLeftAllowed(3000, rules) && !ctrl.isShopAllowed(3000, rules), "modal still vetoes both business regions");
        check(ctrl.canPick(true, true, rules), "modal cannot abort a manual session");
        check(ctrl.checkStall(3100 + rules.frameStallMs, rules) && ctrl.canPick(true, true, rules),
                "stalled capture cannot drop the touch layer");
        ctrl.onBackgrounded(2, 7000);
        check(!ctrl.canPick(true, true, rules), "background never draws or intercepts");
        ctrl.onProjectionAuthLost(3, 7200);
        check(!ctrl.canPick(true, true, rules) && !ctrl.isLeftAllowed(7250, rules) && !ctrl.isShopAllowed(7250, rules),
                "revocation cannot lift a background veto");
        ctrl.onForegroundResumed(4, 7300);
        check(ctrl.canPick(true, true, rules), "manual picking after foreground resume");
        checkProtocolAllowed(ctrl, rules, 7350);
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
        check(ctrl.state() == OverlayVisibilityController.CaptureState.BACKGROUNDED
                && !ctrl.isLeftAllowed(1500L, rules) && !ctrl.isShopAllowed(1500L, rules),
            "revocation after background cannot restore a hidden overlay");
        OverlayService.onSharedContentVisibility(true);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.AUTH_LOST && ctrl.canPick(true, true, rules),
            "no projection created when returning to the foreground");
        checkProtocolAllowed(ctrl, rules, 1600L);

        // Explicit user stop resets to IDLE
        OverlayService.onVisualProjectionStarted(2000L);
        OverlayService.onVisualProjectionStopped(true, false);
        check(ctrl.state() == OverlayVisibilityController.CaptureState.IDLE && "隐藏左栏".equals(ctrl.leftStatus()),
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

        // 2. Overlap budget across live pass-through windows (left + shop + locked ribbon)
        AndroidOverlayGeometry.RectInt leftBox = new AndroidOverlayGeometry.RectInt(150, 20, 380, 620);
        AndroidOverlayGeometry.RectInt shopBox = new AndroidOverlayGeometry.RectInt(150, 560, 1200, 320);
        AndroidOverlayGeometry.RectInt[] windows = { leftBox, shopBox, leftR };
        check(AndroidOverlayGeometry.maxOverlapDepthForIndex(windows, 0) == 2, "disjoint overlaps are not cumulative");
        windows[2] = AndroidOverlayGeometry.computeDockedRibbonBounds("left", 30, 560, 420, 72, 2400, 108, 0);
        check(AndroidOverlayGeometry.maxOverlapDepthForIndex(windows, 0) == 3, "triple overlap detected with moved ribbon");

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
