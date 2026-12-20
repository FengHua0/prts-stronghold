package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;
import org.json.JSONArray;
import org.json.JSONObject;

public final class OverlayOcclusionTest {
    private static int checks;
    private static void check(boolean value, String name) {
        if (!value) throw new AssertionError(name);
        checks++;
    }

    private static int classify(String pkg, String name, boolean full) {
        return new OverlayOcclusion(31).classifyWindowEvent(pkg, name, full, "own", "ime");
    }

    private static void testWindows() {
        for (String game : OverlayOcclusion.GAMES) {
            check(classify(game, "android.app.Dialog", false) == OverlayOcclusion.GAME, "recognize " + game);
        }
        for (String pkg : new String[]{"own", "ime", "android", "com.android.systemui", null, "",
                "com.xiaomi.joyose", "com.miui.screenrecorder", "com.android.permissioncontroller",
                "com.google.android.permissioncontroller", "com.vivo.gamecube", "cn.nubia.gamelauncher",
                "com.oplus.games", "com.samsung.android.game.gametools", "com.huawei.gameassistant"}) {
            check(classify(pkg, "MainActivity", true) == OverlayOcclusion.UNKNOWN, "ignore transient " + pkg);
        }
        check(classify("com.hypergryph.arknights.fake", "MainActivity", true) == OverlayOcclusion.OTHER, "exact package");
        String security = "com.miui.securitycenter";
        check(classify(security, "com.miui.gamebooster.GameTurboActivity", true) == OverlayOcclusion.UNKNOWN, "game turbo");
        check(classify(security, "TouchAssistant", true) == OverlayOcclusion.UNKNOWN, "security helper");
        check(classify(security, "MainActivity", true) == OverlayOcclusion.OTHER, "security app itself");
        OverlayOcclusion gate = new OverlayOcclusion(34);
        check(!gate.away() && !gate.canCapture(), "unknown foreground permits protocol display only");
        int game = classify(OverlayOcclusion.GAMES.get(0), "GameActivity", true);
        check(gate.switchWindow(classify("com.android.settings", "Settings", true)) && gate.away(), "settings hidden");
        check(!gate.switchWindow(OverlayOcclusion.COVERED) && gate.away() && !gate.canCapture(), "floating app cannot revive HUD");
        check(gate.onLaunchingGame() && !gate.away() && !gate.canCapture(), "explicit launch clears stale settings without a game event");
        check(gate.switchWindow(game) && !gate.away(), "launch did not invent a game event");
        check(!gate.onLaunchingGame() && !gate.switchWindow(game), "repeat launch keeps known game");
        for (String pkg : new String[]{"com.tencent.mm", "com.tencent.mobileqq", "com.miui.freeform"}) {
            int covered = classify(pkg, "LauncherUI", false);
            check(covered == OverlayOcclusion.COVERED && gate.switchWindow(covered) && !gate.canCapture()
                    && !gate.away(), "external small window disables capture only: " + pkg);
            check(!gate.switchWindow(classify("ime", "Keyboard", false)) && !gate.canCapture(), "IME does not restore capture");
            check(gate.switchWindow(game) && gate.canCapture() && !gate.away(), "game restores capture");
        }
        SceneDiagnostics.window("com.tencent.mm", "LauncherUI", false, OverlayOcclusion.COVERED);
        check("COVERED".equals(SceneDiagnostics.recentWindows().getJSONObject(0).getString("result")), "covered diagnostic");
        for (String name : new String[]{"android.widget.FrameLayout", "android.view.View", "android.app.Dialog",
                "android.app.AlertDialog", "Toast", "tool.PopupWindow", "FloatView", "OverlayActivity", "SideBar",
                "tool.GameSpace", "ScreenRecordService", "InputMethod", "StatusBar", "NavigationBar", "", null}) {
            int result = classify("tool", name, true);
            check(result == OverlayOcclusion.UNKNOWN && !gate.switchWindow(result) && gate.canCapture(), "ignore " + name);
        }
        for (String[] app : new String[][]{{"com.miui.home", "com.miui.home.launcher.Launcher"},
                {"com.tencent.mm", "com.tencent.mm.ui.LauncherUI"}, {"com.tencent.mobileqq", "SplashActivity"},
                {"com.android.settings", "Settings$AccessibilitySettingsActivity"}, {"com.android.chrome", "ChromeTabbedActivity"}}) {
            int result = classify(app[0], app[1], true);
            check(result == OverlayOcclusion.OTHER && gate.switchWindow(result) && gate.away(), "leave for " + app[0]);
            check(!gate.switchWindow(classify(security, "GameBooster", false)) && gate.away(), "popup does not revive HUD");
            check(gate.switchWindow(game) && !gate.away(), "game restored from " + app[0]);
        }
        for (int i = 0; i < 8; i++) SceneDiagnostics.window("tool", "Overlay" + i, false, OverlayOcclusion.UNKNOWN);
        org.json.JSONArray recent = SceneDiagnostics.recentWindows();
        check(recent.length() == 6 && "Overlay2".equals(recent.getJSONObject(0).getString("class"))
                && recent.getJSONObject(5).length() == 4 && !recent.getJSONObject(5).getBoolean("full")
                && "UNKNOWN".equals(recent.getJSONObject(5).getString("result")), "bounded window metadata only");
    }

    private static void testRomWindows() {
        JSONObject config = new JSONObject().put("games", new JSONArray().put("com.vendor.fake"))
                .put("extraOverlayPackages", new JSONArray().put("com.vendor.tools").put("com.hypergryph.arknights"))
                .put("extraOverlayClassesByPackage", new JSONObject()
                        .put("com.vendor.host", new JSONArray().put("  AssistRail  "))
                        .put("com.YoStarEN.Arknights", new JSONArray().put("activity"))
                        .put("*", new JSONArray().put("activity")));
        OverlayVisibilityRules rules = OverlayVisibilityRules.fromJson(
                new JSONObject().put("schemaVersion", 1).put("occlusion", config).toString());
        check("json".equals(rules.source), "ROM config must not fall back to defaults");
        OverlayOcclusion gate = new OverlayOcclusion(31, () -> rules.occlusion);
        String rail = "vendor.AssistRAILActivity";
        check(gate.classifyWindowEvent("com.vendor.tools.copy", "MainActivity", true, "own", "ime") == OverlayOcclusion.OTHER
                && gate.classifyWindowEvent("com.vendor.host", "MainActivity", true, "own", "ime") == OverlayOcclusion.OTHER,
                "unmatched full-screen apps and classes are still OTHER");
        int foreign = gate.classifyWindowEvent("com.vendor.fake", rail, true, "own", "ime");
        int covered = gate.classifyWindowEvent("com.vendor.fake", rail, false, "own", "ime");
        check(foreign == OverlayOcclusion.OTHER && covered == OverlayOcclusion.COVERED
                && gate.switchWindow(foreign) && !gate.switchWindow(covered) && gate.away() && !gate.canCapture(),
                "same class in another app cannot claim game eligibility or revive a hidden HUD");
        int nativeGame = gate.classifyWindowEvent(OverlayOcclusion.GAMES.get(0), "GameActivity", true, "own", "ime");
        for (boolean full : new boolean[]{true, false}) {
            for (int event : new int[]{
                    gate.classifyWindowEvent("com.vendor.tools", "MainActivity", full, "own", "ime"),
                    gate.classifyWindowEvent("com.vendor.host", rail, full, "own", "ime"),
                    gate.classifyWindowEvent("com.vendor.host", "AssistRailDialog", full, "own", "ime")}) {
                check(event == OverlayOcclusion.COVERED && !gate.switchWindow(event) && gate.away() && !gate.canCapture(),
                        "ROM window cannot revive HUD from OTHER");
                check(gate.switchWindow(nativeGame) && gate.canCapture(), "native game grants capture");
                gate.touch(100);
                check(gate.remaining(100) == 60, "game touch queued");
                check(PrtsOcclusionAccessibilityService.applyWindowChange(gate, event, gate::reset)
                        && !gate.away() && !gate.canCapture() && gate.remaining(100) == -1,
                        "ROM window revokes capture and cancels queued shots without hiding HUD");
                check(gate.switchWindow(nativeGame) && gate.canCapture() && !gate.begin(160), "return never replays old touch");
                check(gate.switchWindow(foreign), "return to OTHER");
            }
        }
        for (String game : OverlayOcclusion.GAMES) {
            int event = gate.classifyWindowEvent(game, rail, true, "own", "ime");
            check(event == OverlayOcclusion.GAME && gate.switchWindow(event) && gate.canCapture(),
                    "native game takes precedence over ROM rules: " + game);
            check(gate.switchWindow(covered) && !gate.canCapture() && !gate.away(), "small window immediately revokes capture");
            check(!gate.switchWindow(gate.classifyWindowEvent("com.vendor.host", rail, false, "own", "ime"))
                    && !gate.canCapture(), "a ROM exception cannot restore capture");
        }
    }

    private static void testLongDrag() {
        for (int sdk : new int[]{30, 31}) {
            long floor = sdk == 30 ? 1050 : 360;
            for (boolean cancelled : new boolean[]{false, true}) {
                OverlayOcclusion gate = new OverlayOcclusion(sdk);
                gate.touch(0);
                shot(gate, 120, OverlayOcclusion.BOTH);
                shot(gate, 120 + floor, OverlayOcclusion.BOTH);
                long firstTail = Math.max(1400, 120 + 2 * floor);
                shot(gate, firstTail, OverlayOcclusion.BOTH);
                long secondTail = Math.max(2800, firstTail + floor);
                check(gate.leftHidden() && gate.remaining(2500) == secondTail - 2500, "2.5s drag still has one tail");
                shot(gate, secondTail, cancelled ? OverlayOcclusion.CLEAR : OverlayOcclusion.BOTH);
                if (cancelled) {
                    check(gate.leftHidden(), "long drag release requires a second vote");
                    shot(gate, secondTail + floor, OverlayOcclusion.CLEAR);
                }
                check(gate.leftHidden() != cancelled && gate.shopHidden() != cancelled && gate.remaining(10000) == -1,
                        "second tail stops after stable cover or confirmed release on " + sdk);
            }
        }
    }

    private static void testAuthorization() {
        for (String pkg : new String[]{"com.prts.stronghold.mobile", "com.stronghold.telemetry"}) {
            String service = ".PrtsOcclusionAccessibilityService";
            String full = pkg + "/" + pkg + service, abbreviated = pkg + "/" + service;
            for (String id : new String[]{full, abbreviated}) {
                String match = PrtsOcclusionAccessibilityService.listedComponent("other/.Service:" + id + ":more/.Service", full, abbreviated);
                check(id.equals(match) && PrtsOcclusionAccessibilityService.resolveStatus(34, false, match != null) == 2,
                        "retained authorization with disconnected service " + id);
            }
            for (String list : new String[]{null, "", "other/" + pkg + service, abbreviated + "Backup", pkg + "/.OtherService"}) {
                boolean listed = PrtsOcclusionAccessibilityService.listedComponent(list, full, abbreviated) != null;
                check(!listed && PrtsOcclusionAccessibilityService.resolveStatus(30, false, listed) == 0, "exact component only");
            }
        }
        check(PrtsOcclusionAccessibilityService.resolveStatus(30, true, false) == 1, "active before settings propagate");
        check(PrtsOcclusionAccessibilityService.resolveStatus(29, false, true) == -1, "unsupported below Android 11");
    }

    private static void shot(OverlayOcclusion gate, long time, int mask) {
        check(gate.begin(time), "expected shot at " + time);
        check(gate.remaining(time + 2000) == -1, "single flight");
        gate.complete(time + 5, mask, false);
    }

    private static void testMasks() {
        OverlayOcclusion gate = new OverlayOcclusion(31);
        check(OverlayOcclusion.UNKNOWN == -1 && OverlayOcclusion.CLEAR == 0 && OverlayOcclusion.LEFT == 1
                && OverlayOcclusion.SHOP == 2 && OverlayOcclusion.BOTH == 3, "mask values");
        check(!gate.leftHidden() && !gate.shopHidden(), "no authorization or samples required");
        check(!gate.observe(OverlayOcclusion.LEFT) && !gate.observe(OverlayOcclusion.UNKNOWN)
                && gate.observe(OverlayOcclusion.BOTH) && gate.leftHidden() && !gate.shopHidden(), "independent left votes");
        check(gate.observe(OverlayOcclusion.SHOP) && gate.leftHidden() && gate.shopHidden(), "independent shop votes");
        check(!gate.observe(OverlayOcclusion.UNKNOWN) && gate.leftHidden() && gate.shopHidden(), "no revival on black");
        check(gate.observe(OverlayOcclusion.SHOP) && !gate.leftHidden() && gate.shopHidden(), "shop only");
        check(!gate.observe(OverlayOcclusion.CLEAR) && gate.observe(OverlayOcclusion.LEFT)
                && !gate.leftHidden() && !gate.shopHidden(), "shop recovers while left disagrees");
        gate.reset();
        check(!gate.observe(OverlayOcclusion.LEFT), "no stale votes after interruption");
        gate.observe(OverlayOcclusion.BOTH);
        gate.reset();
        check(!gate.leftHidden() && !gate.shopHidden(), "revocation fails open");
    }

    private static void testPartialShelf() {
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            int gap = sdk == 30 ? 1050 : 360;
            gate.review(0);
            shot(gate, 60, OverlayOcclusion.WEAK_SHOP);
            shot(gate, 60 + gap, OverlayOcclusion.WEAK_SHOP);
            check(!gate.shopHidden(), "two partial shots wait for the bounded deciding frame");
            shot(gate, 60 + gap * 2, OverlayOcclusion.CLEAR);
            check(!gate.shopHidden() && gate.remaining(5000) == -1, "a purchase animation ends without flicker or polling");
            gate.review(5000);
            for (int i = 0; i < 3; i++) shot(gate, 5060 + gap * i, OverlayOcclusion.WEAK_SHOP);
            check(gate.shopHidden() && gate.remaining(9000) == -1, "sustained partial evidence hides then stops");
            gate.observe(OverlayOcclusion.CLEAR);
            gate.observe(OverlayOcclusion.WEAK_SHOP);
            check(gate.shopHidden(), "a partial reading cannot reopen a hidden shelf");
            gate.reset();
            gate.observe(OverlayOcclusion.HARD_LEFT | OverlayOcclusion.WEAK_SHOP);
            check(gate.leftHidden() && !gate.shopHidden(), "detail cannot promote a partial shelf to a hard veto");
            gate.observe(OverlayOcclusion.HARD_BOTH);
            check(gate.leftHidden() && gate.shopHidden(), "popup still hides both immediately");
        }
    }

    private static void testTouchWindow() {
        OverlayOcclusion gate = new OverlayOcclusion(31);
        check(gate.remaining(0) == -1 && !gate.begin(0), "no idle shots");
        gate.touch(0);
        check(gate.remaining(0) == 60 && !gate.begin(59), "fast first shot");
        shot(gate, 60, OverlayOcclusion.CLEAR);
        check(!gate.begin(419) && gate.remaining(419) == 1, "360 ms floor");
        shot(gate, 420, OverlayOcclusion.CLEAR);
        check(gate.remaining(2000) == -1, "stable clear has no third shot");
        gate.touch(500);
        check(!gate.begin(779), "throttle spans taps");
        shot(gate, 840, OverlayOcclusion.CLEAR);
        shot(gate, 1200, OverlayOcclusion.BOTH);
        check(!gate.leftHidden() && gate.remaining(1205) == 355, "animation split requests deciding frame");
        shot(gate, 1560, OverlayOcclusion.BOTH);
        check(gate.leftHidden() && gate.shopHidden() && gate.remaining(1565) == 355, "hidden, tail respects floor");
        shot(gate, 1920, OverlayOcclusion.CLEAR);
        check(gate.shopHidden(), "drag release still requires confirmation");
        shot(gate, 2280, OverlayOcclusion.CLEAR);
        check(!gate.shopHidden() && !gate.leftHidden() && gate.remaining(2300) == -1, "drag recovers then stops");

        gate.touch(3000);
        gate.touch(3100);
        check(gate.begin(3120), "rapid taps never starve first shot");
        gate.touch(3160);
        check(!gate.begin(3520), "re-tap cannot invalidate or overlap in-flight frame");
        gate.complete(3530, OverlayOcclusion.LEFT, false);
        gate.touch(3531);
        shot(gate, 3532, OverlayOcclusion.BOTH);
        check(gate.leftHidden() && !gate.shopHidden(), "same-direction vote preserved across taps");
        shot(gate, 4011, OverlayOcclusion.BOTH);
        check(gate.shopHidden() && gate.remaining(4016) == 915, "tail measured from last tap");
        shot(gate, 4931, OverlayOcclusion.UNKNOWN);
        check(gate.leftHidden() && gate.shopHidden() && gate.remaining(6000) == -1, "one unknown tail then idle");
        gate.review(6000);
        shot(gate, 6120, OverlayOcclusion.SHOP);
        shot(gate, 6480, OverlayOcclusion.SHOP);
        check(!gate.leftHidden() && gate.shopHidden() && gate.remaining(6500) == -1, "drawer review has no drag tail");
        gate.touch(7000);
        check(gate.begin(7120), "old frame in flight");
        gate.reset();
        gate.touch(7130);
        check(gate.remaining(7600) == -1, "old worker must return even across epoch change");
        gate.finish();
        shot(gate, 7600, OverlayOcclusion.UNKNOWN);
        shot(gate, 7960, OverlayOcclusion.UNKNOWN);
        check(gate.remaining(8100) == -1 && !gate.leftHidden(), "protected frames stop without a vote");
    }

    private static void testFastHideAndStableRestore() {
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            long second = sdk == 30 ? 1110 : 420;
            gate.touch(0);
            for (int t = 5; t < 60; t += 5) gate.touch(t);
            shot(gate, 60, OverlayOcclusion.HARD_BOTH);
            check(gate.leftHidden() && gate.shopHidden(), "first hard sample covers a 576ms popup");
            for (int t = 85; t < second; t += 35) gate.touch(t);
            check(gate.remaining(second - 1) == 1, "tap burst preserves confirmation time on " + sdk);
            shot(gate, second, OverlayOcclusion.CLEAR);
            check(gate.leftHidden() && gate.shopHidden(), "one clear cannot restore either bit");
            shot(gate, second + (sdk == 30 ? 1050 : 360), OverlayOcclusion.SHOP);
            check(!gate.leftHidden() && gate.shopHidden(), "return from modal to closed board only restores left");
            gate.observe(OverlayOcclusion.HARD_LEFT);
            check(gate.leftHidden() && gate.shopHidden(), "hard detail cannot clear a closed shop in one frame");
            gate.observe(OverlayOcclusion.SHOP);
            gate.observe(OverlayOcclusion.SHOP);
            check(!gate.leftHidden() && gate.shopHidden(), "transition followed by empty board stays closed");
            gate.observe(OverlayOcclusion.CLEAR);
            check(gate.shopHidden(), "actual shelf still needs two votes");
            gate.observe(OverlayOcclusion.CLEAR);
            check(!gate.shopHidden(), "confirmed shelf opens");
            gate.reset();
            check(!gate.observe(OverlayOcclusion.UNKNOWN) && !gate.observe(OverlayOcclusion.SHOP)
                    && !gate.shopHidden(), "unknown and weak miss never fast-hide");
            check(gate.observe(OverlayOcclusion.HARD_LEFT) && gate.leftHidden() && !gate.shopHidden(),
                    "detail with a shelf only fast-hides left");
        }
    }

    private static void testReviewRestore() {
        for (int sdk : new int[]{30, 31}) {
            long interval = sdk == 30 ? 1050 : 360;
            for (int last : new int[]{OverlayOcclusion.CLEAR, OverlayOcclusion.BOTH, OverlayOcclusion.UNKNOWN}) {
                OverlayOcclusion gate = new OverlayOcclusion(sdk);
                gate.review(0);
                shot(gate, 60, OverlayOcclusion.CLEAR);
                shot(gate, 60 + interval, OverlayOcclusion.HARD_BOTH);
                shot(gate, 60 + 2 * interval, OverlayOcclusion.CLEAR);
                long restore = 60 + 3 * interval;
                check(gate.leftHidden() && gate.shopState() == OverlayOcclusion.ShopState.CLOSED
                        && gate.remaining(restore - 1) == 1 && !gate.begin(restore - 1),
                        "one clear after hard cover needs a rate-limited restore on " + sdk);
                shot(gate, restore, last);
                boolean clear = last == OverlayOcclusion.CLEAR;
                check(gate.leftHidden() == !clear && gate.shopState() == (clear
                        ? OverlayOcclusion.ShopState.OPEN : OverlayOcclusion.ShopState.CLOSED)
                        && gate.remaining(restore + 5) == -1, "review stops after restore " + last + " on " + sdk);
            }
        }
    }

    private static void testConfiguredReview() {
        OverlayVisibilityRules rules = OverlayVisibilityRules.fromJson("{\"schemaVersion\":1,\"occlusion\":"
                + "{\"firstMs\":95,\"secondMs\":855,\"fastHideEnabled\":false}}");
        for (int hard : new int[]{OverlayOcclusion.HARD_LEFT, OverlayOcclusion.HARD_BOTH}) {
            OverlayOcclusion gate = new OverlayOcclusion(31, () -> rules.occlusion);
            gate.review(0);
            check(gate.remaining(0) == 95 && !gate.begin(94), "configured first delay");
            shot(gate, 95, hard);
            check(!gate.leftHidden() && !gate.shopHidden() && gate.remaining(95) == 760 && !gate.begin(854),
                    "hard vote waits for configured second frame");
            shot(gate, 855, hard);
            check(gate.leftHidden() && gate.shopHidden() == (hard == OverlayOcclusion.HARD_BOTH)
                    && gate.remaining(860) == -1, "two hard votes confirm only their own bits and stop");

            gate.review(2000);
            shot(gate, 2095, OverlayOcclusion.CLEAR);
            check(gate.leftHidden(), "one clear cannot restore even without fast hide");
            shot(gate, 2855, hard);
            shot(gate, 3215, OverlayOcclusion.CLEAR);
            check(gate.leftHidden() && gate.remaining(3220) == 355, "reversed DECIDE needs one RESTORE");
            shot(gate, 3575, OverlayOcclusion.CLEAR);
            check(!gate.leftHidden() && !gate.shopHidden() && gate.remaining(3580) == -1, "RESTORE terminates");

            gate.review(4000);
            shot(gate, 4095, OverlayOcclusion.CLEAR);
            shot(gate, 4855, hard);
            shot(gate, 5215, OverlayOcclusion.CLEAR);
            check(!gate.leftHidden() && !gate.shopHidden() && gate.remaining(5220) == -1,
                    "unconfirmed hard vote does not invent a restore or a new pair");
        }
        OverlayVisibilityRules fast = OverlayVisibilityRules.fromJson("{\"occlusion\":"
                + "{\"firstMs\":0,\"secondMs\":1,\"minIntervalMs\":1,\"android11IntervalMs\":1}}");
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk, () -> fast.occlusion);
            long interval = sdk == 30 ? 1050 : 360;
            gate.touch(0);
            shot(gate, 20, OverlayOcclusion.CLEAR);
            check(gate.remaining(20) == interval && !gate.begin(19 + interval), "native floor beats JSON on " + sdk);
            shot(gate, 20 + interval, OverlayOcclusion.CLEAR);
            check(gate.remaining(25 + interval) == -1, "stable pair stops on " + sdk);
        }
    }

    private static void testRateLimit() {
        OverlayOcclusion api30 = new OverlayOcclusion(30);
        api30.touch(0);
        shot(api30, 120, OverlayOcclusion.BOTH);
        check(!api30.begin(480) && !api30.begin(1169) && api30.begin(1170), "API 30 waits 1050 ms");
        api30.complete(1180, OverlayOcclusion.UNKNOWN, true);
        check(!api30.begin(2229), "retry backs off from failure callback");
        shot(api30, 2230, OverlayOcclusion.BOTH);
        check(api30.leftHidden() && api30.shopHidden(), "rate limit did not clear the first vote");
        shot(api30, 3280, OverlayOcclusion.BOTH);
        shot(api30, 4330, OverlayOcclusion.BOTH);
        check(api30.remaining(5000) == -1, "stable hidden stops after two tails");
        api30.review(5000);
        check(api30.begin(5380), "first frame may be limited too");
        api30.complete(5390, OverlayOcclusion.UNKNOWN, true);
        shot(api30, 6440, OverlayOcclusion.BOTH);
        check(api30.begin(7490), "second frame retained");
        api30.complete(7500, OverlayOcclusion.UNKNOWN, true);
        check(api30.remaining(9000) == -1 && api30.leftHidden(), "one retry budget, no false restore");
    }

    public static void main(String[] args) {
        testWindows();
        testRomWindows();
        testAuthorization();
        testMasks();
        testPartialShelf();
        testTouchWindow();
        testFastHideAndStableRestore();
        testReviewRestore();
        testConfiguredReview();
        testLongDrag();
        testRateLimit();
        ByteBuffer blank = ByteBuffer.allocate(640 * 360 * 4);
        check(OverlayFrameVisibility.occlusion(blank, 640, 360, 640 * 4, 0, 0, 0, 0,
                false, false, 100, OverlayVisibilityRules.defaults()) == OverlayOcclusion.UNKNOWN, "unavailable screenshot");
        System.out.println("OverlayOcclusion: " + checks + " checks passed");
    }
}
