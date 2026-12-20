// 青逝痕 Tenkinoko 制作
function range(first: number, last: number) {
  const label = (n: number) => 'R' + String(n).padStart(2, '0');
  return first === last ? label(first) : label(first) + '–' + label(last);
}

/** 只列实际收到的普通波次。两段之间可以确认缺口，末尾不按固定局长推断。 */
export function describeWaveCoverage(
  rounds: readonly number[], source: 'plan' | 'battle' = 'plan', hasLeader = false,
): string {
  const sorted = [...new Set(rounds.filter(n => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!sorted.length) {
    if (source === 'battle') return '暂无普通波次实战编排';
    return hasLeader ? '仅有首领信息，尚未收到普通波次预告' : '尚未收到普通波次预告';
  }
  const missing: string[] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] > sorted[i - 1] + 1) missing.push(range(sorted[i - 1] + 1, sorted[i] - 1));
  }
  const prefix = source === 'battle' ? '实战编排' : '已收预告';
  const summary = prefix + ' ' + sorted.length + ' 波 · ' + range(sorted[0], sorted[sorted.length - 1]);
  return missing.length ? summary + ' · 缺 ' + missing.join('、') : summary;
}
