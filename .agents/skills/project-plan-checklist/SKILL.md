---
name: project-plan-checklist
description: >-
  Run a 5-gate pre-flight anti-rework checklist before coding and maintain the living
  work backlog (docs/WORK_PLAN.md) across sessions, separating unit-test pass from
  real-device verification.
---

# 需求开工前防返工清单与活体计划 SOP（Project Plan Checklist）

## 一、活体需求池（`docs/WORK_PLAN.md`）
- 凡累计 ≥ 3 项反馈、跨端改造或多批次工程，统一在 [docs/WORK_PLAN.md](../../../docs/WORK_PLAN.md) 登记（编号、端/模块、优先级、实锤根因、执行批次、验证状态），**禁止依赖超长聊天记录硬记进度**。
- 状态严格区分 **`[单测/编译绿]`** 与 **`[真机/实机已验]`**，绝不用单测或桌面模拟勾掉真机验收项。
- 完成后在清单标明 commit hash 与实际已验边界；全部验收封版后将已完结条目归档或清理，保持清单轻盈。

## 二、动代码前必过 5 关防返工检查（Pre-flight 5 Gates）
在输出方案或下发 `delegate_task` 之前，逐条核对本次改动涉及的边界：

1. **首次态与空态（First-run & Empty）**：全新安装、未授权录屏、未选阵、R1 尚未刷出目标卡、数据为空时，体验是否无阻断且不误隐藏核心功能？
2. **跨局与重启持久化（Persistence & Lifecycle）**：打完一局回大厅、开新局、切后台、锁屏、系统杀进程重建、正反旋转/系统栏微变时，校准与偏好是否不丢、局内旧状态是否不残留？
3. **权限拒绝与外部中断降级（Failure & Revocation）**：用户拒授或中途手动停止录屏/悬浮窗/VPN、WebView 渲染进程崩溃（`onRenderProcessGone`）、切网 Wi-Fi↔5G 时，是否优雅降级且绝不导致发烫/掉框/断游戏登录？
4. **物理形态与配置联动（Device & Config Parity）**：异形屏/挖孔/折叠屏/正反横屏是否零越界；是否同时核对了 `public/catalog/*.json` 热更规则文件与代码默认值一致，防旧 JSON 覆写新逻辑？
5. **四端一致与历史雷区对表（4-Client Parity & Memory Check）**：Android Full / Android Lite / PC Full / PC Lite 口径是否对齐；是否已查 [docs/PROJECT_MEMORY.md](../../../docs/PROJECT_MEMORY.md) 并将命中雷区写入工单禁令？
