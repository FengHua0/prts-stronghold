'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: wait } = require('node:timers/promises');

// 用当前构建产物做离线冒烟，不写入登录态、活动数据或界面预设。
if (!process.versions.electron) {
  function runElectron(t, probe) {
    const work = path.resolve(__dirname, '../work');
    const dir = fs.mkdtempSync(path.join(work, 'ac-'));
    if (probe) fs.writeFileSync(path.join(dir, 'probe.js'), probe);
    t.after(() => {
      if (path.dirname(fs.realpathSync(dir)) === fs.realpathSync(work)) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
      }
    });
    const env = { ...process.env, AC_APP: require('electron'), AC_SCRIPT: __filename, AC_DIR: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const command = `
      $p = Start-Process -FilePath $env:AC_APP -ArgumentList ('"' + $env:AC_SCRIPT + '"') -Wait -PassThru -WindowStyle Hidden
      exit $p.ExitCode`;
    const result = require('node:child_process').spawnSync('powershell.exe', ['-NoProfile', '-Command', command],
      { env, windowsHide: true, timeout: 85000 });
    if (result.error) throw result.error;
    const report = fs.readFileSync(path.join(dir, 'result.txt'), 'utf8');
    assert.equal(result.status, 0, report);
    assert.match(report, /passed/);
    t.diagnostic(report);
  }
  module.exports = runElectron;
  if (require.main === module) {
    require('node:test').test('活动中心：主窗、手机、广场四主题三字号与悬浮模式隔离', { timeout: 90000 }, t => runElectron(t));
  }
  return;
}

const { app, BrowserWindow, net, protocol, session } = require('electron');
const dir = process.env.AC_DIR;
const probe = path.join(dir, 'probe.js');
const probeOnly = fs.existsSync(probe);
app.setPath('userData', dir);
app.setPath('sessionData', dir);
protocol.registerSchemesAsPrivileged([{ scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function finish(error) {
  const report = probeOnly ? 'Activity hook: background switch and disabled state passed'
    : `${require('../dist/product.json').id} + plaza: 48 layouts, offline retry, auth return, overlay exclusion; isolated signup, prize and vote fixtures passed`;
  fs.writeFileSync(path.join(dir, 'result.txt'), error ? String(error.stack) : report);
  app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Electron layout timeout')), 65000);
app.whenReady().then(async () => {
  protocol.handle('prts', request => {
    const url = new URL(request.url);
    if (probeOnly) return new Response('<div id="app"></div>', { headers: { 'Content-Type': 'text/html' } });
    const root = path.resolve(__dirname, url.host === 'plaza' ? '../dist-plaza' : '../dist');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
  const win = new BrowserWindow({
    width: 1280, height: 800, show: false, frame: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = code => win.webContents.executeJavaScript(code);
  if (probeOnly) {
    await win.loadURL('prts://app/');
    await js(fs.readFileSync(probe, 'utf8'));
    await js('window.run()');
    return finish();
  }
  async function until(code) {
    const end = Date.now() + 9000;
    do {
      if (await js(code)) return;
      await wait(60);
    } while (Date.now() < end);
    throw new Error(`${win.webContents.getURL()} timeout: ${code}; ${await js('document.body.innerText.slice(0, 160)')}`);
  }
  const entry = 'button[aria-label^="活动中心"]';
  const dialog = '.ac-dialog[open]';
  const escape = () => js(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',cancelable:true}))`);
  for (const [target, width, height] of [['app/', 1280, 800], ['app/?mobile=1', 360, 640], ['plaza/', 1280, 800], ['plaza/', 360, 640]]) {
    win.setContentSize(width, height);
    await win.loadURL(`prts://${target}`);
    await until(`!!document.querySelector('${entry}')`);
    assert.equal(await js(`performance.getEntriesByType('resource').some(r=>r.name.includes('ActivityCenterModal'))`), false);
    const neighbor = target.startsWith('plaza') ? '.p-account-btn' : '.d-ticket-top-btn, .m-workbar-ticket-btn';
    assert.equal(await js(`document.querySelector('${entry}').nextElementSibling.matches('${neighbor}')`), true, target);
    await js(`document.querySelector('${entry}').click()`);
    await until(`!!document.querySelector('${dialog} .ac-message button')`);
    await js(`document.querySelector('.ac-message button').click()`);
    await until(`!!document.querySelector('${dialog} .ac-message button')`);
    await js(`Promise.all(document.querySelector('${dialog}').getAnimations().map(a => a.finished)).then(() => true)`);
    const result = await js(`(() => {
      const colors = new Set(), sizes = new Set(), issues = [];
      const dialog = document.querySelector('${dialog}');
      for (const theme of ['protocol','ursus','closure','endfield']) for (const fontScale of ['std','lg','xl']) {
        Object.assign(document.documentElement.dataset, {theme,fontScale});
        const rect = dialog.getBoundingClientRect();
        colors.add(getComputedStyle(dialog).backgroundColor);
        sizes.add(getComputedStyle(dialog.querySelector('.ac-tabs button')).fontSize);
        if (rect.width < 260 || rect.height < 240 || rect.left < -1 || rect.right > innerWidth+1 || rect.bottom > innerHeight+1) {
          issues.push([theme,fontScale,'bounds',rect.toJSON()]);
        }
        const button = document.querySelector('${entry}').getBoundingClientRect();
        if (!button.width || button.right > innerWidth+1 || button.left < 0 || button.right > document.querySelector('${entry}').nextElementSibling.getBoundingClientRect().left+1) {
          issues.push([theme,fontScale,'entry',button.toJSON()]);
        }
        for(const el of dialog.querySelectorAll('.ac-tabs, .ac-content, .ac-message, button')) {
          if (el.scrollWidth > el.clientWidth + 1 || !el.clientHeight) issues.push([theme,fontScale,el.className,el.scrollWidth,el.clientWidth]);
        }
      }
      return {colors: colors.size, sizes: sizes.size, issues};
    })()`);
    assert.deepEqual(result, { colors: 4, sizes: 3, issues: [] }, `${target} ${width}: ${JSON.stringify(result)}`);
    await js(`document.querySelector('.ac-tabs button:nth-child(2)').click()`);
    await until(`!!document.querySelector('.ac-empty .ac-primary')`);
    await js(`document.querySelector('.ac-empty .ac-primary').click()`);
    await until(`!!document.querySelector('dialog[open] .p-auth-modal')`);
    await escape();
    await until(`!document.querySelector('dialog[open] .p-auth-modal') && !!document.querySelector('${dialog} .ac-empty .ac-primary')`);
    await escape();
    await until(`!document.querySelector('${dialog}')`);
  }
  await win.loadURL('prts://app/?mobile=1&overlay=1');
  await until(`!!document.querySelector('.mlite-root[data-overlay="1"], .mobile-app.is-overlay')`);
  assert.equal(await js(`!!document.querySelector('${entry}')`), false);

  // 另起页面跑隔离交互，外网仍全部封锁；不将模拟结果计入上面的无预设布局验收。
  await win.loadURL('prts://app/?mobile=1');
  await until(`!!document.querySelector('${entry}')`);
  await js(`(() => {
    const base = {
      title:'第一期',id:'first',summary:'报名活动',rulesMd:'报名后统一开奖',prizeName:'兑换券',prizeCount:5,
      entryCount:2,startsAt:'2026-12-21T00:00:00Z',endsAt:'2026-12-30T00:00:00Z',createdAt:'2026-12-20T00:00:00Z',
      status:'published',stockSufficient:true,registerBefore:null,drawnAt:null
    };
    const serverTime = '2026-12-24T00:00:00Z';
    const account = { token:'fixture',expiresAt:'2099-12-31T00:00:00Z',user:{id:'fixture',nickname:'测试账号',email:'test@example.invalid'} };
    const win = {...base,id:'win',title:'往期活动',status:'completed',myStatus:'won'};
    window.entries = 0;
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname;
      const signed = init?.headers?.Authorization === 'Bearer fixture';
      if (path === '/v1/auth/login') return Response.json(account);
      if (signed && path === '/v1/activities/second/enter') {
        window.entries++;
        return Response.json({ok:true, duplicate:false, myStatus:'entered', enteredAt:serverTime, serverTime}, {status:201});
      }
      if (signed && path === '/v1/activities/me') return Response.json({serverTime,activities:[win],prizes:[{
        activityId:'win',activityTitle:win.title,prizeName:'兑换券',rewardStatus:'assigned',emailStatus:'failed',
        emailSentAt:null,code:'FIXTURE-ONLY'
      }]});
      if (path === '/v1/activities') return Response.json({serverTime,activities:[
        base,{...base,id:'second',title:'第二期',myStatus:window.entries ? 'entered' : null},...(signed ? [win] : [])
      ]});
      return Response.json({}, {status:404});
    };
    Object.defineProperty(navigator,'clipboard',{ value:{writeText:async()=>{throw new DOMException('denied','NotAllowedError')}} });
  })()`);
  const click = selector => js(`document.querySelector('${selector}').click()`);
  await click(entry);
  await until(`document.querySelectorAll('.ac-list button').length===2`);
  await click('.ac-list button:nth-child(2)');
  await until(`!!document.querySelector('.ac-detail .ac-primary:enabled')`);
  await click('.ac-detail .ac-primary');
  await until(`!!document.querySelector('dialog[open] .p-auth-form')`);
  await js(`(() => {
    const form = document.querySelector('.p-auth-form');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const input of form.querySelectorAll('input')) {
      set.call(input, input.type === 'email' ? 'test@example.invalid' : 'fixture-only');
      input.dispatchEvent(new Event('input', { bubbles:true }));
    }
    form.requestSubmit();
  })()`);
  await until(`!!document.querySelector('.ac-detail .ac-primary:enabled') && !!document.querySelector('[data-unread="prize"]')`);
  assert.equal(await js(`document.querySelector('.ac-detail h3').textContent`), '第二期');
  await click('.ac-detail .ac-primary');
  await until(`!!document.querySelector('.ac-confirm[open]')`);
  assert.equal(await js(`document.querySelector('.ac-confirm').textContent.includes('test@example.invalid')`), true);
  await escape();
  await until(`!document.querySelector('.ac-confirm') && !!document.querySelector('.ac-detail .ac-primary')`);
  assert.equal(await js('window.entries'), 0);
  await click('.ac-detail .ac-primary');
  await until(`!!document.querySelector('.ac-confirm[open]')`);
  await click('.ac-confirm .ac-primary');
  await until(`document.querySelector('.ac-detail .ac-status')?.textContent === '已报名'`);
  assert.equal(await js('window.entries'), 1);
  await escape();
  await until(`!document.querySelector('.ac-detail') && !!document.querySelector('.ac-list')`);
  await click('.ac-tabs button:nth-child(3)');
  await until(`!!document.querySelector('.ac-list button') && !document.querySelector('[data-unread="prize"]')`);
  await click('.ac-list button');
  await until(`!!document.querySelector('.ac-code input')`);
  assert.equal(await js(`document.querySelector('.ac-code input').value.includes('FIXTURE')`), false);
  await click('.ac-code [aria-label="复制奖码"]');
  await until(`document.querySelector('.ac-body').textContent.includes('剪贴板受限')`);
  assert.equal(await js(`(() => {
    const el = document.querySelector('.ac-code input');
    return el.readOnly && el.value === 'FIXTURE-ONLY' && el.selectionStart === 0 && el.selectionEnd === el.value.length
      && !JSON.stringify(localStorage).includes('FIXTURE-ONLY');
  })()`), true);
  await js(`localStorage.removeItem('stronghold.plaza.auth.v1');
    window.dispatchEvent(new StorageEvent('storage', {key:'stronghold.plaza.auth.v1'}))`);
  await until(`!document.querySelector('.ac-code') && !!document.querySelector('.ac-empty .ac-primary')`);

  // 用内置阵容产生真实投票请求，延迟旧账号的成功与 401，验证不会覆盖新账号。
  win.setContentSize(1280, 800);
  await win.loadURL('prts://plaza/');
  await until(`!!document.querySelector('${entry}')`);
  await js(`(() => {
    const id = 'ursus-gravel-machine';
    window.votes = [];
    window.syncs = [];
    window.switchTo = token => {
      const key = 'stronghold.plaza.auth.v1';
      localStorage.setItem(key, JSON.stringify({token, expiresAt:'2099-01-01T00:00:00Z',
        user:{id:token,nickname:token,email:token+'@example.invalid'}}));
      window.dispatchEvent(new StorageEvent('storage', {key}));
    };
    const original = window.fetch;
    window.fetch = async (url, init) => {
      const target = new URL(url, location.href);
      const auth = init?.headers?.Authorization;
      if (target.pathname === '/v1/comps/sync') {
        syncs.push([auth, target.search]);
        return Response.json({serverTime:new Date().toISOString(), items:[], deletedIds:[],
          viewerVotes:{likedIds:[], favoritedIds:auth === 'Bearer old' ? [id] : []}});
      }
      if (target.pathname === '/v1/comps/'+id+'/vote' && auth === 'Bearer old') {
        return new Promise(resolve => votes.push(resolve));
      }
      if (target.pathname === '/v1/activities') return Response.json({serverTime:new Date().toISOString(), activities:[]});
      return original(url, init);
    };
    history.pushState({}, '', '/comp/'+id);
    window.dispatchEvent(new PopStateEvent('popstate'));
    switchTo('old');
  })()`);
  await until(`document.querySelector('.d-fav-header-btn')?.getAttribute('aria-pressed') === 'true'`);
  await click('.d-like-header-btn');
  await click('.d-like-header-btn');
  await until('votes.length === 2');
  await js(`switchTo('new')`);
  await until(`syncs.some(([auth,query]) => auth === 'Bearer new' && !query) &&
    document.querySelector('.d-fav-header-btn')?.getAttribute('aria-pressed') === 'false'`);
  await js(`votes[0](Response.json({ok:true,kind:'upvote',active:true,likeCount:5,favoriteCount:0}));
    votes[1](Response.json({error:'unauthorized'}, {status:401}));
    new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
  assert.equal(await js(`document.querySelector('.d-like-header-btn').getAttribute('aria-pressed')`), 'false');
  assert.equal(await js(`JSON.parse(localStorage.getItem('stronghold.plaza.auth.v1')).token`), 'new');
  finish();
}).catch(finish);
