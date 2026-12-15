package com.prts.stronghold.mobile;

import android.content.Context;
import android.content.Intent;
import java.io.File;
import java.io.FileInputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.BindException;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import java.io.IOException;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import org.json.JSONArray;
import org.json.JSONObject;

final class LanHostServer {
    static final int DEFAULT_PORT = 39527;
    private static final Object LOCK = new Object();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Map<String, List<Long>> FAILURES = new HashMap<>();
    private static final Map<String, Long> PEERS = new HashMap<>();
    private static final ExecutorService CLIENT_POOL = Executors.newFixedThreadPool(4, r -> {
        Thread t = new Thread(r, "PRTS-LanHost-Worker");
        t.setDaemon(true);
        return t;
    });
    private static ServerSocket server;
    private static volatile boolean enabled;
    private static int port = DEFAULT_PORT;
    private static String pin = newPin();
    private static final AtomicLong seq = new AtomicLong(1);
    private static long lastSyncAt;
    private static String error = "";
    private static String product = "";
    private static String productName = "";
    private static String guideJson = "{\"currentRound\":1,\"bannedCovenants\":[],\"selectedCompId\":\"\",\"compTitle\":\"\",\"paceTip\":\"\"}";

    private LanHostServer() {}

    static boolean isPrivateLanIpv4(String ip) {
        if (ip == null) return false;
        if ("127.0.0.1".equals(ip)) return true;
        String[] fields = ip.split("\\.", -1);
        if (fields.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!fields[i].matches("0|[1-9][0-9]{0,2}")) return false;
            octets[i] = Integer.parseInt(fields[i]);
            if (octets[i] > 255) return false;
        }
        return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168)
                || (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
    }

    static boolean isExcludedInterfaceName(String name) {
        return name != null && name.toLowerCase(Locale.ROOT).matches("^(tun|tap|ppp|dummy|rmnet|ccmni|clat|lo).*");
    }

    static List<String> listLocalAddresses() {
        List<String[]> found = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                String name = network.getName();
                if (!network.isUp() || network.isLoopback() || isExcludedInterfaceName(name)) continue;
                Enumeration<InetAddress> addresses = network.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    String ip = address.getHostAddress();
                    if (address instanceof Inet4Address && isPrivateLanIpv4(ip)) found.add(new String[] {name, ip});
                }
            }
        } catch (Exception ignored) {}
        Collections.sort(found, Comparator.comparingInt(item -> interfacePriority(item[0])));
        List<String> result = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (String[] item : found) if (seen.add(item[1])) result.add(item[1]);
        return result;
    }

    private static int interfacePriority(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.startsWith("wlan") || lower.startsWith("ap") || lower.startsWith("swlan")) return 0;
        if (lower.startsWith("rndis") || lower.startsWith("usb") || lower.startsWith("eth")) return 1;
        return 2;
    }

    static void ensureKeepalive(Context context) {
        if (context == null || !enabled) return;
        Context app = context.getApplicationContext();
        if (!StrongholdVpnService.isRunning() && !OverlayService.isServiceRunning()) {
            try {
                app.startForegroundService(new Intent(app, OverlayService.class).setAction(OverlayService.HOST_KEEPALIVE));
            } catch (RuntimeException failure) {
                synchronized (LOCK) {
                    error = "副屏主机仍在运行，但后台保活续起失败：" + failure.getMessage();
                }
            }
        }
    }

    static String setEnabled(Context context, boolean value) {
        Context app = context.getApplicationContext();
        String state = setListening(value, app.getString(R.string.product_id), app.getString(R.string.app_name),
                name -> openWebAsset(HotUpdateManager.getInstance(app).currentSlot(), app.getAssets()::open, name));
        if (!value) OverlayService.releaseHostKeepalive();
        else if (enabled && !StrongholdVpnService.isRunning() && !OverlayService.isServiceRunning()) {
            try {
                app.startForegroundService(new Intent(app, OverlayService.class).setAction(OverlayService.HOST_KEEPALIVE));
            } catch (RuntimeException failure) {
                synchronized (LOCK) {
                    error = "主机已启动，后台保活失败：" + failure.getMessage();
                    return getStateLocked().toString();
                }
            }
        }
        return state;
    }

    static boolean isEnabled() { return enabled; }

    static String setListening(boolean value, String productId, String displayName, HotUpdateManager.Assets assets) {
        synchronized (LOCK) {
            if (!value) {
                enabled = false;
                PEERS.clear();
                if (server != null) try { server.close(); } catch (Exception ignored) {}
                server = null;
                FAILURES.clear();
                lastSyncAt = 0;
                error = "";
                return getStateLocked().toString();
            }
            if (enabled && server != null) return getStateLocked().toString();
            try {
                product = productId;
                productName = displayName;
                ServerSocket socket = bindSocket();
                server = socket;
                port = socket.getLocalPort();
                enabled = true;
                error = "";
                pin = newPin();
                Thread worker = new Thread(() -> serve(socket, assets), "PRTS-LanHost");
                worker.setDaemon(true);
                worker.start();
            } catch (Exception failure) {
                enabled = false;
                error = failure.getMessage() == null ? "局域网主机启动失败" : failure.getMessage();
            }
            return getStateLocked().toString();
        }
    }

    private static ServerSocket bindSocket() throws IOException {
        ServerSocket socket = new ServerSocket();
        try {
            socket.setReuseAddress(true);
            try { socket.bind(new java.net.InetSocketAddress("0.0.0.0", DEFAULT_PORT)); }
            catch (BindException occupied) { socket.bind(new java.net.InetSocketAddress("0.0.0.0", 0)); }
            return socket;
        } catch (IOException error) {
            socket.close();
            throw error;
        }
    }

    static String refreshPin() {
        synchronized (LOCK) {
            String previous = pin;
            do { pin = newPin(); } while (pin.equals(previous));
            PEERS.clear();
            FAILURES.clear();
            seq.incrementAndGet();
            return getStateLocked().toString();
        }
    }

    static void syncGuide(String raw) {
        try {
            JSONObject incoming = new JSONObject(raw == null ? "{}" : raw);
            JSONObject next = new JSONObject();
            next.put("bannedCovenants", incoming.optJSONArray("bannedCovenants") == null ? new JSONArray() : incoming.optJSONArray("bannedCovenants"));
            next.put("currentRound", incoming.optInt("currentRound", 1));
            next.put("selectedCompId", incoming.optString("selectedCompId", ""));
            next.put("compTitle", incoming.optString("compTitle", ""));
            next.put("paceTip", OverlayService.cleanDerivedPrefix(incoming.optString("paceTip", "")));
            synchronized (LOCK) { guideJson = next.toString(); seq.incrementAndGet(); }
        } catch (Exception ignored) {}
    }

    static void onCaptureUpdated() { if (enabled) seq.incrementAndGet(); }

    static JSONObject getState() { synchronized (LOCK) { return getStateLocked(); } }

    private static JSONObject getStateLocked() {
        try {
            long now = System.currentTimeMillis();
            PEERS.values().removeIf(at -> now - at > 15_000L);
            return new JSONObject().put("enabled", enabled).put("webCompanion", true).put("port", port).put("pin", pin)
                .put("addresses", enabled ? new JSONArray(listLocalAddresses()) : new JSONArray()).put("peerCount", PEERS.size())
                .put("lastSyncAt", lastSyncAt).put("error", error);
        } catch (Exception ignored) { return new JSONObject(); }
    }

    private static String newPin() { return String.format(Locale.ROOT, "%04d", 1000 + RANDOM.nextInt(9000)); }

    private static boolean validPin(String input) {
        return pinMatches(pin, input);
    }

    static boolean pinMatches(String expected, String input) {
        if (expected == null || input == null || expected.length() != 4 || input.length() != 4) return false;
        for (int i = 0; i < 4; i++) if (input.charAt(i) < '0' || input.charAt(i) > '9') return false;
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII), input.getBytes(StandardCharsets.US_ASCII));
    }

    private static void serve(ServerSocket listener, HotUpdateManager.Assets assets) {
        while (!listener.isClosed()) {
            try {
                final Socket client = listener.accept();
                CLIENT_POOL.execute(() -> handleClient(listener, client, assets));
            } catch (Exception ignored) { /* Closed listener or transient accept error */ }
        }
    }

    private static void handleClient(ServerSocket listener, Socket client, HotUpdateManager.Assets assets) {
        try (Socket sock = client) {
            sock.setSoTimeout(2200);
            String remote = sock.getInetAddress().getHostAddress();
            if (!isPrivateLanIpv4(remote) || !isPrivateLanIpv4(sock.getLocalAddress().getHostAddress())) {
                send(sock, 403, failure("仅允许局域网访问"));
                return;
            }
            String[] request = readRequest(sock.getInputStream()).split("\r\n");
            String[] parts = request[0].split(" ", 3);
            boolean head = "HEAD".equals(parts[0]);
            if (parts.length != 3 || (!head && !"GET".equals(parts[0]))) {
                send(sock, 405, failure("仅支持 GET / HEAD"));
                return;
            }
            String host = null;
            for (int i = 1; i < request.length; i++) {
                if (!request[i].regionMatches(true, 0, "Host:", 0, 5)) continue;
                if (host != null) { host = null; break; }
                host = request[i].substring(5).trim();
            }
            String local = sock.getLocalAddress().getHostAddress();
            if (!local.equals(host) && !(local + ":" + sock.getLocalPort()).equals(host)) {
                sendError(sock, 403, head);
                return;
            }
            URI uri;
            try { uri = new URI(parts[1]); }
            catch (java.net.URISyntaxException invalid) { sendError(sock, 400, head); return; }
            if (uri.isAbsolute() || uri.getRawAuthority() != null || uri.getRawFragment() != null
                    || !parts[1].startsWith("/") || parts[1].startsWith("//")) {
                sendError(sock, 400, head);
                return;
            }
            String path = uri.getPath();
            if (!path.startsWith("/api/")) {
                if (!listener.isClosed()) serveCompanion(sock, assets, path, head);
                return;
            }
            if (head) { sendError(sock, 405, true); return; }
            String provided = "";
            for (String pair : String.valueOf(uri.getRawQuery()).split("&")) {
                if (pair.startsWith("pin=")) provided = pair.substring(4);
            }
            boolean stateRequest = "/api/v1/state".equals(path);
            boolean pairRequest = "/api/v1/pair".equals(path);
            boolean disconnect = "/api/v1/disconnect".equals(path);
            JSONObject body;
            long now = System.currentTimeMillis();
            int code;
            synchronized (LOCK) {
                if (listener != server) return;
                List<Long> attempts = FAILURES.computeIfAbsent(remote, key -> new ArrayList<>());
                attempts.removeIf(time -> now - time >= 60_000L);
                if (attempts.size() >= 8) code = 429;
                else if (!validPin(provided)) {
                    attempts.add(now);
                    code = attempts.size() >= 8 ? 429 : 401;
                } else if (!stateRequest && !pairRequest && !disconnect) code = 404;
                else code = 200;
                if (code == 200) {
                    if (disconnect) PEERS.remove(remote);
                    else PEERS.put(remote, now);
                    FAILURES.remove(remote);
                    lastSyncAt = now;
                    body = new JSONObject().put("ok", true).put("at", now).put("seq", seq.get())
                        .put("hostKind", "android").put("product", product).put("productName", productName);
                    if (stateRequest) body.put("guide", new JSONObject(guideJson));
                } else body = failure(code == 401 ? "配对码错误" : code == 429 ? "配对尝试过多" : "路径不存在");
            }
            if (code == 200 && stateRequest) {
                synchronized (BattleCaptureState.class) {
                    JSONObject capture = new JSONObject(BattleCaptureState.jsonForLivePoll());
                    boolean running = capture.optBoolean("running");
                    boolean hasMatch = capture.optInt("matchSerial") > 0 || capture.optBoolean("bansConfirmed") || capture.optInt("round") > 0;
                    body.put("status", capture.optString("status", "idle"))
                        .put("reportEnded", hasMatch && (!running || "end".equals(capture.optString("phase"))))
                        .put("mobileCapture", running || hasMatch ? capture : JSONObject.NULL)
                        .put("report", hasMatch ? report(capture) : JSONObject.NULL);
                }
            }
            send(sock, code, body);
        } catch (Exception ignored) { /* A closed or incomplete client does not end the listener. */ }
    }

    private static String readRequest(InputStream input) throws IOException {
        ByteArrayOutputStream header = new ByteArrayOutputStream();
        int tail = 0;
        while (header.size() < 8192) {
            int next = input.read();
            if (next == -1) break;
            header.write(next);
            tail = (tail << 8) | next;
            if (tail == 0x0d0a0d0a) return header.toString("US-ASCII");
        }
        throw new IOException("请求头无效");
    }

    private static JSONObject failure(String message) throws org.json.JSONException {
        return new JSONObject().put("ok", false).put("error", message);
    }

    private static void send(Socket client, int code, JSONObject body) throws IOException {
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        OutputStream out = sendHeaders(client, code, "application/json; charset=utf-8", bytes.length, false);
        out.write(bytes);
        out.flush();
    }

    private static void sendError(Socket client, int code, boolean head) throws IOException {
        if (head) sendHeaders(client, code, "application/json", 0, false);
        else try { send(client, code, failure("请求无效或资源不存在")); }
        catch (org.json.JSONException invalid) { throw new IOException(invalid); }
    }

    private static OutputStream sendHeaders(Socket client, int code, String type, int length, boolean cache) throws IOException {
        String headers = "HTTP/1.1 " + code + (code == 200 ? " OK" : " Error")
            + "\r\nContent-Type: " + type + "\r\nCache-Control: " + (cache ? "public, max-age=3600" : "no-store")
            + "\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: "
            + length + "\r\n\r\n";
        OutputStream out = client.getOutputStream();
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        return out;
    }

    // 只读当前槽；不能用 openUiAsset(index.html) 触发主机待激活版本或记一次启动失败。
    static InputStream openWebAsset(File slot, HotUpdateManager.Assets builtin, String name) throws IOException {
        if (slot != null) {
            File file = HotUpdateFiles.child(slot, name);
            if (file.isFile()) return new FileInputStream(file);
        }
        return builtin.open(name);
    }

    private static String webMime(String name) {
        if (name.isEmpty() || name.contains("..") || name.contains("\\") || name.contains("%")
                || name.contains(":") || name.contains("//") || name.startsWith("/")
                || name.indexOf('\0') >= 0 || name.contains("/.")) return null;
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.equals("product.json") || lower.endsWith("/product.json")) return null;
        if (!(name.startsWith("assets/") || name.startsWith("fonts/") || name.startsWith("js/")
                || name.startsWith("catalog/") || name.startsWith("images/")
                || name.equals("app-icon.svg") || name.equals("favicon.svg") || name.equals("favicon.ico"))) return null;
        switch (lower.substring(lower.lastIndexOf('.') + 1)) {
            case "js": case "mjs": return "text/javascript; charset=utf-8";
            case "css": return "text/css; charset=utf-8";
            case "json": return "application/json; charset=utf-8";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "ttf": return "font/ttf";
            case "otf": return "font/otf";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "webp": return "image/webp";
            case "jpg": case "jpeg": return "image/jpeg";
            case "gif": return "image/gif";
            case "avif": return "image/avif";
            case "ico": return "image/x-icon";
            default: return null;
        }
    }

    private static void serveCompanion(Socket client, HotUpdateManager.Assets assets, String path, boolean head)
            throws IOException {
        boolean html = "/".equals(path) || "/index.html".equals(path) || "/companion".equals(path) || "/screen".equals(path);
        String name = html ? "index.html" : path.substring(1);
        String mime = html ? "text/html; charset=utf-8" : webMime(name);
        if (mime == null) { sendError(client, 404, head); return; }
        InputStream opened;
        try { opened = assets.open(name); }
        catch (IOException missing) { sendError(client, 404, head); return; }
        try (InputStream input = opened) {
            if (html) {
                String text = new String(HotUpdateManager.readLimited(input, 1024 * 1024), StandardCharsets.UTF_8);
                String marker = "<script>window.__PRTS_LAN_WEB__=true;</script>";
                int at = text.indexOf("</head>");
                if (at < 0) at = 0;
                byte[] page = (text.substring(0, at) + marker + text.substring(at)).getBytes(StandardCharsets.UTF_8);
                OutputStream out = sendHeaders(client, 200, mime, page.length, false);
                if (!head) out.write(page);
                out.flush();
            } else {
                // APK 压缩资源的 AssetInputStream.available() 不保证等于完整解压字节数；按上限读满确保 Content-Length 精确且不被截断。
                byte[] body = HotUpdateManager.readLimited(input, 16 * 1024 * 1024);
                OutputStream out = sendHeaders(client, 200, mime, body.length, true);
                if (!head) out.write(body);
                out.flush();
            }
        }
    }

    private static final Map<String, String> BOND_IDS = bondIds();

    private static JSONObject report(JSONObject capture) throws org.json.JSONException {
        int round = capture.optInt("round");
        int self = capture.optInt("selfSeat");
        JSONObject position = new JSONObject().put("match", capture.optInt("matchSerial")).put("round", round);
        position.put("phase", capture.optString("phase"));
        JSONObject report = new JSONObject().put("capture", position);
        if (self >= 1 && self <= 4) {
            position.put("self", self);
            report.put("self_seat", self);
        }
        for (String key : new String[] {"player_game_states", "player_conn_states", "prep_force_end_ts", "prep_pace",
                "prep_reminders", "seat_bond_stacks", "bond_stack_curves"}) report.put(key, capture.has(key) ? capture.get(key) : JSONObject.NULL);
        JSONArray bans = new JSONArray();
        JSONArray banned = capture.getJSONArray("bannedCovenants");
        for (int i = 0; i < banned.length(); i++) {
            String id = BOND_IDS.get(banned.optString(i));
            if (id != null) bans.put(id);
        }
        String stageId = capture.optString("stage_id", "");
        JSONObject players = new JSONObject();
        JSONObject hp = new JSONObject();
        JSONObject eliminated = new JSONObject();
        JSONObject lineups = new JSONObject();
        JSONArray seats = capture.getJSONArray("seats");
        for (int i = 0; i < seats.length(); i++) {
            JSONObject seat = seats.getJSONObject(i);
            int number = seat.getInt("seat");
            if (!BattleCaptureState.hasSeatData(number)) continue;
            String key = String.valueOf(number);
            String name = BattleCaptureState.playerName(number);
            int level = seat.optInt("shopLevel");
            players.put(key, name);
            if (seat.optInt("elimRound") > 0) eliminated.put(key, seat.getInt("elimRound"));
            if (seat.optInt("hp", -1) >= 0) hp.put(key, seat.getInt("hp"));
            JSONArray active = new JSONArray();
            JSONArray bonds = seat.getJSONArray("bonds");
            for (int j = 0; j < bonds.length(); j++) {
                JSONObject bond = bonds.getJSONObject(j);
                String bName = bond.optString("name", "");
                String id = bond.optString("bond_id", "");
                if (id.isEmpty()) id = BOND_IDS.getOrDefault(bName, "");
                if (id != null && !id.isEmpty()) {
                    int opCount = bond.optInt("count", 0);
                    int baseStacks = bond.optInt("base_stacks", 0);
                    int tempStacks = bond.optInt("temp_stacks", 0);
                    int stacks = bond.has("stacks") ? bond.optInt("stacks", 0) : (baseStacks + tempStacks);
                    active.put(new JSONObject()
                        .put("bond_id", id)
                        .put("name", bName)
                        .put("active", bond.optBoolean("active", false))
                        .put("count", opCount)
                        .put("base_stacks", baseStacks)
                        .put("temp_stacks", tempStacks)
                        .put("stacks", stacks));
                }
            }
            JSONObject lineup = capture.getJSONObject("lineups").optJSONObject(key);
            if (lineup == null) {
                lineup = new JSONObject()
                    .put("field", new JSONArray())
                    .put("deployed", new JSONArray())
                    .put("bench", new JSONArray())
                    .put("equips", new JSONArray())
                    .put("squad", new JSONArray());
            } else {
                if (!lineup.has("equips")) lineup.put("equips", new JSONArray());
                if (!lineup.has("squad")) lineup.put("squad", new JSONArray());
            }
            JSONArray existingActive = lineup.optJSONArray("active_bonds");
            if (existingActive == null) {
                lineup.put("active_bonds", active);
            } else {
                for (int j = 0; j < existingActive.length(); j++) {
                    JSONObject b = existingActive.optJSONObject(j);
                    if (b == null) continue;
                    String bid = b.optString("bond_id", "");
                    if (bid.isEmpty()) {
                        String mapped = BOND_IDS.getOrDefault(b.optString("name", ""), "");
                        if (mapped != null && !mapped.isEmpty()) b.put("bond_id", mapped);
                    }
                }
            }
            lineups.put(key, lineup.put("shop_level", level));
        }
        report.put("stage_id", stageId).put("players", players).put("hp", hp).put("eliminated", eliminated).put("lineups", lineups)
            .put("self_operator_peaks", capture.optJSONArray("self_operator_peaks") != null ? capture.getJSONArray("self_operator_peaks") : new JSONArray())
            .put("round_lineups", capture.optJSONObject("round_lineups") != null ? capture.getJSONObject("round_lineups") : new JSONObject())
            .put("battle_config", new JSONObject()
                .put("mode_id", capture.optString("mode_id").isEmpty() ? (players.length() == 1 ? "mode_single_1" : "") : capture.optString("mode_id"))
                .put("stage_id", stageId)
                .put("banned_bonds", capture.has("banned_bonds") ? capture.getJSONArray("banned_bonds") : bans)
                .put("banned_operators", capture.has("bannedOperators") ? capture.getJSONArray("bannedOperators") : new JSONArray())
                .put("raw_banned_units", capture.has("rawBannedUnits") ? capture.getJSONArray("rawBannedUnits") : new JSONArray()));
        JSONObject rounds = new JSONObject();
        JSONArray history = capture.getJSONArray("rounds");
        for (int i = 0; i < history.length(); i++) {
            JSONObject source = history.getJSONObject(i);
            int index = source.getInt("round");
            JSONObject row = new JSONObject().put("phase", index == round ? capture.optString("phase") : "")
                .put("seats", source.getJSONArray("seats"));
            JSONArray kills = source.optJSONArray("self_kills_by_operator");
            if (kills != null && kills.length() > 0) row.put("self_kills_by_operator", kills);
            JSONArray assistKills = source.optJSONArray("assist_kills_by_operator");
            if (assistKills != null && assistKills.length() > 0) row.put("assist_kills_by_operator", assistKills);
            JSONObject leaks = new JSONObject(), assists = new JSONObject(), escaped = new JSONObject();
            JSONArray rows = source.getJSONArray("seats");
            for (int j = 0; j < rows.length(); j++) {
                JSONObject seat = rows.getJSONObject(j);
                String key = String.valueOf(seat.getInt("seat"));
                if (seat.optBoolean("leakKnown", true)) {
                    leaks.put(key, seat.getInt("leaked"));
                    if (seat.getInt("seat") == self) row.put("self_leaks", seat.getInt("leaked"));
                }
                if (seat.optBoolean("assistKnown", true)) assists.put(key, seat.getInt("assisted"));
                if (seat.optBoolean("escapeKnown", true)) escaped.put(key, seat.getInt("escaped"));
            }
            rounds.put(String.valueOf(index), row.put("leaks", leaks).put("assists_others", assists).put("uncovered_leaks", escaped));
        }
        report.put("streaks", capture.optJSONObject("streaks") != null ? capture.getJSONObject("streaks") : new JSONObject());
        report.put("shop_levels", capture.optJSONObject("shopLevels") != null ? capture.getJSONObject("shopLevels") : new JSONObject());
        report.put("defeated_boss_rounds", capture.optJSONArray("defeatedBossRounds") != null ? capture.getJSONArray("defeatedBossRounds") : new JSONArray());
        JSONObject bosses = capture.getJSONObject("bossRounds");
        for (java.util.Iterator<String> it = bosses.keys(); it.hasNext();) {
            String key = it.next();
            JSONObject row = rounds.optJSONObject(key), boss = bosses.getJSONObject(key);
            if (row == null) row = new JSONObject().put("phase", key.equals(String.valueOf(round)) ? capture.optString("phase") : "settle");
            for (java.util.Iterator<String> fields = boss.keys(); fields.hasNext();) {
                String field = fields.next();
                row.put(field, boss.get(field));
            }
            rounds.put(key, row);
        }
        JSONArray plan = new JSONArray();
        JSONArray waves = capture.getJSONArray("allWaves");
        if (waves.length() == 0 && capture.optInt("forecastRound") > 0) {
            waves = new JSONArray().put(new JSONObject().put("round", capture.getInt("forecastRound")).put("enemies", capture.getJSONArray("forecastEnemies")));
        }
        for (int i = 0; i < waves.length(); i++) {
            JSONObject wave = waves.getJSONObject(i);
            JSONArray enemies = wave.getJSONArray("enemies");
            for (int j = 0; j < enemies.length(); j++) {
                JSONObject enemy = enemies.getJSONObject(j);
                plan.put(new JSONObject().put("round", wave.getInt("round")).put("enemy_id", enemy.getString("id"))
                    .put("name", enemy.optString("name")).put("count", enemy.getInt("count")));
            }
        }
        return report.put("spawn_plan", plan).put("rounds", rounds);
    }

    private static Map<String, String> bondIds() {
        String[] ids = {"yanShip","sargonShip","egirShip","siracusaShip","kazimierzShip","victoriaShip","kjeragShip","ursusShip","iberiaShip","lethaniaShip","preciShip","visiShip","investShip","raidShip","indomShip","maniShip","emptyShip","soloShip","suntShip","docShip","arcaneShip","swiftShip","skillfulShip","steadShip","deputShip","miraShip"};
        Map<String, String> result = new HashMap<>();
        for (String id : ids) result.put(StrongholdEnemyCatalog.covenantName(id), id);
        return result;
    }
}
