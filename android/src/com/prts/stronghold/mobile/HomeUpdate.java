package com.prts.stronghold.mobile;

import java.time.LocalDate;
import org.json.JSONObject;

/** 首页只消费当前快照。待应用补丁不能当作正在运行的版本。 */
final class HomeUpdate {
    final String current, status, key;
    final boolean busy;

    HomeUpdate(JSONObject state, LocalDate today) {
        String nativeVersion = state.optString("nativeVersion");
        String ui = state.optString("uiVersion");
        String kind = state.optString("activeKind");
        current = "builtin".equals(kind) ? "v" + nativeVersion + " · 内置" : "v" + ui.replace("-p", " · P");

        JSONObject patch = state.optJSONObject("availableUi"), apk = state.optJSONObject("nativeUpdate");
        JSONObject transfer = state.optJSONObject("nativeTransfer"), mirror = state.optJSONObject("mirrorchyan");
        boolean staged = !state.isNull("stagedUiVersion") && !"pending".equals(kind);
        boolean hot = staged || patch != null;
        String target = staged ? state.optString("stagedUiVersion") : patch != null ? patch.optString("version")
            : transfer != null ? transfer.optString("version") : apk != null ? apk.optString("version")
            : mirror != null && mirror.optBoolean("hasUpdate") ? mirror.optString("latestVersion") : "";
        key = target.isEmpty() ? "" : (hot ? "ui:" : "apk:") + target + ":" + today;

        String phase = state.optString("status");
        String task = transfer != null ? transfer.optString("status") : mirror != null ? mirror.optString("status") : "";
        boolean checking = "checking".equals(phase) || "checking".equals(task);
        boolean downloading = "downloading".equals(phase) || "downloading".equals(task);
        boolean verifying = "verifying".equals(task) || "installing".equals(task);
        busy = checking || downloading || verifying;
        status = checking ? "检查中" : downloading ? "下载中" : verifying ? "校验中"
            : staged ? "待应用" : "ready".equals(task) ? "待安装" : !key.isEmpty() ? "可更新"
            : "error".equals(phase) || "error".equals(task) ? "检查失败" : "up-to-date".equals(phase) ? "最新" : "检查";
    }

    boolean shouldPrompt(String prompted, String skipped) {
        return !busy && !key.isEmpty() && !key.equals(prompted) && !key.equals(skipped);
    }

    // 用户已查看这次检查，关闭时即使结果还没到，也不应在完成后再弹一次。
    String seenKey(String previous, boolean panelOpen) {
        if (!panelOpen && !"checking".equals(previous)) return previous;
        if (busy) return "checking";
        return key;
    }
}
