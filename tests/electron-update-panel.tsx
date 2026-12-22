import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { HotUpdateControl } from '../src/desktop/HotUpdateControl';
import { MobileHotUpdateControl } from '../src/mobile/MobileHotUpdateControl';

// 只替换原生桥，在 Chromium 里点击两端实际更新组件。
export async function clickUpdate(platform: 'windows' | 'android', safeRedirect?: boolean) {
  const calls: string[] = [];
  const state = {
    nativeVersion: '3.2.5', uiVersion: '3.2.5', activeKind: 'builtin', status: 'available',
    nativeUpdate: { version: '3.25.0', downloadUrl: '' },
    mirrorchyan: {
      configured: true, status: 'available', latestVersion: '3.25.0', hasUpdate: true,
      canDownload: true, hasCdk: true, cdkMasked: 'ab****yz',
    },
  };
  const actions = {
    downloadNativeMirrorChyan() { calls.push('download'); return Promise.resolve(state); },
    openMirrorChyanWebsite() { calls.push('web'); return Promise.resolve(state); },
  };
  Object.assign(window, {
    electronAPI: { hotUpdate: {
      ...actions, confirmHealthy: async () => state,
      ...(safeRedirect === undefined ? {} : { mirrorChyanSafeRedirect: safeRedirect }),
    } },
    PRTSUpdate: { ...actions, getState: () => JSON.stringify(state) },
  });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root.render(platform === 'windows'
    ? <HotUpdateControl suppressCloseDialog /> : <MobileHotUpdateControl overlay={false} />));
  const button = await new Promise<HTMLButtonElement>((resolve, reject) => {
    const deadline = performance.now() + 5000;
    function check() {
      const primary = document.querySelector<HTMLButtonElement>('dialog[open] .nu-package > .nu-primary');
      if (primary) resolve(primary);
      else if (performance.now() >= deadline) reject(new Error('Update action not displayed'));
      else requestAnimationFrame(check);
    }
    check();
  });
  button.click();
  await Promise.resolve();
  root.unmount();
  return { label: button.textContent, calls };
}
