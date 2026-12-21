import {
  active, aegir, belongs, bondIds, byBond, classify, deployable, fieldAt, fields, hasBond, inPool, isPieceId, mapKey, orbOnly, primary,
  transferOptions, unit, type Direction, type Formation, type Phase, type Piece, type Slot, type Tool,
} from './catalog';
import { capacity, defaultBond, defaultPreset, presetById, presetGroups } from './presets';

const steps = [-10, 1, 10, -1];
const taxi = (a: number, b: number) => Math.abs(a % 10 - b % 10) + Math.abs(Math.floor(a / 10) - Math.floor(b / 10));
const openTiles = (tiles: string[]) => tiles.flatMap((kind, p) => deployable(kind) ? [p] : []);
export const snapshot = (pieces: Piece[]): Slot[] => pieces.map(({ id, p, d, lock }) => ({ id, p, d, lock }));
export const frontPosition = (p: number, d: number) =>
  (d === 1 && p % 10 === 9 || d === 3 && p % 10 === 0) ? -2 : p + steps[d];
export const target = (c: Slot, team: Piece[], behind = false) =>
  team.find(t => t.p === frontPosition(c.p, behind ? (c.d + 2) % 4 : c.d));

const directional = new Set(['char_485_pallas', 'char_332_archet', 'char_1037_amiya3', 'char_1045_svash2']);
function brokenLinkCost(id: string) {
  if (primary(id) === 'char_171_bldsk') return 40;
  return directional.has(primary(id)) || hasBond(id, aegir) ? 15 : 2;
}

// 整体平移、旋转、镜像后，只移动压到障碍的棋子。优先保留指向，其次考虑高台偏好。
export function fit(seed: Slot[], tiles: string[]): Slot[] {
  if (seed.every(c => deployable(tiles[c.p]))) return seed;
  const legal = openTiles(tiles);
  const edges = seed.map(c => seed.findIndex(o => o.p === frontPosition(c.p, c.d)));
  let best: Slot[] | undefined, score = Infinity;
  for (const mirror of [false, true]) for (let rot = 0; rot < 4; rot++) {
    const shape = seed.map(c => {
      let x = c.p % 10, y = Math.floor(c.p / 10);
      if (mirror) x = -x;
      for (let n = 0; n < rot; n++) [x, y] = [-y, x];
      return { x, y, d: (((mirror ? 4 - c.d : c.d) + rot) % 4) as Direction };
    });
    const xs = shape.map(c => c.x), ys = shape.map(c => c.y);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const width = Math.max(...xs) - minX, height = Math.max(...ys) - minY;
    for (let y = 0; y < 4 - height; y++) for (let x = 0; x < 10 - width; x++) {
      const plan = shape.map((v, j) => ({ ...seed[j], p: x + v.x - minX + 10 * (y + v.y - minY), d: v.d }));
      const free = new Set(legal);
      let cost = rot * .03 + (mirror ? .12 : 0);
      const missing = plan.filter(c => !free.delete(c.p));
      for (const c of missing) {
        let distance = Infinity, spot = -1;
        for (const p of free) {
          const dist = taxi(c.p, p);
          if (dist < distance) { spot = p; distance = dist; }
        }
        c.p = spot;
        free.delete(spot);
        cost += distance * 2;
      }
      if (cost >= score) continue;
      for (const [j, c] of plan.entries()) {
        const dest = plan[edges[j]];
        if (dest && frontPosition(c.p, c.d) !== dest.p) {
          if (taxi(c.p, dest.p) === 1) { c.d = steps.indexOf(dest.p - c.p) as Direction; cost += .5; }
          else cost += brokenLinkCost(c.id);
        }
        if (c.lock) cost += taxi(c.p, seed[j].p) * 3 + (c.d === seed[j].d ? 0 : 5);
        if (unit(c.id).high !== (tiles[c.p] === 'high')) cost += .13;
      }
      if (cost < score) { score = cost; best = plan; }
    }
  }
  if (!best) throw Error('可用格不足');
  return best;
}

function positioned(team: Piece[], layout: Slot[]) {
  const slots = new Map(layout.map(c => [c.id, c]));
  return team.map(c => ({ ...c, ...slots.get(c.id) }));
}

export function sample(tool: Tool, preset = defaultPreset(tool), map?: string, phase: Phase = 0): Formation {
  const profile = presetById.get(preset)!;
  if (profile.tool !== 'both' && profile.tool !== tool) throw Error('预设与计算器不匹配');
  const code = map ?? profile.map ?? '#02';
  const rank = presetGroups.aegir.includes(profile) ? 1 : 0;
  const pieces: Piece[] = profile.slots.map(([id, p, d, elite = rank, bonus = '']) =>
    ({ id, p, d, elite, bonus, lock: id === profile.pin, gained: false }));
  const seed = snapshot(pieces);
  return {
    tool, preset, title: profile.name, map: code, phase, round: profile.round ?? 8, focus: profile.focus,
    bond: profile.bond ?? defaultBond(tool), base: byBond(id => profile.base?.[id] ?? 0),
    events: { shop: 5, refresh: 0, recruits: 0, spent: 0, equipped: 0, fallen: 0, kills: 0, previous: 0 },
    team: positioned(pieces, fit(seed, fieldAt(code, phase).tiles)), seed, layouts: {}, reserve: [],
  };
}

export const blank = (tool: Tool, map?: string, phase?: Phase) => sample(tool, 2, map, phase);
export const currentLayouts = (s: Formation) => ({ ...s.layouts, [mapKey(s.map, s.phase)]: snapshot(s.team) });
export function stateAt(s: Formation, map: string, phase: Phase = s.phase): Formation {
  if (s.map === map && s.phase === phase) return s;
  const layouts = currentLayouts(s);
  const layout = layouts[mapKey(map, phase)] ?? fit(s.seed, fieldAt(map, phase).tiles);
  return { ...s, map, phase, layouts, team: positioned(s.team, layout) };
}

// 换人时保留每张地图其余棋子的已编辑站位。单纯移动/转向只改当前战场。
function withTeam(s: Formation, team: Piece[]): Formation {
  const current = snapshot(team);
  const changed = team.length !== s.seed.length || team.some(c => !s.seed.some(o => o.id === c.id));
  if (!changed) return { ...s, team };
  const layouts: Formation['layouts'] = {};
  for (const [key, old] of Object.entries(s.layouts)) {
    if (key === mapKey(s.map, s.phase)) continue;
    const kept = old.filter(c => team.some(t => t.id === c.id));
    const tiles = openTiles(fields.get(key)!.tiles);
    for (const c of current.filter(c => !kept.some(o => o.id === c.id))) {
      const free = tiles.filter(p => !kept.some(o => o.p === p));
      const p = free.sort((a, b) => taxi(a, c.p) - taxi(b, c.p))[0];
      kept.push({ ...c, p });
    }
    layouts[key] = kept;
  }
  return { ...s, team, layouts, seed: current };
}

export function rosterMember(s: Formation, id: string, hand = false) {
  return inPool(id, s.tool, hand) || presetById.get(s.preset)!.slots.some(([key]) => key === id);
}

export function allowedMember(s: Formation, id: string, bonus: string, hand = false) {
  if (!isPieceId(id)) return false;
  if (!rosterMember(s, id, hand) && !(s.tool === 'aegir' && bonus === aegir && primary(id) === id)) return false;
  return bonus === '' || bonus === orbOnly || transferOptions(s.tool, id).some(b => b.bondId === bonus);
}

const newPiece = (id: string, bonus = ''): Piece => ({ id, p: -1, d: 1, elite: 0, lock: false, gained: false, bonus });
export function place(s: Formation, id: string, p: number, bonus = ''): Formation {
  const existing = s.team.find(c => c.id === id);
  const piece = existing ?? s.reserve.find(c => c.id === id) ?? newPiece(id, bonus);
  const other = s.team.find(c => c.p === p);
  if (piece.lock || other?.lock || !Number.isInteger(p) || !deployable(fieldAt(s.map, s.phase).tiles[p])
    || !allowedMember(s, id, piece.bonus) || (!existing && !other && s.team.length >= capacity(s.tool, s.preset))) return s;
  const team = s.team.flatMap(c => {
    if (c === piece) return [{ ...piece, p }];
    if (c === other) return existing ? [{ ...c, p: existing.p }] : [];
    return [c];
  });
  if (!existing) team.push({ ...piece, p });
  const reserve = s.reserve.filter(c => c.id !== id);
  let bond = s.bond;
  if (s.tool === 'stacks') {
    const counts = classify(team, reserve);
    const choices = bondIds.filter(key => key !== aegir && belongs(piece, key));
    const enabled = choices.find(key => active(key, counts));
    if (!counts[bond] || (!active(bond, counts) && enabled)) bond = enabled ?? choices[0] ?? bond;
  }
  return withTeam({ ...s, bond, focus: id, reserve }, team);
}

export function editPiece(s: Formation, id: string, patch: Partial<Pick<Piece, 'd' | 'elite' | 'gained' | 'bonus' | 'lock'>>): Formation {
  const edit = (c: Piece) => {
    if (c.id !== id || (c.lock && patch.d !== undefined)) return c;
    if (patch.bonus !== undefined && !allowedMember(s, id, patch.bonus, c.p < 0)) return c;
    return { ...c, ...patch };
  };
  const team = s.team.map(edit);
  const select = s.tool === 'stacks' && patch.bonus && patch.bonus !== orbOnly
    && team.some(c => c.id === id && c.bonus === patch.bonus);
  return { ...s, bond: select ? patch.bonus! : s.bond, team, reserve: s.reserve.map(edit) };
}

export function removePiece(s: Formation, id: string): Formation {
  if (s.team.some(c => c.id === id && c.lock)) return s;
  return withTeam({ ...s, reserve: s.reserve.filter(c => c.id !== id), focus: s.focus === id ? null : s.focus },
    s.team.filter(c => c.id !== id));
}

export function reservePiece(s: Formation, id: string): Formation {
  if (s.tool !== 'stacks' || s.reserve.length >= 9 || !allowedMember(s, id, '', true)
    || [...s.team, ...s.reserve].some(c => c.id === id)) return s;
  return { ...s, reserve: [...s.reserve, newPiece(id)] };
}

export const clearBoard = (s: Formation) => withTeam({ ...s, focus: null }, []);
