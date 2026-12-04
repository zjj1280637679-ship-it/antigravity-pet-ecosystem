#!/usr/bin/env node
/**
 * Ground-Truth OS Receiver Telemetry Analyzer for antigravity-computer-control Benchmark Suite.
 * Reads real WM_* event telemetry captured by cua-bench-arena.exe and computes M1..M10 KPIs.
 */

import fs from "node:fs";

const telemetryPath = process.argv[2];
if (!telemetryPath || !fs.existsSync(telemetryPath)) {
  console.error("Usage: node analyze-benchmark.mjs <bench-telemetry.json>");
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(telemetryPath, "utf8").replace(/^\uFEFF/, ""));
const origin = raw.canvasScreenOrigin;

// Group mouse events by stroke id
const byStroke = new Map();
for (const ev of raw.mouseEvents || []) {
  if (!ev.stroke) continue;
  if (!byStroke.has(ev.stroke)) byStroke.set(ev.stroke, []);
  byStroke.get(ev.stroke).push(ev);
}

function analyzeHorizontalStroke(events, expectedStartCanvas, expectedEndCanvas, label) {
  const pts = events.filter((e) => e.type === "down" || e.type === "move" || e.type === "up");
  if (pts.length < 3) return { label, sampleCount: pts.length, insufficient: true };
  const t0 = pts[0].t_ms;
  const tEnd = pts[pts.length - 1].t_ms;
  const durationMs = tEnd - t0;

  const first = pts[0];
  const last = pts[pts.length - 1];
  const startErrPx = Math.hypot(first.x - expectedStartCanvas[0], first.y - expectedStartCanvas[1]);
  const endErrPx = Math.hypot(last.x - expectedEndCanvas[0], last.y - expectedEndCanvas[1]);

  // Velocity profile (smoothed over consecutive distinct timestamps)
  const speeds = [];
  const normTimes = [];
  for (let i = 1; i < pts.length; i += 1) {
    const dt = pts[i].t_ms - pts[i - 1].t_ms;
    if (dt <= 0) continue;
    const dist = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    speeds.push((dist / dt) * 1000);
    normTimes.push(((pts[i].t_ms + pts[i - 1].t_ms) * 0.5 - t0) / Math.max(1, durationMs));
  }
  const meanSpeed = speeds.length ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;
  const speedStd = speeds.length
    ? Math.sqrt(speeds.reduce((a, v) => a + (v - meanSpeed) ** 2, 0) / speeds.length)
    : 0;
  const speedCv = meanSpeed > 1e-6 ? speedStd / meanSpeed : 0;
  let peakIdx = 0;
  for (let i = 1; i < speeds.length; i += 1) {
    if (speeds[i] > speeds[peakIdx]) peakIdx = i;
  }
  const peakSpeed = speeds[peakIdx] || 0;
  const tPeak = normTimes[peakIdx] ?? 0;

  // Lateral deviations from horizontal centerline y = expectedStartCanvas[1]
  const yRef = expectedStartCanvas[1];
  const devs = pts.map((p) => p.y - yRef);
  const rms = Math.sqrt(devs.reduce((a, d) => a + d * d, 0) / devs.length);
  const maxDev = Math.max(...devs.map(Math.abs));

  // Lag-1 autocorrelation of lateral deviations (smooth OU noise >> 0.5 vs white noise ~ 0)
  const meanD = devs.reduce((a, b) => a + b, 0) / devs.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < devs.length; i += 1) {
    den += (devs[i] - meanD) ** 2;
    if (i > 0) num += (devs[i] - meanD) * (devs[i - 1] - meanD);
  }
  const lag1Rho = den > 1e-9 ? num / den : 0;

  return {
    label,
    sampleCount: pts.length,
    durationMs,
    startPoint: [first.x, first.y],
    endPoint: [last.x, last.y],
    startErrPx: Number(startErrPx.toFixed(2)),
    endErrPx: Number(endErrPx.toFixed(2)),
    meanSpeedPxS: Number(meanSpeed.toFixed(1)),
    peakSpeedPxS: Number(peakSpeed.toFixed(1)),
    speedCv: Number(speedCv.toFixed(3)),
    tPeak: Number(tPeak.toFixed(3)),
    lateralRmsPx: Number(rms.toFixed(3)),
    maxLateralDevPx: Number(maxDev.toFixed(2)),
    lag1Autocorr: Number(lag1Rho.toFixed(3)),
    devs,
    pts,
  };
}

// Identify our 4 benchmark strokes (start near canvas x=60, end near canvas x=580)
const benchStrokes = [];
for (const [sid, evs] of byStroke.entries()) {
  const first = evs[0];
  const last = evs[evs.length - 1];
  if (Math.abs(first.x - 60) <= 5 && Math.abs(last.x - 580) <= 5) {
    benchStrokes.push({ sid, evs });
  }
}

const strokeReports = [];
const expectedRows = [
  { label: "TC03_MINJERK", y: 80 },
  { label: "TC04_BALLISTIC_FITTS", y: 160 },
  { label: "TC06_OU_NOISE_RUN1", y: 240 },
  { label: "TC06_OU_NOISE_RUN2", y: 240 },
];
for (let i = 0; i < Math.min(benchStrokes.length, expectedRows.length); i += 1) {
  const row = expectedRows[i];
  const rep = analyzeHorizontalStroke(benchStrokes[i].evs, [60, row.y], [580, row.y], row.label);
  strokeReports.push(rep);
}

// Compute seed reproducibility RMS difference between TC06 Run1 & Run2 interpolated along x
let seedReproRmsPx = null;
if (strokeReports.length >= 4) {
  const r1 = strokeReports[2];
  const r2 = strokeReports[3];
  const sampleYAtX = (pts, xTarget) => {
    for (let i = 1; i < pts.length; i += 1) {
      if ((pts[i - 1].x <= xTarget && pts[i].x >= xTarget) || (pts[i - 1].x >= xTarget && pts[i].x <= xTarget)) {
        const dx = pts[i].x - pts[i - 1].x;
        const frac = Math.abs(dx) > 1e-6 ? (xTarget - pts[i - 1].x) / dx : 0;
        return pts[i - 1].y + (pts[i].y - pts[i - 1].y) * frac;
      }
    }
    return null;
  };
  let sq = 0;
  let n = 0;
  for (let x = 70; x <= 570; x += 5) {
    const y1 = sampleYAtX(r1.pts, x);
    const y2 = sampleYAtX(r2.pts, x);
    if (y1 !== null && y2 !== null) {
      sq += (y1 - y2) ** 2;
      n += 1;
    }
  }
  if (n > 0) seedReproRmsPx = Number(Math.sqrt(sq / n).toFixed(3));
}

// Click dwell analysis (find click near 85ms)
const clickDwells = raw.clickDwellsMs || [];
const targetDwell85 = clickDwells.find((d) => d >= 50 && d <= 130) ?? null;

// Wheel inertia analysis
const wheelEvs = raw.wheelEvents || [];
const wheelTotalDelta = wheelEvs.reduce((a, e) => a + e.delta, 0);
const wheelSpanMs = wheelEvs.length >= 2 ? wheelEvs[wheelEvs.length - 1].t_ms - wheelEvs[0].t_ms : 0;

// Typing cadence analysis
const keyEvs = (raw.keyEvents || []).filter((e) => e.ch && e.ch.charCodeAt(0) >= 32);
const keyIntervals = [];
for (let i = 1; i < keyEvs.length; i += 1) {
  keyIntervals.push(keyEvs[i].t_ms - keyEvs[i - 1].t_ms);
}
const keyMean = keyIntervals.length ? keyIntervals.reduce((a, b) => a + b, 0) / keyIntervals.length : 0;
const keyStd = keyIntervals.length
  ? Math.sqrt(keyIntervals.reduce((a, v) => a + (v - keyMean) ** 2, 0) / keyIntervals.length)
  : 0;

const summary = {
  arenaState: {
    canvasScreenOrigin: origin,
    inputBoxText: raw.inputBoxText,
    flagChecked: raw.flagChecked,
    triggerCount: raw.triggerCount,
    deleteCount: raw.deleteCount,
    totalMouseDown: raw.mouseDownCount,
    totalMouseUp: raw.mouseUpCount,
    totalMouseSamples: (raw.mouseEvents || []).length,
  },
  strokes: strokeReports.map(({ devs, pts, ...rest }) => rest),
  seedReproRmsPx,
  clickDwellsMs: clickDwells,
  measuredDwellNear85Ms: targetDwell85,
  wheelInertia: {
    tickCount: wheelEvs.length,
    totalDelta: wheelTotalDelta,
    spanMs: wheelSpanMs,
    deltas: wheelEvs.map((e) => e.delta),
    timestampsMs: wheelEvs.map((e) => e.t_ms - (wheelEvs[0]?.t_ms || 0)),
  },
  typingCadence: {
    receivedText: raw.inputBoxText,
    printableKeyEvents: keyEvs.length,
    meanIntervalMs: Number(keyMean.toFixed(1)),
    stdIntervalMs: Number(keyStd.toFixed(1)),
    minIntervalMs: keyIntervals.length ? Math.min(...keyIntervals) : 0,
    maxIntervalMs: keyIntervals.length ? Math.max(...keyIntervals) : 0,
    intervalsMs: keyIntervals,
  },
};

console.log(JSON.stringify(summary, null, 2));
