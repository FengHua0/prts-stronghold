package com.prts.stronghold.mobile;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.time.LocalDate;
import org.json.JSONObject;

public final class HomeUpdateTest {
    private static void check(boolean result, String label) {
        if (!result) throw new AssertionError(label);
    }

    public static void main(String[] args) throws Exception {
        LocalDate today = LocalDate.of(2026, 12, 25);
        JSONObject state = new JSONObject().put("nativeVersion", "2.2.3").put("uiVersion", "2.2.3")
            .put("activeKind", "builtin").put("status", "up-to-date").put("stagedUiVersion", JSONObject.NULL);
        HomeUpdate builtin = new HomeUpdate(state, today);
        check("v2.2.3 · 内置".equals(builtin.current) && !builtin.shouldPrompt("", ""), "builtin");
        state.put("uiVersion", "2.4.0-p1").put("activeKind", "stable").put("status", "available")
            .put("availableUi", new JSONObject().put("version", "2.4.0-p2"));
        HomeUpdate available = new HomeUpdate(state, today);
        check("v2.4.0 · P1".equals(available.current) && "可更新".equals(available.status), "running UI, not target");
        check("ui:2.4.0-p2:2026-12-25".equals(available.key) && available.shouldPrompt("", ""), "existing skip key");
        check(!available.shouldPrompt(available.key, "") && !available.shouldPrompt("", available.key), "once and skip today");
        check(new HomeUpdate(state, today.plusDays(1)).shouldPrompt(available.key, available.key), "next day");
        for (String phase : new String[]{"checking", "downloading"}) {
            HomeUpdate running = new HomeUpdate(state.put("status", phase), today);
            check(!running.shouldPrompt("", ""), phase);
            String seen = available.seenKey(running.seenKey("", true), false);
            check(!available.shouldPrompt(seen, ""), "closing during " + phase + " does not prompt twice");
            check(available.shouldPrompt(available.seenKey(running.seenKey("", false), false), ""), "silent check still prompts");
        }
        state.put("availableUi", JSONObject.NULL).put("stagedUiVersion", "2.4.0-p2").put("status", "ready-to-restart");
        HomeUpdate ready = new HomeUpdate(state, today);
        check(ready.current.equals(available.current) && "待应用".equals(ready.status)
            && !ready.shouldPrompt("", available.key), "staging does not reset skip");
        state.put("activeKind", "pending").put("uiVersion", "2.4.0-p2").put("status", "idle");
        check(!new HomeUpdate(state, today).shouldPrompt("", ""), "no restart while running pending");
        state.put("nativeUpdate", new JSONObject().put("version", "2.5.0"));
        check(new HomeUpdate(state, today).shouldPrompt("", available.key), "different release");
        JSONObject task = new JSONObject().put("version", "2.4.8").put("status", "verifying");
        state.put("nativeTransfer", task);
        check(!new HomeUpdate(state, today).shouldPrompt("", ""), "no interruption during verification");
        task.put("status", "ready").put("stagedFileName", "update.apk");
        HomeUpdate apk = new HomeUpdate(state, today);
        check("待安装".equals(apk.status) && "apk:2.4.8:2026-12-25".equals(apk.key), "transfer keeps its target");

        String home = GuideWebView.homeUrl();
        check(home.contains("nativeUpdates=1") && home.contains("homePanel=1") && home.contains("no-splash=1")
            && !home.contains("overlay=") && !home.contains("open="), "home bridge URL");
        check(!GuideWebView.entryUrl(true, false, "", true).contains("homePanel"), "no home in drawer");
        // Android SDK stub 不能启动 Activity。对真实入口及其重建路径另做静态隔离检查。
        String source = new String(Files.readAllBytes(Paths.get("android/src/com/prts/stronghold/mobile/MainActivity.java")),
            StandardCharsets.UTF_8);
        String panel = source.substring(source.indexOf("private void renderUpdate("), source.indexOf("private void showGuide("));
        check(!panel.contains("showGuide(") && !panel.contains("stopActive(") && !panel.contains("stopService(")
            && !panel.contains("AlertDialog") && panel.contains("GuideWebView.createHome(this)"), "home never stops services");
        check(!source.contains("showGuide(\"update\")") && !source.contains("showGuide(\"activity\")")
            && !source.contains("showGuide(\"announcement\")"), "no home shortcut through guide");
        check(source.contains("R.bool.show_home_icon") && source.contains("homeScroll.setClickable(true)"),
            "home icon config and touch guard");
        String web = new String(Files.readAllBytes(Paths.get("android/src/com/prts/stronghold/mobile/GuideWebView.java")),
            StandardCharsets.UTF_8);
        check(web.contains("home.appliedHomeSlot.equals(updates.currentSlot())"),
            "home applied slot crash rollback");
        System.out.println("PASS HomeUpdateTest");
    }
}
