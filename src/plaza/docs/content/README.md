# 使用手册内容契约

首版核对 `v3.25.0`（`6de7dd5`）。本目录存放使用手册纯数据，脱敏截图放在 `public/assets/docs/`。不要在正文里写 JSX、HTML、样式、内部工单、测试入口或未发布计划。组件、路由与检索位于上级 `src/plaza/docs/` 目录。

- `schema.ts` 定义 `Chapter → Article → Section → Question`。`index.ts` 是独立站与广场唯一的章节索引。新增文章放入对应数组即可；新增分组在 `chapters` 中登记。`start` 用于首页的四个系统入口。可选 `short` 只缩短目录标题，缺省用 `title`。
- 文章 `slug` 全局唯一；同一篇里小节与问题共用 `id` 空间。只用小写英文、数字和连字符。标题可以改，已分享的标识不要改或重用。合并旧问题时保留旧标识和指向新步骤的链接。
- 路径为 `/docs/<slug>#<id>`。`related` 只填文章 slug，`links` 是 `[标题, 站内路径或 HTTPS 地址]` 数组。问题的 `target` 指向完整教程，`featured: true` 在首页显示。私密反馈使用 `/board?private=1`。
- 每条问答给出玩家问法、适用端、结论和第一步，详细操作只在教程维护。先查旧词条，常见说法放进 `aliases`，每种写法一项。客户端状态按原文写在 `entries`、`text` 或 `answer`。正文、小节、问答、图片说明和视频信息自动参与检索。
- 小节可用 `download: true` 调起统一下载渠道，不在正文维护渠道地址。一个小节的操作段限选一种：`steps: string[]`、`guideSteps: GuideStep[]` 或 `platforms: PlatformGuide[]`。每个 `GuideStep` 填 `title`、`action`、`expected`、`issue` 和失败时可直达的 `target`（同问答）。标题、动作、预期、问题均可检索。
- `PlatformGuide` 填 `key`（`windows` / `android` / `lite` / `web`，同小节不重复）、`label`、`checks: string[]` 和 `steps: GuideStep[]`。自检不拦截阅读，只在当前篇保留。例：`/docs/choose?platform=android#first`。首页设备入口优先定位 `choose` 中对应平台的操作段，没有则沿用 `start` 文章。
- `Section` 与 `Question` 均可添加 `images`、`videos`，普通和分平台 `GuideStep` 都可加 `images`。没有核实过的素材就省略。截图或脱敏程序模拟标注图放 `public/assets/docs/<slug>/`，`src` 用 `/assets/docs/<slug>/<name>.webp`，文件名用英文数字、下划线或连字符。填原始像素 `width`、`height` 和可检索的 `caption`。遮掉昵称、账号、通知、设备地址和配对信息，改图换文件名以避开长缓存。
- 视频只允许 `https://www.bilibili.com/video/<BV号>` 或 `av` 号，分 P 附 `?p=2` 等正整数。每项填写 `title`、`duration`（如 `01:05`）、`part`（如 `P2 · 对齐商店框`）和 `url`。不放本地视频、短链或内嵌播放器。

在仓库根目录依次执行：

```powershell
npm run build:plaza
node --import tsx --test src/plaza/docs/manual.test.ts
node --test cloudflare/worker.test.mjs
npm test
```

专项测试读取刚构建的双入口，核验文章和单问链接、平台步骤、别名与状态检索、媒体路径和首屏分包。提交前实看两壳的小节直链、手机目录和图片放大效果，标明核对版本与依据。
