package com.prts.stronghold.mobile;

import org.json.JSONException;
import org.json.JSONObject;
import java.util.Iterator;

/** Only accessed under OverlayService's HUD_PREFS_LOCK. No telemetry or images are persisted. */
final class OverlayCalibrationState {
    static final String PREF = "overlayCalibrationScreensV1";
    private static final String UNBOUND = "unbound";
    private JSONObject profiles = new JSONObject();
    private String screen = UNBOUND;
    Screen display;
    private Group undoLeft, undoShop;
    final AndroidOverlayGeometry.Position left = new AndroidOverlayGeometry.Position();
    final AndroidOverlayGeometry.ShopPosition shop = new AndroidOverlayGeometry.ShopPosition();
    volatile AndroidOverlayGeometry.OverlayCalibration cal = AndroidOverlayGeometry.OverlayCalibration.DEFAULT;
    volatile int margin = -1;
    String notice = "";
    long revision;

    static final class Screen {
        final int w, h, left, right, top, bottom, rotation;
        final float density;
        Screen(int w, int h, int left, int right, int top, int bottom, int rotation, float density) {
            this.w = w; this.h = h; this.left = left; this.right = right;
            this.top = top; this.bottom = bottom; this.rotation = rotation; this.density = density;
        }
        boolean usable() {
            return w >= 320 && h >= 180 && rotation >= 0 && rotation <= 3
                    && AndroidOverlayGeometry.isWideHudCanvas(w, h, density);
        }
        String key() { return canvasKey(w, h); }
        boolean sameLayout(Screen other) {
            return other != null && w == other.w && h == other.h && left == other.left && right == other.right
                    && top == other.top && bottom == other.bottom && rotation == other.rotation && density == other.density;
        }
        AndroidOverlayGeometry.ShopLayout resolve(AndroidOverlayGeometry.Position position, int margin,
                AndroidOverlayGeometry.OverlayCalibration cal) {
            return position.resolve(w, h, left, right, margin, density, cal);
        }
    }

    private static String canvasKey(int w, int h) {
        return Math.max(w, h) + "x" + Math.min(w, h);
    }

    private static String legacyCanvas(String key) {
        String[] parts = key.split("/");
        // R4 的 legacyFor 只记四段前缀，后续版本的档案键有七段。
        if (parts.length == 4 || parts.length == 7) try {
            return canvasKey(Integer.parseInt(parts[0]), Integer.parseInt(parts[1]));
        } catch (NumberFormatException ignored) {}
        return "";
    }

    private static int profilePriority(JSONObject value) {
        int score = value.optInt("ui", 100) != 100 || value.optInt("cutout", -1) != -1
                || value.optInt("margin", -1) != -1 ? 1 : 0;
        for (String name : new String[]{"left", "shop"}) {
            JSONObject group = value.optJSONObject(name);
            if (group == null) continue;
            if (group.optInt("fit", -1) >= 0) score += 4;
            if (group.optInt("x") != 0 || group.optInt("y") != 0 || group.optInt("scale", 100) != 100) score++;
        }
        return score;
    }

    private void migrate(String key) throws JSONException {
        if (profiles.optJSONObject(key) != null) return;
        // 翻转后最后打开的档案可能是空白；优先保留锁和微调，同分取 last。
        JSONObject best = null;
        int priority = -1;
        for (Iterator<String> keys = profiles.keys(); keys.hasNext();) {
            String candidate = keys.next();
            if (!key.equals(legacyCanvas(candidate))) continue;
            JSONObject value = profiles.optJSONObject(candidate);
            if (value == null) continue;
            int score = profilePriority(value) * 2 + (candidate.equals(profiles.optString("last")) ? 1 : 0);
            if (score > priority) { best = value; priority = score; }
        }
        if (best != null) profiles.put(key, new JSONObject(best.toString()));
    }

    // 旧标准锁的基准只用于解算该组，不回写全局偏好。
    private static final class Group {
        final int x, y, scale;
        final AndroidOverlayGeometry.HorizontalInsets pin;
        Group(int x, int y, int scale, AndroidOverlayGeometry.HorizontalInsets pin) {
            this.x = x; this.y = y; this.scale = scale; this.pin = pin;
        }
        JSONObject json() throws JSONException {
            JSONObject value = new JSONObject().put("x", x).put("y", y).put("scale", scale);
            if (pin != null) value.put("fit", pin.uiScale).put("l", pin.leftInset).put("r", pin.rightInset);
            if (pin instanceof AndroidOverlayGeometry.StandardPin) {
                AndroidOverlayGeometry.StandardPin base = (AndroidOverlayGeometry.StandardPin) pin;
                value.put("baseMargin", base.margin).put("baseMode", base.mode).put("baseUi", base.ui);
            }
            return value;
        }
        static Group read(JSONObject obj, int width, AndroidOverlayGeometry.StandardPin original) {
            if (obj == null) return null;
            int fit = obj.optInt("fit", -1);
            AndroidOverlayGeometry.HorizontalInsets pin = fit == 0
                    ? new AndroidOverlayGeometry.StandardPin(obj.optInt("baseMargin", original.margin), obj.optInt("baseMode", original.mode),
                            obj.optInt("baseUi", original.ui))
                    : checkedPin(width, obj.optInt("l", -1), obj.optInt("r", -1), fit);
            return new Group(obj.optInt("x"), obj.optInt("y"), obj.optInt("scale", 100), pin);
        }
        boolean same(Group other) {
            return x == other.x && y == other.y && scale == other.scale && pin == other.pin;
        }
    }

    private static AndroidOverlayGeometry.HorizontalInsets checkedPin(int w, int l, int r, int pct) {
        return pct >= 90 && pct <= 100 && l >= 0 && r >= 0 && Math.max(l, r) <= Math.round(w * 0.14f)
                ? new AndroidOverlayGeometry.HorizontalInsets(l, r, pct, l) : null;
    }

    private Group group(boolean isLeft) {
        return isLeft ? new Group(cal.leftOffsetXRef, cal.leftOffsetYRef, cal.leftScalePct, left.pin())
                : new Group(cal.shopOffsetXRef, cal.shopOffsetYRef, cal.shopScalePct, shop.pin());
    }

    private void restore(boolean isLeft, Group group) {
        if (group == null) group = new Group(0, 0, 100, null);
        cal = cal.withGroup(isLeft, group.x, group.y, group.scale);
        (isLeft ? left : shop).restore(group.pin);
    }

    boolean load(String saved, AndroidOverlayGeometry.OverlayCalibration old, int oldMargin,
            boolean shopLocked, String oldBase) throws JSONException {
        if (saved != null) try {
            JSONObject data = new JSONObject(saved);
            String last = data.optString("last", UNBOUND);
            profiles = data;
            String key = legacyCanvas(last);
            if (!key.isEmpty()) migrate(key);
            else key = last;
            if (data.optJSONObject(key) != null) {
                open(key);
                return !key.equals(last);
            }
        } catch (JSONException ignored) { /* Still have the original, untouched preferences. */ }
        cal = old;
        margin = oldMargin;
        if (shopLocked && oldBase == null) shop.restore(standardPin());
        if (shopLocked && oldBase != null) {
            // R4: w/h/cutL/cutR/margin/mode/ui:left:right:pct. Never import
            // those pixels on a different screen just because it opened first.
            String[] parts = oldBase.split(":", -1), dims = parts[0].split("/");
            if (parts.length == 4 && dims.length == 7) try {
                AndroidOverlayGeometry.HorizontalInsets pin = checkedPin(Integer.parseInt(dims[0]), Integer.parseInt(parts[1]),
                        Integer.parseInt(parts[2]), Integer.parseInt(parts[3]));
                if (pin != null) {
                    profiles.put("legacyFor", dims[0] + "/" + dims[1] + "/" + dims[2] + "/" + dims[3] + "/");
                    shop.restore(pin);
                }
            } catch (NumberFormatException ignored) {}
        }
        return false;
    }

    private void store() throws JSONException {
        JSONObject value = new JSONObject().put("ui", cal.uiScalePct).put("cutout", cal.cutoutMode)
                .put("margin", margin).put("left", group(true).json()).put("shop", group(false).json());
        if (undoLeft != null) value.put("undoLeft", undoLeft.json());
        if (undoShop != null) value.put("undoShop", undoShop.json());
        profiles.put(screen, value).put("last", screen);
    }

    String save() throws JSONException { store(); return profiles.toString(); }

    private void open(String key) {
        screen = key;
        JSONObject value = profiles.optJSONObject(key);
        if (value == null) value = new JSONObject();
        int width = 0;
        String prefix = UNBOUND.equals(key) ? profiles.optString("legacyFor", "") : key;
        if (!prefix.isEmpty()) try { width = Integer.parseInt(prefix.split("[x/]")[0]); } catch (NumberFormatException ignored) {}
        cal = new AndroidOverlayGeometry.OverlayCalibration(value.optInt("ui", 100), 0, 0, 0, 0, 100, value.optInt("cutout", -1));
        margin = Math.max(-1, Math.min(12, value.optInt("margin", -1)));
        AndroidOverlayGeometry.StandardPin original = standardPin();
        restore(true, Group.read(value.optJSONObject("left"), width, original));
        restore(false, Group.read(value.optJSONObject("shop"), width, original));
        undoLeft = Group.read(value.optJSONObject("undoLeft"), width, original);
        undoShop = Group.read(value.optJSONObject("undoShop"), width, original);
        notice = "";
        revision++;
    }

    boolean select(Screen next) throws JSONException {
        // A phone's portrait app edits the last usable screen (or the unbound
        // first-run settings). Never invent an environment from fallback sizes.
        if (!next.usable()) return false;
        display = next;
        if (screen.equals(next.key())) return materializeLegacyPins();
        migrate(next.key());
        store();
        if (!profiles.has(next.key()) && profiles.has(UNBOUND)
                && (!profiles.has("legacyFor") || next.key().equals(legacyCanvas(profiles.optString("legacyFor"))))) {
            profiles.put(next.key(), profiles.remove(UNBOUND));
            profiles.remove("legacyFor");
        }
        open(next.key());
        materializeLegacyPins();
        return true;
    }

    private AndroidOverlayGeometry.StandardPin standardPin() {
        return margin == -1 && cal.cutoutMode == -1 && cal.uiScalePct == 100
                ? AndroidOverlayGeometry.Position.STANDARD : new AndroidOverlayGeometry.StandardPin(margin, cal.cutoutMode, cal.uiScalePct);
    }

    private AndroidOverlayGeometry.HorizontalInsets materialize(AndroidOverlayGeometry.HorizontalInsets pin) {
        AndroidOverlayGeometry.StandardPin base = (AndroidOverlayGeometry.StandardPin) pin;
        AndroidOverlayGeometry.OverlayCalibration original =
                new AndroidOverlayGeometry.OverlayCalibration(base.ui, 0, 0, 0, 0, 100, base.mode);
        return display.resolve(new AndroidOverlayGeometry.Position(), base.margin, original).physicalBase();
    }

    private boolean materializeLegacyPins() {
        boolean changed = false;
        if (left.pin() instanceof AndroidOverlayGeometry.StandardPin) { left.restore(materialize(left.pin())); changed = true; }
        if (shop.pin() instanceof AndroidOverlayGeometry.StandardPin) { shop.restore(materialize(shop.pin())); changed = true; }
        if (undoLeft != null && undoLeft.pin instanceof AndroidOverlayGeometry.StandardPin) {
            undoLeft = new Group(undoLeft.x, undoLeft.y, undoLeft.scale, materialize(undoLeft.pin));
            changed = true;
        }
        if (undoShop != null && undoShop.pin instanceof AndroidOverlayGeometry.StandardPin) {
            undoShop = new Group(undoShop.x, undoShop.y, undoShop.scale, materialize(undoShop.pin));
            changed = true;
        }
        if (!changed) return false;
        revision++;
        return true;
    }

    void resetAutomatic() { left.resetAutomatic(); shop.resetAutomatic(); }

    private void remember(boolean isLeft, Group before) {
        if (isLeft) undoLeft = before; else undoShop = before;
        revision++;
    }

    private void patchGroup(boolean isLeft, JSONObject obj, boolean baseChanged) {
        String prefix = isLeft ? "left" : "shop", lock = prefix + "PositionLocked";
        Group before = group(isLeft);
        AndroidOverlayGeometry.Position pos = isLeft ? left : shop;
        if (baseChanged && pos.locked()) {
            pos.restore(null);
            notice = "屏距或缩放已改变，位置锁已解除，可撤销";
        } else if (obj.optBoolean(lock, pos.locked()) != pos.locked()) {
            if (pos.locked()) pos.unlock();
            else if (display == null) {
                notice = "请在可见的游戏画面中锁定";
                return;
            } else if (!pos.lock(Boolean.TRUE.equals(obj.opt("confirmStandard")), display.resolve(pos, margin, cal))) {
                notice = (isLeft ? "左框" : "商店") + (pos.fitScale() > 0 ? "识别已更新，请重新确认" : "尚未识别，请先确认标准位置");
                return;
            }
        }
        cal = cal.withGroup(isLeft, obj.optInt(prefix + "OffsetXRef", before.x),
                obj.optInt(prefix + "OffsetYRef", before.y), obj.optInt(prefix + "ScalePct", before.scale));
        if (!before.same(group(isLeft))) remember(isLeft, before);
    }

    boolean matches(String expected) {
        if (expected == null || screen.equals(expected)) return true;
        notice = "屏幕已切换，请重新调整";
        return false;
    }

    boolean patch(JSONObject obj) {
        if (!matches(obj.optString("expectedScreen", null))) return false;
        long before = revision;
        notice = "";
        if (obj.has("resetCalibration") || obj.has("undoCalibration")) {
            boolean reset = obj.has("resetCalibration");
            String target = obj.optString(reset ? "resetCalibration" : "undoCalibration");
            boolean isLeft = "left".equals(target);
            if (!isLeft && !"shop".equals(target)) return false;
            String label = isLeft ? "左框" : "商店";
            if (reset) {
                Group previous = group(isLeft);
                if (previous.same(new Group(0, 0, 100, null))) return false;
                remember(isLeft, previous);
                restore(isLeft, null);
                notice = label + "已恢复默认";
            } else {
                Group undo = isLeft ? undoLeft : undoShop;
                if (undo == null) { notice = "暂无可撤销的调整"; return false; }
                // An undo of a nudge must not throw away an otherwise unchanged live fit.
                AndroidOverlayGeometry.Position pos = isLeft ? left : shop;
                if (!pos.locked() && undo.pin == null) cal = cal.withGroup(isLeft, undo.x, undo.y, undo.scale);
                else restore(isLeft, undo);
                if (isLeft) undoLeft = null; else undoShop = null;
                revision++;
                notice = "已撤销" + label + "调整";
            }
        } else {
            AndroidOverlayGeometry.OverlayCalibration prev = cal;
            int prevMargin = margin;
            if (obj.has("cutoutMode")) margin = -1;
            else if (obj.has("cutoutMarginPct")) margin = Math.max(-1, Math.min(12, obj.optInt("cutoutMarginPct", margin)));
            cal = new AndroidOverlayGeometry.OverlayCalibration(obj.optInt("uiScalePct", prev.uiScalePct), prev.leftOffsetXRef,
                    prev.leftOffsetYRef, prev.leftScalePct, prev.shopOffsetXRef, prev.shopOffsetYRef,
                    prev.shopScalePct, obj.optInt("cutoutMode", prev.cutoutMode));
            boolean baseChanged = prev.uiScalePct != cal.uiScalePct || prev.cutoutMode != cal.cutoutMode || prevMargin != margin;
            if (baseChanged) {
                resetAutomatic();
                revision++;
            }
            patchGroup(true, obj, baseChanged);
            patchGroup(false, obj, baseChanged);
        }
        return before != revision;
    }

    boolean confirmSession(OverlayPointPick board, OverlayPointPick shelf, boolean selectedLeft, boolean reset) {
        if (!board.left || shelf.left || board.revision != revision || shelf.revision != revision
                || !board.ready() || !shelf.ready()) return false;
        if (reset) {
            margin = -1;
            cal = new AndroidOverlayGeometry.OverlayCalibration(100, cal.leftOffsetXRef, cal.leftOffsetYRef,
                    cal.leftScalePct, cal.shopOffsetXRef, cal.shopOffsetYRef, cal.shopScalePct, -1);
        }
        if (!reset && !board.edited() && !shelf.edited()) {
            applyPick(selectedLeft ? board : shelf);
        } else {
            if (reset || board.edited()) applyPick(board);
            if (reset || shelf.edited()) applyPick(shelf);
        }
        notice = "";
        return true;
    }

    private void applyPick(OverlayPointPick pick) {
        boolean isLeft = pick.left;
        AndroidOverlayGeometry.OverlayCalibration preview = pick.current();
        AndroidOverlayGeometry.HorizontalInsets base = pick.base;
        Group before = group(isLeft);
        restore(isLeft, isLeft ? new Group(preview.leftOffsetXRef, preview.leftOffsetYRef, preview.leftScalePct, base)
                : new Group(preview.shopOffsetXRef, preview.shopOffsetYRef, preview.shopScalePct, base));
        remember(isLeft, before);
    }

    void writePrefs(JSONObject obj, boolean ready) throws JSONException {
        AndroidOverlayGeometry.HorizontalInsets leftFit = left.fit(), shopFit = shop.fit();
        obj.put("calibrationScreen", screen)
                .put("leftHintScale", leftFit == null ? 0 : leftFit.uiScale)
                .put("shopHintScale", shopFit == null ? 0 : shopFit.uiScale)
                .put("calUiScale", cal.uiScalePct).put("calCutoutMode", cal.cutoutMode).put("cutoutMarginPct", margin)
                .put("calLeftX", cal.leftOffsetXRef).put("calLeftY", cal.leftOffsetYRef).put("calLeftScale", cal.leftScalePct)
                .put("calShopX", cal.shopOffsetXRef).put("calShopY", cal.shopOffsetYRef).put("calShopScale", cal.shopScalePct)
                .put("leftPositionLocked", left.locked()).put("shopPositionLocked", shop.locked())
                .put("canUndoLeft", undoLeft != null).put("canUndoShop", undoShop != null)
                .put("leftFitScale", left.fitScale()).put("shopFitScale", shop.fitScale())
                .put("calibrationReady", ready).put("calibrationNotice", notice);
        AndroidOverlayGeometry.HorizontalInsets fit = leftFit != null ? leftFit : shopFit;
        obj.put("autoInsetLocked", fit != null && cal.uiScalePct == 100);
        obj.put("autoInsetLeft", fit != null ? fit.leftInset : -1);
        obj.put("autoInsetRight", fit != null ? fit.rightInset : -1);
    }
}
