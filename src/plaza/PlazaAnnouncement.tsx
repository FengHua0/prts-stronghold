// 青逝痕 Tenkinoko 制作
import { ChevronRight, Megaphone, Wrench, X } from 'lucide-react';
import { announcementKinds, type Announcement } from '../shared/announcementApi';

export function PlazaAnnouncementBar({
  item,
  isDesktopViewport,
  onOpenDetail,
  onOpenWorkshop,
  onDismiss,
}: {
  item: Announcement;
  isDesktopViewport: boolean;
  onOpenDetail(id: string): void;
  onOpenWorkshop(): void;
  onDismiss(): void;
}) {
  return (
    <section className="wp-notice-bar" role="region" aria-label="站点公告">
      <div className="wp-notice-bar-inner">
        <button
          type="button"
          className="wp-notice-lead"
          onClick={() => onOpenDetail(item.id)}
          aria-label={`查看公告：${item.title}`}
        >
          {!item.readAt && <span className="wp-notice-dot" aria-hidden="true" />}
          <span className="wp-notice-badge">
            <Megaphone size={12} aria-hidden="true" />
            <span>{announcementKinds[item.kind]}公告</span>
          </span>
          <span className="wp-notice-text">
            {item.title}
          </span>
        </button>

        <div className="wp-notice-actions">
          <button
            type="button"
            className="wp-notice-btn is-detail"
            onClick={() => onOpenDetail(item.id)}
            aria-label="查看完整公告"
          >
            <span className="wp-notice-detail-full">查看完整公告</span>
            <span className="wp-notice-detail-short">详情</span>
            <ChevronRight size={12} className="wp-notice-detail-chev" aria-hidden="true" />
          </button>
          {isDesktopViewport && (
            <button type="button" className="wp-notice-btn is-primary" onClick={onOpenWorkshop}>
              <Wrench size={12} aria-hidden="true" />
              <span>去投稿阵容</span>
            </button>
          )}
          <button
            type="button"
            className="wp-notice-close"
            aria-label="收起站点公告"
            title="收起公告"
            onClick={onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
