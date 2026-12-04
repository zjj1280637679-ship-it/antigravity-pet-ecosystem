// AUTO-GENERATED from extensions/pet-stage-fx/specs/*.json by tools/sync-specs.mjs.
// Do NOT edit manually; edit specs/*.json and run node extensions/pet-stage-fx/tools/sync-specs.mjs.
(() => {
  const SPECS = Object.freeze({
  "displayPolicy": {
    "$schemaVersion": "1.0.0",
    "id": "pet-stage-fx.display-policy",
    "description": "Single source of truth for cross-surface visibility modes, preference normalization, and explainable policy rules shared by Canvas and Desktop surfaces.",
    "defaultPetId": "sprite-hero",
    "modes": [
      {
        "id": "both",
        "label": "同显",
        "title": "画布与桌宠同时出现",
        "patch": {
          "canvasVisible": true,
          "desktopVisible": true,
          "hideDesktopWhenCanvasOpen": false
        },
        "summary": "画布端与桌面端独立同步显示同一角色"
      },
      {
        "id": "canvas",
        "label": "仅画布",
        "title": "只在画布显示，隐藏桌宠",
        "patch": {
          "canvasVisible": true,
          "desktopVisible": false,
          "hideDesktopWhenCanvasOpen": false
        },
        "summary": "仅画布内渲染角色，桌面宠保持休眠零占用"
      },
      {
        "id": "desktop",
        "label": "仅桌宠",
        "title": "只显示桌面宠，画布纯净",
        "patch": {
          "canvasVisible": false,
          "desktopVisible": true,
          "hideDesktopWhenCanvasOpen": false
        },
        "summary": "仅独立桌面宠窗口显示角色，画布保持纯净代码视图"
      },
      {
        "id": "auto",
        "label": "避让",
        "title": "开画布时自动隐桌宠，关画布后恢复",
        "patch": {
          "canvasVisible": true,
          "desktopVisible": true,
          "hideDesktopWhenCanvasOpen": true
        },
        "summary": "画布可见时由画布接管角色且桌宠退让；画布关闭后桌宠自动现身"
      },
      {
        "id": "none",
        "label": "全关",
        "title": "画布与桌宠都不出现（引擎待命）",
        "patch": {
          "canvasVisible": false,
          "desktopVisible": false,
          "hideDesktopWhenCanvasOpen": false
        },
        "summary": "双显示端均停帧隐藏，后台引擎仍保持连接与状态同步"
      }
    ],
    "reasonCatalog": {
      "PET_OFF": "角色已设为关闭（selectedId = off）",
      "DOC_HIDDEN": "画布所在标签页/侧栏已不可见，暂停渲染以保持 0% CPU",
      "CANVAS_DISABLED_BY_MODE": "当前显示模式关闭了画布角色渲染",
      "CANVAS_ENABLED": "画布角色已启用，保持持久待机或跟随响应",
      "MANUAL_HIDE": "用户通过托盘或右键菜单手动隐藏了桌宠",
      "DESKTOP_DISABLED_BY_MODE": "当前显示模式关闭了桌宠渲染",
      "AUTO_YIELD_TO_CANVAS": "避让模式生效：画布处于打开状态，桌宠自动隐身让位",
      "DESKTOP_ENABLED": "桌宠已启用，独立运行并订阅后台引擎事件"
    },
    "legacyKeyAliases": {
      "canvasVisible": "canvasPetEnabled",
      "desktopVisible": "desktopPetEnabled",
      "hideDesktopWhenCanvasOpen": "autoHideDesktopOnCanvas"
    },
    "petDockPolicy": {
      "defaultMode": "bottom_dock",
      "sideMarginMinWidthPx": 520,
      "dockHeightPx": 58,
      "modes": [
        {
          "id": "bottom_dock",
          "label": "底部停靠",
          "title": "默认零遮挡：宠物停靠在底部专属带中，0 像素覆盖代码行"
        },
        {
          "id": "side_margin",
          "label": "侧栏伴随",
          "title": "宽屏（≥520px）时在代码右侧空白处轻伴随，窄屏自动回退底部停靠"
        }
      ]
    },
    "sharedSettings": {
      "thoughtBubble": {
        "id": "thought-bubble",
        "group": "thought",
        "label": "角色漫画气泡",
        "description": "角色头顶浮现思考漫画气泡"
      },
      "displayMode": {
        "id": "display-mode",
        "group": "display",
        "label": "画布与桌宠显示模式"
      },
      "petDockMode": {
        "id": "pet-dock-mode",
        "group": "display",
        "label": "画布宠物停靠位置",
        "description": "默认底部专属带零遮挡，宽屏 ≥520px 可切换侧栏伴随"
      },
      "patrolEnabled": {
        "id": "desktop-patrol",
        "group": "display",
        "label": "桌宠底部巡游",
        "description": "待机时在桌面底边轻缓踱步"
      }
    }
  },
  "companionFsm": {
    "$schemaVersion": "1.0.0",
    "id": "pet-stage-fx.companion-fsm",
    "description": "Declarative, explainable Finite State Machine governing both Canvas and Desktop companion surfaces with strict invariants and bounded timers.",
    "states": {
      "hidden": {
        "label": "休眠隐藏",
        "shouldRender": false,
        "rafActive": false,
        "codexState": "idle",
        "procMode": "idle",
        "casting": false,
        "allowPointerGaze": false,
        "transient": false
      },
      "idle": {
        "label": "持久待机",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "idle",
        "procMode": "idle",
        "casting": false,
        "allowPointerGaze": true,
        "transient": false
      },
      "waving": {
        "label": "现身招手",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "waving",
        "procMode": "done",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "patrol_right": {
        "label": "右向巡游",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "running-right",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "patrol_left": {
        "label": "左向巡游",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "running-left",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "showcase": {
        "label": "本地试演",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "running",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "thinking": {
        "label": "思考巡检",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "running",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "scanning": {
        "label": "光学扫读",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "review",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "editing": {
        "label": "施法改写",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "running",
        "procMode": "gen",
        "casting": true,
        "allowPointerGaze": false,
        "transient": false
      },
      "waiting": {
        "label": "等待确认",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "waiting",
        "procMode": "seek",
        "casting": false,
        "allowPointerGaze": true,
        "transient": false
      },
      "failed": {
        "label": "异常告警",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "failed",
        "procMode": "del",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      },
      "celebrating": {
        "label": "完工致意",
        "shouldRender": true,
        "rafActive": true,
        "codexState": "jumping",
        "procMode": "done",
        "casting": false,
        "allowPointerGaze": false,
        "transient": true
      }
    },
    "timers": {
      "scanSettleMs": 1800,
      "doneCelebrateMs": 1400,
      "showcaseSettleMs": 1150,
      "showcaseWatchdogMs": 8000,
      "editWatchdogMs": 4500,
      "thinkingIdleMs": 10000,
      "thinkingInFlightMs": 18000,
      "desktopWaveMs": 1200,
      "desktopCelebrateMs": 1200,
      "desktopReviewMs": 4500,
      "desktopFailedMs": 4800
    },
    "transitions": [
      {
        "id": "T_FORCE_HIDE_NOT_VISIBLE",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "*"
        ],
        "event": "*",
        "guard": "surfaceMustHide",
        "to": "hidden",
        "timer": "clear",
        "reasonCode": "POLICY_HIDE",
        "explain": "可见性策略裁定当前显示端应隐藏，立即停帧归零"
      },
      {
        "id": "T_CANVAS_WAKE_ON_HYDRATE",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden"
        ],
        "event": "HYDRATE",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "HYDRATE_IDLE_WAKE",
        "explain": "配置水合完成且策略允许画布显示，立即进入持久待机栖息"
      },
      {
        "id": "T_DESKTOP_WAKE_ON_HYDRATE",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "hidden"
        ],
        "event": "HYDRATE",
        "guard": "surfaceMustShow",
        "to": "waving",
        "timer": "desktopWaveMs",
        "reasonCode": "DESKTOP_WAKE_WAVE",
        "explain": "桌宠水合后现身招手致意，随后自动进入待机"
      },
      {
        "id": "T_CANVAS_WAKE_FROM_HIDDEN",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden"
        ],
        "event": [
          "PREFS_UPDATE",
          "PRESENCE_UPDATE",
          "PAGE_VISIBILITY",
          "MANUAL_HIDE_SET",
          "RECONCILE"
        ],
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "POLICY_WAKE_IDLE",
        "explain": "策略/可见性恢复允许画布显示，立即唤醒至持久待机态"
      },
      {
        "id": "T_DESKTOP_WAKE_FROM_HIDDEN",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "hidden"
        ],
        "event": [
          "PREFS_UPDATE",
          "PRESENCE_UPDATE",
          "PAGE_VISIBILITY",
          "MANUAL_HIDE_SET",
          "RECONCILE"
        ],
        "guard": "surfaceMustShow",
        "to": "waving",
        "timer": "desktopWaveMs",
        "reasonCode": "DESKTOP_REAPPEAR_WAVE",
        "explain": "避让解除或模式开启桌宠，招手现身后转入待机"
      },
      {
        "id": "T_SHOWCASE_START",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden",
          "idle",
          "thinking",
          "scanning",
          "celebrating",
          "waiting",
          "failed",
          "showcase"
        ],
        "event": "SHOWCASE_START",
        "guard": "surfaceMustShow",
        "to": "showcase",
        "timer": "showcaseWatchdogMs",
        "reasonCode": "USER_SHOWCASE",
        "explain": "用户触发角色试演或切换预览（带超时回落看门狗）"
      },
      {
        "id": "T_SHOWCASE_DONE",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "showcase"
        ],
        "event": "SHOWCASE_DONE",
        "guard": "surfaceMustShow",
        "to": "celebrating",
        "timer": "showcaseSettleMs",
        "reasonCode": "SHOWCASE_BOW",
        "explain": "试演结束致意，倒计时后平稳落回待机栖息（不淡出）"
      },
      {
        "id": "T_EDIT_CHAR_OR_INSERT",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden",
          "idle",
          "showcase",
          "thinking",
          "scanning",
          "editing",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": [
          "EDIT_CHAR",
          "LINE_INSERT"
        ],
        "guard": "surfaceMustShow",
        "to": "editing",
        "timer": "editWatchdogMs",
        "reasonCode": "LIVE_EDIT_CAST",
        "explain": "Agent 正在逐字改写或插入代码行，进入实时施法状态（带断流看门狗）"
      },
      {
        "id": "T_EDIT_SCAN",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden",
          "idle",
          "showcase",
          "thinking",
          "scanning",
          "editing",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": "EDIT_SCAN",
        "guard": "surfaceMustShow",
        "to": "scanning",
        "timer": "scanSettleMs",
        "reasonCode": "OPTICAL_SCAN",
        "explain": "Agent 正在阅读/检查行内容，开启光学扫读并设置静默回落定时"
      },
      {
        "id": "T_SCENE_START",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "hidden",
          "idle",
          "showcase",
          "thinking",
          "scanning",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": "SCENE_START",
        "guard": "surfaceMustShow",
        "to": "thinking",
        "timer": "thinkingIdleMs",
        "reasonCode": "SCENE_ENTRY",
        "explain": "新场景进入视口，角色就位准备伴随"
      },
      {
        "id": "T_SCENE_DONE",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "editing",
          "thinking",
          "scanning",
          "showcase",
          "waiting"
        ],
        "event": "SCENE_DONE",
        "guard": "surfaceMustShow",
        "to": "celebrating",
        "timer": "doneCelebrateMs",
        "reasonCode": "SCENE_COMPLETE_BOW",
        "explain": "当前编辑场景完成，致意后自动回归持久待机"
      },
      {
        "id": "T_SCENE_FINALE",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "*"
        ],
        "event": "SCENE_FINALE",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "FINALE_IDLE_PERCH",
        "explain": "画面切换至静态终态，角色退至零遮挡待机栖息位（永不消失）"
      },
      {
        "id": "T_CONVERSATION_RESET",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "*"
        ],
        "event": "CONVERSATION_RESET",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "CONV_RESET_IDLE",
        "explain": "切换对话后重置特效并保持角色在待机栖息位待命"
      },
      {
        "id": "T_AGENT_ERROR",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "hidden",
          "idle",
          "waving",
          "patrol_right",
          "patrol_left",
          "thinking",
          "scanning",
          "editing",
          "waiting",
          "celebrating",
          "failed"
        ],
        "event": "AGENT_ACTIVITY",
        "guard": "isErrorPhaseAndShow",
        "to": "failed",
        "timer": "desktopFailedMs",
        "reasonCode": "AGENT_ERROR_ALERT",
        "explain": "检测到 Agent 执行错误，切换异常告警姿态"
      },
      {
        "id": "T_AGENT_WAITING",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "hidden",
          "idle",
          "waving",
          "patrol_right",
          "patrol_left",
          "thinking",
          "scanning",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": "AGENT_ACTIVITY",
        "guard": "isWaitingPhaseAndShow",
        "to": "waiting",
        "timer": "clear",
        "reasonCode": "AGENT_AWAIT_USER",
        "explain": "Agent 正在等待用户确认或提问回复"
      },
      {
        "id": "T_AGENT_REVIEW",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "hidden",
          "idle",
          "waving",
          "patrol_right",
          "patrol_left",
          "thinking",
          "scanning",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": "AGENT_ACTIVITY",
        "guard": "isReviewPhaseAndShow",
        "to": "scanning",
        "timer": "thinkingActiveOrInFlight",
        "reasonCode": "AGENT_REVIEW_SCAN",
        "explain": "Agent 正在检索或阅读文件，进入核对扫读态"
      },
      {
        "id": "T_AGENT_ACTIVE_THINK",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "hidden",
          "idle",
          "waving",
          "patrol_right",
          "patrol_left",
          "thinking",
          "scanning",
          "celebrating",
          "waiting",
          "failed"
        ],
        "event": "AGENT_ACTIVITY",
        "guard": "isActiveNonEditAndShow",
        "to": "thinking",
        "timer": "thinkingActiveOrInFlight",
        "reasonCode": "AGENT_ACTIVE_WORK",
        "explain": "Agent 正在思考或执行工具，角色保持活跃巡检态"
      },
      {
        "id": "T_DESKTOP_AGENT_FINISHED_OK",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "thinking",
          "scanning",
          "editing",
          "waiting"
        ],
        "event": "AGENT_IDLE",
        "guard": "surfaceMustShow",
        "to": "celebrating",
        "timer": "desktopCelebrateMs",
        "reasonCode": "DESKTOP_TURN_DONE_JUMP",
        "explain": "Agent 回合顺利结束，桌宠跳跃庆祝后回归待机"
      },
      {
        "id": "T_CANVAS_AGENT_IDLE_SETTLE",
        "surfaces": [
          "canvas"
        ],
        "from": [
          "thinking",
          "scanning",
          "waiting",
          "failed"
        ],
        "event": "AGENT_IDLE",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "AGENT_STOPPED_IDLE",
        "explain": "Agent 已停止活动，画布角色平稳落回待机栖息位"
      },
      {
        "id": "T_DESKTOP_PATROL_RIGHT",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "idle"
        ],
        "event": "PATROL_START",
        "guard": "canPatrolRight",
        "to": "patrol_right",
        "timer": "clear",
        "reasonCode": "PATROL_RIGHT",
        "explain": "待机巡游开启，桌宠向右轻缓踱步"
      },
      {
        "id": "T_DESKTOP_PATROL_LEFT",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "idle"
        ],
        "event": "PATROL_START",
        "guard": "canPatrolLeft",
        "to": "patrol_left",
        "timer": "clear",
        "reasonCode": "PATROL_LEFT",
        "explain": "待机巡游开启，桌宠向左轻缓踱步"
      },
      {
        "id": "T_DESKTOP_PATROL_ARRIVE",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "patrol_right",
          "patrol_left"
        ],
        "event": "PATROL_ARRIVE",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "PATROL_SETTLE",
        "explain": "到达巡游目标点，停步回到待机态"
      },
      {
        "id": "T_ONE_SHOT_WAVE",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "idle",
          "patrol_right",
          "patrol_left",
          "celebrating",
          "waving"
        ],
        "event": "ONE_SHOT_WAVE",
        "guard": "surfaceMustShow",
        "to": "waving",
        "timer": "desktopWaveMs",
        "reasonCode": "USER_WAVE_INTERACTION",
        "explain": "切换角色或互动触发招手致意"
      },
      {
        "id": "T_ONE_SHOT_JUMP",
        "surfaces": [
          "desktop"
        ],
        "from": [
          "idle",
          "patrol_right",
          "patrol_left",
          "waving"
        ],
        "event": "ONE_SHOT_JUMP",
        "guard": "surfaceMustShow",
        "to": "celebrating",
        "timer": "desktopCelebrateMs",
        "reasonCode": "USER_JUMP_INTERACTION",
        "explain": "双击互动触发开心跳跃"
      },
      {
        "id": "T_TIMER_SETTLE_TO_IDLE",
        "surfaces": [
          "canvas",
          "desktop"
        ],
        "from": [
          "waving",
          "celebrating",
          "scanning",
          "thinking",
          "failed",
          "showcase",
          "editing"
        ],
        "event": "TIMER_EXPIRE",
        "guard": "surfaceMustShow",
        "to": "idle",
        "timer": "clear",
        "reasonCode": "TIMER_SETTLE_IDLE",
        "explain": "短暂动作、冷却或看门狗计时到期，自动平滑回归持久待机态（严禁隐身）"
      }
    ],
    "invariants": [
      {
        "id": "INV-01",
        "name": "PersistentIdlePresence",
        "description": "Whenever surface visibility policy allows rendering (and hydrated & not hidden), FSM MUST NOT stay in hidden state."
      },
      {
        "id": "INV-02",
        "name": "ZeroCpuSilence",
        "description": "Whenever surface visibility policy forbids rendering (or docHidden / manualHidden), FSM MUST be hidden with rafActive=false and no pending timer."
      },
      {
        "id": "INV-03",
        "name": "AutoModeMutualExclusion",
        "description": "In auto (避让) mode with active pet & open canvas, Canvas renders while Desktop hides; when Canvas closes, Desktop renders (if not manually hidden)."
      },
      {
        "id": "INV-04",
        "name": "DualShowConsistency",
        "description": "In both (同显) mode with active pet, open visible Canvas, and no manual hide, BOTH Canvas and Desktop render simultaneously."
      },
      {
        "id": "INV-05",
        "name": "SingleSurfaceAndOffIsolation",
        "description": "Mode canvas forbids Desktop; mode desktop forbids Canvas; mode none or selectedId=off forbids both."
      },
      {
        "id": "INV-06",
        "name": "BoundedTransientLiveness",
        "description": "Every timed transient state (waving, celebrating, scanning, failed, thinking) settles back to idle via TIMER_EXPIRE rather than hidden when enabled."
      },
      {
        "id": "INV-07",
        "name": "FullTransitionExplainability",
        "description": "Every state snapshot and trace entry carries non-empty ruleId, reasonCode, and human-readable explanation."
      },
      {
        "id": "INV-08",
        "name": "PerchBoundsAndZeroOcclusion",
        "description": "Every pet/variant idle perch remains strictly inside viewport bounds and perches above code horizon whenever open sky exceeds clearance."
      }
    ]
  },
  "perchGeometry": {
    "$schemaVersion": "1.0.0",
    "id": "pet-stage-fx.perch-geometry",
    "description": "Data-driven idle perch geometry, ambient drift, pointer-gaze policy, and zero-occlusion open-sky horizon rules for all 5 Art Classes, 22 variants, and legacy aliases.",
    "defaults": {
      "padRight": 54,
      "padBottom": 52,
      "maxRightRatio": 0.28,
      "minX": 48,
      "minRightEdgeGap": 40,
      "minY": 96,
      "minBottomEdgeGap": 38,
      "skyMinClearance": 156,
      "skyExtraMargin": 102,
      "skyHorizonGap": 18,
      "skyTopFloor": 108,
      "pointerFreshSec": 3.2,
      "grounded": false,
      "drift": {
        "ampX": 5,
        "freqX": 0.85,
        "ampY": 3.5,
        "freqY": 1.25
      },
      "restLookOffset": {
        "dx": -90,
        "dy": -16
      }
    },
    "profiles": [
      {
        "id": "sprite-hero:warrior",
        "match": {
          "petId": "sprite-hero",
          "variantId": "warrior"
        },
        "padRight": 62,
        "padBottom": 56,
        "maxRightRatio": 0.24,
        "grounded": true
      },
      {
        "id": "glyph-blueprint:whale",
        "match": {
          "petId": "glyph-blueprint",
          "variantId": "whale"
        },
        "padRight": 86,
        "padBottom": 56,
        "maxRightRatio": 0.24,
        "grounded": false,
        "drift": {
          "ampX": 12,
          "maxAmpXRatio": 0.03,
          "freqX": 0.65,
          "ampY": 5,
          "freqY": 0.95
        }
      },
      {
        "id": "whale",
        "match": {
          "petId": "whale"
        },
        "padRight": 86,
        "padBottom": 56,
        "maxRightRatio": 0.24,
        "grounded": false,
        "drift": {
          "ampX": 12,
          "maxAmpXRatio": 0.03,
          "freqX": 0.65,
          "ampY": 5,
          "freqY": 0.95
        }
      },
      {
        "id": "arthropod:limbo",
        "match": {
          "petId": "arthropod",
          "variantId": "limbo"
        },
        "padRight": 76,
        "padBottom": 66,
        "maxRightRatio": 0.22,
        "grounded": true
      },
      {
        "id": "arthropod:centipede",
        "match": {
          "petId": "arthropod",
          "variantId": "centipede"
        },
        "padRight": 78,
        "padBottom": 64,
        "maxRightRatio": 0.22,
        "grounded": true,
        "restLookOffset": {
          "dx": 56,
          "dy": 18
        },
        "note": "Face slightly down-right so the 10-segment trailing spine curls cleanly inside the lower-center viewport."
      },
      {
        "id": "arthropod:default",
        "match": {
          "petId": "arthropod"
        },
        "padRight": 68,
        "padBottom": 62,
        "maxRightRatio": 0.2,
        "grounded": true
      },
      {
        "id": "spider:limbo",
        "match": {
          "petId": "spider",
          "variantId": "limbo"
        },
        "padRight": 76,
        "padBottom": 66,
        "maxRightRatio": 0.22,
        "grounded": true
      },
      {
        "id": "spider:centipede",
        "match": {
          "petId": "spider",
          "variantId": "centipede"
        },
        "padRight": 78,
        "padBottom": 64,
        "maxRightRatio": 0.22,
        "grounded": true,
        "restLookOffset": {
          "dx": 56,
          "dy": 18
        },
        "note": "Legacy alias profile matching spider:centipede."
      },
      {
        "id": "spider:default",
        "match": {
          "petId": "spider"
        },
        "padRight": 68,
        "padBottom": 62,
        "maxRightRatio": 0.2,
        "grounded": true
      },
      {
        "id": "fantasy-actor:cat",
        "match": {
          "petId": "fantasy-actor",
          "variantId": "cat"
        },
        "padRight": 54,
        "padBottom": 52,
        "grounded": true
      },
      {
        "id": "cat",
        "match": {
          "petId": "cat"
        },
        "padRight": 54,
        "padBottom": 52,
        "grounded": true
      },
      {
        "id": "custom:atlas",
        "match": {
          "isCustomAtlas": true
        },
        "padRight": 54,
        "padBottom": 52,
        "grounded": true,
        "restLookOffset": {
          "dx": 0,
          "dy": 0
        },
        "note": "When pointer rests, lookDist stays below 38px so Codex 1536x2288 sprites play their row-0 idle animation loop."
      }
    ]
  },
  "desktopFx": {
    "$schemaVersion": "1.0.0",
    "id": "pet-stage-fx.desktop-fx",
    "description": "Standalone data-driven SSOT for the Desktop Pet FX engine. Completely decoupled from Canvas Code-Pet renderers (pets/*.js) so Desktop Pet renders strictly stage-bounded companion FX with zero cross-window laser beams.",
    "invariants": [
      "DPET-INV-01-STAGE_BOUNDED_FX",
      "DPET-INV-02-ZERO_CANVAS_RENDERER_REUSE",
      "DPET-INV-03-NEGATIVE_LIBERTY_OPEN_STYLES"
    ],
    "stageGeometry": {
      "safeMarginPx": 20,
      "maxFxRadiusPx": 64,
      "spriteHeightPx": 116,
      "atlasHeightPx": 134,
      "baseYRatio": 0.67,
      "previewBaseYRatio": 0.56,
      "patrolEdgePadPx": 86,
      "hitHalfWidthPx": 56,
      "hitTopPx": 64,
      "hitBottomPx": 54,
      "bubbleClearancePx": 18
    },
    "handover": {
      "enterFadeMs": 220,
      "exitFadeMs": 140
    },
    "defaultAmbientStyle": "aura_orbit",
    "ambientStyles": [
      {
        "id": "aura_orbit",
        "label": "星环伴行",
        "description": "角色周身柔和星环与微粒，严格限定在桌宠舞台边界内",
        "showGroundGlow": true,
        "showHaloRing": true,
        "showOrbitStars": true,
        "orbitCount": 3,
        "haloRadiusRatio": 0.72,
        "orbitRadiusRatio": 0.88
      },
      {
        "id": "prism_halo",
        "label": "柔光光环",
        "description": "仅保留角色背后极淡双色呼吸光晕，零轨道粒子",
        "showGroundGlow": true,
        "showHaloRing": true,
        "showOrbitStars": false,
        "orbitCount": 0,
        "haloRadiusRatio": 0.66,
        "orbitRadiusRatio": 0
      },
      {
        "id": "minimal",
        "label": "纯净极简",
        "description": "只渲染角色与极浅脚底投影，关闭一切环境光效",
        "showGroundGlow": true,
        "showHaloRing": false,
        "showOrbitStars": false,
        "orbitCount": 0,
        "haloRadiusRatio": 0,
        "orbitRadiusRatio": 0
      }
    ],
    "stateChoreography": {
      "idle": {
        "poseKey": "idle",
        "bobAmpPx": 3,
        "bobSpeed": 2.2,
        "orbitSpeed": 0.75,
        "haloAlpha": 0.24,
        "toneRole": "primary"
      },
      "running": {
        "poseKey": "work",
        "bobAmpPx": 4.2,
        "bobSpeed": 4.6,
        "orbitSpeed": 2.25,
        "haloAlpha": 0.56,
        "toneRole": "accent"
      },
      "running-right": {
        "poseKey": "idle",
        "bobAmpPx": 3.4,
        "bobSpeed": 5.4,
        "orbitSpeed": 1.35,
        "haloAlpha": 0.34,
        "toneRole": "primary"
      },
      "running-left": {
        "poseKey": "idle",
        "bobAmpPx": 3.4,
        "bobSpeed": 5.4,
        "orbitSpeed": 1.35,
        "haloAlpha": 0.34,
        "toneRole": "primary"
      },
      "review": {
        "poseKey": "pensive",
        "bobAmpPx": 2.2,
        "bobSpeed": 2.6,
        "orbitSpeed": 1.25,
        "haloAlpha": 0.42,
        "toneRole": "review"
      },
      "waiting": {
        "poseKey": "pensive",
        "bobAmpPx": 2.6,
        "bobSpeed": 2.8,
        "orbitSpeed": 0.9,
        "haloAlpha": 0.4,
        "toneRole": "waiting"
      },
      "waving": {
        "poseKey": "work",
        "bobAmpPx": 3.8,
        "bobSpeed": 6,
        "orbitSpeed": 1.8,
        "haloAlpha": 0.48,
        "toneRole": "primary"
      },
      "jumping": {
        "poseKey": "work",
        "bobAmpPx": 2,
        "bobSpeed": 6.4,
        "orbitSpeed": 2.6,
        "haloAlpha": 0.62,
        "toneRole": "success"
      },
      "failed": {
        "poseKey": "pensive",
        "bobAmpPx": 1.4,
        "bobSpeed": 7,
        "orbitSpeed": 0.5,
        "haloAlpha": 0.52,
        "toneRole": "error"
      }
    },
    "toneColors": {
      "primary": "#38bdf8",
      "accent": "#f472b6",
      "review": "#2dd4bf",
      "waiting": "#fbbf24",
      "success": "#34d399",
      "error": "#fb7185"
    },
    "categories": [
      {
        "id": "starlight",
        "label": "星光双子 · STARLIGHT"
      },
      {
        "id": "arthropod",
        "label": "节肢虫群 · ARTHROPOD"
      },
      {
        "id": "creature",
        "label": "幻想剧场 · CREATURES"
      },
      {
        "id": "custom",
        "label": "自制精灵 · CUSTOM"
      }
    ],
    "catalog": [
      {
        "id": "gemini-neon",
        "category": "starlight",
        "name": "双子星 · 霓虹猫耳",
        "shortName": "Neon",
        "accent": "#38bdf8",
        "secondary": "#f472b6",
        "rendererKind": "sprite_pack",
        "preserveOrientation": true,
        "sprites": {
          "idle": "assets/gemini-neon/neon_sideA_idle.png",
          "pensive": "assets/gemini-neon/neon_sideB_pensive.png",
          "work": "assets/gemini-neon/neon_work_cast.png",
          "alt": "assets/gemini-neon/neon_blackcat_idle.png"
        }
      },
      {
        "id": "gemini",
        "category": "starlight",
        "name": "星光双子 · 经典版",
        "shortName": "Gemini",
        "accent": "#60a5fa",
        "secondary": "#a78bfa",
        "rendererKind": "desktop_totem",
        "totemShape": "prism_star"
      },
      {
        "id": "spider",
        "category": "arthropod",
        "name": "节肢虫群",
        "shortName": "虫群",
        "accent": "#22d3ee",
        "secondary": "#818cf8",
        "rendererKind": "desktop_totem",
        "totemShape": "arthropod_core",
        "variants": [
          {
            "id": "prism",
            "name": "棱镜蛛",
            "shortName": "棱镜蛛",
            "accent": "#38bdf8"
          },
          {
            "id": "mecha",
            "name": "碳纤机甲蛛",
            "shortName": "机甲蛛",
            "accent": "#f59e0b"
          },
          {
            "id": "wire",
            "name": "全息线框蛛",
            "shortName": "线框蛛",
            "accent": "#a78bfa"
          },
          {
            "id": "centipede",
            "name": "机械蜈蚣",
            "shortName": "蜈蚣",
            "accent": "#34d399"
          },
          {
            "id": "mantis",
            "name": "晶刃螳螂",
            "shortName": "螳螂",
            "accent": "#f472b6"
          }
        ]
      },
      {
        "id": "whale",
        "category": "creature",
        "name": "星海鲸",
        "shortName": "星鲸",
        "accent": "#38bdf8",
        "secondary": "#818cf8",
        "rendererKind": "desktop_totem",
        "totemShape": "orb_crest"
      },
      {
        "id": "angel",
        "category": "creature",
        "name": "星翼精灵",
        "shortName": "星翼",
        "accent": "#fde68a",
        "secondary": "#38bdf8",
        "rendererKind": "desktop_totem",
        "totemShape": "prism_star"
      },
      {
        "id": "cat",
        "category": "creature",
        "name": "代码小猫",
        "shortName": "小猫",
        "accent": "#f472b6",
        "secondary": "#38bdf8",
        "rendererKind": "desktop_totem",
        "totemShape": "cat_emblem"
      },
      {
        "id": "skeleton",
        "category": "creature",
        "name": "赛博骷髅",
        "shortName": "骷髅",
        "accent": "#cbd5e1",
        "secondary": "#38bdf8",
        "rendererKind": "desktop_totem",
        "totemShape": "orb_crest"
      },
      {
        "id": "odm",
        "category": "creature",
        "name": "立体机动",
        "shortName": "机动",
        "accent": "#34d399",
        "secondary": "#38bdf8",
        "rendererKind": "desktop_totem",
        "totemShape": "prism_star"
      }
    ],
    "codexAtlasDefaults": {
      "cols": 8,
      "rows": 11,
      "cellWidth": 192,
      "cellHeight": 208,
      "rowSpecs": {
        "idle": {
          "row": 0,
          "frames": 6,
          "fps": 6,
          "loop": true
        },
        "running-right": {
          "row": 1,
          "frames": 8,
          "fps": 12,
          "loop": true
        },
        "running-left": {
          "row": 2,
          "frames": 8,
          "fps": 12,
          "loop": true
        },
        "waving": {
          "row": 3,
          "frames": 4,
          "fps": 8,
          "loop": false
        },
        "jumping": {
          "row": 4,
          "frames": 5,
          "fps": 10,
          "loop": false
        },
        "failed": {
          "row": 5,
          "frames": 8,
          "fps": 10,
          "loop": true
        },
        "waiting": {
          "row": 6,
          "frames": 6,
          "fps": 6,
          "loop": true
        },
        "running": {
          "row": 7,
          "frames": 6,
          "fps": 9,
          "loop": true
        },
        "review": {
          "row": 8,
          "frames": 6,
          "fps": 7,
          "loop": true
        }
      }
    }
  },
  "architectureKg": {
    "$schemaVersion": "1.0.0",
    "id": "live-canvas.architecture-kg",
    "description": "Executable Architecture Knowledge Graph modeling modules, API contracts, data-driven specs, decoupling boundaries, and forbidden dependency edges.",
    "nodes": [
      {
        "id": "engine_runtime",
        "kind": "HostEngine",
        "path": "server/host-runtime.mjs",
        "role": "Generic authenticated loopback bridge, presence tracker, atomic ext-prefs store, SSE broadcaster, custom bundle loader"
      },
      {
        "id": "sidecar_server",
        "kind": "HostEngine",
        "path": "sidecars/canvas/main.mjs",
        "role": "Always-on background plugin engine serving /api/scenes, /api/ext-prefs, /api/presence, /api/events, and extension assets"
      },
      {
        "id": "canvas_host_ui",
        "kind": "HostUI",
        "path": "sidecars/canvas/app.js",
        "role": "Pure reverse-waterfall code aperture, unified Settings popover host, deterministic presence reporter, generic extension mount API"
      },
      {
        "id": "spec_policy",
        "kind": "DataSpec",
        "path": "extensions/pet-stage-fx/specs/display-policy.json",
        "role": "Declarative 5-mode visibility rules and explainable reason catalog"
      },
      {
        "id": "spec_fsm",
        "kind": "DataSpec",
        "path": "extensions/pet-stage-fx/specs/companion-fsm.json",
        "role": "Declarative Canvas + Desktop lifecycle states, guarded transitions, timers, and formal invariants"
      },
      {
        "id": "spec_perch",
        "kind": "DataSpec",
        "path": "extensions/pet-stage-fx/specs/perch-geometry.json",
        "role": "Declarative per-pet idle perch margins, drift envelopes, gaze rules, and open-sky horizon thresholds"
      },
      {
        "id": "spec_desktop_fx",
        "kind": "DataSpec",
        "path": "extensions/pet-stage-fx/specs/desktop-fx.json",
        "role": "Declarative standalone SSOT for the Desktop Pet FX engine (stage-bounded ambient styles, handover fade, Codex state choreography, and catalog)"
      },
      {
        "id": "core_policy",
        "kind": "Microkernel",
        "path": "extensions/pet-stage-fx/core/display-policy.js",
        "role": "Pure explainable visibility evaluator driven by spec_policy"
      },
      {
        "id": "core_fsm",
        "kind": "Microkernel",
        "path": "extensions/pet-stage-fx/core/companion-fsm.js",
        "role": "Pure table-driven companion FSM with virtual clock, trace ring-buffer, and runtime invariant assertions"
      },
      {
        "id": "core_perch",
        "kind": "Microkernel",
        "path": "extensions/pet-stage-fx/core/perch-solver.js",
        "role": "Pure explainable idle perch & sky-horizon geometry solver driven by spec_perch"
      },
      {
        "id": "core_probe",
        "kind": "Probe",
        "path": "extensions/pet-stage-fx/core/kernel-probe.js",
        "role": "Passive runtime diagnostic probe, counterfactual event simulator, and optional ?probe=1 inspector HUD"
      },
      {
        "id": "core_engine_client",
        "kind": "Transport",
        "path": "extensions/pet-stage-fx/core/engine-client.js",
        "role": "Resilient HTTP+SSE API client with hot bridge-port rotation reconnect"
      },
      {
        "id": "pet_registry",
        "kind": "RendererCore",
        "path": "extensions/pet-stage-fx/registry.js",
        "role": "Archetype & 2nd-level variant registry + shared drawing/math primitives"
      },
      {
        "id": "canvas_surface",
        "kind": "DisplaySurface",
        "path": "extensions/pet-stage-fx/index.js",
        "role": "Independent Canvas stage surface rendering characters over Live Canvas aperture via Host API + Microkernel"
      },
      {
        "id": "desktop_fx_engine",
        "kind": "RendererCore",
        "path": "extensions/pet-stage-fx/desktop-fx-engine.js",
        "role": "100% standalone, data-driven Desktop Pet FX engine (strictly stage-bounded companion FX, zero reuse of Canvas code-casting pet renderers)"
      },
      {
        "id": "desktop_surface",
        "kind": "DisplaySurface",
        "path": "extensions/pet-stage-fx/desktop-stage.js",
        "role": "Independent Desktop Pet stage rendering Codex 9-state + 16-gaze character via Engine API, Microkernel, and standalone Desktop FX Engine"
      },
      {
        "id": "tauri_shell",
        "kind": "NativeShell",
        "path": "desktop-pet/src-tauri/src/main.rs",
        "role": "Transparent always-on-top native Windows shell with system tray, click-through, single-instance mutex, global cursor emitter"
      },
      {
        "id": "model_checker",
        "kind": "Verifier",
        "path": "extensions/pet-stage-fx/tools/model-checker.mjs",
        "role": "Exhaustive BFS reachable-state verifier, geometry sweeper, KG decoupling auditor, and scenario simulator"
      }
    ],
    "edges": [
      {
        "from": "sidecar_server",
        "to": "engine_runtime",
        "type": "DEPENDS_ON"
      },
      {
        "from": "canvas_host_ui",
        "to": "sidecar_server",
        "type": "CALLS_HTTP_API"
      },
      {
        "from": "core_policy",
        "to": "spec_policy",
        "type": "DRIVEN_BY"
      },
      {
        "from": "core_fsm",
        "to": "spec_fsm",
        "type": "DRIVEN_BY"
      },
      {
        "from": "core_fsm",
        "to": "core_policy",
        "type": "DEPENDS_ON"
      },
      {
        "from": "core_perch",
        "to": "spec_perch",
        "type": "DRIVEN_BY"
      },
      {
        "from": "core_probe",
        "to": "core_fsm",
        "type": "OBSERVES"
      },
      {
        "from": "core_probe",
        "to": "core_perch",
        "type": "OBSERVES"
      },
      {
        "from": "canvas_surface",
        "to": "canvas_host_ui",
        "type": "MOUNTS_INTO_API"
      },
      {
        "from": "canvas_surface",
        "to": "core_fsm",
        "type": "DEPENDS_ON"
      },
      {
        "from": "canvas_surface",
        "to": "core_perch",
        "type": "DEPENDS_ON"
      },
      {
        "from": "canvas_surface",
        "to": "core_probe",
        "type": "ATTACHES"
      },
      {
        "from": "canvas_surface",
        "to": "pet_registry",
        "type": "DEPENDS_ON"
      },
      {
        "from": "desktop_surface",
        "to": "core_engine_client",
        "type": "CALLS_HTTP_API"
      },
      {
        "from": "core_engine_client",
        "to": "sidecar_server",
        "type": "CALLS_HTTP_API"
      },
      {
        "from": "desktop_surface",
        "to": "core_fsm",
        "type": "DEPENDS_ON"
      },
      {
        "from": "desktop_surface",
        "to": "core_probe",
        "type": "ATTACHES"
      },
      {
        "from": "desktop_surface",
        "to": "desktop_fx_engine",
        "type": "DEPENDS_ON"
      },
      {
        "from": "desktop_fx_engine",
        "to": "spec_desktop_fx",
        "type": "DRIVEN_BY"
      },
      {
        "from": "tauri_shell",
        "to": "desktop_surface",
        "type": "HOSTS_WEBVIEW"
      },
      {
        "from": "tauri_shell",
        "to": "sidecar_server",
        "type": "CALLS_HTTP_API"
      },
      {
        "from": "model_checker",
        "to": "core_fsm",
        "type": "VERIFIES"
      },
      {
        "from": "model_checker",
        "to": "core_perch",
        "type": "VERIFIES"
      },
      {
        "from": "model_checker",
        "to": "core_policy",
        "type": "VERIFIES"
      },
      {
        "from": "model_checker",
        "to": "desktop_fx_engine",
        "type": "VERIFIES"
      }
    ],
    "forbiddenDependencies": [
      {
        "id": "FORBID_HOST_TO_SUBPLUGIN",
        "sourceGlobs": [
          "sidecars/canvas/*.js",
          "sidecars/canvas/*.mjs",
          "server/*.mjs",
          "hooks/*.mjs"
        ],
        "forbiddenPattern": "pet-stage-fx|gemini-neon|LiveCanvasPetRegistry|LiveCanvasCompanionFsm",
        "reason": "Parent plugin engine and host UI must remain 100% decoupled from optional sub-plugins"
      },
      {
        "id": "FORBID_CANVAS_TO_DESKTOP_GLUE",
        "sourceGlobs": [
          "extensions/pet-stage-fx/index.js"
        ],
        "forbiddenPattern": "desktop-stage|__LC_DESKTOP_PET__|__TAURI__|set_pet_visible",
        "reason": "Canvas surface must never talk directly to Desktop Pet or Tauri IPC; communicate strictly via Engine API"
      },
      {
        "id": "FORBID_DESKTOP_TO_CANVAS_GLUE",
        "sourceGlobs": [
          "extensions/pet-stage-fx/desktop-stage.js"
        ],
        "forbiddenPattern": "LiveCanvasHost|apertureViewport|extStageRoot",
        "reason": "Desktop surface must never touch Canvas DOM or LiveCanvasHost; communicate strictly via Engine HTTP/SSE API"
      },
      {
        "id": "FORBID_DESKTOP_TO_CANVAS_PET_RENDERERS",
        "sourceGlobs": [
          "extensions/pet-stage-fx/desktop.html",
          "extensions/pet-stage-fx/desktop-stage.js",
          "extensions/pet-stage-fx/desktop-fx-engine.js"
        ],
        "forbiddenPattern": "pets/|LiveCanvasPetRegistry|LiveCanvasSpritePet|drawCurvedBeam",
        "reason": "Three-pillar strict decoupling (DPET-INV-02): Desktop Pet must run its own independent data-driven Desktop FX Engine and NEVER load or reuse Canvas Code-Pet renderers"
      },
      {
        "id": "FORBID_KERNEL_TO_DOM",
        "sourceGlobs": [
          "extensions/pet-stage-fx/core/display-policy.js",
          "extensions/pet-stage-fx/core/companion-fsm.js",
          "extensions/pet-stage-fx/core/perch-solver.js"
        ],
        "forbiddenPattern": "document\\.|getBoundingClientRect|requestAnimationFrame|setTimeout\\(",
        "reason": "Pure microkernel modules must stay zero-DOM and deterministic so the BFS model checker verifies exact runtime code"
      },
      {
        "id": "FORBID_RENDERERS_TO_HOST_OR_SHELL",
        "sourceGlobs": [
          "extensions/pet-stage-fx/pets/*.js",
          "extensions/pet-stage-fx/sprite-pet.js"
        ],
        "forbiddenPattern": "LiveCanvasHost|__TAURI__|desktop-stage|apertureViewport",
        "reason": "Shared pet renderers must be 100% surface-agnostic and use only LiveCanvasPetRegistry and LiveCanvasPetAssets"
      }
    ]
  }
});
  if (typeof window !== 'undefined') window.LiveCanvasPetSpecs = SPECS;
  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasPetSpecs = SPECS;
})();
