import { ArrowRight, Check, ChevronRight, Download, ExternalLink, Info, PlayCircle, TriangleAlert, ZoomIn } from 'lucide-react';
import type { PlazaRoute } from '../plazaRoute';
import type { Article, GuideStep, Media, PlatformGuide } from './content/schema';
import { bySlug, docPath, siteHref } from './manual';
import { CopyButton, type Panel } from './DocTools';

export type DocsRoute = Extract<PlazaRoute, { view: 'docs' }>;
type Open = (panel: Panel) => void;

function Resources({ item, open }: { item: Media; open: Open }) {
  return <>
    {item.images?.map(image => (
      <figure key={image.src}>
        <button type="button" title="放大图片" onClick={() => open(image)}>
          <img src={image.src} width={image.width} height={image.height} alt={image.caption} loading="lazy" decoding="async" />
          <ZoomIn size={20} />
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
  </>;
}

function Steps({ steps, open }: { steps: GuideStep[]; open: Open }) {
  return <ol className="md-steps">{steps.map((step, i) => (
    <li key={i}>
      <h3>{step.title}</h3>
      <p>{step.action}</p>
      <Resources item={step} open={open} />
      <p className="md-expected"><Check size={17} />{step.expected}</p>
      <a href={step.target}>{step.issue}<ArrowRight size={15} /></a>
    </li>
  ))}</ol>;
}

function Platforms({ guides, article, id, route, open }: {
  guides: PlatformGuide[]; article: Article; id: string; route: DocsRoute; open: Open;
}) {
  const current = guides.find(p => p.key === route.platform) ?? guides.find(p => p.key === 'windows') ?? guides[0];
  return <div>
    <nav className="md-switch md-tabs" aria-label="选择平台">
      <i style={{ width: `${100 / guides.length}%`, transform: `translateX(${guides.indexOf(current) * 100}%)` }} />
      {guides.map(p => <a key={p.key} aria-current={p === current ? 'true' : undefined}
        href={docPath(article, id, p.key)}><span>{p.label}</span></a>)}
    </nav>
    {guides.map(p => <div className="md-guide" key={p.key} hidden={p !== current}>
      {p.checks.map(check => <label key={check}>
        <input type="checkbox" /><Check size={16} />{check}
      </label>)}
      <Steps steps={p.steps} open={open} />
    </div>)}
  </div>;
}

export function DocArticle({ article, route, open, standalone }: {
  article: Article; route: DocsRoute; open: Open; standalone: boolean;
}) {
  const url = (id: string) => new URL(docPath(article, id, route.platform), location.origin).href;
  return <article className="md-article">
    <div className="md-caption">
      <span>{article.scope}</span>
      <CopyButton value={url(route.anchor)} />
    </div>
    <h1>{article.title}</h1>
    <p className="md-intro">{article.intro}</p>
    {article.sections.map(s => (
      <section className="md-section" id={`manual-${s.id}`} key={s.id}>
        <div className="md-caption"><h2>{s.title}</h2><CopyButton value={url(s.id)} /></div>
        <div className="md-body">
          {s.warning && <p className="md-notice is-warning"><TriangleAlert size={17} />{s.warning}</p>}
          {s.text && <p>{s.text}</p>}
          {s.steps && <ol>{s.steps.map(step => <li key={step}>{step}</li>)}</ol>}
          {s.entries && (
            <dl>{s.entries.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
          )}
          {s.download && <button className="md-primary" onClick={() => open('download')}><Download size={16} />下载客户端</button>}
          {s.guideSteps && <Steps steps={s.guideSteps} open={open} />}
          {s.platforms && <Platforms guides={s.platforms} article={article} id={s.id} route={route} open={open} />}
          {s.note && <p className="md-notice"><Info size={17} />{s.note}</p>}
          <Resources item={s} open={open} />
          {s.links && <div className="md-links">
            {s.links.map(([label, href]) => <a key={href} href={siteHref(href, standalone)}>{label}<ArrowRight size={15} /></a>)}
          </div>}
          {s.questions?.map(q => (
            <section className="md-question" key={q.id} id={`manual-${q.id}`}>
              <div className="md-caption"><h3>{q.title}</h3><CopyButton value={url(q.id)} /></div>
              <small>{q.scope}</small>
              <p>{q.answer}</p>
              <Resources item={q} open={open} />
              <div className="md-links"><a href={q.target}>详细步骤<ChevronRight size={15} /></a></div>
            </section>
          ))}
        </div>
      </section>
    ))}
    <nav className="md-next" aria-label="相关内容">
      <h2>相关内容</h2>
      <div className="md-links">
        {article.related.map(slug => <a key={slug} href={`/docs/${slug}`}>{bySlug.get(slug)!.title}<ArrowRight size={14} /></a>)}
      </div>
    </nav>
  </article>;
}
