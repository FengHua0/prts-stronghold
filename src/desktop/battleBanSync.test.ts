// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { mergePacketBanFields, OcrReceiptGuard, packetBanFields, samePacketSession } from './banSyncEvidence';
import {
  applyManualGuideRound,
  catchUpGuideRoundOnExpand,
  decideBanSyncAction,
  deriveBanScanDisplay,
  evaluateOcrSyncTransition,
  isUnverifiedAutoScanningState,
  normalizeBanSignature,
  readLightBattleSyncMeta,
  reconcileLiveGuideRound,
  reducePacketIntoBanSyncState,
  resolvePacketSyncSnapshot,
  sanitizeDesktopOcrMessage,
  upgradeLegacySoloOcrState,
  type BattleBanSyncState,
  type CurrentGuideSyncState,
} from './battleBanSync';
import { readBattleReport } from './battleReportData';
import type { CovenantOcrState, HotUpdateState } from './battleReports';
import { demoReport } from './demo/battleReportFixture';
import { shouldAutoPromptHotUpdate } from '../utils/hotUpdatePrompt';

test('同局禁选的缺项、局部回填、明确零禁选和未知字段分开处理', () => {
  const absent = packetBanFields(null, [], []);
  assert.deepEqual(absent, {});
  assert.deepEqual(packetBanFields({ banned_bonds: ['unknown'], banned_operators: [null] }, [], []), {});
  const zero = packetBanFields({ banned_bonds: [], banned_operators: [] }, [], []);
  assert.deepEqual(zero, { covenants: [], operators: [] });
  assert.deepEqual(packetBanFields({ bans_confirmed: false, banned_bonds: [], banned_operators: [] }, [], []), {});
  const first = packetBanFields({ bans_confirmed: false }, ['炎'], []);
  const second = mergePacketBanFields(first, packetBanFields({ bans_confirmed: false }, [], ['拜松']));
  assert.deepEqual(second, { covenants: ['炎'], operators: ['拜松'], confirmed: false });
  assert.deepEqual(mergePacketBanFields(second, zero), second);
  const authoritative = packetBanFields({ bans_confirmed: true, banned_bonds: [], banned_operators: [] }, [], []);
  assert.deepEqual(mergePacketBanFields(second, authoritative), { confirmed: true, ...zero });
  assert.deepEqual(mergePacketBanFields(authoritative, first), authoritative);
  assert.ok(samePacketSession('1:live', '1:99') && samePacketSession('1:0', '1:99'));
  assert.ok(!samePacketSession('1:99', '2:99') && !samePacketSession('1:99', '1:100'));
  const report = { players: {}, rounds: {}, battle_config: { bans_confirmed: true, banned_bonds: [], banned_operators: [] } };
  const r0 = resolvePacketSyncSnapshot({ report, status: 'listening', reportRun: 2 });
  assert.ok(r0.hasLivePacketMatch && r0.banFields?.confirmed);
  assert.equal(resolvePacketSyncSnapshot({ report, status: 'listening', reportRun: 2, reportEnded: true }).matchKey, '');
});

test('同局补包保留人工增删，恢复可信空结果可清空两类，恢复不触发换阵', () => {
  const guide: CurrentGuideSyncState = {
    stage: 'detail', currentRound: 6, matchSyncId: '3:0', matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎'], bannedOperators: ['拜松'] },
    manualAddedCovenants: ['不屈'], manualRemovedCovenants: ['炎'],
    manualAddedOperators: ['霜叶'], manualRemovedOperators: ['拜松'],
  };
  const packet = { matchKey: '3:9', source: 'packet' as const, liveRound: 1, sameMatch: true, resolved: true,
    bannedCovenants: ['炎', '精准'], bannedOperators: ['拜松', '砾'] };
  const updated = decideBanSyncAction(packet, guide);
  assert.equal(updated.resetCompAndRound, false);
  assert.deepEqual(updated.nextBanState, { bannedCovenants: ['精准', '不屈'], bannedOperators: ['砾', '霜叶'] });
  const restored = decideBanSyncAction({ ...packet, manualResync: true, bannedCovenants: [], bannedOperators: [] }, guide);
  assert.deepEqual(restored.nextBanState, { bannedCovenants: [], bannedOperators: [] });
  assert.equal(restored.nextStage, 'detail');
});

test('同一识别请求的通知与回执只消费一次，重置、抢占与过期推送不回灌', () => {
  const guard = new OcrReceiptGuard();
  const scan: CovenantOcrState = { id: '1', status: 'scanning', source: 'manual', requestSeq: 42,
    complete: false, bannedCovenants: [], seenCovenants: [], missingCovenants: [], message: '' };
  assert.ok(guard.accept(scan, 'event'));
  assert.ok(guard.accept({ ...scan, status: 'ready' }, 'event'));
  assert.ok(!guard.accept({ ...scan, status: 'ready' }, 'reply'));
  const seq = guard.beginManual();
  assert.ok(guard.accept({ ...scan, id: '2', requestSeq: 43 }, 'event'));
  guard.invalidate();
  assert.notEqual(seq, guard.version);
  assert.ok(!guard.accept({ ...scan, id: '2', status: 'ready', requestSeq: 43 }, 'event'));
  assert.ok(!guard.accept({ ...scan, id: '3', status: 'ready', requestSeq: 41 }, 'event'));
  assert.ok(guard.accept({ ...scan, id: '4', source: 'clipboard', requestSeq: 44 }, 'event'));
  assert.ok(guard.accept({ ...scan, id: '4', status: 'ready', source: 'clipboard', requestSeq: 44 }, 'reply'));
});

// 离屏真实 React。仅注入合成协议和 OCR 桥，不访问系统剪贴板、游戏窗口或真实战报。
test('禁选接收器在窗口、剪贴板、快捷键、回填和换局竞态下保持同一生效结果', () => {
  const renderer = String.raw`
    import React, { act } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useBattleBanSync, decideBanSyncAction } from './battleBanSync';
    import { DesktopBanSync } from '../components/DesktopBanSync';
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.run = async () => {
      let pending, hydrate, listener, hook, feed = null, replies = 0;
      const history = [];
      const root = createRoot(document.getElementById('app'));
      const check = (ok, name) => { if (!ok) throw Error(name); };
      const clean = { id:'', status:'idle', source:'none', seenCovenants:[], bannedCovenants:[],
        bannedOperators:[], complete:false, message:'', missingCovenants:[] };
      const scan = (id, source='manual', props={}) => ({ ...clean, id, source, status:'incomplete',
        scanMode:'covenant_overview', bannedCovenants:['炎','坚守','不屈'], seenCovenants:['炎','坚守','不屈'], ...props });
      const packet = (match, round, config) => ({status:'listening', reportRun:1, npcapInstalled:true, report:{
        capture:{match, round, self:1}, players:{}, rounds:{[round]:{phase:'prep'}}, battle_config:config }});
      const known = { bans_confirmed:true, banned_bonds:['preciShip'], banned_operators:['砾'] };
      const read = async () => { replies++; return pending; };
      window.electronAPI = { covenantOcr: {
        onState: fn => { listener=fn; return () => { listener=null; }; },
        getState: () => new Promise(done => { hydrate=done; }),
        scanWindow: read, scanClipboard: read, setAutoPoll: async()=>clean, reset: async()=>clean,
      }};
      let guide = { matchSyncId:'', matchSyncSource:null, currentRound:1, stage:'detail',
        banState:{bannedCovenants:[], bannedOperators:[]} };
      const apply = value => {
        const action=decideBanSyncAction(value,guide);
        guide={...guide,matchSyncId:action.nextMatchSyncId,matchSyncSource:action.nextMatchSyncSource,
          banState:action.nextBanState,stage:action.nextStage};
        history.push(value);
      };
      function Probe() {
        hook=useBattleBanSync(apply,{externalFeed:feed});
        return <DesktopBanSync sync={hook.sync} currentBanned={guide.banState.bannedCovenants}
          currentBannedOperators={guide.banState.bannedOperators} onResync={hook.resync}
          onScanWindow={hook.scanWindow} onScanClipboard={hook.scanClipboard} onAcceptOcr={hook.acceptPreview}/>;
      }
      const render = next => act(async()=>{ feed=next; root.render(<Probe/>); });
      const emit = value => act(async()=>{ listener(value); });
      const send = value => act(async()=>{ pending=value; await (value.source==='clipboard' ? hook.scanClipboard() : hook.scanWindow()); });
      const names = () => guide.banState.bannedCovenants.join('/');
      const ops = () => guide.banState.bannedOperators.join('/');
      await render(null);
      await emit(scan('a','auto',{seenCovenants:['炎'],bannedCovenants:['炎'],requestSeq:1}));
      await act(async()=>{ hydrate(scan('old','manual')); });
      check(names()==='炎' && history.length===1,'late initial state');
      await emit(scan('b','auto',{status:'scanning',stageLabel:'补扫',requestSeq:2}));
      await emit(scan('a','auto',{restored:true,requestSeq:2,seenCovenants:['炎'],bannedCovenants:['炎']}));
      check(hook.sync.ocrStatus==='incomplete' && history.length===1,'probe rollback');
      await render(packet(0,1,known));
      check(names()==='精准' && ops()==='砾','authoritative snapshot');
      await render(packet(42,2,{}));
      guide.currentRound=2;
      const count=history.length;
      await send(scan('window'));
      await send(scan('clip','clipboard',{pageVerified:true}));
      await emit(scan('key','manual',{requestSeq:3,status:'scanning'}));
      await emit(scan('key','manual',{requestSeq:3,pageVerified:true}));
      await emit(scan('background','auto'));
      await render(packet(42,2,known));
      check(names()==='精准' && ops()==='砾' && hook.sync.syncSource==='packet' && guide.stage==='detail'
        && history.length===count,'shop false positive replaced protocol or cleared lineup');
      await render(packet(42,2,{bans_confirmed:true,banned_bonds:[],banned_operators:[]}));
      await send(scan('zero'));
      check(!names() && !ops() && hook.sync.syncSource==='packet','authoritative empty');
      guide.banState.bannedOperators=['砾'];
      await render(packet(42,2,{}));
      check(document.body.innerText.includes('恢复自动结果'),'restore empty hidden');
      await act(async()=>{ hook.resync(); });
      check(!names() && !ops(),'restore empty');
      await render(packet(43,1,{}));
      check(hook.sync.syncSource===null,'missing fields treated as confirmed');
      await send(scan('legacy','clipboard'));
      check(!names() && document.body.innerText.includes('采用本次识别'),'ambiguous old shell');
      await act(async()=>{ hook.acceptPreview(); });
      check(names()==='炎/坚守/不屈','manual approval');
      await render(packet(43,2,{bans_confirmed:false,banned_bonds:['preciShip']}));
      await send(scan('legacy-ops','manual',{scanMode:'banned_operators',seenCovenants:[],
        bannedCovenants:[],bannedOperators:['拜松']}));
      check(names()==='精准' && !ops() && hook.sync.ocrPreviewId==='legacy-ops','legacy operator preview');
      await act(async()=>{hook.acceptPreview();});
      check(names()==='精准' && ops()==='拜松','legacy operator approval changed protocol covenants');
      await send(scan('supplement','manual',{scanMode:'banned_operators',pageVerified:true,seenCovenants:[],
        bannedCovenants:[], bannedOperators:['砾']}));
      check(names()==='精准' && ops()==='砾','valid supplement');
      await render(packet(43,2,{...known,bans_confirmed:false}));
      check(hook.sync.packetPartial && document.body.innerText.includes('部分同步'),'partial packet was marked verified');
      await render(packet(43,2,known));
      check(!hook.sync.packetPartial && !document.body.innerText.includes('部分同步'),'full packet did not clear partial status');
      let finish;
      pending=new Promise(done=>{finish=done});
      let job;
      await act(async()=>{ job=hook.scanWindow(); });
      await emit(scan('late','manual',{requestSeq:4,status:'scanning'}));
      await render(packet(44,1,{}));
      const delayed=scan('late','manual',{requestSeq:4,pageVerified:true});
      await emit(delayed);
      await act(async()=>{finish(delayed); await job;});
      check(!names() && !ops() && hook.sync.syncSource===null,'previous match receipt');
      await render({status:'listening',report:null,reportRun:1});
      await send(scan('fallback','manual',{requestSeq:5}));
      check(names()==='炎/坚守/不屈' && hook.sync.syncSource==='ocr','no packet fallback');
      const n=history.length;
      await emit(scan('fallback','manual',{requestSeq:5}));
      check(history.length===n && replies>=6,'reply and event applied twice');
      await act(async()=>root.unmount());
      return 'ban-sync-ok';
    };
  `;
  const work = resolve('work');
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, 'ban-sync-'));
  try {
    buildSync({
      stdin: { contents: renderer, loader: 'tsx', resolveDir: import.meta.dirname },
      bundle: true, outfile: join(dir, 'ui.js'), format: 'iife', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
    });
    writeFileSync(join(dir, 'index.html'), '<meta charset="utf-8"><div id="app"></div><script src="ui.js"></script>');
    const main = join(dir, 'run.cjs');
    writeFileSync(main, `
      const {app, BrowserWindow, session}=require('electron');
      const path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));
      app.disableHardwareAcceleration();
      setTimeout(()=>app.exit(2),30000);
      app.whenReady().then(async()=>{
        session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('file:')}));
        const win=new BrowserWindow({show:false,width:900,height:740,
          webPreferences:{offscreen:true,backgroundThrottling:false}});
        win.webContents.on('console-message',(_,d)=>{ if(d.level==='error') console.error(d.message); });
        await win.loadFile(path.join(__dirname,'index.html'));
        console.log(await win.webContents.executeJavaScript('window.run()'));
        app.exit(0);
      }).catch(error=>{ console.error(error);app.exit(1); });
    `);
    const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
    const result = spawnSync(createRequire(import.meta.url)('electron'), [main], {
      env, timeout: 40000, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, 0, String(result.error ?? '') + result.stderr + result.stdout);
    assert.match(result.stdout, /ban-sync-ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('readLightBattleSyncMeta matches readBattleReport metadata across valid and invalid snapshots', () => {
  assert.equal(readLightBattleSyncMeta(null), null);
  assert.equal(readLightBattleSyncMeta([]), null);
  assert.equal(readLightBattleSyncMeta({ players: {}, rounds: {} }), null);
  assert.equal(readLightBattleSyncMeta({ capture: { match: 1, round: 0 }, players: {}, rounds: {} }), null);

  for (const scene of ['quick_r9', 'coop_elim', 'solo_dps'] as const) {
    const raw = demoReport(scene);
    const full = readBattleReport(raw);
    const light = readLightBattleSyncMeta(raw);
    assert.ok(light);
    assert.equal(light.match, full.match);
    assert.equal(light.current, full.current);
    assert.equal(light.latestRound, full.rounds.at(-1)?.number ?? null);
    assert.equal(light.mode, full.mode);
    assert.deepEqual(light.bannedCovenants, full.bannedCovenants);
  }

  // Fallback to max round key when capture.round is absent or 0
  const uplinkOnly = readLightBattleSyncMeta({
    capture: { match: 8, round: 0 },
    players: {},
    rounds: {
      1: { phase: 'prep' },
      7: { self_leaks: 2 },
    },
  });
  assert.deepEqual(uplinkOnly, {
    match: 8,
    current: null,
    latestRound: 7,
    latestRoundSettled: true,
    mode: '',
    bannedCovenants: [],
    bannedOperators: [],
    hasMatchActivity: true,
  });
});

test('resolvePacketSyncSnapshot pauses OCR auto-poll for 0-ban matches and no-Npcap matches and resumes in lobby', () => {
  // 1. In lobby (report: null) -> auto-poll active
  const lobby = resolvePacketSyncSnapshot({ status: 'listening', report: null, reportRun: 1 }, false, '');
  assert.equal(lobby.matchKey, '');
  assert.equal(lobby.hasLivePacketMatch, false);
  assert.equal(lobby.shouldPauseAutoPoll, false);

  // 2. Pure pre-match 0-Ban snapshot (only mode_id, no round/activity yet) -> keeps auto-poll enabled
  const preMatchZeroBan = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 1,
    report: {
      capture: { match: 12, round: 0 },
      battle_config: { mode_id: 'mode_multi_hard', banned_bonds: [] },
      players: {},
      rounds: {},
    },
  }, false, '');
  assert.equal(preMatchZeroBan.matchKey, '1:12');
  assert.equal(preMatchZeroBan.hasDownlink, true);
  assert.equal(preMatchZeroBan.hasLivePacketMatch, false);
  assert.equal(preMatchZeroBan.liveRound, null);
  assert.equal(preMatchZeroBan.shouldPauseAutoPoll, false);

  // 3. 0-Ban match starts R1 -> IMMEDIATELY pauses auto-poll and marks live packet match
  const r1ZeroBan = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 1,
    report: {
      capture: { match: 12, round: 1 },
      battle_config: { mode_id: 'mode_multi_hard', banned_bonds: [] },
      players: {},
      rounds: { 1: { phase: 'prep' } },
    },
  }, false, '1:12');
  assert.equal(r1ZeroBan.hasPacketBans, false);
  assert.equal(r1ZeroBan.hasLivePacketMatch, true);
  assert.equal(r1ZeroBan.liveRound, 1);
  assert.equal(r1ZeroBan.liveRoundConfirmed, true);
  assert.equal(r1ZeroBan.shouldPauseAutoPoll, true);

  // 4. Mid-match frame on same matchKey without round keeps auto-poll paused
  const midMatch = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 1,
    report: {
      capture: { match: 12, round: 0 },
      battle_config: { mode_id: 'mode_multi_hard', banned_bonds: [] },
      players: {},
      rounds: {},
    },
  }, true, '1:12');
  assert.equal(midMatch.shouldPauseAutoPoll, true);

  // 5. Returning to lobby (report: null, matchKey empty) -> resumes auto-poll
  const backToLobby = resolvePacketSyncSnapshot({ status: 'listening', report: null, reportRun: 1 }, true, '1:12');
  assert.equal(backToLobby.matchKey, '');
  assert.equal(backToLobby.shouldPauseAutoPoll, false);

  // 6. No-Npcap / uplink-only match (no banned_bonds, rounds[3] self_leaks settled -> entering R4 prep)
  const noNpcap = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 3, round: 0 },
      players: {},
      rounds: { 3: { self_leaks: 1 } },
    },
  }, false, '');
  assert.equal(noNpcap.liveRound, 4);
  assert.equal(noNpcap.liveRoundConfirmed, false);
  assert.equal(noNpcap.shouldPauseAutoPoll, true);

  // 6b. No-Npcap R4 settled -> R5 prep (prevents R5 showing R4); capped at mode max (R9 for quick mode, R15 for standard)
  const noNpcapR4Settled = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 3, round: 0 },
      players: {},
      rounds: { 4: { self_leaks: 0 } },
    },
  }, false, '2:3');
  assert.equal(noNpcapR4Settled.liveRound, 5);

  const quickFinalSettled = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 3, round: 0 },
      battle_config: { mode_id: 'mode_single_funny', banned_bonds: [] },
      players: {},
      rounds: { 9: { self_leaks: 0 } },
    },
  }, false, '2:3');
  assert.equal(quickFinalSettled.liveRound, 9);

  // 7. Direct transition to a brand-new match in pure pre-match state resets pause
  const nextMatchPre = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 4, round: 0 },
      battle_config: { mode_id: 'mode_multi_hard', banned_bonds: [] },
      players: {},
      rounds: {},
    },
  }, true, '2:3');
  assert.equal(nextMatchPre.matchKey, '2:4');
  assert.equal(nextMatchPre.shouldPauseAutoPoll, false);

  // 8a. Per-round combat settle (phase = 'settle') is emitted after EVERY round R1..R14 -> MUST stay live & keep auto-poll paused!
  const midMatchSettle = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 4, round: 7 },
      battle_config: { mode_id: 'mode_multi_abyss', banned_bonds: ['yanShip'] },
      players: { 1: 'A' },
      rounds: { 7: { phase: 'settle' } },
    },
  }, true, '2:4');
  assert.equal(midMatchSettle.hasLivePacketMatch, true);
  assert.equal(midMatchSettle.shouldPauseAutoPoll, true);
  assert.equal(midMatchSettle.hasPacketBans, true);
  assert.equal(midMatchSettle.matchKey, '2:4');
  assert.equal(midMatchSettle.liveRound, 7);

  // 8b. Finished match (last round phase = 'end') MUST resume OCR auto-poll for next match's BP screen
  const finishedMatch = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 2,
    report: {
      capture: { match: 4, round: 14 },
      battle_config: { mode_id: 'mode_multi_abyss', banned_bonds: ['yanShip'] },
      players: { 1: 'A' },
      rounds: { 14: { phase: 'end' } },
    },
  }, true, '2:4');
  assert.equal(finishedMatch.shouldPauseAutoPoll, false);
  assert.equal(finishedMatch.hasPacketBans, false);
  assert.equal(finishedMatch.hasLivePacketMatch, false);
  assert.equal(finishedMatch.matchKey, '');
});

test('reducePacketIntoBanSyncState clears OCR syncSource cleanly when a No-Npcap match ends (never partial 0/26)', () => {
  const preMatchOcr: BattleBanSyncState = {
    available: true,
    ocrAvailable: true,
    status: 'listening',
    matchKey: 'ocr-auto-1',
    bannedCovenants: ['炎', '精准'],
    syncSource: 'ocr',
    hasDownlink: false,
    liveRound: null,
    liveRoundConfirmed: false,
    ocrStatus: 'ready',
    ocrSource: 'auto',
    ocrMessage: '已自动识别',
    ocrProgress: 100,
    ocrStageLabel: '已读全 26/26',
    ocrSeenCount: 26,
    ocrComplete: true,
    ocrVisualStage: 'none',
    npcapInstalled: false,
  };

  // 1. No-Npcap uplink-only match starts -> keeps OCR bans while liveRound advances
  const liveFeed = {
    status: 'listening' as const,
    reportRun: 1,
    npcapInstalled: false,
    report: {
      capture: { match: 2, round: 0 },
      players: {},
      rounds: { 1: { self_leaks: 0 } },
    },
  };
  const liveDecision = resolvePacketSyncSnapshot(liveFeed, false, '');
  const duringMatch = reducePacketIntoBanSyncState(preMatchOcr, liveFeed, liveDecision, {
    matchEndedOrLeft: false,
    matchKeySwitched: false,
    packetConfirmsBans: false,
    clearOcrFields: false,
  });
  assert.equal(duringMatch.syncSource, 'ocr');
  assert.deepEqual(duringMatch.bannedCovenants, ['炎', '精准']);
  assert.equal(duringMatch.liveRound, 2);
  assert.equal(duringMatch.ocrComplete, true);

  // 2. No-Npcap match ends (report: null, matchEndedOrLeft = true) -> syncSource clears to null -> monitoring (never partial 0/26)
  const endedFeed = {
    status: 'listening' as const,
    reportRun: 1,
    npcapInstalled: false,
    report: null,
  };
  const endedDecision = resolvePacketSyncSnapshot(endedFeed, true, liveDecision.matchKey);
  const afterEnd = reducePacketIntoBanSyncState(duringMatch, endedFeed, endedDecision, {
    matchEndedOrLeft: true,
    matchKeySwitched: false,
    packetConfirmsBans: false,
    clearOcrFields: true,
  });
  assert.equal(afterEnd.syncSource, null);
  assert.equal(afterEnd.matchKey, '');
  assert.deepEqual(afterEnd.bannedCovenants, []);
  assert.equal(afterEnd.ocrSeenCount, 0);
  assert.equal(afterEnd.ocrComplete, false);
  assert.equal(deriveBanScanDisplay(afterEnd).phase, 'monitoring');
});

test('normalizeBanSignature sorts and deduplicates banned covenants', () => {
  assert.equal(
    normalizeBanSignature('1:1', ['拉特兰', '炎', '拉特兰']),
    normalizeBanSignature('1:1', ['炎', '拉特兰']),
  );
});

test('decideBanSyncAction preserves guide stage, comp, and manual bans across intra-match syncs and transitions', () => {
  // 黄金向量 2：首次同步不踢回选阵容
  const initialSyncCurrent: CurrentGuideSyncState = {
    matchSyncId: '',
    matchSyncSource: null,
    banState: { bannedCovenants: [], bannedOperators: ['维什戴尔'] },
    currentRound: 1,
    stage: 'detail',
  };
  const initialSyncAction = decideBanSyncAction(
    { matchKey: '1:1', bannedCovenants: ['炎', '精准'], source: 'packet', liveRound: 1 },
    initialSyncCurrent,
  );
  assert.equal(initialSyncAction.isNewMatch, false);
  assert.equal(initialSyncAction.resetCompAndRound, false);
  assert.equal(initialSyncAction.nextStage, 'detail');
  assert.equal(initialSyncAction.nextMatchSyncId, '1:1');
  assert.deepEqual(initialSyncAction.nextBanState.bannedOperators, ['维什戴尔']);

  // 黄金向量 3：同局手动禁选干员或手动重新同步不踢回
  const manualResyncCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['维什戴尔'] },
    currentRound: 4,
    stage: 'detail',
  };
  const manualResyncAction = decideBanSyncAction(
    { matchKey: '1:1', bannedCovenants: ['炎', '精准'], source: 'packet', liveRound: 4, manualResync: true },
    manualResyncCurrent,
  );
  assert.equal(manualResyncAction.isNewMatch, false);
  assert.equal(manualResyncAction.resetCompAndRound, false);
  assert.equal(manualResyncAction.nextStage, 'detail');
  assert.deepEqual(manualResyncAction.nextBanState.bannedOperators, ['维什戴尔']);

  // 黄金向量 4：局中 R5 重连 / Worker 重启换 matchKey 绝不踢回
  const r5ReconnectCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['维什戴尔'] },
    currentRound: 5,
    stage: 'detail',
  };
  const r5ReconnectAction = decideBanSyncAction(
    { matchKey: '2:1', bannedCovenants: ['炎', '萨尔贡'], source: 'packet', liveRound: 5 },
    r5ReconnectCurrent,
  );
  assert.equal(r5ReconnectAction.isNewMatch, false);
  assert.equal(r5ReconnectAction.resetCompAndRound, false);
  assert.equal(r5ReconnectAction.nextStage, 'detail');
  assert.equal(r5ReconnectAction.nextMatchSyncId, '2:1');
  assert.deepEqual(r5ReconnectAction.nextBanState.bannedOperators, ['维什戴尔']);

  // 黄金向量 5：局中 R5 重启首帧 liveRound: null 且同 Ban 集不踢回
  const r5NullRoundCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: [] },
    currentRound: 5,
    stage: 'detail',
  };
  const r5NullRoundAction = decideBanSyncAction(
    { matchKey: '2:1', bannedCovenants: ['精准', '炎'], source: 'packet', liveRound: null },
    r5NullRoundCurrent,
  );
  assert.equal(r5NullRoundAction.isNewMatch, false);
  assert.equal(r5NullRoundAction.nextStage, 'detail');

  // 黄金向量 6：OCR → Packet 同局接管不踢回
  const ocrToPacketCurrent: CurrentGuideSyncState = {
    matchSyncId: 'ocr-1',
    matchSyncSource: 'ocr',
    banState: { bannedCovenants: ['炎'], bannedOperators: [] },
    currentRound: 1,
    stage: 'detail',
  };
  const ocrToPacketAction = decideBanSyncAction(
    { matchKey: '1:1', bannedCovenants: ['炎', '精准'], source: 'packet', liveRound: 1 },
    ocrToPacketCurrent,
  );
  assert.equal(ocrToPacketAction.isNewMatch, false);
  assert.equal(ocrToPacketAction.resetCompAndRound, false);
  assert.equal(ocrToPacketAction.nextStage, 'detail');
  assert.equal(ocrToPacketAction.nextMatchSyncId, '1:1');
  assert.equal(ocrToPacketAction.nextMatchSyncSource, 'packet');

  // 黄金向量 7：真正新局 R12 → 新 matchKey R1 正常重置回 picker
  const r12FinishedCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['维什戴尔'] },
    currentRound: 12,
    stage: 'detail',
  };
  const nextMatchDiffBans = decideBanSyncAction(
    { matchKey: '1:2', bannedCovenants: ['维多利亚'], source: 'packet', liveRound: 1 },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchDiffBans.isNewMatch, true);
  assert.equal(nextMatchDiffBans.resetCompAndRound, true);
  assert.equal(nextMatchDiffBans.nextStage, 'picker');
  assert.deepEqual(nextMatchDiffBans.nextBanState.bannedOperators, []);

  const nextMatchSameBans = decideBanSyncAction(
    { matchKey: '1:2', bannedCovenants: ['炎', '精准'], source: 'packet', liveRound: 1 },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchSameBans.isNewMatch, true);
  assert.equal(nextMatchSameBans.resetCompAndRound, true);
  assert.equal(nextMatchSameBans.nextStage, 'picker');
  assert.deepEqual(nextMatchSameBans.nextBanState.bannedOperators, []);

  const nextMatchPreFrame = decideBanSyncAction(
    { matchKey: '1:2', bannedCovenants: ['维多利亚'], source: 'packet', liveRound: null },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchPreFrame.isNewMatch, true);
  assert.equal(nextMatchPreFrame.nextStage, 'picker');

  // 黄金向量 8：开局阶段 (R1) Packet 活跃时 OCR 校对不踢回；手动 resync 也不踢回
  const openingPacketToOcrCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎'], bannedOperators: ['维什戴尔'] },
    currentRound: 1,
    stage: 'detail',
  };
  const openingPacketToOcrAction = decideBanSyncAction(
    { matchKey: 'ocr-opening', bannedCovenants: ['维多利亚'], source: 'ocr', liveRound: null },
    openingPacketToOcrCurrent,
  );
  assert.equal(openingPacketToOcrAction.isNewMatch, false);
  assert.equal(openingPacketToOcrAction.nextStage, 'detail');
  assert.deepEqual(openingPacketToOcrAction.nextBanState.bannedOperators, ['维什戴尔']);

  const manualOcrResyncAction = decideBanSyncAction(
    { matchKey: 'ocr-2', bannedCovenants: ['维多利亚'], source: 'ocr', liveRound: null, manualResync: true },
    r12FinishedCurrent,
  );
  assert.equal(manualOcrResyncAction.isNewMatch, false);
  assert.equal(manualOcrResyncAction.nextStage, 'detail');

  // 黄金向量 9：第一局已推进至 R2+ 后，第二局在 1/3 触发 OCR（不论禁选是否碰巧相同）必须判定新局并重置
  const nextMatchOcrDiffBans = decideBanSyncAction(
    { matchKey: 'ocr-next-diff', bannedCovenants: ['维多利亚'], source: 'ocr', liveRound: null },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchOcrDiffBans.isNewMatch, true);
  assert.equal(nextMatchOcrDiffBans.resetCompAndRound, true);
  assert.equal(nextMatchOcrDiffBans.nextStage, 'picker');
  assert.deepEqual(nextMatchOcrDiffBans.nextBanState.bannedOperators, []);

  const nextMatchOcrSameBans = decideBanSyncAction(
    { matchKey: 'ocr-next-same', bannedCovenants: ['炎', '精准'], source: 'ocr', liveRound: null },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchOcrSameBans.isNewMatch, true);
  assert.equal(nextMatchOcrSameBans.resetCompAndRound, true);
  assert.equal(nextMatchOcrSameBans.nextStage, 'picker');
  assert.deepEqual(nextMatchOcrSameBans.nextBanState.bannedOperators, []);

  // 黄金向量 10：第二局 0-Ban 协议同步清空上一局残余 Ban
  const nextMatchZeroBanPacket = decideBanSyncAction(
    { matchKey: '1:3', bannedCovenants: [], source: 'packet', liveRound: 1 },
    r12FinishedCurrent,
  );
  assert.equal(nextMatchZeroBanPacket.isNewMatch, true);
  assert.equal(nextMatchZeroBanPacket.resetCompAndRound, true);
  assert.equal(nextMatchZeroBanPacket.nextStage, 'picker');
  assert.deepEqual(nextMatchZeroBanPacket.nextBanState, { bannedCovenants: [], bannedOperators: [] });

  // 黄金向量 11：R1 局中退回大厅后开新局（auto OCR 换 Ban）必须重置回 picker 并清空手选禁干员；
  // 而单人模式 10/26 → 26/26 滚动补扫（ocrIsSupplement: true）保留当前阵容详情与手选禁干员
  const backOutAfterPacketR1 = decideBanSyncAction(
    { matchKey: 'ocr-auto-m2', bannedCovenants: ['维多利亚', '卡西米尔'], source: 'ocr', ocrSource: 'auto', liveRound: null },
    openingPacketToOcrCurrent,
  );
  assert.equal(backOutAfterPacketR1.isNewMatch, true);
  assert.equal(backOutAfterPacketR1.resetCompAndRound, true);
  assert.equal(backOutAfterPacketR1.nextStage, 'picker');
  assert.deepEqual(backOutAfterPacketR1.nextBanState.bannedOperators, []);

  const openingOcrDetailCurrent: CurrentGuideSyncState = {
    matchSyncId: 'ocr-auto-m1',
    matchSyncSource: 'ocr',
    banState: { bannedCovenants: ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚'], bannedOperators: ['维什戴尔'] },
    currentRound: 1,
    stage: 'detail',
  };
  const backOutAfterOcrR1 = decideBanSyncAction(
    { matchKey: 'ocr-auto-m2', bannedCovenants: ['萨尔贡', '维多利亚'], source: 'ocr', ocrSource: 'auto', ocrIsSupplement: false, liveRound: null },
    openingOcrDetailCurrent,
  );
  assert.equal(backOutAfterOcrR1.isNewMatch, true);
  assert.equal(backOutAfterOcrR1.resetCompAndRound, true);
  assert.equal(backOutAfterOcrR1.nextStage, 'picker');
  assert.deepEqual(backOutAfterOcrR1.nextBanState.bannedOperators, []);

  const soloScrollSupplement = decideBanSyncAction(
    {
      matchKey: 'ocr-auto-m1-part2',
      bannedCovenants: ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '奥术', '奇迹'],
      source: 'ocr',
      ocrSource: 'auto',
      ocrIsSupplement: true,
      liveRound: null,
    },
    openingOcrDetailCurrent,
  );
  assert.equal(soloScrollSupplement.isNewMatch, false);
  assert.equal(soloScrollSupplement.resetCompAndRound, false);
  assert.equal(soloScrollSupplement.nextStage, 'detail');
  assert.deepEqual(soloScrollSupplement.nextBanState.bannedOperators, ['维什戴尔']);
  assert.deepEqual(soloScrollSupplement.nextBanState.bannedCovenants, ['炎', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚', '奥术', '奇迹']);

  // 黄金向量 12：OCR→Packet 交接时即使 OCR 漏 1 个 Ban 且用户预览了后续回合 (currentRound > 2)，只要来包是开局 R1/R2 仍按同局交接绝不踢回
  const ocrPeekedLateRoundCurrent: CurrentGuideSyncState = {
    matchSyncId: 'ocr-auto-peek',
    matchSyncSource: 'ocr',
    banState: { bannedCovenants: ['炎'], bannedOperators: [] },
    currentRound: 8,
    stage: 'detail',
  };
  const ocrToPacketMissedBan = decideBanSyncAction(
    { matchKey: '1:5', bannedCovenants: ['炎', '精准'], source: 'packet', liveRound: 1 },
    ocrPeekedLateRoundCurrent,
  );
  assert.equal(ocrToPacketMissedBan.isNewMatch, false);
  assert.equal(ocrToPacketMissedBan.resetCompAndRound, false);
  assert.equal(ocrToPacketMissedBan.nextStage, 'detail');
  assert.equal(ocrToPacketMissedBan.nextMatchSyncSource, 'packet');
  assert.deepEqual(ocrToPacketMissedBan.nextBanState.bannedCovenants, ['炎', '精准']);

  // 黄金向量 13：Match-1 结束后玩家提前手动选好 Match-2 阵容 (preserveCompOnNewMatchPacket=true)，Match-2 300 协议包到达时重置回合/禁选但保留已选阵容与 detail 页
  const preselectedNextMatchCurrent: CurrentGuideSyncState = {
    matchSyncId: '1:1',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['维什戴尔'] },
    currentRound: 14,
    stage: 'detail',
    preserveCompOnNewMatchPacket: true,
  };
  const match2PreserveAction = decideBanSyncAction(
    { matchKey: '1:2', bannedCovenants: ['维多利亚', '卡西米尔'], source: 'packet', liveRound: 1 },
    preselectedNextMatchCurrent,
  );
  assert.equal(match2PreserveAction.isNewMatch, true);
  assert.equal(match2PreserveAction.resetCompAndRound, true);
  assert.equal(match2PreserveAction.preserveSelectedComp, true);
  assert.equal(match2PreserveAction.nextStage, 'detail');
  assert.equal(match2PreserveAction.nextMatchSyncId, '1:2');
  assert.deepEqual(match2PreserveAction.nextBanState, {
    bannedCovenants: ['维多利亚', '卡西米尔'],
    bannedOperators: [],
  });
});

test('guide auto-follow resumes when live round catches up to a look-ahead preview or user clicks back to live round', () => {
  // 1. Live is R3, user peeks ahead at R4 -> pauses auto-follow at R4
  const peeked = applyManualGuideRound(4, 3);
  assert.deepEqual(peeked, { currentRound: 4, autoFollowRound: false });

  // 2. Live advances R3 -> R4 -> catches up to previewed R4 and re-enables auto-follow
  const caughtUp = reconcileLiveGuideRound(peeked, 3, 4);
  assert.deepEqual(caughtUp, { currentRound: 4, autoFollowRound: true });

  // 3. Live advances R4 -> R5 -> follows smoothly to R5 instead of getting stuck on R4
  const advancedR5 = reconcileLiveGuideRound(caughtUp, 4, 5);
  assert.deepEqual(advancedR5, { currentRound: 5, autoFollowRound: true });

  // 4. Live is R4, user peeks back at R2 then clicks back to R4 -> restores auto-follow
  const lookedBack = applyManualGuideRound(2, 4);
  assert.deepEqual(lookedBack, { currentRound: 2, autoFollowRound: false });
  const clickedBack = applyManualGuideRound(4, 4);
  assert.deepEqual(clickedBack, { currentRound: 4, autoFollowRound: true });

  // 5. Explicit manual lock on current round (user toggled off pill at R4) stays locked when live advances to R5
  const explicitLock = { currentRound: 4, autoFollowRound: false };
  const stayedLocked = reconcileLiveGuideRound(explicitLock, 4, 5);
  assert.deepEqual(stayedLocked, { currentRound: 4, autoFollowRound: false });
});

test('catchUpGuideRoundOnExpand catches up lagging round from mini-strip while preserving look-ahead previews', () => {
  // 1. Main window lagged at R1 (autoFollow false) while mini-strip progressed live to R8 -> catch up & resume follow
  assert.deepEqual(
    catchUpGuideRoundOnExpand({ currentRound: 1, autoFollowRound: false }, 8),
    { currentRound: 8, autoFollowRound: true },
  );

  // 2. Auto-follow already enabled -> sync to latest live round
  assert.deepEqual(
    catchUpGuideRoundOnExpand({ currentRound: 5, autoFollowRound: true }, 8),
    { currentRound: 8, autoFollowRound: true },
  );

  // 3. User actively previewing future round R11 when live is R8 -> preserve R11 preview
  assert.deepEqual(
    catchUpGuideRoundOnExpand({ currentRound: 11, autoFollowRound: false }, 8),
    { currentRound: 11, autoFollowRound: false },
  );

  // 4. Null / invalid liveRound -> keep previous state untouched
  assert.deepEqual(
    catchUpGuideRoundOnExpand({ currentRound: 3, autoFollowRound: false }, null),
    { currentRound: 3, autoFollowRound: false },
  );
  assert.deepEqual(
    catchUpGuideRoundOnExpand({ currentRound: 3, autoFollowRound: false }, 0),
    { currentRound: 3, autoFollowRound: false },
  );
});

test('hot update auto-prompt fires only on first open of the day or when a newer patch is pushed', () => {
  const mkState = (version: string, sha: string, status: HotUpdateState['status'] = 'available'): HotUpdateState => ({
    nativeVersion: '2.2.0',
    uiVersion: '2.2.0',
    activeKind: 'builtin',
    status,
    downloadProgress: 0,
    error: null,
    lastCheckedAt: '2026-11-30T10:00:00Z',
    lastRollbackReason: null,
    availableUi: {
      version,
      product: 'stronghold',
      minNativeVersion: '2.2.0',
      url: 'https://cdn.arknightsprts.ggff.net/releases/hot-p1/PRTS-HotUI-stronghold-p1.zip',
      sha256: sha.repeat(64).slice(0, 64),
      size: 1_800_000,
      signature: 'sig',
    },
    stagedUiVersion: null,
    nativeUpdate: null,
    activeData: null,
    announcement: null,
  });

  const day1 = new Date(2026, 10, 30, 9, 0, 0);
  const day1Later = new Date(2026, 10, 30, 21, 0, 0);
  const day2 = new Date(2026, 11, 1, 9, 0, 0);
  const p1 = mkState('2.2.0-p1', 'a');
  const p2 = mkState('2.2.0-p2', 'b');

  // 1. First time seeing P1 -> should prompt
  const first = shouldAutoPromptHotUpdate(p1, null, day1);
  assert.equal(first.shouldOpen, true);
  assert.ok(first.versionKey?.startsWith('ui:2.2.0-p1:'));

  // 2. Re-opening app later the same day with same P1 -> must NOT prompt again
  const sameDaySamePatch = shouldAutoPromptHotUpdate(p1, { lastDate: first.today, lastVersionKey: first.versionKey! }, day1Later);
  assert.equal(sameDaySamePatch.shouldOpen, false);

  // 3. Same day, but newly pushed P2 arrives -> MUST prompt immediately
  const sameDayNewPatch = shouldAutoPromptHotUpdate(p2, { lastDate: first.today, lastVersionKey: first.versionKey! }, day1Later);
  assert.equal(sameDayNewPatch.shouldOpen, true);

  // 4. Next calendar day, still on unapplied P1 -> first open of day MUST prompt once
  const nextDaySamePatch = shouldAutoPromptHotUpdate(p1, { lastDate: first.today, lastVersionKey: first.versionKey! }, day2);
  assert.equal(nextDaySamePatch.shouldOpen, true);

  // 5. While actively downloading -> never pop up
  const downloading = shouldAutoPromptHotUpdate(mkState('2.2.0-p1', 'a', 'downloading'), null, day1);
  assert.equal(downloading.shouldOpen, false);
});

test('sanitizeDesktopOcrMessage rewrites misleading legacy scroll prompt when only 1-3 covenants are missing', () => {
  const mkOcr = (overrides: Partial<CovenantOcrState>): CovenantOcrState => ({
    id: 'ocr-1',
    status: 'incomplete',
    source: 'auto',
    message: '已识别 25/26，请向下滚动查看其余附加盟约后再次扫描',
    complete: false,
    bannedCovenants: ['炎', '精准'],
    seenCovenants: Array.from({ length: 25 }, (_, i) => `盟约${i + 1}`),
    missingCovenants: ['坚守'],
    ...overrides,
  });

  // 1. Legacy v3.0.0 single-screen 25/26 (1 missing) with scroll prompt -> sanitized
  const sanitizedOneMissing = sanitizeDesktopOcrMessage(mkOcr({}));
  assert.equal(
    sanitizedOneMissing,
    '已识别 25/26（受限 2 项；未看清：坚守，请确认画面无遮挡后点按重扫或直接在下方核对）。',
  );
  assert.equal(sanitizedOneMissing.includes('向下滚动'), false);

  // 2. Single-player 20/26 (6 missing) with scroll prompt -> preserved verbatim
  const soloScrollMessage = '已识别 20/26，请向下滚动查看其余附加盟约后再次扫描';
  const soloSixMissing = sanitizeDesktopOcrMessage(mkOcr({
    message: soloScrollMessage,
    seenCovenants: Array.from({ length: 20 }, (_, i) => `盟约${i + 1}`),
    missingCovenants: ['坚守', '迅速', '坚固', '穿透', '精准', '迅捷'],
  }));
  assert.equal(soloSixMissing, soloScrollMessage);

  // 3. Complete === true -> preserved verbatim even if message happens to match
  const completeMessage = '已识别 26/26（受限 2 项）';
  assert.equal(
    sanitizeDesktopOcrMessage(mkOcr({
      status: 'ready',
      complete: true,
      message: completeMessage,
      seenCovenants: Array.from({ length: 26 }, (_, i) => `盟约${i + 1}`),
      missingCovenants: [],
    })),
    completeMessage,
  );
  assert.equal(
    sanitizeDesktopOcrMessage(mkOcr({
      status: 'ready',
      complete: true,
      message: '请向下滚动查看其余附加盟约后再次扫描',
      missingCovenants: ['坚守'],
    })),
    '请向下滚动查看其余附加盟约后再次扫描',
  );

  // 4. Solo first-screen 10/26 scroll guidance is preserved and BattleBanSyncState tracks ocrSource
  const soloFirstScreenMessage = '已自动识别核心盟约 10/26（受限 5 项），请向下滚动游戏列表自动补齐剩余附加盟约。';
  assert.equal(
    sanitizeDesktopOcrMessage(mkOcr({
      message: soloFirstScreenMessage,
      seenCovenants: Array.from({ length: 10 }, (_, i) => `核心${i + 1}`),
      missingCovenants: Array.from({ length: 16 }, (_, i) => `附加${i + 1}`),
    })),
    soloFirstScreenMessage,
  );
  const sampleSyncState: BattleBanSyncState = {
    available: true,
    ocrAvailable: true,
    status: 'listening',
    matchKey: '',
    bannedCovenants: [],
    syncSource: null,
    hasDownlink: false,
    liveRound: null,
    liveRoundConfirmed: false,
    ocrStatus: 'scanning',
    ocrSource: 'auto',
    ocrMessage: '已检测到开局确认画面，正在自动扫描盟约与受限状态…',
    ocrProgress: 38,
    ocrStageLabel: '自动扫描开局画面…',
    ocrSeenCount: 0,
    ocrComplete: false,
  };
  assert.equal(sampleSyncState.ocrSource, 'auto');
});

test('upgradeLegacySoloOcrState completes 25/26 Solo 5v5 missing core covenant for hot-updated 3.1.x shells', () => {
  const seenWithoutYan = [
    '萨尔贡', '阿戈尔', '叙拉古', '卡西米尔', '维多利亚', '谢拉格', '乌萨斯', '伊比利亚', '莱塔尼亚',
    '精准', '远见', '投资人', '突袭', '不屈', '调和', '协防干员', '独行', '绝技', '聚合',
    '奥术', '迅捷', '灵巧', '坚守', '助力', '奇迹',
  ];

  // 1. 5 active core + 4 banned core -> missing '炎' inferred as banned (total 10 bans, 26/26 ready)
  const upgradedBanned = upgradeLegacySoloOcrState({
    id: 'ocr-solo-raw',
    status: 'incomplete',
    source: 'auto',
    message: '已识别 25/26（受限 9 项；未看清：炎）',
    complete: false,
    bannedCovenants: ['萨尔贡', '叙拉古', '乌萨斯', '伊比利亚', '远见', '聚合', '奥术', '坚守', '奇迹'],
    seenCovenants: seenWithoutYan,
    missingCovenants: ['炎'],
  });
  assert.equal(upgradedBanned.complete, true);
  assert.equal(upgradedBanned.status, 'ready');
  assert.equal(upgradedBanned.progress, 100);
  assert.equal(upgradedBanned.seenCovenants.length, 26);
  assert.deepEqual(upgradedBanned.missingCovenants, []);
  assert.equal(upgradedBanned.bannedCovenants.includes('炎'), true);
  assert.equal(upgradedBanned.bannedCovenants.length, 10);

  // 2. 4 active core + 5 banned core -> missing '炎' inferred as active (total 10 bans unchanged, 26/26 ready)
  const upgradedActive = upgradeLegacySoloOcrState({
    id: 'ocr-solo-active',
    status: 'incomplete',
    source: 'manual',
    message: '已识别 25/26',
    complete: false,
    bannedCovenants: ['萨尔贡', '叙拉古', '乌萨斯', '伊比利亚', '莱塔尼亚', '远见', '聚合', '奥术', '坚守', '奇迹'],
    seenCovenants: seenWithoutYan,
    missingCovenants: ['炎'],
  });
  assert.equal(upgradedActive.complete, true);
  assert.equal(upgradedActive.status, 'ready');
  assert.equal(upgradedActive.bannedCovenants.includes('炎'), false);
  assert.equal(upgradedActive.bannedCovenants.length, 10);

  // 3. Low-level Solo Regulation Lv.1 (4 banned cores seen, 0 sub bans, missing '炎') -> upgraded to 5 bans, 26/26 ready
  const soloLv1BannedYan = upgradeLegacySoloOcrState({
    id: 'ocr-solo-lv1',
    status: 'incomplete',
    source: 'auto',
    message: '已识别 25/26（受限 4 项；未看清：炎）',
    complete: false,
    bannedCovenants: ['萨尔贡', '叙拉古', '乌萨斯', '伊比利亚'],
    seenCovenants: seenWithoutYan,
    missingCovenants: ['炎'],
  });
  assert.equal(soloLv1BannedYan.complete, true);
  assert.equal(soloLv1BannedYan.status, 'ready');
  assert.equal(soloLv1BannedYan.progress, 100);
  assert.equal(soloLv1BannedYan.seenCovenants.length, 26);
  assert.deepEqual(soloLv1BannedYan.missingCovenants, []);
  assert.equal(soloLv1BannedYan.bannedCovenants.includes('炎'), true);
  assert.equal(soloLv1BannedYan.bannedCovenants.length, 5);

  const soloLv1ActiveYan = upgradeLegacySoloOcrState({
    id: 'ocr-solo-lv1-active',
    status: 'incomplete',
    source: 'auto',
    message: '已识别 25/26（受限 5 项；未看清：炎）',
    complete: false,
    bannedCovenants: ['萨尔贡', '叙拉古', '乌萨斯', '伊比利亚', '莱塔尼亚'],
    seenCovenants: seenWithoutYan,
    missingCovenants: ['炎'],
  });
  assert.equal(soloLv1ActiveYan.complete, true);
  assert.equal(soloLv1ActiveYan.status, 'ready');
  assert.equal(soloLv1ActiveYan.bannedCovenants.includes('炎'), false);
  assert.equal(soloLv1ActiveYan.bannedCovenants.length, 5);

  // 4. Coop 4-ban incomplete state -> never falsely upgraded
  const coopIncomplete: CovenantOcrState = {
    id: 'ocr-coop',
    status: 'incomplete',
    source: 'auto',
    message: '已识别 25/26',
    complete: false,
    bannedCovenants: ['萨尔贡', '叙拉古', '远见', '聚合'],
    seenCovenants: seenWithoutYan,
    missingCovenants: ['炎'],
  };
  assert.equal(upgradeLegacySoloOcrState(coopIncomplete), coopIncomplete);
});

test('deriveBanScanDisplay maps all 4-stage auto-ban phases, legacy visual choreography, and fallback states accurately', () => {
  const baseState: BattleBanSyncState = {
    available: true,
    ocrAvailable: true,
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
    ocrVisualStage: 'none',
  };

  // 1. Monitoring (step 0)
  assert.deepEqual(deriveBanScanDisplay(baseState), {
    phase: 'monitoring',
    stepIndex: 0,
    pill: { tone: 'is-monitoring', label: '自动监测中', dot: true },
  });

  // 2. Detected via live native shell Stage 1 (step 1)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    ocrStatus: 'scanning',
    ocrSource: 'auto',
    ocrProgress: 26,
    ocrStageLabel: '监测到新局',
  }), {
    phase: 'detected',
    stepIndex: 1,
    pill: { tone: 'is-detected', label: '◈ 监测到新局' },
  });

  // 3. Detected via legacy-shell choreography even after data already arrived at 0ms (step 1)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: 'ocr-auto-1',
    bannedCovenants: ['炎', '精准'],
    syncSource: 'ocr',
    ocrStatus: 'ready',
    ocrSource: 'auto',
    ocrProgress: 100,
    ocrStageLabel: '已读全 26/26',
    ocrSeenCount: 26,
    ocrComplete: true,
    ocrVisualStage: 'detected',
  }), {
    phase: 'detected',
    stepIndex: 1,
    pill: { tone: 'is-detected', label: '◈ 监测到新局' },
  });

  // 4. Scanning via live native shell Stage 2 (step 2)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    ocrStatus: 'scanning',
    ocrSource: 'auto',
    ocrProgress: 64,
    ocrStageLabel: '检测 Ban 位中…',
  }), {
    phase: 'scanning',
    stepIndex: 2,
    pill: { tone: 'is-scanning', label: '⚡ 检测 Ban 位中…' },
  });

  // 5. Auto-supplement scan with progress < 45 and '补' in stageLabel stays in 'scanning' (NOT 'detected')
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    ocrStatus: 'scanning',
    ocrSource: 'auto',
    ocrProgress: 34,
    ocrStageLabel: '自动补扫中（已录 10/26）',
  }), {
    phase: 'scanning',
    stepIndex: 2,
    pill: { tone: 'is-scanning', label: '⚡ 补扫 Ban 位中…' },
  });

  // 6. Manual scan (step 2)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    ocrStatus: 'scanning',
    ocrSource: 'manual',
    ocrProgress: 20,
    ocrStageLabel: '监测画面中…',
  }), {
    phase: 'scanning',
    stepIndex: 2,
    pill: { tone: 'is-scanning', label: '⚡ 手动检测中…' },
  });

  // 7. Scanning via legacy-shell choreography (step 2)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: 'ocr-auto-1',
    bannedCovenants: ['炎', '精准'],
    syncSource: 'ocr',
    ocrStatus: 'ready',
    ocrSource: 'auto',
    ocrProgress: 100,
    ocrStageLabel: '已读全 26/26',
    ocrSeenCount: 26,
    ocrComplete: true,
    ocrVisualStage: 'scanning',
  }), {
    phase: 'scanning',
    stepIndex: 2,
    pill: { tone: 'is-scanning', label: '⚡ 检测 Ban 位中…' },
  });

  // 8. Partial OCR result (step 2)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: 'ocr-auto-2',
    bannedCovenants: ['炎'],
    syncSource: 'ocr',
    ocrStatus: 'incomplete',
    ocrSource: 'auto',
    ocrProgress: 38,
    ocrStageLabel: '已识别 10/26',
    ocrSeenCount: 10,
    ocrComplete: false,
  }), {
    phase: 'partial',
    stepIndex: 2,
    pill: { tone: 'is-partial', label: '↻ 待补齐 10/26' },
  });

  // 9. Complete OCR result (step 3)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: 'ocr-auto-1',
    bannedCovenants: ['炎', '精准'],
    syncSource: 'ocr',
    ocrStatus: 'ready',
    ocrSource: 'auto',
    ocrProgress: 100,
    ocrStageLabel: '已读全 26/26',
    ocrSeenCount: 26,
    ocrComplete: true,
  }), {
    phase: 'complete',
    stepIndex: 3,
    pill: { tone: 'is-complete', label: '✓ Ban 位检测完毕' },
  });

  // 10. Packet verified (step 3)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: '1:5',
    bannedCovenants: ['炎', '精准'],
    syncSource: 'packet',
    hasDownlink: true,
    liveRound: 1,
    liveRoundConfirmed: true,
  }), {
    phase: 'verified',
    stepIndex: 3,
    pill: { tone: 'is-complete', label: '✓ Ban 位已复核' },
  });

  // 11. No-downlink fallback without bans stays monitoring rather than verified
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    matchKey: '1:6',
    syncSource: 'packet',
    hasDownlink: false,
    npcapInstalled: false,
    bannedCovenants: [],
  }), {
    phase: 'monitoring',
    stepIndex: 0,
    pill: { tone: 'is-monitoring', label: '自动监测中', dot: true },
  });

  // 12. Pure web mode (idle, step -1) & error without OCR (error, step -1)
  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    available: false,
    ocrAvailable: false,
    status: 'web',
  }), {
    phase: 'idle',
    stepIndex: -1,
    pill: null,
  });

  assert.deepEqual(deriveBanScanDisplay({
    ...baseState,
    available: true,
    ocrAvailable: false,
    status: 'failed',
    ocrStatus: 'error',
  }), {
    phase: 'error',
    stepIndex: -1,
    pill: null,
  });
});

test('isUnverifiedAutoScanningState suppresses transient pre-OCR auto probes while preserving manual scans and scroll-supplements', () => {
  const mk = (overrides: Partial<CovenantOcrState>): CovenantOcrState => ({
    id: '',
    status: 'scanning',
    source: 'auto',
    message: '',
    progress: 26,
    stageLabel: '监测到新局',
    complete: false,
    bannedCovenants: [],
    seenCovenants: [],
    missingCovenants: [],
    shortcutAvailable: true,
    ...overrides,
  });

  // Unverified pre-OCR auto probes (26% detected / 64% scanning) with empty seenCovenants -> suppressed!
  assert.equal(isUnverifiedAutoScanningState(mk({ progress: 26, stageLabel: '监测到新局', seenCovenants: [] })), true);
  assert.equal(isUnverifiedAutoScanningState(mk({ progress: 64, stageLabel: '检测 Ban 位中…', seenCovenants: [] })), true);
  // Post-match-1 re-armed probe on legacy 3.1.x shell (complete still true from Match 1) -> also suppressed!
  assert.equal(isUnverifiedAutoScanningState(mk({
    progress: 26,
    stageLabel: '监测到新局',
    complete: true,
    seenCovenants: Array.from({ length: 26 }, (_, i) => `cov-${i}`),
  })), true);

  // Manual & clipboard scanning -> NEVER suppressed
  assert.equal(isUnverifiedAutoScanningState(mk({ source: 'manual', stageLabel: '正在截取游戏画面…', seenCovenants: [] })), false);
  assert.equal(isUnverifiedAutoScanningState(mk({ source: 'clipboard', stageLabel: '读取剪贴板截图', seenCovenants: [] })), false);

  // Auto scroll-supplement after partial 1/3 confirmation -> NEVER suppressed
  assert.equal(isUnverifiedAutoScanningState(mk({
    source: 'auto',
    progress: 34,
    stageLabel: '自动补扫中（已录 16/26）',
    seenCovenants: [],
  })), false);
  assert.equal(isUnverifiedAutoScanningState(mk({
    source: 'auto',
    progress: 62,
    stageLabel: '自动补扫中（已录 16/26）',
    seenCovenants: Array.from({ length: 16 }, (_, i) => `cov-${i}`),
  })), false);

  // Final / non-scanning states -> NEVER suppressed
  assert.equal(isUnverifiedAutoScanningState(mk({ status: 'ready', seenCovenants: ['炎'] })), false);
  assert.equal(isUnverifiedAutoScanningState(mk({ status: 'incomplete', seenCovenants: ['炎'] })), false);
  assert.equal(isUnverifiedAutoScanningState(mk({ status: 'idle', source: 'none' })), false);
  assert.equal(isUnverifiedAutoScanningState(mk({ scanMode: 'banned_operators', bannedOperators: ['空弦'] })), false);
});

test('bannedOperators sync state machine: [♟]-first, [⊞]->[♟] same-session scroll, 300 handoff, uplink fallback, and Match 2 reset', () => {
  // 1. Light meta + signature + packet snapshot with operator-only bans
  const opOnlyRaw = {
    capture: { match: 21, round: 1, self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', banned_bonds: [], banned_operators: ['空弦', '华法琳'] },
    players: { 1: '我' },
    rounds: { 1: { phase: 'prep' } },
  };
  const light = readLightBattleSyncMeta(opOnlyRaw);
  assert.deepEqual(light?.bannedOperators, ['空弦', '华法琳']);
  const snap = resolvePacketSyncSnapshot({ status: 'listening', reportRun: 1, report: opOnlyRaw }, false, '');
  assert.equal(snap.hasPacketBans, true);
  assert.deepEqual(snap.packetBannedOperators, ['空弦', '华法琳']);
  assert.notEqual(
    normalizeBanSignature('1:21', [], ['空弦']),
    normalizeBanSignature('1:21', [], ['空弦', '华法琳']),
  );
  assert.equal(
    normalizeBanSignature('1:21', ['炎'], ['华法琳', '空弦']),
    normalizeBanSignature('1:21', ['炎'], ['空弦', '华法琳']),
  );

  // 2. Scanning [♟] banned_operators FIRST (seenCovenants = []) immediately syncs & displays operator count
  const mem = {
    prevSyncSource: null as 'packet' | 'ocr' | null,
    prevOcrComplete: false,
    prevOcrSessionId: '',
    prevBannedCovenants: [] as string[],
    prevBannedOperators: [] as string[],
    packetActive: false,
  };
  const opFirstOcr: CovenantOcrState = {
    id: 'ocr-1',
    sessionId: 'ocr-session-1',
    scanMode: 'banned_operators',
    status: 'incomplete',
    source: 'auto',
    message: '已识 2 名禁选干员',
    progress: 50,
    stageLabel: '已识禁选干员',
    complete: false,
    bannedCovenants: [],
    seenCovenants: [],
    missingCovenants: [],
    bannedOperators: ['空弦', '华法琳'],
    shortcutAvailable: true,
  };
  const t1 = evaluateOcrSyncTransition(opFirstOcr, mem);
  assert.equal(t1.canApplyOcr, true);
  assert.equal(t1.ocrIsSupplement, false);
  assert.deepEqual(t1.effectiveBannedOperators, ['空弦', '华法琳']);
  const opFirstDisplay = deriveBanScanDisplay({
    available: true,
    ocrAvailable: true,
    status: 'listening',
    matchKey: 'ocr-1',
    bannedCovenants: [],
    bannedOperators: ['空弦', '华法琳'],
    syncSource: 'ocr',
    hasDownlink: false,
    liveRound: null,
    liveRoundConfirmed: false,
    ocrStatus: 'incomplete',
    ocrSource: 'auto',
    ocrMessage: '',
    ocrProgress: 50,
    ocrStageLabel: '',
    ocrSeenCount: 0,
    ocrBannedOperatorCount: 2,
    ocrComplete: false,
    ocrVisualStage: 'none',
    npcapInstalled: true,
  });
  assert.equal(opFirstDisplay.phase, 'partial');
  assert.deepEqual(opFirstDisplay.pill, { tone: 'is-partial', label: '↻ 已识 2 禁选干员' });

  // 3. [⊞] complete (26/26) -> [♟] scroll accumulation in same ocr-session-2 preserves covenants & comp without resetting
  const mem2 = {
    prevSyncSource: 'ocr' as const,
    prevOcrComplete: true,
    prevOcrSessionId: 'ocr-session-2',
    prevBannedCovenants: ['炎', '精准'],
    prevBannedOperators: ['空弦'],
    packetActive: false,
  };
  const tabSwitchScroll: CovenantOcrState = {
    id: 'ocr-2b',
    sessionId: 'ocr-session-2',
    scanMode: 'banned_operators',
    status: 'ready',
    source: 'auto',
    message: '',
    progress: 100,
    stageLabel: '',
    complete: true,
    bannedCovenants: [],
    seenCovenants: [],
    missingCovenants: [],
    bannedOperators: ['华法琳', '空弦'],
    shortcutAvailable: true,
  };
  const t2 = evaluateOcrSyncTransition(tabSwitchScroll, mem2);
  assert.equal(t2.canApplyOcr, true);
  assert.equal(t2.ocrIsSupplement, true);
  assert.deepEqual(t2.effectiveBannedCovenants, ['炎', '精准']);
  assert.deepEqual(t2.effectiveBannedOperators, ['空弦', '华法琳']);

  const detailInOcr: CurrentGuideSyncState = {
    matchSyncId: 'ocr-2a',
    matchSyncSource: 'ocr',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['空弦', '维什戴尔'] },
    manualAddedOperators: ['维什戴尔'],
    manualRemovedOperators: [],
    currentRound: 1,
    stage: 'detail',
  };
  const supplementDecision = decideBanSyncAction(
    {
      matchKey: 'ocr-2b',
      bannedCovenants: t2.effectiveBannedCovenants,
      bannedOperators: t2.effectiveBannedOperators,
      source: 'ocr',
      ocrSource: 'auto',
      ocrIsSupplement: t2.ocrIsSupplement,
      ocrSessionId: 'ocr-session-2',
      liveRound: null,
    },
    detailInOcr,
  );
  assert.equal(supplementDecision.isNewMatch, false);
  assert.equal(supplementDecision.resetCompAndRound, false);
  assert.equal(supplementDecision.nextStage, 'detail');
  assert.deepEqual(supplementDecision.nextBanState.bannedCovenants, ['炎', '精准']);
  assert.deepEqual(supplementDecision.nextBanState.bannedOperators, ['空弦', '维什戴尔', '华法琳']);

  // 4. OCR -> 300 packet ground-truth handoff: adopts packet bannedOperators + keeps manual diff, never kicks out
  const handoffDecision = decideBanSyncAction(
    {
      matchKey: '1:50',
      bannedCovenants: ['炎', '精准'],
      bannedOperators: ['空弦', '华法琳', '锏'],
      source: 'packet',
      liveRound: 1,
    },
    {
      ...detailInOcr,
      banState: supplementDecision.nextBanState,
      manualAddedOperators: ['维什戴尔'],
      manualRemovedOperators: ['华法琳'],
    },
  );
  assert.equal(handoffDecision.isNewMatch, false);
  assert.equal(handoffDecision.nextStage, 'detail');
  assert.deepEqual(handoffDecision.nextBanState.bannedOperators, ['空弦', '锏', '维什戴尔']);

  // 5. Uplink-only / no-Npcap handoff (packet bannedOperators = []) preserves pre-match OCR bannedOperators
  const uplinkHandoff = decideBanSyncAction(
    {
      matchKey: '1:51',
      bannedCovenants: ['炎', '精准'],
      bannedOperators: [],
      source: 'packet',
      liveRound: 1,
    },
    {
      ...detailInOcr,
      banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['空弦', '华法琳'] },
    },
  );
  assert.equal(uplinkHandoff.isNewMatch, false);
  assert.deepEqual(uplinkHandoff.nextBanState.bannedOperators, ['空弦', '华法琳']);

  // 6. Match 1 (R9) -> Match 2 (R1) resets Match 1 manual & synced operators and adopts Match 2 operators
  const match2Decision = decideBanSyncAction(
    {
      matchKey: '1:52',
      bannedCovenants: ['萨尔贡'],
      bannedOperators: ['蕾缪安'],
      source: 'packet',
      liveRound: 1,
    },
    {
      matchSyncId: '1:50',
      matchSyncSource: 'packet',
      banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['空弦', '维什戴尔'] },
      manualAddedOperators: ['维什戴尔'],
      currentRound: 9,
      stage: 'detail',
    },
  );
  assert.equal(match2Decision.isNewMatch, true);
  assert.equal(match2Decision.resetCompAndRound, true);
  assert.equal(match2Decision.nextStage, 'picker');
  assert.deepEqual(match2Decision.nextBanState, {
    bannedCovenants: ['萨尔贡'],
    bannedOperators: ['蕾缪安'],
  });
});

test('R0 zero-OCR sync emits bans immediately and transitions smoothly into R1 without resetting comp', () => {
  // 1. R0 down-802 arrival: capture.round = 0 (current = null), banned_bonds + raw_banned_units populated
  const r0Raw = {
    capture: { match: 77, round: 0, self: 1, phase: 'prep' },
    battle_config: {
      mode_id: 'mode_multi_hard',
      banned_bonds: ['yanShip', 'preciShip'],
      raw_banned_units: [
        '空弦',
        { bond_id: 'iberiaShip', chess_identifiers: [23] },
      ],
    },
    players: {},
    rounds: {},
  };

  const r0Meta = readLightBattleSyncMeta(r0Raw);
  assert.ok(r0Meta);
  assert.equal(r0Meta.current, null);
  assert.equal(r0Meta.hasMatchActivity, true);
  assert.deepEqual(r0Meta.bannedCovenants, ['炎', '精准']);
  assert.deepEqual(r0Meta.bannedOperators, ['空弦', '蓝毒']);

  const r0Decision = resolvePacketSyncSnapshot({
    status: 'listening',
    reportRun: 1,
    npcapInstalled: true,
    report: r0Raw,
  });
  assert.equal(r0Decision.matchKey, '1:77');
  assert.equal(r0Decision.hasLivePacketMatch, true);
  assert.equal(r0Decision.hasDownlink, true);
  assert.equal(r0Decision.liveRound, null);
  assert.equal(r0Decision.shouldPauseAutoPoll, true);
  assert.deepEqual(r0Decision.packetBans, ['炎', '精准']);
  assert.deepEqual(r0Decision.packetBannedOperators, ['空弦', '蓝毒']);

  // 2. Player picks a comp during R0 (stage === 'detail', currentRound === 1), then R1 arrives with same bans
  const r0State: CurrentGuideSyncState = {
    matchSyncId: '1:77',
    matchSyncSource: 'packet',
    banState: { bannedCovenants: ['炎', '精准'], bannedOperators: ['空弦', '蓝毒'] },
    currentRound: 1,
    stage: 'detail',
  };
  const sameKeyR1 = decideBanSyncAction(
    {
      matchKey: '1:77',
      bannedCovenants: ['炎', '精准'],
      bannedOperators: ['空弦', '蓝毒'],
      source: 'packet',
      liveRound: 1,
    },
    r0State,
  );
  assert.equal(sameKeyR1.isNewMatch, false);
  assert.equal(sameKeyR1.resetCompAndRound, false);
  assert.equal(sameKeyR1.nextStage, 'detail');

  // Even when R0 used provisional matchKey ('1:0' / '1:live') and R1 assigns concrete match id with superset ops
  const provisionalR0ToR1 = decideBanSyncAction(
    {
      matchKey: '1:77',
      bannedCovenants: ['精准', '炎'],
      bannedOperators: ['空弦', '蓝毒', '锏'],
      source: 'packet',
      liveRound: 1,
    },
    {
      ...r0State,
      matchSyncId: '1:0',
    },
  );
  assert.equal(provisionalR0ToR1.isNewMatch, false);
  assert.equal(provisionalR0ToR1.resetCompAndRound, false);
  assert.equal(provisionalR0ToR1.nextStage, 'detail');
  assert.equal(provisionalR0ToR1.nextMatchSyncId, '1:77');
  assert.deepEqual(provisionalR0ToR1.nextBanState.bannedOperators, ['空弦', '蓝毒', '锏']);

  // Smooth liveRound advance from R0 (null) -> R1 (1) via reconcileLiveGuideRound
  const advanced = reconcileLiveGuideRound({ currentRound: 1, autoFollowRound: true }, null, 1);
  assert.equal(advanced.currentRound, 1);
  assert.equal(advanced.autoFollowRound, true);
});
