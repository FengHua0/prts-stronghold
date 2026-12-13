package com.prts.stronghold.mobile;

/** A draft owns no preferences. Only an explicit confirmation commits it. */
final class OverlayPointPick {
    final boolean left;
    final AndroidOverlayGeometry.ScreenLayout layout;
    final AndroidOverlayGeometry.HorizontalInsets base;
    final long revision;
    private final AndroidOverlayGeometry.OverlayCalibration original;
    private int count;
    private float x1, y1;
    private boolean first;
    private String error = "";
    private AndroidOverlayGeometry.OverlayCalibration preview;

    OverlayPointPick(boolean left, int count, AndroidOverlayGeometry.ShopLayout resolved,
            AndroidOverlayGeometry.HorizontalInsets base, long revision) {
        this.left = left;
        this.count = count;
        this.layout = resolved.layout;
        this.original = resolved.cal;
        this.base = base;
        this.revision = revision;
    }

    int count() { return count; }
    AndroidOverlayGeometry.OverlayCalibration preview() { return preview; }
    String prompt() {
        if (!error.isEmpty()) return error;
        if (preview != null) return "已出预览框：套准点「确认」，偏了点「重来」";
        return left ? (first ? "第 2/2 步：点最下方头像中心" : "第 1/2 步：点最上方头像中心")
                : (first ? "第 2/2 步：点最右槽中心" : "第 1/2 步：点最左槽中心");
    }
    void retry() { first = false; preview = null; error = ""; }
    void cycleCount() {
        count = count == (left ? 4 : 6) ? (left ? 2 : 4) : count + 1;
        retry();
    }

    private AndroidOverlayGeometry.RectInt rect(boolean last, AndroidOverlayGeometry.OverlayCalibration cal) {
        return left ? AndroidOverlayGeometry.leftCompanionAvatarRect(layout, last ? count - 1 : 0, count, cal)
                : AndroidOverlayGeometry.computeShopSlotRect(layout, last ? 5 : 6 - count, cal);
    }
    private static float cx(AndroidOverlayGeometry.RectInt r) { return r.x + r.width * 0.5f; }
    private static float cy(AndroidOverlayGeometry.RectInt r) { return r.y + r.height * 0.5f; }

    // Only this bounded target is touchable. The rest of the game, including
    // the entire grid during confirmation, never acquires a touch interceptor.
    AndroidOverlayGeometry.RectInt target() {
        if (preview != null) return null;
        AndroidOverlayGeometry.RectInt small = rect(first, original.withGroup(left, 0, 0, 85));
        AndroidOverlayGeometry.RectInt large = rect(first, original.withGroup(left, 0, 0, 115));
        float pad = 134 * layout.scale;
        int x = Math.max(0, Math.round(Math.min(cx(small), cx(large)) - pad));
        int y = Math.max(0, Math.round(Math.min(cy(small), cy(large)) - pad));
        int endX = Math.min(layout.fullW, Math.round(Math.max(cx(small), cx(large)) + pad));
        int endY = Math.min(layout.fullH, Math.round(Math.max(cy(small), cy(large)) + pad));
        return new AndroidOverlayGeometry.RectInt(x, y, endX - x, endY - y);
    }

    private void reject(String reason) { retry(); error = reason + "，请重来"; }

    void tap(float x, float y) {
        if (preview != null) return;
        AndroidOverlayGeometry.RectInt area = target();
        if (!(x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height)) {
            reject("点位超出范围"); return;
        }
        if (!first) { x1 = x; y1 = y; first = true; error = ""; return; }
        float span = left ? y - y1 : x - x1;
        float drift = left ? x - x1 : y - y1;
        if (span <= 0 || Math.abs(drift) > 26 * layout.scale) { reject("两点未对齐"); return; }
        float pitch = layout.scale * original.uiScalePct * (left ? 126.2f / 100f : 220f / 90f);
        float scale = span * 100 / ((count - 1) * pitch);
        if (!(scale >= 84 && scale <= 116)) { reject("间距不符，检查数量"); return; }
        int pct = Math.max(85, Math.min(115, Math.round(scale)));
        AndroidOverlayGeometry.OverlayCalibration sized = original.withGroup(left, 0, 0, pct);
        AndroidOverlayGeometry.RectInt a = rect(false, sized), b = rect(true, sized);
        int dx = Math.round((x1 + x - cx(a) - cx(b)) / (2 * layout.scale));
        int dy = Math.round((y1 + y - cy(a) - cy(b)) / (2 * layout.scale));
        if (Math.abs(dx) > 120 || Math.abs(dy) > 120) { reject("偏移过大，检查边距"); return; }
        AndroidOverlayGeometry.OverlayCalibration draft = sized.withGroup(left, dx, dy, pct);
        a = rect(false, draft); b = rect(true, draft);
        float maxError = 15 * layout.scale + 1;
        if (Math.abs(cx(a) - x1) > maxError || Math.abs(cx(b) - x) > maxError
                || Math.abs(cy(a) - y1) > maxError || Math.abs(cy(b) - y) > maxError) {
            reject("超出可调范围"); return;
        }
        preview = draft;
    }
}
