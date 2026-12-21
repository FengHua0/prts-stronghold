import { createFunToolStorage } from '../funToolsRegistry';
import type { Formation, Tool } from './catalog';
import { pack, unpack } from './share';

const store = createFunToolStorage('fun-calculators');
const key = (tool: Tool) => `seq1:v1:${tool}`;

export function listPresets(tool: Tool): Formation[] {
  const rows = store.read<unknown>(key(tool), []);
  if (!Array.isArray(rows)) return [];
  const plans: Formation[] = [];
  for (const row of rows) {
    try {
      const state = unpack(row);
      if (state.tool === tool) plans.push(state);
    } catch { /* 单条旧存档损坏不影响其它方案。 */ }
  }
  return plans;
}

export function savePreset(state: Formation, title = state.title, replace = false) {
  const data = pack(state, title);
  const entries = listPresets(state.tool).map(s => pack(s));
  const index = entries.findIndex(row => row.title === data.title);
  if (index >= 0 && !replace) return 'conflict';
  if (index >= 0) entries[index] = data;
  else entries.push(data);
  return store.write(key(state.tool), entries) ? 'saved' : 'failed';
}

export function deletePreset(tool: Tool, title: string) {
  const entries = listPresets(tool).filter(s => s.title !== title);
  return entries.length ? store.write(key(tool), entries.map(s => pack(s))) : store.remove(key(tool));
}
