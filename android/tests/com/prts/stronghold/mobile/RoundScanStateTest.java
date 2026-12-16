package com.prts.stronghold.mobile;

public final class RoundScanStateTest {
    private static int checks;
    private static void check(boolean value) { checks++; if (!value) throw new AssertionError("check " + checks); }
    public static void main(String[] args) {
        RoundScanState.reset(); String first = RoundScanState.begin();
        check(RoundScanState.matches(first)); check(RoundScanState.is("permission"));
        check(!RoundScanState.projectionReady(2400, 1080));
        RoundScanState.calibrate("memory-only", 2400, 1080); check(RoundScanState.is("calibrating"));
        check(!RoundScanState.select(-1, 0, .2, .2)); check(!RoundScanState.select(0, 0, Double.NaN, .2));
        check(!RoundScanState.select(0, 0, 0, .2)); check(RoundScanState.select(.1, .1, .2, .2));
        check(RoundScanState.preview().isEmpty()); check(RoundScanState.is("scanning"));
        long before = RoundScanState.generation();
        check(RoundScanState.observe(6, before));
        int[] releases = {0};
        Runnable release = () -> {
            check(RoundScanState.is("paused") && !RoundScanState.observe(7, before));
            releases[0]++;
        };
        CovenantScanService.pauseRound("stale", "stale", release);
        check(releases[0] == 0 && RoundScanState.is("scanning"));
        CovenantScanService.pauseRound(first, "pause", release);
        CovenantScanService.pauseRound(first, "pause", release);
        check(releases[0] == 1);
        check(RoundScanState.is("paused")); check(RoundScanState.generation() != before);
        check(new org.json.JSONObject(RoundScanState.json()).getInt("round") == 6);
        double[] selected = RoundScanState.region();
        String denied = RoundScanState.requestResume();
        check(!first.equals(denied) && !CovenantScanService.pendingScan("round", first));
        check(CovenantScanService.pendingScan("round", denied) && RoundScanState.requestResume() == null);
        RoundScanState.permissionFailed("cancel");
        check(RoundScanState.is("paused") && java.util.Arrays.equals(selected, RoundScanState.region()));
        String retry = RoundScanState.requestResume();
        check(!denied.equals(retry) && !CovenantScanService.pendingScan("round", denied));
        check(RoundScanState.projectionReady(2400, 1080));
        check(RoundScanState.is("scanning") && java.util.Arrays.equals(selected, RoundScanState.region()));
        org.json.JSONObject resumed = new org.json.JSONObject(RoundScanState.json());
        check(first.equals(resumed.getString("id")) && resumed.getInt("sequence") == 1 && resumed.getInt("round") == 0);
        check(!RoundScanState.observe(9, before) && RoundScanState.observe(6, RoundScanState.generation()));
        check(new org.json.JSONObject(RoundScanState.json()).getInt("sequence") == 2);
        check(!RoundScanState.observe(6, RoundScanState.generation()));
        CovenantScanService.pauseRound(retry, "pause", release);
        check(releases[0] == 2 && RoundScanState.requestResume() != null);
        check(!RoundScanState.projectionReady(1080, 2400) && RoundScanState.is("capturing"));
        RoundScanState.stop("stop"); check(RoundScanState.region() == null); check(RoundScanState.preview().isEmpty());
        RoundScanState.reset(); check(!RoundScanState.matches(first));
        check(!RoundScanState.begin().equals(first));
        System.out.println("RoundScanState: " + checks + " checks passed");
    }
}
