package com.prts.stronghold.mobile;

import java.io.*;
import java.net.SocketTimeoutException;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.security.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.*;
import org.json.JSONArray;
import org.json.JSONObject;

public final class HotUpdateManagerTest {
    // 固定 Node crypto.sign(null, canonicalPayload, ephemeralKey) 互通向量。
    private static final String PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA3l3lQcrS1P3Q+QiK7MUWCenAaY99hFL94b0RJKg3r4g=\n-----END PUBLIC KEY-----";
    private static final byte[] UI = Base64.getDecoder().decode("UEsDBBQAAAgAAAAAIQD3lpvGBwAAAAcAAAAKAAAAaW5kZXguaHRtbHVwZGF0ZWRQSwMEFAAACAAAAAAhAKrOFEgQAAAAEAAAAAwAAABwcm9kdWN0Lmpzb257ImlkIjoiZml4dHVyZSJ9UEsBAhQAFAAACAAAAAAhAPeWm8YHAAAABwAAAAoAAAAAAAAAAAAAAAAAAAAAAGluZGV4Lmh0bWxQSwECFAAUAAAIAAAAACEAqs4USBAAAAAQAAAADAAAAAAAAAAAAAAAAAAvAAAAcHJvZHVjdC5qc29uUEsFBgAAAAACAAIAcgAAAGkAAAAAAA==");
    private static final String PATCH1 = "{\"product\":\"fixture\",\"minNativeVersion\":\"2.2.3\",\"maxNativeVersion\":\"2.4.0\",\"kind\":\"ui\",\"version\":\"2.4.0-p1\",\"url\":\"https://github.com/ui\",\"size\":241,\"sha256\":\"edfd821403421f4186ff4bac4b115ae6480e1100c540e322d38d3c68449b423c\",\"signature\":\"uT0qdjTj/3m2OqEyZv7j78leqetFiwgFyUHUPay0hnuoHfyNZ73NjawgZefM6IlRtBJrSkMT4wZab2hjm0odAw==\"}";
    private static final String PATCH2 = "{\"product\":\"fixture\",\"minNativeVersion\":\"2.2.3\",\"maxNativeVersion\":\"2.4.0\",\"kind\":\"ui\",\"version\":\"2.4.0-p2\",\"url\":\"https://github.com/ui\",\"size\":241,\"sha256\":\"edfd821403421f4186ff4bac4b115ae6480e1100c540e322d38d3c68449b423c\",\"signature\":\"yyzepibqNLsVnthIwhzYXRgtWXOzXWQWqIBoxcDr0qxGJH6RjFLv1cog2Bl/5wvmYinFIza60htIPluOZd94Aw==\"}";
    private static final String DATA = "{\"product\":\"fixture\",\"minNativeVersion\":\"2.2.3\",\"maxNativeVersion\":\"2.4.0\",\"kind\":\"data\",\"version\":\"2.4.0\",\"url\":\"https://github.com/data\",\"size\":25,\"sha256\":\"1eaa680b27b46254c95f53a41947029e1d01cfd3591aa2ca5a32d46c08b5c7a5\",\"signature\":\"0tq2oKzDrgknKZXtrZM5OK4+STLXCMj+RW1DOzMOQ2G8nFGKRjMsfNT242mz3F8Y1PDobsdqTb6+kwp9JxtpCg==\"}";
    private static int checks;
    private static void check(boolean value, String label) {
        if (!value) throw new AssertionError(label);
        checks++;
    }
    private static byte[] hex(String s) {
        byte[] bytes = new byte[s.length()/2];
        for (int i=0; i<bytes.length; i++) bytes[i] = (byte)Integer.parseInt(s.substring(2*i, 2*i+2), 16);
        return bytes;
    }
    private static byte[] utf(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    private static void signatures() throws Exception {
        byte[] key = hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
        byte[] signature = hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
            + "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
        check(Ed25519Verify.verify(new byte[0], signature, key), "RFC 8032 test 1");
        check(!Ed25519Verify.verify(utf("changed"), signature, key), "changed payload");
        check(!Ed25519Verify.verify(new byte[0], new byte[63], key), "signature length");
        byte[] bad = signature.clone();
        Arrays.fill(bad, 32, 64, (byte)255);
        check(!Ed25519Verify.verify(new byte[0], bad, key), "noncanonical S");
        Arrays.fill(bad, 0, 32, (byte)255);
        System.arraycopy(signature, 32, bad, 32, 32);
        check(!Ed25519Verify.verify(new byte[0], bad, key), "noncanonical R");
        check(!Ed25519Verify.verify(new byte[0], signature, Arrays.copyOf(bad, 32)), "noncanonical A");
        String desktop = new String(Files.readAllBytes(new File("electron/hot-update-pubkey.cjs").toPath()), StandardCharsets.UTF_8);
        check(desktop.contains(HotUpdateManager.PUBLIC_KEY_PEM.replace("\n", "\\n")) && desktop.contains(HotUpdateManager.KEY_ID), "packaged key");
    }

    private static final class Fixture {
        final File root;
        final JSONObject manifest;
        byte[] ui = UI;
        int reloads;
        Fixture(File root) throws Exception {
            this.root = root;
            manifest = new JSONObject().put("schemaVersion", 1).put("product", "fixture").put("platform", "android")
                .put("native", new JSONObject().put("version", "2.5.0").put("downloadUrl", "https://github.com/apk"))
                .put("data", new JSONObject(DATA)).put("ui", new JSONObject(PATCH1));
        }
        HotUpdateManager start(String nativeVersion) {
            return new HotUpdateManager(root, "fixture", nativeVersion, "https://api.arknightsprts.ggff.net/v1/manifest.json", PEM,
                (url, limit, progress, deadline) -> {
                    if (url.endsWith("?product=fixture&platform=android&native=" + nativeVersion)) return utf(manifest.toString());
                    if (url.equals("https://github.com/data")) return utf("{\"announcement\":\"notice\"}");
                    if (url.equals("https://github.com/ui")) { progress.bytes(ui.length); return ui; }
                    throw new IOException("Unexpected test URL");
                }, () -> reloads++);
        }
    }
    private static JSONObject state(HotUpdateManager m) throws Exception { return new JSONObject(m.getStateJson()); }
    private static JSONObject settled(HotUpdateManager m) throws Exception {
        for (int i=0; i<1000; i++) {
            JSONObject state = state(m);
            if (!Arrays.asList("checking", "downloading").contains(state.getString("status"))) return state;
            Thread.sleep(10);
        }
        throw new AssertionError("background operation timed out");
    }
    private static void stage(HotUpdateManager m) throws Exception {
        m.checkForUpdates();
        check(settled(m).optJSONObject("availableUi") != null, "signed UI offered");
        check(m.hasUpdate() && !m.snapshot(false).isNull("availableUi"), "native homepage offers verified UI");
        m.downloadAndStageUi();
        check("ready-to-restart".equals(settled(m).getString("status")), "verified slot staged");
        check(m.hasUpdate() && !m.snapshot(false).isNull("stagedUiVersion"), "badge stays until activation");
    }
    private static void onTerminal(HotUpdateManager m, String expected, Runnable next, String accepted) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        do {
            // 看到终态就按下下一步，持锁至检查受理状态，不能给前后两个 worker 补跑的机会。
            synchronized (m) {
                String status = m.snapshot(false).getString("status");
                if (!"checking".equals(status) && !"downloading".equals(status)) {
                    check(expected.equals(status), "expected " + expected + ", got " + status);
                    next.run();
                    check(accepted.equals(m.snapshot(false).getString("status")), status + " dropped " + accepted);
                    return;
                }
            }
            Thread.yield();
        } while (System.nanoTime() < deadline);
        throw new AssertionError("timed out waiting for " + expected);
    }
    private static void terminalHandoff(File root) throws Exception {
        Fixture f = new Fixture(root);
        f.manifest.remove("data");
        f.manifest.remove("native");
        f.ui = new byte[UI.length];
        HotUpdateManager m = f.start("2.4.0");
        m.checkForUpdates();
        onTerminal(m, "available", m::downloadAndStageUi, "downloading");
        onTerminal(m, "error", () -> { f.ui = UI; m.downloadAndStageUi(); }, "downloading");
        onTerminal(m, "ready-to-restart", m::applyPendingAndReload, "idle");
        check(f.reloads == 1 && "pending".equals(state(m).getString("activeKind")), "immediate apply reloads once");
        m.confirmHealthy(m.currentSlot());
        f.manifest.remove("ui");
        m.checkForUpdates();
        for (int i = 0; i < 32; i++) onTerminal(m, "up-to-date", m::checkForUpdates, "checking");
        check("up-to-date".equals(settled(m).getString("status")), "last check completes");
    }
    private static void bridgeCheckModes(File root) throws Exception {
        List<String> urls = new ArrayList<>();
        HotUpdateManager manager = new HotUpdateManager(root, "fixture", "3.2.5", "https://api.prts325.top/v1/manifest.json", PEM,
            (url, limit, progress, deadline) -> { throw new AssertionError(url); }, () -> {}, null, (url, limit) -> {
                urls.add(url);
                if (url.contains("/v1/manifest.json")) throw new IOException("offline");
                return utf("{\"schemaVersion\":1,\"product\":\"fixture\",\"platform\":\"android\"}");
            }, "https://oss.example");
        GuideWebView.UpdateBridge bridge = new GuideWebView.UpdateBridge(manager, null);
        check(!bridge.openOfficialDownload("https://example.org/") && !bridge.openOfficialDownload("other"), "reject non-channel inputs");
        for (int mode = 0; mode < 3; mode++) {
            urls.clear();
            if (mode == 2) bridge.check();
            else bridge.checkWithMode(mode == 1);
            check("up-to-date".equals(settled(manager).getString("status")), "bridge check " + mode);
            check(urls.size() == 2 && urls.get(0).contains("?product=fixture&platform=android&native=3.2.5")
                && urls.get(1).contains("/manifests/fixture-android-stable.json"), "primary and OSS");
            for (String url : urls) check(url.contains("_t=") == (mode != 0), "cache key for mode " + mode);
        }
    }
    private static void disabledUpdates(File root) throws Exception {
        File base = new File(root, "disabled");
        File oldSlot = new File(base, "hot-update/slots/ui-2.4.0-p1");
        check(oldSlot.mkdirs(), "create cached official slot");
        Files.write(new File(oldSlot, "index.html").toPath(), utf("official-hot-ui"));
        Files.write(new File(oldSlot, "product.json").toPath(), utf("{\"id\":\"fixture\"}"));
        JSONObject saved = new JSONObject().put("activeUi", new JSONObject().put("nativeVersion", "2.4.0")
            .put("version", "2.4.0-p1").put("slotDir", "ui-2.4.0-p1").put("failures", 0));
        new File(base, "hot-update").mkdirs();
        Files.write(new File(base, "hot-update/state.json").toPath(), utf(saved.toString()));
        JSONObject metadata = new JSONObject().put("id", "fixture")
            .put("updates", new JSONObject().put("enabled", false));
        AtomicInteger network = new AtomicInteger();
        HotUpdateManager.Assets assets = name -> {
            if (name.equals("product.json")) return new ByteArrayInputStream(utf(metadata.toString()));
            return new ByteArrayInputStream(utf("builtin:" + name));
        };
        HotUpdateManager.Fetch fetch = (url, limit, progress, deadline) -> {
            network.incrementAndGet(); throw new IOException("network disabled");
        };
        HotUpdateManager.ManifestFetch manifestFetch = (url, limit) -> {
            network.incrementAndGet(); throw new IOException("network disabled");
        };
        HotUpdateManager manager = new HotUpdateManager(base, "fixture", "2.4.0",
            "https://api.prts325.top/v1/manifest.json", PEM, fetch, () -> {}, assets, manifestFetch, null);
        JSONObject state = state(manager);
        check(manager.isUpdatesDisabled() && state.optBoolean("updatesDisabled"), "disabled state advertised");
        check("builtin".equals(state.getString("activeKind")) && "2.4.0".equals(state.getString("uiVersion"))
            && manager.currentSlot() == null, "cached official hot-update slot ignored");
        check(!manager.hasUpdate() && state.isNull("availableUi") && state.isNull("nativeUpdate")
            && state.isNull("stagedUiVersion"), "no update exposed");
        manager.checkForUpdates(true);
        manager.downloadAndStageUi();
        manager.setMirrorChyanCdk("unused");
        check(network.get() == 0 && "idle".equals(state(manager).getString("status")), "no update network request");
        try (InputStream in = manager.openUiAsset("index.html", assets)) {
            check("builtin:index.html".equals(new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8)).readLine()),
                "builtin UI remains active");
        }
    }
    private static void explicitNullManifestFields(File root) throws Exception {
        Fixture f = new Fixture(root);
        f.manifest.getJSONObject("ui").put("maxNativeVersion", JSONObject.NULL)
            .put("kind", JSONObject.NULL).put("keyId", JSONObject.NULL);
        HotUpdateManager m = f.start("2.4.0");
        m.checkForUpdates();
        JSONObject offered = settled(m).optJSONObject("availableUi");
        check(offered != null && "2.4.0-p1".equals(offered.getString("version")), "signed UI offered with explicit null fields");
    }
    private static void slots(File root) throws Exception {
        Fixture f = new Fixture(root);
        HotUpdateManager m = f.start("2.2.0");
        m.checkForUpdates();
        JSONObject old = settled(m);
        check(old.isNull("availableUi") && !old.isNull("nativeUpdate") && old.isNull("announcement"), "native below min");
        m = f.start("2.4.1");
        m.checkForUpdates();
        check(settled(m).isNull("availableUi"), "native above max");
        m = f.start("2.2.3");
        stage(m);
        check("notice".equals(state(m).getString("announcement")), "signed data applied");
        check("builtin".equals(state(m).getString("activeKind")), "staging preserves active UI");
        m.applyPendingAndReload();
        check("pending".equals(state(m).getString("activeKind")) && f.reloads == 1, "pending reload");
        try (InputStream in = m.openUiAsset("index.html", n -> { throw new AssertionError(n); })) {
            check(in.read() == 'u', "slot overrides builtin");
        }
        try (InputStream in = m.openUiAsset("assets/font", n -> new ByteArrayInputStream(utf(n)))) {
            check(in.read() == 'a', "missing asset falls back");
        }
        m.confirmHealthy(null);
        check("pending".equals(state(m).getString("activeKind")), "stale builtin page cannot promote a pending slot");
        m.confirmHealthy(m.currentSlot());
        check("stable".equals(state(m).getString("activeKind")), "healthy promotion");
        f.manifest.put("ui", new JSONObject(PATCH2));
        stage(m);
        m.applyPendingAndReload();
        m.handleRendererCrash();
        check("stable".equals(state(m).getString("activeKind")) && "2.4.0-p1".equals(state(m).getString("uiVersion")), "crash restores prior stable");
        stage(m);
        for (int i = 0; i < 3; i++) {
            HotUpdateManager home = f.start("2.2.3");
            try (InputStream ignored = home.openUiAsset("catalog/overlay.json", n -> new ByteArrayInputStream(utf(n)))) {
                check("stable".equals(state(home).getString("activeKind")), "native-only reads do not start pending watchdog");
            }
        }
        for (int i = 0; i < 2; i++) {
            HotUpdateManager boot = f.start("2.2.3");
            try (InputStream ignored = boot.openUiAsset("index.html", n -> { throw new AssertionError(n); })) {
                check("pending".equals(state(boot).getString("activeKind")), "unconfirmed WebView boot " + i);
            }
        }
        JSONObject recovered = state(f.start("2.2.3"));
        check("stable".equals(recovered.getString("activeKind")) && "startup-failure-limit".equals(recovered.getString("lastRollbackReason")), "startup recovery");
        m = f.start("2.4.0");
        check("builtin".equals(state(m).getString("activeKind")) && "notice".equals(state(m).getString("announcement")), "APK upgrade invalidates UI, keeps compatible data");
        m.checkForUpdates();
        settled(m);
        f.ui = UI.clone(); f.ui[0] ^= 1;
        m.downloadAndStageUi();
        check("error".equals(settled(m).getString("status")) && state(m).isNull("stagedUiVersion"), "modified bytes rejected");
        f.manifest.getJSONObject("ui").put("signature", new JSONObject(DATA).getString("signature"));
        m.checkForUpdates();
        check(settled(m).isNull("availableUi"), "incorrect signature rejected");
    }
    private static void watchdog(File root) throws Exception {
        Fixture f = new Fixture(root);
        HotUpdateManager m = f.start("2.4.0");
        stage(m);
        m.applyPendingAndReload();
        long deadline = System.nanoTime() + 20_000_000_000L;
        while ("pending".equals(state(m).getString("activeKind")) && System.nanoTime() < deadline) Thread.sleep(100);
        check("builtin".equals(state(m).getString("activeKind")) && f.reloads == 2
            && "watchdog-timeout".equals(state(m).getString("lastRollbackReason")), "unhealthy page times out and reloads");
        stage(m);
        m.applyPendingAndReload();
        m.confirmHealthy();
        m.rollbackToBuiltin();
        check("builtin".equals(state(m).getString("activeKind"))
            && "manual-rollback".equals(state(m).getString("lastRollbackReason")), "manual return to builtin");
    }
    private static byte[] zip(String... names) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream z = new ZipOutputStream(out)) {
            for (String name : names) {
                z.putNextEntry(new ZipEntry(name)); z.write(utf("content")); z.closeEntry();
            }
        }
        return out.toByteArray();
    }
    private static void archives(File root) throws Exception {
        String[][] invalid = {{"../x"}, {"/x"}, {"a\\b"}, {"a//b"}, {"NUL.txt"}, {"dir/\u0001x"},
            {"dir/a", "dir/A"}, {"A/a", "a/b"}};
        int i = 0;
        for (String[] names : invalid) {
            try { HotUpdateFiles.extract(zip(names), new File(root, "zip" + i++)); throw new AssertionError(Arrays.toString(names)); }
            catch (IOException expected) { checks++; }
        }
        String[] many = new String[2001];
        for (int j=0; j<many.length; j++) many[j] = "file" + j;
        try { HotUpdateFiles.extract(zip(many), new File(root, "many")); throw new AssertionError("file limit"); }
        catch (IOException expected) { check("补丁文件过多".equals(expected.getMessage()), "reject 2001 ZIP entries"); }
        HotUpdateManager manager = new Fixture(root).start("2.2.3");
        try { manager.extractSafeZip(zip("index.html", "product.json"), new File(root, "bad-product")); throw new AssertionError("invalid product"); }
        catch (IOException expected) { checks++; }
        try { manager.extractSafeZip(zip("product.json"), new File(root, "missing-html")); throw new AssertionError("missing entry"); }
        catch (IOException expected) { checks++; }
        check(HotUpdateFiles.allowed("https://github.com/file") && !HotUpdateFiles.allowed("https://user@github.com/file")
            && !HotUpdateFiles.allowed("http://github.com/file") && !HotUpdateFiles.allowed("https://github.com.example/file"), "HTTPS allowlist");
        check(HotUpdateFiles.allowed("https://api.prts325.top/v1/manifest.json")
            && HotUpdateFiles.allowed("https://cdn.prts325.top/releases/ui.zip"), "prts325.top allowlist");
        check(HotUpdateFiles.allowed("https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/ui.zip")
            && !HotUpdateFiles.allowed("https://evil-bucket.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/ui.zip")
            && !HotUpdateFiles.allowed("http://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/hot-300-p4/ui.zip"),
            "exact Aliyun OSS host allowlist");
        check(HotUpdateFiles.buildCandidateUrls("https://api.prts325.top/v1/manifest.json?product=stronghold")
            .equals(Arrays.asList(
                "https://api.prts325.top/v1/manifest.json?product=stronghold",
                "https://api.arknightsprts.ggff.net/v1/manifest.json?product=stronghold"
            )), "api.prts325.top candidate fallback");
        check(HotUpdateFiles.buildCandidateUrls("https://cdn.arknightsprts.ggff.net/releases/ui.zip")
            .equals(Arrays.asList(
                "https://api.prts325.top/releases/ui.zip",
                "https://api.arknightsprts.ggff.net/releases/ui.zip",
                "https://cdn.arknightsprts.ggff.net/releases/ui.zip"
            )), "cdn candidate fallback");
    }
    private static final String API = "https://api.prts325.top/releases/test/";
    private static final String OSS = "https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/test/";
    private static final String LEGACY = "https://api.arknightsprts.ggff.net/releases/test/";

    private static void encodedSources(File root) throws Exception {
        String suffix = "ui%20patch%2Ffull.zip?path=a%2Fb&token=x%2By%3D&dup=1&dup=2#%20";
        String primary = API + suffix;
        List<String> urls = HotUpdateFiles.buildCandidateUrls(primary);
        check(urls.equals(Arrays.asList(primary, LEGACY + suffix)), "raw escapes preserved: " + urls);
        JSONObject ui = new JSONObject(PATCH1).put("url", primary).put("mirrorUrls", new JSONArray().put(OSS + suffix));
        JSONObject manifest = new JSONObject().put("schemaVersion", 1).put("product", "fixture").put("platform", "android").put("ui", ui);
        List<String> calls = new ArrayList<>();
        HotUpdateManager m = new HotUpdateManager(root, "fixture", "2.4.0", "https://api.prts325.top/v1/manifest.json", PEM,
            (raw, limit, progress, deadline) -> HotUpdateFiles.download(raw, limit, progress, deadline, url -> {
                calls.add(url.toString());
                throw new SocketTimeoutException("connect timed out");
            }), () -> {}, null, (url, limit) -> utf(manifest.toString()), null);
        m.checkForUpdates();
        check("available".equals(settled(m).getString("status")), "signed URL accepted");
        m.downloadAndStageUi();
        check("error".equals(settled(m).getString("status")) && calls.equals(Arrays.asList(primary, OSS + suffix, LEGACY + suffix)),
            "exhaust each encoded source exactly once: " + calls);
    }

    private static void pendingCrashCancelsData(File root) throws Exception {
        Fixture fixture = new Fixture(root);
        fixture.manifest.remove("data");
        HotUpdateManager m = fixture.start("2.4.0");
        stage(m);
        JSONObject data = new JSONObject(DATA).put("url", API + "data").put("mirrorUrls", new JSONArray().put(OSS + "data"));
        fixture.manifest.put("data", data);
        CountDownLatch reading = new CountDownLatch(1), interrupted = new CountDownLatch(1), finishOld = new CountDownLatch(1);
        CountDownLatch checking = new CountDownLatch(1), finishNew = new CountDownLatch(1);
        AtomicInteger manifests = new AtomicInteger();
        List<String> calls = Collections.synchronizedList(new ArrayList<>());
        Thread[] old = new Thread[1];
        HotUpdateManager.Fetch fetch = (url, limit, progress, deadline) -> {
            calls.add(url);
            if (url.equals(API + "data")) {
                old[0] = Thread.currentThread();
                reading.countDown();
                try { finishOld.await(5, TimeUnit.SECONDS); }
                catch (InterruptedException cancelled) {
                    interrupted.countDown();
                    // 网络层可能清除中断位后才返回。故意跨过下一代 start 和 busy 检查。
                    try { finishOld.await(5, TimeUnit.SECONDS); }
                    catch (InterruptedException repeated) { throw new AssertionError(repeated); }
                }
            }
            throw new IOException("reset");
        };
        m = new HotUpdateManager(root, "fixture", "2.4.0", "https://api.prts325.top/v1/manifest.json", PEM, fetch, () -> {}, null,
            (url, limit) -> {
                if (manifests.incrementAndGet() == 1) return utf(fixture.manifest.toString());
                checking.countDown();
                try { finishNew.await(5, TimeUnit.SECONDS); }
                catch (InterruptedException unexpected) { throw new AssertionError(unexpected); }
                return utf("{\"schemaVersion\":1,\"product\":\"fixture\",\"platform\":\"android\"}");
            }, null);
        try (InputStream in = m.openUiAsset("index.html", name -> { throw new AssertionError(name); })) {
            check(in.read() == 'u' && "pending".equals(state(m).getString("activeKind")), "first document activates pending");
        }
        try {
            m.checkForUpdates();
            check(reading.await(3, TimeUnit.SECONDS), "pending renderer is downloading signed data");
            m.handleRendererCrash();
            JSONObject rolled = state(m);
            check("idle".equals(rolled.getString("status")) && "renderer-gone".equals(rolled.getString("lastRollbackReason")),
                "renderer crash rolls back the pending slot");
            m.checkForUpdates(true);
            boolean restarted = checking.await(1, TimeUnit.SECONDS);
            finishOld.countDown();
            old[0].join(2000);
            check(restarted && interrupted.getCount() == 0 && !old[0].isAlive() && calls.equals(Collections.singletonList(API + "data")),
                "new check started=" + restarted + ", interrupted=" + (interrupted.getCount() == 0) + ", requests=" + calls);
            m.checkForUpdates();
            check(manifests.get() == 2 && "checking".equals(state(m).getString("status")), "old finally cannot unlock the new worker");
        } finally {
            finishOld.countDown();
            finishNew.countDown();
        }
        JSONObject done = settled(m);
        check(manifests.get() == 2 && "up-to-date".equals(done.getString("status")) && done.isNull("activeData")
            && !new File(root, "hot-update/data/2.4.0.json").exists(), "only new check may commit");
    }

    private static JSONObject mirrored(KeyPair pair, String product, String kind, byte[] bytes) throws Exception {
        return signed(pair, bytes, kind, "2.4.0-p6", product).put("url", API + kind)
            .put("mirrorUrls", new JSONArray(Arrays.asList(API + kind, OSS + kind, OSS + kind)));
    }

    private static void patchSources(File root, KeyPair pair, String pem, String product) throws Exception {
        Map<String,byte[]> files = new LinkedHashMap<>();
        files.put("index.html", utf("verified"));
        files.put("product.json", utf(new JSONObject().put("id", product).toString()));
        byte[] zip = archive(files);
        JSONObject manifest = new JSONObject().put("schemaVersion", 1).put("product", product).put("platform", "android")
            .put("ui", mirrored(pair, product, "ui", zip));
        for (String fault : Arrays.asList("ok", "403", "404", "500", "reset", "connect", "read", "short", "large", "hash", "range", "legacy")) {
            List<String> calls = new ArrayList<>();
            List<Reply> replies = new ArrayList<>();
            List<Integer> progressAtOpen = new ArrayList<>();
            List<Long> budgets = new ArrayList<>();
            HotUpdateManager[] owner = new HotUpdateManager[1];
            HotUpdateManager.Fetch fetch = (raw, limit, progress, deadline) -> {
                budgets.add(deadline - System.nanoTime());
                return HotUpdateFiles.download(raw, limit, progress, deadline, url -> {
                    String target = url.toString();
                    calls.add(target);
                    progressAtOpen.add(owner[0].snapshot(false).optInt("downloadProgress"));
                    if ("legacy".equals(fault) && !target.equals(LEGACY + "ui")) return new Reply(url, 403, null, 0, null, null);
                    Reply reply = new Reply(url, 200, zip, zip.length, null, null);
                    if (target.equals(API + "ui")) {
                        switch (fault) {
                            case "403": case "404": case "500": return new Reply(url, Integer.parseInt(fault), null, 0, null, null);
                            case "reset": throw new java.net.SocketException("Connection reset");
                            case "connect": throw new SocketTimeoutException("connect timed out");
                            case "read": return new Reply(url, 200, zip, zip.length, null, null) {
                                @Override public InputStream getInputStream() throws IOException { throw new SocketTimeoutException("read timed out"); }
                            };
                            case "short": return new Reply(url, 200, new byte[8], 8, null, null);
                            case "large": return new Reply(url, 200, null, zip.length + 1, null, null);
                            case "hash": return new Reply(url, 200, new byte[zip.length], zip.length, null, null);
                            case "range":
                                int start = replies.size() * 32;
                                reply = new Reply(url, start == 0 ? 200 : 206, new byte[32], zip.length - start,
                                    "bytes " + start + "-" + (zip.length - 1) + "/" + zip.length, null);
                                break;
                        }
                    }
                    replies.add(reply);
                    return reply;
                });
            };
            owner[0] = new HotUpdateManager(new File(root, fault), product, "2.4.0", "https://api.prts325.top/v1/manifest.json",
                pem, fetch, () -> {}, null, (url, limit) -> utf(manifest.toString()), null);
            stage(owner[0]);
            List<String> expected = new ArrayList<>(Collections.singletonList(API + "ui"));
            if ("range".equals(fault)) {
                expected.addAll(Arrays.asList(API + "ui", API + "ui"));
                check("bytes=32-".equals(replies.get(1).getRequestProperty("Range"))
                    && "bytes=64-".equals(replies.get(2).getRequestProperty("Range"))
                    && replies.get(3).getRequestProperty("Range") == null, "no Range across hosts");
                check(progressAtOpen.get(2) > 0 && progressAtOpen.get(3) == 0, "progress reset before OSS");
            }
            if (!"ok".equals(fault)) expected.add(OSS + "ui");
            if ("legacy".equals(fault)) expected.add(LEGACY + "ui");
            check(calls.equals(expected), product + " " + fault + " " + calls);
            for (long budget : budgets) check(budget > 55_000_000_000L && budget <= 60_000_000_000L, "independent source budget");
            check(owner[0].snapshot(false).getInt("downloadProgress") == 100, "correct payload fully staged");
        }
        byte[] data = utf("{\"announcement\":\"verified\"}");
        manifest.put("data", mirrored(pair, product, "data", data));
        manifest.getJSONObject("ui").put("delta", mirrored(pair, product, "ui-delta", utf("delta")));
        for (boolean cancel : new boolean[] { false, true }) {
            List<String> calls = new ArrayList<>();
            CountDownLatch downloading = new CountDownLatch(1);
            Thread[] worker = new Thread[1];
            HotUpdateManager.Fetch fetch = (raw, limit, progress, deadline) -> {
                calls.add(raw);
                if (raw.equals(API + "data")) return new byte[data.length];
                if (raw.equals(OSS + "data")) return data;
                if (raw.equals(API + "ui-delta") && cancel) {
                    worker[0] = Thread.currentThread();
                    progress.bytes(1);
                    downloading.countDown();
                    try { new CountDownLatch(1).await(5, TimeUnit.SECONDS); }
                    catch (InterruptedException cancelled) {
                        progress.bytes(limit);
                        throw new IOException("cancelled", cancelled);
                    }
                }
                if (raw.equals(OSS + "ui")) return zip;
                throw new IOException("HTTP 404");
            };
            HotUpdateManager m = new HotUpdateManager(new File(root, "delta-" + cancel), product, "2.4.0",
                "https://api.prts325.top/v1/manifest.json", pem, fetch, () -> {}, null, (url, limit) -> utf(manifest.toString()), null);
            m.checkForUpdates();
            check("verified".equals(settled(m).optString("announcement")), "bad data primary replaced by OSS");
            m.downloadAndStageUi();
            if (cancel) {
                check(downloading.await(3, TimeUnit.SECONDS) && state(m).getInt("downloadProgress") > 0, "delta started");
                m.rollbackToPrevious();
                worker[0].join(2000);
                check(!worker[0].isAlive() && state(m).getInt("downloadProgress") == 0, "late delta progress discarded");
            }
            JSONObject state = settled(m);
            List<String> expected = new ArrayList<>(Arrays.asList(API + "data", OSS + "data", API + "ui-delta"));
            if (!cancel) expected.addAll(Arrays.asList(OSS + "ui-delta", LEGACY + "ui-delta", API + "ui", OSS + "ui"));
            check(calls.equals(expected), product + " delta sequence " + calls);
            check((cancel ? "idle" : "ready-to-restart").equals(state.getString("status"))
                && state.isNull("stagedUiVersion") == cancel, "rollback stops both OSS and full fallback");
        }
    }

    private static void blockedDownload(File root) throws Exception {
        JSONObject ui = new JSONObject(PATCH1).put("url", API + "ui").put("mirrorUrls", new JSONArray().put(OSS + "ui"));
        JSONObject manifest = new JSONObject().put("schemaVersion", 1).put("product", "fixture").put("platform", "android").put("ui", ui);
        for (boolean cancel : new boolean[] {true, false}) {
            try (ServerSocket server = new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
                server.setSoTimeout(5000);
                List<String> calls = new ArrayList<>();
                CountDownLatch reading = new CountDownLatch(1);
                AtomicInteger ticks = new AtomicInteger();
                Thread[] reader = new Thread[1], waiter = new Thread[1];
                HotUpdateManager.Fetch fetch = (raw, limit, progress, deadline) -> {
                    calls.add(raw);
                    if (raw.equals(OSS + "ui")) return UI;
                    waiter[0] = Thread.currentThread();
                    return HotUpdateFiles.download(raw, limit, count -> {
                        ticks.incrementAndGet();
                        progress.bytes(count);
                        if (count > 0) reading.countDown();
                    }, cancel ? deadline : System.nanoTime() + TimeUnit.SECONDS.toNanos(1), url -> {
                        reader[0] = Thread.currentThread();
                        return (HttpURLConnection) new URL("http://127.0.0.1:" + server.getLocalPort() + "/ui").openConnection(java.net.Proxy.NO_PROXY);
                    });
                };
                HotUpdateManager m = new HotUpdateManager(new File(root, "blocking-" + cancel), "fixture", "2.4.0",
                    "https://api.prts325.top/v1/manifest.json", PEM, fetch, () -> {}, null, (url, limit) -> utf(manifest.toString()), null);
                m.checkForUpdates();
                check("available".equals(settled(m).getString("status")), "blocking fixture ready");
                m.downloadAndStageUi();
                try (Socket peer = server.accept()) {
                    peer.setSoTimeout(3000);
                    BufferedReader request = new BufferedReader(new InputStreamReader(peer.getInputStream(), StandardCharsets.US_ASCII));
                    while (!request.readLine().isEmpty()) { /* consume headers */ }
                    peer.getOutputStream().write(utf("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + UI.length + "\r\n\r\nx"));
                    check(reading.await(2, TimeUnit.SECONDS), "partial loopback response read");
                    long start = System.nanoTime();
                    if (cancel) m.rollbackToBuiltin();
                    JSONObject result = settled(m);
                    waiter[0].join(2000);
                    check(!waiter[0].isAlive(), "download worker exited");
                    check(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(3), "stop before socket timeout");
                    check((cancel ? "idle" : "ready-to-restart").equals(result.getString("status")), "cancel or timed fallback");
                    check(calls.equals(cancel ? Collections.singletonList(API + "ui") : Arrays.asList(API + "ui", OSS + "ui")),
                        "cancel must not request OSS; timeout must switch immediately");
                    // 取消已对调用者生效，再放出迟到字节，旧源不得回灌进度。
                    if (cancel) peer.getOutputStream().write(utf("late"));
                    check(request.read() == -1 && ticks.get() == 1, "old stream closed without publishing late bytes");
                    reader[0].join(2000);
                    check(!reader[0].isAlive(), "cancelled or timed-out HTTP reader exited");
                }
            }
        }
    }

    private static void blockedManifest(File root) throws Exception {
        try (ServerSocket server = new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(5000);
            List<String> calls = new ArrayList<>();
            Thread[] reader = new Thread[1];
            long[] started = new long[1];
            HotUpdateManager m = new HotUpdateManager(root, "fixture", "2.4.0", "https://api.prts325.top/v1/manifest.json",
                PEM, HotUpdateFiles::download, () -> {}, null, (url, limit) -> {
                    calls.add(url);
                    if (calls.size() == 2) return utf("{\"schemaVersion\":1,\"product\":\"fixture\",\"platform\":\"android\"}");
                    started[0] = System.nanoTime();
                    return HotUpdateFiles.downloadManifest(url, limit, remote -> {
                        reader[0] = Thread.currentThread();
                        return (HttpURLConnection) new URL("http://127.0.0.1:" + server.getLocalPort() + "/manifest").openConnection(java.net.Proxy.NO_PROXY);
                    });
                }, null);
            m.checkForUpdates();
            try (Socket peer = server.accept()) {
                peer.setSoTimeout(3000);
                BufferedReader request = new BufferedReader(new InputStreamReader(peer.getInputStream(), StandardCharsets.US_ASCII));
                while (!request.readLine().isEmpty()) { /* consume headers */ }
                // 首字节消耗部分时间，不能再给阻塞读完整 3500 ms 后才换源。
                Thread.sleep(1400);
                peer.getOutputStream().write(utf("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 10\r\n\r\n{"));
                JSONObject result = settled(m);
                long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started[0]);
                check(ms >= 3200 && ms < 4500 && calls.size() == 2 && calls.get(1).contains("/manifests/")
                    && "up-to-date".equals(result.getString("status")), "manifest deadline then OSS, ms=" + ms);
                reader[0].join(3000);
                check(!reader[0].isAlive() && request.read() == -1, "manifest socket timeout retires the HTTP reader");
            }
        }
    }

    private static void mirrorUrlsFallbackAndValidation(File root) throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String pem = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(pair.getPublic().getEncoded()) + "\n-----END PUBLIC KEY-----";
        for (String product : Arrays.asList("stronghold", "telemetry")) patchSources(new File(root, product), pair, pem, product);
        String ossMirror = OSS + "ui";
        Object[] badMirrors = new Object[] {
            new JSONArray(Collections.singletonList("https://evil-bucket.oss-cn-hangzhou.aliyuncs.com/ui.zip")),
            ossMirror,
            new JSONArray(),
            new JSONArray(Arrays.asList(ossMirror, ossMirror, ossMirror, ossMirror, ossMirror)),
            new JSONArray(Collections.singletonList(123)),
        };
        for (int idx = 0; idx < badMirrors.length; idx++) {
            JSONObject invalidManifest = new JSONObject()
                .put("schemaVersion", 1).put("product", "fixture").put("platform", "android")
                .put("ui", new JSONObject(PATCH1).put("mirrorUrls", badMirrors[idx]));
            HotUpdateManager invalidMgr = new HotUpdateManager(new File(root, "mirror-bad-" + idx), "fixture", "2.4.0",
                "https://api.prts325.top/v1/manifest.json", PEM,
                (url, limit, progress, deadline) -> utf(invalidManifest.toString()), () -> {});
            invalidMgr.checkForUpdates();
            check(settled(invalidMgr).isNull("availableUi"), "invalid mirrorUrls rejected #" + idx);
        }
    }

    private static class Reply extends HttpURLConnection {
        final int status;
        final byte[] body;
        final int length;
        final String range, encoding;
        Reply(URL url, int status, byte[] body, int length, String range, String encoding) {
            super(url); this.status = status; this.body = body; this.length = length; this.range = range; this.encoding = encoding;
        }
        public int getResponseCode() { return status; }
        public long getContentLengthLong() { return length; }
        public String getHeaderField(String name) { return name.equalsIgnoreCase("Content-Range") ? range : null; }
        public String getContentEncoding() { return encoding; }
        public InputStream getInputStream() throws IOException { return new ByteArrayInputStream(body); }
        public void disconnect() {}
        public boolean usingProxy() { return false; }
        public void connect() {}
    }
    private static void rangeAndGzip() throws Exception {
        byte[] zip = new byte[81920]; new Random(7).nextBytes(zip);
        for (String behavior : Arrays.asList("206", "200", "wrong", "limit")) {
            List<Reply> calls = new ArrayList<>();
            try {
                byte[] result = HotUpdateFiles.downloadCandidate("https://github.com/delta.zip", zip.length, null,
                    System.nanoTime() + 3_000_000_000L, false, url -> {
                        int attempt = calls.size(), offset = attempt * 100;
                        Reply response;
                        if (attempt == 0) response = new Reply(url, 200, Arrays.copyOf(zip, 100), zip.length, null, null);
                        else if (behavior.equals("200")) response = new Reply(url, 200, zip, zip.length, null, null);
                        else {
                            byte[] rest = Arrays.copyOfRange(zip, offset, behavior.equals("limit") ? offset + 100 : zip.length);
                            String range = "bytes " + (behavior.equals("wrong") ? offset + 1 : offset) + "-81919/81920";
                            response = new Reply(url, 206, rest, zip.length - offset, range, null);
                        }
                        calls.add(response); return response;
                    });
                check(Arrays.equals(result, zip) && (behavior.equals("200") || behavior.equals("206")), "resume or restart exact bytes");
            } catch (IOException expected) {
                check(behavior.equals("wrong") || behavior.equals("limit"), "invalid range or exhausted retries rejected");
            }
            check(calls.size() == (behavior.equals("limit") ? 3 : 2), "at most two range resumes");
            check(calls.get(0).getRequestProperty("Range") == null && "bytes=100-".equals(calls.get(1).getRequestProperty("Range")),
                "80 KiB patch resumes at actual offset");
            for (Reply r : calls) check("identity".equals(r.getRequestProperty("Accept-Encoding")), "patch identity encoding");
        }
        ByteArrayOutputStream compressed = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(compressed)) { gzip.write(new byte[4096]); }
        for (int limit : Arrays.asList(4096, 1024)) {
            Reply r = new Reply(new URL("https://github.com/manifest"), 200, compressed.toByteArray(), compressed.size(), null, "gzip");
            try {
                byte[] result = HotUpdateFiles.downloadCandidate(r.getURL().toString(), limit, null,
                    System.nanoTime() + 3_000_000_000L, true, url -> r);
                check(result.length == 4096 && limit == 4096, "manifest gzip decoded");
            } catch (HotUpdateFiles.NonRetryableException tooLarge) { check(limit == 1024, "gzip expansion capped"); }
            check("gzip".equals(r.getRequestProperty("Accept-Encoding")) && r.getRequestProperty("Range") == null, "gzip manifest never ranged");
        }
    }
    private static JSONObject signed(KeyPair pair, byte[] bytes, String kind, String version) throws Exception {
        return signed(pair, bytes, kind, version, "fixture");
    }
    private static JSONObject signed(KeyPair pair, byte[] bytes, String kind, String version, String product) throws Exception {
        String hash = String.format(Locale.ROOT, "%064x", new java.math.BigInteger(1, MessageDigest.getInstance("SHA-256").digest(bytes)));
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(pair.getPrivate());
        signer.update(utf(String.join("\n", "prts-hot-update-v1", kind, product, version, "2.4.0", hash, String.valueOf(bytes.length))));
        return new JSONObject().put("kind", kind).put("version", version).put("minNativeVersion", "2.4.0").put("product", product)
            .put("url", "https://github.com/" + kind).put("size", bytes.length).put("sha256", hash)
            .put("signature", Base64.getEncoder().encodeToString(signer.sign()));
    }
    private static byte[] archive(Map<String,byte[]> files) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(out)) {
            for (Map.Entry<String,byte[]> entry : files.entrySet()) {
                zip.putNextEntry(new ZipEntry(entry.getKey()));
                zip.write(entry.getValue()); zip.closeEntry();
            }
        }
        return out.toByteArray();
    }
    private static void largeSlotAndLazyVerification(File root) throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String pem = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(pair.getPublic().getEncoded()) + "\n-----END PUBLIC KEY-----";
        Map<String,byte[]> files = new LinkedHashMap<>();
        files.put("index.html", utf("updated"));
        files.put("product.json", utf("{\"id\":\"fixture\"}"));
        for (int i = 0; i < 518; i++) files.put("file" + i, utf("x"));
        byte[] zip = archive(files);
        Fixture f = new Fixture(root);
        f.manifest.put("ui", signed(pair, zip, "ui", "2.4.0-p1")).remove("data");
        HotUpdateManager manager = new HotUpdateManager(root, "fixture", "2.4.0",
            "https://api.prts325.top/v1/manifest.json", pem,
            (url, limit, progress, deadline) -> url.endsWith("/ui") ? zip : utf(f.manifest.toString()), () -> {});
        stage(manager);
        HotUpdateManager boot = f.start("2.4.0");
        try (InputStream in = boot.openUiAsset("index.html", n -> { throw new AssertionError(n); })) {
            check(in.read() == 'u' && boot.currentSlot().list().length == 520, "signed 520-file tree boots");
        }
        boot.confirmHealthy(boot.currentSlot());
        f.manifest.put("ui", new JSONObject(PATCH2));
        stage(boot);
        File stateFile = new File(root, "hot-update/state.json");
        JSONObject saved = new JSONObject(new String(Files.readAllBytes(stateFile.toPath()), StandardCharsets.UTF_8));
        File slots = new File(root, "hot-update/slots");
        File pending = new File(slots, saved.getJSONObject("pendingUi").getString("slotDir"));
        Files.write(new File(pending, "extra").toPath(), utf("unexpected"));
        File previous = new File(slots, "ui-2.4.0-p0-old");
        HotUpdateFiles.extract(UI, previous);
        saved.put("previousUi", new JSONObject().put("slotDir", previous.getName()).put("version", "2.4.0-p0")
            .put("nativeVersion", "2.4.0").put("treeSha256", "invalid"));
        Files.write(stateFile.toPath(), utf(saved.toString()));

        HotUpdateManager home = f.start("2.4.0");
        check("2.4.0-p1".equals(state(home).getString("uiVersion")) && pending.exists() && previous.exists(),
            "native startup verifies only the selected stable tree");
        try (InputStream in = home.openUiAsset("index.html", n -> { throw new AssertionError(n); })) {
            check(in.read() == 'u' && state(home).isNull("stagedUiVersion") && !pending.exists()
                && "2.4.0-p1".equals(state(home).getString("uiVersion")), "first document rejects corrupt pending tree");
        }
        home.rollbackToPrevious();
        check("builtin".equals(state(home).getString("activeKind")), "rollback rejects corrupt previous tree");
    }

    private static void deltaAndManifest(File root) throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String pem = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(pair.getPublic().getEncoded()) + "\n-----END PUBLIC KEY-----";
        JSONObject metadata = new JSONObject().put("android", new JSONObject().put("builtinBuildId", "buildA")
            .put("builtinMinUiByNative", new JSONObject().put("2.4.0", "2.4.0-p1")));
        byte[] asset = utf("shared asset");
        String hash = String.format("%064x", new java.math.BigInteger(1, MessageDigest.getInstance("SHA-256").digest(asset)));
        for (String fault : Arrays.asList("", "hash", "traversal", "duplicate", "size", "missing")) {
            File base = new File(root, "case-" + fault);
            Map<String,byte[]> core = new LinkedHashMap<>();
            core.put("index.html", utf("delta")); core.put("product.json", utf("{\"id\":\"fixture\"}"));
            JSONArray reuse = new JSONArray();
            for (String name : Arrays.asList("active", "previous", "builtin")) {
                JSONObject item = new JSONObject().put("path", name).put("size", asset.length).put("sha256", hash);
                if (name.equals("builtin")) {
                    if (fault.equals("hash")) item.put("sha256", hash.replaceFirst(".", hash.startsWith("0") ? "1" : "0"));
                    if (fault.equals("traversal")) item.put("path", "../asset");
                    if (fault.equals("duplicate")) item.put("path", "ACTIVE");
                    if (fault.equals("size")) item.put("size", HotUpdateFiles.LIMIT);
                    if (fault.equals("missing")) item.put("path", "absent");
                }
                reuse.put(item);
            }
            Map<String,byte[]> changed = new LinkedHashMap<>(core);
            changed.put("__prts_delta_manifest__.json", utf(new JSONObject().put("product", "fixture").put("schemaVersion", 1)
                .put("reuseFiles", reuse).toString()));
            byte[] delta = archive(changed);
            for (String name : Arrays.asList("active", "previous", "builtin")) core.put(name, asset);
            byte[] full = archive(core);
            JSONObject saved = new JSONObject();
            for (String slot : Arrays.asList("active", "previous")) {
                String version = slot.equals("active") ? "2.4.0-p3" : "2.4.0-p2";
                String dirName = "ui-" + version + "-test";
                File dir = new File(base, "hot-update/slots/" + dirName);
                dir.mkdirs();
                for (String name : Arrays.asList("index.html", "product.json", slot)) Files.write(new File(dir, name).toPath(), core.get(name));
                saved.put(slot + "Ui", new JSONObject().put("nativeVersion", "2.4.0").put("version", version).put("slotDir", dirName).put("builtinBuildId", "buildA"));
            }
            Files.write(new File(base, "hot-update/state.json").toPath(), utf(saved.toString()));
            JSONObject ui = signed(pair, full, "ui", "2.4.0-p4").put("delta", signed(pair, delta, "ui-delta", "2.4.0-p4"));
            JSONObject manifest = new JSONObject().put("schemaVersion", 1).put("product", "fixture").put("platform", "android")
                .put("ui", JSONObject.NULL).put("uiByNative", new JSONObject().put("2.4.0", ui));
            List<String> stages = new ArrayList<>(), urls = new ArrayList<>();
            HotUpdateManager.Assets assets = name -> {
                if (name.equals("product.json")) return new ByteArrayInputStream(utf(metadata.toString()));
                if (name.equals("builtin")) return new ByteArrayInputStream(asset);
                throw new FileNotFoundException(name);
            };
            HotUpdateManager.ManifestFetch fetchManifest = (url, limit) -> {
                urls.add(url);
                if (url.startsWith("https://api.prts325.top") || (url.contains("/manifests/") && fault.equals("missing"))) throw new IOException("HTTP 403");
                return utf(manifest.toString());
            };
            HotUpdateManager.Fetch fetch = (url, limit, progress, deadline) -> {
                stages.add(url); return url.endsWith("ui-delta") ? delta : full;
            };
            String api = "https://api.prts325.top/v1/manifest.json";
            HotUpdateManager m = new HotUpdateManager(base, "fixture", "2.4.0", api, pem, fetch, () -> {}, assets, fetchManifest, null);
            stage(m);
            check(urls.get(1).endsWith("/manifests/fixture-android-stable.json"), "OSS is second manifest source");
            if (fault.equals("missing")) check(urls.get(2).startsWith("https://api.arknightsprts.ggff.net"), "legacy API follows OSS failure");
            check(stages.size() == (fault.isEmpty() ? 1 : 2) && stages.get(0).endsWith("ui-delta"), "delta or full fallback " + fault);
            m.applyPendingAndReload(); m.confirmHealthy();
            for (String name : Arrays.asList("active", "previous", "builtin"))
                check(Arrays.equals(asset, Files.readAllBytes(new File(m.currentSlot(), name).toPath())), "assembled slot contains " + name);
            check(!new File(m.currentSlot(), "__prts_delta_manifest__.json").exists(), "internal manifest removed");
            metadata.getJSONObject("android").put("builtinBuildId", "buildB").getJSONObject("builtinMinUiByNative").put("2.4.0", "2.4.0-p4");
            HotUpdateManager rebuilt = new HotUpdateManager(base, "fixture", "2.4.0", api, pem, fetch, () -> {}, assets, fetchManifest, null);
            rebuilt.checkForUpdates();
            check("builtin".equals(state(rebuilt).getString("activeKind")) && settled(rebuilt).isNull("availableUi"), "rebuild clears old slots and applies floor");
            metadata.getJSONObject("android").put("builtinBuildId", "buildA").getJSONObject("builtinMinUiByNative").put("2.4.0", "2.4.0-p1");
        }
    }

    private static void activeSelfProtection(File root) throws Exception {
        // 1. 准备 activeUi = 2.4.0-p2, previousUi = 2.4.0-p1
        File dir1 = new File(root, "consecutive");
        Fixture f = new Fixture(dir1);
        HotUpdateManager m = f.start("2.4.0");
        stage(m);
        m.applyPendingAndReload();
        m.confirmHealthy(m.currentSlot());
        f.manifest.put("ui", new JSONObject(PATCH2));
        stage(m);
        m.applyPendingAndReload();
        m.confirmHealthy(m.currentSlot());
        check("stable".equals(state(m).getString("activeKind")) && "2.4.0-p2".equals(state(m).getString("uiVersion"))
            && "2.4.0-p1".equals(state(m).getString("previousUiVersion")), "setup active p2 + previous p1");

        // 2. 防误回滚：仅打开原生首页（构造 HotUpdateManager 但不打开 WebView 加载 index.html）连续 5 次绝不回滚
        for (int i = 0; i < 5; i++) {
            HotUpdateManager homeOnly = f.start("2.4.0");
            JSONObject s = state(homeOnly);
            check("stable".equals(s.getString("activeKind")) && "2.4.0-p2".equals(s.getString("uiVersion")),
                "native home-only startup must not increment active failures #" + i);
        }

        // 3. 防误回滚：偶发 2 次未确认启动后第 3 次成功 confirmHealthy 重置计数；已确认后的运行时崩溃不误回滚；过期 documentSlot 不得清除失败计数
        for (int i = 0; i < 2; i++) {
            HotUpdateManager unconfirmed = f.start("2.4.0");
            try (InputStream in = unconfirmed.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
                check(in.read() == 'u', "unconfirmed boot still serves active slot #" + i);
            }
        }
        HotUpdateManager healthyBoot = f.start("2.4.0");
        try (InputStream in = healthyBoot.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
            check(in.read() == 'u', "third boot still tries active slot");
        }
        healthyBoot.confirmHealthy(null);
        // 过期/空 documentSlot 不能清除失败计数，也不能标记已确认；用正确 currentSlot 才重置
        healthyBoot.confirmHealthy(healthyBoot.currentSlot());
        healthyBoot.handleRendererCrash();
        check("stable".equals(state(healthyBoot).getString("activeKind")) && "2.4.0-p2".equals(state(healthyBoot).getString("uiVersion")),
            "runtime crash after confirmHealthy must not roll back");

        // 4. 连续 3 次 WebView 启动失败（均未 confirmHealthy），第 4 次冷启动自动回滚至 previousUi (2.4.0-p1)
        for (int i = 0; i < 3; i++) {
            HotUpdateManager failBoot = f.start("2.4.0");
            try (InputStream in = failBoot.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
                check(in.read() == 'u', "consecutive failed boot #" + i);
            }
        }
        HotUpdateManager rolledPrev = f.start("2.4.0");
        JSONObject rolledPrevState = state(rolledPrev);
        check("stable".equals(rolledPrevState.getString("activeKind"))
            && "2.4.0-p1".equals(rolledPrevState.getString("uiVersion"))
            && rolledPrevState.isNull("previousUiVersion")
            && "active-startup-failure-limit".equals(rolledPrevState.getString("lastRollbackReason")),
            "active rollback to previousUi after 3 consecutive failures");

        // 5. 若回退后的 previousUi (2.4.0-p1) 也连续 3 次启动失败，继续兜底回滚到 builtin
        for (int i = 0; i < 3; i++) {
            HotUpdateManager failPrev = f.start("2.4.0");
            try (InputStream in = failPrev.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
                check(in.read() == 'u', "cascading failed boot #" + i);
            }
        }
        HotUpdateManager rolledBuiltin = f.start("2.4.0");
        JSONObject rolledBuiltinState = state(rolledBuiltin);
        check("builtin".equals(rolledBuiltinState.getString("activeKind"))
            && "2.4.0".equals(rolledBuiltinState.getString("uiVersion"))
            && "active-startup-failure-limit".equals(rolledBuiltinState.getString("lastRollbackReason")),
            "cascading active rollback to builtin when no previousUi remains");

        // 6. 同进程内未确认的 activeUi 连续 3 次渲染进程崩溃立即回滚至 previousUi 并触发 reload
        File dir2 = new File(root, "crash-loop");
        Fixture f2 = new Fixture(dir2);
        HotUpdateManager m2 = f2.start("2.4.0");
        stage(m2);
        m2.applyPendingAndReload();
        m2.confirmHealthy(m2.currentSlot());
        f2.manifest.put("ui", new JSONObject(PATCH2));
        stage(m2);
        m2.applyPendingAndReload();
        m2.confirmHealthy(m2.currentSlot());
        int reloadsBefore = f2.reloads;
        HotUpdateManager crashMgr = f2.start("2.4.0");
        for (int i = 0; i < 2; i++) {
            try (InputStream in = crashMgr.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
                check(in.read() == 'u', "crash attempt #" + i);
            }
            crashMgr.handleRendererCrash();
            check("stable".equals(state(crashMgr).getString("activeKind")) && "2.4.0-p2".equals(state(crashMgr).getString("uiVersion")),
                "first two crashes do not roll back yet #" + i);
        }
        try (InputStream in = crashMgr.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
            check(in.read() == 'u', "third crash attempt");
        }
        crashMgr.handleRendererCrash();
        JSONObject crashedState = state(crashMgr);
        check("stable".equals(crashedState.getString("activeKind"))
            && "2.4.0-p1".equals(crashedState.getString("uiVersion"))
            && "active-renderer-gone".equals(crashedState.getString("lastRollbackReason"))
            && f2.reloads == reloadsBefore + 1,
            "third consecutive unconfirmed renderer crash rolls back activeUi to previousUi");

        // 7. 运行时磁盘损坏（activeUi/index.html 丢失）在下次加载 index.html 时自动回退到有效 previousUi
        File dir3 = new File(root, "corrupt-slot");
        Fixture f3 = new Fixture(dir3);
        HotUpdateManager m3 = f3.start("2.4.0");
        stage(m3);
        m3.applyPendingAndReload();
        m3.confirmHealthy(m3.currentSlot());
        f3.manifest.put("ui", new JSONObject(PATCH2));
        stage(m3);
        m3.applyPendingAndReload();
        m3.confirmHealthy(m3.currentSlot());
        CountDownLatch fetching = new CountDownLatch(1);
        Thread[] checking = new Thread[1];
        AtomicInteger requests = new AtomicInteger();
        HotUpdateManager corruptMgr = new HotUpdateManager(dir3, "fixture", "2.4.0", "https://api.prts325.top/v1/manifest.json",
            PEM, HotUpdateFiles::download, () -> { throw new AssertionError("already opening first document"); }, null, (url, limit) -> {
                requests.incrementAndGet();
                checking[0] = Thread.currentThread();
                fetching.countDown();
                try { new CountDownLatch(1).await(5, TimeUnit.SECONDS); }
                catch (InterruptedException cancelled) { throw new IOException("cancelled", cancelled); }
                throw new IOException("timeout");
            }, null);
        corruptMgr.checkForUpdates();
        check(fetching.await(3, TimeUnit.SECONDS), "manifest check in progress before first document");
        check(new File(corruptMgr.currentSlot(), "index.html").delete(), "simulate active slot corruption");
        try (InputStream in = corruptMgr.openUiAsset("index.html", n -> new ByteArrayInputStream(utf("builtin")))) {
            check(in.read() == 'u', "corrupt activeUi falls back to previousUi and serves its index.html");
        }
        checking[0].join(2000);
        JSONObject corruptState = state(corruptMgr);
        check(!checking[0].isAlive() && requests.get() == 1 && "idle".equals(corruptState.getString("status")),
            "first document rollback cancels the manifest check without retry");
        check("stable".equals(corruptState.getString("activeKind"))
            && "2.4.0-p1".equals(corruptState.getString("uiVersion"))
            && "active-slot-invalid".equals(corruptState.getString("lastRollbackReason")),
            "corrupt active slot recovers to previousUi");

        // 8. 无签名配置（空公钥/缺失签名）和被篡改的 minNativeVersion 槽位必须严格拒绝
        try {
            new HotUpdateManager(new File(root, "bad-pem"), "fixture", "2.4.0",
                "https://api.prts325.top/v1/manifest.json", "", (u, l, p, deadline) -> new byte[0], () -> {});
            throw new AssertionError("empty PEM must be rejected");
        } catch (IllegalArgumentException expected) { checks++; }

        File dir4 = new File(root, "unsigned-and-min-native");
        Fixture f4 = new Fixture(dir4);
        f4.manifest.getJSONObject("ui").remove("signature");
        HotUpdateManager unsignedMgr = f4.start("2.4.0");
        unsignedMgr.checkForUpdates();
        check(settled(unsignedMgr).isNull("availableUi"), "unsigned ui entry rejected");

        // 篡改 state.json 中的 minNativeVersion > 当前 nativeVersion 时，槽位必须被丢弃
        File badSlotDir = new File(dir4, "hot-update/slots/ui-2.4.0-p1-tampered");
        badSlotDir.mkdirs();
        Files.write(new File(badSlotDir, "index.html").toPath(), utf("tampered"));
        Files.write(new File(badSlotDir, "product.json").toPath(), utf("{\"id\":\"fixture\"}"));
        JSONObject tamperedState = new JSONObject().put("activeUi", new JSONObject()
            .put("version", "2.4.0-p1").put("nativeVersion", "2.4.0")
            .put("minNativeVersion", "2.5.0").put("slotDir", badSlotDir.getName()).put("failures", 0));
        Files.write(new File(dir4, "hot-update/state.json").toPath(), utf(tamperedState.toString()));
        HotUpdateManager tamperedMgr = f4.start("2.4.0");
        check("builtin".equals(state(tamperedMgr).getString("activeKind")), "slot with minNativeVersion > nativeVersion rejected");

        // 9. 首源返回错误平台清单且后续备用源失败时，绝不可继续采信未通过校验的首源清单
        File dir5 = new File(root, "wrong-platform-fallback-fail");
        JSONObject wrongManifest = new JSONObject()
            .put("schemaVersion", 1).put("product", "fixture").put("platform", "windows")
            .put("ui", new JSONObject(PATCH1));
        HotUpdateManager.ManifestFetch wrongThenFail = (url, limit) -> {
            if (url.startsWith("https://api.prts325.top")) return utf(wrongManifest.toString());
            throw new IOException("fallback down");
        };
        HotUpdateManager wrongMgr = new HotUpdateManager(dir5, "fixture", "2.4.0",
            "https://api.prts325.top/v1/manifest.json", PEM, (u, l, p, deadline) -> new byte[0], () -> {}, null, wrongThenFail, null);
        wrongMgr.checkForUpdates();
        JSONObject wrongState = settled(wrongMgr);
        check("error".equals(wrongState.getString("status")) && wrongState.isNull("availableUi"),
            "mismatched manifest must not leak when fallback sources fail");
    }

    public static void main(String[] args) throws Exception {
        File root = Files.createTempDirectory("hot-update-tests-").toFile();
        try {
            signatures();
            disabledUpdates(new File(root, "disabled-updates"));
            terminalHandoff(new File(root, "handoff"));
            encodedSources(new File(root, "encoded"));
            pendingCrashCancelsData(new File(root, "pending-crash"));
            rangeAndGzip();
            largeSlotAndLazyVerification(new File(root, "large-slot"));
            deltaAndManifest(new File(root, "delta"));
            bridgeCheckModes(new File(root, "bridge-checks"));
            explicitNullManifestFields(new File(root, "explicit-null"));
            mirrorUrlsFallbackAndValidation(new File(root, "mirrors"));
            blockedDownload(new File(root, "blocking"));
            blockedManifest(new File(root, "manifest-timeout"));
            check(HotUpdateManager.compareVersions("2.4.0", "2.2.3") > 0 && HotUpdateManager.compareVersions("2.2.3", "2.2.0") > 0, "rollout ordering");
            check(HotUpdateManager.compareVersions("2.4.0-p10", "2.4.0-p2") > 0 && HotUpdateManager.compareVersions("2.4.0-p0", "2.4.0") > 0, "patch ordering");
            activeSelfProtection(new File(root, "active-self-protection"));
            watchdog(new File(root, "watchdog"));
            slots(new File(root, "ab"));
            archives(root);
            System.out.println("HotUpdateManager: " + checks + " checks passed");
        } finally { HotUpdateFiles.removeSlot(root); }
    }
}
