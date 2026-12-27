// 青逝痕 Tenkinoko 制作
import { StrategyBadge } from './StrategyBadge';
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, MoreHorizontal, RefreshCw, RotateCcw, Search, Sparkles, Star, Trash2, Upload, X } from 'lucide-react';
import { DesktopBanSync } from './DesktopBanSync';
import { type BattleBanSyncState } from '../desktop/battleBanSync';
import type { BattleReport } from '../desktop/battleReportData';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { DesktopCompGuide } from '../desktop/DesktopCompGuide';
import { ShopTargetInlineBar } from '../desktop/ShopTargetModal';
import type { ShopOverlayBarState } from '../desktop/useShopOverlayController';
import type { WorkshopFormation, WorkshopLineup } from '../desktop/lineupWorkshopModel';
import type { PlazaSession } from '../shared/plazaApi';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { ALL_CORE_COVENANT_NAMES, ALL_SUB_COVENANT_NAMES, META_COMPS, type MetaCompGuide } from '../data/strongholdData';
import { matchesOperatorQuery } from '../data/operatorSearchAlias';
import { PACT_OPERATORS, ROMAN_TIER } from '../data/pactEncyclopedia';
import {
  CURRENT_SEQUENCE_ID,
  SEQUENCE_OPTIONS,
  getActiveSeasonCatalog,
  resolveCompSequence,
  type CompSequenceId,
} from '../data/seasonCatalog';
import {
  type BanPickState,
  classifyBannedOperators,
  getRecommendedPaceForRound,
  matchCovenantsByQuery,
  normalizeBanOperatorName,
  rankCompsByBanState,
  VISIBLE_BAN_OPERATORS,
} from '../utils/tacticalLogic';
import { detectUnownedOperatorsFromReport } from '../utils/operatorOwnership';
import { OperatorAvatar } from './OperatorAvatar';
import { summarizeBlockedReasons } from './guidePresentation';
import {
  filterAndSortEvaluations,
  loadFavoriteCompIds,
  resolveCompSourceKind,
  toggleCompSourceFilter,
  toggleFavoriteCompId,
  type CompSortMode,
  type CompSourceFilterState,
  type CompSourceTag,
} from '../desktop/compFavorites';
import { migrateSingleLineup } from '../desktop/lineupImageStore';
import { parseImportedWorkshopLineupJson } from '../desktop/lineupWorkshopStorage';
import { importLineupFromShareInput, isShareCodeInput } from '../shared/lineupShareCode';

interface MetaCompsViewProps {
  visible: boolean;
  banState: BanPickState;
  onChangeBanState: React.Dispatch<React.SetStateAction<BanPickState>>;
  banSync: BattleBanSyncState;
  onResyncBans(): void;
  onScanWindow?(): void;
  onScanClipboard?(): void;
  onAcceptOcr?(): void;
  onClearBans(): Promise<void>;
  selectedCompId: string;
  onSelectCompId(id: string): void;
  currentRound: number;
  liveRound?: number | null;
  liveReport?: BattleReport | null;
  autoFollowRound?: boolean;
  onToggleAutoFollow?(): void;
  onChangeRound(round: number): void;
  onOpenImage(url: string, title: string): void;
  onJumpTo2DMap(): void;
  onJumpToPriorityCovenants(): void;
  onJumpToTransfers?(): void;
  stage?: 'picker' | 'detail';
  onStageChange?(stage: 'picker' | 'detail'): void;
  customComps?: MetaCompGuide[];
  plazaComps?: MetaCompGuide[];
  builtinStatsById?: Record<string, { likeCount: number; commentCount: number; favoriteCount: number; updatedAt: string }>;
  workshopMapPositions?: Record<string, Record<string, WorkshopFormation[]>>;
  onOpenWorkshop?(editLineupId?: string): void;
  onOpenWorkshopTemplate?(): void;
  favoriteCompIds?: readonly string[];
  onToggleFavoriteComp?(id: string): void;
  likedCompIds?: readonly string[];
  onToggleLikeComp?(id: string): void;
  plazaSession?: PlazaSession | null;
  onRequireAuth?(hint?: string): void;
  onCommentCountChange?(compId: string, count: number): void;
  onRefreshPlaza?(): void;
  plazaSyncing?: boolean;
  plazaSyncError?: string | null;
  onImportShareLineup?(lineup: WorkshopLineup): boolean | { ok: boolean; duplicate?: boolean; lineupId?: string };
  onDeleteLocalLineup?(compId: string): void;
  onDeleteOnlineComp?(compId: string): Promise<void>;
  shopOverlay?: ShopOverlayBarState;
}

const SORT_OPTIONS: readonly { id: CompSortMode; label: string }[] = [
  { id: 'fit', label: '适配优先' },
  { id: 'likes', label: '热门点赞' },
  { id: 'date', label: '最新发布' },
];

const SOURCE_MENU_OPTIONS: readonly { id: 'all' | CompSourceTag; label: string }[] = [
  { id: 'all', label: '全部来源' },
  { id: 'online', label: '仅线上广场' },
  { id: 'local', label: '仅本地自建' },
];

function stripMarkdown(raw: string): string {
  return raw
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .trim();
}

function shallowPropsEqual<T extends object>(prev: T, next: T): boolean {
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

export const MetaCompsView = React.memo(function MetaCompsView(props: MetaCompsViewProps) {
  const { banState, onChangeBanState, banSync, onResyncBans, onClearBans, selectedCompId, onSelectCompId } = props;
  const [internalStage, setInternalStage] = useState<'picker' | 'detail'>('picker');
  const stage = props.stage ?? internalStage;
  const setStage = props.onStageChange ?? setInternalStage;
  const [hasOpenedDetail, setHasOpenedDetail] = useState(stage === 'detail');
  useEffect(() => {
    if (stage === 'detail') setHasOpenedDetail(true);
  }, [stage]);
  const [sequence, setSequence] = useState<CompSequenceId>(CURRENT_SEQUENCE_ID);
  const [sourceFilter, setSourceFilter] = useState<CompSourceFilterState>({ all: false, tags: ['online'] });
  const prevNonFavSourceRef = useRef<CompSourceFilterState>({ all: false, tags: ['online'] });
  const [difficulty, setDifficulty] = useState('全部');
  const [sortMode, setSortMode] = useState<CompSortMode>('fit');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState<'operators' | 'help' | 'reset' | 'importShare' | null>(null);
  const [manualCovOpen, setManualCovOpen] = useState<boolean>(
    () => !banSync.available || banSync.ocrStatus === 'incomplete' || banSync.ocrStatus === 'error',
  );
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const moreToolsRef = useRef<HTMLDivElement>(null);
  const [opBanFoldOpen, setOpBanFoldOpen] = useState(false);
  const [opModalTab, setOpModalTab] = useState<'all' | 'pure' | 'banned'>('all');
  const [opModalTier, setOpModalTier] = useState<number | 'all'>('all');
  const [opModalQuery, setOpModalQuery] = useState('');
  const [resetError, setResetError] = useState('');
  const [shareText, setShareText] = useState('');
  const [shareError, setShareError] = useState('');
  const [shareDuplicate, setShareDuplicate] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingOnlineId, setDeletingOnlineId] = useState<string | null>(null);
  const pickerGridRef = useRef<HTMLDivElement>(null);
  const pickerGridScrollRef = useRef(0);
  useEffect(() => {
    if (!banSync.available || banSync.ocrStatus === 'incomplete' || banSync.ocrStatus === 'error') {
      setManualCovOpen(true);
    }
  }, [banSync.available, banSync.ocrStatus]);
  useEscapeLayer(props.visible && moreToolsOpen, ESCAPE_PRIORITY.POPOVER, () => setMoreToolsOpen(false));
  useEffect(() => {
    if (!moreToolsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreToolsRef.current && !moreToolsRef.current.contains(e.target as Node)) {
        setMoreToolsOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [moreToolsOpen]);
  useEffect(() => {
    if (props.visible && stage === 'picker' && pickerGridRef.current) {
      pickerGridRef.current.scrollTop = pickerGridScrollRef.current;
    }
  }, [props.visible, stage]);
  useEffect(() => {
    if (!props.visible || stage !== 'picker') {
      setDialog(null);
      setMoreToolsOpen(false);
      setConfirmDeleteId(null);
    }
  }, [props.visible, stage]);
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);
  const [localFavorites, setLocalFavorites] = useState<string[]>(() => loadFavoriteCompIds());
  const favoriteList = props.favoriteCompIds ?? localFavorites;
  const favoriteSet = useMemo(() => new Set(favoriteList), [favoriteList]);
  const likedSet = useMemo(() => new Set(props.likedCompIds ?? []), [props.likedCompIds]);
  const onToggleFavoriteCompProp = props.onToggleFavoriteComp;
  const handleToggleFavorite = useCallback((compId: string) => {
    if (onToggleFavoriteCompProp) onToggleFavoriteCompProp(compId);
    else setLocalFavorites(toggleFavoriteCompId(compId));
  }, [onToggleFavoriteCompProp]);

  const allComps = useMemo(() => {
    const stats = props.builtinStatsById;
    const enrichedBuiltins = stats
      ? META_COMPS.map(comp => {
        const s = stats[comp.id];
        return s ? { ...comp, likeCount: s.likeCount, commentCount: s.commentCount, favoriteCount: s.favoriteCount } : comp;
      })
      : META_COMPS;
    return [
      ...(props.customComps ?? []),
      ...(props.plazaComps ?? []),
      ...enrichedBuiltins,
    ];
  }, [props.builtinStatsById, props.customComps, props.plazaComps]);
  const cardMetaByCompId = useMemo(() => {
    const map = new Map<string, {
      sourceKind: 'builtin' | 'custom' | 'plaza';
      previewOps: readonly { name: string; tier: string }[];
      cardCovenants: readonly string[];
    }>();
    for (const comp of allComps) {
      const tierLookup = new Map<string, string>();
      for (const ph of comp.phases) {
        for (const op of ph.fieldOperators) {
          if (op.tier && !tierLookup.has(op.name)) tierLookup.set(op.name, op.tier);
        }
      }
      const previewOps = comp.coverOps?.length
        ? comp.coverOps.slice(0, 5).map(name => ({ name, tier: tierLookup.get(name) ?? '' }))
        : (() => {
          const mainPhaseName = getRecommendedPaceForRound(comp, 15).activePhaseName;
          const mainPhase = comp.phases.find(phase => phase.phaseName === mainPhaseName) ?? comp.phases[0];
          return mainPhase?.fieldOperators.slice(0, 5) || [];
        })();
      map.set(comp.id, {
        sourceKind: resolveCompSourceKind(comp),
        previewOps,
        cardCovenants: comp.cardCovenants?.length ? comp.cardCovenants : comp.covenants,
      });
    }
    return map;
  }, [allComps]);
  const unownedOperatorEvidence = useMemo(
    () => detectUnownedOperatorsFromReport(props.liveReport),
    [props.liveReport],
  );
  const evaluations = useMemo(
    () => rankCompsByBanState(allComps, banState, { unownedOperators: unownedOperatorEvidence }),
    [allComps, banState, unownedOperatorEvidence],
  );
  const filtered = useMemo(() => {
    const base = filterAndSortEvaluations(evaluations, {
      sequence,
      difficulty,
      sourceFilter,
      sortMode,
      searchQuery: deferredSearchQuery,
      favoriteIds: favoriteSet,
    });
    const matchedCovs = matchCovenantsByQuery(deferredSearchQuery);
    if (matchedCovs.length === 0) return base;
    const baseIds = new Set(base.map(ev => ev.comp.id));
    const allInScope = filterAndSortEvaluations(evaluations, {
      sequence,
      difficulty,
      sourceFilter,
      sortMode,
      searchQuery: '',
      favoriteIds: favoriteSet,
    });
    return allInScope.filter(ev => {
      if (baseIds.has(ev.comp.id)) return true;
      const covs = [...ev.comp.covenants, ...(ev.comp.cardCovenants ?? [])];
      return covs.some(label => matchedCovs.some(cov => label.includes(cov) || (cov === '协防干员' && label.includes('协防'))));
    });
  }, [difficulty, evaluations, favoriteSet, deferredSearchQuery, sequence, sortMode, sourceFilter]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / 6));
  const currentPage = Math.min(page, pageCount - 1);
  const activeComp = useMemo(
    () => (selectedCompId ? allComps.find(comp => comp.id === selectedCompId) : undefined)
      || filtered[0]?.comp
      || allComps.find(comp => resolveCompSequence(comp.seasonId) === CURRENT_SEQUENCE_ID)
      || allComps[0]
      || META_COMPS[0],
    [allComps, filtered, selectedCompId],
  );
  const activeEvaluation = useMemo(
    () => evaluations.find(ev => ev.comp.id === activeComp.id),
    [activeComp.id, evaluations],
  );
  const banSignature = useMemo(
    () => `${[...banState.bannedCovenants].sort().join(',')}|${[...banState.bannedOperators].sort().join(',')}|${banState.confirmed === true}`,
    [banState.bannedCovenants, banState.bannedOperators, banState.confirmed],
  );
  useEffect(() => { setPage(0); }, [sequence, difficulty, sourceFilter, sortMode, deferredSearchQuery, banSignature]);
  useEffect(() => {
    pickerGridScrollRef.current = 0;
    if (pickerGridRef.current) pickerGridRef.current.scrollTop = 0;
  }, [currentPage]);
  const handleBackToPicker = useCallback(() => setStage('picker'), [setStage]);
  useEscapeLayer(props.visible && stage === 'detail', ESCAPE_PRIORITY.GUIDE, handleBackToPicker, { allowMouseBack: true });
  const activeCompId = activeComp.id;
  const activeCompCloudId = activeComp.cloudCompId || activeComp.id;
  const handleToggleActiveFavorite = useCallback(() => handleToggleFavorite(activeCompId), [activeCompId, handleToggleFavorite]);
  const onToggleLikeCompProp = props.onToggleLikeComp;
  const handleToggleActiveLike = useMemo(
    () => (onToggleLikeCompProp ? () => onToggleLikeCompProp(activeCompCloudId) : undefined),
    [activeCompCloudId, onToggleLikeCompProp],
  );
  const onOpenWorkshopProp = props.onOpenWorkshop;
  const handleEditActiveWorkshop = useMemo(
    () => (onOpenWorkshopProp && activeCompId.startsWith('workshop-') ? () => onOpenWorkshopProp(activeCompId) : undefined),
    [activeCompId, onOpenWorkshopProp],
  );
  const onDeleteOnlineCompProp = props.onDeleteOnlineComp;
  const canDeleteActiveOnline = Boolean(
    onDeleteOnlineCompProp
    && props.plazaSession
    && activeComp.sourceKind === 'plaza'
    && (props.plazaSession.user.isAdmin || (activeComp.authorId && activeComp.authorId === props.plazaSession.user.id)),
  );
  const handleDeleteActiveOnline = useMemo(
    () => (canDeleteActiveOnline && onDeleteOnlineCompProp
      ? async () => {
        await onDeleteOnlineCompProp(activeCompCloudId);
        setStage('picker');
      }
      : undefined),
    [activeCompCloudId, canDeleteActiveOnline, onDeleteOnlineCompProp, setStage],
  );
  const toggle = (key: 'bannedCovenants' | 'bannedOperators', name: string) => onChangeBanState(previous => {
    if (key === 'bannedOperators') {
      const targetNorm = normalizeBanOperatorName(name) || name;
      const exists = previous.bannedOperators.some(item => (normalizeBanOperatorName(item) || item) === targetNorm);
      return {
        ...previous,
        bannedOperators: exists
          ? previous.bannedOperators.filter(item => (normalizeBanOperatorName(item) || item) !== targetNorm)
          : [...previous.bannedOperators, name],
      };
    }
    return {
      ...previous,
      [key]: previous[key].includes(name) ? previous[key].filter(item => item !== name) : [...previous[key], name],
    };
  });
  const clearBannedOperators = () => onChangeBanState(previous => ({ ...previous, bannedOperators: [] }));
  const classifiedBannedOps = useMemo(
    () => classifyBannedOperators(banState.bannedOperators, banState.bannedCovenants),
    [banState.bannedOperators, banState.bannedCovenants],
  );
  const bannedOpNormSet = useMemo(
    () => new Set(banState.bannedOperators.map(n => normalizeBanOperatorName(n) || n)),
    [banState.bannedOperators],
  );
  const unownedOpNormSet = useMemo(
    () => new Set(unownedOperatorEvidence
      .map(item => normalizeBanOperatorName(item.name)).filter(Boolean)),
    [unownedOperatorEvidence],
  );
  const unownedEvidenceByNorm = useMemo(
    () => new Map(unownedOperatorEvidence
      .map(item => [normalizeBanOperatorName(item.name), item] as const)
      .filter(([key]) => Boolean(key))),
    [unownedOperatorEvidence],
  );
  const avatarName = (rawName: string) => {
    const clean = normalizeBanOperatorName(rawName);
    return (clean && unownedEvidenceByNorm.get(clean)?.substituteName) || rawName;
  };
  const pureSecondaryCount = useMemo(
    () => VISIBLE_BAN_OPERATORS.filter(op => op.isPureSecondary).length,
    [],
  );
  const exemptBanOpCount = Math.max(0, PACT_OPERATORS.length - VISIBLE_BAN_OPERATORS.length);
  const filteredModalOperators = useMemo(() => {
    const q = opModalQuery.trim();
    return VISIBLE_BAN_OPERATORS.filter(op => {
      if (opModalTab === 'pure' && !op.isPureSecondary) return false;
      if (opModalTab === 'banned' && !bannedOpNormSet.has(normalizeBanOperatorName(op.name) || op.name)) return false;
      if (opModalTier !== 'all' && op.tier !== opModalTier) return false;
      if (q && !matchesOperatorQuery(op.searchIndex, q, op.charId)) return false;
      return true;
    });
  }, [bannedOpNormSet, opModalQuery, opModalTab, opModalTier]);
  const fallbackModalOperators = useMemo(() => {
    const q = opModalQuery.trim();
    if (!q || opModalTab === 'all' || filteredModalOperators.length > 0) {
      return { ops: [] as typeof VISIBLE_BAN_OPERATORS, crossTier: false };
    }
    const sameTier = VISIBLE_BAN_OPERATORS.filter(op => {
      if (opModalTier !== 'all' && op.tier !== opModalTier) return false;
      return matchesOperatorQuery(op.searchIndex, q, op.charId);
    });
    if (sameTier.length > 0) return { ops: sameTier, crossTier: false };
    if (opModalTier !== 'all') {
      const anyTier = VISIBLE_BAN_OPERATORS.filter(op => matchesOperatorQuery(op.searchIndex, q, op.charId));
      if (anyTier.length > 0) return { ops: anyTier, crossTier: true };
    }
    return { ops: [] as typeof VISIBLE_BAN_OPERATORS, crossTier: false };
  }, [filteredModalOperators.length, opModalQuery, opModalTab, opModalTier]);
  const reset = async () => {
    try { await onClearBans(); setDialog(null); setResetError(''); }
    catch { setResetError('重置未完成，请重试。'); }
  };
  const submitShareImport = async () => {
    if (!shareText.trim() || shareBusy) return;
    setShareBusy(true);
    setShareError('');
    setShareDuplicate(false);
    try {
      const catalog = getActiveSeasonCatalog();
      const raw = shareText.trim();
      const looksLikeShareCode = isShareCodeInput(raw) || /(?:^|[\s：:])PRTS(?:1-|#)/i.test(raw);
      if (looksLikeShareCode && !isShareCodeInput(raw)) {
        throw new Error('分享码格式无效或已损坏，请重新复制完整的 PRTS# 短码或 PRTS1- 离线码');
      }
      const parsed = looksLikeShareCode
        ? await importLineupFromShareInput(raw, catalog.maps.map(m => m.id))
        : (await migrateSingleLineup(parseImportedWorkshopLineupJson(raw))).lineup;
      const result = props.onImportShareLineup?.(parsed);
      const ok = result === undefined ? true : typeof result === 'boolean' ? result : result.ok;
      if (!ok) {
        throw new Error('保存导入阵容失败，请检查本地存储权限');
      }
      setSequence(resolveCompSequence(parsed.seasonId));
      setSourceFilter({ all: false, tags: ['local'] });
      if (typeof result === 'object' && result?.duplicate) {
        setShareDuplicate(true);
        setShareError('该分享码阵容已在本地阵容库中，已避免重复导入');
        return;
      }
      setShareText('');
      setDialog(null);
      setStage('detail');
    } catch (err) {
      setShareError(err instanceof Error ? err.message : '分享码解析失败');
    } finally {
      setShareBusy(false);
    }
  };
  const chips = (names: readonly string[], group: string) => <div className="d-ban-grid">{names.map(name => {
    const banned = banState.bannedCovenants.includes(name);
    return <button key={name} type="button" data-testid={`ban-${group}-${name}`} aria-pressed={banned}
      aria-label={`${name}：${banned ? '受限，点击改为可用' : '未设为受限，点击标记受限'}`} className={banned ? 'is-banned' : ''}
      onClick={() => toggle('bannedCovenants', name)}>{banned && <Ban size={11} />}<span>{name}</span></button>;
  })}</div>;

  const switchSequence = useCallback((nextSeq: CompSequenceId) => {
    setSequence(nextSeq);
    if (nextSeq === 'seq0') {
      setSourceFilter(prev => {
        if (!prev.all && prev.tags.length === 1 && prev.tags[0] === 'online') {
          return { all: true, tags: [] };
        }
        return prev;
      });
    } else {
      setSourceFilter(prev => (prev.all ? { all: false, tags: ['online'] } : prev));
    }
  }, []);
  const onlyOnlineSelected = !sourceFilter.all && sourceFilter.tags.length === 1 && sourceFilter.tags[0] === 'online';
  const onlyFavoriteSelected = !sourceFilter.all && sourceFilter.tags.length === 1 && sourceFilter.tags[0] === 'favorite';
  const seqCounts = useMemo(() => {
    let seq1 = 0;
    let seq0 = 0;
    for (const c of allComps) {
      if (resolveCompSequence(c.seasonId) === 'seq1') seq1++;
      else seq0++;
    }
    return { seq1, seq0 };
  }, [allComps]);
  const seq1OnlineCount = useMemo(
    () => (props.plazaComps ?? []).filter(comp => resolveCompSequence(comp.seasonId) === 'seq1').length,
    [props.plazaComps],
  );
  const cachedCount = useMemo(
    () => (props.plazaComps ?? []).filter(comp => resolveCompSequence(comp.seasonId) === sequence).length,
    [props.plazaComps, sequence],
  );

  return <main className="desktop-page" hidden={!props.visible}>
    <div className="d-picker" data-testid="desktop-picker" hidden={stage !== 'picker'}>
      <aside className="d-pick-side d-panel">
        <div className="d-section-head"><h1><span className="d-step">1</span>本局禁选</h1><div className="d-inline">
          <button className="d-icon" aria-label="禁选与筛选帮助" onClick={() => setDialog('help')}><CircleHelp size={17} /></button>
          <button className="d-button d-small" data-testid="clear-bans" onClick={() => { setResetError(''); setDialog('reset'); }}><RotateCcw size={13} />新局</button>
        </div></div>
        <DesktopBanSync sync={banSync} currentBanned={banState.bannedCovenants} currentBannedOperators={banState.bannedOperators} onResync={onResyncBans}
          onScanWindow={props.onScanWindow} onScanClipboard={props.onScanClipboard} onAcceptOcr={props.onAcceptOcr} />
        {props.shopOverlay && (
          <ShopTargetInlineBar
            variant="picker"
            enabled={props.shopOverlay.enabled}
            onToggleEnabled={props.shopOverlay.onToggleEnabled}
            onOpenModal={() => props.shopOverlay!.onOpenModal('pick')}
            targets={props.shopOverlay.targets}
            covenants={props.shopOverlay.covenants}
            hasExplicitComp={false}
            shortcut=""
            safeGpu={props.shopOverlay.safeGpu}
          />
        )}
        <section className="d-corrections" aria-label="核对与校正">
          <div className="d-section-head">
            <h2>本局受限盟约</h2>
            <span className="d-muted">{banState.bannedCovenants.length} 项受限</span>
          </div>
          {banState.bannedCovenants.length > 0 ? (
            <div className="d-active-ban-pills" aria-label="当前已受限盟约">
              {banState.bannedCovenants.map(name => (
                <button
                  key={name}
                  type="button"
                  className="d-active-ban-pill"
                  title={`${name}（点击移除受限标记）`}
                  onClick={() => toggle('bannedCovenants', name)}
                >
                  <Ban size={10} aria-hidden="true" />
                  <span>{name}</span>
                  <X size={10} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <p className="d-muted d-calm-ban-empty">当前暂无受限盟约</p>
          )}
          <div className="d-op-ban-fold" data-open={opBanFoldOpen ? 'true' : 'false'}>
            <div className="d-op-ban-summary-bar">
              <button
                type="button"
                className="d-op-ban-toggle"
                aria-expanded={opBanFoldOpen}
                onClick={() => setOpBanFoldOpen(v => !v)}
              >
                <ChevronDown size={13} className={`d-op-ban-caret${opBanFoldOpen ? ' is-open' : ''}`} />
                <span className="d-op-ban-title">本局禁用干员</span>
                <span className="d-op-ban-count">
                  {classifiedBannedOps.all.length} 人
                  {classifiedBannedOps.independent.length > 0 && classifiedBannedOps.independent.length < classifiedBannedOps.all.length && (
                    <em> · 独立/附加 {classifiedBannedOps.independent.length}</em>
                  )}
                </span>
              </button>
              <button
                type="button"
                className="d-op-ban-pick-btn"
                onClick={() => {
                  setOpModalTab('all');
                  setOpModalTier('all');
                  setOpModalQuery('');
                  setDialog('operators');
                }}
              >
                {classifiedBannedOps.all.length > 0 ? '全部' : '选择'}
              </button>
            </div>
            {opBanFoldOpen && (
              <div className="d-banned-operators">
                {classifiedBannedOps.independent.map(name => (
                  <button
                    key={name}
                    type="button"
                    className="d-banned-op-pill"
                    onClick={() => toggle('bannedOperators', name)}
                    title={`${name}（独立/附加禁选，点击移除）`}
                  >
                    <OperatorAvatar name={name} size="sm" showName={false} showTier={false} />
                    <span>{name}</span>
                    <X size={11} />
                  </button>
                ))}
                {classifiedBannedOps.implied.length > 0 && (
                  <button
                    type="button"
                    className="d-ban-implied-summary"
                    onClick={() => {
                      setOpModalTab('banned');
                      setOpModalTier('all');
                      setOpModalQuery('');
                      setDialog('operators');
                    }}
                    title={`核心盟约连带禁用：${classifiedBannedOps.implied.slice(0, 12).join('、')}${classifiedBannedOps.implied.length > 12 ? '…' : ''}`}
                  >
                    + 其余 {classifiedBannedOps.implied.length} 名核心盟约连带干员（点击查看已禁用）
                  </button>
                )}
                {classifiedBannedOps.all.length === 0 && (
                  <button
                    type="button"
                    className="d-ban-placeholder"
                    onClick={() => {
                      setOpModalTab('all');
                      setOpModalTier('all');
                      setOpModalQuery('');
                      setDialog('operators');
                    }}
                  >
                    ＋ 标记本局禁用干员（共 {VISIBLE_BAN_OPERATORS.length} 名）
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            className={`d-manual-cov-toggle${manualCovOpen ? ' is-open' : ''}`}
            aria-expanded={manualCovOpen}
            onClick={() => setManualCovOpen(v => !v)}
          >
            <span>手动核对 / 修改盟约 (26)</span>
            <ChevronDown size={13} className={`d-op-ban-caret${manualCovOpen ? ' is-open' : ''}`} />
          </button>
          <div className="d-manual-cov-body" hidden={!manualCovOpen}>
            <h3>核心盟约 <small>10</small></h3>{chips(ALL_CORE_COVENANT_NAMES, 'core')}
            <h3>附加盟约 <small>16</small></h3>{chips(ALL_SUB_COVENANT_NAMES, 'sub')}
            <p className="d-muted d-correction-note">点标签切换受限。附加盟约受限不代表其全部干员被禁。</p>
          </div>
        </section>
      </aside>
      <section className="d-pick-main d-panel" aria-label="选择本局阵容">
        <div className="d-picker-heading is-stacked">
          <div className="d-picker-top-row">
            <div className="d-picker-title-wrap">
              <h2><span className="d-step d-step-gold">2</span>选择本局阵容 <small>{filtered.length} 套</small></h2>
              {sequence !== CURRENT_SEQUENCE_ID && (
                <button
                  type="button"
                  className="d-seq-return-pill"
                  onClick={() => switchSequence(CURRENT_SEQUENCE_ID)}
                  title="当前正在查看历史序列 0（旧版归档），点击切回当前版本序列 I"
                >
                  <span>历史序列 0 归档</span>
                  <em>切回序列 I</em>
                </button>
              )}
            </div>
            <div className="d-picker-tools">
              <label className="d-picker-search">
                <Search size={12} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索阵容"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="搜阵容/干员/盟约"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="d-picker-search-clear"
                    aria-label="清空阵容搜索"
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={11} />
                  </button>
                )}
              </label>
              <div className="d-tabs d-sort-tabs" role="radiogroup" aria-label="阵容排序方式">
                {SORT_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={sortMode === opt.id}
                    aria-pressed={sortMode === opt.id}
                    onClick={() => setSortMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="d-more-tools-wrap" ref={moreToolsRef}>
                <button
                  type="button"
                  className={`d-button d-small d-more-tools-btn${moreToolsOpen ? ' is-open' : ''}`}
                  aria-expanded={moreToolsOpen}
                  aria-haspopup="menu"
                  onClick={() => setMoreToolsOpen(v => !v)}
                  title="来源筛选、刷新广场、导入分享码与历史序列 0"
                >
                  <MoreHorizontal size={13} />
                  <span>更多工具</span>
                  <ChevronDown size={11} className={moreToolsOpen ? 'is-open' : undefined} />
                </button>
                {moreToolsOpen && (
                  <div className="d-more-tools-popover" role="menu">
                    <div className="d-more-tools-section">
                      <span className="d-more-tools-label">阵容来源</span>
                      <div className="d-more-tools-seg" role="group" aria-label="阵容来源筛选">
                        {SOURCE_MENU_OPTIONS.map(opt => {
                          const isActive = opt.id === 'all'
                            ? sourceFilter.all
                            : (!sourceFilter.all && sourceFilter.tags.includes(opt.id));
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              aria-pressed={isActive}
                              onClick={() => {
                                if (opt.id === 'all') {
                                  setSourceFilter({ all: true, tags: [] });
                                } else {
                                  setSourceFilter({ all: false, tags: [opt.id] });
                                }
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="d-more-tools-section">
                      <span className="d-more-tools-label">版本序列</span>
                      <div className="d-more-tools-seg" role="radiogroup" aria-label="版本序列筛选">
                        {SEQUENCE_OPTIONS.map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={sequence === opt.id}
                            aria-pressed={sequence === opt.id}
                            title={`${opt.label}（${opt.seasonLabel}）`}
                            onClick={() => switchSequence(opt.id)}
                          >
                            <span>{opt.label}</span>
                            <small className="d-seq-badge">{opt.badge}</small>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="d-more-tools-actions">
                      {props.onRefreshPlaza && (
                        <button
                          type="button"
                          role="menuitem"
                          className="d-more-tools-item"
                          disabled={props.plazaSyncing}
                          onClick={() => {
                            props.onRefreshPlaza?.();
                            setMoreToolsOpen(false);
                          }}
                        >
                          <RefreshCw size={12} className={props.plazaSyncing ? 'p-spin' : undefined} />
                          <span>{props.plazaSyncing ? '同步广场中…' : '刷新社区广场'}</span>
                        </button>
                      )}
                      {props.onImportShareLineup && (
                        <button
                          type="button"
                          role="menuitem"
                          className="d-more-tools-item"
                          onClick={() => {
                            setMoreToolsOpen(false);
                            setShareError('');
                            setShareDuplicate(false);
                            setDialog('importShare');
                          }}
                        >
                          <Upload size={12} />
                          <span>导入分享码 / JSON</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="d-picker-filter-row">
            <div className="d-inline" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="d-tabs d-seq-switch-tabs" role="radiogroup" aria-label="版本序列切换">
                {SEQUENCE_OPTIONS.map(opt => {
                  const cnt = opt.id === 'seq1' ? seqCounts.seq1 : seqCounts.seq0;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={sequence === opt.id}
                      aria-pressed={sequence === opt.id}
                      title={`${opt.label}（${opt.seasonLabel}）：序列 I 与序列 0 严格分池独立展示`}
                      onClick={() => switchSequence(opt.id)}
                    >
                      <span>{opt.label}</span>
                      <small className="d-seq-count">{cnt}</small>
                    </button>
                  );
                })}
              </div>
              <div className="d-tabs" role="group" aria-label="阵容难度筛选">
                {['全部', '新手轮椅', '进阶公式', '高难上限'].map(item => (
                  <button key={item} type="button" aria-pressed={difficulty === item} onClick={() => setDifficulty(item)}>
                    {item}
                  </button>
                ))}
              </div>
            </div>
            <div className="d-picker-filter-right">
              {(!sourceFilter.all && sourceFilter.tags.includes('local') && !sourceFilter.tags.includes('online')) && (
                <button
                  type="button"
                  className="d-filter-chip-pill"
                  onClick={() => setSourceFilter({ all: false, tags: ['online'] })}
                  title="当前仅看本地自建，点击切回线上"
                >
                  <span>仅本地</span>
                  <X size={10} />
                </button>
              )}
              <button
                type="button"
                className={`d-button d-small d-fav-filter-btn${!sourceFilter.all && sourceFilter.tags.includes('favorite') ? ' is-active' : ''}`}
                aria-pressed={!sourceFilter.all && sourceFilter.tags.includes('favorite')}
                onClick={() => setSourceFilter(prev => {
                  const isFavActive = !prev.all && prev.tags.length === 1 && prev.tags[0] === 'favorite';
                  if (isFavActive) {
                    return prevNonFavSourceRef.current;
                  }
                  prevNonFavSourceRef.current = prev;
                  return toggleCompSourceFilter(prev, 'favorite');
                })}
              >
                <Star size={12} fill={!sourceFilter.all && sourceFilter.tags.includes('favorite') ? 'currentColor' : 'none'} />
                <span>收藏</span>
              </button>
            </div>
          </div>
          {props.plazaSyncError && onlyOnlineSelected && filtered.length > 0 && (
            <div className="d-plaza-sync-alert" role="alert">
              <span>
                {cachedCount > 0
                  ? `线上刷新失败（当前展示本地缓存）：${props.plazaSyncError}`
                  : `线上刷新失败：${props.plazaSyncError}`}
              </span>
              {props.onRefreshPlaza && (
                <button type="button" className="d-button d-small" disabled={props.plazaSyncing} onClick={props.onRefreshPlaza}>
                  <RefreshCw size={11} className={props.plazaSyncing ? 'p-spin' : undefined} />
                  <span>{props.plazaSyncing ? '重试中' : '重试'}</span>
                </button>
              )}
            </div>
          )}
        </div>
        <div
          className="d-comp-grid"
          ref={pickerGridRef}
          onScroll={(e) => {
            if (stage === 'picker') pickerGridScrollRef.current = e.currentTarget.scrollTop;
          }}
        >{filtered.slice(currentPage * 6, currentPage * 6 + 6).map((ev, index) => {
          const comp = ev.comp;
          const meta = cardMetaByCompId.get(comp.id);
          const sourceKind = meta?.sourceKind ?? resolveCompSourceKind(comp);
          const isCustom = sourceKind === 'custom';
          const isOnline = sourceKind === 'plaza';
          const isFav = favoriteSet.has(comp.id);
          const previewOps = meta?.previewOps ?? [];
          const cardCovenants = meta?.cardCovenants ?? (comp.cardCovenants?.length ? comp.cardCovenants : comp.covenants);
          const activateCard = () => {
            onSelectCompId(comp.id);
            setStage('detail');
          };
          return <div
            key={comp.id}
            role="button"
            tabIndex={0}
            data-testid={`comp-card-${comp.id}`}
            className={`d-comp-card ${selectedCompId === comp.id ? 'is-selected' : ''}`}
            onClick={activateCard}
            onKeyDown={e => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                activateCard();
              }
            }}
          >
            <div className="d-card-kicker">
              <span className="d-card-rank-pill">TOP {currentPage * 6 + index + 1} · {comp.difficulty}</span>
              {resolveCompSequence(comp.seasonId) === 'seq0' && (
                <em className="w-seq-pill is-seq0" style={{ fontStyle: 'normal' }} title="历史序列 0 归档公式（上个版本留存，部分干员与装备已在当前赛季调整）">序列 0 · 历史</em>
              )}
              {isCustom && <em className="w-custom-badge" style={{ fontStyle: 'normal' }}>自建</em>}
              {isOnline && <em className="d-online-badge" style={{ fontStyle: 'normal' }}>线上</em>}
              <div className="d-card-kicker-actions">
                {isCustom && props.onDeleteLocalLineup && (
                  <button
                    type="button"
                    className={`d-card-del-btn${confirmDeleteId === comp.id ? ' is-confirm' : ''}`}
                    aria-label={confirmDeleteId === comp.id ? `确认删除本地阵容 ${comp.title}` : `删除本地阵容 ${comp.title}`}
                    title={confirmDeleteId === comp.id ? '再次点击确认删除' : '删除本地自建阵容'}
                    onClick={e => {
                      e.stopPropagation();
                      if (confirmDeleteId === comp.id) {
                        setConfirmDeleteId(null);
                        props.onDeleteLocalLineup?.(comp.id);
                      } else {
                        setConfirmDeleteId(comp.id);
                      }
                    }}
                  >
                    {confirmDeleteId === comp.id ? '确认删?' : <Trash2 size={12} />}
                  </button>
                )}
                {isOnline && props.onDeleteOnlineComp && props.plazaSession && (
                  props.plazaSession.user.isAdmin || (comp.authorId && comp.authorId === props.plazaSession.user.id)
                ) && (
                  <button
                    type="button"
                    className={`d-card-del-btn${confirmDeleteId === comp.id ? ' is-confirm' : ''}`}
                    disabled={deletingOnlineId === comp.id}
                    aria-label={confirmDeleteId === comp.id ? `确认下架线上阵容 ${comp.title}` : `下架线上阵容 ${comp.title}`}
                    title={
                      confirmDeleteId === comp.id
                        ? '再次点击确认从云端下架'
                        : (props.plazaSession.user.isAdmin && comp.authorId !== props.plazaSession.user.id
                          ? '超级管理员：下架该线上阵容'
                          : '下架我发布的线上阵容')
                    }
                    onClick={e => {
                      e.stopPropagation();
                      if (deletingOnlineId === comp.id) return;
                      if (confirmDeleteId === comp.id) {
                        setConfirmDeleteId(null);
                        setDeletingOnlineId(comp.id);
                        void props.onDeleteOnlineComp?.(comp.cloudCompId || comp.id)
                          .catch(() => {})
                          .finally(() => setDeletingOnlineId(prev => (prev === comp.id ? null : prev)));
                      } else {
                        setConfirmDeleteId(comp.id);
                      }
                    }}
                  >
                    {deletingOnlineId === comp.id ? '下架中' : confirmDeleteId === comp.id ? '确认下架?' : <Trash2 size={12} />}
                  </button>
                )}
                <button
                  type="button"
                  className={`d-card-fav-btn${isFav ? ' is-fav' : ''}`}
                  aria-label={isFav ? `取消收藏 ${comp.title}` : `收藏 ${comp.title}`}
                  aria-pressed={isFav}
                  title={isFav ? '取消收藏' : '收藏阵容'}
                  onClick={e => {
                    e.stopPropagation();
                    handleToggleFavorite(comp.id);
                  }}
                >
                  <Star size={12} fill={isFav ? 'currentColor' : 'none'} />
                </button>
              </div>
            </div>
            <h3>{comp.title}</h3>
            <div className="d-card-meta-row">
              <StrategyBadge text={comp.strategist} compact />
              {isOnline && comp.authorNickname && (
                <span className="d-card-author" title={`作者：${comp.authorNickname}`}>@{comp.authorNickname}</span>
              )}
            </div>
            <div className="d-preview-ops">{previewOps.map((op, i) => <OperatorAvatar key={`${op.name}-${i}`} name={avatarName(op.name)} tier={op.tier} size="sm" />)}</div>
            <div className="d-tags">{cardCovenants.map(cov => <span key={cov} className={banState.bannedCovenants.some(name => cov.includes(name)) ? 'is-hit' : ''}>{cov}</span>)}</div>
            <div className={`d-fit d-fit-${ev.status}`}><strong>{ev.status === 'optimal' ? <Check size={14} /> : <Ban size={14} />}{ev.statusLabel}</strong><span title={stripMarkdown(ev.blockedReasons.join('；') || comp.subtitle)}>{stripMarkdown(summarizeBlockedReasons(ev.blockedReasons, stripMarkdown(comp.subtitle)))}</span></div>
            <span className="d-card-enter">
              <span>{ev.blockedReasons.length ? '查看方案与替代组件' : '进入逐回合跟打'}</span>
              <span className="d-card-stats">
                {typeof comp.likeCount === 'number' && <span>♡ {comp.likeCount}</span>}
                {typeof comp.commentCount === 'number' && <span>评 {comp.commentCount}</span>}
                {comp.updatedAt && <span>{comp.updatedAt.slice(5, 10)}</span>}
                <ChevronRight size={14} />
              </span>
            </span>
          </div>;
        })}{!filtered.length && (
          sequence === 'seq1' ? (
            onlyOnlineSelected && props.plazaSyncError ? (
              <div className="d-empty-guide-card is-error" role="alert">
                <strong>无法连接社区广场，暂未拉取到序列 I 线上阵容</strong>
                <p>{props.plazaSyncError}</p>
                <div className="d-empty-guide-actions">
                  {props.onRefreshPlaza && (
                    <button
                      type="button"
                      className="d-button d-primary"
                      disabled={props.plazaSyncing}
                      onClick={props.onRefreshPlaza}
                    >
                      <RefreshCw size={14} className={props.plazaSyncing ? 'p-spin' : undefined} />
                      <span>{props.plazaSyncing ? '正在重连…' : '重试同步'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="d-button"
                    onClick={() => switchSequence('seq0')}
                  >
                    <span>查看序列 0 历史公式</span>
                  </button>
                  {(props.onOpenWorkshopTemplate || props.onOpenWorkshop) && (
                    <button
                      type="button"
                      className="d-button"
                      onClick={() => (props.onOpenWorkshopTemplate ?? props.onOpenWorkshop)?.()}
                    >
                      <Sparkles size={14} />
                      <span>离线用默认模板创作</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
            <div className="d-empty-guide-card">
              <strong>
                {onlyOnlineSelected
                  ? '序列 I 线上社区暂无匹配阵容'
                  : onlyFavoriteSelected
                    ? '序列 I 尚未收藏任何阵容'
                    : '当前为 序列 I（12.2 新版），本地暂无该版本阵容'}
              </strong>
              <p>
                {onlyFavoriteSelected
                  ? '切换到「线上」或「本地」并点击卡片右上角星标即可加入收藏。'
                  : '旧版 40 套官方公式已归档至「序列 0」；你可以基于「默认模板」创作序列 I 新版阵容，或切换查看线上 / 序列 0 公式。'}
              </p>
              <div className="d-empty-guide-actions">
                {!onlyOnlineSelected && seq1OnlineCount > 0 && (
                  <button
                    type="button"
                    className="d-button"
                    onClick={() => setSourceFilter({ all: false, tags: ['online'] })}
                  >
                    <span>查看序列 I 线上阵容 ({seq1OnlineCount})</span>
                  </button>
                )}
                {(props.onOpenWorkshopTemplate || props.onOpenWorkshop) && (
                  <button
                    type="button"
                    className="d-button d-primary"
                    onClick={() => (props.onOpenWorkshopTemplate ?? props.onOpenWorkshop)?.()}
                  >
                    <Sparkles size={14} />
                    <span>用默认模板新建序列 I 阵容</span>
                  </button>
                )}
                <button
                  type="button"
                  className="d-button"
                  onClick={() => setSequence('seq0')}
                >
                  <span>查看序列 0 历史公式</span>
                </button>
              </div>
            </div>
            )
          ) : (
            onlyOnlineSelected && props.plazaSyncError ? (
              <div className="d-empty-guide-card is-error" role="alert">
                <strong>无法连接社区广场</strong>
                <p>{props.plazaSyncError}</p>
                {props.onRefreshPlaza && (
                  <div className="d-empty-guide-actions">
                    <button type="button" className="d-button d-primary" disabled={props.plazaSyncing} onClick={props.onRefreshPlaza}>
                      <RefreshCw size={14} className={props.plazaSyncing ? 'p-spin' : undefined} />
                      <span>{props.plazaSyncing ? '正在重连…' : '重试同步'}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
            <p className="d-empty">
              {onlyOnlineSelected
                ? '线上社区暂无玩家发布的原创阵容，可前往「02 阵容工坊」发布你的第一套阵容，或点击右上角「刷新广场」同步。'
                : onlyFavoriteSelected
                  ? '尚未收藏任何阵容，点击卡片右上角星标即可加入收藏。'
                  : '当前筛选条件下暂无匹配阵容，请调整来源或关键词。'}
            </p>
            )
          )
        )}</div>
        <footer className="d-pagination"><span className="d-muted">适配分表示构筑风险；查看方案核对发牌与核心。</span><div className="d-inline">
          <button className="d-icon" aria-label="上一页阵容" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={17} /></button>
          <span data-testid="comp-page">{currentPage + 1} / {pageCount}</span>
          <button className="d-icon" aria-label="下一页阵容" disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight size={17} /></button>
        </div></footer>
      </section>
    </div>
    {hasOpenedDetail && (
      <div className="d-guide-keepalive" hidden={stage !== 'detail'}>
        <DesktopCompGuide
          active={props.visible && stage === 'detail'}
          comp={activeComp}
          evaluations={evaluations}
          evaluation={activeEvaluation}
          bans={banState}
          round={props.currentRound}
          liveRound={props.liveRound}
          liveReport={props.liveReport ?? null}
          autoFollowRound={props.autoFollowRound}
          onToggleAutoFollow={props.onToggleAutoFollow}
          onRound={props.onChangeRound}
          onSelectComp={onSelectCompId}
          onBack={handleBackToPicker}
          onNewMatch={() => { void props.onClearBans(); }}
          onOpenImage={props.onOpenImage}
          onTransfers={props.onJumpToTransfers}
          onCovenants={props.onJumpToPriorityCovenants}
          customMapPositions={props.workshopMapPositions?.[activeComp.id]}
          onEditWorkshop={handleEditActiveWorkshop}
          onDeleteOnline={handleDeleteActiveOnline}
          isFavorite={favoriteSet.has(activeComp.id)}
          onToggleFavorite={handleToggleActiveFavorite}
          isLiked={likedSet.has(activeCompCloudId)}
          onToggleLike={handleToggleActiveLike}
          plazaSession={props.plazaSession ?? null}
          onRequireAuth={props.onRequireAuth}
          onCommentCountChange={props.onCommentCountChange}
          shopOverlay={props.shopOverlay}
        />
      </div>
    )}
    {dialog === 'operators' && (
      <DesktopDialog title={`本局禁用干员（已禁 ${classifiedBannedOps.all.length} / ${VISIBLE_BAN_OPERATORS.length}）`} onClose={() => setDialog(null)}>
        <div className="d-ban-op-modal">
          <p className="d-muted d-ban-op-modal-note">
            可单卡禁选常规干员 {VISIBLE_BAN_OPERATORS.length} 名
            {exemptBanOpCount > 0 ? `（不含 ${exemptBanOpCount} 名免禁特殊单位）` : ''}
            ；点选干员卡片即可切换本局禁用状态。
          </p>
          <div className="d-ban-op-modal-tools">
            <label className="d-ban-op-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索干员名称、拼音或盟约"
                value={opModalQuery}
                onChange={e => setOpModalQuery(e.target.value)}
                placeholder="搜干员名 / 拼音 / 俗称 / 盟约…"
              />
              {opModalQuery && (
                <button type="button" className="d-ban-op-search-clear" aria-label="清空搜索" onClick={() => setOpModalQuery('')}>
                  <X size={12} />
                </button>
              )}
            </label>
            <div className="d-tabs d-ban-op-scope-tabs" role="tablist" aria-label="禁用干员范围筛选">
              <button type="button" role="tab" aria-pressed={opModalTab === 'banned'} onClick={() => setOpModalTab('banned')}>
                已禁用 ({classifiedBannedOps.all.length})
              </button>
              <button type="button" role="tab" aria-pressed={opModalTab === 'pure'} onClick={() => setOpModalTab('pure')}>
                纯附加 ({pureSecondaryCount})
              </button>
              <button type="button" role="tab" aria-pressed={opModalTab === 'all'} onClick={() => setOpModalTab('all')}>
                全部 {VISIBLE_BAN_OPERATORS.length}
              </button>
            </div>
            <div className="d-ban-op-tier-row">
              <div className="d-tabs d-ban-op-tier-tabs" role="group" aria-label="阶级筛选">
                <button type="button" aria-pressed={opModalTier === 'all'} onClick={() => setOpModalTier('all')}>全阶</button>
                {[1, 2, 3, 4, 5, 6].map(t => (
                  <button key={t} type="button" aria-pressed={opModalTier === t} onClick={() => setOpModalTier(t)}>
                    {ROMAN_TIER[t]}
                  </button>
                ))}
              </div>
              {classifiedBannedOps.all.length > 0 && (
                <button type="button" className="d-button d-small d-ban-op-clear-btn" onClick={clearBannedOperators}>
                  <RotateCcw size={12} />清空禁用干员
                </button>
              )}
            </div>
          </div>
          <div className="d-ban-operator-grid">
            {filteredModalOperators.length === 0 && fallbackModalOperators.ops.length > 0 && (
              <div className="d-ban-op-fallback-bar" role="status">
                <span>
                  「{opModalTab === 'banned' ? '已禁用' : '纯附加'}」中未命中「{opModalQuery.trim()}」，已自动展示全池匹配（{fallbackModalOperators.ops.length} 名）
                </span>
                <button
                  type="button"
                  className="d-button d-small"
                  onClick={() => {
                    setOpModalTab('all');
                    if (fallbackModalOperators.crossTier) setOpModalTier('all');
                  }}
                >
                  切至「全部 {VISIBLE_BAN_OPERATORS.length}」
                </button>
              </div>
            )}
            {(filteredModalOperators.length > 0 ? filteredModalOperators : fallbackModalOperators.ops).map(op => {
              const norm = normalizeBanOperatorName(op.name) || op.name;
              const isBanned = bannedOpNormSet.has(norm);
              const isUnowned = !isBanned && unownedOpNormSet.has(norm);
              return (
                <button
                  key={op.charId}
                  type="button"
                  data-testid={`ban-op-${op.name}`}
                  aria-pressed={isBanned}
                  className={`d-ban-op-card${op.isPureSecondary ? ' is-pure-sub' : ''}${isUnowned ? ' is-unowned' : ''}`}
                  title={`${op.name}（${ROMAN_TIER[op.tier] ?? op.tier}阶 · ${op.bonds.join('/')}）${isUnowned ? ' · 未拥有' : ''}`}
                  onClick={() => toggle('bannedOperators', op.name)}
                >
                  <OperatorAvatar name={op.name} tier={ROMAN_TIER[op.tier]} size="sm" showName={false} showTier={false} />
                  <span className="d-ban-op-card-meta">
                    <strong>{op.name}</strong>
                    <small>{ROMAN_TIER[op.tier]} · {op.bonds.slice(0, 2).join('/')}</small>
                  </span>
                  {isBanned && <span className="d-ban-op-card-tag">禁</span>}
                  {isUnowned && <span className="d-ban-op-card-tag is-unowned">未拥有</span>}
                </button>
              );
            })}
            {filteredModalOperators.length === 0 && fallbackModalOperators.ops.length === 0 && (
              <p className="d-muted d-ban-op-empty">
                {opModalTab === 'banned' && classifiedBannedOps.all.length === 0
                  ? `本局暂无已禁用干员，切换「纯附加」或「全部 ${VISIBLE_BAN_OPERATORS.length}」手动标记。`
                  : '未找到匹配的干员，请调整关键词或筛选条件。'}
              </p>
            )}
          </div>
        </div>
      </DesktopDialog>
    )}
    {dialog === 'help' && <DesktopDialog title="禁选与筛选帮助" onClose={() => setDialog(null)}><p>Windows 版通过本地实时采集自动从开局场景同步本局 Ban 盟约（需安装 Npcap 并以管理员身份启动），也可随时直接点击下方标签手动勾选或修改。</p><p>所有抓包数据仅在本机内存中处理，不保存原始包、不上传网络。附加盟约受限不代表其全部干员被禁，实际被禁的核心干员可在「手动禁用干员」中补充标记。</p><p>适配分衡量构筑风险，不是胜率。攻略标注「推导」的回合由多份资料补全，请根据经济、来牌与承压调整。</p></DesktopDialog>}
    {dialog === 'reset' && <DesktopDialog title="开始新局" onClose={() => setDialog(null)}><p>清空本局盟约与干员禁用条件，并回到 R1？</p><div className="d-inline"><button className="d-button" onClick={() => setDialog(null)}>保留本局</button><button className="d-button d-primary" onClick={() => void reset()}>确认开始新局</button></div>{resetError && <p role="alert">{resetError}</p>}</DesktopDialog>}
    {dialog === 'importShare' && <DesktopDialog title="导入分享码 / 阵容 JSON" onClose={() => setDialog(null)}>
      <p className="d-muted" style={{ margin: '0 0 8px' }}>粘贴群聊中的「PRTS#...」短分享码、旧版「PRTS1-...」离线码整段文本，或导出的阵容 JSON，即可一键保存至本地阵容库并跟打。</p>
      <textarea
        className="w-textarea"
        rows={6}
        style={{ width: '100%', boxSizing: 'border-box' }}
        aria-label="分享码或阵容 JSON"
        value={shareText}
        onChange={e => { setShareText(e.target.value); setShareError(''); setShareDuplicate(false); }}
        placeholder="粘贴 PRTS# 短分享码、旧版 PRTS1- 或阵容 JSON…"
      />
      {shareError && (
        <p
          role={shareDuplicate ? 'status' : 'alert'}
          style={{ color: shareDuplicate ? '#34d399' : '#ff8f89', margin: '6px 0 0' }}
        >
          {shareError}
        </p>
      )}
      <div className="d-inline" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
        <button type="button" className="d-button" onClick={() => setDialog(null)}>取消</button>
        {shareDuplicate && (
          <button
            type="button"
            className="d-button d-primary"
            onClick={() => {
              setShareText('');
              setShareError('');
              setShareDuplicate(false);
              setDialog(null);
              setStage('detail');
            }}
          >
            直接打开该阵容
          </button>
        )}
        <button type="button" className={shareDuplicate ? 'd-button' : 'd-button d-primary'} disabled={!shareText.trim() || shareBusy} onClick={() => void submitShareImport()}>
          {shareBusy ? '解析中…' : '导入并开始跟打'}
        </button>
      </div>
    </DesktopDialog>}
  </main>;
}, (prev, next) => {
  if (!prev.visible && !next.visible) return true;
  if (prev.visible !== next.visible) return false;
  return shallowPropsEqual(prev, next);
});
