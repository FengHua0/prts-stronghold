// 青逝痕 Tenkinoko 制作
import { exportCount, type ReportSummary } from './battleReportExport';
import { BOSS_TOP_OPERATORS_LIMIT } from './bossAttribution';
import { REPORT_BRAND, type ReportBrand } from '../brand/productBrand';
import type { TerminalThemeId } from '../shared/terminalThemes';
import {
  contrastInkForHex,
  formatAxisNumber,
  getThemeChartPalette,
  niceTicks,
  PRTS_FONT_NUM,
  PRTS_FONT_SANS,
  resolveSeatChartColor,
  type ThemeChartPalette,
} from './prtsChartKit';
import { formatTelemetryTotal } from './combatTelemetry';
import type { ExportPortraitStrip } from './battleReportPortraits';
import ranks from './reportEnemyRanks.json';

const elite = new Set(ranks.elite), boss = new Set(ranks.boss);
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const html = (text: string) => text.replace(/[&<>"']/g, ch => entities[ch]);
const pctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
type Round = ReportSummary['rounds'][number];

function seatPalette(seat: number, selfSeat: number | null, chart: ThemeChartPalette): string {
  return resolveSeatChartColor(chart, seat, selfSeat === seat);
}

function leakValue(metric: ReportSummary['net']) {
  const value = exportCount(metric);
  return metric && metric.value > 0 && metric.quality !== 'estimated' ? `<span class="loss">${value}</span>` : value;
}

function formatBossDamageMetric(metric: ReportSummary['bosses'][number]['total'], lowerBound = false): string {
  if (!metric) return '—';
  const text = formatTelemetryTotal(metric.value);
  const prefix = (lowerBound || metric.quality === 'minimum') && metric.value > 0
    ? '≥'
    : metric.quality === 'estimated' && metric.value > 0
      ? '≈'
      : '';
  return `${prefix}${text}`;
}

function sectionHead(n: number, title: string, note = '') {
  return `<header class="section-head"><h2><span class="section-no" aria-hidden="true">0${n}</span><span class="prts-slash" aria-hidden="true">//</span>${title}</h2>${note ? `<p>${html(note)}</p>` : ''}</header>`;
}

function operatorIconHtml(
  name: string,
  opSlots: Map<string, number>,
  opCount: number,
  sizeClass = '',
  golden = false,
) {
  const slot = opSlots.get(name);
  const cls = `op-ico${sizeClass ? ` ${sizeClass}` : ''}${golden ? ' is-gold' : ''}`;
  if (slot !== undefined && opCount > 0) {
    const pos = opCount > 1 ? (slot * 100) / (opCount - 1) : 0;
    return `<i class="${cls}" style="background-position:${pos}% 0" title="${html(name)}${golden ? '★' : ''}" aria-hidden="true"></i>`;
  }
  const clean = name.replace(/["“”'‘’「」『』]/g, '').trim();
  const mono = Array.from(clean)[0] || '?';
  return `<i class="${cls} is-fallback" title="${html(name)}${golden ? '★' : ''}" aria-hidden="true">${html(mono)}</i>`;
}

function roundPressureChartSvg(rounds: Round[], chart: ThemeChartPalette) {
  if (rounds.length < 2) return '';
  const points = rounds.map(r => ({
    round: r.number,
    leak: r.gross?.value ?? 0,
    help: r.helps?.value ?? 0,
    breached: r.tone === 'breached',
  }));
  const maxVal = Math.max(2, ...points.flatMap(p => [p.leak, p.help]));
  const scale = niceTicks(maxVal, 3);
  const w = 860;
  const h = 114;
  const padL = 34;
  const padR = 14;
  const padT = 16;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const slotW = plotW / points.length;
  const barW = Math.min(13, Math.max(4, slotW * 0.28));

  const plotBgRect = `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${chart.plotBg}" />`;
  const grids = scale.ticks.map(t => {
    const y = padT + plotH - (t / scale.top) * plotH;
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="${t === 0 ? chart.axisLine : chart.gridLine}" stroke-width="1"${t === 0 ? '' : ' stroke-dasharray="2 3"'} /><text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="${chart.labelMuted}" font-size="9.5" font-family="${html(PRTS_FONT_NUM)}">${formatAxisNumber(t)}</text>`;
  }).join('');

  const cols = points.map((p, i) => {
    const cx = padL + slotW * (i + 0.5);
    const lh = p.leak > 0 ? Math.max(2.5, (p.leak / scale.top) * plotH) : 0;
    const hh = p.help > 0 ? Math.max(2.5, (p.help / scale.top) * plotH) : 0;
    const ly = padT + plotH - lh;
    const hy = padT + plotH - hh;
    const bg = p.breached
      ? `<rect x="${(cx - slotW * 0.42).toFixed(1)}" y="${padT}" width="${(slotW * 0.84).toFixed(1)}" height="${plotH}" fill="${chart.crimsonSoft}" />`
      : '';
    const lBar = lh > 0
      ? `<rect x="${(cx - barW - 1).toFixed(1)}" y="${ly.toFixed(1)}" width="${barW.toFixed(1)}" height="${lh.toFixed(1)}" fill="${chart.crimson}" rx="1" /><text x="${(cx - barW / 2 - 1).toFixed(1)}" y="${(ly - 3).toFixed(1)}" text-anchor="middle" fill="${chart.crimsonBright}" font-size="9" font-weight="700" font-family="${html(PRTS_FONT_NUM)}">${p.leak}</text>`
      : '';
    const hBar = hh > 0
      ? `<rect x="${(cx + 1).toFixed(1)}" y="${hy.toFixed(1)}" width="${barW.toFixed(1)}" height="${hh.toFixed(1)}" fill="${chart.blue}" rx="1" /><text x="${(cx + barW / 2 + 1).toFixed(1)}" y="${(hy - 3).toFixed(1)}" text-anchor="middle" fill="${chart.blue}" font-size="9" font-weight="700" font-family="${html(PRTS_FONT_NUM)}">${p.help}</text>`
      : '';
    return `${bg}${lBar}${hBar}<text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="${chart.labelMuted}" font-size="9.5" font-family="${html(PRTS_FONT_NUM)}">R${p.round}</text>`;
  }).join('');

  return `<div class="chart-card"><div class="chart-head"><span><b class="prts-slash">//</b>各回合漏怪与协防态势</span><div class="chart-legend"><span><i class="swatch-leak" style="background:${chart.crimson}"></i>全队漏怪</span><span><i class="swatch-help" style="background:${chart.blue}"></i>全队协防</span></div></div><svg viewBox="0 0 ${w} ${h}" class="prts-svg" role="img" aria-label="各回合漏怪与协防柱状图">${plotBgRect}${grids}${cols}</svg></div>`;
}

function playerTable(r: ReportSummary, opSlots: Map<string, number>, opCount: number) {
  const showBoss = r.bosses.length > 0;
  const rows = r.solo ? r.players.slice(0, 1) : r.players;
  return `<table class="players${showBoss ? '' : ' no-boss'}" aria-label="${r.solo ? '单兵战绩总览' : '四人战绩总览'}"><colgroup><col class="identity-col"><col><col><col class="ratio-col">${showBoss ? '<col class="damage-col">' : ''}</colgroup>
<thead><tr><th scope="col">席位与阵容</th><th scope="col">累计漏怪</th><th scope="col">累计协防</th><th scope="col">零漏占比</th>${showBoss ? '<th scope="col">Boss 输出</th>' : ''}</tr></thead>
<tbody>${rows.map(p => {
    const metaParts = [p.shopLevel ? `${p.shopLevel}本` : '', p.strategist].filter(Boolean);
    const deployedShown = p.deployed?.length ?? 0;
    const deployedTotal = Math.max(deployedShown, p.deployedTotal ?? 0);
    const overflowCount = Math.max(0, deployedTotal - deployedShown);
    const hasRichLoadout = p.deployed.some(u => Boolean(u.loadoutDetail));
    const lineupHtml = deployedShown
      ? hasRichLoadout
        ? `<div class="player-lineup is-detailed">${p.deployed.map(u => `<span class="op-loadout-chip${u.isGolden ? ' is-gold' : ''}">${operatorIconHtml(u.name, opSlots, opCount, 'is-sm', u.isGolden)}<span class="op-loadout-txt">${html(u.summaryText)}</span></span>`).join('')}${overflowCount > 0 ? `<span class="op-overflow" title="另有 ${overflowCount} 名在场干员（共 ${deployedTotal} 人）">+${overflowCount}</span>` : ''}</div>`
        : `<div class="player-lineup">${p.deployed.map(u => operatorIconHtml(u.name, opSlots, opCount, 'is-sm', u.isGolden)).join('')}${overflowCount > 0 ? `<span class="op-overflow" title="另有 ${overflowCount} 名在场干员（共 ${deployedTotal} 人）">+${overflowCount}</span>` : ''}</div>`
      : '';
    const bondsHtml = p.covenants?.length
      ? `<div class="player-bonds">${p.covenants.map(b => `<span class="bond-chip" data-active="${b.active}" data-tier="${b.tierTone}" title="${html(b.title)}">${html(b.label)}</span>`).join('')}</div>`
      : '';
    const ratioBar = p.cleanPct !== null
      ? `<span class="mini-bar" aria-hidden="true"><i style="width:${Math.min(100, p.cleanPct).toFixed(1)}%"></i></span>`
      : '';
    return `<tr data-seat="${p.seat}"${p.self ? ' data-self="true"' : ''}${p.eliminatedRound !== undefined ? ' data-elim="true"' : ''}><th scope="row"><div class="identity"><span class="seat-index">${p.seat}号</span><bdi title="${html(p.name)}">${html(p.name)}</bdi>${p.self ? '<small class="self-mark">我</small>' : ''}${p.eliminatedRound !== undefined ? `<small class="elim-mark">R${p.eliminatedRound}阵亡</small>` : ''}${p.top ? `<small class="top-mark">${html(p.top)}</small>` : ''}</div>${metaParts.length || lineupHtml || bondsHtml ? `<div class="identity-sub">${bondsHtml}${lineupHtml}${metaParts.length ? `<span class="identity-meta">${html(metaParts.join(' · '))}</span>` : ''}</div>` : ''}</th>
<td>${leakValue(p.leaks)}</td><td>${exportCount(p.helps)}</td><td><div class="ratio-cell"><span>${html(p.cleanRatio).replace(/（\d+\/\d+）$/, '<wbr><span class="ratio-base">$&</span>')}</span>${ratioBar}</div></td>${showBoss ? `<td>${html(formatBossDamageMetric(p.boss, p.bossLowerBound))}</td>` : ''}</tr>`;
  }).join('')}</tbody></table>`;
}

function bossDonutSvg(
  slices: Array<{ label: string; value: number; color: string }>,
  centerVal: string,
  centerSub: string,
  chart: ThemeChartPalette,
) {
  const total = slices.reduce((s, d) => s + d.value, 0);
  const r = 37;
  const strokeWidth = 7.5;
  const circ = 2 * Math.PI * r;
  const valLen = centerVal.length;
  const valFontSize = valLen <= 5 ? 12.5 : valLen <= 7 ? 10.5 : valLen <= 8 ? 9.2 : 8.5;
  let offset = 0;
  const arcs = total > 0 ? slices.map(slice => {
    const ratio = slice.value / total;
    const dash = Math.max(0, ratio * circ - (slices.length > 1 ? 1.4 : 0));
    const cur = offset;
    offset += ratio * circ;
    return `<circle cx="48" cy="48" r="${r}" fill="none" stroke="${slice.color}" stroke-width="${strokeWidth}" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-cur).toFixed(2)}" transform="rotate(-90 48 48)" />`;
  }).join('') : '';
  return `<svg viewBox="0 0 96 96" class="boss-donut" role="img" aria-label="${html(centerSub)} ${html(centerVal)}"><circle cx="48" cy="48" r="44" fill="none" stroke="${chart.ringReticle}" stroke-width="1" stroke-dasharray="2 4" /><circle cx="48" cy="48" r="${r}" fill="none" stroke="${chart.ringTrack}" stroke-width="${strokeWidth}" />${arcs}<text x="48" y="46" text-anchor="middle" fill="${chart.labelStrong}" font-size="${valFontSize}" font-weight="700" font-family="${html(PRTS_FONT_NUM)}">${html(centerVal)}</text><text x="48" y="58" text-anchor="middle" fill="${chart.labelMuted}" font-size="8.5" font-family="${html(PRTS_FONT_SANS)}">${html(centerSub)}</text></svg>`;
}

function bossSection(
  r: ReportSummary,
  opSlots: Map<string, number>,
  opCount: number,
  chart: ThemeChartPalette,
) {
  const waves = r.bosses;
  if (!waves.length) return '';
  const selfSeat = r.players.find(p => p.self)?.seat ?? null;
  const seatNames = new Map<number, string>(r.players.map(p => [p.seat, p.name]));
  const scopedSeats = (w: ReportSummary['bosses'][number]) => (r.solo ? w.seats.slice(0, 1) : w.seats);
  const isBelowThresholdBossSeat = (
    s: ReportSummary['bosses'][number]['seats'][number],
    w: ReportSummary['bosses'][number],
  ) => !s.absence && (w.total?.value ?? 0) > 0 && s.damage != null && s.damage.value === 0 && (s.share === 0 || s.share === null);
  const sources = new Set(waves.flatMap(w => scopedSeats(w).filter(s => !s.absence).map(s => s.source)));
  const note = `数据口径：${sources.size === 1 ? [...sources][0] : sources.size > 1 ? '分席位记录' : '未记录'}`;
  return `<section>${sectionHead(2, 'Boss 伤害剖析', note)}<div class="boss-grid">${waves.map(w => {
    const notes: string[] = [];
    const waveSeats = scopedSeats(w);
    const activeSeats = waveSeats.filter(s => !s.absence);
    const absentSeats = waveSeats.filter(s => s.absence);
    const deadNote = absentSeats.length
      ? `未参战：${absentSeats.map(s => `${s.seat}号(${s.absence})`).join('、')}`
      : '';
    if (sources.size > 1) {
      const bySource = new Map<string, number[]>();
      for (const s of activeSeats) {
        const seats = bySource.get(s.source) ?? [];
        seats.push(s.seat);
        bySource.set(s.source, seats);
      }
      const provenance = [...bySource].map(([source, seats]) => bySource.size === 1 && !deadNote ? source : `${source}：${seats.join('、')}号`);
      if (deadNote) provenance.push(deadNote);
      if (provenance.length) notes.push(provenance.join(' · '));
    } else if (deadNote) {
      notes.push(deadNote);
    }
    const hp = waveSeats.flatMap(s => {
      if (s.hpShare === null || s.absence) return [];
      if (isBelowThresholdBossSeat(s, w) && s.hpShare === '0%') return [`${s.seat}号 未达触发门槛`];
      return [`${s.seat}号 ${s.hpShare}`];
    });
    if (hp.length) notes.push(`占 Boss 血量：${hp.join(' · ')}`);
    if (w.halfFieldText) notes.push(`2v2 半场归因：${w.halfFieldText}`);
    if (w.inferred) notes.push('回合归属待校正');

    const totalNum = w.total?.value ?? 0;
    const bossHp = w.bossHp ?? null;
    const hpDepletedPct = w.hpBar
      ? w.hpBar.dealtPct
      : (bossHp && bossHp > 0 ? Math.min(100, (totalNum / bossHp) * 100) : null);

    // Segmented Boss HP bar (shared 100% with live BossDamage via buildBossHpBarLayout)
    let hpBarHtml = '';
    if (w.hpBar) {
      const segsHtml = w.hpBar.segments.map(seg => {
        const rawName = seatNames.get(seg.seat)?.trim() || '';
        const label = rawName && rawName !== '未记录昵称' ? rawName : `${seg.seat}号`;
        const segColor = seatPalette(seg.seat, selfSeat, chart);
        const ink = contrastInkForHex(segColor);
        const pctText = seg.labelPctText;
        const inner = seg.widthPct >= 10
          ? `<em style="color:${ink}"><span class="seg-name">${html(label)}</span><b class="seg-pct">${pctText}</b></em>`
          : seg.widthPct >= 4.5
            ? `<em class="is-compact" style="color:${ink}"><b class="seg-pct">${pctText}</b></em>`
            : '';
        return `<span class="seg-fill" style="width:${seg.widthPct.toFixed(2)}%;background:${segColor}" title="${html(label)} ${pctText}">${inner}</span>`;
      }).join('');
      const unattrPct = w.hpBar.unattributedWidthPct;
      const unattrInner = unattrPct >= 10
        ? `<em>${html(w.hpBar.unattributedSegmentLabel)}</em>`
        : unattrPct >= 4.5
          ? `<em>${w.hpBar.unattributedPctText}%</em>`
          : '';
      const unattrHtml = unattrPct > 0
        ? `<span class="seg-rem" data-kind="unattributed" style="width:${unattrPct.toFixed(2)}%">${unattrInner}</span>`
        : '';
      const remPct = w.hpBar.remainPct;
      const remInner = remPct >= 10
        ? `<em>剩余 ${w.hpBar.remainPctText}%</em>`
        : remPct >= 4.5
          ? `<em>${w.hpBar.remainPctText}%</em>`
          : '';
      const remHtml = remPct > 0
        ? `<span class="seg-rem" data-kind="remain" style="width:${remPct.toFixed(2)}%">${remInner}</span>`
        : '';
      const headRight = w.defeated
        ? w.hpBar.headerRightText
        : `${w.hpBar.headerRightText} · 首领血量 ${formatTelemetryTotal(w.hpBar.bossMaxHp)}`;
      hpBarHtml = `<div class="boss-hp-wrap"><div class="boss-hp-head"><span>首领削血分布</span><b>${html(headRight)}</b></div><div class="seg-track">${segsHtml}${unattrHtml}${remHtml}</div><div class="seg-ruler"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></div></div>`;
    }

    // Donut slices (solo with operators -> operator donut; coop -> seat donut)
    const ops = w.operators ?? [];
    const donutSlices = r.solo && ops.length > 0
      ? ops.slice(0, 5).map((op, i) => ({ label: op.name, value: op.damage, color: chart.series[i % chart.series.length] }))
      : w.seats
          .filter(s => (s.damage?.value ?? 0) > 0)
          .sort((a, b) => (b.damage?.value ?? 0) - (a.damage?.value ?? 0))
          .map(s => ({ label: `${s.seat}号`, value: s.damage?.value ?? 0, color: seatPalette(s.seat, selfSeat, chart) }));
    const hasServerTotals = w.hasServerTotals || w.seats.some(s => s.source === '服务器结算' || s.source === '服务器记录');
    const centerVal = !r.solo && totalNum > 0
      ? formatTelemetryTotal(totalNum)
      : w.defeated ? '100%'
        : hpDepletedPct !== null ? `${pctFmt.format(hpDepletedPct)}%`
          : totalNum > 0 ? formatTelemetryTotal(totalNum) : '—';
    const centerSub = !r.solo && totalNum > 0
      ? (hasServerTotals || w.allSeatsExact || w.hasProportionalSplit ? '全队输出' : '已观测输出')
      : hpDepletedPct !== null ? '削血进度' : '累计输出';

    // Operator breakdown bars with embedded avatars + dedicated allocated/remainder section below
    const allocOps = w.allocatedOperators ?? [];
    const opMax = Math.max(1, ...ops.map(o => o.damage), ...allocOps.map(a => a.damage));
    const opScale = niceTicks(opMax, 3);
    const totalOpCount = w.totalOperators ?? ops.length;
    const allocOpsHtml = allocOps.length > 0
      ? `<div class="boss-alloc-divider"><span>${w.linkedDamageNote ? '未归属伤害与其余单卡' : '其余未上榜干员'}</span><small>按席位色块归集</small></div>${allocOps.map(alloc => {
          const barW = Math.max(3, (alloc.damage / opScale.top) * 100);
          const color = seatPalette(alloc.seat, selfSeat, chart);
          const ink = contrastInkForHex(color);
          return `<div class="boss-op-row is-allocated"><span class="op-rank">+</span><span class="seat-color-ico" style="background:${color};color:${ink}">${alloc.seat}席</span><span class="op-ident"><b>${html(alloc.label)}</b><small${w.linkedDamageNote ? ' style="white-space:normal;overflow-wrap:anywhere"' : ''}>${html(seatNames.get(alloc.seat) || `${alloc.seat}号`)} · ${html(alloc.sublabel)}</small></span><span class="op-track"><i style="width:${barW.toFixed(1)}%;background:${color}"></i></span><span class="op-nums"><b>${html(alloc.damageText)}</b><small>${html(alloc.shareText)}</small></span></div>`;
        }).join('')}`
      : '';
    const linkedNote = w.linkedDamageNote ? `<small class="wave-note">${html(w.linkedDamageNote)}</small>` : '';
    const opsHtml = ops.length > 0
      ? `<div class="boss-ops"><div class="boss-ops-head"><span>参战干员输出排行（Top ${Math.min(BOSS_TOP_OPERATORS_LIMIT, ops.length)}）</span><small>${totalOpCount} 名参战</small></div>${linkedNote}${ops.slice(0, BOSS_TOP_OPERATORS_LIMIT).map((op, i) => {
          const barW = Math.max(3, (op.damage / opScale.top) * 100);
          const color = r.solo ? chart.series[i % chart.series.length] : seatPalette(op.seat, selfSeat, chart);
          return `<div class="boss-op-row"><span class="op-rank">#${String(i + 1).padStart(2, '0')}</span>${operatorIconHtml(op.name, opSlots, opCount, 'is-md')}<span class="op-ident"><b>${html(op.name)}</b>${!r.solo ? `<small>${html(seatNames.get(op.seat) || `${op.seat}号`)}</small>` : ''}</span><span class="op-track"><i style="width:${barW.toFixed(1)}%;background:${color}"></i></span><span class="op-nums"><b>${html(op.damageText)}</b><small>${html(op.shareText)}</small></span></div>`;
        }).join('')}${allocOpsHtml}</div>`
      : '';

    const visibleSeats = waveSeats;
    const seatRowsHtml = visibleSeats.map(s => {
      const color = seatPalette(s.seat, selfSeat, chart);
      const rawSeatName = seatNames.get(s.seat)?.trim() || '';
      const seatLabel = rawSeatName && rawSeatName !== '未记录昵称'
        ? `${s.seat}号 · ${rawSeatName}`
        : `${s.seat}号`;
      if (s.absence) {
        return `<div class="damage is-elim" data-seat="${s.seat}" data-elim="true"><span class="damage-seat" title="${html(seatLabel)}"><i class="seat-dot" aria-hidden="true"></i><span class="damage-seat-name">${html(seatLabel)}</span></span><span class="damage-elim-status">${html(s.absence)} · 未参战</span></div>`;
      }
      if (isBelowThresholdBossSeat(s, w)) {
        return `<div class="damage is-below-threshold" data-seat="${s.seat}" data-below-threshold="true"><span class="damage-seat" title="${html(seatLabel)}"><i class="seat-dot" style="background:${color}" aria-hidden="true"></i><span class="damage-seat-name">${html(seatLabel)}</span></span><span class="damage-threshold-status">未达触发门槛</span><strong>0</strong></div>`;
      }
      const dmgDisplay = s.isProportionalSplit && s.damage
        ? formatTelemetryTotal(s.damage.value)
        : s.residualKind === 'cap' && s.residualValue !== null
          ? `≤${formatTelemetryTotal(s.residualValue)}`
          : formatBossDamageMetric(s.damage, s.lowerBound);
      const barPct = s.share !== null
        ? s.share
        : s.isProportionalSplit && s.estimatedFlooredBossHpPct !== null
          ? s.estimatedFlooredBossHpPct
          : (s.flooredBossHpPct !== null && (s.damage?.value ?? 0) > 0 ? s.flooredBossHpPct : null);
      const underlineHtml = barPct === null
        ? ''
        : `<span class="damage-underline" aria-hidden="true"><i style="width:${Math.min(100, barPct).toFixed(1)}%;background:${color}"></i></span>`;
      return `<div class="damage" data-seat="${s.seat}"><span class="damage-seat" title="${html(seatLabel)}"><i class="seat-dot" style="background:${color}" aria-hidden="true"></i><span class="damage-seat-name">${html(seatLabel)}</span></span><span class="share">${html(s.shareText)}</span><strong>${html(dmgDisplay)}</strong>${underlineHtml}</div>`;
    }).join('');

    const totalTitle = w.hasProportionalSplit
      ? '全队总伤'
      : w.total?.quality === 'partial' ? '已观测输出' : '全队总伤';
    const totalValueText = w.hasProportionalSplit && w.total
      ? formatTelemetryTotal(w.total.value)
      : formatBossDamageMetric(w.total);
    return `<article class="boss-wave${ops.length ? ' has-ops' : ''}"><header><h3><span class="wave-no">R${w.number}</span>${html(w.name)}${w.defeated ? '<small class="win-mark">已击破</small>' : ''}</h3><span>${totalTitle} <strong>${html(totalValueText)}</strong></span></header>
${hpBarHtml}
<div class="boss-body"><div class="boss-seat-panel">${donutSlices.length > 0 ? bossDonutSvg(donutSlices, centerVal, centerSub, chart) : ''}<div class="boss-seat-list">${seatRowsHtml}</div></div>${opsHtml}</div>
${notes.map(n => `<p class="wave-note">${html(n)}</p>`).join('')}</article>`;
  }).join('')}</div></section>`;
}

function telemetrySection(
  r: ReportSummary,
  sectionNumber: number,
  opSlots: Map<string, number>,
  opCount: number,
  chart: ThemeChartPalette,
) {
  if (!r.telemetryOperators?.length) return '';
  const selfSeat = r.players.find(p => p.self)?.seat ?? null;
  const showChannels = r.telemetryOperators.some(op => op.channelsText && op.channelsText !== '—');
  const baseNote = '按局内实际交战帧计算秒伤，自动排除暂停与倍速影响';
  const noteParts = [baseNote];
  if (r.telemetryCoopBossFullDenom) {
    noteParts.push('联机首领战按全队实削血量折算占比');
  }
  if (r.telemetryStageDeviceDamage > 0 && r.telemetryStageDeviceText) {
    noteParts.push(`另含场地/策略伤害 ${r.telemetryStageDeviceText}`);
  }
  const note = noteParts.join(' · ');
  return `<section>${sectionHead(sectionNumber, '干员伤害统计明细', note)}<table class="tele-table" aria-label="干员伤害统计明细">
<thead><tr><th scope="col">干员</th>${showChannels ? '<th scope="col" class="tele-chan">属性构成</th>' : ''}<th scope="col">输出占比</th><th scope="col">激战秒伤</th><th scope="col">累计输出</th></tr></thead>
<tbody>${r.telemetryOperators.map(op => {
    const barColor = op.seat ? resolveSeatChartColor(chart, op.seat, selfSeat === op.seat) : chart.series[0];
    return `<tr><th scope="row"><div class="tele-op-cell">${operatorIconHtml(op.name, opSlots, opCount, 'is-md')}<span>${html(op.name)}${!r.solo && op.seat ? ` <small class="ratio-base">${op.seat}号</small>` : ''}</span></div></th>${showChannels ? `<td class="tele-chan">${html(op.channelsText)}</td>` : ''}<td><div class="tele-share-cell"><span class="mini-bar" aria-hidden="true"><i style="width:${Math.min(100, op.sharePercent).toFixed(1)}%;background:${barColor}"></i></span><span>${html(op.shareText)}</span></div></td><td>${html(op.activeDpsText)}</td><td><strong>${html(op.totalText)}</strong></td></tr>`;
  }).join('')}</tbody></table></section>`;
}

function laneEvents(row: Round) {
  return row.lanes.flatMap(l => {
    const parts: string[] = [];
    if (l.leaks && l.leaks.value > 0) parts.push(`漏${leakValue(l.leaks)}`);
    if (l.helps && l.helps.value > 0) {
      const plus = l.helps.quality === 'estimated' || l.helps.quality === 'minimum' ? '' : '+';
      parts.push(`协${plus}${exportCount(l.helps)}`);
    }
    return parts.length ? [`<span class="lane">${l.seat}号 ${parts.join(' ')}</span>`] : [];
  }).join(' · ');
}

function enemyGroups(row: Round, iconSlots: Map<string, number>, iconCount: number) {
  const leaked = row.enemies.find(g => g.label === '漏怪'), helped = row.enemies.find(g => g.label === '协防');
  // 两组均已按怪种 ID 汇总；未知怪种或数量不同，不能当作同一批。
  const identical = leaked && helped && leaked.kinds.length === helped.kinds.length
    && leaked.kinds.every(e => e.id && helped.kinds.some(h => h.id === e.id && h.count === e.count));
  return row.enemies.filter(g => !(identical && g === helped)).map(g => {
    const label = identical && g === leaked ? (row.tone === 'covered' ? '' : '漏怪及协防') : g.label;
    return `<div class="kinds">${label ? `<small>${html(label)}</small>` : ''}${g.kinds.map(e => {
      const rank = boss.has(e.id) ? 'boss' : elite.has(e.id) ? 'elite' : '';
      const slot = e.id ? iconSlots.get(e.id) : undefined;
      const icon = slot !== undefined
        ? `<i class="enemy-ico" style="background-position:${iconCount > 1 ? slot * 100 / (iconCount - 1) : 0}% 0" aria-hidden="true"></i>`
        : '';
      return `<span${rank ? ` title="${rank === 'boss' ? '首领' : '精英'}"` : ''} class="enemy${rank ? ` ${rank}` : ''}">${icon}<span>${html(e.name)}</span><b>×${e.count}</b></span>`;
    }).join('')}</div>`;
  }).join('');
}

function roundRow(row: Round, iconSlots: Map<string, number>, iconCount: number, solo = false) {
  const number = `<th scope="row" class="round">R${row.number}</th>`;
  if (row.tone === 'clean' && !row.links.length && !row.enemies.length) {
    const quietNote = solo
      ? '本路零漏'
      : row.aliveSeats > 0 && row.aliveSeats < 4
        ? `在场${row.aliveSeats}路零漏，未触发协防`
        : '四路零漏，未触发协防';
    return `<tr class="quiet">${number}<td colspan="3"><span class="outcome clean">${html(row.label)}</span><span class="quiet-note">${quietNote}</span></td></tr>`;
  }
  const lanes = laneEvents(row), enemies = enemyGroups(row, iconSlots, iconCount);
  const links = row.links.length ? `<ul>${row.links.map(link => `<li>${html(link)}</li>`).join('')}</ul>` : '';
  return `<tr>${number}<td class="situation"><b class="outcome ${row.tone}">${html(row.label)}</b>${lanes ? `<div class="lanes">${lanes}</div>` : ''}</td>
<td class="${links ? 'details' : 'empty'}" data-col="协防链路">${links || '—'}</td><td class="${enemies ? 'details' : 'empty'}" data-col="怪种明细">${enemies || '—'}</td></tr>`;
}

export function renderBattleReportHtml(
  r: ReportSummary,
  css: string,
  brand: ReportBrand = REPORT_BRAND,
  portraits?: ExportPortraitStrip,
  themeId: TerminalThemeId = 'endfield',
  allowDataFonts = true,
) {
  const chart = getThemeChartPalette(themeId);
  const kpis = [
    ['记录回合', r.rounds.length],
    ['全队零漏', r.clean],
    ['总漏怪', leakValue(r.gross)],
    ['总协防', exportCount(r.helps)],
    ['最终净漏', leakValue(r.net)],
  ];
  const iconSlots = new Map((portraits?.ids ?? []).map((id, i) => [id, i]));
  const iconCount = portraits?.ids.length ?? 0;
  const opSlots = new Map((portraits?.opNames ?? []).map((name, i) => [name, i]));
  const opCount = portraits?.opNames?.length ?? 0;
  const enemyPortraitCss = iconCount && portraits?.dataUrl
    ? `\n.enemy-ico{display:inline-block;width:22px;height:22px;flex:none;border-radius:2px;background-image:url("${portraits.dataUrl}");background-size:${iconCount * 100}% 100%;background-repeat:no-repeat}`
    : '';
  const opPortraitCss = opCount && portraits?.opDataUrl
    ? `\n.op-ico{background-image:url("${portraits.opDataUrl}");background-size:${opCount * 100}% 100%;background-repeat:no-repeat}`
    : '';
  const legend = r.hasPartial
    ? '注：部分回合缺少全队完整结算，汇总为已记录数据合计（≥ 为已知下限，— 为未记录）。零漏占比仅计本席已确认回合。'
    : '注：— 为未记录，≥ 为已知下限。零漏占比仅计本席漏怪数已确认的回合。';
  let nextSection = 2;
  const bossHtml = bossSection(r, opSlots, opCount, chart);
  if (r.bosses.length) nextSection++;
  const hasTelemetry = Boolean(r.telemetryOperators?.length);
  const teleHtml = hasTelemetry ? telemetrySection(r, r.soloStage ? 1 : nextSection++, opSlots, opCount, chart) : '';
  const pressureSvg = !r.soloStage ? roundPressureChartSvg(r.rounds, chart) : '';
  const bodySections = r.soloStage
    ? teleHtml
    : `<section>${sectionHead(1, r.solo ? '单兵战绩总览' : '四人战绩总览')}${playerTable(r, opSlots, opCount)}${pressureSvg}<p class="legend">${legend}</p></section>
${bossHtml}
${teleHtml}<section>${sectionHead(nextSection, '逐回合实战与协防明细')}<table class="rounds" aria-label="逐回合实战与协防明细"><colgroup><col class="c-round"><col class="c-lanes"><col class="c-links"><col></colgroup>
<thead><tr><th scope="col">回合</th><th scope="col">战况与席位</th><th scope="col">全部协防链路</th><th scope="col">怪种明细</th></tr></thead><tbody>${r.rounds.map(row => roundRow(row, iconSlots, iconCount, r.solo)).join('')}</tbody></table></section>`;
  const csp = allowDataFonts
    ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  return `<!doctype html>
<!-- 青逝痕 Tenkinoko 制作 -->
<html lang="zh-CN" data-theme="${html(themeId)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${html(r.title)} · ${html(r.name)}</title><style>${css}${enemyPortraitCss}${opPortraitCss}</style></head><body data-theme="${html(themeId)}"><main>
<header class="mast"><div><div class="brand"><b>${html(brand.name)}</b><span>/ 作战归档</span>${r.difficulty ? `<em class="diff-chip">${html(r.difficulty)}</em>` : ''}</div><h1>${html(r.title)}</h1>
<div class="meta"><strong>${html(r.name)}</strong><span>开始时间 <time>${html(r.start)}</time></span><span>导出时间 <time>${html(r.exported)}</time></span></div></div>
<dl class="kpis" aria-label="对局概览">${kpis.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl></header>
${bodySections}
<footer>${html(brand.footer)}</footer></main></body></html>`;
}
