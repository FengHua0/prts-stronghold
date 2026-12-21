---
name: prts-kv-hotupdate
description: >-
  Build, upload, merge, and verify Aliyun OSS + Cloudflare KV dual-source hot-update patches
  for PRTS Stronghold and Stronghold Lite across active native versions (test shell -> current public release).
  Activate ONLY when pushing a hot-update per user instruction or authorized test-shell self-test flow.
---

# PRTS 阿里云 OSS + Cloudflare KV 双源热更新 SOP

## 适用触发场景
- **双机接续**：先查 `git config --get prts.role` 和当前分支。家里研发工作区（角色 `home` 或 `codex/home-*` 分支）只做本地模拟与待推单，不执行下文测试秒推或线上写入。「申请热更」不代表已经放行。公开补丁由 `05` 选一台机器，核实用户批准的范围、已合并的干净主线提交和两源当前清单，发布前复读目标条目与保留条目。若另一端已更新清单，先基于最新内容重新合并，避免旧清单回写。详见[双机开发与交接](../../../docs/HOME_DEVELOPMENT.md)。
- **集中发布总闸与测试通道分工**：公开端发版由 **`05｜发布总闸 & 集中推送` 独占执行**——日常 `01`/`02` 完成代码改动并通过单测入 `main` 后**严禁自行推公开热更**，统一向 `05` 投递待推单并在用户明确拍板后合并推送（开推前必核 `git status --short`，若主目录有其他专线未提交编辑，必须使用临时 `git worktree` 基于目标干净 `HEAD` 隔离构建，发完清理 worktree）；**当用户本机已打开当前测试底壳验收纯 `src/` 渲染层改动（零 `electron/*.cjs` / 原生层修改）时，优先直接走测试通道热更（~30s 闭环）替代反复重编百兆 EXE**。
- **双层通道体系（以线上现网 `manifest.json` 与 `docs/HANDOFF.md` §4 为准；历史旧版 `3.0.x` 及更早通道已退役）**：
  1. **测试底壳通道**：桌面/安卓测试壳改动验证通过后，仅向当前活跃测试底壳版本号（补丁号 `<native>-p<N>`）推送测试热更；
  2. **现网公开通道（当前公开底壳 `v3.2.5`，后续随正式发版滚动更新）**：测试验收无误并获用户在 `05` 明确放量指令后，按指定公开底壳范围推包放量。

## 执行步骤
1. **拉取线上现网基线**：用 `curl.exe -4` 请求各目标平台 `GET /v1/manifest.json?product=<p>&platform=<pl>&channel=stable&native=<ver>`，原样锁定非本次升级版本的 `uiByNative` 条目（推测试端时锁死现网公开版；推公开版时锁死其余保留通道）。
2. **盘点底壳缺失增量资源（覆盖全部 7 个默认排除目录）**：先确定目标原生底壳对应的基线提交 `<baseCommit>`（以现网发包 commit 为准），对比 `<baseCommit>..HEAD` 新增或修改的被默认排除目录文件：
   `git -c core.quotepath=false diff --name-only --diff-filter=AM <baseCommit>..HEAD -- public/assets/aistudio public/assets/avatars public/assets/battlefields public/assets/bgm public/assets/bonds public/assets/fonts public/assets/strategies`
   去掉 `public/` 前缀后完整拼入 `--include-assets`（每次发包均须全量携带该底壳发版后新增/修改的增量资源，防止槽位替换丢字体/丢图；同时核验目标底壳的 ZIP 体积上限 `≤ 24 MB`、解压总大小 `≤ 30 MB` 以及**文件总数上限**——注意老底壳曾硬编码 `≤ 500` 而当前 `dist/` 已超 `500` 文件，向老底壳推全量资源包前必先核对实际文件数避免超限拒收）。
3. **构建、防缓存冲突命名与公开说明保密**：
   - 执行对应产品构建后调用 `node scripts/build-hot-patch.cjs`，使用从未被边缘缓存过的全新 URL 路径（主 `ui.url` 走 `https://api.prts325.top/releases/<url-tag>`，国内双源加速统一传 `--mirror-url-base https://prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com/releases/<url-tag>` 生成可选 `mirrorUrls` 且不改动 Ed25519 签名；支持增量底壳可额外传 `--delta-base <实包增量基线或上一版已签zip>` 同步产出 `Ed25519` 签名的 `<basename>.delta.zip` 与 `ui.delta` 内容寻址跨槽增量包——**首次 `--delta-base` 必须取自实包（桌面 ASAR `dist/`、安卓经 APK 核对排除 `catalog/` 4 份根层词表的基线 ZIP），严禁拿普通网页构建目录直接作安卓首次基线**；同一原生版本所有批次与 APK 签名共用同一 UI 补丁，不可按签名/批次分流）。
   - **公开端 `notes` 保密红线**：向公开端发包时，`notes` 仅描述该公开底壳实际生效的更新内容，**严禁透露未发布的测试底壳版本、未生效原生功能或“需重装新底壳才生效”预告**（仅在正式新安装包已发布、停更旧底壳末版补丁时才写换包引导）。
4. **双源上传（OSS 镜像 + KV 主源 + OSS 静态签名清单兜底）与合并清单**：
   - 先运行 `node scripts/upload-oss-patch.cjs --file <zipPath> --key releases/<url-tag>/<zip>` 同步至阿里云杭州 OSS（若生成了 `<deltaZipPath>`，同步上传 `releases/<url-tag>/<deltaZip>` 与 KV `PUT /v1/admin/releases/<url-tag>/<deltaZip>`；默认读 `work/secrets/aliyun-oss.json`，自动做 IPv4 匿名 `GET` 长度/SHA-256/`Accept-Ranges` 校验，严禁回显 AK/SK）；
   - 再向 Cloudflare KV `PUT /v1/admin/releases/<url-tag>/<zip>` 上传同份包体作为保底主源（始终保留 `ui.url`）；
   - 将新签名条目与第 1 步锁定的其余版本条目合并后 `PUT /v1/admin/manifest`（仅写入 `uiByNative`，顶层 `ui` 与 `data` 置 `null`；若同步有更高正式原生底壳发布且希望未填 Mirror酱 CDK 的用户回退官网下载页，按约定维护顶层 `native`），并同步调用 `node scripts/upload-oss-patch.cjs --file <mergedManifest.json> --key manifests/<product>-<platform>-stable.json` 更新杭州 OSS 静态签名清单镜像（供客户端在严控省网主 API 受阻时无感回退秒检）。
   - **一键熔断应急预案**：遇阿里云 OSS 异常刷流可在控制台开启 Bucket「阻止公共访问」（返回 HTTP `403`），客户端自动熔断并无缝回退 `ui.url` 完成热更。
5. **端到端闭环校验与复位**：
   - 轮询请求目标与保留通道线上 manifest（先带时间戳验源站落库，**再必须使用 `curl.exe --noproxy "*" -4` 直连国内 EdgeOne 节点请求客户端同款无 `_t` / 无 `channel` 地址 `GET /v1/manifest.json?product=<p>&platform=<pl>&native=<ver>`，禁止只经本机代理验海外 POP，确认直连 `EO-Cache-Status` 已刷新为新补丁号后再通知用户点检查更新**），断言目标通道与保留通道的 `version`、`min/maxNativeVersion`、`sha256`、`signature`、`mirrorUrls`；
   - 实包下载新 `ui.url`（带 `-D` 响应头），断言字节长度、`sha256` 完全一致且 `x-prts-asset-origin: kv`，并核验 OSS 返回 `ok: true` 与 `acceptRanges: bytes`；
   - 若期间构建过 `telemetry`，末尾必须执行 `npm run build` 使 `dist/` 停留在 `stronghold`，清理 `work/hot-patches/` 临时包，并同步更新 `docs/HANDOFF.md` 推送 `origin/main`。

## 避坑检查点
- [ ] 本次修复是否仅涉及渲染层 `dist/` 或热更槽可热读配置（改 `electron/*.cjs` 主进程或安卓原生白名单/CSP 须进测试底壳而非硬推公开 UI 热更）？
- [ ] 是否原样保留了其余活跃通道的现网 `uiByNative` 条目，且顶层 `ui` 保持为 `null`？
- [ ] 目标 URL 是否为全新路径，`--include-assets` 是否带齐目标底壳基线以来的增量文件，且总文件数/体积未超目标底壳硬上限？
- [ ] 面向公开端发包时，`notes` 是否严格未透露任何未发布测试底壳或未生效原生功能？
- [ ] 客户端同款无参 manifest URL 边缘缓存、OSS `mirrorUrls` 与 KV `ui.url`（`x-prts-asset-origin: kv`）双源实包 SHA-256 校验是否均通过，且本地临时包已清理？
