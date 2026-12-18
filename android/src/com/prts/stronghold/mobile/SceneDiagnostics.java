package com.prts.stronghold.mobile;

import android.content.Context;
import android.os.SystemClock;
import java.nio.ByteBuffer;
import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Local-only, fixed-size telemetry. Never retain MediaProjection buffers or text. */
final class SceneDiagnostics {
    private static final ArrayDeque<Integer> events = new ArrayDeque<>();
    private static final ArrayDeque<JSONObject> windows = new ArrayDeque<>();
    private static final ArrayDeque<Map<String, Object>> leftChanges = new ArrayDeque<>();
    private static long leftStart;
    private static long generation = -1, sampledAt;
    private static String lightMap = "";

    static synchronized void window(String pkg, String name, boolean full, int result) {
        try {
            JSONObject row = new JSONObject().put("pkg", pkg).put("class", name).put("full", full)
                    .put("result", result == OverlayOcclusion.GAME ? "GAME" : result == OverlayOcclusion.OTHER ? "OTHER"
                            : result == OverlayOcclusion.COVERED ? "COVERED" : "UNKNOWN");
            if (windows.size() == 6) windows.removeFirst();
            windows.addLast(row);
        } catch (org.json.JSONException ignored) {}
    }

    static synchronized JSONArray recentWindows() { return new JSONArray(windows); }

    static synchronized void leftWindow(long now, OverlayService.LeftDecision reason, String phase, int round,
            int seats, boolean attached, boolean visible, float alpha, RuntimeException failure) {
        Map<String, Object> last = leftChanges.peekLast();
        int opacity = Math.round(alpha * 100);
        String error = failure == null ? "" : failure.getClass().getSimpleName();
        if (last != null && reason.name().equals(last.get("reason")) && phase.equals(last.get("phase"))
                && round == (int) last.get("round") && seats == (int) last.get("seats")
                && attached == (boolean) last.get("attached") && visible == (boolean) last.get("visible")
                && opacity == (int) last.get("alpha") && error.equals(last.get("error"))) return;
        if (last == null) leftStart = now;
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("ms", now - leftStart);
        row.put("reason", reason.name());
        row.put("phase", phase);
        row.put("round", round);
        row.put("seats", seats);
        row.put("attached", attached);
        row.put("visible", visible);
        row.put("alpha", opacity);
        row.put("error", error);
        if (leftChanges.size() == 16) leftChanges.removeFirst();
        leftChanges.addLast(row);
    }

    static synchronized JSONArray recentLeft() { return new JSONArray(leftChanges); }

    static synchronized void observe(long session, boolean detail, boolean left, boolean shop,
            boolean teamData, boolean shopData) {
        if (session != generation) {
            generation = session;
            events.clear();
            lightMap = "";
        }
        int mask = 32 | (detail ? 16 : 0) | (left ? 8 : 0) | (shop ? 4 : 0)
                | (teamData ? 2 : 0) | (shopData ? 1 : 0);
        if (events.isEmpty() || events.peekLast() != mask) {
            if (events.size() >= 16) events.removeFirst();
            events.addLast(mask);
        }
    }

    static synchronized void sample(long session, long now, ByteBuffer pixels, int w, int h,
            int rowStride, int pixelStride, boolean valid) {
        if (session != generation) {
            generation = session;
            events.clear();
            lightMap = "";
        }
        if (!valid) { lightMap = ""; return; }
        if (!lightMap.isEmpty() && now - sampledAt < 700) return;
        if (pixels == null || w < 192 || h < 96 || pixelStride < 3 || rowStride < (long) w * pixelStride
                || (long)(h-1)*rowStride + (long)(w-1)*pixelStride + 3 > pixels.limit()) return;
        StringBuilder map = new StringBuilder(288);
        for (int y=0; y<12; y++) for (int x=0; x<24; x++) {
            int sum = 0;
            for (int j=0; j<8; j++) for (int i=0; i<8; i++) {
                int offset = ((8*y+j)*h/96)*rowStride + ((8*x+i)*w/192)*pixelStride;
                sum += (pixels.get(offset)&255) + (pixels.get(offset+1)&255) + (pixels.get(offset+2)&255);
            }
            map.append(Character.forDigit(sum / (64*3*16), 16));
        }
        lightMap = map.toString();
        sampledAt = now;
    }

    static String export(Context context) {
        int w = OverlayService.getFullScreenWidth(), h = OverlayService.getFullScreenHeight();
        long session = OverlayService.currentFitGeneration();
        boolean active = CovenantScanService.hasActiveProjection();
        try {
            JSONObject out = new JSONObject().put("width", w).put("height", h)
                    .put("windows", recentWindows())
                    .put("leftChanges", recentLeft())
                    .put("captureHealth", CovenantScanService.captureHealth())
                    .put("density", context.getResources().getDisplayMetrics().densityDpi)
                    .put("left", OverlayService.captureCutout(w, false)).put("right", OverlayService.captureCutout(w, true));
            synchronized (SceneDiagnostics.class) {
                if (active && generation == session) {
                    JSONArray rows = new JSONArray();
                    for (int n : events) {
                        JSONArray row = new JSONArray();
                        for (int i=5; i>=0; i--) row.put((n >> i) & 1);
                        rows.put(row);
                    }
                    out.put("events", rows);
                    if (SystemClock.elapsedRealtime() - sampledAt < 1800) out.put("lightMap", lightMap);
                }
            }
            return out.toString();
        } catch (Exception ignored) { return "{}"; }
    }
}
