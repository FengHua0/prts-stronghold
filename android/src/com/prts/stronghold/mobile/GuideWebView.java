package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.SparseArray;
import android.view.ActionMode;
import android.view.View;
import android.view.ViewStructure;
import android.view.autofill.AutofillValue;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONArray;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;

final class GuideWebView {
    private static final String HOST = "app.prts.local";
    private static final Set<String> ALLOWED_REMOTE_HOSTS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "api.prts325.top",
        "cdn.prts325.top",
        "api.arknightsprts.ggff.net",
        "cdn.arknightsprts.ggff.net"
    )));
    private static final String CONTENT_SECURITY_POLICY =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' data: blob: https://api.prts325.top https://cdn.prts325.top https://api.arknightsprts.ggff.net https://cdn.arknightsprts.ggff.net; "
        + "media-src 'self' blob: https://api.prts325.top https://cdn.prts325.top https://api.arknightsprts.ggff.net https://cdn.arknightsprts.ggff.net; "
        + "connect-src 'self' https://api.prts325.top https://cdn.prts325.top https://api.arknightsprts.ggff.net https://cdn.arknightsprts.ggff.net; "
        + "object-src 'none'; frame-src 'none'";
    private static final Set<WebView> activeViews =
        Collections.synchronizedSet(Collections.newSetFromMap(new WeakHashMap<WebView, Boolean>()));

    static boolean isAllowedRemoteUri(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())) return false;
        if (uri.getUserInfo() != null && !uri.getUserInfo().isEmpty()) return false;
        String host = uri.getHost();
        return host != null && ALLOWED_REMOTE_HOSTS.contains(host.toLowerCase(Locale.ROOT));
    }

    static void reloadActive() {
        new Handler(Looper.getMainLooper()).post(() -> {
            List<WebView> snapshot;
            synchronized (activeViews) { snapshot = new ArrayList<>(activeViews); }
            for (WebView view : snapshot) view.reload();
        });
    }
    private GuideWebView() {}

    static WebView create(Context context) {
        return create(context, false, null);
    }

    static WebView create(Context context, boolean overlay) {
        return create(context, overlay, null);
    }

    static int sanitizeOverlayInputType(int inputType) {
        int cls = inputType & InputType.TYPE_MASK_CLASS;
        int var = inputType & InputType.TYPE_MASK_VARIATION;
        if (cls == InputType.TYPE_CLASS_TEXT) {
            if (var == InputType.TYPE_TEXT_VARIATION_PASSWORD
                || var == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
                || var == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD) {
                return InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
            }
            return inputType | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        }
        return inputType;
    }

    static int sanitizeOverlayImeOptions(int imeOptions) {
        return imeOptions
            | EditorInfo.IME_FLAG_NO_EXTRACT_UI
            | EditorInfo.IME_FLAG_NO_FULLSCREEN
            | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    static WebView create(Context context, boolean overlay, final Runnable onRendererGone) {
        return create(context, overlay, onRendererGone, "", false);
    }

    static WebView create(Context context, boolean overlay, final Runnable onRendererGone, String initialAction, boolean skipSplash) {
        return create(context, overlay, onRendererGone, initialAction, skipSplash, null);
    }

    static WebView createHome(MainActivity home) {
        return create(home, false, null, "", true, home);
    }

    private static WebView create(Context context, boolean overlay, Runnable onRendererGone, String initialAction,
                                  boolean skipSplash, MainActivity home) {
        WebView view = new WebView(context) {
            @Override public void destroy() { activeViews.remove(this); super.destroy(); }
            @Override public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
                try {
                    InputConnection ic = super.onCreateInputConnection(outAttrs);
                    if (overlay && outAttrs != null) {
                        outAttrs.inputType = sanitizeOverlayInputType(outAttrs.inputType);
                        outAttrs.imeOptions = sanitizeOverlayImeOptions(outAttrs.imeOptions);
                    }
                    return ic;
                } catch (Throwable ignored) {
                    return null;
                }
            }
            @Override public ActionMode startActionMode(ActionMode.Callback callback) {
                try {
                    return super.startActionMode(callback);
                } catch (Throwable ignored) {
                    return null;
                }
            }
            @Override public ActionMode startActionMode(ActionMode.Callback callback, int type) {
                try {
                    return super.startActionMode(callback, type);
                } catch (Throwable ignored) {
                    return null;
                }
            }
            @Override public boolean showContextMenu() {
                try {
                    return super.showContextMenu();
                } catch (Throwable ignored) {
                    return false;
                }
            }
            @Override public boolean showContextMenu(float x, float y) {
                try {
                    return super.showContextMenu(x, y);
                } catch (Throwable ignored) {
                    return false;
                }
            }
            @Override public void autofill(SparseArray<AutofillValue> values) {
                if (overlay) return;
                try { super.autofill(values); } catch (Throwable ignored) {}
            }
            @Override public void onProvideAutofillVirtualStructure(ViewStructure structure, int flags) {
                if (overlay) return;
                try { super.onProvideAutofillVirtualStructure(structure, flags); } catch (Throwable ignored) {}
            }
        };
        if (overlay) {
            if (Build.VERSION.SDK_INT >= 26) {
                try { view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS); } catch (Throwable ignored) {}
            }
            if (Build.VERSION.SDK_INT >= 30) {
                try { view.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS); } catch (Throwable ignored) {}
            }
            view.setFocusable(true);
            view.setFocusableInTouchMode(true);
        }
        activeViews.add(view);
        HotUpdateManager updates = HotUpdateManager.getInstance(context);
        UpdateBridge updateBridge = new UpdateBridge(updates, context.getApplicationContext(), home);
        view.setBackgroundColor(0xff0d1217);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setSaveFormData(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        if (home != null) {
            view.addJavascriptInterface(home.new HomeBridge(view), "PRTSHome");
        } else {
            view.addJavascriptInterface(new SessionBridge(context), "PRTSJournal");
            view.addJavascriptInterface(new ReportFiles.Bridge(context), "PRTSFiles");
            if (context.getResources().getBoolean(R.bool.covenant_scan_enabled)) {
                view.addJavascriptInterface(new ScanBridge(context.getApplicationContext()), "PRTSScan");
            }
            view.addJavascriptInterface(new CaptureBridge(context.getApplicationContext()), "PRTSCapture");
            view.addJavascriptInterface(new RoundBridge(context.getApplicationContext()), "PRTSRound");
            view.addJavascriptInterface(new LanHostBridge(context.getApplicationContext()), "PRTSLanHost");
            view.addJavascriptInterface(new OverlayBridge(context.getApplicationContext(), overlay, view), "PRTSOverlay");
        }
        view.addJavascriptInterface(updateBridge, "PRTSUpdate");
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (overlay) {
                    new Handler(Looper.getMainLooper()).post(() ->
                        android.widget.Toast.makeText(context.getApplicationContext(),
                            "悬浮窗内无法直接选择截图/视频，请切回主应用打开工单上传附件",
                            android.widget.Toast.LENGTH_LONG).show());
                    return false;
                }
                boolean opened = MainActivity.openFileChooserFromWebView(context, filePathCallback, fileChooserParams);
                if (!opened) {
                    new Handler(Looper.getMainLooper()).post(() ->
                        android.widget.Toast.makeText(context.getApplicationContext(),
                            "无法打开系统文件选择器，请在主应用内重新打开工单上传",
                            android.widget.Toast.LENGTH_LONG).show());
                }
                return opened;
            }
        });
        view.setWebViewClient(new WebViewClient() {
            private boolean local(Uri uri) { return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost()); }
            @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) { return !local(request.getUrl()); }
            @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isAllowedRemoteUri(uri)) return null;
                String path = uri.getPath();
                if (!local(uri) || !"GET".equals(request.getMethod()) || path == null || path.contains("..") || path.contains("\\")) return empty(403, "Forbidden");
                if (path.equals("/")) path = "/index.html";
                try {
                    String mime = path.endsWith(".woff2") ? "font/woff2" : path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css" : path.endsWith(".html") ? "text/html" : path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".png") ? "image/png" : path.endsWith(".webp") ? "image/webp" : path.endsWith(".jpg") || path.endsWith(".jpeg") ? "image/jpeg" : "application/octet-stream";
                    Map<String, String> headers = new HashMap<>();
                    if (path.endsWith(".json")) mime = "application/json";
                    headers.put("Cache-Control", "no-store");
                    headers.put("Content-Security-Policy", CONTENT_SECURITY_POLICY);
                    java.io.InputStream asset;
                    synchronized (updates) {
                        // 首页角标仅读当前槽，不提前激活待更新文档、累计启动失败或开启 watchdog。
                        asset = home == null ? updates.openUiAsset(context, path.substring(1))
                            : LanHostServer.openWebAsset(updates.currentSlot(), context.getAssets()::open, path.substring(1));
                        if (request.isForMainFrame() && "/index.html".equals(path)) {
                            java.io.File slot = updates.currentSlot();
                            updateBridge.documentSlot = home == null || (slot != null && slot.equals(home.appliedHomeSlot)) ? slot : null;
                        }
                    }
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, asset);
                } catch (IOException ignored) { return empty(404, "Not Found"); }
            }
            @Override public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
                activeViews.remove(web);
                // 仅在渲染进程真正崩溃时才触发待确认热更回滚；首页被动预加载不误伤当前槽，但首页主动应用的新槽崩溃须立即回滚。
                if (detail == null || detail.didCrash()) {
                    synchronized (updates) {
                        boolean homeApplied = home != null && home.appliedHomeSlot != null
                            && home.appliedHomeSlot.equals(updates.currentSlot());
                        if (homeApplied) home.appliedHomeSlot = null;
                        if (home == null || homeApplied) updates.handleRendererCrash();
                    }
                }
                // 返回 true 拦截系统默认崩溃，防止《明日方舟》高内存压力回收 WebView 渲染进程时连带杀掉悬浮球与抓包服务
                if (home != null) {
                    home.onHomeRendererGone(web);
                } else if (onRendererGone != null) {
                    new Handler(Looper.getMainLooper()).post(onRendererGone);
                }
                return true;
            }
            private WebResourceResponse empty(int status, String reason) { return new WebResourceResponse("text/plain", "UTF-8", status, reason, null, new ByteArrayInputStream(new byte[0])); }
        });
        view.loadUrl(home != null ? homeUrl() : entryUrl(overlay, context instanceof MainActivity, initialAction, skipSplash));
        return view;
    }

    static String homeUrl() {
        return entryUrl(false, true, "", true) + "&homePanel=1";
    }

    static String entryUrl(boolean overlay, boolean embedded, String initialAction, boolean skipSplash) {
        return "https://" + HOST + "/index.html?mobile=1&nativeUpdates=1" + (overlay ? "&overlay=1" : "")
            + (embedded && !overlay ? "&embedded=1" : "")
            + (skipSplash ? "&no-splash=1" : "")
            + (initialAction.isEmpty() ? "" : "&open=" + Uri.encode(initialAction));
    }

    static final class UpdateBridge {
        private final HotUpdateManager manager;
        private final Context context;
        private final MainActivity home;
        private volatile java.io.File documentSlot;
        UpdateBridge(HotUpdateManager manager, Context context) { this(manager, context, null); }
        UpdateBridge(HotUpdateManager manager, Context context, MainActivity home) {
            this.manager = manager;
            this.context = context;
            this.home = home;
        }
        @JavascriptInterface public String getState() { return manager.getStateJson(); }
        @JavascriptInterface public void check() { checkWithMode(true); }
        @JavascriptInterface public void checkWithMode(boolean manual) { manager.checkForUpdates(manual); }
        @JavascriptInterface public void downloadUi() { manager.downloadAndStageUi(); }
        @JavascriptInterface public void applyRestart() {
            if (home == null) {
                manager.applyPendingAndReload();
                return;
            }
            // 仅本首页主动切换的新槽可由其重载文档确认。预加载不能替攻略或浮窗报健康。
            synchronized (manager) {
                java.io.File before = manager.currentSlot();
                manager.applyPendingAndReload();
                if (before != manager.currentSlot()) home.appliedHomeSlot = manager.currentSlot();
            }
        }
        @JavascriptInterface public void confirmHealthy() { manager.confirmHealthy(documentSlot); }
        @JavascriptInterface public void rollback() { manager.rollbackToPrevious(); }
        @JavascriptInterface public void openNativeUpdate() { manager.openNativeUpdate(context); }
        @JavascriptInterface public boolean copyOfficialGroup() {
            try {
                ClipboardManager clipboard = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                clipboard.setPrimaryClip(ClipData.newPlainText("QQ 群号", "1042680905"));
                return true;
            } catch (SecurityException denied) {
                return false;
            }
        }
        @JavascriptInterface public boolean openOfficialDownload(String channel) {
            String url;
            if ("quark".equals(channel)) url = "https://pan.quark.cn/s/1a3556488849";
            else if ("github".equals(channel)) url = manager.githubReleases();
            else return false;
            return openDownload(url);
        }
        @JavascriptInterface public boolean openGithubRelease(String version) {
            return version != null && version.matches("[0-9]+\\.[0-9]+\\.[0-9]+")
                && openDownload("https://github.com/Tenkinoko-Hen/prts-stronghold/releases/tag/v" + version);
        }
        private boolean openDownload(String url) {
            try {
                context.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return true;
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                return false;
            }
        }
        @JavascriptInterface public void setMirrorChyanCdk(String cdk) { manager.setMirrorChyanCdk(cdk); }
        @JavascriptInterface public void downloadNativeMirrorChyan() { manager.downloadNative(false); }
        @JavascriptInterface public void downloadNativeGithub() { manager.downloadNative(true); }
        @JavascriptInterface public void cancelNativeDownload() { manager.cancelNativeDownload(); }
        @JavascriptInterface public void installNativeMirrorChyan() { manager.installNativeMirrorChyan(context); }
        @JavascriptInterface public void openMirrorChyanWebsite() { manager.openMirrorChyanWebsite(context); }
        @JavascriptInterface public String readClipboardText() {
            final String[] result = new String[] { "" };
            final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
            Runnable readTask = () -> {
                try {
                    ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null && cm.hasPrimaryClip()) {
                        ClipData clip = cm.getPrimaryClip();
                        if (clip != null && clip.getItemCount() > 0 && clip.getItemAt(0) != null) {
                            CharSequence text = clip.getItemAt(0).coerceToText(context);
                            if (text != null) {
                                String cleaned = text.toString().replaceAll("[\\r\\n\\s]+", "").trim();
                                result[0] = cleaned.length() > 160 ? cleaned.substring(0, 160) : cleaned;
                            }
                        }
                    }
                } catch (Throwable ignored) {
                    result[0] = "";
                } finally {
                    latch.countDown();
                }
            };
            try {
                if (Looper.myLooper() == Looper.getMainLooper()) {
                    readTask.run();
                } else {
                    new Handler(Looper.getMainLooper()).post(readTask);
                    latch.await(350, java.util.concurrent.TimeUnit.MILLISECONDS);
                }
            } catch (Throwable ignored) {}
            return result[0];
        }
        @JavascriptInterface public boolean supportsHost(String host) {
            return host != null && ALLOWED_REMOTE_HOSTS.contains(host.toLowerCase(Locale.ROOT));
        }
    }

    private static final class ScanBridge {
        private final Context context;
        private final Handler main = new Handler(Looper.getMainLooper());
        ScanBridge(Context context) { this.context = context; }
        @JavascriptInterface public String getState() { return CovenantScanState.json(); }
        @JavascriptInterface public boolean isProjectionReady() { return CovenantScanService.hasActiveProjection(); }
        @JavascriptInterface public void start() {
            main.post(() -> {
                if (CovenantScanState.permissionPending() || CovenantScanState.scanning()) return;
                RoundScanState.stop("已切换到盟约识别");
                if (!CovenantScanState.begin()) return;
                String id = CovenantScanState.currentId();
                // 只有另一个 OCR 任务仍在执行时才可能直接切换。
                if (CovenantScanService.switchToCovenant(id)) return;
                OverlayService.hideForScan();
                try {
                    context.startActivity(new Intent(context, CapturePermissionActivity.class)
                        .putExtra("scanId", id)
                        .putExtra("mode", "covenant")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
                    // 国产 ROM（小米/OPPO/vivo/华为）静默拦截后台弹出界面时 5s 自动恢复悬浮窗并提示引导
                    main.postDelayed(() -> {
                        if (CovenantScanState.matches(id) && CovenantScanState.permissionPending() && !CapturePermissionActivity.isActive()) {
                            CovenantScanState.set("error", "系统拦截了后台截屏弹窗，请在系统权限中开启「后台弹出界面」或切回主应用授权");
                            OverlayService.showAfterScan();
                            try {
                                android.widget.Toast.makeText(context,
                                    "系统拦截了后台弹窗，请到应用权限中开启「后台弹出界面」后重试",
                                    android.widget.Toast.LENGTH_LONG).show();
                            } catch (RuntimeException ignored) {}
                        }
                    }, 5000L);
                } catch (RuntimeException error) {
                    CovenantScanState.set("error", "无法打开截屏授权，请从应用内重新启动识别");
                    OverlayService.showAfterScan();
                }
            });
        }
        @JavascriptInterface public void stop() {
            main.post(() -> {
                if (CovenantScanState.permissionPending()) {
                    CovenantScanState.set("cancelled", "已取消本次识别");
                    OverlayService.clearStaleCaptureHide();
                } else if (CovenantScanService.isCovenantMode()) CovenantScanService.stopActive();
            });
        }
        @JavascriptInterface public void reset() {
            CovenantScanState.reset();
            RoundScanState.reset();
            BattleCaptureState.resetMatch();
            main.post(() -> {
                context.stopService(new Intent(context, CovenantScanService.class));
                OverlayService.clearStaleCaptureHide();
            });
        }
    }

    private static final class RoundBridge {
        private final Context context;
        private final Handler main = new Handler(Looper.getMainLooper());
        RoundBridge(Context context) { this.context = context; }
        @JavascriptInterface public String getState() { return RoundScanState.json(); }
        @JavascriptInterface public String getPreview() { return RoundScanState.preview(); }
        @JavascriptInterface public void start() { requestCapture(false); }
        @JavascriptInterface public void resume() { requestCapture(true); }
        private void requestCapture(boolean resume) {
            main.post(() -> {
                if (RoundScanState.is("permission") || RoundScanState.is("capturing") || RoundScanState.is("calibrating") || RoundScanState.is("scanning")) return;
                String id = resume ? RoundScanState.requestResume() : RoundScanState.begin();
                if (id == null) return;
                if (CovenantScanState.permissionPending()) CovenantScanState.set("cancelled", "已切换到回合同步");
                if (CovenantScanState.scanning()) CovenantScanState.finish("已切换到回合同步");
                if (CovenantScanService.switchToRound(id)) return;
                OverlayService.hideForRound();
                try {
                    context.startActivity(new Intent(context, CapturePermissionActivity.class)
                        .putExtra("scanId", id)
                        .putExtra("mode", "round")
                        .putExtra("roundMode", true)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
                    main.postDelayed(() -> {
                        if (RoundScanState.matches(id) && RoundScanState.is("permission") && !CapturePermissionActivity.isActive()) {
                            RoundScanState.permissionFailed("系统拦截了后台截屏弹窗，请开启「后台弹出界面」权限或从主应用授权");
                            OverlayService.showAfterScan();
                            try {
                                android.widget.Toast.makeText(context,
                                    "系统拦截了后台弹窗，请到应用权限中开启「后台弹出界面」后重试",
                                    android.widget.Toast.LENGTH_LONG).show();
                            } catch (RuntimeException ignored) {}
                        }
                    }, 5000L);
                } catch (RuntimeException error) {
                    RoundScanState.permissionFailed("无法打开截屏授权，请重试");
                    OverlayService.showAfterScan();
                }
            });
        }
        @JavascriptInterface public void setRegion(double left, double top, double right, double bottom) {
            main.post(() -> {
                if (RoundScanState.select(left, top, right, bottom)) {
                    // 若面板不遮挡框选区则不必收起面板，保留用户顺畅查阅体验
                    if (OverlayService.overlapsNormalizedRect(RoundScanState.region())) {
                        OverlayService.collapseDrawerFromBridge();
                    }
                }
            });
        }
        @JavascriptInterface public void pause() {
            CovenantScanService.pauseRound();
            OverlayService.setManualRoundFromBridge(true);
        }
        @JavascriptInterface public void stop() {
            main.post(CovenantScanService::stopRound);
        }
    }

    private static final class CaptureBridge {
        private final Context context;
        private final Handler main = new Handler(Looper.getMainLooper());
        CaptureBridge(Context context) { this.context = context; }
        @JavascriptInterface public String getState() { return BattleCaptureState.jsonForLivePoll(); }
        @JavascriptInterface public String getPrepTrace(int matchSerial) { return BattleCaptureState.prepTraceJson(matchSerial); }
        @JavascriptInterface public boolean isRunning() { return BattleCaptureState.isRunning(); }
        @JavascriptInterface public void start() { requestCapture(false); }
        @JavascriptInterface public boolean startForce() { return requestCapture(true); }

        private boolean requestCapture(boolean force) {
            return main.post(() -> {
                if (BattleCaptureState.isRunning()) return;
                try {
                    if (!force && StrongholdVpnService.blockExternalVpn(context)) return;
                    if (android.net.VpnService.prepare(context) == null) {
                        Intent svc = new Intent(context, StrongholdVpnService.class)
                            .setAction(StrongholdVpnService.ACTION_START)
                            .putExtra(StrongholdVpnService.EXTRA_FORCE_TAKEOVER, force);
                        context.startForegroundService(svc);
                    } else {
                        context.startActivity(new Intent(context, VpnPermissionActivity.class)
                            .putExtra(StrongholdVpnService.EXTRA_FORCE_TAKEOVER, force)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
                    }
                } catch (RuntimeException error) {
                    BattleCaptureState.setStatus(false, "error", "无法打开系统 VPN 授权，请从主页启动抓包");
                }
            });
        }
        @JavascriptInterface public void stop() {
            main.post(() -> StrongholdVpnService.stopActive(context));
        }
        @JavascriptInterface public void restart() {
            main.post(() -> StrongholdVpnService.restartActive(context));
        }
        @JavascriptInterface public void reset() {
            BattleCaptureState.resetMatch();
        }
    }

    private static final class OverlayBridge {
        private final Context appContext;
        private final boolean overlay;
        private final WebView view;
        OverlayBridge(Context appContext, boolean overlay, WebView view) {
            this.appContext = appContext; this.overlay = overlay; this.view = view;
        }
        private void refreshMainPrefs() {
            // The service notifies its own drawer. The main app may be editing
            // the previous landscape screen with no running overlay service.
            if (!overlay) view.post(() -> {
                if (!activeViews.contains(view)) return;
                String prefs = OverlayService.getHudPrefsJson(appContext);
                view.evaluateJavascript("window.dispatchEvent(new CustomEvent('prts-hud-prefs-changed',{detail:" + prefs + "}));", null);
            });
        }
        @JavascriptInterface public void setShopTargets(String json) { OverlayService.setShopTargetsFromBridge(appContext, json); }
        @JavascriptInterface public void setShopHighlightEnabled(boolean enabled) { OverlayService.setShopHighlightEnabled(appContext, enabled); }
        @JavascriptInterface public void setShowLeftWhenCollapsed(boolean enabled) { OverlayService.setShowLeftWhenCollapsed(appContext, enabled); refreshMainPrefs(); }
        @JavascriptInterface public void setShowShopWhenCollapsed(boolean enabled) { OverlayService.setShowShopWhenCollapsed(appContext, enabled); refreshMainPrefs(); }
        @JavascriptInterface public void setCutoutMarginPct(int pct) { OverlayService.setCutoutMarginPct(appContext, pct); refreshMainPrefs(); }
        @JavascriptInterface public void setOverlayCalibration(String json) { OverlayService.setOverlayCalibrationFromBridge(appContext, json, overlay); refreshMainPrefs(); }
        @JavascriptInterface public String diagnostic() { return OverlayService.diagnostic(appContext); }
        @JavascriptInterface public int getCurrentRound() { return OverlayService.getCurrentRound(); }
        @JavascriptInterface public void setRibbonSummary(String json) {
            OverlayService.setRibbonSummary(RibbonSummary.parse(json));
        }
        @JavascriptInterface public void updateStrip(int round, String headline, String detail) {
            OverlayService.updateStripFromBridge(round, 0, headline, "", detail);
        }
        @JavascriptInterface public void updateStripFull(int round, int tier, String headline, String grabHint, String detail) {
            OverlayService.updateStripFromBridge(round, tier, headline, grabHint, detail);
        }
        @JavascriptInterface public void updateStripV2(
            int round, int tier, int prevTier, String headline, String grabHint,
            String progressText, String banWarning, String reserved, String fallbackAdvice, String detail
        ) {
            OverlayService.updateStripV2(round, tier, prevTier, headline, grabHint, progressText, banWarning, detail);
        }
        @JavascriptInterface public void enterStrip(boolean locked) {
            OverlayService.enterStripFromBridge(locked);
        }
        @JavascriptInterface public void setFocusable(boolean focusable) {
            if (overlay) view.post(() -> OverlayService.setPanelFocusableFromBridge(view, focusable));
        }
        @JavascriptInterface public int occlusionStatus() {
            return PrtsOcclusionAccessibilityService.status(appContext);
        }
        @JavascriptInterface public String occlusionAppName() { return appContext.getString(R.string.app_name); }
        @JavascriptInterface public void openAccessibilitySettings() {
            view.post(() -> MainActivity.openOcclusionSettings(appContext, false));
        }
        @JavascriptInterface public void openAppInfo() {
            view.post(() -> MainActivity.openOcclusionSettings(appContext, true));
        }
        @JavascriptInterface public void stopScreenShare() {
            CovenantScanService.stopActive();
        }
        @JavascriptInterface public String getHudPrefsJson() {
            return OverlayService.getHudPrefsJson(appContext);
        }
        @JavascriptInterface public void setRibbonDock(String dock) {
            OverlayService.setRibbonDockFromBridge(appContext, dock);
        }
        @JavascriptInterface public void setLeftCompanionMode(String mode) {
            OverlayService.setLeftCompanionModeFromBridge(appContext, mode);
        }
        @JavascriptInterface public void setLeftCompanionStyle(String style) {
            OverlayService.setLeftCompanionStyleFromBridge(appContext, style);
        }
        @JavascriptInterface public void setHudTheme(String theme) {
            OverlayService.setHudThemeFromBridge(appContext, theme);
        }
        @JavascriptInterface public void setHudFontScale(String scale) {
            OverlayService.setHudFontScaleFromBridge(scale);
        }
        @JavascriptInterface public boolean toggleWidePanel() {
            return OverlayService.toggleWidePanelFromBridge(appContext);
        }
        @JavascriptInterface public int cyclePanelAlpha() {
            return OverlayService.cyclePanelAlphaFromBridge(appContext);
        }
        @JavascriptInterface public boolean toggleLegacyBall() {
            return OverlayService.toggleLegacyBallFromBridge(appContext);
        }
        @JavascriptInterface public void collapseDrawer() {
            OverlayService.collapseDrawerFromBridge();
        }
        @JavascriptInterface public void stopOverlay() {
            OverlayService.stopActive();
        }
    }

    static String[] networkSettingsActions(boolean hotspot) {
        return hotspot
                ? new String[]{"android.settings.TETHER_SETTINGS", "com.android.settings.TetherSettings",
                        Settings.ACTION_WIRELESS_SETTINGS, Settings.ACTION_SETTINGS}
                : new String[]{Settings.ACTION_WIFI_SETTINGS, Settings.ACTION_WIRELESS_SETTINGS, Settings.ACTION_SETTINGS};
    }

    private static final class LanHostBridge {
        private final Context context;
        LanHostBridge(Context context) { this.context = context; }
        @JavascriptInterface public boolean openNetworkSettings() { return openSettings(false); }
        @JavascriptInterface public boolean openHotspotSettings() { return openSettings(true); }
        private boolean openSettings(boolean hotspot) {
            for (String action : networkSettingsActions(hotspot)) {
                try {
                    Intent intent = "com.android.settings.TetherSettings".equals(action)
                            ? new Intent().setClassName("com.android.settings", action) : new Intent(action);
                    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    return true;
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    // 部分 ROM 未提供独立设置页。
                }
            }
            return false;
        }
        @JavascriptInterface public String getState() { return LanHostServer.getState().toString(); }
        @JavascriptInterface public String setEnabled(boolean enabled) { return LanHostServer.setEnabled(context, enabled); }
        @JavascriptInterface public String refreshPin() { return LanHostServer.refreshPin(); }
        @JavascriptInterface public void syncGuide(String guideJson) { LanHostServer.syncGuide(guideJson); }
    }

}
