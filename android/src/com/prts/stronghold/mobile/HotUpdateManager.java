package com.prts.stronghold.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.*;
import java.math.BigInteger;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;

final class HotUpdateManager {
    static final String KEY_ID = "prts-hot-2026-v2";
    static final String PUBLIC_KEY_PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAitlQijKZkVH6SkXF7dcoIluxBMcbRNVvsr+9bnH5px0=\n-----END PUBLIC KEY-----";
    private static final String MANIFEST = "https://api.prts325.top/v1/manifest.json";
    private static final long PATCH_SOURCE_NS = TimeUnit.SECONDS.toNanos(60);
    private static final long PATCH_TOTAL_NS = TimeUnit.SECONDS.toNanos(150);
    static final int PENDING_STARTUP_FAILURE_LIMIT = 2;
    static final int ACTIVE_STARTUP_FAILURE_LIMIT = 3;
    private static final Pattern VERSION = Pattern.compile("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-p(0|[1-9][0-9]*))?");
    private static HotUpdateManager instance;
    interface Fetch { byte[] get(String url, int limit, HotUpdateFiles.Progress progress, long deadline) throws IOException; }
    interface ManifestFetch { byte[] get(String url, int limit) throws IOException; }
    interface Assets { InputStream open(String name) throws IOException; }
    private final File slots, dataDir, stateFile;
    private final String product, nativeVersion, manifest;
    private final byte[] publicKey;
    private final Fetch fetch;
    private final ManifestFetch manifestFetch;
    private final Assets builtin;
    private final String ossManifestBase, builtinBuildId, builtinFloor;
    private final boolean updatesDisabled;
    private final Runnable reload;
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "ui-health"); t.setDaemon(true); return t;
    });
    private ScheduledFuture<?> watchdog;
    private boolean pendingOnFirstDocument;
    private JSONObject saved, data, availableUi, nativeUpdate;
    private String kind = "builtin", status = "idle", error, lastChecked;
    private volatile File uiRoot;
    private Runnable onSlotChanged;
    private int progress;
    private Thread worker;
    private boolean stableConfirmed;
    private boolean stableBootAttempted;
    private int generation;
    private MirrorChyanClient mirror;
    private NativeApk relay;
    private JSONObject official;
    private final java.util.Set<Runnable> listeners = new java.util.concurrent.CopyOnWriteArraySet<>();
    private android.os.Handler main;
    private final Runnable notifyState = () -> {
        for (Runnable listener : listeners) listener.run();
    };

    void listen(Runnable listener) { listeners.add(listener); }
    void unlisten(Runnable listener) { listeners.remove(listener); }

    private void changed() {
        if (main == null || listeners.isEmpty()) return;
        main.removeCallbacks(notifyState);
        main.post(notifyState);
    }

    synchronized boolean hasUpdate() {
        if (updatesDisabled) return false;
        return availableUi != null || nativeUpdate != null || (saved.has("pendingUi") && !"pending".equals(kind))
            || (mirror != null && mirror.snapshot().optBoolean("hasUpdate"));
    }

    private void configureMirror(Context app) {
        main = new android.os.Handler(android.os.Looper.getMainLooper());
        File cache;
        try { cache = app.getCacheDir().getCanonicalFile(); }
        catch (IOException unavailable) { cache = app.getCacheDir(); }
        android.content.SharedPreferences prefs = app.getSharedPreferences("prts_mirrorchyan_prefs", Context.MODE_PRIVATE);
        bindMirror(new MirrorChyanClient(() -> {
            try (InputStream in = openUiAsset(app, "product.json")) {
                return json(readLimited(in, 1048576)).optJSONObject("mirrorchyan");
            }
        }, new MirrorChyanClient.Secret() {
            public String get() { return prefs.getString("cdk", ""); }
            public void set(String value) { prefs.edit().putString("cdk", value).apply(); }
        }, url -> (java.net.HttpURLConnection) url.openConnection(), new File(cache, "mirrorchyan-updates"),
            product, nativeVersion, "https://mirrorchyan.com", false, (file, version) -> NativeApk.verify(app, file, version)));
    }
    void bindMirror(MirrorChyanClient client) {
        mirror = client;
        mirror.onStateChanged = this::changed;
    }
    private synchronized void mergeMirrorNative(JSONObject apk) throws org.json.JSONException {
        if (mirror == null) return;
        JSONObject ms = mirror.snapshot();
        if (!ms.optBoolean("hasUpdate")) return;
        if (matchesNative(apk) && HotUpdateFiles.allowed(optStr(apk, "downloadUrl", ""))) {
            try {
                if (MirrorChyanClient.compareSemver(optStr(apk, "version", ""), ms.optString("latestVersion")) >= 0) nativeUpdate = apk;
            } catch (IllegalArgumentException ignored) {}
        }
        if (nativeUpdate == null ||
                MirrorChyanClient.compareSemver(nativeUpdate.optString("version"), ms.optString("latestVersion")) < 0) {
            nativeUpdate = new JSONObject().put("version", ms.getString("latestVersion"))
                .put("downloadUrl", "https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest");
            if (!ms.isNull("filesize")) nativeUpdate.put("size", ms.getLong("filesize"));
            if (!ms.isNull("releaseNote")) nativeUpdate.put("notes", ms.getString("releaseNote"));
        }
        if ("idle".equals(status) || "up-to-date".equals(status)) status = "available";
    }
    synchronized void setMirrorChyanCdk(String cdk) {
        if (updatesDisabled || mirror == null || worker != null || mirror.active()) return;
        mirror.setCdk(cdk);
        if (mirror.snapshot().optBoolean("configured")) {
            mirror.markPending();
            new Thread(() -> {
                mirror.check();
                try { mergeMirrorNative(null); } catch (org.json.JSONException ignored) {}
                changed();
            }, "mirror-check").start();
        }
    }
    private JSONObject transferTarget() {
        return mirror.usingRelay() ? official : nativeUpdate;
    }
    private boolean matchesNative(JSONObject apk) {
        return apk != null && (!apk.has("product") || product.equals(apk.opt("product")))
            && (!apk.has("platform") || "android".equals(apk.opt("platform")))
            && (!apk.has("channel") || "stable".equals(apk.opt("channel")));
    }
    synchronized void downloadNative(boolean github) {
        if (worker != null || mirror == null || (github && relay == null)) return;
        mirror.startDownload(github ? relay : null, github ? official : nativeUpdate);
    }
    void cancelNativeDownload() { mirror.cancel(); }
    synchronized void installNativeMirrorChyan(Context ctx) {
        if (mirror == null || worker != null) return;
        mirror.install(transferTarget(), apk -> {
            boolean needsPermission = android.os.Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls();
            // 发起系统安装页前将悬浮窗收起为边角迷你悬浮球，避免遮挡系统安装确认钮且取消/授权返回后仍可单击展开
            if (OverlayService.isServiceRunning()) {
                OverlayService.minimizeToBallFromBridge();
            }
            Intent intent = needsPermission
                ? new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()))
                : new Intent(Intent.ACTION_VIEW).setDataAndType(new Uri.Builder().scheme("content").authority(ctx.getPackageName()+".apkprovider")
                    .appendPath(apk.getName()).build(), ApkUpdateProvider.MIME).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return needsPermission;
        });
    }
    synchronized String githubReleases() {
        String version = optStr(official != null ? official : nativeUpdate, "version", "");
        return "https://github.com/Tenkinoko-Hen/prts-stronghold/releases/"
            + (VERSION.matcher(version).matches() ? "tag/v" + version : "latest");
    }
    void openMirrorChyanWebsite(Context ctx) {
        if (mirror == null) return;
        JSONObject s=mirror.snapshot();
        if (!s.optBoolean("configured")) return;
        String url=s.optString("purchaseUrl");
        if (url.isEmpty()) return;
        try { ctx.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch(RuntimeException ignored) {}
    }

    static synchronized HotUpdateManager getInstance(Context ctx) {
        if (instance == null) {
            Context app = ctx.getApplicationContext();
            try {
                String version = app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionName;
                instance = new HotUpdateManager(app.getFilesDir(), app.getString(R.string.product_id), version,
                    MANIFEST, PUBLIC_KEY_PEM, HotUpdateFiles::download, GuideWebView::reloadActive,
                    app.getAssets()::open, HotUpdateFiles::downloadManifest, null);
                instance.bindCatalogReload(Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "catalog-reload"); t.setDaemon(true); return t;
                }));
                if (!instance.updatesDisabled) instance.configureMirror(app);
            } catch (PackageManager.NameNotFoundException impossible) { throw new IllegalStateException(impossible); }
        }
        return instance;
    }

    HotUpdateManager(File files, String product, String nativeVersion, String manifest, String pem, Fetch fetch, Runnable reload) {
        this(files, product, nativeVersion, manifest, pem, fetch, reload, null,
            (url, limit) -> fetch.get(url, limit, null, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(3500)), null);
    }

    HotUpdateManager(File files, String product, String nativeVersion, String manifest, String pem, Fetch fetch, Runnable reload,
                     Assets builtin, ManifestFetch manifestFetch, String ossManifestBase) {
        this.product = product; this.nativeVersion = nativeVersion; this.manifest = manifest;
        this.builtin = builtin; this.manifestFetch = manifestFetch; this.ossManifestBase = ossManifestBase;
        JSONObject meta = null;
        if (builtin != null) {
            try (InputStream in = builtin.open("product.json")) { meta = json(readLimited(in, 1024 * 1024)); }
            catch (Exception ignored) {}
        }
        String buildId = null, floor = null;
        boolean disabledUpdates = false;
        if (meta != null) for (JSONObject part : Arrays.asList(meta, meta.optJSONObject("android"))) {
            if (part == null) continue;
            JSONObject policy = part.optJSONObject("updates");
            if (policy != null && policy.has("enabled") && !policy.optBoolean("enabled", true)) disabledUpdates = true;
            if (buildId == null && !optStr(part, "builtinBuildId", "").trim().isEmpty()) buildId = part.optString("builtinBuildId").trim();
            String candidate = optStr(part.optJSONObject("builtinMinUiByNative"), nativeVersion, "");
            if (floor == null && VERSION.matcher(candidate).matches() && compareVersions(candidate, nativeVersion) >= 0) floor = candidate;
        }
        builtinBuildId = buildId; builtinFloor = floor;
        updatesDisabled = disabledUpdates;
        this.publicKey = Ed25519Verify.parseSpkiPublicKeyPem(pem); this.fetch = fetch; this.reload = reload;
        File root = new File(files, "hot-update");
        slots = new File(root, "slots"); dataDir = new File(root, "data"); stateFile = new File(root, "state.json");
        saved = read(stateFile);
        if (saved == null) saved = new JSONObject();
        if (updatesDisabled) {
            // 关闭更新的 fork 构建忽略旧官方热更槽位，始终使用 APK 内置资源且不初始化 Mirror酱。
            uiRoot = null;
            kind = "builtin";
            status = "idle";
            pendingOnFirstDocument = false;
            return;
        }
        try {
            JSONObject next = copySaved();
            // 原生首页先用稳定槽；待更新槽到首份文档、上一槽到实际回退时才验整树。
            for (String name : Arrays.asList("pendingUi", "previousUi")) {
                if (next.has(name) && slot(next.optJSONObject(name)) == null) next.remove(name);
            }
            JSONObject pending = next.optJSONObject("pendingUi");
            if (pending != null && pending.optInt("failures") >= PENDING_STARTUP_FAILURE_LIMIT) {
                next.remove("pendingUi");
                next.put("lastRollbackReason", "startup-failure-limit");
            }
            JSONObject active = next.optJSONObject("activeUi");
            if (!next.has("pendingUi") && active != null && active.optInt("failures") >= ACTIVE_STARTUP_FAILURE_LIMIT) {
                rollbackActiveSlot(next, "active-startup-failure-limit");
            } else if (next.has("activeUi") && verifiedSlot(active) == null) {
                rollbackActiveSlot(next, "active-slot-invalid");
            }
            if (!next.toString().equals(saved.toString())) save(next);
            selectStable();
            // The native home and overlay can read configuration long before a WebView exists.
            pendingOnFirstDocument = saved.has("pendingUi");
            cleanSlots();
            JSONObject entry = saved.optJSONObject("activeData");
            if (entry != null && product.equals(entry.optString("product")) && compatible(entry)
                && VERSION.matcher(entry.optString("version")).matches())
                data = read(new File(dataDir, entry.getString("version") + ".json"));
        } catch (Exception e) { fail(e); }
    }

    static int compareVersions(String a, String b) {
        Matcher l = VERSION.matcher(a), r = VERSION.matcher(b);
        if (!l.matches() || !r.matches()) throw new IllegalArgumentException("无效的版本号");
        for (int i = 1; i <= 4; i++) {
            BigInteger left = new BigInteger(l.group(i) == null ? "-1" : l.group(i));
            BigInteger right = new BigInteger(r.group(i) == null ? "-1" : r.group(i));
            int c = left.compareTo(right);
            if (c != 0) return c;
        }
        return 0;
    }
    private static String optStr(JSONObject o, String key, String fallback) {
        return o == null || o.isNull(key) ? fallback : o.optString(key, fallback);
    }
    private boolean compatible(JSONObject entry) {
        String maxVersion = optStr(entry, "maxNativeVersion", "");
        return compareVersions(nativeVersion, optStr(entry, "minNativeVersion", "")) >= 0
            && (maxVersion.isEmpty() || compareVersions(nativeVersion, maxVersion) <= 0);
    }
    private static JSONObject read(File file) {
        try { return json(Files.readAllBytes(file.toPath())); } catch (Exception e) { return null; }
    }
    private static JSONObject json(byte[] bytes) throws JSONException {
        return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
    }
    private JSONObject copySaved() throws JSONException { return new JSONObject(saved.toString()); }
    private void save(JSONObject next) throws IOException {
        HotUpdateFiles.atomicWrite(stateFile, next.toString().getBytes(StandardCharsets.UTF_8));
        saved = next;
    }
    private boolean matchesProduct(File root) {
        JSONObject metadata = read(new File(root, "product.json"));
        return new File(root, "index.html").isFile() && metadata != null && product.equals(metadata.opt("id"));
    }
    // Only verify a tree before selecting it, never on the status polling path.
    private File verifiedSlot(JSONObject entry) {
        File dir = slot(entry);
        if (dir == null) return null;
        try { return !entry.has("treeSha256") || treeDigest(dir).equals(entry.getString("treeSha256")) ? dir : null; }
        catch (Exception invalid) { return null; }
    }
    private static String treeDigest(File dir) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        digestDir(dir, digest, new int[]{HotUpdateFiles.MAX_PATCH_FILES, HotUpdateFiles.LIMIT}, new byte[16384], 0);
        return String.format(Locale.ROOT, "%064x", new BigInteger(1, digest.digest()));
    }
    private static void digestDir(File dir, MessageDigest digest, int[] remaining, byte[] buf, int depth) throws IOException {
        File[] children = dir.listFiles();
        if (children == null || depth > 64) throw new IOException("Invalid UI tree");
        Arrays.sort(children);
        for (File child : children) {
            if (Files.isSymbolicLink(child.toPath())) throw new IOException("Invalid UI link");
            digest.update(child.getName().getBytes(StandardCharsets.UTF_8));
            digest.update((byte)0);
            if (child.isDirectory()) {
                digestDir(child, digest, remaining, buf, depth+1);
                digest.update((byte)0);
                continue;
            }
            if (!child.isFile() || --remaining[0] < 0) throw new IOException("Invalid UI file");
            digest.update(Long.toString(child.length()).getBytes(StandardCharsets.UTF_8));
            digest.update((byte)0);
            try (InputStream in = new FileInputStream(child)) {
                int n;
                while ((n = in.read(buf)) > 0) {
                    if ((remaining[1] -= n) < 0) throw new IOException("Oversized UI tree");
                    digest.update(buf, 0, n);
                }
            }
        }
    }
    private File slot(JSONObject entry) {
        if (entry == null || Files.isSymbolicLink(slots.toPath()) || !nativeVersion.equals(entry.optString("nativeVersion"))) return null;
        String version = entry.optString("version"), name = entry.optString("slotDir");
        if (!VERSION.matcher(version).matches() || !name.startsWith("ui-" + version + "-") || name.contains("/")) return null;
        if ((builtinBuildId != null && !builtinBuildId.equals(entry.optString("builtinBuildId")))
            || (builtinFloor != null && compareVersions(version, builtinFloor) <= 0)) return null;
        String minNative = optStr(entry, "minNativeVersion", "");
        String maxNative = optStr(entry, "maxNativeVersion", "");
        try {
            if (!minNative.isEmpty() && compareVersions(nativeVersion, minNative) < 0) return null;
            if (!maxNative.isEmpty() && compareVersions(nativeVersion, maxNative) > 0) return null;
            File file = HotUpdateFiles.child(slots, name);
            return matchesProduct(file) ? file : null;
        } catch (Exception ignored) { return null; }
    }
    void extractSafeZip(byte[] bytes, File dest) throws IOException {
        HotUpdateFiles.extract(bytes, dest);
        if (!matchesProduct(dest)) throw new IOException("补丁产品或入口不匹配");
    }

    private void cleanSlots() {
        if (Files.isSymbolicLink(slots.toPath())) return;
        Set<String> keep = new HashSet<>();
        for (String key : Arrays.asList("pendingUi", "activeUi", "previousUi")) {
            JSONObject entry = saved.optJSONObject(key);
            if (entry != null) keep.add(entry.optString("slotDir"));
        }
        File[] files = slots.listFiles();
        if (files != null) for (File f : files)
            if (f.getName().startsWith("ui-") && !keep.contains(f.getName())) HotUpdateFiles.removeSlot(f);
    }
    void bindCatalogReload(Executor worker) {
        onSlotChanged = () -> worker.execute(() -> StrongholdEnemyCatalog.reloadActive(this, builtin));
    }
    private void selectUiRoot(File root) {
        if (Objects.equals(uiRoot, root)) return;
        uiRoot = root;
        if (onSlotChanged != null) onSlotChanged.run();
    }
    private void selectStable() {
        selectUiRoot(slot(saved.optJSONObject("activeUi")));
        kind = uiRoot == null ? "builtin" : "stable";
    }
    private String uiVersion() {
        if (uiRoot == null) return nativeVersion;
        return saved.optJSONObject("pending".equals(kind) ? "pendingUi" : "activeUi").optString("version");
    }
    private void activatePending() throws Exception {
        JSONObject next = copySaved(), entry = next.getJSONObject("pendingUi");
        File root = verifiedSlot(entry);
        if (root == null) {
            next.remove("pendingUi");
            save(next);
            pendingOnFirstDocument = false;
            cleanSlots();
            throw new IOException("暂存补丁已失效");
        }
        entry.put("failures", entry.optInt("failures") + 1);
        save(next);
        pendingOnFirstDocument = false;
        kind = "pending"; selectUiRoot(root);
        if (worker == null) status = "idle";
        stableConfirmed = false;
        stableBootAttempted = false;
        watchdog = timer.schedule(() -> rollbackPending("watchdog-timeout"), 15, TimeUnit.SECONDS);
    }
    private boolean rollbackActiveSlot(JSONObject next, String reason) throws JSONException {
        next.remove("activeUi");
        JSONObject prev = next.optJSONObject("previousUi");
        next.remove("previousUi");
        next.put("lastRollbackReason", reason);
        if (verifiedSlot(prev) != null) {
            next.put("activeUi", new JSONObject(prev.toString()).put("failures", 0).put("status", "stable"));
            return true;
        }
        return false;
    }
    private void recordStableBootAttempt() {
        if (stableConfirmed || stableBootAttempted || !"stable".equals(kind)) return;
        try {
            JSONObject active = saved.optJSONObject("activeUi");
            boolean invalid = slot(active) == null;
            int failures = invalid ? 0 : Math.max(0, active.optInt("failures"));
            if (invalid || failures >= ACTIVE_STARTUP_FAILURE_LIMIT) {
                JSONObject next = copySaved();
                rollbackActiveSlot(next, invalid ? "active-slot-invalid" : "active-startup-failure-limit");
                save(next);
                finishRollback(false);
                if (!"stable".equals(kind)) return;
                failures = 0;
            }
            JSONObject next = copySaved();
            next.getJSONObject("activeUi").put("failures", failures + 1);
            save(next);
            stableBootAttempted = true;
        } catch (Exception ignored) {
            // 避免 state.json 短暂 IO 异常阻断主界面加载
        }
    }
    synchronized void applyPendingAndReload() {
        if (worker != null || "pending".equals(kind) || !saved.has("pendingUi")) return;
        try { activatePending(); reload.run(); } catch (Exception e) { fail(e); }
        changed();
    }
    synchronized void confirmHealthy() {
        if ("pending".equals(kind)) {
            try {
                JSONObject next = copySaved(), entry = next.getJSONObject("pendingUi");
                JSONObject prev = next.optJSONObject("activeUi");
                if (prev != null) {
                    next.put("previousUi", new JSONObject(prev.toString()).put("failures", 0).put("status", "stable"));
                } else {
                    next.remove("previousUi");
                }
                next.put("activeUi", entry.put("failures", 0).put("status", "stable"));
                next.remove("pendingUi");
                save(next);
                if (watchdog != null) watchdog.cancel(false);
                kind = "stable";
                stableConfirmed = true;
                stableBootAttempted = false;
                cleanSlots();
            } catch (Exception e) { fail(e); }
            changed();
            return;
        }
        if ("stable".equals(kind)) {
            stableConfirmed = true;
            stableBootAttempted = false;
            try {
                JSONObject active = saved.optJSONObject("activeUi");
                if (active != null && (active.optInt("failures", -1) != 0 || !"stable".equals(active.optString("status")))) {
                    JSONObject next = copySaved();
                    next.getJSONObject("activeUi").put("failures", 0).put("status", "stable");
                    save(next);
                }
            } catch (Exception e) { fail(e); }
        }
    }
    File currentSlot() { return uiRoot; }
    synchronized void confirmHealthy(File documentSlot) {
        if (uiRoot != null && uiRoot.equals(documentSlot)) confirmHealthy();
    }
    synchronized void handleRendererCrash() {
        if ("pending".equals(kind)) {
            rollbackPending("renderer-gone");
            return;
        }
        if (!"stable".equals(kind) || stableConfirmed || !stableBootAttempted) return;
        JSONObject active = saved.optJSONObject("activeUi");
        int failures = active == null ? 0 : Math.max(0, active.optInt("failures"));
        if (failures >= ACTIVE_STARTUP_FAILURE_LIMIT) {
            rollbackActive("active-renderer-gone");
            return;
        }
        stableBootAttempted = false;
    }
    private synchronized void rollbackPending(String reason) {
        if ("pending".equals(kind)) rollback(reason, false);
    }
    private void finishRollback(boolean reloadDocument) {
        // 先撤销旧任务的所有权。网络读取可能晚于新一轮检查才退出，不能在这里等它。
        generation++;
        if (worker != null) worker.interrupt();
        worker = null;
        progress = 0;
        if (watchdog != null) watchdog.cancel(false);
        stableConfirmed = false;
        stableBootAttempted = false;
        selectStable(); status = "idle"; error = null; cleanSlots();
        if (reloadDocument) reload.run();
        changed();
    }

    private void rollbackActive(String reason) {
        try {
            JSONObject next = copySaved();
            rollbackActiveSlot(next, reason);
            save(next);
            finishRollback(true);
        } catch (Exception e) { fail(e); }
    }
    synchronized void rollbackToPrevious() {
        if ("pending".equals(kind)) { rollbackPending("manual-rollback-previous"); return; }
        JSONObject prev = saved.optJSONObject("previousUi");
        if (verifiedSlot(prev) == null) {
            rollbackToBuiltin();
            return;
        }
        try {
            JSONObject next = copySaved();
            next.remove("pendingUi");
            JSONObject restored = new JSONObject(prev.toString()).put("failures", 0).put("status", "stable");
            next.put("activeUi", restored);
            next.remove("previousUi");
            save(next.put("lastRollbackReason", "manual-rollback-previous"));
            finishRollback(true);
        } catch (Exception e) { fail(e); }
    }
    synchronized void rollbackToBuiltin() { rollback("manual-rollback", true); }
    private void rollback(String reason, boolean builtin) {
        try {
            JSONObject next = copySaved();
            next.remove("pendingUi");
            if (builtin) {
                next.remove("activeUi");
                next.remove("previousUi");
                next.put("lastRollbackReason", reason);
            } else {
                next.put("lastRollbackReason", reason);
                JSONObject active = next.optJSONObject("activeUi");
                if (active != null && active.optInt("failures") >= ACTIVE_STARTUP_FAILURE_LIMIT) rollbackActiveSlot(next, "active-startup-failure-limit");
                else if ((active != null || next.has("previousUi")) && verifiedSlot(active) == null) rollbackActiveSlot(next, "active-slot-invalid");
            }
            save(next);
            finishRollback(true);
        } catch (Exception e) { fail(e); }
    }

    InputStream openUiAsset(Context ctx, String name) throws IOException {
        return openUiAsset(name, ctx.getAssets()::open);
    }
    synchronized InputStream openUiAsset(String name, Assets builtin) throws IOException {
        if ("index.html".equals(name) && pendingOnFirstDocument) {
            pendingOnFirstDocument = false;
            if (saved.has("pendingUi")) {
                try { activatePending(); } catch (Exception invalid) { fail(invalid); }
            }
        }
        if ("index.html".equals(name) && "stable".equals(kind) && uiRoot != null) {
            recordStableBootAttempt();
        }
        if (uiRoot == null) return builtin.open(name);
        File file = HotUpdateFiles.child(uiRoot, name);
        if (file.isFile()) return new FileInputStream(file);
        return builtin.open(name);
    }

    synchronized String getStateJson() { return snapshot(true).toString(); }

    synchronized JSONObject snapshot(boolean includeHistory) {
        try {
            JSONObject o = new JSONObject();
            o.put("nativeVersion", nativeVersion).put("uiVersion", uiVersion()).put("activeKind", kind)
                .put("status", status).put("downloadProgress", progress);
            if (updatesDisabled) {
                o.put("updatesDisabled", true);
                o.put("error", JSONObject.NULL).put("lastCheckedAt", JSONObject.NULL)
                    .put("availableUi", JSONObject.NULL).put("nativeUpdate", JSONObject.NULL)
                    .put("stagedUiVersion", JSONObject.NULL).put("activeData", JSONObject.NULL);
                return o;
            }
            if (builtinBuildId != null) o.put("builtinBuildId", builtinBuildId);
            nullable(o, "error", error); nullable(o, "lastCheckedAt", lastChecked);
            nullable(o, "availableUi", availableUi); nullable(o, "nativeUpdate", nativeUpdate);
            if (mirror != null) {
                o.put("mirrorchyan", mirror.snapshot(nativeUpdate)).put("githubRelayDownload", true)
                    .put("githubRelayAvailable", relay != null);
                nullable(o, "githubRelayVersion", relay == null ? null : relay.version);
                nullable(o, "nativeTransfer", mirror.nativeTransfer(transferTarget()));
            }
            nullable(o, "lastRollbackReason", saved.opt("lastRollbackReason"));
            JSONObject pending = saved.optJSONObject("pendingUi");
            nullable(o, "stagedUiVersion", pending == null ? null : pending.opt("version"));
            JSONObject prev = saved.optJSONObject("previousUi");
            if ("pending".equals(kind) && saved.has("activeUi")) prev = saved.optJSONObject("activeUi");
            if (includeHistory) nullable(o, "previousUiVersion", slot(prev) == null ? null : prev.opt("version"));
            nullable(o, "activeData", data); nullable(o, "announcement", data == null ? null : data.opt("announcement"));
            return o;
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }
    private static void nullable(JSONObject obj, String key, Object value) throws JSONException {
        obj.put(key, value == null ? JSONObject.NULL : value);
    }
    private void fail(Exception e) { error = e.getMessage() == null ? e.toString() : e.getMessage(); status = "error"; }

    private boolean valid(JSONObject e, String type) {
        try {
            if (e == null || !product.equals(e.opt("product")) || !type.equals(optStr(e, "kind", type))
                || !KEY_ID.equals(optStr(e, "keyId", KEY_ID)) || !compatible(e)
                || !VERSION.matcher(e.getString("version")).matches() || !HotUpdateFiles.allowed(e.getString("url"))) return false;
            if (e.has("mirrorUrls") && !e.isNull("mirrorUrls")) {
                Object rawMirrors = e.get("mirrorUrls");
                if (!(rawMirrors instanceof JSONArray)) return false;
                JSONArray mirrors = (JSONArray) rawMirrors;
                if (mirrors.length() == 0 || mirrors.length() > 4) return false;
                for (int i = 0; i < mirrors.length(); i++) {
                    Object item = mirrors.get(i);
                    if (!(item instanceof String) || ((String) item).isEmpty() || !HotUpdateFiles.allowed((String) item)) {
                        return false;
                    }
                }
            }
            Object rawSize = e.get("size");
            long size = e.getLong("size");
            String hash = e.getString("sha256").toLowerCase(Locale.ROOT);
            if (!(rawSize instanceof Number) || ((Number)rawSize).doubleValue() != size || size <= 0
                || size > HotUpdateFiles.LIMIT || !hash.matches("[0-9a-f]{64}")) return false;
            String payload = String.join("\n", "prts-hot-update-v1", type, product, e.getString("version"),
                e.getString("minNativeVersion"), hash, Long.toString(size));
            String encoded = e.getString("signature");
            byte[] signature = Base64.getDecoder().decode(encoded);
            return Base64.getEncoder().encodeToString(signature).equals(encoded)
                && Ed25519Verify.verify(payload.getBytes(StandardCharsets.UTF_8), signature, publicKey);
        } catch (Exception invalid) { return false; }
    }
    private synchronized void checkCurrent(int ticket) throws InterruptedIOException {
        if (ticket != generation) throw new InterruptedIOException("下载已中断");
        HotUpdateFiles.checkInterrupted();
    }

    private byte[] payload(int ticket, JSONObject entry, HotUpdateFiles.Progress onProgress) throws Exception {
        int size = entry.getInt("size");
        String expected = entry.getString("sha256");
        List<String> hosts = HotUpdateFiles.buildCandidateUrls(entry.getString("url"));
        Set<String> candidates = new LinkedHashSet<>();
        candidates.add(hosts.get(0));
        JSONArray mirrors = entry.optJSONArray("mirrorUrls");
        if (mirrors != null) {
            for (int i = 0; i < mirrors.length(); i++) candidates.add(mirrors.getString(i));
        }
        candidates.addAll(hosts);
        long deadline = System.nanoTime() + PATCH_TOTAL_NS;
        IOException lastError = null;
        for (String url : candidates) {
            long now = System.nanoTime();
            if (now >= deadline) throw new IOException("下载超时，请重试");
            if (lastError != null && onProgress != null) onProgress.bytes(0);
            checkCurrent(ticket);
            try {
                byte[] bytes = fetch.get(url, size, onProgress, Math.min(deadline, now + PATCH_SOURCE_NS));
                checkCurrent(ticket);
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
                String hex = String.format(Locale.ROOT, "%064x", new BigInteger(1, digest));
                if (bytes.length != size || !hex.equalsIgnoreCase(expected)) throw new IOException("补丁大小或 SHA-256 不匹配");
                return bytes;
            } catch (IOException e) {
                checkCurrent(ticket);
                lastError = e;
            }
        }
        throw lastError;
    }
    private interface Operation { void run(int ticket) throws Exception; }
    private synchronized void start(String state, Operation operation) {
        if (updatesDisabled) return;
        if (worker != null || (mirror != null && mirror.active())) return;
        status = state; error = null; progress = 0;
        int ticket = ++generation;
        worker = new Thread(() -> {
            Exception failure = null;
            try { operation.run(ticket); }
            catch (Exception e) { failure = e; }
            synchronized (this) {
                // 终态一旦可见就必须能接收下一条命令。回滚已撤销的任务不再发布任何状态。
                if (worker != Thread.currentThread()) return;
                worker = null;
                if (failure != null) fail(failure);
                else status = saved.has("pendingUi") && !"pending".equals(kind) ? "ready-to-restart"
                    : availableUi != null || nativeUpdate != null ? "available" : "up-to-date";
                changed();
            }
        }, "hot-update");
        worker.start();
        changed();
    }
    void checkForUpdates() { checkForUpdates(false); }
    void checkForUpdates(boolean manual) { start("checking", ticket -> check(ticket, manual)); }
    boolean isUpdatesDisabled() { return updatesDisabled; }

    private void check(int ticket, boolean manual) throws Exception {
        String url = manifest + "?product=" + URLEncoder.encode(product, "UTF-8") + "&platform=android&native=" + URLEncoder.encode(nativeVersion, "UTF-8")
            + (manual ? "&_t=" + System.currentTimeMillis() : "");
        List<String> urls = HotUpdateFiles.buildCandidateUrls(url);
        String host = java.net.URI.create(manifest).getHost();
        String oss = ossManifestBase;
        if (oss == null && ("api.prts325.top".equals(host) || "api.arknightsprts.ggff.net".equals(host)))
            oss = "https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com";
        if (oss != null) urls.add(1, oss.replaceAll("/+$", "") + "/manifests/" + product + "-android-stable.json"
            + (manual ? "?_t=" + System.currentTimeMillis() : ""));
        JSONObject m = null;
        Exception manifestFailure = null;
        for (String candidate : urls) {
            checkCurrent(ticket);
            try {
                JSONObject parsed = json(manifestFetch.get(candidate, 1024 * 1024));
                if (parsed.optInt("schemaVersion") != 1 || !product.equals(parsed.opt("product")) || !"android".equals(parsed.opt("platform"))
                    || (parsed.has("channel") && !"stable".equals(parsed.opt("channel"))))
                    throw new IOException("更新清单与当前产品不匹配");
                m = parsed;
                manifestFailure = null;
                break;
            } catch (Exception failure) {
                manifestFailure = failure;
            }
        }
        checkCurrent(ticket);
        if (m == null) {
            // 热更清单不可达时仍独立检查 Mirror酱，不阻断正式包高速更新
            if (mirror != null) {
                mirror.check();
                synchronized (this) {
                    checkCurrent(ticket);
                    mergeMirrorNative(null);
                    if (nativeUpdate != null) {
                        lastChecked = Instant.now().toString();
                        return;
                    }
                }
            }
            if (manifestFailure != null) throw manifestFailure;
            throw new IOException("无法获取更新清单");
        }
        JSONObject versions = m.optJSONObject("uiByNative");
        JSONObject ui = versions == null || versions.isNull(nativeVersion) ? m.optJSONObject("ui") : versions.optJSONObject(nativeVersion);
        JSONObject apk = m.optJSONObject("native"), info = m.optJSONObject("data");
        boolean hasUi = valid(ui, "ui"), hasData = valid(info, "data");
        synchronized (this) {
            checkCurrent(ticket);
            JSONObject staged = saved.optJSONObject("pendingUi");
            String version = uiVersion();
            if (builtinFloor != null && compareVersions(builtinFloor, version) > 0) version = builtinFloor;
            if (staged != null && compareVersions(staged.getString("version"), version) > 0) version = staged.getString("version");
            availableUi = hasUi && compareVersions(ui.getString("version"), version) > 0 ? ui : null;
            nativeUpdate = null;
            relay = NativeApk.relay(m, product, nativeVersion);
            String apkVersion = optStr(apk, "version", "");
            String minUiNative = optStr(ui, "minNativeVersion", "");
            if (matchesNative(apk)
                && VERSION.matcher(apkVersion).matches() && (compareVersions(apkVersion, nativeVersion) > 0
                || (VERSION.matcher(minUiNative).matches() && compareVersions(nativeVersion, minUiNative) < 0))) {
                if (!HotUpdateFiles.allowed(optStr(apk, "downloadUrl", ""))) apk.put("downloadUrl", "");
                nativeUpdate = apk;
            }
            official = nativeUpdate;
            lastChecked = Instant.now().toString();
            JSONObject activeData = saved.optJSONObject("activeData");
            hasData = hasData && (data == null || activeData == null || compareVersions(info.getString("version"), activeData.getString("version")) > 0);
        }
        JSONObject value = hasData ? json(payload(ticket, info, null)) : null;
        checkCurrent(ticket);
        if (mirror != null && !mirror.revalidate(transferTarget()) && (relay == null || mirror.snapshot().optBoolean("hasCdk"))) mirror.check();
        synchronized (this) {
            checkCurrent(ticket);
            if (value != null) {
                value.put("version", info.getString("version"));
                HotUpdateFiles.atomicWrite(new File(dataDir, info.getString("version") + ".json"), value.toString().getBytes(StandardCharsets.UTF_8));
                save(copySaved().put("activeData", info)); data = value;
            }
            mergeMirrorNative(apk);
        }
    }

    synchronized void downloadAndStageUi() {
        final JSONObject entry = availableUi;
        if (entry == null || "pending".equals(kind)) return;
        start("downloading", ticket -> {
            if (!valid(entry, "ui")) throw new IOException("补丁签名或元数据无效");
            checkCurrent(ticket);
            if (Files.isSymbolicLink(slots.toPath())) throw new IOException("非法补丁目录");
            Files.createDirectories(slots.toPath());
            String version = entry.getString("version");
            File dir = Files.createTempDirectory(slots.toPath(), "ui-" + version + "-" + System.currentTimeMillis() + "-").toFile();
            boolean kept = false;
            try {
                JSONObject delta = entry.optJSONObject("delta");
                boolean restored = false;
                if (valid(delta, "ui-delta") && version.equals(delta.optString("version"))
                    && entry.getString("minNativeVersion").equals(delta.optString("minNativeVersion"))) {
                    try {
                        extractSafeZip(downloadUi(ticket, delta), dir);
                        checkCurrent(ticket);
                        restoreDelta(dir);
                        restored = true;
                    } catch (Exception unusable) {
                        checkCurrent(ticket);
                        HotUpdateFiles.removeSlot(dir);
                        if (dir.exists()) throw new IOException("增量补丁清理失败");
                        reportProgress(ticket, 0);
                    }
                }
                if (!restored) extractSafeZip(downloadUi(ticket, entry), dir);
                checkCurrent(ticket);
                String treeSha256 = treeDigest(dir);
                synchronized (this) {
                    checkCurrent(ticket);
                    JSONObject pending = new JSONObject().put("version", version).put("nativeVersion", nativeVersion)
                        .put("minNativeVersion", entry.getString("minNativeVersion"))
                        .put("slotDir", dir.getName()).put("treeSha256", treeSha256).put("failures", 0);
                    String maxNative = optStr(entry, "maxNativeVersion", "");
                    if (!maxNative.isEmpty()) pending.put("maxNativeVersion", maxNative);
                    if (builtinBuildId != null) pending.put("builtinBuildId", builtinBuildId);
                    save(copySaved().put("pendingUi", pending)); kept = true;
                    availableUi = null; cleanSlots();
                }
            } finally { if (!kept) HotUpdateFiles.removeSlot(dir); }
        });
    }

    private synchronized void reportProgress(int ticket, int next) {
        // 回调运行在 HTTP 读取线程，可能来自已取消的请求。
        if (ticket != generation || worker == null || Thread.currentThread().isInterrupted()) return;
        if (progress != next) { progress = next; changed(); }
    }

    private byte[] downloadUi(int ticket, JSONObject entry) throws Exception {
        int size = entry.getInt("size");
        byte[] bytes = payload(ticket, entry, count -> reportProgress(ticket, (int)(100L * count / size)));
        checkCurrent(ticket);
        return bytes;
    }
    static byte[] readLimited(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[16384];
        for (int n; (n = in.read(buffer)) != -1;) {
            if (n > limit - out.size()) throw new IOException("资源超过大小限制");
            out.write(buffer, 0, n);
        }
        return out.toByteArray();
    }
    private static void registerPath(Map<String,String> spellings, String name) throws IOException {
        String prefix = "";
        for (String part : name.split("/")) {
            prefix += "/" + part;
            String old = spellings.put(prefix.toLowerCase(Locale.ROOT), prefix);
            if (old != null && !old.equals(prefix)) throw new IOException("补丁路径大小写冲突");
        }
    }
    private void restoreDelta(File dir) throws Exception {
        String reserved = "__prts_delta_manifest__.json";
        File manifestFile = HotUpdateFiles.child(dir, reserved);
        JSONObject delta = read(manifestFile);
        if (delta == null || !Integer.valueOf(1).equals(delta.opt("schemaVersion")) || !product.equals(delta.opt("product"))) throw new IOException("无效增量清单");
        JSONArray reuse = delta.getJSONArray("reuseFiles");
        Files.delete(manifestFile.toPath());
        Set<String> used = new HashSet<>();
        used.add(reserved);
        Map<String,String> spellings = new HashMap<>();
        long total = 0;
        int count = reuse.length();
        try (java.util.stream.Stream<java.nio.file.Path> paths = Files.walk(dir.toPath())) {
            Iterator<java.nio.file.Path> it = paths.iterator();
            while (it.hasNext()) {
                java.nio.file.Path p = it.next();
                if (p.equals(dir.toPath())) continue;
                String name = dir.toPath().relativize(p).toString().replace(File.separatorChar, '/');
                registerPath(spellings, name); used.add(name.toLowerCase(Locale.ROOT));
                if (Files.isRegularFile(p)) { total += Files.size(p); count++; }
            }
        }
        if (count > HotUpdateFiles.MAX_PATCH_FILES) throw new IOException("增量补丁文件过多");
        File[] roots;
        synchronized (this) { roots = new File[]{slot(saved.optJSONObject("activeUi")), slot(saved.optJSONObject("previousUi"))}; }
        for (int i = 0; i < reuse.length(); i++) {
            JSONObject item = reuse.getJSONObject(i);
            String name = item.getString("path"), hash = item.getString("sha256");
            File target = HotUpdateFiles.child(dir, name);
            registerPath(spellings, name);
            long size = item.getLong("size");
            if (!(item.get("size") instanceof Number) || item.getDouble("size") != size || size < 0 || size > HotUpdateFiles.LIMIT - total
                || !used.add(name.toLowerCase(Locale.ROOT)) || !hash.matches("[a-f0-9]{64}")) throw new IOException("无效复用资源");
            total += size;
            byte[] bytes = null;
            for (int source = 0; source <= roots.length; source++) {
                try {
                    InputStream stream;
                    if (source == roots.length) {
                        if (builtin == null) break;
                        stream = builtin.open(name);
                    } else {
                        if (roots[source] == null) continue;
                        File f = HotUpdateFiles.child(roots[source], name);
                        if (!f.isFile() || f.length() != size) continue;
                        stream = new FileInputStream(f);
                    }
                    try (InputStream in = stream) {
                        byte[] candidate = readLimited(in, (int)size);
                        String actual = String.format(Locale.ROOT, "%064x", new BigInteger(1, MessageDigest.getInstance("SHA-256").digest(candidate)));
                        if (candidate.length == size && actual.equals(hash)) { bytes = candidate; break; }
                    }
                } catch (IOException unavailable) {}
            }
            if (bytes == null) throw new IOException("找不到匹配的复用资源");
            Files.createDirectories(target.toPath().getParent());
            Files.write(target.toPath(), bytes, java.nio.file.StandardOpenOption.CREATE_NEW);
        }
    }

    synchronized void openNativeUpdate(Context ctx) {
        if (nativeUpdate == null) return;
        String url = nativeUpdate.optString("downloadUrl");
        if (HotUpdateFiles.allowed(url)) {
            try { ctx.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
            catch (RuntimeException e) { fail(e); }
        }
    }
}
