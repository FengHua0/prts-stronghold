package com.prts.stronghold.mobile;

/**
 * Stateful temporal visibility, safe-degradation, and calibration-guard controller
 * for Android native overlays.
 *
 * Guarantees:
 * - Independent hysteresis for left companion and bottom shop regions.
 * - Immediate global veto when a modal dark scrim or Gaussian blur is detected.
 * - Teammate overview hides left while allowing shop independently.
 * - Safe fail-closed degradation on backgrounding, frame stall, and projection auth loss.
 * - Only a non-interactive, explicit guide may bypass visual verification.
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

    static final class CalibrationPlan {
        final boolean canStart;
        final boolean waitForFreshFrame;
        final boolean drawLeft;
        final boolean drawShop;
        final String blockNotice;

        private CalibrationPlan(boolean canStart, boolean waitForFreshFrame, boolean drawLeft, boolean drawShop, String blockNotice) {
            this.canStart = canStart;
            this.waitForFreshFrame = waitForFreshFrame;
            this.drawLeft = drawLeft;
            this.drawShop = drawShop;
            this.blockNotice = blockNotice == null ? "" : blockNotice;
        }

        static CalibrationPlan allow(boolean drawLeft, boolean drawShop) {
            return new CalibrationPlan(drawLeft || drawShop, false, drawLeft, drawShop, "");
        }

        static CalibrationPlan waiting() {
            return new CalibrationPlan(false, true, false, false, "");
        }

        static CalibrationPlan blocked(String notice) {
            return new CalibrationPlan(false, false, false, false, notice);
        }
    }

    private CaptureState state = CaptureState.IDLE;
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

    synchronized boolean isDegraded() {
        return state == CaptureState.BACKGROUNDED || state == CaptureState.STALLED || state == CaptureState.AUTH_LOST;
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
        if (state != CaptureState.IDLE && state != CaptureState.AUTH_LOST) {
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
        state = CaptureState.ACTIVE;
        projectionStartedAtMs = nowMs;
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
        state = CaptureState.AUTH_LOST;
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
        state = CaptureState.IDLE;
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
        state = CaptureState.IDLE;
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
        String previousStatus = leftStatus();
        if (state == CaptureState.STALLED) {
            state = CaptureState.ACTIVE;
        }
        lastEvaluatedAtMs = Math.max(lastEvaluatedAtMs, nowMs);
        lastVerdict = verdict;

        if (verdict.globalVeto) {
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
                if (++shopHideStreak >= cfg.shopHideFrames) {
                    shopVisible = false;
                }
            }
        }
        boolean changed = (prevLeft != leftVisible) || (prevShop != shopVisible) || (prevState != state) || !previousStatus.equals(leftStatus());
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
        switch (state) {
            case IDLE: return "未授权";
            case AUTH_LOST: return "重新授权";
            case STALLED: return "恢复中";
            case BACKGROUNDED: return "后台";
            default:
                if (leftVisible) return "藏左";
                if (lastVerdict == null || lastVerdict.leftAllowed) return "识别中";
                return lastVerdict.globalVeto || "board_occluded".equals(lastVerdict.leftReason) ? "已避让" : "待确认";
        }
    }

    synchronized String degradedNotice() {
        switch (state) {
            case IDLE:
                return "请先授权画面校准，再回到己方棋盘";
            case BACKGROUNDED:
                return "应用或游戏已切后台，浮层已安全隐藏";
            case STALLED:
                return "画面采集中断或停帧，浮层已安全隐藏";
            case AUTH_LOST:
                return "屏幕共享授权已失效，浮层已安全隐藏，请重新授权";
            default:
                return "";
        }
    }

    synchronized CalibrationPlan guidePlan(boolean usable) {
        return usable && state != CaptureState.BACKGROUNDED ? CalibrationPlan.allow(true, true)
                : CalibrationPlan.blocked("请返回横屏游戏画面");
    }

    synchronized CalibrationPlan evaluateCalibrationPlan(
        Boolean requestedLeft,
        boolean hasLiveMatch,
        boolean hasMultiSeat,
        boolean leftModeEnabled,
        boolean shopPhaseLive,
        long nowMs,
        OverlayVisibilityRules rules
    ) {
        OverlayVisibilityRules cfg = rules != null ? rules : OverlayVisibilityRules.defaults();
        checkStall(nowMs, cfg);
        if (!cfg.enabled) return CalibrationPlan.blocked("贴框已临时暂停，请稍后再试");
        if (state == CaptureState.BACKGROUNDED) {
            return CalibrationPlan.blocked("应用或游戏已切后台，请恢复游戏画面再校准");
        }
        if (state == CaptureState.AUTH_LOST) {
            return CalibrationPlan.blocked("屏幕共享授权已失效，请重新授权后再校准");
        }
        if (state == CaptureState.STALLED) {
            return CalibrationPlan.blocked("画面采集中断或停帧，请恢复游戏画面再校准");
        }
        if (state == CaptureState.IDLE) {
            if (cfg.requireVisualAnchorWhenIdle || cfg.calibrationRequireVisualAnchor) {
                return CalibrationPlan.blocked("请先开启「授权画面校准」，确认游戏画面后再试框或取点");
            }
            boolean lOk = hasLiveMatch && hasMultiSeat && leftModeEnabled;
            boolean sOk = hasLiveMatch && shopPhaseLive;
            if (requestedLeft != null) {
                if (requestedLeft) {
                    return lOk ? CalibrationPlan.allow(true, false)
                        : CalibrationPlan.blocked("当前不在多人对局画面，禁止空地盲画左框");
                }
                return sOk ? CalibrationPlan.allow(false, true)
                    : CalibrationPlan.blocked("当前不在商店备战阶段，禁止空地盲画商店");
            }
            if (!lOk && !sOk) {
                return CalibrationPlan.blocked("当前不在有效对局画面，请恢复游戏画面再校准");
            }
            return CalibrationPlan.allow(lOk, sOk);
        }

        // ACTIVE visual capture: require a fresh unobstructed frame after cleanFrameFloorMs
        boolean hasFreshCleanFrame = lastVerdict != null
            && lastEvaluatedAtMs >= cleanFrameFloorMs
            && (nowMs - lastEvaluatedAtMs) <= cfg.frameStallMs;
        if (!hasFreshCleanFrame) {
            return CalibrationPlan.waiting();
        }
        if (lastVerdict.globalVeto) {
            return CalibrationPlan.blocked("请回到己方棋盘，展开商店或露出队友头像");
        }
        boolean lOk = hasLiveMatch && hasMultiSeat && lastVerdict.leftAllowed;
        boolean sOk = hasLiveMatch && shopPhaseLive && lastVerdict.shopAllowed;
        if (requestedLeft != null) {
            if (requestedLeft) {
                return lOk ? CalibrationPlan.allow(true, false)
                    : CalibrationPlan.blocked("当前画面未检测到左侧队友头像，请回到对局画面再校准");
            }
            return sOk ? CalibrationPlan.allow(false, true)
                : CalibrationPlan.blocked("当前画面未检测到底部商店，请先展开商店再校准");
        }
        if (!lOk && !sOk) {
            return CalibrationPlan.blocked("当前画面未检测到左框或商店，请回到对局画面再试框");
        }
        return CalibrationPlan.allow(lOk, sOk);
    }

    private void resetStreaks() {
        leftShowStreak = 0;
        leftHideStreak = 0;
        shopShowStreak = 0;
        shopHideStreak = 0;
        modalVetoStreak = 0;
    }
}
