import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Copy, ExternalLink, Link2, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { copyTextWithFallback } from '../../shared/clipboard';
import { GITHUB_RELEASE_URL, MIRROR_DOWNLOAD_URL, OFFICIAL_QQ_GROUP, QUARK_DOWNLOAD_URL } from '../downloadChannels';
import type { Media } from './content/schema';
import { articles, docPath, searchDocs } from './manual';

export type ImageInfo = NonNullable<Media['images']>[number];
export type Panel = 'search' | 'download' | 'drawer' | ImageInfo;

export function CopyButton({ value, label = '复制链接' }: { value: string; label?: string }) {
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 1800);
    return () => clearTimeout(timer);
  }, [message]);
  const Icon = label === '复制链接' ? Link2 : Copy;
  return <button type="button" className="md-copy" aria-label={label} title={label}
    onClick={async () => setMessage(await copyTextWithFallback(value) ? '已复制' : '复制失败')}>
    {message === '已复制' ? <Check size={16} /> : <Icon size={16} />}
    {message && <span role="status">{message}</span>}
  </button>;
}

const featured = articles.flatMap(a => a.sections.flatMap(s =>
  s.questions?.filter(q => q.featured).map(q => ({ title: q.title, href: docPath(a, q.id), parent: a.title })) ?? [],
));

function DocSearch({ help }: { help: ReactNode }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = query.trim() ? searchDocs(query) : featured;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current!.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, query]);

  return <>
    <label className="md-input">
      <Search size={19} />
      <input type="text" inputMode="search" aria-label="搜索手册" placeholder="搜索问题、功能或状态提示"
        role="combobox" aria-controls="md-hits" aria-expanded="true" aria-autocomplete="list"
        aria-activedescendant={results.length ? `md-hit-${index}` : undefined}
        value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !results.length) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            list.current!.querySelectorAll('a')[index].click();
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
          }
        }} />
    </label>
    <small role="status">{!query.trim() ? '常见问题' : results.length ? `找到 ${results.length} 条结果` : '没有找到相关内容'}</small>
    <div className="md-results" role="listbox" id="md-hits" ref={list}>
      {results.map((item, i) => <a key={item.href} href={item.href} id={`md-hit-${i}`}
        role="option" aria-selected={index === i}>
        <span>{item.title}<small>{item.parent}</small></span><ChevronRight size={16} />
      </a>)}
    </div>
    {help}
  </>;
}

function Downloads() {
  return <div className="md-downloads">
    {[
      ['夸克网盘', '免费 · 免登录', QUARK_DOWNLOAD_URL],
      ['GitHub Releases', '正式版与校验值', GITHUB_RELEASE_URL],
      ['Mirror酱', '高速下载 · 需要 CDK', MIRROR_DOWNLOAD_URL],
    ].map(([name, note, url]) => <div key={url}>
      <a href={url} target="_blank" rel="noopener noreferrer">
        <span>{name}<small>{note}</small></span><ExternalLink size={16} />
      </a>
      {url === QUARK_DOWNLOAD_URL && <CopyButton value={url} />}
    </div>)}
    <div><span>QQ 群文件<small>{OFFICIAL_QQ_GROUP}</small></span>
      <CopyButton value={OFFICIAL_QQ_GROUP} label="复制群号" /></div>
    <a href="/docs/choose#compare">版本对照<ChevronRight size={16} /></a>
  </div>;
}

function Lightbox({ image }: { image: ImageInfo }) {
  const [zoom, setZoom] = useState(false);
  const Icon = zoom ? ZoomOut : ZoomIn;
  return <>
    <div className="md-zoom">
      <button className={zoom ? 'is-zoomed' : ''} onClick={() => setZoom(!zoom)}
        title={zoom ? '适应窗口' : '查看原图'} aria-label={zoom ? '适应窗口' : '查看原图'}>
        <img src={image.src} width={image.width} height={image.height} alt={image.caption} />
        <Icon size={22} />
      </button>
    </div>
    <p>{image.caption}</p>
  </>;
}

const labels = { drawer: '手册目录', search: '搜索手册', download: '下载客户端', image: '查看图片' };

export function DocDialog({ panel, drawer, help, dismiss }: {
  panel: Panel; drawer: ReactNode; help: ReactNode; dismiss(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const type = typeof panel === 'string' ? panel : 'image';
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (type === 'search') dialog.querySelector('input')!.focus();
    return () => dialog.close();
  }, [type]);

  return <dialog ref={ref} className={`md-dialog md-${type}`} aria-label={labels[type]}
    onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
    onClose={e => {
      // 原生 close 立即归还焦点，保留节点到退场过渡结束。
      const dialog = e.currentTarget;
      void Promise.allSettled(dialog.getAnimations().map(a => a.finished)).then(() => {
        if (!dialog.open && dialog.isConnected) dismiss();
      });
    }}>
    <div className="md-dialog-body">
      <div className="md-caption"><h2>{labels[type]}</h2>
        <button className="md-icon" aria-label="关闭" title="关闭" onClick={() => ref.current!.close()}><X size={19} /></button>
      </div>
      {panel === 'drawer' ? drawer : panel === 'search' ? <DocSearch help={help} />
        : panel === 'download' ? <Downloads /> : <Lightbox image={panel} />}
    </div>
  </dialog>;
}
