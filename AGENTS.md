# PRTS Stronghold 仓库协作与自动提交规范

## 1. Git 自动提交与推送

- **先识别家里研发工作区**。执行 `git config --get prts.role` 和 `git branch --show-current`。角色为 `home` 或正在 `codex/home-*` 分支时，优先执行[双机开发与交接](docs/HOME_DEVELOPMENT.md)，覆盖本文件及技能中自动推主线、上班同步、下班收拢和自动写生产的常规流程。预演留在仓外，落地一项一支，验证后可本地提交。用户要求「交接公司」时只交付当前任务分支的草稿 PR 或离线补丁，禁止从该工作区推 `main`、打标或写入线上。申请热更只生成待推单。公司合并后，家里或公司均可由 `05` 在获准的干净主线提交上执行发布，同一批只由一台机器操作。
- 在本仓库完成代码或文档改动，并通过对应验证（涉及源码改动至少运行 `npm test`）后，**自动整理 Git 提交并推送到 `origin/main`**，无需每次另行确认。
- 提交说明沿用仓库风格（Conventional Commits + 中文摘要，如 `feat(report): ...`、`fix(app): ...`、`refactor(app): ...`、`docs(readme): ...`）。
- **禁止自动执行的操作**：
  - 严禁提交或推送任何构建产物（`dist/`、`dist-plaza/`、`work/`、`release/`、`.exe`、`.apk`）、签名密钥（`.jks`、`.p12`、`.pfx`、`.clixml`）、本机临时脚本（如 `.bat`）、真实对局战报 JSON、玩家名、网络地址或原始抓包。
  - 未获用户明确指示时，不创建 Git 标签（`git tag`）、不发布 GitHub Release、不执行强推（`git push --force`）。

## 2. 单主线三端架构约定

- 本仓库以 **`main` 为唯一开发主线**，日常开发、修复与实局验证统一在主线完成；不引入 Git 子模块或长期平行分支。
- 产品品牌、图标、应用 ID、签名路径与导出署名集中在 `products/` 与网页广场入口：
  - `products/stronghold/`（默认完整版）：`PRTS Stronghold`，战报导出前缀 `PRTS战报`，Android 相册 `Pictures/PRTS`，沿用 `com.prts.stronghold` / `com.prts.stronghold.mobile`。
  - `products/telemetry/`（独立纯净版）：`PRTS Stronghold Lite · 卫戍战报仪`，仅保留战报与实时态势，剥离攻略与桌面盟约 OCR，使用 `com.stronghold.telemetry` 与独立签名。
  - `src/plaza/`（公网网页广场 → `dist-plaza/`）：复用完整版品牌元数据，含首页、阵容广场、在线配阵、卫戍图鉴与共创留言板。
- 共享代码（前端、Electron、Android Java）必须通过 `src/brand/productBrand.ts`、`products/<id>/product.json` 或 Android 资源读取品牌与路径，**禁止硬编码单一产品名**；切换构建产品不得弄脏已跟踪文件。

## 3. 跨设备接续、七线常驻分工与集中发布总闸

- **双机规则同步与七线隔离**：通用规则与技能沉淀在 `AGENTS.md` 与 `.agents/skills/` 随 `origin/main` 同步（本机全局 `GEMINI.md` 存单机算力配置，复盘禁改）；T3 Code 常驻置顶七条专线（本机 ID 存仓外 `work/t3-threads.local.json`，提交严禁 `git add -A`）：
  1. **`01｜总控 & 四端客户端`**：独占 `electron/`、`android/`、`products/`、`scripts/`、`src/desktop|mobile|telemetry|shared|components/`、`dist/`、原生底壳打包与上下班总调度；**完成单测并提交 `main` 后不直接推热更，统一向 `05` 投递待推单**。
  2. **`02｜网页广场 & 云端服务`**：限 `src/plaza/`、`vite.plaza.config.ts`、`cloudflare/`、`dist-plaza/`；**验证通过提交 `main` 后不直接 `wrangler deploy`，统一向 `05` 投递待部署单**。
  3. **`03｜阵容采编 & 图鉴运营`**：森空岛/贴吧/NGA/B站四源采集并经机制与反胡局门禁强校验后**由本专线直推生产 D1 生效**（用户在 `01` 或 `03` 发 **「确定」** 即调 `prts-ops candidates-pending` 免人工挑拣全自动精筛、补全 15 回合节奏、入库并经 `candidates-resolve` 结案防重；免进 `05` 排队，临时文件走 `work/` 零源码改动）。
  4. **`04｜用户工单 & 社区反馈`**：只读排障；**纯答疑/排障私密工单由本专线直推结单**，**依赖新版本上线的工单结单与全站更新公告统一挂入 `05` 随发版同步推**（实锤代码 Bug 转交 `01`/`02`）。
  5. **`05｜发布总闸 & 集中推送`**：唯一发版审批台——汇总展示 `01`/`02`/`04` 待推看板（打标 `[前端热更可发]` vs `[涉原生底壳·仅测试]` 并预拟合规 `notes`），**未获用户在 `05` 拍板严禁推送**；开推前必过 `git status` 干净门禁（主目录有他线未提交编辑时用临时 `git worktree` 基于干净 `HEAD` 隔离打包），一站式合并执行双源热更、网页/Worker 部署与联动工单结单/公告；**每次正式重新发布新版本（或变更网盘/Mirror酱等对外渠道）时，必须同步更新 `README.md` 与 `.github/readme/` 版本标识（最新版本号、安装包名、Mirror酱/网盘链接、核心更新亮点与升级须知）并推送 `origin/main`**。
  6. **`06｜需求预演 & 产品想法`**：独立脑暴与交互原型沙盒——只读主仓源码，在仓外 `scratch/` 输出浏览器可打开的 HTML 原型验证手感（不污染仓库），阶段结论沉淀至 `docs/*_DESIGN.md`，定型后输出规格单转交 `01`/`02` 实装（**HTML 原型仅锁定坐标泊位与交互状态机，实装必须 100% 重绘为 PRTS 原生 `2px` 锐角、`3px` 主题色左边框、顶底全宽齐平与桌面双列工业终端语言，严禁照搬原型圆角胶囊窄卡或外露 `6dp/48dp` 等规格术语**）。
  7. **`07｜宣发视频 & 物料制作`**：抖音（`9:16` 竖屏 / `3:4` 主页安全区 `y=232..1662`）与 B 站/小红书（`16:9` 横屏）`60fps` 推荐/教程视频、双端封面、SRT 字幕与零外链三平台文案制作——只读主仓源码，录屏渲染管线与成片走仓外或忽略目录（`work/promo-*`、`release/`），零源码改动且严禁将音视频或临时脚本入 Git。
- **快捷口令「上班」/「下班」与自动换班（在 `01｜总控` 触发）**：「上班」执行 `git fetch origin && git status --short` → 干净则 `git pull --ff-only` → **重读**最新 `AGENTS.md`、`.agents/skills/`、[docs/HANDOFF.md](docs/HANDOFF.md) 与近 10 条提交，自动补建/置顶缺失的 `02~09` 专线并体检全线 `itemCount`：闲置且漂移/黄线的 `Astra` 专线经 `t3_thread_send(freshContext: true)` 原地刷新，命中红线的主控/重媒体线（`01`/`07`）或超 `4,000` 步线程走纯文本接力胶囊（含刚完结/待看回执摘要）新开接班、同步 `work/t3-threads.local.json`（含 `history` 谱系链）并由新线首回合亮出回执且确认旧线已结束再归档旧线，输出 ≤5 行简报；「下班」巡检收拢 `02~09` 状态（将 `06` 未完预演归档进 `docs/`）并确认无运行中任务，有源码改动时跑完 `npm test` 与三端构建（`dist/` 留 `stronghold`），覆写 [docs/HANDOFF.md](docs/HANDOFF.md) 七线快照（保留 `05` 未发版待推池）推送 `origin/main`，返回 commit hash 与 3 行摘要。任意专线命中红线且任务完全闭环、最终回执已发出后换班，随时支持口令「换班」「归档接续」（在途 `running`/未完子任务禁动，**严禁旧线在自身运行回合对自己调 `archive` 防 T3 强杀流吞回复，须先建新置顶、旧线发完回执自然结束，再由新线亮出待看回执并确认旧线 idle 后归档旧线**）；**跨线投递前必实时读 `work/t3-threads.local.json` 取最新 `threadId`（禁复用旧记忆 ID），误发至 `[归档` 旧线时旧线禁干活、原样加 `[自动改寄自归档旧线]` 转发新线，且跨线仅走 `t3_thread_send`（严禁 `computer-use`/键鼠模拟操作 T3 窗口，无工具权限时改落盘 `work/inbox/` 并附目标新线 `link`）**。

## 4. 数据隔离、盲测验收、长青热更与线上铁律

- **描框底层已定型与分层排障**：公司接续先读 [3.3.2 R4 交接](docs/CLIENT_332_R4_HANDOFF.md) 和 [项目记忆 §4.4](docs/PROJECT_MEMORY.md#overlay-r4)，改动四端客户端前后运行 `npm run check:overlay`。普通业务、校准交互或数据需求不改取帧、定位、遮挡、显隐、锁档和对应规则；共享入口仅复核相关差异并保留既有未提交改动；确需调整底层须按「协议数据→窗口/通道→识别→绘制」逐层定因并单独验证（严禁在脆弱像素启发式上叠补丁或直接刷新基线）。
- **赛季/序列隔离与解包同源校准**：多序列并存时**默认严格仅展示当前活跃序列（如 `seq1`）**，历史归档序列（`seq0`）须经独立开关显式切换且在全端（桌面/MuMu 抽屉/安卓/无线副屏/网页广场/分享码）物理隔离不串池；新增干员或更新解包表时，必须连带单测全量校准衍生静态规则（转职合成底材干员、特殊盟约/策略人数结算、禁选适配评分、首领 DPS 棋子映射）并核验四件套（`public/assets/avatars/` 本地头像 + `--include-assets`、`operatorReference.json`、双端卡片角标、拼音/俗称单测）；大图进 IndexedDB/R2，严禁塞入 `localStorage`。
- **多模型协作、项目记忆、盲测验收与反假绿灯**：跨 `> 3` 文件排查必先只读侦察；动代码或派单前必按 `.agents/skills/project-memory` 查 [docs/PROJECT_MEMORY.md](docs/PROJECT_MEMORY.md) 命中雷区并过 `.agents/skills/project-plan-checklist` 五关，多批次反馈记入 [docs/WORK_PLAN.md](docs/WORK_PLAN.md)；多模型路由与档位遵循本机全局规则（不入 Git，双机独立）；UI/图标优先复用既有图鉴资产（禁手绘替代）；涉及安卓系统窗口（全屏取点/系统栏/手势避让/预测性返回）或 Electron 进程自愈链路，**严禁以桌面 stub 单测或脚本模拟冒充真机/真实运行态已验**，回归单测必须传入与真实生产入口一致的选项对象，未真机实测项须如实标明边界且禁擅自改 `05` 锁定版号或漏报同批提交；大范围 UI/战报改动须拉起未注入草图预设的独立真窗盲测（四主题 × 三字号 × 关键视口及缺包/中途淘汰边界）；**HUD、实时面板与离线导出（PNG/HTML）必须复用同一数值计算口径**。
- **长青底壳、签名发版、双源热更与公告保密红线**：可变参数与纹理规则优先从活跃热更槽热读（须做完整多文件指纹缓存，**严禁在 UI 主线程轮询执行 `realpath()`/`stat()` 或跨线程裸关 `ImageReader` 等原生流**）；`android/src/` **严禁显式同包 `import com.prts.stronghold.mobile.*`**（防 Lite 改包编译失败）；原生层改动攒齐在测试底壳打磨成熟后再合并发正式版（严禁拿 UI 热更硬修底层断连；重编前必检目标 `.exe` 进程锁）；正式发版必按实包核验 Android 签名证书与版本码（换签须在 Release/公告明示老用户先导出备份再卸载重装），Mirror酱附件沿用四端英文无 `v` 名且版本号强制三段 `X.Y.Z`；推热更严格遵循 `.agents/skills/prts-kv-hotupdate`（公开端放量须获用户在 `05` 明确拍板）；**公开热更说明与网站公告仅描述当前公开底壳实际生效改动，严禁透露未发布测试底壳版本或“需重装新底壳生效”预告**。
- **线上边缘、网络排障与 D1 增量同步**：现网为**腾讯云 EdgeOne 主通道（`origin-*.prts325.top` 回源）+ Cloudflare（`.ggff.net` 旧壳保底，禁作新数据持久化 URL）**；网页 HTML 路由须配 `public, max-age=0, s-maxage=300, stale-while-revalidate=600`（禁 `no-cache`），校验 `EO_ORIGIN_SECRET` 后采信 `EO-Connecting-IP`，云套餐关自动续费并设日流量封顶熔断；断连按「本地代理残留 vs 线路重置 vs 严控省网未备案拦截（DNS 污染 `127.0.0.1` + TLS SNI `RST`）」分诊，安卓黑盒断连发零隐私诊断包（`release/PRTS-NetDiag-Android.apk`）取证；重试须封顶总超时且外层 `AbortSignal` 不掐死内层回退，非幂等 `POST` 禁超时盲重发；**直写生产 D1 同步表时 `updated_at` 必由 SQL `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` 生成，验收必实测带 `?since=` 的增量接口**（见 `.agents/skills/skland-import`）。

## 5. 人机交互、主题、性能与本机环境

- **零基础友好交互与控件规范**：面向普通玩家保持克制直观，PC 端不堆砌冷门键盘热键，多段全局思路/攻略提供可点击详情弹窗（禁仅靠 hover 藏字），后台自动轮询/识图须先校验目标游戏界面特征（非目标界面静默休眠）并配阶段状态提示；多维筛选用图文抽屉替代原生 `<select>`，短选区干员优先正方形头像，含输入侧栏禁 `useDragScroll` 且 `textarea` 设 `resize: none`，展示字段与核心开关同源联动。
- **四主题变量、切页保活与首屏分包**：全端样式严走四套终端主题语义变量（禁写死深黑底色块，Canvas/SVG 切主题实时重取色并用 WCAG 相对亮度控字色）；100+ 条目页按需挂载 + `hidden` 保活（配 `[hidden] { display: none !important; }`）+ `React.memo` + 图片 `loading="lazy" decoding="async"`；网页端大词典（`data-opref`/`data-encyclopedia`）严禁进入首屏 `modulepreload`。
- **字体、Canvas 导出、视觉防抖、24 MiB 媒体防卡死与本机环境**：全端统一本地 `MiSansVF` 子集分片（离线导出 PNG/HTML 须内联字体与当前 `data-theme`）；2× HiDPI 海报/长图禁 `…` 截断、清洗 `【推导】` 前缀、每次 `fillText` 前重置 `fillStyle`、关键词图标按词长降序匹配；实景叠加兼顾亮暗底深色描边与悬停透传，**视觉门控与探测状态位须带多帧防抖且切态即复位脏标记**；**严守 Antigravity 单请求 24 MiB 媒体内联红线（历史看图与上传图每轮全量重放，原图累计 ~17–18 MiB 会锁死会话）：大 `.mp4` 必先用 `ffmpeg` 抽帧/低码率切片（禁直读），看图禁连续直读 `1 MB+` 原图或生图原稿，先压为 `≤ 1280px` / `≤ 250 KB` JPG 且同批 `≥ 2` 张先拼 `1` 张编号网格图仅 `read_file` `1` 次，机械像素质检先跑 Python 断言、大批量看图/盲测隔离给子代理；逼近估算累计原图 `≥ 14 MiB`（常规小图 `≥ 35` 张）、长会话超限或报 `request inline media budget exceeded` 时禁硬发“继续”，立即按换班协议由新线亮回执后无损归档接力**；Windows 便携端切版判定以真实进程存活为准（不单靠旧缓存目录文件锁）；Windows 检索用 `Select-String`/`git grep`（无 `rg`）、联网走 `curl.exe -4`、`node -e` 走 stdin/临时文件、Node 子脚本调前端构建直走 `process.execPath + node_modules/vite/bin/vite.js`（禁无 `shell` 调 `npm.cmd` 防 `EINVAL`）、PowerShell 5.1 读 JSON 必带 `-Encoding UTF8`、Electron 离屏截图清 `ELECTRON_RUN_AS_NODE` + `offscreen: true` + `Start-Process -Wait` + 临时 `userData` 放短路径 `work/` 且窗高 `≤ 900px`。
