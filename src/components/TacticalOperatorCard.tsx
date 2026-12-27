// 青逝痕 Tenkinoko 制作
import React, { useSyncExternalStore } from 'react';
import { getActiveSeasonCatalog, subscribeSeasonCatalog } from '../data/seasonCatalog';
import { equipmentNames, type GuideOperator } from '../mobile/guideContent';
import { recommendedSkill } from './guidePresentation';
import { OperatorAvatar } from './OperatorAvatar';
import {
  findCatalogOperator,
  getPrimaryPortraitCandidate,
  PlanACovenantPills,
  PlanAPortrait,
} from './PlanACardParts';

const GENERIC_ROLE_WORDS = [
  '核心战力', '核心输出', '主力输出', '核心辅助', '输出核心', '核心大C',
  '灵动位', '工具人', '大C', '主C', '副C', '核心', '输出', '补强', '过渡', '前排', '后排', '挂件',
];

const MODULE_TAG_RE = /卸模组|下掉?模组|[XYΔ]模/;
const TRANSFER_TAG_RE = /^(?:[^\s：:]{1,6}转(?:职)?|转职.*)$/;
const EQUIP_TAG_RE = /(?:注射器|弹射器|同构体|狙击镜|不融冰|涡轮手套|重锤|浓茶|小鼓|短刀|正装|重刃|骨刺刀|呼吸器|急救箱|作战粮|盾牌|手雷|法阵|竞技旗|镰刀|怀表|对讲机|加速器|天马之翼|佩尔森式|水灯心|装备)/;
const ELITE_TAG_RE = /^(?:需精锐|卡普通)$/;
const SKILL_ONLY_RE = /^(?:带\s*)?([123一二三])\s*技能$/;
const SKILL_PREFIX_RE = /^(?:带\s*)?([123一二三])\s*技能\s+(.+)$/;
const SKILL_MATCH_RE = /^\s*([123一二三]\s*技能)(?:\s*[·+/|,，]?\s*(.*))?$/s;
const TIER_BEN_RE = /[1-6一二三四五六]\s*本/g;
const TIER_JIE_RE = /(?:VI|IV|V|III|II|I|[1-6一二三四五六])\s*阶/gi;
const FLEX_REC_RE = /灵动位推荐\d*/gi;
const BU_TRAILING_RE = /补(?=\s|$)/g;
const PUNCT_STRIP_RE = /[+/、,，·|（）()[\]【】：:\s-]+/g;
const USAGE_SPLIT_RE = /[\r\n·｜|/，,；;。！!]+/;
const WHITESPACE_RE = /\s+/g;
const NEWLINE_JOIN_RE = /\s*\n+\s*/g;
const COLON_RE = /[：:]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const GENERIC_ROLE_RE = new RegExp(GENERIC_ROLE_WORDS.map(escapeRegExp).join('|'), 'gi');
const covenantRegexCache = new Map<string, RegExp>();

function getCovenantRegex(covenantNames: readonly string[]): RegExp | null {
  const allCovenants = [...new Set([...covenantNames, '协防'])]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!allCovenants.length) return null;
  const cacheKey = allCovenants.join('|');
  const cached = covenantRegexCache.get(cacheKey);
  if (cached) return cached;
  const re = new RegExp(allCovenants.map(escapeRegExp).join('|'), 'g');
  if (covenantRegexCache.size > 64) covenantRegexCache.clear();
  covenantRegexCache.set(cacheKey, re);
  return re;
}

/**
 * 清洗干员卡用法说明：若第一分句在去掉可选的技能前缀后仅重复了「阶级/本数、盟约名、泛化定位词」，
 * 则剥离这些已由角标和盟约胶囊展示的冗余信息，仅保留真正有效的技能/模组/出装提示。
 */
export function cleanOperatorUsage(raw: string, covenantNames: readonly string[] = []): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const skillMatch = SKILL_MATCH_RE.exec(trimmed);
  const skillPrefix = skillMatch ? skillMatch[1].replace(WHITESPACE_RE, '') : '';
  const rest = (skillMatch ? (skillMatch[2] ?? '') : trimmed).trim();
  if (!rest) return skillPrefix;

  const covRe = getCovenantRegex(covenantNames);

  let residual = rest
    .replace(TIER_BEN_RE, ' ')
    .replace(TIER_JIE_RE, ' ')
    .replace(FLEX_REC_RE, ' ');
  if (covRe) {
    residual = residual.replace(covRe, ' ');
  }
  residual = residual
    .replace(GENERIC_ROLE_RE, ' ')
    .replace(BU_TRAILING_RE, ' ')
    .replace(PUNCT_STRIP_RE, '');

  if (residual.length === 0) {
    return skillPrefix;
  }
  return trimmed;
}

function shortTagPriority(tag: string): number {
  if (MODULE_TAG_RE.test(tag)) return 0;
  if (TRANSFER_TAG_RE.test(tag)) return 1;
  if (!COLON_RE.test(tag) && (equipmentNames.some(eq => tag.includes(eq)) || EQUIP_TAG_RE.test(tag))) return 2;
  if (ELITE_TAG_RE.test(tag)) return 3;
  if (!COLON_RE.test(tag)) return 4;
  return 5;
}

/**
 * 提炼干员卡正面精炼短标签：保留 X技能，其余片段按「卸/下模组 > XX转 > 首件关键装备 > 需精锐」
 * 最多拼接 1 个不超过 10 字的高价值短标签，避免长备注遮挡立绘。
 */
export function formatOperatorCardUsage(
  note: string | undefined,
  skill: number | undefined,
  covenantPool: readonly string[],
): string {
  let skillLabel = skill ? `${skill}技能` : '';
  const candidates: string[] = [];

  for (const rawPart of (note || '').split(USAGE_SPLIT_RE)) {
    const cleaned = cleanOperatorUsage(rawPart, covenantPool);
    if (!cleaned) continue;

    const skillOnly = SKILL_ONLY_RE.exec(cleaned);
    if (skillOnly) {
      if (!skillLabel) skillLabel = `${skillOnly[1]}技能`;
      continue;
    }

    const skillWithRest = SKILL_PREFIX_RE.exec(cleaned);
    if (skillWithRest) {
      if (!skillLabel) skillLabel = `${skillWithRest[1]}技能`;
      const rest = skillWithRest[2].split('、').map(s => s.trim()).find(Boolean) ?? '';
      if (rest && rest.length <= 10) candidates.push(rest);
      continue;
    }

    const concise = (cleaned.includes('、') ? cleaned.split('、').map(s => s.trim()).find(Boolean) : cleaned) ?? '';
    if (concise && concise.length <= 10) {
      candidates.push(concise);
    }
  }

  const bestCandidate = candidates
    .map((tag, index) => ({ tag, index, priority: shortTagPriority(tag) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)[0];
  const shortTag = bestCandidate
    && (bestCandidate.priority <= 3 || (!skillLabel && bestCandidate.priority === 4 && bestCandidate.tag.length <= 8))
    ? bestCandidate.tag
    : '';

  const showSkill = Boolean(skillLabel) && (!shortTag || !shortTag.replace(WHITESPACE_RE, '').includes(skillLabel));
  return [showSkill ? skillLabel : '', shortTag].filter(Boolean).join(' · ');
}

export interface TacticalOperatorCardProps {
  operator: GuideOperator;
  compId: string;
  className?: string;
  onClick?: () => void;
  onSelect?: (operator: GuideOperator) => void;
  focused?: boolean;
  isBanned?: boolean;
  /** 玩家未持有该预设干员，本局只能由原型等替补入场。禁用状态优先显示。 */
  isUnowned?: boolean;
  /** 实际入场的原型干员；仅在未拥有且未禁用时替换立绘，名称仍保留原预设干员。 */
  substitute?: { name: string; charId?: string };
  eager?: boolean;
}

export const TacticalOperatorCard = React.memo(function TacticalOperatorCard({
  operator,
  compId,
  className = '',
  onClick,
  onSelect,
  focused = false,
  isBanned = false,
  isUnowned = false,
  substitute,
  eager = false,
}: TacticalOperatorCardProps) {
  const { name, role, note } = operator;
  const catalog = useSyncExternalStore(subscribeSeasonCatalog, getActiveSeasonCatalog, getActiveSeasonCatalog);
  const originalPortrait = getPrimaryPortraitCandidate(name);
  const substituteName = isUnowned && !isBanned ? substitute?.name?.trim() || '' : '';
  const portraitName = substituteName || name;
  const portrait = substituteName ? getPrimaryPortraitCandidate(substituteName) : originalPortrait;
  const tier = originalPortrait.canonicalTier || operator.tier;
  const catalogEntry = originalPortrait.isSingle
    ? findCatalogOperator(name, catalog, originalPortrait.cleanName)
    : undefined;
  const covenants = catalogEntry?.covenants ?? [];
  const covenantPool = [
    ...covenants,
    ...catalog.coreCovenants,
    ...catalog.subCovenants,
    ...Object.keys(catalog.covenantThresholds),
  ];
  const skill = recommendedSkill(compId, name);
  const usage = formatOperatorCardUsage(note, skill, covenantPool);
  const handleClick = () => {
    if (onSelect) onSelect(operator);
    else onClick?.();
  };
  const unavailable = isBanned || isUnowned;
  const availabilityClass = isBanned ? ' is-banned' : isUnowned ? ' is-unowned' : '';
  const availabilityLabel = isBanned
    ? '本局已禁用'
    : isUnowned
      ? `未拥有${substituteName ? `，由原型${substituteName}入场` : ''}`
      : '';
  return (
    <button
      type="button"
      className={`ak-operator-card ${className}${focused ? ' is-focused' : ''}${availabilityClass}`}
      data-tier={tier}
      data-long-name={name.length >= 5 || undefined}
      data-has-portrait={portrait.isSingle ? 'true' : undefined}
      data-assist={catalogEntry?.isAssist ? 'true' : undefined}
      data-banned={isBanned ? 'true' : undefined}
      data-unowned={isUnowned && !isBanned ? 'true' : undefined}
      data-substitute={substituteName || undefined}
      data-core-role={role && /核心|主C/i.test(role) ? 'true' : undefined}
      aria-label={unavailable ? `查看${name}详情（${availabilityLabel}）` : `查看${name}详情`}
      title={`${note ? `${name}：${note.replace(NEWLINE_JOIN_RE, ' · ')}` : name}${unavailable ? `（${availabilityLabel}）` : ''}`}
      onClick={handleClick}
    >
      <div className="ak-operator-art">
        {portrait.isSingle ? (
          <PlanAPortrait
            name={portraitName}
            wrapperClassName="ak-operator-plan-a-portrait"
            imgClassName="ak-operator-plan-a-img"
            fallbackClassName="ak-operator-plan-a-fallback"
            loading={eager ? 'eager' : 'lazy'}
          />
        ) : (
          <OperatorAvatar className="ak-operator-avatar" name={portraitName} tier={tier} size="sm" showName={false} eager={eager} />
        )}
        {tier && <span className="ak-operator-tier">{tier}</span>}
      </div>
      <span className="ak-operator-caption">
        <span className="ak-operator-heading">
          {tier && <span className="ak-operator-tier-inline">{tier}</span>}
          <strong>{name}</strong>
          {isBanned && <span className="ak-banned-badge" aria-label="本局已禁用">禁</span>}
          {!isBanned && isUnowned && <span className="ak-unowned-badge" aria-label="未拥有">未拥有</span>}
          {!isBanned && isUnowned && substituteName && (
            <span className="ak-substitute-badge" title={`实际入场：${substituteName}（原型补位）`}>原型·{substituteName}</span>
          )}
          {catalogEntry?.isAssist === true && <span className="ak-assist-badge">外援</span>}
        </span>
        <PlanACovenantPills
          covenants={covenants}
          coreCovenants={catalog.coreCovenants}
          containerClassName="ak-operator-covenants"
          pillClassName="ak-cov-pill"
        />
        {(role || usage) && (
          <span className="ak-operator-meta-line">
            {role && <small>{role}</small>}
            {usage && <em>{usage}</em>}
          </span>
        )}
      </span>
    </button>
  );
});
