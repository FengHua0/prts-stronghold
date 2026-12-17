package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;

public final class OverlayOcclusionTest {
    private static int checks;
    private static void check(boolean value, String name) {
        if (!value) throw new AssertionError(name);
        checks++;
    }

    private static int classify(String pkg, String name, boolean full) {
        return OverlayOcclusion.classifyWindowEvent(pkg, name, full, "own", "ime");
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
        check(classify("com.tencent.mm", "LauncherUI", false) == OverlayOcclusion.UNKNOWN, "floating chat");
        OverlayOcclusion gate = new OverlayOcclusion(34);
        int game = classify(OverlayOcclusion.GAMES[0], "GameActivity", true);
        check(gate.switchWindow(classify("com.android.settings", "Settings", true)) && gate.away(), "settings hidden");
        check(gate.onLaunchingGame() && !gate.away(), "explicit launch clears stale settings without a game event");
        check(gate.switchWindow(game) && !gate.away(), "launch did not invent a game event");
        check(!gate.onLaunchingGame() && !gate.switchWindow(game), "repeat launch keeps known game");
        for (String name : new String[]{"android.widget.FrameLayout", "android.view.View", "android.app.Dialog",
                "android.app.AlertDialog", "Toast", "tool.PopupWindow", "FloatView", "OverlayActivity", "SideBar",
                "tool.GameSpace", "ScreenRecordService", "InputMethod", "StatusBar", "NavigationBar", "", null}) {
            int result = classify("tool", name, true);
            check(result == OverlayOcclusion.UNKNOWN && !gate.switchWindow(result) && !gate.away(), "ignore " + name);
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

    public static void main(String[] args) {
        testWindows();
        testAuthorization();
        OverlayOcclusion gate = new OverlayOcclusion(31);
        check(!gate.leftHidden() && !gate.shopHidden(), "no authorization or samples required");
        check(gate.remaining(1000) == -1 && !gate.begin(1000), "no idle shots");
        gate.touch(0);
        check(gate.remaining(0) == 180 && !gate.begin(179), "first shot scheduled on tap");
        check(gate.begin(OverlayOcclusion.FIRST_MS), "first shot");
        check(!gate.begin(OverlayOcclusion.SECOND_MS), "single flight");
        gate.finish();
        check(!gate.begin(549) && gate.remaining(549) == 1 && gate.begin(550), "second shot at +550ms");
        gate.finish();
        check(gate.remaining(2000) == -1 && !gate.begin(2000), "never schedules a third shot");
        gate.touch(560);
        check(!gate.begin(909) && gate.remaining(909) == 1 && gate.begin(910), "360 ms throttle across taps");
        check(gate.remaining(1300) == -1, "wait for slow callback without polling");
        gate.finish();
        check(gate.begin(1300), "second shot retained after slow callback");
        gate.finish();
        gate.observe(OverlayOcclusion.BOTH);
        gate.touch(1400);
        check(!gate.observe(OverlayOcclusion.BOTH) && !gate.leftHidden(), "transient");
        check(gate.observe(OverlayOcclusion.BOTH) && gate.leftHidden() && gate.shopHidden(), "detail");
        check(!gate.observe(OverlayOcclusion.LEFT) && gate.observe(OverlayOcclusion.LEFT)
                && gate.leftHidden() && !gate.shopHidden(), "overview with a real shelf");
        check(!gate.observe(0) && gate.observe(0) && !gate.leftHidden(), "clear");
        gate.observe(OverlayOcclusion.BOTH);
        gate.reset();
        check(gate.remaining(9999) == -1, "reset cancels both deadlines");
        check(!gate.observe(OverlayOcclusion.BOTH), "no stale votes after interruption");
        gate.observe(OverlayOcclusion.BOTH);
        gate.reset();
        check(!gate.leftHidden() && !gate.shopHidden(), "revocation fails open");
        OverlayOcclusion api30 = new OverlayOcclusion(30);
        api30.touch(0);
        check(api30.begin(180), "API 30 first sample");
        api30.finish();
        check(!api30.observe(OverlayOcclusion.BOTH), "one vote is insufficient");
        check(!api30.begin(550) && !api30.begin(1229) && api30.begin(1230), "API 30 waits 1050 ms");
        check(api30.retryAfterLimit(1240), "system limit reschedules second shot");
        api30.finish();
        check(!api30.begin(2289) && api30.begin(2290), "retry backs off from failure callback");
        api30.finish();
        check(api30.observe(OverlayOcclusion.BOTH) && api30.shopHidden() && api30.remaining(5000) == -1,
                "rescheduled second shot preserves first vote without an extra shot");
        api30.touch(2300);
        check(!api30.begin(3339) && api30.begin(3340), "API 30 throttle spans taps");
        check(api30.retryAfterLimit(3340), "first sample may be rate limited too");
        api30.finish();
        check(api30.begin(4390), "first sample retried");
        api30.finish();
        check(api30.begin(5440) && !api30.retryAfterLimit(5440), "second retained, retries capped per tap");
        api30.finish();
        api30.reset();
        check(api30.remaining(9000) == -1 && !api30.leftHidden(), "no background retry after reset");
        ByteBuffer blank = ByteBuffer.allocate(640 * 360 * 4);
        check(OverlayFrameVisibility.occlusion(blank, 640, 360, 640 * 4, 0, 0, 0, 0,
                false, false, 100, OverlayVisibilityRules.defaults()) == OverlayOcclusion.CLEAR, "unavailable screenshot");
        System.out.println("OverlayOcclusion: " + checks + " checks passed");
    }
}
