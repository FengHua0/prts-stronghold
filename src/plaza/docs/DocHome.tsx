import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowRight, ArrowUpRight, ChartNoAxesCombined, CircleHelp, Crosshair, Download, Globe,
  Layers3, Monitor, PackageOpen, PanelTop, ScanEye, ScanLine, ShieldAlert, ShieldCheck, Smartphone, Wifi,
} from 'lucide-react';
import { PRODUCT_BRAND } from '../../brand/productBrand';
import closure from '../assets/closure-chibi.webp';
import { chapters } from './content';
import type { Article } from './content/schema';
import { articles, docPath, startPath } from './manual';

const symptoms = [
  [Crosshair, '商店里的牌不亮框', '自选目标也没反应', '/docs/no-frame#check'],
  [ChartNoAxesCombined, '进局了，战报没数据', '回合不动，或一直在等待', '/docs/no-report'],
  [ScanLine, '有框，但位置偏了', '左框和商店框分开调', '/docs/offset'],
  [PanelTop, '找不到悬浮窗', '窗口消失、收球后没框', '/docs/overlay'],
  [ShieldAlert, 'VPN 和加速器冲突', '安卓抓包开不起来', '/docs/permissions#vpn'],
  [Wifi, '副屏扫码打不开', '连不上，或画面不更新', '/docs/companion#network'],
  [PackageOpen, '安卓提示安装冲突', '先保住战报，再换安装包', '/docs/update#android'],
  [ScanEye, '禁选没有同步', '核对盟约或手动补录', '/docs/guide#ban'],
] as const;
const devices = { windows: Monitor, android: Smartphone, lite: Layers3, web: Globe };
const starters = articles.filter(a => a.start);

export function Directory({ current }: { current?: Article }) {
  return <nav aria-label="手册目录" className="md-directory">
    {chapters.map((chapter, i) => <section key={chapter.title}>
      <h2><span>0{i + 1}</span>{chapter.title}</h2>
      {chapter.articles.map(article => (
        <a key={article.slug} href={docPath(article)} aria-current={article === current ? 'page' : undefined}>
          {article.short ?? article.title}
        </a>
      ))}
    </section>)}
  </nav>;
}

let welcomed = false;
export function DocHome({ download, help }: { download(): void; help: ReactNode }) {
  const [enter] = useState(!welcomed);
  useEffect(() => { welcomed = true; }, []);
  return <div className={`md-home${enter ? ' md-enter' : ''}`}>
    <div className="md-safety">
      <ShieldCheck size={17} /><span>请从项目公布的渠道下载。{PRODUCT_BRAND.shortName} 仅读取本机对局数据、按需识图，不修改游戏文件或内存。</span>
      <a href="/docs/privacy">数据与隐私<ArrowUpRight size={15} /></a>
    </div>
    <section className="md-welcome">
      <div>
        <small>明日方舟　/　卫戍协议：盟约</small>
        <h1>{PRODUCT_BRAND.name} <span>使用手册</span></h1>
        <p>从选版本、开第一局，到追牌和复盘战报。</p>
      </div>
      <div className="md-mascot">
        <span>博士，卡在哪一步了？</span><img src={closure} alt="可露希尔" width="160" height="160" />
      </div>
      <div className="md-actions">
        <a className="md-primary" href="/docs/choose">新手上路<ArrowRight size={16} /></a>
        <a href="/docs/trouble"><CircleHelp size={16} />常见问题</a>
        <button onClick={download}><Download size={16} />下载客户端</button>
      </div>
    </section>
    <div className="md-heading"><h2><span>01</span>你现在遇到了什么？</h2>
      <a href="/docs/trouble">全部问答<ArrowRight size={15} /></a></div>
    <div className="md-cards">
      {symptoms.map(([Icon, title, text, href], i) => (
        <a key={href} href={href} style={{ animationDelay: `${i * 20}ms` }}>
          <Icon size={21} /><span><strong>{title}</strong><small>{text}</small></span><ArrowRight size={15} />
        </a>
      ))}
    </div>
    <div className="md-heading"><h2><span>02</span>按设备快速开始</h2>
      <a href="/docs/choose#compare">版本对照<ArrowRight size={15} /></a></div>
    <div className="md-cards md-devices">
      {starters.map((a, i) => {
        const Icon = devices[a.start!];
        return <a key={a.slug} href={startPath(a)} style={{ animationDelay: `${i * 20}ms` }}>
          <Icon size={22} /><strong>{a.short ?? a.title}</strong><ArrowRight size={15} />
        </a>;
      })}
    </div>
    <div className="md-heading"><h2><span>03</span>全部手册</h2>{help}</div>
    <Directory />
  </div>;
}
