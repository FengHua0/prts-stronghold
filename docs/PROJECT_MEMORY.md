# PRTS Stronghold 项目决策与历史雷区记忆库（Project Memory）

> 定位：只记录经真实用户/真机踩坑证实的**模块级根因、已证伪死路与正确架构模式**。改动对应模块或向子代理派单前，必须先查对应章节并将禁令贴入工单。

---

## M1 · Android 悬浮窗、WebView、录屏（`MediaProjection`）与校准记忆

### 1.1 严禁把 `MediaProjection` 绑定为左框/商店框的常驻显示门禁
- **历史踩坑**：`OverlayVisibilityController` 设置 `requireVisualAnchorWhenIdle=true` + `safeDegradeOnAuthLost=true`，且 `CovenantScanService` 在 `standby` 态不关 `VirtualDisplay`/`ImageReader` 持续全屏抓帧。实测导致：① 未授权前左框完全不显示；② 锁定校准后共享不关，手机持续发烫且系统通知栏常驻「正在共享或录制屏幕」隐藏其他应用通知详情；③ 手动停共享立刻掉框；④ 正常棋盘因像素亮度误判卡死「待确认」。
- **涉事文件**：`android/.../OverlayVisibilityController.java`、`OverlayVisibilityRules.java`、`CovenantScanService.java`、`public/catalog/android-overlay-rules.json`。
- **正确模式**：协议抓包是局内/阶段/货架的权威真相源，**常态 0 录屏直驱显示左框与商店框**；`MediaProjection` 仅作为「盟约 OCR 扫图」等瞬时任务按需拉起，任务结束立即 `projection.stop()` 销毁 `VirtualDisplay` 与 `ImageReader`。
- **回合 OCR**：`GuideWebView.RoundBridge` 暂停不能只改状态，否则虚拟屏仍在推帧。先作废旧识别，再由 `CovenantScanService` 释放虚拟屏、经 `retireReader` 在读帧线程回收 `ImageReader` 并停止共享。Android 14+ 不能复用旧授权重建虚拟屏；仅用户点继续才重请授权。`RoundScanState` 分离授权请求和同步进度，拒绝可重试，同尺寸复用区域，尺寸变更重新框选。

### 1.2 严禁按 7 维精细像素（含 `rotation` / `top` / `bottom`）切分校准档案键
- **历史踩坑**：`OverlayCalibrationState.Screen.key()` 使用 `w/h/left/right/top/bottom/rotation`，导致玩家左右翻转横屏（`rotation=1↔3`）或系统栏/小白条波动 1px 即命中空档案，表现为「每一把都要重新校准、没有记忆」。
- **涉事文件** `android/.../OverlayCalibrationState.java`、`android/.../OverlayService.java`。
- **正确模式** 同一块屏按 `max(w,h)x min(w,h)` 复用档案，折叠屏内外屏按各自画布分档。迁移时优先保留已锁定或手动调整过的旧档案，同等条件下取 `last`，防止最后一次翻转生成的空档覆盖校准。`measureScreen()` 用 `Screen.sameLayout()` 单独判断旋转、挖孔和系统栏变化，避免同一档案下漏掉重排和取点中断。
- **默认对称挖孔与实值物理锁**：Android 无视觉实测时默认 `cutoutMode=-1` 必须保持**双侧对称** `max(cutoutLeft, cutoutRight, uw)`（匹配游戏异形屏适配且保证 180° 翻转零漂移，`cutoutMode=1` 保留为单侧选项）；锁定必须固化当时真实可见的物理 `{leftInset, rightInset, uiScale}`，严禁写空 `STANDARD/fit=0` 伪锁（旧档 `fit=0` 保留原始 `baseMargin/baseMode/baseUi` 延迟物化防竖屏改屏距撤销失真）；改屏距/模式/缩放同步解锁并记入分组撤销；点选校准只锁实际确认组、失败禁交旧草稿；商店绘制/探针/`OverlayFrameVisibility.evaluateShopAnchors` 必须单源共用 `lastShopX`/`shopPitch` 与 V3.1 价格位 `155`；公开诊断与原生 `ACTION_SEND` 分享统一从 `SceneDiagnostics` 白名单 `JSONObject` 直接输出，严禁夹带 `windows`/`leftChanges` 包名类名。

### 1.3 悬浮抽屉 WebView 严禁收起即 `removeView` 且漏配硬件加速与崩进程兜底
- **历史踩坑**：红魔 9 Pro+ 等机型上，未显式加 `FLAG_HARDWARE_ACCELERATED`，收起抽屉频繁 `removeView(panel)` 撕毁 Chromium `AwDrawFn` 且未对称 `onPause()/onResume()`，叠加悬浮窗 CSS `100dvh`，导致重展开常驻半透明空白，必须手动拖动/滑动才刷出画面；高压内存杀后台后若无 `onRenderProcessGone` 也会永久死白。
- **涉事文件**：`android/.../OverlayService.java`、`GuideWebView.java`、`src/mobile/mobile.css`、`src/mobile/telemetryMobile.css`。
- **正确模式**：统一带 `FLAG_HARDWARE_ACCELERATED`；对局内收起改为 `View.GONE` 保活 + `onPause/onResume` 对称（仅切出游戏/销毁才 `removeView`）；展开与撤遮罩后做受拖拽保护的原生 1px relayout 轻推 + Web 2-rAF 刷新；CSS 改为 `position: fixed; inset: 0; width: 100%; height: 100%`；补齐 `onRenderProcessGone` 安全重建。
- **冷开与热开**：`OverlayService` 仅抽屉传 `skipSplash=true`。首个有效视觉回调后才可热开立即同步，保留异步探测与超时恢复；遮罩、渲染进程丢失和 WebView 重建都要清就绪标记，否则展开事件可能早于新页面监听器。

### 1.4 无障碍事件驱动短时避让、商店同窗重绘与协议秒清离局
- **ROM 热配只保 HUD，不保截图**：`OverlayOcclusion.classifyWindowEvent` 将热配包或限定类名判成 `UNKNOWN` 会沿用上个 `GAME` 的截图资格。热配命中须先于通用临时窗特征返回 `COVERED`，由 `PrtsOcclusionAccessibilityService` 撤销排队和在途代次；仅原生游戏事件可恢复。
- **边界**：Android 11+ 的 `PrtsOcclusionAccessibilityService` 仅在用户主动开启后工作，仅订阅窗口状态变化，**严格分离 HUD 显隐（`away() == OTHER`）与截图资格（`canCapture() == GAME`）**；外部应用非全屏/小窗/分屏归为 `COVERED`（不粗暴撤掉 HUD，但立即 `reset()` 撤销采样资格与待执行任务，绝不对外部小窗截全屏，`OTHER -> COVERED` 不复活已藏 HUD）；`UNKNOWN` 降级协议显示不猜前台。禁止读窗口节点、模拟操作、保存上传帧或常驻后台轮询。三处隐私文案（`occlusion.xml`、`MainActivity.java`、`OcclusionSettings.tsx`）须与真实行为 100% 一致。
- **有界采样与位掩码**：点击（`+60/+420ms` + 冲突 `DECIDE` + `1400/2800ms` 双段有界尾探 + 本人 `selfBoardVersion` 落子复核）、阶段切换/疑似断流复核与有目标命中时的开店窗（`OPEN_MS` 10 帧上限 `10800ms`，同回合按 `(round, phase)` 区分 `special_prep -> prep`）共用单飞名额；API 30 间隔 `1050ms`，API 31+ `360ms`。`OverlayOcclusion` 用位掩码 `LEFT(1)/SHOP(2)/BOTH(3)/UNKNOWN(-1)` 分位独立双帧确认，`expire()` 超时时仅在 `!leftHidden()` 清 `SHOP` 位可靠 fail-open（弹窗 `BOTH` 保持 `CLOSED`），末帧见到货架或独立开店采样限频用 `earlier(openAt, ...)` 保留 deadline 内确认机会；零目标回合不启动开店窗。
- **硬遮挡恢复与超宽屏商店候选**：`OverlayOcclusion.complete()` 的 `review` 没有触摸尾探，`CLEAR → HARD_BOTH → CLEAR` 的裁决帧只够投第一张恢复票，裁决看到已隐藏位反转时按系统间隔补一次有界 `RESTORE`（不循环）。`20:9` 超宽屏两侧渐变装饰带非纯黑，`OverlayFrameVisibility.evaluateShopAnchors()` 严禁允许偏离自然/校准边距的 `right=0` 候选凭弱纹理单独自证或让无阶数免费青色块单独过关，须以 V3.1 右上价格 + 左上阶数 `keyed` / `LEVEL` 按钮 / 4 格强结构单候选独立自证。
- **左栏单源决策、描框单写源与阵容重置禁调 `PRTSScan.reset()`**：`OverlayService` 左栏挂载（先 `setVisibility(VISIBLE)` 再 `addOrUpdateOverlayWindow`）与顶栏按钮共用 `LeftDecision` 并经 `onWindowVisibilityChanged` 异步回写；`shopHighlight` 运行态仅由 `setShopHighlightEnabled` 写入（禁被排队中的旧目标快照 JSON 覆写）；移动端阵容重置**严禁调用会调 `BattleCaptureState.resetMatch()` 清战报的 `PRTSScan.reset()`**，且须用 `sessionFresh` 区分停抓重开未收新包的旧局、重置时停掉回合 OCR 并以 `ignoredScanId` 防旧扫描回灌。
- **左停靠与同窗重绘坑**：`OverlayFrameVisibility` 的 `no_hud` 严禁因 `exitBlocked=true`（左停靠）跳过（否则真实加载页/大厅会从 `BOTH` 退化漏藏左栏），须在 `occlusion()` 中结合 `centerDark < scrimCenterDarkMin` 与 `bareBoard()` 统一区分裸棋盘与暗幕结算/加载页；`WindowAttachmentRegistry.addOrUpdate()` 在同窗更新时返回 `false`，`refreshShopOverlay()` **严禁**以返回值门控 `invalidate()` 与 `lastShopRender`，否则买空单个目标槽位会残框冻结。普通回合结束横幅（`settlement_banner` / `notifyRoundFinish` / `settle`）仅停商店描框，**严禁**误隐左伴生栏；手动 `藏左` 跨阶段不自动洗回，横屏收球不隐藏商店描框，展开后必调 `onHudReady(true)`。
- **协议秒清离局与半关闭旧流**：`BattleCaptureState` 区分 `OverlayPresence { NORMAL, SUSPECT, EXITED }`——本人 `connState == 3`（不含 `2=断线中` 与淘汰观战）立即 `EXITED` 并触发待机自动收球（不覆写局内偏好，Web 按钮同步实际态）；`StrongholdVpnService` 最后一条活跃卫戍流收到客户端 FIN / 上游 EOF / 主动 FIN / 关闭时立即置 `SUSPECT` 暂隐（保留 `TCP_IDLE_MS=600s`、`TCP_CLOSING_MS=15s` 与 3 秒终局宽限及战报归档），**半关闭流（`isClosing()`）的后续尾包继续归档但严禁把 `SUSPECT` 复活为 `NORMAL`**。
- **服务状态**：结合 `Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES` 与 `AccessibilityManager` 区分「未开启 / 已授权但服务断开 / 运行中」，不得仅查内存 `connected != null`；静帧离线回放不能替代真机 ROM 小窗/外点分发、API 30/31 限频、安全区与功耗实测。

### 1.5 抽屉输入必须等系统窗口真正获焦
- **根因**：等网页 `focusin` 才申请悬浮窗焦点，立刻 `showSoftInput` 时窗口可能尚未获焦，第一次点击只挪动光标。
- **正确模式**：两款产品用 `useOverlayInputFocus` 捕获文本控件的 `pointerdown` / `touchstart`，保留 `focusin` 兜底。原生 `PanelImeState` 在窗口获焦后再请求 WebView 焦点和键盘，下一帧重试要核对请求代次与 WebView 实例。外点、失焦、键盘收起、抽屉收起或渲染重建必须取消待弹、还原 `FLAG_NOT_FOCUSABLE`，保留 1.3 的硬件加速与保活。

### 1.6 抽屉保活不等于后台轮询
- 首次展开才建 WebView，收起保留实例。`onPause()` 不保证停止 JS 定时器，须同时响应原生显隐和 `document.hidden`，包括入口的赛季目录、无线副屏和评论计时。复测展开、收起、再展开，核对活跃计时器与即时刷新。
- 硬件截图不能直接绘制到软件 Canvas；在工作线程复用硬件渲染目标，缩图后同步换算裁剪坐标。无损帧回放只能验分类，功耗、内存与 ROM 行为仍须真机测量。
- `AndroidOverlayGeometry.detectDetailBlueBar` 在 `v3_shop #31` 原图有 4 个左缘命中，960px 仅剩 2 个。弱边缘必须同时满足强标签和强暗底，不能全局放宽。回放须覆盖原图与实际缩图、内置与 JSON 规则，并用官图和负样本对照误杀。

- **收球与校准入口**　`legacyBall` 只控制形态。左框与商店框分别读取 `showLeftWhenCollapsed`、`showShopWhenCollapsed`，切换后按原生快照回显。未接受取点时保留抽屉菜单并把换行提示滚入可见区域。实景微调只保存所选组，长按一次按一次操作撤销。

### 1.7 启动前的 WebView 能力缺失
- 离屏复现过 `Array.prototype.at`、`Object.hasOwn` 或 `structuredClone` 缺失时模块在首屏前失败。重载同一资源无法恢复。由 `public/js/startup.js` 在模块前补齐用到的方法，`src/shared/clonePlainData.ts` 的 JSON 回退仅用于可序列化目录与阵容。不能用全局 JSON 替身处理媒体或集合，也不能把构建目标当作已测最低内核。

---

## M2 · PC 悬浮层、抓屏与视觉门控

### 2.1 严禁用 `BitBlt(desktopDC)` 拍到自身半透明浮层，也严禁加 `WDA_EXCLUDEFROMCAPTURE`
- **历史踩坑**：`electron/game-overlay.cjs` 用 `BitBlt` 抓整个桌面，直接把自身半透明左伴生条拍进 `boardWest` 亮度采样区，造成「亮起压暗棋盘 → 2 帧 miss 隐藏 → 隐藏露棋盘 → 2 帧重亮」的周期性狂闪（35 秒实录狂闪 7+ 次），且等待队友阶段因倒计时变暗/非青色横幅被误隐藏。
- **已证伪死路**：**严禁给 PRTS 浮层加 `setContentProtection(true)` / `WDA_EXCLUDEFROMCAPTURE`**——它会导致 OBS、NVIDIA ShadowPlay、粉丝录 Bug 视频与 `07` 宣发录屏完全拍不到 PRTS 浮层！
- **单窗口取帧**　`electron/native/window-capture.cpp` 用 WGC 绑定顶层 HWND 和 PID，`electron/window-frames.cs` 校验渲染子窗并裁出物理客户区。核对 DWM 可见边界和帧尺寸后再采样。WGC 失败只尝试限时、单任务的 `PrintWindow`，禁止退回整屏或剪桌面矩形。黑帧、旧帧、透明缺块和未到新帧不参与投票。持续不可用时清掉旧显示并重试。
- **坐标与生命周期**　同一轮的场景、黑边、左栏和货架共用一帧。移动窗口只改原点，尺寸、实例或渲染子窗变更时清掉旧锚点和取点草稿，保留手动锁档。物理像素测量后只投影一次，避免 2.10 宽高比边界经非整倍 DPI 舍入后重新选档。

### 2.2 长按不是遮挡，红色退出图标也不能单独排除弹窗
- **实录证据**：1080p 的干员/装置详情和 ESC 确认弹窗仍能命中红标；详情蓝条在数值前就结束，要求 `470..610` 全蓝会漏判。用 `ffmpeg` 取帧后先核实画面，不能按标注秒数直接判定真值。
- **确认时序**　鼠标按下只冻结自动学习并保护校准。`electron/game-overlay.cjs` 的 `CompanionGate` 对详情或弹窗首帧隐藏，恢复需连续两次放行。商店遇硬遮挡立即隐藏，保留已确认网格后一次有效货架采样就可能恢复。左标和商店须分开统计。保留详情蓝条、中央暗遮罩、交流面板与观战栏判定，规则与内置默认值同测。
- **缺红与闪框排查**　旧版缺红即判弹窗并停测货架，单调比例只会移动闪烁边界。`ExitEvidence` 在红色不足时核对退出字形内部亮笔画、边缘和独立时钟或头像等证据，平色块不可放行。零次通过无法推出零个红色像素，零次探测也不能证明没有商店。Android 的投屏与无障碍路径另见 M1.4。
- **分开识图与绘制**　旧版底部小窗或助手覆盖退出键就能拦两组框。新窗口源不含独立 HUD。`IsOccluded` 只决定绘制避让，`src/desktop/shopOverlayGeometry.ts` 对交叠矩形取并集，校准控件不裁切。未知透明度的分层窗不能仅凭外接矩形清屏。真实大窗触发避让时仅在本机显示程序名，诊断白名单不带标题、进程名、矩形或原图。
- **阶段广播横幅与左标分层**：PC 端「作战结束/完美作战」「回合开始/+资源」等中央白紫 `ON-AIR 123 FM` 横幅会命中 `SettlementBanner`，且 `observeRoundFinish` 原先全窗隐藏 1.25 秒；必须以独立 `Cover.Broadcast`（非暗黑详情 + 上下横贯紫边 `broadcastTop/broadcastBottom`）区分广播横幅与真实详情/弹窗——广播横幅仍立即停商店描框并冻结锚点，但不隐藏左侧信息栏（同时叠加真实详情或手动关闭时仍优先避让）。

### 2.3 局内显示与战报保留分开处理
- **历史踩坑**：结算仍有 R15/BOSS 数据，断线重连也会保留旧战报；仅看“有战报”或“正在监听”会让浮层复活。
- **正确模式**：终局、空报告、停抓先清空显示通道，保留复盘和校准。PC 重连等待期阻断迟到的左标与商店载荷，直至新战报到达；Android 在节流前观察快照、离局取消尾帧，显示用空快照，原战报仍可归档。普通回合 `settle` 不等同于整局 `end`。
- **多开时分查采集、选窗与内容**　`electron/prts_battle_core/windows_capture.py` 的 `resolve_capture_target` 按进程选采集源，`electron/game-overlay.cjs` 的 `DiscoverTarget` 另选可用窗口。先对照主窗 `Ctrl+Shift+F9` 增量和描框窗口，再查 `src/desktop/HudStripApp.tsx` 的有效局内报告与 `shopTargetStore.ts` 的商品命中。Worker 或 Npcap 运行、默认 R01 攻略都不能证明有本局数据。同时退出多个程序后恢复只能作为复测线索。

### 2.4 PC 加速器的回环连接不能按外网接口是否存在来剔除
- **根因与边界**：UU 本地转发和外网连接可同时属于游戏进程。只监听非回环地址会漏掉对局；无专用回环设备时也不能持续高频重开并拖累可用的 TUN。
- **正确模式**：仍按游戏进程所属连接匹配，普通接口优先打开，已枚举的 Npcap 回环设备允许无绑定地址。仅在有可用非回环接收器时对打开失败的回环地址退避 15 秒；只剩回环时立即重试。合成帧验证不能代替 UU / Clash 实机。

### 2.5 官服 90% 商店、自动缩放门槛、实值锁与黑边退出防抖
- V3_1 卡面阶数和价格分处左上与右上（`PriceOffsetV31 = 155`），置灰、快捷键及已购槽会改变亮度。新旧价格行须各自成排校验，严禁拿 V3.0 旧位 `93..117` 单判或混拼；`ShopAnchor` 命中配置基准允许 2 帧快启，偏离配置缩放/自然边距须连续 4 帧（已就绪改位 5 帧），但自然边距非详情冷启动下拥有独立成排价格证据的真实 `90%` 商店不得被 `!precise` 卡死。锁定坐标仍须验证商店存在；详情背后有货架时要检查最终遮挡掩码；详情蓝条右端不能只按 100% 取样。
- **五槽空位回归**　`electron/game-overlay.cjs` 的 `ScoreShopUi` 固定检查末四格时，五槽灰价、仅第 1、2、5 格有商品的画面只计到两格，过不了三格门槛。调价格横坐标或缩放无法补回漏查的首格。回归须按实际 4 / 5 / 6 槽覆盖首尾与中间已购空位，排除「升级」格，独立断言货架识别、目标命中和最终绘制，不能只降门槛。
- **锁定实值基准与黑边防抖**：PC 锁定必须固化真实可见物理 `{left, right, uiScale}`（兼读旧 `'standard'`），重校准覆盖旧 `pin`，仅锁定实际确认组，入口显式区分 `已锁 / 仅左锁 / 仅店锁 / 自动`；`TryTrimPcBlackBars` 用 `TrimGate` 保持 2 帧进、3 帧出防抖防 16:10/21:9 隐形切档；`game-overlay-diagnostic` 输出与渲染同口径的有效缩放。

### 2.6 禁选 OCR 的预览和复核必须来自同一窗口
- `electron/main.cjs` 向 `electron/covenant-ocr.cjs` 注入窗口取帧接口。旧版复核失败后枚举全窗会阻塞手动请求，整屏截图还会混入 HUD。生产路径不得再次枚举窗口、隐藏 HUD 或回退桌面。自动扫描无帧时保持未知，手动可在主窗聚焦时取游戏帧，另保留剪贴板入口。
- `electron/window-frames.cjs` 的一次性本机管道只传有尺寸上限的 BGRA 数据，校验接收进程和窗口代次。识别完成时再次核对来源，切实例、重启监听、取消后丢弃迟到结果。禁止把原始像素塞进常规状态流、日志或诊断。
- `electron/covenant-ocr.cjs` 清除时先废弃旧请求并停止未完成的识别，立即释放忙标记。仅当前请求可在结束时释放自己的锁，避免清除后第一次重扫丢失或旧任务放开新锁。
- **游戏窗口整圈黄边**　`electron/native/window-capture.cpp` 用顶层窗口启动 WGC，系统可把标题栏一起框住。先核对自动禁选预览、左标、商店和校准的取帧需求。自建窗复现过 `electron/window-frames.cs` 空闲超过 3 秒关闭、5 秒间隔的 OCR 再次打开。不要用坐标微调、清空校准或隐藏 HUD 处理系统捕获提示。

---

## M3 · Android 本地 VPN 抓包栈与实时快照推送

### 3.1 严禁对存活的 443/HTTPS 长连接按短空闲超时砸 `TCP RST` 或放任双网出口 IP 跳变
- **历史踩坑**：`StrongholdVpnService` 拦截 `0.0.0.0/0`（含明日方舟全部 443 登录/认证/SDK 长连接）走手写 Java TCP 栈，存在：① `TCP_IDLE_MS=180s` 超时直接向客户端砸 `TCP RST`；② 未通过 `activePhysicalNet.bindSocket(socket)` 固定出口物理网，红魔双网加速/切网时出口 IP 抖动触发鹰角「登录认证已失败，请重新登录」；③ 缺 `WSCALE` 与 `TreeMap` `(a,b)->a-b` 32 位序号回绕风险。
- **涉事文件**：`android/.../StrongholdVpnService.java`、`PacketCodec.java`。
- **正确模式**：启用 `SO_KEEPALIVE`，健康连接空闲 `>= 600s` 才发 `FIN | ACK`，重新起算关闭等待时间，避免立刻回收后把对端 ACK 当孤立段复位。启动按物理网快照选出口，副网 `onAvailable` 只登记、不抢占；主网 `onLost` 才重选。TCP/UDP 均先 `protect()` 再 `bindSocket()`，绑定失败保留受保护的直连。
- **协议边界**：复用 `ParsedPacket` 时逐包重置 SYN 选项，区分未提供 `WSCALE` 和 shift 为 0；双方 SYN 窗口都不缩放，后续按各自方向换算。乱序段先限接收窗再比较序号，排除半圈歧义；拒绝截断包和未重组的 IPv4 分片，不能把半包当整包确认。回归见 `android/tests/.../VpnTransportTest.java`，JVM 选网策略测试不能替代真机出口验证。
- **TUN 空闲**：`StrongholdVpnService.runTunReader` 不受反应堆 `Selector` 约束，不能非阻塞空读后直接重试。读写共用 TUN，保留非阻塞写端；读端 `Os.poll` 同时等待 TUN 和取消管道，关停关闭管道写端唤醒，空读另做短退避。不要只靠跨线程关闭 TUN 中断阻塞读。
- **长期备选**：若极端兼容问题仍存在，再评估 Apache-2.0/BSD 成熟用户态栈如 `lwIP`/`smoltcp`；`zdtun` 为 GPLv3，不可直接闭源合入。

### 3.2 备战帧更新 `pieceIds` 必须无条件触发浮层快照推送
- **历史踩坑**：买到第 2 只同干员（如烈夏）后商店第 3 只未亮「差1追金」。`updateShopLevels` 旧逻辑未检测 `pieceIds` 变化，`runtime` 仅更新棋子时可能漏推。`preparation` 虽丢弃返回值，但 `shouldPushOverlay` 初值为 `true`，仅凭此不能断定实局漏推；还须核对自席、货架和持有量。
- **涉事文件**：`android/.../BattleCaptureState.java`。
- **正确模式**：按有效席位比较棋子实例与棋子 ID（含卖空），变化时标脏，备战帧保留 `|=`，与货架变化一起推送。只在明确单人模式下用 1P 兜底，多人局不能凭首个 306 认自席。验证要看浮层入口收到的版本，不能只手动构造快照。
- **高频包**：`BattleCaptureState.jsonForLivePoll` 由桥和 LAN 共用，业务版本或运行状态变化立刻失效，只有计数变动才限频，完整导出不走该缓存。`OverlayService` 节流前先观察轻量帧，放行后才汇总快照；换回合、换阶段、停抓、离局及己方棋子或货架变化必须立即发送并取消旧尾帧，取抓包锁时不得持节流锁。
- **重开与重置**：停抓后的 `BattleCaptureState` 保留战报；不能用 `running`、旧回合、窗口可见性或半关闭流尾包判定新会话已进局。实时 JSON 的 `sessionFresh` 由活跃协议流恢复，首个重复 310 也要刷新缓存。`src/mobile/mobileCaptureMatch.ts` 统一重置与同步口径；`MobileApp.tsx` 重置仅停回合 OCR，不调会清战报的 `PRTSScan.reset()`。`RoundSync.tsx` 不能让异步旧识别或旧丝带末回合覆盖协议及重置后的跟打。

### 3.3 出怪预告、飞行提醒与手动滚动分别按目标波次和当前回合驱动
- **涉事文件**：`src/desktop/HudStripApp.tsx`、`src/shared/flyingEnemies.json`、`android/.../BattleCaptureState.java`、`OverlayService.java`、`src/mobile/MobileCapturePanel.tsx`。
- **约束**：备战可能预告本波，开战后通常预告下一波。不能按名字猜飞行、固定加一或跳过地面波搜索后面的飞行敌人。桌面与 APK 共用解包 `motion=FLY` 和卫戍敌人表的交集；关闭只认 `matchKey:预告波次`，不能按整局静音。赏金/额外出怪（306 `prep_extras` 及负 `action` / `actionIndex < 0`）保留在战报「额外出怪」展示，**严禁**混入公共预告聚合与正常波次防空预警，须在合并同 ID 数量前按来源过滤，且仅含赏金的波次须占位防提前跳报下一波。
- **验证**：抓包轮询会替换整个波次数组。列表只在当前回合可定位、回合改变、抽屉展开或主动同步时滚动自身；用连续两波飞行、同波刷新、离局重开、手动翻阅后刷新与重展开分别核对。
- **窄屏字号**：分片字体加载会改变敌人标签的换行数。首次定位后只在滚动位置未变时随字体就绪纠偏，避免把手动翻阅的列表拉回原处。
- **缺口与来源**　主窗「完整列表」要清除旧单回合与实战来源。用已收到的普通波次统计缺口，单独补入的首领不能证明普通预告已经到齐。首领回合来自玩法或本局显式数据。按怪汇总时额外出怪仍单列，单列和双列都要核对标签宽度。

### 3.4 空盟约和历史首领结果必须核对回合
- **移位是局部更新**　一次离线回放中，备战的 21 条非空 `328` 仅含 1 至 4 项。有部署时只能按本局、同轮、同席的盟约 ID 覆盖已提及项，显式零值须传至合并层。若先过滤全零，就无法撤销旧值。后来的全量快照可以降层，不能用历史峰值补实时值。跨轮剔除临时层，旧席提示要随基准刷新，即使两轮数字相同。
- `328` 帧仍有部署时，空盟约只保留同回合有效值；部署数与场上位置均为空时允许清空。R15 隐藏备战不能把 R14 击破结果当成本轮首领状态，手动战况复盘仍可查看历史数据。
- `BattleCaptureState.BossFrames.noteProgress` 可能先见击败记录、后收零序号满血尾帧。首次正伤害必须初始化计时起点，不能用纪元毫秒当战斗时长。`buildBossSnapshot` 下界看最终采用的来源，不能因同席有少量上行就把官方榜或里程碑标成精确值。

### 3.5 游戏白名单应按实际加入结果判定
- `StrongholdVpnService.java` 查到游戏后，系统仍可能拒绝加入该应用。隔离测试复现过全部失败后继续请求建立通道，导致作用范围无法保证。逐一尝试所有渠道，成功数为零就停止，包括用户主动接管的情况。`VpnPermissionActivity.java` 重建后等原授权结果，拒绝后允许主动重试。

---

## M4 · 四端商店描框与追踪口径

### 4.1 追金与「盯场上未精锐」四端口径必须同源，禁止仅对 Lite 或仅对目标列表生效
- **历史踩坑**：`src/desktop/shopTargetStore.ts` 把任意未禁对子 `ownedNormal >= 2` 自动追金限制在 `productMode === 'telemetry'`，导致 PC 完整版不对目标列表外的对子亮追金框；「盯场上未精锐」此前仅是 PC 端手动一次性按钮，安卓缺失且非默认实时动态盯梢。
- **正确模式**：「盯场上未精锐」作为四端统一持久化动态开关（默认开启，买进自动盯、升金/卖出自动退）；「差 1 追金」开启时，任何未禁、非 `hold`、未精锐且 `ownedNormal >= 2` 的干员在四端一律触发追金高亮。

---

### 4.2 局内误扫和同局补包都可能让描框消失

- **现场证据**　商店卡片上的盟约词能被 OCR 读出。玩家误扫后，已确认禁选被部分文字覆盖，目标列表随之变化。另有同局补包使愿望单键改变、左标被清空且因内容去重未重发的独立复现。
- **复测方法**　先确认本局本人货架和待画目标，再看场景判定、遮挡、定位、渲染回执。扫描应核对同一帧的页面结构和请求代次。本人确认空、字段缺失和局部信息分开处理。绘制会话与愿望单存储键分离，换实例时只允许新快照恢复绘制。详见 [B13-6](WORK_PLAN.md#b13-332)。

### 4.3 超宽屏与购买后稀疏货架

- **复现**　屏幕对角线不足以推断横向安全区。左侧头像和底部商店可以分别贴边或居中。仅剩首尾两张且空位没有纹理时，首轮即使已锁定也会因证据变弱而失去描框。
- **回归**　用同一序列验证满槽、仅余一两件、补满、关店及重开。只有旧定位及同格控件证据仍成立时才可沿用定位。新开商店、已关店或控件缺失分别验证。切换一组的边距和重置不能影响另一组。见 [B13-7](WORK_PLAN.md#b13-332-r2)。

<a id="overlay-r4"></a>

### 4.4 四端描框的维护边界

- **已验基线**　见 [R4 交接](CLIENT_332_R4_HANDOFF.md)。`npm run check:overlay` 只读对照 `dc747eb` 与工作区、暂存区。19 个核心文件包含桌面单窗取帧、物理坐标拟合、安卓几何/可见性、遮挡与校准状态、三份可热读规则。改动核心返回 1，缺少 Git 历史等无法核对返回 2。13 个共享入口列出复核提示，避免把整个 `OverlayService.java` 或界面冻结。普通 `npm test` 先提示差异，仍会跑完测试。此检查不进入客户端，不替代对新增调用和动态规则的审查。
- **业务接入**　数据变化更新现有席位快照。OCR/禁选的取消、空值、迟到结果不得清除本局目标或校准档。用户选牌与自动推断分开。框位和显隐分开。收球保留、常设开关与本局隐藏分开。校准交互只编辑本组草稿，确认只落本组，取消不保存。禁止为资金、战报、盟约或样式增加取帧循环、改识别阈值或重置锁档。
- **发生差异时**　先看任务开始前已有的改动，勿覆盖他人工作。核查 M1、M2、M4 以及活跃更新槽。只在确需改底层时单列变更、对照正反例、跑自动化与目标设备回归，记录结果后再决定是否更新检查基线。新增路径或绕过原入口的调用不在固定清单内，仍需查阅差异。

## M5 · 热更规则 JSON 与底壳默认值同步

### 5.1 改原生可见性/门控默认行为时，必须同步更新内置与云端 `catalog/*.json`
- **历史踩坑**：仅修改 `OverlayVisibilityRules.java` 默认值而漏改 `public/catalog/android-overlay-rules.json`，会导致加载 JSON 时旧字段（如 `requireVisualAnchorWhenIdle: true`）把新行为静默覆写回老逻辑。
- **正确模式**：Java/Electron 规则默认值、`public/catalog/*.json` 及关联单测必须同批修改并验证生效来源。
- **清单校验顺序（Android）**：`HotUpdateManager.check()` 拉取多源清单时，必须先用局部 `parsed` 完成 `schemaVersion/product/platform` 校验后再赋值给 `m`，严禁校验前提前写入 `m`（否则后续备用源全部网络失败时会误用前面未过校验的错误平台清单）。

### 5.2 安卓网页副屏主机只读已激活的网页资源
- **边界**：`LanHostServer` 只为本地私网提供网页，优先 `currentSlot()` + `HotUpdateFiles.child`，再回退 APK `assets/` 根目录。不要为副屏打开 `openUiAsset("index.html")`，以免代替主机激活待更新版本或登记启动尝试；不要另打第二份网页。静态资源按路径与类型白名单开放，不提供 `product.json`。
- **正确模式**：`/companion?pin=…` 与广场共用路径，局域网页必须注入 `__PRTS_LAN_WEB__`，否则会误标为跨网加密并隐藏换码输入。`WebCompanionApp` 可直接请求带配对码的 `/api/v1/state`，不要求先调用 `/pair`。以 `PRTSLanHost.getState()` 返回的 `webCompanion` 判断能力，旧壳没有该能力时不生成二维码。App 不再作为接收端，保留 `MobileSecondScreen` 和网页断开确认。

### 5.3 常驻抓包不能只在 VPN 启动时加载协议词表
- `HotUpdateManager` 手动应用、首文档激活及回滚均可能在同一抓包会话发生。目录变化只投递串行任务；`StrongholdEnemyCatalog` 在执行时读取当前槽，代次推进后先释放词表锁再通知 `BattleCaptureState`，避免旧槽回灌和快照反向锁序。

### 5.4 Windows 热更槽写回失败时仍须能启动
- **首次可操作**　静态启动页在 React 提交首帧时交接。桌面两版不在主窗口显示时重启动画。验证需用实际按钮命中和首击后的状态变化，不能只测元素挂载。Lite 在战报目录加载结束后读取生涯，包括目录读取失败的情况。
- 在 `electron/hot-update.cjs` 中，尝试次数写回失败曾让两个产品都无法创建主窗。激活前先写入，失败时本次退回内置界面并提示，保留旧文件。不要绕过失败次数强行启用更新，也不要循环写只读文件。复测旧槽、活跃槽、待激活槽各自的只读与可写对照。

---

### 5.5 同号底壳、安卓增量基线与回退

- `electron/hot-update.cjs` 和 `HotUpdateManager.java` 对本地槽校验底壳版本与 `builtinBuildId`。线上按产品、平台、通道和底壳版本选包。R1–R4 及两套 APK 证书同为 3.3.2，不能靠版本码、签名或批次名分流。旧桥无方法时隐藏对应入口，原生契约不兼容时升级底壳。UI 回退不会撤销独立的 `activeData`，数据纠错要单独验证。
- 首次增量用实际内置文件相对路径。APK 的四份业务词表在 `assets/` 根层，网页构建目录里在 `catalog/`。直接拿网页目录做首次增量基线会误判可复用，复原失败后又下载整个界面包。用 APK 实际同路径文件或已验的基线 ZIP，桌面用 ASAR 中的 `dist/`。每次都保留可独立安装的完整界面包，七类默认排除资源从底壳起累计补齐。
- 每次正式升级都从真实对外下载包核对应用 ID、版本码、签名证书与轮换记录。同版本的公司包、公开包可能异签。不得仅凭历史文档、本地同名文件或签名配置判断覆盖安装。安卓应用签名与热更签名是两套独立信任关系。
- `android/src/com/prts/stronghold/mobile/` 严禁显式编写同包 `import com.prts.stronghold.mobile.*`（`scripts/build-android.ps1` 构建 Lite 时仅改写首行 `package` 声明，显式同包 `import` 会直接导致 Lite 编译失败，`69e41b0`）。
- **测试期发过 `pN` 的同大版本号严禁回绕到 `p1`**：同一 `nativeVersion` 在测试阶段发过 `<ver>-pN` 后，正式发版后的首枚热更补丁号必须从 `<ver>-p(N+1)` 起步并配全新 URL 路径（同时防 `immutable` 旧路径缓存冲突），否则已安装测试补丁的机器会因 `p1 < pN` 判为最新而吃不到止血热更（`3.25.0` 曾因测试发过 `p3` 后回绕 `p1` 导致测试机漏接，后抬至 `3.25.0-p4` 补齐）。

### 5.6 Mirror酱 票据 GET 可能已计次，不能按普通热更资源重试
- Electron 45.3.1 的 `net.fetch` 在手动 302 时会先命中票据再报 `Redirect was cancelled`。`electron/main.cjs` 注入 `electron/electron-manual-fetch.cjs`，手动跳转每跳直接用一次 `net.request`，禁止先 `fetch` 再补发、自动跟随或把票据交给热更多源重试。`electron/mirrorchyan.cjs` 和 `electron/hot-update.cjs` 分别校验下一跳；只有明确的过期响应按既有规则刷票一次。
- Windows 两版只在 preload 明示 `mirrorChyanSafeRedirect === true` 时传直下回调，旧壳保留网页和已验包操作。`tests/electron-manual-fetch.test.cjs` 必须用真实 Electron 对本地服务核对每跳次数、取消和续传，不能用 Node `fetch` 代替。

## M6 · 长会话与大媒体防卡死（24 MiB 内联红线）

### 6.1 严守 Antigravity 单请求 24 MiB 媒体内联预算，禁直读大视频/原图连看
- **历史踩坑**：历史会话中每次 `read_file` 看图与用户上传图片都会在后续每轮全量重放，原始图片累计超过 `17–18 MiB`（内联编码后超 `24 MiB`）会报 `request inline media budget exceeded` 永久锁死会话；直接 `read_file` 几十 MB `.mp4` 或在 400–500 轮 / 20 万 token 边缘反复硬试“继续”也会触发超时断连。
- **正确模式**：
  - 大 `.mp4` 录屏必先用 `ffmpeg` 抽关键帧/低码率切片到仓外 `scratch/`，严禁直接 `read_file` 原视频；
  - 禁止连续 `read_file` `1 MB+` 原图或 `image-generator` 原稿；看图前先压成 `≤ 1280px` / `≤ 250 KB` JPG，同批 `≥ 2` 张图必先拼成 `1` 张编号网格图仅 `read_file` `1` 次；
  - 抠图/透明通道/白边/安全区等机械验收先跑 Python 像素断言再抽看 `1` 张拼图；多轮生图与大批量盲测截图隔离给子代理或独立短会话；
  - 逼近 400–500 轮 / 20 万 token、累计看图超 15–20 张或报 `request inline media budget exceeded` 时，严禁原线程硬试“继续”，立即从报错前最近正常节点以纯文本摘要 Fork 或凭 `docs/WORK_PLAN.md` 新开上下文接力。

## M7 · 桌面 HUD 多屏记忆、趣味工具扩展与电台状态机

- **HUD 多屏与 DPI 位置记忆（`electron/hud-overlay.cjs`）**：隐藏 HUD 应复用窗口（`hide()/showInactive()`）且不再因 4 秒内开关或跨屏清空位置偏好；按拓扑键 `placementsByLayout`（最多 12 套，支持负坐标与 DPI 相对锚点）独立存储单屏/多屏偏好，拔屏回退绝不覆写原多屏记录；Windows 用 `will-move` + `moved` 配对识别真实手动拖动，并挂 `WM_EXITSIZEMOVE`（`0x0232`）与超时自愈防止取消拖拽导致 `manualMove` 卡死。
- **趣味工具扩展与异常隔离（`src/desktop/funToolsRegistry.ts`、`FunToolsView.tsx`、`FunToolErrorBoundary.tsx`）**：新增本地小工具/小游戏统一在 `FUN_TOOLS` 声明并 `lazyFunTool` 分包；默认 `keepAliveInBackground: false` 切走即卸载释资源（仅战术电台保活），每个工具独立 `ErrorBoundary` 隔离防牵连主程序与抓包/HUD。
- `src/desktop/tacticalRadio.ts` 先提交音频再写配置会在配额不足时丢掉旧曲库。替换前保留两份配置原串，在同一活动 IndexedDB 事务内同步写配置，失败立即中止并恢复旧值。外部中止时挂起请求也会冒泡 `AbortError`，不要重复 `abort()`。用 Electron 实际数据库复验两次配置写入失败和异步中止。
- `advanceRadioRuntimeState` 的单次播放身份（含 `01` 阶段底曲与 `03` 干员专属处决曲逐槽 `'once'` 完成键 `completedOnceKeys`）只取局次、回合、槽位/干员与曲目，不纳入 `mode_id`；`03` 槽位单次播完后通过 `canPlayOperator` 释放锁定并自然回落，且兼容迁移旧版全局 `playbackMode`。
