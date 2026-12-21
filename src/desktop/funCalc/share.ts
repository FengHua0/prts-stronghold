import {
  aegir, bondById, bondIds, deployable, eventLimits, fields, mapKey, version,
  type Direction, type Events, type Formation, type Piece, type Slot,
} from './catalog';
import { allowedMember, blank, currentLayouts } from './formations';
import { capacity, presetById } from './presets';

const maxBytes = 32 * 1024;
const maxEncoded = 16 * 1024;
const encoder = new TextEncoder();
type Member = [string, number, string, number];
type Layout = [string, number[]];

export function pack(s: Formation, title = s.title) {
  requireField(title.trim() && title.trim().length <= 24);
  const ids = [...s.seed.map(c => c.id), ...s.reserve.map(c => c.id)];
  const pieces = new Map([...s.team, ...s.reserve].map(c => [c.id, c]));
  const members: Member[] = ids.map(id => {
    const c = pieces.get(id)!;
    return [id, c.elite, c.bonus, Number(c.gained)];
  });
  // PRTSC1 用低三位保存朝向与锁定；坐标数组的顺序只与本条口令的成员表关联。
  const cells = (layout: Slot[]) => s.seed.map(({ id }) => {
    const c = layout.find(slot => slot.id === id)!;
    return c.p * 8 + c.d * 2 + Number(c.lock);
  });
  const layouts: Layout[] = Object.entries(currentLayouts(s)).map(([key, slots]) => [key, cells(slots)]);
  return {
    format: 'PRTSC1', seq: 1, version, tool: s.tool, title: title.trim(), preset: s.preset, round: s.round,
    map: s.map, phase: s.phase, bond: s.bond, focus: s.focus === null ? -1 : ids.indexOf(s.focus),
    base: bondIds.filter(id => s.base[id]).map(id => [id, s.base[id]] as [string, number]),
    events: { ...s.events }, members, seed: cells(s.seed), layouts,
  };
}
export type PackedPlan = ReturnType<typeof pack>;

function requireField(valid: unknown): asserts valid {
  if (!valid) throw Error('阵容数据不完整或与当前版本不兼容');
}
const int = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pair = (v: unknown): v is [string, unknown] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string';

function decodeSlots(values: unknown, team: Piece[], tiles?: string[]): Slot[] {
  requireField(Array.isArray(values) && values.length === team.length);
  const slots = values.map((v, j) => {
    requireField(int(v, 0, 319));
    const p = Math.floor(v / 8);
    requireField(!tiles || deployable(tiles[p]));
    return { id: team[j].id, p, d: (Math.floor(v / 2) % 4) as Direction, lock: !!(v % 2) };
  });
  requireField(new Set(slots.map(c => c.p)).size === slots.length);
  return slots;
}

export function unpack(d: unknown): Formation {
  requireField(record(d) && d.format === 'PRTSC1' && d.seq === 1 && typeof d.version === 'string'
    && /^V3_1_[1-9]\d*(?:_\d+)*$/.test(d.version) && (d.tool === 'stacks' || d.tool === 'aegir'));
  requireField(typeof d.title === 'string' && d.title.trim() && d.title.length <= 24 && int(d.round, 1, 15)
    && (d.phase === 0 || d.phase === 1) && typeof d.map === 'string' && fields.has(mapKey(d.map, d.phase)));
  requireField(typeof d.preset === 'number' && typeof d.bond === 'string' && bondById.has(d.bond)
    && (d.tool === 'aegir') === (d.bond === aegir));
  const preset = presetById.get(d.preset);
  requireField(preset && (preset.tool === 'both' || preset.tool === d.tool));
  const state = blank(d.tool, d.map, d.phase);
  Object.assign(state, { title: d.title, round: d.round, preset: d.preset, bond: d.bond });
  requireField(Array.isArray(d.base) && d.base.length <= bondIds.length);
  const seen = new Set<string>();
  for (const entry of d.base) {
    requireField(pair(entry) && bondById.has(entry[0]) && !seen.has(entry[0]) && int(entry[1], 0, 999));
    seen.add(entry[0]);
    state.base[entry[0]] = entry[1];
  }
  requireField(record(d.events));
  for (const key of Object.keys(eventLimits) as (keyof Events)[]) {
    const value = d.events[key], [min, max] = eventLimits[key];
    requireField(int(value, min, max));
    state.events[key] = value;
  }
  requireField(Array.isArray(d.seed) && d.seed.length <= capacity(d.tool, d.preset) && Array.isArray(d.members)
    && d.members.length >= d.seed.length && d.members.length <= d.seed.length + (d.tool === 'stacks' ? 9 : 0)
    && int(d.focus, -1, d.members.length - 1));
  const teamSize = d.seed.length;
  const members: Piece[] = d.members.map((row, i) => {
    requireField(Array.isArray(row) && row.length === 4);
    const [id, elite, bonus, gained] = row;
    requireField(typeof id === 'string' && typeof bonus === 'string' && allowedMember(state, id, bonus, i >= teamSize)
      && (elite === 0 || elite === 1) && int(gained, 0, 1));
    return { id, elite, bonus, gained: gained === 1, p: -1, d: 1, lock: false };
  });
  requireField(new Set(members.map(c => c.id)).size === members.length);
  state.focus = d.focus === -1 ? null : members[d.focus].id;
  state.reserve = members.slice(d.seed.length);
  const team = members.slice(0, d.seed.length);
  // seed 是相对阵形，可能压在某张图的障碍上。每份实际布局都必须独立核验地形。
  state.seed = decodeSlots(d.seed, team);
  requireField(Array.isArray(d.layouts) && d.layouts.length <= fields.size);
  for (const row of d.layouts) {
    requireField(pair(row) && fields.has(row[0]) && !Object.hasOwn(state.layouts, row[0]));
    state.layouts[row[0]] = decodeSlots(row[1], team, fields.get(row[0])!.tiles);
  }
  const current = state.layouts[mapKey(state.map, state.phase)];
  requireField(current);
  state.team = team.map((c, i) => ({ ...c, ...current[i] }));
  return state;
}

export function exportJson(s: Formation) {
  return JSON.stringify(pack(s));
}

export async function shareCode(s: Formation) {
  const stream = new Blob([exportJson(s)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return 'PRTSC1-' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function readCode(text: string): Promise<Formation> {
  requireField(text.length <= maxBytes && encoder.encode(text).byteLength <= maxBytes);
  const raw = text.trim();
  if (raw.startsWith('{')) return unpack(JSON.parse(raw));
  const encoded = raw.match(/^(?:【PRTS(?:叠层|阿戈尔)阵容 · .{1,24}】复制整段导入：)?PRTSC1-([A-Za-z0-9_-]+)$/u)?.[1];
  requireField(encoded && encoded.length <= maxEncoded);
  const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const output = new Uint8Array(maxBytes);
  let size = 0;
  await stream.pipeTo(new WritableStream<Uint8Array>({ write(chunk) {
    if (size + chunk.byteLength > maxBytes) throw Error('阵容解压后超过 32 KB');
    output.set(chunk, size);
    size += chunk.byteLength;
  } }));
  return unpack(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output.subarray(0, size))));
}
