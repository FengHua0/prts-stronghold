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

- **最后更新**　2026-12-21。四端 `3.3.2` 本地候选 R4 已生成，见 [B13-9 开发与验证边界](WORK_PLAN.md#b13-332-r4)。产物在打包机 `release/v3.3.2-R4/`，R3 等旧批次保留。未推热更、发布正式版或改渠道。
- **3.3.2 升级核对**　Windows 为原有正式配置的便携包，沿用管理员启动，未签 Authenticode。Android Full 版本码 37 → 38、Lite 16 → 17，包名、签名与同产品 R3 及公司 3.3.0 一致，权限清单未变。复建时明确传 `-Version 3.3.2`，使用公司签名并校验旧版身份。R3 与 R4 同名，按包校验值及内置构建标识区分。
- **上一轮基线**　以下 3.3.1 和 3.3.0 记录保留供对照。3.3.1 为隔离配置的 Windows Full 测试包。
- **本地试包**　家机 `release/v3.3.1-test/PRTS卫戍终端-v3.3.1-Win64-Test.exe`（144,418,877 字节，SHA-256 前缀 `cda1bfe068ecde48`）及源码备份均不入 Git。独立测试配置需重新选阵和开启描框。公司复建需 MSVC x64 与含 C++/WinRT 的 Windows SDK，检查进程锁后运行 `pwsh -File scripts/build-windows-worker.ps1 -Product stronghold` 和 `pwsh -File scripts/build-windows.ps1 -Product stronghold -Version 3.3.1 -TestBuild`。全仓测试、类型检查、Worker、合成窗口捕获与 OCR 输入、最终包逐文件校验通过，官服、MuMu、雷电、OBS 与实局待验。
- **公司优先复测**　官服单开 → 加 MuMu → 加 MAA → 单独切换看门狗，再逆序退出。固定前台和校准，悬浮窗移到顶中，在己方备战有目标时对照主窗 `Ctrl+Shift+F9` 数据增量、描框目标窗口、悬浮窗回合和两组框。玩家同时退出 MAA 与 MuMu 后只确认左标出现，未定位到具体程序，未确认商店恢复。
- **分案处理**　A 持续缺红，3.3.1 增加字形和场景补证。B 前台 22/22 次由同一分层外窗命中旧底部尺寸规则，现按重叠区域避让，触发整层拦截时本机可显示程序名。C 的 HUD 自挡退出键 25/25 次，现改用单窗口取帧。五槽灰价商店第 3、4 格已空，计入首格后离线回放得分 0 → 3500。移窗后「待开局」的原因仍须核对实时战报增量，未改抓包协议。
- **同步基线与进度**：
  - Windows `e99b141` 在 p2 基础上仅调整 `catalog/pc-overlay-rules.json` 的 `exitRed`。识别区向右扩 6 个缩略图像素，红色最低数量 126 → 118，源码内置回退值同步。已用原 `69e41b0` 的识别程序加载热更规则验证，无须重打安装包。保留 `431e2c0` 的 Full 电台坏曲恢复和 Full / Lite 校准工具条点击修复。
  - 双端闪框尚待真机复验。PC p3 的红色门槛 117/118 仍可触发显隐波动。Android 只补投屏与无障碍回放，原始手机校准点按问题按要求暂停，单列 B13-4。家机 `release/PRTS-Overlay-OneClick-v4.1.bat` 及 ZIP 不随 Git 同步。该工具按旧判定采样，程序名仅本机控制台可见，报告中编号只在当次有效，无法判断新窗口取帧结果、实际收包、商品目标和绘制回执。
  - `npm test` 通过（TS 576、Node 285、Python 121、Java 16 套），三端构建通过，`dist/` 留 `stronghold`。Electron 离屏测试覆盖损坏音频和恢复、校准六按钮、右键、过期回执、悬浮条恢复及 100% / 125% / 150% 缩放。测试使用模拟桥接和合成数据，仍待实局、双屏及原始故障曲目复验。
  - 测试热更仅替换两份 Windows 清单的 `uiByNative["3.3.0"]`。Full 包 SHA-256 前缀 `7149f92c537a4fd8`，Lite 包 `46aff8899d087362`。已核验签名、与 p2 解压后逐文件对比、OSS / KV 实包和国内 EdgeOne 客户端直连命中 p3。其余版本、顶层原生信息和 Android 清单未变。公开 Windows 仍为 `3.2.5-p4`。
  - **本批核心落地（`d17225a` + `69e41b0`，经 Astra MAX 独立终审清零 4 P1 + 1 P2）**：① PC 修复 V3.1 价格行 `155`/V3.0 `105` 分离、`ShopAnchor` 2/4/5 票门控与 90% 官服冷启动、锁定固化物理 `{left,right,uiScale}`、单组校准防失败草稿、黑边 3 帧退出防抖及脱敏诊断白名单；② Android 恢复默认对称挖孔（对齐 `v3.2.5`）、商店绘制与探测公式对齐 PC、锁定固化物理基准与分组撤销、原生 `ACTION_SEND` 脱敏过滤及 WebView 诊断接线；③ 同步写入 `docs/PROJECT_MEMORY.md`（`M1.2`/`M2.5`）与 `docs/WORK_PLAN.md`（Batch 12）。
  - **本机已重打的 4 个 `v3.3.0` 底壳（位于公司机 `release/v3.3.0/`，gitignored 未入库）**：
    - Full Win64：`PRTS卫戍终端-v3.3.0-Win64.exe`（`143,935,378 B`，SHA-256 `8988e885...c5cde0`）
    - Lite Win64：`PRTS卫戍终端[Lite]-v3.3.0-Win64.exe`（`126,361,772 B`，SHA-256 `6c533680...554aa6`）
    - Full Android：`PRTS卫戍终端-v3.3.0-Android.apk`（`vc=34`，`48,398,742 B`，SHA-256 `8734e4af...94d1adc`，证书 `d891d4a7...`）
    - Lite Android：`PRTS卫戍终端[Lite]-v3.3.0-Android.apk`（`vc=13`，`31,393,087 B`，SHA-256 `637deca9...4119af`，证书 `f91a34e9...`）
- **七线实时态（01~07 + 08/09，全部空闲无运行中任务）**：
  - **① `01｜总控 & 四端客户端`**　四端候选 R4（`dc747eb`）继承 R3，修复备战移位引起的盟约漏项，补安卓收球保留开关、两端分组微调和桌面首击放行。保留单窗口、遮挡和识别算法。历史大盟约筛选和 Windows Full 歌单随机轮换随包保留。公司下一步按 [B13-9](WORK_PLAN.md#b13-332-r4) 补真机验收，回合资金按用户要求暂缓，等公司接续。
  - **② `02｜网页广场 & 云端服务`**：EdgeOne WebSocket (`wss://api.prts325.top/v1/companion/ws`) 已切通；待 `05` 部署 `37ab10c`（`prts-stronghold-api` 延长热更清单边缘缓存 + 游客评论隔离缓存键）。
  - **③ `03｜阵容采编 & 图鉴运营`**：V3_1_1 全库 95 套官方阵容精修直推 D1 完毕，跨线收口已入 `4417e0b`，空闲待命。
  - **④ `04｜用户工单 & 社区反馈`**：工单 `tk-7d60f01b3ee3` 与 GH Issue `#2` 代码已入 `v3.3.0`，待 `05` 正式发版联动结单；空闲待命。
  - **⑤ `05｜发布总闸 & 集中推送`（未获拍板严禁推送）**：现网公开版仍锁 `v3.2.5`（PC `3.2.5-p4` / Android `3.2.5-p5`）；待推池含：① `37ab10c`（`prts-stronghold-api` 部署）；② `v3.3.0` 正式大版本（基线 `69e41b0`，含 GitHub Release、Mirror酱自动分发、夸克网盘、`README.md`/`.github/readme/`、`plaza` 同步及工单结单）。
    - **3.3.2 R4 · 涉原生底壳，仅本地验收**　四端一起验收，见 [B13-9](WORK_PLAN.md#b13-332-r4)。Windows Worker、Android 解码和实景微调随安装包交付。回合资金未纳入，未变更公开端或 Mirror 酱。下列历史待推单保留。
    - **复检更新 · 涉原生底壳，仅本地验收**　四端 3.3.2 R3 接续 R2，见 [B13-8](WORK_PLAN.md#b13-332-r3)。游戏白名单、授权恢复、热更状态回退、窗口识别和采集通道报告需整包验证。Windows 未签 Authenticode。R3 尚未对外发布。
    - **新增待推单 · 涉原生底壳，仅本地验收**　四端 3.3.2 R2，详见 [B13-7](WORK_PLAN.md#b13-332-r2)。歌单、历史筛选和预告显示为前端改动。真实系统关闭、独立定位、稀疏识别及构建标识由新原生层提供。按四端整包验收，真机验收和 05 批准后再确定外发版本、说明及渠道。保留原有待推池。
  - **⑥ `06｜需求预演 & 产品想法`**：无未完预演，空闲待命。
  - **⑦ `07｜宣发视频 & 物料制作`**：`v3.3.0` 系列及救急番外 `EP03.5`（描框校准与防闪急救，43.88s 60fps）四件套已成片落盘 `release/v3.3.0-promo-series/ep03.5/`，空闲待命。
- **后续 Mirror酱 与 `v3.3.0` 发布操作卡（待 `05` 拍板）**
  1. **底壳文件跨机衔接**　公司机 `release/v3.3.0/` 四个安装包不在 Git 内，保留作原始基线。若后续变更原生层，按最终验收提交重打对应安装包、验签和核对哈希。重打 Android 需原签名密钥，证书前缀见上方清单。
  2. **Mirror酱 自动分发链路已就绪（`rid: prts-stronghold`）**：`.github/workflows/mirrorchyan_release.yml` 与 `mirrorchyan_release_note.yml` 及 Actions Secret `MirrorChyanUploadToken` 均已在线生效。正式在 `05` 拍板发 GitHub Release `v3.3.0` 时，按与 `v3.2.5` 一致的 **ASCII 附件名**上传四包 + `.sha256`（注意均**不带 `v` 前缀**以匹配 workflow glob）：
     - `PRTS-Stronghold-Full-3.3.0-Win64.exe` / `PRTS-Stronghold-Lite-3.3.0-Win64.exe`
     - `PRTS-Stronghold-3.3.0-Android.apk` / `PRTS-Stronghold-Lite-3.3.0-Android.apk`
     Release 正文末尾附引导行：`[已有 Mirror酱 CDK？前往 Mirror酱 高速下载](https://mirrorchyan.com/zh/projects?rid=prts-stronghold&source=prts_stronghold_github_release)`；发布后自动触发 Mirror酱上传与日志同步（亦可用 `gh workflow run mirrorchyan_release.yml -f tag=v3.3.0` 补跑），再核对 `https://mirrorchyan.com/zh/dashboard` 与客户端实测检查更新。
  3. **上线前最后动作**：实机复验 PC 官服（90% 商店/校准锁/黑边）与 Android 真机（挖孔对称/收球保左框/避让/脱敏分享）→ 在 `05` 拍板部署 `37ab10c`、发 `v3.3.0` Release + Mirror酱 + 夸克网盘 + 同步 `README.md`/`.github/readme/` 与广场下载页 + 结单；运维提醒：EdgeOne `2027-01-03` 前续费、`2027-01-30` 转国内办 ICP 备案，`self-retrospective` 下次瘦身 `iteration_count = 12`。
