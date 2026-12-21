const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { core, integrations, inspect } = require('../scripts/check-overlay-baseline.cjs');

test('描框复核区分普通功能、共享入口和核心文件，覆盖暂存区与改名', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-overlay-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' });
  const put = (name, content) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const shared = integrations.find(name => name.endsWith('/OverlayService.java'));
  const rule = 'public/catalog/pc-overlay-rules.json';
  const capture = 'electron/native/window-capture.cpp';
  assert.ok(core.includes(capture) && core.includes(rule) && shared);
  assert.equal(new Set([...core, ...integrations]).size, core.length + integrations.length);
  git('init', '--quiet');
  for (const name of [...core, ...integrations, 'unrelated.txt']) put(name, 'base');
  git('add', '--', ...core, ...integrations, 'unrelated.txt');
  // 以树对象代表基线，不依赖测试机的提交身份或签名设置。
  const base = git('write-tree').trim();
  const verify = (changed, review) => assert.deepEqual(inspect(root, base, env), { core: changed, review });
  verify([], []);
  put('unrelated.txt', 'new');
  verify([], []);
  put(shared, 'menu');
  verify([], [shared]);
  put(rule, 'edited');
  verify([rule], [shared]);
  git('add', '--', rule);
  put(rule, 'base');
  verify([rule], [shared]);
  git('add', '--', rule);
  fs.renameSync(path.join(root, capture), path.join(root, 'moved.cpp'));
  verify([capture], [shared]);
  assert.throws(() => inspect(root, 'missing-reference', env));
});
