// 青逝痕 Tenkinoko 制作
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Film,
  Flame,
  Globe,
  ImagePlus,
  Inbox,
  Lightbulb,
  Loader2,
  Lock,
  MessageCircle,
  MessageSquare,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Send,
  Shield,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import {
  createBoardComment,
  createBoardPost,
  createFeedbackTicket,
  deleteBoardComment,
  deleteBoardPost,
  deleteFeedbackTicket,
  fetchBoardComments,
  fetchBoardPosts,
  fetchFeedbackTickets,
  PlazaApiError,
  toggleBoardPostVote,
  updateBoardPostAdmin,
  updateFeedbackTicket,
  uploadTicketMediaFile,
  type BoardCategory,
  type BoardCategoryCounts,
  type BoardComment,
  type BoardPost,
  type BoardSortMode,
  type BoardStatus,
  type FeedbackTicket,
  type PlazaSession,
  type TicketAttachment,
  type TicketCategory,
  type TicketStatus,
} from '../shared/plazaApi';
import { advanceMediaElementFallback, resolvePreferredMediaUrl } from '../shared/prtsEndpoints';
import type { TerminalThemeId } from '../shared/terminalThemes';
import closureChibiUrl from './assets/closure-chibi.webp';

export interface PlazaBoardViewProps {
  privateEntry?: boolean;
  plazaSession: PlazaSession | null;
  activeTheme: TerminalThemeId;
  onRequireAuth(hint?: string): void;
  onOpenImage(url: string, title: string): void;
  onNotify(msg: string): void;
}

type BoardFeedTab = 'all' | BoardCategory | 'private';

const AUTH_HINT = '登录社区账号后即可发送留言、附议投票或提交工单';

const WIN_BAR_TITLES: Record<TerminalThemeId, string> = {
  closure: 'CLOSURE // 05 工程部共创留言板',
  protocol: 'STRONGHOLD // 05 工程部共创留言板',
  ursus: 'URSUS UNION // 05 工程部共创留言板',
  endfield: 'PRTS // 05 工程部共创留言板',
};

const COMPOSER_CATEGORIES: readonly {
  id: BoardCategory;
  emoji: string;
  label: string;
  ticketCategory: TicketCategory;
}[] = [
  { id: 'chat', emoji: '💬', label: '畅所欲言', ticketCategory: 'other' },
  { id: 'suggest', emoji: '💡', label: '优化建议', ticketCategory: 'suggestion' },
  { id: 'bug', emoji: '🐛', label: 'Bug 反馈', ticketCategory: 'bug' },
];

const BOARD_CATEGORY_LABELS: Record<BoardCategory, string> = {
  chat: '💬 畅所欲言',
  suggest: '💡 优化建议',
  bug: '🐛 Bug 反馈',
};

const BOARD_STATUS_LABELS: Record<Exclude<BoardStatus, ''>, string> = {
  open: '待站长确认',
  wip: '⚡ 开发跟进中',
  done: '✅ 已实装 / 已修复',
  closed: '已关闭',
};

const BOARD_ADMIN_STATUSES: readonly { value: BoardStatus; label: string }[] = [
  { value: '', label: '无' },
  { value: 'open', label: '待确认' },
  { value: 'wip', label: '跟进中' },
  { value: 'done', label: '已解决' },
  { value: 'closed', label: '已关闭' },
];

const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  bug: '🐛 Bug 反馈',
  suggestion: '💡 优化建议',
  data: '📚 数据纠错',
  other: '💬 畅所欲言',
};

const TICKET_STATUS_OPTIONS: readonly { value: TicketStatus; label: string; tone: string }[] = [
  { value: 'open', label: '待处理', tone: 'open' },
  { value: 'in_progress', label: '处理中', tone: 'progress' },
  { value: 'resolved', label: '已解决', tone: 'resolved' },
  { value: 'closed', label: '已关闭', tone: 'closed' },
];

const EMPTY_COUNTS: BoardCategoryCounts = { all: 0, chat: 0, suggest: 0, bug: 0 };

function formatBoardTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 16);
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function buildClientMeta(activeTheme: TerminalThemeId): Record<string, string> {
  return {
    product: PRODUCT_BRAND.shortName,
    mode: PRODUCT_BRAND.mode,
    theme: activeTheme,
    viewport: typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown',
    platform: typeof navigator !== 'undefined' ? (navigator.platform || 'unknown') : 'unknown',
  };
}

function insertPostKeepingPinned(list: BoardPost[], incoming: BoardPost): BoardPost[] {
  const without = list.filter(p => p.id !== incoming.id);
  const pinned = without.filter(p => p.pinned);
  const regular = without.filter(p => !p.pinned);
  if (incoming.pinned) {
    return [incoming, ...pinned, ...regular];
  }
  return [...pinned, incoming, ...regular];
}

function sortPostsKeepingPinned(list: BoardPost[], sortMode: BoardSortMode): BoardPost[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (sortMode === 'votes' && a.voteCount !== b.voteCount) {
      return b.voteCount - a.voteCount;
    }
    return b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
  });
}

function isVideoFile(file: File): boolean {
  return (
    file.type === 'video/mp4'
    || file.type === 'video/webm'
    || file.type.startsWith('video/')
    || /\.(mp4|webm|mov|mkv|avi)$/i.test(file.name)
  );
}

interface AttachmentGridProps {
  attachments: TicketAttachment[];
  title: string;
  readonly?: boolean;
  onOpenImage(url: string, title: string): void;
  onRemove?(key: string): void;
}

function AttachmentGrid({ attachments, title, readonly = false, onOpenImage, onRemove }: AttachmentGridProps) {
  if (attachments.length === 0) return null;
  return (
    <div className={`wb-att-grid${readonly ? ' is-readonly' : ''}`}>
      {attachments.map(att => {
        const mediaUrl = resolvePreferredMediaUrl(att.url);
        return (
          <div key={att.key} className={`wb-att-card is-${att.kind}`}>
            {att.kind === 'image' ? (
              <img
                src={mediaUrl}
                alt={att.name || title}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
                onClick={() => onOpenImage(mediaUrl, att.name || title)}
              />
            ) : (
              <video
                src={mediaUrl}
                controls
                preload="metadata"
                onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
              />
            )}
            <div className="wb-att-foot">
              <span title={att.name}>{att.name} · {formatBytes(att.size)}</span>
              {!readonly && onRemove && (
                <button
                  type="button"
                  aria-label={`移除附件 ${att.name}`}
                  onClick={() => onRemove(att.key)}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface BoardPostCardProps {
  post: BoardPost;
  plazaSession: PlazaSession | null;
  isAdmin: boolean;
  voting: boolean;
  expanded: boolean;
  comments: BoardComment[] | undefined;
  commentsLoading: boolean;
  commentsHasMore: boolean;
  commentsLoadingMore: boolean;
  commentsError: string;
  commentDraft: string;
  commentSubmitting: boolean;
  confirmDeletePost: boolean;
  confirmDeleteCommentId: string | null;
  adminSaving: boolean;
  adminReplyDraft: string;
  onVote(post: BoardPost): void;
  onToggleComments(postId: string): void;
  onDeletePost(post: BoardPost): void;
  onOpenImage(url: string, title: string): void;
  onCommentDraftChange(postId: string, value: string): void;
  onSubmitComment(post: BoardPost): void;
  onDeleteComment(postId: string, commentId: string): void;
  onRetryComments(postId: string): void;
  onLoadOlderComments(postId: string): void;
  onAdminPatch(post: BoardPost, patch: { pinned?: boolean; status?: BoardStatus; adminReply?: string }): void;
  onAdminReplyDraftChange(postId: string, value: string): void;
}

function BoardPostCard({
  post,
  plazaSession,
  isAdmin,
  voting,
  expanded,
  comments,
  commentsLoading,
  commentsHasMore,
  commentsLoadingMore,
  commentsError,
  commentDraft,
  commentSubmitting,
  confirmDeletePost,
  confirmDeleteCommentId,
  adminSaving,
  adminReplyDraft,
  onVote,
  onToggleComments,
  onDeletePost,
  onOpenImage,
  onCommentDraftChange,
  onSubmitComment,
  onDeleteComment,
  onRetryComments,
  onLoadOlderComments,
  onAdminPatch,
  onAdminReplyDraftChange,
}: BoardPostCardProps) {
  const isMine = Boolean(plazaSession?.user.id && plazaSession.user.id === post.authorId);
  const canDelete = isAdmin || (isMine && !post.pinned);
  const commentsLocked = post.status === 'closed' && !isAdmin;
  const voteLabel = post.category === 'suggest' ? '附议' : '同感';

  return (
    <article className={`wb-card${post.pinned ? ' is-pinned' : ''}`}>
      <button
        type="button"
        className={`wb-vote-btn${post.viewerVoted ? ' is-voted' : ''}`}
        aria-pressed={post.viewerVoted}
        disabled={voting}
        title={post.viewerVoted ? `取消${voteLabel}` : `${voteLabel} +1`}
        onClick={() => onVote(post)}
      >
        <ChevronUp size={15} strokeWidth={2.5} aria-hidden="true" />
        <strong>{post.voteCount}</strong>
        <span>{voteLabel}</span>
      </button>

      <div className="wb-card-main">
        <div className="wb-card-top">
          <div className="wb-card-badges">
            {post.pinned && <span className="wb-badge is-pinned">📌 置顶</span>}
            <span className={`wb-badge is-cat-${post.category}`}>{BOARD_CATEGORY_LABELS[post.category]}</span>
            {post.status && (
              <span className={`wb-badge is-status-${post.status}`}>
                {BOARD_STATUS_LABELS[post.status]}
              </span>
            )}
            <span className="wb-card-meta">
              <strong>@{post.authorNickname}</strong>
              <span>· {formatBoardTime(post.createdAt)}</span>
            </span>
          </div>

          <div className="wb-card-actions">
            <button
              type="button"
              className={`wb-card-action-btn${expanded ? ' is-active' : ''}`}
              aria-expanded={expanded}
              onClick={() => onToggleComments(post.id)}
            >
              <MessageCircle size={12} aria-hidden="true" />
              <span>{post.commentCount} 条跟评</span>
            </button>
            {canDelete && (
              <button
                type="button"
                className={`wb-del-btn${confirmDeletePost ? ' is-confirm' : ''}`}
                disabled={adminSaving}
                title={confirmDeletePost ? '再次点击确认删除' : '删除留言'}
                onClick={() => onDeletePost(post)}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>{confirmDeletePost ? '确认删除' : '删除'}</span>
              </button>
            )}
          </div>
        </div>

        <h3 className="wb-card-title">{post.title}</h3>
        {post.content && <p className="wb-card-content">{post.content}</p>}

        {post.attachments.length > 0 && (
          <AttachmentGrid
            attachments={post.attachments}
            title={post.title}
            readonly
            onOpenImage={onOpenImage}
          />
        )}

        {post.adminReply && (
          <div className="wb-dev-reply">
            <div className="wb-dev-reply-head">
              <strong>⚡ 开发者回复{post.repliedBy ? `（${post.repliedBy}）` : ''}</strong>
              {post.repliedAt && <small>{formatBoardTime(post.repliedAt)}</small>}
            </div>
            <p>{post.adminReply}</p>
          </div>
        )}

        {isAdmin && (
          <div className="wb-admin-bar" aria-label="站长留言管理">
            <div className="wb-admin-controls">
              <button
                type="button"
                className={`wb-admin-pin-btn${post.pinned ? ' is-pinned' : ''}`}
                disabled={adminSaving}
                onClick={() => onAdminPatch(post, { pinned: !post.pinned })}
              >
                {post.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                <span>{post.pinned ? '取消置顶' : '置顶'}</span>
              </button>
              <div className="wb-status-pills" role="group" aria-label="切换处理状态">
                {BOARD_ADMIN_STATUSES.map(opt => (
                  <button
                    key={opt.value || 'none'}
                    type="button"
                    className={`wb-status-pill-btn${post.status === opt.value ? ' is-active' : ''}`}
                    aria-pressed={post.status === opt.value}
                    disabled={adminSaving}
                    onClick={() => onAdminPatch(post, { status: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="wb-admin-reply-row">
              <input
                type="text"
                className="wb-input wb-admin-input"
                maxLength={2000}
                value={adminReplyDraft}
                placeholder="填写开发者官方回复（公开展示在卡片上）…"
                onChange={e => onAdminReplyDraftChange(post.id, e.target.value)}
              />
              <button
                type="button"
                className="d-button d-small d-primary"
                disabled={adminSaving}
                onClick={() => onAdminPatch(post, { adminReply: adminReplyDraft })}
              >
                {adminSaving ? '保存中…' : '保存回复'}
              </button>
              {(post.adminReply || adminReplyDraft) && (
                <button
                  type="button"
                  className="d-button d-small"
                  disabled={adminSaving}
                  onClick={() => {
                    onAdminReplyDraftChange(post.id, '');
                    onAdminPatch(post, { adminReply: '' });
                  }}
                >
                  清空回复
                </button>
              )}
            </div>
          </div>
        )}

        {expanded && (
          <div className="wb-comments">
            {commentsLoading && !comments && (
              <div className="wb-comments-state">
                <Loader2 size={14} className="p-spin" /> 正在加载跟评…
              </div>
            )}
            {!commentsLoading && commentsError && (
              <div className="wb-comments-state is-error">
                <span>{commentsError}</span>
                <button type="button" className="d-text-button" onClick={() => onRetryComments(post.id)}>
                  重试
                </button>
              </div>
            )}
            {!commentsLoading && !commentsError && (comments?.length ?? 0) === 0 && (
              <div className="wb-comments-state">暂无跟评，欢迎补充你的想法或复现线索。</div>
            )}
            {comments && comments.length > 0 && (
              <div className="wb-comment-list">
                {commentsHasMore && (
                  <div className="wb-comments-state" style={{ justifyContent: 'center', padding: '4px 0 8px' }}>
                    <button
                      type="button"
                      className="d-text-button"
                      disabled={commentsLoadingMore}
                      onClick={() => onLoadOlderComments(post.id)}
                    >
                      {commentsLoadingMore ? '正在加载更早跟评…' : '查看更早跟评'}
                    </button>
                  </div>
                )}
                {comments.map(c => {
                  const canDelComment = isAdmin || (Boolean(plazaSession?.user.id) && plazaSession?.user.id === c.authorId);
                  const isConfirm = confirmDeleteCommentId === c.id;
                  return (
                    <div key={c.id} className="wb-comment-item">
                      <div className="wb-comment-head">
                        <strong className="wb-comment-author">{c.authorNickname}</strong>
                        {c.isAdmin && <span className="wb-admin-badge">站长</span>}
                        <span className="wb-comment-time">{formatBoardTime(c.createdAt)}</span>
                        {canDelComment && (
                          <button
                            type="button"
                            className={`wb-comment-del${isConfirm ? ' is-confirm' : ''}`}
                            onClick={() => onDeleteComment(post.id, c.id)}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                            <span>{isConfirm ? '确认' : '删除'}</span>
                          </button>
                        )}
                      </div>
                      <p className="wb-comment-body">{c.content}</p>
                    </div>
                  );
                })}
              </div>
            )}

            {commentsLocked ? (
              <div className="wb-comments-locked">该帖已锁定关闭跟评</div>
            ) : (
              <form
                className="wb-comment-form"
                onSubmit={e => {
                  e.preventDefault();
                  onSubmitComment(post);
                }}
              >
                <input
                  type="text"
                  className="wb-input wb-comment-input"
                  maxLength={500}
                  value={commentDraft}
                  placeholder={plazaSession ? '写下你的跟评（1~500 字）…' : '登录后即可参与跟评…'}
                  onChange={e => onCommentDraftChange(post.id, e.target.value)}
                />
                <button
                  type="submit"
                  className="d-button d-small d-primary"
                  disabled={commentSubmitting}
                >
                  <Send size={12} />
                  <span>{commentSubmitting ? '发送中' : '发送'}</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

export const PlazaBoardView = React.memo(function PlazaBoardView({
  privateEntry = false,
  plazaSession,
  activeTheme,
  onRequireAuth,
  onOpenImage,
  onNotify,
}: PlazaBoardViewProps) {
  const [serverIsAdmin, setServerIsAdmin] = useState(false);
  const isAdmin = Boolean(plazaSession?.token && (plazaSession.user.isAdmin || serverIsAdmin));

  // Composer state (preserved across auth prompts)
  const [composerCategory, setComposerCategory] = useState<BoardCategory>('chat');
  const [isPrivate, setIsPrivate] = useState(privateEntry);
  useEffect(() => {
    // 留言板切页保活，普通入口不能把未提交的私密草稿切回公开。
    if (privateEntry) setIsPrivate(true);
  }, [privateEntry]);
  const [chatDetailOpen, setChatDetailOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [attachments, setAttachments] = useState<TicketAttachment[]>([]);
  const [uploading, setUploading] = useState<{ name: string; pct: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [composerError, setComposerError] = useState('');

  // Feed filter / sort / search state
  const [activeTab, setActiveTab] = useState<BoardFeedTab>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sortMode, setSortMode] = useState<BoardSortMode>('votes');

  // Public board list state
  const [counts, setCounts] = useState<BoardCategoryCounts>(EMPTY_COUNTS);
  const [total, setTotal] = useState(0);
  const [posts, setPosts] = useState<BoardPost[]>([]);
  const [postsLoading, setPostsLoading] = useState(true);
  const [postsLoadingMore, setPostsLoadingMore] = useState(false);
  const [postsError, setPostsError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [votingIds, setVotingIds] = useState<Record<string, boolean>>({});
  const [confirmDeletePostId, setConfirmDeletePostId] = useState<string | null>(null);

  // Comments drawer state
  const [expandedPostIds, setExpandedPostIds] = useState<Record<string, boolean>>({});
  const [commentsByPostId, setCommentsByPostId] = useState<Record<string, BoardComment[]>>({});
  const [commentsHasMoreByPostId, setCommentsHasMoreByPostId] = useState<Record<string, boolean>>({});
  const [commentsLoadingIds, setCommentsLoadingIds] = useState<Record<string, boolean>>({});
  const [commentsLoadingMoreIds, setCommentsLoadingMoreIds] = useState<Record<string, boolean>>({});
  const [commentsErrorIds, setCommentsErrorIds] = useState<Record<string, string>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentSubmittingIds, setCommentSubmittingIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<string | null>(null);

  // Admin inline edit state for public posts
  const [adminReplyDrafts, setAdminReplyDrafts] = useState<Record<string, string>>({});
  const [adminSavingPostIds, setAdminSavingPostIds] = useState<Record<string, boolean>>({});

  // Private tickets state
  const [tickets, setTickets] = useState<FeedbackTicket[]>([]);
  const [openTicketCount, setOpenTicketCount] = useState(0);
  const [ticketStatusFilter, setTicketStatusFilter] = useState<TicketStatus | ''>('');
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState('');
  const [ticketAdminDrafts, setTicketAdminDrafts] = useState<Record<string, { status: TicketStatus; reply: string }>>({});
  const [savingTicketId, setSavingTicketId] = useState<string | null>(null);
  const [confirmDeleteTicketId, setConfirmDeleteTicketId] = useState<string | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const postsEpochRef = useRef(0);
  const ticketsEpochRef = useRef(0);
  const commentsEpochRef = useRef(0);
  const commentsByPostIdRef = useRef<Record<string, BoardComment[]>>({});
  commentsByPostIdRef.current = commentsByPostId;
  const expandedPostIdsRef = useRef<Record<string, boolean>>({});
  expandedPostIdsRef.current = expandedPostIds;

  // 280ms debounce for public board search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Reset auth-only state on logout
  useEffect(() => {
    if (!plazaSession?.token) {
      ticketsEpochRef.current += 1;
      setServerIsAdmin(false);
      setTickets([]);
      setOpenTicketCount(0);
      setTicketsLoading(false);
      setTicketsError('');
      setConfirmDeletePostId(null);
      setConfirmDeleteTicketId(null);
      setConfirmDeleteCommentId(null);
    }
  }, [plazaSession?.token]);

  // Fetch public posts (zero 401 for guests)
  useEffect(() => {
    if (activeTab === 'private') return;
    const epoch = ++postsEpochRef.current;
    const controller = new AbortController();
    setPostsLoading(true);
    setPostsLoadingMore(false);
    setPostsError('');
    void fetchBoardPosts({
      category: activeTab,
      sort: sortMode,
      q: debouncedQuery || undefined,
      limit: 40,
      offset: 0,
      token: plazaSession?.token,
      signal: controller.signal,
    }).then(res => {
      if (controller.signal.aborted || postsEpochRef.current !== epoch) return;
      const safePosts = Array.isArray(res?.posts) ? res.posts : [];
      if (res?.counts) setCounts(res.counts);
      setTotal(typeof res?.total === 'number' && Number.isFinite(res.total) ? res.total : safePosts.length);
      setPosts(safePosts);
      setServerIsAdmin(Boolean(plazaSession?.token && res?.isAdmin));
      setAdminReplyDrafts(prev => {
        const next = { ...prev };
        for (const p of safePosts) {
          if (next[p.id] === undefined) {
            next[p.id] = p.adminReply || '';
          }
        }
        return next;
      });
    }).catch(err => {
      if ((err as { name?: string })?.name === 'AbortError' || postsEpochRef.current !== epoch) return;
      setPostsError(err instanceof Error ? err.message : '加载留言列表失败，请稍后重试');
    }).finally(() => {
      if (!controller.signal.aborted && postsEpochRef.current === epoch) {
        setPostsLoading(false);
      }
    });
    return () => {
      postsEpochRef.current += 1;
      controller.abort();
    };
  }, [activeTab, debouncedQuery, plazaSession?.token, reloadNonce, sortMode]);

  const loadTickets = useCallback(async (silentBadgeOnly = false) => {
    if (!plazaSession?.token) return;
    const epoch = ++ticketsEpochRef.current;
    if (!silentBadgeOnly) {
      setTicketsLoading(true);
      setTicketsError('');
    }
    try {
      const res = await fetchFeedbackTickets(plazaSession.token, {
        scope: isAdmin ? 'all' : 'mine',
        status: silentBadgeOnly ? '' : ticketStatusFilter,
      });
      if (ticketsEpochRef.current !== epoch) return;
      setServerIsAdmin(res.isAdmin);
      if (res.isAdmin) setOpenTicketCount(res.openCount);
      if (!silentBadgeOnly) {
        setTickets(res.tickets);
        setTicketAdminDrafts(prev => {
          const next = { ...prev };
          for (const tk of res.tickets) {
            if (!next[tk.id]) {
              next[tk.id] = { status: tk.status, reply: tk.adminReply || '' };
            }
          }
          return next;
        });
      }
    } catch (err) {
      if (ticketsEpochRef.current !== epoch) return;
      if (!silentBadgeOnly) {
        setTicketsError(err instanceof Error ? err.message : '加载私密工单失败');
      }
    } finally {
      if (!silentBadgeOnly && ticketsEpochRef.current === epoch) {
        setTicketsLoading(false);
      }
    }
  }, [isAdmin, plazaSession?.token, ticketStatusFilter]);

  useEffect(() => {
    if (!plazaSession?.token) return;
    if (activeTab === 'private') {
      void loadTickets(false);
    } else if (isAdmin) {
      void loadTickets(true);
    }
  }, [activeTab, isAdmin, loadTickets, plazaSession?.token]);

  const imageCount = attachments.filter(a => a.kind === 'image').length;
  const videoCount = attachments.filter(a => a.kind === 'video').length;
  const showTextarea = isPrivate || composerCategory !== 'chat' || chatDetailOpen || content.length > 0;
  const maxImagesAllowed = isPrivate ? 4 : composerCategory === 'chat' ? 0 : 2;
  const hasIncompatiblePublicMedia = !isPrivate && (
    (composerCategory === 'chat' && attachments.length > 0)
    || (composerCategory !== 'chat' && (videoCount > 0 || imageCount > 2))
  );

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!plazaSession?.token) {
      onRequireAuth(AUTH_HINT);
      return;
    }
    if (composerCategory === 'chat' && !isPrivate) {
      setComposerError('💬 畅聊模式为纯文字；切换「优化建议 / Bug 反馈 / 仅站长可见」可粘贴或上传截图');
      return;
    }
    setComposerError('');
    const fileList = Array.from(files);
    let curImages = attachments.filter(a => a.kind === 'image').length;
    let curVideos = attachments.filter(a => a.kind === 'video').length;

    for (const file of fileList) {
      const isVid = isVideoFile(file);
      if (isVid) {
        if (!isPrivate) {
          setComposerError('公开留言仅支持截图，如需上传录屏请开启右上角「仅站长可见」');
          continue;
        }
        if (curVideos >= 1) {
          setComposerError('每条私密工单最多附带 1 个视频（MP4 / WebM，≤ 20 MB）');
          continue;
        }
      } else {
        const limit = isPrivate ? 4 : 2;
        if (curImages >= limit) {
          setComposerError(isPrivate ? '每条工单最多附带 4 张截图' : '公开留言最多附带 2 张截图');
          continue;
        }
      }

      setUploading({ name: file.name || '剪贴板截图.png', pct: 8 });
      try {
        const uploaded = await uploadTicketMediaFile(plazaSession.token, file, pct => {
          setUploading({ name: file.name || '剪贴板截图.png', pct });
        });
        setAttachments(prev => (prev.some(item => item.key === uploaded.key) ? prev : [...prev, uploaded]));
        if (uploaded.kind === 'video') curVideos += 1;
        else curImages += 1;
      } catch (err) {
        setComposerError(err instanceof PlazaApiError ? err.message : (err instanceof Error ? err.message : '附件上传失败'));
      } finally {
        setUploading(null);
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent) => {
    const items = event.clipboardData?.items;
    const files: File[] = [];
    if (items) {
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && (item.type.startsWith('image/') || item.type.startsWith('video/'))) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (files.length === 0 && event.clipboardData?.files?.length) {
      for (const f of Array.from(event.clipboardData.files)) {
        if (f.type.startsWith('image/') || f.type.startsWith('video/')) files.push(f);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      void handleUploadFiles(files);
    }
  };

  const handleSubmitComposer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plazaSession?.token) {
      onRequireAuth(AUTH_HINT);
      return;
    }
    setComposerError('');
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();

    if (trimmedTitle.length < 2 || trimmedTitle.length > 80) {
      setComposerError('请填写 2~80 字的标题');
      return;
    }

    if (isPrivate) {
      if (trimmedContent.length < 5) {
        setComposerError('私密工单请补充至少 5 字详细说明');
        return;
      }
      if (trimmedContent.length > 3000) {
        setComposerError('私密工单详细说明不能超过 3000 字');
        return;
      }
      setSubmitting(true);
      try {
        const ticketCategory = COMPOSER_CATEGORIES.find(c => c.id === composerCategory)?.ticketCategory ?? 'other';
        await createFeedbackTicket(plazaSession.token, {
          category: ticketCategory,
          title: trimmedTitle,
          description: trimmedContent,
          attachments: attachments.map(a => ({ key: a.key, name: a.name })),
          clientMeta: buildClientMeta(activeTheme),
        });
        setTitle('');
        setContent('');
        setAttachments([]);
        setChatDetailOpen(false);
        setActiveTab('private');
        onNotify('已作为私密工单投递至站长收件箱！');
        void loadTickets(false);
      } catch (err) {
        setComposerError(err instanceof PlazaApiError ? err.message : (err instanceof Error ? err.message : '提交私密工单失败'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (trimmedContent.length > 2000) {
      setComposerError('补充说明不能超过 2000 字');
      return;
    }

    const publicAttachments = composerCategory === 'chat'
      ? []
      : attachments.filter(a => a.kind === 'image').slice(0, 2);
    if (composerCategory !== 'chat' && attachments.some(a => a.kind === 'video')) {
      setComposerError('公开留言仅支持截图，如需上传录屏请开启右上角「仅站长可见」');
      return;
    }
    if (composerCategory !== 'chat' && attachments.filter(a => a.kind === 'image').length > 2) {
      setComposerError('公开留言最多附带 2 张截图，请移除多余图片后重试');
      return;
    }

    setSubmitting(true);
    try {
      const res = await createBoardPost(plazaSession.token, {
        category: composerCategory,
        title: trimmedTitle,
        content: trimmedContent || undefined,
        attachments: publicAttachments.map(a => ({ key: a.key, name: a.name })),
        clientMeta: buildClientMeta(activeTheme),
      });
      const created = res.post;
      setTitle('');
      setContent('');
      setAttachments([]);
      setChatDetailOpen(false);
      setCounts(prev => ({
        ...prev,
        all: prev.all + 1,
        [created.category]: prev[created.category] + 1,
      }));
      if (activeTab === 'all' || activeTab === created.category) {
        setPosts(prev => insertPostKeepingPinned(prev, created));
        setTotal(prev => prev + 1);
      } else {
        setActiveTab('all');
      }
      onNotify('留言已发布！');
    } catch (err) {
      setComposerError(err instanceof PlazaApiError ? err.message : (err instanceof Error ? err.message : '发布留言失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVotePost = async (post: BoardPost) => {
    if (!plazaSession?.token) {
      onRequireAuth(AUTH_HINT);
      return;
    }
    if (votingIds[post.id]) return;
    const prevVoted = post.viewerVoted;
    const prevCount = post.voteCount;
    const optimisticVoted = !prevVoted;
    const optimisticCount = Math.max(0, prevCount + (optimisticVoted ? 1 : -1));

    setVotingIds(prev => ({ ...prev, [post.id]: true }));
    setPosts(prev => prev.map(p => (
      p.id === post.id ? { ...p, viewerVoted: optimisticVoted, voteCount: optimisticCount } : p
    )));

    try {
      const res = await toggleBoardPostVote(plazaSession.token, post.id, !post.viewerVoted);
      setPosts(prev => prev.map(p => (
        p.id === post.id ? { ...p, viewerVoted: res.voted, voteCount: res.voteCount } : p
      )));
    } catch (err) {
      setPosts(prev => prev.map(p => (
        p.id === post.id ? { ...p, viewerVoted: prevVoted, voteCount: prevCount } : p
      )));
      onNotify(err instanceof Error ? err.message : '附议操作失败');
    } finally {
      setVotingIds(prev => ({ ...prev, [post.id]: false }));
    }
  };

  const loadCommentsForPost = useCallback(async (postId: string) => {
    const epoch = commentsEpochRef.current;
    setCommentsLoadingIds(prev => ({ ...prev, [postId]: true }));
    setCommentsErrorIds(prev => ({ ...prev, [postId]: '' }));
    try {
      const res = await fetchBoardComments(postId, plazaSession?.token, 0);
      if (commentsEpochRef.current === epoch) {
        const nextComments = Array.isArray(res?.comments) ? res.comments : [];
        setCommentsByPostId(prev => ({ ...prev, [postId]: nextComments }));
        setCommentsHasMoreByPostId(prev => ({ ...prev, [postId]: Boolean(res?.hasMore) }));
      }
    } catch (err) {
      if (commentsEpochRef.current === epoch) {
        setCommentsErrorIds(prev => ({
          ...prev,
          [postId]: err instanceof Error ? err.message : '加载跟评失败',
        }));
      }
    } finally {
      if (commentsEpochRef.current === epoch) {
        setCommentsLoadingIds(prev => ({ ...prev, [postId]: false }));
      }
    }
  }, [plazaSession?.token]);

  const loadOlderCommentsForPost = useCallback(async (postId: string) => {
    const existing = commentsByPostIdRef.current[postId] ?? [];
    if (commentsLoadingMoreIds[postId]) return;
    const epoch = commentsEpochRef.current;
    setCommentsLoadingMoreIds(prev => ({ ...prev, [postId]: true }));
    try {
      const res = await fetchBoardComments(postId, plazaSession?.token, existing.length);
      if (commentsEpochRef.current === epoch) {
        const incoming = Array.isArray(res?.comments) ? res.comments : [];
        setCommentsByPostId(prev => {
          const cur = prev[postId] ?? [];
          const seen = new Set(cur.map(c => c.id));
          const older = incoming.filter(c => !seen.has(c.id));
          return { ...prev, [postId]: [...older, ...cur] };
        });
        setCommentsHasMoreByPostId(prev => ({ ...prev, [postId]: Boolean(res?.hasMore) }));
      }
    } catch (err) {
      if (commentsEpochRef.current === epoch) {
        onNotify(err instanceof Error ? err.message : '加载更早跟评失败');
      }
    } finally {
      if (commentsEpochRef.current === epoch) {
        setCommentsLoadingMoreIds(prev => ({ ...prev, [postId]: false }));
      }
    }
  }, [commentsLoadingMoreIds, onNotify, plazaSession?.token]);

  useEffect(() => {
    commentsEpochRef.current += 1;
    setCommentsByPostId({});
    setCommentsHasMoreByPostId({});
    setCommentsErrorIds({});
    setCommentsLoadingIds({});
    setCommentsLoadingMoreIds({});
    const openIds = Object.keys(expandedPostIdsRef.current).filter(id => expandedPostIdsRef.current[id]);
    for (const postId of openIds) {
      void loadCommentsForPost(postId);
    }
  }, [plazaSession?.token, loadCommentsForPost]);

  const handleToggleComments = (postId: string) => {
    const nextOpen = !expandedPostIds[postId];
    setExpandedPostIds(prev => ({ ...prev, [postId]: nextOpen }));
    if (nextOpen && !commentsByPostId[postId] && !commentsLoadingIds[postId]) {
      void loadCommentsForPost(postId);
    }
  };

  const handleSubmitComment = async (post: BoardPost) => {
    if (!plazaSession?.token) {
      onRequireAuth(AUTH_HINT);
      return;
    }
    const raw = commentDrafts[post.id] || '';
    const trimmed = raw.trim();
    if (trimmed.length < 1 || trimmed.length > 500) {
      onNotify('请填写 1~500 字的跟评内容');
      return;
    }
    if (commentSubmittingIds[post.id]) return;
    setCommentSubmittingIds(prev => ({ ...prev, [post.id]: true }));
    try {
      const res = await createBoardComment(plazaSession.token, post.id, trimmed);
      setCommentsByPostId(prev => ({
        ...prev,
        [post.id]: [...(prev[post.id] ?? []), res.comment],
      }));
      setPosts(prev => prev.map(p => (p.id === post.id ? { ...p, commentCount: res.commentCount } : p)));
      setCommentDrafts(prev => ({ ...prev, [post.id]: '' }));
      onNotify('跟评已发送');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '发送跟评失败');
    } finally {
      setCommentSubmittingIds(prev => ({ ...prev, [post.id]: false }));
    }
  };

  const handleDeleteComment = async (postId: string, commentId: string) => {
    if (!plazaSession?.token) return;
    if (confirmDeleteCommentId !== commentId) {
      setConfirmDeleteCommentId(commentId);
      return;
    }
    setConfirmDeleteCommentId(null);
    try {
      const res = await deleteBoardComment(plazaSession.token, commentId);
      setCommentsByPostId(prev => ({
        ...prev,
        [postId]: (prev[postId] ?? []).filter(c => c.id !== commentId),
      }));
      setPosts(prev => prev.map(p => (p.id === postId ? { ...p, commentCount: res.commentCount } : p)));
      onNotify('跟评已删除');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除跟评失败');
    }
  };

  const handleDeletePost = async (post: BoardPost) => {
    if (!plazaSession?.token) return;
    if (confirmDeletePostId !== post.id) {
      setConfirmDeletePostId(post.id);
      return;
    }
    setConfirmDeletePostId(null);
    setAdminSavingPostIds(prev => ({ ...prev, [post.id]: true }));
    try {
      await deleteBoardPost(plazaSession.token, post.id);
      setPosts(prev => prev.filter(p => p.id !== post.id));
      setTotal(prev => Math.max(0, prev - 1));
      setCounts(prev => ({
        ...prev,
        all: Math.max(0, prev.all - 1),
        [post.category]: Math.max(0, prev[post.category] - 1),
      }));
      onNotify('留言已删除');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '删除留言失败');
    } finally {
      setAdminSavingPostIds(prev => ({ ...prev, [post.id]: false }));
    }
  };

  const handleAdminPatchPost = async (
    post: BoardPost,
    patch: { pinned?: boolean; status?: BoardStatus; adminReply?: string },
  ) => {
    if (!plazaSession?.token || !isAdmin) return;
    setAdminSavingPostIds(prev => ({ ...prev, [post.id]: true }));
    try {
      const res = await updateBoardPostAdmin(plazaSession.token, post.id, patch);
      setPosts(prev => {
        const mapped = prev.map(p => (p.id === post.id ? res.post : p));
        return patch.pinned !== undefined ? sortPostsKeepingPinned(mapped, sortMode) : mapped;
      });
      setAdminReplyDrafts(prev => ({ ...prev, [post.id]: res.post.adminReply || '' }));
      onNotify('留言处理已保存');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '更新留言状态失败');
    } finally {
      setAdminSavingPostIds(prev => ({ ...prev, [post.id]: false }));
    }
  };

  const handleLoadMorePosts = async () => {
    if (activeTab === 'private' || postsLoadingMore || posts.length >= total) return;
    const epoch = postsEpochRef.current;
    setPostsLoadingMore(true);
    try {
      const res = await fetchBoardPosts({
        category: activeTab,
        sort: sortMode,
        q: debouncedQuery || undefined,
        limit: 40,
        offset: posts.length,
        token: plazaSession?.token,
      });
      if (postsEpochRef.current !== epoch) return;
      const safePosts = Array.isArray(res?.posts) ? res.posts : [];
      setTotal(typeof res?.total === 'number' && Number.isFinite(res.total) ? res.total : safePosts.length);
      if (res?.counts) setCounts(res.counts);
      setPosts(prev => {
        const seen = new Set(prev.map(p => p.id));
        const merged = [...prev];
        for (const item of safePosts) {
          if (!seen.has(item.id)) merged.push(item);
        }
        return merged;
      });
    } catch (err) {
      if (postsEpochRef.current !== epoch) return;
      onNotify(err instanceof Error ? err.message : '加载更多留言失败');
    } finally {
      if (postsEpochRef.current === epoch) {
        setPostsLoadingMore(false);
      }
    }
  };

  const handleAdminSaveTicket = async (ticketId: string) => {
    if (!plazaSession?.token || !isAdmin) return;
    const draft = ticketAdminDrafts[ticketId];
    if (!draft) return;
    setSavingTicketId(ticketId);
    try {
      const res = await updateFeedbackTicket(plazaSession.token, ticketId, {
        status: draft.status,
        adminReply: draft.reply,
      });
      setTickets(prev => prev.map(tk => (tk.id === ticketId ? res.ticket : tk)));
      onNotify('工单处理已保存');
      void loadTickets(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存工单处理失败');
    } finally {
      setSavingTicketId(null);
    }
  };

  const handleDeleteTicket = async (ticket: FeedbackTicket) => {
    if (!plazaSession?.token) return;
    if (confirmDeleteTicketId !== ticket.id) {
      setConfirmDeleteTicketId(ticket.id);
      return;
    }
    setConfirmDeleteTicketId(null);
    setSavingTicketId(ticket.id);
    try {
      await deleteFeedbackTicket(plazaSession.token, ticket.id);
      setTickets(prev => prev.filter(tk => tk.id !== ticket.id));
      if (isAdmin && (ticket.status === 'open' || ticket.status === 'in_progress')) {
        setOpenTicketCount(prev => Math.max(0, prev - 1));
      }
      onNotify(isAdmin ? '工单已删除' : '已撤回该私密工单');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSavingTicketId(null);
    }
  };

  return (
    <div className="wb-root">
      {/* 1. Terminal Banner */}
      <section className="wb-hero">
        <div className="wb-win-bar">
          <span className="wb-win-title">{WIN_BAR_TITLES[activeTheme]}</span>
          <span className="wb-win-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>

        <div className="wb-hero-body">
          <div className="wb-hero-copy">
            <div className="wb-hero-badges">
              <span className="wb-hero-badge">
                <MessageSquare size={12} aria-hidden="true" />
                <span>免登录可看 · 账号全端互通</span>
              </span>
              {isAdmin && (
                <span className="wb-hero-admin-pill">
                  <Shield size={12} aria-hidden="true" />
                  <span>站长管理模式</span>
                </span>
              )}
            </div>
            <h1>
              <span className="wb-hero-title-seg">罗德岛卫戍工程部</span>
              <span className="wb-hero-title-sep" aria-hidden="true"> · </span>
              <span className="wb-hero-title-seg">留言反馈黑板</span>
            </h1>
            <p className="wb-hero-desc">
              畅聊卫戍心得、给优化建议点「附议 +1」、或查看已知 Bug 修复进度；切换「仅站长可见」将直达站长私密工单箱。
            </p>
          </div>

          <img
            src={closureChibiUrl}
            alt="可露希尔 Q版立绘"
            className="wb-hero-mascot"
            decoding="async"
          />
        </div>
      </section>

      {/* 2. Unified Public Board / Private Ticket Composer */}
      <section className={`wb-composer d-panel${isPrivate ? ' is-private' : ''}`} onPaste={handlePaste}>
        <form className="wb-composer-form" onSubmit={e => void handleSubmitComposer(e)}>
          <div className="wb-composer-head">
            <div className="wb-cat-pills" role="group" aria-label="留言类型">
              {COMPOSER_CATEGORIES.map(cat => {
                const active = composerCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`wb-cat-pill${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    onClick={() => {
                      setComposerCategory(cat.id);
                      setComposerError('');
                    }}
                  >
                    <span>{cat.emoji}</span>
                    <span>{cat.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className={`wb-priv-toggle${isPrivate ? ' is-private' : ''}`}
              aria-pressed={isPrivate}
              title="切换公开展示或仅站长可见的私密工单"
              onClick={() => {
                setIsPrivate(v => !v);
                setComposerError('');
              }}
            >
              {isPrivate ? <Lock size={13} aria-hidden="true" /> : <Globe size={13} aria-hidden="true" />}
              <span>{isPrivate ? '仅站长可见（直达私密工单）' : '公开展示'}</span>
            </button>
          </div>

          <input
            type="text"
            className="wb-input wb-title-input"
            maxLength={80}
            value={title}
            onChange={e => {
              setTitle(e.target.value);
              if (composerError) setComposerError('');
            }}
            placeholder={
              isPrivate
                ? '私密工单：简述问题或建议'
                : composerCategory === 'chat'
                  ? '标题：聊点卫戍心得或对局趣事'
                  : composerCategory === 'suggest'
                    ? '标题：希望新增或优化的功能'
                    : '标题：简述遇到的 Bug 或异常'
            }
          />

          {!showTextarea ? (
            <div className="wb-chat-expand-row">
              <button
                type="button"
                className="d-text-button wb-expand-desc-btn"
                onClick={() => setChatDetailOpen(true)}
              >
                展开补充说明（选填）
              </button>
            </div>
          ) : (
            <div className="wb-textarea-wrap">
              <textarea
                className="wb-textarea"
                rows={3}
                maxLength={isPrivate ? 3000 : 2000}
                value={content}
                onChange={e => {
                  setContent(e.target.value);
                  if (composerError) setComposerError('');
                }}
                placeholder={
                  isPrivate
                    ? '详细说明（必填 5~3000 字，可包含复现步骤或回合信息；支持 Ctrl+V 直接粘贴截图）…'
                    : '补充说明（选填，最多 2000 字；支持 Ctrl+V 直接粘贴截图）…'
                }
              />
              {composerCategory === 'chat' && !isPrivate && content.length === 0 && (
                <button
                  type="button"
                  className="d-text-button wb-collapse-desc-btn"
                  onClick={() => setChatDetailOpen(false)}
                >
                  收起补充说明
                </button>
              )}
            </div>
          )}

          {/* Attachments bar */}
          <div className="wb-composer-media">
            {composerCategory === 'chat' && !isPrivate ? (
              <p className="wb-media-hint">
                💬 畅聊模式为纯文字；切换「优化建议 / Bug 反馈 / 仅站长可见」可粘贴或上传截图
              </p>
            ) : (
              <div className="wb-media-actions">
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                  onChange={e => {
                    if (e.target.files?.length) void handleUploadFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                {isPrivate && (
                  <input
                    ref={videoInputRef}
                    type="file"
                    accept="video/mp4,video/webm"
                    hidden
                    onChange={e => {
                      if (e.target.files?.length) void handleUploadFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                )}
                <button
                  type="button"
                  className="d-button d-small"
                  disabled={Boolean(uploading) || (Boolean(plazaSession?.token) && imageCount >= maxImagesAllowed)}
                  onClick={() => {
                    if (!plazaSession?.token) {
                      onRequireAuth(AUTH_HINT);
                      return;
                    }
                    imageInputRef.current?.click();
                  }}
                >
                  <ImagePlus size={13} aria-hidden="true" />
                  <span>上传截图 ({imageCount}/{maxImagesAllowed})</span>
                </button>
                {isPrivate && (
                  <button
                    type="button"
                    className="d-button d-small"
                    disabled={Boolean(uploading) || (Boolean(plazaSession?.token) && videoCount >= 1)}
                    onClick={() => {
                      if (!plazaSession?.token) {
                        onRequireAuth(AUTH_HINT);
                        return;
                      }
                      videoInputRef.current?.click();
                    }}
                  >
                    <Film size={13} aria-hidden="true" />
                    <span>上传录屏 ({videoCount}/1, ≤20MB)</span>
                  </button>
                )}
                <span className="wb-media-hint">
                  {isPrivate
                    ? '支持最多 4 张截图 + 1 个 MP4/WebM 视频，也可 Ctrl+V 粘贴截图'
                    : '支持最多 2 张截图（支持 Ctrl+V 粘贴）；如需传录屏请切右上角「仅站长可见」'}
                </span>
              </div>
            )}

            {uploading && (
              <div className="wb-upload-bar">
                <Upload size={13} aria-hidden="true" />
                <span>正在上传 {uploading.name} ({uploading.pct}%)</span>
                <div className="wb-progress-track">
                  <div className="wb-progress-fill" style={{ width: `${uploading.pct}%` }} />
                </div>
              </div>
            )}

            {hasIncompatiblePublicMedia && (
              <div className="wb-alert is-warn">
                {composerCategory === 'chat'
                  ? `当前为纯文字畅聊模式，已附带的 ${attachments.length} 个附件不会随畅聊发布；切回「优化建议 / Bug 反馈 / 仅站长可见」即可携带。`
                  : '公开留言仅支持最多 2 张截图，请移除视频或多余图片，或切换右上角「仅站长可见」。'}
              </div>
            )}

            {attachments.length > 0 && (
              <AttachmentGrid
                attachments={attachments}
                title={title || '待上传附件'}
                onOpenImage={onOpenImage}
                onRemove={key => setAttachments(prev => prev.filter(item => item.key !== key))}
              />
            )}
          </div>

          {composerError && (
            <div className="wb-alert is-error" role="alert">
              {composerError}
            </div>
          )}

          <div className="wb-composer-foot">
            <small className="wb-composer-note">
              {plazaSession
                ? `当前账号：${plazaSession.user.nickname}${isPrivate ? ' · 仅本人与站长可见' : ' · 将公开发布至留言黑板'}`
                : '支持游客浏览全部公开留言；发送、附议或提工单时将提示登录账号（草稿会自动保留）'}
            </small>
            <button
              type="submit"
              className="d-button d-primary"
              disabled={submitting || Boolean(uploading)}
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="p-spin" />
                  <span>{isPrivate ? '投递中…' : '发布中…'}</span>
                </>
              ) : (
                <>
                  <Send size={14} aria-hidden="true" />
                  <span>{isPrivate ? '投递私密工单' : '发布公开留言'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* 3. Filter, Search & Sort Toolbar */}
      <section className="wb-toolbar d-panel" aria-label="留言筛选与排序">
        <div className="wb-tabs" role="tablist" aria-label="留言与工单视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all'}
            className={`wb-tab-btn${activeTab === 'all' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('all')}
          >
            <span>全部 ({counts.all})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'suggest'}
            className={`wb-tab-btn${activeTab === 'suggest' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('suggest')}
          >
            <Lightbulb size={13} aria-hidden="true" />
            <span>建议投票 ({counts.suggest})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bug'}
            className={`wb-tab-btn${activeTab === 'bug' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('bug')}
          >
            <Bug size={13} aria-hidden="true" />
            <span>Bug 进度 ({counts.bug})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'chat'}
            className={`wb-tab-btn${activeTab === 'chat' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('chat')}
          >
            <MessageSquare size={13} aria-hidden="true" />
            <span>畅所欲言 ({counts.chat})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'private'}
            className={`wb-tab-btn is-private-tab${activeTab === 'private' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('private')}
          >
            {isAdmin ? <Inbox size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
            <span>
              {isAdmin
                ? `全部私密工单${openTicketCount ? ` (${openTicketCount})` : ''}`
                : '我的私密工单'}
            </span>
          </button>
        </div>

        {activeTab !== 'private' ? (
          <div className="wb-toolbar-tools">
            <label className="wb-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                placeholder="搜索标题、正文或发布者…"
              />
              {searchInput && (
                <button
                  type="button"
                  className="d-text-button"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearchInput('');
                    setDebouncedQuery('');
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </label>

            <div className="wb-sort-pills" role="group" aria-label="排序方式">
              <button
                type="button"
                aria-pressed={sortMode === 'votes'}
                onClick={() => setSortMode('votes')}
              >
                <Flame size={12} aria-hidden="true" />
                <span>最多附议</span>
              </button>
              <button
                type="button"
                aria-pressed={sortMode === 'latest'}
                onClick={() => setSortMode('latest')}
              >
                <Clock size={12} aria-hidden="true" />
                <span>最新发布</span>
              </button>
            </div>

            <button
              type="button"
              className="d-button d-small"
              disabled={postsLoading}
              onClick={() => setReloadNonce(n => n + 1)}
            >
              <RefreshCw size={12} className={postsLoading ? 'p-spin' : undefined} aria-hidden="true" />
              <span>刷新</span>
            </button>
          </div>
        ) : plazaSession?.token ? (
          <div className="wb-toolbar-tools">
            <div className="wb-status-pills" role="group" aria-label="工单状态筛选">
              <button
                type="button"
                className={`wb-status-pill-btn${ticketStatusFilter === '' ? ' is-active' : ''}`}
                aria-pressed={ticketStatusFilter === ''}
                onClick={() => setTicketStatusFilter('')}
              >
                全部
              </button>
              {TICKET_STATUS_OPTIONS.map(st => (
                <button
                  key={st.value}
                  type="button"
                  className={`wb-status-pill-btn${ticketStatusFilter === st.value ? ' is-active' : ''}`}
                  aria-pressed={ticketStatusFilter === st.value}
                  onClick={() => setTicketStatusFilter(st.value)}
                >
                  {st.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="d-button d-small"
              disabled={ticketsLoading}
              onClick={() => void loadTickets(false)}
            >
              <RefreshCw size={12} className={ticketsLoading ? 'p-spin' : undefined} aria-hidden="true" />
              <span>刷新</span>
            </button>
          </div>
        ) : null}
      </section>

      {/* 4. Public Board Feed OR Private Tickets Feed */}
      {activeTab !== 'private' ? (
        <section className="wb-feed" aria-label="公开留言列表">
          {postsError && (
            <div className="d-panel wb-empty is-error" role="alert">
              <strong>暂时无法拉取公开留言</strong>
              <p>{postsError}</p>
              <button
                type="button"
                className="d-button d-small d-primary"
                onClick={() => setReloadNonce(n => n + 1)}
              >
                <RefreshCw size={12} /> 重试加载
              </button>
            </div>
          )}

          {!postsError && postsLoading && posts.length === 0 && (
            <div className="d-panel wb-empty">
              <Loader2 size={18} className="p-spin" />
              <p>正在加载留言黑板…</p>
            </div>
          )}

          {!postsError && !postsLoading && posts.length === 0 && (
            <div className="d-panel wb-empty">
              <Zap size={22} aria-hidden="true" />
              <strong>
                {debouncedQuery
                  ? `没有找到包含「${debouncedQuery}」的留言`
                  : '还没有博士留下足迹，来抢沙发发第一条留言吧！'}
              </strong>
              <p>
                {debouncedQuery
                  ? '试试换个关键词，或清空搜索查看全部讨论。'
                  : '无论是配阵思路、功能许愿还是 Bug 反馈，都欢迎直接在上方留言黑板畅聊。'}
              </p>
              {debouncedQuery && (
                <button
                  type="button"
                  className="d-button d-small"
                  onClick={() => {
                    setSearchInput('');
                    setDebouncedQuery('');
                  }}
                >
                  清空搜索词
                </button>
              )}
            </div>
          )}

          {posts.map(post => (
            <BoardPostCard
              key={post.id}
              post={post}
              plazaSession={plazaSession}
              isAdmin={isAdmin}
              voting={Boolean(votingIds[post.id])}
              expanded={Boolean(expandedPostIds[post.id])}
              comments={commentsByPostId[post.id]}
              commentsLoading={Boolean(commentsLoadingIds[post.id])}
              commentsHasMore={Boolean(commentsHasMoreByPostId[post.id])}
              commentsLoadingMore={Boolean(commentsLoadingMoreIds[post.id])}
              commentsError={commentsErrorIds[post.id] || ''}
              commentDraft={commentDrafts[post.id] || ''}
              commentSubmitting={Boolean(commentSubmittingIds[post.id])}
              confirmDeletePost={confirmDeletePostId === post.id}
              confirmDeleteCommentId={confirmDeleteCommentId}
              adminSaving={Boolean(adminSavingPostIds[post.id])}
              adminReplyDraft={adminReplyDrafts[post.id] ?? post.adminReply ?? ''}
              onVote={p => void handleVotePost(p)}
              onToggleComments={handleToggleComments}
              onDeletePost={p => void handleDeletePost(p)}
              onOpenImage={onOpenImage}
              onCommentDraftChange={(postId, value) => setCommentDrafts(prev => ({ ...prev, [postId]: value }))}
              onSubmitComment={p => void handleSubmitComment(p)}
              onDeleteComment={(postId, commentId) => void handleDeleteComment(postId, commentId)}
              onRetryComments={postId => void loadCommentsForPost(postId)}
              onLoadOlderComments={postId => void loadOlderCommentsForPost(postId)}
              onAdminPatch={(p, patch) => void handleAdminPatchPost(p, patch)}
              onAdminReplyDraftChange={(postId, value) => setAdminReplyDrafts(prev => ({ ...prev, [postId]: value }))}
            />
          ))}

          {!postsError && posts.length < total && (
            <div className="wb-load-more">
              <button
                type="button"
                className="d-button"
                disabled={postsLoadingMore}
                onClick={() => void handleLoadMorePosts()}
              >
                {postsLoadingMore ? (
                  <>
                    <Loader2 size={14} className="p-spin" />
                    <span>正在加载更多…</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} />
                    <span>加载更多留言 ({posts.length}/{total})</span>
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      ) : (
        <section className="wb-private-feed" aria-label="私密工单列表">
          {!plazaSession?.token ? (
            <div className="d-panel wb-auth-gate">
              <Lock size={28} aria-hidden="true" />
              <strong>登录后即可查看并追踪你的私密工单</strong>
              <p>
                开启编辑器右上角「仅站长可见」投递的 Bug 录屏与私密反馈会安全保存在你的个人工单箱中，站长处理后可随时回来查看回复。
              </p>
              <button
                type="button"
                className="d-button d-primary"
                onClick={() => onRequireAuth('登录社区账号后即可查看与提交私密工单')}
              >
                立即登录 / 注册
              </button>
            </div>
          ) : ticketsError ? (
            <div className="d-panel wb-empty is-error" role="alert">
              <strong>加载私密工单失败</strong>
              <p>{ticketsError}</p>
              <button type="button" className="d-button d-small d-primary" onClick={() => void loadTickets(false)}>
                <RefreshCw size={12} /> 重试
              </button>
            </div>
          ) : ticketsLoading && tickets.length === 0 ? (
            <div className="d-panel wb-empty">
              <Loader2 size={18} className="p-spin" />
              <p>正在加载私密工单…</p>
            </div>
          ) : tickets.length === 0 ? (
            <div className="d-panel wb-empty">
              <CheckCircle2 size={22} aria-hidden="true" />
              <strong>{isAdmin ? '当前筛选下暂无玩家私密工单' : '你还没有提交过私密工单'}</strong>
              <p>
                {isAdmin
                  ? '暂无符合当前状态的待处理私密工单。'
                  : '如遇复现录屏或不便公开的问题，可在上方切换「仅站长可见」直接私密投递给站长。'}
              </p>
            </div>
          ) : (
            tickets.map(tk => {
              const stMeta = TICKET_STATUS_OPTIONS.find(s => s.value === tk.status) ?? TICKET_STATUS_OPTIONS[0];
              const canDelete = isAdmin || (tk.authorId === plazaSession.user.id && tk.status === 'open');
              const isConfirm = confirmDeleteTicketId === tk.id;
              const draft = ticketAdminDrafts[tk.id] ?? { status: tk.status, reply: tk.adminReply || '' };

              return (
                <article key={tk.id} className="wb-ticket-card">
                  <div className="wb-card-top">
                    <div className="wb-card-badges">
                      <span className={`wb-badge is-tk-${stMeta.tone}`}>{stMeta.label}</span>
                      <span className="wb-badge is-cat-ticket">{TICKET_CATEGORY_LABELS[tk.category]}</span>
                      {isAdmin && (
                        <span className="wb-card-meta">
                          <strong>@{tk.authorNickname}</strong>
                          {tk.authorEmail && <span>({tk.authorEmail})</span>}
                        </span>
                      )}
                      <span className="wb-card-meta">
                        <span>{formatBoardTime(tk.createdAt)}</span>
                        {isAdmin && tk.clientMeta?.product && (
                          <span>· {tk.clientMeta.product} · {tk.clientMeta.theme || 'endfield'}</span>
                        )}
                      </span>
                    </div>

                    {canDelete && (
                      <button
                        type="button"
                        className={`wb-del-btn${isConfirm ? ' is-confirm' : ''}`}
                        disabled={savingTicketId === tk.id}
                        title={isConfirm ? '再次点击确认' : isAdmin ? '删除工单' : '撤回待处理工单'}
                        onClick={() => void handleDeleteTicket(tk)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>{isConfirm ? (isAdmin ? '确认删除' : '确认撤回') : (isAdmin ? '删除' : '撤回')}</span>
                      </button>
                    )}
                  </div>

                  <h3 className="wb-card-title">{tk.title}</h3>
                  <p className="wb-card-content">{tk.description}</p>

                  {tk.attachments.length > 0 && (
                    <AttachmentGrid
                      attachments={tk.attachments}
                      title={tk.title}
                      readonly
                      onOpenImage={onOpenImage}
                    />
                  )}

                  {tk.adminReply && (
                    <div className="wb-dev-reply">
                      <div className="wb-dev-reply-head">
                        <strong>⚡ 开发者回复{tk.repliedBy ? `（${tk.repliedBy}）` : ''}</strong>
                        {tk.repliedAt && <small>{formatBoardTime(tk.repliedAt)}</small>}
                      </div>
                      <p>{tk.adminReply}</p>
                    </div>
                  )}

                  {isAdmin && (
                    <div className="wb-admin-bar" aria-label="站长工单处理">
                      <div className="wb-admin-controls">
                        <div className="wb-status-pills" role="group" aria-label="工单处理状态">
                          {TICKET_STATUS_OPTIONS.map(opt => (
                            <button
                              key={opt.value}
                              type="button"
                              className={`wb-status-pill-btn${draft.status === opt.value ? ' is-active' : ''}`}
                              aria-pressed={draft.status === opt.value}
                              disabled={savingTicketId === tk.id}
                              onClick={() => setTicketAdminDrafts(prev => ({
                                ...prev,
                                [tk.id]: { ...draft, status: opt.value },
                              }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="wb-admin-reply-row">
                        <input
                          type="text"
                          className="wb-input wb-admin-input"
                          maxLength={2000}
                          value={draft.reply}
                          placeholder="填写回复给玩家的开发者说明（可选）…"
                          onChange={e => setTicketAdminDrafts(prev => ({
                            ...prev,
                            [tk.id]: { ...draft, reply: e.target.value },
                          }))}
                        />
                        <button
                          type="button"
                          className="d-button d-small d-primary"
                          disabled={savingTicketId === tk.id}
                          onClick={() => void handleAdminSaveTicket(tk.id)}
                        >
                          {savingTicketId === tk.id ? '保存中…' : '保存处理'}
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </section>
      )}
    </div>
  );
});
