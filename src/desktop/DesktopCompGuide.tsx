// 青逝痕 Tenkinoko 制作
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Heart, Map as MapIcon, Maximize2, Pencil, Search, Share2, Sparkles, Star, Trash2, X } from 'lucide-react';
import { TRANSFER_ITEM_RECIPES, type MetaCompGuide, type TransferItemRecipe } from '../data/strongholdData';
import { CURRENT_SEQUENCE_ID, resolveCompSequence } from '../data/seasonCatalog';
import { evaluateCompUnderBans, getRecommendedPaceForRound, matchesCovenantQuery, normalizeBanOperatorName, type BanPickState, type CompBanEvaluation } from '../utils/tacticalLogic';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { equipmentNames, isCorrection, mentionedOperators, roundGuideTargets, roundTierBadge, ROUND_PACE_HINT, type GuideOperator } from '../mobile/guideContent';
import { StrategyBadge } from '../components/StrategyBadge';
import { CovenantEmblemSvg, TransferEquipmentSvg } from '../components/StrongholdSvgIcons';
import { DesktopDialog } from './DesktopDialog';
import { EquipIcon } from './EquipIcon';
import { loadoutSummary, summarizeBlockedReasons } from '../components/guidePresentation';
import { TacticalRichText } from '../components/TacticalRichText';
import { tokenizeTacticalText } from '../shared/tacticalTextHighlight';
import { TacticalOperatorCard } from '../components/TacticalOperatorCard';
import { detectUnownedOperatorsFromReport } from '../utils/operatorOwnership';
import { CompCommentsPanel } from '../components/CompCommentsPanel';
import type { PlazaSession } from '../shared/plazaApi';
import { createPreferredShareCode } from '../shared/lineupShareCode';
import { ESCAPE_PRIORITY, hasBlockingEscapeLayer, useEscapeLayer } from '../shared/escapeStack';
import type { BattleReport } from './battleReportData';
import { buildCompGuideTransitionCard, buildStaticCompGuideTacticalBrief, computeFittingLoadoutCount, parseHeaderCovenant, transferRecipientLabel } from './compGuideTacticalBrief';
import { metaCompGuideToWorkshopLineup, type WorkshopFormation } from './lineupWorkshopModel';
import { getConfiguredWorkshopMaps, WorkshopMapPreview } from './WorkshopMapPreview';
import { useResolvedLineupImage } from './lineupImageStore';
import { advanceMediaElementFallback } from '../shared/prtsEndpoints';
import { ShopTargetInlineBar } from './ShopTargetModal';
import type { ShopOverlayBarState } from './useShopOverlayController';

const OperatorDetails = lazy(() => import('../components/OperatorDetails').then(m => ({ default: m.OperatorDetails })));

const sessionGeneratedInfographicCache = new Map<string, string>();
const EQUIPMENT_SPLIT_RE = new RegExp(`(${equipmentNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
const EQUIPMENT_NAME_SET = new Set<string>(equipmentNames);

function cleanMd(value: string): string {
  return value
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/`([^`\n]+?)`/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .trim();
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

function EquipmentText({ text }: { text: string }) {
  const cleaned = cleanMd(text);
  const segs = tokenizeTacticalText(cleaned);
  return (
    <>
      {segs.map((seg, segIdx) => {
        if (seg.tone !== 'plain') {
          return (
            <span key={`s-${segIdx}`} className={`prts-hl-${seg.tone}`} data-hl-tone={seg.tone}>
              {seg.text}
            </span>
          );
        }
        return (
          <React.Fragment key={`s-${segIdx}`}>
            {seg.text.split(EQUIPMENT_SPLIT_RE).map((part, index) => (
              EQUIPMENT_NAME_SET.has(part) ? <mark key={index}>{part}</mark> : part
            ))}
          </React.Fragment>
        );
      })}
    </>
  );
}

function parsePhaseRoundBounds(roundsText: string): { start: number; end: number } | null {
  const nums = roundsText.match(/\d+/g)?.map(n => Number(n)).filter(n => Number.isFinite(n) && n >= 1 && n <= 15) ?? [];
  if (nums.length === 0) return null;
  const start = nums[0];
  const end = nums.length >= 2 ? Math.max(start, nums[nums.length - 1]) : start;
  return { start, end };
}

function TransferRecipeModalCard({ recipe: r, recipients }: { recipe: TransferItemRecipe; recipients?: string[] }) {
  const matched = recipients !== undefined;
  return (
    <article className={`d-transfer-modal-card${matched ? ' is-matched' : ''}`}>
      <div className="d-transfer-modal-head">
        <span className="d-transfer-modal-cat">{r.category}</span>
        <div className="d-inline">
          {r.isNew && <span className="d-transfer-modal-new">NEW</span>}
          {matched && <span className="d-transfer-modal-badge">本阵容关联</span>}
        </div>
      </div>
      <div className="d-transfer-modal-formula">
        <TransferEquipmentSvg itemKey="变形同构体" size={34} />
        <span className="d-formula-op">+</span>
        <span className="d-transfer-modal-part">
          <TransferEquipmentSvg itemKey={r.baseEquipmentName} tier={r.equipmentTier} size={34} />
          <small>{r.baseEquipmentName}</small>
        </span>
        <span className="d-formula-op">=</span>
        <span className="d-transfer-modal-result">
          <CovenantEmblemSvg name={r.targetCovenant} size={20} />
          <strong>{r.targetCovenant}</strong>
        </span>
      </div>
      <div className="d-transfer-modal-meta">
        <span>白嫖干员：{r.freeSourceOperators.join(' / ') || '商店购买'}</span>
        <span>{matched ? transferRecipientLabel(recipients) : `通用推荐：${r.bestRecipients.join(' / ')}`}</span>
      </div>
      <p className="d-transfer-modal-note">{r.tacticalNote}</p>
    </article>
  );
}

const guideTabs = ['全局思路', '阵容评论', '全回合轴'] as const;
type GuideTab = (typeof guideTabs)[number];

function resolveGuideTab(value?: GuideTab | '打法与出装'): GuideTab {
  if (value === '阵容评论' || value === '全回合轴') return value;
  return '全局思路';
}

interface Props {
  active?: boolean;
  comp: MetaCompGuide; evaluations: CompBanEvaluation[]; evaluation?: CompBanEvaluation; bans: BanPickState; round: number;
  liveRound?: number | null; liveReport?: BattleReport | null; autoFollowRound?: boolean; onToggleAutoFollow?(): void;
  onRound(round: number): void; onSelectComp(id: string): void; onBack(): void;
  onOpenImage(url: string, title: string): void; onTransfers?(): void; onCovenants?: () => void;
  customMapPositions?: Record<string, WorkshopFormation[]>;
  onEditWorkshop?(): void;
  onDeleteOnline?(): Promise<void> | void;
  defaultTab?: GuideTab | '打法与出装';
  isFavorite?: boolean;
  onToggleFavorite?(): void;
  isLiked?: boolean;
  onToggleLike?(): void;
  plazaSession?: PlazaSession | null;
  onRequireAuth?(hint?: string): void;
  onCommentCountChange?(compId: string, count: number): void;
  shopOverlay?: ShopOverlayBarState;
  isPreviewMode?: boolean;
  onNewMatch?(): void;
}

export const DesktopCompGuide = React.memo(function DesktopCompGuide({ active = true, comp, evaluations, evaluation: precomputedEvaluation, bans, round, liveRound, liveReport = null, autoFollowRound, onToggleAutoFollow, onRound, onSelectComp, onBack, onOpenImage, onTransfers, customMapPositions, onEditWorkshop, onDeleteOnline, defaultTab = '全局思路', isFavorite = false, onToggleFavorite, isLiked = false, onToggleLike, plazaSession = null, onRequireAuth, onCommentCountChange, shopOverlay, isPreviewMode = false }: Props) {
  const [phaseOverride, setPhaseOverride] = useState<number | null>(null);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const [dialog, setDialog] = useState<'strategy' | 'equipment' | 'transfers' | 'mapPositions' | null>(null);
  const [operator, setOperator] = useState<GuideOperator | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState('');
  useEffect(() => {
    if (!active) {
      setSwitcherOpen(false);
      setDialog(null);
      setOperator(null);
    }
  }, [active]);
  const [tab, setTab] = useState<GuideTab>(() => resolveGuideTab(defaultTab));
  const [commentsCompId, setCommentsCompId] = useState(() => tab === '阵容评论' ? comp.id : null);
  const [refTab, setRefTab] = useState<'map' | 'image'>('map');
  const [generatedInfographic, setGeneratedInfographic] = useState<string>(() => sessionGeneratedInfographicCache.get(comp.id) ?? '');
  const [generatingInfographic, setGeneratingInfographic] = useState(false);
  const [infographicError, setInfographicError] = useState('');
  const [shareFeedback, setShareFeedback] = useState<'idle' | 'busy' | 'short' | 'offline' | 'error'>('idle');
  const shareTimerRef = useRef<number | null>(null);
  const confirmUnpublishTimerRef = useRef<number | null>(null);
  const activeCompIdRef = useRef<string>(comp.id);
  activeCompIdRef.current = comp.id;
  const switcherWrapRef = useRef<HTMLDivElement>(null);
  const switcherInputRef = useRef<HTMLInputElement>(null);
  const wheelLastStepRef = useRef(0);
  const activeRound = useRef<HTMLButtonElement>(null);
  const pace = useMemo(() => getRecommendedPaceForRound(comp, round), [comp, round]);
  const automaticIndex = Math.max(0, comp.phases.findIndex(phase => phase.phaseName === pace.activePhaseName));
  const phaseIndex = phaseOverride ?? automaticIndex;
  const phase = comp.phases[phaseIndex] || comp.phases[0];
  const unownedOperatorEvidence = useMemo(
    () => detectUnownedOperatorsFromReport(liveReport),
    [liveReport],
  );
  const evaluation = useMemo(
    () => precomputedEvaluation
      ?? evaluations.find(ev => ev.comp.id === comp.id)
      ?? evaluateCompUnderBans(comp, bans, { unownedOperators: unownedOperatorEvidence }),
    [bans, comp, evaluations, precomputedEvaluation, unownedOperatorEvidence],
  );
  const staticBrief = useMemo(
    () => buildStaticCompGuideTacticalBrief({ comp, phaseIndex, bans, evaluation }),
    [bans, comp, evaluation, phaseIndex],
  );
  const transitionCard = useMemo(
    () => buildCompGuideTransitionCard({ comp, phaseIndex, round, bans, evaluation, liveReport }),
    [bans, comp, evaluation, liveReport, phaseIndex, round],
  );
  const brief = useMemo(
    () => ({ ...staticBrief, transitionCard }),
    [staticBrief, transitionCard],
  );
  const transferRecipients = useMemo(() => new Map(brief.allFeaturedLoadouts
    .filter(item => item.kind === 'transfer').map(item => [item.id, item.recipients])), [brief.allFeaturedLoadouts]);
  const transferRecipeGroups = useMemo(() => {
    const matched: TransferItemRecipe[] = [];
    const others: TransferItemRecipe[] = [];
    for (const r of TRANSFER_ITEM_RECIPES) {
      if (transferRecipients.has(r.id)) matched.push(r);
      else others.push(r);
    }
    return { matched, others };
  }, [transferRecipients]);
  const hasBanConflict = evaluation.status === 'blocked' || evaluation.blockedReasons.length > 0;
  const configuredMaps = useMemo(() => getConfiguredWorkshopMaps(customMapPositions), [customMapPositions]);
  const hasCustomMaps = configuredMaps.length > 0;
  const resolvedStoredImage = useResolvedLineupImage(comp.imageUrl);
  const effectiveInfographicUrl = resolvedStoredImage || generatedInfographic;
  const hasInfographicImage = Boolean(effectiveInfographicUrl);
  const hasBothRefModes = hasCustomMaps && hasInfographicImage;
  const activeRefTab: 'map' | 'image' = hasBothRefModes ? refTab : hasCustomMaps ? 'map' : 'image';
  const isRefEmpty = !hasCustomMaps && !hasInfographicImage;
  const bannedStageChips = brief.covenantChips.filter(chip => chip.isBanned);
  const bannedOpNormSet = useMemo(
    () => new Set(bans.bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [bans.bannedOperators],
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
  const isGuideOpBanned = (rawName: string): boolean => {
    if (bannedOpNormSet.size === 0) return false;
    const parts = rawName.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
    return parts.length > 0 && parts.every(p => bannedOpNormSet.has(p));
  };
  const isGuideOpUnowned = (rawName: string): boolean => {
    if (unownedOpNormSet.size === 0) return false;
    const parts = rawName.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
    return parts.length > 0 && parts.every(p => unownedOpNormSet.has(p));
  };
  const guideOpReplacement = (rawName: string) => {
    if (bannedOpNormSet.size > 0) {
      const rawParts = rawName.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
      if (rawParts.length > 0 && rawParts.every(p => bannedOpNormSet.has(p))) return undefined;
    }
    const rawClean = normalizeBanOperatorName(rawName);
    const direct = rawClean ? unownedEvidenceByNorm.get(rawClean) : undefined;
    if (direct) return direct;
    const parts = rawName.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
    return parts.length > 0 && parts.every(p => unownedOpNormSet.has(p))
      ? unownedEvidenceByNorm.get(parts[0])
      : undefined;
  };
  const allLoadouts = brief.allFeaturedLoadouts;
  const loadoutViewportRef = useRef<HTMLDivElement>(null);
  const loadoutFooterRef = useRef<HTMLDivElement>(null);
  const [visibleLoadoutCount, setVisibleLoadoutCount] = useState<number>(() => allLoadouts.length);
  const extraLoadoutsCount = Math.max(0, allLoadouts.length - visibleLoadoutCount);
  const loadoutListSignature = useMemo(
    () => allLoadouts.map(item => (item.kind === 'transfer' ? `t:${item.id}` : `e:${item.trapId || item.name}`)).join('|'),
    [allLoadouts],
  );
  const lastMeasuredKeyRef = useRef('');
  const remeasureLoadouts = useCallback((force = false) => {
    const vp = loadoutViewportRef.current;
    if (!vp || allLoadouts.length === 0) {
      lastMeasuredKeyRef.current = '';
      setVisibleLoadoutCount(allLoadouts.length);
      return;
    }
    const vpHeight = vp.clientHeight;
    if (vpHeight <= 0) {
      const parentH = vp.parentElement?.clientHeight ?? 0;
      if (parentH > 0 && vp.clientWidth > 0) {
        const fontScale = document.documentElement.dataset.fontScale || 'std';
        const zeroKey = `0|${fontScale}|${loadoutListSignature}`;
        if (force || zeroKey !== lastMeasuredKeyRef.current) {
          lastMeasuredKeyRef.current = zeroKey;
          setVisibleLoadoutCount(prev => (prev === 0 ? prev : 0));
        }
      }
      return;
    }
    const fontScale = document.documentElement.dataset.fontScale || 'std';
    const measureKey = `${vpHeight}|${fontScale}|${loadoutListSignature}`;
    if (!force && measureKey === lastMeasuredKeyRef.current) return;
    lastMeasuredKeyRef.current = measureKey;
    const footerEl = loadoutFooterRef.current;
    const cardGap = 7;
    const footerContrib = footerEl ? footerEl.offsetHeight + cardGap : 0;
    const fullAvailHeight = vpHeight + footerContrib;
    const style = window.getComputedStyle(vp);
    const gapPx = Number.parseFloat(style.rowGap || style.gap || '6') || 6;
    const footerReservePx = footerEl ? footerEl.offsetHeight + cardGap : 28;
    vp.classList.add('is-measuring');
    const rows = Array.from(vp.querySelectorAll<HTMLElement>(':scope > .d-brief-loadout-row'));
    const heights = rows.map(r => r.getBoundingClientRect().height);
    vp.classList.remove('is-measuring');
    if (heights.length === 0 || heights.every(h => h <= 0)) return;
    const next = computeFittingLoadoutCount(heights, fullAvailHeight, gapPx, footerReservePx);
    setVisibleLoadoutCount(prev => (prev === next ? prev : next));
  }, [allLoadouts.length, loadoutListSignature]);
  useLayoutEffect(() => {
    lastMeasuredKeyRef.current = '';
    setVisibleLoadoutCount(allLoadouts.length);
  }, [allLoadouts.length, comp.id, phaseIndex, loadoutListSignature]);
  useLayoutEffect(() => {
    if (!active || typeof window === 'undefined') return;
    let rafId = 0;
    const scheduleMeasure = (force = false) => {
      if (rafId) {
        if (!force) return;
        window.cancelAnimationFrame(rafId);
      }
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          remeasureLoadouts(force);
        });
      } else {
        remeasureLoadouts(force);
      }
    };
    remeasureLoadouts(true);
    const vp = loadoutViewportRef.current;
    if (!vp) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => scheduleMeasure(false)) : null;
    ro?.observe(vp);
    if (vp.parentElement) ro?.observe(vp.parentElement);
    const mo = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => scheduleMeasure(true))
      : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-font-scale'] });
    return () => {
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [active, remeasureLoadouts, loadoutListSignature, phase.fieldOperators.length, brief.prepWarnings.length]);
  const openOverflowLoadoutsDialog = useCallback(() => {
    const hiddenItems = allLoadouts.slice(visibleLoadoutCount);
    const hasNonTransfer = hiddenItems.some(item => item.kind !== 'transfer');
    setDialog(hasNonTransfer ? 'equipment' : 'transfers');
  }, [allLoadouts, visibleLoadoutCount]);
  const isLocalCommentsOnly = comp.sourceKind === 'custom' && !comp.cloudCompId;
  const unitTiers = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of comp.phases) {
      for (const op of item.fieldOperators) {
        if (op.tier) map.set(op.name, op.tier);
      }
    }
    return map;
  }, [comp.phases]);
  useEffect(() => {
    setPhaseOverride(null);
    setDialog(null);
    setOperator(null);
    setSwitcherOpen(false);
    setSwitcherQuery('');
    setConfirmUnpublish(false);
    if (confirmUnpublishTimerRef.current !== null) {
      window.clearTimeout(confirmUnpublishTimerRef.current);
      confirmUnpublishTimerRef.current = null;
    }
    const nextTab = resolveGuideTab(defaultTab);
    setTab(nextTab);
    setCommentsCompId(nextTab === '阵容评论' ? comp.id : null);
    setRefTab(hasCustomMaps ? 'map' : 'image');
    setGeneratedInfographic(sessionGeneratedInfographicCache.get(comp.id) ?? '');
    setGeneratingInfographic(false);
    setInfographicError('');
    setShareFeedback('idle');
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = null;
    }
  }, [comp.id, defaultTab, hasCustomMaps]);
  useEffect(() => {
    if (active) return;
    setDialog(null);
    setOperator(null);
    setSwitcherOpen(false);
    setSwitcherQuery('');
    setConfirmUnpublish(false);
    if (confirmUnpublishTimerRef.current !== null) {
      window.clearTimeout(confirmUnpublishTimerRef.current);
      confirmUnpublishTimerRef.current = null;
    }
  }, [active]);
  useEffect(() => () => {
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = null;
    }
    if (confirmUnpublishTimerRef.current !== null) {
      window.clearTimeout(confirmUnpublishTimerRef.current);
      confirmUnpublishTimerRef.current = null;
    }
  }, []);
  useEffect(() => { setPhaseOverride(null); }, [round]);
  useEffect(() => { if (active && tab === '全回合轴') activeRound.current?.scrollIntoView({ block: 'center' }); }, [active, tab, round, comp.id]);

  // Unified Escape stack: Esc closes comp switcher popover before MetaCompsView exits detail
  useEscapeLayer(active && switcherOpen, ESCAPE_PRIORITY.POPOVER, () => setSwitcherOpen(false));

  useEffect(() => {
    if (!switcherOpen) return;
    const timer = window.setTimeout(() => switcherInputRef.current?.focus(), 20);
    const onPointerDown = (e: MouseEvent) => {
      if (switcherWrapRef.current && !switcherWrapRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [switcherOpen]);

  const selectRound = useCallback((value: number) => {
    setPhaseOverride(null);
    onRound(Math.max(1, Math.min(15, value)));
  }, [onRound]);

  // Left / Right arrow keys step rounds when no input or modal is focused
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      if (dialog || operator || switcherOpen || hasBlockingEscapeLayer(ESCAPE_PRIORITY.POPOVER)) return;
      e.preventDefault();
      if (e.key === 'ArrowLeft' && round > 1) selectRound(round - 1);
      else if (e.key === 'ArrowRight' && round < 15) selectRound(round + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, dialog, operator, round, selectRound, switcherOpen]);

  const handleSelectPhaseTab = useCallback((index: number, itemRounds: string) => {
    const bounds = parsePhaseRoundBounds(itemRounds);
    if (bounds && (round < bounds.start || round > bounds.end)) {
      const nextPace = getRecommendedPaceForRound(comp, bounds.start);
      const nextAutoIdx = Math.max(0, comp.phases.findIndex(p => p.phaseName === nextPace.activePhaseName));
      onRound(bounds.start);
      setPhaseOverride(index === nextAutoIdx ? null : index);
      return;
    }
    setPhaseOverride(index === automaticIndex ? null : index);
  }, [automaticIndex, comp, onRound, round]);

  const handleRoundPanelWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    const actionScroll = (target?.closest('.d-round-action-scroll') ?? target?.closest('.d-round-action')) as HTMLElement | null;
    if (actionScroll && actionScroll.scrollHeight > actionScroll.clientHeight + 2) {
      const scrollingDown = e.deltaY > 0;
      const atTop = actionScroll.scrollTop <= 0;
      const atBottom = actionScroll.scrollTop + actionScroll.clientHeight >= actionScroll.scrollHeight - 1;
      if ((scrollingDown && !atBottom) || (!scrollingDown && !atTop)) return;
    }
    if (Math.abs(e.deltaY) < 4) return;
    const now = Date.now();
    if (now - wheelLastStepRef.current < 110) return;
    wheelLastStepRef.current = now;
    if (e.deltaY > 0 && round < 15) selectRound(round + 1);
    else if (e.deltaY < 0 && round > 1) selectRound(round - 1);
  }, [round, selectRound]);

  const activeSeq = resolveCompSequence(comp.seasonId);
  const switcherCandidates = useMemo(() => {
    const seqPool = evaluations.filter(ev => resolveCompSequence(ev.comp.seasonId) === activeSeq);
    const kw = switcherQuery.trim().toLowerCase();
    return seqPool
      .filter(ev => {
        if (!kw) return true;
        return (
          ev.comp.title.toLowerCase().includes(kw)
          || ev.comp.covenants.some(c => matchesCovenantQuery(c, kw))
          || ev.comp.phases.some(p => p.fieldOperators.some(op => op.name.toLowerCase().includes(kw)))
        );
      })
      .sort((a, b) => b.score - a.score);
  }, [activeSeq, evaluations, switcherQuery]);

  const close = useCallback(() => { setDialog(null); setOperator(null); }, []);
  const firstSentence = (value: string) => cleanMd(value).split(/[。；]/)[0];
  const action = cleanMd(pace.currentAction || comp.strategistTip);
  const titleText = comp.title.trim();
  const coreHighlightText = cleanMd(comp.coreHighlight);
  const subtitleText = cleanMd(comp.subtitle);
  const strategistText = comp.strategist.trim();
  const focused = useMemo(
    () => phaseOverride === null ? roundGuideTargets(comp, phase, action, pace.recommendedTier).focused : null,
    [comp, phase, action, pace.recommendedTier, phaseOverride],
  );
  const dialogTitle = operator?.name || ({ strategy: '全局思路与运营详情', equipment: '核心装备与技能', transfers: '盟约转职合成速查', mapPositions: '站位预览' }[dialog || 'strategy']);
  const handleCopyShareCode = async () => {
    if (shareFeedback === 'busy') return;
    setShareFeedback('busy');
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = null;
    }
    try {
      const lineup = metaCompGuideToWorkshopLineup(comp, undefined, {
        targetSeasonId: comp.seasonId || (activeSeq === 'seq0' ? 'seq0' : undefined),
      });
      const { mode, message } = await createPreferredShareCode(lineup);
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
      if (!copied) {
        throw new Error('Clipboard unavailable');
      }
      setShareFeedback(mode === 'short' ? 'short' : 'offline');
    } catch {
      setShareFeedback('error');
    } finally {
      shareTimerRef.current = window.setTimeout(() => {
        shareTimerRef.current = null;
        setShareFeedback('idle');
      }, 2000);
    }
  };
  const handleGenerateInfographic = async () => {
    if (generatingInfographic) return;
    const targetCompId = comp.id;
    setGeneratingInfographic(true);
    setInfographicError('');
    try {
      const { renderLineupInfographic } = await import('./lineupInfographic');
      const rendered = await renderLineupInfographic(
        metaCompGuideToWorkshopLineup(comp, undefined, {
          targetSeasonId: comp.seasonId || (activeSeq === 'seq0' ? 'seq0' : undefined),
        }),
      );
      sessionGeneratedInfographicCache.set(targetCompId, rendered.previewDataUrl);
      if (targetCompId !== activeCompIdRef.current) return;
      setGeneratedInfographic(rendered.previewDataUrl);
      setRefTab('image');
    } catch {
      if (targetCompId !== activeCompIdRef.current) return;
      setInfographicError('生成一图流失败，请重试');
    } finally {
      if (targetCompId === activeCompIdRef.current) {
        setGeneratingInfographic(false);
      }
    }
  };

  return <div className={`d-guide${shopOverlay ? ' has-shop-bar' : ''}`} data-testid="desktop-guide">
    <header className="d-guide-header d-panel">
      {!isPreviewMode && (
        <button data-testid="back-to-ban-select" className="d-button" title="返回列表 (Esc / 鼠标侧键)" onClick={onBack}><ArrowLeft size={15} />返回</button>
      )}
      <div className="d-guide-title">
        <h1 title={titleText || '未命名草稿'} className={titleText ? undefined : 'd-guide-placeholder'}>
          {activeSeq === 'seq0' && (
            <span className="w-seq-pill is-seq0" style={{ marginRight: 7, verticalAlign: 'middle' }} title="历史序列 0 归档攻略（旧版本留存，部分干员或装备与当前赛季不同）">
              序列 0 · 历史归档
            </span>
          )}
          {titleText || '未命名草稿'}
        </h1>
      </div>
      {!isPreviewMode && (
      <div className="d-comp-switcher-wrap" ref={switcherWrapRef}>
        <button
          type="button"
          className={`d-button d-comp-switcher-btn${switcherOpen ? ' is-open' : ''}`}
          aria-label="快速切换当前跟打阵容"
          aria-expanded={switcherOpen}
          aria-haspopup="listbox"
          onClick={() => {
            setSwitcherOpen(v => !v);
            setSwitcherQuery('');
          }}
        >
          <span>切换阵容</span>
          <ChevronDown size={13} className={switcherOpen ? 'is-open' : undefined} />
        </button>
        {switcherOpen && (
          <div className="d-comp-switcher-popover" role="listbox" aria-label="切换当前序列阵容">
            <label className="d-comp-switcher-search">
              <Search size={12} aria-hidden="true" />
              <input
                ref={switcherInputRef}
                type="search"
                value={switcherQuery}
                onChange={e => setSwitcherQuery(e.target.value)}
                placeholder="搜阵容名 / 干员 / 盟约…"
              />
              {switcherQuery && (
                <button type="button" aria-label="清空搜索" onClick={() => setSwitcherQuery('')}>
                  <X size={11} />
                </button>
              )}
            </label>
            <div className="d-comp-switcher-list">
              {switcherCandidates.map(ev => {
                const isCurrent = ev.comp.id === comp.id;
                return (
                  <button
                    key={ev.comp.id}
                    type="button"
                    role="option"
                    aria-selected={isCurrent}
                    className={`d-comp-switcher-item${isCurrent ? ' is-current' : ''}`}
                    onClick={() => {
                      setSwitcherOpen(false);
                      setSwitcherQuery('');
                      if (!isCurrent) onSelectComp(ev.comp.id);
                    }}
                  >
                    <span className="d-comp-switcher-item-title">{ev.comp.title}</span>
                    <span className={`d-comp-switcher-score is-${ev.status}`} title={ev.statusLabel}>
                      {ev.statusLabel.includes(String(ev.score)) ? ev.statusLabel : `${ev.statusLabel} · ${ev.score}分`}
                    </span>
                  </button>
                );
              })}
              {switcherCandidates.length === 0 && (
                <p className="d-muted d-comp-switcher-empty">未找到匹配阵容</p>
              )}
            </div>
          </div>
        )}
      </div>
      )}
      <div className="d-tags d-header-covenants">{comp.covenants.map(cov => {
        const { count, name, qual, isCore, isRequired, hit, title } = parseHeaderCovenant(cov, bans.bannedCovenants);
        const cls = ['d-hcov-pill', isCore ? 'is-core' : 'is-sub', isRequired ? 'is-required' : 'is-optional', hit ? 'is-hit' : ''].filter(Boolean).join(' ');
        return <span key={cov} className={cls} title={title}>
          {count && <em className="d-hcov-count">{count}</em>}
          <strong className="d-hcov-name">{name}</strong>
          {qual && <small className="d-hcov-qual">{qual}</small>}
        </span>;
      })}</div>
      {hasCustomMaps && <button type="button" className="d-button" onClick={() => setDialog('mapPositions')}><MapIcon size={14} />站位预览</button>}
      {onToggleLike && (comp.sourceKind !== 'custom' || comp.cloudCompId) && (
        <button
          type="button"
          className={`d-button d-like-header-btn${isLiked ? ' is-liked' : ''}`}
          aria-pressed={isLiked}
          title={isLiked ? '取消点赞' : '点赞阵容'}
          onClick={onToggleLike}
        >
          <Heart size={14} fill={isLiked ? 'currentColor' : 'none'} />
          <span>{typeof comp.likeCount === 'number' ? comp.likeCount : 0}</span>
        </button>
      )}
      {onToggleFavorite && <button type="button" className={`d-button d-fav-header-btn${isFavorite ? ' is-fav' : ''}`} aria-pressed={isFavorite} title={isFavorite ? '取消收藏' : '收藏阵容'} onClick={onToggleFavorite}><Star size={14} fill={isFavorite ? 'currentColor' : 'none'} />{isFavorite ? '已收藏' : '收藏'}</button>}
      {!isPreviewMode && (
      <button
        type="button"
        className={`d-button d-share-header-btn${shareFeedback === 'short' || shareFeedback === 'offline' ? ' is-copied' : shareFeedback === 'error' ? ' is-error' : ''}`}
        disabled={shareFeedback === 'busy'}
        title="生成并复制阵容短分享码（离线自动回退 PRTS1 分享码）"
        onClick={() => void handleCopyShareCode()}
      >
        {shareFeedback === 'short' || shareFeedback === 'offline' ? <Check size={14} /> : <Share2 size={14} />}
        <span>
          {shareFeedback === 'short'
            ? '已复制短码'
            : shareFeedback === 'offline'
              ? '已复制离线码'
              : shareFeedback === 'error'
                ? '复制失败'
                : '分享码'}
        </span>
      </button>
      )}
      {onEditWorkshop && <button type="button" className="d-button" onClick={onEditWorkshop}><Pencil size={14} />编辑阵容</button>}
      {onDeleteOnline && (
        <button
          type="button"
          className={`d-button d-delete-header-btn${confirmUnpublish ? ' is-confirm' : ''}`}
          disabled={unpublishing}
          title={confirmUnpublish ? '再次点击确认从云端下架该阵容' : '下架此线上阵容'}
          onClick={() => {
            if (unpublishing) return;
            if (!confirmUnpublish) {
              setConfirmUnpublish(true);
              if (confirmUnpublishTimerRef.current !== null) {
                window.clearTimeout(confirmUnpublishTimerRef.current);
              }
              confirmUnpublishTimerRef.current = window.setTimeout(() => {
                confirmUnpublishTimerRef.current = null;
                setConfirmUnpublish(false);
              }, 3200);
              return;
            }
            if (confirmUnpublishTimerRef.current !== null) {
              window.clearTimeout(confirmUnpublishTimerRef.current);
              confirmUnpublishTimerRef.current = null;
            }
            setConfirmUnpublish(false);
            setUnpublishing(true);
            void Promise.resolve(onDeleteOnline()).catch(() => {}).finally(() => setUnpublishing(false));
          }}
        >
          <Trash2 size={14} />
          <span>{unpublishing ? '下架中…' : confirmUnpublish ? '确认下架?' : '下架'}</span>
        </button>
      )}
    </header>
    {shopOverlay && (
      <div className="d-guide-shop-strip">
        <ShopTargetInlineBar
          variant="guide"
          enabled={shopOverlay.enabled}
          onToggleEnabled={shopOverlay.onToggleEnabled}
          onOpenModal={() => shopOverlay.onOpenModal('pick')}
          targets={shopOverlay.targets}
          covenants={shopOverlay.covenants}
          hasExplicitComp={true}
          compTitle={comp.title}
          syncRound={shopOverlay.syncRound}
          shortcut=""
          safeGpu={shopOverlay.safeGpu}
        />
      </div>
    )}
    <div className="d-guide-grid">
        <section className="d-panel d-phase-panel" aria-label="当前阶段阵容" data-phase-name={phase.phaseName}>
          <div className="d-phase-header"><div className="d-phase-toolbar"><div className="d-phase-tabs" aria-label="阵容阶段">
            {comp.phases.map((item, index) => <button key={item.phaseName} aria-pressed={phaseIndex === index} title={item.phaseName} onClick={() => handleSelectPhaseTab(index, item.rounds)}>{index + 1} · {item.rounds}</button>)}
          </div><section className="d-bench" aria-label="整备区"><strong>整备区</strong><div className="d-bench-ops">
            {phase.benchOperators.map((op, index) => {
              const banned = isGuideOpBanned(op.name);
              const unowned = !banned && isGuideOpUnowned(op.name);
              const replacement = unowned ? guideOpReplacement(op.name) : undefined;
              const unavailableLabel = banned ? '本局已禁用' : unowned ? '未拥有' : '';
              return <button key={`${op.name}-${index}`} className={banned ? 'is-banned' : unowned ? 'is-unowned' : undefined} aria-label={unavailableLabel ? `查看${op.name}详情（${unavailableLabel}${replacement ? `，原型${replacement.substituteName}` : ''}）` : `查看${op.name}详情`} title={unavailableLabel ? `${op.name}（${unavailableLabel}${replacement ? ` · 原型：${replacement.substituteName}` : ''}）` : op.name} onClick={() => setOperator({ ...op, role: '整备区' })}><OperatorAvatar name={replacement?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} eager />{(banned || unowned) && <span className={`d-bench-ban-dot${unowned ? ' is-unowned' : ''}`} aria-hidden="true">{banned ? '禁' : replacement ? `未拥有·${replacement.substituteName}` : '未拥有'}</span>}</button>;
            })}
          </div>{!phase.benchOperators.length && <span className="d-muted">无需固定挂件 · 留对子</span>}</section></div></div>
          <div className="d-phase-body" key={comp.id}>
            <div className="d-section-head d-phase-name"><h3>{phase.phaseName} <small>上场 {phase.fieldOperators.length} 人</small></h3>{phaseOverride !== null ? <button className="d-text-button" onClick={() => setPhaseOverride(null)}>返回 R{round} 对应阶段</button> : <span className="d-muted">{phase.shopTier}</span>}</div>
            <div className="d-field-ops">{phase.fieldOperators.length > 0
              ? phase.fieldOperators.map((op, index) => <TacticalOperatorCard key={`${op.name}-${index}`} compId={comp.id} operator={op}
                  className="d-deploy-card" focused={focused?.has(op)} isBanned={isGuideOpBanned(op.name)} isUnowned={isGuideOpUnowned(op.name)} substitute={guideOpReplacement(op.name)} eager onSelect={setOperator} />)
              : <div className="d-field-ops-empty">暂未配置本阶段上阵干员</div>}</div>
            <div className="d-tactical-brief">
              <section className="d-brief-card d-brief-ops-card">
                <div className="d-section-head d-brief-card-head">
                  <h3>本阶要点</h3>
                  <div className="d-brief-head-meta">
                    {bannedStageChips.length > 0 && (
                      <span
                        className="d-brief-banned-tag"
                        title={`本局已禁选：${bannedStageChips.map(c => c.name).join('、')}`}
                      >
                        禁选：{bannedStageChips.map(c => c.name).join('/')}
                      </span>
                    )}
                    {brief.bannedStageOperatorsSummary && (
                      <span
                        className="d-brief-banned-tag is-op-ban"
                        title={`本局禁用关联干员：${brief.bannedStageOperators.join('、')}`}
                      >
                        {brief.bannedStageOperatorsSummary}
                      </span>
                    )}
                    {phase.covenantTarget && (
                      <span className="d-brief-target-pill" title={phase.covenantTarget}>
                        {phase.covenantTarget}
                      </span>
                    )}
                  </div>
                </div>
                <div className="d-brief-ops-scroll">
                  {brief.allActionBullets.length > 0 ? (
                    <ul className="d-key-actions">
                      {brief.allActionBullets.map((line, index) => (
                        <li key={index}><TacticalRichText text={cleanMd(line)} /></li>
                      ))}
                    </ul>
                  ) : (
                    <p className="d-brief-empty-note">按当前推荐本数平稳搜牌过渡</p>
                  )}
                </div>
                {brief.transitionCard.kind === 'next-phase' ? (() => {
                  const tc = brief.transitionCard;
                  const shownIncoming = tc.incomingOps.slice(0, 4);
                  const extraIncoming = Math.max(0, tc.incomingOps.length - 4) + tc.overflowIncomingCount;
                  return (
                    <div className="d-brief-transition">
                      <div className="d-brief-transition-line">
                        <span className="d-brief-transition-lead">
                          下阶 {tc.nextPhaseLabel}{tc.nextShopTier ? `（${tc.nextShopTier}）` : ''}
                        </span>
                        {shownIncoming.length > 0 && (
                          <div className="d-brief-op-chips">
                            {shownIncoming.map(op => (
                              <button
                                key={op.name}
                                type="button"
                                className={`d-brief-op-chip${op.inShop ? ' is-in-shop' : ''}`}
                                title={op.inShop ? `${op.name} · 商店实时在售` : op.name}
                                onClick={() => setOperator({ name: op.name, tier: op.tier || '', role: op.isCore ? '核心补强' : '下阶上阵' })}
                              >
                                <OperatorAvatar name={guideOpReplacement(op.name)?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} />
                                <span className="d-brief-op-name">{op.name}</span>
                              </button>
                            ))}
                            {extraIncoming > 0 && (
                              <span className="d-brief-more">+{extraIncoming}人</span>
                            )}
                          </div>
                        )}
                        {tc.outgoingOps.length > 0 && (
                          <span className="d-brief-outgoing">
                            换下 {tc.outgoingOps.slice(0, 2).join('、')}{tc.outgoingOps.length > 2 ? `等${tc.outgoingOps.length}人` : ''}
                          </span>
                        )}
                        {tc.incomingOps.length === 0 && tc.outgoingOps.length === 0 && tc.nextCovenantTarget && (
                          <span className="d-brief-outgoing" title={tc.nextCovenantTarget}>
                            目标 {tc.nextCovenantTarget}
                          </span>
                        )}
                        <button
                          type="button"
                          className="d-text-button d-brief-preview-btn"
                          onClick={() => setPhaseOverride(tc.nextPhaseIndex === automaticIndex ? null : tc.nextPhaseIndex)}
                        >
                          预看 →
                        </button>
                      </div>
                    </div>
                  );
                })() : (() => {
                  const tc = brief.transitionCard;
                  const flexOps = tc.benchFlexOps.slice(0, 3);
                  const endgameTip = firstSentence(tc.pivotAdvice || tc.bossRoundTip);
                  if (flexOps.length === 0 && !endgameTip) return null;
                  return (
                    <div className="d-brief-transition">
                      <div className="d-brief-transition-line">
                        {flexOps.length > 0 ? (
                          <>
                            <span className="d-brief-transition-lead">终局灵动</span>
                            <div className="d-brief-op-chips">
                              {flexOps.map(op => (
                                <button
                                  key={op.name}
                                  type="button"
                                  className="d-brief-op-chip"
                                  title={op.role ? `${op.name} · ${op.role}` : op.name}
                                  onClick={() => setOperator({ name: op.name, tier: op.tier || '', role: op.role })}
                                >
                                  <OperatorAvatar name={guideOpReplacement(op.name)?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} />
                                  <span className="d-brief-op-name">{op.name}</span>
                                </button>
                              ))}
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="d-brief-transition-lead">终局决战</span>
                            <span className="d-brief-pivot-inline" title={tc.pivotAdvice || tc.bossRoundTip}>
                              <TacticalRichText text={endgameTip} />
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </section>

              <section className="d-brief-card d-brief-equip-card">
                <div className="d-section-head d-brief-card-head">
                  <h3>核心配装</h3>
                  <div className="d-inline">
                    <button type="button" className="d-text-button" onClick={() => setDialog('transfers')}>
                      转职配方{brief.matchedTransferRecipeIds.length > 0 ? ` (${brief.matchedTransferRecipeIds.length})` : ''}
                    </button>
                    {brief.totalEquipmentTipsCount > 0 && (
                      <button type="button" className="d-text-button" onClick={() => setDialog('equipment')}>
                        完整说明 ({brief.totalEquipmentTipsCount})
                      </button>
                    )}
                  </div>
                </div>
                {allLoadouts.length > 0 ? (
                  <>
                    <div className="d-brief-loadout-list d-brief-loadout-viewport" ref={loadoutViewportRef}>
                      {allLoadouts.map((item, idx) => {
                        const isHidden = idx >= visibleLoadoutCount;
                        return item.kind === 'transfer' ? (
                          <div
                            key={item.id}
                            className={`d-brief-loadout-row is-transfer${isHidden ? ' is-overflow-hidden' : ''}`}
                            aria-hidden={isHidden || undefined}
                            title={`变形同构体 + ${item.baseEquipName}（${item.equipTier}阶）→ ${item.targetCovenant}转 · ${item.recipients.length ? `推荐给：${item.recipients.join(' / ')}` : '凑盟约转职'}${item.freeSources.length ? ` · 抓${item.freeSources.join('/')}白送` : ''}`}
                          >
                            <div className="d-brief-formula-row">
                              <TransferEquipmentSvg itemKey="变形同构体" size={22} />
                              <span className="d-formula-op">+</span>
                              {item.baseTrapId
                                ? <EquipIcon trapId={item.baseTrapId} name={item.baseEquipName} size={22} />
                                : <TransferEquipmentSvg itemKey={item.baseEquipName} tier={item.equipTier as 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI'} size={22} />}
                              <span className="d-formula-op">→</span>
                              <span className="d-formula-cov">
                                <CovenantEmblemSvg name={item.targetCovenant} size={13} />
                                {item.targetCovenant}转
                              </span>
                            </div>
                            <span className="d-brief-loadout-desc">
                              {transferRecipientLabel(item.recipients)}
                              {item.freeSources.length ? ` · ${item.freeSources[0]}送` : ''}
                            </span>
                          </div>
                        ) : (
                          <div
                            key={item.trapId || item.name}
                            className={`d-brief-loadout-row is-equip${isHidden ? ' is-overflow-hidden' : ''}`}
                            aria-hidden={isHidden || undefined}
                            title={`${item.name}（${item.tier}阶）${item.holderOp ? `给 ${item.holderOp}` : ''}${item.summary ? ` · ${item.summary}` : ''}`}
                          >
                            <div className="d-brief-equip-badge">
                              <EquipIcon trapId={item.trapId} name={item.name} size={24} />
                              <strong>{item.name}</strong>
                              <span className="d-brief-eq-tier">{item.tier}阶</span>
                            </div>
                            <span className="d-brief-loadout-desc">
                              {item.holderOp ? `给 ${item.holderOp}` : item.summary}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {extraLoadoutsCount > 0 && (
                      <div className="d-brief-loadout-footer" ref={loadoutFooterRef}>
                        <button
                          type="button"
                          className="d-brief-more-loadouts"
                          onClick={openOverflowLoadoutsDialog}
                        >
                          {visibleLoadoutCount === 0
                            ? `查看全部 ${allLoadouts.length} 项关联配装（点击查看）`
                            : `+其余 ${extraLoadoutsCount} 项关联配装（点击查看）`}
                        </button>
                      </div>
                    )}
                  </>
                ) : brief.equipmentBullets.length > 0 ? (
                  <div className="d-brief-ops-scroll">
                    <ul className="d-key-actions d-brief-equip-bullets">
                      {brief.equipmentBullets.map((tip, index) => (
                        <li key={index} title={cleanMd(tip)}>
                          <EquipmentText text={tip} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="d-brief-ops-scroll">
                    <p className="d-brief-empty-note">
                      <EquipmentText text={loadoutSummary(comp)} />
                      {onEditWorkshop && (
                        <>
                          {' '}
                          <button type="button" className="d-text-button" onClick={onEditWorkshop}>去工坊补充</button>
                        </>
                      )}
                    </p>
                  </div>
                )}
                {brief.prepWarnings.length > 0 && (
                  <div className="d-brief-warnings" role="note" aria-label="局外整备与避坑提醒">
                    <strong>避坑</strong>
                    <ul>
                      {brief.prepWarnings.slice(0, 2).map((w, index) => (
                        <li key={index} title={cleanMd(w)}><EquipmentText text={w} /></li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            </div>
          </div>
        </section>
      <aside className="d-guide-right">
        <section className="d-panel d-round-panel" aria-label="本回合指令" onWheel={handleRoundPanelWheel}>
          <div className="d-round-head">
            <div className="chamfer-box"><small>回合 / ROUND</small><strong>{String(round).padStart(2, '0')} <span>/ 15</span></strong></div>
            <div className="d-round-badges">
              <span className="d-tier">推荐 {roundTierBadge(comp.roundPace, round).label}</span>
              {liveRound != null && onToggleAutoFollow && (
                <button
                  type="button"
                  className={`d-follow-pill${autoFollowRound ? ' is-live' : ''}`}
                  aria-pressed={Boolean(autoFollowRound)}
                  onClick={onToggleAutoFollow}
                  title={autoFollowRound ? '已开启跟随实时抓包回合，点击切换手动' : `点击恢复自动跟随实时抓包回合（R${liveRound}）`}
                >
                  <span className="d-dot" aria-hidden="true" />
                  {autoFollowRound ? `自动跟随 R${liveRound}` : `同步至 R${liveRound}`}
                </button>
              )}
            </div>
          </div>
          <div className="hazard-stripe" aria-hidden="true" />
          <div className="d-round-action prts-reticle" data-testid="round-action">
            <div className="d-round-action-scroll">
              <strong>R{round} · 本回合指令</strong>
              {action ? (
                <p className="round-signal" key={round}><TacticalRichText text={action} /></p>
              ) : (
                <p className="round-signal is-placeholder" key={round}>暂未填写本回合指令</p>
              )}
            </div>
          </div>
          <div className="d-inline d-round-controls">
            <button className="d-icon" aria-label="上一回合" title="上一回合 (←)" disabled={round <= 1} onClick={() => selectRound(round - 1)}><ChevronLeft size={16} /></button>
            <button className="d-button d-primary d-small" title="下一回合 (→)" disabled={round >= 15} onClick={() => selectRound(round + 1)}>下一回合<ChevronRight size={14} /></button>
          </div>
        </section>
        <section className="d-panel d-strategy-panel">
          <div className="d-guide-tabs" aria-label="战术资料">{(isPreviewMode ? guideTabs.filter(label => label !== '阵容评论') : guideTabs).map(label => (
            <button key={label} className="ak-skew-tag" aria-pressed={tab === label} onClick={() => {
              setTab(label);
              if (label === '阵容评论') setCommentsCompId(comp.id);
            }}>{label}</button>
          ))}</div>
          {tab === '全局思路' && (
            <div className="d-guide-tab-content d-idea-tab-content">
              {hasBanConflict && (
                <div
                  className={`d-fit d-fit-${evaluation.status} d-fit-inline`}
                  title={cleanMd(evaluation.blockedReasons.join('；') || evaluation.pivotAdvice)}
                >
                  <strong>{evaluation.statusLabel}</strong>
                  <span>{cleanMd(summarizeBlockedReasons(evaluation.blockedReasons, cleanMd(evaluation.pivotAdvice || '本局存在禁选冲突')))}</span>
                </div>
              )}
              <div className="d-idea-toolbar">
                <span className="d-idea-toolbar-label">模块化速览</span>
                <button
                  type="button"
                  className="d-button d-small d-idea-expand-btn"
                  onClick={() => setDialog('strategy')}
                >
                  <Maximize2 size={12} />
                  展开完整详情
                </button>
              </div>
              <div className="d-strategy-summary d-idea-modules">
                <button
                  type="button"
                  className="d-idea-module"
                  onClick={() => setDialog('strategy')}
                >
                  <span className="d-idea-module-head">
                    <strong>核心构筑</strong>
                    <small>点开看全文 <ChevronRight size={11} /></small>
                  </span>
                  <p className={coreHighlightText ? undefined : 'd-guide-placeholder'}>
                    {coreHighlightText ? <TacticalRichText text={coreHighlightText} /> : '暂未填写核心构筑'}
                  </p>
                </button>
                <button
                  type="button"
                  className="d-idea-module is-pace"
                  onClick={() => setDialog('strategy')}
                >
                  <span className="d-idea-module-head">
                    <strong>运营节奏</strong>
                    <small>点开看全文 <ChevronRight size={11} /></small>
                  </span>
                  <p className={subtitleText ? undefined : 'd-guide-placeholder'}>
                    {subtitleText ? <TacticalRichText text={subtitleText} /> : '暂未填写运营节奏'}
                  </p>
                </button>
              </div>
              <button type="button" className="d-strategy-open" aria-label="查看策略详情" onClick={() => setDialog('strategy')}>
                {strategistText ? (
                  <StrategyBadge text={strategistText} />
                ) : (
                  <span className="d-guide-placeholder d-strategy-empty-label">未指定策略家</span>
                )}
                <span className="d-strategy-open-cta">策略详情 <ChevronRight size={14} /></span>
              </button>
            </div>
          )}
          {commentsCompId === comp.id && (
            <div className="d-guide-tab-content is-comments" hidden={tab !== '阵容评论'}>
              <CompCommentsPanel
                compId={comp.cloudCompId || comp.id}
                session={plazaSession}
                onRequireAuth={hint => onRequireAuth?.(hint)}
                onCommentCountChange={onCommentCountChange}
                isLocalOnly={isLocalCommentsOnly}
              />
            </div>
          )}
          {tab === '全回合轴' && (
            <div className="d-guide-tab-content">
              <p className="guide-pace-hint">{ROUND_PACE_HINT}</p>
              <ol className="d-timeline">{comp.roundPace.map(item => {
                const stepAction = cleanMd(item.action);
                return <li key={item.round} className={item.round === round ? 'is-active' : ''}><button ref={item.round === round ? activeRound : null} className="d-button d-timeline-row" aria-current={item.round === round ? 'step' : undefined} onClick={() => selectRound(item.round)}><span>R{item.round} · {roundTierBadge(comp.roundPace, item.round).label}</span><span>{stepAction ? <TacticalRichText text={stepAction} /> : <em className="d-guide-placeholder">暂未填写指令</em>}</span></button></li>;
              })}</ol>
            </div>
          )}
        </section>
        <section className={`d-panel d-reference-panel${isRefEmpty ? ' is-empty' : ''}`}>
          {isRefEmpty ? (
            <>
              <div className="d-section-head d-ref-empty-row">
                <h2>一图流攻略</h2>
                <div className="d-inline">
                  <button
                    type="button"
                    className="d-button d-small d-primary"
                    disabled={generatingInfographic}
                    onClick={() => void handleGenerateInfographic()}
                  >
                    <Sparkles size={13} />
                    {generatingInfographic ? '生成中…' : '生成标准一图流'}
                  </button>
                  {onEditWorkshop && (
                    <button type="button" className="d-text-button" onClick={onEditWorkshop}>
                      去工坊上传
                    </button>
                  )}
                </div>
              </div>
              {infographicError && <small className="d-muted d-ref-empty-err">{infographicError}</small>}
            </>
          ) : (
            <>
              <div className="d-section-head">
                {hasBothRefModes ? (
                  <div className="d-ref-tabs" role="tablist" aria-label="参考图切换">
                    <button type="button" role="tab" aria-selected={activeRefTab === 'map'} onClick={() => setRefTab('map')}>自建站位图</button>
                    <button type="button" role="tab" aria-selected={activeRefTab === 'image'} onClick={() => setRefTab('image')}>一图流攻略图</button>
                  </div>
                ) : (
                  <h2>{hasCustomMaps ? '自建站位图' : '一图流攻略图'}</h2>
                )}
                <div className="d-inline">
                  {activeRefTab === 'map' && hasCustomMaps ? (
                    <button className="d-icon" aria-label="放大站位图" onClick={() => setDialog('mapPositions')}><Maximize2 size={15} /></button>
                  ) : hasInfographicImage ? (
                    <button className="d-icon" aria-label="放大一图流攻略图" onClick={() => onOpenImage(effectiveInfographicUrl, comp.title)}><Maximize2 size={15} /></button>
                  ) : null}
                </div>
              </div>
              {activeRefTab === 'map' && hasCustomMaps ? (
                <WorkshopMapPreview mapPositions={customMapPositions!} unitTiers={unitTiers} compact onOpenFull={() => setDialog('mapPositions')} />
              ) : (
                <button className="d-reference-image" aria-label="查看一图流攻略图" onClick={() => onOpenImage(effectiveInfographicUrl, comp.title)}>
                  <img src={effectiveInfographicUrl} alt={comp.title} onError={e => { advanceMediaElementFallback(e.currentTarget, comp.imageUrl || effectiveInfographicUrl); }} />
                </button>
              )}
            </>
          )}
        </section>
      </aside>
    </div>
    <div className="d-round-foot">
      <span>回合</span>
      <div className="d-round-track" aria-label="选择回合">
        {Array.from({ length: 15 }, (_, index) => index + 1).map(value => (
          <button
            key={value}
            data-round={value}
            data-live-round={liveRound === value ? 'true' : undefined}
            aria-pressed={round === value}
            title={liveRound === value ? `实局当前回合 R${value}` : `切换至第 ${value} 回合`}
            onClick={() => selectRound(value)}
          >
            R{value}
          </button>
        ))}
      </div>
    </div>
    {(dialog || operator) && <DesktopDialog title={dialogTitle} onClose={close}>
      {operator && (
        <Suspense fallback={<div style={{ padding: 16 }}>正在加载干员详情…</div>}>
          <OperatorDetails key={operator.name} operator={operator} equipmentTips={comp.equipmentTips} compId={comp.id} />
        </Suspense>
      )}
      {dialog === 'strategy' && (
        <div className="d-strategy-modal">
          <header className="d-strategy-modal-hero">
            <h3>{titleText || '未命名草稿'}</h3>
            {comp.covenants.length > 0 && (
              <div className="d-strategy-modal-covs">
                {comp.covenants.map(cov => (
                  <span key={cov} className="d-strategy-cov-chip">{cov}</span>
                ))}
              </div>
            )}
          </header>
          <div className="d-strategy-modal-grid">
            <section className="d-strategy-modal-card">
              <div className="d-strategy-modal-card-head">
                <span className="d-strategy-step-no">01</span>
                <h4>核心构筑与成型条件</h4>
              </div>
              <p className={coreHighlightText ? undefined : 'd-guide-placeholder'}>
                {coreHighlightText ? <TacticalRichText text={coreHighlightText} /> : '暂未填写核心构筑与成型条件'}
              </p>
            </section>
            <section className="d-strategy-modal-card is-pace">
              <div className="d-strategy-modal-card-head">
                <span className="d-strategy-step-no">02</span>
                <h4>全局运营与升本节奏</h4>
              </div>
              <p className={subtitleText ? undefined : 'd-guide-placeholder'}>
                {subtitleText ? <TacticalRichText text={subtitleText} /> : '暂未填写全局运营与升本节奏'}
              </p>
            </section>
            <section className="d-strategy-modal-card is-strategist">
              <div className="d-strategy-modal-card-head">
                <span className="d-strategy-step-no">03</span>
                <h4>策略家选择与实战要点</h4>
              </div>
              {strategistText ? (
                <StrategyBadge text={strategistText} detailed />
              ) : (
                <p className="d-guide-placeholder">未指定策略家（按对局策略灵活选择）</p>
              )}
              {comp.strategistTip && comp.strategistTip !== comp.subtitle && (
                <p><TacticalRichText text={cleanMd(comp.strategistTip)} /></p>
              )}
            </section>
            {(comp.phases.length > 0 || evaluation.pivotAdvice) && (
              <section className="d-strategy-modal-card is-phases">
                <div className="d-strategy-modal-card-head">
                  <span className="d-strategy-step-no">04</span>
                  <h4>阶段演进与变阵预案</h4>
                </div>
                {evaluation.pivotAdvice && (
                  <p className="d-strategy-pivot-tip"><strong>变阵建议：</strong><TacticalRichText text={cleanMd(evaluation.pivotAdvice)} /></p>
                )}
                <div className="d-strategy-phase-list">
                  {comp.phases.map((ph, idx) => (
                    <div key={`${ph.phaseName}-${idx}`} className="d-strategy-phase-item">
                      <strong>{ph.phaseName.includes('回合') ? ph.phaseName : `${idx + 1} · ${ph.rounds} · ${ph.phaseName}`}</strong>
                      <span>{[ph.shopTier, ph.covenantTarget].filter(Boolean).join(' · ')}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}
      {dialog === 'equipment' && (
        <div className="d-equipment-list">
          {allLoadouts.length > 0 && (
            <section className="d-equipment-modal-loadouts" aria-label="本阵容全部关联配装">
              <div className="d-transfers-section-head">
                <h4>本阵容全部关联配装</h4>
                <span className="d-transfers-match-badge">共 {allLoadouts.length} 项</span>
              </div>
              <div className="d-brief-loadout-list">
                {allLoadouts.map(item => item.kind === 'transfer' ? (
                  <div
                    key={item.id}
                    className="d-brief-loadout-row is-transfer"
                    title={`变形同构体 + ${item.baseEquipName}（${item.equipTier}阶）→ ${item.targetCovenant}转`}
                  >
                    <div className="d-brief-formula-row">
                      <TransferEquipmentSvg itemKey="变形同构体" size={22} />
                      <span className="d-formula-op">+</span>
                      {item.baseTrapId
                        ? <EquipIcon trapId={item.baseTrapId} name={item.baseEquipName} size={22} />
                        : <TransferEquipmentSvg itemKey={item.baseEquipName} tier={item.equipTier as 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI'} size={22} />}
                      <span className="d-formula-op">→</span>
                      <span className="d-formula-cov">
                        <CovenantEmblemSvg name={item.targetCovenant} size={13} />
                        {item.targetCovenant}转
                      </span>
                    </div>
                    <span className="d-brief-loadout-desc">
                      {transferRecipientLabel(item.recipients)}
                      {item.freeSources.length ? ` · ${item.freeSources[0]}送` : ''}
                    </span>
                  </div>
                ) : (
                  <div
                    key={item.trapId || item.name}
                    className="d-brief-loadout-row is-equip"
                    title={`${item.name}（${item.tier}阶）${item.holderOp ? `给 ${item.holderOp}` : ''}${item.summary ? ` · ${item.summary}` : ''}`}
                  >
                    <div className="d-brief-equip-badge">
                      <EquipIcon trapId={item.trapId} name={item.name} size={24} />
                      <strong>{item.name}</strong>
                      <span className="d-brief-eq-tier">{item.tier}阶</span>
                    </div>
                    <span className="d-brief-loadout-desc">
                      {item.holderOp ? `给 ${item.holderOp}` : item.summary}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
          {comp.equipmentTips.length > 0 ? comp.equipmentTips.map((tip, index) => (
            <article key={index} className={isCorrection(tip) ? 'is-correction' : ''}>
              <div>{mentionedOperators(tip).slice(0, 2).map(name => <OperatorAvatar key={name} name={name} size="sm" />)}</div>
              <p><EquipmentText text={tip} /></p>
            </article>
          )) : (
            <p className="d-muted">当前阵容暂未填写独立配装长文，可参考阶段出装标签或前往工坊补充。</p>
          )}
        </div>
      )}
      {dialog === 'transfers' && (
        <div className="d-transfers-dialog">
          <div className="d-transfers-toolbar">
            <span>
              六本商店直购或抓<strong>缪尔赛思</strong>送「变形同构体」 · 共 {TRANSFER_ITEM_RECIPES.length} 条转职公式
            </span>
            {onTransfers && (
              <button
                type="button"
                className="d-button d-small"
                onClick={() => {
                  close();
                  onTransfers();
                }}
              >
                前往战术资料完整页
              </button>
            )}
          </div>
          {transferRecipeGroups.matched.length > 0 && (
            <section className="d-transfers-section">
              <div className="d-transfers-section-head">
                <h4>本阵容关联转职</h4>
                <span className="d-transfers-match-badge">优先推荐 · {transferRecipeGroups.matched.length} 项</span>
              </div>
              <div className="d-transfers-grid">
                {transferRecipeGroups.matched.map(r => (
                  <TransferRecipeModalCard key={r.id} recipe={r} recipients={transferRecipients.get(r.id)} />
                ))}
              </div>
            </section>
          )}
          <section className="d-transfers-section">
            <div className="d-transfers-section-head">
              <h4>{transferRecipeGroups.matched.length > 0 ? '全部其余转职配方' : '全部转职合成配方'}</h4>
            </div>
            <div className="d-transfers-grid">
              {transferRecipeGroups.others.map(r => (
                <TransferRecipeModalCard key={r.id} recipe={r} />
              ))}
            </div>
          </section>
          {onTransfers && (
            <div className="d-transfers-footer">
              <button
                type="button"
                className="d-text-button"
                onClick={() => {
                  close();
                  onTransfers();
                }}
              >
                前往战术资料完整页
              </button>
            </div>
          )}
        </div>
      )}
      {dialog === 'mapPositions' && customMapPositions && <div className="w-dialog-wide"><WorkshopMapPreview mapPositions={customMapPositions} unitTiers={unitTiers} /></div>}
    </DesktopDialog>}
  </div>;
});
