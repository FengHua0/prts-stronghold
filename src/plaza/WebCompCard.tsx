// 青逝痕 Tenkinoko 制作
import React, { useEffect, useState } from 'react';
import { Ban, Check, ChevronRight, Heart, MessageSquare, Share2, Star, Trash2 } from 'lucide-react';
import { ALL_CORE_COVENANT_NAMES, type MetaCompGuide } from '../data/strongholdData';
import { resolveCompSequence, type SeasonCatalog, type SeasonEquipEntry } from '../data/seasonMeta';
import { getRecommendedPaceForRound, type BanPickState, type CompBanEvaluation } from '../utils/tacticalLogic';
import { resolveCompSourceKind } from '../desktop/compFavorites';
import { EquipIcon } from '../desktop/EquipIcon';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { StrategyBadge } from '../components/StrategyBadge';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { PlanAPortrait } from '../components/PlanACardParts';
import { fieldEquipNames, isOfficialPlazaComp, loadoutSummary, OFFICIAL_AUTHOR_RE, summarizeBlockedReasons } from '../components/guidePresentation';
import { createEquipScanner, isDefaultEquip } from '../shared/equipCaveat';

export { isOfficialPlazaComp };

const DIFF_TONE: Record<string, string> = {
  '新手轮椅': 'is-easy',
  '进阶公式': 'is-mid',
  '高难上限': 'is-hard',
};

export function extractCovenantDisplayName(raw: string): { count: string; name: string; qual: string; isCore: boolean; isRequired: boolean } {
  const m = /^(\d+)?\s*([^（(]+?)(?:[（(]([^）)]+)[）)])?$/.exec(raw.trim());
  const count = m?.[1] ?? '';
  const name = (m?.[2] ?? raw).trim();
  const qual = (m?.[3] ?? '').trim();
  const isCore = ALL_CORE_COVENANT_NAMES.some(core => name.includes(core));
  const isRequired = /刚需|核心|必选/.test(qual);
  return { count, name, qual, isCore, isRequired };
}

export function extractCompFeaturedEquips(
  comp: MetaCompGuide,
  equips: readonly SeasonEquipEntry[],
  limit = 4,
): SeasonEquipEntry[] {
  if (!equips.length || limit <= 0) return [];
  const byName = new Map<string, SeasonEquipEntry>();
  for (const eq of equips) {
    const name = eq.name.replace(/★$/, '').trim();
    if (!byName.has(name) || !eq.name.endsWith('★')) byName.set(name, eq);
  }
  const tips = new Set(comp.equipmentTips);
  const fields = comp.phases.flatMap(p => p.fieldOperators.map(op => ({
    core: /核心|主C/i.test(op.role), slots: fieldEquipNames(op, p.phaseName, tips),
  })));
  const picked = new Set<SeasonEquipEntry>();
  for (const field of fields.sort((a, b) => Number(b.core) - Number(a.core))) {
    for (const token of field.slots) {
      const eq = byName.get(token.replace(/★$/, '')) ?? equips.find(e => e.id === token);
      if (eq) picked.add(eq);
      if (picked.size === limit) return [...picked];
    }
  }
  if (picked.size) return [...picked];

  const scan = createEquipScanner(byName.keys());
  const corpus = [
    isOfficialPlazaComp(comp) ? '' : loadoutSummary(comp),
    ...comp.equipmentTips,
    comp.coreHighlight,
    ...comp.phases.flatMap(p => p.fieldOperators.map(op => op.note || '')),
  ].join('\n');
  for (const hit of scan(corpus)) {
    if (!isDefaultEquip(hit.caveat)) continue;
    picked.add(byName.get(hit.name)!);
    if (picked.size === limit) break;
  }
  return [...picked];
}

export interface WebCompCardProps {
  evaluation: CompBanEvaluation;
  rankIndex?: number;
  banState: BanPickState;
  catalog: SeasonCatalog;
  isFavorite: boolean;
  onToggleFavorite(compId: string): void;
  onCopyShareCode?(comp: MetaCompGuide): void;
  onDeleteLocal?(compId: string): void;
  onSelect(compId: string): void;
  isLineupPreview?: boolean;
}

export const WebCompCard: React.FC<WebCompCardProps> = React.memo(({
  evaluation,
  rankIndex,
  banState,
  catalog,
  isFavorite,
  onToggleFavorite,
  onCopyShareCode,
  onDeleteLocal,
  onSelect,
  isLineupPreview = false,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  const comp = evaluation.comp;
  const kind = resolveCompSourceKind(comp);
  const isOfficialPlaza = kind === 'plaza' && isOfficialPlazaComp(comp);
  const showAuthorNickname = Boolean(comp.authorNickname?.trim())
    && !isOfficialPlaza
    && !(kind === 'builtin' && OFFICIAL_AUTHOR_RE.test(comp.authorNickname!.trim()));
  const seq = resolveCompSequence(comp.seasonId);
  const mainPhaseName = getRecommendedPaceForRound(comp, 15).activePhaseName;
  const mainPhase = comp.phases.find(p => p.phaseName === mainPhaseName) ?? comp.phases[0];
  const previewOps = comp.coverOps?.length
    ? comp.coverOps.slice(0, 5).map(name => ({ name, tier: '' }))
    : (mainPhase?.fieldOperators.slice(0, 5) ?? []);
  const leadOpName = previewOps[0]?.name || '';
  const cardCovs = comp.cardCovenants?.length ? comp.cardCovenants : comp.covenants;
  const parsedCovs = cardCovs.slice(0, 4).map(raw => ({ raw, ...extractCovenantDisplayName(raw) }));
  const primaryCoreCov = parsedCovs.find(c => c.isCore)?.name || ALL_CORE_COVENANT_NAMES.find(c => comp.covenants.some(cv => cv.includes(c))) || '';
  const featuredEquips = extractCompFeaturedEquips(comp, catalog.equips, 3);
  const hasActiveBans = banState.bannedCovenants.length > 0 || banState.bannedOperators.length > 0;
  const diffCls = DIFF_TONE[comp.difficulty] ?? 'is-mid';
  const cleanSubtitle = (comp.subtitle || '').trim();
  const fallbackHighlight = !comp.coreHighlight?.trim()
    ? (mainPhase?.keyActions
        .map(line => line.replace(/^【推导】\s*/, '').trim())
        .find(line => line.length > 0 && line !== cleanSubtitle) ?? '')
    : '';
  const hookHighlight = comp.coreHighlight?.trim() || fallbackHighlight;

  return (
    <article
      className={`wc-card${isLineupPreview ? ' is-preview' : ''}`}
      role={isLineupPreview ? undefined : 'button'}
      tabIndex={isLineupPreview ? undefined : 0}
      onClick={isLineupPreview ? undefined : () => onSelect(comp.id)}
      onKeyDown={isLineupPreview ? undefined : e => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(comp.id);
        }
      }}
    >
      {/* Atmospheric Banner with Lead Operator Portrait + Faction Watermark */}
      <div className="wc-banner">
        {leadOpName && (
          <PlanAPortrait
            name={leadOpName}
            wrapperClassName="wc-hero-art"
            imgClassName="wc-hero-img"
            fallbackClassName="wc-hero-fallback"
          />
        )}
        <div className="wc-banner-scrim" aria-hidden="true" />
        {primaryCoreCov && (
          <div className="wc-faction-watermark" aria-hidden="true">
            <CovenantEmblemSvg name={primaryCoreCov} size={60} />
          </div>
        )}

        <div className="wc-kicker">
          {rankIndex !== undefined && <span className="wc-rank">#{rankIndex + 1}</span>}
          <span className={`wc-seq is-${seq}`}>{seq === 'seq1' ? '序列 I' : '序列 0'}</span>
          <span className={`wc-diff ${diffCls}`}>{comp.difficulty}</span>
          {kind === 'plaza' && isOfficialPlaza && <span className="wc-source is-official">官方精选</span>}
          {kind === 'plaza' && !isOfficialPlaza && <span className="wc-source is-plaza">玩家共创</span>}
          {kind === 'custom' && <span className="wc-source is-local">本地草稿</span>}
          {kind === 'builtin' && <span className="wc-source is-builtin">官方公式</span>}
          {showAuthorNickname && <span className="wc-author">@{comp.authorNickname}</span>}
          <span className="wc-kicker-actions">
            {kind === 'custom' && onDeleteLocal && !isLineupPreview && (
              <button
                type="button"
                className={`wc-del-btn${confirmDelete ? ' is-confirm' : ''}`}
                aria-label={confirmDelete ? `确认删除本地阵容 ${comp.title}` : `删除本地阵容 ${comp.title}`}
                title={confirmDelete ? '再次点击确认删除' : '删除本地草稿'}
                onClick={e => {
                  e.stopPropagation();
                  if (confirmDelete) {
                    setConfirmDelete(false);
                    onDeleteLocal(comp.id);
                  } else {
                    setConfirmDelete(true);
                  }
                }}
              >
                {confirmDelete ? '确认删?' : <Trash2 size={12} />}
              </button>
            )}
            <button
              type="button"
              className={`wc-fav-btn${isFavorite ? ' is-fav' : ''}`}
              aria-label={isFavorite ? '取消收藏' : '收藏阵容'}
              onClick={e => {
                e.stopPropagation();
                onToggleFavorite(comp.id);
              }}
            >
              <Star size={13} fill={isFavorite ? 'currentColor' : 'none'} />
            </button>
          </span>
        </div>

        <h3 className="wc-title" title={comp.title || '未命名阵容'}>{comp.title || '未命名阵容'}</h3>
        <div className="wc-strat-row">
          <StrategyBadge text={comp.strategist || '任意策略家'} compact />
        </div>
      </div>

      {/* Core Roster Strip */}
      <div className="wc-roster">
        {previewOps.length > 0 ? (
          previewOps.map((op, i) => (
            <OperatorAvatar key={`${op.name}-${i}`} name={op.name} tier={op.tier} size="sm" />
          ))
        ) : (
          <span className="d-muted" style={{ fontSize: 12 }}>暂未配置核心干员</span>
        )}
      </div>

      {/* Covenant Pills (with SVG emblems) + Core Equip Badges */}
      <div className="wc-meta-row">
        <div className="wc-covs">
          {parsedCovs.map(cov => {
            const hit = banState.bannedCovenants.some(b => cov.raw.includes(b));
            return (
              <span
                key={cov.raw}
                className={`wc-cov-pill ${cov.isCore ? 'is-core' : 'is-sub'}${hit ? ' is-hit' : ''}`}
              >
                <CovenantEmblemSvg name={cov.name} size={13} />
                <span>{cov.raw}</span>
              </span>
            );
          })}
        </div>

        {featuredEquips.length > 0 && (
          <div className="wc-equips" aria-label="核心装备">
            {featuredEquips.map(eq => (
              <span key={eq.name} className="wc-eq-pill" title={`${eq.name}${eq.normalDesc ? `：${eq.normalDesc}` : ''}`}>
                <EquipIcon trapId={eq.trapId} name={eq.name} size={20} />
                <span>{eq.name.replace(/★$/, '')}</span>
              </span>
            ))}
          </div>
        )}
        {!featuredEquips.length && !comp.equipmentTips.some(tip => tip.trim()) && (
          <small className="d-muted">未提供出装</small>
        )}
      </div>

      {/* Context-Aware Hook OR Ban Fit Status */}
      {hasActiveBans ? (
        <div className={`wc-fit is-${evaluation.status}`}>
          <strong>
            {evaluation.status === 'optimal' ? <Check size={14} /> : <Ban size={14} />}
            <span>{evaluation.statusLabel}</span>
          </strong>
          <span>{summarizeBlockedReasons(evaluation.blockedReasons, comp.subtitle)}</span>
        </div>
      ) : (
        <div className="wc-hook">
          <div className="wc-hook-sub">{cleanSubtitle || '点击查看完整多阶段过渡与跟打节奏'}</div>
          {hookHighlight && (
            <p className="wc-hook-highlight">{hookHighlight}</p>
          )}
        </div>
      )}

      {/* Footer Action & Stats */}
      <div className="wc-foot">
        <span className="wc-enter">
          <span>查看完整攻略</span>
          <ChevronRight size={14} />
        </span>
        <div className="wc-foot-right">
          {onCopyShareCode && !isLineupPreview && (
            <button
              type="button"
              className="wc-share-mini"
              title="复制 13 字短分享码（离线自动回退 PRTS1）"
              onClick={e => {
                e.stopPropagation();
                onCopyShareCode(comp);
              }}
            >
              <Share2 size={12} />
              <span>短分享码</span>
            </button>
          )}
          <span className="wc-stat"><Heart size={12} />{comp.likeCount ?? 0}</span>
          <span className="wc-stat"><MessageSquare size={12} />{comp.commentCount ?? 0}</span>
        </div>
      </div>
    </article>
  );
});
