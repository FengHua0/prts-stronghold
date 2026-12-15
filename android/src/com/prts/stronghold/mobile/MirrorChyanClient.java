package com.prts.stronghold.mobile;

import java.io.*;
import java.math.BigInteger;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.regex.*;
import org.json.JSONObject;

final class MirrorChyanClient {
    interface Config { JSONObject read() throws Exception; }
    interface Secret { String get(); void set(String value); }
    interface Transport { HttpURLConnection open(URL url) throws IOException; }
    private final Config config;
    private final Secret secret;
    private final Transport transport;
    private final File dir;
    private final String nativeVersion, apiBase, product;
    private final boolean local;
    private volatile JSONObject state;
    private JSONObject platform;
    private String cdk, configKey, downloadUrl, hash;
    private static final String STAGED_META = ".staged-meta.json";
    private String stagedVersion, stagedSha256;
    private File staged;
    private boolean busy;
    private static final Pattern VERSION=Pattern.compile("^[vV]?(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-([A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*))?(?:\\+[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)?$");
    MirrorChyanClient(Config config,Secret secret,Transport transport,File dir,String product,String nativeVersion,String apiBase,boolean local) {
        this.config=config; this.secret=secret; this.transport=transport; this.dir=dir; this.nativeVersion=nativeVersion;
        this.apiBase=apiBase; this.local=local; this.product=product; refresh(); restoreStagedFromDisk();
    }
    volatile Runnable onStateChanged;
    private synchronized void put(String key,Object value) {
        Object before = state.opt(key);
        try { state.put(key,value==null?JSONObject.NULL:value); } catch(Exception e) { throw new IllegalStateException(e); }
        if (onStateChanged != null && ("status".equals(key) || "downloadProgress".equals(key))
                && !java.util.Objects.equals(before, value)) onStateChanged.run();
    }
    private synchronized void clear() {
        state=new JSONObject(); downloadUrl=hash=null; staged=null; stagedVersion=stagedSha256=null;
        for(String key:"projectUrl cdkExpiredAt latestVersion releaseNote filesize errorCode error stagedFileName lastCheckedAt".split(" ")) put(key,null);
        for(String key:"hasUpdate canDownload needsInstallPermission".split(" ")) put(key,false);
        for(String key:"downloadProgress downloadedBytes totalBytes".split(" ")) put(key,0);
        put("status","idle");
    }
    private synchronized void restoreStagedFromDisk() {
        if (dir == null || !dir.isDirectory()) return;
        File metaFile = new File(dir, STAGED_META);
        if (!metaFile.isFile()) return;
        try {
            String text = new String(Files.readAllBytes(metaFile.toPath()), StandardCharsets.UTF_8);
            JSONObject meta = new JSONObject(text);
            String name = meta.optString("fileName", "");
            String expectedHash = meta.optString("sha256", "");
            String ver = meta.optString("version", "");
            if (name.isEmpty() || !expectedHash.matches("(?i)[a-f0-9]{64}") || ver.isEmpty()) return;
            if (compareSemver(ver, nativeVersion) <= 0) {
                Files.deleteIfExists(metaFile.toPath());
                try {
                    File oldApk = new File(dir, name);
                    if (oldApk.isFile() && oldApk.equals(oldApk.getCanonicalFile()) && dir.equals(oldApk.getParentFile())) {
                        Files.deleteIfExists(oldApk.toPath());
                    }
                } catch (Exception ignored2) {}
                return;
            }
            File candidate = new File(dir, name);
            if (!candidate.isFile() || !candidate.equals(candidate.getCanonicalFile()) || !dir.equals(candidate.getParentFile())) return;
            if (!expectedHash.equalsIgnoreCase(sha256File(candidate))) return;
            staged = candidate;
            stagedVersion = ver;
            stagedSha256 = expectedHash;
            put("latestVersion", ver);
            put("hasUpdate", true);
            put("canDownload", true);
            put("downloadProgress", 100);
            put("stagedFileName", candidate.getName());
            put("status", "ready");
        } catch (Exception ignored) {}
    }
    private static String sha256File(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
        }
        return String.format(Locale.ROOT, "%064x", new BigInteger(1, digest.digest()));
    }
    private void persistStagedMeta(File dest, String version, String sha256) {
        try {
            JSONObject meta = new JSONObject()
                .put("fileName", dest.getName())
                .put("version", version)
                .put("sha256", sha256);
            Files.write(new File(dir, STAGED_META).toPath(), meta.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {}
    }
    private void clearStagedMeta() {
        try { if (dir != null) Files.deleteIfExists(new File(dir, STAGED_META).toPath()); } catch (Exception ignored) {}
    }
    synchronized void markPending(boolean download) {
        if (busy) return;
        if (download && downloadUrl != null) {
            put("status", "downloading");
            put("error", null);
            put("errorCode", null);
        } else if (!download && state.optBoolean("configured")) {
            put("status", "checking");
            put("error", null);
            put("errorCode", null);
        }
    }
    private static String https(String value) {
        try { URI u=new URI(value); if ("https".equalsIgnoreCase(u.getScheme()) && u.getHost()!=null && u.getUserInfo()==null) return u.toString(); }
        catch(Exception ignored) {} return null;
    }
    private void refresh() {
        JSONObject root=null;
        try { root=config.read(); } catch(Exception ignored) {}
        if(root==null) root=new JSONObject();
        applyConfig(root);
    }
    private synchronized void applyConfig(JSONObject root) {
        String key=root.toString(), value=secret.get().trim();
        if(key.equals(configKey)&&value.equals(cdk)) return;
        configKey=key; cdk=value; clear();
        platform=root.optJSONObject("android"); if(platform==null) platform=new JSONObject();
        put("configured",platform.optString("rid").matches("[A-Za-z0-9._-]{1,64}"));
        String channel=platform.optString("channel");
        put("channel",Arrays.asList("stable","beta","alpha").contains(channel)?channel:"stable");
        String website=https(root.optString("websiteUrl")); if(website==null) website="https://mirrorchyan.com";
        String source=platform.optString("source");
        put("purchaseUrl",website+(source.isEmpty()?"":(website.contains("?")?"&":"?")+"source="+encode(source)));
        put("projectUrl",https(root.optString("projectUrl")));
        put("hasCdk",!cdk.isEmpty()); put("cdkMasked",cdk.isEmpty()?"":cdk.length()<8?"••••••":cdk.substring(0,2)+"••••"+cdk.substring(cdk.length()-2));
    }
    synchronized JSONObject snapshot() {
        try { return new JSONObject(state.toString()); } catch(Exception e) { throw new IllegalStateException(e); }
    }
    synchronized void setCdk(String value) {
        String trimmed = value == null ? "" : value.trim();
        secret.set(trimmed);
        if (!busy) {
            refresh();
        } else {
            cdk = trimmed;
            put("hasCdk", !cdk.isEmpty());
            put("cdkMasked", cdk.isEmpty() ? "" : cdk.length() < 8 ? "••••••" : cdk.substring(0, 2) + "••••" + cdk.substring(cdk.length() - 2));
        }
    }
    synchronized File stagedFile() throws IOException {
        if (staged == null) return null;
        if (!staged.isFile() || !staged.equals(staged.getCanonicalFile()) || !dir.equals(staged.getParentFile())) throw new IOException();
        return staged;
    }
    synchronized void permission(boolean needed) { put("needsInstallPermission",needed); }
    synchronized void installFailed() { put("error","无法启动安装程序"); put("status","error"); }
    static String redactSecrets(String text,String cdk) {
        String s=text.replaceAll("(?i)https?://[^\\s]*(?:mirrorchyan|\\?)[^\\s]*","[已隐藏]").replaceAll("(?i)cdk=[^&\\s]+","cdk=[已隐藏]");
        return cdk.isEmpty()?s:s.replace(cdk,"[已隐藏]");
    }
    private static Matcher version(String s) {
        Matcher m=VERSION.matcher(s);
        if(!m.matches()) throw new IllegalArgumentException("版本格式无效");
        if(m.group(4)!=null) for(String id:m.group(4).split("\\.")) if(id.matches("0[0-9]+")) throw new IllegalArgumentException("版本格式无效");
        return m;
    }
    private static int part(String a,String b) {
        boolean an=a.matches("[0-9]+"),bn=b.matches("[0-9]+");
        if(an&&bn) return new BigInteger(a).compareTo(new BigInteger(b));
        return an!=bn?(an?-1:1):a.compareTo(b);
    }
    static int compareSemver(String a,String b) {
        Matcher x=version(a),y=version(b);
        for(int i=1;i<=3;i++){int n=part(x.group(i),y.group(i)); if(n!=0)return n;}
        String l=x.group(4),r=y.group(4);
        if(l==null||r==null)return l==r?0:l==null?1:-1;
        String[] ls=l.split("\\."),rs=r.split("\\.");
        for(int i=0;i<Math.min(ls.length,rs.length);i++){int n=part(ls[i],rs[i]); if(n!=0)return n;}
        return Integer.compare(ls.length,rs.length);
    }
    static String errorMessage(int code) {
        switch(code) {
        case 7001:return "CDK 已过期"; case 7002:return "CDK 无效"; case 7003:return "CDK 今日下载次数已达上限";
        case 7004:return "CDK 与当前应用不匹配"; case 7005:return "CDK 已被封禁，联系 Mirror酱 售后 QQ 群 995458883";
        case 8001:return "当前平台或通道暂无可用更新，请使用其他下载渠道";
        case 8009:return "流程测试 CDK 不支持实际下载，请换用正式 CDK";
        case 1001:case 8002:case 8003:case 8004:return "更新参数配置异常，请使用其他下载渠道";
        default:return code<0?"Mirror酱 服务异常":"Mirror酱 请求失败";
        }
    }
    private static final class Business extends IOException {
        final int code; Business(int code){super(errorMessage(code));this.code=code;}
    }
    private static final class IntegrityException extends IOException {
        IntegrityException(){super("安装包完整性校验失败，请重新下载");}
    }
    static String classifyTransportError(Throwable e) {
        if (e instanceof Business || e instanceof IntegrityException) return e.getMessage();
        if (e instanceof SocketTimeoutException) return "连接或下载超时，当前网络波动较大，请稍后重试";
        if (e instanceof UnknownHostException || e instanceof ConnectException || e instanceof NoRouteToHostException) {
            return "网络连接失败，请检查网络或关闭异常代理后重试";
        }
        String msg = e == null ? "" : String.valueOf(e.getMessage());
        if (msg.toLowerCase(Locale.ROOT).contains("enospc") || msg.toLowerCase(Locale.ROOT).contains("no space left")) {
            return "手机存储空间不足，请清理后重试";
        }
        return "更新操作失败，请检查网络、文件权限或安装包完整性";
    }
    private static String encode(String s) {
        try { return URLEncoder.encode(s,"UTF-8"); } catch(UnsupportedEncodingException impossible){throw new AssertionError(impossible);}
    }
    private static int remainingMillis(long deadline) throws SocketTimeoutException {
        long remaining = deadline - System.nanoTime();
        if (remaining <= 0) throw new SocketTimeoutException();
        return (int)Math.max(1, remaining / 1000000);
    }
    private HttpURLConnection request(String address,boolean api,long deadline) throws IOException {
        URL u=new URL(address);
        for(int i=0;i<=5;i++) {
            if(u.getUserInfo()!=null || !(https(u.toString())!=null || (local && "http".equals(u.getProtocol()) && Arrays.asList("127.0.0.1","localhost","[::1]").contains(u.getHost())))) throw new IOException();
            HttpURLConnection c=transport.open(u);
            try {
                int timeout=api?remainingMillis(deadline):30000;
                c.setInstanceFollowRedirects(false); c.setConnectTimeout(timeout); c.setReadTimeout(timeout);
                int code=c.getResponseCode();
                if(!Arrays.asList(301,302,303,307,308).contains(code)) return c;
                URL next=new URL(u,c.getHeaderField("Location"));
                if(api&&(!u.getProtocol().equals(next.getProtocol())||!u.getHost().equals(next.getHost())||u.getPort()!=next.getPort()))throw new IOException();
                u=next;
            } catch(IOException | RuntimeException e) { c.disconnect(); throw e; }
            c.disconnect();
        }
        throw new IOException();
    }
    private JSONObject body(HttpURLConnection c,int status,long deadline) throws Exception {
        try(InputStream in=status>=400?c.getErrorStream():c.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()) {
            if(in==null)throw new IOException();
            byte[] buf=new byte[8192]; int n;
            while(true) {
                if(deadline!=0)c.setReadTimeout(remainingMillis(deadline));
                n=in.read(buf);
                if(n==-1)break;
                if(out.size()+n>1048576)throw new IOException();
                out.write(buf,0,n);
            }
            JSONObject b=new JSONObject(out.toString("UTF-8")); Object raw=b.get("code");
            if(!(raw instanceof Number) || ((Number)raw).doubleValue()!=((Number)raw).intValue())throw new IOException();
            int code=((Number)raw).intValue(); if(code!=0)throw new Business(code);
            if(status<200||status>=300)throw new IOException();
            return b.getJSONObject("data");
        }
    }
    private void latest() throws Exception {
        refresh();
        if(!state.optBoolean("configured"))return;
        File prevStaged;
        String prevStagedVer, prevStagedHash;
        synchronized(this) {
            prevStaged = staged;
            prevStagedVer = stagedVersion;
            prevStagedHash = stagedSha256;
        }
        put("status","checking"); put("error",null); put("errorCode",null); put("lastCheckedAt",Instant.now().toString());
        StringBuilder address=new StringBuilder(apiBase+"/api/resources/"+encode(platform.getString("rid"))+"/latest?channel="+state.getString("channel"));
        for(String k:Arrays.asList("os","arch","user_agent","cdk")){
            String v="cdk".equals(k)?cdk:platform.optString("user_agent".equals(k)?"userAgent":k);
            if(!v.isEmpty() && !("user_agent".equals(k)&&"mirrorchyan_web".equals(v)))address.append('&').append(k).append('=').append(encode(v));
        }
        long deadline=System.nanoTime()+12000000000L;
        HttpURLConnection c=request(address.toString(),true,deadline);
        JSONObject d; try { d=body(c,c.getResponseCode(),deadline); } finally { c.disconnect(); }
        String v=d.getString("version_name").replaceFirst("^[vV]","");
        boolean newer=compareSemver(v,nativeVersion)>0; put("latestVersion",v); put("hasUpdate",newer);
        if(!d.isNull("release_note")) put("releaseNote",redactSecrets(d.getString("release_note"),cdk));
        if(d.optLong("filesize")>0) put("filesize",d.optLong("filesize"));
        long expires=d.optLong("cdk_expired_time"); if(expires>0) put("cdkExpiredAt",expires<100000000000L?expires*1000:expires);
        String link=d.optString("url","");
        String remoteSha=d.optString("sha256","");
        if(newer && (https(link)!=null || (local && link.startsWith("http://"))) && remoteSha.matches("(?i)[a-f0-9]{64}")){
            downloadUrl=link; hash=remoteSha; put("canDownload",true);
        } else {
            downloadUrl=null; hash=null; put("canDownload",false);
        }
        // 已下载校验好的同版本 APK 保持 ready 状态，避免系统授权回跳自动检查清空缓存
        boolean keepStaged = newer && prevStaged != null && prevStaged.isFile() && v.equals(prevStagedVer)
            && (remoteSha.isEmpty() || remoteSha.equalsIgnoreCase(prevStagedHash));
        if (keepStaged) {
            synchronized(this) {
                staged = prevStaged;
                stagedVersion = prevStagedVer;
                stagedSha256 = prevStagedHash;
                put("stagedFileName", prevStaged.getName());
                put("downloadProgress", 100);
                put("status", "ready");
            }
        } else {
            if (!newer) clearStagedMeta();
            synchronized(this) {
                staged = null; stagedVersion = null; stagedSha256 = null;
                put("stagedFileName", null);
                put("status", newer ? "available" : "up-to-date");
            }
        }
    }
    private void transfer() throws Exception {
        if(downloadUrl==null)return;
        staged=null; stagedVersion=null; stagedSha256=null; put("stagedFileName",null);
        for(int attempt=0;attempt<2;attempt++){
            put("status","downloading"); put("error",null); put("errorCode",null);
            HttpURLConnection c=request(downloadUrl,false,0);
            File temp=null;
            try {
                int status=c.getResponseCode();
                if(status<200||status>=300){
                    try{body(c,status,0);}catch(Business e){throw e;}catch(Exception ignored){}
                    if(attempt==0&&(status==403||status==410)){ latest(); if(downloadUrl!=null)continue; return; }
                    throw new IOException("HTTP " + status);
                }
                if(!dir.mkdirs()&&!dir.isDirectory())throw new IOException("无法创建更新目录");
                if(!dir.getCanonicalFile().equals(dir.getAbsoluteFile()))throw new IOException("更新目录路径异常");
                temp=File.createTempFile("mirror-",".part",dir);
                MessageDigest digest=MessageDigest.getInstance("SHA-256"); long bytes=0,total=c.getContentLengthLong();
                if(total<=0)total=state.optLong("filesize",0); put("totalBytes",total); put("downloadProgress",0); put("downloadedBytes",0);
                try(InputStream in=c.getInputStream();OutputStream out=new FileOutputStream(temp)){
                    byte[] buf=new byte[65536]; int n;
                    while((n=in.read(buf))!=-1){out.write(buf,0,n); digest.update(buf,0,n); bytes+=n;
                        put("downloadedBytes",bytes); if(total>0)put("downloadProgress",Math.min(99,100*bytes/total));}
                }
                String actual=String.format(Locale.ROOT,"%064x",new BigInteger(1,digest.digest()));
                if(!actual.equalsIgnoreCase(hash))throw new IntegrityException();
                String latestVer = state.getString("latestVersion");
                File dest=new File(dir,product.replaceAll("[^A-Za-z0-9_-]","-")+"-v"+latestVer.replaceAll("[^A-Za-z0-9.-]","-")+".apk");
                Files.move(temp.toPath(),dest.toPath(),StandardCopyOption.REPLACE_EXISTING);
                persistStagedMeta(dest, latestVer, actual);
                synchronized(this){
                    staged=dest; stagedVersion=latestVer; stagedSha256=actual;
                    put("status","ready"); put("downloadProgress",100); put("stagedFileName",dest.getName());
                }
                return;
            } finally { c.disconnect(); if(temp!=null) Files.deleteIfExists(temp.toPath()); }
        }
    }
    void execute(boolean download) {
        synchronized(this){if(busy)return; busy=true;}
        try { refresh(); if(download)transfer();else latest(); }
        catch(Exception e){
            synchronized(this) {
                boolean hasValidStaged = !download && staged != null && staged.isFile()
                    && stagedVersion != null && !stagedVersion.isEmpty()
                    && compareSemver(stagedVersion, nativeVersion) > 0;
                if (hasValidStaged) {
                    put("latestVersion", stagedVersion);
                    put("hasUpdate", true);
                    put("canDownload", true);
                    put("downloadProgress", 100);
                    put("stagedFileName", staged.getName());
                    put("status", "ready");
                    put("errorCode", null);
                    put("error", null);
                } else {
                    put("status", "error");
                    put("errorCode", e instanceof Business ? ((Business) e).code : null);
                    put("error", classifyTransportError(e));
                }
            }
        }
        finally{synchronized(this){busy=false;}}
    }
}
