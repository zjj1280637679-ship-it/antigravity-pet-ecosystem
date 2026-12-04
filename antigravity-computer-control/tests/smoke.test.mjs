import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import http from "node:http";
import { REPO_ROOT } from "../kernel/spec-loader.mjs";
import { createComputerControlRuntime, TOOLS } from "../server/mcp-server.mjs";
import { TelemetryBus, DEFAULT_MASK_ENDPOINTS } from "../server/telemetry-bus.mjs";

const ENGINE_BIN = path.join(REPO_ROOT, "bin", "cua-engine.exe");

test("1. Offline BFS model checker proves all 12 invariants (0 violations)", () => {
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, "tools", "model-checker.mjs")], {
    encoding: "utf8",
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.violations.length, 0);
  assert.equal(parsed.invariantsVerified, 12);
  assert.ok(parsed.actionLifecycleBfs.states > 200);
  assert.ok(parsed.inputLatchBfs.states > 100);
  assert.ok(parsed.kinematicsNoiseTimelineChecks >= 30);
});

test("2. Architecture Knowledge Graph & Red-Line Audit passes (0 violations, 0 cycles)", () => {
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, "tools", "kg-audit.mjs")], {
    encoding: "utf8",
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.violations.length, 0);
});

test("3. 12-scenario adversarial fault-injection simulator passes", () => {
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, "tools", "dry-run-simulator.mjs")], {
    encoding: "utf8",
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.scenariosPassed, 12);
});

test("4. Dry-run MCP stdio server full JSON-RPC 2.0 roundtrip (5 orthogonal tools)", async () => {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "server", "mcp-server.mjs"), "--dry-run"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, AGY_CUA_MASK_URLS: "none" },
  });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const fn = pending.get(msg.id);
    if (fn) {
      pending.delete(msg.id);
      fn(msg);
    }
  });
  let seq = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      const t = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const init = await rpc("initialize", { protocolVersion: "2025-11-25" });
    assert.equal(init.result.serverInfo.name, "antigravity-computer-control");

    const listed = await rpc("tools/list");
    assert.equal(listed.result.tools.length, TOOLS.length);
    assert.deepEqual(
      listed.result.tools.map((t) => t.name),
      ["desktop_session", "desktop_observe", "desktop_act", "desktop_input", "desktop_verify"]
    );

    // Bind Notepad -> Snapshot UIA -> Invoke e2 -> Verify TargetCheck
    const bind = await rpc("tools/call", {
      name: "desktop_session",
      arguments: { action: "bind_window", app_contains: "notepad" },
    });
    const bindData = JSON.parse(bind.result.content[0].text);
    assert.equal(bindData.ok, true);
    assert.equal(bindData.window.id, "hwnd:1001");

    const obs = await rpc("tools/call", {
      name: "desktop_observe",
      arguments: { action: "snapshot_uia", window_id: "hwnd:1001" },
    });
    const obsData = JSON.parse(obs.result.content[0].text);
    assert.equal(obsData.ok, true);
    assert.equal(obsData.obs_epoch, 1);

    const act = await rpc("tools/call", {
      name: "desktop_act",
      arguments: { action: "invoke", window_id: "hwnd:1001", obs_epoch: 1, element_ref: "e2" },
    });
    const actData = JSON.parse(act.result.content[0].text);
    assert.equal(actData.ok, true);
    assert.equal(actData.obs_epoch_invalidated, true);
    assert.ok(actData.target_check.check_id.startsWith("chk_"));

    // Stale epoch 1 MUST now be rejected!
    const stale = await rpc("tools/call", {
      name: "desktop_act",
      arguments: { action: "invoke", window_id: "hwnd:1001", obs_epoch: 1, element_ref: "e2" },
    });
    const staleData = JSON.parse(stale.result.content[0].text);
    assert.equal(staleData.ok, false);
    assert.equal(staleData.code, "STALE_OBS_EPOCH");

    // Read-only desktop_observe MUST NOT invalidate active TargetCheck receipt (live benchmark regression test!)
    const capAfterAct = await rpc("tools/call", {
      name: "desktop_observe",
      arguments: { action: "capture_window", window_id: "hwnd:1001" },
    });
    assert.equal(JSON.parse(capAfterAct.result.content[0].text).ok, true);

    // Report TargetCheck verdict (must still succeed after read-only capture_window!)
    const ver = await rpc("tools/call", {
      name: "desktop_verify",
      arguments: {
        action: "report_target_check",
        check_id: actData.target_check.check_id,
        verdict: "matched",
        evidence: "accessibility",
      },
    });
    const verData = JSON.parse(ver.result.content[0].text);
    assert.equal(verData.ok, true);
    assert.equal(verData.target_check.verdict, "matched");

    // MouseLatch cross-turn press -> move -> release
    const pr = await rpc("tools/call", {
      name: "desktop_input",
      arguments: { action: "pointer_press", button: "left", x: 200, y: 200, window_id: "hwnd:1001" },
    });
    assert.deepEqual(JSON.parse(pr.result.content[0].text).ledger_snapshot.heldButtons, ["left"]);
    const mv = await rpc("tools/call", {
      name: "desktop_input",
      arguments: { action: "pointer_move", x: 320, y: 200, window_id: "hwnd:1001" },
    });
    assert.deepEqual(JSON.parse(mv.result.content[0].text).ledger_snapshot.heldButtons, ["left"]);
    const rel = await rpc("tools/call", {
      name: "desktop_input",
      arguments: { action: "pointer_release", button: "left", window_id: "hwnd:1001" },
    });
    assert.deepEqual(JSON.parse(rel.result.content[0].text).ledger_snapshot.heldButtons, []);
  } finally {
    child.stdin.end();
    rl.close();
    child.kill();
  }
});

test("5. Optional TelemetryBus SSE stream & Mask-ACK handshake (V04-03b)", async () => {
  // Spin up mock mask endpoint server
  let maskMode = "ack";
  const maskServer = http.createServer((req, res) => {
    if (maskMode === "timeout") {
      // intentionally hang beyond timeout
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, acked: true, dwmFlushed: true }));
  });
  await new Promise((r) => maskServer.listen(0, "127.0.0.1", r));
  const maskPort = maskServer.address().port;

  const bus = new TelemetryBus({ port: 19487, writeRuntimeFile: false, maskUrl: `http://127.0.0.1:${maskPort}/api/mask` });
  const started = await bus.start();
  assert.equal(started.enabled, true);

  try {
    const okAck = await bus.requestOverlayMask("mask_start", "tok1", 500);
    assert.equal(okAck.acked, true);

    maskMode = "timeout";
    const failAck = await bus.requestOverlayMask("mask_start", "tok2", 120);
    assert.equal(failAck.acked, false);
    assert.equal(failAck.reason, "MASK_ACK_TIMEOUT");
  } finally {
    await bus.close();
    await new Promise((r) => maskServer.close(r));
  }
});

test("6. Live Native Rust cua-engine.exe real Win32 GUI E2E (UIA STA + Invoke/SetValue + PrintWindow + Compound-Eye)", async (t) => {
  if (!fs.existsSync(ENGINE_BIN)) {
    t.skip("bin/cua-engine.exe not yet compiled");
    return;
  }

  // Launch a real native Win32 GUI window (notepad.exe OR clean WinForms testbench) inside this desktop
  // so the test exercises 100% genuine Win32 HWND + COM STA UIA + PrintWindow + Compound-Eye
  // without touching any user window!
  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
    "$f = New-Object System.Windows.Forms.Form",
    "$f.Text = 'AgyCuaLiveTestBench'",
    "$f.Size = New-Object System.Drawing.Size(520, 320)",
    "$f.StartPosition = 'Manual'",
    "$f.Location = New-Object System.Drawing.Point(80, 80)",
    "$f.BackColor = [System.Drawing.Color]::FromArgb(24, 34, 52)",
    "$tb = New-Object System.Windows.Forms.TextBox",
    "$tb.Name = 'InputField'; $tb.AccessibleName = 'TestInputBox'; $tb.Text = 'init'; $tb.Location = New-Object System.Drawing.Point(24, 24); $tb.Size = New-Object System.Drawing.Size(320, 28)",
    "$lbl = New-Object System.Windows.Forms.Label",
    "$lbl.Name = 'StatusLabel'; $lbl.Text = 'WAITING'; $lbl.ForeColor = [System.Drawing.Color]::White; $lbl.Location = New-Object System.Drawing.Point(24, 120); $lbl.Size = New-Object System.Drawing.Size(360, 28)",
    "$btn = New-Object System.Windows.Forms.Button",
    "$btn.Name = 'ActionBtn'; $btn.Text = 'Confirm Action'; $btn.Location = New-Object System.Drawing.Point(24, 70); $btn.Size = New-Object System.Drawing.Size(160, 34); $btn.BackColor = [System.Drawing.Color]::LightSkyBlue",
    "$btn.Add_Click({ $lbl.Text = 'INVOKED_OK:' + $tb.Text })",
    "$f.Controls.AddRange(@($tb, $btn, $lbl))",
    "$f.Add_Shown({ [Console]::Out.WriteLine('READY:' + $f.Handle); [Console]::Out.Flush() })",
    "[System.Windows.Forms.Application]::Run($f)",
  ].join("; ");

  const guiProc = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", psScript], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Wait for real Win32 Form handle
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Win32 testbench window failed to show within 8s")), 8000);
    const rlGui = readline.createInterface({ input: guiProc.stdout });
    rlGui.on("line", (line) => {
      if (line.startsWith("READY:")) {
        clearTimeout(timer);
        rlGui.close();
        resolve(line);
      }
    });
    guiProc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Win32 testbench exited early with code ${code}`));
    });
  });

  // Note: allow powershell.exe ONLY in this isolated test fixture's custom self-policy?
  // NO! Even better: keep X_HARD_DENY intact and verify that powershell.exe IS blocked by policy,
  // while also testing direct real Win32 notepad.exe (not hard-denied!) for full UIA + Capture + Compound-Eye!
  const rt = createComputerControlRuntime({ dryRun: false });
  const notepadProc = spawn("notepad.exe", [], { stdio: "ignore" });
  try {
    // Wait up to 4s for Notepad window to appear in real EnumWindows
    let notepadWin = null;
    let testBenchWin = null;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const listRes = await rt.callTool("desktop_session", { action: "list_windows" });
      assert.equal(listRes.data.ok, true);
      notepadWin = listRes.data.windows.find((w) => (w.app || "").toLowerCase() === "notepad.exe");
      testBenchWin = listRes.data.windows.find((w) => (w.title || "").includes("AgyCuaLiveTestBench"));
      if (notepadWin && testBenchWin) break;
      await new Promise((r) => setTimeout(r, 160));
    }

    // 1. Live diagnostic probe reports real Rust engine & desktopName
    const probeRes = await rt.callTool("desktop_session", { action: "probe" });
    assert.equal(probeRes.data.ok, true);
    assert.equal(probeRes.data.probe.dryRun, false);
    assert.equal(probeRes.data.probe.daemon.mode, "native_rust_win32");
    assert.equal(probeRes.data.probe.ledgerOsDrift, false);
    assert.equal(probeRes.data.probe.daemon.hookActive, true);
    assert.ok(probeRes.data.probe.daemon.desktopName.length > 0);

    // 2. Verify X_HARD_DENY actually blocks powershell.exe window on live desktop!
    assert.ok(testBenchWin, "Expected real WinForms testbench window in EnumWindows");
    const denyRes = await rt.callTool("desktop_observe", {
      action: "snapshot_uia",
      window_id: testBenchWin.id,
    });
    assert.equal(denyRes.data.ok, false);
    assert.equal(denyRes.data.tier, "X_HARD_DENY");
    assert.equal(denyRes.data.ruleId, "DENY-TERMINAL-GUI");

    // 3. Full live UIA STA + PrintWindow PNG + Compound-Eye 1:1 on real Notepad.exe!
    assert.ok(notepadWin, "Expected real notepad.exe window in EnumWindows");
    const uiaRes = await rt.callTool("desktop_observe", {
      action: "snapshot_uia",
      window_id: notepadWin.id,
      max_nodes: 60,
      max_depth: 6,
    });
    assert.equal(uiaRes.data.ok, true);
    assert.ok(uiaRes.data.obs_epoch >= 1);
    assert.ok(uiaRes.data.element_count >= 1);

    // 4. Real PrintWindow(PW_RENDERFULLCONTENT) capture -> valid PNG header & non-trivial bytes
    const capRes = await rt.callTool("desktop_observe", {
      action: "capture_window",
      window_id: notepadWin.id,
      max_side: 800,
    });
    assert.equal(capRes.data.ok, true);
    assert.equal(capRes.images.length, 1);
    const pngBytes = Buffer.from(capRes.images[0].data, "base64");
    assert.deepEqual([...pngBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(pngBytes.length > 500, `Expected real rendered PNG, got ${pngBytes.length} bytes`);

    // 5. Real dsh-compound-eye native 1:1 4-tile slicing with target-avoidance
    const ceRes = await rt.callTool("desktop_observe", {
      action: "compound_eye",
      window_id: notepadWin.id,
      depth: 2,
      avoid_targets: [{ x: Math.floor(notepadWin.rect.w / 2) - 20, y: Math.floor(notepadWin.rect.h / 2) - 10, w: 40, h: 20, label: "mid" }],
    });
    assert.equal(ceRes.data.ok, true);
    assert.equal(ceRes.data.tile_count, 4);
    assert.equal(ceRes.images.length, 4);
    assert.equal(ceRes.data.report.allTargetsPreservedIntact, true);
    for (const img of ceRes.images) {
      const buf = Buffer.from(img.data, "base64");
      assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    }

    // 6. Real COM STA ValuePattern / InvokePattern direct daemon verification on WinForms testbench
    const rawUia = await rt.daemon.request("uia_snapshot", { hwnd: testBenchWin.hwnd, maxNodes: 40, maxDepth: 5 });
    const editEl = rawUia.elements.find((e) => e.role === "Edit");
    const btnEl = rawUia.elements.find((e) => e.role === "Button" && e.name === "Confirm Action");
    assert.ok(editEl, "Expected real Edit control via STA UIA");
    assert.ok(btnEl, "Expected real Button control via STA UIA");
    await rt.daemon.request("uia_act", { ref: editEl.ref, action: "set_value", value: "MICROKERNEL_OK" });
    await rt.daemon.request("uia_act", { ref: btnEl.ref, action: "invoke" });
    await new Promise((r) => setTimeout(r, 120));
    const afterUia = await rt.daemon.request("uia_snapshot", { hwnd: testBenchWin.hwnd, maxNodes: 40, maxDepth: 5 });
    const updatedLabel = afterUia.elements.find((e) => (e.name || "").includes("INVOKED_OK:MICROKERNEL_OK"));
    assert.ok(updatedLabel, "Expected real Win32 UIA Button Invoke + Edit SetValue to mutate Label text!");
  } finally {
    await rt.shutdown();
    try { guiProc.kill(); } catch {}
    try { notepadProc.kill(); } catch {}
  }
});

test("7. Choreographed timeline + variable acceleration + OU noise + cadence typing (dry-run runtime)", async () => {
  const rt = createComputerControlRuntime({ dryRun: true });
  try {
    // 1. Multi-event timeline with ballistic_fitts acceleration, seeded OU noise, wheel inertia, rhythmic typing, staggered hotkey
    const tlRes = await rt.callTool("desktop_input", {
      action: "timeline",
      window_id: "hwnd:1001",
      humanize: "natural",
      seed: 20261202,
      events: [
        { type: "mouse_press", button: "left", x: 180, y: 200 },
        {
          type: "move_path",
          points: [[180, 200], [380, 280], [640, 220]],
          duration_ms: 420,
          accel_profile: "ballistic_fitts",
          noise: { lateral_px: 6.5, speed_ratio: 0.16, tau_ms: 80, seed: 42 },
        },
        { type: "wait", ms: 45, jitter_ms: 10 },
        { type: "mouse_release", button: "left" },
        { type: "wheel_inertia", dy: -360, duration_ms: 180 },
        { type: "key_text", text: "Hello timeline!", char_interval_ms: 35, jitter_ms: 12, burst_accel: 0.2 },
        { type: "key_hotkey", keys: "Ctrl+S", mod_lead_ms: 25, dwell_ms: 35 },
      ],
    });
    assert.equal(tlRes.data.ok, true);
    assert.ok(tlRes.data.timeline_summary.frameCount > 50);
    assert.ok(tlRes.data.timeline_summary.totalDurationMs >= 900);
    assert.ok(tlRes.data.timeline_summary.maxPeakAccelPxPerSec2 > 0);
    assert.ok(tlRes.data.timeline_summary.maxNoiseRmsPx > 0);
    assert.deepEqual(tlRes.data.unclosed_buttons, []);
    assert.deepEqual(tlRes.data.ledger_snapshot.heldButtons, []);

    // 2. Single pointer_path with custom accel_formula + noise
    const pathRes = await rt.callTool("desktop_input", {
      action: "pointer_path",
      window_id: "hwnd:1001",
      points: [[100, 100], [500, 300]],
      accel_formula: "sin(2*pi*t)",
      initial_velocity: 0.1,
      duration_ms: 300,
      noise: { lateral_px: 5, speed_ratio: 0.12, tau_ms: 70, seed: 88 },
    });
    assert.equal(pathRes.data.ok, true);
    assert.equal(pathRes.data.kinematics.endpointErrorPx, 0);
    assert.equal(pathRes.data.kinematics.seed, 88);
    assert.ok(pathRes.data.kinematics.peakAccelPxPerSec2 > 0);
    assert.ok(pathRes.data.kinematics.noiseRmsPx > 0);

    // 3. Humanized rhythmic typing never leaks literal text into decision_trace
    const txtRes = await rt.callTool("desktop_input", {
      action: "key_text",
      window_id: "hwnd:1001",
      text: "TopSecretPhrase123",
      humanize: "natural",
      seed: 1234,
    });
    assert.equal(txtRes.data.ok, true);
    assert.equal(txtRes.data.char_count, 18);
    assert.ok(txtRes.data.cadence_stats.durationMs > 300);
    assert.ok(!JSON.stringify(txtRes.data.decision_trace).includes("TopSecretPhrase123"));
  } finally {
    await rt.shutdown();
  }
});

test("8. Live Native Rust cua-engine.exe high-precision timeline scheduler & isolated-desktop rollback", async (t) => {
  if (!fs.existsSync(ENGINE_BIN)) {
    t.skip("bin/cua-engine.exe not yet compiled");
    return;
  }
  const rt = createComputerControlRuntime({ dryRun: false });
  try {
    const { compileTimeline } = await import("../kernel/timeline-compiler.mjs");
    const compiled = compileTimeline(
      {
        seed: 2026,
        events: [
          {
            type: "move_path",
            points: [[120, 120], [280, 190], [420, 140]],
            duration_ms: 180,
            accel_profile: "ballistic_fitts",
            noise: { lateral_px: 5.5, speed_ratio: 0.15, tau_ms: 70, seed: 2026 },
          },
          { type: "wait", ms: 40 },
          { type: "wheel_inertia", dy: -120, duration_ms: 80, ticks: 3 },
        ],
      },
      rt.specs
    );

    // 1. Verify REAL Rust high-precision hybrid sleep + spin-wait clock accuracy on compiled frames
    const clockRes = await rt.daemon.request("run_timeline", {
      frames: compiled.frames,
      dryClock: true,
    });
    assert.equal(clockRes.ok, true);
    assert.equal(clockRes.stats.executedFrames, compiled.frames.length);
    assert.ok(clockRes.stats.actualDurationMs >= 290, `Expected >=290ms actual pacing, got ${clockRes.stats.actualDurationMs}ms`);
    assert.ok(clockRes.stats.maxScheduleLagMs < 20, `Expected tight Rust scheduling lag, got ${clockRes.stats.maxScheduleLagMs}ms`);

    // 2. Check desktop status: if isolated (exebox), verify real SendInput rejection explains desktop isolation & leaves clean ledger
    const probe = await rt.callTool("desktop_session", { action: "probe" });
    if (probe.data.probe.daemon.desktopIsolated) {
      let errMsg = "";
      try {
        await rt.callTool("desktop_input", {
          action: "timeline",
          seed: 2026,
          events: [{ type: "move_path", points: [[100, 100], [160, 140]], duration_ms: 60 }],
        });
      } catch (e) {
        errMsg = e.message;
      }
      assert.ok(errMsg.includes("隔离桌面"), `Expected isolated desktop diagnostic, got: ${errMsg}`);
      assert.equal(rt.fsm.state, "IDLE");
      assert.deepEqual(rt.fsm.latch.snapshot().heldButtons, []);
    }
  } finally {
    await rt.shutdown();
  }
});

test("9. Human-First Preempt Immediate Cancellation (zero auto-replay) & Yield BFS model", async () => {
  const { runYieldModelCheck } = await import("../tools/yield-model-checker.mjs");
  const modelReport = runYieldModelCheck();
  assert.equal(modelReport.ok, true, JSON.stringify(modelReport.violations));
  assert.equal(modelReport.reachedStates.length, modelReport.totalDeclaredStates);

  // 9a. Physical mouse preempt MUST immediately cancel action with 0 retries (never auto-replay or steal focus!)
  let timelineCalls = 0;
  const calledMethods = [];
  const mockPreemptDaemon = {
    dryRun: false,
    async request(method) {
      calledMethods.push(method);
      if (method === "get_status") return { ok: true, preempted: false, mirror: { held_buttons: [], held_modifiers: [] } };
      if (method === "run_timeline") {
        timelineCalls += 1;
        throw new Error("HUMAN_PREEMPT: PHYSICAL_MOUSE_CLICK_PREEMPT");
      }
      if (method === "emergency_release") {
        return { ok: true, released: 0, allReleased: true, remainingButtons: [], remainingModifiers: [], mirror: { held_buttons: [], held_modifiers: [] } };
      }
      if (method === "get_foreground") return { ok: true, hwnd: 1, cursor: { x: 100, y: 100 } };
      return { ok: true };
    },
    async close() {},
  };
  const rtCancel = createComputerControlRuntime({ daemon: mockPreemptDaemon, maskUrls: "none" });
  const resA = await rtCancel.callTool("desktop_input", {
    action: "timeline",
    events: [{ type: "move_path", points: [[100, 100], [160, 140]], duration_ms: 60 }],
  });
  assert.equal(resA.data.ok, false);
  assert.equal(resA.data.cancelled, true);
  assert.equal(resA.data.yield_cancelled, true);
  assert.equal(resA.data.preempted, true);
  assert.equal(resA.data.outcome, "HUMAN_PREEMPT_CANCELLED");
  assert.equal(timelineCalls, 1, "Must NOT auto-replay after human preempt");
  assert.ok(!calledMethods.includes("clear_preempt"), "Must NOT auto-clear preempt to retry");
  assert.ok(!calledMethods.includes("activate_window"), "Must NOT steal focus back from human");
  assert.ok(!calledMethods.includes("resume"), "Ghost RPC 'resume' must never be called");
  await rtCancel.shutdown();

  // 9b. Kill-switch preempt MUST immediately cancel with is_kill_switch=true and KILL_SWITCH_CANCELLED
  let killTimelineCalls = 0;
  const mockKillDaemon = {
    dryRun: false,
    async request(method) {
      if (method === "get_status") return { ok: true, preempted: false, mirror: { held_buttons: [], held_modifiers: [] } };
      if (method === "run_timeline") {
        killTimelineCalls += 1;
        throw new Error("HUMAN_PREEMPT: KILL_SWITCH_HOTKEY");
      }
      if (method === "emergency_release") {
        return { ok: true, released: 0, allReleased: true, remainingButtons: [], remainingModifiers: [], mirror: { held_buttons: [], held_modifiers: [] } };
      }
      return { ok: true };
    },
    async close() {},
  };
  const rtKill = createComputerControlRuntime({ daemon: mockKillDaemon, maskUrls: "none" });
  const resB = await rtKill.callTool("desktop_input", {
    action: "timeline",
    events: [{ type: "move_path", points: [[100, 100], [160, 140]], duration_ms: 60 }],
  });
  assert.equal(resB.data.ok, false);
  assert.equal(resB.data.is_kill_switch, true);
  assert.equal(resB.data.outcome, "KILL_SWITCH_CANCELLED");
  assert.equal(killTimelineCalls, 1);
  await rtKill.shutdown();
});

test("10. Static RPC Parity Guard: 100% of server/*.mjs daemon.request() calls exist in daemon-rs/src/main.rs AND specs/wire-contract.json", () => {
  const wireContractPath = path.join(REPO_ROOT, "specs", "wire-contract.json");
  const wireBuf = fs.readFileSync(wireContractPath);
  assert.notDeepEqual([...wireBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "specs/wire-contract.json must be UTF-8 without BOM");
  const wireContract = JSON.parse(wireBuf.toString("utf8"));
  assert.equal(wireContract.plugin, "computer-control");
  assert.ok(Array.isArray(wireContract.daemon?.rpcMethods) && wireContract.daemon.rpcMethods.length >= 15);
  const contractMethods = new Set(wireContract.daemon.rpcMethods);

  // Extract all dispatch match arms from daemon-rs/src/main.rs
  const rustSrc = fs.readFileSync(path.join(REPO_ROOT, "daemon-rs", "src", "main.rs"), "utf8");
  const dispatchStart = rustSrc.indexOf("fn dispatch(");
  assert.ok(dispatchStart >= 0, "Could not locate fn dispatch in daemon-rs/src/main.rs");
  const dispatchSrc = rustSrc.slice(dispatchStart);
  const rustMethods = new Set();
  for (const m of dispatchSrc.matchAll(/^\s*"([a-z0-9_]+)"\s*=>/gm)) {
    rustMethods.add(m[1]);
  }
  assert.ok(rustMethods.size >= 15, `Expected >= 15 Rust RPC methods, found ${rustMethods.size}`);
  assert.deepEqual([...contractMethods].sort(), [...rustMethods].sort(), "wire-contract.json rpcMethods must exactly match daemon-rs/src/main.rs");

  // Extract every daemon.request("<method>", ...) across server/*.mjs
  const serverDir = path.join(REPO_ROOT, "server");
  const serverFiles = fs.readdirSync(serverDir).filter((f) => f.endsWith(".mjs"));
  const usedMethods = new Set();
  let totalCallSites = 0;
  for (const f of serverFiles) {
    const src = fs.readFileSync(path.join(serverDir, f), "utf8");
    for (const m of src.matchAll(/\b(?:daemon|this)\.request\(\s*["']([^"']+)["']/g)) {
      usedMethods.add(m[1]);
      totalCallSites += 1;
    }
  }
  assert.ok(totalCallSites >= 20, `Expected >= 20 daemon.request call sites, found ${totalCallSites}`);
  for (const method of usedMethods) {
    assert.ok(rustMethods.has(method), `Ghost RPC detected in server/*.mjs: "${method}" not in daemon-rs/src/main.rs`);
    assert.ok(contractMethods.has(method), `Undocumented RPC in server/*.mjs: "${method}" not in specs/wire-contract.json`);
  }
});

test("11. MM-04 Unified Capture-Mask Pipeline: dual-endpoint ACK ordering, fail-closed timeout & fast offline circuit breaker (PYF-06 / SC-05 / M-13)", async () => {
  // 1. Wire contract & default endpoint assertions
  const wireContract = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "specs", "wire-contract.json"), "utf8"));
  assert.deepEqual(wireContract.captureMaskProtocol.defaultMaskEndpoints, [
    "http://127.0.0.1:19520/api/capture-mask",
    "http://127.0.0.1:19530/api/capture-mask",
  ]);
  assert.equal(wireContract.captureMaskProtocol.unifiedCaptureMaskMiddleware, true);
  assert.deepEqual([...DEFAULT_MASK_ENDPOINTS], wireContract.captureMaskProtocol.defaultMaskEndpoints);

  // Explicit disable via "none" / "off"
  const disabledNone = new TelemetryBus({ maskUrls: "none" });
  const disabledOff = new TelemetryBus({ maskUrl: "off" });
  assert.equal(disabledNone.hasMaskEndpoint(), false);
  assert.equal(disabledOff.hasMaskEndpoint(), false);

  // 2. Spin up TWO local mock HTTP mask servers simulating :19520 + :19530
  const timeline = [];
  const serverModes = { s1: "ack", s2: "ack" };
  const makeMockMaskServer = (tag) =>
    http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/api/capture-mask") {
        res.writeHead(404);
        res.end();
        return;
      }
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        if (serverModes[tag] === "timeout" && body.action === "begin") {
          timeline.push(`${tag}:timeout:${body.token}`);
          return; // hang intentionally to trigger fail-closed MASK_ACK_TIMEOUT
        }
        // Simulate brief DWM flush before ACK on begin
        const delay = body.action === "begin" ? 12 : 4;
        setTimeout(() => {
          timeline.push(`${tag}:${body.action}:${body.token}`);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, acked: true, masked: body.action === "begin", dwmFlushed: true }));
        }, delay);
      });
    });

  const srv1 = makeMockMaskServer("s1");
  const srv2 = makeMockMaskServer("s2");
  await new Promise((r) => srv1.listen(0, "127.0.0.1", r));
  await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
  const url1 = `http://127.0.0.1:${srv1.address().port}/api/capture-mask`;
  const url2 = `http://127.0.0.1:${srv2.address().port}/api/capture-mask`;

  const minimalPngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  const captureMethods = new Set(["capture_window", "compound_eye_slice", "diff_watch_begin", "diff_watch_finish"]);
  let captureCount = 0;
  const recordingDaemon = {
    dryRun: true,
    async request(method, params = {}) {
      if (captureMethods.has(method)) {
        captureCount += 1;
        timeline.push(`capture:${method}`);
      }
      if (method === "list_windows") {
        return {
          ok: true,
          windows: [
            { id: "hwnd:1001", hwnd: 1001, pid: 1001, app: "notepad.exe", title: "Demo - Notepad", className: "Notepad", rect: { x: 0, y: 0, w: 800, h: 600 } },
          ],
        };
      }
      if (method === "get_status") {
        return { ok: true, virtualDesktop: { x: 0, y: 0, w: 1920, h: 1080 } };
      }
      if (method === "capture_window") {
        return { ok: true, method: params.hwnd ? "gdi_window_fallback" : "gdi_desktop", originX: 0, originY: 0, sourceWidth: 800, sourceHeight: 600, imageWidth: 800, imageHeight: 600, scaleX: 1, scaleY: 1, pngBase64: minimalPngB64 };
      }
      if (method === "compound_eye_slice") {
        return { ok: true, method: "compound_eye_1to1", tiles: (params.crops || []).map((c) => ({ id: c.id, pngBase64: minimalPngB64 })) };
      }
      if (method === "diff_watch_begin") {
        return { ok: true, status: "watching", token: "dw_live_1", hwnd: params.expectedHwnd || 0 };
      }
      if (method === "diff_watch_finish") {
        return { ok: true, status: "changed", changed_tiles: 3 };
      }
      return { ok: true };
    },
    async close() {},
  };

  const rt = createComputerControlRuntime({
    daemon: recordingDaemon,
    maskUrls: [url1, url2],
    maskTimeoutMs: 150,
    circuitBreakerTtlMs: 5000,
  });

  const assertStrictMaskOrder = (opName, slice) => {
    // Expect exactly 5 events: s1:begin + s2:begin (any order) -> capture:<op> -> s1:end + s2:end (any order)
    assert.equal(slice.length, 5, `${opName}: expected 5 mask/capture events, got ${JSON.stringify(slice)}`);
    const beginEvents = slice.slice(0, 2);
    const captureEvent = slice[2];
    const endEvents = slice.slice(3, 5);
    assert.ok(beginEvents.some((e) => e.startsWith("s1:begin:")), `${opName}: missing s1 begin ACK before capture`);
    assert.ok(beginEvents.some((e) => e.startsWith("s2:begin:")), `${opName}: missing s2 begin ACK before capture`);
    assert.equal(captureEvent, `capture:${opName}`, `${opName}: capture must happen strictly after both begin ACKs`);
    assert.ok(endEvents.some((e) => e.startsWith("s1:end:")), `${opName}: missing s1 end after capture`);
    assert.ok(endEvents.some((e) => e.startsWith("s2:end:")), `${opName}: missing s2 end after capture`);
    // Same token across all 4 mask calls
    const tokens = new Set([...beginEvents, ...endEvents].map((e) => e.split(":")[2]));
    assert.equal(tokens.size, 1, `${opName}: all begin/end mask calls must share one correlation token`);
  };

  try {
    // 3a. Bound-window capture_window (protects gdi_window_fallback!)
    timeline.length = 0;
    const capBound = await rt.callTool("desktop_observe", { action: "capture_window", window_id: "hwnd:1001" });
    assert.equal(capBound.data.ok, true);
    assertStrictMaskOrder("capture_window", [...timeline]);

    // 3b. Full-screen capture_window
    timeline.length = 0;
    const capFull = await rt.callTool("desktop_observe", { action: "capture_window" });
    assert.equal(capFull.data.ok, true);
    assertStrictMaskOrder("capture_window", [...timeline]);

    // 3c. compound_eye (bound window)
    timeline.length = 0;
    const ceRes = await rt.callTool("desktop_observe", { action: "compound_eye", window_id: "hwnd:1001", depth: 2 });
    assert.equal(ceRes.data.ok, true);
    assertStrictMaskOrder("compound_eye_slice", [...timeline]);

    // 3d. watch_diff_begin
    timeline.length = 0;
    const dwBegin = await rt.callTool("desktop_observe", { action: "watch_diff_begin", window_id: "hwnd:1001" });
    assert.equal(dwBegin.data.ok, true);
    assertStrictMaskOrder("diff_watch_begin", [...timeline]);

    // 3e. watch_diff_finish
    timeline.length = 0;
    const dwFinish = await rt.callTool("desktop_observe", { action: "watch_diff_finish", token: dwBegin.data.token });
    assert.equal(dwFinish.data.ok, true);
    assertStrictMaskOrder("diff_watch_finish", [...timeline]);

    // 4. Fail-closed on online endpoint timeout (V04-03b): capture MUST abort and healthy peer MUST be released!
    timeline.length = 0;
    const beforeFailCaptures = captureCount;
    serverModes.s2 = "timeout";
    await assert.rejects(
      () => rt.callTool("desktop_observe", { action: "capture_window", window_id: "hwnd:1001" }),
      /Mask-ACK 握手失败.*MASK_ACK_TIMEOUT/
    );
    assert.equal(captureCount, beforeFailCaptures, "Daemon capture MUST NOT run when mask ACK times out");
    assert.ok(timeline.some((e) => e.startsWith("s1:end:")), "Healthy peer s1 must be released on peer s2 timeout rollback");
    serverModes.s2 = "ack";

    // 5. Fast-fail circuit breaker when both endpoints go offline (ECONNREFUSED -> 0ms overhead on subsequent captures!)
    srv1.closeAllConnections?.();
    srv2.closeAllConnections?.();
    await new Promise((r) => srv1.close(r));
    await new Promise((r) => srv2.close(r));

    const capOffline1 = await rt.callTool("desktop_observe", { action: "capture_window", window_id: "hwnd:1001" });
    assert.equal(capOffline1.data.ok, true);
    const cbState = rt.telemetry.getCircuitState();
    assert.equal(cbState[url1]?.offline, true, "Offline endpoint 1 must trip circuit breaker");
    assert.equal(cbState[url2]?.offline, true, "Offline endpoint 2 must trip circuit breaker");
    assert.equal(cbState[url1]?.lastReason, "ECONNREFUSED");
    assert.equal(cbState[url2]?.lastReason, "ECONNREFUSED");

    const t0 = Date.now();
    const capOffline2 = await rt.callTool("desktop_observe", { action: "capture_window", window_id: "hwnd:1001" });
    const elapsedMs = Date.now() - t0;
    assert.equal(capOffline2.data.ok, true);
    assert.ok(elapsedMs < 30, `Open circuit breaker must add ~0ms overhead, took ${elapsedMs}ms`);
  } finally {
    await rt.shutdown();
    try { srv1.closeAllConnections?.(); srv1.close(); } catch {}
    try { srv2.closeAllConnections?.(); srv2.close(); } catch {}
  }
});
