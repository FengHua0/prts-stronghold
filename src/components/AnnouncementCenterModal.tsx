import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, ChevronRight, Copy, Download, ExternalLink, Gift, Megaphone, Pin, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { announcementKinds, type Announcement, type AnnouncementCenter } from '../shared/announcementApi';
import { copyTextWithFallback } from '../shared/clipboard';
import { useEscapeLayer } from '../shared/escapeStack';
import './announcementCenter.css';

const dates = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
const products = { all: '', stronghold: '完整版', telemetry: 'Lite', plaza: '网页广场' };
const platforms = { all: '', win: 'Windows', android: 'Android', web: '网页' };

function metadata(item: Announcement) {
  return [platforms[item.targetPlatform], products[item.targetProduct],
    item.publishedAt && dates.format(Date.parse(item.publishedAt))].filter(Boolean).join(' · ');
}

function ClientLink({ url, label }: { url: string; label: string | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const copy = async () => {
    const copied = await copyTextWithFallback(url);
    if (!copied) input.current?.select();
    setMessage(copied ? '链接已复制' : '剪贴板受限，请手动复制链接');
  };
  return <>
    <h4>{label || '相关链接'}</h4>
    <div className="ac-code">
      <input ref={input} readOnly aria-label="链接地址" value={url} onClick={event => event.currentTarget.select()} />
      <button type="button" title="复制链接" aria-label="复制链接" onClick={copy}><Copy size={17} /></button>
    </div>
    {message && <p role="status">{message}</p>}
  </>;
}

export default function AnnouncementCenterModal({ center, onDownload, onOpenActivity }: {
  center: AnnouncementCenter; onDownload?: () => void;
  onOpenActivity?: (activityId?: string | null) => void;
}) {
  const { state, feed, initialId, close } = center;
  const { items, loading, busy, error } = state;
  const processing = loading || busy;
  const [selectedId, select] = useState(initialId);
  const [detail, setDetail] = useState(!!initialId);
  const [confirm, setConfirm] = useState<{ feed: typeof feed; id: string }>();
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 767.98px)').matches);
  const list = useRef<HTMLDivElement>(null);
  const current = items.find(a => a.id === selectedId);
  const selected = current ?? items[0];
  const showDetail = detail && !!current;
  const back = () => setDetail(false);
  const cancel = () => setConfirm(undefined);
  useEscapeLayer(narrow && showDetail, 165, back, { allowMouseBack: true });
  useLayoutEffect(() => {
    const media = window.matchMedia('(max-width: 767.98px)');
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useLayoutEffect(() => {
    if (!narrow || !showDetail) list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected?.id, narrow, showDetail]);

  return <>
    <DesktopDialog title="公告中心" dialogClassName="ac-dialog ann-dialog" contentClassName="ac-content" onClose={close}>
      <div className="ann-tools">
        <strong>历史公告 · {items.length}</strong>
        <button type="button" disabled={processing || !items.some(a => !a.readAt)} onClick={() => void feed.submit('read-all')}>
          <CheckCheck size={16} />全部已读
        </button>
        <button type="button" title="刷新公告" aria-label="刷新公告" onClick={feed.refresh} disabled={processing}>
          <RefreshCw size={16} />
        </button>
      </div>
      {(error || loading) && <div className="ac-message" role="status">{error || '正在刷新公告…'}</div>}
      {!selected ? <div className="ac-empty"><Megaphone size={30} />暂无公告</div> :
        <div className="ac-columns" data-detail={showDetail}>
          <div className="ac-list" ref={list}>
            {items.map(a => <button type="button" key={a.id} aria-current={a.id === selected.id}
              onClick={() => { select(a.id); setDetail(true); }}>
              <span className="ac-status" data-kind={a.kind}>
                {a.pinned && <Pin size={12} aria-label="置顶" />}
                {announcementKinds[a.kind]}{!a.readAt && <b>未读</b>}
              </span>
              <strong>{a.title}</strong>
              <small>{metadata(a)}</small>
              <ChevronRight size={16} />
            </button>)}
          </div>
          {(!narrow || showDetail) && <section className="ac-detail" key={selected.id}>
            <button type="button" className="ac-back" onClick={back}><ArrowLeft size={16} />返回列表</button>
            <article className="ac-body">
              <div className="ac-status" data-kind={selected.kind}>
                {selected.nonDismissible && <ShieldAlert size={16} aria-label="重要通知" />}
                {announcementKinds[selected.kind]} · {selected.readAt ? '已读' : '未读'}
              </div>
              <h3>{selected.title}</h3>
              <div className="ac-meta">{metadata(selected)}</div>
              {selected.summary && <p className="ann-summary">{selected.summary}</p>}
              {onOpenActivity && selected.kind === 'activity' && (selected.activityId || !selected.actionUrl) &&
                <button type="button" className="ann-link ac-primary" onClick={() => { close(); onOpenActivity(selected.activityId); }}>
                  <Gift size={16} />前往活动中心参与
                </button>}
              {selected.bodyMd && <div className="ac-rules">{selected.bodyMd}</div>}
              {onDownload && (state.local || (selected.kind === 'update' && !selected.actionUrl)) &&
                <button type="button" className="ann-link ac-primary" onClick={() => { close(); onDownload(); }}>
                  <Download size={16} />下载客户端
                </button>}
              {selected.actionUrl && (center.isPlaza
                ? <a className="ann-link" href={selected.actionUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={15} />{selected.actionLabel || '查看详情'}
                  </a>
                : <ClientLink key={selected.actionUrl} url={selected.actionUrl} label={selected.actionLabel} />)}
            </article>
            <footer className="ac-actions">
              {!selected.nonDismissible && <button type="button" disabled={processing} onClick={() => setConfirm({ feed, id: selected.id })}>
                <Trash2 size={15} />删除
              </button>}
              <button type="button" className="ac-primary" disabled={processing || !!selected.readAt}
                onClick={() => void feed.submit('read', selected.id)}>
                <Check size={16} />{selected.readAt ? '已读' : '标为已读'}
              </button>
            </footer>
          </section>}
        </div>}
    </DesktopDialog>
    {selected && !selected.nonDismissible && confirm?.feed === feed && confirm.id === selected.id &&
      <DesktopDialog title="删除公告" onClose={cancel} escapePriority={190}
        dialogClassName="ac-dialog ac-confirm" contentClassName="ac-content">
        <div className="ac-body">从我的公告中删除「{selected.title}」？</div>
        <footer className="ac-actions">
          <button type="button" onClick={cancel}>取消</button>
          <button type="button" className="ac-primary" disabled={processing}
            onClick={() => { cancel(); void feed.submit('delete', selected.id); }}>确认删除</button>
        </footer>
      </DesktopDialog>}
  </>;
}
