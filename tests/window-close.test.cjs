// 青逝痕 Tenkinoko 制作
const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { installWindowCloseIpc } = require('../electron/window-close.cjs');

function fixture(closeBehavior) {
  const ipc = new Map();
  const log = [];
  let minimized = false;
  const layoutState = { closeBehavior };
  const mainWindow = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    minimize() { minimized = true; log.push('minimize'); },
    webContents: { isDestroyed: () => false, send: (type) => log.push(type) },
  });
  const trusted = {};
  installWindowCloseIpc({
    ipcMain: { handle: (type, handler) => ipc.set(type, handler) },
    mainWindow, isTrustedMainSender: (event) => event === trusted, layoutState,
    persistWindowLayout: () => log.push('save'), quit: () => log.push('quit'),
  });
  return { log, layoutState, mainWindow, call: (type, payload, event = trusted) => ipc.get(type)(event, payload) };
}

test('only the custom title bar uses the close preference, even when minimized', () => {
  for (const behavior of ['ask', 'minimize', 'quit', 'obsolete']) {
    const { mainWindow, call, log } = fixture(behavior);
    call('window-controls-close');
    assert.deepEqual(log, [['quit', 'minimize'].includes(behavior) ? behavior : 'window-close-requested']);
    log.length = 0;
    mainWindow.emit('close', { preventDefault: () => log.push('intercept') });
    assert.deepEqual(log, []);
  }
});

test('cancel is inert, remember applies to ×, explicit quit leaves that preference intact', () => {
  const { call, log, layoutState } = fixture('ask');
  call('window-close-respond', { action: 'cancel', remember: true });
  assert.equal(call('window-close-respond', { action: 'invalid', remember: true }), false);
  assert.deepEqual(log, []);
  call('window-close-respond', { action: 'minimize', remember: true });
  call('window-controls-close');
  call('window-close-respond', { action: 'quit', remember: false });
  assert.equal(layoutState.closeBehavior, 'minimize');
  assert.deepEqual(log, ['save', 'minimize', 'quit']);
  assert.deepEqual(call('window-close-set-pref', 'invalid'), { closeBehavior: 'ask' });
  assert.deepEqual(call('window-close-get-pref'), { closeBehavior: 'ask' });
});

test('untrusted senders and destroyed windows cannot choose, save or trigger an action', () => {
  const { call, mainWindow, log, layoutState } = fixture('quit');
  assert.deepEqual(call('window-close-get-pref', undefined, {}), { closeBehavior: 'ask' });
  call('window-close-set-pref', 'minimize', {});
  assert.equal(call('window-controls-close', undefined, {}), false);
  assert.equal(call('window-close-respond', { action: 'quit', remember: true }, {}), false);
  mainWindow.isDestroyed = () => true;
  assert.equal(call('window-controls-close'), false);
  assert.equal(call('window-close-respond', { action: 'minimize' }), false);
  assert.deepEqual(log, []);
  assert.equal(layoutState.closeBehavior, 'quit');
});
