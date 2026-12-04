/**
 * Pure Choreographed Timeline Compiler (Zero OS IO).
 *
 * Compiles high-level declarative timelines & humanized actions (timed pointer trajectories,
 * variable acceleration, OU noise, click dwell, inertial wheel scroll, rhythmic keyboard cadence,
 * staggered modifier hotkeys) into one flat, strictly non-decreasing timestamped frame sequence
 * [{ t_ms, op, ... }] ready for the high-precision Rust timeline executor.
 *
 * Enforces INV-11 (bounded noise, zero endpoint miss, monotonic time) and
 * INV-12 (balanced press/release audit & upfront policy/chord validation across all events).
 */

import { compilePath, createSeededRng, generateOuNoiseSeries } from "./motion-compiler.mjs";
import { parseAndValidateHotkey, validateHoldableModifier } from "./policy-engine.mjs";

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, Math.round(val)));
}

function boundedJitter(baseMs, jitterMs, rng, minMs = 0, maxMs = 2000) {
  if (!jitterMs || jitterMs <= 0 || !rng) return clampInt(baseMs, minMs, maxMs);
  // Clamped normal sample in [-jitterMs, +jitterMs]
  const delta = Math.max(-jitterMs, Math.min(jitterMs, rng.nextGaussian() * (jitterMs * 0.5)));
  return clampInt(baseMs + delta, minMs, maxMs);
}

export function resolveHumanizePreset(humanize, motionSpec) {
  if (!humanize) return null;
  if (humanize === true) return motionSpec.humanizePresets?.natural || null;
  if (typeof humanize === "string") {
    const preset = motionSpec.humanizePresets?.[humanize];
    if (!preset) {
      throw new Error(`未知 humanize 预设「${humanize}」，可选：${Object.keys(motionSpec.humanizePresets || {}).join(", ")}`);
    }
    return preset;
  }
  return null;
}

/**
 * Compile a realistic mouse click with optional kinematic approach, dwell_ms, and timing jitter.
 */
export function compileClickFrames({
  from = null,
  to = null,
  button = "left",
  click_count = 1,
  dwell_ms = 55,
  dwell_jitter_ms = 0,
  inter_click_ms = 85,
  accel_profile = null,
  speed = null,
  noise = null,
  start_time_ms = 0,
  rng = null,
}, specs) {
  const frames = [];
  let cursorT = Math.max(0, Math.round(start_time_ms));
  let pathSummary = null;
  const maxDwell = specs.motion.safetyBounds?.maxDwellMs ?? 2000;
  const maxJitter = specs.motion.safetyBounds?.maxNoiseTimeJitterMs ?? 120;
  const safeJitter = Math.min(maxJitter, Math.max(0, Number(dwell_jitter_ms || 0)));

  if (to && from && (from[0] !== to[0] || from[1] !== to[1]) && (accel_profile || speed || noise)) {
    const compiled = compilePath(
      {
        points: [from, to],
        interpolation: "linear",
        accel_profile: accel_profile || specs.motion.defaultAccelProfile,
        speed,
        noise,
        start_time_ms: cursorT,
      },
      specs.motion
    );
    for (const f of compiled.frames) {
      frames.push({ t_ms: f.t_ms, op: "mouse_move", x: f.x, y: f.y });
    }
    cursorT = compiled.frames[compiled.frames.length - 1].t_ms + boundedJitter(14, Math.min(8, safeJitter), rng, 0, 120);
    pathSummary = compiled.kinematics;
  } else if (to) {
    frames.push({ t_ms: cursorT, op: "mouse_move", x: Math.round(to[0]), y: Math.round(to[1]) });
  }

  const count = clampInt(click_count, 1, 3);
  for (let i = 0; i < count; i += 1) {
    const dwell = boundedJitter(dwell_ms, safeJitter, rng, 0, maxDwell);
    frames.push({ t_ms: cursorT, op: "mouse_down", button });
    cursorT += dwell;
    frames.push({ t_ms: cursorT, op: "mouse_up", button });
    if (i < count - 1) {
      cursorT += boundedJitter(inter_click_ms, safeJitter, rng, 15, 400);
    }
  }

  return { frames, endTimeMs: cursorT, pathSummary };
}

/**
 * Compile smooth inertial multi-tick wheel scrolling over duration_ms with optional deceleration & jitter.
 */
export function compileWheelFrames({
  dx = 0,
  dy = 0,
  duration_ms = 0,
  ticks = null,
  inertia_decay = 2.0,
  jitter_ms = 0,
  start_time_ms = 0,
  rng = null,
}, specs) {
  const totalDx = Math.round(Number(dx || 0));
  const totalDy = Math.round(Number(dy || 0));
  const dur = Math.max(0, Math.round(Number(duration_ms || 0)));
  const t0 = Math.max(0, Math.round(start_time_ms));
  if (dur <= 0 || (totalDx === 0 && totalDy === 0)) {
    return {
      frames: [{ t_ms: t0, op: "mouse_wheel", dx: totalDx, dy: totalDy }],
      endTimeMs: t0,
    };
  }
  const maxDur = specs.motion.maxDurationMs || 15000;
  if (dur > maxDur) throw new Error(`滚轮惯性时长超过上限 ${maxDur}ms`);

  const nTicks = clampInt(ticks || Math.max(3, Math.min(24, Math.round(dur / 35))), 2, 40);
  const decay = Math.max(0.5, Math.min(5.0, Number(inertia_decay || 2.0)));

  // Decelerating weights: strong initial flick, smooth tail
  const weights = [];
  let wSum = 0;
  for (let i = 0; i < nTicks; i += 1) {
    const u = i / Math.max(1, nTicks - 1);
    const w = Math.exp(-decay * u);
    weights.push(w);
    wSum += w;
  }

  const frames = [];
  let accX = 0;
  let accY = 0;
  let lastT = t0;
  const maxJitter = Math.min(specs.motion.safetyBounds?.maxNoiseTimeJitterMs ?? 120, Math.max(0, Number(jitter_ms || 0)));

  for (let i = 0; i < nTicks; i += 1) {
    const isLast = i === nTicks - 1;
    const stepX = isLast ? totalDx - accX : Math.round((totalDx * weights[i]) / wSum);
    const stepY = isLast ? totalDy - accY : Math.round((totalDy * weights[i]) / wSum);
    accX += stepX;
    accY += stepY;

    const nominalT = t0 + Math.round((dur * i) / (nTicks - 1));
    const jitteredT = i === 0 || isLast ? nominalT : boundedJitter(nominalT, maxJitter, rng, lastT, t0 + dur);
    lastT = Math.max(lastT, jitteredT);
    if (stepX !== 0 || stepY !== 0) {
      frames.push({ t_ms: lastT, op: "mouse_wheel", dx: stepX, dy: stepY });
    }
  }

  return { frames, endTimeMs: Math.max(lastT, t0 + dur) };
}

/**
 * Compile rhythmic variable-acceleration keyboard typing with correlated OU timing cadence & punctuation pauses.
 * Privacy invariant: trace never records literal characters; only count & cadence stats!
 */
export function compileTextFrames({
  text,
  char_interval_ms = 45,
  jitter_ms = 16,
  word_pause_ms = 35,
  burst_accel = 0.2,
  tau_ms = 180,
  start_time_ms = 0,
  rng = null,
}, specs) {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("key_text 不能为空");
  }
  const maxText = specs.inputLatch.maxTextLength || 8192;
  if (text.length > maxText) {
    throw new Error(`key_text 长度超过上限 ${maxText}`);
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const chars = [...normalized];
  const baseIvl = clampInt(char_interval_ms, 4, 500);
  const maxJitter = Math.min(specs.motion.safetyBounds?.maxNoiseTimeJitterMs ?? 120, Math.max(0, Number(jitter_ms || 0)));
  const pauseMs = clampInt(word_pause_ms, 0, 500);
  const accel = Math.max(0, Math.min(0.45, Number(burst_accel || 0)));

  const ouTiming = rng && maxJitter > 0
    ? generateOuNoiseSeries(chars.length, baseIvl, tau_ms, maxJitter * 0.65, rng)
    : new Array(chars.length).fill(0);

  const frames = [];
  let cursorT = Math.max(0, Math.round(start_time_ms));
  let runLen = 0;
  let minGap = Infinity;
  let maxGap = 0;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === "\n") {
      frames.push({ t_ms: cursorT, op: "key_tap", key: "enter" });
    } else if (ch === "\t") {
      frames.push({ t_ms: cursorT, op: "key_tap", key: "tab" });
    } else {
      frames.push({ t_ms: cursorT, op: "key_unicode", ch });
    }

    if (i < chars.length - 1) {
      const isBoundary = /[\s,.!?;:，。！？；：]/.test(ch);
      if (isBoundary) runLen = 0;
      else runLen += 1;

      // Typing cadence acceleration during smooth word bursts, slight deceleration on punctuation
      const burstFactor = 1 - accel * (1 - Math.exp(-runLen / 4));
      const noiseDelta = Math.max(-maxJitter, Math.min(maxJitter, ouTiming[i]));
      const gap = Math.max(
        6,
        Math.round(baseIvl * burstFactor + (isBoundary ? pauseMs : 0) + noiseDelta)
      );
      minGap = Math.min(minGap, gap);
      maxGap = Math.max(maxGap, gap);
      cursorT += gap;
    }
  }

  return {
    frames,
    endTimeMs: cursorT,
    cadenceStats: {
      charCount: chars.length,
      durationMs: cursorT - Math.max(0, Math.round(start_time_ms)),
      minIntervalMs: Number.isFinite(minGap) ? minGap : 0,
      maxIntervalMs: maxGap,
    },
  };
}

/**
 * Compile a staggered, realistic hotkey chord (mod down lead-in -> primary down -> dwell -> primary up -> reverse mod up).
 */
export function compileHotkeyFrames({
  keys,
  mod_lead_ms = 30,
  dwell_ms = 42,
  jitter_ms = 10,
  start_time_ms = 0,
  rng = null,
}, specs) {
  const parsed = parseAndValidateHotkey(keys, specs.inputLatch, specs.policy);
  if (!parsed.ok) {
    const err = new Error(parsed.reason);
    err.code = parsed.code;
    err.hardDeny = Boolean(parsed.hardDeny);
    throw err;
  }

  const frames = [];
  let cursorT = Math.max(0, Math.round(start_time_ms));
  const safeJitter = Math.min(specs.motion.safetyBounds?.maxNoiseTimeJitterMs ?? 120, Math.max(0, Number(jitter_ms || 0)));

  for (const mod of parsed.modifiers) {
    frames.push({ t_ms: cursorT, op: "key_down", key: mod });
    cursorT += boundedJitter(mod_lead_ms, safeJitter, rng, 8, 250);
  }
  frames.push({ t_ms: cursorT, op: "key_down", key: parsed.primary });
  cursorT += boundedJitter(dwell_ms, safeJitter, rng, 10, 400);
  frames.push({ t_ms: cursorT, op: "key_up", key: parsed.primary });
  for (let i = parsed.modifiers.length - 1; i >= 0; i -= 1) {
    cursorT += boundedJitter(Math.round(mod_lead_ms * 0.75), safeJitter, rng, 6, 200);
    frames.push({ t_ms: cursorT, op: "key_up", key: parsed.modifiers[i] });
  }

  return { frames, endTimeMs: cursorT, normalized: parsed.normalized };
}

/**
 * Compile a complete multi-event Choreographed Timeline into a sorted, safety-verified CompiledTimeline.
 *
 * Each event in `events` supports:
 *   - at_ms?: number (optional absolute timestamp; defaults to end of previous event for sequential chaining!)
 *   - offset_ms?: number (optional relative delay added after previous event end)
 *   - type: "wait" | "move_path" | "mouse_press" | "mouse_release" | "mouse_click" | "wheel_inertia" | "key_text" | "key_hotkey" | "key_hold" | "key_release"
 */
export function compileTimeline({ events, originX = 0, originY = 0, seed = null, humanize = null }, specs) {
  const maxEvents = specs.motion.maxTimelineEvents || 256;
  const maxDur = specs.motion.maxTimelineDurationMs || 30000;
  const maxFrames = specs.motion.maxTimelineFrames || 4096;

  if (!Array.isArray(events) || events.length === 0 || events.length > maxEvents) {
    throw new Error(`timeline.events 须包含 1–${maxEvents} 个时间轴事件`);
  }

  const preset = resolveHumanizePreset(humanize, specs.motion);
  const rng = createSeededRng(seed);
  const allFrames = [];
  const validButtons = new Set(specs.inputLatch.mouseButtons);
  const buttonBalance = new Set();
  const modBalance = new Map();
  let seqCursorMs = 0;
  let lastPt = null;
  let maxPeakAccel = 0;
  let maxNoiseRms = 0;
  let seqIndex = 0;

  for (let idx = 0; idx < events.length; idx += 1) {
    const ev = events[idx];
    if (!ev || typeof ev !== "object" || !ev.type) {
      throw new Error(`时间轴第 ${idx} 个事件缺少 type`);
    }
    let startMs =
      typeof ev.at_ms === "number" && Number.isFinite(ev.at_ms)
        ? Math.max(0, Math.round(ev.at_ms))
        : seqCursorMs + Math.max(0, Math.round(Number(ev.offset_ms || 0)));

    const pushFrame = (f) => {
      allFrames.push({ ...f, _ord: seqIndex++ });
    };

    switch (ev.type) {
      case "wait": {
        const ms = clampInt(ev.ms ?? 100, 0, maxDur);
        const jittered = boundedJitter(ms, Number(ev.jitter_ms || 0), rng, 0, maxDur);
        startMs += jittered;
        seqCursorMs = Math.max(seqCursorMs, startMs);
        break;
      }
      case "move_path": {
        const rawPts = (ev.points || []).map((pt) => {
          const px = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.x);
          const py = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.y);
          return [originX + px, originY + py];
        });
        const noiseCfg =
          ev.noise !== undefined
            ? ev.noise
              ? { ...ev.noise, seed: ev.noise.seed ?? Math.floor(rng.nextUniform() * 0xffffffff) }
              : null
            : preset?.noise
              ? { ...preset.noise, seed: Math.floor(rng.nextUniform() * 0xffffffff) }
              : null;

        const compiled = compilePath(
          {
            points: rawPts,
            interpolation: ev.interpolation || "catmull_rom",
            curve: ev.curve ?? null,
            speed_formula: ev.speed_formula ?? null,
            accel_formula: ev.accel_formula ?? null,
            accel_profile:
              ev.accel_profile ??
              (!ev.curve && !ev.speed_formula && !ev.accel_formula && !ev.velocity_keyframes
                ? preset?.accel_profile || specs.motion.defaultAccelProfile
                : null),
            velocity_keyframes: ev.velocity_keyframes ?? null,
            initial_velocity: ev.initial_velocity ?? 0,
            skew: ev.skew ?? null,
            power: ev.power ?? null,
            lateral_formula: ev.lateral_formula ?? null,
            noise: noiseCfg,
            speed: ev.speed ?? preset?.speed ?? null,
            duration_ms: ev.duration_ms ?? null,
            start_time_ms: startMs,
          },
          specs.motion
        );
        for (const f of compiled.frames) {
          pushFrame({ t_ms: f.t_ms, op: "mouse_move", x: f.x, y: f.y });
        }
        const last = compiled.frames[compiled.frames.length - 1];
        lastPt = [last.x, last.y];
        maxPeakAccel = Math.max(maxPeakAccel, compiled.kinematics.peakAccelPxPerSec2);
        maxNoiseRms = Math.max(maxNoiseRms, compiled.kinematics.noiseRmsPx);
        seqCursorMs = Math.max(seqCursorMs, last.t_ms);
        break;
      }
      case "mouse_press": {
        const btn = ev.button || "left";
        if (!validButtons.has(btn)) throw new Error(`不支持的鼠标按键: ${btn}`);
        if (typeof ev.x === "number" && typeof ev.y === "number") {
          const sx = Math.round(originX + ev.x);
          const sy = Math.round(originY + ev.y);
          pushFrame({ t_ms: startMs, op: "mouse_move", x: sx, y: sy });
          lastPt = [sx, sy];
        }
        pushFrame({ t_ms: startMs, op: "mouse_down", button: btn });
        buttonBalance.add(btn);
        seqCursorMs = Math.max(seqCursorMs, startMs);
        break;
      }
      case "mouse_release": {
        const btn = ev.button || "left";
        if (!validButtons.has(btn)) throw new Error(`不支持的鼠标按键: ${btn}`);
        if (typeof ev.x === "number" && typeof ev.y === "number") {
          const sx = Math.round(originX + ev.x);
          const sy = Math.round(originY + ev.y);
          pushFrame({ t_ms: startMs, op: "mouse_move", x: sx, y: sy });
          lastPt = [sx, sy];
        }
        pushFrame({ t_ms: startMs, op: "mouse_up", button: btn });
        buttonBalance.delete(btn);
        seqCursorMs = Math.max(seqCursorMs, startMs);
        break;
      }
      case "mouse_click": {
        const btn = ev.button || "left";
        if (!validButtons.has(btn)) throw new Error(`不支持的鼠标按键: ${btn}`);
        const to =
          typeof ev.x === "number" && typeof ev.y === "number"
            ? [originX + ev.x, originY + ev.y]
            : null;
        const clickRes = compileClickFrames(
          {
            from: lastPt,
            to,
            button: btn,
            click_count: ev.click_count || 1,
            dwell_ms: ev.dwell_ms ?? preset?.click_dwell_ms ?? 55,
            dwell_jitter_ms: ev.dwell_jitter_ms ?? preset?.click_dwell_jitter_ms ?? 0,
            accel_profile: ev.accel_profile ?? (to && lastPt && preset ? preset.accel_profile : null),
            speed: ev.speed ?? preset?.speed ?? null,
            noise: ev.noise ?? (to && lastPt && preset?.noise ? { ...preset.noise, seed: Math.floor(rng.nextUniform() * 0xffffffff) } : null),
            start_time_ms: startMs,
            rng,
          },
          specs
        );
        for (const f of clickRes.frames) pushFrame(f);
        if (to) lastPt = [Math.round(to[0]), Math.round(to[1])];
        seqCursorMs = Math.max(seqCursorMs, clickRes.endTimeMs);
        break;
      }
      case "wheel_inertia": {
        const wRes = compileWheelFrames(
          {
            dx: ev.dx || 0,
            dy: ev.dy || 0,
            duration_ms: ev.duration_ms ?? 260,
            ticks: ev.ticks ?? null,
            inertia_decay: ev.inertia_decay ?? 2.0,
            jitter_ms: ev.jitter_ms ?? (preset ? 10 : 0),
            start_time_ms: startMs,
            rng,
          },
          specs
        );
        for (const f of wRes.frames) pushFrame(f);
        seqCursorMs = Math.max(seqCursorMs, wRes.endTimeMs);
        break;
      }
      case "key_text": {
        const tRes = compileTextFrames(
          {
            text: ev.text,
            char_interval_ms: ev.char_interval_ms ?? preset?.key_interval_ms ?? 45,
            jitter_ms: ev.jitter_ms ?? preset?.key_jitter_ms ?? 14,
            word_pause_ms: ev.word_pause_ms ?? preset?.word_pause_ms ?? 30,
            burst_accel: ev.burst_accel ?? 0.2,
            start_time_ms: startMs,
            rng,
          },
          specs
        );
        for (const f of tRes.frames) pushFrame(f);
        seqCursorMs = Math.max(seqCursorMs, tRes.endTimeMs);
        break;
      }
      case "key_hotkey": {
        const hRes = compileHotkeyFrames(
          {
            keys: ev.keys,
            mod_lead_ms: ev.mod_lead_ms ?? preset?.mod_lead_ms ?? 30,
            dwell_ms: ev.dwell_ms ?? preset?.key_dwell_ms ?? 42,
            jitter_ms: ev.jitter_ms ?? preset?.key_jitter_ms ?? 10,
            start_time_ms: startMs,
            rng,
          },
          specs
        );
        for (const f of hRes.frames) pushFrame(f);
        seqCursorMs = Math.max(seqCursorMs, hRes.endTimeMs);
        break;
      }
      case "key_hold": {
        const parsed = validateHoldableModifier(ev.key, specs.inputLatch, specs.policy);
        if (!parsed.ok) {
          const err = new Error(parsed.reason);
          err.hardDeny = Boolean(parsed.hardDeny);
          throw err;
        }
        pushFrame({ t_ms: startMs, op: "key_down", key: parsed.modifier });
        modBalance.set(parsed.modifier, (modBalance.get(parsed.modifier) || 0) + 1);
        seqCursorMs = Math.max(seqCursorMs, startMs);
        break;
      }
      case "key_release": {
        const parsed = validateHoldableModifier(ev.key, specs.inputLatch, specs.policy);
        if (!parsed.ok) {
          const err = new Error(parsed.reason);
          err.hardDeny = Boolean(parsed.hardDeny);
          throw err;
        }
        pushFrame({ t_ms: startMs, op: "key_up", key: parsed.modifier });
        const prev = modBalance.get(parsed.modifier) || 0;
        if (prev <= 1) modBalance.delete(parsed.modifier);
        else modBalance.set(parsed.modifier, prev - 1);
        seqCursorMs = Math.max(seqCursorMs, startMs);
        break;
      }
      default:
        throw new Error(`未知时间轴事件类型: ${ev.type}`);
    }
  }

  // Stable sort by (t_ms, original emission order)
  allFrames.sort((a, b) => (a.t_ms !== b.t_ms ? a.t_ms - b.t_ms : a._ord - b._ord));
  const frames = allFrames.map(({ _ord, ...rest }) => rest);

  if (frames.length > maxFrames) {
    throw new Error(`编译后时间轴总帧数 ${frames.length} 超过安全上限 ${maxFrames}`);
  }
  const totalDurationMs = frames.length ? frames[frames.length - 1].t_ms : 0;
  if (totalDurationMs > maxDur) {
    throw new Error(`时间轴总时长 ${totalDurationMs}ms 超过上限 ${maxDur}ms`);
  }

  return {
    frames,
    frameCount: frames.length,
    totalDurationMs,
    seed: rng.seed,
    unclosedButtons: [...buttonBalance].sort(),
    unclosedModifiers: [...modBalance.keys()].sort(),
    summary: {
      eventCount: events.length,
      frameCount: frames.length,
      totalDurationMs,
      seed: rng.seed,
      maxPeakAccelPxPerSec2: Number(maxPeakAccel.toFixed(1)),
      maxNoiseRmsPx: Number(maxNoiseRms.toFixed(3)),
    },
  };
}
