package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** 端到端校验 IPv4/TCP/UDP 报文编解码、卫戍二进制帧解码（300/302/303/311/313/367）及 v3.1 聚合状态（图标/4人漏兜/Boss MMO DPS）。 */
public final class VpnCodecAndWireTest {
    private static int checks;

    private static void check(boolean ok, String msg) {
        checks++;
        if (!ok) throw new AssertionError(msg);
    }

    private static void writeStr(DataOutputStream out, String s) throws Exception {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        out.writeShort(b.length);
        out.write(b);
    }

    private static byte[] wrapFrame(int msgId, byte[] body) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        out.writeInt(body.length);
        out.writeInt(msgId);
        out.write(body);
        return baos.toByteArray();
    }

    private static byte[] buildMinimalSceneBody(int state, int round, int selfHp, String previewEnemy, int previewCnt, int previewRound, String escapedEnemy, int bossHp, int[] seatBossDmg) throws Exception {
        return buildSceneBody(state, round, selfHp, previewEnemy, previewCnt, previewRound, escapedEnemy, bossHp, seatBossDmg, false, 0);
    }

    private static void writeDeployments(DataOutputStream out, int firstSeat, boolean assist) throws Exception {
        out.writeShort(2);
        for (int s = firstSeat; s < firstSeat + 2; s++) {
            out.writeByte(s);
            out.writeLong(0); // pieces, equips, traps, positions
            out.writeShort(1);
            out.writeBoolean(true); out.writeShort(s); out.writeShort(0); out.writeByte(s); out.writeByte(s);
            if (assist) { out.writeShort(1); out.write(new byte[7]); }
        }
    }

    private static byte[] buildSceneBody(int state, int round, int selfHp, String previewEnemy, int previewCnt, int previewRound,
            String escapedEnemy, int bossHp, int[] seatBossDmg, boolean deployments, int defeatedRound) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        // scene header: b B B q
        out.writeByte(0);
        out.writeByte(state);
        out.writeByte(round);
        out.writeLong(123456L);
        // runtime (4 seats if boss dmg supplied, else 2 seats)
        int seatCount = seatBossDmg != null ? seatBossDmg.length : 2;
        out.writeShort(seatCount);
        for (int s = 1; s <= seatCount; s++) {
            out.writeByte(s); // uid
            out.writeByte(0); out.writeByte(1); out.writeByte(0);
            out.writeShort(s == 1 ? selfHp : 24);
            out.writeByte(0); out.writeByte(0); out.writeByte(0); out.writeByte(0);
            out.writeInt(seatBossDmg != null ? seatBossDmg[s - 1] : 0);
        }
        // spawn_preview
        if (previewEnemy != null) {
            out.writeShort(1);
            out.writeByte(1);
            writeStr(out, previewEnemy);
            out.writeByte(0);
            out.writeByte(previewCnt);
            out.writeByte(previewRound);
        } else {
            out.writeShort(0);
        }
        // sp_preparations, preparations, boss_rounds, spawn_groups
        out.writeShort(0);
        out.writeShort(0);
        out.writeShort(0);
        out.writeShort(0);
        // escaped_enemies
        if (escapedEnemy != null) {
            out.writeShort(1); // 1 block
            out.writeShort(2); // 2 escaped enemies owned by seat 1
            for (int i = 0; i < 2; i++) {
                out.writeByte(1);
                writeStr(out, escapedEnemy);
                out.writeInt(100 + i);
                out.writeByte(0);
                out.writeByte(0);
            }
            if (deployments) writeDeployments(out, 1, true); else out.writeShort(0);
        } else {
            out.writeShort(0);
        }
        // boss_hp block
        if (bossHp > 0) {
            out.writeShort(1);
            out.writeByte(0);
            out.writeInt(bossHp);
            out.writeShort(0);
            out.writeShort(0); // boss_spawns
            if (deployments) writeDeployments(out, 3, false); else out.writeShort(0);
        } else {
            out.writeShort(0);
        }
        // last_hp_cost, boss_records, global_effects
        out.writeShort(0);
        out.writeShort(defeatedRound == 0 ? 0 : 1);
        if (defeatedRound != 0) {
            out.writeByte(1); out.writeShort(1); writeStr(out, "boss");
            out.writeBoolean(true); out.writeBoolean(defeatedRound == 15);
        }
        out.writeShort(0);
        return baos.toByteArray();
    }

    static byte[] buildFrame300(int seed, String[] bannedBonds, int state, int round, String previewEnemy, int previewCnt, int previewRound) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        writeStr(out, "mode_multi_hard");
        writeStr(out, "stage_01");
        writeStr(out, "boss_1");
        writeStr(out, "boss_2");
        out.writeInt(seed);
        out.writeByte(1); // self_uid
        out.writeShort(bannedBonds.length);
        for (String b : bannedBonds) writeStr(out, b);
        // 4 players in roster
        String[] names = { "Doctor", "Amiya", "Kaltsit", "W" };
        out.writeShort(4);
        for (int s = 1; s <= 4; s++) {
            writeStr(out, "acc_" + s);
            out.writeByte(s); // uid
            out.writeShort(0); // squad slots
            writeStr(out, "");
            writeStr(out, names[s - 1]);
            for (int i = 0; i < 5; i++) writeStr(out, "");
            out.write(new byte[5]);
            writeStr(out, "");
            out.writeByte(0);
            writeStr(out, "");
            out.writeShort(0); // banned_units
        }
        // scene body + enemy_types
        out.write(buildMinimalSceneBody(state, round, 25, previewEnemy, previewCnt, previewRound, null, 0, null));
        out.writeShort(0);
        return wrapFrame(300, baos.toByteArray());
    }

    private static void testPrepTrace(byte[] packet) throws Exception {
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder decoder = new StrongholdWireDecoder();
        StrongholdWireDecoder.Event shop = decoder.feed(StrongholdWireDecoder.DIR_DOWN, packet, 0, packet.length).get(0);
        StrongholdWireDecoder.Event phase = new StrongholdWireDecoder.Event("phase");
        phase.stageSeed = 100;
        phase.round = 4;
        phase.selfUid = 2;
        phase.phase = "special_prep";
        BattleCaptureState.accept(phase, 9000, 10);
        BattleCaptureState.accept(shop, 9001, 15);
        BattleCaptureState.accept(shop, 100, 50);
        org.json.JSONObject live = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll());
        int serial = live.getInt("matchSerial");
        check(live.getInt("prep_trace_count") == 1 && !live.has("prep_trace"), "live poll skips trace and heartbeat dedups");
        org.json.JSONObject first = new org.json.JSONObject(BattleCaptureState.prepTraceJson(serial)).getJSONArray("prep_trace").getJSONObject(0);
        check(first.getInt("t") == 0 && first.getInt("s") == 1 && first.getInt("r") == 4, "relative origin");
        check(first.getInt("c") == 12 && first.getInt("fr") == 1 && first.getInt("gt") == 3
            && first.getInt("sr") == 2 && first.getInt("rq") == 1 && first.getInt("lv") == 4, "wire shop fields");
        check("[[0,3,1042,0],[1,2,102,1]]".equals(first.getJSONArray("sh").toString())
            && "[[101,2005,65537,1,0,[301]]]".equals(first.getJSONArray("p").toString())
            && "[[300,4000],[305,4012]]".equals(first.getJSONArray("eq").toString())
            && "[[6,12,2]]".equals(first.getJSONArray("bd").toString())
            && "[0,0,0,0,0]".equals(first.getJSONArray("sk").toString()), "compact ordered payload");
        shop.messageId = 354;
        shop.refreshSeqBySeat.put(2, 2);
        BattleCaptureState.accept(shop, 10, 90);
        phase.phase = "self";
        BattleCaptureState.accept(phase, 11, 91);
        shop.refreshSeqBySeat.put(2, 3);
        BattleCaptureState.accept(shop, 12, 92);
        org.json.JSONArray trace = new org.json.JSONObject(BattleCaptureState.prepTraceJson(serial)).getJSONArray("prep_trace");
        check(trace.length() == 2 && trace.getJSONObject(1).getLong("t") == 75, "independent clock and late 354");
        phase.phase = "prep";
        BattleCaptureState.accept(phase, 13, 93);
        for (int i = 0; i < 800; i++) {
            shop.refreshSeqBySeat.put(2, i);
            BattleCaptureState.accept(shop, 20, 80);
        }
        org.json.JSONObject report = new org.json.JSONObject(BattleCaptureState.json());
        trace = report.getJSONArray("prep_trace");
        check(report.getBoolean("prep_trace_truncated") && trace.length() == 800
            && trace.getJSONObject(799).getInt("s") == 800 && trace.getJSONObject(799).getLong("t") == 75, "trace hard limit");
        BattleCaptureState.resetMatch();
        org.json.JSONObject previous = new org.json.JSONObject(BattleCaptureState.prepTraceJson(serial));
        check(previous.getInt("matchSerial") == serial && previous.getBoolean("prep_trace_truncated")
            && trace.toString().equals(previous.getJSONArray("prep_trace").toString())
            && "{}".equals(BattleCaptureState.prepTraceJson(-1)), "previous match serial cache");
    }

    private static void testSelfShopTelemetry() {
        BattleCaptureState.resetMatch();
        long version = BattleCaptureState.getStateVersion();
        StrongholdEnemyCatalog.registerCatalogForTest(9001, "chess_test_a", "char_test");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(9001, "测试干员", null);
        StrongholdEnemyCatalog.registerCatalogForTest(9002, "chess_test_b", "char_test");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(9002, "测试干员", null);
        StrongholdEnemyCatalog.registerTrapForTest(9003, "chess_equip_test", "trap_test", "测试装备", "EQUIP");
        StrongholdWireDecoder.Event event = new StrongholdWireDecoder.Event("phase");
        event.round = 4;
        event.selfUid = 2;
        event.phase = "prep";
        event.modeId = "seq1";
        java.util.Map<Integer, Integer> pieces = new java.util.HashMap<>();
        pieces.put(10, 9001);
        pieces.put(11, 9001);
        pieces.put(12, 9002);
        event.pieceIds.put(2, pieces);
        event.shopGoodsBySeat.put(2, java.util.Arrays.asList(new int[]{3, 4, 9001, 1}, new int[]{0, 3, 9003, 0}));
        event.shopGoodsBySeat.put(1, java.util.Collections.emptyList());
        BattleCaptureState.accept(event);
        BattleCaptureState.TelemetrySnapshot snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.stateVersion > version && snap.stateVersion == BattleCaptureState.getStateVersion(), "capture version");
        check("seq1".equals(snap.modeId) && snap.selfShopGoods.size() == 2, "self shop telemetry");
        BattleCaptureState.ShopGoodSnapshot good = snap.selfShopGoods.get(0);
        check(good.slot == 3 && good.price == 4 && good.identifier == 9001 && !good.purchased
            && !good.isEquip && "测试干员".equals(good.name) && "char_test".equals(good.charId), "frozen good still available");
        check(snap.selfShopGoods.get(1).isEquip && snap.selfOwnedCounts.get("测试干员") == 2
            && snap.selfGoldenNames.contains("测试干员"), "equipment and normal/golden counts");
        event.shopGoodsBySeat.put(2, java.util.Collections.singletonList(new int[]{0, 3, 9003, 0}));
        BattleCaptureState.accept(event);
        check(BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.size() == 1 && snap.selfShopGoods.size() == 2,
            "purchased slot disappears and old snapshot remains stable");
        BattleCaptureState.noteGameConnectionClosed();
        BattleCaptureState.TelemetrySnapshot closed = BattleCaptureState.buildTelemetrySnapshot();
        check("end".equals(closed.phase) && closed.selfShopGoods.isEmpty() && closed.stateVersion > snap.stateVersion, "disconnect closes match");
        BattleCaptureState.noteGameConnectionClosed();
        check(BattleCaptureState.getStateVersion() == closed.stateVersion, "duplicate disconnect");
        BattleCaptureState.resetMatch();
    }

    private static void testOwnShopRoster() throws Exception {
        // Seat 2 bans a card that seat 1 is free to buy. Decode through the real 300 reader.
        ByteArrayOutputStream frame = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(frame);
        for (String text : Arrays.asList("mode_multi_hard", "synthetic", "", "")) writeStr(out, text);
        out.writeInt(3302); out.writeByte(1); out.writeShort(0); out.writeShort(2);
        for (int seat = 2; seat >= 1; seat--) {
            writeStr(out, ""); out.writeByte(seat); out.writeShort(0); writeStr(out, "");
            writeStr(out, "test"); out.write(new byte[20]);
            out.writeShort(seat == 2 ? 1 : 0);
            if (seat == 2) { writeStr(out, "yanShip"); out.writeShort(1); out.writeShort(9201); }
        }
        byte[] bytes = frame.toByteArray();
        StrongholdWireDecoder.Event roster = StrongholdWireDecoder.decodeSafe(1, 300, bytes, 0, bytes.length);
        check(roster.ownBansReceived && roster.bannedUnits.isEmpty() && roster.bannedUnitBonds.isEmpty(), "own empty ban row wins");
        StrongholdWireDecoder.Event truncated = StrongholdWireDecoder.decodeSafe(1, 300, bytes, 0, bytes.length - 1);
        check(!truncated.ownBansReceived && truncated.bannedUnits.isEmpty(), "truncated own row stays unknown");
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        BattleCaptureState.accept(truncated);
        check(!snapshot().getBoolean("bansConfirmed"), "missing bans are not an authoritative zero");
        StrongholdEnemyCatalog.registerCatalogForTest(9201, "chess_demo_a", "char_demo");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(9201, "测试卡", Collections.singletonList("阿戈尔"));
        roster.round = 1; roster.phase = "prep";
        roster.shopGoodsBySeat.put(1, Collections.singletonList(new int[]{0, 3, 9201, 0}));
        StrongholdWireDecoder.SquadSlot alternate = new StrongholdWireDecoder.SquadSlot(
                "chess_demo_a", "char_demo", "", "", "", "", 0, 1, 1, Collections.singletonList("preciShip"), false);
        roster.squadSlotsBySeat.put(2, Collections.singletonList(alternate));
        BattleCaptureState.accept(roster);
        BattleCaptureState.TelemetrySnapshot snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.banCount == 0 && snap.selfShopGoods.get(0).covenants.equals(Collections.singletonList("阿戈尔")),
                "static fallback does not borrow another seat's squad");
        roster.shopGoodsBySeat.clear();
        roster.squadSlotsBySeat.put(1, Collections.singletonList(alternate));
        BattleCaptureState.accept(roster);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.selfShopGoods.get(0).covenants.equals(Collections.singletonList("精准")), "late self roster updates this shelf");
        java.util.Set<String> empty = Collections.emptySet(), card = Collections.singleton("测试卡");
        JSONObject config = new JSONObject().put("matchSerial", snap.matchId).put("selected", new JSONArray().put("精准"))
                .put("bannedCovenants", new JSONArray().put("阿戈尔"));
        check("凑盟约".equals(OverlayService.computeShopHighlights(snap, empty, empty, empty, empty, empty, true, true, true,
                card, new OverlayService.ShopRules(config)).get(5)), "dynamic covenant overrides stale static ban");
        config.put("selected", new JSONArray().put("阿戈尔"));
        check(OverlayService.computeShopHighlights(snap, empty, empty, empty, empty, card, true, true, true,
                empty, new OverlayService.ShopRules(config)).isEmpty(), "old bond cannot match");
        config.put("selected", new JSONArray().put("精准")).put("excluded", new JSONArray().put("char_demo"));
        check(OverlayService.computeShopHighlights(snap, empty, empty, empty, empty, card, true, true, true,
                empty, new OverlayService.ShopRules(config)).isEmpty(), "per-card exclusion");
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, card, true, true, true,
                empty, new OverlayService.ShopRules(config)).size() == 1, "exclusion is only for covenant matching");
        config.put("bannedOperators", new JSONArray().put("测试卡"));
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, card, true, true, true,
                empty, new OverlayService.ShopRules(config)).isEmpty(), "explicit ban precedes manual selection");
        config.put("matchSerial", snap.matchId + 1);
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, card, true, true, true,
                card, new OverlayService.ShopRules(config)).size() == 1, "stale ban cannot cross matches");
        roster.squadSlotsBySeat.put(1, Collections.singletonList(new StrongholdWireDecoder.SquadSlot(
                "chess_demo_a", "char_demo", "", "", "", "", 0, 1, 1, Collections.singletonList("preciShip"), true)));
        BattleCaptureState.accept(roster);
        check(OverlayService.computeShopHighlights(BattleCaptureState.buildTelemetrySnapshot(), card, empty, empty, empty,
                card, true, true, true, empty, new OverlayService.ShopRules(config)).isEmpty(), "unavailable card is never painted");
        StrongholdWireDecoder.SquadSlot wrongTier = new StrongholdWireDecoder.SquadSlot(
                "chess_other_tier_a", "char_demo", "", "", "", "", 0, 1, 1, Collections.singletonList("yanShip"), true);
        for (List<StrongholdWireDecoder.SquadSlot> rows : Arrays.asList(
                Arrays.asList(wrongTier, alternate), Arrays.asList(alternate, wrongTier))) {
            roster.squadSlotsBySeat.put(1, rows);
            BattleCaptureState.accept(roster);
            BattleCaptureState.ShopGoodSnapshot current = BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.get(0);
            check(!current.unavailable && current.covenants.equals(Collections.singletonList("精准")),
                    "chess ID takes precedence over another tier of the same operator, independent of order");
        }
        StrongholdWireDecoder.SquadSlot sameTier = new StrongholdWireDecoder.SquadSlot(
                "chess_demo_b", "char_demo", "", "", "", "", 0, 1, 1, Collections.singletonList("preciShip"), false);
        roster.squadSlotsBySeat.put(1, Arrays.asList(wrongTier, sameTier));
        BattleCaptureState.accept(roster);
        check(!BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.get(0).unavailable,
                "the alternate grade of this tier still beats another tier");
        StrongholdWireDecoder.Event cleared = StrongholdWireDecoder.decodeSafe(1, 300, bytes, 0, bytes.length);
        cleared.phase = "prep"; cleared.round = 1;
        BattleCaptureState.accept(cleared);
        check(BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.get(0).covenants.equals(Collections.singletonList("阿戈尔")),
                "a complete empty squad removes the old roster and returns to static data");

        roster.squadSlotsBySeat.clear();
        roster.bannedUnits.put("yanShip", Collections.singletonList(9201));
        roster.bannedUnitBonds.add("yanShip");
        BattleCaptureState.accept(roster);
        BattleCaptureState.TelemetrySnapshot before = BattleCaptureState.buildTelemetrySnapshot();
        check(before.selfShopGoods.get(0).unavailable && before.bannedCovenants.contains("炎"), "own nonempty ban row");
        truncated.phase = "prep"; truncated.round = 1;
        BattleCaptureState.accept(truncated);
        check(BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.get(0).unavailable,
                "a truncated own ban row does not replace previously confirmed bans");
        BattleCaptureState.accept(cleared);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.banCount == 0 && snap.bannedCovenants.isEmpty() && !snap.selfShopGoods.get(0).unavailable
                && snapshot().getJSONArray("bannedOperators").length() == 0 && before.bannedCovenants.contains("炎"),
                "explicit own zero removes previous private bans without mutating older snapshots");
        BattleCaptureState.accept(roster);
        StrongholdWireDecoder.Event nextSeat = new StrongholdWireDecoder.Event("phase");
        nextSeat.messageId = 300; nextSeat.selfUid = 2; nextSeat.round = 1; nextSeat.phase = "prep"; nextSeat.stageSeed = 3302;
        nextSeat.shopGoodsBySeat.put(2, Collections.singletonList(new int[]{0, 3, 9201, 0}));
        BattleCaptureState.accept(nextSeat);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.selfSeat == 2 && snap.banCount == -1 && !snap.selfShopGoods.get(0).unavailable
                && snapshot().getJSONArray("rawBannedUnits").length() == 0, "seat change discards the last seat's private data");
        nextSeat.ownBansReceived = true;
        nextSeat.bannedBonds.add("egirShip");
        BattleCaptureState.accept(nextSeat);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.bannedCovenants.contains("阿戈尔") && snap.standby().bannedCovenants.isEmpty(),
                "only live telemetry carries the captured covenant bans");
        config = new JSONObject().put("matchSerial", 0);
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, empty, false, false, true,
                empty, new OverlayService.ShopRules(config)).isEmpty(), "collapsed drawer uses native bans before its next poll");
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, empty, false, false, true,
                empty).isEmpty(), "no rules yet still respects captured covenant bans");
        config.put("matchSerial", snap.matchId);
        check(OverlayService.computeShopHighlights(snap, card, empty, empty, empty, empty, false, false, true,
                empty, new OverlayService.ShopRules(config)).size() == 1, "same-match manual correction takes priority");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.setStatus(true, "running", "");
        BattleCaptureState.accept(nextSeat, false);
        nextSeat.shopGoodsBySeat.clear();
        BattleCaptureState.accept(nextSeat);
        BattleCaptureState.onCatalogReloaded();
        check(BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.equals(snap.selfShopGoods),
                "tail packets, roster and dictionary refresh cannot revive a pre-restart shelf");
        nextSeat.shopGoodsBySeat.put(2, Collections.singletonList(new int[]{0, 3, 9201, 0}));
        BattleCaptureState.accept(nextSeat);
        check(!BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.equals(snap.selfShopGoods), "fresh shelf resumes after restart");
        // Real DIY catalog entries have neither a static name nor a char ID.
        StrongholdEnemyCatalog.loadStrongholdCatalogJson("{\"operators\":{\"char_9300_demo\":\"自选测试\"},\"chess_by_id\":{"
                + "\"9300\":{\"chess_id\":\"chess_char_5_diy1_a\"},\"9301\":{\"chess_id\":\"chess_char_5_diy1_b\"}}}");
        StrongholdWireDecoder.SquadSlot diy = new StrongholdWireDecoder.SquadSlot("chess_char_5_diy1_a", "char_9300_demo",
                "", "", "", "", 0, 1, 1, Collections.singletonList("preciShip"), false);
        nextSeat.squadSlotsBySeat.put(1, Collections.singletonList(diy));
        nextSeat.shopGoodsBySeat.put(2, Collections.singletonList(new int[]{0, 3, 9300, 0}));
        nextSeat.pieceIds.put(2, Collections.singletonMap(51, 9301));
        BattleCaptureState.accept(nextSeat);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.selfShopGoods.get(0).charId.isEmpty() && snap.selfGoldenNames.isEmpty(),
                "a teammate cannot supply the DIY identity for either the local shelf or the local golden count");
        nextSeat.squadSlotsBySeat.put(2, Collections.singletonList(diy));
        nextSeat.shopGoodsBySeat.clear();
        BattleCaptureState.accept(nextSeat);
        snap = BattleCaptureState.buildTelemetrySnapshot();
        check(snap.selfShopGoods.get(0).covenants.equals(Collections.singletonList("精准"))
                && snap.selfGoldenNames.contains("自选测试"), "late own DIY row resolves both normal and golden pieces");
        BattleCaptureState.resetMatch();
    }

    private static void testShopSnapshotDelivery() throws Exception {
        // JVM 的 android.jar 不运行主线程；核实真实入口在节流前已接收该帧，不能只检查手动取出的快照。
        java.lang.reflect.Field frames = OverlayService.class.getDeclaredField("frames");
        frames.setAccessible(true);
        java.lang.reflect.Field version = OverlayFrameState.class.getDeclaredField("version");
        version.setAccessible(true);
        StrongholdEnemyCatalog.registerCatalogForTest(9101, "chess_let_a", "char_let");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(9101, "烈夏", null);
        StrongholdEnemyCatalog.registerCatalogForTest(9102, "chess_let_b", "char_let");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(9102, "烈夏", null);
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        StrongholdWireDecoder.Event solo = new StrongholdWireDecoder.Event("phase");
        solo.round = 1;
        solo.phase = "prep";
        solo.modeId = "mode_single_1";
        BattleCaptureState.accept(solo);
        java.util.Set<String> empty = Collections.emptySet();
        for (int count = 1; count <= 2; count++) {
            byte[] prep = buildPrep306(1, 1, count == 1 ? new int[]{10} : new int[]{10, 11},
                count == 1 ? new int[]{9101} : new int[]{9101, 9101}, new int[count][0],
                count == 1 ? new int[]{65537} : new int[]{65537, 0}, new int[0], new int[0], 9101);
            if (count == 2) {
                ByteArrayOutputStream purchase = new ByteArrayOutputStream();
                purchase.write(new byte[]{0, 0, 0, 0, 0, 0, 1});
                purchase.write(prep, 8, prep.length - 8);
                prep = wrapFrame(354, purchase.toByteArray());
            }
            BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, prep));
            BattleCaptureState.TelemetrySnapshot snap = BattleCaptureState.buildTelemetrySnapshot();
            check(version.getLong(frames.get(null)) == snap.stateVersion, "same-level purchase reached overlay before throttle");
            OverlayFrameState live = (OverlayFrameState) frames.get(null);
            check(OverlayService.shopTargetReady(OverlayService.shopLiveReady(live.live(snap), true, false), true, live, snap),
                    "landscape ball keeps receiving the 306 shelf and 354 purchase");
            check(snap.selfSeat == 1 && snap.selfOwnedCounts.getOrDefault("烈夏", 0) == count, "solo deployed + bench");
            String label = OverlayService.computeShopHighlights(snap, empty, empty, empty, empty, empty, true, true, true, empty).get(5);
            check((count == 1 ? "场上未精锐" : "差1追金").equals(label), "first and second purchase labels");
        }
        StrongholdWireDecoder.Event runtime = new StrongholdWireDecoder.Event("runtime");
        runtime.pieceIds.put(1, Collections.singletonMap(12, 9102));
        BattleCaptureState.accept(runtime);
        BattleCaptureState.TelemetrySnapshot gold = BattleCaptureState.buildTelemetrySnapshot();
        check(version.getLong(frames.get(null)) == gold.stateVersion && gold.selfOwnedCounts.isEmpty()
            && gold.selfGoldenNames.contains("烈夏"), "piece-only change delivers gold without normal copies");
        runtime.pieceIds.put(1, Collections.emptyMap());
        BattleCaptureState.accept(runtime);
        BattleCaptureState.TelemetrySnapshot sold = BattleCaptureState.buildTelemetrySnapshot();
        check(version.getLong(frames.get(null)) == sold.stateVersion && sold.selfGoldenNames.isEmpty()
            && OverlayService.computeShopHighlights(sold, empty, empty, empty, empty, empty, true, true, true, empty).isEmpty(),
            "empty piece map delivers sale and clears automatic tracking");
        BattleCaptureState.noteGameConnectionClosed();
        BattleCaptureState.TelemetrySnapshot ended = BattleCaptureState.buildTelemetrySnapshot();
        check(!ended.inMatch() && ended.vpnRunning && "end".equals(ended.phase)
            && ended.currentRound == 1 && ended.selfSeat == 1, "exit preserves the finished capture");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    private static void testOverlayMatchExit() throws Exception {
        java.lang.reflect.Field field = OverlayService.class.getDeclaredField("frames");
        field.setAccessible(true);
        OverlayFrameState frames = (OverlayFrameState) field.get(null);
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        StrongholdWireDecoder.Event phase = new StrongholdWireDecoder.Event("phase");
        phase.round = 15;
        phase.phase = "boss";
        phase.selfUid = 2;
        phase.bossHp = 10000;
        phase.stageSeed = 100;
        BattleCaptureState.accept(phase);
        BattleCaptureState.TelemetrySnapshot boss = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.live(boss) && boss.boss != null && OverlayService.resolveActiveMatchRound(boss, 0) == 15,
            "live R15 boss reaches the overlay");

        phase.phase = "end";
        BattleCaptureState.accept(phase);
        BattleCaptureState.TelemetrySnapshot end = BattleCaptureState.buildTelemetrySnapshot();
        BattleCaptureState.TelemetrySnapshot idle = frames.forDisplay(end);
        check(idle.vpnRunning && idle.currentRound == 0 && idle.selfSeat == 0 && idle.boss == null
            && idle.cumulativeLeak == null && idle.recentLogs.isEmpty() && idle.selfShopGoods.isEmpty()
            && idle.selfOwnedCounts.isEmpty() && idle.selfGoldenNames.isEmpty()
            && OverlayService.resolveActiveMatchRound(end, 15) == 0, "settlement has no previous match HUD");
        frames.observe(boss);
        check(!frames.live(boss) && !frames.shopLive(boss) && frames.forDisplay(boss).currentRound == 0,
            "late throttled boss frame cannot revive settlement");
        org.json.JSONObject report = new org.json.JSONObject(BattleCaptureState.json());
        check(report.getInt("round") == 15 && "end".equals(report.getString("phase")),
            "display reset keeps the archived round and phase");

        StrongholdWireDecoder.Event opening = new StrongholdWireDecoder.Event("phase");
        opening.phase = "prep";
        opening.round = 1;
        opening.selfUid = 1;
        opening.stageSeed = 101;
        BattleCaptureState.accept(opening);
        byte[] prep = buildPrep306(1, 1, new int[]{10}, new int[]{9101}, new int[1][0],
            new int[]{65537}, new int[0], new int[0], 9101);
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, prep));
        BattleCaptureState.TelemetrySnapshot shop = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.shopLive(shop) && !shop.selfShopGoods.isEmpty() && !shop.selfOwnedCounts.isEmpty()
            && OverlayService.resolveActiveMatchRound(shop, 15) == 1, "new R1 opens a fresh shelf");
        BattleCaptureState.noteGameConnectionClosed();
        check(!frames.live(shop) && frames.forDisplay(shop).selfShopGoods.isEmpty()
            && BattleCaptureState.buildTelemetrySnapshot().selfShopGoods.isEmpty(), "disconnect clears the entire shelf");
        opening.stageSeed = 102;
        BattleCaptureState.accept(opening);
        BattleCaptureState.TelemetrySnapshot next = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.live(next) && !frames.shopLive(shop) && next.selfOwnedCounts.isEmpty()
            && next.selfShopGoods.isEmpty(), "R1 to R1 clears previous pieces and rejects old shelf");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.TelemetrySnapshot stopped = BattleCaptureState.buildTelemetrySnapshot();
        check(!frames.live(next) && !frames.forDisplay(stopped).vpnRunning
            && OverlayService.resolveActiveMatchRound(stopped, 15) == 0, "stopped capture ignores pending round");
        BattleCaptureState.setStatus(true, "running", "");
        check(frames.forDisplay(BattleCaptureState.buildTelemetrySnapshot()).currentRound == 0,
            "status-only restart cannot reopen the retained round");
        opening.round = 2;
        BattleCaptureState.accept(opening);
        check(frames.live(BattleCaptureState.buildTelemetrySnapshot()), "new game data reopens HUD");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    static byte[] buildConnection310(int seat, int conn, int hp) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeShort(1);
        out.writeByte(seat);
        out.writeBoolean(hp == 0);
        out.writeByte(conn);
        out.writeByte(4);
        out.writeShort(hp);
        out.writeByte(2);
        out.write(new byte[7]);
        return wrapFrame(310, bytes.toByteArray());
    }

    private static void connection310(int seat, int conn, int hp) throws Exception {
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildConnection310(seat, conn, hp)));
    }

    private static void checkLivePresence(String presence, boolean active) throws Exception {
        org.json.JSONObject live = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll());
        check(presence.equals(live.getString("overlayPresence")) && live.getBoolean("inActiveMatch") == active
                && BattleCaptureState.buildTelemetrySnapshot().inMatch() == active, "live state " + presence + "/" + active);
    }

    private static void testCaptureRestart() throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        BattleCaptureState.accept(singleFrame(1, buildFrame300(703, new String[]{"yanShip"}, 3, 8, null, 0, 0)));
        BattleCaptureState.accept(singleFrame(1, buildPrep306(1, 8, new int[]{10}, new int[]{9101}, new int[1][0],
                new int[]{65537}, new int[0], new int[0], 9101, 9102)));
        connection310(1, 1, 10);
        org.json.JSONObject before = snapshot();
        check(before.getInt("round") == 8 && "prep".equals(before.getString("phase")) && before.getBoolean("bansConfirmed")
                && before.getJSONArray("prep_trace").length() > 0, "R8 prep report with bans and trace");
        checkLivePresence("NORMAL", true);
        BattleCaptureState.setStatus(false, "idle", "");
        check(!new org.json.JSONObject(BattleCaptureState.jsonForLivePoll()).getBoolean("sessionFresh"), "stop expires session");
        BattleCaptureState.setStatus(true, "running", "");
        org.json.JSONObject waiting = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll());
        check(!waiting.getBoolean("inActiveMatch") && !waiting.getBoolean("sessionFresh")
                && waiting.getInt("round") == 8 && waiting.getBoolean("bansConfirmed"), "restart cannot replay archived R8");
        org.json.JSONObject after = snapshot();
        check(!after.has("sessionFresh") && !after.has("inActiveMatch") && !after.has("overlayPresence")
                && before.put("updatedAt", after.getLong("updatedAt")).similar(after), "restart preserves entire report");
        BattleCaptureState.accept(singleFrame(1, buildConnection310(1, 1, 10)), false);
        BattleCaptureState.notePacket();
        check(!new org.json.JSONObject(BattleCaptureState.jsonForLivePoll()).getBoolean("sessionFresh"),
                "closing stream and packet counters cannot refresh the session");
        connection310(1, 1, 10);
        org.json.JSONObject fresh = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll());
        check(fresh.getBoolean("inActiveMatch") && fresh.getBoolean("sessionFresh") && fresh.getInt("round") == 8,
                "identical live 310 immediately restores R8");
        BattleCaptureState.setStatus(true, "running", "");
        checkLivePresence("NORMAL", true);
        BattleCaptureState.resetMatch();
        check(!new org.json.JSONObject(BattleCaptureState.jsonForLivePoll()).getBoolean("sessionFresh"), "reset expires session");
        BattleCaptureState.setStatus(false, "idle", "");
    }

    private static void testOverlayPresence() throws Exception {
        java.lang.reflect.Field field = OverlayService.class.getDeclaredField("frames");
        field.setAccessible(true);
        OverlayFrameState frames = (OverlayFrameState) field.get(null);
        OverlayService.MatchHudState hud = new OverlayService.MatchHudState();
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        String[] bans = {"swiftShip"};
        BattleCaptureState.accept(singleFrame(1, buildFrame300(701, bans, 3, 4, "enemy_1005_yokai_2", 3, 4)));
        byte[] prep = buildPrep306(1, 4, new int[]{10}, new int[]{9101}, new int[1][0],
                new int[]{65537}, new int[0], new int[0], 9101, 9102);
        BattleCaptureState.accept(singleFrame(1, prep));
        connection310(2, 3, 10);
        connection310(1, 2, 10);
        BattleCaptureState.TelemetrySnapshot shop = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.shopLive(shop) && shop.selfShopGoods.size() == 2 && OverlayService.flyingWaveAlert(shop, null) != null,
                "another player quitting and self reconnecting keep shelf and flight alert");
        hud.observe(shop, frames.live(shop), false, false, false);
        hud.detailQuickHidden = true;
        String archive = BattleCaptureState.json();
        checkLivePresence("NORMAL", true);
        check(!archive.contains("\"overlayPresence\"") && !archive.contains("\"inActiveMatch\""), "no display fields in archive");
        BattleCaptureState.noteGameConnectionClosing();
        checkLivePresence("SUSPECT", false);
        BattleCaptureState.TelemetrySnapshot closing = BattleCaptureState.buildTelemetrySnapshot();
        BattleCaptureState.TelemetrySnapshot display = frames.forDisplay(closing);
        hud.observe(closing, display.inMatch(), false, false, false);
        check(!frames.live(shop) && !closing.confirmedExit() && display.currentRound == 0 && display.selfShopGoods.isEmpty()
                && display.cumulativeLeak == null && OverlayService.flyingWaveAlert(closing, null) == null
                && !hud.standbyAutoMinimized && hud.detailQuickHidden, "last flow closing only hides the display");
        check(archive.equals(BattleCaptureState.json()), "tentative disconnect does not change any report field");
        BattleCaptureState.noteGameConnectionClosing();
        BattleCaptureState.notePacket();
        BattleCaptureState.setStatus(true, "running", "");
        check(!frames.live(BattleCaptureState.buildTelemetrySnapshot()), "packet counters and status cannot reopen HUD");
        connection310(1, 2, 10);
        BattleCaptureState.TelemetrySnapshot resumed = BattleCaptureState.buildTelemetrySnapshot();
        checkLivePresence("NORMAL", true);
        hud.observe(resumed, frames.live(resumed), false, false, false);
        check(frames.shopLive(resumed) && !frames.shopLive(shop) && hud.detailQuickHidden
                && resumed.selfShopGoods.equals(shop.selfShopGoods), "identical fresh 310 resumes, not a stale tail");
        BattleCaptureState.noteGameConnectionClosing();
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.setStatus(true, "running", "");
        check(!frames.live(BattleCaptureState.buildTelemetrySnapshot()), "restart during pending disconnect stays in standby");
        connection310(1, 1, 10);
        resumed = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.live(resumed) && !frames.shopLive(resumed), "first new event after restart restores rows but not stale goods");
        BattleCaptureState.accept(singleFrame(1, prep));
        check(frames.shopLive(BattleCaptureState.buildTelemetrySnapshot()), "fresh 306 restores shelf after VPN restart");
        connection310(1, 1, 0);
        BattleCaptureState.TelemetrySnapshot spectating = BattleCaptureState.buildTelemetrySnapshot();
        check(spectating.selfHp == 0 && frames.live(spectating), "elimination is not a voluntary quit");
        checkLivePresence("NORMAL", true);
        BattleCaptureState.noteGameConnectionClosing();
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildConnection310(1, 3, 0)), false);
        BattleCaptureState.TelemetrySnapshot quit = BattleCaptureState.buildTelemetrySnapshot();
        checkLivePresence("EXITED", false);
        display = frames.forDisplay(quit);
        hud.observe(quit, display.inMatch(), false, false, false);
        check(quit.presence == BattleCaptureState.OverlayPresence.EXITED && quit.confirmedExit()
                && hud.standbyAutoMinimized && !hud.detailQuickHidden && !frames.live(spectating)
                && display.selfShopGoods.isEmpty() && display.currentRound == 0 && display.cumulativeLeak == null
                && OverlayService.flyingWaveAlert(quit, null) == null, "own conn=3 confirms exit even on a closing stream");
        org.json.JSONObject report = snapshot();
        check(report.getInt("round") == 4 && report.getInt("selfSeat") == 1 && "prep".equals(report.getString("phase"))
                && report.getJSONObject("player_conn_states").getInt("1") == 3 && report.getInt("prep_trace_count") > 0,
                "exit keeps original phase, player, shop trace and conn state in archive");
        connection310(2, 1, 10);
        connection310(1, 2, 10);
        check(!frames.live(BattleCaptureState.buildTelemetrySnapshot()), "peer updates or conn=2 cannot undo explicit quit");
        connection310(1, 1, 10);
        resumed = BattleCaptureState.buildTelemetrySnapshot();
        hud.observe(resumed, frames.live(resumed), false, false, false);
        check(frames.shopLive(resumed) && !hud.standbyAutoMinimized, "same-match online frame restores HUD");
        connection310(1, 3, 10);
        BattleCaptureState.accept(singleFrame(1, buildFrame300(702, bans, 4, 1, null, 0, 0)));
        BattleCaptureState.accept(singleFrame(0, buildSelfFinish311(1, new int[0], new int[0])));
        BattleCaptureState.TelemetrySnapshot finish = BattleCaptureState.buildTelemetrySnapshot();
        check(frames.live(finish) && finish.matchId != quit.matchId && finish.selfShopGoods.isEmpty()
                && "self".equals(finish.phase), "new 300 resets quit and 311 is not an exit");
        sceneAt(1, 7, 2000);
        check(frames.live(BattleCaptureState.buildTelemetrySnapshot()), "ordinary settle stays in match");
        checkLivePresence("NORMAL", true);
        sceneAt(14, 6, 3000);
        sceneAt(14, 7, 4000);
        check(frames.live(BattleCaptureState.buildTelemetrySnapshot())
                && snapshot().getJSONObject("bossRounds").getJSONObject("14").getBoolean("boss_ended"),
                "boss settlement ends boss accounting, not the match");
        BattleCaptureState.noteGameConnectionClosing();
        BattleCaptureState.noteGameConnectionClosed();
        BattleCaptureState.TelemetrySnapshot end = BattleCaptureState.buildTelemetrySnapshot();
        check(end.confirmedExit() && "end".equals(end.phase) && !frames.live(end), "formal close ends the archived match");
        checkLivePresence("NORMAL", false);
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    // android.jar 没有可用的 Looper。先排队，再逐项放行到独立的单线程，保留 post 与执行之间的窗口。
    private static final class HudQueue implements OverlayService.ThrottleScheduler, AutoCloseable {
        final java.util.ArrayDeque<Runnable> ready = new java.util.ArrayDeque<>();
        final java.util.ArrayDeque<Runnable> tails = new java.util.ArrayDeque<>();
        final java.util.concurrent.ExecutorService main = java.util.concurrent.Executors.newSingleThreadExecutor();
        @Override public long nowMs() { return 100L; }
        @Override public void postImmediate(Runnable task) { ready.addLast(task); }
        @Override public void postDelayed(Runnable task, long delayMs) { tails.addLast(task); }
        void next() throws Exception { main.submit(ready.removeFirst()).get(5, java.util.concurrent.TimeUnit.SECONDS); }
        @Override public void close() { main.shutdownNow(); }
    }

    private static BattleCaptureState.TelemetrySnapshot displayedSnapshot() throws Exception {
        java.lang.reflect.Field field = OverlayService.class.getDeclaredField("liveTelemetry");
        field.setAccessible(true);
        return (BattleCaptureState.TelemetrySnapshot) field.get(null);
    }

    private static void resetHud() {
        RoundScanState.reset();
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
        // 与真实抓包版本一起推进显示下限，清除 JVM 没有 Looper 投递的上一张快照。
        OverlayService.applyTelemetrySnapshotOnMain(null);
    }

    private static void testObservedBeforeSubmit() throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        try (HudQueue queue = new HudQueue()) {
            OverlayService.TelemetryThrottle<BattleCaptureState.TelemetrySnapshot> throttle =
                    new OverlayService.TelemetryThrottle<>(OverlayService.TELEMETRY_THROTTLE_MS, queue,
                            OverlayService::applyTelemetrySnapshotOnMain);
            BattleCaptureState.accept(singleFrame(1, buildFrame300(705, new String[0], 3, 2, null, 0, 0)));
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            queue.next();
            check(displayedSnapshot().currentRound == 2, "R02 already displayed");
            long fit = OverlayService.currentFitGeneration();
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            BattleCaptureState.accept(singleFrame(1, buildPrep306(1, 3, new int[]{10}, new int[]{9101},
                    new int[1][0], new int[]{65537}, new int[0], new int[0], 9101)));
            // 生产入口已观察 306，此时放行仍持有效票据的旧 R02，再给测试队列投递 R03。
            queue.next();
            int between = displayedSnapshot().currentRound;
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            queue.next();
            long fitDelta = OverlayService.currentFitGeneration() - fit;
            check(between == 2 && displayedSnapshot().currentRound == 3 && fitDelta == 0,
                    "R02 -> " + between + " -> " + displayedSnapshot().currentRound + ", fit delta " + fitDelta);
        } finally {
            resetHud();
        }
    }

    private static void testOcrStandby() throws Exception {
        resetHud();
        try {
            RoundScanState.begin();
            RoundScanState.projectionReady(2400, 1080);
            RoundScanState.calibrate("preview", 2400, 1080);
            check(RoundScanState.select(.1, .1, .2, .2), "round OCR starts");
            check(displayedSnapshot() == null && !OverlayService.applyObservedRound(1), "no unconfirmed round before HUD startup");
            check(RoundScanState.observe(1, RoundScanState.generation()), "embedded guide confirms OCR before HUD startup");
            OverlayService.applyObservedRound(1);
            OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
            check(OverlayService.getCurrentRound() == 1
                    && OverlayService.resolveActiveMatchRound(displayedSnapshot(), 1) == 1
                    && !RoundScanState.observe(1, RoundScanState.generation()), "first standby restores OCR without a second notice");
            for (boolean running : new boolean[]{false, true}) {
                BattleCaptureState.setStatus(running, running ? "running" : "idle", "");
                OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
                BattleCaptureState.TelemetrySnapshot standby = displayedSnapshot();
                int round = running ? 3 : 2;
                check(standby != null && !standby.inMatch() && standby.currentRound == 0, "real startup standby");
                check(OverlayService.resolveActiveMatchRound(standby, round) == 0, "strip alone is not OCR");
                check(RoundScanState.observe(round, RoundScanState.generation()), "OCR confirmed");
                boolean refresh = OverlayService.applyObservedRound(round);
                int pending = OverlayService.getCurrentRound();
                int display = OverlayService.resolveActiveMatchRound(standby, pending);
                check(refresh && pending == round && display == round,
                        "refresh=" + refresh + ", pending=" + pending + ", display=" + display);
                check(("R0" + round).equals(OverlayService.roundBadge(standby.vpnRunning, display, standby.phase, false, 0)),
                        "OCR round takes precedence over the VPN prompt");
                OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
                check(OverlayService.getCurrentRound() == round, "reapplying the same standby keeps a confirmed scan");
            }
            BattleCaptureState.setStatus(false, "idle", "");
            assertClearedRound("stop before first protocol frame");
            BattleCaptureState.setStatus(true, "running", "");
            BattleCaptureState.accept(singleFrame(1, buildFrame300(706, new String[0], 3, 8, null, 0, 0)));
            OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
            check(OverlayService.resolveActiveMatchRound(displayedSnapshot(), 3) == 8, "protocol wins over OCR");
            BattleCaptureState.noteGameConnectionClosing();
            assertClearedRound("half-close");
            connection310(1, 1, 10);
            OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
            connection310(1, 3, 10);
            assertClearedRound("self exit");
            BattleCaptureState.noteGameConnectionClosed();
            assertClearedRound("end");
            BattleCaptureState.setStatus(false, "idle", "");
            assertClearedRound("retained R08 after stop");
            BattleCaptureState.setStatus(true, "running", "");
            assertClearedRound("restart with retained report");
            check(RoundScanState.observe(9, RoundScanState.generation()) && !OverlayService.applyObservedRound(9)
                    && OverlayService.getCurrentRound() == 0, "even a new OCR result cannot revive a retained report");
        } finally {
            resetHud();
        }
    }

    private static void assertClearedRound(String reason) throws Exception {
        OverlayService.applyTelemetrySnapshotOnMain(BattleCaptureState.buildTelemetrySnapshot());
        BattleCaptureState.TelemetrySnapshot standby = displayedSnapshot();
        check(standby != null && standby.currentRound == 0 && OverlayService.getCurrentRound() == 0
                && !OverlayService.applyObservedRound(3) && OverlayService.getCurrentRound() == 0
                && OverlayService.resolveActiveMatchRound(standby, 3) == 0, reason + ": no late OCR or stale strip");
    }

    private static void testQueuedHud() throws Exception {
        java.lang.reflect.Field field = OverlayService.class.getDeclaredField("frames");
        field.setAccessible(true);
        OverlayFrameState frames = (OverlayFrameState) field.get(null);
        OverlayService.MatchHudState hud = new OverlayService.MatchHudState();
        List<BattleCaptureState.TelemetrySnapshot> delivered = new java.util.ArrayList<>();
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        try (HudQueue queue = new HudQueue()) {
            OverlayService.TelemetryThrottle<BattleCaptureState.TelemetrySnapshot> throttle =
                    new OverlayService.TelemetryThrottle<>(OverlayService.TELEMETRY_THROTTLE_MS, queue, incoming -> {
                        delivered.add(incoming);
                        OverlayService.applyTelemetrySnapshotOnMain(incoming);
                        hud.observe(incoming, frames.live(incoming), false, false, false);
                    });
            BattleCaptureState.accept(singleFrame(1, buildFrame300(705, new String[0], 3, 2, null, 0, 0)));
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            check(delivered.isEmpty(), "leading snapshot waits for the HUD queue");
            queue.next();
            BattleCaptureState.TelemetrySnapshot r2 = delivered.get(0);
            check(frames.live(r2) && r2.currentRound == 2, "R02 is on screen");
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, false);
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            Runnable lateR2 = queue.ready.remove();
            queue.postImmediate(() -> check(!OverlayService.applyObservedRound(3)
                    && OverlayService.getCurrentRound() == 3, "round notice alone must not redraw R02 as NOT_READY"));
            queue.postImmediate(lateR2);
            BattleCaptureState.accept(singleFrame(1, buildPrep306(1, 3, new int[]{10}, new int[]{9101},
                    new int[1][0], new int[]{65537}, new int[0], new int[0], 9101)));
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            check(OverlayService.decideLeft(frames.live(r2), 1f, true, false, false, false, false,
                    "auto", r2.cumulativeLeak.seats) == OverlayService.LeftDecision.NOT_READY
                    && frames.forDisplay(r2).currentRound == 0,
                    "R03 observed before complete snapshot: consuming queued R02 would enter standby");
            long fit = OverlayService.currentFitGeneration();
            queue.next();
            queue.next();
            check(delivered.size() == 1 && OverlayService.currentFitGeneration() == fit
                    && OverlayService.getCurrentRound() == 3, "queued old immediate must not clear the left HUD or cancel calibration");
            queue.next();
            BattleCaptureState.TelemetrySnapshot r3 = delivered.get(1);
            check(r3.currentRound == 3 && OverlayService.shopTargetReady(true, true, frames, r3)
                    && OverlayService.currentShopSlots() == 6
                    && OverlayService.decideLeft(frames.live(r3), 1f, true, false, false, false, false,
                    "auto", r3.cumulativeLeak.seats) == OverlayService.LeftDecision.SHOW, "R03 restores both HUD regions");
            for (int[] size : new int[][]{{1080, 2400}, {2400, 1080}, {1080, 2400}, {2400, 1080}}) {
                queue.postImmediate(() -> {
                    boolean wide = AndroidOverlayGeometry.isWideHudCanvas(size[0], size[1], 3f);
                    check(OverlayService.leftLiveReady(frames.live(r3), wide,
                            hud.ballMode(wide, false, true, false), true, true) == (size[0] > size[1]),
                            "rapid portrait collapse and landscape restoration");
                });
            }
            while (!queue.ready.isEmpty()) queue.next();
            hud.detailQuickHidden = true;
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            BattleCaptureState.accept(singleFrame(1, buildPrep306(1, 3, new int[]{10}, new int[]{9101},
                    new int[1][0], new int[]{65537}, new int[0], new int[0])));
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            queue.next();
            queue.next();
            check(delivered.size() == 3 && !OverlayService.shopTargetReady(true, true, frames, delivered.get(2))
                    && frames.live(delivered.get(2)) && hud.detailQuickHidden, "buyout removes only the shop");
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            BattleCaptureState.noteGameConnectionClosing();
            BattleCaptureState.accept(singleFrame(1, buildConnection310(1, 1, 10)), false);
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            queue.next();
            queue.next();
            check(delivered.size() == 4 && delivered.get(3).presence == BattleCaptureState.OverlayPresence.SUSPECT
                    && OverlayService.getCurrentRound() == 0 && OverlayService.currentShopSlots() == 0
                    && !frames.live(r3) && hud.detailQuickHidden && !hud.standbyAutoMinimized,
                    "half-close hides without reviving on a late packet or losing manual hide");
            connection310(1, 1, 10);
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            queue.next();
            check(frames.live(delivered.get(4)) && hud.detailQuickHidden, "live reconnect keeps manual hide");
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            connection310(1, 3, 10);
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            check(!frames.live(delivered.get(4)), "confirmed exit invalidates the HUD before dequeue");
            queue.next();
            queue.next();
            queue.ready.add(queue.tails.remove());
            queue.next();
            check(delivered.size() == 6 && delivered.get(5).confirmedExit() && hud.standbyAutoMinimized
                    && !hud.detailQuickHidden, "exit supersedes old immediate and tail, then minimizes");
            throttle.submit(BattleCaptureState::buildTelemetrySnapshot, true);
            throttle.reset();
            queue.next();
            check(delivered.size() == 6, "destroyed HUD does not receive a queued immediate");
        } finally {
            resetHud();
        }
    }

    private static StrongholdWireDecoder.Event spawnPlan(StrongholdWireDecoder.SpawnPreview... rows) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeShort(rows.length);
        for (StrongholdWireDecoder.SpawnPreview row : rows) {
            out.writeByte(row.enemyType);
            writeStr(out, row.enemyId);
            out.writeByte(row.actionIndex);
            out.writeByte(row.count);
            out.writeByte(row.roundNumber);
        }
        return singleFrame(StrongholdWireDecoder.DIR_UP, wrapFrame(303, bytes.toByteArray()));
    }

    private static void testBountyWaves(String flying, String ground, String[] bans) throws Exception {
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(599, bans, 3, 5, null, 0, 0)));
        StrongholdWireDecoder.SpawnPreview bounty = new StrongholdWireDecoder.SpawnPreview(1, flying, -1, 8, 5);
        StrongholdWireDecoder.Event extras = spawnPlan(bounty);
        check(extras.spawnPreviews.get(0).actionIndex == -1 && extras.spawnPreviews.get(0).enemyType == 1,
                "303 preserves signed action index and enemy type");
        BattleCaptureState.accept(extras);
        check(BattleCaptureState.getSpawnList(5).isEmpty()
                && OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null) == null,
                "bounty flight alone does not create a regular wave");
        StrongholdWireDecoder.SpawnPreview normal = new StrongholdWireDecoder.SpawnPreview(1, ground, 0, 4, 5);
        BattleCaptureState.accept(spawnPlan(normal, bounty));
        check(BattleCaptureState.getSpawnList(5).size() == 1 && ground.equals(BattleCaptureState.getSpawnList(5).get(0).enemyId)
                && OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null) == null,
                "ground and bounty flight do not trigger anti-air");
        BattleCaptureState.accept(spawnPlan(bounty, normal, new StrongholdWireDecoder.SpawnPreview(1, flying, 0, 2, 5),
                new StrongholdWireDecoder.SpawnPreview(2, flying, 3, 1, 5),
                new StrongholdWireDecoder.SpawnPreview(2, flying, -2, 6, 5)));
        OverlayService.FlyingWaveAlert mixed = OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null);
        check(mixed != null && "妖怪MKII ×3".equals(mixed.summary) && BattleCaptureState.getSpawnList(5).size() == 2,
                "same ID, only normal actions 0 and 3 count across enemy types");
        BattleCaptureState.accept(spawnPlan(new StrongholdWireDecoder.SpawnPreview(1, flying, -1, 1, 1)));
        BattleCaptureState.accept(extras);
        check(BattleCaptureState.getSpawnList(5).size() == 2 && BattleCaptureState.getSpawnList(1).isEmpty(),
                "late bounty supplements cannot reset R1 or replace an existing regular wave");
        BattleCaptureState.resetMatch();
    }

    private static void testFlyingWaveAlert() throws Exception {
        StrongholdEnemyCatalog.loadFromJson(new String(Files.readAllBytes(
            Paths.get("electron/prts_battle_core/enemy_power.json")), StandardCharsets.UTF_8));
        StrongholdEnemyCatalog.loadFlyingEnemiesJson(new String(Files.readAllBytes(
            Paths.get("src/shared/flyingEnemies.json")), StandardCharsets.UTF_8));
        String flying = "enemy_1005_yokai_2", ground = "enemy_1006_shield_2";
        check(StrongholdEnemyCatalog.isFlying(flying) && !StrongholdEnemyCatalog.isFlying(ground), "shared flight catalog");
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        String[] bans = { "swiftShip" };
        testBountyWaves(flying, ground, bans);
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(600, bans, 3, 5, flying, 3, 5)));
        OverlayService.FlyingWaveAlert first = OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null);
        check(first != null && first.label.equals("R05 飞行怪") && first.summary.equals("妖怪MKII ×3"), "current prep forecast");
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(600, bans, 3, 5, flying, 2, 6)));
        check(OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), first.roundKey) == null,
            "refresh with a later flying wave does not reopen this wave");
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(600, bans, 3, 6, flying, 2, 6)));
        OverlayService.FlyingWaveAlert next = OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), first.roundKey);
        check(next != null && next.roundKey.equals(first.roundKey.substring(0, first.roundKey.length() - 1) + "6"),
            "same match reopens the next flying wave");
        BattleCaptureState.noteGameConnectionClosed();
        check(OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null) == null, "no post-match alert");
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(601, bans, 3, 5, flying, 3, 5)));
        check(OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), first.roundKey) != null,
            "new match does not inherit the previous round dismissal");
        BattleCaptureState.accept(singleFrame(StrongholdWireDecoder.DIR_DOWN, buildFrame300(601, bans, 3, 6, ground, 5, 6)));
        check(OverlayService.flyingWaveAlert(BattleCaptureState.buildTelemetrySnapshot(), null) == null, "ground wave");
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    public static void main(String[] args) throws Exception {
        testSelfShopTelemetry();
        testShopSnapshotDelivery();
        testOwnShopRoster();
        testOverlayMatchExit();
        testFlyingWaveAlert();
        testCaptureRestart();
        testOverlayPresence();
        testObservedBeforeSubmit();
        testOcrStandby();
        testQueuedHud();
        // 1. PacketCodec IPv4 + TCP (含 MSS 选项) 与 UDP 往返校验
        int clientIp = (10 << 24) | (215 << 16) | (173 << 8) | 1;
        int serverIp = (47 << 24) | (100 << 16) | (1 << 8) | 2;
        byte[] synAck = PacketCodec.buildTcpPacket(serverIp, 8443, clientIp, 51234, 1000, 2001,
            PacketCodec.TCP_SYN | PacketCodec.TCP_ACK, 65535, null, 0, 0);
        PacketCodec.ParsedPacket parsed = new PacketCodec.ParsedPacket();
        check(PacketCodec.parse(synAck, synAck.length, parsed), "parse TCP SYN+ACK");
        check(parsed.protocol == PacketCodec.PROTO_TCP && parsed.srcPort == 8443 && parsed.dstPort == 51234, "TCP ports match");
        check(parsed.tcpSeq == 1000 && parsed.tcpAck == 2001 && (parsed.tcpFlags & PacketCodec.TCP_SYN) != 0, "TCP seq/ack/flags");
        check(PacketCodec.checksum(synAck, 0, 20) == 0, "IPv4 header checksum verifies to 0");
        check(PacketCodec.transportChecksum(serverIp, clientIp, PacketCodec.PROTO_TCP, synAck, 20, synAck.length - 20) == 0, "TCP checksum verifies to 0");

        byte[] payload = "hello-stronghold".getBytes(StandardCharsets.UTF_8);
        byte[] udp = PacketCodec.buildUdpPacket(serverIp, 53, clientIp, 54321, payload, 0, payload.length);
        check(PacketCodec.parse(udp, udp.length, parsed), "parse UDP");
        check(parsed.protocol == PacketCodec.PROTO_UDP && parsed.payloadLength == payload.length, "UDP payload len");
        check(PacketCodec.transportChecksum(serverIp, clientIp, PacketCodec.PROTO_UDP, udp, 20, udp.length - 20) == 0, "UDP checksum verifies to 0");

        // 2. CovenantDetector & Boss Portrait ID 映射检查
        check("乌萨斯".equals(CovenantDetector.matchToken("乌萨期")), "covenant fuzzy 乌萨斯");
        check(CovenantDetector.matchToken("谢拉古") == null, "reject ambiguous 谢拉古");
        check("灵巧".equals(CovenantDetector.matchToken("灵功")), "covenant near-two 灵巧");
        check("enemy_9013_acstmk".equals(EnemyPortraitAtlas.resolveBossEnemyId("boss_1")), "boss_1 portrait id");
        check("enemy_2124_dyjsfg".equals(EnemyPortraitAtlas.resolveBossEnemyId("boss_17")), "boss_17 portrait id");

        // 3. StrongholdWireDecoder + BattleCaptureState v3.1 端到端解码
        StrongholdEnemyCatalog.registerForTest("enemy_1006_shield_2", "重装防御组长");
        StrongholdEnemyCatalog.registerForTest("enemy_1005_yokai_2", "妖怪MKII");
        StrongholdEnemyCatalog.registerForTest("enemy_9013_acstmk", "蒸汽骑士");
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder decoder = new StrongholdWireDecoder();

        byte[] f300 = buildFrame300(98765, new String[] { "ursusShip", "yanShip", "preciShip" }, 3, 4, "enemy_1006_shield_2", 3, 5);
        int split = f300.length / 2;
        List<StrongholdWireDecoder.Event> ev1 = decoder.feed(StrongholdWireDecoder.DIR_DOWN, f300, 0, split);
        check(ev1.isEmpty(), "half frame waits cleanly");
        List<StrongholdWireDecoder.Event> ev2 = decoder.feed(StrongholdWireDecoder.DIR_DOWN, f300, split, f300.length - split);
        check(ev2.size() == 1 && "phase".equals(ev2.get(0).kind), "full 300 decoded across chunks");
        BattleCaptureState.accept(ev2.get(0));
        check(BattleCaptureState.isBansConfirmed(), "bansConfirmed true after frame 300");
        check(BattleCaptureState.getBannedCovenantsSnapshot().size() == 3
            && BattleCaptureState.getBannedCovenantsSnapshot().contains("乌萨斯")
            && BattleCaptureState.getBannedCovenantsSnapshot().contains("炎")
            && BattleCaptureState.getBannedCovenantsSnapshot().contains("精准"), "auto-mapped 3 banned covenants");
        check(BattleCaptureState.getCurrentRound() == 4, "round synced to R4");
        check(BattleCaptureState.pickForecastRound() == 5, "picks R5 forecast");
        check(BattleCaptureState.formatSpawnSummary(5, 4).contains("重装防御组长×3"), "enemy name resolved: " + BattleCaptureState.formatSpawnSummary(5, 4));

        // 上行 303 出怪预告（R5 追加 妖怪MKII×4）
        ByteArrayOutputStream b303 = new ByteArrayOutputStream();
        DataOutputStream d303 = new DataOutputStream(b303);
        d303.writeShort(2);
        d303.writeByte(1); writeStr(d303, "enemy_1006_shield_2"); d303.writeByte(0); d303.writeByte(3); d303.writeByte(5);
        d303.writeByte(1); writeStr(d303, "enemy_1005_yokai_2"); d303.writeByte(1); d303.writeByte(4); d303.writeByte(5);
        byte[] f303 = wrapFrame(303, b303.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f303, 0, f303.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.EnemyCount> r5Spawns = BattleCaptureState.getSpawnList(5);
        check(r5Spawns.size() == 2 && "enemy_1005_yokai_2".equals(r5Spawns.get(0).enemyId) && r5Spawns.get(0).count == 4,
            "R5 spawn icons sorted by count");

        // R4 战斗漏怪（1P 漏 2，2P 帮兜 1，剩 1 逃跑）
        byte[] f302 = wrapFrame(302, buildMinimalSceneBody(5, 4, 21, null, 0, 0, "enemy_1006_shield_2", 0, null));
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302, 0, f302.length)) {
            BattleCaptureState.accept(e);
        }
        ByteArrayOutputStream b311 = new ByteArrayOutputStream();
        DataOutputStream d311 = new DataOutputStream(b311);
        d311.writeByte(4); d311.writeByte(0);
        d311.writeShort(2); d311.writeInt(100); d311.writeInt(101);
        d311.writeShort(0);
        d311.writeShort(0); d311.writeShort(0);
        byte[] f311 = wrapFrame(311, b311.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f311, 0, f311.length)) {
            BattleCaptureState.accept(e);
        }

        ByteArrayOutputStream b313 = new ByteArrayOutputStream();
        DataOutputStream d313 = new DataOutputStream(b313);
        d313.writeByte(4); d313.writeByte(0);
        d313.writeShort(1); // 1 uncovered escaped owned by seat 1
        d313.writeByte(1); writeStr(d313, "enemy_1006_shield_2"); d313.writeInt(101); d313.writeByte(0); d313.writeByte(0);
        d313.writeShort(1); // 1 assist kill by seat 2 for seat 1
        d313.writeByte(2);
        d313.writeByte(1); writeStr(d313, "enemy_1006_shield_2"); d313.writeInt(100); d313.writeByte(0); d313.writeByte(0);
        d313.write(new byte[5]);
        byte[] f313 = wrapFrame(313, b313.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f313, 0, f313.length)) {
            BattleCaptureState.accept(e);
        }

        // 校验单回合 R4 漏兜快照（含 4 席位细项 + 敌怪 ID 图标）
        BattleCaptureState.LeakSnapshot r4Leak = BattleCaptureState.buildLeakSnapshot(4);
        check(r4Leak.round == 4 && r4Leak.totalLeaks == 2 && r4Leak.totalAssisted == 1 && r4Leak.totalEscaped == 1,
            "R4 leak totals exact");
        check(r4Leak.seats.size() == 4, "4 seats in leak snapshot");
        check("Doctor".equals(r4Leak.seats.get(0).name) && r4Leak.seats.get(0).isSelf && r4Leak.seats.get(0).leaked == 2
            && r4Leak.seats.get(0).covered == 1 && r4Leak.seats.get(0).escaped == 1, "1P leak/covered/escaped exact");
        check("Amiya".equals(r4Leak.seats.get(1).name) && r4Leak.seats.get(1).assisted == 1 && r4Leak.seats.get(1).leaked == 0,
            "2P assist kill exact");
        check(!r4Leak.enemies.isEmpty() && "enemy_1006_shield_2".equals(r4Leak.enemies.get(0).enemyId),
            "R4 leaked enemy ID preserved for icon");

        // R5 再发生 3P 漏 1 且被 1P 全兜，校验累计（round=0）与单回合（round=4 / round=5）隔离
        ByteArrayOutputStream b313r5 = new ByteArrayOutputStream();
        DataOutputStream d313r5 = new DataOutputStream(b313r5);
        d313r5.writeByte(5); d313r5.writeByte(0);
        d313r5.writeShort(0); // 0 escaped
        d313r5.writeShort(1); // 1 assist kill by seat 1 for seat 3
        d313r5.writeByte(1);
        d313r5.writeByte(3); writeStr(d313r5, "enemy_1005_yokai_2"); d313r5.writeInt(201); d313r5.writeByte(0); d313r5.writeByte(0);
        d313r5.write(new byte[5]);
        byte[] f313r5 = wrapFrame(313, b313r5.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f313r5, 0, f313r5.length)) {
            BattleCaptureState.accept(e);
        }
        BattleCaptureState.LeakSnapshot r5Leak = BattleCaptureState.buildLeakSnapshot(5);
        BattleCaptureState.LeakSnapshot cumLeak = BattleCaptureState.buildLeakSnapshot(0);
        check(r5Leak.totalLeaks == 1 && r5Leak.totalEscaped == 0 && r5Leak.seats.get(0).assisted == 1 && r5Leak.seats.get(2).covered == 1,
            "R5 single-round leak exact");
        check(cumLeak.totalLeaks == 3 && cumLeak.totalAssisted == 2 && cumLeak.totalEscaped == 1
            && cumLeak.seats.get(0).assisted == 1 && cumLeak.seats.get(1).assisted == 1,
            "cumulative leak snapshot aggregates R4+R5");

        // 4. R14 Boss 阶段 MMO 排行与 DPS 校验
        byte[] f302boss = wrapFrame(302, buildMinimalSceneBody(7, 14, 21, null, 0, 0, null, 400000, new int[] { 85000, 127000, 62000, 28000 }));
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302boss, 0, f302boss.length)) {
            BattleCaptureState.accept(e);
        }
        BattleCaptureState.BossSnapshot bossSnap = BattleCaptureState.buildBossSnapshot();
        check("enemy_9013_acstmk".equals(bossSnap.bossEnemyId) && "蒸汽骑士".equals(bossSnap.bossName), "boss identity resolved");
        check(bossSnap.teamDamage == 302000 && bossSnap.teamDps > 0 && bossSnap.hpPct > 0 && bossSnap.hpPct < 100,
            "boss team dmg/dps/hpPct valid: dmg=" + bossSnap.teamDamage + " hpPct=" + bossSnap.hpPct);
        check(bossSnap.players.size() == 4 && bossSnap.players.get(0).seat == 2 && bossSnap.players.get(0).rank == 1
            && bossSnap.players.get(1).seat == 1 && bossSnap.players.get(1).isSelf && bossSnap.players.get(1).rank == 2
            && bossSnap.players.get(3).seat == 4 && bossSnap.players.get(3).rank == 4,
            "boss MMO ranking sorted #1->#4");
        int[] seatPct = {0, 21, 31, 15, 7};
        for (BattleCaptureState.BossPlayerRow row : bossSnap.players)
            check(row.sharePct == seatPct[row.seat] && row.bossHpPct == seatPct[row.seat], "floored share of boss HP");

        // 5. 校验 306/354 备战商店本数解析 -> SeatLeakRow.shopLevel & buildAllWaves()
        ByteArrayOutputStream b306 = new ByteArrayOutputStream();
        DataOutputStream d306 = new DataOutputStream(b306);
        d306.writeByte(2); // seat 2
        d306.writeShort(27); // hp 27
        d306.writeByte(4); // round 4
        d306.writeByte(4); // shop level 4本
        d306.write(new byte[]{12, 0, 0, 3, 1, 2});
        d306.writeShort(2);
        d306.write(new byte[]{1, 2, 0, 102, 1, 0, 3, 4, 18, 0});
        d306.writeByte(1); // seq
        d306.writeShort(1); d306.writeInt(101); d306.writeShort(1); d306.writeInt(301);
        d306.writeShort(2005); d306.write(new byte[3]);
        d306.writeShort(1); d306.writeInt(305); d306.writeShort(4012);
        d306.writeShort(1); d306.writeInt(300); d306.writeShort(4000);
        d306.writeShort(1); d306.writeInt(101); d306.writeInt(65537); d306.writeByte(1); d306.writeByte(0);
        d306.writeShort(1); d306.write(new byte[]{1, 0, 12, 0, 2, 6, 0});
        d306.writeShort(0); d306.writeByte(0); // sp_prepare + 1
        d306.writeShort(1); // prep_extras: 4 bytes, enemy ID, 6 bytes
        d306.writeInt(1); writeStr(d306, "enemy_1005_yokai_2"); d306.write(new byte[6]);
        d306.writeShort(0); d306.writeByte(0); d306.writeShort(0); // after enemies
        d306.writeShort(0); // special_effects
        writeStr(d306, ""); // skill_id
        d306.write(new byte[13]);
        byte[] f306 = wrapFrame(306, b306.toByteArray());
        check(singleFrame(StrongholdWireDecoder.DIR_DOWN, f306).spawnPreviews.isEmpty(),
                "306 prep extras do not enter the spawn plan");
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306, 0, f306.length)) {
            BattleCaptureState.accept(e);
        }
        BattleCaptureState.LeakSnapshot withTier = BattleCaptureState.buildLeakSnapshot(0);
        check(withTier.seats.get(1).shopLevel == 4, "seat 2 shopLevel decoded to 4本: " + withTier.seats.get(1).shopLevel);

        List<BattleCaptureState.RoundWave> allWaves = BattleCaptureState.buildAllWaves();
        check(allWaves.size() == 1 && allWaves.get(0).round == 5 && allWaves.get(0).enemies.size() == 2,
            "buildAllWaves returns sorted waves with icons");

        // 5b. 校验 4 人已激活盟约人数（含干员羁绊 + 转职装备）与未来两波怪潮预计（nextTwoWaves）
        StrongholdEnemyCatalog.registerCatalogForTest(101, "chess_char_3_01_a", "char_4047_pianst");
        StrongholdEnemyCatalog.registerCatalogForTest(102, "chess_char_5_01_a", "char_1035_wisdel");
        StrongholdEnemyCatalog.registerEquipBondForTest(310, "yanShip"); // 炎国短刀 +1 炎
        BattleCaptureState.resetMatch();

        // Frame 300 with seat 2 squad having 2 units with yanShip + preciShip
        ByteArrayOutputStream b300Bonds = new ByteArrayOutputStream();
        DataOutputStream d300Bonds = new DataOutputStream(b300Bonds);
        writeStr(d300Bonds, "mode_multi_hard");
        writeStr(d300Bonds, "stage_01");
        writeStr(d300Bonds, "boss_1");
        writeStr(d300Bonds, "");
        d300Bonds.writeInt(246810);
        d300Bonds.writeByte(1);
        d300Bonds.writeShort(0); // bans
        d300Bonds.writeShort(2); // 2 players
        for (int s = 1; s <= 2; s++) {
            writeStr(d300Bonds, "acc_" + s);
            d300Bonds.writeByte(s);
            if (s == 2) {
                d300Bonds.writeShort(2); // 2 squad slots
                writeStr(d300Bonds, "chess_char_3_01_a"); writeStr(d300Bonds, "char_4047_pianst");
                for (int k = 0; k < 4; k++) writeStr(d300Bonds, "");
                d300Bonds.write(new byte[3]);
                d300Bonds.writeShort(2); writeStr(d300Bonds, "yanShip"); writeStr(d300Bonds, "preciShip");
                d300Bonds.writeByte(0);
                writeStr(d300Bonds, "chess_char_5_01_a"); writeStr(d300Bonds, "char_1035_wisdel");
                for (int k = 0; k < 4; k++) writeStr(d300Bonds, "");
                d300Bonds.write(new byte[3]);
                d300Bonds.writeShort(1); writeStr(d300Bonds, "preciShip");
                d300Bonds.writeByte(0);
            } else {
                d300Bonds.writeShort(0);
            }
            writeStr(d300Bonds, "");
            writeStr(d300Bonds, "P" + s);
            for (int i = 0; i < 5; i++) writeStr(d300Bonds, "");
            d300Bonds.write(new byte[5]);
            writeStr(d300Bonds, "");
            d300Bonds.writeByte(0);
            writeStr(d300Bonds, "");
            d300Bonds.writeShort(0);
        }
        d300Bonds.write(buildMinimalSceneBody(3, 4, 25, "enemy_1006_shield_2", 3, 5, null, 0, null));
        d300Bonds.writeShort(0);
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, wrapFrame(300, b300Bonds.toByteArray()), 0, wrapFrame(300, b300Bonds.toByteArray()).length)) {
            BattleCaptureState.accept(e);
        }
        // Frame 303 adds R5 + R6 + R7 waves -> nextTwoWaves should return [R5, R6]
        ByteArrayOutputStream b303Multi = new ByteArrayOutputStream();
        DataOutputStream d303Multi = new DataOutputStream(b303Multi);
        d303Multi.writeShort(3);
        d303Multi.writeByte(1); writeStr(d303Multi, "enemy_1006_shield_2"); d303Multi.writeByte(0); d303Multi.writeByte(3); d303Multi.writeByte(5);
        d303Multi.writeByte(1); writeStr(d303Multi, "enemy_1005_yokai_2"); d303Multi.writeByte(0); d303Multi.writeByte(4); d303Multi.writeByte(6);
        d303Multi.writeByte(1); writeStr(d303Multi, "enemy_1006_shield_2"); d303Multi.writeByte(0); d303Multi.writeByte(5); d303Multi.writeByte(7);
        byte[] f303Multi = wrapFrame(303, b303Multi.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f303Multi, 0, f303Multi.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.RoundWave> next2 = BattleCaptureState.buildNextTwoWaves();
        check(next2.size() == 2 && next2.get(0).round == 5 && next2.get(1).round == 6,
            "nextTwoWaves returns R5 and R6 when at R4");

        // Frame 306 for seat 2 with 2 deployed pieces (101, 102) + 1 UNATTACHED yanShip equip (310) -> only 精准2 active; 炎1 inactive!
        ByteArrayOutputStream b306Bonds = new ByteArrayOutputStream();
        DataOutputStream d306Bonds = new DataOutputStream(b306Bonds);
        d306Bonds.writeByte(2); // seat 2
        d306Bonds.writeShort(28);
        d306Bonds.writeByte(4);
        d306Bonds.writeByte(4); // 4本
        d306Bonds.write(new byte[6]);
        d306Bonds.writeShort(0); // goods
        d306Bonds.writeByte(1); // seq
        d306Bonds.writeShort(2); // 2 pieces
        d306Bonds.writeInt(9001); d306Bonds.writeShort(0); d306Bonds.writeShort(101); d306Bonds.write(new byte[3]);
        d306Bonds.writeInt(9002); d306Bonds.writeShort(0); d306Bonds.writeShort(102); d306Bonds.write(new byte[3]);
        d306Bonds.writeShort(1); // 1 unattached equip (310 -> yanShip)
        d306Bonds.writeInt(8001); d306Bonds.writeShort(310);
        d306Bonds.writeShort(0); // traps
        d306Bonds.writeShort(2); // 2 deployed positions
        d306Bonds.writeInt(9001); d306Bonds.write(new byte[6]);
        d306Bonds.writeInt(9002); d306Bonds.write(new byte[6]);
        d306Bonds.writeShort(0); // bonds
        d306Bonds.writeShort(0); d306Bonds.writeByte(0); // sp_prepare + 1
        d306Bonds.writeShort(0); // enemies
        d306Bonds.writeShort(0); d306Bonds.writeByte(0); d306Bonds.writeShort(0);
        d306Bonds.writeShort(0); // special_effects
        writeStr(d306Bonds, "");
        d306Bonds.write(new byte[13]);
        byte[] f306Bonds = wrapFrame(306, b306Bonds.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Bonds, 0, f306Bonds.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> seat2Bonds = BattleCaptureState.getSeatBonds(2);
        boolean foundYan1Inactive = false, foundPreci2 = false;
        for (BattleCaptureState.BondStatus bs : seat2Bonds) {
            if ("炎".equals(bs.name) && bs.count == 1 && !bs.active && bs.threshold == 3) foundYan1Inactive = true;
            if ("精准".equals(bs.name) && bs.count == 2 && bs.active) foundPreci2 = true;
        }
        check(foundYan1Inactive && foundPreci2, "unattached equip ignored; 炎=1(inactive,th=3) & 精准=2(active)");

        // Cross-seat squadBondsBySeat fallback: seat 3 has no seat-3 frame-300 squad, yet deployed 101+102 fall back to seat 1/other captured squad map
        ByteArrayOutputStream b306Seat3 = new ByteArrayOutputStream();
        DataOutputStream d306Seat3 = new DataOutputStream(b306Seat3);
        d306Seat3.writeByte(3); // seat 3
        d306Seat3.writeShort(30);
        d306Seat3.writeByte(4);
        d306Seat3.writeByte(4);
        d306Seat3.write(new byte[6]);
        d306Seat3.writeShort(0);
        d306Seat3.writeByte(2);
        d306Seat3.writeShort(2);
        d306Seat3.writeInt(9101); d306Seat3.writeShort(0); d306Seat3.writeShort(101); d306Seat3.write(new byte[3]);
        d306Seat3.writeInt(9102); d306Seat3.writeShort(0); d306Seat3.writeShort(102); d306Seat3.write(new byte[3]);
        d306Seat3.writeShort(0); // equips
        d306Seat3.writeShort(0); // traps
        d306Seat3.writeShort(2); // deployed positions
        d306Seat3.writeInt(9101); d306Seat3.write(new byte[6]);
        d306Seat3.writeInt(9102); d306Seat3.write(new byte[6]);
        d306Seat3.writeShort(0);
        d306Seat3.writeShort(0); d306Seat3.writeByte(0);
        d306Seat3.writeShort(0);
        d306Seat3.writeShort(0); d306Seat3.writeByte(0); d306Seat3.writeShort(0);
        d306Seat3.writeShort(0);
        writeStr(d306Seat3, "");
        d306Seat3.write(new byte[13]);
        byte[] f306Seat3 = wrapFrame(306, b306Seat3.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Seat3, 0, f306Seat3.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> seat3Bonds = BattleCaptureState.getSeatBonds(3);
        boolean seat3Preci2 = false;
        for (BattleCaptureState.BondStatus bs : seat3Bonds) {
            if ("精准".equals(bs.name) && bs.count == 2 && bs.active) seat3Preci2 = true;
        }
        check(seat3Preci2, "seat 3 resolves active 精准2 via cross-seat squad fallback");

        // 6. 校验开局 300 帧即使场景截断也能抢救 banned_bonds（避免 1/3 确认信息界面丢 Ban）
        ByteArrayOutputStream b300Partial = new ByteArrayOutputStream();
        DataOutputStream d300Partial = new DataOutputStream(b300Partial);
        writeStr(d300Partial, "mode_multi_hard");
        writeStr(d300Partial, "stage_01");
        writeStr(d300Partial, "boss_1");
        writeStr(d300Partial, "");
        d300Partial.writeInt(777777);
        d300Partial.writeByte(1);
        d300Partial.writeShort(2);
        writeStr(d300Partial, "sargonShip");
        writeStr(d300Partial, "arcaneShip");
        d300Partial.writeShort(0); // 0 players
        d300Partial.write(new byte[] { 0, 1, 0, 0, 0 }); // truncated scene
        byte[] f300Partial = wrapFrame(300, b300Partial.toByteArray());
        StrongholdWireDecoder d2 = new StrongholdWireDecoder();
        List<StrongholdWireDecoder.Event> pEvs = d2.feed(StrongholdWireDecoder.DIR_DOWN, f300Partial, 0, f300Partial.length);
        check(pEvs.size() == 1 && pEvs.get(0).bannedBonds.size() == 2, "partial opening 300 rescues banned_bonds");

        // 7. 校验 EnemyPortraitAtlas boss_1..boss_17 映射与 _2 / _3 尾缀回退
        java.util.Map<String, Integer> atlasMap = new java.util.HashMap<>();
        atlasMap.put("enemy_9013_acstmk", 10);
        atlasMap.put("enemy_9013_acstmk_2", 11);
        atlasMap.put("enemy_2124_dyjsfg", 12);
        atlasMap.put("enemy_1006_shield", 20);
        atlasMap.put("enemy_1005_yokai", 30);
        atlasMap.put("enemy_1005_yokai_3", 32);
        check(Integer.valueOf(10).equals(EnemyPortraitAtlas.resolvePortraitIndex("boss_1", atlasMap)), "boss_1 maps to enemy_9013_acstmk");
        check(Integer.valueOf(11).equals(EnemyPortraitAtlas.resolvePortraitIndex("boss_8", atlasMap)), "boss_8 maps to enemy_9013_acstmk_2");
        check(Integer.valueOf(12).equals(EnemyPortraitAtlas.resolvePortraitIndex("boss_17", atlasMap)), "boss_17 maps to enemy_2124_dyjsfg");
        check(Integer.valueOf(20).equals(EnemyPortraitAtlas.resolvePortraitIndex("enemy_1006_shield_2", atlasMap)), "_2 suffix falls back to base id");
        check(Integer.valueOf(20).equals(EnemyPortraitAtlas.resolvePortraitIndex("enemy_1006_shield_3", atlasMap)), "_3 suffix falls back to base id");
        check(Integer.valueOf(32).equals(EnemyPortraitAtlas.resolvePortraitIndex("enemy_1005_yokai_3", atlasMap)), "exact _3 match wins over base fallback");
        check(EnemyPortraitAtlas.resolvePortraitIndex("boss_18", atlasMap) == null, "out-of-range boss_18 returns null");

        // 8. 校验 operatorReference 静态对照表回退、引号归一化、pos < 0 整备区过滤与「独行」激活判定
        check("暴躁铁皮".equals(StrongholdEnemyCatalog.normalizeOperatorName("  “暴躁  铁皮”  ".replace("  铁皮", "铁皮"))),
            "normalizeOperatorName strips quotes and whitespace");
        check("暴躁铁皮".equals(StrongholdEnemyCatalog.normalizeOperatorName(" '“暴躁铁皮”' ")),
            "normalizeOperatorName strips nested curly/straight quotes");
        String mockCatalogJson = "{\"chess_by_id\":{"
            + "\"501\":{\"chess_id\":\"chess_test_501\",\"char_id\":\"char_test_501\",\"name\":\"折桠\"},"
            + "\"502\":{\"chess_id\":\"chess_test_502\",\"char_id\":\"char_test_502\",\"name\":\"“暴躁铁皮”\"},"
            + "\"503\":{\"chess_id\":\"chess_test_503\",\"char_id\":\"char_test_503\",\"name\":\"艾丝黛尔\"}"
            + "}}";
        String mockOpRefJson = "{\"mode\":{"
            + "\"折桠\":{\"covenants\":[\"乌萨斯\",\"不屈\"]},"
            + "\"暴躁铁皮\":{\"covenants\":[\"不屈\",\"坚守\"]},"
            + "\"艾丝黛尔\":{\"covenants\":[\"萨尔贡\",\"独行\"]}"
            + "}}";
        StrongholdEnemyCatalog.loadStrongholdCatalogJson(mockCatalogJson);
        StrongholdEnemyCatalog.loadOperatorReferenceJson(mockOpRefJson);
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(504, "独行测试二号", Arrays.asList("独行"));
        List<String> cov502 = StrongholdEnemyCatalog.covenantsForIdent(502);
        check(cov502.size() == 2 && cov502.contains("不屈") && cov502.contains("坚守"),
            "“暴躁铁皮” normalized lookup returns [不屈, 坚守]: " + cov502);

        BattleCaptureState.resetMatch(); // 注意：不喂开局 300 帧 squadBondsBySeat！
        // Seat 1: 501(pos=0 deployed) + 502(pos=3 deployed) + 503(pos=-1 bench, 必须排除)
        ByteArrayOutputStream b306Fallback = new ByteArrayOutputStream();
        DataOutputStream d306Fallback = new DataOutputStream(b306Fallback);
        d306Fallback.writeByte(1); d306Fallback.writeShort(28); d306Fallback.writeByte(5); d306Fallback.writeByte(3);
        d306Fallback.write(new byte[6]); d306Fallback.writeShort(0); d306Fallback.writeByte(1);
        d306Fallback.writeShort(3);
        d306Fallback.writeInt(9501); d306Fallback.writeShort(0); d306Fallback.writeShort(501); d306Fallback.write(new byte[3]);
        d306Fallback.writeInt(9502); d306Fallback.writeShort(0); d306Fallback.writeShort(502); d306Fallback.write(new byte[3]);
        d306Fallback.writeInt(9503); d306Fallback.writeShort(0); d306Fallback.writeShort(503); d306Fallback.write(new byte[3]);
        d306Fallback.writeShort(0); d306Fallback.writeShort(0);
        d306Fallback.writeShort(3);
        d306Fallback.writeInt(9501); d306Fallback.writeInt(0); d306Fallback.writeShort(0);
        d306Fallback.writeInt(9502); d306Fallback.writeInt(3); d306Fallback.writeShort(0);
        d306Fallback.writeInt(9503); d306Fallback.writeInt(-1); d306Fallback.writeShort(0);
        d306Fallback.writeShort(0); d306Fallback.writeShort(0); d306Fallback.writeByte(0);
        d306Fallback.writeShort(0); d306Fallback.writeShort(0); d306Fallback.writeByte(0); d306Fallback.writeShort(0);
        d306Fallback.writeShort(0); writeStr(d306Fallback, ""); d306Fallback.write(new byte[13]);
        byte[] f306Fallback = wrapFrame(306, b306Fallback.toByteArray());
        List<StrongholdWireDecoder.Event> fbEvs = decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Fallback, 0, f306Fallback.length);
        check(fbEvs.size() == 1 && fbEvs.get(0).deployedChessBySeat.get(1).size() == 2
            && !fbEvs.get(0).deployedChessBySeat.get(1).contains(503),
            "pos < 0 bench piece excluded from deployedChessBySeat");
        BattleCaptureState.accept(fbEvs.get(0));
        List<BattleCaptureState.BondStatus> s1Bonds = BattleCaptureState.getSeatBonds(1);
        boolean s1IndomActive = false, s1HasBenchSolo = false;
        for (BattleCaptureState.BondStatus bs : s1Bonds) {
            if ("不屈".equals(bs.name) && bs.count == 2 && bs.active) s1IndomActive = true;
            if ("独行".equals(bs.name) || "萨尔贡".equals(bs.name)) s1HasBenchSolo = true;
        }
        check(s1IndomActive && !s1HasBenchSolo, "seat 1 computes active 不屈2 via operatorReference fallback without squadBondsBySeat");

        // Seat 2: 仅 1 名独行干员(503, pos=1) -> 独行 count==1 且 active==true
        ByteArrayOutputStream b306Solo1 = new ByteArrayOutputStream();
        DataOutputStream d306Solo1 = new DataOutputStream(b306Solo1);
        d306Solo1.writeByte(2); d306Solo1.writeShort(28); d306Solo1.writeByte(5); d306Solo1.writeByte(3);
        d306Solo1.write(new byte[6]); d306Solo1.writeShort(0); d306Solo1.writeByte(1);
        d306Solo1.writeShort(1);
        d306Solo1.writeInt(9601); d306Solo1.writeShort(0); d306Solo1.writeShort(503); d306Solo1.write(new byte[3]);
        d306Solo1.writeShort(0); d306Solo1.writeShort(0);
        d306Solo1.writeShort(1);
        d306Solo1.writeInt(9601); d306Solo1.writeInt(1); d306Solo1.writeShort(0);
        d306Solo1.writeShort(0); d306Solo1.writeShort(0); d306Solo1.writeByte(0);
        d306Solo1.writeShort(0); d306Solo1.writeShort(0); d306Solo1.writeByte(0); d306Solo1.writeShort(0);
        d306Solo1.writeShort(0); writeStr(d306Solo1, ""); d306Solo1.write(new byte[13]);
        byte[] f306Solo1 = wrapFrame(306, b306Solo1.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Solo1, 0, f306Solo1.length)) {
            BattleCaptureState.accept(e);
        }
        boolean s2SoloActive = false;
        for (BattleCaptureState.BondStatus bs : BattleCaptureState.getSeatBonds(2)) {
            if ("独行".equals(bs.name) && bs.count == 1 && bs.active) s2SoloActive = true;
        }
        check(s2SoloActive, "独行 activates when count == 1");

        // Seat 3: 2 名独行干员(503 + 504) -> 独行 count==2 且 active==false
        ByteArrayOutputStream b306Solo2 = new ByteArrayOutputStream();
        DataOutputStream d306Solo2 = new DataOutputStream(b306Solo2);
        d306Solo2.writeByte(3); d306Solo2.writeShort(28); d306Solo2.writeByte(5); d306Solo2.writeByte(3);
        d306Solo2.write(new byte[6]); d306Solo2.writeShort(0); d306Solo2.writeByte(1);
        d306Solo2.writeShort(2);
        d306Solo2.writeInt(9701); d306Solo2.writeShort(0); d306Solo2.writeShort(503); d306Solo2.write(new byte[3]);
        d306Solo2.writeInt(9702); d306Solo2.writeShort(0); d306Solo2.writeShort(504); d306Solo2.write(new byte[3]);
        d306Solo2.writeShort(0); d306Solo2.writeShort(0);
        d306Solo2.writeShort(2);
        d306Solo2.writeInt(9701); d306Solo2.writeInt(0); d306Solo2.writeShort(0);
        d306Solo2.writeInt(9702); d306Solo2.writeInt(2); d306Solo2.writeShort(0);
        d306Solo2.writeShort(0); d306Solo2.writeShort(0); d306Solo2.writeByte(0);
        d306Solo2.writeShort(0); d306Solo2.writeShort(0); d306Solo2.writeByte(0); d306Solo2.writeShort(0);
        d306Solo2.writeShort(0); writeStr(d306Solo2, ""); d306Solo2.write(new byte[13]);
        byte[] f306Solo2 = wrapFrame(306, b306Solo2.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Solo2, 0, f306Solo2.length)) {
            BattleCaptureState.accept(e);
        }
        boolean s3SoloInactive = false;
        for (BattleCaptureState.BondStatus bs : BattleCaptureState.getSeatBonds(3)) {
            if ("独行".equals(bs.name) && bs.count == 2 && !bs.active) s3SoloInactive = true;
        }
        check(s3SoloInactive, "独行 deactivates when count == 2");

        // 9. 小米 14 R4 实机回归：4 名干员(砾/承曦格雷伊/云迹/摆渡人) + 1 未穿戴精准狙击镜 -> 仅不屈2、灵巧2激活，绝无精准2！
        StrongholdEnemyCatalog.registerCatalogForTest(88, "chess_char_2_06_a", "char_237_gravel");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(88, "砾", Arrays.asList("卡西米尔", "不屈"));
        StrongholdEnemyCatalog.registerCatalogForTest(180, "chess_char_2_14_a", "char_1027_greyy2");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(180, "承曦格雷伊", Arrays.asList("精准", "灵巧"));
        StrongholdEnemyCatalog.registerCatalogForTest(154, "chess_char_2_11_a", "char_4165_ctrail");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(154, "云迹", Arrays.asList("灵巧", "奇迹"));
        StrongholdEnemyCatalog.registerCatalogForTest(168, "chess_char_1_10_a", "char_4166_varkis");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(168, "摆渡人", Arrays.asList("坚守", "不屈"));
        StrongholdEnemyCatalog.registerEquipBondForTest(327, "preciShip"); // 精准狙击镜

        BattleCaptureState.resetMatch();
        byte[] f306R4Loose = buildPrep306(
            1, 4,
            new int[] { 801, 802, 803, 804 },
            new int[] { 88, 180, 154, 168 },
            new int[][] { {}, {}, {}, {} },
            new int[] { 0, 1, 2, 3 },
            new int[] { 9001 },
            new int[] { 327 }
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306R4Loose, 0, f306R4Loose.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> r4Loose = BattleCaptureState.getSeatBonds(1);
        check(countActive(r4Loose) == 2 && isActiveBond(r4Loose, "不屈", 2) && isActiveBond(r4Loose, "灵巧", 2)
            && !isActiveBond(r4Loose, "精准", 2) && bondCount(r4Loose, "精准") == 1,
            "R4 loose 精准狙击镜 only activates 不屈2 + 灵巧2, never 精准2");

        // 精准狙击镜穿戴在砾身上 -> 精准2激活
        byte[] f306R4OnGravel = buildPrep306(
            1, 4,
            new int[] { 801, 802, 803, 804 },
            new int[] { 88, 180, 154, 168 },
            new int[][] { { 9001 }, {}, {}, {} },
            new int[] { 0, 1, 2, 3 },
            new int[] { 9001 },
            new int[] { 327 }
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306R4OnGravel, 0, f306R4OnGravel.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> r4OnGravel = BattleCaptureState.getSeatBonds(1);
        check(countActive(r4OnGravel) == 3 && isActiveBond(r4OnGravel, "精准", 2),
            "R4 精准狙击镜 attached to 砾 activates 精准2");

        // 精准狙击镜穿戴在承曦格雷伊身上 -> 仍为精准1（不重复计数）
        byte[] f306R4OnGreyy = buildPrep306(
            1, 4,
            new int[] { 801, 802, 803, 804 },
            new int[] { 88, 180, 154, 168 },
            new int[][] { {}, { 9001 }, {}, {} },
            new int[] { 0, 1, 2, 3 },
            new int[] { 9001 },
            new int[] { 327 }
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306R4OnGreyy, 0, f306R4OnGreyy.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> r4OnGreyy = BattleCaptureState.getSeatBonds(1);
        check(!isActiveBond(r4OnGreyy, "精准", 2) && bondCount(r4OnGreyy, "精准") == 1,
            "R4 精准狙击镜 attached to 承曦格雷伊 stays 精准1 (dedup per unit)");

        // 10. 官方阈值（炎=3, 投资人=3, 调和=1/+1核心）与整备区【远见/奇迹/投资人】规则
        StrongholdEnemyCatalog.registerCatalogForTest(601, "chess_y1", "char_y1");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(601, "炎甲", Arrays.asList("炎"));
        StrongholdEnemyCatalog.registerCatalogForTest(602, "chess_y2", "char_y2");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(602, "炎乙", Arrays.asList("炎"));
        StrongholdEnemyCatalog.registerCatalogForTest(603, "chess_y3", "char_y3");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(603, "炎丙", Arrays.asList("炎"));
        StrongholdEnemyCatalog.registerCatalogForTest(604, "chess_k1", "char_k1");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(604, "卡西甲", Arrays.asList("卡西米尔"));
        StrongholdEnemyCatalog.registerCatalogForTest(605, "chess_m1", "char_m1");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(605, "调和甲", Arrays.asList("调和"));
        StrongholdEnemyCatalog.registerCatalogForTest(606, "chess_i1", "char_i1");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(606, "投资甲", Arrays.asList("投资人", "不屈"));
        StrongholdEnemyCatalog.registerCatalogForTest(607, "chess_i2", "char_i2");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(607, "投资乙", Arrays.asList("投资人", "精准"));
        StrongholdEnemyCatalog.registerCatalogForTest(608, "chess_i3", "char_i3");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(608, "投资丙", Arrays.asList("投资人", "坚守"));
        StrongholdEnemyCatalog.registerCatalogForTest(609, "chess_v1", "char_v1");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(609, "远见甲", Arrays.asList("远见"));
        StrongholdEnemyCatalog.registerCatalogForTest(610, "chess_v2", "char_v2");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(610, "远见乙", Arrays.asList("远见", "不屈"));
        StrongholdEnemyCatalog.registerCatalogForTest(611, "chess_q2", "char_q2");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(611, "奇迹乙", Arrays.asList("奇迹", "精准"));

        // Seat 1: 2 炎 + 2 投资人 -> 均未激活！
        byte[] f306Two = buildPrep306(
            1, 5,
            new int[] { 701, 702, 703, 704 },
            new int[] { 601, 602, 606, 607 },
            new int[][] { {}, {}, {}, {} },
            new int[] { 0, 1, 2, 3 },
            new int[0], new int[0]
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Two, 0, f306Two.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> s1Two = BattleCaptureState.getSeatBonds(1);
        check(bondCount(s1Two, "炎") == 2 && !isActiveBond(s1Two, "炎", 2)
            && bondCount(s1Two, "投资人") == 2 && !isActiveBond(s1Two, "投资人", 2)
            && countActive(s1Two) == 0,
            "炎=2 and 投资人=2 are both inactive (threshold=3)");

        // Seat 2: 2 卡西米尔(88, 604) + 1 调和(605) + 1 远见(609) + 1 奇迹(154) + 1 投资人(606)
        //   + bench: 154(同云迹应去重!), 610(远见+不屈), 611(奇迹+精准), 607(投资人), 608(投资人) + 601/602/603 on bench? No, 3 炎 on field in seat 3
        byte[] f306Rules = buildPrep306(
            2, 8,
            new int[] { 711, 712, 713, 714, 715, 716, 717, 718, 719, 720, 721 },
            new int[] { 88, 604, 605, 609, 154, 606, 154, 610, 611, 607, 608 },
            new int[11][0],
            new int[] { 0, 1, 2, 3, 4, 5, -1, -1, -1, -1, -1 },
            new int[0], new int[0]
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Rules, 0, f306Rules.length)) {
            BattleCaptureState.accept(e);
        }
        List<BattleCaptureState.BondStatus> s2Rules = BattleCaptureState.getSeatBonds(2);
        check(isActiveBond(s2Rules, "调和", 1), "调和=1 activates");
        check(isActiveBond(s2Rules, "卡西米尔", 3), "调和 boosts 2 卡西米尔 -> 3 and activates");
        check(bondCount(s2Rules, "炎") == 0, "调和 does NOT fabricate 0-count core covenant");
        check(isActiveBond(s2Rules, "远见", 2), "bench 远见 activates 远见2");
        check(isActiveBond(s2Rules, "奇迹", 2), "bench 奇迹 activates 奇迹2 (with deployed 云迹 deduped)");
        check(isActiveBond(s2Rules, "投资人", 3), "bench 投资人 activates 投资人3");
        check(bondCount(s2Rules, "不屈") == 2 && isActiveBond(s2Rules, "不屈", 2),
            "bench 610 不屈 excluded (only deployed 88 + 606 count = 2)");
        check(bondCount(s2Rules, "精准") == 0 && !isActiveBond(s2Rules, "精准", 2),
            "bench 611/607 精准 excluded (not in 远见/奇迹/投资人)");

        // Seat 3: 3 炎 deployed -> 炎3 activates
        byte[] f306Yan3 = buildPrep306(
            3, 6,
            new int[] { 731, 732, 733 },
            new int[] { 601, 602, 603 },
            new int[3][0],
            new int[] { 0, 1, 2 },
            new int[0], new int[0]
        );
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306Yan3, 0, f306Yan3.length)) {
            BattleCaptureState.accept(e);
        }
        check(isActiveBond(BattleCaptureState.getSeatBonds(3), "炎", 3), "炎=3 activates");

        // 11. 校验 StrongholdVpnService 有界入站队列保护与 OverlayService 合并节流
        java.util.concurrent.ConcurrentLinkedQueue<byte[]> vpnQ = new java.util.concurrent.ConcurrentLinkedQueue<>();
        java.util.concurrent.atomic.AtomicInteger vpnQSize = new java.util.concurrent.atomic.AtomicInteger(0);
        for (int i = 0; i < StrongholdVpnService.MAX_INBOUND_QUEUE; i++) {
            boolean ok = StrongholdVpnService.offerBoundedPacket(vpnQ, vpnQSize, new byte[] { (byte) (i & 0xff) }, StrongholdVpnService.MAX_INBOUND_QUEUE);
            check(ok, "bounded queue accepts up to MAX_INBOUND_QUEUE at " + i);
        }
        check(vpnQSize.get() == StrongholdVpnService.MAX_INBOUND_QUEUE, "queue size reaches MAX_INBOUND_QUEUE");
        check(!StrongholdVpnService.offerBoundedPacket(vpnQ, vpnQSize, new byte[] { 99 }, StrongholdVpnService.MAX_INBOUND_QUEUE),
            "bounded queue rejects packet beyond MAX_INBOUND_QUEUE");
        check(vpnQSize.get() == StrongholdVpnService.MAX_INBOUND_QUEUE, "queue size stays capped after overflow drop");
        byte[] head = StrongholdVpnService.pollBoundedPacket(vpnQ, vpnQSize);
        check(head != null && head[0] == 0 && vpnQSize.get() == StrongholdVpnService.MAX_INBOUND_QUEUE - 1,
            "pollBoundedPacket decrements size cleanly");
        check(StrongholdVpnService.offerBoundedPacket(vpnQ, vpnQSize, new byte[] { 77 }, StrongholdVpnService.MAX_INBOUND_QUEUE),
            "offer succeeds again once drained below cap");
        StrongholdVpnService.clearBoundedQueue(vpnQ, vpnQSize);
        check(vpnQ.isEmpty() && vpnQSize.get() == 0, "clearBoundedQueue resets queue and counter to 0");

        // 首帧立即渲染 + 窗口内只保留最新 + 窗口尾补刷
        final long[] clock = { 0L };
        final java.util.List<String> rendered = new java.util.ArrayList<>();
        final java.util.List<Runnable> delayedTasks = new java.util.ArrayList<>();
        final java.util.List<Long> delayedAt = new java.util.ArrayList<>();
        OverlayService.TelemetryThrottle<String> throttle = new OverlayService.TelemetryThrottle<>(
            OverlayService.TELEMETRY_THROTTLE_MS,
            new OverlayService.ThrottleScheduler() {
                @Override public long nowMs() { return clock[0]; }
                @Override public void postImmediate(Runnable task) { task.run(); }
                @Override public void postDelayed(Runnable task, long delayMs) {
                    delayedTasks.add(task);
                    delayedAt.add(clock[0] + delayMs);
                }
            },
            rendered::add
        );
        throttle.submit(() -> "F1", false);
        check(rendered.size() == 1 && "F1".equals(rendered.get(0)), "first frame renders immediately at t=0");
        clock[0] = 15L;
        throttle.submit(() -> { throw new AssertionError("coalesced F2 was built"); }, false);
        clock[0] = 45L;
        throttle.submit(() -> { throw new AssertionError("coalesced F3 was built"); }, false);
        clock[0] = 90L;
        throttle.submit(() -> "F4", false);
        check(rendered.size() == 1 && delayedTasks.size() == 1 && delayedAt.get(0) == 250L,
            "burst schedules single trailing flush at t=250");
        clock[0] = 250L;
        delayedTasks.get(0).run();
        check(rendered.equals(Arrays.asList("F1", "F4")), "trailing flush delivers only latest snapshot F4: " + rendered);

        // New window burst followed by leading-edge takeover before delayed task runs
        clock[0] = 260L;
        throttle.submit(() -> { throw new AssertionError("stale F5 was built"); }, false);
        check(rendered.size() == 2 && delayedTasks.size() == 2 && delayedAt.get(1) == 500L,
            "F5 inside new window scheduled for t=500");
        clock[0] = 515L;
        throttle.submit(() -> "F6", false);
        delayedTasks.get(1).run(); // stale delayed flush must be no-op
        check(rendered.equals(Arrays.asList("F1", "F4", "F6")), "leading-edge F6 supersedes stale F5 without duplicate flush: " + rendered);
        throttle.submit(() -> { throw new AssertionError("settlement revived a queued tail"); }, false);
        throttle.submit(() -> "end", true);
        throttle.submit(() -> "R1", true);
        delayedTasks.get(2).run();
        check(rendered.equals(Arrays.asList("F1", "F4", "F6", "end", "R1")), "end and restart preempt pending tail");
        throttle.submit(() -> {
            throttle.submit(() -> "stop", true);
            return "interrupted";
        }, false);
        delayedTasks.get(3).run();
        check(rendered.get(rendered.size() - 1).equals("stop") && !rendered.contains("interrupted"),
            "stop during snapshot construction supersedes in-flight tail");

        testLivePollCache();
        testDownstreamWindowAndResets();
        testBossMilestonesAndSceneBonds();
        testRealtimeFrames();
        testGroupCoverageAndFixedAnchors();
        testBossCombatDurationExcludesPreSpawnAndPostKill();
        testRealtimeBoardAndEscapes();
        testLocalLeakSettlementPrecedence();
        testOwnVpnNetworkDetection();
        testV312ProtocolUnsealingPeaksAssistsAndRoundLineups();
        testPrepPace();
        testTeamHandoff();
        testPrepReminder();
        testStackOwnership();
        testBoardBondPatches();
        testHiddenBossAndFullNickname();
        testDuoSkippedAssistLastHpCostAndMidMatchSelfSeat();
        testPrepTrace(f306);
        testBossHitAttribution();
        testBossTimelineLimit();
        testDefeatedBossZeroSeq();
        testMixedBossDamageSources();
        System.out.println("VpnCodecAndWire: " + checks + " checks passed");
    }

    private static StrongholdWireDecoder.Event singleFrame(int dir, byte[] bytes) {
        return new StrongholdWireDecoder().feed(dir, bytes, 0, bytes.length).get(0);
    }

    private static org.json.JSONObject snapshot() throws Exception {
        return new org.json.JSONObject(BattleCaptureState.json());
    }

    private static void sceneAt(int round, int state, long now) throws Exception {
        byte[] body = buildMinimalSceneBody(state, round, 10, null, 0, 0, null, -1, null);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, body)), now);
    }

    private static void runtimeAt(int a, int b, int conn, long now) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeShort(3);
        for (int s = 1; s <= 3; s++) {
            out.writeByte(s); out.writeByte(s == 3 ? 1 : 0); out.writeByte(s == 1 ? conn : 1);
            out.writeByte(0); out.writeShort(s == 3 ? 0 : 10); out.writeByte(s == 1 ? a : b);
            out.write(new byte[7]);
        }
        BattleCaptureState.accept(singleFrame(1, wrapFrame(310, bytes.toByteArray())), now);
    }

    private static boolean matchesLiveReport(org.json.JSONObject live, org.json.JSONObject report, boolean active) {
        return !report.has("overlayPresence") && !report.has("inActiveMatch") && !report.has("sessionFresh")
                && live.similar(report.put("overlayPresence", "NORMAL").put("inActiveMatch", active).put("sessionFresh", true));
    }

    private static void testLivePollCache() throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "capture");
        sceneAt(1, 3, 1000);
        runtimeAt(2, 3, 1, 1001);
        String first = BattleCaptureState.jsonForLivePoll(1001);
        org.json.JSONObject baseline = new org.json.JSONObject(first);
        check(matchesLiveReport(baseline, snapshot(), true), "live polling and full report agree before prep trace");
        long version = BattleCaptureState.getStateVersion();
        for (int i = 0; i < 500; i++) {
            BattleCaptureState.notePacket();
            if (i % 10 == 0) runtimeAt(2, 3, 1, 1002 + i);
        }
        check(version == BattleCaptureState.getStateVersion(), "repeated 310 and packets are counters only");
        check(first == BattleCaptureState.jsonForLivePoll(2200), "same cached string before 1200ms");
        org.json.JSONObject full = snapshot();
        check(full.getInt("packets") == baseline.getInt("packets") + 500
            && full.getInt("messages") == baseline.getInt("messages") + 50, "full export always gets exact counters");
        String counters = BattleCaptureState.jsonForLivePoll(2201);
        check(matchesLiveReport(new org.json.JSONObject(counters), full, true), "counter flush retains every business field");
        check(counters == BattleCaptureState.jsonForLivePoll(5000), "no periodic rebuild when nothing changed");
        BattleCaptureState.notePacket();
        runtimeAt(3, 3, 1, 5001);
        org.json.JSONObject ready = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll(5001));
        check(ready.getJSONObject("player_game_states").getInt("1") == 3 && matchesLiveReport(ready, snapshot(), true),
            "ready state bypasses counter window");
        sceneAt(1, 4, 5002);
        String battle = BattleCaptureState.jsonForLivePoll(5002);
        check("self".equals(new org.json.JSONObject(battle).getString("phase")), "phase advances immediately");
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(1, 0, 90, -1, 0, -1))), 5002);
        check(battle == BattleCaptureState.jsonForLivePoll(5002), "ordinary step keeps the cached report");
        sceneAt(2, 3, 5003);
        check(new org.json.JSONObject(BattleCaptureState.jsonForLivePoll(5003)).getInt("round") == 2, "new round bypasses cache");
        BattleCaptureState.noteGameConnectionClosed();
        String end = BattleCaptureState.jsonForLivePoll(5003);
        check("end".equals(new org.json.JSONObject(end).getString("phase")), "same-tick disconnect invalidates poll");
        BattleCaptureState.notePacket();
        check(end == BattleCaptureState.jsonForLivePoll(5004), "late packet cannot restore old live report");
        sceneAt(1, 3, 5005);
        String restarted = BattleCaptureState.jsonForLivePoll(5005);
        check("prep".equals(new org.json.JSONObject(restarted).getString("phase")), "restart preempts ended cache");
        sceneAt(1, 8, 5005);
        org.json.JSONObject finished = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll(5005));
        check("end".equals(finished.getString("phase")) && matchesLiveReport(finished, snapshot(), false), "302 end bypasses live cache");
        BattleCaptureState.setStatus(false, "idle", "stopped");
        org.json.JSONObject stopped = new org.json.JSONObject(BattleCaptureState.jsonForLivePoll());
        check(!stopped.getBoolean("running") && "stopped".equals(stopped.getString("message"))
            && "idle".equals(stopped.getString("status")), "bridge and LAN entry sees stop immediately");
        BattleCaptureState.resetMatch();
        check(new org.json.JSONObject(BattleCaptureState.jsonForLivePoll()).getInt("round") == 0, "reset clears cached match");
    }

    private static void testPrepPace() throws Exception {
        BattleCaptureState.resetMatch();
        sceneAt(1, 2, 1000);
        sceneAt(1, 3, 10000);
        runtimeAt(2, 3, 1, 10000);
        runtimeAt(2, 3, 2, 12000);
        runtimeAt(3, 3, 1, 15000);
        runtimeAt(2, 3, 1, 16000);
        check(snapshot().getLong("prep_force_end_ts") == 123456, "scene deadline");
        sceneAt(1, 4, 17000);
        org.json.JSONObject pace = snapshot().getJSONObject("prep_pace");
        org.json.JSONObject seat = pace.getJSONObject("seats").getJSONObject("1");
        check(seat.getDouble("solo_wait_sec") == 3 && seat.getDouble("avg_ready_sec") == 7, "pause offline; exclude special prep");
        check(seat.getInt("last_ready_count") == 1 && seat.getInt("cancel_count") == 1 && seat.getInt("timeout_count") == 1, "cancel and timeout assigned");
        check(pace.getJSONObject("seats").getJSONObject("3").getInt("valid_rounds") == 0, "eliminated seat excluded");
        sceneAt(2, 3, 20000);
        runtimeAt(3, 2, 1, 20400);
        sceneAt(2, 4, 20900);
        check(snapshot().getJSONObject("prep_pace").toString().equals(pace.toString()), "discard flash round completely");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto","self",2,true,false)), "self battle uses leak view");
    }

    private static byte[] teamFrame(boolean bans) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.write(new byte[11]); writeStr(out, "mode_multi"); writeStr(out, ""); out.writeShort(0); writeStr(out, "");
        out.writeShort(1);
        writeStr(out, ""); writeStr(out, "博士A"); out.write(new byte[10]);
        out.writeByte(0); writeStr(out, ""); out.writeByte(0); out.writeShort(0); writeStr(out, "");
        out.write(new byte[15]); out.writeByte(2); out.writeShort(bans ? 2 : 0);
        if (bans) for (int option = 1; option <= 2; option++) {
            out.writeByte(option); out.writeShort(1); writeStr(out, option == 2 ? "swiftShip" : "yanShip");
            out.writeShort(2); out.writeShort(88); out.writeShort(88);
        }
        out.writeShort(0); out.writeInt(12345);
        return wrapFrame(802, bytes.toByteArray());
    }

    private static void testTeamHandoff() throws Exception {
        BattleCaptureState.resetMatch();
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(88, "砾", java.util.Collections.emptyList());
        StrongholdWireDecoder.Event team = singleFrame(1, teamFrame(true));
        BattleCaptureState.accept(team);
        org.json.JSONObject r0 = snapshot();
        int serial = r0.getInt("matchSerial");
        check(serial > 0 && r0.getInt("round") == 0 && r0.getJSONArray("bannedOperators").getString(0).equals("砾"), "R0 banned operator");
        check(r0.getJSONArray("rawBannedUnits").getJSONObject(0).getJSONArray("chess_identifiers").length() == 1, "ban identifiers deduplicated");
        check(r0.getJSONArray("banned_bonds").getString(0).equals("swiftShip"), "selected option takes priority");
        BattleCaptureState.accept(singleFrame(1, teamFrame(false)));
        check(snapshot().getJSONArray("bannedOperators").length() == 1, "empty team does not clear bans");
        BattleCaptureState.accept(singleFrame(1, buildFrame300(77, new String[]{"swiftShip"},3,1,null,0,0)));
        check(snapshot().getInt("matchSerial") == serial, "300 adopts team serial");
        check(snapshot().getJSONArray("bannedOperators").getString(0).equals("砾"), "empty private row preserves team units");
        StrongholdWireDecoder.Event own = singleFrame(1, buildFrame300(77, new String[0],3,1,null,0,0));
        own.bannedUnits.put("yanShip", Collections.singletonList(9201)); own.bannedUnitBonds.add("yanShip");
        BattleCaptureState.accept(own);
        check(snapshot().getJSONArray("banned_bonds").getString(0).equals("yanShip")
                && snapshot().getJSONArray("rawBannedUnits").getJSONObject(0).getJSONArray("chess_identifiers").getInt(0) == 9201,
                "private row takes priority over the shared team fallback");
        BattleCaptureState.accept(singleFrame(1, buildFrame300(77, new String[0],3,1,null,0,0)));
        check(snapshot().getJSONArray("bannedOperators").getString(0).equals("砾")
                && snapshot().getJSONArray("banned_bonds").getString(0).equals("swiftShip"), "explicit private zero restores this match's 802 only");
        BattleCaptureState.accept(team);
        check(snapshot().getInt("matchSerial") == serial+1 && snapshot().getInt("round") == 0, "subsequent team opens next match");
        BattleCaptureState.accept(singleFrame(1, buildFrame300(78, new String[0],3,1,null,0,0)));
        BattleCaptureState.accept(singleFrame(1, buildFrame300(79, new String[0],3,1,null,0,0)));
        check(snapshot().getJSONArray("rawBannedUnits").length() == 0 && snapshot().getJSONArray("banned_bonds").length() == 0,
                "a new seed cannot inherit any previous 802 fallback");
    }

    private static void testPrepReminder() throws Exception {
        BattleCaptureState.resetMatch();
        check(snapshot().isNull("prep_reminders"), "unknown self reminder");
        // 306 is broadcast for any seat; wrap as authoritative 354 (shop_purchase_result) so selfSeat=2 is confirmed
        byte[] raw306 = buildPrep306(2, 2, new int[0], new int[0], new int[0][], new int[0], new int[0], new int[0]);
        raw306[13] = 3; raw306[17] = 4;
        java.nio.ByteBuffer tail = java.nio.ByteBuffer.wrap(raw306, raw306.length-13, 13);
        tail.put(new byte[]{1,0,0,1,0}).putInt(-2).putInt(123456);
        ByteArrayOutputStream b354 = new ByteArrayOutputStream();
        b354.write(new byte[] { 0, 0, 0, 0, 0, 0, 1 });
        b354.write(raw306, 8, raw306.length - 8);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(354, b354.toByteArray())));
        org.json.JSONObject r = snapshot().getJSONObject("prep_reminders");
        check(r.getInt("seat") == 2 && r.getInt("coin") == 3 && r.getInt("free_refresh_cnt") == 4, "reminder shop offsets");
        org.json.JSONObject skill = r.getJSONObject("skill_status");
        check(skill.getBoolean("is_active") && skill.getInt("limited_count") == 1 && skill.getInt("unlock_cur") == -2
            && skill.getInt("unlock_tar") == 123456, "strategy tail");
    }

    private static void testStackOwnership() throws Exception {
        BattleCaptureState.resetMatch();
        StrongholdEnemyCatalog.registerCatalogForTest(88, "chess_synthetic", "char_synthetic");
        StrongholdEnemyCatalog.registerOperatorCovenantsForTest(88, "砾", java.util.Collections.emptyList());
        // Establish authoritative selfSeat=1 via 354 before receiving peer seat-2 306
        byte[] rawSelf1 = buildPrep306(1,1,new int[0],new int[0],new int[0][],new int[0],new int[0],new int[0]);
        ByteArrayOutputStream b354Self1 = new ByteArrayOutputStream();
        b354Self1.write(new byte[] { 0, 0, 0, 0, 0, 0, 1 });
        b354Self1.write(rawSelf1, 8, rawSelf1.length - 8);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(354, b354Self1.toByteArray())));
        BattleCaptureState.accept(singleFrame(1, buildPrep306(2,1,new int[]{77},new int[]{88},new int[][]{{}},new int[]{0},new int[0],new int[0])));
        java.nio.ByteBuffer updates = java.nio.ByteBuffer.allocate(14);
        updates.putInt(77).putShort((short)8).putShort((short)1).put((byte)0).put((byte)1).putShort((short)7).putShort((short)10);
        BattleCaptureState.accept(singleFrame(0, wrapFrame(339, updates.array())));
        check(StrongholdWireDecoder.decodeSafe(0,339,updates.array(),0,13) == null, "short stack frame rejected");
        StrongholdWireDecoder.Event step = new StrongholdWireDecoder.Event("uplink");
        StrongholdWireDecoder.Step op = new StrongholdWireDecoder.Step(8);
        op.ops.add(12); op.params.add(Arrays.asList(2,1,1,3,9)); step.steps.add(op);
        BattleCaptureState.accept(step);
        StrongholdWireDecoder.Event board = new StrongholdWireDecoder.Event("board_position");
        board.seat = 2;
        board.wireBondsBySeat.put(2, Arrays.asList(new StrongholdWireDecoder.WireBond("yanShip", 12, 3, 15, 2, true)));
        BattleCaptureState.accept(board);
        sceneAt(2,3,2000);
        org.json.JSONObject result = snapshot();
        check(result.getJSONArray("bond_stack_curves").length() == 0, "peer generator excluded from self");
        org.json.JSONObject c = result.getJSONObject("seat_bond_stacks").getJSONArray("2").getJSONObject(0);
        check(c.getInt("peak_delta") == 21 && c.getInt("current_base") == 12 && c.getInt("current_temp") == 0, "round-local temp, persistent base");
        check(c.getJSONArray("series").getJSONObject(1).getInt("delta") == -9, "negative delta after temporary stacks expire");
        check(c.getJSONArray("generators").getJSONObject(0).getInt("perm_added") == 7, "peer generator receives additions");
    }

    private static byte[] bondRow(int ident, int base, int temp, int people, boolean active) {
        return java.nio.ByteBuffer.allocate(7).put((byte) (active ? 1 : 0)).putShort((short) base)
            .putShort((short) temp).put((byte) ident).put((byte) people).array();
    }

    private static byte[] bondBody(int message, int seat, int round, byte[]... rows) throws Exception {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(body);
        out.writeByte(seat);
        if (message == 328) {
            out.writeShort(1); out.writeInt(701); out.writeInt(2); out.writeShort(0);
        } else {
            out.writeShort(24); out.writeByte(round); out.writeByte(3);
            out.write(new byte[17]); // remaining shop fields, empty goods, inventory and positions
        }
        out.writeShort(rows.length);
        for (byte[] row : rows) out.write(row);
        if (message == 306) out.write(new byte[27]);
        return body.toByteArray();
    }

    private static void sendBondRows(int message, int seat, int round, byte[]... rows) throws Exception {
        BattleCaptureState.accept(singleFrame(1, wrapFrame(message, bondBody(message, seat, round, rows))));
    }

    private static void testBoardBondPatches() throws Exception {
        BattleCaptureState.resetMatch();
        sceneAt(4, 3, 1000);
        byte[] guard = bondRow(14, 131, 6, 2, true);
        byte[] agile = bondRow(13, 52, 0, 2, true);
        byte[] support = bondRow(15, 42, 0, 2, true);
        byte[] victoria = bondRow(3, 15, 0, 3, true);
        sendBondRows(306, 1, 4, guard, agile, support, victoria);
        sendBondRows(306, 2, 4, bondRow(14, 18, 0, 2, true));
        sendBondRows(328, 1, 4, support, victoria);
        List<BattleCaptureState.BondStatus> rows = BattleCaptureState.getLiveSeatBonds(1);
        check(rows.size() == 4 && isActiveBond(rows, "坚守", 137) && isActiveBond(rows, "灵巧", 52)
            && isActiveBond(rows, "助力", 42) && isActiveBond(rows, "维多利亚", 15), "328 preserves unmentioned active IDs");
        byte[] step = wrapFrame(341, java.nio.ByteBuffer.allocate(30).putInt(8).put((byte) 1).putShort((short) 1)
            .put((byte) 12).putShort((short) 5).putInt(1).putInt(14).putInt(1).putInt(3).putInt(9).array());
        BattleCaptureState.accept(singleFrame(0, step));
        sendBondRows(328, 1, 4, bondRow(15, 31, 0, 2, true), bondRow(13, 52, 0, 2, false), bondRow(3, 0, 0, 0, false));
        sendBondRows(328, 1, 4);
        rows = BattleCaptureState.getLiveSeatBonds(1);
        check(rows.size() == 3 && isActiveBond(rows, "坚守", 140) && isActiveBond(rows, "助力", 31)
            && bondCount(rows, "灵巧") == 52 && !isActiveBond(rows, "灵巧", 52),
            "partial decrease, deactivation and zero removal retain the latest temporary component");
        check(isActiveBond(BattleCaptureState.getLiveSeatBonds(2), "坚守", 18), "patch is scoped to its seat");
        sendBondRows(328, 1, 4, bondRow(14, 5, 0, 2, true), bondRow(14, 4, 0, 2, true));
        BattleCaptureState.accept(singleFrame(0, step));
        byte[] unknown = java.nio.ByteBuffer.allocate(14).putInt(799).putShort((short) 1).putShort((short) 1)
            .put((byte) 0).put((byte) 14).putShort((short) 1).putShort((short) 72).array();
        BattleCaptureState.accept(singleFrame(0, wrapFrame(339, unknown)));
        check(isActiveBond(BattleCaptureState.getLiveSeatBonds(1), "坚守", 4), "echo and unknown source cannot undo last correction");
        sendBondRows(306, 1, 4, bondRow(6, 111, 18, 3, true), bondRow(12, 111, 6, 2, true));
        sceneAt(4, 4, 2000);
        sendBondRows(306, 1, 4, bondRow(6, 111, 0, 3, true));
        BattleCaptureState.SeatLeakRow seat = BattleCaptureState.buildLeakSnapshot(0).seats.get(0);
        check(!seat.bondsPending && seat.bonds.size() == 2 && isActiveBond(seat.bonds, "叙拉古", 129)
            && isActiveBond(seat.bonds, "迅捷", 117), "late 306 cannot rewind confirmed combat stacks");
        // An R5 scene contains one R4 seat and another refreshed with identical R5 numbers.
        byte[] older = bondBody(306, 3, 4, bondRow(12, 10, 7, 2, true));
        byte[] same = bondBody(306, 2, 5, bondRow(14, 18, 0, 2, true));
        java.nio.ByteBuffer scene = java.nio.ByteBuffer.allocate(33 + older.length + same.length);
        scene.put((byte) 0).put((byte) 3).put((byte) 5).putLong(0).put(new byte[6]).putShort((short) 2).put(older).put(same);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, scene.array())));
        List<BattleCaptureState.SeatLeakRow> seats = BattleCaptureState.buildLeakSnapshot(0).seats;
        check(seats.get(0).bondsPending && !seats.get(3).bondsPending && isActiveBond(seats.get(0).bonds, "迅捷", 111),
            "only an older nonempty seat is pending, without prior temporary layers");
        check(!seats.get(1).bondsPending && seats.get(2).bondsPending && isActiveBond(seats.get(2).bonds, "迅捷", 10),
            "nested seat round controls freshness, even with identical numbers");
        sendBondRows(306, 3, 5, bondRow(12, 10, 7, 2, true));
        seat = BattleCaptureState.buildLeakSnapshot(0).seats.get(2);
        check(!seat.bondsPending && isActiveBond(seat.bonds, "迅捷", 17), "same rows become current on 306");
        sendBondRows(328, 1, 5, support);
        seat = BattleCaptureState.buildLeakSnapshot(0).seats.get(0);
        check(!seat.bondsPending && seat.bonds.size() == 1 && isActiveBond(seat.bonds, "助力", 42),
            "new round patch has no baseline from the previous round");
        sendBondRows(328, 1, 5, bondRow(15, 0, 0, 0, false));
        check(BattleCaptureState.getLiveSeatBonds(1).isEmpty(), "a zero-only 328 revokes the last ID");
        check(snapshot().getJSONObject("round_lineups").getJSONObject("4").getJSONObject("1")
            .getJSONArray("active_bonds").getJSONObject(0).getInt("stacks") == 129, "the prior archive is unchanged");
        BattleCaptureState.resetMatch();
        sceneAt(5, 3, 4000);
        sendBondRows(328, 2, 5, support);
        check(BattleCaptureState.getLiveSeatBonds(2).size() == 1, "no baseline survives a match reset");
        BattleCaptureState.resetMatch();
    }

    private static void testOwnVpnNetworkDetection() {
        // API 30+：ownerUid 匹配 myUid 时判定为自身 VPN（即使尚无地址）
        check(StrongholdVpnService.isOwnVpnNetwork(30, 10234, 10234, false, false),
            "API 30+ matching ownerUid is own VPN");
        check(StrongholdVpnService.isOwnVpnNetwork(34, 10234, 10234, true, true),
            "API 34 matching ownerUid with tun addr is own VPN");
        // API 30+：ownerUid 属于外部加速器且无本机 TUN 地址 -> 判定外部 VPN 冲突
        check(!StrongholdVpnService.isOwnVpnNetwork(33, 10234, 10999, false, true),
            "API 30+ different ownerUid without own tun addr is external VPN");
        // API 30+：teardown 期间 ownerUid=-1 但保留 10.215.173.1 且已授权 -> 判定自身 VPN
        check(StrongholdVpnService.isOwnVpnNetwork(31, 10234, -1, true, true),
            "API 30+ teardown with own tun addr and consent is own VPN");
        // API 26~29：无 getOwnerUid，绝不采信 ownerUid；依赖 ownTunAddress && vpnAlreadyConsented
        check(!StrongholdVpnService.isOwnVpnNetwork(26, 10234, 10234, false, false),
            "API 26 ignores ownerUid when tun addr missing");
        check(!StrongholdVpnService.isOwnVpnNetwork(29, 10234, 10234, true, false),
            "API 29 requires vpnAlreadyConsented");
        check(StrongholdVpnService.isOwnVpnNetwork(26, 10234, -1, true, true),
            "API 26 own tun addr with consent is own VPN");
        check(StrongholdVpnService.isOwnVpnNetwork(29, 10234, -1, true, true),
            "API 29 own tun addr with consent is own VPN");
        // 非法 myUid <= 0 不能因 0==0 或 -1==-1 误判为自身
        check(!StrongholdVpnService.isOwnVpnNetwork(33, 0, 0, false, false),
            "non-positive myUid never matches ownerUid");
        check(!StrongholdVpnService.isOwnVpnNetwork(33, -1, -1, false, true),
            "negative myUid never matches ownerUid");
    }

    private static void testV312ProtocolUnsealingPeaksAssistsAndRoundLineups() throws Exception {
        // Register synthetic catalog entries (no real player names)
        StrongholdEnemyCatalog.loadStrongholdCatalogJson("{\"chess_by_id\":{"
            + "\"701\":{\"chess_id\":\"chess_char_5_03_a\",\"char_id\":\"char_4009_irene\",\"name\":\"艾丽妮\"},"
            + "\"702\":{\"chess_id\":\"chess_char_5_03_b\",\"char_id\":\"char_4009_irene\",\"name\":\"艾丽妮\"},"
            + "\"703\":{\"chess_id\":\"chess_char_5_04_a\",\"char_id\":\"char_293_thorns\",\"name\":\"棘刺\"},"
            + "\"704\":{\"chess_id\":\"chess_char_5_diy1_a\",\"char_id\":\"\",\"name\":\"自选外援\"},"
            + "\"750\":{\"chess_id\":\"chess_item_3_01_e_a\",\"char_id\":\"\",\"name\":\"维式重锤\"}"
            + "}}");
        StrongholdEnemyCatalog.registerEquipBondForTest(750, "victoriaShip");

        BattleCaptureState.resetMatch();
        StrongholdWireDecoder decoder = new StrongholdWireDecoder();

        // 1. Frame 300 with stage_id='act3autochess_m05' and unsealed squad metadata on seat 1 & seat 2
        ByteArrayOutputStream b300 = new ByteArrayOutputStream();
        DataOutputStream d300 = new DataOutputStream(b300);
        writeStr(d300, "mode_multi_abyss");
        writeStr(d300, "act3autochess_m05");
        writeStr(d300, "boss_4");
        writeStr(d300, "boss_16");
        d300.writeInt(556677);
        d300.writeByte(2); // self_uid = 2
        d300.writeShort(1); writeStr(d300, "yanShip");
        d300.writeShort(2); // 2 players
        // Seat 1 squad: Irene (skill=1, pot=6, uni=uniequip_002_irene, slotType=2) + DIY Logos (skill=3, pot=2)
        writeStr(d300, "acc_1"); d300.writeByte(1);
        d300.writeShort(2);
        writeStr(d300, "chess_char_5_03_a"); writeStr(d300, "char_4009_irene");
        writeStr(d300, "tmpl_s1"); writeStr(d300, "aceffect_char_1"); writeStr(d300, "uniequip_002_irene"); writeStr(d300, "skin_1");
        d300.writeByte(2); d300.writeByte(5); d300.writeByte(0); // slot_type=2, pot=6, skill=1
        d300.writeShort(1); writeStr(d300, "iberiaShip"); d300.writeByte(0);
        writeStr(d300, "chess_char_5_diy1_a"); writeStr(d300, "char_4133_logos");
        writeStr(d300, ""); writeStr(d300, "aceffect_char_4"); writeStr(d300, "uniequip_002_logos"); writeStr(d300, "skin_2");
        d300.writeByte(4); d300.writeByte(1); d300.writeByte(2); // slot_type=4, pot=2, skill=3
        d300.writeShort(1); writeStr(d300, "arcaneShip"); d300.writeByte(0);
        writeStr(d300, ""); writeStr(d300, "SeatAlpha");
        for (int k = 0; k < 5; k++) writeStr(d300, "");
        d300.write(new byte[5]); writeStr(d300, ""); d300.writeByte(0); writeStr(d300, ""); d300.writeShort(0);

        // Seat 2 squad: Irene (skill=3, pot=1, uni=uniequip_003_irene) + Thorns (out-of-range raw skill/pot -> 0)
        writeStr(d300, "acc_2"); d300.writeByte(2);
        d300.writeShort(2);
        writeStr(d300, "chess_char_5_03_a"); writeStr(d300, "char_4009_irene");
        writeStr(d300, ""); writeStr(d300, "aceffect_char_2"); writeStr(d300, "uniequip_003_irene"); writeStr(d300, "skin_3");
        d300.writeByte(0); d300.writeByte(0); d300.writeByte(2); // slot_type=0, pot=1, skill=3
        d300.writeShort(1); writeStr(d300, "iberiaShip"); d300.writeByte(0);
        writeStr(d300, "chess_char_5_04_a"); writeStr(d300, "char_293_thorns");
        writeStr(d300, ""); writeStr(d300, ""); writeStr(d300, ""); writeStr(d300, "");
        d300.writeByte(0); d300.writeByte(9); d300.writeByte(255); // out of range -> pot=0, skill=0
        d300.writeShort(1); writeStr(d300, "iberiaShip"); d300.writeByte(0);
        writeStr(d300, ""); writeStr(d300, "SeatBeta");
        for (int k = 0; k < 5; k++) writeStr(d300, "");
        d300.write(new byte[5]); writeStr(d300, ""); d300.writeByte(0); writeStr(d300, ""); d300.writeShort(0);

        d300.write(buildMinimalSceneBody(3, 3, 28, null, 0, 0, null, 0, null));
        d300.writeShort(0);
        byte[] f300 = wrapFrame(300, b300.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f300, 0, f300.length)) {
            BattleCaptureState.accept(e);
        }

        // 2. R3 Prep for Seat 1 & Seat 2 with packed board positions (>=65536), bench pos=0, pos_meta, equips, skill_id, and 7B bond
        ByteArrayOutputStream b306s2 = new ByteArrayOutputStream();
        DataOutputStream d306s2 = new DataOutputStream(b306s2);
        d306s2.writeByte(2); d306s2.writeShort(28); d306s2.writeByte(3); d306s2.writeByte(4);
        d306s2.write(new byte[6]); d306s2.writeShort(0); d306s2.writeByte(1);
        d306s2.writeShort(3);
        d306s2.writeInt(201); d306s2.writeShort(1); d306s2.writeInt(9001); d306s2.writeShort(701); d306s2.write(new byte[3]); // Irene normal + equip 9001
        d306s2.writeInt(202); d306s2.writeShort(0); d306s2.writeShort(703); d306s2.write(new byte[3]); // Thorns at bench pos=0
        d306s2.writeInt(203); d306s2.writeShort(0); d306s2.writeShort(704); d306s2.write(new byte[3]); // Seat 1's DIY Logos on Seat 2 bench
        d306s2.writeShort(1); d306s2.writeInt(9001); d306s2.writeShort(750); // equips
        d306s2.writeShort(0); // traps
        d306s2.writeShort(3);
        d306s2.writeInt(201); d306s2.writeInt(196615); d306s2.writeByte(2); d306s2.writeByte(0); // packed board pos + pos_meta=[2,0]
        d306s2.writeInt(202); d306s2.writeInt(0); d306s2.writeByte(0); d306s2.writeByte(1); // bench slot 0!
        d306s2.writeInt(203); d306s2.writeInt(-1); d306s2.writeByte(0); d306s2.writeByte(0); // bench slot -1
        d306s2.writeShort(1); d306s2.write(new byte[] { 1, 0, 40, 0, 10, 5, 4 }); // egirShip active, base=40, temp=10, stacks=50, opCount=4
        d306s2.writeShort(0); d306s2.writeByte(0); d306s2.writeShort(0);
        d306s2.writeShort(0); d306s2.writeByte(0); d306s2.writeShort(0);
        d306s2.writeShort(0); writeStr(d306s2, "aceffect_band_90"); d306s2.write(new byte[13]);
        byte[] f306s2 = wrapFrame(306, b306s2.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306s2, 0, f306s2.length)) {
            BattleCaptureState.accept(e);
        }

        // Seat 1 prep with golden Irene at 131079 and Thorns at pos=0
        ByteArrayOutputStream b306s1 = new ByteArrayOutputStream();
        DataOutputStream d306s1 = new DataOutputStream(b306s1);
        d306s1.writeByte(1); d306s1.writeShort(28); d306s1.writeByte(3); d306s1.writeByte(4);
        d306s1.write(new byte[6]); d306s1.writeShort(0); d306s1.writeByte(1);
        d306s1.writeShort(2);
        d306s1.writeInt(101); d306s1.writeShort(0); d306s1.writeShort(702); d306s1.write(new byte[3]); // golden Irene
        d306s1.writeInt(102); d306s1.writeShort(0); d306s1.writeShort(703); d306s1.write(new byte[3]); // Thorns
        d306s1.writeShort(0); d306s1.writeShort(0);
        d306s1.writeShort(2);
        d306s1.writeInt(101); d306s1.writeInt(131079); d306s1.writeByte(1); d306s1.writeByte(0);
        d306s1.writeInt(102); d306s1.writeInt(0); d306s1.writeByte(0); d306s1.writeByte(0);
        d306s1.writeShort(1); d306s1.write(new byte[] { 1, 0, 40, 0, 10, 5, 4 });
        d306s1.writeShort(0); d306s1.writeByte(0); d306s1.writeShort(0);
        d306s1.writeShort(0); d306s1.writeByte(0); d306s1.writeShort(0);
        d306s1.writeShort(0); writeStr(d306s1, "aceffect_band_22"); d306s1.write(new byte[13]);
        byte[] f306s1 = wrapFrame(306, b306s1.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306s1, 0, f306s1.length)) {
            BattleCaptureState.accept(e);
        }

        // 3. R3 self_battle_info (371) fluctuates: 500 -> peak 920/120 -> 500
        byte[] f302r3 = wrapFrame(302, buildMinimalSceneBody(4, 3, 28, null, 0, 0, null, 0, null));
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302r3, 0, f302r3.length)) BattleCaptureState.accept(e);
        for (int[] sample : new int[][] { { 500, 100 }, { 920, 120 }, { 500, 100 } }) {
            ByteArrayOutputStream b371 = new ByteArrayOutputStream();
            DataOutputStream d371 = new DataOutputStream(b371);
            d371.writeByte(3); d371.writeShort(0); d371.writeShort(1);
            d371.writeInt(201); d371.writeInt(sample[0]); d371.writeInt(sample[1]);
            byte[] f371 = wrapFrame(371, b371.toByteArray());
            for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f371, 0, f371.length)) BattleCaptureState.accept(e);
        }

        // 4. R4: down 328 refreshes Seat 1 position & bonds; then assist 367 + 313 deduplicated
        byte[] f302r4 = wrapFrame(302, buildMinimalSceneBody(5, 4, 28, null, 0, 0, "enemy_1006_shield_2", 0, null));
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302r4, 0, f302r4.length)) BattleCaptureState.accept(e);
        ByteArrayOutputStream b328 = new ByteArrayOutputStream();
        DataOutputStream d328 = new DataOutputStream(b328);
        d328.writeByte(1); d328.writeShort(2);
        d328.writeInt(101); d328.writeInt(196616); d328.writeByte(3); d328.writeByte(1);
        d328.writeInt(102); d328.writeInt(0); d328.writeByte(0); d328.writeByte(0);
        d328.writeShort(1); d328.write(new byte[] { 1, 0, 48, 0, 16, 5, 4 }); // egirShip base=48, temp=16, stacks=64, opCount=4
        byte[] f328 = wrapFrame(328, b328.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f328, 0, f328.length)) BattleCaptureState.accept(e);

        // 367 realtime kill of enemy 501 by Seat 1 golden Irene (inst 101)
        ByteArrayOutputStream b367 = new ByteArrayOutputStream();
        DataOutputStream d367 = new DataOutputStream(b367);
        d367.writeInt(501); d367.writeByte(0); d367.writeByte(1); d367.writeInt(101); d367.writeByte(1);
        byte[] f367 = wrapFrame(367, b367.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f367, 0, f367.length)) BattleCaptureState.accept(e);
        // 313 settlement: load real enemy_power.json 7-tuple formula (hp + atk*5 + def*3 + res*3)/factor so enemy_1045_hammer_2 -> 55833.33 >= 50000 without test bypass!
        String realEnemyPowerJson = new String(
            java.nio.file.Files.readAllBytes(java.nio.file.Paths.get("electron/prts_battle_core/enemy_power.json")),
            java.nio.charset.StandardCharsets.UTF_8
        );
        StrongholdEnemyCatalog.loadFromJson(realEnemyPowerJson);
        check(StrongholdEnemyCatalog.enemyPower("enemy_1045_hammer_2") >= 50000.0
            && StrongholdEnemyCatalog.enemyPower("enemy_10003_trwlpl") >= 50000.0
            && StrongholdEnemyCatalog.enemyPower("enemy_10122_uacann_2") >= 50000.0
            && StrongholdEnemyCatalog.enemyPower("enemy_1043_zomsbr") < 50000.0,
            "loadFromJson computes 7-tuple float32 unit_power matching Python wave_power.py");
        StrongholdEnemyCatalog.registerTrapForTest(750, "chess_item_3_01_e_a", "trap_1055_hammer", "维式重锤", "EQUIP");
        ByteArrayOutputStream b313 = new ByteArrayOutputStream();
        DataOutputStream d313 = new DataOutputStream(b313);
        d313.writeByte(4); d313.writeByte(0); d313.writeShort(0);
        d313.writeShort(4);
        d313.writeByte(1); d313.writeByte(2); writeStr(d313, "enemy_1006_shield_2"); d313.writeInt(501); d313.writeByte(0); d313.writeByte(1); d313.writeInt(101); d313.writeByte(1);
        d313.writeByte(1); d313.writeByte(2); writeStr(d313, "enemy_1006_shield_2"); d313.writeInt(502); d313.writeByte(0); d313.writeByte(0); d313.writeInt(0); d313.writeByte(0);
        d313.writeByte(1); d313.writeByte(1); writeStr(d313, "enemy_1045_hammer_2"); d313.writeInt(503); d313.writeByte(0); d313.writeByte(0); d313.writeInt(101); d313.writeByte(1);
        d313.writeByte(2); d313.writeByte(1); writeStr(d313, "enemy_1006_shield_2"); d313.writeInt(504); d313.writeByte(0); d313.writeByte(0); d313.writeInt(9001); d313.writeByte(2);
        byte[] f313 = wrapFrame(313, b313.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f313, 0, f313.length)) BattleCaptureState.accept(e);

        // 5. R7: Seat 2 triples Irene to golden (new inst=251) & peaks at 1450/160, then enters R14 Boss (no 371!)
        ByteArrayOutputStream b306r7 = new ByteArrayOutputStream();
        DataOutputStream d306r7 = new DataOutputStream(b306r7);
        d306r7.writeByte(2); d306r7.writeShort(28); d306r7.writeByte(7); d306r7.writeByte(5);
        d306r7.write(new byte[6]); d306r7.writeShort(0); d306r7.writeByte(2);
        d306r7.writeShort(2);
        d306r7.writeInt(251); d306r7.writeShort(1); d306r7.writeInt(9001); d306r7.writeShort(702); d306r7.write(new byte[3]); // golden Irene
        d306r7.writeInt(202); d306r7.writeShort(0); d306r7.writeShort(703); d306r7.write(new byte[3]);
        d306r7.writeShort(1); d306r7.writeInt(9001); d306r7.writeShort(750);
        d306r7.writeShort(0);
        d306r7.writeShort(2);
        d306r7.writeInt(251); d306r7.writeInt(196615); d306r7.writeByte(2); d306r7.writeByte(0);
        d306r7.writeInt(202); d306r7.writeInt(0); d306r7.writeByte(0); d306r7.writeByte(0);
        d306r7.writeShort(1); d306r7.write(new byte[] { 1, 0, 40, 0, 10, 5, 4 });
        d306r7.writeShort(0); d306r7.writeByte(0); d306r7.writeShort(0);
        d306r7.writeShort(0); d306r7.writeByte(0); d306r7.writeShort(0);
        d306r7.writeShort(0); writeStr(d306r7, "aceffect_band_90"); d306r7.write(new byte[13]);
        byte[] f306r7 = wrapFrame(306, b306r7.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f306r7, 0, f306r7.length)) BattleCaptureState.accept(e);
        ByteArrayOutputStream b371r7 = new ByteArrayOutputStream();
        DataOutputStream d371r7 = new DataOutputStream(b371r7);
        d371r7.writeByte(7); d371r7.writeShort(0); d371r7.writeShort(1);
        d371r7.writeInt(251); d371r7.writeInt(1450); d371r7.writeInt(160);
        byte[] f371r7 = wrapFrame(371, b371r7.toByteArray());
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_UP, f371r7, 0, f371r7.length)) BattleCaptureState.accept(e);

        byte[] f302r14 = wrapFrame(302, buildMinimalSceneBody(6, 14, 28, null, 0, 0, null, 500000, new int[] { 1000, 2000 }));
        for (StrongholdWireDecoder.Event e : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302r14, 0, f302r14.length)) BattleCaptureState.accept(e);

        org.json.JSONObject capture = new org.json.JSONObject(BattleCaptureState.json());
        java.lang.reflect.Method reportMethod = LanHostServer.class.getDeclaredMethod("report", org.json.JSONObject.class);
        reportMethod.setAccessible(true);
        org.json.JSONObject report = (org.json.JSONObject) reportMethod.invoke(null, capture);

        // Check Req 1: stage_id & squad & own-seat isolation
        check("act3autochess_m05".equals(capture.getString("stage_id")), "capture top-level stage_id");
        check("act3autochess_m05".equals(report.getString("stage_id"))
            && "act3autochess_m05".equals(report.getJSONObject("battle_config").getString("stage_id")), "LAN report stage_id");
        org.json.JSONObject s1Lu = report.getJSONObject("lineups").getJSONObject("1");
        org.json.JSONObject s2Lu = report.getJSONObject("lineups").getJSONObject("2");
        check(s1Lu.getInt("deployed_count") == 1 && s1Lu.getJSONArray("bench").length() == 1, "packed board moves pos=0 to bench on seat 1");
        check(s2Lu.getInt("deployed_count") == 1 && s2Lu.getJSONArray("bench").length() == 1, "packed board moves pos=0 to bench on seat 2");
        org.json.JSONObject s1Dep = s1Lu.getJSONArray("deployed").getJSONObject(0);
        org.json.JSONObject s2Dep = s2Lu.getJSONArray("deployed").getJSONObject(0);
        check(s1Dep.getInt("skill_index") == 1 && s1Dep.getInt("potential") == 6 && "uniequip_002_irene".equals(s1Dep.getString("uniequip_id")),
            "seat 1 own squad metadata applied");
        check(s2Dep.getInt("skill_index") == 3 && s2Dep.getInt("potential") == 1 && "uniequip_003_irene".equals(s2Dep.getString("uniequip_id")),
            "seat 2 own squad metadata isolated from seat 1");
        check("chess_char_5_03_b".equals(s2Dep.getString("chess_id")) && s2Dep.getInt("tier") == 5 && s2Dep.getBoolean("is_golden")
            && s2Dep.getJSONArray("equip_ids").getInt(0) == 9001 && s2Dep.getJSONArray("pos_meta").getInt(0) == 2,
            "boardLineups enriched with chess_id/tier/is_golden/equip_ids/pos_meta");
        check("苏苏洛·强制休整".equals(s2Lu.getString("strategist")) && s2Lu.getJSONArray("equips").length() == 1
            && s2Lu.getJSONArray("squad").length() == 2, "boardLineups includes strategist/equips/squad");

        // Check Req 3: persistent peaks in R14 + non-self seat exclusion
        check(s2Dep.getInt("peak_atk") == 1450 && s2Dep.getInt("peak_atk_speed") == 160 && s2Dep.getInt("peak_round") == 7,
            "self seat peak persists in R14 across golden upgrade");
        check(!s1Dep.has("peak_atk") && !s1Dep.has("peak_atk_speed") && !s1Dep.has("peak_round"),
            "non-self seat omits peak fields");
        org.json.JSONArray peaksArr = report.getJSONArray("self_operator_peaks");
        check(peaksArr.length() == 1 && peaksArr.getJSONObject(0).getInt("peak_atk") == 1450
            && peaksArr.getJSONObject(0).getJSONArray("series").length() == 2
            && peaksArr.getJSONObject(0).getJSONArray("series").getJSONArray(0).getInt(1) == 920,
            "self_operator_peaks tracks intra-round max and multi-round series");

        // Check Req 4: assist_kills_by_operator dedup & power>=50000 elite & equip/trap fallback & victim_seats
        org.json.JSONArray assistOps = report.getJSONObject("rounds").getJSONObject("4").getJSONArray("assist_kills_by_operator");
        check(assistOps.length() == 2, "R4 assist killers include operator + trap/equip fallback: " + assistOps);
        org.json.JSONObject aOp = assistOps.getJSONObject(0);
        check(aOp.getInt("seat") == 1 && "char_4009_irene".equals(aOp.getString("char_id")) && aOp.getBoolean("is_golden")
            && aOp.getInt("kills") == 2 && aOp.getInt("elite_kills") == 2
            && aOp.getJSONArray("victim_seats").length() == 1 && aOp.getJSONArray("victim_seats").getInt(0) == 2,
            "assist_kills_by_operator counts power>=50000 as elite_kills: " + aOp);
        org.json.JSONObject aTrap = assistOps.getJSONObject(1);
        check(aTrap.getInt("seat") == 2 && "trap_1055_hammer".equals(aTrap.getString("char_id"))
            && "维式重锤".equals(aTrap.getString("name")) && aTrap.getInt("kills") == 1 && aTrap.getInt("elite_kills") == 0
            && aTrap.getJSONArray("victim_seats").getInt(0) == 1,
            "assist_kills_by_operator preserves equip/trap assist kills with trap_id fallback: " + aTrap);

        // Check Req 5: active_bonds base_stacks/temp_stacks/stacks/count alignment
        org.json.JSONObject s1Bond = s1Lu.getJSONArray("active_bonds").getJSONObject(0);
        check("egirShip".equals(s1Bond.getString("bond_id")) && "阿戈尔".equals(s1Bond.getString("name"))
            && s1Bond.getBoolean("active") && s1Bond.getInt("count") == 4
            && s1Bond.getInt("base_stacks") == 48 && s1Bond.getInt("temp_stacks") == 16 && s1Bond.getInt("stacks") == 64,
            "LAN active_bonds aligned with Python: " + s1Bond);
        // Existing BondStatus.count stays 64 (stacks) for HUD compat while opCount=4
        BattleCaptureState.BondStatus rawBs = BattleCaptureState.getSeatBonds(1).get(0);
        check(rawBs.count == 64 && rawBs.opCount == 4 && rawBs.baseStacks == 48 && rawBs.tempStacks == 16 && rawBs.stacks == 64,
            "BondStatus preserves compat count while exposing opCount/baseStacks/tempStacks/stacks");

        // Check Req 6: round_lineups snapshots & 328 refresh
        org.json.JSONObject rl = report.getJSONObject("round_lineups");
        org.json.JSONObject rl3s2 = rl.getJSONObject("3").getJSONObject("2");
        check(rl3s2.getInt("shop_level") == 4
            && "艾丽妮".equals(rl3s2.getJSONArray("deployed").getJSONObject(0).getString("name"))
            && "维式重锤".equals(rl3s2.getJSONArray("deployed").getJSONObject(0).getJSONArray("equip_names").getString(0))
            && rl3s2.getJSONArray("bench").length() == 2,
            "R3 round_lineups captures equip_names and bench");
        org.json.JSONObject rl4s1 = rl.getJSONObject("4").getJSONObject("1");
        check(rl4s1.getJSONArray("deployed").getJSONObject(0).getInt("position") == 196616
            && rl4s1.getJSONArray("deployed").getJSONObject(0).getJSONArray("pos_meta").getInt(0) == 3
            && rl4s1.getJSONArray("active_bonds").getJSONObject(0).getInt("stacks") == 64,
            "R4 down 328 refreshes round_lineups position, pos_meta, and active_bonds");

        // Reset clears stage_id
        BattleCaptureState.resetMatch();
        check("".equals(new org.json.JSONObject(BattleCaptureState.json()).getString("stage_id")), "resetMatch clears stage_id");
    }

    private static void testDownstreamWindowAndResets() {
        StrongholdVpnService.TcpSession session = new StrongholdVpnService.TcpSession(null, null, 0, 0, false, 0);
        for (int i = 0; i < 23; i++) {
            session.track(new StrongholdVpnService.SentSegment(i * 1400, new byte[1400], false, 0));
        }
        check(session.inFlightBytes == 32200, "23 segments tracked");
        check(!StrongholdVpnService.canReadDownstream(32768, session.inFlightBytes), "568 bytes suppress read interest");
        check(StrongholdVpnService.canReadDownstream(65535, session.inFlightBytes), "full window permits read");
        session.removeHead();
        check(session.inFlightBytes == 30800 && StrongholdVpnService.canReadDownstream(32768, session.inFlightBytes),
            "ack restores read interest");
        session.track(new StrongholdVpnService.SentSegment(32200, null, true, 0));
        while (!session.unacked.isEmpty()) session.removeHead();
        check(session.inFlightBytes == 0, "all acknowledgements release payload bytes");
        session.track(new StrongholdVpnService.SentSegment(0, new byte[64], false, 0));
        session.clearUnacked();
        check(session.unacked.isEmpty() && session.inFlightBytes == 0, "close clears tracked payload");
        check(!StrongholdVpnService.canReadDownstream(0, 0), "zero window pauses reads");
        check(StrongholdVpnService.canReadDownstream(1, 0) && !StrongholdVpnService.canReadDownstream(1, 1),
            "one byte window reopens and stops when full");

        PacketCodec.ParsedPacket pkt = new PacketCodec.ParsedPacket();
        pkt.tcpSeq = -1;
        pkt.tcpAck = 7123;
        for (int flags : new int[]{PacketCodec.TCP_ACK | PacketCodec.TCP_PSH, PacketCodec.TCP_SYN, PacketCodec.TCP_FIN}) {
            pkt.tcpFlags = flags;
            pkt.payloadLength = flags == PacketCodec.TCP_SYN ? 0 : 8;
            byte[] bytes = PacketCodec.buildRstReplyForOrphanPacket(pkt);
            PacketCodec.ParsedPacket rst = new PacketCodec.ParsedPacket();
            check(PacketCodec.parse(bytes, bytes.length, rst), "parse reset reply");
            if ((flags & PacketCodec.TCP_ACK) != 0) {
                check(rst.tcpFlags == PacketCodec.TCP_RST && rst.tcpSeq == 7123 && rst.tcpAck == 0, "ACK reset");
            } else {
                check(rst.tcpFlags == (PacketCodec.TCP_RST | PacketCodec.TCP_ACK) && rst.tcpSeq == 0
                    && rst.tcpAck == pkt.payloadLength, "reset acknowledges data and SYN/FIN across wrap");
            }
        }
    }

    private static void testRealtimeFrames() throws Exception {
        BattleCaptureState.resetMatch();
        byte[] scene = buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 10000, new int[]{1999});
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, scene, 0, scene.length));
        check(BattleCaptureState.buildBossSnapshot().players.get(0).bossHpPct == 19, "19.99% stays below milestone");

        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(7); out.writeByte(2); out.writeShort(1);
        out.writeByte(3); out.writeShort(4);
        for (int p : new int[]{450, 998, 0, 2}) out.writeInt(p);
        byte[] up = bytes.toByteArray();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 341, up, 0, up.length));
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 341, up, 0, up.length));

        bytes.reset();
        out.writeInt(8); out.writeInt(100); out.writeShort(3);
        out.writeByte(8); out.writeShort(4);
        for (int p : new int[]{7000, 2, 7, 6}) out.writeInt(p);
        out.writeByte(9); out.writeShort(2); out.writeInt(35); out.writeInt(4);
        out.writeByte(20); out.writeShort(3); out.writeInt(2); out.writeInt(4); out.writeInt(450);
        byte[] down = bytes.toByteArray();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, down, 0, down.length));
        check(BattleCaptureState.buildBossSnapshot().bossHp == 7000, "authoritative live HP");
        check(BattleCaptureState.buildBossSnapshot().teamDamage == 3000, "team damage from live HP");

        org.json.JSONObject capture = new org.json.JSONObject(BattleCaptureState.json());
        java.lang.reflect.Method reportMethod = LanHostServer.class.getDeclaredMethod("report", org.json.JSONObject.class);
        reportMethod.setAccessible(true);
        org.json.JSONObject report = (org.json.JSONObject)reportMethod.invoke(null, capture);
        org.json.JSONObject row = report.getJSONObject("rounds").getJSONObject("14");
        check(row.getInt("boss_dealt_hp") == 3000 && row.getInt("boss_countdown_sec") == 35, "LAN HP and countdown");
        check(row.getJSONObject("boss_uplink").getInt("2") == 450 && row.getJSONObject("boss_group_coverage").getDouble("2") == 0.5,
            "replayed hits deduplicated and group receipts tracked");
        check(row.getJSONArray("boss_official").getJSONObject(0).getInt("identifier") == 4, "LAN official rank");
        check(StrongholdWireDecoder.decodeSafe(0, 369, new byte[]{0,0,0,1,2}, 0, 5) == null, "strict escape token");
        check(StrongholdWireDecoder.decodeSafe(1, 328, new byte[5], 0, 5) == null, "strict board seat");

        for (int phase : new int[]{3, 6}) {
            scene = buildMinimalSceneBody(phase, 15, 20, null, 0, 0, null, phase == 6 ? 20000 : -1, null);
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, scene, 0, scene.length));
            if (phase == 3) BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 341, up, 0, up.length));
        }
        org.json.JSONObject history = new org.json.JSONObject(BattleCaptureState.json()).getJSONObject("bossRounds");
        check(history.getJSONObject("14").getInt("boss_live_hp") == 7000, "retains old round");
        check(history.getJSONObject("15").getJSONObject("boss_uplink").length() == 0, "prep tail excluded");
    }

    private static void testGroupCoverageAndFixedAnchors() throws Exception {
        for (int id : new int[]{335, 337, 369}) {
            StrongholdWireDecoder decoder = new StrongholdWireDecoder();
            byte[] frame = wrapFrame(id, id == 335 ? new byte[]{0,0,0,1,0,0,0,2,0} : new byte[]{0,0,0,1,0});
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeInt(4096); out.writeInt(id); out.write(frame, 0, frame.length - 1);
            byte[] fragment = bytes.toByteArray();
            check(decoder.feed(0, fragment, 0, fragment.length).isEmpty(), "wait for real fragment " + id);
            check(decoder.feed(0, frame, frame.length - 1, 1).size() == 1, "recover fixed anchor " + id);
        }
        BattleCaptureState.resetMatch();
        byte[] sceneBody = buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 1000, null);
        StrongholdWireDecoder.Event scene = StrongholdWireDecoder.decodeMessage(1, 302, sceneBody, 0, sceneBody.length);
        scene.selfUid = 2;
        java.util.Map<Integer, List<Integer>> groups = new java.util.HashMap<>();
        groups.put(1, Arrays.asList(1, 3));
        groups.put(2, Arrays.asList(2, 4));
        scene.bossGroups.put(false, groups);
        BattleCaptureState.accept(scene);
        byte[] uplink = {0,0,0,7,2,0,0};
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 341, uplink, 0, uplink.length));
        for (int[] sample : new int[][]{{40, 500}, {100, 750}, {39, 0}}) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            DataOutputStream out = new DataOutputStream(bytes);
            out.writeInt(sample[0]); out.writeInt(100); out.writeShort(3);
            for (int group : new int[]{1, 2}) {
                out.writeByte(8); out.writeShort(3); out.writeInt(sample[1]); out.writeInt(group); out.writeInt(7);
            }
            out.writeByte(20); out.writeShort(3); out.writeInt(3); out.writeInt(40); out.writeInt(200);
            byte[] body = bytes.toByteArray();
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, body, 0, body.length));
            org.json.JSONObject row = new org.json.JSONObject(BattleCaptureState.json()).getJSONObject("bossRounds").getJSONObject("14");
            org.json.JSONObject coverage = row.getJSONObject("boss_group_coverage");
            check(coverage.getDouble("1") == 0 && coverage.getDouble("2") == (sample[0] == 40 ? 0.025 : 0.41), "local group and continuity");
            check(row.getInt("boss_live_hp") == (sample[0] == 40 ? 500 : 750), "healing and stale zero");
            check(row.getDouble("boss_duration") == (sample[0] == 40 ? 4 : 10), "step-based duration");
            check(!row.getJSONObject("boss_percent").has("3"), "official damage excluded from milestones");
            for (BattleCaptureState.BossPlayerRow player : BattleCaptureState.buildBossSnapshot().players)
                if (player.seat == 3) check(player.isLowerBound, "official-only player");
        }
    }

    private static byte[] buildStep348Body(int seq, int remainHp, int countdownSec, int op20Seat, int op20Ident, int op20Dmg) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        int opCount = 2 + (op20Dmg >= 0 ? 1 : 0);
        out.writeInt(seq);
        out.writeInt(100);
        out.writeShort(opCount);
        out.writeByte(8); out.writeShort(2); out.writeInt(remainHp); out.writeInt(1);
        out.writeByte(9); out.writeShort(2); out.writeInt(countdownSec); out.writeInt(0);
        if (op20Dmg >= 0) {
            out.writeByte(20); out.writeShort(3); out.writeInt(op20Seat); out.writeInt(op20Ident); out.writeInt(op20Dmg);
        }
        return bytes.toByteArray();
    }

    private static byte[] hits341(int seq, int[]... hits) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(seq); out.writeByte(2); out.writeShort(hits.length);
        for (int[] hit : hits) {
            out.writeByte(3); out.writeShort(hit.length);
            for (int p : hit) out.writeInt(p);
        }
        return wrapFrame(341, bytes.toByteArray());
    }

    private static void testBossHitAttribution() throws Exception {
        StrongholdEnemyCatalog.loadStrongholdCatalogJson(new String(Files.readAllBytes(
            Paths.get("electron/prts_battle_core/stronghold_catalog.json")), StandardCharsets.UTF_8));
        BattleCaptureState.resetMatch();
        BattleCaptureState.accept(singleFrame(1, buildPrep306(2, 14, new int[]{4, 6, 7}, new int[]{2, 1035, 301},
            new int[3][0], new int[]{1, 2, 3}, new int[]{4}, new int[]{313})));
        BattleCaptureState.accept(singleFrame(1, buildPrep306(3, 14, new int[]{4}, new int[]{2},
            new int[1][0], new int[]{1}, new int[0], new int[0])));
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 10000, null))));
        String empty = BattleCaptureState.jsonForLivePoll(1000);
        check(!new JSONObject(empty).getJSONObject("bossRounds").getJSONObject("14").has("boss_timeline"), "empty boss has no timeline");
        byte[] up = hits341(10, new int[]{100, 4, 1, 2}, new int[]{50, 4, 0, 2}, new int[]{60, 4, 1, 1},
            new int[]{40, 999999, 1, 2}, new int[]{20, 313, 2, 1}, new int[]{15, -1, 3, 2}, new int[]{60, 4, 2, 2},
            new int[]{20, 6, 1, 2}, new int[]{20, 7, 1, 2}, new int[]{0, 4, 1, 2}, new int[]{20000000, 4, 1, 2});
        BattleCaptureState.accept(singleFrame(0, up));
        String first = BattleCaptureState.jsonForLivePoll(1001);
        check(first != empty && first == BattleCaptureState.jsonForLivePoll(1002), "first hit invalidates cache immediately");
        BattleCaptureState.accept(singleFrame(0, up));
        BattleCaptureState.accept(singleFrame(0, hits341(11, new int[]{200, 4, 1, 2})));
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(11, 9000, 110, 3, 4, 1200))));
        JSONObject live = new JSONObject(BattleCaptureState.jsonForLivePoll(1003));
        JSONObject full = snapshot();
        check(live.getJSONObject("bossRounds").similar(full.getJSONObject("bossRounds"))
            && live.getJSONObject("boss").similar(full.getJSONObject("boss")), "poll and full export share boss data");
        java.lang.reflect.Method reportMethod = LanHostServer.class.getDeclaredMethod("report", JSONObject.class);
        reportMethod.setAccessible(true);
        JSONObject lan = ((JSONObject) reportMethod.invoke(null, live)).getJSONObject("rounds").getJSONObject("14");
        JSONObject r14 = full.getJSONObject("bossRounds").getJSONObject("14");
        JSONArray rows = r14.getJSONArray("boss_uplink_rows");
        check(rows.similar(lan.getJSONArray("boss_uplink_rows")) && r14.getJSONArray("boss_timeline").similar(lan.getJSONArray("boss_timeline")),
            "LAN preserves hits and timeline");
        check(rows.length() == 9 && r14.getJSONObject("boss_uplink").getInt("2") == 505
            && r14.getJSONObject("boss_uplink").getInt("1") == 80, "seat totals and per-source aggregates deduplicate together");
        JSONObject hit = rows.getJSONObject(0), official = r14.getJSONArray("boss_official").getJSONObject(0);
        check(hit.getInt("player") == 2 && hit.getInt("attacker") == 4 && hit.getInt("source") == 1 && hit.getInt("damage") == 300
            && "char_4047_pianst".equals(hit.getString("char_id")) && "车尔尼".equals(hit.getString("operator_name"))
            && !hit.has("identifier"), "uplink instance 4 maps to chess 2");
        check(official.getInt("identifier") == 4 && !official.has("attacker") && "黑键".equals(official.getString("operator_name")),
            "official identifier 4 is not a board instance");
        check(rows.getJSONObject(1).getInt("source") == 0 && rows.getJSONObject(1).getInt("damage") == 50, "separate sources");
        check(!rows.getJSONObject(2).has("char_id") && !rows.getJSONObject(2).has("operator_name")
            && rows.getJSONObject(2).getInt("attacker") == 4, "never guess from another seat or a raw chess identifier");
        check(rows.getJSONObject(3).getInt("attacker") == 999999 && rows.getJSONObject(3).getInt("source") == 1
            && !rows.getJSONObject(3).has("char_id"), "unresolved hit stays raw");
        check("维式重锤".equals(rows.getJSONObject(4).getString("operator_name"))
            && "维式重锤".equals(rows.getJSONObject(6).getString("operator_name")), "source 2 direct trap and equip-priority instance");
        check("__env__".equals(rows.getJSONObject(5).getString("char_id")), "environment damage");
        check("维什戴尔".equals(rows.getJSONObject(7).getString("operator_name")) && !rows.getJSONObject(8).has("char_id"),
            "numeric char fallback is allowed for mapped IDs, never for unresolved DIY slots");
        JSONArray players = live.getJSONObject("boss").getJSONArray("players");
        for (int i = 0; i < players.length(); i++) {
            JSONObject player = players.getJSONObject(i);
            check(player.getBoolean("isLowerBound") == (player.getInt("seat") == 3), "only the official-only seat is a lower bound");
        }
        JSONArray points = r14.getJSONArray("boss_timeline");
        check(points.length() == 2 && points.getJSONArray(0).getInt(1) == 385 && points.getJSONArray(1).getInt(1) == 1200,
            "same tick takes max of summed sources, not their sum");

        BattleCaptureState.accept(singleFrame(1, buildPrep306(2, 15, new int[]{4, 999999}, new int[]{4, 2},
            new int[2][0], new int[]{1, 2}, new int[0], new int[0])));
        BattleCaptureState.accept(singleFrame(0, hits341(12, new int[]{999, 4, 1, 2})));
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, buildMinimalSceneBody(6, 15, 20, null, 0, 0, null, 20000, null))));
        BattleCaptureState.accept(singleFrame(0, hits341(10, new int[]{100, 4, 1, 2})));
        JSONObject rounds = new JSONObject(BattleCaptureState.jsonForLivePoll(1004)).getJSONObject("bossRounds");
        check(rows.similar(rounds.getJSONObject("14").getJSONArray("boss_uplink_rows"))
            && points.similar(rounds.getJSONObject("14").getJSONArray("boss_timeline")), "R15 prep cannot relabel R14 or absorb tail hits");
        JSONObject r15 = rounds.getJSONObject("15");
        check(r15.getJSONArray("boss_uplink_rows").length() == 1
            && "黑键".equals(r15.getJSONArray("boss_uplink_rows").getJSONObject(0).getString("operator_name"))
            && r15.getJSONArray("boss_timeline").length() == 1 && r15.getJSONArray("boss_timeline").getJSONArray(0).getInt(1) == 100,
            "R15 independently reuses sequence and instance");
        BattleCaptureState.resetMatch();
        check(snapshot().getJSONObject("bossRounds").length() == 0, "reset clears active and archived hits");
    }

    private static void testBossTimelineLimit() throws Exception {
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 10000, null))));
        for (int i = 1; i <= 1801; i++) {
            BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(i, 10000 - i, 100, 1, 4, -1))));
        }
        JSONArray points = snapshot().getJSONObject("bossRounds").getJSONObject("14").getJSONArray("boss_timeline");
        check(points.length() <= 900 && points.getJSONArray(0).getDouble(0) == 0.1
            && points.getJSONArray(points.length() - 1).getInt(1) == 1801, "bounded timeline preserves first and latest samples");
        for (int i = 1; i < points.length(); i++) {
            JSONArray point = points.getJSONArray(i);
            check(point.getDouble(0) > points.getJSONArray(i - 1).getDouble(0)
                && point.getDouble(0) == point.getInt(1) / 10.0, "ordered compact samples");
        }
    }

    private static void testDefeatedBossZeroSeq() throws Exception {
        BattleCaptureState.resetMatch();
        byte[] settlement = buildSceneBody(7, 14, 20, null, 0, 0, null, 1000, new int[]{0}, false, 14);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302, settlement)), 1_800_000_000_000L);
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(0, 1000, 0, -1, 0, -1))),
                1_800_000_000_250L);
        JSONObject round = snapshot().getJSONObject("bossRounds").getJSONObject("14");
        JSONArray point = round.getJSONArray("boss_timeline").getJSONArray(0);
        check(round.getInt("boss_live_hp") == 0 && point.getInt(1) == 1000
                && point.getDouble(0) >= 0 && point.getDouble(0) < 10,
                "defeated R14 reconnect with seq=0 uses combat time, not Unix time: " + point);
    }

    private static void checkBossSeatOne(int damage, boolean lowerBound, String source) throws Exception {
        JSONObject player = new JSONObject(BattleCaptureState.jsonForLivePoll()).getJSONObject("boss")
                .getJSONArray("players").getJSONObject(0);
        check(player.getInt("seat") == 1 && player.getInt("damage") == damage
                && player.getBoolean("isLowerBound") == lowerBound && player.getInt("bossHpPct") == damage / 10,
                source + ": " + player);
    }

    private static void testMixedBossDamageSources() throws Exception {
        BattleCaptureState.resetMatch();
        byte[] zero = wrapFrame(302, buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 1000, new int[]{0}));
        BattleCaptureState.accept(singleFrame(1, zero));
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(1, 1000, 120, 1, 4, 0))));
        checkBossSeatOne(0, false, "zero official damage is not a lower bound");
        BattleCaptureState.accept(singleFrame(0, hits341(2, new int[]{100, 4, 1, 1})));
        checkBossSeatOne(100, false, "uplink");
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(2, 900, 119, 1, 4, 100))));
        checkBossSeatOne(100, false, "uplink wins a tie with official");
        BattleCaptureState.accept(singleFrame(1, wrapFrame(348, buildStep348Body(3, 600, 118, 1, 4, 400))));
        checkBossSeatOne(400, true, "official beats smaller uplink");
        StrongholdWireDecoder.Event serverZero = singleFrame(1, zero);
        check(serverZero.bossDamageBySeat.get(1) == 0, "302 decoded an explicit zero total");
        BattleCaptureState.accept(serverZero);
        checkBossSeatOne(400, true, "zero server total cannot erase official");
        BattleCaptureState.accept(singleFrame(1, wrapFrame(366, new byte[]{1, 0, 8, 0, 1, 0, 1, 'x', 0, 1, 0, 0, 0, 1})));
        checkBossSeatOne(500, true, "50% milestone beats both observed sources");
        BattleCaptureState.accept(singleFrame(1, wrapFrame(302,
                buildMinimalSceneBody(7, 14, 20, null, 0, 0, null, 1000, new int[]{350}))));
        checkBossSeatOne(350, false, "positive server settlement overrides both official and milestone");
    }

    private static void testBossCombatDurationExcludesPreSpawnAndPostKill() throws Exception {
        // 1. Normal boss fight: 8s pre-spawn intro (countdown 120 -> 112), first damage at seq=80,
        //    kill at seq=280, plus trailing post-kill settlement frames up to seq=315.
        BattleCaptureState.resetMatch();
        byte[] sceneBody = buildMinimalSceneBody(6, 14, 20, null, 0, 0, null, 10_000_000, null);
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, sceneBody, 0, sceneBody.length));
        for (int seq : new int[]{1, 20, 79}) {
            byte[] b = buildStep348Body(seq, 10_000_000, 120 - seq / 10, -1, 0, -1);
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, b, 0, b.length));
        }
        // Before first damage lands, elapsedSec is 0 and DPS is 0 (intro not counted)
        BattleCaptureState.BossSnapshot preSnap = BattleCaptureState.buildBossSnapshot();
        check(preSnap.elapsedSec == 0 && preSnap.teamDps == 0, "pre-spawn intro does not tick combat elapsedSec");

        // First hit at seq=80, kill at seq=280, trailing frames at seq=300 & 315
        for (int[] f : new int[][]{{80, 9_500_000, 112, 500_000}, {180, 5_000_000, 102, 5_000_000}, {280, 0, 92, 10_000_000}, {315, 0, 88, 10_000_000}}) {
            byte[] b = buildStep348Body(f[0], f[1], f[2], 1, 42, f[3]);
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, b, 0, b.length));
        }
        BattleCaptureState.BossSnapshot killSnap = BattleCaptureState.buildBossSnapshot();
        org.json.JSONObject r14 = new org.json.JSONObject(BattleCaptureState.json()).getJSONObject("bossRounds").getJSONObject("14");
        check(Math.abs(r14.getDouble("boss_duration") - 20.1) < 1e-6, "Android excludes 8s pre-spawn and 3.5s post-kill tail: " + r14.getDouble("boss_duration"));
        JSONArray points = r14.getJSONArray("boss_timeline");
        check(points.length() == 3 && points.getJSONArray(0).getDouble(0) == 0.1
            && points.getJSONArray(2).getDouble(0) == 20.1 && points.getJSONArray(2).getInt(1) == 10_000_000,
            "timeline shares the duration window and collapses post-kill frames");
        check(killSnap.elapsedSec == 20, "Android BossSnapshot elapsedSec matches 20s combat window: " + killSnap.elapsedSec);
        check(killSnap.teamDps == 500_000, "Android teamDps uses true 20s combat duration: " + killSnap.teamDps);

        // 2. Midstream join at seq=600 when boss already lost 60% HP -> must NOT subtract seq=600!
        BattleCaptureState.resetMatch();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, sceneBody, 0, sceneBody.length));
        byte[] mid1 = buildStep348Body(600, 4_000_000, 60, 1, 42, 6_000_000);
        byte[] mid2 = buildStep348Body(620, 0, 58, 1, 42, 10_000_000);
        byte[] midTail = buildStep348Body(650, 0, 55, 1, 42, 10_000_000);
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, mid1, 0, mid1.length));
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, mid2, 0, mid2.length));
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 348, midTail, 0, midTail.length));
        org.json.JSONObject midRow = new org.json.JSONObject(BattleCaptureState.json()).getJSONObject("bossRounds").getJSONObject("14");
        check(Math.abs(midRow.getDouble("boss_duration") - 62.0) < 1e-6, "Midstream join freezes at kill seq=620 without subtracting join seq: " + midRow.getDouble("boss_duration"));
    }

    private static void testRealtimeBoardAndEscapes() throws Exception {
        BattleCaptureState.resetMatch();
        byte[] body = buildMinimalSceneBody(4, 3, 20, null, 0, 0, null, -1, null);
        StrongholdWireDecoder.Event scene = StrongholdWireDecoder.decodeMessage(1, 302, body, 0, body.length);
        scene.selfUid = 1;
        StrongholdEnemyCatalog.loadStrongholdCatalogJson("{\"chess_by_id\":{\"501\":{\"char_id\":\"char_fixture\",\"name\":\"fixture\",\"chess_id\":\"chess_fixture\"}}}");
        scene.pieceIds.put(1, java.util.Collections.singletonMap(99, 501));
        BattleCaptureState.accept(scene);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeByte(1); out.writeShort(1); out.writeInt(99); out.writeInt(2); out.writeShort(0);
        out.writeShort(1); out.write(new byte[]{1,0,2,0,1,1,4});
        body = bytes.toByteArray();
        StrongholdWireDecoder.Event board = StrongholdWireDecoder.decodeMessage(1, 328, body, 0, body.length);
        BattleCaptureState.accept(board);
        check(board.rawBonds.equals(Arrays.asList("01000200010104")), "exact seven-byte bonds");
        check(BattleCaptureState.getSeatBonds(1).get(0).count == 3, "temporary stacks included");
        bytes.reset();
        out.writeShort(1); out.write(new byte[]{1,0,1,5,0,20,4,3,2,1}); out.writeInt(0);
        body = bytes.toByteArray();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 310, body, 0, body.length));
        byte[] kill = {0,0,0,42,0,0,0,99,1};
        byte[] escape = {0,0,0,43,0};
        for (int i = 0; i < 2; i++) {
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 337, escape, 0, escape.length));
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 335, kill, 0, kill.length));
        }
        check(BattleCaptureState.buildLeakSnapshot(3).totalLeaks == 1, "self escape deduplicated before settlement");
        bytes.reset();
        out.writeByte(3); out.writeShort(1); out.writeInt(99); out.write(new byte[]{75,50,10});
        out.writeShort(1); out.writeInt(99); out.writeInt(500); out.writeInt(125);
        body = bytes.toByteArray();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 371, body, 0, body.length));
        org.json.JSONObject capture = new org.json.JSONObject(BattleCaptureState.json());
        org.json.JSONObject unit = capture.getJSONObject("lineups").getJSONObject("1").getJSONArray("deployed").getJSONObject(0);
        check(unit.getInt("position") == 2 && unit.getInt("hp_pct") == 75 && unit.getInt("final_atk") == 500, "live position and battle status");
        check(capture.getJSONObject("streaks").getInt("1") == 3 && capture.getJSONObject("shopLevels").getInt("1") == 5, "runtime official fields");
        bytes.reset();
        out.writeByte(3); out.writeByte(0); out.writeShort(0); out.writeShort(0);
        out.writeShort(1); out.write(kill); out.writeShort(0);
        body = bytes.toByteArray();
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(0, 311, body, 0, body.length));
        check(BattleCaptureState.buildLeakSnapshot(3).totalLeaks == 0, "311 replaces real-time observations");
        capture = new org.json.JSONObject(BattleCaptureState.json());
        check(capture.getJSONArray("rounds").getJSONObject(0).getJSONArray("self_kills_by_operator").getJSONObject(0).getInt("kills") == 1,
            "311 and 335 attribute the same enemy once");
        body = new byte[]{1,0,0,0,0};
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 328, body, 0, body.length));
        capture = new org.json.JSONObject(BattleCaptureState.json());
        check(BattleCaptureState.getSeatBonds(1).isEmpty() && capture.getJSONObject("lineups").getJSONObject("1").getInt("deployed_count") == 0,
            "empty board clears bonds and moves unit to bench");
    }

    private static void testBossMilestonesAndSceneBonds() throws Exception {
        BattleCaptureState.resetMatch();
        byte[] body = buildSceneBody(6, 14, 20, null, 0, 0, "enemy", 1000, new int[]{0,0,0,0}, true, 0);
        StrongholdWireDecoder.Event scene = StrongholdWireDecoder.decodeMessage(1, 302, body, 0, body.length);
        BattleCaptureState.accept(scene);
        for (int s = 1; s <= 4; s++) {
            check(scene.wireBondsBySeat.get(s).get(0).stacks == s && BattleCaptureState.getSeatBonds(s).get(0).count == s,
                "302 deployment updates seat " + s);
        }
        for (int code : new int[]{1, 1, 2}) {
            byte[] milestone = {2, 0, (byte)code, 0, 2, 0, 1, 'x', 0, 1, 'y', 0, 1, 0, 0, 0, 12};
            StrongholdWireDecoder.Event ev = StrongholdWireDecoder.decodeMessage(1, 366, milestone, 0, milestone.length);
            check("broadcast_milestone".equals(ev.kind) && ev.milestoneCode == code && ev.seat == 2,
                "366 broadcast code and seat");
            BattleCaptureState.accept(ev);
        }
        org.json.JSONArray milestones = new org.json.JSONObject(BattleCaptureState.json()).getJSONArray("broadcast_milestones");
        check(milestones.length() == 2, "duplicate broadcasts are ignored");
        for (int i = 0; i < milestones.length(); i++) {
            org.json.JSONObject row = milestones.getJSONObject(i);
            check(row.getInt("code") == i + 1 && row.getInt("seat") == 2 && row.getInt("round") == 14
                && row.getJSONArray("args").toString().equals("[\"x\",\"y\"]"), "broadcast snapshot");
        }
        int[] codes = {7,8,7,9}, expected = {200,500,500,800};
        for (int i = 0; i < codes.length; i++) {
            byte[] ratio = {1, 0, (byte)codes[i], 0, 1, 0, 1, 'x', 0, 1, 0, 0, 0, 1};
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 366, ratio, 0, ratio.length));
            BattleCaptureState.BossSnapshot snapshot = BattleCaptureState.buildBossSnapshot();
            check(snapshot.teamDamage == expected[i] && snapshot.bossHp == 1000 - expected[i], "366 cumulative floor " + i);
        }
        body = buildSceneBody(7, 14, 20, null, 0, 0, null, 1000, new int[]{910}, false, 14);
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, body, 0, body.length));
        BattleCaptureState.BossSnapshot dead = BattleCaptureState.buildBossSnapshot();
        check(dead.bossHp == 0 && dead.hpPct == 0 && dead.teamDamage == 1000 && dead.players.get(0).damage == 910,
            "defeat confirms full team damage and preserves attributed settlement damage");
        org.json.JSONObject capture = new org.json.JSONObject(BattleCaptureState.json());
        java.lang.reflect.Method reportMethod = LanHostServer.class.getDeclaredMethod("report", org.json.JSONObject.class);
        reportMethod.setAccessible(true);
        org.json.JSONObject report = (org.json.JSONObject)reportMethod.invoke(null, capture);
        check(report.getJSONArray("defeated_boss_rounds").getInt(0) == 14, "LAN defeated rounds");
        check(report.has("shop_levels") && report.has("streaks"), "LAN player status fields");
        body = buildSceneBody(6, 15, 20, null, 0, 0, null, 2000, new int[]{0}, false, 14);
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, body, 0, body.length));
        BattleCaptureState.BossSnapshot hidden = BattleCaptureState.buildBossSnapshot();
        check(hidden.bossHp == 2000 && hidden.teamDamage == 0, "new hidden boss ignores prior defeat and floors");
        body = buildSceneBody(7, 15, 20, null, 0, 0, null, 2000, null, false, 15);
        BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(1, 302, body, 0, body.length));
        check(BattleCaptureState.buildBossSnapshot().hpPct == 0, "hidden boss defeat");
    }

    private static int bondCount(List<BattleCaptureState.BondStatus> list, String name) {
        for (BattleCaptureState.BondStatus bs : list) {
            if (name.equals(bs.name)) return bs.count;
        }
        return 0;
    }

    private static boolean isActiveBond(List<BattleCaptureState.BondStatus> list, String name, int expectedCount) {
        for (BattleCaptureState.BondStatus bs : list) {
            if (name.equals(bs.name)) return bs.active && bs.count == expectedCount;
        }
        return false;
    }

    private static void testHiddenBossAndFullNickname() throws Exception {
        StrongholdEnemyCatalog.registerForTest("enemy_1521_dslily", "盐风主教昆图斯");
        StrongholdEnemyCatalog.registerForTest("enemy_9037_aceel_2", "假想敌：鳝");
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder decoder = new StrongholdWireDecoder();

        ByteArrayOutputStream b300 = new ByteArrayOutputStream();
        DataOutputStream d300 = new DataOutputStream(b300);
        writeStr(d300, "mode_multi_abyss");
        writeStr(d300, "act3autochess_m05");
        writeStr(d300, "boss_4");
        writeStr(d300, "boss_16");
        d300.writeInt(778899);
        d300.writeByte(2);
        d300.writeShort(0);
        d300.writeShort(2);
        writeStr(d300, "acc1"); d300.writeByte(1); d300.writeShort(0);
        writeStr(d300, ""); writeStr(d300, "商心难叙离别慈");
        for (int k = 0; k < 5; k++) writeStr(d300, "");
        d300.write(new byte[5]); writeStr(d300, ""); d300.writeByte(0); writeStr(d300, ""); d300.writeShort(0);
        writeStr(d300, "acc2"); d300.writeByte(2); d300.writeShort(0);
        writeStr(d300, ""); writeStr(d300, "乌尔比福的安水");
        for (int k = 0; k < 5; k++) writeStr(d300, "");
        d300.write(new byte[5]); writeStr(d300, ""); d300.writeByte(0); writeStr(d300, ""); d300.writeShort(0);
        d300.write(buildMinimalSceneBody(3, 1, 21, null, 0, 0, null, 0, null));
        d300.writeShort(0);
        byte[] f300 = wrapFrame(300, b300.toByteArray());
        for (StrongholdWireDecoder.Event ev : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f300, 0, f300.length)) {
            BattleCaptureState.accept(ev, 1000L);
        }

        // R14 main boss should resolve boss_4 -> 盐风主教昆图斯 and preserve full 7-char nicknames
        byte[] f302r14 = wrapFrame(302, buildMinimalSceneBody(6, 14, 21, null, 0, 0, null, 26285550, new int[] { 100000, 200000 }));
        for (StrongholdWireDecoder.Event ev : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302r14, 0, f302r14.length)) {
            BattleCaptureState.accept(ev, 2000L);
        }
        BattleCaptureState.BossSnapshot r14Boss = BattleCaptureState.buildBossSnapshot();
        check("enemy_1521_dslily".equals(r14Boss.bossEnemyId), "R14 boss enemyId should be boss_4");
        check("盐风主教昆图斯".equals(r14Boss.bossName), "R14 boss name should be 盐风主教昆图斯");
        BattleCaptureState.LeakSnapshot leak = BattleCaptureState.buildLeakSnapshot(0);
        check("商心难叙离别慈".equals(leak.seats.get(0).name), "Full 7-char nickname preserved for seat 1");
        check("乌尔比福的安水".equals(leak.seats.get(1).name), "Full 7-char nickname preserved for seat 2");

        // R15 hidden boss must switch to hidden_boss_id (boss_16 -> enemy_9037_aceel_2 / 假想敌：鳝)
        byte[] f302r15 = wrapFrame(302, buildMinimalSceneBody(6, 15, 21, null, 0, 0, null, 32869468, new int[] { 300000, 500000 }));
        for (StrongholdWireDecoder.Event ev : decoder.feed(StrongholdWireDecoder.DIR_DOWN, f302r15, 0, f302r15.length)) {
            BattleCaptureState.accept(ev, 3000L);
        }
        BattleCaptureState.BossSnapshot r15Boss = BattleCaptureState.buildBossSnapshot();
        check("enemy_9037_aceel_2".equals(r15Boss.bossEnemyId), "R15 hidden boss enemyId should switch to boss_16");
        check("假想敌：鳝".equals(r15Boss.bossName), "R15 hidden boss name should switch to 假想敌：鳝");
    }

    private static byte[] buildSceneWithHpCosts(int state, int round, int[][] hpCosts) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        out.writeByte(0);
        out.writeByte(state);
        out.writeByte(round);
        out.writeLong(234567L);
        // runtime: 2 seats
        out.writeShort(2);
        for (int s = 1; s <= 2; s++) {
            out.writeByte(s);
            out.writeByte(0); out.writeByte(1); out.writeByte(1);
            out.writeShort(18);
            out.writeByte(2); out.writeByte(0); out.writeByte(0); out.writeByte(0);
            out.writeInt(0);
        }
        out.writeShort(0); // spawnPreviews
        out.writeShort(0); // sp_prep
        out.writeShort(0); // preparations
        out.writeShort(0); // boss_rounds
        out.writeShort(0); // spawn_groups
        out.writeShort(0); // escaped_enemies (empty: assist skipped!)
        out.writeShort(0); // boss_hp
        // last_hp_cost: list(B + h)
        out.writeShort(hpCosts.length);
        for (int[] row : hpCosts) {
            out.writeByte(row[0]);
            out.writeShort(row[1]);
        }
        out.writeShort(0); // boss_records
        out.writeShort(0); // global_effects
        return wrapFrame(302, baos.toByteArray());
    }

    static byte[] buildSelfFinish311(int round, int[] escapedIds, int[] tokenIds) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        out.writeByte(round);
        out.writeBoolean(false);
        out.writeShort(escapedIds.length);
        for (int id : escapedIds) out.writeInt(id);
        out.writeShort(tokenIds.length);
        for (int id : tokenIds) out.writeInt(id);
        out.writeShort(0); // kills
        out.writeShort(0); // charStatus
        return wrapFrame(311, baos.toByteArray());
    }

    private static void testLocalLeakSettlementPrecedence() throws Exception {
        for (boolean localFirst : new boolean[] {true, false}) {
            BattleCaptureState.resetMatch();
            StrongholdWireDecoder.Event start = singleFrame(1, buildSceneWithHpCosts(4, 4, new int[0][]));
            start.selfUid = 1;
            BattleCaptureState.accept(start);
            StrongholdWireDecoder.Event held = singleFrame(0, buildSelfFinish311(4, new int[0], new int[0]));
            check(!BattleCaptureState.buildLeakSnapshot(4).seats.get(0).leakKnown, "unsettled lane is unknown");
            if (localFirst) {
                BattleCaptureState.accept(held);
                org.json.JSONArray seats = snapshot().getJSONArray("rounds").getJSONObject(0).getJSONArray("seats");
                check(seats.getJSONObject(0).getBoolean("leakKnown") && seats.getJSONObject(0).getBoolean("escapeKnown"),
                    "explicit zero supplies both leak and net for this seat");
                check(!seats.getJSONObject(1).getBoolean("leakKnown") && !seats.getJSONObject(1).getBoolean("assistKnown"),
                    "one seat cannot confirm a teammate's missing totals");
            }
            BattleCaptureState.accept(singleFrame(1, wrapFrame(302,
                buildMinimalSceneBody(5, 4, 18, null, 0, 0, "enemy_1006_shield_2", -1, null))));
            check(BattleCaptureState.buildLeakSnapshot(4).totalLeaks == (localFirst ? 0 : 2),
                "302 may supply a missing result but cannot override a local zero");
            check(BattleCaptureState.buildLeakSnapshot(4).totalEscaped == 0, "pending help is not a confirmed escape");
            StrongholdWireDecoder.Event help = new StrongholdWireDecoder.Event("help_finish");
            help.round = 4;
            help.helpKills.add(new StrongholdWireDecoder.HelpKill(100, false, 3, 1, "enemy_1006_shield_2"));
            help.escapedEnemies.add(new StrongholdWireDecoder.EscapedEnemy(1, 101, false, "enemy_1006_shield_2", false));
            help.helpKills.add(new StrongholdWireDecoder.HelpKill(102, false, 3, 2, "enemy_1005_yokai_2"));
            help.escapedEnemies.add(new StrongholdWireDecoder.EscapedEnemy(2, 103, false, "enemy_1005_yokai_2", false));
            BattleCaptureState.accept(help);
            if (!localFirst) BattleCaptureState.accept(held);
            for (int round : new int[] {4, 0}) {
                BattleCaptureState.LeakSnapshot snap = BattleCaptureState.buildLeakSnapshot(round);
                BattleCaptureState.SeatLeakRow own = snap.seats.get(0), other = snap.seats.get(1);
                check(own.leaked == 0 && own.escaped == 0 && own.covered == 0, "311 zero wins in either order");
                check(other.leaked == 2 && other.escaped == 1 && other.covered == 1 && snap.totalAssisted == 2,
                    "313 preserves teammate leak, net escape and both assist credits");
                check(snap.enemies.size() == 1 && snap.enemies.get(0).count == 2
                    && "enemy_1005_yokai_2".equals(snap.enemies.get(0).enemyId), "only supported leak kinds remain");
            }
            org.json.JSONObject json = snapshot();
            check(json.getJSONArray("rounds").getJSONObject(0).getInt("totalLeaks") == 2
                && json.getJSONObject("leak").getInt("cumEscaped") == 1, "round and cumulative JSON agree");
        }

        BattleCaptureState.resetMatch();
        BattleCaptureState.accept(singleFrame(1, buildSceneWithHpCosts(3, 5, new int[][] {{1, 8}})));
        check(BattleCaptureState.buildLeakSnapshot(4).totalLeaks == 0, "HP cost without a skipped transition proves no leak count");

        BattleCaptureState.resetMatch();
        BattleCaptureState.accept(singleFrame(1, buildSceneWithHpCosts(4, 4, new int[0][])));
        BattleCaptureState.accept(singleFrame(0, buildSelfFinish311(4, new int[0], new int[0])));
        BattleCaptureState.accept(singleFrame(1, buildSceneWithHpCosts(3, 5, new int[][] {{1, 6}, {2, 8}})));
        BattleCaptureState.accept(singleFrame(0, wrapFrame(341, new byte[] {0, 0, 0, 1, 2, 0, 0})));
        BattleCaptureState.LeakSnapshot skipped = BattleCaptureState.buildLeakSnapshot(4);
        check(skipped.seats.get(1).isSelf && skipped.seats.get(1).leaked == 0 && skipped.seats.get(1).escaped == 0
            && skipped.seats.get(0).leaked == 6, "late self identity removes only the local HP estimate");

        BattleCaptureState.accept(singleFrame(1, buildSceneWithHpCosts(4, 5, new int[0][])));
        BattleCaptureState.accept(singleFrame(0, wrapFrame(337, new byte[] {0, 0, 0, 7, 0})));
        BattleCaptureState.accept(singleFrame(0, buildSelfFinish311(5, new int[] {7}, new int[] {7})));
        BattleCaptureState.accept(singleFrame(1, buildSceneWithHpCosts(3, 6, new int[][] {{2, 9}})));
        check(BattleCaptureState.buildLeakSnapshot(5).seats.get(1).leaked == 2
            && BattleCaptureState.buildLeakSnapshot(0).totalEscaped == 8, "311 supplements 337, keeps tokens and supersedes HP estimates");
    }

    private static void testDuoSkippedAssistLastHpCostAndMidMatchSelfSeat() throws Exception {
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder dec = new StrongholdWireDecoder();

        // 1. Mid-match join WITHOUT frame 300: broadcast frame 306 for seat 1 (teammate) MUST NOT steal selfSeat!
        byte[] f306Seat1 = buildPrep306(1, 4, new int[0], new int[0], new int[0][], new int[0], new int[0], new int[0]);
        for (StrongholdWireDecoder.Event ev : dec.feed(StrongholdWireDecoder.DIR_DOWN, f306Seat1, 0, f306Seat1.length)) {
            BattleCaptureState.accept(ev, 1000L);
        }
        BattleCaptureState.TelemetrySnapshot snapBeforeId = BattleCaptureState.buildTelemetrySnapshot();
        check(snapBeforeId.selfSeat == 0, "Frame 306 for teammate seat 1 must not lock selfSeat=1");
        check(!snapBeforeId.cumulativeLeak.seats.get(0).isSelf, "Seat 1 must not be falsely flagged as isSelf when selfSeat=0");

        // 2. Round 4 self phase -> local player (actually 2P) sends self_finish(11 leaks) BEFORE selfSeat is confirmed
        byte[] f302Self = buildSceneWithHpCosts(4, 4, new int[0][]);
        for (StrongholdWireDecoder.Event ev : dec.feed(StrongholdWireDecoder.DIR_DOWN, f302Self, 0, f302Self.length)) {
            BattleCaptureState.accept(ev, 2000L);
        }
        int[] elevenIds = new int[] { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 };
        byte[] f311 = buildSelfFinish311(4, elevenIds, new int[0]);
        for (StrongholdWireDecoder.Event ev : dec.feed(StrongholdWireDecoder.DIR_UP, f311, 0, f311.length)) {
            BattleCaptureState.accept(ev, 2500L);
        }
        BattleCaptureState.LeakSnapshot midSnap = BattleCaptureState.buildLeakSnapshot(4);
        check(midSnap.seats.get(0).leaked == 0, "Pending self_finish must NOT be dumped onto seat 1 while selfSeat=0");

        // 3. Round 5 prep arrives directly (assist skipped!) carrying last_hp_cost: seat 1 lost 12 HP (capped to 10 est), seat 2 lost 7 HP
        byte[] f302R5Prep = buildSceneWithHpCosts(3, 5, new int[][] { { 1, 12 }, { 2, 7 } });
        for (StrongholdWireDecoder.Event ev : dec.feed(StrongholdWireDecoder.DIR_DOWN, f302R5Prep, 0, f302R5Prep.length)) {
            BattleCaptureState.accept(ev, 3000L);
        }
        // Teammate seat 1 must now show leaked=10, escaped=10 (matching PC Math.min(cost, 10))
        BattleCaptureState.LeakSnapshot r4AfterCost = BattleCaptureState.buildLeakSnapshot(4);
        check(r4AfterCost.seats.get(0).leaked == 10 && r4AfterCost.seats.get(0).escaped == 10,
            "Skipped-assist last_hp_cost must attribute teammate seat 1 leak/escape (capped at 10)");

        // 4. Authoritative uplink frame 341 identifies local player as seat 2 -> pending 11 leaks flush to seat 2 (exact 11, not 7)
        ByteArrayOutputStream b341 = new ByteArrayOutputStream();
        DataOutputStream d341 = new DataOutputStream(b341);
        d341.writeInt(10); // seq
        d341.writeByte(2); // uid = 2P
        d341.writeShort(0); // actions
        byte[] f341 = wrapFrame(341, b341.toByteArray());
        for (StrongholdWireDecoder.Event ev : dec.feed(StrongholdWireDecoder.DIR_UP, f341, 0, f341.length)) {
            BattleCaptureState.accept(ev, 3500L);
        }
        BattleCaptureState.TelemetrySnapshot snapAfterId = BattleCaptureState.buildTelemetrySnapshot();
        check(snapAfterId.selfSeat == 2, "Uplink frame 341 must identify selfSeat=2");
        check(!snapAfterId.cumulativeLeak.seats.get(0).isSelf && snapAfterId.cumulativeLeak.seats.get(1).isSelf,
            "Seat 2 must be flagged isSelf=true while Seat 1 is false");
        BattleCaptureState.LeakSnapshot r4Final = BattleCaptureState.buildLeakSnapshot(4);
        check(r4Final.seats.get(0).leaked == 10 && r4Final.seats.get(0).escaped == 10, "Seat 1 retains teammate last_hp_cost leak=10");
        check(r4Final.seats.get(1).leaked == 11 && r4Final.seats.get(1).escaped == 11, "Seat 2 flushes exact pending self_finish=11");

        // JSON rounds payload must also expose hp_costs and skipped_hp_costs
        org.json.JSONObject jsonSnap = snapshot();
        org.json.JSONArray roundsJson = jsonSnap.getJSONArray("rounds");
        boolean foundCost = false;
        for (int i = 0; i < roundsJson.length(); i++) {
            org.json.JSONObject rObj = roundsJson.getJSONObject(i);
            if (rObj.getInt("round") == 4) {
                foundCost = rObj.getJSONObject("hp_costs").getInt("1") == 12
                    && rObj.getJSONObject("skipped_hp_costs").getInt("1") == 12;
            }
        }
        check(foundCost, "Android JSON rounds must include hp_costs and skipped_hp_costs for skipped assist");

        // 5. Also verify frame 354 (shop_purchase_result) identifies selfSeat=2 while frame 306 does not
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder dec2 = new StrongholdWireDecoder();
        byte[] rawPrep2 = buildPrep306(2, 2, new int[0], new int[0], new int[0][], new int[0], new int[0], new int[0]);
        ByteArrayOutputStream b354 = new ByteArrayOutputStream();
        b354.write(new byte[] { 0, 0, 0, 0, 0, 0, 1 });
        b354.write(rawPrep2, 8, rawPrep2.length - 8);
        byte[] f354 = wrapFrame(354, b354.toByteArray());
        for (StrongholdWireDecoder.Event ev : dec2.feed(StrongholdWireDecoder.DIR_DOWN, f354, 0, f354.length)) {
            BattleCaptureState.accept(ev, 4000L);
        }
        check(BattleCaptureState.buildTelemetrySnapshot().selfSeat == 2, "Frame 354 shop_purchase_result must identify selfSeat=2");
    }

    private static int countActive(List<BattleCaptureState.BondStatus> list) {
        int c = 0;
        for (BattleCaptureState.BondStatus bs : list) {
            if (bs.active) c++;
        }
        return c;
    }

    private static byte[] buildPrep306(
        int seat, int round,
        int[] instIds, int[] chessIdents, int[][] attachedEquips, int[] positions,
        int[] equipInsts, int[] equipIdents, int... shelf
    ) throws Exception {
        return buildPrep306("", seat, round, instIds, chessIdents, attachedEquips, positions, equipInsts, equipIdents, shelf);
    }

    static byte[] buildPrep306(
        String skillId, int seat, int round,
        int[] instIds, int[] chessIdents, int[][] attachedEquips, int[] positions,
        int[] equipInsts, int[] equipIdents, int... shelf
    ) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(baos);
        out.writeByte(seat);
        out.writeShort(28);
        out.writeByte(round);
        out.writeByte(4);
        out.write(new byte[6]);
        out.writeShort(shelf.length);
        for (int i = 0; i < shelf.length; i++) {
            out.writeByte(i); out.writeByte(2); out.writeShort(shelf[i]); out.writeByte(0);
        }
        out.writeByte(1);
        out.writeShort(instIds.length);
        for (int i = 0; i < instIds.length; i++) {
            out.writeInt(instIds[i]);
            int[] eqs = attachedEquips[i];
            out.writeShort(eqs.length);
            for (int eq : eqs) out.writeInt(eq);
            out.writeShort(chessIdents[i]);
            out.write(new byte[3]);
        }
        out.writeShort(equipInsts.length);
        for (int i = 0; i < equipInsts.length; i++) {
            out.writeInt(equipInsts[i]);
            out.writeShort(equipIdents[i]);
        }
        out.writeShort(0); // traps
        out.writeShort(positions.length);
        for (int i = 0; i < positions.length; i++) {
            out.writeInt(instIds[i]);
            out.writeInt(positions[i]);
            out.writeShort(0);
        }
        out.writeShort(0); // bonds
        out.writeShort(0); out.writeByte(0);
        out.writeShort(0);
        out.writeShort(0); out.writeByte(0); out.writeShort(0);
        out.writeShort(0); writeStr(out, skillId); out.write(new byte[13]);
        return wrapFrame(306, baos.toByteArray());
    }
}
