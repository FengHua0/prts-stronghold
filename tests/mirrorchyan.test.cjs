const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { cleanupOldPortable } = require('../electron/portable-update.cjs');
const {createMirrorChyan,compareSemver,mergeNative,redactSecrets,githubTarget} = require('../electron/mirrorchyan.cjs');
const exe=Buffer.from('unit test package');
const sha256=crypto.createHash('sha256').update(exe).digest('hex');
function release(product) {
  const name = `PRTS-Stronghold-${product === 'stronghold' ? 'Full' : 'Lite'}-2.1.0-Win64.exe`;
  return { schemaVersion: 1, product, channel: 'stable', platform: 'win', native: {
    version: '2.1.0', size: exe.length, sha256,
    downloadUrl: `https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v2.1.0/${name}`,
  } };
}

test('整包仅接受匹配当前产品、平台、通道、版本的正式附件和有界元数据', () => {
  for (const id of ['stronghold', 'telemetry']) {
    const manifest = release(id);
    const { native } = manifest;
    const resolve = fields => githubTarget({ ...manifest, native: { ...native, ...fields } }, id, '2.0.0');
    const primary = resolve({}).url;
    const cdn = primary.replace('api.', 'cdn.');
    assert.equal(resolve({ relayUrl: cdn }).url, cdn);
    assert.equal(resolve({ relayUrl: cdn + '?secret=bad' }).url, primary);
    assert.equal(githubTarget(manifest,id,'2.1.0'), null);
    for (const fields of [{ product:'unknown' }, { platform:'android' }, { channel:'beta' }]) {
      assert.equal(githubTarget({ ...manifest, ...fields }, id, '2.0.0'), null);
      assert.equal(resolve(fields), null);
    }
    for (const fields of [{ size:undefined }, { size:'12' }, { size:0 }, { size:1.5 }, { size:536870913 },
      { sha256:undefined }, { sha256:'g'.repeat(64) }, { sha256:sha256+'\n' }, { version:'2.1.1' },
      ...['https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest', native.downloadUrl.replace('github.com','example.org'),
        native.downloadUrl.replace('Tenkinoko-Hen','other'), native.downloadUrl.replace('Win64.exe','Android.apk'),
        native.downloadUrl.replace('v2.1.0','v1.0.0'), native.downloadUrl + '?token=x', native.downloadUrl + '#part',
        native.downloadUrl.replace(/Full|Lite/,'wrong')].map(downloadUrl=>({downloadUrl})),
      ...[cdn+'?',cdn+'#',cdn.replace('.top/','.top:443/'),cdn.replace('cdn.', 'me@cdn.'),cdn.replace('cdn.prts325.top','api.arknightsprts.ggff.net')]
        .map(relayUrl=>({relayUrl,downloadUrl:''}))]) assert.equal(resolve(fields), null, JSON.stringify(fields));
  }
});

for (const product of ['stronghold', 'telemetry']) test(`本地 HTTP ${product}：免 CDK 中转、取消重试、拒绝错误包、安装交接`, async t => {
  const { createHotUpdateManager } = require('../electron/hot-update.cjs');
  const manifest = release(product);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
  const hits = [];
  let mode = 'slow', opened = 0;
  const server = require('node:http').createServer((req,res) => {
    hits.push([req.url, req.headers]);
    if (req.url === '/manifest') return res.end(JSON.stringify(manifest));
    if (mode === 'redirect') return res.writeHead(302,{ Location:'/forbidden' }).end();
    if (mode === 'broken') {
      res.writeHead(200, { 'Content-Length':exe.length });
      res.write('a');
      return setTimeout(() => res.destroy(), 10);
    }
    if (mode === 'bad') return res.end(Buffer.alloc(exe.length));
    if (mode === 'slow') return res.write(exe.subarray(0,4));
    res.end(exe);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const handlers = new Map(), frame = {};
  const call = key => handlers.get('hot-update-' + key)({senderFrame:frame});
  const entering = Promise.withResolvers(), finish = Promise.withResolvers();
  const manager = createHotUpdateManager({
    product:{id:product,mirrorchyan:{desktop:{rid:'test'}}}, userDataDir:dir, builtinDistDir:path.join(dir,'dist'),
    nativeVersion:'2.0.0', manifestUrl:base+'/manifest', allowLocalhost:true, retryDelayMs:0,
    app:{ getPath:()=>dir }, shell:{ openPath:async file=>{
      opened++; assert.deepEqual(fs.readFileSync(file),exe); entering.resolve(); return finish.promise;
    } },
    fetchImpl:(raw,init)=>{
      const u = new URL(raw);
      if (u.origin !== base) {
        assert.equal(u.href, githubTarget(manifest,product,'2.0.0').url);
        assert.equal(init.redirect,'manual');
        assert.equal(init.credentials,'omit');
      }
      return fetch(base+u.pathname,init);
    },
  });
  t.after(()=>{ manager.dispose(); server.closeAllConnections(); server.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const ipcMain = {handle:(key,fn)=>handlers.set(key,fn)};
  const trusted = e=>e.senderFrame===frame;
  manager.installHotUpdateIpc(ipcMain,trusted);
  require('../electron/startup-guard.cjs').installRenderModeIpc({
    ipcMain, isTrustedMainSender:trusted, hotUpdate:manager, startupPrefs:{}, isQuitting:()=>false,
    storageManager:{isMigrating:()=>false}, reportStore:{hasPendingDirectoryTasks:()=>false},
  });
  const restart = ()=>handlers.get('render-mode-restart')({senderFrame:frame},'compat');
  assert.equal(handlers.get('hot-update-native-relay')({senderFrame:{}}),undefined);
  assert.equal((await manager.checkForUpdates()).githubRelayAvailable,true);
  const first = call('native-relay');
  for (let i=0;i<100 && !manager.getPublicState().nativeTransfer?.downloadedBytes;i++) await new Promise(r=>setTimeout(r,10));
  assert.equal(manager.getPublicState().nativeTransfer.downloadedBytes,4);
  assert.equal(manager.isDownloadActive(),true);
  assert.match(await restart(),/更新/);
  await call('mirrorchyan-download');
  await call('native-relay');
  assert.equal(hits.length,2);
  call('native-cancel');
  assert.equal(manager.isDownloadActive(),false);
  for (mode of ['bad','broken','redirect']) {
    const state = await call('native-relay');
    assert.equal(state.nativeTransfer.status,'error');
    if (mode==='bad') assert.match(state.nativeTransfer.error,/SHA-256/);
    await call('mirrorchyan-install');
    assert.equal(opened,0);
  }
  mode='ok';
  const ready=await call('native-relay');
  await first;
  assert.equal(ready.nativeTransfer.status,'ready');
  assert.equal(manager.getPublicState().nativeTransfer.status,'ready');
  assert.equal(fs.readdirSync(dir).some(name=>name.endsWith('.part')),false);
  assert.equal(hits.length,6);
  for (const [url,headers] of hits.slice(1)) {
    assert.match(url,/^\/releases\/v2\.1\.0\/[^?]+\.exe$/);
    assert.doesNotMatch(JSON.stringify(headers),/authorization|cookie|cdk|token|range/i);
  }
  const installing=call('mirrorchyan-install');
  await entering.promise;
  assert.equal(manager.isDownloadActive(),true);
  assert.match(await restart(),/更新/);
  finish.resolve('cancel');
  await installing;
  assert.equal(manager.isDownloadActive(),false);
  fs.writeFileSync(path.join(dir,ready.nativeTransfer.stagedFileName),'changed');
  await call('mirrorchyan-install');
  assert.equal(opened,1);
  assert.equal(manager.getPublicState().nativeTransfer.status,'error');
});
const data={version_name:'v2.1.0',filesize:exe.length,release_note:'修复',cdk_expired_time:1800000000,url:'https://cdn.example/download?secret=signature',sha256};
for (const scenario of ['ahead', 'conflict']) test(`整包分源：${scenario} 不阻断免费包，冷启和交接均复验大小`, async t => {
  const { createHotUpdateManager } = require('../electron/hot-update.cjs');
  const manifest = release('stronghold');
  const relay = githubTarget(manifest, manifest.product, '2.0.0');
  const ahead = scenario === 'ahead';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-target-'));
  const handlers = new Map(), opened = [], links = [];
  let tickets = 0, downloads = 0;
  const start = () => {
    const manager = createHotUpdateManager({
      product:{id:manifest.product,mirrorchyan:{desktop:{rid:'test'}}}, userDataDir:dir, builtinDistDir:path.join(dir,'dist'),
      nativeVersion:'2.0.0', manifestUrl:'https://api.prts325.top/manifest', ossManifestBaseUrl:'',
      app:{getPath:()=>dir}, shell:{openPath:async file=>{ opened.push(file); return 'cancel'; }},
      openExternal:async url=>{ links.push(url); },
      fetchImpl:async (address,options)=>{
        const u = new URL(address);
        if (u.pathname === '/manifest') return Response.json(manifest);
        if (u.host === 'mirrorchyan.com') return Response.json({code:0,data:{
          ...data, version_name:ahead ? '2.2.0' : '2.1.0', sha256:'b'.repeat(64), filesize:ahead ? 21 : exe.length,
        }});
        if (address === data.url) {
          tickets++;
          return Response.json({code:7003},{status:403});
        }
        assert.equal(address,relay.url);
        assert.equal(options.credentials,'omit');
        downloads++;
        return new Response(exe);
      },
    });
    manager.installHotUpdateIpc({handle:(key,fn)=>handlers.set(key,fn)},()=>true);
    return manager;
  };
  let manager = start();
  t.after(()=>{ manager.dispose(); fs.rmSync(dir,{recursive:true,force:true}); });
  const call = (key,arg)=>handlers.get('hot-update-'+key)({},arg);
  await manager.checkForUpdates();
  const checked = await call('mirrorchyan-set-cdk','test-only');
  assert.equal(checked.nativeUpdate.version,ahead?'2.2.0':'2.1.0');
  assert.equal(checked.mirrorchyan.canDownload,ahead);
  if (!ahead) assert.match(checked.mirrorchyan.error,/SHA-256.*冲突/);
  const failed = await call('mirrorchyan-download');
  if (ahead) assert.equal(failed.nativeTransfer.errorCode,7003);
  else assert.match(failed.mirrorchyan.error,/SHA-256.*冲突/);
  assert.equal(tickets,ahead?1:0);
  assert.equal(failed.githubRelayAvailable,true);
  assert.equal(failed.githubRelayVersion,'2.1.0');
  assert.equal(await call('open-official',{channel:'github',version:'2.1.0'}),true);
  assert.equal(await call('open-official',{channel:'github',version:'2.1.0/other'}),false);
  assert.deepEqual(links,['https://github.com/Tenkinoko-Hen/prts-stronghold/releases/tag/v2.1.0']);
  const {nativeTransfer:task} = await call('native-relay');
  assert.deepEqual([task.source,task.version,task.status,task.totalBytes],['github','2.1.0','ready',17]);
  assert.deepEqual(fs.readFileSync(path.join(dir,task.stagedFileName)),exe);
  const metaFile = path.join(dir,'hot-update','staged-native.json');
  const meta = JSON.parse(fs.readFileSync(metaFile,'utf8'));
  assert.equal(meta.expectedSize,17);
  manager.dispose();
  manager = start();
  assert.equal((await manager.checkForUpdates()).nativeTransfer.status,'ready');
  await call('mirrorchyan-install');
  assert.equal(opened.length,1);
  manifest.native.size = 18;
  assert.notEqual((await manager.checkForUpdates()).nativeTransfer?.status,'ready');
  await call('mirrorchyan-install');
  assert.equal(opened.length,1);
  assert.equal(fs.existsSync(metaFile),false);
  assert.equal(downloads,1);
  manager.dispose();
  fs.writeFileSync(metaFile,JSON.stringify({...meta,expectedSize:18}));
  manager = start();
  assert.notEqual((await manager.checkForUpdates()).nativeTransfer?.status,'ready');
  await call('mirrorchyan-install');
  assert.equal(opened.length,1);
});
test('冷启只接受当前线路的可信摘要，不用清单的无关 hash 字段恢复高速包', async t => {
  const target = { version:'2.1.0', size:17, hash:sha256 };
  const f = fixture(t,{getTarget:()=>target});
  f.api();
  await f.client.check();
  f.queue.push(new Response(exe));
  assert.equal((await f.client.download()).status,'ready');
  const restored = createMirrorChyan({product:{id:'test'},nativeVersion:'2.0.0',userDataDir:f.dir,
    app:{getPath:()=>f.dir},getTarget:()=>target});
  assert.equal(await restored.revalidate(),false);
  assert.equal(restored.nativeTransfer(),null);
  target.sha256 = sha256;
  assert.equal(await restored.revalidate(),true);
  assert.equal(restored.nativeTransfer().status,'ready');
});
test('刷票途中取消后可立即切中转，旧回调不能恢复票据或覆盖新状态', async t => {
  const refresh = Promise.withResolvers();
  let checks = 0, tickets = 0, free = 0;
  const server = require('node:http').createServer((req,res)=>{
    if (req.url.startsWith('/api/resources/')) {
      if (++checks === 2) return refresh.resolve(res);
      return res.end(JSON.stringify({code:0,data:{...data,url:base+'/ticket'}}));
    }
    if (req.url === '/ticket') {
      tickets++;
      return res.writeHead(410).end();
    }
    free++;
    assert.match(req.url,/^\/releases\/v2\.1\.0\/[^?]+\.exe$/);
    assert.doesNotMatch(JSON.stringify(req.headers),/authorization|cookie|cdk|token/i);
    res.end(exe);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(()=>{server.closeAllConnections(); server.close();});
  const target = githubTarget(release('stronghold'),'stronghold','2.0.0');
  const {client}=fixture(t,{allowLocalhost:true,configOverride:{apiBase:base},fetchImpl:(url,options)=>
    fetch(url===target.url ? base+new URL(url).pathname : url,options)});
  await client.setCdk('local-test');
  const old=client.download();
  const pending=await refresh.promise;
  client.cancel();
  assert.notEqual(client.snapshot().status,'checking');
  await client.downloadRelay(target);
  pending.end(JSON.stringify({code:0,data}));
  await old;
  assert.equal(client.nativeTransfer().status,'ready');
  assert.equal(client.nativeTransfer().source,'github');
  assert.equal(client.snapshot().hasCdk,true);
  assert.equal(client.snapshot().canDownload,false);
  assert.deepEqual([checks,tickets,free],[2,1,1]);
});
function fixture(t, overrides={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mirror-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const calls=[],queue=[],opened=[];
  const client=createMirrorChyan({product:{id:'test',mirrorchyan:{desktop:{rid:'test',channel:'beta',userAgent:'mirrorchyan_web'}}},
    nativeVersion:'2.0.0',userDataDir:dir,getActiveUiDir:()=>dir,
    fetchImpl:async(u,options)=>{calls.push(new URL(u));const next=queue.shift();if(typeof next==='function')return next(options);assert.ok(next);return next;},
    shell:{openPath:async p=>{assert.deepEqual(fs.readFileSync(p),exe); opened.push('opened');return '';}},
    app:{getPath:()=>dir,releaseSingleInstanceLock:()=>opened.push('unlock'),exit:code=>opened.push(code)},...overrides});
  const api=(payload=data)=>queue.push(Response.json({code:0,data:payload}));
  return {dir,client,calls,queue,opened,api};
}

function portableHandoff(t, productId = 'stronghold') {
  const product = require(`../products/${productId}/product.json`);
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'prts-portable-')));
  const original = process.env.PORTABLE_EXECUTABLE_FILE;
  t.after(() => {
    if (original === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;
    else process.env.PORTABLE_EXECUTABLE_FILE = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const oldPath = path.join(dir, `PRTS-Stronghold-${productId === 'stronghold' ? 'Full' : 'Lite'}-3.25.0-Win64.exe`);
  const file = path.join(dir, 'hot-update', 'pending-old-exe-cleanup.json');
  fs.writeFileSync(oldPath, 'previous portable');
  // 旧进程通过真实下载、校验和 install 路径交接；只替换网络以及最终的系统启动。
  const child = spawnSync(process.execPath, ['--input-type=commonjs'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8',
    env: { ...process.env, PORTABLE_EXECUTABLE_FILE: oldPath, PORTABLE_EXECUTABLE_DIR: dir },
    input: `
      const {createMirrorChyan} = require('./electron/mirrorchyan.cjs');
      const fs = require('node:fs');
      const queue = [Response.json({code:0,data:${JSON.stringify({ ...data, version_name: 'v3.25.1' })}}), new Response('unit test package')];
      const client = createMirrorChyan({
        product: require('./products/${productId}/product.json'), nativeVersion: '3.25.0', userDataDir: process.env.PORTABLE_EXECUTABLE_DIR,
        fetchImpl: async () => queue.shift(),
        shell: {openPath: async target => {
          const record = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
          if (record.targetPath !== target || record.oldPid !== process.pid) throw Error('missing handoff');
          return '';
        }},
        app: {releaseSingleInstanceLock() {}, exit(code) { process.exit(code); }}
      });
      (async () => {
        await client.setCdk('fixture');
        await client.download();
        await client.install();
        process.exitCode = 1;
      })();
    `,
  });
  assert.equal(child.status, 0, child.stderr);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(record.oldPath, oldPath);
  assert.equal(record.oldPid, child.pid);
  assert.equal(record.oldVersion, '3.25.0');
  assert.equal(record.targetVersion, '3.25.1');
  process.env.PORTABLE_EXECUTABLE_FILE = record.targetPath;
  const clean = shell => cleanupOldPortable({ product, userDataDir: dir, nativeVersion: '3.25.1', shell });
  return { clean, file, oldPath, record, dir };
}

for (const id of ['stronghold', 'telemetry']) {
  test(`portable handoff after old process exit: ${id} ${id === 'stronghold' ? 'prefers trash' : 'without trash API'}`, async t => {
    const { clean, file, oldPath, record } = portableHandoff(t, id);
    const trash = [];
    await clean(id === 'stronghold' ? { trashItem: async target => trash.push(target) } : {});
    assert.deepEqual(trash, id === 'stronghold' ? [oldPath] : []);
    assert.equal(fs.existsSync(oldPath), id === 'stronghold');
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(fs.readFileSync(record.targetPath), exe);
  });
}

test('portable handoff rejects foreign paths, self, stale or live pid, wrong product, links and replaced files', async t => {
  const { clean, file, oldPath, record, dir } = portableHandoff(t);
  const attempted = [];
  const refuse = async patch => {
    fs.writeFileSync(file, JSON.stringify({ ...record, ...patch }));
    await clean({ trashItem: async target => attempted.push(target) });
    assert.deepEqual(attempted, []);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(record.targetPath), true);
  };
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  for (const bad of [path.join(other, path.basename(oldPath)), path.join(dir, 'other.exe'),
    path.join(dir, 'PRTS-Stronghold-Lite-3.25.0-Win64.exe'), path.join(dir, 'other.exe.txt')]) {
    fs.renameSync(oldPath, bad);
    await refuse({ oldPath: bad });
    fs.renameSync(bad, oldPath);
  }
  await refuse({ oldPath: record.targetPath });
  await refuse({ oldPath: `${other}${path.sep}..${path.sep}${path.basename(oldPath)}` });
  await refuse({ oldPid: process.pid });
  await refuse({ createdAt: Date.now() - 3600_000 });
  await refuse({ targetPath: oldPath });
  fs.linkSync(oldPath, path.join(other, 'hardlink'));
  await refuse({});
  fs.unlinkSync(path.join(other, 'hardlink'));
  const saved = path.join(other, 'saved.exe');
  fs.renameSync(oldPath, saved);
  if (process.platform === 'win32') fs.symlinkSync(other, oldPath, 'junction');
  else fs.symlinkSync(saved, oldPath, 'file');
  assert.ok(fs.lstatSync(oldPath).isSymbolicLink());
  await refuse({});
  fs.unlinkSync(oldPath);
  fs.writeFileSync(oldPath, 'replacement');
  await refuse({});
  assert.equal(fs.readFileSync(oldPath, 'utf8'), 'replacement');
});

test('portable update never falls back to permanent deletion on a failed trash request', async t => {
  const { clean, file, oldPath } = portableHandoff(t);
  let attempted = false;
  await clean({ trashItem: async () => { attempted = true; throw new Error('locked'); } });
  assert.ok(attempted);
  assert.ok(fs.existsSync(oldPath));
  assert.equal(fs.existsSync(file), false);
});

test('portable update defers cleanup until a live process actually exits', async t => {
  const { clean, file, record, oldPath } = portableHandoff(t);
  const child = spawn(process.execPath, ['--input-type=commonjs'], { windowsHide: true });
  t.after(() => child.stdin.end());
  await once(child, 'spawn');
  fs.writeFileSync(file, JSON.stringify({ ...record, oldPid: child.pid }));
  const trash = [];
  const pending = clean({ trashItem: async target => trash.push(target) });
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.ok(fs.existsSync(file));
  assert.deepEqual(trash, []);
  child.stdin.end();
  await pending;
  assert.deepEqual(trash, [oldPath]);
});
test('active product configuration, dormant RID and unsigned GitHub fallback',async t=>{
  const f=fixture(t);
  const file=path.join(f.dir,'product.json');
  for(const rid of ['','illegal/id']){
    fs.writeFileSync(file,JSON.stringify({mirrorchyan:{desktop:{rid}}}));
    assert.equal((await f.client.check()).status,'idle'); assert.equal(f.calls.length,0);
  }
  fs.writeFileSync(file,JSON.stringify({mirrorchyan:{desktop:{rid:'active',channel:'beta',userAgent:'mirrorchyan_web'}}}));
  f.api({...data,url:null});
  const s=await f.client.check();
  assert.equal(f.calls[0].pathname,'/api/resources/active/latest');
  assert.equal(f.calls[0].search,'?channel=beta');
  assert.equal(s.hasUpdate,true);assert.equal(s.canDownload,false);assert.equal(s.cdkExpiredAt,1800000000000);
  const newer=mergeNative({version:'2.0.1',sha256,downloadUrl:'https://old'},s);
  assert.equal(newer.downloadUrl,'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest');assert.equal(newer.sha256,undefined);
  for(const v of ['2.1.0','3.0.0']){const native={version:v,downloadUrl:'https://keep',sha256};assert.equal(mergeNative(native,s),native);}
});
test('trusted IPC and signed-slot selection feed the native update state', async t => {
  const {createHotUpdateManager} = require('../electron/hot-update.cjs');
  const f = fixture(t);
  const root = path.join(f.dir, 'hot-update');
  const slot = path.join(root, 'slots', 'ui-2.0.0-p1');
  fs.mkdirSync(slot, {recursive:true});
  fs.writeFileSync(path.join(slot,'index.html'), '<h1>test</h1>');
  fs.writeFileSync(path.join(slot,'product.json'), JSON.stringify({id:'test',mirrorchyan:{desktop:{rid:'active'}}}));
  fs.writeFileSync(path.join(root,'state.json'), JSON.stringify({activeUi:{slotDir:slot,version:'2.0.0-p1',nativeVersion:'2.0.0'}}));
  let native = {version:'2.0.1',downloadUrl:'https://github.com/example/old',sha256:'old'};
  let mirrorCode = 0;
  const manager=createHotUpdateManager({product:{id:'test'},userDataDir:f.dir,builtinDistDir:path.join(f.dir,'builtin'),
    nativeVersion:'2.0.0',app:{},shell:{},ossManifestBaseUrl:'',manifestUrl:'https://api.prts325.top/v1/manifest.json',
    fetchImpl:async address=>{
      const u=new URL(address);
      if(u.host==='mirrorchyan.com'){
        assert.equal(u.pathname,'/api/resources/active/latest');
        assert.equal(u.searchParams.has('cdk'),false);
        return Response.json({code:mirrorCode,data:{...data,url:null}});
      }
      return Response.json({schemaVersion:1,product:'test',native});
    }});
  t.after(()=>manager.dispose());
  const handlers=new Map();
  manager.installHotUpdateIpc({handle:(k,h)=>handlers.set(k,h)},e=>e.trusted);
  for(const [name,handler] of handlers) if(name.includes('mirrorchyan')) assert.equal(handler({trusted:false},'blocked'),undefined);
  const first=await manager.checkForUpdates();
  assert.equal(first.mirrorchyan.hasUpdate,true);assert.equal(first.nativeUpdate.sha256,undefined);
  native={...native,version:'2.2.0-beta.1'};
  assert.deepEqual((await manager.checkForUpdates()).nativeUpdate,native);
  native={...native,version:'2.2.0'};mirrorCode=7002;
  const failed=await manager.checkForUpdates();
  assert.equal(failed.mirrorchyan.errorCode,7002);assert.deepEqual(failed.nativeUpdate,native);assert.equal(failed.status,'available');
});

test('strict SemVer precedence and invalid versions',()=>{
  for(const [a,b] of [['v1.0.0','1.0.0-beta'],['1.0.0-alpha.10','1.0.0-alpha.2'],['1.0.0-alpha.x','1.0.0-alpha.99']])assert.ok(compareSemver(a,b)>0);
  assert.equal(compareSemver('V1.0.0+a','1.0.0+b'),0);
  for(const v of ['01.0.0','1.0.0-alpha.02','1.0'])assert.throws(()=>compareSemver(v,'1.0.0'));
});
test('business errors, network failure, timeout and non-JSON never report current',async t=>{
  const f=fixture(t,{checkTimeout:10}); await f.client.setCdk(' secret_key ');
  for(const code of [7001,7002,7003,7004,7005,8001,8009,1001,8002,8003,8004,1,-1]){
    f.queue.push(Response.json({code,msg:'secret_key '+data.url},{status:403}));
    const s=await f.client.check();assert.equal(s.errorCode,code);assert.equal(s.status,'error');assert.doesNotMatch(JSON.stringify(s),/secret_key|signature/);
  }
  for(const fail of [new Response('html'),()=>{throw Error('secret_key');},async({signal})=>{
    await new Promise(resolve=>setTimeout(resolve,20)); signal.throwIfAborted();
  }]){
    f.queue.push(fail);assert.equal((await f.client.check()).status,'error');
  }
  assert.doesNotMatch(redactSecrets('secret_key cdk=fake https://mirrorchyan.com/x '+data.url,'secret_key'),/secret_key|fake|signature|mirrorchyan/);
});
for(const code of [403,410])test('refresh once on '+code+' then verify before launch',async t=>{
  const f=fixture(t); f.api(); await f.client.setCdk(' secret_key ');
  assert.equal(f.calls[0].searchParams.get('cdk'),'secret_key');
  f.queue.push(new Response('',{status:code})); f.api({...data,url:'https://cdn.example/new?key=fresh'}); f.queue.push(new Response(exe));
  const s=await f.client.download(); assert.equal(s.status,'ready');assert.equal(s.downloadProgress,100);
  assert.equal(f.calls.length,4);assert.doesNotMatch(JSON.stringify(s),/signature|fresh|secret_key/);
  await f.client.install();assert.deepEqual(f.opened,['opened','unlock',0]);
});
test('failed integrity, missing hash, retry cap and business error block launch',async t=>{
  const f=fixture(t);
  f.api({...data,sha256:null});assert.equal((await f.client.check()).canDownload,false);
  f.api({...data,version_name:'1.9.9'});assert.equal((await f.client.check()).hasUpdate,false);
  f.api();await f.client.check(); f.queue.push(new Response('corrupt'));
  assert.equal((await f.client.download()).status,'error');assert.equal(fs.readdirSync(f.dir).some(n=>n.endsWith('.part')),false);
  await f.client.install();assert.deepEqual(f.opened,[]);
  f.api();await f.client.check(); f.queue.push(new Response('',{status:403}));f.api();f.queue.push(new Response('',{status:410}));
  assert.equal((await f.client.download()).status,'error');assert.equal(f.queue.length,0);
  f.api();await f.client.check();f.queue.push(Response.json({code:7003},{status:403}));assert.equal((await f.client.download()).errorCode,7003);
});
test('manifest outage still falls back to MirrorChyan native check and failed recheck preserves verified staged exe', async t => {
  const {createHotUpdateManager} = require('../electron/hot-update.cjs');
  const f = fixture(t);
  const manager = createHotUpdateManager({
    product: { id: 'test', mirrorchyan: { desktop: { rid: 'active', channel: 'stable' } } },
    userDataDir: f.dir,
    builtinDistDir: path.join(f.dir, 'builtin'),
    nativeVersion: '2.0.0',
    app: { getPath: () => f.dir, releaseSingleInstanceLock: () => {}, exit: () => {} },
    shell: { openPath: async () => '' },
    ossManifestBaseUrl: '',
    manifestUrl: 'https://api.prts325.top/v1/manifest.json',
    retryDelayMs: 0,
    fetchImpl: async (address) => {
      const u = new URL(address);
      if (u.host === 'mirrorchyan.com') {
        return Response.json({ code: 0, data: { ...data, url: null } });
      }
      throw new Error('net::ERR_CONNECTION_RESET');
    },
  });
  t.after(() => manager.dispose());
  const res = await manager.checkForUpdates();
  assert.equal(res.status, 'available');
  assert.equal(res.error, null);
  assert.equal(res.nativeUpdate?.version, '2.1.0');
  assert.equal(res.mirrorchyan?.hasUpdate, true);

  // Offline / 7003 recheck must preserve an already-verified staged EXE
  const f2 = fixture(t);
  f2.api();
  await f2.client.check();
  f2.queue.push(new Response(exe));
  const staged = await f2.client.download();
  assert.equal(staged.status, 'ready');
  assert.ok(staged.stagedFileName);
  f2.queue.push(Response.json({ code: 7003 }, { status: 403 }));
  const after7003 = await f2.client.check();
  assert.equal(after7003.status, 'ready');
  assert.equal(after7003.stagedFileName, staged.stagedFileName);
  assert.equal(after7003.errorCode, 7003);
  await f2.client.install();
  assert.deepEqual(f2.opened, ['opened', 'unlock', 0]);
});
