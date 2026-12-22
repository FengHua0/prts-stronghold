# 使用手册内容契约

首版核对 `v3.25.0`（`6de7dd5`）。`10` 维护本目录的纯数据和 `public/assets/docs/` 脱敏截图。不要在正文里写 JSX、HTML、样式、内部工单、测试入口或未发布计划。组件、路由与检索由 `02` 维护。

- `schema.ts` 定义 `Chapter → Article → Section → Question`。`index.ts` 按显示顺序汇集章节。新增文章放入对应数组即可；新增分组在 `chapters` 中登记。`start` 只用于首页的四个系统入口。
- 文章 `slug` 全局唯一；同一篇里小节与问题共用 `id` 空间。只用小写英文、数字和连字符。标题可以改，已分享的标识不要改或重用。合并旧问题时保留旧标识和指向新步骤的链接。
- 路径为 `/docs/<slug>#<id>`。`related` 只填文章 slug，`links` 是 `[标题, 站内路径或 HTTPS 地址]` 数组。问题的 `target` 指向完整教程，`featured: true` 在首页显示。私密反馈使用 `/board?private=1`。
- 每条问答给出玩家问法、适用端、结论和第一步，详细操作只在教程维护。先查旧词条，常见说法放进 `aliases`，每种写法一项。客户端状态按原文写在 `entries`、`text` 或 `answer`。正文、小节、问答、图片说明和视频信息自动参与检索。
- `Section` 与 `Question` 均可添加 `images`、`videos`。没有真实素材就省略。图片放 `public/assets/docs/<slug>/`，`src` 用 `/assets/docs/<slug>/<name>.webp`，文件名用英文数字、下划线或连字符。填原始像素 `width`、`height` 和可检索的 `caption`。遮掉昵称、账号、通知、设备地址和配对信息，改图换文件名以避开长缓存。
- 视频只允许 `https://www.bilibili.com/video/<BV号>` 或 `av` 号，分 P 附 `?p=2` 等正整数。每项填写 `title`、`duration`（如 `01:05`）、`part`（如 `P2 · 对齐商店框`）和 `url`。不放本地视频、短链或内嵌播放器。

在仓库根目录依次执行：

```powershell
npm run build:plaza
node --import tsx --test src/plaza/docs/manual.test.ts
npm test
```

专项测试读取刚构建的广场，核验文章和单问链接、别名与状态检索、媒体路径和首屏分包。提交前实看本次改动的小节直链、手机展开和截图脱敏效果，标明核对版本与依据。正式部署经 `05` 放行。
