package com.prts.stronghold.mobile;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONObject;

final class NativeApk {
    final String version, url, backup, hash;
    final long size;

    NativeApk(String version, String url, String backup, String hash, long size) {
        this.version = version;
        this.url = url;
        this.backup = backup;
        this.hash = hash;
        this.size = size;
    }

    static NativeApk relay(JSONObject manifest, String product, String installed) {
        JSONObject entry = manifest.optJSONObject("native");
        if (entry == null || !("stronghold".equals(product) || "telemetry".equals(product))
            || !product.equals(manifest.opt("product")) || !"android".equals(manifest.opt("platform"))
            || !"stable".equals(manifest.opt("channel"))
            || (entry.has("product") && !product.equals(entry.opt("product")))
            || (entry.has("platform") && !"android".equals(entry.opt("platform")))
            || (entry.has("channel") && !"stable".equals(entry.opt("channel")))) return null;
        String version = entry.optString("version"), hash = entry.optString("sha256");
        Object bytes = entry.opt("size");
        if (!(bytes instanceof Integer || bytes instanceof Long) || entry.optLong("size") <= 0
            || entry.optLong("size") > 512L * 1024 * 1024 || !(entry.opt("sha256") instanceof String)
            || !hash.matches("(?i)[a-f0-9]{64}") || !version.matches("(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){2}")
            || MirrorChyanClient.compareSemver(version, installed) <= 0) return null;
        String name = "PRTS-Stronghold-" + ("stronghold".equals(product) ? "Full" : "Lite") + "-" + version + "-Android.apk";
        String route = "/releases/v" + version + "/" + name;
        String github = "https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v" + version + "/" + name;
        String primary = "https://api.prts325.top" + route;
        String url = entry.optString("relayUrl");
        if (!primary.equals(url) && !("https://cdn.prts325.top" + route).equals(url)) {
            if (!github.equals(entry.opt("downloadUrl"))) return null;
            url = primary;
        }
        return new NativeApk(version, url, "https://api.arknightsprts.ggff.net" + route, hash, entry.optLong("size"));
    }

    interface Verify { void check(File apk, String version) throws Exception; }
    interface Install { boolean open(File apk); }
    static final class Invalid extends IOException {
        Invalid(String message) { super(message); }
    }

    static void verify(Context context, File apk, String version) throws Exception {
        PackageManager pm = context.getPackageManager();
        String packageName = context.getPackageName();
        boolean modern = Build.VERSION.SDK_INT >= 28;
        int flags = modern ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo current = pm.getPackageInfo(packageName, flags);
        PackageInfo next = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (next == null || (modern && (current.signingInfo == null || next.signingInfo == null)))
            throw new Invalid("无法解析 APK 或签名，请重新下载");
        Signature[] history = modern && !next.signingInfo.hasMultipleSigners()
            ? next.signingInfo.getSigningCertificateHistory() : null;
        checkIdentity(packageName, version, modern ? current.getLongVersionCode() : current.versionCode,
            signers(modern ? current.signingInfo.getApkContentsSigners() : current.signatures),
            next.packageName, next.versionName, modern ? next.getLongVersionCode() : next.versionCode,
            signers(modern ? next.signingInfo.getApkContentsSigners() : next.signatures), signers(history));
    }

    private static Set<Signature> signers(Signature[] values) {
        return values == null ? Collections.emptySet() : new HashSet<>(Arrays.asList(values));
    }

    static void checkIdentity(String pkg, String version, long installedCode, Set<?> installed,
                              String nextPkg, String nextVersion, long code, Set<?> next, Set<?> history) throws Invalid {
        if (!pkg.equals(nextPkg) || !version.equals(nextVersion) || code <= installedCode)
            throw new Invalid("APK 包名、版本或版本码与本次升级不匹配");
        boolean rotated = installed.size() == 1 && next.size() == 1 && history.containsAll(installed);
        if (installed.isEmpty() || (!installed.equals(next) && !rotated))
            throw new Invalid("APK 签名不兼容，已停止覆盖。请先在应用外备份重要数据，再按正式说明更新。");
    }
}
