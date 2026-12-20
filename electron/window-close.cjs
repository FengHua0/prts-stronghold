// 青逝痕 Tenkinoko 制作
const normalizeCloseBehavior = (value) => (value === 'minimize' || value === 'quit' ? value : 'ask');

// 只有应用自己的 × 读取偏好。系统关闭、Alt+F4 和退出流程都走 BrowserWindow 原有的关闭与清理。
function installWindowCloseIpc({ ipcMain, mainWindow, isTrustedMainSender, layoutState, persistWindowLayout, quit }) {
  const readPref = () => ({ closeBehavior: normalizeCloseBehavior(layoutState.closeBehavior) });
  const setPref = (behavior) => {
    layoutState.closeBehavior = normalizeCloseBehavior(behavior);
    persistWindowLayout();
  };
  const perform = (action) => {
    if (action === 'minimize' && !mainWindow.isMinimized()) mainWindow.minimize();
    if (action === 'quit') quit();
    return true;
  };

  ipcMain.handle('window-close-get-pref', (event) => isTrustedMainSender(event) ? readPref() : { closeBehavior: 'ask' });
  ipcMain.handle('window-close-set-pref', (event, behavior) => {
    if (!isTrustedMainSender(event)) return { closeBehavior: 'ask' };
    setPref(behavior);
    return readPref();
  });
  ipcMain.handle('window-controls-close', (event) => {
    if (!isTrustedMainSender(event) || mainWindow.isDestroyed()) return false;
    const { closeBehavior } = readPref();
    if (closeBehavior !== 'ask') return perform(closeBehavior);
    if (mainWindow.webContents.isDestroyed()) return false;
    mainWindow.webContents.send('window-close-requested');
    return true;
  });
  ipcMain.handle('window-close-respond', (event, payload) => {
    if (!isTrustedMainSender(event) || mainWindow.isDestroyed()) return false;
    const action = payload?.action;
    if (action !== 'minimize' && action !== 'quit') return action === 'cancel';
    if (payload.remember === true) setPref(action);
    return perform(action);
  });
}

module.exports = { installWindowCloseIpc, normalizeCloseBehavior };
