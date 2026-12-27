// 青逝痕 Tenkinoko 制作
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { flying } from '../shared/flyingEnemies.json';
import { flyingWaveAlert } from '../shared/flyingWaveAlert';
import { join } from 'node:path';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatTelemetryTotal } from './combatTelemetry';
import { BOND_ID_TO_COVENANT } from './covenantBonds';
import { META_COMPS } from '../data/strongholdData';
import { CURRENT_SEQUENCE_ID, resolveCompSequence } from '../data/seasonMeta';
import { computeFlooredBossHpPct } from './bossAttribution';
import { forecastSpawns, readBattleReport, type BattleRound } from './battleReportData';
import {
  HUD_PREP_REMINDERS_STORAGE_KEY,
  HUD_V2_GUIDE_FONT_DEFAULT_PX,
  HUD_V2_GUIDE_FONT_MAX_PX,
  HUD_V2_GUIDE_FONT_MIN_PX,
  HUD_V2_GUIDE_FONT_STORAGE_KEY,
  HUD_WAVE_ROW_MAX_ITEMS,
  buildHudBossTeamData,
  isHiddenBossPrep,
  buildHudCompanionOverlayData,
  computeMobilePrepReadyState,
  computeHudV2BossStageKey,
  computePrepReadyState,
  computePrepReminders,
  computeSeatWinStreak,
  normalizeHudV2GuideFontPx,
  readHudPrepRemindersEnabled,
  readHudV2GuideFontPx,
  resolveWinStreakTier,
  stripStrategistOverlaySuffix,
  buildHudLeakData,
  buildHudMiniSummary,
  buildHudWavePlan,
  formatHudCnNumber,
  isHudPointInsideRect,
  mergeProtocolBossOperatorRows,
  resolveCovenantBondSlug,
  resolveHudChosenWaveRound,
  resolveHudLegacySyncLockTransition,
  resolveHudV2BossStageTransition,
  resolvePopulatedMultiSeats,
  shouldAutoSwitchDpsOnHudV2Expand,
  sortCompanionSeatsToMatchNativeHud,
  stepHudV2GuideFontPx,
  tokenizeHudTacticalText,
  writeHudPrepRemindersEnabled,
  writeHudV2GuideFontPx,
} from './hudTelemetryViewModel';

test('R15 preparation does not inherit a defeated R14 boss', () => {
  for (const phase of ['prep', 'special_prep']) {
    assert.equal(isHiddenBossPrep(15, phase, { number: 14, bossEnded: true } as BattleRound), true);
    assert.equal(isHiddenBossPrep(15, phase, { number: 15, bossEnded: true } as BattleRound), false);
  }
  assert.equal(isHiddenBossPrep(15, 'boss'), false);
});

const cssStub = `export async function load(url, context, nextLoad) {
  if (url.split('?')[0].endsWith('.css')) return { format: 'module', shortCircuit: true, source: 'export default {};' };
  return nextLoad(url, context);
}`;
register(`data:text/javascript;base64,${Buffer.from(cssStub).toString('base64')}`, import.meta.url);

test('formatHudCnNumber formats 10M+ and 10K+ values cleanly matching HUD compact style', () => {
  assert.equal(formatHudCnNumber(16_200_000), '1,620万');
  assert.equal(formatHudCnNumber(20_075_000), '2,007.5万');
  assert.equal(formatHudCnNumber(20_075_000), formatTelemetryTotal(20_075_000));
  assert.equal(formatHudCnNumber(125_000_000), '1.3亿');
  assert.equal(formatHudCnNumber(125_000_000), formatTelemetryTotal(125_000_000));
  assert.equal(formatHudCnNumber(7_043_000), '704.3万');
  assert.equal(formatHudCnNumber(120_000), '12万');
  assert.equal(formatHudCnNumber(8_540), '8,540');
  assert.equal(formatHudCnNumber(0), '0');
});

test('buildHudMiniSummary covers Boss, Leak, Intel, and Idle stages with prioritized fields', () => {
  const emptyBoss = buildHudBossTeamData({
    parsed: null,
    bossRound: undefined,
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: null,
    soloMode: false,
    selfSeat: 1,
  });
  const emptyLeak = buildHudLeakData({
    parsed: null,
    leakCumulative: true,
    leakSelectedRound: 1,
    soloMode: false,
    selfSeat: 1,
  });

  // 1. Idle stage
  const idle = buildHudMiniSummary({
    hasReport: false,
    effectiveTab: 'intel',
    isBossContext: false,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 1,
    liveShopLevel: 1,
    selfSeat: 1,
    compTitle: '森蚺沙砾机',
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: emptyBoss,
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 1,
    trackedOps: [],
  });
  assert.equal(idle.stage, 'idle');
  assert.equal(idle.segments[0].value, 'PRTS HUD');
  assert.equal(idle.segments[2].value, '森蚺沙砾机');

  // 2. Boss stage matching mockup layout (BOSS | 总伤害 | 时间 | #rank 玩家名 (占比))
  const boss = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: 38,
    bossTeamData: {
      ...emptyBoss,
      bossHp: 16_200_000,
      bossMaxHp: 23_243_000,
      teamTotal: 7_043_000,
      rows: [
        { rank: 1, seat: 1, label: '测试博士', isSelf: true, damage: 3_035_533, dps: 79882, sharePct: 43.1, bossHpPct: 13.1, displayPct: 13, isLowerBound: false, sourceKind: 'server' },
        { rank: 2, seat: 2, label: '队友二号', isSelf: false, damage: 2_100_000, dps: 55263, sharePct: 29.8, bossHpPct: 9.0, displayPct: 9, isLowerBound: false, sourceKind: 'server' },
      ],
    },
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(boss.stage, 'boss');
  assert.equal(boss.tone, 'boss');
  assert.deepEqual(
    boss.segments.map(s => `${s.prefix ?? ''}${s.prefix ? ' ' : ''}${s.value}${s.suffix ? ` ${s.suffix}` : ''}`),
    ['BOSS 1,620万', '总伤害 704.3万', '00:38', '#1 测试博士 (13%)'],
  );

  // 2b. High-total Boss stage (> 10M) keeps 1-decimal precision matching expanded HUD (2,007.5万, not 2,008万)
  const boss20m = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: 45,
    bossTeamData: {
      ...emptyBoss,
      bossHp: 0,
      bossMaxHp: 20_225_000,
      defeated: true,
      teamTotal: 20_075_000,
      rows: [
        { rank: 1, seat: 1, label: '测试博士', isSelf: true, damage: 8_588_000, dps: 190_844, sharePct: 42.8, bossHpPct: 42.5, displayPct: 42, isLowerBound: false, sourceKind: 'server' },
      ],
    },
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(boss20m.segments.find(s => s.key === 'total')?.value, '2,007.5万');

  // 3. Intel stage with empty/scarce poolAlerts and strict silence when healthy
  const emptyPoolAlert = {
    charId: 'char_4046_ebnhlz',
    name: '黑键',
    tier: 6,
    severity: 'empty' as const,
    remaining: 0,
    totalCopies: 5,
    perRollProb: 0,
    fiveRollProb: 0,
    expectedRolls: null,
    selfOwned: 2,
    peers: [],
    reason: 'chase-gold' as const,
    ribbonLabel: '✕ 黑键 库空(0/5)',
    detailLabel: '黑键 公共池已空 (0/5) · 建议停 D',
  };
  const intel = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'intel',
    isBossContext: false,
    soloMode: false,
    isLiteBrand: true,
    roundNo: 4,
    liveShopLevel: 3,
    selfSeat: 1,
    selfHp: 20,
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: emptyBoss,
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 4,
    trackedOps: [{ name: '黑键', remaining: 0, oddsText: '0%' }],
    poolAlerts: [emptyPoolAlert],
    nextWave: { round: 5, enemies: [{ name: '控潮术师', count: 2 }] },
  });
  assert.equal(intel.stage, 'intel');
  assert.equal(intel.segments[0].value, 'R04·3本');
  assert.equal(intel.segments[1].key, 'pool');
  assert.equal(intel.segments[1].tone, 'danger');
  assert.equal(intel.segments[1].value, '✕ 黑键 库空(0/5)');
  assert.equal(intel.segments[2].value, '♥20');
  assert.equal(intel.segments[3].value, '控潮术师×2');

  const intelScarce = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'intel',
    isBossContext: false,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 6,
    liveShopLevel: 6,
    selfSeat: 1,
    selfHp: 18,
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: emptyBoss,
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 6,
    trackedOps: [],
    poolAlerts: [{
      ...emptyPoolAlert,
      name: '维什戴尔',
      severity: 'scarce',
      remaining: 1,
      ribbonLabel: '⚠ 维什戴尔 告急(余1/5 · 7.4%)',
      detailLabel: '维什戴尔 牌池告急 (余1/5 · 单刷 7.4% / 5刷 31.9%) · 注意防抢完',
    }],
  });
  assert.equal(intelScarce.segments[1].key, 'pool');
  assert.equal(intelScarce.segments[1].tone, 'gold');
  assert.equal(intelScarce.segments[1].value, '⚠ 维什戴尔 告急(余1/5 · 7.4%)');

  // Healthy pool (remaining >= 2, poolAlerts = []) must NOT emit any 余N pool segment
  const intelHealthy = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'intel',
    isBossContext: false,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 5,
    liveShopLevel: 4,
    selfSeat: 1,
    selfHp: 22,
    compTitle: '森蚺沙砾机',
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: emptyBoss,
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 5,
    trackedOps: [
      { name: '砾', remaining: 8, oddsText: '24.0%' },
      { name: '森蚺', remaining: 5, oddsText: '12.0%' },
    ],
    poolAlerts: [],
    nextWave: null,
  });
  assert.equal(intelHealthy.segments.some(s => s.key === 'pool' || s.key === 'pool2'), false);
  assert.equal(intelHealthy.segments.some(s => s.value.includes('余')), false);
  assert.equal(intelHealthy.segments[1].key, 'comp');
  assert.equal(intelHealthy.segments[1].value, '森蚺沙砾机');

  // 4. Leak stage with active escapes
  const leak = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'leak',
    isBossContext: false,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 8,
    liveShopLevel: 4,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: emptyBoss,
    leakData: {
      cards: [{
        seat: 1,
        label: '1号',
        isSelf: true,
        hp: 14,
        shopLevel: 4,
        elimRound: undefined,
        eliminated: false,
        leaked: 6,
        assisted: 0,
        covered: 0,
        escaped: 6,
        bonds: { shown: [], hiddenCount: 0, all: [] },
      }],
      enemies: [{ id: 'enemy_1006_shield', name: '重装防御者', count: 3, unitPower: 450 }],
      totalLeaks: 18,
      totalAssisted: 0,
      totalEscaped: 18,
    },
    leakCumulative: false,
    leakSelectedRound: 8,
    trackedOps: [],
  });
  assert.equal(leak.stage, 'leak');
  assert.equal(leak.tone, 'leak-alert');
  assert.equal(leak.segments[0].value, 'R08·4本');
  assert.equal(leak.segments[1].value, '18');
  assert.equal(leak.segments[2].value, '♥14 漏6');
  assert.equal(leak.segments[3].value, '重装防御者×3');
});

test('buildHudWavePlan enforces 2-wave guide+pool budget, 3-wave pure-telemetry budget, zero terminal-anchor rows, and bounded endgame wrapping', () => {
  const waves = Array.from({ length: 15 }, (_, idx) => {
    const r = idx + 1;
    return {
      round: r,
      enemies: [
        { id: `e_a_${r}`, name: '潜伏者', count: 6 },
        { id: `e_b_${r}`, name: '控潮术师', count: 4 },
        { id: `e_c_${r}`, name: '隐形术师', count: 3 },
        { id: `e_d_${r}`, name: '重装防御者', count: 2 },
        { id: `e_e_${r}`, name: '宿主士兵', count: 5 },
        { id: `e_f_${r}`, name: '假想敌：影役', count: 2 },
        { id: `e_g_${r}`, name: '萨卡兹哨兵', count: 2 },
        { id: `e_h_${r}`, name: '帝国炮火先兆者', count: 1 },
        { id: `e_i_${r}`, name: '深池侦察兵', count: 3 },
      ],
    };
  });

  // 1. 有跟打条 + 牌池：固定 2 波零终局行
  const withGuideAndPool = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 6,
    roundNo: 6,
    scale: 'md',
    hasGuideBanner: true,
    trackedOpCount: 2,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(withGuideAndPool.isEndgameExpanded, false);
  assert.equal(withGuideAndPool.displayRows.length, 2);
  assert.deepEqual(withGuideAndPool.displayRows.map(r => r.badgeText), ['本R06', '预R07']);
  assert.equal(withGuideAndPool.displayRows.every(r => r.kind === 'near' && !r.wrapAll), true);
  assert.equal(withGuideAndPool.enrichedWaves.find(w => w.round === 14)?.enemies[0]?.boss, true);
  assert.equal(withGuideAndPool.enrichedWaves.find(w => w.round === 15)?.enemies[0]?.boss, true);

  // 2. 无跟打条（如纯净版/未选跟打阵容）且非 sm 满载牌池：展示近 3 波
  const pureTelemetryMd = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 6,
    roundNo: 6,
    scale: 'md',
    hasGuideBanner: false,
    trackedOpCount: 4,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(pureTelemetryMd.displayRows.length, 3);
  assert.deepEqual(pureTelemetryMd.displayRows.map(r => r.badgeText), ['本R06', '预R07', '预R08']);

  // sm 满载牌池 (>2) 即便无跟打条也缩至 2 波；sm 仅 2 卡无跟打条仍保留 3 波
  const smFullPool = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 6,
    roundNo: 6,
    scale: 'sm',
    hasGuideBanner: false,
    trackedOpCount: 3,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: null,
  });
  assert.deepEqual(smFullPool.displayRows.map(r => r.badgeText), ['本R06', '预R07']);

  const smLightPool = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 6,
    roundNo: 6,
    scale: 'sm',
    hasGuideBanner: false,
    trackedOpCount: 2,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: null,
  });
  assert.deepEqual(smLightPool.displayRows.map(r => r.badgeText), ['本R06', '预R07', '预R08']);

  // 3. R12 无跟打条时展示 R12/R13/R14，R14 首领标签与头像正常注入，无第 4 行终局R15
  const r12 = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 12,
    roundNo: 12,
    scale: 'md',
    hasGuideBanner: false,
    trackedOpCount: 0,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.deepEqual(r12.displayRows.map(r => r.badgeText), ['本R12', '预R13', '预R14']);
  assert.equal(r12.displayRows[2].isBossWave, true);
  assert.equal(r12.displayRows[2].enemies[0].boss, true);

  // 4. R14 双波残局不无限折行防滚轮（R14 + R15 两波时 wrapAll=false，保持单行截断）
  const endgameR14 = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 14,
    roundNo: 14,
    scale: 'md',
    hasGuideBanner: true,
    trackedOpCount: 2,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(endgameR14.isEndgameExpanded, false);
  assert.equal(endgameR14.displayRows.length, 2);
  assert.equal(endgameR14.displayRows[0].wrapAll, false);
  assert.equal(endgameR14.displayRows[1].wrapAll, false);
  assert.equal(endgameR14.displayRows[0].maxItems, 4);
  assert.equal(endgameR14.displayRows[0].enemies[0].boss, true);

  // 5. R15 单波残局适度展开（sm 上限 6，md/lg 上限 8），若上方跟打+4卡满载仍单行防滚轮
  const endgameR15Sm = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 15,
    roundNo: 15,
    scale: 'sm',
    hasGuideBanner: true,
    trackedOpCount: 2,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(endgameR15Sm.isEndgameExpanded, true);
  assert.equal(endgameR15Sm.displayRows.length, 1);
  assert.equal(endgameR15Sm.displayRows[0].wrapAll, true);
  assert.equal(endgameR15Sm.displayRows[0].maxItems, 6);
  assert.equal(endgameR15Sm.displayRows[0].enemies[0].boss, true);

  const endgameR15Md = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 15,
    roundNo: 15,
    scale: 'md',
    hasGuideBanner: false,
    trackedOpCount: 4,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(endgameR15Md.isEndgameExpanded, true);
  assert.equal(endgameR15Md.displayRows[0].wrapAll, true);
  assert.equal(endgameR15Md.displayRows[0].maxItems, 8);

  const endgameR15Cramped = buildHudWavePlan({
    allWaveRounds: waves,
    chosenRound: 15,
    roundNo: 15,
    scale: 'lg',
    hasGuideBanner: true,
    trackedOpCount: 4,
    leader14: { id: 'enemy_9013_acstmk', name: '假想敌：胄' },
    leader15: { id: 'enemy_9018_actrpa', name: '假想敌：铳', portraitId: 'enemy_9018_actrpa_2' },
  });
  assert.equal(endgameR15Cramped.isEndgameExpanded, false);
  assert.equal(endgameR15Cramped.displayRows[0].wrapAll, false);
  assert.equal(endgameR15Cramped.displayRows[0].maxItems, 5);
});

test('mergeProtocolBossOperatorRows merges official Top-3 with self uplink operators up to 6+ sorted rows without duplicating top carry', () => {
  const rows = mergeProtocolBossOperatorRows({
    officialHits: [
      { seat: 2, identifier: 267, charId: 'char_618_acrbot', operatorName: '“暴躁铁皮”', damage: 3435000 },
      { seat: 4, identifier: 108, charId: 'char_180_amgoat', operatorName: '伺夜', damage: 496000 },
      { seat: 4, identifier: 61, charId: 'char_4119_wanqin', operatorName: '耶拉', damage: 368000 },
    ],
    uplinkHits: [
      { seat: 2, identifier: 267, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 3435000 },
      { seat: 2, identifier: 22, charId: 'char_4064_mlynar', operatorName: '玛恩纳', damage: 620000 },
      { seat: 2, identifier: 23, charId: 'char_2025_shu', operatorName: '黍', damage: 245000 },
      { seat: 2, identifier: 24, charId: 'char_4046_ebnhlz', operatorName: '黑键', damage: 185000 },
      { seat: 2, identifier: 25, charId: 'char_237_gravel', operatorName: '砾', damage: 92000 },
    ],
    bossHp: 7437000,
    normalizeName: raw => raw.replace(/[“”"]/g, ''),
    resolveOwner: seat => (seat === 2 ? '我方' : `${seat}号`),
    selfSeat: 2,
  });

  assert.equal(rows.length, 7);
  assert.deepEqual(
    rows.slice(0, 6).map(r => r.name),
    ['暴躁铁皮', '玛恩纳', '伺夜', '耶拉', '黍', '黑键'],
  );
  assert.equal(rows[0].isSelf, true);
  assert.equal(rows[2].isSelf, false);
});

test('mergeProtocolBossOperatorRows avoids double counting duplicate same-name operators and cross-namespace ID collisions', () => {
  // (a) 同席位双暴躁铁皮均在官方榜时（含召唤物 source=1 累加）1对1消费不翻倍
  const bothOfficial = mergeProtocolBossOperatorRows({
    officialHits: [
      { seat: 2, identifier: 267, charId: 'char_618_acrbot', operatorName: '“暴躁铁皮”', damage: 3435000 },
      { seat: 2, identifier: 267, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 1800000 },
    ],
    uplinkHits: [
      { seat: 2, identifier: 501, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 3000000 },
      { seat: 2, identifier: 501, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 435000 },
      { seat: 2, identifier: 502, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 1800000 },
    ],
    bossHp: 8000000,
    normalizeName: raw => raw.replace(/[“”"]/g, ''),
    resolveOwner: seat => `${seat}号`,
    selfSeat: 2,
  });
  assert.equal(bothOfficial.length, 2);
  assert.deepEqual(bothOfficial.map(r => r.damage), [3435000, 1800000]);

  // (b) 同席位双暴躁铁皮一张在官方榜一张仅在上行时不吞卡不虚高
  const oneOfficialOneUplink = mergeProtocolBossOperatorRows({
    officialHits: [
      { seat: 2, identifier: 267, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 3435000 },
    ],
    uplinkHits: [
      { seat: 2, identifier: 501, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 3435000 },
      { seat: 2, identifier: 502, charId: 'char_618_acrbot', operatorName: '暴躁铁皮', damage: 1200000 },
    ],
    bossHp: 8000000,
    normalizeName: raw => raw.replace(/[“”"]/g, ''),
    resolveOwner: seat => `${seat}号`,
    selfSeat: 2,
  });
  assert.equal(oneOfficialOneUplink.length, 2);
  assert.deepEqual(oneOfficialOneUplink.map(r => [r.name, r.damage]), [
    ['暴躁铁皮', 3435000],
    ['暴躁铁皮', 1200000],
  ]);

  // (c) instId = 61（玛恩纳）与 chessId = 61（耶拉）同席位绝不跨命名空间误合并
  const namespaceIsolation = mergeProtocolBossOperatorRows({
    officialHits: [
      { seat: 2, identifier: 61, charId: 'char_4119_wanqin', operatorName: '耶拉', damage: 368000 },
    ],
    uplinkHits: [
      { seat: 2, identifier: 61, charId: 'char_4064_mlynar', operatorName: '玛恩纳', damage: 620000 },
    ],
    bossHp: 2000000,
    normalizeName: raw => raw.replace(/[“”"]/g, ''),
    resolveOwner: seat => `${seat}号`,
    selfSeat: 2,
  });
  assert.equal(namespaceIsolation.length, 2);
  assert.deepEqual(namespaceIsolation.map(r => [r.name, r.damage]), [
    ['玛恩纳', 620000],
    ['耶拉', 368000],
  ]);
});

test('buildHudWavePlan adapts dynamically to 9-round quick mode and 4-round training mode without fabricating R15', () => {
  // 极速模拟 9 回合模式：bossRounds = [9]
  const quickWaves = Array.from({ length: 9 }, (_, idx) => ({
    round: idx + 1,
    enemies: [{ id: `e_q_${idx + 1}`, name: '测试敌怪', count: 3 }],
  }));
  const quickPlan = buildHudWavePlan({
    allWaveRounds: quickWaves,
    chosenRound: 3,
    roundNo: 3,
    scale: 'md',
    hasGuideBanner: false,
    trackedOpCount: 0,
    bossRounds: [9],
    primaryLeader: { round: 9, id: 'enemy_9013_acstmk', name: '蒸汽骑士' },
    hiddenLeader: null,
    leader15: { id: 'enemy_9018_actrpa', name: '不应注入的R15' },
  });
  assert.equal(quickPlan.isEndgameExpanded, false);
  assert.deepEqual(quickPlan.displayRows.map(r => r.badgeText), ['本R03', '预R04', '预R05']);
  assert.equal(quickPlan.enrichedWaves.find(w => w.round === 9)?.enemies[0]?.name, '蒸汽骑士');
  assert.equal(quickPlan.enrichedWaves.find(w => w.round === 9)?.enemies[0]?.boss, true);
  assert.equal(quickPlan.enrichedWaves.some(w => w.round >= 14), false);

  // 入门协议 4 回合模式：bossRounds = [4]，仅注入首领到 R04 而不强塞终局行
  const trainingWaves = Array.from({ length: 4 }, (_, idx) => ({
    round: idx + 1,
    enemies: [{ id: `e_t_${idx + 1}`, name: '训练敌怪', count: 2 }],
  }));
  const trainingPlan = buildHudWavePlan({
    allWaveRounds: trainingWaves,
    chosenRound: 1,
    roundNo: 1,
    scale: 'sm',
    hasGuideBanner: true,
    trackedOpCount: 3,
    bossRounds: [4],
    primaryLeader: { round: 4, id: 'enemy_9021_acduml', name: '重装首领' },
    hiddenLeader: null,
  });
  assert.deepEqual(trainingPlan.displayRows.map(r => r.badgeText), ['本R01', '预R02']);
  assert.equal(trainingPlan.enrichedWaves.find(w => w.round === 4)?.enemies[0]?.boss, true);
  assert.equal(trainingPlan.enrichedWaves.some(w => w.round >= 14), false);
});

test('resolveHudChosenWaveRound preserves endgame Boss round instead of falling back to R1 when preview omits Boss wave', () => {
  for (const [bossRound, earlierWaves] of [
    [4, [1, 2, 3]],
    [9, [1, 2, 3, 4, 5, 6, 7, 8]],
    [14, [1, 2, 3, 12, 13]],
    [15, [1, 2, 3, 13, 14]],
  ] as const) {
    const chosen = resolveHudChosenWaveRound({
      waveRounds: earlierWaves,
      currentRound: bossRound,
      isSettled: false,
    });
    assert.equal(chosen, bossRound, `R${bossRound} should not fall back to R1`);

    const plan = buildHudWavePlan({
      allWaveRounds: earlierWaves.map(round => ({
        round,
        enemies: [{ id: `e_${round}`, name: '常规敌怪', count: 3 }],
      })),
      chosenRound: chosen,
      roundNo: bossRound,
      scale: 'md',
      hasGuideBanner: false,
      trackedOpCount: 0,
      bossRounds: [bossRound],
      primaryLeader: { round: bossRound, id: 'enemy_9013_acstmk', name: '蒸汽骑士' },
      hiddenLeader: null,
    });
    assert.equal(plan.isEndgameExpanded, true);
    assert.equal(plan.displayRows[0].round, bossRound);
    assert.equal(plan.displayRows[0].badgeText, `本R${String(bossRound).padStart(2, '0')}`);
    assert.equal(plan.displayRows[0].enemies[0].boss, true);
  }
});

test('isHudPointInsideRect checks hit bounds against shrunk HUD rect including padding and empty rects', () => {
  const shrunkPanelRect = { left: 4, top: 3, right: 496, bottom: 72, width: 492, height: 69 };

  // Inside shrunk 69px panel
  assert.equal(isHudPointInsideRect(120, 40, shrunkPanelRect), true);
  // Boundary with default pad=1
  assert.equal(isHudPointInsideRect(3, 2, shrunkPanelRect), true);
  // Below shrunk 69px panel inside 248px window -> outside
  assert.equal(isHudPointInsideRect(120, 74, shrunkPanelRect), false);
  assert.equal(isHudPointInsideRect(250, 180, shrunkPanelRect), false);
  // Side 4px transparent padding -> outside when pad=1
  assert.equal(isHudPointInsideRect(0, 35, shrunkPanelRect), false);
  assert.equal(isHudPointInsideRect(499, 35, shrunkPanelRect), false);
  // Zero-height / null / non-finite rects -> false
  assert.equal(isHudPointInsideRect(10, 10, { left: 0, top: 0, right: 100, bottom: 0, width: 100, height: 0 }), false);
  assert.equal(isHudPointInsideRect(10, 10, null), false);
  assert.equal(isHudPointInsideRect(Number.NaN, 10, shrunkPanelRect), false);
});

test('resolveHudLegacySyncLockTransition handles all 5 branches for 3.0.0 legacy setLocked multiplexing', () => {
  // 1. In-flight auto lock broadcasts are ignored ('keep')
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: false,
      autoPassthrough: true,
      manualLocked: false,
      inFlightAutoLockCount: 1,
    }),
    { action: 'keep', manualLocked: false, autoPassthrough: true },
  );

  // 2. Stale pre-lock snapshot before main confirmed auto-lock -> reassert auto-lock without entering manual lock
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: false,
      autoPassthrough: true,
      manualLocked: false,
      inFlightAutoLockCount: 0,
      confirmedAutoLockOnMain: false,
    }),
    { action: 'reassert-auto-lock', manualLocked: false, autoPassthrough: true },
  );

  // 2b. External Ctrl+Shift+F10 toggled locked=false after main confirmed autoPassthrough held locked=true -> promote to manual lock
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: false,
      autoPassthrough: true,
      manualLocked: false,
      inFlightAutoLockCount: 0,
      confirmedAutoLockOnMain: true,
    }),
    { action: 'promote-manual-lock', manualLocked: true, autoPassthrough: false },
  );

  // 3. User unlocked manual lock (Ctrl+Shift+F10 or main window [解锁穿透]) -> clear manual lock
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: false,
      autoPassthrough: false,
      manualLocked: true,
      inFlightAutoLockCount: 0,
    }),
    { action: 'clear-manual-lock', manualLocked: false, autoPassthrough: false },
  );

  // 4. External Ctrl+Shift+F10 locked while cursor was inside panel -> enter manual lock
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: true,
      autoPassthrough: false,
      manualLocked: false,
      inFlightAutoLockCount: 0,
    }),
    { action: 'enter-manual-lock', manualLocked: true, autoPassthrough: false },
  );

  // 5. Steady-state autoPassthrough echo or already manual-locked echo -> keep
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: true,
      autoPassthrough: true,
      manualLocked: false,
      inFlightAutoLockCount: 0,
    }),
    { action: 'keep', manualLocked: false, autoPassthrough: true },
  );
  assert.deepEqual(
    resolveHudLegacySyncLockTransition({
      nextLocked: true,
      autoPassthrough: false,
      manualLocked: true,
      inFlightAutoLockCount: 0,
    }),
    { action: 'keep', manualLocked: true, autoPassthrough: false },
  );
});

test('buildHudBossTeamData preserves 100% of attacker=-1 remote sub-room & local env damage in 4-seat totals and resolves bossName fallback', () => {
  const parsed = {
    match: 42,
    current: 14,
    self: 1,
    selfBySettlement: false,
    selfManual: false,
    mode: 'mode_multi_abyss',
    difficulty: '终极模拟',
    boss: '',
    hiddenBoss: '',
    bossRounds: [14, 15],
    bannedCovenants: [],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '席位一', 2: '席位二', 3: '席位三', 4: '席位四' },
    hp: {},
    eliminated: {},
    bondStackCurves: [],
    rounds: [],
    preview: [
      { round: 14, action: 0, kind: 'plan' as const, id: 'enemy_9013_acstmk', name: '假想敌：胄', count: 1, boss: true as const },
    ],
    lineups: {},
    deckPool: null,
    telemetry: null,
  };
  const bossRound = {
    number: 14,
    phase: 'boss',
    leaks: {},
    leaksStatus: 'unknown',
    leakMinimums: {},
    uncoveredLeaks: {},
    uncoveredStatus: 'unknown',
    unassignedSelfLeaks: null,
    selfLeaks: null,
    selfLeakEnemies: null,
    skippedCosts: {},
    assists: {},
    assistsStatus: 'unknown',
    assistsPartial: false,
    assistPairs: [],
    assistEnemies: [],
    uncoveredEnemies: [],
    unattributedAssists: 0,
    hpCosts: {},
    allPlayersLeaked: false,
    bossDamage: {},
    bossPercent: {},
    bossUplink: { 1: 1237000, 3: 1992000, 4: 610000 },
    bossUplinkRows: [
      { seat: 1, identifier: 501, source: 1, damage: 1100000, charId: 'char_4046_ebnhlz', operatorName: '黑键' },
      { seat: 1, identifier: -1, source: 3, damage: 137000, charId: '__env__', operatorName: '非单卡/同步伤害' },
      { seat: 3, identifier: -1, source: 3, damage: 1992000, charId: '__env__', operatorName: '非单卡/同步伤害' },
      { seat: 4, identifier: -1, source: 3, damage: 610000, charId: '__env__', operatorName: '非单卡/同步伤害' },
    ],
    bossOfficial: [
      { seat: 1, identifier: 4, source: 1, damage: 1100000, charId: 'char_4046_ebnhlz', operatorName: '黑键' },
    ],
    bossStatus: 'unknown',
    bossRoundInferred: false,
    bossEnded: false,
    bossHp: 10000000,
    bossLiveHp: null,
    bossDealtHp: null,
    bossCountdownSec: null,
    bossClearedEnemies: null,
    bossGroupSeats: [],
    bossPlanId: '',
    bossGroups: true,
    waveConfirmed: [],
    rows: [],
  };

  const opRows = mergeProtocolBossOperatorRows({
    officialHits: bossRound.bossOfficial,
    uplinkHits: bossRound.bossUplinkRows,
    bossHp: bossRound.bossHp,
    normalizeName: raw => raw,
    resolveOwner: seat => `${seat}号`,
    selfSeat: 1,
  });
  assert.deepEqual(opRows.map(r => [r.name, r.damage]), [['黑键', 1100000]]);

  const team = buildHudBossTeamData({
    parsed,
    bossRound,
    bossPool: { enemyId: '', name: '本局首领', hp: 10000000, maxHp: 10000000 },
    bossLeader: null,
    bossElapsedSec: 40,
    soloMode: false,
    selfSeat: 1,
  });
  assert.equal(team.bossName, '假想敌：胄', 'placeholder 本局首领 must fall through to preview boss name');
  assert.equal(team.bossEnemyId, 'enemy_9013_acstmk');
  assert.equal(team.selfUplinkTotal, 1237000);
  assert.equal(team.teamTotal, 1237000 + 1992000 + 610000);
  assert.equal(team.rows.find(r => r.seat === 3)?.damage, 1992000);
  assert.equal(team.rows.find(r => r.seat === 4)?.damage, 610000);
  assert.equal(team.rows.find(r => r.seat === 1)?.damage, 1237000);
  assert.equal(team.observedPct, 38);
});

test('buildHudLeakData stays 100% consistent with main window totals (46 leak / 32 assist / 14 escape) without multi-lane assistPair inflation', () => {
  const mkRound = (
    number: number,
    leaks: Record<number, number>,
    assists: Record<number, number>,
    uncoveredLeaks: Record<number, number>,
    assistPairs: Array<{ killer: number; owner: number; count: number }>,
  ) => ({
    number,
    phase: 'settle',
    leaks,
    leaksStatus: 'reported',
    leakMinimums: {},
    uncoveredLeaks,
    uncoveredStatus: 'reported',
    unassignedSelfLeaks: null,
    selfLeaks: leaks[1] ?? 0,
    selfLeakEnemies: null,
    skippedCosts: {},
    assists,
    assistsStatus: 'reported',
    assistsPartial: false,
    assistPairs,
    assistEnemies: [],
    uncoveredEnemies: [],
    unattributedAssists: 0,
    hpCosts: {},
    allPlayersLeaked: false,
    bossDamage: {},
    bossPercent: {},
    bossUplink: {},
    bossUplinkRows: [],
    bossOfficial: [],
    bossStatus: 'unknown',
    bossRoundInferred: false,
    bossEnded: false,
    bossHp: null,
    bossLiveHp: null,
    bossDealtHp: null,
    bossCountdownSec: null,
    bossClearedEnemies: null,
    bossGroupSeats: [],
    bossPlanId: '',
    bossGroups: false,
    waveConfirmed: [],
    rows: [],
  });

  // Main window totals: leaks = 21 + 25 = 46, assists = 14 + 18 = 32, escaped = 6 + 8 = 14.
  // Round 5 deliberately carries multi-lane assistPairs totaling 16 for owner 2 while real leaks[2] is 15,
  // and Round 6 carries assistPairs totaling 9 for owner 3 while real leaks[3] is 8 (+1 each = +2 historical inflation bug).
  const parsed = {
    match: 99,
    current: 6,
    self: 1,
    selfBySettlement: true,
    selfManual: false,
    mode: 'mode_multi_abyss',
    difficulty: '终极模拟',
    boss: '',
    hiddenBoss: '',
    bossRounds: [14, 15],
    bannedCovenants: [],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '席位一', 2: '席位二', 3: '席位三', 4: '席位四' },
    hp: { 1: 20, 2: 14, 3: 12, 4: 18 },
    eliminated: {},
    rounds: [
      mkRound(
        5,
        { 1: 0, 2: 15, 3: 6, 4: 0 },
        { 1: 10, 2: 0, 3: 0, 4: 4 },
        { 1: 0, 2: 4, 3: 2, 4: 0 },
        [
          { killer: 1, owner: 2, count: 10 },
          { killer: 4, owner: 2, count: 2 },
          { killer: 2, owner: 2, count: 1 }, // self-cleanup overlap would inflate pairCovered + rawEsc = 17 > 15
          { killer: 4, owner: 3, count: 4 },
        ],
      ),
      mkRound(
        6,
        { 1: 4, 2: 5, 3: 8, 4: 8 },
        { 1: 8, 2: 4, 3: 0, 4: 6 },
        { 1: 0, 2: 2, 3: 3, 4: 3 },
        [
          { killer: 1, owner: 3, count: 6 }, // pairCovered 6 + rawEsc 3 = 9 > real leak 8
          { killer: 2, owner: 1, count: 4 },
          { killer: 4, owner: 2, count: 3 },
          { killer: 1, owner: 4, count: 5 },
        ],
      ),
    ],
    preview: [],
    lineups: {},
    deckPool: null,
    bondStackCurves: [],
    telemetry: null,
  };

  const cum = buildHudLeakData({
    parsed,
    leakCumulative: true,
    leakSelectedRound: 6,
    soloMode: false,
    selfSeat: 1,
  });

  assert.equal(cum.totalLeaks, 46, 'HUD cumulative leaks must equal main window 46 (never inflated to 48)');
  assert.equal(cum.totalAssisted, 32, 'HUD cumulative assists must equal main window 32');
  assert.equal(cum.totalEscaped, 14, 'HUD cumulative escapes must equal main window 14');
  for (const card of cum.cards) {
    assert.equal(card.covered + card.escaped, card.leaked, `seat ${card.seat} covered + escaped must equal leaked`);
  }

  const r5 = buildHudLeakData({
    parsed,
    leakCumulative: false,
    leakSelectedRound: 5,
    soloMode: false,
    selfSeat: 1,
  });
  assert.equal(r5.totalLeaks, 21);
  assert.equal(r5.totalAssisted, 14);
  assert.equal(r5.totalEscaped, 6);
  assert.equal(r5.cards.find(c => c.seat === 2)?.leaked, 15);
  assert.equal(r5.cards.find(c => c.seat === 2)?.covered, 11);
  assert.equal(r5.cards.find(c => c.seat === 2)?.escaped, 4);
});

test('R4A-P0-2: buildHudMiniSummary uses live telemetry team total when bossTeamData.teamTotal is 0 and never fakes topOp.damage or (0.0%)', () => {
  const zeroBossTeam = {
    ...buildHudBossTeamData({
      parsed: null,
      bossRound: undefined,
      bossPool: { enemyId: 'enemy_9013_acstmk', name: '假想敌：胄', hp: 15_720_000, maxHp: 20_000_000 },
      bossLeader: null,
      bossElapsedSec: 32,
      soloMode: false,
      selfSeat: 1,
    }),
    bossHp: 15_720_000,
    bossMaxHp: 20_000_000,
    rows: [
      { rank: 1, seat: 1, label: '测试博士', isSelf: true, damage: 0, dps: null, sharePct: 0, bossHpPct: null, displayPct: 0, isLowerBound: false, sourceKind: 'none' as const },
      { rank: 2, seat: 2, label: '队友二号', isSelf: false, damage: 0, dps: null, sharePct: 0, bossHpPct: null, displayPct: 0, isLowerBound: false, sourceKind: 'none' as const },
      { rank: 3, seat: 3, label: '三号队员', isSelf: false, damage: 0, dps: null, sharePct: 0, bossHpPct: null, displayPct: 0, isLowerBound: false, sourceKind: 'none' as const },
      { rank: 4, seat: 4, label: '四号队员', isSelf: false, damage: 0, dps: null, sharePct: 0, bossHpPct: null, displayPct: 0, isLowerBound: false, sourceKind: 'none' as const },
    ],
  };
  const emptyLeak = buildHudLeakData({
    parsed: null,
    leakCumulative: true,
    leakSelectedRound: 14,
    soloMode: false,
    selfSeat: 1,
  });

  // 1. Live telemetry arrives before round settlement (team_total_damage = 428万, topOp = 186万 -> share = 43.5%)
  const mkOp = (charId: string, name: string, seat: number | null, totalDamage: number) => ({
    charId, name, seat, onField: true, totalDamage, summonDamage: 0,
    physical: totalDamage, arts: 0, trueDamage: 0, elemental: 0, healing: 0,
    activeDps: null, pulseDps: null, spanDps: null, activeHps: null, pulseHps: null, spanHps: null,
    activeSeconds: null, presenceSeconds: null, shieldGuarded: null, overkillTrimmed: null,
    skillDamage: null, mitigationRatio: null, hits: null, shareRatio: 0, children: [],
  });
  const liveSingleSeat = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: 32,
    bossTeamData: zeroBossTeam,
    topOp: { name: '维什戴尔', damage: 1_860_000, share: 0 },
    telemetry: {
      scope: 'coop_boss',
      source: 'memory_readonly',
      coverage: 'full',
      inspectorStatus: 'running',
      retainedRound: null,
      stageId: '',
      stageName: '',
      logicSeconds: 32,
      teamTotalDamage: 4_280_000,
      teamTotalHealing: null,
      operators: [
        mkOp('char_1035_wisdel', '维什戴尔', 1, 1_860_000),
        mkOp('char_4046_ebnhlz', '黑键', 1, 1_420_000),
        mkOp('char_4064_mlynar', '玛恩纳', 1, 1_000_000),
      ],
      stageDevices: [],
      enemyPool: { activeCount: 1, defeatedCount: 0, respawnResets: 0, liveHp: 15_720_000, liveMaxHp: 20_000_000, boss: { enemyId: 'enemy_9013_acstmk', name: '假想敌：胄', hp: 15_720_000, maxHp: 20_000_000 } },
      timeline: [],
      rounds: {},
    },
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(liveSingleSeat.segments.find(s => s.key === 'total')?.value, '428万');
  assert.equal(liveSingleSeat.segments.find(s => s.key === 'self')?.value, '#1 维什戴尔');
  assert.equal(liveSingleSeat.segments.find(s => s.key === 'self')?.suffix, '(43.5%)');

  // 2. Multi-seat live telemetry with teamTotalDamage = 0 falls back to sum of operators (428万) and ranks seats
  const liveMultiSeat = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: 32,
    bossTeamData: zeroBossTeam,
    telemetry: {
      scope: 'coop_boss',
      source: 'memory_readonly',
      coverage: 'full',
      inspectorStatus: 'running',
      retainedRound: null,
      stageId: '',
      stageName: '',
      logicSeconds: 32,
      teamTotalDamage: 0,
      teamTotalHealing: null,
      operators: [
        mkOp('char_1035_wisdel', '维什戴尔', 1, 1_860_000),
        mkOp('char_4046_ebnhlz', '黑键', 2, 1_420_000),
        mkOp('char_4064_mlynar', '玛恩纳', 3, 1_000_000),
      ],
      stageDevices: [],
      enemyPool: null,
      timeline: [],
      rounds: {},
    },
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(liveMultiSeat.segments.find(s => s.key === 'total')?.value, '428万');
  assert.equal(liveMultiSeat.segments.find(s => s.key === 'self')?.value, '#1 测试博士');
  assert.equal(liveMultiSeat.segments.find(s => s.key === 'self')?.suffix, '(43.5%)');

  // 3. Unknown team total denominator: NEVER falls back to topOp.damage and NEVER emits contradictory (0.0%)
  const unknownDenom = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: zeroBossTeam,
    topOp: { name: '维什戴尔', damage: 1_860_000, share: 0 },
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(unknownDenom.segments.find(s => s.key === 'total')?.value, '0');
  assert.equal(unknownDenom.segments.find(s => s.key === 'self')?.value, '#1 维什戴尔');
  assert.equal(unknownDenom.segments.find(s => s.key === 'self')?.suffix, undefined);

  // 4. Waiting zero state before any damage omits (0.0%)
  const waitingZero = buildHudMiniSummary({
    hasReport: true,
    effectiveTab: 'dps',
    isBossContext: true,
    soloMode: false,
    isLiteBrand: false,
    roundNo: 14,
    liveShopLevel: 6,
    selfSeat: 1,
    bossRoundNo: 14,
    bossElapsedSec: null,
    bossTeamData: zeroBossTeam,
    leakData: emptyLeak,
    leakCumulative: true,
    leakSelectedRound: 14,
    trackedOps: [],
  });
  assert.equal(waitingZero.segments.find(s => s.key === 'self')?.suffix, undefined);
});

test('R4A-P1-6b: buildHudBossTeamData marks pre-Boss eliminated seats and preserves top3 sourceKind for >= lower-bound prefix', () => {
  const parsed = {
    match: 77,
    current: 14,
    self: 1,
    selfBySettlement: true,
    selfManual: false,
    mode: 'mode_multi_hard',
    difficulty: '终极模拟',
    boss: '',
    hiddenBoss: '',
    bossRounds: [14, 15],
    bannedCovenants: [],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '测试博士', 2: '阵亡二号', 3: '三号队员', 4: '四号队员' },
    hp: { 1: 15, 2: 0, 3: 10, 4: 0 },
    eliminated: { 2: 10, 4: 14 }, // Seat 2 died before R14; Seat 4 died ON R14 (participated!)
    bondStackCurves: [],
    rounds: [],
    preview: [],
    lineups: {},
    deckPool: null,
    telemetry: null,
  };
  const bossRound = {
    number: 14,
    phase: 'boss',
    leaks: {},
    leaksStatus: 'unknown',
    leakMinimums: {},
    uncoveredLeaks: {},
    uncoveredStatus: 'unknown',
    unassignedSelfLeaks: null,
    selfLeaks: null,
    selfLeakEnemies: null,
    skippedCosts: {},
    assists: {},
    assistsStatus: 'unknown',
    assistsPartial: false,
    assistPairs: [],
    assistEnemies: [],
    uncoveredEnemies: [],
    unattributedAssists: 0,
    hpCosts: {},
    allPlayersLeaked: false,
    bossDamage: { 1: 3_000_000, 2: 0, 4: 2_192_000 },
    bossPercent: { 1: 30, 2: 0, 3: 17, 4: 22 },
    bossUplink: {},
    bossUplinkRows: [],
    bossOfficial: [
      { seat: 3, identifier: 102, source: 1, damage: 1_747_000, charId: 'char_4116_blkkgt', operatorName: '锏' },
    ],
    bossStatus: 'settlement',
    bossRoundInferred: false,
    bossEnded: true,
    bossHp: 10_000_000,
    bossLiveHp: null,
    bossDealtHp: null,
    bossCountdownSec: null,
    bossClearedEnemies: null,
    bossGroupSeats: [],
    bossPlanId: '',
    bossGroups: true,
    waveConfirmed: [],
    rows: [],
  };

  const team = buildHudBossTeamData({
    parsed,
    bossRound,
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 50,
    soloMode: false,
    selfSeat: 1,
  });

  const seat2 = team.rows.find(r => r.seat === 2)!;
  assert.equal(seat2.eliminated, true);
  assert.equal(seat2.elimRound, 10);
  assert.equal(seat2.damage, 0);
  assert.equal(seat2.sharePct, 0);
  assert.equal(seat2.sourceKind, 'none');
  assert.equal(team.rows.at(-1)?.seat, 2, 'eliminated seat should sort after participating seats');

  const seat3 = team.rows.find(r => r.seat === 3)!;
  assert.equal(seat3.eliminated, false);
  assert.equal(seat3.sourceKind, 'top3');
  assert.equal(seat3.damage, 1_747_000);

  const seat4 = team.rows.find(r => r.seat === 4)!;
  assert.equal(seat4.eliminated, false, 'seat dying ON the Boss round participated and must not be marked pre-eliminated');
  assert.equal(seat4.damage, 2_192_000);
});

test('R5A-P0-5: buildHudLeakData counts all alive leaks as escaped on all-players-leaked & skipped-assist rounds even when uncoveredStatus=reported with empty uncoveredLeaks', () => {
  const parsed = {
    match: 88,
    current: 8,
    self: 1,
    selfBySettlement: true,
    selfManual: false,
    mode: 'mode_multi_abyss',
    difficulty: '终极模拟',
    boss: '',
    hiddenBoss: '',
    bossRounds: [14, 15],
    bannedCovenants: [],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '一号', 2: '二号', 3: '三号', 4: '四号' },
    hp: { 1: 12, 2: 0, 3: 8, 4: 10 },
    eliminated: { 2: 5 },
    rounds: [
      {
        number: 6,
        phase: 'settle',
        leaks: { 1: 3, 3: 4, 4: 2 },
        leaksStatus: 'reported',
        leakMinimums: {},
        uncoveredLeaks: {},
        uncoveredStatus: 'reported',
        unassignedSelfLeaks: null,
        selfLeaks: 3,
        selfLeakEnemies: null,
        skippedCosts: {},
        assists: { 1: 0, 3: 0, 4: 0 },
        assistsStatus: 'skipped',
        assistsPartial: false,
        assistPairs: [],
        assistEnemies: [],
        uncoveredEnemies: [],
        unattributedAssists: 0,
        hpCosts: { 1: 3, 3: 4, 4: 2 },
        allPlayersLeaked: true,
        bossDamage: {},
        bossPercent: {},
        bossUplink: {},
        bossUplinkRows: [],
        bossOfficial: [],
        bossStatus: 'unknown',
        bossRoundInferred: false,
        bossEnded: false,
        bossHp: null,
        bossLiveHp: null,
        bossDealtHp: null,
        bossCountdownSec: null,
        bossClearedEnemies: null,
        bossGroupSeats: [],
        bossPlanId: '',
        bossGroups: false,
        waveConfirmed: [],
        rows: [],
      },
      {
        number: 8,
        phase: 'settle',
        leaks: { 1: 2, 3: 1, 4: 3 },
        leaksStatus: 'reported',
        leakMinimums: {},
        uncoveredLeaks: {},
        uncoveredStatus: 'reported',
        unassignedSelfLeaks: null,
        selfLeaks: 2,
        selfLeakEnemies: null,
        skippedCosts: {},
        assists: { 1: 0, 3: 0, 4: 0 },
        assistsStatus: 'skipped',
        assistsPartial: false,
        assistPairs: [],
        assistEnemies: [],
        uncoveredEnemies: [],
        unattributedAssists: 0,
        hpCosts: { 1: 2, 3: 1, 4: 3 },
        allPlayersLeaked: false, // skipped assist where all alive seats (1,3,4) leaked
        bossDamage: {},
        bossPercent: {},
        bossUplink: {},
        bossUplinkRows: [],
        bossOfficial: [],
        bossStatus: 'unknown',
        bossRoundInferred: false,
        bossEnded: false,
        bossHp: null,
        bossLiveHp: null,
        bossDealtHp: null,
        bossCountdownSec: null,
        bossClearedEnemies: null,
        bossGroupSeats: [],
        bossPlanId: '',
        bossGroups: false,
        waveConfirmed: [],
        rows: [],
      },
    ],
    preview: [],
    lineups: {},
    deckPool: null,
    bondStackCurves: [],
    telemetry: null,
  };

  const leak = buildHudLeakData({
    parsed,
    leakCumulative: true,
    leakSelectedRound: 8,
    soloMode: false,
    selfSeat: 1,
  });
  assert.equal(leak.totalLeaks, 15);
  assert.equal(leak.totalEscaped, 15);
  assert.equal(leak.cards.find(c => c.seat === 1)?.escaped, 5);
  assert.equal(leak.cards.find(c => c.seat === 1)?.covered, 0);
  assert.equal(leak.cards.find(c => c.seat === 3)?.escaped, 5);
  assert.equal(leak.cards.find(c => c.seat === 4)?.escaped, 5);
  assert.equal(leak.cards.find(c => c.seat === 2)?.escaped, 0);
});

test('R5A-P1-2: buildHudWavePlan & HudStripApp cap single-line spawn capsules by scale (sm=3, md=4, lg=5) with ellipsis protection and +N overflow', async () => {
  assert.deepEqual(HUD_WAVE_ROW_MAX_ITEMS, { sm: 3, md: 4, lg: 5 });

  const enemies = [
    { id: 'enemy_1001_a', name: '帝国炮火先兆者', count: 6 },
    { id: 'enemy_1002_b', name: '深池逐火精锐战士', count: 5 },
    { id: 'enemy_1003_c', name: '萨卡兹穿刺手组长', count: 4 },
    { id: 'enemy_1004_d', name: '假想敌：影役', count: 3 },
    { id: 'enemy_1005_e', name: '重装防御者组长', count: 2 },
    { id: 'enemy_1006_f', name: '高能源石虫α', count: 1 },
  ];
  const allWaveRounds = [
    { round: 5, enemies },
    { round: 6, enemies },
    { round: 7, enemies },
  ];
  for (const [scale, expectedMax] of [['sm', 3], ['md', 4], ['lg', 5]] as const) {
    const plan = buildHudWavePlan({
      allWaveRounds,
      chosenRound: 5,
      roundNo: 5,
      scale,
      hasGuideBanner: false,
      trackedOpCount: 0,
    });
    assert.equal(plan.displayRows[0].maxItems, expectedMax);
  }

  const { default: HudStripApp } = await import('./HudStripApp');
  const previewState = {
    open: true,
    locked: false,
    scale: 'sm' as const,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    guide: { round: 5, compTitle: '', paceTip: '', suggestedOperators: [] },
    report: {
      capture: { match: 1, round: 5, self: 1 },
      battle_config: { mode_id: 'mode_multi_hard' },
      players: { 1: '一号', 2: '二号', 3: '三号', 4: '四号' },
      rounds: { 5: { phase: 'prep' } },
      spawn_plan: [5, 6, 7].flatMap(round => enemies.map((e, idx) => ({
        round,
        action: idx,
        enemy_id: e.id,
        name: e.name,
        count: e.count,
      }))),
    },
  };

  const smHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState, initialPage: 'intel', previewScale: 'sm' }));
  assert.match(smHtml, />\+3<\/span>/);
  assert.match(smHtml, /min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap[^>]*>帝国炮火先兆者<\/span>/);
  assert.match(smHtml, /flex-shrink:0[^>]*>×6<\/b>/);
  assert.doesNotMatch(smHtml, />假想敌：影役<\/span>/);

  const mdHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState: { ...previewState, scale: 'md' }, initialPage: 'intel', previewScale: 'md' }));
  assert.match(mdHtml, />\+2<\/span>/);
  assert.match(mdHtml, />假想敌：影役<\/span>/);
  assert.doesNotMatch(mdHtml, />重装防御者组长<\/span>/);

  const lgHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState: { ...previewState, scale: 'lg' }, initialPage: 'intel', previewScale: 'lg' }));
  assert.match(lgHtml, />\+1<\/span>/);
  assert.match(lgHtml, />重装防御者组长<\/span>/);
  assert.doesNotMatch(lgHtml, />高能源石虫α<\/span>/);
});

test('HUD 2.0: sortCompanionSeatsToMatchNativeHud supports fixed seat order and hp_ko_sink order', () => {
  const input = [
    { seat: 3, hp: 0, ko: true },
    { seat: 1, hp: 18, ko: false },
    { seat: 4, hp: 28, ko: false },
    { seat: 2, hp: 18, ko: false },
  ];

  assert.deepEqual(
    sortCompanionSeatsToMatchNativeHud(input, 'seat').map(r => r.seat),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    sortCompanionSeatsToMatchNativeHud(input, 'hp_ko_sink').map(r => r.seat),
    [4, 1, 2, 3],
  );
  // Original array must not be mutated
  assert.deepEqual(input.map(r => r.seat), [3, 1, 4, 2]);
});

test('HUD 2.0: resolveCovenantBondSlug maps every official covenant to a real public/assets/bonds/*.png icon', () => {
  const bondAssetDir = join(process.cwd(), 'public', 'assets', 'bonds');
  for (const [bondId, covName] of Object.entries(BOND_ID_TO_COVENANT)) {
    const slugFromName = resolveCovenantBondSlug(covName);
    const slugFromId = resolveCovenantBondSlug(bondId);
    assert.ok(slugFromName, `expected slug for covenant "${covName}"`);
    assert.equal(slugFromId, slugFromName, `bondId "${bondId}" and covenant "${covName}" must resolve identically`);
    assert.equal(
      existsSync(join(bondAssetDir, `${slugFromName}.png`)),
      true,
      `missing real bond asset public/assets/bonds/${slugFromName}.png for "${covName}"`,
    );
  }
  assert.equal(resolveCovenantBondSlug('3炎'), 'yan');
  assert.equal(resolveCovenantBondSlug('6卡西米尔'), 'kazimierz');
  assert.equal(resolveCovenantBondSlug('拉特兰'), 'laterano');
  assert.equal(resolveCovenantBondSlug('不存在的盟约'), null);
});

test('HUD 2.0: buildHudCompanionOverlayData switches views by phase, detects core clashes, and hides in solo/off/null', () => {
  const makeBaseParsed = (overrides: Record<string, unknown> = {}) => ({
    match: 2026,
    current: 8,
    self: 1,
    selfBySettlement: true,
    selfManual: false,
    mode: 'mode_multi_hard',
    difficulty: '终极模拟',
    boss: '',
    hiddenBoss: '',
    bossRounds: [14, 15],
    bannedCovenants: [],
    bannedOperators: [],
    bannedCharIds: [],
    defeatedBossRounds: [],
    names: { 1: '我方', 2: '队友二', 3: '已淘汰三', 4: '队友四' },
    hp: { 1: 30, 2: 22, 3: 0, 4: 25 },
    eliminated: { 3: 6 },
    rounds: [
      {
        number: 8,
        phase: 'prep',
        leaks: { 1: 0, 2: 2, 3: 4, 4: 0 },
        leaksStatus: 'reported',
        leakMinimums: {},
        uncoveredLeaks: { 2: 1 },
        uncoveredStatus: 'reported',
        unassignedSelfLeaks: null,
        selfLeaks: 0,
        selfLeakEnemies: null,
        skippedCosts: {},
        assists: { 1: 3, 2: 0, 3: 0, 4: 1 },
        assistsStatus: 'reported',
        assistsPartial: false,
        assistPairs: [],
        assistEnemies: [],
        uncoveredEnemies: [],
        unattributedAssists: 0,
        hpCosts: {},
        allPlayersLeaked: false,
        bossDamage: {},
        bossPercent: {},
        bossUplink: {},
        bossUplinkRows: [],
        bossOfficial: [],
        bossStatus: 'unknown',
        bossRoundInferred: false,
        bossEnded: false,
        bossHp: null,
        bossLiveHp: null,
        bossDealtHp: null,
        bossCountdownSec: null,
        bossClearedEnemies: null,
        bossGroupSeats: [],
        bossPlanId: '',
        bossGroups: false,
        waveConfirmed: [],
        rows: [],
      },
    ],
    preview: [],
    lineups: {
      1: {
        seat: 1, shopLevel: 4, squad: [], deployed: [], bench: [],
        activeBonds: [
          { bondId: 'yanShip', stacks: 4, active: true },
          { bondId: 'kazimierzShip', stacks: 2, active: true },
        ],
      },
      2: {
        seat: 2, shopLevel: 5, squad: [], deployed: [], bench: [],
        activeBonds: [
          { bondId: 'egirShip', stacks: 4, active: true },
          { bondId: 'swiftShip', stacks: 2, active: true },
        ],
      },
      3: {
        seat: 3, shopLevel: 3, squad: [], deployed: [], bench: [],
        activeBonds: [
          { bondId: 'egirShip', stacks: 3, active: true }, // KO seat must NOT trigger core clash on seat 2!
        ],
      },
      4: {
        seat: 4, shopLevel: 5, squad: [], deployed: [], bench: [],
        activeBonds: [
          { bondId: 'yanShip', stacks: 4, active: true },
          { bondId: 'sargonShip', stacks: 2, active: true },
        ],
      },
    },
    deckPool: null,
    telemetry: null,
    ...overrides,
  });

  // 1. Null / Off / Solo all auto-hide
  assert.equal(buildHudCompanionOverlayData({ parsed: null }).visible, false);
  assert.equal(buildHudCompanionOverlayData({ parsed: makeBaseParsed() as never, mode: 'off' }).visible, false);
  assert.equal(
    buildHudCompanionOverlayData({ parsed: makeBaseParsed({ mode: 'mode_solo_stage' }) as never }).visible,
    false,
  );

  // 2. Prep phase (auto -> bonds) detects alive core clash on 炎 (seats 1 & 4), ignores KO seat 3 on 阿戈尔
  const prep = buildHudCompanionOverlayData({
    parsed: makeBaseParsed() as never,
    mode: 'auto',
    style: 'minimal',
    themeId: 'closure',
  });
  assert.equal(prep.visible, true);
  assert.equal(prep.view, 'bonds');
  assert.equal(prep.style, 'minimal');
  assert.equal(prep.themeId, 'closure');
  assert.deepEqual(prep.rows.map(r => r.seat), [1, 2, 3, 4]);
  assert.equal(prep.rows[0].bonds.find(b => b.slug === 'yan')?.clash, true);
  assert.equal(prep.rows[3].bonds.find(b => b.slug === 'yan')?.clash, true);
  assert.equal(prep.rows[1].bonds.find(b => b.slug === 'egir')?.clash, false, 'KO seat 3 must not cause clash on alive seat 2');
  assert.equal(prep.rows[2].ko, true);

  // 3. Combat / settle phase (auto -> leak)
  const combatParsed = makeBaseParsed({
    rounds: [{ ...(makeBaseParsed().rounds[0]), phase: 'combat' }],
  });
  const combat = buildHudCompanionOverlayData({ parsed: combatParsed as never, mode: 'auto' });
  assert.equal(combat.visible, true);
  assert.equal(combat.view, 'leak');
  assert.equal(combat.rows.find(r => r.seat === 2)?.leaked, 2);
  assert.equal(combat.rows.find(r => r.seat === 1)?.assisted, 3);

  // 4. R14+ Boss phase (auto -> dps) formats identical Chinese numbers
  const bossParsed = makeBaseParsed({
    current: 14,
    rounds: [
      {
        ...(makeBaseParsed().rounds[0]),
        number: 14,
        phase: 'boss',
        bossDamage: { 1: 2_380_000, 2: 1_450_000, 3: 0, 4: 960_000 },
        bossGroups: true,
      },
    ],
  });
  const boss = buildHudCompanionOverlayData({ parsed: bossParsed as never, mode: 'auto' });
  assert.equal(boss.visible, true);
  assert.equal(boss.view, 'dps');
  assert.equal(boss.rows.find(r => r.seat === 1)?.damageText, formatHudCnNumber(2_380_000));
  assert.equal(boss.rows.find(r => r.seat === 2)?.damageText, '145万');

  // 5. Locked mode overrides phase auto-detection
  const lockedDpsInPrep = buildHudCompanionOverlayData({
    parsed: makeBaseParsed() as never,
    mode: 'dps',
    style: 'frosted',
  });
  assert.equal(lockedDpsInPrep.view, 'dps');
  assert.equal(lockedDpsInPrep.style, 'frosted');

  // 6. Multi-round win streak computation & current-round-only leak/assist separation in combat/assist
  const baseR = makeBaseParsed().rounds[0];
  const makeRound = (num: number, phase: string, leaks: Record<number, number>, assists: Record<number, number>, leaksStatus = 'reported') => ({
    ...baseR,
    number: num,
    phase,
    leaks,
    leaksStatus,
    selfLeaks: leaks[1] ?? null,
    assists,
    assistsStatus: phase === 'assist' || num < 5 ? 'reported' : '',
    uncoveredLeaks: {},
    uncoveredStatus: 'reported',
    assistPairs: [],
    hpCosts: {},
  });
  const multiRoundParsed = makeBaseParsed({
    current: 5,
    livePhase: 'assist',
    eliminated: {},
    hp: { 1: 22, 2: 23, 3: 22, 4: 28 },
    rounds: [
      makeRound(1, 'settle', { 1: 3, 2: 0, 3: 0, 4: 0 }, { 1: 0, 2: 4, 3: 0, 4: 0 }),
      makeRound(2, 'settle', { 1: 0, 2: 0, 3: 0, 4: 0 }, { 1: 0, 2: 3, 3: 0, 4: 0 }),
      makeRound(3, 'settle', { 1: 0, 2: 0, 3: 0, 4: 0 }, { 1: 0, 2: 3, 3: 0, 4: 0 }),
      makeRound(4, 'settle', { 1: 0, 2: 0, 3: 3, 4: 4 }, { 1: 0, 2: 0, 3: 0, 4: 0 }),
      // Round 5 assist: Seat 1 & 2 defended cleanly (0 leak); Seat 2 assisted 2 this round; Seat 3 leaked 3, Seat 4 leaked 8
      makeRound(5, 'assist', { 1: 0, 2: 0, 3: 3, 4: 8 }, { 1: 0, 2: 2, 3: 0, 4: 0 }),
    ],
  });
  assert.equal(computeSeatWinStreak(multiRoundParsed as never, 1), 4, 'seat 1 leaked R1 then 0-leak R2..R5 => 4 streak');
  assert.equal(computeSeatWinStreak(multiRoundParsed as never, 2), 5, 'seat 2 0-leak R1..R5 => 5 streak');
  assert.equal(computeSeatWinStreak(multiRoundParsed as never, 3), 0, 'seat 3 leaked R5 => 0 streak');
  assert.equal(computeSeatWinStreak(multiRoundParsed as never, 4), 0, 'seat 4 leaked R5 => 0 streak');
  assert.equal(resolveWinStreakTier(0), 0);
  assert.equal(resolveWinStreakTier(1), 0);
  assert.equal(resolveWinStreakTier(2), 1);
  assert.equal(resolveWinStreakTier(4), 2);
  assert.equal(resolveWinStreakTier(5), 3);
  assert.equal(resolveWinStreakTier(7), 4);

  // Unsettled R5 combat does not prematurely award R5 +1 to 0-leak seats until settled
  const r5MidCombat = {
    ...multiRoundParsed,
    livePhase: 'combat',
    rounds: [
      ...multiRoundParsed.rounds.slice(0, 4),
      makeRound(5, 'combat', { 1: 0, 2: 0, 3: 2, 4: 0 }, { 1: 0, 2: 0, 3: 0, 4: 0 }, ''),
    ],
  };
  assert.equal(computeSeatWinStreak(r5MidCombat as never, 1), 3, 'unsettled R5 keeps R2..R4 streak = 3');
  assert.equal(computeSeatWinStreak(r5MidCombat as never, 2), 4, 'unsettled R5 keeps R1..R4 streak = 4');
  assert.equal(computeSeatWinStreak(r5MidCombat as never, 3), 0, 'mid-combat leak immediately resets streak to 0');

  const multiComp = buildHudCompanionOverlayData({ parsed: multiRoundParsed as never, mode: 'auto' });
  assert.equal(multiComp.view, 'leak');
  const s1 = multiComp.rows.find(r => r.seat === 1)!;
  const s2 = multiComp.rows.find(r => r.seat === 2)!;
  const s3 = multiComp.rows.find(r => r.seat === 3)!;
  const s4 = multiComp.rows.find(r => r.seat === 4)!;
  assert.equal(s1.winStreak, 4);
  assert.equal(s2.winStreak, 5);
  assert.equal(s1.leaked, 3, 'cumulative leaked stays 3 for prep pills');
  assert.equal(s1.roundLeaked, 0, 'R5 current-round leaked is 0');
  assert.equal(s2.assisted, 12, 'cumulative assisted stays 12');
  assert.equal(s2.roundAssisted, 2, 'R5 current-round assisted is strictly 2');
  assert.equal(s3.leaked, 6);
  assert.equal(s3.roundLeaked, 3, 'R5 current-round leaked is strictly 3');
  assert.equal(s4.leaked, 12);
  assert.equal(s4.roundLeaked, 8, 'R5 current-round leaked is strictly 8');
});

test('HUD 2.0: GameOverlayApp renders left 4-teammate companion bars and hides shop frames independently when shopUiVisible=false', async () => {
  const { GameOverlayApp, buildDemoOverlayPayload } = await import('./GameOverlayApp');
  const companions = {
    visible: true,
    view: 'bonds' as const,
    mode: 'auto' as const,
    style: 'minimal' as const,
    themeId: 'closure' as const,
    sortMode: 'seat' as const,
    round: 8,
    rows: [
      {
        seat: 1, label: '我方', isSelf: true, hp: 30, ko: false, shopLevel: 4,
        bonds: [{ name: '炎', shortName: '炎', count: 4, slug: 'yan', clash: true }],
        leaked: 0, assisted: 2, covered: 0, escaped: 0,
        damage: 2_380_000, damageText: '238万', sharePct: 49, dps: null, color: '#FFD83D',
      },
      {
        seat: 2, label: '队友二', isSelf: false, hp: 20, ko: false, shopLevel: 5,
        bonds: [{ name: '阿戈尔', shortName: '阿戈尔', count: 4, slug: 'egir', clash: false }],
        leaked: 2, assisted: 0, covered: 1, escaped: 1,
        damage: 1_200_000, damageText: '120万', sharePct: 25, dps: null, color: '#1CF2FF',
      },
    ],
  };

  // Shop closed (combat/boss): shop card frames MUST NOT render, while left companion bars stay visible
  const combatHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialPayload: buildDemoOverlayPayload(100),
    initialCompanions: companions,
    initialShopUiVisible: false,
    initialShopEnabled: true,
  }));
  assert.match(combatHtml, /data-testid="overlay-left-companions"/);
  assert.match(combatHtml, /data-testid="overlay-avatar-frame-1"/);
  assert.match(combatHtml, /data-shop-tier="4"/);
  assert.match(combatHtml, /data-shop-tier="5"/);
  assert.match(combatHtml, />4本</);
  assert.match(combatHtml, />5本</);
  assert.match(combatHtml, /data-bar-style="minimal"/);
  assert.doesNotMatch(combatHtml, /data-dragging/);
  assert.match(combatHtml, /\/assets\/bonds\/yan\.png/);
  assert.match(combatHtml, /炎4撞/);
  assert.match(combatHtml, /兜\+2/);
  assert.match(combatHtml, /漏-2/);
  assert.doesNotMatch(combatHtml, /1席|2席/);
  assert.doesNotMatch(combatHtml, /class="go-card-frame"/);

  // Leak & DPS companion modes: combined assist + leak on one dual-segment proportional bar,
  // strictly using current-round (roundLeaked/roundAssisted) when present + win-streak reactive portrait border
  const dualLeakRows = [
    { ...companions.rows[0], seat: 1, winStreak: 4, leaked: 30, assisted: 40, roundLeaked: 0, roundAssisted: 0 },
    { ...companions.rows[1], seat: 2, winStreak: 5, leaked: 35, assisted: 18, roundLeaked: 0, roundAssisted: 10 },
    { ...companions.rows[1], seat: 3, label: '队友三', winStreak: 0, leaked: 23, assisted: 0, roundLeaked: 6, roundAssisted: 0 },
    { ...companions.rows[0], seat: 4, label: '我方', isSelf: true, winStreak: 7, leaked: 12, assisted: 25, roundLeaked: 1, roundAssisted: 8 },
  ];
  const leakHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...companions, view: 'leak', style: 'frosted', rows: dualLeakRows },
    initialShopUiVisible: false,
  }));
  assert.match(leakHtml, /data-bar-style="frosted"/);
  assert.match(leakHtml, /is-leak-alert/);
  assert.match(leakHtml, /go-cbar-meter is-dual/);
  assert.match(leakHtml, /data-testid="overlay-comp-row-1"[^>]*data-streak-tier="2"[^>]*data-win-streak="4"/);
  assert.match(leakHtml, /data-testid="overlay-comp-row-2"[^>]*data-streak-tier="3"[^>]*data-win-streak="5"/);
  assert.match(leakHtml, /data-testid="overlay-comp-row-3"[^>]*data-streak-tier="0"[^>]*data-win-streak="0"/);
  assert.match(leakHtml, /data-testid="overlay-comp-row-4"[^>]*data-streak-tier="4"[^>]*data-win-streak="7"/);
  assert.match(leakHtml, /data-testid="overlay-avatar-frame-1"[^>]*data-shop-tier="4"/);
  assert.match(leakHtml, /go-av-corner is-tr/, 'avatar frame retains original shop-tier corner brackets');
  assert.match(leakHtml, /零漏稳守/);
  assert.match(leakHtml, /兜\+10[\s\S]*?漏0/);
  assert.match(leakHtml, /兜0[\s\S]*?漏-6/);
  assert.match(leakHtml, /兜\+8[\s\S]*?漏-1/);
  assert.doesNotMatch(leakHtml, /漏-30|漏-35|漏-23|兜\+40|兜\+25/, 'leak view must display current-round only, not cumulative');
  assert.match(leakHtml, /data-testid="overlay-leak-bar-4"[\s\S]*?data-seg="assist"[\s\S]*?data-seg="leak"/);
  assert.doesNotMatch(leakHtml, /1席|2席/);

  const dpsHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...companions, view: 'dps' },
    initialShopUiVisible: false,
  }));
  assert.match(dpsHtml, /238万 · 49%/);
  assert.doesNotMatch(dpsHtml, /1席|2席/);

  // KO seat in leak/dps views renders explicit 已淘汰 instead of misleading 零漏稳守
  const koRows = companions.rows.map((r, idx) => (idx === companions.rows.length - 1 ? { ...r, ko: true, leaked: 0, assisted: 0, damage: 0, sharePct: 0 } : r));
  const koLeakHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...companions, view: 'leak', rows: koRows },
    initialShopUiVisible: false,
  }));
  assert.match(koLeakHtml, />已淘汰</);

  const koDpsHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...companions, view: 'dps', rows: koRows },
    initialShopUiVisible: false,
  }));
  assert.match(koDpsHtml, />已淘汰</);

  // resolveCovenantBondSlug strips parenthetical tags like "3炎 (刚需)" & "6维多利亚（核心）"
  assert.equal(resolveCovenantBondSlug('3炎 (刚需)'), 'yan');
  assert.equal(resolveCovenantBondSlug('6维多利亚（刚需）'), 'victoria');
  assert.equal(resolveCovenantBondSlug('2协防干员 (过渡)'), 'empty');

  // Pre-activation intentions ("炎2/3") + strategist + deployed/golden unit count + calibrated 16:9 avatar alignment
  const { computeCompanionSlotGeometry } = await import('./shopOverlayGeometry');
  const g0 = computeCompanionSlotGeometry(0, 2000, 1125, 100);
  const g1 = computeCompanionSlotGeometry(1, 2000, 1125, 100);
  const g2 = computeCompanionSlotGeometry(2, 2000, 1125, 100);
  assert.ok(Math.abs(g0.avatar.x - 33.8) <= 2.0, 'avatar x aligns with uncropped 16:9 2000x1125 native x=33');
  assert.ok(Math.abs(g0.avatar.width - 113.8) <= 2.5, 'avatar square size aligns with native 16:9 114px');
  assert.ok(Math.abs(g1.avatar.y - 346.1) <= 2.0, 'slot 1 top aligns with uncropped Fig 2 y=346');
  assert.ok(Math.abs(g2.avatar.y - 478.2) <= 2.0, 'slot 2 top aligns with uncropped Fig 2 y=478');
  assert.equal(g0.strip.y, g0.avatar.y, 'strip top edge aligns 1:1 with avatar top edge');
  assert.ok(g0.strip.height <= g0.avatar.height * 0.46, 'strip stays within upper 45% to clear native icons');

  // Alive teammate with 0 Boss damage while teamTotal > 0 renders「伤害未能达到触发要求」instead of 0 · 0%
  const thresholdRows = [
    companions.rows[0],
    { ...companions.rows[1], ko: false, damage: 0, damageText: '0', sharePct: 0, bossBelowThreshold: true },
  ];
  const thresholdDpsHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...companions, view: 'dps', rows: thresholdRows },
    initialShopUiVisible: false,
  }));
  assert.match(thresholdDpsHtml, /伤害未能达到触发要求/);
  assert.doesNotMatch(thresholdDpsHtml, /0 · 0%/);

  const earlyHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: {
      ...companions,
      round: 2,
      rows: [
        {
          ...companions.rows[0],
          shopLevel: 2,
          strategist: '凯尔希',
          deployedCount: 3,
          goldenCount: 1,
          bonds: [],
          intentBonds: [{ name: '卡西米尔', shortName: '卡西', count: 2, threshold: 3, slug: 'kazimierz', clash: false, intent: true }],
          leaked: 0,
          assisted: 0,
        },
      ],
    },
    initialShopUiVisible: false,
  }));
  assert.match(earlyHtml, />2本</);
  assert.match(earlyHtml, /凯尔希/);
  assert.match(earlyHtml, /3人/);
  assert.match(earlyHtml, /★1/);
  assert.match(earlyHtml, /卡西2\/3/);
  assert.doesNotMatch(earlyHtml, /待成型/);
});

test('HUD 2.0: HudStripApp renders draggable ribbon, ON/OFF [左标], and streamlined 5-tab tactical card', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const demoComp = META_COMPS.find(c => resolveCompSequence(c.seasonId) === CURRENT_SEQUENCE_ID) ?? META_COMPS[0];
  assert.ok(demoComp, 'should have at least one comp fixture');

  const previewState = {
    open: true,
    locked: false,
    scale: 'md' as const,
    dock: 'center' as const,
    leftMode: 'auto' as const,
    leftStyle: 'minimal' as const,
    alphaIndex: 0,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    guide: {
      round: 8,
      selectedCompId: demoComp.id,
      compTitle: demoComp.title,
      paceTip: '【推导】推荐 4 本 · 稳步搜核心牌',
      suggestedOperators: [],
    },
    report: null,
  };

  // Folded ribbon: binary 左标开 toggle, draggable comp title, NO 换阵 button
  const foldedHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState,
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(foldedHtml, /data-hud-version="v2"/);
  assert.match(foldedHtml, /data-testid="hud-v2-ribbon"/);
  assert.match(foldedHtml, /data-testid="hud-v2-comp-title"/);
  assert.match(foldedHtml, /data-testid="hud-v2-summary"/);
  assert.match(foldedHtml, /class="d-hud-v2-strategist"><img src="\/assets\/strategies\//);
  const summary = foldedHtml.match(/<button [^>]*data-testid="hud-v2-summary"[^>]*>.*?<\/button>/s)?.[0];
  assert.ok(summary);
  assert.match(summary, /aria-expanded="false"/);
  assert.match(summary, /class="d-hud-v2-more"/);
  assert.doesNotMatch(summary, / title=|<small>/);
  assert.doesNotMatch(foldedHtml, /d-hud-v2-summary-popover/);
  const locked = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...previewState, locked: true }, ribbonV2: true,
  }));
  assert.match(locked, /data-testid="hud-v2-summary"[^>]*disabled=""/);
  assert.doesNotMatch(foldedHtml, /本回合优先拿牌/);
  assert.match(foldedHtml, />左标开</);
  assert.match(foldedHtml, /阵容\/详情 ▾/);
  assert.doesNotMatch(foldedHtml, /换阵/);
  assert.doesNotMatch(foldedHtml, /左标:自动/);
  assert.doesNotMatch(foldedHtml, /data-testid="hud-v2-card"/);

  const unlocked = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...previewState, guide: { ...previewState.guide, selectedCompId: '', compTitle: '', suggestedOperators: ['铃兰'] } },
    ribbonV2: true,
  }));
  assert.match(unlocked, /未锁阵/);
  assert.doesNotMatch(unlocked, /hud-v2-summary|本回合优先拿牌/);

  const staleId = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...previewState, guide: { ...previewState.guide, selectedCompId: 'workshop-deleted' } },
    ribbonV2: true,
  }));
  assert.doesNotMatch(staleId, /hud-v2-summary/);

  // Left toggle OFF state renders 左标关
  const leftOffHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...previewState, leftMode: 'off' as const },
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(leftOffHtml, />左标关</);

  // Expanded tactical card (round tab: 5 streamlined tabs, NO 换阵 / 完整阵容 / 站位·全程 / 优先搜牌与主力进度)
  const roundHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'round',
  }));
  assert.match(roundHtml, /data-testid="hud-v2-card"/);
  assert.doesNotMatch(roundHtml, /hud-v2-summary/);
  assert.match(roundHtml, />本回合跟打<[\s\S]*?>出装<[\s\S]*?>出怪预告<[\s\S]*?>漏兜·DPS<[\s\S]*?>描框预选</);
  assert.doesNotMatch(roundHtml, /完整阵容/);
  assert.doesNotMatch(roundHtml, /站位·全程/);
  assert.doesNotMatch(roundHtml, /优先搜牌与主力进度/);
  assert.doesNotMatch(roundHtml, /⇄ 换阵/);
  assert.doesNotMatch(roundHtml, /左标:半透|左标:磨砂/);
  assert.doesNotMatch(roundHtml, />100%</);
  assert.doesNotMatch(roundHtml, /【推导】/);

  // Equip tab renders unclipped Roman tier badges (d-hud-v2-eq-tier)
  const equipHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'equip',
  }));
  assert.match(equipHtml, /核心出装与转职合成公式/);
  assert.match(equipHtml, /d-hud-v2-eq-tier/);

  // Waves tab renders dedicated 出怪预告 panel
  const wavesHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'waves',
  }));
  assert.match(wavesHtml, /等待对局出怪数据接入|后续波次出怪预告/);

  // Targets tab renders dedicated 描框预选 selector with 干员/装备 & 盯场上未精锐
  const targetsHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'targets',
  }));
  assert.match(targetsHtml, /data-testid="hud-v2-targets-panel"/);
  assert.match(targetsHtml, /盯场上未精锐/);
  assert.match(targetsHtml, />干员</);
  assert.match(targetsHtml, />装备</);

  // Boss stage (R15 live match): collapsed ribbon switches from lineup summary to Boss ticker,
  // expanding auto-selects「漏兜·DPS → 首领 DPS」, and alive 0-damage teammate shows「伤害未能达到触发要求」
  const bossPreviewState = {
    ...previewState,
    report: {
      match: 88,
      current: 15,
      live_phase: 'boss',
      self: 1,
      mode: 'mode_multi_abyss',
      boss: 'enemy_9035_acspider',
      players: { 1: '我方', 2: '队友2', 3: '队友3', 4: '队友4' },
      hp: { 1: 27, 2: 20, 3: 18, 4: 15 },
      rounds: {
        15: {
          phase: 'boss',
          boss_status: 'combat',
          boss_hp: 1000000,
          boss_damage: { 1: 229000, 4: 116000 },
          boss_percent: { 1: 66, 4: 34 },
          leaks: { 1: 1, 2: 2, 3: 3, 4: 1 },
          assists: {},
          waves: [],
        },
      },
    },
    guide: {
      ...previewState.guide,
      round: 15,
    },
  } as unknown as Parameters<typeof HudStripApp>[0]['previewState'];

  const bossFoldedHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: bossPreviewState,
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(bossFoldedHtml, /data-testid="hud-v2-boss-ticker"/);
  assert.match(bossFoldedHtml, /首领战况 ▾/);
  assert.match(bossFoldedHtml, /34\.5万/);
  assert.doesNotMatch(bossFoldedHtml, /hud-v2-summary/);

  const bossAutoExpandedHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: bossPreviewState,
    ribbonV2: true,
    initialExpanded: true,
  }));
  assert.match(bossAutoExpandedHtml, /aria-selected="true"[^>]*>漏兜·DPS</);
  assert.match(bossAutoExpandedHtml, /伤害未能达到触发要求/);

  // Combat stage collapsed top-ribbon leak/cover pill displays ONLY self seat totals (never 4-seat team sum)
  const combatSelfLeakState = {
    ...previewState,
    report: {
      match: 89,
      current: 5,
      live_phase: 'combat',
      capture: { self: 4 },
      mode: 'mode_multi_abyss',
      players: { 1: '队友1', 2: '队友2', 3: '队友3', 4: '我方' },
      hp: { 1: 18, 2: 19, 3: 16, 4: 20 },
      rounds: {
        5: {
          phase: 'combat',
          leaks: { 1: 17, 2: 35, 3: 23, 4: 1 },
          assists_others: { 1: 23, 2: 8, 3: 0, 4: 25 },
          waves: [],
        },
      },
    },
    guide: {
      ...previewState.guide,
      round: 5,
    },
  } as unknown as Parameters<typeof HudStripApp>[0]['previewState'];

  const combatFoldedHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: combatSelfLeakState,
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(combatFoldedHtml, /data-testid="hud-v2-combat-ticker"[^>]*>⚠ 我漏-1 · 兜\+25</);
  assert.doesNotMatch(combatFoldedHtml, /hud-v2-summary/);
  assert.doesNotMatch(combatFoldedHtml, /漏-76|兜\+56/);

  const combatSelfSteadyState = {
    ...combatSelfLeakState,
    report: {
      ...(combatSelfLeakState as unknown as { report: Record<string, unknown> }).report,
      rounds: {
        5: {
          phase: 'combat',
          leaks: { 1: 10, 2: 8, 3: 6, 4: 0 },
          assists_others: { 1: 2, 2: 1, 3: 0, 4: 12 },
          waves: [],
        },
      },
    },
  } as unknown as Parameters<typeof HudStripApp>[0]['previewState'];

  const combatSteadyHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: combatSelfSteadyState,
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(combatSteadyHtml, /data-testid="hud-v2-combat-ticker"[^>]*>我兜\+12 稳守</);
  assert.doesNotMatch(combatSteadyHtml, /d-hud-v2-combat-chip is-alert/);
  const nextRound = { ...combatSelfSteadyState, report: {
    capture: { self: 4, round: 6 }, live_phase: 'combat', players: { 4: 'P4' },
    rounds: { 5: { leaks: { 4: 2 }, assists_others: { 4: 12 } }, 6: { phase: 'combat' } },
  } } as unknown as Parameters<typeof HudStripApp>[0]['previewState'];
  const pending = renderToStaticMarkup(createElement(HudStripApp, { previewState: nextRound, ribbonV2: true, initialExpanded: false }));
  assert.match(pending, /data-testid="hud-v2-combat-ticker"[^>]*>交战同步中</);
});

test('Phase 1 Boss % fix: Screenshot 1 exact repro (330.7万 / 2496.2万 -> 13%, 1355.9万 -> 54%, NEVER fake 20%/80%) across HUD, companion overlay, and GameOverlayApp', async () => {
  const rawReport = {
    capture: { match: 910, round: 14, self: 4 },
    live_phase: 'combat',
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    players: { 1: '一号大佬', 2: '二号队友', 3: '三号队友', 4: '我自己' },
    hp: { 1: 20, 2: 18, 3: 15, 4: 20 },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 24_962_250,
        boss_status: 'unknown',
        boss_official: [
          { player: 1, identifier: 101, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 13_559_000 },
        ],
        boss_uplink: { 4: 3_307_000 },
      },
    },
  };
  const parsed = readBattleReport(rawReport);
  const bossRound = parsed.rounds.find(r => r.number === 14)!;
  const bossTeam = buildHudBossTeamData({
    parsed,
    bossRound,
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 42,
    soloMode: false,
    selfSeat: 4,
  });

  const seat1 = bossTeam.rows.find(r => r.seat === 1)!;
  const seat4 = bossTeam.rows.find(r => r.seat === 4)!;
  assert.equal(seat4.displayPct, 13, 'Seat 4 (330.7万 / 2496.2万) must be 13%, never fake 20%');
  assert.equal(seat4.flooredBossHpPct, 13);
  assert.equal(seat1.displayPct, 54, 'Seat 1 (1355.9万 / 2496.2万) must be 54%, never fake 80%');
  assert.equal(seat1.flooredBossHpPct, 54);
  assert.notEqual(seat4.displayPct, 20);
  assert.notEqual(seat1.displayPct, 80);

  const companion = buildHudCompanionOverlayData({
    parsed,
    mode: 'auto',
    style: 'minimal',
  });
  assert.ok(companion && companion.visible);
  assert.equal(companion.view, 'dps');
  const compSeat1 = companion.rows.find(r => r.seat === 1)!;
  const compSeat4 = companion.rows.find(r => r.seat === 4)!;
  assert.equal(compSeat4.sharePct, 13);
  assert.equal(compSeat4.bossHpPct, 13);
  assert.equal(compSeat4.below20Pct, true, 'Seat 4 at 13% must be flagged below20Pct');
  assert.equal(compSeat1.sharePct, 54);
  assert.equal(compSeat1.bossHpPct, 54);
  assert.equal(compSeat1.below20Pct, false);

  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const overlayHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: companion,
    initialShopUiVisible: false,
  }));
  assert.match(overlayHtml, /330\.7万 · 13%/);
  assert.match(overlayHtml, /1,355\.9万 · ≥54%/);
  assert.match(overlayHtml, /data-below-20="1"/);
  assert.doesNotMatch(overlayHtml, /20%|80%/);

  const { LiteCockpitView } = await import('./LiteCockpitView');
  const liteHtml = renderToStaticMarkup(createElement(LiteCockpitView, {
    report: parsed,
    seat: 4,
    live: true,
    status: 'listening',
    history: [],
    onSelectRecord: () => {},
    onSelectSeat: () => {},
    onJumpTab: () => {},
  }));
  assert.match(liteHtml, /13%/);
  assert.match(liteHtml, /54%/);
  assert.doesNotMatch(liteHtml, /20%|80%/);

  const { default: HudStripApp } = await import('./HudStripApp');
  const previewState = {
    open: true,
    locked: false,
    collapsed: false,
    scale: 'md' as const,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    report: rawReport,
    guide: { round: 14, compTitle: '', paceTip: '' },
  };
  const v2FoldedHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState, ribbonV2: true, initialExpanded: false }));
  assert.match(v2FoldedHtml, /#2 我 13%/);
  assert.doesNotMatch(v2FoldedHtml, /20%|80%/);

  const v2ExpandedHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState, ribbonV2: true, initialExpanded: true }));
  assert.match(v2ExpandedHtml, /13%/);
  assert.match(v2ExpandedHtml, /≥54%/);
  assert.doesNotMatch(v2ExpandedHtml, /20%|80%/);

  const v1ExpandedHtml = renderToStaticMarkup(createElement(HudStripApp, { previewState, initialPage: 'dps' }));
  assert.match(v1ExpandedHtml, /血13%/);
  assert.match(v1ExpandedHtml, /血≥54%/);
  assert.doesNotMatch(v1ExpandedHtml, /血20%|80%/);
});

test('Phase 1 Boss % boundary: 19.999996% floors strictly to 19% (never 20%), while official 366 20% milestone stays 20%', async () => {
  const bossMaxHp = 24_962_250;
  assert.equal(computeFlooredBossHpPct(3_307_000, bossMaxHp), 13);
  assert.equal(computeFlooredBossHpPct(4_992_449, bossMaxHp), 19, '4,992,449 / 24,962,250 (19.999996%) must floor to 19%');
  assert.equal(computeFlooredBossHpPct(4_992_450, bossMaxHp), 20, 'Exact 20.0% must be 20%');

  // Even when Math.round(bossMaxHp * 0.2) loses 0.4 HP on bossMaxHp=24_962_252, milestone protection preserves 20%
  const roundDownHp = 24_962_252;
  const milestoneFloorDamage = Math.round(roundDownHp * 0.2); // 4,992,450 -> 19.999998%
  assert.equal(computeFlooredBossHpPct(milestoneFloorDamage, roundDownHp), 19, 'Unprotected direct damage still floors to 19%');
  assert.equal(computeFlooredBossHpPct(milestoneFloorDamage, roundDownHp, 20), 20, 'Official 366 milestone floor preserves 20%');

  const parsed = readBattleReport({
    capture: { match: 911, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    players: { 1: '差一血', 2: '官方达标', 3: '刚好满20', 4: '未达标' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: roundDownHp,
        boss_status: 'unknown',
        boss_uplink: { 1: 4_992_449, 3: 4_992_451 },
        boss_percent: { 2: 20 },
      },
    },
  });
  const team = buildHudBossTeamData({
    parsed,
    bossRound: parsed.rounds[0],
    bossPool: null,
    bossLeader: null,
    bossElapsedSec: 30,
    soloMode: false,
    selfSeat: 1,
  });
  assert.equal(team.rows.find(r => r.seat === 1)?.displayPct, 19);
  assert.equal(team.rows.find(r => r.seat === 2)?.displayPct, 20);
  assert.equal(team.rows.find(r => r.seat === 2)?.sourceKind, 'milestone');
  assert.equal(team.rows.find(r => r.seat === 3)?.displayPct, 20);

  const companion = buildHudCompanionOverlayData({
    parsed,
    mode: 'auto',
    style: 'minimal',
  })!;
  assert.equal(companion.rows.find(r => r.seat === 1)?.sharePct, 19);
  assert.equal(companion.rows.find(r => r.seat === 1)?.below20Pct, true);
  assert.equal(companion.rows.find(r => r.seat === 2)?.sharePct, 20);
  assert.equal(companion.rows.find(r => r.seat === 2)?.below20Pct, false);

  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const overlayHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: companion,
    initialShopUiVisible: false,
  }));
  assert.match(overlayHtml, /499\.2万 · 19%/);
  assert.match(overlayHtml, /≥499\.2万 · ≥20%/);
});

test('Phase 2 streaks & shop_levels: computeSeatWinStreak prefers server streaks over missing-round leak derivation and shop_levels backfills missing shopLevel', () => {
  const withStreaks = readBattleReport({
    capture: { match: 912, round: 9, self: 4 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '一席', 2: '二席', 3: '三席', 4: '四席' },
    hp: { 1: 14, 2: 0, 3: 18, 4: 20 },
    eliminated: { 2: 8 },
    streaks: { 1: 0, 2: 1, 3: 1, 4: 6 },
    shop_levels: { 1: 5, 2: 4, 3: 5, 4: 6 },
    // Intentionally omit rounds 1..7 and give Seat 4 a missing-status round to prove server streaks take priority
    rounds: {
      8: { phase: 'settle', leaks_status: 'unknown' },
    },
  });
  assert.equal(computeSeatWinStreak(withStreaks, 1), 0);
  assert.equal(computeSeatWinStreak(withStreaks, 2), 0, 'KO seat must always return 0 streak');
  assert.equal(computeSeatWinStreak(withStreaks, 3), 1);
  assert.equal(computeSeatWinStreak(withStreaks, 4), 6, 'Server official streak 6 must override incomplete rounds');

  // Legacy snapshot without streaks still derives from rounds
  const legacy = readBattleReport({
    capture: { match: 913, round: 3, self: 4 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '一席', 2: '二席', 3: '三席', 4: '四席' },
    hp: { 1: 20, 2: 20, 3: 20, 4: 20 },
    rounds: {
      1: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0, 2: 1, 3: 0, 4: 0 } },
      2: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0, 2: 0, 3: 0, 4: 0 } },
      3: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 2, 2: 0, 3: 0, 4: 0 } },
    },
  });
  assert.equal(computeSeatWinStreak(legacy, 1), 0);
  assert.equal(computeSeatWinStreak(legacy, 2), 2);
  assert.equal(computeSeatWinStreak(legacy, 4), 3);

  // shop_levels backfills companion & leak cards when lineups[seat].shopLevel is absent
  const leakData = buildHudLeakData({ parsed: withStreaks, leakCumulative: true, leakSelectedRound: 8, soloMode: false, selfSeat: 4 });
  assert.equal(leakData.cards.find(c => c.seat === 1)?.shopLevel, 5);
  assert.equal(leakData.cards.find(c => c.seat === 4)?.shopLevel, 6);

  const companion = buildHudCompanionOverlayData({
    parsed: withStreaks,
    mode: 'auto',
    style: 'minimal',
  })!;
  assert.equal(companion.rows.find(r => r.seat === 4)?.shopLevel, 6);
  assert.equal(companion.rows.find(r => r.seat === 4)?.winStreak, 6);
  assert.equal(companion.rows.find(r => r.seat === 1)?.shopLevel, 5);
});

test('P0-2 / P1-1 / P1-2 / P1-5: companion width & prefixes, cap/exact across HUD+Lite+Overlay, shopLevel max, and enemy_* boss avatar priority', async () => {
  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const { default: HudStripApp } = await import('./HudStripApp');
  const { LiteCockpitView } = await import('./LiteCockpitView');

  const raw4Alive = {
    capture: { match: 920, round: 14, self: 3, phase: 'boss' },
    live_phase: 'boss',
    players: { 1: '异侧一', 2: '同场二', 3: '本机三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_4' },
    hp: { 1: 18, 2: 20, 3: 15, 4: 20 },
    defeated_boss_rounds: [14],
    shop_levels: { 1: 5, 2: 5, 3: 6, 4: 5 },
    lineups: {
      3: { round: 14, shop_level: 5, deployed: [], bench: [], equips: [], shop_goods: [], squad: [] },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_550,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_550,
        boss_plan: {
          id: 'boss_4',
          group_sizes: [
            { group: 1, players: 2, seats: [4, 1] },
            { group: 2, players: 2, seats: [3, 2] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4064_mlynar', operator_name: '贝洛内', damage: 13_173_000 },
        ],
      },
    },
  };
  const parsed4 = readBattleReport(raw4Alive);

  // P1-1: shopLevel takes Math.max(lineup=5, shopLevels=6) = 6
  const leak4 = buildHudLeakData({ parsed: parsed4, leakCumulative: true, leakSelectedRound: 14, soloMode: false, selfSeat: 3 });
  assert.equal(leak4.cards.find(c => c.seat === 3)?.shopLevel, 6);

  // P1-5: bossPool.enemyId='boss_4' must NOT shadow valid bossLeader.id='enemy_1521_dslily'
  const teamWithBoss4 = buildHudBossTeamData({
    parsed: parsed4,
    bossRound: parsed4.rounds[0],
    bossPool: { enemyId: 'boss_4', name: '本局首领', hp: 0, maxHp: 26_285_550 },
    bossLeader: { id: 'enemy_1521_dslily', name: '海沫' },
    bossElapsedSec: 60,
    soloMode: false,
    selfSeat: 3,
  });
  assert.equal(teamWithBoss4.bossEnemyId, 'enemy_1521_dslily');

  // P0-2: Companion data sets capBossHpPct & bossBelowThreshold=false for cap seat
  const comp4 = buildHudCompanionOverlayData({ parsed: parsed4, mode: 'auto', style: 'minimal' })!;
  const compSeat1 = comp4.rows.find(r => r.seat === 1)!;
  const compSeat3 = comp4.rows.find(r => r.seat === 3)!;
  const compSeat4 = comp4.rows.find(r => r.seat === 4)!;
  assert.equal(compSeat3.shopLevel, 6);
  assert.equal(compSeat1.residualKind, 'cap');
  assert.equal(compSeat1.bossBelowThreshold, false);
  assert.equal(compSeat1.capBossHpPct, 15);
  assert.equal(compSeat4.isLowerBound, true);

  // P0-2: GameOverlayApp maxWidth at 1280x720 (>=214px), 1440x810 (>=219px), 1920x1080 (>=292px) + >= / <= prefixes
  const html720 = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: comp4,
    initialShopUiVisible: false,
    initialViewport: { width: 1280, height: 720 },
  }));
  assert.match(html720, /max-width:214px/);
  assert.match(html720, /≥1,317\.3万 · ≥50%/);
  assert.match(html720, /≤394\.9万 · ≤15%/);
  assert.doesNotMatch(html720, /伤害未能达到触发要求/);

  const html810 = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: comp4,
    initialShopUiVisible: false,
    initialViewport: { width: 1440, height: 810 },
  }));
  assert.match(html810, /max-width:219px/);

  const html1080 = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: comp4,
    initialShopUiVisible: false,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.match(html1080, /max-width:292px/);

  // 3-alive exact seat renders ≈ prefix in GameOverlayApp & HUD
  const raw3Alive = { ...raw4Alive, capture: { match: 921, round: 14, self: 3, phase: 'boss' }, eliminated: { 1: 10 } };
  const parsed3 = readBattleReport(raw3Alive);
  const comp3 = buildHudCompanionOverlayData({ parsed: parsed3, mode: 'auto', style: 'minimal' })!;
  const htmlExact = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: comp3,
    initialShopUiVisible: false,
  }));
  assert.match(htmlExact, /≈1,712\.2万 · 65%/);

  // P1-2: HUD 2.0 & HUD 1.0 render cap seat with <= damage + <= pct instead of 伤害未能达到触发要求
  const preview4 = {
    open: true,
    locked: false,
    collapsed: false,
    scale: 'md' as const,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    report: raw4Alive,
    guide: { round: 14, compTitle: '', paceTip: '' },
  };
  const hudV2Html = renderToStaticMarkup(createElement(HudStripApp, { previewState: preview4, ribbonV2: true, initialExpanded: true }));
  assert.match(hudV2Html, /≤394\.9万/);
  assert.match(hudV2Html, /≤15%/);
  assert.doesNotMatch(hudV2Html, /伤害未能达到触发要求/);

  const hudV1Html = renderToStaticMarkup(createElement(HudStripApp, { previewState: preview4, initialPage: 'dps' }));
  assert.match(hudV1Html, /≤394\.9万/);
  assert.match(hudV1Html, /≤15%/);
  assert.match(hudV1Html, /4人已计/);
  assert.match(hudV2Html, /4人战况/);

  // 零伤害仍算参战；提前淘汰和完整分组外的席位不计入人数。
  const settled = {
    ...raw4Alive.rounds[14],
    boss_status: 'settlement',
    boss_damage: { 2: 5_543_100, 3: 3_620_700, 4: 17_121_750 },
    boss_plan: { id: 'boss_4', group_sizes: [
      { group: 1, players: 1, seats: [4] }, { group: 2, players: 2, seats: [3, 2] },
    ] },
  };
  for (const [report, expected] of [
    [raw3Alive, /3人已计.*3人战况/],
    [{ ...raw4Alive, rounds: { 14: settled } }, /3人总伤.*3人结算/],
  ] as const) {
    const previewState = { ...preview4, report };
    const v1 = renderToStaticMarkup(createElement(HudStripApp, { previewState, initialPage: 'dps' }));
    const v2 = renderToStaticMarkup(createElement(HudStripApp, { previewState, ribbonV2: true, initialExpanded: true }));
    assert.match(v1, expected);
    assert.match(v2, /3人战况.*3人总伤/);
  }

  // P1-2: LiteCockpitView sorts .lite-boss-bar segments descending & appends unattributed stripe + uses max shopLevel 6本
  const liteHtml = renderToStaticMarkup(createElement(LiteCockpitView, {
    report: parsed4,
    seat: 3,
    live: true,
    status: 'listening',
    history: [],
    onSelectRecord: () => {},
    onSelectSeat: () => {},
    onJumpTab: () => {},
  }));
  assert.match(liteHtml, />6本</);
  assert.doesNotMatch(liteHtml, /data-split="true"|repeating-linear-gradient/);
  assert.doesNotMatch(liteHtml, /data-kind="unattributed"/);
  const barStart = liteHtml.indexOf('class="lite-boss-bar"');
  const barEnd = liteHtml.indexOf('class="lite-boss-legend"');
  const barSlice = liteHtml.slice(barStart, barEnd);
  assert.ok(barSlice.indexOf('异侧四') < barSlice.indexOf('同场二'), 'bar must place highest damage seat first');
  assert.equal(barSlice.indexOf('同场二') < barSlice.indexOf('本机三'), true, 'bar must sort segments strictly descending by effectiveDamage');
});

test('飞行敌人只按解包 ID 命中，关闭仅作用于当前对局的目标波次', () => {
  const { enemies } = JSON.parse(readFileSync('electron/prts_battle_core/enemy_power.json', 'utf8'));
  assert.deepEqual(flying, [...new Set(flying)].sort());
  assert.ok(flying.every(id => Object.hasOwn(enemies, id)));
  for (const id of ['enemy_1005_yokai_2', 'enemy_1112_emppnt', 'enemy_10026_vtzepl']) assert.ok(flying.includes(id));
  for (const id of ['enemy_1006_shield_2', 'enemy_10001_trslim']) assert.ok(!flying.includes(id));
  const ground = { id: 'enemy_1006_shield_2', name: '无人机', count: 8 };
  const wave = { round: 6, enemies: [ground, { id: 'enemy_1005_yokai_2', name: '妖怪MKII', count: 3 }] };
  const alert = flyingWaveAlert('a', wave, null);
  assert.deepEqual(alert, { roundKey: 'a:6', label: 'R06 飞行怪', summary: '妖怪MKII ×3' });
  assert.equal(flyingWaveAlert('a', { ...wave }, alert.roundKey), null);
  assert.equal(flyingWaveAlert('a', { ...wave, round: 7 }, alert.roundKey)?.roundKey, 'a:7');
  assert.equal(flyingWaveAlert('b', wave, alert.roundKey)?.roundKey, 'b:6');
  assert.equal(flyingWaveAlert('a', { round: 7, enemies: [ground] }, null), null);
  assert.equal(flyingWaveAlert('a', null, null), null);
});

test('HUD 飞行条跟随预告，不越过地面波；切出、待机、终局和过期波次不显示', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const { DEFAULT_SHOP_OVERLAY_PREFS } = await import('./shopTargetStore');
  const render = (round: number, phase: string, foreground = true) => renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { open: true, locked: false, shortcut: '', status: 'listening', dock: 'center', leftMode: 'auto',
      guide: { compTitle: '', paceTip: '', round }, report: {
        capture: { match: 950, round, self: 1, phase }, players: { 1: '甲' }, rounds: { [round]: { phase } },
        battle_config: { mode_id: 'mode_multi_hard' },
        spawn_plan: [
          { round: 5, enemy_id: 'enemy_1006_shield_2', name: '重装防御组长', count: 4, action: 0 },
          { round: 6, enemy_id: 'enemy_1005_yokai_2', name: '妖怪MKII', count: 3, action: 0 },
        ],
      } },
    initialGameOverlayState: { ...DEFAULT_SHOP_OVERLAY_PREFS, available: true, safeGpu: false,
      visible: true, hasVisibleContent: true, dragging: false, foreground },
    ribbonV2: true, initialExpanded: false,
  }));
  for (const html of [render(5, 'self'), render(5, 'settle'), render(6, 'prep')]) {
    assert.match(html, /R06 飞行怪.*妖怪MKII ×3.*注意防空.*关闭本波飞行怪提醒/);
  }
  for (const html of [render(5, 'prep'), render(6, 'prep', false), render(6, 'idle'), render(6, 'end'), render(7, 'prep')]) {
    assert.doesNotMatch(html, /hud-flying-alert/);
  }
});

test('HUD 只统计正常批次，赏金飞行怪不触发提醒、叠加数量或沿用邻波提醒', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const { DEFAULT_SHOP_OVERLAY_PREFS } = await import('./shopTargetStore');
  const ground = { round: 4, action: 0, enemy_id: 'enemy_1006_shield_2', name: '重装防御组长', count: 4 };
  const drone = { ...ground, enemy_id: 'enemy_1005_yokai_2', name: '妖怪MKII', count: 3 };
  const balloon = { ...ground, enemy_id: 'enemy_10040_cnvbln', name: '节日气球', count: 2 };
  const extra = { player: 2, effect: 123, enemy_id: balloon.enemy_id, count: 1 };
  const render = (spawn_plan: typeof ground[], bonus = extra) => renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { open: true, locked: false, shortcut: '', status: 'listening', dock: 'center', leftMode: 'auto',
      guide: { compTitle: '', paceTip: '', round: 4 }, report: {
        capture: { match: 950, round: 4, self: 1, phase: 'prep' }, players: { 1: '甲', 2: '乙' },
        rounds: { 4: { phase: 'prep', prep_extras: [bonus] } },
        battle_config: { mode_id: 'mode_multi_hard' }, spawn_plan,
      } },
    initialGameOverlayState: { ...DEFAULT_SHOP_OVERLAY_PREFS, available: true, safeGpu: false,
      visible: true, hasVisibleContent: true, dragging: false, foreground: true },
    ribbonV2: true, initialExpanded: false,
  }));
  assert.doesNotMatch(render([ground]), /hud-flying-alert/);
  assert.match(render([drone], { ...extra, enemy_id: ground.enemy_id }), /R04 飞行怪.*妖怪MKII ×3</);
  assert.match(render([drone]), /R04 飞行怪.*妖怪MKII ×3</);
  assert.doesNotMatch(render([]), /hud-flying-alert/);
  assert.doesNotMatch(render([{ ...drone, round: 3 }, { ...drone, round: 5 }]), /hud-flying-alert/);
  assert.match(render([balloon, { ...balloon, action: -1, count: 7 }]), /R04 飞行怪.*节日气球 ×2</);
});

test('战报保留额外出怪中文名，实战回退与公共预告均排除负批次', () => {
  const id = 'enemy_10040_cnvbln';
  const data = readBattleReport({ players: { 1: '甲', 2: '乙' }, rounds: { 4: {
    prep_extras: [{ player: 2, effect: 123, enemy_id: id, count: 1 }],
    wave_power: { rows: [-1, 0].map(action => ({
      player: 1, action, planned: 2, enemies: [{ id, name: '节日气球', planned: 2 }],
    })) },
  } }, spawn_plan: [{ round: 4, action: -2, enemy_id: id, count: 5 }] });
  assert.ok(data);
  assert.equal(data.preview.find(row => row.kind === 'plan' && row.action === -1)?.name, '节日气球');
  assert.deepEqual(forecastSpawns(data.preview).map(row => [row.kind, row.action, row.count]), [['battle', 0, 2]]);
});

test('HUD 出怪完整列表可回看已知波次，缺口不伪装成下波，超过八种也能查看', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const report = {
    capture: { match: 31, round: 4, self: 1, phase: 'prep' }, players: {}, rounds: { 4: { phase: 'prep' } },
    spawn_plan: [
      { round: 2, action: 0, enemy_id: 'old', name: '已过波次', count: 1 },
      { round: 4, action: -1, enemy_id: 'extra', name: '额外敌人', count: 5 },
      ...Array.from({ length: 10 }, (_, i) => ({ round: 6, action: 0, enemy_id: 'unit' + i, name: '敌人' + i, count: 1 })),
    ],
  };
  const html = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { open: true, locked: false, shortcut: '', status: 'listening', dock: 'center', leftMode: 'auto',
      guide: { compTitle: '', paceTip: '', round: 4 }, report },
    ribbonV2: true, initialExpanded: true, initialRibbonTab: 'waves',
  }));
  assert.match(html, /近期两波.*全部预告.*已收预告 2 波 · R02–R06 · 缺 R03–R05/);
  assert.match(html, /已过波次.*敌人9/);
  assert.doesNotMatch(html, /下R06|额外敌人/);
});

test('HUD ignores stale boss and prep data after end, including an old R15 guide and a held mouse', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const { DEFAULT_SHOP_OVERLAY_PREFS } = await import('./shopTargetStore');
  const report = {
    capture: { match: 7, round: 15, self: 1, phase: 'boss' },
    players: { 1: '甲', 2: '乙', 3: '丙' }, battle_config: { mode_id: 'mode_multi_hard' },
    rounds: { 15: { phase: 'boss', boss_status: 'combat', boss_hp: 123, boss_damage: { 1: 7890 } } },
    player_game_states: { 1: 3, 2: 2, 3: 3 }, player_conn_states: { 1: 1, 2: 1, 3: 1 },
  };
  const render = (raw: unknown, reportEnded = false) => renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { open: true, locked: false, shortcut: '', status: 'listening', dock: 'center', leftMode: 'auto',
      guide: { compTitle: '', paceTip: '', round: 15 }, report: raw, reportEnded },
    initialGameOverlayState: { ...DEFAULT_SHOP_OVERLAY_PREFS, available: true, safeGpu: false,
      visible: true, hasVisibleContent: true, dragging: true, sceneGuard: true },
    ribbonV2: true, initialExpanded: false,
  }));
  assert.match(render(report), /R15·BOSS/);
  assert.doesNotMatch(render(report), /is-ghost-drag/);
  const prep = { ...report, capture: { ...report.capture, match: 8, round: 1, phase: 'prep' }, rounds: { 1: { phase: 'prep' } } };
  for (const html of [
    render(null), render(report, true), render(prep, true), render({ ...report, reportEnded: true }),
    render({ ...report, capture: { ...report.capture, ended: true } }),
    render({ ...report, capture: { ...report.capture, phase: 'end' } }),
    render({ ...report, rounds: { 15: { phase: 'end' } } }),
  ]) {
    assert.match(html, /data-stage="idle"/);
    assert.match(html, /待开局/);
    assert.doesNotMatch(html, /R15·BOSS|hud-v2-boss-ticker|hud-v2-prep-solo|hud-v2-combat-ticker/);
  }
  assert.match(render(prep), /2\/3 · 2号未准备/);
});

test('desktop and mobile count each living seat once, including disconnected seats', () => {
  for (const alive of [4, 3, 2]) {
    for (const missing of [[], [2], [1, 2], [3, 4]]) {
      for (const conn of [1, 2, 3]) {
        const seats = [1, 2, 3, 4].map(seat => ({
          seat, hp: seat <= alive ? 20 : 0, eliminated: seat > alive,
          connState: seat === 2 ? conn : 1, gameState: missing.includes(seat) ? 2 : 3,
        }));
        const waiting = seats.filter(s => !s.eliminated && (missing.includes(s.seat) || s.connState !== 1));
        const desktop = readBattleReport({
          capture: { match: 7, round: 5, self: 1, phase: 'prep' }, rounds: { 5: { phase: 'prep' } },
          battle_config: { mode_id: 'mode_multi_hard' }, players: { 1: '甲', 2: '乙', 3: '丙', 4: '丁' },
          hp: Object.fromEntries(seats.map(s => [s.seat, s.hp])),
          player_game_states: Object.fromEntries(seats.map(s => [s.seat, s.gameState])),
          player_conn_states: Object.fromEntries(seats.map(s => [s.seat, s.connState])),
        }, { assumeCurrentSeason: true });
        const summary = computePrepReadyState(desktop, { live: true });
        assert.ok(summary);
        assert.equal(summary.aliveCount, alive);
        assert.equal(summary.readyCount + summary.unreadyCount, alive);
        assert.equal(summary.unreadyCount, waiting.length);
        assert.equal(summary.soloBottleneckSeat, waiting.length === 1 ? waiting[0].seat : null);
        assert.deepEqual(computeMobilePrepReadyState({ running: true, phase: 'prep', seats }, { live: true }), summary);
      }
    }
  }
});

test('prep ready 4-state badges, self-phase exit, and companion overlay integration', async () => {
  const makePrepReport = (overrides: Record<string, unknown> = {}) => readBattleReport({
    capture: { match: 700, round: 6, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '慢手二', 3: '队友三', 4: '队友四' },
    hp: { 1: 24, 2: 20, 3: 18, 4: 22 },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    rounds: { 6: { phase: 'prep' } },
    ...overrides,
  });

  // 1. 3等1: exact 1 online unready -> unready_solo with label strictly '未准备' (zero seconds)
  const r3w1 = makePrepReport();
  const s3w1 = computePrepReadyState(r3w1, { live: true });
  assert.ok(s3w1);
  assert.equal(s3w1.readyCount, 3);
  assert.equal(s3w1.aliveCount, 4);
  assert.equal(s3w1.soloBottleneckSeat, 2);
  assert.equal(s3w1.bySeat[1]?.state, 'ready');
  assert.equal(s3w1.bySeat[1]?.label, '✓ 就绪');
  assert.equal(s3w1.bySeat[2]?.state, 'unready_solo');
  assert.equal(s3w1.bySeat[2]?.label, '未准备');
  assert.equal(s3w1.bySeat[2]?.isSoloBottleneck, true);

  // 2. >=2 unready -> calm gray 'unready', soloBottleneckSeat is null
  const r2w2 = makePrepReport({
    player_game_states: { '1': 3, '2': 2, '3': 2, '4': 3 },
  });
  const s2w2 = computePrepReadyState(r2w2, { live: true });
  assert.ok(s2w2);
  assert.equal(s2w2.soloBottleneckSeat, null);
  assert.equal(s2w2.bySeat[2]?.state, 'unready');
  assert.equal(s2w2.bySeat[2]?.isSoloBottleneck, false);

  // 3. Disconnected (conn=2) & Quit (conn=3) override unready and NEVER trigger false solo bottleneck
  const rConn = makePrepReport({
    player_game_states: { '1': 3, '2': 2, '3': 2, '4': 3 },
    player_conn_states: { '1': 1, '2': 2, '3': 3, '4': 1 },
  });
  const sConn = computePrepReadyState(rConn, { live: true });
  assert.ok(sConn);
  assert.equal(sConn.bySeat[2]?.state, 'disconnected');
  assert.equal(sConn.bySeat[2]?.label, '断线中');
  assert.equal(sConn.bySeat[3]?.state, 'quit');
  assert.equal(sConn.bySeat[3]?.label, '已退出');
  assert.equal(sConn.soloBottleneckSeat, null);

  // 4. Eliminated seat excluded from denominator (2等1 among 3 alive)
  const rElim = makePrepReport({
    hp: { 1: 24, 2: 20, 3: 18, 4: 0 },
    eliminated: { 4: 4 },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 2 },
  });
  const sElim = computePrepReadyState(rElim, { live: true });
  assert.ok(sElim);
  assert.equal(sElim.aliveCount, 3);
  assert.equal(sElim.readyCount, 2);
  assert.equal(sElim.soloBottleneckSeat, 2);
  assert.equal(sElim.bySeat[4], undefined);

  // 5. Exits immediately on 'self', 'assist', 'boss', 'settle', 'end', solo mode, or replay (live: false)
  for (const phase of ['self', 'combat', 'assist', 'boss', 'settle', 'end']) {
    const rPhase = makePrepReport({
      capture: { match: 700, round: 6, self: 1, phase },
      rounds: { 6: { phase } },
    });
    assert.equal(computePrepReadyState(rPhase, { live: true }), null, `must exit in phase=${phase}`);
  }
  assert.equal(computePrepReadyState(r3w1, { live: false }), null);
  assert.equal(
    computePrepReadyState(makePrepReport({ battle_config: { mode_id: 'mode_solo_stage' } }), { live: true }),
    null,
  );

  // 6. Companion overlay view switches to 'leak' immediately on 'self' phase and populates prepReady only in 'prep' bonds view
  const compPrep = buildHudCompanionOverlayData({ parsed: r3w1, mode: 'auto' });
  assert.equal(compPrep.view, 'bonds');
  assert.equal(compPrep.prepReadySummary?.soloBottleneckSeat, 2);
  assert.equal(compPrep.rows.find(r => r.seat === 2)?.prepReady?.state, 'unready_solo');

  const rSelf = makePrepReport({
    capture: { match: 700, round: 6, self: 1, phase: 'self' },
    rounds: { 6: { phase: 'self' } },
  });
  const compSelf = buildHudCompanionOverlayData({ parsed: rSelf, mode: 'auto' });
  assert.equal(compSelf.view, 'leak');
  assert.equal(compSelf.prepReadySummary ?? null, null);
  assert.equal(compSelf.rows.some(r => Boolean(r.prepReady)), false);

  // GameOverlayApp renders sharp prep pill inside .go-cbar-pills during bonds view
  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const overlayHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: compPrep,
  }));
  assert.match(overlayHtml, /data-testid="overlay-prep-badge-1"[^>]*data-prep-state="ready"[^>]*>✓ 就绪/);
  assert.match(overlayHtml, /data-testid="overlay-prep-badge-2"[^>]*data-prep-state="unready_solo"[^>]*>未准备</);
  assert.match(overlayHtml, /data-prep-solo="1"/);
});

test('computePrepReminders matches 3 self-contained conditions only in prep, exits on self/combat, and persists toggle', () => {
  const makeRemReport = (phase: string, prepReminders: Record<string, unknown>) => readBattleReport({
    capture: { match: 710, round: 5, self: 1, phase },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机' },
    prep_reminders: prepReminders,
    rounds: { 5: { phase } },
  });

  // 1. Active skill ready + free refresh
  const activeAndRefresh = computePrepReminders(makeRemReport('prep', {
    seat: 1,
    round: 5,
    coin: 4,
    free_refresh_cnt: 2,
    skill_id: 'sk_1',
    skill_status: {
      is_active: true,
      cost: 3,
      used_count: 0,
      limited_count: 1,
      available_round: 4,
      unlock_cur: 3,
      unlock_tar: 3,
    },
  }));
  assert.deepEqual(activeAndRefresh.map(i => i.id), ['active-skill', 'free-refresh']);
  assert.equal(activeAndRefresh[0].label, '⚡ 策略主动技可用（3费 · 0/1）');
  assert.equal(activeAndRefresh[1].label, '↻ 免费刷新 ×2');

  // 2. Skill unlock near (unlockTar - unlockCur === 1, unlockTar > 1)
  const unlockNear = computePrepReminders(makeRemReport('prep', {
    seat: 1,
    round: 5,
    coin: 2,
    free_refresh_cnt: 0,
    skill_id: 'sk_2',
    skill_status: {
      is_active: false,
      cost: 0,
      used_count: 0,
      limited_count: 1,
      available_round: 1,
      unlock_cur: 2,
      unlock_tar: 3,
    },
  }));
  assert.deepEqual(unlockNear.map(i => i.id), ['skill-unlock-near']);
  assert.equal(unlockNear[0].label, '◆ 主动技即将解锁（2/3）');

  // 3. Boundary negatives: coin < cost, used >= limited, round < availableRound, unlockTar === 1
  const noneMatched = computePrepReminders(makeRemReport('prep', {
    seat: 1,
    round: 3,
    coin: 2,
    free_refresh_cnt: 0,
    skill_id: 'sk_3',
    skill_status: {
      is_active: true,
      cost: 3,
      used_count: 0,
      limited_count: 1,
      available_round: 4,
      unlock_cur: 0,
      unlock_tar: 1,
    },
  }));
  assert.deepEqual(noneMatched, []);

  // 4. Exits immediately on non-prep phases
  for (const phase of ['self', 'combat', 'assist', 'boss', 'settle', 'end']) {
    const out = computePrepReminders(makeRemReport(phase, {
      seat: 1,
      round: 5,
      coin: 10,
      free_refresh_cnt: 3,
      skill_id: 'sk_1',
      skill_status: { is_active: true, cost: 1, used_count: 0, limited_count: 2, available_round: 1, unlock_cur: 2, unlock_tar: 2 },
    }));
    assert.deepEqual(out, [], `reminders must vanish in phase=${phase}`);
  }

  // 5. localStorage persistence under 'prts.hud.prepReminders.v1'
  const storeMap = new Map<string, string>();
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  try {
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, v); },
    };
    assert.equal(HUD_PREP_REMINDERS_STORAGE_KEY, 'prts.hud.prepReminders.v1');
    assert.equal(readHudPrepRemindersEnabled(), true);
    writeHudPrepRemindersEnabled(false);
    assert.equal(storeMap.get(HUD_PREP_REMINDERS_STORAGE_KEY), '0');
    assert.equal(readHudPrepRemindersEnabled(), false);
    writeHudPrepRemindersEnabled(true);
    assert.equal(storeMap.get(HUD_PREP_REMINDERS_STORAGE_KEY), '1');
    assert.equal(readHudPrepRemindersEnabled(), true);
  } finally {
    if (prevStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
    else (globalThis as Record<string, unknown>).localStorage = prevStorage;
  }
});

test('HudStripApp v2 renders 3-waiting-1 ribbon chip, prep reminder bar, and stacks dual-layer area tab (Full & Lite tab contracts)', async () => {
  const { default: HudStripApp, HUD_V2_TABS_FULL, HUD_V2_TABS_LITE, resolveHudV2EffectiveTab } = await import('./HudStripApp');

  // Verify Full (7 tabs with 全局跟打) & Lite (4 tabs including 描框预选) contracts
  assert.deepEqual(HUD_V2_TABS_LITE.map(t => t[0]), ['intel', 'telem', 'targets', 'stacks']);
  assert.deepEqual(HUD_V2_TABS_LITE.map(t => t[1]), ['牌池·出怪', '漏兜·DPS', '描框预选', '叠层曲线']);
  assert.deepEqual(HUD_V2_TABS_FULL.map(t => t[0]), ['round', 'global', 'equip', 'waves', 'telem', 'targets', 'stacks']);
  assert.deepEqual(HUD_V2_TABS_FULL.map(t => t[1]), ['本回合跟打', '全局跟打', '出装', '出怪预告', '漏兜·DPS', '描框预选', '叠层曲线']);
  assert.equal(resolveHudV2EffectiveTab('stacks', true), 'stacks');
  assert.equal(resolveHudV2EffectiveTab('targets', true), 'targets');
  assert.equal(resolveHudV2EffectiveTab('stacks', false), 'stacks');
  assert.equal(resolveHudV2EffectiveTab('global', true), 'intel');
  assert.equal(resolveHudV2EffectiveTab('global', false), 'global');
  assert.equal(resolveHudV2EffectiveTab('round', true), 'intel');
  assert.equal(resolveHudV2EffectiveTab('intel', false), 'round');

  const rawPrep = {
    capture: { match: 720, round: 7, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '本机一', 2: '慢手二', 3: '队友三', 4: '队友四' },
    hp: { 1: 24, 2: 20, 3: 18, 4: 22 },
    player_game_states: { '1': 3, '2': 2, '3': 3, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    prep_reminders: {
      seat: 1,
      round: 7,
      coin: 6,
      free_refresh_cnt: 2,
      skill_id: 'sk_test',
      skill_status: { is_active: true, cost: 3, used_count: 0, limited_count: 1, available_round: 4, unlock_cur: 3, unlock_tar: 3 },
    },
    bond_stack_curves: [
      {
        bond_id: 'iberiaShip',
        name: '伊比利亚',
        seat: 1,
        current_base: 290,
        current_temp: 44,
        current_total: 334,
        peak_delta: 88,
        peak_delta_round: 6,
        series: [
          { round: 1, base: 0, temp: 0, total: 0, delta: 0 },
          { round: 2, base: 0, temp: 0, total: 0, delta: 0 },
          { round: 6, base: 202, temp: 30, total: 232, delta: 88 },
          { round: 7, base: 290, temp: 44, total: 334, delta: 102 },
        ],
        generators: [
          { char_id: 'char_4009_irene', name: '艾丽妮', is_equip: false, perm_added: 168, temp_added: 24, total_added: 192, share_pct: 57.5 },
        ],
      },
    ],
    rounds: { 7: { phase: 'prep' } },
  };

  const basePreview = {
    open: true,
    locked: false,
    dock: 'center' as const,
    leftMode: 'auto' as const,
    shortcut: 'Alt+H',
    status: 'listening' as const,
    report: rawPrep,
    guide: { round: 7, compTitle: '', paceTip: '', suggestedOperators: [] },
  };

  for (const report of [
    { ...rawPrep, prep_reminders: undefined },
    { ...rawPrep, player_game_states: undefined },
  ]) {
    const folded = renderToStaticMarkup(createElement(HudStripApp, {
      previewState: { ...basePreview, report, guide: { ...basePreview.guide, selectedCompId: 'aegir-clemencia-erosion' } },
      ribbonV2: true,
    }));
    assert.match(folded, report.prep_reminders ? /hud-v2-prep-reminders-toggle/ : /hud-v2-prep-solo/);
    assert.doesNotMatch(folded, /hud-v2-summary/);
  }
  const stacksHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: basePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'stacks',
  }));
  assert.match(stacksHtml, /data-testid="hud-v2-prep-solo"[^>]*>3\/4 · 2号未准备/);
  assert.match(stacksHtml, /data-testid="hud-v2-prep-reminders-toggle"[^>]*>⚡ 主动技未用 \+1 ▴/);
  assert.match(stacksHtml, /data-testid="hud-v2-prep-reminders-bar"/);
  assert.match(stacksHtml, /⚡ 策略主动技可用（3费 · 0\/1）/);
  assert.match(stacksHtml, /↻ 免费刷新 ×2/);
  assert.match(stacksHtml, /✕ 关闭提示/);
  assert.match(stacksHtml, /叠层曲线/);
  assert.match(stacksHtml, /data-testid="hud-v2-stacks-panel"/);
  assert.match(stacksHtml, /伊比利亚/);
  assert.match(stacksHtml, /显示临时层包络/);
  assert.match(stacksHtml, /stroke-dasharray="4 3"/);
  assert.match(stacksHtml, /\/\/ 本机产层发动机 TOP 4（本机实测归因）/);
  assert.match(stacksHtml, /艾丽妮/);
  assert.match(stacksHtml, /\+168永 \/ \+24临 · 57\.5%/);
  assert.match(stacksHtml, /R07 · 总计 334 层（永久 290 \/ 临时 44） · 本回合净增 \+102/);

  // Empty bond_stack_curves renders clean empty state
  const emptyStacksHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...basePreview, report: { ...rawPrep, bond_stack_curves: [] } },
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'stacks',
  }));
  assert.match(emptyStacksHtml, /data-testid="hud-v2-stacks-empty"/);
  assert.match(emptyStacksHtml, /\/\/ 暂无盟约叠层采样 · 进入战斗触发叠层后实时绘制/);

  // Settlement-driven curve (generators = []) renders honest '回合结算驱动' copy
  const settleGenHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: {
      ...basePreview,
      report: {
        ...rawPrep,
        bond_stack_curves: [{ ...rawPrep.bond_stack_curves[0], generators: [] }],
      },
    },
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'stacks',
  }));
  assert.match(settleGenHtml, /回合结算驱动/);
  assert.match(settleGenHtml, /本盟约层数由备战\/回合结算自动增长，无战斗内干员独立触发帧/);

  // Switching to 'self' defense wave removes prep-solo badge and prep reminder bar immediately
  const selfPhaseHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: {
      ...basePreview,
      report: {
        ...rawPrep,
        capture: { ...rawPrep.capture, phase: 'self' },
        rounds: { 7: { phase: 'self' } },
      },
    },
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.doesNotMatch(selfPhaseHtml, /hud-v2-prep-solo|hud-v2-prep-reminders-bar|hud-v2-prep-reminders-toggle/);

  // Top ribbon has no ◀/▶ round stepper buttons, and subbar has no 主题 button
  assert.doesNotMatch(stacksHtml, /d-hud-v2-mini-arrow|aria-label="上一回合"|aria-label="下一回合"/);
  assert.doesNotMatch(stacksHtml, /title="切换四套终端主题"/);

  // 全局跟打 (Scheme C) renders empty state when unlocked, and full stage switcher + op cards + notes when locked
  const globalEmptyHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: basePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'global',
  }));
  assert.match(globalEmptyHtml, /data-testid="hud-v2-global-empty"/);

  const globalLockedHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: {
      ...basePreview,
      guide: {
        round: 7,
        selectedCompId: 'aegir-clemencia-erosion',
        compTitle: '阿戈尔 · Pith 稳场',
        paceTip: '',
        suggestedOperators: [],
      },
    },
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'global',
  }));
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-panel"/);
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-stage-0"/);
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-stage-1"/);
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-stage-2"/);
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-ops"/);
  assert.match(globalLockedHtml, /data-testid="hud-v2-global-notes"/);
  assert.match(globalLockedHtml, /策略家 · Pith/);
  assert.match(globalLockedHtml, /四本稳场/);
  assert.match(globalLockedHtml, /目标盟约：/);
  assert.match(globalLockedHtml, /阶段运营：/);
  assert.match(globalLockedHtml, /全局思路：/);
});

test('HudStripApp v2 renders deck-pool alert chip & bar only in prep when empty/scarce, stays completely silent when healthy, and exits on combat', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');

  const makePoolReport = (phase: string, operators: Array<Record<string, unknown>>) => ({
    capture: { match: 890, round: 8, self: 1, phase },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '本机', 2: '队友甲', 3: '队友乙' },
    hp: { 1: 22, 2: 20, 3: 18 },
    rounds: { 8: { phase } },
    lineups: {
      1: {
        round: 8,
        shop_level: 6,
        deployed: [
          { inst_id: 1, chess_id: 'c1', char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, is_golden: false },
          { inst_id: 2, chess_id: 'c2', char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, is_golden: false },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
    deck_pool: {
      mode_id: 'mode_multi_abyss',
      is_single: false,
      operators,
      equips: [],
    },
  });

  const makePreview = (report: Record<string, unknown>, suggestedOperators: string[] = ['维什戴尔', '仇白', '艾丽妮']) => ({
    open: true,
    locked: false,
    dock: 'center' as const,
    leftMode: 'auto' as const,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    report,
    guide: { round: 8, compTitle: '', paceTip: '', suggestedOperators },
  });

  // 1. Healthy pool (remaining >= 2) -> ZERO chip & bar DOM in both collapsed and expanded HUD
  const healthyReport = makePoolReport('prep', [
    { char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, bonds: [], total_copies: 5, taken_total: 2, remaining: 3, taken_by: { 1: 2 }, in_shop_seats: [] },
    { char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, bonds: [], total_copies: 5, taken_total: 3, remaining: 2, taken_by: { 2: 3 }, in_shop_seats: [] },
  ]);
  const healthyFolded = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: makePreview(healthyReport),
    ribbonV2: true,
    initialExpanded: false,
  }));
  const healthyExpanded = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: makePreview(healthyReport),
    ribbonV2: true,
    initialExpanded: true,
  }));
  assert.doesNotMatch(healthyFolded, /hud-v2-pool-alert-chip|hud-v2-pool-alert-bar|库空|告急/);
  assert.doesNotMatch(healthyExpanded, /hud-v2-pool-alert-chip|hud-v2-pool-alert-bar|库空|告急/);

  // 2. Empty + Scarce in prep -> ribbon chip + expanded bar (capped at 2 detail rows + overflow badge)
  const alertReport = makePoolReport('prep', [
    { char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, bonds: [], total_copies: 5, taken_total: 5, remaining: 0, taken_by: { 1: 2, 2: 3 }, in_shop_seats: [] },
    { char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, bonds: [], total_copies: 5, taken_total: 4, remaining: 1, taken_by: { 3: 4 }, in_shop_seats: [] },
    { char_id: 'char_4009_irene', name: '艾丽妮', tier: 5, bonds: [], total_copies: 8, taken_total: 7, remaining: 1, taken_by: { 2: 7 }, in_shop_seats: [] },
  ]);
  const alertFolded = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: makePreview(alertReport),
    ribbonV2: true,
    initialExpanded: false,
  }));
  assert.match(alertFolded, /data-testid="hud-v2-pool-alert-chip"/);
  assert.match(alertFolded, /✕ 黑键 库空\(0\/5\)/);
  assert.match(alertFolded, /\+2/);
  assert.doesNotMatch(alertFolded, /data-testid="hud-v2-pool-alert-bar"/);
  const locked = makePreview(alertReport);
  const lockedAlert = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: { ...locked, guide: { ...locked.guide, selectedCompId: 'aegir-clemencia-erosion' } },
    ribbonV2: true,
  }));
  assert.match(lockedAlert, /hud-v2-pool-alert-chip/);
  assert.doesNotMatch(lockedAlert, /hud-v2-summary/);

  const alertExpanded = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: makePreview(alertReport),
    ribbonV2: true,
    initialExpanded: true,
  }));
  assert.match(alertExpanded, /data-testid="hud-v2-pool-alert-chip"/);
  assert.match(alertExpanded, /data-testid="hud-v2-pool-alert-bar"/);
  const barStart = alertExpanded.indexOf('data-testid="hud-v2-pool-alert-bar"');
  const barEnd = alertExpanded.indexOf('class="d-hud-v2-subbar"');
  const barSlice = alertExpanded.slice(barStart, barEnd);
  assert.match(barSlice, /黑键 公共池已空 \(0\/5\) · 队友持有 队友甲×3 · 建议停 D/);
  assert.match(barSlice, /维什戴尔 牌池告急 \(余1\/5/);
  assert.doesNotMatch(barSlice, /艾丽妮 牌池告急/);
  assert.match(barSlice, /d-hud-v2-pool-alert-more">\+1</);

  // 3. Entering combat clears both chip and bar immediately
  const combatReport = makePoolReport('combat', [
    { char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, bonds: [], total_copies: 5, taken_total: 5, remaining: 0, taken_by: { 1: 2, 2: 3 }, in_shop_seats: [] },
  ]);
  const combatExpanded = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: makePreview(combatReport),
    ribbonV2: true,
    initialExpanded: true,
  }));
  assert.doesNotMatch(combatExpanded, /hud-v2-pool-alert-chip|hud-v2-pool-alert-bar/);
});

test('HUD 2.0 auto-switches to「漏兜·DPS -> 首领 DPS」on Boss round entry, Boss combat start, and every collapsed->expanded transition in Boss round', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  // 1. Entering R14 prep from R13 normal triggers switchToDps
  const k13 = computeHudV2BossStageKey({ matchId: 42, round: 13, isBossRibbon: false, isBossCombatActive: false });
  const k14Prep = computeHudV2BossStageKey({ matchId: 42, round: 14, isBossRibbon: true, isBossCombatActive: false });
  const tEnterR14 = resolveHudV2BossStageTransition({ prevStageKey: k13, nextStageKey: k14Prep, isBossRibbon: true });
  assert.equal(tEnterR14.switchToDps, true);
  assert.equal(tEnterR14.resetToDefault, false);

  // 2. Staying in R14 prep (e.g. user manually switched to 本回合跟打) does NOT yank tab back on rerender
  const tStayPrep = resolveHudV2BossStageTransition({ prevStageKey: k14Prep, nextStageKey: k14Prep, isBossRibbon: true });
  assert.equal(tStayPrep.switchToDps, false);

  // 3. Starting R14 Boss combat (boss-prep -> boss-combat) auto-switches back to 首领 DPS even if user checked 本回合跟打 during prep
  const k14Combat = computeHudV2BossStageKey({ matchId: 42, round: 14, isBossRibbon: true, isBossCombatActive: true });
  const tStartCombat = resolveHudV2BossStageTransition({ prevStageKey: k14Prep, nextStageKey: k14Combat, isBossRibbon: true });
  assert.equal(tStartCombat.switchToDps, true);

  // 4. Advancing to R15 Boss (prep or combat) also switches to DPS, and new match R1 resets to default
  const k15Prep = computeHudV2BossStageKey({ matchId: 42, round: 15, isBossRibbon: true, isBossCombatActive: false });
  assert.equal(resolveHudV2BossStageTransition({ prevStageKey: k14Combat, nextStageKey: k15Prep, isBossRibbon: true }).switchToDps, true);
  const kNextMatch = computeHudV2BossStageKey({ matchId: 43, round: 1, isBossRibbon: false, isBossCombatActive: false });
  const tReset = resolveHudV2BossStageTransition({ prevStageKey: k15Prep, nextStageKey: kNextMatch, isBossRibbon: false });
  assert.equal(tReset.switchToDps, false);
  assert.equal(tReset.resetToDefault, true);

  // 5. Expanding collapsed HUD during any Boss round ALWAYS auto-switches to DPS (unless explicit preserveTab, e.g. pool-alert chip)
  assert.equal(shouldAutoSwitchDpsOnHudV2Expand({ wasExpanded: false, nextExpanded: true, isBossRibbon: true }), true);
  assert.equal(shouldAutoSwitchDpsOnHudV2Expand({ wasExpanded: false, nextExpanded: true, isBossRibbon: true, preserveTab: true }), false);
  assert.equal(shouldAutoSwitchDpsOnHudV2Expand({ wasExpanded: true, nextExpanded: true, isBossRibbon: true }), false);
  assert.equal(shouldAutoSwitchDpsOnHudV2Expand({ wasExpanded: false, nextExpanded: true, isBossRibbon: false }), false);
  assert.equal(shouldAutoSwitchDpsOnHudV2Expand({ wasExpanded: true, nextExpanded: false, isBossRibbon: true }), false);

  // 6. SSR verification: R15 Boss round expanded without initialRibbonTab lands directly on 漏兜·DPS -> 首领 DPS
  const r15PrepReport = {
    capture: { match: 88, round: 15, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: '乌萨斯的怒火' },
    boss_rounds: [14, 15],
    players: { 1: '测试甲', 2: '测试乙', 3: '测试丙', 4: '测试丁' },
    rounds: { 15: { phase: 'prep', boss_status: 'pending', boss_damage: {} } },
    lineups: { 1: { seat: 1, round: 15, shop_level: 6, deployed: [], bench: [], equips: [], shop_goods: [], squad: [], active_bonds: [] } },
  };
  const r15Html = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: {
      open: true,
      locked: false,
      scale: 'md',
      dock: 'center',
      leftMode: 'auto',
      collapsed: false,
      shortcut: '',
      shortcutAvailable: false,
      status: 'listening' as const,
      guide: { compTitle: '测试阵容', round: 15, paceTip: '', bannedCovenants: [], bannedOperators: [] },
      report: r15PrepReport,
    },
    ribbonV2: true,
    initialExpanded: true,
  }));
  assert.match(r15Html, /aria-selected="true"[^>]*>漏兜·DPS<\/button>/);
  assert.match(r15Html, /aria-selected="true"[^>]*>首领 DPS<\/button>/);
  assert.match(r15Html, /R15·隐藏备战/);
  assert.doesNotMatch(r15Html, /R15·BOSS|hud-v2-boss-ticker/);
});

test('HUD 2.0 prioritizes pool-alert chip when deck alerts concur with 3-waiting-1 and prep reminders without squashing labels', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const concurrentReport = {
    capture: { match: 912, round: 8, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '本机', 2: '队友乙', 3: '队友丙', 4: '队友丁' },
    hp: { 1: 22, 2: 20, 3: 18, 4: 19 },
    player_game_states: { '1': 3, '2': 3, '3': 2, '4': 3 },
    player_conn_states: { '1': 1, '2': 1, '3': 1, '4': 1 },
    prep_reminders: {
      seat: 1,
      round: 8,
      coin: 6,
      free_refresh_cnt: 2,
      skill_id: 'skill_test',
      skill_status: { is_active: true, cost: 2, used_count: 0, limited_count: 1, available_round: 4, unlock_cur: 3, unlock_tar: 3 },
    },
    rounds: { 8: { phase: 'prep' } },
    lineups: {
      1: {
        round: 8,
        shop_level: 6,
        deployed: [
          { inst_id: 1, chess_id: 'c1', char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, is_golden: false },
        ],
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
    deck_pool: {
      mode_id: 'mode_multi_abyss',
      is_single: false,
      operators: [
        { char_id: 'char_1035_wisdel', name: '维什戴尔', tier: 6, bonds: [], total_copies: 5, taken_total: 5, remaining: 0, taken_by: { 2: 5 }, in_shop_seats: [] },
        { char_id: 'char_4046_ebnhlz', name: '黑键', tier: 6, bonds: [], total_copies: 5, taken_total: 4, remaining: 1, taken_by: { 3: 4 }, in_shop_seats: [] },
      ],
      equips: [],
    },
  };
  const html = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: {
      open: true,
      locked: false,
      scale: 'md',
      dock: 'center',
      leftMode: 'auto',
      collapsed: false,
      shortcut: '',
      shortcutAvailable: false,
      status: 'listening',
      guide: { compTitle: '森蚺佩佩超长测试阵容名称', round: 8, paceTip: '', suggestedOperators: ['维什戴尔', '黑键'] },
      report: concurrentReport,
    },
    ribbonV2: true,
    initialExpanded: false,
  }));
  // Under 3-way concurrency, comp-title yields to pool alert chip and secondary badges compact cleanly
  assert.doesNotMatch(html, /data-testid="hud-v2-comp-title"/);
  assert.match(html, /data-testid="hud-v2-pool-alert-chip"/);
  assert.match(html, /✕ 维什戴尔 库空\(0\/5\)/);
  assert.match(html, /data-testid="hud-v2-prep-solo"[^>]*>3\/4·等3号/);
  assert.match(html, /data-testid="hud-v2-prep-reminders-toggle"[^>]*>⚡×2 ▴/);
});

test('HUD v2 guide font size helpers clamp cleanly and persist in storage', () => {
  assert.equal(normalizeHudV2GuideFontPx(null), HUD_V2_GUIDE_FONT_DEFAULT_PX);
  assert.equal(normalizeHudV2GuideFontPx(''), HUD_V2_GUIDE_FONT_DEFAULT_PX);
  assert.equal(normalizeHudV2GuideFontPx('invalid'), HUD_V2_GUIDE_FONT_DEFAULT_PX);
  assert.equal(normalizeHudV2GuideFontPx(7), HUD_V2_GUIDE_FONT_MIN_PX);
  assert.equal(normalizeHudV2GuideFontPx(22), HUD_V2_GUIDE_FONT_MAX_PX);
  assert.equal(normalizeHudV2GuideFontPx('14.4'), 14);
  assert.equal(normalizeHudV2GuideFontPx('14.6'), 15);

  assert.equal(stepHudV2GuideFontPx(12, 1), 13);
  assert.equal(stepHudV2GuideFontPx(20, 1), 20);
  assert.equal(stepHudV2GuideFontPx(10, -1), 10);
  assert.equal(stepHudV2GuideFontPx(12, -2), 10);

  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  assert.equal(readHudV2GuideFontPx(mockStorage), 12);
  assert.equal(writeHudV2GuideFontPx(15, mockStorage), 15);
  assert.equal(mem.get(HUD_V2_GUIDE_FONT_STORAGE_KEY), '15');
  assert.equal(readHudV2GuideFontPx(mockStorage), 15);
  assert.equal(writeHudV2GuideFontPx(99, mockStorage), HUD_V2_GUIDE_FONT_MAX_PX);
  assert.equal(readHudV2GuideFontPx(mockStorage), HUD_V2_GUIDE_FONT_MAX_PX);

  const brokenStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(readHudV2GuideFontPx(brokenStorage), 12);
  assert.equal(writeHudV2GuideFontPx(14, brokenStorage), 14);
});

test('HUD 收起时 R1 按所选归档阵容显示策略家和盟约，不从本阶段、终盘或建议名单回填干员', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const ribbon = (id: string) => {
    const comp = META_COMPS.find(c => c.id === id)!;
    const html = renderToStaticMarkup(createElement(HudStripApp, {
      previewState: {
        open: true, locked: false, scale: 'md', dock: 'center', leftMode: 'auto', collapsed: true,
        shortcut: '', shortcutAvailable: false, status: 'listening', report: null,
        guide: { round: 1, selectedCompId: comp.id, compTitle: comp.title, paceTip: '', suggestedOperators: ['魔王', '锏'] },
      },
      ribbonV2: true, initialExpanded: false, initialRibbonTab: 'round',
    }));
    assert.match(html, /待开局/);
    assert.doesNotMatch(html, /本回合优先拿牌|魔王|>锏<|>幽灵鲨<|>野鬃<|>折桠<|>暴躁铁皮</);
    return html;
  };
  assert.match(ribbon('aegir-clemencia-erosion'), /策略家：Pith（优等生）\n阿戈尔\n调和\n灵巧优先/);
  assert.match(ribbon('ursus-gravel-machine'), /策略家：森蚺 \(Eunectes\)\n3卡西米尔\n3乌萨斯/);
  assert.match(ribbon('fuzou-tier1-leithanien'), /策略家：复奏 \(二重奏\)\n3莱塔尼亚\n精准/);
  const core = ribbon('sargon-pozy-pepe-swift');
  assert.match(core, /class="d-hud-v2-covenant is-core" aria-hidden="false"><span>迅捷<\/span>/);
  assert.doesNotMatch(core, /<small>核心<\/small>/);
});

test('HudStripApp v2 renders Plan-B guide font stepper and locked inner-scroll layout for global & round tabs', async () => {
  const { default: HudStripApp } = await import('./HudStripApp');
  const lockedGuidePreview = {
    open: true,
    locked: false,
    scale: 'md' as const,
    dock: 'center' as const,
    leftMode: 'auto' as const,
    collapsed: false,
    shortcut: '',
    shortcutAvailable: false,
    status: 'listening' as const,
    guide: {
      round: 7,
      selectedCompId: 'aegir-clemencia-erosion',
      compTitle: '阿戈尔 · Pith 稳场',
      paceTip: '',
      suggestedOperators: [],
    },
    report: null,
  };

  const globalHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: lockedGuidePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'global',
  }));
  assert.match(globalHtml, /--hud2-guide-fs:12px/);
  assert.match(globalHtml, /--hud2-guide-op-fs:11px/);
  assert.match(globalHtml, /--hud2-guide-op-name-fs:11\.5px/);
  assert.match(globalHtml, /class="d-hud-v2-body is-guide-locked"/);
  assert.match(globalHtml, /data-testid="hud-v2-global-font"/);
  assert.match(globalHtml, /data-testid="hud-v2-global-font-val"[^>]*>12px<\/button>/);
  assert.match(globalHtml, /data-testid="hud-v2-global-notes-scroll"/);

  const roundHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: lockedGuidePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'round',
  }));
  assert.match(roundHtml, /class="d-hud-v2-body is-guide-locked"/);
  assert.match(roundHtml, /data-testid="hud-v2-round-font"/);
  assert.match(roundHtml, /data-testid="hud-v2-directive-scroll"/);

  const telemHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: lockedGuidePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'telem',
  }));
  assert.doesNotMatch(telemHtml, /class="d-hud-v2-body is-guide-locked"/);

  const equipHtml = renderToStaticMarkup(createElement(HudStripApp, {
    previewState: lockedGuidePreview,
    ribbonV2: true,
    initialExpanded: true,
    initialRibbonTab: 'equip',
  }));
  assert.match(equipHtml, /class="d-hud-v2-body is-guide-locked"/);
  assert.match(equipHtml, /data-testid="hud-v2-equip-notes"/);
  assert.match(equipHtml, /data-testid="hud-v2-equip-font"/);
  assert.match(equipHtml, /data-testid="hud-v2-equip-notes-scroll"/);
  assert.match(globalHtml, /class="d-hud-v2-hl-(?:danger|quote|timing|action)"/);
});

test('tokenizeHudTacticalText highlights redline prohibitions, quoted terms, round/tier timings, and key actions losslessly', () => {
  const sampleA = 'R1 抓野鬃、摆渡人等一阶守线干员；固定 R2 升二本全力搜砾并同步留对子碰瑕光，找齐两人立刻准备上三本，严禁对砾使用大嘴莫布技能。';
  const segsA = tokenizeHudTacticalText(sampleA);
  assert.equal(segsA.map((s) => s.text).join(''), sampleA);
  assert.ok(segsA.some((s) => s.tone === 'timing' && s.text === 'R1'));
  assert.ok(segsA.some((s) => s.tone === 'timing' && s.text === '固定 R2 升二本'));
  assert.ok(segsA.some((s) => s.tone === 'action' && s.text === '全力搜'));
  assert.ok(segsA.some((s) => s.tone === 'action' && s.text === '留对子'));
  assert.ok(segsA.some((s) => s.tone === 'timing' && s.text === '准备上三本'));
  assert.ok(segsA.some((s) => s.tone === 'danger' && s.text === '严禁对砾使用大嘴莫布技能'));

  const sampleB = '商店见「卡西米尔竞技旗」必买入，配合「不屈弹射器」叠不屈。严禁在休整期最后 2 秒压哨三合一携带变形同构体的核心，防止跨战斗吞装；刚需「6 卡西米尔 + 4 不屈」与「玛恩纳」（3 技能）绝对主输出。';
  const segsB = tokenizeHudTacticalText(sampleB);
  assert.equal(segsB.map((s) => s.text).join(''), sampleB);
  assert.ok(segsB.some((s) => s.tone === 'quote' && s.text === '「卡西米尔竞技旗」'));
  assert.ok(segsB.some((s) => s.tone === 'action' && s.text === '必买入'));
  assert.ok(segsB.some((s) => s.tone === 'danger' && s.text === '严禁在休整期最后 2 秒压哨三合一携带变形同构体的核心'));
  assert.ok(segsB.some((s) => s.tone === 'danger' && s.text === '防止跨战斗吞装'));
  assert.ok(segsB.some((s) => s.tone === 'action' && s.text === '刚需'));
  assert.ok(segsB.some((s) => s.tone === 'quote' && s.text === '「6 卡西米尔 + 4 不屈」'));
  assert.ok(segsB.some((s) => s.tone === 'quote' && s.text === '「玛恩纳」'));
  assert.ok(segsB.some((s) => s.tone === 'timing' && s.text === '3 技能'));
  assert.ok(segsB.some((s) => s.tone === 'action' && s.text === '绝对主输出'));

  const sampleC = '【禁忌】低本严禁把大嘴莫布技能套给「砾」——最迟 R5 强制上三本，务必在 R8 前落地精锐化玛恩纳。';
  const segsC = tokenizeHudTacticalText(sampleC);
  assert.equal(segsC.map((s) => s.text).join(''), sampleC);
  assert.ok(segsC.some((s) => s.tone === 'danger' && s.text === '【禁忌】低本严禁把大嘴莫布技能套给「砾」'));
  assert.ok(segsC.some((s) => s.tone === 'timing' && s.text === '最迟 R5 强制上三本'));
  assert.ok(segsC.some((s) => s.tone === 'action' && s.text === '务必'));
  assert.ok(segsC.some((s) => s.tone === 'action' && s.text === '精锐化'));

  assert.deepEqual(tokenizeHudTacticalText(''), []);
});

test('stripStrategistOverlaySuffix removes skill suffix while preserving clean base names in left companion overlay', async () => {
  const { GameOverlayApp } = await import('./GameOverlayApp');
  assert.equal(stripStrategistOverlaySuffix('苏苏洛·强制休整'), '苏苏洛');
  assert.equal(stripStrategistOverlaySuffix('复奏·二重奏'), '复奏');
  assert.equal(stripStrategistOverlaySuffix('贾维·团伙行动'), '贾维');
  assert.equal(stripStrategistOverlaySuffix('伊奥莱塔·罗素·统御号令'), '伊奥莱塔·罗素');
  assert.equal(stripStrategistOverlaySuffix('“变形者集群”·变形同构'), '变形者集群');
  assert.equal(stripStrategistOverlaySuffix('Mechanist·精巧设计'), 'Mech');
  assert.equal(stripStrategistOverlaySuffix('盟约·辅助干员'), 'Pith');
  assert.equal(stripStrategistOverlaySuffix('Pith·优等生'), 'Pith');
  assert.equal(stripStrategistOverlaySuffix(''), '');

  const html = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: {
      visible: true,
      mode: 'bonds',
      view: 'bonds',
      style: 'minimal',
      themeId: 'closure',
      sortMode: 'seat',
      round: 8,
      rows: [
        {
          seat: 1,
          label: '1席',
          isSelf: false,
          color: '#22d3ee',
          ko: false,
          hp: 24,
          shopLevel: 4,
          strategist: '苏苏洛·强制休整',
          deployedCount: 6,
          benchCount: 2,
          goldenCount: 2,
          bonds: [],
          intentBonds: [],
          leaked: 0,
          assisted: 0,
          covered: 0,
          escaped: 0,
          damage: 0,
          dps: null,
          damageText: '0',
          sharePct: 0,
        },
        {
          seat: 2,
          label: '2席',
          isSelf: true,
          color: '#ffe600',
          ko: false,
          hp: 21,
          shopLevel: 4,
          strategist: '伊奥莱塔·罗素·统御号令',
          deployedCount: 7,
          benchCount: 1,
          goldenCount: 3,
          bonds: [],
          intentBonds: [],
          leaked: 0,
          assisted: 0,
          covered: 0,
          escaped: 0,
          damage: 0,
          dps: null,
          damageText: '0',
          sharePct: 0,
        },
      ],
    },
    initialShopUiVisible: false,
  }));
  assert.match(html, />苏苏洛</);
  assert.match(html, />伊奥莱塔·罗素</);
  assert.doesNotMatch(html, />[^<]*(?:强制休整|统御号令)[^<]*</);
});

test('2-player duo and 3-player trio private rooms filter unfilled phantom seats, vertically center left companion frames, and hide cleanly when companionUiVisible=false', async () => {
  const { computeCompanionSlotGeometry } = await import('./shopOverlayGeometry');
  const { default: GameOverlayApp } = await import('./GameOverlayApp');

  // 1. 2-player (duo) private room with legacy zero-leak placeholders on empty seats 3 & 4
  const duoReport = readBattleReport({
    capture: { match: 9801, round: 9, self: 2, phase: 'prep' },
    live_phase: 'prep',
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '缪尔赛思博士', 2: '复奏博士' },
    hp: { 1: 25, 2: 8 },
    shop_levels: { 1: 5, 2: 5 },
    player_conn_states: { 1: 1, 2: 1 },
    player_game_states: { 1: 2, 2: 3 },
    rounds: {
      9: { phase: 'prep', leaks: { 1: 14, 2: 15, 3: 0, 4: 0 }, assists: { 1: 1, 2: 11 } },
    },
  });
  assert.deepEqual(resolvePopulatedMultiSeats(duoReport), [1, 2], 'duo room ignores zero-leak empty seats 3 & 4');
  const duoComp = buildHudCompanionOverlayData({ parsed: duoReport, mode: 'auto', style: 'minimal' });
  assert.equal(duoComp.visible, true);
  assert.deepEqual(duoComp.rows.map(r => r.seat), [1, 2]);
  assert.equal(duoComp.rows.length, 2);

  // 2. 3-player (trio) private room including a KO teammate (must retain KO teammate!)
  const trioReport = readBattleReport({
    capture: { match: 9802, round: 11, self: 1, phase: 'prep' },
    live_phase: 'prep',
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '甲', 2: '乙', 3: '丙' },
    hp: { 1: 20, 2: 0, 3: 14 },
    eliminated: { 2: 10 },
    shop_levels: { 1: 5, 2: 4, 3: 5 },
    rounds: { 11: { phase: 'prep' } },
  });
  assert.deepEqual(resolvePopulatedMultiSeats(trioReport), [1, 2, 3], 'trio room retains KO teammate and excludes empty seat 4');
  const trioComp = buildHudCompanionOverlayData({ parsed: trioReport, mode: 'auto', style: 'minimal' });
  assert.deepEqual(trioComp.rows.map(r => r.seat), [1, 2, 3]);
  assert.equal(trioComp.rows[1].ko, true);

  // 3. Non-contiguous 2-player room (host seat 1 + friend seat 3)
  const nonContigDuo = readBattleReport({
    capture: { match: 9803, round: 5, self: 1, phase: 'prep' },
    battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: '房主', 3: '好友' },
    hp: { 1: 24, 3: 22 },
    rounds: { 5: { phase: 'prep' } },
  });
  assert.deepEqual(resolvePopulatedMultiSeats(nonContigDuo), [1, 3]);

  // 4. Vertical centering geometry for 2P / 3P / 4P at 100% & 90% uiScale
  const f4s0 = computeCompanionSlotGeometry(0, 1920, 1080, 100, 4);
  const f4s1 = computeCompanionSlotGeometry(1, 1920, 1080, 100, 4);
  const f4s2 = computeCompanionSlotGeometry(2, 1920, 1080, 100, 4);
  const f4s3 = computeCompanionSlotGeometry(3, 1920, 1080, 100, 4);
  const center4 = (f4s0.avatar.y + f4s3.avatar.y + f4s0.avatar.height) / 2;

  const f2s0 = computeCompanionSlotGeometry(0, 1920, 1080, 100, 2);
  const f2s1 = computeCompanionSlotGeometry(1, 1920, 1080, 100, 2);
  const center2 = (f2s0.avatar.y + f2s1.avatar.y + f2s0.avatar.height) / 2;
  assert.equal(f2s0.avatar.y, f4s1.avatar.y, 'duo slot 0 aligns with 4-player slot 1');
  assert.equal(f2s1.avatar.y, f4s2.avatar.y, 'duo slot 1 aligns with 4-player slot 2');
  assert.ok(Math.abs(center2 - center4) <= 0.2, 'duo column shares exact vertical midpoint with 4-player column');

  const f3s0 = computeCompanionSlotGeometry(0, 1920, 1080, 100, 3);
  const f3s1 = computeCompanionSlotGeometry(1, 1920, 1080, 100, 3);
  const f3s2 = computeCompanionSlotGeometry(2, 1920, 1080, 100, 3);
  const center3 = (f3s0.avatar.y + f3s2.avatar.y + f3s0.avatar.height) / 2;
  assert.ok(Math.abs(center3 - center4) <= 0.2, 'trio column shares exact vertical midpoint with 4-player column');
  assert.ok(f3s0.avatar.y > f4s0.avatar.y && f3s0.avatar.y < f4s1.avatar.y, 'trio slot 0 sits halfway between 4P slots 0 and 1');
  assert.ok(Math.abs((f3s1.avatar.y - f3s0.avatar.y) - 126.8) <= 0.2);

  // At 90% uiScale, duo column scales around MiddleLeft y=540 (matching real 2P 90% UI screenshot ~356 / 470)
  const f2s0_90 = computeCompanionSlotGeometry(0, 1920, 1080, 90, 2);
  const f2s1_90 = computeCompanionSlotGeometry(1, 1920, 1080, 90, 2);
  assert.ok(Math.abs(f2s0_90.avatar.y - 353.1) <= 1.0, `duo 90% slot 0 aligns near 353px (got ${f2s0_90.avatar.y})`);
  assert.ok(Math.abs(f2s1_90.avatar.y - 467.2) <= 1.0, `duo 90% slot 1 aligns near 467px (got ${f2s1_90.avatar.y})`);

  // 5. GameOverlayApp renders ONLY 2 centered slots for duo and auto-hides when companionUiVisible=false
  const duoHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: duoComp,
    initialShopUiVisible: false,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.match(duoHtml, /data-testid="overlay-avatar-frame-1"/);
  assert.match(duoHtml, /data-testid="overlay-avatar-frame-2"/);
  assert.doesNotMatch(duoHtml, /data-testid="overlay-avatar-frame-3"/);
  assert.doesNotMatch(duoHtml, /data-testid="overlay-avatar-frame-4"/);
  assert.match(duoHtml, /top:332\.3px/, 'duo avatar 0 rendered at centered slot 1 top');
  assert.match(duoHtml, /top:459\.1px/, 'duo avatar 1 rendered at centered slot 2 top');

  const hiddenDetailHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: duoComp,
    initialShopUiVisible: false,
    initialCompanionUiVisible: false,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.doesNotMatch(hiddenDetailHtml, /data-testid="overlay-left-companions"/, 'operator detail auto-hide removes left companions');

  const calOverrideHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: duoComp,
    initialShopUiVisible: false,
    initialCompanionUiVisible: false,
    demoMode: true,
    initialCalibrationPreview: true,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.match(calOverrideHtml, /data-testid="overlay-left-companions"/, 'calibration preview overrides companionUiVisible auto-hide');

  for (const livePhase of ['prep', 'assist', 'battle_wait', 'boss_wait']) {
    const active = buildHudCompanionOverlayData({
      parsed: { ...duoReport, livePhase },
      mode: 'auto', style: 'minimal', themeId: 'closure',
      calibration: { offsetX: 0, offsetY: 0, scale: 100 }, lockVisible: false,
    });
    assert.equal(active.visible, true, `${livePhase} keeps protocol companion enabled`);
  }
  // 6. Match-end settlement (livePhase='end'/'idle'/'lobby' or latest round phase='end') immediately hides PC left companion
  const endedByLivePhase = buildHudCompanionOverlayData({
    parsed: { ...duoReport, livePhase: 'end' },
    mode: 'auto',
    style: 'minimal',
  });
  assert.equal(endedByLivePhase.visible, false, 'livePhase=end must auto-hide PC left companion on settlement screen');
  assert.equal(endedByLivePhase.view, 'off');

  const endedByRoundPhase = buildHudCompanionOverlayData({
    parsed: {
      ...duoReport,
      current: 14,
      livePhase: 'boss',
      rounds: duoReport.rounds.map((r, i) => (i === duoReport.rounds.length - 1 ? { ...r, number: 14, phase: 'end' } : r)),
    },
    mode: 'dps',
    style: 'minimal',
  });
  assert.equal(endedByRoundPhase.visible, false, 'terminal round phase=end must auto-hide PC left companion even in manual dps lock');

  const idlePhase = buildHudCompanionOverlayData({
    parsed: { ...duoReport, livePhase: 'idle' },
    mode: 'auto',
  });
  assert.equal(idlePhase.visible, false, 'livePhase=idle must keep PC left companion hidden');

  const allEliminated = buildHudCompanionOverlayData({
    parsed: {
      ...duoReport,
      livePhase: 'self',
      hp: { 1: 0, 2: 0 },
      eliminated: { 1: 5, 2: 5 },
    },
    mode: 'auto',
    style: 'minimal',
  });
  assert.equal(allEliminated.visible, false, 'all populated seats eliminated (模拟中断) must auto-hide PC left companion');
});

test('computeCompanionSlotGeometry centers 16:10 vertically, insets 21:9 ultrawide horizontally, and applies lockstep custom calibration', async () => {
  const {
    computeCompanionSlotGeometry,
    resolveUltraWideHorizontalInset,
    normalizeCompanionCalibration,
  } = await import('./shopOverlayGeometry');
  const { default: GameOverlayApp } = await import('./GameOverlayApp');

  // 1. 16:10 (2560x1600 & 1920x1200): vertically centered around safeH / 2 instead of 540 * baseScale (+80px / +60px fix)
  assert.equal(resolveUltraWideHorizontalInset(2560, 1600), 0);
  const g1610_0 = computeCompanionSlotGeometry(0, 2560, 1600, 100, 4);
  const g1610_3 = computeCompanionSlotGeometry(3, 2560, 1600, 100, 4);
  const mid1610 = (g1610_0.avatar.y + g1610_3.avatar.y + g1610_3.avatar.height) / 2;
  const g169_0 = computeCompanionSlotGeometry(0, 2560, 1440, 100, 4);
  const g169_3 = computeCompanionSlotGeometry(3, 2560, 1440, 100, 4);
  const mid169 = (g169_0.avatar.y + g169_3.avatar.y + g169_3.avatar.height) / 2;
  assert.ok(Math.abs((mid1610 - mid169) - 80) <= 0.5, `2560x1600 midpoint must shift +80px down relative to 2560x1440 (got ${mid1610 - mid169})`);
  assert.equal(g1610_0.avatar.x, g169_0.avatar.x, '16:10 preserves identical horizontal x');
  assert.equal(g1610_0.avatar.width, g169_0.avatar.width, '16:10 preserves identical avatar width');

  const g1200_0 = computeCompanionSlotGeometry(0, 1920, 1200, 100, 2);
  const g1080_0 = computeCompanionSlotGeometry(0, 1920, 1080, 100, 2);
  assert.ok(Math.abs((g1200_0.avatar.y - g1080_0.avatar.y) - 60) <= 0.5, '1920x1200 duo shifts +60px down to stay centered');

  // 2. 21:9 ultrawide (3440x1440 & 2560x1080): applies horizontal safe-area inset matching Arknights PC 2.01:1 HUD
  const inset3440 = resolveUltraWideHorizontalInset(3440, 1440);
  assert.equal(inset3440, 273);
  const gUw = computeCompanionSlotGeometry(0, 3440, 1440, 100, 4);
  assert.ok(Math.abs((gUw.avatar.x - g169_0.avatar.x) - inset3440) <= 0.5, '3440x1440 shifts avatar.x by ultrawide inset');
  assert.ok(Math.abs((gUw.strip.x - gUw.avatar.x) - (g169_0.strip.x - g169_0.avatar.x)) <= 0.2, 'strip stays locked to avatar on ultrawide');

  // Maximized 16:9 windowed (2560x1404, aspect 1.823): zero ultrawide inset!
  assert.equal(resolveUltraWideHorizontalInset(2560, 1404), 0);

  // 3. Custom calibration offsets & scale move avatar + strip in 1:1 lockstep and clamp cleanly (±120)
  const clamped = normalizeCompanionCalibration({ offsetX: -150, offsetY: 135, scale: 130 });
  assert.deepEqual(clamped, { offsetX: -120, offsetY: 120, scale: 115 });
  const gCal = computeCompanionSlotGeometry(0, 1920, 1080, 100, 2, { offsetX: -20, offsetY: 12, scale: 95 });
  const gBase = computeCompanionSlotGeometry(0, 1920, 1080, 100, 2);
  assert.ok(gCal.avatar.x < gBase.avatar.x && gCal.avatar.x >= 0);
  assert.ok(Math.abs(gCal.avatar.width - Math.round(109.2 * 0.95 * 10) / 10) <= 0.2);
  assert.equal(gCal.strip.y, gCal.avatar.y, 'calibrated strip y matches avatar y');
  assert.ok(
    Math.abs((gCal.strip.x - (gCal.avatar.x + gCal.avatar.width)) - 8.5 * 0.95) <= 0.3,
    'calibrated strip gap scales cleanly with avatar',
  );

  // 4. Calibration preview renders 4 left-companion wireframes out of match & displays custom offset badge
  const calHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialPayload: {
      matchKey: 'none',
      active: false,
      shopMarkers: [],
      upgradeTargetLevel: null,
      totalSlots: 6,
      uiScale: 100,
      companionCalibration: { offsetX: -24, offsetY: 6, scale: 96 },
    },
    initialCompanions: null,
    demoMode: true, initialCalibrationPreview: true,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.match(calHtml, /data-testid="overlay-cal-comp-0"/);
  assert.match(calHtml, /data-testid="overlay-cal-comp-3"/);
  assert.match(calHtml, /左框 X-24 Y\+6 96%/);

  // 5. Negative offsetX relaxation for 1080p maximized windowed v3.2.5 trim + anti-flicker lockVisible mode
  const gNeg = computeCompanionSlotGeometry(0, 1794, 1009, 100, 4, { offsetX: -46, offsetY: 0, scale: 95 });
  assert.ok(gNeg.avatar.x < 0, `expected negative avatar.x when compensating +63px window trim, got ${gNeg.avatar.x}`);
  assert.ok(gNeg.strip.x > 0, `strip must remain inside visible viewport, got ${gNeg.strip.x}`);

  const lockedComp = {
    visible: true,
    view: 'bonds' as const,
    mode: 'auto' as const,
    style: 'minimal' as const,
    themeId: 'closure' as const,
    sortMode: 'seat' as const,
    round: 6,
    lockVisible: true,
    rows: [
      {
        seat: 1, label: '我方', isSelf: true, hp: 20, ko: false, shopLevel: 4,
        bonds: [{ name: '炎', shortName: '炎', count: 3, slug: 'yan', clash: false }],
        leaked: 0, assisted: 1, covered: 0, escaped: 0,
        damage: 0, damageText: '0', sharePct: 0, dps: null, color: '#FFD83D',
      },
    ],
  };
  const lockHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: lockedComp,
    initialCompanionUiVisible: false,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.match(lockHtml, /data-testid="overlay-left-companions"/, 'lockVisible=true ignores transient companionUiVisible=false');
  const lockEndHtml = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: { ...lockedComp, visible: false, view: 'off' as const, rows: [] },
    initialCompanionUiVisible: false,
    initialViewport: { width: 1920, height: 1080 },
  }));
  assert.doesNotMatch(lockEndHtml, /data-testid="overlay-left-companions"/, 'lockVisible=true still hides cleanly at match end');
});

test('四席战斗：已激活用总层，三项同显；换席和临时层变化同步到左框、漏兜和首领视图', async () => {
  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const { formatCovenantChipLabel } = await import('./covenantBonds');
  for (const temp of [0, 2]) {
    const lineups = Object.fromEntries([6, 10, 7, 8].map((base, i) => [i + 1, {
      round: 4, shop_level: i < 2 ? 3 : 2, active_bonds: [
        { bond_id: 'skillfulShip', count: i === 3 ? 3 : 2, active: true, base_stacks: base, temp_stacks: temp, stacks: base + temp },
        ...(i === 2 ? [
          { bond_id: 'preciShip', count: 2, active: true, stacks: 10 },
          { bond_id: 'steadShip', count: 2, active: true, stacks: 2 },
        ] : []),
      ],
    }]));
    const parsed = readBattleReport({
      capture: { round: 4, self: 3, phase: 'combat' }, live_phase: 'combat', battle_config: { mode_id: 'mode_multi_hard' },
      players: { 1: 'P1', 2: 'P2', 3: 'P3', 4: 'P4' }, rounds: { 4: { phase: 'combat' } },
      hp: { 1: 24, 2: 25, 3: 27, 4: 23 }, lineups,
    });
    const next = readBattleReport({ capture: { round: 5, self: 3 }, players: { 1: 'P1', 3: 'P3' }, rounds: { 5: { phase: 'prep' } }, lineups });
    assert.equal(next.lineups[3].activeBonds?.[0].stacks, 7);
    assert.equal(next.lineups[3].activeBonds?.[0].tempStacks, 0);
    const nextHud = buildHudCompanionOverlayData({ parsed: next, mode: 'bonds', sortMode: 'hp_ko_sink' });
    assert.ok(nextHud.rows.find(row => row.seat === 3)?.bondsPending);
    assert.match(renderToStaticMarkup(createElement(GameOverlayApp, { initialCompanions: nextHud })), /待同步/);
    const leak = buildHudLeakData({ parsed, selfSeat: 3, soloMode: false, leakCumulative: true, leakSelectedRound: 4 });
    for (const mode of ['auto', 'bonds', 'dps'] as const) {
      const hud = buildHudCompanionOverlayData({ parsed, mode, sortMode: 'hp_ko_sink' });
      assert.equal(hud.view, mode === 'auto' ? 'leak' : mode);
      assert.deepEqual(hud.rows[0].bonds.map(b => [b.name, b.count, b.opCount]), [
        ['精准', 10, 2], ['灵巧', 7 + temp, 2], ['坚守', 2, 2],
      ]);
      const html = renderToStaticMarkup(createElement(GameOverlayApp, { initialCompanions: hud }));
      for (const seat of [1, 2, 3, 4]) {
        const card = leak.cards.find(c => c.seat === seat)!;
        const left = html.split('data-testid="overlay-comp-row-' + seat + '"')[1].split('data-testid="overlay-avatar-frame-')[0];
        assert.ok(left.includes('灵巧' + ([6, 10, 7, 8][seat - 1] + temp) + '层'));
        for (const b of card.bonds.shown) assert.ok(left.includes(formatCovenantChipLabel(b, 'compact')));
        if (seat === 3) assert.match(left, /精准10层[\s\S]*灵巧[79]层[\s\S]*坚守2层/);
      }
      assert.doesNotMatch(html, /待同步|精准2|灵巧[23]</);
    }
  }
});

test('左栏只用当席有效人数：层数、库存、同名更正、清空与切席不能拼成 2/3', async () => {
  const { default: GameOverlayApp } = await import('./GameOverlayApp');
  const { computeSeatCovenantIntentions } = await import('./covenantBonds');
  const lineup = {
    round: 2, shop_level: 2,
    squad: [1, 2].map(n => ({ char_id: 'char_' + n, bonds: ['siracusaShip', 'investShip'] })),
    deployed: [{ char_id: 'char_1', equip_ids: [] }],
    bench: [{ char_id: 'char_2' }, { char_id: 'char_1' }],
    equips: [{ inst_id: 88, give_bond_id: 'investShip', name: '转职' }],
  };
  const parsed = readBattleReport({
    capture: { round: 2, self: 2, phase: 'prep' }, live_phase: 'prep', battle_config: { mode_id: 'mode_multi_hard' },
    players: { 1: 'P1', 2: 'P2' }, rounds: { 2: { phase: 'prep' } }, hp: { 1: 27, 2: 20 },
    lineups: {
      1: { ...lineup, active_bonds: [
        { bond_id: 'siracusaShip', count: 3, active: true, stacks: 99 },
        { bond_id: 'siracusaShip', count: 1, base_stacks: 4, temp_stacks: 2, active: false },
        { bond_id: 'investShip', op_count: 1, count: 4, stacks: 4, active: false },
        { bond_id: 'yanShip', count: 0, stacks: 99 },
        { bond_id: 'egirShip', count: 3, active: false },
        { bond_id: 'preciShip', stacks: 8, active: false },
      ] },
      2: { ...lineup, activeBonds: [{ bondId: 'investShip', opCount: 2, active: false }] },
    },
  });
  const hud = buildHudCompanionOverlayData({ parsed, mode: 'auto', sortMode: 'hp_ko_sink' });
  assert.equal(hud.visible, true);
  assert.deepEqual(hud.rows[0].bonds, []);
  assert.deepEqual(hud.rows[0].intentBonds?.map(b => [b.name, b.count, b.threshold, b.stacks]), [
    ['叙拉古', 1, 3, 6], ['投资人', 1, 3, 4],
  ]);
  assert.equal(hud.rows[1].intentBonds?.[0].count, 2);
  const html = renderToStaticMarkup(createElement(GameOverlayApp, { initialCompanions: hud, initialShopUiVisible: false }));
  assert.match(html, /叙拉1\/3/);
  assert.match(html, /投资1\/3/);
  assert.doesNotMatch(html, /叙拉2\/3/);
  const preview = renderToStaticMarkup(createElement(GameOverlayApp, {
    initialCompanions: hud, demoMode: true, initialCalibrationPreview: true,
    initialPayload: { matchKey: 'preview', active: false, totalSlots: 4, shopMarkers: [], uiScale: 100, upgradeTargetLevel: null },
  }));
  assert.equal((preview.match(/data-testid="overlay-cal-comp-/g) ?? []).length, 2);
  assert.equal((preview.match(/卡槽 [1-6]/g) ?? []).length, 4);
  assert.match(preview, /--go-comp-accent:var\(--go-track-accent\)/);
  assert.match(preview, /--go-cal-accent:var\(--go-key-accent\)/);
  const pending = buildHudCompanionOverlayData({ parsed, mode: 'leak' });
  const pendingHtml = renderToStaticMarkup(createElement(GameOverlayApp, { initialCompanions: pending }));
  assert.match(pendingHtml, /待结算/);
  assert.doesNotMatch(pendingHtml, /零漏稳守/);
  parsed.rounds[0].selfLeaks = 0;
  const settled = buildHudCompanionOverlayData({ parsed, mode: 'leak' });
  const settledHtml = renderToStaticMarkup(createElement(GameOverlayApp, { initialCompanions: settled }));
  assert.equal((settledHtml.match(/零漏稳守/g) ?? []).length, 1);
  assert.equal((settledHtml.match(/待结算/g) ?? []).length, 1);
  parsed.lineups[1].activeBonds = [];
  assert.deepEqual(computeSeatCovenantIntentions(parsed.lineups[1]), []);
  delete parsed.lineups[1].activeBonds;
  const fallback = computeSeatCovenantIntentions(parsed.lineups[1]);
  assert.equal(fallback.find(b => b.name === '投资人')?.count, 2, '整备区仅允许可生效的盟约，且同名干员去重');
  assert.equal(fallback.find(b => b.name === '叙拉古')?.count, 1, '整备区与未穿戴转职不额外加人');
  parsed.hp[1] = 0;
  const switched = buildHudCompanionOverlayData({ parsed, mode: 'auto', sortMode: 'hp_ko_sink' });
  assert.deepEqual(switched.rows.map(r => [r.seat, r.intentBonds?.length]), [[2, 1], [1, 0]]);
});
