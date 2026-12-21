import {
  aegir, belongs, bondById, bondIds, byBond, converted, effects, traits, unit,
  type Direction, type Formation, type Piece, type Reference,
} from './catalog';
import { frontPosition, target } from './formations';
import { presetById } from './presets';
import { applyRules, limit, type BondSet } from './rules';

export const scopeNote = '理论叠满 · 主结果仅计算基础叠层，不含策略技能加成';
export interface Bite {
  from: string;
  to: string;
  add: number;
  cancelled?: boolean;
  hp?: number;
}

function resolveBites(team: Piece[]): Bite[] {
  const marks: Bite[] = [];
  const order = (a: Piece, b: Piece) => (a.p % 10 - b.p % 10) || a.p - b.p;
  for (const first of team.filter(c => belongs(c, aegir)).sort(order)) {
    let from = first;
    const trail = new Set<string>();
    while (belongs(from, aegir)) {
      trail.add(from.id);
      const to = target(from, team);
      if (!to || trail.has(to.id) || marks.some(m => m.from === to.id && m.to === first.id)) break;
      const firstHit = !marks.some(m => m.to === to.id);
      marks.push({ from: first.id, to: to.id, add: firstHit ? unit(to.id).tier : 0 });
      from = to;
    }
  }
  return marks;
}

function combatant(c: Piece, sets: Record<string, BondSet>) {
  const [hp, baseAtk, def, baseBlock] = unit(c.id).panels[c.elite];
  const gear = converted(c) ? bondById.get(c.bonus)!.recipe : null;
  const egir = effects.egirShip, support = effects.deputShip;
  const boost = belongs(c, aegir) && sets.egirShip.on ? egir.base_max_hp + sets.egirShip.open * egir.max_hp_per_stack : 0;
  const guard = sets.deputShip.on ? support.base_def + support.def_per_stack * sets.deputShip.open : 0;
  const defense = def * (1 + guard + (gear?.def ?? 0)), maxHP = hp * (1 + boost + (gear?.hp ?? 0));
  const damage = Math.max(egir.damage_value * .05, egir.damage_value - defense);
  const atk = baseAtk * (1 + (gear?.atk ?? 0)), block = baseBlock + (gear?.block ?? 0);
  return { id: c.id, c, hp: maxHP, maxHP, damage, atk, block, baseAtk, rawAtk: atk, rawBlock: block,
    hits: 0, targeted: 0, revived: false, substitute: false };
}
export type Combatant = ReturnType<typeof combatant>;
export const standing = (u: Combatant) => u.hp > 0 || u.substitute;
export function survivalThreshold(u: Combatant, open: number) {
  const step = unit(u.id).panels[u.c.elite][0] * effects.egirShip.max_hp_per_stack;
  return Math.max(0, Math.floor((u.damage * u.targeted - u.maxHP) / step + 1e-7) + 1 + open);
}

// 默认不计策略。对照行显式传入目标和策略，不能改变主结果。
export function simulate(state: Formation, reference?: Reference) {
  const { team, sets, counts, add, upgrades } = applyRules(state, reference);
  const marks = sets.egirShip.on ? resolveBites(team) : [];
  if (marks.length) add(aegir, 'devour', aegir, `战斗开始时吞噬 · ${new Set(marks.map(m => m.to)).size} 人`,
    marks.reduce((sum, m) => sum + m.add, 0));
  for (const set of Object.values(sets)) {
    set.entered = limit(set.start + set.enter);
    set.open = limit(set.entered + set.rest);
    set.afterBite = limit(set.open + set.devour);
    set.end = limit(set.afterBite + set.fight);
    set.delta = set.end - set.start;
    set.rows.sort((a, b) => b.value - a.value);
  }
  const results = team.map(c => combatant(c, sets));
  const lookup = new Map(results.map(u => [u.id, u]));
  const fallen: Combatant[] = [];
  let remaining = 999 - sets.egirShip.open;
  for (const mark of marks) {
    const from = lookup.get(mark.from)!, to = lookup.get(mark.to)!;
    // 先继承基础攻击和实际阻挡。倒地取消后续伤害，不撤销已建立的属性链。
    from.atk += to.baseAtk;
    from.block += to.rawBlock;
    mark.add = Math.min(remaining, mark.add);
    remaining -= mark.add;
    to.targeted++;
    if (to.hp <= 0) { mark.cancelled = true; continue; }
    to.hp -= to.damage;
    to.hits++;
    mark.hp = to.hp;
    if (to.hp <= 0 && belongs(to.c, aegir)) {
      if (to.id === 'char_1023_ghost2') to.substitute = true;
      else fallen.push(to);
    }
  }
  if (counts.egirShip >= effects.egirShip.power_bond_char_cnt) {
    for (const u of fallen.slice(0, effects.egirShip.max_free_respawn_cnt)) {
      u.hp = u.maxHP;
      u.revived = true;
      u.atk = u.rawAtk;
      u.block = u.rawBlock;
    }
  }
  const pending = [...team, ...state.reserve].filter(c => unit(c.id).pending).map(c => c.id);
  return { team, counts, sets, marks, results, unit: (id: string) => lookup.get(id), upgrades, pending };
}
export type Simulation = ReturnType<typeof simulate>;
export const biteGrowth = (sim: Simulation) => sim.sets.egirShip.afterBite - sim.sets.egirShip.open;

export function rankedBonds({ sets, counts }: Simulation) {
  return bondIds.filter(id => id !== aegir).sort((a, b) =>
    Number(sets[b].on) - Number(sets[a].on) || counts[b] - counts[a]
    || Number(sets[b].delta > 0) - Number(sets[a].delta > 0)).slice(0, 4);
}

// 选中已展示的盟约不换位；从「全部」选入的盟约留在末槽，直到再次替换。
export function selectBondSlot(slots: string[], id: string) {
  return slots.includes(id) ? slots : [...slots.slice(0, -1), id];
}

export function project(state: Formation, bond = state.bond, sim = simulate(state), reference?: Reference) {
  const values = [sim.sets[bond].end];
  const clearGain = (c: Piece) => c.gained ? { ...c, gained: false } : c;
  const team = state.team.map(clearGain), reserve = state.reserve.map(clearGain);
  for (let round = state.round + 1; round <= 15; round++) {
    const base = byBond(id => limit(sim.sets[id].end + sim.sets[id].convert));
    const previous = sim.upgrades.char_199_yak ?? state.events.previous;
    state = { ...state, round, base, team, reserve, events: { ...state.events, previous } };
    sim = simulate(state, reference);
    values.push(sim.sets[bond].end);
  }
  return values;
}

export function comparePreset(state: Formation, bond = state.bond, base = simulate(state).sets[bond]) {
  const ref = presetById.get(state.preset)!.reference;
  if (!ref || !base.on || base.end === 999 || !state.team.some(c => c.id === ref.target)) return null;
  const sim = simulate(state, ref), end = sim.sets[bond].end;
  if (end === base.end) return null;
  return { ...ref, end, extra: end - base.end, last: project(state, bond, sim, ref).at(-1)! };
}

function directionMatters(c: Piece) {
  return traits(c).some(({ p, kind }) => 'dir' in p || kind === 'boost' && p.range_id === '1-1' || kind === 'battle' && p.bond_range_id
    || kind === 'give' && !p.check_bond_id || kind.startsWith('TRIGGER') || kind === 'FRONT_SAME_EFFECT_PREP_FIN');
}

// 固定站位，同样的前后目标只枚举一次。收益相同时选转向数最少的方案。
export function optimize(state: Formation) {
  const metric = (sim: Simulation) => state.tool === 'stacks' ? sim.sets[state.bond].end
    : sim.results.filter(u => standing(u) && belongs(u.c, aegir)).reduce((n, u) => n + u.atk, 0);
  const before = metric(simulate(state));
  const team = state.team.map(c => ({ ...c }));
  const movable = team.filter(c => !c.lock && (belongs(c, aegir) || state.tool === 'stacks' && directionMatters(c)));
  const options = movable.map(c => {
    const seen = new Set<string>();
    return [...new Set<Direction>([c.d, 0, 1, 2, 3])].filter(d => {
      const front = frontPosition(c.p, d);
      const cells = state.tool === 'aegir' ? [front] : [front, front >= 0 ? frontPosition(front, d) : -1, frontPosition(c.p, (d + 2) % 4)];
      const key = cells.map(p => team.find(t => t.p === p)?.id).join(':');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  let best = before, least = Infinity, result = state;
  function visit(j: number, changes: number) {
    if (j === movable.length) {
      const score = metric(simulate({ ...state, team }));
      if (score > best || (score === best && score > before && changes < least)) {
        result = { ...state, team: team.map(c => ({ ...c })) };
        best = score;
        least = changes;
      }
      return;
    }
    const c = movable[j], initial = c.d;
    for (const d of options[j]) {
      c.d = d;
      visit(j + 1, changes + Number(d !== initial));
    }
    c.d = initial;
  }
  visit(0, 0);
  return { before, best, result, edits: result.team.filter((c, i) => c.d !== state.team[i].d) };
}
