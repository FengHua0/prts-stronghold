import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { parseAbility } from './sync-assist-abilities.mjs';

const revision = '9a71210244df6a1db918b9637a43418c4727a5fd';
const source = 'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/' + revision + '/zh_CN/gamedata/';
const build = 'PC-CN V3_1_1';
const values = Object.values;
const entries = Object.entries;
const pairs = Object.fromEntries;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const local = path => new URL('../' + path, import.meta.url);
const exec = promisify(execFile);
async function download(url) {
  const { stdout } = await exec(process.platform === 'win32' ? 'curl.exe' : 'curl',
    ['-4', '-fsSL', '--retry', '2', '--max-time', '150', url], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}
function clean(text = '') {
  return text.replace(/<[@$][^>]*>|<\/>/g, '').replaceAll('\\n', '\n').trim();
}

const [activityBytes, databaseBytes, characterBytes, skillBytes] = await Promise.all(
  ['excel/activity_table', 'levels/enemydata/enemy_database', 'excel/character_table', 'excel/skill_table']
    .map(path => download(source + path + '.json')));
const activity = JSON.parse(activityBytes);
const season = activity.activity.AUTOCHESS.act3autochess.V3_1_1;
const general = activity.autoChessData;
const characters = JSON.parse(characterBytes);
const skillTable = JSON.parse(skillBytes);
const paths = ['src/data/pactEncyclopediaData.json', 'src/data/operatorReference.json',
  'electron/prts_battle_core/stronghold_catalog.json', 'electron/prts_battle_core/enemy_power.json',
  'src/data/strongholdChessCatalog.json'];
const originals = await Promise.all(paths.map(path => readFile(local(path), 'utf8')));
const [pact, reference, catalog, , chessCatalog] = originals.map(s => JSON.parse(s));
const bondNames = ids => (ids ?? []).map(id => season.bondInfoDict[id].name);
const timing = { SERVER_BATTLE_FIN: '战斗结束', IN_BATTLE: '战斗中', SERVER_PREP_FIN: '休整期结束',
  SERVER_GAIN: '获得时', SERVER_REFRESH_SHOP: '刷新商店时', SERVER_CHESS_SOLD: '出售时',
  SERVER_PRICE: '整备期', SERVER_PREP_START: '休整期开始' };

pact.version = build;
pact.operators = values(season.charShopChessDatas).filter(x => x.charId).map(shop => {
  const row = season.charChessDataDict[shop.chessId], elite = season.charChessDataDict[shop.goldenChessId];
  const event = season.garrisonDataDict[row.garrisonIds[0]];
  const triggerKind = event.eventTypeDesc, triggerWhen = timing[event.eventType];
  assert(triggerKind && triggerWhen, row.chessId);
  return { id: row.chessId, charId: shop.charId, name: characters[shop.charId].name, tier: shop.chessLevel,
    price: season.shopCharChessInfoData[shop.chessLevel][0].purchasePrice, skillIndex: shop.defaultSkillIndex + 1,
    bonds: bondNames(row.bondIds), triggerKind, triggerWhen, triggerLabel: triggerKind + ' · ' + triggerWhen,
    normalDesc: clean(row.desc), eliteDesc: clean(elite.desc), isHidden: shop.isHidden };
});

function formula(id) {
  const params = season.effectDescParamDataDict[id].descParamInfos;
  const board = pairs(season.effectBuffInfoDataDict[id].flatMap(buff => buff.blackboard.map(p => [p.key, p.value])));
  return clean(season.effectInfoDataDict[id].effectDesc).replaceAll('（受层数影响）', '')
    .replaceAll('（受层数影响，', '（').replace(/\{(\d+):([^}]+)\}/g, (_, index, format) => {
      const param = params[index], scale = format.includes('%') ? 100 : 1;
      const base = board[param.descParamBase], step = board[param.descParamPerStack];
      assert(Number.isFinite(base) && Number.isFinite(step), id + ' ' + index);
      const fmt = n => Number((n * scale).toFixed(6));
      return '(' + fmt(base) + (step < 0 ? '' : '+') + fmt(step) + '×层数)' + (scale === 100 ? '%' : '');
    });
}
pact.covenants = pact.covenants.map(({ id }) => {
  const bond = season.bondInfoDict[id];
  return { id, name: bond.name, kind: general.bondInfoDict[id].isPower ? 'core' : 'sub',
    activeCount: bond.activeCount, isActiveInDeck: bond.isActiveInDeck, formula: formula(bond.effectId),
    officialDesc: clean(bond.desc), operatorCount: pact.operators.filter(op => op.bonds.includes(bond.name)).length };
});
pact.weapons = values(season.trapShopChessDatas).map(shop => {
  const row = season.trapChessDataDict[shop.itemId], elite = season.trapChessDataDict[shop.goldenItemId];
  const effect = season.effectInfoDataDict[row.effectId];
  return { id: shop.itemId, trapId: shop.trapId, name: characters[shop.trapId].name, tier: shop.itemLevel,
    price: row.purchasePrice, itemType: row.itemType, giveBond: season.bondInfoDict[row.giveBondId]?.name ?? '',
    canGiveBond: row.canGiveBond, normalDesc: clean(effect?.effectDesc ?? '').replace('{showtag_value_1}', '当前累计'), eliteDesc: clean(season.effectInfoDataDict[elite?.effectId]?.effectDesc ?? ''),
    hideInShop: shop.hideInShop };
});
pact.strategies = values(season.bandDataListDict).map(band => {
  const [titleLine, ...body] = clean(band.bandDesc).split('\n');
  assert(/^【.+】$/.test(titleLine), band.bandId);
  return { id: band.bandId, name: general.bandDataDict[band.bandId].bandName, title: titleLine.slice(1, -1),
    hp: band.totalHp, bandType: band.bandType, relateBonds: bondNames(band.relateBondList), effect: body.join('\n'),
    image: '/assets/strategies/' + String(band.sortId - 1).padStart(2, '0') + '.png' };
});

catalog.version = 'V3_1_1';
catalog.operators = pairs(entries(characters).map(([id, row]) => [id, row.name.trim()]));
catalog.strategists = {};
for (const strategy of pact.strategies) {
  const band = season.bandDataListDict[strategy.id];
  catalog.strategists[strategy.id] = strategy.name;
  catalog.strategists[band.effectId] = strategy.name + '·' + strategy.title;
}
for (const effect of values(season.effectInfoDataDict)) {
  if (effect.effectId.startsWith('aceffect_band_')) catalog.strategists[effect.effectId] ??= effect.effectName;
}
catalog.chess_by_id = pairs(values(season.charChessDataDict).map(row => {
  const shop = season.charShopChessDatas[season.chessNormalIdLookupDict[row.chessId]];
  return [row.identifier, { chess_id: row.chessId, char_id: shop.charId ?? '', name: characters[shop.charId]?.name ?? '',
    tier: shop.chessLevel, is_golden: row.isGolden, upgrade_num: row.upgradeNum }];
}));
catalog.trap_by_id = pairs(values(season.trapChessDataDict).map(row => {
  const shop = season.trapShopChessDatas[season.chessNormalIdLookupDict[row.chessId]];
  return [row.identifier, { chess_id: row.chessId, trap_id: shop.trapId, name: characters[shop.trapId].name,
    tier: shop.itemLevel, is_golden: row.isGolden, item_type: row.itemType, give_bond_id: row.giveBondId ?? '',
    hide_in_shop: shop.hideInShop }];
}));
catalog.shop_equips = pact.weapons.flatMap(w => {
  const identifier = season.trapChessDataDict[w.id].identifier;
  const { is_golden, hide_in_shop, ...item } = catalog.trap_by_id[identifier];
  return is_golden || hide_in_shop ? [] : [{ identifier, ...item }];
});
catalog.modes = pairs(values(season.modeDataDict).map(mode => {
  const rounds = values(general.turnInfoDataDict[mode.modeId]);
  return [mode.modeId, { name: mode.name, is_single: mode.modeType !== 'MULTI', max_round: Math.max(...rounds.map(x => x.round)),
    boss_rounds: rounds.filter(x => x.isBossTurn).map(x => x.round),
    shop_slots: pairs(entries(season.shopLevelDataDict[mode.modeId] ?? {}).map(([id, x]) =>
      [id, { char: x.charChessCount, item: x.itemCount, upgrade_price: x.initialUpgradePrice }])) }];
}));

const database = new Map(JSON.parse(databaseBytes).enemies.map(x => [x.Key, x.Value]));
const enemies = {}, bosses = {}, tokens = {};
for (const [id, config] of entries(general.randomEnemyAttributeDict).sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0)) {
  assert.equal(config.level, 0, id);
  const data = database.get(id).find(x => x.level === config.level).enemyData;
  const stats = ['maxHp', 'atk', 'def', 'magicResistance'].map(key => {
    const attribute = data.attributes[key];
    return attribute.m_defined ? attribute.m_value : 0;
  });
  enemies[id] = [data.name.m_value, ...stats, Math.fround(config.enemyBattleEffectivenessFactor), config.level];
  if (config.extraEnemyIdentifier) tokens[config.extraEnemyIdentifier] = id;
}
for (const [id, boss] of entries(general.bossInfoDict)) bosses[id] = boss.enemyId;
const power = { build, activity_sha256: sha256(activityBytes), enemy_database_sha256: sha256(databaseBytes), enemies, bosses, tokens };
const special = { SPECIAL: '特殊机制', ELEMENT: '元素损伤', REBORN: '复活重生', FLY: '飞行', CRITIC: '高额暴击',
  REFLECTION: '伤害反弹', DOT: '持续掉血', INVISIBLE: '隐匿', TIMES: '次数护盾' };
pact.enemies = pact.enemies.map(({ id, hasPortrait, isBoss }) => {
  const [name, hp, atk, def, res] = enemies[id];
  return { id, name, hp, atk, def, res, isBoss, specialType: special[season.specialEnemyInfoDict[id]?.type] ?? '', hasPortrait };
}).sort((x, y) => Number(y.isBoss) - Number(x.isBoss) || y.hp - x.hp);
pact.bosses = pact.bosses.map(({ bossId }) => {
  const enemyId = bosses[bossId], [name, hp, atk, def, res] = enemies[enemyId];
  const data = season.bossInfoDict[bossId], blood = data?.bloodDataDict ?? {};
  return { bossId, enemyId, name, isHidden: data?.isHidingBoss ?? true, baseStats: { hp, atk, def, res },
    hpByMode: { abyss: blood.mode_multi_abyss ?? 0, hard: blood.mode_multi_hard ?? 0, normal: blood.mode_multi_normal ?? 0,
      single20: blood.mode_single_20 ?? 0, single15: blood.mode_single_15 ?? 0 } };
});

reference.date = new Date(general.versionInfoDict.V3_1_1.startTime * 1000).toISOString().slice(0, 10);
reference.mode = pairs(pact.operators.map(op => [op.name.replace(/[“”]/g, ''), {
  tier: 'ⅠⅡⅢⅣⅤⅥ'[op.tier - 1], covenants: op.bonds, normal: op.triggerKind + '\n' + op.normalDesc, elite: op.triggerKind + '\n' + op.eliteDesc }]));
reference.covenants = pairs(pact.covenants.map(b => [b.name, { count: String(b.activeCount), effect: b.formula }]));
const unlocks = new Map(reference.strategies.map(s => [s.name, s.effect.match(/ (\S+解锁)$/)?.[1]]));
reference.strategies = pact.strategies.map(s => {
  const name = s.name.replace(/[“”]/g, '');
  assert(unlocks.get(name), name);
  return { effect: '初始生命值 ' + s.hp + s.effect.replaceAll('\n', '') + ' ' + unlocks.get(name), image: s.image, name, title: s.title };
});

function renderDescription(row) {
  const board = pairs(row.blackboard.map(p => [p.key, p.value]));
  return clean(row.description).replace(/\{([^}:]+)(?::([^}]+))?\}/g, (_, key, format) => {
    assert(Number.isFinite(board[key]), key);
    return format?.includes('%') ? Number((100 * board[key]).toFixed(6)) + '%' : String(board[key]);
  });
}
const morphs = characters.char_4152_morphs;
reference.abilities[morphs.name] = {
  url: source + 'excel/character_table.json', trait: [clean(morphs.description)],
  talents: morphs.talents.flatMap(t => t.candidates.filter(c => !c.requiredPotentialRank)
    .map(c => [c.name, '精英' + c.unlockCondition.phase.slice(-1), renderDescription(c)])),
  skills: morphs.skills.map(({ skillId }) => {
    const { levels } = skillTable[skillId];
    assert(levels.every(l => l.spData.spType === 'INCREASE_WITH_TIME' && l.skillType === 'MANUAL'));
    return { name: levels[0].name, type: '自动回复 手动触发', levels: [3, 6, 9].map(i => {
      const l = levels[i];
      return [i === 9 ? '专精3' : String(i + 1), renderDescription(l), String(l.spData.initSp), String(l.spData.spCost), l.duration > 0 ? String(l.duration) : ''];
    }) };
  }),
};
const portraits = [];
for (const name of ['诗怀雅', '截云', '镜匠', morphs.name]) {
  if (!reference.abilities[name]) {
    const api = 'https://prts.wiki/api.php?action=parse&prop=text&format=json&page=' + encodeURIComponent(name);
    const { parse } = JSON.parse(await download(api));
    assert.equal(parse?.title, name);
    const ability = parseAbility(parse.text['*'], name, 2);
    // 商店卡片从特性首行读取分支名，以确定默认部署位置。
    ability.trait = ability.trait.map(line => '分支 描述 ' + line.replace(' · ', ' '));
    reference.abilities[name] = ability;
  }
  const file = '头像_' + name + '.png', path = local('public/assets/avatars/' + file);
  const hash = createHash('md5').update(file).digest('hex');
  const cached = await readFile(path).catch(err => { if (err.code !== 'ENOENT') throw err; });
  const png = cached ?? await download('https://media.prts.wiki/' + hash[0] + '/' + hash.slice(0, 2) + '/' + encodeURIComponent(file));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name);
  if (!cached) portraits.push([path, png]);
}
const counts = [pact.operators, pact.covenants, pact.weapons, pact.strategies, pact.bosses, pact.enemies].map(x => x.length);
assert.deepEqual(counts, [144, 26, 70, 61, 17, 456]);
assert.equal(Object.keys(reference.abilities).length, 213);
assert.deepEqual(Object.keys(catalog.chess_by_id).map(Number), Array.from({ length: 312 }, (_, i) => i));
assert.deepEqual(Object.keys(catalog.trap_by_id).map(Number), Array.from({ length: 116 }, (_, i) => i + 312));
assert.equal(catalog.chess_by_id[288].chess_id, 'chess_char_5_diy1_a');
assert.equal(catalog.chess_by_id[300].chess_id, 'chess_char_5_diy1_b');
for (const [path, png] of portraits) await writeFile(path, png);
chessCatalog.version = 'V3_1_1';
chessCatalog.chess = pairs(entries(catalog.chess_by_id).map(([id, v]) => [id, [v.chess_id, v.char_id, v.name, v.tier, v.is_golden]]));
chessCatalog.upgradeNumByCharId = pairs(Object.values(catalog.chess_by_id)
  .filter(v => !v.is_golden && v.char_id && v.upgrade_num > 0 && v.upgrade_num !== 3)
  .map(v => [v.char_id, v.upgrade_num]));
chessCatalog.traps = pairs(entries(catalog.trap_by_id).map(([id, v]) => [id, [v.trap_id, v.name]]));
chessCatalog.trapMeta = pairs(entries(catalog.trap_by_id).map(([id, v]) => [id, [v.chess_id, v.tier, v.is_golden, v.item_type, v.give_bond_id ?? '']]));
const knownPactOrAssist = new Set([...pact.operators.map(op => op.charId), ...chessCatalog.v311OnlyCharIds ?? []]);
for (const cid of Object.keys(chessCatalog.extraOperators ?? {})) {
  if (characters[cid]?.name && !pact.operators.some(op => op.charId === cid)) chessCatalog.extraOperators[cid] = characters[cid].name.trim();
}
for (const [id, data] of entries(characters)) {
  if (id.startsWith('char_') && data?.name?.trim() && !pact.operators.some(op => op.charId === id) && !(id in (chessCatalog.extraOperators ?? {}))) {
    chessCatalog.extraOperators[id] = data.name.trim();
  }
}
for (const [i, data] of [pact, reference, catalog, power, chessCatalog].entries()) {
  const pretty = i === 1 || i === 3;
  const json = JSON.stringify(data, null, pretty ? 2 : undefined) + (pretty ? '\n' : '');
  const result = originals[i].includes('\r\n') ? json.replaceAll('\n', '\r\n') : json;
  if (result !== originals[i]) await writeFile(local(paths[i]), result);
}
console.log(build + ' 商店/盟约/武器/策略家/Boss/敌人 ' + counts.join('/') + '；技能档案 213；棋子/装置 312/116');
