package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 卫戍协议 V3_1 明文二进制 TCP 帧解码器（忠实移植自 electron/prts_battle_core/wire.py）。
 * 负责帧对齐、大端字段读取，提取：
 * - 开局 300 帧：26 项受限盟约、玩家席位、模式/Boss、首轮预告
 * - 场景 300/302 帧：回合、阶段、血量、下回合/本回合出怪预告、漏怪清单、Boss 血量与伤害
 * - 备战 306 / 运行态 310 帧：回合、血量、Boss 实时伤害
 * - 上行 303（出怪预告）、311（己方漏怪数）、313（协防兜底击杀与未兜住漏怪）、367（实时协防击杀）
 */
final class StrongholdWireDecoder {
    static final int DIR_UP = 0;
    static final int DIR_DOWN = 1;

    private static final int HEADER_SIZE = 8;
    private static final int MAX_BODY = 262144;
    private static final int MAX_BUFFER = 1048576;

    private static final Map<Integer, Integer> DOWN_MIN = new HashMap<>();
    private static final Map<Integer, Integer> UP_MIN = new HashMap<>();
    private static final Map<Integer, String> PHASES = new HashMap<>();

    static {
        DOWN_MIN.put(802, 24);
        DOWN_MIN.put(300, 52);
        DOWN_MIN.put(302, 33);
        DOWN_MIN.put(306, 4);
        DOWN_MIN.put(310, 2);
        DOWN_MIN.put(328, 5);
        DOWN_MIN.put(344, 2);
        DOWN_MIN.put(348, 10);
        DOWN_MIN.put(354, 11);
        DOWN_MIN.put(366, 7);

        UP_MIN.put(303, 2);
        UP_MIN.put(311, 10);
        UP_MIN.put(313, 6);
        UP_MIN.put(339, 8);
        UP_MIN.put(341, 7);
        UP_MIN.put(335, 9);
        UP_MIN.put(337, 5);
        UP_MIN.put(367, 11);
        UP_MIN.put(369, 5);
        UP_MIN.put(371, 5);

        PHASES.put(1, "loading");
        PHASES.put(2, "special_prep");
        PHASES.put(3, "prep");
        PHASES.put(4, "self");
        PHASES.put(5, "assist");
        PHASES.put(6, "boss");
        PHASES.put(7, "settle");
        PHASES.put(8, "end");
        PHASES.put(9, "pause");
        PHASES.put(100, "battle_wait");
        PHASES.put(101, "boss_wait");
        PHASES.put(102, "prep");
        PHASES.put(103, "special_prep");
        PHASES.put(104, "boss");
    }

    static final class SpawnPreview {
        final int enemyType;
        final String enemyId;
        final int actionIndex;
        final int count;
        final int roundNumber;
        SpawnPreview(int enemyType, String enemyId, int actionIndex, int count, int roundNumber) {
            this.enemyType = enemyType;
            this.enemyId = enemyId;
            this.actionIndex = actionIndex;
            this.count = count;
            this.roundNumber = roundNumber;
        }
    }

    static final class EscapedEnemy {
        final int owner;
        final int instanceId;
        final boolean isToken;
        final String enemyId;
        final boolean isSpecial;
        EscapedEnemy(int owner, int instanceId, boolean isToken, String enemyId, boolean isSpecial) {
            this.owner = owner;
            this.instanceId = instanceId;
            this.isToken = isToken;
            this.enemyId = enemyId;
            this.isSpecial = isSpecial;
        }
    }

    static final class HelpKill {
        final int instanceId;
        final boolean isToken;
        final int killerUid;
        final int ownerUid;
        final String enemyId;
        final int attackerInstId, damageSrc;
        final boolean isSpecial;
        HelpKill(int instanceId, boolean isToken, int killerUid, int ownerUid, String enemyId) {
            this(instanceId, isToken, killerUid, ownerUid, enemyId, -1, 0, false);
        }
        HelpKill(int instanceId, boolean isToken, int killerUid, int ownerUid, String enemyId, int attackerInstId, int damageSrc) {
            this(instanceId, isToken, killerUid, ownerUid, enemyId, attackerInstId, damageSrc, false);
        }
        HelpKill(int instanceId, boolean isToken, int killerUid, int ownerUid, String enemyId, int attackerInstId, int damageSrc, boolean isSpecial) {
            this.attackerInstId = attackerInstId;
            this.damageSrc = damageSrc;
            this.isSpecial = isSpecial;
            this.instanceId = instanceId;
            this.isToken = isToken;
            this.killerUid = killerUid;
            this.ownerUid = ownerUid;
            this.enemyId = enemyId;
        }
    }

    static String bondId(int identifier) {
        String[] ids = bondIds;
        return identifier > 0 && identifier < ids.length ? ids[identifier] : null;
    }

    private static final String[] BOND_IDENT_TO_ID = {
        "",
        "yanShip", "sargonShip", "victoriaShip", "kjeragShip", "egirShip",
        "siracusaShip", "kazimierzShip", "ursusShip", "iberiaShip", "lethaniaShip",
        "preciShip", "swiftShip", "skillfulShip", "steadShip", "deputShip",
        "visiShip", "miraShip", "investShip", "raidShip", "indomShip",
        "maniShip", "emptyShip", "soloShip", "suntShip", "docShip", "arcaneShip"
    };

    private static volatile String[] bondIds = BOND_IDENT_TO_ID;
    static void setBondIds(String[] ids) { bondIds = ids == null ? BOND_IDENT_TO_ID : ids.clone(); }

    static int bondIdent(String bondId) {
        String[] ids = bondIds;
        for (int i = 1; i < ids.length; i++)
            if (ids[i].equals(bondId)) return i;
        return 0;
    }

    static final class WireBond {
        final int bondIdent;
        final String bondId;
        final int baseStacks;
        final int tempStacks;
        final int stacks;
        final int opCount;
        final boolean active;
        WireBond(String bondId, int stacks, int opCount, boolean active) {
            this(bondId, stacks, 0, stacks, opCount, active);
        }
        WireBond(String bondId, int baseStacks, int tempStacks, int stacks, int opCount, boolean active) {
            this.bondId = bondId;
            this.bondIdent = bondIdent(bondId);
            this.baseStacks = Math.max(0, baseStacks);
            this.tempStacks = Math.max(0, tempStacks);
            this.stacks = Math.min(999, Math.max(0, stacks));
            this.opCount = Math.min(999, Math.max(0, opCount));
            this.active = active;
        }
    }

    static final class SquadSlot {
        final String chessId;
        final String charId;
        final String tmplId;
        final String cultivateId;
        final String uniequipId;
        final String skinId;
        final int slotType;
        final int potential;
        final int skillIndex;
        final List<String> bonds;
        final boolean isBanned;
        SquadSlot(
            String chessId, String charId, String tmplId, String cultivateId,
            String uniequipId, String skinId, int slotType, int potential,
            int skillIndex, List<String> bonds, boolean isBanned
        ) {
            this.chessId = chessId != null ? chessId : "";
            this.charId = charId != null ? charId : "";
            this.tmplId = tmplId != null ? tmplId : "";
            this.cultivateId = cultivateId != null ? cultivateId : "";
            this.uniequipId = uniequipId != null ? uniequipId : "";
            this.skinId = skinId != null ? skinId : "";
            this.slotType = slotType;
            this.potential = potential;
            this.skillIndex = skillIndex;
            this.bonds = bonds != null && !bonds.isEmpty()
                ? Collections.unmodifiableList(new ArrayList<>(bonds))
                : Collections.<String>emptyList();
            this.isBanned = isBanned;
        }
    }

    static boolean hasPackedBoardPositions(Map<Integer, Integer> positions) {
        if (positions == null || positions.isEmpty()) return false;
        for (Integer p : positions.values()) {
            if (p != null && p >= 65536) return true;
        }
        return false;
    }

    static boolean isDeployedPosition(Integer pos, boolean hasPackedBoard) {
        if (pos == null) return false;
        return hasPackedBoard ? (pos > 0) : (pos >= 0);
    }

    static final class SeatPiece {
        final int chessIdent;
        final List<Integer> attachedEquipIdents;
        SeatPiece(int chessIdent, List<Integer> attachedEquipIdents) {
            this.chessIdent = chessIdent;
            this.attachedEquipIdents = attachedEquipIdents != null && !attachedEquipIdents.isEmpty()
                ? Collections.unmodifiableList(new ArrayList<>(attachedEquipIdents))
                : Collections.<Integer>emptyList();
        }
    }

    static final class Step {
        final int seq;
        final List<Integer> ops = new ArrayList<>();
        final List<List<Integer>> params = new ArrayList<>();
        Step(int seq) { this.seq = seq; }
    }

    static final class BondObservation {
        final int seat, round;
        final List<WireBond> bonds;
        BondObservation(int seat, int round, List<WireBond> bonds) {
            this.seat = seat;
            this.round = round;
            this.bonds = bonds;
        }
    }

    static final class Event {
        final List<BondObservation> bondObservations = new ArrayList<>();
        final String kind; // phase | preparation | runtime | spawn_plan | self_finish | help_finish | help_kill
        int messageId;
        long forceEndTs;
        int sourceInstId;
        int reqSeq;
        final List<int[]> stackUpdates = new ArrayList<>();
        final Map<String, List<Integer>> bannedUnits = new LinkedHashMap<>();
        boolean ownBansReceived;
        final Map<Integer, Integer> connStateBySeat = new HashMap<>();
        final Map<Integer, Integer> gameStateBySeat = new HashMap<>();
        final Map<Integer, Boolean> finishedBySeat = new HashMap<>();
        final Map<Integer, int[]> reminders = new HashMap<>();
        int round;
        String phase = "other";
        int selfUid;
        int seat;
        int hp;
        int bossHp = -1;
        String modeId = "";
        String stageId = "";
        String bossId = "";
        String hiddenBossId = "";
        final Map<Boolean, String> bossPlanIds = new HashMap<>();
        int stageSeed;
        int milestoneCode;
        List<String> milestoneArgs = Collections.emptyList();
        final List<String> bannedBonds = new ArrayList<>();
        final List<String> bannedUnitBonds = new ArrayList<>();
        final Map<Integer, String> players = new HashMap<>();
        final Map<Integer, Integer> hpBySeat = new HashMap<>();
        final Map<Integer, Integer> shopLevelBySeat = new HashMap<>();
        final Map<Integer, Integer> bossDamageBySeat = new HashMap<>();
        final Map<Integer, Integer> streakBySeat = new HashMap<>();
        final Map<Integer, Integer> runtimeShopLevels = new HashMap<>();
        final Map<Boolean, Map<Integer, List<Integer>>> bossGroups = new HashMap<>();
        final List<Step> steps = new ArrayList<>();
        final Map<Integer, Map<Integer, Integer>> positions = new HashMap<>();
        final Map<Integer, Map<Integer, int[]>> posMeta = new HashMap<>();
        final Map<Integer, Map<Integer, Integer>> pieceIds = new HashMap<>();
        final Map<Integer, Map<Integer, List<Integer>>> pieceEquipsBySeat = new HashMap<>();
        final Map<Integer, Map<Integer, Integer>> equipInstToIdentBySeat = new HashMap<>();
        final Map<Integer, Map<Integer, Integer>> trapsBySeat = new HashMap<>();
        final Map<Integer, List<int[]>> shopGoodsBySeat = new HashMap<>();
        final Map<Integer, Integer> refreshSeqBySeat = new HashMap<>();
        final Map<Integer, Integer> goodsTypeBySeat = new HashMap<>();
        final Map<Integer, Integer> specialRefreshBySeat = new HashMap<>();
        final Map<Integer, List<String>> rawShopBondsBySeat = new HashMap<>();
        final Map<Integer, String> skillIdBySeat = new HashMap<>();
        final List<String> rawBonds = new ArrayList<>();
        final Map<Integer, Integer> selfKillAttackers = new HashMap<>();
        final Map<Integer, int[]> charStatus = new HashMap<>();
        final Map<Integer, int[]> charInfo = new HashMap<>();
        final Map<Integer, Integer> bossMilestonePctBySeat = new HashMap<>();
        final List<Integer> defeatedBossRounds = new ArrayList<>();
        boolean anyBossDefeated = false;
        final Map<Integer, Map<String, List<String>>> squadBondsBySeat = new HashMap<>();
        final Map<Integer, List<SquadSlot>> squadSlotsBySeat = new HashMap<>();
        final Map<Integer, List<Integer>> deployedChessBySeat = new HashMap<>();
        final Map<Integer, List<Integer>> equipIdentsBySeat = new HashMap<>();
        final Map<Integer, List<SeatPiece>> deployedPiecesBySeat = new HashMap<>();
        final Map<Integer, List<SeatPiece>> benchPiecesBySeat = new HashMap<>();
        final Map<Integer, List<WireBond>> wireBondsBySeat = new HashMap<>();
        final List<SpawnPreview> spawnPreviews = new ArrayList<>();
        final List<EscapedEnemy> escapedEnemies = new ArrayList<>();
        boolean hasEscapedSection = false;
        final Map<Integer, Integer> lastHpCostBySeat = new HashMap<>();
        final List<Integer> selfEscapedIds = new ArrayList<>();
        final List<Integer> selfEscapedTokenIds = new ArrayList<>();
        int selfEscapedCount = -1;
        boolean fromRejoin = false;
        final List<HelpKill> helpKills = new ArrayList<>();
        Event(String kind) { this.kind = kind; }
    }

    private static final class StreamBuf {
        byte[] data = new byte[4096];
        int len = 0;
        boolean aligned = false;

        void append(byte[] src, int off, int count) {
            if (count <= 0) return;
            if (len + count > MAX_BUFFER) {
                // 超过上限直接丢弃旧字节并重新对齐，防非卫戍长连接撑爆内存
                len = 0;
                aligned = false;
                if (count > MAX_BUFFER) return;
            }
            if (len + count > data.length) {
                int cap = Math.max(data.length * 2, len + count);
                data = Arrays.copyOf(data, Math.min(cap, MAX_BUFFER));
            }
            System.arraycopy(src, off, data, len, count);
            len += count;
        }

        void consume(int n) {
            if (n <= 0) return;
            if (n >= len) { len = 0; return; }
            System.arraycopy(data, n, data, 0, len - n);
            len -= n;
        }
    }

    private final StreamBuf[] streams = new StreamBuf[] { new StreamBuf(), new StreamBuf() };

    void reset(int dir) {
        streams[dir] = new StreamBuf();
    }

    List<Event> feed(int dir, byte[] chunk, int off, int length) {
        List<Event> out = new ArrayList<>();
        if (chunk == null || length <= 0) return out;
        StreamBuf s = streams[dir];
        s.append(chunk, off, length);
        Map<Integer, Integer> anchors = (dir == DIR_UP) ? UP_MIN : DOWN_MIN;
        int heartbeat = (dir == DIR_UP) ? 1 : 2;

        int offset = 0;
        while (s.len - offset >= HEADER_SIZE) {
            int bodyLen = readInt(s.data, offset);
            int msgId = readInt(s.data, offset + 4);
            int start = offset + HEADER_SIZE;
            int end = start + bodyLen;

            if (bodyLen < 0 || bodyLen > MAX_BODY || msgId <= 0 || msgId >= 65536) {
                s.aligned = false;
                offset += 1;
                continue;
            }
            if (!s.aligned) {
                boolean isHb = (msgId == heartbeat && bodyLen == 12);
                Integer minLen = anchors.get(msgId);
                if (dir == DIR_UP && (msgId == 335 || msgId == 337 || msgId == 369) && bodyLen != minLen) {
                    offset++;
                    continue;
                }
                if (!isHb && (minLen == null || bodyLen < minLen)) {
                    offset += 1;
                    continue;
                }
                if (dir == DIR_UP && (msgId == 311 || msgId == 313) && start < s.len) {
                    int r = s.data[start] & 0xFF;
                    if (r < 1 || r > 15) { offset += 1; continue; }
                }
                if (dir == DIR_DOWN) {
                    if (msgId == 300 && start + 2 <= s.len && readU16(s.data, start) > bodyLen - 2) {
                        offset += 1; continue;
                    }
                    if (msgId == 302) {
                        if (start + 3 <= s.len) {
                            int st = s.data[start + 1] & 0xFF;
                            int rd = s.data[start + 2] & 0xFF;
                            if (!isValidState(st) || rd > 15) { offset += 1; continue; }
                        }
                        if (start + 13 <= s.len && readU16(s.data, start + 11) > 4) {
                            offset += 1; continue;
                        }
                    }
                }
                if (end > s.len) break;
                if (!isHb) {
                    Event probe = decodeSafe(dir, msgId, s.data, start, bodyLen);
                    if (probe == null) {
                        offset += 1;
                        continue;
                    }
                    s.aligned = true;
                    out.add(probe);
                    offset = end;
                    continue;
                }
                s.aligned = true;
                offset = end;
                continue;
            }

            if (end > s.len) break;
            if (msgId != heartbeat) {
                Event ev = decodeSafe(dir, msgId, s.data, start, bodyLen);
                if (ev != null) out.add(ev);
            }
            offset = end;
        }
        s.consume(offset);
        return out;
    }

    static Event decodeSafe(int dir, int msgId, byte[] buf, int off, int len) {
        try {
            return decodeMessage(dir, msgId, buf, off, len);
        } catch (WireException ex) {
            // 开局 300 帧若已解出 banned_bonds / banned_units 或 roster，允许返回部分事件立刻同步禁选与席位
            if (dir == DIR_DOWN && msgId == 300 && ex.partialEvent != null
                && (!ex.partialEvent.bannedBonds.isEmpty() || !ex.partialEvent.bannedUnitBonds.isEmpty() || !ex.partialEvent.players.isEmpty())) {
                return ex.partialEvent;
            }
            return null;
        }
    }

    static Event decodeMessage(int dir, int msgId, byte[] buf, int off, int len) throws WireException {
        Reader r = new Reader(buf, off, len);
        Event ev = null;
        if (dir == DIR_DOWN) {
            if (msgId == 802) {
                ev = parseTeamStatus(r);
            } else if (msgId == 300) {
                ev = parseFullState(r);
            } else if (msgId == 302) {
                ev = parseScene(r, -1, -1, 0);
                r.finish();
            } else if (msgId == 306) {
                ev = parsePreparationEvent(r);
                r.finish();
            } else if (msgId == 354) {
                if (len <= 7 || buf[off + 4] != 0 || buf[off + 5] != 0 || buf[off + 6] != 1) return null;
                r.skip(7);
                ev = parsePreparationEvent(r);
                r.finish();
            } else if (msgId == 310) {
                ev = new Event("runtime");
                parseRuntime(r, ev);
                r.finish();
            } else if (msgId == 328) {
                ev = new Event("board_position");
                ev.seat = r.u8();
                if (ev.seat < 1 || ev.seat > 4) throw new WireException("invalid board seat");
                int count = r.count();
                Map<Integer, Integer> positions = new HashMap<>();
                Map<Integer, int[]> posMetaMap = new HashMap<>();
                for (int i = 0; i < count; i++) {
                    int inst = r.i32();
                    int pos = r.i32();
                    int b0 = r.u8();
                    int b1 = r.u8();
                    positions.put(inst, pos);
                    posMetaMap.put(inst, new int[] { b0, b1 });
                }
                ev.positions.put(ev.seat, positions);
                ev.posMeta.put(ev.seat, posMetaMap);
                ev.wireBondsBySeat.put(ev.seat, readWireBonds(r, ev.rawBonds));
                r.finish();
            } else if (msgId == 344 || msgId == 348) {
                ev = new Event("step");
                int count = msgId == 344 ? r.count() : 1;
                for (int i = 0; i < count; i++) {
                    int seq = r.i32();
                    r.i32(); // duration in ms
                    ev.steps.add(readStep(r, seq));
                }
                r.finish();
            } else if (msgId == 366) {
                int uid = r.u8(), code = r.i16();
                if (uid < 1 || uid > 4) return null;
                if (code == 1 || code == 2) {
                    ev = new Event("broadcast_milestone");
                    ev.seat = uid;
                    ev.milestoneCode = code;
                    int strings = r.count();
                    ev.milestoneArgs = new ArrayList<>(strings);
                    for (int i = 0; i < strings; i++) ev.milestoneArgs.add(r.str());
                } else if (code >= 7 && code <= 9) {
                    ev = new Event("boss_ratio");
                    ev.bossMilestonePctBySeat.put(uid, code == 7 ? 20 : code == 8 ? 50 : 80);
                    int strings = r.count();
                    for (int i = 0; i < strings; i++) r.skipStr();
                } else {
                    return null;
                }
                r.skipFixedList(4);
                r.finish();
            } else {
                return null;
            }
        } else {
            if (msgId == 303) {
                ev = new Event("spawn_plan");
                int cnt = r.count();
                for (int i = 0; i < cnt; i++) ev.spawnPreviews.add(parseSpawnPreview(r));
                r.finish();
            } else if (msgId == 311) {
                ev = new Event("self_finish");
                int round = r.u8();
                if (round < 1 || round > 15) throw new WireException("self_finish round out of range");
                ev.round = round;
                ev.fromRejoin = r.bool();
                List<Integer> escapedIds = r.readInts();
                List<Integer> tokenIds = r.readInts();
                ev.selfEscapedIds.addAll(escapedIds);
                ev.selfEscapedTokenIds.addAll(tokenIds);
                ev.selfEscapedCount = escapedIds.size() + tokenIds.size();
                int killCount = r.count();
                for (int i = 0; i < killCount; i++) {
                    ev.selfKillAttackers.put(r.i32(), r.i32());
                    r.skip(1);
                }
                readCharStatus(r, ev);
                r.finish();
            } else if (msgId == 313) {
                ev = parseHelpFinish(r);
                r.finish();
            } else if (msgId == 335) {
                ev = new Event("self_kill");
                int enemy = r.i32(), attacker = r.i32(), source = r.u8();
                if (enemy <= 0 || source > 32) throw new WireException("invalid self kill");
                ev.selfKillAttackers.put(enemy, attacker);
                r.finish();
            } else if (msgId == 337 || msgId == 369) {
                ev = new Event(msgId == 337 ? "self_escape" : "help_escape");
                int enemy = r.i32(), token = r.u8();
                if (enemy <= 0 || token > 1) throw new WireException("invalid escape");
                ev.escapedEnemies.add(new EscapedEnemy(0, enemy, token == 1, "", false));
                r.finish();
            } else if (msgId == 339) {
                ev = new Event("bond_stack");
                ev.sourceInstId = r.i32();
                ev.reqSeq = r.u16();
                int count = r.u16();
                if (count > 64) throw new WireException("too many bond updates");
                r.ensure(count * 6);
                for (int i = 0; i < count; i++)
                    ev.stackUpdates.add(new int[] {r.u8(), r.u8(), r.u16(), r.u16()});
                r.finish();
            } else if (msgId == 341) {
                ev = new Event("uplink");
                int seq = r.i32();
                ev.seat = r.u8();
                ev.steps.add(readStep(r, seq));
                r.finish();
            } else if (msgId == 371) {
                ev = new Event("self_battle_info");
                ev.round = r.u8();
                if (ev.round < 1 || ev.round > 15) throw new WireException("invalid battle info round");
                readCharStatus(r, ev);
                int count = r.count();
                for (int i = 0; i < count; i++) ev.charInfo.put(r.i32(), new int[] {r.i32(), r.i32()});
                r.finish();
            } else if (msgId == 367) {
                ev = new Event("help_kill");
                int instId = r.i32();
                boolean isToken = r.bool();
                int killer = r.u8();
                ev.helpKills.add(new HelpKill(instId, isToken, killer, 0, "", r.i32(), r.u8()));
                r.finish();
            } else {
                return null;
            }
        }
        if (ev != null) ev.messageId = msgId;
        return ev;
    }

    private static Step readStep(Reader r, int seq) throws WireException {
        Step step = new Step(seq);
        int count = r.count();
        for (int i = 0; i < count; i++) {
            step.ops.add(r.u8());
            step.params.add(r.readInts());
        }
        return step;
    }

    private static void readCharStatus(Reader r, Event ev) throws WireException {
        int count = r.count();
        for (int i = 0; i < count; i++) ev.charStatus.put(r.i32(), new int[] {r.u8(), r.u8(), r.u8()});
    }

    private static void readBannedUnit(Reader r, Map<String, List<Integer>> units) throws WireException {
        String bond = r.str();
        List<Integer> ids = units.computeIfAbsent(bond, k -> new ArrayList<>());
        int count = r.count();
        for (int i = 0; i < count; i++) {
            int id = r.u16();
            if (!ids.contains(id)) ids.add(id);
        }
    }

    private static Event parseTeamStatus(Reader r) throws WireException {
        Event ev = new Event("team_status");
        r.skip(11);
        ev.modeId = r.str();
        r.skipStr();
        int monsters = r.count();
        for (int i = 0; i < monsters; i++) r.skipStr();
        r.skipStr();
        int players = r.count();
        if (players > 8) throw new WireException("team exceeds eight players");
        for (int i = 0; i < players; i++) {
            for (int k = 0; k < 7; k++) r.skipStr();
            r.skip(1);
            r.skipStr();
            r.skip(1);
            int titles = r.count();
            for (int k = 0; k < titles; k++) r.skipStr();
            r.skipStr();
            r.skip(15);
            int current = r.u8();
            Map<String, List<Integer>> selected = null, fallback = null;
            int options = r.count();
            for (int k = 0; k < options; k++) {
                int option = r.u8();
                int count = r.count();
                Map<String, List<Integer>> rows = new LinkedHashMap<>();
                for (int n = 0; n < count; n++) readBannedUnit(r, rows);
                if (!rows.isEmpty() && fallback == null) fallback = rows;
                if (!rows.isEmpty() && option == current && selected == null) selected = rows;
            }
            r.skipFixedList(2);
            if (selected == null) selected = fallback;
            if (selected == null) continue;
            for (Map.Entry<String, List<Integer>> row : selected.entrySet()) {
                List<Integer> ids = ev.bannedUnits.computeIfAbsent(row.getKey(), k -> new ArrayList<>());
                for (Integer id : row.getValue()) if (!ids.contains(id)) ids.add(id);
                if (!row.getKey().isEmpty() && !ev.bannedBonds.contains(row.getKey())) ev.bannedBonds.add(row.getKey());
            }
        }
        return ev;
    }

    private static Event parseFullState(Reader r) throws WireException {
        Event partial = new Event("phase");
        partial.messageId = 300;
        // _roster
        partial.modeId = r.str();
        partial.stageId = r.str();
        partial.bossId = r.str();
        partial.hiddenBossId = r.str();
        partial.stageSeed = r.i32();
        partial.selfUid = r.u8();
        int banCnt = r.count();
        for (int i = 0; i < banCnt; i++) partial.bannedBonds.add(r.str());

        try {
            int playerCnt = r.count();
            if (playerCnt > 4) throw new WireException("player roster exceeds 4");
            for (int i = 0; i < playerCnt; i++) {
                r.skipStr(); // account
                int uid = r.i8();
                if (uid < 1 || uid > 4 || partial.players.containsKey(uid)) {
                    throw new WireException("invalid player seat");
                }
                int slotCnt = r.count();
                Map<String, List<String>> seatBonds = new HashMap<>();
                List<SquadSlot> seatSlots = new ArrayList<>(slotCnt);
                for (int j = 0; j < slotCnt; j++) {
                    // _SQUAD_SLOT: chess_id, char_id, tmpl_id, cultivate_id, uniequip_id, skin_id, slot_type, potential_rank, raw_skill_index, list(str bonds), is_banned
                    String chessId = r.str();
                    String charId = r.str();
                    String tmplId = r.str();
                    String cultivateId = r.str();
                    String uniequipId = r.str();
                    String skinId = r.str();
                    int slotType = r.u8();
                    int potentialRank = r.u8();
                    int rawSkillIndex = r.u8();
                    int skillIndex = (rawSkillIndex >= 0 && rawSkillIndex <= 2) ? (rawSkillIndex + 1) : 0;
                    int potential = (potentialRank >= 0 && potentialRank <= 5) ? (potentialRank + 1) : 0;
                    int bCnt = r.count();
                    List<String> bList = bCnt > 0 ? new ArrayList<String>(bCnt) : Collections.<String>emptyList();
                    for (int b = 0; b < bCnt; b++) {
                        String bid = r.str();
                        if (bCnt > 0 && !bid.isEmpty()) bList.add(bid);
                    }
                    boolean isBanned = r.bool();
                    if (!charId.isEmpty() || !chessId.isEmpty()) {
                        seatSlots.add(new SquadSlot(
                            chessId, charId, tmplId, cultivateId, uniequipId, skinId,
                            slotType, potential, skillIndex, bList, isBanned
                        ));
                    }
                    if (!bList.isEmpty()) {
                        if (!chessId.isEmpty()) seatBonds.put(chessId, bList);
                        if (!charId.isEmpty()) seatBonds.put(charId, bList);
                    }
                }
                // Presence of a fully decoded empty squad clears a prior roster.
                // A truncated slot list never reaches this point.
                partial.squadBondsBySeat.put(uid, seatBonds);
                partial.squadSlotsBySeat.put(uid, seatSlots);
                r.skipStr();
                String nickname = r.str();
                partial.players.put(uid, nickname);
                // ('str','str','str','str','str', 5, 'str', 1, 'str')
                for (int k = 0; k < 5; k++) r.skipStr();
                r.skip(5);
                r.skipStr();
                r.skip(1);
                r.skipStr();
                // Read the whole row before accepting it. Other seats can have
                // different DIY bans, and a truncated row is not an empty row.
                int buCnt = r.count();
                Map<String, List<Integer>> seatBans = new LinkedHashMap<>();
                for (int u = 0; u < buCnt; u++) {
                    readBannedUnit(r, seatBans);
                }
                if (uid == partial.selfUid) {
                    partial.ownBansReceived = true;
                    partial.bannedUnits.putAll(seatBans);
                    partial.bannedUnitBonds.addAll(seatBans.keySet());
                }
            }

            long[] header = parseSceneHeader(r);
            Event scene = parseScene(r, (int)header[0], (int)header[1], header[2]);
            // trailing enemy_types list(str)
            int etCnt = r.count();
            for (int i = 0; i < etCnt; i++) r.skipStr();
            r.finish();
            scene.modeId = partial.modeId;
            scene.stageId = partial.stageId;
            scene.bossId = partial.bossId;
            scene.hiddenBossId = partial.hiddenBossId;
            scene.stageSeed = partial.stageSeed;
            scene.selfUid = partial.selfUid;
            scene.bannedBonds.addAll(partial.bannedBonds);
            scene.bannedUnits.putAll(partial.bannedUnits);
            scene.ownBansReceived = partial.ownBansReceived;
            scene.bannedUnitBonds.addAll(partial.bannedUnitBonds);
            scene.players.putAll(partial.players);
            scene.squadBondsBySeat.putAll(partial.squadBondsBySeat);
            scene.squadSlotsBySeat.putAll(partial.squadSlotsBySeat);
            return scene;
        } catch (WireException ex) {
            ex.partialEvent = partial;
            throw ex;
        }
    }

    private static long[] parseSceneHeader(Reader r) throws WireException {
        r.skip(1); // signed byte
        int state = r.u8();
        int round = r.u8();
        long deadline = r.i64();
        if (round > 15) throw new WireException("scene round out of range");
        if (!isValidState(state)) throw new WireException("unknown scene state");
        return new long[] { state, round, deadline };
    }

    private static Event parseScene(Reader r, int stateArg, int roundArg, long deadline) throws WireException {
        int state = stateArg;
        int round = roundArg;
        if (state < 0) {
            long[] hdr = parseSceneHeader(r);
            state = (int)hdr[0];
            round = (int)hdr[1];
            deadline = hdr[2];
        }
        Event ev = new Event("phase");
        ev.forceEndTs = Math.max(0L, deadline);
        ev.round = round;
        ev.phase = PHASES.containsKey(state) ? PHASES.get(state) : "other";

        parseRuntime(r, ev);

        int prevCnt = r.count();
        for (int i = 0; i < prevCnt; i++) ev.spawnPreviews.add(parseSpawnPreview(r));

        // _SP_PREPARATION list
        int spCnt = r.count();
        for (int i = 0; i < spCnt; i++) skipSpPreparation(r);

        // preparations list：提取 4 名玩家当前商店本数（level）与血量
        int prepCnt = r.count();
        for (int i = 0; i < prepCnt; i++) parsePreparationInto(r, ev);

        // boss_rounds list
        int brCnt = r.count();
        for (int i = 0; i < brCnt; i++) parseBossRound(r, ev);

        // spawn_groups
        skipSpawnGroups(r);

        // escaped_enemies blocks
        int escBlockCnt = r.count();
        for (int i = 0; i < escBlockCnt; i++) {
            ev.hasEscapedSection = true;
            ev.escapedEnemies.clear();
            int eeCnt = r.count();
            for (int j = 0; j < eeCnt; j++) ev.escapedEnemies.add(parseEscapedEnemy(r));
            // list(DEPLOYMENT + list(CHAR_BATTLE_STATUS))
            int depCnt = r.count();
            for (int d = 0; d < depCnt; d++) {
                parseDeploymentBonds(r, ev);
                r.skipFixedList(7);
            }
        }

        // boss_hp & boss_spawns blocks
        int bossBlockCnt = r.count();
        for (int i = 0; i < bossBlockCnt; i++) {
            r.skip(1);
            ev.bossHp = r.i32();
            r.skip(2);
            int sgCnt = r.count();
            for (int g = 0; g < sgCnt; g++) {
                r.skip(1); // player
                skipSpawnGroup(r);
            }
            int depCnt = r.count();
            for (int d = 0; d < depCnt; d++) parseDeploymentBonds(r, ev);
        }

        // last_hp_cost: list(B + h)
        int costCnt = r.count();
        for (int i = 0; i < costCnt; i++) {
            int seat = r.u8();
            int cost = r.i16();
            if (seat >= 1 && seat <= 4 && cost >= 0) {
                Integer prev = ev.lastHpCostBySeat.get(seat);
                ev.lastHpCostBySeat.put(seat, prev == null ? cost : Math.max(prev, cost));
            }
        }

        // boss_records
        int recOuter = r.count();
        for (int i = 0; i < recOuter; i++) {
            r.skip(1);
            int recInner = r.count();
            for (int j = 0; j < recInner; j++) {
                r.skipStr();
                boolean defeated = r.bool(), isHidden = r.bool();
                if (defeated) {
                    ev.anyBossDefeated = true;
                    ev.defeatedBossRounds.add(isHidden ? 15 : 14);
                }
            }
        }

        // global_effects: list(str + i)
        skipSpecialEffects(r);
        return ev;
    }

    private static void parseRuntime(Reader r, Event ev) throws WireException {
        int count = r.count();
        if (count > 4) throw new WireException("runtime exceeds 4 slots");
        for (int i = 0; i < count; i++) {
            int uid = r.u8();
            boolean finished = r.bool();
            int conn = r.u8();
            int shopLv = r.u8();
            int hp = r.i16();
            int state = r.u8();
            int streak = r.u8();
            r.skip(2);
            int bossDmg = r.i32();
            if (uid >= 1 && uid <= 4) {
                ev.connStateBySeat.put(uid, conn);
                ev.gameStateBySeat.put(uid, state);
                ev.finishedBySeat.put(uid, finished);
                ev.hpBySeat.put(uid, hp);
                ev.bossDamageBySeat.put(uid, bossDmg);
                ev.runtimeShopLevels.put(uid, shopLv);
                ev.streakBySeat.put(uid, hp <= 0 && finished ? 0 : streak);
            }
        }
    }

    private static SpawnPreview parseSpawnPreview(Reader r) throws WireException {
        int type = r.u8();
        String enemyId = r.str();
        int actionIdx = r.i8();
        int count = r.u8();
        int roundNum = r.u8();
        return new SpawnPreview(type, enemyId, actionIdx, count, roundNum);
    }

    private static EscapedEnemy parseEscapedEnemy(Reader r) throws WireException {
        int owner = r.u8();
        String enemyId = r.str();
        int instId = r.i32();
        boolean isToken = r.bool();
        boolean isSpecial = r.bool();
        return new EscapedEnemy(owner, instId, isToken, enemyId, isSpecial);
    }

    private static Event parsePreparationEvent(Reader r) throws WireException {
        Event ev = new Event("preparation");
        ev.seat = r.u8();
        ev.hp = r.i16();
        ev.round = r.u8();
        int level = r.u8();
        if (ev.seat >= 1 && ev.seat <= 4) {
            if (level >= 1 && level <= 6) ev.shopLevelBySeat.put(ev.seat, level);
            if (ev.hp >= 0) ev.hpBySeat.put(ev.seat, ev.hp);
        }
        parsePreparationBodyAfterLevel(r, ev.seat, ev.round, ev);
        return ev;
    }

    private static void parsePreparationInto(Reader r, Event ev) throws WireException {
        int seat = r.u8();
        int hp = r.i16();
        int round = r.u8();
        int level = r.u8();
        if (seat >= 1 && seat <= 4) {
            if (level >= 1 && level <= 6) ev.shopLevelBySeat.put(seat, level);
            if (hp >= 0 && !ev.hpBySeat.containsKey(seat)) ev.hpBySeat.put(seat, hp);
        }
        parsePreparationBodyAfterLevel(r, seat, round, ev);
    }

    private static void parsePreparationBodyAfterLevel(Reader r, int seat, int round, Event ev) throws WireException {
        int coin = r.u8();
        r.skip(2);
        int goodsType = r.u8(), free = r.u8(), special = r.u8();
        List<int[]> goods = new ArrayList<>();
        for (int i = r.count(); i > 0; i--)
            goods.add(new int[] { r.u8(), r.u8(), r.u16(), r.u8() == 0 ? 0 : 1 });
        int refreshSeq = r.u8();
        // pieces: inst(i32) + ints(attached equip inst_ids) + chessIdent(u16) + 3 bytes
        int pCnt = r.count();
        List<Integer> pieceOrder = pCnt > 0 ? new ArrayList<Integer>(pCnt) : Collections.<Integer>emptyList();
        Map<Integer, Integer> pieceByInst = pCnt > 0 ? new HashMap<Integer, Integer>(pCnt * 2) : null;
        Map<Integer, List<Integer>> pieceEquipsByInst = pCnt > 0 ? new HashMap<Integer, List<Integer>>(pCnt * 2) : null;
        for (int i = 0; i < pCnt; i++) {
            int inst = r.i32();
            List<Integer> attached = r.readInts();
            int chessIdent = r.u16();
            r.skip(3);
            if (pieceByInst != null) {
                pieceOrder.add(inst);
                pieceByInst.put(inst, chessIdent);
                if (!attached.isEmpty()) {
                    pieceEquipsByInst.put(inst, attached);
                }
            }
        }
        // equips & traps: inst(i32) + ident(u16)
        List<Integer> equips = new ArrayList<>();
        Map<Integer, Integer> equipIdentByInst = new HashMap<>();
        int eqCnt = r.count();
        for (int i = 0; i < eqCnt; i++) {
            int inst = r.i32();
            int ident = r.u16();
            equips.add(ident);
            equipIdentByInst.put(inst, ident);
        }
        Map<Integer, Integer> traps = new HashMap<>();
        int trCnt = r.count();
        for (int i = 0; i < trCnt; i++) {
            int inst = r.i32();
            int ident = r.u16();
            equips.add(ident);
            equipIdentByInst.put(inst, ident);
            traps.put(inst, ident);
        }
        // positions: inst(i32) + position(i32) + b0(u8) + b1(u8)
        int posCnt = r.count();
        Map<Integer, Integer> posByInst = posCnt > 0 ? new HashMap<Integer, Integer>(posCnt * 2) : Collections.<Integer, Integer>emptyMap();
        Map<Integer, int[]> posMetaByInst = posCnt > 0 ? new HashMap<Integer, int[]>(posCnt * 2) : Collections.<Integer, int[]>emptyMap();
        for (int i = 0; i < posCnt; i++) {
            int inst = r.i32();
            int pos = r.i32();
            int b0 = r.u8();
            int b1 = r.u8();
            if (posCnt > 0) {
                posByInst.put(inst, pos);
                posMetaByInst.put(inst, new int[] { b0, b1 });
            }
        }
        boolean hasPackedBoard = hasPackedBoardPositions(posByInst);
        List<Integer> deployed = new ArrayList<>();
        if (seat >= 1 && seat <= 4) {
            ev.positions.put(seat, posByInst);
            ev.posMeta.put(seat, posMetaByInst);
            ev.pieceIds.put(seat, pieceByInst != null ? pieceByInst : Collections.<Integer, Integer>emptyMap());
            ev.pieceEquipsBySeat.put(seat, pieceEquipsByInst != null ? pieceEquipsByInst : Collections.<Integer, List<Integer>>emptyMap());
            ev.equipInstToIdentBySeat.put(seat, equipIdentByInst);
            ev.trapsBySeat.put(seat, traps);
            ev.shopGoodsBySeat.put(seat, goods);
            ev.refreshSeqBySeat.put(seat, refreshSeq);
            ev.goodsTypeBySeat.put(seat, goodsType);
            ev.specialRefreshBySeat.put(seat, special);
            List<SeatPiece> deployedPieces = new ArrayList<>();
            List<SeatPiece> benchPieces = new ArrayList<>();
            for (int i = 0; i < pieceOrder.size(); i++) {
                int inst = pieceOrder.get(i);
                Integer cid = pieceByInst != null ? pieceByInst.get(inst) : null;
                if (cid == null) continue;
                List<Integer> attachedInsts = pieceEquipsByInst != null ? pieceEquipsByInst.get(inst) : null;
                List<Integer> attachedIdents = Collections.emptyList();
                if (attachedInsts != null && !attachedInsts.isEmpty()) {
                    attachedIdents = new ArrayList<>(attachedInsts.size());
                    for (int j = 0; j < attachedInsts.size(); j++) {
                        Integer eqInst = attachedInsts.get(j);
                        if (eqInst == null) continue;
                        Integer eqIdent = equipIdentByInst.get(eqInst);
                        if (eqIdent != null) attachedIdents.add(eqIdent);
                    }
                }
                SeatPiece sp = new SeatPiece(cid, attachedIdents);
                Integer posVal = posByInst.get(inst);
                if (isDeployedPosition(posVal, hasPackedBoard)) {
                    deployed.add(cid);
                    deployedPieces.add(sp);
                } else {
                    benchPieces.add(sp);
                }
            }
            ev.deployedChessBySeat.put(seat, deployed);
            ev.equipIdentsBySeat.put(seat, equips);
            ev.deployedPiecesBySeat.put(seat, deployedPieces);
            ev.benchPiecesBySeat.put(seat, benchPieces);
        }
        // 7-byte server bond records: b0=active, b1..b2(>H)=baseStacks, b3..b4(>H)=tempStacks, b5=identifier(1..26), b6=opCount
        List<String> rawShopBonds = new ArrayList<>();
        List<WireBond> shopBonds = readWireBonds(r, rawShopBonds);
        storeBonds(ev, seat, round, shopBonds);
        if (seat >= 1 && seat <= 4 && !rawShopBonds.isEmpty() && shopBonds.isEmpty()) {
            ev.wireBondsBySeat.put(seat, shopBonds); // 有记录且全为零，不用库存回填。
        }
        ev.rawShopBondsBySeat.put(seat, rawShopBonds);
        // _PREPARATION_BEFORE_ENEMIES[-2:] = (('list', (('list', _SP_PREPARE_SLOT), 'str')), 1)
        int outer = r.count();
        for (int i = 0; i < outer; i++) {
            skipSpPrepareSlots(r);
            r.skipStr();
        }
        r.skip(1);
        // enemies
        int eCnt = r.count();
        for (int i = 0; i < eCnt; i++) {
            r.skip(4);
            r.skipStr();
            r.skip(6);
        }
        // _PREPARATION_AFTER_ENEMIES = (('list', (3,)), 1, ('list', (5, 'str', ('list', (4,)))))
        r.skipFixedList(3);
        r.skip(1);
        int afterCnt = r.count();
        for (int i = 0; i < afterCnt; i++) {
            r.skip(5);
            r.skipStr();
            r.skipFixedList(4);
        }
        skipSpecialEffects(r);
        String skillId = r.str();
        if (seat >= 1 && seat <= 4) {
            ev.skillIdBySeat.put(seat, skillId);
        }
        int[] reminder = {round, coin, free, r.u8(), r.u8(), r.u8(), r.u8(), r.u8(), r.i32(), r.i32()};
        if (seat >= 1 && seat <= 4) ev.reminders.put(seat, reminder);
    }

    private static void skipSpPrepareSlots(Reader r) throws WireException {
        int cnt = r.count();
        for (int i = 0; i < cnt; i++) {
            r.skipStr();
            r.skip(2);
        }
    }

    private static void skipSpPreparation(Reader r) throws WireException {
        skipSpPrepareSlots(r);
        r.skipFixedList(2);
        r.skipStr();
        r.skip(10);
    }

    private static List<WireBond> readWireBonds(Reader r) throws WireException {
        return readWireBonds(r, null);
    }

    private static List<WireBond> readWireBonds(Reader r, List<String> raw) throws WireException {
        int count = r.count();
        List<WireBond> bonds = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            int activeFlag = r.u8(), base = r.u16(), temp = r.u16();
            boolean active = activeFlag != 0;
            int stacks = base + temp;
            int id = r.u8(), ops = r.u8();
            if (raw != null) {
                long bits = ((long) activeFlag << 48) | ((long) base << 32) | ((long) temp << 16) | (id << 8) | ops;
                // 保留前导零，固定输出 7 字节原始记录。
                raw.add(Long.toHexString((1L << 56) | bits).substring(1));
            }
            String bondId = bondId(id);
            if (bondId != null) {
                for (int j = bonds.size() - 1; j >= 0; j--) {
                    if (bondId.equals(bonds.get(j).bondId)) { bonds.remove(j); break; }
                }
                // A zero row explicitly revokes this ID. Keep it until the
                // state layer has applied the board patch or full snapshot.
                bonds.add(new WireBond(bondId, base, temp, Math.min(999, stacks), ops, active));
            }
        }
        return bonds;
    }

    private static void storeBonds(Event ev, int seat, int round, List<WireBond> bonds) {
        if (seat >= 1 && seat <= 4 && !bonds.isEmpty()) {
            ev.wireBondsBySeat.put(seat, bonds);
            ev.bondObservations.add(new BondObservation(seat, round, bonds));
        }
    }

    private static void parseDeploymentBonds(Reader r, Event ev) throws WireException {
        int seat = r.u8();
        int cc = r.count();
        for (int i = 0; i < cc; i++) {
            r.skip(4);
            r.skipFixedList(4);
            r.skip(5);
        }
        r.skipFixedList(6);
        r.skipFixedList(6);
        r.skipFixedList(10);
        storeBonds(ev, seat, ev.round, readWireBonds(r));
    }

    private static void parseBossRound(Reader r, Event ev) throws WireException {
        boolean hidden = r.bool();
        String planBossId = r.str();
        if (planBossId != null && !planBossId.isEmpty()) {
            ev.bossPlanIds.put(hidden, planBossId);
        }
        r.skip(2);
        Map<Integer, List<Integer>> groups = new java.util.TreeMap<>();
        int count = r.count();
        for (int i = 0; i < count; i++) {
            int group = r.u8(), size = r.count();
            List<Integer> seats = new ArrayList<>();
            for (int j = 0; j < size; j++) {
                int seat = r.u8();
                if (seat >= 1 && seat <= 4) seats.add(seat);
            }
            groups.put(group, seats);
        }
        ev.bossGroups.put(hidden, groups);
    }

    private static void skipSpawnGroups(Reader r) throws WireException {
        int pCnt = r.count();
        for (int i = 0; i < pCnt; i++) {
            r.skip(1);
            int gCnt = r.count();
            for (int j = 0; j < gCnt; j++) skipSpawnGroup(r);
        }
    }

    private static void skipSpawnGroup(Reader r) throws WireException {
        r.skipStr();
        r.skip(5); // action_index(b) + effect_id(i)
        r.skipIntsAndCount();
    }

    private static void skipSpecialEffects(Reader r) throws WireException {
        int cnt = r.count();
        for (int i = 0; i < cnt; i++) {
            r.skipStr();
            r.skip(4);
        }
    }

    private static Event parseHelpFinish(Reader r) throws WireException {
        int round = r.u8();
        if (round < 1 || round > 15) throw new WireException("help_finish round out of range");
        Event ev = new Event("help_finish");
        ev.round = round;
        ev.fromRejoin = r.bool();
        int escCnt = r.count();
        for (int i = 0; i < escCnt; i++) ev.escapedEnemies.add(parseEscapedEnemy(r));
        int killCnt = r.count();
        for (int i = 0; i < killCnt; i++) {
            int killer = r.u8();
            EscapedEnemy ee = parseEscapedEnemy(r);
            ev.helpKills.add(new HelpKill(ee.instanceId, ee.isToken, killer, ee.owner, ee.enemyId, r.i32(), r.u8(), ee.isSpecial));
        }
        return ev;
    }

    private static boolean isValidState(int st) {
        return (st >= 0 && st <= 9) || (st >= 100 && st <= 104);
    }

    private static int readU16(byte[] b, int o) { return ((b[o] & 0xFF) << 8) | (b[o + 1] & 0xFF); }
    private static int readInt(byte[] b, int o) {
        return ((b[o] & 0xFF) << 24) | ((b[o + 1] & 0xFF) << 16) | ((b[o + 2] & 0xFF) << 8) | (b[o + 3] & 0xFF);
    }

    static final class WireException extends Exception {
        Event partialEvent;
        WireException(String msg) { super(msg); }
    }

    private static final class Reader {
        private final byte[] buf;
        private int pos;
        private final int end;

        Reader(byte[] buf, int off, int len) {
            this.buf = buf;
            this.pos = off;
            this.end = off + len;
        }

        private void ensure(int n) throws WireException {
            if (n < 0 || pos + n > end) throw new WireException("unexpected EOF");
        }

        void skip(int n) throws WireException { ensure(n); pos += n; }
        int u8() throws WireException { ensure(1); return buf[pos++] & 0xFF; }
        int i8() throws WireException { ensure(1); return buf[pos++]; }
        boolean bool() throws WireException { return u8() != 0; }
        int i16() throws WireException {
            ensure(2);
            int v = ((buf[pos] & 0xFF) << 8) | (buf[pos + 1] & 0xFF);
            pos += 2;
            return (short) v;
        }
        int u16() throws WireException {
            ensure(2);
            int v = ((buf[pos] & 0xFF) << 8) | (buf[pos + 1] & 0xFF);
            pos += 2;
            return v;
        }
        long i64() throws WireException { return ((long)i32() << 32) | (i32() & 0xFFFFFFFFL); }
        int i32() throws WireException {
            ensure(4);
            int v = ((buf[pos] & 0xFF) << 24) | ((buf[pos + 1] & 0xFF) << 16)
                | ((buf[pos + 2] & 0xFF) << 8) | (buf[pos + 3] & 0xFF);
            pos += 4;
            return v;
        }
        int count() throws WireException {
            int c = u16();
            if (c > end - pos) throw new WireException("collection exceeds body");
            return c;
        }
        String str() throws WireException {
            int n = count();
            ensure(n);
            String s = new String(buf, pos, n, StandardCharsets.UTF_8);
            pos += n;
            return s;
        }
        void skipStr() throws WireException { int n = count(); skip(n); }
        List<Integer> readInts() throws WireException {
            int c = count();
            if (c == 0) return Collections.emptyList();
            List<Integer> list = new ArrayList<>(c);
            for (int i = 0; i < c; i++) {
                list.add(i32());
            }
            return list;
        }
        int skipIntsAndCount() throws WireException {
            int c = count();
            skip(c * 4);
            return c;
        }
        void skipFixedList(int elemBytes) throws WireException {
            int c = count();
            skip(c * elemBytes);
        }
        void finish() throws WireException {
            if (pos != end) throw new WireException("trailing unread bytes: " + (end - pos));
        }
    }
}
