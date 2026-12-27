export interface HomeBridge {
  panel(): '' | 'announcement' | 'activity' | 'update';
  badges(announcements: boolean, activities: boolean): void;
  close(skipToday: boolean): void;
}

declare global {
  interface Window { PRTSHome?: HomeBridge }
}

export function homeBridge() {
  if (typeof window === 'undefined' || !window.PRTSHome) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get('homePanel') === '1' && !params.has('overlay')) return window.PRTSHome;
}

export function consumeHomeAction() {
  const url = new URL(window.location.href);
  const action = url.searchParams.get('open');
  if (!action || url.searchParams.has('overlay')) return null;
  url.searchParams.delete('open');
  window.history.replaceState(window.history.state, '', url.href);
  return action;
}
