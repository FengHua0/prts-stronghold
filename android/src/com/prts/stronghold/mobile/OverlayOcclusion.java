package com.prts.stronghold.mobile;

/** 主线程上的两帧确认。常态不计时、不采样，退出游戏或撤权时丢弃整次点击。 */
final class OverlayOcclusion {
    static final int CLEAR = 0, LEFT = 1, BOTH = 3;
    static final int UNKNOWN = 0, GAME = 1, OTHER = 2;
    static final long FIRST_MS = 180, SECOND_MS = 550;
    private static final long ANDROID_11_INTERVAL_MS = 1050;
    static final String[] GAMES = {
        "com.hypergryph.arknights", "com.hypergryph.arknights.bilibili",
        "com.YoStarEN.Arknights", "com.YoStarJP.Arknights", "com.YoStarKR.Arknights", "tw.txwy.and.arknights"
    };
    private final long minInterval;
    private long lastShot;
    private long next = -1, second = -1;
    private boolean busy, retried;
    private int pending = -1;
    private int hidden;

    OverlayOcclusion(int sdk) {
        minInterval = sdk == 30 ? ANDROID_11_INTERVAL_MS : 360;
        lastShot = -minInterval;
    }

    static int foreground(String pkg, String own, String ime) {
        if (pkg == null || pkg.isEmpty() || pkg.equals(own) || pkg.equals(ime)
                || "com.android.systemui".equals(pkg) || "android".equals(pkg)) return UNKNOWN;
        for (String game : GAMES) if (game.equals(pkg)) return GAME;
        return OTHER;
    }

    void touch(long now) {
        pending = -1;
        retried = false;
        next = now + FIRST_MS;
        second = now + SECOND_MS;
    }
    // 正在处理时只等完成回调；不靠定时重试寻找空闲时间。
    long remaining(long now) {
        if (busy || next < 0) return -1;
        return Math.max(0, Math.max(next, lastShot + minInterval) - now);
    }
    boolean begin(long now) {
        if (remaining(now) != 0) return false;
        busy = true;
        lastShot = now;
        next = second;
        second = -1;
        return true;
    }
    void finish() { busy = false; }
    // 限频拒绝不算一帧：保留本次点击的上一票和剩余帧，每次点击最多补一次。
    boolean retryAfterLimit(long now) {
        if (retried) return false;
        retried = true;
        second = next;
        next = now + ANDROID_11_INTERVAL_MS;
        return true;
    }
    void reset() { next = second = pending = -1; hidden = CLEAR; }
    boolean leftHidden() { return (hidden & LEFT) != 0; }
    boolean shopHidden() { return hidden == BOTH; }
    boolean observe(int mask) {
        if (pending != mask) {
            pending = mask;
            return false;
        }
        pending = -1;
        if (hidden == mask) return false;
        hidden = mask;
        return true;
    }
}
