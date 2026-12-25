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
import {
  BookOpen,
  ChevronRight,
  Crown,
  Filter,
  Flame,
  Heart,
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
  getAllOperatorsByCovenant,
  BOSS_DIFF_LABELS,
  getBossEncounter,
  getBossWaveHp,
  parseStrategyMeta,
  toggleBondSelection,
  tokenizeRichEffect,
  type BondMatchMode,
  type OperatorPoolScope,
  type PactBoss,
  type PactCovenant,
  type PactOperator,
  type PactStrategy,
  type PactWeapon,
  type StrategyParsedMeta,
} from '../data/pactEncyclopedia';
import {
  TACTICAL_MAPS,
  TRANSFER_ITEM_RECIPES,
  type TransferItemRecipe,
} from '../data/strongholdData';
import enemyPortraitsJson from '../desktop/enemyPortraits.json';
import enemyPortraitsUrl from '../desktop/enemyPortraits.webp';
import { EquipIcon } from '../desktop/EquipIcon';
import { resolveOperatorAvatars } from '../data/prtsAvatars';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { CovenantEmblemSvg } from '../components/StrongholdSvgIcons';
import { normalizeBanOperatorName, type BanPickState } from '../utils/tacticalLogic';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { MobileDpsEstimator } from './MobileDpsEstimator';

type MobileRefTab = 'operators' | 'covenants' | 'weapons' | 'strategies' | 'bosses' | 'tools';
type ToolsSubView = 'enemies' | 'dps' | 'tactical';
type OperatorAbilityMap = typeof import('../components/referenceData').operatorAbilities;

let cachedAbilities: OperatorAbilityMap | null = null;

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

const PRIMARY_TABS: readonly {
  id: MobileRefTab;
  label: string;
  count?: number;
  Icon: React.ComponentType<{ size?: number }>;
}[] = [
  { id: 'operators', label: '干员', count: PACT_ALL_OPERATORS.length, Icon: Users },
  { id: 'covenants', label: '盟约', count: PACT_COVENANTS.length, Icon: BookOpen },
  { id: 'weapons', label: '装备', count: PACT_WEAPONS.length, Icon: Swords },
  { id: 'strategies', label: '策略', count: PACT_STRATEGIES.length, Icon: Flame },
  { id: 'bosses', label: '首领', count: PACT_BOSSES.length, Icon: Crown },
  { id: 'tools', label: '敌方/工具', Icon: Skull },
];

const CORE_COVENANTS = PACT_COVENANTS.filter((c) => c.kind === 'core');
const SUB_COVENANTS = PACT_COVENANTS.filter((c) => c.kind === 'sub');
const COVENANT_BY_NAME = new Map<string, PactCovenant>(PACT_COVENANTS.map((c) => [c.name, c]));
const ALL_OPS_BY_COVENANT = new Map<string, { shop: PactOperator[]; assist: PactOperator[]; all: PactOperator[] }>(
  PACT_COVENANTS.map((c) => [c.name, getAllOperatorsByCovenant(c.name)]),
);
const PARSED_STRATEGIES: readonly (PactStrategy & { parsed: StrategyParsedMeta })[] =
  PACT_STRATEGIES.map((s) => ({ ...s, parsed: parseStrategyMeta(s.effect) }));

const RECIPE_BY_WEAPON_NAME = new Map<string, TransferItemRecipe>(
  TRANSFER_ITEM_RECIPES.map((r) => [r.baseEquipmentName, r]),
);
const RECIPE_NAME_SET = new Set<string>(RECIPE_BY_WEAPON_NAME.keys());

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

const ENEMY_SPECIAL_TYPES = (() => {
  const counts = new Map<string, number>();
  for (const e of PACT_ENEMIES) {
    if (e.specialType) counts.set(e.specialType, (counts.get(e.specialType) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
})();

const NORMAL_BOSS_COUNT = PACT_BOSSES.filter((b) => !b.isHidden).length;
const HIDDEN_BOSS_COUNT = PACT_BOSSES.filter((b) => b.isHidden).length;

const enemySlotMap = new Map<string, number>(
  (enemyPortraitsJson.ids as string[]).map((id, idx) => [id, idx]),
);
const enemyPortraitRows = Math.ceil(enemyPortraitsJson.ids.length / enemyPortraitsJson.columns);

function formatWan(num: number): string {
  if (!num) return '—';
  if (num >= 10000) return `${(num / 10000).toFixed(num >= 100000 ? 1 : 2)}万`;
  return num.toLocaleString('zh-CN');
}

function triggerToneClass(triggerKind: string): string {
  if (triggerKind === '自选外援') return 'is-assist';
  if (triggerKind === '持续叠加') return 'is-stack-loop';
  if (triggerKind === '单次叠加') return 'is-stack-once';
  if (triggerKind === '作战能力') return 'is-combat';
  return 'is-prep';
}

function resolveAbility(abilities: OperatorAbilityMap | null, name: string) {
  if (!abilities) return null;
  return abilities[name] || abilities[name.replace(/[“”"'‘’]/g, '')] || null;
}

function syncRefScrollFade(el: HTMLElement | null) {
  if (!el) return;
  const maxScroll = el.scrollWidth - el.clientWidth;
  if (maxScroll <= 2) {
    el.removeAttribute('data-fade-left');
    el.removeAttribute('data-fade-right');
    return;
  }
  if (el.scrollLeft > 4) el.setAttribute('data-fade-left', 'true');
  else el.removeAttribute('data-fade-left');
  if (el.scrollLeft < maxScroll - 4) el.setAttribute('data-fade-right', 'true');
  else el.removeAttribute('data-fade-right');
}

function revealRefActiveItem(el: HTMLElement | null) {
  if (!el) return;
  if (el.scrollWidth > el.clientWidth + 2) {
    const active = el.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"], .is-active');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }
  syncRefScrollFade(el);
}

const KeepAlivePanel = React.memo(
  function KeepAlivePanel({
    active,
    children,
  }: {
    active: boolean;
    children: React.ReactNode;
  }) {
    return (
      <div className="m-ref-panel" hidden={!active}>
        {children}
      </div>
    );
  },
  (prev, next) => !prev.active && !next.active,
);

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
        if (tok.kind === 'timing') return <span key={i} className="m-ref-rt-timing">{tok.value}</span>;
        if (tok.kind === 'bond') return <span key={i} className="m-ref-rt-bond">{tok.value}</span>;
        if (tok.kind === 'number-diff') return <span key={i} className="m-ref-rt-num-diff">{tok.value}</span>;
        if (tok.kind === 'number') return <span key={i} className="m-ref-rt-num">{tok.value}</span>;
        return <React.Fragment key={i}>{tok.value}</React.Fragment>;
      })}
    </>
  );
});

const EnemyPortraitBadge = React.memo(function EnemyPortraitBadge({
  id,
  size = 34,
}: {
  id?: string;
  size?: number;
}) {
  if (!id) return null;
  const slot = enemySlotMap.get(id) ?? enemySlotMap.get(id.replace(/_[23]$/, ''));
  if (slot === undefined) {
    return (
      <span className="m-ref-portrait-fallback" style={{ width: size, height: size }} aria-hidden="true">
        <Skull size={Math.round(size * 0.52)} />
      </span>
    );
  }
  const col = slot % enemyPortraitsJson.columns;
  const row = Math.floor(slot / enemyPortraitsJson.columns);
  return (
    <span
      className="m-enemy-icon"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        backgroundImage: `url(${enemyPortraitsUrl})`,
        backgroundSize: `${enemyPortraitsJson.columns * 100}% ${enemyPortraitRows * 100}%`,
        backgroundPosition: `${(col * 100) / (enemyPortraitsJson.columns - 1)}% ${(row * 100) / (enemyPortraitRows - 1)}%`,
      }}
    />
  );
});

const OpMiniPortrait = React.memo(function OpMiniPortrait({
  name,
  size = 20,
}: {
  name: string;
  size?: number;
}) {
  const item = resolveOperatorAvatars(name)[0];
  const src = item?.avatarUrl || item?.remoteAvatarUrl;
  if (!src) {
    return (
      <span className="m-ref-mini-fallback" style={{ width: size, height: size }}>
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
      referrerPolicy="no-referrer"
      className="m-ref-mini-img"
      style={{ width: size, height: size }}
    />
  );
});

const OpSquarePortrait = React.memo(function OpSquarePortrait({
  name,
  tierColor,
  size = 48,
}: {
  name: string;
  tierColor: string;
  size?: number;
}) {
  const item = resolveOperatorAvatars(name)[0];
  const primary = item?.avatarUrl || item?.remoteAvatarUrl || null;
  const fallback =
    item?.avatarUrl && item?.remoteAvatarUrl && item.remoteAvatarUrl !== item.avatarUrl
      ? item.remoteAvatarUrl
      : null;
  const [failedStage, setFailedStage] = useState(0);
  const src = failedStage === 0 ? primary : failedStage === 1 ? fallback : null;

  if (!src) {
    return (
      <span
        className="m-ref-op-portrait-fallback"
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
      className="m-ref-op-portrait"
      style={{ width: size, height: size, '--tier-color': tierColor } as React.CSSProperties}
      onError={() => setFailedStage((s) => s + 1)}
    />
  );
});

const MobileOperatorCard = React.memo(function MobileOperatorCard({
  op,
  elite,
  isBannedOp = false,
  isUnownedOp = false,
  bannedSet,
  selectedBondSet,
  onSetElite,
  onToggleBond,
  onOpenDetail,
}: {
  op: PactOperator;
  elite: boolean;
  isBannedOp?: boolean;
  isUnownedOp?: boolean;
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
      className={`m-ref-op-card ${!isAssist && elite ? 'is-elite' : ''} ${isAssist ? 'is-assist' : ''} ${isBannedOp ? 'is-banned-op' : isUnownedOp ? 'is-unowned-op' : ''}`}
      data-assist={isAssist ? 'true' : undefined}
      data-banned={isBannedOp ? 'true' : undefined}
      data-unowned={isUnownedOp && !isBannedOp ? 'true' : undefined}
      onClick={() => onOpenDetail(op)}
    >
      <div className="m-ref-op-avatar-box">
        <OpSquarePortrait name={op.name} tierColor={tierColor} size={48} />
        <span
          className={`m-ref-tier-tag ${isAssist ? 'is-assist' : ''}`}
          style={{ '--tier-color': tierColor } as React.CSSProperties}
        >
          {isAssist ? 'V/VI' : ROMAN_TIER[op.tier]}
        </span>
      </div>

      <div className="m-ref-op-body">
        <div className="m-ref-op-top">
          <div className="m-ref-op-name-row">
            <strong className="m-ref-op-name">{op.name}</strong>
            {isBannedOp && <span className="m-ref-mini-chip is-danger">已禁</span>}
            {!isBannedOp && isUnownedOp && <span className="m-ref-mini-chip is-unowned">未拥有</span>}
            {isAssist && <span className="m-ref-assist-badge">外援</span>}
            <span className={`m-ref-trigger-pill ${triggerToneClass(op.triggerKind)}`}>
              <Sparkles size={10} />
              <span>{op.triggerLabel}</span>
            </span>
          </div>
          {isAssist ? (
            <span className="m-ref-assist-slot">V/VI编队</span>
          ) : (
            <div
              className="m-ref-grade-toggle"
              role="group"
              aria-label={`${op.name}普通或精锐切换`}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className={!elite ? 'is-active' : ''}
                onClick={() => onSetElite(op.id, false)}
              >
                普通
              </button>
              <button
                type="button"
                className={`is-elite ${elite ? 'is-active' : ''}`}
                onClick={() => onSetElite(op.id, true)}
              >
                精锐
              </button>
            </div>
          )}
        </div>

        <div className="m-ref-bond-row" onClick={(e) => e.stopPropagation()}>
          {op.bonds.map((b) => (
            <button
              key={b}
              type="button"
              className={`m-ref-bond-chip ${selectedBondSet.has(b) ? 'is-selected' : ''} ${bannedSet.has(b) ? 'is-banned' : ''}`}
              onClick={() => onToggleBond(b)}
            >
              <CovenantEmblemSvg name={b} size={12} />
              <span>{b}</span>
            </button>
          ))}
          <span className="m-ref-op-more">
            档案 <ChevronRight size={11} />
          </span>
        </div>

        <p className="m-ref-desc">
          <RichEffectText
            text={desc || '暂无词条描述'}
            baselineText={!isAssist && elite ? op.normalDesc : undefined}
          />
        </p>
      </div>
    </article>
  );
});

const MobileCovenantCard = React.memo(function MobileCovenantCard({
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
    <article className={`m-ref-cov-card ${c.kind === 'core' ? 'is-core' : 'is-sub'} ${banned ? 'is-banned' : ''}`}>
      <div className="m-ref-cov-head">
        <div className="m-ref-cov-title-wrap">
          <CovenantEmblemSvg name={c.name} size={20} />
          <strong className="m-ref-cov-title">{c.name}</strong>
          <span className="m-ref-mini-chip">
            {c.kind === 'core' ? '核心' : '附加'} · {c.activeCount}人
          </span>
          {c.isActiveInDeck && <span className="m-ref-mini-chip is-cyan">备战区生效</span>}
          {banned && <span className="m-ref-mini-chip is-danger">本局受限</span>}
        </div>
        {group.all.length > 0 ? (
          <button
            type="button"
            className="m-ref-cov-ops-btn"
            onClick={() => onOpenCovenantOps(c)}
          >
            查看 {group.shop.length}
            {group.assist.length > 0 ? `+${group.assist.length}外援` : ''} 名干员
            <ChevronRight size={12} />
          </button>
        ) : (
          <span className="m-ref-mini-chip">装备/策略触发</span>
        )}
      </div>

      <div className="m-ref-cov-sections">
        {sections.map((sec, idx) => (
          <div
            key={idx}
            className={`m-ref-cov-sec ${sec.kind === 'full' ? 'is-full' : sec.kind === 'milestone' ? 'is-milestone' : ''}`}
          >
            <span className="m-ref-cov-sec-tag">{sec.tag}</span>
            <div className="m-ref-cov-sec-text">
              <RichEffectText text={sec.text} />
            </div>
          </div>
        ))}
      </div>
    </article>
  );
});

const MobileWeaponCard = React.memo(function MobileWeaponCard({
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
    <article className={`m-ref-item-card ${w.giveBond ? 'is-transfer' : ''}`}>
      <div className="m-ref-weapon-top">
        <EquipIcon trapId={w.trapId} name={w.name} size={38} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="m-ref-weapon-title-row">
            <strong>{w.name}</strong>
            <span className="m-ref-cost-badge">◆ {w.price}费</span>
          </div>
          <div className="m-ref-weapon-meta-row">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span className="m-ref-mini-chip">{ROMAN_TIER[w.tier]}阶</span>
              {w.giveBond && (
                <button
                  type="button"
                  className={`m-ref-bond-chip ${activeWeaponBond === w.giveBond ? 'is-selected' : ''}`}
                  onClick={() => onSelectWeaponBond(activeWeaponBond === w.giveBond ? '全部' : w.giveBond)}
                >
                  <CovenantEmblemSvg name={w.giveBond} size={11} />
                  <span>转职 · {w.giveBond}</span>
                </button>
              )}
              {w.hideInShop && <span className="m-ref-mini-chip">特殊获取</span>}
            </div>
            {w.eliteDesc && (
              <div className="m-ref-grade-toggle">
                <button
                  type="button"
                  className={!showElite ? 'is-active' : ''}
                  onClick={() => onSetWeaponElite(w.id, false)}
                >
                  普通
                </button>
                <button
                  type="button"
                  className={`is-elite ${showElite ? 'is-active' : ''}`}
                  onClick={() => onSetWeaponElite(w.id, true)}
                >
                  进阶
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="m-ref-desc">
        <RichEffectText
          text={showElite && w.eliteDesc ? w.eliteDesc : w.normalDesc}
          baselineText={showElite && w.eliteDesc ? w.normalDesc : undefined}
        />
      </p>

      {recipe && (
        <div className="m-ref-weapon-recipe">
          {recipe.freeSourceOperators.length > 0 && (
            <div>
              <span className="m-muted">免费产出：</span>
              <strong style={{ color: '#7cf3ff' }}>{recipe.freeSourceOperators.join('、')}</strong>
            </div>
          )}
          {recipe.bestRecipients.length > 0 && (
            <div className="m-ref-recipe-recips">
              <span className="m-muted">推荐佩戴：</span>
              {recipe.bestRecipients.map((rName) => (
                <span key={rName} className="m-ref-recipe-op">
                  <OpMiniPortrait name={rName} size={16} />
                  {rName}
                </span>
              ))}
            </div>
          )}
          <div className="m-ref-recipe-note">{recipe.tacticalNote}</div>
        </div>
      )}
    </article>
  );
});

const MobileStrategyCard = React.memo(function MobileStrategyCard({
  s,
  onOpenCovenantByName,
}: {
  s: PactStrategy & { parsed: StrategyParsedMeta };
  onOpenCovenantByName: (bondName: string) => void;
}) {
  return (
    <article className="m-ref-strat-card">
      {s.image ? (
        <img
          src={s.image.startsWith('/') ? `.${s.image}` : s.image}
          alt={`${s.name}·${s.title}`}
          width={52}
          height={52}
          className="m-ref-strat-img"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <div className="m-ref-strat-img" />
      )}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div className="m-ref-strat-head">
          <div className="m-ref-strat-title-wrap">
            <strong>{s.title}</strong>
            <span>{s.name}</span>
          </div>
          <span className="m-ref-strat-hp">
            <Heart size={11} />
            {s.hp}
          </span>
        </div>

        <div className="m-ref-bond-row">
          <span className={`m-ref-strat-kind ${s.parsed.actionKind === 'passive' ? 'is-passive' : 'is-active'}`}>
            {s.parsed.actionBadge}
          </span>
          {s.parsed.unlockNote && <span className="m-ref-mini-chip">{s.parsed.unlockNote}</span>}
          {s.relateBonds.map((b) => (
            <button
              key={b}
              type="button"
              className="m-ref-bond-chip"
              onClick={() => onOpenCovenantByName(b)}
            >
              <CovenantEmblemSvg name={b} size={11} />
              <span>{b}</span>
            </button>
          ))}
        </div>

        <p className="m-ref-desc">
          <RichEffectText text={s.parsed.body} />
        </p>

        {s.parsed.subNotes.map((note, idx) => (
          <div key={idx} className="m-ref-strat-subnote">
            <RichEffectText text={note} />
          </div>
        ))}
      </div>
    </article>
  );
});

const MobileBossCard = React.memo(function MobileBossCard({
  b,
  bossDiff,
  onSelectBoss,
}: {
  b: PactBoss;
  bossDiff: keyof PactBoss['hpByMode'];
  onSelectBoss: (boss: PactBoss) => void;
}) {
  const wave = getBossEncounter(b)?.rounds[b.isHidden ? 15 : 14];
  const modeHp = b.hpByMode[bossDiff] || b.baseStats?.hp || 0;
  const atk = wave ? Math.round(wave.stats[1]) : b.baseStats?.atk ?? null;
  const def = wave ? Math.round(wave.stats[2]) : b.baseStats?.def ?? null;
  const res = wave ? Math.round(wave.stats[3]) : b.baseStats?.res ?? null;

  return (
    <article
      className={`m-ref-boss-card ${b.isHidden ? 'is-hidden' : ''}`}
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
      <div className="m-ref-boss-head">
        <EnemyPortraitBadge id={b.enemyId} size={42} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>{b.name}</strong>
            <span className={b.isHidden ? 'm-ref-boss-tag is-hidden' : 'm-ref-boss-tag'}>
              {b.isHidden ? '隐秘 R15' : '常规 R14'}
            </span>
          </div>
          <div className="m-ref-boss-sub">
            {wave && wave.attendants.length > 0
              ? `随行：${wave.attendants.map(([aName]) => aName).slice(0, 3).join(' / ')}`
              : '点击查看全难度血量与档案'}
          </div>
        </div>
        <ChevronRight size={14} style={{ opacity: 0.65, flexShrink: 0 }} />
      </div>

      <div className="m-ref-stat-4">
        <div><span>{b.hpByMode[bossDiff] ? '当前血量' : '基础血量'}</span><b style={{ color: '#ff7a72' }}>{formatWan(modeHp)}</b></div>
        <div><span>基础攻击</span><b>{atk ?? '—'}</b></div>
        <div><span>防御</span><b style={{ color: '#fbbf24' }}>{def ?? '—'}</b></div>
        <div><span>法抗</span><b style={{ color: '#7cf3ff' }}>{res ?? '—'}</b></div>
      </div>
    </article>
  );
});

export const MobileReference = React.memo(function MobileReference({
  bans,
  unownedOperators,
  onOpenImage,
}: {
  bans?: BanPickState;
  unownedOperators?: readonly string[];
  onOpenImage: (url: string, title: string) => void;
}) {
  const bannedCovenants = useMemo(() => bans?.bannedCovenants ?? [], [bans?.bannedCovenants]);
  const bannedSet = useMemo(() => new Set(bannedCovenants), [bannedCovenants]);
  const bannedOperators = useMemo(() => bans?.bannedOperators ?? [], [bans?.bannedOperators]);
  const bannedOpNormSet = useMemo(
    () => new Set(bannedOperators.map(normalizeBanOperatorName).filter(Boolean)),
    [bannedOperators],
  );
  const unownedOpNormSet = useMemo(
    () => new Set((unownedOperators ?? []).map(normalizeBanOperatorName).filter(Boolean)),
    [unownedOperators],
  );

  const [activeTab, setActiveTab] = useState<MobileRefTab>('operators');
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<MobileRefTab>>(
    () => new Set<MobileRefTab>(['operators']),
  );
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const hubRootRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLElement>(null);

  // Lazy-load operatorAbilities without static dependency in first-screen modules
  const [abilities, setAbilities] = useState<OperatorAbilityMap | null>(() => cachedAbilities);

  // Operators state
  const [poolFilter, setPoolFilter] = useState<OperatorPoolScope>('all');
  const [bondMatchMode, setBondMatchMode] = useState<BondMatchMode>('single');
  const [selectedBonds, setSelectedBonds] = useState<string[]>([]);
  const [tierFilter, setTierFilter] = useState<number | 'all'>('all');
  const [triggerFilter, setTriggerFilter] = useState<string>('全部');
  const [excludeBannedOps, setExcludeBannedOps] = useState(false);
  const [sortBy, setSortBy] = useState<'tier' | 'name'>('tier');
  const [globalElite, setGlobalElite] = useState(false);
  const [cardEliteMap, setCardEliteMap] = useState<Record<string, boolean>>({});
  const [opLimit, setOpLimit] = useState(28);
  const opLoadMoreRef = useRef<HTMLDivElement>(null);

  // Covenants state
  const [covScope, setCovScope] = useState<'all' | 'core' | 'sub'>('all');

  // Weapons state
  const [weaponScope, setWeaponScope] = useState<'all' | 'transfer' | 'recipe' | 'upgradable'>('all');
  const [weaponTier, setWeaponTier] = useState<number | 'all'>('all');
  const [weaponBond, setWeaponBond] = useState<string>('全部');
  const [excludeBannedWeapons, setExcludeBannedWeapons] = useState(false);
  const [globalWeaponElite, setGlobalWeaponElite] = useState(false);
  const [weaponEliteMap, setWeaponEliteMap] = useState<Record<string, boolean>>({});

  // Strategies state
  const [stratScope, setStratScope] = useState<'all' | 'passive' | 'active' | 'bond'>('all');
  const [stratBond, setStratBond] = useState<string>('全部');

  // Bosses state
  const [bossDiff, setBossDiff] = useState<keyof PactBoss['hpByMode']>('abyss');
  const [bossVisibility, setBossVisibility] = useState<'all' | 'normal' | 'hidden'>('all');

  // Tools sub-tabs state (enemies / dps / tactical)
  const [toolsSubView, setToolsSubView] = useState<ToolsSubView>('enemies');
  const [enemyScope, setEnemyScope] = useState<string>('all');
  const [enemySort, setEnemySort] = useState<'hp' | 'atk' | 'def' | 'res'>('hp');
  const [enemyLimit, setEnemyLimit] = useState(50);

  // 2D tactical board state
  const [mapId, setMapId] = useState(TACTICAL_MAPS[0].id);
  const [isBossStage, setIsBossStage] = useState(true);
  const [selectedPlacementId, setSelectedPlacementId] = useState<string | null>(null);

  // Modals / Sheets
  const [bondDrawerTarget, setBondDrawerTarget] = useState<null | 'operators' | 'weapons' | 'strategies'>(null);
  const [covenantModal, setCovenantModal] = useState<PactCovenant | null>(null);
  const [detailOperator, setDetailOperator] = useState<PactOperator | null>(null);
  const [detailSkillIdx, setDetailSkillIdx] = useState(0);
  const [detailBoss, setDetailBoss] = useState<PactBoss | null>(null);

  useEscapeLayer(Boolean(bondDrawerTarget), ESCAPE_PRIORITY.MODAL, () => setBondDrawerTarget(null));
  useEscapeLayer(Boolean(covenantModal), ESCAPE_PRIORITY.MODAL, () => setCovenantModal(null));
  useEscapeLayer(Boolean(detailBoss), ESCAPE_PRIORITY.MODAL, () => setDetailBoss(null));
  useEscapeLayer(Boolean(detailOperator), ESCAPE_PRIORITY.MODAL + 10, () => setDetailOperator(null));

  useEffect(() => {
    if (abilities) return;
    if (!visitedTabs.has('operators') && !detailOperator) return;
    let alive = true;
    void import('../components/referenceData')
      .then((mod) => {
        cachedAbilities = mod.operatorAbilities;
        if (alive) setAbilities(mod.operatorAbilities);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [abilities, visitedTabs, detailOperator]);

  useEffect(() => {
    if (!detailOperator) return;
    setDetailSkillIdx(Math.max(0, (detailOperator.skillIndex || 1) - 1));
  }, [detailOperator]);

  useEffect(() => {
    const syncAll = (revealActive: boolean) => {
      if (revealActive) revealRefActiveItem(tabStripRef.current);
      else syncRefScrollFade(tabStripRef.current);
      const root = hubRootRef.current;
      if (!root) return;
      root.querySelectorAll<HTMLElement>('.m-ref-scroll-pills').forEach((strip) => {
        if (strip.offsetParent === null) return;
        if (revealActive) revealRefActiveItem(strip);
        else syncRefScrollFade(strip);
      });
    };
    const raf = requestAnimationFrame(() => syncAll(true));
    const onResize = () => syncAll(false);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [activeTab, poolFilter, tierFilter, triggerFilter, weaponScope, weaponTier, bossDiff, toolsSubView, enemyScope, mapId]);

  const switchTab = useCallback((nextTab: MobileRefTab) => {
    setActiveTab(nextTab);
    setVisitedTabs((prev) => {
      if (prev.has(nextTab)) return prev;
      const next = new Set(prev);
      next.add(nextTab);
      return next;
    });
  }, []);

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

  const toggleBond = useCallback(
    (bondName: string) => {
      setSelectedBonds((prev) => toggleBondSelection(prev, bondName, bondMatchMode));
    },
    [bondMatchMode],
  );

  const jumpToBondOperators = useCallback(
    (bondName: string) => {
      setCovenantModal(null);
      setDetailOperator(null);
      setBondDrawerTarget(null);
      switchTab('operators');
      startTransition(() => {
        setSelectedBonds([bondName]);
        setBondMatchMode('single');
        setPoolFilter('all');
        setTierFilter('all');
        setTriggerFilter('全部');
        setQuery('');
      });
    },
    [switchTab],
  );

  const selectedBondSet = useMemo(() => new Set(selectedBonds), [selectedBonds]);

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
    if (!excludeBannedOps || bannedOpNormSet.size === 0) return base;
    return base.filter((op) => !bannedOpNormSet.has(normalizeBanOperatorName(op.name)));
  }, [
    selectedBonds,
    bondMatchMode,
    poolFilter,
    deferredQuery,
    triggerFilter,
    tierFilter,
    excludeBannedOps,
    bannedCovenants,
    bannedOpNormSet,
    sortBy,
  ]);

  useEffect(() => {
    setOpLimit(28);
  }, [selectedBonds, bondMatchMode, poolFilter, deferredQuery, triggerFilter, tierFilter, excludeBannedOps, sortBy]);

  const visibleOperators = useMemo(
    () => (opLimit < filteredOperators.length ? filteredOperators.slice(0, opLimit) : filteredOperators),
    [filteredOperators, opLimit],
  );
  const hasMoreOps = visibleOperators.length < filteredOperators.length;

  useEffect(() => {
    if (!hasMoreOps || activeTab !== 'operators' || typeof IntersectionObserver === 'undefined') return;
    const el = opLoadMoreRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setOpLimit((n) => n + 28);
      },
      { rootMargin: '240px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMoreOps, activeTab, visibleOperators.length]);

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
            : `${totalCount} 名 · 按自身势力计入盟约`,
        color: '#22d3ee',
        isAssistGroup: true,
        items: assistItems,
      });
    }
    return groups;
  }, [visibleOperators, filteredOperators, sortBy]);

  const filteredCovenants = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return PACT_COVENANTS.filter((c) => {
      if (covScope !== 'all' && c.kind !== covScope) return false;
      if (q && !`${c.name} ${c.formula} ${c.officialDesc}`.toLowerCase().includes(q)) return false;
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

  const filteredWeapons = useMemo(
    () =>
      filterPactWeapons(PACT_WEAPONS, {
        query: deferredQuery,
        scope: weaponScope,
        tier: weaponTier,
        bond: weaponBond,
        recipeNames: RECIPE_NAME_SET,
        excludeBanned: excludeBannedWeapons,
        bannedCovenants,
      }),
    [deferredQuery, weaponScope, weaponTier, weaponBond, excludeBannedWeapons, bannedCovenants],
  );

  const groupedWeaponsByTier = useMemo(() => {
    const groups: { tier: number; items: PactWeapon[] }[] = [];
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
    () => filterPactEnemies(PACT_ENEMIES, { query: deferredQuery, scope: enemyScope, sortBy: enemySort }),
    [deferredQuery, enemyScope, enemySort],
  );

  const setOpElite = useCallback((id: string, elite: boolean) => {
    setCardEliteMap((prev) => ({ ...prev, [id]: elite }));
  }, []);

  const setAllOpElite = useCallback((elite: boolean) => {
    startTransition(() => {
      setGlobalElite(elite);
      setCardEliteMap({});
    });
  }, []);

  const isOpElite = (id: string) =>
    Object.prototype.hasOwnProperty.call(cardEliteMap, id) ? cardEliteMap[id] : globalElite;

  const setWeaponElite = useCallback((id: string, elite: boolean) => {
    setWeaponEliteMap((prev) => ({ ...prev, [id]: elite }));
  }, []);

  const setAllWeaponElite = useCallback((elite: boolean) => {
    startTransition(() => {
      setGlobalWeaponElite(elite);
      setWeaponEliteMap({});
    });
  }, []);

  const isWeaponElite = (id: string) =>
    Object.prototype.hasOwnProperty.call(weaponEliteMap, id) ? weaponEliteMap[id] : globalWeaponElite;

  const openCovenantOpsByName = useCallback(
    (bondName: string) => {
      const cov = COVENANT_BY_NAME.get(bondName);
      if (cov) setCovenantModal(cov);
      else jumpToBondOperators(bondName);
    },
    [jumpToBondOperators],
  );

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

  const detailAbility = detailOperator ? resolveAbility(abilities, detailOperator.name) : null;
  const detailSkills = detailAbility?.skills ?? [];
  const activeSkill = detailSkills[Math.min(detailSkillIdx, Math.max(0, detailSkills.length - 1))] ?? null;

  const detailBossEnc = detailBoss && getBossEncounter(detailBoss);

  const tacticalMap = TACTICAL_MAPS.find((m) => m.id === mapId) ?? TACTICAL_MAPS[0];
  const tacticalLayout = isBossStage ? tacticalMap.bossStage : tacticalMap.midStage;
  const selectedPlacement = tacticalLayout.placements.find((p) => p.id === selectedPlacementId) ?? null;

  const searchPlaceholder =
    activeTab === 'operators'
      ? '搜干员 / 拼音 / 黑话(ff0·ew·奶羊)…'
      : activeTab === 'covenants'
        ? '搜盟约名称 / 激活人数 / 词条…'
        : activeTab === 'weapons'
          ? '搜装备 / 转职盟约 / 词条…'
          : activeTab === 'strategies'
            ? '搜策略家 / 称号 / 效果…'
            : activeTab === 'bosses'
              ? '搜首领名称 / 编号…'
              : '搜敌方名称 / 特性标签…';

  return (
    <div ref={hubRootRef} className="m-reference m-ref-hub">
      {/* 吸顶搜索与 6 大主分类导航 */}
      <div className="m-ref-sticky-head">
        <div className="m-ref-search-bar">
          <Search size={14} className="m-ref-search-icon" />
          <input
            ref={searchInputRef}
            type="search"
            className="m-ref-search-input"
            aria-label="全局检索战术图鉴"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
          />
          {query && (
            <button
              type="button"
              className="m-ref-search-clear"
              aria-label="清空搜索"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <nav
          ref={tabStripRef}
          className="m-ref-tab-strip m-scroll-fade"
          role="tablist"
          aria-label="随行战术图鉴分类"
          onScroll={(e) => syncRefScrollFade(e.currentTarget)}
        >
          {PRIMARY_TABS.map(({ id, label, count, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              className="m-ref-tab-btn"
              onClick={() => switchTab(id)}
            >
              <Icon size={13} />
              <span>{label}</span>
              {count !== undefined && <em className="m-ref-tab-cnt">{count}</em>}
            </button>
          ))}
        </nav>
      </div>

      {/* 1. 干员图鉴（211 全量：144 棋池 + 67 自选外援） */}
      {visitedTabs.has('operators') && (
        <KeepAlivePanel active={activeTab === 'operators'}>
          <div className="m-ref-controls">
            {/* 第一行：干员池 + 盟约匹配模式 */}
            <div className="m-ref-seg-row">
              <div className="m-ref-seg" role="group" aria-label="按干员来源筛选">
                <button
                  type="button"
                  className={poolFilter === 'all' ? 'is-active' : ''}
                  onClick={() => handleChangePool('all')}
                >
                  全部 {PACT_ALL_OPERATORS.length}
                </button>
                <button
                  type="button"
                  className={poolFilter === 'shop' ? 'is-active is-cyan' : ''}
                  onClick={() => handleChangePool('shop')}
                >
                  棋池 {PACT_OPERATORS.length}
                </button>
                <button
                  type="button"
                  className={poolFilter === 'assist' ? 'is-active is-assist' : ''}
                  onClick={() => handleChangePool('assist')}
                >
                  外援 {PACT_ASSIST_OPERATORS.length}
                </button>
              </div>

              <div className="m-ref-seg" role="group" aria-label="盟约匹配模式">
                <button
                  type="button"
                  className={bondMatchMode === 'single' ? 'is-active' : ''}
                  onClick={() => handleChangeBondMatchMode('single')}
                >
                  单选
                </button>
                <button
                  type="button"
                  className={bondMatchMode === 'and' ? 'is-active is-cyan' : ''}
                  onClick={() => handleChangeBondMatchMode('and')}
                >
                  同时具备
                </button>
                <button
                  type="button"
                  className={bondMatchMode === 'or' ? 'is-active is-cyan' : ''}
                  onClick={() => handleChangeBondMatchMode('or')}
                >
                  任一
                </button>
              </div>
            </div>

            {/* 第二行：图文盟约筛选触发 + 结果数 + 排序 + 全普通/精锐 */}
            <div className="m-ref-filter-row">
              <button
                type="button"
                className={`m-ref-filter-trigger ${selectedBonds.length > 0 ? 'is-active' : ''}`}
                onClick={() => setBondDrawerTarget('operators')}
              >
                {selectedBonds.length > 0 ? (
                  <CovenantEmblemSvg name={selectedBonds[0]} size={14} />
                ) : (
                  <Filter size={13} />
                )}
                <span>
                  {selectedBonds.length > 0
                    ? `盟约: ${selectedBonds.join(' · ')}`
                    : '盟约筛选'}
                </span>
              </button>
              {selectedBonds.length > 0 && (
                <button
                  type="button"
                  className="m-ref-clear-chip"
                  aria-label="清空已选盟约"
                  onClick={() => setSelectedBonds([])}
                >
                  <X size={12} />
                </button>
              )}

              <span className="m-ref-count-inline">
                <b>{filteredOperators.length}</b> 名
              </span>

              <div className="m-ref-seg is-compact" style={{ marginLeft: 'auto' }}>
                <button
                  type="button"
                  className={sortBy === 'tier' ? 'is-active' : ''}
                  onClick={() => startTransition(() => setSortBy('tier'))}
                >
                  按阶
                </button>
                <button
                  type="button"
                  className={sortBy === 'name' ? 'is-active' : ''}
                  onClick={() => startTransition(() => setSortBy('name'))}
                >
                  名称
                </button>
              </div>

              {poolFilter !== 'assist' && (
                <div className="m-ref-seg is-compact">
                  <button
                    type="button"
                    className={!globalElite ? 'is-active' : ''}
                    onClick={() => setAllOpElite(false)}
                  >
                    普通
                  </button>
                  <button
                    type="button"
                    className={globalElite ? 'is-active is-gold' : ''}
                    onClick={() => setAllOpElite(true)}
                  >
                    ★精锐
                  </button>
                </div>
              )}
            </div>

            {/* 已选盟约快速移除胶囊 */}
            {selectedBonds.length > 0 && (
              <div className="m-ref-selected-bonds">
                {selectedBonds.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className="m-ref-bond-chip is-selected"
                    onClick={() => toggleBond(b)}
                  >
                    <CovenantEmblemSvg name={b} size={12} />
                    <span>{b}</span>
                    <X size={11} />
                  </button>
                ))}
              </div>
            )}

            {/* 第三行：等阶 + 实局受限排除，窄屏自然折行防右贴边裁切 */}
            <div className="m-ref-scroll-pills is-wrap-pair">
              <div className="m-ref-seg is-compact" role="group" aria-label="按等阶筛选">
                <button
                  type="button"
                  className={tierFilter === 'all' ? 'is-active' : ''}
                  onClick={() => startTransition(() => setTierFilter('all'))}
                >
                  全阶
                </button>
                {(poolFilter === 'assist' ? [5, 6] : [1, 2, 3, 4, 5, 6]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={tierFilter === t ? 'is-active' : ''}
                    onClick={() => startTransition(() => setTierFilter(t))}
                  >
                    {ROMAN_TIER[t]}
                  </button>
                ))}
              </div>

              {(bannedCovenants.length > 0 || bannedOperators.length > 0) && (
                <button
                  type="button"
                  className={`m-ref-ban-toggle ${excludeBannedOps ? 'is-active' : ''}`}
                  aria-pressed={excludeBannedOps}
                  onClick={() => setExcludeBannedOps((v) => !v)}
                >
                  排除本局已禁 (
                  {bannedCovenants.length > 0 && bannedOperators.length > 0
                    ? `${bannedCovenants.length}盟/${bannedOperators.length}干`
                    : bannedCovenants.length > 0
                      ? `${bannedCovenants.length}盟`
                      : `${bannedOperators.length}干`}
                  )
                </button>
              )}
            </div>

            <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
              {poolFilter !== 'assist' ? (
                <div className="m-ref-seg is-compact" role="group" aria-label="按机制筛选">
                  {['全部', '持续叠加', '单次叠加', '作战能力', '整备能力'].map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={triggerFilter === kind ? 'is-active is-cyan' : ''}
                      onClick={() => startTransition(() => setTriggerFilter(kind))}
                    >
                      {kind}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="m-ref-assist-hint">V/VI 阶编队位 · 按自身势力计入盟约</span>
              )}
            </div>
          </div>

          {filteredOperators.length === 0 ? (
            <div className="m-ref-empty">
              未找到符合条件的干员，可切换「任一」匹配、清空盟约或修改搜索关键词。
            </div>
          ) : groupedOperatorsByTier ? (
            groupedOperatorsByTier.map((group) => (
              <section key={group.key} className="m-ref-tier-sec">
                <header
                  className={`m-ref-tier-head ${group.isAssistGroup ? 'is-assist' : ''}`}
                  style={{ '--tier-color': group.color } as React.CSSProperties}
                >
                  <strong>{group.title}</strong>
                  <span>{group.sub}</span>
                </header>
                <div className="m-ref-op-list">
                  {group.items.map((op) => (
                    <MobileOperatorCard
                      key={op.id}
                      op={op}
                      elite={isOpElite(op.id)}
                      isBannedOp={bannedOpNormSet.has(normalizeBanOperatorName(op.name))}
                      isUnownedOp={unownedOpNormSet.has(normalizeBanOperatorName(op.name))}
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
            <div className="m-ref-op-list">
              {visibleOperators.map((op) => (
                <MobileOperatorCard
                  key={op.id}
                  op={op}
                  elite={isOpElite(op.id)}
                  isBannedOp={bannedOpNormSet.has(normalizeBanOperatorName(op.name))}
                  isUnownedOp={unownedOpNormSet.has(normalizeBanOperatorName(op.name))}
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
            <div ref={opLoadMoreRef} className="m-ref-loadmore">
              <button type="button" className="m-secondary" onClick={() => setOpLimit((n) => n + 28)}>
                加载更多（已显示 {visibleOperators.length} / {filteredOperators.length}）
              </button>
              <button
                type="button"
                className="m-secondary"
                onClick={() => setOpLimit(filteredOperators.length)}
              >
                展开全部
              </button>
            </div>
          )}
        </KeepAlivePanel>
      )}

      {/* 2. 盟约 26 */}
      {visitedTabs.has('covenants') && (
        <KeepAlivePanel active={activeTab === 'covenants'}>
          <div className="m-ref-controls">
            <div className="m-ref-filter-row">
              <div className="m-ref-seg" role="group" aria-label="盟约分类筛选">
                <button type="button" className={covScope === 'all' ? 'is-active' : ''} onClick={() => setCovScope('all')}>
                  全部 {PACT_COVENANTS.length}
                </button>
                <button type="button" className={covScope === 'core' ? 'is-active' : ''} onClick={() => setCovScope('core')}>
                  核心 {CORE_COVENANTS.length}
                </button>
                <button type="button" className={covScope === 'sub' ? 'is-active is-cyan' : ''} onClick={() => setCovScope('sub')}>
                  附加 {SUB_COVENANTS.length}
                </button>
              </div>
              <span className="m-ref-count-inline" style={{ marginLeft: 'auto' }}>
                <b>{filteredCovenants.length}</b> 项
              </span>
            </div>
          </div>

          {covScope === 'all' ? (
            <>
              {filteredCoreCovenants.length > 0 && (
                <section className="m-ref-tier-sec">
                  <header className="m-ref-tier-head" style={{ '--tier-color': '#ffe600' } as React.CSSProperties}>
                    <strong>核心盟约 · 3 人激活</strong>
                    <span>{filteredCoreCovenants.length} 项</span>
                  </header>
                  <div className="m-ref-list-gap">
                    {filteredCoreCovenants.map((c) => (
                      <MobileCovenantCard
                        key={c.id}
                        c={c}
                        banned={bannedSet.has(c.name)}
                        onOpenCovenantOps={setCovenantModal}
                      />
                    ))}
                  </div>
                </section>
              )}
              {filteredSubCovenants.length > 0 && (
                <section className="m-ref-tier-sec">
                  <header className="m-ref-tier-head" style={{ '--tier-color': '#00e5ff' } as React.CSSProperties}>
                    <strong>附加盟约</strong>
                    <span>{filteredSubCovenants.length} 项</span>
                  </header>
                  <div className="m-ref-list-gap">
                    {filteredSubCovenants.map((c) => (
                      <MobileCovenantCard
                        key={c.id}
                        c={c}
                        banned={bannedSet.has(c.name)}
                        onOpenCovenantOps={setCovenantModal}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          ) : (
            <div className="m-ref-list-gap">
              {filteredCovenants.map((c) => (
                <MobileCovenantCard
                  key={c.id}
                  c={c}
                  banned={bannedSet.has(c.name)}
                  onOpenCovenantOps={setCovenantModal}
                />
              ))}
            </div>
          )}
        </KeepAlivePanel>
      )}

      {/* 3. 装备 70 */}
      {visitedTabs.has('weapons') && (
        <KeepAlivePanel active={activeTab === 'weapons'}>
          <div className="m-ref-controls">
            <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
              <div className="m-ref-seg">
                {(
                  [
                    ['all', `全部 ${PACT_WEAPONS.length}`],
                    ['transfer', '盟约转职 24'],
                    ['recipe', `合成攻略 ${TRANSFER_ITEM_RECIPES.length}`],
                    ['upgradable', '可进阶 46'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={weaponScope === id ? 'is-active' : ''}
                    onClick={() => setWeaponScope(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="m-ref-filter-row">
              <button
                type="button"
                className={`m-ref-filter-trigger ${weaponBond !== '全部' ? 'is-active' : ''}`}
                onClick={() => setBondDrawerTarget('weapons')}
              >
                {weaponBond !== '全部' ? (
                  <CovenantEmblemSvg name={weaponBond} size={13} />
                ) : (
                  <Filter size={13} />
                )}
                <span>{weaponBond !== '全部' ? `转职：${weaponBond}` : '按盟约筛选'}</span>
              </button>
              {weaponBond !== '全部' && (
                <button
                  type="button"
                  className="m-ref-clear-chip"
                  aria-label="清除装备盟约筛选"
                  onClick={() => setWeaponBond('全部')}
                >
                  <X size={12} />
                </button>
              )}
              <span className="m-ref-count-inline">
                <b>{filteredWeapons.length}</b> 件
              </span>
              <div className="m-ref-seg is-compact" style={{ marginLeft: 'auto' }}>
                <button
                  type="button"
                  className={!globalWeaponElite ? 'is-active' : ''}
                  onClick={() => setAllWeaponElite(false)}
                >
                  普通
                </button>
                <button
                  type="button"
                  className={globalWeaponElite ? 'is-active is-gold' : ''}
                  onClick={() => setAllWeaponElite(true)}
                >
                  ★进阶
                </button>
              </div>
            </div>

            <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
              <div className="m-ref-seg is-compact">
                <button
                  type="button"
                  className={weaponTier === 'all' ? 'is-active is-cyan' : ''}
                  onClick={() => setWeaponTier('all')}
                >
                  全阶
                </button>
                {[1, 2, 3, 4, 5, 6].map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={weaponTier === t ? 'is-active is-cyan' : ''}
                    onClick={() => setWeaponTier(t)}
                  >
                    {ROMAN_TIER[t]}
                  </button>
                ))}
              </div>
              {bannedCovenants.length > 0 && (
                <button
                  type="button"
                  className={`m-ref-ban-toggle ${excludeBannedWeapons ? 'is-active' : ''}`}
                  onClick={() => setExcludeBannedWeapons((v) => !v)}
                >
                  排除受限转职 ({bannedCovenants.length})
                </button>
              )}
            </div>
          </div>

          {filteredWeapons.length === 0 ? (
            <div className="m-ref-empty">未找到符合条件的武器或装备。</div>
          ) : (
            groupedWeaponsByTier.map((group) => (
              <section key={group.tier} className="m-ref-tier-sec">
                <header
                  className="m-ref-tier-head"
                  style={{ '--tier-color': TIER_COLORS[group.tier] } as React.CSSProperties}
                >
                  <strong>{ROMAN_TIER[group.tier]} 阶装备</strong>
                  <span>{group.items.length} 件</span>
                </header>
                <div className="m-ref-list-gap">
                  {group.items.map((w) => (
                    <MobileWeaponCard
                      key={w.id}
                      w={w}
                      recipe={RECIPE_BY_WEAPON_NAME.get(w.name)}
                      showElite={isWeaponElite(w.id)}
                      activeWeaponBond={weaponBond}
                      onSelectWeaponBond={setWeaponBond}
                      onSetWeaponElite={setWeaponElite}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </KeepAlivePanel>
      )}

      {/* 4. 策略 61 */}
      {visitedTabs.has('strategies') && (
        <KeepAlivePanel active={activeTab === 'strategies'}>
          <div className="m-ref-controls">
            <div className="m-ref-filter-row">
              <div className="m-ref-seg">
                {(
                  [
                    ['all', `全部 ${PACT_STRATEGIES.length}`],
                    ['passive', '被动'],
                    ['active', '主动'],
                    ['bond', '盟约专属'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={stratScope === id ? 'is-active' : ''}
                    onClick={() => setStratScope(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="m-ref-count-inline" style={{ marginLeft: 'auto' }}>
                <b>{filteredStrategies.length}</b> 个
              </span>
            </div>

            <div className="m-ref-filter-row">
              <button
                type="button"
                className={`m-ref-filter-trigger ${stratBond !== '全部' ? 'is-active' : ''}`}
                onClick={() => setBondDrawerTarget('strategies')}
              >
                {stratBond !== '全部' ? (
                  <CovenantEmblemSvg name={stratBond} size={13} />
                ) : (
                  <Filter size={13} />
                )}
                <span>{stratBond !== '全部' ? `关联盟约：${stratBond}` : '按盟约筛选'}</span>
              </button>
              {stratBond !== '全部' && (
                <button
                  type="button"
                  className="m-ref-clear-chip"
                  aria-label="清除策略盟约筛选"
                  onClick={() => setStratBond('全部')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="m-ref-list-gap">
            {filteredStrategies.map((s) => (
              <MobileStrategyCard
                key={s.id}
                s={s}
                onOpenCovenantByName={openCovenantOpsByName}
              />
            ))}
          </div>
        </KeepAlivePanel>
      )}

      {/* 5. 首领 17 */}
      {visitedTabs.has('bosses') && (
        <KeepAlivePanel active={activeTab === 'bosses'}>
          <div className="m-ref-controls">
            <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
              <div className="m-ref-seg is-compact">
                {BOSS_DIFF_LABELS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={bossDiff === id ? 'is-active is-cyan' : ''}
                    onClick={() => setBossDiff(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="m-ref-filter-row">
              <div className="m-ref-seg is-compact">
                <button
                  type="button"
                  className={bossVisibility === 'all' ? 'is-active' : ''}
                  onClick={() => setBossVisibility('all')}
                >
                  全部 {PACT_BOSSES.length}
                </button>
                <button
                  type="button"
                  className={bossVisibility === 'normal' ? 'is-active is-cyan' : ''}
                  onClick={() => setBossVisibility('normal')}
                >
                  常规 R14 ({NORMAL_BOSS_COUNT})
                </button>
                <button
                  type="button"
                  className={bossVisibility === 'hidden' ? 'is-active is-purple' : ''}
                  onClick={() => setBossVisibility('hidden')}
                >
                  隐秘 R15 ({HIDDEN_BOSS_COUNT})
                </button>
              </div>
            </div>
          </div>

          <div className="m-ref-list-gap">
            {filteredBosses.map((b) => (
              <MobileBossCard
                key={b.bossId}
                b={b}
                bossDiff={bossDiff}
                onSelectBoss={setDetailBoss}
              />
            ))}
          </div>
        </KeepAlivePanel>
      )}

      {/* 6. 敌方 / 随行工具 */}
      {visitedTabs.has('tools') && (
        <KeepAlivePanel active={activeTab === 'tools'}>
          <div className="m-ref-controls">
            <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
              <div className="m-ref-seg">
                {(
                  [
                    ['enemies', `敌方 (${PACT_ENEMIES.length})`],
                    ['dps', '折损推演'],
                    ['tactical', '2D站位'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={toolsSubView === id ? 'is-active' : ''}
                    onClick={() => setToolsSubView(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div hidden={toolsSubView !== 'enemies'}>
            <div className="m-ref-controls" style={{ paddingTop: 0 }}>
              <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
                <div className="m-ref-seg is-compact">
                  <button
                    type="button"
                    className={enemyScope === 'all' ? 'is-active' : ''}
                    onClick={() => { setEnemyScope('all'); setEnemyLimit(50); }}
                  >
                    全部 ({PACT_ENEMIES.length})
                  </button>
                  <button
                    type="button"
                    className={enemyScope === 'boss' ? 'is-active' : ''}
                    onClick={() => { setEnemyScope('boss'); setEnemyLimit(50); }}
                  >
                    领袖
                  </button>
                  {ENEMY_SPECIAL_TYPES.slice(0, 6).map(([sp, cnt]) => (
                    <button
                      key={sp}
                      type="button"
                      className={enemyScope === sp ? 'is-active is-cyan' : ''}
                      onClick={() => { setEnemyScope(sp); setEnemyLimit(50); }}
                    >
                      {sp} ({cnt})
                    </button>
                  ))}
                </div>
              </div>

              <div className="m-ref-filter-row">
                <span className="m-ref-count-inline">
                  <b>{filteredEnemies.length}</b> 种敌方
                </span>
                <div className="m-ref-seg is-compact" style={{ marginLeft: 'auto' }}>
                  {(
                    [
                      ['hp', '按生命'],
                      ['atk', '按攻击'],
                      ['def', '按防御'],
                      ['res', '按法抗'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={enemySort === id ? 'is-active' : ''}
                      onClick={() => setEnemySort(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="m-ref-list-gap">
              {filteredEnemies.slice(0, enemyLimit).map((e) => (
                <article key={e.id} className="m-ref-enemy-card">
                  <div className="m-ref-enemy-head">
                    <EnemyPortraitBadge id={e.id} size={32} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ color: e.isBoss ? '#ff8e88' : undefined }}>{e.name}</strong>
                      <div className="m-ref-bond-row" style={{ marginTop: 2 }}>
                        {e.isBoss && <span className="m-ref-boss-tag">领袖</span>}
                        {e.specialType && <span className="m-ref-mini-chip">{e.specialType}</span>}
                        <span className="m-ref-enemy-id">{e.id}</span>
                      </div>
                    </div>
                  </div>
                  <div className="m-ref-stat-4">
                    <div><span>生命</span><b>{formatWan(e.hp)}</b></div>
                    <div><span>攻击</span><b>{e.atk.toLocaleString('zh-CN')}</b></div>
                    <div><span>防御</span><b style={{ color: '#fbbf24' }}>{e.def.toLocaleString('zh-CN')}</b></div>
                    <div><span>法抗</span><b style={{ color: '#7cf3ff' }}>{e.res}</b></div>
                  </div>
                </article>
              ))}
            </div>

            {filteredEnemies.length > enemyLimit && (
              <div className="m-ref-loadmore">
                <button
                  type="button"
                  className="m-secondary"
                  onClick={() => setEnemyLimit((n) => n + 60)}
                >
                  加载更多（当前 {enemyLimit} / {filteredEnemies.length}）
                </button>
              </div>
            )}
          </div>

          <div hidden={toolsSubView !== 'dps'}>
            <MobileDpsEstimator />
          </div>

          <div hidden={toolsSubView !== 'tactical'}>
            <div className="m-ref-controls" style={{ paddingTop: 0 }}>
              <div className="m-ref-scroll-pills m-scroll-fade" onScroll={(e) => syncRefScrollFade(e.currentTarget)}>
                <div className="m-ref-seg">
                  {TACTICAL_MAPS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={mapId === m.id ? 'is-active' : ''}
                      onClick={() => { setMapId(m.id); setSelectedPlacementId(null); }}
                    >
                      {m.shortName}
                    </button>
                  ))}
                </div>
              </div>
              <div className="m-ref-filter-row">
                <div className="m-ref-seg is-compact">
                  <button
                    type="button"
                    className={!isBossStage ? 'is-active is-cyan' : ''}
                    onClick={() => { setIsBossStage(false); setSelectedPlacementId(null); }}
                  >
                    道中
                  </button>
                  <button
                    type="button"
                    className={isBossStage ? 'is-active' : ''}
                    onClick={() => { setIsBossStage(true); setSelectedPlacementId(null); }}
                  >
                    Boss 战
                  </button>
                </div>
              </div>
            </div>

            <section className="m-card" style={{ marginTop: 4 }}>
              <h2>{tacticalMap.name} · {tacticalLayout.stageName}</h2>
              <p className="m-muted" style={{ fontSize: 12, marginTop: 0 }}>{tacticalMap.summary}</p>
              <p style={{ fontSize: 12.5 }}>{tacticalLayout.description}</p>
              <div className="m-board">
                {tacticalLayout.tiles.flatMap((row, z) =>
                  row.map((tile, x) => {
                    const ops = tacticalLayout.placements.filter((op) => op.x === x && op.z === z);
                    const zone = tacticalLayout.bossDangerZone;
                    const danger = zone && x >= zone.minX && x <= zone.maxX && z >= zone.minZ && z <= zone.maxZ;
                    return (
                      <button
                        key={`${x}-${z}`}
                        type="button"
                        className={`tile-${tile} ${danger ? 'is-danger' : ''} ${selectedPlacementId === ops[0]?.id ? 'is-selected' : ''}`}
                        disabled={!ops.length}
                        aria-label={ops.length ? ops.map((op) => op.label).join('、') : `${x + 1},${z + 1} ${tile}`}
                        onClick={() => setSelectedPlacementId(ops[0]?.id || null)}
                      >
                        {ops[0]
                          ? `${ops[0].priority}${ops[0].direction}`
                          : tile === 'blueGate'
                            ? '蓝'
                            : tile === 'redGate'
                              ? '红'
                              : ''}
                      </button>
                    );
                  }),
                )}
              </div>
              <p className="m-footnote">数字为部署优先级，箭头为朝向；点格子查看推荐干员与职责，红框为 Boss 危险区。</p>

              {selectedPlacement && (
                <div className="m-notice">
                  <h3 style={{ marginTop: 0 }}>{selectedPlacement.label} · {selectedPlacement.direction}</h3>
                  <p>{selectedPlacement.tip}</p>
                  <div className="m-ref-recipe-recips">
                    {selectedPlacement.recommendedOps.map((rName) => (
                      <span key={rName} className="m-ref-recipe-op">
                        <OpMiniPortrait name={rName} size={18} />
                        {rName}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <ul>
                {tacticalLayout.tacticalNotes.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>

              <details>
                <summary>全部部署点 ({tacticalLayout.placements.length})</summary>
                {tacticalLayout.placements.map((item) => (
                  <div className="m-reference-row" key={item.id}>
                    <h3>{item.priority}. {item.label} · {item.direction}</h3>
                    <p>{item.tip}</p>
                    <p>{item.recommendedOps.join('、')}</p>
                  </div>
                ))}
              </details>

              <button
                type="button"
                className="m-secondary m-wide"
                style={{ marginTop: 10 }}
                onClick={() => onOpenImage(tacticalMap.imageUrl, tacticalMap.name)}
              >
                打开原始站位一图流
              </button>
            </section>
          </div>
        </KeepAlivePanel>
      )}

      {/* 图文盟约筛选弹窗（干员 / 装备 / 策略共享） */}
      {bondDrawerTarget && (
        <div
          className="m-ref-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="图文盟约筛选"
          onClick={() => setBondDrawerTarget(null)}
        >
          <div className="m-ref-modal" onClick={(e) => e.stopPropagation()}>
            <div className="m-ref-modal-head">
              <strong>
                {bondDrawerTarget === 'operators'
                  ? '图文盟约筛选（干员）'
                  : bondDrawerTarget === 'weapons'
                    ? '按转职盟约筛选装备'
                    : '按关联盟约筛选策略'}
              </strong>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {bondDrawerTarget === 'operators' && selectedBonds.length > 0 && (
                  <button
                    type="button"
                    className="m-ref-modal-action"
                    onClick={() => setSelectedBonds([])}
                  >
                    清空 ({selectedBonds.length})
                  </button>
                )}
                {bondDrawerTarget !== 'operators' && (
                  <button
                    type="button"
                    className="m-ref-modal-action"
                    onClick={() => {
                      if (bondDrawerTarget === 'weapons') setWeaponBond('全部');
                      else setStratBond('全部');
                      setBondDrawerTarget(null);
                    }}
                  >
                    显示全部
                  </button>
                )}
                <button
                  type="button"
                  className="m-ref-modal-close"
                  aria-label="关闭盟约筛选弹窗"
                  onClick={() => setBondDrawerTarget(null)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {bondDrawerTarget === 'operators' && (
              <div className="m-ref-modal-subbar">
                <div className="m-ref-seg is-compact" style={{ width: '100%' }}>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={bondMatchMode === 'single' ? 'is-active' : ''}
                    onClick={() => handleChangeBondMatchMode('single')}
                  >
                    单选
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={bondMatchMode === 'and' ? 'is-active is-cyan' : ''}
                    onClick={() => handleChangeBondMatchMode('and')}
                  >
                    同时具备
                  </button>
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    className={bondMatchMode === 'or' ? 'is-active is-cyan' : ''}
                    onClick={() => handleChangeBondMatchMode('or')}
                  >
                    任一
                  </button>
                </div>
              </div>
            )}

            <div className="m-ref-modal-body">
              <div className="m-ref-drawer-sec-title">核心盟约（10）</div>
              <div className="m-ref-drawer-grid">
                {CORE_COVENANTS.map((c) => {
                  const opGroup = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
                  const cnt =
                    bondDrawerTarget === 'operators'
                      ? poolFilter === 'shop'
                        ? opGroup.shop.length
                        : poolFilter === 'assist'
                          ? opGroup.assist.length
                          : opGroup.all.length
                      : bondDrawerTarget === 'weapons'
                        ? (WEAPON_COUNT_BY_BOND.get(c.name) || 0)
                        : (STRAT_COUNT_BY_BOND.get(c.name) || 0);
                  const selected =
                    bondDrawerTarget === 'operators'
                      ? selectedBondSet.has(c.name)
                      : bondDrawerTarget === 'weapons'
                        ? weaponBond === c.name
                        : stratBond === c.name;
                  const banned = bannedSet.has(c.name);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`m-ref-drawer-bond ${selected ? 'is-selected' : ''} ${banned ? 'is-banned' : ''}`}
                      onClick={() => {
                        if (bondDrawerTarget === 'operators') {
                          toggleBond(c.name);
                          if (bondMatchMode === 'single') setBondDrawerTarget(null);
                        } else if (bondDrawerTarget === 'weapons') {
                          setWeaponBond(weaponBond === c.name ? '全部' : c.name);
                          setBondDrawerTarget(null);
                        } else {
                          setStratBond(stratBond === c.name ? '全部' : c.name);
                          setBondDrawerTarget(null);
                        }
                      }}
                    >
                      <span className="m-ref-drawer-bond-left">
                        <CovenantEmblemSvg name={c.name} size={16} />
                        <span>{c.name}</span>
                      </span>
                      <span className="m-ref-drawer-bond-right">
                        {banned && <em>禁</em>}
                        <b>{cnt}</b>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="m-ref-drawer-sec-title" style={{ marginTop: 10 }}>附加盟约（16）</div>
              <div className="m-ref-drawer-grid">
                {SUB_COVENANTS.map((c) => {
                  const opGroup = ALL_OPS_BY_COVENANT.get(c.name) ?? { shop: [], assist: [], all: [] };
                  const cnt =
                    bondDrawerTarget === 'operators'
                      ? poolFilter === 'shop'
                        ? opGroup.shop.length
                        : poolFilter === 'assist'
                          ? opGroup.assist.length
                          : opGroup.all.length
                      : bondDrawerTarget === 'weapons'
                        ? (WEAPON_COUNT_BY_BOND.get(c.name) || 0)
                        : (STRAT_COUNT_BY_BOND.get(c.name) || 0);
                  const selected =
                    bondDrawerTarget === 'operators'
                      ? selectedBondSet.has(c.name)
                      : bondDrawerTarget === 'weapons'
                        ? weaponBond === c.name
                        : stratBond === c.name;
                  const banned = bannedSet.has(c.name);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`m-ref-drawer-bond ${selected ? 'is-selected' : ''} ${banned ? 'is-banned' : ''}`}
                      onClick={() => {
                        if (bondDrawerTarget === 'operators') {
                          toggleBond(c.name);
                          if (bondMatchMode === 'single') setBondDrawerTarget(null);
                        } else if (bondDrawerTarget === 'weapons') {
                          setWeaponBond(weaponBond === c.name ? '全部' : c.name);
                          setBondDrawerTarget(null);
                        } else {
                          setStratBond(stratBond === c.name ? '全部' : c.name);
                          setBondDrawerTarget(null);
                        }
                      }}
                    >
                      <span className="m-ref-drawer-bond-left">
                        <CovenantEmblemSvg name={c.name} size={16} />
                        <span>{c.name}</span>
                      </span>
                      <span className="m-ref-drawer-bond-right">
                        {banned && <em>禁</em>}
                        <b>{cnt}</b>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 一屏居中：盟约干员速览弹窗 */}
      {covenantModal && (
        <div
          className="m-ref-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${covenantModal.name}盟约干员速览`}
          onClick={() => setCovenantModal(null)}
        >
          <div className="m-ref-modal is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="m-ref-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flexWrap: 'wrap' }}>
                <CovenantEmblemSvg name={covenantModal.name} size={20} />
                <strong>{covenantModal.name}</strong>
                <span className="m-ref-mini-chip">
                  共 {covenantModalGroup.all.length} 名
                  {covenantModalGroup.assist.length > 0 ? `（棋池${covenantModalGroup.shop.length}+外援${covenantModalGroup.assist.length}）` : ''}
                </span>
              </div>
              <button
                type="button"
                className="m-ref-modal-close"
                aria-label="关闭盟约干员弹窗"
                onClick={() => setCovenantModal(null)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="m-ref-modal-subbar">
              <div className="m-ref-desc" style={{ fontSize: 11.5 }}>
                <RichEffectText text={(PACT_COVENANT_SECTIONS.get(covenantModal.id)?.[0]?.text) || covenantModal.formula} />
              </div>
            </div>

            <div className="m-ref-modal-body">
              {covenantModalGroup.all.length === 0 ? (
                <div className="m-ref-empty">该盟约无固定归属干员，主要通过策略或转职装备触发。</div>
              ) : (
                <>
                  {covenantModalShopByTier.map((grp) => (
                    <div key={grp.tier} className="m-ref-modal-tier-sec">
                      <div
                        className="m-ref-modal-tier-label"
                        style={{ '--tier-color': TIER_COLORS[grp.tier] } as React.CSSProperties}
                      >
                        {ROMAN_TIER[grp.tier]} 阶棋池 ({grp.items.length})
                      </div>
                      <div className="m-ref-modal-op-grid">
                        {grp.items.map((op) => (
                          <button
                            key={op.id}
                            type="button"
                            className="m-ref-modal-op-tile"
                            onClick={() => setDetailOperator(op)}
                          >
                            <OperatorAvatar name={op.name} tier={ROMAN_TIER[op.tier]} size="sm" showName={false} />
                            <span className="m-ref-modal-op-name">{op.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}

                  {covenantModalGroup.assist.length > 0 && (
                    <div className="m-ref-modal-tier-sec">
                      <div
                        className="m-ref-modal-tier-label"
                        style={{ '--tier-color': '#22d3ee' } as React.CSSProperties}
                      >
                        自选外援 · V / VI 阶编队 ({covenantModalGroup.assist.length})
                      </div>
                      <div className="m-ref-modal-op-grid">
                        {covenantModalGroup.assist.map((op) => (
                          <button
                            key={op.id}
                            type="button"
                            className="m-ref-modal-op-tile is-assist"
                            onClick={() => setDetailOperator(op)}
                          >
                            <div style={{ position: 'relative' }}>
                              <OperatorAvatar name={op.name} size="sm" showName={false} showTier={false} />
                              <span className="m-ref-tile-assist-tag">外援</span>
                            </div>
                            <span className="m-ref-modal-op-name">{op.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {covenantModalGroup.all.length > 0 && (
              <div className="m-ref-modal-foot">
                <button
                  type="button"
                  className="m-primary m-wide"
                  onClick={() => jumpToBondOperators(covenantModal.name)}
                >
                  跳至干员页筛选「{covenantModal.name}」 <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 一屏居中：干员全量档案弹窗（含 1/2/3 技能分段切换器） */}
      {detailOperator && (
        <div
          className="m-ref-modal-backdrop is-top"
          role="dialog"
          aria-modal="true"
          aria-label={`${detailOperator.name}干员全量档案`}
          onClick={() => setDetailOperator(null)}
        >
          <div className="m-ref-modal is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="m-ref-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <OpSquarePortrait
                  name={detailOperator.name}
                  tierColor={detailOperator.isAssist ? '#22d3ee' : (TIER_COLORS[detailOperator.tier] || '#ffe600')}
                  size={48}
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15.5 }}>{detailOperator.name}</strong>
                    {detailOperator.isAssist ? (
                      <span className="m-ref-assist-badge">自选外援 · V/VI阶编队</span>
                    ) : (
                      <>
                        <span
                          className="m-ref-mini-chip"
                          style={{ color: TIER_COLORS[detailOperator.tier], borderColor: TIER_COLORS[detailOperator.tier] }}
                        >
                          {ROMAN_TIER[detailOperator.tier]} 阶
                        </span>
                        <span className="m-ref-cost-badge">◆ {detailOperator.price}费</span>
                      </>
                    )}
                  </div>
                  <div className="m-ref-bond-row" style={{ marginTop: 4 }}>
                    {detailOperator.bonds.map((b) => (
                      <button
                        key={b}
                        type="button"
                        className="m-ref-bond-chip"
                        onClick={() => jumpToBondOperators(b)}
                      >
                        <CovenantEmblemSvg name={b} size={11} />
                        <span>{b}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="m-ref-modal-close"
                aria-label="关闭干员详情"
                onClick={() => setDetailOperator(null)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="m-ref-modal-body">
              {detailOperator.isAssist ? (
                <div className="m-ref-assist-banner">
                  <strong>自选外援编队规则</strong>
                  <p>
                    <RichEffectText text={detailOperator.normalDesc} />
                  </p>
                  <small>
                    可于 V / VI 阶编队槽位自选上场（部署位：{detailOperator.elevation === 'high' ? '高台位' : detailOperator.elevation === 'both' ? '全地形位' : '地面位'}）。
                  </small>
                </div>
              ) : (
                <div className="m-ref-trait-compare">
                  <div className="m-ref-trait-box">
                    <span>普通词条</span>
                    <div className="m-ref-desc">
                      <RichEffectText text={detailOperator.normalDesc} />
                    </div>
                  </div>
                  <div className="m-ref-trait-box is-elite">
                    <span>★ 精锐三连金卡质变</span>
                    <div className="m-ref-desc">
                      <RichEffectText text={detailOperator.eliteDesc} baselineText={detailOperator.normalDesc} />
                    </div>
                  </div>
                </div>
              )}

              {detailAbility ? (
                <>
                  {detailAbility.trait?.length > 0 && (() => {
                    const parsed = parseTraitDisplay(detailAbility.trait);
                    return (
                      <div className="m-ref-detail-sec">
                        <h4>职业分支特性</h4>
                        <p className="m-ref-desc">
                          {parsed.branch && (
                            <span className="m-ref-mini-chip" style={{ marginRight: 6 }}>
                              {parsed.branch}
                            </span>
                          )}
                          <span>{parsed.main}</span>
                        </p>
                        {parsed.note && (
                          <p className="m-ref-desc" style={{ marginTop: 4, fontSize: 11, color: '#94a3b8' }}>
                            {parsed.note}
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {detailAbility.talents?.length > 0 && (
                    <div className="m-ref-detail-sec">
                      <h4>天赋与模组加成</h4>
                      <div className="m-ref-talent-list">
                        {detailAbility.talents.map(([tName, stage, desc], idx) => (
                          <div key={`${tName}-${stage}-${idx}`} className="m-ref-talent-row">
                            <strong style={{ color: '#7cf3ff' }}>{tName}</strong>
                            <span className="m-ref-mini-chip" style={{ margin: '0 5px' }}>{stage}</span>
                            <span><RichEffectText text={desc} /></span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detailSkills.length > 0 && (
                    <div className="m-ref-detail-sec">
                      <h4>
                        干员实战技能
                        {!detailOperator.isAssist && (
                          <small style={{ marginLeft: 6, color: '#94a3b8', fontWeight: 500 }}>
                            （卫戍主用 {detailOperator.skillIndex} 技）
                          </small>
                        )}
                      </h4>
                      <div className="m-ref-seg" style={{ marginBottom: 8 }}>
                        {detailSkills.map((sk, idx) => {
                          const isPrimary = !detailOperator.isAssist && idx + 1 === detailOperator.skillIndex;
                          return (
                            <button
                              key={sk.name}
                              type="button"
                              style={{ flex: 1 }}
                              className={detailSkillIdx === idx ? 'is-active is-cyan' : ''}
                              onClick={() => setDetailSkillIdx(idx)}
                            >
                              {idx + 1}技{isPrimary ? ' ★' : ''}
                            </button>
                          );
                        })}
                      </div>
                      {activeSkill && (
                        <div className="m-ref-skill-panel">
                          <div className="m-ref-skill-head">
                            <strong>
                              {detailSkillIdx + 1} 技能 · {activeSkill.name}
                              {!detailOperator.isAssist && detailSkillIdx + 1 === detailOperator.skillIndex && (
                                <em className="m-ref-skill-rec">主推</em>
                              )}
                            </strong>
                            <span>{activeSkill.type}</span>
                          </div>
                          <div className="m-ref-skill-levels">
                            {activeSkill.levels.map(([lvl, desc, initSp, costSp, dur]) => (
                              <div key={lvl} className="m-ref-skill-lvl-row">
                                <div className="m-ref-skill-lvl-meta">
                                  <b>{lvl}</b>
                                  <span>初始 {initSp || '—'} / 消耗 {costSp || '—'} / 持续 {dur || '—'}</span>
                                </div>
                                <div className="m-ref-desc">
                                  <RichEffectText text={desc} />
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="m-ref-empty" style={{ padding: 14 }}>
                  正在载入干员完整技能与天赋数据…
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 一屏居中：首领详情弹窗 */}
      {detailBoss && (
        <div
          className="m-ref-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${detailBoss.name}首领详情`}
          onClick={() => setDetailBoss(null)}
        >
          <div className="m-ref-modal is-wide" onClick={(e) => e.stopPropagation()}>
            <div className="m-ref-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <EnemyPortraitBadge id={detailBoss.enemyId} size={42} />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong>{detailBoss.name}</strong>
                    <span className={detailBoss.isHidden ? 'm-ref-boss-tag is-hidden' : 'm-ref-boss-tag'}>
                      {detailBoss.isHidden ? '隐秘 R15' : '常规 R14'}
                    </span>
                  </div>
                  <small className="m-muted">{detailBoss.bossId.toUpperCase()} · {detailBoss.enemyId}</small>
                </div>
              </div>
              <button
                type="button"
                className="m-ref-modal-close"
                aria-label="关闭首领详情"
                onClick={() => setDetailBoss(null)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="m-ref-modal-body">
              <div className="m-ref-detail-sec">
                <h4>5 模式血量档位对比</h4>
                <div className="m-ref-boss-modes-grid">
                  {BOSS_DIFF_LABELS.map(([key, label]) => (
                    <div key={key} className={`m-ref-boss-mode-cell ${bossDiff === key ? 'is-active' : ''}`}>
                      <span>{label}</span>
                      <b>{detailBoss.hpByMode[key] > 0 ? formatWan(detailBoss.hpByMode[key]) : '待收录'}</b>
                    </div>
                  ))}
                </div>
              </div>

              {detailBossEnc ? (
                ([14, 15] as const).map((rd) => {
                  const wave = detailBossEnc.rounds[rd];
                  if (!wave) return null;
                  return (
                    <div key={rd} className="m-ref-detail-sec">
                      <h4>{rd === 14 ? 'R14 常规首领面板与随行' : 'R15 隐秘首领面板与部件'}</h4>
                      <div className="m-ref-stat-4" style={{ marginBottom: 8 }}>
                        <div><span>配置血量</span><b style={{ color: '#ff7a72' }}>{formatWan(getBossWaveHp(detailBossEnc, rd, bossDiff))}</b></div>
                        <div><span>基础攻击</span><b>{Math.round(wave.stats[1])}</b></div>
                        <div><span>防御</span><b style={{ color: '#fbbf24' }}>{Math.round(wave.stats[2])}</b></div>
                        <div><span>法抗</span><b style={{ color: '#7cf3ff' }}>{Math.round(wave.stats[3])}</b></div>
                      </div>
                      {wave.attendants.length > 0 && (
                        <div className="m-ref-list-gap">
                          {wave.attendants.map(([aName, cat, solo, pair, stats, healthUnit]) => (
                            <div key={`${rd}-${aName}-${cat}`} className="m-ref-attendant-row">
                              <div className="m-ref-attendant-head">
                                <strong>{aName}</strong>
                                <span className="m-ref-mini-chip">{cat}</span>
                                <span style={{ marginLeft: 'auto', color: '#7cf3ff', fontSize: 11 }}>
                                  单人 {solo} / 双人 {pair}
                                </span>
                              </div>
                              <div className="m-ref-attendant-stats">
                                基础：{healthUnit ? `${stats[0]}次` : `血 ${formatWan(stats[0])}`} · 攻 {Math.round(stats[1])} · 防 {Math.round(stats[2])} · 法抗 {Math.round(stats[3])}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                detailBoss.baseStats && (
                  <div className="m-ref-detail-sec">
                    <h4>基础属性面板</h4>
                    <div className="m-ref-stat-4">
                      <div><span>基础血量</span><b style={{ color: '#ff7a72' }}>{formatWan(detailBoss.baseStats.hp)}</b></div>
                      <div><span>攻击</span><b>{detailBoss.baseStats.atk}</b></div>
                      <div><span>防御</span><b style={{ color: '#fbbf24' }}>{detailBoss.baseStats.def}</b></div>
                      <div><span>法抗</span><b style={{ color: '#7cf3ff' }}>{detailBoss.baseStats.res}</b></div>
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
