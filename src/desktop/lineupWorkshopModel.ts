import { clonePlainData } from '../shared/clonePlainData';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import { getActiveSeasonCatalog, romanTiers, type SeasonCatalog, type SeasonOperatorEntry } from '../data/seasonCatalog';
import type { MetaCompGuide, TileKind } from '../data/strongholdData';
import {
  sanitizeLegacyReferenceImageUrl,
  type WorkshopAlliance,
  type WorkshopBanPolicy,
  type WorkshopDifficulty,
  type WorkshopDirection,
  type WorkshopFormation,
  type WorkshopLineup,
  type WorkshopPlacement,
  type WorkshopRound,
  type WorkshopStage,
  type WorkshopUnit,
  type WorkshopUnitElite,
  type WorkshopUnitModule,
} from '../shared/lineupSchema';

export type {
  WorkshopAlliance,
  WorkshopBanPolicy,
  WorkshopDifficulty,
  WorkshopDirection,
  WorkshopFormation,
  WorkshopLineup,
  WorkshopPlacement,
  WorkshopRound,
  WorkshopStage,
  WorkshopUnit,
  WorkshopUnitElite,
  WorkshopUnitModule,
};

export const DEFAULT_WORKSHOP_TEMPLATE_ID = 'ursus-gravel-machine';
export const DEFAULT_WORKSHOP_TEMPLATE_TITLE = '默认模板';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.trunc(value)));
export const terminalAllianceStageId = (l: WorkshopLineup, fallbackStageId = '') =>
  [...l.stages].reverse().find(s => s.units.length > 0)?.id ?? fallbackStageId ?? l.stages.at(-1)?.id ?? '';
const finalStageId = (l: WorkshopLineup) => terminalAllianceStageId(l);
const stageName = (index: number, start: number, end: number) => `${index + 1}·${start}-${end}回合`;
function newStage(index: number, start: number, end: number, level: number): WorkshopStage {
  return {id: `stage-${index + 1}`, name: stageName(index, start, end), startRound: start, endRound: end,
    recommendedLevel: level, stageNote: '', gearNote: '', units: []};
}
function nextId(prefix: string, existing: string[]) {
  let i = 1;
  while (existing.includes(`${prefix}-${i}`)) i++;
  return `${prefix}-${i}`;
}
function createFormation(formations: WorkshopFormation[]): WorkshopFormation {
  return { formationId: nextId('formation', formations.map(f => f.formationId)), name: `阵型 ${formations.length + 1}`, condition: '', placements: [] };
}
export function createDefaultWorkshopLineup(catalog = getActiveSeasonCatalog()): WorkshopLineup {
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('');
  return recomputeDerivedRounds({
    id: `workshop-${id}`, schemaVersion: 1, seasonId: catalog.seasonId, title: '', category: '进阶公式',
    strategist: '', strategistNote: '', summary: {build: '', tempo: '', gear: '', referenceImageUrl: ''},
    alliances: [], stages: [newStage(0, 1, 2, 1), newStage(1, 3, 8, 3), newStage(2, 9, 15, 5)],
    prepZone: [], rounds: [], mapPositions: Object.fromEntries(catalog.maps.map(m => [m.id, [createFormation([])]])),
    source: 'local', updatedAt: new Date().toISOString(),
  });
}

export function recomputeDerivedRounds(lineup: WorkshopLineup): WorkshopLineup {
  const rounds = Array.from({length: 15}, (_, i) => {
    const round = i + 1;
    const manual = lineup.rounds.find(r => r.round === round && r.isManual);
    if (manual) return {...manual};
    const stage = lineup.stages.find(s => s.startRound <= round && round <= s.endRound);
    return {round, level: stage?.recommendedLevel ?? 1, instruction: stage?.stageNote.split(/\r?\n/, 1)[0] ?? '', isManual: false};
  });
  return {...lineup, rounds};
}
export function updateWorkshopRound(lineup: WorkshopLineup, round: number, patch: Partial<Pick<WorkshopRound, 'level' | 'instruction'>>) {
  return {...lineup, rounds: lineup.rounds.map(r => r.round === round ? {...r, ...patch, isManual: true} : r)};
}
export function resetWorkshopRoundToDerived(lineup: WorkshopLineup, round: number) {
  return recomputeDerivedRounds({...lineup, rounds: lineup.rounds.filter(r => r.round !== round)});
}
function withStages(lineup: WorkshopLineup, stages: WorkshopStage[]) {
  return recomputeDerivedRounds({...lineup, stages: stages.map((s, i) => /^\d+·\d+-\d+回合$/.test(s.name)
    ? {...s, name: stageName(i, s.startRound, s.endRound)} : s)});
}
type StageMeta = Partial<Omit<WorkshopStage, 'id' | 'units'>>;
export function updateStageMeta(lineup: WorkshopLineup, stageId: string, patch: StageMeta) {
  const stages = lineup.stages.map(s => ({...s}));
  const i = stages.findIndex(s => s.id === stageId);
  if (i < 0) return {...lineup};
  const previous = stages[i];
  const last = stages.length - 1;
  const earliest = i + 1;
  const latest = 15 - last + i;
  const requestedEnd = i === last ? 15 : clamp(Number.isFinite(patch.endRound) ? patch.endRound! : previous.endRound, earliest, latest);
  const start = i === 0 ? 1 : Number.isFinite(patch.startRound) ? clamp(patch.startRound!, earliest, latest) : Math.min(previous.startRound, requestedEnd);
  const end = Math.max(start, requestedEnd);
  stages[i] = {...previous, ...patch, startRound: start, endRound: end};
  for (let j = i - 1; j >= 0; j--) {
    stages[j].endRound = stages[j + 1].startRound - 1;
    stages[j].startRound = Math.min(stages[j].startRound, stages[j].endRound);
  }
  for (let j = i + 1; j <= last; j++) {
    stages[j].startRound = stages[j - 1].endRound + 1;
    stages[j].endRound = Math.max(stages[j].endRound, stages[j].startRound);
  }
  return withStages(lineup, stages);
}
export function addWorkshopStage(lineup: WorkshopLineup, afterStageId?: string, catalog = getActiveSeasonCatalog()) {
  const splittable = lineup.stages.filter(s => s.startRound < s.endRound);
  const target = splittable.find(s => s.id === afterStageId) ?? splittable.sort((a,b) => (b.endRound-b.startRound) - (a.endRound-a.startRound))[0];
  if (!target) return {...lineup};
  const mid = Math.floor((target.startRound + target.endRound) / 2);
  const id = nextId('stage', lineup.stages.map(s => s.id));
  const split = {...clonePlainData(target), id, name: stageName(0, mid + 1, target.endRound), startRound: mid + 1};
  const result = withStages(lineup, lineup.stages.flatMap(s => s === target ? [{...s, endRound: mid}, split] : [s]));
  return withAlliances(result, id, catalog);
}
export function removeWorkshopStage(lineup: WorkshopLineup, stageId: string, catalog = getActiveSeasonCatalog()) {
  const i = lineup.stages.findIndex(s => s.id === stageId);
  if (i < 0 || lineup.stages.length <= 1) return {...lineup};
  const target = lineup.stages[i];
  const stages = lineup.stages.filter(s => s !== target).map((s,j) => {
    if (i === 0 && j === 0) return {...s, startRound: 1};
    return j === i - 1 ? {...s, endRound: target.endRound} : s;
  });
  return withAlliances(withStages(lineup, stages), stages[Math.max(0, i-1)].id, catalog);
}

function operator(name: string, catalog: SeasonCatalog) {
  return catalog.operatorByName.get(name) ?? catalog.operatorByName.get(catalog.charIdToOperator[name])
    ?? catalog.operatorByName.get(`“${name}”`);
}
function unitFor(name: string, op?: SeasonOperatorEntry): WorkshopUnit {
  return {opId: op?.name ?? name, tier: op?.tier ?? 1, skill: 0, isCore: false, equips: [], note: ''};
}
export const SHAPESHIFTER_EQUIP_NAME = '变形同构体';

export function hasShapeshifterEquip(
  equips: readonly string[],
  catalog: SeasonCatalog = getActiveSeasonCatalog(),
): boolean {
  return equips.some(item => {
    if (item === SHAPESHIFTER_EQUIP_NAME) return true;
    const equip = catalog.equips.find(e => e.name === item || e.id === item);
    return equip?.name === SHAPESHIFTER_EQUIP_NAME;
  });
}

function collectUnitsAllianceMembers(
  units: readonly WorkshopUnit[],
  prepZone: readonly string[],
  catalog: SeasonCatalog,
) {
  const members = new Map<string, Set<string>>();
  const assistMembers = new Map<string, Set<string>>();
  const regularMembers = new Map<string, Set<string>>();
  function record(target: Map<string, Set<string>>, name: string, bond: string) {
    if (!target.has(bond)) target.set(bond, new Set());
    target.get(bond)!.add(name);
  }
  function count(name: string, bond: string, isAssist: boolean) {
    record(members, name, bond);
    record(isAssist ? assistMembers : regularMembers, name, bond);
  }
  for (const unit of units) {
    const op = operator(unit.opId, catalog);
    const name = op?.name ?? unit.opId;
    const isAssist = op?.isAssist === true;
    for (const bond of op?.covenants ?? []) count(name, bond, isAssist);
    if (hasShapeshifterEquip(unit.equips, catalog)) {
      for (const item of unit.equips) {
        const equip = catalog.equips.find(e => e.name === item || e.id === item);
        if (equip?.category === '转职装备' && equip.covenant) count(name, equip.covenant, false);
      }
    }
  }
  for (const name of prepZone) {
    const op = operator(name, catalog);
    if (!op) continue;
    const isAssist = op.isAssist === true;
    for (const bond of op.covenants) {
      if (['远见', '奇迹', '投资人'].includes(bond)) count(op.name, bond, isAssist);
    }
  }
  return { members, assistMembers, regularMembers };
}
function collectStageAllianceMembers(
  lineup: Pick<WorkshopLineup, 'stages' | 'prepZone'>,
  stageId: string,
  catalog: SeasonCatalog,
) {
  const stage = lineup.stages.find(s => s.id === stageId);
  return collectUnitsAllianceMembers(stage?.units ?? [], lineup.prepZone, catalog);
}
function mapAllianceEntries(
  members: Map<string, Set<string>>,
  lineup: Pick<WorkshopLineup, 'alliances' | 'allianceRequirements'>,
  catalog: SeasonCatalog,
  harmonyBoost: boolean | ReadonlySet<string> = true,
): WorkshopAlliance[] {
  const hasStageHarmony = harmonyBoost === true && (members.get('调和')?.size ?? 0) >= 1;
  return Array.from(members, ([name, ops]) => {
    const core = catalog.coreCovenants.includes(name);
    const boosted = core && ops.size >= 1 && (
      harmonyBoost === true
        ? hasStageHarmony
        : harmonyBoost !== false && harmonyBoost.has(name)
    );
    const count = boosted ? ops.size + 1 : ops.size;
    const old = lineup.alliances.find(a => a.name === name);
    const previousOverride = old && old.required !== (core && old.count >= 3) ? old.required : undefined;
    const override = Object.hasOwn(lineup.allianceRequirements ?? {}, name) ? lineup.allianceRequirements![name] : previousOverride;
    return {name, count, required: override ?? (core && count >= 3)};
  });
}
export function computeLineupAlliances(lineup: WorkshopLineup, activeStageId: string, catalog = getActiveSeasonCatalog()): WorkshopAlliance[] {
  const { members } = collectStageAllianceMembers(lineup, activeStageId, catalog);
  return mapAllianceEntries(members, lineup, catalog, true);
}
export function computeAllStagesAlliances(
  lineup: Pick<WorkshopLineup, 'stages' | 'prepZone' | 'alliances' | 'allianceRequirements'>,
  catalog = getActiveSeasonCatalog(),
): WorkshopAlliance[] {
  const allUnits = lineup.stages.flatMap(s => s.units);
  const { members } = collectUnitsAllianceMembers(allUnits, lineup.prepZone, catalog);
  const boostedCores = new Set<string>();
  for (const stage of lineup.stages) {
    if (stage.units.length === 0) continue;
    const stageMembers = collectUnitsAllianceMembers(stage.units, lineup.prepZone, catalog).members;
    if ((stageMembers.get('调和')?.size ?? 0) >= 1) {
      for (const [bond, ops] of stageMembers) {
        if (ops.size >= 1 && catalog.coreCovenants.includes(bond)) {
          boostedCores.add(bond);
        }
      }
    }
  }
  return mapAllianceEntries(members, lineup, catalog, boostedCores).sort((a, b) =>
    Number(b.required) - Number(a.required)
    || b.count - a.count
    || Number(catalog.coreCovenants.includes(b.name)) - Number(catalog.coreCovenants.includes(a.name)),
  );
}
export function getAssistOnlyAllianceNames(
  lineup: Pick<WorkshopLineup, 'stages' | 'prepZone'>,
  stageId: string,
  catalog = getActiveSeasonCatalog(),
): Set<string> {
  const { assistMembers, regularMembers } = collectStageAllianceMembers(lineup, stageId, catalog);
  const assistOnly = new Set<string>();
  for (const [bond, ops] of assistMembers) {
    if (ops.size > 0 && !(regularMembers.get(bond)?.size)) assistOnly.add(bond);
  }
  return assistOnly;
}
export function isActivatedAlliance(
  alliance: Pick<WorkshopAlliance, 'name' | 'count'>,
  catalog = getActiveSeasonCatalog(),
): boolean {
  if (alliance.name === '独行') return alliance.count === 1;
  const threshold = catalog.covenantThresholds[alliance.name] ?? 2;
  return alliance.count >= threshold;
}
export function filterDisplayAlliances(
  alliances: readonly WorkshopAlliance[],
  catalog = getActiveSeasonCatalog(),
  { includeRequired = true, assistOnlyNames }: { includeRequired?: boolean; assistOnlyNames?: ReadonlySet<string> } = {},
): WorkshopAlliance[] {
  const kept = alliances.filter(
    a => isActivatedAlliance(a, catalog) || (includeRequired && a.required && !assistOnlyNames?.has(a.name)),
  );
  return kept.length > 0 ? kept : alliances.filter(a => !assistOnlyNames?.has(a.name));
}
function allianceSignature(alliances: readonly Pick<WorkshopAlliance, 'name' | 'count'>[]): string {
  return [...alliances]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(a => `${a.name}:${a.count}`)
    .join('|');
}
function withAlliances(lineup: WorkshopLineup, stageId: string, catalog: SeasonCatalog) {
  const targetStageId = terminalAllianceStageId(lineup, stageId);
  return {...lineup, alliances: computeLineupAlliances(lineup, targetStageId, catalog)};
}
export function toggleAllianceRequired(
  lineup: WorkshopLineup,
  name: string,
  currentRequired = lineup.alliances.find(a => a.name === name)?.required ?? false,
) {
  const nextRequired = !currentRequired;
  const alliances = lineup.alliances.map(a => a.name === name ? {...a, required: nextRequired} : a);
  return {
    ...lineup,
    allianceRequirements: {...lineup.allianceRequirements, [name]: nextRequired},
    alliances,
    ...(lineup.banPolicy ? {banPolicy: {
      ...lineup.banPolicy,
      coreCovenants: alliances.filter(a => a.required).map(a => a.name),
    }} : {}),
  };
}
function editUnits(lineup: WorkshopLineup, id: string, edit: (units: WorkshopUnit[]) => WorkshopUnit[], catalog: SeasonCatalog) {
  const stages = lineup.stages.map(s => s.id === id ? {...s, units: edit(s.units)} : s);
  return withAlliances({...lineup, stages}, id, catalog);
}
export function addUnitToStage(lineup: WorkshopLineup, stageId: string, opName: string, catalog = getActiveSeasonCatalog(), preferredTier?: 5 | 6) {
  const op = operator(opName, catalog);
  const stage = lineup.stages.find(s => s.id === stageId);
  const duplicate = stage?.units.some(u => u.opId === (op?.name ?? opName)) ?? false;
  if (duplicate || !stage || !op || op.retired) return {lineup: {...lineup}, duplicate};
  const unit = unitFor(opName, op);
  if (op.isAssist && (preferredTier === 5 || preferredTier === 6)) unit.tier = preferredTier;
  return {lineup: editUnits(lineup, stageId, units => [...units, unit], catalog), duplicate};
}
export function updateStageUnit(lineup: WorkshopLineup, stageId: string, opId: string, patch: Partial<Omit<WorkshopUnit,'opId'>>, catalog = getActiveSeasonCatalog()) {
  return editUnits(lineup, stageId, units => units.map(u => u.opId === opId ? {...u, ...patch, equips: [...(patch.equips ?? u.equips)]} : u), catalog);
}
export function removeStageUnit(lineup: WorkshopLineup, stageId: string, opId: string, catalog = getActiveSeasonCatalog()) {
  return editUnits(lineup, stageId, units => units.filter(u => u.opId !== opId), catalog);
}
export function copyUnitToNextStage(lineup: WorkshopLineup, stageId: string, opId: string, catalog = getActiveSeasonCatalog()) {
  const i = lineup.stages.findIndex(s => s.id === stageId);
  const unit = lineup.stages[i]?.units.find(u => u.opId === opId);
  const next = lineup.stages[i+1];
  if (!unit || !next || next.units.some(u => u.opId === opId)) return {...lineup};
  return editUnits(lineup, next.id, units => [...units, clonePlainData(unit)], catalog);
}
export function toggleEquipOnUnit(lineup: WorkshopLineup, stageId: string, opId: string, equipName: string, catalog = getActiveSeasonCatalog()) {
  return editUnits(lineup, stageId, units => units.map(u => u.opId !== opId ? u : {...u,
    equips: u.equips.includes(equipName) ? u.equips.filter(e => e !== equipName) : [...u.equips, equipName]}), catalog);
}
export function togglePrepZoneUnit(lineup: WorkshopLineup, opName: string, activeStageId = finalStageId(lineup), catalog = getActiveSeasonCatalog()) {
  const prepZone = lineup.prepZone.includes(opName) ? lineup.prepZone.filter(n => n !== opName) : [...lineup.prepZone, opName];
  return withAlliances({...lineup, prepZone}, activeStageId, catalog);
}
export function getDeployablePool(lineup: WorkshopLineup, catalog = getActiveSeasonCatalog()): string[] {
  const ids = [...lineup.stages].reverse().flatMap(s => s.units.map(u => u.opId)).concat(lineup.prepZone);
  return [...new Set(ids.map(id => operator(id, catalog)?.name ?? id))];
}
export function isTileDeployable(tileKind: TileKind | undefined) {
  return tileKind === 'high' || tileKind === 'ground' || tileKind === 'special';
}
export function checkPlacementElevationWarning(opName: string, tileKind: TileKind, catalog = getActiveSeasonCatalog()) {
  const where = operator(opName, catalog)?.elevation;
  if (where === 'ground' && tileKind === 'high') return `${opName}通常部署在地面，当前选择了高台。`;
  if (where === 'high' && tileKind === 'ground') return `${opName}通常部署在高台，当前选择了地面。`;
  return null;
}
function withFormations(l: WorkshopLineup, mapId: string, formations: WorkshopFormation[]): WorkshopLineup {
  return {...l, mapPositions: {...l.mapPositions, [mapId]: formations}};
}
function editFormation(l: WorkshopLineup, mapId: string, id: string, edit: (f: WorkshopFormation) => WorkshopFormation) {
  const formations = l.mapPositions[mapId] ?? [];
  return withFormations(l, mapId, formations.map(f => f.formationId === id ? edit(f) : f));
}
export const LEGACY_MAP_ID_ALIASES: Readonly<Record<string, string>> = {
  'desert-1': 'bf-01', 'desert-2': 'bf-02', 'desert-3': 'bf-03', leithanien: 'bf-10',
  'desert-4': 'bf-05', kjerag: 'bf-11', 'victoria-1': 'bf-12', 'victoria-2': 'bf-12',
};
export function resolveCatalogMap(catalog: SeasonCatalog, mapId: string) {
  return catalog.maps.find(m => m.id === mapId) ?? catalog.maps.find(m => m.id === LEGACY_MAP_ID_ALIASES[mapId]);
}
function deployable(map: SeasonCatalog['maps'][number] | undefined, x: number, y: number) {
  return Number.isInteger(x) && Number.isInteger(y)
    && y >= 0 && y < (map?.tiles.length ?? 0) && x >= 0 && x < (map?.tiles[y]?.length ?? 0)
    && isTileDeployable(map?.tiles[y]?.[x]);
}
export function placeUnitOnMap(l: WorkshopLineup, mapId: string, id: string, opId: string, x: number, y: number, catalog = getActiveSeasonCatalog(), dir?: WorkshopDirection) {
  if (!deployable(resolveCatalogMap(catalog, mapId), x, y) || !getDeployablePool(l, catalog).includes(opId)) return {...l};
  return editFormation(l, mapId, id, f => {
    const old = f.placements.find(p => p.opId === opId);
    const rest = f.placements.filter(p => p !== old && (p.x !== x || p.y !== y));
    const order = old?.order ?? Math.max(0, ...f.placements.map(p => p.order)) + 1;
    return {...f, placements: [...rest, {opId, x, y, dir: dir ?? old?.dir ?? 'right', order}].sort((a,b) => a.order - b.order)};
  });
}
export function setUnitDirectionOnMap(l: WorkshopLineup, mapId: string, id: string, opId: string, dir: WorkshopDirection): WorkshopLineup {
  if (!Object.hasOwn(l.mapPositions, mapId)) return {...l};
  return editFormation(l, mapId, id, f => ({...f, placements: f.placements.map(p => p.opId === opId ? {...p, dir} : p)}));
}
export function rotateUnitOnMap(l: WorkshopLineup, mapId: string, id: string, opId: string) {
  const clockwise = {right: 'down', down: 'left', left: 'up', up: 'right'} as const;
  return editFormation(l, mapId, id, f => ({...f, placements: f.placements.map(p => p.opId === opId ? {...p, dir: clockwise[p.dir]} : p)}));
}
export function removeUnitFromMap(l: WorkshopLineup, mapId: string, id: string, opId: string) {
  return editFormation(l, mapId, id, f => ({...f, placements: f.placements.filter(p => p.opId !== opId).map((p,i) => ({...p, order: i + 1}))}));
}
export function addMapFormation(l: WorkshopLineup, mapId: string, name?: string) {
  const formations = l.mapPositions[mapId] ?? [];
  if (formations.length >= 3) return {...l};
  const f = createFormation(formations);
  return withFormations(l, mapId, [...formations, {...f, name: name ?? f.name}]);
}
export function updateMapFormationMeta(l: WorkshopLineup, mapId: string, id: string, patch: Partial<Pick<WorkshopFormation,'name'|'condition'>>) {
  return editFormation(l, mapId, id, f => ({...f, ...patch}));
}
export function removeMapFormation(l: WorkshopLineup, mapId: string, id: string) {
  return withFormations(l, mapId, (l.mapPositions[mapId] ?? []).filter(f => f.formationId !== id));
}
export function hasAegirUnits(l: WorkshopLineup, catalog = getActiveSeasonCatalog()) {
  return getDeployablePool(l, catalog).some(n => operator(n, catalog)?.covenants.includes('阿戈尔'));
}
export function copyFormationToMap(l: WorkshopLineup, sourceMapId: string, sourceFormationId: string, targetMapId: string, catalog = getActiveSeasonCatalog()) {
  const source = l.mapPositions[sourceMapId]?.find(f => f.formationId === sourceFormationId);
  const target = resolveCatalogMap(catalog, targetMapId);
  const formations = l.mapPositions[targetMapId] ?? [];
  const skippedOps: string[] = [];
  if (!source || !target || formations.length >= 3) return {lineup: {...l}, formationId: null, skippedOps};
  const f = {...createFormation(formations), name: source.name, condition: source.condition};
  for (const p of source.placements) {
    if (deployable(target, p.x, p.y)) f.placements.push({...p, order: f.placements.length + 1});
    else skippedOps.push(p.opId);
  }
  return {lineup: withFormations(l, targetMapId, [...formations, f]), formationId: f.formationId, skippedOps};
}
export function createAegirSwapFormation(l: WorkshopLineup, mapId: string, catalog = getActiveSeasonCatalog()) {
  if (!hasAegirUnits(l, catalog)) return {...l};
  const first = l.mapPositions[mapId]?.[0];
  if (!first) return addMapFormation(l, mapId, '换位阵型');
  const copy = copyFormationToMap(l, mapId, first.formationId, mapId, catalog);
  if (!copy.formationId) return {...l};
  return editFormation(copy.lineup, mapId, copy.formationId, f => {
    const aegir = f.placements.find(p => operator(p.opId, catalog)?.covenants.includes('阿戈尔'));
    const partner = f.placements.find(p => !operator(p.opId, catalog)?.covenants.includes('阿戈尔')) ?? f.placements.find(p => p !== aegir);
    return {...f, name: '换位阵型', placements: f.placements.map(p => {
      const other = p === aegir ? partner : p === partner ? aegir : undefined;
      return other ? {...p, x: other.x, y: other.y} : p;
    })};
  });
}

export interface CatalogOperatorFilter {
  query?: string; tier?: number; coreCovenant?: string; subCovenant?: string;
  pool?: 'all' | 'shop' | 'assist';
}
export function filterCatalogOperators(catalog: SeasonCatalog, {
  query = '', tier, coreCovenant, subCovenant, pool = 'all',
}: CatalogOperatorFilter = {}) {
  const q = query.trim().toLowerCase();
  function matchRank(op: SeasonOperatorEntry) {
    if (!q) return 0;
    const name = op.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (name.includes(q)) return 2;
    if (op.charId.toLowerCase().startsWith(q) || op.searchKeys.split(/\s+/).some(key => key.startsWith(q))) return 3;
    return 4;
  }
  return catalog.operators.filter(op => !op.retired && matchesOperatorQuery(op.searchKeys, q, op.charId)
    && (!tier || op.tier === tier || (Boolean(op.isAssist) && (tier === 5 || tier === 6)))
    && (pool === 'all' || Boolean(op.isAssist) === (pool === 'assist'))
    && (!coreCovenant || op.covenants.includes(coreCovenant)) && (!subCovenant || op.covenants.includes(subCovenant)))
    .sort((a, b) => matchRank(a) - matchRank(b)
      || Number(!!a.isAssist) - Number(!!b.isAssist)
      || ((tier === 5 || tier === 6) ? Number(a.tier !== tier) - Number(b.tier !== tier) : 0)
      || a.tier - b.tier);
}
export interface WorkshopValidationIssue {
  message: string; view: 'overview' | 'stages' | 'rounds'; field: 'title' | 'stages' | 'units' | 'instruction'; stageId?: string; round?: number;
}
export function validateWorkshopLineup(lineup: WorkshopLineup) {
  const issues: WorkshopValidationIssue[] = [];
  const trimmedTitle = lineup.title.trim();
  if (!trimmedTitle) {
    issues.push({message: '请填写阵容标题（2–28 字）', view: 'overview', field: 'title'});
  } else if (trimmedTitle.length < 2) {
    issues.push({message: '阵容标题至少填写 2 个字', view: 'overview', field: 'title'});
  }
  if (!lineup.stages.length) {
    issues.push({message: '请添加至少一个阶段', view: 'stages', field: 'stages'});
  } else if (!lineup.stages.some(s => new Set(s.units.map(u => u.opId)).size >= 3)) {
    const targetStage = [...lineup.stages].sort((a, b) => b.units.length - a.units.length)[0] ?? lineup.stages[0];
    issues.push({message: '请在至少一个阶段加入 3 名干员', view: 'stages', field: 'units', stageId: targetStage?.id});
  }
  return {valid: issues.length === 0, issues};
}

export function getDefaultCoreOperators(lineup: Pick<WorkshopLineup, 'stages'>): string[] {
  const terminal = [...lineup.stages].reverse().find(stage => stage.units.length > 0);
  return [...new Set(terminal?.units.filter(u => u.isCore).map(u => u.opId))];
}

export function getDefaultCardCovenantNames(lineup: Pick<WorkshopLineup, 'alliances'>, limit = 4): string[] {
  const required = lineup.alliances.filter(a => a.required).sort((a, b) => b.count - a.count);
  const source = required.length > 0 ? required : [...lineup.alliances].sort((a, b) => b.count - a.count);
  return source.slice(0, Math.max(1, limit)).map(a => a.name);
}

export function resolveEffectiveBanPolicy(lineup: Pick<WorkshopLineup, 'alliances' | 'stages' | 'banPolicy'>): WorkshopBanPolicy {
  const explicit = lineup.banPolicy;
  const criticalOperators = explicit && Array.isArray(explicit.criticalOperators)
    ? [...new Set(explicit.criticalOperators.filter(Boolean))]
    : getDefaultCoreOperators(lineup);
  const coreCovenants = explicit && Array.isArray(explicit.coreCovenants)
    ? [...new Set(explicit.coreCovenants.filter(Boolean))]
    : lineup.alliances.filter(a => a.required).map(a => a.name);
  return {
    strictCoreOnly: explicit?.strictCoreOnly ?? true,
    criticalOperators,
    coreCovenants,
  };
}

export function formatUnitModuleLabel(mod?: WorkshopUnitModule): string {
  if (mod === 'none') return '卸模组';
  if (mod === 'X' || mod === 'Y' || mod === 'Δ') return `${mod}模`;
  return '';
}

export function formatUnitEliteLabel(elite?: WorkshopUnitElite): string {
  if (elite === 1) return '卡普通';
  if (elite === 2) return '需精锐';
  return '';
}

function parseModuleToken(token: string): WorkshopUnitModule | undefined {
  if (token === '卸模组') return 'none';
  if (token === 'X模') return 'X';
  if (token === 'Y模') return 'Y';
  if (token === 'Δ模') return 'Δ';
  return undefined;
}

function parseEliteToken(token: string): WorkshopUnitElite | undefined {
  if (token === '卡普通') return 1;
  if (token === '需精锐') return 2;
  return undefined;
}

export function workshopLineupToMetaCompGuide(lineup: WorkshopLineup, catalog = getActiveSeasonCatalog()): MetaCompGuide {
  const terminalId = terminalAllianceStageId(lineup);
  let effectiveAlliances = lineup.alliances;
  if (terminalId && lineup.stages.length > 1) {
    const terminalAlliances = computeLineupAlliances(lineup, terminalId, catalog);
    const savedSig = allianceSignature(lineup.alliances);
    const terminalSig = allianceSignature(terminalAlliances);
    if (lineup.alliances.length === 0) {
      effectiveAlliances = terminalAlliances;
    } else if (savedSig !== terminalSig) {
      const matchedEarlierStage = lineup.stages.some(
        s => s.id !== terminalId && s.units.length > 0 && allianceSignature(computeLineupAlliances(lineup, s.id, catalog)) === savedSig,
      );
      if (matchedEarlierStage) {
        effectiveAlliances = terminalAlliances;
      }
    }
  }
  const assistOnlyNames = terminalId ? getAssistOnlyAllianceNames(lineup, terminalId, catalog) : new Set<string>();
  const displayAlliances = filterDisplayAlliances(effectiveAlliances, catalog, { includeRequired: true, assistOnlyNames });
  const effectiveLineup = effectiveAlliances === lineup.alliances ? lineup : { ...lineup, alliances: effectiveAlliances };
  const covenants = displayAlliances.map(a => `${a.count}${a.name}${a.required ? '（刚需）' : ''}`);
  const effectiveBan = resolveEffectiveBanPolicy(effectiveLineup);
  const hiddenAssistBonds = new Set(
    effectiveAlliances
      .filter(a => !isActivatedAlliance(a, catalog) && assistOnlyNames.has(a.name))
      .map(a => a.name),
  );
  const allianceByName = new Map(displayAlliances.map(a => [a.name, a]));
  const selectedSet = new Set(effectiveBan.coreCovenants);
  const filteredCore = effectiveBan.coreCovenants.filter(name => !hiddenAssistBonds.has(name));
  const cardCovenantNames = effectiveBan.strictCoreOnly
    ? (filteredCore.length > 0 ? filteredCore : getDefaultCardCovenantNames({ ...effectiveLineup, alliances: displayAlliances }, 4))
    : [...displayAlliances]
        .sort((a, b) =>
          Number(selectedSet.has(b.name)) - Number(selectedSet.has(a.name))
          || Number(b.required) - Number(a.required)
          || b.count - a.count)
        .slice(0, 5)
        .map(a => a.name);
  const cardCovenants = cardCovenantNames.map(name => {
    const a = allianceByName.get(name) ?? effectiveAlliances.find(item => item.name === name);
    return a ? `${a.count}${a.name}${a.required ? '（刚需）' : ''}` : name;
  });
  const tips = lineup.summary.gear.split('\n').filter(Boolean);
  const phases = lineup.stages.map(s => {
    if (s.gearNote) tips.push(`${s.name}：${s.gearNote}`);
    const fieldOperators = s.units.map(u => {
      const equips = u.equips.join('、');
      const loadout = [
        u.skill ? `${u.skill}技能` : '',
        formatUnitModuleLabel(u.module),
        formatUnitEliteLabel(u.elite),
        equips,
      ].filter(Boolean).join(' · ');
      if (equips) tips.push(`${s.name} · ${u.opId}：${equips}`);
      return {name: u.opId, tier: romanTiers[u.tier - 1] ?? 'I', role: u.isCore ? '核心' : '上阵', note: [loadout, u.note].filter(Boolean).join('\n')};
    });
    const stageAlliances = filterDisplayAlliances(computeLineupAlliances(lineup, s.id, catalog), catalog, {
      includeRequired: false,
      assistOnlyNames: getAssistOnlyAllianceNames(lineup, s.id, catalog),
    });
    return {
      phaseName: s.name, rounds: `${s.startRound}~${s.endRound}回合`, shopTier: `${s.recommendedLevel}本`,
      covenantTarget: stageAlliances.map(a => `${a.count}${a.name}`).join(' / '),
      fieldOperators, benchOperators: lineup.prepZone.map(name => ({name, tier: operator(name, catalog)?.tierRoman ?? '', note: '整备区'})),
      keyActions: s.stageNote.split('\n').filter(Boolean),
    };
  });
  return {id: lineup.id.startsWith('workshop-') ? lineup.id : `workshop-${lineup.id}`, title: lineup.title, subtitle: lineup.summary.tempo,
    difficulty: lineup.category, strategist: lineup.strategist, strategistTip: lineup.strategistNote, covenants,
    imageUrl: sanitizeLegacyReferenceImageUrl(lineup.summary.referenceImageUrl),
    updatedAt: lineup.updatedAt,
    seasonId: lineup.seasonId,
    sourceKind: lineup.origin === 'plaza' || lineup.source === 'community' ? 'plaza' : 'custom',
    ...(lineup.cloudCompId ? { cloudCompId: lineup.cloudCompId } : {}),
    ...(typeof lineup.likeCount === 'number' ? { likeCount: lineup.likeCount } : {}),
    ...(typeof lineup.commentCount === 'number' ? { commentCount: lineup.commentCount } : {}),
    ...(typeof lineup.favoriteCount === 'number' ? { favoriteCount: lineup.favoriteCount } : {}),
    ...(lineup.coverOps?.length ? { coverOps: lineup.coverOps.slice(0, 5) } : {}),
    ...(cardCovenants.length ? { cardCovenants } : {}),
    banPolicy: effectiveBan,
    coreHighlight: lineup.summary.build, equipmentTips: tips, phases,
    roundPace: recomputeDerivedRounds(lineup).rounds.map(r => ({round: r.round, tier: r.level, action: r.instruction}))};
}
function guideAlliances(labels: string[], catalog: SeasonCatalog, fromWorkshop = false): WorkshopAlliance[] {
  const byName = new Map<string, WorkshopAlliance>();
  const names = new Set([...catalog.coreCovenants, ...catalog.subCovenants, ...Object.values(catalog.bondIdToCovenant)]);
  for (const label of labels) {
    const exact = /^(\d+)(.+?)（(刚需|按需)）$/.exec(label);
    if (exact) {
      byName.set(exact[2], {name: exact[2], count: Number(exact[1]), required: exact[3] === '刚需'});
      continue;
    }
    if (fromWorkshop) {
      const workshopClean = /^(\d+)(.+)$/.exec(label);
      if (workshopClean) {
        byName.set(workshopClean[2], {name: workshopClean[2], count: Number(workshopClean[1]), required: false});
        continue;
      }
    }
    for (const name of names) {
      if (!label.includes(name) && !(name === '协防干员' && label.includes('协防'))) continue;
      const count = Number(label.match(/^\d+/)?.[0]) || catalog.covenantThresholds[name] || 1;
      const required = /刚需|\(核心\)/.test(label) || (catalog.coreCovenants.includes(name) && !/可选|按需|分支/.test(label));
      byName.set(name, {name, count, required});
    }
  }
  return [...byName.values()];
}
export function metaCompGuideToWorkshopLineup(
  comp: MetaCompGuide,
  catalog = getActiveSeasonCatalog(),
  options?: { targetSeasonId?: string; titleOverride?: string },
): WorkshopLineup {
  const base = createDefaultWorkshopLineup(catalog);
  const phases = comp.phases.slice(0, 15);
  const fromWorkshop = Boolean(comp.banPolicy) || comp.id.startsWith('workshop-');
  let nextStart = 1;
  const stages = phases.map((p,i) => {
    const range = p.rounds.match(/^(\d+)\s*[~～-]\s*(\d+)/);
    const start = nextStart;
    const maxEnd = 15 - (phases.length - i - 1);
    const end = i === phases.length - 1 ? 15 : clamp(range ? Number(range[2]) : start, start, maxEnd);
    nextStart = end + 1;
    const level = Number(p.shopTier.match(/^(\d+)本$/)?.[1]) || comp.roundPace.find(r => r.round === start)?.tier || 1;
    const units = p.fieldOperators.map(field => {
      const unit = unitFor(field.name, operator(field.name, catalog));
      const text = field.note ?? '';
      const firstLine = text.split('\n', 1)[0];
      const tokens = firstLine ? firstLine.split(' · ').map(t => t.trim()).filter(Boolean) : [];
      let parsedSkill: WorkshopUnit['skill'] | undefined;
      let parsedModule: WorkshopUnitModule | undefined;
      let parsedElite: WorkshopUnitElite | undefined;
      let parsedEquips = '';
      let matchedHeader = false;
      if (fromWorkshop && tokens.length > 0) {
        const remainingTokens: string[] = [];
        for (const tok of tokens) {
          const sk = /^([123])技能$/.exec(tok);
          const mod = parseModuleToken(tok);
          const el = parseEliteToken(tok);
          const isEquipTok = comp.equipmentTips.includes(`${p.phaseName} · ${field.name}：${tok}`);
          if (sk && parsedSkill === undefined) {
            parsedSkill = Number(sk[1]) as WorkshopUnit['skill'];
            matchedHeader = true;
          } else if (mod !== undefined && parsedModule === undefined) {
            parsedModule = mod;
            matchedHeader = true;
          } else if (el !== undefined && parsedElite === undefined) {
            parsedElite = el;
            matchedHeader = true;
          } else if (isEquipTok && !parsedEquips) {
            parsedEquips = tok;
            matchedHeader = true;
          } else {
            remainingTokens.push(tok);
          }
        }
        if (remainingTokens.length > 0) matchedHeader = false;
      }
      const fallbackSkill = parsedSkill === undefined ? text.match(/(?<!\d)([123])技能/)?.[1] : undefined;
      const skillValue = parsedSkill ?? (fallbackSkill ? Number(fallbackSkill) as WorkshopUnit['skill'] : 0);
      const note = matchedHeader
        ? text.slice(firstLine.length).replace(/^\n/, '')
        : (!fromWorkshop ? [field.role, text].filter(Boolean).join('\n') : text);
      return {
        ...unit,
        skill: skillValue,
        ...(parsedModule ? { module: parsedModule } : {}),
        ...(parsedElite ? { elite: parsedElite } : {}),
        equips: parsedEquips ? parsedEquips.split('、') : [],
        tier: romanTiers.indexOf(field.tier as SeasonOperatorEntry['tierRoman']) + 1 || unit.tier,
        isCore: /核心|主C/i.test(field.role),
        note,
      };
    });
    const actions = [...p.keyActions];
    if (!range) actions.unshift(p.rounds);
    return {...newStage(i, start, end, level), name: p.phaseName, units, stageNote: actions.join('\n'),
      gearNote: comp.equipmentTips.find(tip => tip.startsWith(p.phaseName + '：'))?.slice(p.phaseName.length + 1) ?? ''};
  });
  const roundPace = [...comp.roundPace].sort((a,b) => a.round - b.round);
  const alliances = guideAlliances(comp.covenants, catalog, fromWorkshop);
  const gear = comp.equipmentTips.filter(t => !fromWorkshop || !phases.some(p => t.startsWith(p.phaseName + '：') || t.startsWith(p.phaseName + ' · ')));
  const cleanImageUrl = sanitizeLegacyReferenceImageUrl(comp.imageUrl);
  const result = recomputeDerivedRounds({...base, seasonId: options?.targetSeasonId ?? catalog.seasonId,
    title: options?.titleOverride ?? comp.title, category: comp.difficulty, strategist: comp.strategist,
    strategistNote: comp.strategistTip, alliances, allianceRequirements: Object.fromEntries(alliances.map(a => [a.name, a.required])),
    summary: {build: comp.coreHighlight, tempo: comp.subtitle, gear: gear.join('\n'), referenceImageUrl: cleanImageUrl},
    ...(comp.coverOps?.length ? {coverOps: comp.coverOps.slice(0, 5)} : {}),
    ...(comp.banPolicy ? {banPolicy: {
      strictCoreOnly: comp.banPolicy.strictCoreOnly ?? true,
      criticalOperators: [...(comp.banPolicy.criticalOperators ?? [])],
      coreCovenants: [...(comp.banPolicy.coreCovenants ?? [])],
    }} : {}),
    stages: stages.length ? stages : base.stages,
    prepZone: [...new Set(phases.flatMap(p => p.benchOperators.map(b => operator(b.name, catalog)?.name ?? b.name)))]});
  let cursor = 0;
  return {...result, rounds: result.rounds.map(r => {
    while (cursor + 1 < roundPace.length && roundPace[cursor + 1].round <= r.round) cursor++;
    const step = roundPace[cursor];
    if (!step || step.round > r.round || (step.action === r.instruction && step.tier === r.level)) return r;
    return {...r, instruction: step.action, level: step.tier, isManual: true};
  })};
}
