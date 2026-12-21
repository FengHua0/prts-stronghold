import {
  active, belongs, bondById, bondIds, byBond, classify, effects, equipped, position, reserveTrigger, traits, unit,
  type BattleParams, type Formation, type Piece, type Reference, type Rule,
} from './catalog';
import { frontPosition, target } from './formations';
import { presetById } from './presets';

type Stage = 'enter' | 'rest' | 'devour' | 'fight';
type Contribution = { source: string; note: string; value: number; phase: Stage };
export interface BondSet {
  on: boolean; forced: boolean; start: number; enter: number; rest: number; devour: number; fight: number;
  temp: number; convert: number; skillTargets: Record<string, number>; rows: Contribution[];
  entered: number; open: number; afterBite: number; end: number; delta: number;
}
export const limit = (n: number) => Math.min(999, Math.max(0, Math.trunc(n)));
const price = (c: Piece) => unit(c.id).price[c.elite];
const restTraits = (c: Piece) => c.p < 0 ? traits(c).filter(reserveTrigger) : traits(c);
const recipients = (c: Piece, ids?: string) => !ids || ids === 'SELF'
  ? bondIds.filter(id => belongs(c, id)) : ids.split(',').filter(id => bondById.has(id));
const near = (a: Piece, b: Piece) =>
  Math.max(Math.abs(a.p % 10 - b.p % 10), Math.abs(Math.floor(a.p / 10) - Math.floor(b.p / 10))) === 1;

function context(state: Formation, reference?: Reference) {
  const { team, reserve: hand } = state;
  const counts = classify(team, hand), preset = presetById.get(state.preset)!;
  const sets = byBond<BondSet>(id => {
    const enabled = active(id, counts);
    // 谢拉格仇白预设要求转职与搭档同时在场，卸下或撤人即按正常人数计算。
    const forced = !enabled && id === preset.bond && !!preset.partner
      && team.some(c => c.id === preset.focus && c.bonus === id) && team.some(c => c.id === preset.partner);
    return { on: enabled || forced, forced, start: state.base[id], enter: 0, rest: 0, devour: 0, fight: 0, temp: 0,
      convert: 0, skillTargets: {}, rows: [], entered: 0, open: 0, afterBite: 0, end: 0, delta: 0 };
  });
  function add(id: string, phase: Stage, source: string, note: string, value: number, unconditional = false) {
    const set = sets[id];
    if ((!set.on && !unconditional) || value === 0) return;
    set[phase] += value;
    const old = set.rows.find(r => r.source === source && r.phase === phase && r.note === note);
    if (old) old.value += value;
    else set.rows.push({ source, note, value, phase });
  }
  return { state, team, hand, counts, sets, add, reference };
}
type Context = ReturnType<typeof context>;

function restEffects({ state, team, hand, sets, counts, add, reference }: Context) {
  const e = state.events, owned = [...team, ...hand];
  const upgrades: Record<string, number> = {};
  const newCount = Math.max(e.recruits, owned.filter(c => c.gained).length);
  const current = (id: string) => sets[id].start + sets[id].enter + sets[id].rest;
  function recruit(c: Piece, stage: Stage, label: string) {
    const times = sets.investShip.on
      ? effects.investShip.filter(p => p.layer <= current('investShip')).at(-1)!.count : 1;
    for (let n = 0; n < times; n++) for (const r of restTraits(c)) if (r.event === 'GAIN') apply(c, r, stage, label);
  }
  function apply(c: Piece, { kind, p, event }: Rule, stage: Stage, label: string) {
    function send(who: Piece, ids: string | undefined, amount: number) {
      for (const id of recipients(who, ids)) add(id, stage, c.id, label, amount, event === 'GAIN');
    }
    switch (kind) {
      case 'ADD_BOND': case 'ADD_BOND_CHESS_ALL': return send(c, p.bond, p.count);
      case 'ADD_BOND_POSITION': case 'ADD_BOND_POSITION_COUNT_SELL_PRICE': {
        const neighbour = target(c, team, p.dir === 'behind');
        const targets = neighbour ? [c, neighbour] : [c];
        for (const id of bondIds) {
          const hits = targets.filter(t => belongs(t, id));
          const amount = hits.reduce((n, t) => n + ('multi' in p ? p.multi * price(t) : p.count), 0);
          add(id, stage, c.id, `${label} · ${hits.map(t => t === c ? '自身' : position(t.p)).join('、')}`, amount);
        }
        return;
      }
      case 'ADD_BOND_METHOD': {
        const factors = {
          shoplv: e.shop, round_gain_char: newCount, hand_count: hand.length,
          same_row: team.filter(t => Math.floor(t.p / 10) === Math.floor(c.p / 10)).length,
          same_bond_diff_lv: new Set(team.filter(t => belongs(t, p.bond.split(',')[0])).map(t => unit(t.id).tier)).size,
        };
        return send(c, p.bond, Math.min(p.max ?? Infinity, p.multi * factors[p.add_method]));
      }
      case 'ADD_BOND_UPGRADE_LAYER': {
        const prior = upgrades[c.id] ?? e.previous;
        upgrades[c.id] = prior + 1;
        return send(c, p.bond, p.count + Math.min(prior, p.max_count) * p.delta_count);
      }
      case 'ADD_BOND_ACTIVATED_MOST_LAYER': {
        const active = bondIds.filter(id => sets[id].on);
        if (active.length) add(active.sort((a, b) => current(b) - current(a))[0], stage, c.id, label, p.count);
        return;
      }
      case 'ADD_BOND_ROUND_COIN_COST': return send(c, p.bond, Math.min(p.max, Math.floor(e.spent / p.count) * p.layer));
      case 'ADD_BOND_BOARD_EQUIP_CHAR':
        return send(c, p.bond, Math.min(team.length, Math.max(e.equipped, team.filter(equipped).length)) * p.count);
      case 'ADD_BOND_BOARD_SELL_PRICE':
        return send(c, p.bond, Math.min(p.max, team.reduce((n, t) => n + price(t), 0) * p.multi));
      case 'ADD_BOND_IN_HAND': return hand.forEach(t => send(t, undefined, p.count));
      case 'GAIN_BOND_LAYER_BY_REFRESH_CNT': return send(c, p.bond, e.refresh >= p.refresh_cnt ? p.layer : 0);
      case 'ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER': return send(c, p.bond, Math.min(e.refresh * p.multiplier, p.max_layer));
      case 'ADD_ACTIVATED_BOND_BY_ALIVE_CHAR':
        return send(c, p.bond, Math.min(p.max_count ?? Infinity, p.count * Math.max(0, team.length - e.fallen)));
      case 'FRONT_SAME_EFFECT_PREP_FIN': {
        const front = target(c, team);
        if (front) for (const other of traits(front)) {
          if (other.event === 'PREP_FIN' && other.kind !== kind) apply(c, other, stage, '复制' + unit(front.id).name);
        }
        return;
      }
      case 'TRIGGER_ANOTHER': case 'TRIGGER_FRONT_COUNT': {
        let point = c.p;
        for (let i = 0; i < (p.count ?? 1); i++) {
          point = frontPosition(point, c.d);
          if (point < 0 || point >= 40) break;
          const other = team.find(t => t.p === point);
          if (other) recruit(other, 'enter', unit(c.id).name + '触发');
        }
      }
    }
  }
  for (const c of team) for (const r of traits(c)) if (r.event === 'PREP_START') apply(c, r, 'enter', '进入休整时');
  for (const c of owned) if (c.gained) recruit(c, 'rest', '本回合获得');
  // 主动刷新先于休整结束，不能让手牌顺序改变夏栎、星源看到的最高层盟约。
  if (e.refresh) for (const c of owned) for (const r of restTraits(c)) {
    if (r.event === 'REFRESH_SHOP') apply(c, r, 'rest', '主动刷新');
  }
  for (const c of owned) for (const r of restTraits(c)) {
    if (r.event === 'PREP_FIN') {
      apply(c, r, 'rest', '休整结束时');
      if (reference?.target === c.id && reference.name === '苏苏洛') apply(c, r, 'rest', '强制休整');
    }
    if (r.kind === 'ADD_ACTIVATED_BOND_BY_ALIVE_CHAR') apply(c, r, 'fight', '战斗结束时');
  }
  if (sets.deputShip.on) {
    const p = effects.deputShip;
    for (const id of bondIds) add(id, 'rest', 'deputShip', '休整结束时', counts.deputShip >= p.count ? p.more_layer : p.layer);
  }
  return upgrades;
}

const labels: Record<string, string> = {
  useskill: '开技', onstart: '部署', selfkillenemy: '击倒', enemykilled_inrange: '范围击倒',
  allyenemy_sleepstun_inrange: '沉睡或眩晕', onstart_inrange: '范围内部署', selfdead: '倒地',
  enemy_abflag_inrange: '冻结', enemy_epbreak_inrange: '元素爆发', battlestart: '开战',
};

function battleEffects({ state, team, hand, sets, counts, add, reference }: Context) {
  const abilities = team.flatMap(owner => traits(owner).filter(t => t.event === 'IN_BATTLE').map(t => ({ ...t, owner })));
  for (const c of team) {
    const extras: { source: string; n: number }[] = [];
    const grants = new Map<string, { source: string; x: BattleParams; copies: number }>();
    let rate = 100, flat = reference?.target === c.id && reference.name === '坚雷' ? state.round : 0;
    for (const { kind, p, given, owner } of abilities) {
      const front = frontPosition(owner.p, owner.d) === c.p;
      if (kind === 'boost') {
        if (p.max_factor && (p.range_id === 'x-4' ? near(owner, c) : owner === c || front)
          && (!p.filter_bond_ids || recipients(c, p.filter_bond_ids).some(id => belongs(c, id)))) rate += Math.round(100 * p.max_factor);
        if (p.max_add && owner !== c && recipients(owner).some(id => belongs(c, id))) flat += p.max_add;
      }
      if (kind === 'give' && (p.check_bond_id ? belongs(c, p.check_bond_id) : front)) {
        const previous = grants.get(p.give_garrison_id);
        if ('extra_cnt' in given) extras.push({ source: owner.id, n: given.extra_cnt });
        else if (previous) previous.copies++;
        else grants.set(p.give_garrison_id, { source: owner.id, x: given, copies: 1 });
      }
      if (kind === 'battle' && owner === c) grants.set(p.garrison_key, { source: c.id, x: p, copies: 1 });
    }
    // 同一上限的多份赋予合并每次增量，不足整份的最后一次仍是有效触发。
    for (const { x, source, copies } of grants.values()) {
      const rear = x.bond_type === 'bond_allinrange', receiver = rear ? target(c, team, true) : c;
      if (!receiver) continue;
      const switched = x.switch_bond_id && [...hand].reverse().find(t => recipients(c, x.switch_bond_id).some(id => belongs(t, id)));
      if (x.switch_bond_id && !switched) continue;
      const event = x.garrison_event_key?.replace('gar_event_', '');
      const label = rear ? '身后 · ' + unit(receiver.id).name : switched ? '替补上场 · ' + unit(switched.id).name
        : x.check_ab_flag === 33 ? '恐惧' : labels[event!];
      const value = x.bond_add_as_tmp ? x.bond_add_count : Math.ceil(x.max_add_count_per_battle * rate / 100) + flat;
      const triggers = Math.ceil(value / (x.bond_add_count * copies));
      const note = `${source === c.id ? '' : unit(c.id).name}${label} × ${triggers * (x.kill_count || x.check_cnt || 1)}`;
      for (const who of switched ? [c, switched] : [receiver]) for (const id of recipients(who, x.bond_id)) {
        const set = sets[id];
        if (!set.on) continue;
        if (event === 'useskill') set.skillTargets[c.id] = Math.max(set.skillTargets[c.id] ?? 0, triggers);
        if (x.bond_add_as_tmp) set.temp += value;
        else add(id, 'fight', source, note, value);
        for (const extra of extras) add(id, 'fight', extra.source, unit(c.id).name + '额外叠层', triggers * extra.n);
      }
    }
  }
  const set = sets.ursusShip, p = effects.ursusShip;
  if (!set.on) return;
  const power = counts.ursusShip >= p.power_bond_char_cnt;
  const extra = abilities.reduce((v, a) => a.kind === 'boost' && a.p.ex_bond_cnt
    ? v + (power ? a.p['ex_bond_cnt[power]']! : a.p.ex_bond_cnt) : v, 0);
  set.temp += state.events.kills * (p[power ? 'temp_bond_stack_cnt[power]' : 'temp_bond_stack_cnt'] + extra);
  for (const c of team) for (const r of traits(c)) if (r.kind === 'CONVERT_TEMP_BOND' || r.kind === 'CONVERT_TEMP_BOND_BY_BOND_CHAR') {
    const cap = r.p.count * (r.kind === 'CONVERT_TEMP_BOND_BY_BOND_CHAR' ? team.filter(t => belongs(t, r.p.bond2)).length : 1);
    set.convert += Math.min(set.temp - set.convert, cap);
  }
}

export function applyRules(state: Formation, reference?: Reference) {
  const ctx = context(state, reference);
  const upgrades = restEffects(ctx);
  battleEffects(ctx);
  return { ...ctx, upgrades };
}
