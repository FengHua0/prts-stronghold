import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HotUpdateState, MirrorChyanState } from '../desktop/battleReports';
import { META_COMPS } from '../data/strongholdData';
import { MOBILE_SESSION_KEY } from '../mobile/mobileSession';
import { canOpenLegacyDownload, nativeTransfer, nativeUpdateMode, OFFICIAL_DOWNLOADS, UPDATE_QQ_GROUP, type NativeTransfer, type UpdateState } from '../shared/nativeUpdate';
import { shouldAutoPromptHotUpdate } from './hotUpdatePrompt';
import {
  formatHotPatchLabel,
  formatHotUpdateError,
  formatMirrorChyanBytes,
  formatMirrorChyanExpiry,
  formatTriggerVersionLabel,
  formatUiVersionLabel,
  isMirrorChyanCdkError,
  parseHotUpdateChangelog,
  shouldShowMirrorChyanFallbackHint,
} from './hotUpdateDisplay';

const assetHook = `
const ASSET_EXTS = ['.css', '.webp', '.png', '.jpg', '.jpeg', '.svg', '.woff2'];
export async function load(url, context, nextLoad) {
  const cleanUrl = url.split('?')[0];
  if (cleanUrl.endsWith('.css')) {
    return { format: 'module', shortCircuit: true, source: 'export default {};' };
  }
  if (ASSET_EXTS.some(ext => cleanUrl.endsWith(ext))) {
    return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(cleanUrl) + ';' };
  }
  return nextLoad(url, context);
}
`;
register(`data:text/javascript;base64,${Buffer.from(assetHook, 'utf8').toString('base64')}`, import.meta.url);

const { MobileHotUpdateControl } = await import('../mobile/MobileHotUpdateControl');
const { NativeUpdatePanel } = await import('../shared/NativeUpdatePanel');
const {
  ClientDownloadDialog,
  DownloadChannelGrid,
  GITHUB_RELEASE_URL,
  OFFICIAL_QQ_GROUP,
  QUARK_DOWNLOAD_URL,
} = await import('../plaza/ClientDownloadDialog');
const { default: MobileApp } = await import('../mobile/MobileApp');
const { default: TelemetryMobileApp } = await import('../mobile/TelemetryMobileApp');

function createAvailableUpdateState(): HotUpdateState {
  return {
    nativeVersion: '3.0.0',
    uiVersion: '3.0.0',
    activeKind: 'builtin',
    status: 'available',
    downloadProgress: 0,
    error: null,
    lastCheckedAt: null,
    lastRollbackReason: null,
    availableUi: {
      version: '3.0.0-p2',
      product: 'stronghold',
      minNativeVersion: '3.0.0',
      url: 'https://cdn.arknightsprts.ggff.net/releases/v3.0.0-p2/ui.zip',
      size: 1024,
      sha256: 'a'.repeat(64),
      signature: 'sig',
      notes: '3.0.0-p2：1. 支持悬浮窗抽屉热更新；2. 优化弱网重试',
    },
    stagedUiVersion: null,
    previousUiVersion: null,
    nativeUpdate: null,
    activeData: null,
    announcement: null,
  };
}

function withMockMobileUpdateBrowser<T>(
  options: { search?: string; sessionJson?: string | null; updateState?: HotUpdateState },
  fn: () => T,
): T {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const updateState = options.updateState ?? createAvailableUpdateState();
  (globalThis as Record<string, unknown>).window = {
    location: { search: options.search ?? '' },
    PRTSUpdate: {
      getState: () => JSON.stringify(updateState),
      check: () => {},
      downloadUi: () => {},
      applyRestart: () => {},
      confirmHealthy: () => {},
      rollback: () => {},
      openNativeUpdate: () => {},
      installNativeMirrorChyan: () => {},
      downloadNativeMirrorChyan: () => {},
      downloadNativeGithub: () => {},
      cancelNativeDownload: () => {},
      setMirrorChyanCdk: (_value: string) => {},
      openMirrorChyanWebsite: () => {},
    },
  };
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => (key === MOBILE_SESSION_KEY ? (options.sessionJson ?? null) : null),
    setItem: () => {},
    removeItem: () => {},
  };
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
}

test('parseHotUpdateChangelog strips version prefix and splits structured bullets cleanly', () => {
  assert.deepEqual(parseHotUpdateChangelog(''), []);
  assert.deepEqual(parseHotUpdateChangelog(null), []);
  assert.deepEqual(
    parseHotUpdateChangelog('2.4.0-p35：\n1. 移除冗余技术标签\n2. 聚焦本次热更修改内容\n3. 支持回退上一版本'),
    ['移除冗余技术标签', '聚焦本次热更修改内容', '支持回退上一版本'],
  );
  assert.deepEqual(
    parseHotUpdateChangelog('2.4.0-p35：优化热更新弹窗；移除技术标签；支持回退上一版本'),
    ['优化热更新弹窗', '移除技术标签', '支持回退上一版本'],
  );
  assert.deepEqual(
    parseHotUpdateChangelog('① 移除底层校验标签 ② 聚焦更新内容 ③ 回退改为上一版本'),
    ['移除底层校验标签', '聚焦更新内容', '回退改为上一版本'],
  );
  assert.deepEqual(
    parseHotUpdateChangelog('2.4.0-p34：补齐战术资料主题覆盖'),
    ['补齐战术资料主题覆盖'],
  );
});

test('version display labels format builtin and hot patches consistently', () => {
  assert.equal(formatHotPatchLabel('2.4.0-p35'), '补丁 P35');
  assert.equal(formatUiVersionLabel('2.4.0-p35', '2.4.0', 'stable'), 'v2.4.0 · 补丁 P35');
  assert.equal(formatTriggerVersionLabel('2.4.0-p35', '2.4.0', 'stable'), 'v2.4.0·P35');
});

test('version display labels safely guard missing or undefined nativeVersion/uiVersion without emitting vundefined', () => {
  assert.equal(formatTriggerVersionLabel(undefined, undefined, 'builtin'), '');
  assert.equal(formatTriggerVersionLabel('', '', 'builtin'), '');
  assert.equal(formatTriggerVersionLabel(null, null, 'stable'), '');
  assert.equal(formatTriggerVersionLabel('   ', '   ', 'builtin'), '');
  assert.equal(formatTriggerVersionLabel('3.1.2-p4', undefined, 'stable'), 'v3.1.2·P4');
  assert.equal(formatTriggerVersionLabel('3.1.2-p4', '', 'stable'), 'v3.1.2·P4');
  assert.equal(formatTriggerVersionLabel('3.1.2', undefined, 'builtin'), 'v3.1.2');
  assert.equal(formatTriggerVersionLabel(undefined, '3.1.2', 'builtin'), 'v3.1.2');
  assert.equal(formatTriggerVersionLabel('custom-hotfix', undefined, 'stable'), 'vcustom-hotfix');

  assert.equal(formatUiVersionLabel(undefined, undefined, 'builtin'), '');
  assert.equal(formatUiVersionLabel('', '', 'stable'), '');
  assert.equal(formatUiVersionLabel('3.1.2-p4', undefined, 'stable'), 'v3.1.2 · 补丁 P4');
  assert.equal(formatUiVersionLabel(undefined, '3.1.2', 'builtin'), 'v3.1.2');

  for (const out of [
    formatTriggerVersionLabel(undefined, undefined, 'builtin'),
    formatTriggerVersionLabel('3.1.2-p4', undefined, 'stable'),
    formatUiVersionLabel(undefined, undefined, 'builtin'),
    formatUiVersionLabel('3.1.2-p4', undefined, 'stable'),
  ]) {
    assert.doesNotMatch(out, /undefined|null/i);
    assert.notEqual(out, 'v');
  }
});

test('MobileHotUpdateControl enables overlay dialog with is-overlay class unless silent is true', () => {
  withMockMobileUpdateBrowser({ search: '?overlay=1' }, () => {
    const overlayHtml = renderToStaticMarkup(
      createElement(MobileHotUpdateControl, { variant: 'full', overlay: true, headless: true }),
    );
    assert.match(overlayHtml, /<dialog class="m-update-dialog is-overlay"/);
    assert.match(overlayHtml, /版本与热更新/);
    assert.match(overlayHtml, /立即下载更新 \(补丁 P2\)/);
    assert.match(overlayHtml, /支持悬浮窗抽屉热更新/);

    const standardHtml = renderToStaticMarkup(
      createElement(MobileHotUpdateControl, { variant: 'full', overlay: false, headless: true }),
    );
    assert.match(standardHtml, /<dialog class="m-update-dialog"/);
    assert.doesNotMatch(standardHtml, /is-overlay/);

    const silentHtml = renderToStaticMarkup(
      createElement(MobileHotUpdateControl, { variant: 'full', overlay: true, silent: true }),
    );
    assert.equal(silentHtml, '');
  });
});

test('MobileApp mounts MobileHotUpdateControl outside topbar in guiding overlay mode and TelemetryMobileApp keeps overlay dialog', () => {
  const guidingSession = JSON.stringify({
    step: 'guide',
    compId: META_COMPS[0]?.id ?? null,
    bans: { bannedCovenants: [], bannedOperators: [] },
    rounds: {},
  });
  const fullHtml = withMockMobileUpdateBrowser(
    { search: '?overlay=1', sessionJson: guidingSession },
    () => renderToStaticMarkup(createElement(MobileApp)),
  );
  assert.match(fullHtml, /class="mobile-app is-overlay is-overlay-hud-v2"/);
  assert.match(fullHtml, /<dialog class="m-update-dialog is-overlay"/);
  const topbarMatch = fullHtml.match(/<header class="m-ov-topbar"[^>]*>[\s\S]*?<\/header>/);
  assert.ok(topbarMatch, 'expected m-ov-topbar header in MobileApp overlay markup');
  assert.doesNotMatch(topbarMatch[0], /m-update-dialog/);
  assert.ok(
    fullHtml.indexOf('m-update-dialog is-overlay') < fullHtml.indexOf('<header class="m-ov-topbar"'),
    'expected MobileHotUpdateControl dialog to mount directly under .mobile-app before m-ov-topbar',
  );

  const liteHtml = withMockMobileUpdateBrowser(
    { search: '?overlay=1' },
    () => renderToStaticMarkup(createElement(TelemetryMobileApp)),
  );
  assert.match(liteHtml, /class="mlite-root"/);
  assert.match(liteHtml, /<dialog class="m-update-dialog is-overlay"/);
});

test('formatHotUpdateError maps network and integrity failures to actionable hints', () => {
  assert.equal(formatHotUpdateError(null), null);
  assert.equal(formatHotUpdateError('   '), null);
  assert.match(formatHotUpdateError('net::ERR_CONNECTION_REFUSED') ?? '', /连接被拒绝.*系统代理.*net::ERR_CONNECTION_REFUSED/);
  assert.match(formatHotUpdateError('net::ERR_TIMED_OUT') ?? '', /超时.*net::ERR_TIMED_OUT/);
  assert.match(formatHotUpdateError('The operation was aborted due to timeout') ?? '', /超时.*aborted due to timeout/);
  assert.match(formatHotUpdateError('Download stalled') ?? '', /超时.*Download stalled/);
  assert.match(formatHotUpdateError('The operation was aborted') ?? '', /重置.*The operation was aborted/);
  assert.match(formatHotUpdateError('net::ERR_CONNECTION_RESET') ?? '', /重置.*ERR_CONNECTION_RESET/);
  assert.match(formatHotUpdateError('net::ERR_NAME_NOT_RESOLVED') ?? '', /域名解析失败.*net::ERR_NAME_NOT_RESOLVED/);
  assert.match(formatHotUpdateError('Hot update size or SHA-256 mismatch') ?? '', /校验未通过.*SHA-256 mismatch/);
  assert.match(formatHotUpdateError('HTTP 500') ?? '', /更新服务器暂时异常.*HTTP 500/);
  assert.match(formatHotUpdateError('HTTP 429') ?? '', /过于频繁.*HTTP 429/);
  assert.match(formatHotUpdateError('HTTP 404') ?? '', /更新请求异常.*HTTP 404/);
  assert.equal(formatHotUpdateError('custom unhandled error'), 'custom unhandled error');
});

function createMirrorChyanState(overrides: Partial<MirrorChyanState> = {}): MirrorChyanState {
  return {
    configured: true,
    purchaseUrl: 'https://mirrorchyan.com?source=test',
    projectUrl: null,
    hasCdk: false,
    cdkMasked: '',
    cdkExpiredAt: null,
    channel: 'stable',
    latestVersion: '3.2.0',
    hasUpdate: true,
    releaseNote: null,
    filesize: 146486067,
    canDownload: false,
    status: 'available',
    downloadProgress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    errorCode: null,
    error: null,
    stagedFileName: null,
    needsInstallPermission: false,
    lastCheckedAt: null,
    ...overrides,
  };
}

test('MirrorChyan display helpers format expiry, bytes, CDK error codes and fallback hints', () => {
  assert.equal(formatMirrorChyanExpiry(null), null);
  assert.equal(formatMirrorChyanExpiry(undefined), null);
  assert.equal(formatMirrorChyanExpiry(0), null);
  assert.equal(formatMirrorChyanExpiry(-100), null);

  const targetDate = new Date(2027, 5, 15, 12, 0, 0).getTime();
  assert.deepEqual(
    formatMirrorChyanExpiry(targetDate, new Date(2027, 5, 10).getTime()),
    { label: '到期：2027-06-15', isExpired: false },
  );
  assert.deepEqual(
    formatMirrorChyanExpiry(Math.floor(targetDate / 1000), new Date(2027, 5, 20).getTime()),
    { label: '已过期 (2027-06-15)', isExpired: true },
  );

  assert.equal(formatMirrorChyanBytes(null), '0 B');
  assert.equal(formatMirrorChyanBytes(0), '0 B');
  assert.equal(formatMirrorChyanBytes(512), '512 B');
  assert.equal(formatMirrorChyanBytes(512 * 1024), '512 KB');
  assert.equal(formatMirrorChyanBytes(146486067), '139.7 MB');

  for (const code of [7001, 7002, 7003, 7004, 7005, 8009]) {
    assert.equal(isMirrorChyanCdkError(code), true, `expected ${code} to be CDK error`);
  }
  for (const code of [8001, 1001, 8002, 0, -1, null, undefined]) {
    assert.equal(isMirrorChyanCdkError(code), false, `expected ${String(code)} not to be CDK error`);
  }

  assert.equal(shouldShowMirrorChyanFallbackHint(null), false);
  assert.equal(shouldShowMirrorChyanFallbackHint(createMirrorChyanState({ configured: false })), false);
  assert.equal(shouldShowMirrorChyanFallbackHint(createMirrorChyanState({ hasUpdate: false })), false);
  assert.equal(shouldShowMirrorChyanFallbackHint(createMirrorChyanState({ canDownload: true })), false);
  assert.equal(shouldShowMirrorChyanFallbackHint(createMirrorChyanState()), true);
});

test('整包分流不混用不同版本的下载票据，失效 CDK 回到免费渠道，已验包继续安装', () => {
  const update = { version: '3.2.0', downloadUrl: GITHUB_RELEASE_URL };
  const mc = createMirrorChyanState({ hasCdk: true, canDownload: true });
  assert.equal(nativeUpdateMode(update, null), 'free');
  assert.equal(nativeUpdateMode(update, mc), 'cdk');
  assert.equal(nativeTransfer({nativeUpdate:update,mirrorchyan:{ ...mc, status: 'downloading' }})?.status, 'downloading');
  for (const difference of [{ configured: false }, { hasCdk: false }, { errorCode: 7002 }, { errorCode: 7001 },
    { cdkExpiredAt: 1 }, { latestVersion: '3.1.9' }, { canDownload: false }]) {
    assert.equal(nativeUpdateMode(update, { ...mc, ...difference }), 'free');
  }
  assert.equal(nativeTransfer({nativeUpdate:update,mirrorchyan:{ ...mc, status: 'ready', stagedFileName: 'file.apk', errorCode: 7003 }})?.status, 'ready');
  assert.equal(OFFICIAL_DOWNLOADS.github, GITHUB_RELEASE_URL);
  assert.equal(OFFICIAL_DOWNLOADS.quark, 'https://pan.quark.cn/s/1a3556488849');
  assert.equal(UPDATE_QQ_GROUP, OFFICIAL_QQ_GROUP);
  assert.ok(canOpenLegacyDownload('github', GITHUB_RELEASE_URL));
  assert.ok(!canOpenLegacyDownload('quark', GITHUB_RELEASE_URL));
  assert.ok(!canOpenLegacyDownload('github', 'https://github.com/other/releases/latest'));
});

test('双端整包按下载状态展示官方渠道、覆盖更新、进度和已验包安装操作', () => {
  const update = { version: '3.2.0', downloadUrl: GITHUB_RELEASE_URL };
  for (const platform of ['windows', 'android'] as const) {
    const panel = (mc: MirrorChyanState, portableCleanup = false) => renderToStaticMarkup(createElement(NativeUpdatePanel, {
      platform, update, mc, portableCleanup, busy: mc.status === 'downloading',
      openLegacy: () => {}, download: () => {}, install: () => {},
    }));
    const free = panel(createMirrorChyanState());
    assert.match(free, /夸克网盘.*复制链接.*GitHub Releases.*v3\.2\.0 · 复制链接.*1042680905/);
    assert.match(free, platform === 'windows' ? /保留 PRTS-Data/ : /应用外备份/);
    assert.match(free, /已有 Mirror酱 CDK/);
    const mc = createMirrorChyanState({ hasCdk: true, canDownload: true });
    assert.match(panel(mc), /Mirror酱 一键覆盖更新/);
    const progress = panel({ ...mc, status: 'downloading', downloadProgress: 37 });
    assert.match(progress, /高速下载中 37%/);
    assert.doesNotMatch(progress, /一键覆盖更新|立即启动新版|立即覆盖安装/);
    const ready = createMirrorChyanState({ status: 'ready', stagedFileName: platform === 'windows' ? 'package.exe' : 'package.apk' });
    assert.match(panel(ready), platform === 'windows' ? /立即启动新版并退出当前版/ : /立即覆盖安装新版 APK/);
    if (platform === 'windows') assert.match(panel(ready, true), /立即启动新版并清理旧版/);
  }
});

test('Windows 暂停直下时保留网页、免费渠道、CDK 设置与已验包操作', () => {
  const mc = createMirrorChyanState({ hasCdk: true, canDownload: true, cdkMasked: 'ab••••yz' });
  const panel = (state: MirrorChyanState) => renderToStaticMarkup(createElement(NativeUpdatePanel, {
    platform: 'windows', update: { version: '3.2.0', downloadUrl: GITHUB_RELEASE_URL }, mc: state,
    busy: false, openLegacy: () => {}, purchase: () => {}, save: () => {}, install: () => {}, reveal: () => {},
  }));
  const html = panel(mc);
  assert.match(html, /避免重复消耗 CDK 次数.*前往 Mirror酱 网页高速下载/);
  assert.match(html, /夸克网盘.*GitHub Releases.*QQ 群文件.*ab••••yz/);
  assert.doesNotMatch(html, /一键覆盖更新/);
  assert.doesNotMatch(panel(createMirrorChyanState()), /填入即可在程序内一键|网页高速下载/);
  const ready = panel({ ...mc, status: 'ready', stagedFileName: 'verified.exe' });
  assert.match(ready, /立即启动新版.*打开所在文件夹/);
  assert.doesNotMatch(ready, /网页高速下载|暂停内置下载/);
});

test('整包首次和次日提醒，同日仅新版本再提醒', () => {
  const state = createAvailableUpdateState();
  state.availableUi = null;
  state.nativeUpdate = { version: '3.2.0', downloadUrl: GITHUB_RELEASE_URL };
  const now = new Date(2026, 11, 21, 11);
  const first = shouldAutoPromptHotUpdate(state, null, now);
  assert.ok(first.shouldOpen);
  const record = { lastVersionKey: first.versionKey!, lastDate: first.today };
  assert.equal(shouldAutoPromptHotUpdate(state, record, now).shouldOpen, false);
  assert.equal(shouldAutoPromptHotUpdate(state, record, new Date(2026, 11, 22)).shouldOpen, true);
  state.nativeUpdate.version = '3.2.1';
  assert.equal(shouldAutoPromptHotUpdate(state, record, now).shouldOpen, true);
  state.updatesDisabled = true;
  assert.equal(shouldAutoPromptHotUpdate(state, null, now).shouldOpen, false);
});

test('MobileHotUpdateControl stays silent when MirrorChyan is unconfigured and renders MirrorChyan controls when configured', () => {
  const unconfiguredState = createAvailableUpdateState();
  unconfiguredState.nativeUpdate = { version: '3.2.0', downloadUrl: 'https://github.com/example/releases/latest' };
  unconfiguredState.mirrorchyan = createMirrorChyanState({ configured: false });

  withMockMobileUpdateBrowser({ updateState: unconfiguredState }, () => {
    const html = renderToStaticMarkup(
      createElement(MobileHotUpdateControl, { variant: 'full', overlay: false, headless: true }),
    );
    assert.doesNotMatch(html, /Mirror酱/);
    assert.doesNotMatch(html, /m-mc-box/);
    assert.match(html, /手动下载/);
    assert.match(html, /夸克网盘/);
    assert.match(html, /GitHub Releases/);
    assert.match(html, /1042680905/);
  });

  const configuredState = createAvailableUpdateState();
  configuredState.nativeUpdate = {
    version: '3.2.0',
    size: 48234781,
    notes: '1. 升级原生底壳至 v3.2.0\n2. 修复悬浮顶栏触控响应',
    downloadUrl: 'https://github.com/example/releases/latest',
  };
  configuredState.mirrorchyan = createMirrorChyanState({
    configured: true,
    hasCdk: true,
    cdkMasked: 'ab••••yz',
    cdkExpiredAt: new Date(2028, 0, 15, 12, 0, 0).getTime(),
    canDownload: true,
    status: 'ready',
    stagedFileName: 'PRTS-v3.2.0.apk',
    needsInstallPermission: true,
  });

  withMockMobileUpdateBrowser({ updateState: configuredState }, () => {
    const html = renderToStaticMarkup(
      createElement(MobileHotUpdateControl, { variant: 'full', overlay: false, headless: true }),
    );
    assert.match(html, /客户端整包更新/);
    assert.match(html, /升级原生底壳至 v3\.2\.0/);
    assert.match(html, /修复悬浮顶栏触控响应/);
    assert.match(html, /Mirror酱 高速更新通道/);
    assert.match(html, /ab••••yz/);
    assert.match(html, /到期：2028-01-15/);
    assert.match(html, /SHA-256 校验通过 · PRTS-v3\.2\.0\.apk/);
    assert.match(html, /请先在系统设置中允许安装未知来源应用/);
    assert.match(html, /立即覆盖安装新版 APK/);
    assert.match(html, /手动下载/);
  });
  configuredState.nativeUpdate = null;
  withMockMobileUpdateBrowser({ updateState: configuredState }, () => {
    assert.match(renderToStaticMarkup(createElement(MobileHotUpdateControl, { overlay: true, headless: true })), /立即覆盖安装新版 APK/);
  });
});

test('中转能力和目标资格缺一不可，未配置 Mirror酱 也可在两版安卓显示', () => {
  for (const variant of ['full','lite'] as const) {
    const updateState: UpdateState = { ...createAvailableUpdateState(), mirrorchyan:null,
      nativeUpdate:{version:'3.2.0',size:4096,sha256:'a'.repeat(64),
        downloadUrl:`https://github.com/Tenkinoko-Hen/prts-stronghold/releases/download/v3.2.0/PRTS-Stronghold-${variant === 'full' ? 'Full' : 'Lite'}-3.2.0-Android.apk`} };
    const render = () => withMockMobileUpdateBrowser({updateState}, () =>
      renderToStaticMarkup(createElement(MobileHotUpdateControl, {variant,overlay:false})));
    updateState.githubRelayAvailable = true;
    assert.doesNotMatch(render(), /GitHub 中转下载/);
    updateState.githubRelayDownload = true;
    assert.match(render(), /nu-primary.*GitHub 中转下载.*手动下载/);
    updateState.githubRelayAvailable = false;
    assert.doesNotMatch(render(), /GitHub 中转下载/);
  }
});

test('双端高速领先或摘要冲突时保留免费目标，下载与安装显示实际版本及大小', () => {
  for (const platform of ['windows','android'] as const) {
    const mc = createMirrorChyanState({hasCdk:true,canDownload:true,latestVersion:'2.2.0'});
    const update = {version:'2.2.0',downloadUrl:'',size:21,notes:'高速新版说明'};
    const render = (mirror: MirrorChyanState, transfer?: NativeTransfer) => renderToStaticMarkup(createElement(NativeUpdatePanel, {
      platform, update, mc:mirror, transfer, relayVersion:'2.1.0', busy:false,
      openLegacy:()=>{}, download:()=>{}, install:()=>{}, relay:()=>{},
    }));
    assert.match(render(mc), /v2\.2\.0.*一键覆盖更新.*GitHub 中转下载 · v2\.1\.0/);
    const task: NativeTransfer = {source:'mirror',version:'2.2.0',status:'error',downloadedBytes:0,
      downloadProgress:0,totalBytes:21,error:'CDK 今日下载次数已达上限'};
    const failed = render({...mc,canDownload:false,errorCode:7003},task);
    assert.match(failed, /GitHub 中转下载 · v2\.1\.0.*次数已达上限.*GitHub Releases.*v2\.1\.0/);
    const ready = render(mc,{...task,source:'github',version:'2.1.0',status:'ready',totalBytes:17,
      error:null,stagedFileName:'verified',downloadProgress:100,downloadedBytes:17});
    assert.match(ready, /v2\.1\.0.*17 B.*SHA-256 校验通过.*立即(启动新版|覆盖安装)/);
    assert.doesNotMatch(ready, /高速新版说明|v2\.2\.0|21 B/);
    update.version = '2.1.0';
    const conflict = {...mc,latestVersion:'2.1.0',canDownload:false,error:'安装包 SHA-256 与正式清单冲突，请改用其他下载渠道'};
    assert.equal(nativeUpdateMode(update,conflict),'free');
    const blocked = render(conflict);
    assert.match(blocked,/GitHub 中转下载 · v2\.1\.0.*手动下载.*SHA-256 与正式清单冲突/);
    assert.doesNotMatch(blocked,/一键覆盖更新/);
  }
});

test('双端中转与高速独立选择，校验、失败、已验包及手动三渠道不依赖票据', () => {
  const update = { version:'3.2.0',downloadUrl:'',size:4096 };
  for (const platform of ['windows','android'] as const) {
    const panel = (mc: MirrorChyanState | null, transfer?: NativeTransfer) => {
      const html = renderToStaticMarkup(createElement(NativeUpdatePanel, { platform,update,mc,transfer,
        openLegacy:()=>{},download:()=>{},install:()=>{},stop:()=>{},relay:()=>{},busy:false }));
      assert.match(html,/手动下载.*夸克网盘.*GitHub Releases.*QQ 群文件/);
      return html;
    };
    const mc = createMirrorChyanState({hasCdk:true,canDownload:true});
    assert.match(panel(mc),/一键覆盖更新.*GitHub 中转下载/);
    for (const errorCode of [7001,7002,7003]) {
      const html = panel({...mc,errorCode});
      assert.match(html,/nu-primary.*GitHub 中转下载/);
      assert.doesNotMatch(html,/一键覆盖更新/);
    }
    const task: NativeTransfer = { source:'github',version:update.version,status:'downloading',downloadedBytes:2048,totalBytes:4096,downloadProgress:50 };
    for (const status of ['downloading','verifying'] as const) {
      const html = panel(null,{...task,status});
      assert.match(html,/GitHub 中转(下载中 50%|校验中).*2(\.0)? KB.*4(\.0)? KB.*停止下载/);
      assert.doesNotMatch(html,/立即启动新版|立即覆盖安装/);
    }
    const failed = panel(null,{...task,status:'error',error:'SHA-256 校验失败'});
    assert.match(failed,/GitHub 中转下载.*SHA-256 校验失败/);
    assert.doesNotMatch(failed,/立即启动新版|立即覆盖安装/);
    const ready = {...task,status:'ready' as const,stagedFileName:'verified'};
    assert.match(panel(null,ready),/立即启动新版|立即覆盖安装/);
    assert.doesNotMatch(panel(mc,ready),/一键覆盖更新|GitHub 中转下载/);
    assert.doesNotMatch(panel(null,{...ready,version:'3.1.0'}),/立即启动新版|立即覆盖安装/);
  }
});

test('ClientDownloadDialog and DownloadChannelGrid render all 4 download channels with MirrorChyan fallback and GitHub Releases', () => {
  const modalHtml = renderToStaticMarkup(
    createElement(ClientDownloadDialog, { open: true, onClose: () => {} }),
  );
  assert.match(modalHtml, /wp-dl-channels is-modal has-mirror"/);
  assert.match(modalHtml, /Windows v3\.25\.1 \/ Android v3\.25\.0/);
  assert.match(modalHtml, /Mirror酱 高速下载/);
  assert.match(modalHtml, /夸克网盘/);
  assert.match(modalHtml, /QQ 群文件/);
  assert.match(modalHtml, /GitHub Releases/);
  assert.match(modalHtml, /href="https:\/\/mirrorchyan\.com\/[^"]*source=prts_stronghold_plaza"/);
  assert.ok(modalHtml.includes(`href="${QUARK_DOWNLOAD_URL}"`), 'expected QUARK_DOWNLOAD_URL link');
  assert.ok(modalHtml.includes(OFFICIAL_QQ_GROUP), 'expected OFFICIAL_QQ_GROUP button');

  const homeHtml = renderToStaticMarkup(
    createElement(DownloadChannelGrid, { variant: 'home' }),
  );
  assert.match(homeHtml, /wp-dl-channels is-home has-mirror"/);
  assert.match(homeHtml, /Mirror酱 高速下载/);
  assert.match(homeHtml, /夸克网盘/);
  assert.match(homeHtml, /QQ 群文件/);
  assert.match(homeHtml, /GitHub Releases/);
  for (const html of [modalHtml, homeHtml]) {
    assert.match(html, /href="https:\/\/github\.com\/Tenkinoko-Hen\/prts-stronghold\/releases\/latest"[^>]*><span>Windows<\/span>/);
    assert.match(html, /href="https:\/\/github\.com\/Tenkinoko-Hen\/prts-stronghold\/releases\/tag\/v3\.25\.0"[^>]*><span>Android<\/span>/);
  }
});
