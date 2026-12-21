import { useState, type ComponentProps, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus, type LucideIcon } from 'lucide-react';
import { bondById, bondNames, converted, equipped, maps, unit, type Formation, type Phase, type Piece } from './catalog';

export const names = { stacks: '叠层计算器', aegir: '阿戈尔计算器' };
export const directions = ['朝上', '朝右', '朝下', '朝左'];
export const arrows = [ArrowUp, ArrowRight, ArrowDown, ArrowLeft];
export const mapName = (code: string) => maps.find(m => m.code === code)!.name;
export const operatorName = (id: string) => unit(id).name + (id.endsWith(':2') ? ' Ⅱ' : '');
export const gearName = (c: Piece) => converted(c) ? `${bondNames[c.bonus]}转职` : equipped(c) ? '仅带转职球' : '未装备';
export const format = (v: number) => v.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export type OpenDialog = (title: string, body: ReactNode, wide?: boolean) => void;
export type Apply = (state: Formation) => void;

export function IconButton({ label, icon: Icon, ...props }: ComponentProps<'button'> & { label: string; icon: LucideIcon }) {
  return <button type="button" className="fc-icon" aria-label={label} title={label} {...props}><Icon size={16} /></button>;
}

export function Avatar({ id }: { id: string }) {
  return <img className="fc-avatar" src={unit(id).avatarUrl} loading="lazy" decoding="async" alt="" draggable={false} />;
}

export function Emblem({ id }: { id: string }) {
  return <img className="fc-emblem" src={bondById.get(id)!.imageUrl} loading="lazy" decoding="async" alt="" draggable={false} />;
}

export function Stepper({ label, value, min = 0, max = 999, set }: {
  label: string; value: number; min?: number; max?: number; set(value: number): void;
}) {
  const [draft, setDraft] = useState<string>();
  function commit() {
    if (draft === undefined) return;
    const next = draft === '' ? value : Math.min(max, Math.max(min, Math.trunc(Number(draft))));
    if (next !== value) set(next);
    setDraft(undefined);
  }
  return <div className="fc-step">
    <IconButton icon={Minus} label={`减少${label}`} disabled={value <= min} onClick={() => set(value - 1)} />
    <input type="number" aria-label={label} min={min} max={max} step={1} value={draft ?? value}
      onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    <IconButton icon={Plus} label={`增加${label}`} disabled={value >= max} onClick={() => set(value + 1)} />
  </div>;
}

export function PhaseButtons({ phase, change }: { phase: Phase; change(phase: Phase): void }) {
  return <div className="fc-switch">{([1, 0] as const).map(p =>
    <button key={p} aria-pressed={phase === p} onClick={() => change(p)}>{p ? '中途' : '首领'}</button>)}</div>;
}

export function Confirm({ text, accept, cancel, disabled = false }: {
  text: string; accept(): void; cancel(): void; disabled?: boolean;
}) {
  return <div className="fc-actions">
    <button onClick={cancel}>取消</button><button className="fc-primary" disabled={disabled} onClick={accept}>{text}</button>
  </div>;
}
