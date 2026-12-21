// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { META_COMPS } from '../data/strongholdData';
import type { BattleReport } from '../desktop/battleReportData';
import type { LanSyncBridge, LanSyncState } from '../desktop/battleReports';
import { getLanSyncMenuPresentation, LanSyncDialog } from '../desktop/LanSyncDialog';
import { encodeQrCode } from '../shared/qrCode';
import type { MobileCaptureState } from './MobileCapturePanel';
import { MobileLanPanel, type MobileLanBridgeState, type MobileLanHostState } from './MobileLanPanel';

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

const {
  MobileSecondScreen,
  SECOND_SCREEN_UI_STORAGE_KEY,
  computeSecondScreenMatchSig,
  readSecondScreenUiSnapshot,
  writeSecondScreenUiSnapshot,
} = await import('./MobileSecondScreen');
import {
  PRTS_COMPANION_FLAG_GZIP,
  PRTS_COMPANION_FLAG_RAW,
  PRTS_COMPANION_HEADER_BYTES,
  PRTS_COMPANION_MAGIC,
  decryptCompanionFrameWeb,
  encodeBase64UrlBytes,
  encryptCompanionFrameWeb,
} from './cloudCompanionCrypto';
import {
  WEB_COMPANION_ORIENT_KEY,
  buildCloudCompanionUrl,
  buildLanCompanionUrl,
  buildSlimCompSnapshot,
  cloudPollDelayMs,
  extractCloudCompanionCredentials,
  extractInitialWebPin,
  normalizeCompanionOrientation,
  normalizePinDigits,
  parseLanCompanionInput,
  pickSelectedLanIp,
  readGuideExtraComp,
  readGuideExtraTheme,
  resolveCompanionStageLayout,
  toggleCompanionOrientation,
} from './webCompanionModel';

test('云端 HTTP 在前后台限频，唤醒不抢跑，连续失败指数退避并封顶', () => {
  const last = 1_000_000;
  assert.equal(cloudPollDelayMs(false, 0, 0, last), 0);
  assert.equal(cloudPollDelayMs(false, 0, last, last), 3000);
  assert.equal(cloudPollDelayMs(true, 0, last, last), 9000);
  assert.equal(cloudPollDelayMs(false, 0, last, last + 1000), 2000);
  assert.equal(cloudPollDelayMs(false, 0, last, last + 4000), 0);
  assert.deepEqual([1, 2, 3, 4, 5, 10].map(count => cloudPollDelayMs(false, count, last, last)),
    [6000, 12000, 24000, 48000, 60000, 60000]);
  assert.equal(cloudPollDelayMs(true, 2, last, last + 5000), 31000);
});

test('buildLanCompanionUrl and parseLanCompanionInput handle multi-NIC IPs, schemes, and PIN extraction', () => {
  assert.equal(buildLanCompanionUrl('192.168.124.65', 39527, '4829'), 'http://192.168.124.65:39527/?pin=4829');
  assert.equal(buildLanCompanionUrl('192.168.5.50:39527', 39527, '0042'), 'http://192.168.5.50:39527/?pin=0042');
  assert.equal(buildLanCompanionUrl('http://127.0.0.1:39527/foo', 39527, 'bad'), 'http://127.0.0.1:39527/');

  assert.deepEqual(parseLanCompanionInput('http://192.168.124.65:39527/?pin=4829'), {
    hostPort: '192.168.124.65:39527',
    pin: '4829',
  });
  assert.deepEqual(parseLanCompanionInput('192.168.5.50:39527/?p=0731'), {
    hostPort: '192.168.5.50:39527',
    pin: '0731',
  });
  assert.deepEqual(parseLanCompanionInput('192.168.1.10:39527'), {
    hostPort: '192.168.1.10:39527',
    pin: '',
  });
  assert.deepEqual(parseLanCompanionInput('192.168.1.10'), {
    hostPort: '192.168.1.10:39527',
    pin: '',
  });
  assert.deepEqual(parseLanCompanionInput('无线副屏直连链接：http://192.168.124.65:39527/?pin=4829。'), {
    hostPort: '192.168.124.65:39527',
    pin: '4829',
  });
  assert.equal(parseLanCompanionInput(''), null);
  assert.equal(parseLanCompanionInput('192.168.1.10:99999'), null);
});

test('安卓主机 /companion 区分同名广场路由，扫码直连并在换码后保留本地配对入口', async () => {
  const { default: WebCompanionApp } = await import('./WebCompanionApp');
  const globals = globalThis as Record<string, unknown>;
  const old = globals.window;
  const render = (url: string, local: boolean) => {
    globals.window = { location: new URL(url), __PRTS_LAN_WEB__: local, innerWidth: 844, innerHeight: 390 };
    return renderToStaticMarkup(createElement(WebCompanionApp));
  };
  try {
    const host = 'http://192.168.1.20:39527/companion';
    const connecting = render(`${host}?pin=0042`, true);
    assert.match(connecting, /正在连接主机的无线网页副屏/);
    assert.match(connecting, /192\.168\.1\.20:39527/);
    assert.doesNotMatch(connecting, /E2EE 跨网加密/);
    assert.match(render(host, true), /输入主机 4 位配对码/);
    const cloud = render('https://plaza.prts325.top/companion', false);
    assert.match(cloud, /E2EE 跨网加密/);
    assert.doesNotMatch(cloud, /输入主机 4 位配对码/);
  } finally {
    if (old === undefined) delete globals.window;
    else globals.window = old;
  }
});

test('extractInitialWebPin prioritizes URL query over hash over sessionStorage and validates 4 digits', () => {
  assert.equal(normalizePinDigits('4829'), '4829');
  assert.equal(normalizePinDigits('482'), '');
  assert.equal(extractInitialWebPin('?pin=4829', '#pin=1111', '2222'), '4829');
  assert.equal(extractInitialWebPin('?companion=1', '#pin=3141', '2222'), '3141');
  assert.equal(extractInitialWebPin('?companion=1', '#9087', '2222'), '9087');
  assert.equal(extractInitialWebPin('', '', '6543'), '6543');
  assert.equal(extractInitialWebPin('?pin=abc', '#bad', '99'), '');
});

test('pickSelectedLanIp preserves user selection across refreshes and falls back cleanly when NIC disappears', () => {
  const nics = ['192.168.124.65', '192.168.5.50'];
  assert.equal(pickSelectedLanIp(nics, '192.168.5.50'), '192.168.5.50');
  assert.equal(pickSelectedLanIp(nics, '10.0.0.5'), '192.168.124.65');
  assert.equal(pickSelectedLanIp([], '192.168.5.50'), '');
});

test('buildSlimCompSnapshot strips heavy image data URLs and stays under 16 KB guide.extra budget', () => {
  const base = META_COMPS[0];
  const bloated = {
    ...base,
    id: 'custom-seq1-test',
    title: '工坊自建六炎双核测试阵',
    imageUrl: `data:image/png;base64,${'A'.repeat(250_000)}`,
    secondaryImageUrl: `data:image/png;base64,${'B'.repeat(250_000)}`,
    strategistTip: '超长攻略提示'.repeat(120),
  };
  const slim = buildSlimCompSnapshot(bloated);
  assert.equal(slim.imageUrl, '');
  assert.equal(slim.secondaryImageUrl, undefined);
  const serialized = JSON.stringify({ theme: 'closure', activeComp: slim });
  assert.ok(Buffer.byteLength(serialized, 'utf8') < 16 * 1024);

  const guidePayload = { extra: { theme: 'closure', activeComp: slim } };
  assert.equal(readGuideExtraTheme(guidePayload), 'closure');
  assert.equal(readGuideExtraTheme({ extra: { theme: 'unknown' } }), null);
  const parsedComp = readGuideExtraComp(guidePayload);
  assert.equal(parsedComp?.id, 'custom-seq1-test');
  assert.equal(parsedComp?.title, '工坊自建六炎双核测试阵');
  assert.ok((parsedComp?.phases.length ?? 0) > 0);

  // Pathological worst-case 6-phase dense Chinese comp must also stay strictly under 16 KB
  const maximalUnicode = {
    ...base,
    id: 'workshop-maximal-6phase',
    title: '重'.repeat(80),
    subtitle: '副'.repeat(80),
    strategist: '策'.repeat(40),
    strategistTip: '思'.repeat(400),
    coreHighlight: '核'.repeat(300),
    covenants: Array.from({ length: 8 }, () => '盟'.repeat(24)),
    equipmentTips: Array.from({ length: 6 }, () => '装'.repeat(150)),
    phases: Array.from({ length: 6 }, (_, idx) => ({
      phaseName: `阶段${idx + 1}${'名'.repeat(40)}`,
      rounds: 'R1-R15',
      shopTier: 'VI本成型',
      covenantTarget: '标'.repeat(60),
      fieldOperators: Array.from({ length: 12 }, () => ({
        name: '干'.repeat(24),
        tier: 'VI',
        role: '职'.repeat(36),
        note: '注'.repeat(48),
      })),
      benchOperators: Array.from({ length: 10 }, () => ({
        name: '备'.repeat(24),
        tier: 'V',
        note: '替'.repeat(36),
      })),
      keyActions: Array.from({ length: 4 }, () => '动'.repeat(80)),
    })),
    roundPace: Array.from({ length: 15 }, (_, i) => ({
      round: i + 1,
      tier: 6,
      action: '节'.repeat(200),
    })),
  };
  const ultraSlim = buildSlimCompSnapshot(maximalUnicode);
  const ultraBytes = Buffer.byteLength(JSON.stringify({ theme: 'protocol', activeComp: ultraSlim }), 'utf8');
  assert.ok(ultraBytes < 16 * 1024, `expected worst-case guide.extra (${ultraBytes} B) < 16384 B`);
});

test('getLanSyncMenuPresentation gates QR/no-install menu copy strictly on Boolean(state?.webCompanion)', () => {
  assert.deepEqual(getLanSyncMenuPresentation(null), {
    label: '无线网页副屏',
    meta: '未开启',
    isLive: false,
  });
  assert.deepEqual(getLanSyncMenuPresentation({ enabled: false, peerCount: 0 }), {
    label: '无线网页副屏',
    meta: '未开启',
    isLive: false,
  });
  assert.deepEqual(getLanSyncMenuPresentation({ enabled: false, peerCount: 0, webCompanion: false }), {
    label: '无线网页副屏',
    meta: '未开启',
    isLive: false,
  });
  assert.deepEqual(getLanSyncMenuPresentation({ enabled: true, peerCount: 2 }), {
    label: '无线网页副屏',
    meta: '已连 2 台',
    isLive: true,
  });
  assert.deepEqual(getLanSyncMenuPresentation({ enabled: false, peerCount: 0, webCompanion: true }), {
    label: '无线网页副屏（扫码免装）',
    meta: '二维码',
    isLive: false,
  });
  assert.deepEqual(getLanSyncMenuPresentation({ enabled: true, peerCount: 3, webCompanion: true }), {
    label: '无线网页副屏（扫码免装）',
    meta: '已连 3 台',
    isLive: true,
  });
});

test('手机与平板网页主机只在启用且可用时展示当前地址和配对码，不再渲染接收表单', () => {
  const state: MobileLanHostState = {
    enabled: true, webCompanion: true, port: 40127, pin: '4829', peerCount: 2,
    addresses: ['192.168.124.65', '192.168.5.50'], lastSyncAt: 0, error: '',
  };
  const render = (patch: Partial<MobileLanHostState>) => renderToStaticMarkup(createElement(MobileLanPanel, {
    sharedHost: { ...state, ...patch }, defaultExpanded: true, hostSupported: true,
    onToggleHost: () => state, onRefreshHostPin: () => state,
  }));
  const live = render({});
  assert.match(live, /aria-label="无线网页副屏二维码：http:\/\/192\.168\.124\.65:40127\/companion\?pin=4829"/);
  for (const token of ['已连接 2 台', '换配对码', '复制链接', '192.168.5.50', '关闭主机']) assert.ok(live.includes(token));
  assert.doesNotMatch(live, /<input|连接电脑|USB 直连/);
  const rotated = render({ pin: '0042', addresses: ['192.168.5.50'] });
  assert.ok(rotated.includes('http://192.168.5.50:40127/companion?pin=0042'));
  assert.doesNotMatch(rotated, /pin=4829/);
  for (const patch of [{ enabled: false }, { webCompanion: false }, { addresses: [] }, { pin: '' }]) {
    assert.doesNotMatch(render(patch), /m-lan-qr|复制链接|[?]pin=/);
  }
  assert.match(render({ enabled: false }), /开启主机/);
  assert.match(render({ addresses: [] }), /未找到局域网地址.*个人热点.*返回本页.*自动刷新/);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const bridge = { openNetworkSettings: () => true, openHotspotSettings: () => true };
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { PRTSLanHost: bridge } });
    assert.match(render({ addresses: [] }), /Wi-Fi 设置<\/button>.*个人热点设置<\/button>/);
    assert.doesNotMatch(render({}), /Wi-Fi 设置|个人热点设置/);
    Reflect.deleteProperty(bridge, 'openHotspotSettings');
    assert.match(render({ addresses: [] }), /Wi-Fi 设置/);
    assert.doesNotMatch(render({ addresses: [] }), /个人热点设置/);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('LanSyncDialog gates offline QR on webCompanion and no longer directs users to the removed Android receiver', () => {
  const noopState: LanSyncState = {
    enabled: false,
    port: 39527,
    pin: '4829',
    addresses: ['192.168.124.65', '192.168.5.50'],
    peerCount: 0,
    lastSyncAt: null,
    error: '',
  };
  const stubApi: LanSyncBridge = {
    getState: async () => noopState,
    setEnabled: async () => noopState,
    refreshPin: async () => noopState,
    setupUsbReverse: async () => noopState,
    syncGuide: async () => noopState,
    onState: () => () => {},
  };

  assert.equal(
    renderToStaticMarkup(createElement(LanSyncDialog, { open: false, state: { ...noopState, webCompanion: true }, api: stubApi, onClose: () => {} })),
    '',
  );

  // 1. Legacy v3.0.1 native shell (webCompanion omitted / false): zero QR SVG, zero web-companion copy
  const forbiddenLegacyTokens = [
    'd-lan-qr-svg',
    'd-lan-qr-col',
    'd-lan-qr-plate',
    'd-lan-qr-placeholder',
    'role="radiogroup"',
    '扫码',
    '二维码',
    '免装',
    '网页直连',
    '浏览器',
    'iPhone',
    'iPad',
    '?pin=',
  ];

  for (const webCompanion of [undefined, false] as const) {
    for (const productMode of ['full', 'telemetry'] as const) {
      const legacyIdleHtml = renderToStaticMarkup(
        createElement(LanSyncDialog, {
          open: true,
          productMode,
          state: {
            ...noopState,
            webCompanion,
            enabled: false,
            usbReverse: {
              adbAvailable: false,
              status: 'no-adb',
              devices: [],
              unauthorized: [],
              loopbackTarget: '127.0.0.1:39527',
              message: '未找到 ADB',
            },
          },
          api: stubApi,
          onClose: () => {},
        }),
      );
      assert.ok(legacyIdleHtml.includes('无线网页副屏 · 局域网 / USB 直连'));
      assert.ok(legacyIdleHtml.includes('d-lan-pair-card is-legacy'));
      assert.ok(legacyIdleHtml.includes('本机内网地址'));
      assert.ok(legacyIdleHtml.includes('192.168.124.65:39527'));
      assert.ok(legacyIdleHtml.includes('192.168.5.50:39527'));
      assert.ok(legacyIdleHtml.includes('4829'));
      assert.ok(legacyIdleHtml.includes('请升级电脑端后再连接新副屏'));
      for (const token of forbiddenLegacyTokens) {
        assert.equal(legacyIdleHtml.includes(token), false, `legacy idle (${String(webCompanion)}/${productMode}) leaked "${token}"`);
      }

      const legacyLiveUsbHtml = renderToStaticMarkup(
        createElement(LanSyncDialog, {
          open: true,
          productMode,
          state: {
            ...noopState,
            webCompanion,
            enabled: true,
            peerCount: 1,
            usbReverse: {
              adbAvailable: true,
              status: 'ready',
              devices: ['SERIAL01'],
              unauthorized: [],
              loopbackTarget: '127.0.0.1:39527',
              message: 'USB 转发已就绪',
            },
          },
          api: stubApi,
          onClose: () => {},
        }),
      );
      assert.ok(legacyLiveUsbHtml.includes('已开启旧版局域网配对通道'));
      assert.ok(legacyLiveUsbHtml.includes('已自动转发 1 台 USB 设备，地址 127.0.0.1:39527'));
      assert.doesNotMatch(legacyLiveUsbHtml, /无线副屏同步|手机副屏填|安卓客户端/);
      assert.equal(legacyLiveUsbHtml.includes('127.0.0.1:39527 (USB)'), false);
      for (const token of forbiddenLegacyTokens) {
        assert.equal(legacyLiveUsbHtml.includes(token), false, `legacy live (${String(webCompanion)}/${productMode}) leaked "${token}"`);
      }
    }
  }

  // Legacy shell with empty LAN addresses falls back cleanly
  const legacyNoNicHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      state: { ...noopState, addresses: [], enabled: true },
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(legacyNoNicHtml.includes('未检测到局域网 IPv4，可使用下方 USB 数据线直连'));
  for (const token of forbiddenLegacyTokens) {
    assert.equal(legacyNoNicHtml.includes(token), false, `legacy empty-NIC leaked "${token}"`);
  }

  // 2. New 3.1.2+ native shell (webCompanion === true): renders built-in offline QR code & subnet switcher
  const newIdleHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      state: { ...noopState, webCompanion: true, enabled: false },
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(newIdleHtml.includes('无线网页副屏 · 手机 / iPad 扫码免装网页直连'));
  assert.ok(newIdleHtml.includes('d-lan-qr-placeholder'));
  assert.ok(newIdleHtml.includes('自动生成离线直连二维码'));
  assert.ok(newIdleHtml.includes('role="radiogroup"'));
  assert.ok(newIdleHtml.includes('扫码免填 · 换码后需重新连接'));

  const newLiveHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      state: {
        ...noopState,
        webCompanion: true,
        enabled: true,
        peerCount: 2,
        usbReverse: {
          adbAvailable: true,
          status: 'ready',
          devices: ['SERIAL01'],
          unauthorized: [],
          loopbackTarget: '127.0.0.1:39527',
          message: 'USB 转发已就绪',
        },
      },
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(newLiveHtml.includes('d-lan-qr-svg'));
  assert.ok(newLiveHtml.includes('aria-label="无线网页副屏二维码：http://192.168.124.65:39527/?pin=4829"'));
  assert.ok(newLiveHtml.includes('相机 / 微信扫码免装直连'));
  assert.ok(newLiveHtml.includes('复制网页链接'));
  assert.doesNotMatch(newLiveHtml, /安卓 App|安卓客户端|安卓端填/);
  assert.ok(newLiveHtml.includes('127.0.0.1:39527 (USB)'));
  assert.ok(newLiveHtml.includes('http://127.0.0.1:39527/?pin=4829'));

  // New shell with empty LAN addresses and no USB shows empty QR placeholder without throwing
  const newEmptyNicHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      productMode: 'telemetry',
      state: { ...noopState, webCompanion: true, enabled: true, addresses: [] },
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(newEmptyNicHtml.includes('d-lan-qr-placeholder is-empty'));
  assert.ok(newEmptyNicHtml.includes('无线网页副屏，查看四席血量、出怪预告和伤害'));
  assert.equal(newEmptyNicHtml.includes('开局 Ban'), false);
});

test('web companion orientation helpers default to landscape, toggle cleanly, and compute stage rotation without double-rotating landscape viewports', () => {
  assert.equal(WEB_COMPANION_ORIENT_KEY, 'prts-web-companion-orient-v1');

  // normalizeCompanionOrientation defaults to 'landscape' on unset/invalid inputs
  assert.equal(normalizeCompanionOrientation(undefined), 'landscape');
  assert.equal(normalizeCompanionOrientation(null), 'landscape');
  assert.equal(normalizeCompanionOrientation(''), 'landscape');
  assert.equal(normalizeCompanionOrientation('auto'), 'landscape');
  assert.equal(normalizeCompanionOrientation(42), 'landscape');
  assert.equal(normalizeCompanionOrientation({}), 'landscape');
  assert.equal(normalizeCompanionOrientation('landscape'), 'landscape');
  assert.equal(normalizeCompanionOrientation('landscape-ccw'), 'landscape-ccw');
  assert.equal(normalizeCompanionOrientation('portrait'), 'portrait');

  // toggleCompanionOrientation flips between landscape variants and portrait
  assert.equal(toggleCompanionOrientation('landscape'), 'portrait');
  assert.equal(toggleCompanionOrientation('landscape-ccw'), 'portrait');
  assert.equal(toggleCompanionOrientation('portrait'), 'landscape');

  // Portrait physical viewport (390x844, e.g. portrait-locked phone scanning QR)
  assert.deepEqual(resolveCompanionStageLayout('landscape', 390, 844), {
    rotation: 'cw',
    stageWidth: 844,
    stageHeight: 390,
    isLandscapeStage: true,
  });
  assert.deepEqual(resolveCompanionStageLayout('landscape-ccw', 390, 844), {
    rotation: 'ccw',
    stageWidth: 844,
    stageHeight: 390,
    isLandscapeStage: true,
  });
  assert.deepEqual(resolveCompanionStageLayout('portrait', 390, 844), {
    rotation: 'none',
    stageWidth: 390,
    stageHeight: 844,
    isLandscapeStage: false,
  });

  // Native landscape physical viewports (phone unlocked sideways / iPad landscape) must never double-rotate
  assert.deepEqual(resolveCompanionStageLayout('landscape', 844, 390), {
    rotation: 'none',
    stageWidth: 844,
    stageHeight: 390,
    isLandscapeStage: true,
  });
  assert.deepEqual(resolveCompanionStageLayout('landscape', 1180, 820), {
    rotation: 'none',
    stageWidth: 1180,
    stageHeight: 820,
    isLandscapeStage: true,
  });
  assert.deepEqual(resolveCompanionStageLayout('landscape-ccw', 844, 390), {
    rotation: 'none',
    stageWidth: 844,
    stageHeight: 390,
    isLandscapeStage: true,
  });
  assert.deepEqual(resolveCompanionStageLayout('portrait', 844, 390), {
    rotation: 'none',
    stageWidth: 844,
    stageHeight: 390,
    isLandscapeStage: true,
  });

  // Defensive viewport clamping for degenerate/invalid dimensions
  assert.deepEqual(resolveCompanionStageLayout('landscape', 0, Number.NaN), {
    rotation: 'none',
    stageWidth: 1,
    stageHeight: 1,
    isLandscapeStage: true,
  });
});

test('buildCloudCompanionUrl and extractCloudCompanionCredentials enforce fragment-only key, validate formats, and encode cleanly as QR V7 ECC M', () => {
  const roomId = '0123456789abcdef0123456789abcdef';
  const keyBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) keyBytes[i] = (i * 7 + 13) & 0xff;
  const keyBase64Url = encodeBase64UrlBytes(keyBytes);
  assert.equal(keyBase64Url.length, 43);

  const cloudUrl = buildCloudCompanionUrl('https://plaza.prts325.top///', roomId, keyBase64Url);
  assert.equal(cloudUrl, `https://plaza.prts325.top/companion#room=${roomId}&k=${keyBase64Url}`);
  assert.equal(cloudUrl.includes('?'), false);
  const urlBytes = new TextEncoder().encode(cloudUrl).byteLength;
  assert.ok(urlBytes >= 116 && urlBytes <= 122, `expected cloud companion URL byteLength (${urlBytes}) within V7 M window`);

  // Verify QR encoder encodes the cloud URL directly into ISO/IEC 18004 Version 7 ECC M
  const qrMatrix = encodeQrCode(cloudUrl, 'M');
  assert.equal(qrMatrix.version, 7);
  assert.equal(qrMatrix.ecc, 'M');
  assert.equal(qrMatrix.size, 45);

  // Invalid inputs must return empty string
  assert.equal(buildCloudCompanionUrl('', roomId, keyBase64Url), '');
  assert.equal(buildCloudCompanionUrl('https://plaza.prts325.top', 'UPPERCASE0123456789abcdef0123456', keyBase64Url), '');
  assert.equal(buildCloudCompanionUrl('https://plaza.prts325.top', 'too-short', keyBase64Url), '');
  assert.equal(buildCloudCompanionUrl('https://plaza.prts325.top', roomId, 'invalid-key'), '');

  // Credential extraction: with '#', without '#', full URL, and sessionStorage JSON fallback
  assert.deepEqual(extractCloudCompanionCredentials(`#room=${roomId}&k=${keyBase64Url}`), {
    roomId,
    keyBase64Url,
  });
  assert.deepEqual(extractCloudCompanionCredentials(`room=${roomId}&k=${keyBase64Url}`), {
    roomId,
    keyBase64Url,
  });
  assert.deepEqual(extractCloudCompanionCredentials(`跨网副屏链接：${cloudUrl}。`), {
    roomId,
    keyBase64Url,
  });

  // Security invariant: key in ?query (no #fragment) MUST be rejected
  assert.equal(extractCloudCompanionCredentials(`?room=${roomId}&k=${keyBase64Url}`), null);
  assert.equal(
    extractCloudCompanionCredentials(`https://plaza.prts325.top/companion?room=${roomId}&k=${keyBase64Url}`),
    null,
  );

  // Fallback to sessionStorage JSON backup when hash is empty (browser pull-to-refresh continuity)
  const sessionBackup = JSON.stringify({ roomId, keyBase64Url });
  assert.deepEqual(extractCloudCompanionCredentials('', sessionBackup), { roomId, keyBase64Url });
  assert.equal(extractCloudCompanionCredentials('', '{"roomId":"bad","keyBase64Url":"bad"}'), null);
  assert.equal(extractCloudCompanionCredentials('', 'not-json'), null);
});

test('PRTSCP01 WebCrypto encrypt/decrypt round-trips raw & gzip frames and rejects AAD tamper, cross-room, replay, and gzip bombs', async () => {
  const roomA = 'a0b1c2d3e4f5061728394a5b6c7d8e9f';
  const roomB = 'f9e8d7c6b5a4938271605f4e3d2c1b0a';
  const keyBytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(keyBytes);
  const keyBase64Url = encodeBase64UrlBytes(keyBytes);

  const samplePayload = {
    seq: 12,
    at: 1730000000000,
    product: 'stronghold',
    productName: 'PRTS Stronghold',
    guide: {
      currentRound: 8,
      compTitle: '六炎双核测试',
      bannedCovenants: ['精准'],
      extra: { theme: 'protocol' },
    },
  };

  // 1. Raw (0x00) frame round-trip + wire-format header verification
  const rawFrame = await encryptCompanionFrameWeb(samplePayload, {
    roomId: roomA,
    keyBase64Url,
    frameSeq: 7,
    compress: false,
  });
  assert.deepEqual(rawFrame.subarray(0, 8), PRTS_COMPANION_MAGIC);
  assert.equal(new DataView(rawFrame.buffer, rawFrame.byteOffset, rawFrame.byteLength).getBigUint64(8, false), 7n);
  const decRaw = await decryptCompanionFrameWeb<typeof samplePayload>(rawFrame, roomA, keyBase64Url);
  assert.equal(decRaw.frameSeq, 7);
  assert.deepEqual(decRaw.payload, samplePayload);

  // 2. Gzip (0x01) frame round-trip
  const largePayload = {
    ...samplePayload,
    guide: {
      ...samplePayload.guide,
      paceTip: '稳定存钱吃利息并补齐核心盟约'.repeat(30),
    },
  };
  const gzFrame = await encryptCompanionFrameWeb(largePayload, {
    roomId: roomA,
    keyBase64Url,
    frameSeq: 8,
    compress: true,
  });
  assert.ok(gzFrame.byteLength < new TextEncoder().encode(JSON.stringify(largePayload)).byteLength);
  const decGz = await decryptCompanionFrameWeb<typeof largePayload>(gzFrame, roomA, keyBase64Url);
  assert.equal(decGz.frameSeq, 8);
  assert.deepEqual(decGz.payload, largePayload);

  // 3. Tampering AAD (modifying frameSeq bytes in header) must fail AES-GCM authentication
  const tamperedHeader = new Uint8Array(rawFrame);
  tamperedHeader[15] ^= 0x01;
  await assert.rejects(() => decryptCompanionFrameWeb(tamperedHeader, roomA, keyBase64Url));

  // 4. Cross-room replay (decrypting roomA frame with roomB AAD) must fail authentication
  await assert.rejects(() => decryptCompanionFrameWeb(rawFrame, roomB, keyBase64Url));

  // 5. Wrong key must fail authentication
  const wrongKeyBytes = new Uint8Array(32).fill(0x5a);
  const wrongKey = encodeBase64UrlBytes(wrongKeyBytes);
  await assert.rejects(() => decryptCompanionFrameWeb(rawFrame, roomA, wrongKey));

  // 6. Frame length & replay sequence checks
  assert.equal(PRTS_COMPANION_HEADER_BYTES, 28);
  assert.equal(PRTS_COMPANION_FLAG_RAW, 0x00);
  assert.equal(PRTS_COMPANION_FLAG_GZIP, 0x01);
  await assert.rejects(() => decryptCompanionFrameWeb(new Uint8Array(46), roomA, keyBase64Url), /INVALID_FRAME_LENGTH/);
  await assert.rejects(() => decryptCompanionFrameWeb(new Uint8Array(32769), roomA, keyBase64Url), /INVALID_FRAME_LENGTH/);

  // Simulate strict monotonic frameSeq replay guard (matching WebCompanionApp receiver invariant)
  let lastAcceptedSeq = 0;
  const acceptIfNewer = (seq: number) => {
    if (seq <= lastAcceptedSeq) return false;
    lastAcceptedSeq = seq;
    return true;
  };
  assert.equal(acceptIfNewer(decRaw.frameSeq), true); // 7 > 0
  assert.equal(acceptIfNewer(decGz.frameSeq), true); // 8 > 7
  assert.equal(acceptIfNewer(decGz.frameSeq), false); // 8 <= 8 rejected
  assert.equal(acceptIfNewer(decRaw.frameSeq), false); // 7 <= 8 rejected

  // 7. Gzip decompression bomb (> 512 KB decompressed plaintext inside small < 32 KB ciphertext frame) MUST be rejected
  const bombFrame = await encryptCompanionFrameWeb(
    { bomb: 'A'.repeat(600 * 1024) },
    { roomId: roomA, keyBase64Url, frameSeq: 9, compress: true },
  );
  assert.ok(bombFrame.byteLength < 4096, `expected highly compressed bomb frame (${bombFrame.byteLength} B)`);
  await assert.rejects(
    () => decryptCompanionFrameWeb(bombFrame, roomA, keyBase64Url),
    /PLAINTEXT_TOO_LARGE/,
  );
});

test('getLanSyncMenuPresentation and LanSyncDialog support dual-mode LAN + Cross-Network E2EE without regressing legacy shells', () => {
  const roomId = '0123456789abcdef0123456789abcdef';
  const keyBytes = new Uint8Array(32).fill(0x3c);
  const keyBase64Url = encodeBase64UrlBytes(keyBytes);

  // Menu presentation aggregates LAN and cloudRelay live states & peer counts
  assert.deepEqual(
    getLanSyncMenuPresentation({
      enabled: false,
      peerCount: 0,
      webCompanion: true,
      cloudRelay: {
        enabled: true,
        status: 'live',
        transport: 'ws',
        roomId,
        keyBase64Url,
        plazaOrigin: 'https://plaza.prts325.top',
        peerCount: 2,
        lastPushAt: 1730000000000,
        error: null,
      },
    }),
    {
      label: '无线网页副屏（扫码免装）',
      meta: '已连 2 台',
      isLive: true,
    },
  );

  assert.deepEqual(
    getLanSyncMenuPresentation({
      enabled: true,
      peerCount: 1,
      webCompanion: true,
      cloudRelay: {
        enabled: true,
        status: 'fallback-http',
        transport: 'http',
        roomId,
        keyBase64Url,
        plazaOrigin: 'https://plaza.prts325.top',
        peerCount: 2,
        lastPushAt: 1730000000000,
        error: null,
      },
    }),
    {
      label: '无线网页副屏（扫码免装）',
      meta: '已连 3 台',
      isLive: true,
    },
  );

  assert.deepEqual(
    getLanSyncMenuPresentation({
      enabled: false,
      peerCount: 0,
      webCompanion: true,
      cloudRelay: {
        enabled: false,
        status: 'idle',
        transport: 'none',
        roomId: '',
        keyBase64Url: '',
        plazaOrigin: 'https://plaza.prts325.top',
        peerCount: 0,
        lastPushAt: null,
        error: null,
      },
    }),
    {
      label: '无线网页副屏（扫码免装）',
      meta: '二维码',
      isLive: false,
    },
  );

  const cloudActiveState: LanSyncState = {
    enabled: false,
    port: 39527,
    pin: '4829',
    addresses: ['192.168.124.65'],
    peerCount: 0,
    lastSyncAt: null,
    error: '',
    webCompanion: true,
    cloudRelay: {
      enabled: true,
      status: 'live',
      transport: 'ws',
      roomId,
      keyBase64Url,
      plazaOrigin: 'https://plaza.prts325.top',
      peerCount: 1,
      lastPushAt: 1730000000000,
      error: null,
    },
  };
  const stubApi: LanSyncBridge = {
    getState: async () => cloudActiveState,
    setEnabled: async () => cloudActiveState,
    refreshPin: async () => cloudActiveState,
    setCloudEnabled: async () => cloudActiveState,
    refreshCloudRoom: async () => cloudActiveState,
    syncGuide: async () => cloudActiveState,
    onState: () => () => {},
  };

  // When cloudRelay is enabled & LAN disabled, dialog opens directly on Cloud tab with QR + controls
  const cloudLiveHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      state: cloudActiveState,
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(cloudLiveHtml.includes('role="tablist"'));
  assert.ok(cloudLiveHtml.includes('同 Wi-Fi / USB 直连'));
  assert.ok(cloudLiveHtml.includes('校园网 / 5G 跨网直连'));
  assert.ok(cloudLiveHtml.includes('跨网加密同步运行中（已连 1 台 · 实时通道）'));
  assert.ok(cloudLiveHtml.includes('d-lan-qr-svg'));
  assert.ok(cloudLiveHtml.includes('端到端 AES-256-GCM 硬件级加密'));
  assert.ok(cloudLiveHtml.includes('复制跨网副屏链接'));
  assert.ok(cloudLiveHtml.includes('重置密钥换码'));
  assert.ok(cloudLiveHtml.includes('停止跨网同步'));

  // HTTPS fallback transport & error rendering
  const cloudFallbackHtml = renderToStaticMarkup(
    createElement(LanSyncDialog, {
      open: true,
      state: {
        ...cloudActiveState,
        cloudRelay: {
          ...cloudActiveState.cloudRelay!,
          status: 'fallback-http',
          transport: 'http',
          peerCount: 2,
          error: '实时通道受限，已自动切入 HTTPS 兼容通道',
        },
      },
      api: stubApi,
      onClose: () => {},
    }),
  );
  assert.ok(cloudFallbackHtml.includes('跨网加密同步运行中（已连 2 台 · HTTPS 兼容通道）'));
  assert.ok(cloudFallbackHtml.includes('d-warning d-lan-error'));
  assert.ok(cloudFallbackHtml.includes('实时通道受限，已自动切入 HTTPS 兼容通道'));
});

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeStubReport(overrides: Partial<BattleReport> = {}): BattleReport {
  return {
    match: 101,
    current: 8,
    self: 1,
    selfBySettlement: false,
    selfManual: false,
    mode: 'mode_multi_normal',
    difficulty: '险境模拟',
    boss: 'enemy_9013_acstmk',
    hiddenBoss: '',
    bossRounds: [10, 15],
    bannedCovenants: ['精准'],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '博士A', 2: '博士B', 3: '博士C', 4: '博士D' },
    hp: { 1: 20, 2: 18, 3: 15, 4: 12 },
    eliminated: {},
    bondStackCurves: [],
    rounds: [],
    preview: [],
    lineups: {},
    deckPool: null,
    telemetry: null,
    ...overrides,
  };
}

test('MobileSecondScreen UI state persistence restores tab/combatSub/scrollByTab and scopes round picks to matchSig', () => {
  assert.equal(SECOND_SCREEN_UI_STORAGE_KEY, 'prts:second-screen-ui:v1');

  const storage = createMemoryStorage();
  const reportA = makeStubReport({ match: 101 });
  const reportB = makeStubReport({ match: 102 });
  const sigA = computeSecondScreenMatchSig(reportA, null, null);
  const sigB = computeSecondScreenMatchSig(reportB, null, null);
  assert.notEqual(sigA, '');
  assert.notEqual(sigA, sigB);

  // Fallback when report.match is null still distinguishes matches by boss/names/bans
  const noMatch1 = computeSecondScreenMatchSig(makeStubReport({ match: null, boss: 'boss_1' }), null, null);
  const noMatch2 = computeSecondScreenMatchSig(makeStubReport({ match: null, boss: 'boss_2' }), null, null);
  assert.notEqual(noMatch1, noMatch2);

  // MobileCapture fallback when report is absent
  const captureFixture: MobileCaptureState = {
    running: true,
    status: 'running',
    message: '',
    packets: 10,
    messages: 5,
    matchSerial: 7,
    round: 3,
    phase: 'prep',
    selfSeat: 2,
    selfHp: 20,
    bossHp: 0,
    bossTotalDamage: 0,
    bansConfirmed: true,
    bannedCovenants: ['精准', '远见'],
    bannedOperators: [],
    forecastRound: 3,
    forecastEnemies: [],
    forecastText: '',
    leak: { round: 3, totalLeaks: 0, assistKills: 0, uncoveredLeaks: 0, summary: '', enemies: [] },
    seats: [],
    updatedAt: 1730000000000,
  };
  const capSig = computeSecondScreenMatchSig(null, captureFixture, null);
  assert.ok(capSig.startsWith('capture:7|2|'));
  assert.equal(computeSecondScreenMatchSig(null, null, null), '');

  writeSecondScreenUiSnapshot({
    tab: 'combat',
    combatSub: 'boss',
    matchSig: sigA,
    bossRoundPick: 10,
    guideRoundOverride: 12,
    scrollByTab: {
      overview: 180,
      lineup: 420.7,
      combat: 260,
    },
  }, storage);

  // 1. Same match reconnect/rotation restores tab, combatSub, scrollByTab, bossRoundPick, and guideRoundOverride
  const sameMatchRestored = readSecondScreenUiSnapshot({ productMode: 'full', matchSig: sigA, storage });
  assert.deepEqual(sameMatchRestored, {
    tab: 'combat',
    combatSub: 'boss',
    matchSig: sigA,
    bossRoundPick: 10,
    guideRoundOverride: 12,
    scrollByTab: {
      overview: 180,
      lineup: 421,
      combat: 260,
    },
  });

  // 2. New match (different matchSig) auto-clears bossRoundPick & guideRoundOverride while keeping tab/combatSub/scrollByTab
  const nextMatchRestored = readSecondScreenUiSnapshot({ productMode: 'full', matchSig: sigB, storage });
  assert.deepEqual(nextMatchRestored, {
    tab: 'combat',
    combatSub: 'boss',
    matchSig: sigB,
    bossRoundPick: null,
    guideRoundOverride: null,
    scrollByTab: {
      overview: 180,
      lineup: 421,
      combat: 260,
    },
  });

  // 3. Telemetry mode clamps 'lineup' back to 'overview' and sanitizes invalid/negative values
  storage.setItem(SECOND_SCREEN_UI_STORAGE_KEY, JSON.stringify({
    tab: 'lineup',
    combatSub: 'unexpected',
    matchSig: sigA,
    bossRoundPick: 99,
    guideRoundOverride: 0,
    scrollByTab: {
      overview: -12,
      deck: 305,
      rounds: Number.NaN,
    },
  }));
  const sanitized = readSecondScreenUiSnapshot({ productMode: 'telemetry', matchSig: sigA, storage });
  assert.deepEqual(sanitized, {
    tab: 'overview',
    combatSub: 'telemetry',
    matchSig: sigA,
    bossRoundPick: null,
    guideRoundOverride: null,
    scrollByTab: {
      deck: 305,
    },
  });

  // 4. Malformed JSON falls back cleanly without throwing
  storage.setItem(SECOND_SCREEN_UI_STORAGE_KEY, '{broken-json');
  assert.deepEqual(readSecondScreenUiSnapshot({ productMode: 'full', matchSig: sigA, storage }), {
    tab: 'overview',
    combatSub: 'telemetry',
    matchSig: sigA,
    bossRoundPick: null,
    guideRoundOverride: null,
    scrollByTab: {},
  });

  // 5. MobileSecondScreen SSR renders cleanly with orientationMode prop and restores sessionStorage tab on mount
  const prevSession = globalThis.sessionStorage;
  const mockGlobalStorage = createMemoryStorage();
  writeSecondScreenUiSnapshot({
    tab: 'combat',
    combatSub: 'boss',
    matchSig: '',
    bossRoundPick: null,
    guideRoundOverride: null,
    scrollByTab: { combat: 140 },
  }, mockGlobalStorage);
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: mockGlobalStorage,
    configurable: true,
    writable: true,
  });
  try {
    const lanState: MobileLanBridgeState = {
      active: true,
      status: 'connected',
      host: '192.168.124.65',
      port: 39527,
      error: '',
      lastSyncAt: Date.now(),
      peerProduct: 'PRTS Stronghold',
      payload: {
        seq: 1,
        at: Date.now(),
        product: 'stronghold',
        productName: 'PRTS Stronghold',
        guide: { currentRound: 8, bannedCovenants: [] },
      },
    };
    const html = renderToStaticMarkup(
      createElement(MobileSecondScreen, {
        lan: lanState,
        onDisconnect: () => {},
        orientationMode: 'landscape-ccw',
      }),
    );
    assert.ok(html.includes('aria-pressed="true"'));
    assert.ok(html.includes('Boss 伤害剖析'));
  } finally {
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: prevSession,
      configurable: true,
      writable: true,
    });
  }
});
