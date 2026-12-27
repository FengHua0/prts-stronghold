// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { META_COMPS } from '../data/strongholdData';
import enemyPortraitsJson from '../desktop/enemyPortraits.json';
import { MOBILE_SESSION_KEY } from './mobileSession';
import { readBestNativeLiveRound } from './RoundSync';

// Register a minimal loader hook so .webp/.css/asset imports resolve cleanly in Node tsx tests.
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

import type { MobileCaptureState } from './MobileCapturePanel';

const {
  MobileEnemyIcon,
  MobileNextWavesPanel,
  MobileSeatCards,
  buildMobileAutoSyncKey,
  clampBondCount,
  formatMobileBondLabel,
  formatMobileBondTitle,
  resolveEnemyPortraitIndex,
  resolveMobileLeakEnemies,
  resolveMobileWaves,
  describeMobileWaveCoverage,
  mobileWaveFocusKey,
  listenForWaveExpand,
  readMobileCapturePoll,
  shouldEmitMobileAutoSync,
  visibleMobileBonds,
} = await import('./MobileCapturePanel');
const { computeMobilePrepReadyState } = await import('../desktop/hudTelemetryViewModel');
const { MobileSecondScreen } = await import('./MobileSecondScreen');
const { default: TelemetryMobileApp } = await import('./TelemetryMobileApp');
const { default: MobileApp } = await import('./MobileApp');
const { MobileGuide } = await import('./MobileGuide');
const { syncManualReportOverlayStrip } = await import('./MatchReport');

function buildTestCaptureState(): MobileCaptureState {
  return {
    running: true,
    status: 'running' as const,
    message: '已连接',
    packets: 120,
    messages: 42,
    matchSerial: 1,
    round: 8,
    phase: 'battle',
    selfSeat: 1,
    selfHp: 22,
    bossHp: 180000,
    bossTotalDamage: 520000,
    bansConfirmed: true,
    bannedCovenants: ['炎'],
    forecastRound: 9,
    forecastEnemies: [
      { id: 'enemy_1006_shield_2', name: '重装防御组长', count: 4 },
      { id: 'enemy_1010_demon_3', name: '恶魔精锐', count: 2 },
    ],
    forecastText: '重装防御组长×4',
    nextTwoWaves: [
      {
        round: 9,
        enemies: [
          { id: 'enemy_1006_shield_2', name: '重装防御组长', count: 4 },
          { id: 'enemy_1010_demon_3', name: '恶魔精锐', count: 2 },
        ],
      },
      {
        round: 14,
        enemies: [
          { id: 'boss_8', name: '蒸汽骑士·改', count: 1 },
        ],
      },
    ],
    allWaves: [
      { round: 8, enemies: [{ id: 'enemy_1008_ghost', name: '幽灵', count: 6 }] },
      {
        round: 9,
        enemies: [
          { id: 'enemy_1006_shield_2', name: '重装防御组长', count: 4 },
          { id: 'enemy_1010_demon_3', name: '恶魔精锐', count: 2 },
        ],
      },
      { round: 14, enemies: [{ id: 'boss_8', name: '蒸汽骑士·改', count: 1 }] },
    ],
    seats: [
      {
        seat: 1,
        name: '测试我方',
        isSelf: true,
        hp: 22,
        shopLevel: 5,
        leaked: 2,
        assisted: 3,
        covered: 1,
        escaped: 1,
        bonds: [
          { name: '奥术', count: 1500, threshold: 2, active: true },
          { name: '精准', count: 245, threshold: 2, active: true },
          { name: '乌萨斯', count: 100, threshold: 3, active: true },
          { name: '炎', count: 6, threshold: 2, active: true },
          { name: '迅捷', count: 4, threshold: 2, active: true },
          { name: '灵巧', count: 2, threshold: 2, active: true },
        ],
      },
      {
        seat: 2,
        name: '队友二',
        isSelf: false,
        hp: 18,
        shopLevel: 4,
        leaked: 0,
        assisted: 4,
        covered: 0,
        escaped: 0,
        bonds: [{ name: '维多利亚', count: 3, threshold: 3, active: true }],
      },
    ],
    rounds: [
      {
        round: 7,
        totalLeaks: 1,
        totalAssisted: 1,
        totalEscaped: 0,
        seats: [
          { seat: 1, leaked: 1, assisted: 0, covered: 1, escaped: 0 },
          { seat: 2, leaked: 0, assisted: 1, covered: 0, escaped: 0 },
        ],
        enemies: [{ id: 'enemy_1008_ghost_2', name: '幽灵组长', count: 1 }],
      },
      {
        round: 8,
        totalLeaks: 2,
        totalAssisted: 1,
        totalEscaped: 1,
        seats: [
          { seat: 1, leaked: 2, assisted: 0, covered: 1, escaped: 1 },
          { seat: 2, leaked: 0, assisted: 1, covered: 0, escaped: 0 },
        ],
        enemies: [
          { id: 'enemy_1006_shield_2', name: '重装防御组长', count: 2 },
          { id: 'enemy_1010_demon_3', name: '恶魔精锐', count: 1 },
        ],
      },
    ],
    boss: {
      enemyId: 'boss_8',
      name: '蒸汽骑士·改',
      hp: 180000,
      maxHp: 700000,
      hpPct: 26,
      teamDamage: 520000,
      teamDps: 13000,
      elapsedSec: 40,
      players: [
        { rank: 1, seat: 1, name: '测试我方', isSelf: true, damage: 320000, dps: 8000, sharePct: 61.5 },
        { rank: 2, seat: 2, name: '队友二', isSelf: false, damage: 200000, dps: 5000, sharePct: 38.5 },
      ],
    },
    leak: {
      round: 8,
      totalLeaks: 2,
      assistKills: 1,
      uncoveredLeaks: 1,
      cumLeaks: 3,
      cumAssisted: 2,
      cumEscaped: 1,
      summary: '总漏 2 · 兜 1 · 逃 1',
      enemies: [
        { id: 'enemy_1006_shield_2', name: '重装防御组长', count: 2 },
        { id: 'enemy_1010_demon_3', name: '恶魔精锐', count: 1 },
      ],
    },
    updatedAt: Date.now(),
  };
}

function withMockBrowser<T>(capture: unknown, sessionJson: string | null, fn: () => T): T {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  (globalThis as Record<string, unknown>).window = {
    location: { search: '' },
    PRTSCapture: capture
      ? {
          getState: () => JSON.stringify(capture),
          isRunning: () => true,
          start: () => {},
          stop: () => {},
          reset: () => {},
        }
      : undefined,
  };
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => (key === MOBILE_SESSION_KEY ? sessionJson : null),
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

test('resolveEnemyPortraitIndex supports exact hits, boss_1..17 mapping, and _2/_3 suffix fallback', () => {
  const indexOf = (id: string) => enemyPortraitsJson.ids.indexOf(id);

  // Exact match (including native _2 / _3 entries in atlas)
  assert.equal(resolveEnemyPortraitIndex('enemy_1006_shield'), indexOf('enemy_1006_shield'));
  assert.equal(resolveEnemyPortraitIndex('enemy_1006_shield_2'), indexOf('enemy_1006_shield_2'));
  assert.equal(resolveEnemyPortraitIndex('enemy_1005_yokai_3'), indexOf('enemy_1005_yokai_3'));

  // boss_1 .. boss_17 mapping
  assert.equal(resolveEnemyPortraitIndex('boss_1'), indexOf('enemy_9013_acstmk'));
  assert.equal(resolveEnemyPortraitIndex('boss_8'), indexOf('enemy_9013_acstmk_2'));
  assert.equal(resolveEnemyPortraitIndex('boss_17'), indexOf('enemy_2124_dyjsfg'));
  assert.equal(resolveEnemyPortraitIndex(' boss_4 '), indexOf('enemy_1521_dslily'));

  // _2 and _3 suffix fallback when variant is absent from enemyPortraits.json
  assert.equal(resolveEnemyPortraitIndex('enemy_1008_ghost_2'), indexOf('enemy_1008_ghost'));
  assert.equal(resolveEnemyPortraitIndex('enemy_1008_ghost_3'), indexOf('enemy_1008_ghost'));
  assert.equal(resolveEnemyPortraitIndex('enemy_1010_demon_3'), indexOf('enemy_1010_demon'));

  // Invalid / unknown IDs safely resolve to undefined
  assert.equal(resolveEnemyPortraitIndex(undefined), undefined);
  assert.equal(resolveEnemyPortraitIndex(''), undefined);
  assert.equal(resolveEnemyPortraitIndex('boss_0'), undefined);
  assert.equal(resolveEnemyPortraitIndex('boss_18'), undefined);
  assert.equal(resolveEnemyPortraitIndex('boss_1abc'), undefined);
  assert.equal(resolveEnemyPortraitIndex('enemy_unknown_999'), undefined);

  // MobileEnemyIcon renders span for boss_8 and _3 fallback, and omits unknown IDs
  const iconHtml = renderToStaticMarkup(createElement(MobileEnemyIcon, { id: 'boss_8', size: 15, className: 'mlite-enemy-icon' }));
  assert.match(iconHtml, /class="mlite-enemy-icon"/);
  assert.match(iconHtml, /width:15px/);
  assert.match(iconHtml, /background-position:/);
  assert.equal(renderToStaticMarkup(createElement(MobileEnemyIcon, { id: 'enemy_unknown_999' })), '');
});

test('安卓席位卡按最后一条盟约快照和显式人数显示，不复活已撤下的标签', () => {
  const base = { name: '叙拉古', count: 6, active: true, threshold: 3 };
  const current = visibleMobileBonds([base, { ...base, op_count: 3 }]);
  assert.equal(current.shown.length, 1);
  assert.equal(formatMobileBondLabel(current.shown[0]), '叙拉古3');
  assert.equal(formatMobileBondTitle({ ...base, opCount: 0, stacks: 6 }), '叙拉古 共6层');
  assert.equal(visibleMobileBonds([base, { ...base, active: false, opCount: 1 }]).all.length, 0);
});

test('clampBondCount, visibleMobileBonds and resolveMobileLeakEnemies handle 999 stacks, +N overflow and round fallback', () => {
  assert.equal(clampBondCount(1500), 999);
  assert.equal(clampBondCount(-5), 0);
  assert.equal(clampBondCount(Number.NaN), 0);

  const bonds = visibleMobileBonds([
    { name: '奥术', count: 1500, threshold: 2, active: true },
    { name: '精准', count: 245, threshold: 2, active: true },
    { name: '乌萨斯', count: 100, threshold: 3, active: true },
    { name: '炎', count: 6, threshold: 3, active: true },
    { name: '迅捷', count: 4, threshold: 2, active: true },
    { name: '灵巧', count: 2, threshold: 2, active: true },
    { name: '卡西米尔', count: 2, threshold: 3, active: false },
    { name: '独行', count: 2, threshold: 1, active: false },
    { name: '不屈', count: -1, threshold: 2, active: false },
  ], 4);
  assert.equal(bonds.shown.length, 4);
  assert.equal(bonds.shown[0].count, 999);
  assert.equal(bonds.hiddenCount, 2);
  assert.equal(bonds.all.some(b => !b.active), false);
  assert.match(bonds.title, /奥术 999.*迅捷 4.*灵巧 2/);

  // Android BattleCaptureState.json() sends count=opCount alongside snake_case base_stacks/temp_stacks/stacks;
  // visibleMobileBonds sorts by effective stacks/count descending and strips N人· from chip label (keeping it in title)
  const androidNativeBonds = visibleMobileBonds([
    { name: '协防干员', count: 2, stacks: 0, base_stacks: 0, temp_stacks: 0, threshold: 2, active: true },
    { name: '迅捷', count: 3, stacks: 83, base_stacks: 83, temp_stacks: 0, threshold: 2, active: true },
    { name: '伊比利亚', count: 0, stacks: 120, base_stacks: 100, temp_stacks: 20, threshold: 3, active: true },
    { name: '叙拉古', count: 6, stacks: 269, base_stacks: 259, temp_stacks: 10, threshold: 3, active: true },
  ], 4);
  assert.equal(androidNativeBonds.shown[0].name, '叙拉古');
  assert.equal(formatMobileBondLabel(androidNativeBonds.shown[0]), '叙拉古 269层');
  assert.equal(formatMobileBondTitle(androidNativeBonds.shown[0]), '叙拉古 6人 · 共269层（永久259 + 临时10）');
  assert.equal(formatMobileBondLabel(androidNativeBonds.shown[1]), '伊比利亚 120层');
  assert.equal(formatMobileBondTitle(androidNativeBonds.shown[1]), '伊比利亚 共120层（永久100 + 临时20）');
  assert.equal(formatMobileBondLabel(androidNativeBonds.shown[3]), '协防干员2');
  assert.equal(formatMobileBondTitle(androidNativeBonds.shown[3]), '协防干员 2');

  const cap = buildTestCaptureState();
  assert.equal(resolveMobileLeakEnemies(cap, true, 0, 8).length, 2);
  assert.equal(resolveMobileLeakEnemies(cap, false, 7, 8)[0].id, 'enemy_1008_ghost_2');

  // Single-round fallback to capture.leak.enemies when rounds[curRound].enemies is empty
  const fallbackCap: MobileCaptureState = {
    ...cap,
    rounds: [{ ...cap.rounds![1], enemies: [] }],
  };
  assert.equal(resolveMobileLeakEnemies(fallbackCap, false, 8, 8).length, 2);
  assert.equal(resolveMobileLeakEnemies(fallbackCap, false, 6, 8).length, 0);
});

test('全程预告保留首尾和历史波次，焦点只跟随实际回合、首包与主动同步', () => {
  const cap = buildTestCaptureState();
  const allWaves = Array.from({ length: 15 }, (_, i) => ({
    round: i + 1, enemies: [{ id: 'enemy_1006_shield_2', name: '重装防御组长', count: i + 1 }],
  })).reverse();
  const waves = resolveMobileWaves({ ...cap, allWaves });
  assert.deepEqual(waves.map(w => w.round), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.equal(allWaves[0].round, 15);
  const html = renderToStaticMarkup(createElement(MobileNextWavesPanel, {
    waves, currentRound: 8, syncRevision: 0, waveIconSize: 14, iconClassName: 'm-enemy-icon',
  }));
  assert.match(html, /全程出怪预告.*R01.*R07.*aria-current="step" class="mlite-wave-row is-cur".*R08.*R09.*R15/);
  assert.equal(html.match(/aria-current="step"/g)?.length, 1);
  assert.equal(html.match(/class="mlite-wave-row/g)?.length, 15);
  const key = mobileWaveFocusKey(waves, 8, 0);
  const refreshed = resolveMobileWaves({ ...cap, packets: cap.packets + 1, allWaves: structuredClone(allWaves) });
  assert.equal(mobileWaveFocusKey(refreshed, 8, 0), key);
  assert.notEqual(mobileWaveFocusKey(waves, 9, 0), key);
  assert.notEqual(mobileWaveFocusKey(waves, 8, 1), key);
  assert.notEqual(mobileWaveFocusKey([], 8, 0), key);
  const fallback = resolveMobileWaves({ ...cap, allWaves: [] });
  assert.deepEqual(fallback, [cap.nextTwoWaves![0], { ...cap.nextTwoWaves![1], bossWave: true }]);
  assert.equal(cap.nextTwoWaves![1].bossWave, undefined, '标记只用于显示，不回写采集快照');
  assert.deepEqual(resolveMobileWaves({ ...cap, allWaves: [], bossRounds: [9] }).map(w => [w.round, !!w.bossWave]),
    [[9, true], [14, false]]);
  assert.deepEqual(resolveMobileWaves({ ...cap, allWaves: [], nextTwoWaves: [] }),
    [{ round: 9, enemies: cap.forecastEnemies }]);
});

test('预告列表仅响应抽屉展开，合并重复唤醒并在卸载时取消定位', () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  const events = new EventTarget();
  const frames = new Map<number, () => void>();
  let id = 0, focused = 0;
  try {
    globals.window = Object.assign(events, {
      requestAnimationFrame(run: () => void) { frames.set(++id, run); return id; },
      cancelAnimationFrame(key: number) { frames.delete(key); },
    });
    const dispose = listenForWaveExpand(() => { focused++; });
    events.dispatchEvent(new Event('resize'));
    assert.equal(frames.size, 0);
    const expand = () => events.dispatchEvent(new CustomEvent('prts-overlay-expanded', {
      detail: { round: 8, manualStepped: false, stripTab: 'guide', hasComp: true },
    }));
    expand();
    expand();
    assert.equal(frames.size, 1);
    for (const run of frames.values()) run();
    frames.clear();
    assert.equal(focused, 1);
    expand();
    dispose();
    expand();
    assert.equal(frames.size, 0);
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test('配置中的首领补齐缺失波次，短局不补 R15，重复首领只显示一次', () => {
  const cap = { ...buildTestCaptureState(), allWaves: [], nextTwoWaves: [], forecastEnemies: [],
    mode_id: 'mode_multi_hard', boss_id: 'boss_1', hidden_boss_id: 'boss_8' };
  const waves = resolveMobileWaves(cap);
  assert.deepEqual(waves.map(w => w.round), [14, 15]);
  assert.equal(describeMobileWaveCoverage(waves), '仅有首领信息，尚未收到普通波次预告');
  assert.deepEqual(resolveMobileWaves({ ...cap, allWaves: waves }), waves);
  assert.deepEqual(resolveMobileWaves({ ...cap, mode_id: 'mode_training_2' }).map(w => w.round), [4]);
  assert.deepEqual(resolveMobileWaves({ ...cap, mode_id: 'mode_single_funny' }).map(w => w.round), [9]);
});

test('移动预告只统计有敌人数据的波次，空记录不覆盖同波有效预告，配置补首领不增加统计', () => {
  const enemies = [{ id: 'example', name: '测试敌人', count: 2 }];
  const waves = resolveMobileWaves({
    ...buildTestCaptureState(), forecastRound: 2, forecastEnemies: enemies,
    nextTwoWaves: [{ round: 4, enemies }], allWaves: [{ round: 2, enemies: [] }, { round: 3, enemies: [] }],
    mode_id: 'mode_multi_hard', boss_id: 'boss_1', hidden_boss_id: 'boss_8',
  });
  assert.deepEqual(waves.map(w => w.round), [2, 4, 14, 15]);
  assert.equal(describeMobileWaveCoverage(waves), '已收预告 2 波 · R02–R04 · 缺 R03');
});

test('TelemetryMobileApp renders leak monster icons, wave icons, boss icon and 999-stack +N covenants', () => {
  const cap = buildTestCaptureState();
  const html = withMockBrowser(cap, null, () => renderToStaticMarkup(createElement(TelemetryMobileApp)));

  assert.match(html, /mlite-bottom-nav.*>出怪<.*>牌库<.*>战报</);
  assert.match(html, /mlite-leak-panel/);
  assert.match(html, /累计高漏怪种（共 3 只）/);
  assert.match(html, /mlite-enemy-chip is-leak/);
  assert.match(html, /class="mlite-enemy-icon"[^>]*style="width:15px;height:15px/);
  assert.match(html, /重装防御组长.*×2/);
  assert.match(html, /恶魔精锐.*×1/);
  assert.match(html, /全程出怪预告/);
  assert.match(html, /蒸汽骑士·改/);

  // 999-stack covenant clamp & tier classes + overflow +N with full title
  assert.match(html, /class="mlite-bond-chip is-active is-max"[^>]*>奥术999/);
  assert.match(html, /class="mlite-bond-chip is-active is-high"[^>]*>精准245/);
  assert.match(html, /class="mlite-bond-chip is-active is-high"[^>]*>乌萨斯100/);
  assert.match(html, /class="mlite-bond-more"[^>]*title="[^"]*迅捷 4[^"]*灵巧 2"[^>]*>\+2/);
});

test('手机牌库仅消费本局活跃快照：旧壳回填去重、淘汰回流、容量待核与直接牌池优先', async () => {
  const { default: MobileDeckPool, readMobileDeckPool } = await import('./MobileDeckPool');
  const { createEmptyShopTargetUserState } = await import('../desktop/shopTargetStore');
  const cap = buildTestCaptureState();
  const slot = { chess_id: 'chess_char_2_18_a', char_id: 'char_274_astesi', name: '星极', bonds: ['arcaneShip'], is_banned: false };
  const field = [{ ...slot, inst_id: 1, identifier: 230, tier: 2, is_golden: false }];
  const lineup = { squad: [slot], deployed: field, field, bench: [], equips: [], shop_level: 5 };
  cap.matchKey = 'mobile:deck-test';
  cap.mode_id = 'mode_multi_hard';
  cap.inActiveMatch = true;
  cap.sessionFresh = true;
  cap.lineups = { 1: lineup, 2: lineup };
  cap.seats![1] = { ...cap.seats![1], eliminated: true, elimRound: 7 };
  const poll = withMockBrowser(cap, null, () => readMobileCapturePoll(window.PRTSCapture!).state);
  const pool = readMobileDeckPool(poll)!;
  assert.deepEqual(pool.operators[0].takenBy, { 1: 1 });
  assert.equal(pool.operators[0].remaining, pool.operators[0].totalCopies - 1);
  const props = {
    active: true, round: cap.round, userState: createEmptyShopTargetUserState(), liveShopLevel: 5,
    wishlist: { chars: [slot.char_id], traps: [] }, comp: null, bannedCovenants: cap.bannedCovenants,
  };
  const render = (capture: MobileCaptureState) => renderToStaticMarkup(createElement(MobileDeckPool, { ...props, capture }));
  assert.match(render(cap), /星极持有详情.*心仪星极/);
  const unknown = render({ ...cap, mode_id: '' });
  assert.match(unknown, /容量待核/);
  assert.doesNotMatch(unknown, /\d+%<\/(?:span|b|button)>/);
  for (const unavailable of [{ sessionFresh: false }, { phase: 'end' }, { running: false }, { lineups: {} }]) {
    assert.match(render({ ...cap, ...unavailable }), /等待本局牌库同步/);
  }
  const direct = readMobileDeckPool({ ...cap, deck_pool: { operators: [
    { char_id: slot.char_id, name: slot.name, tier: 2, total_copies: 19, remaining: 7 },
  ] } });
  assert.equal(direct?.operators[0].remaining, 7);
});

test('Full 自由选牌与 Lite 的当局星标不进入旧壳常驻名单，保留手动描框与跟阵目标', async () => {
  const { toggleMobileDeckWish } = await import('./MobileDeckPool');
  const { buildAndroidShopTargetsPayload, mobileDeckMatchKey, resolveMobileTargets } = await import('./MobileShopTargetSheet');
  const { readPersistedWishlist } = await import('../desktop/deckWishlistStorage');
  const { readShopTargetUserState } = await import('../desktop/shopTargetStore');
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  } });
  try {
    const cap = { ...buildTestCaptureState(), matchKey: 'mobile:first' };
    const key = mobileDeckMatchKey(cap)!;
    const op = { charId: 'char_274_astesi', name: '星极', tier: 2, covenants: [], totalCopies: 18,
      remaining: 17, takenBy: { 1: 1 }, takenTotal: 1, inShopSeats: [] };
    toggleMobileDeckWish(op, true, key);
    const userState = readShopTargetUserState();
    assert.deepEqual(userState.customEntries, []);
    for (const productMode of ['full', 'telemetry'] as const) {
      const input = { matchSerial: cap.matchSerial, comp: null, round: cap.round, liveShopLevel: 5,
        bannedCovenants: cap.bannedCovenants, bannedOperators: cap.bannedOperators, enabled: true,
        userState, prefs: { autoTriple: true, autoTrackBoardNonGold: true, stopOnGold: true }, productMode };
      const wishlist = readPersistedWishlist(key, true);
      assert.deepEqual(resolveMobileTargets(input, userState, wishlist).targets.map(t => t.name), ['星极']);
      // 抽屉收起后新对局不一定有下一次桥调用，旧壳只会继续使用这份名单。
      const saved = buildAndroidShopTargetsPayload(input);
      assert.deepEqual([...saved.coreNames, ...saved.transitionNames, ...saved.holdNames, ...saved.equipNames], []);
      const next = mobileDeckMatchKey({ ...cap, matchKey: 'mobile:second', matchSerial: 2 })!;
      assert.deepEqual(resolveMobileTargets(input, userState, readPersistedWishlist(next)).targets, []);
      const manual = { ...userState, customEntries: [
        { id: op.charId, kind: 'operator' as const, name: op.name, tier: op.tier, mode: 'track' as const },
      ] };
      assert.deepEqual(buildAndroidShopTargetsPayload({ ...input, userState: manual }).transitionNames, ['星极']);
      if (productMode === 'full') {
        const comp = META_COMPS[0];
        assert.deepEqual(resolveMobileTargets({ ...input, comp }, userState, wishlist).targets,
          resolveMobileTargets({ ...input, comp }, userState).targets);
      }
    }
    toggleMobileDeckWish(op, false, key);
    assert.deepEqual(readPersistedWishlist(key, true).chars, []);
  } finally {
    if (old === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', old);
  }
});

test('MobileApp report tab renders Full-brand leak icons, all wave icons, Boss icon and 999-stack +N covenants', () => {
  const cap = buildTestCaptureState();
  const reportSession = JSON.stringify({
    step: 'report',
    compId: null,
    bans: { bannedCovenants: [], bannedOperators: [] },
    rounds: {},
  });
  const html = withMockBrowser(cap, reportSession, () => renderToStaticMarkup(createElement(MobileApp)));

  assert.match(html, /class="mlite-full-brand"/);
  assert.match(html, /mlite-leak-panel/);
  assert.match(html, /累计高漏怪种（共 3 只）/);
  assert.match(html, /class="m-enemy-icon"[^>]*style="width:15px;height:15px/);
  assert.match(html, /全程出怪预告.*R08.*R09.*R14/);
  assert.match(html, /蒸汽骑士·改 · HP 26%/);
  assert.match(html, /class="m-enemy-icon"[^>]*style="width:16px;height:16px/);
  assert.match(html, /class="mlite-bond-chip is-active is-max"[^>]*>奥术999/);
  assert.match(html, /class="mlite-bond-chip is-active is-high"[^>]*>精准245/);
  assert.match(html, /class="mlite-bond-more"[^>]*title="[^"]*迅捷 4[^"]*灵巧 2"[^>]*>\+2/);
});

test('MatchReport skips PRTSOverlay.updateStrip when PRTSCapture is running or manual match has 0 rounds', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  let stripCalls = 0;
  let lastDetail = '';
  const overlayMock = {
    updateStrip: (_r: number, _h: string, detail: string) => {
      stripCalls++;
      lastDetail = detail;
    },
  };
  try {
    // 1. PRTSCapture.isRunning() === true -> MUST NOT call updateStrip even with recorded rounds
    (globalThis as Record<string, unknown>).window = {
      PRTSCapture: { isRunning: () => true },
      PRTSOverlay: overlayMock,
    };
    const matchWithRounds = { started: 1000, rounds: { '1': { leaks: 0, helps: 2 } } };
    assert.equal(syncManualReportOverlayStrip(true, 1, matchWithRounds), false);
    assert.equal(stripCalls, 0);

    // 2. 0 recorded rounds (even when PRTSCapture is not running) -> MUST NOT call updateStrip
    (globalThis as Record<string, unknown>).window = {
      PRTSCapture: { isRunning: () => false },
      PRTSOverlay: overlayMock,
    };
    const emptyMatch = { started: 1000, rounds: {} };
    assert.equal(syncManualReportOverlayStrip(true, 1, emptyMatch), false);
    assert.equal(stripCalls, 0);

    // 3. Not capturing + >=1 recorded round -> calls updateStrip
    assert.equal(syncManualReportOverlayStrip(true, 3, matchWithRounds), true);
    assert.equal(stripCalls, 1);
    assert.equal(lastDetail, 'R3 · 已录 1 回合');
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
  }
});

test('Mobile Boss rank cards prefer floored bossHpPct and fall back to Math.floor(sharePct) without rounding 19.9% up to 20%', () => {
  const cap = buildTestCaptureState();
  cap.phase = 'boss';
  cap.boss = {
    enemyId: 'boss_1',
    name: '假想敌：胄',
    hp: 8_096_250,
    maxHp: 24_962_250,
    hpPct: 32,
    teamDamage: 16_866_000,
    teamDps: 421_650,
    elapsedSec: 40,
    players: [
      { rank: 1, seat: 1, name: '一号大佬', isSelf: false, damage: 13_559_000, dps: 338_975, sharePct: 80.4, bossHpPct: 54 },
      { rank: 2, seat: 4, name: '我自己', isSelf: true, damage: 3_307_000, dps: 82_675, sharePct: 19.6, bossHpPct: 13 },
      { rank: 3, seat: 2, name: '边界席位', isSelf: false, damage: 4_992_449, dps: 124_811, sharePct: 19.99, bossHpPct: 19.9 },
      // Legacy Android bridge payload without bossHpPct falls back strictly to Math.floor(sharePct)
      { rank: 4, seat: 3, name: '旧壳席位', isSelf: false, damage: 1_500_000, dps: 37_500, sharePct: 19.8 },
    ],
  };

  const reportSession = JSON.stringify({
    step: 'report',
    compId: null,
    bans: { bannedCovenants: [], bannedOperators: [] },
    rounds: {},
  });
  const html = withMockBrowser(cap, reportSession, () => renderToStaticMarkup(createElement(MobileApp)));
  assert.match(html, /一号大佬.*?54%/);
  assert.match(html, /我自己.*?13%/);
  assert.match(html, /边界席位.*?19%/);
  assert.match(html, /旧壳席位.*?19%/);
  assert.doesNotMatch(html, /80\.4%|19\.6%|19\.9%|19\.8%|20%/);
});

test('原生轮询复用未变快照，计数不触发业务更新，同毫秒换阶段和终局立即可见', () => {
  const cap = buildTestCaptureState();
  withMockBrowser(cap, null, () => {
    const bridge = window.PRTSCapture!;
    const first = readMobileCapturePoll(bridge);
    for (let i = 0; i < 20; i++) assert.equal(readMobileCapturePoll(bridge, first), first);
    cap.packets += 500;
    cap.messages += 50;
    const counts = readMobileCapturePoll(bridge, first);
    assert.notEqual(counts, first);
    assert.equal(counts.signature, first.signature);
    assert.equal(readMobileCapturePoll(bridge, counts).state?.packets, cap.packets);
    cap.round = 15;
    cap.phase = 'boss';
    const boss = readMobileCapturePoll(bridge, counts);
    assert.notEqual(boss.signature, counts.signature);
    assert.equal(shouldEmitMobileAutoSync(boss.state), true);
    cap.phase = 'end';
    const ended = readMobileCapturePoll(bridge, boss);
    assert.notEqual(ended.signature, boss.signature);
    assert.equal(shouldEmitMobileAutoSync(ended.state), false);
    assert.equal(readMobileCapturePoll(bridge, ended), ended);
    assert.equal(readBestNativeLiveRound(15), null);
    cap.running = false;
    const stopped = readMobileCapturePoll(bridge, ended);
    assert.equal(stopped.state?.running, false);
    assert.equal(shouldEmitMobileAutoSync(stopped.state), false);
  });
});

test('Mobile R0 auto-sync key includes bannedOperators and triggers at round 0', () => {
  const cap = buildTestCaptureState();
  cap.round = 0;
  cap.bansConfirmed = false;
  cap.bannedCovenants = [];
  cap.bannedOperators = [];
  assert.equal(shouldEmitMobileAutoSync(cap), false);

  cap.bannedOperators = ['空弦', '华法琳'];
  assert.equal(shouldEmitMobileAutoSync(cap), true);
  const k1 = buildMobileAutoSyncKey(cap);
  const k2 = buildMobileAutoSyncKey({ ...cap, bannedOperators: ['空弦', '华法琳', '锏'] });
  assert.notEqual(k1, k2);
  assert.match(k1, /空弦,华法琳$/);
});

test('终局保留战报数据，但不将上局禁选和抽屉末回合回填给新阵容', () => {
  const cap = { ...buildTestCaptureState(), phase: 'end', round: 15, bannedOperators: ['空弦'] };
  const before = JSON.stringify(cap);
  assert.equal(shouldEmitMobileAutoSync(cap), false);
  assert.equal(withMockBrowser(cap, null, () => readBestNativeLiveRound({ round: 15, stripTab: 'guide' })), null);
  const next = { ...cap, matchSerial: cap.matchSerial + 1, phase: 'prep', round: 1 };
  assert.equal(shouldEmitMobileAutoSync(next), true);
  assert.equal(withMockBrowser(next, null, () => readBestNativeLiveRound()), 1);
  for (const overlayMode of [false, true]) {
    const render = (liveCapture: MobileCaptureState) => withMockBrowser(liveCapture, null, () =>
      renderToStaticMarkup(createElement(MobileGuide, {
        comp: META_COMPS[0], round: 15, overlayMode, overlayTab: 'round',
        bans: { bannedCovenants: cap.bannedCovenants, bannedOperators: cap.bannedOperators },
        ownedMap: {}, liveCapture,
        roundSyncProgress: { current: { id: '', handled: '', synchronized: false, pending: null } },
        onRound() {}, onToggleOwned() {}, onClearOwned() {}, onBack() {}, onOpenImage() {},
      })));
    const html = render(cap);
    assert.doesNotMatch(html, /重置阵容|上局已结束|准备新局|全程出怪预告/);
    assert.doesNotMatch(render({ ...cap, running: false }), /上局已结束/);
    assert.doesNotMatch(render({ ...cap, phase: 'settle' }), /上局已结束/);
    assert.doesNotMatch(render(next), /上局已结束/);
  }
  assert.equal(JSON.stringify(cap), before);
});

test('MobileSeatCards and MobileSecondScreen render 4-state prep badges only in live prep and exit on combat/ended', () => {
  const cap = buildTestCaptureState();
  cap.phase = 'prep';
  cap.player_game_states = { '1': 3, '2': 2, '3': 3, '4': 3 };
  cap.player_conn_states = { '1': 1, '2': 1, '3': 1, '4': 1 };

  const prepReady = computeMobilePrepReadyState(cap);
  assert.ok(prepReady);
  assert.equal(prepReady.readyCount, 3);
  assert.equal(prepReady.aliveCount, 4);
  assert.equal(prepReady.soloBottleneckSeat, 2);

  // Unknown hp (-1) is NOT treated as eliminated; phase='self' returns null
  const unknownHpCap: MobileCaptureState = {
    ...cap,
    seats: (cap.seats ?? []).map(s => (s.seat === 4 ? { ...s, hp: -1 } : s)),
  };
  assert.equal(computeMobilePrepReadyState(unknownHpCap)?.aliveCount, 4);
  assert.equal(computeMobilePrepReadyState({ ...cap, phase: 'self' }), null);
  assert.equal(computeMobilePrepReadyState({ ...cap, running: false }), null);

  const cardsHtml = renderToStaticMarkup(createElement(MobileSeatCards, {
    seats: cap.seats ?? [],
    maxMetric: 5,
    prepReady,
  }));
  assert.match(cardsHtml, /data-testid="mobile-prep-summary"[^>]*data-solo="true"/);
  assert.match(cardsHtml, /准备进度 3\/4 · 2号未准备/);
  assert.match(cardsHtml, /data-testid="mobile-prep-badge-1"[^>]*data-prep-state="ready"[^>]*>✓ 就绪/);
  assert.match(cardsHtml, /data-testid="mobile-prep-badge-2"[^>]*data-prep-state="unready_solo"[^>]*>未准备</);

  const reportPayload = {
    capture: { match: 810, round: 5, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '慢手二', 3: '队友三', 4: '队友四' },
    hp: { 1: 24, 2: 20, 3: 18, 4: 22 },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    rounds: { 5: { phase: 'prep' } },
  };
  const liveSecondScreenHtml = renderToStaticMarkup(createElement(MobileSecondScreen, {
    lan: {
      status: 'connected',
      url: 'http://127.0.0.1:1',
      pin: '0000',
      payload: {
        seq: 1,
        ts: Date.now(),
        reportEnded: false,
        report: reportPayload,
      },
    } as never,
    onDisconnect: () => {},
  }));
  assert.match(liveSecondScreenHtml, /data-testid="ms-prep-summary"/);
  assert.match(liveSecondScreenHtml, /准备进度 3\/4 · 2号未准备/);
  assert.match(liveSecondScreenHtml, /data-testid="ms-prep-badge-2"[^>]*data-prep-state="unready_solo"[^>]*>未准备</);

  // Ended match replay on second screen must hide all prep badges
  const endedSecondScreenHtml = renderToStaticMarkup(createElement(MobileSecondScreen, {
    lan: {
      status: 'connected',
      url: 'http://127.0.0.1:1',
      pin: '0000',
      payload: {
        seq: 2,
        ts: Date.now(),
        reportEnded: true,
        report: reportPayload,
      },
    } as never,
    onDisconnect: () => {},
  }));
  assert.doesNotMatch(endedSecondScreenHtml, /ms-prep-summary|ms-prep-badge/);
});
