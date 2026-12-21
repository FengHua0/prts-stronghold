export const HOT_UPDATE_POLL_MS = 30 * 60_000;
export const DESKTOP_RECHECK_MS = 3500;
const SILENT_CHECK_COOLDOWN_MS = 15 * 60_000;

export function silentCheckDue(now: number, lastAttempt: number, lastCheckedAt?: string | null): boolean {
  if (now - lastAttempt < SILENT_CHECK_COOLDOWN_MS) return false;
  const checked = lastCheckedAt ? Date.parse(lastCheckedAt) : NaN;
  return !Number.isFinite(checked) || now - checked >= SILENT_CHECK_COOLDOWN_MS;
}

export function checkMobileUpdate(
  bridge: { check(): void; checkWithMode?(manual: boolean): void },
  manual: boolean,
): void {
  // 旧 WebView 只暴露无参方法，不能靠传入多余参数切换模式。
  if (typeof bridge.checkWithMode === 'function') bridge.checkWithMode(manual);
  else bridge.check();
}
