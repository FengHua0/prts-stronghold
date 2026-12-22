import type { HotUpdateNativeInfo, MirrorChyanState } from '../desktop/battleReports';
import { formatMirrorChyanExpiry, isMirrorChyanCdkError } from '../utils/hotUpdateDisplay';

export const OFFICIAL_DOWNLOADS = {
  quark: 'https://pan.quark.cn/s/1a3556488849',
  github: 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest',
};
export const UPDATE_QQ_GROUP = '1042680905';
export type OfficialChannel = keyof typeof OFFICIAL_DOWNLOADS;
type NativeUpdateMode = 'free' | 'cdk' | 'downloading' | 'ready';
export type UpdatePlatform = 'windows' | 'android';

export function nativeUpdateMode(update: HotUpdateNativeInfo, mc: MirrorChyanState | null): NativeUpdateMode {
  if (!mc?.configured || mc.latestVersion !== update.version) return 'free';
  // 已校验的包不需要再消耗下载次数，复查 CDK 失败也能继续安装。
  if (mc.status === 'ready' && mc.stagedFileName) return 'ready';
  if (mc.status === 'downloading') return 'downloading';
  if (!mc.hasCdk || isMirrorChyanCdkError(mc.errorCode) || formatMirrorChyanExpiry(mc.cdkExpiredAt)?.isExpired) return 'free';
  return mc.hasUpdate && mc.canDownload ? 'cdk' : 'free';
}

export function canOpenLegacyDownload(channel: OfficialChannel, downloadUrl: string) {
  // 旧桥不接收 URL，只能打开清单中的当前下载地址。
  return channel === 'github' && typeof downloadUrl === 'string'
    && downloadUrl.startsWith('https://github.com/Tenkinoko-Hen/prts-stronghold/releases/');
}
