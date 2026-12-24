import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { HotUpdateControl } from '../src/desktop/HotUpdateControl';
import { MobileHotUpdateControl } from '../src/mobile/MobileHotUpdateControl';
import { NativeUpdatePanel } from '../src/shared/NativeUpdatePanel';

export async function manualFallback() {
  const calls: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { calls.push(text); },
  } });
  const dialog = document.body.appendChild(document.createElement('dialog'));
  const root = createRoot(dialog);
  flushSync(() => root.render(<NativeUpdatePanel platform="windows" busy mc={null}
    update={{version:'4.1.2',downloadUrl:''}}
    transfer={{source:'github',status:'downloading',version:'4.1.2',downloadProgress:25,downloadedBytes:256,totalBytes:1024}}
    stop={() => calls.push('stop')} openLegacy={() => {}}
    openGithubRelease={version => { calls.push(version); return false; }}
    openChannel={channel => { calls.push(channel); return true; }} />));
  dialog.showModal();
  const buttons = dialog.querySelectorAll<HTMLButtonElement>('.nu-grid button');
  buttons[1].click();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const feedback = dialog.querySelector('.nu-feedback')?.textContent;
  root.unmount();
  dialog.remove();
  return { calls, feedback };
}

// 只替换原生桥，在 Chromium 里点击两端实际更新组件。
export async function clickUpdate(platform: 'windows' | 'android', safeRedirect?: boolean, manual?: 'old' | 'new' | 'denied') {
  const calls: string[] = [];
  if (manual) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (text: string) => { calls.push(text); },
  } });
  const state = {
    nativeVersion: '3.2.5', uiVersion: '3.2.5', activeKind: 'builtin', status: 'available',
    nativeUpdate: { version: '3.25.0', downloadUrl: '' },
    mirrorchyan: {
      configured: true, status: 'available', latestVersion: '3.25.0', hasUpdate: true,
      canDownload: true, hasCdk: true, cdkMasked: 'ab****yz',
    },
  };
  const actions = {
    openOfficialDownload(channel: string) { calls.push(channel); return true; },
    ...(manual && manual !== 'old' ? {
      openGithubRelease(version: string) { calls.push(version); return manual === 'new'; },
    } : {}),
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
  const dialog = button.closest('dialog')!;
  if (manual) dialog.querySelectorAll<HTMLButtonElement>('.nu-grid button')[1].click();
  else button.click();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const feedback = dialog.querySelector('.nu-feedback')?.textContent;
  root.unmount();
  return { label: button.textContent, calls, feedback };
}
