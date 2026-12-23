import { readBattleReport } from '../src/desktop/battleReportData';
import type { ReportRecord } from '../src/desktop/battleReports';
import { demoReport } from '../src/desktop/demo/battleReportFixture';

export function heavyReportHistory(): ReportRecord[] {
  const coop = demoReport('coop_boss');
  const battleRounds: Record<number, object> = coop.rounds;
  const telemetry = demoReport('quick_r9').telemetry!;
  const rounds = Array.from({ length: 15 }, (_, i) => i + 1);
  const lineup = {
    ...coop.lineups![2],
    bench: ['黑键', '玛恩纳'],
    active_bonds: ['先锋', '术师', '辅助'].map(name => ({ name, count: 2, active: true })),
  };
  const sample = readBattleReport({
    ...coop,
    capture: { ...coop.capture, round: 15 },
    battle_config: { ...coop.battle_config, catalog_version: 'V3_1_1' },
    rounds: { ...battleRounds, 15: { ...battleRounds[14], boss_plan: { id: 'boss_8', hidden: true } } },
    round_lineups: Object.fromEntries(rounds.map(n => [n, { 1: lineup, 2: lineup, 3: lineup, 4: lineup }])),
    telemetry: { ...telemetry, rounds: Object.fromEntries(rounds.map(n => [n, telemetry])) },
  });
  return Array.from({ length: 60 }, (_, index) => {
    const match = 60 - index;
    const seenAt = 1796167000000 + match * 60000;
    const storageId = `report-${seenAt}-${match}`;
    return {
      key: `saved:${storageId}`, storageId, seenAt, label: `本地对局 ${match}`,
      report: { ...structuredClone(sample), match, continuity: match.toString(16).padStart(32, '0') },
    };
  });
}
