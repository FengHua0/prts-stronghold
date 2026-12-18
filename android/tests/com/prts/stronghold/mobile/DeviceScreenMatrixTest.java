package com.prts.stronghold.mobile;

import android.view.Surface;
import java.nio.ByteBuffer;
import java.io.File;
import static com.prts.stronghold.mobile.AndroidOverlayGeometry.*;

/** Physical viewport fixtures, not hardware runs. Cutout values are test inputs in landscape pixels. */
public final class DeviceScreenMatrixTest {
    private static final class Device {
        final String name;
        final int w, h, cut;
        Device(String name, int w, int h, int cut) {
            this.name = name; this.w = w; this.h = h; this.cut = cut;
        }
    }

    private static final Device[] DEVICES = {
        new Device("Xiaomi 14", 2670, 1200, 88), new Device("Xiaomi 15", 2670, 1200, 90),
        new Device("Xiaomi 14 Ultra", 3200, 1440, 104), new Device("Xiaomi 15 Ultra", 3200, 1440, 108),
        new Device("Xiaomi 15 Pro", 3200, 1440, 100), new Device("Redmi K70", 3200, 1440, 96),
        new Device("Redmi K80 Pro", 3200, 1440, 98), new Device("Mate 60 Pro", 2720, 1260, 148),
        new Device("Mate 70 Pro", 2832, 1316, 156), new Device("Pura 70 Ultra", 2844, 1260, 96),
        new Device("Magic 6 Pro", 2800, 1280, 148), new Device("Magic 7 Pro", 2800, 1280, 148),
        new Device("Find X7 Ultra", 3168, 1440, 100), new Device("Find X8", 2760, 1256, 84),
        new Device("Find X8 Pro", 2780, 1264, 90), new Device("OnePlus 12", 3168, 1440, 104),
        new Device("OnePlus 13", 3168, 1440, 102), new Device("vivo X100 Pro", 2800, 1260, 96),
        new Device("vivo X200 Pro", 2800, 1260, 90), new Device("iQOO 12", 3168, 1440, 98),
        new Device("iQOO 13", 3168, 1440, 92), new Device("RedMagic 9 Pro", 2480, 1116, 0),
        new Device("RedMagic 10 Pro", 2688, 1216, 0), new Device("ROG Phone 8", 2400, 1080, 80),
        new Device("ROG Phone 9", 2400, 1080, 84), new Device("S24 Ultra", 3120, 1440, 92),
        new Device("S25 Ultra", 3120, 1440, 96), new Device("21:9 FHD", 2520, 1080, 0),
        new Device("21:9 UHD", 3840, 1644, 0), new Device("Magic V3 inner", 2344, 2156, 88),
        new Device("Magic V3 outer", 2376, 1060, 76), new Device("MIX Fold 4 inner", 2488, 2224, 92),
        new Device("vivo X Fold3 inner", 2480, 2200, 80), new Device("Mate X5 inner", 2496, 2224, 92),
        new Device("Mate X6 inner", 2496, 2224, 96), new Device("Pura X", 2120, 1320, 78),
        new Device("Y700", 2560, 1600, 0), new Device("Pad 6S Pro", 3048, 2032, 0),
        new Device("16:9", 1920, 1080, 0), new Device("iPhone XR", 1792, 828, 98),
        new Device("iPhone 11", 1792, 828, 98), new Device("iPhone 12", 2532, 1170, 145),
        new Device("iPhone 13", 2532, 1170, 145), new Device("iPhone 14", 2532, 1170, 145),
        new Device("iPhone 13 mini", 2340, 1080, 135), new Device("iPhone 14 Pro", 2556, 1179, 168),
        new Device("iPhone 15 Pro", 2556, 1179, 168), new Device("iPhone 14 Pro Max", 2796, 1290, 172),
        new Device("iPhone 15 Pro Max", 2796, 1290, 172), new Device("iPhone 16 Pro", 2622, 1206, 176),
        new Device("iPhone 16 Pro Max", 2868, 1320, 186), new Device("iPhone 17 Pro Max", 2868, 1320, 186),
        new Device("iPad Air", 2360, 1640, 0), new Device("iPad Pro", 2732, 2048, 0),
    };

    private static int checks, scenes, grids, picks;
    private static String scenario;
    private static OverlayVisibilityRules rules;
    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(scenario + ": " + message);
    }
    private static void inside(ScreenLayout l, RectInt r) {
        check(r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0
                && r.x + r.width <= l.fullW && r.y + r.height <= l.fullH, "out of bounds");
    }

    private static void checkRoi(ScreenLayout l, float[] region, float originX, float originY, boolean fromRight) {
        float sx = fromRight ? -l.scale : l.scale;
        int x = Math.round(originX + region[0] * sx), y = Math.round(originY + region[1] * l.scale);
        inside(l, new RectInt(x, y, Math.round(originX + region[2] * sx) - x,
                Math.round(originY + region[3] * l.scale) - y));
    }

    private static void checkVisualRegions(ScreenLayout l) {
        float cx = l.gameLeft + (l.gameW - 1920 * l.scale) / 2, cy = (l.fullH - 1080 * l.scale) / 2;
        float right = l.gameLeft + l.gameW, bottom = l.fullH - 1080 * l.scale;
        for (float[] area : new float[][]{rules.roiCenterNonBlack, rules.roiBoardCenter, rules.roiBoardLower,
                rules.roiModal, rules.roiPaper}) checkRoi(l, area, cx, cy, false);
        checkRoi(l, rules.roiBlurTop, cx, 0, false);
        checkRoi(l, rules.roiBlurBottom, cx, bottom, false);
        checkRoi(l, rules.roiExitDoor, l.gameLeft, 0, false);
        checkRoi(l, rules.roiClockFromRight, right, 0, true);
        checkRoi(l, rules.roiExchange, l.gameLeft, bottom, false);
        checkRoi(l, rules.roiReserve, right - 1920 * l.scale, bottom, false);
    }

    public static void main(String[] args) throws Exception {
        rules = OverlayVisibilityRules.loadFromFile(new File("public/" + OverlayVisibilityRules.ASSET_PATH));
        standardShopGrid();
        int capacity = 0;
        for (Device d : DEVICES) capacity = Math.max(capacity, (d.w * 4 + 32) * d.h);
        ByteBuffer frame = ByteBuffer.allocate(capacity);
        for (Device d : DEVICES) for (int rotation : new int[]{Surface.ROTATION_90, Surface.ROTATION_270}) {
            withoutCapture(d, rotation);
            for (int mode = 0; mode < 4; mode++) scene(d, rotation, mode, frame);
        }
        check(resolveVisualRight(500, 0, 0, 280, 0, 88, 24) == 280, "maximum inset");
        check(resolveVisualRight(86, 0, 0, 280, 88, 0, 24) == 0, "cutout-only exception");
        System.out.println("DeviceScreenMatrix: " + DEVICES.length + " profiles, " + scenes + " scenes, "
                + grids + " grids, " + picks + " round trips, " + checks + " checks passed");
    }

    private static void standardShopGrid() {
        scenario = "1920x1080 standard shop";
        ScreenLayout layout = computeScreenLayout(1920, 1080, 0, 0, -1);
        int[] full = {191, 434, 677, 920, 1163, 1406};
        int[] small = {361, 581, 801, 1021, 1241, 1461};
        OverlayCalibration ui90 = OverlayCalibration.DEFAULT.withDetectedScale(90);
        for (int i = 0; i < 6; i++) {
            RectInt a = computeShopSlotRect(layout, i), b = computeShopSlotRect(layout, i, ui90);
            check(a.x == full[i] && a.y == 774 && a.width == 233 && a.height == 295, "100% slot " + i);
            check(b.x == small[i] && b.y == 808 && b.width == 210 && b.height == 262, "90% slot " + i);
        }
    }

    private static void withoutCapture(Device d, int rotation) {
        scenario = d.name + " rotation=" + rotation + " no capture";
        int l = rotation == Surface.ROTATION_90 ? d.cut : 0, r = d.cut - l;
        int inset = resolveHorizontalInset(d.w, d.h, l, r, -1);
        ScreenLayout auto = computeScreenLayout(d.w, d.h, l, r, -1, 3f, -1, -1, -1);
        ScreenLayout flipped = computeScreenLayout(d.w, d.h, r, l, -1, 3f, -1, -1, -1);
        check(auto.gameLeft == inset && auto.gameW == d.w - 2 * inset, "automatic symmetric fallback");
        for (int slot = 0; slot < 6; slot++) {
            RectInt a = computeShopSlotRect(auto, slot), b = computeShopSlotRect(flipped, slot);
            check(a.x == b.x && a.y == b.y && a.width == b.width && a.height == b.height, "rotation drift");
        }
        ScreenLayout one = computeScreenLayout(d.w, d.h, l, r, -1, 3f, 31, 53, 1);
        check(one.gameLeft == l && one.gameW == d.w - d.cut, "explicit cutout side");
        ScreenLayout both = computeScreenLayout(d.w, d.h, l, r, -1, 3f, 31, 53, 2);
        check(both.gameLeft == inset && both.gameW == auto.gameW, "forced symmetry ignores visual fit");
        ScreenLayout edge = computeScreenLayout(d.w, d.h, l, r, -1, 3f, 31, 53, 0);
        check(edge.gameLeft == 0 && edge.gameW == d.w, "edge to edge");
        for (ScreenLayout layout : new ScreenLayout[]{auto, one, both, edge}) grid(layout, 4, 6, OverlayCalibration.DEFAULT);
    }

    private static void scene(Device d, int rotation, int mode, ByteBuffer buf) {
        scenario = d.name + " rotation=" + rotation + " mode=" + mode;
        int w = d.w, h = d.h, stride = w * 4 + 32;
        boolean onLeft = rotation == Surface.ROTATION_90;
        int cutL = onLeft ? d.cut : 0, cutR = onLeft ? 0 : d.cut;
        int bar = mode == 1 ? (d.cut > 0 ? d.cut : w / 32) : 0;
        int blackL = onLeft ? bar : 0, blackR = onLeft ? 0 : bar;
        // A slider exactly at the left notch is indistinguishable from left-only avoidance.
        int mid = Math.round(w * (d.cut >= w * .05f ? .04f : .08f));
        if (Math.abs(mid - d.cut) <= w * .012f + 2) mid = Math.round(w * .08f);
        int symmetrical = mode == 2 ? mid : mode == 3 ? Math.round(w * .12f) : 0;
        int left = blackL + symmetrical, right = blackR + symmetrical;
        float scale = Math.min((w - blackL - blackR) / 1920f, h / 1080f);
        buf.clear().limit(stride * h);
        // Sharp, non-black bands let the production frame evaluator reach its geometric probes.
        byte[][] bands = new byte[2][stride];
        for (int i = 0; i < 2; i++) {
            ByteBuffer row = ByteBuffer.wrap(bands[i]);
            for (int x = blackL; x < w - blackR; x++)
                row.putInt(x * 4, (x / 6 + i) % 2 == 0 ? 0x98906eff : 0x58504eff);
        }
        for (int y = 0; y < h; y++) buf.put(bands[y / 6 % 2]);
        buf.flip();
        RectInt door = new RectInt(left + Math.round(65 * scale), Math.round(30 * scale),
                Math.round(82 * scale), Math.round(92 * scale));
        for (int y = door.y; y < door.y + door.height; y++) for (int x = door.x; x < door.x + door.width; x++)
            buf.putInt(y * stride + x * 4, 0xaa181eff);
        HorizontalInsets found = detectHorizontalUiInsets(buf, buf.limit(), w, h, stride, 4, cutL, cutR, false);
        check(found != null && Math.abs(found.leftInset - left) <= 2 && Math.abs(found.rightInset - right) <= 2
                && Math.abs(found.shopLeft - left) <= 2, "visual inset mismatch");
        check(resolveVisualRight(left, blackL, blackR, Math.round(w * .14f), cutL, cutR,
                Math.round(w * .012f)) == right, "right inset mismatch");
        ScreenLayout l = computeScreenLayout(w, h, cutL, cutR, -1, 3f, found.leftInset, found.rightInset, -1);
        inside(l, door);
        checkVisualRegions(l);
        check(!detectDetailBlueBar(buf, buf.limit(), w, h, stride, 4, found.leftInset), "false detail bar");
        check(probeShop(buf, w, h, stride, 4, found, cutR).anchor == null, "false shop");
        float unit = Math.min((w - left - right) / 1920f, h / 1080f);
        OverlayVisibilityRulesTest.paintPortraits(buf, stride, w, h, left, unit, 4, 240, 240, 240, false);
        OverlayVisibilityRulesTest.paintShopShelf(buf, stride, w, h, right, unit, 100, 4, 0, false);
        OverlayFrameVisibility.FrameVerdict verdict = OverlayFrameVisibility.evaluateRgbaFrame(
                buf, buf.limit(), w, h, stride, 4, left, right, cutL, cutR, false, false, 100, rules);
        check(!verdict.globalVeto && verdict.leftAllowed && verdict.shopAllowed,
                "ROI: " + verdict.vetoReason + "/" + verdict.leftReason + "/" + verdict.shopReason);
        check(verdict.boardAnchor != null && Math.abs(verdict.boardAnchor.leftInset - left) <= 3
                && Math.abs(verdict.boardAnchor.rightInset - right) <= 3
                && Math.abs(verdict.boardAnchor.shopLeft - left) <= 3, "production portrait anchor");
        check(verdict.shopAnchor != null && verdict.shopAnchor.leftInset == left && verdict.shopAnchor.rightInset == right,
                "production shop anchor");
        scenes++;
        for (int rows = 2; rows <= 4; rows++) for (int slots = 4; slots <= 6; slots++) {
            grid(l, rows, slots, OverlayCalibration.DEFAULT);
            for (int dir : new int[]{-1, 1}) {
                OverlayCalibration extreme = new OverlayCalibration(100, -120, dir * 120, 115, dir * 120, 120, 115, -1);
                grid(l, rows, slots, extreme);
                OverlayCalibration safe = clampCalibrationToScreen(l, extreme, false);
                check(safe != extreme && safe.shopOffsetYRef < 120, "shop not pulled back");
                safe = clampCalibrationToScreen(l, safe, true);
                check(safe == clampCalibrationToScreen(l, safe, true) && safe == clampCalibrationToScreen(l, safe, false),
                        "unstable re-anchor");
                grid(l, rows, slots, safe);
            }
            roundTrip(l, rows, true);
            roundTrip(l, slots, false);
            grids++;
        }
    }

    private static void grid(ScreenLayout l, int rows, int slots, OverlayCalibration c) {
        int x = leftCompanionX(l, c);
        check(x >= 0 && x < l.fullW, "companion X");
        for (int i = 0; i < rows; i++) {
            RectInt avatar = leftCompanionAvatarRect(l, i, rows, c);
            inside(l, avatar);
            int y = leftCompanionSlotY(l, i, rows, c);
            check(y >= 0 && y + avatar.height <= l.fullH && avatar.width == avatar.height, "companion Y");
        }
        RectInt strip = computeShopStripBounds(l, c);
        inside(l, strip);
        int end = 0;
        for (int i = 6 - slots; i < 6; i++) {
            RectInt r = computeShopSlotRect(l, i, c);
            inside(l, r);
            check(r.x >= end && r.x >= strip.x && r.y >= strip.y && r.x + r.width <= strip.x + strip.width
                    && r.y + r.height <= strip.y + strip.height, "strip clips/overlaps a slot");
            end = r.x + r.width;
        }
        inside(l, shopGestureExclusion(l.fullW, l.fullH, end, 96 * 3, 120 * 3));
    }

    private static void roundTrip(ScreenLayout l, int count, boolean left) {
        OverlayCalibration target = OverlayCalibration.DEFAULT.withGroup(left, 16, -12, left ? 105 : 96);
        OverlayPointPick pick = new OverlayPointPick(left, count, new ShopLayout(l, OverlayCalibration.DEFAULT), 0);
        RectInt a = left ? leftCompanionAvatarRect(l, 0, count, target) : computeShopSlotRect(l, 6 - count, target);
        RectInt b = left ? leftCompanionAvatarRect(l, count - 1, count, target) : computeShopSlotRect(l, 5, target);
        pick.tap(a.x + (left ? a.width / 2f : 0), a.y + (left ? a.height / 2f : 0));
        pick.tap(b.x + b.width / (left ? 2f : 1f), b.y + b.height / (left ? 2f : 1f));
        check(pick.preview() != null, "rejected " + count + ": " + pick.prompt());
        for (int i = 0; i < count; i++) {
            RectInt expected = left ? leftCompanionAvatarRect(l, i, count, target) : computeShopSlotRect(l, i + 6 - count, target);
            RectInt actual = left ? leftCompanionAvatarRect(l, i, count, pick.preview()) : computeShopSlotRect(l, i + 6 - count, pick.preview());
            inside(l, actual);
            check(Math.abs(actual.x - expected.x) <= 3 && Math.abs(actual.y - expected.y) <= 3
                    && Math.abs(actual.width - expected.width) <= 3 && Math.abs(actual.height - expected.height) <= 3,
                    "round trip " + count + " at " + i);
        }
        picks++;
    }
}
