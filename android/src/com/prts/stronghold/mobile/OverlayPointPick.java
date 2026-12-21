package com.prts.stronghold.mobile;

import android.view.MotionEvent;
import android.view.WindowManager;

/** One explicit manual session. Taps only change a draft, never live HUD preferences. */
final class OverlayPointPick {
    final boolean left;
    final AndroidOverlayGeometry.ScreenLayout layout;
    final AndroidOverlayGeometry.HorizontalInsets base;
    final long revision;
    private final AndroidOverlayGeometry.OverlayCalibration original;
    final boolean pulledBack;
    private int count;
    private float x1, y1;
    private boolean first, failed, countSelected;
    private String error = "";
    private AndroidOverlayGeometry.OverlayCalibration preview, previous;
    private boolean paired, previousPaired, hasUndo;

    OverlayPointPick(boolean left, int count, AndroidOverlayGeometry.ShopLayout resolved, long revision) {
        this.left = left;
        this.count = count;
        this.layout = resolved.layout;
        this.original = AndroidOverlayGeometry.clampCalibrationToScreen(layout, resolved.cal, left);
        this.pulledBack = original != resolved.cal;
        this.base = resolved.physicalBase();
        this.revision = revision;
    }

    int count() { return count; }
    boolean hasFirst() { return first; }
    boolean edited() { return preview != null; }
    boolean failed() { return failed; }
    boolean ready() { return !first && !failed; }
    float firstX() { return x1; }
    float firstY() { return y1; }
    AndroidOverlayGeometry.OverlayCalibration preview() { return preview; }
    AndroidOverlayGeometry.OverlayCalibration current() { return preview == null ? original : preview; }
    AndroidOverlayGeometry.OverlayCalibration displayed(boolean comparing) { return comparing ? original : current(); }

    private void checkpoint() {
        previous = preview;
        previousPaired = paired;
        hasUndo = true;
    }

    boolean canUndo() { return first || failed || hasUndo; }

    void undo() {
        if (first) { first = false; return; }
        if (hasUndo) {
            preview = previous;
            paired = previousPaired;
            hasUndo = false;
        }
        failed = false;
        error = "";
    }

    void resetGroup() {
        checkpoint();
        preview = AndroidOverlayGeometry.clampCalibrationToScreen(layout, original.withGroup(left, 0, 0, 100), left);
        first = failed = paired = false;
        error = "";
    }

    private int x(AndroidOverlayGeometry.OverlayCalibration c) { return left ? c.leftOffsetXRef : c.shopOffsetXRef; }
    private int y(AndroidOverlayGeometry.OverlayCalibration c) { return left ? c.leftOffsetYRef : c.shopOffsetYRef; }
    private int size(AndroidOverlayGeometry.OverlayCalibration c) { return left ? c.leftScalePct : c.shopScalePct; }

    enum Step {
        PERCENT("步长 0.1%"), UNIT("步长 1 格");
        final String label;
        Step(String label) { this.label = label; }
        int amount(int span, float scale) {
            // 1 格 is one reference unit, independent of the display's physical pixel density.
            return this == UNIT ? 1 : Math.max(1, Math.round(span / (1000f * scale)));
        }
    }

    boolean adjust(int dx, int dy, int ds, Step step, boolean start) {
        AndroidOverlayGeometry.OverlayCalibration c = current();
        AndroidOverlayGeometry.OverlayCalibration next = AndroidOverlayGeometry.clampCalibrationToScreen(layout,
                c.withGroup(left, x(c) + dx * step.amount(layout.gameW, layout.scale),
                        y(c) + dy * step.amount(layout.gameH, layout.scale), size(c) + ds), left);
        if (dx * (x(next) - x(c)) + dy * (y(next) - y(c)) + ds * (size(next) - size(c)) <= 0) return false;
        if (start) checkpoint();
        first = failed = false;
        error = "";
        preview = next;
        return true;
    }

    private String offset(int ref, int span, Step step) {
        if (step == Step.UNIT) return (ref > 0 ? "+" : "") + ref + " 格";
        int n = Math.round(ref * layout.scale * 1000f / span);
        return (n < 0 ? "−" : n > 0 ? "+" : "") + Math.abs(n) / 10 + "." + Math.abs(n) % 10 + "%";
    }

    String values(boolean comparing, Step step) {
        AndroidOverlayGeometry.OverlayCalibration c = displayed(comparing);
        return "水平 " + offset(x(c), layout.gameW, step) + "    垂直 " + offset(y(c), layout.gameH, step)
                + "    大小 " + size(c) + "%";
    }

    String prompt() {
        if (!error.isEmpty()) return error;
        if (!first && preview != null) return paired ? "已套准，可重新点选" : "可继续微调，或点两点重新定位";
        return left ? (first ? "2/2 · 点最下方头像中心" : "1/2 · 点最上方头像中心")
                : (first ? "2/2 · 点最右侧卡槽" + count + "右下角，靠近底边可稍往上"
                        : "1/2 · 点最左侧卡槽1左上角，空位也算，不含升级");
    }
    void retry() { first = false; }
    void cycleCount() {
        countSelected = true;
        count = count == (left ? 4 : 6) ? (left ? 2 : 4) : count + 1;
        hasUndo = false;
        if (paired) reject("数量已变");
        else retry();
    }

    boolean acceptsShopCount(int measured) {
        return countSelected || measured == count || (measured == 0 && paired);
    }

    // Leave the top portrait reachable even on short landscape displays.
    static AndroidOverlayGeometry.RectInt toolbarBounds(OverlayCalibrationState.Screen screen,
            AndroidOverlayGeometry.RectInt portrait) {
        int gap = Math.round(4 * screen.density);
        int left = Math.max(screen.left, portrait.x + portrait.width) + gap;
        int right = screen.w - screen.right - gap;
        int width = Math.max(1, Math.min(Math.round(512 * screen.density), right - left));
        int x = Math.max(left, (screen.left + screen.w - screen.right - width) / 2);
        int y = Math.max(screen.top + gap, Math.round(12 * screen.density));
        int bottom = Math.min(screen.h - screen.bottom - gap, Math.round(screen.h * .58f));
        return new AndroidOverlayGeometry.RectInt(x, y, width, Math.max(1, Math.min(Math.round(144 * screen.density), bottom - y)));
    }

    private AndroidOverlayGeometry.RectInt rect(boolean last, AndroidOverlayGeometry.OverlayCalibration cal) {
        return left ? AndroidOverlayGeometry.leftCompanionAvatarRect(layout, last ? count - 1 : 0, count, cal)
                : AndroidOverlayGeometry.rawShopSlot(layout, last ? 5 : 6 - count, cal);
    }
    private float anchorX(AndroidOverlayGeometry.RectInt r, boolean last) { return r.x + (left ? r.width * .5f : last ? r.width : 0); }
    private float anchorY(AndroidOverlayGeometry.RectInt r, boolean last) { return r.y + (left ? r.height * .5f : last ? r.height : 0); }
    float hintX() { return anchorX(rect(first, current()), first); }
    float hintY() { return anchorY(rect(first, current()), first); }

    private void reject(String reason) {
        first = false;
        preview = null;
        paired = false;
        failed = true;
        error = reason + "，请重来";
    }

    void tap(float x, float y) {
        if (first) checkpoint();
        if (!(x >= 0 && y >= 0 && x < layout.fullW && y < layout.fullH)) {
            reject("点位超出屏幕"); return;
        }
        if (!first) { x1 = x; y1 = y; first = true; error = ""; return; }
        float span = left ? y - y1 : x - x1;
        if (span <= 0 || (left ? Math.abs(x - x1) > 26 * layout.scale : y <= y1)) {
            reject(left ? "两点未对齐" : "请从左上点到右下"); return;
        }
        // Invert the very same rectangles we draw. A shelf spans all card widths
        // AND the gaps, not just the separation of the two outer card centres.
        AndroidOverlayGeometry.OverlayCalibration standard = original.withGroup(left, 0, 0, 100);
        AndroidOverlayGeometry.RectInt a = rect(false, standard), b = rect(true, standard);
        float reference = left ? anchorY(b, true) - anchorY(a, false) : anchorX(b, true) - anchorX(a, false);
        float scale = span * 100 / reference;
        if (!(scale >= 84 && scale <= 116)) { reject("间距不符，检查数量"); return; }
        int pct = Math.round(scale);
        AndroidOverlayGeometry.OverlayCalibration sized = original.withGroup(left, 0, 0, pct);
        a = rect(false, sized); b = rect(true, sized);
        int dx = Math.round((x1 + x - anchorX(a, false) - anchorX(b, true)) / (2 * layout.scale));
        int dy = Math.round((y1 + y - anchorY(a, false) - anchorY(b, true)) / (2 * layout.scale));
        if (Math.abs(dx) > 120 || Math.abs(dy) > 120) { reject("偏移过大，检查边距"); return; }
        AndroidOverlayGeometry.OverlayCalibration draft = AndroidOverlayGeometry.clampCalibrationToScreen(
                layout, sized.withGroup(left, dx, dy, pct), left);
        a = rect(false, draft); b = rect(true, draft);
        float maxErrorX = 15 * layout.scale + 1;
        float maxErrorY = left ? maxErrorX : 26 * layout.scale + 1;
        if (Math.abs(anchorX(a, false) - x1) > maxErrorX || Math.abs(anchorX(b, true) - x) > maxErrorX
                || Math.abs(anchorY(a, false) - y1) > maxErrorY || Math.abs(anchorY(b, true) - y) > maxErrorY) {
            reject(left ? "超出可调范围" : "卡槽高度不符"); return;
        }
        first = false;
        failed = false;
        paired = true;
        preview = draft;
    }

    static boolean coversScreen(int screenW, int screenH, int x, int y, int w, int h, int flags) {
        return screenW > 0 && screenH > 0 && w > 0 && h > 0
                && Math.abs((long) x) <= 2 && Math.abs((long) y) <= 2
                && Math.abs(w - screenW) <= 4 && Math.abs(h - screenH) <= 4
                && (flags & (WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)) == 0;
    }

    static boolean keepHolding(int action, int pointers, float x, float y, int width, int height) {
        return action == MotionEvent.ACTION_MOVE && pointers == 1 && x >= 0 && y >= 0 && x < width && y < height;
    }

    /** Only a complete single-finger tap counts. A cancelled gesture never dismisses the layer. */
    static final class Gesture {
        private final int slop;
        private float downX, downY;
        private boolean tracking;
        Gesture(int slop) { this.slop = slop; }
        boolean accept(int action, int pointers, float x, float y) {
            if (action == MotionEvent.ACTION_DOWN) {
                downX = x; downY = y; tracking = true;
            }
            if (pointers != 1 || action == MotionEvent.ACTION_CANCEL
                    || Math.abs(x - downX) > slop || Math.abs(y - downY) > slop) tracking = false;
            if (!tracking || action != MotionEvent.ACTION_UP) return false;
            tracking = false;
            return true;
        }
    }
}
