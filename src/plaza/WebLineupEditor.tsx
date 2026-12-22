// 青逝痕 Tenkinoko 制作
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  CloudUpload,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FolderOpen,
  Image as ImageIcon,
  Map as MapIcon,
  Package,
  Plus,
  RotateCcw,
  Save,
  Search,
  Share2,
  Sparkles,
  Star,
  Swords,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  CURRENT_SEASON_ID,
  getActiveSeasonCatalog,
  resolveCompSequence,
  romanTiers,
  subscribeSeasonCatalog,
  type SeasonCatalog,
  type SeasonEquipEntry,
  type SeasonOperatorEntry,
} from '../data/seasonCatalog';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES, META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { getPrimaryOperatorAvatar } from '../data/prtsAvatars';
import { reference } from '../components/referenceData';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { evaluateCompUnderBans } from '../utils/tacticalLogic';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { EquipIcon } from '../desktop/EquipIcon';
import { MAP_COL_LABELS, TacticalBoard25D } from '../desktop/TacticalBoard25D';
import {
  DEFAULT_WORKSHOP_TEMPLATE_ID,
  DEFAULT_WORKSHOP_TEMPLATE_TITLE,
  addMapFormation,
  addUnitToStage,
  addWorkshopStage,
  computeAllStagesAlliances,
  computeLineupAlliances,
  copyUnitToNextStage,
  createDefaultWorkshopLineup,
  filterCatalogOperators,
  getDeployablePool,
  isTileDeployable,
  metaCompGuideToWorkshopLineup,
  placeUnitOnMap,
  recomputeDerivedRounds,
  removeStageUnit,
  removeUnitFromMap,
  removeWorkshopStage,
  resetWorkshopRoundToDerived,
  resolveEffectiveBanPolicy,
  setUnitDirectionOnMap,
  toggleAllianceRequired,
  toggleEquipOnUnit,
  togglePrepZoneUnit,
  updateStageMeta,
  updateStageUnit,
  updateWorkshopRound,
  workshopLineupToMetaCompGuide,
  validateWorkshopLineup,
  type WorkshopDifficulty,
  type WorkshopDirection,
  type WorkshopLineup,
  type WorkshopUnit,
  type WorkshopUnitElite,
  type WorkshopUnitModule,
  type WorkshopValidationIssue,
} from '../desktop/lineupWorkshopModel';
import {
  deleteSavedWorkshopLineup,
  findDuplicateSavedWorkshopLineup,
  loadSavedWorkshopLineups,
  loadWorkshopDraft,
  parseImportedWorkshopLineupJson,
  saveWorkshopDraft,
  upsertSavedWorkshopLineup,
} from '../desktop/lineupWorkshopStorage';
import {
  buildInfographicFilename,
  compressImageFileForStorage,
  downloadPngBlob,
  renderLineupInfographic,
  type RenderedInfographicResult,
} from '../desktop/lineupInfographic';
import { resolveLineupImageUrl, storeLineupImage, useResolvedLineupImage } from '../desktop/lineupImageStore';
import { advanceMediaElementFallback, isOfficialMediaUrl } from '../shared/prtsEndpoints';
import {
  createPreferredShareCode,
  importLineupFromShareInput,
  isShareCodeInput,
} from '../shared/lineupShareCode';
import {
  compressDataUrlToUploadBlob,
  deletePlazaComp,
  publishPlazaComp,
  updatePlazaComp,
  uploadPlazaMediaBlob,
  type PlazaCompRecord,
  type PlazaSession,
} from '../shared/plazaApi';
import { WebCompCard } from './WebCompCard';

const CATEGORIES: readonly WorkshopDifficulty[] = ['新手轮椅', '进阶公式', '高难上限'];
const MODULE_OPTIONS: readonly { value: WorkshopUnitModule; label: string }[] = [
  { value: '', label: '默认' },
  { value: 'none', label: '卸模' },
  { value: 'X', label: 'X模' },
  { value: 'Y', label: 'Y模' },
  { value: 'Δ', label: 'Δ模' },
];
const ELITE_OPTIONS: readonly { value: WorkshopUnitElite; label: string }[] = [
  { value: 0, label: '常规' },
  { value: 1, label: '卡普通' },
  { value: 2, label: '需精锐' },
];

export interface WebLineupEditorProps {
  visible?: boolean;
  savedLineups: WorkshopLineup[];
  onSavedLineupsChange(lineups: WorkshopLineup[]): void;
  onGoToComp(compId: string): void;
  onOpenImage(url: string, title: string): void;
  editRequest?: { lineupId?: string; useDefaultTemplate?: boolean; nonce: number } | null;
  plazaComps?: readonly MetaCompGuide[];
  plazaSession: PlazaSession | null;
  onRequireAuth(hint?: string): void;
  onPlazaCompPublished(item: PlazaCompRecord): void;
  onPlazaCompDeleted(compId: string): void;
}

const DockOperatorCard = React.memo(function DockOperatorCard({
  op,
  inTarget,
  onPick,
}: {
  op: SeasonOperatorEntry;
  inTarget: boolean;
  onPick(op: SeasonOperatorEntry): void;
}) {
  return (
    <button
      type="button"
      className={`we-dock-op${inTarget ? ' is-selected' : ''}`}
      onClick={() => onPick(op)}
    >
      <OperatorAvatar name={op.name} tier={op.tierRoman} size="sm" showName={false} />
      <div className="we-dock-op-meta">
        <strong>{op.name}</strong>
        <span>{op.covenants.slice(0, 2).join('·')}</span>
      </div>
      {inTarget && <Check size={13} className="we-pick-check" />}
    </button>
  );
});

const DockEquipCard = React.memo(function DockEquipCard({
  eq,
  mounted,
  onToggle,
}: {
  eq: SeasonEquipEntry;
  mounted: boolean;
  onToggle(equipName: string): void;
}) {
  const desc = eq.category === '转职装备' && eq.covenant
    ? `需配「变形同构体」转职：${eq.covenant}${eq.normalDesc ? ` · ${eq.normalDesc}` : ''}`
    : eq.normalDesc || '战力装备';
  return (
    <button
      type="button"
      className={`we-dock-op is-equip${mounted ? ' is-selected' : ''}`}
      onClick={() => onToggle(eq.name)}
    >
      <EquipIcon trapId={eq.trapId} name={eq.name} size={28} />
      <div className="we-dock-op-meta">
        <strong>{eq.name}</strong>
        <span>{desc}</span>
      </div>
      {mounted && <Check size={13} className="we-pick-check" />}
    </button>
  );
});

interface FlyingCopyState {
  id: string;
  opId: string;
  avatar: string;
  tierRoman: string;
  targetLabel: string;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

function pickInitialStageId(lineup: WorkshopLineup): string {
  const stageWithUnits = [...lineup.stages].reverse().find(s => s.units.length > 0);
  return stageWithUnits?.id ?? lineup.stages[0]?.id ?? '';
}

function getIssueChipLabel(issue: WorkshopValidationIssue, lineup: WorkshopLineup): string {
  if (issue.field === 'title') {
    return !lineup.title.trim() ? '缺阵容标题' : '标题至少 2 个字';
  }
  if (issue.field === 'stages') {
    return '请添加至少 1 个阶段';
  }
  if (issue.field === 'units') {
    const maxOps = lineup.stages.reduce(
      (max, stage) => Math.max(max, new Set(stage.units.map(u => u.opId)).size),
      0,
    );
    return `还需再选 ${Math.max(1, 3 - maxOps)} 名干员`;
  }
  return issue.message;
}

function normalizeForSave(lineup: WorkshopLineup, stageId: string, catalog: SeasonCatalog): WorkshopLineup {
  const withRounds = recomputeDerivedRounds(lineup);
  const targetStage =
    [...withRounds.stages].reverse().find(s => s.units.length > 0)
    ?? withRounds.stages.find(s => s.id === stageId)
    ?? withRounds.stages.at(-1);
  return {
    ...withRounds,
    alliances: computeLineupAlliances(withRounds, targetStage?.id ?? '', catalog),
    updatedAt: new Date().toISOString(),
  };
}

async function copyShareTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea + execCommand('copy')
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const host = (document.activeElement?.closest('dialog[open]') as HTMLElement | null) ?? document.body;
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  host.appendChild(ta);
  let copied = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    ta.remove();
    try {
      prevActive?.focus({ preventScroll: true });
    } catch {
      // ignore focus restore errors
    }
  }
  return copied;
}

export const WebLineupEditor = React.memo(function WebLineupEditor({
  visible = true,
  savedLineups,
  onSavedLineupsChange,
  onGoToComp,
  onOpenImage,
  editRequest,
  plazaComps,
  plazaSession,
  onRequireAuth,
  onPlazaCompPublished,
  onPlazaCompDeleted,
}: WebLineupEditorProps) {
  const [catalog, setCatalog] = useState<SeasonCatalog>(() => getActiveSeasonCatalog());
  useEffect(() => subscribeSeasonCatalog(() => setCatalog(getActiveSeasonCatalog())), []);

  const [lineup, setLineup] = useState<WorkshopLineup>(() => {
    const draft = loadWorkshopDraft();
    return draft ? recomputeDerivedRounds(draft.lineup) : createDefaultWorkshopLineup(getActiveSeasonCatalog());
  });
  const [activeStageId, setActiveStageId] = useState<string>(() => pickInitialStageId(lineup));
  const [dockTab, setDockTab] = useState<'operators' | 'equips' | 'preview'>('operators');
  const [opPickerTarget, setOpPickerTarget] = useState<'stage' | 'prep'>('stage');
  const [equipTargetOpId, setEquipTargetOpId] = useState<string>('');
  const [expandedUnitOpId, setExpandedUnitOpId] = useState<string | null>(null);
  const [advancedBasicOpen, setAdvancedBasicOpen] = useState(false);
  const [guideSummaryOpen, setGuideSummaryOpen] = useState(false);
  const [roundsExpanded, setRoundsExpanded] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [highlightTarget, setHighlightTarget] = useState<null | 'title' | 'stages' | 'units'>(null);
  const [equipBannerPulse, setEquipBannerPulse] = useState(false);
  const [activeMapId, setActiveMapId] = useState<string>(() => catalog.maps[0]?.id ?? '');
  const [selectedMapOpId, setSelectedMapOpId] = useState<string | null>(null);
  const [aimingMapOpId, setAimingMapOpId] = useState<string | null>(null);
  const [mapDragState, setMapDragState] = useState<{ opId: string; clientX: number; clientY: number } | null>(null);
  const [hoverMapTile, setHoverMapTile] = useState<{ x: number; y: number } | null>(null);
  const [flyingCopies, setFlyingCopies] = useState<FlyingCopyState[]>([]);
  const [stageCatchPulse, setStageCatchPulse] = useState<{ stageId: string; nonce: number } | null>(null);

  // Filters & Modals
  const [modal, setModal] = useState<
    null | 'templates' | 'saved' | 'import' | 'share-export' | 'strategies' | 'infographic' | 'errors'
  >(null);
  const [shareExportData, setShareExportData] = useState<{
    code: string;
    mode: 'short' | 'offline';
    message: string;
  } | null>(null);
  const [shareExportHint, setShareExportHint] = useState('');
  const shareExportTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [opTierFilter, setOpTierFilter] = useState<number | 'assist' | undefined>(undefined);
  const [opCoreCov, setOpCoreCov] = useState('');
  const [opSubCov, setOpSubCov] = useState('');
  const [opCovGroup, setOpCovGroup] = useState<'core' | 'sub'>('core');
  const [opQuery, setOpQuery] = useState('');
  const [equipCat, setEquipCat] = useState<'全部' | '转职装备' | '核心装备'>('全部');
  const [equipQuery, setEquipQuery] = useState('');
  const [templateQuery, setTemplateQuery] = useState('');
  const [stratQuery, setStratQuery] = useState('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [validationIssues, setValidationIssues] = useState<WorkshopValidationIssue[]>([]);
  const [infographicResult, setInfographicResult] = useState<RenderedInfographicResult | null>(null);
  const [infographicBusy, setInfographicBusy] = useState(false);
  const [plazaBusy, setPlazaBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'warn' | 'err' } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const basicSectionRef = useRef<HTMLElement>(null);
  const stagesSectionRef = useRef<HTMLElement>(null);
  const opSearchInputRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  const stageTabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const flyTimersRef = useRef<number[]>([]);
  const mapDragSessionRef = useRef<{
    opId: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const mapDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextMapClickRef = useRef(false);
  const lastEditKeyRef = useRef<string | null>(null);
  const latestLineupRef = useRef(lineup);
  latestLineupRef.current = lineup;
  const draftTimerRef = useRef<number | null>(null);
  const hasPendingDraftRef = useRef(false);

  const flushDraftNow = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (!hasPendingDraftRef.current) return;
    hasPendingDraftRef.current = false;
    saveWorkshopDraft(latestLineupRef.current);
  }, []);

  const notify = useCallback((msg: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToast({ msg, tone });
    window.setTimeout(() => setToast(prev => (prev?.msg === msg ? null : prev)), 3000);
  }, []);

  useEffect(() => {
    if (!editRequest) return;
    const reqKey = `${editRequest.nonce}:${editRequest.lineupId ?? ''}:${editRequest.useDefaultTemplate ? '1' : '0'}`;
    if (lastEditKeyRef.current === reqKey) return;
    lastEditKeyRef.current = reqKey;
    if (editRequest.useDefaultTemplate) {
      const tpl = META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID) ?? META_COMPS[0];
      if (tpl) {
        const cloned = metaCompGuideToWorkshopLineup(tpl, catalog, {
          targetSeasonId: CURRENT_SEASON_ID,
          titleOverride: DEFAULT_WORKSHOP_TEMPLATE_TITLE,
        });
        delete cloned.cloudCompId;
        const next = recomputeDerivedRounds(cloned);
        setLineup(next);
        setActiveStageId(pickInitialStageId(next));
        notify(`已套用「${DEFAULT_WORKSHOP_TEMPLATE_TITLE}」（序列 I）`);
      }
      return;
    }
    if (!editRequest.lineupId) return;
    const rawId = editRequest.lineupId.replace(/^workshop-/, '');
    const hit = savedLineups.find(l => l.id === editRequest.lineupId || l.id === rawId);
    if (hit) {
      const next = recomputeDerivedRounds(hit);
      setLineup(next);
      setActiveStageId(pickInitialStageId(next));
    }
  }, [catalog, editRequest, notify, savedLineups]);

  useEffect(() => {
    hasPendingDraftRef.current = true;
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null;
      hasPendingDraftRef.current = false;
      saveWorkshopDraft(latestLineupRef.current);
    }, 600);
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
    };
  }, [lineup]);

  useEffect(() => {
    if (!visible) {
      flushDraftNow();
      setModal(null);
    }
  }, [flushDraftNow, visible]);

  useEffect(() => {
    const onFlush = () => flushDraftNow();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushDraftNow();
    };
    window.addEventListener('beforeunload', onFlush);
    window.addEventListener('pagehide', onFlush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onFlush);
      window.removeEventListener('pagehide', onFlush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushDraftNow();
    };
  }, [flushDraftNow]);

  useEffect(() => {
    if (!highlightTarget) return;
    const timer = window.setTimeout(() => setHighlightTarget(null), 2200);
    return () => window.clearTimeout(timer);
  }, [highlightTarget]);

  useEffect(() => {
    if (!equipBannerPulse) return;
    const timer = window.setTimeout(() => setEquipBannerPulse(false), 1600);
    return () => window.clearTimeout(timer);
  }, [equipBannerPulse]);

  useEffect(() => {
    if (!stageCatchPulse) return;
    const timer = window.setTimeout(() => setStageCatchPulse(null), 750);
    return () => window.clearTimeout(timer);
  }, [stageCatchPulse]);

  useEffect(() => () => {
    for (const t of flyTimersRef.current) window.clearTimeout(t);
    flyTimersRef.current = [];
  }, []);

  const applyEdit = useCallback((updater: (prev: WorkshopLineup) => WorkshopLineup) => {
    setLineup(prev => recomputeDerivedRounds(updater(prev)));
  }, []);

  const activeStage = useMemo(
    () => lineup.stages.find(s => s.id === activeStageId) ?? lineup.stages[0],
    [activeStageId, lineup.stages],
  );
  const activeStageIdx = lineup.stages.findIndex(s => s.id === activeStage?.id);
  const prevStage = activeStageIdx > 0 ? lineup.stages[activeStageIdx - 1] : undefined;
  const nextStage = activeStageIdx >= 0 ? lineup.stages[activeStageIdx + 1] : undefined;

  const selectedStrategist = useMemo(() => {
    const raw = lineup.strategist.trim();
    if (!raw) return undefined;
    const exact = catalog.strategists.find(
      s => s.name === raw || `${s.name} · ${s.title}` === raw || `${s.name}·${s.title}` === raw,
    );
    if (exact) return exact;
    const head = raw.split(/\s*[·(（/／]\s*/)[0]?.trim();
    if (head) {
      const byHead = catalog.strategists.find(s => s.name === head || s.title === head);
      if (byHead) return byHead;
    }
    return catalog.strategists.find(s => raw.includes(s.name));
  }, [catalog.strategists, lineup.strategist]);

  const stageAlliances = useMemo(
    () => (activeStage ? computeLineupAlliances(lineup, activeStage.id, catalog) : []),
    [activeStage, catalog, lineup],
  );

  const allStagesAlliances = useMemo(
    () => computeAllStagesAlliances(lineup, catalog),
    [catalog, lineup],
  );

  const terminalAlliances = useMemo(() => {
    const targetStage =
      [...lineup.stages].reverse().find(s => s.units.length > 0)
      ?? activeStage
      ?? lineup.stages.at(-1);
    return targetStage ? computeLineupAlliances(lineup, targetStage.id, catalog) : lineup.alliances;
  }, [activeStage, catalog, lineup]);

  const allLineupOps = useMemo(() => {
    const set = new Set<string>();
    for (const st of lineup.stages) {
      for (const u of st.units) set.add(u.opId);
    }
    for (const p of lineup.prepZone) set.add(p);
    return [...set];
  }, [lineup.prepZone, lineup.stages]);

  const effectiveBan = useMemo(
    () => resolveEffectiveBanPolicy({ ...lineup, alliances: terminalAlliances }),
    [lineup, terminalAlliances],
  );

  const updateBanPolicy = useCallback(
    (patch: Partial<ReturnType<typeof resolveEffectiveBanPolicy>>) => {
      applyEdit(prev => {
        const targetStage =
          [...prev.stages].reverse().find(s => s.units.length > 0)
          ?? prev.stages.at(-1);
        const syncedAlliances = targetStage
          ? computeLineupAlliances(prev, targetStage.id, catalog)
          : prev.alliances;
        const base = resolveEffectiveBanPolicy({ ...prev, alliances: syncedAlliances });
        return { ...prev, banPolicy: { ...base, ...patch } };
      });
    },
    [applyEdit, catalog],
  );

  const handleToggleAllianceRequired = useCallback(
    (name: string, currentRequired: boolean) => {
      applyEdit(prev => {
        const next = toggleAllianceRequired(prev, name, currentRequired);
        const toggled = next.allianceRequirements?.[name];
        if (toggled !== undefined && toggled === currentRequired) {
          const desired = !currentRequired;
          return {
            ...next,
            allianceRequirements: { ...next.allianceRequirements, [name]: desired },
            alliances: next.alliances.map(a => (a.name === name ? { ...a, required: desired } : a)),
          };
        }
        return next;
      });
    },
    [applyEdit],
  );
  const isFreshEmpty = !lineup.title.trim() && allLineupOps.length === 0;
  const hasAdvancedBasicConfig = Boolean(lineup.strategistNote.trim()) || Boolean(lineup.banPolicy);
  const hasGuideSummaryData = Boolean(
    lineup.summary.build.trim()
    || lineup.summary.tempo.trim()
    || lineup.summary.gear.trim()
    || lineup.rounds.some(r => r.isManual && r.instruction.trim()),
  );
  const totalUniqueStageOps = useMemo(
    () => new Set(lineup.stages.flatMap(st => st.units.map(u => u.opId))).size,
    [lineup.stages],
  );

  const deferredOpQuery = useDeferredValue(opQuery);
  const deferredEquipQuery = useDeferredValue(equipQuery);
  const deferredLineup = useDeferredValue(lineup);
  const lineupSequence = resolveCompSequence(lineup.seasonId);

  const defaultTemplateComp = useMemo(
    () => META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID) ?? META_COMPS[0],
    [],
  );
  const seq1Templates = useMemo(
    () => (plazaComps ?? []).filter(c => resolveCompSequence(c.seasonId) === 'seq1'),
    [plazaComps],
  );
  const templateTotalCount = (defaultTemplateComp ? 1 : 0) + seq1Templates.length;

  const filteredOps = useMemo(
    () => filterCatalogOperators(catalog, {
      tier: opTierFilter === 'assist' ? undefined : opTierFilter,
      pool: opTierFilter === 'assist' ? 'assist' : 'all',
      coreCovenant: opCoreCov || undefined,
      subCovenant: opSubCov || undefined,
      query: deferredOpQuery,
    }),
    [catalog, deferredOpQuery, opCoreCov, opSubCov, opTierFilter],
  );

  const equipByName = useMemo(
    () => new Map<string, SeasonEquipEntry>(catalog.equips.map(e => [e.name, e])),
    [catalog.equips],
  );

  const filteredEquips = useMemo(() => {
    const q = deferredEquipQuery.trim().toLowerCase();
    return catalog.equips.filter(eq => {
      if (equipCat !== '全部' && eq.category !== equipCat) return false;
      if (!q) return true;
      return eq.name.toLowerCase().includes(q)
        || (eq.covenant || '').toLowerCase().includes(q)
        || (eq.normalDesc || '').toLowerCase().includes(q);
    });
  }, [catalog.equips, equipCat, deferredEquipQuery]);

  const activeMap = useMemo(
    () => catalog.maps.find(m => m.id === activeMapId) ?? catalog.maps[0],
    [activeMapId, catalog.maps],
  );
  const activeFormation = useMemo(
    () => (activeMap ? lineup.mapPositions[activeMap.id]?.[0] : undefined),
    [activeMap, lineup.mapPositions],
  );
  const deployablePool = useMemo(() => getDeployablePool(lineup, catalog), [catalog, lineup]);
  const unitTiers = useMemo(() => {
    const map = new Map<string, string>();
    for (const st of lineup.stages) {
      for (const u of st.units) {
        if (!map.has(u.opId)) map.set(u.opId, romanTiers[u.tier - 1] ?? '');
      }
    }
    return map;
  }, [lineup.stages]);

  const resolvedRefImage = useResolvedLineupImage(lineup.summary.referenceImageUrl);

  const resolvedEquipTarget = useMemo(() => {
    if (!activeStage?.units.length) return null;
    return activeStage.units.find(u => u.opId === equipTargetOpId) ?? activeStage.units[0];
  }, [activeStage, equipTargetOpId]);

  const previewEvaluation = useMemo(() => {
    const finalStageId = deferredLineup.stages.at(-1)?.id ?? activeStage?.id ?? '';
    const normalized = normalizeForSave(deferredLineup, finalStageId, catalog);
    const guide = workshopLineupToMetaCompGuide(normalized, catalog);
    return evaluateCompUnderBans(guide, { bannedCovenants: [], bannedOperators: [] });
  }, [activeStage?.id, catalog, deferredLineup]);

  const readinessIssues = useMemo(
    () => validateWorkshopLineup(normalizeForSave(lineup, lineup.stages.at(-1)?.id ?? '', catalog)).issues,
    [catalog, lineup],
  );

  const scrollToSection = (id: 'basic' | 'stages' | 'guide' | 'media') => {
    document.getElementById(`we-sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleJumpToIssue = useCallback((issue: WorkshopValidationIssue) => {
    setModal(null);
    if (issue.field === 'title') {
      (basicSectionRef.current ?? document.getElementById('we-sec-basic'))
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightTarget('title');
      window.setTimeout(() => titleInputRef.current?.focus(), 60);
      notify('已定位到「阵容标题」输入框', 'warn');
      return;
    }
    if (issue.field === 'stages') {
      (stagesSectionRef.current ?? document.getElementById('we-sec-stages'))
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setHighlightTarget('stages');
      return;
    }
    if (issue.field === 'units') {
      if (issue.stageId) setActiveStageId(issue.stageId);
      setDockTab('operators');
      setOpPickerTarget('stage');
      (stagesSectionRef.current ?? document.getElementById('we-sec-stages'))
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setHighlightTarget('units');
      window.setTimeout(() => opSearchInputRef.current?.focus(), 60);
      notify('已定位干员库：单击任意干员即可加入当前阶段', 'warn');
    }
  }, [notify]);

  const handleNewBlank = () => {
    if (!isFreshEmpty && !window.confirm('当前有正在编辑的内容，确定清空并新建空白阵容吗？')) {
      return;
    }
    const fresh = createDefaultWorkshopLineup(catalog);
    setLineup(fresh);
    setActiveStageId(fresh.stages[0]?.id ?? '');
    setExpandedUnitOpId(null);
    notify('已新建空白阵容');
  };

  const handleSaveLocal = () => {
    const normalized = normalizeForSave(lineup, activeStage?.id ?? '', catalog);
    const res = validateWorkshopLineup(normalized);
    if (!res.valid) {
      setValidationIssues(res.issues);
      setModal('errors');
      return;
    }
    if (!upsertSavedWorkshopLineup(normalized)) {
      notify('本地保存失败，请检查浏览器存储空间', 'err');
      return;
    }
    onSavedLineupsChange(loadSavedWorkshopLineups());
    setLineup(normalized);
    notify('已保存到本机草稿库');
  };

  const closeShareExportModal = useCallback(() => {
    setModal(null);
    setShareExportData(null);
    setShareExportHint('');
  }, []);

  const handleSelectAllShareExport = useCallback(() => {
    const el = shareExportTextareaRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
    el.setSelectionRange(0, el.value.length);
    setShareExportHint('已全选分享码，请按 Ctrl+C（Mac 按 ⌘+C）或长按复制');
  }, []);

  useEffect(() => {
    if (modal !== 'share-export' || !shareExportData) return;
    const syncAndSelectAll = () => {
      const el = shareExportTextareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const nextHeight = Math.min(Math.max(el.scrollHeight + 4, 136), 280);
      el.style.height = `${nextHeight}px`;
      el.focus({ preventScroll: true });
      el.select();
      el.setSelectionRange(0, el.value.length);
    };
    syncAndSelectAll();
    const raf = window.requestAnimationFrame(syncAndSelectAll);
    return () => window.cancelAnimationFrame(raf);
  }, [modal, shareExportData]);

  const handleCopyShare = async () => {
    const normalized = normalizeForSave(lineup, activeStage?.id ?? '', catalog);
    const res = validateWorkshopLineup(normalized);
    if (!res.valid) {
      setValidationIssues(res.issues);
      setModal('errors');
      return;
    }
    let shareResult: { code: string; mode: 'short' | 'offline'; message: string };
    try {
      shareResult = await createPreferredShareCode(normalized);
    } catch {
      notify('生成分享码失败，请稍后重试', 'err');
      return;
    }
    const copied = await copyShareTextWithFallback(shareResult.message);
    if (copied) {
      notify(
        shareResult.mode === 'short'
          ? `已复制 13 字短分享码 ${shareResult.code}，可发群聊或导入客户端`
          : '已复制 PRTS1 离线分享码，可发群聊或导入客户端',
      );
      return;
    }
    setShareExportHint('');
    setShareExportData(shareResult);
    setModal('share-export');
  };

  const handleRenderInfographic = async () => {
    if (infographicBusy) return;
    setInfographicBusy(true);
    try {
      const normalized = normalizeForSave(lineup, activeStage?.id ?? '', catalog);
      const rendered = await renderLineupInfographic(normalized);
      setInfographicResult(rendered);
      setModal('infographic');
    } catch {
      notify('一图流生成失败，请重试', 'err');
    } finally {
      setInfographicBusy(false);
    }
  };

  const handleUploadCustomImage = async (file: File) => {
    try {
      const compressed = await compressImageFileForStorage(file);
      const refUrl = await storeLineupImage(compressed);
      applyEdit(prev => ({
        ...prev,
        summary: { ...prev.summary, referenceImageUrl: refUrl, referenceImageSource: 'custom' },
      }));
      notify('已绑定自定义参考图（发布时将自动压至 300KB 内传至云端）');
    } catch {
      notify('图片读取或压缩失败，请更换其他图片文件', 'err');
    }
  };

  const handlePublish = async () => {
    if (plazaBusy) return;
    const normalized = normalizeForSave(lineup, activeStage?.id ?? '', catalog);
    const res = validateWorkshopLineup(normalized);
    if (!res.valid) {
      setValidationIssues(res.issues);
      setModal('errors');
      return;
    }
    if (!plazaSession?.token) {
      onRequireAuth('登录社区账号后即可将阵容发布至全站广场，并支持随时原位更新');
      return;
    }
    if (normalized.title.trim() === DEFAULT_WORKSHOP_TEMPLATE_TITLE) {
      titleInputRef.current?.focus();
      notify('请先修改「默认模板」标题后再发布到社区广场', 'warn');
      return;
    }
    if (!normalized.cloudCompId) {
      const tplComp = META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID);
      if (tplComp) {
        const tplLineup = normalizeForSave(
          metaCompGuideToWorkshopLineup(tplComp, catalog, {
            targetSeasonId: normalized.seasonId,
            titleOverride: normalized.title,
          }),
          activeStage?.id ?? '',
          catalog,
        );
        const coreSig = (item: WorkshopLineup) => JSON.stringify({
          strategist: item.strategist,
          strategistNote: item.strategistNote,
          build: item.summary.build,
          tempo: item.summary.tempo,
          gear: item.summary.gear,
          stages: item.stages.map(s => ({
            name: s.name, startRound: s.startRound, endRound: s.endRound,
            recommendedLevel: s.recommendedLevel, stageNote: s.stageNote, gearNote: s.gearNote,
            units: s.units.map(u => ({
              opId: u.opId, tier: u.tier, skill: u.skill, module: u.module,
              elite: u.elite, isCore: u.isCore, equips: u.equips, note: u.note,
            })),
          })),
          prepZone: item.prepZone,
          rounds: item.rounds,
        });
        if (coreSig(normalized) === coreSig(tplLineup)) {
          notify('当前阵容与官方「默认模板」内容完全一致，请先修改为原创内容后再发布', 'warn');
          return;
        }
      }
    }
    setPlazaBusy(true);
    try {
      let cloudImageUrl = '';
      const rawRef = normalized.summary.referenceImageUrl.trim();
      const isCustom = normalized.summary.referenceImageSource === 'custom'
        || (Boolean(rawRef) && normalized.summary.referenceImageSource !== 'auto');
      if (isCustom && rawRef) {
        if (isOfficialMediaUrl(rawRef)) {
          cloudImageUrl = rawRef;
        } else {
          const dataUrl = await resolveLineupImageUrl(rawRef);
          if (dataUrl) {
            const blob = await compressDataUrlToUploadBlob(dataUrl);
            const up = await uploadPlazaMediaBlob(plazaSession.token, blob);
            cloudImageUrl = up.url;
          }
        }
      }
      const payload: WorkshopLineup = {
        ...normalized,
        summary: {
          ...normalized.summary,
          referenceImageUrl: cloudImageUrl,
          ...(cloudImageUrl ? { referenceImageSource: 'custom' as const } : {}),
        },
      };
      if (!cloudImageUrl) delete payload.summary.referenceImageSource;

      const isUpdate = Boolean(normalized.cloudCompId);
      const published = isUpdate
        ? await updatePlazaComp(plazaSession.token, normalized.cloudCompId!, payload)
        : await publishPlazaComp(plazaSession.token, payload);

      const linked: WorkshopLineup = {
        ...normalized,
        cloudCompId: published.item.id,
        updatedAt: published.item.updatedAt,
      };
      upsertSavedWorkshopLineup(linked);
      onSavedLineupsChange(loadSavedWorkshopLineups());
      setLineup(linked);
      onPlazaCompPublished(published.item);
      notify(isUpdate ? '已原位更新线上版本（保留原有赞与评论）' : '发布成功！已同步至全站阵容广场');
    } catch (err) {
      notify(err instanceof Error ? err.message : '发布失败，请稍后重试', 'err');
    } finally {
      setPlazaBusy(false);
    }
  };

  const handleUnpublish = async () => {
    if (plazaBusy || !lineup.cloudCompId) return;
    if (!plazaSession?.token) {
      onRequireAuth('请先登录原发布账号后再撤回线上版本');
      return;
    }
    const targetId = lineup.cloudCompId;
    setPlazaBusy(true);
    try {
      await deletePlazaComp(plazaSession.token, targetId);
      const next: WorkshopLineup = { ...lineup };
      delete next.cloudCompId;
      upsertSavedWorkshopLineup(next);
      onSavedLineupsChange(loadSavedWorkshopLineups());
      setLineup(next);
      onPlazaCompDeleted(targetId);
      notify('已从社区广场撤回（本地草稿保留）');
    } catch (err) {
      notify(err instanceof Error ? err.message : '撤回失败', 'err');
    } finally {
      setPlazaBusy(false);
    }
  };

  const handleImportSubmit = async () => {
    if (!importText.trim()) return;
    setImportError('');
    try {
      const parsed = isShareCodeInput(importText)
        ? await importLineupFromShareInput(importText, catalog.maps.map(m => m.id))
        : parseImportedWorkshopLineupJson(importText);
      const existing = findDuplicateSavedWorkshopLineup(parsed);
      const target = existing ?? parsed;
      const next = recomputeDerivedRounds(target);
      setLineup(next);
      setActiveStageId(pickInitialStageId(next));
      setImportText('');
      setModal(null);
      notify(
        existing
          ? `本地库已存在相同阵容「${existing.title || '未命名'}」，已直接载入该记录`
          : `已载入阵容「${next.title || '未命名'}」`,
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '解析失败');
    }
  };

  const handlePickOp = useCallback((op: SeasonOperatorEntry) => {
    if (opPickerTarget === 'prep') {
      const removing = lineup.prepZone.includes(op.name);
      applyEdit(prev => togglePrepZoneUnit(prev, op.name, activeStage?.id, catalog));
      notify(removing ? `已移出整备区：${op.name}` : `已加入整备区：${op.name}`);
      return;
    }
    if (!activeStage) return;
    const exists = activeStage.units.some(u => u.opId === op.name);
    if (exists) {
      applyEdit(prev => removeStageUnit(prev, activeStage.id, op.name, catalog));
      notify(`已从「${activeStage.name}」移出：${op.name}`);
      return;
    }
    applyEdit(prev => addUnitToStage(prev, activeStage.id, op.name, catalog).lineup);
    setEquipTargetOpId(op.name);
    notify(`已上阵「${activeStage.name}」：${op.name}`);
  }, [activeStage, applyEdit, catalog, lineup.prepZone, notify, opPickerTarget]);

  const handleToggleDockEquip = useCallback((equipName: string) => {
    if (!resolvedEquipTarget || !activeStage) return;
    applyEdit(prev => toggleEquipOnUnit(prev, activeStage.id, resolvedEquipTarget.opId, equipName, catalog));
  }, [activeStage, applyEdit, catalog, resolvedEquipTarget]);

  const handleClonePrevStageUnits = () => {
    if (!activeStage || !prevStage?.units.length) return;
    applyEdit(prev => {
      let next = prev;
      for (const u of prevStage.units) {
        const res = addUnitToStage(next, activeStage.id, u.opId, catalog);
        next = res.lineup;
        next = updateStageUnit(next, activeStage.id, u.opId, {
          skill: u.skill,
          module: u.module,
          elite: u.elite,
          isCore: u.isCore,
          note: u.note,
          equips: [...u.equips],
        }, catalog);
      }
      return next;
    });
    notify(`已继承「${prevStage.name}」的 ${prevStage.units.length} 名干员与配装`);
  };

  const ensureFormationForActiveMap = () => {
    if (!activeMap) return;
    if (!lineup.mapPositions[activeMap.id]?.length) {
      applyEdit(prev => addMapFormation(prev, activeMap.id));
    }
  };

  const handleCopyToNextStage = useCallback((unit: WorkshopUnit, sourceEl: HTMLElement | null) => {
    if (!activeStage || !nextStage) return;
    applyEdit(prev => copyUnitToNextStage(prev, activeStage.id, unit.opId, catalog));

    const motionOn = typeof document === 'undefined' || document.documentElement.dataset.motion !== 'off';
    const cardEl = (sourceEl?.closest('.we-unit-card') as HTMLElement | null) ?? sourceEl;
    const targetTab = stageTabRefs.current[nextStage.id];
    const cardRect = cardEl?.getBoundingClientRect();
    const targetRect = targetTab?.getBoundingClientRect();

    if (motionOn && cardRect && targetRect) {
      const startX = cardRect.left + Math.min(cardRect.width * 0.5, 110);
      const startY = cardRect.top + cardRect.height * 0.38;
      const targetX = targetRect.left + targetRect.width * 0.5;
      const targetY = Math.max(72, targetRect.top + targetRect.height * 0.5);
      const flyId = `${unit.opId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const opMeta = catalog.operatorByName.get(unit.opId);
      setFlyingCopies(prev => [
        ...prev,
        {
          id: flyId,
          opId: unit.opId,
          avatar: getPrimaryOperatorAvatar(unit.opId) ?? '',
          tierRoman: romanTiers[unit.tier - 1] ?? opMeta?.tierRoman ?? '',
          targetLabel: nextStage.name || '下一阶段',
          startX,
          startY,
          dx: targetX - startX,
          dy: targetY - startY,
        },
      ]);
      const catchTimer = window.setTimeout(() => {
        setStageCatchPulse({ stageId: nextStage.id, nonce: Date.now() });
      }, 310);
      const cleanupTimer = window.setTimeout(() => {
        setFlyingCopies(prev => prev.filter(item => item.id !== flyId));
      }, 540);
      flyTimersRef.current.push(catchTimer, cleanupTimer);
    } else {
      setStageCatchPulse({ stageId: nextStage.id, nonce: Date.now() });
    }
    notify(`已投递 ${unit.opId} 到「${nextStage.name}」`);
  }, [activeStage, applyEdit, catalog, nextStage, notify]);

  const resolveTileAtPoint = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return null;
    const hit = document.elementFromPoint(clientX, clientY);
    const tileEl = hit?.closest('[data-tile-x][data-tile-y]');
    if (!tileEl) return null;
    const x = Number(tileEl.getAttribute('data-tile-x'));
    const y = Number(tileEl.getAttribute('data-tile-y'));
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    return { x, y };
  }, []);

  const handlePlaceOnMap = useCallback((opId: string, x: number, y: number) => {
    if (!activeMap) return;
    const tileKind = activeMap.tiles[y]?.[x];
    if (!isTileDeployable(tileKind)) return;
    applyEdit(prev => {
      let next = prev;
      if (!next.mapPositions[activeMap.id]?.length) {
        next = addMapFormation(next, activeMap.id);
      }
      const formId = next.mapPositions[activeMap.id]?.[0]?.formationId;
      return formId ? placeUnitOnMap(next, activeMap.id, formId, opId, x, y, catalog) : next;
    });
    setAimingMapOpId(opId);
    setSelectedMapOpId(null);
  }, [activeMap, applyEdit, catalog]);

  const startMapOperatorDrag = useCallback((opId: string, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    mapDragCleanupRef.current?.();
    const session = {
      opId,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
    mapDragSessionRef.current = session;

    const finish = (dropEvent: PointerEvent | null) => {
      mapDragCleanupRef.current?.();
      mapDragCleanupRef.current = null;
      const active = mapDragSessionRef.current;
      mapDragSessionRef.current = null;
      setMapDragState(null);
      setHoverMapTile(null);
      if (active?.active) {
        suppressNextMapClickRef.current = true;
        window.setTimeout(() => {
          suppressNextMapClickRef.current = false;
        }, 0);
        if (dropEvent) {
          const targetTile = resolveTileAtPoint(dropEvent.clientX, dropEvent.clientY);
          if (targetTile) {
            handlePlaceOnMap(active.opId, targetTile.x, targetTile.y);
          }
        }
      }
    };

    const onMove = (ev: PointerEvent) => {
      const active = mapDragSessionRef.current;
      if (!active || ev.pointerId !== active.pointerId) return;
      if (!active.active) {
        if (Math.hypot(ev.clientX - active.startX, ev.clientY - active.startY) <= 5) return;
        active.active = true;
        setAimingMapOpId(null);
      }
      setMapDragState({ opId: active.opId, clientX: ev.clientX, clientY: ev.clientY });
      setHoverMapTile(resolveTileAtPoint(ev.clientX, ev.clientY));
    };

    const onUp = (ev: PointerEvent) => {
      const active = mapDragSessionRef.current;
      if (!active || ev.pointerId !== active.pointerId) return;
      finish(ev);
    };

    const onCancel = (ev: PointerEvent) => {
      const active = mapDragSessionRef.current;
      if (!active || ev.pointerId !== active.pointerId) return;
      finish(null);
    };

    const onBlur = () => finish(null);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    mapDragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
    };
  }, [handlePlaceOnMap, resolveTileAtPoint]);

  useEffect(() => {
    if (!mapExpanded) {
      mapDragCleanupRef.current?.();
      mapDragCleanupRef.current = null;
      mapDragSessionRef.current = null;
      setMapDragState(null);
      setHoverMapTile(null);
    }
  }, [mapExpanded]);

  useEffect(() => () => {
    mapDragCleanupRef.current?.();
    mapDragCleanupRef.current = null;
  }, []);

  const dockOperatorsGrid = useMemo(() => {
    const prepSet = opPickerTarget === 'prep' ? new Set(lineup.prepZone) : null;
    const stageSet = opPickerTarget === 'prep' ? null : new Set(activeStage?.units.map(u => u.opId) ?? []);
    return (
      <div className="we-dock-grid">
        {filteredOps.map(op => {
          const inTarget = prepSet ? prepSet.has(op.name) : Boolean(stageSet?.has(op.name));
          return (
            <DockOperatorCard
              key={op.name}
              op={op}
              inTarget={inTarget}
              onPick={handlePickOp}
            />
          );
        })}
        {filteredOps.length === 0 && (
          <div className="we-dock-empty" style={{ gridColumn: '1 / -1', padding: '18px 10px' }}>
            <p style={{ margin: 0, fontSize: 12 }}>当前筛选下暂无匹配干员</p>
          </div>
        )}
      </div>
    );
  }, [activeStage?.units, filteredOps, handlePickOp, lineup.prepZone, opPickerTarget]);

  const activeCatalogOpCount = useMemo(
    () => catalog.operators.filter(o => !o.retired).length,
    [catalog.operators],
  );

  const dragGhostInfo = useMemo(() => {
    if (!mapDragState || !activeMap) return null;
    const avatar = getPrimaryOperatorAvatar(mapDragState.opId);
    const opEntry = catalog.operatorByName.get(mapDragState.opId);
    const isRealMap = Boolean(activeMap.boardQuad && activeMap.imageUrl);
    let badge: { text: string; tone: 'valid' | 'warn' | 'blocked' } | null = null;
    if (hoverMapTile) {
      const tileKind = activeMap.tiles[hoverMapTile.y]?.[hoverMapTile.x];
      const canDeploy = isTileDeployable(tileKind);
      if (!canDeploy) {
        badge = { text: '不可部署', tone: 'blocked' };
      } else if (!isRealMap && opEntry?.elevation === 'ground' && tileKind === 'high') {
        badge = { text: '建议地面', tone: 'warn' };
      } else if (!isRealMap && opEntry?.elevation === 'high' && tileKind === 'ground') {
        badge = { text: '建议高台', tone: 'warn' };
      } else {
        badge = { text: `${MAP_COL_LABELS[hoverMapTile.x]}${hoverMapTile.y + 1}`, tone: 'valid' };
      }
    }
    return {
      ...mapDragState,
      avatar,
      tierRoman: unitTiers.get(mapDragState.opId) ?? opEntry?.tierRoman,
      badge,
    };
  }, [activeMap, catalog, hoverMapTile, mapDragState, unitTiers]);

  return (
    <div className="we-root">
      {/* Top Action Toolbar */}
      <div className="we-topbar">
        <div className="we-topbar-left">
          <span
            className={`we-seq-pill is-${lineupSequence}`}
            title={lineupSequence === 'seq1' ? '当前编辑版本：序列 I（最新）' : '当前编辑版本：序列 0（历史公式）'}
          >
            {lineupSequence === 'seq1' ? '序列 I' : '序列 0'}
          </span>
          <button
            type="button"
            className="d-button d-small"
            onClick={handleNewBlank}
          >
            <FilePlus2 size={13} />新建空白
          </button>
          <button type="button" className="d-button d-small" onClick={() => { setTemplateQuery(''); setModal('templates'); }}>
            <Copy size={13} />套用模板 ({templateTotalCount})
          </button>
          <button type="button" className="d-button d-small" onClick={() => setModal('saved')}>
            <FolderOpen size={13} />本地库 ({savedLineups.length})
          </button>
          <button type="button" className="d-button d-small" onClick={() => { setImportError(''); setModal('import'); }}>
            <Upload size={13} />导入分享码
          </button>
        </div>

        <div className="we-topbar-right">
          <button
            type="button"
            className="d-button d-small"
            onClick={() => setDockTab('preview')}
          >
            <Eye size={13} />实时预览卡片
          </button>
          <button type="button" className="d-button d-small" disabled={infographicBusy} onClick={() => void handleRenderInfographic()}>
            <Sparkles size={13} />{infographicBusy ? '生成中…' : '导出一图流'}
          </button>
          <button type="button" className="d-button d-small" onClick={() => void handleCopyShare()}>
            <Share2 size={13} />分享码
          </button>
          <button type="button" className="d-button d-small" onClick={handleSaveLocal}>
            <Save size={13} />保存本地
          </button>
          <button
            type="button"
            className={`d-button d-small we-publish-btn${lineup.cloudCompId ? ' is-live' : ''}`}
            disabled={plazaBusy}
            onClick={() => void handlePublish()}
          >
            <CloudUpload size={13} />
            <span>{plazaBusy ? '同步中…' : lineup.cloudCompId ? '更新线上版本' : '发布到广场'}</span>
          </button>
        </div>
      </div>

      {/* Persistent Readiness Strip (Always visible below topbar) */}
      <div
        className={`we-readiness-bar${readinessIssues.length > 0 ? ' is-warn' : ' is-ok'}`}
        role="status"
        aria-live="polite"
      >
        {readinessIssues.length > 0 ? (
          <>
            <div className="we-readiness-chips">
              <span className="we-readiness-lead">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>还差 {readinessIssues.length} 项必填即可发布：</span>
              </span>
              {readinessIssues.map((iss, idx) => (
                <button
                  key={`${iss.field}-${idx}`}
                  type="button"
                  className="we-readiness-chip"
                  onClick={() => handleJumpToIssue(iss)}
                >
                  <span>{getIssueChipLabel(iss, lineup)}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ))}
            </div>
            <span className="we-readiness-hint">其余策略家、阶段说明、逐回合与站位均为选填</span>
          </>
        ) : (
          <>
            <div className="we-readiness-chips">
              <Check size={14} aria-hidden="true" />
              <strong>已满足发布条件（其余均为选填，可随时保存或发布）</strong>
            </div>
            <span className="we-readiness-hint">共 {totalUniqueStageOps} 名上阵干员</span>
          </>
        )}
      </div>

      {toast && (
        <div className={`we-toast is-${toast.tone}`} role="status">
          {toast.tone === 'ok' ? <Check size={13} /> : <AlertTriangle size={13} />}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* Quick-Start Guide for Empty State */}
      {isFreshEmpty && (
        <section className="we-quickstart" aria-label="快速起步引导">
          <button
            type="button"
            className="we-qs-card is-accent"
            onClick={() => { setTemplateQuery(''); setModal('templates'); }}
          >
            <span className="we-qs-icon"><Copy size={18} /></span>
            <div>
              <strong>套用官方默认模板或序列 I 阵容</strong>
              <small>一键导入官方示范「默认模板」或序列 I 社区共创阵容，直接按阶段改写发布</small>
            </div>
          </button>
          <button
            type="button"
            className="we-qs-card"
            onClick={() => { setImportError(''); setModal('import'); }}
          >
            <span className="we-qs-icon"><Upload size={18} /></span>
            <div>
              <strong>粘贴 PRTS# 短码 / PRTS1 接着改</strong>
              <small>粘贴 13 字云端短分享码或旧版离线分享码，在网页继续编辑发布</small>
            </div>
          </button>
          <button
            type="button"
            className="we-qs-card"
            onClick={() => {
              setDockTab('operators');
              titleInputRef.current?.focus();
            }}
          >
            <span className="we-qs-icon"><Users size={18} /></span>
            <div>
              <strong>直接自建：右侧点选干员上阵</strong>
              <small>填好标题后，在右侧常驻干员库直接单击头像即可拼出完整体系</small>
            </div>
          </button>
        </section>
      )}

      {/* Split-Screen Visual Builder Workbench */}
      <div className="we-workbench">
        {/* LEFT MAIN CANVAS */}
        <div className="we-builder-main">
          {/* Anchor Nav Strip */}
          <div className="we-anchor-bar d-panel">
            <div className="we-anchor-links">
              <button type="button" onClick={() => scrollToSection('basic')}>01 基础 & 防 Ban</button>
              <button type="button" onClick={() => scrollToSection('stages')}>02 阶段编队 ({lineup.stages.length})</button>
              <button type="button" onClick={() => scrollToSection('guide')}>03 出装 & 回合轴</button>
              <button type="button" onClick={() => scrollToSection('media')}>04 站位 & 一图流</button>
            </div>
            <div className="we-anchor-covs" aria-label="全阶段去重盟约汇总">
              {allStagesAlliances.map(al => (
                <button
                  key={al.name}
                  type="button"
                  className={`we-cov-pill${al.required ? ' is-req' : ''}`}
                  title="全阶段干员去重盟约（点击切换是否为本阵容刚需）"
                  onClick={() => handleToggleAllianceRequired(al.name, al.required)}
                >
                  <CovenantEmblemSvg name={al.name} size={12} />
                  <span>{al.count}{al.name}</span>
                  {al.required && <em>刚需</em>}
                </button>
              ))}
            </div>
          </div>

          {/* STEP 01: Basic Info & Strategist & Collapsible Ban Policy */}
          <section id="we-sec-basic" ref={basicSectionRef} className="we-card d-panel">
            <header className="we-card-head">
              <div className="we-card-title-row">
                <span className="we-sec-tag">步骤 01</span>
                <h2>基础信息与推荐策略家</h2>
                <span className="we-req-badge">仅标题必填</span>
              </div>
              <div className="we-diff-group" role="group" aria-label="难度分级">
                {CATEGORIES.map(cat => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={lineup.category === cat}
                    onClick={() => applyEdit(prev => ({ ...prev, category: cat }))}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </header>

            <div className="we-form-grid">
              <label className="we-field">
                <span className="we-field-label">
                  <span className="we-req-star" aria-hidden="true">*</span>
                  <span>阵容标题</span>
                  <span className="we-req-pill">必填 · 2–28 字</span>
                </span>
                <input
                  ref={titleInputRef}
                  type="text"
                  className={`we-input we-title-input${highlightTarget === 'title' ? ' is-highlight-pulse' : ''}`}
                  value={lineup.title}
                  maxLength={28}
                  onChange={e => applyEdit(prev => ({ ...prev, title: e.target.value }))}
                  placeholder="例如：森蚺沙砾机 · 不屈卡西（28 字内说清核心）"
                />
              </label>

              <div className="we-field">
                <span className="we-field-label">
                  <span>推荐策略家</span>
                  <span className="we-opt-pill">选填</span>
                </span>
                <div className="we-strat-picker-row">
                  {selectedStrategist?.image && (
                    <img
                      src={selectedStrategist.image}
                      alt={selectedStrategist.name}
                      className="we-strat-img"
                      style={{ flexShrink: 0 }}
                    />
                  )}
                  <input
                    type="text"
                    className="we-input"
                    value={lineup.strategist}
                    maxLength={60}
                    onChange={e => applyEdit(prev => ({ ...prev, strategist: e.target.value }))}
                    placeholder="如：森蚺 / 复奏 / 任意策略家"
                  />
                  <button type="button" className="d-button d-small" onClick={() => { setStratQuery(''); setModal('strategies'); }}>
                    图鉴选择
                  </button>
                </div>
              </div>
            </div>

            <div className="we-collapsible">
              <button
                type="button"
                className="we-collapsible-toggle"
                aria-expanded={advancedBasicOpen}
                onClick={() => setAdvancedBasicOpen(v => !v)}
              >
                {advancedBasicOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>展开选填：局外避坑短备注 &amp; 防 Ban 核心配置（仅计核心盟约 / 必留干员）</span>
                {hasAdvancedBasicConfig && <span className="we-filled-pill">已配置</span>}
              </button>

              {advancedBasicOpen && (
                <div className="we-collapsible-body">
                  <label className="we-field">
                    <span className="we-field-label">
                      <span>策略家 / 局外避坑短备注</span>
                      <span className="we-opt-pill">选填</span>
                      <small className="we-field-hint">会在详情页顶部醒目提示</small>
                    </span>
                    <input
                      type="text"
                      className="we-input"
                      value={lineup.strategistNote}
                      maxLength={200}
                      onChange={e => applyEdit(prev => ({ ...prev, strategistNote: e.target.value }))}
                      placeholder="例：砾进图前卸模组带 1 技能；R2 能守住再停二本"
                    />
                  </label>

                  <div className="we-ban-policy">
                    <div className="we-ban-policy-head">
                      <strong>防 Ban 核心配置（未 Ban 即 100% 可玩）</strong>
                      <div className="we-ban-policy-head-actions">
                        <span className="d-muted">默认已按 ★ 核心标记与刚需盟约自动推导</span>
                        {lineup.banPolicy && (
                          <button
                            type="button"
                            className="d-text-button"
                            onClick={() => applyEdit(prev => ({ ...prev, banPolicy: undefined }))}
                          >
                            恢复默认
                          </button>
                        )}
                      </div>
                    </div>

                    <label
                      className="we-ban-policy-toggle"
                      title="开启后，卡片与防 Ban 评分仅按核心盟约与必留干员判定；关闭后全部激活盟约均展示并参与扣分"
                    >
                      <input
                        type="checkbox"
                        checked={effectiveBan.strictCoreOnly}
                        onChange={e => updateBanPolicy({ strictCoreOnly: e.target.checked })}
                      />
                      <span>仅按核心条件判 Ban（仅计核心盟约；关则全部盟约展示并参与扣分）</span>
                    </label>

                    {allLineupOps.length > 0 ? (
                      <>
                        <div className="we-ban-sub-group">
                          <span className="we-ban-sub-label">必留干员（联动其核心盟约）</span>
                          <div className="we-ban-op-chips">
                            {allLineupOps.map(opName => {
                              const selected = effectiveBan.criticalOperators.includes(opName);
                              return (
                                <button
                                  key={opName}
                                  type="button"
                                  className={`we-ban-op-chip${selected ? ' is-core' : ''}`}
                                  aria-pressed={selected}
                                  onClick={() =>
                                    updateBanPolicy({
                                      criticalOperators: selected
                                        ? effectiveBan.criticalOperators.filter(n => n !== opName)
                                        : [...effectiveBan.criticalOperators, opName],
                                    })
                                  }
                                >
                                  <OperatorAvatar name={opName} size="sm" showName={false} showTier={false} />
                                  <span>{opName}</span>
                                  {selected && <Check size={11} />}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="we-ban-sub-group">
                          <span className="we-ban-sub-label">核心与卡片盟约（最多 5 项）</span>
                          <div className="we-ban-cov-chips">
                            {terminalAlliances.length > 0 ? terminalAlliances.map(al => {
                              const active = effectiveBan.coreCovenants.includes(al.name);
                              return (
                                <button
                                  key={al.name}
                                  type="button"
                                  className={`we-ban-cov-chip${active ? ' is-core' : ''}`}
                                  aria-pressed={active}
                                  onClick={() => {
                                    if (active) {
                                      updateBanPolicy({
                                        coreCovenants: effectiveBan.coreCovenants.filter(n => n !== al.name),
                                      });
                                      return;
                                    }
                                    if (effectiveBan.coreCovenants.length >= 5) {
                                      notify('核心与卡片盟约最多勾选 5 项', 'warn');
                                      return;
                                    }
                                    updateBanPolicy({
                                      coreCovenants: [...effectiveBan.coreCovenants, al.name],
                                    });
                                  }}
                                >
                                  <CovenantEmblemSvg name={al.name} size={12} />
                                  <span>{al.count}{al.name}{al.required ? '·刚需' : ''}</span>
                                  {active && <Check size={11} />}
                                </button>
                              );
                            }) : (
                              <span className="d-muted" style={{ fontSize: 12 }}>先加入干员生成阶段盟约</span>
                            )}
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="d-muted" style={{ margin: 0, fontSize: 12 }}>
                        在下方加入干员并标 ★ 核心后，会自动同步为防 Ban 必留干员与核心盟约，无需重复勾选。
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* STEP 02: Stage Roster Builder */}
          <section
            id="we-sec-stages"
            ref={stagesSectionRef}
            className={`we-card d-panel${highlightTarget === 'stages' ? ' is-highlight-pulse' : ''}`}
          >
            <header className="we-card-head">
              <div className="we-card-title-row">
                <span className="we-sec-tag">步骤 02</span>
                <h2>阶段阵容与干员配装</h2>
                <span className="we-req-badge">* 至少 3 人（任一阶段均可）</span>
              </div>
              <div className="d-inline">
                <button
                  type="button"
                  className="d-button d-small d-primary"
                  onClick={() => {
                    setOpPickerTarget('stage');
                    setDockTab('operators');
                    window.setTimeout(() => opSearchInputRef.current?.focus(), 40);
                  }}
                >
                  <Users size={13} />去右侧选干员上阵
                </button>
                <button
                  type="button"
                  className="d-button d-small"
                  onClick={() => {
                    setOpPickerTarget('prep');
                    setDockTab('operators');
                  }}
                >
                  <Plus size={13} />配整备区 ({lineup.prepZone.length})
                </button>
              </div>
            </header>

            {/* Stage Tabs */}
            <div className="we-stage-tabs">
              {lineup.stages.map((st, idx) => {
                const isCatching = stageCatchPulse?.stageId === st.id;
                return (
                  <button
                    key={st.id}
                    ref={el => { stageTabRefs.current[st.id] = el; }}
                    type="button"
                    className={`we-stage-tab${st.id === activeStage?.id ? ' is-active' : ''}${isCatching ? ' is-stage-catch' : ''}`}
                    onClick={() => {
                      setActiveStageId(st.id);
                      setExpandedUnitOpId(null);
                    }}
                  >
                    <strong>{st.name || `阶段 ${idx + 1}`}</strong>
                    <small>R{st.startRound}–R{st.endRound} · {st.recommendedLevel}本 · {st.units.length}人</small>
                    {isCatching && (
                      <span key={stageCatchPulse.nonce} className="we-stage-plus" aria-hidden="true">+1</span>
                    )}
                  </button>
                );
              })}
              {lineup.stages.length < 6 && (
                <button
                  type="button"
                  className="we-stage-add-btn"
                  onClick={() => {
                    if (!activeStage) return;
                    const probe = addWorkshopStage(lineup, activeStage.id, catalog);
                    if (probe.stages.length === lineup.stages.length) {
                      notify('当前阶段区间已无法继续拆分', 'warn');
                      return;
                    }
                    const created = probe.stages.find(s => !lineup.stages.some(o => o.id === s.id));
                    applyEdit(prev => addWorkshopStage(prev, activeStage.id, catalog));
                    if (created) setActiveStageId(created.id);
                  }}
                >
                  <Plus size={13} />拆分新阶段
                </button>
              )}
            </div>

            {activeStage && (
              <>
                <div className="we-stage-meta-bar">
                  <label className="we-inline-field">
                    <span>阶段名称</span>
                    <input
                      type="text"
                      className="we-input"
                      value={activeStage.name}
                      maxLength={40}
                      onChange={e => applyEdit(prev => updateStageMeta(prev, activeStage.id, { name: e.target.value }))}
                    />
                  </label>

                  <div className="we-inline-pills">
                    <span>推荐本数</span>
                    <div className="we-seg-group">
                      {([1, 2, 3, 4, 5, 6] as const).map(lv => (
                        <button
                          key={lv}
                          type="button"
                          aria-pressed={activeStage.recommendedLevel === lv}
                          onClick={() => applyEdit(prev => updateStageMeta(prev, activeStage.id, { recommendedLevel: lv }))}
                        >
                          {lv}本
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="we-inline-pills">
                    <span>结束回合</span>
                    <div className="we-stepper">
                      <button
                        type="button"
                        disabled={activeStageIdx === lineup.stages.length - 1 || activeStage.endRound <= activeStage.startRound}
                        onClick={() => applyEdit(prev => updateStageMeta(prev, activeStage.id, { endRound: activeStage.endRound - 1 }))}
                        aria-label="减少结束回合"
                      >
                        <ChevronLeft size={13} />
                      </button>
                      <strong>R{activeStage.endRound}</strong>
                      <button
                        type="button"
                        disabled={activeStageIdx === lineup.stages.length - 1 || activeStage.endRound >= 15 - (lineup.stages.length - 1 - activeStageIdx)}
                        onClick={() => applyEdit(prev => updateStageMeta(prev, activeStage.id, { endRound: activeStage.endRound + 1 }))}
                        aria-label="增加结束回合"
                      >
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>

                  {lineup.stages.length > 1 && (
                    <button
                      type="button"
                      className="d-button d-small we-danger-btn"
                      onClick={() => {
                        const fallback = lineup.stages[Math.max(0, activeStageIdx - 1)] ?? lineup.stages[1];
                        applyEdit(prev => removeWorkshopStage(prev, activeStage.id, catalog));
                        if (fallback) setActiveStageId(fallback.id);
                      }}
                    >
                      <Trash2 size={12} />删除阶段
                    </button>
                  )}
                </div>

                {/* Lightweight Roster Grid */}
                <div className={`we-roster-grid${highlightTarget === 'units' ? ' is-highlight-pulse' : ''}`}>
                  {activeStage.units.map(unit => {
                    const opMeta = catalog.operatorByName.get(unit.opId);
                    const skillCount = opMeta?.skillNames?.length || 3;
                    const isEquipFocused = dockTab === 'equips' && resolvedEquipTarget?.opId === unit.opId;
                    const isExpanded = expandedUnitOpId === unit.opId;
                    const summaryChips = [
                      unit.skill > 0 ? `${unit.skill}技` : '',
                      unit.module === 'none' ? '卸模' : unit.module ? `${unit.module}模` : '',
                      unit.elite === 1 ? '卡普通' : unit.elite === 2 ? '需精锐' : '',
                      unit.note.trim() ? '有备注' : '',
                    ].filter(Boolean);
                    const alreadyInNext = Boolean(nextStage?.units.some(u => u.opId === unit.opId));
                    return (
                      <div key={unit.opId} className={`we-unit-card${unit.isCore ? ' is-core' : ''}${isEquipFocused ? ' is-equip-target' : ''}`}>
                        <div className="we-unit-top">
                          <OperatorAvatar name={unit.opId} tier={romanTiers[unit.tier - 1]} size="sm" showName={false} />
                          <div className="we-unit-id">
                            <strong>{unit.opId}</strong>
                            <span>{(opMeta?.covenants ?? []).slice(0, 2).join(' · ') || '自选干员'}</span>
                          </div>
                          <button
                            type="button"
                            className={`we-core-star${unit.isCore ? ' is-on' : ''}`}
                            title={unit.isCore ? '取消核心标记' : '设为阵容核心'}
                            onClick={() => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { isCore: !unit.isCore }, catalog))}
                          >
                            <Star size={13} fill={unit.isCore ? 'currentColor' : 'none'} />
                          </button>
                          <button
                            type="button"
                            className="we-unit-del"
                            title="移出本阶段"
                            onClick={() => {
                              applyEdit(prev => removeStageUnit(prev, activeStage.id, unit.opId, catalog));
                              if (expandedUnitOpId === unit.opId) setExpandedUnitOpId(null);
                            }}
                          >
                            <X size={13} />
                          </button>
                        </div>

                        <div className="we-unit-equips">
                          {unit.equips.map(eqName => (
                            <button
                              key={eqName}
                              type="button"
                              className="we-eq-chip"
                              title="点击卸下装备"
                              onClick={() => applyEdit(prev => toggleEquipOnUnit(prev, activeStage.id, unit.opId, eqName, catalog))}
                            >
                              <EquipIcon trapId={equipByName.get(eqName)?.trapId} name={eqName} size={14} />
                              <span>{eqName}</span>
                              <X size={10} />
                            </button>
                          ))}
                          <button
                            type="button"
                            className="we-eq-add"
                            onClick={() => {
                              setEquipTargetOpId(unit.opId);
                              setDockTab('equips');
                              setEquipBannerPulse(true);
                              notify(`右侧已切换至装备库，正在为「${unit.opId}」配装`);
                            }}
                          >
                            + 配装
                          </button>
                        </div>

                        <div className="we-unit-compact-bar">
                          <div className="we-unit-summary-chips">
                            {summaryChips.map(label => (
                              <span key={label} className="we-unit-meta-chip">{label}</span>
                            ))}
                          </div>
                          <div className="we-unit-compact-actions">
                            {nextStage && (
                              <button
                                type="button"
                                className={`we-copy-next${alreadyInNext ? ' is-done' : ''}`}
                                disabled={alreadyInNext}
                                title={alreadyInNext ? `已存在于「${nextStage.name}」` : `投递到「${nextStage.name}」`}
                                onClick={e => handleCopyToNextStage(unit, e.currentTarget)}
                              >
                                {alreadyInNext ? '✓ 已在下阶段' : '→ 下阶段'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="we-unit-expand-btn"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedUnitOpId(prev => (prev === unit.opId ? null : unit.opId))}
                            >
                              {isExpanded ? '收起细调 ▴' : '调技能/模组/备注 ▾'}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="we-unit-drawer">
                            <div className="we-pill-controls">
                              <div className="we-pill-row">
                                <span className="we-pill-label">技能</span>
                                <div className="we-seg-group">
                                  <button
                                    type="button"
                                    aria-pressed={unit.skill === 0}
                                    onClick={() => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { skill: 0 }, catalog))}
                                  >
                                    默认
                                  </button>
                                  {Array.from({ length: Math.max(1, skillCount) }, (_, i) => i + 1).map(s => (
                                    <button
                                      key={s}
                                      type="button"
                                      aria-pressed={unit.skill === s}
                                      onClick={() => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { skill: s as WorkshopUnit['skill'] }, catalog))}
                                    >
                                      {s}技
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="we-pill-row">
                                <span className="we-pill-label">模组</span>
                                <div className="we-seg-group">
                                  {MODULE_OPTIONS.map(o => (
                                    <button
                                      key={o.value || 'default'}
                                      type="button"
                                      aria-pressed={(unit.module ?? '') === o.value}
                                      onClick={() => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { module: o.value }, catalog))}
                                    >
                                      {o.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="we-pill-row">
                                <span className="we-pill-label">形态</span>
                                <div className="we-seg-group">
                                  {ELITE_OPTIONS.map(o => (
                                    <button
                                      key={o.value}
                                      type="button"
                                      aria-pressed={(unit.elite ?? 0) === o.value}
                                      onClick={() => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { elite: o.value }, catalog))}
                                    >
                                      {o.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>

                            <input
                              type="text"
                              className="we-mini-input"
                              value={unit.note}
                              maxLength={120}
                              onChange={e => applyEdit(prev => updateStageUnit(prev, activeStage.id, unit.opId, { note: e.target.value }, catalog))}
                              placeholder="选填：定位 / 替代说明…"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {activeStage.units.length === 0 && (
                    <div className="we-empty-stage-hint">
                      <p>当前「{activeStage.name}」暂未安排干员——可在右侧干员库直接单击添加</p>
                      {prevStage && prevStage.units.length > 0 && (
                        <button type="button" className="d-button d-small d-primary" onClick={handleClonePrevStageUnits}>
                          <Copy size={13} />一键继承「{prevStage.name}」({prevStage.units.length}人)
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Prep Zone Row */}
                {lineup.prepZone.length > 0 && (
                  <div className="we-prep-row">
                    <strong>整备区留牌：</strong>
                    <div className="we-prep-chips">
                      {lineup.prepZone.map(opName => (
                        <button
                          key={opName}
                          type="button"
                          className="we-prep-chip"
                          title="点击移出整备区"
                          onClick={() => applyEdit(prev => togglePrepZoneUnit(prev, opName, activeStage.id, catalog))}
                        >
                          <OperatorAvatar name={opName} size="sm" showName={false} showTier={false} />
                          <span>{opName}</span>
                          <X size={11} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <label className="we-field" style={{ marginTop: 10 }}>
                  <span className="we-field-label">
                    <span>「{activeStage.name}」阶段运营说明</span>
                    <span className="we-opt-pill">选填</span>
                    <small className="we-field-hint">会作为本阶段默认跟打提示，留空不影响发布</small>
                  </span>
                  <textarea
                    className="we-textarea"
                    rows={2}
                    value={activeStage.stageNote}
                    onChange={e => applyEdit(prev => updateStageMeta(prev, activeStage.id, { stageNote: e.target.value }))}
                    placeholder="选填：例如 R2 直接升二本搜砾，配折桠凑 2 不屈稳血"
                  />
                </label>
              </>
            )}
          </section>

          {/* STEP 03: Guide Summary & R1-R15 Pace (All Optional, Collapsed by Default) */}
          <section id="we-sec-guide" className="we-card d-panel">
            <header className="we-card-head">
              <div className="we-card-title-row">
                <span className="we-sec-tag is-opt">步骤 03 · 全部选填</span>
                <h2>构筑总结、出装要点与逐回合提示</h2>
                {hasGuideSummaryData && <span className="we-filled-pill">已填写</span>}
              </div>
              <button
                type="button"
                className="d-button d-small"
                aria-expanded={guideSummaryOpen}
                onClick={() => setGuideSummaryOpen(v => !v)}
              >
                {guideSummaryOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>{guideSummaryOpen ? '收起进阶选填' : '展开补充（选填）'}</span>
              </button>
            </header>

            {!guideSummaryOpen ? (
              <p className="d-muted" style={{ margin: 0, fontSize: 12.5 }}>
                只想快速发阵？这里全都可以不填，填好标题与干员即可直接发布。
              </p>
            ) : (
              <>
                <div className="we-form-grid">
                  <label className="we-field">
                    <span className="we-field-label">
                      <span>构筑核心（一句话讲清赢法与联动）</span>
                      <span className="we-opt-pill">选填</span>
                    </span>
                    <textarea
                      className="we-textarea"
                      rows={3}
                      value={lineup.summary.build}
                      onChange={e => applyEdit(prev => ({ ...prev, summary: { ...prev.summary, build: e.target.value } }))}
                      placeholder="例如：暴躁铁皮触发砾再部署，叠不屈与卡西米尔；先稳循环再补对空。"
                    />
                  </label>

                  <label className="we-field">
                    <span className="we-field-label">
                      <span>节奏运营（几本停牌、几回合升本）</span>
                      <span className="we-opt-pill">选填</span>
                    </span>
                    <textarea
                      className="we-textarea"
                      rows={3}
                      value={lineup.summary.tempo}
                      onChange={e => applyEdit(prev => ({ ...prev, summary: { ...prev.summary, tempo: e.target.value } }))}
                      placeholder="例如：二本停牌叠层，R9 升四本，R10 升五本找终场。"
                    />
                  </label>

                  <label className="we-field we-span-2">
                    <span className="we-field-label">
                      <span>核心出装与避坑要点（自动匹配装备图标展示）</span>
                      <span className="we-opt-pill">选填</span>
                    </span>
                    <textarea
                      className="we-textarea"
                      rows={3}
                      value={lineup.summary.gear}
                      onChange={e => applyEdit(prev => ({ ...prev, summary: { ...prev.summary, gear: e.target.value } }))}
                      placeholder="例如：砾专武红色注射器 + 不屈弹射器；无线电对讲机给铁皮，战力装给大丑。"
                    />
                  </label>
                </div>

                <div className="we-subcollapse-bar">
                  <button
                    type="button"
                    className="d-button d-small"
                    aria-expanded={roundsExpanded}
                    onClick={() => setRoundsExpanded(v => !v)}
                  >
                    {roundsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span>{roundsExpanded ? '收起逐回合运营提示' : '展开逐回合运营提示（R1–R15，全部选填）'}</span>
                  </button>
                </div>

                {roundsExpanded && (
                  <div className="we-rounds-table">
                    {lineup.rounds.map(r => (
                      <div key={r.round} className={`we-round-row${r.isManual ? ' is-manual' : ''}`}>
                        <span className="we-round-num">R{r.round}</span>
                        <div className="we-seg-group is-compact">
                          {([1, 2, 3, 4, 5, 6] as const).map(lv => (
                            <button
                              key={lv}
                              type="button"
                              aria-pressed={r.level === lv}
                              onClick={() => applyEdit(prev => updateWorkshopRound(prev, r.round, { level: lv }))}
                            >
                              {lv}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          className="we-input"
                          value={r.instruction}
                          onChange={e => applyEdit(prev => updateWorkshopRound(prev, r.round, { instruction: e.target.value }))}
                          placeholder={`R${r.round} 运营提示（选填，留空默认跟随阶段说明）`}
                        />
                        {r.isManual ? (
                          <button
                            type="button"
                            className="d-text-button"
                            title="恢复跟随所属阶段说明"
                            onClick={() => applyEdit(prev => resetWorkshopRoundToDerived(prev, r.round))}
                          >
                            <RotateCcw size={12} />
                          </button>
                        ) : (
                          <span className="we-derived-tag">跟随阶段</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          {/* STEP 04: Optional 2.5D Map Placement & Infographic */}
          <section id="we-sec-media" className="we-card d-panel">
            <header className="we-card-head">
              <div>
                <span className="we-sec-tag">步骤 04 · 选填</span>
                <h2>官方战场 2.5D 站位与攻略图</h2>
              </div>
              <button
                type="button"
                className="d-button d-small"
                onClick={() => {
                  const next = !mapExpanded;
                  setMapExpanded(next);
                  if (next) ensureFormationForActiveMap();
                }}
              >
                <MapIcon size={13} />
                <span>{mapExpanded ? '收起站位棋盘' : '展开配置战场站位（选填）'}</span>
              </button>
            </header>

            {mapExpanded && activeMap && (
              <div className="we-map-editor">
                <div className="we-map-pills">
                  {catalog.maps.map(m => {
                    const count = lineup.mapPositions[m.id]?.[0]?.placements.length ?? 0;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`we-map-pill${m.id === activeMap.id ? ' is-active' : ''}`}
                        onClick={() => {
                          setActiveMapId(m.id);
                          setSelectedMapOpId(null);
                          setAimingMapOpId(null);
                          if (!lineup.mapPositions[m.id]?.length) {
                            applyEdit(prev => addMapFormation(prev, m.id));
                          }
                        }}
                      >
                        <span>{m.shortName || m.name}</span>
                        {count > 0 && <small>{count}</small>}
                      </button>
                    );
                  })}
                </div>

                <div className="we-map-drag-hint">
                  按住下方干员直接拖到地块即可部署/挪位，也可单击选中后再点地块（右键地块可撤回）
                </div>

                <div className="we-map-pool">
                  {deployablePool.map(opName => {
                    const placed = activeFormation?.placements.some(p => p.opId === opName);
                    const isDraggingThis = mapDragState?.opId === opName;
                    return (
                      <button
                        key={opName}
                        type="button"
                        className={`we-map-op-btn${selectedMapOpId === opName ? ' is-selected' : ''}${placed ? ' is-placed' : ''}${isDraggingThis ? ' is-dragging' : ''}`}
                        draggable={false}
                        onDragStart={e => e.preventDefault()}
                        onPointerDownCapture={e => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          startMapOperatorDrag(opName, e);
                        }}
                        onClick={() => {
                          if (suppressNextMapClickRef.current) return;
                          setSelectedMapOpId(prev => (prev === opName ? null : opName));
                        }}
                        title={placed ? `${opName} 已部署，按住可拖拽挪位` : `按住拖到棋盘地块部署，或单击后点击格子`}
                      >
                        <OperatorAvatar name={opName} size="sm" showName={false} showTier={false} />
                        <span>{opName}</span>
                      </button>
                    );
                  })}
                </div>

                <TacticalBoard25D
                  map={activeMap}
                  placements={activeFormation?.placements ?? []}
                  catalog={catalog}
                  unitTiers={unitTiers}
                  interactive
                  selectedOpId={selectedMapOpId}
                  aimingOpId={aimingMapOpId}
                  draggingOpId={mapDragState?.opId ?? null}
                  hoverTile={hoverMapTile}
                  onTileClick={(x, y, tileKind, existing) => {
                    if (suppressNextMapClickRef.current) return;
                    if (existing) {
                      setAimingMapOpId(prev => (prev === existing.opId ? null : existing.opId));
                      return;
                    }
                    if (!selectedMapOpId || !isTileDeployable(tileKind)) return;
                    handlePlaceOnMap(selectedMapOpId, x, y);
                  }}
                  onTileContextMenu={(_x, _y, placement) => {
                    if (!placement || !activeFormation) return;
                    applyEdit(prev => removeUnitFromMap(prev, activeMap.id, activeFormation.formationId, placement.opId));
                    setAimingMapOpId(prev => (prev === placement.opId ? null : prev));
                  }}
                  onUnitPointerDown={(opId, _x, _y, e) => startMapOperatorDrag(opId, e)}
                  onSetDirection={(opId, dir: WorkshopDirection) => {
                    if (!activeFormation) return;
                    applyEdit(prev => setUnitDirectionOnMap(prev, activeMap.id, activeFormation.formationId, opId, dir));
                    setAimingMapOpId(null);
                  }}
                  onRemoveUnit={opId => {
                    if (!activeFormation) return;
                    applyEdit(prev => removeUnitFromMap(prev, activeMap.id, activeFormation.formationId, opId));
                    setAimingMapOpId(null);
                  }}
                  onCloseAiming={() => setAimingMapOpId(null)}
                />
              </div>
            )}

            <div className="we-media-row">
              <div className="we-media-info">
                <strong>一图流与参考图策略（零流量浪费）</strong>
                <p className="d-muted">
                  默认无需上传图片：玩家查看时自动按本阵容数据本地直出高清一图流；如有额外手绘标注图，可上传 1 张（自动压至 300 KB 以内）。
                </p>
                <div className="d-inline">
                  <button type="button" className="d-button d-small d-primary" disabled={infographicBusy} onClick={() => void handleRenderInfographic()}>
                    <Sparkles size={13} />生成并预览 PRTS 一图流
                  </button>
                  <button type="button" className="d-button d-small" onClick={() => fileInputRef.current?.click()}>
                    <ImageIcon size={13} />上传自定义图（选填）
                  </button>
                  {resolvedRefImage && (
                    <button
                      type="button"
                      className="d-text-button"
                      onClick={() => applyEdit(prev => ({ ...prev, summary: { ...prev.summary, referenceImageUrl: '', referenceImageSource: undefined } }))}
                    >
                      清除自定义图
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void handleUploadCustomImage(file);
                    }}
                  />
                </div>
              </div>
              {resolvedRefImage && (
                <button
                  type="button"
                  className="we-media-thumb"
                  onClick={() => onOpenImage(resolvedRefImage, lineup.title || '自定义攻略图')}
                >
                  <img
                    src={resolvedRefImage}
                    alt="自定义参考图"
                    onError={e => { advanceMediaElementFallback(e.currentTarget, lineup.summary.referenceImageUrl || resolvedRefImage); }}
                  />
                </button>
              )}
            </div>
          </section>
        </div>

        {/* RIGHT STICKY RESOURCE DOCK (Team Builder Style!) */}
        <aside
          ref={dockRef}
          className={`we-dock d-panel${highlightTarget === 'units' && dockTab === 'operators' ? ' is-highlight-pulse' : ''}`}
          aria-label="右侧资源与实时预览面板"
        >
          <div className="we-dock-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={dockTab === 'operators'}
              title={`干员库 (${activeCatalogOpCount})`}
              onClick={() => setDockTab('operators')}
            >
              <Users size={14} />
              <span>干员库 ({activeCatalogOpCount})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dockTab === 'equips'}
              title={`装备库 (${catalog.equips.length})`}
              onClick={() => setDockTab('equips')}
            >
              <Swords size={14} />
              <span>装备库 ({catalog.equips.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={dockTab === 'preview'}
              title="卡片预览"
              onClick={() => setDockTab('preview')}
            >
              <Eye size={14} />
              <span>卡片预览</span>
            </button>
          </div>

          {/* DOCK TAB 1: OPERATORS PALETTE */}
          {dockTab === 'operators' && (
            <div className="we-dock-body">
              <div className="we-dock-target-bar">
                <button
                  type="button"
                  aria-pressed={opPickerTarget === 'stage'}
                  title={`上阵：${activeStage?.name ?? '当前阶段'} (${activeStage?.units.length ?? 0})`}
                  onClick={() => setOpPickerTarget('stage')}
                >
                  上阵：{activeStage?.name ?? '当前阶段'} ({activeStage?.units.length ?? 0})
                </button>
                <button
                  type="button"
                  aria-pressed={opPickerTarget === 'prep'}
                  title={`整备区留牌 (${lineup.prepZone.length})`}
                  onClick={() => setOpPickerTarget('prep')}
                >
                  整备区留牌 ({lineup.prepZone.length})
                </button>
              </div>

              <div className="we-dock-filters">
                <div className="we-seg-group is-full we-dock-tier-bar">
                  {(['全部', ...romanTiers, '外援'] as const).map((label, i) => {
                    const val: number | 'assist' | undefined = i === 0 ? undefined : label === '外援' ? 'assist' : i;
                    return (
                      <button key={label} type="button" aria-pressed={opTierFilter === val} onClick={() => setOpTierFilter(val)}>
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="we-dock-cov-tabs" role="tablist" aria-label="盟约分类切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={opCovGroup === 'core'}
                    className={`we-dock-cov-tab${opCovGroup === 'core' ? ' is-active' : ''}${opCoreCov ? ' has-pick' : ''}`}
                    onClick={() => setOpCovGroup('core')}
                  >
                    <span>核心盟约 ({ALL_CORE_COVENANT_NAMES.length})</span>
                    {opCoreCov && <em className="we-cov-tab-badge">· {opCoreCov}</em>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={opCovGroup === 'sub'}
                    className={`we-dock-cov-tab${opCovGroup === 'sub' ? ' is-active' : ''}${opSubCov ? ' has-pick' : ''}`}
                    onClick={() => setOpCovGroup('sub')}
                  >
                    <span>附属盟约 ({ALL_SUB_COVENANT_NAMES.length})</span>
                    {opSubCov && <em className="we-cov-tab-badge">· {opSubCov}</em>}
                  </button>
                  {(opCoreCov || opSubCov) && (
                    <button
                      type="button"
                      className="we-dock-cov-clear"
                      onClick={() => {
                        setOpCoreCov('');
                        setOpSubCov('');
                      }}
                    >
                      清空
                    </button>
                  )}
                </div>

                <div className="we-dock-covs">
                  {opCovGroup === 'core' ? (
                    <>
                      <button
                        type="button"
                        className={`we-dock-cov-btn${opCoreCov === '' ? ' is-active' : ''}`}
                        onClick={() => setOpCoreCov('')}
                      >
                        全部
                      </button>
                      {ALL_CORE_COVENANT_NAMES.map(cov => (
                        <button
                          key={cov}
                          type="button"
                          className={`we-dock-cov-btn${opCoreCov === cov ? ' is-active' : ''}`}
                          title={cov}
                          onClick={() => setOpCoreCov(prev => (prev === cov ? '' : cov))}
                        >
                          <CovenantEmblemSvg name={cov} size={13} />
                          <span>{cov}</span>
                        </button>
                      ))}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`we-dock-cov-btn${opSubCov === '' ? ' is-active' : ''}`}
                        onClick={() => setOpSubCov('')}
                      >
                        全部
                      </button>
                      {ALL_SUB_COVENANT_NAMES.map(cov => (
                        <button
                          key={cov}
                          type="button"
                          className={`we-dock-cov-btn${opSubCov === cov ? ' is-active' : ''}`}
                          title={cov}
                          onClick={() => setOpSubCov(prev => (prev === cov ? '' : cov))}
                        >
                          <CovenantEmblemSvg name={cov} size={13} />
                          <span>{cov}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>

                <label className="wp-search-box">
                  <Search size={13} />
                  <input
                    ref={opSearchInputRef}
                    type="search"
                    value={opQuery}
                    onChange={e => setOpQuery(e.target.value)}
                    placeholder="搜干员名 / 拼音 / 盟约…"
                  />
                  {opQuery && (
                    <button type="button" className="d-text-button" onClick={() => setOpQuery('')}>
                      <X size={12} />
                    </button>
                  )}
                </label>
              </div>

              {dockOperatorsGrid}
            </div>
          )}

          {/* DOCK TAB 2: EQUIPS PALETTE */}
          {dockTab === 'equips' && (
            <div className="we-dock-body">
              {!activeStage?.units.length ? (
                <div className="we-dock-empty">
                  <Package size={24} />
                  <p>请先在「干员库」至少上阵 1 名干员到当前阶段，再为 TA 一键穿戴装备。</p>
                  <button type="button" className="d-button d-small d-primary" onClick={() => setDockTab('operators')}>
                    前往干员库添加
                  </button>
                </div>
              ) : (
                <>
                  <div className={`we-equip-target-banner${equipBannerPulse ? ' is-pulse' : ''}`}>
                    <strong>正在为「{resolvedEquipTarget?.opId}」配装</strong>
                    <span>单击下方装备即时穿戴/卸下（已装 {resolvedEquipTarget?.equips.length ?? 0} 件）</span>
                  </div>

                  <div className="we-dock-target-ops">
                    <small>点击切换当前要配装的干员：</small>
                    <div className="we-dock-target-row">
                      {activeStage.units.map(u => {
                        const isTarget = resolvedEquipTarget?.opId === u.opId;
                        return (
                          <button
                            key={u.opId}
                            type="button"
                            className={`we-dock-target-op${isTarget ? ' is-active' : ''}`}
                            onClick={() => setEquipTargetOpId(u.opId)}
                          >
                            <OperatorAvatar name={u.opId} size="sm" showName={false} showTier={false} />
                            <span>{u.opId}</span>
                            {u.equips.length > 0 && <em>{u.equips.length}</em>}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="we-dock-filters">
                    <div className="we-seg-group is-full">
                      {(['全部', '转职装备', '核心装备'] as const).map(c => (
                        <button key={c} type="button" aria-pressed={equipCat === c} onClick={() => setEquipCat(c)}>
                          {c}
                        </button>
                      ))}
                    </div>
                    <label className="wp-search-box">
                      <Search size={13} />
                      <input
                        type="search"
                        value={equipQuery}
                        onChange={e => setEquipQuery(e.target.value)}
                        placeholder="搜装备名 / 转职盟约…"
                      />
                    </label>
                  </div>

                  <div className="we-dock-grid is-single">
                    {filteredEquips.map(eq => {
                      const mounted = resolvedEquipTarget?.equips.includes(eq.name) ?? false;
                      return (
                        <DockEquipCard
                          key={eq.name}
                          eq={eq}
                          mounted={mounted}
                          onToggle={handleToggleDockEquip}
                        />
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* DOCK TAB 3: LIVE CARD PREVIEW & ALLIANCES */}
          {dockTab === 'preview' && (
            <div className="we-dock-body is-scroll">
              <div className="we-dock-preview-note">
                广场发布后对全站玩家展示的卡片效果（实时同步）：
              </div>
              <WebCompCard
                evaluation={previewEvaluation}
                banState={{ bannedCovenants: [], bannedOperators: [] }}
                catalog={catalog}
                isFavorite={false}
                onToggleFavorite={() => {}}
                onSelect={() => {}}
                isLineupPreview
              />

              <section className="we-summary-card d-panel" style={{ marginTop: 10 }}>
                <div className="we-summary-head">
                  <strong>当前阶段盟约统计</strong>
                  <small>点击切换刚需</small>
                </div>
                <div className="we-cov-list">
                  {stageAlliances.length === 0 ? (
                    <span className="d-muted" style={{ fontSize: 12 }}>添加干员后自动计算激活盟约</span>
                  ) : stageAlliances.map(al => (
                    <button
                      key={al.name}
                      type="button"
                      className={`we-cov-pill${al.required ? ' is-req' : ''}`}
                      onClick={() => handleToggleAllianceRequired(al.name, al.required)}
                    >
                      <CovenantEmblemSvg name={al.name} size={13} />
                      <span>{al.count} {al.name}</span>
                      {al.required && <em>刚需</em>}
                    </button>
                  ))}
                </div>

                {readinessIssues.length > 0 ? (
                  <div className="we-readiness is-warn">
                    <strong>发布前还需补充 ({readinessIssues.length})：</strong>
                    <div className="we-readiness-links">
                      {readinessIssues.map((iss, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="we-readiness-chip"
                          onClick={() => handleJumpToIssue(iss)}
                        >
                          <span>{iss.message}</span>
                          <span aria-hidden="true">↗</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="we-readiness is-ok">
                    <Check size={14} />
                    <span>校验通过！可随时保存本地或发布到全站广场</span>
                  </div>
                )}

                {lineup.cloudCompId && (
                  <div className="we-cloud-box">
                    <div className="we-cloud-badge">已发布至广场</div>
                    <div className="we-cloud-links">
                      <button type="button" className="d-text-button" onClick={() => onGoToComp(lineup.cloudCompId!)}>
                        查看线上页 →
                      </button>
                      <button type="button" className="d-text-button we-danger-link" disabled={plazaBusy} onClick={() => void handleUnpublish()}>
                        <CloudOff size={11} />撤回发布
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </aside>
      </div>

      {/* Strategist Picker Modal */}
      {modal === 'strategies' && (
        <DesktopDialog title="选择推荐策略家" onClose={() => setModal(null)}>
          <div className="we-picker-modal">
            <label className="wp-search-box">
              <Search size={13} />
              <input
                type="search"
                autoFocus
                value={stratQuery}
                onChange={e => setStratQuery(e.target.value)}
                placeholder="搜策略家名或效果…"
              />
            </label>
            <div className="we-picker-grid">
              {reference.strategies
                .filter(s => !stratQuery.trim() || s.name.includes(stratQuery.trim()) || s.title.includes(stratQuery.trim()) || s.effect.includes(stratQuery.trim()))
                .map(s => (
                  <button
                    key={s.name}
                    type="button"
                    className={`we-pick-op${lineup.strategist.includes(s.name) ? ' is-selected' : ''}`}
                    onClick={() => {
                      applyEdit(prev => ({ ...prev, strategist: s.name }));
                      setModal(null);
                    }}
                  >
                    <img src={s.image} alt={s.name} className="we-strat-img" />
                    <div className="we-pick-op-info">
                      <strong>{s.name}</strong>
                      <span>{s.title}</span>
                    </div>
                  </button>
                ))}
            </div>
          </div>
        </DesktopDialog>
      )}

      {/* Template Modal: Default Official Template + Sequence I Online Comps Only */}
      {modal === 'templates' && (
        <DesktopDialog title="套用官方默认模板与序列 I 阵容" onClose={() => setModal(null)}>
          <div className="we-picker-modal">
            <label className="wp-search-box">
              <Search size={13} />
              <input
                type="search"
                autoFocus
                value={templateQuery}
                onChange={e => setTemplateQuery(e.target.value)}
                placeholder="搜默认模板、序列 I 社区阵容名 / 策略家 / 盟约…"
              />
            </label>
            <div className="we-list-modal">
              {defaultTemplateComp && (() => {
                const q = templateQuery.trim().toLowerCase();
                const matchesDefault = !q
                  || DEFAULT_WORKSHOP_TEMPLATE_TITLE.toLowerCase().includes(q)
                  || defaultTemplateComp.title.toLowerCase().includes(q)
                  || defaultTemplateComp.strategist.toLowerCase().includes(q)
                  || defaultTemplateComp.covenants.some(cv => cv.toLowerCase().includes(q));
                if (!matchesDefault) return null;
                return (
                  <button
                    type="button"
                    className="we-list-row is-default-template"
                    onClick={() => {
                      const cloned = metaCompGuideToWorkshopLineup(defaultTemplateComp, catalog, {
                        targetSeasonId: CURRENT_SEASON_ID,
                        titleOverride: DEFAULT_WORKSHOP_TEMPLATE_TITLE,
                      });
                      delete cloned.cloudCompId;
                      const next = recomputeDerivedRounds(cloned);
                      setLineup(next);
                      setActiveStageId(pickInitialStageId(next));
                      setModal(null);
                      notify(`已套用「${DEFAULT_WORKSHOP_TEMPLATE_TITLE}」（序列 I）`);
                    }}
                  >
                    <div className="we-template-meta">
                      <div className="we-template-head">
                        <span className="wc-seq is-seq1">官方模板</span>
                        <span className={`wc-diff ${defaultTemplateComp.difficulty === '新手轮椅' ? 'is-easy' : defaultTemplateComp.difficulty === '高难上限' ? 'is-hard' : 'is-mid'}`}>
                          {defaultTemplateComp.difficulty}
                        </span>
                        <strong>{DEFAULT_WORKSHOP_TEMPLATE_TITLE}</strong>
                      </div>
                      <small>官方排版与阶段节奏示范 · 套用后默认归属序列 I</small>
                    </div>
                    <span className="we-list-go">套用默认模板 →</span>
                  </button>
                );
              })()}

              {(() => {
                const q = templateQuery.trim().toLowerCase();
                const filteredSeq1 = seq1Templates.filter(c =>
                  !q
                  || c.title.toLowerCase().includes(q)
                  || c.strategist.toLowerCase().includes(q)
                  || c.covenants.some(cv => cv.toLowerCase().includes(q)),
                );
                if (seq1Templates.length === 0) {
                  return (
                    <p className="d-muted" style={{ margin: '6px 0', fontSize: 12.5 }}>
                      当前序列 I 暂无社区公开阵容，可直接套用上方「{DEFAULT_WORKSHOP_TEMPLATE_TITLE}」或新建空白创作。
                    </p>
                  );
                }
                if (filteredSeq1.length === 0) {
                  return (
                    <p className="d-muted" style={{ margin: '6px 0', fontSize: 12.5 }}>
                      暂无匹配的序列 I 社区阵容。
                    </p>
                  );
                }
                return filteredSeq1.map(comp => (
                  <button
                    key={comp.id}
                    type="button"
                    className="we-list-row"
                    onClick={() => {
                      const cloned = metaCompGuideToWorkshopLineup(comp, catalog, {
                        targetSeasonId: CURRENT_SEASON_ID,
                      });
                      cloned.title = `${comp.title} · 改`;
                      delete cloned.cloudCompId;
                      const next = recomputeDerivedRounds(cloned);
                      setLineup(next);
                      setActiveStageId(pickInitialStageId(next));
                      setModal(null);
                      notify(`已套用序列 I 阵容「${comp.title}」`);
                    }}
                  >
                    <div className="we-template-meta">
                      <div className="we-template-head">
                        <span className="wc-seq is-seq1">序列 I</span>
                        <span className={`wc-diff ${comp.difficulty === '新手轮椅' ? 'is-easy' : comp.difficulty === '高难上限' ? 'is-hard' : 'is-mid'}`}>
                          {comp.difficulty}
                        </span>
                        <strong>{comp.title}</strong>
                      </div>
                      <small>{comp.strategist || '任意策略家'} · {comp.covenants.slice(0, 3).join(' / ')}</small>
                    </div>
                    <span className="we-list-go">套用编辑 →</span>
                  </button>
                ));
              })()}
            </div>
          </div>
        </DesktopDialog>
      )}

      {/* Saved Local Library Modal */}
      {modal === 'saved' && (
        <DesktopDialog title={`本地已保存阵容 (${savedLineups.length})`} onClose={() => setModal(null)}>
          <div className="we-picker-modal">
            <div className="we-list-modal">
              {savedLineups.length === 0 ? (
                <p className="d-muted">本地暂无已保存阵容，编辑完成后点击「保存本地」或「发布到广场」即可入库。</p>
              ) : savedLineups.map(item => (
                <div key={item.id} className="we-list-row">
                  <button
                    type="button"
                    className="we-list-row-main"
                    onClick={() => {
                      const next = recomputeDerivedRounds(item);
                      setLineup(next);
                      setActiveStageId(pickInitialStageId(next));
                      setModal(null);
                    }}
                  >
                    <strong>{item.title || '未命名阵容'}</strong>
                    <small>{item.category} · {item.cloudCompId ? '已发布广场' : '仅本地'}</small>
                  </button>
                  <button
                    type="button"
                    className="d-icon"
                    title="删除本地记录"
                    onClick={() => {
                      deleteSavedWorkshopLineup(item.id);
                      onSavedLineupsChange(loadSavedWorkshopLineups());
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </DesktopDialog>
      )}

      {/* Import Share Code Modal */}
      {modal === 'import' && (
        <DesktopDialog title="导入分享码 / 阵容数据" onClose={() => setModal(null)}>
          <textarea
            className="we-textarea"
            rows={5}
            value={importText}
            onChange={e => { setImportText(e.target.value); setImportError(''); }}
            placeholder="粘贴 PRTS# 短分享码、离线分享码或导出数据"
          />
          {importError && <p role="alert" style={{ color: '#ff9690', margin: '6px 0 0' }}>{importError}</p>}
          <div className="d-inline" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
            <button type="button" className="d-button" onClick={() => setModal(null)}>取消</button>
            <button type="button" className="d-button d-primary" onClick={() => void handleImportSubmit()}>载入编辑</button>
          </div>
        </DesktopDialog>
      )}

      {/* Read-only Copy Share Code Fallback Modal */}
      {modal === 'share-export' && shareExportData && (
        <DesktopDialog title="复制分享码" onClose={closeShareExportModal}>
          <p className="d-muted" style={{ margin: '0 0 8px' }}>
            {shareExportData.mode === 'short'
              ? `当前环境限制自动写入剪贴板，已生成 13 字短分享码（${shareExportData.code}）。请直接按 Ctrl+C（Mac 按 ⌘+C）或长按下方内容复制：`
              : '当前环境限制自动写入剪贴板，已生成 PRTS1 离线分享码。请直接按 Ctrl+C（Mac 按 ⌘+C）或长按下方内容复制：'}
          </p>
          <textarea
            ref={shareExportTextareaRef}
            className="w-textarea wp-share-textarea wp-share-textarea-readonly"
            rows={6}
            readOnly
            autoFocus
            aria-label="导出的阵容分享码"
            value={shareExportData.message}
            onFocus={e => e.currentTarget.select()}
            onClick={e => e.currentTarget.select()}
          />
          {shareExportHint && (
            <p role="status" className="wp-share-export-hint">
              {shareExportHint}
            </p>
          )}
          <div className="d-inline" style={{ marginTop: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button type="button" className="d-button d-primary" onClick={handleSelectAllShareExport}>
              一键全选
            </button>
            <button type="button" className="d-button" onClick={closeShareExportModal}>
              关闭
            </button>
          </div>
        </DesktopDialog>
      )}

      {/* Validation Errors Modal */}
      {modal === 'errors' && (
        <DesktopDialog title="发布 / 保存前请先补齐以下必填项" onClose={() => setModal(null)}>
          <p className="d-muted" style={{ margin: '0 0 10px', fontSize: 12.5 }}>
            其余策略家、阶段说明、逐回合与站位均为选填，点击右侧按钮可直接定位到对应位置：
          </p>
          <ul className="we-error-list">
            {validationIssues.map((iss, i) => (
              <li key={`${iss.field}-${i}`} className="we-error-row">
                <span>{iss.message}</span>
                <button
                  type="button"
                  className="d-button d-small d-primary"
                  onClick={() => handleJumpToIssue(iss)}
                >
                  去填写 →
                </button>
              </li>
            ))}
          </ul>
          <div className="d-inline" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
            <button type="button" className="d-button" onClick={() => setModal(null)}>关闭</button>
            {validationIssues[0] && (
              <button
                type="button"
                className="d-button d-primary"
                onClick={() => handleJumpToIssue(validationIssues[0])}
              >
                定位第一项 →
              </button>
            )}
          </div>
        </DesktopDialog>
      )}

      {/* Floating Flying Unit Ghosts & 2.5D Drag Ghost (portaled to body so page transforms never offset fixed coords) */}
      {typeof document !== 'undefined' && (flyingCopies.length > 0 || (mapExpanded && dragGhostInfo)) && createPortal(
        <>
          {flyingCopies.map(fly => (
            <div
              key={fly.id}
              className="we-fly-copy"
              aria-hidden="true"
              style={{
                left: fly.startX,
                top: fly.startY,
                '--fly-dx': `${fly.dx}px`,
                '--fly-dy': `${fly.dy}px`,
              } as React.CSSProperties}
            >
              <div className="we-fly-copy-avatar">
                {fly.avatar ? <img src={fly.avatar} alt="" draggable={false} /> : <span>{fly.opId.slice(0, 2)}</span>}
                {fly.tierRoman && <small>{fly.tierRoman}</small>}
              </div>
              <div className="we-fly-copy-meta">
                <strong>{fly.opId}</strong>
                <span>→ {fly.targetLabel}</span>
              </div>
            </div>
          ))}

          {mapExpanded && dragGhostInfo && (
            <div
              className={`w-drag-ghost${dragGhostInfo.badge ? ` is-${dragGhostInfo.badge.tone}` : ''}`}
              style={{ left: dragGhostInfo.clientX, top: dragGhostInfo.clientY }}
              aria-hidden="true"
            >
              <div className="w-drag-ghost-token">
                {dragGhostInfo.avatar ? (
                  <img src={dragGhostInfo.avatar} alt="" draggable={false} />
                ) : (
                  <span>{dragGhostInfo.opId.slice(0, 2)}</span>
                )}
                {dragGhostInfo.tierRoman && <small className="w-drag-ghost-tier">{dragGhostInfo.tierRoman}</small>}
              </div>
              <div className="w-drag-ghost-meta">
                <strong>{dragGhostInfo.opId}</strong>
                {dragGhostInfo.badge && (
                  <span className={`w-drag-ghost-tag is-${dragGhostInfo.badge.tone}`}>
                    {dragGhostInfo.badge.text}
                  </span>
                )}
              </div>
            </div>
          )}
        </>,
        document.body,
      )}

      {/* Infographic Preview Modal */}
      {modal === 'infographic' && infographicResult && (
        <DesktopDialog title="PRTS 高清一图流预览" onClose={() => setModal(null)}>
          <div className="we-info-modal">
            <img src={infographicResult.previewDataUrl} alt="一图流预览" />
            <div className="d-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="d-button d-primary"
                onClick={() => downloadPngBlob(infographicResult.pngBlob, buildInfographicFilename(lineup.title))}
              >
                <Download size={13} />下载高清一图流
              </button>
            </div>
          </div>
        </DesktopDialog>
      )}
    </div>
  );
});
