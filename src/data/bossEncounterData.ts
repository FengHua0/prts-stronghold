// 青逝痕 Tenkinoko 制作
import data from './bossEncounters.json';

// 首领血量默认取终极模拟共享血池，其余面板为未叠加回合增益的关卡基础值。
// 随行数量指单人场、双人场的固定编排，不是全队人数。
export const BOSS_RESEARCH_SOURCE = 'ArknightsGameData · act3autochess V3_1_1';

export type BossStats = readonly [hp: number, attack: number, defense: number, resistance: number, interval: number, speed: number];
type Attendant = readonly [name: string, category: '固定随行' | '领袖部件', solo: number, pair: number, stats: BossStats, healthUnit?: '次'];
export interface BossWave {
  stats: BossStats;
  attendants: readonly Attendant[];
}
export interface BossEncounter {
  id: string;
  name: string;
  rounds: { 14: BossWave; 15?: BossWave };
}

export const BOSS_ENCOUNTERS = data.encounters as unknown as readonly BossEncounter[];
const bloodByEnemy: Record<string, Record<string, number>> = data.bloodByEnemy;

export function bossModeHp(enemyId: string, mode: string): number | undefined {
  const blood = bloodByEnemy[enemyId];
  return blood && Object.hasOwn(blood, mode) ? blood[mode] : undefined;
}
