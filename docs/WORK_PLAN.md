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

## Batch 5 · 待主控确认
- [ ] 范围、优先级与验收条件待定，尚未实施。

## Batch 6 · 待主控确认
- [ ] 范围、优先级与验收条件待定，尚未实施。
