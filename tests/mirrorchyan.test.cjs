const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { cleanupOldPortable } = require('../electron/portable-update.cjs');
const {createMirrorChyan,compareSemver,mergeNative,redactSecrets} = require('../electron/mirrorchyan.cjs');
const exe=Buffer.from('unit test package');
const sha256=crypto.createHash('sha256').update(exe).digest('hex');
const data={version_name:'v2.1.0',filesize:exe.length,release_note:'修复',cdk_expired_time:1800000000,url:'https://cdn.example/download?secret=signature',sha256};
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
