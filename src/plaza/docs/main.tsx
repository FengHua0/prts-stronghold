import { useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Monitor, Moon, Sun, Zap, ZapOff } from 'lucide-react';
import { PRODUCT_BRAND } from '../../brand/productBrand';
import { parsePlazaRoute } from '../plazaRoute';
import { bySlug } from './manual';
import PlazaDocsView from './PlazaDocsView';
import '../../shared/misansFont.css';
import './standalone.css';

(window as Window & { __PRTS_PLAZA_ENTRY_OK__?: boolean }).__PRTS_PLAZA_ENTRY_OK__ = true;
const initial = new URL(location.href);
if (initial.searchParams.has('_r')) {
  initial.searchParams.delete('_r');
  history.replaceState(null, '', initial);
}

const modes = [
  ['light', Sun, '浅色'], ['dark', Moon, '深色'], ['system', Monitor, '跟随系统'],
] as const;

function readAppearance() {
  try {
    const mode = localStorage.getItem('prts-doc-mode');
    return {
      mode: modes.find(([id]) => id === mode)?.[0] ?? 'light',
      reduced: localStorage.getItem('prts-doc-motion') === 'reduced',
    };
  } catch {
    return { mode: 'light' as const, reduced: false };
  }
}

function Appearance() {
  const [{ mode, reduced }, setAppearance] = useState(readAppearance);
  useLayoutEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = mode === 'dark' || (mode === 'system' && system.matches);
      document.documentElement.dataset.docTheme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')!.setAttribute('content', dark ? '#13161b' : '#f5f6f3');
    };
    apply();
    document.documentElement.dataset.motion = reduced ? 'off' : 'on';
    if (mode === 'system') system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [mode, reduced]);

  function change(next: ReturnType<typeof readAppearance>) {
    setAppearance(next);
    try {
      localStorage.setItem('prts-doc-mode', next.mode);
      localStorage.setItem('prts-doc-motion', next.reduced ? 'reduced' : 'standard');
    } catch {
      // 禁用站点存储时，当前页面仍能切换外观。
    }
  }

  const motion = reduced ? '动效：精简' : '动效：标准';
  return <>
    <div className="md-switch md-themes" role="group" aria-label="阅读外观">
      <i style={{ transform: `translateX(${modes.findIndex(([id]) => id === mode) * 100}%)` }} />
      {modes.map(([id, Icon, label]) => <button key={id} title={label} aria-label={label}
        aria-pressed={mode === id} onClick={() => change({ mode: id, reduced })}><Icon size={16} /></button>)}
    </div>
    <button className="md-motion" title={motion} aria-label={motion} aria-pressed={reduced}
      onClick={() => change({ mode, reduced: !reduced })}>
      {reduced ? <ZapOff size={16} /> : <Zap size={16} />}<span>{reduced ? '精简' : '标准'}</span>
    </button>
  </>;
}

function readRoute() {
  const route = parsePlazaRoute(location);
  return route.view === 'docs' ? route : { view: 'docs' as const, slug: '', anchor: '' };
}

function DocsApp() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    document.title = `${bySlug.get(route.slug)?.title ?? '使用手册'} · ${PRODUCT_BRAND.name}`;
  }, [route.slug]);

  return <PlazaDocsView route={route} appearance={<Appearance />} navigate={path => {
    history.pushState(null, '', path);
    setRoute(readRoute());
  }} />;
}

createRoot(document.getElementById('root')!).render(<DocsApp />);
