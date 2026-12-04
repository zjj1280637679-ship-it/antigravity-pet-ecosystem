# antigravity-computer-control (Prototype v0.1.0)

独立、零 GUI 耦合、数据驱动且经过形式化验证的 Windows 桌面控制试做版插件。调试稳定后可通过只读 HTTP/SSE 与 API 组合接入 `antigravity-live-canvas`，严守 `NEED-02`（执行层与表现层零胶水）。

## 核心特性

- **SSOT 数据驱动微核心 (`specs/*.json` + `kernel/*.mjs`)**：零 OS 副作用纯状态机，所有策略分级、状态转移、运动包络与架构红线集中在 JSON 规范中。
- **原生 Rust Win32 引擎 (`daemon-rs/` → `bin/cua-engine.exe`)**：
  - 独立 **STA COM 线程** 驱动 `IUIAutomation`（`Invoke / Value / Toggle / SelectionItem / Scroll`）
  - **抗遮挡单窗捕获**（`PrintWindow(PW_RENDERFULLCONTENT)` + 自动黑帧检测与 GDI 兜底）
  - 融合 `dsh-compound-eye` 的 **原生 1:1 先切后缩 + 目标框避让切缝**
  - 融合 Codex `levity 1.7.0` 的 **4 帧时序稳定去噪差分 + Win32 Caret 先验 + 隐私最小化低层急停钩子**
  - 融合 `mouselatch-agent` 的 **按键/修饰键引用计数正交持握 + 120Hz 安全样条 + 90s 租约与属主 PID 看门狗**
- **形式化验证工具链 (`tools/`)**：
  - `node tools/model-checker.mjs` — 全状态 BFS 模型检验（证明 `INV-01..INV-10` 零违规）
  - `node tools/kg-audit.mjs` — 架构知识图谱与解耦红线静态审计
  - `node tools/dry-run-simulator.mjs` — 12 项对抗性故障注入仿真
  - `node --test tests/smoke.test.mjs` — 端到端 MCP + Dry-Run + 真实 Windows 只读集成验证
