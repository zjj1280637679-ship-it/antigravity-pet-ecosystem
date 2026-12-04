# 发给 AI Studio（原 `codespider-studio` / `Levity` 项目）的总控执行指令

> 请把本文件夹（或直接把 `Levity_Gemini形象生成任务包.zip`）整体交给写原项目的 AI Studio 对话，然后直接复制下方代码块中的完整指令发送即可。

---

## 直接复制以下提示词发给 AI Studio

```text
请帮我把当前工作区的 `CodeSpider Studio` 升级改造为 **Levity**，并完成「**透明底 GIF 版 Gemini 二创化身 + 100% 纯数学公式特效**」的最小闭环集成！

我已经随对话附带了参考图任务包（`references/01_ref_*.png` ~ `07_ref_*.png`，以及设定说明 `01_角色设定与绿幕抠图规范.md`、`02_分状态生图Prompt与参考图映射.md`、`manifest.json` 和抠图脚本 `scripts/build_gemini_gifs.py`）。

请严格按以下 4 条核心规则执行：

### 1. 品牌与保留策略
- 将项目产品名升级为 **Levity**（定位：AI 具身化身与操控表现层，更新 `metadata.json`、`index.html`、`TopNav.tsx`、`RoadmapView.tsx`、`roadmapData.ts`、`conceptDirector.ts`、`ConceptVideoPlayer.tsx` 中的可见品牌名）。
- **完整保留**现有的 6 个可切换角色（字符画巨鲸、机械蜘蛛、立体机动肌肉男、神圣天使、可爱猫咪、惊悚骷髅），同时新增 **`gemini`（双子星芒 · Gemini）** 作为 `PET_ARCHETYPES` 第一项和默认出场角色，默认进入 `studio` 画布。
- 二创设定必须保留署名：`ZipZipPipe 等 · CC BY-NC-SA 4.0（非商用原型与社区二创）`。

### 2. 生图与「透明底角色 + 纯数学公式特效」严格分离铁律
- 请严格参照 `references/01`~`07` 的外貌特征和 `02_分状态生图Prompt与参考图映射.md` 调用 `generate_image` 生成 4 张原始绿幕图（建议先生成 `gemini_sideA_raw.png` 并审图，再以其为同一角色参考生成 `work` 与 `sideB`，确保脸型、双丸子头、蓝紫→青→粉渐变长发、左丸子头棱镜四芒星发饰、左玫红右琥珀金异色瞳、蓝白偶像短外套百褶裙高度一致）：
  1. `gemini_sideA_raw.png`（Side A 表态：2.5 头身 Q 版反重力浮空、食指点颊自信微笑）
  2. `gemini_work_raw.png`（作业态：前倾悬浮、双手前伸施法织码）
  3. `gemini_sideB_raw.png`（Side B 里态：猫耳微垂、微皱眉扁嘴纠结沉思、双手收拢胸前）
  4. `gemini_blackcat_raw.png`（桌面待命态：异色瞳赛博黑猫坐姿待命）
- **生成图像必须 100% 干净**：背景必须是纯平 `#00FF00` 绿幕；角色体内禁止含任何绿色；角色周围**禁止烘焙**任何星星、闪光粒子、阴影、光环、水洼、魔法射线或文字。
- **所有特效继续由代码里的数学公式实时计算渲染**：
  - 反重力浮空正弦位移 `y = A·sin(ωt)`、速度压弯倾角、有机呼吸缩放；
  - 棱镜四芒星几何体 `drawFourPointPrismStar` 与三体极坐标轨道公转；
  - `WEAVING` 时的三次/二次贝塞尔棱镜星光织补连线；
  - 桌面黑猫脚下的正弦水洼涟漪与异色倒影；
  - 路径 S 型艺术飘带尾迹（`motionGrammar`）以及 AI 指针接管时的四芒星折射喷涌射线（`burstStyle: 'prism-star'`）。

### 3. 去绿幕、去溢色与透明底 GIF 管线
- 请参考 `scripts/build_gemini_gifs.py` 的边界连通域 BFS Flood-Fill + 边缘 2px Green-Despill 算法，将 4 张绿幕原图处理为：
  - `src/assets/gemini/gemini_sideA_idle.png`（384×384 透明 PNG，供 Canvas 高清绘制）
  - `src/assets/gemini/gemini_work_cast.png`
  - `src/assets/gemini/gemini_sideB_pensive.png`
  - `src/assets/gemini/gemini_blackcat_idle.png`
  - 以及 5 个独立可预览/下载的透明底循环 GIF（280×280，`disposal=2`，`loop=0`）：
    `gemini_sideA_float.gif`、`gemini_work_cast.gif`、`gemini_sideB_pensive.gif`、`gemini_blackcat_idle.gif`、`gemini_showcase_cycle.gif`
- 若运行环境无 Python 或 Pillow，也可使用与 `src/utils/spriteChromaKey.ts` 同源的 Node/Canvas 边界 Flood-Fill + Despill 脚本（或运行 `python scripts/build_gemini_gifs.py`）离线产出上述文件到 `src/assets/gemini/`。

### 4. 代码接入与验证
- 新增 `src/utils/geminiSprites.ts` 预加载 `src/assets/gemini/*.png` 与导出 `.gif` 列表。
- 更新 `src/engine/petArchetypes.ts`、`src/engine/motionGrammar.ts`、`src/engine/petLocomotion.ts`（新增 `'levity-starfloat'`）、`src/engine/multiAgentEngine.ts`。
- 更新 `src/engine/petRenderers.ts`：当 `geminiSprites` 就绪时用透明底精绘 Sprite 渲染角色本体（叠加数学公式浮空/倾角/呼吸变换 + 全部数学公式星芒与织码特效），未就绪时保留矢量兜底。
- 在 `TriStateHandoffSandbox.tsx` 中：桌面层传 `hostRole: 'desktop'` 显示透明黑猫 + 数学水洼波纹；窗内层传 `hostRole: 'in-app'` 显示透明 Q 版猫娘；AI 指针层使用纯数学棱镜四芒星折射喷涌（`'prism-star'`）。
- 在 `CodeRepairWorkspace.tsx` 的 Gemini 卡片区加入 `Side A / Side B` 实时情绪徽章、CC BY-NC-SA 4.0 署名，以及 4 个透明底 `.gif` 的实时预览与一键下载网格。
- 更新 `src/engine/engine.test.ts`，跑通全部单测、`tsc --noEmit`、`vite build`（确认 `dist/src/assets/gemini/` 完整打包）并截图检查透明边缘无绿边。
```
