// 青逝痕 Tenkinoko 制作
import React from 'react';
import { CheckCircle2, ClipboardPaste, Radio, RefreshCw, ScanLine } from 'lucide-react';
import { deriveBanScanDisplay, type BattleBanSyncState } from '../desktop/battleBanSync';
import { NpcapSetupBanner } from '../desktop/NpcapSetupBanner';
import { normalizeBanOperatorName } from '../utils/tacticalLogic';

interface Props {
  sync: BattleBanSyncState;
  currentBanned: string[];
  currentBannedOperators?: string[];
  onResync(): void;
  onScanWindow?(): void;
  onScanClipboard?(): void;
  onAcceptOcr?(): void;
}

const SCAN_STEPS = ['自动监测', '监测新局', '检测Ban位', '检测完毕'] as const;

const STATUS_HINT: Record<string, string> = {
  web: '网页预览模式：直接点选下方盟约标签筛选本局阵容。',
  starting: '正在连接本地采集与开局画面识别服务…',
  permission: '实时协议采集需管理员权限；当前仍可使用开局画面 OCR 自动/手动识别禁选。',
  paused: '实时采集已暂停，可使用画面 OCR 识别或手动点选本局 Ban 盟约。',
  unavailable: '当前网络暂未采到对局流，可使用画面 OCR 识别或手动点选。',
  incompatible: '当前对局协议暂未识别，可使用画面 OCR 识别或手动点选。',
  failed: '本地战报服务未启动，仍可使用画面 OCR 识别或直接在下方手动点选。',
};

export function DesktopBanSync({ sync, currentBanned, currentBannedOperators, onResync, onScanWindow, onScanClipboard, onAcceptOcr }: Props) {
  const syncedOps = sync.bannedOperators ?? [];
  const syncedOpCount = syncedOps.length || (sync.ocrBannedOperatorCount ?? 0);
  const noDownlinkFallback = Boolean(sync.matchKey && !sync.hasDownlink && sync.npcapInstalled === false && sync.bannedCovenants.length === 0 && syncedOpCount === 0);
  const synced = sync.bannedCovenants.length > 0 || syncedOpCount > 0 || sync.syncSource === 'ocr' || (sync.syncSource === 'packet' && Boolean(sync.matchKey) && !noDownlinkFallback);
  const sameCovAsSynced = currentBanned.length === sync.bannedCovenants.length
    && sync.bannedCovenants.every(name => currentBanned.includes(name));
  const sameOpsAsSynced = !currentBannedOperators
    ? true
    : (
        currentBannedOperators.length === syncedOps.length
        && syncedOps.every(op => {
          const norm = normalizeBanOperatorName(op);
          return currentBannedOperators.some(cur => normalizeBanOperatorName(cur) === norm);
        })
      );
  const sameAsSynced = synced && sameCovAsSynced && sameOpsAsSynced;
  const { phase, stepIndex, pill: scanPill } = deriveBanScanDisplay(sync);
  const busyScanning = phase === 'detected' || phase === 'scanning';
  const busyManual = sync.ocrStatus === 'scanning' && sync.ocrSource !== 'auto';
  const isPartialOcr = synced && sync.syncSource === 'ocr' && !sync.ocrComplete;
  const isCompleteSynced = synced && !busyScanning && !isPartialOcr;
  const isWarningStatus = ['permission', 'paused', 'unavailable', 'incompatible', 'failed'].includes(sync.status);
  const isCalmIdle = sync.available
    && !busyScanning
    && !synced
    && !noDownlinkFallback
    && !isWarningStatus
    && sync.ocrStatus !== 'error';

  let message = STATUS_HINT[sync.status] ?? '直接进游戏开局即可：进入「1/3 确认信息」自动识别禁选，无需手动操作';
  if (phase === 'detected') {
    message = '已监测到新局「1/3 确认信息」，正在锁定高清画面…';
  } else if (phase === 'scanning') {
    message = sync.ocrVisualStage === 'scanning'
      ? '正在自动识别 26 项盟约与禁选干员…'
      : (sync.ocrMessage || '正在自动识别 26 项盟约与禁选干员…');
  } else if (sync.ocrStatus === 'error' && sync.ocrMessage && !synced) {
    message = sync.ocrMessage;
  } else if (noDownlinkFallback) {
    message = '已连上对局但未收到下行场景；可点下方「识别当前画面」兜底读取禁选，或安装 Npcap 获取完整协议。';
  } else if (isPartialOcr && sync.ocrMessage) {
    message = sync.ocrMessage;
  }

  const toneClass = busyScanning
    ? undefined
    : sync.ocrStatus === 'error' && !synced
      ? 'd-warning'
      : isPartialOcr || noDownlinkFallback || sync.status === 'permission'
        ? 'd-warning'
        : isCompleteSynced
          ? 'd-success'
          : undefined;

  const showOcrProgress = busyScanning || (isPartialOcr && (sync.ocrProgress > 0 || sync.ocrSeenCount > 0));
  let progressValue = 0;
  let progressTone: 'is-detected' | 'is-scanning' | 'is-complete' | 'is-partial' = 'is-scanning';
  let progressLabel = '检测 Ban 位中…';
  if (phase === 'detected') {
    progressValue = sync.ocrVisualStage === 'detected' ? 28 : Math.max(24, Math.min(42, sync.ocrProgress || 28));
    progressTone = 'is-detected';
    progressLabel = '监测到新局 · 正在锁定开局画面…';
  } else if (phase === 'scanning') {
    progressValue = sync.ocrVisualStage === 'scanning'
      ? 64
      : (sync.ocrSource === 'auto'
        ? Math.max(52, Math.min(94, sync.ocrProgress || 64))
        : Math.max(18, Math.min(94, sync.ocrProgress || 20)));
    progressTone = 'is-scanning';
    progressLabel = sync.ocrVisualStage === 'scanning'
      ? '检测 Ban 位中…'
      : (sync.ocrStageLabel
        && sync.ocrStageLabel !== '已读全 26/26'
        && !sync.ocrStageLabel.includes('读全')
        && !sync.ocrStageLabel.includes('完毕')
        ? sync.ocrStageLabel
        : '检测 Ban 位中…');
  } else {
    progressValue = Math.max(0, Math.min(96, sync.ocrProgress || Math.round((sync.ocrSeenCount / 26) * 100)));
    progressTone = 'is-partial';
    progressLabel = sync.ocrStageLabel || `已识别 ${sync.ocrSeenCount}/26`;
  }

  const isPacketSynced = sync.syncSource === 'packet';
  const packetChannelReady = sync.npcapInstalled !== false && ['waiting', 'connecting', 'listening'].includes(sync.status);
  const completeSummaryText = isPacketSynced
    ? `✓ ${sync.packetPartial ? '禁选已部分同步' : '协议实时同步'} · ${sync.bannedCovenants.length} 盟约${syncedOpCount > 0 ? ` / ${syncedOpCount} 干员` : ''}`
    : `✓ 画面识别已录入 · ${sync.bannedCovenants.length} 盟约${syncedOpCount > 0 ? ` / ${syncedOpCount} 干员` : ''}`;

  return (
    <section className="d-scan" aria-label="对局盟约自动同步与OCR兜底">
      <div className={`d-scan-status${isCalmIdle ? ' is-calm-idle' : isCompleteSynced ? ' is-complete-summary' : ''}`} aria-live="polite">
        {isCalmIdle ? (
          <>
            <div className="d-scan-ready-head">
              <span className="d-scan-ready-badge">
                <CheckCircle2 size={13} aria-hidden="true" />
                <strong>{packetChannelReady ? '实时同步已就绪' : '自动识别已就绪'}</strong>
              </span>
              {scanPill && (
                <span className={`d-scan-pill ${scanPill.tone}`}>
                  {scanPill.dot && <i className="d-scan-dot" aria-hidden="true" />}
                  {scanPill.label}
                </span>
              )}
            </div>
            {stepIndex >= 0 && (
              <div className="d-scan-steps" role="list" aria-label="自动 Ban 位检测阶段">
                {SCAN_STEPS.map((step, idx) => {
                  const isDone = idx < stepIndex;
                  const isActive = idx === stepIndex;
                  const isPending = idx > stepIndex;
                  const stepClass = [
                    'd-scan-step',
                    isDone ? 'is-done' : '',
                    isActive ? `is-active tone-${phase}` : '',
                    isPending ? 'is-pending' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <span
                      key={step}
                      role="listitem"
                      aria-current={isActive ? 'step' : undefined}
                      className={stepClass}
                    >
                      {step}
                    </span>
                  );
                })}
              </div>
            )}
            <p className="d-scan-ready-guide">
              {packetChannelReady
                ? '进局后将自动实时同步本局禁选（无需切屏）；未命中时可点下方画面识别兜底'
                : '直接进游戏开局即可：进入「1/3 确认信息」自动识别禁选，无需手动操作'}
            </p>
          </>
        ) : isCompleteSynced ? (
          <>
            <div className="d-scan-complete-row">
              <span className="d-scan-complete-line" title={sync.bannedCovenants.length > 0 ? `受限盟约：${sync.bannedCovenants.join('、')}` : sync.packetPartial ? '禁选信息尚未收全' : '本局无受限盟约'}>
                {completeSummaryText}
              </span>
              {scanPill && (
                <span className={`d-scan-pill ${scanPill.tone}`}>
                  {isPacketSynced ? '协议直连' : '画面识别'}
                </span>
              )}
            </div>
            {!isPacketSynced && stepIndex >= 0 && (
              <div className="d-scan-steps" role="list" aria-label="自动 Ban 位检测阶段">
                {SCAN_STEPS.map((step, idx) => {
                  const isDone = idx < stepIndex || (idx === 3 && (phase === 'complete' || phase === 'verified'));
                  const isActive = idx === stepIndex;
                  const stepClass = [
                    'd-scan-step',
                    isDone ? 'is-done' : '',
                    isActive ? `is-active tone-${phase}` : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <span
                      key={step}
                      role="listitem"
                      aria-current={isActive ? 'step' : undefined}
                      className={stepClass}
                    >
                      {step}
                    </span>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <>
            {scanPill ? (
              <div className="d-scan-head">
                <span className="d-scan-title">
                  <Radio size={12} />
                  <span>开局禁选同步</span>
                </span>
                <span className={`d-scan-pill ${scanPill.tone}`}>
                  {scanPill.dot && <i className="d-scan-dot" aria-hidden="true" />}
                  {scanPill.label}
                </span>
              </div>
            ) : null}
            {stepIndex >= 0 && (
              <div className="d-scan-steps" role="list" aria-label="自动 Ban 位检测阶段">
                {SCAN_STEPS.map((step, idx) => {
                  const isDone = idx < stepIndex || (idx === 3 && (phase === 'complete' || phase === 'verified'));
                  const isActive = idx === stepIndex;
                  const isPending = idx > stepIndex;
                  const stepClass = [
                    'd-scan-step',
                    isDone ? 'is-done' : '',
                    isActive ? `is-active tone-${phase}` : '',
                    isPending ? 'is-pending' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <span
                      key={step}
                      role="listitem"
                      aria-current={isActive ? 'step' : undefined}
                      className={stepClass}
                    >
                      {step}
                    </span>
                  );
                })}
              </div>
            )}
            <p className={toneClass}>
              {!scanPill && <Radio size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />}
              {message}
            </p>
          </>
        )}

        {sync.ocrNotice && <p className="d-warning" role="status">{sync.ocrNotice}</p>}
        {synced && sync.ocrStatus === 'error' && sync.ocrMessage && (
          <p className="d-warning" role="status">{sync.ocrMessage} 已保留本局禁选。</p>
        )}
        {showOcrProgress && (
          <div className={`d-ocr-progress ${progressTone}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressValue} aria-label={progressLabel}>
            <div className="d-ocr-progress-head">
              <span>{progressLabel}</span>
              <b>{progressValue}%</b>
            </div>
            <div className="d-ocr-progress-track">
              <i className="d-ocr-progress-fill" style={{ width: `${progressValue}%` }} />
            </div>
          </div>
        )}

        {(sync.ocrAvailable && (onScanWindow || onScanClipboard)) || (synced && !sameAsSynced) ? (
          <div className="d-scan-manual-row">
            {sync.ocrAvailable && onScanWindow && (
              <button
                type="button"
                className="d-scan-mini-btn"
                disabled={busyManual}
                onClick={onScanWindow}
                title="直接截取明日方舟窗口识别「1/3 确认本局信息」禁选"
              >
                <ScanLine size={11} />
                <span>{phase === 'detected' ? '监测到新局…' : phase === 'scanning' ? (sync.ocrSource === 'auto' ? '识别中…' : '扫描中…') : '识别当前画面'}</span>
              </button>
            )}
            {sync.ocrAvailable && onScanClipboard && (
              <button
                type="button"
                className="d-scan-mini-btn"
                disabled={busyManual}
                onClick={onScanClipboard}
                title="从剪贴板粘贴截图识别盟约禁选"
              >
                <ClipboardPaste size={11} />
                <span>粘贴截图</span>
              </button>
            )}
            {sync.ocrPreviewId && onAcceptOcr && (
              <button type="button" className="d-scan-mini-btn is-accent" onClick={onAcceptOcr}>采用本次识别</button>
            )}
            {synced && !sameAsSynced && (
              <button type="button" className="d-scan-mini-btn is-accent" onClick={onResync}>
                <RefreshCw size={11} />
                <span>恢复自动结果</span>
              </button>
            )}
          </div>
        ) : null}
      </div>
      <NpcapSetupBanner
        api={window.electronAPI?.battleReports}
        npcapInstalled={sync.npcapInstalled}
        installState={sync.npcapInstall}
        compact
      />
    </section>
  );
}
