const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  createReportStore,
  installReportStore,
  filenameFromStorageId,
  storageIdFromRecord,
} = require('../electron/report-store.cjs');

function makeTempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-report-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, 'userData');
  const defaultDir = path.join(root, 'Documents', 'PRTS Stronghold', 'BattleReports');
  const customDir = path.join(root, 'D-Drive', 'MyReports');
  return { root, userDataDir, defaultDir, customDir };
}

function sampleRecord(match, seenAt, roundsCount = 4) {
  return {
    key: `1:${match}`,
    label: `本地对局 ${match}`,
    seenAt,
    manualNames: { 2: '二号队友' },
    report: {
      match,
      current: roundsCount,
      self: 1,
      names: { 1: '我方', 2: '', 3: '三号', 4: '四号' },
      hp: { 1: 24, 2: 20, 3: 18, 4: 15 },
      eliminated: {},
      rounds: Array.from({ length: roundsCount }, (_, idx) => ({ number: idx + 1, phase: 'settle' })),
    },
  };
}

test('career ledger survives full report rotation and restart', (t) => {
  const env = makeTempEnv(t);
  const store = createReportStore(env);
  const entries = [];
  for (let i = 1; i <= 105; i++) {
    store.saveRecord(sampleRecord(i, i));
    entries.push({ matchKey: String(i), endedAt: i });
  }
  store.upsertCareerEntries(entries);
  store.saveRecord(sampleRecord(106, 106));
  const fresh = createReportStore(env);
  assert.equal(fresh.loadRecords().records.length, 100);
  assert.deepEqual(fresh.loadCareerLedger().entries, entries.reverse());
});

test('career upserts replace duplicate keys, sanitize entries and tolerate corrupted JSON', async (t) => {
  const env = makeTempEnv(t);
  const store = createReportStore(env);
  await Promise.all([
    store.upsertCareerEntriesAsync([{ matchKey: 'a', endedAt: 1 }, { matchKey: 'b', endedAt: 2 }]),
    store.upsertCareerEntriesAsync([JSON.parse('{"matchKey":"a","endedAt":4,"rows":[{"__proto__":{},"prototype":1,"constructor":2,"score":3}]}'),
      { matchKey: ' ' }, { matchKey: 'x', data: '界'.repeat(6000) }]),
  ]);
  assert.deepEqual((await store.loadCareerLedgerAsync()).entries, [
    { matchKey: 'a', endedAt: 4, rows: [{ score: 3 }] }, { matchKey: 'b', endedAt: 2 },
  ]);
  fs.writeFileSync(path.join(env.defaultDir, 'career-ledger.json'), '{');
  assert.deepEqual(store.loadCareerLedger().entries, []);
});

test('async directory migration merges career ledgers and keeps both files on reset', async (t) => {
  const env = makeTempEnv(t);
  const store = createReportStore(env);
  store.setCustomDirectory(env.customDir, { migrate: false });
  store.upsertCareerEntries([{ matchKey: 'destination', endedAt: 1 }, { matchKey: 'both', endedAt: 2 }]);
  store.resetDirectory();
  store.upsertCareerEntries([{ matchKey: 'source', endedAt: 3 }, { matchKey: 'both', endedAt: 4 }]);
  await store.setCustomDirectoryAsync(env.customDir);
  const entries = store.loadCareerLedger().entries;
  assert.deepEqual(entries.map(e => e.endedAt), [4, 3, 1]);
  await store.resetDirectoryAsync();
  assert.equal(store.loadCareerLedger().entries.length, 2);
  await store.setCustomDirectoryAsync(env.customDir, { migrate: false });
  assert.deepEqual(store.loadCareerLedger().entries, entries);
});

test('report-store IPC gates operations before accessing reports, shell or dialogs', async (t) => {
  const { userDataDir, defaultDir, customDir } = makeTempEnv(t);
  const handlers = new Map();
  const opened = [];
  let choices = 0;
  const trusted = {};
  const installed = installReportStore({
    app: { getPath: () => userDataDir }, defaultDirOverride: defaultDir,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
    isTrustedSender: event => event === trusted,
    shell: { openPath: async dir => { opened.push(dir); return ''; } },
    dialog: { showOpenDialog: async () => { choices++; return { filePaths: [customDir] }; } },
  });
  const call = (name, event, ...args) => handlers.get('report-store-' + name)(event, ...args);
  const record = sampleRecord(1, 1732780100000);
  const denied = { ok: false, error: 'untrusted' };
  const entries = [{ matchKey: 'one', endedAt: 1 }];
  assert.deepEqual(call('career-upsert', {}, entries), denied);
  assert.deepEqual(call('career-upsert', trusted, entries), { ok: true, count: 1, dir: defaultDir });
  assert.equal(call('career-load', {}), null);
  assert.deepEqual(call('career-clear', {}), denied);
  assert.deepEqual(call('career-load', trusted), { dir: defaultDir, entries });
  assert.deepEqual(call('career-clear', trusted), { ok: true, dir: defaultDir });
  assert.deepEqual(call('career-load', trusted).entries, []);
  t.after(() => {
    installed.dispose();
    assert.equal(handlers.size, 0);
  });
  assert.deepEqual(call('save', {}, record), denied);
  assert.equal(call('load', trusted).records.length, 0);
  const { storageId } = call('save', trusted, record);
  assert.equal(call('load', {}), null);
  assert.deepEqual(call('delete', {}, storageId), denied);
  assert.equal(call('load', trusted).records.length, 1);
  assert.equal(await call('open-dir', {}), false);
  assert.deepEqual(await call('choose-dir', {}), { canceled: true, migratedCount: 0 });
  assert.equal(choices, 0);
  assert.deepEqual(opened, []);
  assert.equal((await call('choose-dir', trusted)).migratedCount, 1);
  assert.equal(call('reset-dir', {}), null);
  assert.equal(await call('open-dir', trusted), true);
  assert.deepEqual(opened, [customDir]);
  assert.equal(call('reset-dir', trusted).config.dir, defaultDir);
  assert.equal(call('delete', trusted, storageId).ok, true);
  assert.equal(call('load', trusted).records.length, 0);
});

test('storageIdFromRecord and filenameFromStorageId sanitize IDs and reject path traversal', () => {
  const id = storageIdFromRecord(sampleRecord(7, 1732780000123));
  assert.equal(id, 'report-1732780000123-7');
  assert.equal(filenameFromStorageId(id), 'report-1732780000123-7.json');
  assert.equal(filenameFromStorageId(`saved:${id}`), 'report-1732780000123-7.json');
  assert.equal(filenameFromStorageId('../escape'), null);
  assert.equal(filenameFromStorageId('report-a/b'), null);
});

test('report-store persists matches atomically across restarts, skips corrupt/demo files, and trims oldest', (t) => {
  const { userDataDir, defaultDir } = makeTempEnv(t);
  const store = createReportStore({ userDataDir, defaultDir, maxReports: 3 });

  // Demo and empty records are skipped cleanly
  assert.equal(store.saveRecord({ ...sampleRecord(1, 1000), key: 'demo:mumu' }).ok, false);
  assert.equal(store.saveRecord(sampleRecord(1, 1000, 0)).ok, false);

  // Save 4 matches -> oldest trimmed down to maxReports=3
  for (let i = 1; i <= 4; i++) {
    const res = store.saveRecord(sampleRecord(i, 1732780000000 + i * 10000, i + 2));
    assert.equal(res.ok, true);
  }
  // Drop a corrupt JSON file into the directory and verify loadRecords ignores it
  fs.writeFileSync(path.join(defaultDir, 'report-9999999999999-bad.json'), '{broken json', 'utf8');

  // Re-instantiate store (simulating fresh app launch / reinstall pointing at Documents)
  const freshStore = createReportStore({ userDataDir, defaultDir, maxReports: 3 });
  const loaded = freshStore.loadRecords();
  assert.equal(loaded.config.isCustom, false);
  assert.equal(loaded.records.length, 3);
  assert.deepEqual(loaded.records.map(r => r.report.match), [4, 3, 2]);
  assert.ok(loaded.records[0].key.startsWith('saved:report-'));
  assert.deepEqual(loaded.records[0].manualNames, { 2: '二号队友' });

  // Delete one saved match
  const delRes = freshStore.deleteRecord(loaded.records[0].key);
  assert.equal(delRes.ok, true);
  assert.equal(freshStore.loadRecords().records.length, 2);
});

test('report-store switches to custom directory with automatic migration and resets cleanly', (t) => {
  const { userDataDir, defaultDir, customDir } = makeTempEnv(t);
  const store = createReportStore({ userDataDir, defaultDir });

  assert.equal(store.saveRecord(sampleRecord(1, 1732780100000)).ok, true);
  assert.equal(store.saveRecord(sampleRecord(2, 1732780200000)).ok, true);

  const switched = store.setCustomDirectory(customDir, { migrate: true });
  assert.equal(switched.migratedCount, 2);
  assert.equal(switched.config.isCustom, true);
  assert.equal(switched.config.dir, path.resolve(customDir));
  assert.equal(switched.records.length, 2);

  // Simulate app restart -> customDir persists via report-storage.json
  const restarted = createReportStore({ userDataDir, defaultDir });
  assert.equal(restarted.getConfig().dir, path.resolve(customDir));
  assert.equal(restarted.getConfig().isCustom, true);
  assert.equal(restarted.loadRecords().records.length, 2);

  // Save a 3rd match exclusively in customDir
  assert.equal(restarted.saveRecord(sampleRecord(3, 1732780300000)).ok, true);
  assert.equal(restarted.loadRecords().records.length, 3);

  // Reset back to defaultDir
  const reset = restarted.resetDirectory();
  assert.equal(reset.config.isCustom, false);
  assert.equal(reset.config.dir, path.resolve(defaultDir));
  assert.equal(reset.records.length, 2);
});

test('report-store async setCustomDirectoryAsync and resetDirectoryAsync migrate and reset cleanly without blocking', async (t) => {
  const { userDataDir, defaultDir, customDir } = makeTempEnv(t);
  const store = createReportStore({ userDataDir, defaultDir, asyncIo: true });

  for (let i = 1; i <= 5; i++) {
    assert.equal((await store.saveRecord(sampleRecord(i, 1732780100000 + i * 1000))).ok, true);
  }
  const switched = await store.setCustomDirectoryAsync(customDir, { migrate: true });
  assert.equal(switched.migratedCount, 5);
  assert.equal(switched.config.isCustom, true);
  assert.equal(switched.config.dir, path.resolve(customDir));
  assert.equal(switched.records.length, 5);

  const reset = await store.resetDirectoryAsync();
  assert.equal(reset.config.isCustom, false);
  assert.equal(reset.config.dir, path.resolve(defaultDir));
  assert.equal(reset.records.length, 5);
});

test('report-store setCustomDirectoryAsync preserves concurrent saveRecord/deleteRecord mutations during migration', async (t) => {
  const { userDataDir, defaultDir, customDir } = makeTempEnv(t);
  const store = createReportStore({ userDataDir, defaultDir, asyncIo: true });

  // Seed 24 initial records + 1 record to delete mid-migration
  const initialIds = [];
  for (let i = 1; i <= 25; i++) {
    const res = await store.saveRecord(sampleRecord(i, 1732780100000 + i * 1000));
    assert.equal(res.ok, true);
    initialIds.push(res.storageId);
  }
  await store.flush();

  // Start async migration and fire concurrent saves & a delete while copying is in progress
  const migratePromise = store.setCustomDirectoryAsync(customDir, { migrate: true });
  const concurrent = [];
  for (let j = 26; j <= 30; j++) {
    concurrent.push(store.saveRecord(sampleRecord(j, 1732780100000 + j * 1000)));
  }
  const deletedId = initialIds[0];
  const deleting = store.deleteRecord(deletedId);
  const concurrentIds = (await Promise.all(concurrent)).map(res => {
    assert.equal(res.ok, true);
    return res.storageId;
  });
  assert.equal((await deleting).ok, true);

  const switched = await migratePromise;
  await store.flush();
  const reloaded = await store.loadRecordsAsync();
  const idSet = new Set(reloaded.records.map(r => r.storageId));

  // All 5 mid-migration writes must be present in customDir and active records
  for (const cid of concurrentIds) {
    assert.equal(idSet.has(cid), true, `missing mid-migration write ${cid}`);
    assert.equal(fs.existsSync(path.join(customDir, `${cid}.json`)), true);
  }
  // Mid-migration delete must not resurrect in customDir
  assert.equal(idSet.has(deletedId), false, 'deleted record must not resurrect after migration');
  assert.equal(fs.existsSync(path.join(customDir, `${deletedId}.json`)), false);
  assert.equal(switched.config.dir, path.resolve(customDir));
  assert.equal(reloaded.records.length, 29);

  // Verify async getConfigAsync returns exact count without sync I/O
  const cfgAsync = await store.getConfigAsync();
  assert.equal(cfgAsync.count, 29);
  assert.equal(cfgAsync.dir, path.resolve(customDir));
});

function seededHistory(t, count = 100, padding = '') {
  const env = { ...makeTempEnv(t), asyncIo: true };
  fs.mkdirSync(env.defaultDir, { recursive: true });
  for (let n = 1; n <= count; n++) {
    const record = sampleRecord(n, n);
    if (padding) record.report.telemetry = { detail: padding };
    // 文件名和内容顺序相反，不能按文件名决定保留哪 100 局。
    const file = `report-${1000 - n}-old.json`;
    fs.writeFileSync(path.join(env.defaultDir, file), JSON.stringify({ schemaVersion: 1, record }));
  }
  return env;
}

async function assertReopened(env, store, expected) {
  await store.flush();
  const live = await store.loadRecordsAsync();
  const reopened = await createReportStore(env).loadRecordsAsync();
  assert.equal(live.config.count, expected.length);
  assert.equal((await store.getConfigAsync()).count, expected.length);
  assert.deepEqual(live.records.map(item => item.report.match), expected);
  assert.deepEqual(reopened, live);
  assert.equal(fs.readdirSync(live.config.dir).filter(f => f.startsWith('report-')).length, expected.length);
}

const latest100 = Array.from({ length: 100 }, (_, i) => 101 - i);

test('full history commits the 101st file before removing the oldest by content', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  await store.warmCacheAsync();
  const rename = fs.renameSync;
  const order = [];
  t.mock.method(fs, 'renameSync', (file, target) => {
    if (target.endsWith('.deleted')) order.push([path.basename(file), fs.existsSync(path.join(env.defaultDir, 'report-101-101.json'))]);
    return rename(file, target);
  });
  const saved = await store.saveRecord(sampleRecord(101, 101));
  assert.equal(saved.ok, true);
  assert.equal(saved.config.count, 100);
  await assertReopened(env, store, latest100);
  assert.deepEqual(order, [['report-999-old.json', true]]);
});

test('ENOSPC during the 101st temporary write preserves all 100 files and permits retry', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  const original = await store.loadRecordsAsync();
  const write = fs.promises.writeFile;
  const fail = t.mock.method(fs.promises, 'writeFile', async (file, data, options) => {
    if (!file.includes('report-101-101.json.')) return write(file, data, options);
    await write(file, data.slice(0, 20), options);
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  });
  const record = sampleRecord(101, 101);
  const saving = store.saveRecord(record);
  assert.equal(await store.flush(), false, 'a restart must not treat a failed pending write as saved');
  const result = await saving;
  fail.mock.restore();
  assert.equal(result.ok, false);
  assert.match(result.error, /ENOSPC/);
  assert.equal(await store.flush(), false, 'a failed write must survive dequeue');
  assert.deepEqual(store.flushSync(), result);
  await assert.rejects(store.setCustomDirectoryAsync(env.customDir), /ENOSPC/);
  assert.equal(store.activeDir(), env.defaultDir);
  assert.deepEqual(await store.loadRecordsAsync(), original);
  await assertReopened(env, store, original.records.map(item => item.report.match));
  assert.equal((await store.saveRecord(record)).ok, true);
  assert.equal(await store.flush(), true);
  await assertReopened(env, store, latest100);
});

test('quit reports a failed synchronous replacement without rotating out a saved game', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  const history = await store.loadRecordsAsync();
  const fail = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('read only'), { code: 'EACCES' });
  });
  const result = store.saveRecord(sampleRecord(101, 101));
  const failed = store.flushSync();
  fail.mock.restore();
  assert.deepEqual(await result, { ok: false, error: 'EACCES' });
  assert.deepEqual(failed, await result);
  assert.equal(await store.flush(), false);
  assert.deepEqual(await store.loadRecordsAsync(), history);
  await assertReopened(env, store, history.records.map(item => item.report.match));
});

test('a queued older success cannot clear a newer oversized snapshot failure', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const first = store.saveRecord(sampleRecord(1, 1, 1));
  const oversized = sampleRecord(1, 1, 15);
  oversized.report.padding = 'x'.repeat(8 * 1024 * 1024);
  const last = store.saveRecord(oversized);
  assert.equal((await first).ok, true);
  assert.deepEqual(await last, { ok: false, error: 'record_too_large' });
  assert.equal(await store.flush(), false);
  assert.equal((await store.saveRecord(sampleRecord(1, 1, 15))).ok, true);
  assert.equal(await store.flush(), true);
  await assertReopened(env, store, [1]);
});

test('only the failed game, its explicit deletion or a clear resolves a failed flush', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const fail = t.mock.method(fs.promises, 'rename', async () => {
    throw Object.assign(new Error('read only'), { code: 'EACCES' });
  });
  for (const n of [1, 2]) assert.equal((await store.saveRecord(sampleRecord(n, n))).error, 'EACCES');
  fail.mock.restore();
  await store.saveRecord(sampleRecord(3, 3));
  await store.deleteRecord('report-1-1');
  assert.equal(await store.flush(), false);
  await store.deleteRecord('report-2-2');
  assert.equal(await store.flush(), true);
  const blocked = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  });
  const saving = store.saveRecord(sampleRecord(4, 4));
  assert.deepEqual(store.flushSync(), { ok: false, error: 'ENOSPC' });
  blocked.mock.restore();
  assert.equal((await saving).ok, false);
  assert.equal((await store.clearRecords()).ok, true);
  assert.equal(await store.flush(), true);
  await assertReopened(env, store, []);
});

async function pauseSecondRead(t, store) {
  const read = fs.promises.readFile;
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const files = [];
  t.mock.method(fs.promises, 'readFile', async (file, options) => {
    if (path.basename(file).startsWith('report-') && path.basename(file) !== 'report-storage.json') {
      files.push(file);
      if (files.length === 2) {
        paused.resolve();
        await resume.promise;
      }
    }
    return read(file, options);
  });
  const warming = store.warmCacheAsync();
  await paused.promise;
  const first = JSON.parse(fs.readFileSync(files[0], 'utf8')).record;
  first.storageId = path.basename(files[0], '.json');
  return { first, warming, resume: resume.resolve };
}

for (const action of ['delete', 'overwrite', 'clear']) {
  test(`warmup does not undo a completed ${action} while the second file is blocked`, async t => {
    const env = seededHistory(t, 3);
    const store = createReportStore(env);
    const { first, warming, resume } = await pauseSecondRead(t, store);
    try {
      const result = await (action === 'delete' ? store.deleteRecord(first.storageId)
        : action === 'clear' ? store.clearRecords()
        : store.saveRecord({ ...first, manualNames: { 2: '修改后' } }));
      assert.equal(result.ok, true);
      await store.flush();
    } finally {
      resume();
    }
    const records = await warming;
    if (action === 'overwrite') {
      assert.equal(records.find(r => r.storageId === first.storageId).manualNames[2], '修改后');
    }
    const expected = action === 'clear' ? [] : [3, 2, 1].filter(n => action !== 'delete' || n !== first.report.match);
    await assertReopened(env, store, expected);
  });
}

test('first save during warmup never exposes a partial history or a count of 101', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  const { warming, resume } = await pauseSecondRead(t, store);
  const saving = store.saveRecord(sampleRecord(101, 101));
  const loading = store.loadRecordsAsync();
  resume();
  const [saved, loaded, warm] = await Promise.all([saving, loading, warming]);
  assert.equal(saved.config.count, 100);
  assert.equal(loaded.config.count, 100);
  assert.deepEqual(loaded.records.map(item => item.report.match), latest100);
  assert.deepEqual(warm, loaded.records);
  await assertReopened(env, store, latest100);
});

test('cold save without an explicit warmup rotates on disk before acknowledging', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  assert.equal((await store.saveRecord(sampleRecord(101, 101))).ok, true);
  assert.equal(fs.readdirSync(env.defaultDir).length, 100);
  await assertReopened(env, store, latest100);
});

test('consecutive snapshots share a disk failure and do not coalesce across deletion', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  await store.warmCacheAsync();
  const fail = t.mock.method(fs.promises, 'writeFile', async () => {
    throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  });
  const rounds = Array.from({ length: 15 }, (_, i) => sampleRecord(1, 1, i + 1));
  const replies = await Promise.all(rounds.map(item => store.saveRecord(item)));
  assert.equal(fail.mock.callCount(), 1);
  fail.mock.restore();
  assert.ok(replies.every(reply => !reply.ok && reply.error === 'ENOSPC'));
  await assertReopened(env, store, []);
  const before = store.saveRecord(rounds[0]);
  const deleted = store.deleteRecord(storageIdFromRecord(rounds[0]));
  const after = store.saveRecord(rounds[14]);
  assert.deepEqual((await Promise.all([before, deleted, after])).map(r => r.config.count), [1, 0, 1]);
  await assertReopened(env, store, [1]);
  assert.equal((await store.loadRecordsAsync()).records[0].report.current, 15);
});

test('a synchronous read during warmup keeps the full set and completes a deferred rotation', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  const { warming, resume } = await pauseSecondRead(t, store);
  await store.saveRecord(sampleRecord(101, 101));
  const loaded = store.loadRecords();
  resume();
  assert.deepEqual(loaded.records.map(item => item.report.match), latest100);
  assert.deepEqual(await warming, loaded.records);
  await assertReopened(env, store, latest100);
});

test('ENOSPC on every copy cannot switch 100 reports to an empty directory', async t => {
  const env = seededHistory(t);
  const store = createReportStore(env);
  const original = await store.loadRecordsAsync();
  const fail = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  t.mock.method(fs.promises, 'copyFile', async () => fail());
  t.mock.method(fs, 'copyFileSync', fail);
  await assert.rejects(store.setCustomDirectoryAsync(env.customDir), { code: 'ENOSPC' });
  assert.throws(() => store.setCustomDirectory(env.customDir), { code: 'ENOSPC' });
  assert.equal(store.activeDir(), env.defaultDir);
  assert.equal(fs.existsSync(path.join(env.userDataDir, 'report-storage.json')), false);
  assert.deepEqual(await createReportStore(env).loadRecordsAsync(), original);
});

test('migration retry replaces an earlier R1 copy with R15 without changing the source on failure', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const { storageId } = await store.saveRecord(sampleRecord(1, 1, 1));
  const rename = fs.promises.rename;
  const fail = t.mock.method(fs.promises, 'rename', async (src, dst) => {
    if (dst.endsWith('report-storage.json')) throw Object.assign(new Error('read only'), { code: 'EACCES' });
    return rename(src, dst);
  });
  await assert.rejects(store.setCustomDirectoryAsync(env.customDir), { code: 'EACCES' });
  fail.mock.restore();
  assert.equal(store.activeDir(), env.defaultDir);
  const dst = path.join(env.customDir, `${storageId}.json`);
  assert.equal(JSON.parse(fs.readFileSync(dst)).record.report.current, 1);
  assert.equal((await store.saveRecord(sampleRecord(1, 1, 15))).ok, true);
  const result = await store.setCustomDirectoryAsync(env.customDir);
  assert.equal(result.records[0].report.current, 15);
  assert.equal(result.config.dir, env.customDir);
  await assertReopened(env, store, [1]);
});

test('editing a teammate on the old R1 cannot overwrite the complete R15 on migration or restart', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  let now = Date.now();
  t.mock.method(Date, 'now', () => ++now);
  const { storageId } = await store.saveRecord(sampleRecord(1, 1, 1));
  await store.setCustomDirectoryAsync(env.customDir);
  const final = sampleRecord(1, 1, 15);
  await store.saveRecord(final);
  const [old] = (await store.resetDirectoryAsync()).records;
  assert.equal(old.report.current, 1);
  assert.equal((await store.saveRecord({ ...old, manualNames: { 2: '改名' } })).ok, true);
  assert.equal((await store.setCustomDirectoryAsync(env.customDir)).records[0].report.current, 15);
  const reopened = await createReportStore(env).loadRecordsAsync();
  assert.equal(reopened.records[0].storageId, storageId);
  assert.deepEqual(reopened.records[0].report, final.report);
  store.resetDirectory();
  assert.equal(store.setCustomDirectory(env.customDir).records[0].report.current, 15);
  await assertReopened(env, store, [1]);
});

test('migration replay keeps an ended match over a concurrent edit to the same round in progress', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const live = sampleRecord(1, 1, 15);
  await store.saveRecord(live);
  await store.setCustomDirectoryAsync(env.customDir);
  await store.saveRecord({ ...live, report: { ...live.report, livePhase: 'end' } });
  const [old] = (await store.resetDirectoryAsync()).records;
  await store.saveRecord(sampleRecord(2, 2));
  const copy = fs.promises.copyFile;
  t.mock.method(fs.promises, 'copyFile', async (src, dst) => {
    await copy(src, dst);
    if (src.endsWith('report-2-2.json')) {
      assert.equal((await store.saveRecord({ ...old, manualNames: { 2: '改名' } })).ok, true);
    }
  });
  const switched = await store.setCustomDirectoryAsync(env.customDir);
  assert.equal(switched.records[1].report.livePhase, 'end');
  await assertReopened(env, store, [2, 1]);
});

test('migration repairs an incomplete destination without overwriting a valid target with corrupt JSON', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const { storageId } = await store.saveRecord(sampleRecord(1, 1, 15));
  fs.mkdirSync(env.customDir, { recursive: true });
  fs.writeFileSync(path.join(env.customDir, `${storageId}.json`), '{"record":');
  assert.equal((await store.setCustomDirectoryAsync(env.customDir)).records[0].report.current, 15);
  fs.writeFileSync(path.join(env.defaultDir, `${storageId}.json`), '{');
  await store.resetDirectoryAsync();
  assert.equal((await store.setCustomDirectoryAsync(env.customDir)).records[0].report.current, 15);
  await assertReopened(env, store, [1]);
});

test('failed save while copying prevents cutover even after the failed operation has left the queue', async t => {
  const env = seededHistory(t, 1);
  const store = createReportStore(env);
  const copy = fs.promises.copyFile;
  t.mock.method(fs.promises, 'copyFile', async (src, dst) => {
    await copy(src, dst);
    const fail = t.mock.method(fs.promises, 'writeFile', async () => {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    });
    assert.equal((await store.saveRecord(sampleRecord(2, 2))).error, 'ENOSPC');
    fail.mock.restore();
  });
  await assert.rejects(store.setCustomDirectoryAsync(env.customDir), { code: 'ENOSPC' });
  assert.equal(store.activeDir(), env.defaultDir);
  await assertReopened(env, store, [1]);
});

test('a failed migration replay keeps the committed source history readable and retryable', async t => {
  const env = seededHistory(t, 2);
  const store = createReportStore(env);
  const first = (await store.loadRecordsAsync()).records[0];
  const copy = fs.promises.copyFile;
  t.mock.method(fs.promises, 'copyFile', async (src, dst, flags) => {
    await copy(src, dst, flags);
    if (src.endsWith(`${first.storageId}.json`)) {
      assert.equal((await store.saveRecord({ ...first, label: '新标题' })).ok, true);
    }
  });
  const rename = fs.promises.rename;
  const deny = t.mock.method(fs.promises, 'rename', async (src, dst) => {
    if (path.dirname(dst) === env.customDir && fs.existsSync(dst)) throw Object.assign(new Error('read only'), { code: 'EACCES' });
    return rename(src, dst);
  });
  const migration = store.setCustomDirectoryAsync(env.customDir);
  assert.equal(store.hasPendingDirectoryTasks(), true);
  await assert.rejects(migration, { code: 'EACCES' });
  assert.equal(store.hasPendingDirectoryTasks(), false);
  deny.mock.restore();
  assert.equal(store.activeDir(), env.defaultDir);
  assert.equal((await store.loadRecordsAsync()).records[0].label, '新标题');
  assert.equal((await store.saveRecord(sampleRecord(3, 3))).ok, true);
  await assertReopened(env, store, [3, 2, 1]);
});

for (const method of ['writeFile', 'rename']) {
  test(`quit flush wins over a delayed ${method} for the same game`, async t => {
    const env = seededHistory(t, 0);
    const store = createReportStore(env);
    await store.warmCacheAsync();
    const execute = fs.promises[method];
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    t.mock.method(fs.promises, method, async (...args) => {
      started.resolve();
      await resume.promise;
      return execute(...args);
    });
    const first = store.saveRecord(sampleRecord(1, 1, 1));
    await started.promise;
    const last = store.saveRecord(sampleRecord(1, 1, 15));
    store.flushSync();
    resume.resolve();
    assert.equal((await first).ok, true);
    assert.equal((await last).ok, true);
    assert.equal((await store.loadRecordsAsync()).records[0].report.current, 15);
    await assertReopened(env, store, [1]);
  });
}

test('late unlink cannot remove the same game written on quit even when recovery would hit ENOSPC', async t => {
  const env = seededHistory(t, 0);
  const store = createReportStore(env);
  const { storageId } = await store.saveRecord(sampleRecord(1, 1, 1));
  const unlink = fs.promises.rm;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs.promises, 'rm', async (file, options) => {
    started.resolve(file);
    await resume.promise;
    return unlink(file, options);
  });
  const deleting = store.deleteRecord(storageId);
  const removedPath = await started.promise;
  const saving = store.saveRecord(sampleRecord(1, 1, 15));
  const flushed = store.flushSync();
  const atQuit = createReportStore(env).loadRecords();
  const denyRecovery = t.mock.method(fs.promises, 'writeFile', async () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  resume.resolve();
  assert.equal((await deleting).ok, true);
  assert.equal((await saving).ok, true);
  assert.equal(atQuit.records[0].report.current, 15);
  assert.equal(await store.flush(), true);
  await assertReopened(env, store, [1]);
  assert.notEqual(removedPath, path.join(env.defaultDir, `${storageId}.json`));
  assert.equal(denyRecovery.mock.callCount(), 0);
  assert.equal(flushed.ok, true);
});

test('a denied cancellation must keep R15 queued behind the outstanding R1 rename', async t => {
  const env = seededHistory(t, 0);
  const app = new (require('node:events').EventEmitter)();
  const quit = Promise.withResolvers();
  app.quit = quit.resolve;
  app.getPath = () => env.userDataDir;
  const store = installReportStore({ app, ipcMain: { handle() {}, removeHandler() {} }, defaultDirOverride: env.defaultDir });
  t.after(() => store.dispose());
  const rename = fs.promises.rename;
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs.promises, 'rename', async (src, dst) => {
    started.resolve(src);
    await resume.promise;
    return rename(src, dst);
  });
  const first = store.saveRecord(sampleRecord(1, 1, 1));
  const tmpPath = await started.promise;
  const last = store.saveRecord(sampleRecord(1, 1, 15));
  const rm = fs.rmSync;
  const deny = t.mock.method(fs, 'rmSync', (file, opts) => {
    if (file === tmpPath) throw Object.assign(new Error('locked'), { code: 'EACCES' });
    return rm(file, opts);
  });
  const flushed = store.flushSync();
  const atQuit = createReportStore(env).loadRecords();
  let prevented = false;
  app.emit('before-quit', { preventDefault() { prevented = true; } });
  deny.mock.restore();
  resume.resolve();
  const replies = await Promise.all([first, last]);
  const reopened = await createReportStore(env).loadRecordsAsync();
  assert.equal(reopened.records[0].report.current, 15);
  assert.deepEqual(flushed, { ok: false, error: 'EACCES' });
  assert.equal(atQuit.records.length, 0);
  assert.ok(replies.every(result => result.ok));
  assert.equal(prevented, true);
  await quit.promise;
  assert.equal(await store.flush(), true);
  await assertReopened(env, store, [1]);
});

for (const phase of ['cutover', 'cutover-denied']) {
  test(`before-quit during ${phase} preserves the queued R15 without a second save`, async t => {
    const env = seededHistory(t, 0);
    const app = new (require('node:events').EventEmitter)();
    const quit = Promise.withResolvers();
    app.quit = () => quit.resolve(createReportStore(env).loadRecords());
    app.getPath = () => env.userDataDir;
    const store = installReportStore({ app, ipcMain: { handle() {}, removeHandler() {} }, defaultDirOverride: env.defaultDir });
    t.after(() => store.dispose());
    await store.saveRecord(sampleRecord(1, 1, 1));
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const execute = fs.promises.rename;
    t.mock.method(fs.promises, 'rename', async (...args) => {
      if (args[1].endsWith('report-storage.json')) {
        started.resolve();
        await resume.promise;
      }
      return execute(...args);
    });
    const earlier = store.setCustomDirectoryAsync(env.customDir);
    await started.promise;
    const last = store.saveRecord(sampleRecord(1, 1, 15));
    if (phase === 'cutover-denied') {
      const rename = fs.renameSync;
      t.mock.method(fs, 'renameSync', (src, dst) => {
        if (dst.endsWith('report-storage.json')) throw Object.assign(new Error('read only'), { code: 'EACCES' });
        return rename(src, dst);
      });
    }
    let prevented = false;
    app.emit('before-quit', { preventDefault() { prevented = true; } });
    const onQuit = prevented ? quit.promise : createReportStore(env).loadRecords();
    resume.resolve();
    const [switched, saved] = await Promise.all([earlier, last]);
    assert.equal(prevented, phase === 'cutover-denied');
    assert.equal(switched.config.dir, env.customDir);
    assert.equal(saved.ok, true);
    const reopened = await onQuit;
    assert.equal(reopened.config.dir, env.customDir);
    assert.equal(reopened.records[0].report.current, 15);
    await assertReopened(env, store, [1]);
  });
}

test('async IPC returns full reports and a failed replacement can be retried', async t => {
  const { userDataDir, defaultDir, customDir } = makeTempEnv(t);
  const handlers = new Map();
  const store = installReportStore({
    app: { getPath: () => userDataDir, on() {} }, defaultDirOverride: defaultDir,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) },
    dialog: { showOpenDialog: async () => ({ filePaths: [customDir] }) },
  });
  t.after(() => store.dispose());
  const invoke = (name, ...args) => handlers.get(`report-store-${name}`)({}, ...args);
  const record = { ...sampleRecord(4, 4, 15), manualSelfSeat: 2 };
  record.report.telemetry = { operators: [{ totalDamage: 700 }] };
  assert.equal((await invoke('save', record)).ok, true);
  const initial = await invoke('load');
  assert.deepEqual(initial.records[0].report, record.report);
  assert.equal(initial.records[0].manualSelfSeat, 2);
  assert.deepEqual((await invoke('choose-dir', { migrate: true })).records, initial.records);
  assert.deepEqual((await invoke('reset-dir')).records, initial.records);
  const reject = t.mock.method(fs.promises, 'rename', async () => {
    throw Object.assign(new Error('read only'), { code: 'EACCES' });
  });
  const updated = { ...record, label: '更新' };
  const failed = await invoke('save', updated);
  reject.mock.restore();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /EACCES/);
  assert.deepEqual(await invoke('load'), initial);
  assert.deepEqual(await createReportStore({ userDataDir, defaultDir, asyncIo: true }).loadRecordsAsync(), initial);
  assert.equal((await invoke('save', updated)).ok, true);
  assert.equal((await invoke('load')).records[0].label, '更新');
});

test('round updates during a real copy, flush and synchronous quit keep the final snapshot', async t => {
  const env = seededHistory(t, 4);
  const store = createReportStore(env);
  const old = (await store.loadRecordsAsync()).records[0];
  const copy = fs.promises.copyFile;
  const copied = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.mock.method(fs.promises, 'copyFile', async (src, dst, flags) => {
    await copy(src, dst, flags);
    if (src.endsWith(`${old.storageId}.json`)) {
      copied.resolve();
      await resume.promise;
    }
  });
  const switching = store.setCustomDirectoryAsync(env.customDir, { migrate: true });
  await copied.promise;
  const round = n => ({ ...sampleRecord(4, 4, n), storageId: old.storageId });
  const saves = Array.from({ length: 14 }, (_, i) => store.saveRecord(round(i + 1)));
  const removing = store.deleteRecord('report-999-old');
  resume.resolve();
  await store.flush();
  const switched = await switching;
  assert.equal(switched.config.dir, env.customDir);
  assert.ok((await Promise.all([...saves, removing])).every(result => result.ok));
  assert.equal((await store.loadRecordsAsync()).records[0].report.current, 14);
  const final = store.saveRecord(round(15));
  store.flushSync();
  assert.equal((await final).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(env.customDir, `${old.storageId}.json`))).record.report.current, 15);
  await assertReopened(env, store, [4, 3, 2]);
});

test('heavy warmup yields between reads, skips corrupt and oversized files and reuses the complete cache', async t => {
  const env = seededHistory(t, 100, 'x'.repeat(120 * 1024));
  fs.writeFileSync(path.join(env.defaultDir, 'report-bad.json'), '{');
  fs.writeFileSync(path.join(env.defaultDir, 'report-large.json'), JSON.stringify({
    ...sampleRecord(110, 110), extra: 'x'.repeat(8 * 1024 * 1024),
  }));
  const read = fs.promises.readFile;
  const files = [];
  let beats = 0;
  let longestBatch = 0;
  let lastCount = 0;
  let heartbeat;
  function beat() {
    longestBatch = Math.max(longestBatch, files.length - lastCount);
    lastCount = files.length;
    if (lastCount > 0) beats++;
    heartbeat = setImmediate(beat);
  }
  t.mock.method(fs.promises, 'readFile', async (file, options) => {
    const raw = await read(file, options);
    if (path.dirname(file) === env.defaultDir) files.push(path.basename(file));
    return raw;
  });
  const store = createReportStore(env);
  beat();
  try {
    const [, loaded] = await Promise.all([store.warmCacheAsync(), store.loadRecordsAsync()]);
    assert.equal(loaded.records.length, 100);
    assert.equal(loaded.records[0].report.telemetry.detail.length, 120 * 1024);
    assert.deepEqual(await store.loadRecordsAsync(), loaded);
  } finally {
    clearImmediate(heartbeat);
  }
  assert.equal(files.includes('report-large.json'), false);
  assert.equal(files.length, 101);
  assert.ok(beats > 10 && longestBatch <= 8, `beats=${beats}, longest batch=${longestBatch}`);
});

test('prewarmed filesystem responses still yield to the main loop during parsing', async t => {
  const env = seededHistory(t, 100, 'x'.repeat(120 * 1024));
  const raw = new Map(fs.readdirSync(env.defaultDir).map(file => {
    const full = path.join(env.defaultDir, file);
    return [full, fs.readFileSync(full, 'utf8')];
  }));
  const read = fs.promises.readFile;
  const stat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async file => raw.has(file) ? { size: raw.get(file).length } : stat(file));
  const batches = [0];
  t.mock.method(fs.promises, 'readFile', async (file, options) => {
    if (!raw.has(file)) return read(file, options);
    if (batches.at(-1) === 0) setImmediate(() => batches.push(0));
    batches[batches.length - 1]++;
    return raw.get(file);
  });
  const store = createReportStore(env);
  assert.equal((await store.loadRecordsAsync()).records.length, 100);
  assert.ok(Math.max(...batches) <= 8, `reads per turn: ${batches}`);
});
