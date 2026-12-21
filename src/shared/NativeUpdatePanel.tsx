import { useRef, useState } from 'react';
import { ArrowUpCircle, ChevronDown, ClipboardPaste, CloudDownload, Copy, ExternalLink, FolderOpen, Github, Rocket, ShieldCheck, X } from 'lucide-react';
import type { HotUpdateNativeInfo, MirrorChyanState } from '../desktop/battleReports';
import { formatMirrorChyanBytes, formatMirrorChyanExpiry, parseHotUpdateChangelog } from '../utils/hotUpdateDisplay';
import { copyTextWithFallback } from './clipboard';
import {
  canOpenLegacyDownload, nativeUpdateMode, OFFICIAL_DOWNLOADS, previewNativeUpdate, UPDATE_QQ_GROUP,
  type NativePreview, type OfficialChannel, type UpdatePlatform,
} from './nativeUpdate';
import './nativeUpdate.css';

export function useNativePreview(initial: NativePreview | null = null) {
  const [mode, setMode] = useState(initial);
  const taps = useRef({ count: 0, start: 0 });
  const reset = () => {
    taps.current.count = 0;
    setMode(null);
  };
  const tap = () => {
    const now = Date.now();
    if (!taps.current.count || now - taps.current.start > 2200) taps.current = { start: now, count: 0 };
    if (++taps.current.count === 5) {
      taps.current.count = 0;
      setMode(mode ? null : 'free');
    }
  };
  return { mode, setMode, tap, reset };
}

type Props = {
  platform: UpdatePlatform;
  preview: ReturnType<typeof useNativePreview>;
  update: HotUpdateNativeInfo | null;
  mc: MirrorChyanState | null;
  busy: boolean;
  portableCleanup?: boolean;
  openChannel?: (channel: OfficialChannel) => boolean | Promise<boolean>;
  copyGroup?: () => boolean | Promise<boolean>;
  openLegacy: () => void | Promise<boolean>;
  download?: () => void;
  install?: () => void;
  reveal?: () => void;
  save?: (value: string) => void;
  purchase?: () => void;
  paste?: () => Promise<string>;
  focusInput?: (focused: boolean) => void;
  overlay?: boolean;
};

const modes = [['free', '无 CDK · 三渠道'], ['cdk', '有 CDK · 待下载'], ['downloading', '下载中 64%'], ['ready', '校验就绪']] as const;

function Channels({ update, backup, openChannel, openLegacy, copyGroup }: Pick<Props, 'openChannel' | 'openLegacy' | 'copyGroup'> & {
  update: HotUpdateNativeInfo; backup: boolean;
}) {
  const [feedback, setFeedback] = useState('');
  const direct = (channel: OfficialChannel) => Boolean(openChannel || canOpenLegacyDownload(channel, update.downloadUrl));
  const open = async (channel: OfficialChannel) => {
    setFeedback('');
    try {
      if (openChannel) {
        if (await openChannel(channel)) return;
      } else if (canOpenLegacyDownload(channel, update.downloadUrl)) {
        await openLegacy();
        return;
      }
    } catch {
      // 没有关联浏览器或系统拒绝拉起时，保留可复制的完整地址。
    }
    const url = OFFICIAL_DOWNLOADS[channel];
    setFeedback(await copyTextWithFallback(url) ? '已复制下载链接，请在浏览器中打开' : `请复制到浏览器：${url}`);
  };
  const copy = async () => {
    const copied = copyGroup && await Promise.resolve().then(copyGroup).catch(() => false);
    setFeedback(copied || await copyTextWithFallback(UPDATE_QQ_GROUP)
      ? `已复制群号 ${UPDATE_QQ_GROUP}，进群文件下载 · 非强制加群` : `请手动复制群号 ${UPDATE_QQ_GROUP} · 非强制加群`);
  };
  return (
    <div className="nu-channels">
      <strong>{backup ? '备用下载渠道' : '免费官方下载渠道'}</strong>
      <div className="nu-grid">
        <button type="button" className={backup ? '' : 'nu-recommended'} onClick={() => void open('quark')}>
          <CloudDownload size={17} /><span>夸克网盘<small>国内推荐 · {direct('quark') ? '免登录' : '复制链接'}</small></span>
        </button>
        <button type="button" onClick={() => void open('github')}>
          <Github size={17} /><span>GitHub Releases<small>{direct('github') ? '官方源' : '官方源 · 复制链接'}</small></span>
        </button>
        <button type="button" onClick={() => void copy()}>
          <Copy size={16} /><span>QQ 群文件<small>{UPDATE_QQ_GROUP}</small></span>
        </button>
      </div>
      {feedback && <p role="status" className="nu-feedback">{feedback}</p>}
    </div>
  );
}

function MirrorSettings({ mc, guide, busy, save, purchase, paste, focusInput, overlay, preview }: Props & {
  mc: MirrorChyanState; guide: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState('');
  const [hint, setHint] = useState('');
  const expiry = formatMirrorChyanExpiry(mc.cdkExpiredAt);
  const submit = (value: string) => {
    setInput('');
    setHint('');
    focusInput?.(false);
    if (preview.mode) preview.setMode(value ? 'cdk' : 'free');
    else save?.(value);
  };
  return (
    <div className="nu-settings">
      <button type="button" className="nu-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Rocket size={16} />
        <span>{guide ? '已有 Mirror酱 CDK？' : 'Mirror酱 高速更新通道'}
          {guide && <small>填入即可在程序内一键高速覆盖更新</small>}
          {mc.hasCdk && <small>CDK {mc.cdkMasked} {expiry?.label}</small>}
        </span>
        <ChevronDown size={15} />
      </button>
      {expanded && (
        <form onSubmit={event => { event.preventDefault(); if (input.trim()) submit(input.trim()); }}>
          <div className="nu-row">
            <input type={overlay ? 'text' : 'password'} value={input} placeholder={preview.mode ? '模拟 CDK，无需真实密钥' : '输入或粘贴 Mirror酱 CDK'}
              aria-label="Mirror酱 CDK" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-lpignore="true"
              onChange={event => { setInput(event.target.value); setHint(''); }}
              onPointerDown={() => focusInput?.(true)} onFocus={() => focusInput?.(true)} onBlur={() => focusInput?.(false)} />
            {paste && !preview.mode && (
              <button type="button" disabled={busy} onClick={async () => {
                const text = await paste();
                if (text) setInput(text);
                setHint(text ? '' : '未读到剪贴板，请在输入框中粘贴');
              }}><ClipboardPaste size={14} />粘贴</button>
            )}
          </div>
          {hint && <p role="status">{hint}</p>}
          <div className="nu-row">
            <button type="submit" className="nu-primary" disabled={busy || !input.trim() || (!preview.mode && !save)}>
              {mc.status === 'checking' ? '校验中…' : '保存并校验'}
            </button>
            {mc.hasCdk && (save || preview.mode) && <button type="button" disabled={busy} onClick={() => submit('')}>清除 CDK</button>}
            {purchase && <button type="button" onClick={purchase}><ExternalLink size={13} />获取 Mirror酱 CDK</button>}
          </div>
        </form>
      )}
    </div>
  );
}

export function NativeUpdatePanel(props: Props) {
  const { platform, preview, download, install, reveal, portableCleanup } = props;
  const mobile = platform === 'android';
  const { update: manifest, mc } = preview.mode ? previewNativeUpdate(preview.mode, platform) : props;
  // Android 可先恢复磁盘中已校验的 APK，再收到清单。
  const update: HotUpdateNativeInfo | null = manifest ?? (mc?.latestVersion && mc.hasUpdate
    ? { version: mc.latestVersion, downloadUrl: '', notes: mc.releaseNote ?? undefined } : null);
  const mode = update && nativeUpdateMode(update, mc);
  const busy = !preview.mode && props.busy;
  const notes = parseHotUpdateChangelog(update?.notes);
  const total = update && mc?.latestVersion === update.version ? mc.totalBytes || mc.filesize || update.size : update?.size;
  const size = update?.size || total;
  const [simulatedInstall, setSimulatedInstall] = useState(false);
  if (!update && !mc) return null;
  return (
    <section className="native-update" aria-label={update ? '客户端整包更新' : 'Mirror酱 高速更新通道'}>
      {preview.mode && (
        <div className="nu-preview">
          <div className="nu-row"><strong>大版本更新预览</strong>
            <button type="button" onClick={preview.reset}><X size={13} />退出预览</button>
          </div>
          <div className="nu-modes">{modes.map(([key, label]) => (
            <button type="button" key={key} aria-pressed={preview.mode === key}
              onClick={() => preview.setMode(key)}>{label}</button>
          ))}</div>
        </div>
      )}
      {update && (
        <div className="nu-package">
          <div className="nu-title">
            <ArrowUpCircle size={17} /><strong>客户端整包更新</strong>
            <b>v{update.version}</b>{size ? <span>{formatMirrorChyanBytes(size)}</span> : null}
          </div>
          {notes.length > 0 && <ul>{notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
          <p className="nu-retain"><ShieldCheck size={15} />
            {mobile ? '同签名 APK 直接覆盖安装即可' : '直接替换旧程序即可'}，本地战报与配置自动保留
          </p>
          {mode === 'cdk' && (download || preview.mode) && (
            <button type="button" className="nu-primary" disabled={busy}
              onClick={preview.mode ? () => preview.setMode('downloading') : download}>
              <Rocket size={16} />Mirror酱 一键覆盖更新{size ? ` · ${formatMirrorChyanBytes(size)}` : ''}
            </button>
          )}
          {mode === 'downloading' && mc && (
            <div role="status" className="nu-progress">
              <div className="nu-row"><strong>Mirror酱 高速下载中 {mc.downloadProgress}%</strong>
                <span>{formatMirrorChyanBytes(mc.downloadedBytes)}{total ? ` / ${formatMirrorChyanBytes(total)}` : ''}</span>
              </div>
              <progress max={100} value={mc.downloadProgress} aria-label="Mirror酱 整包下载进度" />
            </div>
          )}
          {mode === 'ready' && mc && (
            <>
              <p className="nu-verified" role="status">SHA-256 校验通过 · {mc.stagedFileName}</p>
              {mobile && <p>{mc.needsInstallPermission ? '请先在系统设置中允许安装未知来源应用，返回后再点安装，无需重下。' : '如系统提示，请允许安装未知来源应用。'}</p>}
              {(install || preview.mode) && (
                <button type="button" className="nu-primary" disabled={busy}
                  onClick={preview.mode ? () => setSimulatedInstall(true) : install}>
                  <ArrowUpCircle size={16} />{mobile ? '立即覆盖安装新版 APK' : portableCleanup || preview.mode ? '立即启动新版并清理旧版' : '立即启动新版并退出当前版'}
                </button>
              )}
              {simulatedInstall && <p role="status">预览完成，未启动安装或清理文件。</p>}
              {!mobile && reveal && !preview.mode && <button type="button" disabled={busy} onClick={reveal}><FolderOpen size={14} />打开所在文件夹</button>}
            </>
          )}
          <Channels update={update} backup={mode !== 'free'} openChannel={props.openChannel} openLegacy={props.openLegacy} copyGroup={props.copyGroup} />
        </div>
      )}
      {mc?.error && <p className="nu-error" role="alert">{mc.error}</p>}
      {mc && <MirrorSettings {...props} mc={mc} busy={busy} guide={mode === 'free'} />}
    </section>
  );
}
