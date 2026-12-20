// 青逝痕 Tenkinoko 制作
import React from 'react';
import { CheckCircle2, Download, ExternalLink, FolderOpen, RefreshCw, ShieldAlert } from 'lucide-react';
import type { BattleReportsBridge, NpcapInstallState } from './battleReports';

interface Props {
  api?: BattleReportsBridge;
  npcapInstalled?: boolean;
  installState?: NpcapInstallState;
  compact?: boolean;
}

export function NpcapSetupBanner({ api, npcapInstalled, installState, compact = false }: Props) {
  if (!api?.installNpcap) return null;
  if (npcapInstalled && installState?.status !== 'installed') return null;
  if (npcapInstalled === undefined) return null;

  const busy = installState?.status === 'downloading' || installState?.status === 'installing';
  const done = npcapInstalled && installState?.status === 'installed';
  const errored = installState?.status === 'error';

  return (
    <div className={`d-npcap-banner${compact ? ' is-compact' : ''}${done ? ' is-done' : ''}`} role="status" aria-live="polite">
      <div className="d-npcap-copy">
        <strong>
          {done ? <CheckCircle2 size={14} /> : <ShieldAlert size={14} />}
          {done ? '已检测到 Npcap 驱动' : '未检测到 Npcap 驱动'}
        </strong>
        <p className={errored ? 'd-warning' : undefined}>
          {done
            ? '实际使用的采集通道可在「查看诊断」中确认。'
            : (installState?.message?.trim()
                || <>默认安装高兼容版 Npcap 1.80。官方驱动固定安装在系统盘，约占 3 MB，无法更改路径。安装前可用内置通道记录基础结算，安装后会尝试使用驱动通道，补全开局 Ban、4 人昵称与全队 Boss 伤害。
                  {api.openNpcapPage && (api.installNpcapLocal
                    ? '内置下载受限时，可点「浏览器下 1.80」，再选「本地安装包」。'
                    : '内置下载受限时，可从官网下载 1.80，手动安装后重新检测。')}</>)}
        </p>
      </div>
      {!done && (
        <div className="d-npcap-actions">
          <button
            type="button"
            className="d-button d-primary d-small"
            disabled={busy}
            onClick={() => void api.installNpcap?.({ preferCompat180: true })}
          >
            <Download size={13} />
            {installState?.status === 'downloading' ? '正在下载…'
              : installState?.status === 'installing' ? '等待安装完成…'
                : '一键安装 Npcap 1.80'}
          </button>
          {errored && installState?.canFallbackCompat180 && (
            <button
              type="button"
              className="d-button d-small"
              disabled={busy}
              onClick={() => void api.installNpcap?.({ preferCompat180: true })}
              title="最新版安装或下载失败时，改用高兼容官方 Npcap 1.80 安装"
            >
              <Download size={12} />改用 1.80 兼容版
            </button>
          )}
          {api.openNpcapPage && (
            <button
              type="button"
              className="d-button d-small"
              disabled={busy}
              onClick={() => void api.openNpcapPage?.({ direct180: true })}
              title="使用系统浏览器直接下载官方 npcap-1.80.exe（自动走浏览器代理）"
            >
              <ExternalLink size={12} />浏览器下 1.80
            </button>
          )}
          {api.installNpcapLocal && (
            <button
              type="button"
              className="d-button d-small"
              disabled={busy}
              onClick={() => void api.installNpcapLocal?.()}
              title="选择已自行下载或群文件获取的 npcap-1.80.exe，由本工具清理残留后拉起安装"
            >
              <FolderOpen size={12} />本地安装包
            </button>
          )}
          {api.recheckNpcap && (
            <button
              type="button"
              className="d-button d-small"
              disabled={busy}
              onClick={() => void api.recheckNpcap?.()}
            >
              <RefreshCw size={12} />重新检测
            </button>
          )}
        </div>
      )}
    </div>
  );
}
