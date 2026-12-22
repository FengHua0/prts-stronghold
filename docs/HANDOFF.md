# PRTS Stronghold 跨设备通用接续文档（HANDOFF）

本文件随 `origin/main` 自动同步，用于家里电脑 ↔ 常用电脑之间零摩擦接续开发。  
**换机开干**直接说 **「上班」**；**准备收工/换机**直接说 **「下班」**（详见 §3）。

**家里独立研发**　角色为 `home` 的工作区或 `codex/home-*` 分支先读[双机开发与交接](HOME_DEVELOPMENT.md)。这里使用「预演」「落地」「交接公司」「申请热更」，跳过主线自动推送和全线调度。公司接到任务先检查对应 PR 或离线补丁，再在最新主线上合并验证。两端的公开发布统一由 `05` 放行。

---

## 1. 仓库与协作约定

- **远程仓库**：`https://github.com/Tenkinoko-Hen/prts-stronghold.git`（唯一开发主线 `main`，不建长期平行分支或子模块）
- **规则与技能单一真相源**：跨机通用铁律与 SOP 技能集中在 [AGENTS.md](../AGENTS.md) 与 `.agents/skills/`（`prts-kv-hotupdate`、`skland-import`、`self-retrospective`），随 `origin/main` 双机自动同步；本机全局 `GEMINI.md` 仅允许存放单机专属模型/算力调度覆盖规则（不入 Git，互不污染）。
- **严禁提交**：`dist/`、`dist-plaza/`、`work/`、`release/`、`.exe`、`.apk`、任何签名密钥（`.jks`/`.p12`/`.pfx`/`.clixml`）、真实对局战报 JSON、玩家名、原始抓包，以及本机临时未跟踪工具（如 `docs/Npcap残留清理修复.bat`）。
- **禁止未经授权执行**：`git tag`、GitHub Release、`git push --force`。

---

## 2. 当前架构基线（请勿回退）

1. **单主线三端产物**：
   - **完整版（`products/stronghold/`）**：`PRTS Stronghold`（`com.prts.stronghold` / `com.prts.stronghold.mobile`），PC 5 域桌面终端 + 悬浮窗 + MuMu 贴边抽屉 + 无线副屏；Android Full 随行版（免 Root，严格不含阵容工坊与趣味工具）。
   - **纯净版（`products/telemetry/`）**：`PRTS Stronghold Lite · 卫戍战报仪`（`com.stronghold.telemetry`），仅保留战报与实时态势，剥离攻略与桌面盟约 OCR。
   - **公网网页广场（`src/plaza/` → `dist-plaza/`）**：托管于 Cloudflare Workers Static Assets（`prts-stronghold-plaza` → `https://plaza.prts325.top`），含首页、阵容广场、在线配阵、免登录卫戍图鉴、`05 留言板`（`/board` 共创讨论/建议投票/Bug 看板/私密工单）与 `06 环境周报`（`/meta`）。
   - 共享源码统一经 `src/brand/productBrand.ts` 读取品牌，禁止硬编码单一产品名；全端软件与网页广场统一支持四套终端主题切换（「卫戍协议终端」「乌萨斯齐心团」「"全能的"可露希尔」「工业黑金」）。
2. **采集与原生底座**：
   - PC 端采用纯标准库 Python `PRTS-Worker`（`electron/prts_battle_core/*`）+ Windows 原生 OCR 禁选兜底 + 零注入算力采样 + Npcap 检测安装，默认管理员启动。
3. **云端线上架构（零扣费熔断已生效）**：
   - **API / 媒体 / 热更 Worker（`prts-stronghold-api`）**：主域 `https://api.prts325.top` & `https://cdn.prts325.top`（`.ggff.net` 仅作存量 `v3.0.0` 旧壳兼容回退）。
   - **D1 数据库（`prts-stronghold-db`）**：migrations `0001..0006`（`releases` / 账号 / 广场阵容 / 评论 / 短分享码 / 工单 / 共创留言板 / 环境周报去重与按日预聚合），支持 `SUPER_ADMIN_EMAILS=qingshihen@gmail.com` 超管权限。
   - **存储与发信**：KV `PATCHES` 私密托管热更包；R2 `prts-stronghold-media` 启用 `8.0 GB` / 月写 20 万 / 月读 150 万硬熔断 + D1 防穿透；阿里云华东 1 DirectMail `mail.prts325.top`（`noreply@mail.prts325.top`）启用日限 180 / 累计 1,900 硬熔断；安装包分流夸克网盘（`https://pan.quark.cn/s/1a3556488849`）。

---

## 3. 七线常驻分工与上下班换机手册

本仓库在 T3 Code 常驻置顶 **7 条独立专线**（本机线程映射保存在仓外忽略文件 `work/t3-threads.local.json`，双机状态通过本文件 §4 七线看板自动同步，任何专线严禁 `git add -A`）：
- **`01｜总控 & 四端客户端`**：Windows / Android × Full / Lite 四端开发、原生底壳打包与上下班全线总调度（独占 `electron/`、`android/`、`products/`、`scripts/`、`src/desktop|mobile|telemetry|shared|components/` 与 `dist/`；**功能测试入 `main` 后不直接推热更，统一向 `05` 投递待推单**）。
- **`02｜网页广场 & 云端服务`**：`plaza.prts325.top` 页面、留言板前端与 Cloudflare Worker / D1 接口维护（限定 `src/plaza/`、`vite.plaza.config.ts`、`cloudflare/` 与独立 `dist-plaza/`；**构建验证入 `main` 后不直接 `wrangler deploy`，统一向 `05` 投递待部署单**）。
- **`03｜阵容采编 & 图鉴运营`**：森空岛 / 贴吧 / NGA 三源新阵自动精筛、去重、15 回合三阶段优化补全与**本专线直推生产 D1 立即生效**（用户在 `01` 或 `03` 直接发 **「确定」** 即触发免挑拣全自动精筛入库并回写 `prts-bjs4` 结案防重；免进 `05` 排队，临时脚本与 SQL 走 `work/` 零源码污染，与代码线 100% 安全并发）。
- **`04｜用户工单 & 社区反馈`**：后台工单（`tickets`）与留言板（`board_posts`）巡检、断连分诊；**纯答疑/排障私密工单由本专线直推结单**，**依赖新版本上线的工单结单与全站更新公告统一挂入 `05` 随发版同步推**（只读源码，实锤代码 Bug 输出诊断单转交 `01`/`02`）。
- **`05｜发布总闸 & 集中推送`**：唯一对外发版审批台——接收 `01`/`02`/`04` 投递的待推项，汇总展示《📦 待集中推送看板》（区分 `[前端热更可发 3.0.1]` 与 `[涉原生底壳·仅 3.1.2 测试]` 并预拟合规 `notes`），**未获用户本人在 `05` 明确拍板严禁推送**；开推前必核 `git status` 干净门禁（主目录有他线未提交改动时走临时 `git worktree` 隔离构建），一站式合并执行双源热更（OSS + KV）、网页/Worker 部署与关联工单结单/公告。
- **`06｜需求预演 & 产品想法`**：独立脑暴与交互原型沙盒——只读主仓源码，在仓外 `scratch/` 输出浏览器可打开的 HTML 原型验证手感（零源码污染），阶段结论归档至 `docs/*_DESIGN.md` 随 Git 双机同步，定型后拆解规格单移交 `01`/`02` 实装。
- **`07｜宣发视频 & 物料制作`**：抖音（`9:16` 竖屏 / `3:4` 主页安全区 `y=232..1662`）与 B 站/小红书（`16:9` 横屏）`60fps` 推荐/实操教程视频、双端封面、SRT 字幕与三平台零外链通用简介/置顶评论制作（沿用 `60.000fps` 原生实录 + OpenCV `float32` 亚像素重采样 + C² 弹簧阻尼运镜 + 180° 快门动态模糊 + Fitts 弧线光标 + 《Ens Inexorabile》人声频段挖槽闪避 + `1.08x` Fish Audio 曼波配音标准；只读主仓源码，渲染脚本与成品仅写仓外 `D:\download\prts-v*-promo-*`、`work/promo-*` 或忽略目录 `release/`，严禁将音视频或临时脚本入 Git）。

### 3.1 快捷口令「上班」（在 `01｜总控` 触发）

1. **安全同步远端**：执行 `git fetch origin && git status --short`。若工作区干净，直接 `git pull --ff-only origin main`；若有未提交改动或并发施工先汇报现状不强覆盖。
2. **重读最新规则与七线自动建齐**：在 `git pull` 后**必须重读**最新 [AGENTS.md](../AGENTS.md)、`.agents/skills/`、下方 §4 快照与 `git log -n 10 --oneline`；核对本机 `work/t3-threads.local.json` 与 `t3_thread_list`——自动将本总控对话重命名置顶为 `01｜总控 & 四端客户端`，若换机后本机尚未建齐 `02~07` 专线则自动补建并全部置顶（注入最新基线、目录白名单、`05` 待推池、`06` 预演归档与 `07` 60fps 宣发视频标准），若已有专线但规则或跨线基线发生更新则经 `t3_thread_send(freshContext: true)` 刷新对应子专线记忆。
3. **本机条件核对**：若 `package-lock.json` 有变动先跑 `npm install`；按需核对本机全局 `GEMINI.md` 双模调度配置与仓外 `work/secrets/`（`hot-update-ed25519.pem`、`aliyun-oss.json`、`cloudflare-admin-token.txt` 等，不入 Git）。
4. **输出接续简报**：用 **≤ 5 行**汇报最新 commit、七线实时基线（含 `05` 待推池、`06` 预演进度与 `07` 宣发物料状态）与待办，等用户拍板派活。

### 3.2 三端验证与构建（改动源码后必跑）

```powershell
npm test
npm run build:telemetry
npm run build:plaza
npm run build
```

> 末尾必须保留 `npm run build`，确保 `dist/` 停留在默认产品 `stronghold`。

### 3.3 本地原生底壳与网页广场部署命令（按需执行，安装包产物在 `release/` 不入 Git）

- **重建 Python 战报 Worker**（改 `electron/prts_battle_core/*` 或首次换机出包时，需 64 位 Python 3.12+）：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows-worker.ps1 -Product stronghold
  ```
- **打包 Windows 便携 EXE**（仅改前端/Electron 且 `work/windows-worker/runtime/PRTS-Worker/PRTS-Worker.exe` 已存在可加 `-SkipWebBuild`）：
  ```powershell
  $env:PRTS_WINDOWS_OUTPUT = 'release'
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows.ps1 -Product stronghold -Version 3.0.1
  ```
- **打包 Android APK**（签名密钥放各机本地不入 Git）：
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -Product stronghold -Version 3.0.1 -VersionCode 301
  ```
- **部署网页广场**（先执行 `npm run build:plaza`）：
  ```powershell
  Set-Location cloudflare; npx wrangler deploy -c wrangler.plaza.toml
  ```

### 3.4 快捷口令「下班」（在 `01｜总控` 触发）

1. **全线巡检与防误提交**：调用 `t3_thread_list` + `t3_thread_read` 收拢 `02~07` 自上次上班以来的最新成果、待推队列、需求预演结论（未完预演沉淀至 `docs/*_DESIGN.md`）与宣发物料产出，确认无运行中的子代理/后台任务或专线；检查 `git status --short`，按白名单精准 `git add`（**严禁盲目 `git add -A`**）。
2. **三端验证与待推池核对**：有源码改动时统一跑完 `npm test` + 三端构建（`build:telemetry → build:plaza → build`，`dist/` 留 `stronghold`）；若用户未指示立即发版，将尚未推线上的提交完整保留在 §4 `⑤ 05｜发布总闸（待推批次池）` 供换机后一键续推。
3. **覆写精简 §4 七线快照（严格 ≤ 60 行）**：直接**覆写**下方 §4，按七条专线汇总最新实时态、待推批次池、需求预演进度、宣发物料状态、近两日核心改动与下一步，**禁止无限堆叠历史流水账**。
4. **提交推送与收工单**：提交推送至 `origin/main`（不打 tag、不发 Release），返回最新 commit hash、3 行交接摘要及 1 行轻提醒。

---

## 4. 当前状态快照（七线分区看板 · 滚动覆写）

- **最后更新**：2026-12-22（主线最新提交 **`d8b93b2`**；描框底层基线仍锁 `dc747eb`、`check:overlay` 19 核心差异 0 / 仅 1 关联复核 `OverlayService.java` 顶栏 UI 与简卡，且 Win 实包 `app.asar` 8/8 描框与 R4 `window-capture.dll` 一致；全量 `npm test` 与网页广场构建均绿）。
- **已上线云端 & 网站改动**：
  - `1fae3bf` + `a4ffdf9`（2026-12-21）：D1 远端已应用 `0008_plaza_read_indexes.sql` 与 `0009_site_visits.sql`；`prts-stronghold-api`（`86d380a6`）已上线验通；
  - `e8db547` + `201d1d3` + `d8b93b2`（2026-12-22）：**网页广场与独立文档站 `prts-stronghold-plaza`（`662ead66-b18e-4de9-86b1-12875a8a22ce`）已上线验通**——单内容源双壳输出（`plaza-iSe_QzKt.js` + `docs-CiegqhML.js`）、暖纸/柔和深色/跟随系统三态、7 处克制阅读动效与精简开关、20 篇新手向重写 + 26 条问答 + **13 张高清最新程序模拟标注图 WebP** 均已生效；`https://plaza.prts325.top/docs`、`https://origin-plaza.prts325.top/docs` 与独立回源 **`https://origin-doc.prts325.top/`** 均 `200 OK` 互不串壳，外层 **`doc.prts325.top`** 待用户在 EdgeOne 控制台绑定回源 `origin-doc.prts325.top`（或确认改走 Cloudflare Custom Domain 直连）；
  - **2026-12-22 测试热更清单已清空**：已从 Cloudflare KV 与阿里云 OSS 静态清单移除过时的 `stronghold-win`（`3.25.0-p3`）与 `stronghold-android`（`3.25.0-p1`）测试条目，国内直连 EdgeOne 无参请求已返 `ui: null`；**公开 `3.2.5-p4`/`3.2.5-p5`、`3.3.2-p1` 及顶层 `native: 3.2.5` 逐字节无损**。
- **尚未对外发布的客户端侧改动（已全量打入最新本地 `release/v3.25.0/`，暂存本地未发 Release / 未打 Tag / 未推 Mirror酱）**：
  1. `2f5b8ff` + `d56cee6` + `6472ca7` + `60047c5`：**PC & Android Full 折叠 HUD 顶栏改版与战术简卡**（PC 改显策略家 + 金框金数刚需盟约芯片、消折叠空白间隔、PRTS 原生悬浮简卡；Android Full 同步实装原生顶栏策略家 + 四主题金框刚需盟约、横竖屏自适应预算含竖屏「头像+1枚主刚需+`+N`」、保留 `阵容 ▾` 一级直达抽屉、点击芯片展开仅含「收起」按钮的原生盟约简卡并配 `ACTION_OUTSIDE` 透传/全场景自动收起）。
  2. `2e92753` + `7307d43` + `6de7dd5` + `3eb3d37`：**客户端止血、双端整包更新升级与四端命名对称**（冷启首检 1.5s + 30min 轮询/15min 焦点冷却/新包必弹+次日再弹；统一 `NativeUpdatePanel` 按 Mirror酱 CDK 智能分流一键覆盖更新 vs 夸克/GitHub/QQ 群 `1042680905` 三渠道矩阵，补齐原生外链白名单与 PC 新版安全清理旧便携 EXE `portable-update.cjs`；测试用五击模拟预览与环境变量钩子已于 `6de7dd5` 删净；`mirrorchyan_release.yml` 已对齐 `PRTS-Stronghold-Full-*-Android.apk`）。
  3. `88b697b` + `ce4119e` + `e02f8b9` + `2f831be`：**Windows Full 趣味工具 · 叠层/阿戈尔双计算器**（离线静态目录、纯 TS 引擎与 `PRTSC1-` 分享码、React 四主题重绘、`FUN_TOOLS` 懒加载；已修复干员池行高/拖离离场/筛选弹窗/吞噬角标对比度/点空地弹窗、全量解包校准整备区生效与精锐切换、稳定盟约栏选中不跳位）。
  4. `0f072d8`：**安卓无线副屏与历史战报「当局牌库」同口径兜底**（历史 `3.3.2-p1` 测试热更保留不变）。
- **本地最新 `v3.25.0` 正式候选四端包（位于 `release/v3.25.0/`：Android Full 基于 `60047c5`、Win64 Full 基于 `6472ca7`、双 Lite 基于 `6de7dd5`）**：
  - Win64 Full `144.0 MB`（`e9d6cc4a...`，R4 DLL `e2a3d2db...`，`base-stronghold-win.zip` `f86f42c8...` / `builtinBuildId=2f893272c9071f28`）/ Win64 Lite `126.4 MB`（`ce9e1420...`，R4 DLL `70927d5d...`）；
  - 公司签 Android Full `PRTS-Stronghold-Full-3.25.0-Android.apk` `vc=39`（`2d985c4a...`，证书 `d891d4a70c2b...`，`base-stronghold-android.zip` `5a72b502...` / `builtinBuildId=3e914a6a96bf51bc`）/ Android Lite `vc=18`（`74a47289...`，证书 `f91a34e9e448...`）；
  - 4 份实包 `delta-bases/` 均 100% 字节往返验通（`110 / 51 / 46 / 35` 项，Android 另过 Java `restoreDelta` 50/50）。
- **全线实时态（01~10，模型分工：`01`/`07` 留 `Neon`，`02~06/08~10` 统一 `Astra`）**：
  - **① `01｜总控 & 四端客户端`**：已完成 PC（`6472ca7`）与 Android Full（`60047c5`）双端折叠 HUD 盟约顶栏/简卡改版及本地对应安装包与增量基线刷新，暂存本地待手机真机实测触控与外观后交 `05` 放行；回合资金继续暂缓（见 [B13-9](WORK_PLAN.md#b13-332-r4)）。
  - **② `02｜网页广场 & 云端服务`**：已完成独立轻量文档站 `docs.html`、三态外观、7 处阅读动效、扩展 Schema 与双域 Worker 分流（`e8db547` / `d8b93b2`）且已上线（`prts-stronghold-plaza` `662ead66`），当前空闲待命。
  - **③ `03｜阵容采编 & 图鉴运营`**：北京四源（含 B 站 9 位白名单 UP 主 + WBI 热评防毒）运行中，现网 D1 为 **76 套严选官方 + 15 套社区 = 91 套**。
  - **④ `04｜用户工单 & 社区反馈`**：已同步 `v3.25.0` 公司换签须知与黄边 FAQ；`tk-7d60f01b3ee3` 与 GH `#2` 待发版结单。
  - **⑤ `05｜发布总闸 & 集中推送`（未获用户拍板严禁推送）**：现网公开底壳仍锁 `v3.2.5`（PC `3.2.5-p4` / Android `3.2.5-p5`）；网页文档 V2（独立文档站 `origin-doc.prts325.top` + 20 篇新手重写 + 13 张模拟标注图）已随 `662ead66` 上线（勿重复部署，仅余外层 `doc.prts325.top` EdgeOne 绑定），待推池剩余本地 `release/v3.25.0/`（Android Full `60047c5` + Win64 Full `6472ca7` + 双 Lite `6de7dd5`）四端正式发布（等用户宣发视频完成再拍板放行）。
  - **⑥ `06｜需求预演 & 产品想法`**：已完成独立文档站离线交互稿与交接规格（`D:/download/scratch/prts-doc-subdomain-preview/`）并已由 `02`/`10` 实装上线，当前空闲待命。
  - **⑦ `07｜宣发视频 & 物料制作`**：保留 `Neon (high)` 视听导演；`EP03.5` 成片留 `release/v3.3.0-promo-series/ep03.5/`。
  - **⑧ `08｜赞助鸣谢直推` / ⑨ `09｜接入 Mirror酱`**：空闲待命。
  - **⑩ `10｜使用手册维护和新增`**：已完成新手第一视角 20 篇全量重写、26 条问答与 13 张最新程序模拟标注图 WebP（`201d1d3`）并已上线（`662ead66`）；后续按需补录脱敏真机实图与 B 站分 P 视频链接。
- **运维与发版硬提醒**：
  - 腾讯云旧 CDN `tenkinoko.fun` 与旧 COS 桶已清空销毁，账户已充 20 元余额；EdgeOne 50GB 包已耗尽走后付费，`2027-01-03` 到期（自动续费关）、`2027-01-30` 转国内办 ICP 备案。
  - 放行 `v3.25.0` 时：Tag `v3.25.0`（4 个英文无 `v` 附件 + 4 个 `.sha256` + Mirror酱引导行），Release/公告/`README.md` 必明示「旧 GitHub `v3.2.5` 安卓换签须先导出备份再卸载重装」；`self-retrospective` 下次瘦身 `iteration_count = 12`。
