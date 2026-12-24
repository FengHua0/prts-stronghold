package com.prts.stronghold.mobile;

import com.sun.net.httpserver.HttpServer;
import java.io.File;
import java.io.IOException;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

public final class NativeApkTest {
    private static void require(boolean condition) { if (!condition) throw new AssertionError(); }
    private static void await(BooleanSupplier done) throws Exception {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!done.getAsBoolean() && System.nanoTime() < end) Thread.sleep(5);
        require(done.getAsBoolean());
    }
    private static void identity(String pkg, String version, long code, String signer, String history) throws IOException {
        NativeApk.checkIdentity("app", "2.1.0", 9, Collections.singleton("old"),
            pkg, version, code, Collections.singleton(signer), Collections.singleton(history));
    }
    public static void main(String[] args) throws Exception {
        identity("app","2.1.0",10,"new","old");
        for (String fault : new String[]{"package","version","code","signature"}) {
            try {
                identity("package".equals(fault) ? "other" : "app", "version".equals(fault) ? "2.0.0" : "2.1.0",
                    "code".equals(fault) ? 9 : 10,"signature".equals(fault) ? "new" : "old","unrelated");
                throw new AssertionError(fault);
            } catch (NativeApk.Invalid expected) { require(expected.getMessage().contains("签名") == fault.equals("signature")); }
        }
        for (String product : new String[]{"stronghold","telemetry"}) {
            exercise(product);
            targets(product, true);
            targets(product, false);
        }
        System.out.println("PASS NativeApkTest: Full/Lite HTTP, cancellation, ownership, integrity, identity, permission and restore");
    }
    private static void targets(String product, boolean ahead) throws Exception {
        File dir = Files.createTempDirectory("apk-targets").toFile().getCanonicalFile();
        String bytes = "unit test package";
        String hash = String.format(Locale.ROOT,"%064x",new BigInteger(1,
            MessageDigest.getInstance("SHA-256").digest(bytes.getBytes(StandardCharsets.UTF_8))));
        String name = "PRTS-Stronghold-" + ("stronghold".equals(product) ? "Full" : "Lite") + "-2.1.0-Android.apk";
        String route = "/releases/v2.1.0/" + name;
        JSONObject entry = new JSONObject().put("version","2.1.0").put("size",17).put("sha256",hash)
            .put("downloadUrl","https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v2.1.0/"+name);
        JSONObject manifest = new JSONObject().put("schemaVersion",1).put("product",product)
            .put("platform","android").put("channel","stable").put("native",entry);
        JSONObject data = new JSONObject().put("version_name",ahead ? "2.2.0" : "2.1.0").put("url","https://cdn.example/ticket")
            .put("filesize",ahead ? 21 : 17).put("sha256",String.format("%064x",1));
        String latest = new JSONObject().put("code",0).put("data",data).toString();
        JSONObject config = new JSONObject().put("android",new JSONObject().put("rid","test"));
        AtomicInteger tickets = new AtomicInteger(), downloads = new AtomicInteger(), installs = new AtomicInteger();
        MirrorChyanClient.Secret secret = new MirrorChyanClient.Secret() {
            public String get() { return "test-only"; }
            public void set(String value) { throw new AssertionError(); }
        };
        MirrorChyanClient.Transport transport = url -> {
            if (url.getHost().equals("mirrorchyan.com")) return new MirrorChyanClientTest.Reply(url,200,latest);
            if (url.getPath().equals("/ticket")) {
                tickets.incrementAndGet();
                return new MirrorChyanClientTest.Reply(url,403,"{\"code\":7003}");
            }
            require(url.toString().equals("https://api.prts325.top"+route));
            downloads.incrementAndGet();
            return new MirrorChyanClientTest.Reply(url,200,bytes);
        };
        NativeApk.Verify verify = (file,version) -> require(file.length() == 17 && version.equals("2.1.0"));
        try {
            MirrorChyanClient client = new MirrorChyanClient(()->config,secret,transport,dir,product,"2.0.0","https://mirrorchyan.com",false,verify);
            HotUpdateManager manager = new HotUpdateManager(dir,product,"2.0.0","https://api.prts325.top/manifest",
                HotUpdateManager.PUBLIC_KEY_PEM,(url,limit,progress,deadline)->manifest.toString().getBytes(StandardCharsets.UTF_8),()->{});
            manager.bindMirror(client);
            manager.checkForUpdates(true);
            await(()->!"checking".equals(manager.snapshot(false).optString("status")));
            JSONObject checked = manager.snapshot(false);
            require(checked.getJSONObject("nativeUpdate").getString("version").equals(ahead ? "2.2.0" : "2.1.0"));
            require(checked.getJSONObject("mirrorchyan").getBoolean("canDownload") == ahead);
            require(manager.githubReleases().endsWith("/releases/tag/v2.1.0"));
            manager.downloadNative(false);
            await(()->!client.active());
            JSONObject failed = manager.snapshot(false);
            if (ahead) require(failed.getJSONObject("nativeTransfer").getInt("errorCode") == 7003);
            else require(failed.getJSONObject("mirrorchyan").getString("error").contains("SHA-256 与正式清单冲突"));
            require(tickets.get() == (ahead ? 1 : 0));
            require(failed.getBoolean("githubRelayAvailable") && failed.getString("githubRelayVersion").equals("2.1.0"));
            manager.downloadNative(true);
            await(()->!client.active());
            JSONObject task = manager.snapshot(false).getJSONObject("nativeTransfer");
            require(task.getString("source").equals("github") && task.getString("version").equals("2.1.0"));
            require(task.getString("status").equals("ready") && task.getLong("totalBytes") == 17);
            File metaFile = new File(dir,".staged-meta.json");
            JSONObject meta = new JSONObject(new String(Files.readAllBytes(metaFile.toPath()),StandardCharsets.UTF_8));
            require(meta.getLong("expectedSize") == 17);
            MirrorChyanClient restored = new MirrorChyanClient(()->config,secret,transport,dir,product,"2.0.0","https://mirrorchyan.com",false,verify);
            manager.bindMirror(restored);
            restored.install(entry, file -> { installs.incrementAndGet(); return false; });
            await(()->!restored.active());
            require(installs.get() == 1);
            entry.put("size",18);
            manager.checkForUpdates(true);
            await(()->!"checking".equals(manager.snapshot(false).optString("status")));
            JSONObject invalid = manager.snapshot(false).optJSONObject("nativeTransfer");
            require(invalid == null || !"ready".equals(invalid.optString("status")));
            require(restored.stagedFile() == null && !metaFile.exists());
            restored.install(entry,file -> { installs.incrementAndGet(); return false; });
            require(installs.get() == 1 && !restored.active() && downloads.get() == 1);
            Files.write(metaFile.toPath(),meta.put("expectedSize",18).toString().getBytes(StandardCharsets.UTF_8));
            MirrorChyanClient corrupt = new MirrorChyanClient(()->config,secret,transport,dir,product,"2.0.0","https://mirrorchyan.com",false,verify);
            require(corrupt.stagedFile() == null && corrupt.nativeTransfer(entry) == null);
        } finally {
            for (File file : dir.listFiles()) Files.delete(file.toPath());
            Files.delete(dir.toPath());
        }
    }
    private static void exercise(String product) throws Exception {
        byte[] bytes = new byte[65536];
        String hash = String.format(Locale.ROOT,"%064x",new BigInteger(1,MessageDigest.getInstance("SHA-256").digest(bytes)));
        String name = "PRTS-Stronghold-" + (product.equals("stronghold") ? "Full" : "Lite") + "-2.1.0-Android.apk";
        String path = "/releases/v2.1.0/" + name;
        String github = "https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v2.1.0/" + name;
        JSONObject entry = new JSONObject().put("version","2.1.0").put("size",bytes.length).put("sha256",hash).put("downloadUrl",github);
        JSONObject manifest = new JSONObject().put("product",product).put("channel","stable").put("platform","android").put("native",entry);
        for (String key : new String[]{"size","sha256","downloadUrl","version"}) {
            Object saved = entry.remove(key);
            require(NativeApk.relay(manifest,product,"2.0.0") == null);
            entry.put(key,saved);
        }
        for (Object size : new Object[]{0,536870913,1.5,"65536"}) {
            entry.put("size",size);
            require(NativeApk.relay(manifest,product,"2.0.0") == null);
        }
        entry.put("size",bytes.length);
        for (String url : new String[]{github.replace("github.com","other.org"),github+".exe",github+"?token=x",
            github.replace("v2.1.0","latest"),github.replace(name,"other.apk")}) {
            entry.put("downloadUrl",url).put("relayUrl","https://api.prts325.top:443"+path);
            require(NativeApk.relay(manifest,product,"2.0.0") == null);
        }
        entry.put("downloadUrl",github).put("relayUrl","https://cdn.prts325.top"+path);
        NativeApk target = NativeApk.relay(manifest,product,"2.0.0");
        require(target.url.equals("https://cdn.prts325.top"+path));
        entry.remove("relayUrl");
        require(NativeApk.relay(manifest,product,"2.0.0").url.equals("https://api.prts325.top"+path));
        File dir = Files.createTempDirectory("native-apk").toFile().getCanonicalFile();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        ExecutorService executor = Executors.newCachedThreadPool();
        server.setExecutor(executor);
        CountDownLatch unblock = new CountDownLatch(1);
        AtomicInteger hits = new AtomicInteger(), installs = new AtomicInteger();
        AtomicReference<String> mode = new AtomicReference<>("slow");
        server.createContext("/", exchange -> {
            int call = hits.incrementAndGet();
            try {
                require(exchange.getRequestURI().toString().equals(path));
                for (String header : exchange.getRequestHeaders().keySet())
                    require(!header.toLowerCase(Locale.ROOT).matches(".*(cookie|authorization|token|cdk|range).*"));
                exchange.sendResponseHeaders(200,bytes.length);
                if (call == 1) {
                    exchange.getResponseBody().write(bytes,0,4096);
                    exchange.getResponseBody().flush();
                    try { unblock.await(5,TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                } else {
                    byte[] data = bytes.clone();
                    if ("bad".equals(mode.get())) data[0] = 1;
                    exchange.getResponseBody().write(data);
                }
            } finally { exchange.close(); }
        });
        server.start();
        try {
            MirrorChyanClient.Secret secret = new MirrorChyanClient.Secret() {
                public String get() { return ""; }
                public void set(String value) { throw new AssertionError(); }
            };
            MirrorChyanClient.Transport transport = url -> {
                require(url.toString().equals(target.url));
                return (HttpURLConnection)new URL("http","127.0.0.1",server.getAddress().getPort(),url.getFile()).openConnection();
            };
            NativeApk.Verify verify = (file,version) -> {
                require(file.length()==bytes.length);
                identity("app",version,10,"signature".equals(mode.get()) ? "other" : "old","other");
            };
            MirrorChyanClient client = new MirrorChyanClient(JSONObject::new,secret,transport,dir,product,"2.0.0","https://mirrorchyan.com",false,verify);
            client.startDownload(target,entry);
            await(() -> dir.listFiles().length == 1 && dir.listFiles()[0].length() > 0);
            client.startDownload(target,entry);
            client.startDownload(null,entry);
            client.cancel();
            require(!client.active() && hits.get()==1 && client.nativeTransfer(entry)==null && dir.listFiles().length==0);
            for (String failure : new String[]{"bad","signature"}) {
                mode.set(failure);
                client.startDownload(target,entry);
                await(() -> !client.active());
                JSONObject result = client.nativeTransfer(entry);
                require(result.getString("status").equals("error") && dir.listFiles().length == 0);
                require(result.getString("error").contains(failure.equals("bad") ? "完整性" : "应用外备份"));
                client.install(entry, file -> { throw new AssertionError(); });
            }
            mode.set("ok");
            client.startDownload(target,entry);
            await(() -> !client.active());
            unblock.countDown();
            require(client.nativeTransfer(entry).getString("status").equals("ready"));
            client.install(entry,file -> { installs.incrementAndGet(); return true; });
            await(() -> !client.active());
            require(client.nativeTransfer(entry).getBoolean("needsInstallPermission"));
            MirrorChyanClient restored = new MirrorChyanClient(JSONObject::new,secret,transport,dir,product,"2.0.0","https://mirrorchyan.com",false,verify);
            restored.install(new JSONObject().put("version","2.2.0"),file -> { throw new AssertionError(); });
            restored.install(entry,file -> { installs.incrementAndGet(); return false; });
            await(() -> !restored.active());
            require(installs.get()==2 && hits.get()==4 && !restored.nativeTransfer(entry).getBoolean("needsInstallPermission"));
            Files.write(restored.stagedFile().toPath(),new byte[]{1});
            restored.install(entry,file -> { throw new AssertionError(); });
            await(() -> !restored.active());
            require(restored.nativeTransfer(entry).getString("status").equals("error"));
        } finally {
            unblock.countDown();
            server.stop(0);
            executor.shutdownNow();
            for (File file : dir.listFiles()) Files.delete(file.toPath());
            Files.delete(dir.toPath());
        }
    }
}
