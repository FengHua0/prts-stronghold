import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

// 使用独立 Chromium profile 验证真实配额和跨重载持久化，不替换 Storage 方法。
const checkStorage = String.raw`function checkStorage(reloaded) {
  const { sample, listPresets, savePreset, deletePreset, pack, simulate } = window.calc;
  const key = 'prts:fun-tool:fun-calculators:seq1:v1:stacks';
  const check = (ok, name) => { if (!ok) throw Error(name); };
  const state = sample('stacks', 7), title = '双空弦 <测试> "本地"';
  if (!reloaded) {
    check(!listPresets('stacks').length, 'empty');
    check(savePreset(state, title) === 'saved', 'save');
    check(savePreset(state, title) === 'conflict', 'confirmation');
    state.base.preciShip = 1;
    check(savePreset(state, title, true) === 'saved', 'replace');
    check(savePreset(sample('aegir'), title) === 'saved', 'other tool');
    check(localStorage.getItem(key) === JSON.stringify([pack(state, title)]), 'only inputs');
    return;
  }
  const [restored] = listPresets('stacks');
  check(restored.title === title && simulate(restored).sets.preciShip.end === 89, 'reload');
  const raw = localStorage.getItem(key);
  localStorage.setItem(key, '{broken');
  check(!listPresets('stacks').length, 'invalid JSON');
  localStorage.setItem(key, JSON.stringify([null, {}, ...JSON.parse(raw), pack(sample('aegir'))]));
  check(listPresets('stacks').length === 1, 'bad rows and wrong tool');
  localStorage.setItem(key, raw);
  // 逐级压缩填充块，直到剩余空间不足一条阵容。
  for (const size of [1024 * 1024, 16384, 256]) {
    const chunk = 'x'.repeat(size);
    for (let i = 0; i < 128; i++) {
      try { localStorage.setItem('fill:' + size + ':' + i, chunk); }
      catch (e) { check(e.name === 'QuotaExceededError', e.name); break; }
    }
  }
  check(savePreset(state, '不能落盘') === 'failed', 'quota failure');
  check(localStorage.getItem(key) === raw, 'previous plan intact');
  check(deletePreset('stacks', title) && !listPresets('stacks').length, 'remove');
  check(listPresets('aegir').length === 1, 'separate namespaces');
  return 'storage-ok';
}`;

test('真实 Electron localStorage：覆盖确认、重载、损坏隔离、配额失败保留原值', { timeout: 90000 }, () => {
  const work = resolve('work');
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, 'fc-'));
  try {
    buildSync({
      entryPoints: [resolve('src/desktop/funCalc/index.ts')], outfile: join(dir, 'calc.js'),
      bundle: true, format: 'iife', globalName: 'calc', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    });
    writeFileSync(join(dir, 'index.html'), '<meta charset="utf-8"><script src="calc.js"></script>');
    const main = join(dir, 'test.cjs');
    writeFileSync(main, `
      const { app, BrowserWindow } = require('electron');
      const path = require('node:path');
      app.setPath('userData', path.join(__dirname, 'profile'));
      app.disableHardwareAcceleration();
      app.whenReady().then(async () => {
        const win = new BrowserWindow({show:false, webPreferences:{offscreen:true}});
        const check = ${JSON.stringify(checkStorage)};
        for (const reload of [false, true]) {
          await win.loadFile(path.join(__dirname, 'index.html'));
          console.log(await win.webContents.executeJavaScript('(' + check + ')(' + reload + ')'));
        }
        app.exit(0);
      }).catch(e => { console.error(e); app.exit(1); });
    `);
    const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
    const proc = spawnSync(createRequire(import.meta.url)('electron'), [main], {
      env, windowsHide: true, timeout: 60000, encoding: 'utf8',
    });
    assert.equal(proc.status, 0, String(proc.error) + proc.stderr + proc.stdout);
    assert.match(proc.stdout, /storage-ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
