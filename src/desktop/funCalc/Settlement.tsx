import { useState } from 'react';
import { ArrowRight, ChevronDown, CircleHelp, SlidersHorizontal } from 'lucide-react';
import { useDesktopTheme } from '../desktopTheme';
import { contrastInkForHex } from '../prtsChartKit';
import {
  aegir, belongs, bondById, bondNames, effects, equipped, eventLimits, position, traits,
  type Events, type Formation,
} from './catalog';
import { comparePreset, project, rankedBonds, selectBondSlot, standing, survivalThreshold, type Combatant, type Simulation } from './engine';
import { editPiece, removePiece } from './formations';
import { Avatar, Emblem, IconButton, Stepper, format, operatorName, type Apply, type OpenDialog } from './controls';
import { BondChoices, Recruit } from './Operators';

const labels: Record<keyof Events, string> = {
  shop: '调度中心等级', refresh: '主动刷新次数', recruits: '本回合获得人数', spent: '本回合消耗资金',
  equipped: '装备人数', fallen: '倒地人数', kills: '乌萨斯击倒数', previous: '角峰此前触发次数',
};
const stages = { enter: '进入休整', rest: '休整结束', devour: '开战吞噬', fight: '战斗阶段' };
type Props = {
  state: Formation; sim: Simulation; apply: Apply; open: OpenDialog; close(): void;
  select(id: string): void; bite(index: number): void;
};

function Conditions({ state, apply, close }: Pick<Props, 'state' | 'apply' | 'close'>) {
  const [draft, setDraft] = useState(state);
  const owned = [...draft.team, ...draft.reserve].filter(c => traits(c).some(t => t.event === 'GAIN'));
  const gear = state.team.filter(equipped).length;
  return <form onSubmit={e => { e.preventDefault(); apply(draft); close(); }}>
    <div className="fc-events">{(Object.keys(labels) as (keyof Events)[]).map(key => {
      const [min, max] = eventLimits[key];
      return <label key={key}>{labels[key]}<input type="number" required min={min} max={max} step={1}
        defaultValue={state.events[key]} onChange={e => setDraft({ ...draft, events: { ...draft.events, [key]: e.target.valueAsNumber } })} /></label>;
    })}</div>
    {!!gear && <p>场上 {gear} 人已装备转职球，装备人数按两者较大值计算。</p>}
    {!!owned.length && <><h3>仅本回合获得</h3><div className="fc-inline">{owned.map(c =>
      <label key={c.id}><input type="checkbox" checked={c.gained}
        onChange={e => setDraft(editPiece(draft, c.id, { gained: e.target.checked }))} />
        <Avatar id={c.id} />{operatorName(c.id)}</label>)}</div></>}
    {!!state.reserve.length && <><h3>整备区 · {draft.reserve.length} / 9</h3><div className="fc-inline">
      {state.reserve.map(c => <label key={c.id}><input type="checkbox" checked={draft.reserve.some(t => t.id === c.id)}
        onChange={e => setDraft(e.target.checked ? { ...draft, reserve: [...draft.reserve, c] } : removePiece(draft, c.id))} />
        <Avatar id={c.id} />{operatorName(c.id)}</label>)}
    </div></>}
    <p>后续回合沿用以上条件，勾选的获得事件仅计入本回合。</p>
    <div className="fc-actions"><button type="button" onClick={close}>取消</button><button className="fc-primary">应用条件</button></div>
  </form>;
}

function Forecast({ state, sim }: Pick<Props, 'state' | 'sim'>) {
  const theme = useDesktopTheme();
  const values = project(state, state.bond, sim);
  const last = values.at(-1)!;
  const ink = contrastInkForHex(getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas'));
  const step = Math.min(72, 450 / values.length);
  return <>
    <div className="fc-bar"><h3>回合推演</h3><span>第 15 回合 <b>{last}</b> 层</span></div>
    <svg className="fc-forecast" data-theme={theme} viewBox="0 0 450 108" role="img"
      aria-label={values.map((v, i) => `R${state.round + i} ${v} 层`).join('，')}>
      {values.map((value, i) => {
        const height = 60 * value / Math.max(1, last);
        const x = 225 + (i - (values.length - 1) / 2) * step;
        return <g key={i} fill={ink} textAnchor="middle" fontSize="13">
          <title>第 {state.round + i} 回合 · {value} 层</title>
          <rect x={x - step * .31} y={81 - height} width={step * .62} height={height + 2}
            fill={i ? 'var(--fc-accent)' : 'var(--accent-endfield)'} opacity={i ? .72 : 1} />
          <text x={x} y={75 - height} fontWeight="700">{value}</text>
          <text x={x} y={100}>R{state.round + i}</text>
        </g>;
      })}
    </svg>
  </>;
}

function Sources({ state, sim, select, open }: Props) {
  const set = sim.sets[state.bond];
  const clipped = set.delta < set.enter + set.rest + set.devour + set.fight;
  return <>
    <div className="fc-bar"><h3>叠层来源{clipped && '（封顶前）'}</h3><small>{set.rows.length} 项</small></div>
    {set.rows.map(({ source, value, phase, note }, i) => {
      const global = bondById.get(source);
      const owner = sim.unit(source);
      return <button key={i} className="fc-line fc-source" aria-pressed={source === state.focus}
        onClick={() => global ? open(`${global.name} · 盟约`, <p>{global.formula}</p>) : select(source)}>
        <i style={{ width: `${value / set.rows[0].value * 100}%` }} />
        {global ? <Emblem id={source} /> : <Avatar id={source} />}
        <span>{global ? global.name : operatorName(source)}<small>
          {!global && `${owner ? position(owner.c.p) : '整备区'} · `}{stages[phase]}
        </small></span>
        <span>{note}</span><b>+{value}</b>
      </button>;
    })}
    {!set.rows.length && <p>本回合没有新增层数</p>}
  </>;
}

const status = (u: Combatant) => u.substitute ? '替身' : u.revived ? '复活' : standing(u) ? '存活' : '倒地';
function Member({ u }: { u: Combatant }) {
  return <span className="fc-member"><Avatar id={u.id} /><span>{operatorName(u.id)}<small>{position(u.c.p)}</small></span></span>;
}

export function BiteDetail({ sim, index, adjust }: { sim: Simulation; index: number; adjust(n: number): void }) {
  const mark = sim.marks[index], from = sim.unit(mark.from)!, to = sim.unit(mark.to)!;
  const set = sim.sets[aegir], threshold = survivalThreshold(to, set.open), canGrow = belongs(to.c, aegir);
  return <>
    <div className="fc-inline"><Member u={from} /><ArrowRight size={16} /><Member u={to} /><b>{status(to)}</b></div>
    <dl className="fc-info">
      <dt>开战生命</dt><dd>{format(to.maxHP)}</dd>
      <dt>实际承受物伤</dt><dd>{format(to.damage)} × {to.hits}</dd>
      <dt>倒地后取消的标记</dt><dd>{to.targeted - to.hits} 次</dd>
      <dt>结算生命</dt><dd>{to.substitute ? '切换替身' : format(Math.max(0, to.hp))}</dd>
      {canGrow && <><dt>不倒地所需开战层数</dt><dd>{threshold > 999 ? '超过上限' : `${threshold} 层`}</dd></>}
      <dt>本次继承攻击 / 阻挡</dt><dd>+{format(to.baseAtk)} / +{to.rawBlock}</dd>
      <dt>{operatorName(from.id)} · 最终攻击 / 阻挡</dt><dd>{format(from.atk)} / {from.block}</dd>
      <dt>本次叠层</dt><dd>+{mark.add} 层{mark.cancelled && ' · 伤害取消'}</dd>
    </dl>
    {from.revived && <p>复活后攻击与阻挡恢复至吞噬前。</p>}
    {canGrow && threshold > set.open && threshold <= 999 && <div className="fc-actions">
      <button className="fc-primary" onClick={() => adjust(threshold - set.enter - set.rest)}>调至开战 {threshold} 层</button>
    </div>}
  </>;
}

function Devour({ sim, state, bite, select }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { marks, results } = sim;
  return <>
    <div className="fc-bar"><h3>吞噬顺序</h3><small>基础物伤 {format(effects.egirShip.damage_value)}</small>
      {marks.length > 3 && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : `全部 ${marks.length} 条`}<ChevronDown size={13} /></button>}</div>
    {!marks.length && <p>朝向前方没有吞噬目标</p>}
    {marks.slice(0, expanded ? marks.length : 3).map((m, i) => {
      const to = sim.unit(m.to)!;
      return <button className="fc-line fc-bite" key={i} aria-pressed={m.from === state.focus} onClick={() => bite(i)}>
        <small>{String(i + 1).padStart(2, '0')}</small><Member u={sim.unit(m.from)!} /><ArrowRight size={14} /><Member u={to} />
        <b>+{m.add} 层</b><span>{m.cancelled ? '已取消' : m.hp! > 0 ? '存活' : status(to)}
          <small>{m.cancelled ? '目标已倒地' : m.hp! > 0 ? `余 ${format(m.hp!)}` : `缺 ${format(Math.floor(-m.hp!) + 1)}`}</small>
        </span>
      </button>;
    })}
    <div className="fc-bar"><h3>吞噬后面板</h3><small>{state.team.some(equipped) ? '含已装备属性' : '无装备'}</small></div>
    <div className="fc-stats"><span>干员</span><span>剩余生命</span><span>攻击</span><span>阻挡</span><span>状态</span></div>
    {[...results].sort((a, b) => b.atk - a.atk).map(u =>
      <button key={u.id} className="fc-line fc-stats" aria-pressed={u.id === state.focus} onClick={() => select(u.id)}>
        <Member u={u} /><span>{format(Math.max(0, u.hp))}</span><b>{format(u.atk)}</b><span>{u.block}</span>
        <span className={standing(u) ? '' : 'fc-warn'}>{status(u)}</span>
      </button>)}
  </>;
}

function BondBar({ state, sim, apply, open, close, ranked }: Props & { ranked: string[] }) {
  const [slots, setSlots] = useState(ranked);
  const visible = selectBondSlot(slots, state.bond);
  function pick(bond: string) {
    if (bond === state.bond) { close(); return; }
    setSlots(selectBondSlot(visible, bond));
    apply({ ...state, bond });
  }
  return <div className="fc-bonds">
    {visible.map(k => <button key={k} aria-pressed={state.bond === k} onClick={() => pick(k)}>
      <Emblem id={k} /><span>{bondNames[k]}<small>{sim.counts[k]}{sim.sets[k].on ? ' 人' : ` / ${bondById.get(k)!.activeCount}`}</small></span>
    </button>)}
    <button aria-label="全部叠层盟约" onClick={() => open('叠层盟约', <BondChoices current={state.bond} sim={sim} choose={pick} />)}>
      全部<ChevronDown size={13} /></button>
  </div>;
}

export function Settlement(props: Props) {
  const { sim, state, apply, open, close, select } = props;
  const stack = state.tool === 'stacks', id = state.bond, bond = bondById.get(id)!, set = sim.sets[id];
  const ref = stack && comparePreset(state, id, set);
  const ranked = stack && rankedBonds(sim);
  const egir = effects.egirShip;
  return <section className="fc-results" aria-label={stack ? '叠层结算' : '吞噬结算'}>
    <div className="fc-bar"><h3>{stack ? '叠层结算' : '吞噬结算'}</h3>
      <IconButton icon={CircleHelp} label="盟约详情" onClick={() => open(`${bond.name} · 盟约`, <>
        <div className="fc-inline"><Emblem id={id} />{bond.activeCount} 名激活</div><p>{bond.formula}</p></>)} />
      {stack ? <button onClick={() => open('回合条件', <Conditions {...props} />)}><SlidersHorizontal size={14} />回合条件</button>
        : <span className="fc-inline"><Emblem id={id} />阿戈尔 {sim.counts[id]} 人
          {set.on && <b>开战生命 +{format((egir.base_max_hp + egir.max_hp_per_stack * set.open) * 100)}%</b>}</span>}
    </div>
    {!!sim.pending.length && <p className="fc-warn">{sim.pending.map(operatorName).join('、')}：待适配机制未计入结果</p>}
    {ranked && <BondBar key={ranked.join(':')} {...props} ranked={ranked} />}
    <div className="fc-summary">
      <div className="fc-row">
        <div aria-live="polite">{stack ? <>
          <small>{bond.name} · 第 {state.round} 回合末{set.forced ? ' · 预设激活' : ''}</small>
          <span className="fc-total"><strong>{set.end}</strong> 层 <b>+{set.delta}</b></span>
        </> : <div className="fc-inline">
          <span className="fc-total"><small>开战 · 吞噬前</small><strong>{set.open}</strong></span><ArrowRight size={20} />
          <span className="fc-total"><small>吞噬后</small><strong>{set.afterBite}</strong> 层</span>
        </div>}</div>
        <div><small>当前层数 · 休整前</small>
          <Stepper label="当前回合层数" value={set.start} set={value => apply({ ...state, base: { ...state.base, [id]: value } })} /></div>
      </div>
      {!set.on && <div className="fc-row"><span>{bond.name}未激活 · 还需 {bond.activeCount - sim.counts[id]} 名不同干员</span>
        <button onClick={() => open(`选择${bond.name}干员`, <Recruit state={state} bond={id} pick={key => { select(key); close(); }} />)}>选择干员</button>
      </div>}
      <div className="fc-phases">
        <span>进入休整<b>+{set.entered - set.start}</b></span><span>休整结束<b>+{set.open - set.entered}</b></span>
        {!stack && <span>吞噬<b>+{set.afterBite - set.open}</b></span>}
        <span>战斗中<b>+{set.end - set.afterBite}</b></span><span>回合末<b>{set.end}</b></span>
      </div>
      {set.end === 999 && <small>已达 999 层上限</small>}
      {!!set.temp && <p>临时 +{set.temp} 层 · 下回合转为固定 {set.convert} 层</p>}
      {ref && <div className="fc-reference">策略对照 · {ref.name} → {operatorName(ref.target)} +{ref.extra}
        <b>本轮 {ref.end} 层 · R15 {ref.last} 层</b></div>}
      {stack ? Object.entries(set.skillTargets).map(([key, times]) =>
        <span className="fc-cast" key={key}>{operatorName(key)} 开技 <b>{times}</b> 次</span>) :
        <div className="fc-row"><span>吞噬 {sim.marks.filter(m => !m.cancelled).length} 次</span>
          <span>存活 {sim.results.filter(standing).length} / {sim.results.length}</span>
          {sim.counts[id] >= egir.power_bond_char_cnt && <span>复活 {sim.results.filter(u => u.revived).length} / {egir.max_free_respawn_cnt}</span>}
        </div>}
    </div>
    {stack ? <><Sources {...props} /><Forecast {...props} /></> : <Devour {...props} />}
  </section>;
}
