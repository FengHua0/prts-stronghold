import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, BookOpenText, CircleHelp, Download, List, LockKeyhole, Search } from 'lucide-react';
import { DocArticle, type DocsRoute } from './DocArticle';
import { Directory, DocHome } from './DocHome';
import { DocDialog, type Panel } from './DocTools';
import { bySlug, docPath, siteHref } from './manual';
import './manual.css';
import './motion.css';

function useReadingPosition(route: DocsRoute) {
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState('');
  useLayoutEffect(() => {
    const main = root.current!;
    const header = document.querySelector<HTMLElement>('.wp-header');
    const bar = main.querySelector<HTMLElement>('.md-bar')!;
    const progress = bar.querySelector<HTMLElement>('.md-progress');
    const sections = Array.from(main.querySelectorAll<HTMLElement>('.md-section'));
    const rail = main.querySelector<HTMLElement>('.md-reader .md-rail');
    const links = main.querySelectorAll<HTMLElement>('.md-reader .md-toc a');
    let offset = 0;
    let frame = 0;
    let current = -1;
    const update = () => {
      frame = 0;
      if (!progress) return;
      const range = document.documentElement.scrollHeight - innerHeight;
      const ratio = range <= 0 ? 1 : Math.min(1, Math.max(0, scrollY / range));
      let index = sections.length - 1;
      if (ratio < 1) {
        while (index > 0 && sections[index].getBoundingClientRect().top > offset + 12) index--;
      }
      if (index !== current) {
        current = index;
        const link = links[index];
        rail!.style.transform = `translateY(${link.offsetTop}px) scaleY(${link.offsetHeight})`;
        setActive(sections[index].id.slice('manual-'.length));
      }
      progress.style.transform = `scaleX(${ratio})`;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const measure = () => {
      const top = header?.offsetHeight ?? 0;
      offset = top + bar.offsetHeight + 16;
      main.style.setProperty('--md-top', `${top}px`);
      main.style.setProperty('--md-offset', `${offset}px`);
      current = -1;
      schedule();
    };
    const observer = new ResizeObserver(measure);
    for (const element of [main, header, bar]) if (element) observer.observe(element);
    measure();
    const target = document.getElementById(`manual-${route.anchor}`);
    const arrival = requestAnimationFrame(() => {
      if (target) {
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
        target.classList.add('md-arrival');
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
      schedule();
    });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      target?.classList.remove('md-arrival');
      observer.disconnect();
      cancelAnimationFrame(arrival);
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', measure);
    };
  }, [route]);
  return { root, active };
}

interface Props {
  route: DocsRoute;
  navigate(path: string): void;
  appearance?: ReactNode;
}

export default function PlazaDocsView({ route, navigate, appearance }: Props) {
  const standalone = Boolean(appearance);
  const article = bySlug.get(route.slug);
  const { root, active } = useReadingPosition(route);
  const [panel, setPanel] = useState<Panel>();
  const path = article ? docPath(article, route.anchor, route.platform) : '/docs';

  useEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) setPanel('search');
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  useLayoutEffect(() => { setPanel(undefined); }, [route]);

  const follow = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest('a');
    if (!link || link.origin !== location.origin || link.target || event.button !== 0
      || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    link.closest('dialog')?.close();
    navigate(link.pathname + link.search + link.hash);
  };
  const toc = article && <nav aria-label="本页目录" className="md-toc">
    <h2>本页内容</h2><i className="md-rail" />
    {article.sections.map(s => <a key={s.id} href={docPath(article, s.id, route.platform)}
      aria-current={active === s.id ? 'location' : undefined}>{s.title}</a>)}
  </nav>;
  const help = <div className="md-links">
    <a href="/docs/trouble"><CircleHelp size={16} />按现象排查</a>
    <a href={siteHref('/board?private=1', standalone)}><LockKeyhole size={15} />提交私密工单</a>
  </div>;

  return <main ref={root} className="wp-manual" onClick={follow}>
    <div className="md-bar">
      <div className="md-tools">
        <a href="/docs" className="md-title"><BookOpenText size={21} />使用手册</a>
        <a className="md-wide" href="/docs/choose">新手上路</a>
        <a className="md-wide" href="/docs/trouble">常见问题</a>
        <button className="md-wide" onClick={() => setPanel('download')}>下载</button>
        <button className="md-find" aria-label="搜索手册" title="搜索手册" onClick={() => setPanel('search')}>
          <Search size={17} /><span>搜索手册</span>
        </button>
        {standalone ? <>{appearance}<a className="md-away" href={siteHref('/', true)}>去广场<ArrowUpRight size={16} /></a></>
          : <a className="md-away" href={`https://doc.prts325.top${path}`} target="_blank" rel="noopener noreferrer">
            独立阅读版<ArrowUpRight size={16} /></a>}
        <button className="md-menu" aria-label="打开目录" title="打开目录" onClick={() => setPanel('drawer')}><List size={21} /></button>
      </div>
      {article && <i className="md-progress" />}
    </div>
    {panel && <DocDialog panel={panel} dismiss={() => setPanel(undefined)} help={help}
      drawer={<>{toc}<div className="md-links">
        <button onClick={() => setPanel('download')}><Download size={16} />下载客户端</button>
        {standalone && <a href={siteHref('/', true)}>去广场<ArrowUpRight size={16} /></a>}
      </div><Directory current={article} />{help}</>} />}
    {article ? <div className="md-reader">
      <Directory current={article} />
      <DocArticle key={article.slug} {...{ route, article, standalone }} open={setPanel} />
      <aside>{toc}{help}</aside>
    </div> : route.slug ? <section className="md-missing">
      <h1>这篇手册不存在</h1><a href="/docs">返回使用手册</a>{help}
    </section> : <DocHome download={() => setPanel('download')} help={help} />}
  </main>;
}
