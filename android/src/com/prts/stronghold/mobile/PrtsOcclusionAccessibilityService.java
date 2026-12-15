package com.prts.stronghold.mobile;

import android.accessibilityservice.AccessibilityService;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 只订阅窗口切换；游戏区点击由已存在的顶栏报告，不读取节点、不注入手势。 */
public final class PrtsOcclusionAccessibilityService extends AccessibilityService {
    private static volatile PrtsOcclusionAccessibilityService connected;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final OverlayOcclusion gate = new OverlayOcclusion();
    private int foreground = OverlayOcclusion.UNKNOWN;
    private volatile long epoch;
    private long generation;
    private final Runnable probe = this::capture;

    static boolean enabled() { return Build.VERSION.SDK_INT >= 30 && connected != null; }
    static boolean away() { return enabled() && connected.foreground == OverlayOcclusion.OTHER; }
    static boolean hideLeft() { return enabled() && connected.gate.leftHidden(); }
    static boolean hideShop() { return enabled() && connected.gate.shopHidden(); }

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        if (Build.VERSION.SDK_INT < 30) return;
        connected = this;
        OverlayService.onOcclusionServiceChanged(false);
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        if (connected != this || event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                || event.getPackageName() == null) return;
        String pkg = event.getPackageName().toString();
        String ime = "";
        try {
            String id = Settings.Secure.getString(getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
            ComponentName input = id == null ? null : ComponentName.unflattenFromString(id);
            if (input != null) ime = input.getPackageName();
        } catch (RuntimeException ignored) {}
        int next = OverlayOcclusion.foreground(pkg, getPackageName(), ime);
        if (next == OverlayOcclusion.UNKNOWN || next == foreground) return;
        boolean changeVisibility = foreground == OverlayOcclusion.OTHER || next == OverlayOcclusion.OTHER;
        foreground = next;
        reset();
        if (changeVisibility) OverlayService.onOcclusionServiceChanged(true);
    }

    static void reset() {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null) return;
        s.epoch++;
        s.main.removeCallbacks(s.probe);
        s.gate.reset();
    }

    static void onGameTouch() {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null || !s.ready()) return;
        s.epoch++;
        s.gate.touch(SystemClock.uptimeMillis());
        s.generation = OverlayService.currentFitGeneration();
        s.schedule();
    }

    private void schedule() {
        main.removeCallbacks(probe);
        long delay = gate.remaining(SystemClock.uptimeMillis());
        if (delay >= 0 && ready()) main.postDelayed(probe, delay);
    }

    private boolean ready() {
        return Build.VERSION.SDK_INT >= 30 && connected == this && foreground != OverlayOcclusion.OTHER
                && OverlayService.canProbeOcclusion();
    }

    private void capture() {
        if (!ready() || generation != OverlayService.currentFitGeneration()) return;
        long now = SystemClock.uptimeMillis();
        if (!gate.begin(now)) return;
        long ticket = epoch, fit = generation;
        int w = OverlayService.getFullScreenWidth(), h = OverlayService.getFullScreenHeight();
        int left = OverlayService.currentGameLeftInset(w, h), right = OverlayService.currentGameRightInset(w, h);
        int cutL = OverlayService.captureCutout(w, false), cutR = OverlayService.captureCutout(w, true);
        boolean exit = OverlayService.isRibbonDockedLeft(), clock = OverlayService.isRibbonDockedRight();
        int scale = OverlayService.currentExpectedUiScalePct();
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                @Override public void onFailure(int code) { complete(ticket, fit, -1); }
                @Override public void onSuccess(ScreenshotResult result) {
                    HardwareBuffer buffer = result.getHardwareBuffer();
                    if (ticket != epoch || fit != OverlayService.currentFitGeneration() || !ready()) {
                        buffer.close();
                        complete(ticket, fit, -1);
                        return;
                    }
                    try {
                        worker.execute(() -> {
                            int mask = -1;
                            Bitmap hardware = null, bitmap = null;
                            try (HardwareBuffer owned = buffer) {
                                if (epoch != ticket || owned.getWidth() != w || owned.getHeight() != h) return;
                                hardware = Bitmap.wrapHardwareBuffer(owned, result.getColorSpace());
                                if (hardware == null) return;
                                bitmap = hardware.copy(Bitmap.Config.ARGB_8888, false);
                                if (bitmap == null) return;
                                ByteBuffer pixels = ByteBuffer.allocate(bitmap.getByteCount());
                                bitmap.copyPixelsToBuffer(pixels);
                                pixels.flip();
                                mask = OverlayFrameVisibility.occlusion(pixels, w, h, bitmap.getRowBytes(),
                                        left, right, cutL, cutR, exit, clock, scale, OverlayVisibilityRules.loadActive(PrtsOcclusionAccessibilityService.this));
                            } catch (RuntimeException | OutOfMemoryError ignored) {
                                // 受保护画面或低内存均退回协议显示。
                            } finally {
                                if (bitmap != null) bitmap.recycle();
                                if (hardware != null) hardware.recycle();
                                final int outcome = mask;
                                main.post(() -> complete(ticket, fit, outcome));
                            }
                        });
                    } catch (RuntimeException rejected) {
                        buffer.close();
                        complete(ticket, fit, -1);
                    }
                }
            });
        } catch (RuntimeException unavailable) { complete(ticket, fit, -1); }
    }

    private void complete(long ticket, long fit, int mask) {
        gate.finish();
        if (ticket == epoch && fit == OverlayService.currentFitGeneration() && ready()) {
            if (mask < 0) gate.reset();
            if (mask < 0 || gate.observe(mask)) OverlayService.refreshOcclusion();
        }
        schedule();
    }

    @Override public void onInterrupt() {
        if (connected != this) return;
        reset();
        if (foreground != OverlayOcclusion.OTHER) foreground = OverlayOcclusion.UNKNOWN;
        OverlayService.refreshOcclusion();
    }

    private void disconnect() {
        if (connected != this) return;
        reset();
        connected = null;
        OverlayService.onOcclusionServiceChanged(foreground == OverlayOcclusion.OTHER);
    }

    @Override public boolean onUnbind(Intent intent) {
        disconnect();
        return super.onUnbind(intent);
    }

    @Override public void onDestroy() {
        disconnect();
        worker.shutdown();
        super.onDestroy();
    }
}
