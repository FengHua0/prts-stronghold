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
import { PRODUCT_BRAND } from '../brand/productBrand';
import { DesktopDialog } from '../desktop/DesktopDialog';
import { copyTextWithFallback } from '../shared/clipboard';

export const QUARK_DOWNLOAD_URL = 'https://pan.quark.cn/s/ef6c74639c03';
export const GITHUB_RELEASE_URL = 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest';
export const OFFICIAL_QQ_GROUP = '1042680905';
const DEFAULT_MIRRORCHYAN_PLAZA_URL =
  'https://mirrorchyan.com/zh/projects?rid=prts-stronghold&source=prts_stronghold_plaza';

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

  const mirrorUrl = PRODUCT_BRAND.mirrorchyanPlaza?.url || DEFAULT_MIRRORCHYAN_PLAZA_URL;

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
      <p className="wp-dl-lead">四个地方的安装包都一样，选一个顺手的。</p>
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
            开源仓库的正式发布页，每一版的四端安装包、更新日志与 SHA-256 校验值都在这里；国内直连访问可能较慢。
          </p>
          <div className="wp-dl-channel-actions">
            <a
              className="wp-dl-sec-btn is-github-go"
              href={GITHUB_RELEASE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>前往 GitHub 下载</span>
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
            <strong>v3.2.5 全四端正式版发布与升级须知</strong>
          </div>
          <p>
            <code>v3.0.1</code> 已停止后续热更新，请升级至最新 <strong><code>v3.2.5</code></strong> 以享受 <strong>Mirror酱原生加速更新、安卓双端自定义商店描框、首页权限体检、PC/安卓干员详情与局末自动避让、双/三排左框自适应及 PC 无沙盒两级自愈</strong>。<strong>Windows 用户</strong>直接覆盖安装保留全部数据；<strong>安卓 <code>v3.0.1</code> 老用户</strong>因更换正式签名证书，请先在应用内导出/保存重要战报，<strong>卸载旧版后再安装 <code>v3.2.5</code></strong>（亦可从 <a href={GITHUB_RELEASE_URL} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>GitHub Releases</a> 直下）。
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
                <strong>Android 随行副屏端</strong>
                <small>同局域网扫码配对连接</small>
              </div>
            </div>
            <ul>
              <li><Check size={13} />配对电脑完整版化身横屏无线网页副屏，同步战报相册</li>
              <li><Check size={13} />实时同步回合跟打指令、站位参考与战报记录</li>
              <li><Check size={13} />全端互通 <code>PRTS#</code> 13 字云端短码</li>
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
