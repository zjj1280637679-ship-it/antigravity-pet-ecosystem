# Antigravity 桌宠生态 · 概念展示分镜脚本（8 章四插件完整版 · 约 108 秒）

- **舞台页面**：`<WORKSPACE>\outputs\antigravity-showcase\stage\index.html`（单文件、零外部依赖、离线可用、深色主题，适配 `2880×1620` 物理屏 / `1440×810` 逻辑屏 @200% DPI）
- **切章与联调接口**：
  - 局部回环自动控制（推荐实拍抗干扰模式）：通过 `http://127.0.0.1:<port>/index.html?auto=1#ch=1` 打开时：
    - 每 `150ms` 轮询同源 `GET /api/state`（JSON：`{"chapter": 1..8, "resetSeq": 0.., "liveCanvasUrl": "http://127.0.0.1:<p>/"}`），自动切章、重置第 5 章目标/输入框并自动绑定第 2 章 `<iframe id="live-canvas-frame">`；
    - 停留在第 6 章时，每 `300ms` 轮询同源 `GET /api/director-snapshot`（脱敏 JSON：`{fsmState, onlineMask, activeLeases, desktopVisible, stageActive, rosterSummary}`，零令牌字段），实时刷新导演台状态面板与接力高亮。
  - URL 锚点/参数：`index.html#ch=1` ～ `#ch=8`（监听 `hashchange` 无刷新切章），或 `?ch=1` ～ `?ch=8`；支持 `?hud=0` 隐藏底部页码点及 `?liveCanvasUrl=http://127.0.0.1:<p>/` 联调直连。
  - 键盘快捷键：非编辑态支持 `ArrowLeft`/`ArrowRight`、`PageUp`/`PageDown`、`1`～`8` 切章、`R`（第 5 章重置）；第 5 章 `#ai-input-box` 聚焦时保留方向键与数字键用于打字，可用 `PageUp`/`PageDown` 或 `Alt+ArrowLeft/Right` 切章（`Escape` 失焦）。
- **拍摄前准备与安全底线**：
  1. 使用独立 `chrome.exe`（`--kiosk` + 独立 `--user-data-dir` + `--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"` + `--disable-extensions`）打开舞台页，确保零外网劫持与零隐私泄露。
  2. 记录三份 `%APPDATA%\antigravity-{desktop-pet,stage-fx,pet-director}\settings.json` 的 SHA-256。
  3. **禁止调用旧版 `stage_fx` MCP 的 `set_config`**；所有配置变更一律通过回环 HTTP 且显式传 `persist: false`（端口与令牌动态读 `runtime.json`，严禁输出明文令牌）。
  4. 每次 `SendInput`（仅第 4、5 章）前必须同时核验前台窗口为舞台浏览器且标题包含 `Antigravity`；桌宠自定义气泡文案控制在 **9 字以内** 防右缘裁切。

---

## 分镜总览（总时长约 108 秒）

| 章节 | 标题 | 建议时长 | 累计时间 | 核心演示插件 / 对象 |
|---|---|---:|---:|---|
| 第 1 章 | 片头：四插件生态总览 | 8 秒 | 0:00 – 0:08 | 四插件总览 + 桌宠静待 |
| 第 2 章 | 画布直播 (`antigravity-live-canvas`) | 16 秒 | 0:08 – 0:24 | 真实 `live-canvas` 前端 + `pet-stage-fx` 画布宠物 |
| 第 3 章 | 桌面宠物 (`antigravity-desktop-pet`) | 14 秒 | 0:24 – 0:38 | 独立桌宠动作、气泡与零污染换装 |
| 第 4 章 | 电脑控制 · 舞台化身 (`computer-control + stage-fx`) | 16 秒 | 0:38 – 0:54 | 200% DPI 对比 + AI 四角追逐 |
| 第 5 章 | 电脑控制 · AI 注入实操 | 18 秒 | 0:54 – 1:12 | 四角目标 A/B/D/C 点击 + 中央文本框打字 |
| 第 6 章 | 聚合导演台 (`antigravity-pet-director`) | 18 秒 | 1:12 – 1:30 | 真实 `rehearse-relay` + 导演台实时状态面板 |
| 第 7 章 | 稳健与安全：四插件第二阶段工程成果 | 12 秒 | 1:30 – 1:42 | 五张安全与机制成果卡片 |
| 第 8 章 | 片尾 | 6 秒 | 1:42 – 1:48 | 四支柱总结 + 桌宠告别气泡 |

---

## 逐章执行指引

### 第 1 章 · 片头（8 秒 | 0:00 – 0:08）
- **切章**：`/api/state` → `chapter: 1`（或 `#ch=1`）
- **舞台画面**：居中呈现「Antigravity 桌宠生态 · 概念展示（开发版）」与四插件支柱卡片（画布直播 / 桌面宠物 / 电脑控制 / 聚合导演），四角与下缘留白。
- **表演动作**：保持 `desktop-pet` 常驻，触发一次轻快打招呼动作与 ≤9 字气泡（如「桌宠生态概念展示」）。

### 第 2 章 · 画布直播 `antigravity-live-canvas`（16 秒 | 0:08 – 0:24）
- **切章**：`/api/state` → `chapter: 2`（已预绑定 `liveCanvasUrl`）
- **舞台画面**：左侧为标题与三条核心亮点（向上注意力滑动窗口 / 真实画布伴随宠物 / Hook 隐私脱敏与缓存限额），右侧为 `560px × 76vh` 模拟 IDE 侧栏玻璃画框，嵌入真实 `live-canvas` 前端与 `pet-stage-fx` 画布伴随宠物。
- **表演动作**：
  1. 先对 `desktop-pet` 下发 `persist: false` 临时隐藏租约，避免桌面宠物与画布伴随宠物重叠混淆。
  2. 调用演示服 `POST /demo/reset` 回到场景 1（读取路由），随后每隔 ~3.5 秒依次调用 `POST /demo/next` 推送 4 条干净代码场景（阅读 → 修改 Diff → 运行单测 → 全绿通过），展示向上滑动窗口与真实画布宠物状态切换。
  3. 切入第 3 章前释放 `desktop-pet` 暂隐租约。

### 第 3 章 · 桌面宠物 `antigravity-desktop-pet`（14 秒 | 0:24 – 0:38）
- **切章**：`/api/state` → `chapter: 3`
- **舞台画面**：上方为标题与副标题，中央与四角完全留白作为「桌宠表演区」。
- **表演动作**：
  1. 桌宠恢复现身，触发跳跃/工作动作与 ≤9 字中文气泡（如「独立常驻，活力上线」）。
  2. 通过 HTTP 下发 `persist: false` 临时外观切换（如 `gemini-neon`）配气泡「临时换装 · 零污染」，停留 3~4 秒后立即释放租约恢复原造型，展示用户配置零污染。

### 第 4 章 · 电脑控制 · 舞台化身 `computer-control + stage-fx`（16 秒 | 0:38 – 0:54）
- **切章**：`/api/state` → `chapter: 4`
- **舞台画面**：四角点亮青色坐标角标（`TL/TR/BL/BR`），中下方展示自绘 SVG「修复前仅覆盖左上 1/4 → 修复后 2880×1620 全屏四角完整覆盖」对比图。
- **表演动作**：
  1. 确认已对 `stage-fx` 下发 `excludeFromCapture: false, persist: false`（按 TTL 续期）。
  2. 仅在舞台窗口内通过 AI 注入移动（核验 `hwnd` 且标题含 `Antigravity`），依次掠过屏幕 **左上 → 右上 → 右下 → 左下** 四个角落，展示 200% DPI 全屏覆盖与光标拖尾，随后静置 2 秒展示化身自动淡出。

### 第 5 章 · 电脑控制 · AI 注入实操（18 秒 | 0:54 – 1:12）
- **切章**：`/api/state` → `chapter: 5`
- **舞台画面**：四角分布 4 个可点击目标（`#target-tl`、`#target-tr`、`#target-bl`、`#target-br`），中央为大号文本注入演示框（`#ai-input-box`）。
- **表演动作**：
  1. 依次点击 `左上目标 A → 右上目标 B → 右下目标 D → 左下目标 C`，每次命中高亮变绿并叠加点击波纹。
  2. 点击中央文本框 `#ai-input-box` 聚焦，逐字注入简短演示文本，展示打字火花与实时计数（`已命中 4 / 4 目标`）。

### 第 6 章 · 聚合导演台 `antigravity-pet-director`（18 秒 | 1:12 – 1:30）
- **切章**：`/api/state` → `chapter: 6`
- **舞台画面**：上方为三步接力流程条（`1 桌宠让位 → 2 化身接棒 → 3 无痕交还`），中上方为实时脱敏导演状态面板（每 300ms 轮询 `/api/director-snapshot`，实时高亮 `FSM 状态`、`活跃租约`、`桌宠可见 / 舞台化身`、`三端在线状态` 与 `5×22 跨端选角` 摘要，绝不显示令牌），下方与四角留作表演区。
- **表演动作**：
  1. 确认 `desktop-pet` 在场可见，调用 `pet-director` HTTP `rehearse-relay`（带 `X-DIR-Token`）。
  2. 完整录制「桌宠临时租约让位 → 舞台化身接棒表演 → 释放租约桌宠自动恢复」全过程，同时让状态面板同步跳动展示真实租约与 FSM 切换。

### 第 7 章 · 稳健与安全：四插件第二阶段工程成果（12 秒 | 1:30 – 1:42）
- **切章**：`/api/state` → `chapter: 7`
- **舞台画面**：3 + 2 布局清晰呈现五大工程成果卡片（`LOOPBACK-AUTH v2` 回环鉴权、急停不可吞与卡键回收、`CONFIG-PATCH v2` 临时租约干净释放、运行态 `buildId` 可核对、Hook 隐私脱敏），零令牌明文。
- **表演动作**：保持画面稳定清晰，桌宠静驻边缘不遮挡卡片文字。

### 第 8 章 · 片尾（6 秒 | 1:42 – 1:48）
- **切章**：`/api/state` → `chapter: 8`
- **舞台画面**：居中展示「Antigravity 桌宠生态」与四支柱总结卡片。
- **表演动作**：触发 `desktop-pet` 致意动作与 ≤9 字告别气泡（如「感谢观看！再见~」），停留 3 秒后淡出结束录制。

---

## 拍摄后收尾核对（供 `@filming` 执行）
1. 关闭 `live_canvas_demo_server.mjs` 子进程与独立 Chrome 舞台进程。
2. 释放所有 `persist: false` 临时覆盖（确认 `stage-fx` `excludeFromCapture` 回落、`activeVolatileLeases === 0`，`desktop-pet` `activeLeases === 0`）。
3. 核对三份 `settings.json` SHA-256 与拍摄前完全一致，确认无卡键与光标异常。
