'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { prepareCleanup } = require('./portable-update.cjs');

const fallback = 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest';
const errors = {
  7001: 'CDK 已过期', 7002: 'CDK 无效', 7003: 'CDK 今日下载次数已达上限',
  7004: 'CDK 与当前应用不匹配', 7005: 'CDK 已被封禁，联系 Mirror酱 售后 QQ 群 995458883',
  8001: '当前平台或通道暂无可用更新，请使用其他下载渠道',
  8009: '流程测试 CDK 不支持实际下载，请换用正式 CDK',
};
function businessError(code) {
  const message = errors[code] || ([1001,8002,8003,8004].includes(code) ? '更新参数配置异常，请使用其他下载渠道'
    : code < 0 ? 'Mirror酱 服务异常' : 'Mirror酱 请求失败');
  return Object.assign(new Error(message), { code });
}
function redactSecrets(text, cdk) {
  let clean = String(text).replace(/https?:\/\/[^\s]*(?:mirrorchyan|\?)[^\s]*/gi, '[已隐藏]').replace(/cdk=[^&\s]+/gi, 'cdk=[已隐藏]');
  return cdk ? clean.split(cdk).join('[已隐藏]') : clean;
}
function parseVersion(value) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i.exec(value);
  if (!match || match[0] !== value || match[4]?.split('.').some(s => /^0\d+$/.test(s))) throw new Error('版本格式无效');
  return match;
}
function compareSemver(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  function comparePart(l, r) {
    if (l === r) return 0;
    const ln = /^\d+$/.test(l), rn = /^\d+$/.test(r);
    if (ln && rn) return BigInt(l) < BigInt(r) ? -1 : 1;
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  for (let i = 1; i <= 3; i++) { const n = comparePart(x[i], y[i]); if (n) return n; }
  if (!x[4] || !y[4]) return Number(!x[4]) - Number(!y[4]);
  const l = x[4].split('.'), r = y[4].split('.');
  for (let i = 0; i < Math.min(l.length,r.length); i++) { const n = comparePart(l[i],r[i]); if (n) return n; }
  return Math.sign(l.length-r.length);
}
function mergeNative(native, mirror) {
  if (!mirror.hasUpdate || (native && compareSemver(native.version, mirror.latestVersion) >= 0)) return native;
  return { version: mirror.latestVersion, downloadUrl: fallback, ...(mirror.filesize ? {size:mirror.filesize}:{}), ...(mirror.releaseNote ? {notes:mirror.releaseNote}:{}) };
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch { return {}; } }
function createMirrorChyan({product, userDataDir, nativeVersion, getActiveUiDir, configOverride, fetchImpl = fetch,
  allowLocalhost = false, app, shell, publish = () => {}, checkTimeout = 12000, downloadTimeout = 30000}) {
  const secrets = path.join(userDataDir,'hot-update','mirrorchyan-secret.json');
  let cdk = String(readJson(secrets).cdk || '').trim(), ticket, staged, activeTask = null, configKey;
  const blank = () => ({cdkExpiredAt:null, latestVersion:null, hasUpdate:false, releaseNote:null, filesize:null,
    canDownload:false,status:'idle',downloadProgress:0,downloadedBytes:0,totalBytes:0,errorCode:null,error:null,
    stagedFileName:null,needsInstallPermission:false,lastCheckedAt:null});
  let state = blank();
  function url(value, local = false) {
    const u = new URL(value);
    if (u.username || u.password || !(u.protocol === 'https:' || (local && allowLocalhost && u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)))) throw new Error('更新地址无效');
    return u;
  }
  function config() {
    const dir = getActiveUiDir?.();
    const active = dir && readJson(path.join(dir,'product.json')).mirrorchyan;
    const root = active?.desktop ? active : product.mirrorchyan || {};
    const c = {...root.desktop, websiteUrl:root.websiteUrl,projectUrl:root.projectUrl};
    for (const [key, env] of Object.entries({rid:'RID',os:'OS',arch:'ARCH',channel:'CHANNEL',apiBase:'API_BASE'})) {
      const val = process.env['PRTS_MIRRORCHYAN_'+env]; if (val !== undefined) c[key] = val;
    }
    Object.assign(c,configOverride);
    c.channel = ['alpha','beta','stable'].includes(c.channel) ? c.channel : 'stable';
    const key = JSON.stringify(c);
    if (key !== configKey) { configKey = key; ticket = staged = null; state = blank(); }
    return c;
  }
  function snapshot() {
    const c = config();
    let purchase = new URL('https://mirrorchyan.com'), project = null;
    try { purchase = url(c.websiteUrl); } catch {}
    try { project = url(c.projectUrl).href; } catch {}
    if (c.source) purchase.searchParams.set('source',c.source);
    return {...state, configured:typeof c.rid === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(c.rid),
      purchaseUrl:purchase.pathname === '/' ? purchase.origin + purchase.search + purchase.hash : purchase.href,
      projectUrl:project,channel:c.channel,hasCdk:!!cdk,
      cdkMasked:cdk ? cdk.length >= 8 ? cdk.slice(0,2)+'••••'+cdk.slice(-2) : '••••••' : ''};
  }
  async function request(address, signal, api = false) {
    let u = url(address,true);
    for (let i=0;i<=5;i++) {
      const res = await fetchImpl(u.href,{redirect:'manual',signal});
      if (![301,302,303,307,308].includes(res.status)) return res;
      await res.body?.cancel();
      const loc = res.headers.get('location');
      if (!loc) break;
      const next = url(new URL(loc,u),true);
      if (api && next.origin !== u.origin) throw new Error('版本接口重定向异常');
      u = next;
    }
    throw new Error('重定向异常');
  }
  async function json(res) {
    if (!res.body) throw new Error('空响应');
    let size = 0, chunks = [];
    for await (const chunk of res.body) {
      if ((size += chunk.length) > 1048576) throw new Error('响应过大');
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (!Number.isInteger(body.code)) throw new Error('响应无效');
    if (body.code !== 0) throw businessError(body.code);
    if (!res.ok) throw new Error('请求失败');
    return body.data;
  }
  async function checkInternal() {
    const c = config();
    const prevStaged = staged;
    const prevState = { ...state };
    const hasVerifiedStaged = Boolean(prevStaged && prevState.status === 'ready' && prevState.stagedFileName && fs.existsSync(prevStaged.dest));
    if (!snapshot().configured) {
      ticket = staged = null; state = blank();
      return;
    }
    ticket = null;
    if (!hasVerifiedStaged) {
      staged = null;
      state = blank();
    } else {
      state.error = null;
      state.errorCode = null;
    }
    state.status = 'checking'; publish();
    const u = url(c.apiBase || 'https://mirrorchyan.com',true);
    u.pathname = '/api/resources/'+encodeURIComponent(c.rid)+'/latest';
    for (const [k,v] of Object.entries({os:c.os,arch:c.arch,channel:c.channel,user_agent:c.userAgent === 'mirrorchyan_web' ? '' : c.userAgent,cdk})) if (v) u.searchParams.set(k,v);
    state.lastCheckedAt = new Date().toISOString();
    const requestedConfig = configKey;
    const d = await json(await request(u,AbortSignal.timeout(checkTimeout),true));
    config();
    if (requestedConfig !== configKey) return;
    const latest = String(d.version_name).replace(/^[vV]/,'');
    const newer = compareSemver(latest,nativeVersion)>0;
    const expiry = Number(d.cdk_expired_time);
    const keepStaged = Boolean(hasVerifiedStaged && newer && prevState.latestVersion === latest);
    if (!keepStaged) {
      staged = null;
    }
    Object.assign(state, blank(), {
      lastCheckedAt: state.lastCheckedAt,
      latestVersion: latest,
      hasUpdate: newer,
      status: keepStaged ? 'ready' : (newer ? 'available' : 'up-to-date'),
      releaseNote: typeof d.release_note === 'string' ? redactSecrets(d.release_note, cdk) : null,
      filesize: Number.isSafeInteger(d.filesize) && d.filesize > 0 ? d.filesize : null,
      cdkExpiredAt: expiry > 0 && Number.isSafeInteger(expiry) ? expiry < 1e11 ? expiry * 1000 : expiry : null,
      ...(keepStaged ? {
        downloadProgress: 100,
        downloadedBytes: prevState.downloadedBytes,
        totalBytes: prevState.totalBytes,
        stagedFileName: prevState.stagedFileName,
      } : {}),
    });
    if (newer && d.url && /^[0-9a-f]{64}$/i.test(d.sha256)) {
      ticket = {url:url(d.url,true).href, hash:d.sha256.toLowerCase()}; state.canDownload = true;
    }
  }
  async function run(fn, { preserveReadyOnError = false, task = 'other' } = {}) {
    if (activeTask) return snapshot();
    activeTask = task;
    const prevStaged = staged;
    const prevState = { ...state };
    try { await fn(); } catch (e) {
      const code = Number.isInteger(e.code) ? e.code : null;
      const errMsg = code !== null ? businessError(code).message : '更新操作失败，请检查网络、文件权限或安装包完整性';
      const keepReady = Boolean(
        preserveReadyOnError
        && prevStaged
        && prevState.status === 'ready'
        && prevState.stagedFileName
        && fs.existsSync(prevStaged.dest),
      );
      if (keepReady) {
        staged = prevStaged;
        Object.assign(state, prevState, { status: 'ready', errorCode: code, error: errMsg });
      } else {
        Object.assign(state, { status: 'error', errorCode: code, error: errMsg });
      }
    } finally { activeTask=null; publish(); }
    return snapshot();
  }
  function directory() {
    let downloads;
    try { downloads=app?.getPath('downloads'); } catch {}
    for (const dir of [process.env.PORTABLE_EXECUTABLE_DIR,downloads,path.join(userDataDir,'hot-update','native-downloads')]) {
      if (!dir) continue;
      try { fs.mkdirSync(dir,{recursive:true}); fs.accessSync(dir,fs.constants.W_OK); return fs.realpathSync(dir); } catch {}
    }
    throw new Error('目录不可写');
  }
  async function download() {
    if (!snapshot().configured || !ticket) return;
    staged=null; state.stagedFileName=null;
    for(let attempt=0;attempt<2;attempt++) {
      const expected=ticket, c=new AbortController(); let timer,part,handle;
      const reset=()=>{ clearTimeout(timer); timer=setTimeout(()=>c.abort(),downloadTimeout); };
      try {
        reset(); state.status='downloading'; state.error=state.errorCode=null; publish();
        const res=await request(expected.url,c.signal);
        if (!res.ok) {
          try { await json(res); } catch(e) { if (Number.isInteger(e.code)) throw e; }
          if (attempt===0 && [403,410].includes(res.status)) { await checkInternal(); if(ticket) continue; return; }
          throw new Error('下载失败');
        }
        const dir=directory();
        const clean=v=>String(v).replace(/[^A-Za-z0-9_-]/g,'-').slice(0,120);
        const name=clean(product.codename || product.id)+'-v'+state.latestVersion.replace(/[^A-Za-z0-9.-]/g,'-')+'-Win64.exe';
        const dest=path.join(dir,name);
        const candidate=dest+'.'+crypto.randomUUID()+'.part';
        handle=await fs.promises.open(candidate,'wx',0o600); part=candidate;
        const hash=crypto.createHash('sha256');
        if (!res.body) throw new Error('空响应');
        state.totalBytes=Number(res.headers.get('content-length')) || state.filesize || 0;
        state.downloadedBytes=state.downloadProgress=0;
        for await(const chunk of res.body) {
          reset();
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          let offset = 0;
          while (offset < buf.length) {
            const { bytesWritten } = await handle.write(buf, offset, buf.length - offset);
            offset += bytesWritten;
          }
          hash.update(buf);
          state.downloadedBytes+=buf.length;
          const progress=state.totalBytes?Math.min(99,Math.floor(100*state.downloadedBytes/state.totalBytes)):0;
          if(progress!==state.downloadProgress){state.downloadProgress=progress; publish();}
        }
        if(hash.digest('hex')!==expected.hash || ticket!==expected) throw new Error('校验失败');
        await handle.close(); handle=null; await fs.promises.rename(part,dest); part=null;
        staged={dir,dest,hash:expected.hash}; Object.assign(state,{status:'ready',downloadProgress:100,stagedFileName:name}); return;
      } finally {
        clearTimeout(timer);
        c.abort(); // 目录或临时文件打开失败时，响应流还没有进入迭代。
        if(handle) { try { await handle.close(); } catch {} }
        if(part) { try { await fs.promises.unlink(part); } catch {} }
      }
    }
  }
  async function verifiedPath() {
    const s=staged;
    if (!s || fs.realpathSync(s.dest)!==s.dest || path.dirname(s.dest)!==s.dir) throw new Error('安装包不存在');
    const h=crypto.createHash('sha256');
    for await(const b of fs.createReadStream(s.dest)) h.update(b);
    if(h.digest('hex')!==s.hash) { staged=null; state.stagedFileName=null; throw new Error('安装包已变更'); }
    return s.dest;
  }
  return {snapshot,isDownloadActive:()=>activeTask==='transfer',check:()=>run(checkInternal,{preserveReadyOnError:true}),
    download:()=>run(download,{task:'transfer'}),
    setCdk:value=>run(async()=>{
      if(typeof value!=='string') throw new Error('CDK 无效');
      fs.mkdirSync(path.dirname(secrets),{recursive:true});
      fs.writeFileSync(secrets,JSON.stringify({cdk:value.trim()}),{mode:0o600});
      cdk=value.trim(); ticket=staged=null; state=blank();
      if(snapshot().configured) await checkInternal();
    }),
    install:()=>run(async()=>{
      if (!snapshot().configured || !staged) return;
      const targetPath = await verifiedPath();
      const record = await prepareCleanup({ product, userDataDir, nativeVersion, targetPath, targetVersion: state.latestVersion });
      try {
        if (await shell.openPath(targetPath)) throw new Error('启动失败');
      } catch (error) {
        if (record) await fs.promises.unlink(record).catch(() => {});
        throw error;
      }
      app.releaseSingleInstanceLock();
      app.exit(0);
    },{task:'transfer'}),
    reveal:()=>run(async()=>{ if(snapshot().configured && staged) shell.showItemInFolder(await verifiedPath()); }),
    openWeb:()=>run(async()=>{ const s=snapshot(); if(s.configured) await shell.openExternal(s.purchaseUrl); })};
}
module.exports = { createMirrorChyan, compareSemver, mergeNative, redactSecrets };
