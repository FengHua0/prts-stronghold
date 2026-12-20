import { clonePlainData } from '../shared/clonePlainData';
// 青逝痕 Tenkinoko 制作
import React, { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  CloudOff,
  CloudUpload,
  Copy,
  Download,
  Eye,
  FilePlus2,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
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
import { META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { getPrimaryOperatorAvatar } from '../data/prtsAvatars';
import { evaluateCompUnderBans, matchCovenantsByQuery, matchesCovenantQuery, type BanPickState } from '../utils/tacticalLogic';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { PlanACovenantPills, PlanAPortrait } from '../components/PlanACardParts';
import { summarizeBlockedReasons } from '../components/guidePresentation';
import { DesktopDialog } from './DesktopDialog';
import { EquipIcon } from './EquipIcon';
import { useDragScroll, useNestedDragScroll, type NestedDragScrollRule } from './useDragScroll';
import { TacticalBoard25D } from './TacticalBoard25D';
import {
  MAP_COL_LABELS,
  formatOrderCircle,
  getConfiguredWorkshopMaps,
} from './WorkshopMapPreview';
import {
  buildInfographicFilename,
  compressImageFileForStorage,
  copyPngBlobToClipboard,
  downloadPngBlob,
  exportDataUrlAsPngBlob,
  extractPrepWarning,
  renderLineupInfographic,
  type InfographicPaceMode,
  type InfographicRenderOptions,
  type RenderedInfographicResult,
} from './lineupInfographic';
import {
  addMapFormation,
  addUnitToStage,
  addWorkshopStage,
  computeLineupAlliances,
  copyFormationToMap,
  copyUnitToNextStage,
  createAegirSwapFormation,
  createDefaultWorkshopLineup,
  DEFAULT_WORKSHOP_TEMPLATE_ID,
  DEFAULT_WORKSHOP_TEMPLATE_TITLE,
  filterCatalogOperators,
  formatUnitEliteLabel,
  formatUnitModuleLabel,
  getDeployablePool,
  hasAegirUnits,
  isTileDeployable,
  metaCompGuideToWorkshopLineup,
  placeUnitOnMap,
  recomputeDerivedRounds,
  removeMapFormation,
  removeStageUnit,
  removeUnitFromMap,
  removeWorkshopStage,
  resetWorkshopRoundToDerived,
  resolveEffectiveBanPolicy,
  setUnitDirectionOnMap,
  toggleAllianceRequired,
  toggleEquipOnUnit,
  togglePrepZoneUnit,
  updateMapFormationMeta,
  updateStageMeta,
  updateStageUnit,
  updateWorkshopRound,
  validateWorkshopLineup,
  workshopLineupToMetaCompGuide,
  type WorkshopDifficulty,
  type WorkshopDirection,
  type WorkshopLineup,
  type WorkshopStage,
  type WorkshopUnit,
  type WorkshopUnitElite,
  type WorkshopUnitModule,
  type WorkshopValidationIssue,
} from './lineupWorkshopModel';
import {
  deleteSavedWorkshopLineup,
  exportWorkshopLineupJsonAsync,
  findDuplicateSavedWorkshopLineup,
  loadSavedWorkshopLineups,
  loadWorkshopDraft,
  parseImportedWorkshopLineupJson,
  saveWorkshopDraft,
  upsertSavedWorkshopLineup,
} from './lineupWorkshopStorage';
import {
  resolveLineupImageUrl,
  storeLineupImage,
  useResolvedLineupImage,
} from './lineupImageStore';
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
import { advanceMediaElementFallback, isOfficialMediaUrl } from '../shared/prtsEndpoints';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';

function ResolvedZoomImg({ url, alt }: { url: string; alt: string }) {
  const resolved = useResolvedLineupImage(url);
  if (!resolved) return <div className="d-muted" style={{ padding: 24 }}>正在加载图片…</div>;
  return (
    <img
      src={resolved}
      alt={alt}
      onError={e => { advanceMediaElementFallback(e.currentTarget, url); }}
    />
  );
}

const LazyDesktopCompGuide = lazy(() =>
  import('./DesktopCompGuide').then(m => ({ default: m.DesktopCompGuide })),
);

const CATEGORIES: readonly WorkshopDifficulty[] = ['新手轮椅', '进阶公式', '高难上限'];
const SHOP_LEVELS = [1, 2, 3, 4, 5, 6] as const;

type OperatorTierFilter = number | 'assist' | undefined;
function OperatorTierButtons({ label, value, onChange }: {
  label: string; value: OperatorTierFilter; onChange: (value: OperatorTierFilter) => void;
}) {
  return (
    <div className="w-seg-group" aria-label={label}>
      {['全部', ...romanTiers, '外援'].map((text, i) => {
        const option = i === 0 ? undefined : text === '外援' ? 'assist' : i;
        return (
          <button key={text} type="button" className="w-seg-btn" aria-pressed={value === option}
            onClick={() => onChange(value === option ? undefined : option)}>
            {text}
          </button>
        );
      })}
    </div>
  );
}

const GUIDE_PREVIEW_SCROLL_RULES: readonly NestedDragScrollRule[] = [
  {
    selector: '.d-phase-body, .d-guide-tab-content, .d-guide-right, .d-dialog-content, .d-route-brief',
    options: { direction: 'vertical' },
  },
];

export const WORKSHOP_OP_MIME = 'application/x-prts-workshop-op';
export const WORKSHOP_EQUIP_MIME = 'application/x-prts-workshop-equip';

export type WorkshopDragPayload =
  | { kind: 'operator'; name: string }
  | { kind: 'equip'; name: string };

export type DrawerTab = 'operators' | 'equips';
export type DialogKind =
  | null
  | 'savedLibrary'
  | 'officialTemplates'
  | 'importJson'
  | 'copyShare'
  | 'previewCard'
  | 'previewGuide'
  | 'validationErrors'
  | 'saveSuccess'
  | 'infographic'
  | 'operatorPicker'
  | 'equipPicker';

export interface LineupWorkshopViewProps {
  visible?: boolean;
  savedLineups?: WorkshopLineup[];
  onSavedLineupsChange?: (lineups: WorkshopLineup[]) => void;
  onGoToGuide?: (compId: string) => void;
  onOpenImage?: (url: string, title: string) => void;
  editRequest?: { lineupId?: string; lineup?: WorkshopLineup; useDefaultTemplate?: boolean; nonce: number } | null;
  plazaComps?: readonly MetaCompGuide[];
  plazaSession?: PlazaSession | null;
  onRequireAuth?: (hint?: string) => void;
  onPlazaCompPublished?: (item: PlazaCompRecord) => void;
  onPlazaCompDeleted?: (compId: string) => void;
  defaultStageEditorOpen?: boolean;
  defaultLineup?: WorkshopLineup;
  defaultDrawerTab?: DrawerTab;
  defaultSelectedUnitOpId?: string | null;
  defaultDialog?: DialogKind;
  defaultAddTarget?: 'stage' | 'prep';
  defaultSubView?: SubView;
  defaultOpTierFilter?: OperatorTierFilter;
}

type SubView = 'stages' | 'maps';
type SideTab = 'rounds' | 'summary';
type DropZoneState =
  | { kind: 'stageGrid' }
  | { kind: 'prep' }
  | { kind: 'unitCard'; opId: string }
  | { kind: 'unitEditorEquips' }
  | null;

export function extractWorkshopDragPayload(
  dataTransfer: Pick<DataTransfer, 'getData' | 'types'> | null | undefined,
  fallback: WorkshopDragPayload | null,
  catalog?: SeasonCatalog,
): WorkshopDragPayload | null {
  const opName = dataTransfer?.getData(WORKSHOP_OP_MIME)?.trim();
  if (opName) return { kind: 'operator', name: opName };
  const equipName = dataTransfer?.getData(WORKSHOP_EQUIP_MIME)?.trim();
  if (equipName) return { kind: 'equip', name: equipName };
  if (fallback) return fallback;
  const plain = dataTransfer?.getData('text/plain')?.trim();
  if (plain && catalog) {
    if (catalog.operatorByName.has(plain)) return { kind: 'operator', name: plain };
    if (catalog.equips.some(e => e.name === plain)) return { kind: 'equip', name: plain };
  }
  return null;
}

function getActiveDragKind(
  dataTransfer: Pick<DataTransfer, 'types'> | null | undefined,
  draggingPayload: WorkshopDragPayload | null,
): WorkshopDragPayload['kind'] | null {
  if (draggingPayload) return draggingPayload.kind;
  const types = dataTransfer?.types ? Array.from(dataTransfer.types) : [];
  if (types.includes(WORKSHOP_OP_MIME)) return 'operator';
  if (types.includes(WORKSHOP_EQUIP_MIME)) return 'equip';
  return null;
}

interface ToastState {
  id: number;
  message: string;
  tone: 'info' | 'warn' | 'error';
}

interface ContextMenuState {
  opId: string;
  x: number;
  y: number;
}

function formatHHMM(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function toCompId(lineupId: string): string {
  return lineupId.startsWith('workshop-') ? lineupId : `workshop-${lineupId}`;
}

function normalizeLineupAlliancesForGuide(
  lineup: WorkshopLineup,
  activeStageId: string,
  catalog: SeasonCatalog,
): WorkshopLineup {
  const targetStage =
    [...lineup.stages].reverse().find(s => s.units.length > 0)
    ?? lineup.stages.find(s => s.id === activeStageId)
    ?? lineup.stages[0];
  if (!targetStage) return lineup;
  return { ...lineup, alliances: computeLineupAlliances(lineup, targetStage.id, catalog) };
}

function downloadJsonFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

const WORKSHOP_DERIVED_PREFIX_RE = /^\s*(?:【推导】|\[推导\]|（推导）|\(推导\))\s*/;
const WORKSHOP_STAGE_LINE_DERIVED_RE = /(?:^|\n)\s*(?:【推导】|\[推导\]|（推导）|\(推导\))\s*/g;

function sanitizeWorkshopDerivedRounds(input: WorkshopLineup): WorkshopLineup {
  const cloned = clonePlainData(input);
  const stages = cloned.stages.map(stage => ({
    ...stage,
    stageNote: stage.stageNote.replace(WORKSHOP_STAGE_LINE_DERIVED_RE, m => (m.startsWith('\n') ? '\n' : '')),
  }));
  const derivedFallback = recomputeDerivedRounds({ ...cloned, stages });
  const rounds = derivedFallback.rounds.map(r => {
    const orig = cloned.rounds.find(item => item.round === r.round);
    if (orig && WORKSHOP_DERIVED_PREFIX_RE.test(orig.instruction)) {
      const stripped = orig.instruction.replace(WORKSHOP_DERIVED_PREFIX_RE, '').trim();
      return {
        ...r,
        level: orig.level || r.level,
        instruction: stripped || r.instruction,
        isManual: false,
      };
    }
    return r;
  });
  return { ...derivedFallback, rounds };
}

function copyTextFallback(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

function stripStraightQuotes(raw: string): string {
  return raw.replace(/\\?["']+/g, '').trim();
}

function stripCardOpQuotes(raw: string): string {
  return raw.replace(/["“”'‘’]+/g, '').trim();
}

const WorkshopPoolOperatorCard = React.memo(function WorkshopPoolOperatorCard({
  op,
  coreCovenants,
  isInTarget,
  isDragging,
  onPick,
  onDragStartOp,
  onDragEnd,
}: {
  op: SeasonOperatorEntry;
  coreCovenants: readonly string[];
  isInTarget: boolean;
  isDragging: boolean;
  onPick: (op: SeasonOperatorEntry) => void;
  onDragStartOp: (name: string, e: React.DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
}) {
  return (
    <button
      type="button"
      role="listitem"
      data-tier={op.tier}
      draggable={true}
      className={`w-pool-card is-operator${isInTarget ? ' is-in-stage' : ''}${isDragging ? ' is-dragging' : ''}`}
      onDragStart={e => onDragStartOp(op.name, e)}
      onDragEnd={onDragEnd}
      onClick={() => onPick(op)}
      title={`${op.name}（${op.tierRoman} · ${op.covenants.join('/')}）· 点击加入，或拖拽至上方舞台 / 整备区`}
    >
      <PlanAPortrait
        name={op.name}
        wrapperClassName="w-pool-portrait"
        imgClassName="w-pool-portrait-img"
        fallbackClassName="w-pool-portrait-fallback"
      />
      <span className="w-pool-scrim" aria-hidden="true" />
      {op.isAssist && <span className="w-assist-badge">外援</span>}
      <div className="w-pool-card-meta">
        <div className="w-pool-card-name">
          <span className="w-tier-tag" data-tier={op.tier}>{op.tierRoman}</span>
          <span className="w-pool-op-name">{stripCardOpQuotes(op.name)}</span>
        </div>
        <PlanACovenantPills
          covenants={op.covenants}
          coreCovenants={coreCovenants}
          containerClassName="w-cov-pills"
          pillClassName="w-cov-pill"
        />
      </div>
    </button>
  );
});

const WorkshopPoolEquipCard = React.memo(function WorkshopPoolEquipCard({
  eq,
  equipped,
  isDragging,
  onToggle,
  onDragStartEquip,
  onDragEnd,
}: {
  eq: SeasonEquipEntry;
  equipped: boolean;
  isDragging: boolean;
  onToggle: (eq: SeasonEquipEntry) => void;
  onDragStartEquip: (name: string, e: React.DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
}) {
  return (
    <button
      type="button"
      role="listitem"
      draggable={true}
      className={`w-pool-card${equipped ? ' is-equipped' : ''}${isDragging ? ' is-dragging' : ''}`}
      onDragStart={e => onDragStartEquip(eq.name, e)}
      onDragEnd={onDragEnd}
      onClick={() => onToggle(eq)}
      title={`${eq.name}（${eq.tier}阶 · ${eq.price}费）· 可直接拖拽至上方任意干员卡\n普通：${eq.normalDesc}\n精锐：${eq.eliteDesc}${eq.recipeText ? `\n${eq.recipeText}` : ''}`}
    >
      <EquipIcon trapId={eq.trapId} name={eq.name} size={26} />
      <div className="w-pool-card-meta">
        <div className="w-pool-card-name">
          <span>{eq.name}</span>
          {eq.covenant && (
            <span className="w-equip-transfer-tag">{eq.covenant}转</span>
          )}
        </div>
        <span className="w-pool-card-sub">{eq.normalDesc}</span>
      </div>
    </button>
  );
});

export const LineupWorkshopView = React.memo(function LineupWorkshopView({
  visible = true,
  savedLineups: controlledSaved,
  onSavedLineupsChange,
  onGoToGuide,
  onOpenImage,
  editRequest,
  plazaComps = [],
  plazaSession = null,
  onRequireAuth,
  onPlazaCompPublished,
  onPlazaCompDeleted,
  defaultStageEditorOpen = false,
  defaultLineup,
  defaultDrawerTab = 'operators',
  defaultSelectedUnitOpId = null,
  defaultDialog = null,
  defaultAddTarget = 'stage',
  defaultSubView = 'stages',
  defaultOpTierFilter = undefined,
}: LineupWorkshopViewProps) {
  const [catalog, setCatalog] = useState<SeasonCatalog>(() => getActiveSeasonCatalog());
  useEffect(() => subscribeSeasonCatalog(() => setCatalog(getActiveSeasonCatalog())), []);

  const [internalSaved, setInternalSaved] = useState<WorkshopLineup[]>(() => loadSavedWorkshopLineups());
  const savedLineups = controlledSaved ?? internalSaved;
  const syncSavedLibrary = useCallback((next: WorkshopLineup[]) => {
    setInternalSaved(next);
    onSavedLineupsChange?.(next);
  }, [onSavedLineupsChange]);

  const initialState = useMemo(() => {
    if (defaultLineup) {
      return {
        lineup: sanitizeWorkshopDerivedRounds(defaultLineup),
        draftStatus: 'idle' as const,
        draftTime: '',
      };
    }
    const draft = loadWorkshopDraft();
    if (draft) {
      return {
        lineup: sanitizeWorkshopDerivedRounds(draft.lineup),
        draftStatus: 'saved' as const,
        draftTime: formatHHMM(draft.savedAt),
      };
    }
    return {
      lineup: createDefaultWorkshopLineup(getActiveSeasonCatalog()),
      draftStatus: 'idle' as const,
      draftTime: '',
    };
  }, [defaultLineup]);

  const shellRef = useRef<HTMLElement>(null);

  const [lineup, setLineup] = useState<WorkshopLineup>(initialState.lineup);
  const [draftStatus, setDraftStatus] = useState<'idle' | 'dirty' | 'saved' | 'error'>(initialState.draftStatus);
  const [draftTime, setDraftTime] = useState<string>(initialState.draftTime);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);
  const [pendingEditSwitch, setPendingEditSwitch] = useState<{
    nextLineup: WorkshopLineup;
    toastMessage: string;
    targetLabel: string;
  } | null>(null);
  const [opPoolLimit, setOpPoolLimit] = useState(48);
  const [modalOpPoolLimit, setModalOpPoolLimit] = useState(48);

  const [subView, setSubView] = useState<SubView>(defaultSubView);
  const [activeStageId, setActiveStageId] = useState<string>(
    () => initialState.lineup.stages.at(-1)?.id ?? initialState.lineup.stages[0]?.id ?? '',
  );
  const [stageEditorOpen, setStageEditorOpen] = useState(defaultStageEditorOpen);
  const [addTarget, setAddTarget] = useState<'stage' | 'prep'>(defaultAddTarget);
  const [modalAddTarget, setModalAddTarget] = useState<'stage' | 'prep'>(defaultAddTarget);
  const [selectedUnitOpId, setSelectedUnitOpId] = useState<string | null>(defaultSelectedUnitOpId);
  const [flashingOpId, setFlashingOpId] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<SideTab>('rounds');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(defaultDrawerTab);

  // Operator & equip library filters (bottom drawer + centered picker modals)
  const [opTierFilter, setOpTierFilter] = useState<OperatorTierFilter>(defaultOpTierFilter);
  const [opCoreCov, setOpCoreCov] = useState('');
  const [opSubCov, setOpSubCov] = useState('');
  const [opQuery, setOpQuery] = useState('');
  const [equipCategoryFilter, setEquipCategoryFilter] = useState<'全部' | '转职装备' | '核心装备'>('全部');
  const [equipQuery, setEquipQuery] = useState('');

  const [modalOpTierFilter, setModalOpTierFilter] = useState<OperatorTierFilter>(defaultOpTierFilter);
  const [modalOpCoreCov, setModalOpCoreCov] = useState('');
  const [modalOpSubCov, setModalOpSubCov] = useState('');
  const [modalOpQuery, setModalOpQuery] = useState('');
  const [modalEquipCategory, setModalEquipCategory] = useState<'全部' | '转职装备' | '核心装备'>('全部');
  const [modalEquipQuery, setModalEquipQuery] = useState('');

  // Drag & drop state
  const [draggingPayload, setDraggingPayload] = useState<WorkshopDragPayload | null>(null);
  const [dropZone, setDropZone] = useState<DropZoneState>(null);

  // Topbar popovers & dialogs
  const [stratMenuOpen, setStratMenuOpen] = useState(false);
  const [stratQuery, setStratQuery] = useState('');
  const [jsonMenuOpen, setJsonMenuOpen] = useState(false);
  const [templateQuery, setTemplateQuery] = useState('');
  const [templateDiffFilter, setTemplateDiffFilter] = useState<'全部' | WorkshopDifficulty>('全部');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [copyShareText, setCopyShareText] = useState('');
  const [copyShareMode, setCopyShareMode] = useState<'short' | 'offline'>('offline');
  const [dialog, setDialog] = useState<DialogKind>(defaultDialog);
  const [validationIssues, setValidationIssues] = useState<WorkshopValidationIssue[]>([]);
  const [lastSavedId, setLastSavedId] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [plazaBusy, setPlazaBusy] = useState(false);
  const [infographicBusy, setInfographicBusy] = useState(false);
  const [infographicError, setInfographicError] = useState('');
  const [infographicAuto, setInfographicAuto] = useState<RenderedInfographicResult | null>(null);
  const [infographicCustomUrl, setInfographicCustomUrl] = useState<string | null>(null);
  const [infographicAutoBind, setInfographicAutoBind] = useState(true);
  const [copiedInfographic, setCopiedInfographic] = useState(false);
  const [infographicPaceMode, setInfographicPaceMode] = useState<InfographicPaceMode>('compact');
  const [infographicIncludeMap, setInfographicIncludeMap] = useState(true);
  const [infographicMapId, setInfographicMapId] = useState('');
  const [infographicShowWarning, setInfographicShowWarning] = useState(true);
  const [infographicWarningText, setInfographicWarningText] = useState('');
  const [zoomImage, setZoomImage] = useState<{ url: string; title: string } | null>(null);

  // Preview states
  const [simBanState, setSimBanState] = useState<BanPickState>({ bannedCovenants: [], bannedOperators: [] });
  const [previewRound, setPreviewRound] = useState(1);

  // View 2 (Map formations) states
  const [activeMapId, setActiveMapId] = useState<string>(() => catalog.maps[0]?.id ?? '');
  const [activeFormationId, setActiveFormationId] = useState<string>('');
  const [selectedMapOpId, setSelectedMapOpId] = useState<string | null>(null);
  const [aimingMapOpId, setAimingMapOpId] = useState<string | null>(null);
  const [mapDragState, setMapDragState] = useState<{ opId: string; clientX: number; clientY: number } | null>(null);
  const [hoverMapTile, setHoverMapTile] = useState<{ x: number; y: number } | null>(null);
  const [copyTargetMapId, setCopyTargetMapId] = useState<string>(() => catalog.maps[1]?.id ?? '');

  // Context menu, toast, focus/highlight anchors
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [highlightTarget, setHighlightTarget] = useState<'title' | 'stages' | 'units' | 'r1' | null>(null);

  const dirtyRef = useRef(false);
  const latestLineupRef = useRef<WorkshopLineup>(lineup);
  latestLineupRef.current = lineup;
  const lastEditNonceRef = useRef<number | null>(null);
  const stratBoxRef = useRef<HTMLDivElement>(null);
  const jsonMenuRef = useRef<HTMLDivElement>(null);
  const infographicUploadRef = useRef<HTMLInputElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const opSearchInputRef = useRef<HTMLInputElement>(null);
  const modalOpSearchRef = useRef<HTMLInputElement>(null);
  const modalEquipSearchRef = useRef<HTMLInputElement>(null);
  const r1InputRef = useRef<HTMLInputElement>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const copyShareTextareaRef = useRef<HTMLTextAreaElement>(null);
  const dropLeaveTimerRef = useRef<number | null>(null);
  const mapDragSessionRef = useRef<{
    opId: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const mapDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextMapClickRef = useRef(false);

  // Drag-scroll bindings for every scrollable container in workshop & modals
  const stratListDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const canvasDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const opDrawerGridDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical', allowSecondaryButtons: true });
  const equipDrawerGridDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical', allowSecondaryButtons: true });
  const mapsSidebarDragRef = useDragScroll<HTMLElement>({ direction: 'vertical' });
  const mapBoardDragRef = useDragScroll<HTMLDivElement>({ direction: 'both', allowSecondaryButtons: true });
  const mapTrayDragRef = useDragScroll<HTMLDivElement>({ direction: 'horizontal', wheelHorizontal: true, allowSecondaryButtons: true });
  const savedListDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const officialTemplatesListDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const opPickerGridDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const opPickerChipsDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const equipPickerGridDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const equipPickerChipsDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const dialogContentDragRef = useDragScroll<HTMLDivElement>({ direction: 'vertical' });
  const guidePreviewHostRef = useNestedDragScroll<HTMLDivElement>(
    dialog === 'previewGuide',
    GUIDE_PREVIEW_SCROLL_RULES,
  );

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ id: Date.now() + Math.random(), message, tone });
  }, []);

  const cancelDropLeaveTimer = useCallback(() => {
    if (dropLeaveTimerRef.current !== null) {
      window.clearTimeout(dropLeaveTimerRef.current);
      dropLeaveTimerRef.current = null;
    }
  }, []);

  const clearDragState = useCallback(() => {
    cancelDropLeaveTimer();
    setDropZone(null);
    setDraggingPayload(null);
  }, [cancelDropLeaveTimer]);

  const activateDropZone = useCallback((next: NonNullable<DropZoneState>) => {
    cancelDropLeaveTimer();
    setDropZone(prev => {
      if (
        prev
        && prev.kind === next.kind
        && (prev.kind !== 'unitCard' || next.kind !== 'unitCard' || prev.opId === next.opId)
      ) {
        return prev;
      }
      return next;
    });
  }, [cancelDropLeaveTimer]);

  const scheduleLeaveDropZone = useCallback((
    zoneKind: NonNullable<DropZoneState>['kind'],
    e: React.DragEvent<HTMLElement>,
    opId?: string,
  ) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    cancelDropLeaveTimer();
    const clearIfMatching = () => {
      setDropZone(prev => {
        if (!prev || prev.kind !== zoneKind) return prev;
        if (zoneKind === 'unitCard' && prev.kind === 'unitCard' && opId && prev.opId !== opId) {
          return prev;
        }
        return null;
      });
    };
    if (related && !e.currentTarget.contains(related)) {
      clearIfMatching();
      return;
    }
    dropLeaveTimerRef.current = window.setTimeout(() => {
      dropLeaveTimerRef.current = null;
      clearIfMatching();
    }, 45);
  }, [cancelDropLeaveTimer]);

  useEffect(() => {
    if (!draggingPayload) return;
    const onGlobalDragEnd = () => clearDragState();
    window.addEventListener('dragend', onGlobalDragEnd);
    window.addEventListener('drop', onGlobalDragEnd);
    return () => {
      window.removeEventListener('dragend', onGlobalDragEnd);
      window.removeEventListener('drop', onGlobalDragEnd);
    };
  }, [clearDragState, draggingPayload]);

  useEffect(() => () => cancelDropLeaveTimer(), [cancelDropLeaveTimer]);

  useEffect(() => {
    if (dialog === 'operatorPicker') {
      const timer = window.setTimeout(() => modalOpSearchRef.current?.focus(), 30);
      return () => window.clearTimeout(timer);
    }
    if (dialog === 'equipPicker') {
      const timer = window.setTimeout(() => modalEquipSearchRef.current?.focus(), 30);
      return () => window.clearTimeout(timer);
    }
    if (dialog === 'copyShare') {
      const timer = window.setTimeout(() => {
        const el = copyShareTextareaRef.current;
        if (!el) return;
        el.focus();
        el.select();
        el.setSelectionRange(0, el.value.length);
      }, 30);
      return () => window.clearTimeout(timer);
    }
  }, [dialog]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!flashingOpId) return;
    const timer = window.setTimeout(() => setFlashingOpId(null), 1200);
    return () => window.clearTimeout(timer);
  }, [flashingOpId]);

  useEffect(() => {
    if (!highlightTarget) return;
    const timer = window.setTimeout(() => setHighlightTarget(null), 1500);
    return () => window.clearTimeout(timer);
  }, [highlightTarget]);

  // Dismiss popovers & context menu on outside click or unified Escape priority stack
  useEscapeLayer(
    Boolean(visible && (stratMenuOpen || jsonMenuOpen || contextMenu)),
    ESCAPE_PRIORITY.POPOVER,
    () => {
      setStratMenuOpen(false);
      setJsonMenuOpen(false);
      setContextMenu(null);
    },
  );
  useEffect(() => {
    if (!stratMenuOpen && !jsonMenuOpen && !contextMenu) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (stratMenuOpen && stratBoxRef.current && target && !stratBoxRef.current.contains(target)) {
        setStratMenuOpen(false);
      }
      if (jsonMenuOpen && jsonMenuRef.current && target && !jsonMenuRef.current.contains(target)) {
        setJsonMenuOpen(false);
      }
      if (contextMenu) setContextMenu(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [contextMenu, jsonMenuOpen, stratMenuOpen]);

  // Debounced draft auto-save (400ms) + synchronous flush on beforeunload & unmount
  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = window.setTimeout(() => {
      const ok = saveWorkshopDraft(lineup);
      if (ok) {
        setDraftStatus('saved');
        setDraftTime(formatHHMM(new Date().toISOString()));
      } else {
        setDraftStatus('error');
      }
      dirtyRef.current = false;
    }, 400);
    return () => window.clearTimeout(timer);
  }, [lineup]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const flushPendingDraft = () => {
      if (!dirtyRef.current) return;
      saveWorkshopDraft(latestLineupRef.current);
      dirtyRef.current = false;
    };
    window.addEventListener('beforeunload', flushPendingDraft);
    return () => {
      window.removeEventListener('beforeunload', flushPendingDraft);
      flushPendingDraft();
    };
  }, []);

  const applyEdit = useCallback((updater: (prev: WorkshopLineup) => WorkshopLineup) => {
    dirtyRef.current = true;
    setDraftStatus('dirty');
    setHasUnsavedEdits(true);
    setLineup(prev => updater(prev));
  }, []);

  const loadLineupIntoEditor = useCallback((next: WorkshopLineup, toastMessage?: string) => {
    const normalized = sanitizeWorkshopDerivedRounds(next);
    dirtyRef.current = true;
    setDraftStatus('dirty');
    setHasUnsavedEdits(false);
    setLineup(normalized);
    setSubView('stages');
    setActiveStageId(normalized.stages.at(-1)?.id ?? normalized.stages[0]?.id ?? '');
    setSelectedUnitOpId(null);
    setStageEditorOpen(false);
    setSelectedMapOpId(null);
    setAimingMapOpId(null);
    setMapDragState(null);
    setHoverMapTile(null);
    if (toastMessage) showToast(toastMessage);
  }, [showToast]);

  // Handle jump-to-edit requests from 01 战术跟打 (confirm before overwriting unsaved edits)
  useEffect(() => {
    if (!editRequest || lastEditNonceRef.current === editRequest.nonce) return;
    lastEditNonceRef.current = editRequest.nonce;
    const requestSwitch = (nextLineup: WorkshopLineup, toastMessage: string, targetLabel: string) => {
      if (hasUnsavedEdits && nextLineup.id !== lineup.id) {
        setPendingEditSwitch({ nextLineup, toastMessage, targetLabel });
        return;
      }
      loadLineupIntoEditor(nextLineup, toastMessage);
    };
    if (editRequest.useDefaultTemplate) {
      const tpl = META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID) ?? META_COMPS[0];
      if (tpl) {
        const cloned = metaCompGuideToWorkshopLineup(tpl, catalog, {
          targetSeasonId: CURRENT_SEASON_ID,
          titleOverride: DEFAULT_WORKSHOP_TEMPLATE_TITLE,
        });
        requestSwitch(cloned, `已载入「${DEFAULT_WORKSHOP_TEMPLATE_TITLE}」（序列 I）`, DEFAULT_WORKSHOP_TEMPLATE_TITLE);
      }
      return;
    }
    if (editRequest.lineup) {
      const target = editRequest.lineup;
      if (target.id === lineup.id && target.updatedAt === lineup.updatedAt) return;
      requestSwitch(target, `已载入「${target.title || '未命名阵容'}」进行编辑`, target.title || '未命名阵容');
      return;
    }
    if (editRequest.lineupId) {
      const matchTarget = (item: WorkshopLineup) =>
        item.id === editRequest.lineupId || toCompId(item.id) === editRequest.lineupId;
      const target = savedLineups.find(matchTarget) ?? loadSavedWorkshopLineups().find(matchTarget);
      if (target) {
        if (target.id === lineup.id && target.updatedAt === lineup.updatedAt) return;
        requestSwitch(target, `已载入「${target.title || '未命名阵容'}」进行编辑`, target.title || '未命名阵容');
      } else {
        showToast('未在本地自建阵容库找到目标方案', 'warn');
      }
      return;
    }
    if (!hasUnsavedEdits && savedLineups.some(item => item.id === lineup.id)) {
      loadLineupIntoEditor(createDefaultWorkshopLineup(catalog), '已创建空白阵容草稿');
    }
  }, [catalog, editRequest, hasUnsavedEdits, lineup.id, lineup.updatedAt, loadLineupIntoEditor, savedLineups, showToast]);

  const deferredLineup = useDeferredValue(lineup);
  const deferredOpQuery = useDeferredValue(opQuery);
  const deferredEquipQuery = useDeferredValue(equipQuery);
  const lineupSequence = resolveCompSequence(lineup.seasonId);

  const activeStage: WorkshopStage =
    lineup.stages.find(s => s.id === activeStageId) ?? lineup.stages[0];

  const activeAlliances = useMemo(
    () => (activeStage ? computeLineupAlliances(
      {
        stages: lineup.stages,
        prepZone: lineup.prepZone,
        alliances: lineup.alliances,
        allianceRequirements: lineup.allianceRequirements,
      } as WorkshopLineup,
      activeStage.id,
      catalog,
    ) : []),
    [lineup.stages, lineup.prepZone, lineup.alliances, lineup.allianceRequirements, activeStage, catalog],
  );

  const selectedUnit: WorkshopUnit | null = useMemo(
    () => activeStage?.units.find(u => u.opId === selectedUnitOpId) ?? null,
    [activeStage, selectedUnitOpId],
  );
  const selectedOperator = selectedUnit ? catalog.operatorByName.get(selectedUnit.opId) : undefined;
  const skillNames = selectedOperator?.skillNames ?? [];
  const defaultSkill = selectedOperator?.defaultSkill;
  const defaultSkillName = defaultSkill && skillNames[defaultSkill - 1];
  const defaultSkillTitle = defaultSkill
    ? `默认技能（官方默认：${defaultSkill}技能${defaultSkillName ? ' · ' + defaultSkillName : ''}）`
    : '默认技能';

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

  const strategistShortLabel = useMemo(() => {
    if (selectedStrategist) return selectedStrategist.name;
    const raw = lineup.strategist.trim();
    if (!raw) return '';
    return raw.split(/\s*[·(（/／]\s*/)[0]?.trim() || raw;
  }, [lineup.strategist, selectedStrategist]);

  const filteredStrategists = useMemo(() => {
    const q = stratQuery.trim().toLowerCase();
    if (!q) return catalog.strategists;
    return catalog.strategists.filter(
      s =>
        s.name.toLowerCase().includes(q)
        || s.title.toLowerCase().includes(q)
        || s.effect.toLowerCase().includes(q)
        || s.relateBonds.some(b => b.toLowerCase().includes(q)),
    );
  }, [catalog.strategists, stratQuery]);

  const activeOperators = useMemo(
    () => catalog.operators.filter(op => !op.retired),
    [catalog.operators],
  );

  const filterWorkshopOpsWithCovenantPinyin = useCallback(
    (query: string, tierFilter: OperatorTierFilter, coreCov: string, subCov: string) => {
      const base = filterCatalogOperators(catalog, {
        query,
        tier: typeof tierFilter === 'number' ? tierFilter : undefined,
        pool: tierFilter === 'assist' ? 'assist' : 'all',
        coreCovenant: coreCov || undefined,
        subCovenant: subCov || undefined,
      });
      const matchedCovs = matchCovenantsByQuery(query);
      if (matchedCovs.length === 0) return base;
      const baseSet = new Set(base.map(op => op.name));
      const allInFilter = filterCatalogOperators(catalog, {
        query: '',
        tier: typeof tierFilter === 'number' ? tierFilter : undefined,
        pool: tierFilter === 'assist' ? 'assist' : 'all',
        coreCovenant: coreCov || undefined,
        subCovenant: subCov || undefined,
      });
      const extra = allInFilter.filter(op =>
        !baseSet.has(op.name) && op.covenants.some(c => matchedCovs.includes(c)),
      );
      return extra.length > 0 ? [...base, ...extra] : base;
    },
    [catalog],
  );

  const filteredOperators = useMemo(
    () => filterWorkshopOpsWithCovenantPinyin(deferredOpQuery, opTierFilter, opCoreCov, opSubCov),
    [deferredOpQuery, filterWorkshopOpsWithCovenantPinyin, opCoreCov, opSubCov, opTierFilter],
  );

  // Cap initial Workshop operator pool to 48 cards and shed excess nodes when hidden
  useEffect(() => {
    setOpPoolLimit(48);
  }, [deferredOpQuery, opTierFilter, opCoreCov, opSubCov, visible]);

  const visiblePoolOperators = useMemo(
    () => (opPoolLimit < filteredOperators.length ? filteredOperators.slice(0, opPoolLimit) : filteredOperators),
    [filteredOperators, opPoolLimit],
  );

  const handleOpPoolScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (opPoolLimit >= filteredOperators.length) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 220) {
      setOpPoolLimit(prev => Math.min(filteredOperators.length, prev + 48));
    }
  }, [filteredOperators.length, opPoolLimit]);

  const filterEquipsList = useCallback(
    (category: '全部' | '转职装备' | '核心装备', query: string) => {
      const q = query.trim().toLowerCase();
      return catalog.equips.filter(eq => {
        if (category !== '全部' && eq.category !== category) return false;
        if (!q) return true;
        return (
          eq.name.toLowerCase().includes(q)
          || (eq.covenant ? matchesCovenantQuery(eq.covenant, q) : false)
          || eq.normalDesc.toLowerCase().includes(q)
        );
      });
    },
    [catalog.equips],
  );

  const filteredEquips = useMemo(
    () => filterEquipsList(equipCategoryFilter, deferredEquipQuery),
    [equipCategoryFilter, deferredEquipQuery, filterEquipsList],
  );

  const modalFilteredOperators = useMemo(
    () => filterWorkshopOpsWithCovenantPinyin(modalOpQuery, modalOpTierFilter, modalOpCoreCov, modalOpSubCov),
    [filterWorkshopOpsWithCovenantPinyin, modalOpCoreCov, modalOpQuery, modalOpSubCov, modalOpTierFilter],
  );

  useEffect(() => {
    setModalOpPoolLimit(48);
  }, [dialog, modalOpQuery, modalOpTierFilter, modalOpCoreCov, modalOpSubCov]);

  const visibleModalOperators = useMemo(
    () => (modalOpPoolLimit < modalFilteredOperators.length ? modalFilteredOperators.slice(0, modalOpPoolLimit) : modalFilteredOperators),
    [modalFilteredOperators, modalOpPoolLimit],
  );

  const handleModalOpScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (modalOpPoolLimit >= modalFilteredOperators.length) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
      setModalOpPoolLimit(prev => Math.min(modalFilteredOperators.length, prev + 48));
    }
  }, [modalFilteredOperators.length, modalOpPoolLimit]);

  const modalFilteredEquips = useMemo(
    () => filterEquipsList(modalEquipCategory, modalEquipQuery),
    [filterEquipsList, modalEquipCategory, modalEquipQuery],
  );

  const equipByName = useMemo(
    () => new Map<string, SeasonEquipEntry>(catalog.equips.map(e => [e.name, e])),
    [catalog.equips],
  );

  const stageUnitOpIds = useMemo(
    () => new Set((activeStage?.units ?? []).map(u => u.opId)),
    [activeStage?.units],
  );
  const prepZoneSet = useMemo(() => new Set(lineup.prepZone), [lineup.prepZone]);
  const selectedUnitEquipSet = useMemo(
    () => new Set(selectedUnit?.equips ?? []),
    [selectedUnit?.equips],
  );

  const deployablePool = useMemo(
    () => getDeployablePool(lineup, catalog),
    [lineup, catalog],
  );

  const configuredMapsCount = useMemo(
    () => getConfiguredWorkshopMaps(lineup.mapPositions, catalog).length,
    [lineup.mapPositions, catalog],
  );

  const activeMap = useMemo(
    () => catalog.maps.find(m => m.id === activeMapId) ?? catalog.maps[0],
    [catalog.maps, activeMapId],
  );

  const activeMapFormations = useMemo(
    () => (activeMap ? lineup.mapPositions[activeMap.id] ?? [] : []),
    [lineup.mapPositions, activeMap],
  );

  const activeFormation = useMemo(
    () =>
      activeMapFormations.find(f => f.formationId === activeFormationId)
      ?? activeMapFormations[0],
    [activeMapFormations, activeFormationId],
  );

  const aegirActive = useMemo(() => hasAegirUnits(lineup, catalog), [lineup, catalog]);

  const defaultTemplateComp = useMemo(
    () => META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID) ?? META_COMPS[0],
    [],
  );
  const seq1PlazaComps = useMemo(
    () => plazaComps.filter(c => resolveCompSequence(c.seasonId) === 'seq1'),
    [plazaComps],
  );
  const templateTotalCount = (defaultTemplateComp ? 1 : 0) + seq1PlazaComps.length;

  const matchesTemplateFilter = useCallback((displayTitle: string, comp: MetaCompGuide) => {
    if (templateDiffFilter !== '全部' && comp.difficulty !== templateDiffFilter) return false;
    const q = templateQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      displayTitle.toLowerCase().includes(q)
      || comp.title.toLowerCase().includes(q)
      || comp.subtitle.toLowerCase().includes(q)
      || comp.strategist.toLowerCase().includes(q)
      || comp.covenants.some(c => matchesCovenantQuery(c, q))
    );
  }, [templateDiffFilter, templateQuery]);

  const showDefaultTemplate = useMemo(
    () => Boolean(defaultTemplateComp && matchesTemplateFilter(DEFAULT_WORKSHOP_TEMPLATE_TITLE, defaultTemplateComp)),
    [defaultTemplateComp, matchesTemplateFilter],
  );
  const filteredSeq1Templates = useMemo(
    () => seq1PlazaComps.filter(comp => matchesTemplateFilter(comp.title, comp)),
    [matchesTemplateFilter, seq1PlazaComps],
  );

  const buildCurrentNormalizedLineup = useCallback(
    () => normalizeLineupAlliancesForGuide(lineup, activeStage?.id ?? '', catalog),
    [lineup, activeStage?.id, catalog],
  );

  // Preview comp & ban evaluation (deferred so editing doesn't block typing/clicking)
  const previewReadyLineup = useMemo(
    () => normalizeLineupAlliancesForGuide(deferredLineup, activeStage?.id ?? '', catalog),
    [deferredLineup, activeStage?.id, catalog],
  );

  const previewComp = useMemo(
    () => workshopLineupToMetaCompGuide(previewReadyLineup, catalog),
    [previewReadyLineup, catalog],
  );

  const previewEvaluation = useMemo(
    () => evaluateCompUnderBans(previewComp, simBanState),
    [previewComp, simBanState],
  );

  // Handlers
  const handleAddOperator = useCallback((opName: string, preferredTier?: 5 | 6) => {
    if (!activeStage) return;
    const resolved = catalog.operatorByName.get(opName);
    if (!resolved || resolved.retired) return;
    const probe = addUnitToStage(lineup, activeStage.id, resolved.name, catalog, preferredTier);
    if (probe.duplicate) {
      setFlashingOpId(resolved.name);
      setSelectedUnitOpId(resolved.name);
      showToast(`该干员已在当前阶段：${resolved.name}`, 'warn');
      return;
    }
    applyEdit(prev => addUnitToStage(prev, activeStage.id, resolved.name, catalog, preferredTier).lineup);
    setSelectedUnitOpId(resolved.name);
  }, [activeStage, applyEdit, catalog, lineup, showToast]);

  const handleTogglePrepOperator = useCallback((opName: string) => {
    const resolved = catalog.operatorByName.get(opName);
    if (!resolved || resolved.retired) return;
    const removing = lineup.prepZone.includes(resolved.name);
    applyEdit(prev => togglePrepZoneUnit(prev, resolved.name, activeStage?.id, catalog));
    showToast(removing ? `已从整备区移出 ${resolved.name}` : `已将 ${resolved.name} 加入整备区`);
  }, [activeStage?.id, applyEdit, catalog, lineup.prepZone, showToast]);

  const handleAddOperatorToPrep = useCallback((opName: string) => {
    const resolved = catalog.operatorByName.get(opName);
    if (!resolved || resolved.retired) return;
    if (lineup.prepZone.includes(resolved.name)) {
      showToast(`${resolved.name} 已在整备区`, 'warn');
      return;
    }
    applyEdit(prev => (
      prev.prepZone.includes(resolved.name)
        ? prev
        : togglePrepZoneUnit(prev, resolved.name, activeStage?.id, catalog)
    ));
    showToast(`已将 ${resolved.name} 加入整备区`);
  }, [activeStage?.id, applyEdit, catalog, lineup.prepZone, showToast]);

  const handlePickOperator = useCallback((op: SeasonOperatorEntry) => {
    if (addTarget === 'prep') {
      handleTogglePrepOperator(op.name);
      return;
    }
    handleAddOperator(op.name, opTierFilter === 5 || opTierFilter === 6 ? opTierFilter : undefined);
  }, [addTarget, handleAddOperator, handleTogglePrepOperator, opTierFilter]);

  const handleModalPickOperator = useCallback((op: SeasonOperatorEntry) => {
    if (modalAddTarget === 'prep') {
      handleTogglePrepOperator(op.name);
      return;
    }
    handleAddOperator(op.name, modalOpTierFilter === 5 || modalOpTierFilter === 6 ? modalOpTierFilter : undefined);
  }, [handleAddOperator, handleTogglePrepOperator, modalAddTarget, modalOpTierFilter]);

  const handleToggleEquip = useCallback((eq: SeasonEquipEntry) => {
    if (!activeStage || !selectedUnit) {
      showToast('请先在上方点击选中一名干员再配装', 'warn');
      return;
    }
    applyEdit(prev => toggleEquipOnUnit(prev, activeStage.id, selectedUnit.opId, eq.name, catalog));
  }, [activeStage, applyEdit, catalog, selectedUnit, showToast]);

  const handleMountEquipOnUnit = useCallback((targetOpId: string, equipName: string) => {
    if (!activeStage) return;
    const targetUnit = activeStage.units.find(u => u.opId === targetOpId);
    if (!targetUnit) return;
    setSelectedUnitOpId(targetOpId);
    if (targetUnit.equips.includes(equipName)) {
      setFlashingOpId(targetOpId);
      showToast(`${targetOpId} 已挂载 ${equipName}`, 'warn');
      return;
    }
    applyEdit(prev => toggleEquipOnUnit(prev, activeStage.id, targetOpId, equipName, catalog));
    showToast(`已为 ${targetOpId} 挂载 ${equipName}`);
  }, [activeStage, applyEdit, catalog, showToast]);

  const openOperatorPicker = useCallback((target: 'stage' | 'prep') => {
    setModalAddTarget(target);
    setModalOpTierFilter(undefined);
    setModalOpCoreCov('');
    setModalOpSubCov('');
    setModalOpQuery('');
    setDialog('operatorPicker');
  }, []);

  const openEquipPicker = useCallback(() => {
    if (!activeStage || !selectedUnit) {
      showToast('请先在上方点击选中一名干员再配装', 'warn');
      return;
    }
    setModalEquipCategory('全部');
    setModalEquipQuery('');
    setDialog('equipPicker');
  }, [activeStage, selectedUnit, showToast]);

  const handleToggleAlliance = useCallback((name: string) => {
    if (!activeStage) return;
    applyEdit(prev => {
      const synced = prev.alliances.some(a => a.name === name)
        ? prev
        : { ...prev, alliances: computeLineupAlliances(prev, activeStage.id, catalog) };
      return toggleAllianceRequired(synced, name);
    });
  }, [activeStage, applyEdit, catalog]);

  const handleAddStage = useCallback(() => {
    if (!activeStage) return;
    const next = addWorkshopStage(lineup, activeStage.id, catalog);
    if (next.stages.length === lineup.stages.length) {
      showToast('当前无可继续拆分的阶段', 'warn');
      return;
    }
    const created = next.stages.find(s => !lineup.stages.some(old => old.id === s.id));
    applyEdit(prev => addWorkshopStage(prev, activeStage.id, catalog));
    if (created) setActiveStageId(created.id);
    setSelectedUnitOpId(null);
  }, [activeStage, applyEdit, catalog, lineup, showToast]);

  const handleRemoveStage = useCallback((stageId: string) => {
    if (lineup.stages.length <= 1) return;
    const idx = lineup.stages.findIndex(s => s.id === stageId);
    const fallbackStage = lineup.stages[Math.max(0, idx - 1)] ?? lineup.stages[1];
    applyEdit(prev => removeWorkshopStage(prev, stageId, catalog));
    if (fallbackStage) setActiveStageId(fallbackStage.id);
    setStageEditorOpen(false);
    setSelectedUnitOpId(null);
  }, [applyEdit, catalog, lineup.stages]);

  const handleValidateAndSave = useCallback(() => {
    const normalized = normalizeLineupAlliancesForGuide(lineup, activeStage?.id ?? '', catalog);
    const result = validateWorkshopLineup(normalized);
    if (!result.valid) {
      setValidationIssues(result.issues);
      setDialog('validationErrors');
      return;
    }
    const savedOk = upsertSavedWorkshopLineup(normalized);
    if (!savedOk) {
      showToast('保存失败：本地存储空间受限或数据异常', 'error');
      return;
    }
    syncSavedLibrary(loadSavedWorkshopLineups());
    setHasUnsavedEdits(false);
    setLastSavedId(toCompId(normalized.id));
    setDialog('saveSuccess');
  }, [activeStage?.id, catalog, lineup, showToast, syncSavedLibrary]);

  const handlePublishToPlaza = useCallback(async () => {
    if (plazaBusy) return;
    if (!plazaSession?.token) {
      onRequireAuth?.('登录社区账号后即可发布阵容到全站广场，并支持原位更新与撤回');
      return;
    }
    const normalized = normalizeLineupAlliancesForGuide(lineup, activeStage?.id ?? '', catalog);
    const result = validateWorkshopLineup(normalized);
    if (!result.valid) {
      setValidationIssues(result.issues);
      setDialog('validationErrors');
      return;
    }
    if (normalized.title.trim() === DEFAULT_WORKSHOP_TEMPLATE_TITLE) {
      setHighlightTarget('title');
      titleInputRef.current?.focus();
      showToast('请先修改「默认模板」标题后再发布到社区广场', 'warn');
      return;
    }
    if (!normalized.cloudCompId) {
      const tplComp = META_COMPS.find(c => c.id === DEFAULT_WORKSHOP_TEMPLATE_ID);
      if (tplComp) {
        const tplLineup = normalizeLineupAlliancesForGuide(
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
            units: s.units.map(u => ({ opId: u.opId, tier: u.tier, skill: u.skill, module: u.module, elite: u.elite, isCore: u.isCore, equips: u.equips, note: u.note })),
          })),
          prepZone: item.prepZone,
          rounds: item.rounds,
        });
        if (coreSig(normalized) === coreSig(tplLineup)) {
          showToast('当前阵容与官方「默认模板」内容完全一致，请先修改为原创内容后再发布', 'warn');
          return;
        }
      }
    }
    setPlazaBusy(true);
    try {
      let cloudImageUrl = '';
      const rawRef = normalized.summary.referenceImageUrl.trim();
      const isCustomImg = normalized.summary.referenceImageSource === 'custom'
        || (Boolean(rawRef) && normalized.summary.referenceImageSource !== 'auto');
      if (isCustomImg && rawRef) {
        if (isOfficialMediaUrl(rawRef)) {
          cloudImageUrl = rawRef;
        } else {
          const resolvedDataUrl = await resolveLineupImageUrl(rawRef);
          if (resolvedDataUrl) {
            const webpBlob = await compressDataUrlToUploadBlob(resolvedDataUrl);
            const uploaded = await uploadPlazaMediaBlob(plazaSession.token, webpBlob);
            cloudImageUrl = uploaded.url;
          }
        }
      }

      const cloudPayload: WorkshopLineup = {
        ...normalized,
        summary: {
          ...normalized.summary,
          referenceImageUrl: cloudImageUrl,
          ...(cloudImageUrl ? { referenceImageSource: 'custom' as const } : {}),
        },
      };
      if (!cloudImageUrl) {
        delete cloudPayload.summary.referenceImageSource;
      }

      const isUpdate = Boolean(normalized.cloudCompId);
      const res = isUpdate
        ? await updatePlazaComp(plazaSession.token, normalized.cloudCompId!, cloudPayload)
        : await publishPlazaComp(plazaSession.token, cloudPayload);

      const linkedLocal: WorkshopLineup = {
        ...normalized,
        cloudCompId: res.item.id,
        updatedAt: res.item.updatedAt,
      };
      upsertSavedWorkshopLineup(linkedLocal);
      setLineup(linkedLocal);
      syncSavedLibrary(loadSavedWorkshopLineups());
      setHasUnsavedEdits(false);
      onPlazaCompPublished?.(res.item);
      showToast(isUpdate ? '已原位更新线上版本（保留原有赞与评论）' : '已发布到 PRTS 社区广场！');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发布到广场失败，请稍后重试', 'error');
    } finally {
      setPlazaBusy(false);
    }
  }, [activeStage?.id, catalog, lineup, onPlazaCompPublished, onRequireAuth, plazaBusy, plazaSession?.token, showToast, syncSavedLibrary]);

  const handleDeleteFromPlaza = useCallback(async () => {
    if (plazaBusy || !lineup.cloudCompId) return;
    if (!plazaSession?.token) {
      onRequireAuth?.('请先登录原发布账号后再撤回线上版本');
      return;
    }
    const targetId = lineup.cloudCompId;
    setPlazaBusy(true);
    try {
      await deletePlazaComp(plazaSession.token, targetId);
      const unlinked: WorkshopLineup = { ...lineup };
      delete unlinked.cloudCompId;
      upsertSavedWorkshopLineup(unlinked);
      setLineup(unlinked);
      syncSavedLibrary(loadSavedWorkshopLineups());
      onPlazaCompDeleted?.(targetId);
      showToast('已从社区广场撤回（本地自建备份已保留）');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '撤回线上阵容失败', 'error');
    } finally {
      setPlazaBusy(false);
    }
  }, [lineup, onPlazaCompDeleted, onRequireAuth, plazaBusy, plazaSession?.token, showToast, syncSavedLibrary]);

  const handleFixIssue = useCallback((issue: WorkshopValidationIssue) => {
    setDialog(null);
    setSubView('stages');
    if (issue.field === 'title') {
      setHighlightTarget('title');
      window.setTimeout(() => titleInputRef.current?.focus(), 40);
    } else if (issue.field === 'stages') {
      setHighlightTarget('stages');
    } else if (issue.field === 'units') {
      const targetStageId = issue.stageId ?? lineup.stages.at(-1)?.id ?? lineup.stages[0]?.id;
      if (targetStageId) setActiveStageId(targetStageId);
      setDrawerOpen(true);
      setDrawerTab('operators');
      setAddTarget('stage');
      setHighlightTarget('units');
      window.setTimeout(() => opSearchInputRef.current?.focus(), 40);
    } else if (issue.field === 'instruction') {
      setSideTab('rounds');
      setHighlightTarget('r1');
      window.setTimeout(() => r1InputRef.current?.focus(), 40);
    }
  }, [lineup.stages]);

  const handleDragStartOperator = useCallback((name: string, e: React.DragEvent<HTMLButtonElement>) => {
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(WORKSHOP_OP_MIME, name);
    e.dataTransfer.setData('text/plain', name);
    setDraggingPayload({ kind: 'operator', name });
  }, []);

  const handleDragStartEquip = useCallback((name: string, e: React.DragEvent<HTMLButtonElement>) => {
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(WORKSHOP_EQUIP_MIME, name);
    e.dataTransfer.setData('text/plain', name);
    setDraggingPayload({ kind: 'equip', name });
  }, []);

  const handleExportJson = useCallback(async () => {
    try {
      const normalized = buildCurrentNormalizedLineup();
      const json = await exportWorkshopLineupJsonAsync(normalized);
      const safeName = (normalized.title.trim() || '未命名阵容').replace(/[\\/:*?"<>|]/g, '_');
      downloadJsonFile(`${safeName}.workshop.json`, json);
      showToast('已导出阵容 JSON 备份');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出失败', 'error');
    }
  }, [buildCurrentNormalizedLineup, showToast]);

  const handleCopyShareCode = useCallback(async () => {
    let generated: { code: string; mode: 'short' | 'offline'; message: string };
    try {
      const normalized = buildCurrentNormalizedLineup();
      generated = await createPreferredShareCode(normalized);
    } catch (err) {
      const msg = err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)
        ? err.message
        : '分享码生成失败，请检查阵容信息后重试';
      showToast(msg, 'error');
      return;
    }

    const { code, mode, message } = generated;
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(message);
        copied = true;
      } catch {
        copied = copyTextFallback(message);
      }
    } else {
      copied = copyTextFallback(message);
    }

    if (copied) {
      showToast(
        mode === 'short'
          ? `已复制短分享码 ${code}`
          : '当前离线，已回退复制 PRTS1 分享码',
        mode === 'short' ? 'info' : 'warn',
      );
      return;
    }

    setCopyShareText(message);
    setCopyShareMode(mode);
    setDialog('copyShare');
    showToast('剪贴板写入受限，已展开分享码供全选复制', 'warn');
  }, [buildCurrentNormalizedLineup, showToast]);

  const handleSelectAndCopyShareText = useCallback(async () => {
    const el = copyShareTextareaRef.current;
    if (el) {
      el.focus();
      el.select();
      el.setSelectionRange(0, el.value.length);
    }
    if (!copyShareText) return;
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(copyShareText);
        copied = true;
      } catch {
        copied = copyTextFallback(copyShareText);
      }
    } else {
      copied = copyTextFallback(copyShareText);
    }
    if (copied) {
      showToast('已复制分享码到剪贴板', 'info');
    } else {
      showToast('已全选分享码，请按 Ctrl+C 手动复制', 'warn');
    }
  }, [copyShareText, showToast]);

  const persistReferenceImageToLineup = useCallback(async (url: string, source: 'auto' | 'custom') => {
    const storedUrl = await storeLineupImage(url);
    const nextRaw: WorkshopLineup = {
      ...lineup,
      summary: { ...lineup.summary, referenceImageUrl: storedUrl, referenceImageSource: source },
      updatedAt: new Date().toISOString(),
    };
    applyEdit(prev => ({
      ...prev,
      summary: { ...prev.summary, referenceImageUrl: storedUrl, referenceImageSource: source },
    }));
    if (savedLineups.some(item => item.id === lineup.id)) {
      const normalized = normalizeLineupAlliancesForGuide(nextRaw, activeStage?.id ?? '', catalog);
      if (upsertSavedWorkshopLineup(normalized)) {
        syncSavedLibrary(loadSavedWorkshopLineups());
      }
    }
  }, [activeStage?.id, applyEdit, catalog, lineup, savedLineups, syncSavedLibrary]);

  const configuredMapEntries = useMemo(
    () => getConfiguredWorkshopMaps(lineup.mapPositions, catalog),
    [catalog, lineup.mapPositions],
  );

  const renderWithOptions = useCallback(async (
    opts: InfographicRenderOptions,
    customUrlOverride: string | null = infographicCustomUrl
  ) => {
    setInfographicError('');
    setInfographicBusy(true);
    try {
      const result = await renderLineupInfographic(buildCurrentNormalizedLineup(), opts);
      setInfographicAuto(result);
      if (infographicAutoBind && !customUrlOverride) {
        await persistReferenceImageToLineup(result.storageDataUrl, 'auto');
      }
    } catch (err) {
      setInfographicError(err instanceof Error ? err.message : '一图流生成失败，可点击重新生成或上传图片替换');
    } finally {
      setInfographicBusy(false);
    }
  }, [buildCurrentNormalizedLineup, infographicAutoBind, infographicCustomUrl, persistReferenceImageToLineup]);

  const currentInfographicOpts = useCallback((overrides?: Partial<InfographicRenderOptions>): InfographicRenderOptions => ({
    paceMode: overrides?.paceMode ?? infographicPaceMode,
    includeMap: overrides?.includeMap ?? infographicIncludeMap,
    selectedMapId: overrides?.selectedMapId ?? (infographicMapId || configuredMapEntries[0]?.map.id),
    showWarningBar: overrides?.showWarningBar ?? infographicShowWarning,
    customWarningText: overrides?.customWarningText ?? infographicWarningText,
  }), [configuredMapEntries, infographicIncludeMap, infographicMapId, infographicPaceMode, infographicShowWarning, infographicWarningText]);

  const openInfographicModal = useCallback(async () => {
    const existingCustom =
      lineup.summary.referenceImageSource === 'custom' && lineup.summary.referenceImageUrl
        ? (await resolveLineupImageUrl(lineup.summary.referenceImageUrl)) || null
        : null;
    const autoWarn = extractPrepWarning(buildCurrentNormalizedLineup());
    const nextShowWarn = Boolean(autoWarn);
    const nextMapId = configuredMapEntries[0]?.map.id ?? '';
    setCopiedInfographic(false);
    setInfographicCustomUrl(existingCustom);
    setInfographicWarningText(autoWarn);
    setInfographicShowWarning(nextShowWarn);
    setInfographicMapId(nextMapId);
    setDialog('infographic');
    await renderWithOptions({
      paceMode: infographicPaceMode,
      includeMap: infographicIncludeMap,
      selectedMapId: nextMapId,
      showWarningBar: nextShowWarn,
      customWarningText: autoWarn,
    }, existingCustom);
  }, [buildCurrentNormalizedLineup, configuredMapEntries, infographicIncludeMap, infographicPaceMode, lineup.summary.referenceImageSource, lineup.summary.referenceImageUrl, renderWithOptions]);

  const applyCustomInfographicBlob = useCallback(async (file: Blob) => {
    setInfographicBusy(true);
    setInfographicError('');
    try {
      const compressed = await compressImageFileForStorage(file);
      setInfographicCustomUrl(compressed);
      if (infographicAutoBind) {
        await persistReferenceImageToLineup(compressed, 'custom');
      }
      showToast('已替换为自定义一图流攻略图');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取图片失败';
      setInfographicError(msg);
      showToast(msg, 'error');
    } finally {
      setInfographicBusy(false);
    }
  }, [infographicAutoBind, persistReferenceImageToLineup, showToast]);

  const handleDownloadInfographic = useCallback(async () => {
    try {
      const blob = infographicCustomUrl
        ? await exportDataUrlAsPngBlob(infographicCustomUrl)
        : infographicAuto?.pngBlob;
      if (!blob) {
        showToast('一图流尚未生成完成', 'warn');
        return;
      }
      downloadPngBlob(blob, buildInfographicFilename(lineup.title));
      showToast('已导出 PNG 一图流攻略图');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'PNG 导出失败', 'error');
    }
  }, [infographicAuto, infographicCustomUrl, lineup.title, showToast]);

  const handleCopyInfographic = useCallback(async () => {
    try {
      const blob = infographicCustomUrl
        ? await exportDataUrlAsPngBlob(infographicCustomUrl)
        : infographicAuto?.pngBlob;
      if (!blob) {
        showToast('一图流尚未生成完成', 'warn');
        return;
      }
      const res = await copyPngBlobToClipboard(blob);
      if (res.ok) {
        setCopiedInfographic(true);
        showToast('已复制一图流 PNG 到剪贴板');
      } else {
        showToast(res.error ?? '复制失败，请使用下载 PNG', 'warn');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '复制失败', 'error');
    }
  }, [infographicAuto, infographicCustomUrl, showToast]);

  const handleRestoreAutoInfographic = useCallback(() => {
    setInfographicCustomUrl(null);
    if (infographicAutoBind && infographicAuto?.storageDataUrl) {
      void persistReferenceImageToLineup(infographicAuto.storageDataUrl, 'auto');
    }
    showToast('已恢复为自动生成一图流');
  }, [infographicAuto, infographicAutoBind, persistReferenceImageToLineup, showToast]);

  useEffect(() => {
    if (dialog !== 'infographic') return;
    const onPaste = (ev: ClipboardEvent) => {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            ev.preventDefault();
            void applyCustomInfographicBlob(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [applyCustomInfographicBlob, dialog]);

  const handleImportSubmit = useCallback(async () => {
    try {
      const raw = importText.trim();
      const looksLikeShareCode = isShareCodeInput(raw) || /(?:^|[\s：:])PRTS(?:1-|#)/i.test(raw);
      if (looksLikeShareCode && !isShareCodeInput(raw)) {
        throw new Error('分享码格式无效或已损坏，请重新复制完整的 PRTS# 短码或 PRTS1- 离线码');
      }
      const parsed = looksLikeShareCode
        ? await importLineupFromShareInput(raw, catalog.maps.map(m => m.id))
        : parseImportedWorkshopLineupJson(raw);
      const existing = findDuplicateSavedWorkshopLineup(parsed);
      if (existing) {
        loadLineupIntoEditor(existing, '该分享码阵容已在本地库中，已直接载入（未重复导入）');
      } else {
        loadLineupIntoEditor(parsed, `已导入阵容「${parsed.title || '未命名'}」`);
      }
      setImportText('');
      setImportError('');
      setDialog(null);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入失败');
    }
  }, [catalog.maps, importText, loadLineupIntoEditor]);

  const handleImportFile = useCallback((file: File | undefined | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setImportText(text);
      setImportError('');
    };
    reader.readAsText(file, 'utf-8');
  }, []);

  const handleDeleteSaved = useCallback((id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    deleteSavedWorkshopLineup(id);
    syncSavedLibrary(loadSavedWorkshopLineups());
    setConfirmDeleteId(null);
    showToast('已删除本地自建阵容');
  }, [confirmDeleteId, showToast, syncSavedLibrary]);

  const handleCopyFormation = useCallback(() => {
    if (!activeMap || !activeFormation || !copyTargetMapId || copyTargetMapId === activeMap.id) return;
    const res = copyFormationToMap(lineup, activeMap.id, activeFormation.formationId, copyTargetMapId, catalog);
    if (!res.formationId) {
      showToast('目标地图变阵已达 3 套上限，请先精简后再复制', 'warn');
      return;
    }
    applyEdit(() => res.lineup);
    const targetName = catalog.maps.find(m => m.id === copyTargetMapId)?.shortName ?? copyTargetMapId;
    if (res.skippedOps.length > 0) {
      showToast(
        `已复制至「${targetName}」，以下干员因目标格不可部署已跳过：${res.skippedOps.join('、')}`,
        'warn',
      );
    } else {
      showToast(`已将「${activeFormation.name}」复制至「${targetName}」`);
    }
  }, [activeFormation, activeMap, applyEdit, catalog, copyTargetMapId, lineup, showToast]);

  const handleGenerateAegirSwap = useCallback(() => {
    if (!activeMap) return;
    if (activeMapFormations.length >= 3) {
      showToast('当前地图变阵已达 3 套上限', 'warn');
      return;
    }
    const next = createAegirSwapFormation(lineup, activeMap.id, catalog);
    const created = (next.mapPositions[activeMap.id] ?? []).at(-1);
    applyEdit(() => next);
    if (created) setActiveFormationId(created.formationId);
    showToast('已一键生成阿戈尔换位阵型');
  }, [activeMap, activeMapFormations.length, applyEdit, catalog, lineup, showToast]);

  const selectWorkshopMap = useCallback((mapId: string) => {
    setActiveMapId(mapId);
    setActiveFormationId('');
    setAimingMapOpId(null);
    if (!(lineup.mapPositions[mapId]?.length)) {
      applyEdit(prev => (prev.mapPositions[mapId]?.length ? prev : addMapFormation(prev, mapId)));
    }
  }, [applyEdit, lineup.mapPositions]);

  const unitTiers = useMemo(() => {
    const map = new Map<string, string>();
    for (const stage of lineup.stages) {
      for (const unit of stage.units) {
        const roman = romanTiers[unit.tier - 1];
        if (roman) map.set(unit.opId, roman);
      }
    }
    return map;
  }, [lineup.stages]);

  const handlePlaceOnMap = useCallback((opId: string, x: number, y: number) => {
    if (!activeMap || !activeFormation) return;
    if (!isTileDeployable(activeMap.tiles[y]?.[x])) return;
    applyEdit(prev =>
      placeUnitOnMap(
        prev,
        activeMap.id,
        activeFormation.formationId,
        opId,
        x,
        y,
        catalog,
      ),
    );
    setSelectedMapOpId(null);
    setAimingMapOpId(opId);
  }, [activeFormation, activeMap, applyEdit, catalog]);

  const handleSetMapUnitDirection = useCallback((opId: string, dir: WorkshopDirection) => {
    if (!activeMap || !activeFormation) return;
    applyEdit(prev => setUnitDirectionOnMap(prev, activeMap.id, activeFormation.formationId, opId, dir));
  }, [activeFormation, activeMap, applyEdit]);

  const handleRemoveMapUnit = useCallback((opId: string) => {
    if (!activeMap || !activeFormation) return;
    applyEdit(prev => removeUnitFromMap(prev, activeMap.id, activeFormation.formationId, opId));
    setAimingMapOpId(prev => (prev === opId ? null : prev));
  }, [activeFormation, activeMap, applyEdit]);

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
    if (subView !== 'maps') {
      setAimingMapOpId(null);
      mapDragCleanupRef.current?.();
      mapDragCleanupRef.current = null;
      mapDragSessionRef.current = null;
      setMapDragState(null);
      setHoverMapTile(null);
    }
  }, [subView]);

  useEffect(() => () => {
    mapDragCleanupRef.current?.();
    mapDragCleanupRef.current = null;
  }, []);

  useEffect(() => {
    setAimingMapOpId(null);
  }, [activeMap?.id, activeFormation?.formationId]);

  useEffect(() => {
    if (aimingMapOpId && !activeFormation?.placements.some(p => p.opId === aimingMapOpId)) {
      setAimingMapOpId(null);
    }
  }, [activeFormation?.placements, aimingMapOpId]);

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

  const bossMaps = useMemo(() => catalog.maps.filter(m => m.isBossArena), [catalog.maps]);
  const normalMaps = useMemo(() => catalog.maps.filter(m => !m.isBossArena), [catalog.maps]);
  const otherCopyMaps = useMemo(
    () => catalog.maps.filter(m => m.id !== activeMap?.id),
    [catalog.maps, activeMap?.id],
  );

  // Ensure copyTargetMapId stays valid when activeMapId changes
  useEffect(() => {
    if (copyTargetMapId === activeMap?.id || !otherCopyMaps.some(m => m.id === copyTargetMapId)) {
      setCopyTargetMapId(otherCopyMaps[0]?.id ?? '');
    }
  }, [activeMap?.id, copyTargetMapId, otherCopyMaps]);

  const draftLabel =
    draftStatus === 'saved'
      ? `草稿已保存 ${draftTime}`
      : draftStatus === 'dirty'
        ? '草稿保存中…'
        : draftStatus === 'error'
          ? '草稿未写入'
          : '草稿就绪';

  const contextMenuUnit = contextMenu && activeStage
    ? activeStage.units.find(u => u.opId === contextMenu.opId) ?? null
    : null;
  const activeStageIndex = lineup.stages.findIndex(s => s.id === activeStage?.id);
  const nextStage = activeStageIndex >= 0 ? lineup.stages[activeStageIndex + 1] : undefined;

  const toggleCoverOp = useCallback((opName: string) => {
    applyEdit(prev => {
      const current = prev.coverOps ?? [];
      if (current.includes(opName)) {
        return { ...prev, coverOps: current.filter(n => n !== opName) };
      }
      if (current.length >= 5) {
        showToast('封面最多展示 5 名干员', 'warn');
        return prev;
      }
      return { ...prev, coverOps: [...current, opName] };
    });
  }, [applyEdit, showToast]);

  const previewOps = useMemo(() => {
    if (lineup.coverOps?.length) {
      return lineup.coverOps.map(name => ({
        name,
        tier: catalog.operatorByName.get(name)?.tierRoman ?? '',
      }));
    }
    const lastPhase = previewComp.phases.at(-1) ?? previewComp.phases[0];
    return (lastPhase?.fieldOperators ?? []).slice(0, 5);
  }, [catalog.operatorByName, lineup.coverOps, previewComp.phases]);

  const allSimCovenants = useMemo(() => {
    const names = new Set<string>([
      ...previewReadyLineup.alliances.map(a => a.name),
      ...catalog.coreCovenants,
      ...catalog.subCovenants,
    ]);
    return [...names];
  }, [catalog.coreCovenants, catalog.subCovenants, previewReadyLineup.alliances]);

  const coreOpCandidates = useMemo(
    () => [
      ...new Set(
        lineup.stages.flatMap(s => s.units.filter(u => u.isCore).map(u => u.opId)),
      ),
    ],
    [lineup.stages],
  );

  // Ensure all Workshop <dialog> modals expose explicit ARIA modal attributes for a11y tooling
  useLayoutEffect(() => {
    const root = shellRef.current;
    if (!root) return;
    root.querySelectorAll('dialog.desktop-dialog').forEach(el => {
      if (!el.hasAttribute('role')) el.setAttribute('role', 'dialog');
      if (!el.hasAttribute('aria-modal')) el.setAttribute('aria-modal', 'true');
    });
  }, [dialog, pendingEditSwitch, zoomImage]);

  useEffect(() => {
    if (visible) return;
    setJsonMenuOpen(false);
    setStratMenuOpen(false);
    setContextMenu(null);
  }, [visible]);

  const toastHost: 'outer' | 'picker' | Exclude<DialogKind, null | 'operatorPicker' | 'equipPicker'> =
    (dialog === 'operatorPicker' && Boolean(activeStage)) || (dialog === 'equipPicker' && Boolean(selectedUnit && activeStage))
      ? 'picker'
      : dialog && dialog !== 'operatorPicker' && dialog !== 'equipPicker'
        ? dialog
        : 'outer';

  const floatingToastNode = toast ? (
    <div key={toast.id} className={`w-toast is-${toast.tone}`} role="status">
      {toast.tone === 'warn' || toast.tone === 'error' ? <AlertTriangle size={14} /> : <Check size={14} />}
      <span>{toast.message}</span>
    </div>
  ) : null;

  return (
    <section ref={shellRef} className="w-shell" aria-label="阵容工坊" hidden={!visible} data-testid="lineup-workshop">
      {/* 1. Top Global Toolbar */}
      <header className="w-topbar">
        <div className="w-topbar-primary">
          <span
            className={`w-seq-pill is-${lineupSequence}`}
            title={lineupSequence === 'seq1' ? '当前编辑版本：序列 I（12.2 最新）' : '当前编辑版本：序列 0（历史公式）'}
          >
            {lineupSequence === 'seq1' ? '序列 I' : '序列 0'}
          </span>

          <div className="w-title-wrap">
            <input
              ref={titleInputRef}
              type="text"
              className={`w-input w-title-input${highlightTarget === 'title' ? ' w-highlight-pulse' : ''}`}
              value={lineup.title}
              maxLength={28}
              onChange={e => applyEdit(prev => ({ ...prev, title: e.target.value }))}
              placeholder="输入阵容名称（28字内，必填）"
              aria-label="阵容标题（必填）"
              required
            />
            {!lineup.title.trim() && (
              <span className="w-req-dot" title="必填：阵容标题">*</span>
            )}
          </div>

          <div className="w-seg-group" role="radiogroup" aria-label="阵容分类">
            {CATEGORIES.map(cat => (
              <button
                key={cat}
                type="button"
                role="radio"
                aria-checked={lineup.category === cat}
                className="w-seg-btn"
                onClick={() => applyEdit(prev => ({ ...prev, category: cat }))}
              >
                {cat}
              </button>
            ))}
          </div>

          <span className="w-topbar-sep" aria-hidden="true" />

          <div className="w-strat-box" ref={stratBoxRef}>
            <div className="w-popover-anchor">
              <button
                type="button"
                className="w-btn w-strat-trigger"
                aria-expanded={stratMenuOpen}
                onClick={() => {
                  setStratMenuOpen(v => !v);
                  setJsonMenuOpen(false);
                }}
                title={selectedStrategist ? `${selectedStrategist.name} · ${selectedStrategist.effect}` : '选择推荐策略家'}
              >
                {selectedStrategist?.image && (
                  <img className="w-strat-mini-face" src={selectedStrategist.image} alt="" />
                )}
                <span className="w-strat-trigger-text">
                  {strategistShortLabel || '策略家（可选）'}
                </span>
                <ChevronDown size={12} />
              </button>

              {stratMenuOpen && (
                <div className="w-popover" role="dialog" aria-label="选择推荐策略家">
                  <div className="w-popover-head">
                    <Search size={13} />
                    <input
                      type="text"
                      className="w-input"
                      style={{ flex: 1, height: 26 }}
                      value={stratQuery}
                      onChange={e => setStratQuery(e.target.value)}
                      placeholder={`搜索 ${catalog.strategists.length} 名策略家 / 效果 / 盟约...`}
                      autoFocus
                    />
                    {lineup.strategist && (
                      <button
                        type="button"
                        className="w-btn w-btn-ghost w-btn-xs"
                        onClick={() => {
                          applyEdit(prev => ({ ...prev, strategist: '' }));
                          setStratMenuOpen(false);
                        }}
                      >
                        清除
                      </button>
                    )}
                  </div>
                  <div ref={stratListDragRef} className="w-popover-list w-scroll w-drag-scroll">
                    {filteredStrategists.map(s => (
                      <button
                        key={s.id}
                        type="button"
                        className={`w-strat-item${lineup.strategist === s.name ? ' is-selected' : ''}`}
                        onClick={() => {
                          applyEdit(prev => ({ ...prev, strategist: s.name }));
                          setStratMenuOpen(false);
                        }}
                      >
                        <img src={s.image} alt={s.name} loading="lazy" draggable={false} />
                        <div className="w-strat-item-body">
                          <strong>{s.name} · {s.title}</strong>
                          <small>{s.effect}</small>
                        </div>
                      </button>
                    ))}
                    {filteredStrategists.length === 0 && (
                      <div className="d-muted" style={{ padding: 10, textAlign: 'center' }}>
                        无匹配策略家
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <input
              type="text"
              className="w-input w-strat-note-input"
              value={lineup.strategistNote}
              onChange={e => applyEdit(prev => ({ ...prev, strategistNote: e.target.value }))}
              placeholder="策略备注（选填）"
              aria-label="策略家简短备注"
            />
          </div>

          <div className="w-topbar-commit">
            <button
              type="button"
              className="w-btn w-btn-primary"
              onClick={handleValidateAndSave}
            >
              <Save size={13} />
              <span>校验并保存</span>
            </button>
            <button
              type="button"
              className={`w-btn w-btn-plaza${lineup.cloudCompId ? ' is-published' : ''}`}
              disabled={plazaBusy}
              title={lineup.cloudCompId ? '原位更新已发布的社区广场版本（保留点赞与评论）' : '一键发布当前阵容到全站社区广场'}
              onClick={() => void handlePublishToPlaza()}
            >
              <CloudUpload size={13} />
              <span>{plazaBusy ? '同步中…' : lineup.cloudCompId ? '更新线上' : '发布到广场'}</span>
            </button>
          </div>
        </div>

        <div className="w-topbar-secondary">
          <div className="w-topbar-files" role="toolbar" aria-label="阵容快捷操作">
            <button
              type="button"
              className="w-btn w-btn-tool"
              title="新建空白阵容"
              onClick={() => {
                setJsonMenuOpen(false);
                loadLineupIntoEditor(createDefaultWorkshopLineup(catalog), '已新建空白阵容');
              }}
            >
              <FilePlus2 size={13} />
              <span>新建空白</span>
            </button>
            <button
              type="button"
              className="w-btn w-btn-tool"
              title="载入本地已保存阵容"
              onClick={() => {
                setJsonMenuOpen(false);
                setConfirmDeleteId(null);
                setDialog('savedLibrary');
              }}
            >
              <FolderOpen size={13} />
              <span>载入本地 ({savedLineups.length})</span>
            </button>
            <button
              type="button"
              className="w-btn w-btn-tool"
              title={`默认模板 / 复刻 (${templateTotalCount})`}
              onClick={() => {
                setJsonMenuOpen(false);
                setDialog('officialTemplates');
              }}
            >
              <Sparkles size={13} />
              <span>默认模板<span className="w-compact-hide"> / 复刻</span> ({templateTotalCount})</span>
            </button>
          </div>

          <div className="w-topbar-views" role="tablist" aria-label="工坊子视图">
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'stages'}
              className="w-view-tab"
              onClick={() => setSubView('stages')}
            >
              <span>① 阶段与回合配置</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'maps'}
              className="w-view-tab"
              title="选填：配置各战场最终站位"
              onClick={() => setSubView('maps')}
            >
              <span>② 全地图最终站位</span>
              <span className={`w-view-badge${configuredMapsCount > 0 ? ' is-active' : ''}`}>
                {configuredMapsCount}/{catalog.maps.length}
              </span>
            </button>
          </div>

          <div className="w-topbar-utils">
            <span className={`w-draft-status is-${draftStatus}`} title="每次编辑后 400ms 自动保存到本地草稿">
              {draftLabel}
            </span>

            <span className="w-topbar-sep" aria-hidden="true" />

            <button
              type="button"
              className="w-btn w-btn-tool"
              title="预览阵容卡片"
              onClick={() => {
                setJsonMenuOpen(false);
                setStratMenuOpen(false);
                setDialog('previewCard');
              }}
            >
              <Eye size={13} />
              <span>预览卡片</span>
            </button>
            <button
              type="button"
              className="w-btn w-btn-tool"
              title="预览实战跟打视图"
              onClick={() => {
                setJsonMenuOpen(false);
                setStratMenuOpen(false);
                setPreviewRound(1);
                setDialog('previewGuide');
              }}
            >
              <Layers size={13} />
              <span>预览跟打</span>
            </button>
            <button
              type="button"
              className="w-btn w-btn-tool w-btn-gold-outline"
              title="导出长图一图流"
              onClick={() => {
                setJsonMenuOpen(false);
                void openInfographicModal();
              }}
            >
              <ImageIcon size={13} />
              <span>导出一图流</span>
            </button>
            <div className="w-popover-anchor" ref={jsonMenuRef}>
              <button
                type="button"
                className="w-btn w-btn-tool"
                aria-expanded={jsonMenuOpen}
                title="分享码与 JSON 导入导出"
                onClick={() => {
                  setJsonMenuOpen(v => !v);
                  setStratMenuOpen(false);
                }}
              >
                <Share2 size={13} />
                <span>分享<span className="w-compact-hide"> / 导入</span></span>
                <ChevronDown size={11} />
              </button>
              {jsonMenuOpen && (
                <div className="w-popover is-narrow is-align-right" role="menu" aria-label="分享与 JSON 导入导出">
                  <div className="w-menu-list">
                    <button
                      type="button"
                      role="menuitem"
                      className="w-menu-item"
                      onClick={() => {
                        setJsonMenuOpen(false);
                        void handleCopyShareCode();
                      }}
                    >
                      <Share2 size={14} />
                      <span>复制分享码 (PRTS# / PRTS1)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="w-menu-item"
                      onClick={() => {
                        setJsonMenuOpen(false);
                        setImportError('');
                        setDialog('importJson');
                      }}
                    >
                      <Upload size={14} />
                      <span>导入分享码 / JSON</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="w-menu-item"
                      onClick={() => {
                        setJsonMenuOpen(false);
                        void handleExportJson();
                      }}
                    >
                      <Download size={14} />
                      <span>导出 JSON 备份</span>
                    </button>
                    {lineup.cloudCompId && (
                      <button
                        type="button"
                        role="menuitem"
                        className="w-menu-item"
                        disabled={plazaBusy}
                        onClick={() => {
                          setJsonMenuOpen(false);
                          void handleDeleteFromPlaza();
                        }}
                      >
                        <CloudOff size={14} />
                        <span>撤回线上发布</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* 2. View 1: Stages, Units, Rounds & Bottom Pool */}
      {subView === 'stages' && activeStage && (
        <div className="w-stages-body">
          <div className="w-stages-split">
            {/* Left WYSIWYG Stage Canvas */}
            <div
              ref={canvasDragRef}
              className="w-canvas w-scroll w-drag-scroll"
              onDragEnter={e => {
                if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                e.preventDefault();
                activateDropZone({ kind: 'stageGrid' });
              }}
              onDragOver={e => {
                if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                activateDropZone({ kind: 'stageGrid' });
              }}
              onDragLeave={e => {
                if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                scheduleLeaveDropZone('stageGrid', e);
              }}
              onDrop={e => {
                if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                e.preventDefault();
                const payload = extractWorkshopDragPayload(e.dataTransfer, draggingPayload, catalog);
                if (payload?.kind === 'operator') {
                  handleAddOperator(payload.name, opTierFilter === 5 || opTierFilter === 6 ? opTierFilter : undefined);
                }
                clearDragState();
              }}
            >
              <div className={`w-stage-bar${highlightTarget === 'stages' ? ' w-highlight-pulse' : ''}`}>
                <div className="w-stage-tabs" role="tablist" aria-label="阵容阶段">
                  {lineup.stages.map(s => {
                    const isActive = s.id === activeStage.id;
                    return (
                      <div key={s.id} className={`w-stage-tab-group${isActive ? ' is-active' : ''}`}>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          className="w-stage-tab"
                          onClick={() => {
                            setActiveStageId(s.id);
                            setSelectedUnitOpId(null);
                          }}
                          onDoubleClick={() => {
                            setActiveStageId(s.id);
                            setStageEditorOpen(true);
                          }}
                          title="点击切换阶段，双击编辑阶段参数"
                        >
                          {s.name}
                          <small>{s.recommendedLevel}本 · {s.units.length}人</small>
                        </button>
                        {isActive && (
                          <button
                            type="button"
                            className="w-stage-edit-btn"
                            aria-label={`编辑阶段 ${s.name}`}
                            aria-expanded={stageEditorOpen}
                            onClick={() => setStageEditorOpen(v => !v)}
                            title="编辑阶段名称、本数、起止回合或删除"
                          >
                            <Pencil size={11} />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    className="w-btn w-btn-xs"
                    disabled={lineup.stages.length >= 15}
                    onClick={handleAddStage}
                    title="从当前或最长阶段拆分新阶段并继承干员"
                  >
                    <Plus size={12} />
                    <span>新增阶段</span>
                  </button>
                </div>

                {/* Prep Zone Right-aligned Strip */}
                <div
                  className={`w-prep-strip${draggingPayload?.kind === 'operator' ? ' is-drop-ready' : ''}${dropZone?.kind === 'prep' ? ' is-drop-active' : ''}`}
                  aria-label="整备区"
                  onDragEnter={e => {
                    if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                    e.preventDefault();
                    e.stopPropagation();
                    activateDropZone({ kind: 'prep' });
                  }}
                  onDragOver={e => {
                    if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'copy';
                    activateDropZone({ kind: 'prep' });
                  }}
                  onDragLeave={e => {
                    if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                    e.stopPropagation();
                    scheduleLeaveDropZone('prep', e);
                  }}
                  onDrop={e => {
                    if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'operator') return;
                    e.preventDefault();
                    e.stopPropagation();
                    const payload = extractWorkshopDragPayload(e.dataTransfer, draggingPayload, catalog);
                    if (payload?.kind === 'operator') handleAddOperatorToPrep(payload.name);
                    clearDragState();
                  }}
                >
                  {dropZone?.kind === 'prep' && (
                    <span className="w-drop-overlay is-cyan" aria-hidden="true">松手加入整备区</span>
                  )}
                  <span className="w-prep-label">整备区 [{lineup.prepZone.length} 席]</span>
                  {lineup.prepZone.length > 0 && (
                    <div className="w-prep-avatars">
                      {lineup.prepZone.map(name => (
                        <button
                          key={name}
                          type="button"
                          className="w-prep-chip"
                          onClick={() => applyEdit(prev => togglePrepZoneUnit(prev, name, activeStage.id, catalog))}
                          title={`点击从整备区移出：${name}`}
                        >
                          <span className="w-avatar-xs">
                            <OperatorAvatar name={name} size="sm" showName={false} showTier={false} />
                          </span>
                          <span>{name}</span>
                          <X size={10} />
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    className="w-prep-mode-btn"
                    onClick={() => openOperatorPicker('prep')}
                    title="打开干员选择弹窗加入整备区，或直接从底部干员库拖入此区"
                  >
                    + 添加到整备区
                  </button>
                </div>
              </div>

              {/* Lightweight Stage Meta Editor */}
              {stageEditorOpen && (
                <div className="w-stage-meta-popover" aria-label="阶段属性编辑">
                  <div className="w-stage-meta-field">
                    <label htmlFor="w-stage-name">阶段名称</label>
                    <input
                      id="w-stage-name"
                      type="text"
                      className="w-input"
                      value={activeStage.name}
                      onChange={e =>
                        applyEdit(prev => updateStageMeta(prev, activeStage.id, { name: e.target.value }))
                      }
                    />
                  </div>
                  <div className="w-stage-meta-field is-level">
                    <label>推荐本数</label>
                    <div className="w-seg-group" role="group" aria-label="推荐本数">
                      {SHOP_LEVELS.map(lv => (
                        <button
                          key={lv}
                          type="button"
                          className="w-seg-btn"
                          aria-pressed={activeStage.recommendedLevel === lv}
                          onClick={() =>
                            applyEdit(prev =>
                              updateStageMeta(prev, activeStage.id, { recommendedLevel: lv }),
                            )
                          }
                        >
                          {lv}本
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="w-stage-meta-field">
                    <label htmlFor="w-stage-start">起始回合 (1–15)</label>
                    <input
                      id="w-stage-start"
                      type="number"
                      min={1}
                      max={15}
                      disabled={activeStageIndex === 0}
                      className="w-input"
                      value={activeStage.startRound}
                      onChange={e =>
                        applyEdit(prev =>
                          updateStageMeta(prev, activeStage.id, {
                            startRound: Number(e.target.value) || activeStage.startRound,
                          }),
                        )
                      }
                    />
                  </div>
                  <div className="w-stage-meta-field">
                    <label htmlFor="w-stage-end">结束回合 (1–15)</label>
                    <input
                      id="w-stage-end"
                      type="number"
                      min={1}
                      max={15}
                      disabled={activeStageIndex === lineup.stages.length - 1}
                      className="w-input"
                      value={activeStage.endRound}
                      onChange={e =>
                        applyEdit(prev =>
                          updateStageMeta(prev, activeStage.id, {
                            endRound: Number(e.target.value) || activeStage.endRound,
                          }),
                        )
                      }
                    />
                  </div>
                  <div className="w-stage-meta-actions">
                    <button
                      type="button"
                      className="w-btn w-btn-danger w-btn-xs"
                      disabled={lineup.stages.length <= 1}
                      onClick={() => handleRemoveStage(activeStage.id)}
                    >
                      <Trash2 size={11} />
                      <span>删除此阶段</span>
                    </button>
                    <button
                      type="button"
                      className="w-btn w-btn-xs"
                      onClick={() => setStageEditorOpen(false)}
                    >
                      收起编辑
                    </button>
                  </div>
                </div>
              )}

              {/* Live Alliances & Required/Optional Toggle Strip */}
              <div className="w-alliance-bar" aria-label="实时盟约统计">
                <span className="w-alliance-title">当前阶段盟约</span>
                {activeAlliances.length > 0 ? (
                  activeAlliances.map(a => (
                    <button
                      key={a.name}
                      type="button"
                      className={`w-alliance-pill ${a.required ? 'is-required' : 'is-optional'}`}
                      onClick={() => handleToggleAlliance(a.name)}
                      title="点击切换是否「刚需」（影响 01 战术跟打禁选适配分）"
                    >
                      <span>{a.count}{a.name}</span>
                      {a.required && <small>· 刚需</small>}
                    </button>
                  ))
                ) : (
                  <span className="d-muted">从下方干员库点选上阵后自动统计盟约权重</span>
                )}
              </div>

              {/* 5-Column Operator Grid */}
              <div
                className={`w-unit-grid${highlightTarget === 'units' ? ' w-highlight-pulse' : ''}${draggingPayload?.kind === 'operator' ? ' is-drop-ready' : ''}${dropZone?.kind === 'stageGrid' ? ' is-drop-active' : ''}`}
              >
                {dropZone?.kind === 'stageGrid' && (
                  <span className="w-grid-drop-banner" aria-hidden="true">
                    松手加入当前阶段 · {activeStage.name}
                  </span>
                )}
                {activeStage.units.map(unit => {
                  const opEntry = catalog.operatorByName.get(unit.opId);
                  const tierRoman = romanTiers[unit.tier - 1] ?? 'I';
                  const isSelected = selectedUnitOpId === unit.opId;
                  const isFlashing = flashingOpId === unit.opId;
                  const isEquipDropReady = draggingPayload?.kind === 'equip';
                  const isEquipDropActive = dropZone?.kind === 'unitCard' && dropZone.opId === unit.opId;
                  return (
                    <div
                      key={unit.opId}
                      role="button"
                      tabIndex={0}
                      data-tier={unit.tier}
                      className={`w-unit-card${unit.isCore ? ' is-core' : ''}${isSelected ? ' is-selected' : ''}${isFlashing ? ' is-flashing' : ''}${isEquipDropReady ? ' is-equip-drop-ready' : ''}${isEquipDropActive ? ' is-equip-drop-active' : ''}`}
                      onClick={() => setSelectedUnitOpId(prev => (prev === unit.opId ? null : unit.opId))}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedUnitOpId(prev => (prev === unit.opId ? null : unit.opId));
                        }
                      }}
                      onDragEnter={e => {
                        if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                        e.preventDefault();
                        e.stopPropagation();
                        activateDropZone({ kind: 'unitCard', opId: unit.opId });
                      }}
                      onDragOver={e => {
                        if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'copy';
                        activateDropZone({ kind: 'unitCard', opId: unit.opId });
                      }}
                      onDragLeave={e => {
                        if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                        e.stopPropagation();
                        scheduleLeaveDropZone('unitCard', e, unit.opId);
                      }}
                      onDrop={e => {
                        if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                        e.preventDefault();
                        e.stopPropagation();
                        const payload = extractWorkshopDragPayload(e.dataTransfer, draggingPayload, catalog);
                        if (payload?.kind === 'equip') handleMountEquipOnUnit(unit.opId, payload.name);
                        clearDragState();
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        setSelectedUnitOpId(unit.opId);
                        setContextMenu({
                          opId: unit.opId,
                          x: Math.min(e.clientX, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 180),
                          y: Math.min(e.clientY, (typeof window !== 'undefined' ? window.innerHeight : 700) - 140),
                        });
                      }}
                      title="点击选中编辑技能/核心/装备，右键打开快捷菜单"
                    >
                      {isEquipDropActive && (
                        <span className="w-drop-overlay is-cyan" aria-hidden="true">
                          松手挂载至 {unit.opId}
                        </span>
                      )}
                      <PlanAPortrait
                        name={unit.opId}
                        wrapperClassName="w-unit-portrait"
                        imgClassName="w-unit-portrait-img"
                        fallbackClassName="w-unit-portrait-fallback"
                      />
                      <div className="w-unit-card-top">
                        <span className="w-unit-scrim" aria-hidden="true" />
                        {opEntry?.isAssist && <span className="w-assist-badge">外援</span>}
                        <span className="w-tier-tag" data-tier={unit.tier}>{tierRoman}</span>
                        <div className="w-unit-top-right">
                          {unit.isCore && <span className="w-core-badge">核心</span>}
                          {formatUnitModuleLabel(unit.module) && (
                            <span className="w-mod-pill" data-mod={unit.module}>
                              {formatUnitModuleLabel(unit.module)}
                            </span>
                          )}
                          {formatUnitEliteLabel(unit.elite) && (
                            <span className="w-elite-pill" data-elite={unit.elite}>
                              {formatUnitEliteLabel(unit.elite)}
                            </span>
                          )}
                          {unit.skill > 0 && <span
                            className="w-skill-pill"
                            title={opEntry?.skillNames?.[unit.skill - 1] ?? `${unit.skill}技能`}
                          >
                            {unit.skill}技能
                          </span>}
                        </div>
                        <button
                          type="button"
                          className="w-unit-remove-btn"
                          aria-label={`移出 ${unit.opId}`}
                          title="移出本阶段"
                          onClick={e => {
                            e.stopPropagation();
                            const targetId = unit.opId;
                            applyEdit(prev => removeStageUnit(prev, activeStage.id, targetId, catalog));
                            if (selectedUnitOpId === targetId) setSelectedUnitOpId(null);
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>

                      <div className="w-unit-card-bottom">
                        <div className="w-unit-card-info">
                          <strong title={stripCardOpQuotes(unit.opId)}>{stripCardOpQuotes(unit.opId)}</strong>
                          {opEntry?.covenants.length ? (
                            <PlanACovenantPills
                              covenants={opEntry.covenants}
                              coreCovenants={catalog.coreCovenants}
                              containerClassName="w-cov-pills"
                              pillClassName="w-cov-pill"
                            />
                          ) : (
                            <span className="w-unit-covs">特约干员</span>
                          )}
                        </div>
                        {unit.equips.length > 0 && (
                          <div className="w-unit-equips">
                            {unit.equips.slice(0, 3).map(eqName => (
                              <EquipIcon
                                key={eqName}
                                trapId={equipByName.get(eqName)?.trapId}
                                name={eqName}
                                size={17}
                              />
                            ))}
                            {unit.equips.length > 3 && (
                              <small className="d-muted">+{unit.equips.length - 3}</small>
                            )}
                          </div>
                        )}
                      </div>

                      {unit.note && (
                        <div className="w-unit-note" title={stripStraightQuotes(unit.note)}>
                          {stripStraightQuotes(unit.note)}
                        </div>
                      )}
                    </div>
                  );
                })}

                <button
                  type="button"
                  className="w-add-unit-card"
                  onClick={() => openOperatorPicker('stage')}
                >
                  <UserPlus size={18} />
                  <span>{dropZone?.kind === 'stageGrid' ? '松手加入当前阶段' : '+ 添加干员'}</span>
                </button>
              </div>

              {/* Selected Unit Quick Editor Strip */}
              {selectedUnit && (
                <div className="w-unit-editor" aria-label={`编辑干员 ${selectedUnit.opId}`}>
                  <span className="w-unit-editor-name">
                    <span>{selectedUnit.opId}</span>
                  </span>

                  <div className="w-seg-group" aria-label="选择技能">
                    {([0, 1, 2, 3] as const).slice(0, 1 + (skillNames.length || 3)).map(skillIdx => {
                      const skillTitle = skillIdx === 0 ? defaultSkillTitle : skillNames[skillIdx - 1] ?? `${skillIdx}技能`;
                      return (
                        <button
                          key={skillIdx}
                          type="button"
                          className="w-seg-btn"
                          aria-pressed={selectedUnit.skill === skillIdx}
                          title={skillTitle}
                          onClick={() =>
                            applyEdit(prev =>
                              updateStageUnit(prev, activeStage.id, selectedUnit.opId, { skill: skillIdx }, catalog),
                            )
                          }
                        >
                          {skillIdx === 0 ? '默认' : `${skillIdx}技能`}
                        </button>
                      );
                    })}
                  </div>

                  <select
                    className="w-select-xs"
                    aria-label="模组配置"
                    title="局外模组配置（非默认项将自动写入一图流防翻车提示）"
                    value={selectedUnit.module ?? ''}
                    onChange={e =>
                      applyEdit(prev =>
                        updateStageUnit(
                          prev,
                          activeStage.id,
                          selectedUnit.opId,
                          { module: e.target.value as WorkshopUnitModule },
                          catalog,
                        ),
                      )
                    }
                  >
                    <option value="">模组: 默认</option>
                    <option value="none">⚠ 卸模组</option>
                    <option value="X">X 模组</option>
                    <option value="Y">Y 模组</option>
                    <option value="Δ">Δ 模组</option>
                  </select>

                  <select
                    className="w-select-xs"
                    aria-label="升阶配置"
                    title="升阶提醒（如卡普通不合精锐 / 需精锐质变）"
                    value={String(selectedUnit.elite ?? 0)}
                    onChange={e =>
                      applyEdit(prev =>
                        updateStageUnit(
                          prev,
                          activeStage.id,
                          selectedUnit.opId,
                          { elite: Number(e.target.value) as WorkshopUnitElite },
                          catalog,
                        ),
                      )
                    }
                  >
                    <option value="0">升阶: 常规</option>
                    <option value="1">⚠ 卡普通</option>
                    <option value="2">需精锐</option>
                  </select>

                  {selectedOperator?.isAssist === true && (
                    <div
                      className="w-seg-group"
                      role="group"
                      aria-label="选择自选外援等阶"
                      title="自选外援可放入第Ⅴ阶或第Ⅵ阶自选编队槽位"
                    >
                      {([5, 6] as const).map(tier => (
                        <button
                          key={tier}
                          type="button"
                          className="w-seg-btn"
                          aria-pressed={selectedUnit.tier === tier}
                          title="自选外援可放入第Ⅴ阶或第Ⅵ阶自选编队槽位"
                          onClick={() =>
                            applyEdit(prev =>
                              updateStageUnit(prev, activeStage.id, selectedUnit.opId, { tier }, catalog),
                            )
                          }
                        >
                          {tier === 5 ? 'Ⅴ阶' : 'Ⅵ阶'}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    className={`w-btn w-btn-xs${selectedUnit.isCore ? ' w-btn-primary' : ''}`}
                    aria-pressed={selectedUnit.isCore}
                    onClick={() =>
                      applyEdit(prev =>
                        updateStageUnit(
                          prev,
                          activeStage.id,
                          selectedUnit.opId,
                          { isCore: !selectedUnit.isCore },
                          catalog,
                        ),
                      )
                    }
                  >
                    {selectedUnit.isCore ? '★ 核心必选' : '设为必选核心'}
                  </button>

                  <input
                    type="text"
                    className="w-input w-unit-editor-note"
                    value={selectedUnit.note}
                    onChange={e =>
                      applyEdit(prev =>
                        updateStageUnit(
                          prev,
                          activeStage.id,
                          selectedUnit.opId,
                          { note: e.target.value },
                          catalog,
                        ),
                      )
                    }
                    placeholder="备注（如：留对子 / 对空）"
                    aria-label="干员备注"
                  />

                  <button
                    type="button"
                    className="w-btn w-btn-xs"
                    disabled={!nextStage || nextStage.units.some(u => u.opId === selectedUnit.opId)}
                    onClick={() => {
                      applyEdit(prev => copyUnitToNextStage(prev, activeStage.id, selectedUnit.opId, catalog));
                      showToast(`已复制 ${selectedUnit.opId} 到 ${nextStage?.name}`);
                    }}
                    title="复制到下一阶段"
                  >
                    <Copy size={11} />
                    <span>复制到下阶段</span>
                  </button>

                  <button
                    type="button"
                    className="w-btn w-btn-danger w-btn-xs"
                    onClick={() => {
                      const targetId = selectedUnit.opId;
                      applyEdit(prev => removeStageUnit(prev, activeStage.id, targetId, catalog));
                      setSelectedUnitOpId(null);
                    }}
                  >
                    <Trash2 size={11} />
                    <span>移出本阶段</span>
                  </button>

                  <div
                    className={`w-unit-equip-tags${draggingPayload?.kind === 'equip' ? ' is-equip-drop-ready' : ''}${dropZone?.kind === 'unitEditorEquips' ? ' is-equip-drop-active' : ''}`}
                    onDragEnter={e => {
                      if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                      e.preventDefault();
                      e.stopPropagation();
                      activateDropZone({ kind: 'unitEditorEquips' });
                    }}
                    onDragOver={e => {
                      if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'copy';
                      activateDropZone({ kind: 'unitEditorEquips' });
                    }}
                    onDragLeave={e => {
                      if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                      e.stopPropagation();
                      scheduleLeaveDropZone('unitEditorEquips', e);
                    }}
                    onDrop={e => {
                      if (getActiveDragKind(e.dataTransfer, draggingPayload) !== 'equip') return;
                      e.preventDefault();
                      e.stopPropagation();
                      const payload = extractWorkshopDragPayload(e.dataTransfer, draggingPayload, catalog);
                      if (payload?.kind === 'equip') handleMountEquipOnUnit(selectedUnit.opId, payload.name);
                      clearDragState();
                    }}
                  >
                    {dropZone?.kind === 'unitEditorEquips' && (
                      <span className="w-drop-overlay is-cyan" aria-hidden="true">
                        松手挂载至 {selectedUnit.opId}
                      </span>
                    )}
                    <span className="d-muted" style={{ fontSize: 11 }}>已挂装备：</span>
                    {selectedUnit.equips.map(eqName => (
                      <button
                        key={eqName}
                        type="button"
                        className="w-equip-chip"
                        onClick={() =>
                          applyEdit(prev =>
                            toggleEquipOnUnit(prev, activeStage.id, selectedUnit.opId, eqName, catalog),
                          )
                        }
                        title={`点击卸下 ${eqName}`}
                      >
                        <EquipIcon trapId={equipByName.get(eqName)?.trapId} name={eqName} size={16} />
                        <span>{eqName}</span>
                        <X size={10} />
                      </button>
                    ))}
                    <button
                      type="button"
                      className="w-btn w-btn-cyan w-btn-xs"
                      onClick={openEquipPicker}
                    >
                      + 选择装备
                    </button>
                  </div>
                </div>
              )}

              {/* Bottom 2 Tactical Brief Input Cards */}
              <div className="w-brief-grid">
                <section className="w-brief-card">
                  <div className="w-brief-card-head">
                    <h3>目标盟约与阶段操作</h3>
                    <small>首行自动同步给右侧「推导」回合</small>
                  </div>
                  <textarea
                    className="w-textarea"
                    rows={3}
                    value={activeStage.stageNote}
                    onChange={e =>
                      applyEdit(prev =>
                        updateStageMeta(prev, activeStage.id, { stageNote: e.target.value }),
                      )
                    }
                    placeholder="首行：本阶段核心回合指令（如：保血量拿对子，有余钱升二本）&#10;换行可补充详细运营要点…"
                  />
                </section>

                <section className="w-brief-card">
                  <div className="w-brief-card-head">
                    <h3>核心装备与技能说明</h3>
                    <small>写入跟打配装提示</small>
                  </div>
                  <textarea
                    className="w-textarea"
                    rows={3}
                    value={activeStage.gearNote}
                    onChange={e =>
                      applyEdit(prev =>
                        updateStageMeta(prev, activeStage.id, { gearNote: e.target.value }),
                      )
                    }
                    placeholder="填写本阶段关键装备去向、转职优先级或技能切换时机…"
                  />
                </section>
              </div>
            </div>

            {/* Right Panel: 全回合轴 | 打法与出装 */}
            <aside className="w-side-panel" aria-label="回合轴与构筑总览">
              <div className="w-side-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sideTab === 'rounds'}
                  className="w-side-tab"
                  onClick={() => setSideTab('rounds')}
                >
                  全回合轴 (R1–R15)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sideTab === 'summary'}
                  className="w-side-tab"
                  onClick={() => setSideTab('summary')}
                >
                  打法与出装
                </button>
              </div>

              <div className="w-side-scroll w-scroll">
                {sideTab === 'rounds' ? (
                  <div className="w-round-list">
                  {lineup.rounds.map(r => {
                    const inActiveStage =
                      r.round >= activeStage.startRound && r.round <= activeStage.endRound;
                    const isR1Focus = r.round === 1 && highlightTarget === 'r1';
                    return (
                      <div
                        key={r.round}
                        className={`w-round-row${inActiveStage ? ' is-in-stage' : ''}${isR1Focus ? ' w-highlight-pulse' : ''}`}
                      >
                        <span className="w-round-num">R{r.round}</span>
                        <select
                          className="w-select w-round-level"
                          aria-label={`R${r.round} 推荐本数`}
                          value={r.level}
                          onChange={e =>
                            applyEdit(prev =>
                              updateWorkshopRound(prev, r.round, { level: Number(e.target.value) }),
                            )
                          }
                        >
                          {SHOP_LEVELS.map(lv => (
                            <option key={lv} value={lv}>{lv}本</option>
                          ))}
                        </select>
                        <input
                          ref={r.round === 1 ? r1InputRef : undefined}
                          type="text"
                          className="w-input w-round-input"
                          value={r.instruction}
                          onChange={e =>
                            applyEdit(prev =>
                              updateWorkshopRound(prev, r.round, { instruction: e.target.value }),
                            )
                          }
                          placeholder={r.round === 1 ? '必填：R1 开局指令' : '同步阶段首行，或手动覆盖'}
                          aria-label={`R${r.round} 回合指令`}
                        />
                        <div className="w-round-status">
                          <span className={`w-mode-badge ${r.isManual ? 'is-manual' : 'is-derived'}`}>
                            {r.isManual ? '手动' : '推导'}
                          </span>
                          {r.isManual ? (
                            <button
                              type="button"
                              className="w-round-reset"
                              onClick={() =>
                                applyEdit(prev => resetWorkshopRoundToDerived(prev, r.round))
                              }
                              title="恢复为所属阶段首行自动推导"
                              aria-label={`恢复 R${r.round} 为阶段推导`}
                            >
                              <RotateCcw size={11} />
                            </button>
                          ) : (
                            <span className="w-round-reset-spacer" aria-hidden="true" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                  </div>
                ) : (
                  <div className="w-summary-form">
                    <div className="w-summary-field">
                      <label htmlFor="w-sum-build">构筑核心</label>
                      <textarea
                        id="w-sum-build"
                        className="w-textarea"
                        rows={3}
                        value={lineup.summary.build}
                        onChange={e =>
                          applyEdit(prev => ({
                            ...prev,
                            summary: { ...prev.summary, build: e.target.value },
                          }))
                        }
                        placeholder="一句话概括核心思路、终局阵容构成与强弱势期…"
                      />
                    </div>
                    <div className="w-summary-field">
                      <label htmlFor="w-sum-tempo">节奏运营</label>
                      <textarea
                        id="w-sum-tempo"
                        className="w-textarea"
                        rows={2}
                        value={lineup.summary.tempo}
                        onChange={e =>
                          applyEdit(prev => ({
                            ...prev,
                            summary: { ...prev.summary, tempo: e.target.value },
                          }))
                        }
                        placeholder="如：R2 升二保连胜，R6 升四找核心…"
                      />
                    </div>
                    <div className="w-summary-field">
                      <label htmlFor="w-sum-gear">核心出装</label>
                      <textarea
                        id="w-sum-gear"
                        className="w-textarea"
                        rows={3}
                        value={lineup.summary.gear}
                        onChange={e =>
                          applyEdit(prev => ({
                            ...prev,
                            summary: { ...prev.summary, gear: e.target.value },
                          }))
                        }
                        placeholder="每行一条装备建议（如：维式重锤优先给主C）…"
                      />
                    </div>
                    <div className="w-summary-field">
                      <label htmlFor="w-sum-strat-note">策略家补充说明（选填）</label>
                      <textarea
                        id="w-sum-strat-note"
                        className="w-textarea"
                        rows={2}
                        value={lineup.strategistNote}
                        onChange={e =>
                          applyEdit(prev => ({ ...prev, strategistNote: e.target.value }))
                        }
                        placeholder="开局策略选牌或替代策略建议…"
                      />
                    </div>
                    <div className="w-summary-field">
                      <label>
                        封面干员 · 最多 5 名（默认末段前 5）
                        {Boolean(lineup.coverOps?.length) && (
                          <button
                            type="button"
                            className="w-btn w-btn-ghost w-btn-xs"
                            style={{ marginLeft: 8 }}
                            onClick={() => applyEdit(prev => ({ ...prev, coverOps: undefined }))}
                          >
                            恢复默认
                          </button>
                        )}
                      </label>
                      <div className="w-op-avatar-grid">
                        {deployablePool.map(opName => {
                          const active = (lineup.coverOps ?? []).includes(opName);
                          const avatarUrl = getPrimaryOperatorAvatar(opName);
                          const tierRoman = unitTiers.get(opName) ?? catalog.operatorByName.get(opName)?.tierRoman;
                          return (
                            <button
                              key={opName}
                              type="button"
                              className="w-op-avatar-pick"
                              data-tier={tierRoman}
                              aria-pressed={active}
                              aria-label={opName}
                              title={opName}
                              onClick={() => toggleCoverOp(opName)}
                            >
                              {avatarUrl ? (
                                <img src={avatarUrl} alt={opName} loading="lazy" decoding="async" />
                              ) : (
                                <span className="w-op-avatar-fallback">{opName.slice(0, 1)}</span>
                              )}
                              {active && (
                                <span className="w-op-avatar-check" aria-hidden="true">
                                  <Check size={9} />
                                </span>
                              )}
                            </button>
                          );
                        })}
                        {deployablePool.length === 0 && (
                          <span className="d-muted">先在左侧阶段加入干员</span>
                        )}
                      </div>
                    </div>

                    {(() => {
                      const effectivePolicy = resolveEffectiveBanPolicy(previewReadyLineup);
                      const alliancePool = previewReadyLineup.alliances;
                      const updatePolicy = (patch: Partial<typeof effectivePolicy>) =>
                        applyEdit(prev => ({
                          ...prev,
                          banPolicy: { ...effectivePolicy, ...patch },
                        }));
                      return (
                        <div className="w-ban-policy-box">
                          <div className="w-ban-policy-head">
                            <strong>防 Ban 核心配置</strong>
                            {lineup.banPolicy && (
                              <button
                                type="button"
                                className="w-btn w-btn-ghost w-btn-xs"
                                onClick={() => applyEdit(prev => ({ ...prev, banPolicy: undefined }))}
                              >
                                恢复默认
                              </button>
                            )}
                          </div>

                          <label className="w-ban-policy-toggle">
                            <input
                              type="checkbox"
                              checked={effectivePolicy.strictCoreOnly}
                              onChange={e => updatePolicy({ strictCoreOnly: e.target.checked })}
                            />
                            <span>仅按核心条件判 Ban（关则全部盟约展示并参与扣分）</span>
                          </label>

                          <div className="w-summary-field">
                            <label>必留干员 · 悬停看名（联动其核心盟约）</label>
                            <div className="w-op-avatar-grid">
                              {deployablePool.map(opName => {
                                const active = effectivePolicy.criticalOperators.includes(opName);
                                const avatarUrl = getPrimaryOperatorAvatar(opName);
                                const tierRoman = unitTiers.get(opName) ?? catalog.operatorByName.get(opName)?.tierRoman;
                                return (
                                  <button
                                    key={opName}
                                    type="button"
                                    className="w-op-avatar-pick"
                                    data-tier={tierRoman}
                                    aria-pressed={active}
                                    aria-label={opName}
                                    title={opName}
                                    onClick={() =>
                                      updatePolicy({
                                        criticalOperators: active
                                          ? effectivePolicy.criticalOperators.filter(n => n !== opName)
                                          : [...effectivePolicy.criticalOperators, opName],
                                      })
                                    }
                                  >
                                    {avatarUrl ? (
                                      <img src={avatarUrl} alt={opName} loading="lazy" decoding="async" />
                                    ) : (
                                      <span className="w-op-avatar-fallback">{opName.slice(0, 1)}</span>
                                    )}
                                    {active && (
                                      <span className="w-op-avatar-check" aria-hidden="true">
                                        <Check size={9} />
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                              {deployablePool.length === 0 && (
                                <span className="d-muted">先在左侧阶段加入干员</span>
                              )}
                            </div>
                          </div>

                          <div className="w-summary-field">
                            <label>核心与卡片盟约 · 最多 5 项</label>
                            <div className="w-cover-ops-grid">
                              {alliancePool.map(a => {
                                const active = effectivePolicy.coreCovenants.includes(a.name);
                                return (
                                  <button
                                    key={a.name}
                                    type="button"
                                    className="w-cover-op-btn"
                                    aria-pressed={active}
                                    onClick={() => {
                                      if (active) {
                                        updatePolicy({
                                          coreCovenants: effectivePolicy.coreCovenants.filter(n => n !== a.name),
                                        });
                                        return;
                                      }
                                      if (effectivePolicy.coreCovenants.length >= 5) {
                                        showToast('核心与卡片盟约最多勾选 5 项', 'warn');
                                        return;
                                      }
                                      updatePolicy({
                                        coreCovenants: [...effectivePolicy.coreCovenants, a.name],
                                      });
                                    }}
                                  >
                                    {active && <Check size={10} />}
                                    <span>{a.count}{a.name}{a.required ? '·刚需' : ''}</span>
                                  </button>
                                );
                              })}
                              {alliancePool.length === 0 && (
                                <span className="d-muted">先加入干员生成阶段盟约</span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </aside>
          </div>

          {/* Bottom OP.GG-style Collapsible Card Drawer */}
          <section
            className={`w-drawer${drawerOpen ? '' : ' is-collapsed'}`}
            aria-label="干员与装备选卡抽屉"
          >
            <div className="w-drawer-head">
              <div className="w-drawer-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'operators'}
                  className="w-drawer-tab"
                  onClick={() => {
                    setDrawerTab('operators');
                    setDrawerOpen(true);
                  }}
                >
                  干员库 ({activeOperators.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'equips'}
                  className="w-drawer-tab"
                  onClick={() => {
                    setDrawerTab('equips');
                    setDrawerOpen(true);
                  }}
                >
                  装备库 ({catalog.equips.length})
                </button>
              </div>

              <div className="w-drawer-head-right">
                {drawerTab === 'operators' ? (
                  <>
                    <div className="w-seg-group" aria-label="底部选卡点击投放目标">
                      <button
                        type="button"
                        className="w-seg-btn"
                        aria-pressed={addTarget === 'stage'}
                        onClick={() => setAddTarget('stage')}
                      >
                        加入阶段
                      </button>
                      <button
                        type="button"
                        className="w-seg-btn"
                        aria-pressed={addTarget === 'prep'}
                        onClick={() => setAddTarget('prep')}
                      >
                        加入整备区
                      </button>
                    </div>
                    <span className="w-drawer-hint">
                      {addTarget === 'prep'
                        ? '点击或左键拖入整备区 · 滚轮或右键拖动翻页'
                        : `点击或左键拖入「${activeStage.name}」· 滚轮或右键拖动翻页`}
                    </span>
                  </>
                ) : (
                  <span className="w-drawer-hint">
                    {selectedUnit
                      ? `点击或拖至 ${selectedUnit.opId} · 滚轮或右键拖动翻页`
                      : '左键拖至干员卡或先选干员 · 滚轮或右键拖动翻页'}
                  </span>
                )}
                <button
                  type="button"
                  className="w-btn w-btn-ghost w-btn-xs"
                  aria-expanded={drawerOpen}
                  onClick={() => setDrawerOpen(v => !v)}
                >
                  {drawerOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                  <span>{drawerOpen ? '折叠抽屉' : '展开选卡池'}</span>
                </button>
              </div>
            </div>

            {drawerOpen && drawerTab === 'operators' && (
              <>
                <div className="w-drawer-filters">
                  <OperatorTierButtons label="干员等阶筛选" value={opTierFilter} onChange={setOpTierFilter} />

                  <select
                    className="w-select"
                    aria-label="核心盟约筛选"
                    value={opCoreCov}
                    onChange={e => setOpCoreCov(e.target.value)}
                  >
                    <option value="">核心盟约：全部</option>
                    {catalog.coreCovenants.map(cov => (
                      <option key={cov} value={cov}>{cov}</option>
                    ))}
                  </select>

                  <select
                    className="w-select"
                    aria-label="附加盟约筛选"
                    value={opSubCov}
                    onChange={e => setOpSubCov(e.target.value)}
                  >
                    <option value="">附加盟约：全部</option>
                    {catalog.subCovenants.map(cov => (
                      <option key={cov} value={cov}>{cov}</option>
                    ))}
                  </select>

                  <div className="w-drawer-search">
                    <Search size={13} />
                    <input
                      ref={opSearchInputRef}
                      type="text"
                      className="w-input"
                      value={opQuery}
                      onChange={e => setOpQuery(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && filteredOperators[0]) {
                          e.preventDefault();
                          handlePickOperator(filteredOperators[0]);
                          setOpQuery('');
                        }
                      }}
                      placeholder="搜干员（中文/拼音/首字母/俗称，如火陈、ew）"
                      aria-label="搜索干员"
                    />
                  </div>

                  {(opTierFilter !== undefined || opCoreCov || opSubCov || opQuery) && (
                    <button
                      type="button"
                      className="w-btn w-btn-ghost w-btn-xs"
                      onClick={() => {
                        setOpTierFilter(undefined);
                        setOpCoreCov('');
                        setOpSubCov('');
                        setOpQuery('');
                      }}
                    >
                      重置
                    </button>
                  )}
                </div>

                <div
                  ref={opDrawerGridDragRef}
                  className="w-drawer-grid w-scroll w-drag-scroll"
                  role="list"
                  aria-label="可选干员列表"
                  onScroll={handleOpPoolScroll}
                >
                  {visiblePoolOperators.map(op => {
                    const isInTarget = addTarget === 'prep' ? prepZoneSet.has(op.name) : stageUnitOpIds.has(op.name);
                    const isDragging = draggingPayload?.kind === 'operator' && draggingPayload.name === op.name;
                    return (
                      <WorkshopPoolOperatorCard
                        key={op.name}
                        op={op}
                        coreCovenants={catalog.coreCovenants}
                        isInTarget={isInTarget}
                        isDragging={isDragging}
                        onPick={handlePickOperator}
                        onDragStartOp={handleDragStartOperator}
                        onDragEnd={clearDragState}
                      />
                    );
                  })}
                  {visiblePoolOperators.length < filteredOperators.length && (
                    <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
                      <button
                        type="button"
                        className="w-btn w-btn-ghost w-btn-xs"
                        onClick={() => setOpPoolLimit(prev => Math.min(filteredOperators.length, prev + 64))}
                      >
                        加载更多干员（已显示 {visiblePoolOperators.length} / {filteredOperators.length}）
                      </button>
                    </div>
                  )}
                  {filteredOperators.length === 0 && (
                    <div className="d-muted" style={{ gridColumn: '1 / -1', padding: 14, textAlign: 'center' }}>
                      没有匹配的干员，试试清空筛选条件
                    </div>
                  )}
                </div>
              </>
            )}

            {drawerOpen && drawerTab === 'equips' && (
              <>
                <div className="w-drawer-filters">
                  <div className="w-seg-group" aria-label="装备分类筛选">
                    {(['全部', '转职装备', '核心装备'] as const).map(cat => (
                      <button
                        key={cat}
                        type="button"
                        className="w-seg-btn"
                        aria-pressed={equipCategoryFilter === cat}
                        onClick={() => setEquipCategoryFilter(cat)}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>

                  <div className="w-drawer-search">
                    <Search size={13} />
                    <input
                      type="text"
                      className="w-input"
                      value={equipQuery}
                      onChange={e => setEquipQuery(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && filteredEquips[0]) {
                          e.preventDefault();
                          handleToggleEquip(filteredEquips[0]);
                          setEquipQuery('');
                        }
                      }}
                      placeholder="搜装备名称 / 转职盟约 / 效果…"
                      aria-label="搜索装备"
                    />
                  </div>
                </div>

                <div ref={equipDrawerGridDragRef} className="w-drawer-grid is-equips w-scroll w-drag-scroll" role="list" aria-label="可选装备列表">
                  {filteredEquips.map(eq => {
                    const equipped = selectedUnitEquipSet.has(eq.name);
                    const isDragging = draggingPayload?.kind === 'equip' && draggingPayload.name === eq.name;
                    return (
                      <WorkshopPoolEquipCard
                        key={eq.id}
                        eq={eq}
                        equipped={equipped}
                        isDragging={isDragging}
                        onToggle={handleToggleEquip}
                        onDragStartEquip={handleDragStartEquip}
                        onDragEnd={clearDragState}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* 3. View 2: Official Battlefield Full Map Final Placements */}
      {subView === 'maps' && activeMap && (
        <div className="w-maps-body">
          {/* Left Map Group List */}
          <aside ref={mapsSidebarDragRef} className="w-maps-sidebar w-scroll w-drag-scroll" aria-label="地图列表">
            <div className="w-map-group-title">
              <span>官方战场</span>
              <span>{bossMaps.length}</span>
            </div>
            <div className="w-map-list">
              {bossMaps.map(m => {
                const placedSet = new Set(
                  (lineup.mapPositions[m.id] ?? []).flatMap(f => f.placements.map(p => p.opId)),
                );
                return (
                  <button
                    key={m.id}
                    type="button"
                    className="w-map-item"
                    aria-selected={m.id === activeMap.id}
                    onClick={() => selectWorkshopMap(m.id)}
                    title={m.name}
                  >
                    <img src={m.imageUrl} alt="" draggable={false} />
                    <div className="w-map-item-info">
                      <small>{m.region}</small>
                      <strong>{m.shortName}</strong>
                    </div>
                    <span className={`w-map-badge ${placedSet.size > 0 ? 'is-set' : 'is-unset'}`}>
                      {placedSet.size > 0 ? `✓ ${placedSet.size}人` : '未配'}
                    </span>
                  </button>
                );
              })}
            </div>

            {normalMaps.length > 0 && (
              <details>
                <summary className="w-map-group-title" style={{ cursor: 'pointer' }}>
                  <span>常规场地</span>
                  <span>{normalMaps.length}</span>
                </summary>
                <div className="w-map-list" style={{ marginTop: 5 }}>
                  {normalMaps.map(m => {
                    const placedSet = new Set(
                      (lineup.mapPositions[m.id] ?? []).flatMap(f => f.placements.map(p => p.opId)),
                    );
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className="w-map-item"
                        aria-selected={m.id === activeMap.id}
                        onClick={() => selectWorkshopMap(m.id)}
                      >
                        <img src={m.imageUrl} alt="" draggable={false} />
                        <div className="w-map-item-info">
                          <small>{m.region}</small>
                          <strong>{m.shortName}</strong>
                        </div>
                        <span className={`w-map-badge ${placedSet.size > 0 ? 'is-set' : 'is-unset'}`}>
                          {placedSet.size > 0 ? `✓ ${placedSet.size}人` : '未配'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </details>
            )}

            <div className="w-map-copy-box">
              <label htmlFor="w-copy-target-map">将当前阵型复制到其他地图</label>
              <div className="w-map-copy-row">
                <select
                  id="w-copy-target-map"
                  className="w-select"
                  value={copyTargetMapId}
                  onChange={e => setCopyTargetMapId(e.target.value)}
                >
                  {otherCopyMaps.map(m => (
                    <option key={m.id} value={m.id}>
                      {m.region} · {m.shortName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="w-btn w-btn-xs"
                  disabled={!activeFormation || !copyTargetMapId}
                  onClick={handleCopyFormation}
                >
                  <Copy size={11} />
                  <span>复制</span>
                </button>
              </div>
            </div>
          </aside>

          {/* Right Interactive Tactical Board */}
          <div
            className="w-maps-workspace"
            onClickCapture={e => {
              if (suppressNextMapClickRef.current) {
                suppressNextMapClickRef.current = false;
                e.preventDefault();
                e.stopPropagation();
              }
            }}
          >
            {aegirActive && (
              <div className="w-aegir-banner">
                <span>检测到阿戈尔体系 · 建议配置换位阵型</span>
                <button
                  type="button"
                  className="w-btn w-btn-cyan w-btn-xs"
                  disabled={activeMapFormations.length >= 3}
                  onClick={handleGenerateAegirSwap}
                  title={activeMapFormations.length >= 3 ? '当前地图变阵已达 3 套上限' : '复制主阵型并自动交换阿戈尔与邻位坐标'}
                >
                  <Plus size={12} />
                  <span>一键生成换位阵型</span>
                </button>
              </div>
            )}

            {activeFormation && (
              <div className="w-formation-bar">
                <div className="w-formation-tabs" role="tablist" aria-label="当前地图变阵">
                  {activeMapFormations.map(f => (
                    <button
                      key={f.formationId}
                      type="button"
                      role="tab"
                      aria-selected={f.formationId === activeFormation.formationId}
                      className="w-formation-tab"
                      onClick={() => setActiveFormationId(f.formationId)}
                    >
                      {f.name} ({f.placements.length})
                    </button>
                  ))}
                  {activeMapFormations.length < 3 && (
                    <button
                      type="button"
                      className="w-btn w-btn-xs"
                      onClick={() => {
                        const next = addMapFormation(lineup, activeMap.id);
                        const created = (next.mapPositions[activeMap.id] ?? []).at(-1);
                        applyEdit(() => next);
                        if (created) setActiveFormationId(created.formationId);
                      }}
                    >
                      <Plus size={11} />
                      <span>新增变阵</span>
                    </button>
                  )}
                </div>

                <div className="w-formation-meta">
                  <input
                    type="text"
                    className="w-input"
                    style={{ width: 112 }}
                    value={activeFormation.name}
                    onChange={e =>
                      applyEdit(prev =>
                        updateMapFormationMeta(prev, activeMap.id, activeFormation.formationId, {
                          name: e.target.value,
                        }),
                      )
                    }
                    placeholder="阵型名称"
                    aria-label="阵型名称"
                  />
                  <input
                    type="text"
                    className="w-input"
                    style={{ flex: '1 1 150px', minWidth: 120 }}
                    value={activeFormation.condition}
                    onChange={e =>
                      applyEdit(prev =>
                        updateMapFormationMeta(prev, activeMap.id, activeFormation.formationId, {
                          condition: e.target.value,
                        }),
                      )
                    }
                    placeholder="触发条件备注（如：Boss 2阶段换位）"
                    aria-label="变阵触发条件"
                  />
                  <button
                    type="button"
                    className="w-btn w-btn-danger w-btn-xs"
                    disabled={activeMapFormations.length <= 1}
                    onClick={() => {
                      const remaining = activeMapFormations.filter(
                        f => f.formationId !== activeFormation.formationId,
                      );
                      applyEdit(prev =>
                        removeMapFormation(prev, activeMap.id, activeFormation.formationId),
                      );
                      setActiveFormationId(remaining[0]?.formationId ?? '');
                    }}
                    title="至少保留 1 套阵型"
                  >
                    <Trash2 size={11} />
                    <span>删除</span>
                  </button>
                </div>
              </div>
            )}

            <div className="w-map-legend">
              <span>{activeMap.name}</span>
              <span>
                {aimingMapOpId
                  ? `正在为「${aimingMapOpId}」定朝向 · 滑向或点击 ↑→↓← 锁定朝向 · Esc 收起`
                  : selectedMapOpId
                    ? `已选「${selectedMapOpId}」· 点击任意可部署格放置并定朝向`
                    : '按住拖小人落格（或轻点选中再点格）· 单击已部署干员调朝向轮盘 · 右键或点 × 撤下'}
              </span>
            </div>

            {activeFormation && (
              <div ref={mapBoardDragRef} className="w-map-board-wrap w-scroll w-drag-scroll">
                <TacticalBoard25D
                  map={activeMap}
                  placements={activeFormation.placements}
                  catalog={catalog}
                  unitTiers={unitTiers}
                  interactive={true}
                  selectedOpId={selectedMapOpId}
                  aimingOpId={aimingMapOpId}
                  draggingOpId={mapDragState?.opId ?? null}
                  hoverTile={hoverMapTile}
                  onTileClick={(x, y, tileKind, placement) => {
                    if (!isTileDeployable(tileKind)) return;
                    if (selectedMapOpId && selectedMapOpId !== placement?.opId) {
                      handlePlaceOnMap(selectedMapOpId, x, y);
                      return;
                    }
                    if (placement) {
                      setSelectedMapOpId(null);
                      setAimingMapOpId(prev => (prev === placement.opId ? null : placement.opId));
                    }
                  }}
                  onTileContextMenu={(_x, _y, placement) => {
                    if (placement) handleRemoveMapUnit(placement.opId);
                  }}
                  onUnitPointerDown={(opId, _x, _y, e) => startMapOperatorDrag(opId, e)}
                  onSetDirection={handleSetMapUnitDirection}
                  onRemoveUnit={handleRemoveMapUnit}
                  onCloseAiming={() => setAimingMapOpId(null)}
                  ariaLabel={`${activeMap.name} 官方战场站位图`}
                />
              </div>
            )}

            {/* Bottom Deployable Operators Tray */}
            <div ref={mapTrayDragRef} className="w-map-tray w-scroll w-drag-scroll" aria-label="本阵容待部署干员">
              <span className="w-tray-title">本阵容待部署干员 ({deployablePool.length})</span>
              {deployablePool.map(opName => {
                const placed = activeFormation?.placements.find(p => p.opId === opName);
                const selected = selectedMapOpId === opName;
                const isDraggingThis = mapDragState?.opId === opName;
                return (
                  <button
                    key={opName}
                    type="button"
                    className={`w-tray-chip${isDraggingThis ? ' is-dragging' : ''}`}
                    data-map-draggable="true"
                    aria-pressed={selected}
                    draggable={false}
                    onDragStart={e => e.preventDefault()}
                    onPointerDownCapture={e => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      startMapOperatorDrag(opName, e);
                    }}
                    onClick={() => {
                      setAimingMapOpId(null);
                      setSelectedMapOpId(prev => (prev === opName ? null : opName));
                    }}
                    title={placed ? `${opName} 已部署（第 ${placed.order} 顺位），按住拖小人可挪位` : `按住拖小人至棋盘可部署格，或轻点后点击格子放置`}
                  >
                    <span className="w-avatar-xs">
                      <OperatorAvatar name={opName} size="sm" showName={false} showTier={false} />
                    </span>
                    <span>{opName}</span>
                    {placed && (
                      <span className="w-tray-placed-tag">已在阵 {formatOrderCircle(placed.order)}</span>
                    )}
                  </button>
                );
              })}
              {deployablePool.length === 0 && (
                <span className="d-muted">请先在「① 阶段与回合配置」中加入上阵或整备区干员</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Drag Ghost for View 2 Operator Drag-to-Place */}
      {subView === 'maps' && dragGhostInfo && (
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

      {/* Right-click Context Menu for Stage Units */}
      {contextMenu && contextMenuUnit && activeStage && (
        <div
          className="w-ctx-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={e => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="w-menu-item"
            onClick={() => {
              applyEdit(prev =>
                updateStageUnit(
                  prev,
                  activeStage.id,
                  contextMenuUnit.opId,
                  { isCore: !contextMenuUnit.isCore },
                  catalog,
                ),
              );
              setContextMenu(null);
            }}
          >
            <span>{contextMenuUnit.isCore ? '取消核心必选' : '设为核心必选'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="w-menu-item"
            disabled={!nextStage || nextStage.units.some(u => u.opId === contextMenuUnit.opId)}
            onClick={() => {
              applyEdit(prev => copyUnitToNextStage(prev, activeStage.id, contextMenuUnit.opId, catalog));
              setContextMenu(null);
              showToast(`已复制到 ${nextStage?.name}`);
            }}
          >
            <span>复制到下一阶段</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="w-menu-item is-danger"
            onClick={() => {
              const target = contextMenuUnit.opId;
              applyEdit(prev => removeStageUnit(prev, activeStage.id, target, catalog));
              if (selectedUnitOpId === target) setSelectedUnitOpId(null);
              setContextMenu(null);
            }}
          >
            <span>移出本阶段</span>
          </button>
        </div>
      )}

      {/* Lightweight Toast — render at most one toast across outer canvas & open modals */}
      {toastHost === 'outer' && floatingToastNode}

      {/* Modals */}
      {dialog === 'savedLibrary' && (
        <DesktopDialog
          key="savedLibrary"
          title={`本地已保存自建阵容 (${savedLineups.length})`}
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack">
            {savedLineups.length === 0 ? (
              <p className="d-muted">暂无本地保存的阵容。完成创作后点击右上角「校验并保存」即可存入此处。</p>
            ) : (
              <div ref={savedListDragRef} className="w-template-list w-scroll w-drag-scroll">
                {savedLineups.map(item => (
                  <div key={item.id} className="w-template-card">
                    <div className="w-template-card-head">
                      <strong>{stripStraightQuotes(item.title || '未命名阵容')}</strong>
                      <span className="w-custom-badge">{item.category}</span>
                    </div>
                    <small>
                      {stripStraightQuotes(item.strategist || '无指定策略家')} · {item.stages.length} 阶段 · 更新于 {formatHHMM(item.updatedAt) || '近期'}
                    </small>
                    <div className="w-modal-actions" style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="w-btn w-btn-primary w-btn-xs"
                        onClick={() => {
                          loadLineupIntoEditor(item, `已载入「${item.title}」`);
                          setDialog(null);
                        }}
                      >
                        载入编辑
                      </button>
                      <button
                        type="button"
                        className="w-btn w-btn-danger w-btn-xs"
                        onClick={() => handleDeleteSaved(item.id)}
                      >
                        {confirmDeleteId === item.id ? '确认删除？' : '删除'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {toastHost === 'savedLibrary' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'officialTemplates' && (
        <DesktopDialog
          key="officialTemplates"
          title="从模板 / 序列 I 阵容创建"
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack w-dialog-preview">
            <div className="w-modal-actions">
              <div className="w-drawer-search" style={{ flex: 1 }}>
                <Search size={13} />
                <input
                  type="text"
                  className="w-input"
                  value={templateQuery}
                  onChange={e => setTemplateQuery(e.target.value)}
                  placeholder="搜索默认模板、序列 I 社区阵容名称、策略家、盟约…"
                />
              </div>
              <div className="w-seg-group">
                {(['全部', ...CATEGORIES] as const).map(diff => (
                  <button
                    key={diff}
                    type="button"
                    className="w-seg-btn"
                    aria-pressed={templateDiffFilter === diff}
                    onClick={() => setTemplateDiffFilter(diff)}
                  >
                    {diff}
                  </button>
                ))}
              </div>
            </div>

            {showDefaultTemplate && defaultTemplateComp && (
              <div className="w-template-section">
                <div className="w-template-section-head">
                  <span>官方示范模板</span>
                  <small>固定 1 套 · 仅作排版与节奏参照</small>
                </div>
                <button
                  type="button"
                  className="w-template-card is-default"
                  onClick={() => {
                    const cloned = metaCompGuideToWorkshopLineup(defaultTemplateComp, catalog, {
                      targetSeasonId: CURRENT_SEASON_ID,
                      titleOverride: DEFAULT_WORKSHOP_TEMPLATE_TITLE,
                    });
                    loadLineupIntoEditor(cloned, `已套用「${DEFAULT_WORKSHOP_TEMPLATE_TITLE}」（序列 I）`);
                    setDialog(null);
                  }}
                >
                  <div className="w-template-card-head">
                    <strong>{DEFAULT_WORKSHOP_TEMPLATE_TITLE}</strong>
                    <div className="w-inline" style={{ gap: 5 }}>
                      <span className="w-custom-badge">官方模板</span>
                      <span className="w-mode-badge is-derived">{defaultTemplateComp.difficulty}</span>
                    </div>
                  </div>
                  <small>官方排版与节奏示范 · 套用后默认创建为序列 I</small>
                  <small>{stripStraightQuotes(defaultTemplateComp.strategist || '通用策略')} · {defaultTemplateComp.phases.length} 阶段</small>
                </button>
              </div>
            )}

            <div className="w-template-section">
              <div className="w-template-section-head">
                <span>序列 I 最新社区阵容 ({seq1PlazaComps.length})</span>
                <small>仅展示序列 I 当前赛季阵容</small>
              </div>
              <div ref={officialTemplatesListDragRef} className="w-template-list w-scroll w-drag-scroll">
                {seq1PlazaComps.length === 0 ? (
                  <p className="w-template-empty-hint" style={{ gridColumn: '1 / -1' }}>
                    当前序列 I 暂无社区公开阵容，可直接套用上方默认模板或新建空白创作
                  </p>
                ) : filteredSeq1Templates.length === 0 ? (
                  <p className="w-template-empty-hint" style={{ gridColumn: '1 / -1' }}>
                    无匹配的序列 I 社区阵容，试试调整搜索词或难度筛选
                  </p>
                ) : (
                  filteredSeq1Templates.map(comp => (
                    <button
                      key={comp.id}
                      type="button"
                      className="w-template-card"
                      onClick={() => {
                        const cloned = metaCompGuideToWorkshopLineup(comp, catalog, {
                          targetSeasonId: CURRENT_SEASON_ID,
                        });
                        loadLineupIntoEditor(cloned, `已套用序列 I 阵容「${comp.title}」`);
                        setDialog(null);
                      }}
                    >
                      <div className="w-template-card-head">
                        <strong>{stripStraightQuotes(comp.title)}</strong>
                        <span className="w-mode-badge is-derived">{comp.difficulty}</span>
                      </div>
                      <small>{comp.covenants.map(stripStraightQuotes).join(' · ')}</small>
                      <small>{stripStraightQuotes(comp.strategist || '通用策略')} · {comp.phases.length} 阶段</small>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
          {toastHost === 'officialTemplates' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'importJson' && (
        <DesktopDialog
          key="importJson"
          title="导入分享码 / 阵容 JSON"
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack">
            <div className="w-modal-actions">
              <input
                ref={importFileInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={e => handleImportFile(e.target.files?.[0])}
              />
              <button
                type="button"
                className="w-btn"
                onClick={() => importFileInputRef.current?.click()}
              >
                <Upload size={13} />
                <span>选择本地 .json 文件</span>
              </button>
              <span className="d-muted">支持直接粘贴群聊 PRTS# 短分享码、旧版 PRTS1- 离线码整段文本，或完整阵容 JSON</span>
            </div>
            <textarea
              className="w-textarea"
              rows={9}
              value={importText}
              onChange={e => {
                setImportText(e.target.value);
                setImportError('');
              }}
              placeholder='在此粘贴群聊分享码（如 PRTS#XXXXXXXX 或 PRTS1-... ）或 {"schemaVersion": 1, ...} 阵容 JSON'
            />
            {importError && (
              <p role="alert" style={{ color: '#ff8f89', margin: 0 }}>{importError}</p>
            )}
            <div className="w-modal-actions">
              <button
                type="button"
                className="w-btn w-btn-primary"
                disabled={!importText.trim()}
                onClick={() => void handleImportSubmit()}
              >
                解析并载入工坊
              </button>
              <button type="button" className="w-btn" onClick={() => setDialog(null)}>
                取消
              </button>
            </div>
          </div>
          {toastHost === 'importJson' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'copyShare' && (
        <DesktopDialog
          key="copyShare"
          title="复制阵容分享码"
          onClose={() => setDialog(null)}
        >
          <div className="w-modal-stack">
            <p className="w-copy-share-hint">
              {copyShareMode === 'short'
                ? '剪贴板写入受限，已自动全选下方短分享码，可点击「全选并复制」或直接按 Ctrl+C 复制。'
                : '当前离线或剪贴板写入受限，已自动全选下方 PRTS1 分享码，可点击「全选并复制」或直接按 Ctrl+C 复制。'}
            </p>
            <textarea
              ref={copyShareTextareaRef}
              className="w-textarea w-copy-share-textarea"
              rows={9}
              readOnly
              value={copyShareText}
              onFocus={e => e.currentTarget.select()}
              onClick={e => e.currentTarget.select()}
              aria-label="阵容分享码只读文本"
            />
            <div className="w-modal-actions">
              <button
                type="button"
                className="w-btn w-btn-primary"
                disabled={!copyShareText}
                onClick={() => void handleSelectAndCopyShareText()}
              >
                <Copy size={13} />
                <span>全选并复制</span>
              </button>
              <button type="button" className="w-btn" onClick={() => setDialog(null)}>
                关闭
              </button>
            </div>
          </div>
          {toastHost === 'copyShare' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'previewCard' && (
        <DesktopDialog
          key="previewCard"
          title="01 战术跟打 · 列表卡片 1:1 预览"
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack w-dialog-preview">
            <div className="w-ban-sim-box">
              <div className="w-ban-sim-head">
                <span>禁选模拟开关（点击标签实时验证适配分与扣分原因）</span>
                {(simBanState.bannedCovenants.length > 0 || simBanState.bannedOperators.length > 0) && (
                  <button
                    type="button"
                    className="w-btn w-btn-ghost w-btn-xs"
                    onClick={() => setSimBanState({ bannedCovenants: [], bannedOperators: [] })}
                  >
                    清空模拟禁用
                  </button>
                )}
              </div>

              <div className="w-ban-sim-chips">
                {previewReadyLineup.alliances.map(a => {
                  const banned = simBanState.bannedCovenants.includes(a.name);
                  return (
                    <button
                      key={a.name}
                      type="button"
                      className="w-ban-chip"
                      aria-pressed={banned}
                      onClick={() =>
                        setSimBanState(prev => ({
                          ...prev,
                          bannedCovenants: banned
                            ? prev.bannedCovenants.filter(x => x !== a.name)
                            : [...prev.bannedCovenants, a.name],
                        }))
                      }
                    >
                      {banned && <Ban size={11} />}
                      <span>{a.name}{a.required ? '（刚需）' : ''}</span>
                    </button>
                  );
                })}
                {coreOpCandidates.map(opName => {
                  const banned = simBanState.bannedOperators.includes(opName);
                  return (
                    <button
                      key={opName}
                      type="button"
                      className="w-ban-chip"
                      aria-pressed={banned}
                      onClick={() =>
                        setSimBanState(prev => ({
                          ...prev,
                          bannedOperators: banned
                            ? prev.bannedOperators.filter(x => x !== opName)
                            : [...prev.bannedOperators, opName],
                        }))
                      }
                    >
                      {banned && <Ban size={11} />}
                      <span>核心干员：{opName}</span>
                    </button>
                  );
                })}
                {!previewReadyLineup.alliances.length && !coreOpCandidates.length && (
                  <span className="d-muted">当前暂无阶段干员盟约，请展开下方全部盟约测试</span>
                )}
              </div>

              <details>
                <summary className="d-muted" style={{ cursor: 'pointer', fontSize: 11.5 }}>
                  模拟全部核心 / 附加盟约 ({allSimCovenants.length})
                </summary>
                <div className="w-ban-sim-chips" style={{ marginTop: 6 }}>
                  {allSimCovenants.map(name => {
                    const banned = simBanState.bannedCovenants.includes(name);
                    return (
                      <button
                        key={name}
                        type="button"
                        className="w-ban-chip"
                        aria-pressed={banned}
                        onClick={() =>
                          setSimBanState(prev => ({
                            ...prev,
                            bannedCovenants: banned
                              ? prev.bannedCovenants.filter(x => x !== name)
                              : [...prev.bannedCovenants, name],
                          }))
                        }
                      >
                        {banned && <Ban size={11} />}
                        <span>{name}</span>
                      </button>
                    );
                  })}
                </div>
              </details>
            </div>

            <div className="w-preview-card-wrap">
              <div className="d-comp-card">
                <div className="d-card-kicker">
                  <span>自建 · {previewComp.difficulty}</span>
                  <small title={previewComp.strategist}>{previewComp.strategist || '通用策略'}</small>
                </div>
                <h3>{previewComp.title || '（未填写阵容标题）'}</h3>
                <div className="d-preview-ops">
                  {previewOps.map((op, idx) => (
                    <OperatorAvatar key={`${op.name}-${idx}`} name={op.name} tier={op.tier} size="sm" />
                  ))}
                </div>
                <div className="d-tags">
                  {(previewComp.cardCovenants?.length ? previewComp.cardCovenants : previewComp.covenants).map(cov => (
                    <span
                      key={cov}
                      className={simBanState.bannedCovenants.some(b => cov.includes(b)) ? 'is-hit' : ''}
                    >
                      {cov}
                    </span>
                  ))}
                </div>
                <div className={`d-fit d-fit-${previewEvaluation.status}`}>
                  <strong>
                    {previewEvaluation.status === 'optimal' ? <Check size={14} /> : <Ban size={14} />}
                    {previewEvaluation.statusLabel}
                  </strong>
                  <span>{summarizeBlockedReasons(previewEvaluation.blockedReasons, previewComp.subtitle || '暂无构筑副标题')}</span>
                </div>
              </div>
            </div>

            <div className="w-preview-reasons">
              <strong>实时适配诊断（{previewEvaluation.score} 分）：</strong>
              {previewEvaluation.blockedReasons.length > 0 ? (
                <ul>
                  {previewEvaluation.blockedReasons.map(reason => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : (
                <span className="d-success" style={{ marginLeft: 6 }}>
                  当前禁选未命中该阵容关键盟约或核心干员
                </span>
              )}
              <div className="d-muted" style={{ marginTop: 4 }}>
                对策建议：{previewEvaluation.pivotAdvice}
              </div>
            </div>
          </div>
          {toastHost === 'previewCard' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'previewGuide' && (
        <DesktopDialog key="previewGuide" title="01 战术跟打 · 实战视角 1:1 预览" onClose={() => setDialog(null)}>
          <div ref={guidePreviewHostRef} className="w-dialog-wide w-guide-preview-host">
            <Suspense fallback={<p className="d-muted">正在加载跟打视图…</p>}>
              <LazyDesktopCompGuide
                comp={previewComp}
                evaluations={[previewEvaluation]}
                bans={simBanState}
                round={previewRound}
                onRound={setPreviewRound}
                onSelectComp={() => {}}
                onBack={() => setDialog(null)}
                onOpenImage={(url, title) => setZoomImage({ url, title: title || previewComp.title || '阵容参考图' })}
                customMapPositions={lineup.mapPositions}
                isPreviewMode
              />
            </Suspense>
          </div>
          {toastHost === 'previewGuide' && floatingToastNode}
        </DesktopDialog>
      )}

      {zoomImage && (
        <DesktopDialog key="zoomImage" title={zoomImage.title} onClose={() => setZoomImage(null)}>
          <div className="w-zoom-dialog">
            <div className="w-zoom-stage">
              <ResolvedZoomImg url={zoomImage.url} alt={zoomImage.title} />
            </div>
            <div className="w-modal-actions" style={{ justifyContent: 'flex-end' }}>
              {onOpenImage && (
                <button
                  type="button"
                  className="w-btn"
                  onClick={() => {
                    const target = zoomImage;
                    setZoomImage(null);
                    setDialog(null);
                    onOpenImage(target.url, target.title);
                  }}
                >
                  <Eye size={13} />
                  <span>在高清检视器打开</span>
                </button>
              )}
              <button type="button" className="w-btn w-btn-primary" onClick={() => setZoomImage(null)}>
                关闭放大
              </button>
            </div>
          </div>
        </DesktopDialog>
      )}

      {dialog === 'validationErrors' && (
        <DesktopDialog
          key="validationErrors"
          title="校验未通过 · 请先补全必填项"
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack">
            <p className="d-muted" style={{ margin: 0 }}>
              以下项目未满足发布规范，点击右侧按钮可直接定位修复：
            </p>
            {validationIssues.map((issue, idx) => (
              <div key={`${issue.field}-${idx}`} className="w-issue-row">
                <span>{issue.message}</span>
                <button
                  type="button"
                  className="w-btn w-btn-primary w-btn-xs"
                  onClick={() => handleFixIssue(issue)}
                >
                  <span>去修复</span>
                  <ArrowRight size={12} />
                </button>
              </div>
            ))}
          </div>
          {toastHost === 'validationErrors' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'saveSuccess' && (
        <DesktopDialog
          key="saveSuccess"
          title="校验通过 · 已保存到本地阵容库"
          onClose={() => setDialog(null)}
          contentRef={dialogContentDragRef}
          contentClassName="w-scroll w-drag-scroll"
        >
          <div className="w-modal-stack">
            <div className="w-success-banner">
              <div>
                <strong>{lineup.title}</strong>
                <div className="d-muted">
                  {lineup.cloudCompId
                    ? '已同步至「01 战术跟打」与桌面/无线网页副屏共享阵容列表'
                    : '已同步至「01 战术跟打」本地列表，可在顶栏点击「发布到广场」公开分享'}
                </div>
              </div>
              {lineup.cloudCompId && (
                <span className="w-sync-badge">已同步至线上广场</span>
              )}
            </div>

            <div className="w-modal-actions">
              {onGoToGuide && (
                <button
                  type="button"
                  className="w-btn w-btn-primary"
                  onClick={() => {
                    setDialog(null);
                    onGoToGuide(lastSavedId);
                  }}
                >
                  <MapPin size={13} />
                  <span>立即前往 01 战术跟打使用</span>
                </button>
              )}
              <button type="button" className="w-btn w-btn-cyan" onClick={() => void openInfographicModal()}>
                <ImageIcon size={13} />
                <span>导出一图流攻略图</span>
              </button>
              <button type="button" className="w-btn" onClick={() => void handleCopyShareCode()}>
                <Share2 size={13} />
                <span>复制分享码</span>
              </button>
              <button type="button" className="w-btn" onClick={() => void handleExportJson()}>
                <Download size={13} />
                <span>导出 JSON 备份</span>
              </button>
            </div>
          </div>
          {toastHost === 'saveSuccess' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'infographic' && (
        <DesktopDialog key="infographic" title="一图流攻略图 · 预览与导出" onClose={() => setDialog(null)}>
          <div className="w-infographic-modal">
            <input
              ref={infographicUploadRef}
              type="file"
              accept="image/*"
              hidden
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void applyCustomInfographicBlob(file);
              }}
            />

            <div className="w-infographic-bar">
              <div className="w-infographic-meta">
                <span className="w-infographic-tag">
                  {infographicCustomUrl ? '自定义替换图' : `PRTS 2x 高清一图流`}
                </span>
                <span className="d-muted">
                  {infographicCustomUrl
                    ? '已替换为本地图片（自动压缩并适配存储）'
                    : infographicAuto
                      ? `PNG ${infographicAuto.width}×${infographicAuto.height}${infographicAuto.usedSafeVectorFallback ? ' · 兼容回退' : ''}`
                      : '正在渲染一图流攻略图…'}
                </span>
              </div>

              <label className="w-infographic-bind">
                <input
                  type="checkbox"
                  checked={infographicAutoBind}
                  onChange={e => {
                    const next = e.target.checked;
                    setInfographicAutoBind(next);
                    if (next) {
                      if (infographicCustomUrl) {
                        void persistReferenceImageToLineup(infographicCustomUrl, 'custom');
                      } else if (infographicAuto?.storageDataUrl) {
                        void persistReferenceImageToLineup(infographicAuto.storageDataUrl, 'auto');
                      }
                    }
                  }}
                />
                <span>自动绑定到「01 战术跟打」参考图</span>
              </label>
            </div>

            {!infographicCustomUrl && (
              <div className="w-infographic-controls">
                <div className="w-infographic-ctrl-group">
                  <span className="d-muted">节奏轴：</span>
                  <div className="w-seg-group" role="radiogroup" aria-label="一图流节奏轴模式">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={infographicPaceMode === 'compact'}
                      className="w-seg-btn"
                      onClick={() => {
                        setInfographicPaceMode('compact');
                        void renderWithOptions(currentInfographicOpts({ paceMode: 'compact' }));
                      }}
                    >
                      精简升本轴 (推荐)
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={infographicPaceMode === 'full'}
                      className="w-seg-btn"
                      onClick={() => {
                        setInfographicPaceMode('full');
                        void renderWithOptions(currentInfographicOpts({ paceMode: 'full' }));
                      }}
                    >
                      完整 R1–R15
                    </button>
                  </div>
                </div>

                {configuredMapEntries.length > 0 && (
                  <div className="w-infographic-ctrl-group">
                    <label className="w-infographic-bind">
                      <input
                        type="checkbox"
                        checked={infographicIncludeMap}
                        onChange={e => {
                          const next = e.target.checked;
                          setInfographicIncludeMap(next);
                          void renderWithOptions(currentInfographicOpts({ includeMap: next }));
                        }}
                      />
                      <span>附带站位图</span>
                    </label>
                    {infographicIncludeMap && configuredMapEntries.length > 1 && (
                      <select
                        className="w-select"
                        style={{ height: 24, fontSize: 11.5 }}
                        aria-label="选择附带展示的战场地图"
                        value={infographicMapId || configuredMapEntries[0]?.map.id}
                        onChange={e => {
                          const nextId = e.target.value;
                          setInfographicMapId(nextId);
                          void renderWithOptions(currentInfographicOpts({ selectedMapId: nextId }));
                        }}
                      >
                        {configuredMapEntries.map(entry => (
                          <option key={entry.map.id} value={entry.map.id}>{entry.map.name}</option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                <div className="w-infographic-ctrl-group w-infographic-warn-edit">
                  <label className="w-infographic-bind">
                    <input
                      type="checkbox"
                      checked={infographicShowWarning}
                      onChange={e => {
                        const next = e.target.checked;
                        setInfographicShowWarning(next);
                        void renderWithOptions(currentInfographicOpts({ showWarningBar: next }));
                      }}
                    />
                    <span>局外提示</span>
                  </label>
                  {infographicShowWarning && (
                    <>
                      <input
                        type="text"
                        className="w-input"
                        style={{ height: 24, fontSize: 11.5, minWidth: 210, flex: '1 1 210px' }}
                        value={infographicWarningText}
                        onChange={e => setInfographicWarningText(e.target.value)}
                        onBlur={() => void renderWithOptions(currentInfographicOpts())}
                        onKeyDown={e => {
                          if (e.key === 'Enter') void renderWithOptions(currentInfographicOpts());
                        }}
                        placeholder="如：砾卸模组、带 1 技能（回车或失焦刷新）"
                        aria-label="局外防翻车提示文案"
                      />
                      <button
                        type="button"
                        className="w-btn w-btn-xs"
                        onClick={() => void renderWithOptions(currentInfographicOpts())}
                      >
                        应用
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {infographicError && (
              <div className="w-infographic-error" role="alert">
                <span>{infographicError}</span>
                <button type="button" className="w-btn w-btn-xs" onClick={() => void openInfographicModal()}>
                  <RotateCcw size={12} />
                  <span>重新生成</span>
                </button>
              </div>
            )}

            <div className="w-infographic-stage w-scroll">
              {infographicBusy ? (
                <p className="d-muted">正在生成高清一图流攻略图…</p>
              ) : (infographicCustomUrl || infographicAuto?.previewDataUrl) ? (
                <img
                  src={infographicCustomUrl || infographicAuto?.previewDataUrl}
                  alt={`${lineup.title || '阵容'}一图流攻略图`}
                />
              ) : (
                <p className="d-muted">暂无可预览的一图流图片，可点击下方按钮上传本地图片</p>
              )}
            </div>

            <div className="w-infographic-actions">
              <div className="w-inline" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="w-btn w-btn-primary"
                  disabled={infographicBusy || (!infographicCustomUrl && !infographicAuto?.pngBlob)}
                  onClick={() => void handleDownloadInfographic()}
                >
                  <Download size={13} />
                  <span>导出 / 下载 PNG</span>
                </button>
                <button
                  type="button"
                  className="w-btn"
                  disabled={infographicBusy || (!infographicCustomUrl && !infographicAuto?.pngBlob)}
                  onClick={() => void handleCopyInfographic()}
                >
                  <Copy size={13} />
                  <span>{copiedInfographic ? '已复制图片 ✓' : '复制到剪贴板'}</span>
                </button>
              </div>

              <div className="w-inline" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="d-muted" style={{ fontSize: 11.5 }}>支持 Ctrl+V 粘贴图片</span>
                <button
                  type="button"
                  className="w-btn"
                  disabled={infographicBusy}
                  onClick={() => infographicUploadRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>不满意？上传替换一图流</span>
                </button>
                {infographicCustomUrl && (
                  <button
                    type="button"
                    className="w-btn w-btn-ghost"
                    onClick={handleRestoreAutoInfographic}
                  >
                    <RotateCcw size={13} />
                    <span>恢复自动生成</span>
                  </button>
                )}
              </div>
            </div>
          </div>
          {toastHost === 'infographic' && floatingToastNode}
        </DesktopDialog>
      )}

      {dialog === 'operatorPicker' && activeStage && (
        <DesktopDialog
          key="operatorPicker"
          title={modalAddTarget === 'prep' ? '添加干员 · 整备区' : `添加干员 · ${activeStage.name}`}
          onClose={() => setDialog(null)}
        >
          <div className="w-picker-modal">
            <div className="w-picker-top">
              <div className="w-picker-status-bar">
                <div className="w-seg-group" aria-label="干员添加目标">
                  <button
                    type="button"
                    className="w-seg-btn"
                    aria-pressed={modalAddTarget === 'stage'}
                    onClick={() => setModalAddTarget('stage')}
                  >
                    当前阶段 ({activeStage.name})
                  </button>
                  <button
                    type="button"
                    className="w-seg-btn"
                    aria-pressed={modalAddTarget === 'prep'}
                    onClick={() => setModalAddTarget('prep')}
                  >
                    整备区 ({lineup.prepZone.length} 席)
                  </button>
                </div>

                <div ref={opPickerChipsDragRef} className="w-picker-selected-chips w-scroll w-drag-scroll">
                  {modalAddTarget === 'stage' ? (
                    <>
                      <span className="w-picker-count">当前已选 {activeStage.units.length} 人：</span>
                      {activeStage.units.map(u => (
                        <button
                          key={u.opId}
                          type="button"
                          className="w-prep-chip"
                          onClick={() => {
                            applyEdit(prev => removeStageUnit(prev, activeStage.id, u.opId, catalog));
                            if (selectedUnitOpId === u.opId) setSelectedUnitOpId(null);
                          }}
                          title={`点击从「${activeStage.name}」移出 ${u.opId}`}
                        >
                          <span className="w-avatar-xs">
                            <OperatorAvatar name={u.opId} size="sm" showName={false} showTier={false} />
                          </span>
                          <span>{u.opId}</span>
                          <X size={10} />
                        </button>
                      ))}
                      {activeStage.units.length === 0 && (
                        <span className="d-muted">暂未上阵干员</span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="w-picker-count">整备区已选 {lineup.prepZone.length} 席：</span>
                      {lineup.prepZone.map(name => (
                        <button
                          key={name}
                          type="button"
                          className="w-prep-chip"
                          onClick={() => applyEdit(prev => togglePrepZoneUnit(prev, name, activeStage.id, catalog))}
                          title={`点击从整备区移出 ${name}`}
                        >
                          <span className="w-avatar-xs">
                            <OperatorAvatar name={name} size="sm" showName={false} showTier={false} />
                          </span>
                          <span>{name}</span>
                          <X size={10} />
                        </button>
                      ))}
                      {lineup.prepZone.length === 0 && (
                        <span className="d-muted">整备区暂无干员</span>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div className="w-picker-filters">
                <OperatorTierButtons label="弹窗干员等阶筛选" value={modalOpTierFilter} onChange={setModalOpTierFilter} />

                <select
                  className="w-select"
                  aria-label="弹窗核心盟约筛选"
                  value={modalOpCoreCov}
                  onChange={e => setModalOpCoreCov(e.target.value)}
                >
                  <option value="">核心盟约：全部</option>
                  {catalog.coreCovenants.map(cov => (
                    <option key={cov} value={cov}>{cov}</option>
                  ))}
                </select>

                <select
                  className="w-select"
                  aria-label="弹窗附加盟约筛选"
                  value={modalOpSubCov}
                  onChange={e => setModalOpSubCov(e.target.value)}
                >
                  <option value="">附加盟约：全部</option>
                  {catalog.subCovenants.map(cov => (
                    <option key={cov} value={cov}>{cov}</option>
                  ))}
                </select>

                <div className="w-drawer-search">
                  <Search size={13} />
                  <input
                    ref={modalOpSearchRef}
                    type="text"
                    className="w-input"
                    autoFocus
                    value={modalOpQuery}
                    onChange={e => setModalOpQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && modalFilteredOperators[0]) {
                        e.preventDefault();
                        handleModalPickOperator(modalFilteredOperators[0]);
                        setModalOpQuery('');
                      }
                    }}
                    placeholder="搜干员（中文/拼音/首字母/俗称，如火陈、ew）"
                    aria-label="弹窗搜索干员"
                  />
                </div>

                {(modalOpTierFilter !== undefined || modalOpCoreCov || modalOpSubCov || modalOpQuery) && (
                  <button
                    type="button"
                    className="w-btn w-btn-ghost w-btn-xs"
                    onClick={() => {
                      setModalOpTierFilter(undefined);
                      setModalOpCoreCov('');
                      setModalOpSubCov('');
                      setModalOpQuery('');
                    }}
                  >
                    重置
                  </button>
                )}
              </div>
            </div>

            <div
              ref={opPickerGridDragRef}
              className="w-picker-grid is-operators w-scroll w-drag-scroll"
              role="list"
              aria-label="弹窗可选干员网格"
              onScroll={handleModalOpScroll}
            >
              {visibleModalOperators.map(op => {
                const inStage = activeStage.units.some(u => u.opId === op.name);
                const inPrep = lineup.prepZone.includes(op.name);
                const isActive = modalAddTarget === 'prep' ? inPrep : inStage;
                return (
                  <button
                    key={op.name}
                    type="button"
                    role="listitem"
                    data-tier={op.tier}
                    className={`w-pool-card is-operator is-modal-card${isActive ? ' is-in-stage' : ''}`}
                    onClick={() => handleModalPickOperator(op)}
                    title={`${op.name}（${op.tierRoman} · ${op.covenants.join('/')}）`}
                  >
                    <PlanAPortrait
                      name={op.name}
                      wrapperClassName="w-pool-portrait"
                      imgClassName="w-pool-portrait-img"
                      fallbackClassName="w-pool-portrait-fallback"
                    />
                    <span className="w-pool-scrim" aria-hidden="true" />
                    {op.isAssist && <span className="w-assist-badge">外援</span>}
                    {isActive && (
                      <span className="w-picker-card-badge is-active">
                        {modalAddTarget === 'prep' ? '在整备' : '已在阵'}
                      </span>
                    )}
                    {!isActive && modalAddTarget === 'stage' && inPrep && (
                      <span className="w-picker-card-badge is-subtle">整备中</span>
                    )}
                    <div className="w-pool-card-meta">
                      <div className="w-pool-card-name">
                        <span className="w-tier-tag" data-tier={op.tier}>{op.tierRoman}</span>
                        <span className="w-pool-op-name">{stripCardOpQuotes(op.name)}</span>
                      </div>
                      <PlanACovenantPills
                        covenants={op.covenants}
                        coreCovenants={catalog.coreCovenants}
                        containerClassName="w-cov-pills"
                        pillClassName="w-cov-pill"
                      />
                    </div>
                  </button>
                );
              })}
              {visibleModalOperators.length < modalFilteredOperators.length && (
                <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
                  <button
                    type="button"
                    className="w-btn w-btn-ghost w-btn-xs"
                    onClick={() => setModalOpPoolLimit(prev => Math.min(modalFilteredOperators.length, prev + 64))}
                  >
                    加载更多干员（已显示 {visibleModalOperators.length} / {modalFilteredOperators.length}）
                  </button>
                </div>
              )}
              {modalFilteredOperators.length === 0 && (
                <div className="d-muted" style={{ gridColumn: '1 / -1', padding: 18, textAlign: 'center' }}>
                  没有匹配的干员，试试清空筛选条件
                </div>
              )}
            </div>

            <div className="w-picker-footer">
              <div className="w-picker-footer-info">
                {toast ? (
                  <span className={`w-picker-toast is-${toast.tone}`} role="status">
                    {toast.tone === 'warn' || toast.tone === 'error' ? <AlertTriangle size={13} /> : <Check size={13} />}
                    <span>{toast.message}</span>
                  </span>
                ) : (
                  <span className="d-muted">
                    {modalAddTarget === 'prep'
                      ? `整备区已选 ${lineup.prepZone.length} 名`
                      : `「${activeStage.name}」已选 ${activeStage.units.length} 名`}
                    {` · 共 ${modalFilteredOperators.length} 名可选（含 ${modalFilteredOperators.filter(op => op.isAssist).length} 名外援） · 支持连续点选`}
                  </span>
                )}
              </div>
              <button type="button" className="w-btn w-btn-primary" onClick={() => setDialog(null)}>
                完成
              </button>
            </div>
          </div>
        </DesktopDialog>
      )}

      {dialog === 'equipPicker' && selectedUnit && activeStage && (
        <DesktopDialog key="equipPicker" title={`为 ${selectedUnit.opId} 配置装备`} onClose={() => setDialog(null)}>
          <div className="w-picker-modal">
            <div className="w-picker-top">
              <div className="w-picker-status-bar">
                <span className="w-picker-count">已挂装备 ({selectedUnit.equips.length})：</span>
                <div ref={equipPickerChipsDragRef} className="w-picker-selected-chips w-scroll w-drag-scroll">
                  {selectedUnit.equips.map(eqName => (
                    <button
                      key={eqName}
                      type="button"
                      className="w-equip-chip"
                      onClick={() =>
                        applyEdit(prev =>
                          toggleEquipOnUnit(prev, activeStage.id, selectedUnit.opId, eqName, catalog),
                        )
                      }
                      title={`点击卸下 ${eqName}`}
                    >
                      <EquipIcon trapId={equipByName.get(eqName)?.trapId} name={eqName} size={16} />
                      <span>{eqName}</span>
                      <X size={10} />
                    </button>
                  ))}
                  {selectedUnit.equips.length === 0 && (
                    <span className="d-muted">暂未挂载装备，点击下方卡片或按 Enter 快速挂载</span>
                  )}
                </div>
              </div>

              <div className="w-picker-filters">
                <div className="w-seg-group" aria-label="弹窗装备分类筛选">
                  {(['全部', '转职装备', '核心装备'] as const).map(cat => (
                    <button
                      key={cat}
                      type="button"
                      className="w-seg-btn"
                      aria-pressed={modalEquipCategory === cat}
                      onClick={() => setModalEquipCategory(cat)}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                <div className="w-drawer-search">
                  <Search size={13} />
                  <input
                    ref={modalEquipSearchRef}
                    type="text"
                    className="w-input"
                    autoFocus
                    value={modalEquipQuery}
                    onChange={e => setModalEquipQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && modalFilteredEquips[0]) {
                        e.preventDefault();
                        handleToggleEquip(modalFilteredEquips[0]);
                        setModalEquipQuery('');
                      }
                    }}
                    placeholder="搜装备名 / 转职盟约 / 效果关键词，按 Enter 挂载/切换首位"
                    aria-label="弹窗搜索装备"
                  />
                </div>

                {(modalEquipCategory !== '全部' || modalEquipQuery) && (
                  <button
                    type="button"
                    className="w-btn w-btn-ghost w-btn-xs"
                    onClick={() => {
                      setModalEquipCategory('全部');
                      setModalEquipQuery('');
                    }}
                  >
                    重置
                  </button>
                )}
              </div>
            </div>

            <div ref={equipPickerGridDragRef} className="w-picker-grid is-equips w-scroll w-drag-scroll" role="list" aria-label="弹窗可选装备网格">
              {modalFilteredEquips.map(eq => {
                const equipped = selectedUnit.equips.includes(eq.name);
                return (
                  <button
                    key={eq.id}
                    type="button"
                    role="listitem"
                    className={`w-modal-equip-card${equipped ? ' is-equipped' : ''}`}
                    onClick={() => handleToggleEquip(eq)}
                    title={`${eq.name}（${eq.tier}阶 · ${eq.price}费）\n普通：${eq.normalDesc}\n精锐：${eq.eliteDesc}${eq.recipeText ? `\n${eq.recipeText}` : ''}`}
                  >
                    <div className="w-modal-equip-head">
                      <EquipIcon trapId={eq.trapId} name={eq.name} size={32} />
                      <div className="w-modal-equip-title">
                        <div className="w-modal-equip-name-row">
                          <strong>{eq.name}</strong>
                          {eq.covenant && (
                            <span className="w-equip-transfer-tag">{eq.covenant}转</span>
                          )}
                          {equipped && (
                            <span className="w-picker-card-badge is-equipped">已挂载</span>
                          )}
                        </div>
                        <span className="w-modal-equip-meta">
                          {eq.category} · {eq.tier}阶 · {eq.price}费
                        </span>
                      </div>
                    </div>
                    <p className="w-modal-equip-desc">{eq.normalDesc}</p>
                    {eq.eliteDesc && eq.eliteDesc !== eq.normalDesc && (
                      <p className="w-modal-equip-elite">精锐：{eq.eliteDesc}</p>
                    )}
                    {eq.recipeText && (
                      <p className="w-modal-equip-recipe">{eq.recipeText}</p>
                    )}
                  </button>
                );
              })}
              {modalFilteredEquips.length === 0 && (
                <div className="d-muted" style={{ gridColumn: '1 / -1', padding: 18, textAlign: 'center' }}>
                  没有匹配的装备，试试清空筛选条件
                </div>
              )}
            </div>

            <div className="w-picker-footer">
              <div className="w-picker-footer-info">
                {toast ? (
                  <span className={`w-picker-toast is-${toast.tone}`} role="status">
                    {toast.tone === 'warn' || toast.tone === 'error' ? <AlertTriangle size={13} /> : <Check size={13} />}
                    <span>{toast.message}</span>
                  </span>
                ) : (
                  <span className="d-muted">
                    已为 {selectedUnit.opId} 挂载 {selectedUnit.equips.length} 件装备 · 共 {modalFilteredEquips.length} 件可选 · 单击即可挂载/卸下
                  </span>
                )}
              </div>
              <button type="button" className="w-btn w-btn-primary" onClick={() => setDialog(null)}>
                完成
              </button>
            </div>
          </div>
        </DesktopDialog>
      )}
      {pendingEditSwitch && (
        <DesktopDialog
          title="当前草稿有未保存改动"
          onClose={() => setPendingEditSwitch(null)}
        >
          <p className="d-muted" style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
            你正在编辑的「<strong>{lineup.title || '未命名阵容'}</strong>」存在未保存改动。
            载入「<strong>{pendingEditSwitch.targetLabel}</strong>」将会覆盖当前编辑区草稿，是否继续？
          </p>
          <div className="d-inline" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="d-button"
              onClick={() => setPendingEditSwitch(null)}
            >
              取消并保留当前草稿
            </button>
            <button
              type="button"
              className="d-button"
              onClick={() => {
                const pending = pendingEditSwitch;
                setPendingEditSwitch(null);
                const normalized = normalizeLineupAlliancesForGuide(recomputeDerivedRounds(lineup), activeStageId, catalog);
                if (upsertSavedWorkshopLineup(normalized)) {
                  syncSavedLibrary(loadSavedWorkshopLineups());
                }
                loadLineupIntoEditor(pending.nextLineup, `已保存原草稿，并载入「${pending.targetLabel}」`);
              }}
            >
              先保存到本地再切换
            </button>
            <button
              type="button"
              className="d-button d-primary"
              onClick={() => {
                const pending = pendingEditSwitch;
                setPendingEditSwitch(null);
                loadLineupIntoEditor(pending.nextLineup, pending.toastMessage);
              }}
            >
              放弃改动并切换
            </button>
          </div>
        </DesktopDialog>
      )}
    </section>
  );
});

export default LineupWorkshopView;
