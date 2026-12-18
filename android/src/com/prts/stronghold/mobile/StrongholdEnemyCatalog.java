package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 卫戍协议词表。已激活的签名槽按文件覆盖 APK 根目录内置资源。 */
final class StrongholdEnemyCatalog {
    static volatile List<String> CORE_COVENANTS = Collections.unmodifiableList(Arrays.asList(
        "炎", "萨尔贡", "阿戈尔", "叙拉古", "卡西米尔",
        "维多利亚", "谢拉格", "乌萨斯", "伊比利亚", "莱塔尼亚"
    ));
    private static volatile Set<String> BENCH_ACTIVATABLE_COVENANTS = Collections.unmodifiableSet(
        new LinkedHashSet<>(Arrays.asList("远见", "奇迹", "投资人"))
    );

    private static final Map<String, String> ENEMY_NAMES = new HashMap<>();
    private static volatile Set<String> flyingEnemies = Collections.emptySet();
    private static final Map<String, Double> ENEMY_POWERS = new HashMap<>();
    private static final Map<Integer, String> TOKEN_ENEMY_IDS = new HashMap<>();
    private static final Map<String, String> BOND_TO_COVENANT = new HashMap<>();
    private static final Map<String, Integer> COVENANT_THRESHOLDS = new HashMap<>();
    private static final Map<Integer, String> CHESS_IDENT_TO_CHESS_ID = new HashMap<>();
    private static final Map<Integer, String> CHESS_IDENT_TO_CHAR_ID = new HashMap<>();
    private static final Map<Integer, String> CHESS_IDENT_TO_NAME = new HashMap<>();
    private static final Map<String, String> OPERATOR_NAMES = new HashMap<>();
    private static final Map<String, String> UNIQUE_OPERATOR_IDS = new HashMap<>();
    private static final Map<String, String> STRATEGIST_NAMES = new HashMap<>();
    private static final Map<String, Integer> UPGRADE_BY_NAME = new HashMap<>();
    private static final Map<String, List<String>> OPERATOR_NAME_TO_COVENANTS = new HashMap<>();
    private static final Map<Integer, String> TRAP_IDENT_TO_BOND = new HashMap<>();
    private static final Map<Integer, String> TRAP_IDENT_TO_TRAP_ID = new HashMap<>();
    private static final Map<Integer, String> TRAP_IDENT_TO_ITEM_TYPE = new HashMap<>();

    static {
        // 核心盟约（10）
        BOND_TO_COVENANT.put("yanShip", "炎");
        BOND_TO_COVENANT.put("sargonShip", "萨尔贡");
        BOND_TO_COVENANT.put("egirShip", "阿戈尔");
        BOND_TO_COVENANT.put("siracusaShip", "叙拉古");
        BOND_TO_COVENANT.put("kazimierzShip", "卡西米尔");
        BOND_TO_COVENANT.put("victoriaShip", "维多利亚");
        BOND_TO_COVENANT.put("kjeragShip", "谢拉格");
        BOND_TO_COVENANT.put("ursusShip", "乌萨斯");
        BOND_TO_COVENANT.put("iberiaShip", "伊比利亚");
        BOND_TO_COVENANT.put("lethaniaShip", "莱塔尼亚");
        // 附加盟约（16）
        BOND_TO_COVENANT.put("preciShip", "精准");
        BOND_TO_COVENANT.put("visiShip", "远见");
        BOND_TO_COVENANT.put("investShip", "投资人");
        BOND_TO_COVENANT.put("raidShip", "突袭");
        BOND_TO_COVENANT.put("indomShip", "不屈");
        BOND_TO_COVENANT.put("maniShip", "调和");
        BOND_TO_COVENANT.put("emptyShip", "协防干员");
        BOND_TO_COVENANT.put("soloShip", "独行");
        BOND_TO_COVENANT.put("suntShip", "绝技");
        BOND_TO_COVENANT.put("docShip", "聚合");
        BOND_TO_COVENANT.put("arcaneShip", "奥术");
        BOND_TO_COVENANT.put("swiftShip", "迅捷");
        BOND_TO_COVENANT.put("skillfulShip", "灵巧");
        BOND_TO_COVENANT.put("steadShip", "坚守");
        BOND_TO_COVENANT.put("deputShip", "助力");
        BOND_TO_COVENANT.put("miraShip", "奇迹");

        // 最低激活阈值（10 项核心盟约与投资人为 3，调和与独行为 1，其余附加盟约为 2）
        COVENANT_THRESHOLDS.put("独行", 1);
        COVENANT_THRESHOLDS.put("调和", 1);
        COVENANT_THRESHOLDS.put("投资人", 3);
        COVENANT_THRESHOLDS.put("炎", 3);
        COVENANT_THRESHOLDS.put("萨尔贡", 3);
        COVENANT_THRESHOLDS.put("阿戈尔", 3);
        COVENANT_THRESHOLDS.put("叙拉古", 3);
        COVENANT_THRESHOLDS.put("卡西米尔", 3);
        COVENANT_THRESHOLDS.put("维多利亚", 3);
        COVENANT_THRESHOLDS.put("谢拉格", 3);
        COVENANT_THRESHOLDS.put("乌萨斯", 3);
        COVENANT_THRESHOLDS.put("伊比利亚", 3);
        COVENANT_THRESHOLDS.put("莱塔尼亚", 3);
    }

    private static final Map<String, String> BUILTIN_NAMES = new HashMap<>(BOND_TO_COVENANT);
    private static final Map<String, Integer> BUILTIN_THRESHOLDS = new HashMap<>(COVENANT_THRESHOLDS);
    private static final List<String> BUILTIN_CORE = CORE_COVENANTS;
    private static final Set<String> BUILTIN_BENCH = BENCH_ACTIVATABLE_COVENANTS;
    private static File catalogSlot;
    private static volatile long generation;

    private StrongholdEnemyCatalog() {}

    // Publish only a complete, unambiguous dictionary. A broken update cannot mix seasons.
    static synchronized boolean installBonds(JSONObject entries) {
        if (entries == null || entries.length() < 26 || entries.length() > 255) return false;
        String[] ids = new String[entries.length()+1];
        Map<String,String> names = new HashMap<>();
        Map<String,Integer> thresholds = new HashMap<>();
        List<String> core = new java.util.ArrayList<>();
        Set<String> bench = new LinkedHashSet<>();
        Iterator<String> keys = entries.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject row = entries.optJSONObject(id);
            if (row == null || id.trim().isEmpty()) return false;
            int index = row.optInt("ident", 0), threshold = row.optInt("threshold", 0);
            String name = row.optString("name", "").trim();
            if (index <= 0 || index >= ids.length || ids[index] != null || name.isEmpty()
                    || threshold < 1 || threshold > 99 || thresholds.containsKey(name)) return false;
            ids[index] = id;
            names.put(id, name);
            thresholds.put(name, threshold);
            if ("core".equals(row.optString("kind"))) core.add(name);
            if (row.optBoolean("bench_activatable", false)) bench.add(name);
        }
        if (core.isEmpty()) return false;
        BOND_TO_COVENANT.clear(); BOND_TO_COVENANT.putAll(names);
        COVENANT_THRESHOLDS.clear(); COVENANT_THRESHOLDS.putAll(thresholds);
        CORE_COVENANTS = Collections.unmodifiableList(core);
        BENCH_ACTIVATABLE_COVENANTS = Collections.unmodifiableSet(bench);
        StrongholdWireDecoder.setBondIds(ids);
        return true;
    }

    static long generation() { return generation; }

    static void ensureLoaded(Context context) {
        if (context == null) return;
        reloadActive(HotUpdateManager.getInstance(context), context.getAssets()::open);
    }

    static void reloadActive(HotUpdateManager manager, HotUpdateManager.Assets builtin) {
        // 与 VPN 启动串行，在执行时取最新槽，避免排队期间已回滚的目录重新生效。
        synchronized (StrongholdEnemyCatalog.class) {
            long before = generation;
            ensureLoaded(manager.currentSlot(), builtin);
            if (generation == before) return;
        }
        // 快照读取持抓包锁再查词表，反向通知必须在词表锁外。
        BattleCaptureState.onCatalogReloaded();
    }

    static synchronized void ensureLoaded(File slot, HotUpdateManager.Assets builtin) {
        // 签名槽内容不可变。命中时不查文件属性，也不解析规范路径。
        if (generation != 0 && java.util.Objects.equals(catalogSlot, slot)) return;
        loadTable(slot, builtin, "stronghold_catalog.json", StrongholdEnemyCatalog::resetCatalog,
            StrongholdEnemyCatalog::loadStrongholdCatalogJson);
        loadTable(slot, builtin, "enemy_power.json", () -> {
            ENEMY_NAMES.clear(); ENEMY_POWERS.clear(); TOKEN_ENEMY_IDS.clear();
        }, StrongholdEnemyCatalog::loadFromJson);
        loadTable(slot, builtin, "flying_enemies.json", () -> flyingEnemies = Collections.emptySet(),
            StrongholdEnemyCatalog::loadFlyingEnemiesJson);
        loadTable(slot, builtin, "operator_reference.json", OPERATOR_NAME_TO_COVENANTS::clear,
            StrongholdEnemyCatalog::loadOperatorReferenceJson);
        catalogSlot = slot;
        generation++;
    }

    private static void resetCatalog() {
        BOND_TO_COVENANT.clear(); BOND_TO_COVENANT.putAll(BUILTIN_NAMES);
        COVENANT_THRESHOLDS.clear(); COVENANT_THRESHOLDS.putAll(BUILTIN_THRESHOLDS);
        CORE_COVENANTS = BUILTIN_CORE;
        BENCH_ACTIVATABLE_COVENANTS = BUILTIN_BENCH;
        StrongholdWireDecoder.setBondIds(null);
        CHESS_IDENT_TO_CHESS_ID.clear(); CHESS_IDENT_TO_CHAR_ID.clear(); CHESS_IDENT_TO_NAME.clear();
        OPERATOR_NAMES.clear(); UNIQUE_OPERATOR_IDS.clear(); STRATEGIST_NAMES.clear();
        UPGRADE_BY_NAME.clear();
        TRAP_IDENT_TO_BOND.clear(); TRAP_IDENT_TO_TRAP_ID.clear(); TRAP_IDENT_TO_ITEM_TYPE.clear();
    }

    private interface TableLoader { void load(String json) throws JSONException; }

    private static void loadTable(File slot, HotUpdateManager.Assets builtin, String name, Runnable clear, TableLoader loader) {
        clear.run();
        for (boolean hot = slot != null; ; hot = false) {
            try (InputStream in = hot ? new FileInputStream(HotUpdateFiles.child(slot, "catalog/" + name)) : builtin.open(name)) {
                loader.load(new String(HotUpdateManager.readLimited(in, 8 * 1024 * 1024), StandardCharsets.UTF_8));
                return;
            } catch (IOException | JSONException | NumberFormatException invalid) {
                // 解析可能在某一行中断，只回滚该表；内置表也损坏时保留默认值及原始 ID。
                clear.run();
                if (!hot) return;
            }
        }
    }

    static void loadFlyingEnemiesJson(String rawJson) throws org.json.JSONException {
        JSONArray ids = new JSONObject(rawJson).getJSONArray("flying");
        Set<String> known = new LinkedHashSet<>();
        for (int i = 0; i < ids.length(); i++) known.add(ids.getString(i));
        flyingEnemies = Collections.unmodifiableSet(known);
    }

    static synchronized boolean isFlying(String enemyId) { return flyingEnemies.contains(enemyId); }

    static String normalizeOperatorName(String name) {
        if (name == null) return "";
        StringBuilder sb = new StringBuilder(name.length());
        boolean prevSpace = true;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == '"' || c == '\'' || c == '“' || c == '”' || c == '‘' || c == '’') {
                continue;
            }
            if (Character.isWhitespace(c)) {
                if (!prevSpace) {
                    sb.append(' ');
                    prevSpace = true;
                }
                continue;
            }
            sb.append(c);
            prevSpace = false;
        }
        int len = sb.length();
        if (len > 0 && sb.charAt(len - 1) == ' ') {
            sb.setLength(len - 1);
        }
        return sb.toString();
    }

    private static void readNames(JSONObject names, Map<String, String> target) throws JSONException {
        Iterator<String> keys = names.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            Object value = names.get(id);
            if (!(value instanceof String) || ((String) value).trim().isEmpty()) throw new JSONException("Invalid name: " + id);
            target.put(id, ((String) value).trim());
        }
    }

    static synchronized void loadStrongholdCatalogJson(String rawJson) throws JSONException {
        JSONObject root = new JSONObject(rawJson);
        JSONObject chessMap = root.getJSONObject("chess_by_id");
        if (chessMap.length() == 0) throw new JSONException("Empty chess_by_id");
        if (root.has("strategists")) readNames(root.getJSONObject("strategists"), STRATEGIST_NAMES);
        if (root.has("operators")) {
            readNames(root.getJSONObject("operators"), OPERATOR_NAMES);
            for (String id : OPERATOR_NAMES.keySet()) {
                String[] parts = id.split("_", 3);
                if (parts.length == 3 && ("char".equals(parts[0]) || "token".equals(parts[0]))) {
                    UNIQUE_OPERATOR_IDS.merge(parts[1], id, (a, b) -> a.equals(b) ? a : "");
                }
            }
        }
        Iterator<String> keys = chessMap.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            int ident = Integer.parseInt(k);
            JSONObject item = chessMap.getJSONObject(k);
            String chessId = item.getString("chess_id").trim();
            String charId = item.optString("char_id", "").trim();
            String opName = item.optString("name", "").trim();
            int upgrade = item.optInt("upgrade_num", 0);
            if (!opName.isEmpty() && chessId.endsWith("_a") && upgrade > 0) {
                UPGRADE_BY_NAME.put(normalizeOperatorName(opName), upgrade);
            }
            CHESS_IDENT_TO_CHESS_ID.put(ident, chessId);
            if (!charId.isEmpty()) CHESS_IDENT_TO_CHAR_ID.put(ident, charId);
            if (!opName.isEmpty()) CHESS_IDENT_TO_NAME.put(ident, opName);
        }
        if (root.has("trap_by_id")) {
            JSONObject traps = root.getJSONObject("trap_by_id");
            keys = traps.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                int ident = Integer.parseInt(k);
                JSONObject item = traps.getJSONObject(k);
                String chessId = item.optString("chess_id", "").trim();
                String trapId = item.optString("trap_id", "").trim();
                if (trapId.isEmpty()) trapId = chessId;
                String trapName = item.optString("name", "").trim();
                String itemType = item.optString("item_type", "").trim();
                String bondId = item.optString("give_bond_id", "").trim();
                if (!chessId.isEmpty()) CHESS_IDENT_TO_CHESS_ID.putIfAbsent(ident, chessId);
                if (!trapName.isEmpty()) CHESS_IDENT_TO_NAME.putIfAbsent(ident, trapName);
                if (!trapId.isEmpty()) TRAP_IDENT_TO_TRAP_ID.put(ident, trapId);
                if (!itemType.isEmpty()) TRAP_IDENT_TO_ITEM_TYPE.put(ident, itemType);
                if (!bondId.isEmpty()) TRAP_IDENT_TO_BOND.put(ident, bondId);
            }
        }
        if (root.has("bonds") && !installBonds(root.getJSONObject("bonds"))) throw new JSONException("Invalid bonds");
    }

    static synchronized String strategistName(String id) {
        return STRATEGIST_NAMES.getOrDefault(id, "");
    }

    static synchronized void loadOperatorReferenceJson(String rawJson) throws JSONException {
        JSONObject mode = new JSONObject(rawJson).getJSONObject("mode");
        if (mode.length() == 0) throw new JSONException("Empty mode");
        Iterator<String> keys = mode.keys();
        while (keys.hasNext()) {
            String rawName = keys.next();
            String norm = normalizeOperatorName(rawName);
            JSONArray covArr = mode.getJSONObject(rawName).getJSONArray("covenants");
            List<String> covs = new ArrayList<>(covArr.length());
            for (int i = 0; i < covArr.length(); i++) {
                String c = covArr.getString(i).trim();
                if (!c.isEmpty() && !covs.contains(c)) covs.add(c);
            }
            if (!norm.isEmpty() && !covs.isEmpty()) {
                OPERATOR_NAME_TO_COVENANTS.put(norm, Collections.unmodifiableList(covs));
            }
        }
    }

    static synchronized void registerCatalogForTest(int chessIdent, String chessId, String charId) {
        if (chessId != null && !chessId.isEmpty()) CHESS_IDENT_TO_CHESS_ID.put(chessIdent, chessId);
        if (charId != null && !charId.isEmpty()) CHESS_IDENT_TO_CHAR_ID.put(chessIdent, charId);
    }

    static synchronized void registerOperatorCovenantsForTest(int chessIdent, String opName, List<String> covenants) {
        String trimmed = opName != null ? opName.trim() : "";
        String norm = normalizeOperatorName(trimmed);
        if (chessIdent >= 0 && !trimmed.isEmpty()) {
            CHESS_IDENT_TO_NAME.put(chessIdent, trimmed);
        }
        if (!norm.isEmpty() && covenants != null && !covenants.isEmpty()) {
            List<String> clean = new ArrayList<>(covenants.size());
            for (String cov : covenants) {
                if (cov != null) {
                    String c = cov.trim();
                    if (!c.isEmpty() && !clean.contains(c)) clean.add(c);
                }
            }
            if (!clean.isEmpty()) {
                OPERATOR_NAME_TO_COVENANTS.put(norm, Collections.unmodifiableList(clean));
            }
        }
    }

    static synchronized void registerEquipBondForTest(int trapIdent, String giveBondId) {
        if (giveBondId != null && !giveBondId.isEmpty()) TRAP_IDENT_TO_BOND.put(trapIdent, giveBondId);
    }

    static synchronized void registerTrapForTest(int trapIdent, String chessId, String trapId, String name, String itemType) {
        if (chessId != null && !chessId.isEmpty()) CHESS_IDENT_TO_CHESS_ID.put(trapIdent, chessId);
        if (trapId != null && !trapId.isEmpty()) TRAP_IDENT_TO_TRAP_ID.put(trapIdent, trapId);
        if (name != null && !name.isEmpty()) CHESS_IDENT_TO_NAME.put(trapIdent, name);
        if (itemType != null && !itemType.isEmpty()) TRAP_IDENT_TO_ITEM_TYPE.put(trapIdent, itemType);
    }

    static synchronized String trapIdForIdent(int trapIdent) {
        String s = TRAP_IDENT_TO_TRAP_ID.get(trapIdent);
        return s != null ? s : "";
    }

    static synchronized String itemTypeForIdent(int trapIdent) {
        String s = TRAP_IDENT_TO_ITEM_TYPE.get(trapIdent);
        return s != null ? s : "";
    }

    static synchronized int upgradeNum(String name) {
        return UPGRADE_BY_NAME.getOrDefault(normalizeOperatorName(name), 3);
    }

    static synchronized String chessIdForIdent(int chessIdent) {
        String s = CHESS_IDENT_TO_CHESS_ID.get(chessIdent);
        return s != null ? s : "";
    }

    static synchronized String charIdForIdent(int chessIdent) {
        String s = CHESS_IDENT_TO_CHAR_ID.get(chessIdent);
        return s != null ? s : "";
    }

    static synchronized String operatorName(String charId) {
        return OPERATOR_NAMES.getOrDefault(charId, "");
    }

    static synchronized String numericOperatorId(int number, List<StrongholdWireDecoder.SquadSlot> squad, boolean mapped) {
        String key = String.valueOf(number), match = "";
        boolean hasRoster = false;
        for (StrongholdWireDecoder.SquadSlot slot : squad) {
            if (slot.charId.isEmpty()) continue;
            hasRoster = true;
            if (!slot.charId.startsWith("char_" + key + "_") && !slot.charId.startsWith("token_" + key + "_")) continue;
            if (!match.isEmpty() && !match.equals(slot.charId)) return "";
            match = slot.charId;
        }
        if (!match.isEmpty()) return match;
        return mapped || hasRoster ? UNIQUE_OPERATOR_IDS.getOrDefault(key, "") : "";
    }

    static synchronized String nameForIdent(int chessIdent) {
        String s = CHESS_IDENT_TO_NAME.get(chessIdent);
        return s != null ? s : "";
    }

    static synchronized List<String> covenantsForIdent(int chessIdent) {
        String rawName = CHESS_IDENT_TO_NAME.get(chessIdent);
        if (rawName == null || rawName.isEmpty()) return Collections.emptyList();
        String norm = normalizeOperatorName(rawName);
        if (norm.isEmpty()) return Collections.emptyList();
        List<String> covs = OPERATOR_NAME_TO_COVENANTS.get(norm);
        return covs != null ? covs : Collections.<String>emptyList();
    }

    static synchronized String equipGiveBond(int trapIdent) {
        String s = TRAP_IDENT_TO_BOND.get(trapIdent);
        return s != null ? s : "";
    }

    static synchronized int covenantThreshold(String covenantName) {
        if (covenantName == null) return 2;
        Integer t = COVENANT_THRESHOLDS.get(covenantName);
        return t != null ? t : 2;
    }

    static boolean isBenchActivatableCovenant(String covenantName) {
        return covenantName != null && BENCH_ACTIVATABLE_COVENANTS.contains(covenantName);
    }

    static synchronized void loadFromJson(String rawJson) throws JSONException {
        JSONObject root = new JSONObject(rawJson);
        JSONObject enemies = root.getJSONObject("enemies");
        if (enemies.length() == 0) throw new JSONException("Empty enemies");
        Iterator<String> keys = enemies.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONArray arr = enemies.getJSONArray(id);
            String name = arr.getString(0).trim();
            if (!name.isEmpty()) ENEMY_NAMES.put(id, name);
            double power;
            if (arr.length() >= 6) {
                float raw = (float) (arr.getDouble(1) + arr.getDouble(2) * 5.0);
                raw = (float) (raw + arr.getDouble(3) * 3.0);
                raw = (float) (raw + arr.getDouble(4) * 3.0);
                double factor = arr.getDouble(5);
                power = factor > 0.0 ? (float) (raw / factor) : raw;
            } else {
                power = arr.getDouble(1);
            }
            if (power > 0.0) ENEMY_POWERS.put(id, power);
        }
        if (!root.has("tokens")) return;
        JSONObject tokens = root.getJSONObject("tokens");
        keys = tokens.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String id = tokens.getString(key).trim();
            if (!id.isEmpty()) TOKEN_ENEMY_IDS.put(Integer.parseInt(key), id);
        }
    }

    static synchronized void registerForTest(String enemyId, String displayName) {
        if (enemyId != null && displayName != null) {
            ENEMY_NAMES.put(enemyId, displayName);
        }
    }

    static synchronized void registerEnemyPowerForTest(String enemyId, double power) {
        if (enemyId != null && !enemyId.isEmpty()) {
            ENEMY_POWERS.put(enemyId, power);
        }
    }

    static synchronized double enemyPower(String enemyId) {
        if (enemyId == null || enemyId.isEmpty()) return 0.0;
        Double p = ENEMY_POWERS.get(enemyId);
        return p != null ? p.doubleValue() : 0.0;
    }

    static synchronized String enemyName(String enemyId) {
        if (enemyId == null || enemyId.isEmpty()) return "未知敌怪";
        String found = ENEMY_NAMES.get(enemyId);
        return (found != null && !found.isEmpty()) ? found : enemyId;
    }

    static synchronized String resolveTokenEnemyId(int instanceId) {
        String id = TOKEN_ENEMY_IDS.get(instanceId >>> 16);
        return id != null ? id : "";
    }

    static synchronized String covenantName(String bondId) {
        if (bondId == null) return null;
        String clean = bondId.trim();
        String direct = BOND_TO_COVENANT.get(clean);
        if (direct != null) return direct;
        if ("aegirShip".equals(clean)) return "阿戈尔";
        if ("leithanienShip".equals(clean)) return "莱塔尼亚";
        return null;
    }
}
