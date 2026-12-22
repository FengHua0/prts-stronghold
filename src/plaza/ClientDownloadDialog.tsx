// 青逝痕 Tenkinoko 制作
import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudDownload,
  Copy,
  ExternalLink,
  GitBranch,
  Info,
  Monitor,
  Radio,
  ShieldCheck,
  Smartphone,
  Users,
  Zap,
} from 'lucide-react';
import { GITHUB_ANDROID_RELEASE_URL, GITHUB_RELEASE_URL, MIRROR_DOWNLOAD_URL, OFFICIAL_QQ_GROUP, QUARK_DOWNLOAD_URL } from './downloadChannels';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { copyTextWithFallback } from '../shared/clipboard';

export { GITHUB_RELEASE_URL, OFFICIAL_QQ_GROUP, QUARK_DOWNLOAD_URL };

export function DownloadChannelGrid({
  variant,
  onCopied,
}: {
  variant: 'home' | 'modal';
  onCopied?(msg: string): void;
}) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedQq, setCopiedQq] = useState(false);
  const urlTimerRef = useRef<number | null>(null);
  const qqTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (urlTimerRef.current !== null) window.clearTimeout(urlTimerRef.current);
    if (qqTimerRef.current !== null) window.clearTimeout(qqTimerRef.current);
  }, []);

  const mirrorUrl = MIRROR_DOWNLOAD_URL;

  const handleCopyUrl = async () => {
    const ok = await copyTextWithFallback(QUARK_DOWNLOAD_URL);
    if (ok) {
      setCopiedUrl(true);
      onCopied?.('已复制夸克网盘下载地址');
      if (urlTimerRef.current !== null) window.clearTimeout(urlTimerRef.current);
      urlTimerRef.current = window.setTimeout(() => {
        urlTimerRef.current = null;
        setCopiedUrl(false);
      }, 1600);
    } else {
      onCopied?.('复制失败，请手动选中夸克网盘链接复制');
    }
  };

  const handleCopyQq = async () => {
    const ok = await copyTextWithFallback(OFFICIAL_QQ_GROUP);
    if (ok) {
      setCopiedQq(true);
      onCopied?.(`已复制官方 QQ 群号：${OFFICIAL_QQ_GROUP}`);
      if (qqTimerRef.current !== null) window.clearTimeout(qqTimerRef.current);
      qqTimerRef.current = window.setTimeout(() => {
        qqTimerRef.current = null;
        setCopiedQq(false);
      }, 1600);
    } else {
      onCopied?.(`复制失败，请手动输入群号：${OFFICIAL_QQ_GROUP}`);
    }
  };

  return (
    <div className="wp-dl-grid-wrap">
      <p className="wp-dl-lead">Windows 请选择 Win64.exe，Android 请选择 Android.apk。两端均有完整版和 Lite 纯净版。</p>
      <div className={`wp-dl-channels is-${variant}${mirrorUrl ? ' has-mirror' : ''}`}>
        {mirrorUrl && (
          <article className="wp-dl-channel-card is-mirror">
            <div className="wp-dl-channel-top">
              <span className="wp-dl-badge is-mirror-badge">推荐 · 国内高速</span>
              <span className="wp-dl-channel-tag">MIRROR酱 · CDN</span>
            </div>
            <div className="wp-dl-channel-title wp-dl-channel-head">
              <Zap size={16} aria-hidden="true" />
              <strong>Mirror酱 高速下载</strong>
            </div>
            <p className="wp-dl-channel-desc">
              国内线路下载快，填进客户端「版本与热更新」设置后，以后的整包更新也走高速直连。需要 Mirror酱 CDK，同一个 CDK 也能用在 MAA 等其他接入软件上。
            </p>
            <div className="wp-dl-channel-actions">
              <a
                className="wp-dl-mirror-cta"
                href={mirrorUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>前往 Mirror酱 下载</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </article>
        )}

        <article className="wp-dl-channel-card is-quark">
          <div className="wp-dl-channel-top">
            <span className="wp-dl-badge">免费 · 免登录</span>
            <span className="wp-dl-channel-tag">QUARK · 网盘</span>
          </div>
          <div className="wp-dl-channel-title wp-dl-channel-head">
            <CloudDownload size={16} aria-hidden="true" />
            <strong>夸克网盘</strong>
          </div>
          <p className="wp-dl-channel-desc">
            国内免登录直下全平台安装包，内含 Windows 完整版、Lite 纯净版与 Android 端，装好即支持应用内免费热更新。
          </p>
          <div className="wp-dl-channel-actions">
            <a
              className="wp-dl-sec-btn is-quark-go"
              href={QUARK_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>前往夸克网盘</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
            <button
              type="button"
              className={`wp-dl-copy-btn${copiedUrl ? ' is-copied' : ''}`}
              onClick={() => void handleCopyUrl()}
            >
              {copiedUrl ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copiedUrl ? '已复制' : '复制链接'}</span>
            </button>
          </div>
        </article>

        <article className="wp-dl-channel-card is-qq">
          <div className="wp-dl-channel-top">
            <span className="wp-dl-badge">免费</span>
            <span className="wp-dl-channel-tag">QQ GROUP</span>
          </div>
          <div className="wp-dl-channel-title wp-dl-channel-head">
            <Users size={16} aria-hidden="true" />
            <strong>QQ 群文件</strong>
          </div>
          <p className="wp-dl-channel-desc">
            加群后在群文件下载最新版安装包与热更新说明，遇到配阵、抓包或安装问题也可以直接在群里交流。
          </p>
          <div className="wp-dl-channel-actions">
            <button
              type="button"
              className={`wp-dl-sec-btn is-qq-copy${copiedQq ? ' is-copied' : ''}`}
              onClick={() => void handleCopyQq()}
            >
              {copiedQq ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copiedQq ? `已复制 ${OFFICIAL_QQ_GROUP}` : OFFICIAL_QQ_GROUP}</span>
            </button>
          </div>
        </article>

        <article className="wp-dl-channel-card is-github">
          <div className="wp-dl-channel-top">
            <span className="wp-dl-badge">免费</span>
            <span className="wp-dl-channel-tag">GITHUB RELEASES</span>
          </div>
          <div className="wp-dl-channel-title wp-dl-channel-head">
            <GitBranch size={16} aria-hidden="true" />
            <strong>GitHub Releases</strong>
          </div>
          <p className="wp-dl-channel-desc">
            Windows v3.25.1 与 Android v3.25.0 分别下载。各发布页均附更新日志与 SHA-256 校验值，国内直连可能较慢。
          </p>
          <div className="wp-dl-channel-actions">
            <a
              className="wp-dl-sec-btn is-github-go"
              href={GITHUB_RELEASE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>Windows</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
            <a
              className="wp-dl-sec-btn is-github-go"
              href={GITHUB_ANDROID_RELEASE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>Android</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </div>
        </article>
      </div>
    </div>
  );
}

export function ClientDownloadDialog({
  open,
  onClose,
  onCopied,
}: {
  open: boolean;
  onClose(): void;
  onCopied?(msg: string): void;
}) {
  if (!open) return null;

  return (
    <DesktopDialog
      title="获取 PRTS Stronghold 客户端"
      onClose={onClose}
      dialogClassName="wp-flex-dialog wp-dl-dialog-shell"
      contentClassName="wp-dl-dialog-content"
    >
      <div className="wp-dl-modal">
        <div className="wp-dl-scroll">
        <div className="wp-dl-notice" role="note">
          <div className="wp-dl-notice-head">
            <Info size={16} />
            <strong>Windows v3.25.1 / Android v3.25.0 升级须知</strong>
          </div>
          <p>
            <strong>安卓换签：</strong>v3.25.0 更换了正式签名证书。使用 v3.2.5 及更早版本的用户，请<strong>先在应用内导出重要战报或截图留存，确认已保存到应用外，再卸载旧版并安装 v3.25.0</strong>。长图和文档无法恢复应用内全部记录。后续同签名版本可直接覆盖安装。
          </p>
          <p>
            <strong>Windows 定向修复：</strong>v3.25.1 修复了 Mirror酱 下载时的 302 跳转异常。退出程序后，在原目录替换旧 EXE，保留 PRTS-Data 文件夹即可沿用战报与收藏。新版中填入 CDK 可一键高速更新，避免重复消耗下载次数。
          </p>
        </div>

        <DownloadChannelGrid variant="modal" onCopied={onCopied} />

        <div className="wp-dl-matrix">
          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-gold"><Monitor size={17} /></span>
              <div>
                <strong>Windows 完整版 (PRTS Stronghold)</strong>
                <small>全功能桌面战术终端</small>
              </div>
            </div>
            <ul>
              <li><ShieldCheck size={13} />开局自动识图读 Ban，支持全套跟打与配阵</li>
              <li><Radio size={13} />实时四席战报与牌库概率、置顶穿透悬浮窗（HUD）</li>
              <li><Check size={13} />MuMu 模拟器右侧战术抽屉，单屏无遮挡跟打</li>
            </ul>
          </article>

          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-cyan"><Radio size={17} /></span>
              <div>
                <strong>Windows 纯净版 (Stronghold Lite)</strong>
                <small>极简战报计数与概率监测</small>
              </div>
            </div>
            <ul>
              <li><Check size={13} />极简纯战报 + 牌库抽卡概率监测</li>
              <li><Check size={13} />置顶穿透微缩 HUD 与 MuMu 极简窄条贴边</li>
              <li><Check size={13} />独立签名发布，剥离攻略与禁选识别，保留全量实时战报与无线网页副屏</li>
            </ul>
          </article>

          <article className="wp-dl-platform">
            <div className="wp-dl-platform-head">
              <span className="wp-dl-icon is-emerald"><Smartphone size={17} /></span>
              <div>
                <strong>Android 完整版与 Lite</strong>
                <small>免 Root，可同机共存</small>
              </div>
            </div>
            <ul>
              <li><Check size={13} />两版均支持实时战报、当局牌库和商店描框</li>
              <li><Check size={13} />完整版可导入阵容短码，查看跟打指令与站位</li>
              <li><Check size={13} />开启无线网页副屏后，另一台设备可扫码查看战况</li>
            </ul>
          </article>
        </div>
        </div>

        <div className="wp-dl-actions">
          <button type="button" className="d-button" onClick={onClose}>关闭窗口</button>
        </div>
      </div>
    </DesktopDialog>
  );
}
