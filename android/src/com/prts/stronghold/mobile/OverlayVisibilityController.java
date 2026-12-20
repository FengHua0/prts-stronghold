package com.prts.stronghold.mobile;

/**
 * Stateful temporal visibility, safe-degradation, and calibration-guard controller
 * for Android native overlays.
 *
 * Guarantees:
 * - Independent hysteresis for left companion and bottom shop regions.
 * - Immediate global veto when a modal dark scrim or Gaussian blur is detected.
 * - Teammate overview hides left while allowing shop independently.
 * - Background hides the HUD. Without a usable projection, protocol data drives it by default.
 * - Explicit user calibration is independent of capture.
 */
final class OverlayVisibilityController {
    // Main-thread watchdog. Never renew a token or recreate the VirtualDisplay.
    static final class FrameHealth {
        private long baseline, retryAt;
        private int attempts;
        void reset(long now) { baseline = now; retryAt = now; attempts = 0; }
        boolean needsRebind(long now, long lastFrame, long delay, boolean monitoring) {
            if (!monitoring) { reset(now); return false; }
            if (lastFrame > baseline) reset(lastFrame);
            if (attempts >= 3 || now - baseline < delay || now < retryAt) return false;
            retryAt = now + (delay << ++attempts);
            return true;
        }
    }

    enum CaptureState {
        IDLE,
        ACTIVE,
        BACKGROUNDED,
        STALLED,
        AUTH_LOST
    }

    static final class UpdateResult {
        final boolean changed;
        final boolean globalVeto;
        final boolean leftVisible;
        final boolean shopVisible;
        UpdateResult(boolean changed, boolean globalVeto, boolean leftVisible, boolean shopVisible) {
            this.changed = changed;
            this.globalVeto = globalVeto;
            this.leftVisible = leftVisible;
            this.shopVisible = shopVisible;
        }
    }

    private CaptureState state = CaptureState.IDLE;
    private CaptureState resumeState = CaptureState.IDLE;
    private long expectedGeneration = 0L;
    private long projectionStartedAtMs = 0L;
    private long lastEvaluatedAtMs = 0L;
    private long cleanFrameFloorMs = 0L;
    private OverlayFrameVisibility.FrameVerdict lastVerdict = null;

    // Any visibility query may detect a stall before the UI watchdog runs.
    private boolean stallRefreshPending;
    private boolean leftVisible = false;
    private boolean shopVisible = false;
    private int leftShowStreak = 0;
    private int leftHideStreak = 0;
    private int shopShowStreak = 0;
    private int shopHideStreak = 0;
    private int modalVetoStreak = 0;

    synchronized CaptureState state() {
        return state;
    }

    synchronized boolean hasActiveCapture() {
        return state == CaptureState.ACTIVE || state == CaptureState.STALLED;
    }

    synchronized OverlayFrameVisibility.FrameVerdict lastVerdict() {
        return lastVerdict;
    }

    synchronized void setExpectedGeneration(long generation) {
        if (generation != expectedGeneration) {
            expectedGeneration = generation;
            leftVisible = shopVisible = false;
            lastVerdict = null;
            resetStreaks();
        }
    }

    // The drawer intentionally suspended visual probes. Start a new grace period,
    // but never synthesize authorization or reuse a pre-drawer positive result.
    synchronized void markCleanFrameRequiredFrom(long nowMs) {
        if (hasActiveCapture()) {
            state = CaptureState.ACTIVE;
            projectionStartedAtMs = nowMs;
            lastEvaluatedAtMs = 0L;
            leftVisible = shopVisible = false;
        }
        cleanFrameFloorMs = Math.max(cleanFrameFloorMs, nowMs);
        lastVerdict = null;
        resetStreaks();
    }

    synchronized void onProjectionStarted(long generation, long nowMs) {
        expectedGeneration = generation;
        state = CaptureState.ACTIVE;
        projectionStartedAtMs = nowMs;
        lastEvaluatedAtMs = 0L;
        cleanFrameFloorMs = nowMs;
        lastVerdict = null;
        leftVisible = false;
        shopVisible = false;
        resetStreaks();
    }

    synchronized boolean onBackgrounded(long generation, long nowMs) {
        expectedGeneration = generation;
        boolean changed = state != CaptureState.BACKGROUNDED || leftVisible || shopVisible;
        if (state != CaptureState.BACKGROUNDED) {
            resumeState = hasActiveCapture() ? CaptureState.ACTIVE : state;
            state = CaptureState.BACKGROUNDED;
        }
        leftVisible = false;
        shopVisible = false;
        lastVerdict = null;
        cleanFrameFloorMs = Math.max(cleanFrameFloorMs, nowMs);
        resetStreaks();
        return changed;
    }

    synchronized boolean onForegroundResumed(long generation, long nowMs) {
        expectedGeneration = generation;
        if (state != CaptureState.BACKGROUNDED) return false;
        state = resumeState;
        projectionStartedAtMs = state == CaptureState.ACTIVE ? nowMs : 0L;
        lastEvaluatedAtMs = 0L;
        cleanFrameFloorMs = nowMs;
        lastVerdict = null;
        leftVisible = false;
        shopVisible = false;
        resetStreaks();
        return true;
    }

    synchronized boolean onProjectionAuthLost(long generation, long nowMs) {
        expectedGeneration = generation;
        boolean changed = state != CaptureState.AUTH_LOST || leftVisible || shopVisible;
        if (state == CaptureState.BACKGROUNDED) resumeState = CaptureState.AUTH_LOST;
        else state = CaptureState.AUTH_LOST;
        projectionStartedAtMs = 0L;
        lastEvaluatedAtMs = 0L;
        cleanFrameFloorMs = nowMs;
        lastVerdict = null;
        leftVisible = false;
        shopVisible = false;
        resetStreaks();
        return changed;
    }

    synchronized boolean onProjectionUserStopped(long generation, long nowMs) {
        expectedGeneration = generation;
        boolean changed = state != CaptureState.IDLE || leftVisible || shopVisible;
        if (state == CaptureState.BACKGROUNDED) resumeState = CaptureState.IDLE;
        else state = CaptureState.IDLE;
        projectionStartedAtMs = 0L;
        lastEvaluatedAtMs = 0L;
        cleanFrameFloorMs = nowMs;
        lastVerdict = null;
        leftVisible = false;
        shopVisible = false;
        resetStreaks();
        return changed;
    }

    synchronized void onCaptureInterrupted(long generation, long nowMs) {
        expectedGeneration = generation;
        cleanFrameFloorMs = Math.max(cleanFrameFloorMs, nowMs);
        lastVerdict = null;
        resetStreaks();
    }

    synchronized void resetAll() {
        state = resumeState = CaptureState.IDLE;
        stallRefreshPending = false;
        expectedGeneration = 0L;
        projectionStartedAtMs = 0L;
        lastEvaluatedAtMs = 0L;
        cleanFrameFloorMs = 0L;
        lastVerdict = null;
        leftVisible = false;
        shopVisible = false;
        resetStreaks();
    }

    synchronized UpdateResult observeVerdict(
        long generation,
        OverlayFrameVisibility.FrameVerdict verdict,
        long nowMs,
        OverlayVisibilityRules rules
    ) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        if (verdict == null || generation != expectedGeneration || nowMs < cleanFrameFloorMs || nowMs <= lastEvaluatedAtMs) {
            return new UpdateResult(false, false, leftVisible, shopVisible);
        }
        if (state == CaptureState.IDLE || state == CaptureState.AUTH_LOST || state == CaptureState.BACKGROUNDED) {
            return new UpdateResult(false, false, false, false);
        }
        boolean prevLeft = leftVisible;
        boolean prevShop = shopVisible;
        CaptureState prevState = state;
        String previousStatus = leftStatus(cfg);
        if (state == CaptureState.STALLED) {
            state = CaptureState.ACTIVE;
        }
        lastEvaluatedAtMs = Math.max(lastEvaluatedAtMs, nowMs);
        lastVerdict = verdict;

        if ("settlement_banner".equals(verdict.vetoReason)) {
            // 普通回合横幅冻结左栏原态，不主动恢复已被详情遮挡的左栏。
            resetStreaks();
            shopVisible = false;
        } else if (verdict.globalVeto) {
            leftShowStreak = 0;
            shopShowStreak = 0;
            modalVetoStreak++;
            if (modalVetoStreak >= cfg.modalHideFrames) {
                leftVisible = false;
                shopVisible = false;
                leftHideStreak = 0;
                shopHideStreak = 0;
            }
        } else {
            modalVetoStreak = 0;
            if (verdict.leftAllowed) {
                leftHideStreak = 0;
                if (++leftShowStreak >= cfg.leftShowFrames) {
                    leftVisible = true;
                }
            } else {
                leftShowStreak = 0;
                boolean weak = "no_board_chrome".equals(verdict.leftReason) || "clock_loading".equals(verdict.leftReason);
                if (++leftHideStreak >= (weak ? Math.max(2, cfg.leftHideFrames) : cfg.leftHideFrames)) {
                    leftVisible = false;
                }
            }
            if (verdict.shopAllowed) {
                shopHideStreak = 0;
                if (++shopShowStreak >= cfg.shopShowFrames) {
                    shopVisible = true;
                }
            } else {
                shopShowStreak = 0;
                int required = verdict.partialShelf() ? Math.max(2, cfg.shopHideFrames) : cfg.shopHideFrames;
                if (++shopHideStreak >= required) {
                    shopVisible = false;
                }
            }
        }
        boolean changed = (prevLeft != leftVisible) || (prevShop != shopVisible) || (prevState != state) || !previousStatus.equals(leftStatus(cfg));
        return new UpdateResult(changed, verdict.globalVeto, leftVisible, shopVisible);
    }

    synchronized boolean checkStall(long nowMs, OverlayVisibilityRules rules) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        if (state != CaptureState.ACTIVE) return false;
        long ref = lastEvaluatedAtMs > 0L ? lastEvaluatedAtMs : projectionStartedAtMs;
        if (ref <= 0L || nowMs - ref <= cfg.frameStallMs) return false;
        state = CaptureState.STALLED;
        stallRefreshPending = true;
        leftVisible = false;
        shopVisible = false;
        lastVerdict = null;
        resetStreaks();
        return true;
    }

    synchronized boolean isLeftAllowed(long nowMs, OverlayVisibilityRules rules) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        if (!cfg.enabled) return false;
        checkStall(nowMs, cfg);
        switch (state) {
            case ACTIVE:
                return leftVisible;
            case BACKGROUNDED:
                return !cfg.safeDegradeOnBackground;
            case STALLED:
                return !cfg.safeDegradeOnFrameStall;
            case AUTH_LOST:
                return !cfg.safeDegradeOnAuthLost;
            case IDLE:
            default:
                return !cfg.requireVisualAnchorWhenIdle;
        }
    }

    synchronized boolean isShopAllowed(long nowMs, OverlayVisibilityRules rules) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        if (!cfg.enabled) return false;
        checkStall(nowMs, cfg);
        switch (state) {
            case ACTIVE:
                return shopVisible;
            case BACKGROUNDED:
                return !cfg.safeDegradeOnBackground;
            case STALLED:
                return !cfg.safeDegradeOnFrameStall;
            case AUTH_LOST:
                return !cfg.safeDegradeOnAuthLost;
            case IDLE:
            default:
                return !cfg.requireVisualAnchorWhenIdle;
        }
    }

    synchronized boolean isAutoHiddenForLeft(long nowMs, OverlayVisibilityRules rules) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        checkStall(nowMs, cfg);
        return !isLeftAllowed(nowMs, cfg);
    }

    synchronized boolean stalled(long nowMs, OverlayVisibilityRules rules) {
        checkStall(nowMs, rules);
        return state == CaptureState.STALLED;
    }

    synchronized boolean consumeStallRefresh(long nowMs, OverlayVisibilityRules rules) {
        if (!stalled(nowMs, rules) || !stallRefreshPending) return false;
        stallRefreshPending = false;
        return true;
    }

    synchronized String leftStatus() {
        return leftStatus(OverlayVisibilityRules.defaults());
    }

    synchronized String leftStatus(OverlayVisibilityRules rules) {
        if (!rules.enabled) return "已暂停";
        switch (state) {
            case IDLE: return rules.requireVisualAnchorWhenIdle ? "自动避让中" : "隐藏左栏";
            case AUTH_LOST: return rules.safeDegradeOnAuthLost ? "自动避让中" : "隐藏左栏";
            case STALLED: return rules.safeDegradeOnFrameStall ? "恢复中" : "隐藏左栏";
            case BACKGROUNDED: return "后台";
            default:
                if (leftVisible) return "隐藏左栏";
                if (lastVerdict == null || lastVerdict.leftAllowed) return "识别中";
                return lastVerdict.globalVeto || "board_occluded".equals(lastVerdict.leftReason) ? "自动避让中" : "待确认";
        }
    }

    // 仅可见抽屉或首次贴框确认条能发起手动取点。
    synchronized boolean canPick(boolean ready, boolean visibleEntry, OverlayVisibilityRules rules) {
        return visibleEntry && rules.enabled && ready && state != CaptureState.BACKGROUNDED;
    }

    private void resetStreaks() {
        leftShowStreak = 0;
        leftHideStreak = 0;
        shopShowStreak = 0;
        shopHideStreak = 0;
        modalVetoStreak = 0;
    }
}
