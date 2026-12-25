package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.json.JSONObject;

public final class StrongholdEnemyCatalogTest {
    private static final String CATALOG = "stronghold_catalog.json";
    private static final String POWER = "enemy_power.json";
    private static final String FLYING = "flying_enemies.json";
    private static final String REFERENCE = "operator_reference.json";
    private static final List<String> files = Arrays.asList(CATALOG, POWER, FLYING, REFERENCE);
    private static final List<String> reads = new ArrayList<>();
    private static int checks;

    private static void check(boolean ok, String message) {
        checks++;
        if (!ok) throw new AssertionError(message);
    }

    private static Path asset(String name) {
        switch (name) {
            case CATALOG: case POWER: return Paths.get("electron/prts_battle_core", name);
            case FLYING: return Paths.get("src/shared/flyingEnemies.json");
            case REFERENCE: return Paths.get("src/data/operatorReference.json");
            default: throw new AssertionError("Expected APK root asset: " + name);
        }
    }

    private static void load(File slot) {
        reads.clear();
        StrongholdEnemyCatalog.ensureLoaded(slot, name -> {
            reads.add(name);
            return Files.newInputStream(asset(name));
        });
    }

    private static void write(File slot, String name, String contents) throws Exception {
        Path dir = Files.createDirectories(slot.toPath().resolve("catalog"));
        Files.write(dir.resolve(name), contents.getBytes(StandardCharsets.UTF_8));
    }

    private static void writeSlot(File slot) throws Exception {
        JSONObject catalog = new JSONObject(new String(Files.readAllBytes(asset(CATALOG)), StandardCharsets.UTF_8));
        catalog.getJSONObject("strategists").put("band_sarkazb", "热更覆盖").put("band_new", "新策略家·新技能");
        catalog.getJSONObject("chess_by_id").put("901", new JSONObject().put("chess_id", "chess_char_5_900_a")
            .put("char_id", "char_9900_custom").put("name", "测试棋子").put("upgrade_num", 2));
        catalog.getJSONObject("operators").put("char_9900_custom", "测试棋子");
        catalog.getJSONObject("trap_by_id").put("902", new JSONObject().put("trap_id", "trap_custom").put("name", "测试装置"));
        write(slot, CATALOG, catalog.toString());
        write(slot, POWER, "{\"enemies\":{\"enemy_hot\":[\"热更敌人\",400,20,10,5,1,0]},\"tokens\":{\"998\":\"enemy_hot\"}}");
        write(slot, FLYING, "{\"flying\":[\"enemy_hot\"]}");
        write(slot, REFERENCE, "{\"mode\":{\"车尔尼\":{\"covenants\":[\"炎\"]},\"测试棋子\":{\"covenants\":[\"远见\"]}}}");
    }

    private static String strategist(String json, int seat) throws Exception {
        return new JSONObject(json).getJSONObject("lineups").getJSONObject(String.valueOf(seat)).getString("strategist");
    }

    private static void assertTables(String fallback) {
        boolean catalog = !CATALOG.equals(fallback), power = !POWER.equals(fallback);
        boolean flying = !FLYING.equals(fallback), ref = !REFERENCE.equals(fallback);
        check((catalog ? "热更覆盖" : "歌利亚").equals(StrongholdEnemyCatalog.strategistName("band_sarkazb")), "strategists " + fallback);
        check("新策略家·新技能".equals(StrongholdEnemyCatalog.strategistName("band_new")) == catalog, "new strategist " + fallback);
        check("char_9900_custom".equals(StrongholdEnemyCatalog.charIdForIdent(901)) == catalog
            && "trap_custom".equals(StrongholdEnemyCatalog.trapIdForIdent(902)) == catalog
            && StrongholdEnemyCatalog.upgradeNum("测试棋子") == (catalog ? 2 : 3), "chess, recipes and traps " + fallback);
        check(StrongholdEnemyCatalog.enemyPower("enemy_hot") == (power ? 545 : 0)
            && (power ? "热更敌人" : "enemy_hot").equals(StrongholdEnemyCatalog.enemyName("enemy_hot"))
            && "enemy_hot".equals(StrongholdEnemyCatalog.resolveTokenEnemyId(998 << 16)) == power, "enemy and token " + fallback);
        check("enemy_10028_vtswd".equals(StrongholdEnemyCatalog.resolveTokenEnemyId(1 << 16)) != power, "builtin token " + fallback);
        check(StrongholdEnemyCatalog.isFlying("enemy_hot") == flying
            && StrongholdEnemyCatalog.isFlying("enemy_1005_yokai_2") != flying, "flight " + fallback);
        check(StrongholdEnemyCatalog.covenantsForIdent(2).equals(ref ? Collections.singletonList("炎")
            : Arrays.asList("莱塔尼亚", "坚守")), "operator reference " + fallback);
    }

    private static HotUpdateManager stagedManager(File root, ArrayDeque<Runnable> worker) throws Exception {
        File slot = new File(root, "hot-update/slots/ui-3.3.0-p1-test");
        writeSlot(slot);
        Path product = Paths.get("products/stronghold/product.json");
        Files.copy(product, slot.toPath().resolve("product.json"));
        Files.write(slot.toPath().resolve("index.html"), new byte[]{'p'});
        JSONObject pending = new JSONObject().put("slotDir", slot.getName()).put("nativeVersion", "3.3.0")
                .put("version", "3.3.0-p1").put("failures", 0);
        Files.write(root.toPath().resolve("hot-update/state.json"),
                new JSONObject().put("pendingUi", pending).toString().getBytes(StandardCharsets.UTF_8));
        return startManager(root, worker);
    }

    private static HotUpdateManager startManager(File root, ArrayDeque<Runnable> worker) {
        HotUpdateManager manager = new HotUpdateManager(root, "stronghold", "3.3.0", "", HotUpdateManager.PUBLIC_KEY_PEM,
                (url, limit, progress, deadline) -> { throw new AssertionError(url); }, () -> {},
                name -> {
                    if (!"product.json".equals(name)) return Files.newInputStream(asset(name));
                    // 此用例验证热更槽位的目录重载；fork 发布开关不应关闭测试用的热更管理器。
                    JSONObject metadata = new JSONObject(new String(Files.readAllBytes(Paths.get("products/stronghold/product.json")),
                        StandardCharsets.UTF_8));
                    metadata.remove("updates");
                    return new java.io.ByteArrayInputStream(metadata.toString().getBytes(StandardCharsets.UTF_8));
                },
                (url, limit) -> { throw new AssertionError(url); }, null);
        manager.bindCatalogReload(worker::add);
        return manager;
    }

    private static void checkLiveCatalog(boolean hot) throws Exception {
        JSONObject poll = new JSONObject(BattleCaptureState.jsonForLivePoll());
        JSONObject seat = poll.getJSONObject("lineups").getJSONObject("1");
        check(poll.getBoolean("running") && (hot ? "热更覆盖" : "歌利亚").equals(seat.getString("strategist"))
                && (hot ? "测试棋子" : "").equals(seat.getJSONArray("field").getJSONObject(0).getString("name"))
                && (hot ? "热更敌人" : "enemy_hot").equals(poll.getJSONArray("forecastEnemies").getJSONObject(0).getString("name")),
                "live 300/306 names without new packets: hot=" + hot);
        check(StrongholdEnemyCatalog.isFlying("enemy_hot") == hot
                && StrongholdEnemyCatalog.covenantsForIdent(2).equals(hot ? Collections.singletonList("炎")
                : Arrays.asList("莱塔尼亚", "坚守")), "flight and reference switch together");
    }

    private static void testLiveSlotChanges(File root) throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        StrongholdWireDecoder decoder = new StrongholdWireDecoder();
        byte[] scene = VpnCodecAndWireTest.buildFrame300(345, new String[0], 3, 4, "enemy_hot", 2, 4);
        byte[] prep = VpnCodecAndWireTest.buildPrep306("band_sarkazb", 1, 4, new int[]{10}, new int[]{901},
                new int[1][0], new int[]{65537}, new int[0], new int[0]);
        for (byte[] frame : new byte[][]{scene, prep}) {
            BattleCaptureState.accept(decoder.feed(StrongholdWireDecoder.DIR_DOWN, frame, 0, frame.length).get(0));
        }
        java.lang.reflect.Field frames = OverlayService.class.getDeclaredField("frames");
        frames.setAccessible(true);
        java.lang.reflect.Field version = OverlayFrameState.class.getDeclaredField("version");
        version.setAccessible(true);
        ArrayDeque<Runnable> worker = new ArrayDeque<>();
        for (boolean firstDocument : new boolean[]{false, true}) {
            HotUpdateManager manager = stagedManager(new File(root, "activation-" + firstDocument), worker);
            checkLiveCatalog(false);
            long before = StrongholdEnemyCatalog.generation(), frame = BattleCaptureState.getStateVersion();
            if (!firstDocument) manager.applyPendingAndReload();
            check(firstDocument ? worker.isEmpty() && manager.currentSlot() == null
                    : worker.size() == 1 && manager.currentSlot() != null, "only explicit apply switches before index.html");
            try (InputStream in = manager.openUiAsset("index.html", name -> { throw new AssertionError(name); })) {
                check(in.read() == 'p' && manager.currentSlot() != null, "pending document activated");
            }
            check(worker.size() == 1 && StrongholdEnemyCatalog.generation() == before, "switch only enqueues reload once");
            worker.remove().run();
            checkLiveCatalog(true);
            check(StrongholdEnemyCatalog.generation() == before + 1 && version.getLong(frames.get(null)) == frame + 1,
                    "one updated frame reached overlay before throttle");
            manager.handleRendererCrash();
            check(manager.currentSlot() == null && worker.size() == 1, "pending crash queues rollback");
            worker.remove().run();
            checkLiveCatalog(false);
            check(StrongholdEnemyCatalog.generation() == before + 2 && version.getLong(frames.get(null)) == frame + 2,
                    "rollback publishes builtins without restarting capture");
            manager.rollbackToBuiltin();
            check(worker.isEmpty(), "unchanged builtin slot never queues a reload");
        }
        HotUpdateManager rapid = stagedManager(new File(root, "rapid"), worker);
        long frame = BattleCaptureState.getStateVersion(), generation = StrongholdEnemyCatalog.generation();
        rapid.applyPendingAndReload();
        rapid.handleRendererCrash();
        check(worker.size() == 2, "both rapid changes queued");
        while (!worker.isEmpty()) worker.remove().run();
        check(StrongholdEnemyCatalog.generation() == generation && BattleCaptureState.getStateVersion() == frame,
                "a superseded slot never reloads or publishes a frame");

        File stableRoot = new File(root, "stable");
        HotUpdateManager active = stagedManager(stableRoot, worker);
        active.applyPendingAndReload();
        active.confirmHealthy(active.currentSlot());
        worker.remove().run();
        checkLiveCatalog(true);
        HotUpdateManager boot = startManager(stableRoot, worker);
        Files.delete(boot.currentSlot().toPath().resolve("index.html"));
        try (InputStream in = boot.openUiAsset("index.html", name -> new java.io.ByteArrayInputStream(new byte[]{'b'}))) {
            check(in.read() == 'b' && boot.currentSlot() == null && worker.size() == 1,
                    "invalid stable document rolls back through recordStableBootAttempt");
        }
        worker.remove().run();
        checkLiveCatalog(false);
        BattleCaptureState.setStatus(false, "idle", "");
        frame = BattleCaptureState.getStateVersion();
        HotUpdateManager idle = stagedManager(new File(root, "idle"), worker);
        idle.applyPendingAndReload();
        worker.remove().run();
        check(StrongholdEnemyCatalog.isFlying("enemy_hot") && BattleCaptureState.getStateVersion() == frame,
                "idle reload refreshes catalogs but never publishes a capture frame");
        idle.handleRendererCrash();
        worker.remove().run();
    }

    public static void main(String[] args) throws Exception {
        File root = Files.createTempDirectory("prts-catalog-tests-").toFile();
        try {
            load(null);
            check(reads.equals(files), "first load uses four root APK assets");
            JSONObject names = new JSONObject(new String(Files.readAllBytes(asset(CATALOG)), StandardCharsets.UTF_8)).getJSONObject("strategists");
            for (String key : names.keySet()) {
                check(names.getString(key).equals(StrongholdEnemyCatalog.strategistName(key)), "unpacked strategist " + key);
            }
            BattleCaptureState.resetMatch();
            String[] ids = {"band_sarkazb", "aceffect_band_32", "band_new", "band_kalts"};
            for (int i = 0; i < ids.length; i++) {
                byte[] frame = VpnCodecAndWireTest.buildPrep306(ids[i], i + 1, 1, new int[0], new int[0],
                    new int[0][], new int[0], new int[0], new int[0]);
                BattleCaptureState.accept(new StrongholdWireDecoder().feed(1, frame, 0, frame.length).get(0));
            }
            String before = BattleCaptureState.jsonForLivePoll(500);
            check("歌利亚".equals(strategist(before, 1)) && "重点监护".equals(strategist(before, 2))
                && "band_new".equals(strategist(before, 3)) && "凯尔希".equals(strategist(before, 4)), "306 dynamic, unknown and static fallback");

            File hot = new File(root, "active");
            writeSlot(hot);
            load(hot);
            check(reads.isEmpty(), "all four hot files win");
            assertTables(null);
            String after = BattleCaptureState.jsonForLivePoll(501);
            check("热更覆盖".equals(strategist(after, 1)) && "新策略家·新技能".equals(strategist(after, 3))
                && "新策略家·新技能".equals(strategist(BattleCaptureState.json(), 3)), "slot changes invalidate cached lineups without packets");
            for (String file : files) write(hot, file, "{");
            load(new File(hot.getPath()));
            check(reads.isEmpty() && after == BattleCaptureState.jsonForLivePoll(502), "same slot never reopens files or invalidates cache");
            assertTables(null);

            for (String file : files) {
                File broken = new File(root, "broken-" + file);
                writeSlot(broken);
                write(broken, file, "{");
                load(broken);
                check(reads.equals(Collections.singletonList(file)), "only damaged table falls back: " + file);
                assertTables(file);
            }
            File partial = new File(root, "partial");
            write(partial, CATALOG, "{\"strategists\":{\"band_stale\":\"残留\"},\"chess_by_id\":{\"2\":false}}");
            write(partial, POWER, "{\"enemies\":{\"bad\":[\"残留\",123]},\"tokens\":[]}");
            load(partial);
            check(reads.equals(files) && StrongholdEnemyCatalog.strategistName("band_stale").isEmpty()
                && StrongholdEnemyCatalog.enemyPower("bad") == 0 && StrongholdEnemyCatalog.enemyPower("enemy_hot") == 0,
                "invalid rows and missing files fall back without partial or old mappings");
            check(StrongholdEnemyCatalog.operatorName("char_9900_custom").isEmpty()
                && StrongholdEnemyCatalog.covenantsForIdent(2).equals(Arrays.asList("莱塔尼亚", "坚守")), "old operator mappings removed");
            load(hot);
            load(null);
            check(reads.equals(files) && "歌利亚".equals(strategist(BattleCaptureState.jsonForLivePoll(503), 1)), "rollback to builtin");
            testLiveSlotChanges(root);
            System.out.println("StrongholdEnemyCatalog: " + checks + " checks passed");
        } finally { HotUpdateFiles.removeSlot(root); }
    }
}
