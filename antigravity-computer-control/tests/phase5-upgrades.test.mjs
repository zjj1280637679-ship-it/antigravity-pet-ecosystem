import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { REPO_ROOT } from "../kernel/spec-loader.mjs";
import { createComputerControlRuntime } from "../server/mcp-server.mjs";
import { NativeDaemonClient } from "../server/daemon-client.mjs";
import * as telemetryMod from "../server/telemetry-bus.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agy-cua-p5-${prefix}-`));
}

function rawHttpRequest({ port, rawRequest }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(rawRequest);
    });
    let data = "";
    sock.setTimeout(3000, () => {
      sock.destroy();
      reject(new Error("raw http timeout"));
    });
    sock.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    sock.on("end", () => {
      const [head, ...rest] = data.split("\r\n\r\n");
      const lines = head.split("\r\n");
      const status = Number(lines[0].split(" ")[1] || 0);
      const headers = {};
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(":");
        if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
      }
      resolve({ status, headers, body: rest.join("\r\n\r\n") });
    });
    sock.on("error", reject);
  });
}

test("P5-1: UIA MTA (COINIT_MULTITHREADED + CUIAutomation8 + CacheRequest + Timeout), lock-free hook, and real cua-engine.exe --extra-info", async () => {
  // 1. Static architecture assertions on daemon-rs/src
  const uiaMtaPath = path.join(REPO_ROOT, "daemon-rs", "src", "uia_mta.rs");
  assert.ok(fs.existsSync(uiaMtaPath), "Expected daemon-rs/src/uia_mta.rs");
  const uiaSrc = fs.readFileSync(uiaMtaPath, "utf8");
  assert.match(uiaSrc, /COINIT_MULTITHREADED/);
  assert.doesNotMatch(uiaSrc, /COINIT_APARTMENTTHREADED/);
  assert.match(uiaSrc, /CUIAutomation8/);
  assert.match(uiaSrc, /SetConnectionTimeout/);
  assert.match(uiaSrc, /SetTransactionTimeout/);
  assert.match(uiaSrc, /IUIAutomationCacheRequest/);
  assert.match(uiaSrc, /AutomationElementMode_None/);

  // 2. Verify safety_hook.rs kb_hook & mouse_hook are 100% lock-free (no .lock() inside callbacks!)
  const hookSrc = fs.readFileSync(path.join(REPO_ROOT, "daemon-rs", "src", "safety_hook.rs"), "utf8");
  const kbStart = hookSrc.indexOf("unsafe extern \"system\" fn kb_hook");
  const hookEnd = hookSrc.indexOf("pub fn spawn_hardware_hook_thread");
  assert.ok(kbStart > 0 && hookEnd > kbStart);
  const hookCallbacks = hookSrc.slice(kbStart, hookEnd);
  assert.doesNotMatch(hookCallbacks, /\.lock\s*\(/, "Hook callbacks must be 100% lock-free!");

  // 3. Run Rust unit tests (MTA timeout/recovery + DPI crop + lock-free hook + MI_WP_SIGNATURE)
  const out = execFileSync("cargo", ["test", "--", "--nocapture"], {
    cwd: path.join(REPO_ROOT, "daemon-rs"),
    encoding: "utf8",
    timeout: 60000,
  });
  assert.match(out, /uia_mta_worker_initializes_uia8_and_recovers_from_wedged_channel_timeout \.\.\. ok/);
  assert.match(out, /print_window_crop_removes_7px_win11_invisible_border_at_100_dpi \.\.\. ok/);
  assert.match(out, /print_window_crop_handles_200_percent_hidpi_unaware_and_negative_monitor \.\.\. ok/);
  assert.match(out, /extra_info_tag_rejects_zero_and_mi_wp_signature \.\.\. ok/);

  // 4. Spawn real bin/cua-engine.exe read-only with custom --extra-info (zero desktop input!)
  const tmpDir = makeTempDir("daemon-mta");
  const client = new NativeDaemonClient({
    dryRun: false,
    journalPath: path.join(tmpDir, "hold-journal.json"),
    extraInfo: "0xA1B2C3D4",
  });
  try {
    const ping = await client.request("ping", {}, 5000);
    assert.equal(ping.ok, true);
    assert.equal(ping.uiaApartment, "MTA");
    assert.equal(ping.extraInfoHex, "0xA1B2C3D4");
    assert.equal(ping.hookActive, true);
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P5-2: compound_eye uses actual Rust tile imageWidth/imageHeight for accurate HiDPI scale_x/scale_y", async () => {
  const mockDpiDaemon = {
    dryRun: true,
    async request(method, params = {}) {
      if (method === "list_windows") {
        return {
          ok: true,
          windows: [
            {
              id: "hwnd:2001",
              hwnd: 2001,
              pid: 2001,
              app: "legacy.exe",
              title: "Legacy 200% DPI App",
              className: "LegacyWnd",
              rect: { x: -1600, y: 0, w: 1000, h: 600 },
            },
          ],
        };
      }
      if (method === "compound_eye_slice") {
        // Simulate 200% DPI-unaware PrintWindow returning half-size logical bitmap tiles (250x150 for 500x300 physical)
        return {
          ok: true,
          method: "print_window_dwm_dpi_corrected",
          tiles: params.crops.map((c) => ({
            id: c.id,
            imageWidth: Math.round(c.w * 0.5),
            imageHeight: Math.round(c.h * 0.5),
            pngBase64: "iVBORw0KGgo=",
          })),
        };
      }
      return { ok: true };
    },
    async close() {},
  };

  const rt = createComputerControlRuntime({
    daemon: mockDpiDaemon,
    maskUrls: "none",
    telemetryPort: "off",
    writeRuntimeFile: false,
  });
  try {
    const ce = await rt.callTool("desktop_observe", {
      action: "compound_eye",
      window_id: "hwnd:2001",
      depth: 2,
    });
    assert.equal(ce.data.ok, true);
    const t0 = ce.data.delivered_tiles[0];
    assert.deepEqual(t0.output_size, { w: 250, h: 150 });
    assert.equal(t0.scale_x, 2);
    assert.equal(t0.scale_y, 2);
    assert.notEqual(t0.delivery_scale, "source_px_1to1");
  } finally {
    await rt.shutdown();
  }
});

test("P5-3: obs_epoch semantic freshness rejects TTL expiry, live titleHash drift, and live rect drift", async () => {
  let liveTitle = "Document A - Editor";
  let liveRect = { x: 100, y: 100, w: 800, h: 600 };

  const mockDriftDaemon = {
    dryRun: true,
    async request(method) {
      if (method === "list_windows") {
        return {
          ok: true,
          windows: [
            {
              id: "hwnd:3001",
              hwnd: 3001,
              pid: 3001,
              app: "editor.exe",
              title: liveTitle,
              className: "EditorWnd",
              rect: { ...liveRect },
            },
          ],
        };
      }
      if (method === "get_foreground") {
        return {
          ok: true,
          hwnd: 3001,
          app: "editor.exe",
          pid: 3001,
          title: liveTitle,
          className: "EditorWnd",
          rect: { ...liveRect },
        };
      }
      if (method === "uia_snapshot") {
        return {
          ok: true,
          hwnd: 3001,
          elements: [
            { ref: "e1", role: "Button", name: "Save", rect: { x: 120, y: 120, w: 60, h: 24 }, patterns: ["Invoke"] },
          ],
          treeText: "",
        };
      }
      if (method === "uia_act") return { ok: true, tierUsed: "tier0_uia_invoke" };
      return { ok: true };
    },
    async close() {},
  };

  const rt = createComputerControlRuntime({
    daemon: mockDriftDaemon,
    maskUrls: "none",
    telemetryPort: "off",
    writeRuntimeFile: false,
    epochTtlMs: 80,
  });
  try {
    // 1. Title drift -> rejected with STALE_OBS_EPOCH_TITLE_DRIFT
    const obs1 = await rt.callTool("desktop_observe", { action: "snapshot_uia", window_id: "hwnd:3001" });
    liveTitle = "Confirm Delete All - Editor";
    const act1 = await rt.callTool("desktop_act", {
      action: "invoke",
      window_id: "hwnd:3001",
      obs_epoch: obs1.data.obs_epoch,
      element_ref: "e1",
    });
    assert.equal(act1.data.ok, false);
    assert.equal(act1.data.code, "STALE_OBS_EPOCH_TITLE_DRIFT");

    // 2. Rect drift -> rejected with STALE_OBS_EPOCH_RECT_DRIFT
    const obs2 = await rt.callTool("desktop_observe", { action: "snapshot_uia", window_id: "hwnd:3001" });
    liveRect = { x: 350, y: 200, w: 800, h: 600 };
    const act2 = await rt.callTool("desktop_act", {
      action: "invoke",
      window_id: "hwnd:3001",
      obs_epoch: obs2.data.obs_epoch,
      element_ref: "e1",
    });
    assert.equal(act2.data.ok, false);
    assert.equal(act2.data.code, "STALE_OBS_EPOCH_RECT_DRIFT");

    // 3. TTL expiry (>80ms) -> rejected with STALE_OBS_EPOCH_EXPIRED
    const obs3 = await rt.callTool("desktop_observe", { action: "snapshot_uia", window_id: "hwnd:3001" });
    await new Promise((r) => setTimeout(r, 110));
    const act3 = await rt.callTool("desktop_act", {
      action: "invoke",
      window_id: "hwnd:3001",
      obs_epoch: obs3.data.obs_epoch,
      element_ref: "e1",
    });
    assert.equal(act3.data.ok, false);
    assert.equal(act3.data.code, "STALE_OBS_EPOCH_EXPIRED");
  } finally {
    await rt.shutdown();
  }
});

test("P5-4: LOOPBACK-AUTH v2 Telemetry SSE (:19550/:0 fallback, Host/Origin/X-CUA-Token, runtime.json, sessionTag32, 5 sanitized events, 16-client cap)", async () => {
  const {
    DEFAULT_TELEMETRY_PORT,
    TelemetryBus,
    generateSessionTag32,
    sanitizeTelemetryPayload,
  } = telemetryMod;
  assert.equal(typeof generateSessionTag32, "function", "Expected generateSessionTag32 export");
  assert.equal(typeof sanitizeTelemetryPayload, "function", "Expected sanitizeTelemetryPayload export");

  // 1. Default telemetry port is 19550 & sessionTag32 avoids MI_WP_SIGNATURE
  const defaultBus = new TelemetryBus({ writeRuntimeFile: false });
  assert.equal(defaultBus.port, DEFAULT_TELEMETRY_PORT);
  assert.equal(defaultBus.port, 19550);
  for (let i = 0; i < 64; i += 1) {
    const tag = generateSessionTag32();
    assert.notEqual(tag, 0);
    assert.notEqual((tag & 0xffffff00) >>> 0, 0xff515700);
  }

  // 2. Sanitizer strips forbidden secret/text/screenshot keys
  const sanitized = sanitizeTelemetryPayload({
    tier: "tier0_uia",
    rect: { x: 1, y: 2, w: 3, h: 4 },
    text: "TopSecretPassword",
    value: "MyApiKey",
    password: "p1",
    clipboard: "clip",
    pngBase64: "AAAA",
    nested: { secret: "no", ok: true },
  });
  assert.equal(sanitized.text, undefined);
  assert.equal(sanitized.value, undefined);
  assert.equal(sanitized.password, undefined);
  assert.equal(sanitized.clipboard, undefined);
  assert.equal(sanitized.pngBase64, undefined);
  assert.equal(sanitized.nested.secret, undefined);
  assert.equal(sanitized.nested.ok, true);

  // 3. Port conflict auto-fallback to :0 + isolated runtime.json write & cleanup
  const tmpAppData = makeTempDir("tel-appdata");
  const blocker = http.createServer((_req, res) => res.end());
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const occupiedPort = blocker.address().port;

  const bus = new TelemetryBus({
    port: occupiedPort,
    appDataDir: tmpAppData,
    maskUrls: "none",
    heartbeatIntervalMs: 5000,
  });

  const started = await bus.start();
  try {
    assert.equal(started.enabled, true);
    assert.notEqual(started.port, occupiedPort, "Must fall back to ephemeral :0 on EADDRINUSE");
    const runtimePath = path.join(tmpAppData, "antigravity-computer-control", "runtime.json");
    assert.ok(fs.existsSync(runtimePath), "runtime.json must be written atomically");
    const rtJson = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    assert.equal(rtJson.service, "computer-control");
    assert.equal(rtJson.pid, process.pid);
    assert.equal(rtJson.port, started.port);
    assert.equal(rtJson.token, bus.token);
    assert.equal(rtJson.sessionTag32, bus.sessionTag32);

    // 4. LOOPBACK-AUTH v2 security checks
    const badHost = await rawHttpRequest({
      port: started.port,
      rawRequest: `GET /healthz HTTP/1.1\r\nHost: evil.attacker.com\r\nConnection: close\r\n\r\n`,
    });
    assert.equal(badHost.status, 403);
    assert.match(badHost.body, /bad_host/);

    const badOrigin = await rawHttpRequest({
      port: started.port,
      rawRequest: `GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:${started.port}\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n`,
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.headers["access-control-allow-origin"], undefined);

    const noToken = await fetch(`http://127.0.0.1:${started.port}/api/events`);
    assert.equal(noToken.status, 401);

    // 5. Subscribe to /api/events with X-CUA-Token and verify initial cua.session + 5 runtime events + mask ordering!
    const receivedFrames = [];
    const sseReq = http.get(
      {
        host: "127.0.0.1",
        port: started.port,
        path: "/api/events",
        headers: { "X-CUA-Token": bus.token },
      },
      (res) => {
        assert.equal(res.statusCode, 200);
        let buf = "";
        res.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          const parts = buf.split("\n\n");
          buf = parts.pop() || "";
          for (const block of parts) {
            if (!block.trim() || block.startsWith(":")) continue;
            const evMatch = block.match(/^event:\s*(.+)$/m);
            const dataMatch = block.match(/^data:\s*(.+)$/m);
            if (evMatch && dataMatch) {
              receivedFrames.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1]) });
            }
          }
        });
      }
    );

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(receivedFrames[0]?.event, "cua.session");
    assert.equal(receivedFrames[0]?.data?.sessionTag32, bus.sessionTag32);

    // Verify all 5 events via runtime & compound_eye_grid emitted STRICTLY AFTER mask end!
    const maskOrder = [];
    const maskSrv = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const b = JSON.parse(raw || "{}");
        maskOrder.push(`mask:${b.action}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, acked: true, dwmFlushed: true }));
      });
    });
    await new Promise((r) => maskSrv.listen(0, "127.0.0.1", r));
    const maskUrl = `http://127.0.0.1:${maskSrv.address().port}/api/capture-mask`;

    const busWithMask = new TelemetryBus({
      port: "off",
      writeRuntimeFile: false,
      maskUrl,
      maskTimeoutMs: 1000,
    });
    // Forward emitted events to our live SSE bus AND record ordering
    const origEmit = bus.emit.bind(bus);
    busWithMask.emit = (ev, pl) => {
      if (ev === "cua.compound_eye_grid") maskOrder.push("emit:cua.compound_eye_grid");
      origEmit(ev, pl);
    };

    const rt = createComputerControlRuntime({
      dryRun: true,
      telemetry: busWithMask,
    });
    try {
      const obsUia = await rt.callTool("desktop_observe", { action: "snapshot_uia", window_id: "hwnd:1001" });
      const act = await rt.callTool("desktop_act", {
        action: "set_value",
        window_id: "hwnd:1001",
        obs_epoch: obsUia.data.obs_epoch,
        element_ref: "e1",
        value: "SECRET_SHOULD_NOT_LEAK_ON_SSE",
      });
      await rt.callTool("desktop_verify", {
        action: "report_target_check",
        check_id: act.data.target_check.check_id,
        verdict: "matched",
        evidence: "accessibility",
      });
      await rt.callTool("desktop_observe", { action: "compound_eye", window_id: "hwnd:1001", depth: 2 });
      await rt.callTool("desktop_input", {
        action: "pointer_path",
        window_id: "hwnd:1001",
        points: [[10, 10], [200, 150], [400, 200]],
        duration_ms: 120,
      });
      await rt.callTool("desktop_session", { action: "kill_switch", reason: "test_sse" });
      await new Promise((r) => setTimeout(r, 80));

      const evNames = receivedFrames.map((f) => f.event);
      assert.ok(evNames.includes("cua.session"));
      assert.ok(evNames.includes("cua.uia_focus_lock"));
      assert.ok(evNames.includes("cua.compound_eye_grid"));
      assert.ok(evNames.includes("cua.motion_plan"));
      assert.ok(evNames.includes("cua.verify_verdict"));
      assert.ok(evNames.includes("cua.safety_state"));

      // Verify compound_eye_grid emitted STRICTLY AFTER mask:end!
      assert.deepEqual(maskOrder, ["mask:begin", "mask:end", "emit:cua.compound_eye_grid"]);

      // Verify motion_plan has <= 12 points & zero secret leakage across ALL SSE frames
      const motionEv = receivedFrames.find((f) => f.event === "cua.motion_plan");
      assert.ok(motionEv.data.points.length >= 2 && motionEv.data.points.length <= 12);
      const serializedAll = JSON.stringify(receivedFrames);
      assert.ok(!serializedAll.includes("SECRET_SHOULD_NOT_LEAK_ON_SSE"));
    } finally {
      await rt.shutdown();
      maskSrv.closeAllConnections?.();
      await new Promise((r) => maskSrv.close(r));
    }

    // 6. Concurrent SSE client cap = 16 (17th client gets 429)
    const extraReqs = [];
    for (let i = 0; i < 15; i += 1) {
      extraReqs.push(
        http.get({
          host: "127.0.0.1",
          port: started.port,
          path: `/api/events?token=${bus.token}`,
        })
      );
    }
    await new Promise((r) => setTimeout(r, 100));
    const overCap = await fetch(`http://127.0.0.1:${started.port}/api/events`, {
      headers: { "X-CUA-Token": bus.token },
    });
    assert.equal(overCap.status, 429);
    for (const r of extraReqs) r.destroy();
    sseReq.destroy();
  } finally {
    await bus.close();
    blocker.closeAllConnections?.();
    await new Promise((r) => blocker.close(r));
    // Verify runtime.json was cleaned up on close
    assert.equal(
      fs.existsSync(path.join(tmpAppData, "antigravity-computer-control", "runtime.json")),
      false,
      "runtime.json must be cleaned up on close"
    );
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});
