# PRTS Stronghold `v3.3.0` 内测改革活体工作清单（Work Plan）

> 基线提交：`618b71e` ｜ 目标测试版：`v3.3.0`（未获 `05` 拍板不对外正式发版）
> 验收红线：严格区分 **`[单测/编译绿]`** 与 **`[真机/实机已验]`**，未真机实测项严禁提前打真机勾。

---

## Batch 0 · 工程防返工基建（当前）
- [x] 新建 `.agents/skills/project-memory/SKILL.md` 与 `docs/PROJECT_MEMORY.md`（沉淀 M1–M6 历史雷区）
- [x] 新建 `.agents/skills/project-plan-checklist/SKILL.md` 与 `docs/WORK_PLAN.md`（本清单）
- [x] 更新 `AGENTS.md`：接入开工前查记忆/清单门禁 + 大 `.mp4` 先 `ffmpeg` 抽帧 & 400–500 轮分叉防卡死规则（保持 `≤ 45` 行）

---

## Batch 1 · Android 体验核心改革（`#9` `#4` `#6` `#1` + 隐雷 B/C）
- [ ] **#9 [P0 · Android 录屏与出框解耦]** 废除常驻 `MediaProjection` 显示门禁（常态 0 录屏、0 发烫、0 隐藏系统通知）；协议驱动左框/商店框显示；`MediaProjection` 仅在盟约 OCR 扫图时瞬时拉起、扫完立刻 `stop()`；首次进局首次见框时顶栏下方轻确认一次「位置准确 / 有偏移·去校准」，校准全程零录屏授权
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [ ] **#4 [P1 · Android 左伴生条误藏卡「待确认」]** 随 `#9` 彻底取消默认常驻像素门控，根治正常棋盘左条突消失卡「待确认」（保留手动一键藏左/显左）
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [ ] **#6 [P0 · Android 校准全局记忆]** 将 `OverlayCalibrationState.Screen.key()` 从 7 维压平为 2 维规范画布键 `max(w,h)x min(w,h)`（兼容旧档案平滑迁移），正反横屏/系统栏波动全局永久通用
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [ ] **#1 + 隐雷 B [P1 · 红魔 9 Pro+ 抽屉展开白屏]** `FLAG_HARDWARE_ACCELERATED` + 对局内收起 `View.GONE` 保活 + `onPause/onResume` 对称 + 原生 1px relayout 与 Web 2-rAF 双层唤醒 + 悬浮窗 CSS 去 `100dvh` + `WebViewClient.onRenderProcessGone` 自动重建兜底
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [ ] **隐雷 C [配置同源]** 同步更新 `public/catalog/android-overlay-rules.json` 与 `OverlayVisibilityRules.java` 默认值
  - 单测/编译：[x] ｜ 真机实测：[ ]

---

## Batch 2 · 四端描框统一 + PC 去闪 + 回大厅重置（`#2` `#3` `#8` `#5` + 隐雷 A）
- [ ] **#2 [P1 · 差 1 追金未触发（烈夏 2 只）]**
  - Android：`BattleCaptureState.java` `pieceIds` 变动必置脏并立即 `pushToOverlay()`
  - PC：`src/desktop/shopTargetStore.ts` 放开完整版任意未禁非 `hold` 对子（`ownedNormal >= 2`）触发「差 1 追金」，四端口径完全一致
  - 单测/编译：[x] ｜ 真机/实机已验：[ ]
- [ ] **#3 [需求 · 四端默认「盯场上未精锐」]** 升级为四端统一持久化动态开关（默认开启，自动实时追踪场上+整备区未精锐干员，升金/卖出自动移出），Android Full/Lite 与 PC Full/Lite 均支持一键开关
  - 单测/编译：[x] ｜ 真机/实机已验：[ ]
- [ ] **#8 + 隐雷 A [P1 · PC 官服左伴生条实战狂闪 & 等队友期不显示]** PC 左伴生条改由协议主干驱动常亮；视觉避让仅针对干员详情页等明确遮挡且采样 ROI 显式避开自身浮层（或优先目标窗口捕获），**严禁加 `WDA_EXCLUDEFROMCAPTURE` 确保 OBS/ShadowPlay 录屏可见**
  - 单测/编译：[x] ｜ 实机已验：[ ]
- [ ] **#5 [需求 · 回大厅一键重置阵容为初始化]** 移动端/悬浮抽屉补清晰「重置阵容」入口（绝不清战报），且协议进入 `end` 回大厅时顶部出现「上局已结束」与「重置阵容 · 准备新局」按钮
  - 单测/编译：[x] ｜ 真机已验：[ ]

> 2026-12-14 验证：`npm test` 五层通过（Node 缺本地 OCR 截图跳过 1 项），Android SDK 36 双产品 `javac`、Lite → Full 构建通过。PC 为模拟帧，移动端为 Electron 离屏模拟桥，未替代官服录屏与 Android 真机验收。

---

## Batch 3 · Android VPN 抓包稳定化（`#7`）
- [ ] **#7 [P1 · 红魔 9 Pro+ 开抓包偶发明日方舟「登录认证已失败，请重新登录」]** 修复 `StrongholdVpnService.java` 与 `PacketCodec.java` 4 处实锤隐患：
  1. 空闲超时放宽至 `>= 600s` + 启用 `SO_KEEPALIVE`，禁止对空闲 443/HTTPS 长连接主动砸 `TCP RST`；
  2. 上游 socket `protect()` 后绑定当前稳定物理网（`Network.bindSocket`），抑制双网加速/切网导致的出口 IP 跳变；
  3. 修复 `outOfOrder` TreeMap `(a,b)->a-b` 32 位序号回绕比较器，并补齐 `WSCALE` / 合理发送窗口与大包/分片容错；
  4. 补充 JVM 专项回归单测覆盖上述 4 项。
  - 单测/编译：[x] ｜ 真机实测：[ ]
- *(长期备选观察项：若 Batch 3 后极端机型仍偶发异常，再评估以 Apache-2.0/BSD 成熟用户态栈 `lwIP`/`smoltcp` 替代手写 Java TCP 栈。)*

> 2026-12-14 验证：`npm test` 五层通过（Node 缺本地 OCR 截图跳过 1 项，Android Java 14 套含 `VpnTransportTest` 166 项检查），SDK 36 双产品 `javac`、Lite → Full 构建通过，`dist/` 为 `stronghold`。JVM 回环验证了保活与半关闭；红魔 9 Pro+ 双网共存、主网掉线重连、长局登录态及对局结束通知仍待真机实测。

---

## 发包验收收口
- [x] 重编四端 `v3.3.0` 测试包（基线 `702c931`，Android Full `vc=34` / Lite `vc=13` + Win64 Full/Lite）验签归档至 `release/v3.3.0/`，并直传阿里云杭州 OSS 私有测试直链（`releases/test-v330-702c931-e1ce331a/`）通过匿名 Range GET 校验（未触碰任何线上公开通道；待回家真机与粉丝实测）
- [ ] 真机/粉丝复测通过后清理 `docs/R4_AUDIT_HANDOFF.md`，向 `05｜发布总闸` 报送最终待放行基线

---

## Batch 4 · PC 遮挡、四端离局与准备人数、UU 回环采集
- [ ] **P1-B1 · PC / 模拟器**：长按只冻结坐标学习并保护校准；详情短蓝条、中央暗遮罩、交流面板、观战灰条和未被遮挡的退出红标独立判断，两帧确认整组左标隐藏与恢复。禁用左标亮度投票，不改录屏可见性和定位底层。
  - 单测/编译：[x] ｜ 官服及模拟器实测：[ ]
- [ ] **P1-B2 · PC / Android Full 与 Lite**：终局、离局、停抓时停止上一局左标和货架，顶部回待机；阻止重连时旧载荷或节流尾帧复活，保留主控台历史战报和校准。
  - 单测/编译：[x] ｜ 四端真机/官服实测：[ ]
- [ ] **P1-B3 · 四端及无线副屏**：人数与席位号分开表达为「2/3 · 2号未准备」或「等2号」；存活人数 = 就绪 + 未就绪，只有唯一未就绪者才显示席位号。
  - 单测/编译：[x] ｜ 四端真机/官服实测：[ ]
- [ ] **GH-#2 · Windows 采集**：保留游戏进程的回环和非回环连接，补无绑定地址的 Npcap 回环设备选择；仅有健康外网接收器时对失败的回环地址退避 15 秒，外网丢失立即重试。
  - 单测/编译：[x] ｜ UU / Clash TUN 实机实测：[ ]

> 2026-12-15 工程验证（基线 `72bb46b`，待主控收口）：`npm test` 退出 0，类型检查通过，TS 521 项、Node 270 项、Python 116 项、Android Java 14 套通过；Node 缺本地 OCR 截图跳过 1 项。SDK 36 双产品 `javac`、Lite → Full 构建均退出 0，`dist/` 已恢复 `stronghold`。Android 为 JVM 回归，UU / Clash 为合成流量和模拟接口，未做真机或官服验收。

> 2026-12-15 离线回放：按实录画面校正标签。正常 10、11.4、18、28、50、66、68.5 秒共 7 帧；干员详情 6、10.9、12.5、67.5、70 秒，装置详情 70.5、70.8、71 秒，交流 20 秒、同盟 36 秒、观战 38 秒、ESC 72 秒共 12 帧；结算、大厅原图各 1 帧缩至 1920×1080。编译后的 C# 内置规则与 JSON 规则各 21/21，正常样本重复检测 6 次均可见，遮挡/离局样本第二次起隐藏。静帧重复采样不等于连续实局验收。

## Batch 5 · Android 按需避让、顶栏与输入、无线网页副屏主机
- [ ] **P1-B1 · Android Full / Lite**：协议独立出框。可选无障碍以游戏前台和外点触发两帧避让；详情和遮罩收起整组左标及底框，切出游戏收隐。保留手动藏左、点选和二维校准记忆，说明权限、降级和受限设置。
  - 单测/编译：[x] ｜ 红魔 / 平板实局、授权与撤权、通知和耗电：[ ]
- [ ] **P1-F3 · Android HUD**：移除右侧黄条及侧滑热区，只用顶栏和悬浮球切换抽屉。
  - 单测/编译：[x] ｜ 横竖屏切换、收球和右缘触控真机：[ ]
- [ ] **P2-F1 · Android HUD**：移除推荐干员标签和占位，优先保留操作按钮，剩余宽度给阵容名。
  - 单测/编译：[x] ｜ 手机 / 平板多字号真机排版：[ ]
- [ ] **P2-B4 · Android 抽屉**：文本控件按下即预约焦点，等系统窗口获焦后弹键盘；外点、失焦、收键盘或收抽屉后恢复游戏触控与返回。
  - 单测/编译：[x] ｜ 红魔 / 平板首次点按、输入切换、返回与抽屉保活：[ ]
- [ ] **P2-F5 · Android 主机 / PC 引导**：移除 App 内接收与自动切屏；手机和平板通过活跃槽或内置资源托管网页副屏，支持扫码、切换网卡、换码、复制链接及设备计数。
  - 单测/编译：[x] ｜ 微信 / 浏览器扫码平板与手机主机、跨网卡重连真机：[ ]

> 2026-12-15 工程验证（基线 `92c17df`，待主控收口）：`npm test` 退出 0，TS 524 通过，Node 270 通过、1 跳过（既有 OCR 本地附件缺失），Python 116 通过，Android Java 15 套通过。最终 `lint` 和 TS 复验通过。SDK 36 两款产品 `javac`、`aapt2` 链接及清单/无障碍 XML 核对通过；Android 与普通前端构建均按 Lite → Full 完成，`dist` 留 `stronghold`。
>
> 离线验证：Java 检测器分别加载内置与 JSON + 纹理规则，同图双帧投票，红魔 9 Pro+ 霍尔海雅详情左标与底框收隐 2/2，另 10 张遮挡收隐 20/20，7 张正常对局保持可见 14/14。实际 Java 主机与离屏 Chromium 回环打开两款网页副屏 2/2。静帧和本机回环不代替 Android 实局、功耗或微信扫码验收。

## Batch 6 · 飞行提醒、技能文案与移动跟打
- [ ] **P1-F1 · Full / Lite 四端 HUD**：按解包飞行 ID 与当前预告波次提示防空，关闭仅限本局本波，后续飞行波自动重弹。切出、收球及离局隐藏。
  - 单测/编译：[x] ｜ PC / 模拟器实局、手机 / 平板系统悬浮窗与触控：[ ]
- [ ] **P1-F2 · 局内提醒与内置攻略**：删除局内干员技能/模组差异提示，修正中途换技能引导；保留局外配装、图鉴和策略技能目标调整。
  - 单测/编译：[x] ｜ 四端实机核对与局外配装回看：[ ]
- [ ] **P2-F2 · 移动跟打与战报**：全程出怪预告可上下滚动。当前回合高亮，切回合、展开抽屉或点击同步时定位，抓包轮询不抢滚动。
  - 单测/编译：[x] ｜ 手机 / 平板实局滑动、抽屉唤醒与同步：[ ]
- [ ] **P2-F3 · 移动跟打**：移除整局重置按钮、系统菜单入口与局末横幅；保留独立的清空已抓打卡和自动新局同步。
  - 单测/编译：[x] ｜ 手机 / 平板实局退出与重开、工具栏触控：[ ]

> 2026-12-15 工程验证（基线 `29bc727`）：`npm test` 退出 0，TS 528、Node 270、Python 116、Android Java 15 套通过；Node 另 1 项缺本地 OCR 截图跳过。SDK 36 两产品 `javac`、`aapt2` 通过，资源包内飞行清单与源码 SHA-256 一致（47/456）。前端 Lite → Full 构建通过，`dist` 留 `stronghold`。
>
> Electron 离屏加载构建产物并注入测试桥，双产品 × 四视口 × 四主题 × 三字号共 96 组通过。桌面与模拟器视口核对 HUD，手机与平板视口核对 Web 列表及 Full 跟打工具栏。未验证 Android 原生窗触控、实际切出、官服实局或签名安装。

---

## Batch 4–6 测试线发包与社区回复收口（2026-12-15）
- [x] Batch 4（`92c17df`）、Batch 5（`29bc727`，含 Neon 抽审补丁）、Batch 6（`f882ca8`）全部推送 `origin/main`
- [x] 按实装提交回复 GitHub Issue #2（`@sukiqwq`，`#issuecomment-7722971979`）
- [x] 重编四端 `v3.3.0` 测试包（基线 `f882ca8`，含更新后的双版 Python 战报 Worker；Android Full `vc=34` 证书 `d891d4a7...` / Lite `vc=13` 证书 `f91a34e9...` + Win64 Full/Lite）归档至 `release/v3.3.0/`，直传阿里云杭州 OSS 私有测试线（`releases/test-v330-f882ca8-458c5207/`）并通过全部 4 条匿名 HTTP 206 Range GET 与 ETag 校验（未触碰任何线上公开通道；`dist/` 留 `stronghold`）
- [ ] 待用户回家真机与官服实测通过后，统一向 `05｜发布总闸` 报送最终放行基线

## Batch 7 · 官服实录修复、Android 降耗与首页更新（2026-12-15）
- [x] [单测/编译绿] `9f15289`：官服 90% 商店、详情遮挡、同回合 328 盟约保留与 R15 隐藏备战。C# 实录正常商店 3/3（ui=90）、已就绪 2/2 不显示、详情 5/5 命中；Batch 4 内置与 JSON 各 21/21。
- [x] [单测/编译绿] `281fb10`、`2d0a58e`、`3babf4b`：抽屉懒建、显隐停轮询、窗口去重、战斗节流、VPN 空闲休眠及按需截图缩图。960 宽无损离线回放红魔 2/2、正常 14/14、遮挡 20/20。
- [x] [单测/编译绿] `39b6c01`：Full/Lite 原生首页、更新弹窗、顶栏提示和深链。Electron 测试桥 10/10 深链打开且消费参数，双端收起时活跃 interval 为 0，再展开恢复。`npm test`：TS 530、Node 270（缺本机 OCR 附件跳过 1）、Python 116、Java 15 套通过。
- [x] [测试线] `3babf4b` 四端 v3.3.0 已归档，双 Worker 重编，SDK 36 Full 34 / Lite 13 签名与旧包一致。杭州 OSS `releases/test-v330-3babf4b-6affb683/` 四条持链下载均经 IPv4 Range GET 206、总字节数和 ETag 校验；未推公开更新。
- [ ] [真机/官服待验] 实局不同缩放、锁定校准与 R15；红魔等设备温升、GPU/堆分配、锁屏恢复、VPN、输入法与白屏；双端安装、原生更新下载、重启及当日免打扰。离线回放与桌面测试桥不替代实机。

---

## Batch 8 · PC 视觉全地图重构、HUD 盟约、电台升级、安卓全地图与体验优化、牌库规则校准（已推测试线，待官服/真机实测）

### 模块一 · PC 视觉识别全面修复（左标 + 商店描框 + 全地图抗地形）
- [x] **P1-1~P1-4, P1-6 [P0/P1 · PC 左伴生条]**：移除 `R17 && R18` 观战隐藏左标（灰绿/青双观战条均仅用于无条件冻结锚点学习）+ 修复 `R2` 暗橙红倒计时；`R15 && R16` 交流面板细青字占比区分冰雪蓝冰实心块与小徽章；`EvaluateOperatorDetailBlueBar` 补短蓝条（残血罗比菈塔）与偏暗过渡蓝条（`v3 #59` 陨星详情）；观战冷启动/已锁均冻结 `BoardAnchor` 且兼容 2/3/4 人局；确认遮挡首帧隐藏 + 2 帧防抖恢复。
  - 单测/回放：[x]（466 张真实素材 + 20 张官图 `bf-01..bf-12` 零误杀，JSON 与内置规则 734 次观测 SHA-256 完全一致） ｜ 官服实机：[ ]
- [x] **S1~S5 [P0/P1 · PC 商店描框与全地图抗地形]**：`S1` 双点（`720p/90%` + `1080p/100%`）联调 `shopOverlayGeometry.ts` + `ScoreShopUi` + `HasFineShopGrid` + `GreyPriceGrid`，消除 `100%` 左槽 8–9px 左偏及 `100↔99` 横跳（不动 `90%` 基线、保留旧手动校准档案、不动安卓几何）；`S2` 开店短时加速采样与确认弹窗即刻清零，修正未展开动画帧 `t_034/t_105/t_159` 误亮与冷启动 `95%` 锁死；`S3` 拆「局部左栏详情 / 全屏硬遮挡 / 弱场景」三类，点商店卡看详情时藏左标并支持独立验证/冷确认底部商店；`S4` 区分硬遮挡立即清框与弱单帧/GDI 失败防抖；`S5 [P0]` 根治雪地 `v0_232824` 商店亮 0.5s 秒灭（收严 `R7` 为真白纸高亮 + 独立双边对比 `SettlementBanner` 覆盖 `v2 #21-24` 作战结束横幅）+ 5 类极端地形及 20 张卫戍官图实景回归。
  - 单测/回放：[x] ｜ 多地图官服实机：[ ]

### 模块二 · PC HUD「描框预选」受 Ban 态约束盟约弹窗
- [x] **B8-P2 [需求 · HUD 盟约筛选描框与单干员微调]**：干员页签筛选栏新增 `盟约` 按钮，在 HUD `≤ 500px` 高度内弹出三段式盟约弹窗（固定顶部 Ban 态条 + 禁选盟约灰显不可选 + 与 `ShopTargetModal` 动态干员池及他席 DIY 隔离同源计数 + 单次原子批量写入 `covenants`）；已选盟约同步进顶部「已生效 N 项」药丸栏支持单点 `×` 移除；支持弹窗内筛选按钮、顶部已选盟约文字点击筛选、搜索框盟约拼音搜索、单行筛选条快捷整条开/关与批量后单干员排除/恢复（复用 `covenantExcludedIds`）。
  - 单测/盲测：[x]（TS 550 全绿 + Electron 四主题 × 三字号 + 460px 窄窗满 12 盟约高度 `430.5px` 无裁切） ｜ 官服实机：[ ]

### 模块三 · 罗德岛电台升级（播放模式 + 配置与本地音频导入导出）
- [x] **B8-P1 [需求 · 工单 `tk-7d60f01b3ee3`]**：`TacticalRadioConfig` 新增持久化 `playbackMode: 'loop' | 'once'` 开关，按稳定局次/回合/阶段/曲目防同阶段重播（不受 `mode_id` 迟到补齐影响）且不拦跨阶段/试听/切回循环，纳入 `isRadioConfigCustomized` 判定并保持原「全部还原」语义；上线后在 `05` 发版时联动结单。
  - 单测/编译：[x]（TS 单测 + Electron 实播验证自然播完/刷新防重/试听/切循环） ｜ PC 实机：[ ]
- [x] **B8-P3 [需求 · 电台配置与本地自定义音频 `.zip` 一键导出/导入]**：零依赖纯 TS 标准 PKZIP STORE + 流式 CRC32 + Blob 直拼导出（兼容 Windows 重压缩 DEFLATE 导入），完整覆盖 `TacticalRadioConfig` + `EventSfxConfig` + IndexedDB 全部音频（`track:*`、裸阶段槽、`opt:*` 遗留槽标准化、`sfx:*`；失效曲目自动清理、导出/导入缺失清单上限对称并做音频容器头与 MIME 一致性校验）；事务外全校验 + 覆盖前摘要确认弹窗 + 停播清计时器递增播放代次 + 单 IndexedDB 同步 `readwrite` 事务内同步双份 `localStorage` 落盘，任一失败自动 `abort()` 并还原旧配置与旧音频。
  - 单测/编译：[x]（`tacticalRadioBundle.test.ts` + Electron 实库两次配额失败与中止回滚验证） ｜ PC 实机大音频包导出导入：[ ]

### 模块四 · 安卓 3 项体验改进 + 全地图视觉与遮挡修复
- [x] **B8-A1 · 无线网页副屏文案与无网引导重构**：全端统一口径为「无线网页副屏」，补场景说明、Wi-Fi/热点两步引导并拆分 Wi-Fi 与个人热点独立设置跳转入口（不可用时回退系统无线/系统设置，复用 1s 轮询）。
  - 单测/编译：[x]（含 `build:plaza` 与 SDK 36 Full/Lite 编译） ｜ 真机实测：[ ]
- [x] **B8-A2 · 消除应用内顶栏上方闲置黑带**：仅对 `MainActivity` 应用内嵌页注入 `data-embedded="1"` 关闭重复 CSS 顶部补偿（`--m-workbar-inset: 0px`），保留原生状态栏安全区、IME、悬浮抽屉与独立浏览器无线网页副屏。
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [x] **B8-A3 · 首页深链与非首次进入跳过绿屏启动动画**：`MainActivity` 进程级首启标记 + 深链透传 `no-splash=1`，通过同源外链 `public/js/startup.js`（零内联 `<script>`，严守 WebView `script-src 'self'` CSP）在首绘前隐藏静态 `BOOT.log` 骨架并跳过 React 动画。
  - 单测/编译：[x] ｜ 真机实测：[ ]
- [x] **B8-A4 [P1 · 安卓全地图主题与遮挡视觉同步修复]**：不动安卓商店几何公式，同步修 5 项全地图复测实锤问题：① 收紧 `modal_light`（`paperMin=210, paperSat=24`，规则与默认 100% 同步）+ 独立双边对比 `settlementBanner`（含 `rOff/bOff` 与缓冲区上下界护栏），全部 20 张官图 0/20 误杀且 `v2 #21-24` 作战结束横幅稳定判 `BOTH`；② `OverlayTextures` 拆 `CLEAR/DETAIL/POPUP` + `OverlayFrameVisibility.occlusion` 点商店卡看详情返回 `LEFT` 保底框；③ `AndroidOverlayGeometry.detectDetailBlueBar` 补短/偏暗蓝条与 960px 缩图强标签暗底兜底（`v2` 10/10、`v3_shop #31/#59` 均命中）；④ `shopPopup` 区分商店上方确认弹窗判 `BOTH` 且保留队友总览留底框；⑤ `thinCyanText` 避让 `batch4 20.png` 且 `v1` 雪地蓝冰 25/25 零误杀。
  - 单测/回放：[x]（Java 15 套 + 20 官图 0/20 误杀 + 6 组实录与 `2000×1125` 观战图双分辨率双规则 1012 次回放） ｜ 真机实测：[ ]

### 模块五 · 解包规则与全模式自动匹配牌库校准（四端同源）
- [x] **B8-D1 [P1 · 2 只合精锐全端同步（星极等）]**：修复 `operator_catalog.py` 金卡星极（`231`）误扣 3 张为按 `_b→_a` 映射扣 2 张；`sync-v311-season.mjs` 导出 `upgradeNumByCharId` 至 `strongholdChessCatalog.json`；PC（`shopTargetStore.ts`、`deckPoolAlerts.ts`、`tacticalEventSfx.ts`、`ShopTargetModal.tsx`）与 Android（`StrongholdEnemyCatalog.java` → `OverlayService.java`）统一按 `Math.max(1, upgradeNum - 1)` 判定，合并禁选并集与盟约全禁过滤、收敛已有金卡/`hold` 优先级、LAN 24 槽不混入裸 `hold` 键（不触碰库存 `remaining >= 2` 告警阈值）。
  - 单测/编译：[x]（TS 538 / Node 270 / Python 121 / Android Java 15 套 + SDK 36 Full/Lite 双产品 `javac` 全绿） ｜ 四端实机：[ ]
- [x] **B8-D2 [P1 · 全人数×全难度自动匹配牌库规则与 DIY 独立池]**：`stronghold_catalog.json` / `operator_catalog.py` / `stats.py` 升级为结构化可热更池表（单人 `12/14/18/16/8/5` 缪缪 `4`；多人 `24/28/36/32/16/10` 缪缪 `8`；个人 DIY 独立池 `5阶8/6阶5` 只扣本机、未知本人席位不混算共享池；兼容旧版完整扁平热更表与局部模式覆盖；未知/空模式严格降级为未核容量）；同步修复 `combatTelemetry.ts` `null→0` 与 `deckPoolMath.ts` 分母完整性传播（同层有未知/爆库行时保留已核余量与告警但隐藏失真概率）。
  - 单测/编译：[x] ｜ 四端实机：[ ]

### Wave 8C · 测试线打包与实机验收门禁
- [x] [测试线] 基于 `74d29c1` 重编双端 Python Worker 与四端 `v3.3.0` 安装包并归档 `release/v3.3.0/`，SDK 36 Android Full `vc=34`（`d891d4a7...`）/ Lite `vc=13`（`f91a34e9...`）签名一致，`dist/` 停留在 `stronghold`；先前 3 批旧测试包（12 文件 / `1001.12 MB`）已从杭州 OSS 清空并 `HEAD 404` 核验；新测试线 `releases/test-v330-74d29c1-7bea2177/` 四条下载链接均经 IPv4 匿名 Range GET 206、总字节数、文件魔数与 ETag 校验通过；未碰公开热更、KV、`README.md` 与 Git tag。
- [ ] [真机/官服待验] PC 官服实机多地图（谢拉格雪原/荒漠/莱塔尼亚/维多利亚圣堂）左标与商店描框延迟/抗闪灭、HUD 盟约弹窗筛选与排除微调、电台播完即停与大音频 ZIP 往返、2 只星极精锐与多人/DIY 牌池实局核对；安卓真机无线网页副屏两步引导与 Wi-Fi/热点跳转、应用内顶栏安全区、深链免绿屏、及无障碍 `960px` 全地图遮挡实局验证。离线回放、单测与 Electron 离屏检查不替代实机验收。

---

## Batch 9 · `v3.3.0` 测试线 · Android 发热与双端流畅度

> 2026-12-16：用户确认合并第一、第二梯队，基于 `5e5e5f8` 实施。下列六项单测/编译已验，真机与官服未验；待主控抽审、提交和打包。Full `34` / Lite `13` 不变。

- [x] **#1 [P0 · Android VPN]** `StrongholdVpnService` 用 `Os.poll` 等待非阻塞 TUN 和取消管道，关停主动唤醒，空读退避 `5ms`，不改变反应堆写端和 TCP 保活策略。
- [x] **#2 [P1 · Android 抽屉]** `OverlayService` 仅抽屉冷开跳启动动画，热开就绪且无遮挡即同步；保留异步探测、超时自愈、硬件加速、显隐停表和渲染进程重建。
- [x] **#3 [P1 · Android 回合 OCR]** 暂停释放虚拟屏、读帧器和共享；保留进度与选区。主动继续才重新授权，拒绝可重试，尺寸变化重新框选，恢复无帧限时退出。
- [x] **#4 [P1 · PC Full 自动禁选]** 生产带窗口探针时，整屏 OCR 未通过开局门控不再回退全窗枚举，手动识别保留窗口兜底。已测单屏、双屏第二阶段未命中及手动 IPC。
- [x] **#5 [P1 · Android 协议与 LAN]** `jsonForLivePoll` 共享业务版本缓存，仅计数变化按 `1200ms` 刷新，完整导出保持精确。HUD 先观察轻量帧，`250ms` 窗口内只汇总放行帧；回合、阶段、离局、货架与己方棋子变化立即推，旧尾帧不可复活终局。
- [x] **#6 [P2 · Android 避让]** API 30 截图最小间隔 `1050ms`，31+ 保留 `180/550ms` 及 `360ms` 下限。限频保留同次点击投票、最多补一次，离局和切出由截图线程回收 GPU 缓冲。
- [x] **单测/编译**：`npm test` 0 失败（TS 551 通过、Node 271 通过 / 1 项因本地截图缺失跳过、Python 121 通过、Java 15 套通过）；SDK 36 `javac` Lite → Full；20 张官图默认与文件规则共 40 次回放，0/20 误杀；三端构建 Lite → 广场 → Full，`dist` 留 `stronghold`。
- [x] **测试线发包**：基于 `e78de69` 重编四端 `v3.3.0` 安装包并归档 `release/v3.3.0/`，SDK 36 Android Full `vc=34`（`d891d4a7...`）/ Lite `vc=13`（`f91a34e9...`）签名一致，`dist/` 留 `stronghold`；直传杭州 OSS 私有测试线 `releases/test-v330-e78de69-9c83508c/`，4 条链接均经 IPv4 匿名 Range GET 206、总字节数、文件魔数与 ETag 校验通过；旧批 `releases/test-v330-74d29c1-7bea2177/` 4 个对象已清理并核验 `HEAD 404`；未碰公开热更、KV、`README.md` 与 Git tag。
- [ ] **真机/官服**：抓包空闲 CPU、取消耗时与长连接；红魔抽屉冷热开、崩溃恢复和停表；Android 14+ 暂停释放、重授权和旋转；API 30/31+ 避让和显存；高包频 HUD、LAN 和终局重连；Win11 多窗自动与手动 OCR。

本批不做第三梯队大文件拆分、`800ms` 看门狗清理或 PC 回焦/视觉确认时序调整。

---

## Batch 10 · `v3.3.0` 测试线 · 安卓无障碍死锁根治、通俗文案、收球保描框、PC 阶段横幅与赏金飞行怪隔离（2026-12-17）

- [x] **B10-1 [P0 · Android 无障碍开启后整 UI 消失与强杀状态失真]** `OverlayOcclusion.classifyWindowEvent` 过滤非全屏、非 Activity 视图/弹窗类与 HyperOS/多 ROM 游戏加速覆盖层，仅真实全屏切换至其他应用判 `OTHER`；`MainActivity.startOverlayWithPackage` 显式进游清除设置页遗留 `OTHER`；`PrtsOcclusionAccessibilityService.status(Context)` 结合 `Settings.Secure` / `AccessibilityManager` 区分「未开启 / 已授权但服务断开 / 运行中」，补异常隔离、6 条非隐私窗口诊断摘要与开启成功反馈 Toast。
  - 单测/编译：[x] ｜ 真机实测（小米 HyperOS 两条复现路径与划杀恢复）：[ ]
- [x] **B10-2 [UX · Android 5 处无障碍说明文案重构]** 同步重写首页权限行（开启态保持简洁可管理、断开态提示去恢复）、游戏内左标菜单三态、PRTS 深色可滚动说明弹窗（固定底栏按钮 + Android 13+ 受限设置与保活帮助）、系统无障碍 XML 描述与抽屉 `OcclusionSettings.tsx` 三态分层文案，品牌名动态读取 `R.string.app_name`。
  - 单测/编译：[x] ｜ 真机横竖屏与小屏排版实测：[ ]
- [x] **B10-3 [P1 · Android 收球保留商店描框]** `OverlayService` 拆分 `liveMatchWindowReady` / `shopLiveReady` / `shopTargetReady`，横屏收球仅收顶栏/左标/预警条、商店描框持续显示与更新（保留竖屏折叠安全）；悬浮球挂 `FLAG_WATCH_OUTSIDE_TOUCH` 转发外点、`canProbeOcclusion()` 支持收球态商店弹窗避让，关闭描框/离局/切出仍按原规则隐藏。
  - 单测/编译：[x] ｜ 真机收球态刷店/买卡/触控穿透与外点避让：[ ]
- [x] **B10-4 [P1 · PC 阶段提示横幅不再误隐藏左标]** 671 帧视频实测定位 `SettlementBanner` 误命中（作战结束 69 帧 + 回合 02/+5 77 帧，共 148 帧误隐）及 `observeRoundFinish` 1.25s 全窗隐藏；新增 `Cover.Broadcast`（非暗黑详情 + 上下紫边 `broadcastTop/broadcastBottom`，同步 `public/catalog/pc-overlay-rules.json`），广播横幅仍立即停商店并冻结锚点但不隐藏左标，同时出现真实详情或手动隐藏仍优先避让。
  - 单测/回放：[x]（视频三灵巧 45/45、助力 59/59 完整保留，作战结束 70→0、回合+5 78→0；1,121 样本内置与 JSON 一致，Batch 4 21/21 与 20 官图 0/20 误杀） ｜ 官服实机（含联防开始/回合开始同类横幅）：[ ]
- [x] **B10-5 [P1 · 四端赏金飞行怪排除防空预警]** 保留 Python 采集与战报「额外出怪」展示并补全 `prep_extras` 中文名（如 `enemy_10040_cnvbln` → 节日气球）；TS（`battleReportData.ts`、`HudStripApp.tsx`、`LiteCockpitView.tsx`、`MumuDrawerApp.tsx`、`MobileSecondScreen.tsx`）与 Android（`BattleCaptureState.java`）统一在聚合前按来源排除负批次（`action < 0` / `actionIndex < 0`），同 ID 区分来源且仅赏金波次占位不跳报下一波。
  - 单测/编译：[x] ｜ 四端实局赏金飞行波次实测：[ ]

---

## Batch 10B · 公开推广前底壳审查、PC HUD 多屏记忆、趣味工具扩展架构与电台逐槽模式（2026-12-17）

- [x] **B10B-1 [P1 · PC HUD 取消隐藏确认 & 多显示器/DPI 位置记忆]** 移除 Full/Lite/MuMu 3 处关闭 HUD 确认弹窗并加连点意图防抖；`electron/hud-overlay.cjs` 改为隐藏复用活窗（取消 4 秒重置与跨屏抹除）、按拓扑指纹 `placementsByLayout`（上限 12 套，支持负坐标/不同 DPI/主屏互换/拔屏自动回退不覆写原布局/重接恢复/旧配置与损坏配置兼容）+ `will-move`/`moved`/`WM_EXITSIZEMOVE` 拖拽防误判与取消防锁死；主程序系统菜单与 HUD 设置补低干扰「重置悬浮窗位置」，零触碰 `game-overlay.cjs` 跟随游戏定位层。
  - 单测/编译：[x]（Node 回归覆盖单/双/三屏、100%–200% DPI、负坐标、热插拔与崩溃恢复） ｜ Windows 真实混合 DPI 多屏拖动与热插拔：[ ]
- [x] **B10B-2 [架构 · 底壳长期维护审查 & 趣味工具轻量注册隔离]** 抽出 `funToolsRegistry.ts`、`FunToolErrorBoundary.tsx`、`TacticalRadioPanel.tsx`，`FunToolsView.tsx` 全由注册表驱动（`lazyFunTool` 分包、独立错误边界重试、默认切走卸载释放资源、电台保活、`createFunToolStorage` 隔离存储、`.d-fun-tabs` 多工具横向滚动兼容四主题），新增维护指南 `docs/FUN_TOOLS_AND_SHELL_MAINTENANCE.md`；顺修底壳审查发现的 Android `HotUpdateManager.java:671` 清单未过校验先赋值 P1 隐患并补回归。
  - 单测/编译：[x]（`funToolsRegistry.test.ts` 已并入 `npm test`，Electron 离屏验完四主题 × 三字号 × 13 标签、故障隔离与清理） ｜ 真实跨版本热更升级回退与实机工具切换：[ ]
- [x] **B10B-3 [需求 · 罗德岛电台循环/单次细分至 01 与 03 逐槽]** 移除顶部旧全局开关，将 `playbackMode: 'loop' | 'once'` 细分至「01 阶段底曲」`SLOT 01~04` 及「03 干员专属处决曲」每位干员 3 槽位（排除 `02` 提示音与 `E1/E2` 单次事件音），`advanceRadioRuntimeState` 用 `completedOnceKeys`（不含 `mode_id`）实现干员单次播完释放锁定并回落阶段底曲；兼容迁移旧配置与旧版 ZIP，新版 ZIP 往返与单槽/全部还原全通。
  - 单测/编译：[x]（24/24 电台与配置包单测 + 隔离 Chrome 自然播完/回落 + 真实 IndexedDB 2 次配额故障/中止回滚 + 96 组布局检查） ｜ 官服实局与大音频包实测：[ ]
- [x] **测试线发包**：基于 `19a04fd`（含 `0bb9cb1` + `19a04fd`）重编四端 `v3.3.0` 安装包并归档 `release/v3.3.0/`，SDK 36 Android Full `vc=34`（`d891d4a7...`）/ Lite `vc=13`（`f91a34e9...`）签名一致，`dist/` 留 `stronghold`；直传杭州 OSS 私有测试线 `releases/test-v330-19a04fd-74fac100/`，4 条链接均经 IPv4 匿名 Range GET 206、总字节数、文件魔数与 ETag 校验通过；旧批 `releases/test-v330-e78de69-9c83508c/` 4 个对象已清理并核验 `HEAD 404`；未碰公开热更、KV、`README.md` 与 Git tag。

---

## Batch 11 · `v3.3.0` 公开推广前 Android 专项体验大改（智能避让重构、买卡残框、离局秒清与顶栏瘦身 · 2026-12-18）

- [x] **B11-1 [P0 · 买卡后商店残框冻结]** 修复 `OverlayService.refreshShopOverlay()` 因 `WindowAttachmentRegistry.addOrUpdate()` 同窗更新返回 `false` 而跳过 `invalidate()` 与 `lastShopRender` 更新的根因；移除薄包装并将异常捕获收窄至系统窗口挂载，补齐 `A+B → A → A+B → 空` 回归单测。
  - 单测/编译：[x] ｜ 真机实测（连续买卡/刷新/全清空）：[ ]
- [x] **B11-2 [P0 · 协议 + VPN 秒清离局，护住战报与 TCP 保活]** `BattleCaptureState` 新增 `OverlayPresence { NORMAL, SUSPECT, EXITED }` 与 `matchId`/`selfBoardVersion`，本人 `connState == 3` 确认退出立即清显示（不误伤 `2=断线中` 与淘汰观战）；`StrongholdVpnService` 最后活跃卫戍流 FIN/EOF/主动 FIN/关闭即置 `SUSPECT` 暂隐，半关闭旧流尾包照常归档但禁复活 HUD，活跃新流恢复；保持 `TCP_IDLE_MS=600s`、`TCP_CLOSING_MS=15s` 与 3 秒终局宽限不变。
  - 单测/编译：[x] ｜ 真机实测（中途退出/正常结算/断线重连）：[ ]
- [x] **B11-3 [P0 · 方案 1 事件驱动短时避让重构与全遮挡补全]** `OverlayOcclusion` 升级位掩码 `LEFT/SHOP/BOTH/UNKNOWN` 分位双帧确认，引入点击（`+120/+480ms` + 冲突 `DECIDE` + `1400/2800ms` 双尾探 + 本人 `selfBoardVersion` 落子复核）、阶段切换/疑似断流复核、有命中目标时才启动的 10 帧有界开店窗（`OPEN_MS` 第 8 帧 `8100ms`、`(round, phase)` 区分 `special_prep → prep`、超时 `!leftHidden()` 可靠 fail-open、末段限频保底确认）；新增 `COVERED` 窗口态分离 HUD 显隐与截图资格彻底堵住外部非全屏小窗误采；`OverlayFrameVisibility` 统一左/中停靠 `no_hud` + `bareBoard()` 判定（`allowShopDuringTeammateOverview=false`，同步 `public/catalog/android-overlay-rules.json`），三处隐私说明同步用户定稿文案。
  - 单测/编译/离线回放：[x]（`npm test` 全绿；1,696 次双分辨率 × 双规则 × 左/中停靠回放，`v2` 25/25 `BOTH`、20 官图 0/20 误杀左栏、`v1` 与高频段同源一致；SDK 36 Full/Lite 编译通过） ｜ 真机实测（开启/关闭双态、ROM 外点与小窗分发、API 30/31 实际限频与功耗）：[ ]
- [x] **B11-4 [UX · 保护项 + 确认离局自动收球 + 局内顶栏瘦身]** 普通回合结束横幅与 `settle` 保留左栏仅停商店；手动 `藏左` 跨阶段保持、横屏收球保留商店描框且展开后触发 `onHudReady(true)`；确认离局自动缩为待机悬浮球、待机临时展开/收球不覆写局内偏好并同步 Web 按钮状态、新局恢复手动偏好；横屏局内顶栏收紧顶距 `4dp` / 高度 `24dp` / 阵容标题上限 `112dp` 以减少遮挡原生回合/阶段/血量。
  - 单测/编译：[x] ｜ 真机实测（平板/折叠屏/刘海屏避让、24dp 触控与跨局收放体验）：[ ]
- [x] **B11-5 [P1 + UX · Android 商店对齐 PC、避让首帧快藏、左栏单源一致与悬浮交互升级]**
  - **视觉与避让（Package 1 + 终审修补）**：`OverlayFrameVisibility` 移植 PC V3.1 双角 `keyed` + `LEVEL` 按钮 + 强结构单候选独立自证（封死超宽屏渐变边 `right=0` 错位放行与零卡槽免费青色块，内置与 `android-overlay-rules.json` 同步）；`OverlayOcclusion` 首探缩至 `60/420ms`、高置信硬遮挡首帧快藏 + 冲突反转补单次有界 `RESTORE` + 双帧稳复；`OverlayService` 左栏挂载与按钮收口 `LeftDecision` 单源并接入 16 条脱敏诊断环；`BattleCaptureState` 透出 `overlayPresence / inActiveMatch / sessionFresh`（停抓重开未收新包前禁回灌且保战报）；`shopHighlight` 收口单写源。
  - **悬浮交互（Package 2 + 终审修补）**：顶栏与下拉菜单通俗化（`左侧信息 ▾`、`隐藏左栏 / 显示左栏 / 自动避让中`、`商店描框·已开启/已关闭`）；Full 展开顶栏「⇄ 换阵」右侧新增「重置」+ 三态二次确认（局内/选禁/异常断抓保 Ban，明确离局清 Ban，停回合 OCR 且绝不调 `PRTSScan.reset()`，兼容旧壳屏蔽旧末回合）；Full/Lite 双段连体「商店描框·开/关｜选牌」；彻底移除双端 `100%` 透明度按钮并复位旧偏好至 `100%`。
  - 单测/编译/离线回放：[x] `npm test` 退出 0（TS 569、Node 278 通过且缺本地截图跳过 1、Python 121、Android Java 15 套）；SDK 36 与前端 Full/Lite 隔离构建通过；11,564 组双实录+20 官图全矩阵回放（零边距误判 `0/792`、F410/F800/F810 `0`、真店 `48/48`、旧 `v2` `25/25`、20 官图左栏误杀 `0/20`）；Electron 离屏 120 组四主题×三字号×五视口零裁切与 14 项交互通过。 ｜ 真机实测（API 30/31 采样限频与功耗、20:9 超宽屏实局收店/免费牌、VPN 撤回重连、ROM 外点与小窗、旧版覆盖安装及本地双 APK 复测）：[ ]
- [x] **B11-6 [Android v3.3.0 封壳前 4 项最小预埋（Package A + B + Astra MAX 独立终审 8 项返修）]**
  - **数据与词表（Package A + 终审修补）**：`BattleCaptureState` 补齐首领战 `boss_uplink_rows`（与 PC `stats.py` 同构、官方榜 `identifier` 与 341 `attacker` 严格分轨、R14/R15 隔离）、900 点有界 `boss_timeline`（零序号结算尾帧自动初始化计时起点杜绝纪元假时间戳）、按最终采用来源精确计算 `boss.players[].isLowerBound`；`StrongholdEnemyCatalog` + `HotUpdateManager` + `vite.config.ts` 实现四词表（`stronghold_catalog / enemy_power / flying_enemies / operator_reference`）与 134 项策略家热读、单表独立回退，以及 VPN 常驻运行期间切槽/首文档激活/回滚后台串行重载并刷新实时快照；`build-android.ps1` 排除 APK `assets/catalog/` 四表重复副本（热更包与根回退不受影响）。
  - **收球保留与避让有限热配（Package B + 终审修补）**：横屏对局收球默认同时保留左框与商店描框（保留收球前 `MANUAL/OCCLUDED/DETAIL/VISUAL` 状态，待机离局与竖屏收球照旧隐藏，飞行提醒/首次校准条仍随顶栏收起），预留并发串行持久化的 `showLeftWhenCollapsed / showShopWhenCollapsed`（默认 `true`）及 `GuideWebView` 桥口，并在单人/空席/全淘汰/手动藏左时停止冗余采样（保留自动避让恢复与疑似断流探测）；`OverlayVisibilityRules` + `OverlayOcclusion` + `public/catalog/android-overlay-rules.json` 新增带严格上限的 `occlusion` 热配段（`firstMs / secondMs / fastHideEnabled / extraOverlayPackages / extraOverlayClassesByPackage`），热配命中统一返回 `COVERED`（仅保 HUD、立即撤除 `canCapture()` 并 `reset()`，绝不放宽 `GAMES` 截屏白名单或 API 30/31+ 限频下限），清理 `OverlayService.currentRules` 冗余全局回读。
  - 单测/编译/打包：[x] `npm test` 退出 0（TS 569、Node 278 通过 / 缺本地截图跳过 1、Python 121、Android Java 16 套）；本地 Full/Lite `v3.3.0` APK 已签发并通过 `apksigner` 证书指纹校验（Full `d891d4a7...` / Lite `f91a34e9...`）与内含词表去重核验。｜ 真机实测（ROM 热配撤权与恢复、VPN 常驻切槽/回滚、横屏收球保留左框与偏好持久化、首领战实局上行明细与时间轴）：[ ]

---

## Batch 12 · 四端「已锁仍漂移变形 / 3.2.5→3.3.0 歪框」根治、脱敏诊断与 `v3.3.0` 四底壳重打（2026-12-18）

- [x] **B12-1 [P0 · PC 校准锁固化、V3.1 商店防漂移、黑边防抖与诊断白名单（`d17225a`）]**：`ScoreShopUi` 兼容 V3.1 价格行 `155` 与 V3.0 `105` 分离判定（禁跨版混算），`ShopAnchor` 门控收严（标准基准 2 票 / 偏离基准 4 票 / 已有锚点改位 5 票，并经终审修正官服 90% 冷启动被 `(!baseline && !precise)` 拦截的 P1）；锁定基准由空 `'standard'` 改为固化物理 `{left, right, uiScale}`（兼容旧档），改全局缩放不再拖漂已锁框位；`FramePointPicker` 仅提交实点组并拦截拟合失败旧草稿，`ShopPositionLock` 区分四态（`已锁 / 仅左锁 / 仅店锁 / 自动`）；补齐 PC 黑边裁切退出 3 帧防抖与结构化脱敏诊断白名单。
  - 单测/回放：[x]（Node `game-overlay` 54/54、TS `shopOverlay` 52/52、官服 `90%` 原图 `z_6`/`z_7` 与 24 张负例通过） ｜ 官服实机（多局跨局锁定、全局缩放回弹与黑边窗防抖）：[ ]
- [x] **B12-2 [P0 · Android 恢复默认对称挖孔、锁定基准固化、商店公式对齐与原生分享脱敏（`d17225a` + `69e41b0`）]**：默认 `cutoutMode = -1` 恢复为对称挖孔（与 `v3.2.5` 一致，根治挖孔机右店偏移与 180° 翻转漂移，保留 `max×min` 画布键）；`rawShopSlot` / `probeShop` / `evaluateShopAnchors` 与 PC `lastShopX`/`shopPitch` 及 V3.1 `155` 价格行同源；锁定固化物理边距与缩放（兼容历史 `fit=0` 并修正竖屏改屏距撤销基准），改屏距/挖孔/缩放主动解锁并支持分组撤销；补齐 Android 原生 `ACTION_SEND` 脱敏过滤（剔除 `windows`/`leftChanges`/包名/类名）并接入 `GuideWebView` 诊断导出；移除 `OverlayCalibrationState.java` 冗余同包 `import` 修复 Lite 包名改写编译。
  - 单测/编译/打包：[x]（`npm test` 全绿，TS 573 / Node 284+1 skip / Python 121 / Java 16 套含 54 机型矩阵 474,134 项；三端构建 `telemetry → plaza → stronghold` 通过，`dist/` 留 `stronghold`；4 个 `v3.3.0` 原生底壳已重打验签归档至本机 `release/v3.3.0/`，含 Full/Lite Win64 `.exe` 与 Android Full `vc=34` 证书 `d891d4a7...` / Lite `vc=13` 证书 `f91a34e9...`） ｜ 真机/官服实测（挖孔屏 180° 翻转、单组锁定、脱敏分享与覆盖安装）：[ ]
- [ ] **B12-3 [待办 · 真机/官服终验 → `05` 正式发版与 Mirror酱下发]** 回家电脑完成实机终验后，由 `05｜发布总闸` 拍板部署 `37ab10c`（`prts-stronghold-api`）、发布 GitHub Release `v3.3.0`（按四端 ASCII 规范命名自动触发 `mirrorchyan_release.yml` 同步 Mirror酱 `rid: prts-stronghold`）、更新 `README.md`/`.github/readme/`、广场下载卡与联动结单。

---

## Batch 13 · Windows 电台、浮层和校准反馈（2026-12-18）

> `431e2c0` 对应 Windows `3.3.0-p2`，B13-1 仅 Full，B13-3 含 Full / Lite。`e99b141` 的 B13-2 规则已随 Windows Full / Lite `3.3.0-p3` 测试热更上线。均为 [单测/编译绿]，保留玩家实局验收。未重打安装包，Android 仅增加测试。

### B13-1 · P1 · Full 电台试听有声，实战切到干员曲后静音

- [ ] **复现**　截图显示实战已选中「上阵 · 可露希尔」。直接试听「03 干员专属 → 可露希尔 → 上阵」同一槽位，分别用原曲和内置曲对照，核对重启、导入 ZIP 和实战切歌。曲库里另一首能试听、ZIP 导出成功，均不足以确认该槽位可播放。
- [x] **测试热更**　自定义曲目解码失败时从 IndexedDB 重读一次，已有切歌请求时不抢播。异常音源本回合跳过，按已启用的干员、阶段底曲与内置曲顺序重新选曲，保留关闭状态和单次播放记录。试听按所选曲目报告错误。Electron 离屏测试确认损坏音频重试、底曲接续和修复音源后下一回合恢复。
- [ ] **验收**　用 Electron 实测失效缓存、损坏音频、同源多槽、快速切歌和跨局恢复。底曲关闭时不擅自开启，单次播放不重复，旧请求不抢播，失败不覆盖原配置。

### B13-2 · Full / Lite 左标、商店描框消失与闪烁

> v3 反馈中 13 帧退出红色都未达标，字形和边缘全部通过，未见助手遮挡。旧工具没有记录红色像素数，商店检测从未启动。样本说明持续拦截，不能据此确认玩家当时正在备战、发生闪框或商店有目标。

- [x] **P0 · Windows 一键诊断 v4**　约 5 秒完成前台采样。同帧记录 p2 / p3 红色数量、位置偏移候选、窗口重叠、独立商店识别与 90% 至 100% 各档比较。分开统计判定切换和短暂隐藏后恢复，失焦、遮挡等中断不跨段计算。仅在本地分发，报告只含白名单统计。已通过单文件解压、自检、无目标、合成位置偏移与商店、隐私过滤测试。
- [x] **P1 · PC 规则**　仅 `exitRed` 从 `[6,5,28,24,48,30]` 改为 `[6,5,34,24,48,22]`，同步原生回退常量。新增区域单独最多 114 个像素，达不到新门槛 118。保持字形、边缘、弹窗、详情与商店锚点判定。原 `69e41b0` 底壳读取新规则通过。24 帧合成回放中，125/126 个合格像素反复切换，每三帧一次低值，旧规则左标和商店各隐藏 8 次，新规则均为 0 次。117/118 边界仍可触发同类波动。
- [x] **双端闪框检测**　PC 复测连续误判与间歇恢复。Android 3.3.0 加载两份实际规则，1920×1080 投屏和 960×540 无障碍取样分别回放，覆盖 API 30 / 31 的采样间隔。仅缺红的亮棋盘可通过，缺红且中央暗区达到 45% 时能触发遮挡，一次正常样本不足以恢复，连续两次可恢复。未改安卓运行逻辑或热更配置。
- [ ] **实局复验**　PC 在己方备战、有目标且商店展开时回传 v4 TXT，区分缺红、附近偏移、遮挡、目标取数和绘制。安卓分辨底壳版本、是否开启智能避让或投屏，对照正常棋盘、真实短弹窗、返回棋盘时两组框的显隐。若仅弱证据仍反复误判，再评估原生分级确认，保留真正弹窗的即时避让。

- [ ] **复现**　截图中悬浮窗覆盖游戏左上角。将整条悬浮窗移到顶右，切回游戏，在有目标商品的同一棋盘对照。诊断中「队友数据 1、商店数据 0」只说明有左栏内容、无待画商品标记。亮度图为空也可能因遮挡、切窗或采样过期，尚不能断定抓包或采集失效。
- [ ] **另案保留**　若确认助手窗口持续遮住退出键，可用 `exitCovered` 提示「移开左上角悬浮窗」并提供一键移到顶右。此次未加入该交互。
- [ ] **验收**　窗口和无边框各测遮挡、移开、仅开商店、无目标、有目标、详情页、切回游戏及离局。旧壳缺状态时不误判。若移开后仍不恢复，另查底壳采样和窗口检测，保留弹窗避让和离局清屏。

### B13-3 · P1 · Full / Lite 校准工具条的「取消」等按钮偶发点不到

- [ ] **局部失效**　`src/desktop/FramePointPicker.tsx` 未禁用「取消」，半途取点仅限制「完成锁定」。`framePicker.css` 将工具条固定在顶中。`electron/game-overlay.cjs` 的 `onOverlayShown` 在接管鼠标后仍调用 `raiseHudAboveOverlay()`。优先对照悬浮窗顶中、顶右及关闭三种状态，核对两窗实际重叠区域、按钮是否收到点击、主进程是否确认当前 `pickId`。截图尚不能证明发生了跨窗拦截。
- [ ] **整层失效**　若取点、按钮和空白处右键都无响应，核查冷启动、重置、失焦恢复时渲染就绪、草稿回执和鼠标穿透的先后顺序。窗口可能先显示，完整草稿获接收后才接管点击。保留主窗及悬浮窗的取消入口。
- [x] **测试热更**　工具条下移并增大点击区，提示就绪状态和右键取消。按会话、目标、取点进度和完整点位核对回执，限制重发次数。接管后悬浮条临时隐藏并让出点击，退出时恢复。Electron 离屏测试覆盖三档缩放、4 / 5 / 6 槽、六个按钮、首点后取消、右键、过期回执、重试上限和悬浮条状态恢复。原生重叠和真实游戏输入未验。
- [ ] **验收**　Windows 实窗覆盖 100% / 125% / 150% 缩放、双屏、窗口与无边框。按实际商品数选 4 / 5 / 6 槽，排除「升级」格，依次点首张商品左上角与末张商品右下角。左框点首尾头像中心。逐个验证六个按钮、首点后取消、右键退出、重置及切回游戏，确认未保存的草稿不改锁档、点击不穿透到游戏。
