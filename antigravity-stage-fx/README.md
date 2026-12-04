# Stage FX (`antigravity-stage-fx` v0.3.0)

独立 AI 电脑控制化身特效引擎——**仅对齐画布美术素材（本地自包含透明 PNG），严禁程序复用桌宠或代码宠物引擎，严格仅在 AI 操控电脑时自动现身，人类正常使用电脑时 100% 静默隐藏**。

## 核心特点

- **自包含对齐美术素材（零引擎复用）**：自带本地高精透明 PNG 角色包 `assets/avatars/gemini-neon/` 与 `assets/avatars/gemini-classic/`（`idle / work_cast / pensive / blackcat` 多态自动切换），与桌宠、代码宠物三端引擎完全独立、零胶水、可同时共存。
- **严格 AI 独占触发 (`SFX-INV-11`)**：默认 `watchMode: "injected_only"` + `aiOnlyAutoHide: true`：
  - 人类平时移动鼠标、点击、打字：**`effectiveAlpha === 0`**，绝不弹出角色、光带或任何干扰。
  - 仅当 AI 注入键鼠 (`LLMHF_INJECTED / LLKHF_INJECTED`) 时：**瞬时在 AI 操作点旁现身**，全屏抛物弹跳追逐点击点、拖拽轨迹与真实 Win32/UIA 文本输入光标。
  - AI 操控结束（默认 `1.8s`）或真人介入接管：**自动礼让淡出归零 (`alpha = 0`)**。
- **全量特效 + 原生截屏免疫**：默认开启 Windows `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`，截图 API 天然 0 像素可见，人眼享受满血特效。
