package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 单次 MediaProjection 授权复用引擎：
 * - 后台 HandlerThread + 原生 copyPixelsFromBuffer（毫秒级读帧，不卡 UI 线程）
 * - 开局盟约识别（区域裁剪 + 形近字容错 + 左侧单字放大补扫）→ 识别完毕后保持热待机
 * - 同局内免二次授权直接切换「回合自动同步」或「商店刷牌速查」
 * 截图只在内存中即时处理并回收，不落盘、不上传。
 */
public class CovenantScanService extends Service {
    private static volatile CovenantScanService active;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private HandlerThread workerThread;
    private Handler workerHandler;

    private volatile MediaProjection projection;
    private volatile boolean alignmentOnly;
    private static volatile String alignmentRequest = "";
    private static volatile boolean alignmentCancelled;

    static boolean pendingAlignment(String id) {
        return id != null && !id.isEmpty() && id.equals(alignmentRequest);
    }

    static void cancelAlignment(String id) {
        if (!pendingAlignment(id)) return;
        alignmentRequest = "";
        alignmentCancelled = true;
        OverlayService.onCalibrationAlignmentResult(id, false);
    }

    static String alignmentStatus() {
        CovenantScanService s = active;
        if (s != null && s.projection != null && !s.finished) return s.alignmentOnly ? "active" : "shared";
        if (!alignmentRequest.isEmpty() || RoundScanState.is("permission") || CovenantScanState.permissionPending()) return "pending";
        if (OverlayService.projectionAuthLost()) return "revoked";
        return alignmentCancelled ? "cancelled" : "idle";
    }

    // Permission transitions run on the main thread. A late result must not
    // grant a new request or take over an existing round/covenant projection.
    static String beginAlignment() {
        if (hasActiveProjection() || !alignmentRequest.isEmpty() || CapturePermissionActivity.isActive()
                || RoundScanState.is("permission") || CovenantScanState.permissionPending()) return "";
        alignmentCancelled = false;
        alignmentRequest = java.util.UUID.randomUUID().toString();
        return alignmentRequest;
    }

    // Only an explicit tap starts the system consent prompt, never OCR.
    static void requestAlignment(android.content.Context context) {
        String id = beginAlignment();
        if (id.isEmpty()) return;
        requestAlignment(context, id);
    }

    static void requestAlignment(android.content.Context context, String id) {
        if (!pendingAlignment(id)) return;
        try {
            context.startActivity(new Intent(context, CapturePermissionActivity.class)
                    .putExtra("scanId", id).putExtra("mode", "alignment")
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                if (!CapturePermissionActivity.isActive()) cancelAlignment(id);
            }, 5000L);
        } catch (RuntimeException error) { cancelAlignment(id); }
    }

    static void stopAlignment() {
        cancelAlignment(alignmentRequest);
        CovenantScanService s = active;
        if (s != null && s.alignmentOnly && "standby".equals(s.activeMode)) {
            stopActive();
        }
    }
    private volatile VirtualDisplay display;
    private volatile ImageReader reader;
    private volatile boolean captureVisible = true;
    private volatile boolean stopByUser;
    private volatile boolean stopAuthLost;
    private final java.util.concurrent.atomic.AtomicBoolean notifiedProjectionStop = new java.util.concurrent.atomic.AtomicBoolean(false);
    private TextRecognizer recognizer;

    private volatile boolean busy;
    private volatile boolean pendingRescue;
    private volatile boolean finished;
    private volatile long lastFrame;
    private volatile long lastReceived, lastProbeCost;
    private int loadLevel;
    private volatile int rebindCount;
    private final OverlayVisibilityController.FrameHealth health = new OverlayVisibilityController.FrameHealth();
    private final Runnable watchFrames = new Runnable() {
        @Override public void run() {
            if (finished || active != CovenantScanService.this || display == null) return;
            boolean monitoring = captureVisible && (OverlayService.shouldMonitorVisualVisibility()
                    || !"standby".equals(activeMode));
            long delay = OverlayVisibilityRules.loadActive(CovenantScanService.this).recoveryDelayMs;
            if (health.needsRebind(SystemClock.elapsedRealtime(), lastReceived, delay, monitoring)) {
                // Swap consumers without detaching a working output first. A failed bind
                // leaves the old reader available and never reuses the consent token.
                ImageReader replacement = null;
                try {
                    replacement = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
                    replacement.setOnImageAvailableListener(CovenantScanService.this::onFrameAvailable, workerHandler);
                    display.setSurface(replacement.getSurface());
                    ImageReader old = reader;
                    reader = replacement;
                    replacement = null;
                    rebindCount++;
                    OverlayService.onVisualCaptureLost();
                    retireReader(old);
                } catch (RuntimeException failure) {
                    android.util.Log.w("PRTS-Capture", "Surface rebind failed; waiting for next bounded retry");
                } finally {
                    retireReader(replacement);
                }
            }
            mainHandler.postDelayed(this, 1000);
        }
    };

    static String captureHealth() {
        CovenantScanService s = active;
        if (s == null || s.finished) return "inactive";
        long received = s.lastReceived;
        return "visible=" + s.captureVisible + ", frameAgeMs=" + (received == 0 ? -1 : SystemClock.elapsedRealtime()-received)
                + ", probeMs=" + s.lastProbeCost + ", rebinds=" + s.rebindCount;
    }
    private int sourceWidth, sourceHeight;
    private int captureWidth, captureHeight;
    private final AtomicInteger inFlightOcrTasks = new AtomicInteger(0);

    private volatile String activeMode = "standby"; // covenant | round | standby
    private volatile String scanId = "";

    private final RoundDetector roundDetector = new RoundDetector();
    private long roundGeneration = -1;
    private final AndroidOverlayGeometry.BoardHudProbeState boardHudProbe = new AndroidOverlayGeometry.BoardHudProbeState();
    private final AndroidOverlayGeometry.HorizontalInsetStabilizer insetStabilizer = new AndroidOverlayGeometry.HorizontalInsetStabilizer();
    private long lastFitGeneration = -1;
    private long lastDetailProbeGeneration = -1L;
    private int previousMask = -1;
    private long fastUntil;
    private long lastDetailProbeMs = 0L;

    private final Runnable covenantTimeout = () -> {
        if (!finished && "covenant".equals(activeMode)) {
            finishCovenantMode("识别已结束；未读全时可补录或重试", false);
        }
    };
    private final Runnable roundCalibrateTimeout = () -> {
        if (!finished && "round".equals(activeMode) && RoundScanState.is("capturing")) {
            RoundScanState.stop("等待游戏画面超时，请重新开启回合同步");
            enterStandbyMode();
            mainHandler.post(OverlayService::showAfterScan);
        }
    };

    static boolean hasActiveProjection() {
        CovenantScanService s = active;
        return s != null && s.projection != null && !s.finished;
    }

    static boolean isRoundMode() {
        CovenantScanService s = active;
        return s != null && !s.finished && "round".equals(s.activeMode);
    }

    static boolean isCovenantMode() {
        CovenantScanService s = active;
        return s != null && !s.finished && "covenant".equals(s.activeMode);
    }

    static void stopActive() {
        CovenantScanService s = active;
        if (s == null) return;
        if (Looper.myLooper() == s.mainHandler.getLooper()) s.stopByRequest();
        else s.mainHandler.post(s::stopByRequest);
    }

    private void stopByRequest() {
        if (active != this || finished) return;
        stopByUser = true;
        shutdown("屏幕共享已停止", false, false);
    }

    static void stopRoundKeepProjection() {
        CovenantScanService s = active;
        if (s != null && !s.finished && "round".equals(s.activeMode)) {
            s.enterStandbyMode();
        }
    }

    static boolean switchToCovenant(String nextScanId) {
        CovenantScanService s = active;
        if (s == null || s.projection == null || s.finished) return false;
        s.mainHandler.post(() -> s.activateCovenantMode(nextScanId));
        return true;
    }

    static boolean switchToRound(String nextScanId) {
        CovenantScanService s = active;
        if (s == null || s.projection == null || s.finished) return false;
        s.mainHandler.post(() -> s.activateRoundMode(nextScanId));
        return true;
    }

    @Override public void onCreate() {
        super.onCreate();
        active = this;
        workerThread = new HandlerThread("prts-ocr-worker");
        workerThread.start();
        workerHandler = new Handler(workerThread.getLooper());
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "STOP".equals(intent.getAction())) {
            stopByUser = true;
            shutdown("已停止屏幕共享", false, false);
            return START_NOT_STICKY;
        }
        String reqScanId = intent == null ? null : intent.getStringExtra("scanId");
        String reqMode = intent == null ? null : intent.getStringExtra("mode");
        if (reqMode == null || reqMode.isEmpty()) {
            reqMode = (intent != null && intent.getBooleanExtra("roundMode", false)) ? "round" : "covenant";
        }

        boolean alignment = "alignment".equals(reqMode);
        if (projection != null && !finished) {
            if (alignment) { cancelAlignment(reqScanId); return START_NOT_STICKY; }
            if ("round".equals(reqMode)) activateRoundMode(reqScanId);
            else activateCovenantMode(reqScanId);
            return START_NOT_STICKY;
        }

        boolean validPending = alignment ? pendingAlignment(reqScanId) : "round".equals(reqMode)
            ? (RoundScanState.matches(reqScanId) && RoundScanState.is("permission"))
            : (CovenantScanState.matches(reqScanId) && CovenantScanState.permissionPending());
        if (!validPending) {
            try { updateNotification(reqMode); } catch (RuntimeException ignored) {}
            stopForeground(STOP_FOREGROUND_REMOVE);
            if (!alignment) mainHandler.post(OverlayService::showAfterScan);
            stopSelf();
            return START_NOT_STICKY;
        }

        try {
            alignmentOnly = alignment;
            updateNotification(reqMode);
            Intent data = intent.getParcelableExtra("data");
            if (data == null) throw new IllegalArgumentException("Missing capture consent");
            projection = getSystemService(MediaProjectionManager.class).getMediaProjection(intent.getIntExtra("resultCode", 0), data);
            projection.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { shutdown("系统已结束屏幕共享；可重新识别", false, true); }
                @Override public void onCapturedContentVisibilityChanged(boolean visible) {
                    if (finished || active != CovenantScanService.this || visible == captureVisible) return;
                    captureVisible = visible;
                    health.reset(SystemClock.elapsedRealtime());
                    OverlayService.onSharedContentVisibility(visible);
                }
                @Override public void onCapturedContentResize(int width, int height) {
                    if (display != null && !finished && active == CovenantScanService.this && width > 0 && height > 0) {
                        try { resize(width, height); }
                        catch (RuntimeException error) { shutdown("屏幕尺寸已改变，请重新识别", true, true); }
                    }
                }
            }, mainHandler);

            DisplayMetrics metrics = new DisplayMetrics();
            getSystemService(WindowManager.class).getDefaultDisplay().getRealMetrics(metrics);
            createReader(metrics.widthPixels, metrics.heightPixels);
            display = projection.createVirtualDisplay(
                getString(R.string.app_name), captureWidth, captureHeight, metrics.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, mainHandler
            );

            if (display == null) throw new IllegalStateException("Capture display unavailable");
            captureVisible = true;
            stopByUser = false;
            stopAuthLost = false;
            alignmentCancelled = false;
            notifiedProjectionStop.set(false);
            health.reset(SystemClock.elapsedRealtime());
            mainHandler.postDelayed(watchFrames, 1000);
            OverlayService.onVisualProjectionStarted(SystemClock.elapsedRealtime());
            if (alignment) {
                alignmentRequest = "";
                activeMode = "standby";
                if (!OverlayService.onCalibrationAlignmentResult(reqScanId, true) && OverlayService.isExpanded()) {
                    OverlayService.collapseDrawerFromBridge();
                }
            } else if ("round".equals(reqMode)) activateRoundMode(reqScanId);
            else activateCovenantMode(reqScanId);
        } catch (RuntimeException error) {
            if (alignment) cancelAlignment(reqScanId);
            else failMode(reqMode, "识别未能启动，请重新授权屏幕共享");
            shutdown("识别未能启动", true, true);
        }
        return START_NOT_STICKY;
    }

    private void updateNotification(String mode) {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("prts_scan", "屏幕识别与同步", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 10, new Intent(this, CovenantScanService.class).setAction("STOP"), PendingIntent.FLAG_IMMUTABLE);
        String title;
        String text;
        if ("alignment".equals(mode) || (alignmentOnly && "standby".equals(mode))) {
            title = "游戏画面校准中";
            text = "仅在本机定位头像与商店，不保存画面；点此停止共享";
        } else if ("covenant".equals(mode)) {
            title = "正在识别盟约 Ban";
            text = "停留本局盟约总览，约 1 秒自动完成；点此停止";
        } else if ("round".equals(mode)) {
            title = "回合自动同步中";
            text = "已复用本局屏幕共享自动跟进回合；点此停止共享";
        } else {
            title = "屏幕共享待命中";
            text = "可用于对局画面校准与回合同步；点此关闭共享";
        }
        Notification notice = new Notification.Builder(this, "prts_scan")
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(stop)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(R.drawable.ic_notification, "停止共享", stop).build())
            .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(2, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(2, notice);
    }

    private void resetOcrPipelineOnModeSwitch() {
        if (inFlightOcrTasks.get() <= 0) {
            pendingRescue = false;
            busy = false;
        }
    }

    private boolean prepareOcr() {
        try {
            if (recognizer == null) recognizer = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build());
            alignmentOnly = false;
            return true;
        } catch (RuntimeException failure) { return false; }
    }

    private void activateCovenantMode(String nextScanId) {
        if (finished || projection == null) return;
        if (!prepareOcr()) {
            failMode("covenant", "识别组件初始化失败，请重新开启识别");
            OverlayService.showAfterScan();
            enterStandbyMode();
            return;
        }
        mainHandler.removeCallbacks(covenantTimeout);
        mainHandler.removeCallbacks(roundCalibrateTimeout);
        scanId = nextScanId != null ? nextScanId : "";
        activeMode = "covenant";
        lastFrame = 0;
        resetOcrPipelineOnModeSwitch();
        CovenantScanState.set("scanning", "请停留本局盟约总览（核心 + 附加盟约），马上完成…");
        OverlayService.hideForScan();
        updateNotification("covenant");
        mainHandler.postDelayed(covenantTimeout, 30000);
    }

    private void activateRoundMode(String nextScanId) {
        if (finished || projection == null) return;
        if (!prepareOcr()) {
            failMode("round", "识别组件初始化失败，请重新开启识别");
            OverlayService.showAfterScan();
            enterStandbyMode();
            return;
        }
        mainHandler.removeCallbacks(covenantTimeout);
        mainHandler.removeCallbacks(roundCalibrateTimeout);
        scanId = nextScanId != null ? nextScanId : "";
        activeMode = "round";
        lastFrame = 0;
        resetOcrPipelineOnModeSwitch();
        roundDetector.reset();
        RoundScanState.set("capturing", "正在截取游戏画面用于框选回合数字…");
        OverlayService.hideForRound();
        updateNotification("round");
        mainHandler.postDelayed(roundCalibrateTimeout, 30000);
    }

    private void finishCovenantMode(String message, boolean error) {
        mainHandler.removeCallbacks(covenantTimeout);
        if (CovenantScanState.matches(scanId)) {
            if (error) CovenantScanState.set("error", message);
            else CovenantScanState.finish(message);
        }
        // 保持 MediaProjection 热待机，同局后续开启回合同步无需二次弹窗授权
        enterStandbyMode();
        OverlayService.showAfterScan();
    }

    private void enterStandbyMode() {
        mainHandler.removeCallbacks(covenantTimeout);
        mainHandler.removeCallbacks(roundCalibrateTimeout);
        activeMode = "standby";
        resetOcrPipelineOnModeSwitch();
        if (!finished && projection != null) {
            updateNotification("standby");
        }
    }

    private void failMode(String mode, String message) {
        if ("round".equals(mode)) RoundScanState.stop(message);
        else CovenantScanState.set("error", message);
    }

    private void createReader(int width, int height) {
        sourceWidth = Math.max(1, width);
        sourceHeight = Math.max(1, height);
        float scale = Math.min(1f, 1920f / Math.max(width, height));
        captureWidth = Math.max(1, Math.round(width * scale));
        captureHeight = Math.max(1, Math.round(height * scale));
        reader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
        reader.setOnImageAvailableListener(this::onFrameAvailable, workerHandler);
    }

    private void closeReader() {
        ImageReader old = reader;
        if (old == null) return;
        reader = null;
        retireReader(old);
        // Transient resize interrupts sampling; terminal stop/auth-loss is
        // dispatched once via notifyProjectionStopped() and never restores
        // visibility while the shared app is hidden.
        if (!finished) {
            OverlayService.onVisualCaptureLost();
        }
    }

    private void retireReader(ImageReader old) {
        if (old == null) return;
        old.setOnImageAvailableListener(null, null);
        // 等当前帧退出 try-with-resources，再释放其 ByteBuffer 的底层存储。
        if (workerHandler != null && Looper.myLooper() != workerHandler.getLooper()
                && workerHandler.post(old::close)) return;
        old.close();
    }

    private void notifyProjectionStopped() {
        if (active != this || !notifiedProjectionStop.compareAndSet(false, true)) return;
        boolean authLost = stopAuthLost || !stopByUser;
        OverlayService.onVisualProjectionStopped(stopByUser && !authLost, authLost);
    }

    private void resize(int width, int height) {
        // Two different windows can downsample to exactly the same 1920px frame.
        if (width == sourceWidth && height == sourceHeight) return;
        display.setSurface(null);
        closeReader();
        createReader(width, height);
        display.resize(captureWidth, captureHeight, getResources().getDisplayMetrics().densityDpi);
        display.setSurface(reader.getSurface());
        health.reset(SystemClock.elapsedRealtime());
        if ("round".equals(activeMode)) {
            mainHandler.removeCallbacks(roundCalibrateTimeout);
            mainHandler.postDelayed(roundCalibrateTimeout, 30000);
            RoundScanState.set("capturing", "屏幕尺寸已改变，请重新框选回合数字");
            roundDetector.reset();
            OverlayService.hideForRound();
        }
    }

    /** 使用原生 copyPixelsFromBuffer 毫秒级转换 RGBA Image 到 Bitmap（后台线程执行，零 UI 卡顿）。 */
    private static Bitmap imageToBitmap(Image frame) {
        Image.Plane plane = frame.getPlanes()[0];
        ByteBuffer buffer = plane.getBuffer();
        int width = frame.getWidth();
        int height = frame.getHeight();
        int pixelStride = plane.getPixelStride();
        int rowStride = plane.getRowStride();
        int rowPadding = rowStride - pixelStride * width;
        if (pixelStride == 4 && rowPadding >= 0 && rowPadding % 4 == 0) {
            int paddedWidth = width + rowPadding / 4;
            Bitmap padded = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888);
            buffer.rewind();
            padded.copyPixelsFromBuffer(buffer);
            if (paddedWidth == width) return padded;
            Bitmap cropped = Bitmap.createBitmap(padded, 0, 0, width, height);
            padded.recycle();
            return cropped;
        }
        int[] pixels = new int[width * height];
        for (int y = 0; y < height; y++) {
            int rowOff = y * rowStride;
            int dstOff = y * width;
            for (int x = 0; x < width; x++) {
                int off = rowOff + x * pixelStride;
                pixels[dstOff + x] = 0xff000000
                    | ((buffer.get(off) & 255) << 16)
                    | ((buffer.get(off + 1) & 255) << 8)
                    | (buffer.get(off + 2) & 255);
            }
        }
        return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888);
    }

    private void probeBoardHudFromImage(Image frame, long now, long generation) {
        if (!captureVisible || finished || generation != OverlayService.currentFitGeneration()) return;
        if (lastFitGeneration != generation) {
            boardHudProbe.reset();
            insetStabilizer.setGeneration(generation);
            previousMask = -1;
            lastFitGeneration = generation;
        }
        long detailGen = OverlayService.currentDetailProbeGeneration();
        if (detailGen != lastDetailProbeGeneration) {
            boardHudProbe.reset();
            lastDetailProbeGeneration = detailGen;
        }
        boolean monitorVisibility = OverlayService.shouldMonitorVisualVisibility();
        boolean monitorInset = OverlayService.shouldAutoDetectHorizontalInsets();
        boolean monitorShelf = OverlayService.shouldProbeShelf();
        if (!monitorInset) insetStabilizer.reset();
        if (!monitorVisibility && !monitorInset && !monitorShelf) {
            boardHudProbe.reset();
            return;
        }
        OverlayVisibilityRules rules = OverlayVisibilityRules.loadActive(this);
        OverlayTextures textures = rules.textures;
        long interval = textures == OverlayTextures.EMPTY ? rules.probeIntervalMs
                : now < fastUntil ? textures.fastMs : textures.steadyMs;
        if (loadLevel > 0) interval = Math.max(interval, Math.min(600L, rules.probeIntervalMs * (1 + loadLevel)));
        if (now - lastDetailProbeMs < interval) return;
        lastDetailProbeMs = now;
        try {
            int w = frame.getWidth();
            int h = frame.getHeight();
            if (w < 320 || h < 180) return;
            Image.Plane plane = frame.getPlanes()[0];
            ByteBuffer buf = plane.getBuffer();
            int pixelStride = plane.getPixelStride();
            int rowStride = plane.getRowStride();
            int limit = buf.limit();
            if (pixelStride < 3 || rowStride < (long)w * pixelStride
                    || (h - 1L) * rowStride + (w - 1L) * pixelStride + 3 > limit) return;
            int targetW = OverlayService.getFullScreenWidth(), targetH = OverlayService.getFullScreenHeight();
            if (!AndroidOverlayGeometry.matchesDisplay(sourceWidth, sourceHeight, targetW, targetH)
                    || !AndroidOverlayGeometry.matchesDisplay(w, h, targetW, targetH)) {
                // Projection resize can trail the display rotation. Never commit that frame.
                insetStabilizer.reset();
                boardHudProbe.reset();
                OverlayService.onUnmappableProjection(generation);
                return;
            }
            int insetX = OverlayService.currentGameLeftInset(w, h);
            int rightInsetX = OverlayService.currentGameRightInset(w, h);
            int cutLeft = OverlayService.captureCutout(w, false);
            int cutRight = OverlayService.captureCutout(w, true);
            boolean exitBlocked = OverlayService.isRibbonDockedLeft();
            boolean rightClockBlocked = OverlayService.isRibbonDockedRight();
            int expectedUiScale = OverlayService.currentExpectedUiScalePct();

            OverlayFrameVisibility.FrameVerdict verdict = OverlayFrameVisibility.evaluateRgbaFrame(
                buf, limit, w, h, rowStride, pixelStride,
                insetX, rightInsetX, cutLeft, cutRight,
                exitBlocked, rightClockBlocked, expectedUiScale, rules
            );
            int mask = (verdict.leftAllowed ? 1 : 0) | (verdict.shopAllowed ? 2 : 0) | (verdict.globalVeto ? 4 : 0);
            if (mask != previousMask) fastUntil = now + textures.burstMs;
            previousMask = mask;
            if (monitorVisibility) {
                SceneDiagnostics.sample(generation, now, buf, w, h, rowStride, pixelStride,
                    !verdict.globalVeto && (verdict.leftAllowed || verdict.shopAllowed));
                OverlayService.applyFrameVisibilityVerdict(generation, w, h, verdict, now);
            }

            // Never mutate learned geometry during modal/blur vetoes or active calibration overlays.
            if (verdict.globalVeto || OverlayService.isCalibrationActive()) {
                insetStabilizer.freeze();
                return;
            }
            AndroidOverlayGeometry.HorizontalInsets board = verdict.boardAnchor;
            if (board == null && verdict.leftAllowed && (monitorInset || monitorShelf)) {
                board = AndroidOverlayGeometry.detectHorizontalUiInsets(
                    buf, limit, w, h, rowStride, pixelStride, cutLeft, cutRight, exitBlocked
                );
            }
            if (!verdict.leftAllowed || !monitorInset || (exitBlocked && board == null)) {
                insetStabilizer.freeze();
            } else {
                OverlayService.applyBoardFit(generation, w, h, insetStabilizer.update(w, h, board), now);
            }
            if (monitorShelf) {
                AndroidOverlayGeometry.ShopProbe probe = new AndroidOverlayGeometry.ShopProbe();
                probe.controls = verdict.shopControlsPresent && verdict.shopAllowed;
                probe.alignedPrices = verdict.shopAlignedPrices;
                probe.anchor = verdict.shopAnchor;
                OverlayService.applyShopProbe(generation, w, h, probe, verdict.leftAllowed, !verdict.shopAllowed && !verdict.leftAllowed, now);
            }
        } catch (RuntimeException ignored) {
            insetStabilizer.freeze();
        } finally {
            lastProbeCost = SystemClock.elapsedRealtime() - now;
            if (lastProbeCost > rules.probeBudgetMs) loadLevel = Math.min(2, loadLevel + 1);
            else if (lastProbeCost < rules.probeBudgetMs / 2) loadLevel = Math.max(0, loadLevel - 1);
        }
    }

    private static float sampleCrimsonExitDoorPct(ByteBuffer buf, int limit, int w, int h, int rowStride, int pixelStride, int offsetX) {
        int gameW = Math.max(1, w - Math.max(0, offsetX) * 2);
        float scale = Math.min(gameW / 1920f, h / 1080f);
        if (scale <= 0f) return 0f;
        int crim = 0, total = 0;
        for (int iy = 0; iy < 10; iy++) {
            int py = Math.round((34f + 86f * (iy + 0.5f) / 10f) * scale);
            if (py < 0 || py >= h) continue;
            int rowOff = py * rowStride;
            for (int ix = 0; ix < 12; ix++) {
                int px = Math.round(offsetX + (42f + 102f * (ix + 0.5f) / 12f) * scale);
                if (px < 0 || px >= w) continue;
                int off = rowOff + px * pixelStride;
                if (off + 2 >= limit) continue;
                int r = buf.get(off) & 0xff;
                int g = buf.get(off + 1) & 0xff;
                int b = buf.get(off + 2) & 0xff;
                if (AndroidOverlayGeometry.isCrimsonExitPixel(r, g, b)) crim++;
                total++;
            }
        }
        return total > 0 ? (crim / (float) total) : 0f;
    }

    private void onFrameAvailable(ImageReader source) {
        long generation = OverlayService.currentFitGeneration();
        if (finished || source != reader) return;
        String mode = activeMode;
        if ("standby".equals(mode)) {
            // 仅在有对局时按需取样；直接读取 RGBA，不分配整帧 Bitmap。
            try (Image frame = source.acquireLatestImage()) {
                if (frame != null && reader == source && captureVisible) {
                    lastReceived = SystemClock.elapsedRealtime();
                    probeBoardHudFromImage(frame, lastReceived, generation);
                }
            } catch (RuntimeException ignored) {}
            return;
        }
        Bitmap bitmap = null;
        try (Image frame = source.acquireLatestImage()) {
            if (frame == null || reader != source || !captureVisible) return;
            long now = SystemClock.elapsedRealtime();
            lastReceived = now;
            if ("round".equals(mode)) {
                probeBoardHudFromImage(frame, now, generation);
            }
            if (busy) return;
            long minInterval = "round".equals(mode) ? 900 : 260;
            if (now - lastFrame < minInterval) return;

            if ("round".equals(mode)) {
                if (MainActivity.isVisible() || (!RoundScanState.is("capturing") && !RoundScanState.is("scanning"))) {
                    roundDetector.reset();
                    return;
                }
                double[] region = RoundScanState.region();
                if (RoundScanState.is("scanning") && (region == null || OverlayService.overlapsNormalizedRect(region))) {
                    roundDetector.reset();
                    return;
                }
            }

            lastFrame = now;
            bitmap = imageToBitmap(frame);
            if ("round".equals(mode)) {
                processRoundFrame(bitmap);
                bitmap = null;
                return;
            }
            processCovenantFrame(bitmap);
            bitmap = null;
        } catch (Throwable error) {
            if (bitmap != null && inFlightOcrTasks.get() <= 0 && !busy) {
                safeRecycle(bitmap);
            }
        }
    }

    private static void safeRecycle(Bitmap bitmap) {
        if (bitmap != null && !bitmap.isRecycled()) {
            bitmap.recycle();
        }
    }

    static boolean shouldRunLeftStripRescue(Map<String, Integer> found, String modeHint) {
        return CovenantDetector.shouldRunLeftStripRescue(found, modeHint);
    }

    private void processCovenantFrame(Bitmap full) {
        final String currentScanId = scanId;
        Bitmap cropped = null;
        Bitmap scaledBitmap = null;
        boolean dispatched = false;
        boolean incremented = false;
        try {
            if (finished || recognizer == null || !"covenant".equals(activeMode) || !CovenantScanState.matches(currentScanId)) {
                return;
            }
            int fullW = full.getWidth();
            int fullH = full.getHeight();
            // 保留顶部左上角模式标题（极速模拟 / 规程等级15）与屏幕底缘小字，仅裁掉右侧地图预览区域
            int cropX = 0;
            int cropY = 0;
            int cropW = Math.max(1, Math.min(fullW, Math.round(fullW * 0.84f)));
            int cropH = Math.max(1, fullH);
            cropped = Bitmap.createBitmap(full, cropX, cropY, cropW, cropH);
            final int[] fullPixels = new int[fullW * fullH];
            full.getPixels(fullPixels, 0, fullW, 0, 0, fullW, fullH);
            safeRecycle(full);
            full = null;

            // 若裁剪图宽度偏小，轻度放大以保证中文小字（如单字「炎」）清晰
            float scaleW = cropW < 1600 ? Math.min(1.75f, 1600f / cropW) : 1.0f;
            float scaleH = cropH < 1320 ? Math.min(1.75f, 1320f / cropH) : 1.0f;
            final float scale = Math.min(1.75f, Math.max(scaleW, scaleH));
            if (scale > 1.05f) {
                scaledBitmap = Bitmap.createScaledBitmap(cropped, Math.round(cropW * scale), Math.round(cropH * scale), true);
                safeRecycle(cropped);
                cropped = null;
            } else {
                scaledBitmap = cropped;
                cropped = null;
            }

            final Bitmap ocrBitmap = scaledBitmap;
            inFlightOcrTasks.incrementAndGet();
            incremented = true;
            busy = true;
            recognizer.process(InputImage.fromBitmap(ocrBitmap, 0))
                .addOnCompleteListener(workerHandler::post, task -> {
                    boolean rescueDispatched = false;
                    try {
                        if (task.isSuccessful() && task.getResult() != null
                            && !finished && "covenant".equals(activeMode) && CovenantScanState.matches(currentScanId)) {
                            ExtractionResult primary = extractCovenantsFromText(
                                task.getResult(), fullPixels, fullW, fullH, cropX, cropY, scale
                            );
                            Map<String, Integer> found = primary.found;
                            if (shouldRunLeftStripRescue(found, primary.modeHint)) {
                                rescueDispatched = runLeftStripRescue(fullPixels, fullW, fullH, found, primary.modeHint, currentScanId);
                                if (rescueDispatched) return;
                            }
                            applyCovenantObservation(found, currentScanId, primary.modeHint);
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        safeRecycle(ocrBitmap);
                        if (!rescueDispatched) {
                            pendingRescue = false;
                        }
                        if (inFlightOcrTasks.decrementAndGet() <= 0 && !rescueDispatched) {
                            busy = false;
                        }
                    }
                });
            scaledBitmap = null;
            dispatched = true;
        } catch (Throwable error) {
            if (!dispatched) {
                if (incremented) inFlightOcrTasks.decrementAndGet();
                pendingRescue = false;
                if (inFlightOcrTasks.get() <= 0) busy = false;
            }
        } finally {
            safeRecycle(full);
            safeRecycle(cropped);
            if (!dispatched) safeRecycle(scaledBitmap);
        }
    }

    private boolean runLeftStripRescue(
        int[] fullPixels, int fullW, int fullH,
        Map<String, Integer> baseFound, String baseModeHint, String currentScanId
    ) {
        Bitmap stripRaw = null;
        Bitmap padded = null;
        boolean dispatched = false;
        boolean incremented = false;
        try {
            if (finished || recognizer == null || !"covenant".equals(activeMode) || !CovenantScanState.matches(currentScanId)) {
                return false;
            }
            int leftW = Math.min(fullW, Math.max(40, Math.round(fullW * 0.22f)));
            int leftY = 0;
            int leftH = Math.max(1, fullH);
            stripRaw = Bitmap.createBitmap(fullPixels, leftY * fullW, fullW, leftW, leftH, Bitmap.Config.ARGB_8888);
            int pad = 36;
            float up = 2.0f;
            padded = Bitmap.createBitmap(Math.round(leftW * up) + pad * 2, Math.round(leftH * up), Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(padded);
            canvas.drawColor(Color.rgb(18, 22, 24));
            canvas.drawBitmap(stripRaw, null, new Rect(pad, 0, pad + Math.round(leftW * up), Math.round(leftH * up)), null);
            safeRecycle(stripRaw);
            stripRaw = null;

            final Bitmap rescueBitmap = padded;
            pendingRescue = true;
            inFlightOcrTasks.incrementAndGet();
            incremented = true;
            busy = true;
            recognizer.process(InputImage.fromBitmap(rescueBitmap, 0))
                .addOnCompleteListener(workerHandler::post, task -> {
                    try {
                        if (task.isSuccessful() && task.getResult() != null
                            && !finished && "covenant".equals(activeMode) && CovenantScanState.matches(currentScanId)) {
                            ExtractionResult extra = extractCovenantsFromText(
                                task.getResult(), fullPixels, fullW, fullH, -Math.round(pad / up), leftY, up
                            );
                            for (Map.Entry<String, Integer> e : extra.found.entrySet()) {
                                if (!baseFound.containsKey(e.getKey())) baseFound.put(e.getKey(), e.getValue());
                            }
                            String modeHint = (baseModeHint != null && !baseModeHint.isEmpty()) ? baseModeHint : extra.modeHint;
                            applyCovenantObservation(baseFound, currentScanId, modeHint);
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        safeRecycle(rescueBitmap);
                        pendingRescue = false;
                        if (inFlightOcrTasks.decrementAndGet() <= 0) {
                            busy = false;
                        }
                    }
                });
            padded = null;
            dispatched = true;
            return true;
        } catch (Throwable error) {
            if (!dispatched) {
                if (incremented) inFlightOcrTasks.decrementAndGet();
                pendingRescue = false;
                if (inFlightOcrTasks.get() <= 0) busy = false;
            }
            return false;
        } finally {
            safeRecycle(stripRaw);
            if (!dispatched) safeRecycle(padded);
        }
    }

    private void applyCovenantObservation(Map<String, Integer> found, String currentScanId, String modeHint) {
        if (found.isEmpty()) return;
        boolean completed = CovenantScanState.observe(found, modeHint);
        if (completed) {
            final String label = CovenantScanState.currentModeLabel();
            final String doneMsg = "极速模拟".equals(label)
                ? "极速模拟 18 项盟约已确认（其余 8 项自动标记受限）"
                : ("规程等级".equals(label)
                    ? "规程等级 26 项盟约已确认（本局共享待命，可直接开回合同步）"
                    : "26 项盟约已确认（本局共享待命，可直接开回合同步）");
            mainHandler.post(() -> {
                if (!finished && "covenant".equals(activeMode) && CovenantScanState.matches(currentScanId)) {
                    finishCovenantMode(doneMsg, false);
                }
            });
        }
    }

    private static final class ExtractionResult {
        final Map<String, Integer> found;
        final String modeHint;
        ExtractionResult(Map<String, Integer> found, String modeHint) {
            this.found = found;
            this.modeHint = modeHint;
        }
    }

    private ExtractionResult extractCovenantsFromText(
        Text text, int[] pixels, int fullW, int fullH, int originX, int originY, float scale
    ) {
        Map<String, Integer> found = new HashMap<>();
        String page = text.getText().replaceAll("\\s+", "");
        String modeHint = "";
        if (page.contains("极速模拟") || page.contains("极速")) {
            modeHint = "quick";
        } else if (page.contains("规程等级") || page.contains("单人模拟") || page.contains("独立模拟") || page.contains("选择一组")) {
            modeHint = "solo";
        }
        boolean headerHint = page.contains("核心盟约") || page.contains("附加盟约") || page.contains("确认本局")
            || page.contains("极速模拟") || page.contains("规程等级") || page.contains("单人模拟") || page.contains("独立模拟")
            || page.contains("选择一组") || page.contains("激活的盟约");
        Map<String, Integer> candidate = new HashMap<>();
        List<CovenantDetector.SubLabelBox> subHits = new ArrayList<>();
        int coreSeen = 0;
        double coreLeftCx = Double.NaN;

        for (Text.TextBlock block : text.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                List<CharBox> chars = new ArrayList<>();
                for (Text.Element element : line.getElements()) {
                    if (!element.getSymbols().isEmpty()) {
                        for (Text.Symbol sym : element.getSymbols()) addCharBoxes(chars, sym.getText(), sym.getBoundingBox(), originX, originY, scale);
                    } else {
                        addCharBoxes(chars, element.getText(), element.getBoundingBox(), originX, originY, scale);
                    }
                }
                if (chars.isEmpty()) continue;
                chars.sort(Comparator.comparingInt(a -> a.left));

                // 1) 按水平间距拆成词簇，支持形近字容错（移植 PC 端高准率逻辑）
                List<List<CharBox>> clusters = new ArrayList<>();
                for (CharBox cb : chars) {
                    if (!clusters.isEmpty()) {
                        List<CharBox> prev = clusters.get(clusters.size() - 1);
                        CharBox last = prev.get(prev.size() - 1);
                        int h = Math.max(8, cb.bottom - cb.top);
                        if (Math.abs(cb.top - prev.get(0).top) <= h * 0.7 && cb.left - last.right <= h * 1.45) {
                            prev.add(cb);
                            continue;
                        }
                    }
                    List<CharBox> fresh = new ArrayList<>();
                    fresh.add(cb);
                    clusters.add(fresh);
                }
                for (List<CharBox> cluster : clusters) {
                    StringBuilder sb = new StringBuilder();
                    int l = Integer.MAX_VALUE, t = Integer.MAX_VALUE, r = Integer.MIN_VALUE, b = Integer.MIN_VALUE;
                    for (CharBox cb : cluster) {
                        sb.append(cb.ch);
                        if (cb.left < l) l = cb.left;
                        if (cb.top < t) t = cb.top;
                        if (cb.right > r) r = cb.right;
                        if (cb.bottom > b) b = cb.bottom;
                    }
                    String matched = CovenantDetector.matchToken(sb.toString());
                    if (matched == null && cluster.size() >= 2 && cluster.size() <= 3) {
                        matched = CovenantDetector.matchGappedToken(sb.toString(), r - l, b - t);
                    }
                    if (matched != null && !candidate.containsKey(matched)) {
                        int state = CovenantDetector.classify(pixels, fullW, fullH, l, t, r, b);
                        if (state != 0) {
                            candidate.put(matched, state);
                            double cx = (l + r) / 2.0;
                            if (CovenantDetector.CORE_NAMES.contains(matched)) {
                                coreSeen++;
                                coreLeftCx = Double.isNaN(coreLeftCx) ? cx : Math.min(coreLeftCx, cx);
                            } else if (CovenantDetector.SUB_NAMES.contains(matched)) {
                                subHits.add(new CovenantDetector.SubLabelBox(matched, cx, t, b - t));
                            }
                        }
                    }
                }

                // 2) 整行子串兜底匹配（处理两个相邻词被 MLKit 合并成一行无空隙的情况）
                StringBuilder whole = new StringBuilder();
                for (CharBox cb : chars) whole.append(cb.ch);
                String lineStr = whole.toString();
                for (String name : CovenantDetector.NAMES) {
                    if (candidate.containsKey(name)) continue;
                    int idx = lineStr.indexOf(name);
                    if (idx < 0 || idx + name.length() > chars.size()) continue;
                    int l = Integer.MAX_VALUE, t = Integer.MAX_VALUE, r = Integer.MIN_VALUE, b = Integer.MIN_VALUE;
                    for (int i = idx; i < idx + name.length(); i++) {
                        CharBox cb = chars.get(i);
                        if (cb.left < l) l = cb.left;
                        if (cb.top < t) t = cb.top;
                        if (cb.right > r) r = cb.right;
                        if (cb.bottom > b) b = cb.bottom;
                    }
                    int state = CovenantDetector.classify(pixels, fullW, fullH, l, t, r, b);
                    if (state != 0) {
                        candidate.put(name, state);
                        double cx = (l + r) / 2.0;
                        if (CovenantDetector.CORE_NAMES.contains(name)) {
                            coreSeen++;
                            coreLeftCx = Double.isNaN(coreLeftCx) ? cx : Math.min(coreLeftCx, cx);
                        } else if (CovenantDetector.SUB_NAMES.contains(name)) {
                            subHits.add(new CovenantDetector.SubLabelBox(name, cx, t, b - t));
                        }
                    }
                }
                for (int i = 0; i + 1 < chars.size(); i++) {
                    String near = CovenantDetector.matchNearTwo(lineStr.substring(i, i + 2));
                    if (near == null || candidate.containsKey(near)) continue;
                    CharBox first = chars.get(i), last = chars.get(i + 1);
                    int top = Math.min(first.top, last.top);
                    int bottom = Math.max(first.bottom, last.bottom);
                    if (last.left - first.right > (bottom - top) * 1.45) continue;
                    int state = CovenantDetector.classify(pixels, fullW, fullH, first.left, top, last.right, bottom);
                    if (state == 0) continue;
                    candidate.put(near, state);
                    double cx = (first.left + last.right) / 2.0;
                    if (CovenantDetector.CORE_NAMES.contains(near)) {
                        coreSeen++;
                        coreLeftCx = Double.isNaN(coreLeftCx) ? cx : Math.min(coreLeftCx, cx);
                    } else subHits.add(new CovenantDetector.SubLabelBox(near, cx, top, bottom - top));
                }
            }
        }
        // 允许带有标题或本帧已命中 >= 4 个盟约徽章（补扫窄条可能不含标题字）
        if (headerHint || candidate.size() >= 4 || originX < 0) {
            if (originX >= 0 && !"quick".equals(modeHint) && ("solo".equals(modeHint) || coreSeen >= 9) && coreSeen >= 8) {
                List<String> missingSub = new ArrayList<>();
                for (String sub : CovenantDetector.SUB_NAMES) {
                    if (!candidate.containsKey(sub)) missingSub.add(sub);
                }
                if (missingSub.size() == 6) {
                    Map<String, Integer> inferred = CovenantDetector.probeBottomSixSubBadges(
                        pixels, fullW, fullH, subHits, missingSub, coreLeftCx
                    );
                    if (!inferred.isEmpty()) {
                        candidate.putAll(inferred);
                    }
                }
            }
            found.putAll(candidate);
        }
        return new ExtractionResult(found, modeHint);
    }

    private static final class CharBox {
        final char ch;
        final int left, top, right, bottom;
        CharBox(char ch, int left, int top, int right, int bottom) {
            this.ch = ch; this.left = left; this.top = top; this.right = right; this.bottom = bottom;
        }
    }

    private static void addCharBoxes(List<CharBox> out, String value, Rect box, int originX, int originY, float scale) {
        if (box == null || value == null || value.isEmpty()) return;
        int len = value.length();
        float inv = 1.0f / scale;
        for (int i = 0; i < len; i++) {
            char c = value.charAt(i);
            if (Character.isWhitespace(c)) continue;
            int l = originX + Math.round((box.left + box.width() * i / (float) len) * inv);
            int r = originX + Math.round((box.left + box.width() * (i + 1) / (float) len) * inv);
            int t = originY + Math.round(box.top * inv);
            int b = originY + Math.round(box.bottom * inv);
            out.add(new CharBox(c, l, t, r, b));
        }
    }

    private void processRoundFrame(Bitmap bitmap) {
        if (RoundScanState.is("capturing")) {
            mainHandler.removeCallbacks(roundCalibrateTimeout);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try {
                bitmap.compress(Bitmap.CompressFormat.JPEG, 78, bytes);
            } finally {
                safeRecycle(bitmap);
            }
            RoundScanState.calibrate(Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
            mainHandler.post(OverlayService::showAfterScan);
            return;
        }
        double[] region = RoundScanState.region();
        if (region == null || recognizer == null || finished) { safeRecycle(bitmap); return; }
        final String currentScanId = scanId;
        final long generation = RoundScanState.generation();
        if (roundGeneration != generation) { roundDetector.reset(); roundGeneration = generation; }
        Bitmap cropped = null;
        Bitmap input = null;
        boolean dispatched = false;
        boolean incremented = false;
        try {
            int x = Math.max(0, Math.min(bitmap.getWidth() - 1, (int) (region[0] * bitmap.getWidth())));
            int y = Math.max(0, Math.min(bitmap.getHeight() - 1, (int) (region[1] * bitmap.getHeight())));
            int width = Math.max(1, Math.min(bitmap.getWidth() - x, (int) ((region[2] - region[0]) * bitmap.getWidth())));
            int height = Math.max(1, Math.min(bitmap.getHeight() - y, (int) ((region[3] - region[1]) * bitmap.getHeight())));
            cropped = Bitmap.createBitmap(bitmap, x, y, width, height);
            if (cropped != bitmap) {
                safeRecycle(bitmap);
                bitmap = null;
            }
            float scale = Math.min(4f, 120f / height);
            input = Bitmap.createScaledBitmap(cropped, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), true);
            if (input != cropped) {
                safeRecycle(cropped);
                cropped = null;
            }

            final Bitmap roundBitmap = input;
            inFlightOcrTasks.incrementAndGet();
            incremented = true;
            busy = true;
            recognizer.process(InputImage.fromBitmap(roundBitmap, 0))
                .addOnCompleteListener(workerHandler::post, task -> {
                    try {
                        if (task.isSuccessful() && task.getResult() != null
                            && !finished && "round".equals(activeMode) && RoundScanState.matches(currentScanId)
                            && !MainActivity.isVisible() && RoundScanState.generation() == generation) {
                            int observed = roundDetector.observe(task.getResult().getText(), SystemClock.elapsedRealtime());
                            if (RoundScanState.observe(observed, generation)) {
                                SessionBridge.observe(this, observed);
                                OverlayService.notifyObservedRound(observed);
                            }
                        } else {
                            roundDetector.reset();
                        }
                    } catch (Throwable ignored) {
                        roundDetector.reset();
                    } finally {
                        safeRecycle(roundBitmap);
                        if (inFlightOcrTasks.decrementAndGet() <= 0) {
                            busy = false;
                        }
                    }
                });
            input = null;
            cropped = null;
            bitmap = null;
            dispatched = true;
        } catch (Throwable error) {
            if (!dispatched) {
                if (incremented) inFlightOcrTasks.decrementAndGet();
                if (inFlightOcrTasks.get() <= 0) busy = false;
            }
        } finally {
            safeRecycle(bitmap);
            safeRecycle(cropped);
            if (!dispatched) safeRecycle(input);
        }
    }

    static boolean shouldShowAfterStop(String mode, boolean alignmentOnly, boolean authLost) {
        return !alignmentOnly && !authLost && ("covenant".equals(mode) || "round".equals(mode));
    }

    private void shutdown(String message, boolean error, boolean authLost) {
        if (finished) return;
        finished = true;
        if (authLost) stopAuthLost = true;
        String mode = activeMode;
        if ("round".equals(mode) && RoundScanState.matches(scanId)) RoundScanState.stop(message);
        else if ("covenant".equals(mode) && CovenantScanState.matches(scanId)) {
            if (error) CovenantScanState.set("error", message);
            else CovenantScanState.finish(message);
        }
        if (shouldShowAfterStop(mode, alignmentOnly, authLost)) mainHandler.post(OverlayService::showAfterScan);
        release();
        notifyProjectionStopped();
        stopSelf();
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (Build.VERSION.SDK_INT >= 34 || display == null || finished) return;
        try {
            DisplayMetrics metrics = new DisplayMetrics();
            getSystemService(WindowManager.class).getDefaultDisplay().getRealMetrics(metrics);
            resize(metrics.widthPixels, metrics.heightPixels);
        } catch (RuntimeException error) {
            shutdown("屏幕方向已改变，请重新识别", true, true);
        }
    }

    private void release() {
        mainHandler.removeCallbacks(watchFrames);
        mainHandler.removeCallbacks(covenantTimeout);
        mainHandler.removeCallbacks(roundCalibrateTimeout);
        pendingRescue = false;
        busy = false;
        if (display != null) { display.release(); display = null; }
        closeReader();
        if (projection != null) { MediaProjection old = projection; projection = null; old.stop(); }
        if (recognizer != null) { recognizer.close(); recognizer = null; }
        stopForeground(STOP_FOREGROUND_REMOVE);
    }

    @Override public void onDestroy() {
        if (!finished) {
            finished = true;
            if ("round".equals(activeMode) && RoundScanState.matches(scanId)) RoundScanState.stop("屏幕共享已停止");
            else if ("covenant".equals(activeMode) && CovenantScanState.matches(scanId)) CovenantScanState.finish("识别已停止，可重新扫描");
        }
        release();
        notifyProjectionStopped();
        if (workerThread != null) {
            workerThread.quitSafely();
            workerThread = null;
        }
        if (active == this) active = null;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
