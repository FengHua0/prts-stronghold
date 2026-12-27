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
    fs.mkdirSync(work, { recursive: true });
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
      { env, windowsHide: true, timeout: 140000 });
    if (result.error) throw result.error;
    const report = fs.readFileSync(path.join(dir, 'result.txt'), 'utf8');
    assert.equal(result.status, 0, report);
    assert.match(report, /passed/);
    t.diagnostic(report);
  }
  module.exports = runElectron;
  if (require.main === module) {
    require('node:test').test('活动中心：主窗、手机四主题三字号与广场、悬浮模式隔离', { timeout: 150000 }, t => runElectron(t));
  }
  return;
}

const { app, BrowserWindow, net, protocol, session } = require('electron');
const dir = process.env.AC_DIR;
const probe = path.join(dir, 'probe.js');
const probeOnly = fs.existsSync(probe);
let stage = 'startup';
app.setPath('userData', dir);
app.setPath('sessionData', dir);
protocol.registerSchemesAsPrivileged([{ scheme: 'prts', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function finish(error) {
  const report = probeOnly ? 'Center hook probe passed'
    : `${require('../dist/product.json').id}: 24 offline layouts, 24 artwork layouts, menu, signup, prize, results, overlay and plaza exclusion passed`;
  fs.writeFileSync(path.join(dir, 'result.txt'), error ? `${stage}: ${error.stack}` : report);
  app.exit(error ? 1 : 0);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
setTimeout(() => finish(new Error('Electron layout timeout')), 115000);
app.whenReady().then(async () => {
  protocol.handle('prts', request => {
    const url = new URL(request.url);
    if (probeOnly) return new Response('<div id="app"></div>', { headers: { 'Content-Type': 'text/html' } });
    const root = path.resolve(__dirname, url.host === 'plaza' ? '../dist-plaza' : '../dist');
    const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  const requests = [];
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, ({ url }, done) => {
    if (new URL(url).pathname === '/v1/activities') requests.push(new URL(url).search);
    done({ cancel: true });
  });
  const win = new BrowserWindow({
    width: 1280, height: 800, show: false, frame: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = code => {
    stage = `${win.webContents.getURL()} ${code.slice(0, 90)}`;
    return win.webContents.executeJavaScript(code);
  };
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
  const announcement = 'button[aria-label^="公告中心"]';
  const dialog = '.ac-dialog[open]';
  const click = selector => js(`document.querySelector('${selector}').click()`);
  const escape = () => js(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',cancelable:true}))`);
  for (const [target, width, height] of [['app/', 1280, 800], ['app/?mobile=1', 360, 640], ['plaza/', 1280, 800], ['plaza/', 360, 640]]) {
    requests.length = 0;
    win.setContentSize(width, height);
    await win.loadURL(`prts://${target}`);
    await until(`!!document.querySelector('${announcement}')`);
    assert.equal(await js(`performance.getEntriesByType('resource').some(r=>/ActivityCenterModal|closure-(std|christmas|newyear|anniversary)/.test(r.name))`), false);
    if (target.startsWith('plaza')) {
      assert.deepEqual(requests, []);
      assert.equal(await js(`!!document.querySelector('${entry}, .ac-dialog')`), false);
      assert.equal(await js(`document.querySelector('${announcement}').nextElementSibling.matches('.p-account-btn')`), true);
      continue;
    }
    assert.equal(await js(`document.querySelector('${entry}').previousElementSibling.matches('${announcement}')`), true, target);
    assert.equal(await js(`document.querySelector('${entry}').nextElementSibling.textContent.includes('工单')`), true, target);
    await js(`document.querySelector('${entry}').click()`);
    await until(`!!document.querySelector('${dialog} .ac-message button')`);
    assert.deepEqual([...new Set(requests)], ['?guest=1']);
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
        const next = document.querySelector('${entry}').nextElementSibling.getBoundingClientRect();
        if (!button.width || button.right > innerWidth+1 || button.left < 0 || (button.right > next.left+1 && button.bottom > next.top+1)) {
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
    if (width < 768) {
      await click('button[aria-label^="打开菜单"], button[aria-label="打开系统菜单"]');
      await until(`!!document.querySelector('.m-sysmenu-card')`);
      await js(`[...document.querySelectorAll('.m-sysmenu-item')].find(el=>el.textContent.includes('活动中心')).click()`);
      await until(`!document.querySelector('.m-sysmenu-card') && !!document.querySelector('${dialog} .ac-tabs')`);
    }
  }
  await win.loadURL('prts://app/?mobile=1&open=activity');
  await until(`!!document.querySelector('${dialog} .ac-tabs') && !location.search.includes('open=')`);
  requests.length = 0;
  await win.loadURL('prts://app/?mobile=1&overlay=1&open=activity');
  await until(`!!document.querySelector('.mlite-root[data-overlay="1"], .mobile-app.is-overlay')`);
  assert.equal(await js(`!!document.querySelector('${entry}, .ac-dialog')`), false);
  assert.deepEqual(requests, []);

  // 独立素材夹具：校验真实打包图片、遮罩下的最差文字对比度，以及长标题换行。
  for (const [target, width, height] of [['app/', 1280, 800], ['app/?mobile=1', 360, 640]]) {
    win.setContentSize(width, height);
    await win.loadURL(`prts://${target}`);
    await until(`!!document.querySelector('${entry}')`);
    await js(`(() => {
      const activities = ['元旦迎新特别活动 · 第一期', '冬日礼物', '周年感谢祭', '每日福利', '每周抽奖'].map((title, i) => ({
        id:'art-'+i,title,summary:'活动摘要',rulesMd:'每人一次',prizeName:'兑换券',prizeCount:2,entryCount:0,
        startsAt:'2026-12-21T00:00:00Z',endsAt:'2026-12-31T00:00:00Z',status:'published'
      }));
      window.fetch = async url => new URL(url,location.href).pathname === '/v1/activities'
        ? Response.json({serverTime:'2026-12-24T00:00:00Z',activities}) : Response.json({}, {status:404});
      window.dispatchEvent(new Event('online'));
    })()`);
    await click(entry);
    await until(`document.querySelectorAll('.ac-list .ac-art img').length === 5`);
    const images = await js(`Promise.all([...document.querySelectorAll('.ac-list img')].map(async img => {
      await img.decode();
      return [img.src.match(/closure-(std-[12]|christmas|newyear|anniversary)-/)[1], img.naturalWidth, img.naturalHeight];
    }))`);
    assert.deepEqual(images.sort(), ['anniversary','christmas','newyear','std-1','std-2'].map(name => [name,960,540]));
    const checkArt = async selector => {
      const issues = await js(`(() => {
        const issues = [];
        const rgb = color => color.match(/[0-9.]+/g).map(Number);
        const lum = channels => channels.map(n => n/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
          .reduce((sum,v,i) => sum + v*[.2126,.7152,.0722][i],0);
        for (const theme of ['protocol','ursus','closure','endfield']) for (const fontScale of ['std','lg','xl']) {
          Object.assign(document.documentElement.dataset, {theme,fontScale});
          for (const art of document.querySelectorAll('${selector}')) {
            const box = art.getBoundingClientRect();
            const img = art.querySelector('img');
            if (!box.width || art.scrollWidth > art.clientWidth + 1 || getComputedStyle(img).maskImage === 'none' ||
                img.clientHeight < 100 || img.clientWidth < box.width - 4) issues.push([theme,fontScale,'image',box.width]);
            const bg = rgb(getComputedStyle(art).backgroundColor);
            for (const text of art.querySelectorAll('h3,.ac-status,strong,small')) {
              const rect = text.getBoundingClientRect();
              const x = (rect.right - box.left)/box.width;
              const alpha = .08 + Math.max(0, x - .55) * (.96-.08)/.15;
              const contrast = (lum(rgb(getComputedStyle(text).color))+.05)/(lum(bg.map(v=>v*(1-alpha)+255*alpha))+.05);
              if (contrast < 4.5 || !Number.isFinite(contrast) || rect.bottom > box.bottom + 1 || text.scrollWidth > text.clientWidth + 1)
                issues.push([theme,fontScale,text.tagName,x,contrast]);
            }
          }
        }
        return issues;
      })()`);
      assert.deepEqual(issues, [], `${target} ${selector}: ${JSON.stringify(issues.slice(0, 4))}`);
    };
    await checkArt('.ac-list .ac-art');
    await click('.ac-list button');
    await until(`document.querySelector('.ac-heading img')?.naturalWidth === 960`);
    assert.equal(await js(`document.querySelector('.ac-heading img').src === document.querySelector('.ac-list img').src`), true);
    await checkArt('.ac-heading');
  }

  // 另起页面跑隔离交互，外网仍全部封锁；不将模拟结果计入上面的无预设布局验收。
  await win.loadURL('prts://app/?mobile=1');
  await until(`!!document.querySelector('${entry}')`);
  await js(`(() => {
    const base = {
      title:'第一期',id:'first',summary:'报名活动',rulesMd:'报名后统一开奖',prizeName:'兑换券',prizeCount:5,
      entryCount:2,startsAt:'2026-12-21T00:00:00Z',endsAt:'2026-12-30T00:00:00Z',createdAt:'2026-12-20T00:00:00Z',
      status:'published',stockSufficient:false,registerBefore:null,drawnAt:null
    };
    const serverTime = '2026-12-24T00:00:00Z';
    const account = { token:'fixture',expiresAt:'2099-12-31T00:00:00Z',user:{id:'fixture',nickname:'测试账号',email:'test@example.invalid'} };
    const win = {...base,id:'win',title:'往期活动',status:'drawn',joined:true,myStatus:'won',drawnAt:serverTime,winners:['博***士'],winnerCount:1};
    const lost = {...win,id:'lost',title:'已开奖活动',myStatus:'not_won'};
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
        base,{...base,id:'second',title:'第二期',myStatus:window.entries ? 'entered' : null},...(signed ? [win,lost] : [])
      ]});
      return Response.json({}, {status:404});
    };
    Object.defineProperty(navigator,'clipboard',{ value:{writeText:async()=>{throw new DOMException('denied','NotAllowedError')}} });
    document.execCommand = () => false;
    window.dispatchEvent(new Event('online'));
  })()`);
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
  assert.equal(await js(`document.querySelector('.ac-confirm img').src === document.querySelector('.ac-detail img').src`), true);
  assert.equal(await js(`document.querySelector('.ac-confirm').textContent.includes('test@example.invalid')`), true);
  for (const [w, h] of [[360, 640], [1280, 800], [360, 640]]) {
    win.setContentSize(w, h);
    await js(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    const fit = await js(`(() => {
      const d = document.querySelector('.ac-confirm[open]').getBoundingClientRect();
      const f = document.querySelector('.ac-confirm[open] .ac-actions').getBoundingClientRect();
      return { ok: d.height < innerHeight - 40 && d.top > 10 && Math.abs(d.bottom - f.bottom) <= 4,
        h: Math.round(d.height), ih: innerHeight, top: Math.round(d.top), gap: Math.round(d.bottom - f.bottom) };
    })()`);
    assert.equal(fit.ok, true, `confirm fit ${w}x${h}: ${JSON.stringify(fit)}`);
  }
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
  assert.equal(await js(`document.querySelectorAll('.ac-result-dot').length`), 2);
  await click('.ac-list button:nth-child(4)');
  await until(`document.querySelector('.ac-results')?.textContent.includes('本次未中奖') && document.querySelectorAll('.ac-result-dot').length === 1`);
  assert.equal(await js(`document.querySelector('.ac-results').textContent.includes('博***士')`), true);
  await escape();
  await click('.ac-list button:nth-child(3)');
  await until(`!document.querySelector('.ac-result-dot') && !document.querySelector('[data-unread="activity"]')`);
  assert.equal(await js(`!!document.querySelector('[data-unread="prize"]')`), true);
  await js(`(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      if (new URL(args[0]).pathname === '/v1/activities') {
        window.fetch = fetch;
        await new Promise(resolve => { window.finishList = resolve; });
      }
      return fetch(...args);
    };
  })()`);
  await click('.ac-tabs [aria-label="刷新活动"]');
  await until(`!!window.finishList && !!document.querySelector('.ac-detail .ac-actions button:disabled')`);
  await js(`window.finishList()`);
  await until(`!!document.querySelector('.ac-detail .ac-actions button:enabled')`);
  await click('.ac-detail .ac-actions button');
  await until(`!!document.querySelector('.ac-list button') && !document.querySelector('[data-unread="prize"]')`);
  await until(`!!document.querySelector('.ac-code input')`);
  assert.equal(await js(`document.querySelector('.ac-code input').value.includes('FIXTURE')`), false);
  await js(`navigator.clipboard.writeText = async text => { window.copied = text; }; true`);
  await click('.ac-code [aria-label="复制奖码"]');
  await until(`window.copied === 'FIXTURE-ONLY' && document.querySelector('.ac-body').textContent.includes('奖码已复制')`);
  await js(`navigator.clipboard.writeText = async () => { throw new DOMException('denied','NotAllowedError') }; true`);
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

  finish();
}).catch(finish);
