// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import { buildSync } from 'esbuild';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { META_COMPS } from '../data/strongholdData';
import { COVENANT_NAMES } from './covenantScan';
import type { MobileCaptureState } from './MobileCapturePanel';
import { mobileMatchState } from './mobileCaptureMatch';
import { rankCompsByBanState } from '../utils/tacticalLogic';
import { listenForOverlayInput } from './MobileLanPanel';
import {
  calibrationFrame, DEFAULT_ANDROID_OVERLAY_CALIBRATION, mergeHudReceipt, parseHudPrefsJson, resetCalibrationPatch,
  sendCalibrationPatch, type AndroidCalibrationPatch,
} from './androidHudPrefs';
import { isOverlayRuntime, readBestNativeLiveRound, resetRoundSync, takeScannedRound, type RoundSyncProgress } from './RoundSync';
import { consumeHomeAction, homeBridge } from './homeAction';
import { listenForDrawerWake } from './useAndroidHudPrefs';
import { CollapsedFrameControls } from './CollapsedFrameControls';
import { emptySession, MOBILE_SESSION_KEY, mobileReducer, nextOwnershipState, restoreFavorites, restoreSession, toggleFavoriteId } from './mobileSession';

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

test('安卓顶栏与桌面共用工坊摘要，旧桥可选，清空和禁选变更同步', async () => {
  const { ribbonSummaryPayload, syncRibbonSummary } = await import('./MobileApp');
  const { createDefaultWorkshopLineup, workshopLineupToMetaCompGuide } = await import('../desktop/lineupWorkshopModel');
  const { buildRibbonSummary } = await import('../desktop/compGuideTacticalBrief');
  const comp = workshopLineupToMetaCompGuide({
    ...createDefaultWorkshopLineup(), title: '铃兰战术阵容', strategist: '铃兰 · 御守之力',
    alliances: [
      { name: '精准', count: 3, required: false }, { name: '迅捷', count: 2, required: true },
      { name: '乌萨斯', count: 3, required: false }, { name: '叙拉古', count: 6, required: true },
      { name: '聚合', count: 2, required: false },
    ],
  });
  const payloads: string[] = [];
  const bridge = { setRibbonSummary: (json: string) => payloads.push(json) };
  syncRibbonSummary(bridge, ribbonSummaryPayload(comp, ['迅捷']));
  syncRibbonSummary(bridge, ribbonSummaryPayload(comp, []));
  syncRibbonSummary(bridge, ribbonSummaryPayload(undefined, []));
  assert.deepEqual(JSON.parse(payloads[0]), JSON.parse(readFileSync('android/tests/ribbon-summary.json', 'utf8')));
  assert.deepEqual(JSON.parse(payloads[1]), buildRibbonSummary(comp, []));
  assert.equal(payloads[2], 'null');
  syncRibbonSummary({ updateStripV2: () => {} }, payloads[0]);
  syncRibbonSummary(undefined, payloads[0]);
});

test('选 Ban 后推荐排除被禁主阵营，清空恢复全部方案', () => {
  let session = mobileReducer(emptySession(), { type: 'ban', group: 'bannedCovenants', name: '乌萨斯' });
  const ranked = rankCompsByBanState(META_COMPS, session.bans);
  assert.equal(ranked.find(item => item.comp.id === 'ursus-arcane-talulah')?.status, 'blocked');
  session = mobileReducer(session, { type: 'clearBans' });
  assert.equal(META_COMPS.length, rankCompsByBanState(META_COMPS, session.bans).filter(item => item.status !== 'blocked').length);
});

test('返回换方案保留 Ban 和各阵容回合，恢复后继续原回合', () => {
  const a = META_COMPS[0].id, b = META_COMPS[1].id;
  let session = mobileReducer(emptySession(), { type: 'ban', group: 'bannedOperators', name: '塔露拉' });
  session = mobileReducer(session, { type: 'choose', id: a });
  session = mobileReducer(session, { type: 'round', round: 7 });
  session = mobileReducer(session, { type: 'step', step: 'plans' });
  session = mobileReducer(session, { type: 'choose', id: b });
  session = mobileReducer(session, { type: 'round', round: 3 });
  session = mobileReducer(restoreSession(JSON.stringify(session)), { type: 'choose', id: a });
  assert.equal(7, session.rounds[a]);
  assert.equal(3, session.rounds[b]);
  assert.deepEqual(['塔露拉'], session.bans.bannedOperators);
  assert.equal('guide', session.step);
});

test('损坏或旧进度不会进入无阵容页面，回合范围限制 R1–R15', () => {
  assert.deepEqual(emptySession(), restoreSession('{invalid'));
  const restored = restoreSession(JSON.stringify({ step: 'guide', compId: 'removed', bans: { bannedCovenants: ['炎', '炎', 'unknown'] }, rounds: { [META_COMPS[0].id]: 99 } }));
  assert.equal('plans', restored.step);
  assert.deepEqual(['炎'], restored.bans.bannedCovenants);
  assert.equal(15, restored.rounds[META_COMPS[0].id]);
  let session = mobileReducer(emptySession(), { type: 'choose', id: META_COMPS[0].id });
  session = mobileReducer(session, { type: 'round', round: -2 });
  assert.equal(1, session.rounds[META_COMPS[0].id]);
});

test('常用阵容收藏置顶持久化与无效 ID 过滤', () => {
  const a = META_COMPS[0].id, b = META_COMPS[1].id;
  let favs = restoreFavorites(JSON.stringify([a, 'non-existent', a, b]));
  assert.deepEqual([a, b], favs);
  favs = toggleFavoriteId(favs, a);
  assert.deepEqual([b], favs);
  favs = toggleFavoriteId(favs, a);
  assert.deepEqual([a, b], favs);
  assert.deepEqual([], restoreFavorites('{bad json'));
});

test('已抓核心干员打卡三态循环、持久化恢复与单独清空打卡', () => {
  const cid = META_COMPS[0].id;
  assert.equal('owned', nextOwnershipState(undefined));
  assert.equal('elite', nextOwnershipState('owned'));
  assert.equal(undefined, nextOwnershipState('elite'));

  let session = mobileReducer(emptySession(), { type: 'choose', id: cid });
  session = mobileReducer(session, { type: 'toggleOwned', compId: cid, name: '维什戴尔' });
  assert.equal('owned', session.ownedOperators?.[cid]?.['维什戴尔']);

  session = mobileReducer(session, { type: 'toggleOwned', compId: cid, name: '维什戴尔' });
  assert.equal('elite', session.ownedOperators?.[cid]?.['维什戴尔']);

  const restored = restoreSession(JSON.stringify({
    ...session,
    ownedOperators: {
      [cid]: { '维什戴尔': 'elite', '坏值': 'invalid' },
      'removed-comp': { '阿米娅': 'owned' },
    },
  }));
  assert.deepEqual({ [cid]: { '维什戴尔': 'elite' } }, restored.ownedOperators);

  session = mobileReducer(session, { type: 'toggleOwned', compId: cid, name: '维什戴尔' });
  assert.equal(undefined, session.ownedOperators?.[cid]?.['维什戴尔']);

  session = mobileReducer(session, { type: 'toggleOwned', compId: cid, name: '铃兰' });
  session = mobileReducer(session, { type: 'clearOwned', compId: cid });
  assert.equal(undefined, session.ownedOperators?.[cid]);

  assert.equal(session.compId, cid);
});

test('本机 VPN 抓包自动同步 26 项 Ban 选、回合推进与新局自动重置', () => {
  const cid = META_COMPS[0].id;
  let session = mobileReducer(emptySession(), {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: true,
    bannedCovenants: ['乌萨斯', '炎', '精准', '未知'],
    round: 1,
  });
  assert.equal('vpn-1', session.scanId);
  assert.equal(true, session.scanComplete);
  assert.equal(26, session.confirmedCovenants?.length);
  assert.deepEqual(['乌萨斯', '炎', '精准'], session.bans.bannedCovenants);

  session = mobileReducer(session, { type: 'choose', id: cid });
  session = mobileReducer(session, { type: 'toggleOwned', compId: cid, name: '野鬃' });
  session = mobileReducer(session, {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: true,
    bannedCovenants: ['乌萨斯', '炎', '精准'],
    round: 6,
  });
  assert.equal(6, session.rounds[cid]);
  assert.equal('owned', session.ownedOperators?.[cid]?.['野鬃']);

  // VPN 已在 R5 时再选一套新阵容，自动对齐到 R5 而非停在 R1
  const midMatchComp = META_COMPS[1].id;
  let midMatch = mobileReducer(emptySession(), {
    type: 'applyCaptureSync',
    matchSerial: 3,
    bansConfirmed: true,
    bannedCovenants: ['炎'],
    round: 5,
  });
  midMatch = mobileReducer(midMatch, { type: 'choose', id: midMatchComp });
  assert.equal(5, midMatch.rounds[midMatchComp]);

  // 开新一局（matchSerial=2）自动清空上局打卡与回合，并更新为新局 Ban 列表
  session = mobileReducer(session, {
    type: 'applyCaptureSync',
    matchSerial: 2,
    bansConfirmed: true,
    bannedCovenants: ['阿戈尔'],
    round: 1,
  });
  assert.equal('vpn-2', session.scanId);
  assert.equal('ban', session.step);
  assert.deepEqual(['阿戈尔'], session.bans.bannedCovenants);
  assert.deepEqual({}, session.ownedOperators);
  assert.deepEqual({}, session.rounds);
});

test('局内误扫不清阵容，明确零可替换旧禁选，缺字段与本局人工增删仍保留', () => {
  const cid = META_COMPS[0].id;
  const packet = { type: 'applyCaptureSync' as const, matchSerial: 4, round: 3, bansConfirmed: true,
    bannedCovenants: ['阿戈尔', '炎'], bannedOperators: ['灰喉', '卡达'] };
  let state = mobileReducer(emptySession(), packet);
  state = mobileReducer(state, { type: 'choose', id: cid });
  const scan = { id: 'misclick', status: 'ready' as const, message: '', complete: true,
    bannedCovenants: ['炎', '坚守', '不屈'], seenCovenants: COVENANT_NAMES, missingCovenants: [] };
  state = mobileReducer(state, { type: 'applyScan', capture: 'confirmed', scan });
  assert.equal(state.compId, cid);
  assert.equal(state.rounds[cid], 3);
  assert.deepEqual(state.bans.bannedCovenants, packet.bannedCovenants);
  state = mobileReducer(state, { type: 'ban', group: 'bannedOperators', name: '灰喉' });
  state = mobileReducer(state, { type: 'ban', group: 'bannedOperators', name: '空弦' });
  state = mobileReducer(state, { type: 'ban', group: 'bannedCovenants', name: '炎' });
  state = mobileReducer(restoreSession(JSON.stringify(state)), { ...packet, round: 4 });
  assert.deepEqual(state.bans, { bannedCovenants: ['阿戈尔'], bannedOperators: ['卡达', '空弦'] });
  state = mobileReducer(state, { ...packet, bannedOperators: undefined });
  assert.deepEqual(state.bans.bannedOperators, ['卡达', '空弦']);
  state = mobileReducer(state, { ...packet, bannedCovenants: [], bannedOperators: [] });
  assert.deepEqual(state.bans, { bannedCovenants: [], bannedOperators: ['空弦'] });
  state = mobileReducer(state, { ...packet, matchSerial: 5 });
  assert.deepEqual(state.bans.bannedOperators, packet.bannedOperators);
  assert.deepEqual(state.bans.bannedCovenants, packet.bannedCovenants);
  assert.equal(state.compId, null);
});

test('重置只清当前阵容和本套打卡，局内保留两类 Ban 与回合，局外不再应用旧 OCR', () => {
  const a = META_COMPS[0].id, b = META_COMPS[1].id;
  const scan = {
    id: 'ocr-7', status: 'ready' as const, message: '', complete: true,
    bannedCovenants: ['炎'], seenCovenants: COVENANT_NAMES, missingCovenants: [],
  };
  let state = mobileReducer(emptySession(), { type: 'applyScan', scan });
  state = mobileReducer(state, { type: 'applyCaptureSync', matchSerial: 7, round: 8,
    bannedCovenants: ['炎'], bannedOperators: ['空弦'], bansConfirmed: true });
  for (const id of [b, a]) {
    state = mobileReducer(state, { type: 'choose', id });
    state = mobileReducer(state, { type: 'toggleOwned', compId: id, name: '野鬃' });
  }
  const keep = mobileReducer(state, { type: 'resetComp', resetBans: false });
  assert.equal(mobileReducer(keep, { type: 'applyScan', scan }), keep);
  const clear = mobileReducer(state, { type: 'resetComp', resetBans: true });
  for (const next of [keep, clear]) {
    assert.equal(next.compId, null);
    assert.deepEqual(next.rounds, { [b]: 8 });
    assert.deepEqual(next.ownedOperators, { [b]: { 野鬃: 'owned' } });
    assert.equal(restoreSession(JSON.stringify(next)).compId, null);
  }
  assert.deepEqual(keep.bans, { bannedOperators: ['空弦'], bannedCovenants: ['炎'] });
  for (const key of ['captureMatchSerial', 'captureRound', 'liveRound', 'scanId', 'scanComplete', 'confirmedCovenants'] as const) {
    assert.equal(keep[key], state[key]);
    assert.equal(clear[key], undefined);
  }
  assert.equal(mobileReducer(keep, { type: 'choose', id: a }).rounds[a], 8);
  assert.deepEqual(clear.bans, emptySession().bans);
  const restored = restoreSession(JSON.stringify(clear));
  assert.equal(mobileReducer(restored, { type: 'applyScan', scan }), restored);
  assert.equal(mobileReducer(restored, { type: 'applyScan', scan: { ...scan, id: 'ocr-8' } }).scanId, 'ocr-8');
  const onlyBans = mobileReducer(emptySession(), { type: 'applyScan', scan });
  const reset = mobileReducer(onlyBans, { type: 'resetComp', resetBans: true });
  assert.equal(mobileReducer(reset, { type: 'applyScan', scan }), reset);
});

function liveCapture(): MobileCaptureState {
  return {
    running: true, status: 'running', message: '', packets: 1, messages: 1, matchSerial: 12,
    phase: 'settle', round: 8, selfSeat: 2, selfHp: 0, bossHp: 0, bossTotalDamage: 0, updatedAt: 1,
    bansConfirmed: true, bannedCovenants: ['炎'], bannedOperators: ['空弦'],
    forecastRound: 9, forecastText: '', forecastEnemies: [],
    leak: { round: 8, totalLeaks: 0, assistKills: 0, uncoveredLeaks: 0, summary: '', enemies: [] },
    seats: [{ seat: 2, isSelf: true, name: '', hp: 0, eliminated: true, connState: 2,
      shopLevel: 3, leaked: 0, assisted: 0, covered: 0, escaped: 0 }],
  };
}

test('阵容重置读实时快照：结算、观战、选禁、疑似断线和读取失败均保留 Ban，离局不回灌', async () => {
  const { readMobileCapturePoll, shouldResetBans, shouldEmitMobileAutoSync } = await import('./MobileCapturePanel');
  const live = liveCapture();
  const exited = { ...live, overlayPresence: 'EXITED' as const, inActiveMatch: false };
  const waiting = { ...live, phase: 'loading', round: 0, inActiveMatch: false,
    bansConfirmed: false, bannedCovenants: [], bannedOperators: [] };
  let current = live;
  const bridge = {
    getState: () => JSON.stringify(current), isRunning: () => current.running,
    start() {}, stop() {}, reset() { assert.fail('resetMatch must not be called'); },
  };
  const readResetBans = () => shouldResetBans(readMobileCapturePoll(bridge).state, true);
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  try {
    globals.window = { PRTSCapture: bridge, PRTSOverlay: { getCurrentRound: () => 15 },
      PRTSScan: { reset() { assert.fail('must preserve the report'); } } };
    for (const phase of ['prep', 'battle', 'assist', 'settle', 'boss']) {
      current = { ...live, phase, inActiveMatch: true };
      assert.equal(readResetBans(), false);
      assert.equal(shouldEmitMobileAutoSync(current), true);
      assert.equal(readBestNativeLiveRound({ round: 15 }), 8);
    }
    assert.equal(mobileMatchState(live), 'active');
    assert.equal(mobileMatchState({ ...live, player_conn_states: { '2': 3 } }), 'outside');
    const left = { ...live, seats: live.seats!.map(s => ({ ...s, connState: 3 })) };
    assert.equal(mobileMatchState({ ...left, player_conn_states: { '2': 2 } }), 'active');
    for (current of [exited, waiting, left, { ...live, running: false },
      ...['idle', 'lobby', 'end', 'result'].map(phase => ({ ...live, phase }))]) {
      assert.equal(readResetBans(), true);
      assert.equal(shouldEmitMobileAutoSync(current), false);
      assert.equal(readBestNativeLiveRound({ round: 15 }), null);
    }
    for (current of [{ ...waiting, bansConfirmed: true }, { ...waiting, bannedCovenants: ['炎'] },
      { ...waiting, bannedOperators: ['空弦'] }]) {
      assert.equal(mobileMatchState(current), 'draft');
      assert.equal(readResetBans(), false);
      assert.equal(shouldEmitMobileAutoSync(current), true);
      assert.equal(readBestNativeLiveRound(15), null);
    }
    current = { ...live, overlayPresence: 'SUSPECT', inActiveMatch: false };
    assert.equal(readResetBans(), false);
    assert.equal(shouldEmitMobileAutoSync(current), false);
    assert.equal(shouldResetBans(live, false), false);
    assert.equal(shouldResetBans(null, false), true);
    bridge.getState = () => '{"running":false,"status":"error"}';
    assert.equal(readResetBans(), false);
    bridge.getState = () => '{';
    assert.equal(readResetBans(), false);
    bridge.getState = () => { throw Error('bridge'); };
    assert.equal(readResetBans(), false);
    assert.equal(readBestNativeLiveRound(15), null);
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test('停抓重开保留 R8 战报，首个新协议事件前不自动回灌回合或 Ban', async () => {
  const { readMobileCapturePoll, shouldResetBans, shouldEmitMobileAutoSync } = await import('./MobileCapturePanel');
  const cap = { ...liveCapture(), phase: 'prep', overlayPresence: 'NORMAL' as const, inActiveMatch: true, sessionFresh: true };
  const bridge = { getState: () => JSON.stringify(cap), isRunning: () => cap.running, start() {}, stop() {}, reset() {} };
  let poll = readMobileCapturePoll(bridge);
  assert.equal(shouldEmitMobileAutoSync(poll.state), true);
  Object.assign(cap, { running: false, status: 'idle', inActiveMatch: false, sessionFresh: false });
  poll = readMobileCapturePoll(bridge, poll);
  assert.equal(shouldEmitMobileAutoSync(poll.state), false);
  Object.assign(cap, { running: true, status: 'running' });
  poll = readMobileCapturePoll(bridge, poll);
  assert.equal(mobileMatchState(poll.state!), 'waiting');
  assert.equal(shouldResetBans(poll.state, true), true);
  assert.equal(shouldEmitMobileAutoSync(poll.state), false);
  assert.equal(poll.state?.round, 8);
  assert.deepEqual(poll.state?.bannedOperators, ['空弦']);
  assert.equal(poll.state?.bansConfirmed, true);
  Object.assign(cap, { inActiveMatch: true, sessionFresh: true });
  const fresh = readMobileCapturePoll(bridge, poll);
  assert.notEqual(fresh.signature, poll.signature);
  assert.equal(mobileMatchState(fresh.state!), 'active');
  assert.equal(shouldEmitMobileAutoSync(fresh.state), true);
});

test('确认重置区分局内、选禁或断抓待确认、明确离局', async () => {
  const { resetConfirmation } = await import('./MobileApp');
  const { shouldResetBans, shouldEmitMobileAutoSync } = await import('./MobileCapturePanel');
  const live = { ...liveCapture(), overlayPresence: 'NORMAL' as const, inActiveMatch: true };
  const active = resetConfirmation(live, true);
  assert.equal(active.mode, 'keep_active');
  assert.match(active.message, /检测到当前仍在对局中，将保留本局 Ban 位/);
  const error = { ...live, running: false, status: 'error' as const, sessionFresh: false, inActiveMatch: false };
  for (const cap of [error, { ...error, running: true }, { ...live, overlayPresence: 'SUSPECT' as const }]) {
    assert.equal(mobileMatchState(cap), 'uncertain');
    assert.equal(shouldResetBans(cap, true), false);
    assert.equal(shouldEmitMobileAutoSync(cap), false);
  }
  for (const cap of [error, null, { ...live, round: 0, inActiveMatch: false }]) {
    const pending = resetConfirmation(cap, true);
    assert.equal(pending.mode, 'keep_uncertain');
    assert.match(pending.message, /当前处于选禁中或对局状态待确认，为防误清将保留当前 Ban 位/);
    assert.doesNotMatch(pending.message, /仍在对局中/);
  }
  for (const cap of [{ ...error, overlayPresence: 'EXITED' as const }, { ...error, phase: 'result' },
    { ...live, phase: 'end', overlayPresence: 'SUSPECT' as const }]) {
    const outside = resetConfirmation(cap, true);
    assert.equal(outside.mode, 'reset_all');
    assert.match(outside.message, /清除当前已选阵容、跟打打卡及 Ban 位/);
  }
});

test('OCR R7 后 VPN 接管 R8，局内重置停识别，重选后旧 OCR 与待确认回合均不能降级', () => {
  const id = META_COMPS[0].id;
  const progress = { current: { id: '', handled: '', synchronized: false, pending: null } as RoundSyncProgress };
  const scan = { id: 'round-1', status: 'scanning' as const, sequence: 1, round: 7, message: '' };
  const cap = { ...liveCapture(), phase: 'prep', sessionFresh: true, inActiveMatch: true };
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  let stops = 0;
  try {
    globals.window = {
      PRTSRound: { stop() { stops++; }, getState: () => JSON.stringify(scan) },
      PRTSCapture: { getState: () => JSON.stringify(cap), stop() { assert.fail(); }, reset() { assert.fail(); } },
      PRTSScan: { reset() { assert.fail(); } },
    };
    let state = mobileReducer(emptySession(), { type: 'choose', id });
    const ocr = takeScannedRound(progress.current, scan, 1);
    assert.equal(ocr, 7);
    state = mobileReducer(state, { type: 'round', round: ocr! });
    takeScannedRound(progress.current, { ...scan, sequence: 2, round: 5 }, 7);
    assert.equal(progress.current.pending, 5);
    state = mobileReducer(state, { type: 'applyCaptureSync', ...cap });
    assert.equal(takeScannedRound(progress.current, scan, 8, cap), null);
    assert.equal(progress.current.pending, null);
    resetRoundSync(progress, false);
    assert.equal(stops, 1);
    state = mobileReducer(state, { type: 'resetComp', resetBans: false });
    state = mobileReducer(state, { type: 'choose', id });
    assert.equal(state.rounds[id], 8);
    assert.equal(readBestNativeLiveRound(7, progress.current), 8);
    assert.equal(takeScannedRound(progress.current, scan, 8, cap), null);
    assert.equal(takeScannedRound(progress.current, { ...scan, id: 'round-2' }, 8, cap), null);
    assert.equal(progress.current.pending, null);
    assert.equal(takeScannedRound(progress.current, scan, 8, null), null);
    assert.equal(takeScannedRound(progress.current, { ...scan, id: 'round-2' }, 8, null), 7);
  } finally {
    if (previous === undefined) delete globals.window; else globals.window = previous;
  }
});

test('无抓包桥的局外重置：展开、恢复可见和重选均不回放旧末回合，新识别或新局可接管', () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  const progress = { current: { id: 'old', handled: 'old:1', synchronized: true, pending: null } as RoundSyncProgress };
  const scan = { id: 'old', status: 'scanning', sequence: 1, round: 14 };
  const expanded = { round: 15, manualStepped: false, stripTab: 'guide' };
  let stops = 0, stripRound = 15;
  try {
    globals.window = {
      PRTSOverlay: { getCurrentRound: () => stripRound },
      PRTSRound: { getState: () => JSON.stringify(scan), stop() { stops++; } },
    };
    assert.equal(readBestNativeLiveRound(expanded, progress.current), 15);
    resetRoundSync(progress, true);
    assert.equal(stops, 1);
    assert.equal(readBestNativeLiveRound(expanded, progress.current), null);
    assert.equal(readBestNativeLiveRound(undefined, progress.current), null);
    assert.equal(readBestNativeLiveRound('15', progress.current), null);
    Object.assign(scan, { id: 'new', round: 2 });
    assert.equal(readBestNativeLiveRound(expanded, progress.current), 2);
    stripRound = 3;
    resetRoundSync(progress, false);
    assert.equal(readBestNativeLiveRound(3, progress.current), 3);
  } finally {
    if (previous === undefined) delete globals.window; else globals.window = previous;
  }
});

test('极端损坏缓存与非法输入在 restoreSession / restoreFavorites / mobileReducer 下永不崩溃', () => {
  const corruptedInputs: Array<string | null> = [
    null,
    '',
    'null',
    'true',
    '12345',
    '"string-only"',
    '[]',
    '{"step":123,"compId":{},"bans":null,"rounds":"bad","ownedOperators":[]}',
    JSON.stringify({
      step: 'guide',
      compId: META_COMPS[0].id,
      bans: { bannedCovenants: [null, 42, {}, '炎', '炎'], bannedOperators: [false, '塔露拉'] },
      rounds: { [META_COMPS[0].id]: Number.NaN, [META_COMPS[1].id]: -999 },
      ownedOperators: { [META_COMPS[0].id]: null },
    }),
  ];

  for (const raw of corruptedInputs) {
    const s = restoreSession(raw);
    assert.ok(['ban', 'plans', 'guide', 'report', 'library'].includes(s.step));
    assert.ok(Array.isArray(s.bans.bannedCovenants));
    assert.ok(Array.isArray(s.bans.bannedOperators));
    const f = restoreFavorites(raw);
    assert.ok(Array.isArray(f));
  }

  const reportStepSession = restoreSession(JSON.stringify({ step: 'report', compId: null, bans: { bannedCovenants: ['炎'], bannedOperators: [] } }));
  assert.equal(reportStepSession.step, 'report');
  assert.deepEqual(reportStepSession.bans.bannedCovenants, ['炎']);
  const switchedToReport = mobileReducer(emptySession(), { type: 'step', step: 'report' });
  assert.equal(switchedToReport.step, 'report');

  let s = mobileReducer(emptySession(), { type: 'choose', id: META_COMPS[0].id });
  s = mobileReducer(s, { type: 'round', round: Number.NaN });
  assert.ok(s.rounds[META_COMPS[0].id] === undefined || (s.rounds[META_COMPS[0].id] >= 1 && s.rounds[META_COMPS[0].id] <= 15));
  s = mobileReducer(s, {
    type: 'applyCaptureSync',
    matchSerial: 99,
    bansConfirmed: true,
    bannedCovenants: Array.from({ length: 80 }, (_, i) => (i % 2 === 0 ? '炎' : `未知_${i}`)),
    round: 999,
  });
  assert.deepEqual(['炎'], s.bans.bannedCovenants);
});

test('线上广场与分享码动态阵容支持选定跟打、收藏置顶、干员打卡与会话恢复', () => {
  const plazaId = 'plaza-abc123def456';
  const shareId = 'share-PHX8JRLZ';
  let session = mobileReducer(emptySession(), { type: 'choose', id: plazaId });
  assert.equal('guide', session.step);
  assert.equal(plazaId, session.compId);

  session = mobileReducer(session, { type: 'round', round: 6 });
  session = mobileReducer(session, { type: 'toggleOwned', compId: plazaId, name: '烛煌' });
  assert.equal(6, session.rounds[plazaId]);
  assert.equal('owned', session.ownedOperators?.[plazaId]?.['烛煌']);

  const restored = restoreSession(JSON.stringify(session));
  assert.equal('guide', restored.step);
  assert.equal(plazaId, restored.compId);
  assert.equal(6, restored.rounds[plazaId]);
  assert.equal('owned', restored.ownedOperators?.[plazaId]?.['烛煌']);

  let favs = toggleFavoriteId([], plazaId);
  favs = toggleFavoriteId(favs, shareId);
  assert.deepEqual([shareId, plazaId], restoreFavorites(JSON.stringify(favs)));

  const shareSession = mobileReducer(emptySession(), { type: 'choose', id: shareId });
  assert.equal('guide', shareSession.step);
  assert.equal(shareId, shareSession.compId);
});

test('悬浮抽屉在触摸捕获期申请焦点，切换输入、外点与收起完整释放', () => {
  const handlers = new Map<string, (event: object) => void>();
  const doc = {
    addEventListener(type: string, fn: (event: object) => void, options: boolean | AddEventListenerOptions) {
      assert.equal(typeof options === 'boolean' ? options : options.capture, true);
      handlers.set(type, fn);
    },
    removeEventListener(type: string, fn: (event: object) => void, capture: boolean) {
      assert.equal(handlers.get(type), fn);
      assert.equal(capture, true);
      handlers.delete(type);
    },
  };
  const states: boolean[] = [];
  const cleanup = listenForOverlayInput(doc as unknown as Document, value => states.push(value));
  const search = { tagName: 'INPUT', type: 'search', matches: () => false, closest: () => null };
  const note = { ...search, tagName: 'TEXTAREA' };
  for (const type of ['pointerdown', 'touchstart', 'focusin']) {
    for (const target of [search, note, { tagName: 'SPAN', closest: () => ({}) }]) {
      handlers.get(type)!({ target });
      assert.equal(states.pop(), true);
    }
  }
  handlers.get('focusout')!({ target: search, relatedTarget: note });
  assert.equal(states.length, 0);
  handlers.get('focusout')!({ target: note });
  assert.equal(states.pop(), false);
  for (const type of ['range', 'checkbox', 'radio', 'button', 'file', 'submit']) {
    handlers.get('pointerdown')!({ target: { ...search, type } });
    assert.equal(states.pop(), false);
  }
  handlers.get('touchstart')!({ target: { ...search, readOnly: true } });
  handlers.get('pointerdown')!({ target: search });
  handlers.get('pointercancel')!({});
  handlers.get('focusin')!({ target: note });
  cleanup();
  assert.deepEqual(states, [false, true, false, true, false]);
  assert.equal(handlers.size, 0);
});

test('Full 与 Lite 手机入口仅访问主机桥，旧壳即使残留接收桥也不自动切屏', async () => {
  const { default: MobileApp } = await import('./MobileApp');
  const { default: TelemetryMobileApp } = await import('./TelemetryMobileApp');
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  let reads = 0;
  try {
    globals.window = {
      location: { search: '?mobile=1' },
      get PRTSLan() { reads++; return undefined; },
      get PRTSDisplay() { reads++; return undefined; },
      PRTSLanHost: {
        getState: () => JSON.stringify({ webCompanion: true, enabled: true, addresses: ['192.168.1.42'],
          pin: '4829', port: 39527, peerCount: 1, lastSyncAt: 0, error: '' }),
      },
    };
    for (const app of [createElement(MobileApp), createElement(TelemetryMobileApp)]) {
      const html = renderToStaticMarkup(app);
      assert.match(html, /无线网页副屏主机/);
      assert.doesNotMatch(html, /连接电脑|输入电脑|填入 USB|正在载入双屏看板/);
    }
    assert.equal(reads, 0);
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test('非 VPN 回合推进（OCR/手动步进）记录对局现场回合，未选阵或切新阵自动继承', () => {
  const a = META_COMPS[0].id;
  const b = META_COMPS[1].id;
  const c = META_COMPS[2].id;

  // 1. compId === null 时收到 round 事件不丢弃，后续 choose 阵容 B 自动继承 R7
  let session = mobileReducer(emptySession(), { type: 'round', round: 7 });
  assert.equal(session.liveRound, 7);
  session = mobileReducer(session, { type: 'choose', id: b });
  assert.equal(session.rounds[b], 7);

  // 2. 阵容 A 跟打推进到 R9 后切换到未读过的阵容 C，阵容 C 自动继承 R9；已有更高回合时不降级
  session = mobileReducer(emptySession(), { type: 'choose', id: a });
  session = mobileReducer(session, { type: 'round', round: 9 });
  assert.equal(session.liveRound, 9);
  session = mobileReducer(session, { type: 'choose', id: c });
  assert.equal(session.rounds[c], 9);

  // C 手动回看 R4 后切回 A（A 之前已达 R9），A 保留更高回合 9
  session = mobileReducer(session, { type: 'round', round: 4 });
  session = mobileReducer(restoreSession(JSON.stringify(session)), { type: 'choose', id: a });
  assert.equal(session.rounds[a], 9);
  assert.equal(session.rounds[c], 4);

});

test('captureMatchSerial 独立判新局（不依赖 bansConfirmed），进入实战清空赛前手动翻阅旧回合', () => {
  const a = META_COMPS[0].id;
  const b = META_COMPS[1].id;

  // 1. 赛前非 VPN 状态手动翻阅阵容 A 至 R7、阵容 B 至 R5
  let session = mobileReducer(emptySession(), { type: 'choose', id: a });
  session = mobileReducer(session, { type: 'round', round: 7 });
  session = mobileReducer(session, { type: 'choose', id: b });
  session = mobileReducer(session, { type: 'round', round: 5 });
  assert.equal(session.rounds[a], 7);
  assert.equal(session.rounds[b], 5);

  // 2. 即使 bansConfirmed=false，进入实战 VPN 第 1 局 (round=1) 立即清空赛前遗留的其他阵容旧 rounds
  session = mobileReducer(session, {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: false,
    bannedCovenants: [],
    round: 1,
  });
  assert.equal(session.captureMatchSerial, 1);
  assert.equal(session.rounds[b], 1);
  assert.equal(session.rounds[a], undefined);

  // 推进至 R4 后切回赛前看过的阵容 A，精准对齐当前实战 R4 而非旧 R7
  session = mobileReducer(session, {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: false,
    bannedCovenants: [],
    round: 4,
  });
  session = mobileReducer(session, { type: 'choose', id: a });
  assert.equal(session.rounds[a], 4);
  session = mobileReducer(session, { type: 'toggleOwned', compId: a, name: '野鬃' });

  // 3. 即使第 1 局全程 bansConfirmed=false，第 2 局 (matchSerial=2) 仍识别为新局并清空第 1 局打卡与回合
  const restored = restoreSession(JSON.stringify(session));
  assert.equal(restored.captureMatchSerial, 1);
  const match2 = mobileReducer(restored, {
    type: 'applyCaptureSync',
    matchSerial: 2,
    bansConfirmed: false,
    bannedCovenants: [],
    round: 1,
  });
  assert.equal(match2.captureMatchSerial, 2);
  assert.equal(match2.compId, null);
  assert.deepEqual(match2.rounds, {});
  assert.deepEqual(match2.ownedOperators, {});

});

test('首页深链仅消费一次，保留移动端及原生更新标记，不接管抽屉', () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = globals.window;
  try {
    for (const action of ['guide', 'report', 'feedback', 'account', 'lan', 'update', 'activity', 'announcement']) {
      const base = 'https://app.prts.local/index.html?mobile=1&nativeUpdates=1';
      const location = { href: `${base}&open=${action}` };
      globals.window = { location, history: {
        replaceState: (_state: unknown, _title: string, href: string) => { location.href = href; },
      } };
      assert.equal(consumeHomeAction(), action);
      assert.equal(location.href, base);
      assert.equal(consumeHomeAction(), null);
      location.href = `${base}&overlay=1&open=${action}`;
      assert.equal(consumeHomeAction(), null);
    }
    const bridge = {};
    const location = { search: '?mobile=1&nativeUpdates=1&embedded=1&no-splash=1&homePanel=1' };
    globals.window = { location };
    assert.equal(homeBridge(), undefined);
    globals.window = { location, PRTSHome: bridge };
    assert.equal(homeBridge(), bridge);
    location.search += '&overlay=1';
    assert.equal(homeBridge(), undefined);
    location.search = '?mobile=1&nativeUpdates=1&open=update';
    assert.equal(homeBridge(), undefined);
  } finally {
    if (previous === undefined) delete globals.window;
    else globals.window = previous;
  }
});

test('首页双中心和更新面板：角标、公告直达活动、关闭回原页、免打扰和检查去重', t => {
  const probe = String.raw`
    import { act } from 'react';
    import { createRoot } from 'react-dom/client';
    import { MobileHomePanels } from './MobileHomePanels';
    import { homeBridge } from './homeAction';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      history.replaceState(null,'','?mobile=1&nativeUpdates=1&embedded=1&no-splash=1&homePanel=1');
      const root = createRoot(document.getElementById('app'));
      let panel = '', dots, closed = [], checks = [], requests = [], mounts = 0;
      const open = value => { panel = value; window.dispatchEvent(new Event('prts-home-change')); };
      window.PRTSHome = { panel:()=>panel, badges:(a,b)=>dots=[a,b], close:skip=>{closed.push(skip);open('')} };
      const state = {nativeVersion:'2.2.3',uiVersion:'2.4.0-p1',activeKind:'stable',status:'available',
        availableUi:{version:'2.4.0-p2',notes:'修复显示'},nativeUpdate:null,stagedUiVersion:null};
      window.PRTSUpdate = {getState:()=>JSON.stringify(state),checkWithMode:manual=>checks.push(manual),confirmHealthy:()=>mounts++};
      const time = new Date().toISOString();
      window.fetch = async url => {
        const {pathname,search} = new URL(url);
        requests.push(pathname+search);
        if (pathname === '/v1/announcements') return Response.json({announcements:[{
          id:'notice',activityId:'linked',kind:'activity',title:'活动公告',summary:'',bodyMd:'内容',pinned:false,
          nonDismissible:false,updatedAt:time,publishedAt:time,expiresAt:null,targetProduct:'all',
          targetPlatform:'android',actionUrl:null,actionLabel:null,readAt:null,
        }]});
        return Response.json({serverTime:time,activities:['first','linked'].map(id=>({id,title:id,summary:'',rulesMd:'',
          prizeName:'纪念品',prizeCount:1,entryCount:0,status:'published',startsAt:'2020-01-01',endsAt:'2099-01-01'}))});
      };
      const check = (ok,label) => { if (!ok) throw Error(label+': '+JSON.stringify({panel,dots,closed,checks,requests})); };
      const el = selector => document.querySelector(selector);
      const click = selector => act(async()=>el(selector).click());
      const settle = () => act(async()=>{await new Promise(done=>setTimeout(done,45))});
      await act(async()=>root.render(<MobileHomePanels bridge={homeBridge()} variant="full"/>));
      await settle();
      check(mounts===1 && dots.join()==='true,true' && !el('dialog[open]'), 'initial unread and mounted document');
      await act(async()=>open('announcement'));
      await click('.ann-tools button');
      check(dots.join()==='false,true', 'read');
      await click('.ac-list button');
      await click('button.ann-link');
      check(el('.ac-detail h3')?.textContent==='linked' && closed.length===0 && !el('.ann-dialog'), 'direct activity');
      await click('.ac-dialog [aria-label="关闭详情"]');
      check(!panel && closed.length===1 && dots.join()==='false,false','return from activity');
      await act(async()=>open('announcement'));
      await click('.ann-dialog [aria-label="关闭详情"]');
      await act(async()=>open('activity'));
      await act(async()=>open(''));
      check(!el('dialog[open]') && closed.length===2,'native back does not echo');
      check(requests.length===2 && requests.every(url=>url.includes('guest=1')),'no refresh on reopen');
      await act(async()=>open('update'));
      window.dispatchEvent(new Event('focus'));
      check(!checks.length && document.querySelectorAll('dialog[open]').length===1,'native owns prompt');
      check(el('.m-update-verbar').textContent.includes('v2.4.0 · 补丁 P1') &&
        el('.m-update-verbar').textContent.includes('底壳 v2.2.3'), 'running UI and shell');
      const action = name => act(async()=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===name).click());
      await action('检查更新');
      await action('今天不再提示');
      check(checks.join()==='true' && closed.join()==='false,false,true' && !el('dialog[open]'),'one manual check and skip');
      state.status='idle'; state.availableUi=null;
      await act(async()=>open('update'));
      await click('.m-update-dialog [aria-label="关闭"]');
      await settle();
      check(!panel && mounts===1 && checks.length===1 && closed.join()==='false,false,true,false','idle close');
      await act(async()=>root.unmount());
    };
  `;
  const bundle = buildSync({
    stdin: { contents: probe, loader: 'tsx', resolveDir: import.meta.dirname },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta': '{ "env": {} }' },
  });
  createRequire(import.meta.url)('../../tests/announcement-center-ui.test.cjs')(t, bundle.outputFiles[0].text);
});

test('isOverlayRuntime 严格依赖 ?overlay=1，不受 MainActivity 注入的 window.PRTSOverlay 误导', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  try {
    (globalThis as Record<string, unknown>).window = {
      location: { search: '?mobile=1' },
      PRTSOverlay: { updateStripV2: () => {} },
    };
    assert.equal(isOverlayRuntime(), false);

    (globalThis as Record<string, unknown>).window = {
      location: { search: '?mobile=1&overlay=1' },
      PRTSOverlay: { updateStripV2: () => {} },
    };
    assert.equal(isOverlayRuntime(), true);
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
  }
});

test('移动端支持全量 142 名干员禁选、持久化恢复、抓包同步与开新局清空', () => {
  let session = emptySession();
  for (const name of ['灰喉', '卡达', '镜匠', '空弦', '蕾缪安', '暴躁铁皮', '赤刃明霄陈']) {
    session = mobileReducer(session, { type: 'ban', group: 'bannedOperators', name });
  }
  assert.deepEqual(session.bans.bannedOperators, ['灰喉', '卡达', '镜匠', '空弦', '蕾缪安', '暴躁铁皮', '赤刃明霄陈']);

  // Quote-wrapped toggle removes normalized equivalent cleanly
  session = mobileReducer(session, { type: 'ban', group: 'bannedOperators', name: '“暴躁铁皮”' });
  assert.equal(session.bans.bannedOperators.includes('暴躁铁皮'), false);

  // Persistence preserves non-BAN_SENSITIVE visible operators and strips unknown names
  const restored = restoreSession(JSON.stringify({
    ...session,
    bans: {
      ...session.bans,
      bannedOperators: [...session.bans.bannedOperators, '不存在干员', '“空弦”'],
    },
  }));
  assert.deepEqual(restored.bans.bannedOperators, ['灰喉', '卡达', '镜匠', '空弦', '蕾缪安', '赤刃明霄陈']);

  const manual = mobileReducer(mobileReducer(emptySession(), { type: 'ban', group: 'bannedOperators', name: '灰喉' }),
    { type: 'ban', group: 'bannedOperators', name: '空弦' });

  // Capture sync preserves manual ops when omitted, adopts explicit ops, and clears on new matchSerial
  let capSession = mobileReducer(manual, {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: true,
    bannedCovenants: ['炎'],
    round: 3,
  });
  assert.deepEqual(capSession.bans.bannedOperators, ['灰喉', '空弦']);

  capSession = mobileReducer(capSession, {
    type: 'applyCaptureSync',
    matchSerial: 1,
    bansConfirmed: true,
    bannedCovenants: ['炎'],
    bannedOperators: ['镜匠', '华法琳'],
    round: 4,
  });
  assert.deepEqual(capSession.bans.bannedOperators, ['镜匠', '华法琳']);

  const capNewMatch = mobileReducer(capSession, {
    type: 'applyCaptureSync',
    matchSerial: 2,
    bansConfirmed: true,
    bannedCovenants: ['维多利亚'],
    bannedOperators: ['蕾缪安'],
    round: 1,
  });
  assert.deepEqual(capNewMatch.bans.bannedOperators, ['蕾缪安']);

  assert.deepEqual(mobileReducer(capNewMatch, { type: 'clearBans' }).bans.bannedOperators, []);
});

test('HUD 2.0 悬浮抽屉按 ?overlay=1 严格隔离、3.1.2 能力位门控与六页签渲染', async () => {
  const { default: MobileApp, parseHudPrefsJson } = await import('./MobileApp');
  const { default: TelemetryMobileApp } = await import('./TelemetryMobileApp');
  const { MobileGuide } = await import('./MobileGuide');

  // 1. parseHudPrefsJson 校验合法 JSON、非法输入与越界兜底
  const parsed = parseHudPrefsJson(JSON.stringify({
    dock: 'right',
    leftMode: 'dps',
    leftStyle: 'frosted',
    widePanel: true,
    alphaIndex: 1,
    alphaPct: 86,
    legacyBall: true,
    theme: 'ursus',
  }));
  assert.equal(parsed.dock, 'right');
  assert.equal(parsed.leftMode, 'dps');
  assert.equal(parsed.leftStyle, 'frosted');
  assert.equal(parsed.widePanel, true);
  assert.equal(parsed.alphaPct, 86);
  assert.equal(parsed.legacyBall, true);
  assert.equal(parsed.theme, 'ursus');

  const fallbackPrefs = parseHudPrefsJson('{corrupt', 'protocol');
  assert.equal(fallbackPrefs.dock, 'center');
  assert.equal(fallbackPrefs.leftMode, 'auto');
  assert.equal(fallbackPrefs.leftStyle, 'minimal');
  assert.equal(fallbackPrefs.alphaPct, 100);
  assert.equal(fallbackPrefs.theme, 'protocol');

  const withEnv = <T,>(search: string, overlayBridge: unknown, sessionJson: string | null, fn: () => T): T => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).window = {
      location: { search },
      PRTSOverlay: overlayBridge,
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
  };

  const fullV2Bridge = {
    updateStrip: () => {},
    enterStrip: () => {},
    getHudPrefsJson: () => JSON.stringify({
      dock: 'center', leftMode: 'auto', leftStyle: 'minimal',
      widePanel: false, alphaIndex: 0, alphaPct: 100, legacyBall: false, theme: 'closure',
    }),
    setRibbonDock: () => {},
    setLeftCompanionMode: () => {},
    setLeftCompanionStyle: () => {},
    setHudTheme: () => {},
    toggleWidePanel: () => true,
    cyclePanelAlpha: () => 86,
    toggleLegacyBall: () => true,
    collapseDrawer: () => {},
  };

  const legacy301Bridge = {
    updateStrip: () => {},
    enterStrip: () => {},
  };

  // 2. ?mobile=1&overlay=1 + 3.1.2 bridge -> 展示战术换阵顶栏、6 页签与精简 3.1.2 原生按钮
  const v2Html = withEnv('?mobile=1&overlay=1', fullV2Bridge, null, () => renderToStaticMarkup(createElement(MobileApp)));
  assert.match(v2Html, /is-overlay-hud-v2/);
  assert.match(v2Html, /⇄ 换阵/);
  assert.doesNotMatch(v2Html, /m-ov-restart-btn/);
  assert.match(v2Html, /本回合跟打/);
  assert.match(v2Html, /完整阵容/);
  assert.match(v2Html, /出装/);
  assert.match(v2Html, /站位·全程.*>牌库<.*漏兜·DPS/);
  assert.match(v2Html, />宽窗</);
  assert.match(v2Html, /m-ov-reset" disabled="">重置/);
  assert.match(v2Html, /aria-label="队友标记" aria-pressed="true"/);
  assert.doesNotMatch(v2Html, /aria-label="商店描框" aria-pressed/);
  for (const leftMode of ['dps', 'off']) for (const shopHighlight of [true, false]) {
    const bridge = { ...fullV2Bridge, setShopHighlightEnabled() {},
      getHudPrefsJson: () => JSON.stringify({ leftMode, shopHighlight, alphaPct: 100 }) };
    const session = JSON.stringify({ ...emptySession(), compId: META_COMPS[0].id });
    for (const app of [createElement(MobileApp), createElement(TelemetryMobileApp)]) {
      const html = withEnv('?mobile=1&overlay=1', bridge, session, () => renderToStaticMarkup(app));
      const header = html.match(/<header class="(?:m-ov-topbar|mlite-topbar)">(.*?)<\/header>/s)?.[1] ?? '';
      const row = html.match(/<\/header><div class="m-frame-controls"(.*?)<\/div>/s)?.[1] ?? '';
      assert.ok(row.includes(`aria-label="队友标记" aria-pressed="${leftMode !== 'off'}"`));
      assert.ok(row.includes(`aria-label="商店描框" aria-pressed="${shopHighlight}"`));
      assert.match(row, /队友标记.*商店描框.*overlay-help-trigger.*画面开关与使用说明/);
      assert.match(header, /aria-label="打开商店描框目标库" title="打开商店描框目标库".*选牌/);
      assert.doesNotMatch(header, /透明度|100%|86%|72%|商店描框·/);
      if (app.type === MobileApp) assert.match(header, /⇄ 换阵.*m-ov-reset">重置.*商店描框/);
      else assert.doesNotMatch(header, /重置/);
    }
  }
  for (const bridge of [
    { ...legacy301Bridge, getHudPrefsJson: () => '{"shopHighlight":true,"leftMode":"auto"}' },
    { ...fullV2Bridge, setShopHighlightEnabled() {}, getHudPrefsJson: () => '{}' },
    legacy301Bridge,
  ]) for (const app of [createElement(MobileApp), createElement(TelemetryMobileApp)]) {
    const html = withEnv('?mobile=1&overlay=1', bridge, null, () => renderToStaticMarkup(app));
    assert.doesNotMatch(html, /class="m-frame-controls"/);
    assert.match(html, /常见问题与使用手册/);
  }
  assert.match(v2Html, />收起</);
  assert.doesNotMatch(v2Html, /右缘6dp/);

  // 3. ?mobile=1&overlay=1 + 3.0.1 旧壳 bridge -> 保留换阵与 5 页签，自动隐藏 3.1.2 专属按钮
  const legacyHtml = withEnv('?mobile=1&overlay=1', legacy301Bridge, null, () => renderToStaticMarkup(createElement(MobileApp)));
  assert.match(legacyHtml, /⇄ 换阵/);
  assert.match(legacyHtml, /本回合跟打/);
  assert.match(legacyHtml, />收起</);
  assert.doesNotMatch(legacyHtml, />宽窗</);

  // 4. 非悬浮窗主 App (?mobile=1) 即使注入 3.1.2 PRTSOverlay，也严禁渲染悬浮抽屉壳
  const mainAppHtml = withEnv('?mobile=1', fullV2Bridge, null, () => renderToStaticMarkup(createElement(MobileApp)));
  assert.doesNotMatch(mainAppHtml, /is-overlay-hud-v2/);
  assert.doesNotMatch(mainAppHtml, /m-ov-topbar/);
  assert.match(mainAppHtml, /m-bottom-nav/);

  // 5. MobileGuide overlayMode 四个攻略页签均正常渲染（三态打卡 + 装备精灵 + 高台/地面 + 全程轴）
  const sampleComp = META_COMPS[0];
  const sampleOp = sampleComp.phases[0]?.fieldOperators[0]?.name || '砾';
  const progressRef = { current: { id: '', handled: '', synchronized: false, pending: null } };
  const baseProps = {
    comp: sampleComp,
    round: 8,
    bans: { bannedCovenants: [], bannedOperators: [] },
    ownedMap: { [sampleOp]: 'elite' as const },
    roundSyncProgress: progressRef,
    onRound: () => {},
    onToggleOwned: () => {},
    onClearOwned: () => {},
    onBack: () => {},
    onOpenImage: () => {},
    overlayMode: true,
  };
  const roundTabHtml = withEnv('?mobile=1&overlay=1', fullV2Bridge, null, () =>
    renderToStaticMarkup(createElement(MobileGuide, { ...baseProps, overlayTab: 'round' })));
  assert.match(roundTabHtml, /R08 节奏要点/);
  assert.match(roundTabHtml, /全程出怪预告/);
  assert.doesNotMatch(roundTabHtml, /近两波|未来两波/);
  assert.match(roundTabHtml, /清空已抓打卡/);

  const rosterTabHtml = withEnv('?mobile=1&overlay=1', fullV2Bridge, null, () =>
    renderToStaticMarkup(createElement(MobileGuide, { ...baseProps, overlayTab: 'roster' })));
  assert.match(rosterTabHtml, /核心干员/);
  assert.match(rosterTabHtml, /data-state="elite"/);

  const equipTabHtml = withEnv('?mobile=1&overlay=1', fullV2Bridge, null, () =>
    renderToStaticMarkup(createElement(MobileGuide, { ...baseProps, overlayTab: 'equip' })));
  assert.match(equipTabHtml, /核心出装/);

  const boardTabHtml = withEnv('?mobile=1&overlay=1', fullV2Bridge, null, () =>
    renderToStaticMarkup(createElement(MobileGuide, { ...baseProps, overlayTab: 'board' })));
  assert.match(boardTabHtml, /高台远程位/);
  assert.match(boardTabHtml, /地面近战/);
  assert.match(boardTabHtml, /R01~R15 全程节奏轴/);

  // 6. 常规攻略与抽屉四页都不再提供整局重置。
  const normalGuideHtml = withEnv('?mobile=1', fullV2Bridge, null, () =>
    renderToStaticMarkup(createElement(MobileGuide, {
      ...baseProps,
      overlayMode: false,
      onOpenMenu: () => {},
      hasMenuAlert: true,
    })));
  for (const html of [normalGuideHtml, roundTabHtml, rosterTabHtml, equipTabHtml, boardTabHtml]) {
    assert.doesNotMatch(html, /重置阵容|上局已结束|准备新局/);
  }
  assert.match(normalGuideHtml, /打开终端菜单/);
});

test('Android 两版发送本局自选、单张排除与显式禁选，静态盟约不能先行删掉动态卡', async () => {
  const { buildAndroidShopTargetsPayload } = await import('./MobileShopTargetSheet');
  const { createEmptyShopTargetUserState } = await import('../desktop/shopTargetStore');
  for (const productMode of ['full', 'telemetry'] as const) {
    const userState = createEmptyShopTargetUserState();
    userState.covenants = ['精准', '炎'];
    userState.covenantExcludedIds = ['char_193_frostl'];
    userState.customEntries = [{ id: 'char_143_ghost', kind: 'operator', name: '幽灵鲨', tier: 3, mode: 'key' }];
    const input = {
      productMode, userState, round: 3, matchSerial: 8,
      bannedCovenants: ['阿戈尔', '炎', '坚守', '不屈'], bannedOperators: ['卡达'],
    };
    const payload = buildAndroidShopTargetsPayload({ ...input, enabled: true });
    assert.deepEqual(buildAndroidShopTargetsPayload({ ...input, enabled: false }), { ...payload, enabled: false });
    assert.deepEqual(payload.coreNames, ['幽灵鲨']);
    assert.deepEqual(payload.liveRules, {
      matchSerial: 8, selected: ['精准', '炎'], excluded: ['char_193_frostl'],
      bannedCovenants: ['阿戈尔', '炎', '坚守', '不屈'], bannedOperators: ['卡达'],
    });
    assert.ok(payload.bannedNames.includes('卡达'));
  }
});

test('resolveCompScoreTier 与 buildAndroidShopTargetsPayload 校验', async () => {
  const { resolveCompScoreTier, buildAndroidShopTargetsPayload, parseHudPrefsJson } = await import('./MobileApp');

  // 1. resolveCompScoreTier 四档映射
  assert.equal(resolveCompScoreTier(100), 'tier-s');
  assert.equal(resolveCompScoreTier(95), 'tier-s');
  assert.equal(resolveCompScoreTier(90), 'tier-a');
  assert.equal(resolveCompScoreTier(82), 'tier-a');
  assert.equal(resolveCompScoreTier(72), 'tier-b');
  assert.equal(resolveCompScoreTier(65), 'tier-b');
  assert.equal(resolveCompScoreTier(64), 'tier-c');
  assert.equal(resolveCompScoreTier(80, 'blocked'), 'tier-c');

  // 2. buildAndroidShopTargetsPayload 对真实 seq1 阵容与空阵容分支
  const seq1Comp = { ...META_COMPS[0], seasonId: 'ACT3AUTOCHESS-V3_1_1' };
  const payload = buildAndroidShopTargetsPayload({
    comp: seq1Comp,
    round: 8,
    liveShopLevel: 5,
    bannedCovenants: [],
    bannedOperators: [],
    enabled: true,
  });
  assert.equal(payload.enabled, true);
  assert.equal(payload.autoTrackBoardNonGold, true);
  assert.ok(payload.coreNames.length > 0, 'coreNames should be non-empty');
  assert.ok(payload.equipNames.length > 0, 'equipNames should be non-empty');
  assert.equal(new Set(payload.coreNames).size, payload.coreNames.length, 'coreNames must be deduplicated');
  assert.equal(new Set(payload.transitionNames).size, payload.transitionNames.length, 'transitionNames must be deduplicated');
  assert.equal(new Set(payload.equipNames).size, payload.equipNames.length, 'equipNames must be deduplicated');
  const coreSet = new Set(payload.coreNames);
  assert.equal(payload.transitionNames.some(name => coreSet.has(name)), false, 'transitionNames must not duplicate coreNames');

  const emptyPayload = buildAndroidShopTargetsPayload({
    comp: null,
    round: 1,
    enabled: false,
  });
  assert.deepEqual(emptyPayload, {
    coreNames: [],
    transitionNames: [],
    holdNames: [],
    equipNames: [],
    covenantNames: [],
    bannedNames: [],
    autoTriple: true,
    autoTrackBoardNonGold: true,
    stopOnGold: true,
    enabled: false,
  });

  // 2b. 不跟打自由模式（comp=null）支持自定义干员(核心/追踪/留牌) + 装备 + 凑盟约 + 禁选过滤 + 规则开关
  const freestylePayload = buildAndroidShopTargetsPayload({
    comp: null,
    round: 5,
    enabled: true,
    bannedCovenants: ['炎'],
    bannedOperators: ['砾'],
    productMode: 'full',
    prefs: { autoTriple: false, autoTrackBoardNonGold: false, stopOnGold: false },
    userState: {
      customEntries: [
        { id: 'char_1035_wisdel', kind: 'operator', name: '维什戴尔', tier: 6, mode: 'key' },
        { id: 'char_237_gravel', kind: 'operator', name: '砾', tier: 1, mode: 'track' },
        { id: 'char_1014_nearl2', kind: 'operator', name: '耀骑士临光', tier: 5, mode: 'hold' },
        { id: 'trap_custom_1', kind: 'equip', name: '「突击手徽章」★', tier: 2, mode: 'track' },
      ],
      mutedIds: [],
      covenants: ['炎', '不屈'],
      presets: [],
      compOverrides: {},
    },
  });
  assert.deepEqual(freestylePayload.coreNames, ['维什戴尔']);
  assert.equal(freestylePayload.transitionNames.includes('砾'), false, 'banned custom operator must be excluded');
  assert.deepEqual(freestylePayload.holdNames, ['耀骑士临光']);
  assert.deepEqual(freestylePayload.equipNames, ['突击手徽章']);
  assert.ok(freestylePayload.bannedNames.includes('砾'), 'bannedNames includes explicit banned operator');
  assert.ok(freestylePayload.bannedNames.length > 1, 'bannedNames expands operators blocked by bannedCovenants');
  assert.ok(freestylePayload.covenantNames.length > 0, 'unbanned custom covenant 不屈 expands into covenantNames');
  assert.equal(freestylePayload.autoTriple, false);
  assert.equal(freestylePayload.autoTrackBoardNonGold, false);
  assert.equal(freestylePayload.stopOnGold, false);

  // 2c. Lite 纯净版强制忽略 comp，只响应玩家自由定目标
  const litePayload = buildAndroidShopTargetsPayload({
    comp: seq1Comp,
    round: 8,
    enabled: true,
    productMode: 'telemetry',
    prefs: { autoTriple: true, autoTrackBoardNonGold: false, stopOnGold: true },
    userState: {
      customEntries: [{ id: 'char_1035_wisdel', kind: 'operator', name: '维什戴尔', tier: 6, mode: 'key' }],
      mutedIds: [],
      covenants: [],
      presets: [],
      compOverrides: {},
    },
  });
  assert.deepEqual(litePayload.coreNames, ['维什戴尔']);
  assert.equal(litePayload.autoTrackBoardNonGold, false);
  assert.deepEqual(litePayload.equipNames, []);

  // 3. parseHudPrefsJson 新增 shopHighlight / cutoutMarginPct / v3.2.6 校准与诊断字段解析
  const defaultHud = parseHudPrefsJson('{}');
  assert.equal(defaultHud.shopHighlight, true);
  assert.equal(defaultHud.cutoutMarginPct, -1);
  assert.equal(defaultHud.calibration.uiScalePct, 100);
  assert.equal(defaultHud.calibration.cutoutMode, -1);

  const customHud = parseHudPrefsJson(JSON.stringify({
    shopHighlight: false,
    cutoutMarginPct: 6,
    calUiScale: 94,
    calLeftX: 16,
    calLeftY: -12,
    calShopX: -8,
    calShopY: 10,
    calShopScale: 106,
    calCutoutMode: 1,
    screenWidth: 2400,
    screenHeight: 1080,
    cutoutLeft: 108,
    cutoutRight: 0,
    autoInsetLocked: true,
    targetCount: 9,
  }));
  assert.equal(customHud.shopHighlight, false);
  assert.equal(customHud.cutoutMarginPct, 6);
  assert.equal(customHud.calibration.uiScalePct, 94);
  assert.equal(customHud.calibration.leftOffsetXRef, 16);
  assert.equal(customHud.calibration.shopScalePct, 106);
  assert.equal(customHud.calibration.cutoutMode, 1);
  assert.equal(customHud.diagnostics.screenWidth, 2400);
  assert.equal(customHud.diagnostics.cutoutLeft, 108);
  assert.equal(customHud.diagnostics.autoInsetLocked, true);
  assert.equal(customHud.diagnostics.targetCount, 9);

  const clampedHud = parseHudPrefsJson(JSON.stringify({ cutoutMarginPct: 99, calUiScale: 50, calShopScale: 200 }));
  assert.equal(clampedHud.cutoutMarginPct, 12);
  assert.equal(clampedHud.calibration.uiScalePct, 90);
  assert.equal(clampedHud.calibration.shopScalePct, 115);
});

test('悬浮抽屉移除扫盟约入口、禁选红标激活、分档评分胶囊与未抓包提示条', async () => {
  const { default: MobileApp } = await import('./MobileApp');

  const withOverlayEnv = <T,>(
    captureBridge: unknown,
    sessionOverride: unknown,
    fn: () => T,
  ): T => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).window = {
      location: { search: '?mobile=1&overlay=1' },
      PRTSOverlay: {
        updateStripV2: () => {},
        getHudPrefsJson: () => JSON.stringify({ shopHighlight: true, cutoutMarginPct: -1 }),
        collapseDrawer: () => {},
      },
      ...(captureBridge !== undefined ? { PRTSCapture: captureBridge } : {}),
    };
    const sessionStr = sessionOverride ? JSON.stringify(sessionOverride) : null;
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (key: string) => (key === MOBILE_SESSION_KEY ? sessionStr : null),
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
  };

  const makeCaptureBridge = (running: boolean) => ({
    getState: () => JSON.stringify({
      running,
      status: running ? 'running' : 'idle',
      message: '',
      packets: 0,
      messages: 0,
      matchSerial: 0,
      round: 0,
      phase: '',
      selfSeat: 0,
      selfHp: 0,
      bossHp: 0,
      bossTotalDamage: 0,
      bansConfirmed: false,
      bannedCovenants: [],
      forecastRound: 0,
      forecastEnemies: [],
      forecastText: '',
      leak: { round: 0, totalLeaks: 0, assistKills: 0, uncoveredLeaks: 0, summary: '', enemies: [] },
      updatedAt: 0,
    }),
    isRunning: () => running,
    start: () => {},
    stop: () => {},
    reset: () => {},
  });

  // 1. 换阵面板 + 有 Ban + 未开启抓包
  const bannedSession = mobileReducer(emptySession(), { type: 'ban', group: 'bannedCovenants', name: '炎' });
  const pickerHtml = withOverlayEnv(makeCaptureBridge(false), bannedSession, () =>
    renderToStaticMarkup(createElement(MobileApp, { initialOvPickerOpen: true, initialOvPickerPool: 's0' })),
  );
  assert.match(pickerHtml, /返回跟打/);
  assert.doesNotMatch(pickerHtml, /扫盟约|m-ov-tabs|m-ov-body|本回合跟打/);
  assert.match(pickerHtml, /class="m-ov-picker-chip is-ban-active"[^>]*>.*禁选\(1\)/);
  assert.match(pickerHtml, /m-score-badge is-tier-(?:s|a|b|c)/);
  assert.match(pickerHtml, /class="m-ov-capture-banner"/);
  assert.match(pickerHtml, /未开启本机抓包/);
  assert.match(pickerHtml, /开启抓包/);

  // 2. 无 Ban 且已开启抓包 -> 禁选(0) 不带 is-ban-active，且不显示未抓包提示条
  const runningHtml = withOverlayEnv(makeCaptureBridge(true), emptySession(), () =>
    renderToStaticMarkup(createElement(MobileApp, { initialOvPickerOpen: true, initialOvPickerPool: 's0' })),
  );
  assert.doesNotMatch(runningHtml, /扫盟约/);
  assert.match(runningHtml, /class="m-ov-picker-chip"[^>]*>禁选\(0\)/);
  assert.doesNotMatch(runningHtml, /m-ov-picker-chip is-ban-active/);
  assert.doesNotMatch(runningHtml, /m-ov-capture-banner/);
  assert.doesNotMatch(runningHtml, /m-ov-tabs|m-ov-body|自定义描框库/);
  const guideHtml = withOverlayEnv(makeCaptureBridge(true), emptySession(), () =>
    renderToStaticMarkup(createElement(MobileApp, {})),
  );
  assert.match(guideHtml, /自定义描框库/);
  assert.doesNotMatch(guideHtml, /m-ov-picker-sheet/);
  assert.match(runningHtml, /打开商店描框目标库/);
});

test('收球两个开关按原生回执各自保留，旧版没有接口就不显示', () => {
  const defaults = parseHudPrefsJson(undefined);
  assert.equal(defaults.showLeftWhenCollapsed, true);
  assert.equal(defaults.showShopWhenCollapsed, true);
  const bridge = { getHudPrefsJson: () => '{}', setShowLeftWhenCollapsed() {}, setShowShopWhenCollapsed() {} };
  const refresh = () => {};
  assert.equal(renderToStaticMarkup(createElement(CollapsedFrameControls, {
    bridge: { getHudPrefsJson: bridge.getHudPrefsJson }, prefs: defaults, refresh,
  })), '');
  for (const left of [true, false]) for (const shop of [true, false]) {
    const raw = JSON.stringify({ showLeftWhenCollapsed: left, showShopWhenCollapsed: shop, legacyBall: false,
      leftMode: 'off', shopHighlight: false });
    const prefs = parseHudPrefsJson(raw);
    const after = mergeHudReceipt(prefs, { showLeftWhenCollapsed: !left, legacyBall: true, leftMode: 'auto', shopHighlight: true }, raw);
    assert.equal(after.legacyBall, false);
    assert.equal(after.showLeftWhenCollapsed, left);
    assert.equal(after.showShopWhenCollapsed, shop);
    const partial = mergeHudReceipt(after, { showShopWhenCollapsed: !shop }, undefined);
    assert.equal(partial.leftMode, 'off');
    assert.equal(partial.shopHighlight, false);
    assert.equal(partial.showLeftWhenCollapsed, left);
    assert.equal(partial.showShopWhenCollapsed, !shop);
    const html = renderToStaticMarkup(createElement(CollapsedFrameControls, { bridge, prefs, refresh }));
    assert.ok(html.includes(`aria-label="收球后保留左框" aria-pressed="${left}"`));
    assert.ok(html.includes(`aria-label="收球后保留商店框" aria-pressed="${shop}"`));
  }
});

const hudSnapshot = {
  leftPositionLocked: false, shopPositionLocked: false, shopHighlight: false, cutoutMarginPct: 6, calCutoutMode: 1,
  calUiScale: 100, calLeftX: 16, calLeftY: -12, calLeftScale: 98, calShopX: -8, calShopY: 10, calShopScale: 106,
  leftMode: 'bonds', leftStyle: 'frosted', widePanel: true, autoInsetLocked: true, screenWidth: 2400, screenHeight: 1080,
  leftFitScale: 95, shopFitScale: 0, calibrationReady: true, canUndoLeft: true, canUndoShop: false, calibrationNotice: '',
};

test('安卓 HUD 增量保留两框微调，识别比例、已锁标准和撤销资格互不串框', () => {
  const before = parseHudPrefsJson(JSON.stringify(hudSnapshot));
  assert.equal(before.supportsLeftPositionLock, true);
  assert.equal(before.calibration.leftScalePct, 98);
  assert.equal(calibrationFrame(before, 'left', true).status, '自动对齐 · 95%');
  assert.equal(calibrationFrame(before, 'shop', true).status, '标准对齐');
  const locked = parseHudPrefsJson({ shopPositionLocked: true, canUndoShop: true, calibrationNotice: '已锁定' }, before.theme, before);
  assert.deepEqual(locked.calibration, { ...before.calibration, shopPositionLocked: true });
  assert.equal(calibrationFrame(locked, 'shop', true).status, '已锁定 · 100%');
  assert.equal(locked.diagnostics.canUndoLeft, true);
  assert.equal(locked.diagnostics.canUndoShop, true);
  assert.equal(locked.diagnostics.calibrationNotice, '已锁定');
  const adjusted = parseHudPrefsJson('{"calShopX":-4,"leftFitScale":0,"canUndoLeft":false,"calibrationNotice":""}', locked.theme, locked);
  assert.deepEqual(adjusted.calibration, { ...locked.calibration, shopOffsetXRef: -4 });
  assert.equal(adjusted.cutoutMarginPct, 6);
  assert.equal(adjusted.shopHighlight, false);
  assert.equal(adjusted.supportsLeftPositionLock, true);
  assert.equal(adjusted.diagnostics.calibrationNotice, '');
  assert.equal(calibrationFrame(adjusted, 'left', true).status, '标准对齐');
  assert.equal(calibrationFrame(adjusted, 'left', true).canUndo, false);
  assert.equal(calibrationFrame(adjusted, 'shop', true).canUndo, true);
  assert.deepEqual(parseHudPrefsJson({ shopPositionLocked: 'false', leftPositionLocked: 1, calLeftScale: '90',
    leftFitScale: Infinity, canUndoLeft: 'true', calibrationNotice: {}, calibrationReady: 0 }, adjusted.theme, adjusted), adjusted);
  assert.equal(parseHudPrefsJson({ calLeftScale: 45 }).calibration.leftScalePct, 85);
  assert.equal(parseHudPrefsJson({ calLeftScale: 160 }).calibration.leftScalePct, 115);
  const waiting = parseHudPrefsJson({ calibrationReady: false }, before.theme, before);
  assert.equal(calibrationFrame(waiting, 'left', true).status, '等待游戏');
  assert.equal(calibrationFrame(waiting, 'left', false).status, '打开悬浮窗');
});

test('安卓框位状态：未锁时手动 UI 优先，撤销恢复的锁使用独立物理基准', () => {
  const manual = parseHudPrefsJson({ ...hudSnapshot, calUiScale: 93, leftFitScale: 90, shopFitScale: 95 });
  const auto = parseHudPrefsJson({ calUiScale: 100 }, manual.theme, manual);
  const locks = { leftPositionLocked: true, shopPositionLocked: true };
  const manualLocked = parseHudPrefsJson(locks, manual.theme, manual);
  const autoLocked = parseHudPrefsJson(locks, auto.theme, auto);
  for (const [target, fit] of [['left', 90], ['shop', 95]] as const) {
    assert.equal(calibrationFrame(manual, target, true).status, '手动缩放 · 93%');
    assert.equal(calibrationFrame(manual, target, true).fit, fit);
    assert.equal(calibrationFrame(manualLocked, target, true).status, `已锁定 · ${fit}%`);
    assert.equal(calibrationFrame(auto, target, true).status, `自动对齐 · ${fit}%`);
    assert.equal(calibrationFrame(autoLocked, target, true).status, `已锁定 · ${fit}%`);
  }
  const waiting = parseHudPrefsJson({ calibrationReady: false, shopFitScale: 0 }, manual.theme, manual);
  assert.equal(calibrationFrame(waiting, 'left', true).status, '等待游戏');
  assert.equal(calibrationFrame(waiting, 'shop', false).status, '打开悬浮窗');
  const standardLock = parseHudPrefsJson(locks, waiting.theme, waiting);
  assert.equal(calibrationFrame(standardLock, 'shop', true).fit, 0);
  assert.equal(calibrationFrame(standardLock, 'shop', true).status, '已锁定 · 93%');
});

test('安卓暂估对齐不伪造已识别，换屏后拒绝延迟的偏移、锁和重置', () => {
  const live = { ...hudSnapshot, calibrationScreen: 'A', shopHintScale: 94 };
  const prefs = parseHudPrefsJson(live);
  const frame = calibrationFrame(prefs, 'shop', true);
  assert.equal(frame.fit, 0);
  assert.equal(frame.status, '暂估对齐 · 94%');
  for (const invalid of [89, 92.5, 101, '94']) {
    assert.equal(parseHudPrefsJson({ leftFitScale: invalid }, prefs.theme, prefs).diagnostics.leftFitScale, 0);
  }
  const sent: unknown[] = [];
  const bridge = { getHudPrefsJson: () => JSON.stringify(live), setOverlayCalibration: (json: string) => sent.push(JSON.parse(json)) };
  const send = (patch: AndroidCalibrationPatch) => sendCalibrationPatch(bridge, prefs, true, patch);
  assert.equal(send({ shopPositionLocked: true }), false);
  assert.equal(send({ cutoutMarginPct: 4 }), true);
  live.calibrationScreen = 'B';
  assert.equal(send({ leftPositionLocked: true }), false);
  assert.equal(send({ shopOffsetXRef: 9 }), false);
  assert.equal(send({ resetCalibration: 'shop' }), false);
  assert.equal(send({ pickTarget: 'left' }), false);
  assert.deepEqual(sent, [{ cutoutMarginPct: 4, expectedScreen: 'A' }]);
});

test('安卓悬浮窗两帧唤醒：合并重复通知，恢复合成提示后 resize，卸载取消待执行帧', () => {
  const globals = globalThis as Record<string, unknown>;
  const previous = { window: globals.window, document: globals.document };
  const events = new EventTarget();
  const root = { style: { willChange: 'auto' } };
  const frames = new Map<number, () => void>();
  let next = 0, resized = 0;
  const tick = () => {
    const scheduled = [...frames.values()];
    frames.clear();
    for (const run of scheduled) run();
  };
  try {
    globals.window = Object.assign(events, {
      requestAnimationFrame(run: () => void) { frames.set(++next, run); return next; },
      cancelAnimationFrame(id: number) { frames.delete(id); },
    });
    globals.document = { getElementById: (id: string) => id === 'root' ? root : null };
    const dispose = listenForDrawerWake();
    events.addEventListener('resize', () => { resized++; });
    events.dispatchEvent(new CustomEvent('prts-overlay-expanded', {
      detail: { round: 5, manualStepped: false, stripTab: 'guide', hasComp: true },
    }));
    events.dispatchEvent(new CustomEvent('prts-overlay-wake', { detail: null }));
    assert.equal(frames.size, 1);
    tick();
    assert.equal(root.style.willChange, 'opacity');
    assert.equal(resized, 0);
    tick();
    assert.equal(root.style.willChange, 'auto');
    assert.equal(resized, 1);
    events.dispatchEvent(new CustomEvent('prts-overlay-wake', { detail: null }));
    tick();
    dispose();
    assert.equal(root.style.willChange, 'auto');
    assert.equal(frames.size, 0);
    events.dispatchEvent(new CustomEvent('prts-overlay-expanded'));
    assert.equal(frames.size, 0);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globals[key]; else globals[key] = value;
    }
  }
});

test('安卓原生契约：只发单框指令；标准锁必须确认，画面变化阻止旧请求，取点仅在悬浮窗', () => {
  const sent: unknown[] = [];
  const live = { ...hudSnapshot, calUiScale: 93 };
  const bridge = { getHudPrefsJson: () => JSON.stringify(live), setOverlayCalibration: (json: string) => sent.push(JSON.parse(json)) };
  const prefs = parseHudPrefsJson(bridge.getHudPrefsJson());
  const send = (patch: AndroidCalibrationPatch, overlay = true) => sendCalibrationPatch(bridge, prefs, overlay, patch);
  assert.equal(send({ shopPositionLocked: true }), false);
  assert.equal(send({ leftPositionLocked: true, confirmStandard: true }), false);
  assert.equal(send({ pickTarget: 'left' }, false), false);
  assert.equal(send({ undoCalibration: 'shop' }), false);
  live.calibrationReady = false;
  assert.equal(send({ leftPositionLocked: true }), false);
  assert.equal(send({ shopPositionLocked: true, confirmStandard: true }), false);
  assert.equal(send({ pickTarget: 'shop' }), false);
  live.calibrationReady = true;
  live.shopFitScale = 90;
  assert.equal(send({ shopPositionLocked: true, confirmStandard: true }), false);
  live.shopFitScale = 0;
  assert.deepEqual(sent, []);
  const valid: AndroidCalibrationPatch[] = [
    { leftScalePct: 102 }, { shopOffsetXRef: -4 }, { leftPositionLocked: true }, { shopPositionLocked: true, confirmStandard: true },
    { pickTarget: 'left' }, { pickTarget: 'shop' }, { resetCalibration: 'shop' }, { undoCalibration: 'left' },
  ];
  for (const patch of valid) assert.equal(send(patch), true);
  const legacyBridge = {
    ...bridge, getAlignmentStatus: () => 'idle', requestAlignment() { assert.fail('手动取点不应请求授权'); },
    getHudPrefsJson: () => JSON.stringify({ ...live, calibrationScreen: '2400x1080', manualPointPick: true, calibrationPick: '' }),
  };
  const shown = parseHudPrefsJson(legacyBridge.getHudPrefsJson());
  assert.equal(sendCalibrationPatch(legacyBridge, shown, true, { pickTarget: 'shop' }), true);
  live.calibrationReady = false;
  assert.equal(send({ leftPositionLocked: false }), true);
  assert.deepEqual(sent, [...valid, { pickTarget: 'shop', expectedScreen: '2400x1080' }, { leftPositionLocked: false }]);
  assert.deepEqual(resetCalibrationPatch(true, true), DEFAULT_ANDROID_OVERLAY_CALIBRATION);
});

test('安卓原生回执：拒绝、异步旧通知不伪造成功；无全量时接收原生增量', () => {
  const current = { ...hudSnapshot, calibrationNotice: '请先确认标准位置' };
  const bridge = { getHudPrefsJson: () => JSON.stringify(current), setOverlayCalibration() {} };
  const prefs = parseHudPrefsJson(hudSnapshot);
  assert.equal(sendCalibrationPatch(bridge, prefs, true, { shopPositionLocked: true, confirmStandard: true }), true);
  const denied = mergeHudReceipt(prefs, undefined, bridge.getHudPrefsJson());
  assert.equal(denied.calibration.shopPositionLocked, false);
  assert.equal(denied.diagnostics.calibrationNotice, '请先确认标准位置');
  current.leftPositionLocked = true;
  current.calLeftScale = 107;
  current.calibrationNotice = '';
  const accepted = mergeHudReceipt(denied, { leftPositionLocked: false, calLeftScale: 93 }, bridge.getHudPrefsJson());
  assert.equal(accepted.calibration.leftPositionLocked, true);
  assert.equal(accepted.calibration.leftScalePct, 107);
  assert.equal(accepted.diagnostics.calibrationNotice, '');
  const unlocked = mergeHudReceipt(accepted, '{"leftPositionLocked":false}', '{bad');
  assert.deepEqual(unlocked.calibration, { ...accepted.calibration, leftPositionLocked: false });
});

test('安卓旧桥按布尔能力降级：不提交左框缩放、锁、命令或确认位，保留原商店锁', () => {
  const sent: unknown[] = [];
  for (const value of [undefined, null, 0, 'false']) {
    const old = parseHudPrefsJson({ ...hudSnapshot, leftPositionLocked: value });
    assert.equal(old.supportsLeftPositionLock, false);
    assert.equal(sendCalibrationPatch({ setOverlayCalibration: json => sent.push(json) }, old, true, { leftScalePct: 105 }), false);
    assert.equal(sendCalibrationPatch({ setOverlayCalibration: json => sent.push(json) }, old, true, { resetCalibration: 'left' }), false);
  }
  const { leftPositionLocked, leftScalePct, shopPositionLocked, ...legacy } = DEFAULT_ANDROID_OVERLAY_CALIBRATION;
  assert.deepEqual(resetCalibrationPatch(false), legacy);
  assert.deepEqual(resetCalibrationPatch(true), { ...legacy, shopPositionLocked });
  const old = { shopPositionLocked: false, screenWidth: 2400, screenHeight: 1080, autoInsetLocked: true };
  const bridge = { getHudPrefsJson: () => JSON.stringify(old), setOverlayCalibration: (json: string) => sent.push(JSON.parse(json)) };
  assert.equal(sendCalibrationPatch(bridge, parseHudPrefsJson(old), true, { shopPositionLocked: true }), true);
  assert.deepEqual(sent, [{ shopPositionLocked: true }]);
});

test('手动两点校准：活动取点不重发，晚到的回执不能复活旧会话', () => {
  const ready = { ...hudSnapshot, manualPointPick: true, calibrationPick: '' };
  const current = { ...ready, calibrationPick: 'shop' };
  const before = parseHudPrefsJson(ready);
  const busy = mergeHudReceipt(before, ready, current);
  assert.equal(busy.diagnostics.calibrationPick, 'shop');
  assert.equal(sendCalibrationPatch({ getHudPrefsJson: () => JSON.stringify(current),
    setOverlayCalibration() { assert.fail('不得重复开启取点'); } }, before, true, { pickTarget: 'left' }), false);
  const done = mergeHudReceipt(busy, current, { ...ready, shopPositionLocked: true, canUndoShop: true, calShopX: -4 });
  assert.equal(done.diagnostics.calibrationPick, '');
  assert.equal(done.calibration.shopOffsetXRef, -4);
  assert.equal(done.calibration.shopPositionLocked, true);
  assert.equal(done.diagnostics.canUndoShop, true);
});

test('安卓两版描框库与实时页只有单个校准入口，主应用保留屏距与重置', async () => {
  const { MobileShopTargetSheet } = await import('./MobileShopTargetSheet');
  const { OverlayCutoutControls } = await import('./MobileCalibrationPanel');
  const controls = renderToStaticMarkup(createElement(OverlayCutoutControls, {
    onUpdateCalibration() {},
  }));
  assert.match(controls, />校准框位<\/button>/);
  assert.doesNotMatch(controls, /试框|8 秒|三步速校/);
  for (const productMode of ['full', 'telemetry'] as const) {
    const render = (raw: unknown, overlay: boolean, initialCalibrationOpen = true) => renderToStaticMarkup(
      createElement(MobileShopTargetSheet, {
        ...parseHudPrefsJson(raw), open: true, initialCalibrationOpen, productMode, overlay, enabled: true,
        onToggleEnabled() {}, onClose() {}, onSetCutoutMarginPct() { assert.fail('渲染不得写入屏距'); },
        onUpdateCalibration() { assert.fail('渲染不得写入校准'); },
      }));
    const compact = render(hudSnapshot, true, false);
    assert.equal(compact.match(/>校准框位<\/button>/g)?.length, 1);
    assert.match(compact, />自动<\/em>/);
    assert.doesNotMatch(compact, /mobile-shop-cal-drawer|试框|三步速校|calibration-guide|授权画面/);
    assert.match(render(hudSnapshot, true), /干员 \(/);
    const manual = render({ ...hudSnapshot, manualPointPick: true, calibrationPick: 'left' }, true);
    assert.match(manual, /disabled="" data-testid="mobile-shop-cal-toggle"/);
    const main = render({ ...hudSnapshot, calibrationReady: false }, false);
    assert.match(main, /请在游戏悬浮窗内点「校准框位」/);
    assert.match(main, /重置默认/);
    assert.match(main, /<details[^>]*><summary[^>]*>屏距微调/);
    assert.doesNotMatch(main, /确认全部重置|试框|授权画面/);
    assert.match(main, />撤销左框调整<\/button>/);
    assert.doesNotMatch(main, />撤销商店调整<\/button>/);
    for (const [leftPositionLocked, shopPositionLocked, label] of [
      [false, false, '自动'], [true, false, '仅左锁'], [false, true, '仅店锁'], [true, true, '已锁'],
    ] as const) {
      const raw = { ...hudSnapshot, leftPositionLocked, shopPositionLocked, leftFitScale: 0, calibrationReady: false };
      const entry = renderToStaticMarkup(createElement(OverlayCutoutControls, {
        ...parseHudPrefsJson(raw), onUpdateCalibration() {},
      }));
      for (const html of [render(raw, true), entry]) assert.ok(html.includes(`>${label}</em>`), label);
      const panel = render(raw, false);
      assert.equal(panel.includes('左框恢复自动'), leftPositionLocked);
      assert.equal(panel.includes('商店框恢复自动'), shopPositionLocked);
      assert.ok(panel.indexOf('屏距微调') < panel.indexOf('重置默认'));
    }
  }
});

test('原生 Android 校准诊断与导出白名单共用样例，不把标准锁当成视觉识别', async () => {
  const { diagnosticDocument } = await import('../shared/OverlayDiagnosticButton');
  const raw = JSON.parse(readFileSync(new URL('../../android/tests/com/prts/stronghold/mobile/overlay-diagnostic.json', import.meta.url), 'utf8'));
  const html = diagnosticDocument({ ...raw, path: 'private-path', playerName: 'private-name' }, true);
  for (const text of ['画面 2400 × 1080', '左右边距 115 / 115 px', '挖孔左右边距 80 / 0 px', '挖孔模式 -1',
    '手动边距 自动', '旋转 1', '全局缩放 93%', '左框锁定 是', '左框基准 93%', '左框微调 X 12 / Y -9 / 103%',
    '商店锁定 否', '商店基准 93%', '商店检测 97%', '商店左右边距 31 / 67 px', '商店微调 X -11 / Y 4 / 99%']) {
    assert.ok(html.includes(text), text);
  }
  assert.doesNotMatch(html, /左框检测|private-/);
  const invalid = diagnosticDocument({ ...raw, rotation: 4, leftLocked: true, shopCal: [0, -121, 100] }, true);
  assert.doesNotMatch(invalid, /旋转|左框锁定|商店微调/);
});

test('两版安卓校准不单列授权入口，渲染不触发系统授权', async () => {
  const { MobileShopTargetSheet } = await import('./MobileShopTargetSheet');
  const globals = globalThis as Record<string, unknown>;
  const prevWindow = globals.window;
  let prompts = 0;
  try {
    for (const productMode of ['full', 'telemetry'] as const) {
      const render = (cutoutMarginPct: number) => renderToStaticMarkup(createElement(MobileShopTargetSheet, {
        open: true, productMode, overlay: true, enabled: true, round: 4, cutoutMarginPct,
        onClose() {}, onToggleEnabled() {}, onSetCutoutMarginPct() {},
      }));
      globals.window = { location: { search: '?mobile=1&overlay=1' }, PRTSOverlay: {} };
      assert.doesNotMatch(render(-1), /授权画面校准/);
      globals.window = { location: { search: '?mobile=1&overlay=1' }, PRTSOverlay: {
        requestAlignment() { prompts++; }, getAlignmentStatus: () => 'idle',
      } };
      assert.doesNotMatch(render(-1), /授权画面校准/);
      assert.doesNotMatch(render(0), /授权画面校准/);
    }
    assert.equal(prompts, 0, 'render never requests MediaProjection');
  } finally {
    if (prevWindow === undefined) delete globals.window;
    else globals.window = prevWindow;
  }
});

test('MobileShopTargetSheet 完整版与 Lite 纯净版 SSR 渲染与零攻略泄漏校验', async () => {
  const { MobileShopTargetSheet } = await import('./MobileShopTargetSheet');
  const seq1Comp = { ...META_COMPS[0], seasonId: 'ACT3AUTOCHESS-V3_1_1' };

  const fullHtml = renderToStaticMarkup(createElement(MobileShopTargetSheet, {
    open: true,
    onClose: () => {},
    productMode: 'full',
    overlay: true,
    enabled: true,
    onToggleEnabled: () => {},
    comp: seq1Comp,
    round: 6,
    bannedCovenants: ['炎'],
    bannedOperators: [],
    cutoutMarginPct: 0,
    onSetCutoutMarginPct: () => {},
  }));
  assert.match(fullHtml, /商店描框库/);
  assert.match(fullHtml, /差1追金/);
  assert.match(fullHtml, /aria-pressed="true"[^>]*><svg[^]*?<\/svg><span>盯场上未精锐<\/span>/);
  assert.match(fullHtml, /精锐后停框/);
  assert.match(fullHtml, /data-testid="mobile-shop-cutout-row"/);
  assert.match(fullHtml, /0%无占位/);
  assert.match(fullHtml, /干员 \(/);
  assert.match(fullHtml, /装备 \(/);
  assert.match(fullHtml, /凑盟约 \(/);
  assert.match(fullHtml, new RegExp(seq1Comp.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const liteHtml = renderToStaticMarkup(createElement(MobileShopTargetSheet, {
    open: true,
    onClose: () => {},
    productMode: 'telemetry',
    overlay: true,
    enabled: true,
    onToggleEnabled: () => {},
    comp: seq1Comp,
    round: 6,
  }));
  assert.match(liteHtml, /自由选牌/);
  assert.match(liteHtml, /盯场上未精锐/);
  assert.doesNotMatch(liteHtml, new RegExp(seq1Comp.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'Lite mode must never leak Full comp title');
});

test('MobileShopTargetSheet 与 buildAndroidShopTargetsPayload 支持盟约单张排除且取消盟约规避跟打与手动干员', async () => {
  const { buildAndroidShopTargetsPayload, MobileShopTargetSheet } = await import('./MobileShopTargetSheet');
  const { createEmptyShopTargetUserState } = await import('../desktop/shopTargetStore');

  const userState = {
    ...createEmptyShopTargetUserState(),
    customEntries: [{ id: 'char_4066_highmo', kind: 'operator' as const, name: '海沫', tier: 3, mode: 'track' as const }],
    covenants: ['灵巧'],
    covenantExcludedIds: ['char_193_frostl'],
  };
  const payload = buildAndroidShopTargetsPayload({
    productMode: 'telemetry',
    round: 4,
    enabled: true,
    userState,
    bannedOperators: ['陨星'],
  });
  assert.ok(payload.transitionNames.includes('海沫'), 'manual 海沫 stays in transitionNames');
  assert.ok(payload.covenantNames.includes('卡达'), 'unbanned 灵巧 operator 卡达 included in covenantNames');
  assert.equal(payload.covenantNames.includes('霜叶'), false, 'excluded 霜叶 omitted from Android covenantNames');
  assert.equal(payload.covenantNames.includes('陨星'), false, 'banned 陨星 omitted from Android covenantNames');

  // Unchecking 灵巧 preserves manual 海沫
  const afterUncheck = buildAndroidShopTargetsPayload({
    productMode: 'telemetry',
    round: 4,
    enabled: true,
    userState: { ...userState, covenants: [], covenantExcludedIds: [] },
  });
  assert.ok(afterUncheck.transitionNames.includes('海沫'), 'manual 海沫 survives unchecking 灵巧');
  assert.deepEqual(afterUncheck.covenantNames, []);

  // SSR render in MobileShopTargetSheet displays is-covenant highlight on unbanned 灵巧 operators
  const storageMap = new Map<string, string>();
  const origLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)); },
    removeItem: (k: string) => { storageMap.delete(k); },
    clear: () => { storageMap.clear(); },
  };
  try {
    storageMap.set('prts:shop-targets:v1', JSON.stringify(userState));
    const html = renderToStaticMarkup(createElement(MobileShopTargetSheet, {
      open: true,
      onClose: () => {},
      productMode: 'telemetry',
      overlay: true,
      enabled: true,
      onToggleEnabled: () => {},
      round: 4,
      bannedOperators: ['陨星'],
    }));
    assert.match(html, /is-sel is-covenant/);
    assert.match(html, /凑·灵巧/);
    assert.match(html, /data-covenant-excluded="1"/);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = origLocalStorage;
  }
});

test('Android Full/Lite 第12回合凑炎包含老鲤且不受校准共享状态影响', async () => {
  const { buildAndroidShopTargetsPayload } = await import('./MobileShopTargetSheet');
  const { createEmptyShopTargetUserState } = await import('../desktop/shopTargetStore');
  for (const productMode of ['full', 'telemetry'] as const) {
    const payload = buildAndroidShopTargetsPayload({ productMode, round: 12, enabled: true,
      userState: { ...createEmptyShopTargetUserState(), covenants: ['炎'] }, bannedOperators: [] });
    assert.equal(payload.covenantNames.length, 25);
    assert.ok(payload.covenantNames.includes('老鲤'));
  }
});
