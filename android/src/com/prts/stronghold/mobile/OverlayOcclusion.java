package com.prts.stronghold.mobile;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Supplier;

/** 主线程上的有界事件窗口。外点、阶段复核和开店共用同一个截图名额。 */
final class OverlayOcclusion {
    static final int UNKNOWN = -1, CLEAR = 0, LEFT = 1, SHOP = 2, BOTH = LEFT | SHOP;
    // 高位只描述本次证据，不能进入 hidden / pending 或参与清位投票。
    private static final int HARD = 4;
    static final int HARD_LEFT = HARD | LEFT, HARD_BOTH = HARD | BOTH;
    static final int WEAK_SHOP = 8 | SHOP;
    static final int GAME = 1, OTHER = 2, COVERED = 3;
    private static final long ANDROID_11_INTERVAL_MS = 1050;
    private static final long[] OPEN_MS = {120, 620, 1370, 2370, 3570, 4870, 6270, 8100, 9270, 10270};
    static final long OPEN_LIMIT_MS = 10800;
    enum ShopState { WAIT_OPEN, OPEN, CLOSED }
    private enum Shot { PAIR, DECIDE, TAIL, RESTORE }
    // 只有原生名单能授予截图资格。热配仅补充按包限定的 ROM 覆盖层。
    static final List<String> GAMES = Collections.unmodifiableList(Arrays.asList(
        "com.hypergryph.arknights", "com.hypergryph.arknights.bilibili",
        "com.YoStarEN.Arknights", "com.YoStarJP.Arknights", "com.YoStarKR.Arknights", "tw.txwy.and.arknights"
    ));
    private static final String[] OVERLAY_PACKAGES = {
        "com.xiaomi.joyose", "com.miui.touchassistant", "com.miui.screenrecorder",
        "com.lbe.security.miui", "com.miui.notification", "com.xiaomi.barrage", "com.miui.misightservice",
        "com.miui.powerkeeper", "com.miui.daemon", "com.miui.contentcatcher", "com.android.permissioncontroller",
        "com.google.android.permissioncontroller", "com.android.packageinstaller", "com.miui.packageinstaller",
        "cn.nubia.gamelauncher", "com.oplus.games", "com.coloros.gamespace", "com.heytap.game",
        "com.vivo.game", "com.vivo.gamecube", "com.samsung.android.game.gametools",
        "com.huawei.gameassistant", "com.hihonor.gameassistant", "com.blackshark.gamehelper",
        "com.asus.gamewidget", "com.rog.gamegenie"
    };
    private static final String[] OVERLAY_CLASSES = {
        "toast", "popup", "overlay", "float", "gamebooster", "gameturbo", "gamespace",
        "sidebar", "screenrecord", "inputmethod", "statusbar", "navigationbar", "dialog"
    };
    private int foreground = UNKNOWN;
    private final long minInterval;
    private final Supplier<OverlayVisibilityRules.OcclusionRules> rules;
    private long lastShot, retryAt;
    private long next = -1, second = -1, tail = -1, tail2 = -1;
    private Shot nextKind, inFlight;
    private boolean busy, retried;
    private int pending = UNKNOWN, hidden;
    private boolean previousPartial;
    private int matchId = -1, round, shopRound, boardVersion;
    private String phase, shopPhase;
    private boolean suspect;
    private long openStart = -1, openAt = -1;
    private int openIndex;
    private boolean seenShelf;

    OverlayOcclusion(int sdk) {
        this(sdk, () -> OverlayVisibilityRules.defaults().occlusion);
    }

    OverlayOcclusion(int sdk, Supplier<OverlayVisibilityRules.OcclusionRules> rules) {
        this.rules = rules;
        minInterval = sdk == 30 ? ANDROID_11_INTERVAL_MS : 360;
        lastShot = -minInterval;
    }

    int classifyWindowEvent(String pkg, String className, boolean full, String own, String ime) {
        if (GAMES.contains(pkg)) return GAME;
        if (pkg == null || pkg.isEmpty()) return UNKNOWN;
        // 热配即使与原生临时窗特征重叠，也只能保留 HUD，不能沿用游戏的截图资格。
        OverlayVisibilityRules.OcclusionRules rom = rules.get();
        if (rom.extraOverlayPackages.contains(pkg)) return COVERED;
        if (className == null || className.isEmpty()) return UNKNOWN;
        String name = className.toLowerCase(Locale.ROOT);
        Set<String> parts = rom.extraOverlayClassesByPackage.get(pkg);
        if (parts != null) for (String part : parts) if (name.contains(part)) return COVERED;
        if (pkg.equals(own) || pkg.equals(ime) || "com.android.systemui".equals(pkg) || "android".equals(pkg)) return UNKNOWN;
        for (String overlay : OVERLAY_PACKAGES) if (overlay.equals(pkg)) return UNKNOWN;
        if (name.startsWith("android.widget.") || name.startsWith("android.view.")) return UNKNOWN;
        for (String part : OVERLAY_CLASSES) if (name.contains(part)) return UNKNOWN;
        if ("com.miui.securitycenter".equals(pkg) && !name.endsWith("activity")) return UNKNOWN;
        return full ? OTHER : COVERED;
    }

    boolean away() { return foreground == OTHER; }
    boolean canCapture() { return foreground == GAME; }

    // 覆盖层关闭时底下的 Activity 不一定重发事件，忽略它们并保留上次确切的前台。
    boolean switchWindow(int next) {
        if (next == UNKNOWN || next == foreground || (away() && next == COVERED)) return false;
        foreground = next;
        return true;
    }

    boolean onLaunchingGame() {
        if (!away()) return false;
        foreground = UNKNOWN;
        return true;
    }

    void forgetWindow() { foreground = UNKNOWN; }

    boolean hasMatch() { return matchId != -1; }
    boolean changedMatch(BattleCaptureState.OverlayFrame frame) {
        return hasMatch() && (matchId != frame.matchId || frame.currentRound < round);
    }
    boolean suspect() { return suspect; }

    // 同局阶段只结束旧的开店窗，已确认遮挡继续有效，直到有两帧相反证据。
    boolean protocol(BattleCaptureState.OverlayFrame frame, long now) {
        boolean lost = frame.presence == BattleCaptureState.OverlayPresence.SUSPECT;
        boolean moved = boardVersion != frame.selfBoardVersion;
        boardVersion = frame.selfBoardVersion;
        boolean sameRound = round == frame.currentRound;
        boolean phaseChanged = !frame.phase.equals(phase);
        if (hasMatch() && lost == suspect && sameRound && !phaseChanged
                && !(moved && leftHidden() && !lost)) return false;
        boolean recheck = hasMatch() && (lost || suspect || !isPrep(frame.phase) || leftHidden()
                || (sameRound && phaseChanged && isPrep(phase)));
        matchId = frame.matchId;
        round = frame.currentRound;
        phase = frame.phase;
        suspect = lost;
        if (lost || !isPrep(phase) || round != shopRound || !phase.equals(shopPhase)) closeWait();
        if (recheck) review(now);
        return true;
    }

    private static boolean isPrep(String phase) {
        return "prep".equals(phase) || "special_prep".equals(phase);
    }

    boolean shelf(int currentRound, long now) {
        if (shopRound == currentRound && phase.equals(shopPhase)) return false;
        if (!busy && remaining(now) < 0) pending = UNKNOWN;
        shopRound = currentRound;
        shopPhase = phase;
        openStart = now;
        openIndex = 0;
        openAt = now + OPEN_MS[0];
        seenShelf = false;
        return true;
    }

    ShopState shopState() {
        if (openStart >= 0) return ShopState.WAIT_OPEN;
        return shopHidden() ? ShopState.CLOSED : ShopState.OPEN;
    }
    long deadline() { return openStart >= 0 ? openStart + OPEN_LIMIT_MS : -1; }
    boolean expire(long now) {
        if (openStart < 0 || now < deadline()) return false;
        closeWait();
        if (!leftHidden()) {
            hidden &= ~SHOP;
            if (pending != UNKNOWN && (pending & LEFT) == 0) pending = UNKNOWN;
        }
        return true;
    }

    private void closeWait() {
        openStart = openAt = -1;
    }

    void review(long now) {
        if (!busy && remaining(now) < 0) pending = UNKNOWN;
        retried = false;
        OverlayVisibilityRules.OcclusionRules timing = rules.get();
        next = earlier(next, now + timing.firstMs);
        nextKind = Shot.PAIR;
        second = earlier(second, now + timing.secondMs);
        tail = tail2 = -1;
    }

    void touch(long now) {
        review(now);
        tail = now + 1400;
        tail2 = now + 2800;
    }

    private static long earlier(long a, long b) {
        return a < 0 ? b : b < 0 ? a : Math.min(a, b);
    }

    // 正在处理时只等完成回调；不靠定时重试寻找空闲时间。
    long remaining(long now) {
        if (busy) return -1;
        long due = next >= 0 || hidden == CLEAR ? next : tail;
        long earliest = Math.max(now, Math.max(retryAt, lastShot + minInterval));
        if (openAt >= 0 && Math.max(earliest, openAt) < deadline()) due = earlier(due, openAt);
        return due < 0 ? -1 : Math.max(earliest, due) - now;
    }

    boolean begin(long now) {
        if (remaining(now) != 0) return false;
        busy = true;
        lastShot = now;
        inFlight = null;
        if (next >= 0 && now >= next) {
            inFlight = nextKind;
            next = second;
            second = -1;
        } else if (next < 0 && tail >= 0 && now >= tail && hidden != CLEAR) {
            inFlight = Shot.TAIL;
            tail = tail2;
            tail2 = -1;
        }
        if (openAt >= 0 && now >= openAt) {
            openAt = ++openIndex < OPEN_MS.length ? openStart + OPEN_MS[openIndex] : -1;
        }
        return true;
    }

    void finish() { busy = false; }

    boolean complete(long now, int vote, boolean limited) {
        finish();
        if (limited) {
            retryAt = now + ANDROID_11_INTERVAL_MS;
            if (inFlight == null && openStart >= 0) openAt = earlier(openAt, retryAt);
            if (!retried && inFlight == Shot.PAIR && second < 0) {
                retried = true;
                second = next;
                next = retryAt;
                nextKind = inFlight;
                return false;
            }
        }
        int previous = pending;
        boolean changed = observe(vote);
        int mask = vote == UNKNOWN ? UNKNOWN : pending;
        if (next < 0) {
            if (!limited && inFlight == Shot.PAIR && previous != mask
                    && ((previous != UNKNOWN && mask != UNKNOWN) || (pending != UNKNOWN && pending != hidden))) {
                nextKind = Shot.DECIDE;
                next = lastShot + minInterval;
            } else if (!limited && inFlight == Shot.DECIDE && mask != UNKNOWN && (hidden & ~mask) != 0) {
                // 单帧硬遮挡已立即生效，裁决帧可能只是第一张恢复证据。
                nextKind = Shot.RESTORE;
                next = lastShot + minInterval;
            } else if (inFlight == Shot.TAIL && (mask == UNKNOWN || (hidden & ~mask) != 0)) {
                tail = tail2 = -1;
                if (mask != UNKNOWN) {
                    nextKind = Shot.RESTORE;
                    next = lastShot + minInterval;
                }
            }
            if (next < 0 && hidden == CLEAR) tail = tail2 = -1;
        }
        return changed;
    }

    void reset() {
        next = second = tail = tail2 = -1;
        closeWait();
        pending = UNKNOWN;
        hidden = CLEAR;
        matchId = -1;
        round = shopRound = boardVersion = 0;
        phase = shopPhase = null;
        suspect = false;
    }
    boolean leftHidden() { return (hidden & LEFT) != 0; }
    boolean shopHidden() { return (hidden & SHOP) != 0; }
    boolean observe(int vote) {
        if (vote == UNKNOWN) return false;
        int mask = vote & BOTH;
        int before = hidden;
        ShopState prior = shopState();
        boolean partial = (vote & WEAK_SHOP) == WEAK_SHOP;
        // Buying a card can briefly erase the whole price row. Keep the current
        // shelf on the first partial sample. The existing deciding shot bounds
        // confirmation, and a detail panel can still hide the left side at once.
        if (partial && (!previousPartial || pending == UNKNOWN)) mask = (mask & LEFT) | (hidden & SHOP);
        previousPartial = partial;
        if ((vote & HARD) != 0 && rules.get().fastHideEnabled) hidden |= partial ? mask & LEFT : mask;
        // 相邻有效帧中相同的位各自生效；另一位变化不抵消本位。
        if (pending != UNKNOWN) {
            int agreed = BOTH & ~(pending ^ mask);
            hidden = (hidden & ~agreed) | (mask & agreed);
        }
        pending = mask;
        if (openStart >= 0 && lastShot >= openStart) {
            boolean visible = (vote & SHOP) == 0;
            if (visible && seenShelf) closeWait();
            else if (visible) openAt = earlier(openAt, lastShot + minInterval);
            seenShelf = visible;
        }
        return before != hidden || prior != shopState();
    }
}
