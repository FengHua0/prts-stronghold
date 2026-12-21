import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ClipboardPaste, Database, FilePlus2,
  Grid2X2, Layers3, Redo2, RotateCcw, Save, Share2, Sparkles, Trash2, Undo2, UsersRound, Waves,
} from 'lucide-react';
import { DesktopDialog } from '../DesktopDialog';
import type { FunToolProps } from '../funToolsRegistry';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../shared/escapeStack';
import {
  blank, bondNames, capacity, clearBoard, editPiece, maps, optimize, place, position, removePiece, reservePiece,
  rosterMember, sample, scopeNote, simulate, stateAt, type Formation, type Piece, type Tool,
} from './index';
import { Battlefield, MapGallery } from './Battlefield';
import { Avatar, Confirm, IconButton, PhaseButtons, Stepper, directions, format, names, operatorName, type OpenDialog } from './controls';
import { Inspector, OperatorPool, Recruit, allOperators, type Filter } from './Operators';
import { CatalogInfo, ImportPlan, Library, SavePlan, SharePlan } from './Plans';
import { BiteDetail, Settlement } from './Settlement';
import './calculators.css';

interface Frame { state: Formation; baseline: Formation; draft?: Piece }
interface Workspace { current: Frame; past: Frame[]; future: Frame[]; filter: Filter }

function initial(tool: Tool): Workspace {
  const state = sample(tool);
  return { current: { state, baseline: state }, past: [], future: [], filter: allOperators };
}

function Optimization({ state, apply, close }: { state: Formation; apply(next: Formation): void; close(): void }) {
  const [plan] = useState(() => optimize(state));
  return <>
    <div className="fc-row">
      {state.tool === 'stacks' ? `${bondNames[state.bond]} · 回合末层数` : '存活阿戈尔 · 总攻击'}
      <b>{format(plan.before)} → {format(plan.best)}</b>
    </div>
    {plan.edits.map(c => <div className="fc-row" key={c.id}>
      <span className="fc-inline"><Avatar id={c.id} />{operatorName(c.id)} · {position(c.p)}</span>
      <span className="fc-inline">{directions[state.team.find(t => t.id === c.id)!.d]}<ArrowRight size={16} /><b>{directions[c.d]}</b></span>
    </div>)}
    {plan.edits.length ? <Confirm text="应用朝向" accept={() => apply(plan.result)} cancel={close} /> :
      <p>当前站位下没有收益更高的朝向组合。</p>}
  </>;
}

export default function FunCalculatorsPanel({ active }: FunToolProps) {
  const [tool, setTool] = useState<Tool>('stacks');
  const [work, setWork] = useState(() => ({ stacks: initial('stacks'), aegir: initial('aegir') }));
  const [dialog, setDialog] = useState<{ title: string; body: ReactNode; wide: boolean }>();
  const [notice, setNotice] = useState('');
  const dragging = useRef<{ id: string; source: 'board' | 'reserve' | 'pool' } | null>(null);
  const [dragSource, setDragSource] = useState<'board' | 'reserve' | 'pool' | null>(null);
  const { current, past, future, filter } = work[tool];
  const { state, baseline, draft } = current;
  const selected = draft ?? [...state.team, ...state.reserve].find(c => c.id === state.focus);
  const sim = useMemo(() => simulate(state), [state]);
  const mapIndex = maps.findIndex(m => m.code === state.map), map = maps[mapIndex];
  const cap = capacity(tool, state.preset);
  const open: OpenDialog = (title, body, wide = false) => setDialog({ title, body, wide });
  const close = () => setDialog(undefined);

  function update(patch: Partial<Workspace>, target = tool) {
    setWork(old => ({ ...old, [target]: { ...old[target], ...patch } }));
    setNotice('');
  }
  function record(next: Frame, resetFilter = false) {
    const target = next.state.tool, previous = work[target];
    update({ current: next, past: [...previous.past.slice(-34), previous.current], future: [],
      filter: resetFilter ? allOperators : previous.filter }, target);
    setTool(target);
  }
  function apply(next: Formation, keepDraft = true) {
    if (next !== state) record({ state: next, baseline, draft: keepDraft ? draft : undefined });
    close();
  }
  function load(next: Formation) {
    record({ state: next, baseline: next }, true);
    close();
  }
  function switchTool(next: Tool) {
    if (next === tool) return;
    const frame = work[next].current;
    update({ current: { ...frame, state: stateAt(frame.state, state.map, state.phase) } }, next);
    setTool(next);
  }
  function select(id: string, bonus = '') {
    const owned = [...state.team, ...state.reserve].some(c => c.id === id);
    const candidate: Piece = { id, bonus, p: -1, elite: 0, d: 1, gained: false, lock: false };
    update({ current: { baseline, state: { ...state, focus: owned ? id : null },
      draft: owned ? undefined : draft?.id === id ? draft : candidate } });
  }
  function deselect() {
    update({ current: { state: { ...state, focus: null }, baseline } });
  }
  useEscapeLayer(active && !!draft, ESCAPE_PRIORITY.POPOVER, deselect);
  function patch(values: Parameters<typeof editPiece>[2]) {
    if (draft) record({ ...current, draft: { ...draft, ...values } });
    else apply(editPiece(state, selected!.id, values));
  }
  function reserve(id: string) {
    let next = reservePiece(state, id);
    if (draft?.id === id) next = editPiece(next, id, { elite: draft.elite, bonus: draft.bonus, gained: draft.gained });
    apply({ ...next, focus: id }, false);
  }
  function moveToReserve(id: string) {
    const onBoard = state.team.find(c => c.id === id);
    if (onBoard) {
      if (onBoard.lock) { setNotice('站位已锁定'); return; }
      if (state.reserve.length >= 9) { setNotice('整备区已满'); return; }
      const cleared = removePiece(state, id);
      const reserved = reservePiece(cleared, id);
      if (reserved === cleared) return;
      const next = editPiece(reserved, id, { elite: onBoard.elite, bonus: onBoard.bonus, gained: onBoard.gained });
      apply({ ...next, focus: id }, false);
      return;
    }
    reserve(id);
  }
  function deploy(id: string, p: number) {
    if (tool === 'stacks' && !rosterMember(state, id)) { setNotice('非叠层干员仅可放在整备区'); return; }
    const piece = draft?.id === id ? draft : undefined;
    let next = place(state, id, p, piece?.bonus);
    if (next === state) {
      setNotice(state.team.some(c => c.lock && (c.p === p || c.id === id)) ? '站位已锁定' : `已达到 ${cap} 人上限`);
      return;
    }
    if (piece) next = editPiece(next, id, { elite: piece.elite, d: piece.d, gained: piece.gained });
    apply(next, false);
  }
  function click(p: number) {
    const other = state.team.find(c => c.p === p);
    if (other) { select(other.id); return; }
    if (selected && selected.p < 0 && !selected.lock) { deploy(selected.id, p); return; }
    if (state.team.length === cap) { setNotice(`已达到 ${cap} 人上限`); return; }
    open(`${position(p)} · 选择干员`, <Recruit state={state} pick={id => deploy(id, p)} />, true);
  }
  function drag(e: DragEvent, id: string, source: 'board' | 'reserve' | 'pool') {
    dragging.current = { id, source };
    setDragSource(source);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-fc-piece', id);
  }
  function endDrag() {
    dragging.current = null;
    setDragSource(null);
  }
  function drop(p: number) {
    const item = dragging.current;
    if (item && !state.team.some(c => c.id === item.id && c.p === p)) deploy(item.id, p);
    endDrag();
  }
  function dropRetreat() {
    const item = dragging.current;
    if (item && (item.source === 'board' || item.source === 'reserve')) {
      const piece = state.team.find(c => c.id === item.id);
      if (piece?.lock) setNotice('站位已锁定');
      else apply(removePiece(state, item.id), false);
    }
    endDrag();
  }
  function dropReserve() {
    const item = dragging.current;
    if (item && (item.source === 'board' || item.source === 'pool')) moveToReserve(item.id);
    endDrag();
  }
  function bite(index: number) {
    const focus = sim.marks[index].from;
    select(focus);
    open('吞噬明细', <BiteDetail sim={sim} index={index}
      adjust={value => apply({ ...state, focus, base: { ...state.base, egirShip: value } }, false)} />);
  }
  const save = () => open('保存到本地预设', <SavePlan state={state} load={load} close={close} />);
  const cycle = (by: number) => apply(stateAt(state, maps[(mapIndex + by + maps.length) % maps.length].code));
  const gallery = () => open('全图站位对比', <MapGallery state={state} apply={apply} />, true);
  const clear = () => open('清空站位', <>
    <p>撤下场上全部干员，包括锁定站位，保留手牌、回合和当前层数？</p>
    <Confirm text="清空站位" accept={() => apply(clearBoard(state), false)} cancel={close} />
  </>);
  const controls = { state, selected, select, drag, open, close, reserve, sim, bite };
  return <div className="fc-workspace" onDragEnd={endDrag}>
    <div className="fc-toolbar">
      <div className="fc-switch fc-modes">
        <button aria-pressed={tool === 'stacks'} onClick={() => switchTool('stacks')}><Layers3 size={16} />{names.stacks}</button>
        <button aria-pressed={tool === 'aegir'} onClick={() => switchTool('aegir')}><Waves size={16} />{names.aegir}</button>
      </div>
      <IconButton icon={FilePlus2} label="新建空白阵容" onClick={() => load(blank(tool, state.map, state.phase))} />
      <button aria-label="阵容预设" onClick={() => open('阵容预设', <Library state={state} load={load} save={save} />, true)}>
        预设 · {state.title}<ChevronDown size={14} /></button>
      <IconButton icon={Save} label="保存到本地预设" onClick={save} />
      <button onClick={() => open('分享阵容', <SharePlan state={state} />)}><Share2 size={14} />分享</button>
      <button onClick={() => open('导入阵容', <ImportPlan load={load} close={close} />)}><ClipboardPaste size={14} />导入</button>
      <div className="fc-inline fc-round">当前回合<Stepper label="当前回合" min={1} max={15} value={state.round} set={round => apply({ ...state, round })} /></div>
      <div className="fc-switch">
        <IconButton label="撤销" icon={Undo2} disabled={!past.length}
          onClick={() => update({ current: past.at(-1)!, past: past.slice(0, -1), future: [current, ...future] })} />
        <IconButton label="重做" icon={Redo2} disabled={!future.length}
          onClick={() => update({ current: future[0], past: [...past, current], future: future.slice(1) })} />
        <IconButton label="重置当前阵容" icon={RotateCcw} onClick={() => load(stateAt(baseline, state.map, state.phase))} />
      </div>
      <button className="fc-primary" disabled={!state.team.length}
        onClick={() => open('优化朝向', <Optimization state={state} apply={apply} close={close} />)}><Sparkles size={15} />优化朝向</button>
    </div>
    <div className="fc-grid">
      <section className="fc-formation" aria-label="阵容配置">
        <div className="fc-bar">
          <div className="fc-switch">
            <IconButton icon={ChevronLeft} label="上一张地图" onClick={() => cycle(-1)} />
            <button aria-label="选择战场" onClick={gallery}>{map.name}<ChevronDown size={14} /></button>
            <IconButton icon={ChevronRight} label="下一张地图" onClick={() => cycle(1)} />
          </div>
          <IconButton icon={Grid2X2} label="全图对比" onClick={gallery} />
          <PhaseButtons phase={state.phase} change={phase => apply(stateAt(state, state.map, phase))} />
          <span className="fc-inline"><UsersRound size={15} />{state.team.length} / {cap}</span>
          <IconButton icon={Trash2} label="清空站位" disabled={!state.team.length} onClick={clear} />
        </div>
        <Battlefield state={state} controls={{ selected, sim, click, drag, drop }} />
        {notice && <div className="fc-warn" role="status">{notice}</div>}
        {selected ? <Inspector {...controls} c={selected} patch={patch}
          remove={() => draft ? deselect() : apply(removePiece(state, selected.id))} reserve={() => reserve(selected.id)} /> :
          <div className="fc-inspector">暂无选中干员</div>}
        <OperatorPool {...controls} filter={filter} update={filter => update({ filter })}
          dragSource={dragSource} dropRetreat={dropRetreat} dropReserve={dropReserve} />
      </section>
      <Settlement key={tool} {...controls} apply={apply} />
    </div>
    <div className="fc-footer"><span>{scopeNote}</span>
      <button aria-label="干员与规则版本" onClick={() => open('内置资料版本', <CatalogInfo />)}><Database size={14} />序列 Ⅰ</button>
    </div>
    {dialog && <DesktopDialog key={dialog.title} title={dialog.title} dialogClassName={`fc-dialog${dialog.wide ? ' fc-wide' : ''}`}
      contentClassName="fc-body" onClose={close}>{dialog.body}</DesktopDialog>}
  </div>;
}
