// 青逝痕 Tenkinoko 制作
import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import '../desktop/desktop.css';
import '../desktop/lineupWorkshop.css';
import '../components/plazaWidgets.css';
import './plaza.css';
import './plazaTerminalThemes.css';
import '../shared/fontScale.css';
import { initFontScale } from '../shared/fontScale';
import { PlazaChunkBoundary, lazyWithRetry } from './lazyWithRetry';
import { PlazaBootBarFallback, PlazaBootOverlay, signalPlazaAppReady } from './PlazaBootOverlay';

if (typeof window !== 'undefined') {
  (window as Window & { __PRTS_PLAZA_ENTRY_OK__?: boolean }).__PRTS_PLAZA_ENTRY_OK__ = true;
  if (window.location.search.includes('_r=')) {
    try {
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('_r');
      window.history.replaceState(null, '', `${cleaned.pathname}${cleaned.search}${cleaned.hash}`);
    } catch {
      // ignore malformed URL
    }
  }
}

initFontScale();

const isCompanionRoute =
  typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/companion';

if (typeof document !== 'undefined') {
  if (isCompanionRoute) {
    document.documentElement.classList.remove('prts-booting');
    delete document.documentElement.dataset.bootMode;
  } else {
    const staticMark = document.querySelector<HTMLElement>('.wp-boot-shell .wp-boot-mark-group');
    if (staticMark && Number.parseFloat(getComputedStyle(staticMark).opacity) > 0.05) {
      document.documentElement.dataset.bootShown = 'true';
    }
  }
}

const LazyWebCompanionApp = isCompanionRoute
  ? lazyWithRetry(() => import('../mobile/WebCompanionApp'))
  : null;

const LazyPlazaApp = !isCompanionRoute
  ? lazyWithRetry(() => import('./PlazaApp').then((m) => ({ default: m.PlazaApp })))
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {LazyWebCompanionApp ? (
      <PlazaChunkBoundary label="无线网页副屏">
        <Suspense
          fallback={(
            <div
              style={{
                position: 'fixed',
                inset: 0,
                display: 'grid',
                placeItems: 'center',
                background: 'var(--tt-canvas, #0b0d11)',
                color: 'var(--tt-text-sec, #94a3b8)',
                fontSize: '13px',
              }}
            >
              正在加载无线网页副屏…
            </div>
          )}
        >
          <LazyWebCompanionApp />
        </Suspense>
      </PlazaChunkBoundary>
    ) : LazyPlazaApp ? (
      <>
        <PlazaBootOverlay />
        <PlazaChunkBoundary label="卫戍协议阵容广场" onError={signalPlazaAppReady}>
          <Suspense fallback={<PlazaBootBarFallback />}>
            <LazyPlazaApp />
          </Suspense>
        </PlazaChunkBoundary>
      </>
    ) : null}
  </StrictMode>,
);
