// node scripts/build-fun-calc-catalog.mjs [解包目录] [--version V3_1_1] [--check]
// 也可按 activity_table、character_table、char_patch_table 顺序直接传三个文件。
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const plain = text => text.replace(/<[@$][^>]*>|<\/>/g, '').replaceAll('\\n', '\n').trim();
const params = row => Object.fromEntries(row.blackboard.map(b => [b.key, b.valueStr ?? b.value]));
const pick = (row, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(row, k)).map(k => [k, row[k]]));
const numeric = (row, keys) => {
  for (const k of keys) assert(Number.isFinite(row[k]), `缺少数值参数 ${k}`);
  return pick(row, keys);
};
const methods = ['shoplv', 'round_gain_char', 'hand_count', 'same_row', 'same_bond_diff_lv'];
const events = ['useskill', 'onstart', 'selfkillenemy', 'enemykilled_inrange', 'allyenemy_sleepstun_inrange',
  'onstart_inrange', 'selfdead', 'enemy_abflag_inrange', 'enemy_epbreak_inrange', 'battlestart'];
const prep = {
  ADD_BOND: ['count'], ADD_BOND_CHESS_ALL: ['count'], ADD_BOND_POSITION: ['count'],
  ADD_BOND_POSITION_COUNT_SELL_PRICE: ['multi'], ADD_BOND_UPGRADE_LAYER: ['count', 'delta_count', 'max_count'],
  ADD_BOND_ACTIVATED_MOST_LAYER: ['count'], ADD_BOND_METHOD: ['multi'],
  ADD_BOND_ROUND_COIN_COST: ['count', 'max', 'layer'], ADD_BOND_BOARD_EQUIP_CHAR: ['count'],
  ADD_BOND_BOARD_SELL_PRICE: ['multi', 'max'], ADD_BOND_IN_HAND: ['count'],
  GAIN_BOND_LAYER_BY_REFRESH_CNT: ['refresh_cnt', 'layer'], ADD_ACTIVATED_BOND_BY_ALIVE_CHAR: ['count'],
  ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER: ['multiplier', 'max_layer'],
  CONVERT_TEMP_BOND: ['count'], CONVERT_TEMP_BOND_BY_BOND_CHAR: ['count'],
  FRONT_SAME_EFFECT_PREP_FIN: [], TRIGGER_ANOTHER: [], TRIGGER_FRONT_COUNT: ['count'],
};

function battleParams(p) {
  if (p.extra_cnt > 0) return numeric(p, ['extra_cnt']);
  if (!(p.garrison_key && p.bond_add_type === 'by_count' && p.bond_add_count > 0
    && (p.max_add_count_per_battle > 0 || p.bond_add_as_tmp === 1)
    && (p.switch_bond_id || events.includes(p.garrison_event_key?.replace('gar_event_', '')))
    && (p.bond_type === 'bond_self' || p.bond_type === 'bond_by_id' && p.bond_id
      || p.bond_type === 'bond_allinrange' && p.bond_range_id === 'b-4'))) return null;
  numeric(p, p.bond_add_as_tmp === 1 ? ['bond_add_count'] : ['bond_add_count', 'max_add_count_per_battle']);
  return pick(p, ['garrison_event_key', 'garrison_key', 'bond_type', 'bond_id', 'bond_add_count',
    'max_add_count_per_battle', 'bond_add_as_tmp', 'kill_count', 'check_cnt', 'check_ab_flag',
    'bond_range_id', 'switch_bond_id']);
}

export function compileRule(row, dictionary) {
  const event = row.eventType.replace(/^SERVER_/, '');
  const kind = row.effectType.replace(/^SERVER_/, '');
  const p = params(row);
  const pending = { event, kind: 'pending', role: 'pending', mechanism: `${kind}:${p.add_method ?? p.garrison_type ?? ''}` };
  if (event === 'IN_BATTLE') {
    if (p.give_garrison_id) {
      const given = battleParams(params(dictionary[p.give_garrison_id]));
      return given ? { event, kind: 'give', role: 'amp', p: pick(p, ['give_garrison_id', 'check_bond_id']), given } : pending;
    }
    if (p.ex_bond_cnt || p.max_factor || p.max_add) {
      if (!(p.ex_bond_cnt || p.filter_bond_by_self && p.max_add
        || p.max_factor && ['x-4', '1-1'].includes(p.range_id))) return pending;
      if (p.ex_bond_cnt) numeric(p, ['ex_bond_cnt', 'ex_bond_cnt[power]']);
      return { event, kind: 'boost', role: 'amp',
        p: pick(p, ['max_factor', 'range_id', 'filter_bond_ids', 'max_add', 'ex_bond_cnt', 'ex_bond_cnt[power]']) };
    }
    if (p.garrison_type === 'garrison_add_bond') {
      const battle = battleParams(p);
      return battle ? { event, kind: 'battle', role: 'battle', p: battle } : pending;
    }
    // ADD_BOND 也用于回技力、伤害类型等非叠层效果，战斗内以实际触发器区分。
    return p.garrison_type?.includes('add_bond') || p.bond_add_count || /ADD.*BOND_.+/.test(kind) ? pending : null;
  }
  if (!Object.hasOwn(prep, kind)) return /ADD.*BOND|CONVERT_TEMP_BOND|BOND_LAYER/.test(kind) ? pending : null;
  if (!['GAIN', 'PREP_START', 'PREP_FIN', 'REFRESH_SHOP', 'BATTLE_FIN'].includes(event)
    || kind === 'ADD_BOND_METHOD' && !methods.includes(p.add_method)
    || kind.startsWith('ADD_BOND_POSITION') && !['front', 'behind'].includes(p.dir)
    || kind.startsWith('TRIGGER') && p.event !== 'SERVER_GAIN') return pending;
  numeric(p, prep[kind]);
  if (kind === 'ADD_BOND_METHOD') assert(p.bond, '缺少叠层目标');
  if (kind === 'ADD_BOND_ROUND_COIN_COST') assert(p.count > 0, '消耗资金阈值必须为正');
  if (kind === 'CONVERT_TEMP_BOND_BY_BOND_CHAR') assert(p.bond2, '缺少临时层转化目标');
  return { event, kind, role: /TRIGGER|FRONT_SAME/.test(kind) ? 'amp' : 'prep',
    p: pick(p, [...prep[kind], 'bond', 'bond2', 'dir', 'add_method', 'max', 'max_count', 'conditionkey']) };
}

function recipes(v) {
  const byBond = new Map();
  // 同盟约取商店最低阶基础件；攻击触发型增益不进开战面板。
  for (const slot of Object.values(v.trapShopChessDatas)) {
    const item = v.trapChessDataDict[slot.itemId], id = item.giveBondId;
    if (!id || slot.hideInShop || byBond.get(id)?.tier <= slot.itemLevel) continue;
    const buffs = v.effectBuffInfoDataDict[item.effectId].map(params);
    const stats = Object.assign({}, ...buffs), initial = buffs.find(b => b.key === 'attr_common_global_buff');
    byBond.set(id, { name: v.effectInfoDataDict[item.effectId].effectName, tier: slot.itemLevel,
      atk: initial?.atk ?? stats.atk_cell ?? 0, def: initial?.def ?? 0,
      hp: stats.max_hp ?? 0, block: stats.block_cnt_cell ?? 0 });
  }
  return byBond;
}

function effects(v) {
  const rows = id => v.effectBuffInfoDataDict[v.bondInfoDict[id].effectId].map(params);
  const merged = id => Object.assign({}, ...rows(id));
  const investShip = rows('investShip').map(p => numeric(p, ['layer', 'count'])).sort((a, b) => a.layer - b.layer);
  assert(investShip[0]?.layer === 0 && investShip.every(p => Number.isInteger(p.count) && p.count > 0));
  return {
    egirShip: numeric(merged('egirShip'), ['base_max_hp', 'max_hp_per_stack', 'damage_value',
      'power_bond_char_cnt', 'max_free_respawn_cnt']),
    deputShip: numeric(merged('deputShip'), ['base_def', 'def_per_stack', 'layer', 'count', 'more_layer']),
    ursusShip: numeric(merged('ursusShip'), ['power_bond_char_cnt', 'temp_bond_stack_cnt', 'temp_bond_stack_cnt[power]']),
    investShip,
  };
}

function panel(character, status) {
  const [lo, hi] = character.phases[Number(status.evolvePhase.at(-1))].attributesKeyFrames;
  const ratio = (status.charLevel - lo.level) / (hi.level - lo.level);
  return ['maxHp', 'atk', 'def', 'blockCnt'].map(k => Math.round(lo.data[k] + (hi.data[k] - lo.data[k]) * ratio));
}

export function compileCatalog(activity, chars, patch, version = 'V3_1_1') {
  const info = activity.autoChessData.versionInfoDict[version];
  assert(/^V3_1_[1-9]\d*(?:_\d+)*$/.test(version) && info?.versionId === version
    && info.activityId === 'act3autochess' && !info.isOffseason && Number.isInteger(info.startTime), '序列不匹配');
  const v = activity.activity.AUTOCHESS[info.activityId][version];
  const items = recipes(v);
  const bonds = Object.values(v.bondInfoDict).filter(b => !b.noStack).map(b => ({
    bondId: b.bondId, name: b.name, activeCount: b.activeCount, core: b.identifier <= 10,
    countsReserve: b.activeCondition === 'BOARD_AND_DECK',
    formula: plain(b.desc), recipe: items.get(b.bondId) ?? null,
  }));
  const labels = Object.fromEntries(Object.values(v.bondInfoDict).filter(b => b.noStack).map(b => [b.bondId, b.name]));
  const units = Object.values(v.charShopChessDatas).filter(c => !c.isHidden && c.charId).map(card => {
    // 异格职业按实战模板建索引，保留原型口令中的阿米娅医疗模板 ID。
    const charId = card.tmplId || card.charId;
    const character = card.tmplId ? patch.patchChars[charId] : chars[charId];
    const rows = [card.chessId, card.goldenChessId].map(id => v.charChessDataDict[id]);
    const rules = rows.map(row => row.garrisonIds.map(id => compileRule(v.garrisonDataDict[id], v.garrisonDataDict)).filter(Boolean));
    const roles = [...new Set(rules.flat().map(r => r.role))];
    return { charId, name: chars[card.charId].name, tier: card.chessLevel, bonds: rows[0].bondIds,
      high: character.position === 'RANGED', normalDesc: plain(rows[0].desc), eliteDesc: plain(rows[1].desc),
      price: v.shopCharChessInfoData[card.chessLevel].map(s => s.chessSoldPrice),
      panels: rows.map(row => panel(character, row.status)), roles, rules, pending: roles.includes('pending') };
  });
  const catalog = { version, start: info.startTime, effects: effects(v), labels, bonds, units };
  validateCatalog(catalog);
  return catalog;
}

export function validateCatalog({ units, bonds, labels, effects }) {
  const validName = name => typeof name === 'string' && /^[^<>&"'/\\]{1,40}$/.test(name);
  const ids = new Set(bonds.map(b => b.bondId));
  assert(ids.size === bonds.length && Object.keys(effects).every(id => ids.has(id)), '盟约重复或缺失');
  for (const b of bonds) {
    assert(/^[a-zA-Z0-9_]+Ship$/.test(b.bondId) && validName(b.name)
      && Number.isInteger(b.activeCount) && b.activeCount > 0, b.bondId);
    if (b.recipe) {
      assert(validName(b.recipe.name), b.bondId);
      numeric(b.recipe, ['atk', 'def', 'hp', 'block', 'tier']);
    }
  }
  assert(units.length && new Set(units.map(u => u.charId)).size === units.length, '干员重复或缺失');
  for (const u of units) {
    assert(/^char_\d+_\w+$/.test(u.charId) && validName(u.name) && Number.isInteger(u.tier) && u.tier >= 1 && u.tier <= 6
      && u.panels.length === 2 && u.panels.every(p => p.length === 4 && p.every(Number.isFinite))
      && u.price.length === 2 && u.price.every(Number.isFinite) && u.rules.length === 2
      && u.bonds.every(id => ids.has(id) || Object.hasOwn(labels, id)), `干员资料不完整: ${u.charId}`);
    for (const rule of u.rules.flat()) {
      if (rule.kind === 'pending') continue;
      for (const p of rule.given ? [rule.p, rule.given] : [rule.p]) {
        for (const key of ['bond', 'bond2', 'bond_id', 'switch_bond_id', 'filter_bond_ids', 'check_bond_id']) {
          if (p[key] && p[key] !== 'SELF') assert(p[key].split(',').every(id => ids.has(id)), `${u.charId}: 未知盟约 ${p[key]}`);
        }
      }
    }
  }
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    version: { type: 'string' }, check: { type: 'boolean' },
  } });
  assert([0, 1, 3].includes(positionals.length), '请提供一个解包目录或三个解包表路径');
  const dir = positionals[0] ?? fileURLToPath(new URL('../../scratch/prts-fun-calculators/', import.meta.url));
  const paths = positionals.length === 3 ? positionals
    : ['activity_table', 'character_table', 'char_patch_table'].map(name => resolve(dir, `${name}.json`));
  const [activity, chars, patch] = await Promise.all(paths.map(async p => JSON.parse(await readFile(p, 'utf8'))));
  const data = compileCatalog(activity, chars, patch, values.version);
  const output = new URL('../src/data/funCalcCatalog.json', import.meta.url);
  const json = JSON.stringify(data) + '\n';
  if (values.check) assert(json.trimEnd() === (await readFile(output, 'utf8')).trimEnd(), '本地目录与解包表不一致');
  else await writeFile(output, json);
  console.log(data.version, `${data.units.length} 干员 / ${data.bonds.length} 盟约 / ${Buffer.byteLength(json)} bytes`,
    '待适配:', data.units.filter(u => u.pending).map(u => u.name));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
