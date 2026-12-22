import type { PactReferenceTab } from '../components/PactEncyclopediaHub';
import type { PlatformKey } from './docs/content/schema';

const WIKI_TABS = new Set<PactReferenceTab>([
  'operators', 'covenants', 'weapons', 'strategies', 'bosses', 'enemies', 'tactical',
]);

export type PlazaRoute =
  | { view: 'home' }
  | { view: 'plaza' }
  | { view: 'meta' }
  | { view: 'wiki'; tab: PactReferenceTab }
  | { view: 'board'; privateEntry: boolean }
  | { view: 'docs'; slug: string; anchor: string; platform?: PlatformKey }
  | { view: 'comp'; compId: string }
  | { view: 'workshop'; editLineupId?: string };

export function parsePlazaRoute({ pathname, search, hash }: Pick<Location, 'pathname' | 'search' | 'hash'>): PlazaRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/plaza') return { view: 'plaza' };
  if (clean === '/meta') return { view: 'meta' };
  if (clean === '/board') return { view: 'board', privateEntry: new URLSearchParams(search).get('private') === '1' };
  const docs = /^\/docs(?:\/([a-z0-9-]+))?$/.exec(clean);
  if (docs) {
    const platform = new URLSearchParams(search).get('platform');
    const route: PlazaRoute = { view: 'docs', slug: docs[1] || '', anchor: hash.slice(1) };
    if (platform === 'windows' || platform === 'android' || platform === 'lite' || platform === 'web') {
      route.platform = platform;
    }
    return route;
  }
  if (clean === '/wiki') {
    const rawTab = new URLSearchParams(search).get('tab') as PactReferenceTab | null;
    const tab = rawTab && WIKI_TABS.has(rawTab) ? rawTab : 'operators';
    return { view: 'wiki', tab };
  }
  const compMatch = /^\/comp\/([^/]+)$/.exec(clean);
  if (compMatch) {
    try {
      return { view: 'comp', compId: decodeURIComponent(compMatch[1]) };
    } catch {
      return { view: 'plaza' };
    }
  }
  if (clean === '/workshop') {
    const edit = new URLSearchParams(search).get('edit') || undefined;
    return { view: 'workshop', editLineupId: edit };
  }
  return { view: 'home' };
}
