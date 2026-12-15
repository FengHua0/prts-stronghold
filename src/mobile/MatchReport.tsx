// 青逝痕 Tenkinoko 制作
import {useCallback, useEffect, useRef, useState} from 'react';
import {ArrowDownLeft, ArrowUpRight, BookOpen, ChevronDown, FileDown, Flag, ImageDown, Plus, ScanText, X} from 'lucide-react';
import {RoundSync, type RoundSyncProgress} from './RoundSync';
import {parseSettlementQuickText} from './settlementQuickParse';
import atlas from '../desktop/enemyPortraits.json';
import atlasUrl from '../desktop/enemyPortraits.webp';
import catalog from './reportEnemyNames.json';
import {PRODUCT_BRAND, REPORT_BRAND} from '../brand/productBrand';
import './matchReport.css';

type Spawn = {id:string;name:string;batch:number;count:number};
type AssistEntry = {name:string;count:number};
type Row = {ocr?:number; manual?:number; leaks?:number; helps?:number; boss?:number; note?:string; spawns?:Spawn[]};
type Match = {
  started:number;
  ended?:number;
  current?:number;
  iHelped?:AssistEntry[];
  helpedMe?:AssistEntry[];
  rounds:Record<string,Row>;
};
type Snapshot = {active?:Match; history?:Match[]; error?:boolean};

declare global { interface Window {
  PRTSJournal?: {
    snapshot():string;
    start():boolean;
    finish(id:string):boolean;
    record(id:string,round:number,data:string):boolean;
  };
  PRTSFiles?: {save(kind:string,name:string,base64:string):string};
} }

const date = (n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false});
const fieldNames = {leaks:'漏怪',helps:'兜底',boss:'首领伤害'} as const;
const fields = ['leaks','helps','boss'] as const;
const sorted = (m:Match)=>Object.entries(m.rounds).sort(([a],[b])=>Number(a)-Number(b));
const allEnemies = Object.entries(catalog).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
const slots = new Map(atlas.ids.map((id,i)=>[id,i]));
const spawnLine = (e:Spawn)=>`P${e.batch} · ${e.name} ×${e.count}`;
const compactNum = (n:number)=>n>=100000?`${(n/10000).toFixed(1)}万`:n.toLocaleString('zh-CN');

function Enemy({id}:{id:string}){
  const slot=slots.get(id),cols=atlas.columns,rows=Math.ceil(atlas.ids.length/cols);
  return slot===undefined ? null : <i aria-hidden="true" className="mr-enemy" style={{backgroundImage:`url("${atlasUrl}")`,backgroundSize:`${cols*100}% ${rows*100}%`,backgroundPosition:`${slot%cols*100/(cols-1)}% ${Math.floor(slot/cols)*100/(rows-1)}%`}}/>;
}

function SpawnEditor({initial}:{initial:Spawn[]}){
  const [rows,set]=useState(initial);
  const [term,search]=useState('');
  const [pickerOpen,setPickerOpen]=useState(false);
  const [batch,setBatch]=useState(1),[count,setCount]=useState(1);
  const options=allEnemies.filter(([id,name])=>!term||name.includes(term)||id.includes(term));
  const [selected,choose]=useState('');
  const id=options.some(([key])=>key===selected)?selected:options[0]?.[0];
  return <fieldset className="mr-spawn"><legend>怪种明细（选填 · 沉底收纳）</legend>
    {rows.map((e,i)=><div key={i}><Enemy id={e.id}/>{spawnLine(e)}<button type="button" aria-label={`移除${e.name}`} onClick={()=>set(rows.filter((_,j)=>i!==j))}>×</button></div>)}
    <input aria-label="搜索敌人" value={term} placeholder="搜索敌人名称" onChange={e=>search(e.target.value)}/>
    <div className="mr-enemy-picker" aria-label="敌人">
      <div className="mr-enemy-selected">
        <span>{id ? <><Enemy id={id}/>{catalog[id as keyof typeof catalog]}</> : '无匹配敌怪'}</span>
        {options.length > 0 && <button type="button" onClick={() => setPickerOpen(true)}>全部 ({options.length})</button>}
      </div>
      {options.length > 0 && (
        <div className="mr-enemy-pills" role="group" aria-label="快速选择敌怪">
          {options.slice(0, 24).map(([k, n]) => (
            <button key={k} type="button" className="mr-enemy-pill" aria-pressed={k === id} onClick={() => choose(k)}>
              <Enemy id={k}/><span>{n}</span>
            </button>
          ))}
        </div>
      )}
    </div>
    <label>批次<input aria-label="批次" type="number" min="1" max="30" value={batch} onChange={e=>setBatch(Number(e.target.value))}/></label>
    <label>数量<input aria-label="数量" type="number" min="1" max="9999" value={count} onChange={e=>setCount(Number(e.target.value))}/></label>
    <button type="button" disabled={!id||rows.length>=45||!Number.isInteger(batch)||!Number.isInteger(count)||batch<1||batch>30||count<1||count>9999}
      onClick={()=>{if(id)set([...rows,{id,name:catalog[id as keyof typeof catalog],count,batch}]);}}>添加怪种</button><input type="hidden" name="spawns" value={JSON.stringify(rows)}/>
    {pickerOpen && (
      <div className="m-modal-backdrop" onClick={() => setPickerOpen(false)}>
        <section className="m-confirm" role="dialog" aria-modal="true" aria-label="选择敌怪" onClick={(e) => e.stopPropagation()}>
          <div className="mr-modal-head">
            <strong>选择敌怪（{options.length}）</strong>
            <button type="button" aria-label="关闭敌怪列表" onClick={() => setPickerOpen(false)}><X size={15}/></button>
          </div>
          <input aria-label="筛选敌人" value={term} placeholder="搜索敌人名称" onChange={e=>search(e.target.value)}/>
          <div className="mr-modal-list">
            {options.map(([k, n]) => (
              <button key={k} type="button" className="mr-modal-opt" aria-pressed={k === id} onClick={() => { choose(k); setPickerOpen(false); }}>
                <span><Enemy id={k}/>{n}</span>
                {k === id && <small>已选</small>}
              </button>
            ))}
          </div>
        </section>
      </div>
    )}
  </fieldset>;
}

const esc = (s:string)=>s.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]!));

export function fitCanvasText(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'>,
  text: string,
  maxWidth: number,
): string {
  const clean = text.replace(/[\r\n]+/g, ' ').trim();
  if (!clean || !Number.isFinite(maxWidth) || maxWidth <= 0) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width > maxWidth) return '';
  const chars = Array.from(clean);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${chars.slice(0, mid).join('').trimEnd()}${ellipsis}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${chars.slice(0, lo).join('').trimEnd()}${ellipsis}`;
}

async function exportMatch(match:Match, kind:'image'|'document'){
  const roundEntries = sorted(match);
  const totalLeaks = roundEntries.reduce((s, [, r]) => s + (r.leaks ?? 0), 0);
  const totalHelps = roundEntries.reduce((s, [, r]) => s + (r.helps ?? 0), 0);
  const totalBoss = roundEntries.reduce((s, [, r]) => s + (r.boss ?? 0), 0);
  const iHelped = match.iHelped ?? [];
  const helpedMe = match.helpedMe ?? [];
  const helpScale = Math.max(1, ...iHelped.map(x => x.count), ...helpedMe.map(x => x.count));
  const roundScale = Math.max(1, ...roundEntries.flatMap(([, r]) => [r.leaks ?? 0, r.helps ?? 0]));

  const blob = kind === 'document'
    ? new Blob([`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(REPORT_BRAND.title)}</title>
<style>body{background:#0c0e11;color:#eceff4;font:14px/1.5 "MiSans","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei UI",sans-serif;font-synthesis:none;font-variant-numeric:tabular-nums;max-width:820px;margin:auto;padding:20px}b{color:#ffe600}.kpis{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0}.kpi{padding:6px 12px;border:1px solid #2b333e;background:#12161d}small{color:#94a3b8;display:block;font-size:11px}.kpi strong{font:700 18px "MiSans","PingFang SC","HarmonyOS Sans SC","Microsoft YaHei UI",sans-serif;font-synthesis:none;font-variant-numeric:tabular-nums}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin:12px 0}.card{padding:10px;border:1px solid #2b333e;background:#12161d}.bar-row{display:grid;grid-template-columns:7em 1fr 3em;align-items:center;gap:8px;margin:5px 0}.track{height:8px;background:#0e1218;border:1px solid #232a35;display:block}.fill-out{height:100%;background:#00e5ff;display:block}.fill-in{height:100%;background:#ffe600;display:block}.fill-leak{height:100%;background:#ff4d4f;display:block}article{border-top:1px solid #28303b;padding:8px 0}footer{border-top:1px solid #28303b;padding-top:8px;margin-top:14px;font-size:12px;color:#94a3b8}</style>
<b>${esc(REPORT_BRAND.name)}</b><h1>卫戍战报速览</h1>
<div class="kpis"><div class="kpi"><small>已录回合</small><strong>${roundEntries.length}R</strong></div><div class="kpi"><small>累计漏怪</small><strong style="color:${totalLeaks?'#f87171':'#34d399'}">${totalLeaks||'无漏'}</strong></div><div class="kpi"><small>累计兜底</small><strong style="color:#38bdf8">+${totalHelps}</strong></div>${totalBoss?`<div class="kpi"><small>首领伤害</small><strong>${esc(compactNum(totalBoss))}</strong></div>`:''}</div>
${(iHelped.length||helpedMe.length)?`<div class="grid">${iHelped.length?`<div class="card"><strong style="color:#38bdf8">↗ 我给谁兜 +${iHelped.reduce((s,x)=>s+x.count,0)}</strong>${iHelped.map(x=>`<div class="bar-row"><span>${esc(x.name)}</span><span class="track"><i class="fill-out" style="width:${Math.max(6,x.count/helpScale*100)}%"></i></span><strong style="text-align:right">+${x.count}</strong></div>`).join('')}</div>`:''}${helpedMe.length?`<div class="card"><strong style="color:#34d399">↙ 谁给我兜 ${helpedMe.reduce((s,x)=>s+x.count,0)}</strong>${helpedMe.map(x=>`<div class="bar-row"><span>${esc(x.name)}</span><span class="track"><i class="fill-in" style="width:${Math.max(6,x.count/helpScale*100)}%"></i></span><strong style="text-align:right">${x.count}</strong></div>`).join('')}</div>`:''}</div>`:''}
${roundEntries.map(([n,r])=>`<article><strong>R${esc(n.padStart(2,'0'))}</strong>${r.leaks!==undefined?`<div class="bar-row"><span>漏怪</span><span class="track"><i class="fill-leak" style="width:${r.leaks?Math.max(6,r.leaks/roundScale*100):0}%"></i></span><strong style="text-align:right">${r.leaks===0?'无漏':r.leaks}</strong></div>`:''}${r.helps?`<div class="bar-row"><span>兜底</span><span class="track"><i class="fill-out" style="width:${Math.max(6,r.helps/roundScale*100)}%"></i></span><strong style="text-align:right">+${r.helps}</strong></div>`:''}${r.boss?`<small>首领 ${esc(compactNum(r.boss))}</small>`:''}${r.note?`<small>${esc(r.note)}</small>`:''}</article>`).join('')}
<footer>${esc(REPORT_BRAND.footer)} · ${esc(date(match.started))}</footer></html>`], {type:'text/html;charset=utf-8'})
    : await renderGraphicalMatchPng(match, roundEntries, totalLeaks, totalHelps, totalBoss, helpScale, roundScale);

  const encoded = await new Promise<string>((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return window.PRTSFiles?.save(kind,`${REPORT_BRAND.exportPrefix}_${match.started}-${Date.now()}`,encoded) ?? '请在安卓安装版中导出';
}

async function renderGraphicalMatchPng(
  match: Match,
  roundEntries: [string, Row][],
  totalLeaks: number,
  totalHelps: number,
  totalBoss: number,
  helpScale: number,
  roundScale: number,
): Promise<Blob> {
  const iHelped = match.iHelped ?? [];
  const helpedMe = match.helpedMe ?? [];
  const width = 800;
  const calcAssistHeight = (items: AssistEntry[]) => (items.length ? 46 + items.length * 26 : 0);
  const roundsHeight = roundEntries.reduce(
    (sum, [, r]) => sum + 24 + (r.note || r.boss ? 20 : 0) + 18,
    0,
  );
  const contentBottomY = 148 + calcAssistHeight(iHelped) + calcAssistHeight(helpedMe) + roundsHeight;
  const estHeight = contentBottomY + 34;
  const scale = Math.min(1, 14000 / Math.max(400, estHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(estHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('无法生成图片');
  ctx.scale(scale, scale);

  if (typeof document !== 'undefined' && document.fonts?.load) {
    try {
      await Promise.all([
        document.fonts.load('400 12px "MiSans"', JSON.stringify(match)),
        document.fonts.load('400 15px "MiSans"', JSON.stringify(match)),
        document.fonts.load('700 22px "MiSans"', JSON.stringify(match)),
      ]);
    } catch {
      // Ignore font slice load errors on offline WebView
    }
  }
  ctx.fillStyle = '#0b0d12';
  ctx.fillRect(0, 0, width, estHeight);
  ctx.fillStyle = '#ffe600';
  ctx.fillRect(0, 0, width, 4);

  ctx.font = 'bold 24px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = '#ffe600';
  ctx.fillText(REPORT_BRAND.name, 28, 42);
  ctx.fillStyle = '#f1f5f9';
  ctx.fillText('// 局内简报', 28 + ctx.measureText(REPORT_BRAND.name).width + 10, 42);

  // KPI Pills
  const kpis: [string, string, string][] = [
    ['回合', `${roundEntries.length}R`, '#e2e8f0'],
    ['漏怪', totalLeaks === 0 ? '无漏' : String(totalLeaks), totalLeaks === 0 ? '#10e896' : '#ff4d4f'],
    ['兜底', `+${totalHelps}`, '#00e5ff'],
  ];
  if (totalBoss > 0) kpis.push(['首领', compactNum(totalBoss), '#ffe600']);
  kpis.forEach(([label, val, color], idx) => {
    const x = 28 + idx * 184;
    ctx.fillStyle = '#131821';
    ctx.fillRect(x, 62, 172, 62);
    ctx.strokeStyle = '#26303d';
    ctx.strokeRect(x, 62, 172, 62);
    ctx.font = '13px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(label, x + 12, 83);
    ctx.font = 'bold 22px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(val, x + 12, 112);
  });

  let y = 148;
  const drawAssistBlock = (title: string, items: AssistEntry[], color: string, plus: boolean) => {
    if (!items.length) return;
    ctx.font = 'bold 16px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(`${title}  ${plus ? '+' : ''}${items.reduce((s, i) => s + i.count, 0)}`, 28, y);
    y += 12;
    for (const item of items) {
      y += 26;
      ctx.font = '15px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(fitCanvasText(ctx, item.name, 155), 28, y);
      ctx.fillStyle = '#141922';
      ctx.fillRect(195, y - 13, 490, 12);
      ctx.fillStyle = color;
      ctx.fillRect(195, y - 13, Math.max(12, Math.round((item.count / helpScale) * 490)), 12);
      ctx.font = 'bold 16px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`${plus ? '+' : ''}${item.count}`, 700, y);
    }
    y += 34;
  };

  drawAssistBlock('↗ 我给谁兜', iHelped, '#00e5ff', true);
  drawAssistBlock('↙ 谁给我兜', helpedMe, '#ffe600', false);

  for (const [n, r] of roundEntries) {
    ctx.strokeStyle = '#1e2631';
    ctx.beginPath();
    ctx.moveTo(28, y);
    ctx.lineTo(width - 28, y);
    ctx.stroke();
    y += 24;
    ctx.font = 'bold 17px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#00e5ff';
    ctx.fillText(`R${n.padStart(2, '0')}`, 28, y);

    // Leak bar
    const leakVal = r.leaks ?? 0;
    ctx.font = '13px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('漏', 92, y);
    ctx.fillStyle = '#141922';
    ctx.fillRect(114, y - 11, 210, 9);
    if (leakVal > 0) {
      ctx.fillStyle = '#ff4d4f';
      ctx.fillRect(114, y - 11, Math.max(8, Math.round((leakVal / roundScale) * 210)), 9);
    }
    ctx.font = 'bold 14px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = leakVal === 0 && r.leaks !== undefined ? '#10e896' : '#ff7875';
    ctx.fillText(r.leaks === undefined ? '—' : leakVal === 0 ? '无漏' : String(leakVal), 332, y);

    // Help bar
    const helpVal = r.helps ?? 0;
    ctx.font = '13px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('兜', 410, y);
    ctx.fillStyle = '#141922';
    ctx.fillRect(432, y - 11, 210, 9);
    if (helpVal > 0) {
      ctx.fillStyle = '#00e5ff';
      ctx.fillRect(432, y - 11, Math.max(8, Math.round((helpVal / roundScale) * 210)), 9);
    }
    ctx.font = 'bold 14px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillStyle = helpVal > 0 ? '#00e5ff' : '#64748b';
    ctx.fillText(helpVal > 0 ? `+${helpVal}` : '0', 650, y);

    if (r.note || r.boss) {
      y += 20;
      ctx.font = '12.5px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
      ctx.fillStyle = '#b8c7db';
      const sub = [r.boss ? `首领 ${compactNum(r.boss)}` : '', r.note || ''].filter(Boolean).join(' · ');
      ctx.fillText(fitCanvasText(ctx, sub, width - 28 - 92), 92, y);
    }
    y += 18;
  }

  ctx.font = '12px "MiSans", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = '#64748b';
  ctx.fillText(fitCanvasText(ctx, `${REPORT_BRAND.footer} · ${date(match.started)}`, width - 56), 28, y + 18);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(Error('图片编码失败'))), 'image/png'),
  );
}

export function syncManualReportOverlayStrip(
  live: boolean,
  round: number,
  match: Match | undefined,
  hasActiveComp = false,
): boolean {
  const recordedCount = match ? sorted(match).length : 0;
  if (hasActiveComp || !live || !round || recordedCount === 0 || window.PRTSCapture?.isRunning?.()) {
    return false;
  }
  window.PRTSOverlay?.updateStrip?.(round, REPORT_BRAND.name, `R${round} · 已录 ${recordedCount} 回合`);
  return true;
}

export default function MatchReport({
  onGuide,
  hasActiveComp,
  embedded = false,
}: {
  onGuide?: () => void;
  hasActiveComp?: boolean;
  embedded?: boolean;
}){
  const journal=window.PRTSJournal;
  const [snap,setSnap]=useState<Snapshot>({});
  const [selected,select]=useState(0);
  const [round,setRound]=useState(1);
  const [editing,edit]=useState(false);
  const [message,notify]=useState('');
  const [busy,setBusy]=useState(false);
  const [confirmEnd,confirm]=useState(false);
  const [quickText,setQuickText]=useState('');
  const [matchPickerOpen,setMatchPickerOpen]=useState(false);
  const progress=useRef<RoundSyncProgress>({id:'',handled:'',synchronized:false,pending:null});
  const lastRawRef=useRef<string | null>(null);
  const refresh=useCallback((force=false)=>{
    if(!force && typeof document!=='undefined' && document.hidden)return;
    const raw=typeof journal?.snapshot==='function'?journal.snapshot():'{}';
    if(!force && raw===lastRawRef.current)return;
    lastRawRef.current=raw;
    try{setSnap(JSON.parse(raw));}catch{notify('无法读取本机对局');}
  },[journal]);
  useEffect(()=>{
    refresh(true);
    const timer=setInterval(()=>refresh(false),1200);
    const onVisibility=()=>{if(!document.hidden)refresh(true);};
    document.addEventListener('visibilitychange',onVisibility);
    return()=>{
      clearInterval(timer);
      document.removeEventListener('visibilitychange',onVisibility);
    };
  },[refresh]);
  const active=snap.active?.started?snap.active:undefined;
  const match=selected?snap.history?.find(m=>m.started===selected)??active:active;
  const live=!!active && !active.ended && match===active;
  const current=active?.current;
  useEffect(()=>{if(!editing&&live&&current)setRound(current);},[current,editing,live]);
  useEffect(()=>{
    syncManualReportOverlayStrip(live, round, match, Boolean(hasActiveComp));
  },[live,round,match,hasActiveComp]);

  const standalone = PRODUCT_BRAND.mode === 'telemetry';
  const roundList = match ? sorted(match) : [];
  const count = roundList.length;
  const previous = match?.rounds?.[round];
  const totalLeaks = roundList.reduce((s, [, r]) => s + (r.leaks ?? 0), 0);
  const totalHelps = roundList.reduce((s, [, r]) => s + (r.helps ?? 0), 0);
  const totalBoss = roundList.reduce((s, [, r]) => s + (r.boss ?? 0), 0);
  const iHelped = match?.iHelped ?? [];
  const helpedMe = match?.helpedMe ?? [];
  const helpScale = Math.max(1, ...iHelped.map(x => x.count), ...helpedMe.map(x => x.count));
  const roundScale = Math.max(1, ...roundList.flatMap(([, r]) => [r.leaks ?? 0, r.helps ?? 0]));
  const allSpawns = roundList.flatMap(([n, r]) => (r.spawns ?? []).map(sp => ({ round: n, ...sp })));

  const start=()=>{if(!journal){notify('请在安卓安装版中使用手动记牌');return;}if(!journal.start()){notify('无法开始记录，请重试');return;}
    window.PRTSRound?.stop();setRound(1);select(0);edit(false);notify('已开始记录本局');refresh(true);};
  const save=async(kind:'image'|'document')=>{if(!match||busy)return;setBusy(true);try{notify(await exportMatch(match,kind));}catch{notify('战报导出失败，请重试');}finally{setBusy(false);}};
  const historyList = [...(snap.history ?? [])].reverse();
  const activeMatchLabel = active?.ended ? '最近对局' : '当前对局';
  const selectedMatchLabel = selected === 0 ? activeMatchLabel : date(selected);

  return <main className={`match-report${embedded ? ' is-embedded' : ''}`}>
    {!embedded && (
      <>
        <header>{standalone ? <img src={`${import.meta.env.BASE_URL}${PRODUCT_BRAND.faviconFile}`} width="28" height="28" alt=""/> : <strong>{REPORT_BRAND.name}</strong>}<h1>{REPORT_BRAND.mobileHeaderTitle}</h1>{onGuide && <button onClick={onGuide}><BookOpen size={16}/>游戏攻略</button>}</header>
      </>
    )}
    <section>
      <div className="mr-bar"><h2>{live?'本局态势':'历史战报'}</h2>
        {active && (historyList.length > 0 ? (
          <button type="button" className="mr-picker-trigger" aria-label="对局" onClick={() => setMatchPickerOpen(true)}>
            <span>{selectedMatchLabel}</span>
            <ChevronDown size={13}/>
          </button>
        ) : (
          <span className="mr-picker-trigger is-static">{activeMatchLabel}</span>
        ))}
      </div>
      {match && count > 0 && (
        <div className="mr-kpis">
          <div><small>回合</small><b>{count}R</b></div>
          <div><small>漏怪</small><b className={totalLeaks===0?'is-clean':'is-loss'}>{totalLeaks===0?'无漏':totalLeaks}</b></div>
          <div><small>兜底</small><b className="is-out">+{totalHelps}</b></div>
          {totalBoss > 0 && <div><small>首领</small><b className="is-boss">{compactNum(totalBoss)}</b></div>}
        </div>
      )}
      {!match && <p>尚无对局记录</p>}
      <div className="mr-actions">{(!active||active.ended)&&<button type="button" className="mr-ctrl-btn mr-btn-primary" onClick={start}><Plus size={16}/>开始记录</button>}
        {live&&<><RoundSync round={round} progress={progress} onRound={setRound}/><button type="button" className="mr-ctrl-btn mr-btn-secondary" onClick={()=>confirm(true)}><Flag size={16}/>结束本局</button></>}
        {confirmEnd&&live&&<><button type="button" className="mr-ctrl-btn mr-btn-danger" onClick={()=>{if(journal?.finish(String(active.started))){window.PRTSRound?.stop();confirm(false);edit(false);refresh(true);}else notify('结束记录失败');}}>确认结束</button><button type="button" className="mr-ctrl-btn mr-btn-secondary" onClick={()=>confirm(false)}>继续</button></>}
      </div>
      {snap.error&&<p role="alert">本机战报暂时无法读取</p>}
    </section>

    {(iHelped.length > 0 || helpedMe.length > 0) && (
      <section className="mr-assist-grid">
        {iHelped.length > 0 && (
          <div className="mr-assist-card is-out">
            <div className="mr-assist-head"><span><ArrowUpRight size={14}/>我给谁兜</span><b>+{iHelped.reduce((s,x)=>s+x.count,0)}</b></div>
            {iHelped.map(item => (
              <div key={item.name} className="mr-bar-row">
                <span className="mr-who">{item.name}</span>
                <span className="mr-track"><i className="is-out" style={{width:`${Math.max(6,(item.count/helpScale)*100)}%`}}/></span>
                <strong>+{item.count}</strong>
              </div>
            ))}
          </div>
        )}
        {helpedMe.length > 0 && (
          <div className="mr-assist-card is-in">
            <div className="mr-assist-head"><span><ArrowDownLeft size={14}/>谁给我兜</span><b>{helpedMe.reduce((s,x)=>s+x.count,0)}</b></div>
            {helpedMe.map(item => (
              <div key={item.name} className="mr-bar-row">
                <span className="mr-who">{item.name}</span>
                <span className="mr-track"><i className="is-in" style={{width:`${Math.max(6,(item.count/helpScale)*100)}%`}}/></span>
                <strong>{item.count}</strong>
              </div>
            ))}
          </div>
        )}
      </section>
    )}

    {match&&<section><div className="mr-bar"><h2>逐回合条形图</h2>{live&&<button type="button" className="mr-ctrl-btn mr-btn-secondary" onClick={()=>edit(!editing)}>{editing?'收起':'补记 / 识图'}</button>}</div>
      {editing&&live&&<>
        <div className="mr-quick-ocr">
          <label>结算文字快捷提取
            <input value={quickText} onChange={e=>setQuickText(e.target.value)} placeholder="如：R14 漏2 兜5 伤害145000" />
          </label>
          <button type="button" className="mr-ctrl-btn mr-btn-secondary" onClick={()=>{
            const parsed = parseSettlementQuickText(quickText);
            const targetRound = parsed.round ?? round;
            if (parsed.leaks === undefined && parsed.helps === undefined && parsed.boss === undefined && !parsed.note) {
              notify('请输入如「R6 漏2 兜4」或「伤害 120000」');
              return;
            }
            const prevRow = match.rounds?.[targetRound];
            const payload = {
              leaks: parsed.leaks ?? prevRow?.leaks ?? null,
              helps: parsed.helps ?? prevRow?.helps ?? null,
              boss: parsed.boss ?? prevRow?.boss ?? null,
              note: [prevRow?.note, parsed.note].filter(Boolean).join(' · '),
              spawns: prevRow?.spawns ?? [],
            };
            if (journal?.record(String(match.started), targetRound, JSON.stringify(payload))) {
              setRound(targetRound);
              setQuickText('');
              edit(false);
              notify(`R${targetRound} 已录入`);
              refresh(true);
            }
          }}><ScanText size={14}/>解析填入</button>
        </div>
        <form key={`${match.started}-${round}`} onSubmit={e=>{
          e.preventDefault();const form=new FormData(e.currentTarget);
          const data=Object.fromEntries(fields.map(k=>[k,form.get(k)===''?null:Number(form.get(k))]));
          if(!journal?.record(String(match.started),round,JSON.stringify({...data,note:form.get('note'),spawns:JSON.parse(String(form.get('spawns')||'[]'))}))){notify('请至少填入一项');return;}
          edit(false);notify(`R${round} 已保存`);refresh(true);
        }}><div className="mr-round-pills" role="group" aria-label="选择回合">{Array.from({length:15},(_,i)=>i+1).map(n=><button key={n} type="button" aria-pressed={round===n} onClick={()=>setRound(n)}>R{n}</button>)}</div>
        {fields.map(k=><label key={k}>{fieldNames[k]}<input name={k} type="number" inputMode="numeric" min={0} max={1000000000} step={1} defaultValue={previous?.[k]??''} placeholder="—"/></label>)}
        <SpawnEditor initial={previous?.spawns??[]}/><label>备注<textarea name="note" maxLength={400} defaultValue={previous?.note??''}/></label><button type="submit" className="mr-ctrl-btn mr-btn-primary">保存</button></form></>}
      {count===0&&<p>等待识别回合或从电脑端同步。</p>}
      <div className="mr-rounds">
        {roundList.map(([n,r]) => {
          const leakVal = r.leaks ?? 0;
          const helpVal = r.helps ?? 0;
          return (
            <article key={n} className="mr-round-row">
              <b className="mr-rno">R{n.padStart(2,'0')}</b>
              <div className="mr-dual-bars">
                <div className="mr-mini-bar">
                  <small>漏</small>
                  <span className="mr-track"><i className="is-loss" style={{width:leakVal>0?`${Math.max(8,(leakVal/roundScale)*100)}%`:'0%'}}/></span>
                  <b className={r.leaks===0?'is-clean':leakVal>0?'is-loss':''}>{r.leaks===undefined?'—':r.leaks===0?'无漏':r.leaks}</b>
                </div>
                <div className="mr-mini-bar">
                  <small>兜</small>
                  <span className="mr-track"><i className="is-out" style={{width:helpVal>0?`${Math.max(8,(helpVal/roundScale)*100)}%`:'0%'}}/></span>
                  <b className={helpVal>0?'is-out':''}>{helpVal>0?`+${helpVal}`:'0'}</b>
                </div>
                {!!r.boss && <small className="mr-sub">首领 <b>{compactNum(r.boss)}</b></small>}
                {r.note && <small className="mr-sub">{r.note}</small>}
              </div>
            </article>
          );
        })}
      </div>

      {allSpawns.length > 0 && (
        <details className="mr-spawn-fold">
          <summary>漏怪与出怪明细（{allSpawns.length} 项）</summary>
          <div className="mr-spawn-list">
            {allSpawns.map((e, i) => (
              <span key={i} className="mr-spawn-chip"><Enemy id={e.id}/>R{e.round} · {e.name} ×{e.count}</span>
            ))}
          </div>
        </details>
      )}
    </section>}
    {!!count&&<footer><button type="button" className="mr-ctrl-btn mr-btn-secondary" disabled={busy} onClick={()=>save('image')}><ImageDown size={16}/>保存长图到相册</button><button type="button" className="mr-ctrl-btn mr-btn-secondary" disabled={busy} onClick={()=>save('document')}><FileDown size={16}/>导出文档</button></footer>}
    {message&&<p role="status">{message}</p>}
    {matchPickerOpen && active && (
      <div className="m-modal-backdrop" onClick={() => setMatchPickerOpen(false)}>
        <section className="m-confirm" role="dialog" aria-modal="true" aria-label="选择查看对局" onClick={(e) => e.stopPropagation()}>
          <div className="mr-modal-head">
            <strong>选择对局</strong>
            <button type="button" aria-label="关闭对局列表" onClick={() => setMatchPickerOpen(false)}><X size={15}/></button>
          </div>
          <div className="mr-modal-list">
            <button type="button" className="mr-modal-opt" aria-pressed={selected === 0} onClick={() => { select(0); edit(false); confirm(false); setMatchPickerOpen(false); }}>
              <span>{activeMatchLabel}</span>
              {selected === 0 && <small>当前</small>}
            </button>
            {historyList.map((m) => (
              <button key={m.started} type="button" className="mr-modal-opt" aria-pressed={selected === m.started} onClick={() => { select(m.started); edit(false); confirm(false); setMatchPickerOpen(false); }}>
                <span>{date(m.started)}</span>
                {selected === m.started && <small>当前</small>}
              </button>
            ))}
          </div>
        </section>
      </div>
    )}
  </main>;
}
