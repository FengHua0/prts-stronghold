# 趣味工具与客户端底壳维护

只依赖现有浏览器能力或已提供的桥接接口时，在 PC 完整版新增工具通常只需一个面板和一条注册记录。发包前再核对目标底壳的资源与接口。

## 1. 四端职责

| 客户端 | 业务入口 | 底壳负责 |
| --- | --- | --- |
| Windows 完整版 | `src/App.tsx`，含 05 趣味工具 | Electron 协议、窗口、存储、战报、抓包、OCR、HUD 和描框 |
| Windows Lite | `src/desktop/TelemetryApp.tsx`，无 05 | 同一 Electron 主线，按产品裁剪 |
| Android 完整版 | `src/mobile/MobileApp.tsx`，无 05 | WebView、系统权限、悬浮窗、本地 VPN、文件桥和 OCR |
| Android Lite | `src/mobile/TelemetryMobileApp.tsx`，无 05 | 同一 Android 主线，按产品裁剪 |

`src/main.tsx` 选入口，`products/<id>/product.json` 定品牌和资源。平台声明只过滤已挂载的工具列表，不能给 Lite、安卓、网页广场、HUD 或副屏自动增加入口。副屏只读已激活资源，不能替主界面触发热更选槽或健康确认。

## 2. 添加普通工具

在 `src/desktop/` 新建默认导出的 `CounterPanel.tsx`，样式沿用桌面主题变量。示例仅供开发，勿将演示项加入正式列表。

```tsx
import { useState } from 'react';
import { createFunToolStorage } from './funToolsRegistry';

const store = createFunToolStorage('counter');
export default function CounterPanel() {
  const [count, setCount] = useState(() => {
    const value = store.read('count:v1', 0);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  });
  const [saved, setSaved] = useState(true);
  return <>
    <button className="d-button" onClick={() => {
      setCount(count + 1);
      setSaved(store.write('count:v1', count + 1));
    }}>计数 {count}</button>
    {!saved && <span role="status">本次计数未保存</span>}
  </>;
}
```

在 `src/desktop/funToolsRegistry.ts` 从 `lucide-react` 导入 `Plus`，向 `FUN_TOOLS` 追加一项。无需修改主程序、路由或工具宿主。

```ts
{
  id: 'counter', name: '计数器', icon: Plus, order: 30,
  description: '记录当前计数。', enabled: true, platforms: ['desktop'],
  entry: lazyFunTool(() => import('./CounterPanel')),
}
```

## 3. 添加轻量小游戏

沿用上一条记录，换用独立 `id`、标题和图标，设置 `requiredCapabilities: ['canvas']`、`keepAliveInBackground: false`、`entry: lazyFunTool(() => import('./GamePanel'))`。`lazyFunTool` 包装 `React.lazy()`，重试时重建失败入口。静态导入大型引擎或在模块顶层开定时器会破坏按需加载。

```tsx
import { useEffect, useRef } from 'react';
import type { FunToolProps } from './funToolsRegistry';

export default function GamePanel({ reportError }: FunToolProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current!.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    let frame = 0;
    function draw(t: number) {
      try {
        ctx!.clearRect(0, 0, 320, 180);
        // 在这里更新和绘制游戏，渲染失败即停止调度。
        frame = requestAnimationFrame(draw);
      } catch (error) { reportError(error); }
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [reportError]);
  return <canvas ref={ref} width={320} height={180} />;
}
```

同一 effect 内配对释放 `clearInterval`、`clearTimeout`、监听器、`AbortController`、Worker、音源、`AudioContext` 和对象 URL。上下文只关闭自己创建的实例。切换主题时重新读取颜色，长任务分帧或交给 Worker。React 卸载只触发已有清理函数。

## 4. 注册与隔离

`FunToolDefinition` 的 `id` 唯一且长期稳定，`name`、`icon`、`description` 用于标签与完整标题。`enabled` 控制上下架，`platforms` 支持 `desktop | mobile | web`，按 `order` 升序，同序保持注册顺序。重复 ID 只显示首个匹配项。`entry` 接受组件或懒入口，组件可忽略不需要的 props。

`resolveFunTools(registry, env)` 先过滤，再判断 `requiredCapabilities` 和 `minShellVersion`。后者只认 `nativeVersion` 的三段数字，缺值、非法值和 `-pN` 均不放行。缺能力时仍可查看原因，面板代码不会执行。直接使用 `lazy()` 会缓存失败的 Promise，需重试加载时优先用 `lazyFunTool`。文件确实缺失或模块求值失败被浏览器缓存时，需要修复资源再重开。

`FunToolsView` 按 ID 分配 `Suspense` 和 `FunToolErrorBoundary`。默认切页、离开 05 或切入模拟器抽屉时卸载。仅 `keepAliveInBackground: true` 的已访问面板保持挂载，隐藏时 `active=false`，应暂停无用轮询。电台播放控制器由 `App` 持有，面板只负责交互。`StorageManagerPanel` 也被 `HotUpdateControl` 静态导入，构建时可能留在应用分包。它在 05 重进时复用概览缓存并重新查询，不保留待确认操作。已发往原生的请求不会因卸载自动取消。

边界隔离 React 渲染、生命周期和懒加载错误。事件回调、定时器、资源 `onError`、异步拒绝要局部处理或交给 `reportError`。同一渲染进程无法隔离死循环、内存耗尽或任意全局副作用。只加载随包可审查的代码，禁止工具接管全局异常、写其他工具配置或控制采集、浮层服务。

## 5. 复用能力

| 需求 | 做法 |
| --- | --- |
| 平台和版本 | `detectFunToolEnvironment()` 探测可用 API。声明最低版本时宿主读取 `electronAPI?.hotUpdate?.getState?.()` 或解析 `PRTSUpdate.getState()`。可选桥还需逐方法判断并处理拒绝 |
| 本地配置、音频和存档 | 小 JSON 用下一节助手。音频、图片和大存档用独立 IndexedDB 数据库，声明 `indexeddb`，处理打开失败、配额和事务中止 |
| 导入、导出 | 参考 `TacticalRadioPanel.tsx` 的 `RadioTransfer`，通过文件输入读取并校验，覆盖前确认，`Blob` 加下载链接导出，延后回收 URL。`electron-storage` 只提供现成目录管理操作，不提供任意文件访问 |
| 音频、画布 | 按需声明 `web-audio`、`canvas`，用户手势中创建或恢复音频上下文。探测可用仍要检查真实上下文和解码结果。电台本身使用 `Audio`，不因缺 Web Audio 禁用 |
| 对话框 | 用 `DesktopDialog` 的 `title`、`onClose`、`open`，保留取消和覆盖确认。保活工具隐藏时关闭模态框 |

## 6. 存档规范

`createFunToolStorage('counter')` 仅操作 `prts:fun-tool:counter:*`。`read(key, fallback)` 在缺键、损坏 JSON、无权限时返回默认值，解析成功后由工具校验结构。`write`、`remove`、`clear` 返回成功与否。键名带版本，迁移先写新值并验证，再考虑移除旧值。禁止 `localStorage.clear()`。

保留 `prts:tactical-radio:v1`、`prts:tactical-event-sfx:v1` 和 `prts_tactical_radio_db/tracks`。电台导入继续走 `tacticalRadio.ts` 的事务与失败恢复。不要在热更槽存用户文件，也不要改变产品 ID、来源或用户数据目录来解决缓存问题。

## 7. 双源热更

1. 开发线验证后交 `05` 审批。按目标产品、平台、原生版本锁定在线清单和基线提交。仅新增 PC 完整版工具时只针对 `stronghold/win`。先测测试通道，公开推送须由用户在 `05` 拍板。
2. 在干净目标版本构建 `npm run build`。用 `scripts/build-hot-patch.cjs` 的 `--product stronghold --platform win --native-versions <X.Y.Z> --patch <N>`，明确指定全新 `--url-base` 和 `--mirror-url-base`。可选 `--delta-base`，必须同时保留签名全包。签名材料仅按本机发布规范读取。
3. 对比底壳发布基线，用 `--include-assets` 逗号分隔补齐 `assets/{aistudio,avatars,battlefields,bgm,bonds,fonts,strategies}` 中所有新增和变更文件。每次都相对内置版累计，不能只对比上个补丁。检查 ZIP **≤24 MiB**（Worker 上传）、解压 **≤30 MiB**、**≤2000 项**，老壳另核实际限制。
4. 依 [双源发布 SOP](../.agents/skills/prts-kv-hotupdate/SKILL.md) 先上传杭州 OSS 镜像和 KV 主源，再合并 `uiByNative`，保留其他通道，顶层 `ui/data` 置空，同步 OSS 静态清单。核对直连边缘清单、两源实包长度和 SHA-256、签名、范围请求、重启确认及回退。公开说明只写已生效功能。

## 8. 是否需要换壳

| 可在目标壳热更 | 需要升级原生底壳或另行设计 |
| --- | --- |
| React、主题、同源 JS 分包、Canvas、现有桥能完成的操作 | 新 IPC、preload、文件系统权限、原生弹窗、独立窗口、系统快捷键 |
| 已有解析器支持的规则、体积合规的静态资源 | 新原生解析或采集能力、APK 权限、原生域名或 MIME 白名单、WebView CSP |
| 已有版本能力下的局部降级和开关 | 修改验签、协议或槽管理机制，突破包体限制且无法减量，升级运行时 |

## 9. 上线自检

- [ ] 首次进入、无工具、无桥、旧壳、存储拒绝和坏存档均可返回。重启后旧配置和存档可读。
- [ ] 注入渲染异常、分包失败和异步异常，重试后能恢复。切页、离开、再进入核对清理次数、电台播放、存储操作确认和概览刷新。
- [ ] 四主题 × 三字号检查双标签与十项以上长标题，键盘焦点和滚动可达。构建后确认首屏未预载游戏分包。
- [ ] 运行 `node --import tsx --test src/desktop/funToolsRegistry.test.ts`（单独列出，需 Electron）和 `npm test`。离屏测试使用真实 React、模拟存储与版本桥。上线前测目标壳离线启动、跨多版升级、回退、真实音频与 HUD、描框、抓包共存。

## 10. 公开前审查摘要

以下为源码核查，行号对应本次审查快照，Android 文件位于 `android/src/com/prts/stronghold/mobile/`。

| 主题 | 结论与依据 |
| --- | --- |
| 兼容与长期离线 | PC `main.cjs:1158` 和 Android `MainActivity.java:171` 启动检查。PC `hot-update.cjs:808,900`、Android `HotUpdateManager.java:240,574,699` 按产品、原生版本区间及 `uiByNative` 选包。先用本地可用槽，跨版可直接用全包。版本条件无法代替 IPC 探测 |
| 断网和完整性 | PC `hot-update.cjs:228,536,808,830,948`、Android `HotUpdateFiles.java:96,124,222,278` 和 `HotUpdateManager.java:574,609,735` 有限重试、续传、Ed25519 元数据验签、长度和 SHA-256 校验、独立目录解包后切换状态。PC 临时 JSON 重命名，Android 不支持原子移动时降级替换。增量失败回全包。下载完成后才发现摘要不符会拒收，不能假设自动换源 |
| 启动与回退 | PC `hot-update.cjs:320,1048,1052,1124`、Android `HotUpdateManager.java:336,365,417,453`，待确认槽和稳定槽未确认启动上限分别为 2、3 次。待确认槽另有 15 秒看门狗，崩溃可提前回退。`HotUpdateControl.tsx:173`、`MobileHotUpdateControl.tsx:150` 确认启动健康，无法证明后续每个懒分包可用 |
| 缓存和用户数据 | Vite 哈希分包、内置构建标识、版本下限和新槽树摘要控制复用，旧槽缺摘要可兼容。PC `main.cjs:191`、Android `HotUpdateManager.java:533` 缺资源时回内置，不叠加上个槽。`GuideWebView.java:184,237` 禁用缓存。切槽清理限于更新目录，正常同产品同来源保留配置、战报和音频，无法保证清数据、磁盘损坏或不兼容迁移后仍保留 |
| 协议和资源 | PC `main.cjs:191,215,389,399,408` 的 `prts://app/` 支持同源 GET，主窗口限制导航和 IPC 发送者。`preload.cjs:16,110` 只暴露指定接口。主协议及根 `index.html` 未见强制 CSP，建议后续评估收紧。Android `GuideWebView.java:47,227,234` 限本地脚本，图片允许 `data:`、`blob:`，媒体允许 `blob:`，图片、媒体、连接的远端限指定 API/CDN。未知 MIME 回落二进制，不依赖远程脚本、内联脚本或嵌入页面 |

**待主控复核**。`HotUpdateManager.java:671-700` 在校验平台、产品和 schema 前已赋值 `m`。若某源返回可解析但不匹配的清单，后续源全部失败，`m != null` 仍可能进入选包。条目仍须通过产品、版本和签名校验，但同产品跨平台错包可能被采纳。建议候选校验通过才赋给 `m`，补测错误平台后其余源离线。当前未见需要为普通本地工具修改 PC 更新引擎的阻断项。
