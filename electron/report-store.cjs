// 青逝痕 Tenkinoko 制作
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: yieldToMain } = require('node:timers/promises');

const MAX_STORED_REPORTS = 100;
const CAREER_LEDGER_FILENAME = 'career-ledger.json';
const MAX_CAREER_LEDGER_BYTES = 16 * 1024 * 1024;
const MAX_CAREER_ENTRIES = 10000;
const MAX_CAREER_ENTRY_BYTES = 16 * 1024;
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
const SAFE_FILE_RE = /^report-[A-Za-z0-9._-]{1,88}\.json$/;

function sanitizePart(raw, fallback = 'local') {
  const cleaned = String(raw ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return cleaned || fallback;
}

function storageIdFromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const seenAt = Number(record.seenAt);
  if (!Number.isFinite(seenAt) || seenAt <= 0) return null;
  const matchRaw = record.report?.match;
  const matchPart = matchRaw === null || matchRaw === undefined ? 'local' : sanitizePart(matchRaw, 'local');
  return `report-${Math.trunc(seenAt)}-${matchPart}`;
}

function filenameFromStorageId(storageId) {
  const base = String(storageId ?? '').replace(/^saved:/, '');
  const candidate = base.endsWith('.json') ? base : `${base}.json`;
  if (!SAFE_FILE_RE.test(candidate) || candidate.includes('..')) return null;
  return candidate;
}

function resolveDefaultReportDir(app, product) {
  const folderName = (product?.desktop?.productName || 'PRTS Stronghold').replace(/[<>:"/\\|?*]/g, '').trim() || 'PRTS Stronghold';
  try {
    const docs = app.getPath('documents');
    if (docs) return path.join(docs, folderName, 'BattleReports');
  } catch {}
  return path.join(app.getPath('userData'), 'battle-reports');
}

function atomicReplace(filePath, write) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    write(tmpPath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

function atomicWriteJson(filePath, data) {
  atomicReplace(filePath, tmp => fs.writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data), { flush: true }));
}

async function atomicReplaceAsync(filePath, write, mutation) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await write(tmpPath);
    // 退出时已同步提交了更新的快照，不能再用旧临时文件覆盖它。
    if (mutation?.result) return fs.promises.rm(tmpPath, { force: true });
    if (mutation) mutation.renaming = tmpPath;
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    // flushSync 已成功撤销这一次 rename 的唯一源文件。
    if (mutation?.result && mutation.renaming === tmpPath && err.code === 'ENOENT') return;
    try { await fs.promises.rm(tmpPath, { force: true }); } catch {}
    throw err;
  } finally {
    if (mutation) mutation.renaming = null;
  }
}

function atomicWriteJsonAsync(filePath, data, mutation) {
  const content = typeof data === 'string' ? data : JSON.stringify(data);
  return atomicReplaceAsync(filePath, tmp => fs.promises.writeFile(tmp, content, { flush: true }), mutation);
}

function verifyWritableDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  const probe = path.join(dirPath, `.prts-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(probe, 'ok', 'utf8');
  fs.rmSync(probe, { force: true });
}

async function verifyWritableDirAsync(dirPath) {
  await fs.promises.mkdir(dirPath, { recursive: true });
  const probe = path.join(dirPath, `.prts-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.promises.writeFile(probe, 'ok', 'utf8');
  await fs.promises.rm(probe, { force: true });
}

function sanitizeCareerEntry(value) {
  if (!value || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return null;
  if (typeof value.matchKey !== 'string' || !value.matchKey.trim() || value.matchKey.length > 160) return null;
  if (value.endedAt !== undefined && !Number.isFinite(value.endedAt)) return null;
  try {
    const serialized = JSON.stringify({ ...value, endedAt: value.endedAt ?? Date.now() }, (key, item) =>
      ['__proto__', 'constructor', 'prototype'].includes(key) ? undefined : item);
    if (Buffer.byteLength(serialized) > MAX_CAREER_ENTRY_BYTES) return null;
    return JSON.parse(serialized);
  } catch {
    return null;
  }
}

function parseCareerLedger(raw) {
  try {
    const data = JSON.parse(raw);
    if (data?.schemaVersion === 1 && Array.isArray(data.entries)) {
      return data.entries.slice(0, MAX_CAREER_ENTRIES).map(sanitizeCareerEntry).filter(Boolean);
    }
  } catch {}
  return [];
}

function readCareerLedger(dir) {
  const file = path.join(dir, CAREER_LEDGER_FILENAME);
  try {
    if (fs.statSync(file).size > MAX_CAREER_LEDGER_BYTES) return [];
    return parseCareerLedger(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function readCareerLedgerAsync(dir) {
  const file = path.join(dir, CAREER_LEDGER_FILENAME);
  try {
    if ((await fs.promises.stat(file)).size > MAX_CAREER_LEDGER_BYTES) return [];
    return parseCareerLedger(await fs.promises.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function buildCareerLedger(existing, incoming) {
  const byKey = new Map(existing.map(entry => [entry.matchKey, entry]));
  for (const value of incoming) {
    const entry = sanitizeCareerEntry(value);
    if (entry) byKey.set(entry.matchKey, entry);
  }
  const ledger = { schemaVersion: 1, updatedAt: Date.now(), entries: [] };
  let bytes = Buffer.byteLength(JSON.stringify(ledger));
  for (const entry of [...byKey.values()].sort((a, b) => b.endedAt - a.endedAt)) {
    bytes += Buffer.byteLength(JSON.stringify(entry)) + (ledger.entries.length ? 1 : 0);
    if (bytes > MAX_CAREER_LEDGER_BYTES || ledger.entries.length >= MAX_CAREER_ENTRIES) break;
    ledger.entries.push(entry);
  }
  return ledger;
}

function decodeStoredRecord(rawText) {
  let parsed;
  try { parsed = JSON.parse(rawText); } catch { return null; }
  const record = parsed?.record ?? parsed;
  if (!record?.report || typeof record.report !== 'object') return null;
  const seenAt = Number(record.seenAt);
  if (!Number.isFinite(seenAt) || seenAt <= 0) return null;
  return { record, seenAt, savedAt: parsed.savedAt };
}

function parseStoredRecordPayload(file, rawText) {
  const payload = decodeStoredRecord(rawText);
  if (!payload) return null;
  const { record: rec, seenAt } = payload;
  const storageId = file.replace(/\.json$/, '');
  return {
    key: `saved:${storageId}`,
    storageId,
    label: typeof rec.label === 'string' && rec.label.trim() ? rec.label : '本地战报',
    seenAt: Math.trunc(seenAt),
    report: rec.report,
    ...(rec.manualNames && typeof rec.manualNames === 'object' ? { manualNames: rec.manualNames } : {}),
    ...(typeof rec.manualSelfSeat === 'number' ? { manualSelfSeat: rec.manualSelfSeat } : {}),
  };
}

function reportProgress(report) {
  const rounds = Array.isArray(report.rounds) ? report.rounds : [];
  const last = rounds.at(-1);
  return {
    round: Math.max(report.current ?? 0, last?.number ?? 0),
    ended: report.livePhase === 'end' || last?.phase === 'end',
    count: rounds.length,
  };
}

// 复制会刷新 mtime，手工改名会刷新 savedAt；同局先保留更完整的战斗进度。
function newerDestination(sourceText, destinationText) {
  const source = decodeStoredRecord(sourceText);
  const destination = decodeStoredRecord(destinationText);
  if (!source || !destination) return !source;
  const from = reportProgress(source.record.report);
  const to = reportProgress(destination.record.report);
  if (to.round !== from.round) return to.round > from.round;
  if (to.ended !== from.ended) return to.ended;
  if (to.count !== from.count) return to.count > from.count;
  return (destination.savedAt ?? 0) > (source.savedAt ?? 0);
}

async function newerDestinationAsync(sourceText, dst) {
  return (await fs.promises.stat(dst)).size <= MAX_RECORD_BYTES &&
    newerDestination(sourceText, await fs.promises.readFile(dst, 'utf8'));
}

function createReportStore({ userDataDir, defaultDir, maxReports = MAX_STORED_REPORTS, asyncIo = false }) {
  const configFile = path.join(userDataDir, 'report-storage.json');
  const resolvedDefaultDir = path.resolve(defaultDir);

  let customDirLoaded = false;
  let cachedCustomDir = null;
  let cachedRecords = null;
  let cachedRecordsDir = '';
  let warmup = null;

  // 写入和它触发的淘汰必须有同一个提交顺序，不能按文件各自排队。
  const pending = new Set();
  const failures = new Map();
  let reportTail = Promise.resolve();
  let queuedWrite = null;
  let switchingTo = null;
  let activeMigrationTracker = null;
  let migrationChain = Promise.resolve();
  let directoryTasks = 0;

  function runSerializedMigration(task) {
    directoryTasks++;
    const next = migrationChain.catch(() => {}).then(task).finally(() => { directoryTasks--; });
    migrationChain = next;
    return next;
  }

  function runReportTask(task) {
    queuedWrite = null;
    const next = reportTail.then(task);
    // 后续读写只等待完成顺序。战报失败由 finish 按局保留到重试或明确删除。
    reportTail = next.catch(() => {});
    return next;
  }

  function finish(op, result) {
    pending.delete(op);
    if (!result.ok) failures.set(op.filename, result);
    else if (op.clear) failures.clear();
    else failures.delete(op.filename);
    return result;
  }

  async function flush() {
    let tail;
    do {
      tail = reportTail;
      await tail;
    } while (tail !== reportTail);
    return failures.size === 0;
  }

  function flushSync() {
    queuedWrite = null;
    try {
      // 目标目录已完成回放，只有配置替换尚在途。退出时先确定重开会读的目录。
      if (pending.size && switchingTo) {
        writeCustomDir(switchingTo === resolvedDefaultDir ? null : switchingTo);
        invalidateCache();
      }
      for (const op of pending) {
        // 撤销失败时保留原串行队列，绝不能抢先确认排在旧 rename 后的新版。
        if (op.renaming) fs.rmSync(op.renaming, { force: true });
        op.result = finish(op, commitSync(op));
      }
      if (warmup?.wrote) ensureCacheSync(activeDir());
      return failures.values().next().value ?? { ok: true };
    } catch (err) {
      // 同步切库或撤销 rename 失败时，原队列仍能完成，不能提前结算尾帧。
      return ioFailure(err);
    }
  }

  function readCustomDir() {
    if (customDirLoaded) return cachedCustomDir;
    customDirLoaded = true;
    try {
      if (!fs.existsSync(configFile)) {
        cachedCustomDir = null;
        return null;
      }
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      if (parsed && typeof parsed.customDir === 'string' && parsed.customDir.trim()) {
        cachedCustomDir = path.resolve(parsed.customDir.trim());
        return cachedCustomDir;
      }
    } catch {}
    cachedCustomDir = null;
    return null;
  }

  function writeCustomDir(customDir) {
    const resolved = customDir ? path.resolve(customDir) : null;
    atomicWriteJson(configFile, {
      schemaVersion: 1,
      customDir: resolved,
      updatedAt: new Date().toISOString(),
    });
    customDirLoaded = true;
    cachedCustomDir = resolved;
  }

  function activeDir() {
    const custom = readCustomDir();
    return custom || resolvedDefaultDir;
  }

  async function readCustomDirAsync() {
    if (customDirLoaded) return cachedCustomDir;
    let custom;
    try {
      custom = JSON.parse(await fs.promises.readFile(configFile, 'utf8'))?.customDir;
    } catch {}
    // 冷启时其他调用可能已先读完配置，甚至已经切换目录。
    if (!customDirLoaded) {
      customDirLoaded = true;
      if (typeof custom === 'string' && custom.trim()) cachedCustomDir = path.resolve(custom.trim());
    }
    return cachedCustomDir;
  }

  async function activeDirAsync() {
    const custom = await readCustomDirAsync();
    return custom || resolvedDefaultDir;
  }

  async function writeCustomDirAsync(customDir) {
    const resolved = customDir ? path.resolve(customDir) : null;
    switchingTo = resolved || resolvedDefaultDir;
    try {
      await atomicWriteJsonAsync(configFile, {
        schemaVersion: 1,
        customDir: resolved,
        updatedAt: new Date().toISOString(),
      });
      customDirLoaded = true;
      cachedCustomDir = resolved;
    } finally {
      switchingTo = null;
    }
  }

  function isReportFile(entry) {
    return entry.isFile() && entry.name !== 'report-storage.json' && SAFE_FILE_RE.test(entry.name);
  }

  function listReportFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.filter(isReportFile).map(entry => entry.name);
  }

  async function listReportFilesAsync(dir) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return entries.filter(isReportFile).map(entry => entry.name);
  }

  function buildConfig(dir, count) {
    const custom = readCustomDir();
    return {
      dir,
      defaultDir: resolvedDefaultDir,
      isCustom: Boolean(custom && path.resolve(custom).toLowerCase() !== resolvedDefaultDir.toLowerCase()),
      count: Math.min(count, maxReports),
      maxCount: maxReports,
    };
  }

  function getConfig() {
    const dir = activeDir();
    if (cachedRecords !== null && cachedRecordsDir === dir) {
      return buildConfig(dir, cachedRecords.length);
    }
    let count = 0;
    try {
      count = listReportFiles(dir).length;
    } catch {}
    return buildConfig(dir, count);
  }

  async function getConfigAsync() {
    const dir = await activeDirAsync();
    if (cachedRecords !== null && cachedRecordsDir === dir) {
      return buildConfig(dir, cachedRecords.length);
    }
    let count = 0;
    try {
      count = (await listReportFilesAsync(dir)).length;
    } catch {}
    return buildConfig(dir, count);
  }

  function invalidateCache() {
    cachedRecords = null;
    cachedRecordsDir = '';
    warmup = null;
  }

  function loadRecordsFromDiskSync(dir) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const files = listReportFiles(dir);
    const records = [];
    for (const file of files) {
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.size <= 0 || stat.size > MAX_RECORD_BYTES) continue;
        const parsed = parseStoredRecordPayload(file, fs.readFileSync(fullPath, 'utf8'));
        if (parsed) records.push(parsed);
      } catch {
        // Ignore corrupt individual record files so one bad file never breaks history loading.
      }
    }
    records.sort((a, b) => b.seenAt - a.seenAt);
    return records;
  }

  async function readHistory(dir, generation, inQueue) {
    const files = await listReportFilesAsync(dir);
    const byId = new Map();
    for (let i = 0; i < files.length; i++) {
      if (i && i % 6 === 0) await yieldToMain();
      if (generation !== warmup) return;
      const file = files[i];
      const fullPath = path.join(dir, file);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (stat.size <= 0 || stat.size > MAX_RECORD_BYTES) continue;
        const parsed = parseStoredRecordPayload(file, await fs.promises.readFile(fullPath, 'utf8'));
        if (parsed) byId.set(parsed.storageId, parsed);
      } catch {
        // 单个文件损坏或刚被删除，不影响其余战报。
      }
    }
    function publish() {
      if (generation !== warmup) return;
      // 本轮扫描开始后已提交的最后一次变更优先。null 是删除墓碑，不能随写队列出队。
      for (const [id, record] of generation.changes) {
        if (record) byId.set(id, record);
        else byId.delete(id);
      }
      cachedRecords = [...byId.values()].sort((a, b) => b.seenAt - a.seenAt);
      cachedRecordsDir = dir;
      warmup = null;
      if (generation.wrote) return trimCommitted(dir);
    }
    return inQueue ? publish() : runReportTask(publish);
  }

  function startWarmup(dir, inQueue = false) {
    const generation = { changes: new Map(), wrote: false };
    warmup = generation;
    generation.ready = readHistory(dir, generation, inQueue).finally(() => {
      if (warmup === generation) warmup = null;
    });
    return generation.ready;
  }

  async function warmCacheAsync() {
    const dir = await activeDirAsync();
    if (cachedRecordsDir !== dir) {
      await (warmup ? warmup.ready : startWarmup(dir));
      if (cachedRecordsDir !== activeDir()) return warmCacheAsync();
    }
    return cachedRecords.slice(0, maxReports);
  }

  function ensureCacheSync(dir) {
    if (cachedRecords !== null && cachedRecordsDir === dir) {
      return cachedRecords;
    }
    const needsTrim = warmup?.wrote;
    warmup = null;
    cachedRecords = loadRecordsFromDiskSync(dir);
    cachedRecordsDir = dir;
    if (needsTrim) removeFilesSync(dir, excessFiles());
    return cachedRecords;
  }

  function loadRecords() {
    flushSync();
    const dir = activeDir();
    const records = ensureCacheSync(dir);
    return {
      config: buildConfig(dir, records.length),
      records: records.slice(0, maxReports),
    };
  }

  async function loadRecordsAsync() {
    await reportTail;
    const records = await warmCacheAsync();
    return { config: buildConfig(activeDir(), records.length), records };
  }

  function committed(filename, record = null, serialized = null) {
    const id = filename.slice(0, -5);
    if (warmup) {
      warmup.changes.set(id, record);
      if (record) warmup.wrote = true;
    }
    if (cachedRecords) {
      cachedRecords = cachedRecords.filter(item => item.storageId !== id);
      if (record) {
        cachedRecords.push(record);
        cachedRecords.sort((a, b) => b.seenAt - a.seenAt);
      }
    }
    if (activeMigrationTracker) {
      activeMigrationTracker.delete(filename);
      activeMigrationTracker.set(filename, serialized);
    }
  }

  function detachFile(dir, file) {
    // 移走正式路径和发布删除不能被退出接管打断。异步清理只持有唯一墓碑。
    const tombstone = path.join(dir, `.prts-${crypto.randomUUID()}.deleted`);
    try {
      fs.renameSync(path.join(dir, file), tombstone);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      committed(file);
      return null;
    }
    committed(file);
    return tombstone;
  }

  async function removeFiles(dir, files, op) {
    for (const file of files) {
      if (op?.result) return;
      const tombstone = detachFile(dir, file);
      if (tombstone) await fs.promises.rm(tombstone, { force: true });
    }
  }

  function removeFilesSync(dir, files) {
    for (const file of files) {
      const tombstone = detachFile(dir, file);
      if (tombstone) fs.rmSync(tombstone, { force: true });
    }
  }

  function excessFiles() {
    return cachedRecords.slice(maxReports).map(item => `${item.storageId}.json`);
  }

  async function trimCommitted(dir, op) {
    if (cachedRecords && cachedRecords.length > maxReports) await removeFiles(dir, excessFiles(), op);
  }

  function success(op, config) {
    return op.record ? { ok: true, storageId: op.record.storageId, config } : { ok: true, config };
  }

  function ioFailure(err) {
    return { ok: false, error: err.code || 'report_io_failed' };
  }

  function commitSync(op) {
    if (op.rejected) return op.rejected;
    const dir = activeDir();
    try {
      let files;
      if (op.record) {
        ensureCacheSync(dir);
        atomicWriteJson(path.join(dir, op.filename), op.serialized);
        committed(op.filename, op.record, op.serialized);
        files = excessFiles();
      } else {
        files = op.clear ? listReportFiles(dir) : [op.filename];
      }
      removeFilesSync(dir, files);
      return success(op, getConfig());
    } catch (err) {
      return ioFailure(err);
    }
  }

  async function commitAsync(op) {
    if (op.rejected) return op.rejected;
    const dir = await activeDirAsync();
    try {
      // 未启动预热的首次写入本身已持有队列，直接完成扫描，不能再次排队等待自己。
      if (op.record && !cachedRecords && !warmup) await startWarmup(dir, true);
      if (op.result) return op.result;
      if (op.record) {
        await atomicWriteJsonAsync(path.join(dir, op.filename), op.serialized, op);
        if (op.result) return op.result;
        committed(op.filename, op.record, op.serialized);
        await trimCommitted(dir, op);
      } else {
        await removeFiles(dir, op.clear ? await listReportFilesAsync(dir) : [op.filename], op);
      }
      const config = await getConfigAsync();
      return op.result ?? success(op, config);
    } catch (err) {
      return ioFailure(err);
    }
  }

  function mutate(op) {
    if (!asyncIo) return finish(op, commitSync(op));
    // 仅合并还未开始的连续同局快照，期间有删除或切目录就必须另排。
    if (op.record && queuedWrite?.filename === op.filename) {
      queuedWrite.record = op.record;
      queuedWrite.serialized = op.serialized;
      return queuedWrite.done;
    }
    pending.add(op);
    op.done = runReportTask(async () => {
      if (queuedWrite === op) queuedWrite = null;
      const result = await commitAsync(op);
      return op.result ? result : finish(op, result);
    });
    if (op.record) queuedWrite = op;
    return op.done;
  }

  function saveRecord(record) {
    if (!record || typeof record !== 'object' || !record.report || typeof record.report !== 'object') {
      return { ok: false, error: 'invalid_record' };
    }
    if (typeof record.key === 'string' && record.key.startsWith('demo:')) {
      return { ok: false, error: 'demo_skipped' };
    }
    const rounds = Array.isArray(record.report.rounds) ? record.report.rounds : [];
    const ops = record.report.telemetry?.operators;
    if (rounds.length === 0 && (!Array.isArray(ops) || ops.length === 0)) {
      return { ok: false, error: 'empty_record' };
    }
    const storageId = (typeof record.storageId === 'string' && filenameFromStorageId(record.storageId))
      ? record.storageId.replace(/^saved:/, '').replace(/\.json$/, '')
      : storageIdFromRecord(record);
    const filename = filenameFromStorageId(storageId);
    if (!filename) return { ok: false, error: 'invalid_storage_id' };

    const storedRecord = {
      key: `saved:${storageId}`,
      storageId,
      label: typeof record.label === 'string' && record.label.trim() ? record.label : '本地战报',
      seenAt: Math.trunc(Number(record.seenAt)),
      report: record.report,
      ...(record.manualNames && typeof record.manualNames === 'object' ? { manualNames: record.manualNames } : {}),
      ...(typeof record.manualSelfSeat === 'number' ? { manualSelfSeat: record.manualSelfSeat } : {}),
    };
    const payload = {
      schemaVersion: 1,
      savedAt: Date.now(),
      record: storedRecord,
    };
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_RECORD_BYTES) {
      // 与同局在途的旧快照保持回执顺序，避免旧成功覆盖本次失败。
      return mutate({ filename, rejected: { ok: false, error: 'record_too_large' } });
    }
    return mutate({ filename, record: storedRecord, serialized });
  }

  function deleteRecord(keyOrId) {
    const filename = filenameFromStorageId(keyOrId);
    if (!filename) return { ok: false, config: getConfig() };
    return mutate({ filename });
  }

  function clearRecords() {
    return mutate({ clear: true });
  }

  function loadCareerLedger() {
    const dir = activeDir();
    return { dir, entries: readCareerLedger(dir) };
  }

  function loadCareerLedgerAsync() {
    return runSerializedMigration(async () => {
      const dir = await activeDirAsync();
      return { dir, entries: await readCareerLedgerAsync(dir) };
    });
  }

  function upsertCareerEntries(entries, dir = activeDir()) {
    if (!Array.isArray(entries)) return { ok: false, count: 0, dir };
    const ledger = buildCareerLedger(readCareerLedger(dir), entries);
    atomicWriteJson(path.join(dir, CAREER_LEDGER_FILENAME), ledger);
    return { ok: true, count: ledger.entries.length, dir };
  }

  async function writeCareerEntriesAsync(dir, entries) {
    if (!Array.isArray(entries)) return { ok: false, count: 0, dir };
    const ledger = buildCareerLedger(await readCareerLedgerAsync(dir), entries);
    await atomicWriteJsonAsync(path.join(dir, CAREER_LEDGER_FILENAME), ledger);
    return { ok: true, count: ledger.entries.length, dir };
  }

  function upsertCareerEntriesAsync(entries) {
    return runSerializedMigration(async () => writeCareerEntriesAsync(await activeDirAsync(), entries));
  }

  function clearCareerLedger() {
    const dir = activeDir();
    fs.rmSync(path.join(dir, CAREER_LEDGER_FILENAME), { force: true });
    return { ok: true, dir };
  }

  function clearCareerLedgerAsync() {
    return runSerializedMigration(async () => {
      const dir = await activeDirAsync();
      await fs.promises.rm(path.join(dir, CAREER_LEDGER_FILENAME), { force: true });
      return { ok: true, dir };
    });
  }

  function requireSaved(result = failures.values().next().value) {
    if (result && !result.ok) throw Object.assign(new Error(`战报保存失败，未切换目录：${result.error}`), { code: result.error });
  }

  function setCustomDirectory(nextDir, { migrate = true } = {}) {
    if (typeof nextDir !== 'string' || !nextDir.trim()) {
      throw new Error('请选择有效的保存目录');
    }
    requireSaved(flushSync());
    const prevDir = activeDir();
    const resolvedNext = path.resolve(nextDir.trim());
    verifyWritableDir(resolvedNext);

    let migratedCount = 0;
    if (migrate && prevDir.toLowerCase() !== resolvedNext.toLowerCase() && fs.existsSync(prevDir)) {
      if (fs.existsSync(path.join(prevDir, CAREER_LEDGER_FILENAME))) {
        upsertCareerEntries(readCareerLedger(prevDir), resolvedNext);
      }
      for (const file of listReportFiles(prevDir)) {
        const src = path.join(prevDir, file);
        const dst = path.join(resolvedNext, file);
        const { size } = fs.statSync(src);
        if (size <= 0 || size > MAX_RECORD_BYTES) continue;
        if (fs.existsSync(dst) && fs.statSync(dst).size <= MAX_RECORD_BYTES &&
          newerDestination(fs.readFileSync(src, 'utf8'), fs.readFileSync(dst, 'utf8'))) continue;
        atomicReplace(dst, tmp => fs.copyFileSync(src, tmp));
        migratedCount += 1;
      }
    }
    const isDefault = resolvedNext.toLowerCase() === resolvedDefaultDir.toLowerCase();
    writeCustomDir(isDefault ? null : resolvedNext);
    invalidateCache();
    const loaded = loadRecords();
    return { ...loaded, migratedCount };
  }

  function resetDirectory() {
    requireSaved(flushSync());
    writeCustomDir(null);
    invalidateCache();
    return loadRecords();
  }

  async function setCustomDirectoryAsync(nextDir, { migrate = true } = {}) {
    if (typeof nextDir !== 'string' || !nextDir.trim()) {
      throw new Error('请选择有效的保存目录');
    }
    return runSerializedMigration(async () => {
      const prevDir = await activeDirAsync();
      const resolvedNext = path.resolve(nextDir.trim());
      await verifyWritableDirAsync(resolvedNext);

      const tracker = new Map();
      activeMigrationTracker = tracker;
      try {
        if (!await flush()) requireSaved();

        let migratedCount = 0;
        const copiedFiles = new Set();
        if (migrate && prevDir.toLowerCase() !== resolvedNext.toLowerCase()) {
          const sourceLedger = await readCareerLedgerAsync(prevDir);
          if (sourceLedger.length || fs.existsSync(path.join(prevDir, CAREER_LEDGER_FILENAME))) {
            await writeCareerEntriesAsync(resolvedNext, sourceLedger);
          }
          const files = await listReportFilesAsync(prevDir);
          const existing = new Set(await listReportFilesAsync(resolvedNext));
          const CONCURRENCY = 8;
          for (let i = 0; i < files.length; i += CONCURRENCY) {
            const batch = files.slice(i, i + CONCURRENCY);
            // 等整批结束再报错，避免重试时仍有上一批的迟到替换。
            const copied = await Promise.allSettled(batch.map(async (file) => {
              const src = path.join(prevDir, file);
              const dst = path.join(resolvedNext, file);
              const st = await fs.promises.stat(src);
              if (!st.isFile() || st.size <= 0 || st.size > MAX_RECORD_BYTES) return null;
              if (existing.has(file) && await newerDestinationAsync(await fs.promises.readFile(src, 'utf8'), dst)) return null;
              await atomicReplaceAsync(dst, tmp => fs.promises.copyFile(src, tmp));
              return file;
            }));
            for (const [index, result] of copied.entries()) {
              if (result.status === 'rejected') {
                // 只允许本轮已记录的并发删除；其它错误必须阻止切库。
                if (result.reason.code === 'ENOENT' && tracker.get(batch[index]) === null) continue;
                throw result.reason;
              }
              if (result.value) {
                copiedFiles.add(result.value);
                migratedCount += 1;
              }
            }
          }
        }

        // 复制可以并发，回放和切换必须独占提交队列。之后排队的写入直接使用新目录。
        await runReportTask(async () => {
          requireSaved();
          if (tracker.size && prevDir.toLowerCase() !== resolvedNext.toLowerCase()) {
            const existing = new Set(await listReportFilesAsync(resolvedNext));
            for (const [file, serialized] of tracker) {
              const dst = path.join(resolvedNext, file);
              if (serialized === null) {
                await fs.promises.rm(dst, { force: true });
              } else {
                if (existing.has(file) && await newerDestinationAsync(serialized, dst)) continue;
                await atomicWriteJsonAsync(dst, serialized);
                if (!copiedFiles.has(file)) migratedCount += 1;
              }
            }
          }
          const isDefault = resolvedNext.toLowerCase() === resolvedDefaultDir.toLowerCase();
          await writeCustomDirAsync(isDefault ? null : resolvedNext);
          activeMigrationTracker = null;
          invalidateCache();
        });
        const loaded = await loadRecordsAsync();
        return { ...loaded, migratedCount };
      } finally {
        if (activeMigrationTracker === tracker) {
          activeMigrationTracker = null;
        }
      }
    });
  }

  async function resetDirectoryAsync() {
    return runSerializedMigration(async () => {
      await runReportTask(async () => {
        requireSaved();
        await writeCustomDirAsync(null);
        invalidateCache();
      });
      return loadRecordsAsync();
    });
  }

  return {
    loadCareerLedger,
    loadCareerLedgerAsync,
    upsertCareerEntries,
    upsertCareerEntriesAsync,
    clearCareerLedger,
    clearCareerLedgerAsync,
    getConfig,
    getConfigAsync,
    loadRecords,
    loadRecordsAsync,
    warmCacheAsync,
    saveRecord,
    deleteRecord,
    clearRecords,
    removeRecord: deleteRecord,
    setCustomDirectory,
    setCustomDirectoryAsync,
    resetDirectory,
    resetDirectoryAsync,
    activeDir,
    hasPendingWrites: () => pending.size > 0,
    hasPendingDirectoryTasks: () => directoryTasks > 0,
    flush,
    flushSync,
  };
}

function installReportStore({ app, ipcMain, dialog, shell, mainWindow, product, defaultDirOverride = null, isTrustedSender = null, asyncIo }) {
  const checkSender = typeof isTrustedSender === 'function' ? isTrustedSender : () => true;
  const useAsyncIo = typeof asyncIo === 'boolean'
    ? asyncIo
    : Boolean(app && typeof app.on === 'function');
  const store = createReportStore({
    userDataDir: app.getPath('userData'),
    defaultDir: defaultDirOverride || resolveDefaultReportDir(app, product),
    asyncIo: useAsyncIo,
  });

  const onBeforeQuit = event => {
    const result = store.flushSync();
    if (!result.ok && store.hasPendingWrites()) {
      // 无法同步接管切库或在途 rename，等原队列完成后再让 Electron 退出。
      event.preventDefault();
      void store.flush().then(() => app.quit());
    }
  };
  if (useAsyncIo) {
    void store.warmCacheAsync().catch(() => {});
    app?.on?.('before-quit', onBeforeQuit);
  }

  const reportStoreChannels = [
    'report-store-career-load',
    'report-store-career-upsert',
    'report-store-career-clear',
    'report-store-load',
    'report-store-save',
    'report-store-delete',
    'report-store-reset-dir',
    'report-store-open-dir',
    'report-store-choose-dir',
  ];

  ipcMain.handle('report-store-career-load', (event) => {
    if (!checkSender(event)) return null;
    return useAsyncIo ? store.loadCareerLedgerAsync() : store.loadCareerLedger();
  });
  ipcMain.handle('report-store-career-upsert', (event, entries) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return useAsyncIo ? store.upsertCareerEntriesAsync(entries) : store.upsertCareerEntries(entries);
  });
  ipcMain.handle('report-store-career-clear', (event) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return useAsyncIo ? store.clearCareerLedgerAsync() : store.clearCareerLedger();
  });
  ipcMain.handle('report-store-load', (event) => {
    if (!checkSender(event)) return null;
    return useAsyncIo ? store.loadRecordsAsync() : store.loadRecords();
  });
  ipcMain.handle('report-store-save', (event, record) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return store.saveRecord(record);
  });
  ipcMain.handle('report-store-delete', (event, keyOrId) => {
    if (!checkSender(event)) return { ok: false, error: 'untrusted' };
    return store.deleteRecord(keyOrId);
  });
  ipcMain.handle('report-store-reset-dir', (event) => {
    if (!checkSender(event)) return null;
    return useAsyncIo ? store.resetDirectoryAsync() : store.resetDirectory();
  });
  ipcMain.handle('report-store-open-dir', async (event) => {
    if (!checkSender(event)) return false;
    const dir = store.activeDir();
    try { await fs.promises.mkdir(dir, { recursive: true }); } catch {}
    const errMsg = await shell.openPath(dir);
    return !errMsg;
  });
  ipcMain.handle('report-store-choose-dir', async (event, options = {}) => {
    if (!checkSender(event)) return { canceled: true, migratedCount: 0 };
    const current = store.activeDir();
    try { await fs.promises.mkdir(current, { recursive: true }); } catch {}
    const res = await dialog.showOpenDialog(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      title: '选择本地战报保存目录',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      const loaded = useAsyncIo ? await store.loadRecordsAsync() : store.loadRecords();
      return { canceled: true, ...loaded, migratedCount: 0 };
    }
    try {
      const next = useAsyncIo
        ? await store.setCustomDirectoryAsync(res.filePaths[0], { migrate: options?.migrate !== false })
        : store.setCustomDirectory(res.filePaths[0], { migrate: options?.migrate !== false });
      return { canceled: false, ...next };
    } catch (err) {
      const loaded = useAsyncIo ? await store.loadRecordsAsync() : store.loadRecords();
      return {
        canceled: false,
        error: err instanceof Error ? err.message : '所选目录不可写入，请更换其他文件夹',
        ...loaded,
        migratedCount: 0,
      };
    }
  });

  return {
    ...store,
    dispose() {
      const result = store.flushSync();
      try { app?.removeListener?.('before-quit', onBeforeQuit); } catch {}
      for (const ch of reportStoreChannels) {
        try { ipcMain?.removeHandler?.(ch); } catch {}
      }
      return result;
    },
  };
}

module.exports = {
  CAREER_LEDGER_FILENAME,
  MAX_CAREER_LEDGER_BYTES,
  MAX_CAREER_ENTRIES,
  MAX_STORED_REPORTS,
  storageIdFromRecord,
  filenameFromStorageId,
  resolveDefaultReportDir,
  createReportStore,
  installReportStore,
};
