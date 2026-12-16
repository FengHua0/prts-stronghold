// 青逝痕 Tenkinoko 制作
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Crosshair, Layers, Lock, RefreshCw, Search, Sparkles, Star, Store } from 'lucide-react';
import { buildOperatorSearchIndex, matchesOperatorQuery } from '../data/operatorSearchAlias';
import { REPORT_SEATS, type BattleReport } from './battleReportData';
import { seatDisplayText } from './BattleReportPanels';
import { CompactOperatorBadge } from './BattleReportTelemetry';
import type { DeckPoolEquip, DeckPoolOperator } from './combatTelemetry';
import { normalizeOperatorName } from './covenantBonds';
import { computeEquipOdds, computeOperatorOdds, computeWishlistSummary } from './deckPoolMath';
import { EquipIcon } from './EquipIcon';
import { useDesktopTheme } from './desktopTheme';
import { formatAxisNumber, getThemeChartPalette, niceTicks, PRTS_FONT_NUM, PRTS_FONT_SANS, type ThemeChartPalette } from './prtsChartKit';
import { useChartFontScale, useChartHostWidth } from './useChartViewport';
import {
  buildDeckMatchKey,
  hasPersistedWishlist,
  MAX_PERSISTED_WISHLIST_KEYS,
  readPersistedWishlist,
  seedWishlistFromShopTargets,
  subscribeWishlistChanges,
  WISHLIST_STORAGE_PREFIX,
  writePersistedWishlist,
  type PersistedWishlist,
} from './deckWishlistStorage';
import {
  cleanEquipName,
  collectBoardTrackableOperators,
  onDeckPoolBatchAddWish,
  onDeckPoolClearAllWish,
  onDeckPoolToggleWish,
  readShopTargetUserState,
  SHOP_TARGETS_STORAGE_KEY,
  trackBoardNonGoldenOperators,
} from './shopTargetStore';

export {
  buildDeckMatchKey,
  hasPersistedWishlist,
  MAX_PERSISTED_WISHLIST_KEYS,
  readPersistedWishlist,
  seedWishlistFromShopTargets,
  subscribeWishlistChanges,
  WISHLIST_STORAGE_PREFIX,
  writePersistedWishlist,
  type PersistedWishlist,
};

export function matchSuggestedPoolOperators(
  operators: readonly DeckPoolOperator[],
  suggestedOperatorNames: readonly string[],
): DeckPoolOperator[] {
  const targetSet = new Set(
    suggestedOperatorNames.map(n => normalizeOperatorName(n)).filter(Boolean),
  );
  if (targetSet.size === 0) return [];
  return operators.filter(op => {
    const norm = normalizeOperatorName(op.name);
    return Boolean(norm && targetSet.has(norm));
  });
}

export function matchSuggestedPoolEquips(
  equips: readonly DeckPoolEquip[],
  suggestedEquipNames: readonly string[],
): DeckPoolEquip[] {
  const targetSet = new Set(
    suggestedEquipNames.map(n => cleanEquipName(n)).filter(Boolean),
  );
  if (targetSet.size === 0) return [];
  return equips.filter(eq => {
    const clean = cleanEquipName(eq.name);
    return Boolean(clean && targetSet.has(clean));
  });
}

const TIER_ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] as const;
const pctFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const rollsFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function fmtPct(prob: number): string {
  if (prob <= 0) return '0%';
  if (prob < 0.001) return '<0.1%';
  return `${pctFmt.format(prob * 100)}%`;
}

function ProbGauge({ prob, label, sub, chart }: { prob: number; label: string; sub: string; chart: ThemeChartPalette }) {
  const r = 32;
  const circ = 2 * Math.PI * r;
  const fill = Math.max(0, Math.min(1, prob)) * circ;
  const color = prob >= 0.4 ? chart.blue : prob >= 0.15 ? chart.ochre : prob > 0 ? chart.slateLight : chart.crimson;
  return (
    <div className="d-pool-gauge">
      <svg viewBox="0 0 84 84" className="d-pool-gauge-svg" role="img" aria-label={`${label} ${fmtPct(prob)}`}>
        <circle cx="42" cy="42" r={r + 5} fill="none" stroke={chart.ringReticle} strokeWidth="1" strokeDasharray="2 5" />
        <circle cx="42" cy="42" r={r} fill="none" stroke={chart.ringTrack} strokeWidth="6.5" />
        <circle
          cx="42"
          cy="42"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="6.5"
          strokeDasharray={`${fill} ${circ}`}
          strokeLinecap="butt"
          transform="rotate(-90 42 42)"
        />
        <text x="42" y="40.5" textAnchor="middle" fill={chart.labelStrong} fontSize="13.5" fontWeight="700" fontFamily={PRTS_FONT_NUM}>
          {fmtPct(prob)}
        </text>
        <text x="42" y="53" textAnchor="middle" fill={chart.labelMuted} fontSize="10" fontFamily={PRTS_FONT_SANS}>
          {sub}
        </text>
      </svg>
      <span className="d-pool-gauge-label">{label}</span>
    </div>
  );
}

export function BattleReportDeckPool({
  report,
  suggestedOperatorNames = [],
  suggestedEquipNames = [],
  compTitle = '',
  activeCompId,
  compTargetIds,
  resolvedTargetIds,
  onOpenShopTargets,
}: {
  report?: BattleReport;
  suggestedOperatorNames?: string[];
  suggestedEquipNames?: string[];
  compTitle?: string;
  activeCompId?: string;
  compTargetIds?: readonly string[];
  resolvedTargetIds?: readonly string[];
  onOpenShopTargets?: () => void;
}) {
  const desktopThemeId = useDesktopTheme();
  const [domThemeId, setDomThemeId] = useState<string>(() => (
    typeof document !== 'undefined' && document.documentElement.dataset.theme
      ? document.documentElement.dataset.theme
      : desktopThemeId
  ));
  useEffect(() => {
    setDomThemeId(
      typeof document !== 'undefined' && document.documentElement.dataset.theme
        ? document.documentElement.dataset.theme
        : desktopThemeId,
    );
  }, [desktopThemeId]);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sync = () => {
      const next = document.documentElement.dataset.theme;
      if (next) setDomThemeId(next);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const chart = getThemeChartPalette(domThemeId);
  const pool = report?.deckPool ?? null;
  const selfSeat = report?.self ?? (pool?.isSingle ? 1 : null);
  const liveShopLevel = (selfSeat !== null ? report?.lineups[selfSeat]?.shopLevel : null)
    ?? Object.values(report?.lineups ?? {}).find(l => l.shopLevel)?.shopLevel
    ?? 1;

  const gridId = useId();
  const tierChartHostRef = useRef<HTMLDivElement>(null);
  const { factor: tierChartFontFactor } = useChartFontScale();
  const tierChartWidth = useChartHostWidth(tierChartHostRef, 420, { min: 260, max: 1120 });
  const matchKey = buildDeckMatchKey(report);
  const scopedCompId = activeCompId?.trim() || '';
  const readEffectiveWishlist = (mk: string): PersistedWishlist => {
    const saved = readPersistedWishlist(mk, true);
    if (saved.chars.length > 0 || saved.traps.length > 0 || !mk || mk === 'none' || hasPersistedWishlist(mk)) {
      return saved;
    }
    const custom = readShopTargetUserState().customEntries;
    if (!custom.length) return saved;
    return {
      chars: [...new Set(custom.filter(e => e.kind === 'operator' && e.id).map(e => e.id))],
      traps: [...new Set(custom.filter(e => e.kind === 'equip' && e.id).map(e => e.id))],
    };
  };

  const [manualLevel, setManualLevel] = useState<number | null>(null);
  const [wishState, setWishState] = useState<{ chars: string[]; traps: string[] }>(() => {
    const saved = readEffectiveWishlist(matchKey);
    return { chars: saved.chars, traps: saved.traps };
  });
  const wishChars = wishState.chars;
  const wishTraps = wishState.traps;
  const [storeTick, setStoreTick] = useState(0);
  const [browseTab, setBrowseTab] = useState<'operators' | 'equips'>('operators');
  const [tierFilter, setTierFilter] = useState<number | 'all'>('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!scopedCompId && matchKey && matchKey !== 'none' && !hasPersistedWishlist(matchKey)) {
      seedWishlistFromShopTargets(matchKey);
    }
    const saved = readEffectiveWishlist(matchKey);
    setWishState(prev => {
      const sameChars = prev.chars.length === saved.chars.length && prev.chars.every((v, i) => v === saved.chars[i]);
      const sameTraps = prev.traps.length === saved.traps.length && prev.traps.every((v, i) => v === saved.traps[i]);
      return sameChars && sameTraps ? prev : { chars: saved.chars, traps: saved.traps };
    });
  }, [matchKey, scopedCompId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromStorage = () => {
      setStoreTick(t => t + 1);
      const saved = readEffectiveWishlist(matchKey);
      setWishState(prev => {
        const sameChars = prev.chars.length === saved.chars.length && prev.chars.every((v, i) => v === saved.chars[i]);
        const sameTraps = prev.traps.length === saved.traps.length && prev.traps.every((v, i) => v === saved.traps[i]);
        return sameChars && sameTraps ? prev : { chars: saved.chars, traps: saved.traps };
      });
    };
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key.startsWith(WISHLIST_STORAGE_PREFIX) || ev.key === SHOP_TARGETS_STORAGE_KEY) {
        syncFromStorage();
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('prts-shop-targets-change', syncFromStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('prts-shop-targets-change', syncFromStorage);
    };
  }, [matchKey]);

  const activeCompTargetIdSet = useMemo(() => {
    if (!scopedCompId) return null;
    if (resolvedTargetIds) return new Set(resolvedTargetIds);
    const state = readShopTargetUserState();
    const ov = state.compOverrides?.[scopedCompId];
    const muted = new Set(ov?.mutedIds ?? []);
    const ids = new Set<string>();
    for (const id of compTargetIds ?? []) {
      if (id && !muted.has(id)) ids.add(id);
    }
    for (const entry of ov?.customEntries ?? []) {
      if (entry.id) ids.add(entry.id);
    }
    return ids;
  }, [scopedCompId, resolvedTargetIds, compTargetIds, storeTick]);

  const shopLevel = manualLevel ?? liveShopLevel;
  const effectiveWishChars = useMemo(() => {
    if (!scopedCompId || !activeCompTargetIdSet) return wishChars;
    if (!pool) return [...activeCompTargetIdSet];
    return pool.operators.filter(o => activeCompTargetIdSet.has(o.charId)).map(o => o.charId);
  }, [scopedCompId, activeCompTargetIdSet, wishChars, pool]);

  const effectiveWishTraps = useMemo(() => {
    if (!scopedCompId || !activeCompTargetIdSet) return wishTraps;
    if (!pool) return [];
    return pool.equips.filter(e => activeCompTargetIdSet.has(e.trapId)).map(e => e.trapId);
  }, [scopedCompId, activeCompTargetIdSet, wishTraps, pool]);

  const wishCharSet = useMemo(() => new Set(effectiveWishChars), [effectiveWishChars]);
  const wishTrapSet = useMemo(() => new Set(effectiveWishTraps), [effectiveWishTraps]);

  const clearAllWish = () => {
    if (scopedCompId) {
      const targetIdsToMute = compTargetIds?.length ? compTargetIds : [...effectiveWishChars, ...effectiveWishTraps];
      onDeckPoolClearAllWish({ compId: scopedCompId, compTargetIds: targetIdsToMute });
      setStoreTick(t => t + 1);
      return;
    }
    const compIdSet = compTargetIds?.length ? new Set(compTargetIds) : null;
    const clearedCompIds = compIdSet
      ? [...wishChars, ...wishTraps].filter(id => compIdSet.has(id))
      : undefined;
    setWishState({ chars: [], traps: [] });
    onDeckPoolClearAllWish(clearedCompIds);
    writePersistedWishlist(matchKey, { chars: [], traps: [] });
  };

  const summary = useMemo(
    () => (pool ? computeWishlistSummary(pool, shopLevel, wishCharSet, wishTrapSet, selfSeat) : null),
    [pool, shopLevel, wishCharSet, wishTrapSet, selfSeat],
  );

  const boardTrackable = useMemo(
    () => collectBoardTrackableOperators(report, { nonGoldenOnly: true }),
    [report],
  );

  const operatorSearchByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const op of pool?.operators ?? []) {
      map.set(`${op.charId}:${op.tier}`, buildOperatorSearchIndex(op.name, op.charId, op.covenants.join(' ')));
    }
    return map;
  }, [pool?.operators]);

  if (!report || !pool || !summary) {
    return (
      <section className="d-tele-empty">
        <Layers size={20} />
        <div className="d-tele-empty-body">
          <h3>等待本局牌库数据同步</h3>
          <p>
            进入卫戍协议对局并收到开局场景帧后，本页会自动同步本局全部未受限干员与装备牌池、实时扣除存活玩家的普通/进阶占卡数，并按你的当前本数与心仪目标动态计算刷新出货概率。
          </p>
          {onOpenShopTargets && (
            <div className="d-tele-empty-actions">
              <button
                type="button"
                className="d-button d-small d-primary"
                onClick={onOpenShopTargets}
              >
                <Crosshair size={13} />
                <span>提前定好商店抓牌目标</span>
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  const toggleWishChar = (charId: string) => {
    const op = pool.operators.find(o => o.charId === charId);
    if (scopedCompId) {
      const added = !wishCharSet.has(charId);
      onDeckPoolToggleWish('operator', charId, op?.name ?? charId, op?.tier ?? 1, added, {
        compId: scopedCompId,
        compTargetIds,
      });
      setStoreTick(t => t + 1);
      return;
    }
    const added = !wishChars.includes(charId);
    const prevWl = readPersistedWishlist(matchKey, true);
    const next = added ? [...wishChars, charId] : wishChars.filter(id => id !== charId);
    const nextModes = prevWl.modes ? { ...prevWl.modes } : undefined;
    if (!added && nextModes) delete nextModes[charId];
    setWishState(prev => ({ ...prev, chars: next }));
    onDeckPoolToggleWish('operator', charId, op?.name ?? charId, op?.tier ?? 1, added, { compTargetIds, matchKey });
    writePersistedWishlist(matchKey, { chars: next, traps: wishTraps, ...(nextModes ? { modes: nextModes } : {}) });
  };
  const toggleWishTrap = (trapId: string) => {
    const eq = pool.equips.find(e => e.trapId === trapId);
    if (scopedCompId) {
      const added = !wishTrapSet.has(trapId);
      onDeckPoolToggleWish('equip', trapId, eq?.name ?? trapId, eq?.tier ?? 1, added, {
        compId: scopedCompId,
        compTargetIds,
      });
      setStoreTick(t => t + 1);
      return;
    }
    const added = !wishTraps.includes(trapId);
    const prevWl = readPersistedWishlist(matchKey, true);
    const next = added ? [...wishTraps, trapId] : wishTraps.filter(id => id !== trapId);
    const nextModes = prevWl.modes ? { ...prevWl.modes } : undefined;
    if (!added && nextModes) delete nextModes[trapId];
    setWishState(prev => ({ ...prev, traps: next }));
    onDeckPoolToggleWish('equip', trapId, eq?.name ?? trapId, eq?.tier ?? 1, added, { compTargetIds, matchKey });
    writePersistedWishlist(matchKey, { chars: wishChars, traps: next, ...(nextModes ? { modes: nextModes } : {}) });
  };

  const matchedSuggestedOps = matchSuggestedPoolOperators(pool.operators, suggestedOperatorNames);
  const matchedSuggestedEquips = matchSuggestedPoolEquips(pool.equips, suggestedEquipNames);

  const importSuggestedTargets = () => {
    const batchItems = [
      ...matchedSuggestedOps.map(op => ({
        kind: 'operator' as const,
        id: op.charId,
        name: op.name,
        tier: op.tier,
      })),
      ...matchedSuggestedEquips.map(eq => ({
        kind: 'equip' as const,
        id: eq.trapId,
        name: eq.name,
        tier: eq.tier,
      })),
    ];
    if (!batchItems.length) return;
    if (scopedCompId) {
      onDeckPoolBatchAddWish(batchItems, {
        compId: scopedCompId,
        compTargetIds,
      });
      setStoreTick(t => t + 1);
      return;
    }
    onDeckPoolBatchAddWish(batchItems, { compTargetIds, matchKey });
    const matchedChars = matchedSuggestedOps.map(op => op.charId);
    const matchedTraps = matchedSuggestedEquips.map(eq => eq.trapId);
    const prevWl = readPersistedWishlist(matchKey, true);
    const nextChars = matchedChars.length ? [...new Set([...wishChars, ...matchedChars])] : wishChars;
    const nextTraps = matchedTraps.length ? [...new Set([...wishTraps, ...matchedTraps])] : wishTraps;
    setWishState({ chars: nextChars, traps: nextTraps });
    writePersistedWishlist(matchKey, { chars: nextChars, traps: nextTraps, ...(prevWl.modes ? { modes: prevWl.modes } : {}) });
  };

  const canImportSuggested = matchedSuggestedOps.length > 0 || matchedSuggestedEquips.length > 0;

  const ownBoardCharIds: string[] = [];
  const seenBoardIds = new Set<string>();
  for (const entry of boardTrackable) {
    const matched = pool.operators.find(op => op.charId === entry.id || op.name === entry.name);
    if (matched && !seenBoardIds.has(matched.charId)) {
      seenBoardIds.add(matched.charId);
      ownBoardCharIds.push(matched.charId);
    }
  }

  const trackOwnBoardTargets = () => {
    if (!ownBoardCharIds.length) return;
    if (scopedCompId) {
      const existingCompStubs = (compTargetIds ?? []).map(id => ({
        id,
        kind: (id.startsWith('trap_') ? 'equip' : 'operator') as 'operator' | 'equip',
        name: id,
        tier: 1,
        mode: 'track' as const,
      }));
      trackBoardNonGoldenOperators(report, {
        matchKey,
        nonGoldenOnly: true,
        compId: scopedCompId,
        existingCompEntries: existingCompStubs,
      });
      setStoreTick(t => t + 1);
      return;
    }
    const prevWl = readPersistedWishlist(matchKey, true);
    const batchItems = ownBoardCharIds.map(charId => {
      const op = pool.operators.find(o => o.charId === charId);
      return {
        kind: 'operator' as const,
        id: charId,
        name: op?.name ?? charId,
        tier: op?.tier ?? 1,
      };
    });
    onDeckPoolBatchAddWish(batchItems, { compTargetIds, matchKey });
    const nextChars = [...new Set([...wishChars, ...ownBoardCharIds])];
    setWishState(prev => ({ ...prev, chars: nextChars }));
    writePersistedWishlist(matchKey, { chars: nextChars, traps: wishTraps, ...(prevWl.modes ? { modes: prevWl.modes } : {}) });
  };

  const qRaw = query.trim();
  const kw = qRaw.toLowerCase();
  const filteredOperators = pool.operators.filter(op =>
    (tierFilter === 'all' || op.tier === tierFilter)
    && (!qRaw || matchesOperatorQuery(operatorSearchByKey.get(`${op.charId}:${op.tier}`) ?? op.name.toLowerCase(), qRaw, op.charId)),
  );
  const filteredEquips = pool.equips.filter(eq =>
    (tierFilter === 'all' || eq.tier === tierFilter)
    && (!kw || eq.name.toLowerCase().includes(kw)),
  );

  const maxTierCopies = Math.max(1, ...pool.tierSummary.map(t => Math.max(t.totalCopies, t.takenCopies)));
  const selfShopGoods = (selfSeat !== null ? report.lineups[selfSeat]?.shopGoods : undefined) ?? [];

  const compareDiff = summary.nextLevelAnyWishPerRoll !== null && summary.anyWishOperatorPerRoll !== null
    ? summary.nextLevelAnyWishPerRoll - summary.anyWishOperatorPerRoll
    : null;

  return (
    <div className="d-pool-shell">
      {/* 1. Top Control Strip: Live Shop Level + Sandbox Switcher + Import Comp */}
      <header className="d-pool-toolbar">
        <div className="d-pool-level-bar">
          <span
            className="d-pool-mode-pill"
            title={pool.isSingle
              ? '单人独立牌池，单卡上限以本局牌库为准'
              : '多人共用常规牌池，自选外援仅计入携带者的个人牌池'}
          >
            <Layers size={13} />
            {pool.isSingle ? '单人牌池' : '多人牌池'}
          </span>
          <div className="d-pool-tiers" role="group" aria-label="选择商店本数进行概率推演">
            {[1, 2, 3, 4, 5, 6].map(lv => (
              <button
                key={lv}
                type="button"
                aria-pressed={shopLevel === lv}
                data-live={liveShopLevel === lv}
                onClick={() => setManualLevel(lv === liveShopLevel ? null : lv)}
                title={liveShopLevel === lv ? `实局当前 ${lv} 本` : `模拟推演升至 ${lv} 本后的概率`}
              >
                {lv}本{liveShopLevel === lv ? '·实' : ''}
              </button>
            ))}
          </div>
          {manualLevel !== null && (
            <button type="button" className="d-button d-small" onClick={() => setManualLevel(null)}>
              <RefreshCw size={11} />同步实局({liveShopLevel}本)
            </button>
          )}
        </div>

        <div className="d-pool-actions">
          <span className="d-pool-slot-meta">
            单刷 <b>{summary.charSlots}</b> 干员 + <b>{summary.itemSlots}</b> 装备 · {summary.oddsReliable ? '可刷池' : '已核余量'} <b>{summary.availablePoolCopies}</b> 张
          </span>
          {onOpenShopTargets && (
            <button
              type="button"
              className="d-button d-small st-pool-trigger-btn"
              onClick={onOpenShopTargets}
              title="打开商店抓牌描框目标与位置校准"
            >
              <Crosshair size={12} />
              <span>商店描框</span>
            </button>
          )}
          {canImportSuggested ? (
            <button
              type="button"
              className="d-button d-small d-primary"
              onClick={importSuggestedTargets}
              title={compTitle ? `一键将「${compTitle}」核心干员与装备加入心仪追踪` : '导入当前跟打阵容核心'}
            >
              <Sparkles size={12} />导入当前阵容核心
            </button>
          ) : ownBoardCharIds.length > 0 ? (
            <button
              type="button"
              className="d-button d-small d-primary"
              onClick={trackOwnBoardTargets}
              title="一键将我当前场上在阵干员加入心仪追踪，方便算追三/追金概率"
            >
              <Sparkles size={12} />追踪我场上干员 ({ownBoardCharIds.length})
            </button>
          ) : null}
          {(effectiveWishChars.length > 0 || effectiveWishTraps.length > 0) && (
            <button
              type="button"
              className="d-button d-small"
              onClick={clearAllWish}
            >
              清空心仪 ({effectiveWishChars.length + effectiveWishTraps.length})
            </button>
          )}
        </div>
      </header>

      {/* 2. Dual Visual Dashboard: Wishlist Probability Gauge + Current vs Next Level + Tier Compression Chart */}
      <div className="d-pool-dashboard">
        <section className="d-chart-card d-pool-prob-panel" aria-label="心仪抽取概率仪表盘">
          <header className="d-chart-head">
            <span><b className="d-prts-slash">//</b>心仪抽取概率 · {shopLevel}本 ({summary.charSlots}格)</span>
            <small>按剩余牌池无放回抽样实时估算</small>
          </header>

          {effectiveWishChars.length === 0 && effectiveWishTraps.length === 0 ? (
            <div className="d-pool-empty-wish">
              <Star size={16} />
              <span>点击下方牌池中的任意干员或装备收藏为<strong>「心仪目标」</strong>，实时计算单刷概率、期望花费资金与升本收益对比。</span>
            </div>
          ) : !summary.oddsReliable ? (
            <div className="d-pool-empty-wish">
              可刷牌池容量待核，暂不估算干员概率
              {effectiveWishTraps.length > 0 && <span>心仪装备单刷 {fmtPct(summary.anyWishEquipPerRoll)}</span>}
            </div>
          ) : (
            <div className="d-pool-prob-body">
              <ProbGauge prob={summary.anyWishOperatorPerRoll} label="任一心仪干员" sub="单次刷新" chart={chart} />
              <div className="d-pool-prob-metrics">
                <div>
                  <small>5 次刷新出货率</small>
                  <b className="is-cyan">{fmtPct(summary.anyWishOperatorFiveRolls)}</b>
                </div>
                <div>
                  <small>期望刷出花费</small>
                  <b className="is-gold">
                    {summary.anyWishOperatorExpectedRolls !== null
                      ? `${rollsFmt.format(summary.anyWishOperatorExpectedRolls)} 资金`
                      : '池不可出'}
                  </b>
                </div>
                <div>
                  <small>心仪池内余量</small>
                  <b>{summary.wishlistOperatorRemaining} 张</b>
                </div>
                {effectiveWishTraps.length > 0 && (
                  <div>
                    <small>心仪装备单刷</small>
                    <b className="is-cyan">{fmtPct(summary.anyWishEquipPerRoll)}</b>
                  </div>
                )}
              </div>

              {summary.nextLevelShopLevel !== null && summary.nextLevelAnyWishPerRoll !== null && (
                <div className="d-pool-compare" aria-label="当前本与升一本概率对比">
                  <div className="d-pool-compare-head">
                    <span>当前 {shopLevel} 本 vs 升 {summary.nextLevelShopLevel} 本</span>
                    <b data-positive={(compareDiff ?? 0) > 0.005} data-negative={(compareDiff ?? 0) < -0.005}>
                      {compareDiff !== null
                        ? compareDiff > 0.005
                          ? `+${pctFmt.format(compareDiff * 100)}% · 建议升本`
                          : compareDiff < -0.005
                            ? `${pctFmt.format(compareDiff * 100)}% · 建议当前本搜`
                            : '基本持平'
                        : '—'}
                    </b>
                  </div>
                  <div className="d-pool-compare-bars">
                    <div className="d-pool-cmp-row">
                      <small>{shopLevel}本</small>
                      <span className="d-bar-track d-bar-axis-grid"><i className="is-out" style={{ width: `${Math.max(4, summary.anyWishOperatorPerRoll * 100)}%` }} /></span>
                      <b>{fmtPct(summary.anyWishOperatorPerRoll)}</b>
                    </div>
                    <div className="d-pool-cmp-row">
                      <small>{summary.nextLevelShopLevel}本</small>
                      <span className="d-bar-track d-bar-axis-grid"><i className="is-ochre" style={{ width: `${Math.max(4, summary.nextLevelAnyWishPerRoll * 100)}%` }} /></span>
                      <b>{fmtPct(summary.nextLevelAnyWishPerRoll)}</b>
                    </div>
                    <div className="d-pool-cmp-scale" aria-hidden="true">
                      <span />
                      <div><small>0%</small><small>50%</small><small>100%</small></div>
                      <span />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Tier Pool Distribution & Compression SVG Stacked Bar Chart (Endfield Supply Blue + Consumed Ochre) */}
        <section className="d-chart-card d-pool-tier-chart" aria-label="各阶牌池余量与消耗分布">
          <header className="d-chart-head">
            <span><b className="d-prts-slash">//</b>各阶牌池余量与消耗</span>
            <div className="d-round-trend-legend">
              <span><i className="is-rem" style={{ background: chart.blue }} />池中余量</span>
              <span><i className="is-taken" style={{ background: chart.ochre }} />已抽消耗</span>
            </div>
          </header>
          <div ref={tierChartHostRef} className="d-chart-svg-host">
            {(() => {
              const { top: yTop, ticks } = niceTicks(Math.max(5, maxTierCopies), 3);
              const axisFont = Math.max(10, Math.round(10 * tierChartFontFactor * 10) / 10);
              const w = tierChartWidth;
              const h = Math.round(138 + (tierChartFontFactor - 1) * 26);
              const padL = Math.round(30 + (tierChartFontFactor - 1) * 8);
              const padR = 10;
              const padT = Math.round(18 + (tierChartFontFactor - 1) * 6);
              const padB = Math.round(22 + (tierChartFontFactor - 1) * 8);
              const innerW = Math.max(120, w - padL - padR);
              const innerH = Math.max(60, h - padT - padB);
              const baseY = padT + innerH;
              const colW = innerW / 6;
              const barW = Math.min(34, Math.max(16, colW * 0.44));
              return (
                <svg
                  className="d-prts-svg d-tier-svg"
                  viewBox={`0 0 ${w} ${h}`}
                  style={{ height: `${h}px` }}
                  role="img"
                  aria-label="各阶干员池余量与消耗堆叠柱状图"
                >
                  <defs>
                    <pattern id={`tier-grid-${gridId}`} width="20" height="20" patternUnits="userSpaceOnUse">
                      <path d="M 20 0 L 0 0 0 20" fill="none" stroke={chart.gridSubtle} strokeWidth="1" />
                    </pattern>
                  </defs>
                  <rect x={padL} y={padT} width={innerW} height={innerH} fill={chart.plotBg} />
                  <rect x={padL} y={padT} width={innerW} height={innerH} fill={`url(#tier-grid-${gridId})`} />
                  {ticks.map((tick, idx) => {
                    const y = baseY - (tick / yTop) * innerH;
                    return (
                      <g key={tick}>
                        <line
                          x1={padL}
                          y1={y}
                          x2={w - padR}
                          y2={y}
                          stroke={idx === 0 ? chart.axisLine : chart.gridLine}
                          strokeWidth={idx === 0 ? 1.2 : 1}
                          strokeDasharray={idx === 0 ? undefined : '3 3'}
                        />
                        <text x={padL - 5} y={y + axisFont * 0.35} textAnchor="end" fill={chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_NUM}>
                          {formatAxisNumber(tick)}
                        </text>
                      </g>
                    );
                  })}
                  {pool.tierSummary.map((ts, idx) => {
                    const unlocked = ts.tier <= shopLevel;
                    const active = tierFilter === ts.tier;
                    const x0 = padL + idx * colW;
                    const cx = x0 + colW / 2;
                    const remH = !ts.capacityUnverified && ts.remainingCopies > 0 ? Math.max(2, (ts.remainingCopies / yTop) * innerH) : 0;
                    const label = ts.capacityUnverified ? `已抽 ${ts.takenCopies}` : `${ts.remainingCopies}/${ts.totalCopies}`;
                    const takenH = ts.takenCopies > 0 ? Math.max(2, (ts.takenCopies / yTop) * innerH) : 0;
                    const totalH = remH + takenH;
                    return (
                      <g
                        key={ts.tier}
                        className="d-trend-svg-col"
                        opacity={unlocked ? 1 : 0.45}
                        role="button"
                        tabIndex={0}
                        aria-label={`${TIER_ROMAN[ts.tier]}本，${label}`}
                        onClick={() => setTierFilter(prev => (prev === ts.tier ? 'all' : ts.tier))}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setTierFilter(prev => (prev === ts.tier ? 'all' : ts.tier)); } }}
                      >
                        <title>{`${TIER_ROMAN[ts.tier]} 阶（${ts.tier}本）· ${ts.operatorKinds} 名干员 · ${ts.capacityUnverified ? '容量待核' : `剩余 ${label} 张`}（已抽 ${ts.takenCopies}）`}</title>
                        <rect x={x0 + 3} y={padT} width={colW - 6} height={innerH} fill={active ? chart.ochreSoft : 'transparent'} />
                        {active && <rect x={x0 + 3} y={padT} width={colW - 6} height="2" fill={chart.ochreBright} />}
                        {remH > 0 && (
                          <rect x={cx - barW / 2} y={baseY - remH} width={barW} height={remH} fill={chart.blue} />
                        )}
                        {takenH > 0 && (
                          <rect x={cx - barW / 2} y={baseY - totalH - (remH > 0 ? 1 : 0)} width={barW} height={takenH} fill={chart.ochre} />
                        )}
                        <text x={cx} y={baseY - totalH - 5} textAnchor="middle" fill={chart.labelStrong} fontSize={axisFont} fontWeight="700" fontFamily={PRTS_FONT_NUM}>
                          {label}
                        </text>
                        <text x={cx} y={h - 5} textAnchor="middle" fill={active ? chart.ochreBright : chart.labelMuted} fontSize={axisFont} fontFamily={PRTS_FONT_NUM}>
                          {unlocked ? `${TIER_ROMAN[ts.tier]}本` : `🔒${TIER_ROMAN[ts.tier]}`}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              );
            })()}
          </div>
        </section>
      </div>

      {/* Current Self Shop Shelf Preview (when available) */}
      {selfShopGoods.length > 0 && (
        <section className="d-pool-shelf" aria-label="当前商店货架在售">
          <span className="d-pool-shelf-label"><Store size={13} />当前货架</span>
          <div className="d-pool-shelf-items">
            {selfShopGoods.map(g => {
              const isWished = (g.charId && wishCharSet.has(g.charId)) || (g.trapId && wishTrapSet.has(g.trapId));
              return (
                <span key={`${g.slot}-${g.name}`} className={`d-shelf-chip${isWished ? ' is-wished' : ''}`}>
                  {g.kind === 'operator' ? <CompactOperatorBadge name={g.name} charId={g.charId} size={18} /> : <EquipIcon trapId={g.trapId} name={g.name} size={18} />}
                  <b>{g.name}</b>
                  <small>{g.price}金{g.frozen ? ' · 冻' : ''}</small>
                </span>
              );
            })}
          </div>
        </section>
      )}

      {/* 3. Wishlisted Operators & Equips Detailed Tracker */}
      {(summary.operatorOdds.length > 0 || summary.equipOdds.length > 0) && (
        <section className="d-pool-wishlist" aria-label="心仪目标实时概率追踪">
          <header className="d-tele-subhead">
            <span><Star size={13} />心仪目标实时追踪（{summary.operatorOdds.length} 干员 · {summary.equipOdds.length} 装备）</span>
            <small>金卡按实际合成张数扣除，自选外援只扣本人持有量</small>
          </header>

          <div className="d-wish-cards">
            {summary.operatorOdds.map(item => {
              const op = item.operator;
              const selfCount = selfSeat !== null ? (op.takenBy[selfSeat] ?? 0) : 0;
              const peerEntries = REPORT_SEATS
                .filter(s => s !== selfSeat && (op.takenBy[s] ?? 0) > 0)
                .map(s => ({ seat: s, count: op.takenBy[s]! }));
              const peerTotal = peerEntries.reduce((s, p) => s + p.count, 0);
              const cap = Math.max(1, op.totalCopies);
              const selfW = (Math.min(cap, selfCount) / cap) * 100;
              const peerW = (Math.min(cap - Math.min(cap, selfCount), peerTotal) / cap) * 100;
              const remW = op.remaining === null ? 0 : (op.remaining / cap) * 100;
              const inMyShop = selfSeat !== null && op.inShopSeats.includes(selfSeat);

              return (
                <article key={`${op.charId}:${op.tier}:${op.personalSeat ?? 0}`} className="d-wish-card" data-status={item.status}>
                  <div className="d-wish-top">
                    <CompactOperatorBadge name={op.name} charId={op.charId} size={28} />
                    <div className="d-wish-ident">
                      <strong>
                        <span className="d-op-name-clip" title={op.name}>{op.name}</span>
                        <span className={`d-tier-tag t-${op.tier}`}>{TIER_ROMAN[op.tier]}</span>
                        {inMyShop && <span className="d-shelf-hit">货架在售</span>}
                      </strong>
                      <small>
                        {op.remaining === null ? `已抽 ${op.takenTotal}` : <>剩 <b>{op.remaining}</b>/{op.totalCopies}</>}
                        {selfCount > 0 ? ` · 我拿${selfCount}` : ''}
                        {peerTotal > 0
                          ? ` · 队友${peerTotal}（${peerEntries.map(p => `${seatDisplayText(p.seat, report).slice(0, 4)}×${p.count}`).join(' ')}）`
                          : ''}
                      </small>
                    </div>
                    <div className="d-wish-odds">
                      {item.status === 'unverified' || (item.unlocked && !item.oddsReliable) ? <small>牌池待核</small> : item.unlocked && item.oddsReliable ? (
                        <>
                          <b className={item.status === 'empty' ? 'is-loss' : 'is-gold'}>{fmtPct(item.perRollProb)}</b>
                          <small>
                            {item.expectedRolls !== null ? `均 ${rollsFmt.format(item.expectedRolls)} 刷` : '池已抽空'}
                          </small>
                        </>
                      ) : (
                        <>
                          <b className="is-locked"><Lock size={11} />{op.tier}本解锁</b>
                          <small>
                            {item.nextTierRollProb !== null ? `升${op.tier}本 ${fmtPct(item.nextTierRollProb)}` : ''}
                          </small>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      className="d-wish-star is-active"
                      aria-label={`取消收藏 ${op.name}`}
                      onClick={() => toggleWishChar(op.charId)}
                    >
                      <Star size={14} fill="currentColor" />
                    </button>
                  </div>

                  {/* 3-Segment Shared Pool Copy Bar: Self (Gold) | Peers (Pink) | Remaining (Cyan) */}
                  {op.remaining !== null && <div className="d-copy-bar" title={`我持有 ${selfCount} · 队友持有 ${peerTotal} · 池中剩余 ${op.remaining}/${op.totalCopies}`}>
                    {selfW > 0 && <i className="is-self" style={{ width: `${selfW}%` }} />}
                    {peerW > 0 && <i className="is-peer" style={{ width: `${peerW}%` }} />}
                    {remW > 0 && <i className="is-rem" style={{ width: `${remW}%` }} />}
                  </div>}

                  <div className="d-wish-foot">
                    {op.remaining === 0 && (
                      <span className="d-pool-warn"><AlertTriangle size={11} />牌池已空</span>
                    )}
                    {item.status === 'scarce' && (
                      <span className="d-pool-caution"><AlertTriangle size={11} />牌池告急</span>
                    )}
                    {item.oddsReliable && item.unlocked && op.remaining !== null && op.remaining > 0 && (
                      <span>5刷 {fmtPct(item.fiveRollProb)} · 10刷 {fmtPct(item.tenRollProb)}</span>
                    )}
                    {item.tripleDiscoverProb !== null && (
                      <span className="d-discover-hint">三连升阶三选一：{fmtPct(item.tripleDiscoverProb)}</span>
                    )}
                  </div>
                </article>
              );
            })}

            {summary.equipOdds.map(item => {
              const eq = item.equip;
              const inMyShop = selfSeat !== null && eq.inShopSeats.includes(selfSeat);
              return (
                <article key={eq.trapId} className="d-wish-card is-equip" data-status={item.unlocked ? 'healthy' : 'locked'}>
                  <div className="d-wish-top">
                    <EquipIcon trapId={eq.trapId} name={eq.name} size={28} />
                    <div className="d-wish-ident">
                      <strong>
                        <span className="d-op-name-clip" title={eq.name}>{eq.name}</span>
                        <span className={`d-tier-tag t-${eq.tier}`}>{TIER_ROMAN[eq.tier]}</span>
                        {inMyShop && <span className="d-shelf-hit">货架在售</span>}
                      </strong>
                      <small>
                        全队已持 {eq.takenTotal} 件 · {item.unlocked ? `当前 ${summary.availableEquipKinds} 种装备池` : `需升至 ${eq.tier} 本`}
                      </small>
                    </div>
                    <div className="d-wish-odds">
                      {item.unlocked ? (
                        <>
                          <b className="is-green">{fmtPct(item.perRollProb)}</b>
                          <small>{item.expectedRolls !== null ? `均 ${rollsFmt.format(item.expectedRolls)} 刷` : '—'}</small>
                        </>
                      ) : (
                        <b className="is-locked"><Lock size={11} />{eq.tier}本解锁</b>
                      )}
                    </div>
                    <button
                      type="button"
                      className="d-wish-star is-active"
                      aria-label={`取消收藏 ${eq.name}`}
                      onClick={() => toggleWishTrap(eq.trapId)}
                    >
                      <Star size={14} fill="currentColor" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. Full Match Deck Pool Browser (Operators / Equips) */}
      <section className="d-pool-browser" aria-label="当局可用牌池浏览器">
        <div className="d-pool-browser-head">
          <div className="d-tele-seg-btns" role="group" aria-label="牌池类型">
            <button type="button" aria-pressed={browseTab === 'operators'} onClick={() => setBrowseTab('operators')}>
              干员牌池 ({pool.operators.length})
            </button>
            <button type="button" aria-pressed={browseTab === 'equips'} onClick={() => setBrowseTab('equips')}>
              装备牌池 ({pool.equips.length})
            </button>
          </div>

          <div className="d-pool-tier-pills" role="group" aria-label="按等阶筛选">
            <button type="button" aria-pressed={tierFilter === 'all'} onClick={() => setTierFilter('all')}>全部</button>
            {[1, 2, 3, 4, 5, 6].map(t => (
              <button key={t} type="button" aria-pressed={tierFilter === t} onClick={() => setTierFilter(t)}>
                {TIER_ROMAN[t]}
              </button>
            ))}
          </div>

          <label className="d-pool-search">
            <Search size={13} />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={browseTab === 'operators' ? '搜干员/拼音/俗称/盟约' : '搜装备名称'}
            />
          </label>
        </div>

        {browseTab === 'operators' ? (
          <div className="d-pool-grid">
            {filteredOperators.map(op => {
              const wished = wishCharSet.has(op.charId);
              const odds = computeOperatorOdds(pool, op, shopLevel, selfSeat);
              const rollText = !odds.unlocked ? `${op.tier}本解锁` : odds.oddsReliable ? `单刷 ${fmtPct(odds.perRollProb)}` : '';
              const remPct = op.remaining !== null && op.totalCopies > 0 ? (op.remaining / op.totalCopies) * 100 : 0;
              return (
                <button
                  key={`${op.charId}:${op.tier}:${op.personalSeat ?? 0}`}
                  type="button"
                  className="d-pool-card"
                  data-wished={wished}
                  data-status={odds.status}
                  onClick={() => toggleWishChar(op.charId)}
                  title={op.remaining === null ? `${op.name} · 已抽 ${op.takenTotal} 张 · 容量待核`
                    : `${op.name}（${TIER_ROMAN[op.tier]}阶）· 剩余 ${op.remaining}/${op.totalCopies} 张${rollText ? ` · ${rollText}` : ''} · 点击收藏为心仪目标`}
                >
                  <CompactOperatorBadge name={op.name} charId={op.charId} size={26} />
                  <div className="d-pool-card-info">
                    <div className="d-pool-card-top">
                      <strong>{op.name}</strong>
                      <span className={`d-tier-tag t-${op.tier}`}>{TIER_ROMAN[op.tier]}</span>
                    </div>
                    <div className="d-pool-card-bar">
                      <span className="d-micro-track"><i className={odds.status === 'scarce' || odds.status === 'empty' ? 'is-leak' : 'is-help'} style={{ width: `${remPct}%` }} /></span>
                      <small>{op.remaining === null ? '容量待核' : `${op.remaining}/${op.totalCopies}`}</small>
                    </div>
                    <div className="d-pool-card-foot">
                      {op.remaining !== null && rollText && <span>{rollText}</span>}
                      {op.takenTotal > 0 && <small>已拿 {op.takenTotal}</small>}
                    </div>
                  </div>
                  <Star size={13} className="d-card-star" fill={wished ? 'currentColor' : 'none'} />
                </button>
              );
            })}
          </div>
        ) : (
          <div className="d-pool-grid">
            {filteredEquips.map(eq => {
              const wished = wishTrapSet.has(eq.trapId);
              const odds = computeEquipOdds(pool, eq, shopLevel);
              return (
                <button
                  key={eq.trapId}
                  type="button"
                  className="d-pool-card"
                  data-wished={wished}
                  data-status={odds.unlocked ? 'healthy' : 'locked'}
                  onClick={() => toggleWishTrap(eq.trapId)}
                  title={`${eq.name}（${TIER_ROMAN[eq.tier]}阶装备）· 全队已持 ${eq.takenTotal} 件 · 单刷 ${fmtPct(odds.perRollProb)} · 点击收藏为心仪装备`}
                >
                  <EquipIcon trapId={eq.trapId} name={eq.name} size={26} />
                  <div className="d-pool-card-info">
                    <div className="d-pool-card-top">
                      <strong>{eq.name}</strong>
                      <span className={`d-tier-tag t-${eq.tier}`}>{TIER_ROMAN[eq.tier]}</span>
                    </div>
                    <div className="d-pool-card-foot">
                      <span>{odds.unlocked ? `单刷 ${fmtPct(odds.perRollProb)}` : `${eq.tier}本解锁`}</span>
                      {eq.takenTotal > 0 && <small>已持 {eq.takenTotal}</small>}
                    </div>
                  </div>
                  <Star size={13} className="d-card-star" fill={wished ? 'currentColor' : 'none'} />
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
