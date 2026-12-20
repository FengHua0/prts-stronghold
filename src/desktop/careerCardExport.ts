// 青逝痕 Tenkinoko 制作
import { PRODUCT_BRAND, type ReportBrand } from '../brand/productBrand';
import { getCovenantBondIconUrl } from '../components/StrongholdSvgIcons';
import { getPrimaryOperatorAvatar } from '../data/prtsAvatars';
import type { TerminalThemeId } from '../shared/terminalThemes';
import { inlineUsedFontSlicesInCss, renderBattleReportPng } from './battleReportImage';
import type { CareerDashboardStats, CareerFilter, CareerRecordWallItem } from './careerLedger';
import { readDesktopTheme } from './desktopTheme';
import { getThemeChartPalette, PRTS_FONT_NUM, PRTS_FONT_SANS } from './prtsChartKit';

export interface CareerRecordBackdrop {
  kind: 'operator' | 'bond';
  url: string;
}

export function resolveCareerRecordBackdrop(item: CareerRecordWallItem): CareerRecordBackdrop | null {
  if (!item.hasData || !item.subjectText) return null;
  if (item.id === 'maxSingleDamage' || item.id === 'peakStats') {
    const url = getPrimaryOperatorAvatar(item.subjectText);
    return url ? { kind: 'operator', url } : null;
  }
  if (item.id === 'maxBondStacks') {
    const url = getCovenantBondIconUrl(item.subjectText);
    return url ? { kind: 'bond', url } : null;
  }
  return null;
}

const backdropDataUrlCache = new Map<string, string>();

async function inlineAssetAsDataUrl(rawUrl: string): Promise<string | null> {
  if (!rawUrl || typeof fetch !== 'function') return null;
  if (rawUrl.startsWith('data:')) return rawUrl;
  const cached = backdropDataUrlCache.get(rawUrl);
  if (cached) return cached;
  try {
    const resolved = typeof window !== 'undefined' ? new URL(rawUrl, window.location.href).href : rawUrl;
    const resp = await fetch(resolved);
    if (!resp.ok) return null;
    const buf = new Uint8Array(await resp.arrayBuffer());
    const mime = resp.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png';
    const chunks: string[] = [];
    const step = 0x8000;
    for (let i = 0; i < buf.length; i += step) {
      chunks.push(String.fromCharCode(...buf.subarray(i, i + step)));
    }
    const dataUrl = `data:${mime};base64,${btoa(chunks.join(''))}`;
    if (backdropDataUrlCache.size < 120) {
      backdropDataUrlCache.set(rawUrl, dataUrl);
    }
    return dataUrl;
  } catch {
    return null;
  }
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ENTITIES[ch] ?? ch);
}

interface CardThemeTokens {
  page: string;
  surface: string;
  inner: string;
  line: string;
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  accent3: string;
  danger: string;
  stampInk: string;
}

const THEME_TOKENS: Record<TerminalThemeId, CardThemeTokens> = {
  endfield: {
    page: '#090c12',
    surface: '#111621',
    inner: '#0c1019',
    line: '#263244',
    text: '#eef2f7',
    muted: '#9eb0c7',
    accent: '#ffe600',
    accent2: '#00e5ff',
    accent3: '#10e896',
    danger: '#ff4d4f',
    stampInk: '#090c12',
  },
  protocol: {
    page: '#081214',
    surface: '#0f1e22',
    inner: '#0a1619',
    line: '#24474d',
    text: '#eafaf5',
    muted: '#92beb6',
    accent: '#1de2b0',
    accent2: '#38bdf8',
    accent3: '#ffd43b',
    danger: '#ff5c5c',
    stampInk: '#061113',
  },
  ursus: {
    page: '#130f0d',
    surface: '#1e1613',
    inner: '#16100d',
    line: '#54392e',
    text: '#fff4e8',
    muted: '#cfb9a5',
    accent: '#ff9f1c',
    accent2: '#2dd4bf',
    accent3: '#ffd13b',
    danger: '#ff5a36',
    stampInk: '#140c08',
  },
  closure: {
    page: '#080a20',
    surface: '#11153d',
    inner: '#0c1032',
    line: '#394bc0',
    text: '#f2f6ff',
    muted: '#9eb0ec',
    accent: '#ffd83d',
    accent2: '#1cf2ff',
    accent3: '#00f5a0',
    danger: '#ff2e93',
    stampInk: '#080a20',
  },
};

function formatDateYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function formatDateTime(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function formatPct(n: number): string {
  if (!Number.isFinite(n)) return '0%';
  return `${Number(n.toFixed(1))}%`;
}

function keepInlinedFontFacesOnly(cssText: string): string {
  const blocks = cssText.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  return blocks.filter(block => block.includes('data:font/woff2;base64,')).join('\n');
}

export function renderCareerCardHtml(options: {
  stats: CareerDashboardStats;
  filter: CareerFilter;
  themeId?: TerminalThemeId;
  brand?: ReportBrand;
  fontCss?: string;
  exportedAt?: Date;
  backdropDataUrls?: Partial<Record<CareerRecordWallItem['id'], CareerRecordBackdrop>>;
}): string {
  const {
    stats,
    filter,
    themeId = 'endfield',
    brand = PRODUCT_BRAND.reportBrand,
    fontCss = '',
    exportedAt = new Date(),
    backdropDataUrls,
  } = options;

  const chart = getThemeChartPalette(themeId);
  const tk = THEME_TOKENS[themeId] ?? THEME_TOKENS.endfield;
  const seqLabel = filter.sequence === 'seq0' ? '序列 0 · 历史归档' : '序列 I · 当前活跃';
  const playLabel = filter.playType === 'ally' ? '同盟模拟' : filter.playType === 'solo' ? '独立模拟' : '全部方式';
  const diffLabel = filter.difficulty && filter.difficulty !== 'all' ? filter.difficulty : '全部难度';
  const resultLabel = filter.result === 'cleared' ? '已通关' : filter.result === 'uncleared' ? '未通关' : '';
  const bondLabel = filter.coreBonds?.length
    ? `本人激活${filter.coreBonds.length > 1 ? (filter.bondMatch === 'all' ? '（全部）' : '（任一）') : ''} · ${filter.coreBonds.join('、')}`
    : '';

  const clearKpiLabel = stats.isQuickOnly
    ? '极速通关率'
    : !stats.showR15
      ? 'R14 通关率'
      : 'R14 / R15 通关率';
  const clearKpiValue = stats.isQuickOnly
    ? formatPct(stats.finalClearRate)
    : !stats.showR15
      ? formatPct(stats.r14Rate)
      : `${formatPct(stats.r14Rate)} / ${formatPct(stats.r15Rate)}`;
  const clearKpiSub = stats.isQuickOnly
    ? `9 轮完赛 ${stats.clearedCount}/${stats.matchCount} 局`
    : !stats.showR15
      ? `共 ${stats.r14ClearCount}/${stats.r14EligibleCount} 局达标`
      : `R14 ${stats.r14ClearCount}/${stats.r14EligibleCount} · R15 ${stats.r15ClearCount}/${stats.r15EligibleCount}`;

  const kpi3 = filter.playType === 'solo'
    ? {
        label: '单人通关均轮',
        value: stats.avgClearRound > 0 ? `${stats.avgClearRound.toFixed(1)} 轮` : '—',
        sub: `平均推进至 R${stats.avgReachedRound.toFixed(1)}`,
      }
    : {
        label: '场均首领削血',
        value: formatPct(stats.avgBossShare),
        sub: '首领阶段平均削血占比',
      };

  const kpi4 = filter.playType === 'solo'
    ? {
        label: '零漏完美局数',
        value: `${stats.zeroLeakCount} 局`,
        sub: `全程零漏占比 ${formatPct(stats.zeroLeakRate)}`,
      }
    : {
        label: '累计联防救场',
        value: `${stats.totalAssistKills} 杀`,
        sub: `含高危精英 ${stats.totalAssistEliteKills} 只`,
      };

  const kpis = [
    {
      label: '有效统计局数',
      value: `${stats.matchCount} 局`,
      sub: `${seqLabel} · ${stats.clearedCount} 局通关`,
    },
    {
      label: clearKpiLabel,
      value: clearKpiValue,
      sub: clearKpiSub,
    },
    kpi3,
    kpi4,
  ];

  const squadHtml = !stats.squad.isSoloEmptyGuide && stats.squad.rows.length > 0
    ? `<section class="ca-sec">
        <header class="ca-sec-head">
          <h2><span class="ca-slash">//</span>开黑车队默契榜</h2>
          <span>同车 ≥ 3 局 · 共 ${stats.squad.rows.length} 位队友</span>
        </header>
        <table class="ca-table">
          <thead>
            <tr>
              <th>队友名称</th>
              <th>同车场次</th>
              <th>同车胜率</th>
              <th>帮你兜底</th>
              <th>场均削血</th>
              <th>累计 3等1 独等</th>
            </tr>
          </thead>
          <tbody>
            ${stats.squad.rows.slice(0, 8).map(row => `
              <tr>
                <td><strong>${escHtml(row.name)}</strong></td>
                <td>${row.matches} 局</td>
                <td><span class="ca-win">${formatPct(row.winRate)}</span></td>
                <td><span class="ca-assist">${row.helpedMeKills} 只</span></td>
                <td>${formatPct(row.avgBossDamageShare)}</td>
                <td>${row.totalSoloWaitSec.toFixed(1)}s</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </section>`
    : '';

  const archetypesHtml = stats.archetypes.length > 0
    ? `<section class="ca-sec">
        <header class="ca-sec-head">
          <h2><span class="ca-slash">//</span>个人体系胜率榜</h2>
          <span>共 ${stats.archetypes.length} 类主修体系</span>
        </header>
        <table class="ca-table">
          <thead>
            <tr>
              <th>主激活体系</th>
              <th>对局场次</th>
              <th>通关率</th>
              <th>${filter.playType === 'solo' ? '均推进 / 最高叠层' : '场均削血 / 最高叠层'}</th>
              <th>场均漏怪</th>
            </tr>
          </thead>
          <tbody>
            ${stats.archetypes.slice(0, 10).map(row => `
              <tr>
                <td><strong>${escHtml(row.archetype)}</strong></td>
                <td>${row.matches} 局</td>
                <td><span class="ca-win">${formatPct(row.winRate)}</span></td>
                <td>${filter.playType === 'solo' ? `R${row.avgRound.toFixed(1)}` : formatPct(row.avgBossShare)} · ${row.maxStacks > 0 ? `${row.maxStacks} 层` : '—'}</td>
                <td>${row.avgLeaks.toFixed(1)} 只</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </section>`
    : '';

  const css = `
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: ${tk.page};
      color: ${tk.text};
      font: 14px/1.5 ${PRTS_FONT_SANS};
      font-synthesis: none;
      font-variant-numeric: tabular-nums;
      font-feature-settings: "tnum" 1, "lnum" 1;
      overflow-wrap: anywhere;
    }
    main {
      width: 1160px;
      margin: 0 auto;
      padding: 24px 30px 32px;
      background: ${tk.page};
    }
    .ca-mast {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      padding: 16px 18px;
      background: ${tk.surface};
      border: 1px solid ${tk.line};
      border-top: 2px solid ${tk.accent};
      border-left: 3px solid ${tk.accent};
      border-radius: 2px;
    }
    .ca-brand-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 6px;
    }
    .ca-badge {
      padding: 2px 7px;
      background: ${tk.accent};
      color: ${tk.stampInk};
      font: 800 12px/1.2 ${PRTS_FONT_NUM};
      border-radius: 2px;
    }
    .ca-tag {
      padding: 2px 7px;
      border: 1px solid ${tk.line};
      background: ${tk.inner};
      color: ${tk.accent2};
      font-size: 11.5px;
      font-weight: 700;
      border-radius: 2px;
    }
    h1 {
      margin: 0;
      font-size: 24px;
      font-weight: 800;
      line-height: 1.25;
      color: ${tk.text};
    }
    .ca-meta {
      text-align: right;
      color: ${tk.muted};
      font-size: 12px;
      line-height: 1.6;
      white-space: nowrap;
    }
    .ca-kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-top: 14px;
    }
    .ca-kpi {
      padding: 11px 13px;
      background: ${tk.surface};
      border: 1px solid ${tk.line};
      border-left: 3px solid ${tk.accent2};
      border-radius: 2px;
    }
    .ca-kpi:first-child {
      border-left-color: ${tk.accent};
    }
    .ca-kpi dt {
      margin: 0;
      font-size: 12px;
      color: ${tk.muted};
      font-weight: 600;
    }
    .ca-kpi dd {
      margin: 4px 0 3px;
      font: 800 22px/1.15 ${PRTS_FONT_NUM};
      color: ${tk.text};
    }
    .ca-kpi small {
      display: block;
      font-size: 11.5px;
      color: ${tk.muted};
    }
    .ca-sec {
      margin-top: 18px;
    }
    .ca-sec-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 6px;
      margin-bottom: 10px;
      border-bottom: 1px solid ${tk.line};
    }
    .ca-sec-head h2 {
      margin: 0;
      font-size: 16px;
      font-weight: 800;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .ca-slash {
      color: ${tk.accent};
      font: 800 14px ${PRTS_FONT_NUM};
    }
    .ca-sec-head span {
      font-size: 12px;
      color: ${tk.muted};
    }
    .ca-wall {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .ca-wall-card {
      position: relative;
      overflow: hidden;
      isolation: isolate;
      padding: 12px 14px;
      background: ${tk.inner};
      border: 1px solid ${tk.line};
      border-left: 3px solid ${tk.accent};
      border-radius: 2px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ca-wall-backdrop {
      position: absolute;
      pointer-events: none;
      z-index: 0;
    }
    .ca-wall-backdrop.is-operator {
      top: -6px;
      bottom: -6px;
      right: 0;
      width: 46%;
      max-width: 190px;
      overflow: hidden;
    }
    .ca-wall-backdrop.is-operator img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 22%;
      opacity: 0.34;
      -webkit-mask-image: linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.25) 28%, rgba(0, 0, 0, 0.86) 72%, rgba(0, 0, 0, 0.68) 100%);
      mask-image: linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.25) 28%, rgba(0, 0, 0, 0.86) 72%, rgba(0, 0, 0, 0.68) 100%);
    }
    .ca-wall-backdrop.is-operator::after {
      content: '';
      position: absolute;
      inset: 0;
      background:
        linear-gradient(90deg, ${tk.inner} 0%, transparent 46%),
        linear-gradient(0deg, ${tk.inner} 0%, transparent 38%);
      opacity: 0.72;
    }
    .ca-wall-backdrop.is-bond {
      top: 50%;
      right: 16px;
      width: 108px;
      height: 108px;
      transform: translateY(-50%);
      opacity: 0.52;
      background: linear-gradient(135deg, ${tk.accent} 0%, ${tk.accent2} 65%, transparent 100%);
      -webkit-mask-repeat: no-repeat;
      mask-repeat: no-repeat;
      -webkit-mask-position: center;
      mask-position: center;
      -webkit-mask-size: contain;
      mask-size: contain;
    }
    .ca-wall-top,
    .ca-wall-val,
    .ca-wall-subj,
    .ca-wall-sub {
      position: relative;
      z-index: 2;
    }
    .ca-wall-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: ${tk.muted};
    }
    .ca-wall-val {
      font: 800 21px/1.2 ${PRTS_FONT_NUM};
      color: ${tk.accent};
    }
    .ca-wall-subj {
      font-size: 13.5px;
      font-weight: 700;
      color: ${tk.text};
    }
    .ca-wall-sub {
      font-size: 11.5px;
      color: ${tk.muted};
    }
    .ca-table {
      width: 100%;
      border-collapse: collapse;
      background: ${tk.surface};
      border: 1px solid ${tk.line};
      border-radius: 2px;
      font-size: 13px;
    }
    .ca-table th, .ca-table td {
      padding: 8px 11px;
      border-bottom: 1px solid ${tk.line};
      text-align: left;
    }
    .ca-table th {
      background: ${tk.inner};
      color: ${tk.muted};
      font-size: 12px;
      font-weight: 700;
    }
    .ca-table th:not(:first-child), .ca-table td:not(:first-child) {
      text-align: right;
      font-family: ${PRTS_FONT_NUM};
    }
    .ca-win { color: ${chart.sage}; font-weight: 700; }
    .ca-assist { color: ${chart.blue}; font-weight: 700; }
    footer {
      margin-top: 20px;
      padding-top: 10px;
      border-top: 1px solid ${tk.line};
      display: flex;
      justify-content: space-between;
      color: ${tk.muted};
      font-size: 12px;
    }
    ${fontCss ? keepInlinedFontFacesOnly(fontCss) : ''}
  `;

  return `<!doctype html>
<!-- 青逝痕 Tenkinoko 制作 -->
<html lang="zh-CN" data-theme="${escHtml(themeId)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<title>${escHtml(brand.name)} · 卫戍生涯档案</title>
<style>${css}</style>
</head>
<body data-theme="${escHtml(themeId)}">
<main>
  <header class="ca-mast">
    <div>
      <div class="ca-brand-row">
        <b class="ca-badge">${escHtml(brand.name)}</b>
        <span class="ca-tag">${escHtml(seqLabel)}</span>
        <span class="ca-tag">${escHtml(playLabel)}</span>
        <span class="ca-tag">${escHtml(diffLabel)}</span>
        ${resultLabel ? `<span class="ca-tag">${escHtml(resultLabel)}</span>` : ''}
        ${bondLabel ? `<span class="ca-tag">${escHtml(bondLabel)}</span>` : ''}
      </div>
      <h1>卫戍协议 · 个人生涯档案名片</h1>
    </div>
    <div class="ca-meta">
      <div>统计范围：${escHtml(seqLabel)}</div>
      <div>生成时间：${escHtml(formatDateTime(exportedAt))}</div>
    </div>
  </header>

  <dl class="ca-kpis">
    ${kpis.map(k => `
      <div class="ca-kpi">
        <dt>${escHtml(k.label)}</dt>
        <dd>${escHtml(k.value)}</dd>
        <small>${escHtml(k.sub)}</small>
      </div>
    `).join('')}
  </dl>

  <section class="ca-sec">
    <header class="ca-sec-head">
      <h2><span class="ca-slash">//</span>个人高光纪录墙</h2>
      <span>按当前筛选口径统计最高纪录</span>
    </header>
    <div class="ca-wall">
      ${stats.recordsWall.map(item => {
        const backdrop = backdropDataUrls?.[item.id] ?? resolveCareerRecordBackdrop(item);
        const backdropHtml = !backdrop
          ? ''
          : backdrop.kind === 'operator'
            ? `<div class="ca-wall-backdrop is-operator" aria-hidden="true"><img src="${escHtml(backdrop.url)}" alt="" /></div>`
            : `<div class="ca-wall-backdrop is-bond" aria-hidden="true" style="-webkit-mask-image:url('${escHtml(backdrop.url)}');mask-image:url('${escHtml(backdrop.url)}');"></div>`;
        return `
        <article class="ca-wall-card${backdrop ? ` has-backdrop is-${backdrop.kind}` : ''}">
          ${backdropHtml}
          <div class="ca-wall-top">
            <span>${escHtml(item.title)}</span>
            ${item.difficulty ? `<span>${escHtml(item.difficulty)}</span>` : ''}
          </div>
          <div class="ca-wall-val">${escHtml(item.valueText)}</div>
          <div class="ca-wall-subj">${escHtml(item.subjectText)}</div>
          <div class="ca-wall-sub">${escHtml(item.subText)}</div>
        </article>
      `;
      }).join('')}
    </div>
  </section>

  ${squadHtml}
  ${archetypesHtml}

  <footer>
    <span>${escHtml(brand.footer)}</span>
    <span>卫戍生涯档案 · ${escHtml(formatDateTime(exportedAt))}</span>
  </footer>
</main>
</body>
</html>`;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      resolve(raw.includes(',') ? raw.split(',')[1] : raw);
    };
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'));
    reader.readAsDataURL(blob);
  });
}

export async function exportCareerCardPng(options: {
  stats: CareerDashboardStats;
  filter: CareerFilter;
  themeId?: TerminalThemeId;
  brand?: ReportBrand;
  fontCss?: string;
  exportedAt?: Date;
}): Promise<{ blob: Blob; filename: string; savedMessage?: string }> {
  const themeId = options.themeId ?? readDesktopTheme();
  const brand = options.brand ?? PRODUCT_BRAND.reportBrand;
  const exportedAt = options.exportedAt ?? new Date();
  const dateStr = formatDateYmd(exportedAt);
  const filename = `${brand.exportPrefix}_生涯档案_${dateStr}.png`;

  let rawFontCss = options.fontCss ?? '';
  if (!rawFontCss) {
    try {
      const mod = await import('../shared/misansFont.css?raw');
      rawFontCss = typeof mod.default === 'string' ? mod.default : '';
    } catch {
      rawFontCss = '';
    }
  }

  const backdropEntries = await Promise.all(
    options.stats.recordsWall.map(async item => {
      const resolved = resolveCareerRecordBackdrop(item);
      if (!resolved) return null;
      const dataUrl = await inlineAssetAsDataUrl(resolved.url);
      return dataUrl ? ([item.id, { kind: resolved.kind, url: dataUrl }] as const) : null;
    }),
  );
  const backdropDataUrls: Partial<Record<CareerRecordWallItem['id'], CareerRecordBackdrop>> = {};
  for (const entry of backdropEntries) {
    if (entry) backdropDataUrls[entry[0]] = entry[1];
  }

  const draftHtml = renderCareerCardHtml({ ...options, themeId, brand, exportedAt, fontCss: '', backdropDataUrls });
  const plainText = `${draftHtml.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')}0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz/%·—：（）≥≈+-×`;
  const inlinedFontCss = rawFontCss ? await inlineUsedFontSlicesInCss(rawFontCss, plainText) : '';
  const finalHtml = renderCareerCardHtml({
    ...options,
    themeId,
    brand,
    exportedAt,
    fontCss: inlinedFontCss,
    backdropDataUrls,
  });

  const blob = await renderBattleReportPng(finalHtml);

  const prtsFiles = typeof window !== 'undefined' ? window.PRTSFiles : undefined;
  if (prtsFiles?.save) {
    try {
      const base64 = await blobToBase64(blob);
      const savedMessage = prtsFiles.save('image', filename.replace(/\.png$/i, ''), base64);
      return { blob, filename, savedMessage };
    } catch {
      // Fallback to browser download
    }
  }

  triggerBrowserDownload(blob, filename);
  return { blob, filename };
}
