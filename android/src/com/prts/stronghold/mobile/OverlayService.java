package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Display;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * PRTS 悬浮战术终端服务（HUD 2.0 · v9 三层零干扰架构）：
 * 1. 第 1 层（极顶边原生丝带 + 左标视图菜单）：
 *    默认顶中（支持顶中/顶右/顶左），跟随四套终端主题配色，独立 WRAP_CONTENT 窗口零拦截；
 * 2. 第 2 层（左侧 4 队友阶段自适应纯穿透伴生条，x≈7.1%, y≈22%~63%）：
 *    独立 FLAG_NOT_TOUCHABLE | FLAG_NOT_FOCUSABLE 窗口，默认极简半透风（可选磨砂卡片风），
 *    随备战/交战/R14+首领战自动切换盟约/漏兜/DPS，单人局或关闭时彻底卸载不占画面；
 * 3. 第 3 层（悬浮球与右侧抽屉）：
 *    点击顶边「阵容/换阵 ▾」呼出侧边抽屉，点左侧游戏空白区通过
 *    FLAG_WATCH_OUTSIDE_TOUCH 立即收起，严禁全屏透明包装层（Android 12+ 零断触）。
 */
public class OverlayService extends Service {
    interface WindowHost<V, P> {
        boolean isAttached(V view);
        void add(V view, P params);
        void update(V view, P params);
        void remove(V view, boolean immediate);
    }

    /**
     * 同步登记已加入 WindowManagerGlobal 的悬浮窗视图：
     * Android 中 WindowManager.addView() 返回后，View.isAttachedToWindow() 要等到下一帧 VSYNC 才会变 true；
     * 若同帧再次触发挂载（例如横竖屏切换）或立刻销毁，仅依赖 isAttachedToWindow() 会导致重复 addView 抛
     * IllegalStateException 触发服务自杀，且 removeView 被跳过从而在屏幕上永久残留不可点击的僵尸悬浮层。
     */
    static final class WindowAttachmentRegistry<V, P> {
        private final IdentityHashMap<V, Boolean> tracked = new IdentityHashMap<>();

        boolean isAdded(WindowHost<V, P> host, V view) {
            if (view == null) return false;
            return tracked.containsKey(view) || (host != null && host.isAttached(view));
        }

        boolean addOrUpdate(WindowHost<V, P> host, V view, P params) {
            if (host == null || view == null || params == null) return false;
            if (isAdded(host, view)) {
                try {
                    host.update(view, params);
                    tracked.put(view, Boolean.TRUE);
                    return false;
                } catch (IllegalArgumentException notAdded) {
                    tracked.remove(view);
                }
            }
            try {
                host.add(view, params);
                tracked.put(view, Boolean.TRUE);
                return true;
            } catch (IllegalStateException alreadyAdded) {
                tracked.put(view, Boolean.TRUE);
                try { host.update(view, params); } catch (RuntimeException ignored) {}
                return false;
            }
        }

        void updateIfAdded(WindowHost<V, P> host, V view, P params) {
            if (host == null || view == null || params == null || !isAdded(host, view)) return;
            try {
                host.update(view, params);
            } catch (IllegalArgumentException notAdded) {
                tracked.remove(view);
            }
        }

        boolean remove(WindowHost<V, P> host, V view, boolean immediate) {
            if (host == null || view == null) return false;
            boolean wasTracked = tracked.remove(view) != null;
            if (!wasTracked && !host.isAttached(view)) return false;
            try {
                host.remove(view, immediate);
                return true;
            } catch (IllegalArgumentException ignored) {
                return false;
            } catch (Throwable ignored) {
                return false;
            }
        }

        void sweepAll(WindowHost<V, P> host, boolean immediate) {
            if (tracked.isEmpty()) return;
            List<V> snapshot = new ArrayList<>(tracked.keySet());
            tracked.clear();
            if (host == null) return;
            for (V view : snapshot) {
                try { host.remove(view, immediate); } catch (Throwable ignored) {}
            }
        }

        int size() { return tracked.size(); }
    }

    private static final WindowAttachmentRegistry<View, WindowManager.LayoutParams> OVERLAY_WINDOWS =
        new WindowAttachmentRegistry<>();

    private final WindowHost<View, WindowManager.LayoutParams> windowHost = new WindowHost<View, WindowManager.LayoutParams>() {
        @Override public boolean isAttached(View view) {
            return view != null && view.isAttachedToWindow();
        }
        @Override public void add(View view, WindowManager.LayoutParams params) {
            if (manager != null) manager.addView(view, params);
        }
        @Override public void update(View view, WindowManager.LayoutParams params) {
            if (manager != null) manager.updateViewLayout(view, params);
        }
        @Override public void remove(View view, boolean immediate) {
            if (manager == null) return;
            if (immediate) manager.removeViewImmediate(view);
            else manager.removeView(view);
        }
    };

    private boolean isOverlayWindowAdded(View view) {
        return OVERLAY_WINDOWS.isAdded(windowHost, view);
    }

    private void addOrUpdateOverlayWindow(View view, WindowManager.LayoutParams lp) {
        // 登记表的返回值只区分新增与更新，不能用来判断绘制是否成功。
        OVERLAY_WINDOWS.addOrUpdate(windowHost, view, lp);
    }

    private void updateOverlayWindowIfAdded(View view, WindowManager.LayoutParams lp) {
        OVERLAY_WINDOWS.updateIfAdded(windowHost, view, lp);
    }

    private void removeOverlayWindow(View view, boolean immediate) {
        OVERLAY_WINDOWS.remove(windowHost, view, immediate);
    }

    private static volatile OverlayService active;
    static final long TELEMETRY_THROTTLE_MS = 250L;

    interface ThrottleScheduler {
        long nowMs();
        void postImmediate(Runnable task);
        void postDelayed(Runnable task, long delayMs);
    }

    static final class TelemetryThrottle<T> {
        private final long windowMs;
        private final ThrottleScheduler scheduler;
        private final java.util.function.Consumer<T> consumer;
        private final Object lock = new Object();
        private int generation;
        private long lastDispatchAtMs = -1L;
        private Supplier<T> pendingItem;
        private boolean flushScheduled;

        TelemetryThrottle(long windowMs, ThrottleScheduler scheduler, java.util.function.Consumer<T> consumer) {
            this.windowMs = Math.max(1L, windowMs);
            this.scheduler = scheduler;
            this.consumer = consumer;
        }

        private void runTailFlush(int ticket) {
            final Supplier<T> item;
            synchronized (lock) {
                if (ticket != generation) return;
                flushScheduled = false;
                item = pendingItem;
                pendingItem = null;
                if (item == null) return;
                lastDispatchAtMs = scheduler.nowMs();
            }
            // 不持节流锁取抓包锁；取快照期间发生离局或新一轮抢发时丢弃旧尾帧。
            deliver(ticket, item.get());
        }

        private void deliver(int ticket, T snapshot) {
            synchronized (lock) {
                if (ticket != generation) return;
            }
            consumer.accept(snapshot);
        }

        void submit(Supplier<T> item, boolean urgent) {
            final int ticket;
            synchronized (lock) {
                long now = scheduler.nowMs();
                if (urgent || lastDispatchAtMs < 0L || now - lastDispatchAtMs >= windowMs) {
                    ticket = ++generation;
                    lastDispatchAtMs = now;
                    pendingItem = null;
                    flushScheduled = false;
                } else {
                    pendingItem = item;
                    if (!flushScheduled) {
                        flushScheduled = true;
                        long delay = Math.max(1L, windowMs - (now - lastDispatchAtMs));
                        ticket = generation;
                        scheduler.postDelayed(() -> runTailFlush(ticket), delay);
                    }
                    return;
                }
            }
            T immediate = item.get();
            scheduler.postImmediate(() -> deliver(ticket, immediate));
        }

        void reset() {
            synchronized (lock) {
                generation++;
                pendingItem = null;
                flushScheduled = false;
                lastDispatchAtMs = -1L;
            }
        }
    }

    private static final class MainHolder {
        static final Handler HANDLER = new Handler(Looper.getMainLooper());
        static final TelemetryThrottle<BattleCaptureState.TelemetrySnapshot> TELEMETRY_THROTTLE =
            new TelemetryThrottle<>(
                TELEMETRY_THROTTLE_MS,
                new ThrottleScheduler() {
                    @Override public long nowMs() { return SystemClock.elapsedRealtime(); }
                    @Override public void postImmediate(Runnable task) { HANDLER.post(task); }
                    @Override public void postDelayed(Runnable task, long delayMs) { HANDLER.postDelayed(task, delayMs); }
                },
                OverlayService::applyTelemetrySnapshotOnMain
            );
    }

    static final class HudThemePalette {
        final int solidBg;
        final int glassBg;
        final int headBg;
        final int cardBg;
        final int trackBg;
        final int border;
        final int line;
        final int accent;
        final int accentFg;
        final int sec;
        final int text;
        final int textSec;
        final int muted;
        final int warn;
        final int danger;
        final int ok;
        final int gold;

        HudThemePalette(
            int solidBg, int glassBg, int headBg, int cardBg, int trackBg,
            int border, int line, int accent, int accentFg, int sec,
            int text, int textSec, int muted, int warn, int danger, int ok, int gold
        ) {
            this.solidBg = solidBg;
            this.glassBg = glassBg;
            this.headBg = headBg;
            this.cardBg = cardBg;
            this.trackBg = trackBg;
            this.border = border;
            this.line = line;
            this.accent = accent;
            this.accentFg = accentFg;
            this.sec = sec;
            this.text = text;
            this.textSec = textSec;
            this.muted = muted;
            this.warn = warn;
            this.danger = danger;
            this.ok = ok;
            this.gold = gold;
        }
    }

    private static final HudThemePalette THEME_CLOSURE = new HudThemePalette(
        0xf50e1132, 0xd90b0e2a, 0xf711163e, 0xeb14194a, 0xe0090c28,
        0xff394bc0, 0x8c394bc0, 0xffffd83d, 0xff080a20, 0xff1cf2ff,
        0xfff2f6ff, 0xffcdd8fc, 0xff92a5e8, 0xffff9f1c, 0xffff4d6d, 0xff2ee59d, 0xffffbc73
    );
    private static final HudThemePalette THEME_PROTOCOL = new HudThemePalette(
        0xf50b181b, 0xd9091417, 0xf70e1e22, 0xeb102227, 0xe0081316,
        0xff24474d, 0x9e24474d, 0xff1de2b0, 0xff061512, 0xff38bdf8,
        0xffeafaf5, 0xffbde4dc, 0xff88b3aa, 0xfffb923c, 0xffff5c5c, 0xff34d399, 0xffffce77
    );
    private static final HudThemePalette THEME_URSUS = new HudThemePalette(
        0xf51a130f, 0xdb16100d, 0xf7221813, 0xeb231915, 0xe0130e0b,
        0xff52372c, 0xa652372c, 0xfff29b24, 0xff180f0a, 0xff2dd4bf,
        0xfffff4e8, 0xffe6d2c1, 0xffb59a86, 0xffff9f1c, 0xffff5a36, 0xff34d399, 0xffffda85
    );
    private static final HudThemePalette THEME_ENDFIELD = new HudThemePalette(
        0xf50c1017, 0xd90b0e14, 0xf70f141d, 0xeb131a24, 0xe00b0f16,
        0xff2c384c, 0x9e334155, 0xffffe600, 0xff0b0d11, 0xff00e5ff,
        0xfff1f5f9, 0xffcbd5e1, 0xff94a3b8, 0xffff7a00, 0xffff3b30, 0xff22c55e, 0xffffc66b
    );

    private static HudThemePalette paletteFor(String theme) {
        String t = normalizeHudTheme(theme);
        if ("protocol".equals(t)) return THEME_PROTOCOL;
        if ("ursus".equals(t)) return THEME_URSUS;
        if ("endfield".equals(t)) return THEME_ENDFIELD;
        return THEME_CLOSURE;
    }

    private static final String[][] LEFT_MODE_OPTIONS = {
        { "auto", "跟随阶段", "按阶段自动切换" },
        { "bonds", "锁定盟约", "始终显示等级与盟约" },
        { "leak", "锁定漏兜", "始终显示漏怪与兜底" },
        { "dps", "锁定 DPS", "始终显示伤害统计" },
        { "off", "关闭左侧信息", "隐藏头像旁助手信息" }
    };

    private static Handler mainHandler() { return MainHolder.HANDLER; }
    private static final String CHANNEL = "prts_floating_guide";
    private static final String PREFS = "prts_overlay_prefs";

    private static final String PREF_ALPHA_INDEX = "alphaIndex";
    private static final String PREF_HUD_DOCK = "hudDock";
    private static final String PREF_HUD_LEFT_MODE = "hudLeftMode";
    private static final String PREF_HUD_LEFT_STYLE = "hudLeftStyle";
    private static final String PREF_HUD_THEME = "hudTheme";
    private static final String PREF_HUD_WIDE_PANEL = "hudWidePanel";
    private static final String PREF_HUD_LEGACY_BALL = "hudLegacyBall";
    private static final String PREF_SHOW_LEFT_COLLAPSED = "showLeftWhenCollapsed";
    private static final String PREF_SHOW_SHOP_COLLAPSED = "showShopWhenCollapsed";
    private static final String PREF_SHOP_TARGETS_JSON = "shopTargetsJson";
    private static final String PREF_SHOP_LOCKED = "shopPositionLocked";
    private static final String PREF_SHOP_BASE = "shopPositionBase";
    private static final String PREF_FIRST_FRAME = "overlayFirstFrameConfirmedV1";
    private static final String PREF_CAL_UI_SCALE = "calUiScale";
    private static final String PREF_CAL_LEFT_X = "calLeftX";
    private static final String PREF_CAL_LEFT_Y = "calLeftY";
    private static final String PREF_CAL_SHOP_X = "calShopX";
    private static final String PREF_CAL_SHOP_Y = "calShopY";
    private static final String PREF_CAL_SHOP_SCALE = "calShopScale";
    private static final String PREF_CAL_CUTOUT_MODE = "calCutoutMode";

    private static final Object HUD_PREFS_LOCK = new Object();
    private static volatile boolean shopHighlight = true;
    private static volatile boolean showLeftWhenCollapsed = true;
    private static volatile boolean showShopWhenCollapsed = true;
    private static volatile boolean shopAutoTriple = true;
    private static volatile boolean shopAutoTrackBoardNonGold = true;
    private static volatile boolean shopStopOnGold = true;
    private static OverlayCalibrationState calibration = new OverlayCalibrationState();
    private static final OverlayFrameState frames = new OverlayFrameState();
    private static long minDisplayVersion;
    private static final OverlayVisibilityController visibility = new OverlayVisibilityController();
    private static volatile long fitGeneration;
    private static volatile long detailProbeGeneration;
    private static volatile long lastDetailSampleAtMs = 0L;
    private static final AndroidOverlayGeometry.ShopVisibility shopVisibility = new AndroidOverlayGeometry.ShopVisibility();
    private boolean shopHiddenByProbe;
    private static Set<String> coreNames = Collections.emptySet(), transitionNames = Collections.emptySet(),
        holdNames = Collections.emptySet(), equipNames = Collections.emptySet(), covenantNames = Collections.emptySet(),
        bannedNames = Collections.emptySet();
    private static ShopRules shopRules;
    private ShopHighlightOverlayView shopOverlayView;
    private WindowManager.LayoutParams shopOverlayParams;
    private int lastLeftCompanionRowLimit = 0;
    private int lastLeftCompanionSlotPitchPx = 0;
    private boolean foregroundPromoted = false;
    private int guideRows, guideSlots, lastProbeSlots;
    private volatile PickLayer pickLayer;
    private static final FirstFrameConfirmation firstFrame = new FirstFrameConfirmation();
    private LinearLayout firstFrameBar;
    private boolean firstFrameCheckPosted;
    private LinearLayout flyingBar;
    private WindowManager.LayoutParams flyingParams;
    private String flyingBarKey = "";
    private String dismissedRoundKey;
    private static int hudAlertFontDp = 11;

    private static boolean hudPrefsLoaded = false;
    private static String hudDock = "center";
    private static String hudLeftMode = "auto";
    private static String hudLeftStyle = "minimal";
    private static String hudTheme = "closure";
    private static boolean hudWidePanel = false;
    private static boolean hudLegacyBall = false;
    private static boolean hudKoSinkSort = false;

    // 来自前端攻略的状态（保持包级静态字段供连续性单测读写）
    private static volatile int pendingRound = 0;
    static final String HOST_KEEPALIVE = "LAN_HOST_KEEPALIVE";
    private boolean hostOnly;
    private static volatile long lastExpandElapsedMs = 0L;
    private static int pendingTier = 0;
    private static int pendingPrevTier = 0;
    private static String pendingHeadline = "";
    private static RibbonSummary pendingSummary;
    private static String pendingGrabHint = "";
    private static String pendingProgress = "";
    private static String pendingBanWarning = "";
    private static String pendingDetail = "";

    // 来自免 Root 本机 VPN 抓包的实时结构化战报快照
    private static volatile BattleCaptureState.TelemetrySnapshot liveTelemetry = null;
    private static BattleCaptureState.TelemetrySnapshot ocrStandby;

    private WindowManager manager;
    private DisplayManager displayManager;
    private boolean displayListenerRegistered = false;
    private String lastRibbonLayoutKey = "";
    private final DisplayManager.DisplayListener displayListener = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int displayId) {}
        @Override public void onDisplayRemoved(int displayId) {
            if (displayId == Display.DEFAULT_DISPLAY) {
                displayInteractive = false;
                ribbonCard.dismiss();
                PrtsOcclusionAccessibilityService.reset();
                removeFirstFrameBar();
                endCalibration("显示已中断，校准已取消");
                refreshStripAndBallContent();
                notifyWebHudPrefsChanged();
            }
        }
        @Override public void onDisplayChanged(int displayId) {
            if (displayId == Display.DEFAULT_DISPLAY) {
                mainHandler().post(() -> handleDisplayMetricsChanged());
            }
        }
    };

    // Layer 1: 顶栏、左标视图菜单与收球按钮
    private LinearLayout ribbonView;
    private WindowManager.LayoutParams ribbonParams;
    private TextView ribbonBrandView;
    private LinearLayout ribbonRoundBox;
    private TextView ribbonRoundText;
    private TextView ribbonCompTitle;
    private LinearLayout ribbonSummaryView;
    private final RibbonSummary.Card<View> ribbonCard = new RibbonSummary.Card<>(this::safeRemoveView);
    private String portraitPath = "";
    private File portraitSlot;
    private Bitmap portrait;
    private TextView ribbonLeftModeBtn;
    private TextView ribbonQuickHideLeftBtn;
    private TextView ribbonExpandBtn;
    private TextView ribbonMinimizeBtn;
    private static volatile boolean detailAutoHidden = false;
    private static volatile boolean detailAutoSuppressed = false;
    private MatchHudState matchHud = new MatchHudState();
    private boolean disposed = false;
    private String lastCompanionPhaseKey = "";

    private LinearLayout leftMenuView;
    private WindowManager.LayoutParams leftMenuParams;
    private volatile boolean leftMenuOpen = false;
    private volatile boolean hudGesture;
    private volatile boolean ribbonButtonDown;
    private long lastRibbonTapElapsedMs = 0L;
    private final Runnable dismissMenuTask = this::dismissLeftModeMenu;

    private void cancelOutsideDismiss() {
        mainHandler().removeCallbacks(dismissMenuTask);
        mainHandler().removeCallbacks(dismissDrawerTask);
    }

    private void toggleDrawer() {
        if (expanded) collapseDrawer(); else expand();
    }

    /**
     * 判定顶栏按钮手势是否应触发点击：
     * - 常规 ACTION_UP 在未拖动时立即触发（不依赖易被丢弃的 View.OnClickListener）；
     * - 小米 HyperOS 等系统顶边防误触/手势监控对静止点按执行 pilferPointers() 下发 ACTION_CANCEL 时，
     *   只要手指未发生滑动且时长落在正常点击窗口 [15ms, 650ms]，仍照常响应点击；
     *   真正下滑拉通知栏会先触发 ACTION_MOVE 使 moved=true，绝不误触。
     */
    static boolean shouldTriggerRibbonTap(int actionMasked, boolean moved, long elapsedMs, boolean alreadyFired) {
        if (alreadyFired || moved) return false;
        if (actionMasked == MotionEvent.ACTION_UP) return true;
        return actionMasked == MotionEvent.ACTION_CANCEL && elapsedMs >= 15L && elapsedMs <= 650L;
    }

    private void bindRibbonButton(View button, Runnable action) {
        if (button instanceof TextView) {
            ((TextView) button).setIncludeFontPadding(false);
        }
        button.setClickable(true);
        final int tapSlop = Math.max(ViewConfiguration.get(this).getScaledTouchSlop(), dp(12));
        button.setOnTouchListener(new View.OnTouchListener() {
            float downRawX;
            float downRawY;
            long downElapsedMs;
            boolean moved;
            boolean fired;

            @Override public boolean onTouch(View v, MotionEvent event) {
                int actionMasked = event.getActionMasked();
                if (actionMasked == MotionEvent.ACTION_DOWN) {
                    downRawX = event.getRawX();
                    downRawY = event.getRawY();
                    downElapsedMs = SystemClock.elapsedRealtime();
                    moved = false;
                    ribbonButtonDown = true;
                    fired = ribbonCard.ribbonDown(v == ribbonSummaryView || v == ribbonCompTitle, event.getDownTime());
                    v.setAlpha(0.72f);
                    cancelOutsideDismiss();
                    return true;
                }
                if (actionMasked == MotionEvent.ACTION_MOVE) {
                    if (!moved) {
                        float dx = Math.abs(event.getRawX() - downRawX);
                        float dy = Math.abs(event.getRawY() - downRawY);
                        if (dx > tapSlop || dy > tapSlop) {
                            moved = true;
                            v.setAlpha(1f);
                        }
                    }
                    return true;
                }
                if (actionMasked == MotionEvent.ACTION_UP || actionMasked == MotionEvent.ACTION_CANCEL) {
                    ribbonButtonDown = false;
                    v.setAlpha(1f);
                    long now = SystemClock.elapsedRealtime();
                    long elapsed = Math.max(0L, now - downElapsedMs);
                    boolean attached = !disposed && active == OverlayService.this
                        && ribbonView != null && isOverlayWindowAdded(ribbonView);
                    if (attached
                            && shouldTriggerRibbonTap(actionMasked, moved, elapsed, fired)
                            && (now - lastRibbonTapElapsedMs) >= 220L) {
                        fired = true;
                        lastRibbonTapElapsedMs = now;
                        v.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
                        cancelOutsideDismiss();
                        action.run();
                    }
                    PrtsOcclusionAccessibilityService.onHudReady(false);
                    return true;
                }
                return false;
            }
        });
    }

    // Layer 2: 左侧 4 队友阶段自适应纯穿透原生伴生条
    private LinearLayout leftCompanionView;
    private WindowManager.LayoutParams leftCompanionParams;

    // Layer 3: 悬浮球与侧边抽屉
    private TextView ball;
    private WindowManager.LayoutParams ballParams;
    private LinearLayout panel;
    private WindowManager.LayoutParams panelParams;
    private LinearLayout panelTopBar;
    private View panelGripPill;
    private TextView panelLiteBadge;
    private Button sizeButton;
    private TextView unlockChip;
    private WindowManager.LayoutParams unlockParams;
    private WebView web;

    private volatile boolean hudInitialized;
    private volatile boolean expanded;
    private volatile boolean stripMode;
    private volatile boolean stripLocked;
    private volatile boolean hiddenForCapture;
    private volatile boolean ribbonMinimizedToBall = false;
    private volatile boolean portraitBallCollapsed = true;
    private boolean stripManualStepped = false;
    private final PanelImeState panelIme = new PanelImeState();
    private boolean panelDragging;
    private final Runnable dismissDrawerTask = () -> {
        if (expanded && !panelIme.focusable && pickLayer == null) collapseDrawer();
    };
    private int usableWidth;
    private int usableHeight;
    private int screenInsetLeft;
    private int statusBarInsetTop;
    private volatile int fullScreenWidth, fullScreenHeight, cutoutInsetLeft, cutoutInsetRight;
    private volatile OverlayCalibrationState.Screen measuredScreen;
    private volatile boolean displayInteractive;
    private static volatile boolean hostAppForeground;
    private long lastSyncedCaptureVersion = -1L;
    static OverlayVisibilityRules currentRules(Context context) {
        return context == null ? OverlayVisibilityRules.defaults() : OverlayVisibilityRules.loadActive(context);
    }

    static OverlayVisibilityController visibilityControllerForTests() {
        return visibility;
    }

    private final Runnable telemetryWatchdogTask = new Runnable() {
        @Override public void run() {
            if (!hudInitialized || hostAppForeground || hiddenForCapture) return;
            if (!Settings.canDrawOverlays(OverlayService.this)) {
                fail();
                return;
            }
            boolean wasLandscape = isLandscapeScreen();
            if (measureScreen()) {
                applyMeasuredOrientationChange(wasLandscape);
                if (!shouldShowFloatingChrome()) return;
            }
            if (!shouldShowFloatingChrome()) return;
            if (BattleCaptureState.getStateVersion() != lastSyncedCaptureVersion || liveTelemetry == null
                    || liveTelemetry.vpnRunning != BattleCaptureState.isRunning()) {
                applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
            }
            long now = SystemClock.elapsedRealtime();
            OverlayVisibilityRules rules = currentRules(OverlayService.this);
            if (pickLayer != null && !pickLayer.healthy(now)) endCalibration("选点窗口不可用，请重新取点");
            // Frame health only controls automatic overlays, never an explicit touch session.
            if (shouldMonitorVisualVisibility() && visibility.consumeStallRefresh(now, rules)) {
                refreshLeftCompanion();
                refreshShopOverlay();
                refreshRibbonContent();
                notifyWebHudPrefsChanged();
            }
            if (!visibility.hasActiveCapture()) {
                if (shopHiddenByProbe && !shopVisibility.hidden(now)) refreshShopOverlay();
                if (expireStaleDetailAutoHidden(now)) {
                    refreshLeftCompanion();
                    refreshShopOverlay();
                    refreshRibbonContent();
                }
            }
            long nextDelay = (visibility.hasActiveCapture() || pickLayer != null)
                ? rules.watchdogActiveIntervalMs : 800L;
            mainHandler().postDelayed(this, nextDelay);
        }
    };

    static void setHostAppForeground(boolean foreground) {
        hostAppForeground = foreground;
        if (active != null) active.syncChromeVisibility();
    }

    private boolean isLandscapeScreen() {
        return AndroidOverlayGeometry.isWideHudCanvas(
            fullScreenWidth, fullScreenHeight, getResources().getDisplayMetrics().density);
    }

    private boolean isCurrentlyInBallMode() {
        return matchHud.ballMode(isLandscapeScreen(), ribbonMinimizedToBall, portraitBallCollapsed, expanded);
    }

    private boolean shouldShowFloatingChrome() {
        return hudInitialized && !hiddenForCapture && !hostAppForeground && displayInteractive && frames.visible()
                && !PrtsOcclusionAccessibilityService.away();
    }

    static boolean canProbeOcclusion(boolean suspect) {
        OverlayService s = active;
        if (s == null || !s.canSampleHud()) return false;
        return canProbeOcclusion(suspect, s.leftLiveReady(), s.currentLeftMode(), liveTelemetry,
                s.matchHud.detailQuickHidden, s::hasMatchedShopTargets);
    }

    static boolean canProbeOcclusion(boolean suspect, boolean leftReady, String leftMode,
            BattleCaptureState.TelemetrySnapshot snap, boolean detailQuickHidden, BooleanSupplier matchedShop) {
        // 疑似断流时协议已暂隐，两帧复核不依赖已撤下的业务窗口。
        if (suspect) return true;
        // onProtocol 先于重绘，按新帧判断需求；自动避让仍需探测恢复，席位顺序不影响判断。
        if (leftReady && !detailQuickHidden) {
            List<BattleCaptureState.SeatLeakRow> seats = populatedLeftSeats(snap);
            if (!seats.isEmpty() && !"off".equals(effectiveLeftView(snap, leftMode, snap.currentRound, seats.size()))
                    && !areAllPopulatedSeatsEliminated(seats)) return true;
        }
        return matchedShop.getAsBoolean();
    }

    static void refreshOcclusion() {
        OverlayService s = active;
        if (s != null && s.hudInitialized && s.pickLayer == null) s.refreshStripAndBallContent();
    }

    static void onOcclusionServiceChanged(boolean windowChanged) {
        OverlayService s = active;
        if (s == null || !s.hudInitialized) return;
        if (windowChanged) s.syncChromeVisibility();
        else refreshOcclusion();
        s.notifyWebHudPrefsChanged();
    }

    private void safeRemoveView(View view) {
        removeOverlayWindow(view, true);
    }

    private void syncChromeVisibility() {
        hudGesture = false;
        interruptVisualSampling();
        mainHandler().removeCallbacks(telemetryWatchdogTask);
        long now = SystemClock.elapsedRealtime();
        if (hudInitialized) measureScreen();
        if (shouldShowFloatingChrome()) {
            synchronized (HUD_PREFS_LOCK) {
                if (frames.visible()) visibility.onForegroundResumed(fitGeneration, now);
            }
            if (!expanded) attachCollapsedHudViews();
        } else {
            synchronized (HUD_PREFS_LOCK) {
                visibility.onBackgrounded(fitGeneration, now);
            }
            ribbonButtonDown = false;
            lastRibbonLayoutKey = "";
            ribbonCard.dismiss();
            cancelOutsideDismiss();
            dismissLeftModeMenu();
            removeFirstFrameBar();
            removeFlyingBar();
            hidePanel();
            PrtsOcclusionAccessibilityService.reset();
            detachLeftCompanion();
            detachShopOverlay();
            for (View view : new View[]{panel, ribbonView, ball, unlockChip}) {
                safeRemoveView(view);
            }
            endCalibration("显示已中断，校准已取消");
            stripLocked = false;
            if (ribbonParams != null) {
                ribbonParams.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
                ribbonParams.alpha = 1f;
            }
        }
        if (shouldShowFloatingChrome()) mainHandler().post(telemetryWatchdogTask);
    }
    private int webViewRecoverCount = 0;
    private long lastWebViewCrashMs = 0;
    private static volatile boolean crashGuardInstalled = false;

    // ===== 纯静态归一化、阶段推导与席位排序方法（供 Java 单元测试零依赖校验） =====

    static boolean isBallCollapsedState(boolean landscape, boolean ribbonMinimizedToBall, boolean portraitBallCollapsed, boolean expanded) {
        if (expanded) return false;
        return landscape ? ribbonMinimizedToBall : portraitBallCollapsed;
    }

    static final class MatchHudState {
        private boolean wasInMatch;
        private int matchId;
        boolean detailQuickHidden;
        volatile boolean standbyAutoMinimized, standbyUserExpanded;

        void observe(BattleCaptureState.OverlayFrame incoming, boolean live, boolean drawer, boolean menu, boolean calibrating) {
            if (incoming == null) return;
            if (live) {
                if (!wasInMatch || (matchId != 0 && matchId != incoming.matchId)) detailQuickHidden = false;
                matchId = incoming.matchId;
                wasInMatch = true;
                standbyAutoMinimized = standbyUserExpanded = false;
            } else if (wasInMatch && incoming.confirmedExit()) {
                // 只在确认离局这一帧决定是否收球。断流暂隐和停抓保留本局手动选择。
                wasInMatch = false;
                detailQuickHidden = false;
                standbyAutoMinimized = !drawer && !menu && !calibrating;
            }
        }

        boolean ballMode(boolean landscape, boolean minimized, boolean portraitCollapsed, boolean expanded) {
            if (standbyAutoMinimized) return !expanded && !standbyUserExpanded;
            return isBallCollapsedState(landscape, minimized, portraitCollapsed, expanded);
        }

        boolean expandInStandby() {
            if (!standbyAutoMinimized) return false;
            standbyUserExpanded = true;
            return true;
        }

        boolean collapseInStandby() {
            if (!standbyAutoMinimized) return false;
            standbyUserExpanded = false;
            return true;
        }
    }

    enum LeftDecision {
        NOT_READY, NO_OPACITY, NO_SEATS, OFF, ELIMINATED, CALIBRATING, MANUAL, DETAIL, OCCLUDED,
        VISUAL, SHOW, WINDOW_HIDDEN, WINDOW_ERROR;

        LeftDecision actual(boolean attached, boolean visible, float alpha) {
            if (this != SHOW && this != WINDOW_HIDDEN) return this;
            return attached && visible && alpha > 0f ? SHOW : WINDOW_HIDDEN;
        }

        boolean hasButton() {
            return this == SHOW || this == MANUAL || this == DETAIL || this == OCCLUDED
                    || this == VISUAL || this == CALIBRATING;
        }
    }

    static LeftDecision decideLeft(boolean live, float opacity, boolean allowed, boolean hideLeft,
            boolean detailAutoHidden, boolean detailQuickHidden, boolean calibrating,
            String effectiveView, List<BattleCaptureState.SeatLeakRow> sortedSeats) {
        if (sortedSeats.isEmpty()) return LeftDecision.NO_SEATS;
        if ("off".equals(effectiveView)) return LeftDecision.OFF;
        if (areAllPopulatedSeatsEliminated(sortedSeats)) return LeftDecision.ELIMINATED;
        if (calibrating) return LeftDecision.CALIBRATING;
        if (!live) return LeftDecision.NOT_READY;
        if (opacity <= 0f) return LeftDecision.NO_OPACITY;
        if (detailQuickHidden) return LeftDecision.MANUAL;
        if (hideLeft) return LeftDecision.OCCLUDED;
        if (detailAutoHidden) return LeftDecision.DETAIL;
        return allowed ? LeftDecision.SHOW : LeftDecision.VISUAL;
    }

    private boolean calibrationReady() {
        return frames.visible() && manualWindowReady();
    }

    private boolean liveMatchWindowReady() {
        return calibrationReady() && !expanded && pickLayer == null
                && frames.live(liveTelemetry) && !"end".equals(liveTelemetry.phase);
    }

    private boolean liveHudReady() {
        return liveMatchWindowReady() && !isCurrentlyInBallMode();
    }

    private boolean leftLiveReady() {
        return leftLiveReady(liveMatchWindowReady(), isLandscapeScreen(), isCurrentlyInBallMode(),
                portraitBallCollapsed, showLeftWhenCollapsed);
    }

    static boolean leftLiveReady(boolean live, boolean landscape, boolean ballMode, boolean portraitCollapsed,
            boolean showLeftWhenCollapsed) {
        return live && (landscape || !portraitCollapsed) && (!ballMode || showLeftWhenCollapsed);
    }

    private boolean shopLiveReady() {
        return shopLiveReady(liveMatchWindowReady(), isLandscapeScreen(), isCurrentlyInBallMode(),
                portraitBallCollapsed, showShopWhenCollapsed);
    }

    static boolean shopLiveReady(boolean live, boolean landscape, boolean ballMode, boolean portraitCollapsed,
            boolean showShopWhenCollapsed) {
        return shopLiveReady(live, landscape, portraitCollapsed) && (!ballMode || showShopWhenCollapsed);
    }

    static boolean shopLiveReady(boolean live, boolean landscape, boolean portraitCollapsed) {
        return live && (landscape || !portraitCollapsed);
    }

    private boolean shopTargetReady() {
        return shopTargetReady(shopLiveReady(), shopHighlight, frames, liveTelemetry);
    }

    private static Map<Integer, String> currentShopMatches() {
        return computeShopHighlights(liveTelemetry, coreNames, transitionNames, holdNames, equipNames, covenantNames,
                shopAutoTriple, shopAutoTrackBoardNonGold, shopStopOnGold, bannedNames, shopRules);
    }

    private boolean hasMatchedShopTargets() {
        return shopTargetReady() && !currentShopMatches().isEmpty();
    }

    static boolean shopTargetReady(boolean windowReady, boolean enabled, OverlayFrameState state,
            BattleCaptureState.TelemetrySnapshot snap) {
        return windowReady && enabled && state.shopLive(snap) && !snap.selfShopGoods.isEmpty()
                && ("prep".equals(snap.phase) || "special_prep".equals(snap.phase));
    }

    private boolean manualWindowReady() {
        OverlayCalibrationState.Screen screen = measuredScreen;
        return shouldShowFloatingChrome() && screen != null && screen.usable()
                && !disposed && manager != null && displayInteractive;
    }

    private boolean canSampleHud() {
        return calibrationReady() && !expanded && pickLayer == null
                && !leftMenuOpen && !hudGesture && !ribbonButtonDown;
    }

    static boolean isCalibrationActive() {
        OverlayService s = active;
        return s != null && s.pickLayer != null;
    }

    static boolean shouldMonitorVisualVisibility() {
        OverlayService s = active;
        if (s == null || !visibility.hasActiveCapture() || !s.canSampleHud()) return false;
        return frames.live(liveTelemetry) && (!"off".equals(s.currentLeftMode()) || shopHighlight);
    }

    static boolean shouldMonitorDetailAutoHide() {
        OverlayService s = active;
        if (s == null || !s.canSampleHud()) return false;
        if ("off".equals(s.currentLeftMode())) return false;
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        return frames.live(snap) && hasMultiSeatTelemetry(snap);
    }

    static boolean shouldAutoDetectHorizontalInsets() {
        OverlayService s = active;
        if (s == null || !s.canSampleHud() || !s.leftLiveReady() || s.matchHud.detailQuickHidden
                || "off".equals(s.currentLeftMode()) || !hasMultiSeatTelemetry(liveTelemetry)) return false;
        synchronized (HUD_PREFS_LOCK) {
            return calibration.margin < 0 && calibration.cal.cutoutMode == -1 && !calibration.left.locked();
        }
    }

    static int getFullScreenWidth() {
        OverlayService s = active;
        return s != null ? s.fullScreenWidth : 0;
    }

    static int getFullScreenHeight() {
        OverlayService s = active;
        return s != null ? s.fullScreenHeight : 0;
    }

    static int currentGameLeftInset(int w, int h) {
        OverlayService s = active;
        if (s != null && s.fullScreenWidth > 0 && s.fullScreenHeight > 0) {
            int physLeft = s.resolvedLayout(true).layout.gameLeft;
            if (s.fullScreenWidth == w && s.fullScreenHeight == h) {
                return physLeft;
            }
            if (AndroidOverlayGeometry.matchesDisplay(w, h, s.fullScreenWidth, s.fullScreenHeight)) {
                return Math.max(0, Math.round(physLeft * (w / (float) s.fullScreenWidth)));
            }
        }
        return AndroidOverlayGeometry.computeScreenLayout(
            w, h, 0, 0, calibration.margin, 0f, -1, -1, calibration.cal.cutoutMode
        ).gameLeft;
    }

    static int currentGameRightInset(int w, int h) {
        OverlayService s = active;
        if (s != null && s.fullScreenWidth > 0 && s.fullScreenHeight > 0) {
            AndroidOverlayGeometry.ScreenLayout l = s.resolvedLayout(false).layout;
            int physRight = Math.max(0, l.fullW - l.gameLeft - l.gameW);
            if (s.fullScreenWidth == w && s.fullScreenHeight == h) {
                return physRight;
            }
            if (AndroidOverlayGeometry.matchesDisplay(w, h, s.fullScreenWidth, s.fullScreenHeight)) {
                return Math.max(0, Math.round(physRight * (w / (float) s.fullScreenWidth)));
            }
        }
        AndroidOverlayGeometry.ScreenLayout fallback = AndroidOverlayGeometry.computeScreenLayout(
            w, h, 0, 0, calibration.margin, 0f, -1, -1, calibration.cal.cutoutMode
        );
        return Math.max(0, fallback.fullW - fallback.gameLeft - fallback.gameW);
    }

    static int currentExpectedUiScalePct() {
        synchronized (HUD_PREFS_LOCK) {
            int fit = calibration.left.fitScale();
            if (fit > 0 && (calibration.left.locked() || calibration.cal.uiScalePct == 100)) return fit;
            return calibration.cal.uiScalePct;
        }
    }

    static int captureCutout(int w, boolean right) {
        OverlayService s = active;
        return s == null || s.fullScreenWidth <= 0 ? 0 : Math.round((right ? s.cutoutInsetRight : s.cutoutInsetLeft)
                * (w / (float) s.fullScreenWidth));
    }

    private static void writeDiagnosticGeometry(JSONObject out) throws org.json.JSONException {
        synchronized (HUD_PREFS_LOCK) {
            OverlayCalibrationState.Screen screen = calibration.display;
            AndroidOverlayGeometry.OverlayCalibration cal = calibration.cal;
            out.put("cutoutMode", cal.cutoutMode).put("cutoutMarginPct", calibration.margin)
                    .put("uiScale", cal.uiScalePct)
                    .put("leftLocked", calibration.left.locked() ? 1 : 0)
                    .put("detectedLeftUiScale", calibration.left.detectedScale())
                    .put("leftCal", new JSONArray().put(cal.leftOffsetXRef).put(cal.leftOffsetYRef).put(cal.leftScalePct))
                    .put("shopLocked", calibration.shop.locked() ? 1 : 0)
                    .put("detectedShopUiScale", calibration.shop.detectedScale())
                    .put("shopCal", new JSONArray().put(cal.shopOffsetXRef).put(cal.shopOffsetYRef).put(cal.shopScalePct));
            if (screen == null) return;
            AndroidOverlayGeometry.HorizontalInsets board = screen.resolve(calibration.left, calibration.margin, cal).physicalBase();
            AndroidOverlayGeometry.HorizontalInsets shelf = screen.resolve(calibration.shop, calibration.margin, cal).physicalBase();
            out.put("width", screen.w).put("height", screen.h).put("rotation", screen.rotation)
                    .put("cutoutLeft", screen.left).put("cutoutRight", screen.right)
                    .put("left", board.leftInset).put("right", board.rightInset).put("leftUiScale", board.uiScale)
                    .put("shopLeft", shelf.leftInset).put("shopRight", shelf.rightInset).put("shopUiScale", shelf.uiScale);
        }
    }

    static String diagnostic(Context context) {
        prepareCalibration(context);
        try {
            JSONObject out = SceneDiagnostics.export(context);
            writeDiagnosticGeometry(out);
            return out.toString();
        } catch (org.json.JSONException invalid) { return "{}"; }
    }

    static int currentShopSlots() {
        return frames.measuredSlots(liveTelemetry);
    }

    static boolean shouldProbeShelf() {
        OverlayService s = active;
        if (s == null || !s.canSampleHud() || currentShopSlots() == 0 || !s.shopTargetReady()) return false;
        synchronized (HUD_PREFS_LOCK) {
            return calibration.margin < 0 && calibration.cal.cutoutMode == -1 && !calibration.shop.locked()
                    && !currentShopMatches().isEmpty();
        }
    }

    static long currentFitGeneration() { return fitGeneration; }

    // Invalidate in-flight samples, not the accepted coordinates.
    static void interruptVisualSampling() {
        synchronized (HUD_PREFS_LOCK) {
            fitGeneration++;
            calibration.shop.freeze();
            shopVisibility.freeze();
            visibility.setExpectedGeneration(fitGeneration);
        }
    }

    private static long safeNowMs() {
        try {
            return SystemClock.elapsedRealtime();
        } catch (Throwable stub) {
            return System.currentTimeMillis();
        }
    }

    static void onVisualProjectionStarted(long nowMs) {
        synchronized (HUD_PREFS_LOCK) {
            frames.visibility(true);
            fitGeneration++;
            calibration.shop.freeze();
            shopVisibility.reset();
            detailAutoHidden = false;
            lastDetailSampleAtMs = 0L;
            detailProbeGeneration++;
            visibility.onProjectionStarted(fitGeneration, nowMs);
        }
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            s.refreshStripAndBallContent();
            s.notifyWebHudPrefsChanged();
        });
    }

    static void onVisualProjectionStopped(boolean userInitiated, boolean authLost) {
        long now = safeNowMs();
        synchronized (HUD_PREFS_LOCK) {
            fitGeneration++;
            calibration.shop.freeze();
            shopVisibility.reset();
            detailAutoHidden = false;
            lastDetailSampleAtMs = 0L;
            detailProbeGeneration++;
            // 共享终止后不会再收到 visible=true；前后台与锁屏仍由宿主独立判断。
            frames.visibility(true);
            if (authLost || !userInitiated) {
                visibility.onProjectionAuthLost(fitGeneration, now);
            } else {
                visibility.onProjectionUserStopped(fitGeneration, now);
            }
        }
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            // A manual draft does not use the stopped projection. A locked display must release it.
            if (s.pickLayer != null && !s.unlockedDisplay()) s.endCalibration("屏幕已锁定，取点已取消");
            if (visibility.state() == OverlayVisibilityController.CaptureState.BACKGROUNDED) s.syncChromeVisibility();
            s.refreshStripAndBallContent();
            s.notifyWebHudPrefsChanged();
        });
    }

    static void onSharedContentVisibility(boolean visible) {
        frames.visibility(visible);
        long now = safeNowMs();
        synchronized (HUD_PREFS_LOCK) {
            fitGeneration++;
            calibration.shop.freeze();
            shopVisibility.reset();
            detailAutoHidden = false;
            lastDetailSampleAtMs = 0L;
            detailProbeGeneration++;
            if (!visible) {
                visibility.onBackgrounded(fitGeneration, now);
            } else {
                visibility.onForegroundResumed(fitGeneration, now);
            }
        }
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            s.syncChromeVisibility();
            s.notifyWebHudPrefsChanged();
        });
    }

    static void applyFrameVisibilityVerdict(
        long generation,
        int w,
        int h,
        OverlayFrameVisibility.FrameVerdict verdict,
        long sampledAtMs
    ) {
        if (verdict == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null || generation != fitGeneration) return;
            long now = safeNowMs();
            OverlayVisibilityRules rules = currentRules(s);
            long maxLag = Math.max(AndroidOverlayGeometry.SHOP_SAMPLE_GAP_MS, rules.probeIntervalMs * 4L);
            if (now - sampledAtMs > maxLag) return;
            OverlayVisibilityController.UpdateResult res = visibility.observeVerdict(generation, verdict, sampledAtMs, rules);
            SceneDiagnostics.observe(generation, res.globalVeto, res.leftVisible, res.shopVisible,
                frames.live(liveTelemetry) && hasMultiSeatTelemetry(liveTelemetry), frames.shopLive(liveTelemetry));
            if (res.changed) {
                s.refreshLeftCompanion();
                s.refreshShopOverlay();
                s.refreshRibbonContent();
            }
        });
    }

    static void onUnmappableProjection(long generation) {
        synchronized (HUD_PREFS_LOCK) {
            if (generation != fitGeneration) return;
            visibility.onCaptureInterrupted(fitGeneration, safeNowMs());
            if (!calibration.left.hasAutomatic() && !calibration.shop.hasAutomatic()) {
                calibration.shop.freeze();
                return;
            }
            calibration.resetAutomatic();
            interruptVisualSampling();
        }
        refreshCalibration(false);
    }

    static void onVisualCaptureLost() {
        // Stopping sharing does not change the game geometry. measureScreen()
        // invalidates positions independently on an actual window change.
        synchronized (HUD_PREFS_LOCK) {
            interruptVisualSampling();
            visibility.onCaptureInterrupted(fitGeneration, safeNowMs());
            shopVisibility.reset();
            detailAutoHidden = false;
            lastDetailSampleAtMs = 0L;
            detailProbeGeneration++;
        }
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            s.refreshStripAndBallContent();
            s.notifyWebHudPrefsChanged();
        });
    }

    static void resetVisualFits() {
        synchronized (HUD_PREFS_LOCK) {
            calibration.resetAutomatic();
            shopVisibility.reset();
            detailAutoHidden = detailAutoSuppressed = false;
            lastDetailSampleAtMs = 0L;
            fitGeneration++;
            detailProbeGeneration++;
            visibility.onCaptureInterrupted(fitGeneration, 0L);
        }
    }

    static void applyBoardFit(long generation, int w, int h, AndroidOverlayGeometry.HorizontalInsets sample, long sampledAt) {
        if (sample == null || sample.leftInset < 0) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null || generation != fitGeneration || !shouldAutoDetectHorizontalInsets()) return;
            if (SystemClock.elapsedRealtime() - sampledAt > AndroidOverlayGeometry.SHOP_SAMPLE_GAP_MS) {
                // Re-arm the worker latch: it already considers this dropped fit committed.
                interruptVisualSampling();
                return;
            }
            AndroidOverlayGeometry.HorizontalInsets fit = AndroidOverlayGeometry.scaleDetectedInsetsToScreen(
                    w, h, s.fullScreenWidth, s.fullScreenHeight, sample);
            if (fit == null) return;
            boolean moved;
            synchronized (HUD_PREFS_LOCK) {
                if (generation != fitGeneration) return;
                calibration.left.acceptBoard(fit);
                moved = currentShopSlots() != 0 && calibration.shop.hint(fit);
            }
            s.refreshLeftCompanion();
            if (moved) s.refreshShopOverlay();
            s.notifyWebHudPrefsChanged();
        });
    }

    static void applyShopProbe(long generation, int w, int h, int slots, AndroidOverlayGeometry.ShopProbe probe,
            boolean board, boolean detail, long sampledAt) {
        mainHandler().post(() -> {
            OverlayService s = active;
            long now = SystemClock.elapsedRealtime();
            if (s == null || generation != fitGeneration || slots == 0 || slots != currentShopSlots() || !shouldProbeShelf()
                    || now - sampledAt > AndroidOverlayGeometry.SHOP_SAMPLE_GAP_MS) return;
            AndroidOverlayGeometry.HorizontalInsets fit = probe == null ? null : AndroidOverlayGeometry.scaleDetectedInsetsToScreen(
                    w, h, s.fullScreenWidth, s.fullScreenHeight, probe.anchor);
            boolean moved = recordShopProbe(generation, s.fullScreenWidth, s.fullScreenHeight, fit,
                    board, detail, probe, sampledAt);
            if (moved || s.shopHiddenByProbe != shopVisibility.hidden(now)) s.refreshShopOverlay();
            if (moved) s.notifyWebHudPrefsChanged();
        });
    }

    static boolean recordShopProbe(long generation, int w, int h, AndroidOverlayGeometry.HorizontalInsets fit,
            boolean board, boolean detail, AndroidOverlayGeometry.ShopProbe probe, long sampledAt) {
        synchronized (HUD_PREFS_LOCK) {
            if (generation != fitGeneration) return false;
            boolean controls = probe != null && probe.controls;
            shopVisibility.observe(sampledAt, board, detail, controls);
            AndroidOverlayGeometry.HorizontalInsets previous = calibration.shop.fit();
            if (!detail && controls && calibration.margin < 0 && calibration.cal.cutoutMode == -1) {
                calibration.shop.observe(w, h, fit, sampledAt, probe.alignedPrices);
            } else calibration.shop.freeze();
            return previous != calibration.shop.fit();
        }
    }

    static boolean isRibbonDockedLeft() {
        OverlayService s = active;
        return s != null && !s.isCurrentlyInBallMode() && "left".equals(s.currentDock());
    }

    static boolean isRibbonDockedRight() {
        OverlayService s = active;
        return s != null && !s.isCurrentlyInBallMode() && "right".equals(s.currentDock());
    }

    static long currentDetailProbeGeneration() {
        return detailProbeGeneration;
    }

    static void setDetailAutoHidden(long generation, boolean hidden) {
        recordDetailAutoHidden(generation, hidden, SystemClock.elapsedRealtime());
    }

    static void recordDetailAutoHidden(long generation, boolean hidden, long sampledAtMs) {
        boolean changed;
        synchronized (HUD_PREFS_LOCK) {
            if (generation != fitGeneration) return;
            lastDetailSampleAtMs = Math.max(0L, sampledAtMs);
            if (!hidden) detailAutoSuppressed = false;
            else if (detailAutoSuppressed) return;
            changed = (detailAutoHidden != hidden);
            detailAutoHidden = hidden;
        }
        if (!changed || active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s != null) {
                s.refreshLeftCompanion();
                s.refreshShopOverlay();
                s.refreshRibbonContent();
            }
        });
    }

    static boolean expireStaleDetailAutoHidden(long nowMs) {
        synchronized (HUD_PREFS_LOCK) {
            if (!detailAutoHidden || lastDetailSampleAtMs <= 0L) return false;
            if (nowMs - lastDetailSampleAtMs <= AndroidOverlayGeometry.DETAIL_SAMPLE_STALE_MS) return false;
            detailAutoHidden = false;
            lastDetailSampleAtMs = 0L;
            detailProbeGeneration++;
            return true;
        }
    }

    static int resolveActiveMatchRound(BattleCaptureState.TelemetrySnapshot snap, int pendingRound) {
        if (snap == null) return pendingRound >= 1 && pendingRound <= 15 ? pendingRound : 0;
        if (snap.inMatch()) return snap.currentRound <= 15 ? snap.currentRound : 0;
        return snap == ocrStandby && RoundScanState.confirmedRound(snap.stateVersion) == pendingRound ? pendingRound : 0;
    }

    static boolean shouldShowPickingPlaceholder(boolean isKo, int shownBonds, boolean prepReadyBadgeShown, boolean seatReady, int deployedCount) {
        return !isKo && shownBonds <= 0 && !prepReadyBadgeShown && !seatReady && deployedCount <= 0;
    }

    static int resolveIntentBondCount(BattleCaptureState.BondStatus bs) {
        if (bs == null || bs.active || bs.threshold <= 1) return 0;
        if ("独行".equals(bs.name) || "调和".equals(bs.name) || "协防干员".equals(bs.name)) return 0;
        return bs.opCount > 0 && bs.opCount < bs.threshold ? bs.opCount : 0;
    }

    // 使用与 PC 相同的席位快照和槽位规则。异常快照不伪装成「差一人」。
    static List<BattleCaptureState.BondStatus> companionIntents(List<BattleCaptureState.BondStatus> bonds) {
        List<BattleCaptureState.BondStatus> candidates = new ArrayList<>();
        int active = 0;
        for (BattleCaptureState.BondStatus bs : bonds) {
            if (bs == null) continue;
            if (bs.active) {
                if (StrongholdEnemyCatalog.CORE_COVENANTS.contains(bs.name) || ++active >= 3) return Collections.emptyList();
            } else if (resolveIntentBondCount(bs) > 0) candidates.add(bs);
        }
        Collections.sort(candidates, (a, b) -> {
            if (a.opCount != b.opCount) return Integer.compare(b.opCount, a.opCount);
            if (a.threshold != b.threshold) return Integer.compare(b.threshold, a.threshold);
            if (a.stacks != b.stacks) return Integer.compare(b.stacks, a.stacks);
            return a.name.compareTo(b.name);
        });
        return candidates.subList(0, Math.min(candidates.size(), Math.min(2, 3 - active)));
    }

    static String companionBondLabel(BattleCaptureState.BondStatus bs) {
        String prefix = bs.name.length() > 2 ? bs.name.substring(0, 2) : bs.name;
        if (bs.active) return prefix + (bs.stacks > 0 ? bs.stacks + "层" : bs.opCount > 0 ? String.valueOf(bs.opCount) : "");
        int people = resolveIntentBondCount(bs);
        return people > 0 ? prefix + people + "/" + bs.threshold : "";
    }

    static List<BattleCaptureState.BondStatus> companionChips(List<BattleCaptureState.BondStatus> bonds, boolean prep, boolean ko) {
        if (bonds == null || (!prep && ko)) return Collections.emptyList();
        List<BattleCaptureState.BondStatus> chips = new ArrayList<>(3);
        for (BattleCaptureState.BondStatus b : bonds) {
            if (b != null && b.active) chips.add(b);
            if (chips.size() == 3) return chips;
        }
        if (!ko && (prep || chips.isEmpty())) {
            for (BattleCaptureState.BondStatus b : companionIntents(bonds)) {
                chips.add(b);
                if (!prep || chips.size() == 3) break;
            }
        }
        return chips;
    }

    static String normalizeHudDock(String raw) {
        if (raw == null) return "center";
        String v = raw.trim().toLowerCase(Locale.ROOT);
        if ("right".equals(v)) return "right";
        if ("left".equals(v)) return "left";
        return "center";
    }

    static String normalizeLeftCompanionMode(String raw) {
        if (raw == null) return "auto";
        String v = raw.trim().toLowerCase(Locale.ROOT);
        if ("bonds".equals(v)) return "bonds";
        if ("leak".equals(v)) return "leak";
        if ("dps".equals(v)) return "dps";
        if ("off".equals(v)) return "off";
        return "auto";
    }

    static String normalizeLeftCompanionStyle(String raw) {
        if (raw == null) return "minimal";
        String v = raw.trim().toLowerCase(Locale.ROOT);
        if ("frosted".equals(v)) return "frosted";
        return "minimal";
    }

    static String normalizeHudTheme(String raw) {
        if (raw == null) return "closure";
        String v = raw.trim().toLowerCase(Locale.ROOT);
        if ("protocol".equals(v)) return "protocol";
        if ("ursus".equals(v)) return "ursus";
        if ("endfield".equals(v)) return "endfield";
        return "closure";
    }

    static void migratePanelAlpha(SharedPreferences prefs) {
        if (prefs.getInt(PREF_ALPHA_INDEX, 0) != 0) {
            prefs.edit().putInt(PREF_ALPHA_INDEX, 0).apply();
        }
    }

    static String leftModeButtonLabel(String mode) {
        String m = normalizeLeftCompanionMode(mode);
        if ("bonds".equals(m)) return "左侧信息:盟约 ▾";
        if ("leak".equals(m)) return "左侧信息:漏兜 ▾";
        if ("dps".equals(m)) return "左侧信息:DPS ▾";
        if ("off".equals(m)) return "左侧信息:已关 ▾";
        return "左侧信息:随阶段 ▾";
    }

    static String resolveEffectiveLeftCompanionView(
        String leftMode, String phase, int currentRound, boolean hasMultiSeatData, boolean bossActive
    ) {
        String mode = normalizeLeftCompanionMode(leftMode);
        if ("off".equals(mode) || !hasMultiSeatData) return "off";
        String p = phase == null ? "" : phase.trim().toLowerCase(Locale.ROOT);
        if ("idle".equals(p) || "end".equals(p) || "result".equals(p) || "lobby".equals(p)) return "off";
        if (!"auto".equals(mode)) return mode;
        if (bossActive || currentRound >= 14 || "boss".equals(p) || "boss_wait".equals(p)) {
            return "dps";
        }
        if ("prep".equals(p) || "special_prep".equals(p) || "loading".equals(p)) {
            return "bonds";
        }
        if ("self".equals(p) || "battle".equals(p) || "battle_wait".equals(p) || "combat".equals(p)
                || "assist".equals(p) || "settle".equals(p)) {
            return "leak";
        }
        return currentRound >= 1 ? "bonds" : "off";
    }

    static boolean areAllPopulatedSeatsEliminated(List<BattleCaptureState.SeatLeakRow> seats) {
        if (seats == null || seats.isEmpty()) return false;
        boolean sawSeat = false;
        for (BattleCaptureState.SeatLeakRow row : seats) {
            if (row == null) continue;
            sawSeat = true;
            if (!row.eliminated && row.hp != 0) return false;
        }
        return sawSeat;
    }

    static List<BattleCaptureState.SeatLeakRow> sortCompanionSeatsToMatchNativeHud(
        List<BattleCaptureState.SeatLeakRow> seats, boolean koSinkSort
    ) {
        if (seats == null || seats.isEmpty()) return Collections.emptyList();
        List<BattleCaptureState.SeatLeakRow> copy = new ArrayList<>(seats.size());
        for (BattleCaptureState.SeatLeakRow row : seats) {
            if (row != null) copy.add(row);
        }
        Collections.sort(copy, new Comparator<BattleCaptureState.SeatLeakRow>() {
            @Override public int compare(BattleCaptureState.SeatLeakRow a, BattleCaptureState.SeatLeakRow b) {
                if (!koSinkSort) {
                    return Integer.compare(a.seat, b.seat);
                }
                boolean aKo = a.hp == 0;
                boolean bKo = b.hp == 0;
                if (aKo != bKo) return aKo ? 1 : -1;
                if (a.hp != b.hp) return Integer.compare(b.hp, a.hp);
                return Integer.compare(a.seat, b.seat);
            }
        });
        return copy;
    }

    static boolean isPopulatedSeat(BattleCaptureState.SeatLeakRow row) {
        if (row == null) return false;
        if (row.hp >= 0 || row.shopLevel > 0 || row.leaked > 0 || row.assisted > 0 || row.covered > 0
                || row.escaped > 0 || row.deployedCount > 0 || row.eliminated || row.gameState >= 0 || row.connState >= 1) {
            return true;
        }
        if (row.strategist != null && !row.strategist.isEmpty()) return true;
        if (row.bonds != null && !row.bonds.isEmpty()) return true;
        String name = row.name == null ? "" : row.name.trim();
        return !name.isEmpty() && !name.equals(row.seat + "P");
    }

    static List<BattleCaptureState.SeatLeakRow> filterPopulatedCompanionSeats(List<BattleCaptureState.SeatLeakRow> seats) {
        if (seats == null || seats.isEmpty()) return Collections.emptyList();
        List<BattleCaptureState.SeatLeakRow> populated = new ArrayList<>(seats.size());
        for (BattleCaptureState.SeatLeakRow row : seats) {
            if (isPopulatedSeat(row)) populated.add(row);
        }
        return populated.size() >= 2 ? populated : Collections.<BattleCaptureState.SeatLeakRow>emptyList();
    }

    static boolean hasMultiSeatTelemetry(BattleCaptureState.TelemetrySnapshot snap) {
        if (snap == null || !snap.vpnRunning) return false;
        int populated = 0;
        if (snap.cumulativeLeak != null && snap.cumulativeLeak.seats != null) {
            for (BattleCaptureState.SeatLeakRow row : snap.cumulativeLeak.seats) {
                if (isPopulatedSeat(row)) populated++;
            }
        }
        if (populated >= 2) return true;
        if (snap.boss != null && snap.boss.players != null) {
            int activeBossPlayers = 0;
            for (BattleCaptureState.BossPlayerRow bp : snap.boss.players) {
                if (bp != null && (bp.damage > 0 || (bp.name != null && !bp.name.trim().isEmpty() && !bp.name.trim().equals(bp.seat + "P")))) {
                    activeBossPlayers++;
                }
            }
            if (activeBossPlayers >= 2) return true;
        }
        return false;
    }

    static Set<String> detectClashingCoreCovenants(List<BattleCaptureState.SeatLeakRow> seats) {
        if (seats == null || seats.isEmpty()) return Collections.emptySet();
        Map<String, Integer> activeCoreCounts = new HashMap<>();
        for (BattleCaptureState.SeatLeakRow row : seats) {
            if (row == null || row.hp == 0 || row.bonds == null || row.bonds.isEmpty()) continue;
            Set<String> seenInSeat = new HashSet<>();
            for (BattleCaptureState.BondStatus bs : row.bonds) {
                if (bs == null || !bs.active || bs.name == null) continue;
                if (StrongholdEnemyCatalog.CORE_COVENANTS.contains(bs.name) && seenInSeat.add(bs.name)) {
                    Integer prev = activeCoreCounts.get(bs.name);
                    activeCoreCounts.put(bs.name, prev == null ? 1 : prev + 1);
                }
            }
        }
        Set<String> clashes = new LinkedHashSet<>();
        for (Map.Entry<String, Integer> entry : activeCoreCounts.entrySet()) {
            if (entry.getValue() != null && entry.getValue() >= 2) {
                clashes.add(entry.getKey());
            }
        }
        return clashes;
    }

    static String formatCompanionDamageCn(int value) {
        int safe = Math.max(0, value);
        if (safe >= 100_000_000) return String.format(Locale.US, "%.2f亿", safe / 100_000_000.0);
        if (safe >= 10_000) return String.format(Locale.US, "%.1f万", safe / 10_000.0);
        return String.valueOf(safe);
    }

    static void resetHudPrefsForTests() {
        synchronized (HUD_PREFS_LOCK) {
            hudPrefsLoaded = false;
            firstFrame.firstFrameConfirmed = firstFrame.skipped = false;
            calibration = new OverlayCalibrationState();
            shopHighlight = true;
            showLeftWhenCollapsed = showShopWhenCollapsed = true;
            visibility.resetAll();
            resetVisualFits();
            hudDock = "center";
            hudLeftMode = "auto";
            hudLeftStyle = "minimal";
            hudTheme = "closure";
            hudWidePanel = false;
            hudLegacyBall = false;
            hudKoSinkSort = false;
        }
    }

    private static void ensureHudPrefsLoaded(Context context) {
        if (context == null) return;
        synchronized (HUD_PREFS_LOCK) {
            if (hudPrefsLoaded) return;
            try {
                SharedPreferences sp = context.getSharedPreferences(PREFS, MODE_PRIVATE);
                migratePanelAlpha(sp);
                hudDock = normalizeHudDock(sp.getString(PREF_HUD_DOCK, "center"));
                hudLeftMode = normalizeLeftCompanionMode(sp.getString(PREF_HUD_LEFT_MODE, "auto"));
                hudLeftStyle = normalizeLeftCompanionStyle(sp.getString(PREF_HUD_LEFT_STYLE, "minimal"));
                hudTheme = normalizeHudTheme(sp.getString(PREF_HUD_THEME, "closure"));
                hudWidePanel = sp.getBoolean(PREF_HUD_WIDE_PANEL, false);
                hudLegacyBall = sp.getBoolean(PREF_HUD_LEGACY_BALL, false);
                showLeftWhenCollapsed = sp.getBoolean(PREF_SHOW_LEFT_COLLAPSED, true);
                showShopWhenCollapsed = sp.getBoolean(PREF_SHOW_SHOP_COLLAPSED, true);
                AndroidOverlayGeometry.OverlayCalibration legacy = new AndroidOverlayGeometry.OverlayCalibration(
                    sp.getInt(PREF_CAL_UI_SCALE, 100),
                    sp.getInt(PREF_CAL_LEFT_X, 0),
                    sp.getInt(PREF_CAL_LEFT_Y, 0),
                    sp.getInt(PREF_CAL_SHOP_X, 0),
                    sp.getInt(PREF_CAL_SHOP_Y, 0),
                    sp.getInt(PREF_CAL_SHOP_SCALE, 100),
                    sp.getInt(PREF_CAL_CUTOUT_MODE, -1)
                );
                boolean migrated = calibration.load(sp.getString(OverlayCalibrationState.PREF, null), legacy,
                        normalizeCutoutMarginPct(sp.getInt("cutoutMarginPct", -1)), sp.getBoolean(PREF_SHOP_LOCKED, false),
                        sp.getString(PREF_SHOP_BASE, null));
                firstFrame.firstFrameConfirmed = sp.getBoolean(PREF_FIRST_FRAME, false);
                if (migrated) saveCalibration(context);
                else confirmExistingCalibration(context);
                String savedTargets = sp.getString(PREF_SHOP_TARGETS_JSON, null);
                if (savedTargets != null && !savedTargets.isEmpty()) {
                    applyShopTargetsJsonSync(savedTargets);
                }
                // 顶栏可在抽屉关闭时切换，独立偏好比上次选牌快照更新。
                shopHighlight = sp.getBoolean("shopHighlight", shopHighlight);
                hudPrefsLoaded = true;
            } catch (Exception ignored) {}
        }
    }

    private static void savePrefString(Context context, String key, String value) {
        if (context == null) return;
        try {
            context.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(key, value).apply();
        } catch (RuntimeException ignored) {}
    }

    private static void savePrefBool(Context context, String key, boolean value) {
        if (context == null) return;
        try {
            context.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(key, value).apply();
        } catch (RuntimeException ignored) {}
    }

    private static void saveCalibration(Context context) {
        if (context == null) return;
        try {
            context.getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(OverlayCalibrationState.PREF, calibration.save()).apply();
            confirmExistingCalibration(context);
        } catch (Exception failure) { calibration.notice = "校准仅本次生效，保存失败"; }
    }

    private static void confirmExistingCalibration(Context context) {
        if (firstFrame.acceptLocks(calibration)) savePrefBool(context, PREF_FIRST_FRAME, true);
    }

    static void selectCalibrationScreen(Context context, OverlayCalibrationState.Screen screen) {
        synchronized (HUD_PREFS_LOCK) {
            try { if (calibration.select(screen)) saveCalibration(context); }
            catch (org.json.JSONException ignored) { calibration.notice = "无法切换校准环境"; }
        }
    }

    private static void prepareCalibration(Context context) {
        ensureHudPrefsLoaded(context);
        OverlayService service = active;
        if (context == null || (service != null && service.hudInitialized)) return;
        WindowManager wm = (WindowManager) context.getSystemService(WINDOW_SERVICE);
        if (wm != null) selectCalibrationScreen(context, readScreen(context, wm));
    }

    static String getHudPrefsJson(Context context) {
        prepareCalibration(context);
        try {
            JSONObject obj = new JSONObject();
            synchronized (HUD_PREFS_LOCK) {
                obj.put("shopHighlight", shopHighlight);
                obj.put(PREF_SHOW_LEFT_COLLAPSED, showLeftWhenCollapsed);
                obj.put(PREF_SHOW_SHOP_COLLAPSED, showShopWhenCollapsed);
                OverlayService service = active;
                calibration.writePrefs(obj, service != null && service.calibrationReady());
                PickLayer layer = service == null ? null : service.pickLayer;
                obj.put("manualPointPick", true);
                obj.put("calibrationPick", layer == null ? "" : layer.draft.left ? "left" : "shop");
                obj.put("dock", hudDock);
                obj.put("leftMode", hudLeftMode);
                obj.put("leftStyle", hudLeftStyle);
                obj.put("widePanel", hudWidePanel);
                obj.put("alphaIndex", 0);
                obj.put("alphaPct", 100);
                obj.put("legacyBall", service != null && service.matchHud.standbyAutoMinimized
                        ? !service.matchHud.standbyUserExpanded : hudLegacyBall);
                obj.put("theme", hudTheme);
            }
            OverlayService s = active;
            if (s != null) {
                obj.put("screenWidth", s.fullScreenWidth);
                obj.put("screenHeight", s.fullScreenHeight);
                obj.put("cutoutLeft", s.cutoutInsetLeft);
                obj.put("cutoutRight", s.cutoutInsetRight);
            }
            obj.put("targetCount", coreNames.size() + transitionNames.size() + holdNames.size() + equipNames.size() + covenantNames.size());
            return obj.toString();
        } catch (Exception ignored) {
            return "{\"leftPositionLocked\":false,\"calLeftScale\":100,\"canUndoLeft\":false,\"canUndoShop\":false,\"leftFitScale\":0,\"shopFitScale\":0,\"calibrationReady\":false,\"calibrationNotice\":\"\",\"shopHighlight\":true,\"showLeftWhenCollapsed\":true,\"showShopWhenCollapsed\":true,\"shopPositionLocked\":false,\"cutoutMarginPct\":-1,\"dock\":\"center\",\"leftMode\":\"auto\",\"leftStyle\":\"minimal\",\"widePanel\":false,\"alphaIndex\":0,\"alphaPct\":100,\"legacyBall\":false,\"theme\":\"closure\"}";
        }
    }

    static void setShowLeftWhenCollapsed(Context context, boolean enabled) {
        synchronized (HUD_PREFS_LOCK) {
            ensureHudPrefsLoaded(context);
            if (showLeftWhenCollapsed == enabled) return;
            showLeftWhenCollapsed = enabled;
            savePrefBool(context, PREF_SHOW_LEFT_COLLAPSED, enabled);
        }
        refreshCollapsedPreference(true);
    }

    static void setShowShopWhenCollapsed(Context context, boolean enabled) {
        synchronized (HUD_PREFS_LOCK) {
            ensureHudPrefsLoaded(context);
            if (showShopWhenCollapsed == enabled) return;
            showShopWhenCollapsed = enabled;
            savePrefBool(context, PREF_SHOW_SHOP_COLLAPSED, enabled);
        }
        refreshCollapsedPreference(false);
    }

    private static void refreshCollapsedPreference(boolean left) {
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            if (s.hudInitialized && s.isCurrentlyInBallMode()) {
                if (left) s.refreshLeftCompanion();
                else s.refreshShopOverlay();
                if (left ? showLeftWhenCollapsed : showShopWhenCollapsed) PrtsOcclusionAccessibilityService.onHudReady(true);
            }
            s.notifyWebHudPrefsChanged();
        });
    }

    static void setRibbonDockFromBridge(Context context, String dock) {
        ensureHudPrefsLoaded(context);
        final String normalized = normalizeHudDock(dock);
        synchronized (HUD_PREFS_LOCK) {
            hudDock = normalized;
        }
        savePrefString(context, PREF_HUD_DOCK, normalized);
        mainHandler().post(() -> {
            if (active != null) {
                active.dismissLeftModeMenu();
                active.updateRibbonPositionAndTheme();
                active.notifyWebHudPrefsChanged();
            }
        });
    }

    static void setLeftCompanionModeFromBridge(Context context, String mode) {
        ensureHudPrefsLoaded(context);
        final String normalized = normalizeLeftCompanionMode(mode);
        final boolean changed;
        synchronized (HUD_PREFS_LOCK) {
            changed = !normalized.equals(hudLeftMode);
            hudLeftMode = normalized;
        }
        savePrefString(context, PREF_HUD_LEFT_MODE, normalized);
        mainHandler().post(() -> {
            if (active != null) {
                if (changed) active.matchHud.detailQuickHidden = false;
                detailAutoHidden = false;
                detailAutoSuppressed = false;
                active.dismissLeftModeMenu();
                active.refreshStripAndBallContent();
                active.notifyWebHudPrefsChanged();
            }
        });
    }

    static void setLeftCompanionStyleFromBridge(Context context, String style) {
        ensureHudPrefsLoaded(context);
        final String normalized = normalizeLeftCompanionStyle(style);
        synchronized (HUD_PREFS_LOCK) {
            hudLeftStyle = normalized;
        }
        savePrefString(context, PREF_HUD_LEFT_STYLE, normalized);
        mainHandler().post(() -> {
            if (active != null) {
                active.refreshLeftCompanion();
                active.notifyWebHudPrefsChanged();
            }
        });
    }

    static void setHudThemeFromBridge(Context context, String theme) {
        ensureHudPrefsLoaded(context);
        final String normalized = normalizeHudTheme(theme);
        synchronized (HUD_PREFS_LOCK) {
            hudTheme = normalized;
        }
        savePrefString(context, PREF_HUD_THEME, normalized);
        mainHandler().post(() -> {
            if (active != null) {
                active.applyThemeAcrossAllViews();
            }
        });
    }

    static void setHudFontScaleFromBridge(String scale) {
        int size = "xl".equals(scale) ? 13 : "lg".equals(scale) ? 12 : 11;
        mainHandler().post(() -> {
            if (hudAlertFontDp == size) return;
            hudAlertFontDp = size;
            if (active != null) {
                active.ribbonCard.dismiss();
                active.refreshRibbonContent();
            }
        });
    }

    static boolean toggleWidePanelFromBridge(Context context) {
        ensureHudPrefsLoaded(context);
        final boolean nextWide;
        synchronized (HUD_PREFS_LOCK) {
            hudWidePanel = !hudWidePanel;
            nextWide = hudWidePanel;
        }
        savePrefBool(context, PREF_HUD_WIDE_PANEL, nextWide);
        mainHandler().post(() -> {
            if (active != null) {
                active.applyPanelSizeLayout();
                active.notifyWebHudPrefsChanged();
            }
        });
        return nextWide;
    }

    static int cyclePanelAlphaFromBridge(Context context) {
        ensureHudPrefsLoaded(context);
        return 100;
    }

    static boolean toggleLegacyBallFromBridge(Context context) {
        ensureHudPrefsLoaded(context);
        OverlayService service = active;
        boolean standby = service != null && service.matchHud.standbyAutoMinimized;
        final boolean nextLegacy;
        synchronized (HUD_PREFS_LOCK) {
            nextLegacy = standby ? service.matchHud.standbyUserExpanded : !hudLegacyBall;
            if (!standby) hudLegacyBall = nextLegacy;
        }
        mainHandler().post(() -> {
            if (service == null || service != active || standby != service.matchHud.standbyAutoMinimized) return;
            if (nextLegacy) service.minimizeToBall();
            else service.expandRibbonFromBall();
        });
        return nextLegacy;
    }

    static void collapseDrawerFromBridge() {
        mainHandler().post(() -> {
            if (active != null) active.collapseDrawer();
        });
    }

    // ===== 既有静态入口（100% 保持签名与既有单测零破坏） =====

    static void installProcessCrashGuard() {
        if (crashGuardInstalled) return;
        crashGuardInstalled = true;
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            // 无论发生任何致命异常，先毫秒级关闭 VPN TUN，确保《明日方舟》立即切回系统直连不断网
            try { StrongholdVpnService.emergencyCloseStatic(); } catch (Throwable ignored) {}
            if (prev != null) prev.uncaughtException(thread, error);
        });
    }

    static void stopActive() {
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s != null) s.exitHudOrStop();
        });
    }
    private void exitHudOrStop() {
        if (disposed) return;
        if (hostOnly && LanHostServer.isEnabled()) {
            // 仅副屏保活模式下不被普通「关闭悬浮助手」误杀，需通过通知栏或副屏开关显式关闭
            return;
        }
        if (!hostOnly && LanHostServer.isEnabled() && !StrongholdVpnService.isRunning()) {
            disposeHudChromeOnly();
            hostOnly = true;
            updateForegroundNotification();
            return;
        }
        dispose();
        stopSelf();
    }
    static void minimizeToBallFromBridge() {
        mainHandler().post(() -> {
            if (active != null && active.hudInitialized && !active.hostOnly) {
                active.minimizeToBall();
            }
        });
    }
    static void clearStaleCaptureHide() {
        mainHandler().post(() -> {
            if (active != null && active.hiddenForCapture) {
                active.restoreHudAfterCapture(false);
            }
        });
    }
    static void hideForScan() { mainHandler().post(() -> { if (active != null) active.hideAllHudForCapture(); }); }
    static void showAfterScan() { mainHandler().post(() -> { if (active != null) active.restoreHudAfterCapture(true); }); }
    static boolean isExpanded() { return active != null && active.expanded; }
    static boolean isServiceRunning() { return active != null; }
    static boolean isHudRunning() { return active != null && active.hudInitialized && !active.hostOnly; }
    static void releaseHostKeepalive() {
        mainHandler().post(() -> {
            if (active != null && active.hostOnly && !LanHostServer.isEnabled()) active.stopSelf();
        });
    }
    static int getCurrentRound() { return pendingRound; }
    static void hideForRound() { mainHandler().post(() -> { if (active != null) active.hideAllHudForCapture(); }); }

    private long finishHiddenUntil;
    static void notifyRoundFinish() {
        OverlayService service = active;
        if (service == null) return;
        mainHandler().post(() -> {
            if (active != service) return;
            service.finishHiddenUntil = SystemClock.elapsedRealtime() + 1250;
            service.detachShopOverlay();
            mainHandler().postDelayed(() -> {
                if (active != service) return;
                service.refreshShopOverlay();
            }, 1250);
        });
    }

    static void notifyObservedRound(final int round) {
        mainHandler().post(() -> {
            if (applyObservedRound(round) && active != null) active.refreshRoundChrome();
        });
    }

    static boolean applyObservedRound(int round) {
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        if (round < 1 || round > 15 || snap == null) return false;
        boolean protocol = snap.inMatch();
        if (!protocol && resolveActiveMatchRound(snap, round) == 0) return false;
        if (active != null) active.stripManualStepped = false;
        pendingRound = round;
        // 协议回合先于完整快照到达。仅无局内快照时由 OCR 通知刷新顶栏和球。
        return !protocol;
    }

    /** 仅当展开面板与用户框选的回合归一化区域真正重叠时才暂停回合 OCR，避免右侧抽屉阻断左侧回合识别。 */
    static boolean overlapsNormalizedRect(double[] region) {
        OverlayService s = active;
        if (s == null || !s.expanded || s.panelParams == null || region == null || region.length < 4 || s.fullScreenWidth <= 0 || s.fullScreenHeight <= 0) {
            return false;
        }
        double pLeft = (double) (s.screenInsetLeft + s.panelParams.x) / s.fullScreenWidth;
        double pTop = (double) s.panelParams.y / s.fullScreenHeight;
        double pRight = (double) (s.screenInsetLeft + s.panelParams.x + s.panelParams.width) / s.fullScreenWidth;
        double pBottom = (double) (s.panelParams.y + s.panelParams.height) / s.fullScreenHeight;
        return pLeft < region[2] && pRight > region[0] && pTop < region[3] && pBottom > region[1];
    }

    static void updateStripFromBridge(final int round, final String headline, final String detail) {
        updateStripFromBridge(round, 0, headline, "", detail);
    }

    static void updateStripFromBridge(final int round, final int tier, final String headline, final String grabHint, final String detail) {
        updateStripV2(round, tier, tier, headline, grabHint, "", "", detail);
    }

    static void setManualRoundFromBridge(boolean manual) {
        mainHandler().post(() -> {
            if (active != null) active.stripManualStepped = manual;
        });
    }

    static boolean staleStripRound(int round, int current, boolean manual, boolean following, boolean justExpanded) {
        return round >= 1 && round < current && !manual && (following || (round == 1 && justExpanded));
    }

    static boolean isCompHeadlineChanged(String incomingHeadline, String currentHeadline) {
        String next = incomingHeadline == null ? "" : incomingHeadline.trim();
        if (next.isEmpty()) return false;
        String cur = currentHeadline == null ? "" : currentHeadline.trim();
        return !next.equals(cur);
    }

    /** 解析应落地的回合号：同阵容过期包返回 -1 整包丢弃；切换了新阵容时保持回合不倒退但放行新标题与文案更新。 */
    static int resolveStripRound(
        int round, int current, boolean manual, boolean following, boolean justExpanded,
        String incomingHeadline, String currentHeadline
    ) {
        if (staleStripRound(round, current, manual, following, justExpanded)) {
            if (!isCompHeadlineChanged(incomingHeadline, currentHeadline)) {
                return -1;
            }
            return (current >= 1 && current <= 15) ? current : ((round >= 1 && round <= 15) ? round : current);
        }
        return (round >= 1 && round <= 15) ? round : current;
    }

    static int getPendingTierForTests() { return pendingTier; }
    static int getPendingPrevTierForTests() { return pendingPrevTier; }
    static String getPendingHeadlineForTests() { return pendingHeadline; }
    static String getPendingGrabHintForTests() { return pendingGrabHint; }
    static String getPendingProgressForTests() { return pendingProgress; }
    static String getPendingBanWarningForTests() { return pendingBanWarning; }
    static String getPendingDetailForTests() { return pendingDetail; }

    static boolean applyPendingStripUpdate(
        int round, int tier, int prevTier, String headline,
        String grabHint, String progressText, String banWarning,
        String detail,
        boolean manual, boolean following, boolean justExpanded
    ) {
        if (headline != null && headline.trim().isEmpty() && tier == 0) {
            pendingSummary = null;
            pendingHeadline = pendingGrabHint = pendingProgress = pendingBanWarning = pendingDetail = "";
            pendingTier = pendingPrevTier = 0;
            pendingRound = resolveActiveMatchRound(liveTelemetry, 0);
            return true;
        }
        boolean isStale = staleStripRound(round, pendingRound, manual, following, justExpanded);
        int resolvedRound = resolveStripRound(
            round, pendingRound, manual, following, justExpanded, headline, pendingHeadline
        );
        if (resolvedRound < 0) return false;
        if (resolvedRound >= 1 && resolvedRound <= 15) pendingRound = resolvedRound;
        boolean staleHeadlineOnlySwitch = isStale && isCompHeadlineChanged(headline, pendingHeadline);
        if (headline != null) pendingHeadline = headline.trim();
        if (pendingSummary != null && !pendingSummary.compTitle.equals(pendingHeadline)) pendingSummary = null;
        if (staleHeadlineOnlySwitch) {
            return true;
        }
        if (tier >= 1 && tier <= 6) pendingTier = tier;
        if (prevTier >= 0 && prevTier <= 6) pendingPrevTier = prevTier;
        if (grabHint != null) pendingGrabHint = grabHint.trim();
        if (progressText != null) pendingProgress = progressText.trim();
        if (banWarning != null) pendingBanWarning = banWarning.trim();
        if (detail != null) pendingDetail = cleanDerivedPrefix(detail);
        return true;
    }

    static void setRibbonSummary(RibbonSummary summary) {
        mainHandler().post(() -> {
            pendingSummary = summary;
            if (active != null) {
                active.ribbonCard.dismiss();
                active.refreshRibbonContent();
            }
        });
    }

    static void updateStripV2(
        final int round, final int tier, final int prevTier, final String headline,
        final String grabHint, final String progressText, final String banWarning,
        final String detail
    ) {
        mainHandler().post(() -> {
            boolean manual = active != null && active.stripManualStepped;
            boolean following = RoundScanState.is("scanning")
                || (liveTelemetry != null && liveTelemetry.vpnRunning && liveTelemetry.currentRound > 1);
            boolean justExpanded = lastExpandElapsedMs > 0L
                && SystemClock.elapsedRealtime() - lastExpandElapsedMs < 1800L;
            if (applyPendingStripUpdate(
                round, tier, prevTier, headline, grabHint, progressText,
                banWarning, detail, manual, following, justExpanded
            )) {
                if (active != null) active.refreshStripAndBallContent();
            }
        });
    }

    static void updateTelemetrySnapshot(BattleCaptureState.OverlayFrame frame, boolean urgent) {
        boolean immediate = urgent || !frame.inMatch();
        synchronized (frames) {
            // 抢发帧在观察前即作废旧快照，包括刚通过节流票据检查的回调。
            if (immediate) minDisplayVersion = frame.stateVersion;
            frames.observe(frame);
        }
        MainHolder.TELEMETRY_THROTTLE.submit(BattleCaptureState::buildTelemetrySnapshot, immediate);
    }

    static void applyTelemetrySnapshotOnMain(final BattleCaptureState.TelemetrySnapshot incoming) {
        BattleCaptureState.TelemetrySnapshot previous = liveTelemetry;
        BattleCaptureState.TelemetrySnapshot snap;
        synchronized (frames) {
            if (incoming != null && incoming.stateVersion < minDisplayVersion) return;
            if (incoming != null) minDisplayVersion = incoming.stateVersion;
            frames.observe(incoming);
            snap = frames.forDisplay(incoming);
            // standby() 会抹平停抓、断流和终局，只允许尚无协议对局的空闲态使用回合 OCR。
            ocrStandby = incoming != null && incoming.currentRound == 0 && incoming.matchId == 0
                    && "idle".equals(incoming.phase) && incoming.presence == BattleCaptureState.OverlayPresence.NORMAL ? snap : null;
            liveTelemetry = snap;
        }
        boolean interrupted = previous != null && previous.vpnRunning && (snap == null || !snap.vpnRunning
                || snap.currentRound < previous.currentRound);
        if (interrupted) resetVisualFits();
        if (snap == null || !snap.inMatch()) {
            // 主应用可先识别再切到浮窗，同回合不会重发通知。
            pendingRound = ocrStandby == null ? 0 : RoundScanState.confirmedRound(ocrStandby.stateVersion);
            pendingTier = pendingPrevTier = 0;
            pendingGrabHint = pendingProgress = pendingBanWarning = pendingDetail = "";
            if (active != null) {
                if (incoming != null && incoming.confirmedExit()) active.dismissedRoundKey = null;
                active.removeFlyingBar();
                active.finishHiddenUntil = 0L;
                if (active.leftCompanionView != null) active.leftCompanionView.removeAllViews();
            }
        }
        if (active != null) active.lastSyncedCaptureVersion = snap == null ? -1L : snap.stateVersion;
        boolean roundChanged = snap == null || previous == null || snap.currentRound != previous.currentRound;
        if (roundChanged && active != null) active.stripManualStepped = false;
        if (active != null) {
            String nextPhaseKey = snap == null ? "" : (snap.currentRound + "|" + (snap.phase == null ? "" : snap.phase));
            int slots = currentShopSlots();
            boolean slotsChanged = slots != active.lastProbeSlots;
            active.lastProbeSlots = slots;
            if (!nextPhaseKey.equals(active.lastCompanionPhaseKey)) {
                interruptVisualSampling();
                shopVisibility.reset();
                active.lastCompanionPhaseKey = nextPhaseKey;
            } else if (slotsChanged || (previous != null && snap != null && previous.selfShopGoods.isEmpty() != snap.selfShopGoods.isEmpty())) {
                interruptVisualSampling();
            }
            if (slotsChanged && active.pickLayer != null) active.pickLayer.updatePrompt();
        }
        if (snap != null && snap.currentRound >= 1 && snap.currentRound <= 15 && roundChanged) {
            pendingRound = snap.currentRound;
        }
        if (active != null) {
            boolean wasBall = active.hudInitialized && active.isCurrentlyInBallMode();
            active.matchHud.observe(incoming, snap != null && snap.inMatch(), active.expanded,
                    active.leftMenuOpen, active.pickLayer != null);
            if (PrtsOcclusionAccessibilityService.isActive()) {
                // standby() 已抹去疑似断线标记。抽屉暂时阻止采样，不代表已经离局。
                boolean suspect = incoming != null && incoming.presence == BattleCaptureState.OverlayPresence.SUSPECT;
                if (active.calibrationReady() && active.pickLayer == null) {
                    PrtsOcclusionAccessibilityService.onProtocol(suspect ? incoming : snap, active.hasMatchedShopTargets());
                }
            }
            if (active.pickLayer != null && active.pickLayer.fromConfirmation
                    && (interrupted || !frames.live(snap) || "end".equals(snap.phase))) {
                active.endCalibration("对局已结束，取点已取消");
            }
            if (active.hudInitialized && wasBall != active.isCurrentlyInBallMode() && active.pickLayer == null) {
                active.attachCollapsedHudViews();
                active.updateForegroundNotification();
                active.notifyWebHudPrefsChanged();
            } else if (active.hudInitialized) active.refreshStripAndBallContent();
        }
    }

    static String cleanDerivedPrefix(String raw) {
        if (raw == null) return "";
        String s = raw.trim().replaceAll("(?:【推导】|\\[推导\\]|（推导）|\\(推导\\))\\s*", "");
        if (s.startsWith("推导：") || s.startsWith("推导:")) s = s.substring(3);
        return s.trim();
    }

    static void enterStripFromBridge(final boolean locked) {
        mainHandler().post(() -> { if (active != null) active.enterStrip(locked); });
    }

    static void setPanelFocusableFromBridge(WebView source, boolean focusable) {
        if (active != null && active.web == source) active.setPanelFocusable(focusable);
    }

    // ===== 绘图与尺寸辅助 =====

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private static int withAlpha(int color, int alpha0To255) {
        return (color & 0x00ffffff) | ((alpha0To255 & 0xff) << 24);
    }

    private static Typeface prtsSans(boolean bold) {
        return Typeface.create("sans-serif", bold ? Typeface.BOLD : Typeface.NORMAL);
    }

    private static Typeface prtsNumeric(boolean bold) {
        return Typeface.create("sans-serif-condensed", bold ? Typeface.BOLD : Typeface.NORMAL);
    }

    private GradientDrawable background(int color, int radiusDp, int strokeColor) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radiusDp));
        shape.setStroke(dp(1), strokeColor);
        return shape;
    }

    /** 为顶栏胶囊应用背景并显式重设内边距，绝不使用 InsetDrawable 避免系统覆写左右 padding 为 0。 */
    private void applyRibbonPill(View view, int color, int radiusDp, int strokeColor, int padHdp) {
        view.setBackground(background(color, radiusDp, strokeColor));
        view.setPadding(dp(padHdp), 0, dp(padHdp), 0);
    }

    private GradientDrawable gradientFadeBackground(int[] colors, int radiusDp, int strokeColor) {
        GradientDrawable shape = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, colors);
        shape.setCornerRadius(dp(radiusDp));
        if (strokeColor != 0) {
            shape.setStroke(dp(1), strokeColor);
        }
        return shape;
    }

    private HudThemePalette currentPalette() {
        synchronized (HUD_PREFS_LOCK) {
            return paletteFor(hudTheme);
        }
    }

    private String currentDock() {
        synchronized (HUD_PREFS_LOCK) { return hudDock; }
    }

    private String currentLeftMode() {
        synchronized (HUD_PREFS_LOCK) { return hudLeftMode; }
    }

    private String currentLeftStyle() {
        synchronized (HUD_PREFS_LOCK) { return hudLeftStyle; }
    }

    private boolean isWidePanel() {
        synchronized (HUD_PREFS_LOCK) { return hudWidePanel; }
    }

    private boolean isLegacyBallEnabled() {
        synchronized (HUD_PREFS_LOCK) { return hudLegacyBall; }
    }

    private boolean isKoSinkSortEnabled() {
        synchronized (HUD_PREFS_LOCK) { return hudKoSinkSort; }
    }

    // ===== Service 生命周期 =====

    private boolean updateAvailable;
    private final Runnable updateIndicator = () -> {
        boolean next = HotUpdateManager.getInstance(this).hasUpdate();
        if (updateAvailable == next) return;
        updateAvailable = next;
        if (shouldShowFloatingChrome()) refreshRibbonContent();
    };

    @Override public void onCreate() {
        super.onCreate();
        installProcessCrashGuard();
        active = this;
        HotUpdateManager.getInstance(this).listen(updateIndicator);
        updateIndicator.run();
        EnemyPortraitAtlas.preloadAsync(this);
        manager = (WindowManager) getSystemService(WINDOW_SERVICE);
        displayManager = (DisplayManager) getSystemService(DISPLAY_SERVICE);
        if (displayManager != null && !displayListenerRegistered) {
            try {
                displayManager.registerDisplayListener(displayListener, mainHandler());
                displayListenerRegistered = true;
            } catch (RuntimeException ignored) {}
        }
        ensureHudPrefsLoaded(this);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "STOP".equals(intent.getAction())) {
            endCalibration("");
            if (hostOnly) {
                LanHostServer.setEnabled(this, false);
                stopSelf();
            } else if (LanHostServer.isEnabled() && !StrongholdVpnService.isRunning()) {
                disposeHudChromeOnly();
                hostOnly = true;
                updateForegroundNotification();
            } else {
                stopSelf();
            }
            return START_NOT_STICKY;
        }
        if (intent != null && HOST_KEEPALIVE.equals(intent.getAction())) {
            hostOnly = !hudInitialized;
            updateForegroundNotification();
            if (!LanHostServer.isEnabled() && hostOnly) stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && "UNLOCK_STRIP".equals(intent.getAction())) {
            if (stripLocked) setStripLocked(false);
            return START_NOT_STICKY;
        }
        if (!Settings.canDrawOverlays(this)) {
            try { updateForegroundNotification(); } catch (RuntimeException ignored) {}
            foregroundPromoted = false;
            stopForeground(STOP_FOREGROUND_REMOVE);
            Toast.makeText(this, "未获得「显示在其他应用上层」悬浮窗权限，请先在首页授权开启", Toast.LENGTH_LONG).show();
            stopSelf();
            return START_NOT_STICKY;
        }
        hostOnly = false;
        hiddenForCapture = false;
        ensureHudPrefsLoaded(this);
        updateForegroundNotification();
        applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
        if (!hudInitialized) {
            OVERLAY_WINDOWS.sweepAll(windowHost, true);
            firstFrame.skipped = false;
            hudInitialized = true;
            measureScreen();
            ribbonMinimizedToBall = false;
            portraitBallCollapsed = !isLandscapeScreen();
            synchronized (HUD_PREFS_LOCK) { hudLegacyBall = false; }
            createRibbon();
            createBall();
        } else {
            measureScreen();
            if (!isLandscapeScreen()) portraitBallCollapsed = true;
        }
        syncChromeVisibility();
        return START_NOT_STICKY;
    }

    private void updateForegroundNotification() {
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.overlay_channel), NotificationManager.IMPORTANCE_LOW));
        PendingIntent home = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, OverlayService.class).setAction("STOP"), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.overlay_title))
            .setContentText(hostOnly
                ? "无线网页副屏主机运行中"
                : stripLocked
                    ? "顶边丝带已锁定穿透 · 点下方可解锁"
                    : isCurrentlyInBallMode()
                        ? "迷你悬浮球运行中 · 单击展开顶栏"
                        : "顶栏丝带与左侧伴生条已就绪 · 点「收球」可缩为悬浮球")
            .setSmallIcon(R.drawable.ic_notification)
            .setOngoing(true)
            .setContentIntent(home);
        if (stripLocked) {
            PendingIntent unlock = PendingIntent.getService(this, 2, new Intent(this, OverlayService.class).setAction("UNLOCK_STRIP"), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            builder.addAction(new Notification.Action.Builder(R.drawable.ic_notification, "解锁丝带", unlock).build());
        }
        builder.addAction(new Notification.Action.Builder(R.drawable.ic_notification,
            hostOnly ? "关闭无线网页副屏" : (isLiteTelemetryMode() ? "关闭悬浮战报仪" : "关闭悬浮助手"), stop).build());
        Notification notification = builder.build();
        if (foregroundPromoted) {
            try {
                notifications.notify(1, notification);
            } catch (RuntimeException ignored) {}
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(1, notification);
            foregroundPromoted = true;
        } catch (RuntimeException ignored) {
            stopSelf();
        }
    }

    @SuppressWarnings("deprecation")
    private static OverlayCalibrationState.Screen readScreen(Context context, WindowManager manager) {
        int measuredW = 0, measuredH = 0;
        int cutLeft = 0, cutRight = 0, cutTop = 0, cutBottom = 0;
        // Prefer WindowMetrics on API 30+ so foldables, split-screen, and freeform windows report exact bounds + cutouts
        if (Build.VERSION.SDK_INT >= 30 && manager != null) {
            try {
                android.view.WindowMetrics metrics = manager.getCurrentWindowMetrics();
                measuredW = metrics.getBounds().width();
                measuredH = metrics.getBounds().height();
                android.graphics.Insets cutout = metrics.getWindowInsets().getInsetsIgnoringVisibility(WindowInsets.Type.displayCutout());
                cutLeft = Math.max(0, cutout.left);
                cutRight = Math.max(0, cutout.right);
                cutTop = Math.max(0, cutout.top);
                cutBottom = Math.max(0, cutout.bottom);
            } catch (RuntimeException ignored) {}
        }
        if (measuredW <= 0 || measuredH <= 0) {
            Display display = null;
            if (manager != null) {
                try { display = manager.getDefaultDisplay(); } catch (RuntimeException ignored) {}
            }
            if (display != null) {
                Point real = new Point();
                display.getRealSize(real);
                measuredW = real.x;
                measuredH = real.y;
                if (Build.VERSION.SDK_INT >= 29) {
                    try {
                        DisplayCutout cutout = display.getCutout();
                        if (cutout != null) {
                            cutLeft = Math.max(0, cutout.getSafeInsetLeft());
                            cutRight = Math.max(0, cutout.getSafeInsetRight());
                            cutTop = Math.max(0, cutout.getSafeInsetTop());
                            cutBottom = Math.max(0, cutout.getSafeInsetBottom());
                        }
                    } catch (RuntimeException ignored) {}
                }
            }
        }
        int rotation = -1;
        try { if (manager != null) rotation = manager.getDefaultDisplay().getRotation(); } catch (RuntimeException ignored) {}
        return new OverlayCalibrationState.Screen(measuredW, measuredH, cutLeft, cutRight, cutTop, cutBottom, rotation,
                context.getResources().getDisplayMetrics().density);
    }

    private boolean measureScreen() {
        OverlayCalibrationState.Screen screen = readScreen(this, manager);
        boolean interactive = false;
        try { interactive = manager.getDefaultDisplay().getState() == Display.STATE_ON && unlockedDisplay(); }
        catch (RuntimeException ignored) {}
        boolean changed = !screen.sameLayout(measuredScreen) || displayInteractive != interactive;
        displayInteractive = interactive;
        if (changed) {
            PrtsOcclusionAccessibilityService.reset();
            removeFirstFrameBar();
            guideRows = guideSlots = 0;
            if (pickLayer != null) endCalibration("屏幕已变化，校准已取消");
            synchronized (HUD_PREFS_LOCK) {
                measuredScreen = screen;
                fullScreenWidth = screen.w > 0 ? screen.w : dp(240);
                fullScreenHeight = screen.h > 0 ? screen.h : dp(200);
                cutoutInsetLeft = screen.left;
                cutoutInsetRight = screen.right;
                resetVisualFits();
                hudGesture = false;
                selectCalibrationScreen(this, screen);
            }
        }
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        int resStatusBar = resId > 0 ? getResources().getDimensionPixelSize(resId) : dp(28);
        statusBarInsetTop = Math.max(screen.top, resStatusBar);
        screenInsetLeft = cutoutInsetLeft;
        usableWidth = Math.max(dp(240), fullScreenWidth - cutoutInsetLeft - cutoutInsetRight);
        usableHeight = Math.max(dp(200), isLandscapeScreen() ? fullScreenHeight : Math.max(dp(200), fullScreenHeight - statusBarInsetTop));
        return changed;
    }

    private AndroidOverlayGeometry.ShopLayout resolvedLayout(boolean left) {
        synchronized (HUD_PREFS_LOCK) {
            return (left ? calibration.left : calibration.shop).resolve(fullScreenWidth, fullScreenHeight,
                    cutoutInsetLeft, cutoutInsetRight, calibration.margin, getResources().getDisplayMetrics().density, calibration.cal);
        }
    }

    private static void applyFullscreenCutoutMode(WindowManager.LayoutParams lp) {
        lp.flags |= WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
        if (Build.VERSION.SDK_INT >= 30) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            lp.setFitInsetsTypes(0);
        } else if (Build.VERSION.SDK_INT >= 28) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
    }

    private WindowManager.LayoutParams params(int width, int height, boolean focusable, boolean touchable) {
        int winFlags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | (focusable ? 0 : WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
            | (touchable ? 0 : WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE);
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, winFlags, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.LEFT;
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        return lp;
    }

    private boolean isLiteTelemetryMode() {
        try {
            return getPackageName().contains("telemetry") || !getResources().getBoolean(R.bool.covenant_scan_enabled);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    // ===== Layer 1: 顶栏 =====

    private void createRibbon() {
        final int itemH = dp(24);
        ribbonView = new LinearLayout(this) {
            @Override public boolean dispatchTouchEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    PrtsOcclusionAccessibilityService.onGameTouch();
                    return true;
                }
                return super.dispatchTouchEvent(event);
            }
        };
        ribbonView.setOrientation(LinearLayout.HORIZONTAL);
        ribbonView.setGravity(Gravity.CENTER_VERTICAL);
        ribbonView.setPadding(dp(6), dp(3), dp(6), dp(3));
        ribbonView.setElevation(dp(6));
        bindRibbonButton(ribbonView, this::toggleDrawer);
        if (Build.VERSION.SDK_INT >= 29) {
            ribbonView.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or2, ob) -> {
                int w = r - l, h = b - t;
                if (w > 0 && h > 0) {
                    try {
                        v.setSystemGestureExclusionRects(Collections.singletonList(new Rect(0, 0, w, h)));
                    } catch (RuntimeException ignored) {}
                }
            });
        }

        // 1. [PRTS] / [LITE] 品牌胶囊
        ribbonBrandView = new TextView(this);
        ribbonBrandView.setText(isLiteTelemetryMode() ? "LITE" : "PRTS");
        ribbonBrandView.setTextSize(10f);
        ribbonBrandView.setTypeface(prtsNumeric(true));
        ribbonBrandView.setGravity(Gravity.CENTER);
        ribbonBrandView.setIncludeFontPadding(false);
        ribbonBrandView.setMinWidth(dp(38));
        ribbonBrandView.setPadding(dp(7), 0, dp(7), 0);
        ribbonBrandView.setSingleLine(true);
        bindRibbonButton(ribbonBrandView, this::toggleDrawer);
        ribbonView.addView(ribbonBrandView, new LinearLayout.LayoutParams(-2, itemH));

        // 2. 回合信息与抓包入口
        ribbonRoundBox = new LinearLayout(this);
        ribbonRoundBox.setOrientation(LinearLayout.HORIZONTAL);
        ribbonRoundBox.setGravity(Gravity.CENTER);
        ribbonRoundBox.setPadding(dp(7), 0, dp(7), 0);
        LinearLayout.LayoutParams rBoxLp = new LinearLayout.LayoutParams(-2, itemH);
        rBoxLp.leftMargin = dp(5);

        ribbonRoundText = new TextView(this);
        ribbonRoundText.setTextSize(10.5f);
        ribbonRoundText.setTypeface(prtsNumeric(true));
        ribbonRoundText.setFontFeatureSettings("tnum");
        ribbonRoundText.setGravity(Gravity.CENTER);
        ribbonRoundText.setIncludeFontPadding(false);
        ribbonRoundText.setSingleLine(true);
        ribbonRoundBox.addView(ribbonRoundText, new LinearLayout.LayoutParams(-2, -2));

        bindRibbonButton(ribbonRoundBox, () -> {
            if (!BattleCaptureState.isRunning()) {
                if (StrongholdVpnService.blockExternalVpn(this)) {
                    Toast.makeText(this, StrongholdVpnService.VPN_CONFLICT, Toast.LENGTH_LONG).show();
                    if (!expanded) expand();
                    return;
                }
                try {
                    startActivity(new Intent(this, VpnPermissionActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
                } catch (RuntimeException error) {
                    BattleCaptureState.setStatus(false, "error", "无法直接拉起抓包授权，请切回本应用主页开启抓包或授予「后台弹出界面」权限");
                    Toast.makeText(this, "无法直接拉起抓包授权，请切回本应用主页开启", Toast.LENGTH_LONG).show();
                    if (!expanded) expand();
                }
            } else toggleDrawer();
        });
        ribbonView.addView(ribbonRoundBox, rBoxLp);

        // 3. 当前阵容短标题（严格垂直居中）
        ribbonCompTitle = new TextView(this);
        ribbonCompTitle.setTextSize(10.5f);
        ribbonCompTitle.setTypeface(prtsSans(true));
        ribbonCompTitle.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        ribbonCompTitle.setIncludeFontPadding(false);
        ribbonCompTitle.setPadding(dp(4), 0, dp(4), 0);
        ribbonCompTitle.setSingleLine(true);
        ribbonCompTitle.setEllipsize(TextUtils.TruncateAt.END);
        bindRibbonButton(ribbonCompTitle, this::toggleRibbonSummary);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(-2, itemH);
        titleLp.leftMargin = dp(6);
        ribbonView.addView(ribbonCompTitle, titleLp);
        ribbonSummaryView = new LinearLayout(this);
        ribbonSummaryView.setGravity(Gravity.CENTER_VERTICAL);
        bindRibbonButton(ribbonSummaryView, this::toggleRibbonSummary);
        ribbonView.addView(ribbonSummaryView, new LinearLayout.LayoutParams(titleLp));

        // 左标视图与手动暂隐分别操作。
        ribbonLeftModeBtn = new TextView(this);
        ribbonLeftModeBtn.setTextSize(10f);
        ribbonLeftModeBtn.setTypeface(prtsSans(true));
        ribbonLeftModeBtn.setSingleLine(true);
        ribbonLeftModeBtn.setGravity(Gravity.CENTER);
        ribbonLeftModeBtn.setIncludeFontPadding(false);
        ribbonLeftModeBtn.setPadding(dp(8), 0, dp(8), 0);
        bindRibbonButton(ribbonLeftModeBtn, this::toggleLeftModeMenu);
        LinearLayout.LayoutParams lmLp = new LinearLayout.LayoutParams(-2, itemH);
        lmLp.leftMargin = dp(6);
        ribbonView.addView(ribbonLeftModeBtn, lmLp);

        ribbonQuickHideLeftBtn = new TextView(this);
        ribbonQuickHideLeftBtn.setTextSize(10f);
        ribbonQuickHideLeftBtn.setTypeface(prtsSans(true));
        ribbonQuickHideLeftBtn.setSingleLine(true);
        ribbonQuickHideLeftBtn.setGravity(Gravity.CENTER);
        ribbonQuickHideLeftBtn.setIncludeFontPadding(false);
        ribbonQuickHideLeftBtn.setPadding(dp(7), 0, dp(7), 0);
        ribbonQuickHideLeftBtn.setMinWidth(dp(48));
        ribbonQuickHideLeftBtn.setContentDescription("一键暂隐或恢复左侧伴生条，查看干员详情不遮挡");
        bindRibbonButton(ribbonQuickHideLeftBtn, () -> {
            if (pickLayer != null) return;
            if (!matchHud.detailQuickHidden && (!visibility.isLeftAllowed(safeNowMs(), currentRules(this))
                    || PrtsOcclusionAccessibilityService.hideLeft())) {
                Toast.makeText(this, "左框已自动避让", Toast.LENGTH_SHORT).show();
                return;
            }
            if (matchHud.detailQuickHidden) {
                matchHud.detailQuickHidden = false;
                detailAutoHidden = false;
                detailAutoSuppressed = false;
            } else if (detailAutoHidden) {
                detailAutoHidden = false;
                detailAutoSuppressed = true;
            } else {
                matchHud.detailQuickHidden = true;
            }
            refreshLeftCompanion();
            refreshShopOverlay();
            refreshRibbonContent();
        });
        LinearLayout.LayoutParams qhLp = new LinearLayout.LayoutParams(-2, itemH);
        qhLp.leftMargin = dp(5);
        ribbonView.addView(ribbonQuickHideLeftBtn, qhLp);

        // 6. [阵容/换阵 ▾]（Lite: [战报/详情 ▾]）直接呼出/收起侧边抽屉
        ribbonExpandBtn = new TextView(this);
        ribbonExpandBtn.setTextSize(10.5f);
        ribbonExpandBtn.setTypeface(prtsSans(true));
        ribbonExpandBtn.setSingleLine(true);
        ribbonExpandBtn.setGravity(Gravity.CENTER);
        ribbonExpandBtn.setIncludeFontPadding(false);
        ribbonExpandBtn.setPadding(dp(8), 0, dp(8), 0);
        bindRibbonButton(ribbonExpandBtn, this::toggleDrawer);
        LinearLayout.LayoutParams expLp = new LinearLayout.LayoutParams(-2, itemH);
        expLp.leftMargin = dp(6);
        ribbonView.addView(ribbonExpandBtn, expLp);

        // 7. [收球] 一键隐藏顶栏并收缩为可拖动迷你悬浮球
        ribbonMinimizeBtn = new TextView(this);
        ribbonMinimizeBtn.setText("收球");
        ribbonMinimizeBtn.setContentDescription("收起顶栏为迷你悬浮球");
        ribbonMinimizeBtn.setTextSize(10f);
        ribbonMinimizeBtn.setTypeface(prtsSans(true));
        ribbonMinimizeBtn.setSingleLine(true);
        ribbonMinimizeBtn.setGravity(Gravity.CENTER);
        ribbonMinimizeBtn.setIncludeFontPadding(false);
        ribbonMinimizeBtn.setMinWidth(dp(44));
        ribbonMinimizeBtn.setMinimumWidth(dp(44));
        ribbonMinimizeBtn.setPadding(dp(8), 0, dp(8), 0);
        bindRibbonButton(ribbonMinimizeBtn, this::minimizeToBall);
        LinearLayout.LayoutParams minLp = new LinearLayout.LayoutParams(-2, itemH);
        minLp.leftMargin = dp(6);
        ribbonView.addView(ribbonMinimizeBtn, minLp);

        ribbonParams = params(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, false, true);
        applyRibbonDockLayoutParams();

        // 穿透解锁小钮（保留 enterStrip(true) 兼容路径）
        unlockChip = new TextView(this) {
            @Override public boolean dispatchTouchEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    if (stripLocked) PrtsOcclusionAccessibilityService.onGameTouch();
                    return true;
                }
                return super.dispatchTouchEvent(event);
            }
        };
        unlockChip.setText("解锁");
        unlockChip.setTextSize(10.5f);
        unlockChip.setTypeface(prtsSans(true));
        unlockChip.setGravity(Gravity.CENTER);
        unlockChip.setContentDescription("解锁触控穿透丝带");
        unlockParams = params(dp(42), dp(25), false, true);
        unlockParams.flags |= WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
        unlockChip.setOnClickListener(v -> setStripLocked(false));

        refreshStripAndBallContent();
    }

    private void applyRibbonDockLayoutParams() {
        if (ribbonParams == null) return;
        String dock = currentDock();
        boolean landscape = isLandscapeScreen();
        if (ribbonParams.width <= 0) {
            ribbonParams.width = WindowManager.LayoutParams.WRAP_CONTENT;
        }
        ribbonParams.height = WindowManager.LayoutParams.WRAP_CONTENT;
        // 由系统避让状态栏与灵动岛，横屏在安全区内只留 4dp 顶距。
        ribbonParams.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
            | (stripLocked ? WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE : 0);
        ribbonParams.y = landscape ? dp(4) : dp(6);
        if (!landscape) {
            ribbonParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            ribbonParams.x = 0;
        } else if ("right".equals(dock)) {
            ribbonParams.gravity = Gravity.TOP | Gravity.RIGHT;
            ribbonParams.x = Math.max(dp(6), Math.round(usableWidth * 0.02f));
        } else if ("left".equals(dock)) {
            ribbonParams.gravity = Gravity.TOP | Gravity.LEFT;
            ribbonParams.x = Math.max(dp(6), Math.round(usableWidth * 0.014f));
        } else {
            ribbonParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            ribbonParams.x = 0;
        }
    }

    private String computeRibbonLayoutKey() {
        if (ribbonParams == null) return "";
        return ribbonParams.width + "|" + ribbonParams.height + "|" + ribbonParams.x + "|" + ribbonParams.y
            + "|" + ribbonParams.gravity + "|" + ribbonParams.flags + "|" + Float.floatToIntBits(ribbonParams.alpha);
    }

    private void updateRibbonLayoutIfChanged() {
        if (ribbonView == null || ribbonParams == null || !isOverlayWindowAdded(ribbonView)) return;
        String key = computeRibbonLayoutKey();
        if (key.equals(lastRibbonLayoutKey)) return;
        lastRibbonLayoutKey = key;
        try {
            updateOverlayWindowIfAdded(ribbonView, ribbonParams);
        } catch (RuntimeException ignored) {}
    }

    private void updateRibbonPositionAndTheme() {
        ribbonCard.dismiss();
        removeFirstFrameBar();
        applyRibbonDockLayoutParams();
        refreshRibbonContent();
        redrawFirstFrameSource();
    }

    private void toggleLeftModeMenu() {
        if (leftMenuOpen) {
            dismissLeftModeMenu();
        } else {
            showLeftModeMenu();
        }
    }

    private void showLeftModeMenu() {
        ribbonCard.dismiss();
        if (ribbonView == null || !isOverlayWindowAdded(ribbonView) || ribbonLeftModeBtn == null) return;
        if (expanded) collapseDrawer();
        dismissLeftModeMenu();
        removeFirstFrameBar();

        final HudThemePalette pal = currentPalette();
        final String curMode = currentLeftMode();

        leftMenuView = new LinearLayout(this) {
            @Override public boolean dispatchTouchEvent(MotionEvent ev) {
                if (ev != null && ev.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    if (!ribbonButtonDown) mainHandler().postDelayed(dismissMenuTask, 55L);
                    return true;
                }
                return super.dispatchTouchEvent(ev);
            }
        };
        leftMenuView.setOrientation(LinearLayout.VERTICAL);
        leftMenuView.setPadding(dp(4), dp(4), dp(4), dp(4));
        leftMenuView.setBackground(background(pal.solidBg, 2, pal.border));
        leftMenuView.setElevation(dp(12));

        for (int i = 0; i < LEFT_MODE_OPTIONS.length; i++) {
            final String optKey = LEFT_MODE_OPTIONS[i][0];
            final String optTitle = LEFT_MODE_OPTIONS[i][1];
            final String optDesc = LEFT_MODE_OPTIONS[i][2];
            final boolean isCur = optKey.equals(curMode);

            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(8), dp(6), dp(8), dp(6));
            if (isCur) {
                row.setBackground(background(withAlpha(pal.accent, 0x2e), 2, withAlpha(pal.accent, 0x99)));
            }

            TextView titleTv = new TextView(this);
            titleTv.setText(isCur ? ("● " + optTitle) : optTitle);
            titleTv.setTextSize(10.5f);
            titleTv.setTypeface(prtsSans(true));
            titleTv.setTextColor(isCur ? pal.accent : pal.textSec);
            titleTv.setSingleLine(true);
            row.addView(titleTv, new LinearLayout.LayoutParams(0, -2, 1f));

            TextView descTv = new TextView(this);
            descTv.setText(optDesc);
            descTv.setTextSize(9f);
            descTv.setTypeface(prtsSans(false));
            descTv.setTextColor(isCur ? withAlpha(pal.accent, 0xd8) : pal.muted);
            descTv.setSingleLine(true);
            LinearLayout.LayoutParams dLp = new LinearLayout.LayoutParams(-2, -2);
            dLp.leftMargin = dp(8);
            row.addView(descTv, dLp);

            row.setOnClickListener(v -> applyLeftModeSelection(optKey));

            LinearLayout.LayoutParams rLp = new LinearLayout.LayoutParams(-1, -2);
            if (i > 0) rLp.topMargin = dp(2);
            leftMenuView.addView(row, rLp);
        }

        // 在下拉菜单底部直出「商店描框」一键开关（Full/Lite 均支持自选目标与差1追金，零顶栏占宽）
        {
            View divider = new View(this);
            divider.setBackgroundColor(pal.line);
            LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(-1, Math.max(1, dp(1)));
            divLp.topMargin = dp(4);
            divLp.bottomMargin = dp(4);
            leftMenuView.addView(divider, divLp);

            final boolean shopOn = shopHighlight;
            LinearLayout shopRow = new LinearLayout(this);
            shopRow.setOrientation(LinearLayout.HORIZONTAL);
            shopRow.setGravity(Gravity.CENTER_VERTICAL);
            shopRow.setPadding(dp(8), dp(6), dp(8), dp(6));
            if (shopOn) {
                shopRow.setBackground(background(withAlpha(pal.sec, 0x24), 2, withAlpha(pal.sec, 0x88)));
            }
            TextView shopTitleTv = new TextView(this);
            shopTitleTv.setText(shopOn ? "● 商店描框·已开启" : "商店描框·已关闭");
            shopTitleTv.setTextSize(10.5f);
            shopTitleTv.setTypeface(prtsSans(true));
            shopTitleTv.setTextColor(shopOn ? pal.sec : pal.textSec);
            shopTitleTv.setSingleLine(true);
            shopRow.addView(shopTitleTv, new LinearLayout.LayoutParams(0, -2, 1f));

            TextView shopDescTv = new TextView(this);
            shopDescTv.setText(shopOn ? "备战自动框选" : "点击开启");
            shopDescTv.setTextSize(9f);
            shopDescTv.setTypeface(prtsSans(false));
            shopDescTv.setTextColor(shopOn ? withAlpha(pal.sec, 0xd8) : pal.muted);
            shopDescTv.setSingleLine(true);
            LinearLayout.LayoutParams sdLp = new LinearLayout.LayoutParams(-2, -2);
            sdLp.leftMargin = dp(8);
            shopRow.addView(shopDescTv, sdLp);

            shopRow.setOnClickListener(v -> {
                setShopHighlightEnabled(this, !shopHighlight);
                dismissLeftModeMenu();
            });
            leftMenuView.addView(shopRow, new LinearLayout.LayoutParams(-1, -2));
        }

        if (Build.VERSION.SDK_INT >= 30) {
            TextView avoidance = new TextView(this);
            int status = PrtsOcclusionAccessibilityService.status(this);
            avoidance.setText("智能避让 · " + (status == PrtsOcclusionAccessibilityService.ACTIVE ? "已开启"
                    : status == PrtsOcclusionAccessibilityService.DISCONNECTED ? "已断开" : "未开启"));
            avoidance.setTextSize(11);
            avoidance.setTextColor(status == PrtsOcclusionAccessibilityService.DISCONNECTED ? pal.accent : pal.sec);
            avoidance.setPadding(dp(8), dp(7), dp(8), dp(7));
            avoidance.setOnClickListener(v -> {
                dismissLeftModeMenu();
                try {
                    startActivity(new Intent(this, MainActivity.class).putExtra(MainActivity.EXTRA_OCCLUSION_GUIDE, true)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP));
                } catch (RuntimeException ignored) { Toast.makeText(this, "请在应用首页查看避让设置", Toast.LENGTH_SHORT).show(); }
            });
            leftMenuView.addView(avoidance, new LinearLayout.LayoutParams(-1, -2));
        }
        int menuW = Math.min(usableWidth - dp(12),
                Math.round(dp(208) * Math.max(1f, getResources().getConfiguration().fontScale)));
        leftMenuParams = new WindowManager.LayoutParams(
            menuW,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT
        );
        leftMenuParams.y = isLandscapeScreen() ? dp(48) : dp(44);

        String dock = currentDock();
        int[] btnLoc = new int[2];
        ribbonLeftModeBtn.getLocationOnScreen(btnLoc);
        if ("right".equals(dock)) {
            leftMenuParams.gravity = Gravity.TOP | Gravity.RIGHT;
            int btnRight = btnLoc[0] > 0 ? (btnLoc[0] - screenInsetLeft + ribbonLeftModeBtn.getWidth()) : usableWidth;
            int rightMargin = Math.max(dp(6), Math.min(usableWidth - menuW - dp(6), usableWidth - btnRight));
            leftMenuParams.x = Math.max(dp(6), rightMargin);
        } else {
            leftMenuParams.gravity = Gravity.TOP | Gravity.LEFT;
            int rawX = btnLoc[0] > 0 ? (btnLoc[0] - screenInsetLeft) : Math.max(dp(8), (usableWidth - menuW) / 2);
            leftMenuParams.x = Math.max(dp(6), Math.min(rawX, Math.max(dp(6), usableWidth - menuW - dp(6))));
        }

        try {
            addOrUpdateOverlayWindow(leftMenuView, leftMenuParams);
            leftMenuOpen = true;
            interruptVisualSampling();
            refreshRibbonContent();
        } catch (RuntimeException ignored) {
            leftMenuOpen = false;
            leftMenuView = null;
        }
    }

    private void dismissLeftModeMenu() {
        boolean wasOpen = leftMenuOpen;
        leftMenuOpen = false;
        if (leftMenuView != null) {
            removeOverlayWindow(leftMenuView, false);
            leftMenuView = null;
        }
        if (wasOpen) {
            refreshRibbonContent();
            redrawFirstFrameSource();
            PrtsOcclusionAccessibilityService.onHudReady(true);
        }
    }

    private void applyLeftModeSelection(String optKey) {
        String normalized = normalizeLeftCompanionMode(optKey);
        synchronized (HUD_PREFS_LOCK) {
            if (!normalized.equals(hudLeftMode)) matchHud.detailQuickHidden = false;
            hudLeftMode = normalized;
        }
        detailAutoHidden = false;
        detailAutoSuppressed = false;
        savePrefString(this, PREF_HUD_LEFT_MODE, normalized);
        dismissLeftModeMenu();
        refreshRibbonContent();
        refreshLeftCompanion();
        refreshShopOverlay();
        notifyWebHudPrefsChanged();
    }

    static boolean hiddenBossPrep(int round, String phase) {
        return round == 15 && ("prep".equals(phase) || "special_prep".equals(phase));
    }

    static String roundBadge(boolean vpnRunning, int round, String phase, boolean boss, int tier) {
        if (round == 0) return vpnRunning ? "待开局" : "未抓包·开启";
        if (hiddenBossPrep(round, phase)) return "R15·隐藏备战";
        String label = String.format(Locale.US, "R%02d", round);
        if (boss) return label + "·BOSS";
        return tier > 0 ? label + "·" + tier + "本" : label;
    }

    private static RibbonSummary currentRibbonSummary(boolean liteMode) {
        return !liteMode && pendingSummary != null && pendingSummary.compTitle.equals(pendingHeadline)
            && !isBrandPlaceholderHeadline(pendingHeadline) ? pendingSummary : null;
    }

    private void loadRibbonPortrait(String path) {
        HotUpdateManager updates = HotUpdateManager.getInstance(this);
        File slot = updates.currentSlot();
        if (path.equals(portraitPath) && slot == portraitSlot) return;
        portraitPath = path;
        portraitSlot = slot;
        portrait = null;
        if (path.isEmpty()) return;
        Context app = getApplicationContext();
        new Thread(() -> {
            Bitmap image;
            try (InputStream input = updates.openUiAsset(app, path)) {
                image = BitmapFactory.decodeStream(input);
            } catch (IOException missingAsset) {
                return;
            }
            mainHandler().post(() -> {
                if (disposed || ribbonView == null || !path.equals(portraitPath) || slot != portraitSlot) return;
                portrait = image;
                refreshRibbonContent();
            });
        }, "prts-ribbon-portrait").start();
    }

    private void toggleRibbonSummary() {
        RibbonSummary summary = currentRibbonSummary(isLiteTelemetryMode());
        if (summary == null) {
            toggleDrawer();
            return;
        }
        if (stripLocked || pickLayer != null || !shouldShowFloatingChrome()) return;
        if (expanded) collapseDrawer();
        dismissLeftModeMenu();
        if (!isOverlayWindowAdded(ribbonView)) return;
        LinearLayout card = new LinearLayout(this) {
            @Override public boolean dispatchTouchEvent(MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    ribbonCard.outside(this, event.getDownTime(), ribbonButtonDown);
                    return true;
                }
                return super.dispatchTouchEvent(event);
            }
        };
        int width = Math.min(dp(360), usableWidth - Math.max(dp(16), ribbonParams.x * 2));
        int y = firstFrameBarY() + (firstFrameBar == null ? 0 : dp(35));
        new RibbonViews(this, currentPalette(), hudAlertFontDp, portrait).fillCard(card, summary, width, ribbonCard::dismiss);
        card.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(usableHeight - y - dp(8), View.MeasureSpec.AT_MOST));
        WindowManager.LayoutParams lp = params(width, card.getMeasuredHeight(), false, true);
        lp.flags |= WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
        lp.gravity = ribbonParams.gravity;
        lp.x = ribbonParams.x;
        lp.y = y;
        try {
            addOrUpdateOverlayWindow(card, lp);
            ribbonCard.attach(card);
        } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException | SecurityException unavailable) {
            // 悬浮权限或显示设备在点按期间失效。
            safeRemoveView(card);
        }
    }

    private List<Object> lastRibbonContent;
    private void refreshRibbonContent() {
        if (ribbonView == null) return;
        HudThemePalette pal = currentPalette();
        boolean liteMode = isLiteTelemetryMode();
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        boolean vpnRunning = snap != null && snap.vpnRunning;
        boolean hasComp = !pendingHeadline.isEmpty() && !isBrandPlaceholderHeadline(pendingHeadline);
        RibbonSummary summary = currentRibbonSummary(liteMode);
        ribbonCard.sync(expanded, leftMenuOpen, stripLocked, summary != null);
        if (summary != null) loadRibbonPortrait(summary.avatar);
        boolean landscape = isLandscapeScreen();
        int activeRound = resolveActiveMatchRound(snap, pendingRound);

        int selfShopLevel = 0;
        if (snap != null && snap.cumulativeLeak != null && snap.cumulativeLeak.seats != null) {
            for (BattleCaptureState.SeatLeakRow seatRow : snap.cumulativeLeak.seats) {
                if (seatRow != null && seatRow.isSelf && seatRow.shopLevel >= 1 && seatRow.shopLevel <= 6) {
                    selfShopLevel = seatRow.shopLevel;
                    break;
                }
            }
        }
        int displayTier = (vpnRunning && selfShopLevel > 0) ? selfShopLevel : (hasComp ? pendingTier : selfShopLevel);
        boolean isBossContext = activeRound >= 14
            || (snap != null && ("boss".equals(snap.phase) || snap.currentRound >= 14
                || (snap.boss != null && (snap.boss.teamDamage > 0 || snap.boss.bossHp >= 0))));

        LeftDecision left = leftDecision;
        List<Object> key = java.util.Arrays.asList(ribbonView, pal, liteMode, vpnRunning, activeRound, displayTier,
            isBossContext, snap == null ? "" : snap.phase, snap == null ? -1 : snap.banCount, pendingHeadline,
            landscape, usableWidth, stripLocked, expanded, leftMenuOpen, currentLeftMode(), left,
            left == LeftDecision.VISUAL ? visibility.leftStatus(currentRules(this)) : "",
            currentDock(), unlockChip, updateAvailable, getResources().getDisplayMetrics().density,
            summary, portrait, hudAlertFontDp, fullScreenWidth > fullScreenHeight);
        if (key.equals(lastRibbonContent)) {
            updateRibbonLayoutIfChanged();
            refreshFlyingBar();
            return;
        }
        lastRibbonContent = key;
        int borderCol = stripLocked ? withAlpha(pal.border, 0x88) : pal.border;
        ribbonView.setBackground(background(pal.headBg, 6, borderCol));
        ribbonView.setPadding(dp(6), dp(3), dp(6), dp(3));

        ribbonBrandView.setText(liteMode ? "LITE" : "PRTS");
        ribbonBrandView.setTextColor(pal.accentFg);
        applyRibbonPill(ribbonBrandView, pal.accent, 3, pal.accent, 7);

        applyRibbonPill(ribbonRoundBox, pal.trackBg, 4, pal.line, 7);

        String phase = snap == null ? "" : snap.phase;
        if (!vpnRunning && activeRound == 0) {
            ribbonRoundText.setTextColor(0xffffd278);
            applyRibbonPill(ribbonRoundBox, 0xff582811, 4, 0xffffb54b, 7);
        } else {
            ribbonRoundText.setTextColor(activeRound > 0 && isBossContext && !hiddenBossPrep(activeRound, phase) ? pal.danger : pal.sec);
        }
        ribbonRoundText.setText(roundBadge(vpnRunning, activeRound, phase, isBossContext, displayTier));

        String titleText;
        if (liteMode) {
            titleText = vpnRunning ? (activeRound > 0 ? "实时战报同步中" : "已就绪·等待开局") : "卫戍战报仪";
        } else if (hasComp) {
            titleText = pendingHeadline;
        } else if (vpnRunning) {
            titleText = snap.banCount >= 0 ? ("已同步 " + snap.banCount + " 禁") : (activeRound > 0 ? "抓包同步中" : "待开局同步");
        } else {
            titleText = "待选本局阵容";
        }
        ribbonCompTitle.setText(titleText);
        ribbonCompTitle.setTextColor(pal.text);
        boolean hideTitleOnUltraNarrow = !landscape && usableWidth < dp(360);
        ribbonCompTitle.setVisibility(hideTitleOnUltraNarrow ? View.GONE : View.VISIBLE);
        String curLeftMode = currentLeftMode();
        boolean compact = landscape && activeRound > 0;
        String leftLabel = leftModeButtonLabel(curLeftMode);
        ribbonLeftModeBtn.setText(compact ? "左侧信息 ▾" : leftLabel);
        ribbonLeftModeBtn.setContentDescription(leftLabel);
        ribbonLeftModeBtn.setVisibility((stripLocked || !landscape) ? View.GONE : View.VISIBLE);
        if (leftMenuOpen) {
            ribbonLeftModeBtn.setTextColor(pal.accent);
            applyRibbonPill(ribbonLeftModeBtn, withAlpha(pal.accent, 0x33), 4, pal.accent, 8);
        } else if (!"off".equals(curLeftMode)) {
            ribbonLeftModeBtn.setTextColor(pal.sec);
            applyRibbonPill(ribbonLeftModeBtn, pal.trackBg, 4, withAlpha(pal.sec, 0xa6), 8);
        } else {
            ribbonLeftModeBtn.setTextColor(pal.muted);
            applyRibbonPill(ribbonLeftModeBtn, pal.trackBg, 4, pal.line, 8);
        }

        if (ribbonQuickHideLeftBtn != null) {
            boolean showQuickHide = !stripLocked && landscape && left.hasButton();
            ribbonQuickHideLeftBtn.setVisibility(showQuickHide ? View.VISIBLE : View.GONE);
            if (showQuickHide) {
                if (left == LeftDecision.CALIBRATING) {
                    ribbonQuickHideLeftBtn.setText("校准中");
                    ribbonQuickHideLeftBtn.setTextColor(pal.sec);
                    applyRibbonPill(ribbonQuickHideLeftBtn, pal.trackBg, 4, pal.line, 7);
                } else if (left == LeftDecision.MANUAL) {
                    ribbonQuickHideLeftBtn.setText("显示左栏");
                    ribbonQuickHideLeftBtn.setTextColor(pal.accentFg);
                    applyRibbonPill(ribbonQuickHideLeftBtn, pal.accent, 4, pal.accent, 7);
                } else if (left != LeftDecision.SHOW) {
                    ribbonQuickHideLeftBtn.setText(left == LeftDecision.VISUAL
                            ? visibility.leftStatus(currentRules(this)) : "自动避让中");
                    ribbonQuickHideLeftBtn.setTextColor(pal.sec);
                    applyRibbonPill(ribbonQuickHideLeftBtn, withAlpha(pal.sec, 0x24), 4, withAlpha(pal.sec, 0x88), 7);
                } else {
                    ribbonQuickHideLeftBtn.setText("隐藏左栏");
                    ribbonQuickHideLeftBtn.setTextColor(pal.textSec);
                    applyRibbonPill(ribbonQuickHideLeftBtn, pal.trackBg, 4, pal.line, 7);
                }
            }
        }

        ribbonExpandBtn.setVisibility(stripLocked ? View.GONE : View.VISIBLE);
        if (expanded) {
            ribbonExpandBtn.setText("收起面板 ▴");
            ribbonExpandBtn.setTextColor(pal.accentFg);
            applyRibbonPill(ribbonExpandBtn, pal.accent, 4, pal.accent, 8);
        } else {
            String label = compact ? (liteMode ? "战报 ▾" : "阵容 ▾") : (liteMode ? "战报/详情 ▾" : "阵容/换阵 ▾");
            ribbonExpandBtn.setText((updateAvailable ? "● " : "") + label);
            ribbonExpandBtn.setTextColor(pal.accent);
            applyRibbonPill(ribbonExpandBtn, withAlpha(pal.accent, 0x2e), 4, withAlpha(pal.accent, 0xb8), 8);
        }

        if (ribbonMinimizeBtn != null) {
            ribbonMinimizeBtn.setVisibility(stripLocked ? View.GONE : View.VISIBLE);
            ribbonMinimizeBtn.setTextColor(pal.textSec);
            applyRibbonPill(ribbonMinimizeBtn, pal.trackBg, 4, pal.line, 8);
        }

        if (unlockChip != null) {
            unlockChip.setTextColor(pal.accent);
            unlockChip.setBackground(background(pal.solidBg, 4, pal.accent));
        }
        applyRibbonWidthBudget(hideTitleOnUltraNarrow, compact, summary, pal);
        ribbonView.requestLayout();
        updateRibbonLayoutIfChanged();
        refreshFlyingBar();
    }

    private static int measureRibbonChildWidth(View view, boolean includeMargins) {
        if (view == null || view.getVisibility() == View.GONE) return 0;
        int spec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED);
        view.measure(spec, spec);
        int w = Math.max(view.getMeasuredWidth(), view.getMinimumWidth());
        if (includeMargins && view.getLayoutParams() instanceof android.view.ViewGroup.MarginLayoutParams) {
            android.view.ViewGroup.MarginLayoutParams mlp = (android.view.ViewGroup.MarginLayoutParams) view.getLayoutParams();
            w += mlp.leftMargin + mlp.rightMargin;
        }
        return Math.max(0, w);
    }

    static int ribbonTitleBudget(int maxWidth, int fixed, float density, boolean compact) {
        int remaining = maxWidth - fixed - Math.round(6 * density);
        if (remaining < Math.round(42 * density)) return 0;
        return compact ? Math.min(remaining, Math.round(88 * density)) : remaining;
    }

    private void applyRibbonWidthBudget(boolean hideTitleOnUltraNarrow, boolean compact, RibbonSummary summary, HudThemePalette pal) {
        if (ribbonView == null || ribbonParams == null) return;
        int maxRibbonW = Math.max(dp(240), usableWidth - Math.max(dp(16), ribbonParams.x * 2));
        int fixedW = ribbonView.getPaddingLeft() + ribbonView.getPaddingRight()
            + measureRibbonChildWidth(ribbonBrandView, true)
            + measureRibbonChildWidth(ribbonRoundBox, true)
            + measureRibbonChildWidth(ribbonLeftModeBtn, true)
            + measureRibbonChildWidth(ribbonQuickHideLeftBtn, true)
            + measureRibbonChildWidth(ribbonExpandBtn, true)
            + measureRibbonChildWidth(ribbonMinimizeBtn, true);
        int available = Math.max(0, maxRibbonW - fixedW - dp(6));
        boolean showChips = summary != null && new RibbonViews(this, pal, hudAlertFontDp, portrait)
            .fillStrip(ribbonSummaryView, summary, available, fullScreenWidth > fullScreenHeight);
        ribbonSummaryView.setVisibility(showChips ? View.VISIBLE : View.GONE);
        int titleWidth = summary != null ? (showChips ? 0 : available)
            : hideTitleOnUltraNarrow ? 0 : ribbonTitleBudget(maxRibbonW, fixedW, getResources().getDisplayMetrics().density, compact);
        ribbonCompTitle.setVisibility(titleWidth > 0 ? View.VISIBLE : View.GONE);
        ribbonCompTitle.setMaxWidth(titleWidth);
        // 用无约束重测后的精确像素宽写入 WindowManager.LayoutParams.width（告别 WRAP_CONTENT 缓存旧宽挤压末尾「收球」）
        int unspec = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED);
        ribbonView.measure(unspec, unspec);
        int measuredW = ribbonView.getMeasuredWidth() + dp(2);
        ribbonParams.width = Math.min(maxRibbonW, Math.max(fixedW, measuredW));
    }

    // ===== Layer 2: 左侧 4 队友阶段自适应纯穿透原生伴生条 =====

    private float maxObscuringOpacityForTouch() {
        if (Build.VERSION.SDK_INT >= 31) {
            android.hardware.input.InputManager input = getSystemService(android.hardware.input.InputManager.class);
            if (input == null) return 0f;
            return Math.max(0f, input.getMaximumObscuringOpacityForTouch());
        }
        return 0.8f;
    }

    private AndroidOverlayGeometry.RectInt currentLeftCompanionBounds(int rowLimit, int slotPitchPx) {
        if (leftCompanionParams == null) return null;
        int rows = Math.max(1, rowLimit > 0 ? rowLimit : lastLeftCompanionRowLimit);
        int pitch = Math.max(dp(48), slotPitchPx > 0 ? slotPitchPx : lastLeftCompanionSlotPitchPx);
        int measuredW = leftCompanionView != null ? leftCompanionView.getWidth() : 0;
        int measuredH = leftCompanionView != null ? leftCompanionView.getHeight() : 0;
        int w = measuredW > 0 ? measuredW : Math.max(dp(260), Math.max(1, fullScreenWidth - leftCompanionParams.x));
        int h = Math.max(measuredH, rows * pitch + dp(24));
        return new AndroidOverlayGeometry.RectInt(leftCompanionParams.x, leftCompanionParams.y, w, h);
    }

    private AndroidOverlayGeometry.RectInt currentLockedRibbonBounds() {
        if (!stripLocked || ribbonView == null || ribbonParams == null || !isOverlayWindowAdded(ribbonView)) return null;
        int w = ribbonView.getWidth() > 0 ? ribbonView.getWidth() : Math.max(dp(240), ribbonParams.width);
        int h = ribbonView.getHeight() > 0 ? ribbonView.getHeight() : Math.max(dp(36), ribbonParams.height);
        return AndroidOverlayGeometry.computeDockedRibbonBounds(
            currentDock(), ribbonParams.x, ribbonParams.y, w, h, fullScreenWidth, cutoutInsetLeft, cutoutInsetRight
        );
    }

    private AndroidOverlayGeometry.RectInt currentShopOverlayBounds() {
        if (shopOverlayView == null || shopOverlayParams == null || !isOverlayWindowAdded(shopOverlayView)) return null;
        return new AndroidOverlayGeometry.RectInt(shopOverlayParams.x, shopOverlayParams.y, shopOverlayParams.width, shopOverlayParams.height);
    }

    /**
     * Reconciles alpha across all attached {@code FLAG_NOT_TOUCHABLE} windows so overlapping
     * regions never exceed Android 12+'s combined obscuring opacity budget.
     * Optional candidate rects allow lowering existing windows BEFORE attaching a new overlapping window.
     */
    private float reconcilePassThroughOverlayAlphas(
            AndroidOverlayGeometry.RectInt pendingLeft,
            AndroidOverlayGeometry.RectInt pendingShop) {
        float maxLimit = maxObscuringOpacityForTouch();
        AndroidOverlayGeometry.RectInt rLeft = pendingLeft != null
            ? pendingLeft
            : (leftCompanionView != null && leftCompanionView.getVisibility() == View.VISIBLE && isOverlayWindowAdded(leftCompanionView) ? currentLeftCompanionBounds(0, 0) : null);
        AndroidOverlayGeometry.RectInt rShop = pendingShop != null ? pendingShop : currentShopOverlayBounds();
        AndroidOverlayGeometry.RectInt rRibbon = currentLockedRibbonBounds();
        AndroidOverlayGeometry.RectInt rFlying = stripLocked && flyingParams != null
            ? AndroidOverlayGeometry.computeDockedRibbonBounds(currentDock(), flyingParams.x, flyingParams.y,
                flyingParams.width, flyingParams.height, fullScreenWidth, cutoutInsetLeft, cutoutInsetRight)
            : null;
        AndroidOverlayGeometry.RectInt[] rects = { rLeft, rShop, rRibbon, rFlying };

        float leftAlpha = rLeft == null ? 0f : AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, maxLimit,
            AndroidOverlayGeometry.maxOverlapDepthForIndex(rects, 0));
        float shopAlpha = rShop == null ? 0f : AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, maxLimit,
            AndroidOverlayGeometry.maxOverlapDepthForIndex(rects, 1));
        float ribbonAlpha = rRibbon == null ? 0f : AndroidOverlayGeometry.passThroughOverlayAlpha(0.72f, maxLimit,
            AndroidOverlayGeometry.maxOverlapDepthForIndex(rects, 2));

        if (pendingLeft == null && leftCompanionView != null && leftCompanionParams != null && isOverlayWindowAdded(leftCompanionView)) {
            if (Math.abs(leftCompanionParams.alpha - leftAlpha) > 0.004f) {
                leftCompanionParams.alpha = leftAlpha;
                try { updateOverlayWindowIfAdded(leftCompanionView, leftCompanionParams); } catch (RuntimeException ignored) {}
            }
        }
        if (pendingShop == null && shopOverlayView != null && shopOverlayParams != null && isOverlayWindowAdded(shopOverlayView)) {
            if (Math.abs(shopOverlayParams.alpha - shopAlpha) > 0.004f) {
                shopOverlayParams.alpha = shopAlpha;
                try { updateOverlayWindowIfAdded(shopOverlayView, shopOverlayParams); } catch (RuntimeException ignored) {}
            }
        }
        if (stripLocked && ribbonView != null && ribbonParams != null && isOverlayWindowAdded(ribbonView)) {
            if (Math.abs(ribbonParams.alpha - ribbonAlpha) > 0.004f) {
                ribbonParams.alpha = ribbonAlpha;
                try { updateOverlayWindowIfAdded(ribbonView, ribbonParams); } catch (RuntimeException ignored) {}
            }
        }
        if (rFlying != null) {
            float alpha = AndroidOverlayGeometry.passThroughOverlayAlpha(0.72f, maxLimit,
                AndroidOverlayGeometry.maxOverlapDepthForIndex(rects, 3));
            if (Math.abs(flyingParams.alpha - alpha) > 0.004f) {
                flyingParams.alpha = alpha;
                try { updateOverlayWindowIfAdded(flyingBar, flyingParams); } catch (RuntimeException ignored) {}
            }
        }
        return pendingLeft != null ? leftAlpha : shopAlpha;
    }

    private void ensureLeftCompanionView() {
        if (leftCompanionView != null) return;
        leftCompanionView = new LinearLayout(this) {
            @Override protected void onWindowVisibilityChanged(int visibility) {
                super.onWindowVisibilityChanged(visibility);
                // addView 返回时首帧尚未挂载，等系统回调后再同步按钮。
                mainHandler().post(() -> {
                    if (this == leftCompanionView && !disposed) publishLeftWindow(leftDecision, null);
                });
            }

            @Override protected void dispatchDraw(android.graphics.Canvas canvas) {
                super.dispatchDraw(canvas);
                onLiveFrameDrawn();
            }
        };
        leftCompanionView.setOrientation(LinearLayout.VERTICAL);
        leftCompanionView.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if ((r - l) != (or - ol) || (b - t) != (ob - ot)) {
                mainHandler().post(() -> {
                    if (!disposed && active == OverlayService.this) {
                        reconcilePassThroughOverlayAlphas(null, null);
                    }
                });
            }
        });
        // 严格 FLAG_NOT_TOUCHABLE | FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCH_MODAL：100% 物理穿透零断触！
        leftCompanionParams = params(dp(140), dp(160), false, false);
    }

    private void updateLeftCompanionGeometry(int totalSlots, AndroidOverlayGeometry.ShopLayout resolved) {
        if (leftCompanionParams == null) return;
        AndroidOverlayGeometry.ScreenLayout layout = resolved.layout;
        AndroidOverlayGeometry.OverlayCalibration cal = resolved.cal;
        int x = AndroidOverlayGeometry.leftCompanionX(layout, cal);
        int y = AndroidOverlayGeometry.leftCompanionSlotY(layout, 0, totalSlots, cal);
        if (visiblePickWindow(leftCompanionView) && leftCompanionParams.x == x && leftCompanionParams.y == y
                && lastLeftCompanionRowLimit == totalSlots
                && lastLeftCompanionSlotPitchPx == AndroidOverlayGeometry.leftCompanionSlotPitch(layout, cal)) return;
        lastLeftCompanionRowLimit = Math.max(1, totalSlots);
        lastLeftCompanionSlotPitchPx = AndroidOverlayGeometry.leftCompanionSlotPitch(layout, cal);
        leftCompanionParams.width = WindowManager.LayoutParams.WRAP_CONTENT;
        leftCompanionParams.height = WindowManager.LayoutParams.WRAP_CONTENT;
        leftCompanionParams.x = x;
        leftCompanionParams.y = y;
        leftCompanionParams.gravity = Gravity.TOP | Gravity.LEFT;
        leftCompanionParams.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        applyFullscreenCutoutMode(leftCompanionParams);
        leftCompanionParams.alpha = reconcilePassThroughOverlayAlphas(
            currentLeftCompanionBounds(lastLeftCompanionRowLimit, lastLeftCompanionSlotPitchPx), null);
    }

    private void detachLeftCompanion() {
        if (leftCompanionView == null || (!isOverlayWindowAdded(leftCompanionView) && leftCompanionView.getVisibility() == View.GONE)) return;
        if (leftCompanionView != null) leftCompanionView.setVisibility(View.GONE);
        removeOverlayWindow(leftCompanionView, false);
        if (shopOverlayParams == null) removeFirstFrameBar();
        reconcilePassThroughOverlayAlphas(null, null);
    }

    private LeftDecision leftDecision = LeftDecision.NOT_READY;
    private int leftSeatCount;

    private void publishLeftWindow(LeftDecision decision, RuntimeException failure) {
        boolean attached = leftCompanionView != null && leftCompanionView.isAttachedToWindow();
        boolean visible = visiblePickWindow(leftCompanionView);
        float alpha = leftCompanionParams == null ? 0f : leftCompanionParams.alpha;
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        LeftDecision actual = decision.actual(attached, visible, alpha);
        SceneDiagnostics.leftWindow(SystemClock.elapsedRealtime(), actual, snap == null ? "" : snap.phase,
                snap == null ? 0 : snap.currentRound, leftSeatCount, attached, visible, alpha, failure);
        if (leftDecision != actual) {
            leftDecision = actual;
            refreshRibbonContent();
        }
    }

    private static List<BattleCaptureState.SeatLeakRow> populatedLeftSeats(BattleCaptureState.TelemetrySnapshot snap) {
        return filterPopulatedCompanionSeats(snap == null || snap.cumulativeLeak == null ? null : snap.cumulativeLeak.seats);
    }

    private static String effectiveLeftView(BattleCaptureState.TelemetrySnapshot snap, String mode, int round, int seatCount) {
        boolean bossActive = snap != null && ("boss".equals(snap.phase) || snap.currentRound >= 14
            || (snap.boss != null && (snap.boss.teamDamage > 0 || snap.boss.bossHp >= 0)));
        return resolveEffectiveLeftCompanionView(mode, snap != null ? snap.phase : "", round, seatCount >= 2, bossActive);
    }

    private void refreshLeftCompanion() {
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        List<BattleCaptureState.SeatLeakRow> sortedSeats = sortCompanionSeatsToMatchNativeHud(
                populatedLeftSeats(snap), isKoSinkSortEnabled());
        leftSeatCount = sortedSeats.size();
        int curRound = effectiveCurrentRound();
        String effectiveView = effectiveLeftView(snap, currentLeftMode(), curRound, leftSeatCount);
        boolean hudReady = leftLiveReady();
        LeftDecision decision = decideLeft(hudReady, hudReady ? maxObscuringOpacityForTouch() : 0f,
                visibility.isLeftAllowed(SystemClock.elapsedRealtime(), currentRules(this)),
                PrtsOcclusionAccessibilityService.hideLeft(), detailAutoHidden, matchHud.detailQuickHidden,
                pickLayer != null, effectiveView, sortedSeats);
        if (decision != LeftDecision.SHOW) {
            detachLeftCompanion();
            publishLeftWindow(decision, null);
            return;
        }
        int rowLimit = Math.min(4, sortedSeats.size());
        ensureLeftCompanionView();
        AndroidOverlayGeometry.ShopLayout resolved = resolvedLayout(true);
        int oldX = leftCompanionParams.x, oldY = leftCompanionParams.y;
        float oldAlpha = leftCompanionParams.alpha;
        updateLeftCompanionGeometry(rowLimit, resolved);
        HudThemePalette pal = currentPalette();
        boolean minimal = "minimal".equals(currentLeftStyle());

        Map<Integer, BattleCaptureState.SeatLeakRow> roundLeakBySeat = new HashMap<>();
        if (snap.currentRoundLeak != null && snap.currentRoundLeak.round == curRound && snap.currentRoundLeak.seats != null) {
            for (BattleCaptureState.SeatLeakRow r : snap.currentRoundLeak.seats) {
                if (r != null) roundLeakBySeat.put(r.seat, r);
            }
        }
        Map<Integer, BattleCaptureState.BossPlayerRow> bossBySeat = new HashMap<>();
        if (snap.boss != null && snap.boss.players != null) {
            for (BattleCaptureState.BossPlayerRow bp : snap.boss.players) {
                if (bp != null) bossBySeat.put(bp.seat, bp);
            }
        }
        Set<String> clashingCores = "bonds".equals(effectiveView)
            ? detectClashingCoreCovenants(sortedSeats)
            : Collections.<String>emptySet();

        while (leftCompanionView.getChildCount() > rowLimit) leftCompanionView.removeViewAt(rowLimit);
        int[] dpsPeerColors = { 0xff38bdf8, 0xff2ee59d, 0xffc084fc, 0xfffb923c };

        int alive = 0, unready = 0;
        for (BattleCaptureState.SeatLeakRow row : sortedSeats) {
            if (row.gameState < 0 || row.eliminated) continue;
            alive++;
            if (row.connState != 1 || row.gameState != 3) unready++;
        }
        AndroidOverlayGeometry.ScreenLayout compLayout = resolved.layout;
        AndroidOverlayGeometry.OverlayCalibration compCal = resolved.cal;
        int slotPitchPx = AndroidOverlayGeometry.leftCompanionSlotPitch(compLayout, compCal);
        // Lock companion text strictly in physical px proportional to game layout.scale so Android system Large Font never breaks slotPitchPx!
        float textScale = compLayout.scale * compCal.leftScalePct / 100f;
        float compPxLg = Math.max(10f, Math.min(28f, 17.5f * textScale));
        float compPxSm = Math.max(9.5f, Math.min(25f, 15.8f * textScale));
        for (int i = 0; i < rowLimit; i++) {
            BattleCaptureState.SeatLeakRow seatRow = sortedSeats.get(i);
            boolean isKo = seatRow.gameState >= 0 ? seatRow.eliminated : seatRow.hp == 0;
            BattleCaptureState.SeatLeakRow leakRow = roundLeakBySeat.get(seatRow.seat);
            int cumLeaked = Math.max(0, seatRow.leaked);
            int cumAssisted = Math.max(0, seatRow.assisted);
            boolean isLeakAlert = "leak".equals(effectiveView) && leakRow != null && leakRow.leaked > 0;
            int shopTier = isKo ? 0 : Math.max(0, Math.min(6, seatRow.shopLevel));

            // Tier-reactive border/badge palette (1=silver, 2=emerald, 3=cyan, 4=violet, 5=gold, 6=crimson-gold)
            int tierTextCol = 0xfff1f5f9;
            int tierBgCol = 0xd90f172a;
            int tierRimCol = 0xa6cbd5e1;
            if (shopTier == 2) { tierTextCol = 0xffa7f3d0; tierBgCol = 0xe6064e3b; tierRimCol = 0xff34d399; }
            else if (shopTier == 3) { tierTextCol = 0xffe0f2fe; tierBgCol = 0xe60c4a6e; tierRimCol = 0xff38bdf8; }
            else if (shopTier == 4) { tierTextCol = 0xfffaf5ff; tierBgCol = 0xeb581c87; tierRimCol = 0xffd8b4fe; }
            else if (shopTier == 5) { tierTextCol = 0xff171002; tierBgCol = 0xfffacc15; tierRimCol = 0xfffef08a; }
            else if (shopTier >= 6) { tierTextCol = 0xfffffbeb; tierBgCol = 0xf2ea580c; tierRimCol = 0xfffde047; }

            // Outer slot wrapper aligned 1:1 with native avatar pitch; inner strip hugs TOP (~45%) leaving bottom 55% open!
            boolean prepView = "bonds".equals(effectiveView);
            List<BattleCaptureState.BondStatus> chips = companionChips(seatRow.bonds, prepView, isKo);
            BattleCaptureState.BossPlayerRow bossRow = bossBySeat.get(seatRow.seat);
            // Cache only render inputs, never the raw report. A changed seat need not rebuild peers.
            List<Object> rowKey = new ArrayList<>(java.util.Arrays.asList(effectiveView, snap.phase, hudTheme,
                    minimal, compPxLg, compPxSm, getResources().getDisplayMetrics().density, slotPitchPx, i == rowLimit - 1,
                    seatRow.seat, seatRow.isSelf, seatRow.bondsPending, isKo, shopTier, alive, unready, seatRow.connState, seatRow.gameState,
                    seatRow.eliminated, seatRow.strategist, seatRow.deployedCount, seatRow.goldenCount, cumLeaked, cumAssisted,
                    leakRow != null ? leakRow.leaked : -1, leakRow != null ? leakRow.assisted : -1,
                    leakRow != null && leakRow.leakKnown, bossRow == null ? 0 : bossRow.damage,
                    bossRow == null ? 0 : bossRow.bossHpPct, bossRow != null && bossRow.isLowerBound,
                    snap.boss != null && snap.boss.teamDamage > 0));
            for (BattleCaptureState.BondStatus chip : chips) {
                rowKey.add(companionBondLabel(chip)); rowKey.add(chip.active); rowKey.add(clashingCores.contains(chip.name));
            }
            LinearLayout slotHolder = (LinearLayout) leftCompanionView.getChildAt(i);
            if (slotHolder != null && rowKey.equals(slotHolder.getTag())) continue;
            if (slotHolder == null) slotHolder = new LinearLayout(this);
            else slotHolder.removeAllViews();
            slotHolder.setTag(rowKey);
            slotHolder.setOrientation(LinearLayout.VERTICAL);
            slotHolder.setGravity(Gravity.TOP | Gravity.LEFT);

            LinearLayout rowContainer = new LinearLayout(this);
            rowContainer.setOrientation(LinearLayout.HORIZONTAL);
            rowContainer.setGravity(Gravity.CENTER_VERTICAL);
            if (isKo) rowContainer.setAlpha(0.62f);

            if (isLeakAlert) {
                rowContainer.setBackground(gradientFadeBackground(
                    new int[] { 0xe5581020, 0xaa280a12, 0x24280a12 },
                    2,
                    0
                ));
            } else if (minimal) {
                rowContainer.setBackground(gradientFadeBackground(
                    new int[] { 0xe0060a12, 0xb8060a12, 0x28060a12 },
                    2,
                    0
                ));
            } else {
                rowContainer.setBackground(background(pal.glassBg, 3, pal.line));
            }

            boolean isPrepSoloRow = "bonds".equals(effectiveView)
                && "prep".equals(snap.phase)
                && alive >= 2
                && !seatRow.eliminated
                && seatRow.connState == 1
                && seatRow.gameState != 3
                && unready == 1;
            View accentBar = new View(this);
            accentBar.setBackgroundColor(isLeakAlert ? pal.danger : (isPrepSoloRow ? 0xfff59e0b : (seatRow.isSelf ? pal.accent : tierRimCol)));
            rowContainer.addView(accentBar, new LinearLayout.LayoutParams(dp(3), -1));

            LinearLayout content = new LinearLayout(this);
            content.setOrientation(LinearLayout.VERTICAL);
            content.setGravity(Gravity.CENTER_VERTICAL);
            content.setPadding(dp(5), dp(2), dp(7), dp(2));

            // Top line: Tier-reactive [X本] badge + inline status pills (NO redundant "1席/2席"!)
            LinearLayout topLine = new LinearLayout(this);
            topLine.setOrientation(LinearLayout.HORIZONTAL);
            topLine.setGravity(Gravity.CENTER_VERTICAL);

            TextView lvlBadge = new TextView(this);
            lvlBadge.setText(isKo ? "淘汰" : (shopTier > 0 ? (shopTier + "本") : "备战"));
            lvlBadge.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxLg);
            lvlBadge.setTypeface(prtsNumeric(true));
            lvlBadge.setGravity(Gravity.CENTER);
            lvlBadge.setIncludeFontPadding(false);
            lvlBadge.setSingleLine(true);
            lvlBadge.setPadding(dp(4), dp(1), dp(4), dp(1));
            if (isKo) {
                lvlBadge.setTextColor(pal.muted);
                lvlBadge.setBackground(background(0x380f172a, 2, 0x6694a3b8));
            } else {
                lvlBadge.setTextColor(tierTextCol);
                lvlBadge.setBackground(background(tierBgCol, 2, tierRimCol));
            }
            topLine.addView(lvlBadge, new LinearLayout.LayoutParams(-2, -2));

            TextView rightBadge = new TextView(this);
            rightBadge.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxLg);
            rightBadge.setTypeface(prtsNumeric(true));
            rightBadge.setFontFeatureSettings("tnum");
            rightBadge.setGravity(Gravity.CENTER);
            rightBadge.setIncludeFontPadding(false);
            rightBadge.setSingleLine(true);
            rightBadge.setMaxWidth(dp(156));
            if (minimal) rightBadge.setShadowLayer(3f, 0f, 1f, 0xf2000000);

            if (prepView) {
                if (!isKo && seatRow.strategist != null && !seatRow.strategist.isEmpty()) {
                    TextView stratTv = new TextView(this);
                    stratTv.setText(seatRow.strategist);
                    stratTv.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    stratTv.setTypeface(prtsSans(true));
                    stratTv.setGravity(Gravity.CENTER_VERTICAL);
                    stratTv.setIncludeFontPadding(false);
                    stratTv.setTextColor(pal.textSec);
                    stratTv.setSingleLine(true);
                    stratTv.setEllipsize(TextUtils.TruncateAt.END);
                    stratTv.setMaxWidth(dp(54));
                    if (minimal) stratTv.setShadowLayer(3f, 0f, 1f, 0xf2000000);
                    LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(-2, -2);
                    stLp.leftMargin = dp(4);
                    topLine.addView(stratTv, stLp);
                }
                if (!isKo && seatRow.deployedCount > 0) {
                    TextView popTv = new TextView(this);
                    popTv.setText(seatRow.goldenCount > 0
                        ? (seatRow.deployedCount + "人★" + seatRow.goldenCount)
                        : (seatRow.deployedCount + "人"));
                    popTv.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    popTv.setTypeface(prtsNumeric(true));
                    popTv.setGravity(Gravity.CENTER_VERTICAL);
                    popTv.setIncludeFontPadding(false);
                    popTv.setTextColor(seatRow.goldenCount > 0 ? 0xfffde047 : pal.sec);
                    popTv.setSingleLine(true);
                    if (minimal) popTv.setShadowLayer(3f, 0f, 1f, 0xf2000000);
                    LinearLayout.LayoutParams popLp = new LinearLayout.LayoutParams(-2, -2);
                    popLp.leftMargin = dp(3);
                    topLine.addView(popTv, popLp);
                }
                if (!isKo && cumLeaked > 0) {
                    TextView lkPill = new TextView(this);
                    lkPill.setText("漏-" + cumLeaked);
                    lkPill.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    lkPill.setTypeface(prtsNumeric(true));
                    lkPill.setGravity(Gravity.CENTER);
                    lkPill.setIncludeFontPadding(false);
                    lkPill.setTextColor(0xfffecdd3);
                    lkPill.setPadding(dp(3), dp(1), dp(3), dp(1));
                    lkPill.setBackground(background(0x3dff4d6d, 2, 0xa8ff4d6d));
                    LinearLayout.LayoutParams lkLp = new LinearLayout.LayoutParams(-2, -2);
                    lkLp.leftMargin = dp(4);
                    topLine.addView(lkPill, lkLp);
                }
                if (!isKo && cumAssisted > 0) {
                    TextView asPill = new TextView(this);
                    asPill.setText("兜+" + cumAssisted);
                    asPill.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    asPill.setTypeface(prtsNumeric(true));
                    asPill.setGravity(Gravity.CENTER);
                    asPill.setIncludeFontPadding(false);
                    asPill.setTextColor(0xffa7f3d0);
                    asPill.setPadding(dp(3), dp(1), dp(3), dp(1));
                    asPill.setBackground(background(0x332ee59d, 2, 0x8f2ee59d));
                    LinearLayout.LayoutParams asLp = new LinearLayout.LayoutParams(-2, -2);
                    asLp.leftMargin = dp(3);
                    topLine.addView(asPill, asLp);
                }
                boolean prepBadgeShown = false;
                boolean seatReady = false;
                if ("prep".equals(snap.phase) && alive >= 2 && !seatRow.eliminated && seatRow.connState >= 1 && seatRow.connState <= 3) {
                    boolean online = seatRow.connState == 1;
                    boolean ready = online && seatRow.gameState == 3;
                    boolean last = online && !ready && unready == 1;
                    seatReady = ready;
                    prepBadgeShown = true;
                    rightBadge.setText(!online ? (seatRow.connState == 2 ? "断线中" : "已退出") : ready ? "✓ 就绪" : "未准备");
                    int color = ready ? pal.ok : last ? 0xffd6ac67 : pal.muted;
                    rightBadge.setTextColor(color);
                    rightBadge.setPadding(dp(4), dp(1), dp(4), dp(1));
                    rightBadge.setBackground(background(withAlpha(color, last ? 0x33 : 0x18), 2, withAlpha(color, last ? 0xa0 : 0x55)));
                    LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(-2, -2);
                    badgeParams.leftMargin = dp(4);
                    topLine.addView(rightBadge, badgeParams);
                }
                content.addView(topLine, new LinearLayout.LayoutParams(-2, -2));

                if (shouldShowPickingPlaceholder(isKo, chips.size(), prepBadgeShown, seatReady, seatRow.deployedCount)) {
                    TextView pickTv = new TextView(this);
                    pickTv.setText("选牌中");
                    pickTv.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    pickTv.setGravity(Gravity.CENTER_VERTICAL);
                    pickTv.setIncludeFontPadding(false);
                    pickTv.setTextColor(pal.muted);
                    pickTv.setSingleLine(true);
                    LinearLayout.LayoutParams pkLp = new LinearLayout.LayoutParams(-2, -2);
                    pkLp.leftMargin = dp(4);
                    topLine.addView(pickTv, pkLp);
                }
            } else if ("leak".equals(effectiveView)) {
                int leaked = leakRow != null ? Math.max(0, leakRow.leaked) : 0;
                int assisted = leakRow != null ? Math.max(0, leakRow.assisted) : 0;
                float pct;
                int barCol;
                if (leaked > 0) {
                    rightBadge.setText(isKo ? ("淘汰·漏-" + leaked) : ("漏 -" + leaked));
                    rightBadge.setTextColor(0xfffda4af);
                    pct = Math.min(100f, Math.max(18f, leaked * 22f));
                    barCol = 0xffff4d6d;
                } else if (assisted > 0) {
                    rightBadge.setText(isKo ? ("淘汰·兜+" + assisted) : ("兜 +" + assisted));
                    rightBadge.setTextColor(0xff6ee7b7);
                    pct = Math.min(100f, Math.max(16f, assisted * 18f));
                    barCol = 0xff2ee59d;
                } else if (isKo) {
                    rightBadge.setText("已淘汰");
                    rightBadge.setTextColor(0xffcbd5e1);
                    pct = 0f;
                    barCol = 0x00000000;
                } else if (leakRow == null || !leakRow.leakKnown) {
                    rightBadge.setText("待结算");
                    rightBadge.setTextColor(pal.muted);
                    pct = 0f;
                    barCol = 0x00000000;
                } else {
                    rightBadge.setText("零漏稳守");
                    rightBadge.setTextColor(pal.textSec);
                    pct = 12f;
                    barCol = withAlpha(pal.ok, 0x80);
                }
                LinearLayout.LayoutParams rbLp = new LinearLayout.LayoutParams(-2, -2);
                rbLp.leftMargin = dp(6);
                topLine.addView(rightBadge, rbLp);
                content.addView(topLine, new LinearLayout.LayoutParams(-2, -2));
                content.addView(buildCompanionMeterBar(pct, barCol));
            } else {
                // R14+ Boss FFXIV ACT style 4-player DPS bar
                BattleCaptureState.BossPlayerRow bp = bossBySeat.get(seatRow.seat);
                int dmg = bp != null ? Math.max(0, bp.damage) : 0;
                int bossHpPct = bp != null ? bp.bossHpPct : 0;
                String pfx = bp != null && bp.isLowerBound ? "≥" : "";
                int seatColor = seatRow.isSelf ? 0xffffd83d : dpsPeerColors[(Math.max(1, seatRow.seat) - 1) % dpsPeerColors.length];
                boolean teamHasBossDmg = snap.boss != null && snap.boss.teamDamage > 0;
                if (isKo && dmg <= 0) {
                    rightBadge.setText("已淘汰");
                    rightBadge.setTextColor(0xffcbd5e1);
                } else if (isKo) {
                    rightBadge.setText(String.format(Locale.US, "%s%s (%s%d%%)", pfx, formatCompanionDamageCn(dmg), pfx, bossHpPct));
                    rightBadge.setTextColor(seatColor);
                } else if (dmg > 0) {
                    rightBadge.setText(String.format(Locale.US, "%s%s · %s%d%%", pfx, formatCompanionDamageCn(dmg), pfx, bossHpPct));
                    rightBadge.setTextColor(bossHpPct < 20 ? 0xfffbbf24 : seatColor);
                } else if (teamHasBossDmg || "boss".equals(snap.phase)) {
                    rightBadge.setText("伤害未能达到触发要求");
                    rightBadge.setTextColor(0xffcbd5e1);
                } else {
                    rightBadge.setText("待首领交战");
                    rightBadge.setTextColor(pal.muted);
                }
                LinearLayout.LayoutParams rbLp = new LinearLayout.LayoutParams(-2, -2);
                rbLp.leftMargin = dp(6);
                topLine.addView(rightBadge, rbLp);
                content.addView(topLine, new LinearLayout.LayoutParams(-2, -2));
                float pct = dmg > 0 ? Math.max(6f, Math.min(100f, bossHpPct * 2.1f)) : 0f;
                content.addView(buildCompanionMeterBar(pct, seatColor));
            }

            // Leave the status and meter intact. All three views use the same
            // layer totals, never a synthetic progress fraction for active bonds.
            if (!chips.isEmpty()) {
                LinearLayout bondLine = new LinearLayout(this);
                bondLine.setGravity(Gravity.CENTER_VERTICAL);
                if (seatRow.bondsPending && !isKo) {
                    TextView pending = new TextView(this);
                    pending.setText("待同步");
                    pending.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    pending.setTextColor(pal.muted);
                    pending.setIncludeFontPadding(false);
                    pending.setSingleLine(true);
                    bondLine.addView(pending);
                }
                for (BattleCaptureState.BondStatus bs : chips) {
                    boolean clash = bs.active && !isKo && clashingCores.contains(bs.name);
                    TextView chip = new TextView(this);
                    chip.setText(companionBondLabel(bs) + (clash ? "撞" : ""));
                    chip.setTextSize(TypedValue.COMPLEX_UNIT_PX, compPxSm);
                    chip.setTypeface(prtsSans(true));
                    chip.setGravity(Gravity.CENTER);
                    chip.setIncludeFontPadding(false);
                    chip.setSingleLine(true);
                    int pad = Math.min(dp(3), Math.max(2, Math.round(compPxSm * 0.35f)));
                    chip.setPadding(pad, dp(1), pad, dp(1));
                    chip.setTextColor(!bs.active ? 0xffbae6fd : clash ? 0xfffed7aa : pal.text);
                    chip.setBackground(!bs.active ? background(0x1f38bdf8, 2, 0x7a7dd3fc)
                        : clash ? background(0x42fb923c, 2, 0xb8fb923c) : background(0x22ffffff, 2, 0x33ffffff));
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
                    if (bondLine.getChildCount() > 0) lp.leftMargin = pad;
                    bondLine.addView(chip, lp);
                }
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
                lp.topMargin = Math.min(dp(2), Math.max(1, Math.round(compPxSm * 0.22f)));
                content.addView(bondLine, lp);
            }
            rowContainer.addView(content, new LinearLayout.LayoutParams(-2, -2));
            slotHolder.addView(rowContainer, new LinearLayout.LayoutParams(-2, -2));
            LinearLayout.LayoutParams slotLp = new LinearLayout.LayoutParams(-2, i < rowLimit - 1 ? slotPitchPx : -2);
            if (slotHolder.getParent() == null) leftCompanionView.addView(slotHolder, slotLp);
            else if (slotHolder.getLayoutParams().height != slotLp.height) slotHolder.setLayoutParams(slotLp);
        }

        if (!visiblePickWindow(leftCompanionView) || oldX != leftCompanionParams.x
                || oldY != leftCompanionParams.y || oldAlpha != leftCompanionParams.alpha) {
            leftCompanionView.setVisibility(View.VISIBLE);
            try {
                addOrUpdateOverlayWindow(leftCompanionView, leftCompanionParams);
            } catch (RuntimeException failure) {
                detachLeftCompanion();
                publishLeftWindow(LeftDecision.WINDOW_ERROR, failure);
                return;
            }
            reconcilePassThroughOverlayAlphas(null, null);
        }
        publishLeftWindow(decision, null);
    }

    private LinearLayout buildCompanionMeterBar(float fillPct, int fillColor) {
        LinearLayout track = new LinearLayout(this);
        track.setOrientation(LinearLayout.HORIZONTAL);
        track.setBackground(background(0x24ffffff, 2, 0x00000000));
        float clamped = Math.max(0f, Math.min(100f, fillPct));
        if (clamped > 0f) {
            View fill = new View(this);
            fill.setBackground(background(fillColor, 2, fillColor));
            track.addView(fill, new LinearLayout.LayoutParams(0, -1, clamped));
        }
        if (clamped < 100f) {
            track.addView(new View(this), new LinearLayout.LayoutParams(0, -1, 100f - clamped));
        }
        // 严禁在 WRAP_CONTENT 悬浮窗内使用 MATCH_PARENT(-1)，否则 WindowManager 会把左框撑爆至全屏并强制将 x 归零压住头像
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(106), dp(4));
        lp.topMargin = dp(3);
        track.setLayoutParams(lp);
        return track;
    }

    // ===== Layer 3: 悬浮球与右侧抽屉 =====

    static int normalizeCutoutMarginPct(int pct) {
        return Math.max(-1, Math.min(12, pct));
    }

    static void setCutoutMarginPct(Context context, int pct) {
        prepareCalibration(context);
        applyCalibrationPatch(context, new JSONObject(Collections.singletonMap("cutoutMarginPct", pct)));
    }

    private static void refreshCalibration(boolean edited) {
        if (active == null) return;
        mainHandler().post(() -> {
            OverlayService s = active;
            if (s == null) return;
            if (edited && s.pickLayer != null) s.endCalibration("设置已改变，请重新取点");
            s.refreshLeftCompanion();
            s.refreshShopOverlay();
            s.notifyWebHudPrefsChanged();
        });
    }

    private static void updateShopHighlight(boolean enabled) {
        if (shopHighlight == enabled) return;
        shopHighlight = enabled;
        interruptVisualSampling();
    }

    static void setShopHighlightEnabled(Context context, boolean enabled) {
        ensureHudPrefsLoaded(context);
        updateShopHighlight(enabled);
        savePrefBool(context, "shopHighlight", enabled);
        mainHandler().post(() -> {
            if (active != null) {
                active.refreshShopOverlay();
                active.notifyWebHudPrefsChanged();
            }
        });
    }

    private static Set<String> readTargetNames(JSONObject obj, String key, boolean isEquip) {
        org.json.JSONArray values = obj.optJSONArray(key);
        Set<String> names = new HashSet<>();
        if (values != null) for (int i = 0; i < values.length(); i++) {
            String raw = values.optString(i, "");
            String name = isEquip
                ? AndroidOverlayGeometry.cleanEquipName(raw)
                : StrongholdEnemyCatalog.normalizeOperatorName(raw);
            if (!name.isEmpty()) names.add(name);
        }
        return names;
    }

    private static void applyShopTargetsJsonSync(String json) {
        try {
            JSONObject obj = new JSONObject(json);
            // A process restart may reuse a local match number. Restore preferences only.
            JSONObject savedRules = obj.optJSONObject("liveRules");
            if (savedRules != null) savedRules.remove("matchSerial");
            shopTargetUpdate(obj).run();
            // 仅首次加载时兼容旧偏好。运行中排队的目标快照不能改写独立开关。
            shopHighlight = obj.optBoolean("enabled", shopHighlight);
        } catch (org.json.JSONException ignored) {}
    }

    static final class ShopRules {
        final int matchSerial;
        final Set<String> selected, excluded, bannedCovenants, bannedOperators;

        ShopRules(JSONObject rules) {
            matchSerial = rules.optInt("matchSerial", -1);
            selected = readTargetNames(rules, "selected", false);
            excluded = readTargetNames(rules, "excluded", false);
            bannedCovenants = readTargetNames(rules, "bannedCovenants", false);
            bannedOperators = readTargetNames(rules, "bannedOperators", false);
        }
    }

    static Runnable shopTargetUpdate(JSONObject obj) {
        Set<String> core = readTargetNames(obj, "coreNames", false);
        Set<String> transition = readTargetNames(obj, "transitionNames", false);
        Set<String> hold = readTargetNames(obj, "holdNames", false);
        Set<String> equips = readTargetNames(obj, "equipNames", true);
        Set<String> covenants = readTargetNames(obj, "covenantNames", false);
        Set<String> banned = readTargetNames(obj, "bannedNames", false);
        JSONObject rules = obj.optJSONObject("liveRules");
        ShopRules nextRules = rules == null ? null : new ShopRules(rules);
        boolean hasAutoTriple = obj.has("autoTriple");
        boolean nextAutoTriple = obj.optBoolean("autoTriple", shopAutoTriple);
        boolean nextAutoTrackBoardNonGold = obj.optBoolean("autoTrackBoardNonGold", true);
        boolean hasStopOnGold = obj.has("stopOnGold");
        boolean nextStopOnGold = obj.optBoolean("stopOnGold", shopStopOnGold);
        return () -> {
            coreNames = core;
            transitionNames = transition;
            holdNames = hold;
            equipNames = equips;
            covenantNames = covenants;
            bannedNames = banned;
            shopRules = nextRules;
            if (hasAutoTriple) shopAutoTriple = nextAutoTriple;
            shopAutoTrackBoardNonGold = nextAutoTrackBoardNonGold;
            if (hasStopOnGold) shopStopOnGold = nextStopOnGold;
        };
    }

    static void setShopTargetsFromBridge(String json) {
        setShopTargetsFromBridge(active, json);
    }

    static void setShopTargetsFromBridge(Context context, String json) {
        if (json == null || json.isEmpty()) return;
        try {
            Runnable update = shopTargetUpdate(new JSONObject(json));
            savePrefString(context, PREF_SHOP_TARGETS_JSON, json);
            mainHandler().post(() -> {
                update.run();
                if (active != null) active.refreshShopOverlay();
            });
        } catch (org.json.JSONException ignored) {}
    }

    static void setOverlayCalibrationFromBridge(Context context, String json) {
        setOverlayCalibrationFromBridge(context, json, false);
    }

    static void setOverlayCalibrationFromBridge(Context context, String json, boolean overlay) {
        prepareCalibration(context);
        if (json == null || json.isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(json);
            if (obj.has("pickTarget")) {
                String target = obj.optString("pickTarget");
                OverlayService owner = active;
                if (overlay && owner != null && ("left".equals(target) || "shop".equals(target))) {
                    String expected = obj.optString("expectedScreen", null);
                    mainHandler().post(() -> { if (active == owner) owner.requestPointPick("left".equals(target), expected); });
                } else synchronized (HUD_PREFS_LOCK) { calibration.notice = "请在游戏悬浮窗内点「校准框位」"; }
                return;
            }
            applyCalibrationPatch(context, obj);
        } catch (org.json.JSONException ignored) {}
    }

    private static void applyCalibrationPatch(Context context, JSONObject obj) {
        boolean edited;
        synchronized (HUD_PREFS_LOCK) {
            OverlayService service = active;
            boolean newLock = (obj.optBoolean("leftPositionLocked") && !calibration.left.locked())
                    || (obj.optBoolean(PREF_SHOP_LOCKED) && !calibration.shop.locked());
            if (context != null && newLock && (service == null || !service.calibrationReady())) {
                calibration.notice = "请在可见的游戏画面中锁定";
                edited = false;
            } else edited = calibration.patch(obj);
            if (edited) {
                interruptVisualSampling();
                saveCalibration(context);
            }
        }
        refreshCalibration(edited);
    }

    static Map<Integer, String> computeShopHighlights(BattleCaptureState.TelemetrySnapshot snap,
            Set<String> core, Set<String> transition, Set<String> hold,
            Set<String> equips, Set<String> covenants, boolean autoTriple, boolean autoTrackBoardNonGold,
            boolean stopOnGold, Set<String> banned) {
        return computeShopHighlights(snap, core, transition, hold, equips, covenants,
                autoTriple, autoTrackBoardNonGold, stopOnGold, banned, null);
    }

    static Map<Integer, String> computeShopHighlights(BattleCaptureState.TelemetrySnapshot snap,
            Set<String> core, Set<String> transition, Set<String> hold,
            Set<String> equips, Set<String> covenants, boolean autoTriple, boolean autoTrackBoardNonGold,
            boolean stopOnGold, Set<String> banned, ShopRules rules) {
        Map<Integer, String> matches = new HashMap<>();
        if (snap == null || !snap.inMatch()
                || !("prep".equals(snap.phase) || "special_prep".equals(snap.phase))) return matches;
        boolean sameMatch = rules != null && rules.matchSerial == snap.matchId;
        Set<String> restrictedBonds = sameMatch ? rules.bannedCovenants : snap.bannedCovenants;
        for (BattleCaptureState.ShopGoodSnapshot good : snap.selfShopGoods) {
            if (good.purchased || good.unavailable) continue;
            if (good.isEquip) {
                String cleanEq = AndroidOverlayGeometry.cleanEquipName(good.name);
                String normEq = StrongholdEnemyCatalog.normalizeOperatorName(good.name);
                if (cleanEq.isEmpty() && normEq.isEmpty()) continue;
                if (equips.contains(cleanEq) || equips.contains(normEq)) {
                    matches.put(AndroidOverlayGeometry.resolveVisualShopSlot(good.slot), "目标装备");
                }
                continue;
            }
            String name = StrongholdEnemyCatalog.normalizeOperatorName(good.name);
            boolean golden = snap.selfGoldenNames.contains(name);
            if (name.isEmpty() || (stopOnGold && golden)) continue;
            boolean covenantMatch = covenants.contains(name);
            if (rules == null) {
                if (banned.contains(name) || (!good.covenants.isEmpty() && restrictedBonds.containsAll(good.covenants))) continue;
            } else {
                if (sameMatch && (rules.bannedOperators.contains(name) || rules.bannedOperators.contains(good.charId))) continue;
                if (!good.covenants.isEmpty()) {
                    boolean available = false;
                    covenantMatch = false;
                    for (String bond : good.covenants) {
                        if (restrictedBonds.contains(bond)) continue;
                        available = true;
                        if (rules.selected.contains(bond)) covenantMatch = true;
                    }
                    if (!available) continue;
                } else if (sameMatch && banned.contains(name)) continue;
                if (rules.excluded.contains(name) || rules.excluded.contains(good.charId)) covenantMatch = false;
            }
            int owned = snap.selfOwnedCounts.getOrDefault(name, 0);
            String label;
            if (hold.contains(name)) label = "留牌观察";
            else if (autoTriple && !golden && owned >= Math.max(1, StrongholdEnemyCatalog.upgradeNum(name) - 1)) label = "差1追金";
            else if (core.contains(name)) label = "核心必抓";
            else if (transition.contains(name)) label = "过渡推荐";
            else if (autoTrackBoardNonGold && !golden && owned >= 1) label = "场上未精锐";
            else if (!golden && covenantMatch) label = "凑盟约";
            else continue;
            matches.put(AndroidOverlayGeometry.resolveVisualShopSlot(good.slot), label);
        }
        return matches;
    }

    private void detachShopOverlay() {
        lastShopRender = null;
        if (shopOverlayParams == null && !isOverlayWindowAdded(shopOverlayView)) return;
        shopOverlayView.matches = Collections.emptyMap();
        shopOverlayView.setVisibility(View.GONE);
        removeOverlayWindow(shopOverlayView, true);
        shopOverlayParams = null;
        if (firstFrameBar != null && !visiblePickWindow(leftCompanionView)) removeFirstFrameBar();
        reconcilePassThroughOverlayAlphas(null, null);
    }

    private int previewRows() {
        BattleCaptureState.TelemetrySnapshot snap = liveTelemetry;
        int rows = frames.live(snap) && snap.cumulativeLeak != null
                ? filterPopulatedCompanionSeats(snap.cumulativeLeak.seats).size() : 0;
        return AndroidOverlayGeometry.previewRows(rows);
    }

    private void calibrationNotice(String text) {
        synchronized (HUD_PREFS_LOCK) { calibration.notice = text; }
        notifyWebHudPrefsChanged();
    }

    private boolean unlockedDisplay() {
        android.app.KeyguardManager keyguard = (android.app.KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        return keyguard != null && !keyguard.isKeyguardLocked();
    }

    static final class FirstFrameConfirmation {
        volatile boolean firstFrameConfirmed;
        boolean skipped;

        boolean acceptLocks(OverlayCalibrationState state) {
            if (firstFrameConfirmed || !(state.left.locked() || state.shop.locked())) return false;
            confirm();
            return true;
        }

        void confirm() { firstFrameConfirmed = true; }
        void startPick() { skipped = true; }

        boolean shouldAsk(boolean ready, boolean leftVisible, boolean shopVisible) {
            return !firstFrameConfirmed && !skipped && ready && (leftVisible || shopVisible);
        }
    }

    static final class FlyingWaveAlert {
        final String roundKey, label, summary;

        FlyingWaveAlert(String roundKey, int round, BattleCaptureState.EnemyCount lead, int kinds) {
            this.roundKey = roundKey;
            label = "R" + (round < 10 ? "0" : "") + round + " 飞行怪";
            summary = lead.name + " ×" + lead.count + (kinds > 1 ? " 等" + kinds + "种" : "");
        }
    }

    static FlyingWaveAlert flyingWaveAlert(BattleCaptureState.TelemetrySnapshot snap, String dismissedRoundKey) {
        if (snap == null || !snap.inMatch() || snap.allWaves == null || snap.forecastRound < snap.currentRound) return null;
        for (BattleCaptureState.RoundWave wave : snap.allWaves) {
            if (wave.round != snap.forecastRound) continue;
            String roundKey = wave.matchKey + ":" + wave.round;
            if (wave.matchKey.isEmpty() || roundKey.equals(dismissedRoundKey)) return null;
            BattleCaptureState.EnemyCount lead = null;
            int kinds = 0;
            for (BattleCaptureState.EnemyCount enemy : wave.enemies) {
                if (enemy.count <= 0 || !StrongholdEnemyCatalog.isFlying(enemy.enemyId)) continue;
                if (lead == null) lead = enemy;
                kinds++;
            }
            return lead == null ? null : new FlyingWaveAlert(roundKey, wave.round, lead, kinds);
        }
        return null;
    }

    private void removeFlyingBar() {
        if (flyingBar == null) return;
        safeRemoveView(flyingBar);
        flyingBar = null;
        flyingParams = null;
        flyingBarKey = "";
        if (stripLocked && !disposed) reconcilePassThroughOverlayAlphas(null, null);
        positionFirstFrameBar();
    }

    private void refreshFlyingBar() {
        FlyingWaveAlert alert = liveHudReady() && !leftMenuOpen && isOverlayWindowAdded(ribbonView)
                && ribbonView.getVisibility() == View.VISIBLE ? flyingWaveAlert(liveTelemetry, dismissedRoundKey) : null;
        if (alert == null) {
            removeFlyingBar();
            return;
        }
        int width = Math.min(usableWidth - 2 * ribbonParams.x, Math.min(dp(360), Math.max(dp(292), ribbonParams.width)));
        int y = ribbonParams.y + ribbonView.getMeasuredHeight();
        HudThemePalette pal = currentPalette();
        String key = alert.roundKey + "|" + alert.summary + "|" + width + "|" + y + "|" + ribbonParams.gravity
            + "|" + ribbonParams.x + "|" + hudAlertFontDp + "|" + pal.headBg + "|" + stripLocked;
        if (key.equals(flyingBarKey) && isOverlayWindowAdded(flyingBar)) return;

        LinearLayout bar = new LinearLayout(this);
        bar.setBackground(background(pal.headBg, 2, pal.line));
        bar.setGravity(Gravity.CENTER_VERTICAL);
        View stripe = new View(this);
        stripe.setBackgroundColor(pal.warn);
        bar.addView(stripe, new LinearLayout.LayoutParams(dp(3), -1));
        flyingBarText(bar, alert.label, pal.warn, false);
        flyingBarText(bar, alert.summary, pal.text, true);
        flyingBarText(bar, "注意防空", pal.text, false);
        if (!stripLocked) {
            TextView close = flyingBarText(bar, "×", pal.text, false);
            close.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 18);
            close.setMinimumWidth(dp(30));
            close.setContentDescription("关闭本波飞行怪提醒");
            close.setOnClickListener(v -> {
                if (bar != flyingBar) return;
                dismissedRoundKey = alert.roundKey;
                removeFlyingBar();
            });
        }
        WindowManager.LayoutParams lp = params(width, dp(26), false, !stripLocked);
        if (stripLocked) lp.alpha = ribbonParams.alpha;
        lp.gravity = ribbonParams.gravity;
        lp.x = ribbonParams.x;
        lp.y = y;
        safeRemoveView(flyingBar);
        flyingBar = bar;
        flyingParams = lp;
        flyingBarKey = key;
        try {
            if (stripLocked) reconcilePassThroughOverlayAlphas(null, null);
            addOrUpdateOverlayWindow(bar, lp);
            positionFirstFrameBar();
        } catch (RuntimeException unavailable) { removeFlyingBar(); }
    }

    private TextView flyingBarText(LinearLayout bar, String value, int color, boolean flexible) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextColor(color);
        text.setTypeface(prtsSans(!flexible));
        text.setGravity(flexible ? Gravity.START | Gravity.CENTER_VERTICAL : Gravity.CENTER);
        text.setPadding(dp(4), 0, dp(4), 0);
        text.setMaxLines(1);
        text.setEllipsize(TextUtils.TruncateAt.END);
        text.setTextSize(TypedValue.COMPLEX_UNIT_DIP, hudAlertFontDp);
        if (flexible) text.setAutoSizeTextTypeUniformWithConfiguration(9, hudAlertFontDp, 1, TypedValue.COMPLEX_UNIT_DIP);
        bar.addView(text, new LinearLayout.LayoutParams(flexible ? 0 : -2, -1, flexible ? 1 : 0));
        return text;
    }

    private int firstFrameBarY() {
        return ribbonParams.y + ribbonView.getMeasuredHeight() + dp(flyingBar == null ? 3 : 29);
    }

    private void positionFirstFrameBar() {
        if (firstFrameBar == null || !(firstFrameBar.getLayoutParams() instanceof WindowManager.LayoutParams)) return;
        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) firstFrameBar.getLayoutParams();
        lp.y = firstFrameBarY();
        updateOverlayWindowIfAdded(firstFrameBar, lp);
    }

    private boolean canAskFirstFrame() {
        return firstFrame.shouldAsk(liveHudReady() && !leftMenuOpen && !stripLocked && visiblePickWindow(ribbonView),
                visiblePickWindow(leftCompanionView), shopOverlayParams != null && visiblePickWindow(shopOverlayView));
    }

    private void redrawFirstFrameSource() {
        if (firstFrameBar != null || !canAskFirstFrame()) return;
        if (visiblePickWindow(leftCompanionView)) leftCompanionView.invalidate();
        else if (shopOverlayView != null) shopOverlayView.invalidate();
    }

    private void onLiveFrameDrawn() {
        if (firstFrame.firstFrameConfirmed || firstFrame.skipped || firstFrameCheckPosted || firstFrameBar != null) return;
        firstFrameCheckPosted = true;
        // 等本帧提交后再挂小窗，避免在 draw 里改 WindowManager 或把空货架当成首帧。
        mainHandler().post(() -> {
            firstFrameCheckPosted = false;
            if (active != this || disposed || firstFrameBar != null || !canAskFirstFrame()) return;
            HudThemePalette pal = currentPalette();
            LinearLayout bar = new LinearLayout(this);
            bar.setBackground(background(pal.solidBg, 2, pal.border));
            bar.setGravity(Gravity.CENTER_VERTICAL);
            View stripe = new View(this);
            stripe.setBackgroundColor(pal.accent);
            bar.addView(stripe, new LinearLayout.LayoutParams(dp(3), -1));
            firstFrameText(bar, "首次使用：当前贴框准确吗？", 14, pal.text);
            TextView ok = firstFrameText(bar, "位置准确", 6, pal.accentFg);
            ok.setBackground(background(pal.accent, 2, pal.accent));
            ok.setOnClickListener(v -> {
                if (bar != firstFrameBar) return;
                firstFrame.confirm();
                savePrefBool(this, PREF_FIRST_FRAME, true);
                removeFirstFrameBar();
            });
            TextView adjust = firstFrameText(bar, "有偏移 · 去校准", 9, pal.accent);
            adjust.setOnClickListener(v -> {
                if (bar != firstFrameBar || !canStartPick(measuredScreen.key(), true)) return;
                boolean left = shopOverlayParams == null || !visiblePickWindow(shopOverlayView);
                firstFrame.startPick();
                beginPointPick(left, true);
            });
            WindowManager.LayoutParams lp = params(Math.min(dp(370), usableWidth - dp(12)), dp(32), false, true);
            lp.gravity = ribbonParams.gravity;
            lp.x = ribbonParams.x;
            lp.y = firstFrameBarY();
            firstFrameBar = bar;
            try { addOrUpdateOverlayWindow(bar, lp); }
            catch (RuntimeException unavailable) { removeFirstFrameBar(); }
        });
    }

    private TextView firstFrameText(LinearLayout bar, String label, int weight, int color) {
        TextView text = new TextView(this);
        text.setText(label);
        text.setTextColor(color);
        text.setTypeface(prtsSans(true));
        text.setGravity(Gravity.CENTER);
        text.setMaxLines(1);
        text.setAutoSizeTextTypeUniformWithConfiguration(9, 12, 1, TypedValue.COMPLEX_UNIT_DIP);
        bar.addView(text, new LinearLayout.LayoutParams(0, -1, weight));
        return text;
    }

    private void removeFirstFrameBar() {
        if (firstFrameBar == null) return;
        safeRemoveView(firstFrameBar);
        firstFrameBar = null;
    }

    private void requestPointPick(boolean left, String expected) {
        if (canStartPick(expected, false)) beginPointPick(left, false);
    }

    private boolean canStartPick(String expected, boolean fromConfirmation) {
        if (pickLayer != null || disposed) return false;
        measureScreen();
        boolean sameScreen;
        synchronized (HUD_PREFS_LOCK) { sameScreen = calibration.matches(expected); }
        if (!sameScreen) { notifyWebHudPrefsChanged(); return false; }
        boolean visibleEntry = fromConfirmation ? visiblePickWindow(firstFrameBar) && canAskFirstFrame()
                : expanded && visiblePickWindow(panel);
        if (!visibility.canPick(calibrationReady(), visibleEntry, currentRules(this))
                || !unlockedDisplay() || !Settings.canDrawOverlays(this)) {
            calibrationNotice("请返回横屏游戏悬浮窗校准");
            return false;
        }
        return true;
    }

    private OverlayPointPick makeDraft(boolean left, int count) {
        AndroidOverlayGeometry.Position position = left ? calibration.left : calibration.shop;
        AndroidOverlayGeometry.ShopLayout layout = measuredScreen.resolve(position, calibration.margin, calibration.cal);
        return new OverlayPointPick(left, count, layout, calibration.revision);
    }

    private void beginPointPick(boolean left, boolean fromConfirmation) {
        ribbonCard.dismiss();
        removeFirstFrameBar();
        cancelOutsideDismiss();
        dismissLeftModeMenu();
        PrtsOcclusionAccessibilityService.reset();
        setPanelFocusable(false);
        cancelDrawerCheck();
        OverlayPointPick board, shelf;
        synchronized (HUD_PREFS_LOCK) {
            board = makeDraft(true, guideRows > 0 ? guideRows : previewRows());
            shelf = makeDraft(false, frames.previewSlots(liveTelemetry, guideSlots));
            calibration.notice = "";
        }
        try {
            pickLayer = new PickLayer(board, shelf, left, fromConfirmation);
            refreshLeftCompanion();
            detachShopOverlay();
            WindowManager.LayoutParams lp = params(fullScreenWidth, fullScreenHeight, true, true);
            lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
            lp.flags |= WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
            lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
                    | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN;
            applyFullscreenCutoutMode(lp);
            addOrUpdateOverlayWindow(pickLayer, lp);
            notifyWebHudPrefsChanged();
            refreshRibbonContent();
        } catch (RuntimeException failure) {
            endCalibration("");
            calibrationNotice("无法打开选点层，请检查悬浮窗权限");
        }
    }

    private static boolean visiblePickWindow(View view) {
        return view != null && view.isAttachedToWindow() && view.isShown() && view.getWindowVisibility() == View.VISIBLE;
    }

    private void endCalibration(String notice) {
        PickLayer closing = pickLayer;
        if (closing == null) return;
        pickLayer = null;
        cancelOutsideDismiss();
        if (panel != null && expanded && shouldShowFloatingChrome()) {
            panel.setVisibility(View.VISIBLE);
            if (web == null && !drawerFailed) attachFreshWebView();
            else if (drawerNotice != null) startDrawerCheck();
            wakePanel(true);
        }
        if (ribbonView != null) ribbonView.setVisibility(shouldShowFloatingChrome() && !isCurrentlyInBallMode()
                ? View.VISIBLE : View.INVISIBLE);
        closing.release();
        interruptVisualSampling();
        if (!notice.isEmpty()) synchronized (HUD_PREFS_LOCK) { calibration.notice = notice; }
        // Repaint the same drawer (including its tab and scroll position), never
        // reopen it from a delayed receipt after the user has already left it.
        if (active == this && !disposed) mainHandler().post(() -> {
            if (active != this || disposed || !hudInitialized) return;
            if (pickLayer == null) refreshStripAndBallContent();
            notifyWebHudPrefsChanged();
        });
    }

    /** A single window owns the toolbar, grid and touch surface for the entire session. */
    private final class PickLayer extends FrameLayout {
        private final OverlayPointPick board, shelf;
        private final boolean fromConfirmation;
        private volatile OverlayPointPick draft;
        private View heldButton;
        private boolean comparing;
        private OverlayPointPick.Step step = OverlayPointPick.Step.PERCENT;
        private int heldX, heldY, heldSize;
        private final OverlayPointPick.Gesture gesture;
        private final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        private final TextView prompt, values, stepToggle, count, confirm, undo, shopTab, leftTab;
        private final long attachDeadline;
        private long focusDeadline;
        private boolean drawn;
        private final int[] origin = new int[2];
        private Runnable unregisterBack;

        PickLayer(OverlayPointPick board, OverlayPointPick shelf, boolean left, boolean fromConfirmation) {
            super(OverlayService.this);
            this.board = board;
            this.shelf = shelf;
            this.fromConfirmation = fromConfirmation;
            draft = left ? board : shelf;
            attachDeadline = SystemClock.elapsedRealtime() + currentRules(OverlayService.this).calibrationVerifyTimeoutMs;
            gesture = new OverlayPointPick.Gesture(ViewConfiguration.get(getContext()).getScaledTouchSlop());
            setWillNotDraw(false);
            setMotionEventSplittingEnabled(false);
            HudThemePalette pal = currentPalette();
            LinearLayout tools = new LinearLayout(getContext());
            tools.setOrientation(LinearLayout.VERTICAL);
            tools.setMotionEventSplittingEnabled(false);
            tools.setClickable(true);
            tools.setBackground(background(pal.solidBg, 2, pal.border));
            tools.setPadding(dp(3), dp(3), dp(3), dp(3));
            LinearLayout bar = row(tools);
            leftTab = button(bar, "左框", () -> select(true));
            shopTab = button(bar, "商店框", () -> select(false));
            count = button(bar, "", () -> { draft.cycleCount(); updatePrompt(); });
            undo = button(bar, "撤销", () -> { draft.undo(); updatePrompt(); });
            button(bar, "归零", () -> { draft.resetGroup(); updatePrompt(); flash("已恢复本组默认微调，可撤销"); });
            button(bar, "取消", () -> endCalibration(""));
            confirm = button(bar, "锁定商店", this::applyDraft);

            LinearLayout adjust = row(tools);
            stepToggle = button(adjust, step.label, this::toggleStep);
            holdButton(adjust, "左移", -1, 0, 0);
            holdButton(adjust, "右移", 1, 0, 0);
            holdButton(adjust, "上移", 0, -1, 0);
            holdButton(adjust, "下移", 0, 1, 0);
            holdButton(adjust, "缩小", 0, 0, -1);
            holdButton(adjust, "放大", 0, 0, 1);
            holdButton(adjust, "按住对比", 0, 0, 0);
            values = label(tools, pal.sec);
            prompt = label(tools, pal.text);
            // Reserve the whole travel of the first portrait so the toolbar never moves under a held finger.
            AndroidOverlayGeometry.RectInt bounds = OverlayPointPick.toolbarBounds(measuredScreen,
                    AndroidOverlayGeometry.leftCompanionAvatarRect(board.layout, 0, board.count(),
                            board.current().withGroup(true, 120, 0, 115)));
            FrameLayout.LayoutParams box = new FrameLayout.LayoutParams(bounds.width, bounds.height, Gravity.TOP | Gravity.LEFT);
            box.leftMargin = bounds.x;
            box.topMargin = bounds.y;
            addView(tools, box);
            updatePrompt();
            if (board.pulledBack || shelf.pulledBack) flash("已拉回屏内，可直接两点重定");
        }

        private LinearLayout row(LinearLayout tools) {
            LinearLayout row = new LinearLayout(getContext());
            row.setMotionEventSplittingEnabled(false);
            tools.addView(row, new LinearLayout.LayoutParams(-1, 0, 2));
            return row;
        }

        private TextView label(LinearLayout tools, int color) {
            TextView view = new TextView(getContext());
            view.setMaxLines(1);
            view.setGravity(Gravity.CENTER);
            view.setAutoSizeTextTypeUniformWithConfiguration(9, 12, 1, TypedValue.COMPLEX_UNIT_DIP);
            view.setTextColor(color);
            view.setTypeface(prtsSans(true));
            tools.addView(view, new LinearLayout.LayoutParams(-1, 0, 1));
            return view;
        }

        private void flash(String message) {
            prompt.setText(message);
            postDelayed(() -> {
                if (pickLayer == this && message.contentEquals(prompt.getText())) updatePrompt();
            }, 2100);
        }

        private void select(boolean left) {
            stopHold();
            draft.retry();
            draft = left ? board : shelf;
            updatePrompt();
            notifyWebHudPrefsChanged();
        }

        private void toggleStep() {
            step = step == OverlayPointPick.Step.PERCENT ? OverlayPointPick.Step.UNIT : OverlayPointPick.Step.PERCENT;
            stepToggle.setText(step.label);
            refreshPreview();
            flash(step == OverlayPointPick.Step.UNIT ? "每次移动 1 格，点步长可切回百分比" : "每次移动约 0.1%，点步长可切到 1 格");
        }

        // A tap and a long press use the same first step. Repeats share its single undo checkpoint.
        private final Runnable repeat = new Runnable() {
            @Override public void run() {
                if (heldButton == null || pickLayer != PickLayer.this || !hasWindowFocus() || !isShown()
                        || !adjust(heldX, heldY, heldSize, false)) {
                    stopHold();
                    return;
                }
                postDelayed(this, 80);
            }
        };

        private void holdButton(LinearLayout row, String text, int dx, int dy, int ds) {
            boolean compare = dx == 0 && dy == 0 && ds == 0;
            TextView button = button(row, text, () -> {
                if (compare) flash("按住查看调整前的位置，松手恢复预览");
                else adjust(dx, dy, ds, true);
            });
            button.setOnTouchListener((v, event) -> {
                int action = event.getActionMasked();
                if (action == MotionEvent.ACTION_DOWN) {
                    stopHold();
                    if (pickLayer != this || !drawn || !hasWindowFocus()) return true;
                    heldButton = v;
                    v.setAlpha(.65f);
                    if (compare) {
                        comparing = true;
                        updatePrompt();
                    } else if (adjust(dx, dy, ds, true)) {
                        heldX = dx;
                        heldY = dy;
                        heldSize = ds;
                        postDelayed(repeat, ViewConfiguration.getLongPressTimeout());
                    } else stopHold();
                } else if (heldButton == v && !OverlayPointPick.keepHolding(action, event.getPointerCount(),
                        event.getX(), event.getY(), v.getWidth(), v.getHeight())) {
                    stopHold();
                }
                return true;
            });
        }

        private boolean adjust(int dx, int dy, int ds, boolean start) {
            if (!draft.adjust(dx, dy, ds, step, start)) {
                flash("已到可调边界");
                return false;
            }
            if (start) updatePrompt();
            else refreshPreview();
            return true;
        }

        private void stopHold() {
            if (heldButton == null) return;
            removeCallbacks(repeat);
            heldButton.setAlpha(1f);
            heldButton = null;
            if (comparing) {
                comparing = false;
                if (pickLayer == this) updatePrompt();
            }
        }

        private TextView button(LinearLayout bar, String text, Runnable action) {
            TextView button = new TextView(getContext());
            HudThemePalette pal = currentPalette();
            button.setText(text);
            button.setMaxLines(1);
            button.setGravity(Gravity.CENTER);
            button.setTypeface(prtsSans(true));
            button.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 12);
            button.setTextColor(pal.accent);
            button.setBackground(background(pal.cardBg, 2, pal.border));
            button.setOnClickListener(v -> { if (pickLayer == this) action.run(); });
            button.setAutoSizeTextTypeUniformWithConfiguration(9, 12, 1, TypedValue.COMPLEX_UNIT_DIP);
            LinearLayout.LayoutParams item = new LinearLayout.LayoutParams(0, -1, text.length() >= 4 ? 1.4f : 1f);
            item.setMargins(dp(1), dp(1), dp(1), dp(1));
            bar.addView(button, item);
            return button;
        }

        private boolean canFinish() {
            return draft.ready() && (draft.left || draft.acceptsShopCount(currentShopSlots()));
        }

        private void updatePrompt() {
            count.setText(draft.count() + (draft.left ? "人 ▸" : "槽 ▸"));
            boolean ready = canFinish();
            if (comparing) {
                prompt.setText("调整前的位置 · 松手返回预览");
            } else if (!ready && draft.ready()) {
                prompt.setText(currentShopSlots() == 0 ? "先选槽数或点卡槽1左上角，空位也算，不含升级" : "商店槽数已变，请核对槽数");
            } else prompt.setText(draft.prompt());
            HudThemePalette pal = currentPalette();
            shopTab.setBackground(background(draft.left ? pal.cardBg : pal.trackBg, 2, draft.left ? pal.border : pal.accent));
            leftTab.setBackground(background(draft.left ? pal.trackBg : pal.cardBg, 2, draft.left ? pal.sec : pal.border));
            leftTab.setTextColor(pal.sec);
            undo.setEnabled(draft.canUndo());
            undo.setTextColor(draft.canUndo() ? pal.accent : pal.muted);
            confirm.setText(draft.left ? "锁定左框" : "锁定商店");
            confirm.setEnabled(ready);
            confirm.setTextColor(ready ? pal.accentFg : pal.muted);
            confirm.setBackground(ready ? background(pal.accent, 2, pal.accent) : background(pal.cardBg, 2, pal.border));
            refreshPreview();
        }

        private void refreshPreview() {
            boolean otherEdited = (draft.left ? shelf : board).edited();
            values.setText(draft.values(comparing, step) + (otherEdited ? "    仅保存当前组" : "    长按连续调整"));
            updateExclusion();
            invalidate();
        }

        private void hideSystemBars() {
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController controller = getWindowInsetsController();
                if (controller == null) return;
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            } else {
                setSystemUiVisibility(SYSTEM_UI_FLAG_LAYOUT_STABLE | SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | SYSTEM_UI_FLAG_FULLSCREEN
                        | SYSTEM_UI_FLAG_HIDE_NAVIGATION | SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }
        }

        private void registerBackCallback() {
            if (Build.VERSION.SDK_INT < 33 || unregisterBack != null) return;
            try {
                OnBackInvokedDispatcher dispatcher = findOnBackInvokedDispatcher();
                if (dispatcher == null) return;
                OnBackInvokedCallback callback = () -> {
                    if (pickLayer == this) endCalibration("已取消取点");
                };
                dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, callback);
                unregisterBack = () -> dispatcher.unregisterOnBackInvokedCallback(callback);
            } catch (RuntimeException ignored) {} // 部分悬浮窗仅分发 KEYCODE_BACK。
        }

        private void unregisterBackCallback() {
            if (unregisterBack == null) return;
            try { unregisterBack.run(); } catch (RuntimeException ignored) {}
            unregisterBack = null;
        }

        @Override protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            hideSystemBars();
            registerBackCallback();
        }

        @Override protected void onLayout(boolean changed, int l, int t, int r, int b) {
            super.onLayout(changed, l, t, r, b);
            updateExclusion();
        }

        private void updateExclusion() {
            if (Build.VERSION.SDK_INT < 29 || getWidth() <= 0 || getHeight() <= 0) return;
            if (draft.left) { setSystemGestureExclusionRects(Collections.emptyList()); return; }
            AndroidOverlayGeometry.RectInt last = AndroidOverlayGeometry.computeShopSlotRect(draft.layout, 5, draft.displayed(comparing));
            getLocationOnScreen(origin);
            // 仅为末槽右下角留出侧滑避让区，底部强制系统手势仍由系统决定。
            AndroidOverlayGeometry.RectInt r = AndroidOverlayGeometry.shopGestureExclusion(getWidth(), getHeight(),
                    last.x + last.width - origin[0], dp(96), dp(120));
            setSystemGestureExclusionRects(Collections.singletonList(new Rect(r.x, r.y, r.x + r.width, r.y + r.height)));
        }

        private boolean coversDisplay() {
            getLocationOnScreen(origin);
            return getLayoutParams() instanceof WindowManager.LayoutParams && OverlayPointPick.coversScreen(
                    fullScreenWidth, fullScreenHeight, origin[0], origin[1], getWidth(), getHeight(),
                    ((WindowManager.LayoutParams) getLayoutParams()).flags);
        }

        boolean healthy(long now) {
            if (!manualWindowReady() || !unlockedDisplay()) return false;
            if (fromConfirmation ? expanded || isCurrentlyInBallMode() || !frames.live(liveTelemetry)
                    || "end".equals(liveTelemetry.phase) : !expanded) return false;
            if (!drawn) return now < attachDeadline;
            return visiblePickWindow(this) && coversDisplay() && (hasWindowFocus() || now < focusDeadline);
        }

        @Override public boolean onTouchEvent(MotionEvent event) {
            if (pickLayer != this || !drawn || !hasWindowFocus()) return true;
            float x = event.getRawX(), y = event.getRawY();
            if (gesture.accept(event.getActionMasked(), event.getPointerCount(), x, y)) {
                if (!healthy(SystemClock.elapsedRealtime())) { endCalibration("取点已中断"); return true; }
                draft.tap(x, y);
                performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
                updatePrompt();
            }
            return true;
        }

        @Override public boolean dispatchKeyEvent(android.view.KeyEvent event) {
            if (event.getKeyCode() != android.view.KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event);
            if (event.getAction() == android.view.KeyEvent.ACTION_UP && pickLayer == this) endCalibration("已取消取点");
            return true;
        }

        @Override protected void onDraw(android.graphics.Canvas canvas) {
            if (pickLayer != this) return;
            // 系统栏切换时，第一次布局可能尚未取得焦点或覆盖物理屏幕。
            if (!coversDisplay() || (!drawn && !hasWindowFocus())) {
                if (!drawn && SystemClock.elapsedRealtime() < attachDeadline) postInvalidateOnAnimation();
                else lost();
                return;
            }
            if (!drawn) {
                drawn = true;
                // Only hide the old surface once the touchable replacement has drawn.
                post(() -> {
                    if (pickLayer != this || !visiblePickWindow(this)) return;
                    if (panel != null && expanded) panel.setVisibility(View.INVISIBLE);
                    if (ribbonView != null) ribbonView.setVisibility(View.INVISIBLE);
                });
            }
            HudThemePalette pal = currentPalette();
            canvas.drawColor(withAlpha(pal.solidBg, 30));
            boolean shifted = origin[0] != 0 || origin[1] != 0;
            if (shifted) {
                canvas.save();
                canvas.translate(-origin[0], -origin[1]);
            }
            drawGuideFrames(canvas, paint, board.layout, board.displayed(comparing || !draft.left), board.count(),
                    shelf.layout, shelf.displayed(comparing || draft.left), shelf.count());
            if (!comparing && (draft.preview() == null || draft.hasFirst())) {
                if (draft.hasFirst()) marker(canvas, draft.firstX(), draft.firstY(), pal.ok, true);
                marker(canvas, draft.hintX(), draft.hintY(), draft.left ? pal.sec : pal.accent, false);
            }
            if (shifted) canvas.restore();
        }

        private void marker(android.graphics.Canvas canvas, float x, float y, int color, boolean fixed) {
            float radius = dp(8);
            paint.setStyle(android.graphics.Paint.Style.STROKE);
            paint.setColor(currentPalette().solidBg);
            paint.setStrokeWidth(dp(4));
            canvas.drawCircle(x, y, radius, paint);
            paint.setColor(color);
            paint.setStrokeWidth(dp(2));
            canvas.drawCircle(x, y, radius, paint);
            if (fixed) {
                paint.setStyle(android.graphics.Paint.Style.FILL);
                canvas.drawCircle(x, y, dp(4), paint);
            } else {
                canvas.drawLine(x - radius, y, x + radius, y, paint);
                canvas.drawLine(x, y - radius, x, y + radius, paint);
            }
        }

        private void applyDraft() {
            if (pickLayer != this || heldButton != null || !drawn || !hasWindowFocus() || !canFinish() || measureScreen()) return;
            if (!healthy(SystemClock.elapsedRealtime()) || !Settings.canDrawOverlays(OverlayService.this)) {
                endCalibration("选点已中断，未保存"); return;
            }
            synchronized (HUD_PREFS_LOCK) {
                if (calibration.confirmSession(draft)) {
                    // Keep the chosen count in this drawer only. The live shop always uses telemetry.
                    if (draft.left) guideRows = draft.count();
                    else guideSlots = draft.count();
                    saveCalibration(OverlayService.this);
                } else calibration.notice = "设置已改变，请重新取点";
            }
            endCalibration("");
        }

        private void lost() {
            mainHandler().post(() -> { if (pickLayer == this) endCalibration("取点已中断"); });
        }
        @Override public void onWindowFocusChanged(boolean focused) {
            super.onWindowFocusChanged(focused);
            if (!focused) stopHold();
            if (focused) {
                focusDeadline = 0;
                hideSystemBars();
                registerBackCallback();
                invalidate();
            } else if (drawn && focusDeadline == 0) {
                focusDeadline = SystemClock.elapsedRealtime() + 300;
            }
        }
        @Override protected void onDetachedFromWindow() {
            stopHold();
            unregisterBackCallback();
            super.onDetachedFromWindow();
            lost();
        }
        @Override protected void onWindowVisibilityChanged(int visibility) {
            super.onWindowVisibilityChanged(visibility);
            if (visibility != VISIBLE) stopHold();
            if (drawn && visibility != VISIBLE && isAttachedToWindow()) lost();
        }

        void release() {
            stopHold();
            unregisterBackCallback();
            setVisibility(View.INVISIBLE);
            if (isAttachedToWindow() && getLayoutParams() instanceof WindowManager.LayoutParams) {
                WindowManager.LayoutParams lp = (WindowManager.LayoutParams) getLayoutParams();
                lp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
                try { updateOverlayWindowIfAdded(this, lp); } catch (RuntimeException ignored) {}
            }
            removeOverlayWindow(this, true);
        }
    }

    private List<Object> lastShopRender;
    private float lastShopAlpha;
    private void refreshShopOverlay() {
        long now = SystemClock.elapsedRealtime();
        OverlayVisibilityRules rules = currentRules(this);
        shopHiddenByProbe = shopVisibility.hidden(now);
        Map<Integer, String> matches = shopTargetReady() ? currentShopMatches() : Collections.emptyMap();
        if (PrtsOcclusionAccessibilityService.isActive() && liveMatchWindowReady()) {
            PrtsOcclusionAccessibilityService.onProtocol(liveTelemetry, !matches.isEmpty());
        }
        if (matches.isEmpty() || PrtsOcclusionAccessibilityService.hideShop() || detailAutoHidden
                || now < finishHiddenUntil || !visibility.isShopAllowed(now, rules)
                || maxObscuringOpacityForTouch() <= 0f) {
            detachShopOverlay();
            return;
        }
        AndroidOverlayGeometry.ShopLayout shelf = resolvedLayout(false);
        AndroidOverlayGeometry.ScreenLayout layout = shelf.layout;
        AndroidOverlayGeometry.OverlayCalibration cal = shelf.cal;
        AndroidOverlayGeometry.RectInt bounds = AndroidOverlayGeometry.computeShopStripBounds(layout, cal);
        if (bounds.width <= 0 || bounds.height <= 0) {
            detachShopOverlay();
            return;
        }
        List<Object> key = java.util.Arrays.asList(matches, bounds.x, bounds.y, bounds.width, bounds.height,
            layout.fullW, layout.fullH, layout.gameLeft, layout.gameW, layout.gameH, layout.scale,
            cal.uiScalePct, cal.shopScalePct, cal.shopOffsetXRef, cal.shopOffsetYRef,
            currentPalette(), maxObscuringOpacityForTouch(), getResources().getDisplayMetrics().density);
        if (key.equals(lastShopRender) && visiblePickWindow(shopOverlayView) && shopOverlayParams != null
                && shopOverlayParams.alpha == lastShopAlpha) return;
        if (shopOverlayView == null) shopOverlayView = new ShopHighlightOverlayView();
        shopOverlayView.matches = matches;
        shopOverlayView.layout = layout;
        shopOverlayView.cal = cal;
        shopOverlayView.bounds = bounds;
        WindowManager.LayoutParams lp = params(bounds.width, bounds.height, false, false);
        applyFullscreenCutoutMode(lp);
        lp.x = bounds.x;
        lp.y = bounds.y;
        lp.alpha = reconcilePassThroughOverlayAlphas(null, bounds);
        shopOverlayParams = lp;
        shopOverlayView.setVisibility(View.VISIBLE);
        try {
            OVERLAY_WINDOWS.addOrUpdate(windowHost, shopOverlayView, lp);
        } catch (RuntimeException unavailable) {
            lastShopRender = null;
            return;
        }
        reconcilePassThroughOverlayAlphas(null, null);
        shopOverlayView.invalidate();
        lastShopRender = key;
        lastShopAlpha = lp.alpha;
    }

    private void drawGuideFrames(android.graphics.Canvas canvas, android.graphics.Paint paint,
            AndroidOverlayGeometry.ScreenLayout layout, AndroidOverlayGeometry.OverlayCalibration c, int rows,
            AndroidOverlayGeometry.ScreenLayout shelfLayout, AndroidOverlayGeometry.OverlayCalibration shelfCal, int slots) {
        HudThemePalette pal = currentPalette();
        float stroke = Math.max(2f, 2.2f * getResources().getDisplayMetrics().density);
        float txtPx = Math.max(11f, 18f * layout.scale);

        // Same count and alignment as the live strip, including two- and three-seat matches.
        for (int i = 0; i < rows; i++) {
            AndroidOverlayGeometry.RectInt av = AndroidOverlayGeometry.leftCompanionAvatarRect(layout, i, rows, c);
            paint.setStyle(android.graphics.Paint.Style.FILL);
            paint.setColor(withAlpha(pal.sec, 40));
            canvas.drawRect(av.x, av.y, av.x + av.width, av.y + av.height, paint);
            paint.setStyle(android.graphics.Paint.Style.STROKE);
            paint.setStrokeWidth(stroke);
            paint.setColor(pal.sec);
            canvas.drawRect(av.x, av.y, av.x + av.width, av.y + av.height, paint);
            paint.setStyle(android.graphics.Paint.Style.FILL);
            paint.setTypeface(prtsSans(true));
            paint.setTextSize(txtPx);
            paint.setColor(0xffffffff);
            canvas.drawText("左框" + (i + 1), av.x + 6, av.y + txtPx + 4, paint);
        }

        for (int slot = 6 - slots; slot <= 5; slot++) {
            AndroidOverlayGeometry.RectInt sr = AndroidOverlayGeometry.computeShopSlotRect(shelfLayout, slot, shelfCal);
            paint.setStyle(android.graphics.Paint.Style.FILL);
            paint.setColor(withAlpha(pal.accent, 36));
            canvas.drawRect(sr.x, sr.y, sr.x + sr.width, sr.y + sr.height, paint);
            paint.setStyle(android.graphics.Paint.Style.STROKE);
            paint.setStrokeWidth(stroke);
            paint.setColor(pal.accent);
            canvas.drawRect(sr.x, sr.y, sr.x + sr.width, sr.y + sr.height, paint);
            paint.setStyle(android.graphics.Paint.Style.FILL);
            paint.setTypeface(prtsSans(true));
            paint.setTextSize(txtPx);
            paint.setColor(0xfffffbeb);
            canvas.drawText("槽" + (slot + slots - 5), sr.x + 8, sr.y + txtPx + 6, paint);
        }
    }

    private final class ShopHighlightOverlayView extends View {
        private final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        AndroidOverlayGeometry.ScreenLayout layout;
        AndroidOverlayGeometry.OverlayCalibration cal;
        AndroidOverlayGeometry.RectInt bounds;
        Map<Integer, String> matches;
        ShopHighlightOverlayView() { super(OverlayService.this); }

        @Override protected void onDraw(android.graphics.Canvas canvas) {
            float stroke = 2.5f * getResources().getDisplayMetrics().density;
            HudThemePalette palette = currentPalette();
            for (Map.Entry<Integer, String> entry : matches.entrySet()) {
                AndroidOverlayGeometry.RectInt rect = AndroidOverlayGeometry.computeShopSlotRect(layout, entry.getKey(), cal);
                float x = rect.x - bounds.x, y = rect.y - bounds.y, right = x + rect.width, bottom = y + rect.height;
                String label = entry.getValue();
                int color = "差1追金".equals(label) ? 0xffffcd50
                    : "核心必抓".equals(label) ? palette.accent
                    : "目标装备".equals(label) ? palette.sec
                    : "过渡推荐".equals(label) ? 0xff34d399
                    : "场上未精锐".equals(label) ? palette.sec
                    : "凑盟约".equals(label) ? 0xffc4b5fd
                    : "留牌观察".equals(label) ? 0xff7dd3fc
                    : palette.textSec;
                paint.setColor(color);
                paint.setStyle(android.graphics.Paint.Style.STROKE);
                paint.setStrokeWidth(stroke);
                canvas.drawRect(x, y, right, bottom, paint);
                paint.setStrokeWidth(stroke * 1.8f);
                for (int dx : new int[]{1, -1}) for (int dy : new int[]{1, -1}) {
                    float cx = dx == 1 ? x : right, cy = dy == 1 ? y : bottom;
                    canvas.drawLine(cx, cy, cx + dx * dp(8), cy, paint);
                    canvas.drawLine(cx, cy, cx, cy + dy * dp(8), paint);
                }
                paint.setStyle(android.graphics.Paint.Style.FILL);
                paint.setTypeface(prtsSans(true));
                paint.setTextSize(dp(10));
                paint.setColor(0xff151820);
                canvas.drawRect(x, y, x + paint.measureText(label) + dp(8), y + dp(16), paint);
                paint.setColor(0xffffffff);
                canvas.drawText(label, x + dp(4), y + dp(12), paint);
            }
            if (!matches.isEmpty()) onLiveFrameDrawn();
        }
    }

    private void trackHudGesture(int action) {
        if (action == MotionEvent.ACTION_DOWN) {
            hudGesture = true;
            interruptVisualSampling();
        } else if (hudGesture && (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)) {
            hudGesture = false;
            interruptVisualSampling();
            PrtsOcclusionAccessibilityService.onHudReady(false);
        }
    }

    private void createBall() {
        ball = new TextView(this);
        ball.setTextSize(12f);
        ball.setTypeface(prtsSans(true));
        ball.setGravity(Gravity.CENTER);
        ball.setElevation(dp(8));
        ballParams = params(dp(48), dp(48), false, true);
        ballParams.flags |= WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
        ballParams.x = Math.max(0, usableWidth - dp(54));
        ballParams.y = usableHeight / 3;
        setBallScanning(false);
        attachBallGestureListener();
    }

    /** 迷你悬浮球手势：自由拖动并贴边吸附；单击一次展开顶栏并隐藏自身（无任何长按触发）。 */
    private void attachBallGestureListener() {
        final int slop = ViewConfiguration.get(this).getScaledTouchSlop();

        ball.setOnTouchListener(new View.OnTouchListener() {
            float downX, downY;
            int startX, startY;
            boolean dragging;

            @Override public boolean onTouch(View view, MotionEvent event) {
                int action = event.getActionMasked();
                if (action == MotionEvent.ACTION_OUTSIDE) {
                    PrtsOcclusionAccessibilityService.onGameTouch();
                    return true;
                }
                trackHudGesture(action);
                if (action == MotionEvent.ACTION_DOWN) {
                    downX = event.getRawX();
                    downY = event.getRawY();
                    startX = ballParams.x;
                    startY = ballParams.y;
                    dragging = false;
                    return true;
                }
                if (action == MotionEvent.ACTION_MOVE) {
                    float dx = event.getRawX() - downX;
                    float dy = event.getRawY() - downY;
                    if (!dragging && (Math.abs(dx) > slop || Math.abs(dy) > slop)) {
                        dragging = true;
                    }
                    if (dragging) {
                        ballParams.x = startX + Math.round(dx);
                        ballParams.y = startY + Math.round(dy);
                        clamp(ballParams);
                        try { updateOverlayWindowIfAdded(ball, ballParams); } catch (RuntimeException error) { fail(); }
                    }
                    return true;
                }
                if (action == MotionEvent.ACTION_UP) {
                    if (dragging) {
                        ballParams.x = ballParams.x + ballParams.width / 2 < usableWidth / 2 ? 0 : usableWidth - ballParams.width;
                        clamp(ballParams);
                        try { updateOverlayWindowIfAdded(ball, ballParams); } catch (RuntimeException error) { fail(); }
                        return true;
                    }
                    view.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
                    expandRibbonFromBall();
                    return true;
                }
                return action == MotionEvent.ACTION_CANCEL;
            }
        });
    }

    private void setBallScanning(boolean scanning) {
        if (ball == null) return;
        HudThemePalette pal = currentPalette();
        int activeRound = resolveActiveMatchRound(liveTelemetry, pendingRound);
        if (scanning) {
            ball.setText("扫描");
            ball.setTextColor(pal.sec);
            ball.setBackground(background(pal.solidBg, 26, pal.sec));
            ball.setForeground(null);
            ball.setContentDescription(getString(R.string.ball_scan_desc));
        } else if (activeRound >= 1 && activeRound <= 15) {
            ball.setText(String.format(Locale.US, "R%02d", activeRound));
            ball.setTextColor(pal.accent);
            ball.setBackground(background(pal.solidBg, 26, withAlpha(pal.accent, 0xbb)));
            ball.setForeground(null);
            ball.setContentDescription("单击展开顶栏");
        } else {
            ball.setText("");
            ball.setBackground(background(pal.solidBg, 26, withAlpha(pal.accent, 0x88)));
            int inset = getResources().getInteger(R.integer.ball_icon_inset_dp);
            ball.setForeground(new InsetDrawable(getDrawable(R.drawable.ic_overlay_ball), dp(inset)));
            ball.setContentDescription("单击展开顶栏");
        }
    }

    private void minimizeToBall() {
        ribbonCard.dismiss();
        boolean fromDrawer = expanded;
        hidePanel();
        endCalibration("");
        dismissLeftModeMenu();
        if (stripLocked) setStripLocked(false);
        if (!matchHud.collapseInStandby()) {
            if (isLandscapeScreen()) ribbonMinimizedToBall = true;
            else portraitBallCollapsed = true;
            synchronized (HUD_PREFS_LOCK) { hudLegacyBall = true; }
        }
        attachCollapsedHudViews();
        notifyWebHudPrefsChanged();
        updateForegroundNotification();
        PrtsOcclusionAccessibilityService.onHudReady(fromDrawer);
    }

    private void expandRibbonFromBall() {
        if (!matchHud.expandInStandby()) {
            if (isLandscapeScreen()) ribbonMinimizedToBall = false;
            else portraitBallCollapsed = false;
            synchronized (HUD_PREFS_LOCK) { hudLegacyBall = false; }
        }
        attachCollapsedHudViews();
        notifyWebHudPrefsChanged();
        updateForegroundNotification();
        PrtsOcclusionAccessibilityService.onHudReady(true);
    }

    private void syncCollapsedHandleMode() {
        attachCollapsedHudViews();
    }

    private void attachCollapsedHudViews() {
        if (!shouldShowFloatingChrome()) return;
        boolean ballMode = isCurrentlyInBallMode();
        if (!matchHud.standbyAutoMinimized) {
            synchronized (HUD_PREFS_LOCK) { hudLegacyBall = ballMode; }
        }
        try {
            if (ballMode) {
                ribbonCard.dismiss();
                dismissLeftModeMenu();
                removeFirstFrameBar();
                removeFlyingBar();
                lastRibbonLayoutKey = "";
                removeOverlayWindow(ribbonView, false);
                if (stripLocked) removeOverlayWindow(unlockChip, false);
                if (ball != null) {
                    clamp(ballParams);
                    setBallScanning(false);
                    addOrUpdateOverlayWindow(ball, ballParams);
                }
                stripMode = false;
            } else {
                removeOverlayWindow(ball, false);
                if (ribbonView != null) {
                    ribbonView.setVisibility(View.VISIBLE);
                    applyRibbonDockLayoutParams();
                    refreshRibbonContent();
                    addOrUpdateOverlayWindow(ribbonView, ribbonParams);
                    lastRibbonLayoutKey = computeRibbonLayoutKey();
                    if (stripLocked) attachUnlockChip();
                    refreshFlyingBar();
                }
                stripMode = true;
            }
            refreshLeftCompanion();
            refreshShopOverlay();
        } catch (RuntimeException error) { fail(); }
    }

    static int buildPanelWindowFlags(boolean focusable, boolean hidden) {
        int flags = WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
        if (!focusable || hidden) flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        if (hidden) flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        return flags;
    }

    static final class PanelImeState {
        boolean focusable, pendingImeShow, visible;
        int requestId;

        void request(boolean enabled) {
            requestId++;
            focusable = pendingImeShow = enabled;
            if (!enabled) visible = false;
        }

        boolean consumeShow(boolean windowFocused) {
            if (!windowFocused || !pendingImeShow) return false;
            pendingImeShow = false;
            return true;
        }

        boolean keyboardClosed(boolean shown) {
            boolean closed = visible && !shown;
            visible = focusable && shown;
            return closed;
        }

        int flags(boolean expanded) { return buildPanelWindowFlags(focusable, !expanded); }
    }

    private void panelVisibility(boolean visible) {
        if (web == null) return;
        try {
            web.evaluateJavascript("window.prtsPanelVisible=" + visible
                + ";window.dispatchEvent(new CustomEvent('prts-overlay-visibility',{detail:{visible:window.prtsPanelVisible}}))", null);
        } catch (RuntimeException ignored) {}
    }

    private void hidePanel() {
        cancelDrawerCheck();
        cancelOutsideDismiss();
        if (expanded) visibility.markCleanFrameRequiredFrom(SystemClock.elapsedRealtime());
        expanded = false;
        panelDragging = false;
        setPanelFocusable(false);
        if (panel == null || panel.getVisibility() == View.GONE) return;
        panelVisibility(false);
        panel.setVisibility(View.GONE);
        panelParams.flags = buildPanelWindowFlags(false, true);
        try { updateOverlayWindowIfAdded(panel, panelParams); } catch (RuntimeException ignored) {}
        if (web != null) try { web.onPause(); } catch (RuntimeException ignored) {}
    }

    private void createPanel() {
        panel = new LinearLayout(this) {
            @Override public void onWindowFocusChanged(boolean focused) {
                super.onWindowFocusChanged(focused);
                if (this != panel) return;
                if (focused) showPendingIme();
                else if (panelIme.focusable && !panelIme.pendingImeShow) setPanelFocusable(false);
            }
            @Override public WindowInsets onApplyWindowInsets(WindowInsets insets) {
                boolean shown = Build.VERSION.SDK_INT >= 30 ? insets.isVisible(WindowInsets.Type.ime())
                        : insets.getSystemWindowInsetBottom() > insets.getStableInsetBottom();
                if (this == panel && panelIme.keyboardClosed(shown)) setPanelFocusable(false);
                return super.onApplyWindowInsets(insets);
            }
            @Override public boolean dispatchKeyEventPreIme(android.view.KeyEvent event) {
                if (panelIme.focusable && event.getKeyCode() == android.view.KeyEvent.KEYCODE_BACK
                        && event.getAction() == android.view.KeyEvent.ACTION_UP && !event.isCanceled()) {
                    setPanelFocusable(false);
                    return true;
                }
                return super.dispatchKeyEventPreIme(event);
            }
            @Override public boolean dispatchTouchEvent(MotionEvent ev) {
                if (ev != null && ev.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
                    if (pickLayer != null) return true;
                    if (expanded) {
                        setPanelFocusable(false);
                        if (!ribbonButtonDown) mainHandler().postDelayed(dismissDrawerTask, 55L);
                        return true;
                    }
                }
                return super.dispatchTouchEvent(ev);
            }
            @Override public boolean dispatchKeyEvent(android.view.KeyEvent event) {
                if (event != null && event.getKeyCode() == android.view.KeyEvent.KEYCODE_BACK
                        && event.getAction() == android.view.KeyEvent.ACTION_UP && expanded) {
                    setPanelFocusable(false);
                    collapseDrawer();
                    return true;
                }
                return super.dispatchKeyEvent(event);
            }
        };
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setVisibility(View.GONE);
        panel.setPadding(dp(1), dp(1), dp(1), dp(1));
        panel.setElevation(dp(10));

        panelParams = new WindowManager.LayoutParams(
            1, 1,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            buildPanelWindowFlags(false, true),
            PixelFormat.TRANSLUCENT
        );
        panelParams.gravity = Gravity.TOP | Gravity.LEFT;
        panelParams.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
            | WindowManager.LayoutParams.SOFT_INPUT_STATE_UNCHANGED;
        sizePanel();

        boolean lite = isLiteTelemetryMode();
        panelTopBar = new LinearLayout(this);
        panelTopBar.setOrientation(LinearLayout.HORIZONTAL);
        panelTopBar.setGravity(Gravity.CENTER_VERTICAL);

        if (lite) {
            // Lite 版 WebView 未内置抽屉操作顶栏，保留精简原生控制条
            panelTopBar.setPadding(dp(8), dp(2), dp(4), dp(2));
            panelLiteBadge = new TextView(this);
            panelLiteBadge.setText("LITE");
            panelLiteBadge.setTextSize(10.5f);
            panelLiteBadge.setTypeface(prtsNumeric(true));
            panelLiteBadge.setPadding(dp(5), dp(1), dp(5), dp(1));
            panelTopBar.addView(panelLiteBadge);

            TextView grip = new TextView(this);
            grip.setText(" ⠿ 拖动");
            grip.setContentDescription(getString(R.string.overlay_drag));
            grip.setTextColor(0xffb2b9e4);
            grip.setTextSize(11f);
            grip.setTypeface(prtsSans(false));
            grip.setGravity(Gravity.CENTER_VERTICAL);
            panelTopBar.addView(grip, new LinearLayout.LayoutParams(0, dp(26), 1));
            makeDraggable(grip, panel, panelParams, false, null);

            sizeButton = toolbarChip(panelTopBar, isWidePanel() ? "窄窗" : "宽窗", "切换宽窄抽屉", 0xffe0e6ff, v -> toggleWidePanelFromBridge(this));
            toolbarChip(panelTopBar, "收起", getString(R.string.overlay_collapse), 0xffe0e6ff, v -> collapseDrawer());
        } else {
            // Full 版由 WebView 渲染完整抽屉顶栏，原生层仅留超薄 10dp 拖拽条防双顶栏叠床架屋
            panelTopBar.setGravity(Gravity.CENTER);
            panelTopBar.setPadding(0, dp(3), 0, dp(3));
            panelTopBar.setContentDescription(getString(R.string.overlay_drag));
            panelGripPill = new View(this);
            panelTopBar.addView(panelGripPill, new LinearLayout.LayoutParams(dp(40), dp(3)));
            makeDraggable(panelTopBar, panel, panelParams, false, null);
        }

        panel.addView(panelTopBar, new LinearLayout.LayoutParams(-1, -2));
        applyPanelTheme();
        attachFreshWebView();
    }

    private void applyPanelTheme() {
        if (panel == null) return;
        HudThemePalette pal = currentPalette();
        panel.setBackground(background(pal.solidBg, 8, pal.border));
        if (panelTopBar != null) {
            panelTopBar.setBackgroundColor(pal.headBg);
        }
        if (panelGripPill != null) {
            panelGripPill.setBackground(background(withAlpha(pal.accent, 0x88), 99, 0x00000000));
        }
        if (panelLiteBadge != null) {
            panelLiteBadge.setTextColor(pal.accentFg);
            panelLiteBadge.setBackground(background(pal.accent, 3, pal.accent));
        }
    }

    // A live renderer can still be stuck before React mounts. Scope probes to the
    // visible drawer, not the capture service or other WebViews sharing this slot.
    private FrameLayout drawerHost;
    private LinearLayout drawerNotice;
    private int drawerEpoch, blankRetries;
    private boolean drawerFailed;
    static final class DrawerReadiness {
        private boolean ready;
        boolean canSyncNow(boolean hasNotice) { return ready && !hasNotice; }
        boolean rendered() {
            boolean first = !ready;
            ready = true;
            return first;
        }
        void reset() { ready = false; }
    }
    private final DrawerReadiness drawerReady = new DrawerReadiness();
    private final Runnable drawerTimeout = () -> {
        if (!expanded || panel == null || drawerFailed) return;
        if (++blankRetries <= 1) attachFreshWebView();
        else showDrawerNotice(true);
    };
    private final Runnable drawerProbe = this::probeDrawer;

    private void cancelDrawerCheck() {
        drawerEpoch++;
        mainHandler().removeCallbacks(drawerTimeout);
        mainHandler().removeCallbacks(drawerProbe);
    }

    private void releaseDrawerWeb() {
        setPanelFocusable(false);
        guideRows = guideSlots = 0;
        cancelDrawerCheck();
        WebView old = web;
        web = null;
        drawerReady.reset();
        if (old != null) {
            if (drawerHost != null) drawerHost.removeView(old);
            try { old.destroy(); } catch (RuntimeException ignored) {}
        }
    }

    private void showDrawerNotice(boolean failed) {
        cancelDrawerCheck();
        drawerReady.reset();
        drawerFailed = failed;
        if (drawerNotice != null) drawerHost.removeView(drawerNotice);
        drawerNotice = new LinearLayout(this);
        drawerNotice.setOrientation(LinearLayout.VERTICAL);
        drawerNotice.setGravity(Gravity.CENTER);
        drawerNotice.setClickable(true);
        HudThemePalette palette = currentPalette();
        drawerNotice.setBackgroundColor(palette.solidBg);
        TextView label = new TextView(this);
        label.setText(failed ? "面板未能加载，对局记录服务未重启" : "正在加载面板…");
        label.setTextColor(palette.accent);
        label.setGravity(Gravity.CENTER);
        drawerNotice.addView(label);
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER);
        drawerNotice.addView(actions);
        if (failed) {
            toolbarChip(actions, "重新加载", "重新加载面板", palette.accent, v -> {
                blankRetries = webViewRecoverCount = 0;
                attachFreshWebView();
            });
            toolbarChip(actions, "分享诊断", "分享脱敏诊断", palette.accent, v -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, diagnostic(this));
                    startActivity(Intent.createChooser(send, "分享脱敏诊断").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (RuntimeException error) {
                    Toast.makeText(this, "暂时无法打开分享面板", Toast.LENGTH_SHORT).show();
                }
            });
        }
        toolbarChip(actions, "收起", "收起面板", palette.accent, v -> collapseDrawer());
        for (int i=0; i<actions.getChildCount(); i++) {
            actions.getChildAt(i).getLayoutParams().height = dp(36);
        }
        drawerHost.addView(drawerNotice, new FrameLayout.LayoutParams(-1, -1));
    }

    // Fire only after the React controls and compositor have acknowledged this
    // instance. An event at loadUrl/onResume can precede listener registration.
    private void syncReadyDrawer() {
        boolean hasComp = !pendingHeadline.isEmpty() && !isBrandPlaceholderHeadline(pendingHeadline);
        String tab = (liveTelemetry != null && liveTelemetry.currentRound >= 14
            && (isLiteTelemetryMode() || !"end".equals(liveTelemetry.phase))) ? "dps" : "guide";
        dispatchJsEvent("prts-overlay-expanded", "{\"round\":" + effectiveCurrentRound()
            + ",\"manualStepped\":" + stripManualStepped + ",\"stripTab\":\"" + tab
            + "\",\"hasComp\":" + hasComp + "}");
        notifyWebHudPrefsChanged();
    }

    private void startDrawerCheck() {
        cancelDrawerCheck();
        if (!expanded || pickLayer != null || drawerFailed || web == null) return;
        web.invalidate();
        // 热开先同步，异步探测仍保留超时重建，但不重复派发展开事件。
        if (drawerReady.canSyncNow(drawerNotice != null)) syncReadyDrawer();
        mainHandler().postDelayed(drawerTimeout, 10000);
        mainHandler().postDelayed(drawerProbe, 120);
    }

    private boolean drawerHasSurface(WebView target) {
        return target.isAttachedToWindow() && target.getWidth() > 0 && target.getHeight() > 0
                && target.isShown() && target.getWindowVisibility() == View.VISIBLE;
    }

    private void probeDrawer() {
        final WebView target = web;
        final int epoch = drawerEpoch;
        if (!expanded || target == null || drawerFailed) return;
        try {
            if (!drawerHasSurface(target)) {
                mainHandler().postDelayed(drawerProbe, 120);
                return;
            }
            target.evaluateJavascript("(function(){var r=document.getElementById('root');"
                + "return !!(r && r.innerText.trim() && Array.from(r.querySelectorAll('button,[role=button],main')).some(function(e){"
                + "var b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.bottom>0&&b.top<innerHeight&&getComputedStyle(e).visibility!='hidden'}))})()", value -> {
                if (epoch != drawerEpoch || target != web || !expanded) return;
                if (!"true".equals(value) || !drawerHasSurface(target)) {
                    target.invalidate();
                    mainHandler().postDelayed(drawerProbe, 500);
                    return;
                }
                try {
                    target.postVisualStateCallback(epoch, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) {
                            if (epoch != drawerEpoch || target != web || !expanded) return;
                            if (!drawerHasSurface(target)) {
                                mainHandler().postDelayed(drawerProbe, 120);
                                return;
                            }
                            cancelDrawerCheck();
                            blankRetries = 0;
                            if (drawerNotice != null) drawerHost.removeView(drawerNotice);
                            drawerNotice = null;
                            if (drawerReady.rendered()) syncReadyDrawer();
                            wakePanel(false);
                        }
                    });
                } catch (RuntimeException ignored) { /* timeout handles a wedged compositor */ }
            });
        } catch (RuntimeException ignored) { /* timeout remains armed */ }
    }

    private int drawerGeneration;
    private void attachFreshWebView() {
        if (panel == null) return;
        releaseDrawerWeb();
        if (drawerHost == null || drawerHost.getParent() != panel) {
            drawerHost = new FrameLayout(this);
            panel.addView(drawerHost, new LinearLayout.LayoutParams(-1, 0, 1));
        }
        final int generation = ++drawerGeneration;
        try {
            web = GuideWebView.create(this, true, () -> {
                if (generation == drawerGeneration && web != null) handleOverlayWebViewGone();
            }, "", true);
            drawerHost.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
            if (!expanded) web.onPause();
        } catch (RuntimeException unavailable) {
            releaseDrawerWeb();
            showDrawerNotice(true);
            return;
        }
        showDrawerNotice(false);
        startDrawerCheck();
    }

    enum DrawerRecovery { DEFER, REBUILD, RETRY_BUTTON }

    static DrawerRecovery drawerRecovery(boolean expanded, int panelVisibility, int failures) {
        if (!expanded || panelVisibility != View.VISIBLE) return DrawerRecovery.DEFER;
        return failures <= 3 ? DrawerRecovery.REBUILD : DrawerRecovery.RETRY_BUTTON;
    }

    private void handleOverlayWebViewGone() {
        if (panel == null) return;
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastWebViewCrashMs > 60000L) webViewRecoverCount = 0;
        DrawerRecovery recovery = drawerRecovery(expanded, panel.getVisibility(), webViewRecoverCount + 1);
        if (recovery == DrawerRecovery.DEFER) {
            // 后台 LMK 不消耗前台重试次数，下一次可见时再创建新的渲染进程。
            releaseDrawerWeb();
            blankRetries = 0;
            drawerFailed = false;
            return;
        }
        lastWebViewCrashMs = now;
        webViewRecoverCount++;
        if (recovery == DrawerRecovery.REBUILD) attachFreshWebView();
        else {
            releaseDrawerWeb();
            showDrawerNotice(true);
        }
    }

    private void applyPanelSizeLayout() {
        if (panelParams == null) return;
        sizePanel();
        if (panel != null && isOverlayWindowAdded(panel)) {
            try { updateOverlayWindowIfAdded(panel, panelParams); } catch (RuntimeException ignored) {}
        }
    }

    private void setPanelFocusable(boolean focusable) {
        if (panel == null || panelParams == null || (!focusable && !panelIme.focusable)
                || (focusable && (!expanded || pickLayer != null || web == null || !isOverlayWindowAdded(panel)))) return;
        boolean changed = panelIme.focusable != focusable;
        panelIme.request(focusable);
        panelParams.flags = panelIme.flags(expanded);
        if (!focusable) {
            try {
                InputMethodManager ime = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (ime != null && web != null && web.getWindowToken() != null) {
                    ime.hideSoftInputFromWindow(web.getWindowToken(), 0);
                }
            } catch (RuntimeException ignored) {}
            if (web != null) try { web.clearFocus(); } catch (RuntimeException ignored) {}
        }
        if (changed && isOverlayWindowAdded(panel)) {
            try { updateOverlayWindowIfAdded(panel, panelParams); }
            catch (RuntimeException ignored) {
                if (focusable) setPanelFocusable(false);
                return;
            }
        }
        if (focusable) showPendingIme();
    }

    private void showPendingIme() {
        if (!expanded || web == null || !web.isAttachedToWindow() || !panelIme.consumeShow(panel.hasWindowFocus())) return;
        final int request = panelIme.requestId;
        final WebView target = web;
        showPanelIme(target);
        // Chromium 可能要到下一帧才创建 InputConnection；已失焦或重建的页面不得重开键盘。
        target.postOnAnimation(() -> {
            if (target == web && expanded && panelIme.focusable && request == panelIme.requestId
                    && !panelIme.visible && target.isAttachedToWindow() && target.hasWindowFocus()) showPanelIme(target);
        });
    }

    private void showPanelIme(WebView target) {
        try {
            target.setFocusable(true);
            target.setFocusableInTouchMode(true);
            target.requestFocus();
            InputMethodManager ime = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (ime != null) ime.showSoftInput(target, InputMethodManager.SHOW_IMPLICIT);
        } catch (RuntimeException ignored) {}
    }

    private Button toolbarChip(LinearLayout toolbar, String label, String description, int textColor, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(10.5f);
        button.setTypeface(prtsSans(false));
        button.setAllCaps(false);
        button.setContentDescription(description);
        button.setTooltipText(description);
        button.setTextColor(textColor);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setPadding(dp(7), 0, dp(7), 0);
        button.setBackground(background(0xff171c26, 3, 0xff2b3444));
        button.setOnClickListener(action);
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-2, dp(24));
        layout.leftMargin = dp(4);
        toolbar.addView(button, layout);
        return button;
    }

    private void sizePanel() {
        boolean landscape = isLandscapeScreen();
        boolean wide = isWidePanel();
        int preferredWidth;
        if (landscape) {
            int narrowW = Math.max(dp(286), Math.min(dp(440), Math.round(usableWidth * 0.47f)));
            int wideW = Math.max(dp(340), Math.min(usableWidth - dp(16), Math.round(usableWidth * 0.74f)));
            preferredWidth = wide ? wideW : narrowW;
        } else {
            int narrowW = Math.min(dp(420), usableWidth - dp(12));
            int wideW = Math.max(dp(280), usableWidth - dp(8));
            preferredWidth = wide ? wideW : narrowW;
        }
        int topMargin = landscape ? dp(46) : dp(42);
        panelParams.width = Math.min(preferredWidth, Math.max(1, usableWidth - dp(8)));
        panelParams.height = Math.max(dp(180), usableHeight - topMargin);
        panelParams.x = Math.max(0, usableWidth - panelParams.width);
        panelParams.y = topMargin;
        if (sizeButton != null) {
            sizeButton.setVisibility(landscape ? View.VISIBLE : View.GONE);
            sizeButton.setText(wide ? "窄窗" : "宽窗");
            sizeButton.setContentDescription(wide ? "切换窄窗 47%" : "切换宽窗 74%");
        }
        clamp(panelParams);
    }

    private void clamp(WindowManager.LayoutParams lp) {
        if (lp == null) return;
        int w = lp.width > 0 ? lp.width : dp(48);
        int h = lp.height > 0 ? lp.height : dp(48);
        lp.x = Math.max(0, Math.min(lp.x, Math.max(0, usableWidth - w)));
        lp.y = Math.max(0, Math.min(lp.y, Math.max(0, usableHeight - h)));
    }

    // ===== 动作流转与内容刷新 =====

    private int effectiveCurrentRound() {
        if (liveTelemetry != null && liveTelemetry.currentRound >= 1 && liveTelemetry.currentRound <= 15) {
            return liveTelemetry.currentRound;
        }
        return pendingRound >= 1 && pendingRound <= 15 ? pendingRound : 1;
    }

    private static boolean isBrandPlaceholderHeadline(String headline) {
        if (headline == null) return false;
        String h = headline.trim();
        return "PRTS".equals(h) || "卫戍战报仪".equals(h) || "PRTS Stronghold".equals(h) || "PRTS Stronghold Lite".equals(h);
    }

    private void dispatchJsEvent(String eventName, String detailJsonOrPrimitive) {
        final WebView target = web;
        if (target == null) return;
        String detailExpr = (detailJsonOrPrimitive == null || detailJsonOrPrimitive.isEmpty()) ? "null" : detailJsonOrPrimitive;
        String js = "window.dispatchEvent(new CustomEvent('" + eventName + "',{detail:" + detailExpr + "}));";
        mainHandler().post(() -> {
            if (web == target) {
                try { target.evaluateJavascript(js, null); } catch (RuntimeException ignored) {}
            }
        });
    }

    private void notifyWebHudPrefsChanged() {
        dispatchJsEvent("prts-hud-prefs-changed", getHudPrefsJson(this));
    }

    private void refreshRoundChrome() {
        if (ball != null && !CovenantScanState.scanning()) {
            setBallScanning(false);
        }
        refreshRibbonContent();
    }

    private void refreshStripAndBallContent() {
        refreshRoundChrome();
        refreshLeftCompanion();
        refreshShopOverlay();
    }

    private void applyThemeAcrossAllViews() {
        ribbonCard.dismiss();
        removeFirstFrameBar();
        refreshRibbonContent();
        refreshLeftCompanion();
        refreshShopOverlay();
        if (ball != null) setBallScanning(CovenantScanState.scanning());
        applyPanelTheme();
        if (leftMenuOpen) {
            showLeftModeMenu();
        }
    }

    private void hideAllHudForCapture() {
        hiddenForCapture = true;
        syncChromeVisibility();
        updateForegroundNotification();
    }

    private void restoreHudAfterCapture(boolean shouldExpand) {
        hiddenForCapture = false;
        syncChromeVisibility();
        if (shouldExpand) {
            expand();
        }
    }

    private void enterStrip(boolean locked) {
        collapseDrawer();
        setStripLocked(locked);
    }

    private void setStripLocked(boolean locked) {
        if (locked) ribbonCard.dismiss();
        if (ribbonView == null || ribbonParams == null) return;
        if (locked && maxObscuringOpacityForTouch() <= 0f) {
            Toast.makeText(this, "当前系统不支持穿透锁定丝带", Toast.LENGTH_SHORT).show();
            return;
        }
        stripLocked = locked;
        if (locked) removeFirstFrameBar();
        else redrawFirstFrameSource();
        ribbonParams.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
            | (locked ? WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE : 0);
        ribbonParams.alpha = locked ? AndroidOverlayGeometry.passThroughOverlayAlpha(0.72f, maxObscuringOpacityForTouch(), 1) : 1.0f;
        refreshRibbonContent();
        try {
            updateRibbonLayoutIfChanged();
            reconcilePassThroughOverlayAlphas(null, null);
            if (shouldShowFloatingChrome() && locked && !isCurrentlyInBallMode()) {
                attachUnlockChip();
            } else {
                removeOverlayWindow(unlockChip, false);
            }
            updateForegroundNotification();
        } catch (RuntimeException error) { fail(); }
    }

    private void attachUnlockChip() {
        unlockParams.gravity = Gravity.TOP | Gravity.RIGHT;
        unlockParams.x = Math.max(dp(6), cutoutInsetRight + dp(4));
        unlockParams.y = dp(30);
        addOrUpdateOverlayWindow(unlockChip, unlockParams);
    }

    private void wakePanel(boolean notifyWeb) {
        final LinearLayout target = panel;
        final WebView renderer = web;
        if (target == null || renderer == null || !expanded) return;
        if (notifyWeb) dispatchJsEvent("prts-overlay-wake", null);
        target.postOnAnimation(() -> {
            if (target != panel || renderer != web || !expanded || pickLayer != null || !target.isAttachedToWindow()) return;
            renderer.invalidate();
            if (panelDragging || usableHeight <= panelParams.height) return;
            // 仅轻推这一帧的布局副本，下一帧使用最新拖拽坐标，绝不写回过期坐标。
            WindowManager.LayoutParams nudged = new WindowManager.LayoutParams();
            nudged.copyFrom(panelParams);
            nudged.y += panelParams.y > 0 ? -1 : 1;
            try { updateOverlayWindowIfAdded(target, nudged); } catch (RuntimeException ignored) { return; }
            target.post(() -> {
                if (target != panel || panelDragging || !expanded) return;
                try { updateOverlayWindowIfAdded(target, panelParams); } catch (RuntimeException ignored) {}
            });
        });
    }

    private void expand() {
        ribbonCard.dismiss();
        if (expanded || pickLayer != null || !shouldShowFloatingChrome()) return;
        removeFirstFrameBar();
        dismissLeftModeMenu();
        if (stripLocked) setStripLocked(false);
        lastExpandElapsedMs = SystemClock.elapsedRealtime();
        if (CovenantScanState.scanning()) {
            CovenantScanService.stopActive();
        }
        measureScreen();
        if (!shouldShowFloatingChrome()) return;
        if (panel == null) {
            createPanel();
        }
        if (web == null && !drawerFailed) attachFreshWebView();
        sizePanel();
        applyPanelTheme();
        panelIme.request(false);
        panelParams.flags = buildPanelWindowFlags(false, false);
        try {
            removeOverlayWindow(ball, false);
            if (ribbonView != null) {
                ribbonView.setVisibility(View.VISIBLE);
                applyRibbonDockLayoutParams();
                addOrUpdateOverlayWindow(ribbonView, ribbonParams);
                lastRibbonLayoutKey = computeRibbonLayoutKey();
            }
            panel.setVisibility(View.VISIBLE);
            addOrUpdateOverlayWindow(panel, panelParams);
            expanded = true;
            hudGesture = false;
            interruptVisualSampling();
            detachShopOverlay();
            refreshRibbonContent();
            refreshLeftCompanion();
            updateForegroundNotification();
            if (web != null) {
                web.onResume();
                panelVisibility(true);
                wakePanel(true);
                startDrawerCheck();
            }
        } catch (RuntimeException error) { fail(); }
    }

    private void collapseDrawer() {
        guideRows = guideSlots = 0;
        hidePanel();
        endCalibration("");
        dismissLeftModeMenu();
        try {
            if (!hiddenForCapture) {
                attachCollapsedHudViews();
                PrtsOcclusionAccessibilityService.onHudReady(true);
            }
            updateForegroundNotification();
        } catch (RuntimeException error) { fail(); }
    }

    private void makeDraggable(View handle, final View window, final WindowManager.LayoutParams lp, final boolean snap, final Runnable onMoved) {
        handle.setOnTouchListener(new View.OnTouchListener() {
            float downX, downY;
            int startX, startY;
            boolean dragging;
            final int slop = ViewConfiguration.get(OverlayService.this).getScaledTouchSlop();
            @Override public boolean onTouch(View view, MotionEvent event) {
                if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                    if (window == panel) panelDragging = true;
                    downX = event.getRawX(); downY = event.getRawY(); startX = lp.x; startY = lp.y; dragging = false; return true;
                }
                if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
                    float dx = event.getRawX() - downX, dy = event.getRawY() - downY;
                    if (Math.abs(dx) > slop || Math.abs(dy) > slop) dragging = true;
                    if (dragging) {
                        lp.x = startX + Math.round(dx); lp.y = startY + Math.round(dy); clamp(lp);
                        try {
                            updateOverlayWindowIfAdded(window, lp);
                            if (onMoved != null) onMoved.run();
                        } catch (RuntimeException error) { fail(); }
                    }
                    return true;
                }
                if (window == panel && (event.getActionMasked() == MotionEvent.ACTION_UP
                        || event.getActionMasked() == MotionEvent.ACTION_CANCEL)) {
                    panelDragging = false;
                    if (!dragging) {
                        try { updateOverlayWindowIfAdded(window, lp); } catch (RuntimeException ignored) {}
                    }
                }
                if (event.getActionMasked() == MotionEvent.ACTION_UP) {
                    if (!dragging) view.performClick();
                    else if (snap) {
                        lp.x = lp.x + lp.width / 2 < usableWidth / 2 ? 0 : usableWidth - lp.width;
                        clamp(lp);
                        try { updateOverlayWindowIfAdded(window, lp); } catch (RuntimeException error) { fail(); }
                    }
                    return true;
                }
                return event.getActionMasked() == MotionEvent.ACTION_CANCEL;
            }
        });
    }

    private void handleDisplayMetricsChanged() {
        if (!hudInitialized) return;
        boolean wasLandscape = isLandscapeScreen();
        boolean wasInteractive = displayInteractive;
        if (measureScreen()) {
            applyMeasuredOrientationChange(wasLandscape);
            if (!wasInteractive && shouldShowFloatingChrome()) {
                mainHandler().removeCallbacks(telemetryWatchdogTask);
                mainHandler().post(telemetryWatchdogTask);
            }
        }
    }

    private void applyMeasuredOrientationChange(boolean wasLandscape) {
        ribbonCard.dismiss();
        boolean nowLandscape = isLandscapeScreen();
        if (wasLandscape != nowLandscape) {
            if (!nowLandscape) {
                hidePanel();
                portraitBallCollapsed = true;
            } else {
                portraitBallCollapsed = false;
            }
        }
        if (!shouldShowFloatingChrome()) {
            syncChromeVisibility();
            return;
        }
        visibility.onForegroundResumed(fitGeneration, safeNowMs());
        dismissLeftModeMenu();
        if (ballParams != null) {
            ballParams.x = Math.max(0, usableWidth - dp(54));
            ballParams.y = Math.max(dp(16), usableHeight / 3);
            clamp(ballParams);
        }
        if (panelParams != null) sizePanel();
        applyRibbonDockLayoutParams();
        try {
            if (expanded && panel != null && isOverlayWindowAdded(panel)) {
                addOrUpdateOverlayWindow(panel, panelParams);
            }
            if (!expanded) {
                attachCollapsedHudViews();
            } else if (ribbonView != null && isOverlayWindowAdded(ribbonView)) {
                refreshRibbonContent();
                updateRibbonLayoutIfChanged();
                refreshLeftCompanion();
                refreshShopOverlay();
            }
            notifyWebHudPrefsChanged();
            updateForegroundNotification();
        } catch (RuntimeException error) { fail(); }
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        boolean wasLandscape = isLandscapeScreen();
        measureScreen();
        applyMeasuredOrientationChange(wasLandscape);
    }

    private void fail() {
        endCalibration("悬浮窗不可用");
        Toast.makeText(this, "悬浮窗已关闭，请检查悬浮窗与后台权限后重新开启", Toast.LENGTH_LONG).show();
        exitHudOrStop();
    }

    private void disposeHudChromeOnly() {
        ribbonCard.dismiss();
        PrtsOcclusionAccessibilityService.reset();
        lastRibbonLayoutKey = "";
        mainHandler().removeCallbacks(telemetryWatchdogTask);
        hidePanel();
        endCalibration("");
        cancelOutsideDismiss();
        detachShopOverlay();
        MainHolder.TELEMETRY_THROTTLE.reset();
        if (CovenantScanState.permissionPending()) CovenantScanState.set("cancelled", "助手已关闭，本次识别已取消");
        RoundScanState.stop("悬浮助手已关闭，回合同步已停止");
        removeFirstFrameBar();
        removeFlyingBar();
        try { stopService(new Intent(this, CovenantScanService.class)); } catch (RuntimeException ignored) {}
        detachLeftCompanion();
        for (View view : new View[]{leftMenuView, unlockChip, ribbonView, panel, ball}) {
            safeRemoveView(view);
        }
        OVERLAY_WINDOWS.sweepAll(windowHost, true);
        releaseDrawerWeb();
        drawerHost = null;
        drawerNotice = null;
        leftMenuView = null; leftCompanionView = null;
        leftDecision = LeftDecision.NOT_READY;
        ribbonView = null; ribbonBrandView = null; ribbonRoundBox = null;
        ribbonRoundText = null; ribbonCompTitle = null;
        ribbonSummaryView = null;
        portrait = null;
        portraitPath = "";
        portraitSlot = null;
        lastRibbonContent = null;
        ribbonLeftModeBtn = null; ribbonQuickHideLeftBtn = null; ribbonExpandBtn = null; ribbonMinimizeBtn = null;
        ball = null; panel = null; panelTopBar = null; panelGripPill = null; panelLiteBadge = null;
        unlockChip = null; sizeButton = null;
        detailAutoHidden = false; detailAutoSuppressed = false; matchHud = new MatchHudState(); lastCompanionPhaseKey = "";
        hudInitialized = false; expanded = false; stripMode = false; stripLocked = false;
        hudGesture = false;
        visibility.resetAll();
        resetVisualFits();
        ribbonMinimizedToBall = false; portraitBallCollapsed = true;
        leftMenuOpen = false; hiddenForCapture = false; panelIme.request(false);
    }

    private void dispose() {
        if (disposed) return;
        disposed = true;
        if (active == this) active = null;
        if (displayManager != null && displayListenerRegistered) {
            try { displayManager.unregisterDisplayListener(displayListener); } catch (RuntimeException ignored) {}
            displayListenerRegistered = false;
        }
        if (!hostOnly) {
            disposeHudChromeOnly();
        }
        foregroundPromoted = false;
        stopForeground(STOP_FOREGROUND_REMOVE);
    }

    @Override public void onDestroy() {
        HotUpdateManager.getInstance(this).unlisten(updateIndicator);
        boolean wasHostOnly = hostOnly;
        dispose();
        if (!wasHostOnly && LanHostServer.isEnabled() && !StrongholdVpnService.isRunning()) {
            LanHostServer.ensureKeepalive(getApplicationContext());
        }
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
