import { useState } from 'react';
import { REPORT_BRAND } from '../brand/productBrand';

interface DiagnosticApi {
  electronAPI?: { gameOverlay?: { diagnostic?(): Promise<unknown> } };
  PRTSOverlay?: { diagnostic?(): string };
  PRTSFiles?: { save(kind: string, name: string, data: string): string };
}

// Allow-list the wire format even when an older shell returns extra fields. No
// identifiers, paths, unfiltered logs, screen pixels, or arbitrary HTML.
export function diagnosticDocument(raw: unknown, mobile: boolean) {
  const data = (raw || {}) as Record<string, unknown>;
  const number = (key: string) => {
    const n = data[key];
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 65535 ? String(n) : '未知';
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
${health}<h2>脱敏亮度图</h2>${cells ? `<div>${cells}</div>` : '暂无有效游戏帧，未保存屏幕内容。'}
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
        setMessage('已请求保存，仅含亮度图和状态');
      }
    } catch { setMessage('无法导出，请重新打开校准面板'); }
  }
  return <><button className={className} type="button" onClick={save}>导出脱敏诊断</button>{message && <span role="status">{message}</span>}</>;
}
