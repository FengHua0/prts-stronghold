---
name: self-retrospective
description: >-
  Run structured conversation and git-history retrospectives to distill reusable root-cause
  rules and SOP skills, and perform periodic rule compaction every 5-10 iterations.
metadata:
  iteration_count: "8"
---

# 双日复盘沉淀与规则库瘦身 SOP

## 适用触发场景
1. 每两天定时任务自动拉起新会话复盘近 48 小时对话日志与 Git 提交；
2. 用户在对话中要求复盘沉淀经验。

## 执行步骤
1. **采集近 48h 证据（定时或手动模式下）**：同时扫描 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 与 T3 Code 路径 `%USERPROFILE%\.t3\userdata\providers\antigravity\*\antigravity-acp\brain\*\.system_generated\logs\transcript.jsonl` 中最近 48 小时修改过的本仓库相关会话（剔除跨项目会话及 `delegated-task` 派生的盲测/施工子代理日志，仅提取顶层主对话真实用户指令）及仓库 `git log --since="2 days ago" --oneline`，提取返工提交、用户纠正指令与踩坑修复；若近 48h 无实质交互，直接简短汇报「近两日无新增摩擦点」并结束。
2. **去噪与分流**：严格剔除一次性文件/拼写噪音，仅保留跨任务复用的「根因 → 正确做法」，按「是什么/边界 → `AGENTS.md`」与「多步流程 → `.agents/skills/*`」分流。
3. **去重合并与定期瘦身检查**：
   - 读取 `AGENTS.md`、`.agents/skills/*` 及本文件 frontmatter 的 `iteration_count`；跨设备通用协作规则与技能**仅写入本仓库并随 `origin/main` 双机同步**（本机全局 `GEMINI.md` 仅保留用户显式配置的单机专属模型/算力调度规则，复盘严禁覆写或清空单机 `GEMINI.md`）；
   - **常规迭代**：优先合并改写已有条目，单条控制在 1~2 句祈使句；
   - **每满 6 次迭代（5~10 次区间中值）自动触发「瘦身专场」**：通读全部规则与技能文件，合并同类项、删除已被代码根治或过时的历史约束、压缩总字数（保持 `AGENTS.md` ≤ 45 行），防止规则膨胀导致遵循率下降。
4. **先出提案、等确认再落盘**：输出标准 4 段式提案（丢弃噪音 / 拟更新规则 / 拟沉淀技能 / 待拍板问题），**未经用户明确回复「确认」严禁直接修改任何配置文件**；确认落盘后将 `iteration_count` 加 1、验证并推送 `origin/main`（确保另一台电脑 `git pull --ff-only origin main` 即可同步最新规则与技能）。

## 避坑检查点
- [ ] 是否做到了「未经用户确认绝不提前写入任何规则或技能文件」？
- [ ] 新增内容是否已与旧条目合并去重（杜绝泛泛而谈的空话）？
- [ ] `iteration_count` 是否达到 6 的倍数、是否需要执行本次「合并同类项 + 删过时约束 + 压缩字数」专场？
