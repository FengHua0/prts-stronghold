import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isOfficialPlazaComp, summarizeBlockedReasons } from '../src/components/guidePresentation';
import { PACT_OPERATORS } from '../src/data/pactEncyclopedia';
import { getActiveSeasonCatalog } from '../src/data/seasonCatalog';
import type { MetaCompGuide } from '../src/data/strongholdData';
import { matchesConfirmedBans, packetBanFields, reportBanFields } from '../src/desktop/banSyncEvidence';
import { decideBanSyncAction, normalizeBanSignature } from '../src/desktop/battleBanSync';
import {
  addUnitToStage, createDefaultWorkshopLineup, resolveEffectiveBanPolicy, toggleAllianceRequired,
  updateStageUnit, workshopLineupToMetaCompGuide as project, type WorkshopLineup,
} from '../src/desktop/lineupWorkshopModel';
import { emptySession, mobileReducer, restoreSession } from '../src/mobile/mobileSession';
import { decodeLineupShareCode, encodeLineupShareCode } from '../src/shared/lineupShareCode';
import { buildPlazaGuidesAndMaps, EMPTY_PLAZA_CACHE } from '../src/shared/plazaSyncStore';
import {
  evaluateCompUnderBans, normalizeBanOperatorName, VISIBLE_BAN_OPERATORS, type BanPickState,
} from '../src/utils/tacticalLogic';

function lineupWith(...names: string[]) {
  let lineup = createDefaultWorkshopLineup();
  const id = lineup.stages.at(-1)!.id;
  for (const name of names) lineup = addUnitToStage(lineup, id, name).lineup;
  lineup.title = '卡西米尔精准坚守';
  lineup.alliances = [{ name: '卡西米尔', count: 3, required: true }];
  return lineup;
}

function score(comp: MetaCompGuide, bannedOperators: string[], bannedCovenants: string[] = [], confirmed = true) {
  return evaluateCompUnderBans(comp, { bannedOperators, bannedCovenants, confirmed });
}

test('同局同名单补齐确认位会重新同步；缺字段、OCR、新局与持久化会话不继承确认', () => {
  const config = { bans_confirmed: true, banned_bonds: [], banned_operators: ['砾'] };
  const fields = packetBanFields(config, [], ['砾']);
  const missing = packetBanFields({ ...config, banned_bonds: undefined }, [], ['砾']);
  assert.equal(fields.confirmed, true);
  assert.notEqual(missing.confirmed, true);
  assert.notEqual(normalizeBanSignature('1:1', [], ['砾'], fields.confirmed),
    normalizeBanSignature('1:1', [], ['砾'], missing.confirmed));
  const current = {
    matchSyncId: '1:1', matchSyncSource: 'packet' as const, currentRound: 4, stage: 'detail' as const,
    banState: { bannedCovenants: [], bannedOperators: ['砾'], confirmed: false },
  };
  const payload = { matchKey: '1:1', source: 'packet' as const, liveRound: 4, resolved: true,
    bannedCovenants: fields.covenants!, bannedOperators: fields.operators!, confirmed: fields.confirmed };
  const result = decideBanSyncAction(payload, current);
  assert.equal(result.nextBanState.confirmed, true);
  assert.equal(result.resetCompAndRound, false);
  const synced = { ...current, banState: result.nextBanState };
  const evidence = reportBanFields({ battle_config: config }, synced.banState);
  assert.equal(matchesConfirmedBans(synced.banState, evidence), true);
  assert.equal(matchesConfirmedBans({ ...synced.banState, bannedCovenants: ['炎'] }, evidence), false);
  assert.equal(decideBanSyncAction(payload, { ...synced, manualRemovedOperators: ['砾'] }).nextBanState.confirmed, false);
  assert.notEqual(decideBanSyncAction({ ...payload, source: 'ocr' }, synced).nextBanState.confirmed, true);
  assert.notEqual(decideBanSyncAction({ ...payload, newMatch: true, matchKey: '1:2', confirmed: false },
    synced).nextBanState.confirmed, true);
  const session = mobileReducer(emptySession(), {
    type: 'applyCaptureSync', matchSerial: 1, bansConfirmed: true, bannedCovenants: [], bannedOperators: ['砾'], round: 4,
  });
  assert.deepEqual(session.bans, { bannedCovenants: [], bannedOperators: ['砾'] });
  assert.deepEqual(restoreSession(JSON.stringify({ ...session, bans: result.nextBanState })).bans, session.bans);
});

test('终盘核心不含过渡位，刚需不截断，卡片填充不升格，全取消不获满分', () => {
  let l = lineupWith('砾', '玛恩纳');
  l = addUnitToStage(l, l.stages[0].id, '雪猎').lineup;
  l = updateStageUnit(l, l.stages[0].id, '雪猎', { isCore: true });
  l = updateStageUnit(l, l.stages.at(-1)!.id, '砾', { isCore: true });
  l.prepZone = ['白铁'];
  const names = ['卡西米尔', '精准', '坚守', '调和', '谢拉格', '灵巧', '奥术'];
  l.alliances = names.map(name => ({ name, count: 2, required: true }));
  const auto = resolveEffectiveBanPolicy(l);
  assert.deepEqual(auto.criticalOperators, ['砾']);
  assert.deepEqual(auto.coreCovenants, names);
  l.banPolicy = auto;
  assert.deepEqual(resolveEffectiveBanPolicy(l).coreCovenants, names);
  assert.equal(score(project(l), ['雪猎', '白铁']).score, 100);
  for (const name of names) l = toggleAllianceRequired(l, name);
  l.banPolicy!.criticalOperators = [];
  assert.deepEqual(resolveEffectiveBanPolicy(l).coreCovenants, []);
  assert.ok(project(l).cardCovenants?.length);
  assert.ok(score(project(l), []).score < 100);
  const noPolicy = { ...l, banPolicy: undefined };
  assert.deepEqual(resolveEffectiveBanPolicy(noPolicy).coreCovenants, []);
});

test('显式刚需优先于旧名单；非刚需标题、高阶词条、装备和过渡位不扣分', () => {
  const l = lineupWith('砾', '玛恩纳');
  l.banPolicy = { strictCoreOnly: false, coreCovenants: ['精准'], criticalOperators: ['砾'] };
  const comp = { ...project(l), covenants: ['3卡西米尔（刚需）', '2精准', '4坚守'] };
  comp.equipmentTips = [`${comp.phases.at(-1)!.phaseName} · 砾：精准狙击镜`];
  assert.equal(score(comp, [], ['精准', '坚守']).score, 100);
  assert.equal(score(comp, [], ['精准', '坚守'], false).score, 100);
  assert.equal(score(comp, [], ['卡西米尔']).score, 45);
  const legacy = { ...comp, covenants: ['3卡西米尔', '2精准'] };
  assert.ok(score(legacy, [], ['精准']).score < 100);
  assert.equal(score(comp, ['砾']).score, 45);
});

test('候选只来自同盟约未占用存活池；本数不猜，缺确认不降档', () => {
  const l = lineupWith('玛恩纳', '砾');
  l.stages.at(-1)!.recommendedLevel = 1;
  const comp = project(l);
  const one = score(comp, ['玛恩纳']);
  assert.equal(one.score, 95);
  assert.deepEqual(one.blockedReasons, ['【玛恩纳】被禁 → 可选替代【野鬃】（同池存活 1 人，未验证）']);
  assert.match(summarizeBlockedReasons(one.blockedReasons, ''), /可选替代·未验证.*野鬃/);
  for (const ev of [score(comp, ['玛恩纳'], [], false),
    evaluateCompUnderBans(comp, { bannedOperators: ['玛恩纳'], bannedCovenants: [] }),
    score(comp, ['玛恩纳', '野鬃']), score(project({ ...l, prepZone: ['野鬃'] }), ['玛恩纳'])]) {
    assert.equal(ev.score, 92);
    assert.doesNotMatch(ev.blockedReasons.join(''), /可选替代/);
  }
  const phase = comp.phases.at(-1)!;
  const noLevel = { ...comp, phases: [{ ...phase, shopTier: '' }] };
  const unresolved = score(noLevel, ['玛恩纳']);
  assert.equal(unresolved.score, 92);
  assert.match(unresolved.blockedReasons.join(''), /替代条件待确认/);
  assert.doesNotMatch(unresolved.statusLabel, /资料不足/);
  const oneUnit = { ...comp, phases: [{ ...phase, fieldOperators: phase.fieldOperators.slice(0, 1) }] };
  assert.equal(score(oneUnit, ['玛恩纳']).score, 95);
  assert.match(score({ ...comp, covenants: [] }, []).statusLabel, /资料不足/);
  assert.match(score({ ...comp, phases: [...comp.phases, { ...phase, fieldOperators: [] }] }, []).statusLabel, /资料不足/);
});

test('四人有候选也只扣 15，不触发多数阵亡；无替代保留主力和普通档', () => {
  const names = ['玛恩纳', '雪猎', '白铁', '忍冬'];
  const comp = project(lineupWith(...names));
  const result = score(comp, names);
  assert.equal(result.score, 85);
  assert.equal(result.status, 'optimal');
  assert.equal(result.blockedReasons.filter(r => r.includes('可选替代')).length, 4);
  const noPool = VISIBLE_BAN_OPERATORS.map(op => op.name);
  const isolated = { ...comp, covenants: ['1调和（刚需）'] };
  assert.equal(score(isolated, noPool).score, 40);
  assert.equal(score({ ...isolated, coverOps: ['玛恩纳'] }, ['玛恩纳', '野鬃', '砾', '历阵锐枪芬',
    '瑕光', '远牙', '薇薇安娜', '焰尾', '锏', '耀骑士临光']).score, 62);
});

test('转职底材持有者不重扣，其他被禁干员仍照评', () => {
  const comp = project(lineupWith('角峰', '雪猎'));
  comp.covenants = ['3谢拉格（刚需）', '3坚守（刚需）'];
  comp.equipmentTips = [`${comp.phases.at(-1)!.phaseName} · 角峰：变形同构体、坚守盾牌`];
  for (const criticalOperators of [['角峰'], []]) {
    const guide = { ...comp, banPolicy: { ...comp.banPolicy, criticalOperators } };
    const material = score(guide, [], ['坚守']);
    const result = score(guide, ['角峰'], ['坚守']);
    assert.equal(result.score, material.score);
    assert.match(result.blockedReasons.join(''), /转职底材/);
    assert.doesNotMatch(result.blockedReasons.join(''), /角峰/);
    assert.equal(score(guide, ['角峰', '雪猎'], ['坚守']).score, material.score - 5);
  }
});

async function fourSources(l: WorkshopLineup, id: string) {
  const record = (id: string, official: boolean) => ({
    id, sourceKind: 'plaza' as const, authorId: official ? null : 'test', authorNickname: official ? '官方' : '投稿',
    seasonId: l.seasonId, title: l.title, difficulty: l.category, strategist: l.strategist, lineup: l,
    likeCount: 0, commentCount: 0, favoriteCount: 0, warningFlag: false, createdAt: l.updatedAt, updatedAt: l.updatedAt,
  });
  const { plazaGuides } = buildPlazaGuidesAndMaps({
    ...EMPTY_PLAZA_CACHE, itemsById: { official: record(id, true), user: record('plaza-user-test', false) },
  }, getActiveSeasonCatalog());
  assert.deepEqual(plazaGuides.map(isOfficialPlazaComp), [true, false]);
  const local = { ...l, id: 'workshop-local-test', origin: 'local' as const, source: 'local' as const };
  return [...plazaGuides, project(local), project(await decodeLineupShareCode(await encodeLineupShareCode(local)))];
}

function compare(guides: MetaCompGuide[], bans: BanPickState) {
  const evaluations = guides.map(guide => {
    const { comp, ...evaluation } = evaluateCompUnderBans(guide, bans);
    assert.equal(comp, guide);
    return evaluation;
  });
  for (const ev of evaluations.slice(1)) assert.deepEqual(ev, evaluations[0], guides[0].id);
  return evaluations[0];
}

test('官方、投稿、工坊和离线分享码的分数、评级、原因、候选和建议一致', async () => {
  const l = lineupWith('玛恩纳', '野鬃', '砾');
  const guides = await fourSources(l, 'plaza-official-test');
  for (const confirmed of [false, true]) {
    const ev = compare(guides, { bannedCovenants: [], bannedOperators: ['玛恩纳'], confirmed });
    assert.equal(ev.score, confirmed ? 95 : 92);
  }
});

// 备份只在采编工作区提供，公开仓不收录生产阵容和作者信息。
const backup = process.env.PRTS_OFFICIAL_BACKUP;
if (backup) test('官方备份全量：四来源 × 禁选三态', async t => {
  const rows = JSON.parse(readFileSync(backup, 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(rows.length, 76);
  const catalog = getActiveSeasonCatalog();
  const shop = PACT_OPERATORS.filter(op => !op.isHidden);
  const hidden = new Set(PACT_OPERATORS.filter(op => op.isHidden).map(op => op.name));
  const stats = { optional: 0, one: 0, oneWithPool: 0, three: 0, threeWithPool: 0, fewerThanThree: 0 };
  for (const row of rows) {
    const l: WorkshopLineup = JSON.parse(row.comp_json);
    assert.equal(l.seasonId, 'act3autochess-v3_1_1');
    const guides = await fourSources(l, row.id);
    const evaluate = (bannedOperators: string[], bannedCovenants: string[] = [], confirmed = true) =>
      compare(guides, { bannedCovenants, bannedOperators, confirmed });
    const base = evaluate([]);
    assert.equal(base.score, 100, row.id);
    for (const a of l.alliances.filter(a => !a.required)) {
      assert.equal(evaluate([], [a.name]).score, base.score, `${row.id} ${a.name}`);
      assert.equal(evaluate([], [a.name], false).score, base.score, `${row.id} ${a.name}`);
      stats.optional++;
    }
    const critical = new Set(guides[0].banPolicy?.criticalOperators?.map(normalizeBanOperatorName));
    const terminal = l.stages.at(-1)!;
    const occupied = new Set([...terminal.units.map(u => u.opId), ...l.prepZone]);
    const names = terminal.units.map(u => u.opId).filter(n => !critical.has(normalizeBanOperatorName(n)));
    const check = (ops: string[]) => {
      const ev = evaluate(ops);
      const unknown = evaluate(ops, [], false);
      const noPool = ops.filter(name => {
        const bonds = hidden.has(name) ? [] : catalog.operatorByName.get(name)!.covenants;
        const pool = shop.filter(op => !occupied.has(op.name) && op.tier <= terminal.recommendedLevel + 1
          && op.bonds.some(bond => bonds.includes(bond)));
        const reason = ev.blockedReasons.find(r => r.startsWith(`【${name}】被禁 → 可选替代`));
        if (!pool.length) {
          assert.equal(reason, undefined, name);
          return true;
        }
        const match = reason?.match(/可选替代【([^】]+)】（同池存活 (\d+) 人，未验证）$/);
        assert.ok(match, `${row.id} ${name}`);
        assert.equal(Number(match[2]), pool.length, name);
        const shown = match[1].split('/');
        assert.equal(new Set(shown).size, Math.min(2, pool.length));
        for (const alt of shown) assert.ok(pool.some(op => op.name === alt), `${name} → ${alt}`);
        return false;
      });
      const count = ops.length - noPool.length;
      assert.doesNotMatch(unknown.blockedReasons.join(''), /可选替代/);
      assert.ok(unknown.score <= ev.score, `${row.id} ${ops}`);
      const residual = noPool.length ? evaluate(noPool, [], false).score : base.score;
      assert.equal(ev.score, residual - Math.min(15, 5 * count), `${row.id} ${ops}`);
      if (count === ops.length) {
        assert.equal(ev.status, 'optimal');
        stats[ops.length === 1 ? 'oneWithPool' : 'threeWithPool']++;
      }
      stats[ops.length === 1 ? 'one' : 'three']++;
    };
    names.forEach(n => check([n]));
    if (names.length < 3) stats.fewerThanThree++;
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      for (let k = j + 1; k < names.length; k++) check([names[i], names[j], names[k]]);
    }
  }
  t.diagnostic(JSON.stringify(stats));
});
