import { hypergeometricAtLeastOne, repeatedRollProb } from '../desktop/deckPoolMath';

interface DeckLabInput {
  poolTotal: number;
  targetRemaining: number;
  shopSlots: number;
  exactTierTotal: number;
}

export default function DeckLabMetrics({ poolTotal, targetRemaining, shopSlots, exactTierTotal }: DeckLabInput) {
  const perRollProb = hypergeometricAtLeastOne(poolTotal, targetRemaining, shopSlots);
  const fiveRollProb = repeatedRollProb(perRollProb, 5);
  const tripleDiscoverProb = hypergeometricAtLeastOne(exactTierTotal, targetRemaining, 3);
  return (
    <div className="wp-decklab-metrics">
      <div className="wp-decklab-metric is-accent">
        <small>单刷命中率</small>
        <strong>{(perRollProb * 100).toFixed(1)}%</strong>
      </div>
      <div className="wp-decklab-metric">
        <small>5连刷出率</small>
        <strong>{(fiveRollProb * 100).toFixed(1)}%</strong>
      </div>
      <div className="wp-decklab-metric">
        <small>三连升阶三选一</small>
        <strong>{(tripleDiscoverProb * 100).toFixed(1)}%</strong>
      </div>
      <div className="wp-decklab-metric">
        <small>期望刷新次数</small>
        <strong>{perRollProb > 0 ? `${(1 / perRollProb).toFixed(1)} 次` : '—'}</strong>
      </div>
    </div>
  );
}
