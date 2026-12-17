package com.prts.stronghold.mobile;

import java.util.Locale;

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
    private static final String[] OVERLAY_PACKAGES = {
        "com.xiaomi.joyose", "com.miui.freeform", "com.miui.touchassistant", "com.miui.screenrecorder",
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
    private long lastShot;
    private long next = -1, second = -1;
    private boolean busy, retried;
    private int pending = -1;
    private int hidden;

    OverlayOcclusion(int sdk) {
        minInterval = sdk == 30 ? ANDROID_11_INTERVAL_MS : 360;
        lastShot = -minInterval;
    }

    static int classifyWindowEvent(String pkg, String className, boolean full, String own, String ime) {
        for (String game : GAMES) if (game.equals(pkg)) return GAME;
        if (!full || pkg == null || pkg.isEmpty() || pkg.equals(own) || pkg.equals(ime)
                || "com.android.systemui".equals(pkg) || "android".equals(pkg)
                || className == null || className.isEmpty()) return UNKNOWN;
        for (String overlay : OVERLAY_PACKAGES) if (overlay.equals(pkg)) return UNKNOWN;
        String name = className.toLowerCase(Locale.ROOT);
        if (name.startsWith("android.widget.") || name.startsWith("android.view.")) return UNKNOWN;
        for (String part : OVERLAY_CLASSES) if (name.contains(part)) return UNKNOWN;
        if ("com.miui.securitycenter".equals(pkg) && !name.endsWith("activity")) return UNKNOWN;
        return OTHER;
    }

    boolean away() { return foreground == OTHER; }

    // 覆盖层关闭时底下的 Activity 不一定重发事件，忽略它们并保留上次确切的前台。
    boolean switchWindow(int next) {
        if (next == UNKNOWN || next == foreground) return false;
        foreground = next;
        return true;
    }

    boolean onLaunchingGame() {
        if (!away()) return false;
        foreground = UNKNOWN;
        return true;
    }

    void forgetWindow() { foreground = UNKNOWN; }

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
