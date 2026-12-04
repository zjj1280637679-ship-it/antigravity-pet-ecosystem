/**
 * Pure Safe Kinematics, Variable Acceleration, Correlated Ornstein-Uhlenbeck Process Noise,
 * and 2D Arc-Length Spline Compiler.
 * Zero eval / zero Function constructor (REDLINE-03).
 *
 * Guarantees by construction:
 * - V01-05: Strict non-negative velocity & monotonic displacement s(t) in [0, 1].
 * - V01-06: Endpoint-zero lateral offset L(0)=L(1)=0 & curvature cap |κ*L| < 0.85.
 * - INV-11: Bounded correlated OU noise with endpoint window W(0)=W(1)=0 -> 0px target miss,
 *           reproducible deterministic seed, and explainable speed/accel/jerk telemetry.
 */

const FUNCTIONS = {
  sin: { arity: 1, fn: Math.sin },
  cos: { arity: 1, fn: Math.cos },
  sqrt: { arity: 1, fn: Math.sqrt },
  abs: { arity: 1, fn: Math.abs },
  exp: { arity: 1, fn: Math.exp },
  log: { arity: 1, fn: Math.log },
  min: { arity: 2, fn: Math.min },
  max: { arity: 2, fn: Math.max },
};

/**
 * Deterministic Mulberry32 PRNG + Box-Muller Gaussian for 100% reproducible process noise.
 */
export function createSeededRng(seedInput) {
  let state = (Number.isFinite(Number(seedInput)) ? Math.floor(Number(seedInput)) : Date.now()) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  const seedUsed = state;
  let spare = null;

  function nextUniform() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function nextGaussian() {
    if (spare !== null) {
      const val = spare;
      spare = null;
      return val;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = nextUniform();
    while (v <= 1e-12) v = nextUniform();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  }

  return { seed: seedUsed, nextUniform, nextGaussian };
}

/**
 * Smooth correlated Ornstein-Uhlenbeck mean-reverting process noise:
 *   eta[k+1] = alpha * eta[k] + sigma * sqrt(1 - alpha^2) * Z_k, alpha = exp(-dt / tau)
 * Produces organic continuous drift/micro-tremor without jagged white-noise teleporting.
 */
export function generateOuNoiseSeries(count, dtMs, tauMs, sigma, rng) {
  if (count <= 0 || sigma <= 0) return new Array(Math.max(0, count)).fill(0);
  const safeTau = Math.max(10, tauMs || 80);
  const safeDt = Math.max(1, dtMs || 8);
  const alpha = Math.exp(-safeDt / safeTau);
  const innovationScale = sigma * Math.sqrt(Math.max(0, 1 - alpha * alpha));
  const out = new Array(count);
  let val = 0;
  for (let i = 0; i < count; i += 1) {
    val = alpha * val + innovationScale * rng.nextGaussian();
    out[i] = val;
  }
  return out;
}

function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let dots = 0;
      while (j < source.length && /[0-9.]/.test(source[j])) {
        if (source[j] === ".") dots += 1;
        j += 1;
      }
      if (dots > 1) throw new Error("运动公式包含无效小数");
      const num = Number(source.slice(i, j));
      if (!Number.isFinite(num) || Math.abs(num) > 1e6) {
        throw new Error("运动公式常量超出安全范围");
      }
      tokens.push({ type: "NUM", value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < source.length && /[a-zA-Z0-9_]/.test(source[j])) j += 1;
      tokens.push({ type: "IDENT", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "*" && source[i + 1] === "*") {
      tokens.push({ type: "OP", value: "^" });
      i += 2;
      continue;
    }
    if ("+-*/^(),".includes(ch)) {
      tokens.push({ type: ch === "(" || ch === ")" || ch === "," ? ch : "OP", value: ch });
      i += 1;
      continue;
    }
    throw new Error(`运动公式包含非法字符：${ch}`);
  }
  tokens.push({ type: "EOF", value: "" });
  return tokens;
}

export function compileFormula(source, motionSpec) {
  const maxLen = motionSpec?.maxFormulaChars || 160;
  const maxNodes = motionSpec?.maxAstNodes || 80;
  const maxExp = motionSpec?.maxExponentAbs || 32;

  if (typeof source !== "string" || !source.trim() || source.length > maxLen) {
    throw new Error(`运动公式长度须在 1–${maxLen} 个字符之间`);
  }

  const tokens = tokenize(source.trim());
  let pos = 0;
  let nodeCount = 0;
  const bump = () => {
    nodeCount += 1;
    if (nodeCount > maxNodes) throw new Error(`运动公式 AST 节点数超过上限 ${maxNodes}`);
  };
  const peek = () => tokens[pos];
  const eat = (expected) => {
    const tok = tokens[pos];
    if (expected && tok.type !== expected && tok.value !== expected) {
      throw new Error(`运动公式语法错误，期望 ${expected} 但遇到 ${tok.value || tok.type}`);
    }
    pos += 1;
    return tok;
  };

  function parseExpr() {
    let left = parseTerm();
    while (peek().type === "OP" && (peek().value === "+" || peek().value === "-")) {
      const op = eat().value;
      const right = parseTerm();
      bump();
      const l = left;
      const r = right;
      left = op === "+" ? (t) => l(t) + r(t) : (t) => l(t) - r(t);
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (peek().type === "OP" && (peek().value === "*" || peek().value === "/")) {
      const op = eat().value;
      const right = parsePower();
      bump();
      const l = left;
      const r = right;
      left =
        op === "*"
          ? (t) => l(t) * r(t)
          : (t) => {
              const denom = r(t);
              if (Math.abs(denom) < 1e-12) throw new Error("运动公式发生除零错误");
              return l(t) / denom;
            };
    }
    return left;
  }

  function parsePower() {
    const base = parseUnary();
    if (peek().type === "OP" && peek().value === "^") {
      eat();
      const exponent = parsePower();
      bump();
      return (t) => {
        const e = exponent(t);
        if (!Number.isFinite(e) || Math.abs(e) > maxExp) {
          throw new Error(`运动公式指数绝对值上限为 ${maxExp}`);
        }
        return Math.pow(base(t), e);
      };
    }
    return base;
  }

  function parseUnary() {
    if (peek().type === "OP" && (peek().value === "+" || peek().value === "-")) {
      const op = eat().value;
      const operand = parseUnary();
      bump();
      return op === "-" ? (t) => -operand(t) : operand;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (tok.type === "NUM") {
      eat();
      bump();
      return () => tok.value;
    }
    if (tok.type === "IDENT") {
      eat();
      bump();
      if (tok.value === "t") return (t) => t;
      if (tok.value === "pi") return () => Math.PI;
      const fnEntry = FUNCTIONS[tok.value];
      if (!fnEntry) {
        throw new Error(`不支持的运动函数或标识符：${tok.value}`);
      }
      eat("(");
      const args = [parseExpr()];
      while (peek().type === ",") {
        eat(",");
        args.push(parseExpr());
      }
      eat(")");
      if (args.length !== fnEntry.arity) {
        throw new Error(`函数 ${tok.value} 需要 ${fnEntry.arity} 个参数，收到 ${args.length} 个`);
      }
      return (t) => fnEntry.fn(...args.map((a) => a(t)));
    }
    if (tok.type === "(") {
      eat("(");
      const inner = parseExpr();
      eat(")");
      return inner;
    }
    throw new Error(`运动公式解析失败：意外符号 ${tok.value || tok.type}`);
  }

  const fn = parseExpr();
  if (peek().type !== "EOF") {
    throw new Error(`运动公式存在多余后缀：${peek().value}`);
  }
  return fn;
}

function integrateVelocityToDisplacement(velSamples) {
  const n = velSamples.length - 1;
  if (Math.min(...velSamples) < -1e-9) {
    throw new Error("V01-05 防护：速度曲线在 [0,1] 上出现负值（不允许倒退）");
  }
  const dist = [0];
  for (let i = 1; i <= n; i += 1) {
    const v0 = Math.max(0, velSamples[i - 1]);
    const v1 = Math.max(0, velSamples[i]);
    dist.push(dist[i - 1] + (v0 + v1) * 0.5);
  }
  const total = dist[n];
  if (total <= 1e-12) {
    throw new Error("V01-05 防护：速度积分为零");
  }
  const s = dist.map((d) => d / total);
  s[0] = 0;
  s[n] = 1;
  return s;
}

/**
 * Compile piecewise velocity keyframes [{t, v}, ...] via smooth cosine/Hermite interpolation.
 */
function sampleVelocityKeyframes(keyframes, n) {
  if (!Array.isArray(keyframes) || keyframes.length < 2 || keyframes.length > 32) {
    throw new Error("velocity_keyframes 须包含 2–32 个关键帧 [{t, v}]");
  }
  const sorted = keyframes.map((k) => ({ t: Number(k.t), v: Number(k.v) }));
  for (let i = 0; i < sorted.length; i += 1) {
    const k = sorted[i];
    if (!Number.isFinite(k.t) || !Number.isFinite(k.v) || k.t < 0 || k.t > 1 || k.v < 0) {
      throw new Error("velocity_keyframes 须满足 t ∈ [0,1] 且 v >= 0");
    }
    if (i > 0 && k.t <= sorted[i - 1].t) {
      throw new Error("velocity_keyframes 的时间戳 t 必须严格递增");
    }
  }
  if (sorted[0].t > 1e-6 || sorted[sorted.length - 1].t < 1 - 1e-6) {
    throw new Error("velocity_keyframes 须覆盖起点 t=0 到终点 t=1");
  }
  const out = new Array(n + 1);
  let seg = 0;
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    while (seg < sorted.length - 2 && t > sorted[seg + 1].t) seg += 1;
    const k0 = sorted[seg];
    const k1 = sorted[seg + 1];
    const u = k1.t > k0.t ? (t - k0.t) / (k1.t - k0.t) : 0;
    // Smoothstep C1 transition between velocity keyframes -> continuous acceleration!
    const smooth = u * u * (3 - 2 * u);
    out[i] = k0.v + (k1.v - k0.v) * smooth;
  }
  return out;
}

/**
 * Compile normalized monotonic displacement s(t) in [0, 1] supporting:
 * - accel_profile ("minimum_jerk" | "ballistic_fitts" | "sigmoid_ease" | "ease_in_out_cubic" | "linear")
 * - accel_formula (AST a(t) double-integrated with initial_velocity >= 0)
 * - velocity_keyframes ([{t, v}, ...])
 * - curve / speed_formula
 */
export function compileTimingCurve(
  {
    curve = null,
    speed_formula = null,
    accel_formula = null,
    accel_profile = null,
    velocity_keyframes = null,
    initial_velocity = 0,
    skew = null,
    power = null,
    samplesCount = 128,
  },
  motionSpec
) {
  const modeCount = [curve, speed_formula, accel_formula, accel_profile, velocity_keyframes].filter(
    (x) => x !== null && x !== undefined
  ).length;
  if (modeCount > 1) {
    throw new Error("curve / speed_formula / accel_formula / accel_profile / velocity_keyframes 只能选择一种");
  }

  const n = Math.max(16, Math.floor(samplesCount));
  let s;

  if (accel_formula !== null && accel_formula !== undefined) {
    const aFn = compileFormula(accel_formula, motionSpec);
    const v0 = Number(initial_velocity || 0);
    if (!Number.isFinite(v0) || v0 < 0) {
      throw new Error("initial_velocity 须为非负有限数值");
    }
    const aSamples = [];
    for (let i = 0; i <= n; i += 1) {
      const a = aFn(i / n);
      if (!Number.isFinite(a) || Math.abs(a) > 1e8) {
        throw new Error("accel_formula 在 [0,1] 上超出有限范围");
      }
      aSamples.push(a);
    }
    // Integrate acceleration a(t) -> velocity v(t)
    const dt = 1 / n;
    const vSamples = [v0];
    for (let i = 1; i <= n; i += 1) {
      vSamples.push(vSamples[i - 1] + 0.5 * (aSamples[i - 1] + aSamples[i]) * dt);
    }
    s = integrateVelocityToDisplacement(vSamples);
  } else if (velocity_keyframes !== null && velocity_keyframes !== undefined) {
    const vSamples = sampleVelocityKeyframes(velocity_keyframes, n);
    s = integrateVelocityToDisplacement(vSamples);
  } else if (accel_profile !== null && accel_profile !== undefined) {
    const prof = String(accel_profile).toLowerCase();
    const specProf = motionSpec.accelProfiles?.[prof];
    if (!specProf) {
      throw new Error(`不支持的加速度预设 accel_profile：${accel_profile}`);
    }
    if (prof === "ballistic_fitts") {
      const p = Number(power ?? specProf.power ?? 2.6);
      if (!Number.isFinite(p) || p < 1.1 || p > 8) throw new Error("ballistic_fitts power 须在 [1.1, 8]");
      // Smooth takeoff + Fitts asymptotic braking: blend minimum-jerk launch with power decay
      const vSamples = [];
      for (let i = 0; i <= n; i += 1) {
        const t = i / n;
        const launch = Math.sin(Math.min(1, t / 0.18) * (Math.PI / 2));
        const brake = Math.pow(Math.max(0, 1 - t), p - 1);
        vSamples.push(launch * brake);
      }
      s = integrateVelocityToDisplacement(vSamples);
    } else if (prof === "sigmoid_ease") {
      const sk = Number(skew ?? specProf.defaultSkew ?? 0.38);
      if (!Number.isFinite(sk) || sk < 0.15 || sk > 0.85) throw new Error("sigmoid_ease skew 须在 [0.15, 0.85]");
      // Asymmetric beta-like velocity peak at t = skew -> asymmetric acceleration/deceleration
      const aPow = 1 + 2.5 * sk;
      const bPow = 1 + 2.5 * (1 - sk);
      const vSamples = [];
      for (let i = 0; i <= n; i += 1) {
        const t = i / n;
        vSamples.push(Math.pow(t, aPow) * Math.pow(1 - t, bPow));
      }
      s = integrateVelocityToDisplacement(vSamples);
    } else {
      const fn = compileFormula(specProf.formula, motionSpec);
      s = Array.from({ length: n + 1 }, (_, i) => fn(i / n));
    }
  } else {
    const src = curve ?? speed_formula ?? motionSpec.defaultCurve;
    const fn = compileFormula(src, motionSpec);
    const raw = [];
    for (let i = 0; i <= n; i += 1) {
      const val = fn(i / n);
      if (!Number.isFinite(val) || Math.abs(val) > 1e8) {
        throw new Error("运动公式在 t ∈ [0,1] 产生非有限或越界值");
      }
      raw.push(val);
    }
    s = speed_formula !== null ? integrateVelocityToDisplacement(raw) : raw;
  }

  const endTol = motionSpec.safetyBounds?.endpointTolerance ?? 1e-6;
  const monoTol = motionSpec.safetyBounds?.monotoneTolerance ?? 1e-9;
  if (Math.abs(s[0]) > endTol || Math.abs(s[n] - 1) > endTol) {
    throw new Error("V01-05 防护：位移曲线必须满足 s(0)=0 且 s(1)=1");
  }
  for (let i = 1; i <= n; i += 1) {
    if (s[i] < s[i - 1] - monoTol) {
      throw new Error("V01-05 防护：位移曲线必须单调非降");
    }
  }
  const clamped = s.map((v) => Math.min(1, Math.max(0, v)));
  clamped[0] = 0;
  clamped[n] = 1;
  for (let i = 1; i <= n; i += 1) {
    if (clamped[i] < clamped[i - 1]) clamped[i] = clamped[i - 1];
  }
  return clamped;
}

function centripetalSegment(p0, p1, p2, p3, steps) {
  const tj = (ti, a, b) => ti + Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  const t0 = 0;
  const t1 = tj(t0, p0, p1);
  const t2 = tj(t1, p1, p2);
  const t3 = tj(t2, p2, p3);
  const lerp = (a, b, ta, tb, t) => {
    const d = tb - ta;
    if (Math.abs(d) < 1e-12) return a;
    const w0 = (tb - t) / d;
    const w1 = (t - ta) / d;
    return [a[0] * w0 + b[0] * w1, a[1] * w0 + b[1] * w1];
  };
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = t1 + ((t2 - t1) * i) / steps;
    const a1 = lerp(p0, p1, t0, t1, t);
    const a2 = lerp(p1, p2, t1, t2, t);
    const a3 = lerp(p2, p3, t2, t3, t);
    const b1 = lerp(a1, a2, t0, t2, t);
    const b2 = lerp(a2, a3, t1, t3, t);
    out.push(lerp(b1, b2, t1, t2, t));
  }
  return out;
}

function deCasteljau(pts, u) {
  let work = pts;
  const omu = 1 - u;
  while (work.length > 1) {
    const next = [];
    for (let i = 0; i < work.length - 1; i += 1) {
      next.push([work[i][0] * omu + work[i + 1][0] * u, work[i][1] * omu + work[i + 1][1] * u]);
    }
    work = next;
  }
  return work[0];
}

function normalizePoints(points, motionSpec) {
  if (!Array.isArray(points) || points.length < 2 || points.length > (motionSpec.maxWaypoints || 128)) {
    throw new Error(`points 须为包含 2–${motionSpec.maxWaypoints || 128} 个二维坐标的数组`);
  }
  const out = [];
  for (const pt of points) {
    const x = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.x);
    const y = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error("路径包含非有限坐标");
    }
    if (out.length === 0 || Math.hypot(x - out[out.length - 1][0], y - out[out.length - 1][1]) >= 1e-6) {
      out.push([x, y]);
    }
  }
  if (out.length === 1) out.push([out[0][0], out[0][1]]);
  return out;
}

/**
 * Compile a full 2D timestamped kinematic trajectory with variable acceleration & bounded OU noise.
 * Returns timestamped frames [{ t_ms, x, y }], waypoints [[x, y]], and full explainable kinematics telemetry.
 */
export function compilePath(
  {
    points,
    interpolation = "catmull_rom",
    curve = null,
    speed_formula = null,
    accel_formula = null,
    accel_profile = null,
    velocity_keyframes = null,
    initial_velocity = 0,
    skew = null,
    power = null,
    lateral_formula = null,
    noise = null,
    speed = null,
    duration_ms = null,
    resolution = null,
    start_time_ms = 0,
  },
  motionSpec
) {
  const mode = String(interpolation || "catmull_rom").toLowerCase();
  if (!(motionSpec.allowedInterpolations || ["catmull_rom", "bezier", "linear"]).includes(mode)) {
    throw new Error(`不支持的插值模式：${interpolation}`);
  }
  const pts = normalizePoints(points, motionSpec);
  const startPt = pts[0];
  const endPt = pts[pts.length - 1];
  const tOffset = Math.max(0, Math.round(Number(start_time_ms || 0)));

  if (pts.length === 2 && startPt[0] === endPt[0] && startPt[1] === endPt[1]) {
    const p = [Math.round(startPt[0]), Math.round(startPt[1])];
    return {
      frames: [{ t_ms: tOffset, x: p[0], y: p[1] }],
      waypoints: [p],
      arcLengthPx: 0,
      durationMs: 0,
      maxCurvatureLateral: 0,
      kinematics: {
        seed: noise?.seed ?? null,
        peakSpeedPxPerSec: 0,
        peakAccelPxPerSec2: 0,
        peakJerkPxPerSec3: 0,
        noiseRmsPx: 0,
        maxAppliedNoisePx: 0,
        endpointErrorPx: 0,
      },
    };
  }

  // Build dense base geometric centerline
  const denseN = 384;
  let dense = [];
  if (mode === "linear" || pts.length === 2) {
    const segLens = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      segLens.push(len);
      total += len;
    }
    for (let i = 0; i < pts.length - 1; i += 1) {
      const steps = Math.max(4, Math.round(denseN * (segLens[i] / Math.max(1e-6, total))));
      const startJ = i === 0 ? 0 : 1;
      for (let j = startJ; j <= steps; j += 1) {
        const u = j / steps;
        dense.push([
          pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u,
          pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u,
        ]);
      }
    }
  } else if (mode === "bezier") {
    if (pts.length > (motionSpec.maxBezierPoints || 32)) {
      throw new Error(`bezier 最多支持 ${motionSpec.maxBezierPoints || 32} 个控制点`);
    }
    for (let i = 0; i <= denseN; i += 1) {
      dense.push(deCasteljau(pts, i / denseN));
    }
  } else {
    const ext = [
      [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1]],
      ...pts,
      [2 * pts[pts.length - 1][0] - pts[pts.length - 2][0], 2 * pts[pts.length - 1][1] - pts[pts.length - 2][1]],
    ];
    const nSeg = pts.length - 1;
    const perSeg = Math.max(12, Math.floor(denseN / nSeg));
    for (let i = 0; i < nSeg; i += 1) {
      const seg = centripetalSegment(ext[i], ext[i + 1], ext[i + 2], ext[i + 3], perSeg);
      if (i === 0) dense.push(...seg);
      else dense.push(...seg.slice(1));
    }
  }

  // Cumulative arc length on dense polyline
  const cumLen = [0];
  for (let i = 1; i < dense.length; i += 1) {
    cumLen.push(cumLen[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  }
  const totalLen = cumLen[cumLen.length - 1];

  // Resolve durationMs from explicit duration_ms OR speed
  let durationMs;
  if (duration_ms !== null && duration_ms !== undefined) {
    durationMs = Math.round(Number(duration_ms));
    if (!Number.isFinite(durationMs) || durationMs < 1 || durationMs > (motionSpec.maxDurationMs || 15000)) {
      throw new Error(`duration_ms 须在 1–${motionSpec.maxDurationMs || 15000}ms 之间`);
    }
  } else {
    const effSpeed = speed === null || speed === undefined ? motionSpec.defaultSpeedPxPerSec || 900 : Number(speed);
    if (
      !Number.isFinite(effSpeed) ||
      effSpeed < (motionSpec.minSpeedPxPerSec || 1) ||
      effSpeed > (motionSpec.maxSpeedPxPerSec || 100000)
    ) {
      throw new Error("speed 超出允许范围");
    }
    durationMs = Math.max(16, Math.round((totalLen / effSpeed) * 1000));
    if (durationMs > (motionSpec.maxDurationMs || 15000)) {
      throw new Error(`单段路径耗时 ${durationMs}ms 超过上限 ${motionSpec.maxDurationMs || 15000}ms，请拆分路径或提高速度`);
    }
  }

  const hz = motionSpec.sampleRateHz || 120;
  const autoRes = Math.min(512, Math.max(16, Math.round((durationMs / 1000) * hz)));
  const res = resolution ? Math.max(16, Math.min(512, Math.floor(resolution))) : autoRes;
  const dtMs = durationMs / res;

  // Validate noise configuration against specs/motion-envelope.json bounds (INV-11)
  const bounds = motionSpec.safetyBounds || {};
  const maxNoiseLat = bounds.maxNoiseLateralPx ?? 40;
  const maxNoiseSpeed = bounds.maxNoiseSpeedRatio ?? 0.45;
  const minTau = bounds.minNoiseTauMs ?? 15;
  const maxTau = bounds.maxNoiseTauMs ?? 1000;
  const winPow = bounds.endpointWindowPower ?? 1.5;

  let noiseLatPx = 0;
  let noiseSpeedRatio = 0;
  let noiseTauMs = 80;
  let rng = null;

  if (noise && typeof noise === "object") {
    noiseLatPx = Number(noise.lateral_px || 0);
    noiseSpeedRatio = Number(noise.speed_ratio || 0);
    noiseTauMs = Number(noise.tau_ms ?? 80);
    if (!Number.isFinite(noiseLatPx) || noiseLatPx < 0 || noiseLatPx > maxNoiseLat) {
      throw new Error(`INV-11 防护：noise.lateral_px 须在 [0, ${maxNoiseLat}] 像素之间`);
    }
    if (!Number.isFinite(noiseSpeedRatio) || noiseSpeedRatio < 0 || noiseSpeedRatio > maxNoiseSpeed) {
      throw new Error(`INV-11 防护：noise.speed_ratio 须在 [0, ${maxNoiseSpeed}] 之间`);
    }
    if (!Number.isFinite(noiseTauMs) || noiseTauMs < minTau || noiseTauMs > maxTau) {
      throw new Error(`INV-11 防护：noise.tau_ms 须在 [${minTau}, ${maxTau}] ms 之间`);
    }
    rng = createSeededRng(noise.seed);
  }

  // 1. Base timing curve s(t) with variable acceleration
  let sSamples = compileTimingCurve(
    {
      curve,
      speed_formula,
      accel_formula,
      accel_profile,
      velocity_keyframes,
      initial_velocity,
      skew,
      power,
      samplesCount: res,
    },
    motionSpec
  );

  // 2. Apply bounded correlated tangential speed noise (preserves monotonicity & exact endpoints!)
  if (rng && noiseSpeedRatio > 0) {
    const ouSpeed = generateOuNoiseSeries(res, dtMs, noiseTauMs, noiseSpeedRatio, rng);
    const noisyDist = [0];
    for (let i = 1; i <= res; i += 1) {
      const baseDs = Math.max(0, sSamples[i] - sSamples[i - 1]);
      const tMid = (i - 0.5) / res;
      const w = Math.pow(Math.sin(Math.PI * tMid), winPow);
      const factor = Math.max(0.2, 1 + Math.max(-noiseSpeedRatio, Math.min(noiseSpeedRatio, ouSpeed[i - 1])) * w);
      noisyDist.push(noisyDist[i - 1] + baseDs * factor);
    }
    const tot = noisyDist[res];
    if (tot > 1e-12) {
      sSamples = noisyDist.map((d) => d / tot);
      sSamples[0] = 0;
      sSamples[res] = 1;
    }
  }

  // 3. Arc-length sample centerline
  const sampleAtArc = (targetDist) => {
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] < targetDist) lo = mid + 1;
      else hi = mid;
    }
    const idx = Math.max(1, lo);
    const d0 = cumLen[idx - 1];
    const d1 = cumLen[idx];
    const frac = d1 - d0 > 1e-9 ? (targetDist - d0) / (d1 - d0) : 0;
    return [
      dense[idx - 1][0] + (dense[idx][0] - dense[idx - 1][0]) * frac,
      dense[idx - 1][1] + (dense[idx][1] - dense[idx - 1][1]) * frac,
    ];
  };

  const basePts = sSamples.map((s) => sampleAtArc(s * totalLen));

  // 4. Deterministic lateral formula (V01-06) + bounded OU lateral noise (INV-11)
  let detLatVals = null;
  const endTol = bounds.endpointTolerance ?? 1e-6;
  const cap = bounds.maxCurvatureLateralProduct ?? 0.85;
  if (lateral_formula !== null && lateral_formula !== undefined) {
    const latFn = compileFormula(lateral_formula, motionSpec);
    const maxLat = motionSpec.maxLateralPx || 2000;
    detLatVals = [];
    for (let i = 0; i <= res; i += 1) {
      const v = latFn(i / res);
      if (!Number.isFinite(v) || Math.abs(v) > maxLat) {
        throw new Error(`lateral_formula 超出 [-${maxLat}, ${maxLat}] 像素安全范围`);
      }
      detLatVals.push(v);
    }
    if (bounds.requireEndpointZeroLateral !== false) {
      if (Math.abs(detLatVals[0]) > endTol || Math.abs(detLatVals[res]) > endTol) {
        throw new Error("V01-06 防护：lateral_formula 必须满足端点零偏移 L(0)=0 且 L(1)=0（例如 20*sin(pi*t)）");
      }
    }
  }

  const ouLatRaw = rng && noiseLatPx > 0 ? generateOuNoiseSeries(res + 1, dtMs, noiseTauMs, noiseLatPx, rng) : null;
  let maxKappaL = 0;
  let noiseSqSum = 0;
  let maxAppliedNoisePx = 0;
  const finalPts = [];

  for (let i = 0; i <= res; i += 1) {
    const prev = basePts[Math.max(0, i - 1)];
    const curr = basePts[i];
    const next = basePts[Math.min(res, i + 1)];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const tLen = Math.hypot(tx, ty);
    const nx = tLen > 1e-9 ? -ty / tLen : 0;
    const ny = tLen > 1e-9 ? tx / tLen : 0;

    // Discrete curvature κ for cusp protection
    let kappa = 0;
    if (i > 0 && i < res) {
      const ax = curr[0] - prev[0];
      const ay = curr[1] - prev[1];
      const bx = next[0] - curr[0];
      const by = next[1] - curr[1];
      const aLen = Math.hypot(ax, ay);
      const bLen = Math.hypot(bx, by);
      const cLen = Math.hypot(next[0] - prev[0], next[1] - prev[1]);
      if (aLen > 1e-6 && bLen > 1e-6 && cLen > 1e-6) {
        kappa = (2 * Math.abs(ax * by - ay * bx)) / (aLen * bLen * cLen);
      }
    }

    const detL = detLatVals ? detLatVals[i] : 0;
    if (detLatVals) {
      const kl = Math.abs(kappa * detL);
      if (kl > maxKappaL) maxKappaL = kl;
      if (kl >= cap) {
        throw new Error(`V01-06 防护：路径局部曲率与法向偏移乘积 |κL|=${kl.toFixed(3)} >= ${cap}，可能引发自交尖点`);
      }
    }

    // Windowed & curvature-safe OU spatial noise (strictly 0 at t=0 and t=1!)
    let noiseL = 0;
    if (ouLatRaw && i > 0 && i < res) {
      const t = i / res;
      const w = Math.pow(Math.sin(Math.PI * t), winPow);
      let raw = Math.max(-noiseLatPx, Math.min(noiseLatPx, ouLatRaw[i])) * w;
      // Attenuate noise near sharp bends so noise never causes a Frenet cusp
      if (kappa > 1e-6) {
        const safeRoom = Math.max(0, (cap * 0.9) / kappa - Math.abs(detL));
        raw = Math.max(-safeRoom, Math.min(safeRoom, raw));
      }
      noiseL = raw;
      noiseSqSum += noiseL * noiseL;
      maxAppliedNoisePx = Math.max(maxAppliedNoisePx, Math.abs(noiseL));
    }

    const totalL = detL + noiseL;
    finalPts.push([curr[0] + nx * totalL, curr[1] + ny * totalL]);
  }

  // Exact endpoint pinning (INV-11 zero endpoint miss!)
  finalPts[0] = [startPt[0], startPt[1]];
  finalPts[res] = [endPt[0], endPt[1]];

  // Build timestamped frames & explainable kinematics telemetry (speed, accel, jerk)
  const frames = [];
  const dtSec = Math.max(1e-4, dtMs / 1000);
  const speeds = [];
  for (let i = 0; i <= res; i += 1) {
    const tMs = tOffset + Math.round((durationMs * i) / res);
    const rx = Math.round(finalPts[i][0]);
    const ry = Math.round(finalPts[i][1]);
    frames.push({ t_ms: tMs, x: rx, y: ry });
    if (i > 0) {
      const stepDist = Math.hypot(finalPts[i][0] - finalPts[i - 1][0], finalPts[i][1] - finalPts[i - 1][1]);
      speeds.push(stepDist / dtSec);
    }
  }

  const accels = [];
  for (let i = 1; i < speeds.length; i += 1) {
    accels.push((speeds[i] - speeds[i - 1]) / dtSec);
  }
  const jerks = [];
  for (let i = 1; i < accels.length; i += 1) {
    jerks.push((accels[i] - accels[i - 1]) / dtSec);
  }

  const peakSpeed = speeds.length ? Math.max(...speeds) : 0;
  const peakAccel = accels.length ? Math.max(...accels.map(Math.abs)) : 0;
  const peakJerk = jerks.length ? Math.max(...jerks.map(Math.abs)) : 0;
  const noiseRms = res > 1 ? Math.sqrt(noiseSqSum / (res - 1)) : 0;
  const endpointErrorPx = Math.hypot(
    frames[res].x - Math.round(endPt[0]),
    frames[res].y - Math.round(endPt[1])
  );

  return {
    frames,
    waypoints: frames.map((f) => [f.x, f.y]),
    arcLengthPx: Number(totalLen.toFixed(2)),
    durationMs,
    maxCurvatureLateral: Number(maxKappaL.toFixed(4)),
    kinematics: {
      seed: rng ? rng.seed : null,
      sampleCount: frames.length,
      peakSpeedPxPerSec: Number(peakSpeed.toFixed(1)),
      peakAccelPxPerSec2: Number(peakAccel.toFixed(1)),
      peakJerkPxPerSec3: Number(peakJerk.toFixed(1)),
      noiseRmsPx: Number(noiseRms.toFixed(3)),
      maxAppliedNoisePx: Number(maxAppliedNoisePx.toFixed(3)),
      endpointErrorPx,
    },
  };
}
