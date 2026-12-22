import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowRight, BookOpenText, ChevronDown, ChevronRight, CircleHelp, ExternalLink,
  Globe, Info, Layers3, Link2, List, LockKeyhole, Monitor, PlayCircle, Search,
  Smartphone, TriangleAlert, X,
} from 'lucide-react';
import type { PlazaRoute } from '../plazaRoute';
import { chapters } from './content';
import type { Article, Media, Section } from './content/schema';
import { articles, bySlug, docPath, searchDocs } from './manual';
import './manual.css';

interface Props {
  route: Extract<PlazaRoute, { view: 'docs' }>;
  desktop: boolean;
  navigate(path: string): void;
  onOpenImage(url: string, title: string): void;
  onCopy(url: string): void;
}

const platforms = { windows: Monitor, android: Smartphone, lite: Layers3, web: Globe };
const starters = articles.filter(article => article.start);
const featured = articles.flatMap(article => article.sections.flatMap(section =>
  section.questions?.filter(q => q.featured).map(q => ({ title: q.title, href: docPath(article, q.id) })) ?? [],
));

function Directory({ current }: { current?: Article }) {
  return (
    <nav aria-label="手册目录" className="md-directory">
      {chapters.map((chapter, i) => (
        <section key={chapter.title}>
          <h2><span>0{i + 1}</span>{chapter.title}</h2>
          {chapter.articles.map(article => (
            <a key={article.slug} href={docPath(article)} aria-current={article === current ? 'page' : undefined}>
              {article.title}
            </a>
          ))}
        </section>
      ))}
    </nav>
  );
}

function HelpLinks() {
  return (
    <div className="md-links">
      <a href="/docs/trouble"><CircleHelp size={16} />按现象排查</a>
      <a href="/board?private=1"><LockKeyhole size={15} />提交私密工单</a>
    </div>
  );
}

function Home() {
  return (
    <>
      <div className="md-heading"><h2>快速开始</h2><a href="/docs/choose#compare">版本对照<ArrowRight size={15} /></a></div>
      <div className="md-platforms">
        {starters.map(article => {
          const Icon = platforms[article.start!];
          return (
            <a href={docPath(article)} key={article.slug}>
              <Icon size={24} /><strong>{article.title}</strong><ChevronRight size={16} />
              <span>{article.intro}</span>
            </a>
          );
        })}
      </div>
      <div className="md-heading"><h2>常见问题</h2><a href="/docs/trouble">全部问答<ArrowRight size={15} /></a></div>
      <div className="md-featured">
        {featured.map(q => <a key={q.href} href={q.href}><CircleHelp size={16} />{q.title}<ChevronRight size={15} /></a>)}
      </div>
      <div className="md-heading"><h2>全部手册</h2><a href="/board?private=1"><LockKeyhole size={15} />私密工单</a></div>
      <Directory />
    </>
  );
}

function Resources({ item, onOpenImage }: { item: Media; onOpenImage: Props['onOpenImage'] }) {
  return (
    <>
      {item.images?.map(image => (
        <figure key={image.src}>
          <button type="button" title="放大截图" onClick={() => onOpenImage(image.src, image.caption)}>
            <img src={image.src} width={image.width} height={image.height} alt={image.caption} loading="lazy" decoding="async" />
          </button>
          <figcaption>{image.caption}</figcaption>
        </figure>
      ))}
      {item.videos?.map(video => (
        <a key={video.url} className="md-video" href={video.url} target="_blank" rel="noopener noreferrer">
          <PlayCircle size={22} />
          <span><strong>{video.title}</strong><small>B 站 · {video.part} · {video.duration}</small></span>
          <ExternalLink size={15} />
        </a>
      ))}
    </>
  );
}

function CopyLink({ href, onCopy }: { href: string; onCopy: Props['onCopy'] }) {
  return (
    <button type="button" className="md-icon" title="复制链接" aria-label="复制链接"
      onClick={() => onCopy(new URL(href, location.origin).href)}>
      <Link2 size={16} />
    </button>
  );
}

function Content({ article, section, desktop, onOpenImage, onCopy }: {
  article: Article; section: Section;
} & Pick<Props, 'desktop' | 'onOpenImage' | 'onCopy'>) {
  return (
    <details className="md-section" id={`manual-${section.id}`} open={desktop}>
      <summary>{section.title}<ChevronDown size={17} /></summary>
      <div className="md-body">
        {section.warning && <p className="md-notice is-warning"><TriangleAlert size={17} />{section.warning}</p>}
        {section.text && <p>{section.text}</p>}
        {section.steps && <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>}
        {section.entries && (
          <dl>{section.entries.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
        )}
        {section.note && <p className="md-notice"><Info size={17} />{section.note}</p>}
        <Resources item={section} onOpenImage={onOpenImage} />
        {section.links && (
          <div className="md-links">
            {section.links.map(([label, href]) => <a key={href} href={href}>{label}<ArrowRight size={15} /></a>)}
          </div>
        )}
        {section.questions?.map(q => (
          <details className="md-question" key={q.id} id={`manual-${q.id}`}>
            <summary>{q.title}<ChevronDown size={16} /></summary>
            <div className="md-answer">
              <small>{q.scope}</small>
              <p>{q.answer}</p>
              <Resources item={q} onOpenImage={onOpenImage} />
              <div className="md-links">
                <a href={q.target}>详细步骤<ChevronRight size={15} /></a>
                <CopyLink href={docPath(article, q.id)} onCopy={onCopy} />
              </div>
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

function Reader({ article, route, desktop, onOpenImage, onCopy }: Props & { article: Article }) {
  const toc = (
    <nav aria-label="本页目录" className="md-toc">
      <h2>本页内容</h2>
      {article.sections.map(s => (
        <a key={s.id} href={docPath(article, s.id)}
          aria-current={route.anchor === s.id || s.questions?.some(q => q.id === route.anchor) ? 'location' : undefined}>
          {s.title}
        </a>
      ))}
    </nav>
  );
  return (
    <div className="md-reader">
      {desktop && <Directory current={article} />}
      <article>
        <div className="md-caption">
          <span>{article.scope}</span>
          <CopyLink href={docPath(article, route.anchor)} onCopy={onCopy} />
        </div>
        <h1>{article.title}</h1>
        <p className="md-intro">{article.intro}</p>
        {article.sections.map(section => (
          <Content key={section.id} {...{ article, section, desktop, onCopy, onOpenImage }} />
        ))}
        <nav className="md-next" aria-label="相关内容">
          <h2>相关内容</h2>
          <div className="md-links">
            {article.related.map(slug => <a key={slug} href={`/docs/${slug}`}>{bySlug.get(slug)!.title}<ArrowRight size={14} /></a>)}
          </div>
        </nav>
      </article>
      {desktop && <aside>{toc}<HelpLinks /></aside>}
    </div>
  );
}

function Results({ query }: { query: string }) {
  const results = searchDocs(query);
  return (
    <section className="md-results">
      <h2 role="status">{results.length ? `找到 ${results.length} 条结果` : '没有找到相关内容'}</h2>
      {results.map(item => (
        <a key={item.href} href={item.href}><span>{item.title}<small>{item.parent}</small></span><ChevronRight size={16} /></a>
      ))}
      <HelpLinks />
    </section>
  );
}

export default function PlazaDocsView(props: Props) {
  const { route, navigate, desktop } = props;
  const article = bySlug.get(route.slug);
  const [query, setQuery] = useState('');
  const searching = Boolean(query.trim());
  const search = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    setQuery('');
    drawer.current?.close();
  }, [route]);

  useLayoutEffect(() => {
    if (searching) return;
    // 等懒加载和浏览器历史滚动恢复结束，先展开父小节，再定位到具体问题。
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(`manual-${route.anchor}`);
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
        target.closest<HTMLDetailsElement>('.md-section')!.open = true;
        target.scrollIntoView({ block: 'start', behavior: 'instant' });
      } else {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [route, searching, desktop]);

  const follow = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest('a');
    if (!link || link.origin !== location.origin || event.button !== 0
      || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    drawer.current?.close();
    search.current?.blur();
    navigate(link.pathname + link.search + link.hash);
  };

  return (
    <main className="wp-manual" onClick={follow}>
      <div className="md-bar">
        <a href="/docs" className="md-title"><BookOpenText size={23} />使用手册</a>
        {!desktop && (
          <button className="md-menu" type="button" onClick={() => drawer.current!.showModal()}>
            <List size={17} />目录
          </button>
        )}
        <div className="md-search">
          <Search size={18} />
          <input type="search" ref={search} aria-label="搜索手册" placeholder="搜索问题、功能或状态提示"
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }} />
          {query && <button type="button" className="md-icon" title="清空搜索" aria-label="清空搜索"
            onClick={() => { setQuery(''); search.current!.focus(); }}><X size={16} /></button>}
        </div>
        {desktop && <a href="/docs/support"><CircleHelp size={16} />反馈问题</a>}
      </div>
      {!desktop && (
        <dialog className="md-drawer" ref={drawer} aria-label="全部手册" onClick={e => {
          if (e.target === e.currentTarget) drawer.current!.close();
        }}>
          <div>
            <div className="md-caption">全部手册<button type="button" className="md-icon" title="关闭目录"
              aria-label="关闭目录" onClick={() => drawer.current!.close()}><X size={18} /></button></div>
            <Directory current={article} />
          </div>
        </dialog>
      )}
      {searching ? <Results query={query} />
        : article ? <Reader key={article.slug} {...props} article={article} />
        : route.slug ? <section className="md-results"><h2>这篇手册不存在</h2><a href="/docs">返回使用手册</a><HelpLinks /></section>
        : <Home />}
    </main>
  );
}
