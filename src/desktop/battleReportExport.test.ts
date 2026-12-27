// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { STRONGHOLD_REPORT_BRAND, TELEMETRY_REPORT_BRAND } from '../brand/productBrand';
import { readBattleReport } from './battleReportData';
import { renderBattleReportHtml } from './battleReportDocument';
import { exportCount, summarizeBattleReport } from './battleReportExport';
import { computeExportScales, sanitizeSvgXml } from './battleReportImage';
import { buildHudLeakData } from './hudTelemetryViewModel';
import { computeTelemetryAllocatedRows } from './bossAttribution';
import { BossDamage } from './BattleReportPanels';
import { formatAxisNumber, getThemeChartPalette, niceTicks, resolveSeatChartColor } from './prtsChartKit';
import { SeatTelemetryStrip } from './SeatTelemetryStrip';
import { demoReport } from './demo/battleReportFixture';

const date = new Date(2026, 10, 23, 15, 42);
const entry = { label: '本地对局 1', seenAt: date.getTime() - 3600000 };
const css = readFileSync(new URL('./battleReportDocument.css', import.meta.url), 'utf8');
const summary = (raw: unknown, live = true) => summarizeBattleReport(entry, readBattleReport(raw), live, date);
const values = (r: ReturnType<typeof summary>) => [r.gross, r.helps, r.net].map(exportCount);

test('nine played rounds, pre-assist leaks, confirmed net, MVP and all three R9 links agree', () => {
  const result = summary(demoReport('settled'));
  assert.deepEqual(result.rounds.map(r => r.number), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(result.clean, 2);
  assert.deepEqual(values(result), ['33', '20', '13']);
  assert.deepEqual([...new Set(result.rounds.map(r => r.label))], ['全队无漏', '已兜住', '全队均漏', '部分兜住']);
  assert.equal(result.players[0].top, '协防最多');
  assert.equal(result.players[2].self, true);
  assert.equal(result.players[2].cleanRatio, '22.2%（2/9）');
  assert.deepEqual(result.rounds.at(-1)?.links, ['1号 → 3号 兜底 3 只（潜伏者×3）',
    '1号 → 2号 兜底 1 只（未记录怪种×1）', '1号 → 4号 兜底 4 只（未记录怪种×4）']);
  assert.equal(summary(demoReport('assisting')).rounds.at(-1)?.label, '协防中');
  assert.equal(summary(demoReport('assisting'), false).rounds.at(-1)?.tone, 'unknown');
  assert.equal(result.bosses.length, 0);
});

test('only forecasts and preparation cannot be exported; explicit zero and attributed wave evidence count', () => {
  const raw = demoReport('opening');
  raw.rounds = { 1: { phase: 'prep' }, 15: { phase: 'boss_wait', boss_plan: { id: 'boss_8' },
    wave_power: { rows: [{ player: 2, planned: 3, enemies: [{ id: 'enemy_1006_shield', planned: 3 }] }] } } };
  assert.equal(summary(raw).rounds.length, 0);
  raw.rounds[2] = { self_leaks: 0 };
  raw.rounds[3] = { wave_power: { confirmed_players: [2], rows: [{ player: 2, leaked: 2,
    enemies: [{ id: 'enemy_1006_shield', name: '重装防御者', leaked: 2 }] }] } };
  const r = summary(raw);
  assert.deepEqual(r.rounds.map(item => item.number), [2, 3]);
  assert.equal(r.clean, 0);
  assert.equal(exportCount(r.net), '—');
  assert.equal(exportCount(r.players[1].leaks), '2');
  assert.equal(r.hasPartial, true);
  assert.equal(r.rounds[1].enemies[0].kinds[0].name, '重装防御者');
});

test('same-seat wave detail can complete a partial list but cannot add, contradict, or borrow from another seat', () => {
  const kinds = (player: number, ids: string[], confirmed = true) => {
    const r = summary({ capture: { self: 3 }, players: {}, rounds: { 9: {
      self_leaks: 2, self_leak_enemies: [{ id: 'a', count: 1 }],
      wave_power: { confirmed_players: confirmed ? [player] : [], rows: [{ player, leaked: ids.length,
        enemies: ids.map(id => ({ id, leaked: 1 })) }] },
    } } });
    return Object.fromEntries(r.rounds[0].lanes[2].kinds.map(e => [e.id, e.count]));
  };
  assert.deepEqual(kinds(3, ['a', 'b']), { a: 1, b: 1 });
  for (const incomplete of [kinds(3, ['b', 'c']), kinds(3, ['a']), kinds(2, ['a', 'b']), kinds(3, ['a', 'b'], false)])
    assert.deepEqual(incomplete, { a: 1, '': 1 });
});

test('positive unassigned escapes are combat evidence, not clean rounds or kills attributed to a player', () => {
  const wave_power = { rows: [{ player: 0, leaked: 2, enemies: [{ id: 'a', leaked: 2 }] }] };
  const r = summary({ players: {}, rounds: { 1: { wave_power }, 2: {
    leaks_status: 'reported', leaks: { 1: 0, 2: 0, 3: 0, 4: 0 }, wave_power,
  } } });
  assert.equal(r.rounds.length, 2);
  assert.equal(r.clean, 0);
  for (const row of r.rounds) {
    assert.equal(exportCount(row.gross), '≥2');
    assert.equal(exportCount(row.net), '—');
    assert.equal(exportCount(row.helps), '—');
    assert.deepEqual(row.enemies.map(g => [g.label, g.kinds[0].id, g.kinds[0].count]), [['波次漏怪（席位未确认）', 'a', 2]]);
  }
});

test('explicitly skipped assistance keeps the known net leaks without claiming that all four lanes leaked', () => {
  const r = summary({ capture: { self: 3 }, players: {}, rounds: { 9: {
    self_leaks: 2, leaks: { 3: 2 }, leaks_status: 'observed', assists_status: 'skipped',
    skipped_hp_costs: { 3: 2 }, uncovered_leaks: {}, uncovered_status: 'unknown',
  } } });
  assert.deepEqual(values(r), ['2', '0', '≥2']);
  assert.equal(r.hasPartial, true);
  assert.equal(r.rounds[0].label, '未进入协防');
});

test('HUD and export keep local zero, teammate evidence and assist credit separate across conflicting settlements', () => {
  const parsed = readBattleReport({ capture: { self: 1, round: 4 }, players: {}, rounds: { 4: {
    phase: 'settle', self_leaks: 0, leaks: { 1: 3, 2: 2, 3: 0, 4: 0 }, leaks_status: 'reported',
    assists_status: 'reported', assists_others: { 3: 3 },
    assist_pairs: [{ killer: 3, owner: 1, count: 2 }, { killer: 3, owner: 2, count: 1 }],
    assist_enemies: [{ killer: 3, owner: 1, id: 'conflict', count: 2 }, { killer: 3, owner: 2, id: 'saved', count: 1 }],
    uncovered_status: 'reported', uncovered_leaks: { 1: 1, 2: 1 },
    uncovered_enemies: [{ owner: 1, id: 'conflict', count: 1 }, { owner: 2, id: 'escaped', count: 1 }],
  } } });
  const exported = summarizeBattleReport(entry, parsed, false, date);
  assert.deepEqual(values(exported), ['2', '3', '1']);
  assert.equal(exportCount(exported.players[0].leaks), '0');
  assert.equal(exported.rounds[0].lanes[0].kinds.length, 0);
  for (const leakCumulative of [true, false]) {
    const hud = buildHudLeakData({ parsed, leakCumulative, leakSelectedRound: 4, soloMode: false, selfSeat: 1 });
    assert.deepEqual([hud.totalLeaks, hud.totalAssisted, hud.totalEscaped], [2, 3, 1]);
    assert.deepEqual(hud.cards.slice(0, 2).map(c => [c.leaked, c.covered, c.escaped]), [[0, 0, 0], [2, 1, 1]]);
    assert.deepEqual(hud.enemies.map(e => e.id).sort(), ['escaped', 'saved']);
  }
});

test('export floors do not reintroduce conflicting local waves or skipped-assist estimates', () => {
  const result = summary({ capture: { self: 1 }, players: {}, rounds: {
    3: { self_leaks: 0, leaks: { 1: 5 }, wave_power: { rows: [{ player: 1, leaked: 5 }, { player: 0, leaked: 2 }] } },
    4: { self_leaks: 1, assists_status: 'skipped', all_players_leaked: true,
      skipped_hp_costs: { 1: 8, 2: 7 }, leak_minimums: { 1: 8, 2: 1, 3: 2, 4: 1 } },
  } });
  assert.equal(exportCount(result.rounds[0].gross), '≥2');
  assert.equal(exportCount(result.rounds[1].gross), '≥5');
  assert.equal(exportCount(result.rounds[1].net), '≥5');
  assert.equal(exportCount(result.players[0].leaks), '1');
});

test('self-cleanups are not teammate assists, unknown owners remain unassigned and tied top seats are marked', () => {
  const r = summary({ players: {}, rounds: { 1: { phase: 'settle', assists_status: 'reported', assists_others_status: 'reported',
    assists_others: { 1: 2, 2: 2, 3: 0, 4: 0 }, assist_pairs: [{ killer: 3, owner: 3, count: 5 },
      { killer: 1, owner: 4, count: 2 }], unattributed_assists: 2, uncovered_leaks: { 1: 1 }, uncovered_status: 'observed' } } });
  assert.equal(exportCount(r.helps), '4');
  assert.equal(exportCount(r.net), '≥1');
  assert.deepEqual(r.players.map(p => p.top), ['协防最多', '协防最多', '', '']);
  assert.match(r.rounds[0].links.join(';'), /3号 → 3号 自补 5 只/);
  assert.match(r.rounds[0].links.join(';'), /2号 → 未确认席位 兜底 2 只/);
  assert.equal(r.rounds[0].links.length, 3);
});

test('Boss shares use team damage, not boss HP, and never double count independent sources', () => {
  const r = summary({ players: {}, battle_config: { boss_id: 'boss_1' }, rounds: {
    14: { phase: 'end', boss_damage: { 1: 4500, 2: 2500, 3: 2000, 4: 1000 }, boss_percent: { 1: 9 }, boss_status: 'settlement',
      boss_official: [{ player: 1, identifier: 1, damage: 300 }], boss_uplink: { 1: 400 }, boss_round_basis: 'inferred' },
    15: { boss_ended: true, boss_official: [{ player: 2, identifier: 7, damage: 500 }], boss_uplink: { 2: 200 } } } });
  assert.notEqual(r.bosses[0].name, '未识别首领');
  assert.equal(exportCount(r.bosses[0].total), '10,000');
  assert.deepEqual(r.bosses[0].seats.map(s => s.shareText), ['45%', '25%', '20%', '10%']);
  assert.equal(r.bosses[0].inferred, true);
  assert.equal(exportCount(r.bosses[1].total), '500');
  assert.equal(r.bosses[1].seats[1].share, null, 'Partial Boss round without server totals must not fabricate 100% local team share');
  assert.equal(r.bosses[1].seats[1].shareText, '—');
  assert.equal(r.bosses[1].seats[1].lowerBound, true);
  assert.equal(exportCount(r.players[1].boss), '3,000');
  assert.equal(r.hasPartial, true);
  assert.equal(exportCount(r.bosses[1].seats[3].damage), '—');
  assert.equal(r.bosses[1].seats[3].share, null);
});

test('a ratio-only Boss record remains visible without inventing damage or a share of team damage', () => {
  const r = summary({ players: {}, rounds: { 14: { boss_percent: { 1: 20 }, boss_round_basis: 'inferred' } } });
  assert.equal(exportCount(r.bosses[0].total), '—');
  assert.equal(r.bosses[0].seats[0].share, null);
  assert.equal(exportCount(r.bosses[0].seats[0].damage), '—');
  assert.match(renderBattleReportHtml(r, css), /占 Boss 血量：1号 20%/);
});

test('the compact line is reserved for a confirmed clean team, not a local zero or an unassigned escape', () => {
  const clean = renderBattleReportHtml(summary({ players: {}, rounds: { 1: demoReport('settled').rounds[1] } }), '');
  assert.match(clean, /全队无漏<\/span><span class="quiet-note">四路零漏，未触发协防/);
  assert.doesNotMatch(clean, /class="lane"/);
  const sparse = renderBattleReportHtml(summary({ players: { 1: '仅有昵称' }, capture: { self: 3 }, rounds: { 2: { self_leaks: 0 } } }), '');
  assert.match(sparse, /战况未确认/);
  assert.doesNotMatch(sparse, /四路零漏|class="lane"/);
  const unassigned = renderBattleReportHtml(summary({ players: {}, rounds: { 1: { ...demoReport('settled').rounds[1],
    wave_power: { rows: [{ player: 0, leaked: 2, enemies: [{ id: 'a', name: '甲', leaked: 2 }] }] } } } }), '');
  assert.match(unassigned, /波次漏怪（席位未确认）/);
  assert.doesNotMatch(unassigned, /四路零漏/);
});

test('enemy tags merge identical known IDs and counts without erasing unequal or unidentified evidence', () => {
  const render = (leak: number, help: number, id: string, helpId: string) => renderBattleReportHtml(summary({
    players: {}, capture: { self: 3 }, rounds: { 2: { leaks: { 1: 0, 2: 0, 3: leak, 4: 0 }, leaks_status: 'reported', self_leaks: leak,
      self_leak_enemies: id ? [{ id, name: '同名敌人', count: leak }] : [],
      assists_status: 'reported', assist_pairs: [{ killer: 1, owner: 3, count: help }],
      assist_enemies: helpId ? [{ id: helpId, name: '同名敌人', count: help, killer: 1, owner: 3 }] : [],
      uncovered_status: 'reported', uncovered_leaks: { 3: leak - help } } },
  }), '');
  const same = render(3, 3, 'a', 'a');
  assert.equal(same.match(/class="kinds"/g)?.length, 1);
  assert.match(same, /><span>同名敌人<\/span><b>×3/);
  const unequal = render(11, 3, 'a', 'a');
  assert.match(unequal, /部分兜住/);
  assert.match(unequal, /<small>漏怪<\/small>.*?×11/);
  assert.match(unequal, /<small>协防<\/small>.*?×3/);
  for (const different of [render(3, 3, 'a', 'b'), render(3, 3, '', '')])
    assert.equal(different.match(/class="kinds"/g)?.length, 2);
});

test('Boss provenance is grouped without converting estimates or HP percentages to team shares', () => {
  const wave = { boss_status: 'settlement', boss_damage: { 1: 4500, 2: 0, 3: 500, 4: 100 } };
  const uniform = renderBattleReportHtml(summary({ players: {}, rounds: { 14: wave, 15: wave } }), '');
  assert.equal(uniform.match(/服务器结算/g)?.length, 1);
  const mixed = renderBattleReportHtml(summary({ players: {}, rounds: { 14: { ...wave, boss_damage: { 1: 4500, 2: 0 },
    boss_percent: { 1: 9 }, boss_official: [{ player: 3, identifier: 7, damage: 500 }], boss_uplink: { 4: 100 }, boss_round_basis: 'inferred' } } }), '');
  assert.match(mixed, /服务器结算：1、2号 · 榜单明细：3号 · 本端上报：4号/);
  assert.match(mixed, /占 Boss 血量：1号 9%/);
  assert.match(mixed, /回合归属待校正/);
  for (const n of ['5,100', '4,500', '0', '≥500', '100']) assert.ok(mixed.includes(`<strong>${n}</strong>`), `expected <strong>${n}</strong>`);
  assert.equal(mixed.match(/class="share">—/g)?.length ?? 0, 0);
  for (const pct of ['88.2%', '9.8%', '2%']) assert.ok(mixed.includes(`<span class="share">${pct}</span>`), `expected share ${pct}`);
  assert.ok(mixed.includes('<span class="damage-threshold-status">未达触发门槛</span>'), 'surviving 0-damage Boss seat must match live threshold wording');
  assert.ok(!mixed.includes('<span class="share">0%</span>'), 'surviving 0-damage Boss seat must not emit misleading 0% share');
});

test('the document keeps text literal, all links, enemy ranks and deterministic product-branded filenames', () => {
  const report = readBattleReport(demoReport('settled'));
  report.names[3] = '<b title="昵称">A|B</b>&';
  const r = summarizeBattleReport({ ...entry, label: '合成:对局/甲' }, report, true, date);
  assert.equal(r.filename, 'PRTS战报_合成_对局_甲_20261123-1542');
  const html = renderBattleReportHtml(r, css);
  assert.match(html, /<b>PRTS 卫戍终端<\/b>/);
  assert.match(html, /<footer>PRTS 卫戍终端 · Stronghold Protocol<\/footer>/);
  assert.match(html, /&lt;b title=&quot;昵称&quot;&gt;A\|B&lt;\/b&gt;&amp;/);
  assert.doesNotMatch(html, /<b title="昵称">|另有队友间兜底/);
  assert.match(html, /class="enemy boss"><span>鼠王<\/span><b>×1/);
  assert.match(html, /class="enemy elite"><span>重装防御者<\/span><b>×3/);
  assert.match(html, /content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"/);
  assert.match(html, /@media print/);
  assert.doesNotMatch(html, /<script\b|<link\b|\bsrc=|https?:\/\//i);
  for (const link of r.rounds[8].links) assert.ok(html.includes(link));

  const telemetry = summarizeBattleReport({ ...entry, label: '合成:对局/甲' }, report, true, date, TELEMETRY_REPORT_BRAND);
  assert.equal(telemetry.filename, 'PRTS战报Lite_合成_对局_甲_20261123-1542');
  const telemetryHtml = renderBattleReportHtml(telemetry, css, TELEMETRY_REPORT_BRAND);
  assert.match(telemetryHtml, /<b>PRTS 卫戍终端\[Lite\]<\/b>/);
  assert.match(telemetryHtml, /<footer>PRTS 卫戍终端\[Lite\] · Stronghold Protocol<\/footer>/);
  assert.doesNotMatch(telemetryHtml, /PRTS Stronghold/);
  assert.equal(STRONGHOLD_REPORT_BRAND.exportPrefix, 'PRTS战报');
});

test('embedded portraits render inline sprite icons, omit empty Boss column and collapse teammate assist kinds', () => {
  const r = summary({
    capture: { self: 4 }, players: {},
    rounds: {
      2: {
        leaks: { 1: 2, 2: 0, 3: 0, 4: 0 }, leaks_status: 'reported', self_leaks: 0,
        assists_status: 'reported', assists_others: { 3: 2 },
        assist_pairs: [{ killer: 3, owner: 1, count: 2 }],
        assist_enemies: [{ id: 'enemy_a', name: '深池逐火战士', count: 2, killer: 3, owner: 1 }],
        uncovered_status: 'reported', uncovered_leaks: {},
      },
    },
  });
  const html = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND, {
    dataUrl: 'data:image/png;base64,AA==', ids: ['enemy_a', 'enemy_b'],
  });
  assert.match(html, /class="players no-boss"/);
  assert.doesNotMatch(html, />Boss 输出</);
  assert.match(html, /\.enemy-ico\{[^}]*data:image\/png;base64,AA==/);
  assert.match(html, /<i class="enemy-ico" style="background-position:0% 0" aria-hidden="true"><\/i><span>深池逐火战士<\/span><b>×2<\/b>/);
  assert.equal(html.match(/class="kinds"/g)?.length, 1);
  assert.doesNotMatch(html, /未记录怪种/);
});

test('uplink-only round where everyone leaked infers skipped assist and counts net leaks', () => {
  const r = summary({
    capture: { match: 1, round: 0, self: 4 }, players: {},
    rounds: {
      7: {
        self_leaks: 1, leaks: { 4: 1 }, leaks_status: 'reported',
        assists_status: 'reported', assists_others: { 3: 1 },
        assist_pairs: [{ killer: 3, owner: 4, count: 1 }],
        uncovered_status: 'reported', uncovered_leaks: {},
      },
      8: { self_leaks: 1, assists_status: 'unknown', uncovered_status: 'unknown' },
      9: {
        self_leaks: 2, leaks: { 4: 2 }, leaks_status: 'reported',
        assists_status: 'reported', assists_others: { 2: 2 },
        assist_pairs: [{ killer: 2, owner: 4, count: 2 }],
        uncovered_status: 'reported', uncovered_leaks: {},
      },
    },
  });
  assert.equal(r.rounds[1].number, 8);
  assert.equal(r.rounds[1].tone, 'breached');
  assert.equal(r.rounds[1].label, '未进协防 · 本路净漏');
  assert.equal(exportCount(r.rounds[1].net), '≥1');
  assert.equal(exportCount(r.net), '≥1');
});

test('exported document embeds inline operator avatar sprite strip, segmented Boss HP bar, and pressure SVG without external src', () => {
  const r = summary(demoReport('coop_boss'));
  assert.equal(r.bosses.length, 1);
  assert.equal(r.bosses[0].operators[0].name, '“暴躁铁皮”');
  assert.ok(r.players[1].deployed.some(u => u.name === '“暴躁铁皮”'));
  const html = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND, {
    dataUrl: 'data:image/png;base64,AA==',
    ids: ['enemy_1002_nsabr'],
    opDataUrl: 'data:image/png;base64,BB==',
    opNames: ['“暴躁铁皮”', '艾雅法拉'],
  });
  assert.match(html, /\.op-ico\{background-image:url\("data:image\/png;base64,BB=="\)/);
  assert.match(html, /class="op-ico is-md" style="background-position:0% 0"/);
  assert.match(html, /首领削血分布/);
  assert.match(html, /各回合漏怪与协防态势/);
  assert.doesNotMatch(html, /<script\b|<link\b|\bsrc=|https?:\/\//i);
  assert.doesNotMatch(html, /font-family=""/);
  assert.match(html, /font-family="&quot;MiSans&quot;/);
});

test('sanitizeSvgXml strips illegal XML 1.0 control characters while keeping valid whitespace and text', () => {
  const dirty = '<svg><text>玩家\u0000名\u0007\u0008\t\n\r\u000B\u000C\u000E\u001F\uFFFE\uFFFF_测试</text></svg>';
  assert.equal(sanitizeSvgXml(dirty), '<svg><text>玩家名\t\n\r_测试</text></svg>');
});

test('computeExportScales produces descending deduplicated scales capped by pixel limits with downscale fallbacks', () => {
  assert.deepEqual(computeExportScales(1160, 2000), [2, 1.25, 1, 0.75, 0.5]);

  const longScales = computeExportScales(1160, 10000);
  assert.equal(longScales[0], 1.2);
  assert.deepEqual(longScales.slice(1), [1, 0.75, 0.5]);

  assert.deepEqual(computeExportScales(1160, 16000), [0.75, 0.5]);
  assert.deepEqual(computeExportScales(1160, 24000), [0.5]);

  for (const invalid of [computeExportScales(0, 1000), computeExportScales(1160, 0), computeExportScales(1160, 40000)]) {
    assert.ok(invalid.length >= 1);
    assert.ok(invalid.every(s => Number.isFinite(s) && s > 0));
    for (let i = 1; i < invalid.length; i++) assert.ok(invalid[i - 1] > invalid[i]);
  }
});

test('Boss export merges official Top-3 with local uplink rows without collapsing same-seat duplicate operators', () => {
  const r = summary({
    capture: { self: 2 },
    players: {},
    rounds: {
      15: {
        boss_ended: true,
        boss_official: [
          { player: 2, identifier: 267, char_id: 'char_618_acrbot', operator_name: '“暴躁铁皮”', damage: 3400000 },
          { player: 4, identifier: 108, char_id: 'char_180_amgoat', operator_name: '艾雅法拉', damage: 500000 },
          { player: 4, identifier: 61, char_id: 'char_4119_wanqin', operator_name: '耶拉', damage: 360000 },
        ],
        boss_uplink_rows: [
          { player: 2, attacker: 501, char_id: 'char_618_acrbot', operator_name: '暴躁铁皮', damage: 3400000 },
          { player: 2, attacker: 502, char_id: 'char_618_acrbot', operator_name: '暴躁铁皮', damage: 1200000 },
          { player: 2, attacker: 22, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 620000 },
        ],
      },
    },
  });
  assert.equal(r.bosses.length, 1);
  // 同席位双“暴躁铁皮”不折叠，且本端第4名玛恩纳不丢失
  assert.deepEqual(
    r.bosses[0].operators.map(o => [o.name, o.seat, o.damage]),
    [
      ['“暴躁铁皮”', 2, 3400000],
      ['暴躁铁皮', 2, 1200000],
      ['玛恩纳', 2, 620000],
      ['艾雅法拉', 4, 500000],
      ['耶拉', 4, 360000],
    ],
  );
  // 2号位无结算总伤时取 Math.max(officialSum, localSum) = 5,220,000
  assert.equal(exportCount(r.bosses[0].seats[1].damage), '5,220,000');
  assert.equal(r.bosses[0].seats[1].source, '本端上报');
  assert.equal(exportCount(r.bosses[0].seats[3].damage), '860,000');
  assert.equal(r.bosses[0].seats[3].source, '榜单明细');
});

test('renderBattleReportHtml synchronizes theme attributes, vivid SVG chart palettes, and non-colliding 4-seat colors', () => {
  const r = summary(demoReport('coop_boss'), false);
  for (const themeId of ['endfield', 'protocol', 'ursus', 'closure'] as const) {
    const palette = getThemeChartPalette(themeId);
    const out = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND, undefined, themeId);
    assert.match(out, new RegExp(`<html lang="zh-CN" data-theme="${themeId}">`));
    assert.ok(out.includes(palette.ringTrack), `expected ${themeId} ringTrack ${palette.ringTrack}`);
    assert.ok(out.includes('MiSans'), `expected MiSans font in ${themeId}`);

    for (const selfSeat of [1, 2, 3, 4]) {
      const seatColors = [1, 2, 3, 4].map(s => resolveSeatChartColor(palette, s, s === selfSeat));
      assert.equal(new Set(seatColors).size, 4, `expected 4 distinct seat colors for ${themeId} self=${selfSeat}`);
    }
  }
});

test('export retains 10-operator deployedTotal (+N badge), splits Boss HP labels, aligns Section 03 seat colors, and syncs protocol swatches', () => {
  const base = demoReport('coop_boss') as Record<string, any>;
  const raw = {
    ...base,
    players: {
      1: '二十四字符超级无敌战术指挥官一号玩家测试',
      2: '二十四字符超级无敌战术指挥官二号玩家测试',
      3: '三号队员',
      4: '四号队员',
    },
    rounds: {
      ...base.rounds,
      14: {
        ...base.rounds[14],
        boss_hp: 10_000_000,
        boss_damage: { 1: 4_500_000, 2: 1_550_000, 3: 650_000, 4: 200_000 },
        boss_status: 'settlement',
      },
    },
    lineups: {
      1: {
        round: 14,
        shop_level: 6,
        deployed_count: 10,
        deployed: Array.from({ length: 10 }, (_, idx) => ({
          inst_id: idx + 1,
          char_id: `char_test_${idx}`,
          name: `测试干员${idx + 1}`,
          tier: 4,
          is_golden: idx < 2,
        })),
        bench: [],
        equips: [],
        shop_goods: [],
        squad: [],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 120,
      team_total_damage: 6_000_000,
      team_total_healing: 100_000,
      operators: [
        { char_id: 'char_4046_ebnhlz', name: '黑键', seat: 1, on_field: true, total_damage: 3_000_000, summon_damage: 0, physical: 0, arts: 3_000_000, true: 0, elemental: 0, healing: 0, active_dps: 25_000, pulse_dps: null, span_dps: 25_000, active_seconds: 120, presence_seconds: 120, hits: 10, share_ratio: 0.5, children: [] },
        { char_id: 'char_4064_mlynar', name: '玛恩纳', seat: 2, on_field: true, total_damage: 2_000_000, summon_damage: 0, physical: 2_000_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 16_667, pulse_dps: null, span_dps: 16_667, active_seconds: 120, presence_seconds: 120, hits: 10, share_ratio: 0.333, children: [] },
        { char_id: 'char_180_amgoat', name: '艾雅法拉', seat: 3, on_field: true, total_damage: 1_000_000, summon_damage: 0, physical: 0, arts: 1_000_000, true: 0, elemental: 0, healing: 0, active_dps: 8_333, pulse_dps: null, span_dps: 8_333, active_seconds: 120, presence_seconds: 120, hits: 10, share_ratio: 0.167, children: [] },
      ],
      rounds: {},
    },
  };

  const r = summary(raw, false);
  // 10-operator lineup preserves full deployedTotal and displays 8 avatars + +2 badge
  assert.equal(r.players[0].deployedTotal, 10);
  assert.equal(r.players[0].deployed.length, 8);

  const protocolPalette = getThemeChartPalette('protocol');
  const html = renderBattleReportHtml(
    r,
    `${css}\n@font-face{font-family:"MiSans";src:url("data:font/woff2;base64,d09GMg==") format("woff2");}`,
    STRONGHOLD_REPORT_BRAND,
    undefined,
    'protocol',
    true,
  );

  // Offline HTML allows data: fonts and embeds woff2 slice with zero external links
  assert.match(html, /font-src data:/);
  assert.match(html, /data:font\/woff2;base64,d09GMg==/);
  assert.doesNotMatch(html, /<script\b|<link\b|\bsrc=|https?:\/\//i);

  // +2 overflow badge for 10 deployed operators
  assert.match(html, /<span class="op-overflow" title="另有 2 名在场干员（共 10 人）">\+2<\/span>/);

  // Boss HP bar: 15% (>=10%) splits name & pct; 6% (4.5%..10%) shows compact pct; 2% (<4.5%) omits text (strict downward integer floor)
  assert.match(html, /<span class="seg-name">二十四字符超级无敌战术指挥官二号玩家测试<\/span><b class="seg-pct">15%<\/b>/);
  assert.match(html, /<em class="is-compact" style="color:[^"]+"><b class="seg-pct">6%<\/b><\/em>/);
  assert.doesNotMatch(html, />2%<\/b>/);

  // Protocol swatch-help / swatch-leak strictly match SVG chart.blue / chart.crimson
  assert.ok(html.includes(`<i class="swatch-leak" style="background:${protocolPalette.crimson}"></i>`));
  assert.ok(html.includes(`<i class="swatch-help" style="background:${protocolPalette.blue}"></i>`));

  // Section 03 telemetry bars use resolveSeatChartColor matching Section 02
  const selfSeat = r.players.find(p => p.self)?.seat ?? null;
  for (const seat of [1, 2, 3]) {
    const expectedColor = resolveSeatChartColor(protocolPalette, seat, selfSeat === seat);
    assert.ok(
      html.includes(`background:${expectedColor}`),
      `expected Section 03 operator bar for seat ${seat} to use ${expectedColor}`,
    );
  }
});

test('R3-Fix-1: partial boss_damage fills missing seat lowerBound with player nicknames, unified 万 units, sorted Section 03, and single-line CSS', () => {
  const r = summary({
    capture: { self: 1 },
    players: {
      1: '测试博士',
      2: '三十六字符超级无敌战术指挥官二号玩家终极测试昵称超长截断验收',
      3: '三号队员',
      4: '四号队员',
    },
    battle_config: { boss_id: 'boss_1' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 20_225_000,
        boss_damage: { 1: 8_588_000, 2: 5_000_000, 4: 4_060_000 },
        boss_percent: { 1: 42, 2: 25, 3: 12, 4: 20 },
        boss_official: [
          { player: 1, identifier: 101, operator_name: '维什戴尔', damage: 6_120_000 },
          { player: 3, identifier: 102, operator_name: '锏', damage: 1_430_000 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 100,
      team_total_damage: 8_350_000,
      operators: [
        { char_id: 'char_low', name: '夜莺', seat: 4, on_field: true, total_damage: 800_000, summon_damage: 0, physical: 0, arts: 800_000, true: 0, elemental: 0, healing: 0, active_dps: 8_000, pulse_dps: null, span_dps: 8_000, active_seconds: 100, presence_seconds: 100, hits: 5, share_ratio: 0.096, children: [] },
        { char_id: 'char_top', name: '维什戴尔', seat: 1, on_field: true, total_damage: 6_120_000, summon_damage: 0, physical: 6_120_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 84_000, pulse_dps: null, span_dps: 61_200, active_seconds: 73, presence_seconds: 100, hits: 20, share_ratio: 0.733, children: [] },
        { char_id: 'char_mid', name: '锏', seat: 3, on_field: true, total_damage: 1_430_000, summon_damage: 0, physical: 1_430_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 14_300, pulse_dps: null, span_dps: 14_300, active_seconds: 100, presence_seconds: 100, hits: 10, share_ratio: 0.171, children: [] },
      ],
      rounds: {},
    },
  }, false);

  // P1-3: Seat 3 missing boss_damage is completed via max(bossOfficial 143万, bossPercent*bossHp 242.7万) with lowerBound: true
  const boss = r.bosses[0];
  assert.equal(boss.seats[2].damage?.value, 2_427_000);
  assert.equal(boss.seats[2].lowerBound, true);
  assert.equal(boss.total?.value, 20_075_000);
  // All 4 seats have non-null shares when team total > 0
  assert.equal(boss.seats.every(s => s.share !== null && s.share > 0), true);

  // P1-4: Section 03 telemetryOperators sorted strictly descending by totalDamage
  assert.deepEqual(r.telemetryOperators.map(o => o.name), ['维什戴尔', '锏', '夜莺']);
  assert.equal(r.telemetryOperators[0].activeDpsText, '8.4万/s');
  assert.equal(r.telemetryOperators[1].activeDpsText, '1.4万/s');

  const html = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND);
  // P1-3 & P1-5: Unified 万 units in Section 02 header (labeled 已观测输出 when partial) & seat legend + real nicknames + zero missing tracks
  assert.match(html, /已观测输出 <strong>≥?2,007\.5万<\/strong>/);
  assert.match(html, /1号 · 测试博士/);
  assert.match(html, /3号 · 三号队员/);
  assert.match(html, /<strong>858\.8万<\/strong>/);
  assert.match(html, /<strong>≥242\.7万<\/strong>/);
  assert.doesNotMatch(html, /class="track missing"/);
  assert.doesNotMatch(html, /class="share">—/);
  assert.match(html, /<td>8\.4万\/s<\/td>/);

  // Section 03 HTML order: 维什戴尔 appears before 锏 and 夜莺
  const teleStart = html.indexOf('干员伤害统计明细');
  const teleHtml = html.slice(teleStart);
  assert.ok(teleHtml.indexOf('维什戴尔') < teleHtml.indexOf('锏'));
  assert.ok(teleHtml.indexOf('锏') < teleHtml.indexOf('夜莺'));

  // P2-5: CSS single-line ellipsis on .identity bdi & .damage-seat-name
  assert.match(css, /\.identity\s*\{[^}]*flex-wrap:nowrap/);
  assert.match(css, /\.identity bdi\s*\{[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.damage-seat-name\s*\{[^}]*text-overflow:ellipsis/);
});

test('R4A-P0-1 / P1-6a / P2-5a: export Boss operator share matches full team denominator, marks eliminated Boss seats, and adapts clean-round aliveSeats', () => {
  const r = summary({
    capture: { self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: '测试博士', 2: '阵亡二号', 3: '三号队员', 4: '四号队员' },
    eliminated: { 2: 10, 4: 12 },
    rounds: {
      9: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 0, 2: 0, 3: 0, 4: 0 },
        self_leaks: 0,
        assists_status: 'skipped',
      },
      10: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 0, 2: 3, 3: 0, 4: 0 },
        self_leaks: 0,
        assists_status: 'skipped',
        uncovered_status: 'reported',
        uncovered_leaks: { 2: 3 },
      },
      11: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 0, 3: 0, 4: 0 },
        self_leaks: 0,
        assists_status: 'skipped',
      },
      13: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 0, 3: 0 },
        self_leaks: 0,
        assists_status: 'skipped',
      },
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        // Known team total = 6,939,000 (693.9万), while official Top-5 sum = 6,027,000 (602.7万).
        // Seat 2 (died R10) even reports server 0 and must still be treated as 未参战.
        boss_damage: { 1: 3_000_000, 2: 0 },
        boss_uplink: { 1: 3_000_000 },
        boss_official: [
          { player: 1, identifier: 101, operator_name: '维什戴尔', damage: 2_380_000 },
          { player: 3, identifier: 102, operator_name: '锏', damage: 1_747_000 },
          { player: 1, identifier: 103, operator_name: '黑键', damage: 1_900_000 },
        ],
        // Seat 4 died R12 (< 14) -> also 未参战; add seat 1 = 5,192,000 to verify 693.9万 total vs 602.7万 officialSum
      },
    },
  }, false);

  // Override test case with exact 693.9万 team total (seat 1 = 300万, seat 3 = 174.7万 official, seat 4 alive = 219.2万) & seat 2 dead at R10
  const bossCase = summary({
    capture: { self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: '测试博士', 2: '阵亡二号', 3: '三号队员', 4: '四号队员' },
    eliminated: { 2: 10 },
    rounds: {
      9: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0, 2: 0, 3: 0, 4: 0 }, self_leaks: 0, assists_status: 'skipped' },
      11: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0, 3: 0, 4: 0 }, self_leaks: 0, assists_status: 'skipped' },
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        boss_damage: { 1: 3_000_000, 2: 0, 4: 2_192_000 },
        boss_official: [
          { player: 1, identifier: 101, operator_name: '维什戴尔', damage: 2_380_000 },
          { player: 4, identifier: 103, operator_name: '黑键', damage: 1_900_000 },
          { player: 3, identifier: 102, operator_name: '锏', damage: 1_747_000 },
        ],
      },
    },
  }, false);

  // R4A-P0-1: team total = 6,939,000 > officialSum = 6,027,000 -> 锏 (174.7万) share is 25.2% (NOT 29%)
  const boss = bossCase.bosses[0];
  assert.equal(boss.total?.value, 6_939_000);
  const seat3 = boss.seats[2];
  assert.equal(seat3.shareText, '25.2%');
  assert.equal(seat3.lowerBound, true);
  const degenbrecher = boss.operators.find(op => op.name === '锏')!;
  assert.ok(degenbrecher);
  assert.equal(degenbrecher.shareText, '25.2%');
  for (const op of boss.operators) {
    const ownerSeat = boss.seats.find(s => s.seat === op.seat)!;
    assert.ok(ownerSeat.share !== null && op.share <= ownerSeat.share + 1e-6, `operator ${op.name} share ${op.share} must not exceed seat ${op.seat} share ${ownerSeat.share}`);
  }

  // R4A-P1-6a: seat 2 eliminated at R10 (< 14) is marked eliminatedRound=10 & 未参战, never listed under 未记录
  const seat2 = boss.seats[1];
  assert.equal(seat2.eliminatedRound, 10);
  assert.equal(seat2.damage, undefined);
  assert.equal(seat2.source, '未参战');

  const html = renderBattleReportHtml(bossCase, css, STRONGHOLD_REPORT_BRAND);
  assert.match(html, /class="damage is-elim"[^>]*data-seat="2"[^>]*data-elim="true"/);
  assert.match(html, /R10阵亡 · 未参战/);
  assert.match(html, /未参战：2号\(R10阵亡\)/);
  assert.doesNotMatch(html, /未记录：[^<]*2号/);
  assert.doesNotMatch(html, /<small>29%<\/small>/);

  // R4A-P2-5a: R9 has 4 alive -> 四路零漏; R11 has 3 alive -> 在场3路零漏; R13 in `r` has 2 alive -> 在场2路零漏
  assert.equal(bossCase.rounds.find(row => row.number === 9)?.aliveSeats, 4);
  assert.equal(bossCase.rounds.find(row => row.number === 11)?.aliveSeats, 3);
  assert.match(html, /R9<\/th><td colspan="3"><span class="outcome clean">全队无漏<\/span><span class="quiet-note">四路零漏，未触发协防<\/span>/);
  assert.match(html, /R11<\/th><td colspan="3"><span class="outcome clean">全队无漏<\/span><span class="quiet-note">在场3路零漏，未触发协防<\/span>/);

  const htmlTwoDead = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND);
  assert.equal(r.rounds.find(row => row.number === 13)?.aliveSeats, 2);
  assert.match(htmlTwoDead, /R13<\/th><td colspan="3"><span class="outcome clean">全队无漏<\/span><span class="quiet-note">在场2路零漏，未触发协防<\/span>/);
  assert.match(htmlTwoDead, /未参战：2号\(R10阵亡\)、4号\(R12阵亡\)/);

  // Solo mode clean round never prints 四路零漏 or 在场1路零漏
  const soloClean = renderBattleReportHtml(summary({
    capture: { self: 1 },
    battle_config: { mode_id: 'mode_single_15' },
    players: { 1: '单人玩家' },
    rounds: {
      3: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0 }, self_leaks: 0 },
    },
  }, false), css, STRONGHOLD_REPORT_BRAND);
  assert.match(soloClean, /<span class="quiet-note">本路零漏<\/span>/);
  assert.doesNotMatch(soloClean, /四路零漏|在场1路零漏/);
});

test('R5A-P0-4: export operator shares normalize by operator damage sum excluding stage devices and note env damage in Section 03', () => {
  const rawWithEnv = {
    capture: { match: 51, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        boss_damage: { 1: 3_000_000, 2: 1_500_000, 3: 850_000, 4: 200_000 },
        boss_status: 'settlement',
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'memory_readonly',
      coverage: 'full',
      logic_seconds: 80,
      team_total_damage: 5_550_000,
      operators: [
        // Backend share_ratio diluted by 200k stage device damage (300/555=54.1%, sum=96.4%),
        // whereas live BattleReportTelemetry normalizes by operator sum 535万 -> 56.1% / 28% / 15.9% (sum=100%).
        { char_id: 'char_1035_wisdel', name: '维什戴尔', seat: 1, on_field: true, total_damage: 3_000_000, summon_damage: 0, physical: 3_000_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 37_500, pulse_dps: null, span_dps: 37_500, active_seconds: 80, presence_seconds: 80, hits: 30, share_ratio: 3_000_000 / 5_550_000, children: [] },
        { char_id: 'char_4133_logos', name: '逻各斯', seat: 2, on_field: true, total_damage: 1_500_000, summon_damage: 0, physical: 0, arts: 1_500_000, true: 0, elemental: 0, healing: 0, active_dps: 18_750, pulse_dps: null, span_dps: 18_750, active_seconds: 80, presence_seconds: 80, hits: 20, share_ratio: 1_500_000 / 5_550_000, children: [] },
        { char_id: 'char_4116_blkkgt', name: '锏', seat: 3, on_field: true, total_damage: 850_000, summon_damage: 0, physical: 850_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 10_625, pulse_dps: null, span_dps: 10_625, active_seconds: 80, presence_seconds: 80, hits: 12, share_ratio: 850_000 / 5_550_000, children: [] },
      ],
      stage_devices: [
        { unit_id: 'trap_042_originium', name: '源石祭坛', total_damage: 200_000, physical: 0, arts: 0, true: 200_000, elemental: 0, healing: 0 },
      ],
      rounds: {},
    },
  };

  const r = summary(rawWithEnv, false);
  assert.deepEqual(
    r.telemetryOperators.map(o => [o.name, o.shareText]),
    [
      ['维什戴尔', '56.1%'],
      ['逻各斯', '28%'],
      ['锏', '15.9%'],
    ],
  );
  const shareSum = r.telemetryOperators.reduce((acc, o) => acc + o.sharePercent, 0);
  assert.ok(Math.abs(shareSum - 100) < 0.01, `operator shares must sum to 100%, got ${shareSum}`);
  assert.equal(r.telemetryStageDeviceDamage, 200_000);
  assert.equal(r.telemetryStageDeviceText, '20万');

  const html = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND);
  assert.match(html, /另含场地\/策略伤害 20万/);
  assert.match(html, /<span>56\.1%<\/span>/);
  assert.doesNotMatch(html, /<span>54\.1%<\/span>/);

  // Without stage device damage, Section 03 subtitle does not append env damage note
  const noEnv = summary({
    ...rawWithEnv,
    telemetry: { ...rawWithEnv.telemetry, stage_devices: [] },
  }, false);
  assert.equal(noEnv.telemetryStageDeviceDamage, 0);
  assert.doesNotMatch(renderBattleReportHtml(noEnv, css, STRONGHOLD_REPORT_BRAND), /另含场地\/策略伤害/);
});

test('R5A-P0-5: all-players-leaked rounds with uncovered_status=reported and empty uncovered_leaks match SeatTelemetryStrip, HUD, and export net leaks', () => {
  const raw = {
    capture: { match: 52, round: 7, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '测试博士', 2: '二号队员', 3: '三号队员', 4: '四号队员' },
    rounds: {
      4: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 6, 2: 8, 3: 6, 4: 4 },
        self_leaks: 6,
        assists_status: 'reported',
        assists_others: { 1: 0, 2: 2, 3: 2, 4: 2 },
        assist_pairs: [{ killer: 2, owner: 3, count: 2 }, { killer: 3, owner: 2, count: 2 }, { killer: 4, owner: 2, count: 2 }],
        uncovered_status: 'reported',
        uncovered_leaks: { 1: 6, 2: 4, 3: 4, 4: 4 }, // 18 escaped
      },
      6: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 3, 2: 4, 3: 2, 4: 2 }, // 11 total leaks
        self_leaks: 3,
        assists_status: 'skipped',
        all_players_leaked: true,
        uncovered_status: 'reported',
        uncovered_leaks: {}, // empty despite reported -> must count all 11 leaks as net escaped
      },
      7: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 1, 2: 2, 3: 1, 4: 1 }, // 5 total leaks (all alive leaked with assists_status=skipped, even if all_players_leaked omitted)
        self_leaks: 1,
        assists_status: 'skipped',
        uncovered_status: 'reported',
        uncovered_leaks: {},
      },
    },
  };

  const parsed = readBattleReport(raw);
  const exported = summarizeBattleReport(entry, parsed, false, date);
  assert.equal(exportCount(exported.rounds[0].net), '18');
  assert.equal(exportCount(exported.rounds[1].net), '11');
  assert.equal(exportCount(exported.rounds[2].net), '5');
  assert.equal(exportCount(exported.net), '34');

  const hudLeak = buildHudLeakData({
    parsed,
    leakCumulative: true,
    leakSelectedRound: 7,
    soloMode: false,
    selfSeat: 1,
  });
  assert.equal(hudLeak.totalEscaped, 34);

  const stripHtml = renderToStaticMarkup(createElement(SeatTelemetryStrip, { report: parsed, focusSeat: 1 }));
  assert.match(stripHtml, /逃\s*34/);
});

test('R5A-P1-4 / P2-4 / P0-2: Boss legend drops horizontal track column for wide nicknames, self seat chip widens, and TelemetryLite protects 6 nav tabs & rail wrap', () => {
  const r = summary({
    capture: { self: 1 },
    battle_config: { mode_id: 'mode_multi_hard', boss_id: 'boss_1' },
    players: { 1: '测试博士测试十二字', 2: '常规中文玩家昵称八字', 3: '三号队员', 4: '四号队员' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        boss_damage: { 1: 4_500_000, 2: 2_500_000, 3: 2_000_000, 4: 1_000_000 },
        boss_status: 'settlement',
      },
    },
  }, false);

  const html = renderBattleReportHtml(r, css, STRONGHOLD_REPORT_BRAND);
  assert.doesNotMatch(html, /class="track\b/);
  assert.match(html, /class="damage-underline"/);
  assert.match(css, /\.damage\s*\{[^}]*grid-template-columns:minmax\(0,1fr\) auto auto/);

  const reportCss = readFileSync(new URL('./battleReports.css', import.meta.url), 'utf8');
  assert.match(reportCss, /\.d-seat-button\[data-self="true"\]\s*\{[^}]*max-width:208px/);

  const liteCss = readFileSync(new URL('./telemetryLite.css', import.meta.url), 'utf8');
  assert.match(liteCss, /\.lite-nav\s*\{[^}]*flex-shrink:\s*0;[^}]*overflow:\s*visible;/s);
  assert.match(liteCss, /@container lite \(max-width: 1480px\)/);
  assert.match(liteCss, /\.lite-app\[data-window-mode="rail"\]\s+\.lite-tools\s*\{[^}]*flex-wrap:\s*wrap;/s);
});

test('R6A-P0-1 / P0-2 / P1-2 / P1-3 / P2-2: eliminated seat skipped-assist exact leaks, early Boss live telemetry fallback, 9-op count, and unified teamShare', () => {
  // 1) R6A-P0-1: Seat 2 dies at R6; R8 is all-alive-leaked (1:6, 3:5, 4:4 = 15) with assists_status='skipped'.
  // Must NOT add +1 ghost leak for dead Seat 2 or degrade exact 15 to ≥16.
  const elimBreachRaw = {
    capture: { match: 61, round: 8, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss' },
    players: { 1: '一号', 2: '阵亡二号', 3: '三号', 4: '四号' },
    eliminated: { 2: 6 },
    rounds: {
      6: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 0, 2: 10, 3: 0, 4: 0 },
        self_leaks: 0,
        assists_status: 'skipped',
        uncovered_status: 'reported',
        uncovered_leaks: { 2: 10 },
      },
      8: {
        phase: 'settle',
        leaks_status: 'reported',
        leaks: { 1: 6, 3: 5, 4: 4 },
        self_leaks: 6,
        all_players_leaked: true,
        assists_status: 'skipped',
        uncovered_status: 'reported',
        uncovered_leaks: {},
      },
    },
  };
  const elimSummary = summary(elimBreachRaw, false);
  const r8 = elimSummary.rounds.find(r => r.number === 8)!;
  assert.equal(exportCount(r8.gross), '15');
  assert.equal(exportCount(r8.net), '15');
  assert.equal(exportCount(elimSummary.gross), '25');
  assert.equal(exportCount(elimSummary.net), '25');

  // 2) R6A-P0-2: Early Boss telemetry arrives before server settlement; niceTicks(1, 4) has unique integer labels.
  const zeroTicks = niceTicks(1, 4).ticks.map(formatAxisNumber);
  assert.equal(new Set(zeroTicks).size, zeroTicks.length);

  const earlyBossParsed = readBattleReport({
    capture: { match: 62, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    players: { 1: '战术测试员甲', 2: '霜星护卫', 3: '莱塔尼亚弦手', 4: '炎国岁兽' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 18_500_000,
        boss_status: 'unknown',
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'memory_readonly',
      coverage: 'full',
      retained_round: 14,
      logic_seconds: 24,
      team_total_damage: 3_680_000,
      enemy_pool: {
        active_count: 1,
        defeated_count: 0,
        respawn_resets: 0,
        live_hp: 14_820_000,
        live_max_hp: 18_500_000,
        boss: { enemy_id: 'enemy_boss_1', name: '管', hp: 14_820_000, max_hp: 18_500_000 },
      },
      operators: [
        { char_id: 'char_1035_wisdel', name: '维什戴尔', seat: 1, on_field: true, total_damage: 2_180_000, summon_damage: 0, physical: 2_180_000, arts: 0, true: 0, elemental: 0, healing: 0, active_dps: 90_833, pulse_dps: null, span_dps: 90_833, active_seconds: 24, presence_seconds: 24, hits: 18, share_ratio: 0.592, children: [] },
        { char_id: 'char_4133_logos', name: '逻各斯', seat: 1, on_field: true, total_damage: 1_500_000, summon_damage: 0, physical: 0, arts: 1_500_000, true: 0, elemental: 0, healing: 0, active_dps: 62_500, pulse_dps: null, span_dps: 62_500, active_seconds: 24, presence_seconds: 24, hits: 14, share_ratio: 0.408, children: [] },
      ],
      rounds: {},
    },
  });
  const earlyBossMarkup = renderToStaticMarkup(
    createElement(BossDamage, {
      report: earlyBossParsed,
      number: 14,
      onRound: () => {},
      reference: null,
      onPreview: () => {},
    }),
  );
  assert.match(earlyBossMarkup, /368万/);
  assert.match(earlyBossMarkup, /1,482万/);
  assert.match(earlyBossMarkup, /维什戴尔/);
  assert.doesNotMatch(earlyBossMarkup, /尚未采到伤害/);

  // 3) R6A-P1-2, P1-3 & P2-2: 9 operators preserves totalOperators=9, strips “暴躁铁皮” quotes, and milestone seat uses unified 队 X% share
  const mixedRaw = {
    capture: { match: 63, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    players: { 1: '一号', 2: '阵亡二号', 3: '三号', 4: '四号' },
    eliminated: { 2: 6 },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 21_500_000,
        boss_status: 'reported',
        boss_damage: { 1: 9_120_000 },
        boss_percent: { 3: 24.8 },
        boss_uplink: { 4: 3_268_000 },
        boss_official: Array.from({ length: 9 }, (_, idx) => ({
          player: idx === 1 ? 3 : idx === 2 ? 4 : 1,
          identifier: 200 + idx,
          operator_name: idx === 0 ? '“暴躁铁皮”' : `测试干员${idx + 1}`,
          damage: 1_500_000 - idx * 100_000,
        })),
      },
    },
  };
  const mixedParsed = readBattleReport(mixedRaw);
  const mixedMarkup = renderToStaticMarkup(
    createElement(BossDamage, {
      report: mixedParsed,
      number: 14,
      onRound: () => {},
      reference: null,
      onPreview: () => {},
    }),
  );
  assert.match(mixedMarkup, /队 51\.5%/);
  assert.match(mixedMarkup, /队 30\.1%/);
  assert.match(mixedMarkup, /队 18\.4%/);
  assert.doesNotMatch(mixedMarkup, />达 24\.8%</);

  const mixedExport = summarizeBattleReport(entry, mixedParsed, false, date);
  assert.equal(mixedExport.bosses[0].totalOperators, 9);
  const mixedHtml = renderBattleReportHtml(mixedExport, css, STRONGHOLD_REPORT_BRAND);
  assert.match(mixedHtml, /9 名参战/);
  assert.match(mixedHtml, /全队输出/);
});

test('MiSans webfont slices use calibrated 100..1000 fvar + avar curve without local MiSans VF hijack', () => {
  const misansCss = readFileSync(new URL('../shared/misansFont.css', import.meta.url), 'utf8');
  const indexCss = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
  assert.doesNotMatch(misansCss, /local\("MiSans VF"\)/);
  assert.doesNotMatch(indexCss, /MiSans VF/);
  assert.doesNotMatch(css, /MiSans VF/);
  assert.match(indexCss, /font-synthesis:\s*none/);
  assert.match(css, /font-synthesis:\s*none/);

  const urls = Array.from(misansCss.matchAll(/url\("\/assets\/fonts\/misans\/(MiSansVF\.[0-9a-f]+\.\d+\.woff2)"\)/g), m => m[1]);
  assert.equal(urls.length, 56);
  assert.equal((misansCss.match(/font-weight:\s*100\s+1000;/g) ?? []).length, 56);

  for (const fileName of urls) {
    const fileUrl = new URL(`../../public/assets/fonts/misans/${fileName}`, import.meta.url);
    assert.ok(existsSync(fileUrl), `missing woff2 slice ${fileName}`);
  }

  // Verify binary WOFF2 table directory & calibrated fvar/avar on slice 0
  const buf = readFileSync(new URL(`../../public/assets/fonts/misans/${urls[0]}`, import.meta.url));
  assert.equal(buf.toString('ascii', 0, 4), 'wOF2');
  const numTables = buf.readUInt16BE(12);
  const totalCompSize = buf.readUInt32BE(20);
  const knownTags = [
    'cmap','head','hhea','hmtx','maxp','name','OS/2','post','cvt ','fpgm','glyf','loca','prep','CFF ','VORG','EBDT','EBLC','gasp','hdmx','kern','LTSH','PCLT','VDMX','vhea','vmtx','BASE','GDEF','GPOS','GSUB','EBSC','JSTF','MATH','CBDT','CBLC','COLR','CPAL','SVG ','sbix','acnt','avar','bdat','bloc','bsln','cvar','fdsc','feat','fmtx','fvar','gvar','hsty','just','lcar','mort','morx','opbd','prop','trak','Zapf','Silf','Glat','Gloc','Feat','Sill',
  ];
  const readBase128 = (b: Buffer, start: number): [number, number] => {
    let acc = 0;
    let p = start;
    for (let i = 0; i < 5; i++) {
      const c = b[p++];
      acc = (acc << 7) | (c & 0x7f);
      if ((c & 0x80) === 0) return [acc, p];
    }
    throw new Error('bad base128');
  };
  let pos = 48;
  let uncompOff = 0;
  const tables: { tag: string; xformLen: number; offset: number }[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[pos++];
    const tagIdx = flags & 0x3f;
    const tag = tagIdx === 63 ? buf.toString('ascii', pos, (pos += 4)) : knownTags[tagIdx];
    const xformVer = (flags >> 6) & 3;
    let origLen: number;
    [origLen, pos] = readBase128(buf, pos);
    let xformLen = origLen;
    if ((tag === 'glyf' || tag === 'loca') ? xformVer === 0 : xformVer !== 0) {
      [xformLen, pos] = readBase128(buf, pos);
    }
    tables.push({ tag, xformLen, offset: uncompOff });
    uncompOff += xformLen;
  }
  const raw = brotliDecompressSync(buf.subarray(pos, pos + totalCompSize));
  const avar = tables.find(t => t.tag === 'avar');
  const fvar = tables.find(t => t.tag === 'fvar');
  assert.ok(avar, 'expected calibrated avar table in woff2');
  assert.ok(fvar, 'expected fvar table in woff2');
  const fv = raw.subarray(fvar.offset, fvar.offset + fvar.xformLen);
  const axesOff = fv.readUInt16BE(4);
  assert.equal(fv.readInt32BE(axesOff + 4) / 65536, 100);
  assert.equal(fv.readInt32BE(axesOff + 8) / 65536, 400);
  assert.equal(fv.readInt32BE(axesOff + 12) / 65536, 1000);
});

test('Phase 1 & 2 export parity: offline HTML matches live BossDamage 100% on 2v2 half-field attribution, unattributed .seg-rem stripe, floored % and shop_levels', () => {
  // Case A: 4-alive R14 defeated without server totals -> Group 2 [3,2] 916.4万, Group 1 [4,1] 1,712.2万, 11.1% unattributed stripe
  const raw4Alive = {
    capture: { match: 880, round: 14, self: 3 },
    players: { 1: '异侧一', 2: '同场二', 3: '本机三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    defeated_boss_rounds: [14],
    shop_levels: { 1: 5, 2: 5, 3: 6, 4: 5 },
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_500,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_500,
        boss_plan: {
          id: 'boss_1',
          group_sizes: [
            { group: 1, players: 2, seats: [4, 1] },
            { group: 2, players: 2, seats: [3, 2] },
          ],
        },
        boss_group_coverage: { 1: 0, 2: 1.0 },
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 14_191_000 },
        ],
      },
    },
  };
  const parsed4 = readBattleReport(raw4Alive);
  const sum4 = summarizeBattleReport(entry, parsed4, false, date);
  const exportHtml4 = renderBattleReportHtml(sum4, css);
  const liveHtml4 = renderToStaticMarkup(createElement(BossDamage, {
    report: parsed4, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));

  // Shop levels backfilled on players even without lineups
  assert.equal(sum4.players.find(p => p.seat === 3)?.shopLevel, 6);
  assert.equal(sum4.players.find(p => p.seat === 1)?.shopLevel, 5);

  // Partial non-server totals must NOT fabricate misleading local team share; 2v2 opposite half-field splits proportionally with ≈ and strict range
  const boss4 = sum4.bosses[0];
  assert.equal(boss4.unattributedHp, 2_930_700);
  assert.equal(boss4.remainingUnattributedHp, 0);
  assert.equal(boss4.hasProportionalSplit, true);
  assert.equal(boss4.seats[2].share, null);
  assert.equal(boss4.seats[2].shareText, '血13%');
  assert.equal(boss4.seats[1].shareText, '血21%');
  assert.equal(boss4.seats[3].shareText, '血63%');
  assert.equal(boss4.seats[0].residualKind, 'cap');
  assert.equal(boss4.seats[0].shareText, '血1%');
  assert.equal(boss4.allocatedOperators.length, 4);
  const boss4ClosedTotal = boss4.operators.reduce((s, o) => s + o.damage, 0)
    + boss4.allocatedOperators.reduce((s, a) => s + a.damage, 0);
  assert.equal(boss4ClosedTotal, 26_285_500);

  // Both live BossDamage and offline HTML export render identical normal solid segments, clean totals, and zero stripes/proportional jargon
  for (const doc of [liveHtml4, exportHtml4.split('</style>').pop() ?? exportHtml4]) {
    assert.match(doc, /100% · 已击破/);
    assert.doesNotMatch(doc, /含比例分配|异侧按占比分配|全队估算|data-split="true"|repeating-linear-gradient/);
    assert.match(doc, /同场实测 \(2·3席\) 916\.4万/);
    assert.match(doc, /异侧合计 \(1·4席\) 1,712\.2万/);
    assert.match(doc, /其余未上榜干员/);
    assert.match(doc, /其余单卡/);
    assert.doesNotMatch(doc, /data-kind="unattributed"/);
  }
  assert.match(exportHtml4, /占 Boss 血量：1号 1% · 2号 21% · 3号 13% · 4号 63%/);
  assert.match(exportHtml4, /<span class="seg-name">异侧四<\/span><b class="seg-pct">63%<\/b>/);

  // Case B: 3-alive R14 -> sole alive Seat 4 gets exact ≈1,712.2万 (65%), unattributed = 0, no unattributed .seg-rem stripe
  const raw3Alive = {
    ...raw4Alive,
    capture: { match: 881, round: 14, self: 3 },
    eliminated: { 1: 10 },
  };
  const parsed3 = readBattleReport(raw3Alive);
  const sum3 = summarizeBattleReport(entry, parsed3, false, date);
  const exportHtml3 = renderBattleReportHtml(sum3, css);
  const liveHtml3 = renderToStaticMarkup(createElement(BossDamage, {
    report: parsed3, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));

  assert.equal(sum3.bosses[0].unattributedHp, 0);
  assert.equal(sum3.bosses[0].allSeatsExact, true);
  assert.equal(sum3.bosses[0].seats[3].residualKind, 'exact');
  assert.equal(sum3.bosses[0].seats[3].shareText, '跨场推算 · 血65%');

  for (const doc of [liveHtml3, exportHtml3]) {
    assert.match(doc, /100% · 已击破/);
    assert.match(doc, /≈1,712\.2万/);
    assert.match(doc, /跨场推算 · 血65%/);
    assert.doesNotMatch(doc, /data-kind="unattributed"/);
  }

  // Case C: Section 02 & Section 03 operator share parity (41.2%) under coop_boss protocol telemetry + floored mid-fight Boss HP bar (19.9% / 80.1%)
  const rawShareParity = {
    capture: { match: 882, round: 14, self: 2 },
    players: { 1: '异侧一', 2: '本机二', 3: '同场三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    defeated_boss_rounds: [14],
    shop_levels: { 2: 6 },
    lineups: {
      2: { round: 14, shop_level: 5, deployed: [], bench: [], equips: [], shop_goods: [], squad: [] },
    },
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 26_285_550,
        boss_live_hp: 0,
        boss_dealt_hp: 26_285_550,
        boss_uplink: { 2: 5_543_100, 3: 3_620_700 },
        boss_official: [
          { player: 4, identifier: 101, char_id: 'char_4145_belone', operator_name: '贝洛内', damage: 10_841_000 },
          { player: 4, identifier: 102, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 3_350_000 },
        ],
      },
    },
    telemetry: {
      scope: 'coop_boss',
      source: 'protocol_wire',
      coverage: 'protocol',
      logic_seconds: 80,
      team_total_damage: 26_285_550,
      operators: [
        { char_id: 'char_4145_belone', name: '贝洛内', seat: 4, on_field: true, total_damage: 10_841_000, active_dps: 135_512, share_ratio: 0.412 },
        { char_id: 'char_2', name: '本机主C', seat: 2, on_field: true, total_damage: 5_543_100, active_dps: 69_289, share_ratio: 0.211 },
        { char_id: 'char_3', name: '同场副C', seat: 3, on_field: true, total_damage: 3_620_700, active_dps: 45_259, share_ratio: 0.138 },
        { char_id: 'char_4064_mlynar', name: '玛恩纳', seat: 4, on_field: true, total_damage: 3_350_000, active_dps: 41_875, share_ratio: 0.127 },
      ],
      rounds: {},
    },
  };
  const sumParity = summary(rawShareParity, false);
  assert.equal(sumParity.players.find(p => p.seat === 2)?.shopLevel, 6, 'export player shopLevel takes max(lineup, shopLevels)');
  assert.equal(sumParity.bosses[0].operators[0].shareText, '41.2%');
  assert.equal(sumParity.telemetryOperators[0].shareText, '41.2%');
  assert.equal(sumParity.telemetryCoopBossFullDenom, true);
  const htmlParity = renderBattleReportHtml(sumParity, css);
  assert.match(htmlParity, /联机首领战按全队实削血量折算占比/);
  assert.match(htmlParity, /<span class="seg-name">异侧四<\/span><b class="seg-pct">63%<\/b>/);

  // Mid-fight Boss HP bar anti-rounding: 19.99% floors strictly to 19.9% & complementary remain is 80.1%
  const midFloorSum = summary({
    capture: { match: 883, round: 14, self: 1 },
    players: { 1: '一号', 2: '二号', 3: '三号', 4: '四号' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    rounds: {
      14: {
        phase: 'boss',
        boss_hp: 10_000_000,
        boss_live_hp: 8_001_000,
        boss_dealt_hp: 1_999_000,
        boss_uplink: { 1: 1_999_000 },
      },
    },
  }, true);
  assert.equal(midFloorSum.bosses[0].hpBar?.headerRightText, '已削血 19.9% · 剩余 80.1%');
  assert.equal(midFloorSum.bosses[0].hpBar?.remainPctText, '80.1');
});

test('3.1.2: offline export summary and HTML include skill/module/equip loadout chips and covenant opCount + stacks', () => {
  const richExportSum = summary({
    capture: { match: 970, round: 14, self: 1 },
    battle_config: { mode_id: 'mode_multi_abyss', stage_id: 'act3autochess_m05' },
    players: { 1: '本机导出席', 2: '队友二号', 3: '队友三号', 4: '队友四号' },
    rounds: {
      10: { phase: 'settle', leaks_status: 'reported', leaks: { 1: 0, 2: 0, 3: 0, 4: 0 }, self_leaks: 0 },
    },
    lineups: {
      1: {
        round: 14,
        shop_level: 6,
        strategist: '维什戴尔',
        piece_count: 2,
        deployed_count: 2,
        deployed: [
          {
            inst_id: 1,
            char_id: 'char_4009_irene',
            name: '艾丽妮',
            tier: 5,
            is_golden: true,
            skill_index: 3,
            uniequip_id: 'uniequip_002_irene',
            equip_ids: [701],
          },
          {
            inst_id: 2,
            char_id: 'char_4065_judge',
            name: '斥罪',
            tier: 5,
            is_golden: false,
            skill_index: 2,
            uniequip_id: 'uniequip_002_judge',
            equip_ids: [],
          },
        ],
        bench: [],
        equips: [
          { inst_id: 701, identifier: 1, chess_id: '', trap_id: 'trap_1040_acarm040', name: '伊比利亚骨刺刀', tier: 5, is_golden: true, item_type: 'EQUIP' },
        ],
        shop_goods: [],
        squad: [],
        active_bonds: [
          { bond_id: 'siracusaShip', count: 6, base_stacks: 140, temp_stacks: 45, stacks: 185, active: true },
        ],
      },
    },
  }, false);

  const p1 = richExportSum.players[0];
  assert.equal(p1.deployed[0].summaryText, '艾丽妮★ [S3·Y模 | 伊比利亚骨刺刀★]');
  assert.equal(p1.deployed[1].summaryText, '斥罪 [S2·X模]');
  assert.equal(p1.covenants[0].label, '叙拉古 185层');
  assert.equal(p1.covenants[0].opCount, 6);
  assert.equal(p1.covenants[0].stacks, 185);

  const exportedHtml = renderBattleReportHtml(richExportSum, css, STRONGHOLD_REPORT_BRAND);
  assert.match(exportedHtml, /艾丽妮★ \[S3·Y模 \| 伊比利亚骨刺刀★\]/);
  assert.match(exportedHtml, /斥罪 \[S2·X模\]/);
  assert.match(exportedHtml, /叙拉古 185层/);
  assert.match(exportedHtml, /class="bond-chip"/);
  assert.match(exportedHtml, /class="op-loadout-chip is-gold"/);
});

test('only boss_9 shows unattributed settlement remainder, distinct from unknown uplink hits', () => {
  const wave = {
    phase: 'settle', boss_status: 'settlement', boss_ended: true, boss_live_hp: 0, boss_hp: 8_000_000,
    boss_damage: { 1: 4_223_059, 2: 2_000_000, 3: 1_776_941, 4: 0 },
    boss_uplink: { 1: 4_240_655 },
    boss_uplink_rows: [
      { player: 1, attacker: 100, source: 1, operator_name: '蓝毒', damage: 4_000_000 },
      { player: 1, attacker: -1, source: 0, damage: 240_655 },
    ],
    boss_official: [{ player: 2, identifier: 101, operator_name: '锏', damage: 1_500_000 }],
    boss_plan: { group_sizes: [{ group: 1, players: 2, seats: [1, 2] }, { group: 2, players: 1, seats: [3] }] },
  };
  const parsed = readBattleReport({
    capture: { match: 97004, round: 15, self: 1 },
    players: { 1: '本机一', 2: '队友二', 3: '队友三', 4: '退局四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_2', hidden_boss_id: 'boss_9' },
    rounds: { 14: wave, 15: wave },
  });
  const result = summarizeBattleReport(entry, parsed, false, date);
  const [normal, hidden] = result.bosses;
  assert.deepEqual(normal.allocatedOperators.map(a => [a.seat, a.label, a.sublabel]), [
    [3, '其余单卡', '未入前3席位 · 精确余量'], [2, '其余单卡', '未入前3单卡 · 精确余量'],
  ]);
  assert.equal(hidden.total?.value, 8_000_000);
  assert.equal(hidden.total?.quality, undefined);
  assert.equal(hidden.seats[0].damage?.value, 4_223_059);
  assert.equal(hidden.seats[0].source, '服务器结算');
  assert.equal(hidden.seats[3].damage, undefined);
  assert.equal(hidden.seats[3].eliminatedRound, undefined);
  assert.equal(result.players[3].boss, undefined);
  assert.deepEqual(hidden.allocatedOperators.map(a => [a.seat, a.damage, a.label, a.sublabel]), [
    [3, 1_776_941, '未归属伤害', '席位总伤减去上榜单卡'],
    [2, 500_000, '未归属伤害', '席位总伤减去上榜单卡'],
    [1, 223_059, '未归属伤害', '席位总伤减去上榜单卡'],
  ]);
  const telemetry = (selectedRound: number | 'live') => computeTelemetryAllocatedRows({
    report: parsed, selectedRound, seatFilter: 'all', shareDenom: 8_000_000,
  });
  assert.deepEqual(telemetry(15).map(a => [a.seat, a.damage, a.label, a.sublabel]),
    hidden.allocatedOperators.map(a => [a.seat, a.damage, a.label, a.sublabel]));
  assert.deepEqual(telemetry('live').filter(a => a.seat === 2).map(a => [a.label, a.damage, a.share]),
    [['其余单卡', 500_000, 0.0625], ['未归属伤害', 500_000, 0.0625]]);
  const live = (number: number) => renderToStaticMarkup(createElement(BossDamage, {
    report: parsed, number, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  const offline = renderBattleReportHtml(result, css);
  assert.doesNotMatch(live(14), /碎铳之簧|部件传导伤害/);
  assert.match(live(14), /aria-pressed="true">R14/);
  assert.match(live(15), /aria-pressed="true">R15/);
  assert.match(offline, /未参战：4号\(未列入分组\)/);
  assert.match(offline, /未列入分组 · 未参战/);
  for (const doc of [live(15), offline]) {
    assert.equal(doc.match(/未归属伤害可能包含“碎铳之簧”传导/g)?.length, 1);
    assert.match(doc, /席位总伤减去上榜单卡/);
    assert.doesNotMatch(doc, /R(?:undefined)?阵亡|未达触发门槛|部件传导伤害|链接削血 · 本端实测/);
  }
  parsed.rounds.find(r => r.number === 15)!.bossPlanId = 'boss_10';
  assert.doesNotMatch(live(15), /碎铳之簧|未归属伤害/);
});

test('boss_9 distinguishes Top 10 overflow and opposite-field allocations without relabeling ordinary local gaps', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    player: 1, attacker: 100 + i, source: 1, operator_name: `测试干员${i}`, damage: 100_000,
  }));
  const result = summary({
    capture: { match: 97005, round: 15, self: 1 }, players: {},
    rounds: { 15: {
      phase: 'boss', boss_hp: 2_000_000, boss_live_hp: 0, boss_uplink: { 1: 1_200_000, 2: 200_000 },
      boss_plan: { id: 'boss_9', group_sizes: [{ group: 1, seats: [1, 2] }, { group: 2, seats: [3, 4] }] },
      boss_group_coverage: { 1: 1, 2: 0 },
      boss_uplink_rows: [...rows, { player: 1, attacker: -1, source: 0, damage: 100_000 }],
      boss_official: [{ player: 3, identifier: 200, operator_name: '锏', damage: 90_000 }],
    } },
  });
  const boss = result.bosses[0];
  assert.equal(boss.total?.value, 2_000_000);
  assert.equal(boss.operators.length, 10);
  const rem = boss.allocatedOperators;
  assert.equal(rem.find(a => a.seat === 1)?.sublabel, '含未入Top10单卡');
  assert.equal(rem.find(a => a.seat === 2)?.label, '其余单卡');
  assert.equal(rem.find(a => a.seat === 3)?.label, '未归属伤害');
  assert.equal(boss.seats[2].damage?.value, boss.seats[2].estimatedTotalDamage);
});

test('R1 regressions: 2v2 uplink remainder closure (A-P1-3), Top-10 export & #11+ folding parity (A-P1-4), and split-bar dark scrim contrast (A-P1-5)', () => {
  const date = new Date('2026-12-10T10:00:00.000Z');
  const entry = {
    label: '2026-12-10 R1',
    seenAt: date.getTime(),
  };
  const css = readFileSync(new URL('./battleReportDocument.css', import.meta.url), 'utf8');

  // 1. A-P1-3 & A-P1-5: 2v2 local uplink seat with 55万 remainder + proportional split contrast scrim
  const rawUplink = {
    capture: { match: 941, round: 14, self: 1 },
    players: { 1: '本机一', 2: '同场二', 3: '异侧三', 4: '异侧四' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    defeated_boss_rounds: [14],
    eliminated: { 2: 8 },
    rounds: {
      14: {
        phase: 'boss',
        boss_ended: true,
        boss_hp: 10_000_000,
        boss_live_hp: 0,
        boss_dealt_hp: 10_000_000,
        boss_plan: {
          id: 'boss_1',
          group_sizes: [
            { group: 1, players: 2, seats: [1, 2] },
            { group: 2, players: 2, seats: [3, 4] },
          ],
        },
        boss_group_coverage: { 1: 1, 2: 0 },
        boss_uplink: { 1: 4_200_000 },
        boss_official: [
          { player: 3, identifier: 1, char_id: 'char_4064_mlynar', operator_name: '玛恩纳', damage: 2_600_000 },
          { player: 1, identifier: 2, char_id: 'char_1035_wisdel', operator_name: '维什戴尔', damage: 2_400_000 },
          { player: 1, identifier: 3, char_id: 'char_129_bluep', operator_name: '蓝毒', damage: 1_250_000 },
          { player: 3, identifier: 4, char_id: 'char_4133_logos', operator_name: '逻各斯', damage: 950_000 },
          { player: 4, identifier: 5, char_id: 'char_1040_blaze2', operator_name: '烛煌', damage: 800_000 },
        ],
      },
    },
  };
  const parsedUplink = readBattleReport(rawUplink);
  const sumUplink = summarizeBattleReport(entry, parsedUplink, false, date);
  const b14 = sumUplink.bosses[0];
  const seat1Rem = b14.allocatedOperators.find(a => a.seat === 1);
  assert.ok(seat1Rem, 'expected seat 1 uplink remainder row');
  assert.equal(seat1Rem.damage, 550_000);
  const closedSum14 = b14.operators.reduce((s, o) => s + o.damage, 0)
    + b14.allocatedOperators.reduce((s, a) => s + a.damage, 0);
  assert.equal(closedSum14, 10_000_000);

  const exportHtml14 = renderBattleReportHtml(sumUplink, css);
  const liveHtml14 = renderToStaticMarkup(createElement(BossDamage, {
    report: parsedUplink, number: 14, onRound: () => {}, onPreview: () => {}, reference: null,
  }));
  const exportBody14 = exportHtml14.split('</style>').pop() ?? exportHtml14;
  assert.doesNotMatch(exportBody14, /data-split="true"|repeating-linear-gradient|含比例分配/);
  assert.doesNotMatch(liveHtml14, /data-split="true"|repeating-linear-gradient|含比例分配/);
  assert.match(exportBody14, /100% · 已击破/);
  assert.match(liveHtml14, /100% · 已击破/);

  // 2. A-P1-4: 11 operators -> Live & Offline Export both render Top 10 (#01..#10) and fold #11 into allocatedOperators
  const opNames = ['玛恩纳', '维什戴尔', '逻各斯', '烛煌', '蓝毒', '艾丽妮', '复奏', '铃兰', '空弦', '初雪', '安哲拉'];
  const opDamages = [2_000_000, 1_800_000, 1_500_000, 1_300_000, 1_100_000, 900_000, 800_000, 700_000, 600_000, 500_000, 800_000];
  // Put #11 as 400_000 so it sorts strictly last (#11)
  opDamages[10] = 400_000;
  const seat1Sum = opDamages.reduce((a, b) => a + b, 0); // 11_600_000
  const rawTop11 = {
    capture: { match: 942, round: 15, self: 1 },
    players: { 1: '本机一', 2: '二席', 3: '三席', 4: '四席' },
    battle_config: { mode_id: 'mode_multi_abyss', boss_id: 'boss_1' },
    defeated_boss_rounds: [15],
    rounds: {
      15: {
        phase: 'settle',
        boss_status: 'settlement',
        boss_ended: true,
        boss_hp: seat1Sum + 400_000,
        boss_live_hp: 0,
        boss_dealt_hp: seat1Sum + 400_000,
        boss_damage: { 1: seat1Sum, 2: 400_000, 3: 0, 4: 0 },
        boss_uplink: { 1: seat1Sum },
        boss_uplink_rows: opNames.map((name, i) => ({
          player: 1,
          attacker: 100 + i,
          source: 1,
          damage: opDamages[i],
          char_id: `char_test_${i}`,
          operator_name: name,
        })),
      },
    },
  };
  const parsed11 = readBattleReport(rawTop11);
  const sum11 = summarizeBattleReport(entry, parsed11, false, date);
  const b15 = sum11.bosses[0];
  assert.equal(b15.operators.length, 10);
  const s1Folded = b15.allocatedOperators.find(a => a.seat === 1);
  assert.ok(s1Folded, 'expected #11 truncated operator folded into seat 1 remainder');
  assert.equal(s1Folded.damage, 400_000);
  const closedSum15 = b15.operators.reduce((s, o) => s + o.damage, 0)
    + b15.allocatedOperators.reduce((s, a) => s + a.damage, 0);
  assert.equal(closedSum15, seat1Sum + 400_000);
  const exportHtml15 = renderBattleReportHtml(sum11, css);
  assert.match(exportHtml15, /参战干员输出排行（Top 10）/);
  assert.match(exportHtml15, /#10/);
  assert.match(exportHtml15, /复奏/);
});
