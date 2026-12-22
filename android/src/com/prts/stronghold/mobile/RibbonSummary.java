package com.prts.stronghold.mobile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.function.Consumer;
import java.util.function.IntUnaryOperator;

/** 直接保留 Web 端 buildRibbonSummary 的优先级和禁选判定。 */
final class RibbonSummary {
    final String compTitle, strategist, avatar;
    final Covenant[] covenants;

    static final class Covenant {
        final String count, name;
        final boolean required, core, hit;

        Covenant(JSONObject item) throws JSONException {
            count = item.getString("count");
            name = item.getString("name");
            required = item.getBoolean("isRequired");
            core = item.getBoolean("isCore");
            hit = item.getBoolean("hit");
        }

        String badge() {
            return hit ? "已禁" : required ? "刚需" : core ? "核心" : "";
        }
    }

    private RibbonSummary(JSONObject json) throws JSONException {
        compTitle = json.getString("compTitle").trim();
        strategist = json.getString("strategist");
        String path = json.optString("avatar");
        avatar = path.matches("/assets/strategies/[0-9]+\\.png") ? path.substring(1) : "";
        JSONArray list = json.getJSONArray("covenants");
        covenants = new Covenant[list.length()];
        for (int i = 0; i < list.length(); i++) covenants[i] = new Covenant(list.getJSONObject(i));
    }

    static RibbonSummary parse(String payload) {
        if (payload == null || "null".equals(payload)) return null;
        try {
            RibbonSummary summary = new RibbonSummary(new JSONObject(payload));
            return summary.compTitle.isEmpty() ? null : summary;
        } catch (JSONException invalidBridgePayload) {
            return null;
        }
    }

    static final class Fit {
        final boolean showName;
        final int visible, width;

        Fit(boolean showName, int visible, int width) {
            this.showName = showName;
            this.visible = visible;
            this.width = width;
        }
    }

    // 先保证盟约数量；仅比较实际要挂载的视图，+9 和 +10 各自测宽。
    Fit fit(boolean landscape, int available, int gap, int avatarWidth, int nameWidth,
            int[] chipWidths, IntUnaryOperator moreWidth) {
        int total = covenants.length;
        int limit = Math.min(total, landscape ? 3 : 1);
        for (int n = limit; n >= Math.min(1, total); n--) {
            int width = avatarWidth;
            for (int i = 0; i < n; i++) width += (width == 0 ? 0 : gap) + chipWidths[i];
            if (total > n) width += gap + moreWidth.applyAsInt(total - n);
            if (width > available) continue;
            int named = width + (width == 0 ? 0 : gap) + nameWidth;
            if (nameWidth > 0 && n == limit && (landscape || total == 0) && named <= available) return new Fit(true, n, named);
            if (width > 0) return new Fit(false, n, width);
        }
        return new Fit(false, 0, 0);
    }

    /** 同一次触摸的 OUTSIDE 和顶栏 DOWN 在不同窗口分发，先到哪一个都只关一次。 */
    static final class Card<T> {
        private final Consumer<T> remove;
        private T window;
        private long outsideDownTime = -1;

        Card(Consumer<T> remove) { this.remove = remove; }
        boolean open() { return window != null; }
        void attach(T view) { window = view; }

        void dismiss() {
            if (!open()) return;
            T closing = window;
            window = null;
            remove.accept(closing);
        }

        void outside(T source, long downTime, boolean ribbonDown) {
            if (source != window || ribbonDown) return;
            outsideDownTime = downTime;
            dismiss();
        }

        boolean ribbonDown(boolean summaryButton, long downTime) {
            boolean consumed = summaryButton && (open() || outsideDownTime == downTime);
            dismiss();
            return consumed;
        }

        void sync(boolean expanded, boolean menu, boolean locked, boolean hasSummary) {
            if (expanded || menu || locked || !hasSummary) dismiss();
        }
    }
}
