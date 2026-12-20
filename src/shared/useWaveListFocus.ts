// 青逝痕 Tenkinoko 制作
import { useLayoutEffect, useRef } from 'react';

// 轮询会替换整个数组。只有可定位的目标回合、主动同步或重新展开才触发局部滚动。
export function useWaveListFocus(focusKey: string, listenForExpand?: (focus: () => void) => () => void) {
  const list = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = list.current;
    if (!focusKey || !viewport) return;
    const focus = () => {
      if (current.current) viewport.scrollTop = current.current.offsetTop;
    };
    focus();
    const initialTop = viewport.scrollTop;
    let active = true;
    if (document.fonts?.status === 'loading') {
      void document.fonts.ready.then(() => {
        if (active && viewport.scrollTop === initialTop) focus();
      });
    }
    const unsubscribe = listenForExpand?.(focus);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [focusKey, listenForExpand]);
  return { list, current };
}
