// 青逝痕 Tenkinoko 制作
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_STARTUP_LOG_BYTES = 32 * 1024;
const NO_SANDBOX_RELAUNCH_FLAGS = [
  '--prts-no-sandbox',
  '--no-sandbox',
  '--disable-gpu-sandbox',
];
const SAFE_GPU_RELAUNCH_FLAGS = [
  '--prts-safe-gpu',
  '--disable-gpu',
  '--disable-gpu-sandbox',
  '--no-sandbox',
];
const ALLOWED_DETAIL_KEYS = new Set([
  'type',
  'reason',
  'exitCode',
  'errorCode',
  'errorDescription',
  'name',
  'message',
  'code',
  'stack',
  'mainWindowShown',
  'rendererRecoverCount',
]);

const STARTUP_PREFS_FILENAME = 'startup-prefs.json';
const RENDER_MODES = ['default', 'srgb', 'compat'];

function readRenderMode(prefs = {}) {
  return RENDER_MODES.includes(prefs.renderMode) ? prefs.renderMode : 'default';
}

function readStartupPrefs(userDataDir) {
  if (!userDataDir || typeof userDataDir !== 'string') return {};
  try {
    const prefsPath = path.join(userDataDir, STARTUP_PREFS_FILENAME);
    if (!fs.existsSync(prefsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeStartupPrefs(userDataDir, prefs) {
  if (!userDataDir || typeof userDataDir !== 'string') return false;
  const file = path.join(userDataDir, STARTUP_PREFS_FILENAME);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const payload = {
      ...(prefs?.renderMode !== undefined ? { renderMode: readRenderMode(prefs) } : {}),
      preferSafeGpu: Boolean(prefs?.preferSafeGpu),
      ...(prefs && Object.prototype.hasOwnProperty.call(prefs, 'preferNoSandbox')
        ? { preferNoSandbox: Boolean(prefs.preferNoSandbox) }
        : {}),
      reason: typeof prefs?.reason === 'string' ? prefs.reason : '',
      updatedAt: typeof prefs?.updatedAt === 'string' && prefs.updatedAt ? prefs.updatedAt : new Date().toISOString(),
    };
    // 切档写失败时仍须保留原有的启动救援偏好。
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { flush: true });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return false;
  }
}

function isNoSandboxMode({ argv = process.argv, commandLine, startupPrefs } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes('--prts-no-sandbox') || args.includes('--no-sandbox') || Boolean(startupPrefs?.preferNoSandbox)) {
    return true;
  }
  try {
    return Boolean(commandLine && typeof commandLine.hasSwitch === 'function' && commandLine.hasSwitch('no-sandbox'));
  } catch {
    return false;
  }
}

function isSafeGpuMode({ argv = process.argv, commandLine, startupPrefs } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes('--prts-normal-gpu')) {
    return false;
  }
  if (args.includes('--prts-safe-gpu') || args.includes('--disable-gpu') || Boolean(startupPrefs?.preferSafeGpu)) {
    return true;
  }
  try {
    return Boolean(commandLine && typeof commandLine.hasSwitch === 'function' && commandLine.hasSwitch('disable-gpu'));
  } catch {
    return false;
  }
}

function applyStartupGpuWorkarounds({ app, platform = process.platform, argv = process.argv, startupPrefs } = {}) {
  const commandLine = app?.commandLine;
  const safeGpuMode = isSafeGpuMode({ argv, commandLine, startupPrefs });
  const noSandboxMode = safeGpuMode || isNoSandboxMode({ argv, commandLine, startupPrefs });
  if (platform === 'win32') {
    const renderMode = readRenderMode(startupPrefs);
    if (!safeGpuMode && renderMode !== 'default') {
      commandLine.appendSwitch('force-color-profile', 'srgb');
      // Electron 45 在透明窗禁用 DirectComposition 时可触发 GPU 进程崩溃。
      if (renderMode === 'compat') commandLine.appendSwitch('disable-gpu-compositing');
    }
    try {
      commandLine?.appendSwitch?.('disable-gpu-sandbox');
    } catch {
      // ignore switch registration failures before ready
    }
  }
  if (safeGpuMode) {
    try {
      app?.disableHardwareAcceleration?.();
    } catch {
      // ignore if called outside full Electron runtime
    }
    for (const flag of ['disable-gpu', 'disable-gpu-sandbox', 'no-sandbox']) {
      try {
        commandLine?.appendSwitch?.(flag);
      } catch {
        // ignore switch registration failures
      }
    }
  } else if (noSandboxMode) {
    for (const flag of ['disable-gpu-sandbox', 'no-sandbox']) {
      try {
        commandLine?.appendSwitch?.(flag);
      } catch {
        // ignore switch registration failures
      }
    }
  }
  return safeGpuMode;
}

function installRenderModeIpc({
  app, ipcMain, dialog, mainWindow, isTrustedMainSender, userDataDir, startupPrefs,
  reportStore, storageManager, hotUpdate, isQuitting, argv = process.argv,
}) {
  let switching = false;
  function blockedReason() {
    if (storageManager.isMigrating() || reportStore.hasPendingDirectoryTasks()) {
      return '正在处理战报或迁移目录，请稍后重试。';
    }
    if (hotUpdate.isDownloadActive() || hotUpdate.getPublicState().stagedUiVersion) {
      return '请先完成更新，再切换渲染模式。';
    }
    return '';
  }

  async function flushRenderer(sender) {
    const id = randomUUID();
    const { promise, resolve } = Promise.withResolvers();
    const onFlushed = (event, requestId, saved) => {
      if (requestId === id && isTrustedMainSender(event)) resolve(saved === true);
    };
    // 窗口重载或旧界面未响应时，不能默认尾帧已落盘。
    const timer = setTimeout(() => resolve(false), 15000);
    ipcMain.on('render-mode-flushed', onFlushed);
    try {
      sender.send('render-mode-flush', id);
      return await promise;
    } finally {
      clearTimeout(timer);
      ipcMain.removeListener('render-mode-flushed', onFlushed);
    }
  }

  ipcMain.handle('render-mode-restart', async (event, mode) => {
    if (!isTrustedMainSender(event) || !RENDER_MODES.includes(mode)) throw new Error('Forbidden');
    if (switching || isQuitting() || mode === readRenderMode(startupPrefs)) return '';
    const blocked = blockedReason();
    if (blocked) return blocked;
    switching = true;
    try {
      const label = { default: '默认', srgb: 'sRGB', compat: '兼容（sRGB，软件合成）' }[mode];
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question', message: `切换到「${label}」并重启终端？`,
        detail: '重启会暂时中断对局记录和悬浮窗。请先保存未完成的编辑。',
        buttons: ['取消', '切换并重启'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1 || isQuitting() || !isTrustedMainSender(event)) return '';
      const saved = await flushRenderer(event.sender) && await reportStore.flush();
      if (!saved) return '战报保存失败，已取消重启。请检查磁盘空间和目录权限。';
      // 确认弹窗或刷盘期间，迁移和热更可能已开始。
      if (isQuitting() || !isTrustedMainSender(event)) return '';
      const busy = blockedReason();
      if (busy) return busy;
      if (!writeStartupPrefs(userDataDir, { ...startupPrefs, renderMode: mode })) {
        return '无法保存渲染模式，请检查数据目录权限。';
      }
      const args = argv.slice(1).filter(arg =>
        !/^--(?:prts-normal-gpu|prts-render-mode|force-color-profile|disable-gpu-compositing)(?:=|$)/.test(arg));
      app.relaunch({ args });
      app.quit();
      return '';
    } finally {
      switching = false;
    }
  });
}

function buildNoSandboxRelaunchArgs(argv = process.argv) {
  const stripSet = new Set(['--prts-normal-gpu', '--prts-safe-gpu', '--disable-gpu']);
  const baseArgs = Array.isArray(argv)
    ? argv.slice(1).filter((arg) => typeof arg === 'string' && !stripSet.has(arg))
    : [];
  const merged = [...baseArgs];
  for (const flag of NO_SANDBOX_RELAUNCH_FLAGS) {
    if (!merged.includes(flag)) merged.push(flag);
  }
  return merged;
}

function buildSafeGpuRelaunchArgs(argv = process.argv) {
  const stripSet = new Set(['--prts-normal-gpu', '--prts-no-sandbox']);
  const baseArgs = Array.isArray(argv)
    ? argv.slice(1).filter((arg) => typeof arg === 'string' && !stripSet.has(arg))
    : [];
  const merged = [...baseArgs];
  for (const flag of SAFE_GPU_RELAUNCH_FLAGS) {
    if (!merged.includes(flag)) merged.push(flag);
  }
  return merged;
}

const SAFE_GPU_FLAG_SET = new Set(SAFE_GPU_RELAUNCH_FLAGS);

function buildNormalGpuRelaunchArgs(argv = process.argv, { keepNoSandbox = false } = {}) {
  const baseArgs = Array.isArray(argv)
    ? argv.slice(1).filter((arg) => typeof arg === 'string' && !SAFE_GPU_FLAG_SET.has(arg) && arg !== '--prts-no-sandbox')
    : [];
  const merged = [...baseArgs];
  if (!merged.includes('--prts-normal-gpu')) {
    merged.push('--prts-normal-gpu');
  }
  if (keepNoSandbox) {
    for (const flag of NO_SANDBOX_RELAUNCH_FLAGS) {
      if (!merged.includes(flag)) merged.push(flag);
    }
  }
  return merged;
}

function shouldRelaunchForChildProcessGone(
  details,
  { mainWindowShown = false, safeGpuMode = false, hasRelaunched = false, isQuitting = false } = {},
) {
  if (isQuitting || safeGpuMode || hasRelaunched) return false;
  if (details?.type !== 'GPU') return false;
  return !mainWindowShown || details?.reason !== 'clean-exit';
}

function resolveRenderProcessGoneAction(
  details,
  {
    mainWindowShown = false,
    safeGpuMode = false,
    noSandboxMode = false,
    hasRelaunched = false,
    isQuitting = false,
    rendererRecoverCount = 0,
  } = {},
) {
  if (isQuitting || safeGpuMode || hasRelaunched || !details || details.reason === 'clean-exit') {
    return 'none';
  }
  if (details.reason === 'launch-failed' && !noSandboxMode) {
    return 'relaunch-no-sandbox';
  }
  if (!mainWindowShown || details.reason === 'launch-failed' || rendererRecoverCount >= 1) {
    return 'relaunch-safe-gpu';
  }
  return 'none';
}

function shouldRelaunchForRenderProcessGone(details, options = {}) {
  return resolveRenderProcessGoneAction(details, options) !== 'none';
}

function truncateString(value, maxLen) {
  const str = String(value ?? '');
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
}

function formatErrorForLog(err) {
  if (err && typeof err === 'object') {
    const out = {};
    if (typeof err.name === 'string' && err.name) out.name = truncateString(err.name, 80);
    if (typeof err.code === 'string' || typeof err.code === 'number') out.code = truncateString(err.code, 64);
    if (err.message !== undefined) out.message = truncateString(err.message, 500);
    if (typeof err.stack === 'string' && err.stack) out.stack = truncateString(err.stack, 2000);
    if (Object.keys(out).length > 0) return out;
  }
  try {
    return { message: truncateString(err, 500) };
  } catch {
    return { message: 'Unknown error' };
  }
}

function sanitizeLogDetails(details) {
  if (details == null) return {};
  if (details instanceof Error) return formatErrorForLog(details);
  if (typeof details !== 'object') return { message: truncateString(details, 500) };
  if (typeof details.stack === 'string' || (typeof details.message === 'string' && details.type === undefined && details.reason === undefined)) {
    return formatErrorForLog(details);
  }
  const clean = {};
  for (const key of ALLOWED_DETAIL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(details, key)) continue;
    const val = details[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'number' || typeof val === 'boolean') {
      clean[key] = val;
    } else if (typeof val === 'string') {
      clean[key] = truncateString(val, key === 'stack' ? 2000 : 500);
    } else {
      try {
        clean[key] = truncateString(String(val), 500);
      } catch {
        // skip unstringifiable field
      }
    }
  }
  return clean;
}

function appendStartupLog(logPath, entry, maxBytes = MAX_STARTUP_LOG_BYTES) {
  if (!logPath) return false;
  const limit = Number.isFinite(maxBytes) && maxBytes >= 512 ? Math.floor(maxBytes) : MAX_STARTUP_LOG_BYTES;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    let line = `${JSON.stringify(entry)}\n`;
    let newBuf = Buffer.from(line, 'utf8');
    if (newBuf.length > limit) {
      const compactEntry = {
        ts: entry?.ts || new Date().toISOString(),
        event: entry?.event || 'unknown',
        product: entry?.product || 'unknown',
        version: entry?.version || 'unknown',
        safeGpu: Boolean(entry?.safeGpu),
        message: truncateString(entry?.message || entry?.errorDescription || 'log entry truncated', 200),
      };
      line = `${JSON.stringify(compactEntry)}\n`;
      newBuf = Buffer.from(line, 'utf8');
      if (newBuf.length > limit) {
        newBuf = Buffer.from(`${line.slice(0, Math.max(1, Math.floor(limit / 4)))}\n`, 'utf8');
      }
    }

    let existingSize = 0;
    try {
      if (fs.existsSync(logPath)) {
        existingSize = fs.statSync(logPath).size;
      }
    } catch {
      existingSize = 0;
    }

    if (existingSize + newBuf.length <= limit) {
      fs.appendFileSync(logPath, newBuf);
      return true;
    }

    let prevBuf = Buffer.alloc(0);
    if (existingSize > 0) {
      const readLen = Math.min(existingSize, limit);
      const fd = fs.openSync(logPath, 'r');
      try {
        const buf = Buffer.allocUnsafe(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, existingSize - readLen);
        prevBuf = buf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    }

    const combined = Buffer.concat([prevBuf, newBuf]);
    let finalBuf = combined;
    if (combined.length > limit) {
      const cutFrom = combined.length - limit;
      const nl = combined.indexOf(0x0a, Math.max(0, cutFrom - 1));
      if (nl !== -1 && nl + 1 < combined.length && combined.length - (nl + 1) <= limit) {
        finalBuf = combined.subarray(nl + 1);
      } else {
        finalBuf = newBuf;
      }
    }
    fs.writeFileSync(logPath, finalBuf);
    return true;
  } catch {
    return false;
  }
}

function safeGetVersion(app) {
  try {
    if (app && typeof app.getVersion === 'function') {
      return app.getVersion() || 'unknown';
    }
  } catch {
    // ignore version lookup failures
  }
  return 'unknown';
}

function createStartupLogger({ app, product, safeGpuMode = false, noSandboxMode = false, maxBytes = MAX_STARTUP_LOG_BYTES } = {}) {
  const resolveLogPath = () => {
    try {
      const userData = app?.getPath?.('userData');
      return userData ? path.join(userData, 'startup.log') : null;
    } catch {
      return null;
    }
  };

  return function logStartup(event, details) {
    try {
      const logPath = resolveLogPath();
      if (!logPath) return false;
      const extra = sanitizeLogDetails(details);
      const entry = {
        ts: new Date().toISOString(),
        event: truncateString(event || 'unknown', 64),
        product: product?.id || 'unknown',
        version: safeGetVersion(app),
        electron: process.versions?.electron || 'unknown',
        chromium: process.versions?.chrome || 'unknown',
        safeGpu: Boolean(safeGpuMode),
        noSandbox: Boolean(noSandboxMode),
        ...extra,
      };
      return appendStartupLog(logPath, entry, maxBytes);
    } catch {
      return false;
    }
  };
}

module.exports = {
  MAX_STARTUP_LOG_BYTES,
  NO_SANDBOX_RELAUNCH_FLAGS,
  SAFE_GPU_RELAUNCH_FLAGS,
  readStartupPrefs,
  readRenderMode,
  installRenderModeIpc,
  writeStartupPrefs,
  isNoSandboxMode,
  isSafeGpuMode,
  applyStartupGpuWorkarounds,
  buildNoSandboxRelaunchArgs,
  buildSafeGpuRelaunchArgs,
  buildNormalGpuRelaunchArgs,
  shouldRelaunchForChildProcessGone,
  resolveRenderProcessGoneAction,
  shouldRelaunchForRenderProcessGone,
  formatErrorForLog,
  sanitizeLogDetails,
  appendStartupLog,
  createStartupLogger,
};
