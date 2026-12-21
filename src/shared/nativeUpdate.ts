import { PRODUCT_BRAND } from '../brand/productBrand';
import type { HotUpdateNativeInfo, MirrorChyanState } from '../desktop/battleReports';
import { formatMirrorChyanExpiry, isMirrorChyanCdkError } from '../utils/hotUpdateDisplay';

export const OFFICIAL_DOWNLOADS = {
  quark: 'https://pan.quark.cn/s/1a3556488849',
  github: 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases/latest',
};
export const UPDATE_QQ_GROUP = '1042680905';
export type OfficialChannel = keyof typeof OFFICIAL_DOWNLOADS;
export type NativePreview = 'free' | 'cdk' | 'downloading' | 'ready';
export type UpdatePlatform = 'windows' | 'android';

export function nativeUpdateMode(update: HotUpdateNativeInfo, mc: MirrorChyanState | null): NativePreview {
  if (!mc?.configured || mc.latestVersion !== update.version) return 'free';
  // 已校验的包不需要再消耗下载次数，复查 CDK 失败也能继续安装。
  if (mc.status === 'ready' && mc.stagedFileName) return 'ready';
  if (mc.status === 'downloading') return 'downloading';
  if (!mc.hasCdk || isMirrorChyanCdkError(mc.errorCode) || formatMirrorChyanExpiry(mc.cdkExpiredAt)?.isExpired) return 'free';
  return mc.hasUpdate && mc.canDownload ? 'cdk' : 'free';
}

export function previewNativeUpdate(mode: NativePreview, platform: UpdatePlatform): { update: HotUpdateNativeInfo; mc: MirrorChyanState } {
  const version = '3.25.1';
  const mobile = platform === 'android';
  const size = (mobile ? 48 : 144) * 1024 * 1024;
  const progress = mode === 'ready' ? 100 : mode === 'downloading' ? 64 : 0;
  const code = PRODUCT_BRAND.codename.replace(/ /g, '-');
  const file = `${code}${!mobile && PRODUCT_BRAND.mode === 'full' ? '-Full' : ''}-${version}-${mobile ? 'Android.apk' : 'Win64.exe'}`;
  const mc: MirrorChyanState = {
    configured: true, hasCdk: mode !== 'free', cdkMasked: mode === 'free' ? '' : '••••', cdkExpiredAt: null,
    purchaseUrl: '', projectUrl: null, channel: 'stable', latestVersion: version, hasUpdate: true, releaseNote: null,
    filesize: size, canDownload: mode !== 'free', status: mode === 'cdk' || mode === 'free' ? 'available' : mode,
    downloadProgress: progress, downloadedBytes: Math.floor(size * progress / 100), totalBytes: size,
    errorCode: null, error: null, stagedFileName: mode === 'ready' ? file : null,
    needsInstallPermission: mobile && mode === 'ready', lastCheckedAt: null,
  };
  return { update: { version, size, downloadUrl: '' }, mc };
}

export function canOpenLegacyDownload(channel: OfficialChannel, downloadUrl: string) {
  // 旧桥不接收 URL，只能打开清单中的当前下载地址。
  return channel === 'github' && typeof downloadUrl === 'string'
    && downloadUrl.startsWith('https://github.com/Tenkinoko-Hen/prts-stronghold/releases/');
}
