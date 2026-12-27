package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    static final String EXTRA_OCCLUSION_GUIDE = "prts_occlusion_guide";
    private static final int REQ_FILE_CHOOSER = 41;
    private static final int REQ_NOTIFICATIONS = 20;
    private static final String LAUNCHER_PREFS = "prts_launcher_prefs";
    private static final String KEY_PREFERRED_ARKNIGHTS = "preferred_arknights_pkg";
    private static final String KEY_NOTIFY_ASKED = "notify_perm_asked";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile MainActivity currentInstance;
    private static boolean visible;
    static boolean isVisible() { return visible; }

    private WebView guide;
    private static boolean guideOpened;
    private ValueCallback<Uri[]> pendingFileChooser;
    private TextView permissionBadge;
    private TextView captureErrorBanner;
    private LinearLayout checklistBody;
    private Button vpnToggleBtn;
    private Button stopButton;
    private TextView versionStatus;
    private FrameLayout home;
    private ScrollView homeScroll;
    private WebView homeWeb;
    java.io.File appliedHomeSlot; // 只在 HotUpdateManager 锁内读写，渲染进程重建后仍指向同一次应用。
    private View announcementDot, activityDot;
    private volatile String homePanel = "";
    private Runnable unregisterBack;
    private boolean permissionsExpanded;
    private HotUpdateManager updates;
    private final Runnable updateListener = this::renderUpdate;
    private String prompted = "";
    private Button serverSwitchBtn;
    private LinearLayout root;
    private boolean overlayRequestedOnPause;
    private int lastOcclusionStatus = PrtsOcclusionAccessibilityService.UNSUPPORTED;
    private AlertDialog occlusionDialog;
    private int guideCrashCount;
    private long lastGuideCrashMs;
    private int homeCrashes;

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private boolean isLiteMode() {
        try {
            return getPackageName().contains("telemetry") || !getResources().getBoolean(R.bool.covenant_scan_enabled);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private String overlayLabel() {
        return isLiteMode() ? "悬浮战报仪" : "悬浮助手";
    }

    private GradientDrawable box(int fill, int radius, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setCornerRadius(dp(radius));
        d.setStroke(dp(1), stroke);
        return d;
    }

    static void openOcclusionSettings(Context context, boolean info) {
        Intent intent = info ? new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.getPackageName()))
                : new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
        try { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch (RuntimeException ignored) { Toast.makeText(context, "请从系统设置手动打开", Toast.LENGTH_SHORT).show(); }
    }

    private void occlusionSection(LinearLayout content, String heading, String... lines) {
        TextView title = label(heading, 14, 0xff7ceeff, true);
        title.setPadding(0, dp(14), 0, dp(2));
        content.addView(title);
        for (String line : lines) {
            TextView text = label("• " + line, 13, 0xffdee8f4, false);
            text.setLineSpacing(dp(3), 1f);
            text.setPadding(0, dp(4), 0, 0);
            content.addView(text);
        }
    }

    private void showOcclusionGuide() {
        int status = PrtsOcclusionAccessibilityService.status(this);
        if (status < 0 || occlusionDialog != null) return;
        boolean active = status == PrtsOcclusionAccessibilityService.ACTIVE;
        boolean disconnected = status == PrtsOcclusionAccessibilityService.DISCONNECTED;
        String action = active ? "管理设置" : disconnected ? "去重新开启" : "前往设置";
        ScrollView scroll = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), 0, dp(20), dp(16));
        scroll.addView(content);
        if (disconnected) {
            TextView warning = label("系统仍保留授权，服务已断开。请到无障碍设置中关闭后再开启一次。", 13, 0xfffbbf24, true);
            warning.setPadding(0, dp(12), 0, 0);
            content.addView(warning);
        }
        occlusionSection(content, "开启后有什么用？",
                "开启后，助手会在你操作游戏、回合切换、退出对局等关键时刻，短暂识别游戏画面，自动隐藏可能遮挡游戏内容的助手信息，并在合适时恢复显示。",
                "部分识别会在游戏自动切换阶段时触发，无须手动点击。",
                "切出去回消息或回桌面时，助手会隐藏，回到游戏后恢复。");
        occlusionSection(content, "不开启可以吗？",
                "此功能为可选功能，关闭后仍可正常使用助手的基础功能。",
                "挡住画面时，点顶栏「隐藏左栏」，看完再点「显示左栏」。");
        occlusionSection(content, "为什么需要无障碍权限？",
                "只用来判断是否在《明日方舟》中、有没有打开需要避让的界面，以便隐藏或恢复助手。");
        occlusionSection(content, "隐私与安全",
                "画面仅在本机临时处理，识别完成后立即丢弃，不持续录屏，不保存或上传画面，不代替玩家操作游戏。",
                "不读取聊天内容或窗口文字。");
        occlusionSection(content, "如何开启或关闭？",
                "点「" + action + "」，在系统无障碍设置中找到「" + getString(R.string.app_name)
                        + "」，打开开关并确认授权。随时可以在同一处关闭。");
        occlusionSection(content, "服务断开怎么办？",
                "若从最近任务划掉应用后服务断开，可开启后台保活，或到无障碍设置重新开启一次。");
        if (Build.VERSION.SDK_INT >= 33) {
            occlusionSection(content, "提示「受限设置」？",
                    "确认信任此应用后，在应用信息右上角点「⋮」，选择「允许受限设置」，再返回无障碍设置开启。");
            actionButton(content, "打开应用信息", 0xff14304d, 0xff275478, 0xff7ceeff, 46,
                    v -> openOcclusionSettings(this, true));
        }
        TextView title = label("智能避让 · " + (active ? "已开启" : disconnected ? "服务已断开" : "可选"), 17, 0xfff5f7ff, true);
        title.setPadding(dp(20), dp(16), dp(20), dp(6));
        AlertDialog dialog = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setCustomTitle(title).setView(scroll)
                .setNegativeButton(active ? "关闭" : disconnected ? "稍后再说" : "暂不开启", null)
                .setPositiveButton(action, (d, w) -> openOcclusionSettings(this, false)).create();
        dialog.setOnDismissListener(d -> occlusionDialog = null);
        occlusionDialog = dialog;
        dialog.show();
        if (dialog.getWindow() != null) dialog.getWindow().setBackgroundDrawable(box(0xff101c2b, 2, 0xff275478));
        Button pos = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        Button neg = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
        if (pos != null) pos.setTextColor(0xff7ceeff);
        if (neg != null) neg.setTextColor(0xffb4c9dd);
    }

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        updates = HotUpdateManager.getInstance(getApplicationContext());
        updates.listen(updateListener);
        if (!updates.isUpdatesDisabled() && "idle".equals(updates.snapshot(false).optString("status"))) updates.checkForUpdates();
        OverlayService.installProcessCrashGuard();
        currentInstance = this;
        if (savedInstanceState != null) prompted = savedInstanceState.getString("prompted", "");
        showHome();
        if (savedInstanceState != null) {
            String panel = savedInstanceState.getString("homePanel", "");
            if (!panel.isEmpty()) openHomePanel(panel);
        }
        if (getIntent() != null && getIntent().getBooleanExtra(EXTRA_OCCLUSION_GUIDE, false)) showOcclusionGuide();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra(EXTRA_OCCLUSION_GUIDE, false)) showOcclusionGuide();
    }

    private void prepareRoot() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(isLiteMode() ? 0xff091119 : 0xff0d1217);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            } else {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        setContentView(root);
        root.requestApplyInsets();
    }

    private TextView label(String value, float size, int color, boolean bold) {
        TextView tv = new TextView(this);
        tv.setText(value);
        tv.setTextSize(size);
        tv.setTextColor(color);
        if (bold) tv.setTypeface(null, 1);
        return tv;
    }

    private Button actionButton(LinearLayout parent, String text, int fill, int stroke, int textColor, int heightDp, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(14f);
        b.setTypeface(null, 1);
        b.setTextColor(textColor);
        b.setMinHeight(dp(heightDp));
        b.setMinimumHeight(dp(heightDp));
        b.setBackground(box(fill, 4, stroke));
        b.setOnClickListener(action);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.bottomMargin = dp(10);
        parent.addView(b, lp);
        return b;
    }

    private void closeGuide() {
        if (guide == null) return;
        setBackHandler(false);
        if (guide.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) guide.getParent()).removeView(guide);
        guide.destroy();
        guide = null;
    }

    private void fitLine(TextView text, int min, int max) {
        text.setMaxLines(1);
        text.setAutoSizeTextTypeUniformWithConfiguration(min, max, 1, TypedValue.COMPLEX_UNIT_DIP);
    }

    private View headerAction(LinearLayout row, String title, String action, int fill, int line) {
        FrameLayout button = new FrameLayout(this);
        button.setBackground(box(fill, 2, line));
        button.setOnClickListener(v -> openHomePanel(action));
        button.setFocusable(true);
        TextView label = label(title, 13, 0xfff5f7ff, true);
        label.setGravity(Gravity.CENTER);
        fitLine(label, 11, 14);
        button.addView(label, new FrameLayout.LayoutParams(-1, -1));
        View dot = new View(this);
        dot.setBackground(box(0xffffd278, 3, 0xffffd278));
        dot.setVisibility(View.INVISIBLE);
        FrameLayout.LayoutParams badge = new FrameLayout.LayoutParams(dp(6), dp(6), Gravity.RIGHT | Gravity.TOP);
        badge.setMargins(0, dp(2), dp(2), 0);
        button.addView(dot, badge);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(46), -1);
        lp.leftMargin = dp(6);
        row.addView(button, lp);
        return dot;
    }

    private TextView shortcut(LinearLayout row, String title, String description, Runnable open) {
        LinearLayout cell = new LinearLayout(this);
        cell.setOrientation(LinearLayout.VERTICAL);
        cell.setGravity(Gravity.CENTER_VERTICAL);
        cell.setPadding(dp(10), dp(11), dp(10), dp(11));
        cell.setBackground(box(isLiteMode() ? 0xff122436 : 0xff191d5c, 4, isLiteMode() ? 0xff275478 : 0xff3d45a8));
        TextView heading = label(title, 13.5f, 0xfff5f7ff, true);
        fitLine(heading, 10, 14);
        cell.addView(heading);
        TextView sub = label(description, 11.5f, 0xffb4c9dd, false);
        sub.setPadding(0, dp(4), 0, 0);
        cell.addView(sub);
        cell.setOnClickListener(v -> open.run());
        cell.setFocusable(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -1, 1);
        if (row.getChildCount() > 0) lp.leftMargin = dp(8);
        row.addView(cell, lp);
        return sub;
    }

    private void showHome() {
        closeGuide();
        prepareRoot();

        home = new FrameLayout(this);
        root.addView(home, new LinearLayout.LayoutParams(-1, -1));
        homeScroll = new ScrollView(this);
        homeScroll.setBackgroundColor(isLiteMode() ? 0xff091119 : 0xff0d1217);
        homeScroll.setClickable(true);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(18), dp(16), dp(18), dp(24));
        homeScroll.addView(body);
        home.addView(homeScroll);

        boolean isLite = isLiteMode();
        int accentBg = isLite ? 0xff00d9ff : 0xff2c49ff;
        int accentStroke = isLite ? 0xff00d9ff : 0xffff2eb8;
        int accentText = isLite ? 0xff061328 : 0xfff5f7ff;
        int cardBg = isLite ? 0xff0e1b29 : 0xff13164a;
        int cardStroke = isLite ? 0xff1e3d59 : 0xff2f3590;
        int secBtnBg = isLite ? 0xff122436 : 0xff191d5c;
        int secBtnStroke = isLite ? 0xff275478 : 0xff3d45a8;
        int tipsBg = isLite ? 0xff0b1521 : 0xff10133e;
        int tipsStroke = isLite ? 0xff1a334a : 0xff272d7a;

        // 顶部品牌标识
        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = label(getString(R.string.product_title), 20f, 0xfff5f7ff, true);
        title.setGravity(Gravity.CENTER_VERTICAL);
        fitLine(title, 11, 20);
        if (getResources().getBoolean(R.bool.show_home_icon)) {
            Drawable mark = getDrawable(getApplicationInfo().icon);
            if (mark != null) {
                mark.setBounds(0, 0, dp(26), dp(26));
                title.setCompoundDrawables(mark, null, null, null);
                title.setCompoundDrawablePadding(dp(6));
            }
        }
        headerRow.addView(title, new LinearLayout.LayoutParams(0, -1, 1));
        announcementDot = headerAction(headerRow, "公告", "announcement", secBtnBg, secBtnStroke);
        activityDot = headerAction(headerRow, "活动", "activity", secBtnBg, secBtnStroke);
        body.addView(headerRow, new LinearLayout.LayoutParams(-1, dp(34)));

        TextView subtitle = label(getString(R.string.home_subtitle), 13f, 0xff00d9ff, true);
        subtitle.setPadding(0, dp(4), 0, dp(10));
        body.addView(subtitle);
        vpnToggleBtn = actionButton(body, captureButtonLabel(), 0xff122052, 0xff00d9ff, 0xff7ceeff, 46, v -> toggleVpnCapture());
        actionButton(body, "② 开启" + overlayLabel() + " · 进入游戏", accentBg, accentStroke, accentText, 48, v -> startOverlay());

        // ===== 首屏运行权限与环境体检面板（所有缺权与 VPN 冲突第一页直出 + 一键直达解决方案） =====
        LinearLayout healthCard = new LinearLayout(this);
        healthCard.setOrientation(LinearLayout.VERTICAL);
        healthCard.setPadding(dp(14), dp(12), dp(14), dp(10));
        healthCard.setBackground(box(cardBg, 6, cardStroke));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(-1, -2);
        cardLp.bottomMargin = dp(14);
        body.addView(healthCard, cardLp);

        permissionBadge = label("", 13.5f, 0xff34d399, true);
        permissionBadge.setOnClickListener(v -> { permissionsExpanded = !permissionsExpanded; updatePermission(); });
        healthCard.addView(permissionBadge);

        captureErrorBanner = label("", 12f, 0xfffef08a, false);
        captureErrorBanner.setPadding(dp(10), dp(7), dp(10), dp(7));
        captureErrorBanner.setBackground(box(0xff3a1728, 4, 0xfff43f5e));
        LinearLayout.LayoutParams errLp = new LinearLayout.LayoutParams(-1, -2);
        errLp.topMargin = dp(8);
        captureErrorBanner.setVisibility(View.GONE);
        healthCard.addView(captureErrorBanner, errLp);

        checklistBody = new LinearLayout(this);
        checklistBody.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams listLp = new LinearLayout.LayoutParams(-1, -2);
        listLp.topMargin = dp(8);
        healthCard.addView(checklistBody, listLp);

        // 多服切换按钮（同时安装官服/B服/外服时显示）
        serverSwitchBtn = actionButton(
            body,
            "",
            secBtnBg, secBtnStroke, 0xffcbd5e1, 38, v -> showServerPickerDialog(false)
        );
        serverSwitchBtn.setTextSize(12.5f);
        serverSwitchBtn.setVisibility(View.GONE);

        LinearLayout first = new LinearLayout(this), second = new LinearLayout(this);
        for (LinearLayout row : new LinearLayout[]{first, second}) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.bottomMargin = dp(8);
            body.addView(row, lp);
        }
        shortcut(first, isLite ? "历史战报复盘" : "攻略与战报复盘",
            isLite ? "看历局数据与首领伤害" : "看配阵、禁选、历局战报", () -> showGuide(isLite ? "report" : "guide"));
        shortcut(first, "意见反馈 / 提交工单", "报 Bug、传录屏、查官方回复", () -> showGuide("feedback"));
        shortcut(second, "社区账号登录", "登录发工单、评论、同步", () -> showGuide("account"));
        String shell = updates.snapshot(false).optString("nativeVersion");
        if (updates.isUpdatesDisabled()) {
            versionStatus = shortcut(second, "版本信息 · 底壳 " + shell, "官方更新已禁用",
                () -> openHomePanel("update"));
        } else {
            versionStatus = shortcut(second, "版本与热更新 · 底壳 " + shell, "", () -> {
                HomeUpdate update = new HomeUpdate(updates.snapshot(false), LocalDate.now());
                if (!update.busy) updates.checkForUpdates(true);
                openHomePanel("update");
            });
        }
        fitLine(versionStatus, 10, 12);
        actionButton(body, "无线网页副屏\n用平板或电脑浏览器看实时态势", secBtnBg, secBtnStroke,
            0xfff5f7ff, 54, v -> showGuide("lan")).setTextSize(13f);
        stopButton = actionButton(body, "关闭" + overlayLabel() + "与抓包", cardBg, cardStroke, 0xffc7cef5, 40, v -> new AlertDialog.Builder(this)
            .setTitle("关闭" + overlayLabel() + "与抓包？")
            .setMessage("悬浮球会消失，实时同步将停止。只想隐藏面板，请在浮窗中点「收起」。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认关闭", (dialog, which) -> {
            stopService(new Intent(this, OverlayService.class));
            stopService(new Intent(this, CovenantScanService.class));
            StrongholdVpnService.stopActive(this);
            updatePermission();
            Toast.makeText(this, overlayLabel() + "与抓包已关闭，本局进度已保留", Toast.LENGTH_SHORT).show();
        }).show());

        // 精简说明卡片
        LinearLayout tipsCard = new LinearLayout(this);
        tipsCard.setOrientation(LinearLayout.VERTICAL);
        tipsCard.setPadding(dp(14), dp(12), dp(14), dp(12));
        tipsCard.setBackground(box(tipsBg, 6, tipsStroke));
        LinearLayout.LayoutParams tipsLp = new LinearLayout.LayoutParams(-1, -2);
        tipsLp.topMargin = dp(4);
        body.addView(tipsCard, tipsLp);
        tipsCard.addView(label("手势与隐私说明", 12.5f, 0xffcbd5e1, true));
        TextView tipsBody = label(
            (isLite
                ? "• 点「收球」缩为悬浮球；单击悬浮球展开顶栏，点顶栏展开战报抽屉。开启智能避让后切出游戏自动隐藏。\n"
                    + "• 本机实时抓包：基于 Android VpnService 仅旁路解析明日方舟对局包（不改包、不经外服、不影响微信等其他 App）；与梯子/加速器互斥，建议在开局前开启（对局中途开关可能触发游戏短重连）。\n"
                    + "• 实时血量、漏怪协防、出怪预告与首领伤害均由本机实时解析完成，不保存截图、不上传云端；无需无障碍权限、无需 Root。"
                : "• 点「收球」缩为悬浮球；单击悬浮球展开顶栏，点顶栏展开抽屉。开启智能避让后切出游戏自动隐藏。\n"
                    + "• 本机实时抓包：基于 Android VpnService 仅旁路解析明日方舟对局包（不改包、不经外服、不影响微信等其他 App）；与梯子/加速器互斥，建议在开局前开启（对局中途开关可能触发游戏短重连）。\n"
                    + "• 禁选、回合、4 席态势与商店描框均由本机实时解析完成，不保存截图、不上传云端；无需无障碍权限、无需 Root。"),
            11.8f, 0xff94a3b8, false
        );
        tipsBody.setLineSpacing(dp(3), 1f);
        tipsBody.setPadding(0, dp(5), 0, 0);
        tipsCard.addView(tipsBody);

        updatePermission();
        startHomeWeb();
        renderUpdate();
    }

    private void addChecklistRow(
        LinearLayout parent,
        String statusDot,
        int statusColor,
        String title,
        String desc,
        String actionText,
        boolean urgent,
        View.OnClickListener action
    ) {
        if ("✓".equals(statusDot) && action == null && !permissionsExpanded) return;
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(10), dp(8), dp(10), dp(8));
        int bg = urgent ? 0xff2b1433 : (isLiteMode() ? 0xff102030 : 0xff171b54);
        int stroke = urgent ? 0xfff43f5e : (isLiteMode() ? 0xff1d3d58 : 0xff2c3386);
        row.setBackground(box(bg, 4, stroke));
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(-1, -2);
        rlp.bottomMargin = dp(6);

        LinearLayout left = new LinearLayout(this);
        left.setOrientation(LinearLayout.VERTICAL);
        TextView heading = label(statusDot + " " + title, 12.5f, statusColor, true);
        left.addView(heading);
        if (desc != null) {
            TextView detail = label(desc, 11.2f, 0xffaeb8d8, false);
            detail.setPadding(0, dp(2), 0, 0);
            detail.setLineSpacing(dp(2), 1f);
            left.addView(detail);
        }
        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(0, -2, 1f);
        leftLp.rightMargin = dp(8);
        row.addView(left, leftLp);

        if (actionText != null && action != null) {
            Button btn = new Button(this);
            btn.setText(actionText);
            btn.setAllCaps(false);
            btn.setTextSize(11.5f);
            btn.setTypeface(null, 1);
            btn.setTextColor(urgent ? 0xffffffff : 0xff7ceeff);
            btn.setMinWidth(0);
            btn.setMinimumWidth(dp(64));
            btn.setMinHeight(0);
            btn.setMinimumHeight(dp(30));
            btn.setPadding(dp(10), dp(4), dp(10), dp(4));
            btn.setBackground(box(urgent ? 0xffe11d48 : 0xff14304d, 3, urgent ? 0xfffb7185 : 0xff00d9ff));
            btn.setOnClickListener(action);
            row.addView(btn, new LinearLayout.LayoutParams(-2, -2));
        }
        parent.addView(row, rlp);
    }

    private boolean isIgnoringBatteryOptimizationsSafe() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            return pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean canRequestInstallsSafe() {
        if (Build.VERSION.SDK_INT < 26) return true;
        try {
            return getPackageManager().canRequestPackageInstalls();
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean hasNotificationPermissionSafe() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void requestOrOpenNotificationSettings() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (hasNotificationPermissionSafe()) {
            updatePermission();
            return;
        }
        SharedPreferences prefs = getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE);
        boolean askedBefore = prefs.getBoolean(KEY_NOTIFY_ASKED, false);
        boolean shouldExplain = shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        if (askedBefore && !shouldExplain) {
            openNotificationSettings();
            return;
        }
        prefs.edit().putBoolean(KEY_NOTIFY_ASKED, true).apply();
        requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFICATIONS);
    }

    private void openNotificationSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            startActivity(intent);
            Toast.makeText(this, "请开启通知权限，方便状态栏控球与防后台被杀", Toast.LENGTH_LONG).show();
        } catch (RuntimeException ignored) {
            openAppDetailsSettings("请在应用详情中开启「通知权限」");
        }
    }

    private void openBatteryOptimizationSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            Toast.makeText(this, "请找到「" + getString(R.string.app_name) + "」设为不优化/无限制，并允许后台运行", Toast.LENGTH_LONG).show();
        } catch (RuntimeException ignored) {
            openAppDetailsSettings("请在「耗电管理/电池」中允许本应用无限制后台运行");
        }
    }

    private void openUnknownAppSourcesSettings() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            Toast.makeText(this, "开启后即可支持 Mirror酱 应用内一键高速升级", Toast.LENGTH_LONG).show();
        } catch (RuntimeException ignored) {
            openAppDetailsSettings("请在应用权限中允许「安装未知应用」");
        }
    }

    private void openAppDetailsSettings(String toastTip) {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
            if (toastTip != null) Toast.makeText(this, toastTip, Toast.LENGTH_LONG).show();
        } catch (RuntimeException ignored) {
            Toast.makeText(this, toastTip != null ? toastTip : "请在系统设置中管理本应用权限", Toast.LENGTH_LONG).show();
        }
    }

    private void toggleVpnCapture() {
        if (BattleCaptureState.isRunning()) {
            BattleCaptureState.TelemetrySnapshot snap = BattleCaptureState.buildTelemetrySnapshot();
            boolean midMatch = snap.currentRound > 0 && !"idle".equals(snap.phase) && !"end".equals(snap.phase) && !"lobby".equals(snap.phase);
            if (midMatch) {
                new AlertDialog.Builder(this)
                    .setTitle("当前正在对局中")
                    .setMessage("当前处于第 R" + snap.currentRound + " 回合对局中，中途关闭本机抓包可能触发《明日方舟》短暂重连。\n\n确定现在停止本机抓包吗？")
                    .setPositiveButton("仍要停止", (d, w) -> {
                        StrongholdVpnService.stopActive(this);
                        updatePermission();
                        Toast.makeText(this, "已停止本机实时抓包", Toast.LENGTH_SHORT).show();
                    })
                    .setNegativeButton("暂不停止", null)
                    .show();
                return;
            }
            StrongholdVpnService.stopActive(this);
            updatePermission();
            Toast.makeText(this, "已停止本机实时抓包", Toast.LENGTH_SHORT).show();
        } else {
            try {
                if (StrongholdVpnService.blockExternalVpn(this)) {
                    updatePermission();
                    new AlertDialog.Builder(this)
                        .setTitle("检测到加速器 / 其他 VPN 运行中")
                        .setMessage("本机实时抓包基于 Android VpnService，与系统梯子/加速器互斥。\n\n"
                            + "• 建议先手动关闭加速器后再开启抓包。\n"
                            + "• 若选择「强行接管」，系统会立刻断开当前梯子/加速器；且关闭本机抓包后不会自动恢复，需您手动重开梯子。\n"
                            + "• 建议开局前先开启，对局中途开关可能触发游戏短重连。")
                        .setPositiveButton("仍要强行接管", (d, w) -> launchVpnPermission(true))
                        .setNegativeButton("先去关梯子", null)
                        .show();
                    return;
                }
                launchVpnPermission(false);
            } catch (RuntimeException error) {
                Toast.makeText(this, "无法打开本机抓包授权", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void launchVpnPermission(boolean force) {
        try {
            startActivity(new Intent(this, VpnPermissionActivity.class)
                .putExtra(StrongholdVpnService.EXTRA_FORCE_TAKEOVER, force));
        } catch (RuntimeException error) {
            Toast.makeText(this, "无法打开本机抓包授权，请检查系统设置", Toast.LENGTH_LONG).show();
        }
    }

    private String captureButtonLabel() {
        return "① 开启本机实时抓包 · 建议进局前先开";
    }

    static void onOcclusionConnectionChanged() {
        MainActivity activity = currentInstance;
        if (activity == null || !visible || activity.isFinishing() || activity.isDestroyed()) return;
        activity.updatePermission();
        if (activity.guide != null) activity.guide.evaluateJavascript(
                "window.dispatchEvent(new Event('prts-hud-prefs-changed'))", null);
    }

    private void addOcclusionRow() {
        int status = PrtsOcclusionAccessibilityService.status(this);
        if (status < 0) return;
        boolean active = status == PrtsOcclusionAccessibilityService.ACTIVE;
        boolean disconnected = status == PrtsOcclusionAccessibilityService.DISCONNECTED;
        if (visible && active && lastOcclusionStatus >= 0 && lastOcclusionStatus != status) {
            if (occlusionDialog != null) occlusionDialog.dismiss();
            Toast.makeText(this, "智能避让已开启。查看游戏详情时，左侧信息栏将自动隐藏，关闭详情后恢复。", Toast.LENGTH_LONG).show();
        }
        if (visible) lastOcclusionStatus = status;
        addChecklistRow(checklistBody, active ? "✓" : disconnected ? "▲" : "○",
                active ? 0xff34d399 : disconnected ? 0xfffbbf24 : 0xff93c5fd,
                active ? "智能避让 · 已开启" : disconnected ? "智能避让 · 服务已断开" : "无障碍智能避让（可选）",
                active ? null : disconnected ? "系统仍保留授权。请重新开启智能避让，其他功能可正常使用。"
                        : "查看游戏详情时自动隐藏挡住画面的左侧信息栏，关闭后恢复。切出游戏自动隐藏助手，回游戏恢复。不开启也能正常使用助手。",
                active ? "管理设置" : disconnected ? "去恢复" : "查看说明", false, v -> showOcclusionGuide());
    }

    private void updatePermission() {
        boolean canOverlay = Settings.canDrawOverlays(this);
        boolean vpnOn = BattleCaptureState.isRunning();
        if (stopButton != null) stopButton.setVisibility(vpnOn || OverlayService.isHudRunning() ? View.VISIBLE : View.GONE);
        boolean hasNotify = hasNotificationPermissionSafe();
        boolean ignoreBattery = isIgnoringBatteryOptimizationsSafe();
        boolean canInstall = canRequestInstallsSafe();
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        boolean extVpn = !vpnOn && StrongholdVpnService.hasExternalActiveVpn(this, cm);
        List<String> installedGames = findInstalledArknightsList();

        if (permissionBadge != null) {
            if (!canOverlay) {
                permissionBadge.setText("▲ 请先开启悬浮窗 · " + (permissionsExpanded ? "收起权限明细 ▴" : "查看全部权限 ▾"));
                permissionBadge.setTextColor(0xfffb7185);
            } else {
                permissionBadge.setText("✓ 悬浮窗已就绪 · " + (permissionsExpanded ? "收起权限明细 ▴" : "查看全部权限 ▾"));
                permissionBadge.setTextColor(0xff34d399);
            }
        }

        if (captureErrorBanner != null) {
            String errStatus = BattleCaptureState.currentStatus();
            String errMsg = BattleCaptureState.currentMessage();
            if ("error".equals(errStatus) && errMsg != null && !errMsg.isEmpty()) {
                captureErrorBanner.setText("▲ 抓包提醒：" + errMsg);
                captureErrorBanner.setVisibility(View.VISIBLE);
            } else {
                captureErrorBanner.setVisibility(View.GONE);
            }
        }

        if (checklistBody != null) {
            checklistBody.removeAllViews();
            // 1. 悬浮窗权限（必需）
            if (!canOverlay) {
                addChecklistRow(checklistBody, "▲", 0xfffb7185,
                    "悬浮窗权限（必需）",
                    "游戏内显示顶栏、左框与抽屉必须开启「显示在其他应用上层」。",
                    "去开启", true, v -> openOverlaySettings());
            } else {
                addChecklistRow(checklistBody, "✓", 0xff34d399,
                    "悬浮窗权限已就绪",
                    "允许在《明日方舟》上层展示顶栏、左框与侧边抽屉。",
                    null, false, null);
            }
            if (Build.VERSION.SDK_INT >= 30) addOcclusionRow();
            // 2. 通知权限（Android 13+）
            if (Build.VERSION.SDK_INT >= 33 && !hasNotify) {
                addChecklistRow(checklistBody, "▲", 0xfffbbf24,
                    "通知权限（推荐）",
                    "开启后可在状态栏随时关闭悬浮窗与抓包，降低系统杀后台概率。",
                    "去开启", false, v -> requestOrOpenNotificationSettings());
            }
            // 3. 电池优化 / 后台保活
            if (!ignoreBattery) {
                addChecklistRow(checklistBody, "▲", 0xfffbbf24,
                    "后台保活 / 忽略电池优化（推荐）",
                    "防小米/OPPO/vivo/华为切游戏后杀掉悬浮窗或抓包；顺手开启「后台弹出界面」。",
                    "去设置", false, v -> openBatteryOptimizationSettings());
            }
            // 4. 安装未知应用（Mirror酱热更 / APK 一键升级）
            if (Build.VERSION.SDK_INT >= 26 && !canInstall) {
                addChecklistRow(checklistBody, "○", 0xff93c5fd,
                    "应用内更新安装权限（可选）",
                    "授权「安装未知应用」后，支持通过 Mirror酱 在应用内一键升级新版。",
                    "去授权", false, v -> openUnknownAppSourcesSettings());
            }
            // 5. 外部 VPN 冲突 / 游戏检测 / 中途开关提醒（独立并列展示，不互相遮蔽）
            if (extVpn) {
                addChecklistRow(checklistBody, "!", 0xfffbbf24,
                    "检测到加速器 / 梯子运行中",
                    "与本机抓包互斥；请先关梯子，或点「去抓包」确认强行接管（关抓包后需手动重开梯子）。",
                    "去抓包", true, v -> toggleVpnCapture());
            }
            if (installedGames.isEmpty()) {
                addChecklistRow(checklistBody, "!", 0xfffbbf24,
                    "未检测到《明日方舟》客户端",
                    "若已安装游戏，请在应用权限中允许「读取已安装应用列表」，否则抓包无法识别游戏。",
                    "应用权限", false, v -> openAppDetailsSettings("请允许「读取已安装应用列表」权限后返回"));
            }
            if (permissionsExpanded) {
                if (hasNotify) addChecklistRow(checklistBody, "✓", 0xff34d399, "通知已就绪", "可从通知栏关闭助手。", null, false, null);
                if (ignoreBattery) addChecklistRow(checklistBody, "✓", 0xff34d399, "后台保活已就绪", "已忽略电池优化。", null, false, null);
                if (canInstall) addChecklistRow(checklistBody, "✓", 0xff34d399, "安装权限已就绪", "可在应用内升级。", null, false, null);
            }
        }

        if (vpnToggleBtn != null) {
            if (vpnOn) {
                vpnToggleBtn.setText("① 本机实时抓包运行中 · 点击停止");
                vpnToggleBtn.setTextColor(0xff0b0d11);
                vpnToggleBtn.setBackground(box(0xff00e5ff, 4, 0xff00e5ff));
            } else if (extVpn) {
                vpnToggleBtn.setText("▲ 检测到梯子/加速器 · 点此查看处理或强行接管");
                vpnToggleBtn.setTextColor(0xfffef08a);
                vpnToggleBtn.setBackground(box(0xff3a2010, 4, 0xfff59e0b));
            } else {
                vpnToggleBtn.setText(captureButtonLabel());
                vpnToggleBtn.setTextColor(0xff67e8f9);
                vpnToggleBtn.setBackground(box(0xff0d232b, 4, 0xff00d9ff));
            }
        }

        if (serverSwitchBtn != null) {
            if (installedGames.size() >= 2) {
                String prefPkg = getPreferredArknightsPackage(installedGames);
                serverSwitchBtn.setText("当前一键启动服：" + arknightsServerLabel(prefPkg) + "（点击切换）");
                serverSwitchBtn.setVisibility(View.VISIBLE);
            } else {
                serverSwitchBtn.setVisibility(View.GONE);
            }
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATIONS) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                Toast.makeText(this, "已开启通知权限", Toast.LENGTH_SHORT).show();
            } else if (Build.VERSION.SDK_INT >= 33 && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                Toast.makeText(this, "通知权限已被拒，再次点击按钮可直接跳转系统通知设置", Toast.LENGTH_LONG).show();
            }
            updatePermission();
        }
    }

    private void openOverlaySettings() {
        overlayRequestedOnPause = true;
        try {
            Toast.makeText(this, "请在列表中找到「" + getString(R.string.app_name) + "」并开启允许显示在其他应用上层", Toast.LENGTH_LONG).show();
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException error) {
            Toast.makeText(this, "请在系统设置中为" + getString(R.string.app_name) + "开启悬浮窗权限", Toast.LENGTH_LONG).show();
        }
    }


    private static String arknightsServerLabel(String pkg) {
        if ("com.hypergryph.arknights".equals(pkg)) return "官服 (鹰角)";
        if ("com.hypergryph.arknights.bilibili".equals(pkg)) return "B服 (哔哩哔哩)";
        if ("com.YoStarEN.Arknights".equals(pkg)) return "国际服 (EN)";
        if ("com.YoStarJP.Arknights".equals(pkg)) return "日服 (JP)";
        if ("com.YoStarKR.Arknights".equals(pkg)) return "韩服 (KR)";
        if ("tw.txwy.and.arknights".equals(pkg)) return "繁中服 (TW)";
        return pkg == null ? "未知服务器" : pkg;
    }

    private List<String> findInstalledArknightsList() {
        List<String> found = new ArrayList<>();
        PackageManager pm = getPackageManager();
        if (pm == null) return found;
        for (String pkg : OverlayOcclusion.GAMES) {
            try {
                if (pm.getLaunchIntentForPackage(pkg) != null) found.add(pkg);
            } catch (RuntimeException ignored) {}
        }
        return found;
    }

    private String getPreferredArknightsPackage(List<String> installed) {
        String saved = getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE).getString(KEY_PREFERRED_ARKNIGHTS, "");
        if (saved != null && installed.contains(saved)) return saved;
        return installed.isEmpty() ? "" : installed.get(0);
    }

    private void showServerPickerDialog(final boolean launchAfterPick) {
        final List<String> installed = findInstalledArknightsList();
        if (installed.isEmpty()) return;
        String[] labels = new String[installed.size()];
        for (int i = 0; i < installed.size(); i++) labels[i] = arknightsServerLabel(installed.get(i));
        new AlertDialog.Builder(this)
            .setTitle("选择要启动的《明日方舟》客户端")
            .setItems(labels, (dialog, which) -> {
                String chosen = installed.get(which);
                getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE).edit().putString(KEY_PREFERRED_ARKNIGHTS, chosen).apply();
                updatePermission();
                if (launchAfterPick) startOverlayWithPackage(chosen);
            })
            .setNegativeButton("取消", null)
            .show();
    }

    private boolean launchArknightsPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        PackageManager pm = getPackageManager();
        if (pm == null) return false;
        try {
            Intent launch = pm.getLaunchIntentForPackage(pkg);
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(launch);
                return true;
            }
        } catch (RuntimeException ignored) {}
        return false;
    }

    private void startOverlay() {
        if (!Settings.canDrawOverlays(this)) {
            new AlertDialog.Builder(this)
                .setTitle("需要先开启悬浮窗权限")
                .setMessage("开启" + overlayLabel() + "前，需要在系统设置中找到「" + getString(R.string.app_name) + "」，并打开「允许显示在其他应用上层」。")
                .setPositiveButton("前往开启", (d, w) -> openOverlaySettings())
                .setNegativeButton("稍后再说", null)
                .show();
            return;
        }
        List<String> installed = findInstalledArknightsList();
        String saved = getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE).getString(KEY_PREFERRED_ARKNIGHTS, "");
        if (installed.size() >= 2 && (saved == null || !installed.contains(saved))) {
            showServerPickerDialog(true);
            return;
        }
        startOverlayWithPackage(getPreferredArknightsPackage(installed));
    }

    private void startOverlayWithPackage(String targetPkg) {
        boolean hadGuide = guide != null;
        try {
            startForegroundService(new Intent(this, OverlayService.class));
            if (hadGuide) showHome();
            PrtsOcclusionAccessibilityService.onLaunchingGame();
            if (!launchArknightsPackage(targetPkg)) {
                moveTaskToBack(true);
                Toast.makeText(this, overlayLabel() + "已开启，请切换至明日方舟", Toast.LENGTH_SHORT).show();
            } else {
                // 若国产 ROM 静默拦截关联启动导致 700ms 后仍停留在主页，主动退后台并提示用户切游戏
                MAIN.postDelayed(() -> {
                    if (visible && !isFinishing() && !isDestroyed()) {
                        moveTaskToBack(true);
                        Toast.makeText(this, overlayLabel() + "已就绪，请手动切换至《明日方舟》", Toast.LENGTH_LONG).show();
                    }
                }, 700L);
            }
        } catch (RuntimeException error) {
            Toast.makeText(this, "无法开启" + overlayLabel() + "，请检查系统后台运行权限", Toast.LENGTH_LONG).show();
        }
    }

    private void renderUpdate() {
        if (guide != null || isFinishing() || isDestroyed() || versionStatus == null) return;
        if (updates.isUpdatesDisabled()) {
            String version = updates.snapshot(false).optString("nativeVersion");
            versionStatus.setText("版本信息 · v" + version + " · 更新已禁用");
            versionStatus.setTextColor(0xffb4c9dd);
            return;
        }
        HomeUpdate update = new HomeUpdate(updates.snapshot(false), LocalDate.now());
        versionStatus.setText(update.current + " · " + update.status);
        versionStatus.setTextColor(update.key.isEmpty() ? 0xffb4c9dd : 0xffffd278);
        prompted = update.seenKey(prompted, "update".equals(homePanel));
        if (!visible || currentInstance != this || occlusionDialog != null) return;
        if (homePanel.isEmpty() && update.shouldPrompt(prompted,
                getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE).getString("skipUpdate", ""))) {
            openHomePanel("update");
        }
    }

    // 首页原页始终在同一个 FrameLayout 内。保留 feed 实例，开关面板不重置刷新冷却。
    private void startHomeWeb() {
        homeWeb = GuideWebView.createHome(this);
        // 首页前台保持 document 可见，沿用双中心的前台冷却。原生滚动页盖在上层并独占交互。
        homeWeb.setFocusable(false);
        homeWeb.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        home.addView(homeWeb, 0, new FrameLayout.LayoutParams(-1, -1));
    }

    private void destroyHomeWeb() {
        if (homeWeb == null) return;
        home.removeView(homeWeb);
        homeWeb.destroy();
        homeWeb = null;
    }

    private void openHomePanel(String panel) {
        if ("update".equals(homePanel) && panel.isEmpty()) renderUpdate();
        homePanel = panel;
        boolean open = !panel.isEmpty();
        homeScroll.setVisibility(open ? View.INVISIBLE : View.VISIBLE);
        setBackHandler(open);
        if (homeWeb == null) {
            if (!open) return;
            startHomeWeb();
        }
        homeWeb.setFocusable(open);
        homeWeb.setFocusableInTouchMode(open);
        homeWeb.setImportantForAccessibility(open ? View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            : View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        homeWeb.evaluateJavascript("window.dispatchEvent(new Event('prts-home-change'))", null);
        if ("update".equals(panel)) renderUpdate();
    }

    void onHomeRendererGone(WebView web) {
        if (web != homeWeb) return;
        destroyHomeWeb();
        if (isFinishing() || isDestroyed()) return;
        if (++homeCrashes > 2) {
            if (homePanel.isEmpty()) return;
            openHomePanel("");
            Toast.makeText(this, "页面加载失败，请稍后重试", Toast.LENGTH_SHORT).show();
        } else if (visible) {
            if (homePanel.isEmpty()) startHomeWeb();
            else openHomePanel(homePanel);
        }
    }

    final class HomeBridge {
        private final WebView web;
        HomeBridge(WebView web) { this.web = web; }
        @JavascriptInterface public String panel() { return homePanel; }
        @JavascriptInterface public void badges(boolean announcements, boolean activities) {
            MAIN.post(() -> {
                if (web != homeWeb) return;
                announcementDot.setVisibility(announcements ? View.VISIBLE : View.INVISIBLE);
                activityDot.setVisibility(activities ? View.VISIBLE : View.INVISIBLE);
            });
        }
        @JavascriptInterface public void close(boolean skipToday) {
            MAIN.post(() -> {
                if (web != homeWeb || homePanel.isEmpty()) return;
                if (skipToday && "update".equals(homePanel)) {
                    String key = new HomeUpdate(updates.snapshot(false), LocalDate.now()).key;
                    if (!key.isEmpty()) getSharedPreferences(LAUNCHER_PREFS, MODE_PRIVATE).edit().putString("skipUpdate", key).apply();
                }
                openHomePanel("");
            });
        }
    }

    private void setBackHandler(boolean enabled) {
        if (Build.VERSION.SDK_INT < 33) return;
        if (enabled && unregisterBack == null) {
            android.window.OnBackInvokedDispatcher dispatcher = getOnBackInvokedDispatcher();
            android.window.OnBackInvokedCallback callback = this::onBackPressed;
            dispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            unregisterBack = () -> dispatcher.unregisterOnBackInvokedCallback(callback);
        } else if (!enabled && unregisterBack != null) {
            unregisterBack.run();
            unregisterBack = null;
        }
    }

    private void showGuide(String initialAction) {
        boolean isLite = isLiteMode();
        destroyHomeWeb();
        closeGuide();
        OverlayService.stopActive();
        prepareRoot();
        LinearLayout controls = new LinearLayout(this);
        controls.setBackgroundColor(isLite ? 0xff091119 : 0xff0d1217);
        controls.setPadding(dp(8), dp(4), dp(8), dp(4));
        Button back = new Button(this);
        back.setText("← 主页");
        back.setAllCaps(false);
        back.setTextSize(13f);
        back.setTextColor(0xffe0e6ff);
        back.setBackground(box(isLite ? 0xff122436 : 0xff191d5c, 4, isLite ? 0xff275478 : 0xff3d45a8));
        back.setOnClickListener(v -> showHome());
        LinearLayout.LayoutParams backLp = new LinearLayout.LayoutParams(0, dp(38), 1);
        backLp.rightMargin = dp(6);
        controls.addView(back, backLp);

        Button floatButton = new Button(this);
        floatButton.setText("切换" + overlayLabel() + " · 返回游戏");
        floatButton.setAllCaps(false);
        floatButton.setTextSize(13f);
        floatButton.setTypeface(null, 1);
        floatButton.setTextColor(isLite ? 0xff061328 : 0xfff5f7ff);
        floatButton.setBackground(box(isLite ? 0xff00d9ff : 0xff2c49ff, 4, isLite ? 0xff00d9ff : 0xffff2eb8));
        floatButton.setOnClickListener(v -> startOverlay());
        controls.addView(floatButton, new LinearLayout.LayoutParams(0, dp(38), 2));

        root.addView(controls);
        boolean skipSplash = guideOpened || !initialAction.isEmpty();
        guideOpened = true;
        guide = GuideWebView.create(this, false, () -> {
            if (isFinishing() || isDestroyed()) return;
            long now = System.currentTimeMillis();
            if (now - lastGuideCrashMs > 60_000L) guideCrashCount = 0;
            lastGuideCrashMs = now;
            if (guideCrashCount < 3) {
                guideCrashCount++;
                Toast.makeText(this, "系统内存回收了页面，正在自动重新加载…", Toast.LENGTH_SHORT).show();
                showGuide("");
            } else {
                Toast.makeText(this, "系统可用内存不足，已返回主页；请清理后台后重试", Toast.LENGTH_LONG).show();
                showHome();
            }
        }, initialAction, skipSplash);
        root.addView(guide, new LinearLayout.LayoutParams(-1, 0, 1));
        setBackHandler(true);
    }

    @Override protected void onResume() {
        super.onResume();
        if (!CovenantScanService.isCovenantMode() && !CovenantScanService.isRoundMode()) {
            OverlayService.clearStaleCaptureHide();
        }
        currentInstance = this;
        visible = true;
        if (guide != null) guide.onResume();
        else if (homeWeb != null) homeWeb.onResume();
        else if (homeCrashes <= 2) {
            if (homePanel.isEmpty()) startHomeWeb();
            else openHomePanel(homePanel);
        }
        renderUpdate();
        OverlayService.setHostAppForeground(true);
        if (overlayRequestedOnPause) {
            overlayRequestedOnPause = false;
            if (!Settings.canDrawOverlays(this)) {
                Toast.makeText(this, "尚未开启悬浮窗权限，仍可在应用内查看或随时再次点击开启", Toast.LENGTH_LONG).show();
            } else {
                Toast.makeText(this, "悬浮窗权限已开启，现在可以直接进游悬浮了", Toast.LENGTH_SHORT).show();
            }
        }
        updatePermission();
    }

    @Override protected void onPause() {
        visible = false;
        if (guide != null) guide.onPause();
        if (homeWeb != null) homeWeb.onPause();
        OverlayService.setHostAppForeground(false);
        super.onPause();
    }
    static boolean openFileChooserFromWebView(Context context, ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        MainActivity act = (context instanceof MainActivity) ? (MainActivity) context : currentInstance;
        if (act == null || act.isFinishing() || act.isDestroyed()) return false;
        if (act.pendingFileChooser != null) {
            act.pendingFileChooser.onReceiveValue(null);
            act.pendingFileChooser = null;
        }
        act.pendingFileChooser = callback;
        try {
            Intent intent = params != null ? params.createIntent() : new Intent(Intent.ACTION_GET_CONTENT);
            if (params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            act.startActivityForResult(intent, REQ_FILE_CHOOSER);
            return true;
        } catch (RuntimeException error) {
            act.pendingFileChooser = null;
            return false;
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> callback = pendingFileChooser;
            pendingFileChooser = null;
            if (callback != null) {
                Uri[] result = null;
                if (resultCode == RESULT_OK && data != null) {
                    ClipData clip = data.getClipData();
                    if (clip != null && clip.getItemCount() > 0) {
                        result = new Uri[clip.getItemCount()];
                        for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
                    } else {
                        result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                    }
                }
                callback.onReceiveValue(result);
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override public void onBackPressed() {
        if (!homePanel.isEmpty()) {
            openHomePanel("");
        } else if (guide != null) {
            WebView page = guide;
            page.evaluateJavascript("(() => {const d=document.querySelector('.m-update-dialog[open]');"
                + "if(d)d.close();return !!d})()", handled -> {
                if (guide == page && !"true".equals(handled)) showHome();
            });
        } else super.onBackPressed();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putString("prompted", prompted);
        out.putString("homePanel", homePanel);
    }
    @Override protected void onDestroy() {
        if (pendingFileChooser != null) {
            pendingFileChooser.onReceiveValue(null);
            pendingFileChooser = null;
        }
        if (currentInstance == this) currentInstance = null;
        updates.unlisten(updateListener);
        setBackHandler(false);
        destroyHomeWeb();
        if (occlusionDialog != null) occlusionDialog.dismiss();
        closeGuide();
        super.onDestroy();
    }
}
