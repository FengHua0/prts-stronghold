// 青逝痕 Tenkinoko 制作
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AppErrorBoundary} from './components/AppErrorBoundary';
import {initDesktopTheme} from './desktop/desktopTheme';
import {initFontScale} from './shared/fontScale';
import {pollWhileVisible} from './mobile/usePanelVisible';
import {BootSplashGate} from './shared/PrtsBootSplash';
import './index.css';
import './shared/fontScale.css';

initDesktopTheme();

declare const __PRODUCT_MODE__: 'full' | 'telemetry';

declare global {
  interface Window {
    __PRTS_LAN_WEB__?: boolean;
  }
}

const searchParams = new URLSearchParams(window.location.search);
const isHud = searchParams.get('hud') === '1';
const isGameOverlay = searchParams.get('game-overlay') === '1';
const isWebCompanion =
  !isHud
  && !isGameOverlay
  && (
    Boolean(window.__PRTS_LAN_WEB__)
    || searchParams.get('companion') === '1'
    || (!window.electronAPI && !window.PRTSLanHost && searchParams.has('pin'))
  );
const skipBootSplash =
  isHud
  || isGameOverlay
  || searchParams.get('no-splash') === '1'
  || searchParams.has('mumu-demo')
  || searchParams.has('battle-demo')
  || searchParams.has('lite-demo');
if (isHud || isGameOverlay) {
  document.documentElement.classList.add('prts-hud-transparent');
  if (isGameOverlay) {
    document.documentElement.classList.add('prts-game-overlay');
  }
  document.getElementById('app-startup')?.remove();
  document.documentElement.style.background = 'transparent';
  document.body.classList.remove('bg-[#0B0E14]');
  document.body.style.background = 'transparent';
} else if (skipBootSplash) {
  document.getElementById('app-startup')?.remove();
}
initFontScale();
const mobile =
  searchParams.get('mobile') === '1' ||
  /Android|iPhone/i.test(navigator.userAgent);
const root = createRoot(document.getElementById('root')!);

const desktopUpdates = window.electronAPI?.hotUpdate;
const mobileUpdates = window.PRTSUpdate;
if (!isGameOverlay && (desktopUpdates || mobileUpdates)) {
  void import('./data/seasonCatalog').then(({connectSeasonCatalog, applyRuntimeSeasonPatch}) => {
    if (desktopUpdates) {
      const disconnect = connectSeasonCatalog(desktopUpdates);
      import.meta.hot?.dispose(disconnect);
    } else if (mobileUpdates) {
      // Android 的更新桥只提供同步快照，没有状态事件。
      const refresh = () => {
        try { applyRuntimeSeasonPatch(JSON.parse(mobileUpdates.getState()).activeData); }
        catch { /* 原生桥尚未就绪时保留当前目录。 */ }
      };
      const disconnect = pollWhileVisible(refresh, 5000);
      import.meta.hot?.dispose(disconnect);
    }
  });
}

function mountWithGuard(
  element: React.ReactNode,
  options?: boolean | { compact?: boolean; silentOnError?: boolean; withBootSplash?: boolean },
) {
  const compact = typeof options === 'boolean' ? options : Boolean(options?.compact);
  const silentOnError = typeof options === 'object' && Boolean(options?.silentOnError);
  const withBootSplash = typeof options === 'object' && Boolean(options?.withBootSplash) && !skipBootSplash;
  if (!withBootSplash) {
    document.getElementById('app-startup')?.remove();
  }
  const guarded = (
    <AppErrorBoundary compact={compact} silentOnError={silentOnError}>
      {element}
    </AppErrorBoundary>
  );
  // 桌面主窗沿用静态启动页到 React 提交首帧。窗口显示时无需再播一遍遮罩。
  root.render(withBootSplash
    ? <BootSplashGate disabled={!mobile && !isWebCompanion}>{guarded}</BootSplashGate>
    : guarded);
}

function mountLoadFailure(err: unknown) {
  document.getElementById('app-startup')?.remove();
  if (isGameOverlay) {
    console.error('[PRTS GameOverlay] Failed to load overlay module:', err);
    root.render(null);
    return;
  }
  const msg = err instanceof Error ? err.message : '前端模块加载失败';
  const isLite = typeof __PRODUCT_MODE__ !== 'undefined' && __PRODUCT_MODE__ === 'telemetry';
  const accent = isLite ? '#22d3ee' : '#ffe600';
  const fg = isLite ? '#061318' : '#0b0d11';
  root.render(
    <div style={{ padding: 20, background: '#090c11', color: '#f1f5f9', minHeight: '100dvh', fontFamily: 'var(--font-sans, "MiSans", "MiSans VF", sans-serif)' }}>
      <strong style={{ color: accent }}>组件加载异常（游戏运行不受影响）</strong>
      <p style={{ fontSize: 12, color: '#94a3b8', margin: '8px 0 12px' }}>{msg}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{ padding: '6px 12px', background: accent, color: fg, border: 0, fontWeight: 700, cursor: 'pointer' }}
      >
        重新加载界面
      </button>
    </div>,
  );
}

if (isGameOverlay) {
  void import('./desktop/GameOverlayApp')
    .then(({ default: GameOverlayApp }) => mountWithGuard(<GameOverlayApp />, { silentOnError: true }))
    .catch(mountLoadFailure);
} else if (isWebCompanion) {
  void import('./mobile/WebCompanionApp')
    .then(({ default: WebCompanionApp }) => mountWithGuard(<WebCompanionApp />, { withBootSplash: true }))
    .catch(mountLoadFailure);
} else if (isHud) {
  const hudDemoKey = import.meta.env.DEV ? searchParams.get('hud-demo') : null;
  const hudScaleParam = import.meta.env.DEV ? searchParams.get('hud-scale') : null;
  const hudCollapsedParam = import.meta.env.DEV ? searchParams.get('hud-collapsed') === '1' : false;
  const hudLockedParam = import.meta.env.DEV ? searchParams.get('hud-locked') === '1' : false;
  const validScale = hudScaleParam === 'sm' || hudScaleParam === 'md' || hudScaleParam === 'lg'
    ? hudScaleParam
    : undefined;
  void (async () => {
    const { default: HudStripApp } = await import('./desktop/HudStripApp');
    if (hudDemoKey) {
      const { buildHudDemoPreview } = await import('./desktop/demo/hudDemoFixture');
      const demo = buildHudDemoPreview(hudDemoKey, validScale ?? 'md', {
        collapsed: hudCollapsedParam,
        locked: hudLockedParam,
      });
      if (demo) {
        mountWithGuard(
          <HudStripApp
            previewState={demo.previewState}
            initialPage={demo.initialPage}
            previewScale={validScale ?? 'md'}
          />,
          true,
        );
        return;
      }
    }
    mountWithGuard(<HudStripApp previewScale={validScale} />, true);
  })().catch(mountLoadFailure);
} else if (import.meta.env.DEV && (searchParams.has('battle-demo') || searchParams.has('lite-demo'))) {
  void import('./desktop/demo/BattleReportDemo')
    .then(({default: Demo}) => mountWithGuard(<Demo />))
    .catch(mountLoadFailure);
} else if (__PRODUCT_MODE__ === 'telemetry') {
  if (import.meta.env.MODE === 'android' || mobile) {
    void import('./mobile/TelemetryMobileApp')
      .then(({default: TelemetryMobileApp}) => mountWithGuard(<TelemetryMobileApp />, { withBootSplash: true }))
      .catch(mountLoadFailure);
  } else {
    void import('./desktop/TelemetryApp')
      .then(({default: TelemetryApp}) => mountWithGuard(<TelemetryApp />, { withBootSplash: true }))
      .catch(mountLoadFailure);
  }
} else if (import.meta.env.MODE === 'android' || mobile) {
  void import('./mobile/MobileApp')
    .then(({default: MobileApp}) => mountWithGuard(<MobileApp />, { withBootSplash: true }))
    .catch(mountLoadFailure);
} else {
  void import('./App')
    .then(({default: App}) => mountWithGuard(<App />, { withBootSplash: true }))
    .catch(mountLoadFailure);
}
