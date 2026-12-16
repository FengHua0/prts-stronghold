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
import android.graphics.HardwareRenderer;
import android.graphics.RenderNode;
import android.media.Image;
import android.media.ImageReader;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 只订阅窗口切换；游戏区点击由已存在的顶栏报告，不读取节点、不注入手势。 */
public final class PrtsOcclusionAccessibilityService extends AccessibilityService {
    private static volatile PrtsOcclusionAccessibilityService connected;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    // 仅截图工作线程持有；直接读取缩小后的 RGBA 平面，避免全屏软件副本。
    private ImageReader target;
    private HardwareRenderer renderer;
    private RenderNode node;

    private void releaseTarget() {
        if (renderer != null) renderer.destroy();
        if (target != null) target.close();
        renderer = null;
        target = null;
        node = null;
    }

    private int probe(Bitmap source, int left, int right, int cutL, int cutR, boolean exit, boolean clock, int scale) {
        int w = source.getWidth(), h = source.getHeight();
        float ratio = Math.min(1f, 960f / Math.max(w, h));
        int width = Math.round(w * ratio), height = Math.round(h * ratio);
        if (renderer == null || target == null || target.getWidth() != width || target.getHeight() != height) {
            releaseTarget();
            target = ImageReader.newInstance(width, height, android.graphics.PixelFormat.RGBA_8888, 2,
                HardwareBuffer.USAGE_GPU_COLOR_OUTPUT | HardwareBuffer.USAGE_CPU_READ_OFTEN);
            node = new RenderNode("overlay-probe");
            node.setPosition(0, 0, width, height);
            renderer = new HardwareRenderer();
            renderer.setSurface(target.getSurface());
            renderer.setContentRoot(node);
        }
        android.graphics.Canvas canvas = node.beginRecording();
        try {
            canvas.drawBitmap(source, null, new android.graphics.Rect(0, 0, width, height),
                new android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG));
        } finally { node.endRecording(); }
        try {
            renderer.createRenderRequest().setWaitForPresent(true).syncAndDraw();
            try (Image frame = target.acquireLatestImage()) {
                if (frame == null) return -1;
                Image.Plane rgba = frame.getPlanes()[0];
                if (rgba.getPixelStride() != 4) return -1;
                return OverlayFrameVisibility.occlusion(rgba.getBuffer(), width, height, rgba.getRowStride(),
                    Math.round(left*ratio), Math.round(right*ratio), Math.round(cutL*ratio), Math.round(cutR*ratio),
                    exit, clock, scale, OverlayVisibilityRules.loadActive(this));
            }
        } finally { node.discardDisplayList(); }
    }
    private final OverlayOcclusion gate = new OverlayOcclusion(Build.VERSION.SDK_INT);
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

    static void reset() { reset(true); }

    static void reset(boolean releaseBuffers) {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null) return;
        s.epoch++;
        s.main.removeCallbacks(s.probe);
        s.gate.reset();
        // 与在途缩图串行，离局/切出后不再持有目标；下次点击时由 probe 懒建。
        if (releaseBuffers) s.worker.execute(s::releaseTarget);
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
                @Override public void onFailure(int code) {
                    if (code == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT && ticket == epoch
                            && fit == OverlayService.currentFitGeneration() && ready()
                            && gate.retryAfterLimit(SystemClock.uptimeMillis())) {
                        gate.finish();
                        schedule();
                    } else complete(ticket, fit, -1);
                }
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
                            Bitmap hardware = null;
                            try (HardwareBuffer owned = buffer) {
                                if (epoch != ticket || owned.getWidth() != w || owned.getHeight() != h) return;
                                hardware = Bitmap.wrapHardwareBuffer(owned, result.getColorSpace());
                                if (hardware == null) return;
                                mask = probe(hardware, left, right, cutL, cutR, exit, clock, scale);
                            } catch (RuntimeException | OutOfMemoryError ignored) {
                                // 受保护画面或低内存均退回协议显示。
                                releaseTarget();
                            } finally {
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
        worker.execute(this::releaseTarget);
        worker.shutdown();
        super.onDestroy();
    }
}
