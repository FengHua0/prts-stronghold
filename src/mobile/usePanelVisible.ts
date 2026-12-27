import { useSyncExternalStore } from 'react';
import { homeBridge } from './homeAction';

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

export function pollWhileVisible(refresh: () => void, ms: number) {
  // 原生首页不展示赛季目录，也不需要启动目录轮询。
  if (homeBridge()) return () => {};
  let timer: number | undefined;
  const sync = () => {
    if (!visible()) {
      window.clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      timer = window.setInterval(refresh, ms);
      refresh();
    }
  };
  const unsubscribe = subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    window.clearInterval(timer);
  };
}
