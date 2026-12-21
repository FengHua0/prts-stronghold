---
name: skland-import
description: >-
  Automatically screen, deduplicate, enrich into 15-round 3-stage progression, validate, and import
  Arknights Stronghold Protocol lineups from the Beijing-4 4-source radar candidate pool (Skland +
  Baidu Tieba + NGA + Bilibili) or direct Skland scans into production Cloudflare D1 prts-stronghold-db.
---

# 卫戍攻略全自动精筛优化与生产 D1 直推入库 SOP

## 适用触发场景
- **模式 A（默认高频 · 发送「确定」一键全自动精筛优化入库）**：每日 `08:30` 北京四四源采编早报推送后（或任意时刻），用户在 `03｜阵容采编 & 图鉴运营`（或在 `01｜总控 & 四端客户端` 由 `01` 直接派发至 `03`）发送 **「确定」**（或「入库今日候选」「自动筛完入库」）。
  - **免人工挑拣铁律**：触发模式 A 时，**严禁停下来输出预筛清单请用户二次确认或要求用户手挑 `#编号`**！必须由 `03` 一站式全自动完成「拉取待审池 → AI 深度精筛剔水与跨源合并 → 补全优化 15 回合三阶段运营节奏 → 本地四关零异常强校验 → D1 `strftime` 写库 → `?since=` 增量验收 → 回写北京四 `candidates-resolve` 结案防重」。
- **模式 B（指定日期 / 森空岛专项巡检入库）**：用户指定抓取森空岛攻略站（`https://game.skland.com/arknights/stronghold-guide`）特定时间段或特定体系新阵批量入库（除用户显式要求“只列清单先别写库”外，同样默认自动精筛优化后直推入库）。

## 执行步骤

1. **拉取待审候选池与线上现网基线**：
   - 先用 `curl.exe -4 -sS "https://api.prts325.top/v1/comps/sync"`（经 stdin 管道给 `node -e`）拉取线上活跃序列（如 `seq1`）全量已有阵容骨架与 ID 集合；
   - **模式 A**：执行 `ssh prts-bjs4 "/usr/local/bin/prts-ops candidates-pending"` 获取全部未结案的四源候选 JSON（森空岛 + 贴吧 + NGA + B 站；每条已自带结构化 `detail`：森空岛含 `strategy_ids` / `applicable_scope` / `tabs`，贴吧与 NGA 含只看楼主多楼层 `full_text` 与高清 `images`，B 站源自白名单配置 `/opt/prts-ops/radar/bilibili_whitelist.json`〔初始 9 位高口碑 UP 主：白樱iridescent、-录音机-、染雨阳、小鬼卡比、晓杰425、谷雨天歌、萧然Q、阿泽40K、修Kira〕及公开精选；若个别长帖需深挖更多楼层或 B 站需核验简介/分 P/Tags/UP 主置顶与前 10 条 WBI 高赞热评防毒，调 `ssh prts-bjs4 "/usr/local/bin/prts-ops candidate-detail <uid>"`，如 `candidate-detail bilibili:<BV号>`）；若 `pending_count === 0`，直接回执“当前待审候选池已全部处理完毕，暂无新增未审阵容”并结束；
   - **模式 B**：可通过 `ssh prts-bjs4` 调森空岛序列 I 公开接口或使用宿主共享浏览器抓取指定范围攻略详情，剔除线上已存在 `plaza-skland-*`。

2. **AI 深度精筛、剔水与跨源同体系吸收合并（零人工打断）**：
   - **自动淘汰（标 `rejected`）**：
     - 纯情绪吐槽、求问求助、晒图无运营逻辑且无法还原完整 8 人终盘有效体系的残帖；
     - **B 站宁缺毋滥铁律**：B 站视频若简介/置顶/热评无法还原完整 8 人文本构筑与运营框架，**严禁靠脑补凑齐强行入库**，统一标 `rejected`（可吸收其中单点避坑经验）；
     - 违反下方「反胡局去毒 5 条硬标准」的天胡幸存者偏差帖；
     - 混入的历史归档序列（`seq0` / 旧版机制）老帖；
     - 与线上现网已有阵容核心干员骨架、策略家及主运营路线高度雷同、无实质新变体价值的重复帖。
   - **同批次跨源融合提优**：若同一批待审池中多条候选（例如 1 条森空岛配阵帖 + 1 条 NGA/贴吧深度长文）同属一套新流派，自动将长文中的升本时机、抓牌优先级、站位与防暴毙细节融合进最优主条目入库，其余同质条目统一记为 `rejected`（`reason: "merged_into:<主条目comp_id>"`），严禁同批刷入多套同质阵容。

3. **官方口径标准化与 15 回合三阶段深度优化建模**：
   - **统一官方标识**（100% 匹配前端 `isOfficialPlazaComp` 官方徽标识别）：
     - 森空岛（`skland:<guideId>`）：`id = 'plaza-skland-<guideId>'`
     - 百度贴吧（`tieba:<tid>`）：`id = 'plaza-official-tieba-<tid>'`
     - NGA 社区（`nga:<tid>`）：`id = 'plaza-official-nga-<tid>'`
     - B 站（`bilibili:<BV号>`）：`id = 'plaza-official-bili-<BV号>'`
     - 统一设置：`source_kind = 'plaza'`、`author_id = NULL`、`author_nickname = '官方'`、`season_id = catalog.seasonId`（严格锚定当前活跃序列如 `seq1`，严禁串入 `seq0`）、`status = 'visible'`；
   - **深度优化补全（严禁原样照搬残缺草稿）**：结合仓库最新活跃序列解包表（`getActiveSeasonCatalog()`）与原帖实战逻辑，补全并润色清晰的 **前期 / 中期 / 后期 3 阶段（完整 15 回合节奏与推荐本数）**、核心主 C 与关键挂件装备分配、整备区替补摇摆位及策略家实战运营备注（严格区分策略家名称与关联干员名称，如 `band_pith` 策略家名为 `Pith` 而非干员名 `盟约·辅助干员`）。

4. **本地四关零异常强校验与幂等 SQL 生成**：
   - 在临时校验脚本（放 `work/` 或仓外 `scratch/`，严禁写入 Git 跟踪目录）中，每条候选入库前必须全部通过以下 4 道硬门禁（任一报错必须在本地修正至 `0` 异常，无法合理修复的残次条目改判 `rejected` 绝不带病入库）：
     1) `getActiveSeasonCatalog()`：干员、装备、策略家、盟约 100% 命中当前活跃序列白名单；
     2) `computeLineupAlliances()` + `recomputeDerivedRounds()`：盟约层数与派生回合数据自动对齐；
     3) `validLineup()`（`src/shared/lineupValidator.mjs`）：人口上限、装备槽位、同名冲突等结构校验全绿；
     4) `workshopLineupToMetaCompGuide()`：前端广场卡片与跟打详情转换零异常。
   - 导出幂等 `INSERT ... ON CONFLICT(id) DO UPDATE` SQL 至被 `.gitignore` 忽略的 `work/skland-import-<date>.sql`。

### 入库前：反胡局去毒与难度分层硬标准

在通过下方 V3_1_1 机制门禁（`scripts/validate-mechanisms.mts`）基础上，每条新入库或重修官方阵容必须满足以下 5 条硬标准：

1. **禁止天胡前提当通用攻略**：凡默认要求 `>=3` 枚非策略白送转职球、强求多张 6 费卡追精锐、长驻低本裸赌双精锐无止损、或依赖组排队友发牌/持续吸血且无低胡退路的单局幸存者偏差帖，一律淘汰（`rejected` / `status='hidden'`），不得带病入库。
2. **强制置顶 `【门槛与风险】` 体检句**：每套 `summary.build` 最前面必须以 `【门槛与风险】` 开头（45~110 字），明确写清：① 核心 Ban 位/发牌硬前提；② 最易翻车阶段与克星（前期脆/吸血/怕飞机/怕隐匿/缺奶）；③ 脸黑降配止损方案。
3. **清零标题与正文的夸大误导词**：严禁在非否定语境下使用 `999`、`800层`、`零压力`、`稳兜`、`必稳`、`有手就行`、`无脑`、`经济永动`、`满神装`、`随便乱杀`、`闭眼通关`、`无限技能/技力/再部署` 等夸大词。
4. **严格校准三档 `difficulty`（与 `lineup.category` 一致）**：
   - `新手轮椅`（宁缺毋滥）：须同时满足 0~1 非赠转职、低 6 费依赖（四五本可闭环）、道中战力扎实不吸血、Ban 位容错高；凡倒转/999/多转职/多 6 费刚需/无奶脆皮一律禁标 `新手轮椅`；
   - `进阶公式`：主流强势公式，1~2 转职或 1~2 张高费核心，有明确低胡兜底线；
   - `高难上限`：涉及倒转、多随机转职、多 6 费精锐、前期吸血/高操作或极吃 Ban 位/怪池的上限构筑。
5. **同体系去重淘汰与安全隐藏契约**：同大盟约同策略若被更稳、更全的上位阵容完全覆盖且无独立 Ban 位对策，不堆砌下位冗余；淘汰现网旧官方阵时，在 D1 中置 `status = 'hidden'` 与服务端 `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`（不物理 `DELETE` 行，既触发 `/v1/comps/sync?since=` 自动下发 `deletedIds` 清理客户端，又确保 `share_codes` 历史短分享码 100% 持续可用；**严禁触碰 `author_id IS NOT NULL` 的社区玩家投稿**）。

### 入库前：序列 I（V3_1_1）机制门禁

在本地四关后、生成 SQL 前执行。使用官方条目数组或裸 `WorkshopLineup[]`，非空、同序列、ID 唯一；任一硬错误必须修复并复跑，存疑条目暂缓。示例：`node --import tsx scripts/validate-mechanisms.mts <待验.json>`。本脚本仅校验，不联网、不写库（同步覆盖 `【门槛与风险】` 置顶体检句、非否定语境夸大误导词扫描与外层 `difficulty === lineup.category` / `title === lineup.title` 一致性断言）。

1. **结构与派生数据**：按 `getActiveSeasonCatalog()` 核对干员、装备、策略和盟约；封面及禁选核心须在阶段或整备区。校对人口、同名、槽数、15 回合覆盖与升本顺序，重算 `recomputeDerivedRounds` 和末阶段 `computeLineupAlliances`，逐项核对 `allianceRequirements` 与必需盟约激活。`validLineup`、`workshopLineupToMetaCompGuide`、全文屏蔽词检查均须通过。
2. **技能与装备**：按干员锁定全局技能，编号不得超 `operatorReference.abilities[姓名].skills.length`；特殊“暴躁铁皮”按解包固定技能。禁写局内切换、必切或切回技能。动态读取 `pactEncyclopediaData.weapons` 普通和精锐说明，装备时销毁、随目标销毁、下回合销毁（博士投影）均只作消耗说明，不占常驻槽。博士投影不是变形同构体底材。
3. **回合与装备文案**：按 `mentionedOperators` 检查回合提及的有效等阶不超过 `level === 1 ? 1 : Math.min(6, level + 1)`；“暴躁铁皮”豁免，莫菲丝按有效 T5 验证，不回写 `unit.tier`。`summary.gear`、各阶段 `gearNote` 核对可用名单。信仰搅拌机、昆图斯、但书 R4 才解锁。
4. **触发与伤害**：坚雷只增战斗叠层上限，华法琳实际面朝并赋予开技叠层的目标可例外，不能点华法琳本人。铃兰和投资人仅放大获得时，苏苏洛和塞雷娅仅重复休整期结束时。凯瑟琳单次至多 3 件，白铁仅升级自己携装。伊比利亚附加持续法伤，元素伤害不可称真伤；真伤要核实来源。3 奥术才反隐；独行仅要求在场恰好 1 名独行，不要求周围留空。
5. **专属与户口**：六盟约替换分别核对望、洛洛、娜仁图亚、歌蕾蒂娅、焰尾、耶拉、裁度；普通六盟约与备选策略分开写。诗怀雅、余仅炎，黍炎与远见，Mon3tr 仅协防，迷迭香精准与助力，夕炎与奥术，吉星仅奇迹。转职另核底材与槽位。
6. **复核与落库前检查**：文本规则不能替代语义审核；对否定句、跨句主语、转职、条件分支及解包例外逐项裁定，保留规则、字段、前后文。只生成相对新鲜基线有真实差异的官方 ID，保留互动和创建时间。用迁移表本地重放两次，第二次应零写入，社区整行不变。执行时才以同一 `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` 写 `updated_at` 与 `$.updatedAt`；本地通过不代表已经上线，获准生产写入后另验 `?since=`。

5. **生产 D1 写入（防增量同步时间差铁律）**：
   - **SQL 中的 `updated_at` 以及 `comp_json` 内的 `$.updatedAt` 严禁硬编码或由脚本提前生成，必须由 D1 服务端在执行瞬间使用 `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` 写入**（防止 `npx wrangler` 启动延迟导致 `updated_at < 客户端 lastSyncAt` 漏同步）；
   - 从 `cloudflare/` 目录静默读取 `..\work\secrets\cloudflare-api-token.txt`（严禁回显任何密钥），记录写入前 30 秒的 UTC ISO 作为校验基准 `$sinceIso`，执行 `npx wrangler d1 execute prts-stronghold-db --remote --file ..\work\skland-import-<date>.sql --json`，断言 `success === true`。

6. **线上 `?since=` 增量同步验收与北京四结案归档**：
   - 用 `curl.exe -4 -sS "https://api.prts325.top/v1/comps/sync?since=$sinceIso&season=<catalog.seasonId>"` 经 stdin 管道传给 `node -e`（**必须实测带 `?since=` 的增量接口**），断言 `ok === true`、本次新增条目全部返回、`authorNickname === '官方'`、`updatedAt > sinceIso` 且 `updatedAt === lineup.updatedAt`；
   - **回写北京四已审账本（模式 A 必做）**：将本轮全部已入库（`status: "imported"`）与已剔除/合并（`status: "rejected"`）的候选 `uid` 清单通过 stdin JSON 提交至 `ssh prts-bjs4 "/usr/local/bin/prts-ops candidates-resolve"`（即使本轮全员被判灌水淘汰 `0` 条入库，也必须调用 `candidates-resolve` 把淘汰 `uid` 标为 `rejected` 清空待审积压）；
   - 删除 `work/skland-import-*.sql` 等本地临时脚本，向用户输出精简入库回执（入库套数与阵容标题 + 自动筛除/合并条数及简因）。

## 避坑检查点
- [ ] 用户发送「确定」时是否做到了**全程零追问、零人工挑拣**直接完成精筛、15 回合优化、强校验与写库？
- [ ] 四源官方入库 ID 是否严格遵循 `plaza-skland-<gid>` / `plaza-official-tieba-<tid>` / `plaza-official-nga-<tid>` / `plaza-official-bili-<BV>` 且锚定活跃 `seq1`？B 站无法还原完整 8 人文本构筑的是否严格标 `rejected`、零脑补入库？
- [ ] 是否严格落实反胡局 5 条硬标准（禁天胡前提、`summary.build` 以 `【门槛与风险】` 开头、零夸大词、严控 `新手轮椅` 且 `difficulty === lineup.category`、淘汰置 `status='hidden'` 保老分享码并触 `deletedIds` 且零触碰社区玩家行）？
- [ ] 每条阵容是否均通过 `validLineup()`、`workshopLineupToMetaCompGuide()` 与 `scripts/validate-mechanisms.mts` 序列 I 机制及反胡局门禁零异常强校验？
- [ ] SQL 中 `updated_at` 与 `$.updatedAt` 是否全部由 D1 服务端 `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` 生成，并实测通过 `?since=` 增量接口？
- [ ] 本批 `imported` 与 `rejected` 候选是否已回写 `prts-ops candidates-resolve` 归档，且本地 `work/` 临时文件已清理、零入 Git？
