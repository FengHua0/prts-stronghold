// 青逝痕 Tenkinoko 制作
import assert from 'node:assert/strict';
import test from 'node:test';
import { bossModeHp } from '../data/bossEncounterData';
import {
  BOSS_DIFF_LABELS,
  getBossEncounter,
  getBossWaveHp,
  PACT_ALL_OPERATORS,
  PACT_ASSIST_OPERATORS,
  coerceBondsForMatchMode,
  toggleBondSelection,
  getAllOperatorsByCovenant,
  type OperatorFilterOptions,
  PACT_BOSSES,
  PACT_BOSS_ATTENDANT_ABILITIES,
  PACT_COVENANTS,
  PACT_COVENANT_SECTIONS,
  PACT_ENEMIES,
  PACT_OPERATORS,
  PACT_STRATEGIES,
  PACT_WEAPONS,
  filterPactBosses,
  filterPactEnemies,
  filterPactOperators,
  filterPactStrategies,
  filterPactWeapons,
  formatBossMetric,
  formatBossRange,
  getOperatorsByCovenant,
  parseCovenantSections,
  parseStrategyMeta,
  tokenizeBossMechanicText,
  tokenizeRichEffect,
} from '../data/pactEncyclopedia';
import { TRANSFER_ITEM_RECIPES } from '../data/strongholdData';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import { HOME_CATALOG_SUMMARY, PACT_BOSS_COUNT } from '../data/seasonMeta';

const defaultFilter: OperatorFilterOptions = {
  selectedBonds: [], matchMode: 'single', query: '', triggerKind: '全部', tier: 'all',
  excludeBanned: false, bannedCovenants: [], sortBy: 'tier',
};

test('all assist operators have portraits and qualify at both selectable tiers', () => {
  assert.equal(PACT_ASSIST_OPERATORS.length, 67);
  assert.equal(PACT_ALL_OPERATORS.length, 211);
  for (const op of PACT_ASSIST_OPERATORS) assert.ok(resolveOperatorAvatars(op.name)[0]?.avatarUrl, op.name);
  const filter = (options: Partial<OperatorFilterOptions>) => filterPactOperators(PACT_ALL_OPERATORS, {...defaultFilter, ...options});
  assert.deepEqual(filter({}), PACT_ALL_OPERATORS);
  assert.deepEqual(filter({pool: 'all'}), PACT_ALL_OPERATORS);
  assert.deepEqual(filter({pool: 'shop'}), PACT_OPERATORS);
  assert.deepEqual(filter({pool: 'assist'}), PACT_ASSIST_OPERATORS);
  for (const tier of [1, 2, 3, 4, 5, 6]) {
    assert.deepEqual(filter({tier, pool: 'assist'}), tier >= 5 ? PACT_ASSIST_OPERATORS : []);
    assert.deepEqual(filter({tier, pool: 'shop'}), PACT_OPERATORS.filter(op => op.tier === tier));
  }
  const {shop, assist, all} = getAllOperatorsByCovenant('炎');
  assert.deepEqual(shop, getOperatorsByCovenant('炎'));
  assert.deepEqual(assist, PACT_ASSIST_OPERATORS.filter(op => op.bonds.includes('炎')));
  assert.deepEqual(all, [...shop, ...assist]);
});

test('pact search finds names by slang, pinyin and combinations of independent terms', () => {
  const search = (query: string) => filterPactOperators(PACT_ALL_OPERATORS, {...defaultFilter, query}).map(op => op.name);
  for (const [query, name] of [
    ['ff0', '华法琳'], ['hfl', '华法琳'], ['ew', '维什戴尔'], ['红蒂', '浊心斯卡蒂'],
    ['归鲨', '归溟幽灵鲨'], ['盾猫', '涤火杰西卡'], ['荒拉', '荒芜拉普兰德'],
    ['缪缪', '缪尔赛思'], ['42', '史尔特尔'],
  ]) assert.ok(search(query).includes(name), query);
  assert.deepEqual(search('  FF0   huafalin '), ['华法琳']);
  assert.deepEqual(search('自选外援 维神'), ['维什戴尔']);
  assert.deepEqual(search('ff0 盾猫'), []);
  // 纯数字黑话精准命中且不被 char_xxxx 数字或描述数字污染；干员原名独立数字段同样命中（如 Mon3tr / 12F / Castle-3 / PhonoR-0）
  assert.deepEqual(search('42'), ['史尔特尔']);
  assert.deepEqual(search('14'), ['伊内丝']);
  assert.deepEqual(search('3'), ['Mon3tr']);
  assert.deepEqual(search('0'), []);
  assert.deepEqual(search('12'), []);
  assert.deepEqual(search('4207'), []);
  assert.deepEqual(search('char_4207_branch'), ['折桠']);
  assert.ok(search('branch').includes('折桠'));
  const sampleBase = PACT_ALL_OPERATORS[0];
  const withRobots = [
    ...PACT_ALL_OPERATORS,
    { ...sampleBase, id: 'mock_12f', charId: 'char_009_12fce', name: '12F', tier: 1, bonds: ['萨尔贡'] },
    { ...sampleBase, id: 'mock_castle', charId: 'char_286_cast3', name: 'Castle-3', tier: 1, bonds: ['机械'] },
    { ...sampleBase, id: 'mock_friston', charId: 'char_4093_frston', name: 'Friston-3', tier: 1, bonds: ['机械'] },
    { ...sampleBase, id: 'mock_lancet', charId: 'char_285_medic2', name: 'Lancet-2', tier: 1, bonds: ['机械'] },
    { ...sampleBase, id: 'mock_phonor', charId: 'char_4136_phonor', name: 'PhonoR-0', tier: 1, bonds: ['机械'] },
  ];
  const searchWithRobots = (query: string) =>
    filterPactOperators(withRobots, { ...defaultFilter, query }).map(op => op.name);
  assert.deepEqual(searchWithRobots('42'), ['史尔特尔']);
  assert.deepEqual(searchWithRobots('12'), ['12F']);
  assert.deepEqual(new Set(searchWithRobots('3')), new Set(['Mon3tr', 'Castle-3', 'Friston-3']));
  assert.deepEqual(searchWithRobots('2'), ['Lancet-2']);
  assert.deepEqual(searchWithRobots('0'), ['PhonoR-0']);
  // 剔除外援模板文案污染：搜「核心」「精锐」「属性」「技能」不再命中无词条外援，搜「协防干员」不命中非协防干员外援
  const assistWithoutGuardBond = new Set(
    PACT_ASSIST_OPERATORS.filter(op => !op.bonds.includes('协防干员')).map(op => op.name),
  );
  assert.ok(search('协防干员').every(name => !assistWithoutGuardBond.has(name)));
  const assistNames = new Set(PACT_ASSIST_OPERATORS.map(op => op.name));
  for (const kw of ['核心', '精锐', '属性', '技能']) {
    assert.ok(search(kw).every(name => !assistNames.has(name)), kw);
  }
});

test('switching bond modes preserves selection order and single mode uses the last bond', () => {
  const first = toggleBondSelection([], '炎', 'single');
  assert.deepEqual(first, ['炎']);
  assert.deepEqual(toggleBondSelection(first, '阿戈尔', 'single'), ['阿戈尔']);
  assert.deepEqual(toggleBondSelection(first, '炎', 'single'), []);
  for (const mode of ['and', 'or'] as const) {
    const both = toggleBondSelection(coerceBondsForMatchMode(first, mode), '阿戈尔', mode);
    assert.deepEqual(both, ['炎', '阿戈尔']);
    assert.deepEqual(coerceBondsForMatchMode(both, mode), both);
    assert.deepEqual(toggleBondSelection(both, '阿戈尔', mode), first);
    const single = coerceBondsForMatchMode(both, 'single');
    assert.deepEqual(single, ['阿戈尔']);
    assert.deepEqual(toggleBondSelection(single, '阿戈尔', 'single'), []);
    assert.deepEqual(filterPactOperators(PACT_ALL_OPERATORS, {...defaultFilter, selectedBonds: both}),
      PACT_ALL_OPERATORS.filter(op => op.bonds.includes('阿戈尔')));
  }
});

test('pactEncyclopedia dataset contains complete official V3_1_1 operators, covenants, weapons, strategies, bosses, and enemies', () => {
  assert.equal(PACT_OPERATORS.length, 144);
  assert.equal(PACT_COVENANTS.length, 26);
  assert.equal(PACT_COVENANTS.filter((c) => c.kind === 'core').length, 10);
  assert.equal(PACT_COVENANTS.filter((c) => c.kind === 'sub').length, 16);
  assert.equal(PACT_WEAPONS.length, 70);
  assert.equal(PACT_STRATEGIES.length, 61);
  assert.equal(PACT_BOSSES.length, 17);
  assert.equal(PACT_ENEMIES.length, 456);
  for (const [name, tier, bonds] of [
    ['诗怀雅', 3, ['炎']], ['截云', 2, ['炎', '精准']], ['镜匠', 1, ['协防干员']],
  ] as const) {
    const op = PACT_OPERATORS.find(o => o.name === name);
    assert.equal(op?.tier, tier);
    assert.deepEqual(op.bonds, bonds);
  }
  assert.ok(!PACT_OPERATORS.some(o => ['矩', '乌有', '莫菲丝'].includes(o.name)));
  assert.match(PACT_COVENANTS.find(c => c.name === '炎')!.formula, /20%的随机元素损伤.*80\+1\.5×层数/);
  assert.match(PACT_COVENANTS.find(c => c.name === '谢拉格')!.formula, /每25秒.*20\+0\.1×层数/);
  assert.equal(PACT_STRATEGIES.find(s => s.name === '复奏')?.hp, 18);
  assert.match(PACT_STRATEGIES.find(s => s.name === '耶拉')!.effect, /不眠雪山/);
  assert.equal(PACT_BOSSES.find(b => b.bossId === 'boss_1')?.hpByMode.abyss, 6501000);

  // Every single one of the 144 operators has normal & elite descriptions, tier 1..6, and a local avatar
  for (const op of PACT_OPERATORS) {
    assert.ok(op.tier >= 1 && op.tier <= 6, `${op.name} tier out of range`);
    assert.ok(op.normalDesc.length > 0, `${op.name} missing normalDesc`);
    assert.ok(op.eliteDesc.length > 0, `${op.name} missing eliteDesc`);
    assert.ok(resolveOperatorAvatars(op.name)[0]?.avatarUrl, `${op.name} missing local avatar`);
  }

  // Every single one of the 61 strategies has an image and effect
  for (const s of PACT_STRATEGIES) {
    assert.ok(s.title.length > 0 && s.effect.length > 0 && s.image.length > 0, `${s.id} incomplete strategy`);
  }
});

test('boss cards, wave details, DPS and report modes use the same V3_1_1 blood pools', () => {
  const modes = { abyss: 'mode_multi_abyss', hard: 'mode_multi_hard', normal: 'mode_multi_normal',
    single20: 'mode_single_20', single15: 'mode_single_15' };
  for (const boss of PACT_BOSSES) {
    const encounter = getBossEncounter(boss);
    if (boss.bossId === 'boss_5') {
      assert.equal(encounter, undefined);
      assert.ok(Object.values(boss.hpByMode).every(hp => hp === 0));
      assert.equal(bossModeHp(boss.enemyId, modes.abyss), undefined);
      continue;
    }
    assert.ok(encounter, boss.bossId);
    const round = boss.isHidden ? 15 : 14;
    assert.equal(encounter.rounds[round]?.stats[0], boss.hpByMode.abyss);
    for (const [key] of BOSS_DIFF_LABELS) {
      assert.equal(getBossWaveHp(encounter, round, key), boss.hpByMode[key]);
      assert.equal(bossModeHp(boss.enemyId, modes[key]), boss.hpByMode[key]);
    }
  }
  const gun = getBossEncounter(PACT_BOSSES.find(b => b.bossId === 'boss_9')!)!;
  assert.equal(getBossWaveHp(gun, 14, 'hard'), 1215000);
  assert.equal(getBossWaveHp(gun, 15, 'hard'), 3229200);
  assert.equal(getBossWaveHp(gun, 15, 'abyss'), 8073000);
  assert.match(PACT_BOSS_ATTENDANT_ABILITIES['乌萨斯突击者队长'][0].text, /阻挡数/);
  assert.equal(PACT_BOSS_ATTENDANT_ABILITIES['搏命享受者'], undefined);
});

test('filterPactOperators supports AND/OR bond matching, live ban exclusion, trigger filtering, and search', () => {
  const andOps = filterPactOperators(PACT_OPERATORS, {
    selectedBonds: ['萨尔贡', '独行'],
    matchMode: 'and',
    query: '',
    triggerKind: '全部',
    tier: 'all',
    excludeBanned: false,
    bannedCovenants: [],
    sortBy: 'tier',
  });
  assert.ok(andOps.some((o) => o.name === '艾丝黛尔'));
  assert.ok(andOps.every((o) => o.bonds.includes('萨尔贡') && o.bonds.includes('独行')));

  const orOps = filterPactOperators(PACT_OPERATORS, {
    selectedBonds: ['炎', '阿戈尔'],
    matchMode: 'or',
    query: '',
    triggerKind: '全部',
    tier: 'all',
    excludeBanned: false,
    bannedCovenants: [],
    sortBy: 'tier',
  });
  assert.ok(orOps.length > andOps.length);
  assert.ok(orOps.every((o) => o.bonds.includes('炎') || o.bonds.includes('阿戈尔')));

  // Excluding banned covenants removes operators whose bonds are all banned
  const bannedBison = filterPactOperators(PACT_OPERATORS, {
    selectedBonds: [],
    matchMode: 'and',
    query: '拜松',
    triggerKind: '全部',
    tier: 'all',
    excludeBanned: true,
    bannedCovenants: ['炎', '坚守'],
    sortBy: 'tier',
  });
  assert.equal(bannedBison.length, 0);
});

test('filterPactWeapons, filterPactStrategies, and filterPactEnemies filter accurately', () => {
  const recipeNames = new Set(TRANSFER_ITEM_RECIPES.map((r) => r.baseEquipmentName));
  const recipes = filterPactWeapons(PACT_WEAPONS, {
    query: '',
    scope: 'recipe',
    tier: 'all',
    bond: '全部',
    recipeNames,
    excludeBanned: false,
    bannedCovenants: [],
  });
  assert.equal(recipes.length, TRANSFER_ITEM_RECIPES.length);

  const generalStrats = filterPactStrategies(PACT_STRATEGIES, {
    query: '阿米娅',
    scope: 'all',
    bond: '全部',
  });
  assert.ok(generalStrats.some((s) => s.title === '众志合一'));

  const topBosses = filterPactEnemies(PACT_ENEMIES, {
    query: '',
    scope: 'boss',
    sortBy: 'hp',
  });
  assert.ok(topBosses.length >= 16);
  assert.ok(topBosses[0].hp >= topBosses[topBosses.length - 1].hp);

  // Boss hidden vs normal filter
  const normalBosses = filterPactBosses(PACT_BOSSES, { query: '', visibility: 'normal' });
  const hiddenBosses = filterPactBosses(PACT_BOSSES, { query: '', visibility: 'hidden' });
  assert.equal(normalBosses.length + hiddenBosses.length, PACT_BOSSES.length);
  assert.ok(normalBosses.every((b) => !b.isHidden));
  assert.ok(hiddenBosses.every((b) => b.isHidden));

  // Rich effect tokenizer highlights timing, bond, and elite diff numbers
  const diffTokens = tokenizeRichEffect('<进入休整期时>转化4层【乌萨斯】临时层数', '<进入休整期时>转化2层【乌萨斯】临时层数');
  assert.ok(diffTokens.some((t) => t.kind === 'timing' && t.value === '进入休整期时'));
  assert.ok(diffTokens.some((t) => t.kind === 'bond' && t.value === '【乌萨斯】'));
  assert.ok(diffTokens.some((t) => t.kind === 'number-diff' && t.value === '4层'));

  // Covenant section parser separates base effect and 6-op milestone
  const yan = PACT_COVENANTS.find((c) => c.name === '炎')!;
  const secs = parseCovenantSections(yan.formula);
  assert.equal(secs.length, 2);
  assert.equal(secs[0].kind, 'base');
  assert.equal(secs[1].kind, 'full');

  // Strategy meta parser extracts passive/active badge cleanly
  const passiveMeta = parseStrategyMeta('被动效果：初始目标生命值为40点');
  assert.equal(passiveMeta.actionKind, 'passive');
  assert.equal(passiveMeta.body, '初始目标生命值为40点');
  const activeMeta = parseStrategyMeta('拖拽使用（消耗0）：选择一名我方干员');
  assert.equal(activeMeta.actionKind, 'active');
  assert.equal(activeMeta.actionBadge, '拖拽·消耗0');

  // Covenant operator lookup matches operatorCount and is sorted by tier ascending
  for (const cov of PACT_COVENANTS) {
    const ops = getOperatorsByCovenant(cov.name);
    assert.equal(ops.length, cov.operatorCount, `${cov.name} operatorCount mismatch`);
    for (let i = 1; i < ops.length; i++) {
      assert.ok(ops[i].tier >= ops[i - 1].tier, `${cov.name} operators not sorted by tier`);
    }
    assert.ok((PACT_COVENANT_SECTIONS.get(cov.id)?.length ?? 0) > 0, `${cov.name} missing precomputed sections`);
  }
});

test('seasonMeta HOME_CATALOG_SUMMARY and PACT_BOSS_COUNT stay in sync with active season catalog and PACT_BOSSES', () => {
  const catalog = getActiveSeasonCatalog();
  const activeOps = catalog.operators.filter((op) => !op.retired);
  const regularOps = activeOps.filter((op) => !op.isAssist);
  const assistOps = activeOps.filter((op) => Boolean(op.isAssist));

  assert.equal(PACT_BOSS_COUNT, PACT_BOSSES.length);
  assert.equal(HOME_CATALOG_SUMMARY.seasonId, catalog.seasonId);
  assert.equal(HOME_CATALOG_SUMMARY.seasonLabel, catalog.seasonLabel);
  assert.equal(HOME_CATALOG_SUMMARY.activeOperatorsCount, activeOps.length);
  assert.equal(HOME_CATALOG_SUMMARY.regularOperatorsCount, regularOps.length);
  assert.equal(HOME_CATALOG_SUMMARY.assistOperatorsCount, assistOps.length);
  assert.equal(HOME_CATALOG_SUMMARY.coreCovenantsCount, catalog.coreCovenants.length);
  assert.equal(HOME_CATALOG_SUMMARY.subCovenantsCount, catalog.subCovenants.length);
  assert.equal(HOME_CATALOG_SUMMARY.equipsCount, catalog.equips.length);
  assert.equal(HOME_CATALOG_SUMMARY.strategistsCount, catalog.strategists.length);
  assert.equal(HOME_CATALOG_SUMMARY.mapsCount, catalog.maps.length);
  assert.equal(HOME_CATALOG_SUMMARY.bossCount, PACT_BOSSES.length);
  assert.equal(HOME_CATALOG_SUMMARY.heroBgUrl, catalog.maps[0]?.imageUrl);
  assert.deepEqual(
    HOME_CATALOG_SUMMARY.previewMaps,
    catalog.maps.slice(0, 4).map((m) => ({
      id: m.id,
      code: m.code,
      shortName: m.shortName,
      name: m.name,
      region: m.region,
      imageUrl: m.imageUrl,
    })),
  );
  assert.deepEqual(
    HOME_CATALOG_SUMMARY.previewEquips,
    catalog.equips.slice(0, 4).map((e) => ({
      id: e.id,
      trapId: e.trapId,
      name: e.name,
      normalDesc: e.normalDesc,
    })),
  );
  assert.deepEqual(
    HOME_CATALOG_SUMMARY.previewStrategists,
    catalog.strategists.slice(0, 4).map((s) => ({
      id: s.id,
      name: s.name,
      image: s.image,
    })),
  );
});

test('all 17 bosses include official combat profile, abilities, summons, attendant mechanics, and mechanic search', () => {
  assert.equal(PACT_BOSSES.length, 17);
  for (const boss of PACT_BOSSES) {
    assert.ok(boss.profile, `${boss.bossId} missing combat profile`);
    assert.ok(boss.profile.enemyIndex.length > 0, `${boss.bossId} missing enemyIndex`);
    assert.ok(boss.profile.damageTypes.length > 0, `${boss.bossId} missing damageTypes`);
    assert.ok(boss.profile.description.length > 0, `${boss.bossId} missing official description`);
    assert.ok(Array.isArray(boss.abilities) && boss.abilities.length >= 2, `${boss.bossId} missing abilities`);
    for (const ab of boss.abilities) {
      assert.ok(ab.text.length > 0, `${boss.bossId} empty ability text`);
      assert.ok(ab.phase === 'normal' || ab.phase === 'hidden', `${boss.bossId} invalid ability phase`);
      assert.ok(!/<[@$][^>]*>|<\/>/.test(ab.text), `${boss.bossId} unstripped rich tag in ability`);
    }
  }

  // 假想敌：鳍 (R15) — silenceable 离子环波 + R15 hidden phase + 沉默/浮空 vulnerability
  const finR15 = PACT_BOSSES.find((b) => b.bossId === 'boss_16')!;
  assert.equal(finR15.name, '假想敌：鳍');
  assert.equal(finR15.profile!.enemyIndex, 'SP31');
  assert.deepEqual(finR15.profile!.damageTypes, ['法术']);
  assert.ok(finR15.profile!.vulnerabilities.includes('沉默'));
  assert.ok(finR15.profile!.vulnerabilities.includes('浮空'));
  assert.ok(finR15.abilities!.some((a) => a.title === '离子环波' && a.silenceable === true));
  assert.ok(finR15.abilities!.some((a) => a.phase === 'hidden' && a.text.includes('雷暴天气')));

  // 假想敌：械 (R15) — 冲击之械 & 量变之械 summons with clean non-broken titles
  const mechR15 = PACT_BOSSES.find((b) => b.bossId === 'boss_14')!;
  assert.equal(mechR15.summons?.length, 2);
  const shockSummon = mechR15.summons!.find((s) => s.name === '冲击之械')!;
  assert.ok(shockSummon.abilities.some((a) => a.title === '' && a.text.startsWith('【威光冲击】结束后')));
  assert.ok(shockSummon.abilities.some((a) => a.title === '威光冲击' && a.text.startsWith('向两侧快速飞行')));

  // Attendant abilities coverage (19 official entries including 假想敌：淤困 & 纤核漂游者)
  assert.equal(Object.keys(PACT_BOSS_ATTENDANT_ABILITIES).length, 19);
  assert.ok((PACT_BOSS_ATTENDANT_ABILITIES['纤核漂游者']?.length ?? 0) >= 3);
  assert.ok((PACT_BOSS_ATTENDANT_ABILITIES['假想敌：淤困']?.length ?? 0) >= 3);
  assert.ok(PACT_BOSS_ATTENDANT_ABILITIES['“萨科塔昂首”']!.some((a) => a.title === '祈祷邀约' && a.silenceable));

  // Boss mechanic search matches skill names, statuses, and silenceable bosses without returning silence-immune bosses
  const silenceMatches = filterPactBosses(PACT_BOSSES, { query: '可沉默', visibility: 'all' });
  assert.ok(silenceMatches.some((b) => b.bossId === 'boss_16'));
  assert.ok(!silenceMatches.some((b) => b.bossId === 'boss_2'));
  const ionWave = filterPactBosses(PACT_BOSSES, { query: '离子环波', visibility: 'all' });
  assert.ok(ionWave.length === 2 && ionWave.every((b) => b.name === '假想敌：鳍'));
  const acidRain = filterPactBosses(PACT_BOSSES, { query: '酸雨', visibility: 'all' });
  assert.ok(acidRain.length === 2 && acidRain.every((b) => b.name === '假想敌：茧'));

  // Formatters & tokenizer
  assert.equal(formatBossRange(99), '全场');
  assert.equal(formatBossRange(8), '8 格');
  assert.equal(formatBossRange(null), '近战 / 技能');
  assert.equal(formatBossMetric(5, 's'), '5s');
  assert.equal(formatBossMetric(null, 's'), '—');

  const tokens = tokenizeBossMechanicText('对<淤困之茧>触发【悲惨之雨】造成神经损伤与50%减速');
  assert.ok(tokens.some((t) => t.kind === 'entity' && t.value === '<淤困之茧>'));
  assert.ok(tokens.some((t) => t.kind === 'skill' && t.value === '【悲惨之雨】'));
  assert.ok(tokens.some((t) => t.kind === 'status' && t.value === '神经损伤'));
  assert.ok(tokens.some((t) => t.kind === 'number' && t.value === '50%'));
});
