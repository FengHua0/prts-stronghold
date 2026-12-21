import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatFeedbackVersion, readFeedbackVersion } from './feedbackVersion';
import { checkMobileUpdate, DESKTOP_RECHECK_MS, HOT_UPDATE_POLL_MS, silentCheckDue } from './hotUpdateChecks';

test('四端静默巡检 30 分钟，最近尝试和原生检查都抑制 15 分钟内的补检，旧桥只收无参调用', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  assert.equal(HOT_UPDATE_POLL_MS, 1_800_000);
  assert.equal(DESKTOP_RECHECK_MS, 3500);
  assert.equal(silentCheckDue(now + DESKTOP_RECHECK_MS, 0, new Date(now + 1500).toISOString()), false);
  assert.equal(silentCheckDue(now, 0, null), true);
  assert.equal(silentCheckDue(now, now - 899_999), false);
  assert.equal(silentCheckDue(now, now - 900_000), true);
  assert.equal(silentCheckDue(now, 0, '2026-12-21T11:45:01Z'), false);
  const modes: boolean[] = [];
  const legacy = { check() { assert.equal(arguments.length, 0); modes.push(true); } };
  const current = { ...legacy, checkWithMode(manual: boolean) { modes.push(manual); } };
  for (const bridge of [current, legacy]) {
    checkMobileUpdate(bridge, false);
    checkMobileUpdate(bridge, true);
  }
  assert.deepEqual(modes, [false, true, true, true]);
});

test('工单只取当前运行的界面和内置构建标识，不带待安装版本或其他更新状态', async () => {
  const current = { nativeVersion: '3.3.2', uiVersion: '3.3.2-p3', activeKind: 'stable', builtinBuildId: 'bca09d3fe171bccf' };
  const state = { ...current, stagedUiVersion: '3.3.2-p4', availableUi: { version: '3.3.2-p5' }, mirrorchyan: { status: 'ignored' } };
  let calls = 0;
  const win = await readFeedbackVersion({ electronAPI: { hotUpdate: { getState: async () => { calls++; return state; } } } });
  assert.equal(calls, 1);
  assert.deepEqual(win, { ...current, runtime: 'Windows' });
  assert.equal(formatFeedbackVersion(win), 'Windows · v3.3.2 · 界面 3.3.2-p3 · 构建 bca09d3f');
  const apk = await readFeedbackVersion({ PRTSUpdate: { getState: () => JSON.stringify({ ...state, activeKind: 'pending' }) } });
  assert.deepEqual(apk, { ...current, runtime: 'Android', activeKind: 'pending' });
  assert.match(formatFeedbackVersion(apk), /试运行 3\.3\.2-p3/);
});

test('旧工单不猜版本，旧壳、桥异常和非法字段不影响提交', async () => {
  assert.equal(formatFeedbackVersion({ product: 'sample' }), '');
  assert.deepEqual(await readFeedbackVersion({}), {});
  assert.deepEqual(await readFeedbackVersion({ PRTSUpdate: { getState: () => 'bad' } }), {});
  assert.deepEqual(await readFeedbackVersion({ electronAPI: { hotUpdate: { getState: async () => { throw Error('offline'); } } } }), {});
  const apk = await readFeedbackVersion({ PRTSUpdate: { getState: () => JSON.stringify({
    nativeVersion: '3.3.2', uiVersion: 'invalid-version', activeKind: 'builtin', builtinBuildId: 'invalid-build',
  }) } });
  assert.deepEqual(apk, { runtime: 'Android', nativeVersion: '3.3.2', activeKind: 'builtin' });
  assert.equal(formatFeedbackVersion(apk), 'Android · v3.3.2 · 内置界面');
});
