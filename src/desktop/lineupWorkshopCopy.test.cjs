const path = require('node:path');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
  const test = require('node:test');
  const fs = require('node:fs');
  const workspace = path.resolve(__dirname, '../../work');
  for (const mode of ['pc', 'web']) {
    test(`阵容副本 ${mode}：真实编辑器、输入历史、延迟存图和重开`, () => {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      fs.mkdirSync(workspace, { recursive: true });
      const dir = fs.mkdtempSync(path.join(workspace, 'lc-'));
      try {
        const { status, stdout, stderr, error } = require('node:child_process').spawnSync(
          require('electron'), [__filename, mode, dir], { env, windowsHide: true, encoding: 'utf8', timeout: 120000 },
        );
        assert.ifError(error);
        assert.equal(status, 0, stderr + stdout);
        assert.match(stdout, /workshop copy passed/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.argv[3]);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const source = require('esbuild').buildSync({
      entryPoints: [path.join(__dirname, 'lineupWorkshopCopy.fixture.tsx')],
      bundle: true, write: false, globalName: 'fixture', loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
    }).outputFiles[0].text;
    const win = new BrowserWindow({
      width: 1024, height: 700, show: false,
      webPreferences: { offscreen: true, partition: 'lineup-copy', backgroundThrottling: false },
    });
    const page = win.webContents;
    page.session.protocol.handle('https', request => request.url === 'https://workshop.test/'
      ? new Response('<!doctype html><body></body>', { headers: { 'content-type': 'text/html' } })
      : new Response(null, { status: 404 }));
    for (const phase of ['edit', 'reopen', 'checkImage']) {
      await win.loadURL('https://workshop.test/');
      await page.executeJavaScript(source);
      await page.executeJavaScript(`fixture.${phase}(${process.argv[2] === 'web'})`, true);
    }
    win.destroy();
    console.log('workshop copy passed');
    app.exit(0);
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
