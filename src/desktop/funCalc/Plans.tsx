import { useEffect, useState } from 'react';
import { Copy, Download, FilePlus2, Save, Trash2, Upload } from 'lucide-react';
import { copyTextWithFallback } from '../../shared/clipboard';
import { bonds, bondNames, pool, units, version, type Formation } from './catalog';
import { blank, sample } from './formations';
import { presets } from './presets';
import { simulate, standing } from './engine';
import { exportJson, readCode, shareCode } from './share';
import { deletePreset, listPresets, savePreset } from './storage';
import { Battlefield } from './Battlefield';
import { Avatar, Confirm, IconButton, mapName, names, type Apply } from './controls';

type PlanProps = { state: Formation; load: Apply; close(): void };

export function Library({ state, load, save }: Pick<PlanProps, 'state' | 'load'> & { save(): void }) {
  const [local, setLocal] = useState(() => listPresets(state.tool));
  const [deleting, setDeleting] = useState('');
  const [error, setError] = useState(false);
  function remove() {
    if (!deletePreset(state.tool, deleting)) { setError(true); return; }
    setLocal(local.filter(plan => plan.title !== deleting));
    setDeleting('');
  }
  const options = presets.filter(p => p.tool === state.tool);
  return <>
    <div className="fc-row"><h3>本地预设 · {local.length}</h3>
      <div className="fc-inline">
        <button onClick={() => load(blank(state.tool, state.map, state.phase))}><FilePlus2 size={15} />新建空白阵容</button>
        <button onClick={save}><Save size={15} />保存到本地</button>
      </div>
    </div>
    {local.map(s => <div className="fc-local" key={s.title}>
      <button onClick={() => load(s)}><strong>{s.title}</strong><small>{mapName(s.map)} · {s.phase ? '中途' : '首领'} · R{s.round}</small></button>
      {deleting === s.title ? <Confirm text="确认删除" accept={remove} cancel={() => setDeleting('')} /> :
        <IconButton label={`删除预设 ${s.title}`} icon={Trash2} onClick={() => { setError(false); setDeleting(s.title); }} />}
    </div>)}
    {error && <p role="alert">删除失败，本地预设未更改。</p>}
    <div className="fc-row"><h3>官方预设 · {options.length}</h3><small>{mapName(state.map)}</small></div>
    <div className="fc-presets">{options.map(p =>
      <button key={p.id} aria-pressed={p.id === state.preset && p.name === state.title}
        onClick={() => load(sample(state.tool, p.id, state.map, state.phase))}>
        <strong>{p.name}</strong><small>{p.tag} · {p.detail}</small>
        <span className="fc-inline">{p.slots.map(([id]) => <Avatar key={id} id={id} />)}</span>
      </button>)}</div>
  </>;
}

export function SavePlan({ state, load, close }: PlanProps) {
  const [title, setTitle] = useState(state.title);
  const [status, setStatus] = useState<'conflict' | 'failed'>();
  const name = title.trim();
  function save(replace = false) {
    const result = savePreset(state, name, replace);
    if (result === 'saved') load({ ...state, title: name });
    else setStatus(result);
  }
  return <>
    <label className="fc-inline">预设名称<input autoFocus aria-label="预设名称" maxLength={24} value={title}
      onChange={e => { setTitle(e.target.value); setStatus(undefined); }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && name && !status) save(); }} /></label>
    {status === 'failed' && <p role="alert">本地存储不可用或空间不足，原预设未更改。</p>}
    {status === 'conflict' ? <>
      <p>覆盖「{name}」的本地站位与回合条件？</p>
      <Confirm text="确认覆盖" accept={() => save(true)} cancel={close} />
    </> : <Confirm text="保存预设" disabled={!name} accept={() => save()} cancel={close} />}
  </>;
}

function Preview({ state }: { state: Formation }) {
  const sim = simulate(state), set = sim.sets[state.bond];
  return <>
    <div className="fc-row"><strong>{state.title}</strong><small>{names[state.tool]} · R{state.round} · {state.team.length} 人</small></div>
    <Battlefield state={state} />
    <div className="fc-row"><span>{mapName(state.map)} · {state.phase ? '中途' : '首领'}</span>
      <b>{bondNames[state.bond]} · 回合末 {set.end} 层</b></div>
    {state.tool === 'aegir' && <p>吞噬前 {set.open} 层 → 吞噬后 {set.afterBite} 层 · 存活 {sim.results.filter(standing).length} 人</p>}
    {!!sim.pending.length && <p className="fc-warn">待适配机制未计入结果</p>}
  </>;
}

export function SharePlan({ state }: { state: Formation }) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => { void shareCode(state).then(setCode); }, [state]);
  async function copy() {
    const ok = await copyTextWithFallback(code);
    setStatus(ok ? '分享口令已复制' : '剪贴板不可用，请手动复制口令。');
  }
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportJson(state)], { type: 'application/json' }));
    a.download = `${state.title.replace(/[\\/:*?"<>|]/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  return <>
    <Preview state={state} />
    <textarea readOnly rows={3} aria-label="分享口令" value={code} onFocus={e => e.target.select()} />
    <div className="fc-actions">
      <button onClick={download}><Download size={15} />导出 JSON</button>
      <button className="fc-primary" disabled={!code} onClick={copy}><Copy size={15} />复制分享口令</button>
    </div>
    <span role="status">{status}</span>
  </>;
}

export function ImportPlan({ load, close }: Pick<PlanProps, 'load' | 'close'>) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Formation>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function parse(file?: File) {
    setError('');
    if (file && file.size > 32768) { setError('阵容文件不能超过 32 KB。'); return; }
    setBusy(true);
    try {
      setPreview(await readCode(file ? await file.text() : text));
    } catch {
      setError('无法导入，请检查口令或文件的完整性、序列与站位。当前阵容未更改。');
    } finally {
      setBusy(false);
    }
  }
  if (preview) return <>
    <Preview state={preview} /><p>按当前序列 Ⅰ 资料重算，导入不会覆盖本地预设。</p>
    <Confirm text="确认导入" accept={() => load(preview)} cancel={() => setPreview(undefined)} />
  </>;
  return <>
    <textarea rows={5} autoFocus aria-label="分享口令" placeholder="粘贴 PRTSC1- 分享口令" value={text} disabled={busy}
      onChange={e => { setError(''); setText(e.target.value); }} />
    <label className="fc-upload"><Upload size={15} />选择 JSON 文件
      <input type="file" aria-label="选择 JSON 文件" accept=".json,application/json" disabled={busy}
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) void parse(file);
          e.target.value = '';
        }} />
    </label>
    {error && <p role="alert">{error}</p>}
    <Confirm text="预览阵容" disabled={!text.trim() || busy} accept={() => void parse()} cancel={close} />
  </>;
}

export function CatalogInfo() {
  const pending = units.filter(u => u.pending);
  return <dl className="fc-info">
    <dt>序列 Ⅰ</dt><dd>{version}</dd><dt>叠层干员池</dt><dd>{pool('stacks').length} 名</dd>
    <dt>阿戈尔干员池</dt><dd>{pool('aegir').length} 名</dd><dt>转职配方</dt><dd>{bonds.filter(b => b.recipe).length} 种</dd>
    <dt>待适配机制</dt><dd>{pending.length ? pending.map(u => u.name).join('、') : '无'}</dd>
  </dl>;
}
