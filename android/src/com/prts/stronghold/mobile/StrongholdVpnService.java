package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.VpnService;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructPollfd;
import android.widget.Toast;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.DatagramChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;

/**
 * 免 Root 本机回环分流 VpnService：
 * - 仅路由明日方舟客户端流量（不拦截微信/浏览器等其他 App，不走任何外部服务器，不改包）；
 * - 单线程 NIO Selector 反应堆实现 IPv4 TCP/UDP 透传 + 下行 RTO 重传 + 流控背压，杜绝死锁与掉线；
 * - 对非 80/443 的游戏 TCP 长连接只读旁路喂给 StrongholdWireDecoder，实时解析出怪预告与漏怪兜底数。
 */
public final class StrongholdVpnService extends VpnService {
    static final String ACTION_START = "com.prts.stronghold.mobile.VPN_START";
    static final String ACTION_STOP = "com.prts.stronghold.mobile.VPN_STOP";
    static final String ACTION_RESTART = "com.prts.stronghold.mobile.VPN_RESTART";

    static final String EXTRA_FORCE_TAKEOVER = "force_takeover";
    static final String VPN_CONFLICT = "检测到系统已开启加速器/梯子或其他 VPN：为防明日方舟掉线已暂停接管。建议先关闭加速器后重试；若强行接管将立刻断开当前梯子/加速器，关闭抓包后需手动重开";
    private static final String TUN_ADDRESS = "10.215.173.1";
    private static final byte[] WINDOW_PROBE = {0};
    private static volatile Handler mainHandler;
    private static Handler mainHandler() {
        Handler h = mainHandler;
        if (h == null) {
            h = new Handler(Looper.getMainLooper());
            mainHandler = h;
        }
        return h;
    }

    private static final String CHANNEL_ID = "prts_vpn_capture";
    private static final int NOTIFICATION_ID = 4102;
    private static final int MTU = 1500;
    private static final int MSS = PacketCodec.MSS;
    static final int MAX_TCP_INFLIGHT = 262144;
    private static final int SERVER_WINDOW_SCALE = 3;
    private static final int MAX_TCP_SESSIONS = 512;
    private static final int MAX_UDP_SESSIONS = 256;
    static final long TCP_CONNECT_TIMEOUT_MS = 10_000L;
    static final long TCP_IDLE_MS = 600_000L;
    static final long TCP_CLOSING_MS = 15_000L;
    private static final long UDP_IDLE_MS = 45_000L;
    private static final long RTO_BASE_MS = 400L;
    static final int MAX_RETRIES = 8;
    private static final int MAX_CONSECUTIVE_UPSTREAM_FAILURES = 6;
    static final int MAX_INBOUND_QUEUE = 2048;

    private static final String[] ARKNIGHTS_PACKAGES = {
        "com.hypergryph.arknights",
        "com.hypergryph.arknights.bilibili",
        "com.YoStarEN.Arknights",
        "com.YoStarJP.Arknights",
        "com.YoStarKR.Arknights",
        "tw.txwy.and.arknights"
    };

    private static final class TunnelRun {
        final ParcelFileDescriptor tunFd;
        volatile ParcelFileDescriptor cancelWriter;
        final FileOutputStream tunOut;
        final Selector selector;
        final ConcurrentLinkedQueue<byte[]> inboundPackets = new ConcurrentLinkedQueue<>();
        final AtomicInteger inboundQueueSize = new AtomicInteger(0);
        final Map<SessionKey, TcpSession> tcpSessions = new HashMap<>();
        final Map<SessionKey, UdpSession> udpSessions = new HashMap<>();
        final ByteBuffer ioBuf = ByteBuffer.allocate(16384);
        final ByteBuffer udpBuf = ByteBuffer.allocate(PacketCodec.MAX_UDP_PAYLOAD);
        final PhysicalNetworks<Network> physicalNetworks = new PhysicalNetworks<>();
        Network activePhysicalNet;
        volatile boolean open = true;
        int consecutiveUpstreamFailures = 0;
        long strongholdDisconnectedAtMs = 0L;

        TunnelRun(ParcelFileDescriptor tunFd, Selector selector) {
            this.tunFd = tunFd;
            this.tunOut = new FileOutputStream(tunFd.getFileDescriptor());
            this.selector = selector;
        }

        void closeTun() {
            open = false;
            // 关闭管道写端唤醒 poll，不依赖其他线程 close(TUN) 能中断内核读等待。
            ParcelFileDescriptor cancel = cancelWriter;
            try { if (cancel != null) cancel.close(); } catch (IOException ignored) {}
            try { tunFd.close(); } catch (IOException ignored) {}
        }
    }

    private static volatile StrongholdVpnService active;
    static boolean isRunning() {
        StrongholdVpnService s = active;
        if (s == null) return false;
        TunnelRun r = s.currentRun;
        return r != null && r.open;
    }

    private volatile TunnelRun currentRun;
    private ConnectivityManager.NetworkCallback physNetworkCallback;
    private final Random random = new Random();

    private void showToast(final String message) {
        if (message == null || message.isEmpty()) return;
        final Context app = getApplicationContext();
        mainHandler().post(() -> {
            try { Toast.makeText(app, message, Toast.LENGTH_LONG).show(); }
            catch (RuntimeException ignored) {}
        });
    }

    private boolean isLiteMode() {
        try {
            return getPackageName().contains("telemetry") || !getResources().getBoolean(R.bool.covenant_scan_enabled);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    /** 极端崩溃兜底：第一时间关闭 TUN 描述符，毫秒级恢复《明日方舟》系统直连，绝不断网。 */
    static void emergencyCloseStatic() {
        StrongholdVpnService s = active;
        if (s != null) {
            TunnelRun run = s.currentRun;
            s.currentRun = null;
            if (run != null) {
                try { run.closeTun(); } catch (Throwable ignored) {}
            }
        }
    }

    static void restartActive(Context context) {
        if (context == null) return;
        Context app = context.getApplicationContext();
        if (!isRunning() && blockExternalVpn(app)) return;
        try {
            if (VpnService.prepare(app) == null) {
                Intent start = new Intent(app, StrongholdVpnService.class)
                    .setAction(ACTION_RESTART)
                    .putExtra(EXTRA_FORCE_TAKEOVER, true);
                if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(start);
                else app.startService(start);
            } else {
                stopActive(app);
                app.startActivity(new Intent(app, VpnPermissionActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS));
            }
        } catch (RuntimeException error) {
            BattleCaptureState.setStatus(false, "error", "无法自动重连本机抓包（游戏直连不受影响），请从主页重新开启");
        }
    }

    static void stopActive(Context context) {
        StrongholdVpnService s = active;
        if (s != null) {
            s.shutdownTunnel("已停止本机实时抓包", "idle", false, true);
            s.stopSelf();
        } else if (context != null) {
            try { context.stopService(new Intent(context, StrongholdVpnService.class)); } catch (RuntimeException ignored) {}
            BattleCaptureState.setStatus(false, "idle", "已停止本机实时抓包");
            LanHostServer.ensureKeepalive(context.getApplicationContext());
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdownTunnel("已停止本机实时抓包", "idle", false, true);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_RESTART.equals(intent.getAction())) {
            shutdownTunnel(null, null, false, false);
            StrongholdEnemyCatalog.ensureLoaded(getApplicationContext());
            EnemyPortraitAtlas.preloadAsync(getApplicationContext());
            startForegroundNotification();
            startTunnel(true);
            return START_NOT_STICKY;
        }
        if (currentRun != null && currentRun.open) {
            return START_NOT_STICKY;
        }
        StrongholdEnemyCatalog.ensureLoaded(getApplicationContext());
        EnemyPortraitAtlas.preloadAsync(getApplicationContext());
        startForegroundNotification();
        startTunnel(intent != null && intent.getBooleanExtra(EXTRA_FORCE_TAKEOVER, false));
        return START_NOT_STICKY;
    }

    @Override public void onRevoke() {
        shutdownTunnel("本机抓包被系统或其他 VPN 接管（游戏直连不受影响），关闭外部 VPN 后可点顶栏重连", "error", true, true);
        stopSelf();
        super.onRevoke();
    }

    @Override public void onDestroy() {
        shutdownTunnel(null, null, false, true);
        super.onDestroy();
    }

    private void startForegroundNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "卫戍实时抓包", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent stopIntent = new Intent(this, StrongholdVpnService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stopIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent openIntent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 2, openIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        boolean lite = isLiteMode();
        Notification notice = new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_overlay_ball)
            .setContentTitle(getString(R.string.app_name) + " · 实时抓包运行中")
            .setContentText(lite
                ? "仅旁路解析明日方舟对局包 · 实时血量、漏兜与首领伤害已就绪"
                : "仅旁路解析明日方舟对局包 · 禁选、出怪预告与漏怪兜底已就绪")
            .setOngoing(true)
            .setContentIntent(openPi)
            .addAction(new Notification.Action.Builder(null, "停止抓包", stopPi).build())
            .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notice);
        }
    }

    static boolean isOwnVpnNetwork(
        int sdkInt, int myUid, int ownerUid, boolean hasOwnTunAddress, boolean vpnAlreadyConsented
    ) {
        return (sdkInt >= 30 && myUid > 0 && ownerUid == myUid)
            || (hasOwnTunAddress && vpnAlreadyConsented);
    }

    static boolean hasExternalActiveVpn(ConnectivityManager cm) {
        return hasExternalActiveVpn(null, cm);
    }

    static boolean hasExternalActiveVpn(Context context, ConnectivityManager cm) {
        if (cm == null) return false;
        boolean vpnAlreadyConsented = false;
        if (context != null) {
            try {
                vpnAlreadyConsented = VpnService.prepare(context) == null;
            } catch (RuntimeException ignored) {}
        }
        int myUid = Process.myUid();
        Network activeNetwork = cm.getActiveNetwork();
        if (isExternalVpn(cm, activeNetwork, myUid, vpnAlreadyConsented)) return true;
        Network[] allNetworks = cm.getAllNetworks();
        if (allNetworks != null) {
            for (Network net : allNetworks) {
                if (isExternalVpn(cm, net, myUid, vpnAlreadyConsented)) return true;
            }
        }
        return false;
    }

    private static final class Api30Impl {
        static int getOwnerUid(NetworkCapabilities caps) {
            return caps.getOwnerUid();
        }
    }

    private static boolean isExternalVpn(
        ConnectivityManager cm, Network net, int myUid, boolean vpnAlreadyConsented
    ) {
        if (net == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(net);
        if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return false;
        int ownerUid = -1;
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                ownerUid = Api30Impl.getOwnerUid(caps);
            } catch (Throwable ignored) {}
        }
        boolean hasOwnTunAddress = false;
        try {
            LinkProperties lp = cm.getLinkProperties(net);
            if (lp != null) {
                for (LinkAddress la : lp.getLinkAddresses()) {
                    InetAddress addr = la == null ? null : la.getAddress();
                    if (addr != null && TUN_ADDRESS.equals(addr.getHostAddress())) {
                        hasOwnTunAddress = true;
                        break;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return !isOwnVpnNetwork(Build.VERSION.SDK_INT, myUid, ownerUid, hasOwnTunAddress, vpnAlreadyConsented);
    }

    static boolean blockExternalVpn(Context context) {
        if (context == null) return false;
        ConnectivityManager cm = (ConnectivityManager) context.getSystemService(CONNECTIVITY_SERVICE);
        if (!hasExternalActiveVpn(context, cm)) return false;
        BattleCaptureState.setStatus(false, "error", VPN_CONFLICT);
        return true;
    }

    private static boolean addPhysicalDns(Builder builder, ConnectivityManager cm, Network net, Set<String> seen) {
        NetworkCapabilities caps = net == null ? null : cm.getNetworkCapabilities(net);
        if (caps == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return false;
        LinkProperties lp = cm.getLinkProperties(net);
        boolean added = false;
        if (lp != null) {
            for (InetAddress addr : lp.getDnsServers()) {
                if (addr instanceof Inet4Address) {
                    String host = addr.getHostAddress();
                    if (host != null && seen.add(host)) {
                        builder.addDnsServer(addr);
                        added = true;
                    }
                }
            }
        }
        return added;
    }

    // 回调与启动快照在主线程串行更新，反应堆只读选中的出口。优先级仅用于首次选择和主网丢失。
    static final class PhysicalNetworks<N> {
        private final Map<N, Integer> candidates = new LinkedHashMap<>();
        private volatile N active;

        N active() { return active; }

        void rank(N network, boolean validated, boolean wifi) {
            candidates.put(network, (validated ? 2 : 0) + (wifi ? 1 : 0));
        }

        boolean available(N network) {
            candidates.putIfAbsent(network, 0);
            return selectIfNeeded();
        }

        boolean lost(N network) {
            candidates.remove(network);
            if (!network.equals(active)) return false;
            active = bestCandidate();
            return true;
        }

        boolean selectIfNeeded() {
            if (active != null || candidates.isEmpty()) return false;
            active = bestCandidate();
            return true;
        }

        private N bestCandidate() {
            N best = null;
            int priority = -1;
            for (Map.Entry<N, Integer> entry : candidates.entrySet()) {
                if (entry.getValue() > priority) {
                    best = entry.getKey();
                    priority = entry.getValue();
                }
            }
            return best;
        }
    }

    private static void rankPhysicalNetwork(PhysicalNetworks<Network> networks, Network net, NetworkCapabilities caps) {
        if (caps == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return;
        networks.rank(net, caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI));
    }

    private void registerPhysicalNetworkMonitor(ConnectivityManager cm, TunnelRun run) {
        unregisterPhysicalNetworkMonitor();
        if (cm == null) return;
        PhysicalNetworks<Network> networks = run.physicalNetworks;
        try {
            NetworkRequest req = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build();
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    if (run.open && networks.available(network)) run.selector.wakeup();
                }
                @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    if (run.open) rankPhysicalNetwork(networks, network, caps);
                }
                @Override public void onLost(Network network) {
                    if (run.open && networks.lost(network)) run.selector.wakeup();
                }
            };
            cm.registerNetworkCallback(req, cb, mainHandler());
            physNetworkCallback = cb;
        } catch (RuntimeException ignored) {
            return; // 没有后续丢网通知时不固定可能失效的出口。
        }
        try {
            Network current = cm.getActiveNetwork();
            if (current != null) rankPhysicalNetwork(networks, current, cm.getNetworkCapabilities(current));
            Network[] all = cm.getAllNetworks();
            if (all != null) {
                for (Network net : all) rankPhysicalNetwork(networks, net, cm.getNetworkCapabilities(net));
            }
        } catch (RuntimeException ignored) {}
        networks.selectIfNeeded();
        run.activePhysicalNet = networks.active();
    }

    private void unregisterPhysicalNetworkMonitor() {
        ConnectivityManager.NetworkCallback cb = physNetworkCallback;
        physNetworkCallback = null;
        if (cb != null) {
            try {
                ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
                if (cm != null) cm.unregisterNetworkCallback(cb);
            } catch (Throwable ignored) {}
        }
    }

    private void startTunnel(boolean forceTakeover) {
        try {
            Builder builder = new Builder()
                .setSession(getString(R.string.app_name) + " 抓包")
                .setBlocking(false) // 同一描述符还供反应堆写包，仅在读线程 poll 等待。
                .setMtu(MTU)
                .addAddress(TUN_ADDRESS, 32)
                .addRoute("0.0.0.0", 0);

            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            Set<String> seenDns = new HashSet<>();
            boolean dnsAdded = cm != null && addPhysicalDns(builder, cm, cm.getActiveNetwork(), seenDns);
            if (cm != null && !dnsAdded) {
                Network[] allNetworks = cm.getAllNetworks();
                if (allNetworks != null) {
                    for (Network net : allNetworks) {
                        if (addPhysicalDns(builder, cm, net, seenDns)) {
                            dnsAdded = true;
                            break;
                        }
                    }
                }
            }
            // 始终追加公共 DNS 兜底，防止 Wi-Fi 切 5G 后旧路由内网 DNS 失效导致卡顿
            if (seenDns.add("223.5.5.5")) builder.addDnsServer("223.5.5.5");
            if (seenDns.add("119.29.29.29")) builder.addDnsServer("119.29.29.29");

            boolean allowed = addAllowedGames(findInstalledArknights(), pkg -> {
                try {
                    builder.addAllowedApplication(pkg);
                    return true;
                } catch (PackageManager.NameNotFoundException ignored) {
                    return false;
                }
            });
            if (!allowed) {
                String msg = "未能添加明日方舟客户端，已停止本机抓包。请检查游戏安装状态和读取应用列表权限后重试";
                BattleCaptureState.setStatus(false, "error", msg);
                showToast(msg);
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return;
            }
            if ((currentRun == null || !currentRun.open) && !forceTakeover && blockExternalVpn(this)) {
                showToast(VPN_CONFLICT);
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return;
            }
            ParcelFileDescriptor established = builder.establish();
            if (established == null) {
                String msg = "无法建立本机 VPN 通道：请检查是否开启了其他应用的「始终开启的 VPN」，关闭后重试授权";
                BattleCaptureState.setStatus(false, "error", msg);
                showToast(msg);
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return;
            }
            Selector openedSelector;
            try {
                openedSelector = Selector.open();
            } catch (IOException selectorErr) {
                try { established.close(); } catch (IOException ignored) {}
                throw selectorErr;
            }
            final TunnelRun run = new TunnelRun(established, openedSelector);
            currentRun = run;
            active = this;
            registerPhysicalNetworkMonitor(cm, run);

            Thread reader = new Thread(() -> runTunReader(run), "prts-vpn-tun-in");
            reader.setDaemon(true);
            Thread reactor = new Thread(() -> runReactor(run), "prts-vpn-reactor");
            reactor.setDaemon(true);
            reader.start();
            reactor.start();

            BattleCaptureState.setStatus(true, "running", isLiteMode()
                ? "实时抓包已开启 · 仅代理明日方舟，进局自动采集血量、漏兜与首领伤害"
                : "实时抓包已开启 · 仅代理明日方舟，进局自动同步禁选、出怪与漏怪");
        } catch (Exception error) {
            shutdownTunnel("启动本机抓包失败：" + error.getMessage(), "error", true, true);
            stopSelf();
        }
    }

    // 查询到的游戏可能在加入白名单前被卸载。必须有实际加入的包，且不能在首个成功后跳过其他渠道。
    static boolean addAllowedGames(List<String> games, Predicate<String> tryAdd) {
        boolean added = false;
        for (String pkg : games) {
            if (tryAdd.test(pkg)) added = true;
        }
        return added;
    }

    private List<String> findInstalledArknights() {
        PackageManager pm = getPackageManager();
        List<String> found = new ArrayList<>();
        for (String pkg : ARKNIGHTS_PACKAGES) {
            try {
                pm.getPackageInfo(pkg, 0);
                found.add(pkg);
            } catch (PackageManager.NameNotFoundException ignored) {}
        }
        return found;
    }

    static boolean offerBoundedPacket(ConcurrentLinkedQueue<byte[]> queue, AtomicInteger queueSize, byte[] packet, int maxQueue) {
        if (queue == null || queueSize == null || packet == null || maxQueue <= 0) return false;
        if (queueSize.get() >= maxQueue) return false;
        if (queue.offer(packet)) {
            queueSize.incrementAndGet();
            return true;
        }
        return false;
    }

    static byte[] pollBoundedPacket(ConcurrentLinkedQueue<byte[]> queue, AtomicInteger queueSize) {
        if (queue == null || queueSize == null) return null;
        byte[] raw = queue.poll();
        if (raw != null) {
            queueSize.decrementAndGet();
        }
        return raw;
    }

    static void clearBoundedQueue(ConcurrentLinkedQueue<byte[]> queue, AtomicInteger queueSize) {
        if (queue != null) {
            while (queue.poll() != null) {
                if (queueSize != null) queueSize.decrementAndGet();
            }
        }
        if (queueSize != null) queueSize.set(0);
    }

    private void shutdownTunnel(String finalMessage, String finalStatus, boolean notifyToast, boolean checkLanKeepalive) {
        TunnelRun run = currentRun;
        currentRun = null;
        unregisterPhysicalNetworkMonitor();
        if (active == this) active = null;
        if (run != null) {
            run.closeTun();
            clearBoundedQueue(run.inboundPackets, run.inboundQueueSize);
            try { run.selector.wakeup(); } catch (Exception ignored) {}
        }
        if (finalMessage != null) {
            BattleCaptureState.setStatus(false, finalStatus != null ? finalStatus : "idle", finalMessage);
            if (notifyToast) showToast(finalMessage);
        } else if (BattleCaptureState.isRunning()) {
            BattleCaptureState.setStatus(false, "idle", "已停止本机实时抓包");
        }
        if (checkLanKeepalive) {
            LanHostServer.ensureKeepalive(getApplicationContext());
        }
    }

    interface TunRead {
        int awaitPacket() throws IOException, ErrnoException;
    }

    static int nextTunPacket(BooleanSupplier active, TunRead input)
            throws IOException, ErrnoException, InterruptedException {
        while (active.getAsBoolean()) {
            int len = input.awaitPacket();
            if (!active.getAsBoolean()) break;
            if (len != 0) return len;
            Thread.sleep(5L); // 即使驱动反复报可读但空读，也不能忙等。
        }
        return -1;
    }

    private static int pollTun(StructPollfd[] fds, byte[] buf) throws IOException, ErrnoException {
        try {
            if (Os.poll(fds, 1500) == 0) return 0;
            if (fds[1].revents != 0 || (fds[0].revents & OsConstants.POLLIN) == 0) return -1;
            return Os.read(fds[0].fd, buf, 0, buf.length);
        } catch (ErrnoException e) {
            if (e.errno == OsConstants.EAGAIN || e.errno == OsConstants.EINTR) return 0;
            throw e;
        }
    }

    private void runTunReader(TunnelRun run) {
        byte[] buf = new byte[PacketCodec.MAX_IPV4_LENGTH];
        try {
            ParcelFileDescriptor[] cancel = ParcelFileDescriptor.createPipe();
            try (ParcelFileDescriptor readEnd = cancel[0]; ParcelFileDescriptor writeEnd = cancel[1]) {
                run.cancelWriter = writeEnd;
                StructPollfd[] fds = {new StructPollfd(), new StructPollfd()};
                fds[0].fd = run.tunFd.getFileDescriptor();
                fds[1].fd = readEnd.getFileDescriptor();
                fds[0].events = fds[1].events = (short) OsConstants.POLLIN;
                BooleanSupplier active = () -> run.open && currentRun == run;
                TunRead input = () -> pollTun(fds, buf);
                int len;
                while ((len = nextTunPacket(active, input)) > 0) {
                    if (run.inboundQueueSize.get() >= MAX_INBOUND_QUEUE) continue;
                    byte[] copy = Arrays.copyOf(buf, len);
                    if (offerBoundedPacket(run.inboundPackets, run.inboundQueueSize, copy, MAX_INBOUND_QUEUE)) {
                        run.selector.wakeup();
                    }
                }
            }
        } catch (Throwable ignored) {
            // 读取异常或正常关闭
        } finally {
            if (run.open && currentRun == run) {
                shutdownTunnel("本机抓包通道已自动切回系统直连（不影响游戏运行），可点击「一键重连」", "error", true, true);
                stopSelf();
            }
        }
    }

    static long selectTimeout(Iterable<TcpSession> sessions, long disconnectedAt) {
        if (disconnectedAt > 0) return 200L;
        for (TcpSession session : sessions) {
            if (session.state != TcpSession.STATE_ESTABLISHED || !session.unacked.isEmpty()
                    || session.clientWindow == 0) return 200L;
        }
        return 1500L;
    }

    private void runReactor(TunnelRun run) {
        PacketCodec.ParsedPacket pkt = new PacketCodec.ParsedPacket();
        long lastSweep = System.currentTimeMillis();
        try {
            while (run.open && currentRun == run) {
                drainInbound(run, pkt);
                if (!run.selector.isOpen()) break;
                int ready = run.selector.select(selectTimeout(run.tcpSessions.values(), run.strongholdDisconnectedAtMs));
                if (!run.open || currentRun != run) break;
                if (ready > 0) {
                    Iterator<SelectionKey> it = run.selector.selectedKeys().iterator();
                    while (it.hasNext()) {
                        SelectionKey key = it.next();
                        it.remove();
                        if (!key.isValid()) continue;
                        Object att = key.attachment();
                        if (att instanceof TcpSession) {
                            handleTcpChannelEvent(run, (TcpSession) att, key);
                        } else if (att instanceof UdpSession) {
                            handleUdpChannelEvent(run, (UdpSession) att, key);
                        }
                    }
                }
                drainInbound(run, pkt);
                long now = System.currentTimeMillis();
                if (now - lastSweep >= 200L) {
                    lastSweep = now;
                    periodicMaintenance(run, now);
                }
            }
        } catch (Throwable error) {
            // 任何未预期异常（含 OOM）立即释放 TUN 描述符恢复游戏直连，绝不黑洞丢包
            if (run.open && currentRun == run) {
                shutdownTunnel("抓包引擎遇到异常已自动切回游戏直连保障不断线，可点「一键重连」恢复", "error", true, true);
                stopSelf();
            }
        } finally {
            closeAllSessions(run);
        }
    }

    private void drainInbound(TunnelRun run, PacketCodec.ParsedPacket pkt) {
        // 先消费出口变更再开新连接，避免回调与两次 drain 交错时误清理新网的连接。
        Network selected = run.physicalNetworks.active();
        if (!Objects.equals(selected, run.activePhysicalNet)) {
            run.activePhysicalNet = selected;
            run.consecutiveUpstreamFailures = 0;
            for (TcpSession s : new ArrayList<>(run.tcpSessions.values())) {
                if (s.state == TcpSession.STATE_CONNECTING) closeTcpSession(run, s, true);
            }
            // UDP（含 DNS）按四元组复用，下一包需在新出口重建。
            for (UdpSession u : new ArrayList<>(run.udpSessions.values())) closeUdpSession(run, u);
        }
        byte[] raw;
        while ((raw = pollBoundedPacket(run.inboundPackets, run.inboundQueueSize)) != null) {
            if (!PacketCodec.parse(raw, raw.length, pkt)) continue;
            if (pkt.protocol == PacketCodec.PROTO_TCP) {
                handleInboundTcp(run, raw, pkt);
            } else if (pkt.protocol == PacketCodec.PROTO_UDP) {
                handleInboundUdp(run, raw, pkt);
            }
        }
    }

    private void evictOldestUdpIfFull(TunnelRun run) {
        if (run.udpSessions.size() < MAX_UDP_SESSIONS) return;
        UdpSession oldest = null;
        for (UdpSession u : run.udpSessions.values()) {
            if (oldest == null || u.lastActiveAt < oldest.lastActiveAt) oldest = u;
        }
        if (oldest != null) closeUdpSession(run, oldest);
    }

    private void evictOldestTcpIfFull(TunnelRun run) {
        if (run.tcpSessions.size() < MAX_TCP_SESSIONS) return;
        TcpSession oldest = evictionCandidate(run.tcpSessions.values());
        // 硬上限下必须立即腾位，静默回收，不能发 FIN 后马上丢掉等待 ACK 的状态。
        if (oldest != null) closeTcpSession(run, oldest, false);
    }

    static TcpSession evictionCandidate(Iterable<TcpSession> sessions) {
        TcpSession oldest = null;
        for (TcpSession s : sessions) {
            if (s.sawStrongholdEvent) continue;
            if (oldest == null || (s.isClosing() && !oldest.isClosing())
                    || (s.isClosing() == oldest.isClosing() && s.lastActiveAt < oldest.lastActiveAt)) {
                oldest = s;
            }
        }
        return oldest;
    }

    private void handleInboundUdp(TunnelRun run, byte[] raw, PacketCodec.ParsedPacket pkt) {
        SessionKey key = new SessionKey(pkt.srcIp, pkt.srcPort, pkt.dstIp, pkt.dstPort);
        UdpSession session = run.udpSessions.get(key);
        long now = System.currentTimeMillis();
        if (session == null) {
            evictOldestUdpIfFull(run);
            DatagramChannel ch = null;
            try {
                ch = DatagramChannel.open();
                ch.configureBlocking(false);
                if (!protect(ch.socket())) {
                    ch.close();
                    return;
                }
                if (run.activePhysicalNet != null) {
                    try { run.activePhysicalNet.bindSocket(ch.socket()); }
                    catch (IOException | SecurityException ignored) {} // 掉网竞态下保留 protect 直连。
                }
                ch.connect(new InetSocketAddress(PacketCodec.toInetAddress(pkt.dstIp), pkt.dstPort));
                session = new UdpSession(key, ch, now);
                session.selectionKey = ch.register(run.selector, SelectionKey.OP_READ, session);
                run.udpSessions.put(key, session);
            } catch (IOException | SecurityException ignored) {
                if (ch != null) try { ch.close(); } catch (IOException ignoredClose) {}
                return;
            }
        }
        session.lastActiveAt = now;
        try {
            // 一个 write 对应一个数据报，不能按 TCP 流拆写余下字节。
            session.channel.write(ByteBuffer.wrap(raw, pkt.payloadOffset, pkt.payloadLength));
        } catch (IOException ignored) {
            closeUdpSession(run, session);
        }
    }

    private void handleUdpChannelEvent(TunnelRun run, UdpSession session, SelectionKey key) {
        if (!key.isReadable()) return;
        run.udpBuf.clear();
        try {
            if (session.channel.receive(run.udpBuf) == null) return;
            int n = run.udpBuf.position();
            session.lastActiveAt = System.currentTimeMillis();
            byte[] reply = PacketCodec.buildUdpPacket(
                session.key.dstIp, session.key.dstPort,
                session.key.srcIp, session.key.srcPort,
                run.udpBuf.array(), 0, n
            );
            writeTun(run, reply);
        } catch (IOException ignored) {
            closeUdpSession(run, session);
        }
    }

    static void configureTcpChannel(SocketChannel ch) throws IOException {
        ch.configureBlocking(false);
        ch.socket().setTcpNoDelay(true);
        ch.socket().setKeepAlive(true);
    }

    private void handleInboundTcp(TunnelRun run, byte[] raw, PacketCodec.ParsedPacket pkt) {
        SessionKey key = new SessionKey(pkt.srcIp, pkt.srcPort, pkt.dstIp, pkt.dstPort);
        TcpSession session = run.tcpSessions.get(key);
        boolean syn = (pkt.tcpFlags & PacketCodec.TCP_SYN) != 0;
        boolean ack = (pkt.tcpFlags & PacketCodec.TCP_ACK) != 0;
        boolean fin = (pkt.tcpFlags & PacketCodec.TCP_FIN) != 0;
        boolean rst = (pkt.tcpFlags & PacketCodec.TCP_RST) != 0;
        long now = System.currentTimeMillis();

        if (rst) {
            if (session != null) closeTcpSession(run, session, false);
            return;
        }

        if (syn && !ack) {
            // 新连接或客户端重发 SYN
            if (session != null) {
                if (session.state == TcpSession.STATE_CONNECTING && session.clientIsn == pkt.tcpSeq) {
                    return; // 正在连上游，忽略重复 SYN
                }
                if (session.state == TcpSession.STATE_SYN_RECEIVED && session.clientIsn == pkt.tcpSeq) {
                    sendTcp(run, session, session.serverIsn, session.clientNextSeq, PacketCodec.TCP_SYN | PacketCodec.TCP_ACK, null, 0, 0);
                    return;
                }
                closeTcpSession(run, session, false);
            }
            evictOldestTcpIfFull(run);
            if (run.tcpSessions.size() >= MAX_TCP_SESSIONS) return;
            SocketChannel ch = null;
            try {
                ch = SocketChannel.open();
                configureTcpChannel(ch);
                if (!protect(ch.socket())) {
                    ch.close();
                    sendRstForPacket(run, pkt);
                    noteUpstreamFailure(run);
                    return;
                }
                if (run.activePhysicalNet != null) {
                    try { run.activePhysicalNet.bindSocket(ch.socket()); }
                    catch (IOException | SecurityException ignored) {}
                }
                boolean inspect = pkt.dstPort != 80 && pkt.dstPort != 443;
                int serverIsn = random.nextInt();
                session = new TcpSession(key, ch, pkt.tcpSeq, serverIsn, inspect, now);
                session.negotiateSyn(pkt);
                boolean connected = ch.connect(new InetSocketAddress(PacketCodec.toInetAddress(pkt.dstIp), pkt.dstPort));
                if (connected) {
                    run.consecutiveUpstreamFailures = 0;
                    onTcpConnected(run, session);
                } else {
                    session.selectionKey = ch.register(run.selector, SelectionKey.OP_CONNECT, session);
                }
                run.tcpSessions.put(key, session);
            } catch (IOException | SecurityException ignored) {
                if (ch != null) try { ch.close(); } catch (IOException ignoredClose) {}
                sendRstForPacket(run, pkt);
                noteUpstreamFailure(run);
            }
            return;
        }

        if (session == null) {
            // 孤立段直接回 RST 让客户端干净重连
            sendRstForPacket(run, pkt);
            return;
        }

        if (session.state == TcpSession.STATE_CONNECTING) return;
        if (session.state == TcpSession.STATE_SYN_RECEIVED && (!ack || pkt.tcpAck != session.serverSeq)) return;
        session.lastActiveAt = now;
        boolean sameWindow = session.updateClientWindow(pkt);
        if (ack) {
            processClientAck(run, session, pkt.tcpAck, sameWindow && session.clientWindow > 0 && pkt.payloadLength == 0 && !fin);
            if (session.state == TcpSession.STATE_SYN_RECEIVED) {
                session.state = TcpSession.STATE_ESTABLISHED;
            }
        }

        if (pkt.payloadLength > 0 && !session.clientFinReceived && !session.idleClosing) {
            queueClientPayload(session, raw, pkt.payloadOffset, pkt.payloadLength, pkt.tcpSeq);
            if (session.sawStrongholdEvent) run.strongholdDisconnectedAtMs = 0L;
            sendTcp(run, session, session.serverSeq, session.clientNextSeq, PacketCodec.TCP_ACK, null, 0, 0);
        }

        if (fin && !session.clientFinReceived) {
            int finSeq = pkt.tcpSeq + pkt.payloadLength;
            if (finSeq == session.clientNextSeq) {
                session.clientFinReceived = true;
                session.clientNextSeq += 1;
                sendTcp(run, session, session.serverSeq, session.clientNextSeq, PacketCodec.TCP_ACK, null, 0, 0);
                tryShutdownUpstreamOutput(session);
                noteStrongholdClosing(run, session);
            }
        }

        if (session.clientFinReceived && session.serverFinSent && session.unacked.isEmpty()) {
            closeTcpSession(run, session, false);
        } else {
            updateTcpInterest(session);
        }
    }

    private void onTcpConnected(TunnelRun run, TcpSession session) throws IOException {
        session.state = TcpSession.STATE_SYN_RECEIVED;
        session.lastActiveAt = System.currentTimeMillis();
        session.selectionKey = session.channel.register(run.selector, 0, session);
        sendTcp(run, session, session.serverIsn, session.clientNextSeq, PacketCodec.TCP_SYN | PacketCodec.TCP_ACK, null, 0, 0);
        session.serverSeq = session.serverIsn + 1;
        session.clientAckedSeq = session.serverIsn;
    }

    private void noteUpstreamFailure(TunnelRun run) {
        run.consecutiveUpstreamFailures++;
        if (run.consecutiveUpstreamFailures >= MAX_CONSECUTIVE_UPSTREAM_FAILURES && run.open && currentRun == run) {
            run.consecutiveUpstreamFailures = 0;
            // 连续无法保护/直连上游说明系统 VPN 路由冲突或断网，立即关闭 TUN 让游戏走系统直连不断线
            shutdownTunnel(
                "检测到网络切换或加速器冲突，已自动切回游戏直连保障不断线；网络恢复后可点「一键重连」",
                "error",
                true,
                true
            );
            stopSelf();
        }
    }

    private void handleTcpChannelEvent(TunnelRun run, TcpSession session, SelectionKey key) {
        try {
            if (key.isConnectable()) {
                if (session.channel.finishConnect()) {
                    run.consecutiveUpstreamFailures = 0;
                    onTcpConnected(run, session);
                }
                return;
            }
            if (key.isWritable()) {
                if (flushUpstreamWrites(session)) {
                    sendTcp(run, session, session.serverSeq, session.clientNextSeq, PacketCodec.TCP_ACK, null, 0, 0);
                }
                updateTcpInterest(session);
            }
            if (key.isValid() && key.isReadable()) {
                readDownstream(run, session);
            }
        } catch (IOException ignored) {
            if (session.state == TcpSession.STATE_CONNECTING) noteUpstreamFailure(run);
            closeTcpSession(run, session, true);
        }
    }

    static void queueClientPayload(TcpSession session, byte[] raw, int off, int len, int seq) {
        int diff = seqDiff(seq, session.clientNextSeq);
        int room = session.receiveRoom();
        // 先丢弃全重叠及窗外段，尤其不能对 Integer.MIN_VALUE 直接取负。
        if (room <= 0 || diff <= -len || diff >= room) return;
        len = Math.min(len, room - diff);
        if (diff > 0) {
            byte[] old = session.outOfOrder.get(seq);
            if (old == null ? session.outOfOrder.size() < 32 : old.length < len) {
                session.outOfOrder.put(seq, Arrays.copyOfRange(raw, off, off + len));
            }
            return;
        }
        enqueueUpstreamData(session, raw, off - diff, len + diff);
        while (!session.outOfOrder.isEmpty()) {
            Map.Entry<Integer, byte[]> first = session.outOfOrder.firstEntry();
            int d = seqDiff(first.getKey(), session.clientNextSeq);
            if (d > 0) break;
            session.outOfOrder.pollFirstEntry();
            byte[] seg = first.getValue();
            if (d > -seg.length) enqueueUpstreamData(session, seg, -d, seg.length + d);
        }
    }

    private static void enqueueUpstreamData(TcpSession session, byte[] buf, int off, int len) {
        byte[] copy = Arrays.copyOfRange(buf, off, off + len);
        session.upQueue.addLast(ByteBuffer.wrap(copy));
        session.queuedUpstreamBytes += len;
        session.clientNextSeq += len;
        if (session.decoder != null) {
            BattleCaptureState.notePacket();
            List<StrongholdWireDecoder.Event> events = session.decoder.feed(StrongholdWireDecoder.DIR_UP, copy, 0, len);
            if (!events.isEmpty()) {
                session.sawStrongholdEvent = true;
                for (StrongholdWireDecoder.Event ev : events) BattleCaptureState.accept(ev, !session.isClosing());
            }
        }
    }

    // 返回是否需要主动发窗口更新，不能等零窗客户端先发数据。
    static boolean flushUpstreamWrites(TcpSession session) throws IOException {
        int oldWindow = session.advertisedWindow(PacketCodec.TCP_ACK);
        while (!session.upQueue.isEmpty()) {
            ByteBuffer head = session.upQueue.peekFirst();
            int written = session.channel.write(head);
            if (written <= 0) break;
            session.queuedUpstreamBytes -= written;
            if (!head.hasRemaining()) session.upQueue.pollFirst();
        }
        if (session.clientFinReceived || session.idleClosing) {
            tryShutdownUpstreamOutput(session);
            return false;
        }
        return oldWindow < MSS && session.advertisedWindow(PacketCodec.TCP_ACK) > oldWindow;
    }

    private static void tryShutdownUpstreamOutput(TcpSession session) {
        if (!session.upShutdownSent && session.upQueue.isEmpty()) {
            session.upShutdownSent = true;
            try { session.channel.shutdownOutput(); } catch (IOException ignored) {}
        }
    }

    static boolean canReadDownstream(int clientWindow, int inFlightBytes) {
        return maxReadDownstream(clientWindow, inFlightBytes, MAX_TCP_INFLIGHT) > 0;
    }

    static int maxReadDownstream(int clientWindow, int inFlightBytes, int capacity) {
        if (capacity <= 0 || inFlightBytes < 0 || clientWindow <= inFlightBytes) return 0;
        int room = Math.min(MAX_TCP_INFLIGHT, clientWindow) - inFlightBytes;
        // 大窗保留原有的整段背压；对端本就只有小窗时允许逐字节前进。
        if (clientWindow >= 3 * MSS && room < MSS) return 0;
        return Math.min(capacity, room);
    }

    private void readDownstream(TunnelRun run, TcpSession session) throws IOException {
        if (session.serverFinSent) return;
        int maxRead = maxReadDownstream(session.clientWindow, session.inFlightBytes, run.ioBuf.capacity());
        if (maxRead <= 0) {
            updateTcpInterest(session);
            return;
        }
        run.ioBuf.clear();
        run.ioBuf.limit(maxRead);
        int n = session.channel.read(run.ioBuf);
        if (n < 0) {
            writeTun(run, session.startFin(System.currentTimeMillis(), false));
            noteStrongholdClosing(run, session);
            updateTcpInterest(session);
            return;
        }
        if (n == 0) return;
        session.lastActiveAt = System.currentTimeMillis();
        byte[] data = run.ioBuf.array();
        if (session.decoder != null) {
            BattleCaptureState.notePacket();
            List<StrongholdWireDecoder.Event> events = session.decoder.feed(StrongholdWireDecoder.DIR_DOWN, data, 0, n);
            if (!events.isEmpty()) {
                session.sawStrongholdEvent = true;
                run.strongholdDisconnectedAtMs = 0L;
                for (StrongholdWireDecoder.Event ev : events) BattleCaptureState.accept(ev, !session.isClosing());
            }
        }
        int offset = 0;
        long now = System.currentTimeMillis();
        while (offset < n) {
            int chunk = Math.min(session.clientMss, n - offset);
            boolean last = (offset + chunk >= n);
            int segSeq = session.serverSeq;
            int flags = PacketCodec.TCP_ACK | (last ? PacketCodec.TCP_PSH : 0);
            sendTcp(run, session, segSeq, session.clientNextSeq, flags, data, offset, chunk);
            byte[] copy = new byte[chunk];
            System.arraycopy(data, offset, copy, 0, chunk);
            session.track(new SentSegment(segSeq, copy, false, now));
            session.serverSeq += chunk;
            offset += chunk;
        }
        updateTcpInterest(session);
    }

    private void processClientAck(TunnelRun run, TcpSession session, int ackNum, boolean pureAck) {
        if (session.advanceAck(ackNum)) return;
        if (pureAck && ackNum == session.clientAckedSeq && !session.unacked.isEmpty()) {
            session.dupAckCount++;
            if (session.dupAckCount == 3) {
                retransmitHead(run, session, System.currentTimeMillis());
            }
        }
    }

    private void retransmitHead(TunnelRun run, TcpSession session, long now) {
        SentSegment head = session.unacked.peekFirst();
        if (head == null || head.retries >= MAX_RETRIES) return;
        head.retries++;
        head.sentAt = now;
        if (head.isFin) {
            sendTcp(run, session, head.seq, session.clientNextSeq, PacketCodec.TCP_FIN | PacketCodec.TCP_ACK, null, 0, 0);
        } else {
            sendTcp(run, session, head.seq, session.clientNextSeq, PacketCodec.TCP_ACK | PacketCodec.TCP_PSH,
                head.data, head.offset, Math.min(head.seqLen(), session.clientWindow));
        }
    }

    private void updateTcpInterest(TcpSession session) {
        SelectionKey sk = session.selectionKey;
        if (sk == null || !sk.isValid()) return;
        if (session.state == TcpSession.STATE_CONNECTING) {
            sk.interestOps(SelectionKey.OP_CONNECT);
            return;
        }
        int ops = 0;
        if (!session.upQueue.isEmpty()) ops |= SelectionKey.OP_WRITE;
        if (session.state == TcpSession.STATE_ESTABLISHED && !session.serverFinSent) {
            if (canReadDownstream(session.clientWindow, session.inFlightBytes)) ops |= SelectionKey.OP_READ;
        }
        if (sk.interestOps() != ops) sk.interestOps(ops);
    }

    static void noteStrongholdClosing(TcpSession closing, Iterable<TcpSession> sessions) {
        if (!closing.sawStrongholdEvent) return;
        for (TcpSession other : sessions) {
            if (other.sawStrongholdEvent && !other.isClosing()) return;
        }
        BattleCaptureState.noteGameConnectionClosing();
    }

    private void noteStrongholdClosing(TunnelRun run, TcpSession session) {
        if (run.open && currentRun == run) noteStrongholdClosing(session, run.tcpSessions.values());
    }

    // 半关闭只暂隐；正式终局仍等所有卫戍连接回收后再宽限 3 秒。
    private boolean hasStrongholdSession(TunnelRun run) {
        for (TcpSession session : run.tcpSessions.values()) if (session.sawStrongholdEvent) return true;
        return false;
    }

    enum TcpMaintenance { KEEP, PROBE, RETRANSMIT, FIN, RESET, CLOSE }

    static TcpMaintenance maintenanceAction(TcpSession s, long now) {
        long idle = now - s.lastActiveAt;
        if (s.state == TcpSession.STATE_CONNECTING) {
            return idle >= TCP_CONNECT_TIMEOUT_MS ? TcpMaintenance.RESET : TcpMaintenance.KEEP;
        }
        if (s.state == TcpSession.STATE_SYN_RECEIVED) {
            return idle >= TCP_CONNECT_TIMEOUT_MS ? TcpMaintenance.CLOSE : TcpMaintenance.KEEP;
        }
        SentSegment head = s.unacked.peekFirst();
        boolean retryDue = s.clientWindow > 0 && head != null
            && now - head.sentAt >= (RTO_BASE_MS << Math.min(head.retries, 3));
        if (retryDue && head.retries >= MAX_RETRIES) return TcpMaintenance.RESET;
        if (s.serverFinSent && idle >= TCP_CLOSING_MS) return TcpMaintenance.CLOSE;
        if (!s.serverFinSent && idle >= (s.clientFinReceived ? TCP_CLOSING_MS : TCP_IDLE_MS)) {
            return TcpMaintenance.FIN;
        }
        if (retryDue) return TcpMaintenance.RETRANSMIT;
        if (s.clientWindow == 0 && !s.serverFinSent && now - s.lastProbeAt >= 3200L) return TcpMaintenance.PROBE;
        return TcpMaintenance.KEEP;
    }

    private void periodicMaintenance(TunnelRun run, long now) {
        if (run.open && currentRun == run && run.strongholdDisconnectedAtMs > 0L
                && now - run.strongholdDisconnectedAtMs >= 3000L && !hasStrongholdSession(run)) {
            run.strongholdDisconnectedAtMs = 0L;
            BattleCaptureState.noteGameConnectionClosed();
        }
        Map<TcpSession, TcpMaintenance> toCloseTcp = null;
        for (TcpSession s : run.tcpSessions.values()) {
            TcpMaintenance action = maintenanceAction(s, now);
            switch (action) {
                case CLOSE:
                case RESET:
                    if (toCloseTcp == null) toCloseTcp = new HashMap<>();
                    toCloseTcp.put(s, action);
                    if (s.state == TcpSession.STATE_CONNECTING) noteUpstreamFailure(run);
                    continue;
                case FIN:
                    writeTun(run, s.startFin(now, true));
                    noteStrongholdClosing(run, s);
                    break;
                case RETRANSMIT:
                    retransmitHead(run, s, now);
                    break;
                case PROBE:
                    // 已确认序号之前的一字节只请求当前窗口，不消费新序号。
                    sendTcp(run, s, s.clientAckedSeq - 1, s.clientNextSeq, PacketCodec.TCP_ACK, WINDOW_PROBE, 0, 1);
                    s.lastProbeAt = now;
                    break;
                case KEEP:
                    break;
            }
            updateTcpInterest(s);
        }
        if (toCloseTcp != null) {
            for (Map.Entry<TcpSession, TcpMaintenance> entry : toCloseTcp.entrySet()) {
                closeTcpSession(run, entry.getKey(), entry.getValue() == TcpMaintenance.RESET);
            }
        }

        List<UdpSession> toCloseUdp = null;
        for (UdpSession u : run.udpSessions.values()) {
            if (now - u.lastActiveAt > UDP_IDLE_MS) {
                if (toCloseUdp == null) toCloseUdp = new ArrayList<>();
                toCloseUdp.add(u);
            }
        }
        if (toCloseUdp != null) {
            for (UdpSession u : toCloseUdp) closeUdpSession(run, u);
        }
    }

    private void closeTcpSession(TunnelRun run, TcpSession session, boolean sendRst) {
        if (run.tcpSessions.remove(session.key, session) && session.sawStrongholdEvent && run.open) {
            noteStrongholdClosing(run, session);
            if (!hasStrongholdSession(run)) run.strongholdDisconnectedAtMs = System.currentTimeMillis();
        }
        session.clearUnacked();
        if (sendRst) {
            sendTcp(run, session, session.serverSeq, session.clientNextSeq, PacketCodec.TCP_RST | PacketCodec.TCP_ACK, null, 0, 0);
        }
        if (session.selectionKey != null) session.selectionKey.cancel();
        try { session.channel.close(); } catch (IOException ignored) {}
    }

    private void closeUdpSession(TunnelRun run, UdpSession session) {
        run.udpSessions.remove(session.key);
        if (session.selectionKey != null) session.selectionKey.cancel();
        try { session.channel.close(); } catch (IOException ignored) {}
    }

    private void closeAllSessions(TunnelRun run) {
        clearBoundedQueue(run.inboundPackets, run.inboundQueueSize);
        for (TcpSession s : new ArrayList<>(run.tcpSessions.values())) closeTcpSession(run, s, false);
        run.strongholdDisconnectedAtMs = 0L;
        for (UdpSession u : new ArrayList<>(run.udpSessions.values())) closeUdpSession(run, u);
        try { run.selector.close(); } catch (IOException ignored) {}
    }

    private void sendTcp(TunnelRun run, TcpSession s, int seq, int ack, int flags, byte[] data, int off, int len) {
        writeTun(run, s.packet(seq, ack, flags, data, off, len));
    }

    private void sendRstForPacket(TunnelRun run, PacketCodec.ParsedPacket pkt) {
        writeTun(run, PacketCodec.buildRstReplyForOrphanPacket(pkt));
    }

    private void writeTun(TunnelRun run, byte[] pkt) {
        if (run == null || !run.open) return;
        try {
            run.tunOut.write(pkt);
        } catch (IOException ignored) {}
    }

    private static int seqDiff(int a, int b) { return a - b; }

    private static int compareSeq(int a, int b) {
        // 仅在同一接收窗内排序。相距恰好半圈的序号不入队，仍保证比较器反对称。
        int diff = seqDiff(a, b);
        return diff == Integer.MIN_VALUE ? Integer.compareUnsigned(a, b) : Integer.compare(diff, 0);
    }

    static final class SessionKey {
        final int srcIp, srcPort, dstIp, dstPort;
        SessionKey(int srcIp, int srcPort, int dstIp, int dstPort) {
            this.srcIp = srcIp; this.srcPort = srcPort; this.dstIp = dstIp; this.dstPort = dstPort;
        }
        @Override public boolean equals(Object o) {
            if (!(o instanceof SessionKey)) return false;
            SessionKey k = (SessionKey) o;
            return srcIp == k.srcIp && srcPort == k.srcPort && dstIp == k.dstIp && dstPort == k.dstPort;
        }
        @Override public int hashCode() {
            int h = srcIp;
            h = 31 * h + srcPort;
            h = 31 * h + dstIp;
            h = 31 * h + dstPort;
            return h;
        }
    }

    static final class SentSegment {
        int seq;
        int offset;
        final byte[] data;
        final boolean isFin;
        long sentAt;
        int retries;
        SentSegment(int seq, byte[] data, boolean isFin, long sentAt) {
            this.seq = seq; this.data = data; this.isFin = isFin; this.sentAt = sentAt;
        }
        int seqLen() { return isFin ? 1 : (data != null ? data.length - offset : 0); }
    }

    static final class TcpSession {
        static final int STATE_CONNECTING = 0;
        static final int STATE_SYN_RECEIVED = 1;
        static final int STATE_ESTABLISHED = 2;

        final SessionKey key;
        final SocketChannel channel;
        final int clientIsn;
        final int serverIsn;
        boolean sawStrongholdEvent;
        final StrongholdWireDecoder decoder;
        SelectionKey selectionKey;
        int state = STATE_CONNECTING;
        int clientNextSeq;
        int serverSeq;
        int clientAckedSeq;
        int clientWindow = 65535;
        int clientWindowScale;
        int serverWindowScale;
        int clientMss = MSS;
        int dupAckCount = 0;
        boolean clientFinReceived = false;
        boolean upShutdownSent = false;
        boolean serverFinSent = false;
        boolean idleClosing;
        long lastActiveAt;
        final ArrayDeque<ByteBuffer> upQueue = new ArrayDeque<>();
        int queuedUpstreamBytes;
        int inFlightBytes = 0;
        long lastProbeAt;
        final ArrayDeque<SentSegment> unacked = new ArrayDeque<>();
        final TreeMap<Integer, byte[]> outOfOrder = new TreeMap<>(StrongholdVpnService::compareSeq);

        TcpSession(SessionKey key, SocketChannel channel, int clientIsn, int serverIsn, boolean inspect, long now) {
            this.key = key;
            this.channel = channel;
            this.clientIsn = clientIsn;
            this.serverIsn = serverIsn;
            this.clientNextSeq = clientIsn + 1;
            this.serverSeq = serverIsn;
            this.clientAckedSeq = serverIsn;
            this.decoder = inspect ? new StrongholdWireDecoder() : null;
            this.lastActiveAt = now;
        }

        void negotiateSyn(PacketCodec.ParsedPacket syn) {
            clientMss = syn.tcpMss > 0 ? Math.min(MSS, syn.tcpMss) : 536;
            clientWindowScale = Math.max(0, syn.tcpWindowScale);
            serverWindowScale = syn.tcpWindowScale == PacketCodec.NO_WINDOW_SCALE ? 0 : SERVER_WINDOW_SCALE;
            updateClientWindow(syn);
        }

        boolean updateClientWindow(PacketCodec.ParsedPacket pkt) {
            int before = clientWindow;
            int shift = (pkt.tcpFlags & PacketCodec.TCP_SYN) == 0 ? clientWindowScale : 0;
            clientWindow = pkt.tcpWindow << shift;
            return before == clientWindow;
        }

        int receiveRoom() {
            return Math.min(MAX_TCP_INFLIGHT, 65535 << serverWindowScale) - queuedUpstreamBytes;
        }

        int advertisedWindow(int flags) {
            int shift = (flags & PacketCodec.TCP_SYN) == 0 ? serverWindowScale : 0;
            return Math.min(65535, receiveRoom() >>> shift);
        }

        byte[] packet(int seq, int ack, int flags, byte[] data, int off, int len) {
            return PacketCodec.buildTcpPacket(key.dstIp, key.dstPort, key.srcIp, key.srcPort,
                seq, ack, flags, advertisedWindow(flags),
                serverWindowScale == 0 ? PacketCodec.NO_WINDOW_SCALE : serverWindowScale, data, off, len);
        }

        boolean isClosing() { return clientFinReceived || serverFinSent; }

        byte[] startFin(long now, boolean idle) {
            serverFinSent = true;
            idleClosing = idle;
            lastActiveAt = now;
            if (idle) tryShutdownUpstreamOutput(this);
            int finSeq = serverSeq++;
            track(new SentSegment(finSeq, null, true, now));
            return packet(finSeq, clientNextSeq, PacketCodec.TCP_FIN | PacketCodec.TCP_ACK, null, 0, 0);
        }

        void track(SentSegment seg) {
            unacked.addLast(seg);
            if (seg.data != null) inFlightBytes += seg.data.length;
        }

        boolean advanceAck(int ackNum) {
            if (seqDiff(ackNum, clientAckedSeq) <= 0 || seqDiff(ackNum, serverSeq) > 0) return false;
            clientAckedSeq = ackNum;
            dupAckCount = 0;
            while (!unacked.isEmpty()) {
                SentSegment seg = unacked.peekFirst();
                int acknowledged = seqDiff(ackNum, seg.seq);
                if (acknowledged >= seg.seqLen()) {
                    removeHead();
                } else {
                    // 部分 ACK 也要释放窗口，重传只从尚未确认的字节开始。
                    if (acknowledged > 0) {
                        seg.offset += acknowledged;
                        seg.seq = ackNum;
                        inFlightBytes -= acknowledged;
                    }
                    break;
                }
            }
            return true;
        }

        void removeHead() {
            SentSegment seg = unacked.removeFirst();
            if (seg.data != null) inFlightBytes -= seg.seqLen();
        }

        void clearUnacked() {
            unacked.clear();
            inFlightBytes = 0;
        }
    }

    private static final class UdpSession {
        final SessionKey key;
        final DatagramChannel channel;
        SelectionKey selectionKey;
        long lastActiveAt;
        UdpSession(SessionKey key, DatagramChannel channel, long now) {
            this.key = key; this.channel = channel; this.lastActiveAt = now;
        }
    }
}
