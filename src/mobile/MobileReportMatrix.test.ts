// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MobileCaptureRoundSummary } from './MobileCapturePanel';
import { buildMobileReportMetrics, MobileReportMatrix } from './MobileReportMatrix';

const zero = { seat: 1, leaked: 0, assisted: 0, escaped: 0, covered: 0 };
const known = { ...zero, leakKnown: true, assistKnown: true, escapeKnown: true };
function row(round: number, ...seats: MobileCaptureRoundSummary['seats']): MobileCaptureRoundSummary {
  return { round, seats, totalLeaks: 0, totalAssisted: 0, totalEscaped: 0, enemies: [] };
}

function render(rounds: MobileCaptureRoundSummary[], phase = 'prep', lite = false, seatCount = 1,
  { round = rounds.at(-1)!.round, elimRound = undefined }: { round?: number; elimRound?: number } = {}) {
  const seats = Array.from({ length: seatCount }, (_, i) => ({
    ...zero, elimRound: i === 1 ? elimRound : undefined, seat: i + 1, name: `席位${i + 1}`, hp: 5, shopLevel: 2, isSelf: i === 0,
  }));
  const leak = { round, totalLeaks: 0, assistKills: 0, uncoveredLeaks: 0, cumLeaks: 0, cumAssisted: 0, cumEscaped: 0, summary: '', enemies: [] };
  const html = renderToStaticMarkup(createElement(MobileReportMatrix, {
    lite, capture: { phase, round, rounds, seats, leak },
  }));
  return {
    title: html.match(/class="mlite-matrix-title">([^<]+)/)?.[1],
    summary: [...html.matchAll(/class="mlite-matrix-stat">([^<]+)/g)].map(match => match[1]),
    body: html.split('<tbody>')[1].split('</tbody>')[0],
  };
}

test('实时卡片、矩阵与选中回合按席位归属；完整新结算压过旧汇总，未结算不借用累计', () => {
  const seats = [{ ...known, leaked: 8, name: 'P1', hp: 8, shopLevel: 2, isSelf: true }];
  const leak = { round: 1, totalLeaks: 8, assistKills: 0, uncoveredLeaks: 0, cumLeaks: 8, summary: '', enemies: [] };
  const capture = { seats, round: 1, phase: 'settle', rounds: [row(1, known)], leak };
  assert.equal(buildMobileReportMetrics(capture).totals.leaked, 0);
  const current = buildMobileReportMetrics({ ...capture, phase: 'prep', round: 2 }, 2);
  assert.equal(current.displaySeats[0].leakKnown, false);
  assert.deepEqual(current.totals, { leaked: undefined, assisted: undefined, escaped: undefined });
  const corrected = buildMobileReportMetrics({ ...capture, rounds: [row(1, known), row(1, { ...known, leaked: 1 })] }, 1);
  assert.equal(corrected.totals.leaked, 1);
  assert.equal(corrected.displaySeats[0].leaked, 1);
});

for (const lite of [false, true]) {
  const brand = lite ? 'Lite' : 'Full';
  test(`${brand}：逐席结算优先于全局阶段，缺席与未确认均不作零`, () => {
    const result = render([row(1, known, { ...known, seat: 2, leakKnown: false, assistKnown: false, escapeKnown: false })], 'prep', lite, 3);
    assert.match(result.body, /class="is-zero"[^>]*>0<.*class="is-unknown".*>—<.*class="is-elim-cell".*>—</);
    assert.deepEqual(result.summary, ['漏—', '兜—', '逃—']);
    assert.deepEqual(render([row(1, known)], 'prep', lite).summary, ['漏0', '兜0', '逃0']);
  });

  test(`${brand}：每项 false 独立生效，已结束也不补零，保留其他已知正数`, () => {
    for (const [flag, index] of [['leakKnown', 0], ['assistKnown', 1], ['escapeKnown', 2]] as const) {
      const result = render([row(1, { ...known, [flag]: false })], 'end', lite);
      const expected = ['漏0', '兜0', '逃0'];
      expected[index] = expected[index][0] + '—';
      assert.deepEqual(result.summary, expected);
      assert.doesNotMatch(result.body, /class="is-zero"/);
      assert.ok(result.body.includes(expected[index]));
    }
    const partial = render([row(1, { ...known, leaked: 3, assisted: 2, escaped: 1, escapeKnown: false })], 'settle', lite);
    assert.match(partial.body, /兜\+2.*漏3/);
    assert.doesNotMatch(partial.body, /逃1|is-escape/);
  });

  test(`${brand}：311 本路确认零漏不等于协防已结算`, () => {
    const result = render([row(1, { ...known, assistKnown: false })], 'assist', lite);
    assert.match(result.body, /aria-label="兜底 未确认，漏怪 0，逃脱 0"/);
    assert.match(result.body, /兜—.*漏0.*逃0/);
    assert.deepEqual(result.summary, ['漏0', '兜—', '逃0']);
  });

  test(`${brand}：四席常驻，淘汰当回合保留，后续占位不算缺包或零`, () => {
    const four = [1, 2, 3, 4].map(seat => ({ ...known, seat }));
    const result = render([row(1, ...four), row(2, ...four)], 'end', lite, 4, { elimRound: 1 });
    const [latest, first] = result.body.split('</tr>');
    assert.match(latest, /R02.*aria-label="已淘汰">—/);
    assert.equal(latest.match(/class="is-zero"/g)?.length, 3);
    assert.equal(first.match(/class="is-zero"/g)?.length, 4);
    assert.deepEqual(result.summary, ['漏0', '兜0', '逃0']);
    const local = render([row(1, { ...known, elimRound: 1 }), row(2, { ...known, leaked: 7 })], 'end', lite);
    assert.match(local.body, /已淘汰/);
    assert.doesNotMatch(local.body, /漏7/);
  });

  test(`${brand}：矩阵使用采集回合，末条记录滞后时不确认全程零`, () => {
    const result = render([row(1, zero)], 'prep', lite, 1, { round: 3 });
    assert.match(result.title!, /R01–R03/);
    assert.match(result.body, /R01.*is-zero/);
    assert.deepEqual(result.summary, ['漏—', '兜—', '逃—']);
  });

  test(`${brand}：旧桥当前回合预填零和缺回合不能确认累计零`, () => {
    const result = render([row(1, zero), row(2, zero)], 'assist', lite);
    assert.match(result.body, /R02.*is-unknown.*R01.*is-zero/);
    assert.deepEqual(result.summary, ['漏—', '兜—', '逃—']);
    assert.match(render([row(1, { ...zero, leaked: 2 })], 'assist', lite).body, /漏2/);
    assert.deepEqual(render([row(1, zero)], 'settle', lite).summary, ['漏0', '兜0', '逃0']);
    assert.deepEqual(render([row(1, zero), row(3, zero)], 'end', lite).summary, ['漏—', '兜—', '逃—']);
  });
}
