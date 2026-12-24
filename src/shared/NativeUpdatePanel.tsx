import { useState } from 'react';
import { ArrowUpCircle, ChevronDown, ClipboardPaste, CloudDownload, Copy, ExternalLink, FolderOpen, Github, Rocket, ShieldCheck, Square } from 'lucide-react';
import type { HotUpdateNativeInfo, MirrorChyanState } from '../desktop/battleReports';
import { formatMirrorChyanBytes, formatMirrorChyanExpiry, parseHotUpdateChangelog } from '../utils/hotUpdateDisplay';
import { copyTextWithFallback } from './clipboard';
import {
  canOpenLegacyDownload, githubReleases, nativeTransfer, nativeUpdateMode, OFFICIAL_DOWNLOADS, UPDATE_QQ_GROUP,
  type NativeTransfer, type OfficialChannel, type UpdatePlatform,
} from './nativeUpdate';
import './nativeUpdate.css';

type Props = {
  platform: UpdatePlatform;
  update: HotUpdateNativeInfo | null;
  mc: MirrorChyanState | null;
  busy: boolean;
  portableCleanup?: boolean;
  openChannel?: (channel: OfficialChannel) => boolean | Promise<boolean>;
  openGithubRelease?: (version: string) => boolean | Promise<boolean>;
  copyGroup?: () => boolean | Promise<boolean>;
  openLegacy: () => void | Promise<boolean>;
  download?: () => void;
  relay?: () => void;
  relayVersion?: string | null;
  stop?: () => void;
  transfer?: NativeTransfer | null;
  install?: () => void;
  reveal?: () => void;
  save?: (value: string) => void;
  purchase?: () => void;
  paste?: () => Promise<string>;
  focusInput?: (focused: boolean) => void;
  overlay?: boolean;
};

function Channels({ update, stop, openChannel, openGithubRelease, openLegacy, copyGroup, relayVersion }: Pick<Props,
  'openChannel' | 'openGithubRelease' | 'openLegacy' | 'copyGroup' | 'stop' | 'relayVersion'> & {
  update: HotUpdateNativeInfo;
}) {
  const [feedback, setFeedback] = useState('');
  const version = relayVersion ?? update.version;
  const githubUrl = githubReleases(version);
  const tagged = githubUrl !== OFFICIAL_DOWNLOADS.github;
  const direct = (channel: OfficialChannel) => channel === 'github' && tagged
    ? Boolean(openGithubRelease) : Boolean(openChannel || canOpenLegacyDownload(channel, update.downloadUrl));
  const open = async (channel: OfficialChannel) => {
    stop?.();
    setFeedback('');
    try {
      if (channel === 'github' && tagged) {
        if (await openGithubRelease?.(version)) return;
      } else if (openChannel) {
        if (await openChannel(channel)) return;
      } else if (canOpenLegacyDownload(channel, update.downloadUrl)) {
        if (await openLegacy() !== false) return;
      }
    } catch {
      // 没有关联浏览器或系统拒绝拉起时，保留可复制的完整地址。
    }
    const url = channel === 'github' ? githubUrl : OFFICIAL_DOWNLOADS.quark;
    setFeedback(await copyTextWithFallback(url) ? '已复制下载链接，请在浏览器中粘贴打开' : `请复制到浏览器：${url}`);
  };
  const copy = async () => {
    stop?.();
    const copied = copyGroup && await Promise.resolve().then(copyGroup).catch(() => false);
    setFeedback(copied || await copyTextWithFallback(UPDATE_QQ_GROUP)
      ? `已复制群号 ${UPDATE_QQ_GROUP}，进群文件下载 · 非强制加群` : `请手动复制群号 ${UPDATE_QQ_GROUP} · 非强制加群`);
  };
  return (
    <div className="nu-channels">
      <strong>手动下载</strong>
      <div className="nu-grid">
        <button type="button" onClick={() => void open('quark')}>
          <CloudDownload size={17} /><span>夸克网盘<small>国内推荐 · {direct('quark') ? '免登录' : '复制链接'}</small></span>
        </button>
        <button type="button" onClick={() => void open('github')}>
          <Github size={17} /><span>GitHub Releases<small>{tagged ? `v${version}` : '官方源'}{!direct('github') && ' · 复制链接'}</small></span>
        </button>
        <button type="button" onClick={() => void copy()}>
          <Copy size={16} /><span>QQ 群文件<small>{UPDATE_QQ_GROUP}</small></span>
        </button>
      </div>
      {feedback && <p role="status" className="nu-feedback">{feedback}</p>}
    </div>
  );
}

function MirrorSettings({ mc, guide, busy, save, purchase, paste, focusInput, overlay }: Props & {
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
    save?.(value);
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
            <input type={overlay ? 'text' : 'password'} value={input} placeholder="输入或粘贴 Mirror酱 CDK"
              aria-label="Mirror酱 CDK" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-lpignore="true"
              onChange={event => { setInput(event.target.value); setHint(''); }}
              onPointerDown={() => focusInput?.(true)} onFocus={() => focusInput?.(true)} onBlur={() => focusInput?.(false)} />
            {paste && (
              <button type="button" disabled={busy} onClick={async () => {
                const text = await paste();
                if (text) setInput(text);
                setHint(text ? '' : '未读到剪贴板，请在输入框中粘贴');
              }}><ClipboardPaste size={14} />粘贴</button>
            )}
          </div>
          {hint && <p role="status">{hint}</p>}
          <div className="nu-row">
            <button type="submit" className="nu-primary" disabled={busy || !input.trim() || !save}>
              {mc.status === 'checking' ? '校验中…' : '保存并校验'}
            </button>
            {mc.hasCdk && save && <button type="button" disabled={busy} onClick={() => submit('')}>清除 CDK</button>}
            {purchase && <button type="button" onClick={purchase}><ExternalLink size={13} />获取 Mirror酱 CDK</button>}
          </div>
        </form>
      )}
    </div>
  );
}

export function NativeUpdatePanel(props: Props) {
  const { platform, update: manifest, mc, busy, download, install, reveal, portableCleanup } = props;
  const mobile = platform === 'android';
  const webOnly = platform === 'windows' && !download;
  const task = nativeTransfer({ nativeUpdate: manifest, mirrorchyan: mc, nativeTransfer: props.transfer, githubRelayVersion: props.relayVersion });
  const choosing = !task || task.status === 'error';
  const update: HotUpdateNativeInfo | null = task && (!manifest || (!choosing && task.version !== manifest.version))
    ? { version: task.version, downloadUrl: '', size: task.totalBytes }
    : manifest ?? (mc?.latestVersion && mc.hasUpdate ? { version: mc.latestVersion, downloadUrl: '', notes: mc.releaseNote ?? undefined } : null);
  const mode = update && nativeUpdateMode(update, mc);
  const active = task?.status === 'downloading' || task?.status === 'verifying';
  const source = task?.source === 'github' ? 'GitHub 中转' : 'Mirror酱 高速';
  const stop = active ? props.stop : undefined;
  const notes = parseHotUpdateChangelog(update?.notes);
  const total = task?.totalBytes || update?.size || (mc?.latestVersion === update?.version ? mc?.filesize : null);
  const size = update?.size || total;
  if (!update && !mc) return null;
  return (
    <section className="native-update" aria-label={update ? '客户端整包更新' : 'Mirror酱 高速更新通道'}>
      {update && (
        <div className="nu-package">
          <div className="nu-title">
            <ArrowUpCircle size={17} /><strong>客户端整包更新</strong>
            <b>v{update.version}</b>{size ? <span>{formatMirrorChyanBytes(size)}</span> : null}
          </div>
          {notes.length > 0 && <ul>{notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
          <p className="nu-retain"><ShieldCheck size={15} />
            {mobile ? '同签名 APK 可覆盖安装。签名冲突时请先在应用外备份重要数据。' : '手动更新请先退出，在原目录使用同产品新版，保留 PRTS-Data/。'}
          </p>
          {choosing && mode === 'cdk' && download && (
            <button type="button" className="nu-primary" disabled={busy} onClick={download}>
              <Rocket size={16} />Mirror酱 一键覆盖更新{size ? ` · ${formatMirrorChyanBytes(size)}` : ''}
            </button>
          )}
          {choosing && mode === 'cdk' && webOnly && (
            <>
              <p role="status">当前客户端无法正常跳转到 Mirror酱 下载地址。为避免重复消耗 CDK 次数，已暂停内置下载。请前往网页或使用下方免费渠道下载。</p>
              {props.purchase && (
                <button type="button" className="nu-primary" disabled={busy} onClick={props.purchase}>
                  <ExternalLink size={16} />前往 Mirror酱 网页高速下载
                </button>
              )}
            </>
          )}
          {choosing && props.relay && (
            <button type="button" className={mode === 'cdk' && download ? '' : 'nu-primary'} disabled={busy} onClick={props.relay}>
              <Github size={16} />GitHub 中转下载 · v{props.relayVersion ?? update.version}
            </button>
          )}
          {active && (
            <div role="status" className="nu-progress">
              <div className="nu-row"><strong>{source}{task.status === 'verifying' ? '校验中' : `下载中 ${task.downloadProgress}%`}</strong>
                <span>{formatMirrorChyanBytes(task.downloadedBytes)}{total ? ` / ${formatMirrorChyanBytes(total)}` : ''}</span>
                {stop && <button type="button" onClick={stop}><Square size={13} />停止下载</button>}
              </div>
              <progress max={100} value={task.downloadProgress} aria-label={`${source}整包下载进度`} />
            </div>
          )}
          {task?.status === 'installing' && <p role="status">{source} · 正在核验安装包</p>}
          {task?.status === 'ready' && task.stagedFileName && (
            <>
              <p className="nu-verified" role="status">{source} · SHA-256 校验通过 · {task.stagedFileName}</p>
              {mobile && <p>{task.needsInstallPermission ? '请先在系统设置中允许安装未知来源应用，返回后再点安装，无需重下。' : '如系统提示，请允许安装未知来源应用。'}</p>}
              {install && (
                <button type="button" className="nu-primary" disabled={busy} onClick={install}>
                  <ArrowUpCircle size={16} />{mobile ? '立即覆盖安装新版 APK' : portableCleanup ? '立即启动新版并清理旧版' : '立即启动新版并退出当前版'}
                </button>
              )}
              {!mobile && reveal && <button type="button" disabled={busy} onClick={reveal}><FolderOpen size={14} />打开所在文件夹</button>}
            </>
          )}
          {task?.error && <p className="nu-error" role="alert">{source} · {task.error}</p>}
          <Channels update={update} stop={stop} openChannel={props.openChannel} openGithubRelease={props.openGithubRelease}
            relayVersion={props.relayVersion} openLegacy={props.openLegacy} copyGroup={props.copyGroup} />
        </div>
      )}
      {!task && mc?.error && <p className="nu-error" role="alert">{mc.error}</p>}
      {mc && <MirrorSettings {...props} mc={mc} guide={mode === 'free' && !webOnly} />}
    </section>
  );
}
