package com.prts.stronghold.mobile;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.math.BigInteger;
import java.util.*;
import org.json.JSONObject;

public final class MirrorChyanClientTest {
    static void require(boolean value) { if(!value) throw new AssertionError(); }
    static void download(MirrorChyanClient client) throws Exception {
        client.startDownload(null, new JSONObject().put("version",client.snapshot().getString("latestVersion")));
        long until = System.nanoTime() + 5_000_000_000L;
        while (client.active() && System.nanoTime() < until) Thread.sleep(5);
        require(!client.active());
    }
    static class Reply extends HttpURLConnection {
        final byte[] bytes;
        Reply(URL url,int status,String body){super(url);responseCode=status;bytes=body.getBytes(StandardCharsets.UTF_8);}
        public void disconnect(){} public void connect(){} public boolean usingProxy(){return false;}
        public int getResponseCode(){return responseCode;}
        public InputStream getInputStream(){return new ByteArrayInputStream(bytes);}
        public InputStream getErrorStream(){return getInputStream();}
    }
    public static void main(String[] args) throws Exception {
        File dir=Files.createTempDirectory("mirror-java").toFile().getCanonicalFile();
        try {
            JSONObject platform=new JSONObject().put("rid",""), config=new JSONObject().put("android",platform);
            Deque<Reply> replies=new ArrayDeque<>(); List<URL> calls=new ArrayList<>();
            URL url=new URL("https://mirrorchyan.com");
            MirrorChyanClient c=new MirrorChyanClient(()->config,new MirrorChyanClient.Secret(){
                String value=""; public String get(){return value;} public void set(String v){value=v;}
            },u->{calls.add(u);return replies.removeFirst();},dir,"test","1.0.0",url.toString(),false,
                (file,version)->require(file.length()==1));
            c.check();require(calls.isEmpty()&&c.snapshot().getString("status").equals("idle"));
            platform.put("rid","active");
            String hash=String.format("%064x",new BigInteger(1,MessageDigest.getInstance("SHA-256").digest(new byte[]{65})));
            JSONObject data=new JSONObject().put("version_name","V1.2.3-beta.10").put("url","https://cdn.example/a?sign=private").put("sha256",hash);
            String success=new JSONObject().put("code",0).put("data",data).toString();
            replies.add(new Reply(url,200,success)); c.check();
            require(calls.get(0).getQuery().equals("channel=stable"));require(c.snapshot().getBoolean("canDownload"));
            require(MirrorChyanClient.compareSemver("v1.0.0","1.0.0-beta.2")>0);
            require(MirrorChyanClient.compareSemver("1.0.0-beta.10","1.0.0-beta.2")>0);
            require(MirrorChyanClient.compareSemver("1.0.0+b","1.0.0+a")==0);
            for(int code:new int[]{7001,7002,7003,7004,7005,8001,8009,1001,8002,8003,8004,1,-1}){
                replies.add(new Reply(url,403,new JSONObject().put("code",code).toString())); c.check();
                require(c.snapshot().getInt("errorCode")==code && !c.snapshot().getString("error").isEmpty());
            }
            require(!MirrorChyanClient.redactSecrets("token123 cdk=bad https://cdn.example/a?sign=private","token123").matches(".*(token123|bad|private).*"));
            c.setCdk(" token123 "); replies.add(new Reply(url,200,success)); c.check();
            replies.add(new Reply(url,200,"corrupt")); download(c);
            require(c.stagedFile()==null&&dir.list().length==0);
            for(int code:new int[]{403,410}){
                success = new JSONObject().put("code",0).put("data",data.put("version_name","1.2.3-beta."+code)).toString();
                replies.add(new Reply(url,200,success));c.check();
                replies.add(new Reply(url,code,"expired"));replies.add(new Reply(url,200,success));replies.add(new Reply(url,200,"A"));download(c);
                require(c.stagedFile()!=null&&Arrays.equals(Files.readAllBytes(c.stagedFile().toPath()),new byte[]{65}));
                require(!c.snapshot().toString().contains("private")&&replies.isEmpty());
            }
            // 同版本再次 check() 不清空已暂存 APK；重启新实例可从磁盘元数据恢复 staged
            replies.add(new Reply(url,200,success)); c.check();
            require(c.stagedFile()!=null && "ready".equals(c.snapshot().getString("status")));
            MirrorChyanClient restored=new MirrorChyanClient(()->config,new MirrorChyanClient.Secret(){
                String value="token123"; public String get(){return value;} public void set(String v){value=v;}
            },u->{calls.add(u);return replies.removeFirst();},dir,"test","1.0.0",url.toString(),false,
                (file,version)->require(file.length()==1));
            require(restored.stagedFile()!=null && "ready".equals(restored.snapshot().getString("status")));
            // P1-3 回归：已有校验完好的本地安装包时，离线/7003检查失败不得覆写 ready 状态
            replies.add(new Reply(url,403,new JSONObject().put("code",7003).toString()));
            restored.check();
            require(restored.stagedFile()!=null && "ready".equals(restored.snapshot().getString("status")));
            // 校验细化错误分类（超时 / 网络失败 / 存储空间不足）
            require(MirrorChyanClient.classifyTransportError(new SocketTimeoutException("read timed out")).contains("超时"));
            require(MirrorChyanClient.classifyTransportError(new UnknownHostException("mirrorchyan.com")).contains("网络连接失败"));
            require(MirrorChyanClient.classifyTransportError(new IOException("write failed: ENOSPC (No space left on device)")).contains("存储空间不足"));
            for(String name:new String[]{"../x.apk","dir/x.apk","x.exe","..x.apk"}){
                try{ApkUpdateProvider.resolve(dir,name);throw new AssertionError();}catch(IOException expected){}
            }
            System.out.println("PASS MirrorChyanClientTest");
        } finally {for(File file:dir.listFiles())Files.delete(file.toPath());Files.delete(dir.toPath());}
    }
}
