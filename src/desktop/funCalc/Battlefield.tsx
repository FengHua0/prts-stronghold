import { useState, type DragEvent } from 'react';
import { Check, ChevronsUp, LockKeyhole, Plus, Shield, Swords, X } from 'lucide-react';
import official from '../../data/officialBattlefields.json';
import { TransferEquipmentSvg } from '../../components/StrongholdSvgIcons';
import { deployable, fieldAt, maps, position, converted, equipped, type Formation, type Piece } from './catalog';
import { stateAt } from './formations';
import { biteGrowth, simulate, standing, type Simulation } from './engine';
import { Avatar, Emblem, PhaseButtons, arrows, directions, gearName, operatorName, type Apply } from './controls';

// 官方 20 张底图的上下边平行。按透视深度投影格线，裁去棋盘外沿的空景，不拉伸原图。
function layout(quad: number[][]) {
  const [[tl, top], [tr], [br, bottom], [bl]] = quad;
  const ratio = (tr - tl) / (br - bl);
  const left = bl - 32, width = br - bl + 64, height = bottom - top + 54;
  const x = (px: number) => `${(px - left) / width * 100}%`;
  const y = (py: number) => `${(py - top + 32) / height * 100}%`;
  function point(col: number, row: number) {
    const t = row * ratio / (4 - row + row * ratio);
    const a = tl + (bl - tl) * t, b = tr + (br - tr) * t;
    return [a + (b - a) * col / 10, top + (bottom - top) * t];
  }
  function tile(p: number) {
    const col = p % 10, row = Math.floor(p / 10);
    const [a, y0] = point(col, row), [b] = point(col + 1, row);
    const [c, y1] = point(col + 1, row + 1), [d] = point(col, row + 1);
    const min = Math.min(a, d), span = Math.max(b, c) - min;
    const pct = (px: number) => `${(px - min) * 100 / span}%`;
    return {
      left: x(min), top: y(y0), width: `${span * 100 / width}%`, height: `${(y1 - y0) * 100 / height}%`,
      clipPath: `polygon(${pct(a)} 0, ${pct(b)} 0, ${pct(c)} 100%, ${pct(d)} 100%)`,
    };
  }
  return {
    tile, aspectRatio: `${width} / ${height}`,
    media: { left: x(0), top: y(0), width: `${official.imageWidth * 100 / width}%`, height: `${official.imageHeight * 100 / height}%` },
    column: (i: number) => ({ left: x(point(i + .5, 0)[0]), top: y(top - 15) }),
    row: (i: number) => { const [px, py] = point(0, i + .5); return { left: x(px - 16), top: y(py) }; },
  };
}

const terrain: Record<string, string> = {
  ground: '地面', high: '高台', special: '特殊地形', blueGate: '防御点', redGate: '入侵点', box: '障碍', hole: '落穴',
};
type Interaction = {
  selected?: Piece;
  sim: Simulation;
  click(p: number): void;
  drag(e: DragEvent, id: string, source: 'board' | 'reserve' | 'pool'): void;
  drop(p: number): void;
};

export function Battlefield({ state, controls }: { state: Formation; controls?: Interaction }) {
  const field = fieldAt(state.map, state.phase);
  const view = layout(field.quad);
  const [hover, setHover] = useState<number>();
  const selected = controls?.selected?.id;
  const chain = controls?.sim.marks.filter(m => m.from === selected).map(m => m.to) ?? [];
  return <div className={`fc-field${controls ? '' : ' fc-mini'}`} style={{ aspectRatio: view.aspectRatio }}
    onDragLeave={() => setHover(undefined)} onDragEnd={() => setHover(undefined)}>
    <img src={field.imageUrl} alt="" loading="lazy" decoding="async" draggable={false} style={view.media} />
    {controls && <>
      {Array.from('ABCDEFGHIJ', (letter, i) => <span key={letter} style={view.column(i)}>{letter}</span>)}
      {[1, 2, 3, 4].map(n => <span key={n} style={view.row(n - 1)}>{n}</span>)}
    </>}
    {field.tiles.map((kind, p) => {
      const c = state.team.find(t => t.p === p);
      const step = c ? chain.indexOf(c.id) + 1 : 0;
      const label = [position(p), terrain[kind], c && `${c.elite ? '精锐' : '普通'}${operatorName(c.id)}`,
        c && directions[c.d], c && gearName(c), c?.lock && '已锁定'].filter(Boolean).join(' · ');
      const className = `fc-cell fc-${kind}${step ? ' fc-target' : ''}${hover === p ? ' fc-drop' : ''}`;
      const style = view.tile(p);
      const Arrow = c && arrows[c.d];
      const body = c && Arrow ? <span className={`fc-token${c.elite ? ' fc-elite' : ''}`}>
        <Avatar id={c.id} />
        <Arrow className="fc-arrow" strokeWidth={3} />
        {controls && <>
          {c.lock ? <LockKeyhole className="fc-rank" /> : !!c.elite && <ChevronsUp className="fc-rank" />}
          {!!step && <b>{step}</b>}
          {equipped(c) && <span className="fc-equipped">{converted(c) ? <Emblem id={c.bonus} />
            : <TransferEquipmentSvg itemKey="变形同构体" size={15} />}</span>}
        </>}
      </span> : null;
      if (!controls || !deployable(kind)) return <div key={p} style={style} title={label} className={className}>
        {body || (kind === 'blueGate' ? <Shield /> : kind === 'redGate' ? <Swords /> : kind === 'box' ? <X /> : null)}
      </div>;
      return <button key={p} className={className} style={style} aria-label={label} title={label}
        data-position={position(p)} data-unit={c?.id} aria-pressed={!!c && c.id === selected}
        draggable={!!c && !c.lock} onDragStart={e => controls.drag(e, c!.id, 'board')}
        onClick={() => controls.click(p)}
        onDragOver={e => { if (!c?.lock && e.dataTransfer.types.includes('application/x-fc-piece')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setHover(p); } }}
        onDrop={e => { e.preventDefault(); setHover(undefined); controls.drop(p); }}>
        {body || <Plus />}
      </button>;
    })}
  </div>;
}

export function MapGallery({ state, apply }: { state: Formation; apply: Apply }) {
  const [phase, setPhase] = useState(state.phase);
  const choices = maps.map(map => {
    const next = stateAt(state, map.code, phase), sim = simulate(next), set = sim.sets[next.bond];
    const bite = state.tool === 'aegir';
    return { map, next, gain: bite ? biteGrowth(sim) : set.delta,
      summary: bite ? `存活 ${sim.results.filter(standing).length}/${sim.team.length}` : `回合末 ${set.end} 层` };
  });
  const current = choices.find(c => c.map.code === state.map)!;
  return <>
    <div className="fc-row"><strong>{state.title} · R{state.round}</strong><PhaseButtons phase={phase} change={setPhase} /></div>
    <div className="fc-gallery">{choices.map(({ map, next, gain, summary }) =>
      <button key={map.code} aria-pressed={map.code === state.map} onClick={() => apply(next)}>
        <span className="fc-row">{map.name}{map.code === state.map ? <Check size={15} /> :
          gain !== current.gain && <small>比当前{gain > current.gain ? '多' : '少'} {Math.abs(gain - current.gain)} 层</small>}</span>
        <Battlefield state={next} />
        <span className="fc-row">{summary}<b>+{gain} 层</b></span>
      </button>)}</div>
  </>;
}
