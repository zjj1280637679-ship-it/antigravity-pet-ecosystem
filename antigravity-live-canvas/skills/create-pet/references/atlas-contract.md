# Companion Sprite Atlas Contract

Compatible with both **v2 extended (`1536x2288`)** and **v1 standard (`1536x1872`)** transparent sprite sheets.

## Canvas Geometry

| Variant | Columns | Rows | Cell Size | Total Size | Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **v2 Extended (Recommended)** | 8 | 11 | `192 x 208` | `1536 x 2288` | 9 animation state rows + 16 clockwise pointer-look frames |
| **v1 Standard** | 8 | 9 | `192 x 208` | `1536 x 1872` | 9 animation state rows (falls back to `idle` for pointer gaze) |

## Row Specification (Rows 0–8)

| Row | State Name | Frames | Loop | Companion Meaning |
| :---: | :--- | :---: | :---: | :--- |
| 0 | `idle` | 6 | Yes | Calm breathing / blinking standby; frame 0 is reduced-motion fallback |
| 1 | `running-right` | 8 | Yes | Patrol / walk moving right |
| 2 | `running-left` | 8 | Yes | Patrol / walk moving left |
| 3 | `waving` | 4 | No | Greeting wave on appearance or single-click |
| 4 | `jumping` | 5 | No | Celebration jump on task completion or double-click |
| 5 | `failed` | 8 | Yes | Error / blocked feedback |
| 6 | `waiting` | 6 | Yes | Expectant pose while waiting for user input / approval |
| 7 | `running` | 6 | Yes | Active AI work pose in place (crafting / coding / thinking) |
| 8 | `review` | 6 | Yes | Inspecting / verifying completed output |

## 16-Direction Clockwise Pointer Look Grid (Rows 9–10)

Angle convention: `000°` is straight **UP**, rotating **clockwise** in `22.5°` steps (`090°` = right, `180°` = down, `270°` = left).

- **Row 9 (cols 0–7)**: `000°`, `022.5°`, `045°`, `067.5°`, `090°`, `112.5°`, `135°`, `157.5°`
- **Row 10 (cols 0–7)**: `180°`, `202.5°`, `225°`, `247.5°`, `270°`, `292.5°`, `315°`, `337.5°`

## Quality Gates

1. Transparent background (`RGBA`), with RGB channels zeroed wherever `alpha == 0`.
2. Zero border clipping: non-transparent pixels should stay inside a `>= 2px` safety margin from each `192x208` cell edge.
3. Stable foot baseline: grounded rows (`idle`, `running-*`, `waiting`, `running`, `review`, and Rows 9–10) align within `±6px` vertically.
4. Consistent scale: character bounding-box height across rows stays within a `0.75x–1.30x` band of the median `idle` height.
5. Lossless PNG or lossless WebP (`exact=True`, `quality=100`).
