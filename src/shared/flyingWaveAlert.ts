import { flying } from './flyingEnemies.json';

const flyingIds = new Set(flying);

interface ForecastWave {
  round: number;
  enemies: readonly { id: string; name: string; count: number | null }[];
}

// Only inspect the forecast's selected wave, never search ahead for a flying one.
export function flyingWaveAlert(matchKey: string, wave: ForecastWave | null, dismissedRoundKey: string | null) {
  if (!wave || !matchKey || wave.round < 1) return null;
  const roundKey = `${matchKey}:${wave.round}`;
  if (roundKey === dismissedRoundKey) return null;
  const enemies = wave.enemies.filter(enemy => flyingIds.has(enemy.id) && enemy.count !== 0);
  const lead = enemies[0];
  if (!lead) return null;
  const count = lead.count === null ? '' : ` ×${lead.count}`;
  const rest = enemies.length > 1 ? ` 等${enemies.length}种` : '';
  return {
    roundKey,
    label: `R${String(wave.round).padStart(2, '0')} 飞行怪`,
    summary: `${lead.name}${count}${rest}`,
  };
}
