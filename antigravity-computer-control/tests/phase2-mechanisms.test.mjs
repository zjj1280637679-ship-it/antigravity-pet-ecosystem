import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../kernel/spec-loader.mjs";
import { createComputerControlRuntime } from "../server/mcp-server.mjs";
import { TelemetryBus } from "../server/telemetry-bus.mjs";
import { requestYieldDecision } from "../server/yield-prompt-client.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agy-cua-p2-${prefix}-`));
}

test("P2-1a & P2-1c & P2-1d: Rust priority-merging preempt latch, unified InputBatchTx rollback, and hold-journal crash recovery", () => {
  const out = execFileSync("cargo", ["test", "--", "--nocapture"], {
    cwd: path.join(REPO_ROOT, "daemon-rs"),
    encoding: "utf8",
    timeout: 60000,
  });
  assert.match(out, /double_esc_during_active_exec_upgrades_to_kill_switch \.\.\. ok/);
  assert.match(out, /ctrl_shift_esc_during_active_exec_triggers_kill_switch_immediately \.\.\. ok/);
  assert.match(out, /priority_merge_strictly_monotonic_other_to_human_to_kill \.\.\. ok/);
  assert.match(out, /execute_ops_mid_batch_foreground_mismatch_rolls_back_mouse_down_and_key_down \.\.\. ok/);
  assert.match(out, /hold_journal_persists_across_simulated_crash_and_new_engine_recovers_and_clears \.\.\. ok/);
  assert.match(out, /partial_emergency_release_retains_unreleased_ownership_in_memory_and_journal \.\.\. ok/);
});

test("P2-1b: Human preempt immediately cancels desktop_input without auto-replay or focus stealing", async () => {
  let timelineAttempts = 0;
  let prompterInvoked = false;
  const rpcs = [];
  const mockDaemon = {
    dryRun: false,
    async request(method) {
      rpcs.push(method);
      if (method === "get_status") return { ok: true, preempted: false, mirror: { held_buttons: [], held_modifiers: [] } };
      if (method === "run_timeline") {
        timelineAttempts += 1;
        throw new Error("HUMAN_PREEMPT: PHYSICAL_MOUSE_MOVE_PREEMPT");
      }
      if (method === "emergency_release") {
        return { ok: true, released: 0, allReleased: true, remainingButtons: [], remainingModifiers: [], mirror: { held_buttons: [], held_modifiers: [] } };
      }
      return { ok: true };
    },
    async close() {},
  };

  const rt = createComputerControlRuntime({
    daemon: mockDaemon,
    maskUrls: "none",
    yieldPrompter: async () => {
      prompterInvoked = true;
      return { decision: "auto_retry", source: "quiet_timeout", waitedMs: 10 };
    },
  });
  try {
    const res = await rt.callTool("desktop_input", {
      action: "timeline",
      events: [{ type: "move_path", points: [[10, 10], [80, 80]], duration_ms: 50 }],
    });
    assert.equal(res.data.ok, false);
    assert.equal(res.data.cancelled, true);
    assert.equal(res.data.preempted, true);
    assert.equal(res.data.outcome, "HUMAN_PREEMPT_CANCELLED");
    assert.equal(timelineAttempts, 1, "Must NEVER replay after human preempt");
    assert.equal(prompterInvoked, false, "Must NEVER block waiting for quiet-window retry");
    assert.ok(!rpcs.includes("clear_preempt"), "Must NOT auto-clear preempt");
    assert.ok(!rpcs.includes("activate_window"), "Must NOT steal focus back");
  } finally {
    await rt.shutdown();
  }
});

test("P2-1c: JS latch NEVER optimistically clears when Rust emergency_release fails or leaves residual holds", async () => {
  let rejectLeftLift = true;
  const receivedOps = [];
  const mockDaemon = {
    dryRun: true,
    async request(method, params = {}) {
      if (method === "send_input_ops") return { ok: true, sent: (params.ops || []).length };
      if (method === "emergency_release") {
        receivedOps.push(params.ops || []);
        if (rejectLeftLift) {
          return {
            ok: true,
            released: 0,
            allReleased: false,
            remainingButtons: ["left"],
            remainingModifiers: [],
            mirror: { held_buttons: ["left"], held_modifiers: [] },
          };
        }
        return {
          ok: true,
          released: 1,
          allReleased: true,
          remainingButtons: [],
          remainingModifiers: [],
          mirror: { held_buttons: [], held_modifiers: [] },
        };
      }
      if (method === "clear_preempt") return { ok: true, preempted: false, allReleased: true };
      return { ok: true };
    },
    async close() {},
  };

  const rt = createComputerControlRuntime({ daemon: mockDaemon, maskUrls: "none" });
  try {
    await rt.callTool("desktop_input", { action: "pointer_press", button: "left" });
    assert.deepEqual(rt.fsm.latch.snapshot().heldButtons, ["left"]);

    // 1. Kill-switch when OS rejects mouse_up("left") MUST retain ownership & pendingReleaseRetry=true!
    const ks = await rt.callTool("desktop_session", { action: "kill_switch", reason: "test_uipi" });
    assert.equal(ks.data.ok, false);
    assert.equal(ks.data.allReleased, false);
    assert.deepEqual(ks.data.remainingButtons, ["left"]);
    assert.deepEqual(rt.fsm.latch.snapshot().heldButtons, ["left"]);
    assert.equal(rt.fsm.latch.snapshot().pendingReleaseRetry, true);
    assert.ok(receivedOps[0].some((o) => o.op === "mouse_up" && o.button === "left"));

    // 2. Resume MUST fail while OS still holds left button
    await assert.rejects(() => rt.callTool("desktop_session", { action: "resume" }), /未完成释放/);

    // 3. Once OS lift succeeds, resume retries release, receives authoritative receipt, and succeeds!
    rejectLeftLift = false;
    const res = await rt.callTool("desktop_session", { action: "resume" });
    assert.equal(res.data.ok, true);
    assert.deepEqual(rt.fsm.latch.snapshot().heldButtons, []);
    assert.equal(rt.fsm.latch.snapshot().pendingReleaseRetry, false);
  } finally {
    await rt.shutdown();
  }
});

test("P2-2: TelemetryBus LOOPBACK-AUTH v2 (runtime.json discovery, X-SFX/X-DPET tokens, 401 refresh retry, dwmFlushed check, >=1000ms timeout)", async () => {
  const tmpAppData = makeTempDir("appdata");
  const sfxDir = path.join(tmpAppData, "antigravity-stage-fx");
  const dpetDir = path.join(tmpAppData, "antigravity-desktop-pet");
  fs.mkdirSync(sfxDir, { recursive: true });
  fs.mkdirSync(dpetDir, { recursive: true });

  let sfxToken = "sfx_tok_v1_old";
  const dpetToken = "dpet_tok_v1";
  let sfxMode = "ok"; // "ok" | "no_dwm_flush"
  const sfxLog = [];
  const dpetLog = [];

  const makeAuthMaskServer = (headerName, getToken, getMode, logArr) =>
    http.createServer((req, res) => {
      const provided = req.headers[headerName.toLowerCase()];
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        logArr.push({ url: req.url, providedToken: provided || null, body });
        if (provided !== getToken()) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "unauthorized_token" }));
          return;
        }
        if (getMode() === "no_dwm_flush" && body.action === "begin") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, acked: true })); // intentionally missing dwmFlushed!
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, acked: true, dwmFlushed: true }));
      });
    });

  const sfxSrv = makeAuthMaskServer("X-SFX-Token", () => sfxToken, () => sfxMode, sfxLog);
  const dpetSrv = makeAuthMaskServer("X-DPET-Token", () => dpetToken, () => "ok", dpetLog);
  await new Promise((r) => sfxSrv.listen(0, "127.0.0.1", r));
  await new Promise((r) => dpetSrv.listen(0, "127.0.0.1", r));
  const sfxPort = sfxSrv.address().port;
  const dpetPort = dpetSrv.address().port;

  try {
    // Write isolated runtime.json files on ephemeral non-default ports
    fs.writeFileSync(
      path.join(sfxDir, "runtime.json"),
      JSON.stringify({ pid: process.pid, port: sfxPort, token: sfxToken, startedAt: new Date().toISOString() })
    );
    fs.writeFileSync(
      path.join(dpetDir, "runtime.json"),
      JSON.stringify({ pid: process.pid, port: dpetPort, token: dpetToken, startedAt: new Date().toISOString() })
    );

    const bus = new TelemetryBus({ appDataDir: tmpAppData });
    // Default timeout MUST be >= 1000ms
    assert.ok(bus.maskTimeoutMs >= 1000, `Expected maskTimeoutMs >= 1000, got ${bus.maskTimeoutMs}`);

    // 1. Discovers non-default ports + sends X-SFX-Token & X-DPET-Token + both action & phase
    const ack1 = await bus.requestOverlayMaskAll({ token: "msk_1", label: "test_discovery" });
    assert.equal(ack1.acked, true);
    assert.equal(sfxLog.length, 1);
    assert.equal(dpetLog.length, 1);
    assert.equal(sfxLog[0].providedToken, sfxToken);
    assert.equal(dpetLog[0].providedToken, dpetToken);
    assert.equal(sfxLog[0].body.action, "begin");
    assert.equal(sfxLog[0].body.phase, "mask_start");
    await bus.releaseOverlayMaskAll({ token: "msk_1", endpoints: ack1.activeTargets });
    assert.equal(sfxLog[1].body.action, "end");
    assert.equal(sfxLog[1].body.phase, "mask_end");
    assert.equal(sfxLog[1].providedToken, sfxToken);

    // 2. Peer rotates token -> initial cached/stale request gets 401 -> re-reads runtime.json and retries once!
    const staleTarget = {
      url: `http://127.0.0.1:${sfxPort}/api/capture-mask`,
      serviceDesc: { service: "stage-fx", dirName: "antigravity-stage-fx", defaultPort: 19520, path: "/api/capture-mask", tokenHeader: "X-SFX-Token" },
      tokenHeader: "X-SFX-Token",
      token: sfxToken,
      runtimeFound: true,
    };
    sfxToken = "sfx_tok_v2_rotated";
    fs.writeFileSync(
      path.join(sfxDir, "runtime.json"),
      JSON.stringify({ pid: process.pid, port: sfxPort, token: sfxToken, startedAt: new Date().toISOString() })
    );
    const retryRes = await bus._postMaskEndpoint(
      staleTarget,
      { action: "begin", phase: "mask_start", token: "msk_2", ttlMs: 3000 },
      1200
    );
    assert.equal(retryRes.acked, true, `Expected 401 refresh retry to succeed, got ${JSON.stringify(retryRes)}`);
    assert.equal(sfxLog[sfxLog.length - 2].providedToken, "sfx_tok_v1_old");
    assert.equal(sfxLog[sfxLog.length - 1].providedToken, "sfx_tok_v2_rotated");

    // 3. Missing dwmFlushed MUST fail closed (MASK_DWM_NOT_FLUSHED)!
    sfxMode = "no_dwm_flush";
    const unflushed = await bus.requestOverlayMaskAll({ token: "msk_3", label: "test_unflushed" });
    assert.equal(unflushed.acked, false);
    assert.equal(unflushed.reason, "MASK_DWM_NOT_FLUSHED");

    // 4. Missing runtime.json does NOT crash
    const emptyAppData = makeTempDir("empty-appdata");
    const busMissing = new TelemetryBus({ appDataDir: emptyAppData });
    assert.equal(busMissing.getMaskEndpoints().length, 2);
    fs.rmSync(emptyAppData, { recursive: true, force: true });
  } finally {
    sfxSrv.closeAllConnections?.();
    dpetSrv.closeAllConnections?.();
    await new Promise((r) => sfxSrv.close(r));
    await new Promise((r) => dpetSrv.close(r));
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

test("P2-2b: yield-prompt-client discovers stage-fx port & X-SFX-Token from runtime.json and retries on 401", async () => {
  const tmpAppData = makeTempDir("yield-appdata");
  const sfxDir = path.join(tmpAppData, "antigravity-stage-fx");
  fs.mkdirSync(sfxDir, { recursive: true });

  let expectedToken = "yield_tok_v2";
  let seenTokens = [];
  const srv = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/yield-prompt" && req.method === "POST") {
      const tok = req.headers["x-sfx-token"] || null;
      seenTokens.push(tok);
      if (tok !== expectedToken) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized_token" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, decision: "cancel", source: "user_click", waitedMs: 50 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;

  try {
    fs.writeFileSync(
      path.join(sfxDir, "runtime.json"),
      JSON.stringify({ pid: process.pid, port, token: expectedToken, startedAt: new Date().toISOString() })
    );

    // Pass an outdated explicit token so first POST gets 401 and client MUST re-read runtime.json and retry!
    const res = await requestYieldDecision({
      appDataDir: tmpAppData,
      token: "yield_tok_stale",
      quietWaitMs: 500,
      maxTotalWaitMs: 2000,
    });
    assert.equal(res.decision, "cancel");
    assert.equal(res.transport, "http_island");
    assert.deepEqual(seenTokens, ["yield_tok_stale", "yield_tok_v2"]);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

test("P2-3: BUILD-ID exposure (buildId/startedAt/stale) & idle cua-engine.exe restart on binary change", async () => {
  const tmpDir = makeTempDir("buildid");
  const buildInfoPath = path.join(tmpDir, "build-info.json");
  const engineSrc = path.join(REPO_ROOT, "bin", "cua-engine.exe");
  const engineCopy = path.join(tmpDir, "cua-engine.exe");
  const journalPath = path.join(tmpDir, "hold-journal.json");

  try {
    // 1. Missing build-info.json -> buildId="dev", stale=false
    const rtDev = createComputerControlRuntime({
      dryRun: true,
      maskUrls: "none",
      buildInfoPath,
      buildCheckIntervalMs: 0,
    });
    const stDev = await rtDev.callTool("desktop_session", { action: "status" });
    assert.equal(stDev.data.buildId, "dev");
    assert.equal(stDev.data.stale, false);
    assert.ok(typeof stDev.data.startedAt === "string" && stDev.data.startedAt.length > 10);
    await rtDev.shutdown();

    // 2. Present build-info.json -> detects stale:true after disk update!
    fs.writeFileSync(
      buildInfoPath,
      JSON.stringify({ plugin: "computer-control", version: "0.1.0", buildId: "sha256_v1", builtAt: new Date().toISOString() })
    );
    const rtLive = createComputerControlRuntime({
      dryRun: true,
      maskUrls: "none",
      buildInfoPath,
      buildCheckIntervalMs: 0,
    });
    const probe1 = await rtLive.callTool("desktop_session", { action: "probe" });
    assert.equal(probe1.data.buildId, "sha256_v1");
    assert.equal(probe1.data.stale, false);
    assert.equal(probe1.data.probe.buildId, "sha256_v1");
    assert.equal(probe1.data.probe.stale, false);

    // Update build-info.json with new buildId & bumped mtime
    const futureTime = new Date(Date.now() + 5000);
    fs.writeFileSync(
      buildInfoPath,
      JSON.stringify({ plugin: "computer-control", version: "0.1.0", buildId: "sha256_v2", builtAt: futureTime.toISOString() })
    );
    fs.utimesSync(buildInfoPath, futureTime, futureTime);

    const probe2 = await rtLive.callTool("desktop_session", { action: "probe" });
    assert.equal(probe2.data.buildId, "sha256_v1");
    assert.equal(probe2.data.diskBuildId, "sha256_v2");
    assert.equal(probe2.data.stale, true);
    assert.equal(probe2.data.probe.stale, true);
    await rtLive.shutdown();

    // 3. Real cua-engine.exe binary mtime change triggers idle restart (zero desktop input!)
    if (fs.existsSync(engineSrc)) {
      fs.copyFileSync(engineSrc, engineCopy);
      const rtBin = createComputerControlRuntime({
        dryRun: false,
        binaryPath: engineCopy,
        journalPath,
        buildInfoPath,
        maskUrls: "none",
        buildCheckIntervalMs: 0,
      });
      try {
        const s1 = await rtBin.callTool("desktop_session", { action: "status" });
        const pid1 = s1.data.daemon.pid;
        assert.ok(pid1 > 0, "Expected running cua-engine.exe pid");
        assert.equal(s1.data.daemon.hookActive, true, "Hardware hook must be ready before first RPC");

        // Simulate binary upgrade by bumping binary mtime
        const tNext = new Date(Date.now() + 10000);
        fs.utimesSync(engineCopy, tNext, tNext);

        // Next idle check restarts cua-engine.exe seamlessly
        rtBin.checkBuildStaleness();
        const restarted = await rtBin.maybeRestartDaemonIfIdle();
        assert.equal(restarted, true, "Expected cua-engine.exe to restart at idle when binary changed");

        const s2 = await rtBin.callTool("desktop_session", { action: "status" });
        const pid2 = s2.data.daemon.pid;
        assert.notEqual(pid2, pid1, "Expected new cua-engine.exe PID after idle restart");
        assert.equal(s2.data.daemonRestartCount, 1);
      } finally {
        await rtBin.shutdown();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
