package com.prts.stronghold.mobile;

import android.content.SharedPreferences;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

public final class OverlayRoundContinuityTest {
    private static int checks;

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    private static void testLiveBondLayers() {
        BattleCaptureState.resetMatch();
        StrongholdWireDecoder.Event e = new StrongholdWireDecoder.Event("preparation");
        e.round = 4;
        e.seat = 3;
        int[] start = {6, 10, 7, 8};
        StrongholdWireDecoder.Event relay = new StrongholdWireDecoder.Event("step");
        StrongholdWireDecoder.Step step = new StrongholdWireDecoder.Step(83);
        for (int s = 1; s <= 4; s++) {
            List<StrongholdWireDecoder.WireBond> rows = new ArrayList<>();
            rows.add(new StrongholdWireDecoder.WireBond("skillfulShip", start[s-1], s == 4 ? 3 : 2, true));
            if (s == 3) {
                rows.add(new StrongholdWireDecoder.WireBond("preciShip", 10, 2, true));
                rows.add(new StrongholdWireDecoder.WireBond("steadShip", 2, 2, true));
                rows.add(new StrongholdWireDecoder.WireBond("investShip", 4, 1, false));
            }
            e.wireBondsBySeat.put(s, rows);
            step.ops.add(12);
            step.params.add(Arrays.asList(s, 13, 1, 2, 2));
        }
        e.pieceIds.put(3, Collections.singletonMap(73, 88));
        BattleCaptureState.accept(e);
        List<BattleCaptureState.BondStatus> before = BattleCaptureState.getSeatBonds(3);
        check("灵巧7层".equals(OverlayService.companionBondLabel(before.get(1))), "initial active 7 layers, not 2 people");
        step.ops.add(12); step.params.add(Arrays.asList(3, 18, 0, 2, 6));
        step.ops.add(12); step.params.add(Arrays.asList(3, 13, 2, 4, 40));
        relay.steps.add(step);
        BattleCaptureState.accept(relay);
        StrongholdWireDecoder.Event echo = new StrongholdWireDecoder.Event("uplink");
        echo.steps.add(step);
        BattleCaptureState.accept(echo);
        for (int s = 1; s <= 4; s++) {
            List<BattleCaptureState.BondStatus> seat = BattleCaptureState.getSeatBonds(s);
            BattleCaptureState.BondStatus skill = seat.get(s == 3 ? 1 : 0);
            check(skill.stacks == start[s-1] + 2 && skill.tempStacks == 2 && skill.opCount == (s == 4 ? 3 : 2),
                "seat-specific total, no double-counting the relayed step");
        }
        List<BattleCaptureState.BondStatus> live = BattleCaptureState.getSeatBonds(3);
        for (boolean prep : new boolean[]{true, false}) {
            List<BattleCaptureState.BondStatus> chips = OverlayService.companionChips(live, prep, false);
            check(chips.size() == 3 && "精准10层".equals(OverlayService.companionBondLabel(chips.get(0)))
                && "灵巧9层".equals(OverlayService.companionBondLabel(chips.get(1)))
                && "坚守2层".equals(OverlayService.companionBondLabel(chips.get(2))), "prep + combat share the three active chips");
        }
        check(live.get(3).stacks == 4 && before.get(1).stacks == 7, "inactive and previous snapshots are immutable");
        StrongholdWireDecoder.Event gen = new StrongholdWireDecoder.Event("bond_stack");
        gen.sourceInstId = 73;
        gen.stackUpdates.add(new int[]{0, 13, 5, 12});
        BattleCaptureState.accept(gen);
        BattleCaptureState.accept(gen);
        check(BattleCaptureState.getSeatBonds(3).get(0).stacks == 14, "permanent update retains temporary component and reorders");
        StrongholdWireDecoder.Event correction = new StrongholdWireDecoder.Event("board_position");
        correction.seat = 1;
        correction.wireBondsBySeat.put(1, Collections.singletonList(new StrongholdWireDecoder.WireBond("skillfulShip", 3, 2, true)));
        BattleCaptureState.accept(correction);
        BattleCaptureState.accept(echo);
        check(BattleCaptureState.getSeatBonds(1).get(0).stacks == 3, "replayed event must not undo a lower correction");
        StrongholdWireDecoder.Event fourth = new StrongholdWireDecoder.Event("board_position");
        check(OverlayService.hiddenBossPrep(15, "special_prep") && OverlayService.hiddenBossPrep(15, "prep")
            && !OverlayService.hiddenBossPrep(15, "boss"), "hidden boss ribbon distinguishes prep from combat");
        fourth.seat = 4; fourth.round = 4;
        fourth.wireBondsBySeat.put(4, Arrays.asList(
            new StrongholdWireDecoder.WireBond("siracusaShip", 15, 15, 30, 3, true),
            new StrongholdWireDecoder.WireBond("preciShip", 0, 2, true),
            new StrongholdWireDecoder.WireBond("soloShip", 0, 1, true)));
        BattleCaptureState.accept(fourth);
        StrongholdWireDecoder.Event delta = new StrongholdWireDecoder.Event("board_position");
        delta.seat = 4; delta.round = 4; delta.messageId = 328;
        delta.wireBondsBySeat.put(4, Collections.emptyList());
        delta.positions.put(4, Collections.singletonMap(401, 2));
        BattleCaptureState.accept(delta);
        check(BattleCaptureState.getSeatBonds(4).size() == 3, "occupied 328 preserves bonds");
        delta.positions.put(4, Collections.emptyMap());
        BattleCaptureState.accept(delta);
        check(BattleCaptureState.getSeatBonds(4).isEmpty(), "empty 328 clears bonds");
        BattleCaptureState.accept(fourth);
        StrongholdWireDecoder.Event refresh = new StrongholdWireDecoder.Event("preparation");
        refresh.seat = 4; refresh.round = 4;
        refresh.deployedChessBySeat.put(4, Collections.emptyList());
        BattleCaptureState.accept(refresh);
        List<BattleCaptureState.BondStatus> seatFour = BattleCaptureState.getLiveSeatBonds(4);
        check(seatFour.size() == 3 && seatFour.get(0).stacks == 30 && seatFour.get(1).opCount == 2
            && "精准".equals(seatFour.get(1).name) && "独行".equals(seatFour.get(2).name), "shop refresh keeps active secondary bonds and exact stacks");
        StrongholdWireDecoder.Event next = new StrongholdWireDecoder.Event("preparation");
        next.round = 5; next.seat = 1;
        BattleCaptureState.accept(next);
        BattleCaptureState.accept(echo);
        check(BattleCaptureState.getLiveSeatBonds(3).get(0).stacks == 12, "next round expires temporary layers even before the seat refreshes");
        JSONObject archived = new JSONObject(BattleCaptureState.json()).getJSONObject("round_lineups").getJSONObject("4")
            .getJSONObject("3").getJSONArray("active_bonds").getJSONObject(0);
        check(archived.getInt("stacks") == 14 && archived.getInt("count") == 2, "archive keeps the original round, not the next or the peak");
        BattleCaptureState.resetMatch();
    }

    private static void testOverlayGeometry() {
        int[][] screens = {
            // 宽、高、安全边距、左框 x/y、行距、第一张商店卡 x/y/宽/高
            {1920,1080,0,150,207,126,191,774,233,295},
            {2000,899,97,222,172,105,464,644,194,246},
            {2400,1080,115,265,207,126,556,774,233,295},
            {2520,1080,175,325,207,126,616,774,233,295},
            // 平板 16:10 (excessY=160 -> +80) 与 4:3 (excessY=384 -> +192) 自动居中补偿
            {2560,1600,0,200,356,168,255,1192,311,393},
            {2048,1536,0,160,413,135,204,1209,249,315}
        };
        for (int[] row : screens) {
            AndroidOverlayGeometry.ScreenLayout layout = AndroidOverlayGeometry.computeScreenLayout(row[0], row[1], 0, 0, -1);
            check(layout.gameLeft == row[2] && layout.gameH == row[1], "viewport " + row[0]);
            check(AndroidOverlayGeometry.leftCompanionX(layout) == row[3]
                && AndroidOverlayGeometry.leftCompanionSlotY(layout, 0) == row[4]
                && AndroidOverlayGeometry.leftCompanionSlotPitch(layout) == row[5], "companion " + row[0]);
            AndroidOverlayGeometry.RectInt first = AndroidOverlayGeometry.computeShopSlotRect(layout, 0);
            check(first.x == row[6] && first.y == row[7] && first.width == row[8] && first.height == row[9], "shop " + row[0]);
            AndroidOverlayGeometry.RectInt bounds = AndroidOverlayGeometry.computeShopStripBounds(layout);
            AndroidOverlayGeometry.RectInt last = AndroidOverlayGeometry.computeShopSlotRect(layout, 5);
            check(bounds.x == first.x - 6 && bounds.y == first.y - 6
                && bounds.x + bounds.width == Math.min(row[0], last.x + last.width + 6)
                && bounds.y + bounds.height == Math.min(row[1], first.y + first.height + 6), "shop strip bounds");
        }
        for (int slot = 0; slot < 6; slot++) check(AndroidOverlayGeometry.resolveVisualShopSlot(slot) == 5-slot, "slot reversal");
        // 超宽屏+挖孔取 max(cutout, ultraWide)，不再被单侧小挖孔短路导致暴偏
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, -1) == 97, "ultra-wide + cutout takes max");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2640, 1080, 120, 0, -1) == 235, "22:9 + notch takes ultra-wide safe zone");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2316, 904, 100, 0, -1) == 249, "23:9 cover screen + notch takes ultra-wide safe zone");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2400, 1080, 120, 0, -1) == 120, "20:9 deep notch still honored");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, 0) == 0, "manual zero");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 13, 62, 7) == 140, "manual margin");
        check(AndroidOverlayGeometry.resolveHorizontalInset(2000, 899, 500, 0, -1) == 240, "cutout cap");
        // 大折叠近方/竖偏内屏判为宽画布 HUD，普通手机竖屏/折叠窄外屏保持缩球模式
        check(AndroidOverlayGeometry.isWideHudCanvas(2000, 2000, 3.0f), "foldable 1:1 inner screen enables wide HUD");
        check(AndroidOverlayGeometry.isWideHudCanvas(1812, 2176, 3.0f), "foldable portrait-biased inner screen enables wide HUD");
        check(!AndroidOverlayGeometry.isWideHudCanvas(1080, 2400, 3.0f), "phone portrait stays compact ball mode");
        check(!AndroidOverlayGeometry.isWideHudCanvas(904, 2316, 2.75f), "foldable narrow cover portrait stays ball mode");
        check(OverlayService.normalizeCutoutMarginPct(-5) == -1 && OverlayService.normalizeCutoutMarginPct(19) == 12
            && OverlayService.normalizeCutoutMarginPct(0) == 0, "margin preference limits");
        for (String phase : Arrays.asList("idle", "lobby", "end", "result"))
            check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("dps", phase, 15, true, true)), phase);
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "settle", 6, true, false)),
                "regular finish banner keeps leak rows");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "settle", 14, true, false))
                && "dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "settle", 13, true, true)),
                "boss settlement retains damage rows");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("bonds", "settle", 6, true, false))
                && "off".equals(OverlayService.resolveEffectiveLeftCompanionView("off", "settle", 6, true, false)),
                "finish respects explicit left mode");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "battle_wait", 5, true, false)), "battle_wait -> leak");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "boss_wait", 13, true, false)), "boss_wait -> dps");
        BattleCaptureState.SeatLeakRow elim1 = new BattleCaptureState.SeatLeakRow(1, "1P", false, 0, 1, 10, 0, 0, 10, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow elim2 = new BattleCaptureState.SeatLeakRow(2, "2P", true, 0, 1, 7, 0, 0, 7, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow alive2 = new BattleCaptureState.SeatLeakRow(2, "2P", true, 7, 1, 7, 0, 0, 7, Collections.<BattleCaptureState.BondStatus>emptyList());
        check(OverlayService.areAllPopulatedSeatsEliminated(Arrays.asList(elim1, elim2)), "all seats eliminated hides left companion on 模拟中断");
        check(!OverlayService.areAllPopulatedSeatsEliminated(Arrays.asList(elim1, alive2)), "at least one alive seat keeps left companion visible");
        BattleCaptureState.LeakSnapshot eliminated = new BattleCaptureState.LeakSnapshot(
                0, 17, 0, 17, Arrays.asList(elim1, elim2), Collections.emptyList());
        BattleCaptureState.TelemetrySnapshot ko = new BattleCaptureState.TelemetrySnapshot(
                true, 8, "settle", 2, 0, 6, 8, null, null, null, false, eliminated, eliminated, null, null);
        check(!OverlayService.canProbeOcclusion(false, true, "auto", ko, false, () -> false),
                "all populated seats eliminated need no left probe");
    }

    private static BattleCaptureState.TelemetrySnapshot shelf(int round, String phase, long version, int slot, boolean purchased) {
        List<BattleCaptureState.ShopGoodSnapshot> goods = slot < 0 ? Collections.emptyList() : Collections.singletonList(
                new BattleCaptureState.ShopGoodSnapshot(slot, 1, 1, purchased, "", "", "核心", false));
        return new BattleCaptureState.TelemetrySnapshot(true, round, phase, 1,
                20, 0, 0, null, null, null, false, null, null, null, null, "", goods,
                Collections.emptyMap(), Collections.emptySet(), version);
    }

    private static void testBallShop() {
        OverlayFrameState frames = new OverlayFrameState();
        frames.observe(shelf(0, "idle", 1, -1, false));
        BattleCaptureState.TelemetrySnapshot initial = shelf(4, "prep", 2, 1, false);
        frames.observe(initial);
        boolean wide = OverlayService.shopLiveReady(frames.live(initial), true, true, true, true);
        for (boolean minimized : new boolean[]{true, false, true}) {
            check(OverlayService.isBallCollapsedState(true, minimized, true, false) == minimized
                    && OverlayService.shopTargetReady(wide, true, frames, initial), "shelf survives ball/ribbon transitions");
            check(!OverlayService.shopTargetReady(wide, false, frames, initial), "minimize and expand respect shop off");
        }
        check(!OverlayService.shopLiveReady(true, false, true) && OverlayService.shopLiveReady(true, false, false)
                && !OverlayService.shopLiveReady(false, true, false), "collapsed portrait, expanded portrait and hidden chrome");
        OverlayOcclusion gate = new OverlayOcclusion(31);
        gate.observe(OverlayOcclusion.BOTH);
        check(gate.observe(OverlayOcclusion.BOTH) && gate.shopHidden()
                && OverlayService.shopTargetReady(wide, true, frames, initial), "hidden shop still accepts outside taps");
        gate.observe(OverlayOcclusion.CLEAR);
        check(gate.observe(OverlayOcclusion.CLEAR) && !gate.shopHidden(), "close confirmation restores shop");
        Set<String> empty = Collections.emptySet();
        for (int i = 0; i < 4; i++) {
            BattleCaptureState.TelemetrySnapshot current = shelf(i == 3 ? 5 : 4, "prep", 3 + i, i, i == 2);
            frames.observe(current);
            check(OverlayService.shopTargetReady(wide, true, frames, current), "shop changes stay live in ball mode");
            java.util.Map<Integer, String> matches = OverlayService.computeShopHighlights(current,
                    Collections.singleton("核心"), empty, empty, empty, empty, true, true, true, empty);
            check(i == 2 ? matches.isEmpty() : matches.size() == 1 && "核心必抓".equals(matches.get(5 - i)),
                    "refresh, purchase and new round replace old slots");
            check(OverlayService.computeShopHighlights(current, empty, empty, empty, empty, empty, true, true, true, empty).isEmpty(),
                    "removing a target clears its highlight");
        }
        check(!OverlayService.shopTargetReady(wide, true, frames, initial), "previous-round shelf cannot return");
        for (String phase : new String[]{"prep", "self", "end"}) {
            BattleCaptureState.TelemetrySnapshot closed = shelf(5, phase, 7 + checks, "prep".equals(phase) ? -1 : 1, false);
            frames.observe(closed);
            check(!OverlayService.shopTargetReady(wide, true, frames, closed), "closed or ended shelf " + phase);
        }
        AndroidOverlayGeometry.RectInt shop = new AndroidOverlayGeometry.RectInt(180, 774, 1500, 300);
        int depth = AndroidOverlayGeometry.maxOverlapDepthForIndex(new AndroidOverlayGeometry.RectInt[]{null, shop, null, null}, 1);
        float alpha = AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, 0.8f, depth);
        check(depth == 1 && alpha > 0 && alpha < 0.8f, "shop-only ball keeps the pass-through opacity budget");
    }

    private static void testCollapsedHud(BattleCaptureState.LeakSnapshot coop) {
        OverlayService.resetHudPrefsForTests();
        check(OverlayService.currentRules(null) == OverlayVisibilityRules.defaults(), "no context uses only native defaults");
        JSONObject prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        boolean keepLeft = prefs.getBoolean("showLeftWhenCollapsed");
        boolean keepShop = prefs.getBoolean("showShopWhenCollapsed");
        check(keepLeft && keepShop, "both collapsed overlays default on");
        OverlayFrameState frames = new OverlayFrameState();
        frames.observe(shelf(0, "idle", 1, -1, false));
        BattleCaptureState.TelemetrySnapshot prep = new BattleCaptureState.TelemetrySnapshot(true, 4, "prep", 1,
                42, 6, 4, null, null, null, false, coop, coop, null, null, "", shelf(4, "prep", 2, 1, false).selfShopGoods,
                Collections.emptyMap(), Collections.emptySet(), 2);
        frames.observe(prep);
        boolean live = frames.live(prep);
        OverlayService.MatchHudState hud = new OverlayService.MatchHudState();
        hud.observe(prep, live, false, false, false);
        List<BattleCaptureState.SeatLeakRow> seats = prep.cumulativeLeak.seats;
        String mode = prefs.getString("leftMode");
        String view = OverlayService.resolveEffectiveLeftCompanionView(mode, prep.phase, prep.currentRound,
                OverlayService.hasMultiSeatTelemetry(prep), false);
        OverlayOcclusion gate = new OverlayOcclusion(31);
        gate.observe(OverlayOcclusion.HARD_LEFT);
        hud.detailQuickHidden = true;
        for (boolean minimized : new boolean[]{false, true, false}) {
            boolean ball = hud.ballMode(true, minimized, false, false);
            boolean left = OverlayService.leftLiveReady(live, true, ball, false, keepLeft);
            boolean shop = OverlayService.shopLiveReady(live, true, ball, false, keepShop);
            check(ball == minimized && OverlayService.shopTargetReady(shop, prefs.getBoolean("shopHighlight"), frames, prep)
                    && OverlayService.decideLeft(left, .8f, true, false, false, false, false, view, seats)
                    == OverlayService.LeftDecision.SHOW, "both windows eligible across ribbon/ball transitions");
            check(OverlayService.decideLeft(left, .8f, true, false, false, hud.detailQuickHidden, false, view, seats)
                    == OverlayService.LeftDecision.MANUAL, "collapse preserves manual hide");
            check(OverlayService.decideLeft(left, .8f, true, gate.leftHidden(), false, false, false, view, seats)
                    == OverlayService.LeftDecision.OCCLUDED, "collapse preserves accessibility avoidance");
            check(OverlayService.decideLeft(left, .8f, true, false, true, false, false, view, seats)
                    == OverlayService.LeftDecision.DETAIL && OverlayService.decideLeft(left, .8f, false, false,
                    false, false, false, view, seats) == OverlayService.LeftDecision.VISUAL, "detail and visual veto survive");
            check(OverlayService.canProbeOcclusion(false, left, mode, prep, false, () -> false)
                    && !OverlayService.canProbeOcclusion(false, left, "off", prep, false, () -> false),
                    "automatic avoidance can probe for recovery even before the left window redraws");
            check(!OverlayService.canProbeOcclusion(false, left, mode, prep, hud.detailQuickHidden, () -> false)
                    && OverlayService.canProbeOcclusion(false, left, mode, prep, hud.detailQuickHidden,
                            () -> OverlayService.shopTargetReady(shop, true, frames, prep)),
                    "manual hide suppresses only the left probe");
        }
        Set<String> empty = Collections.emptySet();
        for (boolean leftOn : new boolean[]{false, true}) for (boolean shopOn : new boolean[]{true, false}) {
            OverlayService.setShowLeftWhenCollapsed(null, leftOn);
            OverlayService.setShowShopWhenCollapsed(null, shopOn);
            JSONObject current = new JSONObject(OverlayService.getHudPrefsJson(null));
            boolean left = OverlayService.leftLiveReady(live, true, true, false, current.getBoolean("showLeftWhenCollapsed"));
            boolean shop = OverlayService.shopLiveReady(live, true, true, false, current.getBoolean("showShopWhenCollapsed"));
            check(left == leftOn && shop == shopOn && current.getBoolean("shopHighlight"), "independent collapse preferences");
            check(OverlayService.canProbeOcclusion(false, left, mode, prep, false, () -> OverlayService.shopTargetReady(shop, true, frames, prep)
                    && !OverlayService.computeShopHighlights(prep, Collections.singleton("核心"), empty, empty, empty, empty,
                            true, true, true, empty).isEmpty()) == (leftOn || shopOn), "probe only retained business windows");
            check(OverlayService.canProbeOcclusion(false, left, mode, prep, false, () -> false) == leftOn,
                    "no shop match cannot start a probe for a collapsed-away left");
        }
        check(OverlayService.leftLiveReady(live, true, false, false, false)
                && OverlayService.shopLiveReady(live, true, false, false, false), "expanding ignores collapse preferences");
        check(!OverlayService.leftLiveReady(live, false, true, true, keepLeft)
                && !OverlayService.shopLiveReady(live, false, true, true, keepShop), "portrait collapse hides both");
        BattleCaptureState.TelemetrySnapshot end = shelf(4, "end", 3, -1, false);
        frames.observe(end);
        hud.observe(end, frames.live(end), false, false, false);
        boolean standby = hud.ballMode(true, false, false, false);
        check(standby && !OverlayService.leftLiveReady(frames.live(end), true, standby, false, keepLeft)
                && !OverlayService.shopLiveReady(frames.live(end), true, standby, false, keepShop), "no overlays after confirmed exit");
        check(OverlayService.canProbeOcclusion(true, false, "off", end, true, () -> false), "suspect disconnect retains independent review");
        OverlayService.resetHudPrefsForTests();
    }

    private static void testShopOpening(java.lang.reflect.Method restore, String legacy) throws ReflectiveOperationException {
        OverlayFrameState frames = new OverlayFrameState();
        frames.observe(shelf(0, "idle", 1, -1, false));
        BattleCaptureState.TelemetrySnapshot prep = shelf(4, "prep", 2, 1, false);
        frames.observe(prep);
        check(OverlayService.shopTargetReady(true, true, frames, prep) && !PrtsOcclusionAccessibilityService.isActive(),
                "pure protocol shelf without accessibility");
        java.lang.reflect.Field telemetry = OverlayService.class.getDeclaredField("liveTelemetry");
        java.lang.reflect.Method matches = OverlayService.class.getDeclaredMethod("currentShopMatches");
        telemetry.setAccessible(true);
        matches.setAccessible(true);
        Object previousSnapshot = telemetry.get(null);
        OverlayOcclusion firstHit = new OverlayOcclusion(31);
        firstHit.protocol(prep, 0);
        try {
            telemetry.set(null, prep);
            check(Collections.emptyMap().equals(matches.invoke(null)) && firstHit.remaining(0) == -1,
                    "a nonempty shelf without matching targets does not need an opening sample");
            restore.invoke(null, new JSONObject(legacy).put("coreNames", new org.json.JSONArray().put("核心")).toString());
            telemetry.set(null, shelf(4, "prep", 3, 1, true));
            check(Collections.emptyMap().equals(matches.invoke(null)), "purchased targets are not a match");
            BattleCaptureState.TelemetrySnapshot refresh = shelf(4, "prep", 4, 2, false);
            telemetry.set(null, refresh);
            check(Collections.singletonMap(3, "核心必抓").equals(matches.invoke(null)) && !firstHit.protocol(refresh, 500)
                    && firstHit.shelf(refresh.currentRound, 500) && firstHit.remaining(500) == 120,
                    "first same-round hit starts the opening window without a phase change");
        } finally {
            telemetry.set(null, previousSnapshot);
            restore.invoke(null, legacy);
        }
        PrtsOcclusionAccessibilityService.onProtocol(prep, true);
        check(!PrtsOcclusionAccessibilityService.hideShop(), "disconnected service never blocks the shelf");
        OverlayOcclusion instant = new OverlayOcclusion(31);
        instant.protocol(prep, 0);
        instant.observe(OverlayOcclusion.LEFT);
        instant.shelf(prep.currentRound, 100);
        check(instant.begin(220), "first opening sample");
        instant.complete(230, OverlayOcclusion.LEFT, false);
        check(!instant.leftHidden() && instant.shopState() == OverlayOcclusion.ShopState.WAIT_OPEN,
                "old isolated vote cannot confirm a new window");
        check(instant.begin(580), "visible shelf accelerates second sample");
        instant.complete(590, OverlayOcclusion.CLEAR, false);
        check(instant.shopState() == OverlayOcclusion.ShopState.OPEN && instant.remaining(590) == -1
                && instant.deadline() == -1, "shop votes agree despite left changes; no extra sampling");
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            gate.protocol(prep, 0);
            check(gate.shelf(prep.currentRound, 0) && gate.shopState() == OverlayOcclusion.ShopState.WAIT_OPEN,
                    "new round waits before drawing");
            long now = 0, previous = -2000;
            int shots = 0;
            while (gate.remaining(now) >= 0) {
                now += gate.remaining(now);
                check(++shots <= 10 && now - previous >= (sdk == 30 ? 1050 : 360) && gate.begin(now),
                        "bounded single-flight opening shots " + sdk);
                previous = now;
                gate.complete(now + 10, now < 8000 ? OverlayOcclusion.SHOP : OverlayOcclusion.CLEAR, false);
                check(!gate.leftHidden(), "shop transition never hides left");
                if (now < 8000) check(gate.shopState() == OverlayOcclusion.ShopState.WAIT_OPEN, "no premature shelf");
                now += 10;
            }
            check(now >= 8000 && now < 10800 && gate.deadline() == -1
                    && gate.shopState() == OverlayOcclusion.ShopState.OPEN && !gate.shopHidden(),
                    "8-second transition opens and stops " + sdk);
            for (int i = 0; i < 3; i++) {
                BattleCaptureState.TelemetrySnapshot purchase = shelf(4, "prep", 3 + i, i, i == 1);
                check(!gate.protocol(purchase, now) && !gate.shelf(purchase.currentRound, now)
                        && gate.shopState() == OverlayOcclusion.ShopState.OPEN && gate.remaining(now) == -1,
                        "same-round refresh/purchase cannot rearm");
            }
            gate.observe(OverlayOcclusion.SHOP);
            gate.observe(OverlayOcclusion.SHOP);
            check(gate.shopState() == OverlayOcclusion.ShopState.CLOSED && !gate.leftHidden()
                    && !gate.shelf(4, now), "collapsed shop stays closed on stale protocol");
            gate.observe(OverlayOcclusion.LEFT);
            gate.observe(OverlayOcclusion.LEFT);
            check(gate.shopState() == OverlayOcclusion.ShopState.OPEN && gate.leftHidden(), "detail over restored shelf");
            BattleCaptureState.TelemetrySnapshot settle = shelf(4, "settle", 6, -1, false);
            check(gate.protocol(settle, now) && gate.leftHidden() && gate.remaining(now) >= 0,
                    "phase transition retains confirmed votes and requests review");
            for (int i = 0; i < 2; i++) {
                now += gate.remaining(now);
                check(gate.begin(now), "phase review frame");
                gate.complete(now + 5, OverlayOcclusion.SHOP, false);
            }
            check(!gate.leftHidden() && gate.remaining(now) == -1, "settlement recovers left and stops");
            BattleCaptureState.TelemetrySnapshot next = shelf(5, "special_prep", 7, 1, false);
            gate.protocol(next, now);
            check(gate.shelf(next.currentRound, now), "next special prep re-arms");
            BattleCaptureState.OverlayFrame lost = new BattleCaptureState.OverlayFrame(true, 5, next.phase, next.selfSeat,
                    next.selfHp, next.modeId, next.selfShopGoods, next.latestLog, 8, next.matchId,
                    BattleCaptureState.OverlayPresence.SUSPECT, next.selfBoardVersion);
            check(gate.protocol(lost, now) && gate.suspect() && gate.deadline() == -1 && gate.remaining(now) >= 0,
                    "suspect replaces wait with a short review");
            check(!gate.protocol(lost, now + 100) && !gate.changedMatch(next), "duplicate loss cannot extend review");
            check(gate.changedMatch(prep), "round rewind invalidates previous match");
            gate.reset();
            check(gate.remaining(now) == -1 && !gate.hasMatch() && !gate.shopHidden(), "end releases all windows");
        }
        for (int sdk : new int[]{30, 31}) {
            for (int mask : new int[]{OverlayOcclusion.UNKNOWN, OverlayOcclusion.SHOP, OverlayOcclusion.BOTH}) {
                OverlayOcclusion gate = new OverlayOcclusion(sdk);
                gate.protocol(prep, 0);
                gate.shelf(prep.currentRound, 0);
                long now = 0;
                for (int i = 0; i < 10; i++) {
                    now += gate.remaining(now);
                    check(gate.begin(now) && (i != 7 || now == 8100), "timeout budget " + sdk + "/" + i);
                    gate.complete(now + 5, mask, false);
                }
                check(gate.remaining(now) == -1 && !gate.expire(10799) && gate.expire(10800), "deadline without polling");
                if (mask == OverlayOcclusion.BOTH) {
                    check(gate.leftHidden() && gate.shopState() == OverlayOcclusion.ShopState.CLOSED, "modal survives expiry");
                } else {
                    check(gate.shopState() == OverlayOcclusion.ShopState.OPEN && !gate.shopHidden(), "no shelf fails open");
                    gate.observe(OverlayOcclusion.SHOP);
                    check(!gate.shopHidden(), "expired shop vote cannot immediately hide again");
                }
                gate.reset();
                gate.protocol(prep, now);
                gate.shelf(prep.currentRound, now);
                gate.reset();
                check(gate.deadline() == -1 && gate.shopState() == OverlayOcclusion.ShopState.OPEN, "permission loss releases wait immediately");
            }
            testLateShelf(sdk, prep);
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            BattleCaptureState.TelemetrySnapshot special = shelf(4, "special_prep", 1, 1, false);
            gate.protocol(special, 0);
            check(gate.shelf(4, 0) && gate.deadline() == 10800, "special prep opens its own window");
            check(gate.protocol(prep, 100) && gate.deadline() == -1 && gate.remaining(100) == 60,
                    "same-round prep closes special prep and schedules edge review");
            check(gate.shelf(4, 100) && gate.deadline() == 10900 && !gate.shelf(4, 200)
                    && !gate.protocol(prep, 300) && gate.deadline() == 10900, "regular prep rearms exactly once");
        }
    }

    private static void testLateShelf(int sdk, BattleCaptureState.TelemetrySnapshot prep) {
        for (boolean limited : new boolean[]{false, true}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            gate.protocol(prep, 0);
            gate.shelf(prep.currentRound, 0);
            long now = 0;
            for (int i = 0; i < 8; i++) {
                now += gate.remaining(now);
                check(gate.begin(now), "delayed shop " + i);
                gate.complete(now + 5, OverlayOcclusion.SHOP, false);
            }
            check(now == 8100 && gate.begin(9270), "penultimate scheduled frame");
            gate.complete(9275, limited ? OverlayOcclusion.UNKNOWN : OverlayOcclusion.SHOP, limited);
            long last = 9275 + gate.remaining(9275);
            check(last == (limited ? 10325 : sdk == 30 ? 10320 : 10270) && gate.begin(last), "last shot respects retry floor");
            gate.complete(last + 5, OverlayOcclusion.CLEAR, false);
            check(gate.shopState() == OverlayOcclusion.ShopState.WAIT_OPEN, "a single visible shelf is not enough");
            if (sdk == 31) {
                check(gate.remaining(last + 5) == 355 && gate.begin(last + 360), "last frame can still request confirmation");
                gate.complete(last + 365, OverlayOcclusion.CLEAR, false);
            } else {
                check(gate.remaining(last + 5) == -1 && gate.expire(10800), "API 30 cannot fit another shot before deadline");
            }
            check(gate.shopState() == OverlayOcclusion.ShopState.OPEN && gate.remaining(10800) == -1, "late opening stops");
        }
        OverlayOcclusion retry = new OverlayOcclusion(sdk);
        retry.protocol(prep, 0);
        retry.shelf(4, 0);
        long now = 0;
        for (int i = 0; i < 9; i++) {
            now += retry.remaining(now);
            check(retry.begin(now), "shelf before a limited confirmation " + i);
            retry.complete(now + 5, i == 8 ? OverlayOcclusion.CLEAR : OverlayOcclusion.SHOP, false);
        }
        now += retry.remaining(now);
        check(retry.begin(now), "confirmation consumes last scheduled slot");
        retry.complete(now + 5, OverlayOcclusion.UNKNOWN, true);
        if (sdk == 31) {
            check(retry.remaining(now + 5) == 1050 && retry.begin(now + 1055), "limited final confirmation is retried in budget");
            retry.complete(now + 1060, OverlayOcclusion.CLEAR, false);
        } else {
            check(retry.remaining(now + 5) == -1 && retry.expire(10800), "late retry cannot overrun API 30 deadline");
        }
        check(retry.shopState() == OverlayOcclusion.ShopState.OPEN, "limited final frame never locks the shelf");
    }

    private static void testBoardReview() throws Exception {
        BattleCaptureState.resetMatch();
        BattleCaptureState.setStatus(true, "running", "");
        byte[] opening = VpnCodecAndWireTest.buildFrame300(902, new String[0], 3, 4, null, 0, 0);
        BattleCaptureState.accept(new StrongholdWireDecoder().feed(StrongholdWireDecoder.DIR_DOWN, opening, 0, opening.length).get(0));
        for (int sdk : new int[]{30, 31}) {
            OverlayOcclusion gate = new OverlayOcclusion(sdk);
            BattleCaptureState.OverlayFrame initial = BattleCaptureState.buildTelemetrySnapshot();
            gate.protocol(initial, 0);
            byte[] move = {1, 0, 1, 0, 0, 0, 99, 0, 0, 0, 2, 0, 0, 0, 0};
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(StrongholdWireDecoder.DIR_DOWN, 328, move, 0, move.length));
            BattleCaptureState.OverlayFrame visible = BattleCaptureState.buildTelemetrySnapshot();
            check(visible.selfBoardVersion == initial.selfBoardVersion + 1 && !gate.protocol(visible, 1000)
                    && gate.remaining(1000) == -1, "visible board needs no extra shots");
            gate.observe(OverlayOcclusion.LEFT);
            gate.observe(OverlayOcclusion.LEFT);
            move[0] = 2;
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(StrongholdWireDecoder.DIR_DOWN, 328, move, 0, move.length));
            check(!gate.protocol(BattleCaptureState.buildTelemetrySnapshot(), 5000) && gate.remaining(5000) == -1,
                    "a teammate board cannot trigger review");
            move[0] = 1;
            move[10] = 3;
            BattleCaptureState.accept(StrongholdWireDecoder.decodeMessage(StrongholdWireDecoder.DIR_DOWN, 328, move, 0, move.length));
            BattleCaptureState.OverlayFrame landed = BattleCaptureState.buildTelemetrySnapshot();
            check(gate.protocol(landed, 9000) && !gate.protocol(landed, 9040) && gate.remaining(9040) == 20,
                    "landing after long drag requests one review");
            check(gate.begin(9120), "landing first frame");
            gate.complete(9125, OverlayOcclusion.CLEAR, false);
            long confirm = 9125 + gate.remaining(9125);
            check(gate.leftHidden() && gate.begin(confirm), "landing second frame");
            gate.complete(confirm + 5, OverlayOcclusion.CLEAR, false);
            check(!gate.leftHidden() && gate.remaining(confirm + 5) == -1, "landing restores left then stops");
        }
        BattleCaptureState.setStatus(false, "idle", "");
        BattleCaptureState.resetMatch();
    }

    private static void testShopHighlights() throws java.io.IOException {
        String[] names = {"追金", "核心", "装备", "过渡", "已购", "已金"};
        List<BattleCaptureState.ShopGoodSnapshot> goods = new ArrayList<>();
        for (int i = 0; i < names.length; i++)
            goods.add(new BattleCaptureState.ShopGoodSnapshot(i, 1, i, i == 4, "", "", names[i], i == 2));
        Set<String> core = new java.util.HashSet<>(Arrays.asList("追金", "核心", "已购", "已金"));
        Set<String> transition = new java.util.HashSet<>(Arrays.asList(names));
        for (String phase : Arrays.asList("prep", "special_prep", "battle", "end")) {
            BattleCaptureState.TelemetrySnapshot snap = new BattleCaptureState.TelemetrySnapshot(true, 4, phase, 1,
                20, 0, 0, null, null, null, false, null, null, null, null, "", goods,
                Collections.singletonMap("追金", 2), Collections.singleton("已金"), 1L);
            java.util.Map<Integer, String> matches = OverlayService.computeShopHighlights(snap, core, transition,
                Collections.emptySet(), Collections.singleton("装备"), Collections.emptySet(), true, true, true, Collections.emptySet());
            if (phase.endsWith("prep")) {
                check(matches.size() == 4 && "差1追金".equals(matches.get(5)) && "核心必抓".equals(matches.get(4))
                    && "目标装备".equals(matches.get(3)) && "过渡推荐".equals(matches.get(2)), "highlight priority/purchase/golden");
            } else check(matches.isEmpty(), "hide shop outside preparation");
        }

        BattleCaptureState.TelemetrySnapshot yanShop = new BattleCaptureState.TelemetrySnapshot(true, 12, "prep", 1,
            20, 0, 0, null, null, null, false, null, null, null, null, "", Arrays.asList(
                new BattleCaptureState.ShopGoodSnapshot(2, 1, 0, false, "", "", "老鲤", false),
                new BattleCaptureState.ShopGoodSnapshot(1, 1, 0, false, "", "", "凛视", false),
                new BattleCaptureState.ShopGoodSnapshot(0, 1, 0, false, "", "", "锅人", false)),
            Collections.emptyMap(), Collections.emptySet(), 2L);
        check(OverlayService.computeShopHighlights(yanShop, Collections.emptySet(), Collections.emptySet(),
            Collections.emptySet(), Collections.emptySet(), Collections.singleton("老鲤"), false, true, true, Collections.emptySet())
            .equals(Collections.singletonMap(3, "凑盟约")), "Yan: sold slots do not shift Lee from fourth visual card");

        // 扩展 6 档描框 + 凑盟约 + 留牌观察 + autoTriple/stopOnGold 开关校验
        List<BattleCaptureState.ShopGoodSnapshot> extGoods = Arrays.asList(
            new BattleCaptureState.ShopGoodSnapshot(0, 1, 0, false, "", "", "追金干员", false),
            new BattleCaptureState.ShopGoodSnapshot(1, 1, 1, false, "", "", "盟约干员", false),
            new BattleCaptureState.ShopGoodSnapshot(2, 1, 2, false, "", "", "留牌干员", false),
            new BattleCaptureState.ShopGoodSnapshot(3, 1, 3, false, "", "", "已金干员", false)
        );
        BattleCaptureState.TelemetrySnapshot extSnap = new BattleCaptureState.TelemetrySnapshot(true, 5, "prep", 1,
            20, 0, 0, null, null, null, false, null, null, null, null, "", extGoods,
            Collections.singletonMap("追金干员", 2), Collections.singleton("已金干员"), 2L);
        java.util.Map<Integer, String> extOn = OverlayService.computeShopHighlights(
            extSnap,
            Collections.singleton("已金干员"),
            Collections.emptySet(),
            Collections.singleton("留牌干员"),
            Collections.emptySet(),
            Collections.singleton("盟约干员"),
            true, true, true, Collections.emptySet()
        );
        check("差1追金".equals(extOn.get(5)), "autoTriple=true highlights triple pair");
        check("凑盟约".equals(extOn.get(4)), "covenantNames highlights covenant tier");
        check("留牌观察".equals(extOn.get(3)), "holdNames highlights hold tier");
        check(!extOn.containsKey(2), "stopOnGold=true skips golden operator");

        java.util.Map<Integer, String> extCustom = OverlayService.computeShopHighlights(
            extSnap,
            Collections.singleton("已金干员"),
            Collections.emptySet(),
            Collections.singleton("留牌干员"),
            Collections.emptySet(),
            Collections.singleton("盟约干员"),
            false, false, false, Collections.emptySet()
        );
        check(!extCustom.containsKey(5), "autoTriple=false suppresses triple highlight when not in target list");
        check("核心必抓".equals(extCustom.get(2)), "stopOnGold=false keeps highlighting golden target");

        java.util.Map<String, Integer> owned = new java.util.HashMap<>();
        for (BattleCaptureState.ShopGoodSnapshot good : extGoods) owned.put(good.name, 1);
        owned.put("追金干员", 2);
        BattleCaptureState.TelemetrySnapshot board = new BattleCaptureState.TelemetrySnapshot(true, 5, "prep", 1,
            20, 0, 0, null, null, null, false, null, null, null, null, "", extGoods, owned, Collections.singleton("已金干员"), 3L);
        Set<String> empty = Collections.emptySet();
        java.util.Map<Integer, String> tracked = OverlayService.computeShopHighlights(board,
            Collections.singleton("盟约干员"), Collections.singleton("留牌干员"), empty, empty, empty, false, true, false, empty);
        check("场上未精锐".equals(tracked.get(5)) && "核心必抓".equals(tracked.get(4)) && "过渡推荐".equals(tracked.get(3))
            && !tracked.containsKey(2), "tracking is independent of triple, never overrides higher targets or tracks an existing gold");
        check(OverlayService.computeShopHighlights(board, empty, empty, empty, empty, empty, true, false, true, empty)
            .equals(Collections.singletonMap(5, "差1追金")), "tracking off does not disable any-pair triple");
        StrongholdEnemyCatalog.loadStrongholdCatalogJson(new String(java.nio.file.Files.readAllBytes(
            java.nio.file.Paths.get("electron/prts_battle_core/stronghold_catalog.json")), java.nio.charset.StandardCharsets.UTF_8));
        check(StrongholdEnemyCatalog.upgradeNum("星极") == 2 && StrongholdEnemyCatalog.upgradeNum("霜叶") == 3,
            "normal chess rows supply the upgrade recipe");
        for (int count = 1; count <= 2; count++) {
            java.util.Map<String, Integer> copies = new java.util.HashMap<>();
            copies.put("星极", 1);
            copies.put("霜叶", count);
            BattleCaptureState.TelemetrySnapshot prep = new BattleCaptureState.TelemetrySnapshot(true, 5, "prep", 1,
                20, 0, 0, null, null, null, false, null, null, null, null, "", Arrays.asList(
                    new BattleCaptureState.ShopGoodSnapshot(0, 2, 230, false, "", "", "星极", false),
                    new BattleCaptureState.ShopGoodSnapshot(1, 1, 0, false, "", "", "霜叶", false)),
                copies, empty, 4L);
            java.util.Map<Integer, String> hits = OverlayService.computeShopHighlights(prep, empty, empty, empty,
                empty, empty, true, true, true, empty);
            check("差1追金".equals(hits.get(5)) && (count == 1 ? "场上未精锐" : "差1追金").equals(hits.get(4)),
                "one Astesi or two standard copies chase gold");
        }
    }

    private static void testRibbonWidthBudget() {
        for (int width : new int[]{360, 410, 490, 640, 720, 820, 1024, 1280}) {
            for (int density : new int[]{1, 2, 3}) {
                int budget = OverlayService.ribbonTitleBudget((width - 16) * density, 380 * density, density, false);
                check(budget == (width >= 444 ? (width - 402) * density : 0),
                        "fixed buttons before title, no chip reservation: " + width + "@" + density);
                check(OverlayService.ribbonTitleBudget((width - 16) * density, 380 * density, density, true)
                        == Math.min(budget, 88 * density), "in-game title cap: " + width + "@" + density);
            }
        }
        check(OverlayService.ribbonTitleBudget(1280, 900, 2.75f, true) == 242
                && OverlayService.ribbonTitleBudget(1030, 900, 2.75f, true) == 0,
                "fractional density honors the cap and drops title before clipping controls");
    }

    private static void testResetStrip() throws ReflectiveOperationException {
        java.lang.reflect.Field telemetry = OverlayService.class.getDeclaredField("liveTelemetry");
        telemetry.setAccessible(true);
        Object previous = telemetry.get(null);
        try {
            BattleCaptureState.TelemetrySnapshot settle = shelf(8, "settle", 10, -1, false);
            telemetry.set(null, settle);
            OverlayService.applyPendingStripUpdate(8, 5, 4, "阵容", "干员", "核心", "禁选", "建议", false, true, false);
            check(OverlayService.applyPendingStripUpdate(0, 0, 0, "", "", "", "", "", false, true, true),
                    "empty guide payload clears the entire strip");
            check(telemetry.get(null) == settle && OverlayService.getCurrentRound() == 8,
                    "reset during round settlement keeps live telemetry and round");
            check(OverlayService.getPendingTierForTests() == 0 && OverlayService.getPendingPrevTierForTests() == 0
                    && OverlayService.getPendingHeadlineForTests().isEmpty() && OverlayService.getPendingGrabHintForTests().isEmpty()
                    && OverlayService.getPendingProgressForTests().isEmpty() && OverlayService.getPendingBanWarningForTests().isEmpty()
                    && OverlayService.getPendingDetailForTests().isEmpty(), "reset clears guide text and tiers");
            telemetry.set(null, shelf(8, "end", 11, -1, false));
            check(OverlayService.applyPendingStripUpdate(1, 0, 0, "  ", "", "", "", "", false, true, true)
                    && OverlayService.getCurrentRound() == 0, "stale expanded drawer cannot keep the last round after exit");
        } finally {
            telemetry.set(null, previous);
        }
    }

    private static void testPanelAlphaMigration() throws Exception {
        for (int oldIndex : new int[]{0, 1, 2, 9}) {
            int[] stored = { oldIndex };
            int[] writes = { 0 };
            SharedPreferences prefs = (SharedPreferences) Proxy.newProxyInstance(
                    OverlayRoundContinuityTest.class.getClassLoader(),
                    new Class<?>[]{SharedPreferences.class, SharedPreferences.Editor.class}, (proxy, method, args) -> {
                        switch (method.getName()) {
                            case "getInt": return "alphaIndex".equals(args[0]) ? stored[0] : args[1];
                            case "edit": return proxy;
                            case "putInt":
                                check("alphaIndex".equals(args[0]), "only migrate the old panel opacity preference");
                                stored[0] = (int) args[1];
                                return proxy;
                            case "apply": writes[0]++; return null;
                            default: throw new AssertionError(method);
                        }
                    });
            OverlayService.migratePanelAlpha(prefs);
            OverlayService.migratePanelAlpha(prefs);
            check(stored[0] == 0 && writes[0] == (oldIndex == 0 ? 0 : 1), "one-time alpha migration: " + oldIndex);
        }
        check(OverlayService.cyclePanelAlphaFromBridge(null) == 100, "old web UI cannot leave panel translucent");
        JSONObject hud = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(hud.getInt("alphaIndex") == 0 && hud.getInt("alphaPct") == 100, "compatible opaque panel receipt");
    }

    private static void testStandbyBall() {
        BattleCaptureState.TelemetrySnapshot idle = shelf(0, "idle", 1, -1, false);
        BattleCaptureState.TelemetrySnapshot prep = shelf(4, "prep", 2, 1, false);
        BattleCaptureState.TelemetrySnapshot settle = shelf(4, "settle", 3, -1, false);
        BattleCaptureState.TelemetrySnapshot next = shelf(5, "prep", 4, 1, false);
        BattleCaptureState.TelemetrySnapshot end = shelf(5, "end", 5, -1, false);
        for (boolean manual : new boolean[]{false, true}) {
            OverlayService.MatchHudState hud = new OverlayService.MatchHudState();
            hud.observe(idle, false, false, false, false);
            check(!hud.standbyAutoMinimized, "cold startup is not a match exit");
            hud.observe(prep, true, false, false, false);
            hud.detailQuickHidden = true;
            hud.observe(settle, true, false, false, false);
            hud.observe(next, true, false, false, false);
            check(hud.detailQuickHidden && hud.ballMode(true, manual, true, false) == manual,
                    "manual hide and ball survive settlement and next prep");
            hud.observe(next, false, false, false, false);
            check(!hud.standbyAutoMinimized && hud.detailQuickHidden, "retained frame is not an exit");
            hud.observe(end, false, false, false, false);
            check(hud.ballMode(true, manual, true, false) && !hud.detailQuickHidden, "confirmed end enters standby ball");
            check(hud.expandInStandby(), "standby expansion is temporary");
            hud.observe(end, false, false, false, false);
            check(!hud.ballMode(true, manual, true, false), "duplicate end must not override user expansion");
            check(hud.collapseInStandby() && hud.ballMode(true, manual, true, false) && hud.expandInStandby(),
                    "standby can collapse and re-expand without changing the next match");
            hud.observe(shelf(1, "prep", 6, 1, false), true, false, false, false);
            check(!hud.standbyAutoMinimized && !hud.standbyUserExpanded && hud.ballMode(true, manual, true, false) == manual,
                    "next match restores original manual choice");
        }
        for (int blocked = 0; blocked < 3; blocked++) {
            OverlayService.MatchHudState hud = new OverlayService.MatchHudState();
            hud.observe(prep, true, false, false, false);
            hud.observe(end, false, blocked == 0, blocked == 1, blocked == 2);
            hud.observe(end, false, false, false, false);
            check(!hud.standbyAutoMinimized, "drawer/menu/calibration prevents forced collapse " + blocked);
        }
    }

    private static void testOcrConsent() {
        check(!CovenantScanService.hasActiveProjection(), "no projection on startup");
        String id = RoundScanState.begin();
        check(CovenantScanService.pendingScan("round", id), "round OCR can request consent");
        check(!CovenantScanService.pendingScan("alignment", id) && !CovenantScanService.pendingScan("covenant", id),
                "only the matching OCR task may request consent");
        RoundScanState.stop("cancel");
        check(!CovenantScanService.pendingScan("round", id), "late round consent ignored");
        RoundScanState.reset();
        CovenantScanState.begin();
        id = CovenantScanState.currentId();
        check(CovenantScanService.pendingScan("covenant", id) && !CovenantScanService.pendingScan("alignment", id),
                "old alignment mode cannot reuse covenant consent");
        CovenantScanState.reset();
        check(!CovenantScanService.pendingScan("covenant", id), "stale covenant consent ignored");
    }

    private static void testDrawerLifecycle() {
        String url = GuideWebView.entryUrl(true, false, "", true);
        check(url.contains("&overlay=1&no-splash=1") && !url.contains("embedded="), "drawer skips splash at first load");
        check(!GuideWebView.entryUrl(false, true, "", false).contains("no-splash="), "main first launch kept");
        OverlayService.DrawerReadiness drawer = new OverlayService.DrawerReadiness();
        check(!drawer.canSyncNow(false) && drawer.rendered(), "cold drawer waits for first visual callback");
        check(drawer.canSyncNow(false) && !drawer.rendered(), "warm drawer syncs immediately and only once");
        check(!drawer.canSyncNow(true), "notice blocks warm sync");
        drawer.reset();
        check(!drawer.canSyncNow(false) && drawer.rendered(), "new renderer requires a fresh visual callback");
        int base = android.view.WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
                | android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | android.view.WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
        int blurred = base | android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        int hidden = blurred | android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        check(OverlayService.buildPanelWindowFlags(true, false) == base, "focusable drawer retains hardware acceleration");
        check(OverlayService.buildPanelWindowFlags(false, false) == blurred, "expanded drawer accepts touches");
        check(OverlayService.buildPanelWindowFlags(false, true) == hidden
                && OverlayService.buildPanelWindowFlags(true, true) == hidden, "hidden drawer cannot intercept taps or IME");
        OverlayService.PanelImeState ime = new OverlayService.PanelImeState();
        ime.request(true);
        check(ime.flags(true) == base && !ime.consumeShow(false) && ime.pendingImeShow, "first down waits for WMS");
        check(!ime.keyboardClosed(false) && ime.consumeShow(true) && !ime.consumeShow(true), "show once after window focus");
        int first = ime.requestId;
        check(!ime.keyboardClosed(true) && ime.keyboardClosed(false), "IME dismissal after showing");
        ime.request(false);
        check(ime.flags(true) == blurred && first != ime.requestId, "dismissal cancels one-frame retry");
        for (boolean expanded : new boolean[]{true, false}) {
            ime.request(true);
            ime.request(false);
            check(!ime.consumeShow(true) && ime.flags(expanded) == (expanded ? blurred : hidden),
                    "outside, blur or collapse before focus must not show IME");
        }
        check(OverlayService.drawerRecovery(false, android.view.View.GONE, 4) == OverlayService.DrawerRecovery.DEFER,
                "hidden LMK defers creation without triggering a failure screen");
        check(OverlayService.drawerRecovery(true, android.view.View.INVISIBLE, 1) == OverlayService.DrawerRecovery.DEFER,
                "do not interrupt calibration to rebuild a hidden renderer");
        check(OverlayService.drawerRecovery(true, android.view.View.VISIBLE, 1) == OverlayService.DrawerRecovery.REBUILD,
                "visible renderer loss rebuilds immediately");
        check(OverlayService.drawerRecovery(true, android.view.View.VISIBLE, 4) == OverlayService.DrawerRecovery.RETRY_BUTTON,
                "bounded recovery leaves explicit retry");
    }

    public static void main(String[] args) throws Exception {
        java.lang.reflect.Method restore = OverlayService.class.getDeclaredMethod("applyShopTargetsJsonSync", String.class);
        restore.setAccessible(true);
        java.lang.reflect.Field autoTrack = OverlayService.class.getDeclaredField("shopAutoTrackBoardNonGold");
        autoTrack.setAccessible(true);
        String legacy = "{\"coreNames\":[],\"transitionNames\":[],\"holdNames\":[],\"equipNames\":[],"
            + "\"covenantNames\":[],\"bannedNames\":[],\"autoTriple\":true,\"stopOnGold\":true,\"enabled\":true}";
        restore.invoke(null, new JSONObject(legacy).put("autoTrackBoardNonGold", false).toString());
        check(!autoTrack.getBoolean(null), "persisted tracking preference is restored");
        restore.invoke(null, legacy);
        check(autoTrack.getBoolean(null), "legacy shop preferences default to tracking");
        Runnable queuedTargets = OverlayService.shopTargetUpdate(new JSONObject(legacy).put("autoTrackBoardNonGold", false));
        java.lang.reflect.Method toggle = OverlayService.class.getDeclaredMethod("updateShopHighlight", boolean.class);
        toggle.setAccessible(true);
        toggle.invoke(null, false);
        long disabledGeneration = OverlayService.currentFitGeneration();
        queuedTargets.run();
        check(!autoTrack.getBoolean(null) && !new JSONObject(OverlayService.getHudPrefsJson(null)).getBoolean("shopHighlight")
                && OverlayService.currentFitGeneration() == disabledGeneration,
                "queued enabled:true targets apply tracking without re-enabling highlights or restarting sampling");
        restore.invoke(null, legacy);
        check(new JSONObject(OverlayService.getHudPrefsJson(null)).getBoolean("shopHighlight"), "legacy enabled still seeds cold start");
        testOcrConsent();
        testDrawerLifecycle();
        testOverlayGeometry();
        testLiveBondLayers();
        testShopHighlights();
        testBallShop();
        testShopOpening(restore, legacy);
        testBoardReview();
        testStandbyBall();
        testRibbonWidthBudget();
        check(OverlayService.staleStripRound(4, 9, false, true, false), "remount during live follow");
        check(!OverlayService.staleStripRound(4, 9, true, true, false), "manual rewind during VPN capture");
        check(!OverlayService.staleStripRound(1, 9, true, true, true), "manual rewind immediately after expand");
        check(!OverlayService.staleStripRound(10, 9, false, true, false), "advance");
        check(!OverlayService.staleStripRound(4, 9, false, false, false), "offline rewind");
        check(OverlayService.staleStripRound(1, 9, false, false, true), "initial round after expand");

        // 切换阵容（headline 变化）即使 round < current 也不整包丢弃，但保持回合号不倒退
        check(OverlayService.resolveStripRound(1, 7, false, true, false, "新阵容B", "旧阵容A") == 7,
            "comp switch preserves higher pendingRound without dropping headline");
        check(OverlayService.resolveStripRound(1, 7, false, false, true, "新阵容B", "旧阵容A") == 7,
            "comp switch immediately after expand preserves round");
        check(OverlayService.resolveStripRound(8, 7, false, true, false, "新阵容B", "旧阵容A") == 8,
            "comp switch with higher round advances round");
        // 同阵容（headline 未变或为空）过期包仍拦截返回 -1
        check(OverlayService.resolveStripRound(1, 7, false, true, false, "旧阵容A", "旧阵容A") == -1,
            "same comp stale packet still dropped");
        check(OverlayService.resolveStripRound(4, 7, false, true, false, "", "旧阵容A") == -1,
            "empty headline stale packet still dropped");

        // cleanDerivedPrefix 全局剔除各种【推导】前缀变体
        check("推荐 3 本 · 稳血过渡".equals(
            OverlayService.cleanDerivedPrefix("推荐 3 本 · 【推导】稳血过渡（推导）(推导) [推导]")),
            "global cleanDerivedPrefix removes inline derived tags");
        check("保血锁前四".equals(OverlayService.cleanDerivedPrefix("推导：保血锁前四")),
            "cleanDerivedPrefix keeps leading 推导： stripping");

        // 切阵首包携带过期 R1 时仅刷新标题，不覆盖当前 R7 的 tier/grabHint/detail
        check(OverlayService.applyPendingStripUpdate(
            7, 4, 3, "旧阵容A", "干员A", "核心 2/4", "", "R7 升四本",
            false, true, false), "seed comp A at R7");
        check(OverlayService.getCurrentRound() == 7, "round at 7");
        check(OverlayService.getPendingTierForTests() == 4, "tier at 4");

        check(OverlayService.applyPendingStripUpdate(
            1, 1, 1, "新阵容B", "干员B1", "核心 0/4", "警告", "R1 一本找低星",
            false, true, false), "stale comp switch refreshes headline");
        check(OverlayService.getCurrentRound() == 7, "stale comp switch keeps R7");
        check("新阵容B".equals(OverlayService.getPendingHeadlineForTests()), "headline updated to 新阵容B");
        check(OverlayService.getPendingTierForTests() == 4, "stale R1 tier does not overwrite R7 tier");
        check(OverlayService.getPendingPrevTierForTests() == 3, "stale R1 prevTier does not overwrite R7 prevTier");
        check("干员A".equals(OverlayService.getPendingGrabHintForTests()), "stale R1 grabHint does not overwrite R7 grabHint");
        check("核心 2/4".equals(OverlayService.getPendingProgressForTests()), "stale R1 progress does not overwrite R7 progress");
        check("".equals(OverlayService.getPendingBanWarningForTests()), "stale R1 banWarning does not overwrite R7");
        check("R7 升四本".equals(OverlayService.getPendingDetailForTests()), "stale R1 detail does not overwrite R7 detail");

        // 同阵容过期 R1 包仍整包丢弃
        check(!OverlayService.applyPendingStripUpdate(
            1, 1, 1, "新阵容B", "干员B1", "核心 0/4", "", "R1 过期",
            false, true, false), "same comp stale R1 packet dropped");

        // 紧随其后的 R7 同步包完整更新新阵容 B 的 R7 指令
        check(OverlayService.applyPendingStripUpdate(
            7, 5, 4, "新阵容B", "干员B7", "核心 3/4", "", "R7 新阵升五本",
            false, true, false), "follow-up R7 packet applies full comp B state");
        check(OverlayService.getCurrentRound() == 7, "round stays 7");
        check(OverlayService.getPendingTierForTests() == 5, "tier updated to 5");
        check(OverlayService.getPendingPrevTierForTests() == 4, "prevTier updated to 4");
        check("干员B7".equals(OverlayService.getPendingGrabHintForTests()), "grabHint updated to R7");
        check("R7 新阵升五本".equals(OverlayService.getPendingDetailForTests()), "detail updated to R7");
        testResetStrip();

        // ===== HUD 2.0 状态归一化与展示标签 =====
        check("center".equals(OverlayService.normalizeHudDock(null)), "dock null -> center");
        check("center".equals(OverlayService.normalizeHudDock("invalid")), "dock invalid -> center");
        check("right".equals(OverlayService.normalizeHudDock(" RIGHT ")), "dock right normalized");
        check("left".equals(OverlayService.normalizeHudDock("left")), "dock left normalized");

        check("auto".equals(OverlayService.normalizeLeftCompanionMode(null)), "leftMode null -> auto");
        check("auto".equals(OverlayService.normalizeLeftCompanionMode("unknown")), "leftMode unknown -> auto");
        check("bonds".equals(OverlayService.normalizeLeftCompanionMode("bonds")), "leftMode bonds");
        check("leak".equals(OverlayService.normalizeLeftCompanionMode("LEAK")), "leftMode leak");
        check("dps".equals(OverlayService.normalizeLeftCompanionMode("dps")), "leftMode dps");
        check("off".equals(OverlayService.normalizeLeftCompanionMode("off")), "leftMode off");

        check("minimal".equals(OverlayService.normalizeLeftCompanionStyle(null)), "style null -> minimal");
        check("minimal".equals(OverlayService.normalizeLeftCompanionStyle("other")), "style invalid -> minimal");
        check("frosted".equals(OverlayService.normalizeLeftCompanionStyle("FROSTED")), "style frosted");

        check("closure".equals(OverlayService.normalizeHudTheme(null)), "theme null -> closure");
        check("protocol".equals(OverlayService.normalizeHudTheme("protocol")), "theme protocol");
        check("ursus".equals(OverlayService.normalizeHudTheme("URSUS")), "theme ursus");
        check("endfield".equals(OverlayService.normalizeHudTheme("endfield")), "theme endfield");
        check("closure".equals(OverlayService.normalizeHudTheme("nope")), "theme invalid -> closure");

        check("左侧信息:随阶段 ▾".equals(OverlayService.leftModeButtonLabel("auto")), "stage mode is not occlusion");
        check("左侧信息:盟约 ▾".equals(OverlayService.leftModeButtonLabel("bonds")), "label bonds");
        check("左侧信息:漏兜 ▾".equals(OverlayService.leftModeButtonLabel("leak")), "label leak");
        check("左侧信息:DPS ▾".equals(OverlayService.leftModeButtonLabel("dps")), "label dps");
        check("左侧信息:已关 ▾".equals(OverlayService.leftModeButtonLabel("off")), "label off");
        testPanelAlphaMigration();

        // ===== HUD 2.0 阶段自动视图推导（auto -> bonds / leak / dps / off）=====
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("off", "prep", 8, true, false)),
            "off hides companion even with multi-seat telemetry");
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 8, false, false)),
            "solo / no multi-seat hides companion in auto");
        check("off".equals(OverlayService.resolveEffectiveLeftCompanionView("bonds", "prep", 8, false, false)),
            "solo / no multi-seat hides companion even when locked");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 8, true, false)),
            "auto + prep -> bonds");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "special_prep", 1, true, false)),
            "auto + special_prep -> bonds");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "battle", 8, true, false)),
            "auto + battle -> leak");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "assist", 8, true, false)),
            "auto + assist -> leak");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "boss", 14, true, true)),
            "auto + boss -> dps");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("auto", "prep", 15, true, false)),
            "auto + R15 -> dps");
        check("leak".equals(OverlayService.resolveEffectiveLeftCompanionView("leak", "prep", 8, true, false)),
            "locked leak overrides prep phase");
        check("dps".equals(OverlayService.resolveEffectiveLeftCompanionView("dps", "prep", 5, true, false)),
            "locked dps overrides prep phase");
        check("bonds".equals(OverlayService.resolveEffectiveLeftCompanionView("bonds", "boss", 15, true, true)),
            "locked bonds overrides boss phase");

        // ===== HUD 2.0 席位排序（默认原席位序 vs 血量降序 + 淘汰沉底）=====
        List<BattleCaptureState.BondStatus> yanAndSwift = Arrays.asList(
            new BattleCaptureState.BondStatus("炎", 6, 3, true),
            new BattleCaptureState.BondStatus("迅捷", 2, 2, true)
        );
        List<BattleCaptureState.BondStatus> yanClash = Arrays.asList(
            new BattleCaptureState.BondStatus("炎", 4, 3, true),
            new BattleCaptureState.BondStatus("迅捷", 4, 2, true)
        );
        List<BattleCaptureState.BondStatus> ursusKo = Collections.singletonList(
            new BattleCaptureState.BondStatus("乌萨斯", 3, 3, true)
        );
        BattleCaptureState.SeatLeakRow seat4 = new BattleCaptureState.SeatLeakRow(4, "四席", false, 28, 5, 2, 1, 1, 1, yanClash);
        BattleCaptureState.SeatLeakRow seat2 = new BattleCaptureState.SeatLeakRow(2, "二席", false, 42, 4, 0, 3, 0, 0, ursusKo);
        BattleCaptureState.SeatLeakRow seat3Ko = new BattleCaptureState.SeatLeakRow(3, "三席", false, 0, 3, 4, 0, 2, 2, ursusKo);
        BattleCaptureState.SeatLeakRow seat1 = new BattleCaptureState.SeatLeakRow(1, "一席", true, 42, 4, 0, 5, 0, 0, yanAndSwift);
        List<BattleCaptureState.SeatLeakRow> unsorted = new ArrayList<>(Arrays.asList(seat4, seat2, seat3Ko, seat1));

        List<BattleCaptureState.SeatLeakRow> bySeat = OverlayService.sortCompanionSeatsToMatchNativeHud(unsorted, false);
        check(bySeat.size() == 4
            && bySeat.get(0).seat == 1 && bySeat.get(1).seat == 2 && bySeat.get(2).seat == 3 && bySeat.get(3).seat == 4,
            "default sort preserves fixed 1..4 seat order");
        check(unsorted.get(0).seat == 4, "sort does not mutate caller list");

        List<BattleCaptureState.SeatLeakRow> byHpSinkKo = OverlayService.sortCompanionSeatsToMatchNativeHud(unsorted, true);
        check(byHpSinkKo.size() == 4
            && byHpSinkKo.get(0).seat == 1 && byHpSinkKo.get(1).seat == 2
            && byHpSinkKo.get(2).seat == 4 && byHpSinkKo.get(3).seat == 3,
            "koSinkSort orders alive by HP desc, breaks ties by seat asc, and sinks KO seat 3 to bottom");
        check(OverlayService.sortCompanionSeatsToMatchNativeHud(null, false).isEmpty(), "null seat list safe");

        // ===== 核心盟约撞车检测（仅统计存活席位中的核心盟约，附加盟约不报撞）=====
        Set<String> clashes = OverlayService.detectClashingCoreCovenants(bySeat);
        check(clashes.contains("炎"), "two alive seats activating 炎 triggers core clash");
        check(!clashes.contains("乌萨斯"), "one alive + one KO seat activating 乌萨斯 does not trigger clash");
        check(!clashes.contains("迅捷"), "sub-covenant 迅捷 does not trigger core clash");

        // ===== 多席位联机判定 & 中文伤害单位 =====
        BattleCaptureState.SeatLeakRow empty2 = new BattleCaptureState.SeatLeakRow(2, "2P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow empty3 = new BattleCaptureState.SeatLeakRow(3, "3P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.SeatLeakRow empty4 = new BattleCaptureState.SeatLeakRow(4, "4P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList());
        BattleCaptureState.LeakSnapshot soloLeak = new BattleCaptureState.LeakSnapshot(
            0, 0, 0, 0, Arrays.asList(seat1, empty2, empty3, empty4), Collections.<BattleCaptureState.EnemyCount>emptyList());
        BattleCaptureState.BossSnapshot emptyBoss = new BattleCaptureState.BossSnapshot(
            "", "终局首领", -1, 0, -1, 0, 0, 1, Collections.<BattleCaptureState.BossPlayerRow>emptyList());
        BattleCaptureState.TelemetrySnapshot soloSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, soloLeak, soloLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(!OverlayService.hasMultiSeatTelemetry(null), "null telemetry is not multi-seat");
        check(!OverlayService.hasMultiSeatTelemetry(soloSnap), "solo mode with placeholder seats is not multi-seat");
        check(!OverlayService.canProbeOcclusion(false, true, "auto", soloSnap, false, () -> false),
                "solo placeholders do not need a left probe");
        check(!OverlayService.canProbeOcclusion(false, true, "bonds", shelf(4, "prep", 1, -1, false), false, () -> false),
                "no seats and no matched shop do not need a probe");

        BattleCaptureState.LeakSnapshot coopLeak = new BattleCaptureState.LeakSnapshot(
            0, 6, 9, 3, bySeat, Collections.<BattleCaptureState.EnemyCount>emptyList());
        BattleCaptureState.TelemetrySnapshot coopSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, coopLeak, coopLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(OverlayService.hasMultiSeatTelemetry(coopSnap), "coop telemetry with >=2 populated seats detected");
        testCollapsedHud(coopLeak);

        BattleCaptureState.TelemetrySnapshot stoppedCoopSnap = new BattleCaptureState.TelemetrySnapshot(
            false, 8, "prep", 1, 42, 6, 8,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, coopLeak, coopLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(!OverlayService.hasMultiSeatTelemetry(stoppedCoopSnap), "vpnRunning=false disables multi-seat companion");

        check("0".equals(OverlayService.formatCompanionDamageCn(0)), "fmt 0");
        check("9800".equals(OverlayService.formatCompanionDamageCn(9800)), "fmt < 1w");
        check("196.4万".equals(OverlayService.formatCompanionDamageCn(1964000)), "fmt wan");
        check("1.25亿".equals(OverlayService.formatCompanionDamageCn(125000000)), "fmt yi");

        // ===== 悬浮球 <-> 顶栏折叠状态机（横屏默认顶栏，点收球缩球，竖屏默认悬浮球）=====
        check(!OverlayService.isBallCollapsedState(true, false, true, false), "landscape defaults to ribbon");
        check(OverlayService.isBallCollapsedState(true, true, false, false), "landscape minimized shows ball");
        check(!OverlayService.isBallCollapsedState(true, true, true, true), "expanded drawer never stays in ball mode");
        check(OverlayService.isBallCollapsedState(false, false, true, false), "portrait defaults to mini ball");
        check(!OverlayService.isBallCollapsedState(false, false, false, false), "portrait tap ball expands ribbon");

        // ===== 未开局不伪造 R01 =====
        BattleCaptureState.TelemetrySnapshot idleSnap = new BattleCaptureState.TelemetrySnapshot(
            true, 0, "idle", 1, -1, -1, 0,
            Collections.<BattleCaptureState.EnemyCount>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            Collections.<BattleCaptureState.RoundWave>emptyList(),
            false, soloLeak, soloLeak, emptyBoss, Collections.<BattleCaptureState.EventLogEntry>emptyList());
        check(OverlayService.resolveActiveMatchRound(idleSnap, 0) == 0, "idle round=0 resolves to 0 (待开局)");
        check(OverlayService.resolveActiveMatchRound(coopSnap, 0) == 8, "live match round resolves to 8");
        check(OverlayService.resolveActiveMatchRound(null, 5) == 5, "pending manual round resolves to 5");

        // ===== 左框防冲突：已就绪/有备战态/有上阵人绝不追加「选牌中」=====
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, true, true, 0), "ready seat never shows picking placeholder");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, true, false, 0), "prep-ready badge already shown -> no duplicate picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 0, false, false, 2), "deployed units > 0 -> no picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(false, 1, false, false, 0), "bond already shown -> no picking text");
        check(!OverlayService.shouldShowPickingPlaceholder(true, 0, false, false, 0), "KO seat -> no picking text");
        check(OverlayService.shouldShowPickingPlaceholder(false, 0, false, false, 0), "non-prep empty seat allows fallback");

        // ===== 意向盟约计数严格走 opCount 且钳制 < threshold（杜绝 坚守2/2 与 0 人残余层数）=====
        BattleCaptureState.BondStatus steadStackBug = new BattleCaptureState.BondStatus("steadShip", "坚守", 2, 1, 2, 0, 2, 2, false);
        check(OverlayService.resolveIntentBondCount(steadStackBug) == 1, "inactive 1-op 2-stack bond shows 1/2, not 2/2");
        BattleCaptureState.BondStatus zeroOpLeftover = new BattleCaptureState.BondStatus("indomShip", "不屈", 4, 0, 4, 0, 4, 2, false);
        check(OverlayService.resolveIntentBondCount(zeroOpLeftover) == 0, "0-op leftover stacks suppressed");
        BattleCaptureState.BondStatus activeYan = new BattleCaptureState.BondStatus("yanShip", "炎", 9, 3, 9, 0, 9, 3, true);
        check(OverlayService.resolveIntentBondCount(activeYan) == 0, "active bond skipped from intent");
        BattleCaptureState.BondStatus arcaneOne = new BattleCaptureState.BondStatus("arcaneShip", "奥术", 1, 1, 0, 0, 0, 2, false);
        check(OverlayService.resolveIntentBondCount(arcaneOne) == 1, "arcane 1/2 intent kept");

        BattleCaptureState.resetMatch();
        StrongholdWireDecoder.Event lineup = new StrongholdWireDecoder.Event("preparation");
        lineup.seat = 1;
        lineup.round = 2;
        lineup.wireBondsBySeat.put(1, Arrays.asList(
            new StrongholdWireDecoder.WireBond("siracusaShip", 30, 3, true),
            new StrongholdWireDecoder.WireBond("siracusaShip", 4, 2, 6, 1, false),
            new StrongholdWireDecoder.WireBond("investShip", 4, 1, false),
            new StrongholdWireDecoder.WireBond("sargonShip", 7, 0, false),
            new StrongholdWireDecoder.WireBond("yanShip", 7, 3, false)));
        BattleCaptureState.accept(lineup);
        List<BattleCaptureState.BondStatus> intents = OverlayService.companionIntents(BattleCaptureState.getSeatBonds(1));
        check(intents.size() == 2 && "叙拉1/3".equals(OverlayService.companionBondLabel(intents.get(0)))
            && "投资1/3".equals(OverlayService.companionBondLabel(intents.get(1))), "never turn stacks into 2/3");
        check("炎9层".equals(OverlayService.companionBondLabel(activeYan)), "active stacked covenant shows layers, not people");
        check("炎3".equals(OverlayService.companionBondLabel(new BattleCaptureState.BondStatus("炎", 3, 3))),
            "no stack observation: keep the active head count, never invent layers");
        check(OverlayService.companionIntents(Arrays.asList(activeYan, arcaneOne)).isEmpty(), "hide intentions with an active core");
        lineup.round = 1;
        lineup.wireBondsBySeat.put(1, Collections.emptyList());
        BattleCaptureState.accept(lineup);
        check(!BattleCaptureState.getSeatBonds(1).isEmpty(), "late preparation cannot overwrite newer seat data");
        lineup.round = 2;
        BattleCaptureState.accept(lineup);
        check(BattleCaptureState.getSeatBonds(1).isEmpty(), "explicit empty snapshot clears the seat");
        BattleCaptureState.resetMatch();

        // ===== 策略家短名与 SeatLeakRow 扩展字段对齐 PC =====
        check("鸭爵".equals(BattleCaptureState.shortStrategistName("鸭爵·“神秘顾客”")), "short strategist duck");
        check("大嘴莫布".equals(BattleCaptureState.shortStrategistName("大嘴莫布·全场聚焦")), "short strategist mob");
        check("Pith".equals(BattleCaptureState.shortStrategistName("盟约·辅助干员")), "short strategist pith");
        check("伊奥莱塔·罗素".equals(BattleCaptureState.shortStrategistName("伊奥莱塔·罗素")), "keep full Ioletta");
        check("Mech".equals(BattleCaptureState.shortStrategistName("Mechanist·机械师")), "short mechanist");
        BattleCaptureState.SeatLeakRow richSeat = new BattleCaptureState.SeatLeakRow(
            2, "队友B", false, 24, 2, 0, 1, 0, 0, yanAndSwift, "鸭爵", 3, 1);
        check("鸭爵".equals(richSeat.strategist) && richSeat.deployedCount == 3 && richSeat.goldenCount == 1,
            "SeatLeakRow carries strategist and unit counts");

        // 2-player (duo) & 3-player (trio) room filtering and vertical centering geometry
        List<BattleCaptureState.SeatLeakRow> duoRaw = Arrays.asList(
            new BattleCaptureState.SeatLeakRow(1, "缪尔赛思博士", false, 25, 5, 14, 1, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(2, "复奏博士", true, 8, 5, 15, 11, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(3, "3P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(4, "4P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList())
        );
        List<BattleCaptureState.SeatLeakRow> duoFiltered = OverlayService.filterPopulatedCompanionSeats(duoRaw);
        check(duoFiltered.size() == 2 && duoFiltered.get(0).seat == 1 && duoFiltered.get(1).seat == 2,
            "Duo private room drops unfilled phantom seats 3 & 4");

        List<BattleCaptureState.SeatLeakRow> trioRaw = Arrays.asList(
            new BattleCaptureState.SeatLeakRow(1, "甲", true, 20, 5, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(2, "乙", false, 0, 4, 3, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(3, "丙", false, 14, 5, 1, 2, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList()),
            new BattleCaptureState.SeatLeakRow(4, "4P", false, -1, 0, 0, 0, 0, 0, Collections.<BattleCaptureState.BondStatus>emptyList())
        );
        List<BattleCaptureState.SeatLeakRow> trioFiltered = OverlayService.filterPopulatedCompanionSeats(trioRaw);
        check(trioFiltered.size() == 3 && trioFiltered.get(1).seat == 2,
            "Trio private room retains KO teammate and drops unfilled seat 4");

        AndroidOverlayGeometry.ScreenLayout fhd = AndroidOverlayGeometry.computeScreenLayout(1920, 1080, 0, 0, -1, 3.0f);
        int y4_0 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 0, 4);
        int y4_1 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 1, 4);
        int y4_2 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 2, 4);
        int y2_0 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 0, 2);
        int y2_1 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 1, 2);
        int y3_0 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 0, 3);
        int y3_2 = AndroidOverlayGeometry.leftCompanionSlotY(fhd, 2, 3);
        check(y2_0 == y4_1 && y2_1 == y4_2, "Android duo slots align vertically with 4-player slots 1 & 2");
        check(y3_0 > y4_0 && y3_0 < y4_1 && Math.abs((y3_0 + y3_2) - (y4_0 + AndroidOverlayGeometry.leftCompanionSlotY(fhd, 3, 4))) <= 2,
            "Android trio slots center symmetrically around 4-player column midpoint");

        for (int divisor : new int[]{1, 2}) {
            int w = 1920 / divisor, h = 1080 / divisor, stride = 4 * w + 32;
            java.nio.ByteBuffer pixels = java.nio.ByteBuffer.allocate(h * stride);
            for (int[] segment : new int[][]{{413,590}, {32,142}, {120,615}}) {
                for (int x = segment[0] / divisor; x < segment[1] / divisor; x++) {
                    int off = 694 / divisor * stride + x * 4;
                    pixels.put(off + 1, (byte)159).put(off + 2, (byte)255);
                }
                boolean detail = AndroidOverlayGeometry.detectDetailBlueBar(pixels, pixels.limit(), w, h, stride, 4, 0);
                check(detail == (segment[0] == 120), "only a connected bar hides left frames; never rim + blue goal");
            }
            // Thick detail bar anchored at left edge (x=0..175) + right segment (x=468..678) across 11 ref-px
            // MUST still trigger when PRTS's 3rd companion bar covers the middle segment (x=175..468).
            java.nio.ByteBuffer occluded = java.nio.ByteBuffer.allocate(h * stride);
            for (int y = 554 / divisor; y < 565 / divisor; y++) {
                for (int x = 0; x < 175 / divisor; x++) {
                    int off = y * stride + x * 4;
                    occluded.put(off + 1, (byte)159).put(off + 2, (byte)255);
                }
                for (int x = 468 / divisor; x < 678 / divisor; x++) {
                    int off = y * stride + x * 4;
                    occluded.put(off + 1, (byte)159).put(off + 2, (byte)255);
                }
            }
            check(AndroidOverlayGeometry.detectDetailBlueBar(occluded, occluded.limit(), w, h, stride, 4, 0),
                    "companion-occluded thick detail bar must still hide left frames");
        }

        // Operator detail pixel predicates & hysteresis state machine
        check(AndroidOverlayGeometry.isCrimsonExitPixel(170, 24, 32), "Crimson exit door red matches");
        check(!AndroidOverlayGeometry.isCrimsonExitPixel(160, 155, 150), "Neutral gray is not crimson exit door");
        check(AndroidOverlayGeometry.isDetailBlueBarPixel(0, 152, 245), "Cyan-blue operator detail HP bar matches");
        check(!AndroidOverlayGeometry.isDetailBlueBarPixel(200, 210, 220), "Light gray is not detail blue bar");

        AndroidOverlayGeometry.BoardHudProbeState probe = new AndroidOverlayGeometry.BoardHudProbeState();
        // Fail-open when board exit door never seen and no blue bar
        check(!probe.update(false, 0f, false) && !probe.update(false, 0f, false),
            "BoardHudProbeState fails open when exit door never seen and no blue bar");
        // Latch on seeing crimson exit door -> 2-tick hide on Operator Detail -> 1-tick instant restore
        check(!probe.update(false, 0.80f, false) && probe.boardAnchorSeenOnce, "Crimson exit door latches boardAnchorSeenOnce");
        check(!probe.update(false, 0f, true), "First missing-exit tick debounces without flicker");
        check(probe.update(false, 0f, true), "Second missing-exit tick auto-hides left companion for Operator Detail");
        check(!probe.update(false, 0.80f, false), "Returning to board restores left companion in 1 tick");

        // Left-docked ribbon fallback relies on blue bar
        AndroidOverlayGeometry.BoardHudProbeState blockedProbe = new AndroidOverlayGeometry.BoardHudProbeState();
        check(!blockedProbe.update(true, 0f, true), "Left-docked ribbon debounces first blue-bar tick");
        check(blockedProbe.update(true, 0f, true), "Left-docked ribbon auto-hides on 2nd blue-bar tick");
        check(!blockedProbe.update(true, 0f, false), "Left-docked ribbon restores when blue bar disappears");

        // Operator detail blue bar MUST take priority even when top-left crimson exit door stays visible (real PC/Android layout)
        AndroidOverlayGeometry.BoardHudProbeState detailWithDoorProbe = new AndroidOverlayGeometry.BoardHudProbeState();
        check(!detailWithDoorProbe.update(false, 0.72f, false), "Normal board with red exit door keeps left companion visible");
        check(!detailWithDoorProbe.update(false, 0.70f, true), "First blue-bar tick with red door still visible debounces");
        check(detailWithDoorProbe.update(false, 0.70f, true), "Second blue-bar tick with red door still visible hides left companion");
        check(!detailWithDoorProbe.update(false, 0.72f, false), "Closing operator detail restores left companion in 1 tick");

        check(AndroidOverlayGeometry.isDetailBlueBarPixel(0, 159, 255), "Real operator detail electric cyan-blue HP bar matches");
        check(!AndroidOverlayGeometry.isDetailBlueBarPixel(15, 23, 42), "Dark slate UI background does not match detail blue bar");

        String settleView = OverlayService.resolveEffectiveLeftCompanionView("auto", "settle", 8, true, false);
        OverlayService.LeftDecision show = OverlayService.decideLeft(true, .8f, true, false, false, false, false, settleView, bySeat);
        check("leak".equals(settleView) && show == OverlayService.LeftDecision.SHOW && show.hasButton(),
                "settle retains visible leak rows and hide button");
        check(!show.actual(false, true, .8f).hasButton() && !show.actual(true, false, .8f).hasButton()
                && !show.actual(true, true, 0).hasButton() && show.actual(true, true, .79f) == show,
                "no hide action before attach, on invisible window or zero alpha");
        check(OverlayService.decideLeft(true,.8f,true,false,true,false,false,"leak",bySeat) == OverlayService.LeftDecision.DETAIL
                && OverlayService.decideLeft(true,.8f,true,true,false,false,false,"leak",bySeat) == OverlayService.LeftDecision.OCCLUDED
                && OverlayService.decideLeft(true,.8f,false,false,false,false,false,"leak",bySeat) == OverlayService.LeftDecision.VISUAL,
                "both automatic paths and visual controller report hidden instead of offering hide");
        check(OverlayService.decideLeft(true,.8f,false,true,true,true,false,"leak",bySeat) == OverlayService.LeftDecision.MANUAL,
                "manual restore action survives automatic avoidance");
        check(!OverlayService.decideLeft(false,.8f,true,false,false,false,false,"leak",bySeat).hasButton()
                && !OverlayService.decideLeft(true,0,true,false,false,false,false,"leak",bySeat).hasButton()
                && !OverlayService.decideLeft(true,.8f,true,false,false,false,false,"off",bySeat).hasButton()
                && !OverlayService.decideLeft(true,.8f,true,false,false,false,false,"leak",Collections.emptyList()).hasButton()
                && !OverlayService.decideLeft(true,.8f,true,false,false,false,false,"leak",Arrays.asList(seat3Ko, seat3Ko)).hasButton()
                && !OverlayService.LeftDecision.WINDOW_ERROR.hasButton(), "blocked rows never advertise a hide action");
        for (int i = 0; i < 20; i++) {
            SceneDiagnostics.leftWindow(12000 + i, show, "settle", 8, 4, true, true, .79f, null);
        }
        check(SceneDiagnostics.recentLeft().length() == 1, "stable HUD state is not logged repeatedly");
        for (int i = 0; i < 18; i++) {
            SceneDiagnostics.leftWindow(12020 + i, OverlayService.LeftDecision.WINDOW_ERROR, "prep", 1 + i % 15, 4,
                    false, false, 0f, new IllegalArgumentException("sensitive content"));
        }
        org.json.JSONArray changes = SceneDiagnostics.recentLeft();
        check(changes.length() == 16 && changes.getJSONObject(15).getInt("ms") == 37
                && changes.getJSONObject(15).getString("error").equals("IllegalArgumentException")
                && !changes.toString().contains("sensitive"), "bounded relative-time diagnostics never keep exception messages");

        // ===== R6 P1-01: Android 12+ overlapping FLAG_NOT_TOUCHABLE opacity budget =====
        {
            AndroidOverlayGeometry.ScreenLayout fhdOpacity = AndroidOverlayGeometry.computeScreenLayout(1920, 1080, 0, 0, -1, 2.0f);
            // Default calibration: 4-player left companion & shop strip do NOT overlap -> keep crisp 0.79 alpha
            int defLeftX = AndroidOverlayGeometry.leftCompanionX(fhdOpacity, AndroidOverlayGeometry.OverlayCalibration.DEFAULT);
            int defLeftY = AndroidOverlayGeometry.leftCompanionSlotY(fhdOpacity, 0, 4, AndroidOverlayGeometry.OverlayCalibration.DEFAULT);
            int defPitch = AndroidOverlayGeometry.leftCompanionSlotPitch(fhdOpacity, AndroidOverlayGeometry.OverlayCalibration.DEFAULT);
            AndroidOverlayGeometry.RectInt defLeft = new AndroidOverlayGeometry.RectInt(defLeftX, defLeftY, 420, 4 * defPitch);
            AndroidOverlayGeometry.RectInt defShop = AndroidOverlayGeometry.computeShopStripBounds(fhdOpacity, AndroidOverlayGeometry.OverlayCalibration.DEFAULT);
            check(!AndroidOverlayGeometry.rectsOverlap(defLeft, defShop), "Default 1080p left & shop bounds are disjoint");
            int defDepth = AndroidOverlayGeometry.maxOverlapDepthForIndex(new AndroidOverlayGeometry.RectInt[]{ defLeft, defShop }, 0);
            check(defDepth == 1, "Disjoint windows have overlap depth 1");
            float defAlpha = AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, 0.8f, defDepth);
            check(Math.abs(defAlpha - 0.79f) < 0.002f, "Non-overlapping window keeps full 0.79 alpha");

            // Extreme legal calibration (Track 1 P1-01 exact reproduction): left Y=+120, shop Y=-120, shop scale=110%
            AndroidOverlayGeometry.OverlayCalibration extreme = new AndroidOverlayGeometry.OverlayCalibration(100, 0, 120, 100, 0, -120, 110, -1);
            int extLeftX = AndroidOverlayGeometry.leftCompanionX(fhdOpacity, extreme);
            int extLeftY = AndroidOverlayGeometry.leftCompanionSlotY(fhdOpacity, 0, 4, extreme);
            int extPitch = AndroidOverlayGeometry.leftCompanionSlotPitch(fhdOpacity, extreme);
            AndroidOverlayGeometry.RectInt extLeft = new AndroidOverlayGeometry.RectInt(extLeftX, extLeftY, 420, 4 * extPitch);
            AndroidOverlayGeometry.RectInt extShop = AndroidOverlayGeometry.computeShopStripBounds(fhdOpacity, extreme);
            check(AndroidOverlayGeometry.rectsOverlap(extLeft, extShop), "Extreme offset left & shop bounds overlap");
            AndroidOverlayGeometry.RectInt[] pair = new AndroidOverlayGeometry.RectInt[]{ extLeft, extShop };
            check(AndroidOverlayGeometry.maxOverlapDepthForIndex(pair, 0) == 2
                    && AndroidOverlayGeometry.maxOverlapDepthForIndex(pair, 1) == 2,
                "Overlapping pair reports depth 2 for both windows");
            float pairAlpha = AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, 0.8f, 2);
            double combinedPair = 1.0d - Math.pow(1.0d - pairAlpha, 2);
            check(pairAlpha > 0.45f && combinedPair <= 0.80d,
                "Overlapping 2-window combined opacity stays strictly <= 0.80 (" + combinedPair + ")");

            // Triple overlap + tight custom system limits (0.8, 0.5, 0.03, 0.0)
            AndroidOverlayGeometry.RectInt ribbon = new AndroidOverlayGeometry.RectInt(120, 620, 400, 60);
            AndroidOverlayGeometry.RectInt[] triple = new AndroidOverlayGeometry.RectInt[]{ extLeft, extShop, ribbon };
            check(AndroidOverlayGeometry.maxOverlapDepthForIndex(triple, 0) == 3, "Triple common overlap reports depth 3");
            for (float cap : new float[]{ 0.8f, 0.5f, 0.03f }) {
                float a3 = AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, cap, 3);
                double comb3 = 1.0d - Math.pow(1.0d - a3, 3);
                check(a3 > 0f && comb3 <= cap + 1e-6d, "Triple overlap combined opacity <= cap " + cap);
            }
            check(AndroidOverlayGeometry.passThroughOverlayAlpha(0.79f, 0f, 1) == 0f, "Zero max obscuring opacity yields 0 alpha");
        }

        // ===== R6 P2-05: Stale detail-drawer auto-hide recovery without wiping manual quick-hide =====
        {
            OverlayService.resetVisualFits();
            long gen = OverlayService.currentFitGeneration();
            long detailGen0 = OverlayService.currentDetailProbeGeneration();
            OverlayService.recordDetailAutoHidden(gen, true, 1000L);
            // Renewing with same true value keeps lease alive
            OverlayService.recordDetailAutoHidden(gen, true, 3000L);
            check(!OverlayService.expireStaleDetailAutoHidden(4500L), "Fresh detail frames keep auto-hide active");
            // Stalled MediaProjection past DETAIL_SAMPLE_STALE_MS automatically recovers & bumps detailProbeGeneration
            check(OverlayService.expireStaleDetailAutoHidden(3000L + AndroidOverlayGeometry.DETAIL_SAMPLE_STALE_MS + 50L),
                "Stale detail auto-hide expires after frame stall");
            check(OverlayService.currentDetailProbeGeneration() != detailGen0,
                "Expiring stale detail auto-hide bumps detailProbeGeneration to reset consecutive hit streak");
            check(!OverlayService.expireStaleDetailAutoHidden(10000L), "Second expire check is a no-op once recovered");
        }

        // Top ribbon tap recognition (normal ACTION_UP + HyperOS pilferPointers stationary ACTION_CANCEL)
        check(OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_UP, false, 80L, false),
            "Normal stationary ACTION_UP triggers ribbon tap");
        check(!OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_UP, true, 80L, false),
            "Dragged ACTION_UP does not trigger ribbon tap");
        check(!OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_UP, false, 80L, true),
            "Already-fired ACTION_UP does not double trigger");
        check(OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_CANCEL, false, 180L, false),
            "Stationary ACTION_CANCEL within 15..650ms (HyperOS pilferPointers) still triggers tap");
        check(!OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_CANCEL, true, 180L, false),
            "Moved ACTION_CANCEL (status bar pull-down swipe) never triggers tap");
        check(!OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_CANCEL, false, 5L, false),
            "Instant <15ms ACTION_CANCEL does not trigger ghost tap");
        check(!OverlayService.shouldTriggerRibbonTap(android.view.MotionEvent.ACTION_CANCEL, false, 900L, false),
            "Long >650ms ACTION_CANCEL does not trigger tap");

        // ===== WindowAttachmentRegistry：同帧重复 addView 防自杀 + 未完成 VSYNC 挂载即销毁防僵尸残影 =====
        final java.util.Set<Object> wmGlobal = Collections.newSetFromMap(new java.util.IdentityHashMap<Object, Boolean>());
        final int[] hostOps = new int[3]; // 0=add, 1=update, 2=remove
        OverlayService.WindowHost<Object, String> asyncAttachHost = new OverlayService.WindowHost<Object, String>() {
            // 模拟 Android 真实行为：addView 后在 VSYNC 前 View.isAttachedToWindow() 仍返回 false
            @Override public boolean isAttached(Object view) { return false; }
            @Override public void add(Object view, String params) {
                if (!wmGlobal.add(view)) {
                    throw new IllegalStateException("View has already been added to the window manager");
                }
                hostOps[0]++;
            }
            @Override public void update(Object view, String params) {
                if (!wmGlobal.contains(view)) {
                    throw new IllegalArgumentException("View not attached to window manager");
                }
                hostOps[1]++;
            }
            @Override public void remove(Object view, boolean immediate) {
                if (!wmGlobal.remove(view)) {
                    throw new IllegalArgumentException("View not attached to window manager");
                }
                hostOps[2]++;
            }
        };

        OverlayService.WindowAttachmentRegistry<Object, String> reg = new OverlayService.WindowAttachmentRegistry<>();
        Object fakeRibbon = new Object();
        Object fakeEdge = new Object();

        // 1. 横竖屏切换同帧连续两次 addOrUpdate：第 1 次 addView，第 2 次自动走 updateViewLayout，绝不抛 IllegalStateException
        check(reg.addOrUpdate(asyncAttachHost, fakeRibbon, "p1"), "First addOrUpdate adds view to WM");
        check(!reg.addOrUpdate(asyncAttachHost, fakeRibbon, "p2"), "Same-frame second addOrUpdate updates instead of double-addView");
        check(hostOps[0] == 1 && hostOps[1] == 1 && wmGlobal.contains(fakeRibbon),
            "Double same-frame addOrUpdate performs 1 add + 1 update with zero IllegalStateException");

        // 2. addView 后在 VSYNC 前（isAttachedToWindow 仍为 false）立即销毁：仍能精准 removeViewImmediate，绝不泄漏僵尸顶栏
        check(reg.remove(asyncAttachHost, fakeRibbon, true), "Same-frame remove before VSYNC removes tracked view");
        check(hostOps[2] == 1 && wmGlobal.isEmpty() && reg.size() == 0,
            "Same-frame remove leaves zero zombie windows in WindowManagerGlobal");

        // 3. 极端竞态：若底层 WM 已存在该视图但登记表丢失，addOrUpdate 捕获 IllegalStateException 并补登转 update
        wmGlobal.add(fakeEdge);
        check(!reg.addOrUpdate(asyncAttachHost, fakeEdge, "e1"), "Recovers from already-added IllegalStateException via update");
        check(reg.isAdded(asyncAttachHost, fakeEdge) && hostOps[1] == 2, "Recovered view is tracked and updated");

        // 4. sweepAll 彻底清场所有残留窗口（防旧 Service 实例异常退出后叠出双层顶栏）
        reg.addOrUpdate(asyncAttachHost, fakeRibbon, "p3");
        reg.sweepAll(asyncAttachHost, true);
        check(wmGlobal.isEmpty() && reg.size() == 0, "sweepAll clears every tracked overlay window");

        Object shop = new Object();
        List<Set<Integer>> draws = new ArrayList<>();
        Set<String> targets = new java.util.HashSet<>(Arrays.asList("星极", "霜叶"));
        Set<String> none = Collections.emptySet();
        BattleCaptureState.ShopGoodSnapshot a = new BattleCaptureState.ShopGoodSnapshot(0, 2, 230, false, "", "", "星极", false);
        BattleCaptureState.ShopGoodSnapshot b = new BattleCaptureState.ShopGoodSnapshot(1, 1, 0, false, "", "", "霜叶", false);
        int adds = hostOps[0], updates = hostOps[1];
        for (List<BattleCaptureState.ShopGoodSnapshot> goods : Arrays.asList(Arrays.asList(a, b),
                Collections.singletonList(a), Arrays.asList(a, b), Collections.<BattleCaptureState.ShopGoodSnapshot>emptyList())) {
            BattleCaptureState.TelemetrySnapshot snap = new BattleCaptureState.TelemetrySnapshot(true, 4, "prep", 1,
                    20, 0, 0, null, null, null, false, null, null, null, null, "", goods,
                    Collections.emptyMap(), none, draws.size() + 1);
            java.util.Map<Integer, String> hits = OverlayService.computeShopHighlights(snap, targets, none, none,
                    none, none, true, true, true, none);
            if (hits.isEmpty()) reg.remove(asyncAttachHost, shop, true);
            else {
                reg.addOrUpdate(asyncAttachHost, shop, "same bounds");
                draws.add(hits.keySet());
            }
        }
        check(draws.size() == 3 && draws.get(0).size() == 2 && draws.get(1).equals(Collections.singleton(5))
                && draws.get(2).equals(draws.get(0)), "A+B -> A -> A+B redraws both same-window changes");
        check(hostOps[0] == adds + 1 && hostOps[1] == updates + 2 && reg.size() == 0 && wmGlobal.isEmpty(),
                "empty shelf removes the only shop window, including before VSYNC");

        // 5. 悬浮窗 WebView IME 输入类型净化：剥离密码安全键盘变体并强制关闭横屏全屏 Extract UI
        int webPwd = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD;
        int sanitizedWebPwd = GuideWebView.sanitizeOverlayInputType(webPwd);
        check((sanitizedWebPwd & android.text.InputType.TYPE_MASK_VARIATION) == 0
            && (sanitizedWebPwd & android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS) != 0,
            "Web password inputType is stripped of secure-keyboard variation in overlay");
        int stdPwd = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD;
        check((GuideWebView.sanitizeOverlayInputType(stdPwd) & android.text.InputType.TYPE_MASK_VARIATION) == 0,
            "Standard password inputType is stripped in overlay");
        int numInput = android.text.InputType.TYPE_CLASS_NUMBER;
        check(GuideWebView.sanitizeOverlayInputType(numInput) == numInput,
            "Numeric inputType is preserved untouched");
        int sanitizedIme = GuideWebView.sanitizeOverlayImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        check((sanitizedIme & android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI) != 0
            && (sanitizedIme & android.view.inputmethod.EditorInfo.IME_FLAG_NO_FULLSCREEN) != 0
            && (sanitizedIme & android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING) != 0,
            "Overlay IME disables landscape fullscreen extract UI and personalized learning");

        // 6. 安卓端游戏占位栏去除/异形挖孔单边黑边自动视觉检测与双端同步（左框 + 商店描框）
        final int dw = 1280, dh = 575;
        final float dScale = dh / 1080f;
        // Case A: Placeholder bar removed (0px left/right black bars, solid red exit door at x_ref=65..147 -> center=105.6*scale)
        java.nio.ByteBuffer noBarBuf = buildSyntheticFrame(dw, dh, 0, 0, Math.round(65.3f * dScale), Math.round(146.9f * dScale), false);
        AndroidOverlayGeometry.HorizontalInsets noBarDetected = AndroidOverlayGeometry.detectHorizontalUiInsets(noBarBuf, noBarBuf.limit(), dw, dh, dw * 4, 4);
        check(noBarDetected != null && noBarDetected.leftInset == 0 && noBarDetected.rightInset == 0,
            "Removed placeholder bar auto-detects (0, 0) instead of forcing ultra-wide/cutout inset");

        // Case B: Asymmetric left camera black bar (108px on left, 0px on right) -> left companion shifts +108, shop stays flush right
        final int asymW = 2400, asymH = 1080;
        java.nio.ByteBuffer leftBarBuf = buildSyntheticFrame(asymW, asymH, 108, 0, 108 + 65, 108 + 147, false);
        AndroidOverlayGeometry.HorizontalInsets leftBarDetected = AndroidOverlayGeometry.detectHorizontalUiInsets(leftBarBuf, leftBarBuf.limit(), asymW, asymH, asymW * 4, 4);
        check(leftBarDetected != null && Math.abs(leftBarDetected.leftInset - 108) <= 3 && leftBarDetected.rightInset == 0,
            "Asymmetric left placeholder bar auto-detects (108, 0)");
        AndroidOverlayGeometry.ScreenLayout asymLayout = AndroidOverlayGeometry.computeScreenLayout(
            asymW, asymH, 108, 0, -1, 3.0f, leftBarDetected.leftInset, leftBarDetected.rightInset);
        check(asymLayout.gameLeft == leftBarDetected.leftInset && (asymLayout.gameLeft + asymLayout.gameW) == asymW,
            "Asymmetric layout aligns left companion to left bar while keeping shop highlight flush right");

        // Case C: Rotated 180° -> right camera black bar (0px on left, 108px on right)
        java.nio.ByteBuffer rightBarBuf = buildSyntheticFrame(asymW, asymH, 0, 108, 65, 147, false);
        AndroidOverlayGeometry.HorizontalInsets rightBarDetected = AndroidOverlayGeometry.detectHorizontalUiInsets(rightBarBuf, rightBarBuf.limit(), asymW, asymH, asymW * 4, 4);
        check(rightBarDetected != null && rightBarDetected.leftInset == 0 && Math.abs(rightBarDetected.rightInset - 108) <= 3,
            "Rotated 180deg right placeholder bar auto-detects (0, 108)");
        AndroidOverlayGeometry.ScreenLayout rightLayout = AndroidOverlayGeometry.computeScreenLayout(
            asymW, asymH, 0, 108, -1, 3.0f, rightBarDetected.leftInset, rightBarDetected.rightInset);
        check(rightLayout.gameLeft == 0 && (rightLayout.gameLeft + rightLayout.gameW) == (asymW - rightBarDetected.rightInset),
            "Rotated 180deg layout keeps left companion at 0 while shifting shop highlight inward by right bar");

        // Case D: Symmetric in-game margin (62px each side on 1280x575 with non-black grey placeholder bars)
        java.nio.ByteBuffer symBuf = buildSyntheticFrame(dw, dh, 0, 0, 62 + Math.round(65.3f * dScale), 62 + Math.round(146.9f * dScale), false);
        AndroidOverlayGeometry.HorizontalInsets symDetected = AndroidOverlayGeometry.detectHorizontalUiInsets(symBuf, symBuf.limit(), dw, dh, dw * 4, 4);
        check(symDetected != null && Math.abs(symDetected.leftInset - 62) <= 2 && Math.abs(symDetected.rightInset - 62) <= 2,
            "Symmetric in-game margin auto-detects (~62, ~62) matching real Android screenshots");

        // Case E: All-black loading frame returns null (never corrupts layout)
        java.nio.ByteBuffer blackBuf = buildSyntheticFrame(dw, dh, 0, 0, 0, 0, true);
        check(AndroidOverlayGeometry.detectHorizontalUiInsets(blackBuf, blackBuf.limit(), dw, dh, dw * 4, 4) == null,
            "All-black loading screen returns null without false inset");

        // Case F: HorizontalInsetStabilizer requires 3 agreeing frames, ignores micro-jitter <= 6px, and manual cutoutMarginPct still overrides auto
        AndroidOverlayGeometry.HorizontalInsetStabilizer stab = new AndroidOverlayGeometry.HorizontalInsetStabilizer();
        check(stab.update(dw, dh, new AndroidOverlayGeometry.HorizontalInsets(0, 0)) == null, "1st frame debounces");
        check(stab.update(dw, dh, new AndroidOverlayGeometry.HorizontalInsets(2, 0)) == null, "2nd frame debounces");
        AndroidOverlayGeometry.HorizontalInsets committed = stab.update(dw, dh, new AndroidOverlayGeometry.HorizontalInsets(0, 0));
        check(committed != null && committed.leftInset <= 2 && committed.rightInset == 0, "3rd agreeing frame commits auto inset");
        check(stab.update(dw, dh, new AndroidOverlayGeometry.HorizontalInsets(4, 0)) == null, "Micro-jitter <= 6px does not re-trigger layout churn");
        AndroidOverlayGeometry.ScreenLayout manualWins = AndroidOverlayGeometry.computeScreenLayout(asymW, asymH, 108, 0, 5, 3.0f, 0, 0);
        check(manualWins.gameLeft == Math.round(asymW * 0.05f), "Explicit manual cutoutMarginPct overrides auto-detected insets");

        // ===== v3.2.6 安卓几何降采样坐标还原、独立校准参数、单侧/双侧占位模式与商店目标过滤 =====
        // 1. scaleDetectedInsetsToScreen: 将 1920px 降采样帧测得的 inset 还原到真实物理屏分辨率
        AndroidOverlayGeometry.HorizontalInsets scaledPhone = AndroidOverlayGeometry.scaleDetectedInsetsToScreen(
            1920, 864, 2400, 1080, new AndroidOverlayGeometry.HorizontalInsets(92, 92));
        check(scaledPhone != null && scaledPhone.leftInset == 115 && scaledPhone.rightInset == 115,
            "1920x864 downsampled insets (92,92) scale linearly back to 2400x1080 (115,115)");
        AndroidOverlayGeometry.HorizontalInsets scaledTablet = AndroidOverlayGeometry.scaleDetectedInsetsToScreen(
            1920, 1200, 2560, 1600, new AndroidOverlayGeometry.HorizontalInsets(60, 0));
        check(scaledTablet != null && scaledTablet.leftInset == 80 && scaledTablet.rightInset == 0,
            "1920x1200 downsampled asymmetric inset (60,0) scales linearly back to 2560x1600 (80,0)");
        check(AndroidOverlayGeometry.scaleDetectedInsetsToScreen(1920, 864, 2400, 1080, null) == null,
            "null inset returns null");

        // 2. cutoutMode: 0=无占位全铺 / 1=仅挖孔侧单边 / 2=双侧对称 / -1=自动
        AndroidOverlayGeometry.ScreenLayout cmEdge = AndroidOverlayGeometry.computeScreenLayout(2400, 1080, 108, 0, -1, 3.0f, 115, 115, 0);
        check(cmEdge.gameLeft == 0 && cmEdge.gameW == 2400, "cutoutMode=0 forces edge-to-edge (0,0)");
        AndroidOverlayGeometry.ScreenLayout cmOneSide = AndroidOverlayGeometry.computeScreenLayout(2400, 1080, 108, 0, -1, 3.0f, 115, 115, 1);
        check(cmOneSide.gameLeft == 108 && cmOneSide.gameW == 2400 - 108, "cutoutMode=1 honors left cutout only");
        AndroidOverlayGeometry.ScreenLayout cmSym = AndroidOverlayGeometry.computeScreenLayout(2400, 1080, 108, 0, -1, 3.0f, 0, 0, 2);
        check(cmSym.gameLeft == 115 && cmSym.gameW == 2400 - 230, "cutoutMode=2 forces symmetric inset");
        for (int missing : new int[]{0, 1}) {
            AndroidOverlayGeometry.ScreenLayout partial = AndroidOverlayGeometry.computeScreenLayout(
                    2160, 1080, 120, 0, -1, 3f, missing == 0 ? -1 : 0, missing == 1 ? -1 : 0, -1);
            check(partial.gameLeft == 120 && partial.gameW == 1920, "incomplete visual pair falls back symmetrically");
        }
        AndroidOverlayGeometry.ScreenLayout hd = AndroidOverlayGeometry.computeScreenLayout(1920, 1080, 0, 0, -1);
        for (int i = 0; i < 6; i++) {
            AndroidOverlayGeometry.RectInt r = AndroidOverlayGeometry.rawShopSlot(hd, i, AndroidOverlayGeometry.OverlayCalibration.DEFAULT);
            check(r.x == 1406 - (5 - i) * 243, "100% PC slot anchor " + i);
        }

        // 3. OverlayCalibration: 独立 UI 缩放 (90-100%)、左框 X/Y 与商店框 X/Y/缩放
        AndroidOverlayGeometry.ScreenLayout base2400 = AndroidOverlayGeometry.computeScreenLayout(2400, 1080, 0, 0, -1);
        AndroidOverlayGeometry.OverlayCalibration calShift = new AndroidOverlayGeometry.OverlayCalibration(100, 12, -8, -10, 6, 100, -1);
        check(AndroidOverlayGeometry.leftCompanionX(base2400, calShift) == AndroidOverlayGeometry.leftCompanionX(base2400) + Math.round(12 * base2400.scale),
            "leftCompanionX applies leftOffsetX cleanly at 100% UI scale");
        AndroidOverlayGeometry.OverlayCalibration cal = new AndroidOverlayGeometry.OverlayCalibration(95, 12, -8, -10, 6, 104, -1);
        check(AndroidOverlayGeometry.leftCompanionX(base2400, cal) != AndroidOverlayGeometry.leftCompanionX(base2400, calShift),
            "leftCompanionX responds to uiScalePct=95");
        check(AndroidOverlayGeometry.leftCompanionSlotY(base2400, 0, 4, cal) != AndroidOverlayGeometry.leftCompanionSlotY(base2400, 0),
            "leftCompanionSlotY reacts to uiScalePct + leftOffsetY");
        AndroidOverlayGeometry.RectInt baseShop0 = AndroidOverlayGeometry.computeShopSlotRect(base2400, 0);
        AndroidOverlayGeometry.RectInt calShop0 = AndroidOverlayGeometry.computeShopSlotRect(base2400, 0, cal);
        check(calShop0.width != baseShop0.width && calShop0.x != baseShop0.x,
            "computeShopSlotRect applies calibration uiScalePct/shopScalePct/offsets");
        AndroidOverlayGeometry.RectInt avatar0 = AndroidOverlayGeometry.leftCompanionAvatarRect(base2400, 0, 4, cal);
        check(avatar0.width > 40 && avatar0.height > 40 && avatar0.x >= 0, "leftCompanionAvatarRect produces valid wireframe box");

        // 4. cleanEquipName: 剥离星级后缀与书名号
        check("随身身份牌".equals(AndroidOverlayGeometry.cleanEquipName("「随身身份牌」★★★")), "cleanEquipName strips brackets & stars");
        check("战术电台".equals(AndroidOverlayGeometry.cleanEquipName("  “战术电台” ★  ")), "cleanEquipName strips quotes & star");

        // 5. computeShopHighlights: hold 优先于 autoTriple (防三连卡普保护) + bannedNames 过滤禁选干员
        List<BattleCaptureState.ShopGoodSnapshot> v326Goods = Arrays.asList(
            new BattleCaptureState.ShopGoodSnapshot(0, 1, 0, false, "", "", "卡普干员", false),
            new BattleCaptureState.ShopGoodSnapshot(1, 1, 1, false, "", "", "禁选干员", false),
            new BattleCaptureState.ShopGoodSnapshot(2, 1, 2, false, "", "", "普通追金", false)
        );
        java.util.Map<String, Integer> ownedPairs = new java.util.HashMap<>();
        ownedPairs.put("卡普干员", 2);
        ownedPairs.put("禁选干员", 2);
        ownedPairs.put("普通追金", 2);
        BattleCaptureState.TelemetrySnapshot v326Snap = new BattleCaptureState.TelemetrySnapshot(true, 6, "prep", 1,
            20, 0, 0, null, null, null, false, null, null, null, null, "", v326Goods,
            ownedPairs, Collections.<String>emptySet(), 3L);
        java.util.Map<Integer, String> v326Matches = OverlayService.computeShopHighlights(
            v326Snap,
            Collections.singleton("禁选干员"),
            Collections.emptySet(),
            Collections.singleton("卡普干员"),
            Collections.emptySet(),
            Collections.emptySet(),
            true, true, true,
            Collections.singleton("禁选干员")
        );
        check("留牌观察".equals(v326Matches.get(5)), "holdNames takes priority over autoTriple to prevent accidental triple");
        check(!v326Matches.containsKey(4), "bannedNames excludes banned operator from all shop highlights");
        check("差1追金".equals(v326Matches.get(3)), "non-banned 2-copy pair still highlights 差1追金");

        check(!probe.update(false, 0f, false) && !probe.update(false, 0f, false),
            "Spectating: a lost exit alone cannot hide the rows after a valid board");
        check(AndroidOverlayGeometry.previewRows(2) == 2 && AndroidOverlayGeometry.previewRows(3) == 3
            && AndroidOverlayGeometry.previewRows(0) == 4, "Preview uses the live player count");
        check(cal.withDetectedScale(90).uiScalePct == 95 && calShift.withDetectedScale(90).uiScalePct == 90,
            "Explicit user settings win over auto scale");
        check(AndroidOverlayGeometry.detectHorizontalUiInsets(leftBarBuf, 64, asymW, asymH, asymW*4, 4) == null,
            "Truncated buffers cannot update geometry");
        AndroidOverlayGeometry.HorizontalInsets oneSide = AndroidOverlayGeometry.detectHorizontalUiInsets(
            symBuf, symBuf.limit(), dw, dh, dw*4, 4, 62, 0, false);
        check(oneSide != null && oneSide.leftInset == 62 && oneSide.rightInset == 0 && oneSide.shopLeft == 0,
            "A cutout-aligned internal margin must not be mirrored into the shop");
        java.nio.ByteBuffer title = buildSyntheticFrame(1920, 1080, 0, 0, 218, 305, false);
        AndroidOverlayGeometry.HorizontalInsets hint = AndroidOverlayGeometry.detectHorizontalUiInsets(title, title.limit(), 1920, 1080, 1920*4, 4);
        check(hint != null && hint.leftInset == 156 && hint.rightInset == 156 && hint.uiScale == 0,
            "A custom in-range exit offset is a symmetric hint, never a confirmed measurement");
        title = buildSyntheticFrame(1920, 1080, 0, 0, 340, 427, false);
        check(AndroidOverlayGeometry.detectHorizontalUiInsets(title, title.limit(), 1920, 1080, 1920*4, 4) == null,
            "Red art outside the maximum inset cannot create a hint");
        AndroidOverlayGeometry.HorizontalInsetStabilizer latch = new AndroidOverlayGeometry.HorizontalInsetStabilizer();
        latch.setGeneration(1);
        for (int i = 0; i < 2; ++i) latch.update(dw, dh, oneSide);
        latch.freeze();
        check(latch.update(dw, dh, oneSide) == null && latch.update(dw, dh, oneSide) == null
            && latch.update(dw, dh, oneSide) != null, "Detail interrupts consecutive samples");
        latch.setGeneration(2);
        check(latch.update(dw, dh, oneSide) == null && latch.update(dw, dh, oneSide) == null
            && latch.update(dw, dh, oneSide) != null, "Reset retriggers even the identical fit");
        for (int i = 0; i < 8; ++i) check(latch.update(dw, dh, null) == null, "Keep a brief transition stable");
        check(latch.update(dw, dh, null) == null, "Nine misses do not signal a fallback jump");
        for (int i = 0; i < 3; ++i) check(latch.update(dw, dh, oneSide) == null, "Same fit after occlusion is still committed");
        testVisualAnchors();
        testFoldableProbe();
        check(AndroidOverlayGeometry.matchesDisplay(1920, 864, 2400, 1080)
                && AndroidOverlayGeometry.matchesDisplay(2400, 1080, 2400, 1080)
                && AndroidOverlayGeometry.matchesDisplay(1920, 865, 2400, 1080)
                && !AndroidOverlayGeometry.matchesDisplay(1080, 2400, 2400, 1080)
                && !AndroidOverlayGeometry.matchesDisplay(2390, 1080, 2400, 1080)
                && !AndroidOverlayGeometry.matchesDisplay(1920, 864, 0, 0),
                "accept proportional projection, reject cropped, invalid or rotated origin");
        testShopPosition();
        testShopVisibility();
        testShopBridge();

        System.out.println("OverlayRoundContinuity: " + checks + " checks passed");
    }

    private static AndroidOverlayGeometry.RectInt slot(AndroidOverlayGeometry.ShopLayout base, int index) {
        return AndroidOverlayGeometry.computeShopSlotRect(base.layout, index, base.cal);
    }

    private static boolean sameRect(AndroidOverlayGeometry.RectInt a, AndroidOverlayGeometry.RectInt b) {
        return a.x == b.x && a.y == b.y && a.width == b.width && a.height == b.height;
    }

    private static void testShopPosition() {
        int w = 2400, h = 1080;
        AndroidOverlayGeometry.OverlayCalibration cal = new AndroidOverlayGeometry.OverlayCalibration(100, 11, 9, 3, -4, 103, -1);
        OverlayCalibrationState.Screen window = new OverlayCalibrationState.Screen(w, h, 80, 0, 0, 0, 1, 3);
        AndroidOverlayGeometry.HorizontalInsets wrong = new AndroidOverlayGeometry.HorizontalInsets(0, 0, 100, 0);
        for (int pct : new int[]{90, 95}) {
            OverlayCalibrationState prefs = new OverlayCalibrationState();
            prefs.select(window);
            AndroidOverlayGeometry.ShopPosition pos = prefs.shop;
            AndroidOverlayGeometry.HorizontalInsets good = AndroidOverlayGeometry.scaleDetectedInsetsToScreen(
                    1920, 864, w, h, new AndroidOverlayGeometry.HorizontalInsets(32, 56, pct, 32));
            pos.observe(w, h, wrong, 0);
            pos.observe(w, h, wrong, 240);
            pos.freeze();
            pos.observe(w, h, wrong, 480);
            pos.observe(w, h, wrong, 1500);
            check(pos.fit() == null, "gestures and capture stalls break candidate streaks");
            for (int i = 0; i < 3; i++) pos.observe(w, h, good, 1800 + i * 240);
            AndroidOverlayGeometry.ShopLayout shown = pos.resolve(w, h, 80, 0, -1, 3, cal);
            check(shown.layout.gameLeft == 40 && shown.layout.gameW == w - 110 && shown.cal.uiScalePct == pct,
                    "measured scale and asymmetric physical safe area " + pct);
            for (int i = 0; i < 40; i++) {
                pos.hint(wrong);
                pos.observe(w, h, i < 20 || i % 5 == 0 ? null : wrong, 2800 + i * 240);
            }
            check(sameRect(slot(shown, 5), slot(pos.resolve(w, h, 80, 0, -1, 3, cal), 5)),
                    "closed, empty, covered and conflicting frames never reseat the stable shelf");
            check(pos.lock(false, shown), "confirmed position can be pinned");
            String saved = prefs.save();
            prefs = new OverlayCalibrationState();
            prefs.load(saved, cal, -1, false, null);
            prefs.select(new OverlayCalibrationState.Screen(h, w, 0, 0, 80, 0, 0, 3));
            prefs.select(window);
            pos = prefs.shop;
            pos.resetAutomatic();
            AndroidOverlayGeometry.ShopLayout restored = pos.resolve(w, h, 80, 0, -1, 3, cal);
            for (int i = 0; i < 6; i++) check(sameRect(slot(shown, i), slot(restored, i)), "locked slot after restart " + i);
            AndroidOverlayGeometry.OverlayCalibration tweak = new AndroidOverlayGeometry.OverlayCalibration(100, -5, 0, 13, -9, 103, -1);
            AndroidOverlayGeometry.RectInt shifted = slot(pos.resolve(w, h, 80, 0, -1, 3, tweak), 0);
            check(shifted.x == slot(shown, 0).x + 10 && shifted.y == slot(shown, 0).y - 5, "locked offsets apply exactly once");
            AndroidOverlayGeometry.OverlayCalibration zoom = new AndroidOverlayGeometry.OverlayCalibration(100, 0, 0, 13, -9, 110, -1);
            check(slot(pos.resolve(w, h, 80, 0, -1, 3, zoom), 0).width > shifted.width, "manual shop scale stays live");
            prefs.select(new OverlayCalibrationState.Screen(w, h, 0, 80, 0, 0, 3, 3));
            AndroidOverlayGeometry.ShopLayout rotated = pos.resolve(w, h, 0, 80, -1, 3, cal);
            check(pos.locked() && rotated.layout.gameLeft == 40 && rotated.cal.uiScalePct == pct
                    && sameRect(slot(shown, 0), slot(rotated, 0)), "cutout swap preserves the locked canvas profile");
            prefs.select(new OverlayCalibrationState.Screen(w, 1200, 80, 0, 0, 0, 1, 3));
            check(pos.fit() == null, "same width alone cannot restore the pin");
            prefs.select(window);
            check(sameRect(slot(shown, 0), slot(pos.resolve(w, h, 80, 0, -1, 3, cal), 0)), "rotation back restores the matching pin");
            pos.unlock();
            check(sameRect(slot(shown, 0), slot(pos.resolve(w, h, 80, 0, -1, 3, cal), 0)), "no default grid on unlock");
            for (int i = 0; i < 3; i++) pos.observe(w, h, wrong, 15000 + i * 240);
            check(pos.pin() == null && pos.fit() == wrong, "unlock learns a new shelf");
        }
        AndroidOverlayGeometry.ShopPosition manual = new AndroidOverlayGeometry.ShopPosition();
        AndroidOverlayGeometry.ShopLayout displayed = window.resolve(manual, -1, cal);
        check(!manual.lock(false, displayed) && manual.lock(true, displayed), "standard geometry needs confirmation before locking");
        manual.hint(wrong);
        for (int i = 0; i < 4; i++) manual.observe(w, h, wrong, i * 240);
        check(manual.fitScale() == 100 && manual.detectedScale() == 0 && manual.resolve(w, h, 80, 0, -1, 3, cal).layout.gameLeft == 115,
                "lock before any sample blocks both board fallback and shelf learning");
        manual.unlock();
        manual.resetAutomatic();
        manual.hint(new AndroidOverlayGeometry.HorizontalInsets(130, 75, 95, 15));
        check(manual.fit().shopLeft == 15 && manual.fit().rightInset == 75 && manual.fitScale() == 0,
                "portrait hint positions the shelf provisionally");
        check(!manual.lock(false, window.resolve(manual, -1, cal)) && !manual.locked(), "never pin a provisional shelf as a confirmed reading");
    }

    private static void testShopVisibility() {
        AndroidOverlayGeometry.ShopVisibility v = new AndroidOverlayGeometry.ShopVisibility();
        for (int i = 0; i < 8; i++) v.observe(i * 240, true, false, false);
        check(!v.hidden(1800), "no recognized shelf: preserve protocol highlights");
        v.observe(2000, true, false, true);
        v.observe(2250, true, false, false);
        v.observe(2500, true, false, false);
        v.observe(2750, false, false, false);
        v.observe(3000, true, false, false);
        check(!v.hidden(3000), "empty frames do not count as closed");
        v.observe(3250, true, false, false);
        v.observe(3500, true, false, false);
        check(v.hidden(3500), "confirmed collapse hides the overlay");
        v.observe(3750, false, false, true);
        check(!v.hidden(3750), "wallet and collapse control immediately restore the overlay");
        v.observe(4000, true, true, false);
        v.observe(4250, true, true, false);
        check(v.hidden(4250) && !v.hidden(6000), "detail hides temporarily; silent capture timeout fails open");
        v.observe(6250, true, true, false);
        check(!v.hidden(6250), "a late single frame cannot renew expired suppression");
        v.observe(6500, true, true, false);
        v.reset();
        check(!v.hidden(6500), "projection loss releases suppression immediately");
    }

    private static void testShopBridge() {
        OverlayService.resetHudPrefsForTests();
        OverlayService.selectCalibrationScreen(null, new OverlayCalibrationState.Screen(2400, 1080, 80, 0, 0, 0, 1, 3));
        check(!new JSONObject(OverlayService.getHudPrefsJson(null)).getBoolean("shopPositionLocked"), "default unlocked");
        OverlayService.setCutoutMarginPct(null, 6);
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"shopPositionLocked\":true,\"confirmStandard\":true}");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"leftOffsetXRef\":13,\"shopOffsetXRef\":-11}");
        JSONObject prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(prefs.getBoolean("shopPositionLocked") && prefs.getInt("cutoutMarginPct") == 6,
                "lock-only patch preserves the manual margin and missing lock preserves true");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"shopPositionLocked\":false}");
        check(new JSONObject(OverlayService.getHudPrefsJson(null)).getInt("cutoutMarginPct") == 6, "unlock-only does not reset manual margin");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"shopPositionLocked\":true,\"confirmStandard\":true}");
        long before = OverlayService.currentFitGeneration();
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"cutoutMode\":-1}");
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(prefs.getInt("cutoutMarginPct") == -1 && prefs.getInt("calCutoutMode") == -1
                && OverlayService.currentFitGeneration() != before && !prefs.getBoolean("shopPositionLocked")
                && prefs.getBoolean("canUndoShop") && prefs.getString("calibrationNotice").contains("解除"),
                "explicit auto clears legacy margin even if cutout mode was already auto");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"undoCalibration\":\"shop\"}");
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(prefs.getBoolean("shopPositionLocked") && prefs.getInt("autoInsetRight") == 144, "undo restores the 6% physical pin");
        OverlayService.setCutoutMarginPct(null, 4);
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(!prefs.getBoolean("shopPositionLocked") && prefs.getBoolean("canUndoShop"), "legacy margin bridge also unlocks");
        OverlayService.setCutoutMarginPct(null, -1);
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"undoCalibration\":\"shop\"}");
        long locked = OverlayService.currentFitGeneration();
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"shopPositionLocked\":false}");
        AndroidOverlayGeometry.HorizontalInsets fit = new AndroidOverlayGeometry.HorizontalInsets(31, 67, 90, 31);
        AndroidOverlayGeometry.ShopProbe probe = new AndroidOverlayGeometry.ShopProbe();
        probe.controls = true;
        for (int i = 0; i < 3; i++) check(!OverlayService.recordShopProbe(locked, 2400, 1080, fit, true, false, probe, i * 240),
                "queued pre-unlock sample rejected");
        long current = OverlayService.currentFitGeneration();
        for (int i = 0; i < 3; i++) check(OverlayService.recordShopProbe(current, 2400, 1080, fit, true, false, probe, 900 + i * 240) == (i == 2),
                "three fresh samples after unlock");
        OverlayService.onVisualCaptureLost();
        check(new JSONObject(OverlayService.getHudPrefsJson(null)).getInt("autoInsetRight") == 67,
                "projection loss keeps confirmed coordinates for protocol rendering");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"shopPositionLocked\":true}");
        OverlayService.resetVisualFits();
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(prefs.getBoolean("shopPositionLocked") && prefs.getInt("autoInsetRight") == 67,
                "scene interruption and projection reset preserve the pinned base");
        current = OverlayService.currentFitGeneration();
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"uiScalePct\":95}");
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(!prefs.getBoolean("shopPositionLocked") && prefs.getBoolean("canUndoShop")
                && !prefs.getBoolean("autoInsetLocked") && prefs.getInt("calUiScale") == 95
                && prefs.getInt("calShopX") == -11 && prefs.getInt("calLeftX") == 13 && current != OverlayService.currentFitGeneration(),
                "UI scale releases the lock without deleting manual offsets");
        OverlayService.setOverlayCalibrationFromBridge(null, "{\"undoCalibration\":\"shop\"}");
        prefs = new JSONObject(OverlayService.getHudPrefsJson(null));
        check(prefs.getBoolean("shopPositionLocked") && prefs.getInt("shopFitScale") == 90 && prefs.getInt("calUiScale") == 95,
                "restored lock retains its own effective scale");
        OverlayService.resetHudPrefsForTests();
    }

    private static void paint(java.nio.ByteBuffer buf, int stride, int x, int y, int w, int h, int color) {
        for (int yy = y; yy < y+h; yy++) for (int xx = x; xx < x+w; xx++) buf.putInt(yy*stride + xx*4, color);
    }

    private static void testAmbiguousShop(int pct, int price) {
        int w = 2000, h = 1125, stride = w*4 + 64;
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(stride*h);
        float base = h/1080f, k = base*pct/90f;
        float pitch = 220*k - 13*(k-base);
        int x = Math.round(w - 459*k - 36*(k-base)), y = Math.round(h - 272*k - 36*(k-base));
        // Adjacent grids share the dark headers, card interiors and controls,
        // but only one lines up with the three unobstructed price tags.
        paint(buf, stride, x - Math.round(790*k), y + Math.round(72*k), Math.round(1000*k), Math.round(140*k), 0x737373ff);
        for (int i = 1; i <= 3; i++) {
            paint(buf, stride, x + Math.round((price - 3)*k - i*pitch), y + Math.round(10*k), Math.round(7*k), Math.round(18*k), 0xeeb020ff);
        }
        int control = x + Math.round(228*k);
        paint(buf, stride, control + Math.round(20*k), h - Math.round(70*k), Math.round(85*k), Math.round(18*k), 0xeeeeeeff);
        check(AndroidOverlayGeometry.detectShopAnchor(buf, w, h, stride, 4, null, 0) == null, "Prices cannot replace wallet");
        paint(buf, stride, control + Math.round(30*k), y - Math.round(10*k), Math.round(30*k), Math.round(30*k), 0xeeb020ff);
        AndroidOverlayGeometry.ShopProbe probe = AndroidOverlayGeometry.probeShop(buf, w, h, stride, 4, null, 0);
        AndroidOverlayGeometry.HorizontalInsets shop = probe.anchor;
        check(probe.alignedPrices && shop != null && shop.uiScale == pct && shop.rightInset == 0,
                "Price grid " + price + "/" + pct + " got " + (shop == null ? "none" : shop.uiScale));
        AndroidOverlayGeometry.ShopPosition shelf = new AndroidOverlayGeometry.ShopPosition();
        AndroidOverlayGeometry.HorizontalInsets old = new AndroidOverlayGeometry.HorizontalInsets(0, 0, pct == 90 ? 100 : 90, 0);
        for (int i = 0; i < 3; i++) shelf.observe(w, h, old, i * 240);
        for (int i = 3; i < 13; i++) shelf.observe(w, h, shop, i * 240, false);
        check(shelf.fit() == old, "weak samples must not change a confirmed shelf");
        for (int i = 13; i < 17; i++) shelf.observe(w, h, shop, i * 240, probe.alignedPrices);
        shelf.freeze();
        for (int i = 17; i < 21; i++) shelf.observe(w, h, shop, i * 240, probe.alignedPrices);
        check(shelf.fit() == old, "four strong samples cannot bridge a gesture");
        shelf.observe(w, h, shop, 21 * 240, probe.alignedPrices);
        check(shelf.fit() == shop, "sustained price evidence corrects actual game UI changes");
        AndroidOverlayGeometry.HorizontalInsets leftOnly = new AndroidOverlayGeometry.HorizontalInsets(80, 0, pct, 80);
        for (int i = 22; i < 33; i++) shelf.observe(w, h, leftOnly, i * 240, true);
        check(shelf.fit() == shop, "left-only motion cannot reseat the shelf");
        check(shelf.lock(false, shelf.resolve(w, h, 0, 0, -1, 3f, AndroidOverlayGeometry.OverlayCalibration.DEFAULT)),
                "price-confirmed shelf lock");
        AndroidOverlayGeometry.HorizontalInsets pinned = shelf.pin();
        for (int i = 33; i < 44; i++) shelf.observe(w, h, old, i * 240, true);
        check(shelf.fit() == pinned && pinned.uiScale == pct, "explicit lock ignores even strong price evidence");
        if (pct == 100 && price == 155) {
            paint(buf, stride, 0, y, x + Math.round(210*k), Math.round(40*k), 0x000000ff);
            for (int slot = 0; slot < 4; slot++) {
                int center = slot % 2 == 0 ? 155 : 105;
                paint(buf, stride, x + Math.round((center - 3)*k - slot*pitch), y + Math.round(10*k),
                        Math.round(7*k), Math.round(18*k), 0xeeb020ff);
            }
            probe = AndroidOverlayGeometry.probeShop(buf, w, h, stride, 4, null, 0);
            check(probe.anchor != null && !probe.alignedPrices, "two new and two old price tags never form a row");
        }
        if (pct == 90) {
            // Gold on the edge of a badge must not pull a UI 90 grid to 91.
            // Resample the same pixels, including the source and capture row padding.
            for (int slot = 0; slot < 4; slot++) {
                int cx = x + Math.round(price * k - slot * pitch), cy = y + Math.round(19 * k);
                for (int dy = -16; dy <= 16; dy++) for (int dx = -16; dx <= 16; dx++) {
                    int d2 = dx * dx + dy * dy;
                    if (d2 >= 14 * 14 && d2 <= 16 * 16) buf.putInt((cy + dy) * stride + (cx + dx) * 4, 0xeeb020ff);
                }
            }
            probe = AndroidOverlayGeometry.probeShop(buf, w, h, stride, 4, null, 0);
            check(probe.alignedPrices && probe.anchor.uiScale == 90, "UI 90 gold rim, original");
            int row = 1920 * 4 + 32;
            java.nio.ByteBuffer reduced = java.nio.ByteBuffer.allocate(row * 1080);
            for (int py = 0; py < 1080; py++) for (int px = 0; px < 1920; px++) {
                int sx = (int)((px + 0.5) * w / 1920), sy = (int)((py + 0.5) * h / 1080);
                reduced.putInt(py * row + px * 4, buf.getInt(sy * stride + sx * 4));
            }
            probe = AndroidOverlayGeometry.probeShop(reduced, 1920, 1080, row, 4, null, 0);
            check(probe.alignedPrices && probe.anchor.uiScale == 90, "UI 90 gold rim, reduced");
        }
    }

    private static void testFoldableProbe() {
        int w = 1599, h = 1920, stride = w * 4 + 16;
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(stride * h);
        paint(buf, stride, 0, 0, w, h, 0x343434ff);
        float unit = w / 1920f, scale = unit * 0.94f;
        for (int i = 0; i < 3; i++) {
            int x = Math.round(34 * scale), y = Math.round(h / 2f + (208 + (i + 0.5f) * 126 - 540) * scale);
            int side = Math.round(107 * scale);
            paint(buf, stride, x, y, side, side, 0xfefefeff);
            paint(buf, stride, x+1, y+1, side-2, side-2, 0x221144ff);
        }
        AndroidOverlayGeometry.HorizontalInsets board = AndroidOverlayGeometry.detectHorizontalUiInsets(
                buf, buf.limit(), w, h, stride, 4, 0, 0, true);
        check(board != null && board.uiScale == 94, "portrait-biased foldable avatar fit");
        float k = unit * 94 / 90f;
        int x = Math.round(w - 459*k - 36*(k-unit)), y = Math.round(h - 272*k - 36*(k-unit));
        for (int slot = 0; slot < 4; slot++) {
            int left = x - Math.round(slot * (220*k - 13*(k-unit)));
            paint(buf, stride, left, y, Math.round(210*k), Math.round(248*k), 0x969696ff);
            paint(buf, stride, left + Math.round(20*k), y + Math.round(20*k), Math.round(44*k), Math.round(48*k), 0x141414ff);
            paint(buf, stride, left + Math.round(92*k), y, Math.round(26*k), Math.round(36*k), 0x121212ff);
            paint(buf, stride, left + Math.round(102*k), y + Math.round(10*k), Math.round(6*k), Math.round(18*k), 0xeeb020ff);
        }
        int control = x + Math.round(228*k);
        paint(buf, stride, control, y, Math.round(182*k), Math.round(42*k), 0x080808ff);
        paint(buf, stride, control + 30, y + 2, 25, 24, 0xeeb020ff);
        paint(buf, stride, control + 20, h - Math.round(70*k), 62, 13, 0xeeeeeeff);
        AndroidOverlayGeometry.ShopProbe shelf = AndroidOverlayGeometry.probeShop(buf, w, h, stride, 4, board, 0);
        check(shelf.alignedPrices && shelf.anchor != null && shelf.anchor.uiScale == 94, "portrait-biased foldable shelf fit");
    }

    private static void testVisualAnchors() {
        int w = 1920, h = 1080, stride = w*4 + 32;
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(stride*h);
        for (int pct = 90; pct <= 100; pct++) {
            for (int seats : new int[]{2, 3, 4}) {
                paint(buf, stride, 0, 0, w, h, 0x343434ff);
                paint(buf, stride, 218, 32, 88, 94, 0xa8181eff);
                float scale = pct / 100f;
                for (int i = 0; i < seats; i++) {
                    int x = Math.round(34f*scale), y = Math.round(540f + (208 + (i + (4-seats)*0.5f)*126 - 540)*scale);
                    int side = Math.round(107*scale);
                    paint(buf, stride, x, y, side, side, 0xfefefeff);
                    paint(buf, stride, x+1, y+1, side-2, side-2, 0x221144ff);
                }
                AndroidOverlayGeometry.HorizontalInsets actual = AndroidOverlayGeometry.detectHorizontalUiInsets(
                        buf, buf.limit(), w, h, stride, 4, 0, 0, true);
                check(actual != null && actual.leftInset == 0 && actual.rightInset == 0 && actual.uiScale == pct,
                        "Portraits win over red art, stride padding and obstructed exit: " + seats + "/" + pct + " got " + (actual == null ? "none" : actual.uiScale));
            }
            check(AndroidOverlayGeometry.detectShopAnchor(buf, w, h, stride, 4, null, 0) == null,
                    "Closed shop cannot change shelf scale");
            float k = pct / 90f;
            int x = Math.round(w - 459*k - 36*(k-1)), y = Math.round(h - 272*k - 36*(k-1));
            for (int i = 0; i < 4; i++) {
                int xx = x - Math.round(i * (220*k - 13*(k-1)));
                paint(buf, stride, xx, y, Math.round(210*k), Math.round(248*k), 0x969696ff);
                paint(buf, stride, xx + Math.round(20*k), y + Math.round(20*k), Math.round(44*k), Math.round(48*k), 0x141414ff);
            }
            int control = x + Math.round(228*k);
            paint(buf, stride, control, y, Math.round(182*k), Math.round(42*k), 0x080808ff);
            paint(buf, stride, control + 30, y + 2, 25, 32, 0xeeb020ff);
            paint(buf, stride, control + 20, h - Math.round(70*k), 80, 17, 0xeeeeeeff);
            AndroidOverlayGeometry.HorizontalInsets shop = AndroidOverlayGeometry.detectShopAnchor(buf, w, h, stride, 4, null, 0);
            check(shop != null && shop.uiScale == pct && shop.rightInset == 0, "Independent shop fit " + pct + " got " + (shop == null ? "none" : shop.uiScale));
            paint(buf, stride, 0, y, control - 2, h - y, 0x343434ff);
            AndroidOverlayGeometry.ShopProbe sold = AndroidOverlayGeometry.probeShop(buf, w, h, stride, 4, null, 0);
            check(sold.controls && sold.anchor == null, "sold cards leave visibility evidence but no new geometry");
            testAmbiguousShop(pct, 155);
            testAmbiguousShop(pct, 105);
        }
    }

    private static java.nio.ByteBuffer buildSyntheticFrame(int w, int h, int blackLeft, int blackRight, int doorStartX, int doorEndX, boolean allBlack) {
        java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(w * h * 4);
        if (allBlack) return buf;
        float scale = Math.min(Math.max(1, w - blackLeft - blackRight) / 1920f, h / 1080f);
        int doorTop = Math.round(30f * scale);
        int doorBot = Math.round(122f * scale);
        for (int y = 0; y < h; y++) {
            int rowOff = y * w * 4;
            for (int x = 0; x < w; x++) {
                int off = rowOff + x * 4;
                if (x < blackLeft || x >= w - blackRight) {
                    buf.put(off, (byte) 0);
                    buf.put(off + 1, (byte) 0);
                    buf.put(off + 2, (byte) 0);
                    buf.put(off + 3, (byte) 255);
                } else if (y >= doorTop && y <= doorBot && x >= doorStartX && x <= doorEndX) {
                    buf.put(off, (byte) 170);
                    buf.put(off + 1, (byte) 24);
                    buf.put(off + 2, (byte) 30);
                    buf.put(off + 3, (byte) 255);
                } else {
                    buf.put(off, (byte) 52);
                    buf.put(off + 1, (byte) 64);
                    buf.put(off + 2, (byte) 84);
                    buf.put(off + 3, (byte) 255);
                }
            }
        }
        return buf;
    }
}
