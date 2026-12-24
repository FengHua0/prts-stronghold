package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import org.json.JSONObject;
import java.util.UUID;

final class RoundScanState {
    private static String id = "", status = "idle", message = "尚未开启回合自动同步", preview = "";
    // 授权请求每次换 id，前端进度沿用同一轮同步的身份，避免跳回合时绕过确认。
    private static String progressId = "";
    private static double[] region;
    private static int round, sequence, regionWidth, regionHeight;
    private static boolean reconfirm;
    private static long generation, observedCaptureVersion;
    private RoundScanState() {}

    static synchronized String begin() {
        progressId = id = UUID.randomUUID().toString(); region = null; preview = ""; round = 0; sequence = 0; generation++;
        set("permission", "请允许本次屏幕共享，然后框选游戏回合数字"); return id;
    }
    static synchronized boolean matches(String token) { return !id.isEmpty() && id.equals(token); }
    static synchronized String currentId() { return id; }
    static synchronized boolean is(String value) { return status.equals(value); }
    static synchronized void set(String value, String detail) { status = value; message = detail; }
    static synchronized String preview() { return preview; }
    static synchronized void calibrate(String image, int width, int height) {
        preview = image; region = null; generation++;
        regionWidth = width; regionHeight = height;
        set("calibrating", "拖动框选只含回合数字的小区域");
    }
    static synchronized boolean select(double left, double top, double right, double bottom) {
        if (!is("calibrating") || !Double.isFinite(left + top + right + bottom) || left < 0 || top < 0 || right > 1 || bottom > 1 || right - left < .008 || bottom - top < .008) return false;
        region = new double[]{ left, top, right, bottom }; preview = ""; round = 0; reconfirm = false; generation++;
        set("scanning", "收起助手后自动跟进回合；连续三次一致才更新"); return true;
    }
    static synchronized double[] region() { return region == null ? null : region.clone(); }
    static synchronized long generation() { return generation; }
    static synchronized int confirmedRound(long captureVersion) {
        return is("scanning") && !reconfirm && observedCaptureVersion == captureVersion ? round : 0;
    }
    static synchronized boolean observe(int value, long expectedGeneration) {
        if (!is("scanning") || generation != expectedGeneration || value < 1 || value > 15 || (!reconfirm && round == value)) return false;
        reconfirm = false;
        observedCaptureVersion = BattleCaptureState.getStateVersion();
        round = value; sequence++; message = "已确认游戏 R" + value + "；展开攻略查看";
        return true;
    }
    static synchronized boolean pause(String token, String detail) {
        if (!matches(token) || !is("scanning")) return false;
        generation++;
        set("paused", detail);
        return true;
    }
    static synchronized String requestResume() {
        if (!is("paused") || region == null) return null;
        id = UUID.randomUUID().toString();
        generation++;
        set("permission", "请重新允许屏幕共享，继续使用已框选的回合区域");
        return id;
    }
    static synchronized void permissionFailed(String detail) {
        if (is("permission") && region != null) {
            generation++;
            set("paused", detail + "；已保留框选区域，可重试");
        } else stop(detail);
    }
    static synchronized boolean projectionReady(int width, int height) {
        generation++;
        if (region != null && width == regionWidth && height == regionHeight) {
            reconfirm = true;
            set("scanning", "已沿用框选区域，正在重新确认当前回合");
            return true;
        }
        set("capturing", region == null ? "正在截取游戏画面用于框选回合数字…" : "屏幕尺寸已改变，请重新框选回合数字");
        return false;
    }
    static synchronized void stop(String detail) { generation++; preview = ""; region = null; set("stopped", detail); }
    static synchronized void reset() { stop("尚未开启回合自动同步"); progressId = id = ""; round = 0; sequence = 0; status = "idle"; }
    static synchronized String json() {
        int confirmed = reconfirm && is("scanning") ? 0 : round;
        try { return new JSONObject().put("id", progressId).put("status", status).put("message", message).put("round", confirmed).put("sequence", sequence).toString(); }
        catch (org.json.JSONException error) { return "{}"; }
    }
}
