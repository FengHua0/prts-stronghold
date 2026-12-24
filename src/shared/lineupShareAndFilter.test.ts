import test from 'node:test';
import assert from 'node:assert/strict';
import { META_COMPS } from '../data/strongholdData';
import { getActiveSeasonCatalog } from '../data/seasonCatalog';
import { createWorkshopLineupCopy, suggestedCopyTitle } from './lineupCopy';
import { containsBlockedWord, normalizeForModeration, sanitizeUserText, validateCleanText } from './blockedWords.mjs';
import {
  sanitizeLegacyReferenceImageUrl,
  validLineup,
} from './lineupSchema';
import {
  decodeLineupShareCode,
  createPreferredShareCode,
  encodeLineupShareCode,
  extractShortShareCode,
  extractShortShareCodeKey,
  formatShareCodeMessage,
  importLineupFromShareInput,
  isShareCodeInput,
} from './lineupShareCode';
import { createCloudShareCode, getCachedCompComments, listCompComments, prefetchCompComments, setCachedCompComments } from './plazaApi';
import {
  addMapFormation,
  addUnitToStage,
  createDefaultWorkshopLineup,
  metaCompGuideToWorkshopLineup,
  placeUnitOnMap,
  setUnitDirectionOnMap,
  toggleEquipOnUnit,
  updateStageUnit,
  updateWorkshopRound,
  workshopLineupToMetaCompGuide,
} from '../desktop/lineupWorkshopModel';
import { extractPrepWarning } from '../desktop/lineupInfographic';
import {
  deleteSavedWorkshopLineup, importSavedWorkshopLineup, loadSavedWorkshopLineups, loadWorkshopDraft,
  saveWorkshopDraft, upsertSavedWorkshopLineup,
} from '../desktop/lineupWorkshopStorage';
import {
  isIdbImageRef,
  migrateInlineLineupImages,
  peekResolvedLineupImageUrl,
  resolveLineupImageUrl,
  storeLineupImage,
} from '../desktop/lineupImageStore';
import {
  DEFAULT_SOURCE_FILTER,
  filterAndSortEvaluations,
  toggleCompSourceFilter,
} from '../desktop/compFavorites';
import type { CompBanEvaluation } from '../utils/tacticalLogic';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

test('lineupSchema validates module/elite/cloud fields and sanitizes legacy reference URLs', () => {
  const catalog = getActiveSeasonCatalog();
  let lineup = createDefaultWorkshopLineup(catalog);
  lineup = addUnitToStage(lineup, lineup.stages[0].id, '砾', catalog).lineup;
  lineup = updateStageUnit(lineup, lineup.stages[0].id, '砾', {
    skill: 1,
    module: 'none',
    elite: 1,
    isCore: true,
    equips: ['红色注射器'],
  }, catalog);
  lineup = {
    ...lineup,
    title: '测试模组与云端字段',
    cloudCompId: 'cloud-123',
    origin: 'local',
    likeCount: 18,
    commentCount: 4,
  };
  assert.equal(validLineup(lineup), true);

  const badModule = structuredClone(lineup) as unknown as Record<string, unknown>;
  ((badModule.stages as Array<Record<string, unknown>>)[0].units as Array<Record<string, unknown>>)[0].module = 'Z';
  assert.equal(validLineup(badModule), false);

  const badElite = structuredClone(lineup) as unknown as Record<string, unknown>;
  ((badElite.stages as Array<Record<string, unknown>>)[0].units as Array<Record<string, unknown>>)[0].elite = 3;
  assert.equal(validLineup(badElite), false);

  assert.equal(sanitizeLegacyReferenceImageUrl('/assets/community/foo.jpg'), '');
  assert.equal(sanitizeLegacyReferenceImageUrl('/assets/aegir-guide/s01.jpg'), '');
  assert.equal(sanitizeLegacyReferenceImageUrl('/assets/aistudio/foo.png'), '');
  assert.equal(sanitizeLegacyReferenceImageUrl('idb://lineup-img/abcdef0123456789abcdef01'), 'idb://lineup-img/abcdef0123456789abcdef01');
  assert.equal(sanitizeLegacyReferenceImageUrl('https://cdn.arknightsprts.ggff.net/media/abc.webp'), 'https://cdn.arknightsprts.ggff.net/media/abc.webp');
});

test('unit module and elite markers round-trip cleanly and auto-populate prep warnings', () => {
  const catalog = getActiveSeasonCatalog();
  let lineup = createDefaultWorkshopLineup(catalog);
  lineup = addUnitToStage(lineup, lineup.stages[0].id, '砾', catalog).lineup;
  lineup = updateStageUnit(lineup, lineup.stages[0].id, '砾', {
    skill: 1,
    module: 'none',
    elite: 1,
    equips: ['红色注射器'],
    note: '开局放右上',
  }, catalog);
  lineup = { ...lineup, title: '砾模组测试' };

  const warning = extractPrepWarning(lineup);
  assert.match(warning, /砾：卸模组、卡普通、带1技能/);

  const guide = workshopLineupToMetaCompGuide(lineup, catalog);
  assert.match(guide.phases[0].fieldOperators[0].note ?? '', /1技能 · 卸模组 · 卡普通 · 红色注射器/);

  const restored = metaCompGuideToWorkshopLineup(guide, catalog);
  const restoredUnit = restored.stages[0].units.find(u => u.opId === '砾');
  assert.ok(restoredUnit);
  assert.equal(restoredUnit.skill, 1);
  assert.equal(restoredUnit.module, 'none');
  assert.equal(restoredUnit.elite, 1);
  assert.deepEqual(restoredUnit.equips, ['红色注射器']);
  assert.equal(restoredUnit.note, '开局放右上');
});

test('lineupImageStore stores data URLs behind idb:// refs and migrates inline images out of localStorage', async () => {
  const sampleDataUrl = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  const ref = await storeLineupImage(sampleDataUrl);
  assert.equal(isIdbImageRef(ref), true);
  assert.equal(peekResolvedLineupImageUrl(ref), sampleDataUrl);
  assert.equal(await resolveLineupImageUrl(ref), sampleDataUrl);

  const catalog = getActiveSeasonCatalog();
  const base = createDefaultWorkshopLineup(catalog);
  const withInline: ReturnType<typeof createDefaultWorkshopLineup> = {
    ...base,
    title: '含内联图',
    summary: { ...base.summary, referenceImageUrl: sampleDataUrl, referenceImageSource: 'custom' },
  };
  const withLegacy: ReturnType<typeof createDefaultWorkshopLineup> = {
    ...base,
    id: 'workshop-legacy',
    title: '含旧图',
    summary: { ...base.summary, referenceImageUrl: '/assets/community/old.png', referenceImageSource: 'custom' },
  };
  const storage = createMemoryStorage();
  assert.equal(saveWorkshopDraft(withInline, storage), false);
  assert.equal(upsertSavedWorkshopLineup(withInline, storage), false);
  storage.setItem('stronghold.workshop.lineups.v1', JSON.stringify([withInline, withLegacy]));
  storage.setItem('stronghold.workshop.draft.v1', JSON.stringify({ savedAt: '2026-12-01T00:00:00.000Z', lineup: withInline }));

  const migrated = await migrateInlineLineupImages(storage);
  assert.equal(migrated, 3);
  const savedAfter = JSON.parse(storage.getItem('stronghold.workshop.lineups.v1')!);
  assert.equal(isIdbImageRef(savedAfter[0].summary.referenceImageUrl), true);
  assert.equal(savedAfter[1].summary.referenceImageUrl, '');
  assert.equal(savedAfter[1].summary.referenceImageSource, undefined);
  const draftAfter = JSON.parse(storage.getItem('stronghold.workshop.draft.v1')!);
  assert.equal(isIdbImageRef(draftAfter.lineup.summary.referenceImageUrl), true);

  storage.setItem('stronghold.workshop.lineups.v1', JSON.stringify([withInline]));
  const migration = migrateInlineLineupImages(storage);
  const replacement = createWorkshopLineupCopy(base);
  storage.setItem('stronghold.workshop.lineups.v1', JSON.stringify([replacement]));
  await migration;
  assert.deepEqual(loadSavedWorkshopLineups(storage), [replacement]);
  storage.setItem('stronghold.workshop.draft.v1', JSON.stringify({ savedAt: base.updatedAt, lineup: withInline }));
  storage.removeItem('stronghold.workshop.lineups.v1');
  const draftMigration = migrateInlineLineupImages(storage);
  assert.ok(saveWorkshopDraft(replacement, storage));
  await draftMigration;
  assert.deepEqual(loadWorkshopDraft(storage)?.lineup, replacement);
});

test('复制保留原序列和全部创作字段，移除线上身份；显式同内容副本与导入判重互不干扰', async () => {
  const storage = createMemoryStorage();
  const catalog = getActiveSeasonCatalog();
  const oldImage = 'data:image/png;base64,' + 'A'.repeat(300_000);
  const originalImage = await storeLineupImage(oldImage);
  let base = createDefaultWorkshopLineup(catalog);
  const stage = base.stages[2].id;
  for (const name of ['砾', '灰喉', '折桠']) base = addUnitToStage(base, stage, name, catalog).lineup;
  base = updateStageUnit(base, stage, '砾', { equips: ['维式重锤'], isCore: true, note: '前排' });
  for (let round = 1; round <= 15; round++) base = updateWorkshopRound(base, round, { instruction: `手填 ${round}` });
  for (const map of catalog.maps.slice(0, 2)) {
    base = addMapFormation(base, map.id, '备用');
    for (const form of base.mapPositions[map.id]) {
      base = placeUnitOnMap(base, map.id, form.formationId, '砾', 2, 0, catalog, 'left');
    }
  }
  const input = {
    ...base, title: '投稿阵容', seasonId: 'act3autochess-v3_1', strategist: '阿米娅', strategistNote: '保留',
    source: 'community', origin: 'plaza', cloudCompId: 'post', author: { nickname: '作者', deviceId: 'author-id' },
    likeCount: 5, favoriteCount: 7, commentCount: 9, prepZone: ['逻各斯'], coverOps: ['砾'],
    allianceRequirements: { 不屈: true, 调和: false },
    banPolicy: { strictCoreOnly: true, criticalOperators: ['砾'], coreCovenants: ['不屈'] },
    summary: { build: '构筑', tempo: '节奏', gear: '出装', referenceImageUrl: originalImage, referenceImageSource: 'auto' },
  } satisfies typeof base;
  assert.ok(upsertSavedWorkshopLineup(input, storage));
  const [original] = loadSavedWorkshopLineups(storage);
  const snapshot = structuredClone(original);
  let copy = createWorkshopLineupCopy(original);
  assert.notEqual(copy.id, original.id);
  assert.match(copy.id, /^workshop-/);
  assert.equal(copy.title, '投稿阵容 副本');
  assert.equal(createWorkshopLineupCopy(original, '  ').title, copy.title);
  assert.equal(suggestedCopyTitle('  '), '未命名阵容 副本');
  assert.equal(suggestedCopyTitle('名'.repeat(28)), '名'.repeat(25) + ' 副本');
  const { cloudCompId, author, likeCount, favoriteCount, commentCount, ...local } = snapshot;
  assert.deepEqual(copy, { ...local, id: copy.id, title: copy.title, updatedAt: copy.updatedAt, source: 'local', origin: 'local' });
  assert.notEqual(copy.stages[2].units[0].equips, original.stages[2].units[0].equips);
  assert.notEqual(copy.rounds[14], original.rounds[14]);
  assert.notEqual(copy.mapPositions['bf-01'][1].placements[0], original.mapPositions['bf-01'][1].placements[0]);
  assert.notEqual(copy.banPolicy?.criticalOperators, original.banPolicy?.criticalOperators);
  assert.equal(workshopLineupToMetaCompGuide(copy).sourceKind, 'custom');
  assert.equal(workshopLineupToMetaCompGuide(copy).cloudCompId, undefined);
  assert.equal(workshopLineupToMetaCompGuide(original).cloudCompId, 'post');
  assert.ok(saveWorkshopDraft(copy, storage));
  assert.equal(loadSavedWorkshopLineups(storage).length, 1);
  copy = loadWorkshopDraft(storage)!.lineup;
  copy = updateWorkshopRound(copy, 15, { level: 6, instruction: '末轮替换' });
  copy = toggleEquipOnUnit(copy, stage, '砾', '盟约之币');
  copy = setUnitDirectionOnMap(copy, 'bf-01', 'formation-2', '砾', 'up');
  copy.summary.referenceImageUrl = await storeLineupImage('data:image/png;base64,BBBB');
  copy.summary.referenceImageSource = 'custom';
  assert.ok(upsertSavedWorkshopLineup(copy, storage));
  const [reopened, untouched] = loadSavedWorkshopLineups(storage);
  assert.deepEqual(untouched, snapshot);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(reopened, { ...copy, updatedAt: reopened.updatedAt });
  assert.equal(reopened.mapPositions['bf-01'][1].placements[0].dir, 'up');
  assert.equal(reopened.stages[2].units[0].equips.length, 2);
  assert.equal(reopened.rounds[14].instruction, '末轮替换');
  assert.ok(upsertSavedWorkshopLineup({ ...copy, title: '原位改名' }, storage));
  const identical = createWorkshopLineupCopy(original, original.title);
  assert.ok(upsertSavedWorkshopLineup(identical, storage));
  assert.equal(importSavedWorkshopLineup(createWorkshopLineupCopy(original, original.title), storage).duplicate, true);
  assert.equal(loadSavedWorkshopLineups(storage).length, 3);
  assert.ok(deleteSavedWorkshopLineup(identical.id, storage));
  assert.ok(deleteSavedWorkshopLineup(copy.id, storage));
  assert.deepEqual(loadSavedWorkshopLineups(storage), [snapshot]);
  assert.equal(await resolveLineupImageUrl(snapshot.summary.referenceImageUrl), oldImage);
  assert.doesNotMatch(storage.getItem('stronghold.workshop.lineups.v1')!, /data:image/);
  assert.doesNotMatch(storage.getItem('stronghold.workshop.draft.v1')!, /data:image/);
});

test('PRTS1 share code round-trips cleanly from chat text and rejects tampered tokens', async () => {
  const catalog = getActiveSeasonCatalog();
  let lineup = createDefaultWorkshopLineup(catalog);
  lineup = addUnitToStage(lineup, lineup.stages[0].id, '砾', catalog).lineup;
  lineup = updateStageUnit(lineup, lineup.stages[0].id, '砾', {
    skill: 1,
    module: 'none',
    elite: 1,
    isCore: true,
    equips: ['红色注射器'],
  }, catalog);
  lineup = updateWorkshopRound(lineup, 2, { level: 2, instruction: 'R2 升二找砾' });
  const firstMap = catalog.maps[0];
  const deployCell = firstMap.tiles.flatMap((row, y) => row.map((kind, x) => ({ kind, x, y })))
    .find(c => c.kind === 'ground' || c.kind === 'high')!;
  lineup = placeUnitOnMap(lineup, firstMap.id, 'formation-1', '砾', deployCell.x, deployCell.y, catalog, 'down');
  lineup = {
    ...lineup,
    title: '沙砾测试分享码',
    strategist: '森蚺',
    summary: {
      build: '测试构筑',
      tempo: '二本循环',
      gear: '红色注射器',
      referenceImageUrl: 'data:image/png;base64,AAA=',
      referenceImageSource: 'custom',
    },
  };

  const code = await encodeLineupShareCode(lineup);
  assert.equal(code.startsWith('PRTS1-'), true);
  const chatMsg = `群友速抄 -> ${formatShareCodeMessage(lineup, code)} （亲测好用）`;
  const decoded = await decodeLineupShareCode(chatMsg, catalog.maps.map(m => m.id));
  assert.equal(decoded.title, '沙砾测试分享码');
  assert.equal(decoded.stages[0].units[0].module, 'none');
  assert.equal(decoded.stages[0].units[0].elite, 1);
  assert.equal(decoded.rounds[1].isManual, true);
  assert.equal(decoded.rounds[1].instruction, 'R2 升二找砾');
  assert.equal(decoded.mapPositions[firstMap.id][0].placements[0].dir, 'down');
  assert.equal(decoded.summary.referenceImageUrl, '');

  await assert.rejects(() => decodeLineupShareCode('PRTS1-invalid_corrupted_token_payload_123'), /分享码/);
});

test('share inputs recognize short and offline tokens in surrounding text', () => {
  const short = '群聊 → prts#abcd2345。';
  assert.equal(extractShortShareCode(short), 'PRTS#ABCD2345');
  assert.equal(extractShortShareCodeKey(short), 'ABCD2345');
  assert.equal(isShareCodeInput(short), true);
  assert.equal(isShareCodeInput('群聊 → PRTS1-abCD_2345。'), true);
  assert.equal(isShareCodeInput('PRTS#AB'), false);
  assert.equal(extractShortShareCodeKey('PRTS1-abCD_2345'), null);
});

test('preferred share codes import cached content as independent local lineups and fall back offline', async t => {
  const lineup = createDefaultWorkshopLineup(getActiveSeasonCatalog());
  const code = 'ABCD2345';
  const shortCode = 'PRTS#' + code;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string, options?: RequestInit) => {
    if (options?.method === 'POST') return Response.json({ ok: true, code, shortCode }, { status: 201 });
    return Response.json({ ok: true, code, shortCode, lineup: { ...lineup, mapPositions: {} }, createdAt: lineup.updatedAt });
  });
  const shared = await createPreferredShareCode(lineup);
  assert.deepEqual(shared, { code: shortCode, mode: 'short', message: formatShareCodeMessage(lineup, shortCode) });
  const first = await importLineupFromShareInput(shared.message, ['demo']);
  first.summary.build = '编辑已导入阵容';
  const second = await importLineupFromShareInput(shortCode.toLowerCase(), ['demo']);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.notEqual(first.id, second.id);
  assert.equal(second.summary.build, lineup.summary.build);
  assert.deepEqual(second.mapPositions.demo[0].placements, []);
  assert.equal(second.source, 'local');
  assert.equal(second.origin, 'local');
  assert.equal(validLineup(second), true);
  fetchMock.mock.mockImplementation(async () => Response.json({}, { status: 503 }));
  const offline = await createPreferredShareCode(lineup);
  assert.equal(offline.mode, 'offline');
  assert.match(offline.code, /^PRTS1-/);
  assert.equal((await importLineupFromShareInput(offline.message)).seasonId, lineup.seasonId);
  await assert.rejects(importLineupFromShareInput('无效输入'), /未识别/);
  fetchMock.mock.mockImplementation((_url: string, options?: RequestInit) =>
    new Promise<Response>((_, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('timeout')))));
  await assert.rejects(createCloudShareCode(lineup, 5), /无法连接/);
});

test('comment prefetch shares pending reads, revalidates after 60 seconds and isolates viewers', async t => {
  const id = 'test-comments-swr';
  const clock = t.mock.method(Date, 'now', () => 1000);
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, items: [] }));
  assert.equal(getCachedCompComments(id), null);
  prefetchCompComments(id);
  prefetchCompComments(id);
  await listCompComments(id);
  prefetchCompComments(id);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(getCachedCompComments(id), { items: [], fresh: true });
  clock.mock.mockImplementation(() => 61_000);
  assert.equal(getCachedCompComments(id)?.fresh, false);
  prefetchCompComments(id);
  await listCompComments(id);
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(getCachedCompComments(id)?.fresh, true);
  assert.equal(getCachedCompComments(id, 'session-123'), null);
  setCachedCompComments(id, [], 'session-123');
  assert.equal(getCachedCompComments(id, 'session-123')?.fresh, true);
});

test('compFavorites supports exclusive all/local/online/favorite selection, sequence filtering and 4-mode sorting', () => {
  let state = DEFAULT_SOURCE_FILTER;
  assert.deepEqual(state, { all: true, tags: [] });

  state = toggleCompSourceFilter(state, 'local');
  assert.deepEqual(state, { all: false, tags: ['local'] });

  state = toggleCompSourceFilter(state, 'favorite');
  assert.deepEqual(state, { all: false, tags: ['favorite'] });

  state = toggleCompSourceFilter(state, 'favorite');
  assert.deepEqual(state, { all: false, tags: ['favorite'] });

  state = toggleCompSourceFilter(state, 'online');
  assert.deepEqual(state, { all: false, tags: ['online'] });

  state = toggleCompSourceFilter({ all: false, tags: ['online', 'favorite'] }, 'all');
  assert.deepEqual(state, { all: true, tags: [] });

  const makeEval = (overrides: Partial<CompBanEvaluation['comp']>, score = 100): CompBanEvaluation => ({
    comp: {
      ...META_COMPS[0],
      ...overrides,
    },
    status: score >= 100 ? 'optimal' : 'viable',
    score,
    statusLabel: `${score}`,
    blockedReasons: [],
    safeHighlights: [],
    pivotAdvice: '',
  });

  const evals: CompBanEvaluation[] = [
    makeEval({ id: 'builtin-1', title: '本地内置', sourceKind: 'builtin', likeCount: 10, commentCount: 2, updatedAt: '2026-11-30T10:00:00Z' }, 100),
    makeEval({ id: 'workshop-1', title: '本地自建', seasonId: 'act3autochess-v3_1_1', sourceKind: 'custom', likeCount: 5, commentCount: 9, updatedAt: '2026-12-01T10:00:00Z' }, 95),
    makeEval({ id: 'plaza-1', title: '线上广场', sourceKind: 'plaza', likeCount: 40, commentCount: 1, updatedAt: '2026-11-29T10:00:00Z' }, 80),
  ];

  for (const sequence of ['seq1', 'seq0'] as const) {
    const result = filterAndSortEvaluations(evals, {
      difficulty: '全部', sourceFilter: DEFAULT_SOURCE_FILTER, sortMode: 'fit', favoriteIds: new Set(), sequence,
    });
    assert.deepEqual(result.map(e => e.comp.id), sequence === 'seq1' ? ['workshop-1'] : ['builtin-1', 'plaza-1']);
  }

  assert.deepEqual(
    filterAndSortEvaluations(evals, {
      difficulty: '全部',
      sourceFilter: { all: false, tags: ['local'] },
      sortMode: 'fit',
      favoriteIds: new Set(),
    }).map(e => e.comp.id),
    ['builtin-1', 'workshop-1'],
  );

  assert.deepEqual(
    filterAndSortEvaluations(evals, {
      difficulty: '全部',
      sourceFilter: DEFAULT_SOURCE_FILTER,
      sortMode: 'likes',
      favoriteIds: new Set(),
    }).map(e => e.comp.id),
    ['plaza-1', 'builtin-1', 'workshop-1'],
  );

  assert.deepEqual(
    filterAndSortEvaluations(evals, {
      difficulty: '全部',
      sourceFilter: DEFAULT_SOURCE_FILTER,
      sortMode: 'comments',
      favoriteIds: new Set(),
    }).map(e => e.comp.id),
    ['workshop-1', 'builtin-1', 'plaza-1'],
  );

  assert.deepEqual(
    filterAndSortEvaluations(evals, {
      difficulty: '全部',
      sourceFilter: DEFAULT_SOURCE_FILTER,
      sortMode: 'date',
      favoriteIds: new Set(),
    }).map(e => e.comp.id),
    ['workshop-1', 'builtin-1', 'plaza-1'],
  );

  assert.deepEqual(
    filterAndSortEvaluations(evals, {
      difficulty: '全部',
      sourceFilter: { all: false, tags: ['favorite'] },
      sortMode: 'fit',
      favoriteIds: new Set(['plaza-1']),
    }).map(e => e.comp.id),
    ['plaza-1'],
  );
});

test('importSavedWorkshopLineup deduplicates repeated imports of identical lineup content and preserves seq0 on legacy comps', async () => {
  const catalog = getActiveSeasonCatalog();
  const base = metaCompGuideToWorkshopLineup(META_COMPS[0], catalog, { targetSeasonId: META_COMPS[0].seasonId || 'seq0' });
  assert.equal(base.seasonId, 'seq0');
  const code = await encodeLineupShareCode(base);
  const firstDecoded = await decodeLineupShareCode(code, catalog.maps.map(m => m.id));
  assert.equal(firstDecoded.seasonId, 'seq0');
  const secondDecoded = await decodeLineupShareCode(code, catalog.maps.map(m => m.id));
  assert.notEqual(firstDecoded.id, secondDecoded.id);

  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    removeItem: (k: string) => { backing.delete(k); },
  };

  const first = importSavedWorkshopLineup(firstDecoded, mockStorage);
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(loadSavedWorkshopLineups(mockStorage).length, 1);

  const second = importSavedWorkshopLineup(secondDecoded, mockStorage);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.lineup.id, first.lineup.id);
  assert.equal(loadSavedWorkshopLineups(mockStorage).length, 1);
});

test('blockedWords strips invisible format characters and NFKC full-width bypasses', () => {
  const evasions = ['代\u2060练', '傻\u00AD逼', '赌\uFE0F博', 'ｎｍｓｌ', '加ｖｘ'];
  for (const text of evasions) {
    assert.equal(containsBlockedWord(text), true, `expected blocked: ${JSON.stringify(text)}`);
    assert.equal(validateCleanText(text, { minLen: 1, maxLen: 80 }).ok, false);
  }
  assert.equal(sanitizeUserText('代\u2060练\u034F\u061C\u180E\uFE0F'), '代练');
  assert.equal(normalizeForModeration('加\u{E0020}ｖｘ'), '加vx');
  assert.equal(containsBlockedWord('森蚺沙砾机 · 序列 I'), false);
});
