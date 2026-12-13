package com.prts.stronghold.mobile;

/** Draw-anchored preview time. Repaints/telemetry must not extend either deadline. */
final class OverlayCalibrationTimer {
    private boolean waitingForDraw;
    private long deadline;

    void start(long now, boolean picking) {
        waitingForDraw = !picking;
        // The short attach watchdog cannot leave an invisible session running.
        deadline = now + (picking ? 30000 : 4000);
    }

    boolean drawn(long now) {
        if (!waitingForDraw) return false;
        waitingForDraw = false;
        deadline = now + 8000;
        return true;
    }

    long remaining(long now) { return Math.max(0, deadline - now); }
}
