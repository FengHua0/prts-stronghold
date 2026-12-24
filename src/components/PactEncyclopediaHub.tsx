// 青逝痕 Tenkinoko 制作
import React, {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crown,
  Filter,
  Flame,
  Grid,
  Heart,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Skull,
  Sparkles,
  Swords,
  Users,
  X,
} from 'lucide-react';
import {
  PACT_ALL_OPERATORS,
  PACT_ASSIST_OPERATORS,
  PACT_BOSSES,
  PACT_BOSS_ATTENDANT_ABILITIES,
  PACT_COVENANTS,
  PACT_COVENANT_SECTIONS,
  PACT_ENEMIES,
  PACT_OPERATORS,
  PACT_STRATEGIES,
  PACT_WEAPONS,
  ROMAN_TIER,
  coerceBondsForMatchMode,
  filterPactBosses,
  filterPactEnemies,
  filterPactOperators,
  filterPactStrategies,
  filterPactWeapons,
  formatBossMetric,
  formatBossRange,
  getAllOperatorsByCovenant,
  BOSS_DIFF_LABELS,
  getBossEncounter,
  getBossWaveHp,
  parseStrategyMeta,
  toggleBondSelection,
  tokenizeBossMechanicText,
  tokenizeRichEffect,
  type BondMatchMode,
  type OperatorPoolScope,
  type PactBoss,
  type PactBossAbility,
  type PactBossSimpleAbility,
  type PactCovenant,
  type PactEnemy,
  type PactOperator,
  type PactStrategy,
  type PactWeapon,
  type StrategyParsedMeta,
} from '../data/pactEncyclopedia';
import {
  TRANSFER_ITEM_RECIPES,
  type OperatorPlacement,
  type TransferItemRecipe,
} from '../data/strongholdData';
import enemyPortraitsJson from '../desktop/enemyPortraits.json';
import enemyPortraitsUrl from '../desktop/enemyPortraits.webp';
import { EquipIcon } from '../desktop/EquipIcon';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { OperatorAvatar } from './OperatorAvatar';
import { CovenantEmblemSvg } from './StrongholdSvgIcons';
import { Tactical2DMapView } from './Tactical2DMapView';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { matchCovenantsByQuery, matchesCovenantQuery } from '../utils/tacticalLogic';
import './pactEncyclopedia.css';

type OperatorAbilityMap = typeof import('./referenceData').operatorAbilities;
let cachedOperatorAbilities: OperatorAbilityMap | null = null;

export type PactReferenceTab =
  | 'operators'
  | 'covenants'
  | 'weapons'
  | 'strategies'
  | 'bosses'
  | 'enemies'
  | 'tactical';

interface PactEncyclopediaHubProps {
  visible?: boolean;
  activeTab: PactReferenceTab;
  onChangeTab: (tab: PactReferenceTab) => void;
  selectedCompId?: string;
  onSelectCompId: (id: string) => void;
  bannedCovenants: string[];
  selectedMapId: string;
  onSelectMapId: (id: string) => void;
  stageMode: '道中' | 'Boss战';
  onChangeStageMode: (mode: '道中' | 'Boss战') => void;
  selectedPlacement: OperatorPlacement | null;
  onSelectPlacement: (node: OperatorPlacement | null) => void;
  onOpenImage: (url: string, title: string) => void;
}

const TIER_COLORS: Record<number, string> = {
  1: '#c8cdd6',
  2: '#4ade80',
  3: '#38bdf8',
  4: '#c084fc',
  5: '#ffe600',
  6: '#fb923c',
};

function parseTraitDisplay(traits: readonly string[]): { branch: string; main: string; note: string } {
  const raw = traits.join(' ').trim();
  const [headRaw, ...noteParts] = raw.split(/\s+分支信息\s+/);
  const head = headRaw.trim();
  const note = noteParts.join(' ').trim();
  const condMatch = head.match(/^分支\s+条件\s+描述\s+(\S+)\s+([\s\S]+)$/);
  if (condMatch) {
    const branch = condMatch[1];
    const stages = condMatch[2]
      .split(/精英阶段\d\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const lastStage = stages.length > 0 ? stages[stages.length - 1] : condMatch[2].trim();
    const main = lastStage.replace(/[（(]精英\d后更新[）)]$/g, '').trim();
    return { branch, main, note };
  }
  const simpleMatch = head.match(/^分支\s+描述\s+(\S+)\s+([\s\S]+)$/);
  if (simpleMatch) {
    return { branch: simpleMatch[1], main: simpleMatch[2].trim(), note };
  }
  return { branch: '', main: head, note };
}

const enemySlotMap = new Map<string, number>(
  (enemyPortraitsJson.ids as string[]).map((id, idx) => [id, idx]),
);
const enemyPortraitRows = Math.ceil(enemyPortraitsJson.ids.length / enemyPortraitsJson.columns);

const COVENANT_BY_NAME = new Map<string, PactCovenant>(
  PACT_COVENANTS.map((c) => [c.name, c]),
);

const ALL_OPS_BY_COVENANT = new Map<string, { shop: PactOperator[]; assist: PactOperator[]; all: PactOperator[] }>(
  PACT_COVENANTS.map((c) => [c.name, getAllOperatorsByCovenant(c.name)]),
);

const PARSED_STRATEGIES: readonly (PactStrategy & { parsed: StrategyParsedMeta })[] =
  PACT_STRATEGIES.map((s) => ({ ...s, parsed: parseStrategyMeta(s.effect) }));

const CORE_COVENANTS = PACT_COVENANTS.filter((c) => c.kind === 'core');
const SUB_COVENANTS = PACT_COVENANTS.filter((c) => c.kind === 'sub');
const NORMAL_BOSS_COUNT = PACT_BOSSES.filter((b) => !b.isHidden).length;
const HIDDEN_BOSS_COUNT = PACT_BOSSES.filter((b) => b.isHidden).length;

const RECIPE_BY_WEAPON_NAME = new Map<string, TransferItemRecipe>(
  TRANSFER_ITEM_RECIPES.map((r) => [r.baseEquipmentName, r]),
);
const RECIPE_NAME_SET = new Set<string>(RECIPE_BY_WEAPON_NAME.keys());

const BOSS_BY_ENEMY_ID = new Map<string, PactBoss>(
  PACT_BOSSES.map((b) => [b.enemyId, b]),
);

const ENEMY_PORTRAIT_ID_BY_NAME = (() => {
  const map = new Map<string, string>();
  for (const e of PACT_ENEMIES) {
    if (!map.has(e.name) || enemySlotMap.has(e.id)) {
      map.set(e.name, e.id);
    }
  }
  return map;
})();

function resolveAttendantEnemyId(attendantName: string): string | undefined {
  return ENEMY_PORTRAIT_ID_BY_NAME.get(attendantName)
    ?? ENEMY_PORTRAIT_ID_BY_NAME.get(attendantName.split('/')[0]);
}

const WEAPON_COUNT_BY_BOND = (() => {
  const map = new Map<string, number>();
  for (const w of PACT_WEAPONS) {
    if (w.giveBond) map.set(w.giveBond, (map.get(w.giveBond) || 0) + 1);
  }
  return map;
})();

const STRAT_COUNT_BY_BOND = (() => {
  const map = new Map<string, number>();
  for (const s of PACT_STRATEGIES) {
    for (const b of s.relateBonds) map.set(b, (map.get(b) || 0) + 1);
  }
  return map;
})();

type MergedPactEnemy = PactEnemy & { variantCount: number; variantIds: string[]; stageSubtitle?: string };

function mergeDuplicatePactEnemies(enemies: readonly PactEnemy[]): MergedPactEnemy[] {
  const map = new Map<string, MergedPactEnemy>();
  for (const e of enemies) {
    const key = `${e.name}|${e.hp}|${e.atk}|${e.def}|${e.res}|${e.isBoss ? 1 : 0}|${e.specialType}`;
    const existing = map.get(key);
    if (existing) {
      existing.variantCount += 1;
      existing.variantIds.push(e.id);
    } else {
      map.set(key, { ...e, variantCount: 1, variantIds: [e.id] });
    }
  }
  const merged = [...map.values()];
  // 为同名但不同面板/阶段的条目（如两行「假想敌：胄」「假想敌：械」及高/低阶常规怪）补充阶段/回合副标
  const byName = new Map<string, MergedPactEnemy[]>();
  for (const item of merged) {
    const bucket = byName.get(item.name) ?? [];
    bucket.push(item);
    byName.set(item.name, bucket);
  }
  for (const item of merged) {
    const siblings = byName.get(item.name) ?? [item];
    const bosses = item.variantIds
      .map((id) => BOSS_BY_ENEMY_ID.get(id))
      .filter((b): b is PactBoss => Boolean(b));
    if (bosses.length > 0) {
      const hasNormal = bosses.some((b) => !b.isHidden);
      const hasHidden = bosses.some((b) => b.isHidden);
      if (hasNormal && hasHidden) {
        item.stageSubtitle = 'R14 常规 / R15 隐秘首领';
      } else if (hasHidden) {
        item.stageSubtitle = 'R15 隐秘首领 · 二阶段/强化';
      } else if (siblings.length > 1) {
        item.stageSubtitle = 'R14 常规首领 · 初遇形态';
      } else {
        item.stageSubtitle = 'R14 常规首领';
      }
      continue;
    }
    if (siblings.length > 1) {
      const sorted = [...siblings].sort((a, b) => b.hp - a.hp || b.atk - a.atk);
      const rank = sorted.indexOf(item);
      if (siblings.length === 2) {
        item.stageSubtitle = rank === 0 ? '后期高阶阶段' : '前期阶段';
      } else {
        item.stageSubtitle = `阶段变体 ${rank + 1}`;
      }
    }
  }
  return merged;
}

const MERGED_ALL_ENEMIES = mergeDuplicatePactEnemies(PACT_ENEMIES);

const ENEMY_SPECIAL_TYPES = (() => {
  const counts = new Map<string, number>();
  for (const e of MERGED_ALL_ENEMIES) {
    if (e.specialType) counts.set(e.specialType, (counts.get(e.specialType) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
})();

const EnemyPortraitBadge = React.memo(function EnemyPortraitBadge({
  id,
  size = 34,
}: {
  id?: string;
  size?: number;
}) {
  if (!id) return null;
  const direct = enemySlotMap.get(id) ?? enemySlotMap.get(id.replace(/_[23]$/, ''));
  if (direct === undefined) {
    return (
      <span
        style={{
          width: size,
          height: size,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#0a0c10',
          border: '1px solid rgba(255,255,255,0.12)',
          borderRadius: 2,
          color: '#64748b',
          flexShrink: 0,
        }}
      >
        <Skull size={Math.round(size * 0.5)} />
      </span>
    );
  }
  const col = direct % enemyPortraitsJson.columns;
  const row = Math.floor(direct / enemyPortraitsJson.columns);
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        display: 'inline-block',
        flexShrink: 0,
        borderRadius: 2,
        border: '1px solid rgba(255,255,255,0.16)',
        backgroundColor: '#0a0c10',
        backgroundImage: `url(${enemyPortraitsUrl})`,
        backgroundSize: `${enemyPortraitsJson.columns * 100}% ${enemyPortraitRows * 100}%`,
        backgroundPosition: `${(col * 100) / (enemyPortraitsJson.columns - 1)}% ${(row * 100) / (enemyPortraitRows - 1)}%`,
      }}
    />
  );
});

const OpMiniPortrait = React.memo(function OpMiniPortrait({
  name,
  size = 24,
}: {
  name: string;
  size?: number;
}) {
  const item = resolveOperatorAvatars(name)[0];
  const src = item?.avatarUrl || item?.remoteAvatarUrl;
  if (!src) {
    return (
      <span
        style={{
          width: size,
          height: size,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#1e2430',
          border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: 2,
          fontSize: Math.max(9, Math.round(size * 0.48)),
          fontWeight: 700,
          color: '#cbd5e1',
          flexShrink: 0,
        }}
      >
        {name.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={name}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      style={{
        width: size,
        height: size,
        objectFit: 'cover',
        borderRadius: 2,
        border: '1px solid rgba(255,255,255,0.14)',
        background: '#0a0c10',
        flexShrink: 0,
      }}
    />
  );
});

const OpCardPortrait = React.memo(function OpCardPortrait({
  name,
  tierColor,
  size = 58,
  className = 'pe-op-portrait',
}: {
  name: string;
  tierColor: string;
  size?: number;
  className?: string;
}) {
  const item = resolveOperatorAvatars(name)[0];
  const primary = item?.avatarUrl || item?.remoteAvatarUrl || null;
  const fallback = item?.avatarUrl && item?.remoteAvatarUrl && item.remoteAvatarUrl !== item.avatarUrl
    ? item.remoteAvatarUrl
    : null;
  const [failedStage, setFailedStage] = useState(0);
  const src = failedStage === 0 ? primary : failedStage === 1 ? fallback : null;

  if (!src) {
    return (
      <span
        className="pe-op-portrait-fallback"
        style={{ width: size, height: size, '--tier-color': tierColor } as React.CSSProperties}
      >
        {name.slice(0, 2)}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className={className}
      style={{ '--tier-color': tierColor } as React.CSSProperties}
      onError={() => setFailedStage((s) => s + 1)}
    />
  );
});

const RichEffectText = React.memo(function RichEffectText({
  text,
  baselineText,
}: {
  text: string;
  baselineText?: string;
}) {
  const tokens = useMemo(() => tokenizeRichEffect(text, baselineText), [text, baselineText]);
  return (
    <>
      {tokens.map((tok, i) => {
        if (tok.kind === 'timing') {
          return (
            <span key={i} className="pe-rt-timing">
              {tok.value}
            </span>
          );
        }
        if (tok.kind === 'bond') {
          return (
            <span key={i} className="pe-rt-bond">
              {tok.value}
            </span>
          );
        }
        if (tok.kind === 'number-diff') {
          return (
            <span key={i} className="pe-rt-num-diff">
              {tok.value}
            </span>
          );
        }
        if (tok.kind === 'number') {
          return (
            <span key={i} className="pe-rt-num">
              {tok.value}
            </span>
          );
        }
        return <React.Fragment key={i}>{tok.value}</React.Fragment>;
      })}
    </>
  );
});

/**
 * Keeps visited sub-tabs mounted in the DOM (hidden via CSS) so switching tabs
 * is instant with zero remounting, while skipping React re-renders completely
 * whenever the panel stays hidden (prev.active === false && next.active === false).
 */
const KeepAlivePanel = React.memo(
  function KeepAlivePanel({
    active,
    className = 'pe-panel',
    children,
  }: {
    active: boolean;
    className?: string;
    children: React.ReactNode;
  }) {
    return (
      <div className={className} hidden={!active}>
        {children}
      </div>
    );
  },
  (prev, next) => !prev.active && !next.active,
);

function triggerToneClass(triggerKind: string): string {
  if (triggerKind === '自选外援') return 'is-assist';
  if (triggerKind === '持续叠加') return 'is-stack-loop';
  if (triggerKind === '单次叠加') return 'is-stack-once';
  if (triggerKind === '作战能力') return 'is-combat';
  return 'is-prep';
}

function formatWan(num: number): string {
  if (!num) return '—';
  if (num >= 10000) return `${(num / 10000).toFixed(num >= 100000 ? 1 : 2)}万`;
  return num.toLocaleString('zh-CN');
}

const OperatorLargeCard = React.memo(function OperatorLargeCard({
  op,
  elite,
  hasRefDetail,
  bannedSet,
  selectedBondSet,
  onSetElite,
  onToggleBond,
  onOpenDetail,
}: {
  op: PactOperator;
  elite: boolean;
  hasRefDetail: boolean;
  bannedSet: ReadonlySet<string>;
  selectedBondSet: ReadonlySet<string>;
  onSetElite: (id: string, elite: boolean) => void;
  onToggleBond: (bondName: string) => void;
  onOpenDetail: (op: PactOperator) => void;
}) {
  const isAssist = Boolean(op.isAssist);
  const tierColor = isAssist ? '#22d3ee' : (TIER_COLORS[op.tier] || '#d4d4d8');
  const desc = isAssist ? op.normalDesc : (elite ? op.eliteDesc : op.normalDesc);

  return (
    <article
      className={`pe-op-card ${!isAssist && elite ? 'is-elite' : ''} ${isAssist ? 'is-assist' : ''}`}
      data-assist={isAssist ? 'true' : undefined}
    >
      <div className="pe-op-avatar-col">
        <div
          className="pe-op-avatar-box"
          onClick={() => onOpenDetail(op)}
          title="点击查看干员天赋、技能与模组详情"
        >
          <OpCardPortrait name={op.name} tierColor={tierColor} size={58} />
          <span
            className={`pe-tier-tag ${isAssist ? 'is-assist' : ''}`}
            style={{ '--tier-color': tierColor } as React.CSSProperties}
          >
            {isAssist ? 'V/VI' : ROMAN_TIER[op.tier]}
          </span>
        </div>
      </div>

      <div className="pe-op-body">
        <div className="pe-op-top">
          <div className="pe-op-name-row">
            <button
              type="button"
              className="pe-op-name"
              onClick={() => onOpenDetail(op)}
              title={op.name}
            >
              {op.name}
            </button>
            {isAssist && <span className="pe-assist-badge">外援</span>}
          </div>
          {isAssist ? (
            <span className="pe-assist-slot-badge">DIY V/VI阶编队</span>
          ) : (
            <div className="pe-grade-toggle" role="group" aria-label={`${op.name}普通或精锐切换`}>
              <button
                type="button"
                className={`pe-grade-btn ${!elite ? 'is-active' : ''}`}
                onClick={() => onSetElite(op.id, false)}
              >
                普通
              </button>
              <button
                type="button"
                className={`pe-grade-btn is-elite ${elite ? 'is-active' : ''}`}
                onClick={() => onSetElite(op.id, true)}
              >
                精锐
              </button>
            </div>
          )}
        </div>

        <div className="pe-op-tags-row">
          <span className={`pe-trigger-pill ${triggerToneClass(op.triggerKind)}`}>
            <Sparkles size={11} />
            <span>{op.triggerLabel}</span>
          </span>
          <div className="pe-op-bonds">
            {op.bonds.map((b) => (
              <button
                key={b}
                type="button"
                className={`pe-op-bond-chip ${selectedBondSet.has(b) ? 'is-selected' : ''} ${bannedSet.has(b) ? 'is-banned' : ''}`}
                onClick={() => onToggleBond(b)}
                title={bannedSet.has(b) ? `${b}（本局受限）· 点击筛选` : `点击筛选【${b}】`}
              >
                <CovenantEmblemSvg name={b} size={13} />
                <span>{b}</span>
              </button>
            ))}
          </div>
        </div>

        <p className="pe-op-desc">
          <RichEffectText
            text={desc || '暂无词条描述'}
            baselineText={!isAssist && elite ? op.normalDesc : undefined}
          />
        </p>

        {hasRefDetail && (
          <div className="pe-op-footer">
            <button type="button" className="pe-detail-link" onClick={() => onOpenDetail(op)}>
              天赋 / 技能 / 模组详情 <ChevronRight size={12} />
            </button>
          </div>
        )}
      </div>
    </article>
  );
});

const CovenantCard = React.memo(function CovenantCard({
  c,
  banned,
  onOpenCovenantOps,
}: {
  c: PactCovenant;
  banned: boolean;
  onOpenCovenantOps: (cov: PactCovenant) => void;
}) {
  const sections = PACT_COVENANT_SECTIONS.get(c.id) ?? [];
  const group = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
  return (
    <article
      className={`pe-cov-card ${c.kind === 'core' ? 'is-core' : 'is-sub'} ${banned ? 'is-banned' : ''}`}
    >
      <div className="pe-cov-head">
        <div className="pe-cov-title-wrap">
          <CovenantEmblemSvg name={c.name} size={24} />
          <span className="pe-cov-title">{c.name}</span>
          <span className="pe-skill-chip">
            {c.kind === 'core' ? '核心' : '附加'} · {c.activeCount}人激活
          </span>
          {c.isActiveInDeck && <span className="pe-comp-badge">备战区生效</span>}
          {banned && (
            <span style={{ fontSize: 10.5, color: '#ff8e88', fontWeight: 700 }}>本局受限</span>
          )}
        </div>
        {group.all.length > 0 ? (
          <button
            type="button"
            className="pe-action-btn"
            onClick={() => onOpenCovenantOps(c)}
          >
            查看 {group.shop.length}
            {group.assist.length > 0 ? ` + ${group.assist.length}外援` : ''} 名干员 <ChevronRight size={12} />
          </button>
        ) : (
          <span className="pe-skill-chip">自选 / 装备触发</span>
        )}
      </div>

      <div className="pe-cov-sections">
        {sections.map((sec, idx) => (
          <div
            key={idx}
            className={`pe-cov-sec ${sec.kind === 'full' ? 'is-full' : sec.kind === 'milestone' ? 'is-milestone' : ''}`}
          >
            <span className="pe-cov-sec-tag">{sec.tag}</span>
            <div className="pe-cov-sec-text">
              <RichEffectText text={sec.text} />
            </div>
          </div>
        ))}
      </div>
    </article>
  );
});

const WeaponCard = React.memo(function WeaponCard({
  w,
  recipe,
  showElite,
  activeWeaponBond,
  onSelectWeaponBond,
  onSetWeaponElite,
}: {
  w: PactWeapon;
  recipe?: TransferItemRecipe;
  showElite: boolean;
  activeWeaponBond: string;
  onSelectWeaponBond: (bond: string) => void;
  onSetWeaponElite: (id: string, elite: boolean) => void;
}) {
  return (
    <article className={`pe-weapon-card ${w.giveBond ? 'is-transfer' : ''}`}>
      <div className="pe-weapon-top">
        <EquipIcon trapId={w.trapId} name={w.name} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <strong style={{ fontSize: 14, color: '#f8fafc' }}>{w.name}</strong>
            <span className="pe-cost-badge">◆ {w.price}费</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 5, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {w.giveBond && (
                <button
                  type="button"
                  className="pe-op-bond-chip"
                  onClick={() => onSelectWeaponBond(activeWeaponBond === w.giveBond ? '全部' : w.giveBond)}
                  title={`点击筛选【${w.giveBond}】转职武器`}
                >
                  <CovenantEmblemSvg name={w.giveBond} size={12} />
                  <span>转职 · {w.giveBond}</span>
                </button>
              )}
              {w.hideInShop && <span className="pe-skill-chip">特殊获取</span>}
            </div>
            {w.eliteDesc && (
              <div className="pe-grade-toggle">
                <button
                  type="button"
                  className={`pe-grade-btn ${!showElite ? 'is-active' : ''}`}
                  onClick={() => onSetWeaponElite(w.id, false)}
                >
                  普通
                </button>
                <button
                  type="button"
                  className={`pe-grade-btn is-elite ${showElite ? 'is-active' : ''}`}
                  onClick={() => onSetWeaponElite(w.id, true)}
                >
                  进阶
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="pe-op-desc">
        <RichEffectText
          text={showElite && w.eliteDesc ? w.eliteDesc : w.normalDesc}
          baselineText={showElite && w.eliteDesc ? w.normalDesc : undefined}
        />
      </p>

      {recipe && (
        <div className="pe-weapon-recipe">
          {recipe.freeSourceOperators.length > 0 && (
            <div>
              <span style={{ color: '#94a3b8' }}>免费产出：</span>
              <strong style={{ color: '#7cf3ff' }}>{recipe.freeSourceOperators.join('、')}</strong>
            </div>
          )}
          {recipe.bestRecipients.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ color: '#94a3b8' }}>推荐佩戴：</span>
              {recipe.bestRecipients.map((rName) => (
                <span
                  key={rName}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#ffe600', fontWeight: 700 }}
                >
                  <OpMiniPortrait name={rName} size={18} />
                  {rName}
                </span>
              ))}
            </div>
          )}
          <div style={{ color: '#cbd5e1', lineHeight: 1.48 }}>{recipe.tacticalNote}</div>
        </div>
      )}
    </article>
  );
});

const StrategyCard = React.memo(function StrategyCard({
  s,
  onOpenCovenantByName,
}: {
  s: PactStrategy & { parsed: StrategyParsedMeta };
  onOpenCovenantByName: (bondName: string) => void;
}) {
  return (
    <article className="pe-strat-card">
      {s.image ? (
        <img
          src={s.image.startsWith('/') ? `.${s.image}` : s.image}
          alt={`${s.name}·${s.title}`}
          width={58}
          height={58}
          className="pe-strat-img"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <div className="pe-strat-img" />
      )}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14.5, color: '#ffe600' }}>{s.title}</strong>
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>{s.name}</span>
          </div>
          <span
            className="pe-num"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 12,
              color: '#4ade80',
              fontWeight: 800,
              flexShrink: 0,
            }}
          >
            <Heart size={11} />
            {s.hp}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
          <span className={`pe-strat-kind ${s.parsed.actionKind === 'passive' ? 'is-passive' : 'is-active'}`}>
            {s.parsed.actionBadge}
          </span>
          {s.parsed.unlockNote && (
            <span className="pe-skill-chip">{s.parsed.unlockNote}</span>
          )}
          {s.relateBonds.map((b) => (
            <button
              key={b}
              type="button"
              className="pe-op-bond-chip"
              onClick={() => onOpenCovenantByName(b)}
              title={`查看【${b}】干员列表`}
            >
              <CovenantEmblemSvg name={b} size={12} />
              <span>{b}</span>
            </button>
          ))}
        </div>

        <p className="pe-op-desc">
          <RichEffectText text={s.parsed.body} />
        </p>

        {s.parsed.subNotes.map((note, idx) => (
          <div key={idx} className="pe-strat-subnote">
            <RichEffectText text={note} />
          </div>
        ))}
      </div>
    </article>
  );
});

const BossMechanicRichText = React.memo(function BossMechanicRichText({ text }: { text: string }) {
  const tokens = tokenizeBossMechanicText(text);
  return (
    <>
      {tokens.map((tk, idx) => {
        if (tk.kind === 'entity') {
          return <span key={idx} className="pe-bm-entity">{tk.value}</span>;
        }
        if (tk.kind === 'skill') {
          return <span key={idx} className="pe-bm-skill">{tk.value}</span>;
        }
        if (tk.kind === 'status') {
          return <span key={idx} className="pe-bm-status">{tk.value}</span>;
        }
        if (tk.kind === 'number') {
          return <span key={idx} className="pe-bm-num">{tk.value}</span>;
        }
        return <React.Fragment key={idx}>{tk.value}</React.Fragment>;
      })}
    </>
  );
});

const BossAbilityItem = React.memo(function BossAbilityItem({
  ability,
  isHiddenPhase = false,
}: {
  ability: PactBossAbility | PactBossSimpleAbility;
  isHiddenPhase?: boolean;
}) {
  const hasHeader = Boolean(ability.title || ability.silenceable);
  return (
    <div
      className={`pe-boss-ability-card${isHiddenPhase ? ' is-hidden-phase' : ''}${ability.silenceable ? ' is-silenceable' : ''}${ability.title ? ' is-named' : ''}`}
    >
      {hasHeader && (
        <div className="pe-boss-ability-head">
          {ability.title && <span className="pe-boss-ability-title">【{ability.title}】</span>}
          {ability.silenceable && <span className="pe-boss-silence-chip">可被沉默</span>}
        </div>
      )}
      <div className="pe-boss-ability-text">
        <BossMechanicRichText text={ability.text} />
      </div>
    </div>
  );
});

const BossCard = React.memo(function BossCard({
  b,
  bossDiff,
  onSelectBoss,
}: {
  b: PactBoss;
  bossDiff: keyof PactBoss['hpByMode'];
  onSelectBoss: (boss: PactBoss) => void;
}) {
  const wave = getBossEncounter(b)?.rounds[b.isHidden ? 15 : 14];
  const hasModeHp = b.hpByMode[bossDiff] > 0;
  const modeHp = b.hpByMode[bossDiff] || b.baseStats?.hp || 0;
  const atk = wave ? Math.round(wave.stats[1]) : b.baseStats?.atk ?? null;
  const def = wave ? Math.round(wave.stats[2]) : b.baseStats?.def ?? null;
  const res = wave ? Math.round(wave.stats[3]) : b.baseStats?.res ?? null;

  const damageTypes = b.profile?.damageTypes ?? [];
  const skillTitles: string[] = [];
  for (const ab of b.abilities ?? []) {
    if (ab.title && !skillTitles.includes(ab.title)) {
      if (b.isHidden || ab.phase !== 'hidden') {
        skillTitles.push(ab.title);
      }
    }
    if (skillTitles.length >= 2) break;
  }
  const hasSilenceHint = Boolean(
    b.abilities?.some((ab) => ab.silenceable) || b.profile?.vulnerabilities.includes('沉默'),
  );
  const firstControlHint = hasSilenceHint
    ? '可沉默'
    : b.profile?.vulnerabilities[0]
      ? `可${b.profile.vulnerabilities[0]}`
      : '';
  const abilityCount = b.abilities?.length ?? 0;

  return (
    <article
      className={`pe-boss-card ${b.isHidden ? 'is-hidden' : ''}`}
      onClick={() => onSelectBoss(b)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectBoss(b);
        }
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
        <EnemyPortraitBadge id={b.enemyId} size={50} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15, color: '#f8fafc' }}>{b.name}</strong>
            <span className={b.isHidden ? 'pe-boss-tag-hidden' : 'pe-boss-tag-normal'}>
              {b.isHidden ? '隐秘首领 · R15' : '常规首领 · R14'}
            </span>
            {damageTypes.map((dt) => (
              <span
                key={dt}
                className={`pe-boss-dmg-chip ${dt === '法术' ? 'is-arts' : 'is-phys'}`}
              >
                {dt}
              </span>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: '#8b95a5', marginTop: 3 }}>
            {wave && wave.attendants.length > 0
              ? `随行：${wave.attendants.map(([aName]) => aName).slice(0, 3).join(' / ')}`
              : hasModeHp
                ? '点击查看技能机制、抗性与全难度档案'
                : '隐藏档案 · 点击查看技能机制与基础面板'}
          </div>
        </div>
        <ChevronRight size={15} style={{ color: '#64748b', flexShrink: 0 }} />
      </div>

      {(skillTitles.length > 0 || firstControlHint || abilityCount > 0) && (
        <div className="pe-boss-card-tags">
          {skillTitles.map((title) => (
            <span key={title} className="pe-boss-card-skill-chip">
              【{title}】
            </span>
          ))}
          {skillTitles.length === 0 && abilityCount > 0 && (
            <span className="pe-boss-card-skill-chip">
              {abilityCount} 项官方机制
            </span>
          )}
          {firstControlHint && (
            <span className="pe-boss-card-ctrl-chip">{firstControlHint}</span>
          )}
        </div>
      )}

      <div className="pe-boss-stats">
        <div className="pe-boss-stat">
          <div className="pe-boss-stat-label">{hasModeHp ? '当前血量' : '基础血量'}</div>
          <div className={`pe-boss-stat-val${modeHp > 0 ? '' : ' is-pending'}`} style={modeHp > 0 ? { color: '#ff6b63' } : undefined}>
            {modeHp > 0 ? formatWan(modeHp) : '待收录'}
          </div>
        </div>
        <div className="pe-boss-stat">
          <div className="pe-boss-stat-label">基础攻击</div>
          <div className="pe-boss-stat-val">{atk ?? '—'}</div>
        </div>
        <div className="pe-boss-stat">
          <div className="pe-boss-stat-label">防御</div>
          <div className="pe-boss-stat-val" style={{ color: '#fbbf24' }}>
            {def ?? '—'}
          </div>
        </div>
        <div className="pe-boss-stat">
          <div className="pe-boss-stat-label">法抗</div>
          <div className="pe-boss-stat-val" style={{ color: '#7cf3ff' }}>
            {res ?? '—'}
          </div>
        </div>
      </div>
    </article>
  );
});

const PRIMARY_TABS: {
  id: PactReferenceTab;
  label: string;
  count: number;
  Icon: React.ComponentType<{ size?: number }>;
}[] = [
  { id: 'operators', label: '干员', count: PACT_ALL_OPERATORS.length, Icon: Users },
  { id: 'covenants', label: '盟约', count: PACT_COVENANTS.length, Icon: BookOpen },
  { id: 'weapons', label: '武器', count: PACT_WEAPONS.length, Icon: Swords },
  { id: 'strategies', label: '策略', count: PACT_STRATEGIES.length, Icon: Flame },
  { id: 'bosses', label: 'Boss', count: PACT_BOSSES.length, Icon: Crown },
  { id: 'enemies', label: '敌人', count: MERGED_ALL_ENEMIES.length, Icon: Skull },
];

const TOOL_TABS: {
  id: PactReferenceTab;
  label: string;
  Icon: React.ComponentType<{ size?: number }>;
}[] = [
  { id: 'tactical', label: '2D 站位', Icon: Grid },
];

export const PactEncyclopediaHub: React.FC<PactEncyclopediaHubProps> = React.memo(({
  visible = true,
  activeTab,
  onChangeTab,
  selectedCompId: _selectedCompId,
  onSelectCompId: _onSelectCompId,
  bannedCovenants,
  selectedMapId,
  onSelectMapId,
  stageMode,
  onChangeStageMode,
  selectedPlacement,
  onSelectPlacement,
  onOpenImage,
}) => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  // Track visited tabs so each tab mounts lazily once and stays alive for instant switching
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<PactReferenceTab>>(
    () => new Set<PactReferenceTab>([activeTab]),
  );

  useEffect(() => {
    if (visitedTabs.has(activeTab)) return;
    startTransition(() => {
      setVisitedTabs((prev) => {
        if (prev.has(activeTab)) return prev;
        const next = new Set(prev);
        next.add(activeTab);
        return next;
      });
    });
  }, [activeTab, visitedTabs]);

  const switchSubTab = useCallback(
    (tab: PactReferenceTab) => {
      onChangeTab(tab);
    },
    [onChangeTab],
  );

  // Operator tab state (only large cards & list table; small card removed)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 900,
  );
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // 视口由宽屏动态缩窄跨入 <= 640px 时自动折叠左侧盟约筛选栏
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 640px)');
    const handleNarrowChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setSidebarOpen(false);
      }
    };
    if (mq.matches) {
      setSidebarOpen(false);
    }
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleNarrowChange);
      return () => mq.removeEventListener('change', handleNarrowChange);
    }
    mq.addListener(handleNarrowChange);
    return () => mq.removeListener(handleNarrowChange);
  }, []);
  const [selectedBonds, setSelectedBonds] = useState<string[]>([]);
  const [bondMatchMode, setBondMatchMode] = useState<BondMatchMode>('single');
  const [poolFilter, setPoolFilter] = useState<OperatorPoolScope>('all');
  const [excludeBannedOps, setExcludeBannedOps] = useState(false);
  const [triggerFilter, setTriggerFilter] = useState<string>('全部');
  const [tierFilter, setTierFilter] = useState<number | 'all'>('all');
  const [viewMode, setViewMode] = useState<'large' | 'list'>('large');
  const [sortBy, setSortBy] = useState<'tier' | 'name'>('tier');
  const [globalElite, setGlobalElite] = useState(false);
  const [cardEliteMap, setCardEliteMap] = useState<Record<string, boolean>>({});
  const [detailOperator, setDetailOperator] = useState<PactOperator | null>(null);
  const [abilities, setAbilities] = useState<OperatorAbilityMap | null>(() => cachedOperatorAbilities);

  useEffect(() => {
    if (abilities) return;
    if (!detailOperator && !(visible && activeTab === 'operators')) return;
    let alive = true;
    void import('./referenceData')
      .then((mod) => {
        cachedOperatorAbilities = mod.operatorAbilities;
        if (alive) setAbilities(mod.operatorAbilities);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [abilities, activeTab, detailOperator, visible]);

  // Covenants tab state + Covenant Operators popup modal
  const [covScope, setCovScope] = useState<'all' | 'core' | 'sub'>('all');
  const [covenantModal, setCovenantModal] = useState<PactCovenant | null>(null);

  // Weapons tab state
  const [weaponScope, setWeaponScope] = useState<'all' | 'transfer' | 'recipe' | 'upgradable'>('all');
  const [weaponTier, setWeaponTier] = useState<number | 'all'>('all');
  const [weaponBond, setWeaponBond] = useState<string>('全部');
  const [excludeBannedWeapons, setExcludeBannedWeapons] = useState(false);
  const [weaponEliteMap, setWeaponEliteMap] = useState<Record<string, boolean>>({});

  // Strategies tab state
  const [stratScope, setStratScope] = useState<'all' | 'passive' | 'active' | 'bond'>('all');
  const [stratBond, setStratBond] = useState<string>('全部');

  // Visual Covenant Filter Side Drawer (for Weapons & Strategies)
  const [bondDrawerTarget, setBondDrawerTarget] = useState<null | 'weapons' | 'strategies'>(null);

  // Bosses tab state (with Normal / Hidden visibility filter + Side Detail Drawer)
  const [bossDiff, setBossDiff] = useState<keyof PactBoss['hpByMode']>('abyss');
  const [bossVisibility, setBossVisibility] = useState<'all' | 'normal' | 'hidden'>('all');
  const [detailBoss, setDetailBoss] = useState<PactBoss | null>(null);

  // Enemies tab state
  const [enemyScope, setEnemyScope] = useState<string>('all');
  const [enemySort, setEnemySort] = useState<'hp' | 'atk' | 'def' | 'res'>('hp');
  const [enemyLimit, setEnemyLimit] = useState(60);

  // 2D 站位顶部地图条横向滚动状态与箭头控制
  const tacticalShellRef = useRef<HTMLDivElement>(null);
  const [mapStripScroll, setMapStripScroll] = useState<{ canLeft: boolean; canRight: boolean }>({
    canLeft: false,
    canRight: false,
  });

  useEffect(() => {
    if (!visible || activeTab !== 'tactical') return;
    const shell = tacticalShellRef.current;
    if (!shell) return;
    const nav = shell.querySelector<HTMLElement>('.d-map-list');
    if (!nav) return;

    const updateScrollHints = () => {
      const canLeft = nav.scrollLeft > 4;
      const canRight = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 4;
      setMapStripScroll((prev) => (prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight }));
    };

    const handleWheel = (e: WheelEvent) => {
      if (nav.scrollWidth <= nav.clientWidth + 4) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
        e.preventDefault();
        nav.scrollLeft += e.deltaY;
        updateScrollHints();
      }
    };

    let resizeRafId = 0;
    const scheduleScrollHints = () => {
      if (resizeRafId) return;
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = 0;
        updateScrollHints();
      });
    };

    const rafId = window.requestAnimationFrame(updateScrollHints);
    nav.addEventListener('scroll', scheduleScrollHints, { passive: true });
    nav.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', scheduleScrollHints);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleScrollHints) : null;
    observer?.observe(nav);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (resizeRafId) window.cancelAnimationFrame(resizeRafId);
      nav.removeEventListener('scroll', scheduleScrollHints);
      nav.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', scheduleScrollHints);
      observer?.disconnect();
    };
  }, [activeTab, visible]);

  const scrollTacticalMapStrip = useCallback((dir: -1 | 1) => {
    const nav = tacticalShellRef.current?.querySelector<HTMLElement>('.d-map-list');
    if (!nav) return;
    const step = Math.max(240, Math.round(nav.clientWidth * 0.55));
    nav.scrollBy({ left: dir * step, behavior: 'smooth' });
  }, []);

  // 切换图鉴子页签或整页隐藏时自动收起已打开的抽屉/居中弹窗，杜绝跨页遮挡残留
  useEffect(() => {
    setDetailOperator(null);
    setDetailBoss(null);
    setBondDrawerTarget(null);
    setCovenantModal(null);
  }, [activeTab]);

  useEffect(() => {
    if (visible) return;
    setDetailOperator(null);
    setDetailBoss(null);
    setBondDrawerTarget(null);
    setCovenantModal(null);
  }, [visible]);

  // Unified Escape stack for Encyclopedia overlays (so higher-priority Lightbox / Auth modals dismiss first)
  const hasEncyclopediaOverlay = Boolean(detailOperator || detailBoss || bondDrawerTarget || covenantModal);
  const dismissTopEncyclopediaOverlay = useCallback(() => {
    if (detailOperator) {
      setDetailOperator(null);
      return;
    }
    if (detailBoss) {
      setDetailBoss(null);
      return;
    }
    if (bondDrawerTarget) {
      setBondDrawerTarget(null);
      return;
    }
    if (covenantModal) {
      setCovenantModal(null);
    }
  }, [bondDrawerTarget, covenantModal, detailBoss, detailOperator]);
  useEscapeLayer(Boolean(visible && hasEncyclopediaOverlay), ESCAPE_PRIORITY.MODAL, dismissTopEncyclopediaOverlay);

  // `/` shortcut focuses search bar, Esc clears focused search bar when no overlay is open
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hasEncyclopediaOverlay) {
        if (document.activeElement === searchInputRef.current) {
          setQuery('');
          searchInputRef.current?.blur();
        }
        return;
      }
      if (
        e.key === '/' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasEncyclopediaOverlay, visible]);

  const bannedSet = useMemo(() => new Set(bannedCovenants), [bannedCovenants]);
  const selectedBondSet = useMemo(() => new Set(selectedBonds), [selectedBonds]);

  const handleChangePool = useCallback((nextPool: OperatorPoolScope) => {
    startTransition(() => {
      setPoolFilter(nextPool);
      if (nextPool === 'assist') {
        setTriggerFilter((prev) => (prev !== '全部' ? '全部' : prev));
        setTierFilter((prev) => (prev !== 'all' && prev !== 5 && prev !== 6 ? 'all' : prev));
      }
    });
  }, []);

  const handleChangeBondMatchMode = useCallback((nextMode: BondMatchMode) => {
    setBondMatchMode(nextMode);
    setSelectedBonds((prev) => coerceBondsForMatchMode(prev, nextMode));
  }, []);

  const filteredOperators = useMemo(() => {
    const base = filterPactOperators(PACT_ALL_OPERATORS, {
      selectedBonds,
      matchMode: bondMatchMode,
      pool: poolFilter,
      query: deferredQuery,
      triggerKind: triggerFilter,
      tier: tierFilter,
      excludeBanned: excludeBannedOps,
      bannedCovenants,
      onlyCompNames: null,
      sortBy,
    });
    const matchedCovs = matchCovenantsByQuery(deferredQuery);
    if (matchedCovs.length === 0) return base;
    const baseIds = new Set(base.map((op) => op.id));
    const covMatchedSet = new Set(matchedCovs);
    const allMatchingOtherFilters = filterPactOperators(PACT_ALL_OPERATORS, {
      selectedBonds,
      matchMode: bondMatchMode,
      pool: poolFilter,
      query: '',
      triggerKind: triggerFilter,
      tier: tierFilter,
      excludeBanned: excludeBannedOps,
      bannedCovenants,
      onlyCompNames: null,
      sortBy,
    });
    return allMatchingOtherFilters.filter(
      (op) => baseIds.has(op.id) || op.bonds.some((b) => covMatchedSet.has(b)),
    );
  }, [
    selectedBonds,
    bondMatchMode,
    poolFilter,
    deferredQuery,
    triggerFilter,
    tierFilter,
    excludeBannedOps,
    bannedCovenants,
    sortBy,
  ]);

  // Progressive rendering capped at initial batch; preserve loaded opLimit across parent hidden keep-alive
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 768,
  );
  const initialOpBatch = isMobileViewport ? 28 : 48;
  const [opLimit, setOpLimit] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 28 : 48,
  );
  const opLoadMoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const opFilterSig = `${selectedBonds.join(',')}|${bondMatchMode}|${poolFilter}|${deferredQuery}|${triggerFilter}|${tierFilter}|${excludeBannedOps ? 1 : 0}|${sortBy}`;
  const prevOpFilterSigRef = useRef(opFilterSig);
  useEffect(() => {
    if (prevOpFilterSigRef.current === opFilterSig) return;
    prevOpFilterSigRef.current = opFilterSig;
    setOpLimit(initialOpBatch);
  }, [initialOpBatch, opFilterSig]);

  const visibleOperators = useMemo(
    () => (opLimit < filteredOperators.length ? filteredOperators.slice(0, opLimit) : filteredOperators),
    [filteredOperators, opLimit],
  );
  const hasMoreOps = visibleOperators.length < filteredOperators.length;

  useEffect(() => {
    if (!visible || activeTab !== 'operators' || !hasMoreOps || typeof IntersectionObserver === 'undefined') return;
    const el = opLoadMoreRef.current;
    if (!el) return;
    const step = isMobileViewport ? 28 : 48;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setOpLimit((n) => Math.min(filteredOperators.length, n + step));
        }
      },
      { rootMargin: '260px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [activeTab, filteredOperators.length, hasMoreOps, isMobileViewport, visible, visibleOperators.length]);

  useEffect(() => {
    const idleCap = isMobileViewport ? 56 : 96;
    if (!visible || activeTab !== 'operators' || !hasMoreOps || opLimit >= idleCap || typeof window === 'undefined') return;
    const batch = isMobileViewport ? 28 : 48;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const bump = () => {
      startTransition(() => {
        setOpLimit((n) => (n < Math.min(idleCap, filteredOperators.length) ? Math.min(idleCap, filteredOperators.length, n + batch) : n));
      });
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(bump, { timeout: 900 });
      return () => win.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(bump, 220);
    return () => window.clearTimeout(timer);
  }, [activeTab, filteredOperators.length, hasMoreOps, isMobileViewport, opLimit, visible]);

  const groupedOperatorsByTier = useMemo(() => {
    if (sortBy !== 'tier') return null;
    const groups: {
      key: string;
      tier: number;
      title: string;
      sub: string;
      color: string;
      isAssistGroup?: boolean;
      items: PactOperator[];
    }[] = [];
    for (let t = 1; t <= 6; t++) {
      const items = visibleOperators.filter((o) => !o.isAssist && o.tier === t);
      if (items.length > 0) {
        const totalCount = filteredOperators.filter((o) => !o.isAssist && o.tier === t).length;
        groups.push({
          key: `tier-${t}`,
          tier: t,
          title: `${ROMAN_TIER[t]} 阶`,
          sub: items.length < totalCount ? `已显示 ${items.length} / ${totalCount} 名` : `${totalCount} 名`,
          color: TIER_COLORS[t] || '#ffe600',
          items,
        });
      }
    }
    const assistItems = visibleOperators.filter((o) => o.isAssist);
    if (assistItems.length > 0) {
      const totalCount = filteredOperators.filter((o) => o.isAssist).length;
      groups.push({
        key: 'assist',
        tier: 7,
        title: '自选外援 · V / VI 阶编队可用',
        sub:
          assistItems.length < totalCount
            ? `已显示 ${assistItems.length} / ${totalCount} 名 · 按自身势力计入盟约`
            : `${totalCount} 名 · 按自身势力计入盟约人数`,
        color: '#22d3ee',
        isAssistGroup: true,
        items: assistItems,
      });
    }
    return groups;
  }, [visibleOperators, filteredOperators, sortBy]);

  const filteredCovenants = useMemo(() => {
    const q = deferredQuery.trim();
    return PACT_COVENANTS.filter((c) => {
      if (covScope !== 'all' && c.kind !== covScope) return false;
      if (q && !matchesCovenantQuery(c.name, q, `${c.formula} ${c.officialDesc}`)) return false;
      return true;
    });
  }, [covScope, deferredQuery]);

  const filteredCoreCovenants = useMemo(
    () => filteredCovenants.filter((c) => c.kind === 'core'),
    [filteredCovenants],
  );
  const filteredSubCovenants = useMemo(
    () => filteredCovenants.filter((c) => c.kind === 'sub'),
    [filteredCovenants],
  );

  const filteredWeapons = useMemo(() => {
    const base = filterPactWeapons(PACT_WEAPONS, {
      query: deferredQuery,
      scope: weaponScope,
      tier: weaponTier,
      bond: weaponBond,
      recipeNames: RECIPE_NAME_SET,
      excludeBanned: excludeBannedWeapons,
      bannedCovenants,
    });
    const matchedCovs = matchCovenantsByQuery(deferredQuery);
    if (matchedCovs.length === 0) return base;
    const baseIds = new Set(base.map((w) => w.id));
    const covSet = new Set(matchedCovs);
    const allInScope = filterPactWeapons(PACT_WEAPONS, {
      query: '',
      scope: weaponScope,
      tier: weaponTier,
      bond: weaponBond,
      recipeNames: RECIPE_NAME_SET,
      excludeBanned: excludeBannedWeapons,
      bannedCovenants,
    });
    return allInScope.filter((w) => baseIds.has(w.id) || (w.giveBond && covSet.has(w.giveBond)));
  }, [deferredQuery, weaponScope, weaponTier, weaponBond, excludeBannedWeapons, bannedCovenants]);

  const groupedWeaponsByTier = useMemo(() => {
    const groups: { tier: number; items: typeof filteredWeapons }[] = [];
    for (let t = 1; t <= 6; t++) {
      const items = filteredWeapons.filter((w) => w.tier === t);
      if (items.length > 0) groups.push({ tier: t, items });
    }
    return groups;
  }, [filteredWeapons]);

  const filteredStrategies = useMemo(() => {
    const base = filterPactStrategies(PACT_STRATEGIES, {
      query: deferredQuery,
      scope: stratScope === 'bond' ? 'bond' : 'all',
      bond: stratBond,
    });
    const allowedIds = new Set(base.map((s) => s.id));
    const matchedCovs = matchCovenantsByQuery(deferredQuery);
    if (matchedCovs.length > 0) {
      const covSet = new Set(matchedCovs);
      const allInScope = filterPactStrategies(PACT_STRATEGIES, {
        query: '',
        scope: stratScope === 'bond' ? 'bond' : 'all',
        bond: stratBond,
      });
      for (const s of allInScope) {
        if (s.relateBonds.some((b) => covSet.has(b))) allowedIds.add(s.id);
      }
    }
    return PARSED_STRATEGIES.filter((s) => {
      if (!allowedIds.has(s.id)) return false;
      if (stratScope === 'passive' && s.parsed.actionKind !== 'passive') return false;
      if (stratScope === 'active' && s.parsed.actionKind !== 'active') return false;
      return true;
    });
  }, [deferredQuery, stratScope, stratBond]);

  const filteredBosses = useMemo(
    () => filterPactBosses(PACT_BOSSES, { query: deferredQuery, visibility: bossVisibility }),
    [deferredQuery, bossVisibility],
  );

  const filteredEnemies = useMemo(
    () =>
      mergeDuplicatePactEnemies(
        filterPactEnemies(PACT_ENEMIES, { query: deferredQuery, scope: enemyScope, sortBy: enemySort }),
      ),
    [deferredQuery, enemyScope, enemySort],
  );

  const visibleCoreCovenants = useMemo(
    () =>
      CORE_COVENANTS.filter((c) => {
        const g = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
        const cnt = poolFilter === 'shop' ? g.shop.length : poolFilter === 'assist' ? g.assist.length : g.all.length;
        return cnt > 0 || selectedBondSet.has(c.name);
      }),
    [poolFilter, selectedBondSet],
  );

  const visibleSubCovenants = useMemo(
    () =>
      SUB_COVENANTS.filter((c) => {
        const g = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
        const cnt = poolFilter === 'shop' ? g.shop.length : poolFilter === 'assist' ? g.assist.length : g.all.length;
        return cnt > 0 || selectedBondSet.has(c.name);
      }),
    [poolFilter, selectedBondSet],
  );

  const trimmedQuery = deferredQuery.trim();
  const searchMatchCounts = useMemo(
    () => [
      { id: 'operators' as const, label: '干员', count: filteredOperators.length },
      { id: 'covenants' as const, label: '盟约', count: filteredCovenants.length },
      { id: 'weapons' as const, label: '武器', count: filteredWeapons.length },
      { id: 'strategies' as const, label: '策略', count: filteredStrategies.length },
      { id: 'bosses' as const, label: 'Boss', count: filteredBosses.length },
      { id: 'enemies' as const, label: '敌人', count: filteredEnemies.length },
    ],
    [
      filteredOperators.length,
      filteredCovenants.length,
      filteredWeapons.length,
      filteredStrategies.length,
      filteredBosses.length,
      filteredEnemies.length,
    ],
  );

  const renderEmptyCategoryState = (tabId: PactReferenceTab, categoryLabel: string, fallbackText: string) => {
    if (!trimmedQuery) {
      return <div className="pe-empty">{fallbackText}</div>;
    }
    const otherMatches = searchMatchCounts.filter((item) => item.id !== tabId && item.count > 0);
    return (
      <div className="pe-empty-search-box" role="status">
        <div className="pe-empty-search-head">
          <Search size={14} className="pe-empty-search-ico" aria-hidden="true" />
          <span>
            当前筛选「<strong className="pe-empty-search-kw">{trimmedQuery}</strong>」在此分类（{categoryLabel}）无结果
          </span>
        </div>
        <div className="pe-empty-search-actions">
          <button
            type="button"
            className="pe-action-btn is-active"
            onClick={() => setQuery('')}
          >
            <X size={12} />
            <span>清空搜索查看全部</span>
          </button>
          {otherMatches.map((m) => (
            <button
              key={m.id}
              type="button"
              className="pe-action-btn"
              onClick={() => switchSubTab(m.id)}
            >
              <span>查看{m.label} ({m.count})</span>
              <ChevronRight size={12} />
            </button>
          ))}
        </div>
      </div>
    );
  };

  const toggleBond = useCallback(
    (bondName: string) => {
      setSelectedBonds((prev) => toggleBondSelection(prev, bondName, bondMatchMode));
    },
    [bondMatchMode],
  );

  const jumpToBondOperators = useCallback(
    (bondName: string) => {
      setCovenantModal(null);
      onChangeTab('operators');
      startTransition(() => {
        setSelectedBonds([bondName]);
        setBondMatchMode('single');
        setPoolFilter('all');
        setTierFilter('all');
        setTriggerFilter('全部');
        setQuery('');
      });
    },
    [onChangeTab],
  );

  const openCovenantOpsModal = useCallback((cov: PactCovenant) => {
    setCovenantModal(cov);
  }, []);

  const openCovenantOpsByName = useCallback(
    (bondName: string) => {
      const cov = COVENANT_BY_NAME.get(bondName);
      if (cov) setCovenantModal(cov);
      else jumpToBondOperators(bondName);
    },
    [jumpToBondOperators],
  );

  const setOpElite = useCallback((id: string, elite: boolean) => {
    setCardEliteMap((prev) => ({ ...prev, [id]: elite }));
  }, []);

  const setAllElite = useCallback((elite: boolean) => {
    startTransition(() => {
      setGlobalElite(elite);
      setCardEliteMap({});
    });
  }, []);

  const setWeaponElite = useCallback((id: string, elite: boolean) => {
    setWeaponEliteMap((p) => ({ ...p, [id]: elite }));
  }, []);

  const isOpElite = (id: string) =>
    Object.prototype.hasOwnProperty.call(cardEliteMap, id) ? cardEliteMap[id] : globalElite;

  const covenantModalGroup = useMemo(
    () =>
      covenantModal
        ? (ALL_OPS_BY_COVENANT.get(covenantModal.name) ?? { shop: [], assist: [], all: [] })
        : { shop: [], assist: [], all: [] },
    [covenantModal],
  );

  const covenantModalShopByTier = useMemo(() => {
    const groups: { tier: number; items: PactOperator[] }[] = [];
    for (let t = 1; t <= 6; t++) {
      const items = covenantModalGroup.shop.filter((op) => op.tier === t);
      if (items.length > 0) groups.push({ tier: t, items });
    }
    return groups;
  }, [covenantModalGroup.shop]);

  const detailAbility = detailOperator && abilities
    ? abilities[detailOperator.name] ||
      abilities[detailOperator.name.replace(/[“”"']/g, '')]
    : null;

  const detailBossEnc = detailBoss && getBossEncounter(detailBoss);

  const activeDrawerBond = bondDrawerTarget === 'weapons' ? weaponBond : stratBond;
  const activeDrawerCounts = bondDrawerTarget === 'weapons' ? WEAPON_COUNT_BY_BOND : STRAT_COUNT_BY_BOND;
  const handleSelectDrawerBond = (bondName: string) => {
    if (bondDrawerTarget === 'weapons') setWeaponBond(bondName);
    else if (bondDrawerTarget === 'strategies') setStratBond(bondName);
    setBondDrawerTarget(null);
  };

  return (
    <div className="pe-shell">
      {/* 顶栏导航 */}
      <div className="pe-header">
        <div className="pe-nav-groups">
          <div className="pe-tabs" role="tablist" aria-label="战术资料主图鉴">
            {PRIMARY_TABS.map(({ id, label, count, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                className="pe-tab"
                aria-selected={activeTab === id}
                onClick={() => switchSubTab(id)}
              >
                <Icon size={13} />
                <span>{label}</span>
                <span className="pe-tab-count">{count}</span>
              </button>
            ))}
          </div>

          <span className="pe-divider" aria-hidden="true" />

          <div className="pe-tabs" role="tablist" aria-label="辅助战术工具">
            {TOOL_TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                className="pe-tab is-tool"
                aria-selected={activeTab === id}
                onClick={() => switchSubTab(id)}
              >
                <Icon size={13} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="pe-header-right">
          {activeTab !== 'tactical' && (
            <div className="pe-search-wrap">
              <Search size={13} className="pe-search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                className="pe-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  activeTab === 'operators'
                    ? '搜干员 / 拼音 / 黑话 / 盟约'
                    : activeTab === 'covenants'
                      ? '搜盟约 / 拼音首字母(kxm)…'
                      : activeTab === 'weapons'
                        ? '搜武器 / 转职 / 效果…'
                        : activeTab === 'strategies'
                          ? '搜策略家 / 盟约 / 效果…'
                          : activeTab === 'bosses'
                            ? '搜首领 / 技能机制 / 损伤 / 可沉默…'
                            : activeTab === 'enemies'
                              ? '搜敌怪名称…'
                              : '搜资料…'
                }
                aria-label="全局检索战术资料"
              />
              {query ? (
                <button
                  type="button"
                  className="pe-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索"
                >
                  <X size={11} />
                </button>
              ) : (
                <kbd className="pe-search-kbd">/</kbd>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 1. 干员查询（首页，首次访问挂载后保活） */}
      {visitedTabs.has('operators') && (
        <KeepAlivePanel active={activeTab === 'operators'}>
          <div className="pe-workspace">
            {sidebarOpen && (
              <aside className="pe-sidebar" aria-label="盟约与条件筛选">
                <div className="pe-side-head">
                  <span className="pe-side-title">盟约筛选</span>
                  <div className="pe-mode-switch" role="group" aria-label="盟约匹配模式">
                    <button
                      type="button"
                      className={`pe-mode-btn ${bondMatchMode === 'single' ? 'is-active' : ''}`}
                      onClick={() => handleChangeBondMatchMode('single')}
                      title="单选盟约（点新盟约自动替换已选）"
                    >
                      单选
                    </button>
                    <button
                      type="button"
                      className={`pe-mode-btn ${bondMatchMode === 'and' ? 'is-active' : ''}`}
                      onClick={() => handleChangeBondMatchMode('and')}
                      title="同时具备所选全部盟约（查交集）"
                    >
                      同时具备
                    </button>
                    <button
                      type="button"
                      className={`pe-mode-btn ${bondMatchMode === 'or' ? 'is-active' : ''}`}
                      onClick={() => handleChangeBondMatchMode('or')}
                      title="具备所选任意盟约（查并集）"
                    >
                      任一
                    </button>
                  </div>
                </div>

                {selectedBonds.length > 0 && (
                  <button
                    type="button"
                    className="pe-side-clear"
                    onClick={() => setSelectedBonds([])}
                  >
                    清空已选盟约 ({selectedBonds.length})
                  </button>
                )}

                <div>
                  <div className="pe-side-section-label">
                    <span>核心盟约 · 3 人激活</span>
                    <span>{visibleCoreCovenants.length}</span>
                  </div>
                  <div className="pe-bond-grid">
                    {visibleCoreCovenants.map((c) => {
                      const selected = selectedBonds.includes(c.name);
                      const banned = bannedSet.has(c.name);
                      const g = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
                      const cnt =
                        poolFilter === 'shop'
                          ? g.shop.length
                          : poolFilter === 'assist'
                            ? g.assist.length
                            : g.all.length;
                      const countHint = `棋池 ${g.shop.length} + 外援 ${g.assist.length}`;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={`pe-bond-btn ${selected ? 'is-selected' : ''} ${banned ? 'is-banned' : ''}`}
                          onClick={() => toggleBond(c.name)}
                          title={banned ? `${c.name}（本局已 Ban · ${countHint}）` : `${c.name}（${countHint}）`}
                        >
                          <span className="pe-bond-left">
                            <CovenantEmblemSvg name={c.name} size={14} />
                            <span className="pe-bond-name">{c.name}</span>
                          </span>
                          <span className="pe-bond-cnt">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {visibleSubCovenants.length > 0 && (
                <div>
                  <div className="pe-side-section-label">
                    <span>附加盟约</span>
                    <span>{visibleSubCovenants.length}</span>
                  </div>
                  <div className="pe-bond-grid">
                    {visibleSubCovenants.map((c) => {
                      const selected = selectedBonds.includes(c.name);
                      const banned = bannedSet.has(c.name);
                      const g = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
                      const cnt =
                        poolFilter === 'shop'
                          ? g.shop.length
                          : poolFilter === 'assist'
                            ? g.assist.length
                            : g.all.length;
                      const countHint = `棋池 ${g.shop.length} + 外援 ${g.assist.length}`;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          className={`pe-bond-btn ${selected ? 'is-selected' : ''} ${banned ? 'is-banned' : ''}`}
                          onClick={() => toggleBond(c.name)}
                          title={banned ? `${c.name}（本局已 Ban · ${countHint}）` : `${c.name}（${countHint}）`}
                        >
                          <span className="pe-bond-left">
                            <CovenantEmblemSvg name={c.name} size={14} />
                            <span className="pe-bond-name">{c.name}</span>
                          </span>
                          <span className="pe-bond-cnt">{cnt}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                )}

                {bannedCovenants.length > 0 && (
                  <div className="pe-side-toggle-row">
                    <button
                      type="button"
                      className={`pe-check-pill is-danger ${excludeBannedOps ? 'is-active' : ''}`}
                      onClick={() => setExcludeBannedOps((v) => !v)}
                    >
                      <span>排除本局被 Ban 盟约</span>
                      <span className="pe-num">{bannedCovenants.length}</span>
                    </button>
                  </div>
                )}
              </aside>
            )}

            <main className="pe-main">
              {(() => {
                const activeMobileFilterCount =
                  (poolFilter !== 'all' ? 1 : 0)
                  + (triggerFilter !== '全部' ? 1 : 0)
                  + (tierFilter !== 'all' ? 1 : 0)
                  + (excludeBannedOps ? 1 : 0)
                  + (viewMode !== 'large' ? 1 : 0)
                  + (sortBy !== 'tier' ? 1 : 0)
                  + (globalElite ? 1 : 0);
                return (
              <div className={`pe-toolbar pe-ops-toolbar${mobileFiltersOpen ? ' is-mobile-expanded' : ''}`}>
                <div className="pe-toolbar-primary">
                  <button
                    type="button"
                    className="pe-action-btn"
                    onClick={() => setSidebarOpen((v) => !v)}
                    title={sidebarOpen ? '收起左侧盟约筛选' : '展开左侧盟约筛选'}
                  >
                    {sidebarOpen ? <PanelLeftClose size={13} /> : <PanelLeftOpen size={13} />}
                    <span>{sidebarOpen ? '收起筛选' : '盟约筛选'}</span>
                    {selectedBonds.length > 0 && <span className="pe-filter-badge">{selectedBonds.length}</span>}
                  </button>

                  <span className="pe-stat-headline">
                    <strong className="pe-stat-num">{filteredOperators.length}</strong>
                    <span>名干员</span>
                  </span>

                  <button
                    type="button"
                    className={`pe-action-btn pe-mobile-filter-toggle${mobileFiltersOpen || activeMobileFilterCount > 0 ? ' is-active' : ''}`}
                    aria-expanded={mobileFiltersOpen}
                    onClick={() => setMobileFiltersOpen((v) => !v)}
                  >
                    <Filter size={12} />
                    <span>筛选条件</span>
                    {activeMobileFilterCount > 0 && <span className="pe-filter-badge">{activeMobileFilterCount}</span>}
                    <ChevronDown size={13} className={mobileFiltersOpen ? 'pe-caret is-open' : 'pe-caret'} />
                  </button>
                </div>

                <div className="pe-toolbar-secondary">
                <div className="pe-toolbar-left">
                  <div className="pe-pill-group" role="group" aria-label="按干员来源筛选">
                    <button
                      type="button"
                      className={`pe-pill-btn ${poolFilter === 'all' ? 'is-active' : ''}`}
                      onClick={() => handleChangePool('all')}
                    >
                      全部 ({PACT_ALL_OPERATORS.length})
                    </button>
                    <button
                      type="button"
                      className={`pe-pill-btn is-cyan ${poolFilter === 'shop' ? 'is-active' : ''}`}
                      onClick={() => handleChangePool('shop')}
                    >
                      常规棋池 ({PACT_OPERATORS.length})
                    </button>
                    <button
                      type="button"
                      className={`pe-pill-btn is-assist ${poolFilter === 'assist' ? 'is-active' : ''}`}
                      onClick={() => handleChangePool('assist')}
                    >
                      自选外援 ({PACT_ASSIST_OPERATORS.length})
                    </button>
                  </div>

                  {poolFilter === 'assist' ? (
                    <span className="pe-assist-scope-note">
                      V/VI 阶编队位 · 按自身势力计入盟约
                    </span>
                  ) : (
                    <div className="pe-pill-group" role="group" aria-label="按机制筛选">
                      {['全部', '持续叠加', '单次叠加', '作战能力', '整备能力'].map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          className={`pe-pill-btn is-cyan ${triggerFilter === kind ? 'is-active' : ''}`}
                          onClick={() => startTransition(() => setTriggerFilter(kind))}
                        >
                          {kind}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="pe-pill-group" role="group" aria-label="按阶数筛选">
                    <button
                      type="button"
                      className={`pe-pill-btn ${tierFilter === 'all' ? 'is-active' : ''}`}
                      onClick={() => startTransition(() => setTierFilter('all'))}
                    >
                      全阶
                    </button>
                    {(poolFilter === 'assist' ? [5, 6] : [1, 2, 3, 4, 5, 6]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`pe-pill-btn ${tierFilter === t ? 'is-active' : ''}`}
                        onClick={() => startTransition(() => setTierFilter(t))}
                      >
                        {ROMAN_TIER[t]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pe-toolbar-right">
                  {bannedCovenants.length > 0 && (
                    <button
                      type="button"
                      className={`pe-action-btn pe-mobile-ban-toggle${excludeBannedOps ? ' is-active' : ''}`}
                      onClick={() => setExcludeBannedOps((v) => !v)}
                    >
                      <span>排除已禁 ({bannedCovenants.length})</span>
                    </button>
                  )}
                  {viewMode === 'large' && poolFilter !== 'assist' && (
                    <div className="pe-pill-group" role="group" aria-label="全部切换普通或精锐">
                      <button
                        type="button"
                        className={`pe-pill-btn ${!globalElite ? 'is-active' : ''}`}
                        onClick={() => setAllElite(false)}
                      >
                        全普通
                      </button>
                      <button
                        type="button"
                        className={`pe-pill-btn ${globalElite ? 'is-active' : ''}`}
                        onClick={() => setAllElite(true)}
                      >
                        全精锐
                      </button>
                    </div>
                  )}

                  <div className="pe-pill-group" role="group" aria-label="视图模式">
                    <button
                      type="button"
                      className={`pe-pill-btn is-cyan ${viewMode === 'large' ? 'is-active' : ''}`}
                      onClick={() => startTransition(() => setViewMode('large'))}
                      title="卡片视图"
                    >
                      大卡
                    </button>
                    <button
                      type="button"
                      className={`pe-pill-btn is-cyan ${viewMode === 'list' ? 'is-active' : ''}`}
                      onClick={() => startTransition(() => setViewMode('list'))}
                      title="普通/精锐对比列表"
                    >
                      <List size={12} style={{ display: 'inline', verticalAlign: '-2px' }} /> 列表
                    </button>
                  </div>

                  <div className="pe-pill-group" role="group" aria-label="干员排序">
                    <button
                      type="button"
                      className={`pe-pill-btn ${sortBy === 'tier' ? 'is-active' : ''}`}
                      onClick={() => startTransition(() => setSortBy('tier'))}
                    >
                      按阶分组
                    </button>
                    <button
                      type="button"
                      className={`pe-pill-btn ${sortBy === 'name' ? 'is-active' : ''}`}
                      onClick={() => startTransition(() => setSortBy('name'))}
                    >
                      名称
                    </button>
                  </div>
                </div>
                </div>
              </div>
                );
              })()}

              {filteredOperators.length === 0 ? (
                renderEmptyCategoryState(
                  'operators',
                  '干员',
                  '未找到符合条件的干员。可尝试切换「任一」匹配、放宽筛选条件或清空搜索关键词。',
                )
              ) : viewMode === 'list' ? (
                <div className="pe-table-wrap">
                  <table className="pe-table is-ops">
                    <colgroup>
                      <col style={{ width: '19%' }} />
                      <col style={{ width: '19%' }} />
                      <col style={{ width: '31%' }} />
                      <col style={{ width: '31%' }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>干员 / 等阶</th>
                        <th>盟约 & 机制</th>
                        <th>普通效果</th>
                        <th>精锐效果（黄标为质变）</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleOperators.map((op) => {
                        const isAssist = Boolean(op.isAssist);
                        return (
                        <tr key={op.id} data-assist={isAssist ? 'true' : undefined}>
                          <td>
                            <button
                              type="button"
                              className="pe-op-name"
                              style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 12.5, whiteSpace: 'normal' }}
                              onClick={() => setDetailOperator(op)}
                            >
                              <span
                                className={`pe-num ${isAssist ? 'is-assist-tier-chip' : ''}`}
                                style={{
                                  minWidth: 18,
                                  textAlign: 'center',
                                  padding: '1px 4px',
                                  fontSize: 10,
                                  fontWeight: 800,
                                  color: '#0b0c0e',
                                  background: isAssist ? 'linear-gradient(135deg, #fbbf24, #22d3ee)' : TIER_COLORS[op.tier],
                                  borderRadius: 2,
                                }}
                              >
                                {isAssist ? 'V/VI' : ROMAN_TIER[op.tier]}
                              </span>
                              <OpMiniPortrait name={op.name} size={26} />
                              <span>{op.name}</span>
                              {isAssist && <span className="pe-assist-badge">外援</span>}
                            </button>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <div className="pe-op-bonds">
                                {op.bonds.map((b) => (
                                  <button
                                    key={b}
                                    type="button"
                                    className={`pe-op-bond-chip ${selectedBondSet.has(b) ? 'is-selected' : ''} ${bannedSet.has(b) ? 'is-banned' : ''}`}
                                    onClick={() => toggleBond(b)}
                                  >
                                    <CovenantEmblemSvg name={b} size={12} />
                                    <span>{b}</span>
                                  </button>
                                ))}
                              </div>
                              <span
                                className={`pe-trigger-pill ${triggerToneClass(op.triggerKind)}`}
                                style={{ width: 'fit-content', fontSize: 10.5 }}
                              >
                                {op.triggerLabel}
                              </span>
                            </div>
                          </td>
                          <td>
                            <RichEffectText text={op.normalDesc} />
                          </td>
                          <td style={{ background: isAssist ? 'rgba(34, 211, 238, 0.03)' : 'rgba(255, 230, 0, 0.03)' }}>
                            <RichEffectText text={op.eliteDesc} baselineText={isAssist ? undefined : op.normalDesc} />
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : groupedOperatorsByTier ? (
                groupedOperatorsByTier.map((group) => (
                  <section key={group.key} className="pe-tier-section">
                    <header
                      className={`pe-tier-head ${group.isAssistGroup ? 'is-assist' : ''}`}
                      style={{ '--tier-color': group.color } as React.CSSProperties}
                    >
                      <span className="pe-tier-title">{group.title}</span>
                      <span className="pe-tier-sub">{group.sub}</span>
                    </header>
                    <div className="pe-op-grid-large">
                      {group.items.map((op) => (
                        <OperatorLargeCard
                          key={op.id}
                          op={op}
                          elite={isOpElite(op.id)}
                          hasRefDetail={Boolean(abilities && (abilities[op.name] || abilities[op.name.replace(/[“”"']/g, '')]))}
                          bannedSet={bannedSet}
                          selectedBondSet={selectedBondSet}
                          onSetElite={setOpElite}
                          onToggleBond={toggleBond}
                          onOpenDetail={setDetailOperator}
                        />
                      ))}
                    </div>
                  </section>
                ))
              ) : (
                <div className="pe-op-grid-large">
                  {visibleOperators.map((op) => (
                    <OperatorLargeCard
                      key={op.id}
                      op={op}
                      elite={isOpElite(op.id)}
                      hasRefDetail={Boolean(abilities && (abilities[op.name] || abilities[op.name.replace(/[“”"']/g, '')]))}
                      bannedSet={bannedSet}
                      selectedBondSet={selectedBondSet}
                      onSetElite={setOpElite}
                      onToggleBond={toggleBond}
                      onOpenDetail={setDetailOperator}
                    />
                  ))}
                </div>
              )}
              {hasMoreOps && (
                <div
                  ref={opLoadMoreRef}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    padding: '14px 8px 6px',
                    flexWrap: 'wrap',
                  }}
                >
                  <button
                    type="button"
                    className="pe-action-btn"
                    onClick={() => setOpLimit((n) => Math.min(filteredOperators.length, n + (isMobileViewport ? 28 : 48)))}
                  >
                    加载更多干员（已显示 {visibleOperators.length} / {filteredOperators.length}）
                  </button>
                  <button
                    type="button"
                    className="pe-action-btn"
                    onClick={() => setOpLimit(filteredOperators.length)}
                  >
                    一次展开全部
                  </button>
                </div>
              )}
            </main>
          </div>
        </KeepAlivePanel>
      )}

      {/* 2. 盟约 26（核心/附加分区 + 点击「查看 N 名干员」直接弹窗展示干员头像列表） */}
      {visitedTabs.has('covenants') && (
        <KeepAlivePanel active={activeTab === 'covenants'}>
          <main className="pe-main">
            <div className="pe-toolbar">
              <div className="pe-toolbar-left">
                <span className="pe-stat-headline">
                  <strong className="pe-stat-num">{filteredCovenants.length}</strong>
                  <span>项盟约（基础效果与满编质变分层展示）</span>
                </span>
                <div className="pe-pill-group">
                  {(['all', 'core', 'sub'] as const).map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      className={`pe-pill-btn ${covScope === sc ? 'is-active' : ''}`}
                      onClick={() => setCovScope(sc)}
                    >
                      {sc === 'all' ? '全部 (26)' : sc === 'core' ? '核心盟约 (10)' : '附加盟约 (16)'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredCovenants.length === 0 ? (
              renderEmptyCategoryState('covenants', '盟约', '未找到符合条件的盟约。')
            ) : covScope === 'all' ? (
              <>
                {filteredCoreCovenants.length > 0 && (
                  <section className="pe-tier-section">
                    <header className="pe-tier-head" style={{ '--tier-color': '#ffe600' } as React.CSSProperties}>
                      <span className="pe-tier-title">核心盟约 · 3 人激活</span>
                      <span className="pe-tier-sub">{filteredCoreCovenants.length} 项</span>
                    </header>
                    <div className="pe-cov-grid">
                      {filteredCoreCovenants.map((c) => (
                        <CovenantCard
                          key={c.id}
                          c={c}
                          banned={bannedSet.has(c.name)}
                          onOpenCovenantOps={openCovenantOpsModal}
                        />
                      ))}
                    </div>
                  </section>
                )}
                {filteredSubCovenants.length > 0 && (
                  <section className="pe-tier-section">
                    <header className="pe-tier-head" style={{ '--tier-color': '#00e5ff' } as React.CSSProperties}>
                      <span className="pe-tier-title">附加盟约</span>
                      <span className="pe-tier-sub">{filteredSubCovenants.length} 项</span>
                    </header>
                    <div className="pe-cov-grid">
                      {filteredSubCovenants.map((c) => (
                        <CovenantCard
                          key={c.id}
                          c={c}
                          banned={bannedSet.has(c.name)}
                          onOpenCovenantOps={openCovenantOpsModal}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            ) : (
              <div className="pe-cov-grid">
                {filteredCovenants.map((c) => (
                  <CovenantCard
                    key={c.id}
                    c={c}
                    banned={bannedSet.has(c.name)}
                    onOpenCovenantOps={openCovenantOpsModal}
                  />
                ))}
              </div>
            )}
          </main>
        </KeepAlivePanel>
      )}

      {/* 3. 武器 70（图文侧边抽屉选盟约，告别下拉框） */}
      {visitedTabs.has('weapons') && (
        <KeepAlivePanel active={activeTab === 'weapons'}>
          <main className="pe-main">
            <div className="pe-toolbar">
              <div className="pe-toolbar-left">
                <span className="pe-stat-headline">
                  <strong className="pe-stat-num">{filteredWeapons.length}</strong>
                  <span>件武器与装备</span>
                </span>

                <div className="pe-pill-group">
                  {(
                    [
                      ['all', `全部 (${PACT_WEAPONS.length})`],
                      ['transfer', '带盟约转职 (24)'],
                      ['recipe', `含转职攻略 (${TRANSFER_ITEM_RECIPES.length})`],
                      ['upgradable', '可进阶精锐 (46)'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`pe-pill-btn ${weaponScope === id ? 'is-active' : ''}`}
                      onClick={() => setWeaponScope(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="pe-pill-group">
                  <button
                    type="button"
                    className={`pe-pill-btn is-cyan ${weaponTier === 'all' ? 'is-active' : ''}`}
                    onClick={() => setWeaponTier('all')}
                  >
                    全阶
                  </button>
                  {[1, 2, 3, 4, 5, 6].map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`pe-pill-btn is-cyan ${weaponTier === t ? 'is-active' : ''}`}
                      onClick={() => setWeaponTier(t)}
                    >
                      {ROMAN_TIER[t]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pe-toolbar-right">
                <button
                  type="button"
                  className={`pe-action-btn ${weaponBond !== '全部' ? 'is-active' : ''}`}
                  onClick={() => setBondDrawerTarget('weapons')}
                >
                  {weaponBond !== '全部' ? (
                    <>
                      <CovenantEmblemSvg name={weaponBond} size={14} />
                      <span>转职：{weaponBond}</span>
                    </>
                  ) : (
                    <>
                      <Filter size={13} />
                      <span>按盟约筛选</span>
                    </>
                  )}
                </button>
                {weaponBond !== '全部' && (
                  <button
                    type="button"
                    className="pe-action-btn"
                    onClick={() => setWeaponBond('全部')}
                    aria-label="清除武器盟约筛选"
                  >
                    <X size={12} /> 清除
                  </button>
                )}

                {bannedCovenants.length > 0 && (
                  <button
                    type="button"
                    className="pe-action-btn"
                    style={excludeBannedWeapons ? { borderColor: '#ff3b30', color: '#ff9b95' } : undefined}
                    onClick={() => setExcludeBannedWeapons((v) => !v)}
                  >
                    {excludeBannedWeapons ? '已排除本局被Ban转职' : '排除被Ban转职'}
                  </button>
                )}
              </div>
            </div>

            {filteredWeapons.length === 0 ? (
              renderEmptyCategoryState('weapons', '武器', '未找到符合条件的武器或装备。')
            ) : (
              groupedWeaponsByTier.map((group) => (
                <section key={group.tier} className="pe-tier-section">
                  <header
                    className="pe-tier-head"
                    style={{ '--tier-color': TIER_COLORS[group.tier] } as React.CSSProperties}
                  >
                    <span className="pe-tier-title">{ROMAN_TIER[group.tier]} 阶装备</span>
                    <span className="pe-tier-sub">{group.items.length} 件</span>
                  </header>
                  <div className="pe-weapon-grid">
                    {group.items.map((w) => (
                      <WeaponCard
                        key={w.id}
                        w={w}
                        recipe={RECIPE_BY_WEAPON_NAME.get(w.name)}
                        showElite={Boolean(weaponEliteMap[w.id])}
                        activeWeaponBond={weaponBond}
                        onSelectWeaponBond={setWeaponBond}
                        onSetWeaponElite={setWeaponElite}
                      />
                    ))}
                  </div>
                </section>
              ))
            )}
          </main>
        </KeepAlivePanel>
      )}

      {/* 4. 策略 61（3列大卡 + 操作类型徽章 + 富文本高亮 + 图文盟约抽屉） */}
      {visitedTabs.has('strategies') && (
        <KeepAlivePanel active={activeTab === 'strategies'}>
          <main className="pe-main">
            <div className="pe-toolbar">
              <div className="pe-toolbar-left">
                <span className="pe-stat-headline">
                  <strong className="pe-stat-num">{filteredStrategies.length}</strong>
                  <span>个策略家与开局策略</span>
                </span>
                <div className="pe-pill-group">
                  {(
                    [
                      ['all', `全部 (${PACT_STRATEGIES.length})`],
                      ['passive', '被动效果'],
                      ['active', '主动技能'],
                      ['bond', '盟约关联'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`pe-pill-btn ${stratScope === id ? 'is-active' : ''}`}
                      onClick={() => setStratScope(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pe-toolbar-right">
                <button
                  type="button"
                  className={`pe-action-btn ${stratBond !== '全部' ? 'is-active' : ''}`}
                  onClick={() => setBondDrawerTarget('strategies')}
                >
                  {stratBond !== '全部' ? (
                    <>
                      <CovenantEmblemSvg name={stratBond} size={14} />
                      <span>关联盟约：{stratBond}</span>
                    </>
                  ) : (
                    <>
                      <Filter size={13} />
                      <span>按盟约筛选</span>
                    </>
                  )}
                </button>
                {stratBond !== '全部' && (
                  <button
                    type="button"
                    className="pe-action-btn"
                    onClick={() => setStratBond('全部')}
                    aria-label="清除策略盟约筛选"
                  >
                    <X size={12} /> 清除
                  </button>
                )}
              </div>
            </div>

            {filteredStrategies.length === 0 ? (
              renderEmptyCategoryState('strategies', '策略', '未找到符合条件的策略家或开局策略。')
            ) : (
              <div className="pe-strat-grid">
                {filteredStrategies.map((s) => (
                  <StrategyCard
                    key={s.id}
                    s={s}
                    onOpenCovenantByName={openCovenantOpsByName}
                  />
                ))}
              </div>
            )}
          </main>
        </KeepAlivePanel>
      )}

      {/* 5. Boss 17（新增常规/隐秘筛选 + 点击侧边抽屉看全难度与随行详情） */}
      {visitedTabs.has('bosses') && (
        <KeepAlivePanel active={activeTab === 'bosses'}>
          <main className="pe-main">
            <div className="pe-toolbar">
              <div className="pe-toolbar-left">
                <span className="pe-stat-headline">
                  <strong className="pe-stat-title-label">
                    首领数值档案 ({filteredBosses.length === PACT_BOSSES.length ? PACT_BOSSES.length : `${filteredBosses.length} / ${PACT_BOSSES.length}`})
                  </strong>
                </span>

                <div className="pe-pill-group" role="group" aria-label="常规或隐秘首领筛选">
                  <button
                    type="button"
                    className={`pe-pill-btn ${bossVisibility === 'all' ? 'is-active' : ''}`}
                    onClick={() => setBossVisibility('all')}
                  >
                    全部 ({PACT_BOSSES.length})
                  </button>
                  <button
                    type="button"
                    className={`pe-pill-btn is-cyan ${bossVisibility === 'normal' ? 'is-active' : ''}`}
                    onClick={() => setBossVisibility('normal')}
                  >
                    常规首领 ({NORMAL_BOSS_COUNT})
                  </button>
                  <button
                    type="button"
                    className={`pe-pill-btn is-purple ${bossVisibility === 'hidden' ? 'is-active' : ''}`}
                    onClick={() => setBossVisibility('hidden')}
                  >
                    隐秘首领 ({HIDDEN_BOSS_COUNT})
                  </button>
                </div>
              </div>

              <div className="pe-toolbar-right">
                <div className="pe-pill-group" role="group" aria-label="首领难度血量切换">
                  {BOSS_DIFF_LABELS.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`pe-pill-btn is-cyan ${bossDiff === id ? 'is-active' : ''}`}
                      onClick={() => setBossDiff(id)}
                      aria-pressed={bossDiff === id}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredBosses.length === 0 ? (
              renderEmptyCategoryState('bosses', 'Boss', '未找到符合条件的首领档案。')
            ) : (
              <div className="pe-boss-grid">
                {filteredBosses.map((b) => (
                  <BossCard
                    key={b.bossId}
                    b={b}
                    bossDiff={bossDiff}
                    onSelectBoss={setDetailBoss}
                  />
                ))}
              </div>
            )}
          </main>
        </KeepAlivePanel>
      )}

      {/* 6. 敌人 456 */}
      {visitedTabs.has('enemies') && (
        <KeepAlivePanel active={activeTab === 'enemies'}>
          <main className="pe-main">
            <div className="pe-toolbar">
              <div className="pe-toolbar-left">
                <span className="pe-stat-headline">
                  <strong className="pe-stat-num">{filteredEnemies.length}</strong>
                  <span>种敌方单位（卫戍协议敌方单位全量数值档案）</span>
                </span>

                <div className="pe-pill-group">
                  <button
                    type="button"
                    className={`pe-pill-btn ${enemyScope === 'all' ? 'is-active' : ''}`}
                    onClick={() => { setEnemyScope('all'); setEnemyLimit(60); }}
                  >
                    全部 ({MERGED_ALL_ENEMIES.length})
                  </button>
                  <button
                    type="button"
                    className={`pe-pill-btn ${enemyScope === 'boss' ? 'is-active' : ''}`}
                    onClick={() => { setEnemyScope('boss'); setEnemyLimit(60); }}
                  >
                    首领
                  </button>
                  {ENEMY_SPECIAL_TYPES.slice(0, 6).map(([sp, cnt]) => (
                    <button
                      key={sp}
                      type="button"
                      className={`pe-pill-btn is-cyan ${enemyScope === sp ? 'is-active' : ''}`}
                      onClick={() => { setEnemyScope(sp); setEnemyLimit(60); }}
                    >
                      {sp} ({cnt})
                    </button>
                  ))}
                </div>
              </div>

              <div className="pe-toolbar-right">
                <div className="pe-pill-group" role="group" aria-label="敌怪排序">
                  {(
                    [
                      ['hp', '按生命'],
                      ['atk', '按攻击'],
                      ['def', '按防御'],
                      ['res', '按法抗'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`pe-pill-btn ${enemySort === val ? 'is-active' : ''}`}
                      onClick={() => setEnemySort(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredEnemies.length === 0 ? (
              renderEmptyCategoryState('enemies', '敌人', '未找到符合条件的敌方单位。')
            ) : (
              <>
                <div className="pe-enemy-table-shell">
                  <div className="pe-mobile-scroll-hint" aria-hidden="true">
                    <span>左右滑动查看完整面板</span>
                    <ChevronRight size={12} />
                  </div>
                  <div className="pe-table-wrap is-enemies">
                    <table className="pe-table is-enemies">
                      <thead>
                        <tr>
                          <th>敌方单位</th>
                          <th>机制标签</th>
                          <th>基础生命</th>
                          <th>攻击</th>
                          <th>防御</th>
                          <th>法抗</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredEnemies.slice(0, enemyLimit).map((e) => (
                          <tr key={e.id}>
                            <td>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                                <EnemyPortraitBadge id={e.id} size={32} />
                                <div className="pe-enemy-name-cell">
                                  <span style={{ fontWeight: 700, color: e.isBoss ? '#ff8e88' : '#f8fafc' }}>{e.name}</span>
                                  {e.stageSubtitle && (
                                    <span className={`pe-enemy-stage-sub${e.stageSubtitle.includes('R15') ? ' is-hidden-boss' : ''}`}>
                                      {e.stageSubtitle}
                                    </span>
                                  )}
                                  {e.variantCount > 1 && (
                                    <span className="pe-variant-chip" title={`已合并 ${e.variantCount} 个同面板分阶段条目`}>
                                      ×{e.variantCount} 形态
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td>
                              {e.isBoss && (
                                <span className="pe-boss-tag-normal" style={{ marginRight: 4 }}>
                                  首领
                                </span>
                              )}
                              {e.specialType && <span className="pe-skill-chip">{e.specialType}</span>}
                            </td>
                            <td className="pe-num pe-enemy-hp-cell" style={{ fontWeight: 800, color: '#f8fafc' }}>
                              {formatWan(e.hp)}
                            </td>
                            <td className="pe-num">{e.atk.toLocaleString('zh-CN')}</td>
                            <td className="pe-num" style={{ color: '#fbbf24', fontWeight: 700 }}>{e.def.toLocaleString('zh-CN')}</td>
                            <td className="pe-num" style={{ color: '#7cf3ff', fontWeight: 700 }}>{e.res}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {filteredEnemies.length > enemyLimit && (
                  <div style={{ textAlign: 'center', marginTop: 12 }}>
                    <button
                      type="button"
                      className="pe-action-btn"
                      onClick={() => setEnemyLimit((n) => n + 80)}
                    >
                      加载更多（当前 {enemyLimit} / {filteredEnemies.length}）
                    </button>
                  </div>
                )}
              </>
            )}
          </main>
        </KeepAlivePanel>
      )}

      {/* 7. 辅助工具：2D 战术站位 */}
      {visitedTabs.has('tactical') && (
        <KeepAlivePanel active={activeTab === 'tactical'} className="pe-panel pe-tool-body">
          <div
            ref={tacticalShellRef}
            className="pe-tactical-shell"
            data-scroll-left={mapStripScroll.canLeft ? 'true' : undefined}
            data-scroll-right={mapStripScroll.canRight ? 'true' : undefined}
          >
            <Tactical2DMapView
              selectedMapId={selectedMapId}
              onSelectMapId={onSelectMapId}
              stageMode={stageMode}
              onChangeStageMode={onChangeStageMode}
              selectedPlacement={selectedPlacement}
              onSelectPlacement={onSelectPlacement}
              onOpenImage={onOpenImage}
            />
            {mapStripScroll.canLeft && (
              <button
                type="button"
                className="pe-map-scroll-btn is-left"
                aria-label="向左查看更多战术地图"
                title="向左查看更多战术地图"
                onClick={() => scrollTacticalMapStrip(-1)}
              >
                <ChevronLeft size={14} />
              </button>
            )}
            {mapStripScroll.canRight && (
              <button
                type="button"
                className="pe-map-scroll-btn is-right"
                aria-label="向右查看更多战术地图"
                title="向右查看更多战术地图"
                onClick={() => scrollTacticalMapStrip(1)}
              >
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        </KeepAlivePanel>
      )}

      {/* 居中弹窗：盟约对应干员头像与名字列表（Portal 至 body，彻底脱离父容器层叠限制） */}
      {visible && covenantModal && (typeof document !== 'undefined' ? createPortal(
        <div
          className="pe-modal-backdrop"
          onClick={() => setCovenantModal(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`${covenantModal.name}盟约干员列表`}
        >
          <div className="pe-modal" onClick={(e) => e.stopPropagation()}>
            <div className="pe-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>
                <CovenantEmblemSvg name={covenantModal.name} size={26} />
                <strong className="pe-modal-title">{covenantModal.name}</strong>
                <span className="pe-skill-chip">
                  {covenantModal.kind === 'core' ? '核心盟约' : '附加盟约'} · {covenantModal.activeCount}人激活
                </span>
                <span className="pe-comp-badge">
                  共 {covenantModalGroup.all.length} 名
                  {covenantModalGroup.assist.length > 0
                    ? `（棋池 ${covenantModalGroup.shop.length} + 外援 ${covenantModalGroup.assist.length}）`
                    : ''}
                </span>
                {bannedSet.has(covenantModal.name) && (
                  <span style={{ fontSize: 11, color: '#ff8e88', fontWeight: 700 }}>本局受限</span>
                )}
              </div>
              <button
                type="button"
                className="pe-action-btn pe-close-btn"
                onClick={() => setCovenantModal(null)}
                aria-label="关闭盟约干员弹窗"
              >
                <X size={14} /> 关闭
              </button>
            </div>

            <div className="pe-modal-formula">
              <RichEffectText text={(PACT_COVENANT_SECTIONS.get(covenantModal.id)?.[0]?.text) || covenantModal.formula} />
            </div>

            <div className="pe-modal-body">
              {covenantModalGroup.all.length === 0 ? (
                <div className="pe-empty">该盟约无固定归属干员，主要通过策略或转职装备触发。</div>
              ) : (
                <div className="pe-modal-groups-grid">
                  {covenantModalShopByTier.map((grp) => {
                    const tierColor = TIER_COLORS[grp.tier] || '#ffe600';
                    const isWide = grp.items.length >= 3 || (covenantModalShopByTier.length === 1 && covenantModalGroup.assist.length === 0);
                    return (
                      <div key={grp.tier} className={`pe-modal-tier-group${isWide ? ' is-wide' : ''}`}>
                        <div
                          className="pe-modal-tier-label"
                          style={{ '--tier-color': tierColor } as React.CSSProperties}
                        >
                          <span>{ROMAN_TIER[grp.tier]} 阶棋池</span>
                          <span style={{ color: '#94a3b8', fontWeight: 600 }}>({grp.items.length})</span>
                        </div>
                        <div className={`pe-modal-op-grid${isWide ? ' is-wide' : ''}`}>
                          {grp.items.map((op) => {
                            const otherBonds = op.bonds.filter((b) => b !== covenantModal.name);
                            return (
                              <button
                                key={op.id}
                                type="button"
                                className="pe-modal-op-tile"
                                onClick={() => setDetailOperator(op)}
                                title={`点击查看 ${op.name}（${ROMAN_TIER[op.tier]}阶）的词条、天赋与技能详情`}
                              >
                                <div className="pe-modal-op-avatar">
                                  <OpCardPortrait
                                    name={op.name}
                                    tierColor={tierColor}
                                    size={46}
                                    className=""
                                  />
                                  <span
                                    className="pe-tier-tag"
                                    style={{ '--tier-color': tierColor } as React.CSSProperties}
                                  >
                                    {ROMAN_TIER[op.tier]}
                                  </span>
                                </div>
                                <div className="pe-modal-op-info">
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                                    <span className="pe-modal-op-name">{op.name}</span>
                                  </div>
                                  {otherBonds.length > 0 && (
                                    <div className="pe-modal-op-sub">
                                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {otherBonds.join(' · ')}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  {covenantModalGroup.assist.length > 0 && (
                    <div className={`pe-modal-tier-group${covenantModalGroup.assist.length >= 3 || covenantModalShopByTier.length === 0 ? ' is-wide' : ''}`}>
                      <div
                        className="pe-modal-tier-label"
                        style={{ '--tier-color': '#22d3ee' } as React.CSSProperties}
                      >
                        <span>自选外援 · V / VI 阶编队</span>
                        <span style={{ color: '#94a3b8', fontWeight: 600 }}>({covenantModalGroup.assist.length})</span>
                      </div>
                      <div className={`pe-modal-op-grid${covenantModalGroup.assist.length >= 3 || covenantModalShopByTier.length === 0 ? ' is-wide' : ''}`}>
                        {covenantModalGroup.assist.map((op) => (
                          <button
                            key={op.id}
                            type="button"
                            className="pe-modal-op-tile is-assist"
                            onClick={() => setDetailOperator(op)}
                            title={`点击查看 ${op.name}（自选外援）的天赋与技能详情`}
                          >
                            <div className="pe-modal-op-avatar">
                              <OpCardPortrait
                                name={op.name}
                                tierColor="#22d3ee"
                                size={46}
                                className=""
                              />
                              <span
                                className="pe-tier-tag is-assist"
                                style={{ '--tier-color': '#22d3ee' } as React.CSSProperties}
                              >
                                V/VI
                              </span>
                            </div>
                            <div className="pe-modal-op-info">
                              <div className="pe-modal-op-name-row">
                                <span className="pe-modal-op-name">{op.name}</span>
                              </div>
                              <div className="pe-modal-op-sub">
                                <span className="pe-assist-badge">外援</span>
                                <span>{op.elevation === 'high' ? '高台位' : op.elevation === 'both' ? '全地形' : '地面位'}</span>
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="pe-modal-foot">
              <span style={{ fontSize: 11.5, color: '#8b95a5' }}>
                按 I → VI 阶升序排列 · 外援可编入 V/VI 阶自选槽位 · 点击头像展开详情
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {covenantModalGroup.all.length > 0 && (
                  <button
                    type="button"
                    className="pe-action-btn is-active"
                    onClick={() => jumpToBondOperators(covenantModal.name)}
                  >
                    在干员图鉴中筛选「{covenantModal.name}」 <ChevronRight size={13} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      ) : null)}

      {/* 右侧图文侧边弹窗：按盟约筛选（Portal 至 body） */}
      {visible && bondDrawerTarget && (typeof document !== 'undefined' ? createPortal(
        <div
          className="pe-drawer-backdrop"
          onClick={() => setBondDrawerTarget(null)}
          role="dialog"
          aria-modal="true"
          aria-label="按盟约图文筛选"
        >
          <div className="pe-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="pe-drawer-head">
              <div>
                <strong className="pe-drawer-title">
                  {bondDrawerTarget === 'weapons' ? '按转职盟约筛选武器' : '按关联盟约筛选策略'}
                </strong>
                <div style={{ fontSize: 11, color: '#8b95a5', marginTop: 2 }}>
                  点击任意盟约图标立即筛选，数字表示对应条目数
                </div>
              </div>
              <button
                type="button"
                className="pe-action-btn pe-close-btn"
                onClick={() => setBondDrawerTarget(null)}
                aria-label="关闭盟约筛选抽屉"
              >
                <X size={14} /> 关闭
              </button>
            </div>

            <div className="pe-drawer-body">
              <button
                type="button"
                className={`pe-drawer-bond-card ${activeDrawerBond === '全部' ? 'is-selected' : ''}`}
                onClick={() => handleSelectDrawerBond('全部')}
                style={{ width: '100%' }}
              >
                <span>显示全部盟约</span>
                <span className="pe-num pe-drawer-accent-num">ALL</span>
              </button>

              <div className="pe-drawer-block">
                <h4>核心盟约（10）</h4>
                <div className="pe-drawer-bond-grid">
                  {CORE_COVENANTS.map((c) => {
                    const cnt = activeDrawerCounts.get(c.name) || 0;
                    const selected = activeDrawerBond === c.name;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`pe-drawer-bond-card ${selected ? 'is-selected' : ''} ${cnt === 0 ? 'is-empty' : ''}`}
                        onClick={() => handleSelectDrawerBond(c.name)}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                          <CovenantEmblemSvg name={c.name} size={18} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                        </span>
                        <span className={`pe-num pe-drawer-bond-cnt${selected ? ' is-selected' : ''}`}>
                          {cnt}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pe-drawer-block">
                <h4>附加盟约（16）</h4>
                <div className="pe-drawer-bond-grid">
                  {SUB_COVENANTS.map((c) => {
                    const cnt = activeDrawerCounts.get(c.name) || 0;
                    const selected = activeDrawerBond === c.name;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`pe-drawer-bond-card ${selected ? 'is-selected' : ''} ${cnt === 0 ? 'is-empty' : ''}`}
                        onClick={() => handleSelectDrawerBond(c.name)}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                          <CovenantEmblemSvg name={c.name} size={18} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                        </span>
                        <span className={`pe-num pe-drawer-bond-cnt${selected ? ' is-selected' : ''}`}>
                          {cnt}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      ) : null)}

      {/* 右侧侧边抽屉：Boss 首领全量档案（Portal 至 body） */}
      {visible && detailBoss && (typeof document !== 'undefined' ? createPortal(
        (() => {
          const bossProfile = detailBoss.profile;
          const bossAbilities = detailBoss.abilities ?? [];
          const normalAbilities = bossAbilities.filter((ab) => ab.phase !== 'hidden');
          const hiddenAbilities = bossAbilities.filter((ab) => ab.phase === 'hidden');
          const bossSummons = detailBoss.summons ?? [];
          return (
            <div
              className="pe-drawer-backdrop"
              onClick={() => setDetailBoss(null)}
              role="dialog"
              aria-modal="true"
              aria-label={`${detailBoss.name}首领档案`}
            >
              <div className="pe-drawer is-wide is-boss-drawer" onClick={(e) => e.stopPropagation()}>
                <div className="pe-drawer-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <EnemyPortraitBadge id={detailBoss.enemyId} size={54} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 16.5, color: '#f8fafc' }}>{detailBoss.name}</strong>
                        <span className={detailBoss.isHidden ? 'pe-boss-tag-hidden' : 'pe-boss-tag-normal'}>
                          {detailBoss.isHidden ? '隐秘首领 · R15' : '常规首领 · R14'}
                        </span>
                        {bossProfile?.enemyIndex && (
                          <span className="pe-boss-code-chip">{bossProfile.enemyIndex}</span>
                        )}
                        {(bossProfile?.damageTypes ?? []).map((dt) => (
                          <span
                            key={dt}
                            className={`pe-boss-dmg-chip ${dt === '法术' ? 'is-arts' : 'is-phys'}`}
                          >
                            {dt}伤害
                          </span>
                        ))}
                      </div>
                      <div style={{ fontSize: 11.5, color: '#8b95a5', marginTop: 3 }}>
                        {detailBoss.isHidden
                          ? '第 15 回合隐秘首领 · 官方技能机制、控制抗性与多难度数值'
                          : '第 14 回合常规首领 · 官方技能机制、控制抗性与多难度数值'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="pe-action-btn pe-close-btn"
                    onClick={() => setDetailBoss(null)}
                    aria-label="关闭首领档案"
                  >
                    <X size={14} /> 关闭
                  </button>
                </div>

                <div className="pe-drawer-body" key={detailBoss.bossId}>
                  {/* 1. 官方技能与机制解析（置顶） */}
                  {(bossAbilities.length > 0 || bossSummons.length > 0) && (
                    <div className="pe-drawer-block">
                      <div className="pe-boss-block-head">
                        <h4>首领技能与机制解析</h4>
                        <span className="pe-boss-block-meta">
                          {hiddenAbilities.length > 0
                            ? `常规 ${normalAbilities.length} 项 · 隐秘强化 ${hiddenAbilities.length} 项`
                            : `共 ${normalAbilities.length} 项官方机制`}
                        </span>
                      </div>

                      {normalAbilities.length > 0 && (
                        <div className="pe-boss-ability-list">
                          {normalAbilities.map((ab, idx) => (
                            <BossAbilityItem key={`norm-${idx}`} ability={ab} />
                          ))}
                        </div>
                      )}

                      {hiddenAbilities.length > 0 && (
                        <div className="pe-boss-hidden-group">
                          <div className={`pe-boss-phase-banner${detailBoss.isHidden ? ' is-active-phase' : ' is-preview-phase'}`}>
                            <span className="pe-boss-phase-title">隐秘核心 · R15 强化机制</span>
                            <span className="pe-boss-phase-pill">
                              {detailBoss.isHidden ? '当前形态已激活' : '进入 R15 隐秘回合后激活'}
                            </span>
                          </div>
                          <div className="pe-boss-ability-list">
                            {hiddenAbilities.map((ab, idx) => (
                              <BossAbilityItem key={`hid-${idx}`} ability={ab} isHiddenPhase />
                            ))}
                          </div>
                        </div>
                      )}

                      {bossSummons.length > 0 && (
                        <div className="pe-boss-summon-section">
                          <div className="pe-boss-subhead">
                            衍生召唤物 / 战场实体 ({bossSummons.length})
                          </div>
                          <div className="pe-boss-summon-list">
                            {bossSummons.map((summon) => (
                              <div key={summon.enemyId} className="pe-boss-summon-card">
                                <div className="pe-boss-summon-head">
                                  <EnemyPortraitBadge id={summon.enemyId} size={30} />
                                  <strong className="pe-boss-summon-name">{summon.name}</strong>
                                  <span className="pe-skill-chip">召唤物</span>
                                </div>
                                <ul className="pe-boss-inline-abilities">
                                  {summon.abilities.map((ab, sIdx) => (
                                    <li key={sIdx}>
                                      {ab.title && <strong className="pe-bm-skill">【{ab.title}】</strong>}
                                      {ab.silenceable && (
                                        <span className="pe-boss-silence-chip is-inline">可被沉默</span>
                                      )}
                                      <BossMechanicRichText text={ab.text} />
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. 战斗参数与控制抗性 */}
                  {bossProfile && (
                    <div className="pe-drawer-block">
                      <div className="pe-boss-block-head">
                        <h4>战斗参数与控制抗性</h4>
                        {bossProfile.enemyIndex && (
                          <span className="pe-boss-block-meta">图鉴编号 {bossProfile.enemyIndex}</span>
                        )}
                      </div>
                      <div className="pe-boss-combat-strip">
                        <div className="pe-boss-stat">
                          <div className="pe-boss-stat-label">攻击间隔</div>
                          <div className="pe-boss-stat-val">{formatBossMetric(bossProfile.attackInterval, 's')}</div>
                        </div>
                        <div className="pe-boss-stat">
                          <div className="pe-boss-stat-label">移动速度</div>
                          <div className="pe-boss-stat-val">{formatBossMetric(bossProfile.moveSpeed)}</div>
                        </div>
                        <div className="pe-boss-stat">
                          <div className="pe-boss-stat-label">重量等级</div>
                          <div className="pe-boss-stat-val">{formatBossMetric(bossProfile.massLevel)}</div>
                        </div>
                        <div className="pe-boss-stat">
                          <div className="pe-boss-stat-label">攻击范围</div>
                          <div className="pe-boss-stat-val is-compact">{formatBossRange(bossProfile.rangeRadius)}</div>
                        </div>
                        <div className="pe-boss-stat">
                          <div className="pe-boss-stat-label">进点扣血</div>
                          <div className="pe-boss-stat-val" style={{ color: '#ff6b63' }}>
                            {formatBossMetric(bossProfile.lifePointReduce, ' 点')}
                          </div>
                        </div>
                      </div>

                      <div className="pe-boss-ctrl-matrix">
                        <div className="pe-boss-ctrl-row">
                          <span className="pe-boss-ctrl-label is-vuln">可生效控制</span>
                          <div className="pe-boss-ctrl-chips">
                            {bossProfile.vulnerabilities.length > 0 ? (
                              bossProfile.vulnerabilities.map((ctrl) => (
                                <span key={ctrl} className="pe-boss-ctrl-chip is-vuln">{ctrl}</span>
                              ))
                            ) : (
                              <span className="pe-boss-ctrl-chip is-all-immune">常规硬控全免疫</span>
                            )}
                          </div>
                        </div>
                        {bossProfile.immunities.length > 0 && (
                          <div className="pe-boss-ctrl-row">
                            <span className="pe-boss-ctrl-label">免疫控制</span>
                            <div className="pe-boss-ctrl-chips">
                              {bossProfile.immunities.map((ctrl) => (
                                <span key={ctrl} className="pe-boss-ctrl-chip is-immune">{ctrl}</span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 3. 全难度血量档位对比（支持点击切换） */}
                  <div className="pe-drawer-block">
                    <div className="pe-boss-block-head">
                      <h4>全难度血量档位对比</h4>
                      <span className="pe-boss-block-meta">点击档位可同步列表展示</span>
                    </div>
                    <div className="pe-boss-diff-grid">
                      {BOSS_DIFF_LABELS.map(([key, label]) => {
                        const diffHp = detailBoss.hpByMode[key];
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`pe-boss-stat pe-boss-diff-btn${bossDiff === key ? ' is-active-diff' : ''}`}
                            onClick={() => setBossDiff(key)}
                            aria-pressed={bossDiff === key}
                          >
                            <div className="pe-boss-stat-label">{label}</div>
                            <div
                              className={`pe-boss-stat-val${diffHp > 0 ? '' : ' is-pending'}`}
                              style={diffHp > 0 ? { color: '#ff6b63', fontSize: 12.5 } : undefined}
                            >
                              {diffHp > 0 ? formatWan(diffHp) : '待收录'}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 4. R14 / R15 面板与随行机制 */}
                  {detailBossEnc ? (
                    <>
                      {([14, 15] as const).map((rd) => {
                        const wave = detailBossEnc.rounds[rd];
                        if (!wave) return null;
                        const isActiveWave = (rd === 15 && detailBoss.isHidden) || (rd === 14 && !detailBoss.isHidden);
                        return (
                          <div key={rd} className={`pe-drawer-block${isActiveWave ? ' is-active-wave' : ''}`}>
                            <div className="pe-boss-block-head">
                              <h4>{rd === 14 ? 'R14 常规首领面板与随行' : 'R15 隐秘首领面板与部件'}</h4>
                              <span className="pe-boss-block-meta pe-num">
                                基础间隔 {wave.stats[4]}s · 基础移速 {wave.stats[5]}
                              </span>
                            </div>
                            <div className="pe-boss-stats" style={{ marginBottom: 10 }}>
                              <div className="pe-boss-stat">
                                <div className="pe-boss-stat-label">配置血量</div>
                                <div className="pe-boss-stat-val" style={{ color: '#ff6b63' }}>{formatWan(getBossWaveHp(detailBossEnc, rd, bossDiff))}</div>
                              </div>
                              <div className="pe-boss-stat">
                                <div className="pe-boss-stat-label">基础攻击</div>
                                <div className="pe-boss-stat-val">{Math.round(wave.stats[1])}</div>
                              </div>
                              <div className="pe-boss-stat">
                                <div className="pe-boss-stat-label">防御</div>
                                <div className="pe-boss-stat-val" style={{ color: '#fbbf24' }}>{Math.round(wave.stats[2])}</div>
                              </div>
                              <div className="pe-boss-stat">
                                <div className="pe-boss-stat-label">法抗</div>
                                <div className="pe-boss-stat-val" style={{ color: '#7cf3ff' }}>{Math.round(wave.stats[3])}</div>
                              </div>
                            </div>

                            {wave.attendants.length > 0 && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                                {wave.attendants.map(([aName, cat, solo, pair, stats, healthUnit]) => {
                                  const attEnemyId = resolveAttendantEnemyId(aName);
                                  const attAbilities = PACT_BOSS_ATTENDANT_ABILITIES[aName] ?? [];
                                  return (
                                    <div
                                      key={`${rd}-${aName}-${cat}`}
                                      className="pe-drawer-subcard pe-boss-att-card"
                                    >
                                      <div className="pe-boss-att-head">
                                        <div className="pe-boss-att-title-wrap">
                                          {attEnemyId && <EnemyPortraitBadge id={attEnemyId} size={30} />}
                                          <div style={{ minWidth: 0 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                              <strong style={{ color: '#f8fafc' }}>{aName}</strong>
                                              <span className="pe-skill-chip">{cat}</span>
                                            </div>
                                            <div className="pe-num" style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                                              基础：{healthUnit ? `${stats[0]}次` : `血 ${formatWan(stats[0])}`} · 攻 {Math.round(stats[1])} · 防 {Math.round(stats[2])} · 法抗 {Math.round(stats[3])}
                                            </div>
                                          </div>
                                        </div>
                                        <span className="pe-num pe-boss-att-count">
                                          单人 {solo} / 双人 {pair}
                                        </span>
                                      </div>
                                      {attAbilities.length > 0 && (
                                        <ul className="pe-boss-inline-abilities is-attendant">
                                          {attAbilities.map((ab, aIdx) => (
                                            <li key={aIdx}>
                                              {ab.title && <strong className="pe-bm-skill">【{ab.title}】</strong>}
                                              {ab.silenceable && (
                                                <span className="pe-boss-silence-chip is-inline">可被沉默</span>
                                              )}
                                              <BossMechanicRichText text={ab.text} />
                                            </li>
                                          ))}
                                        </ul>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </>
                  ) : (
                    detailBoss.baseStats && (
                      <div className="pe-drawer-block">
                        <h4>基础属性面板</h4>
                        <div className="pe-boss-stats">
                          <div className="pe-boss-stat">
                            <div className="pe-boss-stat-label">基础血量</div>
                            <div className="pe-boss-stat-val" style={{ color: '#ff6b63' }}>{formatWan(detailBoss.baseStats.hp)}</div>
                          </div>
                          <div className="pe-boss-stat">
                            <div className="pe-boss-stat-label">攻击</div>
                            <div className="pe-boss-stat-val">{detailBoss.baseStats.atk}</div>
                          </div>
                          <div className="pe-boss-stat">
                            <div className="pe-boss-stat-label">防御</div>
                            <div className="pe-boss-stat-val" style={{ color: '#fbbf24' }}>{detailBoss.baseStats.def}</div>
                          </div>
                          <div className="pe-boss-stat">
                            <div className="pe-boss-stat-label">法抗</div>
                            <div className="pe-boss-stat-val" style={{ color: '#7cf3ff' }}>{detailBoss.baseStats.res}</div>
                          </div>
                        </div>
                      </div>
                    )
                  )}

                  {/* 5. 官方背景档案 */}
                  {bossProfile?.description && (
                    <div className="pe-drawer-block">
                      <h4>官方背景档案</h4>
                      <p className="pe-boss-lore">{bossProfile.description}</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })(),
        document.body,
      ) : null)}

      {/* 右侧侧边抽屉：干员全量详情（Portal 至 body，层级最高，可叠加在盟约干员弹窗之上） */}
      {visible && detailOperator && (typeof document !== 'undefined' ? createPortal(
        <div
          className="pe-drawer-backdrop is-top"
          onClick={() => setDetailOperator(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`${detailOperator.name}干员详情`}
        >
          <div className="pe-drawer is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="pe-drawer-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                <OperatorAvatar name={detailOperator.name} size="sm" showName={false} showTier={false} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 16.5, color: '#f8fafc' }}>{detailOperator.name}</strong>
                    {detailOperator.isAssist ? (
                      <span className="pe-assist-badge">自选外援 · V / VI 阶编队位</span>
                    ) : (
                      <>
                        <span
                          className="pe-skill-chip"
                          style={{ color: TIER_COLORS[detailOperator.tier], borderColor: TIER_COLORS[detailOperator.tier] }}
                        >
                          {ROMAN_TIER[detailOperator.tier]} 阶
                        </span>
                        <span className="pe-cost-badge">◆ {detailOperator.price}费</span>
                        <span className="pe-skill-chip">模式默认 {detailOperator.skillIndex} 技</span>
                      </>
                    )}
                  </div>
                  <div className="pe-op-bonds" style={{ marginTop: 5 }}>
                    {detailOperator.bonds.map((b) => (
                      <button
                        key={b}
                        type="button"
                        className="pe-op-bond-chip"
                        onClick={() => {
                          setDetailOperator(null);
                          jumpToBondOperators(b);
                        }}
                      >
                        <CovenantEmblemSvg name={b} size={12} />
                        {b}
                      </button>
                    ))}
                    <span className={`pe-trigger-pill ${triggerToneClass(detailOperator.triggerKind)}`}>
                      {detailOperator.triggerLabel}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="pe-action-btn pe-close-btn"
                onClick={() => setDetailOperator(null)}
                aria-label="关闭干员详情"
              >
                <X size={14} /> 关闭
              </button>
            </div>

            <div className="pe-drawer-body">
              {detailOperator.isAssist ? (
                <div className="pe-drawer-block">
                  <h4>卫戍协议编队机制（自选外援）</h4>
                  <div className="pe-assist-banner">
                    <p style={{ margin: 0, lineHeight: 1.58 }}>
                      <RichEffectText text={detailOperator.normalDesc} />
                    </p>
                    <p className="pe-detail-note">
                      可于第 V / VI 阶自选外援槽位编入对局（非商店棋子，无卫戍专属普通/精锐词条质变；部署位：{detailOperator.elevation === 'high' ? '高台位' : detailOperator.elevation === 'both' ? '全地形位' : '地面位'}）。
                    </p>
                  </div>
                </div>
              ) : (
                <div className="pe-drawer-block">
                  <h4>卫戍协议专属效果（普通 / 精锐变化对比）</h4>
                  <div className="pe-grade-compare-grid">
                    <div className="pe-grade-box">
                      <div className="pe-grade-box-label">普通形态</div>
                      <div className="pe-detail-desc is-normal">
                        <RichEffectText text={detailOperator.normalDesc} />
                      </div>
                    </div>
                    <div className="pe-grade-box is-elite">
                      <div className="pe-grade-box-label is-elite">精锐形态（三连金卡）</div>
                      <div className="pe-detail-desc is-elite">
                        <RichEffectText text={detailOperator.eliteDesc} baselineText={detailOperator.normalDesc} />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {detailAbility ? (
                <>
                  {detailAbility.trait?.length > 0 && (() => {
                    const parsed = parseTraitDisplay(detailAbility.trait);
                    return (
                      <div className="pe-drawer-block">
                        <h4>职业特性</h4>
                        <div className="pe-detail-desc">
                          {parsed.branch && (
                            <span className="pe-skill-chip" style={{ marginRight: 6 }}>
                              {parsed.branch}
                            </span>
                          )}
                          <span>{parsed.main}</span>
                          {parsed.note && (
                            <div className="pe-detail-note">
                              {parsed.note}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {detailAbility.talents?.length > 0 && (
                    <div className="pe-drawer-block">
                      <h4>天赋与模组</h4>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {detailAbility.talents.map(([tName, stage, desc], idx) => (
                          <div key={`${tName}-${stage}-${idx}`} className="pe-talent-desc">
                            <strong style={{ color: '#7cf3ff' }}>{tName}</strong>
                            <span className="pe-skill-chip" style={{ margin: '0 6px' }}>{stage}</span>
                            <span style={{ color: '#d6dde8' }}>
                              <RichEffectText text={desc} />
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detailAbility.skills?.length > 0 && (
                    <div className="pe-drawer-block">
                      <h4>
                        {detailOperator.isAssist
                          ? '干员技能（1 / 2 / 3 技详情 · 按对局自选携带）'
                          : `干员技能（模式默认携带 ${detailOperator.skillIndex} 技）`}
                      </h4>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {detailAbility.skills.map((sk, idx) => {
                          const isDefault = !detailOperator.isAssist && idx + 1 === detailOperator.skillIndex;
                          const topLvl = sk.levels[sk.levels.length - 1];
                          return (
                            <div
                              key={sk.name}
                              className={`pe-skill-card${isDefault ? ' is-default' : ''}`}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                                <div>
                                  <strong className={`pe-skill-title${isDefault ? ' is-default' : ''}`}>
                                    {idx + 1}技 · {sk.name}
                                  </strong>
                                  {isDefault && <span className="pe-comp-badge" style={{ marginLeft: 6 }}>模式默认</span>}
                                </div>
                                <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{sk.type}</span>
                              </div>
                              {topLvl && (
                                <div className="pe-skill-desc">
                                  <span className="pe-skill-lvl-tag">[{topLvl[0]}]</span>
                                  <RichEffectText text={topLvl[1]} />
                                  <span className="pe-skill-cost">
                                    （初始 {topLvl[2]} / 消耗 {topLvl[3]} / 持续 {topLvl[4]}）
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : !abilities ? (
                <div className="pe-detail-desc is-muted">
                  正在载入干员完整技能与天赋数据…
                </div>
              ) : (
                <div className="pe-detail-desc is-muted">
                  该单位为卫戍协议专属单位，以上为其完整对局词条。
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      ) : null)}
    </div>
  );
});
