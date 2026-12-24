// 青逝痕 Tenkinoko 制作
import { useEffect, useRef, useState } from 'react';
import { CircleHelp, Copy, X } from 'lucide-react';
import { copyTextWithFallback } from './clipboard';
import { ESCAPE_PRIORITY, useEscapeLayer } from './escapeStack';
import { PLAZA_WEB_DEFAULT_ORIGIN } from './prtsEndpoints';
import './overlayHelp.css';

export const OVERLAY_MANUAL = [
  ['常见问题', '/docs/trouble#display'],
  ['商店没框', '/docs/no-frame#check'],
  ['电脑校准', '/docs/offset#windows'],
  ['安卓校准', '/docs/offset#android'],
  ['整窗黄边', '/docs/offset#border'],
] as const;

export function OverlayHelp({ android = false, settings = false }: { android?: boolean; settings?: boolean }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEscapeLayer(open, ESCAPE_PRIORITY.MODAL + 1, () => dialog.current!.close(), { allowMouseBack: true });
  useEffect(() => {
    if (open) dialog.current!.showModal();
  }, [open]);

  const copy = async (path: string) => {
    const url = PLAZA_WEB_DEFAULT_ORIGIN + path;
    setFeedback(await copyTextWithFallback(url) ? '已复制链接，可在浏览器中打开。' : `请手动复制：${url}`);
  };
  return <>
    <button type="button" className={`overlay-help-trigger${settings ? ' is-settings' : ''}`}
      aria-label={settings ? '常见问题与使用手册' : '画面开关与使用说明'} title="画面开关与使用说明"
      aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <CircleHelp size={15} aria-hidden />
      {settings && '常见问题与使用手册'}
    </button>
    {open && <dialog className="overlay-help" ref={dialog} aria-label="画面开关与使用说明"
      onClose={() => { setOpen(false); setFeedback(''); }}
      onClick={e => {
        e.stopPropagation();
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}>
      <div className="overlay-help-head">
        <strong>画面开关与使用说明</strong>
        <button type="button" aria-label="关闭说明" onClick={() => dialog.current!.close()}><X size={17} /></button>
      </div>
      <div className="overlay-help-body">
        <p><b>队友标记</b>　{android ? '抽屉或设置里的「队友标记」' : '悬浮顶栏的「左标」'}同时开关头像高亮和盟约层数。重新开启会恢复上次的左侧信息模式。</p>
        <p><b>商店描框</b>　只框出货架上命中的目标。点{android ? '「商店描框」' : '顶栏「描框」'}即可关闭，不会清空选牌。未选阵、没有目标或临时避让，都不会关掉开关。</p>
        {android && <p><b>收球后保留</b>　只在总开关开启时生效。「隐藏左栏」只影响本局，和关闭队友标记不同。</p>}
        <p><b>校准框位</b>　框已出现但位置不准时，{android ? '打开系统菜单' : '展开悬浮顶栏'}，点「校准框位」，只调整偏移的左框或商店框。</p>
        <p><b>整窗金边</b>　如果黄边连标题栏一起围住，可能是 Windows 窗口捕获安全提示，关商店描框不一定能消除。保持游戏运行，从 PRTS 顶栏菜单点「退出软件」，不要只最小化。等几秒再看，仍有黄边请检查 OBS、录屏或会议共享。</p>
        <div className="overlay-help-links" role="group" aria-label="复制使用手册链接">
          {OVERLAY_MANUAL.map(([label, path]) => <button type="button" key={path} title={`复制${label}链接`}
            onClick={() => void copy(path)}><Copy size={12} aria-hidden />{label}</button>)}
        </div>
        <div role="status">{feedback}</div>
      </div>
    </dialog>}
  </>;
}
