'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');

if (!process.versions.electron) {
  require('node:test').test('公告中心：构建产物离屏验证，禁用外网', { timeout: 150000 }, t => {
    const work = path.resolve(__dirname, '../work');
    const dir = fs.mkdtempSync(path.join(work, 'ann-'));
    t.after(() => {
      if (path.dirname(fs.realpathSync(dir)) === fs.realpathSync(work)) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
    const env = { ...process.env, ANN_APP: require('electron'), ANN_SCRIPT: __filename, ANN_DIR: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const command = `
      $p = Start-Process -FilePath $env:ANN_APP -ArgumentList ('"' + $env:ANN_SCRIPT + '"') -Wait -PassThru -WindowStyle Hidden
      exit $p.ExitCode`;
    const result = require('node:child_process').spawnSync('powershell.exe', ['-NoProfile', '-Command', command],
      { env, windowsHide: true, timeout: 140000 });
    if (result.error) throw result.error;
    const report = fs.readFileSync(path.join(dir, 'result.txt'), 'utf8');
    assert.equal(result.status, 0, report);
    assert.match(report, /passed/);
    t.diagnostic(report);
  });
  return;
}

const { app, BrowserWindow, net, protocol, session } = require('electron');
const dir = process.env.ANN_DIR;
const product = require('../dist/product.json').id;
app.setPath('userData', dir);
app.setPath('sessionData', dir);
protocol.registerSchemesAsPrivileged([{ scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const requests = [];
function finish(error) {
  const text = error ? String(error.stack) : `${product} + plaza: 48 layouts, targeting, lazy load, offline, overlay exclusion; links, storage, activity and session fixtures passed`;
  fs.writeFileSync(path.join(dir, 'result.txt'), text);
  app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Electron timeout')), 115000);
app.whenReady().then(async () => {
  protocol.handle('prts', request => {
    const url = new URL(request.url);
    const root = path.resolve(__dirname, url.host === 'plaza' ? '../dist-plaza' : '../dist');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, ({ url }, done) => {
    if (new URL(url).pathname === '/v1/announcements') requests.push(new URL(url).search);
    done({ cancel: true });
  });
  const win = new BrowserWindow({ width: 1280, height: 800, show: false, frame: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const js = code => win.webContents.executeJavaScript(code);
  const click = selector => js(`document.querySelector('${selector}').click()`);
  const escape = () => js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',cancelable:true}))`);
  async function until(code) {
    const end = Date.now() + 12000;
    do {
      if (await js(code)) return;
      await wait(65);
    } while (Date.now() < end);
    throw new Error(`${win.webContents.getURL()} timeout: ${code}; ${await js('document.body.innerText.slice(0,160)')}`);
  }

  const entry = 'button[aria-label^="公告中心"]';
  const dialog = '.ann-dialog[open]';
  const link = 'https://example.org/notice?id=1&from=center';
  const serverTime = '2026-12-24T00:00:00Z';
  const notice = { id: 'linked', kind: 'activity', title: '活动通知', summary: '', bodyMd: '<img src=x>', pinned: true,
    nonDismissible: false, updatedAt: serverTime, publishedAt: serverTime, expiresAt: null, targetProduct: 'all',
    targetPlatform: 'all', activityId: 'second', actionUrl: link, actionLabel: '活动说明', readAt: null };
  const activity = {id:'first',title:'第一期',summary:'',rulesMd:'',prizeName:'奖品',prizeCount:2,entryCount:0,
    startsAt:'2026-12-21T00:00:00Z',endsAt:'2026-12-31T00:00:00Z',createdAt:serverTime,status:'published',
    stockSufficient:true,registerBefore:null,drawnAt:null};
  for (const [target, width, height, platform] of [['app/',1280,800,'win'], ['app/?mobile=1',360,640,'android'],
    ['plaza/',1280,800,'all'], ['plaza/',360,640,'all']]) {
    requests.length = 0;
    win.setContentSize(width, height);
    await win.loadURL(`prts://${target}`);
    await until(`!!document.querySelector('${entry}')`);
    if (platform === 'all') assert.equal(await js(`!!document.querySelector('button[aria-label^="活动中心"]')`), false);
    assert.equal(await js(`performance.getEntriesByType('resource').some(r=>r.name.includes('AnnouncementCenterModal'))`), false);
    await click(entry);
    await until(`!!document.querySelector('${dialog} .ac-list button') && !!document.querySelector('[aria-label="刷新公告"]:enabled')`);
    assert.deepEqual([...new Set(requests)], [`?product=${platform === 'all' ? 'all' : product}&platform=${platform}`]);
    await js(`Promise.all(document.querySelector('${dialog}').getAnimations().map(a => a.finished)).then(() => true)`);
    const layout = await js(`(() => {
      const colors = new Set(), sizes = new Set(), issues = [];
      const dialog = document.querySelector('${dialog}');
      const entry = document.querySelector('${entry}');
      for (const theme of ['protocol','ursus','closure','endfield']) for (const fontScale of ['std','lg','xl']) {
        Object.assign(document.documentElement.dataset, {theme,fontScale});
        colors.add(getComputedStyle(dialog).backgroundColor);
        sizes.add(getComputedStyle(dialog.querySelector('.ann-tools button')).fontSize);
        const rect = dialog.getBoundingClientRect(), btn = entry.getBoundingClientRect();
        if (rect.width < 260 || rect.height < 240 || rect.left < -1 || rect.right > innerWidth+1 || rect.bottom > innerHeight+1)
          issues.push([theme,fontScale,'dialog',rect.toJSON()]);
        const next = entry.nextElementSibling.getBoundingClientRect();
        if (!btn.width || btn.left < 0 || btn.right > innerWidth+1 || (btn.right > next.left+1 && btn.bottom > next.top+1))
          issues.push([theme,fontScale,'entry',btn.toJSON(),next.toJSON()]);
        for (const el of dialog.querySelectorAll('.ann-tools,.ac-content,.ac-list,.ac-body,button')) {
          if (el.clientHeight && el.scrollWidth > el.clientWidth+1) issues.push([theme,fontScale,el.className,el.scrollWidth,el.clientWidth]);
        }
      }
      return {colors:colors.size,sizes:sizes.size,issues};
    })()`);
    assert.deepEqual(layout, { colors: 4, sizes: 3, issues: [] }, `${target} ${width}: ${JSON.stringify(layout)}`);
    await click('.ann-dialog .ac-list button');
    await until(`!!document.querySelector('.ann-dialog .ac-detail')`);
    assert.equal(await js(`document.querySelector('.ann-dialog .ac-actions').textContent.includes('删除')`), platform === 'win');
    assert.equal(await js(`document.querySelector('.ann-dialog .ac-body').textContent.includes('先导出重要战报')`), platform !== 'win');
    await click('.ann-dialog .ac-actions .ac-primary');
    await until(`!document.querySelector('[data-unread="announcement"]')`);
    if (width < 768) {
      await escape();
      await until(`!!document.querySelector('${dialog}') && !document.querySelector('.ann-dialog .ac-detail')`);
    }
    await escape();
    await until(`!document.querySelector('${dialog}')`);
    if (target === 'plaza/' && width === 360) {
      await click('.wp-notice-close');
      await until(`!document.querySelector('.wp-notice-bar') && !!document.querySelector('${entry}')`);
    }
    if (platform !== 'all') {
      await js(`(() => {
        window.fetch = async url => new URL(url,location.href).pathname === '/v1/announcements'
          ? Response.json({announcements:[${JSON.stringify(notice)}]}) : Response.json({}, {status:404});
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text => { window.copied = text; }}});
        window.dispatchEvent(new Event('online'));
      })()`);
      await until(`!!document.querySelector('[data-unread="announcement"]')`);
      await click(entry);
      await until(`document.querySelector('.ann-dialog .ac-list strong')?.textContent === '活动通知'`);
      await click('.ann-dialog .ac-list button');
      const copy = '.ann-dialog [aria-label="复制链接"]';
      await until(`!!document.querySelector('${copy}')`);
      assert.equal(await js(`!!document.querySelector('.ann-dialog a[href]')`), false);
      await js(`window.fetch = () => new Promise(resolve => window.finishRefresh = resolve); true`);
      await click('.ann-dialog [aria-label="刷新公告"]');
      await until(`!!window.finishRefresh && !!document.querySelector('.ann-tools button:disabled')`);
      assert.equal(await js(`document.querySelectorAll('.ann-tools button:disabled, .ann-dialog .ac-actions button:disabled').length`), 4);
      await js(`window.finishRefresh(Response.json({announcements:[${JSON.stringify(notice)}]}))`);
      await until(`!!document.querySelector('.ann-dialog .ac-actions .ac-primary:enabled')`);
      await click(copy);
      await until(`document.querySelector('.ann-dialog .ac-body [role="status"]')?.textContent === '链接已复制'`);
      assert.equal(await js('window.copied'), link);
      await js(`navigator.clipboard.writeText = async () => { throw new DOMException('denied','NotAllowedError'); };
        document.execCommand = action => { window.legacy = action; return false; }; true`);
      await click(copy);
      await until(`document.querySelector('.ann-dialog .ac-body [role="status"]')?.textContent.includes('手动复制')`);
      assert.deepEqual(await js(`(() => {
        const input = document.querySelector('.ann-dialog input[aria-label="链接地址"]');
        return [window.legacy,input.readOnly,input.value.slice(input.selectionStart,input.selectionEnd)];
      })()`), ['copy', true, link]);
      await js(`(() => {
        const activity = ${JSON.stringify(activity)};
        window.fetch = async url => new URL(url,location.href).pathname === '/v1/activities'
          ? Response.json({serverTime:'${serverTime}',activities:window.available
            ? [activity,{...activity,id:'second',title:'第二期'}] : [activity]})
          : Response.json({announcements:[${JSON.stringify(notice)}]});
      })()`);
      if (platform === 'win') {
        await click('.ann-dialog button.ann-link');
        await until(`document.querySelector('.ac-empty')?.textContent.includes('该活动已下架') && !!document.querySelector('[data-unread="activity"]')`);
        assert.equal(await js(`localStorage.getItem('prts.activity.seen')`), null);
        await click('.ac-empty button');
        await until(`!!document.querySelector('.ac-list button') && !document.querySelector('[data-unread="activity"]')`);
        assert.deepEqual(await js(`JSON.parse(localStorage.getItem('prts.activity.seen'))`), ['first']);
        await escape();
        await until(`!document.querySelector('.ac-dialog')`);
        await click(entry);
        await until(`!!document.querySelector('.ann-dialog button.ann-link')`);
      }
      await js('window.available = true');
      await click('.ann-dialog button.ann-link');
      await until(`document.querySelector('.ac-detail h3')?.textContent === '第二期' && !document.querySelector('.ann-dialog')`);
    }
  }
  const excluded = [['?mobile=1&overlay=1','.mlite-root[data-overlay="1"], .mobile-app.is-overlay']];
  if (product === 'stronghold') excluded.push(['?mumu-demo=1','.mumu-topbar']);
  for (const [query, selector] of excluded) {
    requests.length = 0;
    await win.loadURL('prts://app/' + query);
    await until(`!!document.querySelector('${selector}')`);
    assert.equal(await js(`!!document.querySelector('${entry}')`), false);
    assert.deepEqual(requests, []);
  }

  // 独立的关联活动、删除确认和跨标签会话模拟。不向线上发送请求。
  await win.loadURL('prts://plaza/');
  await until(`!!document.querySelector('${entry}')`);
  await js(`(() => {
    const serverTime = '${serverTime}';
    const row = ${JSON.stringify(notice)};
    window.activityRequests = 0;
    window.switchUser = token => {
      const key = 'stronghold.plaza.auth.v1';
      localStorage.setItem(key, JSON.stringify({token, expiresAt:'2099-01-01T00:00:00Z',
        user:{id:token,nickname:token,email:token+'@example.invalid'}}));
      window.dispatchEvent(new StorageEvent('storage',{key}));
    };
    window.fetch = async (url, init) => {
      const path = new URL(url,location.href).pathname;
      const auth = init?.headers?.Authorization;
      if (path === '/v1/announcements') {
        if (auth === 'Bearer old') return new Promise(resolve => window.completeOld = resolve);
        if (auth === 'Bearer banned') return Response.json({error:'user_banned'},{status:403});
        return Response.json({serverTime,announcements:[{...row,readAt:auth ? serverTime : null}]});
      }
      if (path.startsWith('/v1/activities')) window.activityRequests++;
      return Response.json({}, {status:404});
    };
    window.dispatchEvent(new Event('online'));
  })()`);
  await until(`document.querySelector('.wp-notice-text')?.textContent === '活动通知'`);
  await click('.wp-notice-lead');
  await until(`!!document.querySelector('.ann-dialog .ac-detail .ann-link')`);
  assert.equal(await js(`!!document.querySelector('.ann-dialog .ac-body img')`), false);
  assert.deepEqual(await js(`(() => {
    const a = document.querySelector('.ann-dialog a.ann-link');
    return [a.href,a.target,a.rel,a.textContent,!!document.querySelector('.ann-dialog [aria-label="复制链接"]')];
  })()`), [link, '_blank', 'noopener noreferrer', '活动说明', false]);
  await click('.ann-dialog .ac-actions button');
  await until(`!!document.querySelector('.ac-confirm[open]')`);
  const confirmFit = await js(`(() => {
    const d = document.querySelector('.ac-confirm[open]').getBoundingClientRect();
    const f = document.querySelector('.ac-confirm[open] .ac-actions').getBoundingClientRect();
    return { ok: d.height < innerHeight - 40 && d.top > 10 && Math.abs(d.bottom - f.bottom) <= 4,
      h: Math.round(d.height), ih: innerHeight, top: Math.round(d.top), gap: Math.round(d.bottom - f.bottom) };
  })()`);
  assert.equal(confirmFit.ok, true, `announcement delete confirm fit: ${JSON.stringify(confirmFit)}`);
  await escape();
  await until(`!document.querySelector('.ac-confirm') && !!document.querySelector('.ann-dialog .ac-detail')`);
  assert.equal(await js(`document.querySelector('.ann-dialog .ac-body').textContent.includes('本活动仅限在 PRTS 客户端内参与')`), true);
  assert.equal(await js(`document.querySelector('.ann-dialog button.ann-link').textContent`), '下载客户端');
  await click('.ann-dialog button.ann-link');
  await until(`!!document.querySelector('.wp-dl-dialog-shell[open]') && !document.querySelector('.ac-dialog')`);
  assert.equal(await js(`localStorage.getItem('prts.activity.seen')`), null);
  await escape();
  await until(`!document.querySelector('.wp-dl-dialog-shell')`);
  await js(`switchUser('old')`);
  await until(`!!window.completeOld`);
  await js(`switchUser('new')`);
  await until(`!document.querySelector('[data-unread="announcement"]') && document.querySelector('.wp-notice-text')?.textContent === '活动通知'`);
  await js(`completeOld(Response.json({error:'unauthorized'},{status:401}))`);
  await js(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
  assert.equal(await js(`JSON.parse(localStorage.getItem('stronghold.plaza.auth.v1')).token`), 'new');
  await js(`switchUser('banned')`);
  await until(`!localStorage.getItem('stronghold.plaza.auth.v1') && !!document.querySelector('[data-unread="announcement"]')`);
  await js(`(() => {
    const key = 'prts.announcements.all.all.guest';
    const cache = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key,JSON.stringify({...cache,localRead:['linked']}));
    window.dispatchEvent(new StorageEvent('storage',{key}));
  })()`);
  await until(`!document.querySelector('[data-unread="announcement"]')`);
  assert.equal(await js('window.activityRequests'), 0);
  finish();
}).catch(finish);
