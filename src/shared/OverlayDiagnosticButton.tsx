import { useState } from 'react';
import { REPORT_BRAND } from '../brand/productBrand';
import { shopSceneReasonText } from './overlaySceneReasons';

interface DiagnosticApi {
  electronAPI?: { gameOverlay?: { diagnostic?(): Promise<unknown> } };
  PRTSOverlay?: { diagnostic?(): string };
  PRTSFiles?: { save(kind: string, name: string, data: string): string };
}

function bounded(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function geometryDetails(data: Record<string, unknown>, mobile: boolean) {
  const rows: string[] = [];
  const pair = (label: string, a: unknown, b: unknown, separator: string, unit: string, min = 0) => {
    if (bounded(a, min, 65535) && bounded(b, min, 65535)) rows.push(`${label} ${a} ${separator} ${b} ${unit}`);
  };
  const percent = (label: string, value: unknown) => {
    if (bounded(value, 90, 100)) rows.push(`${label} ${value}%`);
  };
  const flag = (label: string, value: unknown) => {
    if (value === 0 || value === 1) rows.push(`${label} ${value ? '是' : '否'}`);
  };
  const adjustments = (label: string, value: unknown) => {
    if (Array.isArray(value) && value.length === 3 && bounded(value[0], -120, 120)
      && bounded(value[1], -120, 120) && bounded(value[2], 85, 115)) {
      rows.push(`${label} X ${value[0]} / Y ${value[1]} / ${value[2]}%`);
    }
  };
  if (mobile) {
    pair('挖孔左右边距', data.cutoutLeft, data.cutoutRight, '/', 'px');
    if (bounded(data.cutoutMode, -1, 2)) rows.push(`挖孔模式 ${data.cutoutMode}`);
    if (bounded(data.cutoutMarginPct, -1, 12)) rows.push(`手动边距 ${data.cutoutMarginPct === -1 ? '自动' : `${data.cutoutMarginPct}%`}`);
    if (bounded(data.rotation, 0, 3)) rows.push(`旋转 ${data.rotation}`);
  } else {
    pair('原始画面', data.rawWidth, data.rawHeight, '×', 'px', 1);
    pair('绘制尺寸', data.dipWidth, data.dipHeight, '×', 'DIP', 1);
    flag('黑边裁切', data.trimActive);
    pair('左框检测边距', data.detectedLeft, data.detectedRight, '/', 'px');
    pair('左框最终边距', data.left, data.right, '/', 'px');
    pair('商店检测边距', data.detectedShopLeft, data.detectedShopRight, '/', 'px');
    pair('商店最终边距', data.shopLeft, data.shopRight, '/', 'px');
  }
  percent('全局缩放', data.uiScale);
  flag('左框锁定', data.leftLocked);
  percent('左框基准', data.leftUiScale);
  percent('左框检测', data.detectedLeftUiScale);
  adjustments('左框微调', data.leftCal);
  flag('商店锁定', data.shopLocked);
  percent('商店基准', data.shopUiScale);
  percent('商店检测', data.detectedShopUiScale);
  if (mobile) pair('商店左右边距', data.shopLeft, data.shopRight, '/', 'px');
  adjustments('商店微调', data.shopCal);
  return rows.length ? `<h2>框位与校准</h2><p>${rows.join('<br>')}</p>` : '';
}

function desktopDrawDetails(data: Record<string, unknown>) {
  const include = (key: string, allowed: string[]) => {
    const value = data[key];
    return typeof value === 'string' && allowed.includes(value) ? value : '—';
  };
  const count = (key: string, limit: number) => bounded(data[key], 0, limit) ? String(data[key]) : '—';
  if (!bounded(data.session, 0, 1_000_000)) return '';
  const client = include('client', ['pc', 'mumu', 'ldplayer', 'emulator', 'none']);
  const source = include('backend', ['wgc', 'printwindow', 'idle', 'warming', 'resizing', 'unavailable', 'none']);
  const stage = include('stage', ['no-battle', 'disabled', 'not-prep', 'no-shelf', 'no-hit', 'filtered', 'matched']);
  const blocked = include('blocked', ['ready', 'safe-gpu', 'watcher-failed', 'minimized', 'no-game-window',
    'occluded', 'prts-occluded', 'unfocused', 'shop-disabled', 'no-shop-targets', 'capture-failed', 'shop-visual-hidden']);
  const slots = bounded(data.slots, 4, 6) ? ` · ${data.slots} 槽` : '';
  const scene = shopSceneReasonText(data.shopSceneReason);
  return `<h2>描框状态</h2><p>本次运行会话 ${data.session} · ${client} · ${source}<br>货架 ${stage}${slots} · 窗口 ${blocked}${scene ? `<br>商店识别　${scene}` : ''}<br>命中 ${count('targets', 6)} · 禁选过滤 ${count('filtered', 6)} · 避让区域 ${count('avoided', 12)}<br>绘制回执　左标 ${count('leftDrawn', 4)} 行 · 商店 ${count('shopDrawn', 6)} 格 · 下发至回执 ${count('drawMs', 60000)} ms</p>`;
}

// Allow-list the wire format even when an older shell returns extra fields. No
// identifiers, paths, unfiltered logs, screen pixels, or arbitrary HTML.
export function diagnosticDocument(raw: unknown, mobile: boolean) {
  const data = (raw || {}) as Record<string, unknown>;
  const number = (key: string) => {
    const n = data[key];
    return bounded(n, 0, 65535) ? String(n) : '未知';
  };
  const lightMap = typeof data.lightMap === 'string' && /^[0-9a-f]{288}$/.test(data.lightMap) ? data.lightMap : '';
  const events = Array.isArray(data.events) ? data.events.slice(-16).filter(row => Array.isArray(row)
    && row.length === 6 && row.every(n => n === 0 || n === 1)).map(row => row.join('  ')) : [];
  const health = mobile && typeof data.captureHealth === 'string'
    && /^(inactive|visible=(true|false), frameAgeMs=-?\d{1,16}, probeMs=\d{1,16}, rebinds=\d{1,10})$/.test(data.captureHealth)
    ? `<p>采集状态：${data.captureHealth}</p>` : '';
  const cells = Array.from(lightMap, n => `<i style="background:#${n.repeat(3)}"></i>`).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>浮层诊断</title>
<style>body{font:16px/1.6 sans-serif;max-width:640px;margin:1em auto;padding:1em}div{display:grid;grid-template-columns:repeat(24,1fr)}i{aspect-ratio:1}</style>
<h1>浮层诊断 · ${mobile ? 'Android' : 'Windows'}</h1><p>画面 ${number('width')} × ${number('height')} · ${mobile ? 'DPI' : '缩放 %'} ${number('density')} · 左右边距 ${number('left')} / ${number('right')} px</p>
${geometryDetails(data, mobile)}${mobile ? health : desktopDrawDetails(data)}<h2>脱敏亮度图</h2>${cells ? `<div>${cells}</div>` : '暂无有效游戏帧，未保存屏幕内容。'}
<h2>最近状态（0 否 / 1 是）</h2><p>${mobile ? '投屏、全局遮挡、左框、商店、队友数据、商店数据' : '前台、拖动、左框、商店、队友数据、商店数据'}</p><pre>${events.join('\n') || '未采样'}</pre></html>`;
}

export function OverlayDiagnosticButton({ className }: { className: string }) {
  const [message, setMessage] = useState('');
  const api = typeof window === 'undefined' ? null : window as unknown as DiagnosticApi;
  if (!api?.electronAPI?.gameOverlay?.diagnostic && !api?.PRTSOverlay?.diagnostic) return null;
  async function save() {
    try {
      const mobile = Boolean(api?.PRTSOverlay?.diagnostic);
      const raw = mobile ? JSON.parse(api!.PRTSOverlay!.diagnostic!()) : await api?.electronAPI?.gameOverlay?.diagnostic?.();
      const html = diagnosticDocument(raw, mobile);
      const stem = `${REPORT_BRAND.exportPrefix}_${Date.now()}`;
      if (mobile) {
        const base64 = btoa(Array.from(new TextEncoder().encode(html), n => String.fromCharCode(n)).join(''));
        setMessage(api?.PRTSFiles?.save('document', stem, base64) || '无法保存，请稍后重试');
      } else {
        const a = document.createElement('a');
        const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        a.href = url;
        a.download = `${stem}_浮层诊断.html`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        setMessage('已请求保存，仅含框位、亮度图和状态');
      }
    } catch { setMessage('无法导出，请重新打开校准面板'); }
  }
  return <><button className={className} type="button" onClick={save}>导出脱敏诊断</button>{message && <span role="status">{message}</span>}</>;
}
