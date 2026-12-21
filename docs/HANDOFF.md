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

- **最后更新**：2026-12-21（主线基线 **`eecc0b8`**，应用运行代码 **`dc747eb`**；公司机已基于预编译 R4 捕获 DLL + 公司签名打完 **`v3.25.0`** 四端候选与四份 `delta-bases`，全线 `02~09` 记忆已同步，尚未对外发布或推热更）。
- **主线与本地成品基线（`eecc0b8` / 运行代码 `dc747eb`）**：
  - `npm run check:overlay` 核心/关联差异均为 `0`；全量 `npm test` 绿（TS `608`、Node `305+1 skip`、Python `123`、Java `16` 套），`dist/` 停留在 `stronghold`。
  - **当前主发版候选：`v3.25.0`（位于公司机 `release/v3.25.0/`，gitignored，按 Mirror酱 英文通配符命名 + 同名 `.sha256`）**：
    - Full Win64：`PRTS-Stronghold-Full-3.25.0-Win64.exe`（`143,994,805 B`，SHA-256 `2abe8f55...afb621`，UI `e4f4b8b9e5083ba6`）
    - Lite Win64：`PRTS-Stronghold-Lite-3.25.0-Win64.exe`（`126,422,382 B`，SHA-256 `1012fe37...1817d1a`，UI `d839c624714145d6`）
    - Full Android：`PRTS-Stronghold-3.25.0-Android.apk`（`vc=39`，`48,431,510 B`，SHA-256 `28b2750b...1e5b37d`，**公司证书 `d891d4a70c2b...`**，UI `5c06b5a99a009b6c`）
    - Lite Android：`PRTS-Stronghold-Lite-3.25.0-Android.apk`（`vc=18`，`42,378,805 B`，SHA-256 `7cd116d3...7ec9d37`，**公司证书 `f91a34e9e448...`**，UI `23478dda3433ef1f`）
    - **首次热更增量基线**：`release/v3.25.0/delta-bases/base-{stronghold,telemetry}-{win,android}.zip`（`100 / 51 / 46 / 35` 项，仅作 `--delta-base` 输入，勿上传 Release）。
  - **对照备份（未发布）**：家里交接包 `01-公开渠道候选四端` 保留 `3.3.2 R4`（同运行代码 `dc747eb`，Android 持 GitHub `v3.2.5` 公开同签证书 `cb42d1e6a1d7` / `7cf5789d6909`），详见 [3.3.2 R4 交接回执](CLIENT_332_R4_HANDOFF.md)。
- **七线实时态（01~09，全部空闲并已对齐 `eecc0b8` 记忆）**：
  - **① `01｜总控 & 四端客户端`**：`dc747eb` 描框底层已冻结（`check:overlay` 19 核心 / 13 关联），`release/v3.25.0/` 四端包就绪待实机验收；回合资金继续暂缓（见 [B13-9](WORK_PLAN.md#b13-332-r4)）。
  - **② `02｜网页广场 & 云端服务`**：EdgeOne WebSocket 已切通；待 `05` 部署 `37ab10c`（`prts-stronghold-api` 边缘缓存延长 + 游客评论隔离缓存键）。
  - **③ `03｜阵容采编 & 图鉴运营`**：北京四四源（含 B 站 9 位白名单 UP 主 + WBI 热评防毒）与反胡局 5 条硬标准已合入 `eecc0b8`；生产 D1 现网为 **76 套严选官方阵 + 15 套社区阵 = 91 套**。
  - **④ `04｜用户工单 & 社区反馈`**：已对齐 `3.3.2 R4 / 3.25.0` 新工单自动版本上报、游戏窗口整圈黄边 FAQ 与换签升级提醒；`tk-7d60f01b3ee3` 与 GH `#2` 待 `05` 随发版结单。
  - **⑤ `05｜发布总闸 & 集中推送`（未获用户拍板严禁推送）**：现网公开底壳仍锁 `v3.2.5`（PC `3.2.5-p4` / Android `3.2.5-p5`）；待推池含：① **`v3.25.0` 四端正式大版本**（取 `release/v3.25.0/` 4 包 + 4 个 `.sha256`）；② `37ab10c`（`prts-stronghold-api` 部署）。
  - **⑥ `06｜需求预演 & 产品想法`** / **⑦ `07｜宣发视频 & 物料制作`** / **⑧ `08｜赞助鸣谢直推`** / **⑨ `09｜接入 Mirror酱`**：均空闲就绪；`07` 保留 `EP03.5` 急救番外成片。
- **公司端 `05` 放行 `v3.25.0` 操作卡（实机验收后由用户拍板）**：
  1. **发版附件与 Mirror酱**：Tag 填 `v3.25.0`（强制三段 SemVer，发布后后续仅可 `3.25.1`/`3.26.0`/`4.0.0` 递增）；上传 `release/v3.25.0/` 4 个英文无 `v` 附件 + 4 个 `.sha256`（勿传 `delta-bases/`、`commit.txt` 或交接总包），Release 末附 `[已有 Mirror酱 CDK？前往 Mirror酱 高速下载](https://mirrorchyan.com/zh/projects?rid=prts-stronghold&source=prts_stronghold_github_release)` 自动触发 `mirrorchyan_release.yml`。
  2. **换签必写升级须知**：`v3.25.0` 安卓使用公司签名（可覆盖 `3.3.0`/`R1–R4`，与旧 GitHub `v3.2.5` 异签），Release 说明、公告与 `README.md` 必须明确提示「从 `v3.2.5` 升级安卓版请先导出/备份战报与自建阵容，卸载旧版后再安装」。
  3. **联动闭环**：同步更新 `README.md`、`.github/readme/`、网盘、广场下载页并部署 `37ab10c`，实测下载/升级/回退后再结关联工单；运维提醒 EdgeOne `2027-01-03` 前续费、`2027-01-30` 转国内办 ICP 备案，`self-retrospective` 下次瘦身 `iteration_count = 12`。
