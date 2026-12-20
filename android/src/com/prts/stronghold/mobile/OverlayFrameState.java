package com.prts.stronghold.mobile;

import java.util.List;
import java.util.Objects;

/** Display-only guard. Observe BEFORE the HUD throttle can coalesce stop/start. */
final class OverlayFrameState {
    private long version = -1, firstLiveVersion = Long.MAX_VALUE;
    private long firstShopVersion;
    private boolean running;
    private BattleCaptureState.OverlayFrame retained;
    private List<BattleCaptureState.ShopGoodSnapshot> retainedGoods;
    private int matchId, round, selfSeat, widestSlot;
    private String mode;
    private volatile boolean sharedContentVisible = true;

    void visibility(boolean visible) { sharedContentVisible = visible; }
    boolean visible() { return sharedContentVisible; }

    synchronized void observe(BattleCaptureState.OverlayFrame snap) {
        if (snap != null && snap.stateVersion <= version) return;
        if (snap != null) version = snap.stateVersion;
        boolean suspect = snap != null && snap.presence == BattleCaptureState.OverlayPresence.SUSPECT;
        if (suspect && running && snap.vpnRunning) {
            // 暂隐使排队中的旧帧失效，同局重连仍沿用买卡前观测到的货架宽度。
            firstLiveVersion = Long.MAX_VALUE;
            return;
        }
        if (snap == null || !snap.inMatch() || !running) {
            firstLiveVersion = Long.MAX_VALUE;
            running = snap != null && snap.vpnRunning;
            firstShopVersion = version;
            round = widestSlot = 0;
            // setStatus(true) republishes the old round. A status/version bump
            // alone is not evidence that the game has produced a new state.
            retained = running && snap.inMatch() ? snap : null;
            retainedGoods = running && (retained != null || suspect) && !snap.selfShopGoods.isEmpty() ? snap.selfShopGoods : null;
            return;
        }
        // Snapshots copy the list but retain the immutable entries until an
        // actual shelf update. A new log/HP value cannot revive those entries.
        if (retainedGoods != null && !retainedGoods.equals(snap.selfShopGoods)) {
            retainedGoods = null;
            firstShopVersion = version;
        }
        if (retained != null) {
            if (snap.currentRound == retained.currentRound && snap.selfSeat == retained.selfSeat
                    && snap.selfHp == retained.selfHp && Objects.equals(snap.phase, retained.phase)
                    && snap.selfShopGoods.equals(retained.selfShopGoods)
                    && snap.latestLog == retained.latestLog) return;
            retained = null;
        }
        if (snap.currentRound <= 0 || snap.currentRound < round) {
            firstLiveVersion = Long.MAX_VALUE;
            widestSlot = 0;
        }
        if (matchId != snap.matchId || round != snap.currentRound || selfSeat != snap.selfSeat || !Objects.equals(mode, snap.modeId)) {
            widestSlot = 0;
            firstLiveVersion = Long.MAX_VALUE;
        }
        matchId = snap.matchId;
        round = snap.currentRound;
        selfSeat = snap.selfSeat;
        mode = snap.modeId;
        if (round <= 0) return;
        firstLiveVersion = Math.min(firstLiveVersion, version);
        // Protocol slots run right-to-left. A purchase removes the entry, not
        // its place in the grid. Remember even a full frame skipped by the UI.
        if (retainedGoods != null || !("prep".equals(snap.phase) || "special_prep".equals(snap.phase))) return;
        for (BattleCaptureState.ShopGoodSnapshot good : snap.selfShopGoods) {
            if (good.slot >= 0 && good.slot < 6) widestSlot = Math.max(widestSlot, good.slot + 1);
        }
    }

    private boolean current(BattleCaptureState.TelemetrySnapshot snap) {
        return running && snap != null && snap.inMatch()
                && snap.currentRound == round && snap.stateVersion >= firstLiveVersion;
    }

    synchronized BattleCaptureState.TelemetrySnapshot forDisplay(BattleCaptureState.TelemetrySnapshot snap) {
        return snap == null || current(snap) ? snap : snap.standby();
    }

    synchronized boolean live(BattleCaptureState.TelemetrySnapshot snap) {
        return visible() && current(snap);
    }

    synchronized boolean shopLive(BattleCaptureState.TelemetrySnapshot snap) {
        return live(snap) && retainedGoods == null && snap.stateVersion >= firstShopVersion;
    }

    synchronized boolean knownSlots(BattleCaptureState.TelemetrySnapshot snap) {
        return shopLive(snap) && (shopLevel(snap) > 0 || widestSlot == 6);
    }

    // A five-slot preview is useful before the first packet, but is not evidence for a fit.
    synchronized int measuredSlots(BattleCaptureState.TelemetrySnapshot snap) {
        return knownSlots(snap) ? slots(snap) : 0;
    }

    synchronized int previewSlots(BattleCaptureState.TelemetrySnapshot snap, int previous) {
        return knownSlots(snap) || previous < 4 || previous > 6 ? slots(snap) : previous;
    }

    private int shopLevel(BattleCaptureState.TelemetrySnapshot snap) {
        int level = 0;
        if (snap.cumulativeLeak != null && snap.cumulativeLeak.seats != null) {
            for (BattleCaptureState.SeatLeakRow seat : snap.cumulativeLeak.seats) {
                if (seat != null && (seat.isSelf || seat.seat == snap.selfSeat)) { level = seat.shopLevel; break; }
            }
        }
        return level;
    }

    synchronized int slots(BattleCaptureState.TelemetrySnapshot snap) {
        if (!live(snap)) return 5;
        int level = shopLevel(snap);
        boolean funny = "mode_multi_funny".equals(snap.modeId) || "mode_single_funny".equals(snap.modeId);
        int count = level <= 0 ? (widestSlot >= 4 ? widestSlot : 5)
                : level == 1 ? 4 : level <= 3 || (funny && level <= 5) ? 5 : 6;
        return Math.max(count, widestSlot);
    }
}
