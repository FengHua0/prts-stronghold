// 青逝痕 Tenkinoko 制作
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { windowsWorkerLaunch } = require('./windows-runtime.cjs');
const {
  NPCAP_180_URL, NPCAP_DOWNLOAD_PAGE, hasNpcap, isWindows10OrOlder,
  runNpcapInstaller, runLocalNpcapInstaller, validateLocalNpcapInstaller,
} = require('./npcap-installer.cjs');

const WORKER_STATUSES = new Set(['waiting', 'connecting', 'listening', 'permission', 'unavailable', 'incompatible']);
const CLIENT_SOURCES = new Set(['none', 'pc', 'mumu', 'ldplayer']);
const CLIENT_SOURCE_LABELS = { mumu: 'MuMu 模拟器', ldplayer: '雷电模拟器', pc: 'PC 原生端', none: '未检测到' };
const MAX_REPORT = 8 * 1024 * 1024;
const DEFAULT_TELEMETRY_COALESCE_MS = 500;
const DIAGNOSTICS = /^PRTS_REPORT_DIAG(?: [0-9]{1,12}){8}$/;
const DETAILS = /^PRTS_REPORT_DETAIL(?: [0-9]{1,12}){10}$/;
const BOSS_DETAILS = /^PRTS_REPORT_BOSS(?: [0-9]{1,12}){6,7}$/;
const UNKNOWN_DETAILS = /^PRTS_REPORT_UNKNOWN(?: [01] [0-9]{1,5} [0-9]{1,12}){0,12}$/;
const BOND_DETAILS = /^PRTS_REPORT_BONDS(?: [1-4]:[0-9a-fA-F]{14}(?:,[0-9a-fA-F]{14}){0,25}){1,4}$/;

function parseSourceMessage(message, screenApi) {
  if (!message || message.kind !== 'source' || !CLIENT_SOURCES.has(message.client)) {
    return null;
  }
  const clientSource = message.client;
  if ((clientSource !== 'mumu' && clientSource !== 'ldplayer') || !message.mumuWindow || typeof message.mumuWindow !== 'object') {
    return { clientSource, mumuWindow: null };
  }
  const raw = message.mumuWindow;
  if (
    !Number.isFinite(raw.x)
    || !Number.isFinite(raw.y)
    || !Number.isFinite(raw.width)
    || !Number.isFinite(raw.height)
    || raw.width <= 0
    || raw.height <= 0
  ) {
    return { clientSource, mumuWindow: null };
  }
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 120) : '';
  let rect = {
    x: Math.round(raw.x),
    y: Math.round(raw.y),
    width: Math.round(raw.width),
    height: Math.round(raw.height),
  };
  let dipScreen = screenApi;
  if (dipScreen === undefined) {
    try {
      dipScreen = require('electron')?.screen;
    } catch {
      dipScreen = undefined;
    }
  }
  if (typeof dipScreen?.screenToDipRect === 'function') {
    try {
      const converted = dipScreen.screenToDipRect(null, rect);
      if (
        converted
        && Number.isFinite(converted.x)
        && Number.isFinite(converted.y)
        && Number.isFinite(converted.width)
        && Number.isFinite(converted.height)
        && converted.width > 0
        && converted.height > 0
      ) {
        rect = {
          x: Math.round(converted.x),
          y: Math.round(converted.y),
          width: Math.round(converted.width),
          height: Math.round(converted.height),
        };
      }
    } catch {
      // Fallback to raw pixel coordinates outside full Electron runtime.
    }
  }
  return {
    clientSource,
    mumuWindow: title ? { title, ...rect } : rect,
  };
}

function bossSummary(report) {
  const rounds = report?.rounds ?? {};
  const configured = Array.isArray(report?.boss_rounds) && report.boss_rounds.length
    ? report.boss_rounds
    : Object.entries(rounds)
        .filter(([r, row]) => Number(r) >= 14 || row?.phase === 'boss' || row?.boss_ended === true
          || [row?.boss_damage, row?.boss_percent, row?.boss_uplink].some(table => Object.keys(table ?? {}).length > 0)
          || (Array.isArray(row?.boss_official) && row.boss_official.length > 0))
        .map(([r]) => Number(r));
  const list = [...new Set(configured.length ? configured : [14, 15])].sort((a, b) => a - b);
  return list.map(round => {
    const row = rounds[round];
    const damage = [row?.boss_damage, row?.boss_percent, row?.boss_uplink].some(table => Object.keys(table ?? {}).length > 0)
      || (Array.isArray(row?.boss_official) && row.boss_official.length > 0);
    return `R${round} ${damage ? '已入表' : row?.boss_ended === true ? '已结束，伤害未入表'
      : row?.phase === 'boss' ? '见到阶段，伤害未入表' : '无 Boss 记录'}`;
  }).join(' · ');
}

function latestSelfFinish(rounds) {
  const entry = Object.entries(rounds ?? {}).reverse().find(([round, row]) =>
    /^(?:[1-9]|1[0-5])$/.test(round) && Number.isSafeInteger(row?.self_leaks) && row.self_leaks >= 0);
  return entry ? { round: entry[0], row: entry[1], summary: `R${entry[0]} / 漏怪 ${entry[1].self_leaks}` } : undefined;
}

function parseUnknownDetails(line) {
  if (!UNKNOWN_DETAILS.test(line)) return undefined;
  const values = line.split(' ').slice(1).map(Number);
  return Array.from({ length: values.length / 3 }, (_, index) => {
    const [direction, id, count] = values.slice(index * 3, index * 3 + 3);
    return { direction: direction === 0 ? 'down' : 'up', id, count };
  });
}

function parseBondDetails(line) {
  if (!BOND_DETAILS.test(line)) return undefined;
  return line.split(' ').slice(1).map(token => {
    const [seatStr, hexList] = token.split(':');
    return {
      seat: Number(seatStr),
      bonds: hexList.split(',').map(h => h.toLowerCase()),
    };
  });
}

function diagnosticsDialogTitle(product) {
  return product?.reportBrand?.diagnosticsTitle || 'PRTS · 战报诊断';
}

function reportEnded(report) {
  const capture = report?.capture;
  return report?.reportEnded === true || report?.ended === true || capture?.ended === true
    || capture?.reportEnded === true || ['end', 'idle', 'lobby', 'result'].includes(capture?.phase)
    || report?.phase === 'end' || report?.rounds?.[capture?.round]?.phase === 'end'
    || Object.values(report?.rounds ?? {}).at(-1)?.phase === 'end';
}

function buildReportStructuralSignature(report, status) {
  if (!report || typeof report !== 'object') return `null|${status || ''}`;
  const capture = report.capture || {};
  const bc = report.battle_config || {};
  const lineups = report.lineups && typeof report.lineups === 'object' ? report.lineups : {};
  const shopParts = [];
  for (const seat of Object.keys(lineups).sort()) {
    const lu = lineups[seat];
    if (!lu || typeof lu !== 'object') continue;
    const goods = Array.isArray(lu.shop_goods) ? lu.shop_goods : [];
    const pieces = Array.isArray(lu.pieces) ? lu.pieces : [];
    shopParts.push([
      seat,
      lu.shop_level ?? '',
      lu.refresh_seq ?? '',
      lu.gold ?? '',
      lu.piece_count ?? '',
      lu.deployed_count ?? '',
      Array.isArray(lu.deployed) ? lu.deployed.map(u => `${u?.inst_id ?? ''}:${u?.position ?? ''}`).join(',') : '',
      Array.isArray(lu.active_bonds) ? lu.active_bonds.map(b => `${b?.id ?? b?.bond_id ?? b?.name ?? ''}:${b?.count ?? ''}:${b?.level ?? b?.stacks ?? ''}:${b?.active ?? ''}`).join(',') : '',
      goods.map(g => `${g?.slot ?? ''}:${g?.identifier ?? g?.id ?? g?.name ?? ''}:${g?.bought ? 1 : 0}:${(g?.locked || g?.frozen) ? 1 : 0}`).join(','),
      pieces.length,
    ].join(':'));
  }
  const topShopGoods = Array.isArray(report.shop_goods)
    ? report.shop_goods.map(g => `${g?.slot ?? ''}:${g?.identifier ?? g?.id ?? g?.name ?? ''}:${g?.bought ? 1 : 0}`).join(',')
    : '';
  const rounds = report.rounds && typeof report.rounds === 'object' ? report.rounds : {};
  const roundParts = Object.keys(rounds).sort().map(rk => {
    const row = rounds[rk] || {};
    const selfKills = Array.isArray(row.self_kills_by_operator)
      ? row.self_kills_by_operator.map(k => `${k?.char_id ?? k?.operator_name ?? ''}:${k?.kills ?? 0}`).join(',')
      : '';
    const assistKills = Array.isArray(row.assist_kills_by_operator)
      ? row.assist_kills_by_operator.map(k => `${k?.seat ?? ''}:${k?.char_id ?? k?.name ?? ''}:${k?.kills ?? 0}:${k?.elite_kills ?? 0}`).join(',')
      : '';
    return [
      rk,
      row.phase ?? '',
      row.self_leaks ?? '',
      JSON.stringify(row.leaks || null),
      JSON.stringify(row.uncovered_leaks || null),
      row.assists_status ?? '',
      row.boss_ended ? 1 : 0,
      row.boss_status ?? '',
      Object.keys(row.boss_damage || {}).length,
      Object.keys(row.boss_percent || {}).length,
      Array.isArray(row.boss_official) ? row.boss_official.length : 0,
      selfKills,
      assistKills,
    ].join(':');
  });
  const peaksSummary = Array.isArray(report.self_operator_peaks)
    ? report.self_operator_peaks
        .map(p => `${p?.char_id ?? p?.name ?? ''}:${p?.peak_atk ?? 0}:${p?.peak_atk_speed ?? 0}:${p?.peak_round ?? 0}:${Array.isArray(p?.series) ? p.series.length : 0}`)
        .join(',')
    : '';
  return JSON.stringify([
    status || '',
    capture.match ?? null,
    capture.continuity ?? null,
    capture.round ?? null,
    capture.phase ?? null,
    capture.self ?? null,
    capture.ended ?? null,
    reportEnded(report),
    bc.mode_id ?? null,
    bc.stage_id ?? report.stage_id ?? null,
    bc.bans_confirmed ?? null,
    bc.banned_bonds || null,
    bc.banned_operators || null,
    bc.raw_banned_units || null,
    topShopGoods,
    shopParts,
    roundParts,
    peaksSummary,
    report.hp || null,
    report.eliminated || null,
    report.streaks || null,
    report.shop_levels || null,
    report.player_game_states || null,
    report.player_conn_states || null,
    report.prep_force_end_ts ?? null,
    report.prep_reminders || null,
    Array.isArray(report.bond_stack_curves)
      ? report.bond_stack_curves.map(c => `${c?.bond_id}:${c?.current_base}:${c?.current_temp}:${c?.generators?.length ?? 0}`).join(',')
      : '',
    Array.isArray(report.prep_trace) ? report.prep_trace.length : 0,
    report.prep_trace_truncated ? 1 : 0,
  ]);
}

// One draw session for the shop and the left rail. A roster arriving late,
// a provisional match becoming numbered or a change of mode is not a new game.
function createOverlaySessionTracker() {
  let serial = 0;
  let current = null;
  let staleReport = null;
  return (feed, target) => {
    if (feed.report !== staleReport) staleReport = null;
    if (!feed.report || staleReport || feed.reportEnded || feed.status !== 'listening') {
      current = null;
      return '';
    }
    const capture = feed.report.capture || {};
    const match = Number(capture.match) > 0 ? String(capture.match) : '';
    const continuity = capture.continuity || '';
    const client = feed.clientSource !== 'none' ? feed.clientSource : '';
    const binding = target ? [target.pid, target.hwnd].join('/') : '';
    const different = (a, b) => a && b && a !== b;
    const switched = current && (different(client, current.client) || different(binding, current.binding));
    // Source notifications reuse the last report. A different game window
    // must wait for a fresh worker snapshot before either layer can draw.
    if (switched && current.report === feed.report) {
      staleReport = feed.report;
      current = null;
      return '';
    }
    const changed = !current || switched
      || (continuity && current.continuity ? continuity !== current.continuity
        : feed.reportRun !== current.run || different(match, current.match));
    if (changed) current = { key: 'overlay-' + ++serial };
    current.report = feed.report;
    current.run = feed.reportRun;
    if (match) current.match = match;
    if (continuity) current.continuity = continuity;
    if (client) current.client = client;
    if (binding) current.binding = binding;
    return current.key;
  };
}

function installBattleReports({
  app,
  mainWindow,
  ipcMain,
  product,
  onPublish,
  spawnFn,
  screenApi,
  getActiveUiDir,
  telemetryCoalesceMs = DEFAULT_TELEMETRY_COALESCE_MS,
  hasNpcapFn = hasNpcap,
  runNpcapInstallerFn = runNpcapInstaller,
  runLocalNpcapInstallerFn = runLocalNpcapInstaller,
  chooseLocalNpcapInstallerFn = (window) => require('electron').dialog.showOpenDialog(window, {
    title: '选择本地 Npcap 安装程序（推荐 npcap-1.80.exe）',
    properties: ['openFile'],
    filters: [{ name: 'Npcap 安装程序 (*.exe)', extensions: ['exe'] }],
  }),
  startupTimeoutMs = 25_000,
  restartBaseDelayMs = 1_500,
  maxAutoRestarts = 3,
  healthyResetMs = 20_000,
  backgroundRecoveryMs = 20_000,
}) {
  const spawnWorker = spawnFn || spawn;
  const checkNpcap = typeof hasNpcapFn === 'function' ? hasNpcapFn : hasNpcap;
  const launchNpcapInstaller = typeof runNpcapInstallerFn === 'function' ? runNpcapInstallerFn : runNpcapInstaller;
  // Process/window handles stay on the worker-to-main path. Never attach them
  // to renderer state, archived reports, LAN payloads or diagnostics.
  let windowTarget = null;
  const getOverlaySession = createOverlaySessionTracker();
  let state = {
    status: 'starting',
    report: null,
    reportRun: 0,
    clientSource: 'none',
    mumuWindow: null,
    npcapInstalled: checkNpcap(),
    npcapInstall: { status: 'idle', message: '' },
    failureReason: '',
    autoRestartCount: 0,
    restarting: false,
  };
  let run = 0;
  let worker;
  let startupTimer;
  let restartTimer;
  let recoveryTimer;
  let healthyTimer;
  let telemetryCoalesceTimer = null;
  let pendingCoalescedReport = null;
  let lastReportStructuralSig = '';
  let lastReportPublishedAt = 0;
  let autoRestartCount = 0;
  let backgroundRecoveryAttempts = 0;
  let lastStderrErrors = [];
  let diagnostics;
  let details;
  let bossDetails, unknownDetails, bondDetails, lastBossSummary;
  let traffic;
  let connectionSample;
  let installingNpcap = false;
  let disposed = false;

  function clearTelemetryCoalesce() {
    if (telemetryCoalesceTimer) {
      clearTimeout(telemetryCoalesceTimer);
      telemetryCoalesceTimer = null;
    }
    pendingCoalescedReport = null;
  }

  function flushTelemetryCoalesce() {
    if (telemetryCoalesceTimer) {
      clearTimeout(telemetryCoalesceTimer);
      telemetryCoalesceTimer = null;
    }
    if (!pendingCoalescedReport) return false;
    const item = pendingCoalescedReport;
    pendingCoalescedReport = null;
    if (disposed) return false;
    lastReportStructuralSig = item.sig;
    lastReportPublishedAt = Date.now();
    publish({ report: item.report, reportRun: item.reportRun });
    return true;
  }

  function resolveHotCatalogDir() {
    if (typeof getActiveUiDir !== 'function') return null;
    try {
      const uiDir = getActiveUiDir();
      if (typeof uiDir !== 'string' || !uiDir.trim()) return null;
      const catalogDir = path.join(uiDir, 'catalog');
      if (
        fs.existsSync(path.join(catalogDir, 'stronghold_catalog.json'))
        || fs.existsSync(path.join(catalogDir, 'enemy_power.json'))
      ) {
        return catalogDir;
      }
    } catch {}
    return null;
  }

  let transientTimer;
  let transientStatus;
  function clearTransientStatus() {
    clearTimeout(transientTimer);
    transientTimer = transientStatus = undefined;
  }

  let pendingLeave;
  function cancelLeave() {
    clearTimeout(pendingLeave);
    pendingLeave = undefined;
  }

  function emitReportUpdate(report, childRun, expired = false) {
    const prior = pendingCoalescedReport?.report ?? state.report;
    if (!expired && report === null && prior?.capture?.continuity && !reportEnded(prior)) {
      // A transport close isn't a settlement. Keep the original deadline across repeated nulls.
      if (!pendingLeave) {
        pendingLeave = setTimeout(() => emitReportUpdate(null, childRun, true), 30000);
        pendingLeave.unref?.();
        // Preserve the report for reconnection, but disarm both overlay writers now.
        clearTelemetryCoalesce();
        publish({ report: prior, reportRun: childRun });
      }
      return;
    }
    cancelLeave();
    if (transientStatus) {
      const status = transientStatus;
      clearTransientStatus();
      if (!report) publish({ status });
    }
    if (report) lastBossSummary = bossSummary(report);
    const coalesceWindow = Number.isFinite(telemetryCoalesceMs) && telemetryCoalesceMs > 0 ? telemetryCoalesceMs : 0;
    const effectiveWindow = report?.capture?.phase === 'boss' ? Math.min(coalesceWindow, 100) : coalesceWindow;
    const nextSig = buildReportStructuralSignature(report, state.status);
    const now = Date.now();
    const elapsed = now - lastReportPublishedAt;
    const structuralChanged = report === null
      || state.report === null
      || state.reportEnded !== reportEnded(report)
      || nextSig !== lastReportStructuralSig;

    if (report === null && pendingCoalescedReport) {
      flushTelemetryCoalesce();
    }

    if (effectiveWindow <= 0 || structuralChanged || elapsed >= effectiveWindow) {
      clearTelemetryCoalesce();
      lastReportStructuralSig = nextSig;
      lastReportPublishedAt = now;
      publish({ report, reportRun: childRun });
      return;
    }

    pendingCoalescedReport = { report, reportRun: childRun, sig: nextSig };
    if (!telemetryCoalesceTimer) {
      const waitMs = Math.max(1, effectiveWindow - elapsed);
      telemetryCoalesceTimer = setTimeout(() => {
        telemetryCoalesceTimer = null;
        flushTelemetryCoalesce();
      }, waitMs);
      telemetryCoalesceTimer.unref?.();
    }
  }

  function publish(patch) {
    state = { ...state, ...patch };
    if (state.clientSource === 'none') windowTarget = null;
    // A source/status change during worker restart must not reopen a retained report.
    if ('report' in patch) state.reportEnded = Boolean(pendingLeave) || reportEnded(state.report);
    state.overlaySession = getOverlaySession(state, windowTarget);
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('battle-reports-state', state);
    if (typeof onPublish === 'function') {
      try { onPublish(state, windowTarget); } catch {}
    }
    return state;
  }

  function hotSwitchToNpcap(message = '已检测到 Npcap 驱动。', shouldResume = state.status !== 'paused') {
    const installed = checkNpcap();
    if (!installed) return publish({ npcapInstalled: false });
    stop();
    publish({
      npcapInstalled: true,
      npcapInstall: { status: 'installed', message },
    });
    if (shouldResume) start(false);
    return state;
  }

  const onWindowFocus = () => {
    if (!disposed && !installingNpcap && !state.npcapInstalled && checkNpcap()) {
      hotSwitchToNpcap();
    }
  };
  mainWindow.on('focus', onWindowFocus);

  function stop() {
    clearTransientStatus();
    cancelLeave();
    const previous = worker;
    worker = undefined;
    connectionSample = undefined;
    clearTimeout(startupTimer);
    clearTimeout(restartTimer);
    clearTimeout(recoveryTimer);
    clearTimeout(healthyTimer);
    flushTelemetryCoalesce();
    clearTelemetryCoalesce();
    lastReportStructuralSig = '';
    lastReportPublishedAt = 0;
    if (previous) {
      try { previous.stdin.destroy(); } catch {}
      try { previous.kill(); } catch {}
    }
    if (state.clientSource !== 'none' || state.mumuWindow !== null || state.captureTransport) {
      if (disposed) {
        state = { ...state, clientSource: 'none', mumuWindow: null, captureTransport: undefined, restarting: false };
      } else {
        publish({ clientSource: 'none', mumuWindow: null, captureTransport: undefined, restarting: false });
      }
    }
  }

  function stopAndWait(timeoutMs = 1500) {
    const previous = worker;
    if (!previous || typeof previous.once !== 'function') {
      stop();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        previous.removeListener?.('close', done);
        previous.removeListener?.('exit', done);
        resolve();
      };
      previous.once('close', done);
      previous.once('exit', done);
      timer = setTimeout(done, Math.max(0, timeoutMs));
      if (typeof timer.unref === 'function') timer.unref();
      stop();
    });
  }

  function buildFailureAdvice(errCode, timedOut) {
    if (errCode === 'ENOENT') {
      return '未找到战报采集进程（PRTS-Worker.exe），可能被 Windows Defender / 360 / 火绒误隔离。请将程序目录加入信任区后点击「立即重启采集」；离线攻略功能不受影响。';
    }
    if (errCode === 'EACCES' || errCode === 'EPERM') {
      return '战报采集进程启动被系统权限拦截，请右键「以管理员身份运行」本应用，或检查安全软件拦截记录。';
    }
    if (timedOut) {
      return '系统高负载下采集进程响应超时，已尝试自动恢复仍未就绪；游戏运行不受影响，可点击「立即重启采集」重试。';
    }
    const tail = lastStderrErrors.at(-1);
    return tail
      ? `采集进程异常退出（${tail}）。点击「立即重启采集」可一键恢复，离线攻略仍可正常使用。`
      : '本地战报采集进程意外中断（游戏本体不受影响），点击「立即重启采集」即可恢复。';
  }

  function scheduleBackgroundRecovery() {
    clearTimeout(recoveryTimer);
    if (disposed || worker || state.status === 'paused' || !(backgroundRecoveryMs > 0)) return;
    backgroundRecoveryAttempts += 1;
    const delay = Math.min(60_000, backgroundRecoveryMs * Math.min(3, backgroundRecoveryAttempts));
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (!disposed && !worker && state.status !== 'paused' && state.status !== 'permission') {
        autoRestartCount = 0;
        start(true);
      }
    }, delay);
    if (typeof recoveryTimer.unref === 'function') recoveryTimer.unref();
  }

  function start(isAutoRetry = false) {
    if (disposed || worker) return state;
    clearTimeout(restartTimer);
    clearTimeout(recoveryTimer);
    if (!isAutoRetry) {
      autoRestartCount = 0;
      backgroundRecoveryAttempts = 0;
    }
    if (isAutoRetry && state.report?.capture?.continuity) emitReportUpdate(null, state.reportRun);
    const { command, args, cwd } = windowsWorkerLaunch(app, product);
    const hotCatalogDir = resolveHotCatalogDir();
    const spawnArgs = [...args, '--battle-report'];
    const spawnOpts = {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    };
    if (hotCatalogDir) {
      spawnArgs.push('--catalog-dir', hotCatalogDir);
      spawnOpts.env = { ...process.env, PRTS_CATALOG_DIR: hotCatalogDir };
    }
    let child;
    try {
      child = spawnWorker(command, spawnArgs, spawnOpts);
    } catch (spawnErr) {
      const code = spawnErr && typeof spawnErr === 'object' ? spawnErr.code : '';
      return publish({
        status: 'failed',
        restarting: false,
        autoRestartCount,
        failureReason: buildFailureAdvice(code, false),
      });
    }
    worker = child;
    diagnostics = undefined;
    details = undefined;
    bossDetails = lastBossSummary = undefined;
    unknownDetails = undefined;
    bondDetails = undefined;
    traffic = undefined;
    lastStderrErrors = [];
    const childRun = ++run;
    let pending = '';
    let settledFailure = false;

    const fail = (errOrReason) => {
      if (worker !== child || settledFailure) return;
      settledFailure = true;
      const errCode = errOrReason && typeof errOrReason === 'object' ? errOrReason.code : '';
      const timedOut = errOrReason === 'timeout';
      stop();
      if (disposed || ['permission', 'incompatible', 'paused'].includes(state.status)) {
        return;
      }
      if (state.status === 'unavailable') {
        // 网卡/代理隧道瞬断导致 worker 退至 unavailable 时，后台定期温和自愈拉起，避免整局断采。
        scheduleBackgroundRecovery();
        return;
      }
      // 缺失可执行文件或权限拒绝无法靠重试自愈，直接给出明确排障提示
      if (errCode === 'ENOENT' || errCode === 'EACCES' || errCode === 'EPERM') {
        publish({
          status: 'failed',
          restarting: false,
          autoRestartCount,
          failureReason: buildFailureAdvice(errCode, false),
        });
        return;
      }
      if (autoRestartCount < maxAutoRestarts) {
        autoRestartCount += 1;
        const delay = restartBaseDelayMs * Math.pow(2, autoRestartCount - 1);
        publish({
          status: 'starting',
          restarting: true,
          autoRestartCount,
          failureReason: `采集组件意外中断，正在自动重启（${autoRestartCount}/${maxAutoRestarts}）…`,
        });
        restartTimer = setTimeout(() => {
          if (!disposed && !worker && state.status !== 'paused') {
            start(true);
          }
        }, delay);
        if (typeof restartTimer.unref === 'function') restartTimer.unref();
        return;
      }
      publish({
        status: 'failed',
        restarting: false,
        autoRestartCount,
        failureReason: buildFailureAdvice(errCode, timedOut),
      });
      scheduleBackgroundRecovery();
    };

    child.on('error', (err) => fail(err));
    child.on('exit', () => {
      if (worker === child) flushTelemetryCoalesce();
    });
    child.on('close', () => {
      if (worker === child) flushTelemetryCoalesce();
      fail('closed');
    });
    child.stdin.on('error', () => fail('stdin'));
    child.stderr.on('error', () => fail('stderr'));
    createInterface({ input: child.stderr }).on('line', line => {
      if (worker !== child) return;
      if (DIAGNOSTICS.test(line)) {
        diagnostics = line.split(' ').slice(1).map(Number);
        details = traffic = undefined;
      } else if (DETAILS.test(line)) details = line.split(' ').slice(1).map(Number);
      else if (BOSS_DETAILS.test(line)) bossDetails = line.split(' ').slice(1).map(Number);
      else if (UNKNOWN_DETAILS.test(line)) unknownDetails = parseUnknownDetails(line);
      else if (BOND_DETAILS.test(line)) bondDetails = parseBondDetails(line);
      else if (/^PRTS_CAPTURE_CONNECTIONS (none|pc|mumu|ldplayer) [0-9]{1,6}$/.test(line)) {
        const [, client, count] = line.split(' ');
        connectionSample = client === 'none' ? undefined : { client, count: Number(count), emptySamples: 0 };
      } else if (/^PRTS_REPORT_BYTES(?: [0-9]{1,16}){2}$/.test(line)) {
        traffic = line.split(' ').slice(1).map(Number);
        // 复用 Worker 每两秒的字节快照，启动或短暂切网不提示。
        if (connectionSample) {
          const empty = connectionSample.client === state.clientSource && connectionSample.count === 0
            && state.captureTransport && state.status === 'connecting' && !traffic[0] && !traffic[1];
          connectionSample.emptySamples = empty ? connectionSample.emptySamples + 1 : 0;
        }
      } else if (/^PRTS_CAPTURE_SOURCE (winsock|npcap|mixed|none)$/.test(line)) {
        // 驱动文件只说明装过。仅在当前采集进程报告实际通道变更时通知界面。
        const value = line.split(' ')[1];
        const captureTransport = value === 'none' ? undefined : value;
        if (!captureTransport && connectionSample) connectionSample.emptySamples = 0;
        if (state.captureTransport !== captureTransport) publish({ captureTransport });
      }
      else if (line && line.trim() && !line.startsWith('PRTS_')) {
        lastStderrErrors.push(line.trim().slice(0, 140));
        if (lastStderrErrors.length > 6) lastStderrErrors.shift();
      }
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (worker !== child) return;
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        if (newline > MAX_REPORT) return fail('overflow');
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.kind === 'status' && WORKER_STATUSES.has(message.status)) {
          clearTimeout(startupTimer);
          clearTimeout(healthyTimer);
          if (['waiting', 'connecting', 'listening'].includes(message.status)) {
            healthyTimer = setTimeout(() => {
              if (worker === child) {
                autoRestartCount = 0;
                backgroundRecoveryAttempts = 0;
              }
            }, healthyResetMs);
            if (typeof healthyTimer.unref === 'function') healthyTimer.unref();
          }
          // A single process/table refresh miss should not reset the HUD or ban sync.
          // Keep the original deadline even when waiting/connecting alternate.
          if (state.status === 'listening' && state.report?.capture?.continuity
              && !state.reportEnded && ['waiting', 'connecting'].includes(message.status)) {
            transientStatus = message.status;
            if (!transientTimer) {
              transientTimer = setTimeout(() => {
                if (worker === child && transientStatus) publish({ status: transientStatus });
                clearTransientStatus();
              }, 8000);
              transientTimer.unref?.();
            }
            continue;
          }
          clearTransientStatus();
          const flushed = pendingCoalescedReport;
          clearTelemetryCoalesce();
          if (flushed) {
            lastReportStructuralSig = buildReportStructuralSignature(flushed.report, message.status);
            lastReportPublishedAt = Date.now();
          }
          publish({
            status: message.status,
            restarting: false,
            failureReason: '',
            ...(flushed ? { report: flushed.report, reportRun: flushed.reportRun } : {}),
          });
        } else if (message?.kind === 'source') {
          const parsedSource = parseSourceMessage(message, screenApi);
          if (parsedSource) {
            // Publish any buffered snapshot against its original window.
            flushTelemetryCoalesce();
            const hint = message.windowTarget;
            const valid = Number.isSafeInteger(hint?.pid) && hint.pid > 0 && hint.pid <= 0xffffffff;
            const pc = parsedSource.clientSource === 'pc';
            windowTarget = valid && (pc || (Number.isSafeInteger(hint.hwnd) && hint.hwnd > 0))
              ? { pid: hint.pid, hwnd: pc ? 0 : hint.hwnd } : null;
            publish(parsedSource);
          }
        } else if (message?.kind === 'report'
          && (message.report === null || (message.report?.rounds && message.report?.capture))) {
          const ended = message.reportEnded === true;
          emitReportUpdate(ended && message.report ? { ...message.report, reportEnded: true } : message.report, childRun, ended);
        }
      }
      if (pending.length > MAX_REPORT) fail('overflow');
    });
    startupTimer = setTimeout(() => fail('timeout'), startupTimeoutMs);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();
    return publish({
      status: 'starting',
      restarting: isAutoRetry,
      autoRestartCount,
      failureReason: isAutoRetry ? state.failureReason : '',
      ...(isAutoRetry && state.report?.capture?.continuity ? {} : { report: null, reportRun: childRun }),
      clientSource: 'none',
      mumuWindow: null,
    });
  }

  function manualRestart() {
    if (disposed) return state;
    stop();
    autoRestartCount = 0;
    return start(false);
  }

  function showDiagnostics() {
    const { clipboard, dialog } = require('electron');
    let detail = '尚未收到采集计数，请查看战报页的采集状态。';
    if (diagnostics) {
      const [down, up, frames, events, rounds, parseErrors, tcpErrors, gaps] = diagnostics;
      const summary = rounds ? (details && !details[6] ? '已记录回合，尚未取得可确认的阶段。' : '已生成回合数据。')
        : events ? '已识别卫戍事件，暂未生成回合。'
        : down || up ? '已收到游戏数据，暂未识别出卫戍事件。' : '尚未收到匹配游戏连接的数据。';
      detail = `${summary}\n\n游戏数据段：下行 ${down} / 上行 ${up}\n协议帧：${frames} · 卫戍事件：${events} · 已记录回合数：${rounds}\n`
        + `解析错误：${parseErrors} · 重组错误：${tcpErrors} · 待补齐数据流：${gaps}`;
      if (details) {
        const [full, scene, plan, solo, help, rejected, phases, waves, previews, errors] = details;
        detail += `\n\n已解析：全量场景 ${full} · 阶段更新 ${scene} · 上行预告 ${plan} · 自路结算 ${solo} · 协防结算 ${help}`
          + `\n场景候选未能对齐 ${rejected} · 处理异常 ${errors}`
          + `\n当前战报：已知阶段 ${phases} · 战斗编排 ${waves} 批 · 出怪预告 ${previews} 条`;
      }
    }
    const snapshot = state.report;
    const verifiedRound = snapshot?.capture?.round;
    const latestFinish = latestSelfFinish(snapshot?.rounds);
    const lastLocal = latestFinish?.row;
    detail += `\n最近确认回合：${Number.isInteger(verifiedRound) && verifiedRound >= 1 && verifiedRound <= 15 ? `R${verifiedRound}` : '未确认'}`
      + ` · 最近入表本路结算：${latestFinish?.summary ?? '未记录'}`;
    if (lastLocal?.self_leaks > 0) {
      const entries = Array.isArray(lastLocal.self_leak_enemies) ? lastLocal.self_leak_enemies : [];
      const identified = entries.reduce((sum, item) =>
        sum + (Number.isSafeInteger(item?.count) && item.count > 0 ? item.count : 0), 0);
      detail += ` · 已识别怪种 ${Math.min(identified, lastLocal.self_leaks)}/${lastLocal.self_leaks} 只`;
    }
    if (snapshot) {
      const self = snapshot.capture?.self;
      const modeId = snapshot.battle_config?.mode_id || '';
      const modeName = snapshot.battle_config?.mode_name || '';
      const bossRounds = Array.isArray(snapshot.boss_rounds) ? snapshot.boss_rounds : [];
      const named = Object.values(snapshot.players ?? {}).filter(name => typeof name === 'string' && name.trim()).length;
      const latestHelp = Object.entries(snapshot.rounds ?? {}).reverse().find(([round, row]) =>
        /^(?:[1-9]|1[0-5])$/.test(round) && ['reported', 'observed'].includes(row?.assists_status));
      if (modeId || bossRounds.length) {
        detail += `\n模式：${modeName ? `${modeName} (${modeId})` : modeId || '未确认'}`
          + (bossRounds.length ? ` · 首领回合：${bossRounds.map(r => `R${r}`).join('/')}` : '');
      }
      detail += `\n本路席位：${Number.isInteger(self) && self >= 1 && self <= 4 ? `${self} 号${snapshot.capture.self_basis === 'help' ? '（结算关联）' : ''}` : '未确认'}`
        + ` · 已记录玩家 ID：${named} 个`;
      const elimEntries = Object.entries(snapshot.eliminated ?? {});
      const hpEntries = Object.entries(snapshot.hp ?? {});
      if (hpEntries.length || elimEntries.length) {
        const hpStr = hpEntries.map(([s, v]) => `${s}号:${v}`).join(' ');
        const elimStr = elimEntries.map(([s, r]) => `${s}号(R${r})`).join(' ');
        detail += `\n血量与淘汰：${hpStr || '—'}${elimStr ? ` · 已淘汰：${elimStr}` : ''}`;
      }
      if (latestHelp) {
        const row = latestHelp[1];
        const assigned = (Array.isArray(row.assist_pairs) ? row.assist_pairs : []).reduce((sum, item) =>
          sum + (Number.isSafeInteger(item?.count) && item.count > 0 ? item.count : 0), 0);
        const unmatched = Number.isSafeInteger(row.unattributed_assists) && row.unattributed_assists > 0 ? row.unattributed_assists : 0;
        detail += `\n最近协防记录：R${latestHelp[0]} · 双方已识别 ${assigned} 只 · 未能确认双方 ${unmatched} 只`;
      }
    }
    detail += `\n游戏客户端：${CLIENT_SOURCE_LABELS[state.clientSource] || CLIENT_SOURCE_LABELS.none}`;
    const backend = state.captureTransport;
    if (backend) detail += `\n采集通道：${{ winsock: 'Windows 内置', npcap: 'Npcap', mixed: 'Npcap / Windows 内置' }[backend]}`;
    if (connectionSample?.client === state.clientSource) {
      detail += `\n当前匹配的 TCP 连接：${connectionSample.count} 条`;
      if (backend && state.status === 'connecting' && connectionSample.emptySamples >= 2
          && (state.clientSource === 'ldplayer' || state.clientSource === 'mumu')) {
        detail += '\n已识别模拟器，但尚未匹配到模拟器网络连接。请确认游戏已进入对局，检查模拟器的 NAT / 桥接设置，并确认已安装最新版采集器。';
      }
    }
    if (traffic) detail += `\n游戏连接字节：下行 ${traffic[0]} / 上行 ${traffic[1]}`;
    if (details && !details[0] && !details[1] && (details[3] || details[4])) {
      detail += '\n目前只取得客户端上行结算，尚未收到服务端下行场景。';
      if (backend === 'winsock') {
        detail += '\n提示：当前使用 Windows 内置通道，系统防火墙可能拦截入站游戏包导致缺失场景、队友昵称与 Boss 结算；可检查 Npcap 安装情况和管理员权限，重新启动采集后在此确认实际通道。';
      }
    }
    if (details && !details[0] && !details[1] && diagnostics?.[0] > 0 && traffic?.[0] === diagnostics[0])
      detail += `\n本次采集命中的 ${diagnostics[0]} 个下行数据段各只有 1 字节。已记录的本路结算仍可查阅或导出。`;
    if (bossDetails) {
      const [stage, terminal, runtime, rank, ratio, unassigned, inferred = 0] = bossDetails;
      detail += `\n\nBoss 采集累计：开战场景 ${stage} · 结算或结束场景 ${terminal} · 非零伤害快照 ${runtime}`
        + `\n榜单候选 ${rank} · 达标信号 ${ratio} · 推定回合关联 ${inferred} · 未能归入回合 ${unassigned}`;
    }
    if (unknownDetails) {
      const entries = unknownDetails.map(({ direction, id, count }) =>
        `${direction === 'down' ? '下行' : '上行'} ${id}(${count})`);
      detail += `\n未识别消息 ID（按次数最多 12 项）：${entries.length ? entries.join('、') : '无'}`;
    }
    if (lastBossSummary) detail += `\n${snapshot ? '当前战报' : '最近一份本地战报'}：${lastBossSummary}`;
    if (bondDetails && bondDetails.length > 0) {
      const bondSummary = bondDetails
        .map(({ seat, bonds }) => `${seat}号:${bonds.join(',')}`)
        .join(' | ');
      detail += `\n盟约协议样本（7B hex）：${bondSummary}`;
    }
    void dialog.showMessageBox(mainWindow, {
      title: diagnosticsDialogTitle(product), message: '战报采集诊断', detail,
      buttons: ['复制诊断', '关闭'], defaultId: 1, cancelId: 1, noLink: true,
    }).then(({ response }) => {
      if (response === 0) clipboard.writeText(detail);
    }).catch(() => {});
  }

  const onBeforeInputEvent = (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F9' && input.control && input.shift && !input.alt
      && !input.isAutoRepeat && mainWindow.webContents.getURL().split('#', 1)[0] === 'prts://app/') {
      event.preventDefault();
      showDiagnostics();
    }
  };
  mainWindow.webContents.on('before-input-event', onBeforeInputEvent);
  async function installNpcap(local, preferCompat180 = true) {
    if (installingNpcap) return state;
    if (checkNpcap()) return hotSwitchToNpcap();
    installingNpcap = true;
    let shouldResumeWorker = false;
    let installSucceeded = false;
    try {
      let installerPath;
      if (local) {
        const selection = await chooseLocalNpcapInstallerFn(mainWindow);
        if (disposed || selection.canceled || !selection.filePaths.length) return state;
        installerPath = selection.filePaths[0];
        validateLocalNpcapInstaller(installerPath);
      }
      shouldResumeWorker = state.status !== 'paused';
      await stopAndWait(1500);
      if (disposed) return state;
      const launch = local ? runLocalNpcapInstallerFn : launchNpcapInstaller;
      const result = await launch({
        ...(local ? { installerPath } : { preferCompat180 }),
        onProgress: (installStatus, message) => {
          publish({ npcapInstall: { status: installStatus, message } });
        },
      });
      if (disposed) return state;
      if (result?.installed) {
        installSucceeded = true;
        return hotSwitchToNpcap(
          `Npcap ${result.version ? `v${result.version} ` : ''}安装完成。`,
          shouldResumeWorker && state.status !== 'paused',
        );
      }
      return publish({
        npcapInstalled: false,
        npcapInstall: {
          status: 'error',
          message: result?.failureMessage || '安装向导已关闭但未检测到 Npcap，可点击「浏览器下 1.80」下载后选择「本地安装包」重试。',
          canFallbackCompat180: Boolean(result?.canFallbackCompat180),
        },
      });
    } catch (err) {
      return publish({
        npcapInstalled: checkNpcap(),
        npcapInstall: {
          status: 'error',
          message: err instanceof Error ? err.message : '拉起 Npcap 官方安装失败，请点击「浏览器下 1.80」下载后选择「本地安装包」。',
          canFallbackCompat180: !local && !preferCompat180 && !isWindows10OrOlder(),
        },
      });
    } finally {
      installingNpcap = false;
      if (!disposed && !installSucceeded && shouldResumeWorker && state.status !== 'paused' && !worker) {
        start(false);
      }
    }
  }

  const handlers = {
    'battle-reports-get': () => {
      if (!state.npcapInstalled && checkNpcap()) {
        return hotSwitchToNpcap();
      }
      return state;
    },
    'battle-reports-diagnostics': showDiagnostics,
    'battle-reports-enable': (enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('Invalid capture request');
      if (enabled && worker && ['permission', 'unavailable', 'incompatible'].includes(state.status)) stop();
      if (enabled) return start(false);
      stop();
      autoRestartCount = 0;
      return publish({ status: 'paused', restarting: false, failureReason: '' });
    },
    'battle-reports-restart': () => manualRestart(),
    'battle-reports-install-npcap': (options) => installNpcap(false, options?.preferCompat180 !== false),
    'battle-reports-install-npcap-local': () => installNpcap(true),
    'battle-reports-recheck-npcap': () => {
      if (checkNpcap()) return hotSwitchToNpcap();
      return publish({
        npcapInstalled: false,
        npcapInstall: { status: 'idle', message: '尚未检测到 Npcap（wpcap.dll）。' },
      });
    },
    'battle-reports-open-npcap': async (options) => {
      const { shell } = require('electron');
      await shell.openExternal(options?.direct180 === false ? NPCAP_DOWNLOAD_PAGE : NPCAP_180_URL);
      return true;
    },
  };
  for (const [channel, handle] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, value) => {
      if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame
        || !event.senderFrame.url.startsWith('prts://app/')) throw new Error('Forbidden');
      return handle(value);
    });
  }
  return {
    start: () => start(false),
    restart: manualRestart,
    stop,
    stopAndWait,
    dispose() {
      disposed = true;
      if (!mainWindow.isDestroyed()) {
        mainWindow.removeListener('focus', onWindowFocus);
        try { mainWindow.webContents?.removeListener?.('before-input-event', onBeforeInputEvent); } catch {}
      }
      stop();
      for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    },
  };
}

module.exports = {
  createOverlaySessionTracker,
  DEFAULT_TELEMETRY_COALESCE_MS,
  buildReportStructuralSignature,
  installBattleReports,
  diagnosticsDialogTitle,
  latestSelfFinish,
  parseUnknownDetails,
  parseBondDetails,
  parseSourceMessage,
};
