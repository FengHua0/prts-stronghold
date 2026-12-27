import { memo, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Layers, RotateCcw, Search, Star } from 'lucide-react';
import { OperatorAvatar } from '../components/OperatorAvatar';
import { buildOperatorSearchIndex, matchesOperatorQuery } from '../data/operatorSearchAlias';
import { readBattleReport, REPORT_SEATS } from '../desktop/battleReportData';
import type { DeckPoolEquip, DeckPoolOperator, DeckPoolSnapshot } from '../desktop/combatTelemetry';
import { computeEquipOdds, computeOperatorOdds, computeWishlistSummary } from '../desktop/deckPoolMath';
import type { PersistedWishlist } from '../desktop/deckWishlistStorage';
import { EquipIcon } from '../desktop/EquipIcon';
import { onDeckPoolToggleWish, syncWishlistWithShopTargets, type ShopTargetUserState } from '../desktop/shopTargetStore';
import type { MobileCaptureState } from './MobileCapturePanel';
import { mobileDeckMatchKey, resolveMobileTargets, type BuildAndroidShopTargetsInput } from './MobileShopTargetSheet';
import './mobileDeckPool.css';

type Card = DeckPoolOperator | DeckPoolEquip;
type Tab = '心仪' | '干员' | '装备';
type DeckProps = Pick<BuildAndroidShopTargetsInput, 'comp' | 'round' | 'liveShopLevel' | 'bannedCovenants' | 'bannedOperators'> & {
  wishlist?: PersistedWishlist;
  active: boolean;
  capture: MobileCaptureState | null;
  userState: ShopTargetUserState;
};

// Android 的实时桥与副屏使用同一份 lineups，交给战报解析器处理金卡、外援和淘汰回流。
export function readMobileDeckPool(cap: MobileCaptureState | null) {
  if (!cap || !mobileDeckMatchKey(cap)) return null;
  const seats = cap.seats ?? [];
  const report = readBattleReport({
    capture: { match: cap.matchSerial, round: cap.round, self: cap.selfSeat, phase: cap.phase },
    players: Object.fromEntries(seats.filter(s => s.isSelf || s.hp >= 0 || s.shopLevel > 0 || s.eliminated)
      .map(s => [s.seat, s.name])),
    eliminated: Object.fromEntries(seats.filter(s => s.eliminated || s.elimRound)
      .map(s => [s.seat, s.elimRound || cap.round])),
    rounds: {},
    battle_config: { mode_id: cap.mode_id, stage_id: cap.stage_id, banned_bonds: cap.banned_bonds,
      banned_operators: cap.bannedOperators },
    lineups: cap.lineups, shop_levels: cap.shopLevels, deck_pool: cap.deck_pool,
  }, { assumeCurrentSeason: true });
  return report.deckPool;
}

function cardId(card: Card) {
  return 'charId' in card ? card.charId : card.trapId;
}

const pct = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
function probability(value: number | null) {
  if (value === null) return '待核';
  return value > 0 && value < 0.001 ? '<0.1%' : pct.format(value);
}

export function toggleMobileDeckWish(card: Card, added: boolean, matchKey: string, compId?: string, compTargetIds?: string[]) {
  const kind = 'charId' in card ? 'operator' : 'equip';
  const id = cardId(card);
  onDeckPoolToggleWish(kind, id, card.name, card.tier, added, { compId, compTargetIds, matchKey });
  if (!compId) {
    const entry = { id, kind } as const;
    syncWishlistWithShopTargets(matchKey, added ? { addEntry: entry } : { removeEntry: entry });
  }
}

function DeckContents({ pool, matchKey, ...props }: DeckProps & { pool: DeckPoolSnapshot; matchKey: string; capture: MobileCaptureState }) {
  const [tab, setTab] = useState<Tab>('心仪');
  const [tier, setTier] = useState(0);
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [manualLevel, setManualLevel] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const { comp, round, liveShopLevel, bannedCovenants, bannedOperators, wishlist, userState, capture } = props;
  const self = capture.selfSeat || (pool.isSingle ? 1 : null);
  const level = manualLevel ?? liveShopLevel ?? 1;
  const { derived, targets } = useMemo(() => resolveMobileTargets({
    comp, round, liveShopLevel, bannedCovenants, bannedOperators,
  }, userState, wishlist), [comp, round, liveShopLevel, bannedCovenants, bannedOperators, wishlist, userState]);
  const wishes = useMemo(() => new Set(targets.map(t => t.id)), [targets]);
  const summary = useMemo(() => computeWishlistSummary(pool, level, wishes, wishes, self), [pool, level, wishes, self]);
  const rows = useMemo(() => {
    const cards: Card[] = [];
    if (tab !== '装备') cards.push(...pool.operators.filter(o => o.personalSeat == null || o.personalSeat === self));
    if (tab !== '干员') cards.push(...pool.equips);
    return cards.filter(card => {
      const id = cardId(card);
      if (tab === '心仪') return wishes.has(id);
      if (tier && tier !== card.tier) return false;
      return !query || matchesOperatorQuery(buildOperatorSearchIndex(card.name, id,
        'charId' in card ? card.covenants.join(' ') : ''), query, id);
    });
  }, [pool, self, wishes, tab, tier, query]);
  const resetList = () => {
    setDetail('');
    if (list.current) list.current.scrollTop = 0;
  };
  const choose = (next: Tab) => {
    setTab(next);
    setTier(0);
    setQuery('');
    resetList();
  };
  const hasOps = summary.operatorOdds.length > 0;
  const hasEquips = summary.equipOdds.length > 0;
  const opChance = hasOps ? probability(summary.anyWishOperatorPerRoll) : '—';
  const equipChance = hasEquips ? probability(summary.anyWishEquipPerRoll) : '—';
  const count = summary.operatorOdds.length + summary.equipOdds.length;
  return (
    <section className="m-deck" aria-label="当局牌库">
      <div className="m-deck-summary">
        <div className="m-deck-top">
          <button type="button" aria-expanded={expanded} aria-label="心仪概率详情" onClick={() => setExpanded(v => !v)}>
            <Layers size={14} />{!hasOps && hasEquips ? '装备' : '心仪'} {!hasOps && hasEquips ? equipChance : opChance}
            <ChevronDown size={13} />
          </button>
          <span>{manualLevel !== null || !liveShopLevel ? '推演' : '实局'}</span>
          <div className="m-deck-step">
            <button type="button" disabled={level <= 1} aria-label="降低本数" onClick={() => setManualLevel(level - 1)}><ChevronLeft size={15} /></button>
            <b>{level} 本</b>
            <button type="button" disabled={level >= 6} aria-label="提高本数" onClick={() => setManualLevel(level + 1)}><ChevronRight size={15} /></button>
          </div>
          {manualLevel !== null && <button type="button" aria-label="跟随实局" title="跟随实局" onClick={() => setManualLevel(null)}><RotateCcw size={14} /></button>}
        </div>
        <div className="m-deck-stats" hidden={!expanded}>
          <span>干员单刷<b>{opChance}</b></span>
          <span>干员 5 刷<b>{hasOps ? probability(summary.anyWishOperatorFiveRolls) : '—'}</b></span>
          <span>装备单刷<b>{equipChance}</b></span>
          <span>升本单刷<b>{hasOps && level < 6 ? probability(summary.nextLevelAnyWishPerRoll) : '—'}</b></span>
        </div>
      </div>
      <div className="m-deck-tools">
        <div className="m-deck-seg" role="group" aria-label="牌库类型">
          {(['心仪', '干员', '装备'] as const).map(t =>
            <button type="button" key={t} aria-pressed={tab === t} onClick={() => choose(t)}>{t}{t === '心仪' && ` ${count}`}</button>)}
        </div>
        {tab === '心仪' ? <span>{summary.oddsReliable ? `可刷 ${summary.availablePoolCopies} 张` : '容量待核'}</span> :
          <label><Search size={13} /><input type="search" aria-label="搜索牌库" placeholder={tab === '干员' ? '干员 / 拼音 / 盟约' : '装备名'}
            value={query} onChange={e => { setQuery(e.target.value); resetList(); }} /></label>}
      </div>
      {tab !== '心仪' && <div className="m-deck-seg m-deck-tiers" role="group" aria-label="筛选阶级">
        {[0, 1, 2, 3, 4, 5, 6].map(t => <button type="button" key={t} aria-pressed={tier === t}
          onClick={() => { setTier(t); resetList(); }}>{t || '全部'}</button>)}
      </div>}
      <div className="m-deck-labels"><span>名称</span><span>{tab === '装备' ? '持有' : '余量'}</span><span>单刷</span><span>5 刷</span><span>心仪</span></div>
      <div className="m-deck-list" ref={list}>
        {rows.map(card => {
          const id = cardId(card);
          const key = `${id}:${card.tier}:${'personalSeat' in card ? card.personalSeat : ''}`;
          const wished = wishes.has(id);
          const open = detail === key;
          const odds = 'charId' in card ? computeOperatorOdds(pool, card, level, self) : computeEquipOdds(pool, card, level);
          return (
            <div className="m-deck-entry" key={key}>
              <button className="m-deck-row" type="button" aria-label={`${card.name}持有详情`} aria-expanded={open}
                onClick={() => setDetail(open ? '' : key)}>
                <span className="m-deck-name">
                  <span className="m-deck-icon">
                    {'charId' in card ? <OperatorAvatar name={card.name} size="sm" showName={false} showTier={false} /> :
                      <EquipIcon trapId={id} name={card.name} size={26} />}
                    <b>{card.tier}</b>
                  </span>
                  <span>{card.name}{self && card.inShopSeats.includes(self) ? <small>在售</small> : null}</span>
                </span>
                <span>{'charId' in card ? card.remaining === null ? '待核' : `${card.remaining}/${card.totalCopies}` : `${card.takenTotal} 件`}</span>
                {!odds.unlocked ? <span className="m-deck-locked">{card.tier} 本解锁</span> :
                  <><span>{probability(odds.perRollProb)}</span><b>{probability(odds.fiveRollProb)}</b></>}
              </button>
              <button type="button" className="m-deck-star" aria-label={`心仪${card.name}`} aria-pressed={wished}
                onClick={() => toggleMobileDeckWish(card, !wished, matchKey, comp?.id, derived.map(t => t.id))}>
                <Star size={15} fill={wished ? 'currentColor' : 'none'} />
              </button>
              {open && <div className="m-deck-hold">
                {REPORT_SEATS.map(s => <span key={s}>{s === self ? '我' : `${s} 席`} <b>{card.takenBy[s] ?? 0}</b></span>)}
                {odds.expectedRolls !== null && <span>预期 {odds.expectedRolls.toFixed(1)} 刷</span>}
              </div>}
            </div>
          );
        })}
        {!rows.length && <div className="m-deck-empty">{tab === '心仪' ? '暂无心仪目标' : '没有匹配的牌'}
          <button type="button" onClick={() => choose(tab === '心仪' ? '干员' : tab)}>{tab === '心仪' ? '选择干员' : '查看全部'}</button>
        </div>}
      </div>
    </section>
  );
}

function MobileDeckPool(props: DeckProps) {
  const pool = useMemo(() => readMobileDeckPool(props.capture), [props.capture]);
  const matchKey = mobileDeckMatchKey(props.capture);
  if (!pool || !matchKey || !props.capture) return <div className="m-deck-empty"><Layers size={20} />等待本局牌库同步</div>;
  return <DeckContents key={matchKey} {...props} capture={props.capture} matchKey={matchKey} pool={pool} />;
}

export default memo(MobileDeckPool, (prev, next) => !prev.active && !next.active);
