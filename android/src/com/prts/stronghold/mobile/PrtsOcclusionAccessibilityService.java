package com.prts.stronghold.mobile;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityManager;
import android.graphics.HardwareRenderer;
import android.graphics.RenderNode;
import android.media.Image;
import android.media.ImageReader;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 只订阅窗口切换；游戏区点击由顶栏、解锁钮或悬浮球报告，不读取节点、不注入手势。 */
public final class PrtsOcclusionAccessibilityService extends AccessibilityService {
    static final int UNSUPPORTED = -1, DISABLED = 0, ACTIVE = 1, DISCONNECTED = 2;
    private static final String TAG = "OverlayOcclusion";
    private static volatile PrtsOcclusionAccessibilityService connected;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    // 仅截图工作线程持有；直接读取缩小后的 RGBA 平面，避免全屏软件副本。
    private ImageReader target;
    private HardwareRenderer renderer;
    private RenderNode node;

    private void releaseTarget() {
        try { if (renderer != null) renderer.destroy(); }
        catch (RuntimeException error) { Log.w(TAG, "Renderer release failed"); }
        try { if (target != null) target.close(); }
        catch (RuntimeException error) { Log.w(TAG, "Image reader release failed"); }
        renderer = null;
        target = null;
        node = null;
    }

    private int probe(Bitmap source, int left, int right, int cutL, int cutR, boolean exit, boolean clock, int scale, int slots) {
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
                if (frame == null) return OverlayOcclusion.UNKNOWN;
                Image.Plane rgba = frame.getPlanes()[0];
                if (rgba.getPixelStride() != 4) return OverlayOcclusion.UNKNOWN;
                return OverlayFrameVisibility.occlusion(rgba.getBuffer(), width, height, rgba.getRowStride(),
                    Math.round(left*ratio), Math.round(right*ratio), Math.round(cutL*ratio), Math.round(cutR*ratio),
                    exit, clock, scale, slots, OverlayVisibilityRules.loadActive(this));
            }
        } finally { node.discardDisplayList(); }
    }
    private final OverlayOcclusion gate = new OverlayOcclusion(Build.VERSION.SDK_INT,
            () -> OverlayService.currentRules(this).occlusion);
    private volatile long epoch;
    private final Runnable probe = this::capture;
    private final Runnable expiry = () -> {
        if (gate.expire(SystemClock.uptimeMillis())) {
            OverlayService.refreshOcclusion();
            schedule();
        }
    };

    static int resolveStatus(int sdk, boolean running, boolean granted) {
        if (sdk < 30) return UNSUPPORTED;
        if (running) return ACTIVE;
        return granted ? DISCONNECTED : DISABLED;
    }

    static String listedComponent(String services, String full, String abbreviated) {
        if (services == null) return null;
        for (String id : services.split(":")) {
            if (full.equals(id) || abbreviated.equals(id)) return id;
        }
        return null;
    }

    static int status(Context context) {
        int sdk = Build.VERSION.SDK_INT;
        if (sdk < 30 || connected != null) return resolveStatus(sdk, connected != null, false);
        ComponentName self = new ComponentName(context, PrtsOcclusionAccessibilityService.class);
        int enabled = -1;
        try {
            String services = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            String listed = listedComponent(services, self.flattenToString(), self.flattenToShortString());
            // 最后一个服务被回收后，总开关可能随绑定状态变为 0，授权列表仍是恢复依据。
            if (listed != null && self.equals(ComponentName.unflattenFromString(listed))) return resolveStatus(sdk, connected != null, true);
            enabled = Settings.Secure.getInt(context.getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, -1);
        } catch (RuntimeException unavailable) { Log.w(TAG, "Cannot read accessibility settings"); }
        if (enabled != 0) {
            try {
                AccessibilityManager manager = context.getSystemService(AccessibilityManager.class);
                if (manager != null) {
                    for (AccessibilityServiceInfo info : manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
                        if (info != null && info.getId() != null && self.equals(ComponentName.unflattenFromString(info.getId()))) {
                            return resolveStatus(sdk, connected != null, true);
                        }
                    }
                }
            } catch (RuntimeException unavailable) { Log.w(TAG, "Cannot query accessibility manager"); }
        }
        return resolveStatus(sdk, connected != null, false);
    }

    static boolean isActive() { return connected != null; }
    static boolean away() {
        PrtsOcclusionAccessibilityService s = connected;
        return s != null && s.gate.away();
    }
    static boolean hideLeft() {
        PrtsOcclusionAccessibilityService s = connected;
        return s != null && s.gate.leftHidden();
    }
    static boolean hideShop() {
        PrtsOcclusionAccessibilityService s = connected;
        return s != null && s.gate.shopState() != OverlayOcclusion.ShopState.OPEN;
    }

    static void onLaunchingGame() {
        PrtsOcclusionAccessibilityService s = connected;
        if (s != null && s.gate.onLaunchingGame()) reset();
    }

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        if (Build.VERSION.SDK_INT < 30) return;
        boolean restore = away();
        gate.forgetWindow();
        connected = this;
        notifyConnection(restore);
    }

    private String inputPackage() {
        try {
            String id = Settings.Secure.getString(getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
            ComponentName input = id == null ? null : ComponentName.unflattenFromString(id);
            return input == null ? "" : input.getPackageName();
        } catch (RuntimeException unavailable) { return ""; }
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        if (connected != this || event == null) return;
        if (event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        String pkg = event.getPackageName() == null ? "" : event.getPackageName().toString();
        String name = event.getClassName() == null ? "" : event.getClassName().toString();
        boolean full = event.isFullScreen();
        int next = gate.classifyWindowEvent(pkg, name, full, getPackageName(), inputPackage());
        if (OverlayService.isHudRunning() || MainActivity.isVisible()) SceneDiagnostics.window(pkg, name, full, next);
        boolean wasAway = gate.away();
        boolean wasCapture = gate.canCapture();
        if (!applyWindowChange(gate, next, PrtsOcclusionAccessibilityService::reset)) return;
        if (wasAway != gate.away()) OverlayService.onOcclusionServiceChanged(true);
        else if (wasCapture != gate.canCapture()) OverlayService.refreshOcclusion();
    }

    static boolean applyWindowChange(OverlayOcclusion gate, int next, Runnable revoke) {
        if (!gate.switchWindow(next)) return false;
        if (!gate.canCapture()) revoke.run();
        return true;
    }

    static void reset() {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null) return;
        s.epoch++;
        s.main.removeCallbacks(s.probe);
        s.main.removeCallbacks(s.expiry);
        s.gate.reset();
        s.worker.execute(s::releaseTarget);
    }

    static void onProtocol(BattleCaptureState.OverlayFrame frame, boolean shelfReady) {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null) return;
        boolean suspect = frame != null && frame.vpnRunning
                && frame.presence == BattleCaptureState.OverlayPresence.SUSPECT;
        if (frame == null || (!frame.inMatch() && !suspect)) {
            if (s.gate.hasMatch()) reset();
            return;
        }
        if (!s.gate.canCapture()) return;
        if (s.gate.changedMatch(frame)) reset();
        long now = SystemClock.uptimeMillis();
        boolean changed = s.gate.protocol(frame, now);
        if (shelfReady && s.gate.shelf(frame.currentRound, now)) changed = true;
        if (changed) s.schedule();
    }

    static void onGameTouch() {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null || s.gate.suspect() || !s.ready()) return;
        s.gate.touch(SystemClock.uptimeMillis());
        s.schedule();
    }

    static void onHudReady(boolean review) {
        PrtsOcclusionAccessibilityService s = connected;
        if (s == null || !s.ready()) return;
        if (review && !s.gate.suspect()) s.gate.review(SystemClock.uptimeMillis());
        s.schedule();
    }

    private void schedule() {
        main.removeCallbacks(probe);
        main.removeCallbacks(expiry);
        if (gate.deadline() >= 0) main.postAtTime(expiry, gate.deadline());
        long delay = gate.remaining(SystemClock.uptimeMillis());
        if (delay >= 0 && ready()) main.postDelayed(probe, delay);
    }

    private boolean ready() {
        return connected == this && gate.canCapture() && OverlayService.canProbeOcclusion(gate.suspect());
    }

    private void capture() {
        if (!ready()) return;
        long now = SystemClock.uptimeMillis();
        if (!gate.begin(now)) return;
        // 取点、屏幕或局次变更走 epoch；自动拟合的代次还会因普通买卡和换阶段改变。
        long ticket = epoch;
        int w = OverlayService.getFullScreenWidth(), h = OverlayService.getFullScreenHeight();
        int left = OverlayService.currentGameLeftInset(w, h), right = OverlayService.currentGameRightInset(w, h);
        int cutL = OverlayService.captureCutout(w, false), cutR = OverlayService.captureCutout(w, true);
        boolean exit = OverlayService.isRibbonDockedLeft(), clock = OverlayService.isRibbonDockedRight();
        int scale = OverlayService.currentExpectedUiScalePct();
        int slots = OverlayService.currentShopSlots();
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                @Override public void onFailure(int code) {
                    complete(ticket, OverlayOcclusion.UNKNOWN, code == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT);
                }
                @Override public void onSuccess(ScreenshotResult result) {
                    HardwareBuffer buffer = result.getHardwareBuffer();
                    if (ticket != epoch || !ready()) {
                        buffer.close();
                        complete(ticket, OverlayOcclusion.UNKNOWN, false);
                        return;
                    }
                    worker.execute(() -> {
                        int vote = OverlayOcclusion.UNKNOWN;
                        Bitmap hardware = null;
                        try (HardwareBuffer owned = buffer) {
                            if (epoch != ticket || owned.getWidth() != w || owned.getHeight() != h) return;
                            hardware = Bitmap.wrapHardwareBuffer(owned, result.getColorSpace());
                            if (hardware == null) return;
                            vote = probe(hardware, left, right, cutL, cutR, exit, clock, scale, slots);
                        } catch (RuntimeException | OutOfMemoryError error) {
                            Log.w(TAG, "Screenshot conversion unavailable");
                            releaseTarget();
                        } finally {
                            if (hardware != null) hardware.recycle();
                            final int outcome = vote;
                            main.post(() -> complete(ticket, slots == OverlayService.currentShopSlots()
                                    ? outcome : OverlayOcclusion.UNKNOWN, false));
                        }
                    });
                }
            });
        } catch (RuntimeException unavailable) { complete(ticket, OverlayOcclusion.UNKNOWN, false); }
    }

    private void complete(long ticket, int vote, boolean limited) {
        if (ticket != epoch || !ready()) {
            gate.finish();
        } else if (gate.complete(SystemClock.uptimeMillis(), vote, limited)) {
            OverlayService.refreshOcclusion();
        }
        if (connected == this) schedule();
    }

    @Override public void onInterrupt() {
        if (connected != this) return;
        reset();
        OverlayService.refreshOcclusion();
    }

    private void notifyConnection(boolean windowChanged) {
        OverlayService.onOcclusionServiceChanged(windowChanged);
        MainActivity.onOcclusionConnectionChanged();
    }

    private void disconnect() {
        if (connected != this) return;
        boolean restore = gate.away();
        reset();
        connected = null;
        gate.forgetWindow();
        notifyConnection(restore);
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
