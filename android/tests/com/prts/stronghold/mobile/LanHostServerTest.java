package com.prts.stronghold.mobile;

import java.nio.charset.StandardCharsets;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.ServerSocket;
import java.io.InputStream;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.net.Socket;
import java.util.Scanner;
import org.json.JSONObject;

public final class LanHostServerTest {
    private static int checks;

    private static void check(boolean condition, String label) {
        checks++;
        if (!condition) throw new AssertionError("Failed: " + label);
    }

    private static JSONObject request(int port, String path, String pin, int status) throws Exception {
        URL url = new URL("http://127.0.0.1:" + port + "/api/v1/" + path + "?pin=" + pin);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection(java.net.Proxy.NO_PROXY);
        conn.setConnectTimeout(2500);
        conn.setReadTimeout(2500);
        try {
            check(conn.getResponseCode() == status, path + " HTTP " + status);
            InputStream stream = status == 200 ? conn.getInputStream() : conn.getErrorStream();
            try (Scanner scanner = new Scanner(stream, "UTF-8")) {
                return new JSONObject(scanner.useDelimiter("\\A").next());
            }
        } finally { conn.disconnect(); }
    }

    private static String http(int port, String method, String path, String host, int status) throws Exception {
        try (Socket sock = new Socket("127.0.0.1", port)) {
            sock.setSoTimeout(2500);
            String req = method + " " + path + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\nConnection: close\r\n\r\n";
            sock.getOutputStream().write(req.getBytes(StandardCharsets.US_ASCII));
            try (Scanner scanner = new Scanner(sock.getInputStream(), "UTF-8")) {
                String response = scanner.useDelimiter("\\A").next();
                check(response.startsWith("HTTP/1.1 " + status + " "), method + " " + path + ": " + status);
                check(response.contains("X-Content-Type-Options: nosniff"), "nosniff");
                if ("HEAD".equals(method)) check(response.endsWith("\r\n\r\n"), "HEAD has no body");
                return response;
            }
        }
    }

    private static void web(int port, String pin) throws Exception {
        String local = "127.0.0.1";
        String marker = "<script>window.__PRTS_LAN_WEB__=true;</script>";
        for (String entry : new String[]{"/", "/index.html", "/companion", "/screen"}) {
            String page = http(port, "GET", entry + "?pin=" + pin, local, 200);
            check(page.contains("Content-Type: text/html") && page.contains("Cache-Control: no-store")
                    && page.contains(marker + "</head>") && page.indexOf(marker) == page.lastIndexOf(marker), "injected entry");
            int size = page.split("\r\n\r\n", 2)[1].getBytes(StandardCharsets.UTF_8).length;
            check(http(port, "HEAD", entry, local, 200).contains("Content-Length: " + size + "\r\n"), "utf8 page length");
        }
        for (String[] item : new String[][]{{"assets/index.js", "text/javascript"}, {"assets/index.css", "text/css"},
                {"assets/font.woff2", "font/woff2"}, {"assets/%E7%A0%BE.webp", "image/webp"},
                {"assets/icon.png", "image/png"}, {"catalog/test.json", "application/json"}}) {
            String path = "/" + item[0] + "?v=2";
            String response = http(port, "GET", path, local, 200);
            check(response.contains("Content-Type: " + item[1]) && response.contains("public, max-age=3600")
                    && response.endsWith("asset"), "asset MIME and cache");
            check(http(port, "HEAD", path, local, 200).contains("Content-Length: 5\r\n"), "HEAD asset length");
        }
        String chunked = http(port, "GET", "/assets/chunked.js", local, 200);
        check(chunked.contains("Content-Length: 22\r\n") && chunked.endsWith("console.log('ok1234');"),
                "compressed stream uses exact body length instead of available()");
        check(http(port, "HEAD", "/assets/chunked.js", local, 200).contains("Content-Length: 22\r\n"),
                "HEAD compressed stream exact length");
        for (String denied : new String[]{"/product.json", "/PRODUCT.JSON", "/%70roduct.json", "/assets/product.json",
                "/assets/../product.json", "/assets/%2e%2e/index.js", "/assets/..%5Cindex.js", "/assets/%252e%252e/script.js",
                "/assets/%00x.png", "/assets/a.map", "/assets/missing.js", "/private.json"}) {
            http(port, "GET", denied, local, 404);
        }
        http(port, "GET", "/assets/%xx", local, 400);
        http(port, "GET", "/screen", "example.com", 403);
        http(port, "GET", "/api/v1/state?pin=" + pin, "example.com", 403);
        http(port, "POST", "/companion", local, 405);
        check(LanHostServer.getState().getInt("peerCount") == 0, "static access does not pair");
    }

    private static void checkHost(String product) throws Exception {
        for (String ip : LanHostServer.listLocalAddresses()) check(LanHostServer.isPrivateLanIpv4(ip), "private interface");
        File slot = new File("public");
        HotUpdateManager.Assets builtin = name -> {
            if (name.equals("assets/missing.js")) throw new FileNotFoundException(name);
            String value = name.equals("index.html") ? "<html><head></head><body>副屏</body></html>" : "asset";
            if (name.equals("assets/chunked.js")) {
                byte[] bytes = "console.log('ok1234');".getBytes(StandardCharsets.UTF_8);
                return new ByteArrayInputStream(bytes) {
                    @Override public synchronized int available() { return Math.min(1, super.available()); }
                };
            }
            return new ByteArrayInputStream(value.getBytes(StandardCharsets.UTF_8));
        };
        JSONObject started = new JSONObject(LanHostServer.setListening(true, product, product,
                name -> LanHostServer.openWebAsset(slot, builtin, name)));
        int port = started.getInt("port");
        String pin = started.getString("pin");
        try {
            check(started.getBoolean("enabled") && started.getBoolean("webCompanion") && pin.matches("[1-9][0-9]{3}"), "host started");
            web(port, pin);
            check(http(port, "GET", "/catalog/android-overlay-rules.json", "127.0.0.1", 200).contains("\"schemaVersion\""),
                    "active slot wins over packaged fallback");
            JSONObject pair = request(port, "pair", pin, 200);
            check(product.equals(pair.getString("product")) && "android".equals(pair.getString("hostKind")), "pair identity");
            request(port, "disconnect", pin, 200);
            check(LanHostServer.getState().getInt("peerCount") == 0, "disconnect immediately releases peer");
            JSONObject idle = request(port, "state", pin, 200);
            check(idle.getBoolean("ok") && product.equals(idle.getString("product")) && idle.has("at")
                    && idle.has("seq") && idle.has("guide") && idle.has("reportEnded"), "direct web state without pair");
            check(idle.has("report") && idle.isNull("report") && idle.isNull("mobileCapture"), "idle snapshot");
            LanHostServer.syncGuide("{\"currentRound\":8,\"compTitle\":\"demo\",\"paceTip\":\"推荐 3 本 · 【推导】稳血过渡（推导）(推导) [推导]\"}");
            StrongholdWireDecoder.Event event = new StrongholdWireDecoder.Event("phase");
            event.messageId = 300;
            event.round = 8;
            event.phase = "prep";
            event.selfUid = 2;
            event.players.put(2, "Seat B");
            event.players.put(1, "Seat A");
            event.hpBySeat.put(2, 9);
            event.shopLevelBySeat.put(2, 4);
            event.bannedBonds.add("yanShip");
            event.gameStateBySeat.put(2, 3);
            event.connStateBySeat.put(2, 1);
            event.finishedBySeat.put(2, false);
            event.forceEndTs = 1L << 35;
            event.reminders.put(2, new int[]{8, 7, 1, 1, 0, 1, 2, 3, -2, 12});
            event.skillIdBySeat.put(2, "skill_synthetic");
            event.bannedUnits.put("yanShip", java.util.Arrays.asList(88));
            StrongholdEnemyCatalog.registerOperatorCovenantsForTest(88, "砾", java.util.Collections.emptyList());
            BattleCaptureState.accept(event);
            JSONObject live = request(port, "state", pin, 200);
            JSONObject report = live.getJSONObject("report");
            check(live.getLong("seq") > idle.getLong("seq")
                && live.getJSONObject("guide").getInt("currentRound") == 8
                && "推荐 3 本 · 稳血过渡".equals(live.getJSONObject("guide").getString("paceTip")),
                "guide, cleaned paceTip, and capture updates");
            check(report.getJSONObject("capture").getInt("self") == 2 && live.getJSONObject("mobileCapture").getInt("round") == 8, "capture seat and round");
            JSONObject config = report.getJSONObject("battle_config");
            JSONObject mobile = live.getJSONObject("mobileCapture");
            for (String key : new String[]{"prep_reminders", "prep_pace", "player_game_states", "player_conn_states",
                    "prep_force_end_ts", "seat_bond_stacks", "bond_stack_curves"})
                check(report.get(key).toString().equals(mobile.get(key).toString()), "LAN and capture agree for " + key);
            check(report.getJSONObject("player_game_states").getInt("2") == 3 && report.getLong("prep_force_end_ts") == (1L << 35),
                "LAN ready state and int64 deadline");
            check(config.getJSONArray("banned_operators").getString(0).equals("砾") &&
                config.getJSONArray("raw_banned_units").getJSONObject(0).getJSONArray("chess_identifiers").getInt(0) == 88,
                "LAN resolves and preserves ban identifiers");
            check("".equals(config.getString("mode_id")) && "yanShip".equals(config.getJSONArray("banned_bonds").getString(0)), "report mode and bans");
            check(report.getJSONObject("lineups").length() == 2, "observed seats only");
            check("Seat B".equals(report.getJSONObject("players").getString("2"))
                && report.getJSONObject("hp").getInt("2") == 9
                && report.getJSONObject("lineups").getJSONObject("2").getInt("shop_level") == 4, "legacy name, HP and shop level");
            BattleCaptureState.resetMatch();
            check(request(port, "state", pin, 200).isNull("report"), "reset clears shared report");
            check(LanHostServer.getState().getInt("peerCount") == 1, "paired remote");
            for (int i = 0; i < 8; i++) request(port, "pair", "0000", i < 7 ? 401 : 429);
            request(port, "pair", pin, 429);
            String changed = new JSONObject(LanHostServer.refreshPin()).getString("pin");
            check(!pin.equals(changed) && LanHostServer.getState().getInt("peerCount") == 0, "rotate and revoke");
            request(port, "pair", pin, 401);
            request(port, "pair", changed, 200);
        } finally { LanHostServer.setListening(false, "", "", null); }
        check(!LanHostServer.isEnabled(), "stopped");
        try (ServerSocket reuse = new ServerSocket(port)) { check(reuse.isBound(), "host released port"); }
    }

    public static void main(String[] args) throws Exception {
        check(java.util.Arrays.equals(GuideWebView.networkSettingsActions(false), new String[]{
                "android.settings.WIFI_SETTINGS", "android.settings.WIRELESS_SETTINGS", "android.settings.SETTINGS"}),
                "Wi-Fi opens Wi-Fi before general settings");
        check(java.util.Arrays.equals(GuideWebView.networkSettingsActions(true), new String[]{
                "android.settings.TETHER_SETTINGS", "com.android.settings.TetherSettings",
                "android.settings.WIRELESS_SETTINGS", "android.settings.SETTINGS"}),
                "hotspot tries tethering first and never routes to Wi-Fi");
        check(LanHostServer.isExcludedInterfaceName("tun0"), "exclude tun0");
        check(LanHostServer.isExcludedInterfaceName("rmnet0"), "exclude rmnet0");
        check(!LanHostServer.isExcludedInterfaceName("wlan0"), "keep wlan0");
        check(!LanHostServer.isExcludedInterfaceName("ap0"), "keep ap0");
        check(!LanHostServer.isExcludedInterfaceName("rndis0"), "keep rndis0");
        check(LanHostServer.pinMatches("4829", "4829"), "constant-time PIN match");
        check(!LanHostServer.pinMatches("4829", "4820"), "PIN mismatch");
        check(!LanHostServer.pinMatches("4829", "48x9"), "reject non-digit PIN");
        for (String ip : new String[]{"127.0.0.1", "192.168.1.42", "10.12.0.8", "172.16.0.1", "172.31.255.254"})
            check(LanHostServer.isPrivateLanIpv4(ip), "private address");
        for (String ip : new String[]{"172.32.0.1", "8.8.8.8", "example.com", "100.64.1.1", "10.0.0.256", "10.0.0.1.", "::1"})
            check(!LanHostServer.isPrivateLanIpv4(ip), "reject non-LAN or invalid address");

        checkHost("stronghold");
        checkHost("telemetry");
        System.out.println("LanHostServer: " + checks + " checks passed");
    }
}
