package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import static com.prts.stronghold.mobile.PacketCodec.*;
import static com.prts.stronghold.mobile.StrongholdVpnService.*;

import java.io.ByteArrayOutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;

/** 生产编解码、流控、选网与回收策略。JVM 回环只验证 socket 行为，不模拟 Android 的物理出口。 */
public final class VpnTransportTest {
    private static final SessionKey HTTPS = new SessionKey(0xC0000201, 51234, 0xC6336402, 443);
    private static int checks;

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
        checks++;
    }

    public static void main(String[] args) throws Exception {
        testGameAllowlist();
        testTunWait();
        TcpSession flow = session(20, null);
        java.util.List<TcpSession> flows = Arrays.asList(flow);
        check(selectTimeout(flows, 0) == 200, "connecting");
        flow.state = TcpSession.STATE_ESTABLISHED;
        check(selectTimeout(flows, 0) == 1500, "idle");
        check(selectTimeout(flows, 1) == 200, "disconnect grace");
        flow.clientWindow = 0;
        check(selectTimeout(flows, 0) == 200, "zero window probe");
        flow.clientWindow = 4096;
        flow.track(new SentSegment(1, new byte[]{1}, false, 0));
        check(selectTimeout(flows, 0) == 200, "pending retransmit");
        testOptions();
        testWindowNegotiation();
        testReadBudget();
        testReassembly(0x80000000);
        testReassembly(0);
        testPhysicalNetworks();
        testIdleAndBackpressure();
        testTimeoutsAndEviction();
        testStrongholdClosing();
        testDatagrams();
        System.out.println("PASS VpnTransportTest (" + checks + " checks)");
    }

    private static void testGameAllowlist() {
        check(!addAllowedGames(java.util.Collections.emptyList(), pkg -> true), "no game must not start VPN");
        java.util.List<String> games = Arrays.asList("first", "second");
        check(!addAllowedGames(games, pkg -> false), "all games vanished before allowlist registration");
        for (String installed : games) {
            java.util.List<String> tried = new java.util.ArrayList<>();
            check(addAllowedGames(games, pkg -> {
                tried.add(pkg);
                return installed.equals(pkg);
            }), "one successful registration is sufficient");
            check(tried.equals(games), "register every game even after one succeeds");
        }
    }

    private static TcpSession gameSession(int port) throws Exception {
        TcpSession game = new TcpSession(new SessionKey(HTTPS.srcIp, port, HTTPS.dstIp, 8443), null, 20, 100, true, 0);
        game.state = TcpSession.STATE_ESTABLISHED;
        byte[] finish = VpnCodecAndWireTest.buildSelfFinish311(4, new int[0], new int[0]);
        queueClientPayload(game, finish, 0, finish.length, game.clientNextSeq);
        check(game.sawStrongholdEvent, "311 uplink identifies game stream");
        return game;
    }

    private static void testStrongholdClosing() throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        byte[] opening = VpnCodecAndWireTest.buildFrame300(901, new String[0], 4, 4, null, 0, 0);
        BattleCaptureState.accept(new StrongholdWireDecoder().feed(StrongholdWireDecoder.DIR_DOWN, opening, 0, opening.length).get(0));
        TcpSession first = gameSession(51001), second = gameSession(51002);
        TcpSession https = session(10, null);
        TcpSession unknown = new TcpSession(new SessionKey(HTTPS.srcIp, 51003, HTTPS.dstIp, 8443), null, 20, 100, true, 0);
        noteStrongholdClosing(https, Arrays.asList(unknown));
        noteStrongholdClosing(unknown, Arrays.asList(https));
        check(BattleCaptureState.buildTelemetrySnapshot().inMatch(), "HTTPS and unrecognized connections cannot hide HUD");
        first.clientFinReceived = true;
        noteStrongholdClosing(first, Arrays.asList(first, second, https));
        check(BattleCaptureState.buildTelemetrySnapshot().inMatch(), "one client FIN leaves another game stream active");
        second.startFin(1000, false);
        noteStrongholdClosing(second, Arrays.asList(first, second, https));
        BattleCaptureState.TelemetrySnapshot suspect = BattleCaptureState.buildTelemetrySnapshot();
        check(!suspect.inMatch() && !suspect.confirmedExit() && "self".equals(suspect.phase), "last EOF hides before final ACK");
        noteStrongholdClosing(first, Arrays.asList(second, https));
        check(suspect.stateVersion == BattleCaptureState.getStateVersion(), "closing callback is idempotent");
        TcpSession rejoined = gameSession(51004);
        check(BattleCaptureState.buildTelemetrySnapshot().inMatch(), "fresh game stream resumes without new 300");
        rejoined.clientFinReceived = true;
        noteStrongholdClosing(rejoined, Arrays.asList(first, second, rejoined));
        check(BattleCaptureState.buildTelemetrySnapshot().presence == BattleCaptureState.OverlayPresence.SUSPECT,
                "client FIN on last live stream suspends HUD");
        byte[] tail = VpnCodecAndWireTest.buildConnection310(2, 1, 7);
        for (StrongholdWireDecoder.Event ev : rejoined.decoder.feed(StrongholdWireDecoder.DIR_DOWN, tail, 0, tail.length)) {
            BattleCaptureState.accept(ev, !rejoined.isClosing());
        }
        BattleCaptureState.TelemetrySnapshot afterTail = BattleCaptureState.buildTelemetrySnapshot();
        org.json.JSONObject report = new org.json.JSONObject(BattleCaptureState.json());
        check(afterTail.presence == BattleCaptureState.OverlayPresence.SUSPECT && !afterTail.inMatch()
                && report.getJSONObject("player_conn_states").getInt("2") == 1
                && report.getJSONArray("seats").getJSONObject(1).getInt("hp") == 7,
                "teammate 310 tail updates the archive without reviving HUD");
        TcpSession live = gameSession(51005);
        check(BattleCaptureState.buildTelemetrySnapshot().inMatch(), "only a live stream resumes after the tail");
        long idleAt = live.lastActiveAt + TCP_IDLE_MS;
        check(maintenanceAction(live, idleAt) == TcpMaintenance.FIN, "idle game stream also schedules FIN");
        live.startFin(idleAt, true);
        noteStrongholdClosing(live, Arrays.asList(rejoined, live));
        check(live.isClosing() && BattleCaptureState.buildTelemetrySnapshot().presence == BattleCaptureState.OverlayPresence.SUSPECT,
                "maintenance FIN suspends HUD before final ACK");
        rejoined = gameSession(51006);
        noteStrongholdClosing(rejoined, Arrays.asList(first, second, https));
        check(!BattleCaptureState.buildTelemetrySnapshot().inMatch(), "last RST or removal hides despite old half-closed streams");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    private static void testTunWait() throws Exception {
        int[] reads = {0};
        long start = System.nanoTime();
        int len = nextTunPacket(() -> true, () -> ++reads[0] <= 4 ? 0 : 120);
        check(len == 120 && reads[0] == 5 && System.nanoTime() - start >= 12_000_000L,
            "repeated empty reads back off and recover");
        check(nextTunPacket(() -> false, () -> { throw new AssertionError("read after stop"); }) == -1,
            "cancel before entering poll");
        java.util.concurrent.atomic.AtomicBoolean open = new java.util.concurrent.atomic.AtomicBoolean(true);
        java.util.concurrent.CountDownLatch waiting = new java.util.concurrent.CountDownLatch(1);
        try (java.nio.channels.Selector selector = java.nio.channels.Selector.open()) {
            java.util.concurrent.FutureTask<Integer> task = new java.util.concurrent.FutureTask<>(() ->
                nextTunPacket(open::get, () -> {
                    waiting.countDown();
                    selector.select(1500);
                    return 42;
                }));
            Thread reader = new Thread(task);
            reader.start();
            check(waiting.await(1, java.util.concurrent.TimeUnit.SECONDS), "reader entered wait");
            open.set(false);
            selector.wakeup();
            check(task.get(500, java.util.concurrent.TimeUnit.MILLISECONDS) == -1, "cancel discards a late read");
        }
    }

    private static ParsedPacket parsePacket(byte[] raw) {
        ParsedPacket p = new ParsedPacket();
        check(parse(raw, raw.length, p), "parse complete IPv4 packet");
        return p;
    }

    private static byte[] clientPacket(int seq, int flags, int window, int shift, byte[] data) {
        return buildTcpPacket(HTTPS.srcIp, HTTPS.srcPort, HTTPS.dstIp, HTTPS.dstPort,
            seq, 101, flags, window, shift, data, 0, data == null ? 0 : data.length);
    }

    // 用按字节求和再模 65535 的独立实现，避免生产 checksum 算法自证。
    private static long sum(byte[] bytes, int offset, int length) {
        long sum = 0;
        for (int i = 0; i < length; i++) sum += (bytes[offset + i] & 255) << ((i & 1) == 0 ? 8 : 0);
        return sum;
    }

    private static void verifyChecksums(byte[] raw) {
        check(sum(raw, 0, 20) % 65535 == 0, "RFC 1071 IPv4 checksum");
        long pseudo = sum(raw, 12, 8) + (raw[9] & 255) + raw.length - 20;
        check((pseudo + sum(raw, 20, raw.length - 20)) % 65535 == 0, "RFC 1071 transport checksum");
    }

    private static byte[] synOptions(int... bytes) {
        byte[] raw = Arrays.copyOf(clientPacket(20, TCP_SYN, 4096, -1, null), 40 + bytes.length);
        raw[32] = (byte) (((raw.length - 20) / 4) << 4);
        for (int i = 0; i < bytes.length; i++) raw[40 + i] = (byte) bytes[i];
        put16(raw, 2, raw.length);
        put16(raw, 10, 0);
        put16(raw, 10, checksum(raw, 0, 20));
        put16(raw, 36, 0);
        put16(raw, 36, transportChecksum(HTTPS.srcIp, HTTPS.dstIp, PROTO_TCP, raw, 20, raw.length - 20));
        return raw;
    }

    private static void testOptions() {
        byte[] syn = synOptions(1, 30, 4, 3, 0, 2, 4, 4, 176, 3, 3, 255);
        ParsedPacket p = parsePacket(syn);
        check(p.tcpMss == 1200 && p.tcpWindowScale == 14 && p.payloadOffset == 52,
            "NOP, unknown TLV, MSS and unsigned capped WS");
        TcpSession s = session(p.tcpSeq, null);
        s.negotiateSyn(p);
        check(s.clientMss == 1200, "smaller peer MSS respected");
        for (byte[] malformed : new byte[][] {
            synOptions(0, 3, 3, 8), synOptions(3, 0, 3, 3), synOptions(2, 1, 1, 1),
            synOptions(1, 1, 3, 3), synOptions(1, 1, 1, 2), synOptions(2, 6, 0, 1)
        }) {
            check(parse(malformed, malformed.length, p) && p.tcpWindowScale == -1 && p.tcpMss == 0,
                "EOL or invalid length stops at option boundary; no stale metadata");
        }
        check(!parse(syn, syn.length - 1, p) && !parse(syn, syn.length + 1, p), "truncated and inflated input length");
        syn[32] = (byte) 0xf0;
        check(!parse(syn, syn.length, p), "TCP header beyond packet rejected");
        byte[] ack = synOptions(1, 3, 3, 5);
        ack[33] = TCP_ACK;
        check(parse(ack, ack.length, p) && p.tcpWindowScale == -1, "non-SYN options do not renegotiate");
    }

    private static TcpSession session(int clientIsn, SocketChannel channel) {
        return new TcpSession(HTTPS, channel, clientIsn, 100, false, 0);
    }

    private static void testWindowNegotiation() {
        for (int shift : new int[] {-1, 0, 7, 14}) {
            TcpSession s = session(20, null);
            s.negotiateSyn(parsePacket(clientPacket(20, TCP_SYN, 4096, shift, null)));
            check(s.clientWindow == 4096, "SYN carries an unscaled window");
            byte[] reply = s.packet(100, 21, TCP_SYN | TCP_ACK, null, 0, 0);
            verifyChecksums(reply);
            ParsedPacket p = parsePacket(reply);
            check(p.tcpMss == 1400 && p.tcpWindow == 65535 && p.tcpFlags == (TCP_SYN | TCP_ACK),
                "SYN-ACK advertises MSS and an unscaled window");
            check(shift < 0 ? reply.length == 44 && p.tcpWindowScale == -1
                : reply.length == 48 && p.tcpWindowScale == s.serverWindowScale && p.tcpWindowScale > 0,
                "WS is returned only when offered, including shift zero");
            ParsedPacket ack = parsePacket(clientPacket(21, TCP_ACK, 65535, -1, null));
            check(!s.updateClientWindow(ack) && s.clientWindow == (65535 << Math.max(0, shift))
                && s.updateClientWindow(ack), "scaled ACK and unchanged window comparison");
            s.updateClientWindow(parsePacket(clientPacket(21, TCP_ACK | TCP_PSH, 17, -1, new byte[] {1})));
            check(s.clientWindow == (17 << Math.max(0, shift)), "scaled data window");
            byte[] data = s.packet(101, 21, TCP_ACK | TCP_PSH, new byte[] {1, 2, 3}, 0, 3);
            verifyChecksums(data);
            check(parse(data, data.length, p) && p.tcpWindowScale == -1 && p.tcpMss == 0 && p.payloadOffset == 40
                && (p.tcpWindow << s.serverWindowScale) == (shift < 0 ? 65535 : 262144),
                "no SYN options leak into data; advertised scale matches actual queue capacity");
        }
    }

    private static void testReadBudget() {
        int[][] samples = {
            {0, 0, 0}, {1, 0, 1}, {1, 1, 0}, {5, 4, 1}, {5, 7, 0}, {1400, 0, 1400},
            {32768, 32200, 0}, {65535, 0, 16384}, {65535 << 14, 262144 - 1400, 1400},
            {65535 << 14, 262144, 0}, {65535 << 14, 262145, 0}
        };
        for (int[] sample : samples) {
            int n = maxReadDownstream(sample[0], sample[1], 16384);
            check(n == sample[2] && canReadDownstream(sample[0], sample[1]) == (n > 0),
                "read interest and limit agree: " + Arrays.toString(sample));
        }
        check(maxReadDownstream(8192, 0, 0) == 0 && maxReadDownstream(8192, 0, 8) == 8, "buffer limit");
    }

    private static void deliver(TcpSession s, int seq, String data) {
        byte[] packet = clientPacket(seq, TCP_ACK, 4096, -1, data.getBytes(StandardCharsets.US_ASCII));
        ParsedPacket p = parsePacket(packet);
        queueClientPayload(s, packet, p.payloadOffset, p.payloadLength, p.tcpSeq);
    }

    private static void testReassembly(int edge) {
        int start = edge - 3;
        TcpSession s = session(start - 1, null);
        Comparator<? super Integer> order = s.outOfOrder.comparator();
        check(order.compare(edge - 1, edge) < 0 && order.compare(edge, edge - 1) > 0, "wrap ordering");
        check(order.compare(0, Integer.MIN_VALUE) == -order.compare(Integer.MIN_VALUE, 0)
            && order.compare(0, Integer.MIN_VALUE) != 0, "half-space tie is antisymmetric");
        deliver(s, start + Integer.MIN_VALUE, "x");
        deliver(s, start + 65535, "x");
        check(s.upQueue.isEmpty() && s.outOfOrder.isEmpty(), "reject half-space and outside receive window");
        deliver(s, start + 5, "fgh");
        deliver(s, start + 2, "cdef");
        deliver(s, start + 2, "c");
        check(s.outOfOrder.firstKey() == start + 2, "earliest gap across wrap");
        deliver(s, start - 1, "xabc");
        deliver(s, start, "abc");
        ByteArrayOutputStream joined = new ByteArrayOutputStream();
        for (ByteBuffer chunk : s.upQueue) joined.write(chunk.array(), chunk.position(), chunk.remaining());
        check(Arrays.equals(joined.toByteArray(), "abcdefgh".getBytes(StandardCharsets.US_ASCII))
            && s.clientNextSeq == start + 8 && s.queuedUpstreamBytes == 8 && s.outOfOrder.isEmpty(),
            "out-of-order overlap and retransmission deliver each byte once");

        s.clientAckedSeq = start;
        s.serverSeq = start + 8;
        SentSegment seg = new SentSegment(start, joined.toByteArray(), false, 0);
        s.track(seg);
        check(!s.advanceAck(start + 9) && s.advanceAck(edge + 1) && seg.seq == edge + 1 && seg.offset == 4
            && s.inFlightBytes == 4 && maxReadDownstream(5, s.inFlightBytes, 10) == 1, "partial ACK across wrap");
        check(s.advanceAck(start + 8) && s.inFlightBytes == 0 && s.unacked.isEmpty(), "final ACK releases tail only");
    }

    private static void testPhysicalNetworks() {
        PhysicalNetworks<String> nets = new PhysicalNetworks<>();
        check(nets.active() == null && !nets.selectIfNeeded(), "no physical network at startup");
        nets.rank("5G", true, false);
        nets.rank("wifi", true, true);
        check(nets.selectIfNeeded() && "wifi".equals(nets.active()), "startup snapshot prefers validated Wi-Fi");
        check(!nets.available("5G") && !nets.available("wifi") && "wifi".equals(nets.active()), "no callback churn");
        check(nets.available("backup") == false && !nets.lost("backup"), "secondary arrival/loss is inert");
        nets.rank("portal", false, true);
        check(nets.lost("wifi") && "5G".equals(nets.active()), "lost Wi-Fi promotes validated 5G");
        check(!nets.available("wifi"), "reconnected Wi-Fi does not preempt 5G");
        nets.rank("wifi", true, true);
        check("5G".equals(nets.active()) && nets.lost("5G") && "wifi".equals(nets.active()),
            "rank updates only decide the next failover");
        check(!nets.lost("portal") && nets.lost("wifi") && nets.active() == null, "offline clears stale binding");
        check(nets.available("5G") && !nets.available("wifi") && "5G".equals(nets.active()), "first available after outage");
    }

    private static void testIdleAndBackpressure() throws Exception {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
             SocketChannel upstream = SocketChannel.open(new InetSocketAddress(server.getInetAddress(), server.getLocalPort()));
             Socket peer = server.accept()) {
            configureTcpChannel(upstream);
            check(!upstream.isBlocking() && upstream.socket().getTcpNoDelay() && upstream.socket().getKeepAlive(),
                "nonblocking upstream enables keepalive and TCP_NODELAY");
            TcpSession s = session(20, upstream);
            s.negotiateSyn(parsePacket(clientPacket(20, TCP_SYN, 4096, -1, null)));
            s.state = TcpSession.STATE_ESTABLISHED;
            byte[] data = new byte[MSS];
            for (int i = 0; i < 48; i++) queueClientPayload(s, data, 0, data.length, s.clientNextSeq);
            check(s.queuedUpstreamBytes == 65535 && s.clientNextSeq == 21 + 65535 && s.advertisedWindow(TCP_ACK) == 0,
                "bounded queue cannot acknowledge past its receive window");
            check(flushUpstreamWrites(s) && s.advertisedWindow(TCP_ACK) > 0, "draining zero window requests an ACK");
            peer.setSoTimeout(2000);
            byte[] buf = new byte[8192];
            int received = 0;
            while (received < 65535) {
                int n = peer.getInputStream().read(buf);
                if (n < 0) throw new AssertionError("early EOF");
                received += n;
                if (!s.upQueue.isEmpty()) flushUpstreamWrites(s);
            }
            check(s.queuedUpstreamBytes == 0 && received == 65535, "upstream drained exactly the accepted bytes");
            check(TCP_IDLE_MS >= 600_000L && maintenanceAction(s, 180_001L) == TcpMaintenance.KEEP
                && maintenanceAction(s, TCP_IDLE_MS - 1) == TcpMaintenance.KEEP, "healthy HTTPS survives short idle");
            check(maintenanceAction(s, TCP_IDLE_MS) == TcpMaintenance.FIN, "idle expiry schedules FIN, not RESET");
            int seq = s.serverSeq;
            byte[] fin = s.startFin(TCP_IDLE_MS, true);
            verifyChecksums(fin);
            ParsedPacket p = parsePacket(fin);
            check(p.tcpFlags == (TCP_FIN | TCP_ACK) && p.tcpSeq == seq && p.tcpAck == s.clientNextSeq
                && s.serverSeq == seq + 1 && s.unacked.getFirst().isFin, "FIN consumes one sequence number");
            check(peer.getInputStream().read() == -1 && upstream.isOpen() && s.upShutdownSent, "actual upstream half-close");
            check(maintenanceAction(s, TCP_IDLE_MS + 400) == TcpMaintenance.RETRANSMIT && s.advanceAck(seq + 1)
                && maintenanceAction(s, TCP_IDLE_MS + TCP_CLOSING_MS - 1) == TcpMaintenance.KEEP
                && maintenanceAction(s, TCP_IDLE_MS + TCP_CLOSING_MS) == TcpMaintenance.CLOSE,
                "closing has its own timer and final cleanup sends no reset");
        }
    }

    private static void testTimeoutsAndEviction() {
        TcpSession s = session(1, null);
        check(maintenanceAction(s, TCP_CONNECT_TIMEOUT_MS - 1) == TcpMaintenance.KEEP
            && maintenanceAction(s, TCP_CONNECT_TIMEOUT_MS) == TcpMaintenance.RESET, "connect timeout resets");
        s.state = TcpSession.STATE_ESTABLISHED;
        SentSegment head = new SentSegment(100, new byte[] {1}, false, 0);
        s.track(head);
        head.retries = MAX_RETRIES - 1;
        check(maintenanceAction(s, 3200) == TcpMaintenance.RETRANSMIT, "last retry still allowed");
        head.retries++;
        check(maintenanceAction(s, 3199) == TcpMaintenance.KEEP && maintenanceAction(s, 3200) == TcpMaintenance.RESET,
            "exhausted retries reset after RTO");
        s.clientWindow = 0;
        check(maintenanceAction(s, 3200) == TcpMaintenance.PROBE, "zero window uses persist probe");
        TcpSession game = session(2, null);
        game.sawStrongholdEvent = true;
        TcpSession closing = session(3, null);
        closing.clientFinReceived = true;
        closing.lastActiveAt = 500;
        check(evictionCandidate(Arrays.asList(game, s, closing)) == closing, "closing non-game is first to evict");
        closing.clientFinReceived = false;
        check(evictionCandidate(Arrays.asList(closing, game, s)) == s && evictionCandidate(Arrays.asList(game)) == null,
            "oldest non-game is next; game sessions are protected");
    }

    private static void testDatagrams() {
        ParsedPacket p = parsePacket(clientPacket(1, TCP_SYN, 4096, 7, null));
        for (int size : new int[] {0, 513, 16385, 65507}) {
            byte[] payload = new byte[size];
            Arrays.fill(payload, (byte) 0xff);
            byte[] raw = buildUdpPacket(HTTPS.dstIp, 53, HTTPS.srcIp, 51234, payload, 0, size);
            verifyChecksums(raw);
            check(parse(raw, raw.length, p) && p.payloadLength == size && p.payloadOffset == 28
                && p.tcpWindowScale == -1 && p.tcpMss == 0 && u16(raw, 26) != 0, "complete UDP datagram " + size);
            check(!parse(raw, raw.length - 1, p), "truncated UDP datagram");
            put16(raw, 24, size + 7);
            check(!parse(raw, raw.length, p), "inconsistent UDP length");
            put16(raw, 24, size + 8);
            put16(raw, 6, 0x2000);
            check(!parse(raw, raw.length, p), "first fragment cannot be forwarded as a datagram");
            put16(raw, 6, 1);
            check(!parse(raw, raw.length, p), "non-first fragment rejected");
        }
        try {
            buildUdpPacket(HTTPS.dstIp, 53, HTTPS.srcIp, 51234, new byte[65508], 0, 65508);
            throw new AssertionError("oversized UDP length wrapped");
        } catch (IllegalArgumentException expected) {
            checks++;
        }
    }
}
