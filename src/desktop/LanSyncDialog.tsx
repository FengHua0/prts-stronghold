// 青逝痕 Tenkinoko 制作
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Globe, Link2, Lock, QrCode, RefreshCw, ShieldCheck, Smartphone, Usb, Wifi } from 'lucide-react';
import { PRODUCT_BRAND } from '../brand/productBrand';
import { buildCloudCompanionUrl, buildLanCompanionUrl, pickSelectedLanIp } from '../mobile/webCompanionModel';
import { copyTextWithFallback } from '../shared/clipboard';
import { PLAZA_WEB_DEFAULT_ORIGIN } from '../shared/prtsEndpoints';
import { encodeQrCode, renderQrSvgPath } from '../shared/qrCode';
import { DesktopDialog } from './DesktopDialog';
import type { LanSyncBridge, LanSyncState } from './battleReports';

export function getLanSyncMenuPresentation(
  state?: Pick<LanSyncState, 'enabled' | 'peerCount' | 'webCompanion' | 'cloudRelay'> | null,
): { label: string; meta: string; isLive: boolean } {
  const hasWebCompanion = Boolean(state?.webCompanion || state?.cloudRelay);
  const lanLive = Boolean(state?.enabled);
  const cloudLive = Boolean(state?.cloudRelay?.enabled);
  const isLive = lanLive || cloudLive;
  const totalPeers = (lanLive ? (state?.peerCount ?? 0) : 0) + (cloudLive ? (state?.cloudRelay?.peerCount ?? 0) : 0);
  return {
    label: hasWebCompanion ? '无线战术副屏（扫码免装）' : '局域网无线副屏',
    meta: isLive ? `已连 ${totalPeers} 台` : hasWebCompanion ? '二维码' : '未开启',
    isLive,
  };
}

export function LanSyncDialog({
  open,
  state,
  api,
  onClose,
  productMode = PRODUCT_BRAND.mode,
}: {
  open: boolean;
  state: LanSyncState;
  api: LanSyncBridge;
  onClose(): void;
  productMode?: 'full' | 'telemetry';
}) {
  const [busy, setBusy] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [usbBusy, setUsbBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  const [preferredIp, setPreferredIp] = useState('');
  const [mode, setMode] = useState<'lan' | 'cloud'>(() => (
    state.cloudRelay?.enabled && !state.enabled ? 'cloud' : 'lan'
  ));
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const hasCloudRelay = Boolean(state.cloudRelay);
  const activeMode: 'lan' | 'cloud' = hasCloudRelay ? mode : 'lan';
  const cloud = state.cloudRelay;
  const hasWebCompanion = Boolean(state.webCompanion);
  const safeAddresses = useMemo(
    () => (Array.isArray(state?.addresses) ? state.addresses : []),
    [state?.addresses],
  );

  const qrCandidates = useMemo(() => {
    const list = [...safeAddresses];
    if (hasWebCompanion && state.usbReverse?.status === 'ready' && !list.includes('127.0.0.1')) {
      list.push('127.0.0.1');
    }
    return list;
  }, [hasWebCompanion, safeAddresses, state.usbReverse?.status]);

  const selectedIp = useMemo(
    () => pickSelectedLanIp(qrCandidates, preferredIp),
    [qrCandidates, preferredIp],
  );

  const companionUrl = useMemo(
    () => (hasWebCompanion && selectedIp ? buildLanCompanionUrl(selectedIp, state.port, state.pin) : ''),
    [hasWebCompanion, selectedIp, state.port, state.pin],
  );

  const qrRender = useMemo(() => {
    if (!hasWebCompanion || !state.enabled || !companionUrl) return null;
    try {
      const matrix = encodeQrCode(companionUrl, 'M');
      return renderQrSvgPath(matrix.modules, 4);
    } catch {
      return null;
    }
  }, [hasWebCompanion, state.enabled, companionUrl]);

  const cloudUrl = useMemo(() => {
    if (!cloud?.enabled) return '';
    return buildCloudCompanionUrl(
      cloud.plazaOrigin || PLAZA_WEB_DEFAULT_ORIGIN,
      cloud.roomId,
      cloud.keyBase64Url,
    );
  }, [cloud?.enabled, cloud?.plazaOrigin, cloud?.roomId, cloud?.keyBase64Url]);

  const cloudQrRender = useMemo(() => {
    if (!cloud?.enabled || !cloudUrl) return null;
    try {
      const matrix = encodeQrCode(cloudUrl, 'M');
      return renderQrSvgPath(matrix.modules, 4);
    } catch {
      return null;
    }
  }, [cloud?.enabled, cloudUrl]);

  if (!open) return null;

  const isTelemetryProduct = productMode === 'telemetry';
  const safePort = Number.isFinite(Number(state.port)) && Number(state.port) > 0 ? Number(state.port) : 39527;
  const usb = state.usbReverse;
  const loopbackTarget = usb?.loopbackTarget || `127.0.0.1:${safePort}`;
  const usbWebUrl = buildLanCompanionUrl('127.0.0.1', safePort, state.pin);
  const adbReverseCmd = `adb reverse tcp:${safePort} tcp:${safePort}`;

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.setEnabled(!state.enabled);
    } finally {
      setBusy(false);
    }
  };

  const refreshPin = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.refreshPin();
    } finally {
      setBusy(false);
    }
  };

  const runUsbReverse = async () => {
    if (busy || usbBusy || !api.setupUsbReverse) return;
    setUsbBusy(true);
    try {
      if (!state.enabled) {
        await api.setEnabled(true);
      }
      await api.setupUsbReverse();
    } finally {
      setUsbBusy(false);
    }
  };

  const toggleCloud = async () => {
    if (cloudBusy || !cloud || !api.setCloudEnabled) return;
    setCloudBusy(true);
    try {
      await api.setCloudEnabled(!cloud.enabled);
    } finally {
      setCloudBusy(false);
    }
  };

  const refreshCloudRoom = async () => {
    if (cloudBusy || !cloud || !api.refreshCloudRoom) return;
    setCloudBusy(true);
    try {
      await api.refreshCloudRoom();
    } finally {
      setCloudBusy(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    const ok = await copyTextWithFallback(value);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    if (ok) {
      setCopyError('');
      setCopied(label);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied('');
      }, 1800);
    } else {
      setCopied('');
      setCopyError(`剪贴板权限受限，请手动选中复制：${value}`);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyError('');
      }, 3600);
    }
  };

  const usbToneState = usb?.status === 'ready'
    ? 'ready'
    : usb?.status === 'unauthorized'
      ? 'unauthorized'
      : usb?.status === 'error'
        ? 'error'
        : 'idle';
  const usbDevicesCount = Array.isArray(usb?.devices) ? usb.devices.length : 0;
  const usbUnauthCount = Array.isArray(usb?.unauthorized) ? usb.unauthorized.length : 0;
  const usbStatusText = !usb
    ? '当前客户端版本未内置自动 USB 隧道检测，可使用下方免调试或手动 ADB 命令直连'
    : usb.status === 'ready'
      ? hasWebCompanion
        ? `已自动转发 ${usbDevicesCount} 台 USB 设备，手机浏览器打开 ${usbWebUrl}`
        : `已自动转发 ${usbDevicesCount} 台 USB 设备，地址 ${loopbackTarget}`
      : usb.status === 'unauthorized'
        ? `检测到未授权 USB 设备（${usbUnauthCount || 1} 台）：请在手机弹窗点击「允许 USB 调试」后重新检测`
        : usb.status === 'no-adb'
          ? hasWebCompanion
            ? '未检测到 ADB：可插线开手机「USB 网络共享」后直接扫上方新网段二维码，或手动执行下方命令'
            : '未检测到 ADB：可插线开手机「USB 网络共享」免调试直连，或安装 ADB 后执行下方命令'
          : usb.status === 'error'
            ? (usb.message || 'USB 转发失败，请重新插拔数据线后再试')
            : usb.status === 'no-device'
              ? '未发现已开启 USB 调试的手机；请确认数据线支持传输且已打开「USB 调试」'
              : (usb.message || '开启广播后将自动探测并打通 USB 调试手机隧道');

  const dialogTitle = hasWebCompanion || hasCloudRelay
    ? '无线战术副屏 · 手机 / iPad 扫码免装网页直连 & USB'
    : '无线战术副屏 · 局域网 / USB 直连';

  const cloudTransportLabel = cloud?.status === 'fallback-http' || cloud?.transport === 'http'
    ? 'HTTPS 兼容通道'
    : cloud?.status === 'connecting'
      ? '正在建立通道'
      : '实时通道';

  return (
    <DesktopDialog open={open} title={dialogTitle} onClose={onClose}>
      <div className="d-lan-dialog">
        {hasCloudRelay && cloud && (
          <div className="d-lan-mode-tabs" role="tablist" aria-label="无线战术副屏连接模式">
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'lan'}
              className={`d-lan-mode-tab${activeMode === 'lan' ? ' is-active' : ''}`}
              onClick={() => setMode('lan')}
            >
              <span className="d-lan-mode-tab-head">
                <Wifi size={14} />
                <strong>同 Wi-Fi / USB 直连</strong>
                {state.enabled && <span className="d-lan-mode-live-dot" aria-label="运行中" />}
              </span>
              <small>零云端流量 · 家庭推荐</small>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'cloud'}
              className={`d-lan-mode-tab${activeMode === 'cloud' ? ' is-active' : ''}`}
              onClick={() => setMode('cloud')}
            >
              <span className="d-lan-mode-tab-head">
                <Globe size={14} />
                <strong>校园网 / 5G 跨网直连</strong>
                {cloud.enabled && <span className="d-lan-mode-live-dot" aria-label="运行中" />}
              </span>
              <small>端到端加密 · 免同网段</small>
            </button>
          </div>
        )}

        {activeMode === 'cloud' && cloud ? (
          <>
            <p className="d-muted d-lan-intro">
              {isTelemetryProduct
                ? `专为大学校园网 AP 隔离、台式机插网线 + 手机开 5G 流量设计：电脑全屏打游戏免切窗，手机 / iPad 扫码即可从公网浏览器进入 ${PRODUCT_BRAND.shortName} 实时战报副屏。全程端到端加密，中继仅透传密文帧。`
                : `专为大学校园网 AP 隔离、台式机插网线 + 手机开 5G 流量设计：电脑全屏打游戏免切窗，手机 / iPad 扫码即可从公网浏览器进入 ${PRODUCT_BRAND.shortName} 实时战术副屏。全程端到端加密，中继仅透传密文帧。`}
            </p>

            <div className={`d-lan-status-card${cloud.enabled ? ' is-live' : ''}`}>
              <div className="d-lan-status-copy">
                <strong className="d-lan-status-title">
                  <ShieldCheck size={15} />
                  {cloud.enabled
                    ? `跨网加密同步运行中（已连 ${cloud.peerCount ?? 0} 台 · ${cloudTransportLabel}）`
                    : '跨网加密副屏未开启'}
                </strong>
                <small className="d-muted">
                  {cloud.enabled
                    ? '手机连 5G 或任意 Wi-Fi，直接扫下方二维码即可端到端解密同步'
                    : '点击右侧开启跨网加密同步，自动生成端到端加密直连二维码'}
                </small>
              </div>
              <button
                type="button"
                className={`d-button${cloud.enabled ? '' : ' d-primary'}`}
                disabled={cloudBusy || !api.setCloudEnabled}
                onClick={() => void toggleCloud()}
              >
                {cloud.enabled ? '停止跨网同步' : '开启跨网副屏'}
              </button>
            </div>

            {cloud.error && <p className="d-warning d-lan-error">{cloud.error}</p>}
            {copyError && <p className="d-warning d-lan-error" role="status">{copyError}</p>}

            <div className="d-lan-pair-card">
              <div className="d-lan-qr-col">
                {cloud.enabled && cloudQrRender ? (
                  <>
                    <div className="d-lan-qr-plate" title="手机相机 / 微信扫码打开跨网加密副屏">
                      <svg
                        className="d-lan-qr-svg"
                        viewBox={`0 0 ${cloudQrRender.viewBoxSize} ${cloudQrRender.viewBoxSize}`}
                        shapeRendering="crispEdges"
                        role="img"
                        aria-label="跨网加密无线战术副屏二维码"
                      >
                        <rect width={cloudQrRender.viewBoxSize} height={cloudQrRender.viewBoxSize} fill="#ffffff" />
                        <path d={cloudQrRender.pathData} fill="#090c12" />
                      </svg>
                    </div>
                    <span className="d-lan-qr-caption">相机 / 微信扫码跨网直连</span>
                  </>
                ) : !cloud.enabled ? (
                  <button
                    type="button"
                    className="d-lan-qr-placeholder"
                    disabled={cloudBusy || !api.setCloudEnabled}
                    onClick={() => void toggleCloud()}
                  >
                    <QrCode size={30} />
                    <strong>点击开启跨网副屏</strong>
                    <small>自动生成端到端加密二维码</small>
                  </button>
                ) : (
                  <div className="d-lan-qr-placeholder is-empty">
                    <QrCode size={28} />
                    <strong>正在初始化加密房间…</strong>
                    <small>请稍候片刻</small>
                  </div>
                )}
              </div>

              <div className="d-lan-right-col">
                <div className="d-lan-cloud-info">
                  <strong className="d-lan-cloud-info-title">
                    <Lock size={13} />
                    <span>端到端 AES-256-GCM 硬件级加密</span>
                  </strong>
                  <div className="d-lan-cloud-info-desc">
                    密钥仅存于本地二维码 <code className="d-lan-inline-code">#</code> 锚点，不经任何服务器，电脑全屏打游戏免切窗。
                  </div>
                  <div className="d-lan-cloud-info-desc">
                    适用于大学校园网 AP 隔离、台式机插网线 + 手机 5G 流量场景；实时通道受限时自动切入 HTTPS 兼容通道。
                  </div>
                </div>

                <div className="d-lan-cloud-actions-box">
                  <div className="d-lan-cloud-actions">
                    <button
                      type="button"
                      className="d-button d-small"
                      disabled={!cloud.enabled || !cloudUrl}
                      onClick={() => void copyText(cloudUrl, 'cloud-url')}
                    >
                      {copied === 'cloud-url' ? <Check size={12} /> : <Link2 size={12} />}
                      {copied === 'cloud-url' ? '已复制跨网链接' : '复制跨网副屏链接'}
                    </button>
                    <button
                      type="button"
                      className="d-button d-small"
                      disabled={cloudBusy || !cloud.enabled || !api.refreshCloudRoom}
                      onClick={() => void refreshCloudRoom()}
                      title="重新生成房间与端到端密钥，旧二维码将立即失效"
                    >
                      <RefreshCw size={12} />
                      重置密钥换码
                    </button>
                  </div>
                  <small className="d-muted d-lan-cloud-reset-hint">
                    重置密钥换码后，旧二维码与已复制链接将立即失效
                  </small>
                </div>
              </div>
            </div>

            <div className="d-lan-foot">
              <Smartphone size={14} className="d-lan-foot-icon" />
              <span className="d-muted">
                免装软件：手机 / iPad 扫上方二维码或粘贴跨网链接即可从浏览器进入全屏战术副屏（刷新页面自动续连，不泄露密钥）
              </span>
            </div>
          </>
        ) : (
          <>
            <p className="d-muted d-lan-intro">
              {hasWebCompanion
                ? isTelemetryProduct
                  ? `用微信或浏览器扫码打开 ${PRODUCT_BRAND.shortName} 实时战报副屏，查看四席血量、出怪预告和伤害。数据仅在局域网或 USB 传输。`
                  : `用微信或浏览器扫码打开 ${PRODUCT_BRAND.shortName} 实时战术副屏，查看开局 Ban、跟打回合和四席战况。数据仅在局域网或 USB 传输。`
                : '当前电脑端仅支持旧版局域网协议。'}
            </p>

            <div className={`d-lan-status-card${state.enabled ? ' is-live' : ''}`}>
              <div className="d-lan-status-copy">
                <strong className="d-lan-status-title">
                  <Wifi size={15} />
                  {state.enabled ? `局域网广播运行中（已连 ${state.peerCount ?? 0} 台设备）` : '局域网广播未开启'}
                </strong>
                <small className="d-muted">
                  {hasWebCompanion
                    ? state.enabled
                      ? '手机 / iPad 与电脑连同一 Wi-Fi 后，直接扫下方二维码即可免输 IP 和配对码秒连'
                      : '点击右侧开启广播，立即生成内置离线直连二维码'
                    : state.enabled
                      ? '已开启旧版局域网配对通道'
                      : '点击右侧开启本机内网配对通道'}
                </small>
              </div>
              <button
                type="button"
                className={`d-button${state.enabled ? '' : ' d-primary'}`}
                disabled={busy}
                onClick={() => void toggle()}
              >
                {state.enabled ? '停止广播' : '开启无线副屏'}
              </button>
            </div>

            {state.error && <p className="d-warning d-lan-error">{state.error}</p>}
            {copyError && <p className="d-warning d-lan-error" role="status">{copyError}</p>}

            {hasWebCompanion ? (
              <div className="d-lan-pair-card">
                <div className="d-lan-qr-col">
                  {state.enabled && qrRender ? (
                    <>
                      <div className="d-lan-qr-plate" title={companionUrl}>
                        <svg
                          className="d-lan-qr-svg"
                          viewBox={`0 0 ${qrRender.viewBoxSize} ${qrRender.viewBoxSize}`}
                          shapeRendering="crispEdges"
                          role="img"
                          aria-label={`无线战术副屏网页直连二维码：${companionUrl}`}
                        >
                          <rect width={qrRender.viewBoxSize} height={qrRender.viewBoxSize} fill="#ffffff" />
                          <path d={qrRender.pathData} fill="#090c12" />
                        </svg>
                      </div>
                      <span className="d-lan-qr-caption">相机 / 微信扫码免装直连</span>
                      <button
                        type="button"
                        className="d-button d-small d-lan-copy-url-btn"
                        onClick={() => void copyText(companionUrl, 'qr-url')}
                        title={companionUrl}
                      >
                        {copied === 'qr-url' ? <Check size={11} /> : <Link2 size={11} />}
                        {copied === 'qr-url' ? '已复制链接' : '复制网页链接'}
                      </button>
                    </>
                  ) : !state.enabled ? (
                    <button
                      type="button"
                      className="d-lan-qr-placeholder"
                      disabled={busy}
                      onClick={() => void toggle()}
                    >
                      <QrCode size={30} />
                      <strong>点击开启无线副屏</strong>
                      <small>自动生成离线直连二维码</small>
                    </button>
                  ) : (
                    <div className="d-lan-qr-placeholder is-empty">
                      <QrCode size={28} />
                      <strong>未检测到局域网 IPv4</strong>
                      <small>请连 Wi-Fi 或用下方 USB</small>
                    </div>
                  )}
                </div>

                <div className="d-lan-right-col">
                  <div className="d-lan-addr-col">
                    <span className="d-muted d-lan-addr-label">
                      {qrCandidates.length > 1
                        ? '检测到多个可用入口（点选切换二维码网段 · 若扫不上请换另一网段）'
                        : '本机局域网地址（已自动写入左侧二维码）'}
                    </span>
                    {qrCandidates.length > 0 ? (
                      <div className="d-lan-addr-list" role="radiogroup" aria-label="选择二维码对应的本机局域网地址">
                        {qrCandidates.map(ip => {
                          const target = `${ip}:${state.port}`;
                          const isUsbLoopback = ip === '127.0.0.1';
                          const isSelected = ip === selectedIp;
                          return (
                            <div key={ip} className={`d-lan-addr-row${isSelected ? ' is-selected' : ''}`}>
                              <button
                                type="button"
                                role="radio"
                                aria-checked={isSelected}
                                className="d-lan-addr-pick"
                                onClick={() => setPreferredIp(ip)}
                                title={isSelected ? `当前二维码使用 ${target}` : `切换二维码至 ${target}`}
                              >
                                <span className="d-lan-addr-dot" aria-hidden="true" />
                                <code className="d-lan-addr-code">{isUsbLoopback ? `${target} (USB)` : target}</code>
                                <span className={`d-lan-addr-badge${isSelected ? ' is-active' : ''}`}>
                                  {isSelected ? '当前码' : '切换'}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="d-button d-small"
                                onClick={() => void copyText(target, target)}
                                title={`复制地址 ${target}`}
                              >
                                {copied === target ? <Check size={11} /> : <Copy size={11} />}
                                {copied === target ? '已复制' : '复制'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="d-muted">未检测到局域网 IPv4，可使用下方 USB 数据线直连</span>
                    )}
                  </div>

                  <div className="d-lan-pin-box">
                    <div className="d-lan-pin-meta">
                      <span className="d-lan-pin-label">4 位安全配对码</span>
                      <small className="d-lan-pin-sub">扫码免填 · 换码后需重新连接</small>
                    </div>
                    <div className="d-lan-pin-right">
                      <strong className="d-lan-pin-code">{state.pin}</strong>
                      <button type="button" className="d-button d-small" disabled={busy} onClick={() => void refreshPin()}>
                        <RefreshCw size={11} />换码
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="d-lan-pair-card is-legacy">
                <div className="d-lan-addr-col">
                  <span className="d-muted d-lan-addr-label">本机内网地址</span>
                  {safeAddresses.length > 0 ? (
                    <div className="d-lan-addr-list">
                      {safeAddresses.map(ip => {
                        const target = `${ip}:${state.port}`;
                        return (
                          <div key={ip} className="d-lan-addr-row">
                            <code className="d-lan-addr-code">{target}</code>
                            <button
                              type="button"
                              className="d-button d-small"
                              onClick={() => void copyText(target, target)}
                              title={`复制地址 ${target}`}
                            >
                              {copied === target ? <Check size={12} /> : <Copy size={12} />}
                              {copied === target ? '已复制' : '复制'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="d-muted">未检测到局域网 IPv4，可使用下方 USB 数据线直连</span>
                  )}
                </div>

                <div className="d-lan-pin-box is-legacy">
                  <span className="d-lan-pin-label">4 位安全配对码</span>
                  <strong className="d-lan-pin-code">{state.pin}</strong>
                  <button type="button" className="d-button d-small" disabled={busy} onClick={() => void refreshPin()}>
                    <RefreshCw size={11} />换码
                  </button>
                </div>
              </div>
            )}

            <section
              aria-label="电脑无 Wi-Fi USB 数据线直连手机副屏"
              className="d-lan-usb-card"
              data-tone={usbToneState}
            >
              <div className="d-lan-usb-head">
                <strong className="d-lan-usb-title">
                  <Usb size={14} className="d-lan-usb-icon" />
                  电脑无 Wi-Fi · USB 数据线直连手机副屏
                </strong>
                {api.setupUsbReverse && (
                  <button
                    type="button"
                    className="d-button d-small"
                    disabled={busy || usbBusy}
                    onClick={() => void runUsbReverse()}
                  >
                    <RefreshCw size={11} />
                    {usbBusy ? '检测中…' : '重新检测 / 打通 USB 隧道'}
                  </button>
                )}
              </div>

              <p className="d-lan-usb-status" data-tone={usbToneState}>
                {usbStatusText}
              </p>

              <div className="d-lan-usb-steps">
                <div>
                  {hasWebCompanion ? (
                    <>
                      <strong className="d-lan-step-tag is-primary">① 免调试（支持 iPhone / 安卓）：</strong>
                      插线后开启手机「个人热点 / USB 网络共享」，上方列表出现新网段后点选扫码即连。
                    </>
                  ) : (
                    <>
                      <strong className="d-lan-step-tag is-primary">① 免调试：</strong>
                      插线后开启手机「USB 网络共享」，直接用上方列表新出现的内网 IP。
                    </>
                  )}
                </div>
                <div className="d-lan-usb-step-row">
                  {hasWebCompanion ? (
                    <span>
                      <strong className="d-lan-step-tag is-secondary">② 安卓 USB 调试：</strong>
                      打通隧道后手机浏览器访问 <code className="d-lan-inline-code">{usbWebUrl}</code>
                    </span>
                  ) : (
                    <span>
                      <strong className="d-lan-step-tag is-secondary">② USB 调试：</strong>
                      本机转发地址 <code className="d-lan-inline-code">{loopbackTarget}</code>
                    </span>
                  )}
                  <button
                    type="button"
                    className="d-button d-small"
                    onClick={() => void copyText(adbReverseCmd, 'adb')}
                    title={`复制手动端口转发命令：${adbReverseCmd}`}
                  >
                    {copied === 'adb' ? <Check size={11} /> : <Copy size={11} />}
                    {copied === 'adb' ? '已复制命令' : `复制 ${adbReverseCmd}`}
                  </button>
                </div>
              </div>
            </section>

            <div className="d-lan-foot">
              <Smartphone size={14} className="d-lan-foot-icon" />
              <span className="d-muted">
                {hasWebCompanion ? '微信扫码打不开时，可复制链接到手机浏览器打开。' : '请升级电脑端后再连接新副屏。'}
              </span>
            </div>
          </>
        )}
      </div>
    </DesktopDialog>
  );
}
