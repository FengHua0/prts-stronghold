// 青逝痕 Tenkinoko 制作
import { ChevronRight, Compass, Download, Megaphone, Sparkles, Wrench, X } from 'lucide-react';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { GITHUB_ANDROID_RELEASE_URL } from './downloadChannels';
import closureChibiUrl from './assets/closure-chibi.webp';

export const PLAZA_ANNOUNCEMENT_ID = 'v3250-formal-release-v1';
export const PLAZA_ANNOUNCEMENT_STORAGE_KEY = 'prts-plaza-notice-dismissed';

export function readAnnouncementDismissed(): boolean {
  try {
    return typeof localStorage !== 'undefined'
      && localStorage.getItem(PLAZA_ANNOUNCEMENT_STORAGE_KEY) === PLAZA_ANNOUNCEMENT_ID;
  } catch {
    return false;
  }
}

export function writeAnnouncementDismissed(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PLAZA_ANNOUNCEMENT_STORAGE_KEY, PLAZA_ANNOUNCEMENT_ID);
    }
  } catch {
    // ignore storage errors
  }
}

export function PlazaAnnouncementBar({
  isDesktopViewport,
  onOpenDetail,
  onOpenWorkshop,
  onDismiss,
}: {
  isDesktopViewport: boolean;
  onOpenDetail(): void;
  onOpenWorkshop(): void;
  onDismiss(): void;
}) {
  return (
    <section className="wp-notice-bar" role="region" aria-label="站点公告">
      <div className="wp-notice-bar-inner">
        <button
          type="button"
          className="wp-notice-lead"
          onClick={onOpenDetail}
          aria-label="查看完整版本公告"
        >
          <span className="wp-notice-dot" aria-hidden="true" />
          <span className="wp-notice-badge">
            <Megaphone size={12} aria-hidden="true" />
            <span>版本通告</span>
          </span>
          <span className="wp-notice-text">
            Windows v3.25.1 修复 Mirror酱 下载｜Android v3.25.0 换签，升级前请先导出重要战报
          </span>
        </button>

        <div className="wp-notice-actions">
          <button
            type="button"
            className="wp-notice-btn is-detail"
            onClick={onOpenDetail}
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
            title="收起公告（可在页脚重新查看）"
            onClick={onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}

export function PlazaAnnouncementDialog({
  open,
  isDesktopViewport,
  onClose,
  onOpenWorkshop,
  onOpenPlaza,
  onOpenDownload,
}: {
  open: boolean;
  isDesktopViewport: boolean;
  onClose(): void;
  onOpenWorkshop(): void;
  onOpenPlaza(): void;
  onOpenDownload(): void;
}) {
  if (!open) return null;

  return (
    <DesktopDialog
      title="工程部公告 // 客户端更新"
      onClose={onClose}
      dialogClassName="wp-flex-dialog wp-notice-dialog-shell"
      contentClassName="wp-notice-dialog-content"
    >
      <div className="wp-notice-dialog">
        <div className="wp-notice-dialog-scroll">
          <div className="wp-notice-hero">
            <div className="wp-notice-hero-text">
              <div className="wp-notice-hero-eyebrow">
                <Sparkles size={13} aria-hidden="true" />
                <span>RHODES ISLAND · PRTS Stronghold</span>
              </div>
              <h3>Windows v3.25.1 / Android v3.25.0</h3>
              <p className="wp-notice-hero-sub">本次仅修复 Windows 完整版和 Lite 的 Mirror酱 下载问题</p>
            </div>
            <img
              src={closureChibiUrl}
              alt="全能的可露希尔 Q版立绘"
              className="wp-notice-mascot"
              decoding="async"
            />
          </div>

          <div className="wp-notice-tip" role="note">
            <strong>安卓换签提醒：</strong>v3.25.0 更换了正式签名证书。使用 v3.2.5 及更早版本的用户，请<strong>先导出重要战报或截图留存，确认已保存到应用外，再卸载旧版并安装 <a href={GITHUB_ANDROID_RELEASE_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>v3.25.0</a></strong>。长图和文档无法恢复应用内全部记录。后续同签名版本可直接覆盖安装。
            <br />
            <strong>Windows：</strong>退出程序后，在原目录覆盖或替换旧 EXE，保留 PRTS-Data 文件夹即可沿用战报与收藏。
          </div>

          <div className="wp-notice-letter">
            <p>
              <strong>Windows v3.25.1 修复 Mirror酱 302 跳转异常。</strong>升级后在程序内填入 CDK，即可一键高速更新，避免重复消耗下载次数。Android 不受影响，已安装 v3.25.0 的用户无需更新。
            </p>
            <p>
              <strong>折叠顶栏也能查盟约。</strong>完整版显示策略家头像与金框刚需盟约。电脑悬停、安卓点按即可查看简卡，安卓仍可从「阵容 ▾」直接打开抽屉。
            </p>
            <p>
              <strong>左框、商店框分开调。</strong>四端支持分组校准。电脑改用单窗口取帧，减少遮挡闪框，修复 5 槽商店漏框和部分加速器漏采。安卓智能避让，收成悬浮球后可分别保留两组框。
            </p>
            <p>
              <strong>Windows 完整版新增双计算器。</strong>离线推演盟约叠层与阿戈尔吞噬链，生成分享码。战术电台支持四种播放模式和 ZIP 歌单导入导出。
            </p>
            <p>
              <strong>应用内更新整包。</strong>有 Mirror酱 CDK 可一键下载并校验，电脑可选清理旧便携 EXE；没有 CDK 可直达夸克、GitHub 或 QQ 群。桌面启动更快，安卓无线副屏和历史战报补齐当局牌库。
            </p>
            <p>
              安装、权限与描框校准详见 <a href="https://doc.prts325.top" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>独立使用手册</a>，含 20 篇指南、34 条高频问答和 16 张引导图。
            </p>
          </div>
        </div>

        <div className="wp-notice-dialog-actions">
          <button type="button" className="d-button d-primary" onClick={onOpenDownload}>
            <Download size={14} aria-hidden="true" />
            <span>下载客户端</span>
          </button>
          {isDesktopViewport && (
            <button type="button" className="d-button" onClick={onOpenWorkshop}>
              <Wrench size={14} aria-hidden="true" />
              <span>前往「在线配阵」投稿</span>
            </button>
          )}
          <button type="button" className="d-button" onClick={onOpenPlaza}>
            <Compass size={14} aria-hidden="true" />
            <span>去阵容广场逛逛</span>
          </button>
          <button type="button" className="d-text-button" onClick={onClose}>
            收到，关闭公告
          </button>
        </div>
      </div>
    </DesktopDialog>
  );
}
