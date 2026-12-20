// 青逝痕 Tenkinoko 制作
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bug,
  CheckCircle2,
  ClipboardList,
  Database,
  Film,
  ImagePlus,
  Inbox,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { formatFeedbackVersion, readFeedbackVersion } from '../shared/feedbackVersion';
import {
  createFeedbackTicket,
  deleteFeedbackTicket,
  fetchFeedbackTickets,
  PlazaApiError,
  updateFeedbackTicket,
  uploadTicketMediaFile,
  type FeedbackTicket,
  type PlazaSession,
  type TicketAttachment,
  type TicketCategory,
  type TicketStatus,
} from '../shared/plazaApi';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import { advanceMediaElementFallback, resolvePreferredMediaUrl } from '../shared/prtsEndpoints';
import './feedbackTicket.css';

interface FeedbackTicketModalProps {
  open: boolean;
  session: PlazaSession | null;
  activeTheme: string;
  onClose: () => void;
  onRequireAuth: (hint?: string) => void;
  onOpenImage?: (src: string, title: string) => void;
  onAdminOpenCountChange?: (count: number) => void;
}

type TicketModalTab = 'submit' | 'mine' | 'inbox';

const CATEGORY_OPTIONS: Array<{ id: TicketCategory; label: string; desc: string; Icon: typeof Bug }> = [
  { id: 'bug', label: 'Bug 缺陷', desc: '功能异常 / 报错 / 界面错位', Icon: Bug },
  { id: 'suggestion', label: '修改建议', desc: '交互优化 / 新功能想法', Icon: Lightbulb },
  { id: 'data', label: '攻略/数据纠错', desc: '干员 / 盟约 / 战报口径', Icon: Database },
  { id: 'other', label: '其他反馈', desc: '体验问题或其他说明', Icon: MessageSquarePlus },
];

const STATUS_META: Record<TicketStatus, { label: string; tone: string }> = {
  open: { label: '待处理', tone: 'open' },
  in_progress: { label: '处理中', tone: 'progress' },
  resolved: { label: '已解决', tone: 'resolved' },
  closed: { label: '已关闭', tone: 'closed' },
};

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function fmtShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return iso.slice(0, 16);
  }
}

export function FeedbackTicketModal({
  open,
  session,
  activeTheme,
  onClose,
  onRequireAuth,
  onOpenImage,
  onAdminOpenCountChange,
}: FeedbackTicketModalProps) {
  const isAdmin = Boolean(session?.user?.isAdmin);
  const [tab, setTab] = useState<TicketModalTab>('submit');
  const [category, setCategory] = useState<TicketCategory>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attachments, setAttachments] = useState<TicketAttachment[]>([]);
  const [uploading, setUploading] = useState<{ name: string; pct: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [tickets, setTickets] = useState<FeedbackTicket[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [statusFilter, setStatusFilter] = useState<TicketStatus | ''>('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, { status: TicketStatus; reply: string }>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

  const loadTickets = useCallback(async (targetTab: 'mine' | 'inbox', filterStatus: TicketStatus | '') => {
    if (!session?.token) return;
    setListLoading(true);
    setListError('');
    try {
      const res = await fetchFeedbackTickets(session.token, {
        scope: targetTab === 'inbox' && isAdmin ? 'all' : 'mine',
        status: filterStatus,
      });
      const safeTickets = Array.isArray(res?.tickets) ? res.tickets : [];
      setTickets(safeTickets);
      if (res?.isAdmin) onAdminOpenCountChange?.(typeof res.openCount === 'number' ? res.openCount : 0);
      setReplyDrafts(prev => {
        const next = { ...prev };
        for (const tk of safeTickets) {
          if (!next[tk.id]) {
            next[tk.id] = { status: tk.status, reply: tk.adminReply || '' };
          }
        }
        return next;
      });
    } catch (err) {
      setListError(err instanceof Error ? err.message : '加载工单列表失败');
    } finally {
      setListLoading(false);
    }
  }, [isAdmin, onAdminOpenCountChange, session?.token]);

  useEscapeLayer(open, ESCAPE_PRIORITY.MODAL, onClose);

  useEffect(() => {
    if (!open || !session?.token) return;
    if (tab === 'mine' || tab === 'inbox') {
      void loadTickets(tab, statusFilter);
    }
  }, [loadTickets, open, session?.token, statusFilter, tab]);

  if (!open) return null;

  const imageCount = attachments.filter(a => a.kind === 'image').length;
  const videoCount = attachments.filter(a => a.kind === 'video').length;

  const handleUploadFiles = async (files: FileList | File[]) => {
    if (!session?.token) {
      onRequireAuth('请先登录社区账号后再上传工单附件');
      return;
    }
    setError('');
    const list = Array.from(files);
    let curImgs = attachments.filter(a => a.kind === 'image').length;
    let curVids = attachments.filter(a => a.kind === 'video').length;

    for (const file of list) {
      const isVid = file.type === 'video/mp4' || file.type === 'video/webm' || /\.(mp4|webm)$/i.test(file.name);
      if (isVid) {
        if (curVids >= 1) {
          setError('每条工单最多附带 1 个视频（MP4 / WebM，≤ 20 MB）');
          continue;
        }
      } else {
        if (curImgs >= 4) {
          setError('每条工单最多附带 4 张截图');
          continue;
        }
      }
      setUploading({ name: file.name || '剪贴板截图.png', pct: 5 });
      try {
        const uploaded = await uploadTicketMediaFile(session.token, file, (pct) => {
          setUploading({ name: file.name || '剪贴板截图.png', pct });
        });
        setAttachments(prev => (prev.some(item => item.key === uploaded.key) ? prev : [...prev, uploaded]));
        if (uploaded.kind === 'video') curVids += 1;
        else curImgs += 1;
      } catch (err) {
        setError(err instanceof PlazaApiError ? err.message : (err instanceof Error ? err.message : '附件上传失败'));
      } finally {
        setUploading(null);
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && (item.type.startsWith('image/') || item.type.startsWith('video/'))) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      void handleUploadFiles(files);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session?.token) {
      onRequireAuth('请先登录社区账号后再提交工单');
      return;
    }
    setError('');
    setSuccessMsg('');
    if (title.trim().length < 2) {
      setError('请填写 2~80 字的工单标题');
      return;
    }
    if (description.trim().length < 5) {
      setError('请详细描述问题或建议（至少 5 个字）');
      return;
    }
    setSubmitting(true);
    try {
      const clientMeta: Record<string, string> = {
        product: PRODUCT_BRAND.shortName,
        mode: PRODUCT_BRAND.mode,
        theme: activeTheme,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        platform: navigator.platform || 'unknown',
        ...await readFeedbackVersion(window),
      };
      const res = await createFeedbackTicket(session.token, {
        category,
        title: title.trim(),
        description: description.trim(),
        attachments: attachments.map(a => ({ key: a.key, name: a.name })),
        clientMeta,
      });
      if (!res?.ticket?.id) {
        throw new Error('工单提交响应异常，请稍后重试');
      }
      setTitle('');
      setDescription('');
      setAttachments([]);
      setSuccessMsg(`工单 ${res.ticket.id} 已成功提交，感谢反馈！`);
      setTab('mine');
      void loadTickets('mine', '');
    } catch (err) {
      setError(err instanceof PlazaApiError ? err.message : (err instanceof Error ? err.message : '提交工单失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminSave = async (ticketId: string) => {
    if (!session?.token || !isAdmin) return;
    const draft = replyDrafts[ticketId];
    if (!draft) return;
    setSavingId(ticketId);
    setListError('');
    try {
      const res = await updateFeedbackTicket(session.token, ticketId, {
        status: draft.status,
        adminReply: draft.reply,
      });
      setTickets(prev => prev.map(t => (t.id === ticketId ? res.ticket : t)));
      if (tab === 'inbox') void loadTickets('inbox', statusFilter);
    } catch (err) {
      setListError(err instanceof Error ? err.message : '更新工单失败');
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (ticketId: string) => {
    if (!session?.token) return;
    if (confirmDeleteId !== ticketId) {
      setConfirmDeleteId(ticketId);
      return;
    }
    setSavingId(ticketId);
    setConfirmDeleteId(null);
    try {
      await deleteFeedbackTicket(session.token, ticketId);
      setTickets(prev => prev.filter(t => t.id !== ticketId));
    } catch (err) {
      setListError(err instanceof Error ? err.message : '删除工单失败');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="ft-modal-backdrop" role="dialog" aria-modal="true" aria-label="工单与反馈中心" onClick={onClose}>
      <div className="ft-modal-card" onClick={(e) => e.stopPropagation()} onPaste={handlePaste}>
        <header className="ft-modal-head">
          <div className="ft-modal-title">
            <ClipboardList size={17} />
            <strong>工单与意见反馈</strong>
            <span className="ft-modal-sub">支持提交 Bug 缺陷、优化建议，可附带截图与短视频</span>
          </div>
          <button type="button" className="ft-close-btn" onClick={onClose} aria-label="关闭工单弹窗">
            <X size={16} />
          </button>
        </header>

        <nav className="ft-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'submit'}
            className={tab === 'submit' ? 'is-active' : undefined}
            onClick={() => { setTab('submit'); setSuccessMsg(''); }}
          >
            <Send size={13} /> 提交工单
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mine'}
            className={tab === 'mine' ? 'is-active' : undefined}
            onClick={() => setTab('mine')}
          >
            <ClipboardList size={13} /> 我的工单
          </button>
          {isAdmin && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'inbox'}
              className={tab === 'inbox' ? 'is-active' : undefined}
              onClick={() => setTab('inbox')}
            >
              <Inbox size={13} /> 超管收件箱
            </button>
          )}
        </nav>

        <div className="ft-body">
          {!session ? (
            <div className="ft-auth-gate">
              <ClipboardList size={30} />
              <strong>请先登录社区账号后提交或查看工单</strong>
              <p>登录后可直接向作者提交 Bug 反馈与功能建议，支持附带截图与 MP4/WebM 视频，并随时追踪处理回复。</p>
              <button
                type="button"
                className="d-button d-primary"
                onClick={() => onRequireAuth('登录 PRTS 社区账号后即可提交工单并附带截图或视频')}
              >
                立即登录 / 注册
              </button>
            </div>
          ) : tab === 'submit' ? (
            <form className="ft-form" onSubmit={handleSubmit}>
              <div className="ft-field">
                <label>反馈类型</label>
                <div className="ft-cat-grid">
                  {CATEGORY_OPTIONS.map(({ id, label, desc, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={`ft-cat-btn${category === id ? ' is-active' : ''}`}
                      onClick={() => setCategory(id)}
                    >
                      <Icon size={15} />
                      <span>
                        <b>{label}</b>
                        <small>{desc}</small>
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="ft-field">
                <label htmlFor="ft-title-input">工单标题</label>
                <input
                  id="ft-title-input"
                  type="text"
                  maxLength={80}
                  placeholder="简要概括遇到的问题或优化建议（2~80 字）"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
              </div>

              <div className="ft-field">
                <label htmlFor="ft-desc-input">详细说明（可直接 Ctrl+V 粘贴截图）</label>
                <textarea
                  id="ft-desc-input"
                  rows={5}
                  maxLength={3000}
                  placeholder="建议包含：复现步骤、期望效果或对局回合信息，方便快速定位与修改…"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  required
                />
              </div>

              <div className="ft-field">
                <div className="ft-att-head">
                  <label>附件上传（截图 {imageCount}/4 · 视频 {videoCount}/1）</label>
                  <div className="ft-att-btns">
                    <input
                      ref={imageInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      hidden
                      onChange={(e) => {
                        if (e.target.files?.length) void handleUploadFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={videoInputRef}
                      type="file"
                      accept="video/mp4,video/webm"
                      hidden
                      onChange={(e) => {
                        if (e.target.files?.length) void handleUploadFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      className="d-button d-small"
                      disabled={Boolean(uploading) || imageCount >= 4}
                      onClick={() => imageInputRef.current?.click()}
                    >
                      <ImagePlus size={13} /> 添加截图
                    </button>
                    <button
                      type="button"
                      className="d-button d-small"
                      disabled={Boolean(uploading) || videoCount >= 1}
                      onClick={() => videoInputRef.current?.click()}
                    >
                      <Film size={13} /> 添加视频 (≤20MB)
                    </button>
                  </div>
                </div>

                {uploading && (
                  <div className="ft-upload-bar">
                    <Upload size={13} />
                    <span>正在上传 {uploading.name} ({uploading.pct}%)</span>
                    <div className="ft-progress-track">
                      <div className="ft-progress-fill" style={{ width: `${uploading.pct}%` }} />
                    </div>
                  </div>
                )}

                {attachments.length > 0 ? (
                  <div className="ft-att-grid">
                    {attachments.map(att => (
                      <div key={att.key} className={`ft-att-card is-${att.kind}`}>
                        {att.kind === 'image' ? (
                          <img
                            src={resolvePreferredMediaUrl(att.url)}
                            alt={att.name}
                            onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
                            onClick={() => onOpenImage?.(resolvePreferredMediaUrl(att.url), att.name)}
                          />
                        ) : (
                          <video
                            src={resolvePreferredMediaUrl(att.url)}
                            controls
                            preload="metadata"
                            onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
                          />
                        )}
                        <div className="ft-att-foot">
                          <span title={att.name}>{att.name} · {fmtBytes(att.size)}</span>
                          <button
                            type="button"
                            aria-label="移除附件"
                            onClick={() => setAttachments(prev => prev.filter(x => x.key !== att.key))}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ft-att-empty">
                    支持 PNG / JPG / WebP 截图（自动压缩）及 MP4 / WebM 短视频（≤ 20 MB），也可在输入框直接 Ctrl+V 粘贴截图
                  </div>
                )}
              </div>

              {error && <div className="ft-alert is-error">{error}</div>}
              {successMsg && <div className="ft-alert is-ok"><CheckCircle2 size={14} /> {successMsg}</div>}

              <footer className="ft-form-foot">
                <small>
                  {session.user.nickname} · 提交时附带平台、版本、主题及窗口尺寸
                </small>
                <button
                  type="submit"
                  className="d-button d-primary"
                  disabled={submitting || Boolean(uploading)}
                >
                  {submitting ? <><Loader2 size={14} className="ft-spin" /> 提交中…</> : <><Send size={14} /> 提交工单</>}
                </button>
              </footer>
            </form>
          ) : (
            <div className="ft-list-wrap">
              <div className="ft-list-bar">
                <div className="ft-status-filters">
                  {(['', 'open', 'in_progress', 'resolved', 'closed'] as const).map(st => (
                    <button
                      key={st || 'all'}
                      type="button"
                      className={statusFilter === st ? 'is-active' : undefined}
                      onClick={() => setStatusFilter(st)}
                    >
                      {st ? STATUS_META[st].label : '全部'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="d-button d-small"
                  onClick={() => void loadTickets(tab, statusFilter)}
                  disabled={listLoading}
                >
                  刷新
                </button>
              </div>

              {listError && <div className="ft-alert is-error">{listError}</div>}

              {listLoading ? (
                <div className="ft-empty-state"><Loader2 size={18} className="ft-spin" /> 正在加载工单…</div>
              ) : tickets.length === 0 ? (
                <div className="ft-empty-state">
                  {tab === 'inbox' ? '当前筛选下暂无玩家工单' : '你还没有提交过工单，点击上方「提交工单」反馈问题或建议'}
                </div>
              ) : (
                <div className="ft-ticket-list">
                  {tickets.map(tk => {
                    const stMeta = STATUS_META[tk.status] ?? STATUS_META.open;
                    const catMeta = CATEGORY_OPTIONS.find(c => c.id === tk.category) ?? CATEGORY_OPTIONS[3];
                    const draft = replyDrafts[tk.id] ?? { status: tk.status, reply: tk.adminReply || '' };
                    const canDelete = isAdmin || (tk.authorId === session.user.id && tk.status === 'open');
                    return (
                      <article key={tk.id} className="ft-ticket-item">
                        <div className="ft-ticket-top">
                          <span className={`ft-status-pill is-${stMeta.tone}`}>{stMeta.label}</span>
                          <span className="ft-cat-pill">{catMeta.label}</span>
                          <strong className="ft-ticket-title">{tk.title}</strong>
                          <span className="ft-ticket-time">{fmtShortTime(tk.createdAt)}</span>
                          {canDelete && (
                            <button
                              type="button"
                              className={`ft-del-btn${confirmDeleteId === tk.id ? ' is-confirm' : ''}`}
                              disabled={savingId === tk.id}
                              onClick={() => void handleDelete(tk.id)}
                              title={confirmDeleteId === tk.id ? '再次点击确认删除' : '删除工单'}
                            >
                              <Trash2 size={12} />
                              {confirmDeleteId === tk.id ? '确认删除' : ''}
                            </button>
                          )}
                        </div>

                        {tab === 'inbox' && (
                          <div className="ft-ticket-author">
                            <span>@{tk.authorNickname}</span>
                            {tk.authorEmail && <span>{tk.authorEmail}</span>}
                            <span>ID: {tk.id}</span>
                            {tk.clientMeta?.product && <span>{[tk.clientMeta.product, tk.clientMeta.theme].filter(Boolean).join(' · ')}</span>}
                            {tk.clientMeta?.runtime && <span>{formatFeedbackVersion(tk.clientMeta)}</span>}
                          </div>
                        )}

                        <p className="ft-ticket-desc">{tk.description}</p>

                        {tk.attachments.length > 0 && (
                          <div className="ft-att-grid is-readonly">
                            {tk.attachments.map(att => (
                              <div key={att.key} className={`ft-att-card is-${att.kind}`}>
                                {att.kind === 'image' ? (
                                  <img
                                    src={resolvePreferredMediaUrl(att.url)}
                                    alt={att.name}
                                    onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
                                    onClick={() => onOpenImage?.(resolvePreferredMediaUrl(att.url), att.name)}
                                  />
                                ) : (
                                  <video
                                    src={resolvePreferredMediaUrl(att.url)}
                                    controls
                                    preload="metadata"
                                    onError={e => { advanceMediaElementFallback(e.currentTarget, att.url); }}
                                  />
                                )}
                                <div className="ft-att-foot">
                                  <span title={att.name}>{att.name} · {fmtBytes(att.size)}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {tk.adminReply && tab !== 'inbox' && (
                          <div className="ft-reply-box">
                            <strong>开发者回复{tk.repliedBy ? `（${tk.repliedBy}）` : ''}：</strong>
                            <p>{tk.adminReply}</p>
                          </div>
                        )}

                        {tab === 'inbox' && isAdmin && (
                          <div className="ft-admin-panel">
                            <div className="ft-admin-row">
                              <div className="ft-admin-status-pills" role="group" aria-label="工单处理状态">
                                {(['open', 'in_progress', 'resolved', 'closed'] as const).map(st => (
                                  <button
                                    key={st}
                                    type="button"
                                    aria-pressed={draft.status === st}
                                    className={draft.status === st ? 'is-active' : undefined}
                                    onClick={() => setReplyDrafts(prev => ({
                                      ...prev,
                                      [tk.id]: { ...draft, status: st },
                                    }))}
                                  >
                                    {STATUS_META[st].label}
                                  </button>
                                ))}
                              </div>
                              <input
                                type="text"
                                placeholder="填写给玩家的开发者回复（可选）…"
                                value={draft.reply}
                                onChange={(e) => setReplyDrafts(prev => ({
                                  ...prev,
                                  [tk.id]: { ...draft, reply: e.target.value },
                                }))}
                              />
                              <button
                                type="button"
                                className="d-button d-small d-primary"
                                disabled={savingId === tk.id}
                                onClick={() => void handleAdminSave(tk.id)}
                              >
                                {savingId === tk.id ? '保存中…' : '保存处理'}
                              </button>
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
