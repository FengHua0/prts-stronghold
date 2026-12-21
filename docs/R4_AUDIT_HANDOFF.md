# R4 交接审计与真机验收清单（临时文档，修完可删）

> 本文是 2026-12-14 的历史审计。2026-12-21 的 3.3.2 R4 以 [四端接续与验收回执](CLIENT_332_R4_HANDOFF.md) 为准。请勿用历史包名或证书记录代替已发布安装包的核验。

> - **交接时间**：2026-12-14 09:52
> - **审计范围**：上次 Neon 停手点 `d7405c6` → `gpt-6.3-astra` 终提交 `1180a58`（共 7 笔提交、75 文件、+7692 / -1289）
> - **用途**：供公司电脑执行「上班」后直接接续真机验收、缺陷修复与高危提交深审；全部闭环合入并封版后删除本文件。

---

## 1. 提交区间与台账差异

| Commit | 时间 | 摘要 | 规模 |
|---|---|---|---|
| `3bc27ed` | 12-13 22:02 | 四端分区锚点与校准防呆、同轮盟约保真及签名热更连续失败回退 | 53 文件 (+6140/-831) |
| `89e2891` | 12-13 22:04 | 复用实时取点人数与赛季盟约简称，移除重复桥接和静态表 | 2 文件 (+7/-43) |
| `757553f` | 12-13 22:55 | 切窗短断续接同局战报、持久化编号并隔离浮窗收起与退出 | 20 文件 (+341/-92) |
| `4b8b5e9` | 12-14 00:26 | 四端共用局部纹理与结算避让，抽屉空白自愈并隔离换阵视图 | 17 文件 (+604/-68) |
| `03c71e1` | 12-14 01:35 | 保留准备阶段左标，加固安卓采集恢复、双框校准与商店识别 | 18 文件 (+457/-81) |
| `f9a05ab` | 12-14 03:00 | 修复停帧撤框与校准回弹，独立校验准备阶段时钟 | 12 文件 (+65/-22) |
| `1180a58` | 12-14 03:47 | 两点校准全屏接管触摸，按商店角点回填并返回原面板 | 11 文件 (+562/-636) |

- **越界核验**：7 笔提交均未改动 `src/plaza/`、`cloudflare/`、`AGENTS.md`、`README.md`、`docs/HANDOFF.md`、`.github/`，无硬编码单一产品名。
- **05 发布总闸台账偏差**：
  1. 05 仅登记了 `03c71e1 / f9a05ab / 1180a58`，漏列同轮打入 R4 包的 `3bc27ed`、`89e2891`、`757553f`、`4b8b5e9`（及 `d7405c6`）。
  2. 05 此前已按用户决策锁定下一正式版号为 **`v3.2.6`**，而 6.3 按 **`v3.2.7 LTS R4`** 打包并登记；正式封版前需统一版号。
- **版本码与安装注意**：当前 `products/stronghold/product.json` `versionCode=34`、`products/telemetry/product.json` `versionCode=13`，均高于线上公开 `v3.2.5`（`22` / `1`）可直接覆盖安装；但若测试机仍装着 `12-11` 旧内测 `PRTS-Stronghold-3.2.5-Android.apk`（`versionCode=325`）会触发系统降级拦截。
- **验证边界**：R4（`1180a58`）全程离线未做任何真机测试；校准面板实际只有「左框 / 商店框」页签（无「常规 / 两倍速」模式），6.3 报告中的“常速 / 两倍速”仅为脚本模拟回传频率。

---

## 2. 源码实锤风险清单（按严重度）

### P0（阻塞封版）

1. **`PickLayer` 在 API 26–29 首帧取消，在 API 30–35 弹系统栏遮挡「卡槽末格右下角」**（`1180a58`）
   - **位置**：`android/src/com/prts/stronghold/mobile/OverlayService.java:2147-2155, 3774-3781, 3876-3881, 3906-3915`；`OverlayPointPick.java:82-94`；`AndroidOverlayGeometry.java:939-941`
   - **根因**：
     - `coversScreen()` 要求 `x==0 && y==0 && w==screenW && h==screenH` 零容差，而 `applyFullscreenCutoutMode()` 仅在 `API>=30` 设 `setFitInsetsTypes(0)` 且未设 `FLAG_LAYOUT_NO_LIMITS`，Android 8–10（`minSdk=26`）及部分异形/折叠/分屏首帧 `onDraw()` 即触发 `lost()` 报「取点已中断」。
     - `PickLayer` 取焦点但未隐藏系统栏（`WindowInsetsController.hide(systemBars())` + `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`）且未设 `setSystemGestureExclusionRects`，会顶起顶部状态栏和底部导航栏/小白条压住商店底边（距屏底仅 `~11px`），点末槽右下角易失焦中断；躲开小白条则极易超过 `maxError = 15*scale+1`（1080p@3x 约 `5.3dp`）被拒报「卡槽高度不符」。
     - 取消了「确认」键，第 2 点后 550ms 自动提交返回，来不及确认预览网格。

### P1（高危回归 / 崩溃竞态 / 主线程阻塞）

2. **PC `handleRendererGone({ reloadInProcess: true })` 抢跑破坏双级无沙盒/安全 GPU 自愈**（`3bc27ed`）
   - **位置**：`electron/main.cjs:1214-1253`；`electron/hot-update.cjs:1118-1127`；`tests/hot-update.test.cjs:1178-1183`
   - **根因**：`main.cjs:1214` 排在 `resolveRenderProcessGoneAction()` 之前；健康 `stable` 热更在启动期遇 GPU/沙盒崩溃时，前 6 次崩溃被原地无退避 `loadURL` 吃掉并把 `activeUi` → `previousUi` 全部误回退至 `builtin`，第 7 次才允许走 `relaunch-no-sandbox` / `relaunch-safe-gpu`。单测漏传 `{ reloadInProcess: true }` 掩盖了问题。

3. **安卓 `CovenantScanService` 跨线程 `stopActive()` 与同步 `ImageReader.close()` 竞态**（`3bc27ed`, `03c71e1`）
   - **位置**：`GuideWebView.java:519-521`；`CovenantScanService.java:136-139, 448-459, 471, 1171`
   - **根因**：JS 桥 `stopScreenShare()` 在 WebView 后台线程直调 `stopActive()` 并发读写非 volatile `display`；`resize()`/`release()` 中的 `closeReader()` 仍同步调用 `old.close()`（未像 `watchFrames` 清回调并 post 到 `workerHandler`），与 worker 读 `ByteBuffer` 存在崩溃竞态。

4. **Android 15（`targetSdkVersion=35`）`PickLayer` 返回键取消失效**（`1180a58`）
   - **位置**：`OverlayService.java:3900-3904`；`android/AndroidManifest.template.xml:3`
   - **根因**：未注册 `OnBackInvokedCallback`，预测性返回手势不走 `dispatchKeyEvent(KEYCODE_BACK)`（当前靠「取消」按钮与 30s 超时兜底）。

5. **安卓 `evaluateClock()` 脏状态误藏左框 + `ownCombatSelector()` 挖孔偏移漏算**（`3bc27ed`, `03c71e1`）
   - **位置**：`OverlayFrameVisibility.java:303-309, 592-600, 617`
   - **根因**：多候选点前面误触 `best.loading=true` 后，后面命中真实时钟未重置 `best.loading=false`，商店展开时跳过补救导致左框误藏；`ownCombatSelector()` 用 `w/2` 而非 `effLeft + effW/2`，非对称挖孔屏偏离检测带。

6. **安卓 `OverlayVisibilityRules.loadActive()` 在 UI 主线程高频执行 `realpath()`/`stat()`**（`3bc27ed`, `4b8b5e9`）
   - **位置**：`OverlayService.java:595-600, 620, 2718, 3033, 4045`；`OverlayVisibilityRules.java:29, 303-338, 383-394`
   - **根因**：热更槽激活时，每次 watchdog / UI 刷新都在主线程调用 `HotUpdateFiles.child()`（双次 `getCanonicalFile()`）并争抢 `HotUpdateManager` 锁；缓存键遗漏 `overlay-textures.json`，且 `android-overlay-rules.json` 回退默认时会跳过加载纹理；`textures` 字段非 `final`/`volatile`。

### P2（体验缺陷 / 潜在上限 / 汇报与代码差异）

7. **PC `SceneGate` 脆弱点与状态残留**（`3bc27ed`, `4b8b5e9`）
   - `electron/game-overlay.cjs:1516, 1546-1551, 2416, 2444-2450, 2483`：单帧白闪或浮窗遮住左上退出门即 `mask=0` 瞬灭双框（无隐藏防抖）；`exitCovered` 离开探测态后不复位导致警告残留；`companionSteadyTicks` 在非棋盘场景恒为 `0` 无法降频；`textureConfig` 耦合于 `pc-overlay-rules.json` 校验。
8. **双端热更 `treeSha256` 主线程同步扫盘 + `500` 文件硬上限**（`3bc27ed`）
   - `HotUpdateManager.java:246`、`electron/hot-update.cjs:279`：冷启同步扫最多 3 槽 × 30MB；当前 `dist/` 已达 **`507`** 文件，未来若发带 `--include-assets` 的整树热更将触发超限拒收。
9. **零散 UI / 生命周期瑕疵**：
   - `PickLayer` 工具条与 `ribbonView` 顶部重叠（`OverlayService.java:3844-3846`），`healthy()` 未校验 `hasWindowFocus()`。
   - `OverlayExit.tsx` 在 Lite 缺 `.is-danger` 红底（`src/mobile/mobile.css:2938` 仅匹配 `.mobile-app`）；确认组无显式排版类。
   - `CovenantScanService.java:1146`：做过 OCR 后转 `standby` 若遇系统撤权，会调 `showAfterScan()` 弹窗打断对局。
   - `src/desktop/HudStripApp.tsx:560`：`endfield` 主题将 Lite 强调色从 `#22d3ee` 改为 `#ffe600`，需核对是否刻意。
   - 汇报口径纠偏：6.3 声称“左标窗口完全复用不拆装”，实际 `notifyRoundFinish()`（`OverlayService.java:1669`）每回合结束仍 `removeView`，商店框仍全量 `removeViewImmediate+addView`；Java 单测跑在桌面 stub `android.jar` 上，`PickLayer` 窗口/触摸路径覆盖率为 0%。

---

## 3. 到公司后的执行顺序

1. **P0 真机验收（小米 14，Full + Lite）**：
   - 若未带回 `release/v3.2.7-LTS-R4/` APK，先在公司按 `docs/HANDOFF.md` §3.3 编一轮测试 APK。
   - ① 不授权共享 → 悬浮窗「框位校准 → 商店框 → 两点校准」：实测底部系统栏/小白条是否弹起挡住卡槽 5 右下角、手点角点是否频繁触发「卡槽高度不符」、550ms 自动提交体验、系统返回手势、顶部丝带重叠与取消/重来。
   - ② 实局 R14/R15 Boss 战 + 游戏 2× 加速：核验左标防闪、开商店时左标是否误藏、干员详情/部署/结算零穿透、锁屏/切微信恢复。
   - ③ 「返回选牌」+ 改其他设置确认不回弹；Full 内联换阵确认下方跟打已隐藏。
2. **P0 代码修复**：依次修上面 P0 #1（`PickLayer`）与 P1 #2（`main.cjs` 热更回退抢跑），并拍板正式版号（`v3.2.6` vs `v3.2.7`）。
3. **P1 稳定性收口**：修 #3–#6，视真机与 PC 实测结果收敛 #7–#9。
4. **建议逐个深审的 3 个高危 Commit**：`1180a58`、`3bc27ed`、`03c71e1`。
