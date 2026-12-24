import { clonePlainData } from './clonePlainData';
import type { WorkshopLineup } from './lineupSchema';

export function newWorkshopLineupId(): string {
  const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  return `workshop-${id}`;
}

export function suggestedCopyTitle(title: string): string {
  // 标题输入框上限 28，留出「 副本」并避免截断代理对。
  const base = title.trim().slice(0, 25).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
  return `${base || '未命名阵容'} 副本`;
}

export function createWorkshopLineupCopy(
  lineup: WorkshopLineup,
  title?: string,
): WorkshopLineup {
  const copy = clonePlainData(lineup);
  copy.id = newWorkshopLineupId();
  copy.title = title?.trim() || suggestedCopyTitle(lineup.title);
  copy.updatedAt = new Date().toISOString();
  copy.source = copy.origin = 'local';
  delete copy.cloudCompId;
  delete copy.author;
  delete copy.likeCount;
  delete copy.commentCount;
  delete copy.favoriteCount;
  return copy;
}
