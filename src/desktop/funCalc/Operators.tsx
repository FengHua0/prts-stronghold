import { useState, type DragEvent } from 'react';
import { ArrowDownToLine, Check, ChevronsUp, CirclePlus, Info, ListFilter, LockKeyhole, LockKeyholeOpen, Search, X } from 'lucide-react';
import { TransferEquipmentSvg } from '../../components/StrongholdSvgIcons';
import { matchesOperatorQuery } from '../../data/operatorSearchAlias';
import {
  aegir, belongs, bondById, bondIds, bondNames, bonds, copies, equipped, hasBond, orbOnly, pool, position, primary,
  reserveTrigger, traits, transferOptions, unit, units, type Formation, type Piece,
} from './catalog';
import { editPiece, rosterMember } from './formations';
import { simulate, type Simulation } from './engine';
import { Avatar, Emblem, IconButton, arrows, directions, gearName, operatorName, type OpenDialog } from './controls';

export function BondChoices({ current, choose, sim }: {
  current: string; choose(id: string): void; sim?: Simulation;
}) {
  return <div className="fc-choices">
    {!sim && <button aria-pressed={!current} onClick={() => choose('')}>全部盟约</button>}
    {bonds.filter(b => b.bondId !== aegir).map(({ name, bondId, activeCount }) =>
      <button key={bondId} aria-pressed={current === bondId} onClick={() => choose(bondId)}>
        <Emblem id={bondId} />{name}{sim && <small>{sim.counts[bondId]} / {activeCount}</small>}
      </button>)}
  </div>;
}

function SearchBox({ value, change }: { value: string; change(query: string): void }) {
  return <label className="fc-search"><Search size={15} /><input aria-label="搜索干员" value={value} type="search"
    placeholder="名字 / 拼音 / 简称" onChange={e => change(e.target.value)} /></label>;
}

export type Filter = { query: string; bond: string; role: string };
export const allOperators = { query: '', bond: '', role: '' };
const roleLabels = { '': '全部职能', amp: '叠层增幅', battle: '战斗叠层', prep: '休整与招募' };

export function Recruit({ state, pick, hire = false, hand = false, bond }: {
  state: Formation; pick(id: string): void; hire?: boolean; hand?: boolean; bond?: string;
}) {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [selectedBond, setSelectedBond] = useState(bond ?? '');
  const [showBonds, setShowBonds] = useState(false);
  const stackFilter = state.tool === 'stacks' && !hire;
  const candidates = hire ? units.filter(u => !hasBond(u.charId, aegir) && matchesOperatorQuery(u.search, query, u.charId))
    : pool(state.tool, query, selectedBond, role, hand);
  const unavailable = hand ? [...state.team, ...state.reserve] : state.team;
  const available = candidates.filter(u => !unavailable.some(c => c.id === u.charId));
  const filtered = Boolean(query || role || selectedBond);
  return <>
    <div className="fc-row fc-recruit-bar">
      {hire && <span className="fc-inline">
        <TransferEquipmentSvg itemKey="变形同构体" size={30} />转职球 +
        <TransferEquipmentSvg itemKey={bondById.get(aegir)!.recipe!.name} size={30} />{bondById.get(aegir)!.recipe!.name}
      </span>}
      <SearchBox value={query} change={setQuery} />
      {stackFilter && <>
        <div className="fc-switch fc-recruit-roles" role="group" aria-label="叠层类型筛选">
          {Object.entries(roleLabels).map(([key, label]) =>
            <button type="button" key={key} aria-pressed={role === key} onClick={() => setRole(key)}>{label}</button>)}
        </div>
        <button type="button" aria-expanded={showBonds} aria-pressed={!!selectedBond} onClick={() => setShowBonds(v => !v)}>
          {selectedBond ? <><Emblem id={selectedBond} />{bondNames[selectedBond]}</> : <><ListFilter size={15} />全部盟约</>}
        </button>
      </>}
    </div>
    {stackFilter && showBonds && <div className="fc-recruit-bonds">
      <BondChoices current={selectedBond} choose={id => { setSelectedBond(id); setShowBonds(false); }} />
    </div>}
    <div className="fc-choices">{available.map(u => <button type="button" key={u.charId} onClick={() => pick(u.charId)}>
      <Avatar id={u.charId} />{u.name}
    </button>)}</div>
    {!available.length && <div className="fc-inline">
      <span>暂无符合条件的干员</span>
      {filtered && <button type="button" onClick={() => { setQuery(''); setRole(''); setSelectedBond(''); setShowBonds(false); }}>清除筛选</button>}
    </div>}
  </>;
}

type PoolProps = {
  state: Formation; selected?: Piece; filter: Filter; update(filter: Filter): void;
  select(id: string, bonus?: string): void; reserve(id: string): void;
  drag(e: DragEvent, id: string, source: 'board' | 'reserve' | 'pool'): void;
  dragSource: 'board' | 'reserve' | 'pool' | null;
  dropRetreat(): void;
  dropReserve(): void;
  open: OpenDialog; close(): void;
};

export function OperatorPool({
  state, selected, filter, update, drag, dragSource, dropRetreat, dropReserve, select, reserve, open, close,
}: PoolProps) {
  const [retreatOver, setRetreatOver] = useState(false);
  const [handOver, setHandOver] = useState(false);
  const stack = state.tool === 'stacks';
  const list = pool(state.tool, filter.query, filter.bond, filter.role);
  const canRetreat = dragSource === 'board' || dragSource === 'reserve';
  const canReserveDrop = stack && (dragSource === 'board' || dragSource === 'pool') && state.reserve.length < 9;
  const showRetreatOver = retreatOver && canRetreat;
  const showHandOver = handOver && canReserveDrop;
  const filterBonds = () => open('筛选盟约', <BondChoices current={filter.bond} choose={bond => {
    update({ ...filter, bond }); close();
  }} />);
  function card(id: string, hand?: Piece) {
    const deployed = state.team.filter(c => primary(c.id) === id);
    const held = state.reserve.some(c => c.id === id);
    const chosen = selected && primary(selected.id) === id ? selected : deployed[0];
    const key = hand ? id : chosen?.id ?? id;
    const detail = unit(id), name = operatorName(id);
    const status = hand ? `整备区 · ${hand.elite ? '精锐' : '普通'} · ${gearName(hand)}`
      : held ? '整备区' : deployed.length ? deployed.map(c => position(c.p)).join(' / ') : detail.high ? '远程' : '近战';
    return <button type="button" key={id} aria-label={`${name} · ${status}`} aria-pressed={selected?.id === key}
      title={`${name} · ${status} · ${detail.bonds.map(b => bondNames[b]).join(' / ')}`}
      draggable={!!hand || !chosen?.lock} onDragStart={e => drag(e, key, hand ? 'reserve' : 'pool')} onClick={() => select(key)}>
      <span className="fc-portrait" style={{ borderBottomColor: `var(--tier-${detail.tier})` }}>
        <Avatar id={id} />
        {!!hand?.elite && <ChevronsUp />}
        {!hand && (detail.pending ? <b>待适配</b> : held ? <b>备</b> : deployed.length > 1 ? <b>×2</b> : deployed.length === 1 && <Check />)}
      </span><span className="fc-op-name">{name}</span>
    </button>;
  }
  return <>
    {stack && <div className={`fc-hand${showHandOver ? ' is-drop-over' : ''}`}
      onDragOver={e => { if (canReserveDrop && e.dataTransfer.types.includes('application/x-fc-piece')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setHandOver(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHandOver(false); }}
      onDrop={e => { if (canReserveDrop) { e.preventDefault(); setHandOver(false); dropReserve(); } }}>
      <strong>整备区 {state.reserve.length}/9</strong>
      {state.reserve.map(c => card(c.id, c))}
      <IconButton icon={CirclePlus} label="添加手牌" disabled={state.reserve.length >= 9}
        onClick={() => open('添加手牌', <Recruit state={state} hand pick={id => { reserve(id); close(); }} />, true)} />
      {showHandOver && <span className="fc-drop-hint">松开放入整备区</span>}
    </div>}
    <div className={`fc-pool-zone${canRetreat ? ' is-retreat-ready' : ''}${showRetreatOver ? ' is-retreat-over' : ''}`}
      onDragOver={e => { if (canRetreat && e.dataTransfer.types.includes('application/x-fc-piece')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setRetreatOver(true); } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setRetreatOver(false); }}
      onDrop={e => { if (canRetreat) { e.preventDefault(); setRetreatOver(false); dropRetreat(); } }}>
      <div className="fc-bar">
        <h3>{stack ? '叠层' : '阿戈尔'}干员池</h3><small>{list.length} 名</small>
        {canRetreat && <span className="fc-drop-hint">{showRetreatOver ? '松开自动离场' : '拖到此处自动离场'}</span>}
        <SearchBox value={filter.query} change={query => update({ ...filter, query })} />
        {stack ? <button type="button" onClick={filterBonds}><ListFilter size={15} />{filter.bond ? bondNames[filter.bond] : '全部盟约'}</button> :
          <button type="button" onClick={() => open('转职上阵 · 阿戈尔', <Recruit state={state} hire pick={id => { select(id, aegir); close(); }} />, true)}>
            <CirclePlus size={15} />转职上阵</button>}
      </div>
      {stack && <div className="fc-switch fc-roles">{Object.entries(roleLabels).map(([role, label]) =>
        <button type="button" key={role} aria-pressed={filter.role === role} onClick={() => update({ ...filter, role })}>{label}</button>)}</div>}
      <div className="fc-roster" key={`${filter.query}/${filter.role}/${filter.bond}`}>
        {list.map(u => card(u.charId))}
        {!list.length && <div className="fc-inline">没有符合条件的干员 <button type="button" onClick={() => update(allOperators)}>清除筛选</button></div>}
      </div>
    </div>
  </>;
}

function Trait({ c, promote }: { c: Piece; promote?: () => void }) {
  const info = unit(c.id), [hp, atk, def, block] = info.panels[c.elite];
  return <>
    <div className="fc-inline"><Avatar id={c.id} />{info.tier} 阶 · {c.elite ? '精锐' : '普通'} · {info.bonds.map(id => bondNames[id]).join(' / ')} · {gearName(c)}</div>
    <p>生命 {hp} · 攻击 {atk} · 防御 {def} · 阻挡 {block}</p>
    <h3>普通</h3><p>{info.normalDesc}</p><h3>精锐</h3><p>{info.eliteDesc}</p>
    {promote && <div className="fc-actions"><button className="fc-primary" onClick={promote}><ChevronsUp size={16} />切换为精锐</button></div>}
    {info.pending && <p className="fc-warn">待适配机制未计入结果</p>}
  </>;
}

function Transfer({ state, c, equip, retire }: { state: Formation; c: Piece; equip(id: string): void; retire(): void }) {
  const held = state.reserve.includes(c);
  const external = !rosterMember(state, c.id, held);
  const choices = transferOptions(state.tool, c.id).map(b => {
    const id = b.bondId;
    const sim = simulate(editPiece(state, c.id, { bonus: id })), set = sim.sets[id];
    const active = c.bonus === id;
    const desc = held ? '整备区' : c.p === -1 ? '待部署' : set.forced ? '预设激活' : set.on ?
      `${sim.counts[id]} 人 · +${set.delta} 层` : `差 ${b.activeCount - sim.counts[id]} 人`;
    return { id, active, ready: set.on || active, desc, name: b.name, item: b.recipe!.name };
  }).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.id === state.bond) - Number(a.id === state.bond));
  const recipes = (items: typeof choices) => <div className="fc-recipes">{items.map(t =>
    <button key={t.id} aria-pressed={t.active} onClick={() => equip(t.id)}>
      <TransferEquipmentSvg itemKey={t.item} size={38} />
      <span><strong>{t.name}</strong><small>{t.item}</small></span><small>{t.desc}</small>
    </button>)}</div>;
  const rest = choices.filter(t => !t.ready);
  return <>
    <div className="fc-inline"><Avatar id={c.id} />原有盟约 · {unit(c.id).bonds.map(id => bondNames[id]).join(' / ')}</div>
    <div className="fc-row"><strong>{gearName(c)}{c.bonus && c.bonus !== orbOnly && ` · ${bondById.get(c.bonus)!.recipe!.name}`}</strong>
      {external ? <button disabled={c.lock} onClick={retire}>卸下并撤离</button> :
        <div className="fc-inline">
          <button aria-pressed={c.bonus === orbOnly} onClick={() => equip(orbOnly)}>
            <TransferEquipmentSvg itemKey="变形同构体" size={25} />仅带转职球</button>
          <button disabled={!equipped(c)} onClick={() => equip('')}><X size={14} />卸下</button>
        </div>}
    </div>
    {!external && <>
      <h3>转职球 + 配套装备</h3>{recipes(choices.filter(t => t.ready))}
      {!!rest.length && <details open={rest.length === choices.length}>
        <summary>更多配方 · {rest.length} 种</summary>{recipes(rest)}
      </details>}
    </>}
  </>;
}

function reserveStatus(c: Piece, state: Formation, sim: Simulation) {
  const rules = traits(c).filter(reserveTrigger);
  if (!rules.length && !c.elite && traits({ ...c, elite: 1 }).some(reserveTrigger)) return '精锐后在整备区生效';
  const affected = bondIds.filter(id => sim.sets[id].rows.some(row => row.source === c.id));
  if (affected.length) {
    const id = affected.includes(state.bond) ? state.bond : affected[0];
    const value = sim.sets[id].rows.reduce((sum, row) => sum + (row.source === c.id ? row.value : 0), 0);
    return `${bondNames[id]} +${value}${affected.length > 1 ? ` 等 ${affected.length} 项` : ''}`;
  }
  if (rules.some(r => r.event === 'GAIN')) return '仅获得时叠层';
  if (rules.some(r => r.kind === 'GAIN_BOND_LAYER_BY_REFRESH_CNT' && state.events.refresh < r.p.refresh_cnt)) return '需主动刷新';
  if (rules.length) return '暂无已激活的目标盟约';
  const counted = bonds.find(b => b.countsReserve && belongs(c, b.bondId));
  const effect = unit(c.id).roles.length ? '叠层特质需上场' : '特质不叠层';
  return counted ? `${effect} · 计入${counted.name}` : effect;
}

export function Inspector({ state, c, patch, remove, select, open, close, reserve, sim, bite }: {
  state: Formation; c: Piece; patch(p: Parameters<typeof editPiece>[2]): void; remove(): void;
  select(id: string): void; open: OpenDialog; close(): void; reserve(): void; sim: Simulation; bite(index: number): void;
}) {
  const field = c.p >= 0, held = state.reserve.some(t => t.id === c.id);
  const other = c.id === primary(c.id) ? c.id + ':2' : primary(c.id);
  const alternate = [...state.team, ...state.reserve].find(t => t.id === other);
  const first = sim.marks.findIndex(m => m.from === c.id);
  const transfer = () => open(`${operatorName(c.id)} · 转职`, <Transfer state={state} c={c}
    equip={bonus => { patch({ bonus }); close(); }} retire={() => { remove(); close(); }} />, true);
  const promote = held && !c.elite ? () => patch({ elite: 1 }) : undefined;
  return <div className={`fc-inspector${held ? ' fc-held' : ''}`}>
    <button className="fc-who" onClick={() => open(`${operatorName(c.id)} · 特质`, <Trait c={c} promote={promote} />)} title="干员特质">
      <Avatar id={c.id} /><span><strong>{operatorName(c.id)}</strong>
        <small>{field ? position(c.p) : held ? '整备区' : '待部署'} · {gearName(c)}</small></span><Info size={14} />
    </button>
    <div className="fc-switch" role="group" aria-label="干员品阶">{([0, 1] as const).map(elite =>
      <button key={elite} aria-pressed={c.elite === elite} onClick={() => patch({ elite })}>{elite ? '精锐' : '普通'}</button>)}</div>
    {held && <span className="fc-hand-status" role="status">{reserveStatus(c, state, sim)}</span>}
    {!held && <div className="fc-switch">{arrows.map((icon, d) => <IconButton key={d} icon={icon} label={directions[d]}
      disabled={c.lock} aria-pressed={c.d === d} onClick={() => patch({ d: d as Piece['d'] })} />)}</div>}
    <button onClick={transfer} aria-label="转职" title={gearName(c)} aria-pressed={equipped(c)}>
      <TransferEquipmentSvg itemKey="变形同构体" size={22} />转职</button>
    {field && <IconButton label={c.lock ? '解锁站位与朝向' : '锁定站位与朝向'} icon={c.lock ? LockKeyhole : LockKeyholeOpen}
      aria-pressed={c.lock} onClick={() => patch({ lock: !c.lock })} />}
    <IconButton icon={field ? ArrowDownToLine : X} label={field ? '撤下干员' : held ? '移出整备区' : '取消部署'}
      disabled={c.lock} onClick={remove} />
    {state.tool === 'stacks' && <>
      {field && copies.has(primary(c.id)) && <button onClick={() => select(other)}>
        {alternate ? `切换至${alternate.p < 0 ? '整备区' : position(alternate.p)}` : '部署第二名'}</button>}
      {!field && !held && <button disabled={state.reserve.length >= 9} onClick={reserve}>放入整备区</button>}
      {traits(c).some(t => t.event === 'GAIN') && <label><input type="checkbox" checked={c.gained}
        onChange={e => patch({ gained: e.target.checked })} />本回合获得</label>}
    </>}
    {state.tool === 'aegir' && field && (first < 0 ? <small>无吞噬目标</small> :
      <button onClick={() => bite(first)}>吞噬 → {operatorName(sim.marks[first].to)}</button>)}
  </div>;
}
