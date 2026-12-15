import { useSyncExternalStore } from 'react';

function subscribe(refresh: () => void) {
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('prts-overlay-visibility', refresh);
  return () => {
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('prts-overlay-visibility', refresh);
  };
}

function visible() {
  return !document.hidden && (window as Window & { prtsPanelVisible?: boolean }).prtsPanelVisible !== false;
}

export function usePanelVisible() {
  return useSyncExternalStore(subscribe, visible, () => true);
}
