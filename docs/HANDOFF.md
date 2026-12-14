# PRTS Stronghold 跨设备通用接续文档（HANDOFF）

本文件随 `origin/main` 自动同步，用于家里电脑 ↔ 常用电脑之间零摩擦接续开发。  
**换机开干**直接说 **「上班」**；**准备收工/换机**直接说 **「下班」**（详见 §3）。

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

- **最后更新**：2026-12-14 09:52（家里电脑收工同步，准备去公司接续；仅更新文档推送 `origin/main`，零源码改动、零对外发布）
- **同步基线与审计交接**：
  - `origin/main` 源码推进至 `1180a58`（`d7405c6` 后由 `gpt-6.3-astra` 推进 7 笔提交：`3bc27ed` / `89e2891` / `757553f` / `4b8b5e9` / `03c71e1` / `f9a05ab` / `1180a58`，共 75 文件）。
  - 本轮已完成全量只读代码复盘，完整 P0/P1 缺陷行号、05 台账偏差、真机验收清单与 3 个待深审高危 commit 详见 **[docs/R4_AUDIT_HANDOFF.md](R4_AUDIT_HANDOFF.md)**（到公司修完即可删除该临时文档）。
- **全线实时态（01~07 / 10）**：
  - **① `01｜总控 & 四端客户端`**：家里本机 `release/v3.2.7-LTS-R4/` 存四端本地候选包（APK `versionCode` Full `34` / Lite `13`，高于线上 `v3.2.5` 的 `22` / `1`；安装包不入 Git）；**R4 全程离线、零真机验收**；`dist/` 停留 `stronghold`，双端 Python Worker 已同步至 `00:02` 最新源码。
  - **② `02｜网页广场 & 云端服务`**：`prts-stronghold-api` 已上线 `16755b5`（爱发电 15 分钟自动同步 + `aiTrace` 上限放宽与零 PII 字段诊断日志）；`plaza.prts325.top` 已上线 `0efb5b8`（`v3.2.5` 公告与四渠道下载卡）；空闲待命。
  - **③ `03｜阵容采编 & 图鉴运营`**：线上 D1「序列 I」`95` 套 +「序列 0」`40` 套；家里未配 `prts-bjs4` SSH，到公司后可巡检清池 `12-12 ~ 12-14` 新扫候选。
  - **④ `04｜用户工单 & 社区反馈`**：近期均为群友网络/安装排障答疑，无未结代码 Bug 转单，空闲待命。
  - **⑤ `05｜发布总闸 & 集中推送`（未获拍板严禁推送）**：
    - **现网基线**：`v3.2.5` 正式版全四端在线（GitHub Release + Mirror酱 4 槽位 + README `5fb247d` + 四通道 `manifest.json`，旧 `v3.0.1` Release 已下架）；线上热更已推 `v3.2.5` PC `3.2.5-p4` / Android `3.2.5-p5`。
    - **内部候选登记（待统一版号与真机验收）**：`[涉原生底壳·仅本地测试]` `3.2.7 LTS R4`（注意：05 仅登记了 `03c71e1 / f9a05ab / 1180a58`，漏列 `3bc27ed / 89e2891 / 757553f / 4b8b5e9`；且 05 此前锁定下一正式版号为 **`v3.2.6`**，需与 `v3.2.7` 统一拍板）。
  - **⑥ `06｜需求预演 & 产品想法`**：PRTS-Pilot v5 架构已移交专线 `10` 训练，空闲待命。
  - **⑦ `07｜宣发视频 & 物料制作`**：抖音合规 V4 双集 `60fps` 成片已落盘家里本机 `release/v3.2.5-promo-douyin-v2/`，零源码污染，空闲待命。
  - **⑩ `10｜PRTS-Pilot AI 训练`（家里主机独立后台任务，不占仓库）**：截至 `12-14 09:34` 已累计同步 `2,112` 局 / `257,467` 决策步；`PRTS-Pilot-Overnight-Sweep-Once` 正在跑第 `7 / 9` 组（RTX 4060 64°C 稳跑，预计今日 `14:00~14:30` 自动收工）。
- **公司电脑接续待办（按优先级）**：
  1. **发「上班」同步并读 [docs/R4_AUDIT_HANDOFF.md](R4_AUDIT_HANDOFF.md)**：连小米 14 实测 R4（若未带 APK 到公司则按 §3.3 现编 Full/Lite），重点验破两点校准底部系统栏/角点容差、Boss 战防闪、2× 倍速与「返回选牌」不回弹。
  2. **P0 阻塞修复**：修 PC `electron/main.cjs:1214` 热更崩溃回退抢跑破坏 GPU/无沙盒双级自愈；修安卓 `PickLayer` 在 API 26–29 零容差取消、API 30–35 弹系统栏遮挡末槽角点及 API 35 返回键失效；拍板下一正式版号（`v3.2.6` vs `v3.2.7`）。
  3. **P1 稳定性收口与逐 Commit 深审**：逐个细审 `1180a58`、`3bc27ed`、`03c71e1`，修复 `CovenantScanService` 跨线程/关流竞态、`evaluateClock` 脏状态、主线程高频 `realpath()`、PC `SceneGate` 防抖及热更 `500` 文件硬上限。
  4. **周期运维提醒**：EdgeOne **`2027-01-03`** 前续费；**`2027-01-30`** 域名转回国内办 ICP 备案；`self-retrospective` `iteration_count = 7`（下次瘦身 `12`）。
