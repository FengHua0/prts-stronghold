// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MetaCompGuide } from '../data/strongholdData';
import { PACT_WEAPONS } from '../data/pactEncyclopedia';
import { evaluateCompUnderBans } from '../utils/tacticalLogic';
import { buildStaticCompGuideTacticalBrief } from './compGuideTacticalBrief';
import type { WorkshopLineup } from '../shared/lineupSchema';
import { readBattleReport, type BattleReport } from './battleReportData';
import type { ShopGood } from './combatTelemetry';
import {
  computeEffectiveTotalSlots,
  overlayVisibleClip,
  computeShopSlotRect,
  computeUpgradeBoxRect,
  getShopSlotCounts,
  resolveVisualShopSlots,
  resolveOverlayUiScale,
  computeCompanionSlotGeometry,
} from './shopOverlayGeometry';
import type { GameOverlayBridge, GameOverlayBridgeState, ShopTargetEntry } from './shopTargetStore';

test('overlay clips only the union of the HUD and external obstructions', () => {
  assert.equal(overlayVisibleClip(undefined, 800, 400), undefined);
  assert.equal(overlayVisibleClip([[0, 0, 1, 1]], 800, 400), 'inset(100%)');
  assert.equal(overlayVisibleClip([[0, 0, .25, .5], [.125, 0, .25, .5]], 800, 400),
    'path("M300 0H800V200H300ZM0 200H800V400H0Z")');
  assert.equal(overlayVisibleClip([[.5, .5, .25, .5]], 800, 400),
    'path("M0 0H800V200H0ZM0 200H400V400H0ZM600 200H800V400H600Z")');
  assert.equal(overlayVisibleClip([[NaN, 0, 1, 1], [0, 0, -2, 1]], 800, 400), undefined);
});

// Register minimal loader hook so .css / image asset imports resolve cleanly in Node tsx tests.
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
  BattleReportDeckPool,
  buildDeckMatchKey,
  hasPersistedWishlist,
  matchSuggestedPoolEquips,
  matchSuggestedPoolOperators,
  MAX_PERSISTED_WISHLIST_KEYS,
  readPersistedWishlist,
  WISHLIST_STORAGE_PREFIX,
  writePersistedWishlist,
} = await import('./BattleReportDeckPool');
const {
  applyShopTargetPreset,
  buildGameOverlayPayload,
  effectiveShopBans,
  clearAllShopTargets,
  cycleShopTargetMode,
  DEFAULT_SHOP_OVERLAY_PREFS,
  deriveCompShopTargets,
  extractCanonicalEquipNamesFromTexts,
  mergeShopTargets,
  normalizeShopOverlayPrefs,
  onDeckPoolBatchAddWish,
  onDeckPoolClearAllWish,
  onDeckPoolToggleWish,
  readActiveCovenantExcludedIds,
  readLocalShopOverlayPrefs,
  readShopTargetUserState,
  removeOrMuteShopTarget,
  resetCompTargetOverrides,
  resetShopTargetOverrides,
  resetSlotLayoutHintCache,
  resolveOperatorCovenantCoverage,
  restoreShopTargetCovenantExclusions,
  saveShopTargetPreset,
  seedWishlistFromShopTargets,
  SHOP_TARGETS_CHANGE_EVENT,
  setShopTargetCovenants,
  subscribeShopTargets,
  toggleShopTargetCovenant,
  toggleShopTargetCovenantExclusion,
  toggleShopTargetEntry,
  trackBoardNonGoldenOperators,
  writeLocalShopOverlayPrefs,
} = await import('./shopTargetStore');
const { computeOperatorOdds } = await import('./deckPoolMath');
const { buildShopTargetCatalog, filterShopTargetOperators } = await import('./shopTargetCatalog');

function verifiedRollPct(odds: ReturnType<typeof computeOperatorOdds>): string {
  assert.ok(odds.oddsReliable);
  return (odds.perRollProb * 100).toFixed(1);
}
const { filterActiveCovenantsByBans, resolveCompTransitionResetId } = await import('./useShopOverlayController');
const { GameOverlayApp, buildDemoOverlayPayload, resolveOverlayEnvelopeUiScale } = await import('./GameOverlayApp');
const { CATALOG_EQUIPS, ShopTargetInlineBar, ShopTargetModal } = await import('./ShopTargetModal');
const { AppErrorBoundary } = await import('../components/AppErrorBoundary');
const { MetaCompsView } = await import('../components/MetaCompsView');
const { DesktopCompGuide } = await import('./DesktopCompGuide');
const { LiteCockpitView } = await import('./LiteCockpitView');
const { default: HudStripApp } = await import('./HudStripApp');
const { default: MumuDrawerApp } = await import('./MumuDrawerApp');
const { default: BattleReportsView } = await import('./BattleReportsView');
const { buildOperatorSearchIndex, matchesOperatorQuery } = await import('../data/operatorSearchAlias');

// ---------- Test Helpers ----------

function withMockBrowser<T>(fn: (events: string[], store: Map<string, string>) => T): T {
  const store = new Map<string, string>();
  const events: string[] = [];
  const listeners = new Map<string, Set<(ev: Event) => void>>();

  const mockStorage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(key, String(value)); },
  };

  const mockWindow = {
    localStorage: mockStorage,
    innerWidth: 1920,
    innerHeight: 1080,
    location: { search: '' },
    addEventListener(type: string, cb: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (ev: Event) => void) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(ev: Event) {
      events.push(ev.type);
      listeners.get(ev.type)?.forEach(cb => cb(ev));
      return true;
    },
  };

  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true, writable: true });
  try {
    return fn(events, store);
  } finally {
    if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
  }
}

function makeGood(overrides: Partial<ShopGood> & { kind: 'operator' | 'equip'; slot: number; name: string }): ShopGood {
  return {
    price: 3,
    frozen: false,
    tier: 3,
    ...overrides,
  };
}

function makeSampleComp(overrides: Partial<MetaCompGuide> = {}): MetaCompGuide {
  return {
    id: 'test-comp',
    title: '炎国重锤测试阵',
    subtitle: '测试',
    difficulty: '进阶公式',
    strategist: '测试策略',
    strategistTip: '',
    covenants: ['3炎', '3坚守'],
    imageUrl: '',
    coverOps: ['风絮'],
    banPolicy: { criticalOperators: ['仇白'], coreCovenants: ['炎'], strictCoreOnly: true },
    coreHighlight: '',
    equipmentTips: [
      '核心带终极维式重锤打输出，副装精准狙击镜，备选炎国短刀和萨尔贡浓茶。',
    ],
    phases: [
      {
        phaseName: '前期过渡',
        rounds: '1~4回合',
        shopTier: '二本',
        covenantTarget: '3炎',
        fieldOperators: [
          { name: '风絮', tier: 'II', role: '核心输出' },
          { name: '拜松', tier: 'II', role: '前排过渡' },
          { name: '砾', tier: 'II', role: '卡普挂件' },
        ],
        benchOperators: [
          { name: '折桠', tier: 'I', note: '过渡' },
        ],
        keyActions: [],
      },
      {
        phaseName: '中期成型',
        rounds: '5~10回合',
        shopTier: '四本',
        covenantTarget: '3炎 3坚守',
        fieldOperators: [
          { name: '风絮', tier: 'II', role: '核心' },
          { name: '仇白', tier: 'IV', role: '主C' },
          { name: '余', tier: 'IV', role: '重装' },
        ],
        benchOperators: [],
        keyActions: [],
      },
    ],
    roundPace: [
      { round: 1, tier: 1, action: '拿过渡' },
      { round: 3, tier: 2, action: '升二本' },
      { round: 5, tier: 4, action: '上四本找核心' },
    ],
    ...overrides,
  };
}

function makeLiveReport(options: {
  livePhase?: string;
  mode?: string;
  shopLevel?: number;
  goodsType?: number;
  bannedBonds?: string[];
  deployed?: Array<{ char_id: string; name: string; tier: number; is_golden?: boolean }>;
  bench?: Array<{ char_id: string; name: string; tier: number; is_golden?: boolean }>;
  equips?: Array<{ inst_id: number; identifier: number; trap_id: string; name: string; tier: number; is_golden?: boolean }>;
  shopGoods?: Array<Record<string, unknown>>;
  squad?: Array<Record<string, unknown>>;
  deckOperators?: Array<Record<string, unknown>>;
} = {}): BattleReport {
  return readBattleReport({
    capture: {
      match: 9001,
      round: 5,
      self: 1,
      phase: options.livePhase ?? 'prep',
      state: 1,
    },
    battle_config: {
      mode_id: options.mode ?? 'mode_multi_hard',
      banned_bonds: options.bannedBonds ?? [],
    },
    players: { 1: 'DoctorA' },
    rounds: {
      5: { phase: options.livePhase ?? 'prep' },
    },
    lineups: {
      1: {
        round: 5,
        shop_level: options.shopLevel ?? 3,
        goods_type: options.goodsType ?? 0,
        deployed: (options.deployed ?? []).map((u, idx) => ({
          inst_id: 100 + idx,
          chess_id: `chess_${idx}`,
          char_id: u.char_id,
          name: u.name,
          tier: u.tier,
          is_golden: Boolean(u.is_golden),
        })),
        bench: (options.bench ?? []).map((u, idx) => ({
          inst_id: 200 + idx,
          chess_id: `chess_b_${idx}`,
          char_id: u.char_id,
          name: u.name,
          tier: u.tier,
          is_golden: Boolean(u.is_golden),
        })),
        equips: (options.equips ?? []).map(eq => ({
          inst_id: eq.inst_id,
          identifier: eq.identifier,
          chess_id: 'eq',
          trap_id: eq.trap_id,
          name: eq.name,
          tier: eq.tier,
          is_golden: Boolean(eq.is_golden),
          item_type: 'EQUIP',
        })),
        shop_goods: options.shopGoods ?? [],
        squad: options.squad ?? [],
      },
    },
    deck_pool: {
      mode_id: options.mode ?? 'mode_multi_hard',
      is_single: false,
      operators: options.deckOperators ?? [
        { char_id: 'char_4110_delphn', name: '风絮', tier: 4, bonds: ['yanShip', 'skillfulShip'], total_copies: 16, remaining: 6, taken_total: 10, taken_by: { 1: 2 }, in_shop_seats: [1] },
        { char_id: 'char_4080_lin', name: '林', tier: 5, bonds: ['yanShip'], total_copies: 8, remaining: 5, taken_total: 3, taken_by: {}, in_shop_seats: [] },
        { char_id: 'char_237_gravel', name: '砾', tier: 2, bonds: ['kazimierzShip', 'indomShip'], total_copies: 14, remaining: 8, taken_total: 6, taken_by: { 1: 2 }, in_shop_seats: [1] },
        { char_id: 'char_4088_hodrer', name: '仇白', tier: 4, bonds: ['yanShip', 'skillfulShip'], total_copies: 16, remaining: 10, taken_total: 6, taken_by: {}, in_shop_seats: [1] },
        { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, bonds: ['egirShip', 'indomShip'], total_copies: 12, remaining: 9, taken_total: 3, taken_by: {}, in_shop_seats: [1] },
      ],
      equips: [
        { trap_id: 'trap_1155_acarm155', chess_id: 'eq_1', name: '终极维式重锤', tier: 6, item_type: 'EQUIP', give_bond_id: '', taken_by: {}, taken_total: 0, in_shop_seats: [1] },
        { trap_id: 'trap_1041_acarm041', chess_id: 'eq_2', name: '维式重锤', tier: 1, item_type: 'EQUIP', give_bond_id: 'victoriaShip', taken_by: {}, taken_total: 0, in_shop_seats: [] },
      ],
    },
  });
}

// ============================================================================
// 1. shopOverlayGeometry.ts
// ============================================================================

test('getShopSlotCounts handles Lv1..6 across normal and funny modes', () => {
  assert.deepEqual(getShopSlotCounts('mode_multi_hard', 1), { itemSlots: 1, charSlots: 3, totalSlots: 4 });
  assert.deepEqual(getShopSlotCounts('mode_multi_funny', 1), { itemSlots: 1, charSlots: 3, totalSlots: 4 });
  assert.deepEqual(getShopSlotCounts('mode_multi_hard', 2), { itemSlots: 1, charSlots: 4, totalSlots: 5 });
  assert.deepEqual(getShopSlotCounts('mode_multi_hard', 3), { itemSlots: 1, charSlots: 4, totalSlots: 5 });

  assert.deepEqual(getShopSlotCounts('mode_multi_hard', 4), { itemSlots: 1, charSlots: 5, totalSlots: 6 });
  assert.deepEqual(getShopSlotCounts('mode_multi_abyss', 5), { itemSlots: 1, charSlots: 5, totalSlots: 6 });
  assert.deepEqual(getShopSlotCounts('mode_multi_funny', 4), { itemSlots: 1, charSlots: 4, totalSlots: 5 });
  assert.deepEqual(getShopSlotCounts('mode_single_funny', 5), { itemSlots: 1, charSlots: 4, totalSlots: 5 });

  assert.deepEqual(getShopSlotCounts('mode_multi_funny', 6), { itemSlots: 1, charSlots: 5, totalSlots: 6 });
  assert.deepEqual(getShopSlotCounts('mode_multi_hard', 7), { itemSlots: 1, charSlots: 5, totalSlots: 6 });
});

test('computeShopSlotRect computes exact analytical geometry across UI 90/100 and 16:9, 16:10, 2K', () => {
  // 1920x1080 at UI 90%: baseScale = 1, k = 1, scale = 1, anchor = 0; unified [808, 1070] bounds -> y=808, h=262
  const s0_90 = computeShopSlotRect(0, 1920, 1080, 90, 'terminal');
  const s5_90 = computeShopSlotRect(5, 1920, 1080, 90, 'terminal');
  assert.equal(Math.round(s0_90.x), 361);
  assert.equal(Math.round(s0_90.y), 808);
  assert.equal(Math.round(s0_90.width), 210);
  assert.equal(Math.round(s0_90.height), 262);
  assert.equal(Math.round(s5_90.x - s0_90.x), 1100);

  // 1920x1080 at UI 100%: k = 10/9, larger width & height, shifted up/left
  const s0_100 = computeShopSlotRect(0, 1920, 1080, 100, 'terminal');
  const xs = (w: number, h: number, pct: number) =>
    Array.from({ length: 6 }, (_, i) => Math.round(computeShopSlotRect(i, w, h, pct).x));
  assert.deepEqual(xs(1920, 1080, 100), [191, 434, 677, 920, 1163, 1406]);
  assert.deepEqual(xs(1280, 720, 90), [241, 387, 534, 681, 827, 974]);
  assert.deepEqual(xs(1920, 1080, 95), [276, 508, 739, 971, 1202, 1434]);
  assert.deepEqual(xs(2560, 1080, 100), [636, 879, 1122, 1365, 1608, 1851]);
  const locked = { scale: 100, offsetX: 15, offsetY: -4 };
  assert.equal(Math.round(computeShopSlotRect(0, 1920, 1080, 100, 'terminal', locked).x), 206);
  assert.deepEqual(locked, { scale: 100, offsetX: 15, offsetY: -4 });
  assert.ok(s0_100.width > s0_90.width);
  assert.ok(s0_100.height > s0_90.height);
  assert.ok(s0_100.y < s0_90.y);
  assert.ok(Math.abs(s0_100.width - 210 * (10 / 9)) < 1e-6);

  // UI scale clamping (<90 -> 90, >100 -> 100)
  assert.deepEqual(computeShopSlotRect(2, 1920, 1080, 70), computeShopSlotRect(2, 1920, 1080, 90));
  assert.deepEqual(computeShopSlotRect(2, 1920, 1080, 130), computeShopSlotRect(2, 1920, 1080, 100));

  // 16:10 (1920x1200): baseScale = min(1920/1920, 1200/1080) = 1, bottom-anchored -> y increases by 120
  const s2_1080 = computeShopSlotRect(2, 1920, 1080, 100, 'terminal');
  const s2_1200 = computeShopSlotRect(2, 1920, 1200, 100, 'terminal');
  assert.ok(Math.abs(s2_1200.x - s2_1080.x) < 1e-6);
  assert.ok(Math.abs((s2_1200.y - s2_1080.y) - 120) < 1e-6);
  assert.ok(Math.abs(s2_1200.width - s2_1080.width) < 1e-6);

  // 2K (2560x1440): exact 4/3 scaling of 1920x1080
  const s3_1080 = computeShopSlotRect(3, 1920, 1080, 100, 'terminal');
  const s3_2k = computeShopSlotRect(3, 2560, 1440, 100, 'terminal');
  assert.ok(Math.abs(s3_2k.x - s3_1080.x * (4 / 3)) < 1e-6);
  assert.ok(Math.abs(s3_2k.y - s3_1080.y * (4 / 3)) < 1e-6);
  assert.ok(Math.abs(s3_2k.width - s3_1080.width * (4 / 3)) < 1e-6);
  assert.ok(Math.abs(s3_2k.height - s3_1080.height * (4 / 3)) < 1e-6);

  // Unified [808, 1070] vertical bounds across all themes
  const term = computeShopSlotRect(1, 1920, 1080, 90, 'terminal');
  const ursus = computeShopSlotRect(1, 1920, 1080, 90, 'ursus');
  const closure = computeShopSlotRect(1, 1920, 1080, 90, 'closure');
  assert.equal(Math.round(term.y), 808);
  assert.equal(Math.round(term.height), 262);
  assert.deepEqual(ursus, term);
  assert.deepEqual(closure, term);
});

test('computeUpgradeBoxRect aligns cleanly to the left of first visible slot and clamps left edge for 6-slot UI 100%', () => {
  const up5 = computeUpgradeBoxRect(5, 1920, 1080, 90, 'terminal');
  const firstCard5 = computeShopSlotRect(1, 1920, 1080, 90, 'terminal');
  assert.equal(Math.round(up5.width), 150);
  assert.equal(Math.round(up5.x + up5.width / 2), Math.round(firstCard5.x - 85));
  assert.equal(Math.round(up5.y), 808);
  assert.equal(Math.round(up5.height), 262);

  const upClosure = computeUpgradeBoxRect(6, 1920, 1080, 90, 'closure');
  assert.equal(Math.round(upClosure.y), 808);
  assert.equal(Math.round(upClosure.height), 262);

  // 6-slot uiScale=100% MUST never clip off left screen edge or overlap slot 0 at 1920x1080 or 1280x720
  for (const [vw, vh] of [[1920, 1080], [1280, 720]] as const) {
    const firstCard0_100 = computeShopSlotRect(0, vw, vh, 100, 'terminal');
    const up6_100 = computeUpgradeBoxRect(6, vw, vh, 100, 'terminal');
    assert.ok(up6_100.x >= 6, `${vw}x${vh}: up6_100.x (${up6_100.x}) must be >= 6`);
    assert.ok(
      up6_100.x + up6_100.width <= firstCard0_100.x - 4,
      `${vw}x${vh}: up6_100 right (${up6_100.x + up6_100.width}) must be <= firstCard0.x - 4 (${firstCard0_100.x - 4})`,
    );
    assert.ok(up6_100.width > 0);
  }
});

test('resolveVisualShopSlots maps real-match right-to-left shelves accurately and preserves ltr fallback & extra-slot width', () => {
  const slots6 = getShopSlotCounts('mode_multi_hard', 4); // total: 6
  const slots5 = getShopSlotCounts('mode_multi_hard', 3); // total: 5
  const slots4 = getShopSlotCounts('mode_multi_hard', 1); // total: 4

  // 1. Real Match 1 (LEVEL IV, 6 slots, slot 5 bought/NO INFO omitted):
  // 乌啾@0 -> visual 5, 真理@1 -> 4, 铸铁@2 -> 3, 折桠@3 -> 2, 灵巧涡轮手套@4 -> 1
  const match1Res = resolveVisualShopSlots(
    [
      makeGood({ kind: 'operator', slot: 0, name: '乌啾' }),
      makeGood({ kind: 'operator', slot: 1, name: '真理' }),
      makeGood({ kind: 'operator', slot: 2, name: '铸铁' }),
      makeGood({ kind: 'operator', slot: 3, name: '折桠' }),
      makeGood({ kind: 'equip', slot: 4, name: '灵巧涡轮手套' }),
    ],
    slots6,
    0,
    'auto',
    null,
  );
  assert.equal(match1Res.nextHint, null);
  assert.deepEqual(
    match1Res.items.map(i => [i.good.name, i.visualSlot]),
    [['灵巧涡轮手套', 1], ['折桠', 2], ['铸铁', 3], ['真理', 4], ['乌啾', 5]],
  );

  // 2. Real Match 2 (R2 LEVEL II, 5 slots, slot 4 bought/NO INFO omitted):
  // 烈夏@0 -> 5, 杰克@1 -> 4, 陨星@2 -> 3, 虹彩活血饮料@3 -> 2
  const match2Res = resolveVisualShopSlots(
    [
      makeGood({ kind: 'operator', slot: 0, name: '烈夏' }),
      makeGood({ kind: 'operator', slot: 1, name: '杰克' }),
      makeGood({ kind: 'operator', slot: 2, name: '陨星' }),
      makeGood({ kind: 'equip', slot: 3, name: '虹彩活血饮料' }),
    ],
    slots5,
    0,
    'auto',
    null,
  );
  assert.deepEqual(
    match2Res.items.map(i => [i.good.name, i.visualSlot]),
    [['虹彩活血饮料', 2], ['陨星', 3], ['杰克', 4], ['烈夏', 5]],
  );

  // 3. Real Match 3 (R5 LEVEL III, 5 slots full):
  // 忍冬@0 -> 5, 星源@1 -> 4, 霜叶@2 -> 3, 耶拉@3 -> 2, 迅捷作战粮@4 -> 1
  const match3Res = resolveVisualShopSlots(
    [
      makeGood({ kind: 'operator', slot: 0, name: '忍冬' }),
      makeGood({ kind: 'operator', slot: 1, name: '星源' }),
      makeGood({ kind: 'operator', slot: 2, name: '霜叶' }),
      makeGood({ kind: 'operator', slot: 3, name: '耶拉' }),
      makeGood({ kind: 'equip', slot: 4, name: '迅捷作战粮' }),
    ],
    slots5,
    0,
    'auto',
    null,
  );
  assert.deepEqual(
    match3Res.items.map(i => [i.good.name, i.visualSlot]),
    [['迅捷作战粮', 1], ['耶拉', 2], ['霜叶', 3], ['星源', 4], ['忍冬', 5]],
  );

  // 4. Explicit rtl matches auto identically; sparse shelf after buying cards stays anchored
  const rtlSparse = resolveVisualShopSlots(
    [makeGood({ kind: 'operator', slot: 0, name: 'A' }), makeGood({ kind: 'equip', slot: 4, name: 'E' })],
    slots5,
    0,
    'rtl',
    null,
  );
  assert.deepEqual(rtlSparse.items.map(i => [i.good.name, i.visualSlot]), [['E', 1], ['A', 5]]);

  // 5. Manual ltr compatibility fallback maps 0..N-1 left-to-right starting at effectiveFirstVisual
  const ltrFallback = resolveVisualShopSlots(
    [
      makeGood({ kind: 'equip', slot: 0, name: 'E' }),
      makeGood({ kind: 'operator', slot: 1, name: 'A' }),
      makeGood({ kind: 'operator', slot: 2, name: 'B' }),
      makeGood({ kind: 'operator', slot: 3, name: 'C' }),
    ],
    slots4,
    0,
    'ltr',
    null,
  );
  assert.deepEqual(
    ltrFallback.items.map(i => [i.good.name, i.visualSlot]),
    [['E', 2], ['A', 3], ['B', 4], ['C', 5]],
  );

  // 6. Extra-slot shelf (Lv3 normally 5 slots, expanded to 6 via slot 5):
  // computeEffectiveTotalSlots expands to 6 and buildGameOverlayPayload remembers 6 after slot 5 is bought mid-refresh!
  const bonus6Goods = [
    makeGood({ kind: 'operator', slot: 0, name: 'A' }),
    makeGood({ kind: 'operator', slot: 1, name: 'B' }),
    makeGood({ kind: 'operator', slot: 2, name: 'C' }),
    makeGood({ kind: 'operator', slot: 3, name: 'D' }),
    makeGood({ kind: 'operator', slot: 4, name: 'F' }),
    makeGood({ kind: 'equip', slot: 5, name: 'E' }),
  ];
  assert.equal(computeEffectiveTotalSlots(bonus6Goods, slots5, 0), 6);

  resetSlotLayoutHintCache();
  const baseRefreshReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    shopGoods: [
      { kind: 'operator', slot: 0, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
      { kind: 'operator', slot: 1, price: 2, frozen: false, char_id: 'char_237_gravel', name: '砾', tier: 2 },
      { kind: 'operator', slot: 2, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
      { kind: 'operator', slot: 3, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
      { kind: 'operator', slot: 4, price: 1, frozen: false, char_id: 'char_4080_lin', name: '林', tier: 5 },
      { kind: 'equip', slot: 5, price: 6, frozen: false, trap_id: 'trap_1155_acarm155', name: '终极维式重锤', tier: 6 },
    ],
  });
  const firstPayload = buildGameOverlayPayload({
    report: baseRefreshReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets: [{ id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' }],
    productMode: 'full',
  });
  assert.equal(firstPayload.totalSlots, 6);

  // Now slot 5 is bought mid-refresh (only slots 0..4 remain) -> totalSlots MUST remain 6 so LEVEL box doesn't overlap slot 0
  const afterBuySlot5Report = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    shopGoods: [
      { kind: 'operator', slot: 0, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
      { kind: 'operator', slot: 1, price: 2, frozen: false, char_id: 'char_237_gravel', name: '砾', tier: 2 },
      { kind: 'operator', slot: 2, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
      { kind: 'operator', slot: 3, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
      { kind: 'operator', slot: 4, price: 1, frozen: false, char_id: 'char_4080_lin', name: '林', tier: 5 },
    ],
  });
  const afterBuyPayload = buildGameOverlayPayload({
    report: afterBuySlot5Report,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets: [{ id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' }],
    productMode: 'full',
  });
  assert.equal(afterBuyPayload.totalSlots, 6);
  resetSlotLayoutHintCache();
  const observe = (report: BattleReport, sessionKey = 'A', live = true) => buildGameOverlayPayload({
    sessionKey, report, live, prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, enabled: false }, targets: [],
  });
  assert.equal(observe(baseRefreshReport, 'A', false).active, false);
  assert.equal(observe(afterBuySlot5Report).totalSlots, 5);
  assert.equal(observe(baseRefreshReport).active, false);
  assert.equal(observe(afterBuySlot5Report).totalSlots, 6);
  assert.equal(observe(afterBuySlot5Report, 'B').totalSlots, 5);
  assert.equal(observe({ ...afterBuySlot5Report, self: 2, lineups: { 2: afterBuySlot5Report.lineups![1] } }).totalSlots, 5);
  for (const productMode of ['full', 'telemetry'] as const) {
    for (const slotOrderMode of ['auto', 'rtl', 'ltr'] as const) {
      resetSlotLayoutHintCache();
      const render = (report: BattleReport) => buildGameOverlayPayload({
        productMode, report, live: true, prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, slotOrderMode },
        targets: [{ id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' }],
      });
      for (const frame of [render(baseRefreshReport), render(afterBuySlot5Report)]) {
        assert.equal(frame.totalSlots, 6);
        assert.equal(frame.shopMarkers.find(item => item.name === '风絮')?.visualSlot, slotOrderMode === 'ltr' ? 0 : 5);
      }
    }
  }
  resetSlotLayoutHintCache();
});

// ============================================================================
// 2. shopTargetStore.ts
// ============================================================================

test('deriveCompShopTargets strictly returns empty when hasExplicitComp=false or Lite mode', () => {
  const comp = makeSampleComp();
  assert.deepEqual(
    deriveCompShopTargets({ comp, hasExplicitComp: false, round: 3, productMode: 'full' }),
    [],
  );
  assert.deepEqual(
    deriveCompShopTargets({ comp, hasExplicitComp: true, round: 3, productMode: 'telemetry' }),
    [],
  );
});

test('deriveCompShopTargets derives key/track/hold ops, lookahead cores, bans, and longest-first equips', () => {
  const comp = makeSampleComp();
  const workshopLineup: WorkshopLineup = {
    id: 'ws-1',
    schemaVersion: 1,
    seasonId: 'V3_1_1',
    title: comp.title,
    category: '进阶公式',
    strategist: '',
    strategistNote: '',
    summary: { build: '', tempo: '', gear: '', referenceImageUrl: '' },
    alliances: [],
    stages: [
      {
        id: 'stage-1',
        name: '前期',
        startRound: 1,
        endRound: 4,
        recommendedLevel: 2,
        stageNote: '',
        gearNote: '',
        units: [
          { opId: '风絮', tier: 2, skill: 2, elite: 2, isCore: true, equips: [], note: '' },
          { opId: '砾', tier: 2, skill: 2, elite: 1, isCore: false, equips: [], note: '' },
          { opId: '拜松', tier: 2, skill: 2, elite: 0, isCore: false, equips: [], note: '' },
        ],
      },
    ],
    prepZone: [],
    rounds: [],
    mapPositions: {},
    updatedAt: '2026-01-01T00:00:00Z',
  };

  // Round 3 (2本 -> lookaheadMaxTier=4): active phase is 前期 (1~4回合); 仇白 (T4) is in phase 2 (lookahead critical/主C -> key)
  // Ban 折桠 via bannedCovenants ['乌萨斯', '不屈'] and ban 拜松 via bannedOperators
  const targets = deriveCompShopTargets({
    comp,
    hasExplicitComp: true,
    round: 3,
    liveShopLevel: 2,
    workshopLineup,
    bannedCovenants: ['乌萨斯', '不屈'],
    bannedOperators: ['拜松'],
    productMode: 'full',
  });

  const byName = new Map(targets.map(t => [t.name, t]));
  assert.equal(byName.get('风絮')?.mode, 'key');
  assert.equal(byName.get('仇白')?.mode, 'key'); // later-phase lookahead core (T4 <= 4)!
  assert.equal(byName.get('砾')?.mode, 'hold'); // WorkshopUnit.elite === 1 & 卡普挂件!
  assert.equal(byName.has('拜松'), false); // excluded via bannedOperators
  assert.equal(byName.has('折桠'), false); // excluded via completely blocked covenants (乌萨斯 + 不屈)

  // At 2本 (lookaheadMaxTier=4), Tier 6 终极维式重锤 from comp-wide equipmentTips is deferred, while T3/T2 equips are active
  assert.equal(byName.has('终极维式重锤'), false);
  assert.equal(byName.has('维式重锤'), false);
  assert.equal(byName.get('精准狙击镜')?.mode, 'key');
  assert.equal(byName.get('萨尔贡浓茶')?.mode, 'track');
  assert.ok(targets.filter(t => t.kind === 'equip').length <= 4);

  // HUD 直接传入配装简报时，超本重锤同样不占名额；散件不能额外推导出同构体。
  const bans = { bannedCovenants: ['乌萨斯', '不屈'], bannedOperators: ['拜松'] };
  const { featuredLoadouts } = buildStaticCompGuideTacticalBrief({
    comp, phaseIndex: 0, bans, evaluation: evaluateCompUnderBans(comp, bans),
  });
  const hudTargets = deriveCompShopTargets({
    comp, hasExplicitComp: true, round: 3, liveShopLevel: 2, workshopLineup, featuredLoadouts, ...bans,
  });
  assert.deepEqual(hudTargets.filter(t => t.kind === 'equip'), targets.filter(t => t.kind === 'equip'));
  assert.ok(featuredLoadouts.every(item => item.kind === 'equip'));

  // At Phase 2 / Round 5 (4本 -> lookaheadMaxTier=6), longest-name-first equip matching pulls 终极维式重锤 without 维式重锤
  const phase2Targets = deriveCompShopTargets({
    comp,
    hasExplicitComp: true,
    round: 5,
    liveShopLevel: 4,
    productMode: 'full',
  });
  const byNameP2 = new Map(phase2Targets.map(t => [t.name, t]));
  assert.equal(byNameP2.get('终极维式重锤')?.mode, 'key');
  assert.equal(byNameP2.has('维式重锤'), false);
});

test('deriveCompShopTargets stage-scopes 3-phase comps (速五乌萨斯 style), respects 卡普通 notes without workshopLineup, and orders current-field first', () => {
  const ursusComp: MetaCompGuide = makeSampleComp({
    id: 'plaza-ursus-fast5',
    title: '速五乌萨斯 · 塔露拉冻河核心',
    coverOps: ['塔露拉', '冻河', '怒潮凛冬', '乌啾'],
    banPolicy: { criticalOperators: ['塔露拉', '冻河'], coreCovenants: ['乌萨斯'], strictCoreOnly: true },
    equipmentTips: ['后期塔露拉转职变形同构体，终局带终极维式重锤。', '终局 · 冻河：虹彩活血饮料'],
    phases: [
      {
        phaseName: '前期过渡',
        rounds: '1~3回合',
        shopTier: '二本',
        covenantTarget: '3乌萨斯',
        fieldOperators: [
          { name: '折桠', tier: 'I', role: '核心' },
          { name: '真理', tier: 'II', role: '核心' },
          { name: '烈夏', tier: 'I', role: '上阵' },
          { name: '深靛', tier: 'I', role: '上阵', note: '2技能 · 卡普通' },
        ],
        benchOperators: [{ name: '铸铁', tier: 'II', note: '过渡' }],
        keyActions: ['前期保血，不要买虹彩活血饮料'],
      },
      {
        phaseName: '中期速四',
        rounds: '4~7回合',
        shopTier: '四本',
        covenantTarget: '5乌萨斯',
        fieldOperators: [
          { name: '折桠', tier: 'I', role: '上阵' },
          { name: '真理', tier: 'II', role: '上阵' },
          { name: '乌啾', tier: 'III', role: '核心' },
          { name: '仇白', tier: 'IV', role: '主C' },
        ],
        benchOperators: [],
        keyActions: [],
      },
      {
        phaseName: '终局大成',
        rounds: '8~15回合',
        shopTier: '六本',
        covenantTarget: '7乌萨斯',
        fieldOperators: [
          { name: '塔露拉', tier: 'VI', role: '主C' },
          { name: '冻河', tier: 'V', role: '核心' },
          { name: '怒潮凛冬', tier: 'V', role: '核心' },
          { name: '魔王', tier: 'VI', role: '核心' },
          { name: '乌啾', tier: 'III', role: '上阵' },
        ],
        benchOperators: [],
        keyActions: [],
      },
    ],
    roundPace: [
      { round: 1, tier: 1, action: '1本稳血' },
      { round: 2, tier: 2, action: '2本找过渡' },
      { round: 4, tier: 4, action: '速4本' },
      { round: 8, tier: 6, action: '6本找塔露拉' },
    ],
  });

  // Round 2 at 2本 (NO workshopLineup passed!) -> lookaheadMaxTier = 4
  const r2Targets = deriveCompShopTargets({
    comp: ursusComp,
    hasExplicitComp: true,
    round: 2,
    liveShopLevel: 2,
    productMode: 'full',
  });
  const r2Names = r2Targets.map(t => t.name);
  const r2ByName = new Map(r2Targets.map(t => [t.name, t]));

  // Current-phase field ops MUST appear FIRST (key -> track/hold) before lookahead ops
  assert.deepEqual(r2Names.slice(0, 4), ['折桠', '真理', '烈夏', '深靛']);
  // 深靛 has '卡普通' in note -> mode === 'hold' EVEN WITHOUT workshopLineup!
  assert.equal(r2ByName.get('深靛')?.mode, 'hold');
  // Phase-2 T3 乌啾 & T4 仇白 are kept as lookahead cores
  assert.equal(r2ByName.get('乌啾')?.mode, 'key');
  assert.equal(r2ByName.get('仇白')?.mode, 'key');
  // Phase-3 T5/T6 endgame units & T6 变形同构体 MUST be excluded at R2 2本
  for (const blocked of ['塔露拉', '冻河', '怒潮凛冬', '魔王', '变形同构体', '终极维式重锤']) {
    assert.equal(r2ByName.has(blocked), false, `${blocked} must NOT appear at R2 2本`);
  }

  // Verify holding 2 normal 深靛 in shop produces '勿合' (NEVER '★ 差1精锐')
  const holdPayload = buildGameOverlayPayload({
    report: makeLiveReport({
      livePhase: 'prep',
      shopLevel: 2,
      deployed: [
        { char_id: 'char_469_indigo', name: '深靛', tier: 1, is_golden: false },
        { char_id: 'char_469_indigo', name: '深靛', tier: 1, is_golden: false },
      ],
      shopGoods: [
        { kind: 'operator', slot: 0, price: 1, frozen: false, char_id: 'char_469_indigo', name: '深靛', tier: 1 },
      ],
    }),
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, autoTriple: true },
    targets: r2Targets,
    hasExplicitComp: true,
    comp: ursusComp,
    round: 2,
    productMode: 'full',
  });
  assert.equal(holdPayload.shopMarkers[0]?.tier, 'hold');
  assert.equal(holdPayload.shopMarkers[0]?.badge, '勿合');

  // Once at Phase 2 / Round 5 (4本 -> lookaheadMaxTier = 6), Phase-3 cores & 变形同构体 unlock!
  const r5Targets = deriveCompShopTargets({
    comp: ursusComp,
    hasExplicitComp: true,
    round: 5,
    liveShopLevel: 4,
    productMode: 'full',
  });
  const r5Names = new Set(r5Targets.map(t => t.name));
  for (const endgame of ['塔露拉', '冻河', '怒潮凛冬', '魔王', '变形同构体']) {
    assert.equal(r5Names.has(endgame), true, `${endgame} should unlock at Phase 2 / 4本`);
  }
});

test('deriveCompShopTargets drops sold Phase-1 transition units at Phase 2, caps equips <= 4, and excludes hideInShop weapons', () => {
  const comp = makeSampleComp({
    coverOps: ['拜松', '仇白'], // 拜松 ONLY appears in Phase 1; 仇白 appears in Phase 2
    banPolicy: { criticalOperators: ['拜松', '仇白'], coreCovenants: ['炎'], strictCoreOnly: true },
    equipmentTips: [
      '备选装备：终极维式重锤、精准狙击镜、炎国短刀、萨尔贡浓茶、动能轰击弩、谢拉格不融冰、不屈弹射器。',
    ],
    phases: [
      {
        phaseName: '前期过渡',
        rounds: '1~4回合',
        shopTier: '二本',
        covenantTarget: '3炎',
        fieldOperators: [
          { name: '拜松', tier: 'II', role: '前期过渡' },
          { name: '风絮', tier: 'II', role: '核心输出' },
        ],
        benchOperators: [],
        keyActions: [],
      },
      {
        phaseName: '中期成型',
        rounds: '5~10回合',
        shopTier: '四本',
        covenantTarget: '3炎',
        fieldOperators: [
          { name: '风絮', tier: 'II', role: '核心', note: '带炎国短刀' },
          { name: '仇白', tier: 'IV', role: '主C', note: '带动能轰击弩' },
        ],
        benchOperators: [],
        keyActions: [],
      },
    ],
  });

  // At Round 6 (Phase 2): Phase-1-only 拜松 must NOT be re-added even though listed in coverOps/criticalOperators
  const phase2Targets = deriveCompShopTargets({
    comp,
    hasExplicitComp: true,
    round: 6,
    productMode: 'full',
  });
  const opNames = phase2Targets.filter(t => t.kind === 'operator').map(t => t.name);
  const equips = phase2Targets.filter(t => t.kind === 'equip');
  assert.equal(opNames.includes('拜松'), false, 'Phase-1-only transition unit must not be re-added at Phase 2');
  assert.equal(opNames.includes('仇白'), true);
  assert.equal(opNames.includes('风絮'), true);
  assert.ok(equips.length > 0 && equips.length <= 4, `derived equips must be capped <= 4, got ${equips.length}`);

  // hideInShop weapons are strictly excluded from both featuredLoadouts and text scan
  const sampleWeapon = PACT_WEAPONS.find(w => w.name.replace(/★$/, '').trim() === '终极维式重锤')!;
  const prevHide = sampleWeapon.hideInShop;
  sampleWeapon.hideInShop = true;
  try {
    const filtered = deriveCompShopTargets({
      comp,
      hasExplicitComp: true,
      round: 6,
      productMode: 'full',
    });
    assert.equal(filtered.some(t => t.name === '终极维式重锤'), false, 'hideInShop weapon must never be derived');
    assert.equal(filtered.some(t => t.name === '维式重锤'), false, 'hidden weapon name must still consume text to prevent substring match');
  } finally {
    sampleWeapon.hideInShop = prevHide;
  }
});

test('shopTargetStore syncs localStorage, custom events, presets, mute overrides, and deck wishlist', () => {
  withMockBrowser((events) => {
    const report = makeLiveReport({
      deployed: [
        { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
        { char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: true },
      ],
    });
    const matchKey = buildDeckMatchKey(report);
    const compEntries: ShopTargetEntry[] = [
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' },
      { id: 'char_4088_hodrer', kind: 'operator', name: '仇白', tier: 4, mode: 'track' },
    ];
    const compIds = new Set(compEntries.map(e => e.id));

    // Toggle custom op -> updates store + match wishlist + dispatches custom event
    toggleShopTargetEntry(
      { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1 },
      { matchKey, compDerivedIds: compIds },
    );
    assert.ok(events.includes(SHOP_TARGETS_CHANGE_EVENT));
    assert.ok(readPersistedWishlist(matchKey, true).chars.includes('char_143_ghost'));

    // Cycle mode track -> key -> hold -> track
    const ghostEntry = readShopTargetUserState().customEntries.find(e => e.id === 'char_143_ghost')!;
    assert.equal(ghostEntry.mode, 'track');
    cycleShopTargetMode(ghostEntry, { matchKey });
    assert.equal(readShopTargetUserState().customEntries.find(e => e.id === 'char_143_ghost')?.mode, 'key');
    cycleShopTargetMode({ ...ghostEntry, mode: 'key' }, { matchKey });
    assert.equal(readShopTargetUserState().customEntries.find(e => e.id === 'char_143_ghost')?.mode, 'hold');

    // Mute a comp-derived target
    removeOrMuteShopTarget(compEntries[1], { matchKey, isCompDerived: true });
    assert.ok(readShopTargetUserState().mutedIds.includes('char_4088_hodrer'));

    // Star an equip directly in DeckPool wishlist -> appears in mergeShopTargets automatically
    writePersistedWishlist(matchKey, {
      chars: readPersistedWishlist(matchKey, true).chars,
      traps: ['trap_1155_acarm155'],
    });
    const merged = mergeShopTargets(
      compEntries,
      readShopTargetUserState(),
      readPersistedWishlist(matchKey, true),
      report,
    );
    assert.equal(merged.some(m => m.id === 'char_4088_hodrer'), false); // muted
    assert.equal(merged.find(m => m.id === 'char_4110_delphn')?.source, 'comp');
    assert.equal(merged.find(m => m.id === 'char_143_ghost')?.mode, 'hold');
    assert.equal(merged.find(m => m.id === 'trap_1155_acarm155')?.source, 'wishlist');

    // Save & apply preset + covenant
    toggleShopTargetCovenant('炎');
    const savedState = saveShopTargetPreset('测试方案', merged, readShopTargetUserState().covenants);
    assert.equal(savedState.presets.length, 1);
    const presetId = savedState.presets[0].id;
    clearAllShopTargets(matchKey);
    assert.equal(readShopTargetUserState().customEntries.length, 0);
    assert.equal(readShopTargetUserState().covenants.length, 0);
    applyShopTargetPreset(presetId, matchKey);
    assert.deepEqual(readShopTargetUserState().covenants, ['炎']);
    assert.ok(readShopTargetUserState().customEntries.length >= 2);

    // Track non-golden board operators in live Freestyle writes to per-match wishlist ONLY (zero leak into permanent customEntries!)
    clearAllShopTargets(matchKey);
    const tracked = trackBoardNonGoldenOperators(report, { matchKey, nonGoldenOnly: true });
    assert.deepEqual(tracked.customEntries, []);
    assert.deepEqual(readPersistedWishlist(matchKey, true).chars, ['char_4110_delphn']);

    // Cycling a wishlist-only operator updates wishlist.modes WITHOUT promoting into permanent customEntries
    const wishEntry: ShopTargetEntry = { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'track' };
    cycleShopTargetMode(wishEntry, { matchKey });
    assert.deepEqual(readShopTargetUserState().customEntries, []);
    assert.equal(readPersistedWishlist(matchKey, true).modes?.char_4110_delphn, 'key');
    const mergedWishKey = mergeShopTargets([], readShopTargetUserState(), readPersistedWishlist(matchKey, true), report);
    assert.equal(mergedWishKey.find(m => m.id === 'char_4110_delphn')?.mode, 'key');

    // Removing a wishlist-only operator removes it from wishlist & modes cleanly
    removeOrMuteShopTarget(wishEntry, { matchKey });
    assert.deepEqual(readPersistedWishlist(matchKey, true), { chars: [], traps: [] });

    // Match #2 starts with zero cross-match contamination from Match #1's board tracking
    const match2Key = '9002:mode_multi_hard:';
    const mergedMatch2 = mergeShopTargets([], readShopTargetUserState(), readPersistedWishlist(match2Key, true), report);
    assert.deepEqual(mergedMatch2, []);

    // Comp mode trackBoardNonGoldenOperators preserves existing key & hold without downgrading to track
    const compReport = makeLiveReport({
      deployed: [
        { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
        { char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false },
      ],
      bench: [
        { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false },
      ],
    });
    const compBase: ShopTargetEntry[] = [
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' },
      { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2, mode: 'hold' },
    ];
    const afterCompTrack = trackBoardNonGoldenOperators(compReport, {
      matchKey,
      nonGoldenOnly: true,
      compId: 'comp-preserve',
      existingCompEntries: compBase,
    });
    // Only extra transitional unit 幽灵鲨 added to compOverrides; 风絮 & 砾 keep key/hold!
    assert.deepEqual(afterCompTrack.compOverrides?.['comp-preserve']?.customEntries.map(e => e.name), ['幽灵鲨']);
    const mergedCompPreserved = mergeShopTargets(compBase, afterCompTrack, null, compReport, {
      hasExplicitComp: true,
      compId: 'comp-preserve',
    });
    assert.equal(mergedCompPreserved.find(m => m.name === '风絮')?.mode, 'key');
    assert.equal(mergedCompPreserved.find(m => m.name === '砾')?.mode, 'hold');
    assert.equal(mergedCompPreserved.find(m => m.name === '幽灵鲨')?.mode, 'track');
  });
});

test('buildGameOverlayPayload enforces prep gate, autoTriple, stopOnGold, hold, covenant, and upgradeTargetLevel', () => {
  resetSlotLayoutHintCache();
  const comp = makeSampleComp();

  const shopGoods = [
    { kind: 'operator', slot: 0, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
    { kind: 'operator', slot: 1, price: 2, frozen: false, char_id: 'char_237_gravel', name: '砾', tier: 2 },
    { kind: 'operator', slot: 2, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
    { kind: 'operator', slot: 3, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
    { kind: 'equip', slot: 4, price: 6, frozen: false, trap_id: 'trap_1155_acarm155', name: '终极维式重锤', tier: 6 },
  ];

  const targets: ShopTargetEntry[] = [
    { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'track' }, // owns 2 normal -> triple!
    { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2, mode: 'hold' },    // owns 2 normal -> 卡普·勿合!
    { id: 'char_4088_hodrer', kind: 'operator', name: '仇白', tier: 4, mode: 'key' },  // owns 1 golden -> suppressed!
    { id: 'trap_1155_acarm155', kind: 'equip', name: '终极维式重锤', tier: 6, mode: 'key' },
  ];

  // 1. Strictly inactive during battle phase
  const battleReport = makeLiveReport({ livePhase: 'battle', shopLevel: 3, shopGoods });
  const battlePayload = buildGameOverlayPayload({
    report: battleReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets,
    covenants: ['阿戈尔'],
    hasExplicitComp: true,
    comp,
    round: 5,
    productMode: 'full',
  });
  assert.equal(battlePayload.active, false);
  assert.deepEqual(battlePayload.shopMarkers, []);
  assert.equal(battlePayload.upgradeTargetLevel, null);

  // 2. Active during prep phase with full marker logic
  const prepReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    shopGoods,
    deployed: [
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
      { char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false },
      { char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: true },
    ],
    bench: [
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
      { char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false },
    ],
  });

  const payload = buildGameOverlayPayload({
    report: prepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets,
    covenants: ['阿戈尔'],
    hasExplicitComp: true,
    comp,
    round: 5, // recommendedTier = 4 > liveShopLevel = 3
    productMode: 'full',
  });

  assert.equal(payload.active, true);
  assert.equal(payload.totalSlots, 5);
  assert.equal(payload.upgradeTargetLevel, null);

  const byName = new Map(payload.shopMarkers.map(m => [m.name, m]));
  // Standard right-to-left mapping (visualSlot = 5 - slot):
  // slot 4 (终极维式重锤) -> visual 1, slot 0 (风絮) -> 5, slot 1 (砾) -> 4, slot 2 (仇白) -> 3, slot 3 (幽灵鲨) -> 2
  assert.equal(byName.get('终极维式重锤')?.visualSlot, 1);
  assert.equal(byName.get('终极维式重锤')?.tier, 'key');
  assert.equal(byName.get('终极维式重锤')?.badge, '★ 核心');

  // 风絮: 2 normal copies + autoTriple -> triple! (tier 4 locked at shopLevel 3 -> no prob suffix)
  assert.equal(byName.get('风絮')?.visualSlot, 5);
  assert.equal(byName.get('风絮')?.tier, 'triple');
  assert.equal(byName.get('风絮')?.badge, '★ 差1精锐');
  assert.equal(byName.get('风絮')?.subtag, '已有2 · 余6/16');

  // 砾: 2 normal copies + mode='hold' -> hold guard! (tier 2 unlocked at shopLevel 3 -> includes prob)
  const gravelOp = prepReport.deckPool!.operators.find(o => o.name === '砾')!;
  const gravelPct = verifiedRollPct(computeOperatorOdds(prepReport.deckPool!, gravelOp, 3));
  assert.equal(byName.get('砾')?.visualSlot, 4);
  assert.equal(byName.get('砾')?.tier, 'hold');
  assert.equal(byName.get('砾')?.badge, '勿合');
  assert.equal(byName.get('砾')?.subtag, `已有2 · 余8/14 · ${gravelPct}%`);

  // 仇白: already golden + stopOnGold=true -> suppressed!
  assert.equal(byName.has('仇白'), false);

  // 幽灵鲨: non-targeted, non-banned, non-golden sharing 阿戈尔 -> covenant transition!
  const ghostOp = prepReport.deckPool!.operators.find(o => o.name === '幽灵鲨')!;
  const ghostPct = verifiedRollPct(computeOperatorOdds(prepReport.deckPool!, ghostOp, 3));
  assert.equal(byName.get('幽灵鲨')?.visualSlot, 2);
  assert.equal(byName.get('幽灵鲨')?.tier, 'covenant');
  assert.equal(byName.get('幽灵鲨')?.badge, '凑·阿戈尔');
  assert.equal(byName.get('幽灵鲨')?.subtag, `余9/12 · ${ghostPct}%`);

  // 2b. special_prep phase MUST ALSO activate overlay (e.g. bonus/event prep phases)
  const specialPrepReport = makeLiveReport({ livePhase: 'special_prep', shopLevel: 3, shopGoods });
  const specialPrepPayload = buildGameOverlayPayload({
    report: specialPrepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets,
    productMode: 'full',
  });
  assert.equal(specialPrepPayload.active, true);
  assert.ok(specialPrepPayload.shopMarkers.length > 0);

  // 3. Lite mode never emits upgradeTargetLevel
  const litePayload = buildGameOverlayPayload({
    report: prepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets,
    covenants: ['阿戈尔'],
    hasExplicitComp: true,
    comp,
    round: 5,
    productMode: 'telemetry',
  });
  assert.equal(litePayload.upgradeTargetLevel, null);
});

test('Full 跟打下目标外、目标内和盟约对子均优先差1精锐', () => {
  resetSlotLayoutHintCache();
  const prepReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    deployed: [
      { char_id: 'char_4046_ebnhlz', name: '星源', tier: 2, is_golden: false },
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
      { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false },
    ],
    bench: [
      { char_id: 'char_4046_ebnhlz', name: '星源', tier: 2, is_golden: false },
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
      { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: false },
    ],
    shopGoods: [
      { kind: 'operator', slot: 0, price: 2, frozen: false, char_id: 'char_4046_ebnhlz', name: '星源', tier: 2 },
      { kind: 'operator', slot: 1, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
      { kind: 'operator', slot: 2, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
    ],
    deckOperators: [
      { char_id: 'char_4046_ebnhlz', name: '星源', tier: 2, bonds: ['columbiaShip'], total_copies: 14, remaining: 10, taken_total: 4, taken_by: { 1: 2 }, in_shop_seats: [1] },
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, bonds: ['yanShip', 'skillfulShip'], total_copies: 16, remaining: 6, taken_total: 10, taken_by: { 1: 2 }, in_shop_seats: [1] },
      { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, bonds: ['egirShip', 'indomShip'], total_copies: 12, remaining: 9, taken_total: 3, taken_by: { 1: 2 }, in_shop_seats: [1] },
    ],
  });

  const payload = buildGameOverlayPayload({
    report: prepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, autoTriple: true },
    targets: [
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'track' },
    ],
    covenants: ['阿戈尔'],
    hasExplicitComp: true,
    productMode: 'full',
  });

  const byName = new Map(payload.shopMarkers.map(m => [m.name, m]));
  assert.equal(byName.get('星源')?.tier, 'triple');
  assert.equal(byName.get('星源')?.badge, '★ 差1精锐');
  // Targeted 2-copy 风絮 IS upgraded to triple!
  assert.equal(byName.get('风絮')?.tier, 'triple');
  assert.equal(byName.get('风絮')?.badge, '★ 差1精锐');
  // Selected-covenant 2-copy 幽灵鲨 IS upgraded to triple!
  assert.equal(byName.get('幽灵鲨')?.tier, 'triple');
  assert.equal(byName.get('幽灵鲨')?.badge, '★ 差1精锐');
});

test('Full 手动移除的禁选不会被战报名称、ID 或旧盟约加回，Lite 与真实队伍锁定仍受限', () => {
  const unit = { char_id: 'char_237_gravel', name: '砾', tier: 2, bonds: ['yanShip'] };
  const shopGoods = [{ ...unit, kind: 'operator', slot: 0, price: 2, frozen: false }];
  const report = { ...makeLiveReport({ shopGoods, deployed: [unit], bench: [unit] }),
    bannedCovenants: ['炎'], bannedOperators: [unit.name], bannedCharIds: [unit.char_id] };
  const params = { report, live: true, prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, enabled: true },
    targets: [], productMode: 'full' as const, bannedCovenants: [], bannedOperators: [] };
  assert.deepEqual(effectiveShopBans(report, [], []), { bannedCovenants: [], bannedOperators: [], bannedCharIds: [] });
  assert.equal(buildGameOverlayPayload(params).shopMarkers[0]?.tier, 'triple');
  assert.equal(buildGameOverlayPayload({ ...params, productMode: 'telemetry' }).active, false);
  assert.equal(buildGameOverlayPayload({ ...params, bannedOperators: undefined }).active, false);
  const unavailable = makeLiveReport({ shopGoods, bench: [unit],
    squad: [{ ...unit, chess_id: 'sq_1', is_banned: true }] });
  assert.equal(buildGameOverlayPayload({ ...params, report: unavailable }).active, false);
  assert.deepEqual(report.bannedCharIds, [unit.char_id]);
});

test('Full / Lite 场上和整备区动态追踪，独立开关不改自选，禁选、勿合、升金和卖出优先', () => {
  const unit = { char_id: 'char_237_gravel', name: '砾', tier: 2 };
  const golden = { ...unit, is_golden: true };
  const shopGoods = [{ ...unit, kind: 'operator', slot: 0, price: 2, frozen: false }];
  const single = makeLiveReport({ shopGoods, bench: [unit] });
  const pair = makeLiveReport({ shopGoods, deployed: [unit], bench: [unit] });
  const mixed = makeLiveReport({ shopGoods, deployed: [golden], bench: [unit] });
  const sold = makeLiveReport({ shopGoods });
  withMockBrowser(() => {
    assert.equal(readLocalShopOverlayPrefs().autoTrackBoardNonGold, true);
    writeLocalShopOverlayPrefs({ autoTrackBoardNonGold: false });
    assert.equal(normalizeShopOverlayPrefs({ autoTriple: true }, readLocalShopOverlayPrefs()).autoTrackBoardNonGold, false);
    const prefs = writeLocalShopOverlayPrefs({ autoTrackBoardNonGold: true });
    const before = readShopTargetUserState();
    for (const productMode of ['full', 'telemetry'] as const) {
      const base = {
        productMode, live: true, sessionKey: 'r5', round: 5, hasExplicitComp: false,
        targets: [], covenants: [], bannedCovenants: [], bannedOperators: [], covenantExcludedIds: [unit.char_id],
        prefs, report: single,
      };
      const first = buildGameOverlayPayload(base).shopMarkers[0];
      assert.equal(buildGameOverlayPayload(base).matchKey, base.sessionKey);
      assert.equal(buildGameOverlayPayload({ ...base, report: { ...single, bannedCovenants: ['炎'] },
        prefs: { ...prefs, enabled: false } }).matchKey, base.sessionKey);
      assert.equal(first.tier, 'track');
      assert.equal(first.badge, '场上追金');
      assert.match(first.subtag, /^已有1 · 余8\/14/);
      const off = { ...prefs, autoTrackBoardNonGold: false };
      assert.equal(buildGameOverlayPayload({ ...base, prefs: off }).active, false);
      assert.equal(buildGameOverlayPayload({ ...base, report: pair, prefs: off }).shopMarkers[0].tier, 'triple');
      assert.equal(buildGameOverlayPayload({ ...base, report: pair, prefs: { ...prefs, autoTriple: false } }).shopMarkers[0].badge, '场上追金');
      assert.equal(buildGameOverlayPayload({ ...base, report: pair, bannedOperators: ['砾'] }).active, false);
      assert.equal(buildGameOverlayPayload({ ...base, report: pair, prefs: { ...off, autoTriple: false } }).active, false);
      assert.equal(buildGameOverlayPayload({ ...base, report: mixed, prefs: { ...prefs, stopOnGold: false } }).active, false);
      assert.equal(buildGameOverlayPayload({ ...base, report: sold }).active, false);
      for (const mode of ['key', 'track', 'hold'] as const) {
        const targets: ShopTargetEntry[] = [{ id: unit.char_id, kind: 'operator', name: unit.name, tier: unit.tier, mode }];
        const explicit = buildGameOverlayPayload({ ...base, targets }).shopMarkers[0];
        assert.equal(explicit.tier, mode);
        assert.notEqual(explicit.badge, '场上追金');
        assert.equal(buildGameOverlayPayload({ ...base, targets, report: pair }).shopMarkers[0].tier, mode === 'hold' ? 'hold' : 'triple');
      }
    }
    assert.deepEqual(readShopTargetUserState(), before);
  });
});

test('comp-scoped overrides isolate comp targets from freestyle/wishlist and reset cleanly on comp enter/switch/re-select', () => {
  withMockBrowser(() => {
    const report = makeLiveReport({ livePhase: 'prep' });
    const matchKey = buildDeckMatchKey(report);

    // 1. Freestyle setup in picker: custom op 幽灵鲨 + covenant 阿戈尔 + DeckPool wishlist equip
    toggleShopTargetEntry(
      { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1 },
      { matchKey },
    );
    toggleShopTargetCovenant('阿戈尔');
    writePersistedWishlist(matchKey, { chars: ['char_143_ghost'], traps: ['trap_1155_acarm155'] });

    const compAEntries: ShopTargetEntry[] = [
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' },
      { id: 'char_4088_hodrer', kind: 'operator', name: '仇白', tier: 4, mode: 'track' },
    ];
    const compBEntries: ShopTargetEntry[] = [
      { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2, mode: 'key' },
    ];

    // 2. Entering Comp A merges ONLY Comp A's targets (ZERO freestyle 幽灵鲨 or DeckPool wishlist leakage!)
    const mergedAInitial = mergeShopTargets(
      compAEntries,
      readShopTargetUserState(),
      readPersistedWishlist(matchKey, true),
      report,
      { hasExplicitComp: true, compId: 'comp-a' },
    );
    assert.deepEqual(mergedAInitial.map(e => e.name), ['风絮', '仇白']);

    // 3. Editing inside Comp A writes ONLY to compOverrides['comp-a'] and NEVER pollutes freestyle/wishlist
    const compAIds = new Set(compAEntries.map(e => e.id));
    toggleShopTargetEntry(
      { id: 'char_4080_lin', kind: 'operator', name: '林', tier: 5 },
      { matchKey, compDerivedIds: compAIds, compId: 'comp-a' },
    );
    removeOrMuteShopTarget(compAEntries[1], { matchKey, isCompDerived: true, compId: 'comp-a' });
    toggleShopTargetCovenant('炎', { compId: 'comp-a' });

    const stateAfterA = readShopTargetUserState();
    assert.deepEqual(stateAfterA.customEntries.map(e => e.name), ['幽灵鲨']);
    assert.deepEqual(stateAfterA.covenants, ['阿戈尔']);
    assert.deepEqual(readPersistedWishlist(matchKey, true), { chars: ['char_143_ghost'], traps: ['trap_1155_acarm155'] });
    assert.deepEqual(stateAfterA.compOverrides?.['comp-a']?.customEntries.map(e => e.name), ['林']);
    assert.deepEqual(stateAfterA.compOverrides?.['comp-a']?.mutedIds, ['char_4088_hodrer']);
    assert.deepEqual(stateAfterA.compOverrides?.['comp-a']?.covenants, ['炎']);

    const mergedAEdited = mergeShopTargets(
      compAEntries,
      stateAfterA,
      readPersistedWishlist(matchKey, true),
      report,
      { hasExplicitComp: true, compId: 'comp-a' },
    );
    assert.deepEqual(mergedAEdited.map(e => e.name), ['风絮', '林']);

    // 4. Switching to Comp B sees clean Comp B (isolated from Comp A & freestyle)
    const mergedB = mergeShopTargets(
      compBEntries,
      stateAfterA,
      readPersistedWishlist(matchKey, true),
      report,
      { hasExplicitComp: true, compId: 'comp-b' },
    );
    assert.deepEqual(mergedB.map(e => e.name), ['砾']);

    // 5. Returning to picker (hasExplicitComp: false) preserves freestyle customEntries + wishlist!
    const mergedFreestyle = mergeShopTargets(
      [],
      stateAfterA,
      readPersistedWishlist(matchKey, true),
      report,
      { hasExplicitComp: false },
    );
    assert.deepEqual(mergedFreestyle.map(e => e.name), ['幽灵鲨', '终极维式重锤']);

    // 6. Transition reset helper triggers on picker->detail, compA->compB, and cancel->re-select, NOT on staying in compA
    assert.equal(resolveCompTransitionResetId({ showCompSync: false, compId: 'comp-a' }, { showCompSync: true, compId: 'comp-a' }), 'comp-a');
    assert.equal(resolveCompTransitionResetId({ showCompSync: true, compId: 'comp-a' }, { showCompSync: true, compId: 'comp-a' }), null);
    assert.equal(resolveCompTransitionResetId({ showCompSync: true, compId: 'comp-a' }, { showCompSync: true, compId: 'comp-b' }), 'comp-b');
    assert.equal(resolveCompTransitionResetId({ showCompSync: true, compId: 'comp-a' }, { showCompSync: false, compId: 'comp-a' }), null);

    // 7. resetCompTargetOverrides('comp-a') / resetShopTargetOverrides(matchKey, { compId: 'comp-a' }) clears Comp A ONLY
    resetShopTargetOverrides(matchKey, { compId: 'comp-a' });
    const afterReset = readShopTargetUserState();
    assert.equal(afterReset.compOverrides?.['comp-a'], undefined);
    assert.deepEqual(afterReset.customEntries.map(e => e.name), ['幽灵鲨']);
    assert.deepEqual(afterReset.covenants, ['阿戈尔']);
    assert.deepEqual(readPersistedWishlist(matchKey, true), { chars: ['char_143_ghost'], traps: ['trap_1155_acarm155'] });
    const mergedAClean = mergeShopTargets(
      compAEntries,
      afterReset,
      readPersistedWishlist(matchKey, true),
      report,
      { hasExplicitComp: true, compId: 'comp-a' },
    );
    assert.deepEqual(mergedAClean.map(e => e.name), ['风絮', '仇白']);
    // Idempotent when already empty
    assert.deepEqual(resetCompTargetOverrides('comp-a').customEntries.map(e => e.name), ['幽灵鲨']);
  });
});

// ============================================================================
// 3. SSR / Markup Rendering (GameOverlayApp, ShopTargetModal, ShopTargetInlineBar)
// ============================================================================

test('GameOverlayApp renders board+shop layers, all 5 marker tiers, upgrade box, and calibration wireframes', () => {
  const html = renderToStaticMarkup(
    createElement(GameOverlayApp, {
      initialPayload: buildDemoOverlayPayload(95),
      initialCalibrationPreview: true,
      initialViewport: { width: 1440, height: 900 },
      demoMode: true,
    }),
  );

  assert.match(html, /data-layer="board"/);
  assert.match(html, /data-layer="shop"/);
  assert.doesNotMatch(html, /data-dragging/);
  assert.match(html, /go-callout/);
  assert.match(html, /go-callout-badge/);
  assert.match(html, /go-callout-arrow/);
  assert.doesNotMatch(html, /go-callout-name/);
  assert.match(html, /★ 差1精锐/);
  assert.match(html, /★ 核心/);
  assert.match(html, /拿牌/);
  assert.match(html, /凑·炎/);
  assert.match(html, /勿合/);
  assert.doesNotMatch(html, /go-upgrade-frame|升 \d+ 本/);
  // All 5 card frames = 5 frames × 4 corners = 20 tactical L-brackets (upgrade frame removed)
  assert.equal((html.match(/go-corner /g) ?? []).length, 20);
  assert.match(html, /双区对齐校准预览 .* UI 95%/);
  // 1-based calibration slot labels: active 5-slot demo payload renders 卡槽 1..5 (NO 卡槽 0 / 槽0, NO LEVEL box)
  assert.doesNotMatch(html, /卡槽 0|槽0/);
  for (let slot = 1; slot <= 5; slot++) {
    assert.match(html, new RegExp(`卡槽 ${slot}`));
  }
  assert.doesNotMatch(html, />LEVEL</);

  for (const hide of [{ initialShopEnabled: false }, { initialShopUiVisible: false }]) {
    const preview = renderToStaticMarkup(createElement(GameOverlayApp, {
      ...hide, initialPayload: buildDemoOverlayPayload(95), demoMode: true, initialCalibrationPreview: true,
      initialViewport: { width: 1440, height: 900 },
    }));
    if (hide.initialShopUiVisible === false) {
      assert.doesNotMatch(preview, /卡槽 [1-6]/);
    } else assert.match(preview, /卡槽 5/);
    assert.doesNotMatch(preview, /go-callout|go-corner /);
  }

  // Standby / inactive calibration renders all 6 slots (卡槽 1..6) without any LEVEL upgrade box
  const standbyCalHtml = renderToStaticMarkup(
    createElement(GameOverlayApp, {
      initialPayload: null,
      demoMode: true,
      initialCalibrationPreview: true,
      initialViewport: { width: 1920, height: 1080 },
    }),
  );
  assert.doesNotMatch(standbyCalHtml, /卡槽 0|槽0/);
  for (let slot = 1; slot <= 6; slot++) {
    assert.match(standbyCalHtml, new RegExp(`卡槽 ${slot}`));
  }
  assert.doesNotMatch(standbyCalHtml, />LEVEL</);

  // P2-9: live prefs.uiScale MUST take priority over stale payload.uiScale so slider dragging updates in 0ms
  assert.equal(
    resolveOverlayEnvelopeUiScale({
      prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, uiScale: 92 },
      payload: buildDemoOverlayPayload(100),
    }),
    92,
  );
  assert.equal(
    resolveOverlayEnvelopeUiScale({
      payload: buildDemoOverlayPayload(96),
    }),
    96,
  );
  assert.equal(resolveOverlayEnvelopeUiScale({}), null);

  // Inactive payload renders zero card frames or upgrade boxes
  const inactiveHtml = renderToStaticMarkup(
    createElement(GameOverlayApp, {
      initialPayload: {
        matchKey: 'm1',
        active: false,
        shopMarkers: buildDemoOverlayPayload(100).shopMarkers,
        upgradeTargetLevel: 4,
        totalSlots: 5,
        uiScale: 100,
      },
      initialCalibrationPreview: false,
      initialViewport: { width: 1024, height: 700 },
    }),
  );
  assert.doesNotMatch(inactiveHtml, /go-card-frame/);
  assert.doesNotMatch(inactiveHtml, /go-upgrade-frame/);
  assert.doesNotMatch(inactiveHtml, /go-cal-slot/);
});

test('buildGameOverlayPayload respects disabled/offline/empty/autoTriple=false/showSubtag=false and golden covenant guard', () => {
  const prepReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    deployed: [
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
      { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1, is_golden: true },
    ],
    bench: [
      { char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false },
    ],
    shopGoods: [
      { kind: 'operator', slot: 0, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
      { kind: 'operator', slot: 1, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
    ],
  });

  const targets: ShopTargetEntry[] = [
    { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'track' },
  ];

  // Disabled prefs -> inactive
  assert.equal(
    buildGameOverlayPayload({
      report: prepReport,
      live: true,
      prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, enabled: false },
      targets,
      productMode: 'full',
    }).active,
    false,
  );

  // Offline history (live=false) -> inactive
  assert.equal(
    buildGameOverlayPayload({
      report: prepReport,
      live: false,
      prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
      targets,
      productMode: 'full',
    }).active,
    false,
  );

  // autoTriple=false & showSubtag=false & stopOnGold=false:
  // 风絮 stays 'track' with empty subtag; non-targeted golden 幽灵鲨 still does NOT get covenant badge!
  const res = buildGameOverlayPayload({
    report: prepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, autoTriple: false, showSubtag: false, stopOnGold: false },
    targets,
    covenants: ['阿戈尔'],
    productMode: 'full',
  });
  assert.equal(res.active, true);
  assert.equal(res.shopMarkers.length, 1);
  assert.equal(res.shopMarkers[0].name, '风絮');
  assert.equal(res.shopMarkers[0].tier, 'track');
  assert.equal(res.shopMarkers[0].badge, '拿牌');
  assert.equal(res.shopMarkers[0].subtag, '');
});

test('ShopTargetModal renders cleanly in Full and Lite modes without native select or broken Lite bond icons', () => {
  const comp = makeSampleComp();
  const report = makeLiveReport({ livePhase: 'prep' });

  // Full mode picking view
  const fullHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        report,
        hasExplicitComp: true,
        comp,
        round: 2,
        productMode: 'full',
      }),
    ),
  );
  assert.match(fullHtml, /商店抓牌描框/);
  assert.match(fullHtml, /aria-pressed="true"[^>]*>[^]*?盯场上未精锐 · 已开 \(0\)/);
  assert.match(fullHtml, /已自动同步「炎国重锤测试阵」本阶段目标/);
  assert.match(fullHtml, /\/assets\/bonds\//);
  assert.doesNotMatch(fullHtml, /<select[\s>]/);

  // Lite mode picking view: ZERO /assets/bonds/ references and NO comp sync banner
  const liteHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        report,
        hasExplicitComp: true,
        comp,
        round: 2,
        productMode: 'telemetry',
      }),
    ),
  );
  assert.match(liteHtml, /商店抓牌描框/);
  assert.match(liteHtml, /盯场上未精锐 · 已开 \(0\)/);
  assert.doesNotMatch(liteHtml, /\/assets\/bonds\//);
  assert.doesNotMatch(liteHtml, /已自动同步/);
  assert.doesNotMatch(liteHtml, /<select[\s>]/);

  // Calibration subview: Full shows upgrade suggestion checkbox, Lite hides it
  const fullCalHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        productMode: 'full',
        initialView: 'calibrate',
      }),
    ),
  );
  for (const html of [fullHtml, liteHtml, fullCalHtml]) {
    assert.equal(html.match(/>校准框位</g)?.length, 1);
    assert.doesNotMatch(html, /三步速校|试框|8\s*秒|沿用你的微调|套准锁定/);
  }
  assert.doesNotMatch(fullCalHtml, /Alt\+S|st-shortcut-box|局内一键开关/);
  assert.match(fullCalHtml, /已精锐干员自动停标/);
  assert.doesNotMatch(fullCalHtml, /跟打阵容建议升本提示/);
  assert.match(fullCalHtml, /自动 \(标准右起\)/);
  assert.match(fullCalHtml, /右起 \(标准\)/);
  assert.match(fullCalHtml, /左起 \(兼容备用\)/);

  const liteCalHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        productMode: 'telemetry',
        initialView: 'calibrate',
      }),
    ),
  );
  assert.equal(liteCalHtml.match(/>校准框位</g)?.length, 1);
  assert.doesNotMatch(liteCalHtml, /三步速校|试框|8\s*秒|沿用你的微调|套准锁定/);
  assert.match(liteCalHtml, /已精锐干员自动停标/);
  assert.doesNotMatch(liteCalHtml, /跟打阵容建议升本提示/);

  // Banned covenants & banned unselected operators are disabled in ShopTargetModal
  const bannedModalHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        bannedCovenants: ['炎'],
        bannedOperators: ['风絮'],
        productMode: 'full',
      }),
    ),
  );
  assert.match(bannedModalHtml, /本局已禁选该盟约/);
  assert.match(bannedModalHtml, /本局已受限禁选/);
});

test('ShopTargetInlineBar renders across picker, guide, drawer, and lite variants with expanded guide preview', () => {
  const sampleTargets = [
    { id: 'op-1', kind: 'operator' as const, name: '旅骨', tier: 4, mode: 'key' as const, source: 'comp' as const },
    { id: 'op-2', kind: 'operator' as const, name: '海沫', tier: 3, mode: 'key' as const, source: 'comp' as const },
    { id: 'op-3', kind: 'operator' as const, name: '蓝毒', tier: 2, mode: 'key' as const, source: 'comp' as const },
    { id: 'op-4', kind: 'operator' as const, name: '瑰盐', tier: 2, mode: 'key' as const, source: 'comp' as const },
    { id: 'op-5', kind: 'operator' as const, name: '华法琳', tier: 3, mode: 'track' as const, source: 'comp' as const },
    { id: 'eq-1', kind: 'equip' as const, name: '伊比利亚骨刺刀', tier: 3, mode: 'key' as const, source: 'comp' as const },
  ];

  for (const variant of ['picker', 'guide', 'drawer', 'lite'] as const) {
    const html = renderToStaticMarkup(
      createElement(ShopTargetInlineBar, {
        variant,
        enabled: true,
        onToggleEnabled: () => {},
        onOpenModal: () => {},
        targets: sampleTargets,
        covenants: ['炎'],
        hasExplicitComp: variant === 'guide',
        compTitle: '伊比利亚测试阵',
      }),
    );
    assert.match(html, new RegExp(`is-${variant}`));
    assert.match(html, /商店描框/);
    assert.match(html, /旅骨/);
    assert.match(html, /凑·炎/);
    assert.doesNotMatch(html, /\+1盟约/);
    assert.match(html, /改目标/);
    if (variant === 'guide') {
      assert.match(html, /跟随本阶/);
      assert.match(html, /伊比利亚骨刺刀/);
      assert.doesNotMatch(html, /st-mini-more/);
    } else if (variant === 'picker' || variant === 'drawer') {
      assert.match(html, /\+3/);
    } else {
      assert.match(html, /\+2/);
    }
  }

  // Live syncRound renders '跟随实局 R2' and multi-covenants render '凑·炎/乌萨斯+1'
  const liveSyncBarHtml = renderToStaticMarkup(
    createElement(ShopTargetInlineBar, {
      variant: 'guide',
      enabled: true,
      onToggleEnabled: () => {},
      onOpenModal: () => {},
      targets: [],
      covenants: ['炎', '乌萨斯', '坚守'],
      hasExplicitComp: true,
      syncRound: 2,
    }),
  );
  assert.match(liveSyncBarHtml, /跟随实局 R2/);
  assert.match(liveSyncBarHtml, /凑·炎\/乌萨斯\+1/);

  // Closed modal renders empty; safeGpu inline bar disables toggle
  assert.equal(
    renderToStaticMarkup(createElement(ShopTargetModal, { open: false, onClose: () => {} })),
    '',
  );
  const safeGpuHtml = renderToStaticMarkup(
    createElement(ShopTargetInlineBar, {
      variant: 'lite',
      enabled: true,
      onToggleEnabled: () => {},
      onOpenModal: () => {},
      targets: [],
      covenants: [],
      safeGpu: true,
    }),
  );
  assert.match(safeGpuHtml, /disabled=""/);
  assert.match(safeGpuHtml, /安全图形模式已停用覆层/);
});

// ============================================================================
// 4. Desktop Integration & Safety (Subtask 2B)
// ============================================================================

test('writePersistedWishlist dispatches same-window prts-shop-targets-change for subscribeShopTargets', () => {
  withMockBrowser((events) => {
    let notified = 0;
    const unsub = subscribeShopTargets(() => {
      notified += 1;
    });
    try {
      writePersistedWishlist('9001:mode_multi_hard:', {
        chars: ['char_4110_delphn'],
        traps: ['trap_1155_acarm155'],
      });
      assert.equal(notified, 1);
      assert.ok(events.includes(SHOP_TARGETS_CHANGE_EVENT));
    } finally {
      unsub();
    }
  });
});

test('AppErrorBoundary silentOnError renders null on error while default mode renders opaque alert fallback', () => {
  const silent = new AppErrorBoundary({
    children: createElement('div', null, 'overlay'),
    silentOnError: true,
  });
  silent.state = { error: new Error('overlay crash'), autoRetried: false };
  assert.equal(silent.render(), null);

  const normal = new AppErrorBoundary({
    children: createElement('div', null, 'app'),
    silentOnError: false,
  });
  normal.state = { error: new Error('app crash'), autoRetried: false };
  const normalHtml = withMockBrowser(() => renderToStaticMarkup(normal.render() as ReactElement));
  assert.match(normalHtml, /role="alert"/);
  assert.match(normalHtml, /app crash/);
});

test('MetaCompsView and DesktopCompGuide integrate ShopTargetInlineBar cleanly in picker and detail stages', () => {
  const comp = makeSampleComp();
  const sampleTargets = [
    { id: 'char_4110_delphn', kind: 'operator' as const, name: '风絮', tier: 4, mode: 'key' as const, source: 'comp' as const },
  ];
  const shopOverlay = {
    enabled: true,
    onToggleEnabled: () => {},
    onOpenModal: () => {},
    targets: sampleTargets,
    covenants: ['炎'],
    shortcut: 'Alt+S',
    safeGpu: false,
  };
  const banSync = {
    available: true,
    status: 'listening' as const,
    syncSource: null,
    matchKey: '',
    liveRound: null,
    liveRoundConfirmed: false,
    bannedCovenants: [],
    hasDownlink: false,
    ocrAvailable: false,
    ocrStatus: 'idle' as const,
    ocrSource: 'none' as const,
    ocrMessage: '',
    ocrProgress: 0,
    ocrStageLabel: '',
    ocrSeenCount: 0,
    ocrMissingCount: 0,
    ocrComplete: false,
  };

  // Picker stage WITH shopOverlay renders picker inline bar inside d-pick-side
  const pickerHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(MetaCompsView, {
        visible: true,
        stage: 'picker',
        banState: { bannedCovenants: [], bannedOperators: [] },
        onChangeBanState: () => {},
        banSync,
        onResyncBans: () => {},
        onClearBans: async () => {},
        selectedCompId: comp.id,
        onSelectCompId: () => {},
        currentRound: 1,
        onChangeRound: () => {},
        onOpenImage: () => {},
        onJumpTo2DMap: () => {},
        onJumpToPriorityCovenants: () => {},
        customComps: [comp],
        shopOverlay,
      }),
    ),
  );
  assert.match(pickerHtml, /st-inline-bar is-picker/);
  assert.match(pickerHtml, /商店描框/);
  assert.match(pickerHtml, /风絮/);

  // Picker stage WITHOUT shopOverlay (Web deployment) renders zero inline bar
  const webPickerHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(MetaCompsView, {
        visible: true,
        stage: 'picker',
        banState: { bannedCovenants: [], bannedOperators: [] },
        onChangeBanState: () => {},
        banSync,
        onResyncBans: () => {},
        onClearBans: async () => {},
        selectedCompId: comp.id,
        onSelectCompId: () => {},
        currentRound: 1,
        onChangeRound: () => {},
        onOpenImage: () => {},
        onJumpTo2DMap: () => {},
        onJumpToPriorityCovenants: () => {},
        customComps: [comp],
      }),
    ),
  );
  assert.doesNotMatch(webPickerHtml, /st-inline-bar/);

  // Detail stage in MetaCompsView threads shopOverlay into DesktopCompGuide
  const detailHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(MetaCompsView, {
        visible: true,
        stage: 'detail',
        banState: { bannedCovenants: [], bannedOperators: [] },
        onChangeBanState: () => {},
        banSync,
        onResyncBans: () => {},
        onClearBans: async () => {},
        selectedCompId: comp.id,
        onSelectCompId: () => {},
        currentRound: 2,
        onChangeRound: () => {},
        onOpenImage: () => {},
        onJumpTo2DMap: () => {},
        onJumpToPriorityCovenants: () => {},
        customComps: [comp],
        shopOverlay,
      }),
    ),
  );
  assert.match(detailHtml, /d-guide has-shop-bar/);
  assert.match(detailHtml, /st-inline-bar is-guide/);

  // DesktopCompGuide WITH shopOverlay renders has-shop-bar strip + guide inline bar
  const guideHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(DesktopCompGuide, {
        comp,
        evaluations: [{ comp, status: 'optimal', statusLabel: '完美适配', score: 100, blockedReasons: [], safeHighlights: [], pivotAdvice: '' }],
        bans: { bannedCovenants: [], bannedOperators: [] },
        round: 2,
        onRound: () => {},
        onSelectComp: () => {},
        onBack: () => {},
        onOpenImage: () => {},
        shopOverlay,
      }),
    ),
  );
  assert.match(guideHtml, /d-guide has-shop-bar/);
  assert.match(guideHtml, /d-guide-shop-strip/);
  assert.match(guideHtml, /st-inline-bar is-guide/);
  assert.match(guideHtml, /风絮/);

  // DesktopCompGuide WITHOUT shopOverlay omits has-shop-bar
  const guidePlainHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(DesktopCompGuide, {
        comp,
        evaluations: [{ comp, status: 'optimal', statusLabel: '完美适配', score: 100, blockedReasons: [], safeHighlights: [], pivotAdvice: '' }],
        bans: { bannedCovenants: [], bannedOperators: [] },
        round: 2,
        onRound: () => {},
        onSelectComp: () => {},
        onBack: () => {},
        onOpenImage: () => {},
      }),
    ),
  );
  assert.doesNotMatch(guidePlainHtml, /has-shop-bar/);
  assert.doesNotMatch(guidePlainHtml, /d-guide-shop-strip/);
});

test('LiteCockpitView and BattleReportDeckPool expose pre-match & live shop overlay entry points', () => {
  const report = makeLiveReport({ livePhase: 'prep' });
  const shopOverlay = {
    enabled: true,
    onToggleEnabled: () => {},
    onOpenModal: () => {},
    targets: [
      { id: 'char_4110_delphn', kind: 'operator' as const, name: '风絮', tier: 4, mode: 'track' as const, source: 'custom' as const },
    ],
    covenants: [],
    shortcut: 'Alt+S',
    safeGpu: false,
  };

  // LiteCockpitView standby (!report) renders pre-match shop bar
  const standbyHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(LiteCockpitView, {
        report: undefined,
        seat: null,
        live: false,
        status: 'waiting',
        npcapInstalled: true,
        history: [],
        onSelectRecord: () => {},
        onSelectSeat: () => {},
        onJumpTab: () => {},
        shopOverlay,
      }),
    ),
  );
  assert.match(standbyHtml, /lite-standby-shop/);
  assert.match(standbyHtml, /赛前预设目标/);
  assert.match(standbyHtml, /st-inline-bar is-lite/);

  // LiteCockpitView live cockpit renders shop bar inside deck card
  const liveHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(LiteCockpitView, {
        report,
        seat: 1,
        live: true,
        status: 'listening',
        npcapInstalled: true,
        history: [],
        onSelectRecord: () => {},
        onSelectSeat: () => {},
        onJumpTab: () => {},
        shopOverlay,
      }),
    ),
  );
  assert.match(liveHtml, /lite-cockpit-shop-bar/);
  assert.match(liveHtml, /st-inline-bar is-lite/);
  assert.match(liveHtml, /风絮/);

  // BattleReportDeckPool pre-match & live match show shop target triggers when provided
  const deckPreHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BattleReportDeckPool, {
        report: undefined,
        onOpenShopTargets: () => {},
      }),
    ),
  );
  assert.match(deckPreHtml, /提前定好商店抓牌目标/);

  const deckLiveHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BattleReportDeckPool, {
        report,
        onOpenShopTargets: () => {},
      }),
    ),
  );
  assert.match(deckLiveHtml, /st-pool-trigger-btn/);
  assert.match(deckLiveHtml, /商店描框/);

  const deckNoTriggerHtml = withMockBrowser(() =>
    renderToStaticMarkup(createElement(BattleReportDeckPool, { report: undefined })),
  );
  assert.doesNotMatch(deckNoTriggerHtml, /提前定好商店抓牌目标/);
});

test('悬浮顶栏与设置复用真实偏好，无目标、遮挡和暂不可见不改变两个开关', () => {
  for (const leftMode of ['off', 'bonds'] as const) for (const enabled of [true, false]) {
    const snapshot = { ...DEFAULT_SHOP_OVERLAY_PREFS, available: true, safeGpu: false, visible: false,
      occluded: true, hasVisibleContent: false, dragging: false, prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, enabled },
      enabled: !enabled };
    withMockBrowser(() => {
      (window as unknown as Record<string, unknown>).electronAPI = {
        hud: { setCompanionPrefs() {} }, gameOverlay: { updatePrefs() {} },
      };
      const hud = renderToStaticMarkup(createElement(HudStripApp, {
        previewState: { open: true, locked: false, leftMode, scale: 'md', shortcut: '', shortcutAvailable: false,
          status: 'listening', report: null, guide: { round: 1, compTitle: '', paceTip: '', suggestedOperators: [] } },
        initialGameOverlayState: snapshot, initialExpanded: true,
      }));
      assert.match(hud, /叠层曲线/);
      const modal = renderToStaticMarkup(createElement(ShopTargetModal, {
        open: true, leftMode, initialBridgeState: snapshot, onClose() {}, initialView: 'calibrate',
      }));
      for (const html of [hud, modal]) {
        for (const [label, on] of [['队友标记', leftMode !== 'off'], ['商店描框', enabled]]) {
          const buttons = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`, 'g')) ?? [];
          assert.equal(buttons.length, 1);
          assert.ok(buttons[0].includes(`aria-pressed="${on}"`));
        }
        assert.match(html, /aria-label="画面开关与使用说明"/);
      }
      assert.match(modal, /常见问题与使用手册/);
    });
  }
});

test('离线帮助复制的链接均落到手册现有章节，商店与整窗黄边对应各自的 FAQ', async () => {
  const { OVERLAY_MANUAL } = await import('../shared/OverlayHelp');
  const { bySlug, docPath } = await import('../plaza/docs/manual');
  const paths = OVERLAY_MANUAL.map(([, path]) => path);
  for (const path of paths) {
    const [slug, id] = path.slice('/docs/'.length).split('#');
    const article = bySlug.get(slug)!;
    assert.ok(article.sections.some(section => section.id === id), path);
    assert.equal(docPath(article, id), path);
  }
  const questions = bySlug.get('trouble')!.sections.find(section => section.id === 'display')!.questions!;
  assert.deepEqual(paths, ['/docs/trouble#display', questions.find(q => q.id === 'shop')!.target,
    '/docs/offset#windows', '/docs/offset#android', questions.find(q => q.id === 'border')!.target]);
});

test('HudStripApp shows compact shop overlay toggle pill when gameOverlay bridge is present and not safeGpu', () => {
  const previewState = {
    open: true,
    locked: false,
    scale: 'md' as const,
    shortcut: 'Ctrl+Shift+F10',
    shortcutAvailable: true,
    status: 'listening' as const,
    report: null,
    guide: { round: 1, compTitle: '', paceTip: '', suggestedOperators: [] },
  };

  const withBridgeHtml = withMockBrowser(() => {
    (globalThis.window as unknown as Record<string, unknown>).electronAPI = {
      gameOverlay: {
        getState: async () => ({ available: true, safeGpu: false, enabled: true, shortcut: '' }),
        updatePrefs: async () => ({ available: true, safeGpu: false, enabled: false, shortcut: '' }),
        syncPayload: async () => ({ available: true, safeGpu: false, enabled: true, shortcut: '' }),
        onState: () => () => {},
        onPayload: () => () => {},
      },
    };
    return renderToStaticMarkup(createElement(HudStripApp, { previewState }));
  });
  assert.match(withBridgeHtml, /商店描框已开启（点击关闭）/);
  assert.match(withBridgeHtml, />描框</);
  assert.doesNotMatch(withBridgeHtml, /Alt\+S|Alt\+Z|Ctrl\+Shift\+F10|窥视/);

  const lockedCollapsedHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(HudStripApp, {
        previewState: { ...previewState, locked: true, collapsed: true },
      }),
    ),
  );
  assert.match(lockedCollapsedHtml, /已穿透 · 回主窗解锁/);
  assert.doesNotMatch(lockedCollapsedHtml, /Alt\+Z|Ctrl\+Shift\+F10|窥视/);

  const withoutBridgeHtml = withMockBrowser(() =>
    renderToStaticMarkup(createElement(HudStripApp, { previewState })),
  );
  assert.doesNotMatch(withoutBridgeHtml, /商店描框已开启/);

  // PC shortcut removal: default shortcut is empty, legacy 'Alt+S' normalizes to '', and ShopTargetModal calibration hides shortcut box
  assert.equal(DEFAULT_SHOP_OVERLAY_PREFS.shortcut, '');
  assert.equal(normalizeShopOverlayPrefs({ shortcut: 'Alt+S' }).shortcut, '');
  const calHtml = withMockBrowser(() =>
    renderToStaticMarkup(createElement(ShopTargetModal, { open: true, onClose: () => {}, initialView: 'calibrate' })),
  );
  assert.doesNotMatch(calHtml, /st-shortcut-box|Alt\+S|局内一键开关/);
});

test('P1-6 bidirectional wishlist sync: DeckPool toggle/clear syncs shopTargetStore and standby customEntries seed match start cleanly', () => {
  withMockBrowser(() => {
    const report = makeLiveReport({ livePhase: 'prep' });
    const matchKey = buildDeckMatchKey(report);

    // 1. User picks targets in standby (matchKey='none') -> saved to customEntries only
    toggleShopTargetEntry(
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4 },
      { matchKey: 'none' },
    );
    toggleShopTargetEntry(
      { id: 'trap_1155_acarm155', kind: 'equip', name: '终极维式重锤', tier: 6 },
      { matchKey: 'none' },
    );
    assert.equal(hasPersistedWishlist(matchKey), false);

    // Before explicit seeding, LiteCockpitView & BattleReportDeckPool fall back to standby customEntries immediately
    const litePreSeedHtml = renderToStaticMarkup(
      createElement(LiteCockpitView, {
        report,
        seat: 1,
        live: true,
        status: 'listening',
        npcapInstalled: true,
        history: [],
        onSelectRecord: () => {},
        onSelectSeat: () => {},
        onJumpTab: () => {},
      }),
    );
    assert.match(litePreSeedHtml, /心仪牌池/);
    assert.match(litePreSeedHtml, /风絮/);
    assert.match(litePreSeedHtml, /终极维式重锤/);

    const deckPreSeedHtml = renderToStaticMarkup(
      createElement(BattleReportDeckPool, { report }),
    );
    assert.match(deckPreSeedHtml, /心仪目标实时追踪（1 干员 · 1 装备）/);

    // 2. Match starts: seedWishlistFromShopTargets seeds once from customEntries
    const seeded = seedWishlistFromShopTargets(matchKey);
    assert.deepEqual(seeded, {
      chars: ['char_4110_delphn'],
      traps: ['trap_1155_acarm155'],
    });
    assert.equal(hasPersistedWishlist(matchKey), true);
    assert.deepEqual(readPersistedWishlist(matchKey, true), seeded);

    // Second seed call is a no-op
    assert.equal(seedWishlistFromShopTargets(matchKey), null);

    // 3. Unstarring in DeckPool removes from customEntries AND mutes comp targets when applicable
    const compIds = new Set(['char_4088_hodrer']);
    onDeckPoolToggleWish('operator', 'char_4110_delphn', '风絮', 4, false, { compTargetIds: compIds });
    assert.equal(readShopTargetUserState().customEntries.some(e => e.id === 'char_4110_delphn'), false);

    onDeckPoolToggleWish('operator', 'char_4088_hodrer', '仇白', 4, false, { compTargetIds: compIds });
    assert.equal(readShopTargetUserState().mutedIds.includes('char_4088_hodrer'), true);

    // Starring a muted comp target in DeckPool un-mutes it
    onDeckPoolToggleWish('operator', 'char_4088_hodrer', '仇白', 4, true, { compTargetIds: compIds });
    assert.equal(readShopTargetUserState().mutedIds.includes('char_4088_hodrer'), false);

    // 4. Clearing wishlist clears customEntries (and does NOT re-seed after explicit clear)
    onDeckPoolClearAllWish();
    writePersistedWishlist(matchKey, { chars: [], traps: [] });
    assert.deepEqual(readShopTargetUserState().customEntries, []);
    assert.equal(hasPersistedWishlist(matchKey), true);
    // Even if user later adds a new custom entry? No, for this matchKey the wishlist key already exists so seed is skipped
    toggleShopTargetEntry(
      { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1 },
      { matchKey: 'none' },
    );
    assert.equal(seedWishlistFromShopTargets(matchKey), null);
    assert.deepEqual(readPersistedWishlist(matchKey, true), { chars: [], traps: [] });

    // 5. Comp-scoped DeckPool toggle/clear updates compOverrides[compId] ONLY and NEVER mutates/wipes Freestyle customEntries
    const freestyleBefore = readShopTargetUserState().customEntries.map(e => e.id);
    assert.deepEqual(freestyleBefore, ['char_143_ghost']);

    // Star extra op 林 in Comp A -> writes to compOverrides['comp-a'].customEntries, NOT Freestyle
    onDeckPoolToggleWish('operator', 'char_4080_lin', '林', 5, true, { compId: 'comp-a', compTargetIds: ['char_4110_delphn'] });
    assert.deepEqual(readShopTargetUserState().customEntries.map(e => e.id), ['char_143_ghost']);
    assert.deepEqual(readShopTargetUserState().compOverrides?.['comp-a']?.customEntries.map(e => e.id), ['char_4080_lin']);

    // Unstar comp-derived op 风絮 in Comp A -> adds to compOverrides['comp-a'].mutedIds, NOT Freestyle mutedIds
    onDeckPoolToggleWish('operator', 'char_4110_delphn', '风絮', 4, false, { compId: 'comp-a', compTargetIds: ['char_4110_delphn'] });
    assert.deepEqual(readShopTargetUserState().mutedIds, []);
    assert.deepEqual(readShopTargetUserState().compOverrides?.['comp-a']?.mutedIds, ['char_4110_delphn']);

    // Clear all in Comp A -> clears compOverrides['comp-a'].customEntries & mutes comp targets, NEVER wipes Freestyle customEntries!
    onDeckPoolClearAllWish({ compId: 'comp-a', compTargetIds: ['char_4110_delphn', 'char_4088_hodrer'] });
    assert.deepEqual(readShopTargetUserState().customEntries.map(e => e.id), ['char_143_ghost']);
    assert.deepEqual(readShopTargetUserState().compOverrides?.['comp-a']?.customEntries, []);
    assert.deepEqual(readShopTargetUserState().compOverrides?.['comp-a']?.mutedIds, ['char_4110_delphn', 'char_4088_hodrer']);
  });
});

test('MumuDrawerApp 在折叠区外显示一次未读全提示，读全或清空后不再提示补扫', () => {
  const hint = '已识别 20/26，请向下滚动查看其余附加盟约后再次扫描';
  function render(ocrStatus: 'incomplete' | 'ready' | 'idle', bannedCovenants: string[]) {
    const idle = ocrStatus === 'idle';
    const complete = ocrStatus === 'ready';
    return withMockBrowser(() => renderToStaticMarkup(createElement(MumuDrawerApp, {
      records: { history: [] }, reportStatus: 'listening', clientSource: 'mumu',
      banState: { bannedCovenants, bannedOperators: [] }, onChangeBanState: () => {},
      banSync: {
        available: true, ocrAvailable: true, status: 'listening', matchKey: '', bannedCovenants,
        syncSource: idle ? null : 'ocr', hasDownlink: false, liveRound: null, liveRoundConfirmed: false,
        ocrStatus, ocrSource: idle ? 'none' : 'auto', ocrComplete: complete,
        ocrMessage: idle ? '' : complete ? '已自动识别本局 1 项受限盟约（26/26 已读全）：炎。' : hint,
        ocrStageLabel: idle ? '' : complete ? '已自动读全 26/26' : '已识别 20/26',
        ocrSeenCount: idle ? 0 : complete ? 26 : 20, ocrProgress: idle ? 0 : complete ? 100 : 77,
      },
      onResyncBans: () => {}, onClearBans: async () => {}, selectedCompId: '', onSelectCompId: () => {},
      currentRound: 1, autoFollowRound: true, onToggleAutoFollow: () => {}, onChangeRound: () => {},
      hudState: null, guideStage: 'picker', sourceDomain: 'guide',
    })));
  }
  for (const bans of [['炎'], []]) {
    const html = render('incomplete', bans);
    assert.equal(html.split(hint).length, 2);
    assert.ok(html.indexOf(hint) < html.indexOf('class="mumu-ban-expand-body" hidden'));
    assert.match(html, /aria-valuenow="77"/);
  }
  const ready = render('ready', ['炎']);
  assert.match(ready, /26\/26/);
  assert.doesNotMatch(ready, /向下滚动|已自动识别本局/);
  assert.doesNotMatch(render('idle', []), /向下滚动|d-ocr-progress/);
});

test('MumuDrawerApp shows unlocked prompt in overview when guideStage=picker and LiteCockpitView places ShopTargetInlineBar above the fold', () => {
  const comp = makeSampleComp();
  const report = makeLiveReport({ livePhase: 'prep' });
  const shopOverlay = {
    enabled: true,
    onToggleEnabled: () => {},
    onOpenModal: () => {},
    targets: [
      { id: 'char_4110_delphn', kind: 'operator' as const, name: '风絮', tier: 4, mode: 'key' as const, source: 'comp' as const },
    ],
    covenants: ['炎'],
    shortcut: 'Alt+S',
    safeGpu: false,
    syncRound: 2,
    compTargetIds: ['char_4110_delphn'],
  };

  // LiteCockpitView renders ShopTargetInlineBar BEFORE lite-cockpit-grid (immediately below SeatTelemetryStrip)
  const liteHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(LiteCockpitView, {
        report,
        seat: 1,
        live: true,
        status: 'listening',
        npcapInstalled: true,
        history: [],
        onSelectRecord: () => {},
        onSelectSeat: () => {},
        onJumpTab: () => {},
        shopOverlay,
      }),
    ),
  );
  const shopBarIdx = liteHtml.indexOf('lite-cockpit-shop-bar');
  const gridIdx = liteHtml.indexOf('lite-cockpit-grid');
  assert.ok(shopBarIdx > 0 && gridIdx > shopBarIdx, 'ShopTargetInlineBar must appear above lite-cockpit-grid');

  // MumuDrawerApp with guideStage='picker' does NOT falsely claim a comp is locked in overview
  const drawerPickerHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(MumuDrawerApp, {
        records: { live: { key: 'live-picker-check', report, label: '本局', seenAt: Date.now() }, history: [] },
        reportStatus: 'listening',
        npcapInstalled: true,
        captureTransport: 'winsock',
        clientSource: 'mumu',
        banState: { bannedCovenants: [], bannedOperators: [] },
        onChangeBanState: () => {},
        banSync: {
          available: true,
          ocrAvailable: false,
          status: 'listening',
          matchKey: '',
          bannedCovenants: [],
          syncSource: null,
          hasDownlink: false,
          liveRound: null,
          liveRoundConfirmed: false,
          ocrStatus: 'idle',
          ocrSource: 'none',
          ocrMessage: '',
          ocrProgress: 0,
          ocrStageLabel: '',
          ocrSeenCount: 0,
          ocrComplete: false,
        },
        onResyncBans: () => {},
        onClearBans: async () => {},
        selectedCompId: comp.id,
        onSelectCompId: () => {},
        onExitComp: () => {},
        currentRound: 2,
        autoFollowRound: true,
        onToggleAutoFollow: () => {},
        onChangeRound: () => {},
        hudState: null,
        customComps: [comp],
        guideStage: 'picker',
        shopOverlay,
      }),
    ),
  );
  assert.match(drawerPickerHtml, /监听中 · 内置/);
  assert.doesNotMatch(drawerPickerHtml, /仅采基础结算|已自动切换/);
  assert.match(drawerPickerHtml, /未锁定跟打阵容/);
  assert.match(drawerPickerHtml, /点此按本局禁选挑一套推荐阵容/);
  assert.doesNotMatch(drawerPickerHtml, new RegExp(comp.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

// ============================================================================
// 5. Deep Audit Edge Cases (Bans, Golden Subtags, DIY Pools, Exact Matching, Storage Cap)
// ============================================================================

test('P1-4: buildGameOverlayPayload blocks manually banned targeted operators and filters banned covenants from inline bar', () => {
  resetSlotLayoutHintCache();
  const prepReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 4,
    bannedBonds: ['yanShip', 'skillfulShip'],
    squad: [
      { chess_id: 'sq_1', char_id: 'char_143_ghost', name: '幽灵鲨', bonds: ['egirShip'], is_banned: true },
    ],
    shopGoods: [
      { kind: 'operator', slot: 0, price: 4, frozen: false, char_id: 'char_4110_delphn', name: '风絮', tier: 4 },
      { kind: 'operator', slot: 1, price: 2, frozen: false, char_id: 'char_237_gravel', name: '砾', tier: 2 },
      { kind: 'operator', slot: 2, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
      { kind: 'operator', slot: 3, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
    ],
  });

  const payload = buildGameOverlayPayload({
    report: prepReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets: [
      { id: 'char_4110_delphn', kind: 'operator', name: '风絮', tier: 4, mode: 'key' }, // banned via bannedCovenants (炎 + 灵巧)
      { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2, mode: 'track' },  // banned via manual bannedOperators
      { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1, mode: 'key' }, // banned via squad.isBanned
      { id: 'char_4088_hodrer', kind: 'operator', name: '仇白', tier: 4, mode: 'key' }, // banned via bannedCovenants (炎 + 灵巧)
    ],
    covenants: ['炎', '阿戈尔'],
    bannedCovenants: ['炎', '灵巧'],
    bannedOperators: ['砾'],
    productMode: 'telemetry',
  });

  assert.equal(payload.active, false);
  assert.deepEqual(payload.shopMarkers, []);

  // Inline bar covenant filter hides banned covenants while leaving unbanned ones intact
  assert.deepEqual(filterActiveCovenantsByBans(['炎', '阿戈尔', '灵巧'], ['炎', '灵巧']), ['阿戈尔']);

  // ShopTargetModal displays clear 受限 muted visual state on selected-but-banned pills and covenant chips
  const modalHtml = withMockBrowser(() => {
    toggleShopTargetEntry({ id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2 }, { matchKey: 'none' });
    toggleShopTargetCovenant('炎');
    return renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        bannedCovenants: ['炎'],
        bannedOperators: ['砾'],
        productMode: 'full',
      }),
    );
  });
  assert.match(modalHtml, /st-target-pill[^>]*data-banned="1"/);
  assert.match(modalHtml, /st-pill-tag is-banned">受限/);
  assert.match(modalHtml, /st-cov-ban-tag">受限/);
});

test('P1-6 & P1-7: upgraded ★ golden equip subtag, stopOnGold=false golden op subtag, and (charId, tier) DIY pool isolation', () => {
  resetSlotLayoutHintCache();
  const report = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 6,
    deployed: [
      { char_id: 'char_4088_hodrer', name: '仇白', tier: 4, is_golden: true },
    ],
    equips: [
      { inst_id: 301, identifier: 1, trap_id: 'trap_1155_acarm155', name: '终极维式重锤', tier: 6, is_golden: true },
      { inst_id: 302, identifier: 2, trap_id: 'trap_1041_acarm041', name: '维式重锤', tier: 1, is_golden: true },
      { inst_id: 303, identifier: 3, trap_id: 'trap_1041_acarm041', name: '维式重锤', tier: 1, is_golden: false },
    ],
    deckOperators: [
      { char_id: 'char_4088_hodrer', name: '仇白', tier: 4, bonds: ['yanShip'], total_copies: 16, remaining: 10, taken_total: 6, taken_by: { 1: 3 }, in_shop_seats: [1] },
      { char_id: 'char_diy_w', name: '维什戴尔', tier: 5, bonds: ['precisionShip'], total_copies: 8, remaining: 6, taken_total: 2, taken_by: {}, in_shop_seats: [1] },
      { char_id: 'char_diy_w', name: '维什戴尔', tier: 6, bonds: ['precisionShip'], total_copies: 5, remaining: 2, taken_total: 3, taken_by: {}, in_shop_seats: [1] },
    ],
    shopGoods: [
      { kind: 'equip', slot: 0, price: 6, frozen: false, trap_id: 'trap_1155_acarm155', name: '终极维式重锤', tier: 6 },
      { kind: 'equip', slot: 1, price: 1, frozen: false, trap_id: 'trap_1041_acarm041', name: '维式重锤', tier: 1 },
      { kind: 'operator', slot: 2, price: 4, frozen: false, char_id: 'char_4088_hodrer', name: '仇白', tier: 4 },
      { kind: 'operator', slot: 3, price: 5, frozen: false, char_id: 'char_diy_w', name: '维什戴尔', tier: 5 },
      { kind: 'operator', slot: 4, price: 6, frozen: false, char_id: 'char_diy_w', name: '维什戴尔', tier: 6 },
    ],
  });

  const payload = buildGameOverlayPayload({
    report,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, stopOnGold: false, showSubtag: true },
    targets: [
      { id: 'trap_1155_acarm155', kind: 'equip', name: '终极维式重锤', tier: 6, mode: 'key' },
      { id: 'trap_1041_acarm041', kind: 'equip', name: '维式重锤', tier: 1, mode: 'track' },
      { id: 'char_4088_hodrer', kind: 'operator', name: '仇白', tier: 4, mode: 'key' },
      { id: 'char_diy_w', kind: 'operator', name: '维什戴尔', tier: 5, mode: 'key' },
    ],
    productMode: 'full',
  });

  const bySlot = new Map(payload.shopMarkers.map(m => [m.visualSlot, m]));
  const hodrerPct = verifiedRollPct(computeOperatorOdds(report.deckPool!, report.deckPool!.operators[0], 6));
  const diy5Pct = verifiedRollPct(computeOperatorOdds(report.deckPool!, report.deckPool!.operators[1], 6));
  const diy6Pct = verifiedRollPct(computeOperatorOdds(report.deckPool!, report.deckPool!.operators[2], 6));
  // slot 0 -> visual 5 (终极维式重锤, 1★ golden)
  assert.equal(bySlot.get(5)?.subtag, '已有1★');
  // slot 1 -> visual 4 (维式重锤, 1★ golden + 1 normal)
  assert.equal(bySlot.get(4)?.subtag, '已有1★+1');
  // slot 2 -> visual 3 (仇白, stopOnGold=false, 1★ golden + 余10/16 · X.X%)
  assert.equal(bySlot.get(3)?.subtag, `已有1★ · 余10/16 · ${hodrerPct}%`);
  // slot 3 -> visual 2 (维什戴尔 Tier 5 pool remaining = 6/8 · X.X%)
  assert.equal(bySlot.get(2)?.subtag, `余6/8 · ${diy5Pct}%`);
  // slot 4 -> visual 1 (维什戴尔 Tier 6 pool remaining = 2/5 · X.X% — NOT overwritten by Tier 5!)
  assert.equal(bySlot.get(1)?.subtag, `余2/5 · ${diy6Pct}%`);
});

test('shop subtags keep own DIY stock and omit odds when another drawable row is unknown', () => {
  resetSlotLayoutHintCache();
  const op = { char_id: 'char_2027_wang', name: '望', tier: 5 };
  const report = makeLiveReport({
    livePhase: 'prep', shopLevel: 5,
    deckOperators: [
      { ...op, total_copies: 8, remaining: 1, taken_total: 7, personal_seat: 1 },
      { ...op, total_copies: 8, remaining: 7, taken_total: 1, personal_seat: 2 },
      { char_id: 'char_274_astesi', name: '星极', tier: 2, total_copies: 28, taken_total: 29, remaining: null },
    ],
    shopGoods: [{ ...op, kind: 'operator', slot: 0, price: 5, frozen: false }],
  });
  const payload = buildGameOverlayPayload({
    report, live: true, productMode: 'full',
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, showSubtag: true, showSubtagProb: true },
    targets: [{ id: op.char_id, kind: 'operator', name: op.name, tier: 5, mode: 'key' }],
  });
  assert.equal(payload.shopMarkers[0]?.subtag, '余1/8');
});

test('P1-5: BattleReportDeckPool exact canonical matching eliminates operator & equip substring collisions and batches storage writes', () => {
  const poolOps = [
    { charId: 'char_4200_pramnx2', name: '圣聆初雪', tier: 5, covenants: ['谢拉格'], totalCopies: 8, takenBy: {}, takenTotal: 0, remaining: 8, inShopSeats: [] },
    { charId: 'char_174_slbell', name: '初雪', tier: 3, covenants: ['谢拉格'], totalCopies: 18, takenBy: {}, takenTotal: 0, remaining: 18, inShopSeats: [] },
    { charId: 'char_002_amiya', name: '阿米娅', tier: 5, covenants: ['炎'], totalCopies: 8, takenBy: {}, takenTotal: 0, remaining: 8, inShopSeats: [] },
    { charId: 'char_225_haak', name: '阿', tier: 4, covenants: ['炎'], totalCopies: 16, takenBy: {}, takenTotal: 0, remaining: 16, inShopSeats: [] },
    { charId: 'char_4145_blaze2', name: '烛煌', tier: 5, covenants: ['炎'], totalCopies: 8, takenBy: {}, takenTotal: 0, remaining: 8, inShopSeats: [] },
    { charId: 'char_017_huang', name: '煌', tier: 4, covenants: ['炎'], totalCopies: 16, takenBy: {}, takenTotal: 0, remaining: 16, inShopSeats: [] },
  ];
  const matchedOps = matchSuggestedPoolOperators(poolOps, ['圣聆初雪', '阿米娅', '烛煌']);
  assert.deepEqual(matchedOps.map(o => o.name), ['圣聆初雪', '阿米娅', '烛煌']);

  const poolEquips = [
    { trapId: 'trap_1155_acarm155', chessId: 'eq_1', name: '终极维式重锤', tier: 6, itemType: 'EQUIP', giveBondId: '', takenBy: {}, takenTotal: 0, inShopSeats: [] },
    { trapId: 'trap_1041_acarm041', chessId: 'eq_2', name: '维式重锤', tier: 1, itemType: 'EQUIP', giveBondId: 'victoriaShip', takenBy: {}, takenTotal: 0, inShopSeats: [] },
  ];
  const extracted = extractCanonicalEquipNamesFromTexts(['核心带终极维式重锤打输出']);
  assert.deepEqual(extracted, ['终极维式重锤']);
  const matchedEquips = matchSuggestedPoolEquips(poolEquips, ['终极维式重锤']);
  assert.deepEqual(matchedEquips.map(e => e.name), ['终极维式重锤']);

  // Batch add triggers ONLY a single SHOP_TARGETS_CHANGE_EVENT write instead of N sequential writes
  withMockBrowser((events) => {
    onDeckPoolBatchAddWish(
      [
        { kind: 'operator', id: 'char_4200_pramnx2', name: '圣聆初雪', tier: 5 },
        { kind: 'operator', id: 'char_002_amiya', name: '阿米娅', tier: 5 },
        { kind: 'equip', id: 'trap_1155_acarm155', name: '终极维式重锤', tier: 6 },
      ],
      { compId: 'comp-batch', compTargetIds: [] },
    );
    assert.equal(events.filter(e => e === SHOP_TARGETS_CHANGE_EVENT).length, 1);
    assert.deepEqual(
      readShopTargetUserState().compOverrides?.['comp-batch']?.customEntries.map(e => e.name),
      ['圣聆初雪', '阿米娅', '终极维式重锤'],
    );
  });
});

test('P1-7 & P2-6 & P2 wishlist pruning: ShopTargetModal filters 5 non-shop fusion equips, merges live DIY operators, and caps persisted wishlists at 30', () => {
  // 1. Live DIY operator in deckPool / squad appears in ShopTargetModal operator catalog
  const diyReport = makeLiveReport({
    livePhase: 'prep',
    deckOperators: [
      { char_id: 'char_diy_kaltsit_ex', name: '凯尔希·测试外援', tier: 6, bonds: ['precisionShip'], total_copies: 5, remaining: 5, taken_total: 0, taken_by: {}, in_shop_seats: [] },
    ],
    squad: [
      { chess_id: 'sq_diy', char_id: 'char_diy_w_ex', name: '维什戴尔·自选外援', bonds: ['precisionShip'], is_banned: false },
    ],
  });
  const modalHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        report: diyReport,
        productMode: 'full',
      }),
    ),
  );
  assert.match(modalHtml, /凯尔希·测试外援/);
  assert.match(modalHtml, /维什戴尔·自选外援/);

  // 2. The 5 2-item synthesis-only fusion equips must not exist in ShopTargetModal's CATALOG_EQUIPS
  const catalogEquipIds = new Set(CATALOG_EQUIPS.map(e => e.trapId));
  const catalogEquipNames = new Set(CATALOG_EQUIPS.map(e => e.name));
  for (const [trapId, fusionName] of [
    ['trap_1148_acarm148', '不退者卫护系统'],
    ['trap_1151_acarm151', '动能轰击弩'],
    ['trap_1154_acarm154', '汲取者之镰'],
    ['trap_1145_acarm145', '驱逐者防暴装备'],
    ['trap_1156_acarm156', '天马之耀'],
  ] as const) {
    assert.equal(catalogEquipIds.has(trapId), false, `Non-shop fusion equip ${trapId} must be excluded`);
    assert.equal(catalogEquipNames.has(fusionName), false, `Non-shop fusion equip ${fusionName} must be excluded`);
  }
  assert.equal(catalogEquipNames.has('终极维式重锤'), true, 'Real shop equip must remain in CATALOG_EQUIPS');

  // 3. MumuDrawerApp prioritizes shopOverlay.targets in 总览 心仪牌池 & does not leak META_COMPS[0] when guideStage='picker'
  const comp = makeSampleComp();
  const drawerReport = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 4,
    deployed: [{ char_id: 'char_4110_delphn', name: '风絮', tier: 4, is_golden: false }],
  });
  const drawerWithTargetsHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(MumuDrawerApp, {
        records: {
          live: { key: 'live-1', label: '当前对局', seenAt: Date.now(), report: drawerReport },
          history: [],
        },
        reportStatus: 'paused',
        npcapInstalled: false,
        captureTransport: 'npcap',
        clientSource: 'mumu',
        banState: { bannedCovenants: [], bannedOperators: [] },
        onChangeBanState: () => {},
        banSync: {
          available: true,
          ocrAvailable: false,
          status: 'listening',
          matchKey: '',
          bannedCovenants: [],
          syncSource: null,
          hasDownlink: false,
          liveRound: 5,
          liveRoundConfirmed: true,
          ocrStatus: 'idle',
          ocrSource: 'none',
          ocrMessage: '',
          ocrProgress: 0,
          ocrStageLabel: '',
          ocrSeenCount: 0,
          ocrComplete: false,
        },
        onResyncBans: () => {},
        onClearBans: async () => {},
        selectedCompId: comp.id,
        onSelectCompId: () => {},
        onExitComp: () => {},
        currentRound: 5,
        autoFollowRound: true,
        onToggleAutoFollow: () => {},
        onChangeRound: () => {},
        hudState: null,
        customComps: [comp],
        guideStage: 'picker',
        shopOverlay: {
          enabled: true,
          onToggleEnabled: () => {},
          onOpenModal: () => {},
          targets: [
            { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1, mode: 'key', source: 'custom' },
          ],
          covenants: [],
          shortcut: 'Alt+S',
          safeGpu: false,
        },
      }),
    ),
  );
  assert.match(drawerWithTargetsHtml, /采集已暂停/);
  assert.doesNotMatch(drawerWithTargetsHtml, /监听中 · 驱动|仅采基础结算/);
  assert.match(drawerWithTargetsHtml, /心仪牌池 · 4本/);
  assert.match(drawerWithTargetsHtml, /幽灵鲨/);

  // 4. writePersistedWishlist caps stored prts:deck-wishlist:v1:* keys at MAX_PERSISTED_WISHLIST_KEYS (30)
  withMockBrowser((_events, store) => {
    for (let i = 1; i <= 35; i++) {
      writePersistedWishlist(`match-${i}:std:`, { chars: [`char_${i}`], traps: [] });
    }
    const wlKeys = [...store.keys()].filter(k => k.startsWith(WISHLIST_STORAGE_PREFIX));
    assert.equal(wlKeys.length, MAX_PERSISTED_WISHLIST_KEYS);
    assert.equal(store.has(`${WISHLIST_STORAGE_PREFIX}match-1:std:`), false);
    assert.equal(store.has(`${WISHLIST_STORAGE_PREFIX}match-5:std:`), false);
    assert.equal(store.has(`${WISHLIST_STORAGE_PREFIX}match-6:std:`), true);
    assert.equal(store.has(`${WISHLIST_STORAGE_PREFIX}match-35:std:`), true);
    // Return shape stays clean (no internal updatedAt leaked)
    assert.deepEqual(readPersistedWishlist('match-35:std:', true), { chars: ['char_35'], traps: [] });
  });
});

test('BattleReportsView standby guide, DarkSelectMenu without native <select>, and DeckPool pinyin/slang search', () => {
  // 1. Pinyin / slang operator alias matching used in BattleReportDeckPool
  assert.equal(matchesOperatorQuery(buildOperatorSearchIndex('维什戴尔', 'char_1035_wisdel'), 'ew'), true);
  assert.equal(matchesOperatorQuery(buildOperatorSearchIndex('玛恩纳', 'char_4064_mlynar'), '叔叔'), true);
  assert.equal(matchesOperatorQuery(buildOperatorSearchIndex('纯烬艾雅法拉', 'char_1016_agoat2'), '奶羊'), true);
  assert.equal(matchesOperatorQuery(buildOperatorSearchIndex('玛恩纳', 'char_4064_mlynar'), 'men'), true);
  assert.equal(matchesOperatorQuery(buildOperatorSearchIndex('风絮', 'char_4110_delphn'), '奶羊'), false);

  // 2. BattleReportsView renders 3-point pre-match standby guide when no report is active,
  //    and renders DarkSelectMenu without native <select> when history exists
  const dummyApi = {
    getState: async () => ({ status: 'waiting' as const, report: null, reportRun: 0 }),
    showDiagnostics: async () => {},
    setEnabled: async () => ({ status: 'waiting' as const, report: null, reportRun: 0 }),
    onState: () => () => {},
  };
  const report = makeLiveReport({ livePhase: 'prep' });
  const standbyHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BattleReportsView, {
        api: dummyApi,
        visible: true,
        shared: {
          status: 'waiting',
          records: { history: [] },
          setRecords: () => {},
        },
      }),
    ),
  );
  assert.match(standbyHtml, /d-report-standby/);
  assert.match(standbyHtml, /1\. 进局自动开记/);
  assert.match(standbyHtml, /2\. 采集通道状态/);
  assert.match(standbyHtml, /3\. 赛前准备与复盘/);
  assert.doesNotMatch(standbyHtml, /<select[\s>]/);

  const historyHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BattleReportsView, {
        api: dummyApi,
        visible: true,
        shared: {
          status: 'waiting',
          records: {
            history: [{ key: 'h1', report, label: '历史对局 1', seenAt: Date.now() - 120_000 }],
          },
          setRecords: () => {},
        },
      }),
    ),
  );
  assert.match(historyHtml, /d-dark-select/);
  assert.doesNotMatch(historyHtml, /<select[\s>]/);

  // 3. BattleReportDeckPool search placeholder advertises pinyin/slang support
  const deckHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BattleReportDeckPool, {
        report,
      }),
    ),
  );
  assert.match(deckHtml, /拼音首字母|俗称/);
});

test('R2-Fix-1: unified CN axis units, ursus 4-seat contrast, telemetry donut total parity, Boss 90% defeat bar, ellipsis owner span, HUD DPS contrast & CSS tokens', async () => {
  const { readFileSync } = await import('node:fs');
  const { formatAxisNumber, THEME_CHART_PALETTES, resolveSeatChartColor } = await import('./prtsChartKit');
  const { BattleReportTelemetry } = await import('./BattleReportTelemetry');
  const { BossDamage } = await import('./BattleReportPanels');

  // 1. Unified CN axis units: no 50万 + 1M mixing
  assert.equal(formatAxisNumber(500_000), '50万');
  assert.equal(formatAxisNumber(1_000_000), '100万');
  assert.equal(formatAxisNumber(50_000_000), '5000万');
  assert.equal(formatAxisNumber(100_000_000), '1亿');
  assert.equal(formatAxisNumber(150_000_000), '1.5亿');
  assert.doesNotMatch(formatAxisNumber(1_000_000), /M/);

  // 2. Ursus 4-seat hue separation (all 5 colors distinct across all self seats)
  const ursus = THEME_CHART_PALETTES.ursus;
  assert.equal(new Set([ursus.selfSeat, ...ursus.peerSeats]).size, 5);
  assert.notEqual(resolveSeatChartColor(ursus, 1, false), resolveSeatChartColor(ursus, 4, false));

  // 3. Telemetry CompositionDonut matches top KPI & header total (1.5亿) with 未细分 slice when channels sum to 1.4亿
  const teleReport = readBattleReport({
    capture: { match: 9100, round: 14, self: 1, phase: 'boss', state: 1 },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '青逝痕' },
    rounds: { 14: { phase: 'boss' } },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'full',
      logic_seconds: 100,
      team_total_damage: 150_000_000,
      team_total_healing: 0,
      operators: [
        {
          char_id: 'char_4046_ebnhlz', name: '黑键', seat: 1, on_field: true,
          total_damage: 150_000_000, summon_damage: 0,
          physical: 20_000_000, arts: 100_000_000, elemental: 15_000_000, true: 5_000_000,
          healing: 0, active_dps: 1_500_000, pulse_dps: null, span_dps: 1_500_000,
          active_seconds: 100, presence_seconds: 100, hits: 40, share_ratio: 1, children: [],
        },
      ],
      rounds: {},
    },
  });
  const teleHtml = withMockBrowser(() => renderToStaticMarkup(createElement(BattleReportTelemetry, { report: teleReport })));
  assert.match(teleHtml, /未细分/);
  assert.doesNotMatch(teleHtml, />1\.4亿</);
  assert.ok((teleHtml.match(/1\.5亿/g)?.length ?? 0) >= 3, 'KPI, donut center, and table header must all report 1.5亿');

  // 4. BossDamage: defeated Boss with 1.62亿 / 1.8亿 (90%) normalizes bar to 100%, labels 已记录 90% · 已击破, and wraps long owner in .d-boss-op-owner
  const longName = '超长二十四字符昵称测试_Alpha_Beta_Gamma_123456';
  const bossReport = readBattleReport({
    capture: { match: 9101, round: 14, self: 1, phase: 'end', state: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: longName, 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    defeated_boss_rounds: [14],
    rounds: {
      14: {
        phase: 'end',
        boss_ended: true,
        boss_hp: 180_000_000,
        boss_status: 'settlement',
        boss_damage: { 1: 81_000_000, 2: 40_500_000, 3: 24_300_000, 4: 16_200_000 },
        boss_official: [{ player: 1, identifier: 101, char_id: 'char_4046_ebnhlz', operator_name: '黑键', damage: 81_000_000 }],
      },
    },
  });
  const bossHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(BossDamage, {
        report: bossReport,
        number: 14,
        onRound: () => {},
        reference: null,
        onPreview: () => {},
      }),
    ),
  );
  assert.match(bossHtml, /已记录 90% · 已击破/);
  assert.doesNotMatch(bossHtml, /100% · 已击破/);
  assert.match(bossHtml, /width:50%/);
  assert.match(bossHtml, /class="d-boss-op-owner"/);

  // 5. HudStripApp DPS bars render dark text-shadow and never paint bright yellow #FFF04D on top of yellow bar
  const hudHtml = withMockBrowser(() =>
    renderToStaticMarkup(
      createElement(HudStripApp, {
        initialPage: 'dps',
        previewState: {
          open: true,
          locked: false,
          scale: 'md',
          shortcut: '',
          shortcutAvailable: false,
          status: 'listening',
          guide: { round: 14, compTitle: '', paceTip: '', suggestedOperators: [] },
          report: {
            capture: { match: 9102, round: 14, self: 1, phase: 'boss', state: 1 },
            battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
            players: { 1: '青逝痕', 2: '队友二' },
            rounds: {
              14: {
                phase: 'boss',
                boss_hp: 10_000_000,
                boss_status: 'settlement',
                boss_damage: { 1: 6_000_000, 2: 3_000_000 },
                boss_official: [{ player: 1, identifier: 101, char_id: 'char_4046_ebnhlz', operator_name: '黑键', damage: 5_000_000 }],
              },
            },
          },
        },
      }),
    ),
  );
  assert.match(hudHtml, /text-shadow:0 1px 2px rgba\(0, 0, 0, 0\.92\)/);
  assert.doesNotMatch(hudHtml, /#FFF04D/i);

  // 6. CSS structural invariants for Telemetry Lite topbar, DeckPool 4-theme tokens & Shop overlay bottom glow
  const liteCss = readFileSync(new URL('./telemetryLite.css', import.meta.url), 'utf8');
  assert.match(liteCss, /@container lite \(max-width: 1240px\)/);
  assert.match(liteCss, /@container lite \(max-width: 1100px\)/);
  assert.match(liteCss, /data-font-scale="xl"/);

  const reportCss = readFileSync(new URL('./battleReports.css', import.meta.url), 'utf8');
  assert.match(reportCss, /:root\s*\{[^}]*--covered:/s);
  assert.match(reportCss, /:root\s*\{[^}]*--breached:/s);
  assert.match(reportCss, /html\[data-theme="ursus"\][^}]*--rp-slash:#ff9f1c/s);

  const shopCss = readFileSync(new URL('./shopOverlay.css', import.meta.url), 'utf8');
  assert.match(shopCss, /0 -1\.5px 4px 0 var\(--go-triple-glow\)/);
  assert.doesNotMatch(shopCss, /0 0 14px 1\.5px var\(--go-triple-halo\)/);
});

test('showSubtagProb defaults to true, formats 余N/M · X.X% vs 余N/M when off, and survives legacy main-process state packets', () => {
  resetSlotLayoutHintCache();
  assert.equal(DEFAULT_SHOP_OVERLAY_PREFS.showSubtagProb, true);

  const report = makeLiveReport({
    livePhase: 'prep',
    shopLevel: 3,
    deployed: [{ char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false }],
    bench: [{ char_id: 'char_237_gravel', name: '砾', tier: 2, is_golden: false }],
    shopGoods: [
      { kind: 'operator', slot: 0, price: 2, frozen: false, char_id: 'char_237_gravel', name: '砾', tier: 2 },
      { kind: 'operator', slot: 1, price: 1, frozen: false, char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 },
    ],
  });
  const targets: ShopTargetEntry[] = [
    { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 2, mode: 'key' },
    { id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 1, mode: 'track' },
  ];

  const withProb = buildGameOverlayPayload({
    report,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets,
    productMode: 'full',
  });
  const withProbByName = new Map(withProb.shopMarkers.map(m => [m.name, m]));
  const gravelPct = verifiedRollPct(computeOperatorOdds(report.deckPool!, report.deckPool!.operators[2], 3));
  assert.equal(withProbByName.get('砾')?.subtag, `已有2 · 余8/14 · ${gravelPct}%`);

  const withoutProb = buildGameOverlayPayload({
    report,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, showSubtagProb: false },
    targets,
    productMode: 'full',
  });
  const withoutProbByName = new Map(withoutProb.shopMarkers.map(m => [m.name, m]));
  assert.equal(withoutProbByName.get('砾')?.subtag, '已有2 · 余8/14');
  assert.equal(withoutProbByName.get('幽灵鲨')?.subtag, '余9/12');

  // Legacy main-process IPC packet without showSubtagProb must preserve local false preference
  withMockBrowser(() => {
    writeLocalShopOverlayPrefs({ showSubtagProb: false });
    const legacyMainReply = {
      enabled: true,
      uiScale: 100,
      autoTriple: true,
      stopOnGold: true,
      showSubtag: true,
      suggestUpgrade: true,
      slotOrderMode: 'auto',
      shortcut: '',
    };
    const merged = normalizeShopOverlayPrefs(legacyMainReply, readLocalShopOverlayPrefs());
    assert.equal(merged.showSubtagProb, false);

    // Calibration modal renders checkbox unchecked and disabled when showSubtag is false
    const calOffHtml = renderToStaticMarkup(
      createElement(ShopTargetModal, {
        open: true,
        onClose: () => {},
        initialView: 'calibrate',
        prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, showSubtag: false, showSubtagProb: false },
      }),
    );
    assert.match(calOffHtml, /副标显示单刷概率/);
    assert.match(calOffHtml, /<input type="checkbox" disabled=""\s*\/><span>副标显示单刷概率/);
  });
});

test('safeGpu recovery UI renders relaunch button when handler/bridge is available and degrades gracefully on legacy shells', () => {
  // 1. Legacy shell (no bridge, no handler) -> keeps placeholder, no recovery button, shows startup-prefs.json hint in modal
  const legacyInlineHtml = renderToStaticMarkup(
    createElement(ShopTargetInlineBar, {
      variant: 'picker',
      enabled: true,
      onToggleEnabled: () => {},
      onOpenModal: () => {},
      targets: [],
      covenants: [],
      safeGpu: true,
    }),
  );
  assert.match(legacyInlineHtml, /安全图形模式已停用覆层/);
  assert.doesNotMatch(legacyInlineHtml, /st-safe-gpu-recover-btn/);

  const legacyModalHtml = renderToStaticMarkup(
    createElement(ShopTargetModal, {
      open: true,
      onClose: () => {},
      safeGpu: true,
    }),
  );
  assert.match(legacyModalHtml, /st-safe-gpu-banner/);
  assert.match(legacyModalHtml, /startup-prefs\.json/);
  assert.doesNotMatch(legacyModalHtml, /st-safe-gpu-recover-btn/);

  // 2. New shell (handler or electronAPI.relaunchNormalGpu present) -> shows one-click recovery button in inline bar & modal
  const activeInlineHtml = renderToStaticMarkup(
    createElement(ShopTargetInlineBar, {
      variant: 'picker',
      enabled: true,
      onToggleEnabled: () => {},
      onOpenModal: () => {},
      targets: [],
      covenants: [],
      safeGpu: true,
      onRelaunchNormalGpu: () => {},
    }),
  );
  assert.match(activeInlineHtml, /st-safe-gpu-recover-btn/);
  assert.match(activeInlineHtml, /恢复标准模式并重启/);

  const drawerInlineHtml = renderToStaticMarkup(
    createElement(ShopTargetInlineBar, {
      variant: 'drawer',
      enabled: true,
      onToggleEnabled: () => {},
      onOpenModal: () => {},
      targets: [],
      covenants: [],
      safeGpu: true,
      onRelaunchNormalGpu: () => {},
    }),
  );
  assert.match(drawerInlineHtml, /st-safe-gpu-recover-btn/);
  assert.match(drawerInlineHtml, />恢复标准模式</);

  const activeModalHtml = renderToStaticMarkup(
    createElement(ShopTargetModal, {
      open: true,
      onClose: () => {},
      safeGpu: true,
      onRelaunchNormalGpu: () => {},
    }),
  );
  assert.match(activeModalHtml, /st-safe-gpu-banner/);
  assert.match(activeModalHtml, /st-safe-gpu-recover-btn is-modal/);
  assert.match(activeModalHtml, /恢复标准模式并重启/);
});

test('ShopTargetModal calibration view renders left companion fine-tune controls and preserves companion calibration across legacy native prefs replies', () => {
  const calHtml = renderToStaticMarkup(
    createElement(ShopTargetModal, {
      open: true,
      onClose: () => {},
      initialView: 'calibrate',
      prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, companionOffsetX: -24, companionOffsetY: 8, companionScale: 96 },
    }),
  );
  assert.match(calHtml, /data-testid="companion-calibration-card"/);
  assert.match(calHtml, /左侧队友伴生框微调/);
  assert.match(calHtml, /data-testid="companion-offset-x-val"[^>]*value="-24"/);
  assert.match(calHtml, /data-testid="companion-offset-y-val"[^>]*value="8"/);
  assert.match(calHtml, /data-testid="companion-scale-val"[^>]*value="96"/);
  assert.match(calHtml, /aria-label="左框左移1"/);
  assert.match(calHtml, /aria-label="商店框下移1"/);
  assert.match(calHtml, /data-testid="companion-cal-preset-default"/);
  assert.match(calHtml, /data-testid="companion-cal-preset-win2k_max"/);
  assert.match(calHtml, /data-testid="companion-cal-preset-win1080_max"/);
  assert.match(calHtml, /data-testid="companion-lock-visible-toggle"/);

  withMockBrowser(() => {
    writeLocalShopOverlayPrefs({
      companionOffsetX: -32,
      companionOffsetY: 4,
      companionScale: 97,
      companionLockVisible: true,
    });
    const legacyNativeState = {
      enabled: true,
      uiScale: 100,
      autoTriple: true,
      stopOnGold: true,
      showSubtag: true,
      suggestUpgrade: true,
      slotOrderMode: 'auto',
      shortcut: '',
    };
    const merged = normalizeShopOverlayPrefs(legacyNativeState, readLocalShopOverlayPrefs());
    assert.equal(merged.companionOffsetX, -32);
    assert.equal(merged.companionOffsetY, 4);
    assert.equal(merged.companionScale, 97);
    assert.equal(merged.companionLockVisible, true);
  });
});

test('HUD and modal respect personal DIY pools, live bonds before squad/static, and the same bans as the shop', () => {
  const ghost = { char_id: 'char_143_ghost', name: '幽灵鲨', tier: 1 };
  const remote = { char_id: 'char_diy_foreign', name: '他席外援', tier: 5, bonds: ['preciShip'], personal_seat: 2 };
  const local = { char_id: 'char_diy_local', name: '本席外援', tier: 5, bonds: ['preciShip'], personal_seat: 1 };
  const squad = [{ ...ghost, chess_id: 'sq_1', bonds: ['yanShip'], is_banned: false }];
  const report = makeLiveReport({
    squad, deckOperators: [remote, local, { ...ghost, bonds: ['preciShip'] }],
    shopGoods: [{ ...ghost, kind: 'operator', slot: 0, price: 1, frozen: false }],
  });
  assert.equal(report.self, 1);
  assert.equal(report.deckPool?.operators[0].personalSeat, 2);
  const empty = new Set<string>();
  const base = buildShopTargetCatalog(null, empty, empty);
  const catalog = buildShopTargetCatalog(report, empty, empty);
  assert.equal(catalog.catalogOperators.some(op => op.id === remote.char_id), false);
  assert.equal(catalog.dynamicCovenantsByOp.has(remote.char_id), false);
  assert.deepEqual(catalog.catalogOperators.find(op => op.id === ghost.char_id)?.bonds, ['精准']);
  assert.equal(catalog.counts.get('精准'), base.counts.get('精准')! + 2);
  assert.equal(catalog.counts.get('阿戈尔'), base.counts.get('阿戈尔')! - 1);
  const squadOnly = buildShopTargetCatalog(makeLiveReport({ squad, deckOperators: [] }), empty, empty);
  assert.deepEqual(squadOnly.catalogOperators.find(op => op.id === ghost.char_id)?.bonds, ['炎']);
  const banned = buildShopTargetCatalog(report, new Set(['精准']), empty);
  assert.equal(banned.counts.has('精准'), false);
  assert.ok(banned.blockedIds.has(ghost.char_id) && banned.blockedIds.has(local.char_id));
  const input = { report, live: true, prefs: DEFAULT_SHOP_OVERLAY_PREFS, targets: [], covenants: ['精准'] };
  assert.equal(buildGameOverlayPayload(input).shopMarkers[0]?.name, ghost.name);
  assert.deepEqual(buildGameOverlayPayload({ ...input, bannedCovenants: ['精准'] }).shopMarkers, []);
  const html = withMockBrowser(() => renderToStaticMarkup(createElement(ShopTargetModal, {
    open: true, onClose: () => {}, report, bannedCovenants: ['精准'],
  })));
  assert.doesNotMatch(html, /他席外援/);
  assert.match(html, /本席外援/);
  const find = (q: string, tier = 0, covenant: string | null = null) =>
    filterShopTargetOperators(catalog.catalogOperators, tier, q, covenant).map(op => op.id);
  for (const q of ['精准', 'jingzhun', 'JZ', '幽灵鲨', 'youlingsha']) {
    assert.ok(find(q, 1, '精准').includes(ghost.char_id), q);
  }
  assert.ok(!find('精准', 2).includes(ghost.char_id));
  assert.deepEqual(find('幽灵鲨', 1, '阿戈尔'), []);
  assert.ok(!find('阿戈尔').includes(ghost.char_id));
});

test('HUD restores just the filtered covenant in one write and manual tracking overrides exclusions across scopes', () => {
  withMockBrowser(events => {
    const ghost = { id: 'char_143_ghost', name: '幽灵鲨', tier: 1, kind: 'operator' as const };
    const frost = { id: 'char_193_frostl', name: '霜叶' };
    const options = { compId: 'hud' };
    setShopTargetCovenants(['阿戈尔', '灵巧'], options);
    toggleShopTargetCovenantExclusion(ghost.id);
    toggleShopTargetCovenantExclusion(ghost.id, options);
    toggleShopTargetCovenantExclusion(frost.id, options);
    const before = events.length;
    const restored = restoreShopTargetCovenantExclusions([ghost], options.compId);
    assert.equal(events.length, before + 1);
    assert.deepEqual(readActiveCovenantExcludedIds(restored, options.compId), [frost.id]);
    assert.deepEqual(readActiveCovenantExcludedIds(restored), [ghost.id]);
    toggleShopTargetCovenantExclusion(ghost.id, options);
    const manual = toggleShopTargetEntry(ghost, { ...options, isCurrentlyActive: false });
    assert.deepEqual(readActiveCovenantExcludedIds(manual, options.compId), [frost.id]);
    assert.equal(manual.compOverrides!.hud.customEntries[0].mode, 'track');
    cycleShopTargetMode({ ...ghost, mode: 'track' }, options);
    const saved = setShopTargetCovenants([], options);
    assert.equal(saved.compOverrides!.hud.customEntries[0].mode, 'key');
    assert.deepEqual(readActiveCovenantExcludedIds(saved, options.compId), []);
    assert.deepEqual(readActiveCovenantExcludedIds(toggleShopTargetEntry(ghost)), []);
  });
});

test('HUD covenant availability uses the main picker pool and applies or removes covenants in one write', () => {
  withMockBrowser(events => {
    const report = makeLiveReport({ livePhase: 'prep', squad: [
      { chess_id: 'sq_diy', char_id: 'char_diy_w_ex', name: '维什戴尔·自选外援', bonds: ['precisionShip'], is_banned: true },
    ] });
    const banned = new Set(['炎']);
    const { counts, blockedIds, catalogOperators } = buildShopTargetCatalog(report, banned, new Set(['风絮']));
    assert.equal(counts.has('炎'), false);
    assert.ok(blockedIds.has('char_diy_w_ex'));
    const available = catalogOperators.filter(op => op.bonds.includes('阿戈尔') && !blockedIds.has(op.id)).length;
    assert.ok(available > 0);
    assert.equal(counts.get('阿戈尔'), available);
    const html = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true, onClose: () => {}, report, bannedCovenants: ['炎'], bannedOperators: ['风絮'],
    }));
    assert.match(html, new RegExp(`data-available="${available}"[^>]+title="[^"]*阿戈尔`));
    assert.match(html, /data-available="0"[^>]+data-banned="1"[^>]+disabled/);
    const options = { compId: 'hud' };
    const saved = setShopTargetCovenants(['阿戈尔', '灵巧'], options);
    assert.equal(events.filter(event => event === SHOP_TARGETS_CHANGE_EVENT).length, 1);
    assert.deepEqual(saved.covenants, []);
    const active = saved.compOverrides!.hud.covenants;
    assert.deepEqual(active, ['阿戈尔', '灵巧']);
    setShopTargetCovenants(active.filter(name => name !== '灵巧'), options);
    assert.deepEqual(readShopTargetUserState().compOverrides!.hud.covenants, ['阿戈尔']);
    assert.equal(events.filter(event => event === SHOP_TARGETS_CHANGE_EVENT).length, 2);
  });
});

test('Covenant selection highlights unbanned operators in grid, supports single-op exclusion, and preserves comp/manual/overlap targets on uncheck', () => {
  withMockBrowser(() => {
    clearAllShopTargets();
    // 1. Pre-select 海沫 (伊比利亚 + 灵巧) manually BEFORE checking 灵巧
    toggleShopTargetEntry({ id: 'char_4066_highmo', kind: 'operator', name: '海沫', tier: 3, mode: 'track' });
    // 2. Check 灵巧 and 伊比利亚
    toggleShopTargetCovenant('灵巧');
    toggleShopTargetCovenant('伊比利亚');
    // 3. Exclude 霜叶 (pure 灵巧) from covenant highlighting
    toggleShopTargetCovenantExclusion('char_193_frostl');

    const stateAfter = readShopTargetUserState();
    assert.deepEqual(stateAfter.covenants, ['灵巧', '伊比利亚']);
    assert.deepEqual(readActiveCovenantExcludedIds(stateAfter), ['char_193_frostl']);

    // Verify grid SSR: 灵巧 op 卡达 lights up as data-mode="covenant" with 凑·灵巧, 霜叶 is excluded, 海沫 stays manual track,
    // and top 已盯目标 (1) is NOT bloated by covenant-derived operators.
    const modalHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      onClose: () => {},
      bannedOperators: ['陨星'],
    }));
    assert.match(modalHtml, /已盯目标 \(1\)/, 'top pill list must stay unbloated by covenant selection');
    assert.match(modalHtml, /data-testid="shop-cov-coverage-meta"/);
    assert.match(modalHtml, /排除 1/);
    assert.match(modalHtml, /data-selected="1" data-mode="covenant"[^>]*title="卡达[^"]*凑·灵巧|卡达[^"]*因勾选盟约「灵巧」/);
    assert.match(modalHtml, /data-selected="0" data-mode="" data-covenant-excluded="1"[^>]*title="霜叶/);

    // Verify PC shop overlay payload skips excluded 霜叶 while still highlighting unbanned 卡达
    const prepReport = makeLiveReport({
      livePhase: 'prep',
      shopLevel: 3,
      shopGoods: [
        { kind: 'operator', slot: 0, price: 1, frozen: false, char_id: 'char_328_cammou', name: '卡达', tier: 1 },
        { kind: 'operator', slot: 1, price: 1, frozen: false, char_id: 'char_193_frostl', name: '霜叶', tier: 1 },
        { kind: 'operator', slot: 2, price: 1, frozen: false, char_id: 'char_219_meteo', name: '陨星', tier: 1 },
      ],
    });
    const overlayPayload = buildGameOverlayPayload({
      report: prepReport,
      live: true,
      prefs: DEFAULT_SHOP_OVERLAY_PREFS,
      targets: stateAfter.customEntries,
      covenants: stateAfter.covenants,
      covenantExcludedIds: readActiveCovenantExcludedIds(stateAfter),
      bannedOperators: ['陨星'],
    });
    assert.deepEqual(
      overlayPayload.shopMarkers.map(m => m.name),
      ['卡达'],
      'excluded 霜叶 and banned 陨星 must be skipped while unbanned 卡达 highlights',
    );

    // 4. Uncheck 灵巧:
    //    - 霜叶's stale exclusion is pruned (no longer covered by remaining 伊比利亚)
    //    - Manual 海沫 MUST be preserved!
    //    - Remaining 伊比利亚 still covers 伊比利亚 operators
    const afterUncheckLingqiao = toggleShopTargetCovenant('灵巧');
    assert.deepEqual(afterUncheckLingqiao.covenants, ['伊比利亚']);
    assert.deepEqual(readActiveCovenantExcludedIds(afterUncheckLingqiao), [], 'stale exclusion for 霜叶 must prune once 灵巧 is unchecked');
    assert.ok(
      afterUncheckLingqiao.customEntries.some(e => e.id === 'char_4066_highmo'),
      'pre-selected manual operator 海沫 must survive unchecking 灵巧',
    );

    // 5. Re-checking 灵巧 cleanly re-selects 霜叶 (no ghost exclusion)
    const afterReCheck = toggleShopTargetCovenant('灵巧');
    const covFrost = resolveOperatorCovenantCoverage(
      { id: 'char_193_frostl', charId: 'char_193_frostl', name: '霜叶', bonds: ['灵巧'] },
      afterReCheck.covenants,
      new Set(),
      new Set(),
      new Set(readActiveCovenantExcludedIds(afterReCheck)),
    );
    assert.equal(covFrost.active, true, 're-checking 灵巧 cleanly restores 霜叶');

    // 6. One-click removal of an operator that is BOTH manually selected and covered by active covenant atomically excludes it
    const afterOneClickOff = removeOrMuteShopTarget(
      { id: 'char_4066_highmo', kind: 'operator', name: '海沫' },
      { alsoExcludeFromCovenant: true },
    );
    assert.equal(afterOneClickOff.customEntries.some(e => e.id === 'char_4066_highmo'), false);
    assert.ok(readActiveCovenantExcludedIds(afterOneClickOff).includes('char_4066_highmo'));

    // 7. Follow-comp mode: unchecking 灵巧 preserves comp-derived targets completely
    const compTargets: ShopTargetEntry[] = [
      { id: 'char_328_cammou', kind: 'operator', name: '卡达', tier: 1, mode: 'key' },
    ];
    toggleShopTargetCovenant('灵巧', { compId: 'comp-test-1' });
    const compUnchecked = toggleShopTargetCovenant('灵巧', { compId: 'comp-test-1' });
    const mergedComp = mergeShopTargets(compTargets, compUnchecked, null, null, {
      hasExplicitComp: true,
      compId: 'comp-test-1',
    });
    assert.equal(mergedComp.some(e => e.id === 'char_328_cammou' && e.source === 'comp'), true);
  });
});

test('v3.2.6 PC overlay calibration: 21:9 shop inset, independent shopCalibration, autoInsets, and PC Lite pair autoTriple', () => {
  // 1. 21:9 ultrawide (3440x1440): shop slot 5 is inset from the physical right edge just like Arknights' SafeArea
  const uwSlot5 = computeShopSlotRect(5, 3440, 1440, 100, 'closure');
  const fhdSlot5 = computeShopSlotRect(5, 1920, 1080, 100, 'closure');
  const uwRightGap = 3440 - (uwSlot5.x + uwSlot5.width);
  const expectedMinInset = Math.round((3440 - 1440 * 2.01) * 0.5);
  assert.ok(uwRightGap > expectedMinInset + 100, `21:9 shop slot 5 must respect ultrawide right inset, got gap ${uwRightGap}`);
  assert.ok(fhdSlot5.x > 0 && fhdSlot5.x + fhdSlot5.width < 1920);

  // 2. Shop calibration offsets & scale shift slot rect cleanly
  const shiftedSlot5 = computeShopSlotRect(5, 1920, 1080, 100, 'closure', { offsetX: -18, offsetY: -12, scale: 100 });
  assert.ok(Math.abs((shiftedSlot5.x - fhdSlot5.x) - (-18)) <= 0.2);
  assert.ok(Math.abs((shiftedSlot5.y - fhdSlot5.y) - (-12)) <= 0.2);
  const scaledSlot5 = computeShopSlotRect(5, 1920, 1080, 100, 'closure', { offsetX: 0, offsetY: 0, scale: 96 });
  assert.ok(scaledSlot5.width < fhdSlot5.width);

  // 3. Auto-anchor insets override default calculation cleanly when locked
  const autoSlot5 = computeShopSlotRect(5, 2560, 1440, 100, 'closure', null, { left: 100, right: 100, locked: true });
  const raw2kSlot5 = computeShopSlotRect(5, 2560, 1440, 100, 'closure');
  assert.ok((raw2kSlot5.x + raw2kSlot5.width) - (autoSlot5.x + autoSlot5.width) >= 60);
  assert.ok(autoSlot5.width < raw2kSlot5.width);

  // 4. GameOverlayApp renders shopCalibration badge and respects IPC-supplied calibration (never reading localStorage)
  const calHtml = renderToStaticMarkup(
    createElement(GameOverlayApp, {
      initialPayload: {
        matchKey: 'none',
        active: false,
        shopMarkers: [],
        upgradeTargetLevel: null,
        totalSlots: 6,
        uiScale: 100,
        companionCalibration: { offsetX: -25, offsetY: 4, scale: 95 },
        shopCalibration: { offsetX: 10, offsetY: -6, scale: 98 },
      },
      demoMode: true, initialCalibrationPreview: true,
      initialViewport: { width: 2048, height: 1152 },
    }),
  );
  assert.match(calHtml, /左框 X-25 Y\+4 95%/);
  assert.match(calHtml, /商店 X\+10 Y-6 98%/);

  // 5. PC Lite (telemetry) auto-highlights any unbanned 2-copy board pair even with 0 manually selected targets
  const liteReport = readBattleReport({
    capture: { match: 777, round: 5, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '测试' },
    rounds: { 5: { phase: 'prep' } },
    lineups: {
      1: {
        shop_level: 3,
        deployed: [
          { char_id: 'char_193_frostl', name: '霜叶', is_golden: false },
          { char_id: 'char_193_frostl', name: '霜叶', is_golden: false },
        ],
        shop_goods: [
          { slot: 0, kind: 'operator', char_id: 'char_193_frostl', name: '霜叶', tier: 1 },
        ],
      },
    },
  });
  const litePayload = buildGameOverlayPayload({
    report: liteReport,
    live: true,
    prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS },
    targets: [],
    hasExplicitComp: false,
    productMode: 'telemetry',
  });
  assert.equal(litePayload.active, true);
  assert.equal(litePayload.shopMarkers.length, 1);
  assert.equal(litePayload.shopMarkers[0].tier, 'triple');
  assert.equal(litePayload.shopMarkers[0].badge, '★ 差1精锐');
});


test('one Astesi triggers triple or hold in both products, unknown capacity keeps only owned count', () => {
  const unit = { char_id: 'char_274_astesi', name: '星极', tier: 2, is_golden: false };
  const report = makeLiveReport({
    mode: 'mode_multi_abyss', deployed: [unit],
    shopGoods: [{ ...unit, slot: 0, kind: 'operator', price: 2, frozen: false }],
    deckOperators: [{ ...unit, total_copies: 28, taken_total: 30, taken_by: { 1: 1, 2: 29 }, remaining: null }],
  });
  const html = withMockBrowser(() => {
    writePersistedWishlist(buildDeckMatchKey(report), { chars: [unit.char_id], traps: [] });
    return renderToStaticMarkup(createElement(BattleReportDeckPool, { report }));
  });
  assert.match(html, /已抽 30/);
  assert.match(html, /容量待核/);
  assert.doesNotMatch(html, /池已空|0\/28|单刷 0[.%]|建议停 D|金卡按 3 张/);
  for (const productMode of ['full', 'telemetry'] as const) {
    const input = {
      report, live: true, hasExplicitComp: false, productMode,
      prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, autoTriple: true, showSubtag: true, showSubtagProb: true },
      targets: [],
    };
    const marker = buildGameOverlayPayload(input).shopMarkers[0];
    assert.equal(marker.badge, '★ 差1精锐');
    assert.equal(marker.subtag, '已有1');
    const targets: ShopTargetEntry[] = [{ id: unit.char_id, name: unit.name, tier: 2, kind: 'operator', mode: 'hold' }];
    assert.equal(buildGameOverlayPayload({ ...input, targets }).shopMarkers[0].badge, '勿合');
  }
});

test('原生锁定、实框和卸载优先于延迟返回的冷启动快照', async () => {
  const { subscribeGameOverlayState } = await import('./shopTargetStore');
  for (const event of ['initial', 'lock', 'viewport', 'disposed']) {
    let state!: Parameters<GameOverlayBridge['onState']>[0];
    let payload!: Parameters<GameOverlayBridge['onPayload']>[0];
    const updates: string[] = [];
    const snapshot = { shopPositionLocked: false } as GameOverlayBridgeState;
    const off = subscribeGameOverlayState({
      getState: async () => snapshot,
      onState(callback) { state = callback; return () => {}; },
      onPayload(callback) { payload = callback; return () => {}; },
    }, next => updates.push(next.shopPositionLocked ? 'lock' : 'initial'), () => updates.push('viewport'));
    if (event === 'disposed') off();
    if (event === 'lock') state({ ...snapshot, shopPositionLocked: true });
    if (event === 'viewport') payload({ payload: null, viewport: null, shopInsets: null });
    await Promise.resolve();
    assert.deepEqual(updates, event === 'disposed' ? [] : [event]);
    if (event !== 'disposed') off();
  }
});

test('设置窗和 HUD 跟随原生锁定回执，取点未完成时仍可重置或取消', async () => {
  const { FrameSessionControls } = await import('./ShopPositionLock');
  const base = { ...DEFAULT_SHOP_OVERLAY_PREFS, available: true, safeGpu: false, visible: true,
    hasVisibleContent: false, dragging: false, clientSource: 'pc' as const };
  for (const compact of [true, false]) {
    const render = (state: GameOverlayBridgeState) => renderToStaticMarkup(createElement(FrameSessionControls, {
      state, compact, onState: () => assert.fail('mount must not edit calibration'),
    }));
    assert.match(render(base), />自动</);
    assert.match(render({ ...base, shopPositionLocked: true }), />仅店锁</);
    assert.match(render({ ...base, companionPositionLocked: true }), />仅左锁</);
    assert.match(render({ ...base, companionPositionLocked: true, shopPositionLocked: true }), />已锁</);
    const active = { ...base, pickTarget: 'shop' as const, pickId: 1, pickDraft: {
      companionOffsetX: 0, companionOffsetY: 0, companionScale: 100, shopOffsetX: 2, shopOffsetY: -6, shopScale: 98,
    } };
    for (const state of [{ ...active, pickDraft: null }, { ...active, pickPartial: true }]) {
      const html = render(state);
      assert.match(html, /disabled="">完成锁定/);
      assert.equal(html.match(/disabled=""/g)?.length, 1);
      assert.match(html, />重置默认</);
      assert.match(html, />取消</);
    }
    assert.doesNotMatch(render(active), /disabled=""/);
    assert.match(render({ ...active, pickResetSeq: 0 }), />重置商店</);
    assert.match(render({ ...active, pickResetSeq: 1, pickTarget: 'left' }), />重置左框</);
  }
});

test('visual estimates do not override explicit calibration or reuse the board fit for shop rendering', () => {
  const board = { left: 0, right: 0, locked: true, uiScale: 95 };
  const shop = { left: 0, right: 0, locked: true, uiScale: 90 };
  assert.equal(resolveOverlayUiScale(100, board), 95);
  assert.equal(resolveOverlayUiScale(100, shop), 90);
  assert.equal(resolveOverlayUiScale(96, board), 96);
  assert.equal(resolveOverlayUiScale(100, { ...board, locked: false }), 100);
  assert.equal(resolveOverlayUiScale(100, null), 100);
  for (let i = 0; i < 4; i++) {
    const av = computeCompanionSlotGeometry(i, 1920, 1080, 100, 4, null, board).avatar;
    assert.ok(Math.abs(1 + av.x - 35) <= 2 && Math.abs(45 + av.y - (253 + 126 * i)) < 3);
    assert.ok(Math.abs(av.width - 107) < 3);
  }
});

test('四端首次打开只显示单个校准入口，旧微调不再触发引导', async () => {
  const { MobileShopTargetSheet, DEFAULT_ANDROID_OVERLAY_CALIBRATION } = await import('../mobile/MobileShopTargetSheet');
  for (const productMode of ['full', 'telemetry'] as const) withMockBrowser((_, store) => {
    const desktop = { open: true, onClose: () => {}, productMode };
    const mobile = { ...desktop, enabled: true, onToggleEnabled: () => {} };
    const guide = /data-testid="calibration-guide"/;
    const panel = renderToStaticMarkup(createElement(ShopTargetModal, desktop));
    assert.doesNotMatch(panel, guide);
    assert.equal(panel.match(/>校准框位<\/button>/g)?.length, 1);
    assert.doesNotMatch(renderToStaticMarkup(createElement(ShopTargetModal, { ...desktop, safeGpu: true })), guide);
    assert.doesNotMatch(renderToStaticMarkup(createElement(MobileShopTargetSheet, mobile)), guide);
    const update = () => assert.fail('must not write calibration on mount');
    const phone = renderToStaticMarkup(createElement(MobileShopTargetSheet, { ...mobile, onUpdateCalibration: update }));
    assert.doesNotMatch(phone, guide);
    assert.match(phone, /校准框位/);
    const custom = renderToStaticMarkup(createElement(MobileShopTargetSheet, {
      ...mobile, overlay: true, onUpdateCalibration: update,
      calibration: { ...DEFAULT_ANDROID_OVERLAY_CALIBRATION, shopOffsetXRef: -12 },
    }));
    assert.doesNotMatch(custom, /沿用你的微调|试框|三步速校|授权画面/);
    assert.match(custom, /校准框位/);
    store.set('prts:alignment-guide:v1:' + productMode + ':pc', '1');
    assert.doesNotMatch(renderToStaticMarkup(createElement(ShopTargetModal, desktop)), guide);
    assert.doesNotMatch(renderToStaticMarkup(createElement(MobileShopTargetSheet, { ...mobile, onUpdateCalibration: update })), guide);
  });
});


test('关闭左标仍按本局人数绘制校准网格，离开对局不复用旧席位', async () => {
  const { buildHudCompanionOverlayData } = await import('./hudTelemetryViewModel');
  for (const count of [2, 3, 4]) {
    const parsed = readBattleReport({
      capture: { match: 12, round: 2, self: 1, phase: 'prep' },
      battle_config: { mode_id: 'mode_multi_hard' },
      players: Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, 'P' + (i + 1)])),
      rounds: { 2: { phase: 'prep' } },
    });
    const hidden = buildHudCompanionOverlayData({ parsed, mode: 'off' });
    assert.equal(hidden.visible, false);
    assert.equal(hidden.rows.length, 0);
    assert.equal(hidden.portraitSlots, count);
    const html = renderToStaticMarkup(createElement(GameOverlayApp, {
      initialCompanions: hidden, demoMode: true, initialCalibrationPreview: true, initialViewport: { width: 1440, height: 810 },
    }));
    assert.equal(html.match(/data-testid="overlay-cal-comp-/g)?.length, count);
    assert.doesNotMatch(html, /data-testid="overlay-left-companions"/);
    for (const livePhase of ['lobby', 'idle', 'end']) {
      assert.equal(buildHudCompanionOverlayData({ parsed: { ...parsed, livePhase }, mode: 'off' }).portraitSlots, undefined);
    }
  }
});

test('两点校准反解与最终绘制同源，含 2–4 人、4–6 槽、中间缩放和超宽屏', async () => {
  const { fitFramePoints } = await import('./framePointFit');
  for (const [width, height] of [[1280, 720], [2000, 1125], [2560, 1404], [2560, 1600], [3440, 1440]]) {
    for (const target of ['left', 'shop'] as const) for (const count of target === 'left' ? [2, 3, 4] : [4, 5, 6]) {
      for (const uiScale of [90, 91, 94, 96, 99, 100]) {
        const insets = { locked: true, left: 21, right: 9, uiScale };
        assert.equal(resolveOverlayUiScale(100, insets), uiScale);
        for (const scale of [85, 98, 100, 105, 115]) {
          const cal = { offsetX: 8, offsetY: -6, scale };
          const boxes = Array.from({ length: count }, (_, i) => target === 'left'
            ? computeCompanionSlotGeometry(i, width, height, uiScale, count, cal, insets).avatar
            : computeShopSlotRect(i + 6 - count, width, height, uiScale, 'closure', cal, insets));
          const first = boxes[0], last = boxes[count - 1];
          const a = target === 'left' ? { x: first.x + first.width / 2, y: first.y + first.height / 2 } : first;
          const b = target === 'left' ? { x: last.x + last.width / 2, y: last.y + last.height / 2 }
            : { x: last.x + last.width, y: last.y + last.height };
          if ([a, b].some(p => p.x < 0 || p.y < 0 || p.x >= width || p.y >= height)) continue;
          const grid = { width, height, count, uiScale, target, theme: 'closure' as const, insets };
          assert.deepEqual(fitFramePoints(grid, a, b), cal);
          assert.equal(fitFramePoints(grid, b, a), null);
          assert.equal(fitFramePoints(grid, a, { x: NaN, y: 0 }), null);
          assert.equal(fitFramePoints({ ...grid, count: 1 }, a, b), null);
        }
      }
    }
  }
});

test('左框低估一个百分点时，两点取样可以在原基准上纠正头像中心', async () => {
  const { fitFramePlacement, frameBoxes } = await import('./framePointFit');
  const grid = { width: 1280, height: 720, target: 'left' as const, count: 4, theme: 'closure' as const, uiScale: 94 };
  const points = [184, 263.5, 343, 423].map(y => ({ x: 55.5, y }));
  const picked = fitFramePlacement(grid, { x: 56, y: 184 }, { x: 56, y: 423 });
  assert.ok(picked);
  const boxes = frameBoxes(picked.grid, picked.fit);
  assert.equal(picked.grid.uiScale, 94);
  // Pixel rounding can correct a visible displacement without changing the integer scale.
  const maxError = (rects: typeof boxes) => Math.max(...rects.map((box, i) =>
    Math.hypot(box.x + box.width / 2 - points[i].x, box.y + box.height / 2 - points[i].y)));
  assert.ok(maxError(frameBoxes(grid, { scale: 100, offsetX: 0, offsetY: 0 })) > 1);
  assert.ok(maxError(boxes) < 1);
  const ideal = frameBoxes({ ...grid, uiScale: 95 }, { scale: 100, offsetX: 0, offsetY: 0 });
  const center = (r: typeof boxes[number]) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const fitted = fitFramePlacement(grid, center(ideal[0]), center(ideal[3]));
  assert.equal(fitted?.fit.scale, 101);
});

test('超宽屏校准按物理边距跨越微调上限，左框和商店可独立从贴边切到居中或反向切换', async () => {
  const { fitFramePlacement, fitFramePoints, frameBoxes, frameGridForBasis } = await import('./framePointFit');
  const cal = { offsetX: 4, offsetY: -2, scale: 100 };
  for (const [w, h, physical] of [[2560, 1080, 195], [3440, 1440, 273], [5120, 1440, 614]]) {
    for (const dpi of [1, 1.25, 2]) for (const target of ['left', 'shop'] as const) {
      for (const count of target === 'left' ? [2, 3, 4] : [4, 5, 6]) {
        const width = w / dpi, height = h / dpi, margin = Math.round(physical / dpi);
        const standardInsets = { locked: true, left: margin, right: margin, uiScale: 100 };
        const uiScale = target === 'left' ? 97 : 93;
        const base = { target, width, height, uiScale, count, theme: 'closure' as const, standardInsets };
        for (const to of ['edge', 'center'] as const) {
          const from = to === 'edge' ? 'center' : 'edge';
          const old = frameGridForBasis(base, from), next = frameGridForBasis(base, to);
          const boxes = frameBoxes(next, cal), first = boxes[0], last = boxes[count - 1];
          const a = target === 'left' ? { x: first.x + first.width / 2, y: first.y + first.height / 2 } : first;
          const b = target === 'left' ? { x: last.x + last.width / 2, y: last.y + last.height / 2 }
            : { x: last.x + last.width, y: last.y + last.height };
          assert.equal(fitFramePoints(old, a, b), null);
          const result = fitFramePlacement(old, a, b, from);
          assert.equal(result?.basis, to);
          assert.equal(result?.grid.uiScale, uiScale);
          assert.deepEqual(result?.fit, cal);
          assert.deepEqual(frameBoxes(result!.grid, result!.fit), boxes);
          assert.equal(fitFramePlacement({ ...old, standardInsets: null }, a, b), null, '旧端保持原行为');
        }
      }
    }
  }
  const detected = { left: 31, right: 10, locked: true, uiScale: 94 };
  const grid = frameGridForBasis({ target: 'left', theme: 'closure', width: 3440, height: 1440, count: 3,
    uiScale: 100, standardInsets: { left: 273, right: 273, locked: true }, autoInsets: detected }, 'auto');
  assert.equal(grid.uiScale, 94);
  assert.deepEqual(grid.insets, detected);
  const [top, , bottom] = frameBoxes(grid, cal);
  const center = (r: typeof top) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const placement = fitFramePlacement(grid, center(top), center(bottom), 'auto');
  assert.equal(placement?.basis, 'detected');
  assert.deepEqual(placement?.grid.insets, detected);
});

test('点选草稿只标记成功拟合的组；第二点失败后不能跨组提交上一次的补偿倍率', async () => {
  const { fitFramePoints, frameBoxes, frameDraftPatch } = await import('./framePointFit');
  const initial = { left: { offsetX: 12, offsetY: -5, scale: 98 }, shop: { offsetX: 0, offsetY: 0, scale: 100 } };
  const insets = { locked: true, left: 0, right: 0, physicalLeft: 0, physicalRight: 0, uiScale: 90 };
  const grid = { width: 1920, height: 1080, count: 6, uiScale: 90, target: 'shop' as const, theme: 'closure' as const, insets };
  const boxes = frameBoxes(grid, { ...initial.shop, scale: 111 });
  const a = boxes[0], last = boxes[5];
  const b = { x: last.x + last.width, y: last.y + last.height };
  assert.deepEqual(frameDraftPatch('shop', initial, {}, null).pickTargets, []);
  assert.equal(frameDraftPatch('shop', initial, {}, a).pickPartial, true);
  const shop = fitFramePoints(grid, a, b);
  assert.ok(shop);
  const valid = frameDraftPatch('shop', initial, { shop }, null);
  assert.deepEqual(valid.pickTargets, ['shop']);
  assert.equal(valid.pickPartial, false);
  assert.equal(valid.shopScale, 111);
  const failed = fitFramePoints(grid, a, { ...b, y: a.y });
  for (const target of ['shop', 'left'] as const) {
    const patch = frameDraftPatch(target, initial, { shop: failed, left: initial.left }, null);
    assert.equal(patch.pickPartial, true);
    assert.deepEqual(patch.pickTargets, ['left']);
    assert.equal(patch.shopScale, 100);
  }
  assert.deepEqual(frameDraftPatch('left', initial, { shop, left: initial.left }, null).pickTargets, ['left', 'shop']);
  for (const [configured, effective] of [[90, 90], [96, 96], [100, 90]]) {
    const scale = resolveOverlayEnvelopeUiScale({ prefs: { ...DEFAULT_SHOP_OVERLAY_PREFS, uiScale: configured },
      payload: buildDemoOverlayPayload(100) });
    assert.ok(scale);
    const uiScale = resolveOverlayUiScale(scale, insets);
    assert.equal(uiScale, effective);
    if (configured === 100) assert.deepEqual(frameBoxes({ ...grid, uiScale }, shop), boxes);
  }
});

test('两组锁只显示已确认状态，未识别与窗口阻断不可伪装成自动对齐', async () => {
  const { frameStatus, FrameUndo } = await import('./ShopPositionLock');
  const state = { available: true, clientSource: 'pc', uiScale: 100, companionPositionLocked: true,
    shopPositionLocked: false, autoInsets: { left: 0, right: 0, uiScale: 96, locked: true },
    shopInsets: { left: 0, right: 0, uiScale: 91, locked: true } } as GameOverlayBridgeState;
  assert.equal(frameStatus(state, 'left'), '已锁定 · 96%');
  assert.equal(frameStatus(state, 'shop'), '自动对齐 · 91%');
  assert.equal(frameStatus({ ...state, shopInsets: null }, 'shop'), '标准对齐 · 100%');
  assert.equal(frameStatus({ ...state, clientSource: 'none' }, 'shop'), '等待游戏窗口');
  assert.equal(frameStatus({ ...state, uiScale: 95 }, 'shop'), '手动缩放 · 95%');
  for (const [locked, uiScale] of [[false, 93], [true, 89], [true, 94.5], [true, 101]] as const) {
    assert.equal(frameStatus({ ...state, shopInsets: { left: 0, right: 0, locked, uiScale } }, 'shop'), '标准对齐 · 100%');
  }
  const ready = { ...state, canUndoLeft: true, canUndoShop: true };
  for (const target of ['shop', 'left'] as const) {
    const undo = (state: GameOverlayBridgeState | null) =>
      renderToStaticMarkup(createElement(FrameUndo, { state, target, onFeedback: () => {} }));
    assert.equal(undo(null), '');
    assert.match(undo(ready), /撤销/);
    assert.doesNotMatch(undo(ready), /disabled=""/);
    assert.match(undo({ ...ready, pickTarget: 'left' }), /disabled=""/);
    assert.match(undo({ ...ready, clientSource: 'none' }), /disabled=""/);
    assert.match(undo(state), /disabled=""/);
  }
});

test('货架状态区分协议未命中、画面冲突和旧端等待，独立显示实测槽数', async () => {
  const { describeOverlayLayers } = await import('./shopTargetStore');
  const { frameStatus } = await import('./ShopPositionLock');
  const state = { available: true, clientSource: 'pc', sceneGuard: true, hasShopContent: true,
    shopStage: 'matched', shopUiVisible: false, shopSceneReason: 'conflict', shopSlots: 6 } as GameOverlayBridgeState;
  assert.match(describeOverlayLayers(state), /货架 6 槽 · 已命中目标，画面位置有变化，正在复核原框位/);
  assert.match(frameStatus(state, 'shop'), /复核原框位/);
  assert.match(describeOverlayLayers({ ...state, shopSceneReason: 'popup' }), /弹窗遮挡/);
  assert.match(describeOverlayLayers({ ...state, shopSceneReason: undefined }), /等待商店画面确认/);
  assert.doesNotMatch(describeOverlayLayers({ ...state, shopStage: 'no-hit' }), /已命中目标|复核/);
  assert.doesNotMatch(describeOverlayLayers({ ...state, shopSlots: 7 }), /7 槽/);
});

test('PC 双框草稿直接使用商店外角，屏外偏移整组拉回，默认框和所有槽保持在窗口内', async () => {
  const { fitFramePoints, frameBoxes, visibleCalibration } = await import('./framePointFit');
  for (const [width, height] of [[320, 180], [1280, 720], [1920, 1080], [3440, 1440], [2360, 1640]]) {
    for (const target of ['left', 'shop'] as const) {
      const grid = { width, height, count: target === 'left' ? 4 : 6, uiScale: 100, target,
        theme: 'closure' as const, insets: null };
      const extreme = { offsetX: -120, offsetY: 120, scale: 115 };
      for (const cal of [extreme, { offsetX: 0, offsetY: 0, scale: 100 }]) {
        const safe = visibleCalibration(grid, cal);
        assert.equal(visibleCalibration(grid, safe), safe);
        for (const r of frameBoxes(grid, safe)) {
          assert.ok(r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 && r.x + r.width <= width && r.y + r.height <= height);
        }
      }
      if (target !== 'shop') continue;
      for (const count of [4, 5, 6]) {
        const shop = { ...grid, count };
        const cal = { offsetX: 8, offsetY: -6, scale: 102 };
        const boxes = frameBoxes(shop, cal);
        const a = boxes[0], last = boxes[count - 1];
        const b = { x: last.x + last.width, y: last.y + last.height };
        assert.deepEqual(fitFramePoints(shop, a, b), cal);
        assert.equal(fitFramePoints(shop, a, { ...b, y: a.y }), null);
      }
    }
  }
});

test('校准只接受同一会话、同一目标、同一组点位且已接管点击的回执', async () => {
  const { frameDraftAccepted, frameDraftPatch } = await import('./framePointFit');
  const initial = { left: { offsetX: 2, offsetY: 3, scale: 100 }, shop: { offsetX: 5, offsetY: -6, scale: 95 } };
  const draft = frameDraftPatch('shop', initial, {}, null);
  const pickDraft = { companionOffsetX: 2, companionOffsetY: 3, companionScale: 100, shopOffsetX: 5, shopOffsetY: -6, shopScale: 95 };
  const reply = { pickId: 7, pickTarget: 'shop' as const, pickDraft, pickPartial: false, calibrationPending: false };
  assert.equal(frameDraftAccepted(draft, 7, reply), true);
  const modern = frameDraftPatch('shop', initial, { shop: initial.shop }, null, { shop: 'edge' }, 2);
  const ack = { ...reply, pickResetSeq: 2, pickTargets: modern.pickTargets, pickBases: modern.pickBases };
  assert.equal(frameDraftAccepted(modern, 7, ack), true);
  assert.equal(frameDraftAccepted(modern, 7, { ...ack, pickResetSeq: 1 }), false);
  assert.equal(frameDraftAccepted(modern, 7, { ...ack, pickBases: { shop: 'auto' } }), false);
  assert.equal(frameDraftAccepted(modern, 7, { ...ack, pickTargets: ['left'] }), false);
  for (const change of [{ pickId: 6 }, { pickTarget: 'left' as const }, { pickTarget: null }, { pickDraft: null },
    { calibrationPending: true }, { pickPartial: true }, { pickDraft: { ...pickDraft, shopOffsetY: 0 } }]) {
    assert.equal(frameDraftAccepted(draft, 7, { ...reply, ...change }), false);
  }
});

test('PC 校准按有效画面换算微调，仅确认当前组，切组或未完成取点不会提交上一份草稿', async () => {
  const { frameMoveSteps, nudgeFrame, selectedFrameDraft } = await import('./framePickerEdit');
  const grid = { width: 1920, height: 1080, uiScale: 95, target: 'left' as const, count: 4, theme: 'closure' as const };
  const initial = { left: { offsetX: 7, offsetY: -3, scale: 97 }, shop: { offsetX: 5, offsetY: 3, scale: 102 } };
  assert.deepEqual(frameMoveSteps(grid, false), { offsetX: 1, offsetY: 1 });
  assert.deepEqual(frameMoveSteps(grid, true), { offsetX: 2, offsetY: 1 });
  const wide = { ...grid, width: 2560, insets: { left: 0, right: 0, locked: true } };
  assert.deepEqual(frameMoveSteps(wide, true), { offsetX: 3, offsetY: 1 });
  assert.deepEqual(frameMoveSteps({ ...wide, insets: { left: 195, right: 195, locked: true } }, true),
    { offsetX: 2, offsetY: 1 });
  const before = { grid };
  const one = nudgeFrame(before, initial.left, 'offsetX', 1)!;
  assert.deepEqual(one.fit, { offsetX: 8, offsetY: -3, scale: 97 });
  const held = nudgeFrame(one, initial.left, 'offsetX', 1, before)!;
  assert.equal(held.fit!.offsetX, 9);
  assert.equal(held.previous, before);
  const nudged = nudgeFrame(held, initial.left, 'scale', 1)!;
  assert.equal(nudged.fit!.scale, 98);
  assert.equal(nudged.previous, held);
  const draft = selectedFrameDraft(initial, nudged, false, 1);
  assert.deepEqual(draft.pickTargets, ['left']);
  assert.equal(draft.shopOffsetX, initial.shop.offsetX);
  assert.equal(draft.pickPartial, false);
  assert.equal(selectedFrameDraft(initial, nudged, true, 1).pickPartial, true);
  const failed = selectedFrameDraft(initial, { ...nudged, fit: null }, false, 1);
  assert.equal(failed.pickPartial, true);
  assert.deepEqual(failed.pickTargets, []);
  const shop = { grid: { ...grid, target: 'shop' as const }, basis: 'auto' as const, fit: { offsetX: 0, offsetY: 0, scale: 100 } };
  const moved = nudgeFrame(shop, initial.shop, 'offsetY', -1)!;
  const other = selectedFrameDraft(initial, moved, false, 2);
  assert.deepEqual(other.pickTargets, ['shop']);
  assert.deepEqual(other.pickBases, { shop: 'detected' });
  assert.equal(other.companionOffsetX, 7);
  assert.equal(other.shopOffsetY, -1);
  assert.equal(moved.previous, shop);
  assert.equal(nudgeFrame(before, { ...initial.left, scale: 115 }, 'scale', 1), null);
  assert.equal(nudgeFrame(before, { ...initial.left, offsetX: 120 }, 'offsetX', 1), null);
  assert.equal(nudgeFrame(before, { ...initial.left, offsetX: -29 }, 'offsetX', -1), null, '微调不能把首格移出边界');
});

test('常驻双框校准保留手动锁定、重置、取消和无窗口提示，不再显示引导和倒计时', async () => {
  const previewHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialPayload: buildDemoOverlayPayload(100),
    initialCalibrationPreview: true,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.doesNotMatch(previewHtml, /双区对齐校准预览|左框 X|商店 X|overlay-cal-guide|overlay-calibration|8 秒|倒计时|试框/);
  const { FramePointPicker } = await import('./FramePointPicker');
  const grid = { width: 1920, height: 1080, uiScale: 100, theme: 'closure' as const, insets: null };
  for (const initialTarget of ['shop', 'left'] as const) {
    const picker = renderToStaticMarkup(createElement(FramePointPicker, {
      initialTarget, pickId: 1, left: { ...grid, target: 'left', count: 3 }, shop: { ...grid, target: 'shop', count: 5 },
    }));
    assert.equal(picker.match(/data-frame="left"/g)?.length, 3);
    assert.equal(picker.match(/data-frame="shop"/g)?.length, 5);
    assert.match(picker, initialTarget === 'shop' ? /点卡槽1左上角/ : /点最上头像中心/);
    assert.match(picker, />完成锁定<.*>重置默认<.*>取消</);
    assert.match(picker, /正在准备校准/);
    assert.match(picker, /空白处右键取消/);
    assert.match(picker, /两点重定/);
    assert.match(picker, /按住看原位置/);
    assert.match(picker, /百分比/);
    assert.match(picker, initialTarget === 'shop' ? /仅保存商店框/ : /仅保存左框/);
    assert.match(picker, /class="go-pick-save" disabled/);
    assert.doesNotMatch(picker, />贴边<|>居中</);
    const ultra = { ...grid, width: 3440, height: 1440, standardInsets: { locked: true, left: 273, right: 273 } };
    const modern = renderToStaticMarkup(createElement(FramePointPicker, {
      initialTarget, pickId: 2, resetSeq: 0, left: { ...ultra, target: 'left', count: 3 }, shop: { ...ultra, target: 'shop', count: 5 },
    }));
    assert.match(modern, />贴边<.*>居中</);
    assert.match(modern, initialTarget === 'left' ? />重置左框</ : />重置商店</);
  }

  withMockBrowser(() => {
    const activeModalHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      initialView: 'calibrate',
      onClose: () => {},
      productMode: 'full',
      initialBridgeState: {
        available: true,
        safeGpu: false,
        enabled: true,
        shortcut: 'Alt+S',
        uiScale: 100,
        autoTriple: true,
        stopOnGold: true,
        showSubtag: true,
        suggestUpgrade: true,
        slotOrderMode: 'auto',
        visible: true,
        hasVisibleContent: false,
        calibrationPending: false,
        pickTarget: 'shop',
        pickId: 1,
        pickDraft: { companionOffsetX: 10, companionOffsetY: 4, companionScale: 100, shopOffsetX: 10, shopOffsetY: -8, shopScale: 100 },
        dragging: false,
        clientSource: 'pc',
        blockingReason: 'ready',
      },
    }));
    assert.doesNotMatch(activeModalHtml, /data-testid="calibration-guide"/, 'calibrate view hides duplicate guide banner');
    assert.match(activeModalHtml, />完成锁定<\/button>/);
    assert.match(activeModalHtml, />重置默认<\/button>/);
    assert.match(activeModalHtml, />取消<\/button>/);
    assert.doesNotMatch(activeModalHtml, /试框|三步|8 秒/);

    const noWindowModalHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      initialView: 'calibrate',
      onClose: () => {},
      productMode: 'full',
      initialBridgeState: {
        available: true,
        safeGpu: false,
        enabled: true,
        shortcut: 'Alt+S',
        uiScale: 100,
        autoTriple: true,
        stopOnGold: true,
        showSubtag: true,
        suggestUpgrade: true,
        slotOrderMode: 'auto',
        visible: false,
        hasVisibleContent: false,
        calibrationPending: true,
        pickTarget: 'shop',
        pickId: 2,
        dragging: false,
        clientSource: 'none',
        blockingReason: 'no-game-window',
      },
    }));
    assert.match(noWindowModalHtml, /等待游戏窗口/);

    // A visible session reports active even if the previous watcher sample saw our own window.
    const prtsCoveredActiveHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      initialView: 'calibrate',
      onClose: () => {},
      productMode: 'full',
      initialBridgeState: {
        available: true,
        safeGpu: false,
        enabled: true,
        shortcut: 'Alt+S',
        uiScale: 100,
        autoTriple: true,
        stopOnGold: true,
        showSubtag: true,
        suggestUpgrade: true,
        slotOrderMode: 'auto',
        visible: true,
        hasVisibleContent: false,
        calibrationPending: false,
        prtsOccluded: true,
        pickTarget: 'left',
        pickId: 3,
        dragging: false,
        clientSource: 'pc',
        blockingReason: 'ready',
      },
    }));
    assert.match(prtsCoveredActiveHtml, /校准中/);
    assert.doesNotMatch(prtsCoveredActiveHtml, /切回游戏|试框|8 秒/);

    // P2-02: watcher-failed shows explicit retry button ("重试探测") instead of cancel-wait
    const watcherFailedHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      initialView: 'calibrate',
      onClose: () => {},
      productMode: 'full',
      initialBridgeState: {
        available: false,
        safeGpu: false,
        enabled: true,
        shortcut: 'Alt+S',
        uiScale: 100,
        autoTriple: true,
        stopOnGold: true,
        showSubtag: true,
        suggestUpgrade: true,
        slotOrderMode: 'auto',
        visible: false,
        hasVisibleContent: false,
        calibrationPending: false,
        dragging: false,
        clientSource: 'none',
        blockingReason: 'watcher-failed',
      },
    }));
    assert.match(watcherFailedHtml, /重试探测/);
    assert.match(watcherFailedHtml, /窗口探测服务已停止/);

    // P2-4: safeGpu disables uiScale slider & updates diagnostic copy to point to top recovery button
    const safeGpuModalHtml = renderToStaticMarkup(createElement(ShopTargetModal, {
      open: true,
      initialView: 'calibrate',
      onClose: () => {},
      productMode: 'full',
      safeGpu: true,
      initialBridgeState: {
        available: false,
        safeGpu: true,
        enabled: true,
        shortcut: 'Alt+S',
        uiScale: 100,
        autoTriple: true,
        stopOnGold: true,
        showSubtag: true,
        suggestUpgrade: true,
        slotOrderMode: 'auto',
        visible: false,
        hasVisibleContent: false,
        calibrationPending: false,
        dragging: false,
        clientSource: 'none',
        blockingReason: 'safe-gpu',
      },
    }));
    assert.match(safeGpuModalHtml, /可点上方「恢复标准模式并重启」尝试恢复/);
    assert.match(safeGpuModalHtml, /aria-label="游戏内界面缩放"[^>]*disabled=""/);
  });
});


test('脱敏诊断只保留边界内的数值、亮度块与最近 16 条状态', async () => {
  const { diagnosticDocument } = await import('../shared/OverlayDiagnosticButton');
  const attack = '<script>private-id</script>';
  const receipt = diagnosticDocument({ session: 3, client: 'mumu', backend: 'wgc', stage: 'matched',
    blocked: attack, leftDrawn: 4, shopDrawn: 3, drawMs: 42, targets: 3, filtered: 2, avoided: 1,
    slots: 5, shopSceneReason: 'conflict' }, false);
  assert.match(receipt, /会话 3 · mumu · wgc/);
  assert.match(receipt, /货架 matched · 5 槽.*画面位置有变化，正在复核原框位/);
  assert.match(receipt, /左标 4 行 · 商店 3 格 · 下发至回执 42 ms/);
  assert.doesNotMatch(receipt, /private-id/);
  const malicious = diagnosticDocument({ session: 3, client: attack, backend: attack, stage: attack,
    leftDrawn: 7, shopDrawn: 16, drawMs: 90000, filtered: -1, blockedBy: attack, slots: 8,
    detectedShopLeft: attack, detectedShopRight: 1, shopSceneReason: attack }, false);
  assert.doesNotMatch(malicious, /private-id|左标 7 行|商店 16 格|90000 ms|8 槽|商店识别|商店检测边距/);
  assert.doesNotMatch(diagnosticDocument({ session: 1, shopSceneReason: '__proto__' }, false), /商店识别/);
  const doc = diagnosticDocument({ width: 2670, height: 1200, density: 384, left: -1, right: attack,
    player: attack, lightMap: 'a'.repeat(288), events: Array(21).fill([1, 0, 0, 1, 0, 1]) }, true);
  assert.match(doc, /2670 × 1200 · DPI 384/);
  assert.equal(doc.match(/<i style/g)?.length, 288);
  assert.equal(doc.match(/1  0  0  1  0  1/g)?.length, 16);
  assert.doesNotMatch(doc, /private-id|-1 /);
  const invalid = diagnosticDocument({ width: 999999, events: [[1, 1, 1, 1, 1, attack]], lightMap: attack }, false);
  assert.doesNotMatch(invalid, /private-id|999999|<i style/);
  assert.doesNotMatch(doc + invalid, /框位与校准|商店锁定|黑边裁切|挖孔模式/);
});

test('诊断按平台校验裁切、锁基准、检测、微调与挖孔枚举，缺字段和非法类型直接省略', async () => {
  const { diagnosticDocument } = await import('../shared/OverlayDiagnosticButton');
  const geometry = {
    rawWidth: 1920, rawHeight: 1200, trimActive: 1, dipWidth: 960, dipHeight: 540,
    left: 25, right: 14, detectedLeft: 30, detectedRight: 12, detectedShopLeft: 15, detectedShopRight: 15,
    uiScale: 100, leftLocked: 0, shopLocked: 1, leftUiScale: 97, shopUiScale: 90, shopLeft: 60, shopRight: 60,
    detectedLeftUiScale: 97, detectedShopUiScale: 100, leftCal: [-120, 4, 85], shopCal: [8, 120, 115],
    cutoutLeft: 102, cutoutRight: 0, cutoutMode: -1, cutoutMarginPct: 12, rotation: 3,
  };
  const pc = diagnosticDocument(geometry, false);
  for (const text of ['原始画面 1920 × 1200 px', '绘制尺寸 960 × 540 DIP', '黑边裁切 是', '全局缩放 100%',
    '左框锁定 否', '左框基准 97%', '左框检测 97%', '左框微调 X -120 / Y 4 / 85%',
    '左框检测边距 30 / 12 px', '左框最终边距 25 / 14 px', '商店检测边距 15 / 15 px',
    '商店锁定 是', '商店基准 90%', '商店检测 100%', '商店最终边距 60 / 60 px', '商店微调 X 8 / Y 120 / 115%']) {
    assert.ok(pc.includes(text), text);
  }
  assert.doesNotMatch(pc, /挖孔|旋转/);
  const mobile = diagnosticDocument(geometry, true);
  assert.match(mobile, /挖孔左右边距 102 \/ 0 px.*挖孔模式 -1.*手动边距 12%.*旋转 3/);
  assert.doesNotMatch(mobile, /黑边裁切|原始画面|检测边距|最终边距/);
  const attack = '<script>private-id</script>';
  const invalid = {
    rawWidth: 0, rawHeight: 1080, dipWidth: 65536, dipHeight: 500, trimActive: 2, uiScale: 89,
    leftLocked: '1', shopLocked: -1, leftUiScale: 100.1, shopUiScale: 101,
    shopLeft: attack, shopRight: 0, detectedLeftUiScale: '90', detectedShopUiScale: 0,
    leftCal: [-121, 1, 100], shopCal: [0, attack, 115], cutoutLeft: -1, cutoutRight: 1,
    cutoutMode: 3, cutoutMarginPct: 13, rotation: 4, title: attack, path: attack,
  };
  for (const platform of [true, false]) {
    assert.doesNotMatch(diagnosticDocument(invalid, platform), /private-id|框位与校准/);
    for (const leftCal of [[1, 2, 116], [0, 0, 84], [0, 0, 100, attack], [1, 2], [1.2, 0, 100], attack]) {
      assert.doesNotMatch(diagnosticDocument({ leftCal }, platform), /private-id|框位与校准/);
    }
  }
});
