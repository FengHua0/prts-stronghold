---
name: project-memory
description: >-
  Query and maintain the per-module architectural decision and pitfall registry
  (docs/PROJECT_MEMORY.md) before modifying sensitive modules or delegating tasks,
  so past mistakes and disproven approaches are never repeated across threads or machines.
---

# 项目决策与历史雷区记忆 SOP（Project Memory）

## 触发时机（强制）
1. **动代码或派工单前**：只要任务涉及以下任一模块，**必须先读取 [docs/PROJECT_MEMORY.md](../../../docs/PROJECT_MEMORY.md) 对应章节**，并将命中的「禁止重走的死路」直接作为硬约束写进设计方案或子代理工单（`delegate_task` prompt）：
   - `M1` Android 悬浮窗 / WebView / `MediaProjection` 录屏 / 校准记忆
   - `M2` PC 悬浮层 / 抓屏 / 视觉门控 / OBS 录屏兼容
   - `M3` Android 本地 VPN 抓包 / 协议解析 / 实时快照推送
   - `M4` 四端商店描框 / 追金与追踪口径
   - `M5` 热更槽 / 规则 JSON / 发版总闸协同
   - `M6` 长会话防卡死与大媒体处理
2. **根治 P0/P1 返工或完成重大架构改革后**：必须把「真实踩坑现象 → 根因 → 禁止重走的死路 → 正确模式」精炼追加或合并进 [docs/PROJECT_MEMORY.md](../../../docs/PROJECT_MEMORY.md)。

## 编写铁律
- **只记跨任务可复用的架构/系统级雷区**，绝不记一次性拼写错误或过时任务进度（进度走 `docs/WORK_PLAN.md` 与 `docs/HANDOFF.md`）。
- 每条记录必须包含**涉事路径**与**为什么不能这么做**（避免泛泛空话）；同类问题合并改写，单文件长期控制在 ~200 行以内保持高信噪比。
- 新增或更新记忆后随本批提交推送 `origin/main`，确保双机与后续新线程无缝共享。
