package com.prts.stronghold.mobile;

import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.content.res.Resources;
import android.util.DisplayMetrics;
import android.view.MotionEvent;
import android.view.WindowManager;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.HorizontalInsets;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.OverlayCalibration;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.Position;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.RectInt;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.ScreenLayout;
import com.prts.stronghold.mobile.AndroidOverlayGeometry.ShopLayout;
import com.prts.stronghold.mobile.BattleCaptureState.LeakSnapshot;
import com.prts.stronghold.mobile.BattleCaptureState.SeatLeakRow;
import com.prts.stronghold.mobile.BattleCaptureState.ShopGoodSnapshot;
import com.prts.stronghold.mobile.BattleCaptureState.TelemetrySnapshot;
import com.prts.stronghold.mobile.OverlayCalibrationState.Screen;
import com.prts.stronghold.mobile.OverlayPointPick.Step;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.Collections;
import org.json.JSONObject;

public final class OverlayCalibrationTest {
    private static int checks;
    private static final Screen PHONE = new Screen(2400, 1080, 80, 0, 0, 0, 1, 3);
    private static final Screen FOLD = new Screen(1812, 2176, 0, 0, 32, 0, 0, 3);

    private static void check(boolean ok, String message) {
        checks++;
        if (!ok) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        bridge();
        migration();
        canonicalProfiles();
        portraitLegacyUndo();
        firstFrameConfirmation();
        independentLocks();
        physicalPins();
        diagnostics();
        for (Screen screen : Arrays.asList(PHONE, FOLD, new Screen(2670, 1200, 0, 0, 0, 0, 1, 3),
                new Screen(2750, 1260, 126, 0, 0, 0, 1, 3), new Screen(2000, 1125, 0, 0, 0, 0, 3, 2))) {
            for (int n = 2; n <= 4; n++) {
                roundTrip(screen, true, n);
                roundTrip(screen, false, n + 2);
            }
        }
        invalidPicks();
        shopCornersAndGestures();
        shopGuidanceAndBounds();
        fineAdjustment();
        dualSession();
        frameContinuity();
        System.out.println("OverlayCalibration: " + checks + " checks passed");
    }

    private static JSONObject patch(String json) {
        OverlayService.setOverlayCalibrationFromBridge(null, json);
        return new JSONObject(OverlayService.getHudPrefsJson(null));
    }

    private static void bridge() {
        OverlayService.resetHudPrefsForTests();
        JSONObject p = new JSONObject(OverlayService.getHudPrefsJson(null));
        for (String field : new String[]{"leftPositionLocked", "shopPositionLocked", "canUndoLeft", "canUndoShop", "calibrationReady"})
            check(Boolean.FALSE.equals(p.get(field)), "default boolean " + field);
        check(p.getInt("calLeftScale") == 100 && p.getInt("leftFitScale") == 0 && p.getInt("shopFitScale") == 0
                && p.getString("calibrationNotice").isEmpty(), "full receipt");
        check(p.getBoolean("manualPointPick") && p.getString("calibrationPick").isEmpty(), "capability is not an active pick");
        p = patch("{\"pickTarget\":\"left\"}");
        check(!p.getBoolean("leftPositionLocked") && !p.getString("calibrationNotice").isEmpty(), "no main-window pick");
        p = patch("{\"leftOffsetXRef\":17,\"leftOffsetYRef\":-11,\"leftScalePct\":119,\"shopScalePct\":83}");
        check(p.getInt("calLeftScale") == 115 && p.getInt("calShopScale") == 85 && p.getBoolean("canUndoLeft")
                && !p.getBoolean("calibrationReady"), "offline micro adjustments and clamp");
        p = patch("{\"leftPositionLocked\":true,\"shopPositionLocked\":true}");
        check(!p.getBoolean("leftPositionLocked") && !p.getBoolean("shopPositionLocked")
                && !p.getString("calibrationNotice").isEmpty(), "neither group silently pins fallback");
        p = patch("{\"leftPositionLocked\":true,\"confirmStandard\":true}");
        check(!p.getBoolean("leftPositionLocked"), "no empty lock without a measured screen");
        OverlayService.selectCalibrationScreen(null, PHONE);
        p = patch("{\"leftPositionLocked\":true,\"confirmStandard\":true}");
        check(p.getBoolean("leftPositionLocked") && p.getInt("leftFitScale") == 100 && !p.getBoolean("shopPositionLocked"), "explicit standard");
        p = patch("{\"resetCalibration\":\"left\"}");
        check(!p.getBoolean("leftPositionLocked") && p.getInt("calLeftScale") == 100 && p.getInt("calLeftX") == 0
                && p.getInt("calShopScale") == 85, "single-group reset");
        patch("{\"shopOffsetXRef\":-4}");
        p = patch("{\"undoCalibration\":\"left\"}");
        check(p.getBoolean("leftPositionLocked") && p.getInt("calLeftScale") == 115 && p.getInt("calLeftX") == 17
                && p.getInt("calLeftY") == -11 && p.getInt("calShopX") == -4 && !p.getBoolean("canUndoLeft")
                && p.getBoolean("canUndoShop"), "independent undo restores lock and offsets");
        OverlayService.resetHudPrefsForTests();
    }

    private static OverlayCalibrationState restart(OverlayCalibrationState state) throws Exception {
        OverlayCalibrationState copy = new OverlayCalibrationState();
        copy.load(state.save(), OverlayCalibration.DEFAULT, -1, false, null);
        return copy;
    }

    private static void migration() throws Exception {
        OverlayCalibrationState state = new OverlayCalibrationState();
        OverlayCalibration old = new OverlayCalibration(100, 13, -7, 22, -11, 104, -1);
        state.load(null, old, -1, true, "2400/1080/80/0/-1/-1/100:20:34:95");
        state.select(FOLD);
        check(!state.shop.locked() && state.cal.isDefault(), "unrelated first screen does not consume a legacy pin");
        state.patch(new JSONObject().put("leftScalePct", 87));
        state = restart(state);
        state.select(PHONE);
        check(state.cal.leftOffsetXRef == 13 && state.cal.leftOffsetYRef == -7 && state.cal.leftScalePct == 100
                && state.cal.shopOffsetXRef == 22 && state.cal.shopOffsetYRef == -11 && state.cal.shopScalePct == 104
                && state.shop.locked() && state.shop.fitScale() == 95 && state.shop.fit().rightInset == 34,
                "legacy settings and measured base survive migration");
        for (Screen other : Arrays.asList(new Screen(2400, 1080, 80, 0, 0, 0, 3, 3),
                new Screen(2400, 1080, 80, 0, 1, 1, 1, 3), new Screen(2400, 1080, 0, 80, 0, 0, 3, 3))) {
            check(!PHONE.sameLayout(other) && PHONE.key().equals(other.key()), "relayout without profile switch");
            state.resetAutomatic();
            check(!state.select(other) && state.cal.leftOffsetXRef == 13 && state.shop.fitScale() == 95,
                    "rotation, cutout and system bars share a locked profile");
        }
        state.select(new Screen(2400, 1200, 80, 0, 0, 0, 1, 3));
        check(state.cal.isDefault() && !state.shop.locked(), "different canvas gets a separate profile");
        state.select(FOLD);
        check(state.cal.leftScalePct == 87 && !state.shop.locked(), "inner display restored");
        state.select(PHONE);
        check(!state.select(new Screen(1080, 2400, 0, 0, 80, 0, 0, 3)), "portrait edits last valid display");
        state.patch(new JSONObject().put("shopOffsetYRef", 5));
        state = restart(state);
        check(state.cal.shopOffsetYRef == 5 && state.shop.fitScale() == 95, "background editor preserves profile");
        state = new OverlayCalibrationState();
        state.load(null, old, 6, true, null);
        state = restart(state);
        state.select(PHONE);
        check(state.margin == 6 && state.shop.locked() && state.shop.fitScale() == 100 && state.cal.leftOffsetXRef == 13
                && state.shop.pin().leftInset == 144 && state.shop.pin().rightInset == 144, "legacy standard materialized on first display");
        check(AndroidOverlayGeometry.matchesDisplay(1599, 1920, FOLD.w, FOLD.h)
                && AndroidOverlayGeometry.scaleDetectedInsetsToScreen(1599, 1920, FOLD.w, FOLD.h,
                    new HorizontalInsets(40, 0, 93, 0)).leftInset == 45, "safe portrait-biased downsample");
        check(!AndroidOverlayGeometry.matchesDisplay(1600, 1920, 1920, 1600)
                && AndroidOverlayGeometry.scaleDetectedInsetsToScreen(1570, 1920, FOLD.w, FOLD.h,
                    new HorizontalInsets(40, 0, 93, 0)) == null, "no projection on a crop/rotation");
    }

    private static void canonicalProfiles() throws Exception {
        String first = "2400/1080/80/0/0/0/1", flipped = "2400/1080/0/80/0/1/3";
        String inner = "1812/2176/0/0/32/0/0";
        JSONObject locked = new JSONObject().put("margin", 3)
                .put("left", new JSONObject().put("x", 8).put("scale", 93).put("fit", 96).put("l", 54).put("r", 24))
                .put("shop", new JSONObject().put("y", -5).put("fit", 0))
                .put("undoShop", new JSONObject().put("x", 12));
        JSONObject saved = new JSONObject().put("last", flipped).put(first, locked).put(flipped, new JSONObject())
                .put(inner, new JSONObject().put("shop", new JSONObject().put("x", -9)));
        OverlayCalibrationState state = new OverlayCalibrationState();
        check(state.load(saved.toString(), OverlayCalibration.DEFAULT, -1, false, null), "legacy last needs writeback");
        JSONObject migrated = new JSONObject(state.save());
        check("2400x1080".equals(migrated.getString("last")) && migrated.has(first) && migrated.has(flipped)
                && migrated.has(PHONE.key()), "migration retains legacy profiles and sets canonical last");
        check(state.left.fitScale() == 96 && state.left.fit().rightInset == 24 && state.shop.locked()
                && state.cal.leftOffsetXRef == 8 && state.cal.shopOffsetYRef == -5 && state.margin == 3,
                "empty last rotation does not shadow the calibrated one");
        check(state.select(PHONE) && state.shop.pin().uiScale == 100 && state.shop.pin().leftInset == 72
                && state.shop.pin().rightInset == 72 && state.cal.shopOffsetYRef == -5, "legacy fit=0 uses saved margin once");
        check(!state.select(PHONE) && restart(state).shop.fitScale() == 100, "materialized pin survives restart");
        check(state.select(FOLD) && "2176x1812".equals(FOLD.key()) && state.cal.shopOffsetXRef == -9
                && !state.left.locked(), "migrate inactive inner canvas on selection");
        check(!state.select(new Screen(2176, 1812, 0, 32, 0, 0, 3, 3)), "inner canvas rotates without losing profile");
        state = restart(state);
        state.select(PHONE);
        check(state.patch(new JSONObject().put("undoCalibration", "shop")) && state.cal.shopOffsetXRef == 12,
                "undo survives migration and switching canvases");
        state.patch(new JSONObject().put("resetCalibration", "left"));
        state = restart(state);
        check(!state.left.locked() && !state.shop.locked() && state.cal.shopOffsetXRef == 12,
                "canonical profile wins after an explicit reset");
        saved.put(flipped, new JSONObject(locked.toString()).put("shop", new JSONObject().put("y", 6).put("fit", 0)));
        state = new OverlayCalibrationState();
        state.load(saved.toString(), OverlayCalibration.DEFAULT, -1, false, null);
        check(state.cal.shopOffsetYRef == 6, "last wins between equally calibrated rotations");
    }

    private static void portraitLegacyUndo() throws Exception {
        Screen portrait = new Screen(1080, 2400, 0, 0, 80, 0, 0, 3);
        JSONObject profile = new JSONObject().put("margin", 3)
                .put("left", new JSONObject().put("fit", 0).put("x", 9))
                .put("shop", new JSONObject().put("fit", 0).put("y", -5));
        JSONObject saved = new JSONObject().put("last", PHONE.key()).put(PHONE.key(), profile);
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.load(saved.toString(), OverlayCalibration.DEFAULT, -1, false, null);
        check(!state.select(portrait) && state.display == null, "portrait cannot materialize legacy pins");
        check(state.patch(new JSONObject().put("cutoutMarginPct", 6)) && !state.left.locked() && !state.shop.locked(),
                "changing 3% to 6% in portrait releases both legacy locks");
        state = restart(state);
        state.select(PHONE);
        check(state.patch(new JSONObject().put("undoCalibration", "left"))
                && PHONE.resolve(state.left, state.margin, state.cal).layout.gameLeft == 72
                && PHONE.resolve(state.shop, state.margin, state.cal).layout.gameLeft == 144,
                "undo left restores 3% without changing the unlocked shop's 6%");
        check(state.patch(new JSONObject().put("undoCalibration", "shop")) && state.margin == 6
                && state.shop.pin().rightInset == 72 && state.left.pin().leftInset == 72
                && state.cal.leftOffsetXRef == 9 && state.cal.shopOffsetYRef == -5,
                "both 2400x1080 legacy locks restore 72px, not 144px");

        profile.put("margin", -1).put("cutout", 1).put("ui", 93);
        state = new OverlayCalibrationState();
        state.load(saved.toString(), OverlayCalibration.DEFAULT, -1, false, null);
        state.patch(new JSONObject().put("cutoutMode", 0).put("uiScalePct", 98));
        state.patch(new JSONObject().put("undoCalibration", "shop"));
        state = restart(state);
        state.select(PHONE);
        state.patch(new JSONObject().put("undoCalibration", "left"));
        for (Position pos : new Position[]{state.left, state.shop}) {
            check(pos.fitScale() == 93 && pos.pin().leftInset == 80 && pos.pin().rightInset == 0,
                    "undo before or after selection uses the original asymmetric layout and scale");
        }
    }

    private static void firstFrameConfirmation() throws Exception {
        OverlayService.FirstFrameConfirmation prompt = new OverlayService.FirstFrameConfirmation();
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(PHONE);
        check(!prompt.acceptLocks(state) && !prompt.shouldAsk(true, false, false), "no prompt on empty shelf");
        check(!prompt.shouldAsk(false, true, true), "hidden HUD does not prompt");
        check(prompt.shouldAsk(true, true, false) && prompt.shouldAsk(true, false, true), "first visible region triggers");
        prompt.confirm();
        check(!prompt.shouldAsk(true, true, true), "position confirmed only once");
        prompt = new OverlayService.FirstFrameConfirmation();
        prompt.startPick();
        check(!prompt.shouldAsk(true, true, true) && !prompt.firstFrameConfirmed, "cancel skips only this session");
        for (String target : new String[]{"left", "shop"}) {
            state = new OverlayCalibrationState();
            state.select(PHONE);
            state.patch(new JSONObject().put(target + "PositionLocked", true).put("confirmStandard", true));
            prompt = new OverlayService.FirstFrameConfirmation();
            check(prompt.acceptLocks(restart(state)) && !prompt.shouldAsk(true, true, true)
                    && !prompt.acceptLocks(state), "restored lock suppresses prompt once: " + target);
        }
    }

    private static void independentLocks() throws Exception {
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(PHONE);
        JSONObject receipt = new JSONObject();
        state.writePrefs(receipt, true);
        String phone = receipt.getString("calibrationScreen");
        check(state.patch(new JSONObject().put("expectedScreen", phone).put("cutoutMarginPct", 3)), "current screen update");
        state.select(FOLD);
        check(!state.patch(new JSONObject().put("expectedScreen", phone).put("cutoutMarginPct", 6).put("leftOffsetXRef", 22))
                && state.margin == -1 && state.cal.leftOffsetXRef == 0, "stale write cannot leak to the newly opened screen");
        state.select(PHONE);
        check(state.margin == 3, "return to original screen");
        state.patch(new JSONObject().put("cutoutMode", -1));
        check(!state.patch(new JSONObject().put("leftPositionLocked", true).put("leftScalePct", 110))
                && state.cal.leftScalePct == 100, "rejected lock never applies bundled tweaks");
        state.left.acceptBoard(new HorizontalInsets(120, 10));
        check(!state.patch(new JSONObject().put("leftPositionLocked", true)), "exit-only hint is not a scale");
        state.left.acceptBoard(new HorizontalInsets(120, 10, 92, 0));
        check(!state.patch(new JSONObject().put("leftPositionLocked", true).put("confirmStandard", true)),
                "late standard confirmation cannot lock a different fit");
        state.patch(new JSONObject().put("leftPositionLocked", true).put("leftScalePct", 108));
        state.left.acceptBoard(new HorizontalInsets(12, 90, 100, 0));
        check(state.left.fitScale() == 92 && state.left.fit().leftInset == 120 && !state.shop.locked(), "independent left pin");
        for (int i = 0; i < 3; i++) state.shop.observe(2400, 1080, new HorizontalInsets(0, 32, 97, 0), i * 240);
        state.patch(new JSONObject().put("shopPositionLocked", true).put("shopOffsetXRef", 12));
        state.patch(new JSONObject().put("uiScalePct", 94));
        check(!state.left.locked() && !state.shop.locked() && state.notice.contains("解除"), "scale change releases both pins");
        state = restart(state);
        state.select(PHONE);
        state.patch(new JSONObject().put("undoCalibration", "left"));
        check(state.left.locked() && !state.shop.locked() && PHONE.resolve(state.left, state.margin, state.cal).cal.uiScalePct == 92
                && PHONE.resolve(state.shop, state.margin, state.cal).cal.uiScalePct == 94, "undo overrides global scale only for left");
        state.patch(new JSONObject().put("undoCalibration", "shop"));
        check(state.left.fitScale() == 92 && state.shop.fitScale() == 97 && state.cal.leftScalePct == 108
                && state.left.fit().leftInset == 120 && state.shop.fit().rightInset == 32, "scale round trip with restart");
        state.patch(new JSONObject().put("resetCalibration", "shop"));
        check(!state.shop.locked() && state.left.locked() && state.cal.shopOffsetXRef == 0, "shop-only reset");
        check(!state.patch(new JSONObject().put("resetCalibration", "shop")), "double reset preserves undo");
        state = restart(state);
        state.patch(new JSONObject().put("undoCalibration", "shop"));
        check(state.shop.fitScale() == 97 && state.shop.fit().rightInset == 32 && state.cal.shopOffsetXRef == 12,
                "undo survives restart with its own pin");
        state.left.unlock();
        state.writePrefs(receipt, true);
        check(receipt.getInt("leftHintScale") == 92 && receipt.getInt("leftFitScale") == 0, "temporary scale after unlock is not a measurement");
        state.left.acceptBoard(new HorizontalInsets(51, 45, 99, 3));
        check(state.left.fitScale() == 99 && state.shop.fitScale() == 97, "unlock resumes one group");
    }

    private static void physicalPins() throws Exception {
        Screen phone = new Screen(2160, 1080, 120, 0, 0, 0, 1, 3);
        Screen flipped = new Screen(2160, 1080, 0, 120, 1, 0, 3, 3);
        for (boolean left : new boolean[]{false, true}) {
            OverlayCalibrationState state = new OverlayCalibrationState();
            state.select(phone);
            state.patch(new JSONObject().put("cutoutMode", 1).put("uiScalePct", 93));
            ShopLayout live = phone.resolve(state.shop, state.margin, state.cal);
            OverlayPointPick board = new OverlayPointPick(true, 4, phone.resolve(state.left, state.margin, state.cal), state.revision);
            OverlayPointPick shelf = new OverlayPointPick(false, 5, live, state.revision);
            check(state.confirmSession(left ? board : shelf) && state.left.locked() == left && state.shop.locked() != left,
                    "no taps lock only the selected group");
            state = restart(state);
            state.select(flipped);
            Position pos = left ? state.left : state.shop;
            HorizontalInsets pin = pos.pin();
            check(pin.leftInset == 120 && pin.rightInset == 0 && pin.uiScale == 93, "no visual sample: store the effective asymmetric pin");
            ShopLayout after = flipped.resolve(pos, state.margin, state.cal);
            check(after.layout.gameLeft == 120 && after.layout.gameW == 2040 && after.cal.uiScalePct == 93,
                    "rotation cannot reapply single-side mode over the pin");
            check(!state.patch(new JSONObject().put("cutoutMode", 1).put("uiScalePct", 93)) && pos.locked(),
                    "unchanged settings preserve the lock");
            String target = left ? "left" : "shop";
            for (JSONObject change : Arrays.asList(new JSONObject().put("cutoutMode", 0),
                    new JSONObject().put("cutoutMarginPct", 6), new JSONObject().put("uiScalePct", 98))) {
                check(state.patch(change) && !pos.locked() && state.notice.contains("解除"), "base change invalidates " + target);
                check(state.patch(new JSONObject().put("undoCalibration", target)) && pos.locked(), "undo restores " + target);
                HorizontalInsets restored = flipped.resolve(pos, state.margin, state.cal).physicalBase();
                check(restored.leftInset == 120 && restored.rightInset == 0 && restored.uiScale == 93, "undo beats new global settings");
            }
        }
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(phone);
        state.patch(new JSONObject().put("cutoutMarginPct", 6).put("uiScalePct", 94));
        state.patch(new JSONObject().put("shopPositionLocked", true).put("confirmStandard", true));
        JSONObject saved = new JSONObject(state.save()).getJSONObject(phone.key()).getJSONObject("shop");
        check(saved.getInt("fit") == 94 && saved.getInt("l") == 130 && saved.getInt("r") == 130,
                "explicit standard lock stores manual margin and scale instead of fit=0");
    }

    private static final class DiagnosticResources extends Resources {
        DisplayMetrics metrics;
        DiagnosticResources() { super(null, null, null); }
        @Override public DisplayMetrics getDisplayMetrics() { return metrics; }
    }

    private static final class DiagnosticContext extends ContextWrapper {
        DiagnosticResources resources;
        DiagnosticContext() { super(null); }
        @Override public Resources getResources() { return resources; }
        @Override public Object getSystemService(String name) { return null; }
        @Override public SharedPreferences getSharedPreferences(String name, int mode) {
            return (SharedPreferences) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                    new Class<?>[]{SharedPreferences.class}, (proxy, method, args) -> args[1]);
        }
    }

    private static DiagnosticContext diagnosticContext() throws Exception {
        // SDK 的 android.jar 构造器均抛 Stub!，只在 JVM 夹具中跳过构造器。
        Class<?> type = Class.forName("sun.misc.Unsafe");
        java.lang.reflect.Field field = type.getDeclaredField("theUnsafe");
        field.setAccessible(true);
        Object allocator = field.get(null);
        java.lang.reflect.Method allocate = type.getMethod("allocateInstance", Class.class);
        DiagnosticContext context = (DiagnosticContext) allocate.invoke(allocator, DiagnosticContext.class);
        context.resources = (DiagnosticResources) allocate.invoke(allocator, DiagnosticResources.class);
        context.resources.metrics = (DisplayMetrics) allocate.invoke(allocator, DisplayMetrics.class);
        context.resources.metrics.densityDpi = 480;
        return context;
    }

    private static void diagnostics() throws Exception {
        OverlayService.resetHudPrefsForTests();
        DiagnosticContext context = diagnosticContext();
        OverlayService.getHudPrefsJson(context);
        OverlayService.selectCalibrationScreen(null, PHONE);
        patch("{\"uiScalePct\":93,\"leftOffsetXRef\":12,\"leftOffsetYRef\":-9,\"leftScalePct\":103,"
                + "\"shopOffsetXRef\":-11,\"shopOffsetYRef\":4,\"shopScalePct\":99}");
        patch("{\"leftPositionLocked\":true,\"confirmStandard\":true}");
        AndroidOverlayGeometry.ShopProbe probe = new AndroidOverlayGeometry.ShopProbe();
        probe.controls = true;
        probe.anchor = new HorizontalInsets(31, 67, 97, 31);
        for (int i = 0; i < 3; i++) OverlayService.recordShopProbe(OverlayService.currentFitGeneration(), PHONE.w, PHONE.h,
                probe.anchor, true, false, probe, i * 240);
        SceneDiagnostics.window("com.private.example", "PrivateActivity", true, OverlayOcclusion.OTHER);
        SceneDiagnostics.leftWindow(100, OverlayService.LeftDecision.WINDOW_ERROR, "private-phase", 1, 4,
                false, false, 1f, null);
        check(SceneDiagnostics.recentWindows().toString().contains("com.private.example")
                && SceneDiagnostics.recentLeft().toString().contains("private-phase"), "internal diagnostic rings populated");
        String shared = OverlayService.diagnostic(context);
        JSONObject geometry = new JSONObject(shared);
        check(!geometry.has("windows") && !geometry.has("leftChanges") && !shared.contains("com.private.example")
                && !shared.contains("PrivateActivity") && !shared.contains("private-phase"), "native share excludes private records");
        JSONObject expected = new JSONObject(new String(Files.readAllBytes(Paths.get(
                "android/tests/com/prts/stronghold/mobile/overlay-diagnostic.json")), StandardCharsets.UTF_8));
        expected.put("density", 480).put("captureHealth", "inactive");
        check(expected.similar(geometry), "native geometry matches the mobile export fixture: " + geometry);
        patch("{\"shopPositionLocked\":true}");
        geometry = new JSONObject(OverlayService.diagnostic(context));
        check(geometry.getInt("shopLocked") == 1 && geometry.getInt("shopUiScale") == 93
                && geometry.getInt("detectedShopUiScale") == 97, "lock the displayed manual scale, not the unmodified detection");
        OverlayService.resetVisualFits();
        geometry = new JSONObject(OverlayService.diagnostic(context));
        check(geometry.getInt("detectedShopUiScale") == 0 && geometry.getInt("shopUiScale") == 93
                && geometry.getInt("shopRight") == 67, "visual reset removes detection but keeps pin");
        OverlayService.resetHudPrefsForTests();
    }

    private static void center(OverlayPointPick pick, RectInt r) { pick.tap(r.x + r.width / 2f, r.y + r.height / 2f); }

    private static void roundTrip(Screen s, boolean left, int n) throws Exception {
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(s);
        state.patch(new JSONObject().put("shopOffsetYRef", 9).put("leftOffsetXRef", 11));
        HorizontalInsets fit = new HorizontalInsets(37, 11, 93, 37);
        Position pos = left ? state.left : state.shop;
        pos.restore(fit);
        ShopLayout base = pos.resolve(s.w, s.h, s.left, s.right, -1, s.density, state.cal);
        ScreenLayout l = base.layout;
        OverlayCalibration expected = base.cal.withGroup(left, -8, -5, left ? 109 : 96);
        RectInt top = left ? AndroidOverlayGeometry.leftCompanionAvatarRect(l, 0, n, expected)
                : AndroidOverlayGeometry.computeShopSlotRect(l, 6 - n, expected);
        RectInt bottom = left ? AndroidOverlayGeometry.leftCompanionAvatarRect(l, n - 1, n, expected)
                : AndroidOverlayGeometry.computeShopSlotRect(l, 5, expected);
        OverlayPointPick pick = new OverlayPointPick(left, n, base, state.revision);
        String before = state.save();
        check(!pick.hasFirst() && pick.prompt().contains("1/2"), "clear first step");
        if (left) center(pick, top);
        else pick.tap(top.x, top.y);
        check(pick.hasFirst() && pick.prompt().contains("2/2") && pick.preview() == null && !state.confirmSession(pick),
                "first point updates the prompt without saving");
        if (left) center(pick, bottom);
        else pick.tap(bottom.x + bottom.width, bottom.y + bottom.height);
        check(pick.preview() != null && pick.prompt().contains("已套准"), "preview remains editable: " + pick.prompt());
        check(before.equals(state.save()), "a preview is not a write");
        OverlayCalibration paired = pick.current();
        check(pick.adjust(1, 0, 0, Step.UNIT, true) && pick.current() != paired, "a pair can be fine-tuned");
        pick.undo();
        check(pick.current() == paired && (left || pick.acceptsShopCount(0)), "undo nudge restores validated pair");
        pick.tap(top.x, top.y);
        pick.undo();
        check(pick.current() == paired && pick.ready(), "undo a new first point keeps the previous pair");
        check(state.confirmSession(pick) && !state.confirmSession(pick), "single-use commit of selected group");
        check((left ? state.left : state.shop).fitScale() == 93, "pin uses original unadjusted fit");
        OverlayCalibration actual = pos.resolve(s.w, s.h, s.left, s.right, -1, s.density, state.cal).cal;
        RectInt drawn = left ? AndroidOverlayGeometry.leftCompanionAvatarRect(l, n - 1, n, actual)
                : AndroidOverlayGeometry.computeShopSlotRect(l, 5, actual);
        check(Math.abs(drawn.x - bottom.x) <= 2 && Math.abs(drawn.y - bottom.y) <= 2 && Math.abs(drawn.width - bottom.width) <= 2,
                "preview/live agree " + s.key() + " " + n);
        check(state.left.locked() == left && state.shop.locked() != left && (left ? state.cal.shopOffsetYRef == 9 : state.cal.leftOffsetXRef == 11),
                "untouched group keeps original adjustments and remains unlocked");
        state.patch(new JSONObject().put("undoCalibration", left ? "left" : "shop"));
        check(state.cal.leftOffsetXRef == 11 && state.cal.shopOffsetYRef == 9 && pos.locked(), "undo pick");
    }

    private static void invalidPicks() throws Exception {
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(PHONE);
        ShopLayout base = state.left.resolve(2400, 1080, 80, 0, -1, 3, state.cal);
        OverlayPointPick pick = new OverlayPointPick(true, 4, base, state.revision);
        String before = state.save();
        for (float[] pair : new float[][]{{170, 264, 170, 545}, {170, 264, 225, 642}, {170, 264, 170, 100}}) {
            pick.tap(pair[0], pair[1]); pick.tap(pair[2], pair[3]);
            check(pick.preview() == null && pick.prompt().contains("重来") && before.equals(state.save()), "invalid first/last points");
            pick.retry();
        }
        pick.tap(Float.NaN, 264);
        check(pick.prompt().contains("重来"), "reject nonfinite input");
        pick.cycleCount();
        check(pick.count() == 2 && before.equals(state.save()), "retry and count change don't write");
        center(pick, AndroidOverlayGeometry.leftCompanionAvatarRect(base.layout, 0, 2, base.cal));
        center(pick, AndroidOverlayGeometry.leftCompanionAvatarRect(base.layout, 1, 2, base.cal));
        check(pick.preview() != null, "retry works after errors");
        state.select(FOLD);
        check(!state.confirmSession(pick) && !state.left.locked() && !state.shop.locked(), "screen change invalidates stale draft");
    }

    private static void shopCornersAndGestures() throws Exception {
        int flags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS;
        check(OverlayPointPick.coversScreen(2750, 1260, 0, 0, 2750, 1260, flags), "physical bounds include cutout");
        check(OverlayPointPick.coversScreen(2750, 1260, 2, -2, 2746, 1264, flags)
                && OverlayPointPick.coversScreen(2750, 1260, -2, 2, 2754, 1256, flags), "allow rounded window edges");
        check(!OverlayPointPick.coversScreen(2750, 1260, 3, 0, 2750, 1260, flags)
                && !OverlayPointPick.coversScreen(2750, 1260, 0, -3, 2750, 1260, flags)
                && !OverlayPointPick.coversScreen(2750, 1260, 0, 0, 2745, 1260, flags)
                && !OverlayPointPick.coversScreen(2750, 1260, 0, 0, 2750, 1265, flags), "reject offsets beyond rounding");
        for (int unsafe : new int[]{WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE}) {
            check(!OverlayPointPick.coversScreen(2750, 1260, 0, 0, 2750, 1260, flags | unsafe),
                    "pass-through window must never replace the visible drawer");
        }
        check(!OverlayPointPick.coversScreen(2750, 1260, 126, 0, 2624, 1260, flags), "cutout offset leaves uncovered pixels");
        check(!OverlayPointPick.coversScreen(2670, 1200, 0, 0, 280, 300, flags), "legacy local target cannot be armed");
        OverlayPointPick.Gesture g = new OverlayPointPick.Gesture(12);
        check(!g.accept(MotionEvent.ACTION_UP, 1, 1, 1), "opening button UP is not a pick");
        for (int action : new int[]{MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_POINTER_DOWN}) {
            g.accept(MotionEvent.ACTION_DOWN, 1, 8, 8);
            g.accept(action, action == MotionEvent.ACTION_POINTER_DOWN ? 2 : 1, action == MotionEvent.ACTION_MOVE ? 62 : 8, 8);
            check(!g.accept(MotionEvent.ACTION_UP, 1, 8, 8), "cancel, drag or multi-touch never picks");
        }
        check(!g.accept(MotionEvent.ACTION_DOWN, 1, 10, 10) && g.accept(MotionEvent.ACTION_UP, 1, 12, 11)
                && !g.accept(MotionEvent.ACTION_UP, 1, 12, 11), "each clean tap advances once");
        for (int rate : new int[]{1, 2}) {
            OverlayCalibrationState state = new OverlayCalibrationState();
            state.select(PHONE);
            ShopLayout base = state.shop.resolve(2400, 1080, 80, 0, -1, 3, state.cal);
            OverlayPointPick pick = new OverlayPointPick(false, 5, base, state.revision);
            String before = state.save();
            check(pick.prompt().contains("卡槽1左上角"), "shop asks for outer corner");
            pick.tap(20, 20);
            check(pick.hasFirst() && pick.firstX() == 20 && pick.firstY() == 20, "outside old hitbox still reaches picker");
            pick.tap(10, 9);
            check(!pick.hasFirst() && pick.preview() == null && state.save().equals(before), "backwards points never persist");
            OverlayCalibration target = base.cal.withGroup(false, 24, -13, 104);
            RectInt a = AndroidOverlayGeometry.computeShopSlotRect(base.layout, 1, target);
            RectInt b = AndroidOverlayGeometry.computeShopSlotRect(base.layout, 5, target);
            pick.tap(a.x, a.y);
            pick.tap(b.x + b.width, a.y + 12);
            check(!pick.hasFirst() && pick.preview() == null, "invalid height rejected");
            pick.tap(a.x, a.y);
            pick.tap(b.x + b.width, b.y + b.height - 42 * base.layout.scale);
            check(pick.preview() != null && pick.prompt().contains("已套准") && before.equals(state.save()),
                    "tap just above the bottom gesture area gives an unsaved preview");
            pick.retry();
            check(!pick.hasFirst() && pick.preview() != null && before.equals(state.save()),
                    "retry keeps the last good draft without confirming");
            pick.tap(a.x, a.y);
            check(pick.prompt().contains("卡槽5右下角"), "second corner advances to last slot");
            for (int tick = 0; tick < rate * 10; tick++) {
                JSONObject receipt = new JSONObject();
                state.writePrefs(receipt, true);
                check(pick.hasFirst() && !receipt.getBoolean("shopPositionLocked"),
                        "1x/2x HUD repaints cannot cancel or write a half-finished pick");
            }
            pick.tap(b.x + b.width, b.y + b.height);
            check(pick.preview() != null && !state.shop.locked(), "valid corners create an unsaved preview");
            pick.tap(0, 0);
            check(pick.hasFirst() && !state.confirmSession(pick), "third tap starts a new pair; no partial write");
            pick.tap(4, 4);
            pick.retry();
            check(pick.failed() && !pick.edited() && pick.preview() == null && !state.confirmSession(pick)
                    && before.equals(state.save()), "failed second tap clears the previous draft even after switching tabs");
            pick.tap(a.x, a.y);
            pick.tap(b.x + b.width, b.y + b.height);
            check(pick.ready() && state.confirmSession(pick) && !state.confirmSession(pick),
                    "only one write after successful retry");
            check(!state.left.locked() && state.shop.pin().leftInset == 115 && state.shop.pin().rightInset == 115
                    && state.shop.pin().uiScale == 100, "manual shop pick pins only visible shop geometry");
            for (int slot = 1; slot <= 5; slot++) {
                RectInt expected = AndroidOverlayGeometry.computeShopSlotRect(base.layout, slot, target);
                RectInt actual = AndroidOverlayGeometry.computeShopSlotRect(base.layout, slot, state.cal);
                check(expected.x == actual.x && expected.y == actual.y && expected.width == actual.width
                        && expected.height == actual.height, "all five returned cells agree with live drawing");
            }
            state.patch(new JSONObject().put("undoCalibration", "shop"));
            check(!state.shop.locked() && state.cal.isDefault(), "undo restores both geometry and lock");
            OverlayPointPick stale = new OverlayPointPick(false, 5, base, state.revision);
            stale.tap(a.x, a.y); stale.tap(b.x + b.width, b.y + b.height);
            state.patch(new JSONObject().put("shopOffsetXRef", 7));
            check(!state.confirmSession(stale) && state.cal.shopOffsetXRef == 7, "late save cannot overwrite a newer edit");
        }
    }

    private static void shopGuidanceAndBounds() {
        for (Screen screen : Arrays.asList(PHONE, FOLD, new Screen(2160, 1080, 0, 120, 36, 0, 3, 3),
                new Screen(1440, 720, 72, 0, 0, 0, 1, 3), new Screen(1920, 1080, 0, 0, 0, 0, 3, 2))) {
            ShopLayout base = screen.resolve(new Position(), -1, OverlayCalibration.DEFAULT);
            RectInt portrait = AndroidOverlayGeometry.leftCompanionAvatarRect(base.layout, 0, 4,
                    base.cal.withGroup(true, 120, 0, 115));
            RectInt toolbar = OverlayPointPick.toolbarBounds(screen, portrait);
            check(toolbar.x > portrait.x + portrait.width && toolbar.x >= screen.left
                    && toolbar.x + toolbar.width <= screen.w - screen.right, "toolbar clears first portrait and both cutouts");
            check(toolbar.y > screen.top && toolbar.height >= 112 * screen.density
                    && toolbar.width >= 320 * screen.density && toolbar.y + toolbar.height <= Math.round(screen.h * .58f),
                    "two control rows and both labels stay above the shop on " + screen.key());
            for (int n = 4; n <= 6; n++) {
                OverlayPointPick shelf = new OverlayPointPick(false, n, base, 1);
                check(shelf.prompt().contains("不含升级") && shelf.prompt().contains("空位")
                        && !shelf.acceptsShopCount(0) && shelf.acceptsShopCount(n), "unverified preview cannot lock");
                RectInt first = AndroidOverlayGeometry.computeShopSlotRect(base.layout, 6 - n, base.cal);
                RectInt last = AndroidOverlayGeometry.computeShopSlotRect(base.layout, 5, base.cal);
                check(toolbar.y + toolbar.height < first.y && toolbar.y + toolbar.height < last.y,
                        "first and last shop corners remain reachable");
                shelf.tap(first.x, first.y);
                check(shelf.hasFirst() && !shelf.ready() && shelf.prompt().contains("卡槽" + n + "右下角"), "last slot guide");
                shelf.retry();
                check(!shelf.hasFirst() && !shelf.acceptsShopCount(0), "switching panels cannot validate a guessed width");
                shelf.tap(first.x, first.y);
                shelf.tap(last.x + last.width, last.y + last.height);
                check(shelf.ready() && shelf.edited() && shelf.acceptsShopCount(0)
                        && !shelf.acceptsShopCount(n == 6 ? 4 : n + 1), "manual pair validates unknown width but not a later upgrade");
                shelf = new OverlayPointPick(false, n, base, 1);
                shelf.tap(first.x, first.y);
                shelf.cycleCount();
                check(shelf.count() == (n == 6 ? 4 : n + 1) && shelf.ready() && shelf.acceptsShopCount(0),
                        "explicit count change clears first touch and confirms the chosen width");
            }
        }
    }

    private static void fineAdjustment() throws Exception {
        check(OverlayPointPick.keepHolding(MotionEvent.ACTION_MOVE, 1, 0, 0, 110, 70), "single finger inside button");
        for (int action : new int[]{MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN,
                MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_OUTSIDE}) {
            check(!OverlayPointPick.keepHolding(action, 1, 45, 45, 110, 70), "terminate hold on action " + action);
        }
        check(!OverlayPointPick.keepHolding(MotionEvent.ACTION_MOVE, 2, 45, 45, 110, 70), "two pointers stop a hold");
        for (int[] p : new int[][]{{-1, 0}, {0, -1}, {110, 69}, {109, 70}}) {
            check(!OverlayPointPick.keepHolding(MotionEvent.ACTION_MOVE, 1, p[0], p[1], 110, 70), "slide out stops a hold");
        }
        for (Screen screen : Arrays.asList(PHONE, FOLD, new Screen(1440, 720, 72, 0, 0, 0, 1, 3),
                new Screen(2670, 1200, 0, 0, 0, 0, 1, 3))) {
            OverlayCalibrationState state = new OverlayCalibrationState();
            state.select(screen);
            String saved = state.save();
            for (boolean left : new boolean[]{false, true}) {
                ShopLayout base = screen.resolve(left ? state.left : state.shop, state.margin, state.cal);
                OverlayPointPick pick = new OverlayPointPick(left, left ? 4 : 5, base, state.revision);
                OverlayCalibration original = pick.current();
                int xStep = Math.max(1, Math.round(base.layout.gameW / (1000f * base.layout.scale)));
                int yStep = Math.max(1, Math.round(base.layout.gameH / (1000f * base.layout.scale)));
                check(pick.adjust(1, 0, 0, Step.PERCENT, true) && pick.adjust(1, 0, 0, Step.PERCENT, false)
                        && pick.adjust(1, 0, 0, Step.PERCENT, false)
                        && (left ? pick.current().leftOffsetXRef : pick.current().shopOffsetXRef) == 3 * xStep,
                        "hold uses the same rounded horizontal step as a tap");
                check(pick.displayed(true) == original && pick.displayed(false) == pick.current()
                        && pick.values(false, Step.PERCENT).contains("+") && pick.values(true, Step.PERCENT).contains("水平 0.0%"),
                        "comparison is read-only and uses the original offsets");
                pick.undo();
                check(pick.current() == original && !pick.canUndo(), "one undo for the entire hold");
                check(pick.adjust(1, 0, 0, Step.UNIT, true) && pick.values(false, Step.UNIT).contains("水平 +1 格")
                        && pick.values(true, Step.UNIT).contains("水平 0 格"), "reference step reaches an odd offset");
                check(pick.adjust(-1, 0, 0, Step.PERCENT, true)
                        && (left ? pick.current().leftOffsetXRef : pick.current().shopOffsetXRef) == 1 - xStep,
                        "changing units never rounds the existing position");
                pick.undo();
                check(pick.values(false, Step.UNIT).contains("水平 +1 格"), "one adjustment undone across a unit switch");
                pick = new OverlayPointPick(left, left ? 4 : 5, base, state.revision);
                check(pick.adjust(0, -1, 0, Step.PERCENT, true)
                        && (left ? pick.current().leftOffsetYRef : pick.current().shopOffsetYRef) == -yStep
                        && pick.values(false, Step.PERCENT).contains("垂直 −"), "negative vertical step");
                OverlayCalibration moved = pick.current();
                check(pick.adjust(0, 0, 1, Step.UNIT, true) && pick.values(false, Step.UNIT).contains("大小 101%"), "one percentage point");
                pick.undo();
                check(pick.current() == moved, "next gesture has a separate checkpoint");
                pick.resetGroup();
                check(pick.current().isDefault(), "reset offsets and relative scale");
                pick.undo();
                check(pick.current() == moved && saved.equals(state.save()), "undo reset, still no preference write");
                if (!left) {
                    check(!pick.acceptsShopCount(0), "moving does not prove the number of slots");
                    pick.cycleCount();
                    check(pick.acceptsShopCount(0) && pick.current() == moved && pick.ready(),
                            "explicit count change retains independent fine adjustments");
                }
                for (int[] direction : new int[][]{{1,0,0},{-1,0,0},{0,1,0},{0,-1,0},{0,0,1},{0,0,-1}}) {
                    int dx = direction[0], dy = direction[1], ds = direction[2], steps = 0;
                    pick = new OverlayPointPick(left, left ? 4 : 5, base, state.revision);
                    while (pick.adjust(dx, dy, ds, Step.PERCENT, steps == 0)) {
                        check(++steps <= 120, "repeat must terminate");
                        OverlayCalibration c = pick.current();
                        if (ds != 0) check((left ? c.leftScalePct : c.shopScalePct) == 100 + ds * steps,
                                "zoom never jumps back to default");
                    }
                    check(steps > 0 && (ds == 0 || steps == 15) && !pick.adjust(dx, dy, ds, Step.PERCENT, true),
                            "bound stops repeat and tap");
                    pick.undo();
                    check(!pick.edited() && !pick.canUndo(), "blocked tap cannot consume last successful undo");
                }
            }
        }
    }

    private static void dualSession() throws Exception {
        OverlayCalibrationState state = new OverlayCalibrationState();
        state.select(PHONE);
        state.patch(new JSONObject().put("shopOffsetYRef", 120).put("cutoutMarginPct", 2));
        state.left.acceptBoard(new HorizontalInsets(74, 19, 94, 74));
        String before = state.save();
        ShopLayout left = PHONE.resolve(state.left, state.margin, state.cal);
        ShopLayout right = PHONE.resolve(state.shop, state.margin, state.cal);
        OverlayPointPick board = new OverlayPointPick(true, 4, left, state.revision);
        OverlayPointPick shelf = new OverlayPointPick(false, 5, right, state.revision);
        check(shelf.pulledBack && !board.pulledBack, "check raw groups before clamping");
        OverlayCalibration a = left.cal.withGroup(true, 15, 10, 100);
        center(board, AndroidOverlayGeometry.leftCompanionAvatarRect(left.layout, 0, 4, a));
        center(board, AndroidOverlayGeometry.leftCompanionAvatarRect(left.layout, 3, 4, a));
        board.cycleCount();
        check(board.failed() && !board.edited() && board.count() == 2, "size toggle invalidates a pair");
        OverlayCalibration b = right.cal.withGroup(false, 20, -10, 100);
        RectInt first = AndroidOverlayGeometry.computeShopSlotRect(right.layout, 1, b);
        RectInt last = AndroidOverlayGeometry.computeShopSlotRect(right.layout, 5, b);
        shelf.tap(first.x, first.y);
        check(!state.confirmSession(shelf) && before.equals(state.save()), "no partial commits");
        shelf.tap(last.x + last.width, last.y + last.height);
        center(board, AndroidOverlayGeometry.leftCompanionAvatarRect(left.layout, 0, 2, a));
        center(board, AndroidOverlayGeometry.leftCompanionAvatarRect(left.layout, 1, 2, a));
        check(shelf.edited() && board.edited() && before.equals(state.save()), "cancel leaves both drafts unsaved");
        check(state.confirmSession(board) && !state.confirmSession(board) && !state.confirmSession(shelf), "single-use revision");
        state = restart(state);
        state.select(PHONE);
        check(state.cal.leftOffsetXRef == 15 && state.left.fitScale() == left.cal.uiScalePct
                && state.cal.shopOffsetXRef == 0 && state.cal.shopOffsetYRef == 120
                && !state.shop.locked() && state.left.locked() && state.margin == 2, "only the selected group was saved");
        HorizontalInsets pin = state.left.pin();
        board = new OverlayPointPick(true, 4, PHONE.resolve(state.left, state.margin, state.cal), state.revision);
        board.tap(3, 4); board.tap(2, 1);
        shelf = new OverlayPointPick(false, 5, PHONE.resolve(state.shop, state.margin, state.cal), state.revision);
        shelf.resetGroup();
        check(board.failed() && !state.confirmSession(board) && state.confirmSession(shelf),
                "unselected invalid pair does not block saving the selected group");
        check(state.left.pin() == pin && state.cal.leftOffsetXRef == 15 && state.shop.locked() && state.margin == 2
                && state.cal.shopOffsetYRef == 0 && state.cal.shopScalePct == 100, "reset only the selected offsets and zoom");
        state.patch(new JSONObject().put("undoCalibration", "shop"));
        check(!state.shop.locked() && state.cal.shopOffsetYRef == 120 && state.left.pin() == pin,
                "undo one saved group leaves the other pin alone");
    }

    private static TelemetrySnapshot snapshot(long version, boolean running, int round, int level, String mode, ShopGoodSnapshot... goods) {
        SeatLeakRow self = new SeatLeakRow(1, "1P", true, 20, level, 0, 0, 0, 0, Collections.emptyList());
        LeakSnapshot seats = new LeakSnapshot(0, 0, 0, 0, Collections.singletonList(self), Collections.emptyList());
        return new TelemetrySnapshot(running, round, "prep", 1, 20, 0, 0, null, null, null, false, seats,
                null, null, null, mode, Arrays.asList(goods), Collections.emptyMap(), Collections.emptySet(), version);
    }

    private static void frameContinuity() {
        OverlayFrameState frames = new OverlayFrameState();
        ShopGoodSnapshot a = new ShopGoodSnapshot(0, 1, 1, false, "", "", "", false);
        ShopGoodSnapshot b = new ShopGoodSnapshot(5, 1, 2, false, "", "", "", false);
        frames.observe(snapshot(1, true, 0, 0, ""));
        frames.observe(snapshot(2, true, 1, 0, "", a, b));
        TelemetrySnapshot bought = snapshot(3, true, 1, 0, "", a);
        frames.observe(bought);
        check(frames.shopLive(bought) && frames.slots(bought) == 6 && frames.measuredSlots(bought) == 6
                && frames.previewSlots(bought, 4) == 6, "purchase never shrinks the shelf and overrides an old guide");
        frames.visibility(false);
        check(!frames.visible() && !frames.live(bought) && !frames.shopLive(bought) && frames.measuredSlots(bought) == 0,
                "hidden callback wins over live data");
        frames.visibility(true);
        check(frames.shopLive(bought), "visible callback permits current data");
        frames.observe(snapshot(4, false, 1, 0, "", a));
        frames.observe(snapshot(5, true, 1, 0, "", a));
        TelemetrySnapshot stale = snapshot(6, true, 1, 0, "", a);
        frames.observe(stale);
        check(!frames.live(stale) && !frames.live(bought), "coalesced stop/start and repeated stale frame blocked");
        TelemetrySnapshot fresh = snapshot(7, true, 2, 4, "mode_multi_funny", new ShopGoodSnapshot(2, 1, 3, false, "", "", "", false));
        frames.observe(fresh);
        check(frames.shopLive(fresh) && frames.slots(fresh) == 5 && frames.measuredSlots(fresh) == 5
                && !frames.live(stale), "new state reopens with funny-mode tier");
        fresh = snapshot(8, true, 2, 4, "mode_multi_hard", a);
        frames.observe(fresh);
        check(frames.slots(fresh) == 6, "normal tier 4 includes all slots even after purchases");
        fresh = snapshot(9, true, 3, 1, "", a);
        frames.observe(fresh);
        check(frames.measuredSlots(fresh) == 4 && frames.previewSlots(fresh, 6) == 4,
                "fresh tier 1 grid has four slots even after a six-slot preview");

        frames.observe(snapshot(10, false, 3, 1, "", a));
        frames.observe(snapshot(11, true, 3, 1, "", a));
        TelemetrySnapshot hpOnly = new TelemetrySnapshot(true, 3, "prep", 1, 18, 0, 0, null, null, null, false,
                fresh.cumulativeLeak, null, null, null, "", Collections.singletonList(a),
                Collections.emptyMap(), Collections.emptySet(), 12);
        frames.observe(hpOnly);
        check(frames.live(hpOnly) && !frames.shopLive(hpOnly) && frames.measuredSlots(hpOnly) == 0,
                "new HP cannot revive the retained shelf");
        ShopGoodSnapshot replaced = new ShopGoodSnapshot(0, 1, 1, false, "", "", "", false);
        fresh = snapshot(13, true, 3, 1, "", replaced);
        frames.observe(fresh);
        frames.observe(hpOnly);
        check(frames.shopLive(fresh) && !frames.shopLive(hpOnly), "only fresh shelf entries can reopen, even if identical");
        frames.observe(snapshot(14, true, 3, 3, "mode_multi_hard", b));
        fresh = snapshot(15, true, 3, 3, "mode_multi_funny", a);
        frames.observe(fresh);
        check(frames.slots(fresh) == 5, "different mode must not reuse old bonus grid");
        fresh = snapshot(16, true, 4, 0, "mode_multi_funny", a);
        frames.observe(fresh);
        check(frames.measuredSlots(fresh) == 0 && frames.slots(fresh) == 5 && frames.previewSlots(fresh, 4) == 4,
                "unknown level and sparse goods offer preview only");
    }
}
