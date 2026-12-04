# 02. 分状态生图 Prompt 与参考图映射指南

建议 AI Studio 按 **步骤 ① → ② → ③ → ④** 的顺序调用 `generate_image`：
- **先生成 图 1（`gemini_sideA_raw.png`）并自己先看一眼确认细节**；
- **再把生成好的 `gemini_sideA_raw.png` 作为主参考图传入 图 2 和 图 3**，可实现极高的画风、五官和服饰一致性。

---

## 状态 1：`gemini_sideA_raw.png`（基准参考 · Side A 微笑浮空）

- **建议随 Prompt 附带的参考图**：
  - `references/07_ref_gemini_fullbody_floating.png`（主全身比例、服装、长发与猫尾结构参考）
  - `references/06_ref_gemini_sideA_portrait.png`（Side A 歪头食指点颊微笑神态 & 异色瞳参考）
  - `references/03_ref_star_hairpin_ear.png`（左丸子头 3D 棱镜四芒星发饰细节参考）
- **生成 Prompt（直接复制使用）**：

```text
Create a 1:1 square full-body 2.5-head-tall cute anime chibi desktop-pet character sprite matching the attached reference character design, in an antigravity mid-air floating pose (legs curled gracefully in mid-air, facing front/slight 3/4), cheerful confident smile with one index finger gently touching her cheek (Side A expression).

Strict character details from references:
- Deep indigo-violet twin hair buns and long flowing wavy hair transitioning from deep indigo to electric blue, neon cyan, and magenta-pink at the tips.
- Fluffy indigo-violet cat ears with soft lavender-pink inner ears, plus a long fluffy curved indigo-to-cyan cat tail.
- Large 3D faceted prismatic 4-point star hairpin (cyan, indigo, magenta, gold facets) pinned on the viewer's LEFT hair bun + small star clip on the right bun.
- Heterochromatic anime eyes: viewer's LEFT eye bright magenta-pink, viewer's RIGHT eye bright amber-gold, starry catchlights.
- Midnight-navy and crisp white cropped off-shoulder sci-fi idol jacket with flared white sleeves, 4-point star brooch at the collar, layered white pleated mini skirt with navy star belt, midnight-navy over-knee socks, white star-strap ankle boots.

CRITICAL STUDIO CHROMA-KEY RULES (DO NOT VIOLATE):
- Completely flat, solid, uniform #00FF00 pure neon green chroma-key background across the entire canvas.
- ZERO drop shadow, ZERO cast shadow, ZERO floor shadow, ZERO background sparkles, ZERO floating stars, ZERO glowing aura or speed lines outside the character silhouette.
- ZERO green colors anywhere on the character's hair, eyes, skin, or outfit.
- Crisp dark-indigo cel-shaded anime lineart, full body centered with generous solid #00FF00 green margin around ears, hair tips, tail, and boots (nothing cropped).
```

---

## 状态 2：`gemini_work_raw.png`（窗内作业态 · 前倾施法织码）

- **建议随 Prompt 附带的参考图**：
  - `gemini_sideA_raw.png`（刚刚生成的图 1，锁定同一画风与角色外观）
  - `references/07_ref_gemini_fullbody_floating.png`（全身动势与长发飘逸感参考）
- **生成 Prompt（直接复制使用）**：

```text
Using the EXACT same chibi character design, face, hair, twin buns, 4-point prismatic star hairpin on viewer's left bun, heterochromatic eyes (viewer's left magenta-pink, viewer's right amber-gold), cat ears, cat tail, and outfit from the attached reference sprite, generate a new pose for her active coding/weaving state:
- Energetic antigravity mid-air forward-leaning casting pose, both hands raised gracefully forward with open fingers as if weaving stardust/code threads, bright focused happy smile, long aurora hair and fluffy cat tail billowing dynamically backward.
- Keep the exact same 2.5-head chibi proportions, crisp dark-indigo cel-shaded anime lineart, full body centered with generous solid #00FF00 green margin around every hair tip, ear, tail, and boot.
- Background MUST be completely flat, solid, uniform #00FF00 pure neon green chroma-key background.
- ZERO shadows, ZERO magic beams, ZERO floating sparkles, ZERO glowing rings or effects outside the character body (all VFX will be added via Canvas math formulas).
```

---

## 状态 3：`gemini_sideB_raw.png`（Side B 里态 · 受阻沉思 / 委屈纠结）

- **建议随 Prompt 附带的参考图**：
  - `gemini_sideA_raw.png`（刚刚生成的图 1，锁定同一画风与角色外观）
  - `references/05_ref_gemini_sideB_portrait.png`（Side B 微红脸颊、微皱眉、波浪扁嘴与眼角泪光/纠结神态参考）
- **生成 Prompt（直接复制使用）**：

```text
Using the EXACT same chibi character design, hair, twin buns, 4-point prismatic star hairpin on viewer's left bun, heterochromatic eyes (viewer's left magenta-pink, viewer's right amber-gold), cat ears, cat tail, and outfit from the attached Side A sprite, generate her Side B (Reverse) pensive/hesitant state matching the Side B portrait reference:
- Cat ears tilted slightly outward/downward, subtle furrowed eyebrows, cute blushing cheeks, tiny wavy troubled pout mouth, heterochromatic eyes glistening in deep focus/hesitation, hands gently tucked close to her chest while hovering weightlessly in mid-air.
- Keep the exact same 2.5-head chibi proportions, crisp dark-indigo cel-shaded anime lineart, full body centered with generous solid #00FF00 green margin.
- Background MUST be completely flat, solid, uniform #00FF00 pure neon green chroma-key background.
- ZERO shadows, ZERO question marks, ZERO floating icons, ZERO sparkles or effects outside the character body.
```

---

## 状态 4：`gemini_blackcat_raw.png`（桌面待命态 · 异色瞳赛博黑猫）

- **建议随 Prompt 附带的参考图**：
  - `references/01_ref_blackcat_sideA.png`（坐姿体型与耳部轮廓参考）
  - `references/02_ref_blackcat_puddle_sideB.png`（高辨识度左玫红、右琥珀金异色猫瞳参考）
- **生成 Prompt（直接复制使用）**：

```text
Create a 1:1 square cute anime cel-shaded full-body sprite of the sleek midnight-black cyber cat from the attached references, sitting gracefully in a desktop standby pose facing front/slight 3/4 with a long curved upright tail:
- Deep midnight-black fur with subtle indigo-violet rim lighting along its pointed cat ears, back, and tail so it reads crisply on dark UI themes; clean dark anime ink lineart.
- Glowing heterochromatic feline eyes: viewer's LEFT eye bright magenta-pink (#EC4899), viewer's RIGHT eye bright amber-gold (#FBBF24), sharp vertical cat slit pupils with white catchlights.
- Completely flat, solid, uniform #00FF00 pure neon green chroma-key background.
- ZERO drop shadow, ZERO water puddle or reflection, ZERO floating stars or glowing particles outside the cat's body, ZERO green hues on the cat, centered with generous #00FF00 margin.
```
