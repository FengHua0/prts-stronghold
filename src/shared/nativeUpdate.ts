import type { HotUpdateNativeInfo, HotUpdateState, MirrorChyanState } from '../desktop/battleReports';
import { formatMirrorChyanExpiry, isMirrorChyanCdkError } from '../utils/hotUpdateDisplay';

export const OFFICIAL_DOWNLOADS = {
  quark: 'https://pan.quark.cn/s/1a3556488849',
  github: 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest',
};
export const UPDATE_QQ_GROUP = '1042680905';
export type OfficialChannel = keyof typeof OFFICIAL_DOWNLOADS;
export type UpdatePlatform = 'windows' | 'android';

export type NativeTransfer = Pick<MirrorChyanState, 'downloadedBytes' | 'totalBytes' | 'downloadProgress'> & {
  source: 'github' | 'mirror';
  status: 'downloading' | 'verifying' | 'installing' | 'ready' | 'error';
  version: string;
  stagedFileName?: string | null;
  error?: string | null;
  needsInstallPermission?: boolean;
};

export type UpdateState = HotUpdateState & {
  githubRelayDownload?: boolean;
  githubRelayAvailable?: boolean;
  githubRelayVersion?: string | null;
  nativeTransfer?: NativeTransfer | null;
};

export function nativeTransfer({ nativeUpdate, mirrorchyan: mc, nativeTransfer: task, githubRelayVersion }: Pick<UpdateState,
  'nativeUpdate' | 'mirrorchyan' | 'nativeTransfer' | 'githubRelayVersion'>): NativeTransfer | null {
  if (task !== undefined) {
    const target = task?.source === 'github' ? githubRelayVersion ?? nativeUpdate?.version : nativeUpdate?.version;
    return task && (!target || task.version === target) ? task : null;
  }
  if (!mc?.configured || !mc.latestVersion || (nativeUpdate && mc.latestVersion !== nativeUpdate.version)
    || (mc.status !== 'downloading' && mc.status !== 'ready')) return null;
  return { ...mc, source: 'mirror', version: mc.latestVersion, status: mc.status };
}

export function nativeBusy(task: NativeTransfer | null) {
  return task?.status === 'downloading' || task?.status === 'verifying' || task?.status === 'installing';
}

export function nativeUpdateMode(update: HotUpdateNativeInfo, mc: MirrorChyanState | null) {
  return mc?.configured && mc.latestVersion === update.version && mc.hasCdk && mc.hasUpdate && mc.canDownload
    && !isMirrorChyanCdkError(mc.errorCode) && !formatMirrorChyanExpiry(mc.cdkExpiredAt)?.isExpired ? 'cdk' : 'free';
}

export function githubReleases(version: string) {
  return /^\d+\.\d+\.\d+$/.test(version)
    ? `https://github.com/Tenkinoko-Hen/prts-stronghold/releases/tag/v${version}` : OFFICIAL_DOWNLOADS.github;
}

export function canOpenLegacyDownload(channel: OfficialChannel, downloadUrl: string) {
  // 旧桥不接收 URL，只能打开清单中的当前下载地址。
  return channel === 'github' && typeof downloadUrl === 'string'
    && downloadUrl.startsWith('https://github.com/Tenkinoko-Hen/prts-stronghold/releases/');
}
