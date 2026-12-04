<div align="center">

<img src="assets/logo.png" alt="Antigravity Live Canvas Logo" width="108" height="108" />

# Antigravity Live Canvas（直播画布）

**面向 Google Antigravity 的零依赖、向上反瀑布流固定采样注意力滑动窗口 Sidecar 画布插件 —— 支持 Agent 全工具动作捕捉与零耦合「插件的插件」扩展宿主架构。**

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![CI](https://github.com/zjj1280637679-ship-it/antigravity-live-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/zjj1280637679-ship-it/antigravity-live-canvas/actions/workflows/ci.yml)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933.svg)](package.json)

[English](README.md) | **简体中文** | [扩展开发手册 (Extension API)](docs/EXTENSION_API.md) | [更新日志](CHANGELOG.md)

</div>

---

## 效果展示

<p align="center">
  <img src="docs/images/pet-stage-showcase.png" alt="Live Canvas + 界宠剧场 7 角色全景展示" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/standby-dark.png" alt="Live Canvas 待机模式双子星猫" width="320" /><br />
      <sub><b>待机画布</b> — 高精 Unicode Braille 双子星猫点阵艺术，深浅主题自动跟随</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/fx-gen-dark.png" alt="实时代码逐字生成回放" width="320" /><br />
      <sub><b>实时回放</b> — 向上反瀑布流滑动窗口 + 删除/生成两阶段逐字慢播</sub>
    </td>
  </tr>
</table>

---

## 核心特性

- **纯净全出血向上滑动窗口**：将 AI 对代码与文档的改动以固定采样窗口、由下至上的平滑反瀑布流呈现，配合「先擦除、再逐字写入」两阶段优雅慢播，不再眼花缭乱。
- **Agent 全动作实时捕捉**：通过 `PreInvocation`、`PostToolUse(*)`、`PostInvocation`、`Stop` 全生命周期钩子，捕获编辑、阅读扫描、代码检索、终端命令、网页调研与子代理调度；采用跨进程目录锁 + `O_APPEND` 追加写入，高并发工具调用不丢帧、不冲突。
- **高性能舞台导演（`server/stage-director.mjs`）**：基于 $O(N \log N)$ Patience Diff 算法，将大段改动提炼为边界清晰、丝滑可看的剧场切片，自动过滤 lock 文件与二进制文件。
- **零耦合「插件的插件」宿主架构（`window.LiveCanvasHost`）**：父插件主程序对宠物/特效**零认知、零引用**；子插件通过 `/api/extensions` 自动发现，并经由沙箱化的 `/api/ext-asset` 加载。删掉或禁用任何子插件，父插件立即无感回退为纯净代码画布。
- **内置 7 角色零耦合示例子插件（`extensions/pet-stage-fx`）**：纯 HTML5 Canvas 2D 程序化绘制 7 种风格迥异的界面化身（概念灵感源自 `codespider-studio`），零外部图片素材、零第三方库。
- **真正零依赖、免构建**：全部基于 Node.js 原生标准库 + Antigravity 内置 `sidecar_sdk` + 原生 HTML/CSS/JS，克隆后无需 `npm install` 或打包即可直接运行。

---

## 系统架构

```mermaid
flowchart LR
  subgraph AGY["Google Antigravity 生命周期"]
    H["hooks.json<br/>PreInvocation / PostToolUse(*) / PostInvocation / Stop"]
  end

  subgraph CORE["Live Canvas 父插件（零耦合扩展宿主）"]
    CAP["hooks/capture.mjs<br/>跨进程锁 + O_APPEND 采集器"]
    DIR["server/stage-director.mjs<br/>O(N log N) Patience Diff"]
    DATA[("PLUGIN_DATA<br/>scenes.jsonl 与 turn_state.json")]
    MAIN["sidecars/canvas/main.mjs<br/>SidecarApp + /api/scenes + /api/extensions"]
    UI["sidecars/canvas/{index.html,styles.css,app.js}<br/>反瀑布流画布 + window.LiveCanvasHost"]
  end

  subgraph EXT["独立解耦子插件（可选插拔）"]
    P1["extensions/pet-stage-fx/<br/>7 种程序化 Canvas 2D 界宠"]
    P2["~/.gemini/config/live-canvas-extensions/&lt;id&gt;/<br/>用户 / 社区外部扩展目录"]
  end

  H --> CAP
  CAP --> DIR
  CAP --> DATA
  DATA --> MAIN
  MAIN --> UI
  P1 -. "通过 extension.json 自动发现" .-> MAIN
  P2 -. "通过 extension.json 自动发现" .-> MAIN
  MAIN -. "沙箱化 /api/ext-asset 分发" .-> UI
```

---

## 快速安装

> **环境要求**：Google Antigravity（桌面端或 CLI）与 Node.js >= 20。

### 方式一：通过 Antigravity CLI 安装（推荐）

```bash
git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git
agy plugin install ./antigravity-live-canvas
```

### 方式二：手动克隆到插件目录（零工具）

直接将仓库克隆到全局 Antigravity 插件目录即可自动生效：

- **Windows (PowerShell)**：
  ```powershell
  git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git "$env:USERPROFILE\.gemini\config\plugins\live-canvas"
  ```
- **macOS / Linux**：
  ```bash
  git clone https://github.com/zjj1280637679-ship-it/antigravity-live-canvas.git ~/.gemini/config/plugins/live-canvas
  ```

### 打开画布

在任意 Antigravity 对话中输入：

```text
/live-canvas
```

点击对话中生成的 **`Live Canvas`** 原生胶囊按钮即可在右侧辅助栏展开或收起直播画布。

---

## 内置零耦合子插件：`pet-stage-fx`（界宠剧场）

`extensions/pet-stage-fx` 是基于 `window.LiveCanvasHost` 接口开发的官方参考子插件，内置 **8 种风格迥异的界面宠物**（7 种纯 Canvas 2D 程序化化身 + 全新 4 态透明精灵 **Gemini Neon** 特供版），可跟随 Agent 的编码、删改、阅读扫描、思考与工具执行动作实时编舞：

| # | 角色名称 | 标识 ID | 招牌动作与特效 |
| :-: | :--- | :--- | :--- |
| 1 | **双子星芒 · Gemini** | `gemini` | 星浮光炮、星门跃迁与变猫彩蛋 |
| 2 | **双子星 · Gemini Neon** | `gemini-neon` | 4 态透明精灵本体（`sideA`/`work`/`sideB`/`blackcat`）× 双侧浮游符阵绕面光束、2.5D 体素火花、中距变赛博黑猫跃迁与远距双星门折跃 |
| 3 | **字符画巨鲸 · Whale** | `whale` | 虫洞鲸跃、字符水柱喷涌 |
| 4 | **机械蜘蛛 · Spider IK** | `spider` | 8 足 2-Bone 逆运动学步态、悬丝织码 |
| 5 | **神圣天使 · Seraph** | `angel` | 双翼滑翔、圣光光环铭刻赐写 |
| 6 | **可爱橘猫 · Tabby** | `cat` | 桌宠抛物弹跳、落地挤压回弹与肉垫踩奶拍字 |
| 7 | **幽灵骷髅 · Wraith** | `skeleton` | 幽浮瞬步、骨爪隔空刻蚀代码 |
| 8 | **立体机动斥候 · ODM** | `odm` | 双锚钢索喷射、双刃高速斩修 |

### 切换纯净版画布（无任何宠物特效）

由于 `pet-stage-fx` 与父插件完全解耦，你有 3 种方式随时获得绝对纯净的代码画布：

1. **界面一键休眠**：点击画布右上角角色按钮，选择 **休眠关闭**（零渲染开销）。
2. **清单关闭**：将 `extensions/pet-stage-fx/extension.json` 中的 `"enabled"` 改为 `false`。
3. **彻底移除**：直接删除 `extensions/pet-stage-fx/` 整个文件夹，父插件照常丝滑运行，零报错。

### 安装外部第三方子插件

除随主仓附带的 `extensions/` 外，Live Canvas 还会自动扫描独立的外部扩展目录：

```text
~/.gemini/config/live-canvas-extensions/<你的扩展ID>/
```

也可以通过环境变量 `LIVE_CANVAS_EXTENSIONS_DIR` 指定自定义扩展根目录。完整接口、14 个编舞事件和最小开发模板请参阅 [docs/EXTENSION_API.md](docs/EXTENSION_API.md)。

---

## Gemini 精致模组素材包（`materials/gemini-refined-module/`）

如果你想基于 `window.LiveCanvasHost` 打造精灵贴图或 Live2D 级扩展，本仓库还独立收录了源自 `codespider-studio` 的 **[Gemini 精致模组素材与参考引擎包](materials/gemini-refined-module/README.md)**（与主插件运行态完全物理隔离）：

- **Classic 经典版 & Gemini Neon 特供版全套精灵**：透明底四态 PNG、循环展示 GIF、命中/卖萌致歉情绪立绘，以及 **Live2D 三层单眼追踪贴图**（眼白 + 虹膜 + 眼眶遮罩）。
- **参考 TypeScript 引擎与绿幕抠图管线**：含 `geminiEditions.ts`、`geminiSprites.ts`、`spriteChromaKey.ts`、`neonConceptDirector.ts`、`neonConceptRenderer.ts` 及自动化精灵/GIF 构建脚本。
- **完整技术白皮书与生图指南**：收录 [`GEMINI_NEON_CONCEPT_TECH_SPEC.md`](materials/gemini-refined-module/docs/GEMINI_NEON_CONCEPT_TECH_SPEC.md) 及 7 张视觉锁参考帧。

> 协议边界说明请参阅 [`materials/gemini-refined-module/ATTRIBUTION.md`](materials/gemini-refined-module/ATTRIBUTION.md)（源码与文档采用 Apache-2.0；二创角色视觉参考图与衍生精灵采用 CC BY-NC-SA 4.0 非商用署名共享）。

---

## 本地测试与插件校验

运行零依赖 Node 内置测试套件（含全仓语法检查、清单合规检查、**父子插件零耦合守卫**、**隐私路径防泄露守卫**、Patience Diff 与 6 路并发 Hook 压力测试）：

```bash
npm test
```

使用 Antigravity 官方 CLI 执行严格插件校验：

```bash
agy plugin validate . --strict
```

---

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 协议开源，版权与归属说明详见 [NOTICE](NOTICE)。
