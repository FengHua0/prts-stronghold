const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  CORE_COVENANTS,
  SUB_COVENANTS,
  COVENANT_NAMES,
  DEFAULT_OCR_CV_CONFIG,
  PS_WINRT_OCR_SCRIPT,
  loadBanIndex,
  loadOcrConfig,
  classifyBadgeBgra,
  isBlankOrBlackBgra,
  detectGameViewport,
  looksLikeCovenantScreen,
  classifyCardTierBgra,
  solveSectionBuckets,
  evaluateBannedOperatorsScreen,
  evaluateOcrLines,
  extractCovenantBoxesFromLine,
  probeBottomSixSubBadges,
  inferMissingGridCovenants,
  mergeCovenantScanResult,
  encodeImageForOcr,
  createWinRtOcrRunner,
  isArknightsWindowName,
  isMumuEmulatorWindowName,
  listGameCaptureWindows,
  pickGameCaptureWindow,
  installCovenantOcr,
} = require('../electron/covenant-ocr.cjs');
const { installHudOverlay } = require('../electron/hud-overlay.cjs');
const { installLanSync } = require('../electron/lan-sync.cjs');
const { decodePngRgba } = require('../scripts/build-operator-ban-index.cjs');

function createDarkBgra(width, height) {
  const bgra = Buffer.alloc(width * height * 4, 0);
  for (let i = 0; i < width * height; i++) {
    bgra[i * 4] = 24;
    bgra[i * 4 + 1] = 22;
    bgra[i * 4 + 2] = 18;
    bgra[i * 4 + 3] = 255;
  }
  return bgra;
}

function paintCircle(bgra, width, height, cx, cy, r, b, g, red) {
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(width - 1, Math.ceil(cx + r)); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
        const off = (y * width + x) * 4;
        bgra[off] = b;
        bgra[off + 1] = g;
        bgra[off + 2] = red;
      }
    }
  }
}

function paintBadge(bgra, width, height, cx, cy, r, isBanned) {
  if (isBanned) {
    paintCircle(bgra, width, height, cx, cy, r, 78, 80, 76);
    paintCircle(bgra, width, height, cx, cy, Math.max(3, r * 0.32), 165, 165, 165);
  } else {
    paintCircle(bgra, width, height, cx, cy, r, 175, 225, 20);
  }
}

test('classifyBadgeBgra supports textHeight >= 6 and multi-offset sampling across 16:9 and 20:9 aspect ratios', () => {
  const width = 1600;
  const height = 720;
  for (const ratio of [2.25, 2.8, 3.15, 3.85, 4.35]) {
    for (const th of [6, 20]) {
      const bgra = createDarkBgra(width, height);
      const top = 360;
      const radius = th * 2.3;
      const cy = top - th * ratio;
      paintBadge(bgra, width, height, 300, cy, radius, false);
      paintBadge(bgra, width, height, 600, cy, radius, true);
      assert.equal(classifyBadgeBgra(bgra, width, height, { left: 280, top, right: 320, bottom: top + th }), 1);
      assert.equal(classifyBadgeBgra(bgra, width, height, { left: 580, top, right: 620, bottom: top + th }), -1);
      assert.equal(classifyBadgeBgra(bgra, width, height, { left: 900, top, right: 940, bottom: top + th }), 0);
    }
  }
  const small = createDarkBgra(400, 300);
  paintBadge(small, 400, 300, 100, 80, 12, false);
  assert.equal(classifyBadgeBgra(small, 400, 300, { left: 90, top: 94, right: 110, bottom: 99 }), 0);
});

test('probeBottomSixSubBadges infers uniform bottom 6 sub-badges and refuses mixed or blank rows', () => {
  const width = 1800;
  const height = 900;
  const x0 = 260;
  const dx = 120;
  const top1 = 520;
  const th = 22;
  const row1 = SUB_COVENANTS.slice(0, 10).map((name, i) => ({
    name,
    cx: x0 + i * dx,
    top: top1,
    th,
  }));
  const missing6 = SUB_COVENANTS.slice(10);
  const cy2 = top1 + th * 6.8;
  const r2 = th * 2.4;

  const greyBgra = createDarkBgra(width, height);
  for (let k = 0; k < 6; k++) paintBadge(greyBgra, width, height, x0 + k * dx, cy2, r2, true);
  const greyRes = probeBottomSixSubBadges(greyBgra, width, height, row1, missing6, x0);
  assert.equal(Object.keys(greyRes).length, 6);
  assert.equal(greyRes['奥术'], -1);
  assert.equal(greyRes['奇迹'], -1);

  const greenBgra = createDarkBgra(width, height);
  for (let k = 0; k < 6; k++) paintBadge(greenBgra, width, height, x0 + k * dx, cy2, r2, false);
  const greenRes = probeBottomSixSubBadges(greenBgra, width, height, row1, missing6, x0);
  assert.equal(Object.keys(greenRes).length, 6);
  assert.equal(greenRes['迅捷'], 1);

  const mixedBgra = Buffer.from(greyBgra);
  paintBadge(mixedBgra, width, height, x0 + 2 * dx, cy2, r2, false);
  assert.deepEqual(probeBottomSixSubBadges(mixedBgra, width, height, row1, missing6, x0), {});
  assert.deepEqual(probeBottomSixSubBadges(createDarkBgra(width, height), width, height, row1, missing6, x0), {});
});

function buildStandardScreen(bannedSet, { header = '1/3 确认本局信息', includeBottomSix = true, subset = null } = {}) {
  const width = 1800;
  const height = 960;
  const bgra = createDarkBgra(width, height);
  const th = 22;
  const x0 = 220;
  const dx = 130;
  const coreY = 260;
  const subRow1Y = 520;
  const subRow2Y = 670;
  const lines = [[{ t: header, x: 100, y: 40, w: 220, h: 24 }]];

  const isIncluded = (name) => !subset || subset.includes(name);
  const addItems = (names, y) => {
    const words = [];
    names.forEach((name, idx) => {
      if (!isIncluded(name)) return;
      const cx = x0 + idx * dx;
      const banned = bannedSet.has(name);
      paintBadge(bgra, width, height, cx, y - 2.8 * th, 1.65 * th, banned);
      const w = name.length * 20;
      words.push({ t: name, x: cx - w / 2, y, w, h: th });
    });
    if (words.length) lines.push(words);
  };

  addItems(CORE_COVENANTS, coreY);
  addItems(SUB_COVENANTS.slice(0, 10), subRow1Y);
  if (includeBottomSix) {
    addItems(SUB_COVENANTS.slice(10), subRow2Y);
  }
  return { bgra, width, height, lines };
}

test('evaluateOcrLines handles standard 26-covenant scan, quick-mode 18/18 auto-completion, and solo bottom-6 probe', () => {
  // 1. Standard 26-covenant scan
  const stdBans = new Set(['萨尔贡', '维多利亚', '奥术', '奇迹']);
  const std = buildStandardScreen(stdBans);
  const stdRes = evaluateOcrLines(std.lines, std.bgra, std.width, std.height);
  assert.equal(stdRes.complete, true);
  assert.equal(stdRes.seenCovenants.length, 26);
  assert.deepEqual(stdRes.missingCovenants, []);
  assert.deepEqual(stdRes.bannedCovenants, ['萨尔贡', '维多利亚', '奥术', '奇迹']);

  // 2. Quick mode (极速模拟): 8 core + 10 sub = 18 visible -> complete: true and missing 8 marked banned
  const quickPool = [...CORE_COVENANTS.slice(0, 8), ...SUB_COVENANTS.slice(0, 10)];
  const quickBansOnScreen = new Set(['乌萨斯', '精准']);
  const quick = buildStandardScreen(quickBansOnScreen, { header: '极速模拟 1/3 确认本局信息', subset: quickPool });
  const quickRes = evaluateOcrLines(quick.lines, quick.bgra, quick.width, quick.height);
  assert.equal(quickRes.isQuickMode, true);
  assert.equal(quickRes.complete, true);
  assert.equal(quickRes.seenCovenants.length, 26);
  assert.deepEqual(quickRes.missingCovenants, []);
  for (const name of ['乌萨斯', '精准', '伊比利亚', '莱塔尼亚', '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹']) {
    assert.ok(quickRes.bannedCovenants.includes(name), `${name} should be banned in quick mode`);
  }
  assert.ok(!quickRes.bannedCovenants.includes('炎'));

  // 3. Solo mode (单人模拟 / 规程等级): top 20 recognized + bottom 6 uniform badges without text labels -> auto-completed to 26!
  const soloBans = new Set(['炎', '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹']);
  const soloWithCircles = buildStandardScreen(soloBans, { header: '单人模拟 规程等级15', includeBottomSix: false });
  const bottomY = 520 + 22 * 6.8;
  for (let k = 0; k < 6; k++) {
    paintBadge(soloWithCircles.bgra, soloWithCircles.width, soloWithCircles.height, 220 + k * 130, bottomY, 22 * 2.4, true);
  }
  const soloProbedRes = evaluateOcrLines(soloWithCircles.lines, soloWithCircles.bgra, soloWithCircles.width, soloWithCircles.height);
  assert.equal(soloProbedRes.isSoloMode, true);
  assert.equal(soloProbedRes.complete, true);
  assert.equal(soloProbedRes.seenCovenants.length, 26);
  assert.deepEqual(soloProbedRes.bannedCovenants, ['炎', '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹']);
});

test('独立模拟 confirms the solo header with or without a procedure level', () => {
  for (const header of ['独立模拟 规程等级15', '独立模拟']) {
    const screen = buildStandardScreen(new Set(), { header });
    const result = evaluateOcrLines([screen.lines[0]], screen.bgra, screen.width, screen.height);
    assert.equal(result.isSoloMode, true);
    assert.equal(result.headerConfirmed, true);
  }
});

test('grey-text OCR substitutions resolve to the canonical covenant', () => {
  for (const [canonical, variants] of Object.entries({ 绝技: ['绝枝','绝妓','绝伎'], 奇迹: ['奇连','奇绩'], 突袭: ['突装','突袋'], 远见: ['远现'], 独行: ['独街'] })) {
    for (const t of variants) assert.equal(extractCovenantBoxesFromLine([{ t, x: 10, y: 160, w: 40, h: 20 }])[0]?.name, canonical);
  }
});

test('OCR strips punctuation without moving boxes, restores partial words and slides past noise', () => {
  const word = (t, x) => ({ t, x, w: t.length * 16, y: 200, h: 18 });
  const box = { left: 100, top: 200, right: 132, bottom: 218 };
  const extract = words => extractCovenantBoxesFromLine(words);
  assert.deepEqual(extract([word('，', 84), word('坚', 100), word('守', 116)]), [{ name: '坚守', box }]);
  for (const [text, name] of [['坚宇', '坚守'], ['紧守', '坚守'], ['多利亚', '维多利亚'], ['西米尔', '卡西米尔'], ['助カ', '助力']]) {
    assert.equal(extract([word(text, 100)])[0]?.name, name);
  }
  assert.deepEqual(extract([word('噪坚宇讯捷', 84)]).map(hit => hit.name), ['坚守', '迅捷']);
  for (const [t, x] of [['坚', 100], ['守', 116]]) {
    assert.deepEqual(extract([word(t, x)]), [{ name: '坚守', singleChar: true, box }]);
  }
  for (const ch of '核心盟约附加部分所含干员阵容不完整激活的亚利拉萨尔') assert.deepEqual(extract([word(ch, 100)]), []);
  assert.equal(extract([word('炎', 100)])[0].singleChar, undefined);
});

test('single-character recovery requires an in-grid badge and yields to the full name in either pass', () => {
  const width = 600, height = 600;
  const bgra = createDarkBgra(width, height);
  const char = (x, y) => [{ t: '坚', x, y, w: 16, h: 20 }];
  const scan = lines => evaluateOcrLines(lines, bgra, width, height).stateByName;
  for (const [x, y] of [[100, 200], [100, 100], [460, 350]]) {
    paintBadge(bgra, width, height, x + 16, y - 56, 33, true);
  }
  assert.deepEqual(scan([char(100, 200)]), { 坚守: -1 });
  assert.deepEqual(scan([char(100, 100), char(460, 350), char(300, 200)]), {});
  const full = [{ t: '坚守', x: 240, y: 350, w: 32, h: 20 }];
  paintBadge(bgra, width, height, 256, 294, 33, false);
  assert.deepEqual(scan([char(100, 200), full]), { 坚守: 1 });
  assert.deepEqual(scan([full, char(100, 200)]), { 坚守: 1 });
});

test('grid interpolation reads the missing second-row 坚守 badge and independently fills a missing core', () => {
  for (const banned of [false, true]) {
    const screen = buildStandardScreen(new Set(['炎']));
    const { lines, bgra, width, height } = screen;
    // 对局排序可变：把坚守放在附加第二排第二列，OCR 完全漏掉其文字。
    const bottom = lines[3];
    [bottom[1].t, bottom[3].t] = [bottom[3].t, bottom[1].t];
    const [missingWord] = bottom.splice(1, 1);
    assert.equal(missingWord.t, '坚守');
    if (banned) {
      const cx = missingWord.x + missingWord.w / 2;
      const cy = missingWord.y - 2.8 * missingWord.h;
      paintCircle(bgra, width, height, cx, cy, 1.65 * missingWord.h, 51, 50, 50);
      paintCircle(bgra, width, height, cx, cy, 7, 98, 98, 98);
    }
    for (const omitCore of [false, true]) {
      if (omitCore) lines[1].shift();
      const result = evaluateOcrLines(lines, bgra, width, height);
      assert.equal(result.complete, true);
      assert.equal(result.seenCovenants.length, 26);
      assert.deepEqual(result.bannedCovenants, banned ? ['炎', '坚守'] : ['炎']);
    }
  }
});

test('multiple empty grid slots need visible matching states and distinct aligned anchors', () => {
  const missing = ['坚守', '奇迹'];
  for (const bans of [[], missing, ['坚守']]) {
    const { lines, bgra, width, height } = buildStandardScreen(new Set(bans));
    const hits = words => words.map(w => ({ name: w.t, cx: w.x + w.w / 2, top: w.y, th: w.h }));
    const core = hits(lines[1]);
    const sub = hits([...lines[2], ...lines[3]].filter(w => !missing.includes(w.t)));
    const infer = () => inferMissingGridCovenants(bgra, width, height, core, sub, [], missing);
    assert.deepEqual(infer(), bans.length === 1 ? {} : { 坚守: bans.length ? -1 : 1, 奇迹: bans.length ? -1 : 1 });
    const original = sub[0].cx;
    sub[0].cx = sub[1].cx;
    assert.deepEqual(infer(), {});
    sub[0].cx = original + 130 * 0.46;
    assert.deepEqual(infer(), {});
  }
});

test('evaluateOcrLines prefers a conflicting covenant badge state from the grid over the header', () => {
  const width = 500, height = 900;
  const bgra = createDarkBgra(width, height);
  paintBadge(bgra, width, height, 110, 44, 33, false);
  paintBadge(bgra, width, height, 110, 444, 33, true);
  const result = evaluateOcrLines([
    [{ t: '炎', x: 100, y: 100, w: 20, h: 20 }],
    [{ t: '炎', x: 100, y: 500, w: 20, h: 20 }],
  ], bgra, width, height);
  assert.equal(result.stateByName['炎'], -1);
});

test('installCovenantOcr accumulates solo two-screen scans, prompts to scroll, and resets cleanly on reset/new-match/rescan', async () => {
  const screen1 = buildStandardScreen(new Set(['炎', '精准']), { header: '单人模拟 规程等级15', includeBottomSix: false });
  const screen2 = buildStandardScreen(new Set(['炎', '精准', '奥术', '奇迹']), {
    header: '附加盟约',
    subset: SUB_COVENANTS.slice(10),
  });
  const match2Full = buildStandardScreen(new Set(['萨尔贡', '卡西米尔']), { header: '1/3 确认本局信息' });

  let currentScreen = screen1;
  const makeFakeImg = (scr) => ({
    isEmpty: () => false,
    getSize: () => ({ width: scr.width, height: scr.height }),
    toBitmap: () => scr.bgra,
    toPNG: () => Buffer.from(JSON.stringify({ id: scr === screen1 ? 1 : scr === screen2 ? 2 : 3 })),
  });

  const sent = [];
  const handlers = new Map();
  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.getMediaSourceId = () => 'window:99:0';
  fakeMain.webContents = {
    mainFrame: { url: 'prts://app/' },
    send: (ch, payload) => { if (ch === 'covenant-ocr-state') sent.push(payload); },
  };
  const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };

  const ocr = installCovenantOcr({
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    desktopCapturer: {
      getSources: async ({ types }) => {
        if (types.includes('window')) {
          return [{ id: 'window:2:0', name: '明日方舟', thumbnail: makeFakeImg(currentScreen) }];
        }
        return [];
      },
    },
    clipboard: { readImage: () => makeFakeImg(currentScreen) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async (pngBuf) => {
        const key = JSON.parse(pngBuf.toString('utf8')).id;
        return { lines: key === 1 ? screen1.lines : key === 2 ? screen2.lines : match2Full.lines };
      },
      stop: () => {},
    },
    autoPollMs: 60_000,
  });

  try {
    // 1. Scan screen 1 (20/26) -> incomplete with scroll guidance
    const res1 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res1.status, 'incomplete');
    assert.equal(res1.complete, false);
    assert.equal(res1.seenCovenants.length, 20);
    assert.ok(res1.progress > 0 && res1.progress < 100);
    assert.equal(res1.stageLabel, '已识别 20/26');
    assert.deepEqual(res1.missingCovenants, SUB_COVENANTS.slice(10));
    assert.match(res1.message, /已识别 20\/26.*向下滚动/);

    // 2. Scroll down and scan screen 2 (6/26) -> merges to 26/26 ready!
    currentScreen = screen2;
    const res2 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res2.status, 'ready');
    assert.equal(res2.complete, true);
    assert.equal(res2.progress, 100);
    assert.equal(res2.stageLabel, '已读全 26/26');
    assert.equal(res2.seenCovenants.length, 26);
    assert.deepEqual(res2.bannedCovenants, ['炎', '精准', '奥术', '奇迹']);

    // 3. Re-scan after complete with screen 1 -> resets previous complete state cleanly!
    currentScreen = screen1;
    const res3 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res3.status, 'incomplete');
    assert.equal(res3.complete, false);
    assert.equal(res3.seenCovenants.length, 20);
    assert.deepEqual(res3.bannedCovenants, ['炎', '精准']);

    // 4. New match conflicts (>= 2 flips or complete+conflict) -> resets accumulated state cleanly!
    currentScreen = match2Full;
    const res4 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res4.status, 'ready');
    assert.deepEqual(res4.bannedCovenants, ['萨尔贡', '卡西米尔']);

    // 5. Explicit reset clears state
    const cleared = handlers.get('covenant-ocr-reset')(senderEvent);
    assert.equal(cleared.status, 'idle');
    assert.deepEqual(cleared.seenCovenants, []);

    // Direct merge helper conflict-reset check when incomplete -> new match screen 1
    const acc = new Map(Object.entries(evaluateOcrLines(screen1.lines, screen1.bgra, screen1.width, screen1.height).stateByName));
    const altMatchPart = buildStandardScreen(new Set(['萨尔贡', '卡西米尔']), { header: '单人模拟', includeBottomSix: false });
    const altEval = evaluateOcrLines(altMatchPart.lines, altMatchPart.bgra, altMatchPart.width, altMatchPart.height);
    const mergedAlt = mergeCovenantScanResult(acc, altEval);
    assert.equal(mergedAlt.seenCovenants.length, 20);
    assert.deepEqual(mergedAlt.bannedCovenants, ['萨尔贡', '卡西米尔']);
  } finally {
    ocr.dispose();
  }
});

test('installCovenantOcr temporarily hides HUD during capture, restores even on failure, and emits stepped progress', async () => {
  const std = buildStandardScreen(new Set(['炎', '精准']));
  const handlers = new Map();
  const publishedStates = [];
  const hudTimeline = [];
  const mainFrame = { url: 'prts://app/' };
  const fakeMain = {
    isDestroyed: () => false,
    getMediaSourceId: () => 'window:1:0',
    webContents: {
      mainFrame,
      send: (_channel, payload) => publishedStates.push({ ...payload }),
    },
  };
  const senderEvent = { sender: fakeMain.webContents, senderFrame: mainFrame };
  let shouldThrowCapture = false;

  const ocr = installCovenantOcr({
    mainWindow: fakeMain,
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async () => {
        hudTimeline.push('capture');
        if (shouldThrowCapture) throw new Error('capture boom');
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: std.width, height: std.height }),
            toBitmap: () => std.bgra,
            toPNG: () => Buffer.from('stub'),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: std.lines }), stop: () => {} },
    setHudTemporarilyHidden: (hidden) => {
      hudTimeline.push(hidden ? 'hide' : 'restore');
      return true;
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });

  try {
    const res = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res.status, 'ready');
    assert.equal(res.progress, 100);
    assert.deepEqual(hudTimeline, ['hide', 'capture', 'restore']);
    const scanningProgresses = publishedStates.filter(s => s.status === 'scanning').map(s => s.progress);
    assert.ok(scanningProgresses.length >= 2 && scanningProgresses[0] < scanningProgresses[scanningProgresses.length - 1]);

    // Even when capture throws, HUD must still be restored cleanly!
    hudTimeline.length = 0;
    shouldThrowCapture = true;
    const errRes = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(errRes.status, 'error');
    assert.deepEqual(hudTimeline, ['hide', 'capture', 'restore']);

    // Background auto-poll (window capture only) must NEVER hide/flicker the HUD!
    hudTimeline.length = 0;
    shouldThrowCapture = false;
    await ocr.pollOnce();
    assert.ok(!hudTimeline.includes('hide') && !hudTimeline.includes('restore'), 'pollOnce must not hide/flicker HUD');
  } finally {
    ocr.dispose();
  }
});

function downsampleBgra(srcBgra, srcW, srcH, dstW, dstH) {
  const out = Buffer.alloc(dstW * dstH * 4, 0);
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * srcH / dstH));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * srcW / dstW));
      const sOff = (sy * srcW + sx) * 4;
      const dOff = (y * dstW + x) * 4;
      out[dOff] = srcBgra[sOff];
      out[dOff + 1] = srcBgra[sOff + 1];
      out[dOff + 2] = srcBgra[sOff + 2];
      out[dOff + 3] = srcBgra[sOff + 3];
    }
  }
  return out;
}

test('looksLikeCovenantScreen supports 320x180 thumbnail gating and two-stage capture skips 1080p on non-covenant frames', async () => {
  const std = buildStandardScreen(new Set(['萨尔贡', '维多利亚']));
  const thumb320 = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const thumb240 = downsampleBgra(std.bgra, std.width, std.height, 240, 135);
  const thumb480 = downsampleBgra(std.bgra, std.width, std.height, 480, 270);
  const dark320 = createDarkBgra(320, 180);

  assert.equal(looksLikeCovenantScreen(thumb320, 320, 180).match, true);
  assert.equal(looksLikeCovenantScreen(thumb240, 240, 135).match, true);
  assert.equal(looksLikeCovenantScreen(thumb480, 480, 270).match, true);
  assert.equal(looksLikeCovenantScreen(std.bgra, std.width, std.height).match, true);
  assert.equal(looksLikeCovenantScreen(dark320, 320, 180).match, false);
  assert.equal(looksLikeCovenantScreen(thumb240, 239, 135).match, false);
  assert.equal(looksLikeCovenantScreen(createDarkBgra(200, 120), 200, 120).match, false);

  const captureRequests = [];
  let recognizeCalls = 0;
  let activeIsCovenant = false;

  const fakeMain = new EventEmitter();
  fakeMain.isDestroyed = () => false;
  fakeMain.getMediaSourceId = () => 'window:99:0';
  fakeMain.webContents = {
    mainFrame: { url: 'prts://app/' },
    send: () => {},
  };
  const handlers = new Map();

  const ocr = installCovenantOcr({
    mainWindow: fakeMain,
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        captureRequests.push(thumbnailSize);
        const w = thumbnailSize.width;
        const h = thumbnailSize.height;
        const bgra = activeIsCovenant
          ? (w === std.width && h === std.height ? std.bgra : downsampleBgra(std.bgra, std.width, std.height, w, h))
          : createDarkBgra(w, h);
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: w, height: h }),
            toBitmap: () => bgra,
            toPNG: () => Buffer.from('hd'),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async () => {
        recognizeCalls++;
        return { lines: std.lines };
      },
      stop: () => {},
    },
    autoPollMs: 60_000,
  });

  try {
    // 1. Non-covenant frame: only 320x180 requested, 1920x1080 & WinRT OCR skipped
    await ocr.pollOnce();
    assert.deepEqual(captureRequests, [{ width: 320, height: 180 }]);
    assert.equal(recognizeCalls, 0);

    // 2. Covenant frame appears: 320x180 gate hits -> upgrades to 1920x1080 -> 1 OCR call
    activeIsCovenant = true;
    await ocr.pollOnce();
    assert.deepEqual(captureRequests, [
      { width: 320, height: 180 },
      { width: 320, height: 180 },
      { width: 1920, height: 1080 },
    ]);
    assert.equal(recognizeCalls, 1);

    // 3. Unchanged screen on next poll: only 320x180 requested, skips 1920x1080 & OCR
    await ocr.pollOnce();
    assert.deepEqual(captureRequests.slice(3), [{ width: 320, height: 180 }]);
    assert.equal(recognizeCalls, 1);

    // 4. Manual window scan goes directly to 1920x1080
    const senderEvent = { sender: fakeMain.webContents, senderFrame: fakeMain.webContents.mainFrame };
    await handlers.get('covenant-ocr-window')(senderEvent);
    assert.deepEqual(captureRequests.slice(4), [{ width: 1920, height: 1080 }]);
    assert.equal(recognizeCalls, 2);
  } finally {
    ocr.dispose();
  }
});

test('automatic fallback selects the second display and retries an unchanged partial result exactly once', async () => {
  const full = buildStandardScreen(new Set());
  const partial = full.lines.map(words => words.filter(w => !['坚守', '灵巧'].includes(w.t)));
  const missing = full.lines[3].find(w => w.t === '坚守');
  paintBadge(full.bgra, full.width, full.height, missing.x + missing.w / 2, missing.y - 2.8 * missing.h, 1.65 * missing.h, true);
  const thumb = downsampleBgra(full.bgra, full.width, full.height, 320, 180);
  let calls = 0, useFullText = false;
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const event = { sender: webContents, senderFrame: mainFrame };
  const overlayChanges = [];
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ types, thumbnailSize }) => {
        if (types.includes('window')) return [];
        const small = thumbnailSize.width === 320;
        const size = small ? thumbnailSize : { width: full.width, height: full.height };
        return ['desktop', 'game'].map(label => ({ thumbnail: {
          isEmpty: () => false, getSize: () => size,
          toBitmap: () => label === 'game' ? (small ? thumb : full.bgra) : createDarkBgra(size.width, size.height),
          toPNG: () => Buffer.from(label),
        } }));
      },
    },
    ocrRunner: {
      recognizePng: async image => {
        assert.equal(image.toString(), 'game');
        calls++;
        return { lines: useFullText ? full.lines : partial };
      },
      stop: () => {},
    },
    setHudTemporarilyHidden: flag => { overlayChanges.push(flag); return true; },
    captureSettleMs: 0, autoPollMs: 60_000,
  });
  try {
    const get = () => handlers.get('covenant-ocr-get')(event);
    await ocr.pollOnce();
    assert.equal(calls, 1);
    assert.equal(get().status, 'incomplete');
    assert.match(get().message, /已识别 24\/26.*未看清.*重扫/);
    assert.doesNotMatch(get().message, /向下滚动/);
    await ocr.pollOnce();
    assert.equal(calls, 2);
    await ocr.pollOnce();
    assert.equal(calls, 2);
    assert.deepEqual(overlayChanges, []);

    const manual = await handlers.get('covenant-ocr-window')(event);
    assert.equal(manual.status, 'incomplete');
    assert.equal(manual.message, get().message);
    assert.match(manual.message, /未看清/);
    assert.equal(calls, 3);
    // Unchanged frame immediately after manual window scan records baseline & avoids duplicate auto-scan
    await ocr.pollOnce();
    assert.equal(calls, 3);
    // Once frame pixels change (e.g. user scrolls or overlay settles), auto-poll immediately supplements to 26/26
    paintCircle(thumb, 320, 180, 110, 96, 10, 165, 220, 28);
    useFullText = true;
    await ocr.pollOnce();
    assert.equal(calls, 4);
    assert.equal(get().status, 'ready');
    assert.deepEqual(get().bannedCovenants, ['坚守']);
    await ocr.pollOnce();
    assert.equal(calls, 4);
  } finally {
    ocr.dispose();
  }
});

test('createWinRtOcrRunner serializes concurrent recognizePng requests and rejects all on stop()', async () => {
  const written = [];
  let killed = 0;
  let fakeProc = null;

  const runner = createWinRtOcrRunner({
    timeoutMs: 5_000,
    spawnFn: () => {
      fakeProc = new EventEmitter();
      fakeProc.stdout = new EventEmitter();
      fakeProc.stdout.setEncoding = () => {};
      fakeProc.stdin = new EventEmitter();
      fakeProc.stdin.write = (line) => {
        written.push(JSON.parse(line.trim()));
        return true;
      };
      fakeProc.kill = () => {
        killed++;
      };
      return fakeProc;
    },
  });

  // 1. Concurrent calls queue serially instead of clobbering pending
  const p1 = runner.recognizePng(Buffer.from('img1'));
  const p2 = runner.recognizePng(Buffer.from('img2'));
  const p3 = runner.recognizePng(Buffer.from('img3'));

  assert.equal(written.length, 1);
  assert.equal(Buffer.from(written[0].image, 'base64').toString('utf8'), 'img1');

  // Mismatched reqId line must be ignored
  fakeProc.stdout.emit('data', JSON.stringify({ id: 'wrong-id', lines: [] }) + '\n');
  assert.equal(written.length, 1);

  // Resolve req1 -> dispatches req2
  fakeProc.stdout.emit('data', JSON.stringify({ id: written[0].id, lines: [[{ t: '炎', x: 1, y: 1, w: 10, h: 10 }]] }) + '\n');
  const r1 = await p1;
  assert.equal(r1.lines[0][0].t, '炎');
  assert.equal(written.length, 2);
  assert.equal(Buffer.from(written[1].image, 'base64').toString('utf8'), 'img2');

  // Calling stop() rejects both active (p2) and queued (p3) promises cleanly
  runner.stop();
  assert.equal(killed, 1);
  await assert.rejects(p2, /OCR 进程已停止/);
  await assert.rejects(p3, /OCR 进程已停止/);
});

test('PS_WINRT_OCR_SCRIPT rescans the full grid with contrast and disposes its native resources', () => {
  assert.match(PS_WINRT_OCR_SCRIPT, /\$soft\s*=\s*\$null[\s\S]*try[\s\S]*finally[\s\S]*if \(\$soft\) \{ \$soft\.Dispose\(\) \}/);
  assert.match(PS_WINRT_OCR_SCRIPT, /\$decoder\s*-is\s*\[System\.IDisposable\]/);
  assert.match(PS_WINRT_OCR_SCRIPT, /ImageFormat\]::Bmp/);
  assert.doesNotMatch(PS_WINRT_OCR_SCRIPT, /ImageFormat\]::Png/);
  assert.match(PS_WINRT_OCR_SCRIPT, /\$src\.Width\s*\*\s*0\.80/);
  assert.match(PS_WINRT_OCR_SCRIPT, /\$skipLeftRescue = \$firstText.Length -lt 6 -or \$recognizedCount -ge \$targetCount/);
  const rescue = PS_WINRT_OCR_SCRIPT.split('if (-not $skipLeftRescue) {')[1];
  for (const part of [
    '$cropW = [Math]::Min($src.Width, [Math]::Max(80, [int]($src.Width * 0.80)))',
    '$cropY = [int]($src.Height * 0.16)', '$cropH = [Math]::Max(1, $src.Height - $cropY)',
    '$subScale = if ($src.Width -lt 1400) { 3.0 } else { 2.0 }',
    '[int]($cropH * $subScale + $pad)',
    '$matrix.Matrix00 = $matrix.Matrix11 = $matrix.Matrix22 = 1.65',
    '$matrix.Matrix40 = $matrix.Matrix41 = $matrix.Matrix42 = -0.06',
    '$imgAttr.SetColorMatrix($matrix)', '[System.Drawing.GraphicsUnit]::Pixel, $imgAttr)',
    'Run-OcrOnBitmap $leftBmp (1.0 / $subScale) 0 $cropY $pad', '$imgAttr.Dispose()',
  ]) assert.ok(rescue.includes(part), part);
  assert.match(PS_WINRT_OCR_SCRIPT, /if \(\$req\.warmup\)/);
});

test('manualScan preempts an in-flight background pollOnce instead of silently dropping the user click', async () => {
  const std = buildStandardScreen(new Set(['炎', '维多利亚']));
  const handlers = new Map();
  const published = [];
  const mainFrame = { url: 'prts://app/' };
  const fakeMain = {
    isDestroyed: () => false,
    getMediaSourceId: () => 'window:1:0',
    webContents: {
      mainFrame,
      send: (_ch, payload) => published.push({ ...payload }),
    },
  };
  const senderEvent = { sender: fakeMain.webContents, senderFrame: mainFrame };

  let releasePollCapture;
  const pollCaptureGate = new Promise(resolve => { releasePollCapture = resolve; });
  let captureCallIndex = 0;

  const ocr = installCovenantOcr({
    mainWindow: fakeMain,
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        captureCallIndex++;
        if (captureCallIndex === 1) {
          // Hang background pollOnce stage-1 capture until manualScan clicks!
          await pollCaptureGate;
        }
        const isThumb = thumbnailSize.width <= 480;
        const w = isThumb ? thumbnailSize.width : std.width;
        const h = isThumb ? thumbnailSize.height : std.height;
        const bgra = isThumb ? downsampleBgra(std.bgra, std.width, std.height, w, h) : std.bgra;
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: w, height: h }),
            toBitmap: () => bgra,
            toJPEG: () => Buffer.from('jpg-frame'),
            toPNG: () => Buffer.from('png-frame'),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: std.lines }), stop: () => {} },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });

  try {
    // 1. Start background pollOnce (now suspended inside stage-1 capture)
    const pollTask = ocr.pollOnce();
    // 2. User clicks manual OCR while pollOnce is in flight -> must immediately publish scanning (NOT return idle!)
    const manualTask = handlers.get('covenant-ocr-window')(senderEvent);
    assert.ok(published.some(s => s.status === 'scanning' && s.source === 'manual'), 'manual click must immediately emit scanning progress bar');

    // 3. Release background pollOnce -> it must abort cleanly and hand off to manualScan
    releasePollCapture();
    await pollTask;
    const res = await manualTask;
    assert.equal(res.status, 'ready');
    assert.equal(res.source, 'manual');
    assert.equal(res.progress, 100);
    assert.deepEqual(res.bannedCovenants, ['炎', '维多利亚']);
  } finally {
    ocr.dispose();
  }
});

test('single-screen manualScan hides mainWindow, uses fast screen capture first, and falls back to window when occluded', async () => {
  const std = buildStandardScreen(new Set(['萨尔贡', '精准']));
  const dark1080 = createDarkBgra(1920, 1080);
  const handlers = new Map();
  const timeline = [];
  const requestedTypes = [];
  let screenHasCovenant = true;

  const mainFrame = { url: 'prts://app/' };
  const fakeMain = {
    isDestroyed: () => false,
    getMediaSourceId: () => 'window:1:0',
    webContents: { mainFrame, send: () => {} },
  };
  const senderEvent = { sender: fakeMain.webContents, senderFrame: mainFrame };

  const ocr = installCovenantOcr({
    mainWindow: fakeMain,
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ types }) => {
        requestedTypes.push(types[0]);
        timeline.push(`capture:${types[0]}`);
        if (types.includes('screen')) {
          return [{
            id: 'screen:0:0',
            name: 'Screen 1',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => (screenHasCovenant ? { width: std.width, height: std.height } : { width: 1920, height: 1080 }),
              toBitmap: () => (screenHasCovenant ? std.bgra : dark1080),
              toJPEG: () => Buffer.from('screen-jpg'),
              toPNG: () => Buffer.from('screen-png'),
            },
          }];
        }
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: std.width, height: std.height }),
            toBitmap: () => std.bgra,
            toJPEG: () => Buffer.from('win-jpg'),
            toPNG: () => Buffer.from('win-png'),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: std.lines }), stop: () => {} },
    isSingleDisplay: () => true,
    setHudTemporarilyHidden: (h) => { timeline.push(h ? 'hud:hide' : 'hud:restore'); return true; },
    setMainWindowTemporarilyHidden: (h) => { timeline.push(h ? 'main:hide' : 'main:restore'); return true; },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });

  try {
    // Case 1: Game directly behind PRTS on single screen -> captures screen ONLY (zero window enumeration!)
    const res1 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res1.status, 'ready');
    assert.deepEqual(requestedTypes, ['screen']);
    assert.deepEqual(timeline, ['hud:hide', 'main:hide', 'capture:screen', 'main:restore', 'hud:restore']);

    // Case 2: Browser sitting between PRTS and Arknights -> screen gate misses, falls back cleanly to window capture
    requestedTypes.length = 0;
    timeline.length = 0;
    screenHasCovenant = false;
    const res2 = await handlers.get('covenant-ocr-window')(senderEvent);
    assert.equal(res2.status, 'ready');
    assert.deepEqual(requestedTypes, ['screen', 'window']);
    assert.equal(timeline[timeline.length - 1], 'capture:window');
    assert.ok(timeline.includes('main:restore') && timeline.includes('hud:restore'));
  } finally {
    ocr.dispose();
  }
});

test('encodeImageForOcr prefers JPEG(92) over PNG and runner.warmup sends warmup handshake', async () => {
  const jpgBuf = encodeImageForOcr({
    toJPEG: (q) => Buffer.from(`jpg:${q}`),
    toPNG: () => Buffer.from('png'),
  });
  assert.equal(jpgBuf.toString('utf8'), 'jpg:92');
  const pngFallback = encodeImageForOcr({ toPNG: () => Buffer.from('png') });
  assert.equal(pngFallback.toString('utf8'), 'png');

  const written = [];
  let fakeProc = null;
  const runner = createWinRtOcrRunner({
    timeoutMs: 5_000,
    spawnFn: () => {
      fakeProc = new EventEmitter();
      fakeProc.stdout = new EventEmitter();
      fakeProc.stdout.setEncoding = () => {};
      fakeProc.stdin = new EventEmitter();
      fakeProc.stdin.write = (line) => {
        written.push(JSON.parse(line.trim()));
        return true;
      };
      fakeProc.kill = () => {};
      return fakeProc;
    },
  });
  const wp = runner.warmup();
  assert.equal(written.length, 1);
  assert.equal(written[0].warmup, true);
  fakeProc.stdout.emit('data', JSON.stringify({ id: written[0].id, ready: true }) + '\n');
  const res = await wp;
  assert.equal(res.ready, true);
  runner.stop();
});

test('warmup timeout relaunches queued recognition and process stderr is included on unexpected exit', async () => {
  const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-ocr-test-'));
  const children = [];
  const runner = createWinRtOcrRunner({
    timeoutMs: 15,
    scriptDir,
    spawnFn: () => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter(); proc.stdout.setEncoding = () => {};
      proc.stderr = new EventEmitter(); proc.stdin = new EventEmitter();
      proc.stdin.write = line => {
        const request = JSON.parse(line.trim());
        if (!request.warmup) queueMicrotask(() => proc.stdout.emit('data', JSON.stringify({ id: request.id, lines: [] }) + '\n'));
        return true;
      };
      proc.kill = () => {};
      children.push(proc);
      return proc;
    },
  });
  try {
    const warmup = runner.warmup();
    const recognition = runner.recognizePng(Buffer.from('image'));
    assert.deepEqual(await warmup, { ready: false });
    assert.deepEqual((await recognition).lines, []);
    assert.equal(children.length, 2);
  } finally {
    runner.stop();
    fs.rmSync(scriptDir, { recursive: true, force: true });
  }

  const proc = new EventEmitter();
  proc.stdout = new EventEmitter(); proc.stdout.setEncoding = () => {};
  proc.stderr = new EventEmitter(); proc.stdin = new EventEmitter(); proc.stdin.write = () => true; proc.kill = () => {};
  const stderrRunner = createWinRtOcrRunner({ spawnFn: () => proc });
  const pending = stderrRunner.recognizePng(Buffer.from('image'));
  proc.stderr.emit('data', 'WinRT OCR initialization failed');
  proc.emit('close');
  await assert.rejects(pending, /OCR 进程已停止（WinRT OCR initialization failed）/);
});

function downsampleBgraBox(srcBgra, srcW, srcH, dstW, dstH) {
  const out = Buffer.alloc(dstW * dstH * 4, 0);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)));
      let b = 0, g = 0, r = 0, a = 0, n = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const off = (sy * srcW + sx) * 4;
          b += srcBgra[off];
          g += srcBgra[off + 1];
          r += srcBgra[off + 2];
          a += srcBgra[off + 3];
          n++;
        }
      }
      const dOff = (y * dstW + x) * 4;
      out[dOff] = Math.round(b / n);
      out[dOff + 1] = Math.round(g / n);
      out[dOff + 2] = Math.round(r / n);
      out[dOff + 3] = Math.round(a / n);
    }
  }
  return out;
}

function buildRealistic1080pScreen(bannedSet, { header = '1/3 确认本局信息', subset = null, badgeRadius = 20 } = {}) {
  const width = 1920;
  const height = 1080;
  const bgra = createDarkBgra(width, height);
  const th = 14;
  const x0 = 180;
  const dx = 128;
  const coreY = 300;
  const subRow1Y = 560;
  const subRow2Y = 720;
  const lines = [[{ t: header, x: 100, y: 40, w: 220, h: 24 }]];
  const isIncluded = (name) => !subset || subset.includes(name);
  const addItems = (names, y) => {
    const words = [];
    names.forEach((name, idx) => {
      if (!isIncluded(name)) return;
      const cx = x0 + idx * dx;
      paintBadge(bgra, width, height, cx, y - 2.8 * th, badgeRadius, bannedSet.has(name));
      const w = name.length * 16;
      words.push({ t: name, x: cx - w / 2, y, w, h: th });
    });
    if (words.length) lines.push(words);
  };
  addItems(CORE_COVENANTS, coreY);
  addItems(SUB_COVENANTS.slice(0, 10), subRow1Y);
  addItems(SUB_COVENANTS.slice(10), subRow2Y);
  return { bgra, width, height, lines };
}

function createSolidBgra(width, height, b, g, r, a = 255) {
  const bgra = Buffer.alloc(width * height * 4, 0);
  for (let i = 0; i < width * height; i++) {
    bgra[i * 4] = b;
    bgra[i * 4 + 1] = g;
    bgra[i * 4 + 2] = r;
    bgra[i * 4 + 3] = a;
  }
  return bgra;
}

test('looksLikeCovenantScreen hits realistic 1080p r=20px multi-ban and quick-mode 320x180 thumbnails and pollOnce completes 26/26', async () => {
  const manyBans = new Set([
    '炎', '萨尔贡', '阿戈尔', '叙拉古', '卡西米尔',
    '精准', '远见', '投资人', '突袭', '不屈', '奥术', '奇迹',
  ]);
  const realistic12Ban = buildRealistic1080pScreen(manyBans, { badgeRadius: 20 });
  const thumb12Box = downsampleBgraBox(realistic12Ban.bgra, 1920, 1080, 320, 180);
  const thumb12Nearest = downsampleBgra(realistic12Ban.bgra, 1920, 1080, 320, 180);
  assert.equal(looksLikeCovenantScreen(thumb12Box, 320, 180).match, true);
  assert.equal(looksLikeCovenantScreen(thumb12Nearest, 320, 180).match, true);

  const quickPool = [...CORE_COVENANTS.slice(0, 8), ...SUB_COVENANTS.slice(0, 10)];
  const quickBans = new Set(['萨尔贡', '维多利亚', '精准', '调和', '独行', '聚合']);
  const realisticQuick = buildRealistic1080pScreen(quickBans, {
    header: '极速模拟 1/3 确认本局信息',
    subset: quickPool,
    badgeRadius: 20,
  });
  const thumbQuickBox = downsampleBgraBox(realisticQuick.bgra, 1920, 1080, 320, 180);
  assert.equal(looksLikeCovenantScreen(thumbQuickBox, 320, 180).match, true);

  // Bright battle map with a few green specks must still be rejected (darkRatio < 0.28)
  const brightMap = createSolidBgra(320, 180, 185, 195, 210, 255);
  paintCircle(brightMap, 320, 180, 100, 90, 14, 175, 225, 20);
  assert.equal(looksLikeCovenantScreen(brightMap, 320, 180).match, false);

  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const event = { sender: webContents, senderFrame: mainFrame };
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => [{
        id: 'window:2:0',
        name: '明日方舟',
        thumbnail: {
          isEmpty: () => false,
          getSize: () => ({ width: thumbnailSize.width, height: thumbnailSize.height }),
          toBitmap: () => (thumbnailSize.width <= 480 ? thumb12Box : realistic12Ban.bgra),
          toPNG: () => Buffer.from('1080p-realistic'),
        },
      }],
    },
    ocrRunner: { recognizePng: async () => ({ lines: realistic12Ban.lines }), stop: () => {} },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });
  try {
    await ocr.pollOnce();
    const state = handlers.get('covenant-ocr-get')(event);
    assert.equal(state.status, 'ready');
    assert.equal(state.complete, true);
    assert.equal(state.seenCovenants.length, 26);
    assert.deepEqual(state.bannedCovenants, COVENANT_NAMES.filter(n => manyBans.has(n)));
  } finally {
    ocr.dispose();
  }
});

test('window selection blocks browser/self hijack, supports excluded HUD handle, and prefers covenant-bearing emulator instance', async () => {
  for (const blocked of [
    'Arknights - Google Chrome',
    '明日方舟 - Google Chrome',
    'Arknights Wiki - Microsoft Edge',
    'Arknights - Mozilla Firefox',
    'Arknights - Brave',
    'Arknights - Visual Studio Code',
    'PRTS Stronghold',
    'PRTS Stronghold - Arknights',
    'PRTS 卫戍终端',
    'PRTS 卫戍终端[Lite]',
    '卫戍战报仪',
    'Stronghold Telemetry',
    'Arknights - Notepad',
    '明日方舟 - 记事本',
    '明日方舟 - 文件资源管理器',
    '明日方舟 - 哔哩哔哩',
    'Arknights - bilibili',
  ]) {
    assert.equal(isArknightsWindowName(blocked), false, `${blocked} must be rejected`);
  }
  assert.equal(isArknightsWindowName('明日方舟'), true);
  assert.equal(isArknightsWindowName('Arknights'), true);
  assert.equal(isMumuEmulatorWindowName('MuMu Android Device'), true);
  assert.equal(isMumuEmulatorWindowName('MuMu模拟器12 - Google Chrome'), false);

  const ordered = listGameCaptureWindows([
    { id: 'window:1:0', name: 'PRTS Stronghold' },
    { id: 'window:2:0', name: 'PRTS 微缩遥测条' },
    { id: 'window:3:0', name: 'Arknights - Google Chrome' },
    { id: 'window:4:0', name: '雷电模拟器-1' },
    { id: 'window:5:0', name: 'MuMu模拟器12-1' },
    { id: 'window:6:0', name: 'MuMu模拟器12-2' },
    { id: 'window:7:0', name: '明日方舟' },
  ], new Set(['1', '2']));
  assert.deepEqual(ordered.map(w => w.name), ['明日方舟', 'MuMu模拟器12-1', 'MuMu模拟器12-2', '雷电模拟器-1']);
  assert.equal(pickGameCaptureWindow([
    { id: 'window:3:0', name: 'Arknights - Google Chrome' },
    { id: 'window:5:0', name: 'MuMu模拟器12' },
  ], '1')?.name, 'MuMu模拟器12');

  // Verify HUD overlay exposes getMediaSourceId() and installCovenantOcr excludes it while picking the emulator on 1/3 screen
  const std = buildStandardScreen(new Set(['萨尔贡', '奥术']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const darkThumb = createDarkBgra(320, 180);
  const darkFull = createDarkBgra(std.width, std.height);
  const fakeHudIpc = { handle: () => {}, removeHandler: () => {} };
  const fakeHudMain = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    webContents: { mainFrame: { url: 'prts://app/' }, send: () => {} },
  };
  class FakeHudWin extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.visible = false;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: 'prts://app/' },
        send: () => {},
        setWindowOpenHandler: () => {},
      });
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; }
    moveTop() {}
    setMenu() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    setFocusable() {}
    getBounds() { return { x: 100, y: 20, width: 500, height: 248 }; }
    setBounds() {}
    loadURL() {}
    getMediaSourceId() { return 'window:77:0'; }
    destroy() { this.destroyed = true; }
    close() { this.destroyed = true; }
  }
  const hud = installHudOverlay({
    app: null,
    mainWindow: fakeHudMain,
    ipcMain: fakeHudIpc,
    globalShortcut: null,
    product: { shortName: 'PRTS', mode: 'full' },
    createPeekWatcher: () => null,
    Window: FakeHudWin,
  });
  assert.equal(hud.getMediaSourceId(), '');
  hud.setOpen(true);
  assert.equal(hud.getMediaSourceId(), 'window:77:0');

  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const event = { sender: webContents, senderFrame: mainFrame };
  const recognizedPayloads = [];
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    getExcludedWindowHandles: () => [hud.getMediaSourceId().split(':')[1]].filter(Boolean),
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        return [
          {
            id: 'window:77:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? darkThumb : darkFull),
              toPNG: () => Buffer.from('hud-excluded'),
            },
          },
          {
            id: 'window:3:0',
            name: 'Arknights - Google Chrome',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? darkThumb : darkFull),
              toPNG: () => Buffer.from('chrome'),
            },
          },
          {
            id: 'window:10:0',
            name: 'MuMu模拟器12-1',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? darkThumb : darkFull),
              toPNG: () => Buffer.from('mumu-lobby'),
            },
          },
          {
            id: 'window:11:0',
            name: 'MuMu模拟器12-2',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? thumb : std.bgra),
              toPNG: () => Buffer.from('mumu-covenant'),
            },
          },
        ];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        recognizedPayloads.push(buf.toString('utf8'));
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });
  try {
    await ocr.pollOnce();
    assert.deepEqual(recognizedPayloads, ['mumu-covenant']);
    const state = handlers.get('covenant-ocr-get')(event);
    assert.equal(state.status, 'ready');
    assert.deepEqual(state.bannedCovenants, ['萨尔贡', '奥术']);
  } finally {
    ocr.dispose();
    hud.dispose();
  }
});

test('isBlankOrBlackBgra skips cross-GPU pure-black DXGI window frames and falls back cleanly to valid window or screen', async () => {
  const pureBlack = createSolidBgra(320, 180, 0, 0, 0, 255);
  const nearBlack = createSolidBgra(320, 180, 2, 1, 2, 255);
  const transparent = createSolidBgra(320, 180, 200, 200, 200, 0);
  const darkStub = createDarkBgra(320, 180);
  assert.equal(isBlankOrBlackBgra(pureBlack, 320, 180), true);
  assert.equal(isBlankOrBlackBgra(nearBlack, 320, 180), true);
  assert.equal(isBlankOrBlackBgra(transparent, 320, 180), true);
  assert.equal(isBlankOrBlackBgra(darkStub, 320, 180), false);

  const std = buildStandardScreen(new Set(['卡西米尔', '奇迹']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const blackFull = createSolidBgra(std.width, std.height, 0, 0, 0, 255);

  // Case 1: Only Arknights window exists and returns black DXGI frame -> retries once -> falls back to screen
  const requestedTypes = [];
  const handlers1 = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const event = { sender: webContents, senderFrame: mainFrame };
  const ocr1 = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers1.set(ch, fn), removeHandler: ch => handlers1.delete(ch) },
    desktopCapturer: {
      getSources: async ({ types, thumbnailSize }) => {
        requestedTypes.push(types[0]);
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        if (types.includes('window')) {
          return [{
            id: 'window:2:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? pureBlack : blackFull),
              toPNG: () => Buffer.from('black-win'),
            },
          }];
        }
        return [{
          id: 'screen:0:0',
          name: 'Screen 1',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? thumb : std.bgra),
            toPNG: () => Buffer.from('screen-ok'),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        assert.equal(buf.toString('utf8'), 'screen-ok');
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    windowCaptureRetryMs: 5,
    autoPollMs: 60_000,
  });
  try {
    await ocr1.pollOnce();
    // Stage 1: window -> retry window -> screen; Stage 2: window -> retry window -> screen
    assert.deepEqual(requestedTypes, ['window', 'window', 'screen', 'window', 'window', 'screen']);
    const state = handlers1.get('covenant-ocr-get')(event);
    assert.equal(state.status, 'ready');
    assert.deepEqual(state.bannedCovenants, ['卡西米尔', '奇迹']);
  } finally {
    ocr1.dispose();
  }

  // Case 2: Black primary window + valid secondary emulator window -> skips black window, picks valid window directly
  const requestedTypes2 = [];
  const handlers2 = new Map();
  const ocr2 = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers2.set(ch, fn), removeHandler: ch => handlers2.delete(ch) },
    desktopCapturer: {
      getSources: async ({ types, thumbnailSize }) => {
        requestedTypes2.push(types[0]);
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        return [
          {
            id: 'window:2:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? pureBlack : blackFull),
              toPNG: () => Buffer.from('black-win'),
            },
          },
          {
            id: 'window:3:0',
            name: 'MuMu模拟器12',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? thumb : std.bgra),
              toPNG: () => Buffer.from('mumu-ok'),
            },
          },
        ];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        assert.equal(buf.toString('utf8'), 'mumu-ok');
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
  });
  try {
    await ocr2.pollOnce();
    assert.deepEqual(requestedTypes2, ['window', 'window']);
    const state = handlers2.get('covenant-ocr-get')(event);
    assert.equal(state.status, 'ready');
    assert.deepEqual(state.bannedCovenants, ['卡西米尔', '奇迹']);
  } finally {
    ocr2.dispose();
  }
});

test('fade-in miss avoids 6s deadlock, fastRetryMs auto-rescues, and leaving for 3 ticks re-arms identical bans', async () => {
  const std = buildStandardScreen(new Set(['炎', '精准']));
  const clearThumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const fadeThumb = Buffer.from(clearThumb);
  // Slightly different pixel so fade-in frame has a distinct fingerprint while still matching gate
  paintCircle(fadeThumb, 320, 180, 60, 80, 6, 175, 225, 20);
  const darkThumb = createDarkBgra(320, 180);

  // Part A: No 6s deadlock on fade-in frame -> immediate recognition on next changed frame, plus 3-tick nonGateStreak re-arm
  let phase = 'fade';
  let ocrCalls = 0;
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        let bgra;
        if (phase === 'dark') bgra = small ? darkThumb : createDarkBgra(size.width, size.height);
        else if (phase === 'fade') bgra = small ? fadeThumb : std.bgra;
        else bgra = small ? clearThumb : std.bgra;
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => bgra,
            toPNG: () => Buffer.from(phase),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        ocrCalls++;
        // Real mid-fade into 1/3 screen: header visible, badges not yet readable -> triggers fastRetry without miss cooldown
        if (buf.toString('utf8') === 'fade') return { lines: std.lines.slice(0, 1) };
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });
  try {
    // 1. Fade-in frame misses (!validOpening) silently without emitting premature auto scanning
    await ocr.pollOnce();
    assert.equal(ocrCalls, 1);
    assert.equal(handlers.get('covenant-ocr-get')(event).status, 'idle');
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);

    // 2. Immediately next frame clears -> NO 6s freeze, recognized at once!
    phase = 'clear';
    await ocr.pollOnce();
    assert.equal(ocrCalls, 2);
    assert.equal(handlers.get('covenant-ocr-get')(event).status, 'ready');
    assert.deepEqual(handlers.get('covenant-ocr-get')(event).bannedCovenants, ['炎', '精准']);
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);
    assert.equal(published.filter(s => s.status === 'ready').length, 1);

    // 3. Leave for only 2 dark ticks then return -> stays locked (no redundant OCR)
    phase = 'dark';
    await ocr.pollOnce();
    await ocr.pollOnce();
    phase = 'clear';
    await ocr.pollOnce();
    assert.equal(ocrCalls, 2);

    // 4. Leave for 3 consecutive dark ticks -> UI state stays ready (no flicker), but re-arms for re-entry
    phase = 'dark';
    await ocr.pollOnce();
    await ocr.pollOnce();
    await ocr.pollOnce();
    assert.equal(handlers.get('covenant-ocr-get')(event).complete, true);

    // 5. Re-enter identical 1/3 ban screen -> triggers fresh auto OCR and emits new event
    phase = 'clear';
    await ocr.pollOnce();
    assert.equal(ocrCalls, 3);
    const readyEvents = published.filter(s => s.status === 'ready');
    assert.equal(readyEvents.length, 2);
    assert.notEqual(readyEvents[0].id, readyEvents[1].id);
    assert.deepEqual(readyEvents[1].bannedCovenants, ['炎', '精准']);
  } finally {
    ocr.dispose();
  }

  // Part B: Explicit fastRetryMs: 15 auto-rescues fade-in transition without another manual pollOnce()
  let fastPhase = 'fade';
  let fastCalls = 0;
  const fastHandlers = new Map();
  const fastWebContents = { mainFrame, send: () => {} };
  const fastEvent = { sender: fastWebContents, senderFrame: mainFrame };
  const fastOcr = installCovenantOcr({
    mainWindow: { webContents: fastWebContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => fastHandlers.set(ch, fn), removeHandler: ch => fastHandlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? (fastPhase === 'fade' ? fadeThumb : clearThumb) : std.bgra),
            toPNG: () => Buffer.from(fastPhase),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        fastCalls++;
        if (buf.toString('utf8') === 'fade') {
          fastPhase = 'clear';
          return { lines: std.lines.slice(0, 1) };
        }
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 15,
  });
  try {
    await fastOcr.pollOnce();
    assert.equal(fastCalls, 1);
    const deadline = Date.now() + 1000;
    while (fastHandlers.get('covenant-ocr-get')(fastEvent).status !== 'ready' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const rescued = fastHandlers.get('covenant-ocr-get')(fastEvent);
    assert.equal(rescued.status, 'ready');
    assert.equal(rescued.complete, true);
    assert.equal(fastCalls, 2);
    assert.deepEqual(rescued.bannedCovenants, ['炎', '精准']);
  } finally {
    fastOcr.dispose();
  }

  // Part C: Static non-opening green screen (0 covenants, no header) locks IMMEDIATELY on 1st miss with NO wasted fastRetry
  let staticCalls = 0;
  const staticHandlers = new Map();
  const staticOcr = installCovenantOcr({
    mainWindow: { webContents: { mainFrame, send: () => {} }, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => staticHandlers.set(ch, fn), removeHandler: ch => staticHandlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? fadeThumb : std.bgra),
            toPNG: () => Buffer.from('static-green'),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async () => {
        staticCalls++;
        return { lines: [] };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 15,
  });
  try {
    await staticOcr.pollOnce();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(staticCalls, 1);
    await staticOcr.pollOnce();
    assert.equal(staticCalls, 1);
  } finally {
    staticOcr.dispose();
  }
});

test('multi-core grid interpolation fills 2-3 missing cores when empty slots share one color and refuses mixed colors', () => {
  // 1. Both missing cores ('炎' + '叙拉古') are active -> completes 26/26 cleanly
  {
    const screen = buildStandardScreen(new Set(['萨尔贡', '奇迹']));
    screen.lines[1] = screen.lines[1].filter(w => w.t !== '炎' && w.t !== '叙拉古');
    const res = evaluateOcrLines(screen.lines, screen.bgra, screen.width, screen.height);
    assert.equal(res.complete, true);
    assert.equal(res.seenCovenants.length, 26);
    assert.deepEqual(res.bannedCovenants, ['萨尔贡', '奇迹']);
  }

  // 2. Both missing cores ('炎' + '叙拉古') are banned -> completes 26/26 with both marked banned
  {
    const screen = buildStandardScreen(new Set(['炎', '叙拉古', '精准']));
    screen.lines[1] = screen.lines[1].filter(w => w.t !== '炎' && w.t !== '叙拉古');
    const res = evaluateOcrLines(screen.lines, screen.bgra, screen.width, screen.height);
    assert.equal(res.complete, true);
    assert.equal(res.seenCovenants.length, 26);
    assert.deepEqual(res.bannedCovenants, ['炎', '叙拉古', '精准']);
  }

  // 3. Mixed states ('炎' banned, '叙拉古' active) -> safely refuses guessing
  {
    const screen = buildStandardScreen(new Set(['炎', '精准']));
    screen.lines[1] = screen.lines[1].filter(w => w.t !== '炎' && w.t !== '叙拉古');
    const res = evaluateOcrLines(screen.lines, screen.bgra, screen.width, screen.height);
    assert.equal(res.complete, false);
    assert.equal(res.seenCovenants.length, 24);
    assert.deepEqual(res.missingCovenants, ['炎', '叙拉古']);
    assert.deepEqual(res.bannedCovenants, ['精准']);
  }

  // 4. 3 missing cores with uniform color completes, while 4 missing cores safely refuses
  {
    const screen3 = buildStandardScreen(new Set(['炎', '叙拉古', '乌萨斯']));
    screen3.lines[1] = screen3.lines[1].filter(w => !['炎', '叙拉古', '乌萨斯'].includes(w.t));
    const res3 = evaluateOcrLines(screen3.lines, screen3.bgra, screen3.width, screen3.height);
    assert.equal(res3.complete, true);
    assert.deepEqual(res3.bannedCovenants, ['炎', '叙拉古', '乌萨斯']);

    const screen4 = buildStandardScreen(new Set(['炎', '叙拉古', '乌萨斯', '谢拉格']));
    screen4.lines[1] = screen4.lines[1].filter(w => !['炎', '叙拉古', '乌萨斯', '谢拉格'].includes(w.t));
    const res4 = evaluateOcrLines(screen4.lines, screen4.bgra, screen4.width, screen4.height);
    assert.equal(res4.complete, false);
    assert.equal(res4.seenCovenants.length, 22);
  }
});

function buildSolo5v5CoreScreen(
  bannedSet,
  {
    header = '单人模拟 规程等级15',
    subtitle = '请选择一组在本次模拟中激活的盟约，未被选择的盟约将不会出现在本次模拟中',
    omit = [],
    includeSubRows = false,
  } = {},
) {
  const width = 1920;
  const height = 1080;
  const bgra = createDarkBgra(width, height);
  const th = 20;
  const row1 = CORE_COVENANTS.slice(0, 5);
  const row2 = CORE_COVENANTS.slice(5, 10);
  const lines = [[{ t: header, x: 96, y: 36, w: 260, h: 24 }]];
  if (subtitle) {
    lines.push([{ t: subtitle, x: 96, y: 92, w: 680, h: 22 }]);
  }
  const addCoreRow = (names, y) => {
    const words = [];
    names.forEach((name, idx) => {
      const cx = 220 + idx * 140;
      paintBadge(bgra, width, height, cx, y - 2.8 * th, 1.65 * th, bannedSet.has(name));
      if (omit.includes(name)) return;
      const w = name.length * 20;
      words.push({ t: name, x: cx - w / 2, y, w, h: th });
    });
    if (words.length) lines.push(words);
  };
  addCoreRow(row1, 320);
  addCoreRow(row2, 500);
  if (includeSubRows) {
    const addSubRow = (names, y) => {
      const words = [];
      names.forEach((name, idx) => {
        const cx = 220 + idx * 124;
        paintBadge(bgra, width, height, cx, y - 2.8 * th, 1.65 * th, bannedSet.has(name));
        if (omit.includes(name)) return;
        const w = name.length * 18;
        words.push({ t: name, x: cx - w / 2, y, w, h: th });
      });
      if (words.length) lines.push(words);
    };
    addSubRow(SUB_COVENANTS.slice(0, 10), 740);
    addSubRow(SUB_COVENANTS.slice(10), 900);
  }
  return { bgra, width, height, lines };
}

test('pollOnce emits two-stage auto-scanning progress (detected -> scanning) and cleanly restores prevStableState on miss, duplicate, error, or preemption', async () => {
  const soloFirst = buildSolo5v5CoreScreen(new Set(['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']));
  const thumb1 = downsampleBgra(soloFirst.bgra, soloFirst.width, soloFirst.height, 320, 180);
  const thumb2 = Buffer.from(thumb1);
  paintCircle(thumb2, 320, 180, 64, 96, 6, 175, 225, 20);
  const thumb3 = Buffer.from(thumb1);
  paintCircle(thumb3, 320, 180, 78, 96, 6, 175, 225, 20);
  const thumb4 = Buffer.from(thumb1);
  paintCircle(thumb4, 320, 180, 92, 96, 6, 175, 225, 20);

  let mode = 'miss';
  let activeThumb = thumb1;
  let stage1Snapshots = [];
  let scanningSnapshots = [];
  let releasePreemptedOcr = null;
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };
  const getState = () => handlers.get('covenant-ocr-get')(event);

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        if (!small) {
          stage1Snapshots.push({ ...getState() });
        }
        const size = small ? thumbnailSize : { width: soloFirst.width, height: soloFirst.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? activeThumb : soloFirst.bgra),
            toPNG: () => Buffer.from(mode),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async () => {
        scanningSnapshots.push({ ...getState() });
        if (mode === 'miss') return { lines: [] };
        if (mode === 'error') throw new Error('transient ocr error');
        if (mode === 'preempt') {
          await new Promise(resolve => { releasePreemptedOcr = resolve; });
          return { lines: [] };
        }
        return { lines: soloFirst.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  try {
    // 1. From idle -> stays completely SILENT before OCR confirms validOpening (NEVER flashes scanning on miss!)
    await ocr.pollOnce();
    assert.equal(stage1Snapshots.length, 1);
    assert.equal(stage1Snapshots[0].status, 'idle');
    assert.equal(scanningSnapshots.length, 1);
    assert.equal(scanningSnapshots[0].status, 'idle');
    assert.equal(getState().status, 'idle');
    assert.equal(getState().source, 'none');
    assert.equal(getState().progress, 0);
    assert.equal(published.length, 0);

    // 2. Reset clears miss cooldown, then establish stable incomplete (10/26) state
    handlers.get('covenant-ocr-reset')(event);
    mode = 'solo10';
    activeThumb = thumb2;
    await ocr.pollOnce();
    const stableIncomplete = { ...getState() };
    assert.equal(stableIncomplete.status, 'incomplete');
    assert.equal(stableIncomplete.seenCovenants.length, 10);
    assert.deepEqual(stableIncomplete.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);

    // 3. Duplicate frame/signature while incomplete -> emits two-stage "自动补扫中（已录 10/26）" (34% -> 58%) without clearing bannedCovenants, then restores incomplete!
    stage1Snapshots = [];
    scanningSnapshots = [];
    activeThumb = thumb3;
    await ocr.pollOnce();
    assert.equal(stage1Snapshots.length, 1);
    assert.equal(stage1Snapshots[0].status, 'scanning');
    assert.equal(stage1Snapshots[0].progress, 34);
    assert.equal(stage1Snapshots[0].stageLabel, '自动补扫中（已录 10/26）');
    assert.equal(scanningSnapshots.length, 1);
    assert.equal(scanningSnapshots[0].status, 'scanning');
    assert.equal(scanningSnapshots[0].source, 'auto');
    assert.equal(scanningSnapshots[0].progress, 58);
    assert.equal(scanningSnapshots[0].stageLabel, '自动补扫中（已录 10/26）');
    assert.deepEqual(scanningSnapshots[0].bannedCovenants, stableIncomplete.bannedCovenants);
    assert.equal(getState().status, 'incomplete');
    assert.equal(getState().stageLabel, stableIncomplete.stageLabel);
    assert.equal(getState().message, stableIncomplete.message);
    assert.deepEqual(getState().bannedCovenants, stableIncomplete.bannedCovenants);

    // 4. Transient error in Stage 2 -> still restores prior incomplete state (never stuck on scanning)
    mode = 'error';
    activeThumb = thumb4;
    await ocr.pollOnce();
    assert.equal(getState().status, 'incomplete');
    assert.deepEqual(getState().bannedCovenants, stableIncomplete.bannedCovenants);

    // 5. Preempted by manualScan during Stage 2 -> pollOnce finally must NOT clobber manual scan state
    mode = 'preempt';
    activeThumb = thumb1;
    const pollTask = ocr.pollOnce();
    while (!releasePreemptedOcr) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    mode = 'solo10';
    const manualTask = handlers.get('covenant-ocr-window')(event);
    releasePreemptedOcr();
    await pollTask;
    const manualRes = await manualTask;
    assert.equal(manualRes.status, 'incomplete');
    assert.equal(manualRes.source, 'manual');
    assert.equal(getState().source, 'manual');
  } finally {
    ocr.dispose();
  }
});

test('solo 5v5 two-row opening completes single missing core (炎), accepts first-screen 10/26, and auto-merges scrolled sub-covenants to 26/26', async () => {
  // 1. Direct evaluateOcrLines checks for 5v5 deduction (missing banned 炎, missing active 炎, two-row without group-choice text, and refusal on non-5v5 split)
  const bannedFive = new Set(['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);
  const firstScreenMissingBannedYan = buildSolo5v5CoreScreen(bannedFive, { omit: ['炎'] });
  const evalBannedYan = evaluateOcrLines(
    firstScreenMissingBannedYan.lines,
    firstScreenMissingBannedYan.bgra,
    firstScreenMissingBannedYan.width,
    firstScreenMissingBannedYan.height,
  );
  assert.equal(evalBannedYan.isSoloMode, true);
  assert.equal(evalBannedYan.isSoloGroupChoice, true);
  assert.equal(evalBannedYan.headerConfirmed, true);
  assert.equal(evalBannedYan.seenCovenants.length, 10);
  assert.deepEqual(evalBannedYan.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);

  const bannedFiveWithoutYan = new Set(['萨尔贡', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);
  const firstScreenMissingActiveYan = buildSolo5v5CoreScreen(bannedFiveWithoutYan, { omit: ['炎'] });
  const evalActiveYan = evaluateOcrLines(
    firstScreenMissingActiveYan.lines,
    firstScreenMissingActiveYan.bgra,
    firstScreenMissingActiveYan.width,
    firstScreenMissingActiveYan.height,
  );
  assert.equal(evalActiveYan.seenCovenants.length, 10);
  assert.ok(!evalActiveYan.bannedCovenants.includes('炎'));
  assert.deepEqual(evalActiveYan.bannedCovenants, ['萨尔贡', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);

  const twoRowNoSubtitle = buildSolo5v5CoreScreen(bannedFive, { subtitle: '', omit: ['炎'] });
  const evalTwoRow = evaluateOcrLines(twoRowNoSubtitle.lines, twoRowNoSubtitle.bgra, twoRowNoSubtitle.width, twoRowNoSubtitle.height);
  assert.equal(evalTwoRow.isSoloMode, true);
  assert.equal(evalTwoRow.isSoloGroupChoice, false);
  assert.equal(evalTwoRow.seenCovenants.length, 10);
  assert.ok(evalTwoRow.bannedCovenants.includes('炎'));

  const skewedSplit = buildSolo5v5CoreScreen(new Set(['炎', '谢拉格', '乌萨斯', '伊比利亚']), { omit: ['炎'] });
  const evalSkewed = evaluateOcrLines(skewedSplit.lines, skewedSplit.bgra, skewedSplit.width, skewedSplit.height);
  assert.equal(evalSkewed.seenCovenants.length, 9);
  assert.ok(evalSkewed.missingCovenants.includes('炎'));

  // 2. Combined screen with 5v5 missing 炎 + 15 sub-covenants (missing 坚守) -> completes 26/26 in one pass
  const combinedBans = new Set(['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '坚守', '奇迹']);
  const combined = buildSolo5v5CoreScreen(combinedBans, { omit: ['炎', '坚守'], includeSubRows: true });
  const evalCombined = evaluateOcrLines(combined.lines, combined.bgra, combined.width, combined.height);
  assert.equal(evalCombined.complete, true);
  assert.equal(evalCombined.seenCovenants.length, 26);
  assert.deepEqual(evalCombined.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '坚守', '奇迹']);

  // 3. End-to-end pollOnce: first screen (9 OCR'd cores missing 炎) -> 10/26 incomplete with scroll prompt -> scrolled 16 sub-covenants -> 26/26 ready with 炎 banned
  const subScreen = buildStandardScreen(new Set(['奥术', '奇迹']), {
    header: '附加盟约',
    subset: SUB_COVENANTS,
  });
  const thumbCore = downsampleBgra(firstScreenMissingBannedYan.bgra, firstScreenMissingBannedYan.width, firstScreenMissingBannedYan.height, 320, 180);
  const thumbSub = downsampleBgra(subScreen.bgra, subScreen.width, subScreen.height, 320, 180);

  let currentPage = 'core';
  const stage2States = [];
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };
  const getState = () => handlers.get('covenant-ocr-get')(event);

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const scr = currentPage === 'core' ? firstScreenMissingBannedYan : subScreen;
        const size = small ? thumbnailSize : { width: scr.width, height: scr.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? (currentPage === 'core' ? thumbCore : thumbSub) : scr.bgra),
            toPNG: () => Buffer.from(currentPage),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async (buf) => {
        stage2States.push({ ...getState() });
        return { lines: buf.toString('utf8') === 'core' ? firstScreenMissingBannedYan.lines : subScreen.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  try {
    await ocr.pollOnce();
    // Initial probe stays silent before validOpening is confirmed by OCR (frontend handles 4-stage visual choreography)
    assert.equal(stage2States[0].status, 'idle');
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);

    const afterFirst = getState();
    assert.equal(afterFirst.status, 'incomplete');
    assert.equal(afterFirst.complete, false);
    assert.equal(afterFirst.seenCovenants.length, 10);
    assert.deepEqual(afterFirst.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);
    assert.equal(
      afterFirst.message,
      '已自动识别核心盟约 10/26（受限 5 项），请向下滚动游戏列表自动补齐剩余附加盟约。',
    );

    currentPage = 'sub';
    await ocr.pollOnce();
    assert.equal(stage2States[1].status, 'scanning');
    assert.equal(stage2States[1].source, 'auto');
    assert.equal(stage2States[1].stageLabel, '自动补扫中（已录 10/26）');
    assert.deepEqual(stage2States[1].bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚']);

    const afterSecond = getState();
    assert.equal(afterSecond.status, 'ready');
    assert.equal(afterSecond.complete, true);
    assert.equal(afterSecond.stageLabel, '已读全 26/26');
    assert.equal(afterSecond.seenCovenants.length, 26);
    assert.deepEqual(afterSecond.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '奥术', '奇迹']);
    assert.ok(published.some(s => s.status === 'scanning' && s.stageLabel === '自动补扫中（已录 10/26）'));
  } finally {
    ocr.dispose();
  }
});

test('pollOnce screen-first fast path skips window enumeration on dual-monitor match and falls back to window when screens are occluded', async () => {
  const std = buildStandardScreen(new Set(['萨尔贡', '卡西米尔', '奥术']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const darkThumb = createDarkBgra(320, 180);
  const darkFull = createDarkBgra(std.width, std.height);

  let screen2HasCovenant = true;
  const requestedTypes = [];
  const recognizedPayloads = [];
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    isSingleDisplay: () => false,
    desktopCapturer: {
      getSources: async ({ types, thumbnailSize }) => {
        requestedTypes.push(types[0]);
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: std.width, height: std.height };
        if (types.includes('screen')) {
          return [
            {
              id: 'screen:0:0',
              name: 'Screen 1',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (small ? darkThumb : darkFull),
                toPNG: () => Buffer.from('screen-1-desktop'),
              },
            },
            {
              id: 'screen:1:0',
              name: 'Screen 2',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (screen2HasCovenant ? (small ? thumb : std.bgra) : (small ? darkThumb : darkFull)),
                toPNG: () => Buffer.from('screen-2-game'),
              },
            },
          ];
        }
        return [
          {
            id: 'window:2:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? thumb : std.bgra),
              toPNG: () => Buffer.from('window-game'),
            },
          },
        ];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async (buf) => {
        recognizedPayloads.push(buf.toString('utf8'));
        return { lines: std.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  try {
    // 1. Dual monitor where Screen 2 shows 1/3 covenant screen -> ONLY queries ['screen', 'screen'], NEVER enumerates ['window']!
    await ocr.pollOnce();
    assert.deepEqual(requestedTypes, ['screen', 'screen']);
    assert.deepEqual(recognizedPayloads, ['screen-2-game']);
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);
    const readyScreen = handlers.get('covenant-ocr-get')(event);
    assert.equal(readyScreen.status, 'ready');
    assert.deepEqual(readyScreen.bannedCovenants, ['萨尔贡', '卡西米尔', '奥术']);

    // 2. Occluded screens (no screen matches looksLikeCovenantScreen) -> resets and falls back cleanly to ['window']!
    handlers.get('covenant-ocr-reset')(event);
    requestedTypes.length = 0;
    recognizedPayloads.length = 0;
    screen2HasCovenant = false;
    await ocr.pollOnce();
    assert.deepEqual(requestedTypes, ['screen', 'window', 'screen', 'window']);
    assert.deepEqual(recognizedPayloads, ['window-game']);
    const readyWindow = handlers.get('covenant-ocr-get')(event);
    assert.equal(readyWindow.status, 'ready');
    assert.deepEqual(readyWindow.bannedCovenants, ['萨尔贡', '卡西米尔', '奥术']);
  } finally {
    ocr.dispose();
  }
});

test('single-display auto-poll avoids self-OCR on PRTS screen, and multi-display skips excluded/static-miss screens without shadowing plus window fallback', async () => {
  const std = buildStandardScreen(new Set(['萨尔贡', '卡西米尔', '奇迹']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const staticGreenThumb = Buffer.from(thumb);
  paintCircle(staticGreenThumb, 320, 180, 90, 90, 8, 175, 225, 20);
  const mainFrame = { url: 'prts://app/' };

  // Part A: Single-display with PRTS visible (excludedDisplayIds non-empty) NEVER runs screen capture on auto-poll when no game window exists
  {
    const requestedTypes = [];
    let ocrCalls = 0;
    const handlers = new Map();
    const webContents = { mainFrame, send: () => {} };
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      isSingleDisplay: () => true,
      getExcludedDisplayIds: () => ['100'],
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          requestedTypes.push(types[0]);
          if (types.includes('window')) return [];
          const small = thumbnailSize.width <= 480;
          return [{
            id: 'screen:0:0',
            display_id: '100',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => (small ? thumbnailSize : { width: std.width, height: std.height }),
              toBitmap: () => (small ? thumb : std.bgra),
              toPNG: () => Buffer.from('prts-self-screen'),
            },
          }];
        },
      },
      ocrRunner: {
        recognizePng: async () => { ocrCalls++; return { lines: std.lines }; },
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      await ocr.pollOnce();
      assert.deepEqual(requestedTypes, ['window']);
      assert.equal(ocrCalls, 0);
    } finally {
      ocr.dispose();
    }
  }

  // Part B: Multi-display skips PRTS display (display_id: '10'), locks static green Screen 2 after 2 misses, and STILL scans Screen 3 without shadowing!
  {
    let showGameOnScreen3 = false;
    const recognized = [];
    const requestedTypes = [];
    const handlers = new Map();
    const webContents = { mainFrame, send: () => {} };
    const event = { sender: webContents, senderFrame: mainFrame };
    const darkThumb = createDarkBgra(320, 180);
    const darkFull = createDarkBgra(std.width, std.height);
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      isSingleDisplay: () => false,
      getExcludedDisplayIds: () => ['10'],
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          requestedTypes.push(types[0]);
          if (types.includes('window')) return [];
          const small = thumbnailSize.width <= 480;
          const size = small ? thumbnailSize : { width: std.width, height: std.height };
          return [
            {
              id: 'screen:0:0',
              display_id: '10',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (small ? thumb : std.bgra),
                toPNG: () => Buffer.from('prts-display'),
              },
            },
            {
              id: 'screen:1:0',
              display_id: '20',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (small ? staticGreenThumb : std.bgra),
                toPNG: () => Buffer.from('static-green-web'),
              },
            },
            {
              id: 'screen:2:0',
              display_id: '30',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (showGameOnScreen3 ? (small ? thumb : std.bgra) : (small ? darkThumb : darkFull)),
                toPNG: () => Buffer.from('screen-3-game'),
              },
            },
          ];
        },
      },
      ocrRunner: {
        recognizePng: async (buf) => {
          const tag = buf.toString('utf8');
          recognized.push(tag);
          if (tag === 'screen-3-game') return { lines: std.lines };
          return { lines: [] };
        },
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 15,
    });
    try {
      // First poll misses on Screen 2 (0 covenants, no header -> PRTS display '10' is never touched!) -> locks & cools down immediately with NO wasted fastRetry
      await ocr.pollOnce();
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.deepEqual(recognized, ['static-green-web']);
      assert.equal(handlers.get('covenant-ocr-get')(event).status, 'idle');

      // Game opens 1/3 on Screen 3 -> Screen 2 does NOT shadow Screen 3!
      showGameOnScreen3 = true;
      requestedTypes.length = 0;
      await ocr.pollOnce();
      assert.deepEqual(requestedTypes, ['screen', 'screen']);
      assert.equal(recognized.at(-1), 'screen-3-game');
      assert.equal(handlers.get('covenant-ocr-get')(event).status, 'ready');
      assert.deepEqual(handlers.get('covenant-ocr-get')(event).bannedCovenants, ['萨尔贡', '卡西米尔', '奇迹']);

      // Unchanged Screen 3 stays suppressed on next poll with ZERO window enumeration and ZERO extra OCR
      requestedTypes.length = 0;
      const beforeCalls = recognized.length;
      await ocr.pollOnce();
      assert.deepEqual(requestedTypes, ['screen']);
      assert.equal(recognized.length, beforeCalls);
    } finally {
      ocr.dispose();
    }
  }

  // Part C: Windowed game on right side of Monitor 2 clips on Screen Stage 2 -> immediate window fallback rescues 26/26!
  {
    const recognized = [];
    const handlers = new Map();
    const webContents = { mainFrame, send: () => {} };
    const event = { sender: webContents, senderFrame: mainFrame };
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      isSingleDisplay: () => false,
      getExcludedDisplayIds: () => ['10'],
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          const small = thumbnailSize.width <= 480;
          const size = small ? thumbnailSize : { width: std.width, height: std.height };
          if (types.includes('screen')) {
            return [{
              id: 'screen:1:0',
              display_id: '20',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => size,
                toBitmap: () => (small ? thumb : std.bgra),
                toPNG: () => Buffer.from('clipped-screen'),
              },
            }];
          }
          return [{
            id: 'window:9:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => size,
              toBitmap: () => (small ? thumb : std.bgra),
              toPNG: () => Buffer.from('unclipped-window'),
            },
          }];
        },
      },
      ocrRunner: {
        recognizePng: async (buf) => {
          const tag = buf.toString('utf8');
          recognized.push(tag);
          if (tag === 'clipped-screen') return { lines: [] };
          return { lines: std.lines };
        },
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      await ocr.pollOnce();
      assert.deepEqual(recognized, ['clipped-screen', 'unclipped-window']);
      const st = handlers.get('covenant-ocr-get')(event);
      assert.equal(st.status, 'ready');
      assert.deepEqual(st.bannedCovenants, ['萨尔贡', '卡西米尔', '奇迹']);
    } finally {
      ocr.dispose();
    }
  }
});

test('21:9 (320x134) and 32:9 (320x90) ultrawide thumbnails pass looksLikeCovenantScreen and complete pollOnce', async () => {
  const std = buildStandardScreen(new Set(['炎', '奥术']));
  const thumb21x9 = downsampleBgra(std.bgra, std.width, std.height, 320, 134);
  const thumb32x9 = downsampleBgra(std.bgra, std.width, std.height, 320, 90);
  const tooShort = downsampleBgra(std.bgra, std.width, std.height, 320, 79);

  assert.equal(looksLikeCovenantScreen(thumb21x9, 320, 134).match, true);
  assert.equal(looksLikeCovenantScreen(thumb32x9, 320, 90).match, true);
  assert.equal(looksLikeCovenantScreen(tooShort, 320, 79).match, false);

  const mainFrame = { url: 'prts://app/' };
  for (const [label, tw, th, tBgra] of [
    ['21:9', 320, 134, thumb21x9],
    ['32:9', 320, 90, thumb32x9],
  ]) {
    const handlers = new Map();
    const webContents = { mainFrame, send: () => {} };
    const event = { sender: webContents, senderFrame: mainFrame };
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      desktopCapturer: {
        getSources: async ({ thumbnailSize }) => {
          const small = thumbnailSize.width <= 480;
          return [{
            id: 'window:2:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => (small ? { width: tw, height: th } : { width: std.width, height: std.height }),
              toBitmap: () => (small ? tBgra : std.bgra),
              toPNG: () => Buffer.from(label),
            },
          }];
        },
      },
      ocrRunner: { recognizePng: async () => ({ lines: std.lines }), stop: () => {} },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      await ocr.pollOnce();
      const st = handlers.get('covenant-ocr-get')(event);
      assert.equal(st.status, 'ready', `${label} should complete pollOnce`);
      assert.deepEqual(st.bannedCovenants, ['炎', '奥术']);
    } finally {
      ocr.dispose();
    }
  }
});

test('rearmedAfterLeave cleanly replaces Match 1 complete state with Match 2 Solo 10/26 (identical 5 core bans) and merges sub scroll to 26/26', async () => {
  const coreBans = ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚'];
  const match1 = buildStandardScreen(new Set([...coreBans, '奥术', '奇迹']), { header: '单人模拟 规程等级15' });
  const match2Core = buildSolo5v5CoreScreen(new Set(coreBans));
  const match2Sub = buildStandardScreen(new Set(['精准', '调和']), {
    header: '附加盟约',
    subset: SUB_COVENANTS,
  });
  const thumbM1 = downsampleBgra(match1.bgra, match1.width, match1.height, 320, 180);
  const thumbDark = createDarkBgra(320, 180);
  const thumbM2Core = downsampleBgra(match2Core.bgra, match2Core.width, match2Core.height, 320, 180);
  const thumbM2Sub = downsampleBgra(match2Sub.bgra, match2Sub.width, match2Sub.height, 320, 180);

  let scene = 'm1';
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };
  const getState = () => handlers.get('covenant-ocr-get')(event);

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const scr = scene === 'm1' ? match1 : scene === 'm2-core' ? match2Core : match2Sub;
        const tBgra = scene === 'm1' ? thumbM1 : scene === 'dark' ? thumbDark : scene === 'm2-core' ? thumbM2Core : thumbM2Sub;
        const size = small ? thumbnailSize : { width: scr.width, height: scr.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? tBgra : (scene === 'dark' ? createDarkBgra(size.width, size.height) : scr.bgra)),
            toPNG: () => Buffer.from(scene),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async (buf) => {
        const tag = buf.toString('utf8');
        if (tag === 'm1') return { lines: match1.lines };
        if (tag === 'm2-core') return { lines: match2Core.lines };
        return { lines: match2Sub.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  try {
    // 1. Match 1 completes 26/26
    await ocr.pollOnce();
    assert.equal(getState().status, 'ready');
    assert.deepEqual(getState().bannedCovenants, [...coreBans, '奥术', '奇迹']);

    // 2. Back out to lobby for 3 non-gate ticks -> re-arms without clearing visible Match 1 UI prematurely
    scene = 'dark';
    await ocr.pollOnce();
    await ocr.pollOnce();
    await ocr.pollOnce();
    assert.equal(getState().complete, true);

    // 3. Enter Match 2 Solo 10/26 with IDENTICAL 5 core bans (conflictsBefore === 0!) -> silent pre-OCR probe, publishes 10/26 incomplete cleanly!
    published.length = 0;
    scene = 'm2-core';
    await ocr.pollOnce();
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);
    const afterM2Core = getState();
    assert.equal(afterM2Core.status, 'incomplete');
    assert.equal(afterM2Core.complete, false);
    assert.equal(afterM2Core.seenCovenants.length, 10);
    assert.deepEqual(afterM2Core.bannedCovenants, coreBans);

    // 4. Scroll to 16 sub covenants -> completes Match 2 at 26/26 with NEW sub bans!
    scene = 'm2-sub';
    await ocr.pollOnce();
    const afterM2Sub = getState();
    assert.equal(afterM2Sub.status, 'ready');
    assert.equal(afterM2Sub.complete, true);
    assert.equal(afterM2Sub.seenCovenants.length, 26);
    assert.deepEqual(afterM2Sub.bannedCovenants, [...coreBans, '精准', '调和']);
  } finally {
    ocr.dispose();
  }
});

test('manualScan discards stale resolved or rejected OCR results when reset() runs mid-scan', async () => {
  const std = buildStandardScreen(new Set(['炎', '精准']));
  const mainFrame = { url: 'prts://app/' };
  for (const mode of ['resolve', 'reject']) {
    let releaseOcr = null;
    const handlers = new Map();
    const webContents = { mainFrame, send: () => {} };
    const event = { sender: webContents, senderFrame: mainFrame };
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      desktopCapturer: {
        getSources: async () => [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: std.width, height: std.height }),
            toBitmap: () => std.bgra,
            toPNG: () => Buffer.from('manual-mid-reset'),
          },
        }],
      },
      ocrRunner: {
        recognizePng: () => new Promise((resolve, reject) => {
          releaseOcr = () => {
            if (mode === 'resolve') resolve({ lines: std.lines });
            else reject(new Error('late ocr boom'));
          };
        }),
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      const scanPromise = handlers.get('covenant-ocr-window')(event);
      while (!releaseOcr) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      const cleared = handlers.get('covenant-ocr-reset')(event);
      assert.equal(cleared.status, 'idle');

      releaseOcr();
      const returned = await scanPromise;
      assert.equal(returned.status, 'idle');
      assert.deepEqual(returned.seenCovenants, []);
      assert.equal(handlers.get('covenant-ocr-get')(event).status, 'idle');
      assert.deepEqual(handlers.get('covenant-ocr-get')(event).bannedCovenants, []);
    } finally {
      ocr.dispose();
    }
  }
});

test('reset accepts an immediate new window or clipboard scan and a late OCR cannot unlock or replace it', async () => {
  const std = buildStandardScreen(new Set(['炎', '精准']));
  const image = {
    isEmpty: () => false, getSize: () => ({ width: std.width, height: std.height }),
    toBitmap: () => std.bgra, toPNG: () => Buffer.from('synthetic window'),
  };
  for (const mode of ['window', 'clipboard']) {
    const handlers = new Map(), jobs = [], events = [];
    let stops = 0, reads = 0;
    const sender = { mainFrame: { url: 'prts://app/' }, send: (_, s) => events.push(s) };
    const call = name => handlers.get('covenant-ocr-' + name)({ sender, senderFrame: sender.mainFrame });
    const ocr = installCovenantOcr({
      mainWindow: { webContents: sender, isDestroyed: () => false },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      getGameWindowState: () => ({ detected: true, sourceKey: '1/1/50', foreground: true, minimized: false }),
      captureGameFrame: async ({ sourceKey }) => ({ isWindow: true, sourceKey, image, bgra: std.bgra }),
      cancelGameFrame() {}, clipboard: { readImage: () => { reads++; return image; } },
      getActiveUiDir: () => null, globalShortcut: null, warmupMs: 0, autoPollMs: 60_000,
      ocrRunner: {
        recognizePng: () => new Promise(resolve => jobs.push(resolve)),
        // Simulate an already-dispatched result arriving after stop().
        stop: () => { stops++; },
      },
    });
    try {
      const old = call('window');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(jobs.length, 1);
      const cleared = call('reset');
      assert.equal(cleared.status, 'idle');
      const next = call(mode);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(jobs.length, 2);
      assert.equal(stops, 1);
      const current = call('get');
      assert.ok(current.requestSeq > cleared.requestSeq);
      assert.equal(current.status, 'scanning');
      const count = events.length;
      jobs[0]({ lines: [] });
      await old;
      assert.equal(events.length, count);
      assert.equal((await call('clipboard')).id, current.id);
      assert.equal(reads, mode === 'clipboard' ? 1 : 0);
      assert.equal(jobs.length, 2);
      jobs[1]({ lines: std.lines });
      const accepted = await next;
      assert.equal(accepted.id, current.id);
      assert.equal(accepted.status, 'ready');
      assert.deepEqual(accepted.bannedCovenants, ['炎', '精准']);
      call('reset');
      assert.equal(stops, 1, 'idle reset should not kill a warm worker');
    } finally { ocr.dispose(); }
  }
});

test('Solo sub-grid inference handles scrolled sub-only screens & split 2-row cores, and quick-mode 17/18 retries before marking banned', async () => {
  // 1a. Scrolled Solo sub-only screen (coreHits empty, 9 in subRow0 + 6 in subRow1, missing '精准' in subRow0) -> infers all 16 sub covenants!
  const scrolledSub = buildStandardScreen(new Set(['精准', '奇迹']), {
    header: '附加盟约',
    subset: SUB_COVENANTS,
  });
  // Drop '精准' text from subRow0 while leaving its painted grey badge intact
  scrolledSub.lines[1] = scrolledSub.lines[1].filter(w => w.t !== '精准');
  const scrolledRes = evaluateOcrLines(scrolledSub.lines, scrolledSub.bgra, scrolledSub.width, scrolledSub.height);
  assert.equal(scrolledRes.seenCovenants.length, 16);
  assert.deepEqual(scrolledRes.bannedCovenants, ['精准', '奇迹']);

  // 1b. Combined Solo 2-row cores (dx=140) + 15 sub covenants (dx=124, missing '精准' in subRow0) -> split cores excluded from dx/x0, infers 26/26!
  const combinedSoloSubMiss = buildSolo5v5CoreScreen(
    new Set(['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '精准', '奇迹']),
    { omit: ['精准'], includeSubRows: true },
  );
  const combinedSoloRes = evaluateOcrLines(
    combinedSoloSubMiss.lines,
    combinedSoloSubMiss.bgra,
    combinedSoloSubMiss.width,
    combinedSoloSubMiss.height,
  );
  assert.equal(combinedSoloRes.complete, true);
  assert.equal(combinedSoloRes.seenCovenants.length, 26);
  assert.deepEqual(combinedSoloRes.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '精准', '奇迹']);

  // 2. Quick-mode 17/18 with allowPartialQuickComplete: false stays incomplete instead of mis-banning the faded 18th covenant
  const quickPool = [...CORE_COVENANTS.slice(0, 8), ...SUB_COVENANTS.slice(0, 10)];
  const quickBans = new Set(['乌萨斯', '精准']);
  const quickFull = buildStandardScreen(quickBans, { header: '极速模拟 1/3 确认本局信息', subset: quickPool });
  const quickFade17Lines = quickFull.lines.map(words => words.filter(w => w.t !== '炎'));
  const evalStrict17 = evaluateOcrLines(quickFade17Lines, quickFull.bgra, quickFull.width, quickFull.height, { allowPartialQuickComplete: false });
  assert.equal(evalStrict17.complete, false);
  assert.equal(evalStrict17.seenCovenants.length, 17);
  assert.equal(evalStrict17.bannedCovenants.includes('炎'), false);

  // End-to-end pollOnce: Frame 1 reads 17/18 (missing active '炎') -> fastRetry rescues Frame 2 (18/18) -> '炎' stays ACTIVE!
  const thumb = downsampleBgra(quickFull.bgra, quickFull.width, quickFull.height, 320, 180);
  let quickCalls = 0;
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const event = { sender: webContents, senderFrame: mainFrame };
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const size = small ? thumbnailSize : { width: quickFull.width, height: quickFull.height };
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => size,
            toBitmap: () => (small ? thumb : quickFull.bgra),
            toPNG: () => Buffer.from('quick-frame'),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async () => {
        quickCalls++;
        return { lines: quickCalls === 1 ? quickFade17Lines : quickFull.lines };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 15,
  });
  try {
    await ocr.pollOnce();
    assert.equal(quickCalls, 1);
    assert.equal(handlers.get('covenant-ocr-get')(event).complete, false);
    const deadline = Date.now() + 1000;
    while (!handlers.get('covenant-ocr-get')(event).complete && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const finalState = handlers.get('covenant-ocr-get')(event);
    assert.equal(quickCalls, 2);
    assert.equal(finalState.status, 'ready');
    assert.equal(finalState.complete, true);
    assert.equal(finalState.bannedCovenants.includes('炎'), false, 'active 炎 must not be falsely banned on fade-in first frame');
    assert.equal(finalState.bannedCovenants.includes('乌萨斯'), true);
    assert.equal(finalState.bannedCovenants.includes('精准'), true);
  } finally {
    ocr.dispose();
  }
});

test('Main Menu Live2D false-positive gate rejects bright/warm lobbies and silent pollOnce enforces cooldown on animated dark non-covenant screens', async () => {
  // 1. Simulated Arknights Main Lobby (emeraldRatio ~ 0.04, darkRatio ~ 0.35, brightRatio ~ 0.22) MUST be rejected by looksLikeCovenantScreen
  const lobbyW = 320;
  const lobbyH = 180;
  const lobbyBgra = Buffer.alloc(lobbyW * lobbyH * 4, 0);
  for (let y = 0; y < lobbyH; y++) {
    for (let x = 0; x < lobbyW; x++) {
      const off = (y * lobbyW + x) * 4;
      const frac = x / lobbyW;
      if (frac < 0.045) {
        // ~4% cyan/emerald UI highlights
        lobbyBgra[off] = 180; lobbyBgra[off + 1] = 200; lobbyBgra[off + 2] = 40; lobbyBgra[off + 3] = 255;
      } else if (frac < 0.40) {
        // ~35% dark UI panels
        lobbyBgra[off] = 30; lobbyBgra[off + 1] = 28; lobbyBgra[off + 2] = 24; lobbyBgra[off + 3] = 255;
      } else if (frac < 0.63) {
        // ~23% bright lobby art/text (Terminal / Squads / 73 SANITY)
        lobbyBgra[off] = 232; lobbyBgra[off + 1] = 236; lobbyBgra[off + 2] = 240; lobbyBgra[off + 3] = 255;
      } else {
        // Midtone background
        lobbyBgra[off] = 110; lobbyBgra[off + 1] = 112; lobbyBgra[off + 2] = 115; lobbyBgra[off + 3] = 255;
      }
    }
  }
  assert.equal(looksLikeCovenantScreen(lobbyBgra, lobbyW, lobbyH).match, false, 'Main lobby with brightRatio ~ 0.22 and darkRatio ~ 0.35 must be rejected');

  // 2. Warm-tinted screen (warmRatio > 0.10) must also be rejected
  const warmBgra = createDarkBgra(lobbyW, lobbyH);
  for (let y = 0; y < lobbyH; y++) {
    for (let x = 0; x < lobbyW; x++) {
      const off = (y * lobbyW + x) * 4;
      const frac = x / lobbyW;
      if (frac < 0.04) {
        warmBgra[off] = 180; warmBgra[off + 1] = 200; warmBgra[off + 2] = 35;
      } else if (frac < 0.22) {
        warmBgra[off] = 40; warmBgra[off + 1] = 80; warmBgra[off + 2] = 195;
      }
    }
  }
  assert.equal(looksLikeCovenantScreen(warmBgra, lobbyW, lobbyH).match, false, 'Warm-tinted screen must be rejected');

  // 3. Even if a dark non-covenant screen (darkRatio ~ 0.70, brightRatio ~ 0.02, 0 covenants in OCR)
  // passes Stage 1 and animates (changing fingerprint every tick), pollOnce NEVER publishes scanning,
  // enforces 2800ms sourceMissCooldownUntil across changing fingerprints, and does NOT trigger fastRetry!
  const makeAnimatedDarkFrame = (shiftPx) => {
    const buf = createDarkBgra(320, 180);
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 320; x++) {
        const off = (y * 320 + x) * 4;
        if (x >= 20 + shiftPx && x < 36 + shiftPx && y >= 40 && y < 140) {
          // ~2-3% emerald strip shifting every tick (simulated Live2D drift)
          buf[off] = 175; buf[off + 1] = 205; buf[off + 2] = 25;
        } else if (x >= 200 && x < 260 && y >= 40 && y < 140) {
          // Midtone gray area (~22% non-dark, leaving ~75% dark, ~0% bright)
          buf[off] = 100; buf[off + 1] = 100; buf[off + 2] = 100;
        }
      }
    }
    return buf;
  };
  const frameA = makeAnimatedDarkFrame(0);
  const frameB = makeAnimatedDarkFrame(6);
  const frameC = makeAnimatedDarkFrame(12);
  const gateA = looksLikeCovenantScreen(frameA, 320, 180);
  const gateB = looksLikeCovenantScreen(frameB, 320, 180);
  assert.equal(gateA.match, true);
  assert.equal(gateB.match, true);
  assert.notEqual(gateA.fingerprint, gateB.fingerprint);

  let tick = 0;
  let ocrCalls = 0;
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => {
        const small = thumbnailSize.width <= 480;
        const frames = [frameA, frameB, frameC];
        const f = frames[Math.min(tick, frames.length - 1)];
        return [{
          id: 'window:2:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => (small ? { width: 320, height: 180 } : { width: 1920, height: 1080 }),
            toBitmap: () => (small ? f : createDarkBgra(1920, 1080)),
            toPNG: () => Buffer.from(`anim-${tick}`),
          },
        }];
      },
    },
    ocrRunner: {
      recognizePng: async () => {
        ocrCalls++;
        return { lines: [] };
      },
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 15,
    missCooldownMs: 2800,
  });

  try {
    tick = 0;
    await ocr.pollOnce();
    await new Promise(resolve => setTimeout(resolve, 60));
    // First miss ran OCR once, did NOT schedule fastRetry, and NEVER emitted scanning!
    assert.equal(ocrCalls, 1);
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);
    assert.equal(handlers.get('covenant-ocr-get')(event).status, 'idle');

    // Subsequent ticks with DIFFERENT fingerprints within 2800ms cooldown MUST skip OCR completely!
    tick = 1;
    await ocr.pollOnce();
    tick = 2;
    await ocr.pollOnce();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(ocrCalls, 1);
    assert.equal(published.length, 0);

    // Explicit reset clears cooldown so next poll runs cleanly
    handlers.get('covenant-ocr-reset')(event);
    tick = 2;
    await ocr.pollOnce();
    assert.equal(ocrCalls, 2);
    assert.equal(published.filter(s => s.status === 'scanning').length, 0);
  } finally {
    ocr.dispose();
  }
});

// ---- Stage 1 本局禁用干员 Hybrid CV + OCR & Dual-Tab Session Regression Tests ----

function rgbaToBgraBuf(rgba) {
  const out = Buffer.allocUnsafe(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = rgba[i + 2];
    out[i + 1] = rgba[i + 1];
    out[i + 2] = rgba[i];
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

function paintRect(bgra, width, height, x0, y0, w, h, b, g, r) {
  const xs = Math.max(0, Math.floor(x0));
  const xe = Math.min(width, Math.ceil(x0 + w));
  const ys = Math.max(0, Math.floor(y0));
  const ye = Math.min(height, Math.ceil(y0 + h));
  for (let y = ys; y < ye; y++) {
    for (let x = xs; x < xe; x++) {
      const o = (y * width + x) * 4;
      bgra[o] = b;
      bgra[o + 1] = g;
      bgra[o + 2] = r;
      bgra[o + 3] = 255;
    }
  }
}

function stampBondIconOnDisc(bgra, width, height, cx, cy, r, covenantName) {
  const banIndex = require('../electron/operator-ban-index.cjs');
  const covId = banIndex.covenantIdByName[covenantName];
  const stem = covId.replace(/Ship$/, '');
  const png = decodePngRgba(fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'bonds', `${stem}.png`)));
  // Paint dark circular badge backdrop
  paintCircle(bgra, width, height, cx, cy, r * 1.15, 52, 54, 48);
  const span = Math.max(png.width, png.height) * (banIndex.bondScaleMult || 1.32);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height, Math.ceil(cy + r));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const dx = (x - cx) / r;
      const dy = (y - cy) / r;
      if (dx * dx + dy * dy > 0.94 * 0.94) continue;
      const sx = Math.floor(png.width / 2 + (dx * 0.5) * span);
      const sy = Math.floor(png.height / 2 + (dy * 0.5) * span);
      if (sx < 0 || sx >= png.width || sy < 0 || sy >= png.height) continue;
      const a = png.rgba[(sy * png.width + sx) * 4 + 3] / 255;
      if (a <= 0.02) continue;
      const o = (y * width + x) * 4;
      bgra[o] = Math.round(bgra[o] * (1 - a) + 232 * a);
      bgra[o + 1] = Math.round(bgra[o + 1] * (1 - a) + 236 * a);
      bgra[o + 2] = Math.round(bgra[o + 2] * (1 - a) + 235 * a);
    }
  }
}

function paintSyntheticBannedCard(bgra, width, height, cardX, cardY, cardW, cardH, cardSpec) {
  const tier = typeof cardSpec === 'number' ? cardSpec : cardSpec.tier;
  const opName = typeof cardSpec === 'object' ? cardSpec.operatorName : '';
  let avatar = null;
  if (opName) {
    avatar = decodePngRgba(fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'avatars', `头像_${opName}.png`)));
  }
  const xs = Math.max(0, Math.floor(cardX));
  const xe = Math.min(width, Math.ceil(cardX + cardW));
  const ys = Math.max(0, Math.floor(cardY));
  const ye = Math.min(height, Math.ceil(cardY + cardH));
  for (let y = ys; y < ye; y++) {
    const relY = (y - cardY) / cardH;
    const t = Math.min(1, Math.max(0, relY / 0.45));
    const bgR = 214 + (57 - 214) * t;
    const bgG = 210 + (56 - 210) * t;
    const bgB = 208 + (55 - 208) * t;
    for (let x = xs; x < xe; x++) {
      const o = (y * width + x) * 4;
      if (avatar) {
        const ax = Math.min(avatar.width - 1, Math.floor(((x - cardX) / cardW) * avatar.width));
        const ay = Math.min(avatar.height - 1, Math.floor(((y - cardY) / cardH) * avatar.height));
        const ao = (ay * avatar.width + ax) * 4;
        const a = avatar.rgba[ao + 3] / 255;
        bgra[o] = Math.round(avatar.rgba[ao + 2] * a + bgB * (1 - a));
        bgra[o + 1] = Math.round(avatar.rgba[ao + 1] * a + bgG * (1 - a));
        bgra[o + 2] = Math.round(avatar.rgba[ao] * a + bgR * (1 - a));
      } else {
        bgra[o] = Math.round(bgB);
        bgra[o + 1] = Math.round(bgG);
        bgra[o + 2] = Math.round(bgR);
      }
      bgra[o + 3] = 255;
    }
  }
  // Top-right red '×' badge
  paintRect(bgra, width, height, cardX + cardW * 0.74, cardY + cardH * 0.02, cardW * 0.24, cardH * 0.24, 42, 42, 195);
  // Bottom-left tier hexagon (dark core + tier colored border ring)
  const hx = cardX - cardW * 0.03;
  const hy = cardY + cardH * 0.70;
  const hw = cardW * 0.28;
  const hh = cardH * 0.28;
  const tierColors = {
    6: [18, 128, 238],   // Orange (~30 deg)
    5: [25, 195, 235],   // Gold (~48 deg)
    4: [224, 188, 28],   // Cyan-blue (~191 deg)
    3: [148, 212, 28],   // Green (~159 deg)
    2: [226, 226, 226],  // Silver-white (S=0, V=0.89)
    1: [102, 102, 102],  // Dim grey (S=0, V=0.40)
  };
  const [tb, tg, tr] = tierColors[tier] || tierColors[1];
  paintRect(bgra, width, height, hx, hy, hw, hh, tb, tg, tr);
  paintRect(bgra, width, height, hx + hw * 0.22, hy + hh * 0.22, hw * 0.56, hh * 0.56, 22, 22, 22);
}

function buildSyntheticBannedOperatorsScreen(
  sections,
  { width = 1600, height = 900, includeBottomClippedRow = false, includeHeaderOcr = true, includeLeftOcr = false } = {},
) {
  const bgra = createDarkBgra(width, height);
  // Top-right COUNTDOWN cyan anchor + bottom-right 准备就绪 emerald button
  paintRect(bgra, width, height, width * 0.88, height * 0.04, width * 0.075, height * 0.095, 220, 215, 30);
  paintRect(bgra, width, height, width * 0.78, height * 0.86, width * 0.19, height * 0.10, 140, 210, 25);
  // Neutral grey header bar y=[0.16..0.22], x=[0.01..0.69]
  paintRect(bgra, width, height, width * 0.01, height * 0.16, width * 0.68, height * 0.06, 60, 60, 60);

  const cardW = 0.1236 * height;
  const cardH = 0.1289 * height;
  const colPitch = 0.1403 * height;
  const rowPitch = 0.1765 * height;
  const col0X = 0.2427 * height;
  const lines = [];
  if (includeHeaderOcr) {
    lines.push([{ t: '1/3 确认本局信息', x: width * 0.34, y: height * 0.03, w: 220, h: 24 }]);
    lines.push([{ t: '本局禁用干员', x: width * 0.05, y: height * 0.175, w: 180, h: 22 }]);
  }

  let rowCursor = 0;
  for (const sec of sections) {
    const firstRowY = Math.round(height * 0.268 + rowCursor * rowPitch);
    stampBondIconOnDisc(bgra, width, height, col0X - 0.1298 * height, firstRowY + 0.0498 * height, 0.0335 * height, sec.covenant);
    if (includeLeftOcr) {
      lines.push([{ t: sec.covenant, x: col0X - 0.155 * height, y: firstRowY + 0.11 * height, w: sec.covenant.length * 18, h: 18 }]);
    }
    const cards = sec.cards || [];
    for (let i = 0; i < cards.length; i++) {
      const rOff = Math.floor(i / 7);
      const col = i % 7;
      const cy = Math.round(height * 0.268 + (rowCursor + rOff) * rowPitch);
      const cx = Math.round(col0X + col * colPitch);
      paintSyntheticBannedCard(bgra, width, height, cx, cy, cardW, cardH, cards[i]);
    }
    rowCursor += Math.max(1, Math.ceil(cards.length / 7));
  }

  if (includeBottomClippedRow) {
    // 24px scroll-clipped partial row touching bottom edge -> MUST be skipped!
    const clipY = height - 24;
    for (let c = 0; c < 7; c++) {
      paintSyntheticBannedCard(bgra, width, height, Math.round(col0X + c * colPitch), clipY, cardW, cardH, 6);
    }
  }
  return { bgra, width, height, lines };
}

test('operator-ban-index is lazy-loaded only when banned-operator solver runs and deterministic across all 10 core covenants', () => {
  // 1. Fresh require of covenant-ocr.cjs MUST NOT load operator-ban-index.cjs (zero RAM for telemetry!)
  const indexPath = require.resolve('../electron/operator-ban-index.cjs');
  const ocrPath = require.resolve('../electron/covenant-ocr.cjs');
  const savedIndexCache = require.cache[indexPath];
  const savedOcrCache = require.cache[ocrPath];
  delete require.cache[indexPath];
  delete require.cache[ocrPath];
  try {
    const freshOcr = require('../electron/covenant-ocr.cjs');
    assert.equal(Boolean(require.cache[indexPath]), false, 'requiring covenant-ocr.cjs must NOT eagerly load operator-ban-index.cjs');
    const solved = freshOcr.solveSectionBuckets([
      { covenant: '炎', cards: [{ tier: 6 }, { tier: 5 }, { tier: 5 }, { tier: 4 }, { tier: 4 }, { tier: 3 }, { tier: 3 }, { tier: 2 }, { tier: 1 }] },
    ], new Map());
    assert.equal(Boolean(require.cache[indexPath]), true, 'calling solveSectionBuckets lazily loads operator-ban-index.cjs');
    assert.deepEqual(solved.bannedOperators, ['夕', '黍', '老鲤', '余', '仇白', '风絮', '诗怀雅', '截云', '拜松']);
  } finally {
    if (savedIndexCache) require.cache[indexPath] = savedIndexCache;
    if (savedOcrCache) require.cache[ocrPath] = savedOcrCache;
  }

  // 2. Verify ALL 10 core covenants are 100% combinatorially deterministic even WITHOUT [⊞] overview!
  const banIndex = require('../electron/operator-ban-index.cjs');
  const coreSet = new Set(CORE_COVENANTS);
  for (const coreCov of CORE_COVENANTS) {
    const singleCoreOps = banIndex.operators.filter(
      op => op.bonds.includes(coreCov) && op.bonds.filter(b => coreSet.has(b)).length === 1,
    );
    const allCoreOps = banIndex.operators.filter(op => op.bonds.includes(coreCov));
    // Case A: Only single-core operators banned (multi-core survived via active sibling core)
    const resSingle = solveSectionBuckets(
      [{ covenant: coreCov, cards: singleCoreOps.map(op => ({ tier: op.tier })) }],
      new Map(),
    );
    assert.deepEqual(
      resSingle.bannedOperators,
      singleCoreOps.map(op => op.name),
      `${coreCov}: single-core operators must resolve 100% deterministically without [⊞]`,
    );
    // Case B: Full covenant banned (all multi-core siblings also banned)
    const resAll = solveSectionBuckets(
      [{ covenant: coreCov, cards: allCoreOps.map(op => ({ tier: op.tier })) }],
      new Map(),
    );
    assert.deepEqual(
      resAll.bannedOperators,
      allCoreOps.map(op => op.name),
      `${coreCov}: full bucket must resolve 100% deterministically`,
    );
  }

  // 3. Secondary covenant visual template assignment (vec24 CT-L1 + CT-ZNCC) disambiguates 2-op bucket (远见 T6: 逻各斯 vs 妮芙)
  const secScreen = buildSyntheticBannedOperatorsScreen([
    { covenant: '远见', cards: [{ tier: 6, operatorName: '妮芙' }, { tier: 4, operatorName: '寒檀' }, { tier: 2, operatorName: '渡桥' }] },
  ]);
  const secRes = evaluateBannedOperatorsScreen([], secScreen.bgra, secScreen.width, secScreen.height);
  assert.equal(secRes.isBannedOperatorsScreen, true);
  assert.deepEqual(secRes.sectionsSeen, ['远见']);
  assert.deepEqual(secRes.bannedOperators, ['妮芙', '寒檀', '渡桥']);
});

test('evaluateBannedOperatorsScreen skips bottom scroll-clipped rows and routes overview headers back to covenant_overview', () => {
  const synth = buildSyntheticBannedOperatorsScreen(
    [
      { covenant: '炎', cards: [6, 5, 5, 4, 4, 3, 3, 2, 1] },
      { covenant: '萨尔贡', cards: [6, 5, 5, 4, 4, 3, 2, 2, 1] },
    ],
    { includeBottomClippedRow: true, includeHeaderOcr: false },
  );
  const thumb = downsampleBgraBox(synth.bgra, synth.width, synth.height, 320, 180);
  const gate = looksLikeCovenantScreen(thumb, 320, 180);
  assert.equal(gate.match, true);
  assert.equal(gate.mode, 'banned_operators');

  // Pure CV (no OCR lines) recognizes both sections, all 18 cards, and strictly ignores the 24px clipped bottom row!
  const res = evaluateBannedOperatorsScreen([], synth.bgra, synth.width, synth.height);
  assert.equal(res.isBannedOperatorsScreen, true);
  assert.equal(res.cardCount, 18);
  assert.deepEqual(res.sectionsSeen, ['炎', '萨尔贡']);
  assert.deepEqual(res.bannedOperators, [
    '夕', '黍', '老鲤', '余', '仇白', '风絮', '诗怀雅', '截云', '拜松',
    '真言', '佩佩', '鸿雪', '森蚺', '异客', '至简', '泡泡', '莎草', '艾丝黛尔',
  ]);

  // If WinRT OCR reports 核心盟约/附加盟约 without 本局禁用干员 -> route back to covenant_overview!
  const routed = evaluateBannedOperatorsScreen(
    [[{ t: '核心盟约', x: 80, y: 180, w: 80, h: 20 }, { t: '附加盟约', x: 80, y: 450, w: 80, h: 20 }]],
    synth.bgra,
    synth.width,
    synth.height,
  );
  assert.equal(routed.isBannedOperatorsScreen, false);
  assert.equal(routed.routeToOverview, true);
});

test('installCovenantOcr supports [⊞]<->[♟] dual-tab fusion, scroll accumulation, Match 2 rearmedAfterLeave reset, and clipboard/manual banned_operators scan', async () => {
  const m1Overview = buildStandardScreen(new Set(['炎', '萨尔贡', '乌萨斯', '远见']), { header: '1/3 确认本局信息' });
  const m1BanPage1 = buildSyntheticBannedOperatorsScreen([
    { covenant: '炎', cards: [6, 5, 5, 4, 4, 3, 3, 2, 1] },
    { covenant: '萨尔贡', cards: [6, 5, 5, 4, 4, 3, 2, 2, 1] },
  ]);
  const m1BanPage2 = buildSyntheticBannedOperatorsScreen([
    { covenant: '乌萨斯', cards: [6, 5, 4, 4, 3, 3, 2, 1, 1] },
  ]);
  // Reverse-order test screen: [♟] with 远见 T6 (1 card -> ambiguous until [⊞] says 迅捷 active & 奥术 banned => 逻各斯!)
  const revBanPage = buildSyntheticBannedOperatorsScreen([
    { covenant: '远见', cards: [{ tier: 6 }, { tier: 4 }, { tier: 2 }] },
  ]);
  const revOverview = buildStandardScreen(new Set(['远见', '奥术']), { header: '1/3 确认本局信息' });
  const m2Overview = buildStandardScreen(new Set(['卡西米尔', '奇迹']), { header: '1/3 确认本局信息' });

  const screens = {
    m1Overview,
    m1BanPage1,
    m1BanPage2,
    revBanPage,
    revOverview,
    m2Overview,
    dark: { bgra: createDarkBgra(1600, 900), width: 1600, height: 900, lines: [] },
  };
  const thumbs = {};
  for (const [k, s] of Object.entries(screens)) {
    thumbs[k] = downsampleBgraBox(s.bgra, s.width, s.height, 320, 180);
  }

  let currentKey = 'm1Overview';
  let clipboardKey = 'm1BanPage1';
  const published = [];
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: (_ch, payload) => published.push({ ...payload }) };
  const event = { sender: webContents, senderFrame: mainFrame };
  const getState = () => handlers.get('covenant-ocr-get')(event);

  const makeThumbObj = (key, small) => {
    const s = screens[key];
    return {
      isEmpty: () => false,
      getSize: () => (small ? { width: 320, height: 180 } : { width: s.width, height: s.height }),
      toBitmap: () => (small ? thumbs[key] : s.bgra),
      toPNG: () => Buffer.from(key),
    };
  };

  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ thumbnailSize }) => [{
        id: 'window:2:0',
        name: '明日方舟',
        thumbnail: makeThumbObj(currentKey, thumbnailSize.width <= 480),
      }],
    },
    clipboard: { readImage: () => makeThumbObj(clipboardKey, false) },
    globalShortcut: null,
    ocrRunner: {
      recognizePng: async (buf) => ({ lines: screens[buf.toString('utf8')]?.lines || [] }),
      stop: () => {},
    },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });

  try {
    // 1. Match 1 starts on [⊞] -> completes 26/26 with sessionId ocr-session-1
    currentKey = 'm1Overview';
    await ocr.pollOnce();
    const s1 = getState();
    assert.equal(s1.status, 'ready');
    assert.equal(s1.complete, true);
    assert.equal(s1.scanMode, 'covenant_overview');
    assert.equal(s1.sessionId, 'ocr-session-1');
    assert.deepEqual(s1.bannedOperators, []);

    // 2. Player switches to [♟] 本局禁用干员 (even though state.complete && !rearmedAfterLeave!) -> MUST NOT skip!
    currentKey = 'm1BanPage1';
    await ocr.pollOnce();
    const s2 = getState();
    assert.equal(s2.status, 'ready');
    assert.equal(s2.complete, true);
    assert.equal(s2.scanMode, 'banned_operators');
    assert.equal(s2.sessionId, 'ocr-session-1', 'tab switch in same 1/3 keeps sessionId identical');
    assert.notEqual(s2.id, s1.id, 'id bumps when bannedOperators changes');
    assert.deepEqual(s2.bannedSectionsSeen, ['炎', '萨尔贡']);
    assert.equal(s2.bannedOperators.length, 18);
    assert.ok(s2.bannedOperators.includes('夕') && s2.bannedOperators.includes('至简'));
    assert.equal(s2.bannedCovenants.length, 4);

    // 3. Player scrolls [♟] to 乌萨斯 -> accumulates onto same sessionId and bumps id!
    currentKey = 'm1BanPage2';
    await ocr.pollOnce();
    const s3 = getState();
    assert.equal(s3.sessionId, 'ocr-session-1');
    assert.notEqual(s3.id, s2.id);
    assert.deepEqual(s3.bannedSectionsSeen, ['炎', '萨尔贡', '乌萨斯']);
    assert.equal(s3.bannedOperators.length, 27);
    assert.ok(s3.bannedOperators.includes('塔露拉') && s3.bannedOperators.includes('折桠'));

    // 4. Leave 1/3 for 3 ticks (rearmedAfterLeave) -> Match 2 [⊞] wipes Match 1 bannedOperators & increments sessionId!
    currentKey = 'dark';
    await ocr.pollOnce();
    await ocr.pollOnce();
    await ocr.pollOnce();
    currentKey = 'm2Overview';
    await ocr.pollOnce();
    const s4 = getState();
    assert.equal(s4.status, 'ready');
    assert.equal(s4.sessionId, 'ocr-session-2');
    assert.deepEqual(s4.bannedCovenants, ['卡西米尔', '奇迹']);
    assert.deepEqual(s4.bannedOperators, []);
    assert.deepEqual(s4.bannedSectionsSeen, []);

    // 5. Explicit reset clears all session & banned-operator fields cleanly
    const cleared = handlers.get('covenant-ocr-reset')(event);
    assert.equal(cleared.status, 'idle');
    assert.equal(cleared.sessionId, '');
    assert.equal(cleared.scanMode, 'none');
    assert.deepEqual(cleared.bannedOperators, []);
    assert.deepEqual(cleared.bannedOperatorsByCovenant, {});
    assert.deepEqual(cleared.bannedSectionsSeen, []);

    // 6. Reverse flow: scan [♟] FIRST (远见 with 1 T6 card -> ambiguous before [⊞]), THEN switch to [⊞] (奥术 banned, 迅捷 active)
    //    -> keeps SAME sessionId, completes 26/26, and re-solves cached [♟] 远见 T6 deterministically to 逻各斯!
    currentKey = 'revBanPage';
    await ocr.pollOnce();
    const r1 = getState();
    assert.equal(r1.status, 'incomplete');
    assert.equal(r1.scanMode, 'banned_operators');
    assert.equal(r1.sessionId, 'ocr-session-3');
    assert.deepEqual(r1.bannedCovenants, ['远见']);
    assert.deepEqual(r1.bannedSectionsSeen, ['远见']);

    currentKey = 'revOverview';
    await ocr.pollOnce();
    const r2 = getState();
    assert.equal(r2.status, 'ready');
    assert.equal(r2.complete, true);
    assert.equal(r2.sessionId, 'ocr-session-3', 'switching [♟] -> [⊞] preserves sessionId');
    assert.deepEqual(r2.bannedCovenants, ['远见', '奥术']);
    assert.deepEqual(r2.bannedSectionsSeen, ['远见']);
    assert.deepEqual(r2.bannedOperators, ['逻各斯', '寒檀', '渡桥']);

    // 7. Clipboard manual scan on [♟] works standalone after reset() AND keeps/reports all 18 ops!
    handlers.get('covenant-ocr-reset')(event);
    clipboardKey = 'm1BanPage1';
    const clipRes = await handlers.get('covenant-ocr-clipboard')(event);
    assert.equal(clipRes.status, 'incomplete');
    assert.equal(clipRes.source, 'clipboard');
    assert.equal(clipRes.scanMode, 'banned_operators');
    assert.equal(clipRes.sessionId, 'ocr-session-4');
    assert.deepEqual(clipRes.bannedCovenants, ['炎', '萨尔贡']);
    assert.equal(clipRes.bannedOperators.length, 18);
    assert.match(clipRes.stageLabel, /18/);
    assert.match(clipRes.message, /本局禁用干员.*炎、萨尔贡.*18/);
  } finally {
    ocr.dispose();
  }
});

test('lan-sync updateGuideState persists and sanitizes bannedOperators in /api/v1/state payload', async () => {
  const http = require('node:http');
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const fakeMain = {
    isDestroyed: () => false,
    webContents: { mainFrame, send: () => {} },
  };
  const lan = installLanSync({
    mainWindow: fakeMain,
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    product: { id: 'stronghold', name: 'PRTS Stronghold' },
    options: { adbOptions: { env: {}, isFile: async () => false } },
  });
  try {
    const started = await handlers.get('lan-sync-enable')({ sender: fakeMain.webContents, senderFrame: mainFrame }, true);
    assert.equal(started.enabled, true);
    const oversized = Array.from({ length: 180 }, (_, i) => `干员${i}`);
    lan.updateGuideState({
      bannedCovenants: ['炎', '萨尔贡'],
      bannedOperators: ['夕', 42, null, '至简', ...oversized],
    });
    const resJson = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    assert.equal(resJson.ok, true);
    assert.deepEqual(resJson.guide.bannedCovenants, ['炎', '萨尔贡']);
    assert.equal(resJson.guide.bannedOperators.length, 160);
    assert.equal(resJson.guide.bannedOperators[0], '夕');
    assert.equal(resJson.guide.bannedOperators[1], '至简');
  } finally {
    lan.dispose();
  }
});

test('real screenshot regression: a0f1f438 achieves 18/18 exact operator match & Main Menu 1cbe391b is strictly rejected (skips when local attachments absent)', async (t) => {
  const bannedImgPath = 'C:\\Users\\24732\\.t3\\userdata\\attachments\\566c6b5d-f0a6-4c1b-8192-b23e3c5353b2-a0f1f438-07e3-4237-aa64-87bb7b1f4174.png';
  const mainMenuPath = 'C:\\Users\\24732\\.t3\\userdata\\attachments\\566c6b5d-f0a6-4c1b-8192-b23e3c5353b2-1cbe391b-a256-48e9-b17d-f8620ae4a87c.png';
  if (!fs.existsSync(bannedImgPath)) {
    t.skip('Local attachment screenshot a0f1f438 not present in CI environment');
    return;
  }

  const expected18 = [
    '夕', '黍', '老鲤', '余', '仇白', '风絮', '诗怀雅', '截云', '拜松',
    '真言', '佩佩', '鸿雪', '森蚺', '异客', '至简', '泡泡', '莎草', '艾丝黛尔',
  ];
  const decoded = decodePngRgba(fs.readFileSync(bannedImgPath));
  const bgra = rgbaToBgraBuf(decoded.rgba);
  const thumb320 = downsampleBgraBox(bgra, decoded.width, decoded.height, 320, 180);

  // 1. Gate matches banned_operators at both 320x180 and full resolution
  const gate320 = looksLikeCovenantScreen(thumb320, 320, 180);
  assert.equal(gate320.match, true);
  assert.equal(gate320.mode, 'banned_operators');
  const gateFull = looksLikeCovenantScreen(bgra, decoded.width, decoded.height);
  assert.equal(gateFull.match, true);
  assert.equal(gateFull.mode, 'banned_operators');

  // 2. Pure CV AND realistic WinRT OCR (which misses single-char '炎') both yield 18/18 exact operators & skip 29px clipped row 5
  const realisticWinRtLines = [
    [{ t: '1/3', x: 697, y: 35, w: 60, h: 28 }, { t: '确认本局信息', x: 765, y: 35, w: 220, h: 28 }],
    [{ t: '本局禁用干员', x: 97, y: 196, w: 220, h: 32 }],
    [{ t: '萨尔贡', x: 82, y: 831, w: 96, h: 26 }],
  ];
  for (const lines of [[], realisticWinRtLines]) {
    const res = evaluateBannedOperatorsScreen(lines, bgra, decoded.width, decoded.height);
    assert.equal(res.isBannedOperatorsScreen, true);
    assert.equal(res.cardCount, 18);
    assert.deepEqual(res.sectionsSeen, ['炎', '萨尔贡']);
    assert.deepEqual(res.bannedOperators, expected18);
    assert.deepEqual(res.bannedOperatorsByCovenant, {
      炎: expected18.slice(0, 9),
      萨尔贡: expected18.slice(9),
    });
  }

  // 3. 720p downscale, 21:9 pillarbox, and MuMu titlebar variants all yield 18/18 exact match
  const bgra720 = downsampleBgraBox(bgra, decoded.width, decoded.height, 1280, 720);
  assert.deepEqual(evaluateBannedOperatorsScreen([], bgra720, 1280, 720).bannedOperators, expected18);

  const w21 = 1680;
  const h21 = 720;
  const bgra21 = Buffer.alloc(w21 * h21 * 4, 0);
  for (let i = 3; i < bgra21.length; i += 4) bgra21[i] = 255;
  for (let y = 0; y < h21; y++) bgra720.copy(bgra21, (y * w21 + 200) * 4, y * 1280 * 4, (y + 1) * 1280 * 4);
  const vp21 = detectGameViewport(bgra21, w21, h21);
  assert.equal(vp21.gx, 200);
  assert.equal(vp21.gw, 1280);
  assert.equal(vp21.gy, 0);
  assert.ok(vp21.gh >= 714 && vp21.gh <= 720);
  assert.deepEqual(evaluateBannedOperatorsScreen([], bgra21, w21, h21).bannedOperators, expected18);

  const barH = 36;
  const bgraMumu = Buffer.alloc(1280 * (720 + barH) * 4, 0);
  paintRect(bgraMumu, 1280, 720 + barH, 0, 0, 1280, barH, 42, 40, 38);
  bgra720.copy(bgraMumu, barH * 1280 * 4);
  assert.deepEqual(evaluateBannedOperatorsScreen([], bgraMumu, 1280, 720 + barH).bannedOperators, expected18);

  // 4. End-to-end clipboard scan through installCovenantOcr on real a0f1f438
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const senderEvent = { sender: webContents, senderFrame: mainFrame };
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: { getSources: async () => [] },
    clipboard: {
      readImage: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: decoded.width, height: decoded.height }),
        toBitmap: () => bgra,
        toPNG: () => Buffer.from('a0f1f438'),
      }),
    },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: realisticWinRtLines }), stop: () => {} },
    captureSettleMs: 0,
    autoPollMs: 60_000,
    fastRetryMs: 0,
  });
  try {
    const clip = await handlers.get('covenant-ocr-clipboard')(senderEvent);
    assert.equal(clip.status, 'incomplete');
    assert.equal(clip.scanMode, 'banned_operators');
    assert.deepEqual(clip.bannedCovenants, ['炎', '萨尔贡']);
    assert.deepEqual(clip.bannedSectionsSeen, ['炎', '萨尔贡']);
    assert.deepEqual(clip.bannedOperators, expected18);
  } finally {
    ocr.dispose();
  }

  // 5. Main Menu 1cbe391b MUST be strictly rejected!
  if (fs.existsSync(mainMenuPath)) {
    const mm = decodePngRgba(fs.readFileSync(mainMenuPath));
    const mmBgra = rgbaToBgraBuf(mm.rgba);
    const mmThumb = downsampleBgraBox(mmBgra, mm.width, mm.height, 320, Math.max(80, Math.round((320 * mm.height) / mm.width)));
    assert.equal(looksLikeCovenantScreen(mmThumb, 320, Math.max(80, Math.round((320 * mm.height) / mm.width))).match, false);
    assert.equal(evaluateBannedOperatorsScreen([], mmBgra, mm.width, mm.height).isBannedOperatorsScreen, false);
    // Also check cropped left game half of dual-monitor Main Menu screenshot
    const halfW = Math.floor(mm.width / 2);
    const leftHalf = Buffer.alloc(halfW * mm.height * 4);
    for (let y = 0; y < mm.height; y++) {
      mmBgra.copy(leftHalf, y * halfW * 4, y * mm.width * 4, y * mm.width * 4 + halfW * 4);
    }
    const leftThumb = downsampleBgraBox(leftHalf, halfW, mm.height, 320, 180);
    assert.equal(looksLikeCovenantScreen(leftThumb, 320, 180).match, false);
    assert.equal(evaluateBannedOperatorsScreen([], leftHalf, halfW, mm.height).isBannedOperatorsScreen, false);
  }
});

test('shop words cannot replace a verified overview via shortcut, window or clipboard or poison a scroll supplement', async () => {
  const first = buildStandardScreen(new Set(['萨尔贡']), { includeBottomSix: false });
  const last = buildStandardScreen(new Set(['奇迹']), { subset: SUB_COVENANTS.slice(10) });
  const names = ['炎', '坚守', '不屈'];
  const shop = buildStandardScreen(new Set(names), { header: '商店 极速模拟', subset: names });
  const raw = evaluateOcrLines(shop.lines, shop.bgra, shop.width, shop.height);
  assert.deepEqual(new Set(raw.bannedCovenants), new Set(names), 'recognizable text alone is not evidence of the opening page');
  let screen = first, shortcut;
  const events = [], handlers = new Map();
  const senderFrame = { url: 'prts://app/' };
  const sender = { mainFrame: senderFrame, send: (_, value) => events.push(value) };
  const event = { sender, senderFrame };
  const image = { isEmpty: () => false, getSize: () => ({ width: screen.width, height: screen.height }),
    toBitmap: () => screen.bgra, toPNG: () => Buffer.from('page') };
  const ocr = installCovenantOcr({
    mainWindow: { webContents: sender, isDestroyed: () => false },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    clipboard: { readImage: () => image },
    globalShortcut: { register: (_, fn) => { shortcut = fn; return true; }, unregister() {} },
    getGameWindowState: () => ({ detected: true, minimized: false, foreground: true, sourceKey: '1/1/1' }),
    captureGameFrame: async req => ({ image, bgra: screen.bgra, sourceKey: req.sourceKey, isWindow: true }),
    ocrRunner: { recognizePng: async () => ({ lines: screen.lines }), stop() {} },
    autoPollMs: 100000,
  });
  try {
    const scan = await handlers.get('covenant-ocr-window')(event);
    assert.equal(scan.status, 'incomplete');
    assert.equal(scan.pageVerified, true);
    let previous = scan.requestSeq;
    screen = shop;
    for (const entry of ['window', 'clipboard', 'shortcut']) {
      events.length = 0;
      if (entry === 'shortcut') { shortcut(); await new Promise(resolve => setImmediate(resolve)); }
      else await handlers.get('covenant-ocr-' + entry)(event);
      const rejected = events.at(-1);
      assert.equal(rejected.status, 'error');
      assert.match(rejected.message, /本次未修改禁选/);
      assert.equal(rejected.sessionId, scan.sessionId);
      assert.deepEqual(rejected.bannedCovenants, scan.bannedCovenants);
      assert.ok(rejected.requestSeq > previous);
      assert.ok(events.every(e => e.requestSeq === rejected.requestSeq && !e.pageVerified));
      previous = rejected.requestSeq;
    }
    screen = last;
    const done = await handlers.get('covenant-ocr-clipboard')(event);
    assert.equal(done.status, 'ready');
    assert.equal(done.sessionId, scan.sessionId);
    assert.deepEqual(done.bannedCovenants, ['萨尔贡', '奇迹']);
    assert.equal(done.pageVerified, true);
    const reset = handlers.get('covenant-ocr-reset')(event);
    assert.ok(reset.requestSeq > done.requestSeq);
    assert.equal(reset.pageVerified, false);
  } finally { ocr.dispose(); }
});

test('strict OCR backs off idle captures, wakes on input/focus, and invalidates paused work without blocking manual scans', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const std = buildStandardScreen(new Set(['炎']));
  const opening = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const other = createDarkBgra(320, 180);
  const handlers = new Map(), requests = [], events = [];
  const senderFrame = { url: 'prts://app/' };
  const sender = { mainFrame: senderFrame, send: (_, state) => events.push(state) };
  const invoke = (key, flag) => handlers.get('covenant-ocr-' + key)({ sender, senderFrame }, flag);
  let idle = 30, target = false, cancelled = 0, pending;
  const ocr = installCovenantOcr({
    mainWindow: { webContents: sender, isDestroyed: () => false },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    getGameWindowState: () => ({ detected: true, foreground: true, minimized: false, sourceKey: '1/1/50' }),
    getIdleSeconds: () => idle,
    cancelGameFrame: () => { cancelled++; },
    captureGameFrame: async req => {
      requests.push(req);
      const bgra = req.preview ? (target ? opening : other) : std.bgra;
      const image = { getSize: () => req.preview ? { width: 320, height: 180 } : { width: std.width, height: std.height },
        toBitmap: () => bgra, toPNG: () => Buffer.from('game') };
      return { image, bgra, sourceKey: req.sourceKey, isWindow: true };
    },
    ocrRunner: { recognizePng: async () => pending ? pending.promise : { lines: std.lines }, stop() {} },
    warmupMs: 0,
  });
  t.after(() => ocr.dispose());
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const backOff = async () => {
    target = false;
    idle = 30;
    for (let i = 0; i < 15; i++) await ocr.pollOnce();
    assert.equal(ocr.getPollIntervalMs(), 15000);
    target = true;
  };
  await backOff();
  await tick(14999);
  assert.equal(requests.length, 15, 'no WGC wakeup at 5 or 10 seconds');
  await tick(1);
  assert.equal(events.at(-1).status, 'ready');
  assert.equal(ocr.getPollIntervalMs(), 900);
  await backOff();
  idle = 0;
  await tick(900);
  assert.equal(ocr.getPollIntervalMs(), 900);
  assert.equal(requests.at(-1).preview, false);
  await backOff();
  ocr.onGameFocusRegained();
  await tick(0);
  assert.equal(ocr.getPollIntervalMs(), 900);
  assert.equal(requests.at(-1).preview, false);
  await backOff();
  assert.equal((await invoke('window')).status, 'ready');
  assert.equal(requests.at(-1).manual, true);
  assert.equal(ocr.getPollIntervalMs(), 900);

  invoke('reset');
  pending = Promise.withResolvers();
  const oldPoll = ocr.pollOnce();
  await tick(0);
  const beforePause = cancelled;
  invoke('auto', false);
  assert.equal(cancelled, beforePause + 1);
  const count = requests.length;
  ocr.onGameFocusRegained();
  await tick(15000);
  assert.equal(requests.length, count);
  invoke('auto', true);
  const late = pending;
  pending = null;
  const manual = await invoke('window');
  assert.equal(manual.status, 'ready');
  late.resolve({ lines: std.lines });
  await oldPoll;
  assert.equal(events.at(-1).id, manual.id);
  assert.equal(events.at(-1).source, 'manual');
});

test('strict game provider keeps the HUD visible and rejects cross-instance frames', async () => {
  const std = buildStandardScreen(new Set(['炎', '聚合']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const handlers = new Map();
  const senderFrame = { url: 'prts://app/' };
  const sender = { mainFrame: senderFrame, send() {} };
  const event = { sender, senderFrame };
  let sourceKey = '1/1/50', focused = false, fail = false, swap = false, changeAfterOcr = false;
  let desktopReads = 0, hidden = 0, recognized = 0;
  const requests = [];
  const image = (preview) => ({
    isEmpty: () => false,
    getSize: () => preview ? { width: 320, height: 180 } : { width: std.width, height: std.height },
    toBitmap: () => preview ? thumb : std.bgra,
    toPNG: () => Buffer.from('window'),
  });
  const ocr = installCovenantOcr({
    mainWindow: { webContents: sender, isDestroyed: () => false },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    clipboard: { readImage: () => image(false) },
    globalShortcut: null, autoPollMs: 100000,
    getGameWindowState: () => ({ detected: true, minimized: false, foreground: true, prtsFocused: focused,
      sourceKey, occluded: true, prtsOccluded: true }),
    captureGameFrame: async req => {
      requests.push(req);
      if (fail) return null;
      const shot = image(req.preview);
      if (swap && !req.preview) sourceKey += '/replaced';
      return { image: shot, sourceKey: req.sourceKey, bgra: shot.toBitmap(), isWindow: true };
    },
    desktopCapturer: { getSources: async () => { desktopReads++; return []; } },
    setHudTemporarilyHidden: () => { hidden++; },
    setGameOverlayTemporarilyHidden: () => { hidden++; },
    setMainWindowTemporarilyHidden: () => { hidden++; },
    ocrRunner: { recognizePng: async () => {
      recognized++;
      if (changeAfterOcr) sourceKey += '/new';
      return { lines: std.lines };
    }, stop() {} },
  });
  try {
    swap = true;
    await ocr.pollOnce();
    assert.deepEqual(requests.map(r => r.preview), [true, false]);
    assert.equal(recognized, 0, 'reject a replacement between preview and full resolution');
    swap = false;
    await ocr.pollOnce();
    assert.equal(recognized, 1, 'verified game pixels survive external overlays');
    focused = true;
    await ocr.pollOnce();
    assert.equal(requests.length, 4, 'no automatic scan while PRTS is focused');
    assert.equal((await handlers.get('covenant-ocr-window')(event)).status, 'ready');
    assert.equal(requests.at(-1).manual, true);
    changeAfterOcr = true;
    assert.match((await handlers.get('covenant-ocr-window')(event)).message, /窗口已切换/);
    changeAfterOcr = false;
    fail = true;
    assert.match((await handlers.get('covenant-ocr-window')(event)).message, /粘贴截图/);
    const count = requests.length;
    assert.equal((await handlers.get('covenant-ocr-clipboard')(event)).status, 'ready');
    assert.equal(requests.length, count);
    assert.equal(desktopReads + hidden, 0);
  } finally { ocr.dispose(); }
});

test('legacy window probe: Stage 2 OCR miss never enumerates windows; manual scan still can', async () => {
  const std = buildStandardScreen(new Set(['炎', '聚合']));
  const thumb = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  for (const single of [true, false]) {
    const handlers = new Map();
    const mainFrame = { url: 'prts://app/' };
    const webContents = { mainFrame, send: () => {} };
    const captures = [];
    const recognized = [];
    let manual = false;
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      clipboard: { readImage: () => ({ isEmpty: () => true }) },
      globalShortcut: null,
      getGameWindowState: () => ({
        detected: true, minimized: false, foreground: true, occluded: false, prtsFocused: false, prtsOccluded: false,
      }),
      getActiveUiDir: () => null,
      warmupMs: 0,
      getExcludedWindowHandles: () => ['2', '3'],
      getGameDisplayId: () => '10',
      getExcludedDisplayIds: () => [single ? '10' : '20'],
      isSingleDisplay: () => single,
      setHudTemporarilyHidden: () => false,
      setGameOverlayTemporarilyHidden: () => false,
      setMainWindowTemporarilyHidden: () => false,
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          captures.push([types, thumbnailSize.width]);
          if (manual && types[0] === 'screen') return [];
          const small = thumbnailSize.width === 320;
          return [{
            id: types[0] === 'window' ? 'window:77:0' : 'screen:0:0',
            name: '明日方舟', display_id: '10',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => small ? thumbnailSize : { width: std.width, height: std.height },
              toBitmap: () => small ? thumb : std.bgra,
              toPNG: () => Buffer.from(types[0]),
            },
          }];
        },
      },
      ocrRunner: {
        recognizePng: async png => {
          recognized.push(png.toString());
          return { lines: manual ? std.lines : [] };
        },
        stop: () => {},
      },
    });
    try {
      await ocr.pollOnce();
      assert.deepEqual(recognized, ['screen'], 'passed thumbnail gate and ran full-screen OCR');
      assert.deepEqual(captures, [[['screen'], 320], [['screen'], 1920]]);
      manual = true;
      const result = await handlers.get('covenant-ocr-window')({ sender: webContents, senderFrame: mainFrame });
      assert.deepEqual(captures.at(-1), [['window'], 1920]);
      assert.equal(recognized.at(-1), 'window');
      assert.equal(result.status, 'ready');
    } finally {
      ocr.dispose();
    }
  }
});

test('covenant-ocr skips desktopCapturer on idle/minimized game window, eliminates multi-display window fallback unless occluded, and applies adaptive backoff', async () => {
  const handlers = new Map();
  const mainFrame = { url: 'prts://app/' };
  const webContents = { mainFrame, send: () => {} };
  const calls = [];
  const darkScreen = createDarkBgra(320, 180);

  let winState = { detected: false, minimized: false, occluded: false };
  const ocr = installCovenantOcr({
    mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
    desktopCapturer: {
      getSources: async ({ types }) => {
        calls.push(types[0]);
        if (types[0] === 'screen') {
          return [{
            id: 'screen:1:0',
            display_id: '2',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => ({ width: 320, height: 180 }),
              toBitmap: () => darkScreen,
              toPNG: () => Buffer.from('dark'),
            },
          }];
        }
        return [{
          id: 'window:77:0',
          name: '明日方舟',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: 320, height: 180 }),
            toBitmap: () => darkScreen,
            toPNG: () => Buffer.from('win-dark'),
          },
        }];
      },
    },
    clipboard: { readImage: () => ({ isEmpty: () => true }) },
    globalShortcut: null,
    ocrRunner: { recognizePng: async () => ({ lines: [] }), stop: () => {} },
    isSingleDisplay: () => false,
    getGameWindowState: () => winState,
    captureSettleMs: 0,
    autoPollMs: 900,
    fastRetryMs: 0,
  });

  try {
    assert.equal(ocr.getPollIntervalMs(), 900);

    // 1. Game not running (detected: false) -> 0 desktopCapturer calls + 5000ms idle backoff
    await ocr.pollOnce();
    assert.equal(calls.length, 0);
    assert.equal(ocr.getPollIntervalMs(), 5000);

    // 2. Game minimized -> 0 desktopCapturer calls
    winState = { detected: true, minimized: true, occluded: false };
    await ocr.pollOnce();
    assert.equal(calls.length, 0);
    assert.equal(ocr.getPollIntervalMs(), 900);

    // 3. Game visible & unoccluded on non-1/3 screen -> screen capture ONLY, NO types:['window'] fallback!
    winState = { detected: true, minimized: false, occluded: false };
    await ocr.pollOnce();
    await ocr.pollOnce();
    await ocr.pollOnce();
    assert.deepEqual(calls, ['screen', 'screen', 'screen']);
    // After 5 total non-gate misses (1 idle + 1 minimized + 3 dark screens), interval steps up to 2200ms
    assert.equal(ocr.getPollIntervalMs(), 2200);
    // After 15 total non-gate misses, interval steps up to 5000ms deep backoff
    for (let i = 0; i < 10; i++) await ocr.pollOnce();
    assert.equal(ocr.getPollIntervalMs(), 5000);

    // 4. Reset immediately restores fast 900ms poll cadence
    handlers.get('covenant-ocr-reset')({ sender: webContents, senderFrame: mainFrame });
    assert.equal(ocr.getPollIntervalMs(), 900);

    // 5. Game detected AND occluded -> background auto-poll NEVER falls back to heavy Win11 types:['window']!
    calls.length = 0;
    winState = { detected: true, minimized: false, occluded: true };
    await ocr.pollOnce();
    assert.deepEqual(calls, ['screen']);
  } finally {
    ocr.dispose();
  }
});

test('covenant-ocr loads hot-updated operator-ban-index.json and covenant-ocr-config.json with mtimeMs caching and safe fallback', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hot-ocr-'));
  const catalogDir = path.join(tmpDir, 'catalog');
  fs.mkdirSync(catalogDir, { recursive: true });
  const indexPath = path.join(catalogDir, 'operator-ban-index.json');
  const cfgPath = path.join(catalogDir, 'covenant-ocr-config.json');

  try {
    // 1. Compact hot-update { covenants, operators } overrides ban solver & caches by mtimeMs
    fs.writeFileSync(indexPath, JSON.stringify({
      version: 'HOT-V3_2_0',
      covenants: ['炎', '萨尔贡'],
      operators: [
        { name: '热更测试干员A', charId: 'char_9901_hot_a', tier: 6, bonds: ['炎'] },
        { name: '夕', charId: 'char_2015_dusk', tier: 6, bonds: ['炎', '奥术'] },
      ],
    }), 'utf8');

    const hot1 = loadBanIndex(tmpDir);
    assert.equal(hot1.version, 'HOT-V3_2_0');
    assert.equal(hot1.operators.length, 2);
    assert.equal(loadBanIndex(tmpDir), hot1, 'same path + mtimeMs should hit cache');

    const solved = solveSectionBuckets(
      [{ covenant: '炎', cards: [{ tier: 6, vec24: null }, { tier: 6, vec24: null }] }],
      new Map([['炎', -1]]),
      hot1,
    );
    assert.deepEqual(solved.bannedOperators, ['热更测试干员A', '夕']);

    // 2. Updating mtimeMs reloads fresh index
    fs.writeFileSync(indexPath, JSON.stringify({
      version: 'HOT-V3_2_1',
      covenants: ['炎'],
      operators: [
        { name: '热更测试干员B', charId: 'char_9902_hot_b', tier: 6, bonds: ['炎'] },
      ],
    }), 'utf8');
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(indexPath, futureTime, futureTime);
    const hot2 = loadBanIndex(tmpDir);
    assert.equal(hot2.version, 'HOT-V3_2_1');
    assert.deepEqual(hot2.operators.map(o => o.name), ['热更测试干员B']);

    // 3. Corrupt JSON or invalid schema falls back seamlessly to built-in index
    fs.writeFileSync(indexPath, '{corrupt json', 'utf8');
    const futureTime2 = new Date(Date.now() + 10000);
    fs.utimesSync(indexPath, futureTime2, futureTime2);
    const fallback1 = loadBanIndex(tmpDir);
    assert.ok(fallback1.operators.length > 50);

    fs.writeFileSync(indexPath, JSON.stringify({ covenants: [], operators: [] }), 'utf8');
    const futureTime3 = new Date(Date.now() + 15000);
    fs.utimesSync(indexPath, futureTime3, futureTime3);
    const fallback2 = loadBanIndex(tmpDir);
    assert.ok(fallback2.operators.length > 50);

    // 4. Hot-updated covenant-ocr-config.json clamps overrides & falls back on bad JSON
    fs.writeFileSync(cfgPath, JSON.stringify({
      redRatioMin: 0.05,
      znccMin: 0.80,
      screenRedCellsMin: 999, // clamped to 50
      unknownField: 'ignored',
    }), 'utf8');
    const cfg1 = loadOcrConfig(tmpDir);
    assert.equal(cfg1.redRatioMin, 0.05);
    assert.equal(cfg1.znccMin, 0.80);
    assert.equal(cfg1.screenRedCellsMin, 50);
    assert.equal(loadOcrConfig(tmpDir), cfg1, 'same mtimeMs should hit config cache');

    fs.writeFileSync(cfgPath, 'not-json', 'utf8');
    const futureTime4 = new Date(Date.now() + 20000);
    fs.utimesSync(cfgPath, futureTime4, futureTime4);
    assert.deepEqual(loadOcrConfig(tmpDir), DEFAULT_OCR_CV_CONFIG);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Track 2A shell decoupling: hotUpdate.getActiveUiDir, gameOverlay.getTargetWindowInfo/detectorOverrides, battleReports coalescing+catalog-dir, reportStore asyncIo, lanSync guide.extra, and Mouse4 IPC', async () => {
  const { createHotUpdateManager } = require('../electron/hot-update.cjs');
  const { installGameOverlay, normalizeDetectorOverrides } = require('../electron/game-overlay.cjs');
  const { installBattleReports } = require('../electron/battle-reports.cjs');
  const { createReportStore } = require('../electron/report-store.cjs');
  const { sanitizeGuideExtra } = require('../electron/lan-sync.cjs');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-track2a-'));
  try {
    // 1. hotUpdate.getActiveUiDir() returns null on builtin, active slot dist path when hot-update slot active
    const builtinDist = path.join(tmpRoot, 'builtin-dist');
    fs.mkdirSync(builtinDist, { recursive: true });
    fs.writeFileSync(path.join(builtinDist, 'index.html'), '<html>builtin</html>', 'utf8');
    const userDataBuiltin = path.join(tmpRoot, 'ud-builtin');
    const huBuiltin = createHotUpdateManager({
      product: { id: 'stronghold' },
      userDataDir: userDataBuiltin,
      builtinDistDir: builtinDist,
      nativeVersion: '3.1.2',
      publicKeyPem: 'unused',
      relaunchApp: () => {},
      openExternal: () => {},
    });
    assert.equal(huBuiltin.getActiveUiDir(), null);
    huBuiltin.dispose();

    const userDataHot = path.join(tmpRoot, 'ud-hot');
    const slotDist = path.join(userDataHot, 'hot-update', 'slots', 'ui-3.1.3');
    fs.mkdirSync(slotDist, { recursive: true });
    fs.writeFileSync(path.join(slotDist, 'index.html'), '<html>hot</html>', 'utf8');
    fs.writeFileSync(path.join(slotDist, 'product.json'), JSON.stringify({ id: 'stronghold' }), 'utf8');
    fs.writeFileSync(
      path.join(userDataHot, 'hot-update', 'state.json'),
      JSON.stringify({ activeUi: { slotDir: 'ui-3.1.3', nativeVersion: '3.1.2', version: '3.1.3', status: 'stable', failures: 0 } }),
      'utf8',
    );
    const huHot = createHotUpdateManager({
      product: { id: 'stronghold' },
      userDataDir: userDataHot,
      builtinDistDir: builtinDist,
      nativeVersion: '3.1.2',
      publicKeyPem: 'unused',
      relaunchApp: () => {},
      openExternal: () => {},
    });
    assert.equal(huHot.getActiveUiDir(), slotDist);
    huHot.dispose();

    // 2. gameOverlay.getTargetWindowInfo() & sanitized detectorOverrides
    assert.deepEqual(normalizeDetectorOverrides({ minAnchorsRequired: 9, hideConfirmTicks: 0 }), {
      minAnchorsRequired: 4,
      hideConfirmTicks: 1,
    });
    const watcherCalls = [];
    let emitViewport = null;
    const go = installGameOverlay({
      app: { getPath: () => path.join(tmpRoot, 'go-ud'), on: () => {}, removeListener: () => {} },
      mainWindow: { isDestroyed: () => false, webContents: { mainFrame: { url: 'prts://app/' }, send: () => {} } },
      ipcMain: { handle: () => {}, removeHandler: () => {} },
      globalShortcut: null,
      screenApi: { screenToDipRect: (_w, r) => r, on: () => {}, removeListener: () => {} },
      safeGpu: false,
      createViewportWatcher: ({ onUpdate }) => {
        emitViewport = onUpdate;
        return {
          setShopCheckConfig: (cfg) => { watcherCalls.push(cfg); return { changed: true, seq: watcherCalls.length }; },
          stop: () => {},
        };
      },
      prefsPersistDebounceMs: 250,
    });
    try {
      assert.equal(go.getTargetWindowInfo(), null, 'null before first watcher sample');
      emitViewport({ client: 'none', x: 0, y: 0, width: 0, height: 0, hwnd: 0, minimized: false });
      assert.deepEqual(go.getTargetWindowInfo(), { detected: false, client: 'none', occluded: false, minimized: false });
      emitViewport({ client: 'none', x: 0, y: 0, width: 0, height: 0, hwnd: 12345, minimized: true });
      assert.deepEqual(go.getTargetWindowInfo(), { detected: true, client: 'none', hwnd: 12345, occluded: false, minimized: true });
      emitViewport({ client: 'pc', x: 100, y: 50, width: 1920, height: 1080, hwnd: 54321, occluded: true, minimized: false });
      assert.deepEqual(go.getTargetWindowInfo(), {
        detected: true,
        client: 'pc',
        hwnd: 54321,
        foreground: false,
        prtsFocused: false,
        occluded: true,
        prtsOccluded: false,
        minimized: false,
        clientBounds: { x: 100, y: 50, width: 1920, height: 1080 },
      });
      go.updatePrefs({ detectorOverrides: { minAnchorsRequired: 4, hideConfirmTicks: 3 } });
      assert.deepEqual(watcherCalls.at(-1).detectorOverrides, { minAnchorsRequired: 4, hideConfirmTicks: 3 });
    } finally {
      go.dispose();
    }

    // 3. battleReports passes --catalog-dir + PRTS_CATALOG_DIR and coalesces pure telemetry-only updates
    const hotCatalogDir = path.join(slotDist, 'catalog');
    fs.mkdirSync(hotCatalogDir, { recursive: true });
    fs.writeFileSync(path.join(hotCatalogDir, 'stronghold_catalog.json'), '{"version":"HOT"}', 'utf8');

    const { PassThrough } = require('node:stream');
    const spawned = [];
    const fakeWorker = new EventEmitter();
    fakeWorker.stdin = Object.assign(new EventEmitter(), { destroy: () => {} });
    fakeWorker.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    fakeWorker.stderr = new PassThrough();
    fakeWorker.kill = () => {};

    const publishedReports = [];
    const brHandlers = new Map();
    const br = installBattleReports({
      app: { isPackaged: false, getAppPath: () => path.join(__dirname, '..'), getPath: () => tmpRoot },
      mainWindow: {
        isDestroyed: () => false,
        on: () => {},
        removeListener: () => {},
        webContents: { mainFrame: { url: 'prts://app/' }, send: () => {}, on: () => {}, getURL: () => 'prts://app/' },
      },
      ipcMain: { handle: (ch, fn) => brHandlers.set(ch, fn), removeHandler: ch => brHandlers.delete(ch) },
      product: { id: 'stronghold', desktop: { workerExe: 'PRTS-Worker.exe' } },
      getActiveUiDir: () => slotDist,
      telemetryCoalesceMs: 120,
      hasNpcapFn: () => true,
      spawnFn: (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        return fakeWorker;
      },
      onPublish: (st) => {
        if (st.report) publishedReports.push(st.report);
      },
    });
    try {
      br.start();
      assert.equal(spawned.length, 1);
      const catFlagIdx = spawned[0].args.indexOf('--catalog-dir');
      assert.ok(catFlagIdx >= 0);
      assert.equal(spawned[0].args[catFlagIdx + 1], hotCatalogDir);
      assert.equal(spawned[0].opts.env.PRTS_CATALOG_DIR, hotCatalogDir);

      const mkRep = (round, dmg, shopId = 'opA') => ({
        capture: { match: 1, round, phase: 'combat' },
        rounds: { [round]: { phase: 'combat' } },
        battle_config: { banned_bonds: ['yanShip'], banned_operators: ['夕'] },
        lineups: { 1: { shop_level: 3, shop_goods: [{ slot: 0, id: shopId, bought: false }] } },
        telemetry: { tick: dmg, operators: [{ name: '夕', dmg }] },
      });

      // Report 1 publishes immediately (0ms)
      fakeWorker.stdout.emit('data', `${JSON.stringify({ kind: 'report', report: mkRep(1, 100) })}\n`);
      assert.equal(publishedReports.length, 1);

      // Pure telemetry-only ticks within 120ms window are coalesced (not pushed immediately)
      fakeWorker.stdout.emit('data', `${JSON.stringify({ kind: 'report', report: mkRep(1, 200) })}\n`);
      fakeWorker.stdout.emit('data', `${JSON.stringify({ kind: 'report', report: mkRep(1, 300) })}\n`);
      assert.equal(publishedReports.length, 1);

      // Shop goods change bypasses coalescing immediately at 0ms!
      fakeWorker.stdout.emit('data', `${JSON.stringify({ kind: 'report', report: mkRep(1, 350, 'opB') })}\n`);
      assert.equal(publishedReports.length, 2);
      assert.equal(publishedReports[1].telemetry.tick, 350);

      // Another pure telemetry tick flushes after telemetryCoalesceMs
      fakeWorker.stdout.emit('data', `${JSON.stringify({ kind: 'report', report: mkRep(1, 450, 'opB') })}\n`);
      assert.equal(publishedReports.length, 2);
      await new Promise(resolve => setTimeout(resolve, 180));
      assert.equal(publishedReports.length, 3);
      assert.equal(publishedReports[2].telemetry.tick, 450);
    } finally {
      br.dispose();
    }

    // 4. Async saves acknowledge the disk commit before publishing the cached snapshot.
    const rsUserData = path.join(tmpRoot, 'rs-ud');
    const rsDefaultDir = path.join(tmpRoot, 'rs-reports');
    const store = createReportStore({ userDataDir: rsUserData, defaultDir: rsDefaultDir, maxReports: 3, asyncIo: true });
    await store.warmCacheAsync();
    for (let i = 1; i <= 4; i++) {
      const saved = await store.saveRecord({
        label: `Async #${i}`,
        seenAt: 1700000000000 + i * 1000,
        report: { match: i, rounds: [{ round: i }] },
      });
      assert.equal(saved.ok, true);
    }
    // The committed cache has the newest 3 records
    assert.deepEqual(store.loadRecords().records.map(r => r.report.match), [4, 3, 2]);
    // Flush async queue and verify disk state matches exactly
    await store.flush();
    const verifyStore = createReportStore({ userDataDir: rsUserData, defaultDir: rsDefaultDir, maxReports: 3 });
    assert.deepEqual(verifyStore.loadRecords().records.map(r => r.report.match), [4, 3, 2]);
    // Async delete removes from cache and disk
    await store.removeRecord(verifyStore.loadRecords().records[0].storageId);
    assert.deepEqual(store.loadRecords().records.map(r => r.report.match), [3, 2]);
    await store.flush();
    assert.deepEqual(createReportStore({ userDataDir: rsUserData, defaultDir: rsDefaultDir, maxReports: 3 }).loadRecords().records.map(r => r.report.match), [3, 2]);

    // 5. lanSync guide.extra sanitization (<= 16 KB accepted, > 16 KB rejected, non-plain rejected)
    assert.equal(sanitizeGuideExtra(['not', 'plain']).ok, false);
    assert.equal(sanitizeGuideExtra({ big: 'x'.repeat(17 * 1024) }).ok, false);
    const cleanExtra = sanitizeGuideExtra({ season: 'V3.2', note: 'ok', nested: { a: 1 } });
    assert.equal(cleanExtra.ok, true);
    assert.deepEqual(cleanExtra.value, { season: 'V3.2', note: 'ok', nested: { a: 1 } });

    const lanHandlers = new Map();
    const lanFrame = { url: 'prts://app/' };
    const lanWebContents = { mainFrame: lanFrame, send: () => {} };
    const lan = installLanSync({
      mainWindow: { webContents: lanWebContents, isDestroyed: () => false },
      ipcMain: { handle: (ch, fn) => lanHandlers.set(ch, fn), removeHandler: ch => lanHandlers.delete(ch) },
      product: { id: 'stronghold', name: 'PRTS' },
    });
    try {
      const started = await lanHandlers.get('lan-sync-enable')({ sender: lanWebContents, senderFrame: lanFrame }, true);
      lan.updateGuideState({ extra: { layoutVersion: 2, badges: ['A'] } });
      // Oversized extra must be ignored without wiping existing valid extra
      lan.updateGuideState({ extra: { huge: 'z'.repeat(20 * 1024) } });
      const res = await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`);
      const json = await res.json();
      assert.deepEqual(json.guide.extra, { layoutVersion: 2, badges: ['A'] });
      // Explicit null clears extra
      lan.updateGuideState({ extra: null });
      const res2 = await fetch(`http://127.0.0.1:${started.port}/api/v1/state?pin=${started.pin}`);
      const json2 = await res2.json();
      assert.equal(json2.guide.extra, undefined);
    } finally {
      lan.dispose();
    }

    // 6. Native Mouse4 back IPC bridge present in main.cjs and preload.cjs
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.cjs'), 'utf8');
    assert.match(mainSrc, /app-command[\s\S]*browser-backward[\s\S]*app-navigate-back/);
    assert.match(preloadSrc, /onNavigateBack[\s\S]*app-navigate-back/);
    // Only the watcher supplies production OCR frames, including manual scans.
    assert.match(mainSrc, /captureGameFrame: request => gameOverlay\?\.captureGameFrame/);
    assert.doesNotMatch(mainSrc, /desktopCapturer|getExcludedDisplayIds:|getGameDisplayId:|setHudTemporarilyHidden:|setMainWindowTemporarilyHidden:/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('covenant-ocr falls back to window when game display is excluded on dual-monitor and suppresses redundant post-manual auto-scan until frame changes', async () => {
  const std = buildStandardScreen(new Set(['炎', '聚合']));
  const thumbA = downsampleBgra(std.bgra, std.width, std.height, 320, 180);
  const thumbB = Buffer.from(thumbA);
  // Distinct pixel block inside sampled main grid to simulate scroll / frame change
  paintCircle(thumbB, 320, 180, 110, 96, 12, 165, 220, 28);

  // Part A: Dual-monitor where gameDisplayId is excluded (e.g. mainWindow on same monitor as game)
  // and winInfo.occluded === false MUST still fall back to window capture and auto-detect!
  {
    const handlers = new Map();
    const sent = [];
    const mainFrame = { url: 'prts://app/' };
    const webContents = { mainFrame, send: (ch, payload) => sent.push({ ch, payload }) };
    const calls = [];
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      isSingleDisplay: () => false,
      getExcludedDisplayIds: () => ['10'],
      getGameDisplayId: () => '10',
      getGameWindowState: () => ({ detected: true, minimized: false, occluded: false }),
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          calls.push(types[0]);
          const small = thumbnailSize.width <= 480;
          if (types[0] === 'screen') {
            return [
              {
                id: 'screen:0:0',
                display_id: '10',
                thumbnail: {
                  isEmpty: () => false,
                  getSize: () => (small ? thumbnailSize : { width: std.width, height: std.height }),
                  toBitmap: () => (small ? thumbA : std.bgra),
                  toPNG: () => Buffer.from('game-screen'),
                },
              },
              {
                id: 'screen:1:0',
                display_id: '20',
                thumbnail: {
                  isEmpty: () => false,
                  getSize: () => ({ width: 320, height: 180 }),
                  toBitmap: () => createDarkBgra(320, 180),
                  toPNG: () => Buffer.from('other-screen'),
                },
              },
            ];
          }
          return [{
            id: 'window:77:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => (small ? thumbnailSize : { width: std.width, height: std.height }),
              toBitmap: () => (small ? thumbA : std.bgra),
              toPNG: () => Buffer.from('game-window'),
            },
          }];
        },
      },
      ocrRunner: {
        recognizePng: async () => ({ lines: std.lines }),
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      await ocr.pollOnce();
      assert.equal(calls.includes('window'), false, 'background auto-poll must NOT enumerate all Win11 windows when game is foreground & unoccluded on same display');
      assert.ok(calls.includes('screen'), 'should scan foreground unoccluded game display directly via fast screen capture');
      const finalState = sent.filter(e => e.ch === 'covenant-ocr-state').at(-1)?.payload;
      assert.equal(finalState?.status, 'ready');
      assert.equal(finalState?.source, 'auto');
      assert.deepEqual(finalState?.bannedCovenants, ['炎', '聚合']);
    } finally {
      ocr.dispose();
    }
  }

  // Part B: Manual window scan (incomplete 20/26) does NOT trigger a redundant auto-supplement scan
  // on the unchanged screen, and DOES immediately auto-supplement once the frame changes (scrolls)
  {
    const partialLines = std.lines.map(words => words.filter(w => !['精准', '奥术', '远见', '奇迹', '聚合', '不屈'].includes(w.t)));
    let useScrolledFrame = false;
    let ocrCalls = 0;
    const handlers = new Map();
    const sent = [];
    const mainFrame = { url: 'prts://app/' };
    const webContents = { mainFrame, send: (ch, payload) => sent.push({ ch, payload }) };
    const event = { sender: webContents, senderFrame: mainFrame };
    const ocr = installCovenantOcr({
      mainWindow: { webContents, isDestroyed: () => false, getMediaSourceId: () => 'window:1:0' },
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: ch => handlers.delete(ch) },
      isSingleDisplay: () => false,
      getExcludedDisplayIds: () => ['20'],
      getGameDisplayId: () => '10',
      getGameWindowState: () => ({ detected: true, minimized: false, occluded: false }),
      desktopCapturer: {
        getSources: async ({ types, thumbnailSize }) => {
          const small = thumbnailSize.width <= 480;
          if (types[0] === 'screen') {
            return [{
              id: 'screen:0:0',
              display_id: '10',
              thumbnail: {
                isEmpty: () => false,
                getSize: () => (small ? thumbnailSize : { width: std.width, height: std.height }),
                toBitmap: () => (small ? (useScrolledFrame ? thumbB : thumbA) : std.bgra),
                toPNG: () => Buffer.from(useScrolledFrame ? 'scrolled' : 'initial'),
              },
            }];
          }
          return [{
            id: 'window:77:0',
            name: '明日方舟',
            thumbnail: {
              isEmpty: () => false,
              getSize: () => ({ width: std.width, height: std.height }),
              toBitmap: () => std.bgra,
              toPNG: () => Buffer.from('manual-win'),
            },
          }];
        },
      },
      ocrRunner: {
        recognizePng: async () => {
          ocrCalls++;
          return { lines: useScrolledFrame ? std.lines : partialLines };
        },
        stop: () => {},
      },
      captureSettleMs: 0,
      autoPollMs: 60_000,
      fastRetryMs: 0,
    });
    try {
      // 1. User clicks manual scan -> gets 20/26 incomplete
      const manualRes = await handlers.get('covenant-ocr-window')(event);
      assert.equal(manualRes.status, 'incomplete');
      assert.equal(manualRes.seenCovenants.length, 20);
      assert.equal(ocrCalls, 1);

      // 2. Next two auto-polls on the EXACT same un-scrolled screen -> 0 extra OCR calls & 0 auto scanning flashes!
      const sentBeforePoll = sent.length;
      await ocr.pollOnce();
      await ocr.pollOnce();
      assert.equal(ocrCalls, 1, 'unchanged screen after manual scan must not trigger redundant OCR');
      assert.equal(sent.length, sentBeforePoll, 'must not flash 自动补扫中 on unchanged screen');

      // 3. User scrolls down (frame fingerprint changes) -> auto-poll immediately supplements to 26/26 complete!
      useScrolledFrame = true;
      await ocr.pollOnce();
      assert.equal(ocrCalls, 2);
      const afterScroll = sent.filter(e => e.ch === 'covenant-ocr-state').at(-1)?.payload;
      assert.equal(afterScroll?.status, 'ready');
      assert.equal(afterScroll?.source, 'auto');
      assert.equal(afterScroll?.seenCovenants?.length, 26);
    } finally {
      ocr.dispose();
    }
  }
});
