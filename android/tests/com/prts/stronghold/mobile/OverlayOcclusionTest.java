package com.prts.stronghold.mobile;

import java.nio.ByteBuffer;

public final class OverlayOcclusionTest {
    private static int checks;
    private static void check(boolean value, String name) {
        if (!value) throw new AssertionError(name);
        checks++;
    }

    public static void main(String[] args) {
        for (String game : OverlayOcclusion.GAMES) {
            check(OverlayOcclusion.foreground(game, "own", "ime") == OverlayOcclusion.GAME, "recognize " + game);
        }
        for (String transientWindow : new String[]{"own", "ime", "android", "com.android.systemui", null}) {
            check(OverlayOcclusion.foreground(transientWindow, "own", "ime") == OverlayOcclusion.UNKNOWN, "ignore transient");
        }
        check(OverlayOcclusion.foreground("com.hypergryph.arknights.fake", "own", "ime") == OverlayOcclusion.OTHER, "exact package");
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
