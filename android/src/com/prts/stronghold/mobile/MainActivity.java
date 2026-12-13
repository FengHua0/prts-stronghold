package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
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
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
    static final String EXTRA_SECOND_SCREEN = "prts_second_screen";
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
    private ValueCallback<Uri[]> pendingFileChooser;
    private LinearLayout guideControls;
    private TextView permissionBadge;
    private TextView captureErrorBanner;
    private LinearLayout checklistBody;
    private Button vpnToggleBtn;
    private Button serverSwitchBtn;
    private LinearLayout root;
    private boolean secondScreenActive;
    private boolean overlayRequestedOnPause;
    private int guideCrashCount;
    private long lastGuideCrashMs;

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

    static void setSecondScreenFromBridge(final Context context, final boolean enabled) {
        MAIN.post(() -> {
            if (enabled) {
                MainActivity act = currentInstance;
                if (act != null && !act.isFinishing() && !act.isDestroyed() && visible) {
                    OverlayService.stopActive();
                    if (act.guide == null) act.showGuide();
                    act.applySecondScreenMode(true);
                } else {
                    try {
                        Intent intent = new Intent(context, MainActivity.class)
                            .putExtra(EXTRA_SECOND_SCREEN, true)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                        context.startActivity(intent);
                        // 悬浮窗交由 onCreate/onNewIntent 真正进入主页后再停止，防国产 ROM 静默拦截后台弹窗导致双端落空
                    } catch (RuntimeException error) {
                        Toast.makeText(context.getApplicationContext(),
                            "系统拦截了后台切回主界面，请手动切回本应用进入横屏副屏",
                            Toast.LENGTH_LONG).show();
                    }
                }
            } else {
                MainActivity act = currentInstance;
                if (act != null && !act.isFinishing() && !act.isDestroyed() && act.secondScreenActive) {
                    act.applySecondScreenMode(false);
                }
            }
        });
    }

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        HotUpdateManager.getInstance(getApplicationContext()).checkForUpdates();
        OverlayService.installProcessCrashGuard();
        currentInstance = this;
        if (getIntent() != null && getIntent().getBooleanExtra(EXTRA_SECOND_SCREEN, false)) {
            OverlayService.stopActive();
            showGuide();
            applySecondScreenMode(true);
        } else {
            showHome();
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra(EXTRA_SECOND_SCREEN, false)) {
            OverlayService.stopActive();
            if (guide == null) showGuide();
            applySecondScreenMode(true);
        }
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

    private void showHome() {
        boolean wasSecondScreen = secondScreenActive;
        guideControls = null;
        if (guide != null) { guide.destroy(); guide = null; }
        prepareRoot();
        if (wasSecondScreen) applySecondScreenMode(false);

        ScrollView scroll = new ScrollView(this);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(18), dp(20), dp(18), dp(24));
        scroll.addView(body);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, -1));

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
        TextView chip = label(isLite ? "LITE" : "PRTS", 12f, accentText, true);
        chip.setPadding(dp(8), dp(3), dp(8), dp(3));
        chip.setBackground(box(accentBg, 3, accentStroke));
        headerRow.addView(chip);
        TextView title = label("  " + getString(R.string.product_title), 20f, 0xfff5f7ff, true);
        if (getResources().getBoolean(R.bool.show_home_icon)) {
            Drawable mark = getDrawable(getApplicationInfo().icon);
            if (mark != null) {
                mark.setBounds(0, 0, dp(26), dp(26));
                title.setCompoundDrawables(mark, null, null, null);
                title.setCompoundDrawablePadding(dp(6));
            }
        }
        headerRow.addView(title);
        body.addView(headerRow);

        TextView subtitle = label(getString(R.string.home_subtitle), 13f, 0xff00d9ff, true);
        subtitle.setPadding(0, dp(6), 0, dp(12));
        body.addView(subtitle);

        // ===== 首屏运行权限与环境体检面板（所有缺权与 VPN 冲突第一页直出 + 一键直达解决方案） =====
        LinearLayout healthCard = new LinearLayout(this);
        healthCard.setOrientation(LinearLayout.VERTICAL);
        healthCard.setPadding(dp(14), dp(12), dp(14), dp(10));
        healthCard.setBackground(box(cardBg, 6, cardStroke));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(-1, -2);
        cardLp.bottomMargin = dp(14);
        body.addView(healthCard, cardLp);

        permissionBadge = label("", 13.5f, 0xff34d399, true);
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

        // 主 CTA
        actionButton(body, isLite ? "开启悬浮战报仪 · 进入游戏" : "开启悬浮助手 · 进入游戏", accentBg, accentStroke, accentText, 48, v -> startOverlay());
        // 本机免 Root 实时抓包开关（可选）
        vpnToggleBtn = actionButton(
            body,
            captureButtonLabel(isLite),
            0xff122052, 0xff00d9ff, 0xff7ceeff, 46, v -> toggleVpnCapture()
        );
        // 多服切换按钮（同时安装官服/B服/外服时显示）
        serverSwitchBtn = actionButton(
            body,
            "",
            secBtnBg, secBtnStroke, 0xffcbd5e1, 38, v -> showServerPickerDialog(false)
        );
        serverSwitchBtn.setTextSize(12.5f);
        serverSwitchBtn.setVisibility(View.GONE);

        // 次要 CTA：应用内查阅 + 无线副屏
        actionButton(body, getString(R.string.home_open_button) + " / 无线副屏", secBtnBg, secBtnStroke, 0xfff5f7ff, 44, v -> {
            OverlayService.stopActive();
            showGuide();
        });
        actionButton(body, "关闭" + overlayLabel() + "与抓包", cardBg, cardStroke, 0xffc7cef5, 40, v -> new AlertDialog.Builder(this)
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
                ? "• 悬浮手势：进游默认显示顶栏，点「收球」缩为迷你悬浮球；单击悬浮球展开顶栏，点顶栏展开战报抽屉，切回桌面自动收球。\n"
                    + "• 本机实时抓包：基于 Android VpnService 仅旁路解析明日方舟对局包（不改包、不经外服、不影响微信等其他 App）；与梯子/加速器互斥，建议在开局前开启（对局中途开关可能触发游戏短重连）。\n"
                    + "• 实时血量、漏怪协防、出怪预告与首领伤害均由本机实时解析完成，不保存截图、不上传云端；无需无障碍权限、无需 Root。"
                : "• 悬浮手势：进游默认显示顶栏与左侧 4 席伴生条，点「收球」缩为迷你悬浮球；单击悬浮球展开顶栏，点顶栏展开抽屉，切回桌面自动收球。\n"
                    + "• 本机实时抓包：基于 Android VpnService 仅旁路解析明日方舟对局包（不改包、不经外服、不影响微信等其他 App）；与梯子/加速器互斥，建议在开局前开启（对局中途开关可能触发游戏短重连）。\n"
                    + "• 禁选、回合、4 席态势与商店描框均由本机实时解析完成，不保存截图、不上传云端；无需无障碍权限、无需 Root。"),
            11.8f, 0xff94a3b8, false
        );
        tipsBody.setLineSpacing(dp(3), 1f);
        tipsBody.setPadding(0, dp(5), 0, 0);
        tipsCard.addView(tipsBody);

        updatePermission();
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
        TextView detail = label(desc, 11.2f, 0xffaeb8d8, false);
        detail.setPadding(0, dp(2), 0, 0);
        detail.setLineSpacing(dp(2), 1f);
        left.addView(heading);
        left.addView(detail);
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

    private String captureButtonLabel(boolean isLite) {
        return isLite ? "开启本机实时抓包（实时血量 / 4人漏兜 / Boss DPS）" : "开启本机实时抓包（禁选 / 出怪预告 / 漏怪兜底）";
    }

    private void updatePermission() {
        boolean canOverlay = Settings.canDrawOverlays(this);
        boolean vpnOn = BattleCaptureState.isRunning();
        boolean hasNotify = hasNotificationPermissionSafe();
        boolean ignoreBattery = isIgnoringBatteryOptimizationsSafe();
        boolean canInstall = canRequestInstallsSafe();
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        boolean extVpn = !vpnOn && StrongholdVpnService.hasExternalActiveVpn(this, cm);
        List<String> installedGames = findInstalledArknightsList();

        int missingOptional = (!hasNotify ? 1 : 0) + (!ignoreBattery ? 1 : 0) + (!canInstall ? 1 : 0) + (extVpn ? 1 : 0) + (installedGames.isEmpty() ? 1 : 0);

        if (permissionBadge != null) {
            if (!canOverlay) {
                permissionBadge.setText("▲ 有必需权限未开启（悬浮窗）· 请先点下方「去开启」");
                permissionBadge.setTextColor(0xfffb7185);
            } else if (extVpn) {
                permissionBadge.setText("▲ 悬浮窗已就绪 · 检测到外部梯子/加速器冲突");
                permissionBadge.setTextColor(0xfffbbf24);
            } else if (missingOptional > 0) {
                permissionBadge.setText("● 核心悬浮窗已就绪 · 另有 " + missingOptional + " 项权限/环境建议补齐");
                permissionBadge.setTextColor(0xfffbbf24);
            } else {
                permissionBadge.setText(vpnOn ? "✓ 运行权限全部就绪 · 本机实时抓包运行中" : "✓ 运行权限与环境全部就绪 · 建议开局前开启抓包");
                permissionBadge.setTextColor(vpnOn ? 0xff00e5ff : 0xff34d399);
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
                    "与本机抓包互斥；请先关梯子，或点下方抓包按钮确认强行接管（关抓包后需手动重开梯子）。",
                    "去抓包", true, v -> toggleVpnCapture());
            }
            if (installedGames.isEmpty()) {
                addChecklistRow(checklistBody, "!", 0xfffbbf24,
                    "未检测到《明日方舟》客户端",
                    "若已安装游戏，请在应用权限中允许「读取已安装应用列表」，否则抓包无法识别游戏。",
                    "应用权限", false, v -> openAppDetailsSettings("请允许「读取已安装应用列表」权限后返回"));
            }
            if (!extVpn && !installedGames.isEmpty() && !vpnOn) {
                addChecklistRow(checklistBody, "○", 0xff7ceeff,
                    "抓包时机提醒（建议进局前开启）",
                    "对局中途开关 VPN 可能触发游戏网络波动重连，建议开打前先点下方开启本机抓包。",
                    null, false, null);
            }
        }

        if (vpnToggleBtn != null) {
            if (vpnOn) {
                vpnToggleBtn.setText("● 本机实时抓包运行中 · 点击停止");
                vpnToggleBtn.setTextColor(0xff0b0d11);
                vpnToggleBtn.setBackground(box(0xff00e5ff, 4, 0xff00e5ff));
            } else if (extVpn) {
                vpnToggleBtn.setText("▲ 检测到梯子/加速器 · 点此查看处理或强行接管");
                vpnToggleBtn.setTextColor(0xfffef08a);
                vpnToggleBtn.setBackground(box(0xff3a2010, 4, 0xfff59e0b));
            } else {
                vpnToggleBtn.setText(captureButtonLabel(isLiteMode()));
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

    private static final String[] ARKNIGHTS_PACKAGES = {
        "com.hypergryph.arknights",
        "com.hypergryph.arknights.bilibili",
        "com.YoStarEN.Arknights",
        "com.YoStarJP.Arknights",
        "com.YoStarKR.Arknights",
        "tw.txwy.and.arknights"
    };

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
        for (String pkg : ARKNIGHTS_PACKAGES) {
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
        if (guide != null) { guide.destroy(); guide = null; }
        try {
            startForegroundService(new Intent(this, OverlayService.class));
            if (hadGuide) showHome();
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

    private void applySecondScreenMode(final boolean enabled) {
        secondScreenActive = enabled;
        try {
            setRequestedOrientation(enabled
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        } catch (RuntimeException ignored) {}
        try {
            if (getWindow() != null) {
                if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        } catch (RuntimeException ignored) {}
        if (guideControls != null) {
            guideControls.setVisibility(enabled ? View.GONE : View.VISIBLE);
        }
        View anchor = root != null ? root : (getWindow() != null ? getWindow().peekDecorView() : null);
        if (anchor != null) {
            anchor.post(() -> {
                if (!isFinishing() && !isDestroyed()) applySystemBars(enabled);
            });
        }
    }

    @SuppressWarnings("deprecation")
    private void applySystemBars(boolean immersive) {
        try {
            if (getWindow() == null) return;
            View decor = getWindow().peekDecorView();
            if (decor == null || !decor.isAttachedToWindow()) return;
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController controller = decor.getWindowInsetsController();
                if (controller != null) {
                    if (immersive) {
                        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                        controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    } else {
                        controller.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    }
                }
            } else {
                if (immersive) {
                    decor.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    );
                } else {
                    decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                }
            }
        } catch (Throwable ignored) {}
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && secondScreenActive) applySystemBars(true);
    }

    private void showGuide() {
        final boolean keepSecondScreen = secondScreenActive;
        boolean isLite = isLiteMode();
        if (guide != null) {
            try { guide.destroy(); } catch (Throwable ignored) {}
            guide = null;
        }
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

        guideControls = controls;
        root.addView(controls);
        guide = GuideWebView.create(this, false, () -> {
            if (isFinishing() || isDestroyed()) return;
            long now = System.currentTimeMillis();
            if (now - lastGuideCrashMs > 60_000L) guideCrashCount = 0;
            lastGuideCrashMs = now;
            if (guideCrashCount < 3) {
                guideCrashCount++;
                Toast.makeText(this, "系统内存回收了页面，正在自动重新加载…", Toast.LENGTH_SHORT).show();
                showGuide();
            } else {
                Toast.makeText(this, "系统可用内存不足，已返回主页；请清理后台后重试", Toast.LENGTH_LONG).show();
                showHome();
            }
        });
        root.addView(guide, new LinearLayout.LayoutParams(-1, 0, 1));
        if (keepSecondScreen) applySecondScreenMode(true);
    }

    @Override protected void onResume() {
        super.onResume();
        if (!CovenantScanService.isCovenantMode() && !CovenantScanService.isRoundMode()) {
            OverlayService.clearStaleCaptureHide();
        }
        currentInstance = this;
        visible = true;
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

    @Override protected void onPause() { visible = false; OverlayService.setHostAppForeground(false); super.onPause(); }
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
        if (secondScreenActive) {
            LanSyncBridge.disconnectStatic();
            applySecondScreenMode(false);
            return;
        }
        if (guide != null) showHome();
        else super.onBackPressed();
    }
    @Override protected void onDestroy() {
        if (pendingFileChooser != null) {
            pendingFileChooser.onReceiveValue(null);
            pendingFileChooser = null;
        }
        if (currentInstance == this) currentInstance = null;
        if (guide != null) guide.destroy();
        super.onDestroy();
    }
}
