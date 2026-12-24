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
function githubTarget(manifest, product, nativeVersion) {
  const entry = manifest.native;
  if (!entry || !['stronghold', 'telemetry'].includes(product) || manifest.product !== product
    || manifest.platform !== 'win' || manifest.channel !== 'stable'
    || (entry.product !== undefined && entry.product !== product)
    || (entry.platform !== undefined && entry.platform !== 'win')
    || (entry.channel !== undefined && entry.channel !== 'stable')) return null;
  const { version, size, sha256, relayUrl, downloadUrl } = entry;
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)
    || compareSemver(version, nativeVersion) <= 0 || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)
    || !Number.isSafeInteger(size) || size < 1 || size > 512 * 1024 * 1024) return null;
  const name = `PRTS-Stronghold-${product === 'stronghold' ? 'Full' : 'Lite'}-${version}-Win64.exe`;
  const route = `/releases/v${version}/${name}`;
  const github = `https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v${version}/${name}`;
  const primary = `https://api.prts325.top${route}`;
  const url = relayUrl === primary || relayUrl === `https://cdn.prts325.top${route}` ? relayUrl
    : downloadUrl === github ? primary : null;
  return url && { url, version, size, hash: sha256.toLowerCase(), backup: `https://api.arknightsprts.ggff.net${route}` };
}
function createMirrorChyan({product, userDataDir, nativeVersion, getActiveUiDir, configOverride, fetchImpl = fetch,
  allowLocalhost = false, app, shell, publish = () => {}, getTarget, checkTimeout = 12000, downloadTimeout = 30000}) {
  const secrets = path.join(userDataDir,'hot-update','mirrorchyan-secret.json');
  const stagedMeta = path.join(userDataDir, 'hot-update', 'staged-native.json');
  let cdk = String(readJson(secrets).cdk || '').trim(), ticket, staged, activeTask = null, configKey;
  const blank = () => ({cdkExpiredAt:null, latestVersion:null, hasUpdate:false, releaseNote:null, filesize:null,
    canDownload:false,status:'idle',downloadProgress:0,downloadedBytes:0,totalBytes:0,errorCode:null,error:null,
    stagedFileName:null,needsInstallPermission:false,lastCheckedAt:null});
  let state = blank();
  let transfer = null;
  function targetError(pkg, source) {
    if (!getTarget) return null;
    const target = getTarget(source);
    if (target?.version !== pkg.version) return '下载目标已变更，请重新检查更新';
    const hash = source === 'github' ? target.hash : target.sha256;
    if (hash !== undefined && (typeof hash !== 'string' || hash.toLowerCase() !== pkg.hash))
      return '安装包 SHA-256 与正式清单冲突，请改用其他下载渠道';
    const size = pkg.expectedSize ?? pkg.size;
    if (target.size !== undefined && size != null && target.size !== size)
      return '安装包大小与正式清单冲突，请改用其他下载渠道';
    return null;
  }
  function nativeTransfer() {
    if (!transfer || (getTarget && getTarget(transfer.source)?.version !== transfer.version)) return null;
    if (transfer.status === 'ready' && (!staged || targetError(staged, transfer.source))) return null;
    return { ...transfer };
  }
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
    if (key !== configKey) { configKey = key; ticket = null; state = blank(); }
    return c;
  }
  function snapshot() {
    const c = config();
    let purchase = new URL('https://mirrorchyan.com'), project = null;
    try { purchase = url(c.websiteUrl); } catch {}
    try { project = url(c.projectUrl).href; } catch {}
    if (c.source) purchase.searchParams.set('source',c.source);
    const legacy = transfer?.source === 'mirror' && transfer.version === state.latestVersion ? nativeTransfer() : null;
    const conflict = ticket && getTarget?.('mirror')?.version === ticket.version && targetError(ticket, 'mirror');
    return {...state, ...legacy, ...(conflict && { canDownload:false, status:'error', error:conflict }),
      configured:typeof c.rid === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(c.rid),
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
  async function checkInternal(owner) {
    const c = config();
    if (!snapshot().configured) {
      ticket = null; state = blank();
      return;
    }
    ticket = null;
    if (!owner) {
      state = blank();
      state.status = 'checking'; publish();
    }
    const u = url(c.apiBase || 'https://mirrorchyan.com',true);
    u.pathname = '/api/resources/'+encodeURIComponent(c.rid)+'/latest';
    for (const [k,v] of Object.entries({os:c.os,arch:c.arch,channel:c.channel,user_agent:c.userAgent === 'mirrorchyan_web' ? '' : c.userAgent,cdk})) if (v) u.searchParams.set(k,v);
    state.lastCheckedAt = new Date().toISOString();
    const requestedConfig = configKey;
    const timeout = AbortSignal.timeout(checkTimeout);
    const signal = owner ? AbortSignal.any([timeout, owner.controller.signal]) : timeout;
    const d = await json(await request(u,signal,true));
    signal.throwIfAborted();
    config();
    if (requestedConfig !== configKey) return;
    const latest = String(d.version_name).replace(/^[vV]/,'');
    const newer = compareSemver(latest,nativeVersion)>0;
    const expiry = Number(d.cdk_expired_time);
    Object.assign(state, blank(), {
      lastCheckedAt: state.lastCheckedAt,
      latestVersion: latest,
      hasUpdate: newer,
      status: newer ? 'available' : 'up-to-date',
      releaseNote: typeof d.release_note === 'string' ? redactSecrets(d.release_note, cdk) : null,
      filesize: Number.isSafeInteger(d.filesize) && d.filesize > 0 ? d.filesize : null,
      cdkExpiredAt: expiry > 0 && Number.isSafeInteger(expiry) ? expiry < 1e11 ? expiry * 1000 : expiry : null,
    });
    if (newer && d.url && /^[0-9a-f]{64}$/i.test(d.sha256)) {
      ticket = {url:url(d.url,true).href, hash:d.sha256.toLowerCase(), version:latest, size:state.filesize}; state.canDownload = true;
    }
  }
  async function run(fn, { preserveReadyOnError = false, task = 'other' } = {}) {
    if (activeTask) return snapshot();
    const owner = activeTask = { task };
    if (task === 'download') owner.controller = new AbortController();
    const prevStaged = staged;
    const prevState = { ...state };
    try { await fn(owner); } catch (e) {
      if (owner !== activeTask) return snapshot();
      const code = Number.isInteger(e.code) ? e.code : null;
      const errMsg = code !== null ? businessError(code).message : e.publicMessage || '更新操作失败，请检查网络、文件权限或安装包完整性';
      if (task === 'download' || task === 'install') {
        if (transfer) Object.assign(transfer, { status: staged ? 'ready' : 'error', errorCode: code,
          error: task === 'install' && staged ? '未能启动新版，请重试。旧版已保留。' : errMsg });
        return snapshot();
      }
      const keepReady = Boolean(
        preserveReadyOnError
        && prevStaged
        && transfer?.status === 'ready'
        && fs.existsSync(prevStaged.dest),
      );
      if (keepReady) {
        staged = prevStaged;
        Object.assign(state, prevState, { errorCode: code, error: errMsg });
        if (transfer.source === 'mirror') Object.assign(transfer, { errorCode: code, error: errMsg });
      } else {
        Object.assign(state, { status: 'error', errorCode: code, error: errMsg });
      }
    } finally {
      owner.controller?.abort();
      if (owner === activeTask) { activeTask=null; publish(); }
    }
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
  function packageName(version) {
    const code = String(product.codename || product.id).replace(/[^A-Za-z0-9_-]/g,'-').slice(0,120);
    return `${code}-v${version.replace(/[^A-Za-z0-9.-]/g,'-')}-Win64.exe`;
  }
  async function download(owner, relay) {
    const target = relay || ticket;
    const source = relay ? 'github' : 'mirror';
    if (!target || (staged && !targetError(staged, staged.source))) return;
    const conflict = targetError(target, source);
    if (conflict) {
      Object.assign(state, { status:'error', canDownload:false, error:conflict });
      return;
    }
    staged = null;
    const progress = transfer = { source, version: target.version,
      status: 'downloading', totalBytes: target.size || 0, downloadedBytes: 0, downloadProgress: 0,
      error: null, errorCode: null, stagedFileName: null };
    publish();
    for(let attempt=0;attempt<2;attempt++) {
      const expected=relay || ticket, c=owner.controller; let timer,part,handle;
      const expectedSize = expected.size ?? getTarget?.(source)?.size;
      const ensureCurrent = () => {
        c.signal.throwIfAborted();
        const error = targetError(expected, source);
        if (activeTask !== owner || error) throw Object.assign(new Error(), { publicMessage:error });
      };
      const reset=()=>{ clearTimeout(timer); timer=setTimeout(()=>c.abort(),downloadTimeout); };
      try {
        ensureCurrent();
        reset();
        let res;
        if (relay) {
          // 中转直接返回整包，不跟随跳转；只在首站无法建立连接时尝试固定备用域。
          try {
            res = await fetchImpl(attempt ? relay.backup : relay.url, { redirect:'manual', credentials:'omit', signal:c.signal });
          } catch (error) {
            ensureCurrent();
            if (!attempt) continue;
            throw error;
          }
          if (res.status !== 200) {
            await res.body?.cancel();
            throw Object.assign(new Error(), { publicMessage: `GitHub 中转下载失败 (HTTP ${res.status})` });
          }
        } else {
          ticket = null;
          state.canDownload = false;
          res=await request(expected.url,c.signal);
        }
        ensureCurrent();
        if (!res.ok) {
          try { await json(res); } catch(e) { if (Number.isInteger(e.code)) throw e; }
          ensureCurrent();
          if (attempt===0 && [403,410].includes(res.status)) {
            await checkInternal(owner);
            ensureCurrent();
            if (ticket && ticket.version === target.version && ticket.hash === target.hash) continue;
          }
          throw new Error('下载失败');
        }
        const mismatch = () => Object.assign(new Error(), { publicMessage: '安装包大小或 SHA-256 校验失败，请重新下载' });
        const length = Number(res.headers.get('content-length'));
        if (expectedSize && res.headers.has('content-length') && length !== expectedSize) throw mismatch();
        const dir=directory();
        const name=packageName(expected.version);
        const dest=path.join(dir,name);
        const candidate=dest+'.'+crypto.randomUUID()+'.part';
        handle=await fs.promises.open(candidate,'wx',0o600); part=candidate;
        const hash=crypto.createHash('sha256');
        if (!res.body) throw new Error('空响应');
        progress.totalBytes = expectedSize || length || 0;
        for await(const chunk of res.body) {
          ensureCurrent();
          reset();
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (progress.downloadedBytes + buf.length > (expectedSize || 512 * 1024 * 1024)) throw mismatch();
          let offset = 0;
          while (offset < buf.length) {
            const { bytesWritten } = await handle.write(buf, offset, buf.length - offset);
            offset += bytesWritten;
          }
          hash.update(buf);
          ensureCurrent();
          progress.downloadedBytes+=buf.length;
          const percent=progress.totalBytes?Math.min(99,Math.floor(100*progress.downloadedBytes/progress.totalBytes)):0;
          if(percent!==progress.downloadProgress){progress.downloadProgress=percent; publish();}
        }
        ensureCurrent();
        progress.status = 'verifying'; publish();
        if (!progress.downloadedBytes || (expectedSize && progress.downloadedBytes !== expectedSize) || hash.digest('hex') !== expected.hash) throw mismatch();
        await handle.close(); handle=null;
        // 所有权检查与重命名之间不能让出事件循环。
        ensureCurrent();
        fs.renameSync(part,dest); part=null;
        const meta = { source, version:expected.version, hash:expected.hash, expectedSize:expectedSize ?? progress.downloadedBytes, dest };
        fs.mkdirSync(path.dirname(stagedMeta), { recursive:true });
        fs.writeFileSync(stagedMeta, JSON.stringify(meta), { mode:0o600 });
        staged=meta;
        Object.assign(progress,{status:'ready',downloadProgress:100,stagedFileName:name}); return;
      } finally {
        clearTimeout(timer);
        if(handle) { try { await handle.close(); } catch {} }
        if(part) { try { await fs.promises.unlink(part); } catch {} }
      }
    }
  }
  function cancel() {
    if (activeTask?.task !== 'download' || staged) return;
    const owner = activeTask;
    activeTask = transfer = null;
    owner.controller.abort();
    publish();
  }
  async function revalidate() {
    const s = staged || readJson(stagedMeta);
    if (!staged) {
      // 冷启只从当前发布目标恢复，不以磁盘记录单独授权启动 EXE。
      if (s.source !== 'github' && s.source !== 'mirror') return false;
      const target = getTarget?.(s.source);
      if (!target || target.version !== s.version) return false;
      const hash = s.source === 'github' ? target.hash : target.sha256 ?? (ticket?.version === s.version ? ticket.hash : null);
      if (typeof hash !== 'string' || hash.toLowerCase() !== s.hash) return false;
    }
    try {
      if (targetError(s, s.source) || !Number.isSafeInteger(s.expectedSize) || s.expectedSize <= 0
        || s.dest !== path.join(directory(), packageName(s.version)) || fs.realpathSync(s.dest) !== s.dest
        || fs.statSync(s.dest).size !== s.expectedSize) throw new Error('安装包路径或大小已变更');
      const h = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(s.dest)) h.update(chunk);
      if (h.digest('hex') !== s.hash || targetError(s, s.source)) throw new Error('安装包已变更');
    } catch {
      staged = null;
      if (transfer) Object.assign(transfer, { status:'error', stagedFileName:null, error:'安装包校验失败，请重新下载' });
      fs.rmSync(stagedMeta, { force:true });
      return false;
    }
    if (!staged) {
      staged = s;
      transfer = { source:s.source, version:s.version, status:'ready', totalBytes:s.expectedSize,
        downloadedBytes:s.expectedSize, downloadProgress:100, stagedFileName:path.basename(s.dest) };
    }
    return true;
  }
  return {snapshot,nativeTransfer,revalidate,cancel,isDownloadActive:()=>['download','install'].includes(activeTask?.task),
    check:()=>run(async () => { if (transfer?.status === 'error') transfer=null; await checkInternal(); },{preserveReadyOnError:true}),
    download:()=>run(download,{task:'download'}),
    downloadRelay:target=>run(owner=>download(owner,target),{task:'download'}),
    setCdk:value=>run(async()=>{
      if(typeof value!=='string') throw new Error('CDK 无效');
      fs.mkdirSync(path.dirname(secrets),{recursive:true});
      fs.writeFileSync(secrets,JSON.stringify({cdk:value.trim()}),{mode:0o600});
      cdk=value.trim(); ticket=null; state=blank();
      if (transfer?.status === 'error') transfer=null;
      if(snapshot().configured) await checkInternal();
    }),
    install:()=>run(async()=>{
      if (!staged || !await revalidate()) return;
      const targetPath = staged.dest;
      const record = await prepareCleanup({ product, userDataDir, nativeVersion, targetPath, targetVersion: staged.version });
      try {
        if (await shell.openPath(targetPath)) throw new Error('启动失败');
      } catch (error) {
        if (record) await fs.promises.unlink(record).catch(() => {});
        throw error;
      }
      app.releaseSingleInstanceLock();
      app.exit(0);
    },{task:'install'}),
    reveal:()=>run(async()=>{ if(staged && await revalidate()) shell.showItemInFolder(staged.dest); },{task:'install'}),
    openWeb:()=>run(async()=>{ const s=snapshot(); if(s.configured) await shell.openExternal(s.purchaseUrl); })};
}
module.exports = { createMirrorChyan, compareSemver, mergeNative, redactSecrets, githubTarget };
