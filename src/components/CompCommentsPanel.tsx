// 青逝痕 Tenkinoko 制作
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flag, Heart, MessageSquare, RefreshCw, Reply, Send, Trash2, X } from 'lucide-react';
import {
  createCompComment,
  deleteCompComment,
  getCachedCompComments,
  listCompComments,
  PlazaApiError,
  setCachedCompComments,
  voteCompComment,
  type PlazaCommentItem,
  type PlazaSession,
} from '../shared/plazaApi';
import './plazaWidgets.css';
import { pollWhileVisible } from '../mobile/usePanelVisible';

interface CompCommentsPanelProps {
  compId: string;
  session: PlazaSession | null;
  onRequireAuth(hint?: string): void;
  onCommentCountChange?(compId: string, count: number): void;
  isLocalOnly?: boolean;
}

const COOLDOWN_MS = 30 * 60 * 1000;

function formatCommentTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return iso.slice(5, 16).replace('T', ' ');
}

export function CompCommentsPanel({
  compId,
  session,
  onRequireAuth,
  onCommentCountChange,
  isLocalOnly = false,
}: CompCommentsPanelProps) {
  const [items, setItems] = useState<PlazaCommentItem[]>(() =>
    (!isLocalOnly && compId ? getCachedCompComments(compId, session?.token)?.items ?? [] : []),
  );
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [content, setContent] = useState('');
  const [composerFocused, setComposerFocused] = useState(false);
  const [replyTo, setReplyTo] = useState<{ id: string; nickname: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number>(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const onCountChangeRef = useRef(onCommentCountChange);
  onCountChangeRef.current = onCommentCountChange;
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const lastTs = session?.user.lastCommentAt ? Date.parse(session.user.lastCommentAt) : 0;
    if (Number.isFinite(lastTs) && lastTs > 0) {
      setCooldownUntilMs(prev => Math.max(prev, lastTs + COOLDOWN_MS));
    }
  }, [session?.user.lastCommentAt]);

  const cooldownRemainingSec = Math.max(0, Math.ceil((cooldownUntilMs - nowTick) / 1000));

  useEffect(() => {
    if (cooldownRemainingSec <= 0) return;
    return pollWhileVisible(() => setNowTick(Date.now()), 5000);
  }, [cooldownRemainingSec > 0]);

  const loadComments = useCallback(async (signal?: AbortSignal, force = false) => {
    if (isLocalOnly || !compId) {
      setItems([]);
      setLoadError('');
      setLoading(false);
      return;
    }
    const cached = getCachedCompComments(compId, session?.token);
    if (!force && cached) {
      const cachedItems = Array.isArray(cached.items) ? cached.items : [];
      setItems(cachedItems);
      setLoadError('');
      onCountChangeRef.current?.(compId, cachedItems.filter(c => !c.isDeleted).length);
      if (cached.fresh) {
        setLoading(false);
        return;
      }
    } else if (!force) {
      setItems([]);
    }

    const silent = !force && Boolean(cached);
    if (!silent) setLoading(true);
    setLoadError('');
    try {
      const res = await listCompComments(compId, session?.token, signal);
      const nextItems = Array.isArray(res?.items) ? res.items : [];
      setItems(nextItems);
      setCachedCompComments(compId, nextItems, session?.token);
      const visibleCount = nextItems.filter(c => !c.isDeleted).length;
      onCountChangeRef.current?.(compId, visibleCount);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (!silent) setLoadError(err instanceof Error ? err.message : '加载评论失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [compId, isLocalOnly, session?.token]);

  useEffect(() => {
    const controller = new AbortController();
    setReplyTo(null);
    setActionError('');
    setActionNotice('');
    void loadComments(controller.signal, false);
    return () => controller.abort();
  }, [loadComments]);

  const visibleCount = useMemo(() => items.filter(c => !c.isDeleted).length, [items]);
  const isExpanded = composerFocused || content.includes('\n') || content.length > 26;

  const submitComment = async () => {
    if (!session) {
      onRequireAuth('登录后即可发表实战评价与回复（无需验证码，密码直登）');
      return;
    }
    const trimmed = content.trim();
    if (trimmed.length < 2) {
      setActionError('评论至少需要 2 个字');
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    setActionError('');
    setActionNotice('');
    try {
      const res = await createCompComment(session.token, compId, trimmed, replyTo?.id ?? null);
      const nextList = [res.item, ...items].sort((a, b) => b.likeCount - a.likeCount || b.createdAt.localeCompare(a.createdAt));
      setItems(nextList);
      setCachedCompComments(compId, nextList, session.token);
      setContent('');
      setComposerFocused(false);
      setReplyTo(null);
      setCooldownUntilMs(Date.now() + COOLDOWN_MS);
      setNowTick(Date.now());
      onCommentCountChange?.(compId, nextList.filter(c => !c.isDeleted).length);
    } catch (err) {
      if (err instanceof PlazaApiError && err.retryAfterSeconds) {
        setCooldownUntilMs(Date.now() + err.retryAfterSeconds * 1000);
        setNowTick(Date.now());
      }
      setActionError(err instanceof Error ? err.message : '发表评论失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitComment();
  };

  const handleVote = async (commentId: string, kind: 'upvote' | 'report') => {
    if (!session) {
      onRequireAuth('登录后即可点赞或反馈评论');
      return;
    }
    setActionError('');
    setActionNotice('');
    try {
      const res = await voteCompComment(session.token, commentId, kind);
      if (kind === 'report') {
        setActionNotice('已记录举报反馈，感谢维护社区环境');
        return;
      }
      setItems(prev => {
        const nextList = prev
          .map(c => c.id === commentId ? { ...c, likeCount: res.likeCount, viewerLiked: res.active } : c)
          .sort((a, b) => b.likeCount - a.likeCount || b.createdAt.localeCompare(a.createdAt));
        setCachedCompComments(compId, nextList, session.token);
        return nextList;
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleDelete = async (commentId: string) => {
    if (!session) return;
    setActionError('');
    try {
      const res = await deleteCompComment(session.token, commentId);
      setItems(prev => {
        const next = res.softDeleted
          ? prev.map(c => c.id === commentId
            ? { ...c, isDeleted: true, status: 'deleted' as const, authorNickname: '', content: '该评论已由作者删除', isMine: false }
            : c)
          : prev.filter(c => c.id !== commentId);
        setCachedCompComments(compId, next, session.token);
        onCommentCountChange?.(compId, next.filter(c => !c.isDeleted).length);
        return next;
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '删除评论失败');
    }
  };

  if (isLocalOnly) {
    return (
      <div className="d-comments-panel">
        <div className="d-comments-head">
          <strong>阵容评论</strong>
          <span className="d-comments-badge">本地未发布阵容</span>
        </div>
        <p className="d-comments-note">
          当前为仅保存在本机的自建阵容。前往 <strong>02 阵容工坊</strong> 点击「发布到广场」后，即可开放全站评论与点赞交流。
        </p>
      </div>
    );
  }

  return (
    <div className="d-comments-panel p-comments-live">
      <div className="d-comments-head">
        <strong>
          <MessageSquare size={13} aria-hidden="true" />
          阵容评论 <small>({visibleCount})</small>
        </strong>
        <div className="p-comments-head-right">
          <span className="d-comments-badge">按赞排序 · 30分钟限1条</span>
          <button
            type="button"
            className="d-icon p-mini-icon"
            aria-label="刷新评论"
            title="刷新评论"
            disabled={loading}
            onClick={() => void loadComments(undefined, true)}
          >
            <RefreshCw size={12} className={loading ? 'p-spin' : undefined} />
          </button>
        </div>
      </div>

      <div className="p-comments-list" aria-live="polite">
        {loading && !items.length && <p className="d-muted p-comments-empty">正在加载社区评论…</p>}
        {!loading && loadError && !items.length && (
          <p className="p-comment-msg is-error p-comments-empty">
            {loadError}
            <button type="button" className="d-text-button" onClick={() => void loadComments(undefined, true)}>重试</button>
          </p>
        )}
        {!loading && !loadError && !items.length && (
          <p className="d-muted p-comments-empty">暂无评论，欢迎分享你的实战体感与避坑提示。</p>
        )}
        {items.map(item => (
          <article key={item.id} className={`p-comment-item${item.isDeleted ? ' is-deleted' : ''}`}>
            <div className="p-comment-meta">
              <strong className="p-comment-author">
                {item.isDeleted ? '已删除' : item.authorNickname}
              </strong>
              {item.replyToNickname && !item.isDeleted && (
                <span className="p-comment-reply-tag">回复 @{item.replyToNickname}</span>
              )}
              <span className="p-comment-time">{formatCommentTime(item.createdAt)}</span>
            </div>
            <p className="p-comment-body">{item.content}</p>
            {!item.isDeleted && (
              <div className="p-comment-foot">
                <button
                  type="button"
                  className={`p-comment-btn${item.viewerLiked ? ' is-active' : ''}`}
                  aria-pressed={item.viewerLiked}
                  onClick={() => void handleVote(item.id, 'upvote')}
                >
                  <Heart size={11} fill={item.viewerLiked ? 'currentColor' : 'none'} />
                  <span>{item.likeCount}</span>
                </button>
                <button
                  type="button"
                  className="p-comment-btn"
                  onClick={() => {
                    if (!session) {
                      onRequireAuth('登录后即可回复评论');
                      return;
                    }
                    setReplyTo({ id: item.id, nickname: item.authorNickname });
                    setComposerFocused(true);
                    window.setTimeout(() => inputRef.current?.focus(), 0);
                  }}
                >
                  <Reply size={11} />回复
                </button>
                {(item.isMine || Boolean(session?.user.isAdmin)) ? (
                  <button
                    type="button"
                    className="p-comment-btn is-danger"
                    title={item.isMine ? '删除我的评论' : '管理员删除该评论'}
                    onClick={() => void handleDelete(item.id)}
                  >
                    <Trash2 size={11} />删除
                  </button>
                ) : (
                  <button
                    type="button"
                    className="p-comment-btn"
                    title="举报违规评论"
                    onClick={() => void handleVote(item.id, 'report')}
                  >
                    <Flag size={11} />举报
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </div>

      {actionError && <p className="p-comment-msg is-error" role="alert">{actionError}</p>}
      {actionNotice && <p className="p-comment-msg is-ok">{actionNotice}</p>}
      {loadError && items.length > 0 && (
        <p className="p-comment-msg is-error">
          {loadError}
          <button type="button" className="d-text-button" onClick={() => void loadComments(undefined, true)}>重试</button>
        </p>
      )}

      {!session ? (
        <div className="p-comments-composer-dock p-comments-auth-bar">
          <span className="p-comments-auth-hint">登录后发表阵容评论与回复</span>
          <button
            type="button"
            className="d-button d-primary d-small p-comments-auth-btn"
            onClick={() => onRequireAuth('登录社区账号后即可发表评论与点赞')}
          >
            登录后评论
          </button>
        </div>
      ) : (
        <form className="d-comments-composer p-comments-composer-dock" onSubmit={handleSubmit}>
          {replyTo && (
            <div className="p-reply-banner">
              <span>回复 @{replyTo.nickname}</span>
              <button type="button" aria-label="取消回复" onClick={() => setReplyTo(null)}>
                <X size={12} />
              </button>
            </div>
          )}
          <div className="p-comments-input-row">
            <textarea
              ref={inputRef}
              className={`d-comments-input${isExpanded ? ' is-expanded' : ''}`}
              rows={isExpanded ? 3 : 1}
              maxLength={400}
              aria-label="发表阵容评论"
              value={content}
              onFocus={() => setComposerFocused(true)}
              onBlur={() => { if (!content) setComposerFocused(false); }}
              onChange={e => { setContent(e.target.value); setActionError(''); }}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submitComment();
                }
              }}
              placeholder={
                cooldownRemainingSec > 0
                  ? `发言冷却中（还剩约 ${Math.ceil(cooldownRemainingSec / 60)} 分钟）…`
                  : '分享实战心得或避坑提示（Ctrl+Enter 发送）…'
              }
              disabled={submitting || cooldownRemainingSec > 0}
            />
            <button
              type="submit"
              className="d-button d-primary d-small p-comments-send-btn"
              disabled={submitting || cooldownRemainingSec > 0 || content.trim().length < 2}
            >
              <Send size={12} />
              <span>{submitting ? '发送中' : replyTo ? '回复' : '发送'}</span>
            </button>
          </div>
          {isExpanded && (
            <div className="p-comments-dock-meta">
              <span className="p-comment-counter">
                {cooldownRemainingSec > 0
                  ? `冷却剩余 ${Math.ceil(cooldownRemainingSec / 60)} 分钟`
                  : `${[...content].length}/400 · Ctrl+Enter 快捷发送`}
              </span>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
