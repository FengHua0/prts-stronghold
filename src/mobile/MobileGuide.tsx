// 青逝痕 Tenkinoko 制作
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Expand, Info, Radio, RotateCcw, SlidersHorizontal, Star, X } from 'lucide-react';
import { OperatorAvatar } from '../components/OperatorAvatar';
import type { CompPhase, MetaCompGuide } from '../data/strongholdData';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { evaluateCompUnderBans, getRecommendedPaceForRound, normalizeBanOperatorName, type BanPickState } from '../utils/tacticalLogic';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { equipmentNames, isCorrection, mentionedOperators, roundGuideTargets, roundTierBadge, ROUND_PACE_HINT, type GuideOperator } from './guideContent';
import { StrategyBadge } from '../components/StrategyBadge';
import { RoundSync, type RoundScannerController, type RoundSyncProgress } from './RoundSync';
import { TacticalRichText } from '../components/TacticalRichText';
import { visibleLoadoutSummary, summarizeBlockedReasons } from '../components/guidePresentation';
import { TacticalOperatorCard } from '../components/TacticalOperatorCard';
import { detectUnownedOperatorsFromLineups, type UnownedOperatorEvidence } from '../utils/operatorOwnership';
import {
  MobileLiveLeakStrip,
  MobileNextWavesPanel,
  resolveMobileWaves,
  type MobileCaptureState,
} from './MobileCapturePanel';
import type { OperatorOwnership } from './mobileSession';
import { useResolvedLineupImage } from '../desktop/lineupImageStore';
import { CURRENT_SEQUENCE_ID, getActiveSeasonCatalog, resolveCompSequence, type SeasonCatalog } from '../data/seasonCatalog';
import { metaCompGuideToWorkshopLineup } from '../desktop/lineupWorkshopModel';
import { renderLineupInfographic } from '../desktop/lineupInfographic';
import { CompCommentsPanel } from '../components/CompCommentsPanel';
import type { PlazaSession } from '../shared/plazaApi';
import { CovenantEmblemSvg, TransferEquipmentSvg } from '../components/StrongholdSvgIcons';
import { EquipIcon } from '../desktop/EquipIcon';
import { buildStaticCompGuideTacticalBrief, transferRecipientLabel } from '../desktop/compGuideTacticalBrief';

const OperatorDetails = lazy(() =>
  import('../components/OperatorDetails').then(m => ({ default: m.OperatorDetails })),
);

const mobileInfographicCache = new Map<string, string>();

function canonicalOpName(rawName: string): string {
  return resolveOperatorAvatars(rawName)[0]?.cleanName || rawName;
}

function EquipmentText({ text }: { text: string }) {
  const pattern = new RegExp(`(${equipmentNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return <>{text.split(pattern).map((part, i) => equipmentNames.includes(part) ? <mark key={i}>{part}</mark> : part)}</>;
}

function OwnershipBadge({ name, state, onToggle }: { name: string; state: OperatorOwnership | undefined; onToggle(name: string): void }) {
  const label = state === 'elite' ? `${name} 已精锐，点击重置` : state === 'owned' ? `${name} 已到手，点击标记精锐` : `标记 ${name} 已到手`;
  return (
    <button
      type="button"
      className={`m-card-check${state ? ` is-${state}` : ''}`}
      aria-label={label}
      title={label}
      onClick={() => onToggle(name)}
    >
      <span className="m-card-check-badge" aria-hidden="true">
        {state === 'elite' ? <Star size={10} fill="currentColor" /> : state === 'owned' ? <Check size={11} /> : <span>+</span>}
      </span>
    </button>
  );
}

function PhaseInfo({
  phase,
  compId,
  ownedMap,
  isOpBanned,
  isOpUnowned,
  getOpReplacement,
  onToggleOwned,
  onOperator,
}: {
  phase: CompPhase;
  compId: string;
  ownedMap: Record<string, OperatorOwnership>;
  isOpBanned(rawName: string): boolean;
  isOpUnowned(rawName: string): boolean;
  getOpReplacement(rawName: string): UnownedOperatorEvidence | undefined;
  onToggleOwned(name: string): void;
  onOperator(op: GuideOperator): void;
}) {
  return <>
    <div className="m-operators" data-card-grid="4col">{phase.fieldOperators.map((op, i) => {
      const clean = canonicalOpName(op.name);
      const state = ownedMap[clean];
      const banned = isOpBanned(op.name);
      const unowned = !banned && isOpUnowned(op.name);
      const replacement = unowned ? getOpReplacement(op.name) : undefined;
      return <div key={`${op.name}-${i}`} className="m-op-slot" data-owned={state || undefined}>
        <TacticalOperatorCard className="m-avatar-button" operator={op} compId={compId} isBanned={banned} isUnowned={unowned} substitute={replacement} eager={i < 8} onClick={() => onOperator(op)} />
        <OwnershipBadge name={clean} state={state} onToggle={onToggleOwned} />
      </div>;
    })}</div>
    {phase.benchOperators.length > 0 && <><h3>整备区</h3><div className="m-bench-avatars">{phase.benchOperators.map((op, i) => {
      const banned = isOpBanned(op.name);
      const unowned = !banned && isOpUnowned(op.name);
      const replacement = unowned ? getOpReplacement(op.name) : undefined;
      return <button key={`${op.name}-${i}`} className={banned ? 'is-banned' : unowned ? 'is-unowned' : undefined} aria-label={banned ? `查看${op.name}详情（本局已禁用）` : unowned ? `查看${op.name}详情（未拥有）` : `查看${op.name}详情`} onClick={() => onOperator({ ...op, role: '整备区' })}>
        <OperatorAvatar name={replacement?.substituteName ?? op.name} tier={op.tier} size="sm" />
        {banned && <span className="m-bench-ban-dot" aria-label="本局已禁用">禁</span>}
        {unowned && <span className="m-bench-ban-dot is-unowned" aria-label="未拥有">未拥有{replacement ? `·${replacement.substituteName}` : ''}</span>}
      </button>;
    })}</div></>}
    <details className="m-phase-plan"><summary>{phase.rounds} · 阶段目标与操作</summary><p>{phase.shopTier}</p><p className="m-highlight">{phase.covenantTarget}</p><ul>{phase.keyActions.map((line, i) => <li key={i}>{line}</li>)}</ul></details>
  </>;
}

export type OverlayGuideTab = 'round' | 'roster' | 'equip' | 'board';

const HIGH_GROUND_ROLE_RE = /高台|狙击|术师|医疗|辅助|奶|远|法/;

function inferOperatorElevation(
  op: { name: string; role?: string },
  catalog: SeasonCatalog,
): 'high' | 'ground' {
  const clean = canonicalOpName(op.name);
  const entry = catalog.operatorByName.get(clean) || catalog.operatorByName.get(op.name.trim());
  if (entry?.elevation === 'high') return 'high';
  if (entry?.elevation === 'ground') return 'ground';
  if (op.role && HIGH_GROUND_ROLE_RE.test(op.role)) return 'high';
  return 'ground';
}

const guideTabs = ['阵容', '装备', '思路', '全程', '总览', '评论'] as const;

export const MobileGuide = memo(function MobileGuide({
  comp,
  round,
  bans,
  ownedMap,
  liveCapture,
  roundSyncProgress,
  roundSync,
  onRound,
  onToggleOwned,
  onClearOwned,
  onBack,
  onOpenImage,
  plazaSession,
  onRequireAuth,
  overlayMode = false,
  overlayTab = 'round',
  seasonCatalog,
  onStartCapture,
  captureSupported = false,
  onOpenMenu,
  hasMenuAlert = false,
}: {
  comp: MetaCompGuide;
  round: number;
  bans: BanPickState;
  ownedMap: Record<string, OperatorOwnership>;
  liveCapture?: MobileCaptureState | null;
  roundSyncProgress: RefObject<RoundSyncProgress>;
  roundSync?: RoundScannerController;
  onRound(round: number): void;
  onToggleOwned(name: string): void;
  onClearOwned(): void;
  onBack(): void;
  onOpenImage(url: string, title: string): void;
  plazaSession?: PlazaSession | null;
  onRequireAuth?: (hint?: string) => void;
  overlayMode?: boolean;
  overlayTab?: OverlayGuideTab;
  seasonCatalog?: SeasonCatalog;
  onStartCapture?: () => void;
  captureSupported?: boolean;
  onOpenMenu?: () => void;
  hasMenuAlert?: boolean;
}) {
  const [tab, setTab] = useState<(typeof guideTabs)[number]>('阵容');
  const [hudView, setHudView] = useState<'round' | 'formation' | 'loadout'>('round');
  const [quickPick, setQuickPick] = useState(false);
  const [operator, setOperator] = useState<GuideOperator | null>(null);
  const [fullAction, setFullAction] = useState(false);
  const [phaseOverride, setPhaseOverride] = useState<number | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLDivElement>(null);
  const pace = getRecommendedPaceForRound(comp, round);
  const badge = roundTierBadge(comp.roundPace, round);
  const phases = comp.phases?.length ? comp.phases : [];
  const automaticPhaseIndex = Math.max(0, phases.findIndex(item => item.phaseName === pace.activePhaseName));
  const phaseIndex = Math.min(Math.max(0, phaseOverride ?? automaticPhaseIndex), Math.max(0, phases.length - 1));
  const phase = phases[phaseIndex];
  const unownedOperatorEvidence = useMemo(
    () => detectUnownedOperatorsFromLineups(liveCapture?.lineups, liveCapture?.selfSeat),
    [liveCapture?.lineups, liveCapture?.selfSeat],
  );
  const evaluation = evaluateCompUnderBans(comp, bans, { unownedOperators: unownedOperatorEvidence });
  const bannedOpNormSet = useMemo(
    () => new Set((bans.bannedOperators ?? []).map(normalizeBanOperatorName).filter(Boolean)),
    [bans.bannedOperators],
  );
  const unownedOpNormSet = useMemo(
    () => new Set(unownedOperatorEvidence
      .map(item => normalizeBanOperatorName(item.name) || normalizeBanOperatorName(canonicalOpName(item.name)))
      .filter(Boolean)),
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
    const parts = rawName.split('/').map(s => s.trim()).filter(Boolean);
    return parts.length > 0 && parts.every(part => {
      const direct = normalizeBanOperatorName(part);
      const canon = normalizeBanOperatorName(canonicalOpName(part));
      return (Boolean(direct) && bannedOpNormSet.has(direct)) || (Boolean(canon) && bannedOpNormSet.has(canon));
    });
  };
  const isGuideOpUnowned = (rawName: string): boolean => {
    if (unownedOpNormSet.size === 0) return false;
    const parts = rawName.split('/').map(s => s.trim()).filter(Boolean);
    return parts.length > 0 && parts.every(part => {
      const direct = normalizeBanOperatorName(part);
      const canon = normalizeBanOperatorName(canonicalOpName(part));
      return (Boolean(direct) && unownedOpNormSet.has(direct)) || (Boolean(canon) && unownedOpNormSet.has(canon));
    });
  };
  const guideOpReplacement = (rawName: string) => {
    const rawClean = normalizeBanOperatorName(rawName);
    const canonClean = normalizeBanOperatorName(canonicalOpName(rawName));
    const direct = (rawClean ? unownedEvidenceByNorm.get(rawClean) : undefined)
      ?? (canonClean ? unownedEvidenceByNorm.get(canonClean) : undefined);
    if (direct) return direct;
    const parts = rawName.split('/').map(s => normalizeBanOperatorName(s)).filter(Boolean);
    return parts.length > 0 && parts.every(part => unownedOpNormSet.has(part))
      ? unownedEvidenceByNorm.get(parts[0])
      : undefined;
  };
  useEscapeLayer(quickPick, ESCAPE_PRIORITY.POPOVER, () => setQuickPick(false));
  useEscapeLayer(Boolean(operator || fullAction), ESCAPE_PRIORITY.MODAL, () => {
    setOperator(null);
    setFullAction(false);
  });
  const activePhase = phases[automaticPhaseIndex] || phases[0];
  const action = pace.currentAction || comp.strategistTip || '按当前经济与来牌节奏稳步过渡。';
  const { mentioned: named, operators } = roundGuideTargets(comp, activePhase, action, pace.recommendedTier);

  // 当前阶段核心去重清单（用于已抓进度与缺卡清单）
  const phaseTargets = useMemo<string[]>(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const op of activePhase?.fieldOperators || []) {
      const clean = canonicalOpName(op.name);
      if (seen.has(clean)) continue;
      seen.add(clean);
      list.push(clean);
    }
    return list;
  }, [activePhase]);

  const ownedCount = phaseTargets.filter(name => Boolean(ownedMap[name])).length;
  const missingPhaseOps = phaseTargets.filter(name => !ownedMap[name]);
  const visibleMissingOps = missingPhaseOps.slice(0, 3);
  const hiddenMissingOps = missingPhaseOps.slice(3);

  const selectTab = (value: (typeof guideTabs)[number]) => {
    setTab(value);
    setHudView(value === '装备' || value === '思路' ? 'loadout' : 'formation');
  };
  const manualRound = (value: number) => { window.PRTSRound?.pause(); setPhaseOverride(null); setQuickPick(false); onRound(Math.max(1, Math.min(15, value))); };
  const previewPhase = (index: number) => {
    setPhaseOverride(index === automaticPhaseIndex ? null : index);
    detailRef.current?.scrollTo({ top: 0 });
  };
  useEffect(() => { setPhaseOverride(null); }, [comp.id, round]);
  useEffect(() => { detailRef.current?.scrollTo({ top: 0 }); setOperator(null); setFullAction(false); }, [comp.id, round, tab]);
  useEffect(() => {
    if (!quickPick) return;
    const dismiss = (event: PointerEvent) => { if (!pickRef.current?.contains(event.target as Node)) setQuickPick(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setQuickPick(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [quickPick]);
  const resolvedCompImage = useResolvedLineupImage(comp.imageUrl);
  const [generatingInfographic, setGeneratingInfographic] = useState(false);
  const openMobileInfographic = async () => {
    const existing = resolvedCompImage || mobileInfographicCache.get(comp.id);
    if (existing) {
      onOpenImage(existing, comp.title);
      return;
    }
    if (generatingInfographic) return;
    setGeneratingInfographic(true);
    try {
      const rendered = await renderLineupInfographic(
        metaCompGuideToWorkshopLineup(comp, undefined, {
          targetSeasonId: comp.seasonId || (resolveCompSequence(comp.seasonId) === 'seq0' ? 'seq0' : undefined),
        }),
      );
      const url = rendered.previewDataUrl;
      mobileInfographicCache.set(comp.id, url);
      onOpenImage(url, comp.title);
    } finally {
      setGeneratingInfographic(false);
    }
  };
  useEffect(() => { if (tab === '全程') detailRef.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'center' }); }, [tab, round]);
  const totalOwnedInComp = Object.keys(ownedMap).length;
  const activeCatalog = useMemo(() => seasonCatalog ?? getActiveSeasonCatalog(), [seasonCatalog]);
  const tacticalBrief = useMemo(
    () => (overlayMode
      ? buildStaticCompGuideTacticalBrief({ comp, phaseIndex, bans, evaluation, catalog: activeCatalog })
      : null),
    [overlayMode, comp, phaseIndex, bans, evaluation, activeCatalog],
  );
  const loadout = visibleLoadoutSummary(comp, comp.equipmentTips.some(t => t.trim()) || Boolean(tacticalBrief?.featuredLoadouts.length));
  const summaryLine = loadout && <p className="m-loadout-summary"><strong>核心出装</strong><EquipmentText text={loadout} /></p>;
  const [syncRevision, setSyncRevision] = useState(0);
  const waves = useMemo(() => resolveMobileWaves(liveCapture), [liveCapture]);
  const syncButton = (
    <RoundSync round={round} progress={roundSyncProgress} onRound={onRound} sync={roundSync}
      onSync={() => setSyncRevision(revision => revision + 1)} />
  );
  const wavePanel = liveCapture?.running && liveCapture.phase !== 'end' && (
    <>
      <MobileNextWavesPanel
        waves={waves}
        currentRound={round}
        syncRevision={syncRevision}
        emptyText={liveCapture.forecastText || '等待服务端同步出怪清单…'}
        waveIconSize={14}
        iconClassName="m-enemy-icon"
      />
      <MobileLiveLeakStrip capture={liveCapture} />
    </>
  );

  if (overlayMode) {
    const boardOps = phase?.fieldOperators || [];
    const highGroundOps = boardOps.filter(op => inferOperatorElevation(op, activeCatalog) === 'high');
    const groundOps = boardOps.filter(op => inferOperatorElevation(op, activeCatalog) !== 'high');
    const covenantDisplayChips = tacticalBrief && tacticalBrief.covenantChips.length > 0
      ? tacticalBrief.covenantChips
      : comp.covenants.map(name => ({
          name,
          count: 0,
          threshold: 0,
          active: true,
          isCore: false,
          isBanned: bans.bannedCovenants.includes(name),
        }));

    const renderOverlayOpCard = (
      op: { name: string; tier: string; role?: string; note?: string },
      idx: number,
      keyPrefix: string,
    ) => {
      const clean = canonicalOpName(op.name);
      const displayTier = resolveOperatorAvatars(op.name)[0]?.canonicalTier || op.tier;
      const state = ownedMap[clean];
      const banned = isGuideOpBanned(op.name);
      const unowned = !banned && isGuideOpUnowned(op.name);
      const replacement = unowned ? guideOpReplacement(op.name) : undefined;
      const checkSym = state === 'elite' ? '★' : state === 'owned' ? '✓' : '+';
      const checkLabel = state === 'elite'
        ? `${clean} 已精锐，点击重置`
        : state === 'owned'
          ? `${clean} 已到手，点击标记精锐`
          : `点击打卡 ${clean} 已到手`;
      return (
        <div
          key={`${keyPrefix}-${op.name}-${idx}`}
          className={`m-ov-op-card${banned ? ' is-banned' : unowned ? ' is-unowned' : ''}`}
          data-state={state || 'none'}
        >
          <button
            type="button"
            className="m-ov-op-hit"
            aria-label={checkLabel}
            title={checkLabel}
            onClick={() => onToggleOwned(clean)}
          >
            <div className="m-ov-op-art">
              <OperatorAvatar name={replacement?.substituteName ?? op.name} tier={displayTier} size="sm" showName={false} showTier={false} eager={idx < 8} />
              <span className="m-ov-op-check" aria-hidden="true">{checkSym}</span>
              {displayTier && <span className="m-ov-op-tier">{displayTier}</span>}
              {banned && <span className="m-ov-op-ban">禁</span>}
              {unowned && <span className="m-ov-op-ban is-unowned">未拥有</span>}
            </div>
            <span className="m-ov-op-name">{clean}</span>
          </button>
          <button
            type="button"
            className="m-ov-op-info"
            aria-label={`查看 ${clean} 技能与特质详情`}
            title="干员详情"
            onClick={() => setOperator({ name: op.name, tier: displayTier, role: op.role || '阵容干员', note: op.note })}
          >
            <Info size={10} />
          </button>
        </div>
      );
    };

    return (
      <div className="m-ov-guide-root" data-ov-tab={overlayTab}>
        {overlayTab === 'round' && (
          <>
            <div className="m-ov-round-bar">
              <div className="m-ov-round-stepper">
                <button type="button" className="m-ov-step-btn" aria-label="上一回合" disabled={round <= 1} onClick={() => manualRound(round - 1)}>
                  <ChevronLeft size={13} />
                </button>
                <div className="m-round-select" ref={pickRef}>
                  <button
                    type="button"
                    className="m-ov-round-pill"
                    aria-label={`选择回合，当前 R${round}`}
                    aria-expanded={quickPick}
                    onClick={() => setQuickPick(open => !open)}
                  >
                    R{String(round).padStart(2, '0')}/15 <ChevronDown size={11} />
                  </button>
                  {quickPick && (
                    <div className="m-round-menu" role="group" aria-label="回合快选">
                      {Array.from({ length: 15 }, (_, i) => i + 1).map(value => (
                        <button key={value} type="button" aria-pressed={round === value} onClick={() => manualRound(value)}>R{value}</button>
                      ))}
                    </div>
                  )}
                </div>
                <button type="button" className="m-ov-step-btn" aria-label="下一回合" disabled={round >= 15} onClick={() => manualRound(round + 1)}>
                  <ChevronRight size={13} />
                </button>
              </div>
              <span className="m-ov-tier-pill">{!badge.isLevelUp && '参考 '}{badge.label}</span>
              {syncButton}
              <button type="button" className="m-ov-expand-btn" aria-label="放大本回合完整指令" title="放大指令" onClick={() => setFullAction(true)}>
                <Expand size={12} />
              </button>
            </div>

            <div className="m-ov-pace-banner">
              <b>R{String(round).padStart(2, '0')} 节奏要点：</b>
              <TacticalRichText text={action} />
            </div>

            {evaluation.blockedReasons.length > 0 && (
              <details className="m-notice m-ov-notice">
                <summary>{summarizeBlockedReasons(evaluation.blockedReasons, evaluation.statusLabel)}</summary>
                <ul>{evaluation.blockedReasons.map(line => <li key={line}>{line}</li>)}</ul>
                <p>{evaluation.pivotAdvice}</p>
              </details>
            )}

            <div className="m-ov-sec-head">
              <span>{named.length ? '本回合重点搜牌' : '当前阶段重点拿牌'}（点击打卡 +/✓/★）</span>
              <span className="m-ov-sec-right">
                <b className="m-ov-progress-num">核心 {ownedCount}/{phaseTargets.length}</b>
                {totalOwnedInComp > 0 && (
                  <button type="button" className="m-ov-mini-reset" aria-label="清空已抓打卡" title="清空已抓打卡" onClick={onClearOwned}>
                    <RotateCcw size={10} />
                  </button>
                )}
              </span>
            </div>

            <div className="m-ov-op-grid" aria-label="本回合重点搜牌">
              {operators.map((op, idx) => renderOverlayOpCard(op, idx, 'ov-round'))}
            </div>

            {liveCapture?.running ? wavePanel : (
              <>
                <div className="m-ov-sec-head"><span>全程出怪预告</span></div>
                <div className={`m-ov-wave-hint${liveCapture?.status === 'error' ? ' is-error' : ''}`}>
                  <span>
                    {liveCapture?.status === 'error' && liveCapture.message
                      ? liveCapture.message
                      : '开启本机实时抓包后，可查看各波出怪与 4 席实时漏兜预警。'}
                  </span>
                  {captureSupported && onStartCapture && (
                    <button type="button" className="m-ov-inline-cta" onClick={onStartCapture}>
                      <Radio size={11} /> {liveCapture?.status === 'error' ? '重试抓包' : '开启抓包'}
                    </button>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {overlayTab === 'roster' && (
          <>
            {covenantDisplayChips.length > 0 && (
              <div className="m-ov-bonds-row" aria-label="成型盟约">
                {covenantDisplayChips.map(chip => (
                  <span
                    key={chip.name}
                    className={`m-ov-bond-chip${chip.isCore ? ' is-core' : ''}${chip.isBanned ? ' is-banned' : ''}`}
                  >
                    <CovenantEmblemSvg name={chip.name} size={13} />
                    <span>{chip.name}{chip.count > 0 ? ` ${chip.count}` : ''}</span>
                  </span>
                ))}
              </div>
            )}

            {comp.phases.length > 1 && (
              <div className="m-ov-phase-pills" role="group" aria-label="选择阵容阶段">
                {comp.phases.map((item, idx) => (
                  <button
                    key={idx}
                    type="button"
                    aria-pressed={phaseIndex === idx}
                    onClick={() => previewPhase(idx)}
                  >
                    {item.phaseName} · {item.rounds}
                  </button>
                ))}
                {phaseOverride !== null && (
                  <button type="button" className="m-ov-back-round" onClick={() => setPhaseOverride(null)}>
                    回 R{round}
                  </button>
                )}
              </div>
            )}

            <div className="m-ov-sec-head">
              <span>核心干员 ({ownedCount}/{phaseTargets.length})</span>
              <span className={missingPhaseOps.length > 0 ? 'm-ov-missing-txt' : 'm-ov-done-txt'}>
                {missingPhaseOps.length > 0
                  ? `缺 ${visibleMissingOps.join(' / ')}${hiddenMissingOps.length > 0 ? ` +${hiddenMissingOps.length}` : ''}`
                  : '✓ 核心已齐！'}
              </span>
            </div>

            {phase && (
              <div className="m-ov-op-grid" aria-label="核心干员网格">
                {phase.fieldOperators.map((op, idx) => renderOverlayOpCard(op, idx, 'ov-core'))}
              </div>
            )}

            {phase && phase.benchOperators.length > 0 && (
              <>
                <div className="m-ov-sec-head">
                  <span>整备区 / 过渡留牌</span>
                  <span>{phase.benchOperators.length} 人</span>
                </div>
                <div className="m-ov-op-grid" aria-label="过渡与整备干员网格">
                  {phase.benchOperators.map((op, idx) => renderOverlayOpCard({ ...op, role: '整备区' }, idx, 'ov-bench'))}
                </div>
              </>
            )}

            {phase && (
              <details className="m-ov-fold">
                <summary>{phase.rounds} · 阶段运营与目标</summary>
                <p>{phase.shopTier}</p>
                {phase.covenantTarget && <p className="m-highlight">{phase.covenantTarget}</p>}
                <ul>{phase.keyActions.map((line, i) => <li key={i}><TacticalRichText text={line} /></li>)}</ul>
              </details>
            )}

            <div className="m-ov-footer-actions">
              <StrategyBadge text={comp.strategist} compact />
              <button type="button" className="m-ov-inline-cta" disabled={generatingInfographic} onClick={() => void openMobileInfographic()}>
                {generatingInfographic ? '生成一图流中…' : resolvedCompImage ? '查看一图流' : '生成一图流'}
              </button>
            </div>
          </>
        )}

        {overlayTab === 'equip' && (
          <>
            {loadout && <div className="m-ov-pace-banner">
              <b>核心出装：</b>
              <EquipmentText text={loadout} />
            </div>}

            {tacticalBrief && tacticalBrief.featuredLoadouts.length > 0 && (
              <>
                <div className="m-ov-sec-head">
                  <span>核心推荐装备与转职合成</span>
                  <span>实机装备图鉴</span>
                </div>
                <div className="m-ov-loadout-list">
                  {tacticalBrief.featuredLoadouts.map(item => (
                    item.kind === 'transfer' ? (
                      <div key={item.id} className="m-ov-loadout-row is-transfer">
                        <div className="m-ov-formula">
                          <TransferEquipmentSvg itemKey="变形同构体" size={22} />
                          <span className="m-ov-formula-op">+</span>
                          {item.baseTrapId
                            ? <EquipIcon trapId={item.baseTrapId} name={item.baseEquipName} size={22} />
                            : <TransferEquipmentSvg itemKey={item.baseEquipName} tier={item.equipTier as 'I' | 'II' | 'III' | 'IV' | 'V' | 'VI'} size={22} />}
                          <span className="m-ov-formula-op">→</span>
                          <span className="m-ov-formula-cov">
                            <CovenantEmblemSvg name={item.targetCovenant} size={13} />
                            <b>{item.targetCovenant}转</b>
                          </span>
                        </div>
                        <div className="m-ov-loadout-meta">
                          <span>{transferRecipientLabel(item.recipients)}</span>
                          {item.freeSources.length > 0 && <small>{item.freeSources[0]}白送</small>}
                        </div>
                      </div>
                    ) : (
                      <div key={item.trapId || item.name} className="m-ov-loadout-row">
                        <div className="m-ov-loadout-op">
                          {item.holderOp && (
                            <OperatorAvatar name={guideOpReplacement(item.holderOp)?.substituteName ?? item.holderOp} size="sm" showName={false} showTier={false} />
                          )}
                          <div className="m-ov-loadout-op-text">
                            <strong>{item.holderOp || item.category || '核心装配'}</strong>
                            <small>{item.summary}</small>
                          </div>
                        </div>
                        <div className="m-ov-loadout-eq">
                          <EquipIcon trapId={item.trapId} name={item.name} size={24} />
                          <span>{item.name}</span>
                          <em>{item.tier}阶</em>
                        </div>
                      </div>
                    )
                  ))}
                </div>
              </>
            )}

            {comp.equipmentTips.length > 0 && (
              <>
                <div className="m-ov-sec-head">
                  <span>详细出装与技能说明</span>
                  <span>{comp.equipmentTips.length} 条</span>
                </div>
                <div className="m-ov-equip-tips">
                  {comp.equipmentTips.map((tip, idx) => {
                    const tipOps = mentionedOperators(tip);
                    return (
                      <article key={idx} className={`m-ov-equip-tip${isCorrection(tip) ? ' is-warn' : ''}`}>
                        {tipOps.length > 0 && (
                          <div className="m-ov-equip-tip-ops">
                            {tipOps.slice(0, 2).map(name => (
                              <button key={name} type="button" onClick={() => setOperator({ name, tier: '', role: '配装干员' })}>
                                <OperatorAvatar name={guideOpReplacement(name)?.substituteName ?? name} size="sm" showName={false} showTier={false} />
                              </button>
                            ))}
                          </div>
                        )}
                        <p><EquipmentText text={tip} /></p>
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </>
        )}

        {overlayTab === 'board' && (
          <>
            <div className="m-ov-sec-head">
              <span>推荐高台 / 地面站位分布</span>
              <span className="m-ov-sec-accent">蓝底=高台 · 灰底=地面</span>
            </div>

            <div className="m-ov-board-zones">
              <div className="m-ov-board-zone is-high">
                <div className="m-ov-zone-label">高台远程位 ({highGroundOps.length})</div>
                <div className="m-ov-zone-cells">
                  {highGroundOps.length > 0 ? highGroundOps.map((op, idx) => {
                    const clean = canonicalOpName(op.name);
                    return (
                      <button
                        key={`hg-${op.name}-${idx}`}
                        type="button"
                        className="m-ov-board-cell is-high"
                        onClick={() => setOperator(op)}
                      >
                        <OperatorAvatar name={guideOpReplacement(op.name)?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} />
                        <span className="m-ov-board-cell-meta">
                          <strong>{clean}</strong>
                          <small>{op.role || '高台'}</small>
                        </span>
                      </button>
                    );
                  }) : <span className="m-ov-zone-empty">本阶段无固定高台位</span>}
                </div>
              </div>

              <div className="m-ov-board-zone is-ground">
                <div className="m-ov-zone-label">地面近战 / 阻挡位 ({groundOps.length})</div>
                <div className="m-ov-zone-cells">
                  {groundOps.length > 0 ? groundOps.map((op, idx) => {
                    const clean = canonicalOpName(op.name);
                    return (
                      <button
                        key={`gd-${op.name}-${idx}`}
                        type="button"
                        className="m-ov-board-cell is-ground"
                        onClick={() => setOperator(op)}
                      >
                        <OperatorAvatar name={guideOpReplacement(op.name)?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} />
                        <span className="m-ov-board-cell-meta">
                          <strong>{clean}</strong>
                          <small>{op.role || '地面'}</small>
                        </span>
                      </button>
                    );
                  }) : <span className="m-ov-zone-empty">本阶段无固定地面位</span>}
                </div>
              </div>
            </div>

            {(comp.strategistTip || comp.coreHighlight) && (
              <div className="m-ov-pace-banner is-sec">
                <b>全局思路：</b>
                <TacticalRichText text={comp.strategistTip || comp.coreHighlight} />
              </div>
            )}

            <div className="m-ov-sec-head">
              <span>R01~R15 全程节奏轴（点击切回合）</span>
              <span>当前 R{String(round).padStart(2, '0')}</span>
            </div>
            <p className="guide-pace-hint">{ROUND_PACE_HINT}</p>
            <ol className="m-ov-timeline">
              {comp.roundPace.map(item => (
                <li key={item.round} className={item.round === round ? 'is-now' : undefined}>
                  <button
                    type="button"
                    aria-current={item.round === round ? 'step' : undefined}
                    onClick={() => manualRound(item.round)}
                  >
                    <span className="m-ov-tl-r">R{String(item.round).padStart(2, '0')}·{roundTierBadge(comp.roundPace, item.round).label}</span>
                    <span className="m-ov-tl-txt"><TacticalRichText text={item.action} /></span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}

        {(operator || fullAction) && (
          <div className="m-modal-backdrop" onClick={() => { setOperator(null); setFullAction(false); }}>
            <section
              className="m-confirm m-operator-detail"
              role="dialog"
              aria-modal="true"
              aria-label={operator?.name || '本回合完整指令'}
              onClick={e => e.stopPropagation()}
            >
              <button className="m-icon-button m-close" aria-label="关闭详情" onClick={() => { setOperator(null); setFullAction(false); }}>
                <X size={18} />
              </button>
              {operator ? (
                <Suspense fallback={<div style={{ padding: 16 }}>正在加载干员详情…</div>}>
                  <OperatorDetails key={operator.name} operator={operator} equipmentTips={comp.equipmentTips} compId={comp.id} />
                </Suspense>
              ) : (
                <>
                  <h2>R{round} · 参考 {badge.label}</h2>
                  <p><TacticalRichText text={action} /></p>
                  <p className="m-muted">{pace.activePhaseName} · 按经济、来牌与承压调整。</p>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    );
  }

  return <div className="m-guide-page" data-hud-view={hudView} data-tab={tab}>
    <header className="m-workbar m-guide-workbar">
      <button className="m-icon-button" aria-label="返回选择方案" title="返回选择方案" onClick={onBack}><ArrowLeft size={15} /></button>
      <strong title={comp.title}>
        {resolveCompSequence(comp.seasonId) !== CURRENT_SEQUENCE_ID ? '[序列0·历史] ' : ''}
        {comp.title}
      </strong>
      <div className="m-round-select" ref={pickRef}>
        <button className="m-round-trigger ak-skew-tag" aria-label={`选择回合，当前 R${round}`} aria-expanded={quickPick} onClick={() => setQuickPick(open => !open)}>R{String(round).padStart(2, '0')}/15 <ChevronDown size={12} /></button>
        {quickPick && <div className="m-round-menu" role="group" aria-label="回合快选">{Array.from({ length: 15 }, (_, i) => i + 1).map(value => <button key={value} aria-pressed={round === value} onClick={() => manualRound(value)}>R{value}</button>)}</div>}
      </div>
      {syncButton}
      <div className="m-hud-round-nav">
        <button className="m-icon-button" aria-label="上一回合" disabled={round <= 1} onClick={() => manualRound(round - 1)}><ChevronLeft size={16} /></button>
        <button className="m-icon-button m-primary chamfer-box" aria-label="下一回合" disabled={round >= 15} onClick={() => manualRound(round + 1)}><ChevronRight size={16} /></button>
      </div>
      {onOpenMenu && (
        <button
          type="button"
          className="m-guide-top-btn m-menu-trigger"
          aria-label="打开终端菜单"
          title="菜单"
          onClick={onOpenMenu}
        >
          <SlidersHorizontal size={13} />
          <span>菜单</span>
          {hasMenuAlert && <span className="m-menu-dot" aria-hidden="true" />}
        </button>
      )}
      <div className="m-guide-tabs" aria-label="攻略内容">{guideTabs.map((label, index) => <button key={label} className="ak-skew-tag" aria-pressed={tab === label} onClick={() => selectTab(label)}><small>0{index + 1}</small>{label}</button>)}</div>
    </header>
    <div className="m-guide-layout">
    <section className="m-guide-action m-round-card" aria-label="本回合指令">
      <div className="m-action-heading">
        <strong>本回合指令</strong>
        <span className="m-tier">参考 {badge.label}</span>
        <button aria-label="展开本回合完整指令" title="放大指令" onClick={() => setFullAction(true)}><Expand size={13} /></button>
      </div>
      <p className="m-action-text round-signal" key={round}><TacticalRichText text={action} /></p>
      {wavePanel}
      <div className="m-tactical-strip-bar">
        <div className="m-missing-bar" aria-label="已抓核心与缺卡清单">
          <span className="m-missing-count">核心 <b>{ownedCount}/{phaseTargets.length}</b></span>
          {missingPhaseOps.length > 0 ? (
            <div className="m-missing-chips">
              {visibleMissingOps.map(name => (
                <button key={name} type="button" className="m-missing-chip" title={`点击打卡 ${name} 已到手`} onClick={() => onToggleOwned(name)}>
                  <span className="m-missing-chip-text">缺 {name}</span>
                </button>
              ))}
              {hiddenMissingOps.length > 0 && (
                <span
                  className="m-missing-more"
                  title={`其余缺卡：${hiddenMissingOps.join('、')}`}
                  aria-label={`其余 ${hiddenMissingOps.length} 名未抓核心干员`}
                >
                  +{hiddenMissingOps.length}
                </span>
              )}
            </div>
          ) : (
            <span className="m-missing-done">本阶段齐牌</span>
          )}
          {totalOwnedInComp > 0 && (
            <button type="button" className="m-owned-reset" aria-label="清空已抓打卡" title="清空已抓打卡" onClick={onClearOwned}>
              <RotateCcw size={11} />
            </button>
          )}
        </div>
      </div>
      <div className="hazard-stripe" aria-hidden="true" />
      <div className="m-turn-ops-pills" aria-label={named.length ? '本回合相关干员速览' : '当前阶段关键干员'}>
        <span className="m-turn-ops-pills-label">{named.length ? '本回合重点' : '阶段重点'}</span>
        {operators.map((op, index) => {
          const clean = canonicalOpName(op.name);
          const state = ownedMap[clean];
          const banned = isGuideOpBanned(op.name);
          const unowned = !banned && isGuideOpUnowned(op.name);
          const replacement = unowned ? guideOpReplacement(op.name) : undefined;
          return (
            <button
              key={`pill-${op.name}-${index}`}
              type="button"
              className={`m-turn-op-pill${banned ? ' is-banned' : unowned ? ' is-unowned' : ''}${state ? ` is-${state}` : ''}`}
              aria-label={banned ? `查看${op.name}详情（本局已禁用）` : unowned ? `查看${op.name}详情（未拥有）` : `查看${op.name}详情`}
              onClick={() => setOperator(op)}
            >
              <OperatorAvatar name={replacement?.substituteName ?? op.name} tier={op.tier} size="sm" showName={false} showTier={false} eager />
              <span>{clean}</span>
              {banned && <em className="m-turn-pill-ban">禁</em>}
              {unowned && <em className="m-turn-pill-ban is-unowned">未拥有</em>}
              {!banned && state === 'elite' && <Star size={10} fill="currentColor" className="m-turn-pill-state" />}
              {!banned && state === 'owned' && <Check size={10} className="m-turn-pill-state" />}
            </button>
          );
        })}
      </div>
      <div className="m-turn-operators" data-card-grid="4col" aria-label={named.length ? '本回合相关干员' : '当前阶段干员'}>
        {operators.map((op, index) => {
          const clean = canonicalOpName(op.name);
          const state = ownedMap[clean];
          const banned = isGuideOpBanned(op.name);
          const unowned = !banned && isGuideOpUnowned(op.name);
          const replacement = unowned ? guideOpReplacement(op.name) : undefined;
          return <div key={`${op.name}-${index}`} className="m-op-slot" data-owned={state || undefined}>
            <TacticalOperatorCard compId={comp.id} operator={op} className="m-turn-operator" isBanned={banned} isUnowned={unowned} substitute={replacement} eager onClick={() => setOperator(op)} />
            <OwnershipBadge name={clean} state={state} onToggle={onToggleOwned} />
          </div>;
        })}
      </div>
    </section>
    <div className="m-guide-info">
      <div className="m-hud-detail-tabs">{(hudView === 'loadout' ? ['装备', '思路'] as const : ['阵容', '全程', '总览'] as const).map(label => <button key={label} aria-pressed={tab === label} onClick={() => selectTab(label)}>{label}</button>)}</div>
      <div className="m-guide-info-scroll" ref={detailRef}>
        {evaluation.blockedReasons.length > 0 && <details className="m-notice"><summary>{summarizeBlockedReasons(evaluation.blockedReasons, evaluation.statusLabel)}</summary><ul>{evaluation.blockedReasons.map(line => <li key={line}>{line}</li>)}</ul><p>{evaluation.pivotAdvice}</p></details>}
        {tab === '阵容' && phase && <section className="m-card m-formation"><div className="m-phase-heading"><h2>{phaseOverride === null ? '阶段阵容' : '预览阶段'} · {phase.fieldOperators.length} 人</h2>{phaseOverride !== null && <button type="button" className="m-action-pill" onClick={() => setPhaseOverride(null)}>回到 R{round}</button>}</div><div className="m-phase-pills" role="group" aria-label="选择阵容阶段">{comp.phases.map((item, index) => <button key={index} type="button" aria-pressed={phaseIndex === index} onClick={() => previewPhase(index)}>{item.phaseName} · {item.rounds}</button>)}</div><PhaseInfo phase={phase} compId={comp.id} ownedMap={ownedMap} isOpBanned={isGuideOpBanned} isOpUnowned={isGuideOpUnowned} getOpReplacement={guideOpReplacement} onToggleOwned={onToggleOwned} onOperator={setOperator} /></section>}
        {tab === '总览' && <section className="m-card m-overview"><h2>阶段路线</h2><nav aria-label="查看阶段编队">{comp.phases.map((item, index) => <button key={item.phaseName} aria-current={index === automaticPhaseIndex ? 'step' : undefined} onClick={() => { previewPhase(index); setTab('阵容'); }}>
          <small>{index + 1} · {item.rounds}</small><strong>{item.phaseName}</strong>{index === automaticPhaseIndex && <span>当前阶段</span>}
        </button>)}</nav><StrategyBadge text={comp.strategist} /></section>}
        {tab === '装备' && <section className="m-card"><h2>装备与技能</h2>{summaryLine}<div className="m-equipment-list">{comp.equipmentTips.map((tip, i) => {
          const names = mentionedOperators(tip);
          return <article className={`m-equipment-row ${isCorrection(tip) ? 'is-correction' : ''}`} key={i}>
            <div className="m-equipment-avatars">{names.slice(0, 2).map(name => <button key={name} aria-label={`查看${name}详情`} onClick={() => setOperator({ name, tier: '', role: '配装干员' })}><OperatorAvatar name={name} size="sm" /></button>)}{!names.length && <span>通用</span>}</div>
            <details><summary><span>{isCorrection(tip) ? '注意 · ' : ''}<EquipmentText text={tip.split(/[。；]/)[0]} /></span></summary><p><EquipmentText text={tip} /></p></details>
          </article>;
        })}</div></section>}
        {tab === '思路' && <section className="m-card"><StrategyBadge text={comp.strategist} detailed />{comp.strategistTip && <p><TacticalRichText text={comp.strategistTip} /></p>}{comp.coreHighlight && <p><TacticalRichText text={comp.coreHighlight} /></p>}{comp.subtitle && <p><TacticalRichText text={comp.subtitle} /></p>}{summaryLine}<div className="m-tags">{comp.covenants.map(cov => <span key={cov}>{cov}</span>)}</div></section>}
        {tab === '全程' && <section className="m-card">
          <h2>完整回合表</h2>
          <p className="guide-pace-hint">{ROUND_PACE_HINT}</p>
          <ol className="m-timeline">{comp.roundPace.map(item => (
            <li key={item.round} className={item.round === round ? 'is-active' : ''}>
              <button aria-current={item.round === round ? 'step' : undefined} onClick={() => { manualRound(item.round); setTab('阵容'); }}>
                <strong>R{item.round} · {roundTierBadge(comp.roundPace, item.round).label}</strong>
                <span><TacticalRichText text={item.action} /></span>
              </button>
            </li>
          ))}</ol>
          <h2>完整阶段操作</h2>{comp.phases.map((item, i) => <details key={i} className="m-subdetail"><summary>{item.phaseName} · {item.rounds}</summary><PhaseInfo phase={item} compId={comp.id} ownedMap={ownedMap} isOpBanned={isGuideOpBanned} isOpUnowned={isGuideOpUnowned} getOpReplacement={guideOpReplacement} onToggleOwned={onToggleOwned} onOperator={setOperator} /></details>)}
        </section>}
        {tab === '评论' && (
          <section className="m-card">
            <CompCommentsPanel
              compId={comp.cloudCompId || comp.id}
              session={plazaSession ?? null}
              onRequireAuth={onRequireAuth ?? (() => {})}
            />
          </section>
        )}
        <div className="m-two-buttons">
          <button className="m-secondary" disabled={generatingInfographic} onClick={() => void openMobileInfographic()}>
            {generatingInfographic ? '正在生成一图流…' : resolvedCompImage ? '查看一图流攻略图' : '生成标准一图流'}
          </button>
        </div>
      </div>
    </div>
  </div>
    <nav className="m-hud-tabs" aria-label="悬浮窗视图">
      <button aria-pressed={hudView === 'round'} onClick={() => setHudView('round')}>本回合 · {operators.length} 人</button>
      <button aria-pressed={hudView === 'formation'} onClick={() => { setHudView('formation'); setTab('阵容'); }}>完整阵容 · {phase?.fieldOperators?.length ?? 0} 人</button>
      <button aria-pressed={hudView === 'loadout'} onClick={() => { setHudView('loadout'); setTab('装备'); }}>出装与思路</button>
    </nav>
    {(operator || fullAction) && <div className="m-modal-backdrop" onClick={() => { setOperator(null); setFullAction(false); }}><section className="m-confirm m-operator-detail" role="dialog" aria-modal="true" aria-label={operator?.name || '本回合完整指令'} onClick={e => e.stopPropagation()}>
      <button className="m-icon-button m-close" aria-label="关闭详情" onClick={() => { setOperator(null); setFullAction(false); }}><X size={18} /></button>
      {operator ? (
        <Suspense fallback={<div style={{ padding: 16 }}>正在加载干员详情…</div>}>
          <OperatorDetails key={operator.name} operator={operator} equipmentTips={comp.equipmentTips} compId={comp.id} />
        </Suspense>
      ) : <><h2>R{round} · 参考 {badge.label}</h2><p><TacticalRichText text={action} /></p><p className="m-muted">{pace.activePhaseName} · 按经济、来牌与承压调整。</p></>}
    </section></div>}
  </div>;
});
