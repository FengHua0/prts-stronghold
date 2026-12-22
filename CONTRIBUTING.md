# 参与 PRTS Stronghold 开发

欢迎提交修复、功能和文档改进。一个 Pull Request 尽量只解决一个问题，方便复现和审阅。

## 贡献流程

1. Fork 本仓库，将自己的 Fork 完整克隆到本地，保留 Git 历史供基线检查使用。
2. 从最新的 `main` 创建独立功能分支，例如 `git switch -c fix/report-filter`。
3. 完成修改并运行下方自检。修复缺陷时，请尽量补上能复现问题的回归测试。
4. 按 Conventional Commits 格式提交，例如 `fix(report): 修复筛选后列表未刷新`。
5. 将分支推到自己的 Fork，向本仓库的 `main` 发起 Pull Request。

请在 PR 中说明问题、改动和验证结果。涉及界面时附脱敏截图，注明测试平台和未验证的场景。

## 目录速览

| 目录 | 内容 |
| --- | --- |
| `src/` | 桌面端、移动端、网页广场及共享前端逻辑 |
| `electron/` | 桌面主进程、窗口和系统集成 |
| `android/` | Android 原生应用与 WebView 桥接 |
| `products/` | 完整版和 Lite 的品牌、资源及产品配置 |
| `cloudflare/` | Worker、数据库迁移和服务端测试 |
| `scripts/` | 构建、校验及开发辅助脚本 |
| `tests/` | 跨模块与平台回归测试 |

## 本地开发

准备 Node.js 22.12+、Python 3.12 x64 和 JDK 17。在仓库根目录安装依赖：

```sh
npm install
```

按需启动开发服务器，同时预览两个入口时请分别使用两个终端：

```sh
npm run dev        # 完整版前端，端口 3000
npm run dev:plaza  # 网页广场，端口 3002
```

## 提交前自检

```sh
npm run check:overlay
npm test
npm run build:telemetry && npm run build:plaza && npm run build
```

描框检查会对比工作区和暂存区。未修改游戏描框底层时，核心差异应为 0。
关联文件有提示时，核对本次改动是否影响取帧、定位、遮挡或显隐调用。不要为消除提示而刷新基线。

`npm test` 依次执行类型检查、TypeScript、Node.js、Python 和 Java 测试。
三次构建依次生成 Lite、网页广场和完整版，最后 `dist/` 保留完整版，`dist-plaza/` 保留广场。
修改使用手册后，请在广场构建完成后运行 `node --import tsx --test src/plaza/docs/manual.test.ts`。

## Cloudflare Worker

本地前端开发和单测无需部署 Worker。需要配置 Worker 时，将
`cloudflare/wrangler.example.toml` 复制为 `cloudflare/wrangler.toml`。
替换示例域名、Worker 名、D1 名称和 ID、KV ID、R2 桶名、GitHub 仓库及管理员邮箱，
保留代码依赖的绑定名。实际配置仅保留在本地。

## 提交前检查隐私

- 禁止提交密钥、令牌、签名文件、环境变量文件或真实的 Worker 配置。
- 不要提交 `dist/`、`dist-plaza/`、`work/`、`release/` 或安装包。
- 禁止提交含玩家个人信息的战报、抓包、日志或截图。复现数据请使用虚构样例。
