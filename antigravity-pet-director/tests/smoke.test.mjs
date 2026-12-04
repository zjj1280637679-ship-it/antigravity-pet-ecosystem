import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadSpecs, readBuildInfo, resolveCanonicalCast } from "../kernel/spec-loader.mjs";
import { createDirectorFsm, resolveFocusStack } from "../kernel/director-fsm.mjs";
import { createLeaseLedger } from "../kernel/lease-ledger.mjs";
import { createSurfaceAdapters, ACTIVE_STAGE_STATES } from "../server/surface-adapters.mjs";
import { createDirectorDaemon, computeSuppressMirrorWindowMs } from "../server/director-daemon.mjs";
import { DirectorClient } from "../server/director-client.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");

function createMockServer(handler) {
  return new Promise((resolvePromise) => {
    const srv = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      const out = await handler(req.method, req.url, body, req.headers);
      res.writeHead(out.status ?? 200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(out.body ?? { ok: true }));
    });
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      resolvePromise({
        server: srv,
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => srv.close(() => r()))
      });
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Test 1: FSM BFS model-checker exits 0
test("Test 1: FSM BFS model-checker (9 states, 8 invariants, 8 online subsets, 6 presets, 5x22 + 14 aliases)", () => {
  const res = spawnSync(process.execPath, [join(ROOT_DIR, "tools", "model-checker.mjs")], {
    cwd: ROOT_DIR,
    encoding: "utf8"
  });
  assert.equal(res.status, 0, `model-checker failed:\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /PASS|0 violations/i);
});

// Test 2: KG redline auditor exits 0
test("Test 2: KG redline auditor (tools/kg-audit.mjs) exits 0 with 0 violations", () => {
  const res = spawnSync(process.execPath, [join(ROOT_DIR, "tools", "kg-audit.mjs")], {
    cwd: ROOT_DIR,
    encoding: "utf8"
  });
  assert.equal(res.status, 0, `kg-audit failed:\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /PASS: 0 violations/);
});

// Test 3: Mock 3-pillar HTTP harness + canvas offline ext_prefs fallback
test("Test 3: Mock 3-pillar relay uses persist:false, restores exact pre-lease {visible,opacity}, and canvas offline fallback works", async () => {
  const specs = loadSpecs();
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t3-"));

  const durableDesktop = { visible: true, opacity: 0.87 };
  const desktopState = { character: "sprite-hero", variant: "warrior", visible: true, opacity: 0.87 };
  const desktopConfigCalls = [];
  const desktopTriggers = [];
  const stagePreviews = [];

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...desktopState, durableVisible: durableDesktop.visible, durableOpacity: durableDesktop.opacity } };
    }
    if (method === "POST" && url === "/api/config") {
      desktopConfigCalls.push(body);
      if (body.releaseLease === true) {
        assert.equal("visible" in body, false, "releaseLease patch must NOT contain visible (#19 B4)");
        assert.equal("opacity" in body, false, "releaseLease patch must NOT contain opacity (#19 B4)");
        desktopState.visible = durableDesktop.visible;
        desktopState.opacity = durableDesktop.opacity;
        return { body: { ok: true, ...desktopState } };
      }
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      if (typeof body.opacity === "number") desktopState.opacity = body.opacity;
      if (body.character) desktopState.character = body.character;
      if (body.variant) desktopState.variant = body.variant;
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/trigger") {
      desktopTriggers.push(body);
      return { body: { ok: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockStage = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, skin: "stylized-craft", variant: "poly3d", visible: true, opacity: 1 } };
    }
    if (method === "POST" && url === "/api/preview") {
      stagePreviews.push(body);
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  try {
    const missingBridgePath = join(tmpDir, "live-canvas", "bridge.json");
    const adapters = createSurfaceAdapters(specs.endpoints, {
      desktopUrl: mockDesktop.url,
      stageUrl: mockStage.url,
      canvasBridgePath: missingBridgePath,
      canvasDataDir: join(tmpDir, "live-canvas")
    });

    const fsm = createDirectorFsm(specs, { aiControlDesktopPolicy: "auto_yield_hide", batonReturnCue: "wave" });
    const dBefore = await adapters.desktop.poll();
    assert.equal(dBefore.online, true);
    assert.equal(dBefore.visible, true);
    assert.equal(dBefore.opacity, 0.87);

    // Boot -> IDLE_MONITORING (mask=7 simulated)
    const bootRes = fsm.step({ type: "boot_complete", surfaceMask: 7 }, 100);
    assert.equal(bootRes.state, "IDLE_MONITORING");

    // Enter STAGE_CHASING_RELAY
    const s1 = fsm.step(
      { type: "ai_control_active", surfaceMask: 7, desktopState: { visible: dBefore.visible, opacity: dBefore.opacity } },
      200
    );
    assert.equal(s1.state, "STAGE_CHASING_RELAY");
    assert.equal(s1.leases.desktop.active, true);
    for (const ef of s1.effects) {
      if (ef.type === "surface_patch" && ef.surface === "desktop") {
        assert.equal(ef.patch.persist, false);
        await adapters.desktop.applyPatch(ef.patch);
      }
    }
    assert.equal(desktopState.visible, false);

    // Transition to RELAY_CELEBRATION -> restores exact pre-lease { visible: true, opacity: 0.87 } with persist: false
    const s2 = fsm.step({ type: "ai_control_idle", surfaceMask: 7 }, 3200);
    assert.equal(s2.state, "RELAY_CELEBRATION");
    assert.equal(s2.leases.desktop, null);
    for (const ef of s2.effects) {
      if (ef.type === "surface_patch" && ef.surface === "desktop") {
        assert.equal(ef.patch.persist, false);
        await adapters.desktop.applyPatch(ef.patch);
      } else if (ef.type === "desktop_trigger") {
        await adapters.desktop.trigger(ef.cue, ef.reason);
      }
    }
    assert.equal(desktopState.visible, true);
    assert.equal(desktopState.opacity, 0.87);
    assert.equal(desktopTriggers.length, 1);
    assert.equal(desktopTriggers[0].kind, "wave");
    assert.ok(desktopConfigCalls.every((c) => c.persist === false), "All lease patches must use persist: false");

    // Celebration complete -> IDLE_MONITORING
    const s3 = fsm.step({ type: "celebration_complete", surfaceMask: 7 }, 4700);
    assert.equal(s3.state, "IDLE_MONITORING");

    // Canvas offline fallback: writes ext_prefs_pet-stage-fx.json atomically (UTF-8 no BOM) with rev=1 then rev=2
    const cast1 = await adapters.canvas.cast("stylized-craft", "ink");
    assert.equal(cast1.ok, true);
    assert.equal(cast1.offlineFallback, true);
    const raw1 = readFileSync(cast1.filePath);
    assert.notEqual(raw1[0], 0xef, "Offline prefs JSON must not have UTF-8 BOM");
    const doc1 = JSON.parse(raw1.toString("utf8"));
    assert.equal(doc1.id, "pet-stage-fx");
    assert.equal(doc1.rev, 1);
    assert.equal(doc1.prefs.selectedId, "stylized-craft");
    assert.equal(doc1.prefs.variants["stylized-craft"], "ink");

    const cast2 = await adapters.canvas.cast("sprite-hero", "warrior");
    assert.equal(cast2.ok, true);
    const doc2 = JSON.parse(readFileSync(cast2.filePath, "utf8"));
    assert.equal(doc2.rev, 2);
    assert.equal(doc2.prefs.selectedId, "sprite-hero");
    assert.equal(doc2.prefs.variants["sprite-hero"], "warrior");
    assert.equal(doc2.prefs.variants["stylized-craft"], "ink");
  } finally {
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 4: MCP server stdio initialize + tools/list returns pet_director tool cleanly
test("Test 4: MCP server stdio initialize + tools/list exposes pet_director tool", async () => {
  const child = spawn(process.execPath, [join(ROOT_DIR, "server", "mcp-server.mjs")], {
    cwd: ROOT_DIR,
    stdio: ["pipe", "pipe", "pipe"]
  });

  const responses = [];
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  try {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");

    const deadline = Date.now() + 4000;
    while (responses.length < 2 && Date.now() < deadline) {
      await sleep(30);
    }

    assert.equal(responses.length, 2, `Expected 2 JSON-RPC responses, got ${responses.length}`);
    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, "pet-director");
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools.length, 1);
    assert.equal(responses[1].result.tools[0].name, "pet_director");
    const actions = responses[1].result.tools[0].inputSchema.properties.action.enum;
    for (const reqAction of ["status", "probe", "open_console", "set_config", "apply_preset", "cast", "rehearse_relay", "release_leases", "stop"]) {
      assert.ok(actions.includes(reqAction), `Missing MCP action: ${reqAction}`);
    }
  } finally {
    child.kill();
  }
});

// Test 5: Live isolated daemon E2E on port 19549 (temp config path, mock surfaces)
test("Test 5: Live isolated daemon E2E on port 19549 verifies all HTTP routes and lease lifecycle", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t5-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");
  const PORT = 19549;
  const BASE = `http://127.0.0.1:${PORT}`;

  const durableDesktop = { visible: true, opacity: 0.92 };
  const desktopState = { character: "sprite-hero", variant: "gemini-neon", visible: true, opacity: 0.92 };
  const stageState = { skin: "arthropod", variant: "prism", visible: true, opacity: 1 };
  const canvasPrefs = { selectedId: "glyph-blueprint", variants: { "glyph-blueprint": "whale" } };
  const desktopLeaseCalls = [];

  const mockCanvas = await createMockServer((method, url, body, headers) => {
    if (headers["x-lc-token"] !== "test-token-123") {
      return { status: 401, body: { ok: false, error: "unauthorized" } };
    }
    if (method === "GET" && url.startsWith("/api/presence")) {
      return { body: { ok: true, open: true, clients: 1 } };
    }
    if (method === "GET" && url.startsWith("/api/ext-prefs")) {
      return { body: { ok: true, id: "pet-stage-fx", prefs: canvasPrefs } };
    }
    if (method === "POST" && url.startsWith("/api/ext-prefs")) {
      const p = body.patch || {};
      if (p.selectedId) canvasPrefs.selectedId = p.selectedId;
      if (p.variants) canvasPrefs.variants = { ...canvasPrefs.variants, ...p.variants };
      return { body: { ok: true, prefs: canvasPrefs } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...desktopState, durableVisible: durableDesktop.visible, durableOpacity: durableDesktop.opacity } };
    }
    if (method === "POST" && url === "/api/config") {
      if (body.persist === false) desktopLeaseCalls.push(body);
      if (body.releaseLease === true) {
        desktopState.visible = durableDesktop.visible;
        desktopState.opacity = durableDesktop.opacity;
        return { body: { ok: true, ...desktopState } };
      }
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      if (typeof body.opacity === "number") desktopState.opacity = body.opacity;
      if (body.character) desktopState.character = body.character;
      if (body.variant) desktopState.variant = body.variant;
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/trigger") {
      return { body: { ok: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockStage = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...stageState } };
    }
    if (method === "POST" && url === "/api/config") {
      if (body.skin) stageState.skin = body.skin;
      if (body.variant) stageState.variant = body.variant;
      return { body: { ok: true, ...stageState } };
    }
    if (method === "POST" && url === "/api/preview") {
      return { body: { ok: true, previewed: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  writeFileSync(bridgePath, JSON.stringify({ url: mockCanvas.url, token: "test-token-123" }), "utf8");

  const daemonProc = spawn(
    process.execPath,
    [
      join(ROOT_DIR, "server", "director-daemon.mjs"),
      "--http-port",
      String(PORT),
      "--config-path",
      cfgPath,
      "--desktop-url",
      mockDesktop.url,
      "--stage-url",
      mockStage.url,
      "--canvas-bridge-path",
      bridgePath,
      "--rehearsal-phase1-ms",
      "250",
      "--rehearsal-phase2-ms",
      "200"
    ],
    { cwd: ROOT_DIR, stdio: ["ignore", "pipe", "pipe"] }
  );

  try {
    // Wait for daemon ready
    let ready = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${BASE}/status`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await sleep(80);
    }
    assert.equal(ready, true, "Isolated daemon on :19549 failed to start");
    const rt5 = JSON.parse(readFileSync(join(tmpDir, "runtime.json"), "utf8"));
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": rt5.token };

    // 1. GET /status
    const st = await (await fetch(`${BASE}/status`)).json();
    assert.equal(st.ok, true);
    assert.equal(st.port, PORT);
    assert.equal(st.onlineMask, 7);
    assert.equal(st.fsmState, "IDLE_MONITORING");
    assert.equal(st.config.rosterSyncPolicy, "independent");

    // 2. GET /api/catalog
    const cat = await (await fetch(`${BASE}/api/catalog`)).json();
    assert.equal(cat.ok, true);
    assert.equal(cat.presets.length, 6);
    assert.equal(cat.aliases.length, 14);
    assert.equal(cat.objects.filter((o) => !o.stageOnly).length, 22);

    // 3. POST /api/config
    const cfgRes = await (await fetch(`${BASE}/api/config`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ batonReturnCue: "jump" })
    })).json();
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.config.batonReturnCue, "jump");

    // 4. POST /api/cast (using legacy alias 'ironclad-warrior' -> sprite-hero/warrior)
    const castRes = await (await fetch(`${BASE}/api/cast`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ scope: "all", classId: "ironclad-warrior", persist: true })
    })).json();
    assert.equal(castRes.ok, true);
    assert.equal(castRes.resolved.classId, "sprite-hero");
    assert.equal(castRes.resolved.variant, "warrior");
    assert.equal(desktopState.character, "sprite-hero");
    assert.equal(desktopState.variant, "warrior");
    assert.equal(stageState.skin, "sprite-hero");
    assert.equal(canvasPrefs.selectedId, "sprite-hero");

    // 5. POST /api/apply-preset
    const firstPresetId = cat.presets[0].id;
    const presetRes = await (await fetch(`${BASE}/api/apply-preset`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ presetId: firstPresetId, persist: true })
    })).json();
    assert.equal(presetRes.ok, true);
    assert.equal(presetRes.preset.id, firstPresetId);

    // 6. POST /api/rehearse-relay -> lease acquired (persist: false) and restored cleanly
    const rehRes = await (await fetch(`${BASE}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 250, phase2Ms: 200 })
    })).json();
    assert.equal(rehRes.ok, true);
    assert.equal(rehRes.fsmState, "STAGE_CHASING_RELAY");
    assert.equal(rehRes.leases.desktop.active, true);
    assert.equal(desktopState.visible, false);

    // Wait for rehearsal completion (~650ms)
    await sleep(700);
    const stAfter = await (await fetch(`${BASE}/status`)).json();
    assert.equal(stAfter.fsmState, "IDLE_MONITORING");
    assert.equal(stAfter.leases.desktop.active, false);
    assert.equal(desktopState.visible, true);
    assert.equal(desktopState.opacity, 0.92);
    assert.ok(desktopLeaseCalls.length >= 2, "Expected lease acquire + restore with persist:false");

    // 7. POST /api/release-leases
    const relRes = await (await fetch(`${BASE}/api/release-leases`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({})
    })).json();
    assert.equal(relRes.ok, true);
    assert.equal(relRes.leases.desktop.active, false);

    // 8. POST /api/quit -> exits cleanly with code 0
    const exitPromise = new Promise((resolveExit) => {
      daemonProc.once("exit", (code) => resolveExit(code));
    });
    const quitRes = await (await fetch(`${BASE}/api/quit`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({})
    })).json();
    assert.equal(quitRes.ok, true);
    const exitCode = await exitPromise;
    assert.equal(exitCode, 0, `Expected daemon exit code 0, got ${exitCode}`);
  } finally {
    if (!daemonProc.killed && daemonProc.exitCode === null) {
      daemonProc.kill();
    }
    await mockCanvas.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 6: Native Antigravity sidecar canvas smoke test on isolated port 19641 + mock upstream
test("Test 6: Sidecar canvas on port 19641 serves injected console, preload.js, proxies GET/POST, enforces X-Sidecar-Token, and handles offline 503", async () => {
  const SIDECAR_PORT = 19641;
  const SIDECAR_BASE = `http://127.0.0.1:${SIDECAR_PORT}`;
  const SIDECAR_TOKEN = "tok-director-19641";

  const sdkCandidates = [
    join(homedir(), ".gemini", "antigravity", "lib", "node_modules"),
    "<USER_HOME>\\.gemini\\antigravity\\lib\\node_modules"
  ];
  const sdkRoot = sdkCandidates.find((p) => existsSync(join(p, "sidecar_sdk", "index.mjs"))) || sdkCandidates[0];
  const nodePath = process.env.NODE_PATH ? `${sdkRoot}${delimiter}${process.env.NODE_PATH}` : sdkRoot;

  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t6-"));
  const runtimePath = join(tmpDir, "runtime.json");
  const sidecarPrefsPath = join(tmpDir, "sidecar-prefs.json");
  const DIR_TOKEN = "a".repeat(64);
  writeFileSync(runtimePath, JSON.stringify({ pid: process.pid, port: 19540, token: DIR_TOKEN, startedAt: Date.now() }), "utf8");

  const received = [];
  const mockUpstream = await createMockServer((method, url, body, headers) => {
    received.push({ method, url, body, headers });
    const parsed = new URL(url, "http://127.0.0.1");
    if (method === "GET" && parsed.pathname === "/status") {
      return { body: { ok: true, version: "1.0.0", fsmState: "IDLE_MONITORING", onlineMask: 7, surfaces: {}, leases: {}, traces: [] } };
    }
    if (method === "GET" && parsed.pathname === "/probe") {
      return { body: { ok: true, detail: parsed.searchParams.get("detail") || "" } };
    }
    if (method === "GET" && parsed.pathname === "/api/catalog") {
      return { body: { ok: true, classes: [{ id: "sprite-hero", label: "精灵主角" }], objects: [], presets: [{ id: "prism-orchestra" }] } };
    }
    if (method === "GET" && parsed.pathname === "/api/presets") {
      return { body: { ok: true, presets: [{ id: "prism-orchestra" }] } };
    }
    if (method === "GET" && parsed.pathname === "/api/config") {
      return { body: { ok: true, config: { enabled: true, rosterSyncPolicy: "independent" } } };
    }
    if (method === "POST" && parsed.pathname === "/api/config") {
      return { body: { ok: true, config: { enabled: true, ...body }, queryTrace: parsed.searchParams.get("trace") || "" } };
    }
    if (method === "POST" && parsed.pathname === "/api/apply-preset") {
      return { body: { ok: true, preset: { id: body.presetId || "prism-orchestra" } } };
    }
    if (method === "POST" && parsed.pathname === "/api/cast") {
      return { body: { ok: true, scope: body.scope || "all", classId: body.classId, variant: body.variant, querySource: parsed.searchParams.get("source") || "" } };
    }
    if (method === "POST" && parsed.pathname === "/api/rehearse-relay") {
      return { body: { ok: true, rehearsing: true, durationMs: 4500 } };
    }
    if (method === "POST" && parsed.pathname === "/api/release-leases") {
      return { body: { ok: true, releasedEffects: 0 } };
    }
    if (method === "POST" && parsed.pathname === "/api/launch-pillars") {
      return { body: { ok: true, pillars: { desktop: { ok: true, alreadyOnline: true, launched: false, online: true } } } };
    }
    if (method === "POST" && parsed.pathname === "/api/quit") {
      return { body: { ok: true, message: "shutting_down" } };
    }
    if (method === "POST" && parsed.pathname === "/api/shutdown") {
      return { body: { ok: true, message: "shutting_down" } };
    }
    return { status: 404, body: { ok: false, error: `unexpected ${method} ${url}` } };
  });

  let upstreamClosed = false;
  let stderrBuf = "";
  const sidecarProc = spawn(
    process.execPath,
    [join(ROOT_DIR, "sidecars", "canvas", "main.mjs")],
    {
      cwd: join(ROOT_DIR, "sidecars", "canvas"),
      env: {
        ...process.env,
        NODE_PATH: nodePath,
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
        ANTIGRAVITY_CSRF_TOKEN: "test-csrf",
        ANTIGRAVITY_SIDECAR_WEB_PORT: String(SIDECAR_PORT),
        ANTIGRAVITY_SIDECAR_UI_TOKEN: SIDECAR_TOKEN,
        PET_DIRECTOR_URL: mockUpstream.url,
        PET_DIRECTOR_RUNTIME_PATH: runtimePath,
        PET_DIRECTOR_SIDECAR_PREFS_PATH: sidecarPrefsPath
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  sidecarProc.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  try {
    // Wait until sidecar HTTP server responds
    let ready = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (sidecarProc.exitCode !== null) {
        throw new Error(`Sidecar exited prematurely (code=${sidecarProc.exitCode}):\n${stderrBuf}`);
      }
      try {
        const res = await fetch(`${SIDECAR_BASE}/preload.js`);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await sleep(80);
    }
    assert.equal(ready, true, `Sidecar on :${SIDECAR_PORT} failed to start:\n${stderrBuf}`);

    // 1. GET / -> injected HTML with /preload.js, X-Sidecar-Token, dark-theme lock, narrow responsive CSS, and offline launch button
    const rootRes = await fetch(`${SIDECAR_BASE}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get("content-type") || "", /text\/html/i);
    const rootHtml = await rootRes.text();
    assert.match(rootHtml, /<script src="\/preload\.js"><\/script>/);
    assert.match(rootHtml, /X-Sidecar-Token/);
    assert.match(rootHtml, /启动导演台服务/);
    assert.match(rootHtml, /\/api\/sidecar-launch/);
    assert.match(rootHtml, /max-width:\s*760px/);
    assert.match(rootHtml, /max-width:\s*540px/);
    assert.match(rootHtml, /!important/);

    // 2. GET /console -> same injected HTML
    const consoleRes = await fetch(`${SIDECAR_BASE}/console`);
    assert.equal(consoleRes.status, 200);
    const consoleHtml = await consoleRes.text();
    assert.match(consoleHtml, /<script src="\/preload\.js"><\/script>/);

    // 3. GET /preload.js -> 200 JS
    const preloadRes = await fetch(`${SIDECAR_BASE}/preload.js`);
    assert.equal(preloadRes.status, 200);
    const preloadJs = await preloadRes.text();
    assert.match(preloadJs, /window\.sidecar/);

    // 4. GET /status, /probe (with query param), /api/catalog, /api/presets, /api/config
    const statusRes = await fetch(`${SIDECAR_BASE}/status`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.headers.get("cache-control"), "no-store");
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.fsmState, "IDLE_MONITORING");

    const probeJson = await (await fetch(`${SIDECAR_BASE}/probe?detail=yes`)).json();
    assert.equal(probeJson.ok, true);
    assert.equal(probeJson.detail, "yes");

    const catalogJson = await (await fetch(`${SIDECAR_BASE}/api/catalog`)).json();
    assert.equal(catalogJson.ok, true);
    assert.equal(catalogJson.presets[0].id, "prism-orchestra");

    const presetsJson = await (await fetch(`${SIDECAR_BASE}/api/presets`)).json();
    assert.equal(presetsJson.ok, true);

    const getCfgJson = await (await fetch(`${SIDECAR_BASE}/api/config`)).json();
    assert.equal(getCfgJson.ok, true);
    assert.equal(getCfgJson.config.rosterSyncPolicy, "independent");

    // 5. Unauthenticated POST -> 401
    const unauthCountBefore = received.length;
    const unauthRes = await fetch(`${SIDECAR_BASE}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(received.length, unauthCountBefore, "Unauthenticated POST must not reach upstream");

    const unauthLaunchRes = await fetch(`${SIDECAR_BASE}/api/sidecar-launch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(unauthLaunchRes.status, 401);

    // 6. Authenticated POSTs with X-Sidecar-Token -> 200
    const authHeaders = {
      "Content-Type": "application/json",
      "X-Sidecar-Token": SIDECAR_TOKEN
    };

    const postCfgRes = await fetch(`${SIDECAR_BASE}/api/config`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(postCfgRes.status, 200);
    const postCfgJson = await postCfgRes.json();
    assert.equal(postCfgJson.ok, true);
    assert.equal(postCfgJson.config.batonReturnCue, "jump");

    for (const [route, payload] of [
      ["/api/apply-preset", { presetId: "prism-orchestra" }],
      ["/api/cast?source=matrix", { scope: "all", classId: "sprite-hero", variant: "warrior" }],
      ["/api/rehearse-relay", {}],
      ["/api/release-leases", {}],
      ["/api/launch-pillars", {}],
      ["/api/quit", {}],
      ["/api/shutdown", {}]
    ]) {
      const r = await fetch(`${SIDECAR_BASE}${route}`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload)
      });
      assert.equal(r.status, 200, `Expected 200 on authenticated POST ${route}`);
      const j = await r.json();
      assert.equal(j.ok, true, `Expected ok:true on ${route}`);
      if (route.startsWith("/api/cast")) {
        assert.equal(j.querySource, "matrix", "Sidecar MUST preserve query string on POST requests (PYF-13)");
      }
    }

    // Verify sidecar forwarded X-DIR-Token from runtime.json to upstream daemon
    const lastCastReq = received.find((r) => r.method === "POST" && r.url.startsWith("/api/cast"));
    assert.equal(lastCastReq?.headers?.["x-dir-token"], DIR_TOKEN, "Sidecar MUST forward X-DIR-Token from runtime.json");

    // 6b. GET/POST /api/sidecar-prefs (autoLaunchDaemon opt-in persisted atomically UTF-8 no BOM, PYF-11 / M-24)
    const prefsDefault = await (await fetch(`${SIDECAR_BASE}/api/sidecar-prefs`)).json();
    assert.equal(prefsDefault.ok, true);
    assert.equal(prefsDefault.prefs.autoLaunchDaemon, false);

    const prefsUpdated = await (await fetch(`${SIDECAR_BASE}/api/sidecar-prefs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ autoLaunchDaemon: true })
    })).json();
    assert.equal(prefsUpdated.ok, true);
    assert.equal(prefsUpdated.prefs.autoLaunchDaemon, true);
    assert.equal(existsSync(sidecarPrefsPath), true);
    const prefsRaw = readFileSync(sidecarPrefsPath);
    assert.notEqual(prefsRaw[0], 0xef, "sidecar-prefs.json MUST NOT have UTF-8 BOM");
    assert.equal(JSON.parse(prefsRaw.toString("utf8")).autoLaunchDaemon, true);

    // 7. Authenticated POST /api/sidecar-launch while upstream is alive -> 200 alreadyRunning: true
    const launchRes = await fetch(`${SIDECAR_BASE}/api/sidecar-launch`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    });
    assert.equal(launchRes.status, 200);
    const launchJson = await launchRes.json();
    assert.equal(launchJson.ok, true);
    assert.equal(launchJson.alreadyRunning, true);

    // 8. When upstream daemon is offline -> GET /status returns 503 JSON, while /api/catalog & /api/presets return 200 local fallback
    await mockUpstream.close();
    upstreamClosed = true;
    const offlineRes = await fetch(`${SIDECAR_BASE}/status`);
    assert.equal(offlineRes.status, 503);
    const offlineJson = await offlineRes.json();
    assert.equal(offlineJson.ok, false);
    assert.equal(offlineJson.offline, true);

    const offlineCatalogRes = await fetch(`${SIDECAR_BASE}/api/catalog`);
    assert.equal(offlineCatalogRes.status, 200);
    const offlineCatalog = await offlineCatalogRes.json();
    assert.equal(offlineCatalog.ok, true);
    assert.equal(offlineCatalog.offlineFallback, true);
    assert.equal(offlineCatalog.presets.length, 6);
    assert.equal(offlineCatalog.aliases.length, 14);

    const offlinePresetsRes = await fetch(`${SIDECAR_BASE}/api/presets`);
    assert.equal(offlinePresetsRes.status, 200);
    const offlinePresets = await offlinePresetsRes.json();
    assert.equal(offlinePresets.ok, true);
    assert.equal(offlinePresets.offlineFallback, true);
    assert.equal(offlinePresets.presets.length, 6);
  } finally {
    if (!sidecarProc.killed && sidecarProc.exitCode === null) {
      sidecarProc.kill();
    }
    if (!upstreamClosed) {
      await mockUpstream.close();
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 7: Golden Rust stage-fx /status Snapshot Replay triggers autonomous STAGE_CHASING_RELAY -> RELAY_CELEBRATION -> IDLE_MONITORING (PYF-01 P0)
test("Test 7: Golden Rust stage-fx /status snapshot replay drives real autonomous relay lifecycle (PYF-01)", async () => {
  const specs = loadSpecs();
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t7-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");

  const desktopState = {
    character: "sprite-hero",
    variant: "gemini-neon",
    visible: true,
    opacity: 0.88,
    durableVisible: true,
    durableOpacity: 0.88
  };
  const desktopPatches = [];
  const desktopTriggers = [];

  // Exact Golden Rust stage-fx /status payload from specs/wire-contract.json
  const goldenStageStatus = structuredClone(specs.wireContract.expectedUpstreamFixtures.stageStatusGolden);
  let stageActive = false;

  const mockCanvas = await createMockServer((method, url) => {
    if (method === "GET" && url.startsWith("/api/presence")) {
      return { body: { ok: true, open: true, clients: 1 } };
    }
    if (method === "GET" && url.startsWith("/api/ext-prefs")) {
      return { body: { ok: true, id: "pet-stage-fx", prefs: { selectedId: "sprite-hero", variants: { "sprite-hero": "gemini-neon" } } } };
    }
    return { body: { ok: true } };
  });

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/config") {
      desktopPatches.push(body);
      if (body.releaseLease === true) {
        desktopState.visible = desktopState.durableVisible;
        desktopState.opacity = desktopState.durableOpacity;
        return { body: { ok: true, ...desktopState } };
      }
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      if (typeof body.opacity === "number") desktopState.opacity = body.opacity;
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/trigger") {
      desktopTriggers.push(body);
      return { body: { ok: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockStage = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") {
      if (stageActive) {
        return { body: goldenStageStatus };
      }
      return {
        body: {
          ok: true,
          aiSessionActive: false,
          visible: false,
          config: { skin: "arthropod", variant: "prism", opacity: 1 },
          actor: { chasing: false },
          frame: { fsmState: "IDLE_DORMANT", visible: false }
        }
      };
    }
    return { body: { ok: true } };
  });

  writeFileSync(bridgePath, JSON.stringify({ url: mockCanvas.url, token: "", pid: process.pid }), "utf8");
  writeFileSync(cfgPath, JSON.stringify({ celebrationMs: 120, pollIntervalMs: 500 }), "utf8");

  const daemon = createDirectorDaemon({
    httpPort: 19551,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "IDLE_MONITORING");
    assert.equal(daemon.buildStatusPayload().surfaces.stage.classId, "arthropod");
    assert.equal(daemon.buildStatusPayload().surfaces.stage.variant, "prism");

    // Flip Rust stage-fx to active chasing state (Golden fixture)
    stageActive = true;
    await daemon.pollOnce();
    const stRelay = daemon.buildStatusPayload();
    assert.equal(stRelay.fsmState, "STAGE_CHASING_RELAY", "Real Rust stage /status MUST trigger STAGE_CHASING_RELAY");
    assert.equal(stRelay.leases.desktop.active, true);
    assert.equal(desktopState.visible, false);
    assert.ok(desktopPatches.length >= 1);
    const leasePatch = desktopPatches[0];
    assert.equal(leasePatch.persist, false);
    assert.equal(leasePatch.leaseOwner, "pet-director");
    assert.equal(leasePatch.leaseTtlMs, 5000);
    assert.ok(typeof leasePatch.leaseId === "string" && leasePatch.leaseId.length > 0);

    // Flip Rust stage-fx back to idle -> RELAY_CELEBRATION -> restores desktop + emits wave
    stageActive = false;
    await daemon.pollOnce();
    const stCelebrate = daemon.buildStatusPayload();
    assert.equal(stCelebrate.fsmState, "RELAY_CELEBRATION");
    assert.equal(stCelebrate.leases.desktop.active, false);
    assert.equal(stCelebrate.leases.desktop.releasePending, false);
    assert.equal(desktopState.visible, true);
    assert.equal(desktopState.opacity, 0.88);
    assert.equal(desktopTriggers.length, 1);
    assert.equal(desktopTriggers[0].kind, "celebrate");
    assert.equal(desktopTriggers[0].text, "交棒回来啦");
    assert.notEqual(desktopTriggers[0].text, "baton_return_celebration");

    // Wait past celebrationMs (120ms) and poll -> IDLE_MONITORING
    await sleep(160);
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "IDLE_MONITORING");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockCanvas.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 8: Failed restore HTTP 500 retains pending lease (SC-01), suppresses premature wave (SC-02), and retries until 200 ACK (PYF-02 P0)
test("Test 8: Failed restore HTTP 500 retains releasePending lease, blocks premature wave, and commits on 200 ACK (PYF-02)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t8-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");

  const durableDesktop = { visible: true, opacity: 0.91 };
  const desktopState = { character: "sprite-hero", variant: "warrior", visible: true, opacity: 0.91 };
  let failRestore = true;
  let stageActive = false;
  let restoreAttempts = 0;
  const desktopTriggers = [];

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...desktopState, durableVisible: durableDesktop.visible, durableOpacity: durableDesktop.opacity } };
    }
    if (method === "POST" && url === "/api/config") {
      if (body.releaseLease === true) {
        restoreAttempts += 1;
        if (failRestore) {
          return { status: 500, body: { ok: false, error: "simulated_500" } };
        }
        desktopState.visible = durableDesktop.visible;
        desktopState.opacity = durableDesktop.opacity;
        return { body: { ok: true, ...desktopState } };
      }
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      if (typeof body.opacity === "number") desktopState.opacity = body.opacity;
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/trigger") {
      desktopTriggers.push(body);
      return { body: { ok: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockStage = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") {
      return {
        body: {
          ok: true,
          aiSessionActive: stageActive,
          config: { skin: "arthropod", variant: "prism", opacity: 1 },
          frame: { fsmState: stageActive ? "PERFORMING_CLICK" : "IDLE_DORMANT", visible: stageActive }
        }
      };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 19552,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.pollOnce();
    stageActive = true;
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().leases.desktop.active, true);
    assert.equal(desktopState.visible, false);

    // End stage chase while desktop restore returns HTTP 500
    stageActive = false;
    await daemon.pollOnce();
    const stFailed = daemon.buildStatusPayload();
    assert.ok(restoreAttempts >= 1);
    assert.equal(stFailed.leases.desktop.releasePending, true, "Failed restore MUST retain releasePending lease (SC-01)");
    assert.equal(desktopState.visible, false, "Desktop remained hidden during HTTP 500");
    assert.equal(desktopTriggers.length, 0, "Wave trigger MUST NOT fire when restore did not receive 200 ACK (SC-02)");

    // Recover desktop HTTP 200 -> next poll retries restore & commits deletion
    failRestore = false;
    await daemon.pollOnce();
    const stRecovered = daemon.buildStatusPayload();
    assert.equal(stRecovered.leases.desktop.active, false);
    assert.equal(stRecovered.leases.desktop.releasePending, false, "Pending lease MUST be committed after 200 ACK");
    assert.equal(desktopState.visible, true);
    assert.equal(desktopState.opacity, 0.91);
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 9: preLeaseState.visible === false skips batonReturnCue wave (SC-02)
test("Test 9: preLeaseState.visible === false skips batonReturnCue wave and preserves hidden user pet (SC-02)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t9-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");

  const desktopState = {
    character: "sprite-hero",
    variant: "blackcat",
    visible: false,
    opacity: 0.75,
    durableVisible: false,
    durableOpacity: 0.75
  };
  let stageActive = false;
  const desktopTriggers = [];

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/config") {
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      if (typeof body.opacity === "number") desktopState.opacity = body.opacity;
      return { body: { ok: true, ...desktopState } };
    }
    if (method === "POST" && url === "/api/trigger") {
      desktopTriggers.push(body);
      return { body: { ok: true } };
    }
    return { status: 404, body: { ok: false } };
  });

  const mockStage = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") {
      return {
        body: {
          ok: true,
          aiSessionActive: stageActive,
          frame: { fsmState: stageActive ? "CHASING_TARGET" : "IDLE_DORMANT", visible: stageActive }
        }
      };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 19553,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.pollOnce();
    stageActive = true;
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "STAGE_CHASING_RELAY");

    stageActive = false;
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "RELAY_CELEBRATION");
    assert.equal(desktopState.visible, false, "Hidden pet MUST remain hidden after restore");
    assert.equal(desktopTriggers.length, 0, "batonReturnCue wave MUST be skipped when preLeaseState.visible === false");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 10: mirror_all failed POST does NOT reverse-revert + slow pollIntervalMs >= 8500ms suppress + theme_only preserves target variant memory (PYF-10 & PYF-18)
test("Test 10: mirror_all failed POST prevents reverse-revert, dynamic suppress window >= 8500ms, and theme_only preserves target variant memory (PYF-10)", async () => {
  // 10a: Dynamic suppress window math for slow pollIntervalMs: 4000
  assert.ok(computeSuppressMirrorWindowMs({ pollIntervalMs: 4000 }) >= 8500);
  assert.equal(computeSuppressMirrorWindowMs({ pollIntervalMs: 4000 }), 8500);
  assert.equal(computeSuppressMirrorWindowMs({ pollIntervalMs: 600 }), 2500);

  // 10b: mirror_all failed POST does NOT commit lastObservedCast and does NOT reverse-revert source
  {
    const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t10a-"));
    const cfgPath = join(tmpDir, "settings.json");
    const bridgePath = join(tmpDir, "bridge.json");
    writeFileSync(cfgPath, JSON.stringify({ rosterSyncPolicy: "mirror_all", pollIntervalMs: 4000 }), "utf8");

    const desktopState = { character: "sprite-hero", variant: "warrior", visible: true, opacity: 1 };
    const stageState = { skin: "sprite-hero", variant: "warrior", visible: true, opacity: 1 };
    const desktopCasts = [];
    let stageFailPost = true;

    const mockDesktop = await createMockServer((method, url, body) => {
      if (method === "GET" && url === "/status") return { body: { ok: true, ...desktopState } };
      if (method === "POST" && url === "/api/config") {
        desktopCasts.push(body);
        if (body.character) desktopState.character = body.character;
        if (body.variant) desktopState.variant = body.variant;
        return { body: { ok: true, ...desktopState } };
      }
      return { body: { ok: true } };
    });

    const mockStage = await createMockServer((method, url, body) => {
      if (method === "GET" && url === "/status") return { body: { ok: true, ...stageState } };
      if (method === "POST" && url === "/api/config") {
        if (stageFailPost) {
          return { status: 500, body: { ok: false, error: "stage_write_failed" } };
        }
        if (body.skin) stageState.skin = body.skin;
        if (body.variant) stageState.variant = body.variant;
        return { body: { ok: true, ...stageState } };
      }
      return { body: { ok: true } };
    });

    const daemon = createDirectorDaemon({
      httpPort: 19554,
      configPath: cfgPath,
      desktopUrl: mockDesktop.url,
      stageUrl: mockStage.url,
      canvasBridgePath: bridgePath,
      canvasDataDir: tmpDir,
      exitOnQuit: false,
      exitOnAlreadyRunning: false
    });

    try {
      assert.equal(daemon.buildStatusPayload().suppressMirrorWindowMs, 8500);
      await daemon.pollOnce(); // baseline: desktop & stage both sprite-hero/warrior

      // User switches desktop to arthropod/prism; stage POST fails with 500
      desktopState.character = "arthropod";
      desktopState.variant = "prism";
      await daemon.pollOnce();

      // Even on subsequent polls while stage still reports sprite-hero/warrior, desktop must NOT be reverse-reverted!
      await daemon.pollOnce();
      assert.equal(desktopState.character, "arthropod");
      assert.equal(desktopState.variant, "prism");
      assert.equal(desktopCasts.length, 0, "Failed mirror POST to stage MUST NOT cause reverse-revert on desktop");
    } finally {
      await daemon.shutdownCleanly("test_done");
      await mockDesktop.close();
      await mockStage.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 10c: theme_only preserves target's remembered variant for the NEW class (PYF-18)
  {
    const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t10b-"));
    const cfgPath = join(tmpDir, "settings.json");
    const bridgePath = join(tmpDir, "bridge.json");
    writeFileSync(cfgPath, JSON.stringify({ rosterSyncPolicy: "theme_only", pollIntervalMs: 300 }), "utf8");

    const desktopState = {
      character: "sprite-hero",
      variant: "warrior",
      visible: true,
      opacity: 1,
      config: { character: "sprite-hero", variant: "warrior", variants: { "sprite-hero": "warrior", arthropod: "prism" } }
    };
    const stageState = {
      skin: "sprite-hero",
      variant: "blackcat",
      visible: true,
      opacity: 1,
      config: { skin: "sprite-hero", variant: "blackcat", variants: { "sprite-hero": "blackcat", arthropod: "limbo" } }
    };
    const stagePosts = [];

    const mockDesktop = await createMockServer((method, url) => {
      if (method === "GET" && url === "/status") return { body: { ok: true, ...desktopState } };
      return { body: { ok: true } };
    });

    const mockStage = await createMockServer((method, url, body) => {
      if (method === "GET" && url === "/status") return { body: { ok: true, ...stageState } };
      if (method === "POST" && url === "/api/config") {
        stagePosts.push(body);
        if (body.skin) stageState.skin = body.skin;
        if (body.variant) stageState.variant = body.variant;
        return { body: { ok: true, ...stageState } };
      }
      return { body: { ok: true } };
    });

    const daemon = createDirectorDaemon({
      httpPort: 19555,
      configPath: cfgPath,
      desktopUrl: mockDesktop.url,
      stageUrl: mockStage.url,
      canvasBridgePath: bridgePath,
      canvasDataDir: tmpDir,
      exitOnQuit: false,
      exitOnAlreadyRunning: false
    });

    try {
      await daemon.pollOnce(); // baseline

      // Switch desktop to arthropod/prism -> stage should adopt arthropod class with its OWN remembered variant 'limbo'!
      desktopState.character = "arthropod";
      desktopState.variant = "prism";
      desktopState.config.character = "arthropod";
      desktopState.config.variant = "prism";
      await daemon.pollOnce();

      assert.equal(stagePosts.length, 1);
      assert.equal(stagePosts[0].skin, "arthropod");
      assert.equal(stagePosts[0].variant, "limbo", "theme_only MUST use target's remembered variant for the new class");
    } finally {
      await daemon.shutdownCleanly("test_done");
      await mockDesktop.close();
      await mockStage.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

// Test 11: rehearse-relay concurrency mutex (SC-04), invalid (classId, variant) 400 guard, applyPreset enum forwarding, and /api/shutdown alias (PYF-04)
test("Test 11: Concurrent rehearse-relay mutex (SC-04), invalid variant 400 guard, applyPreset forwards valid enums, and /api/shutdown works", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t11-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");
  const PORT = 19556;
  const BASE = `http://127.0.0.1:${PORT}`;

  const desktopPosts = [];
  const stagePosts = [];
  const desktopState = { character: "sprite-hero", variant: "gemini-neon", visible: true, opacity: 1 };
  const stageState = { skin: "arthropod", variant: "prism", visible: true, opacity: 1 };

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") return { body: { ok: true, ...desktopState } };
    if (method === "POST" && url === "/api/config") {
      desktopPosts.push(body);
      if (typeof body.visible === "boolean") desktopState.visible = body.visible;
      return { body: { ok: true, ...desktopState } };
    }
    return { body: { ok: true } };
  });

  const mockStage = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") return { body: { ok: true, ...stageState } };
    if (method === "POST" && url === "/api/config") {
      stagePosts.push(body);
      return { body: { ok: true, ...stageState } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: PORT,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    canvasDataDir: tmpDir,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.start();
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": daemon.token };

    // 1. Invalid (classId, variant) rejected with 400 invalid_variant_for_class (PYF-04)
    const badCastRes = await fetch(`${BASE}/api/cast`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ scope: "all", classId: "sprite-hero", variant: "whale" })
    });
    assert.equal(badCastRes.status, 400);
    const badCastJson = await badCastRes.json();
    assert.equal(badCastJson.ok, false);
    assert.equal(badCastJson.error, "invalid_variant_for_class");

    // 2. applyPreset forwards valid Pillar 2/3 enums (ambientStyle, shadowMode, cursorMode, actorFxPolicy)
    const presetRes = await fetch(`${BASE}/api/apply-preset`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ presetId: "prism-orchestra", persist: true })
    });
    assert.equal(presetRes.status, 200);
    const dPresetPost = desktopPosts.find((p) => p.ambientStyle);
    const sPresetPost = stagePosts.find((p) => p.cursorMode);
    assert.equal(dPresetPost?.ambientStyle, "prism_halo");
    assert.equal(dPresetPost?.shadowMode, "stage_pedestal");
    assert.equal(sPresetPost?.cursorMode, "fx_pointer");
    assert.equal(sPresetPost?.actorFxPolicy, "stage_enhanced");

    // 3. Concurrent /api/rehearse-relay mutex guard (SC-04)
    const [r1, r2] = await Promise.all([
      fetch(`${BASE}/api/rehearse-relay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ phase1Ms: 300, phase2Ms: 200 })
      }),
      fetch(`${BASE}/api/rehearse-relay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ phase1Ms: 300, phase2Ms: 200 })
      })
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], "Concurrent rehearse-relay MUST allow 1 (200) and reject overlapping call (409)");

    // 4. POST /api/shutdown alias releases active lease and shuts down cleanly
    const shutRes = await fetch(`${BASE}/api/shutdown`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    });
    assert.equal(shutRes.status, 200);
    const shutJson = await shutRes.json();
    assert.equal(shutJson.ok, true);
    await sleep(120);
    assert.ok(desktopPosts.some((p) => p.releaseLease === true && p.persist === false), "Shutdown MUST send pure releaseLease before exit");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 12: Stale bridge.json dead PID skipped in < 50ms + integer updatedAt & aligned 14 legacy aliases (PYF-07 & PYF-04)
test("Test 12: Stale bridge.json dead PID skipped in < 50ms, integer updatedAt, and aligned legacy aliases (PYF-07 & PYF-04)", async () => {
  const specs = loadSpecs();
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t12-"));
  const bridgePath = join(tmpDir, "bridge.json");

  // Aligned 3 previously-diverged legacy aliases (PYF-04)
  assert.deepEqual(
    { classId: resolveCanonicalCast("prism-spirit", null, specs)?.classId, variant: resolveCanonicalCast("prism-spirit", null, specs)?.variant },
    { classId: "fantasy-actor", variant: "angel" }
  );
  assert.deepEqual(
    { classId: resolveCanonicalCast("cyber-cat", null, specs)?.classId, variant: resolveCanonicalCast("cyber-cat", null, specs)?.variant },
    { classId: "fantasy-actor", variant: "cat" }
  );
  assert.deepEqual(
    { classId: resolveCanonicalCast("gemini", null, specs)?.classId, variant: resolveCanonicalCast("gemini", null, specs)?.variant },
    { classId: "fantasy-actor", variant: "gemini-star" }
  );

  try {
    // Write stale bridge.json pointing to non-existent PID and blackhole non-routable URL
    writeFileSync(
      bridgePath,
      JSON.stringify({ url: "http://10.255.255.1:19999", token: "dead-tok", pid: 99999999 }),
      "utf8"
    );

    const adapters = createSurfaceAdapters(specs.endpoints, {
      canvasBridgePath: bridgePath,
      canvasDataDir: tmpDir,
      timeoutMs: 900
    });

    const t0 = Date.now();
    const pollRes = await adapters.canvas.poll();
    const elapsedMs = Date.now() - t0;
    assert.equal(pollRes.online, false);
    assert.match(pollRes.error || "", /dead pid/i);
    assert.ok(elapsedMs < 50, `Expected dead PID skip in < 50ms, took ${elapsedMs}ms`);

    // Offline cast writes integer ms updatedAt and monotonic rev
    const cast1 = await adapters.canvas.cast("fantasy-actor", "angel");
    assert.equal(cast1.ok, true);
    assert.equal(cast1.offlineFallback, true);
    const doc1 = JSON.parse(readFileSync(cast1.filePath, "utf8"));
    assert.equal(typeof doc1.updatedAt, "number", "updatedAt MUST be integer ms matching live-canvas host-runtime.mjs");
    assert.ok(Number.isInteger(doc1.updatedAt));
    assert.equal(doc1.rev, 1);

    const cast2 = await adapters.canvas.cast("fantasy-actor", "gemini-star");
    const doc2 = JSON.parse(readFileSync(cast2.filePath, "utf8"));
    assert.equal(doc2.rev, 2);
    assert.ok(doc2.updatedAt >= doc1.updatedAt);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 13: Automated route parity ui/console.html ⊆ sidecars/canvas/main.mjs ⊆ specs/wire-contract.json (PYF-08)
test("Test 13: Route parity ui/console.html <= sidecars/canvas/main.mjs <= specs/wire-contract.json (PYF-08)", () => {
  const specs = loadSpecs();
  const consoleHtml = readFileSync(join(ROOT_DIR, "ui", "console.html"), "utf8");
  const sidecarSrc = readFileSync(join(ROOT_DIR, "sidecars", "canvas", "main.mjs"), "utf8");
  const daemonSrc = readFileSync(join(ROOT_DIR, "server", "director-daemon.mjs"), "utf8");

  // 1. Extract all routes called in ui/console.html
  const uiRoutes = new Set();
  for (const m of consoleHtml.matchAll(/apiGet\(\s*["']([^"']+)["']\s*\)/g)) {
    uiRoutes.add(`GET ${m[1]}`);
  }
  for (const m of consoleHtml.matchAll(/apiPost\(\s*["']([^"']+)["']/g)) {
    uiRoutes.add(`POST ${m[1]}`);
  }
  assert.ok(uiRoutes.size >= 7, `Expected >= 7 UI routes, found ${uiRoutes.size}`);

  // 2. Extract all routes registered in sidecars/canvas/main.mjs
  const sidecarRoutes = new Set();
  for (const m of sidecarSrc.matchAll(/app\.page\(\s*["']([^"']+)["']/g)) {
    sidecarRoutes.add(`GET ${m[1]}`);
  }
  for (const m of sidecarSrc.matchAll(/app\.api\(\s*["']([^"']+)["'][\s\S]*?,\s*["'](GET|POST)["']\s*\)/g)) {
    sidecarRoutes.add(`${m[2]} ${m[1]}`);
  }

  // 3. Extract all routes declared in specs/wire-contract.json
  const contractRoutes = new Set(specs.wireContract.routes.map((r) => `${r.method} ${r.path}`));
  const sidecarLocalRoutes = new Set((specs.wireContract.sidecarLocalRoutes || []).map((r) => `${r.method} ${r.path}`));

  // Assert ui/console.html ⊆ sidecars/canvas/main.mjs
  for (const route of uiRoutes) {
    assert.ok(sidecarRoutes.has(route), `UI route '${route}' is missing in sidecars/canvas/main.mjs`);
    assert.ok(contractRoutes.has(route), `UI route '${route}' is missing in specs/wire-contract.json`);
  }

  // Assert sidecars/canvas/main.mjs (proxied routes) ⊆ specs/wire-contract.json
  for (const route of sidecarRoutes) {
    if (sidecarLocalRoutes.has(route)) continue;
    assert.ok(contractRoutes.has(route), `Sidecar proxied route '${route}' is missing in specs/wire-contract.json`);
  }

  // Assert every wire-contract route is proxied by sidecar AND present in director-daemon.mjs
  for (const route of contractRoutes) {
    assert.ok(sidecarRoutes.has(route), `Wire-contract route '${route}' is not proxied in sidecars/canvas/main.mjs`);
    const [, routePath] = route.split(" ");
    assert.ok(daemonSrc.includes(`"${routePath}"`), `Wire-contract route '${route}' not found in server/director-daemon.mjs`);
  }

  // Assert real /api/events SSE endpoint is declared in surface-endpoints.json & securityBaseline declared in wire-contract.json
  assert.equal(specs.endpoints.director.endpoints.events, "/api/events", "Real /api/events SSE endpoint must be declared in surface-endpoints.json");
  assert.equal(specs.wireContract.shutdownEndpoint, "/api/shutdown");
  assert.equal(specs.wireContract.securityBaseline?.corsWildcard, false);
  assert.equal(specs.wireContract.securityBaseline?.tokenHeader, "X-DIR-Token");
  assert.equal(specs.wireContract.securityBaseline?.runtimeFile, "runtime.json");
  assert.deepEqual(specs.wireContract.securityBaseline?.originAllowlist, ["127.0.0.1", "localhost"]);
});

// Test 14: Live HTTP POST /api/cast minimal-reticle skips canvas & desktop while casting stage (M-08 automated_live)
test("Test 14: Live HTTP POST /api/cast minimal-reticle with scope:all safely skips canvas & desktop and casts stage (M-08)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t14-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");
  const PORT = 19557;
  const BASE = `http://127.0.0.1:${PORT}`;

  let canvasPostCount = 0;
  let desktopPostCount = 0;
  const stagePosts = [];

  const mockCanvas = await createMockServer((method, url) => {
    if (method === "GET" && url.startsWith("/api/presence")) return { body: { ok: true, open: true, clients: 1 } };
    if (method === "GET" && url.startsWith("/api/ext-prefs")) return { body: { ok: true, prefs: { selectedId: "sprite-hero", variants: { "sprite-hero": "gemini-neon" } } } };
    if (method === "POST") {
      canvasPostCount += 1;
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  const mockDesktop = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") return { body: { ok: true, character: "sprite-hero", variant: "gemini-neon", visible: true, opacity: 1 } };
    if (method === "POST") {
      desktopPostCount += 1;
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  const mockStage = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") return { body: { ok: true, skin: "arthropod", variant: "prism", visible: true, opacity: 1 } };
    if (method === "POST" && url === "/api/config") {
      stagePosts.push(body);
      return { body: { ok: true, skin: body.skin, variant: body.variant } };
    }
    return { body: { ok: true } };
  });

  writeFileSync(bridgePath, JSON.stringify({ url: mockCanvas.url, token: "", pid: process.pid }), "utf8");

  const daemon = createDirectorDaemon({
    httpPort: PORT,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    canvasDataDir: tmpDir,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.start();
    const res = await fetch(`${BASE}/api/cast`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DIR-Token": daemon.token },
      body: JSON.stringify({ scope: "all", classId: "minimal-reticle" })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.resolved.stageOnly, true);
    assert.equal(data.results.canvas.skipped, true);
    assert.equal(data.results.canvas.reason, "stage_only_object");
    assert.equal(data.results.desktop.skipped, true);
    assert.equal(data.results.desktop.reason, "stage_only_object");
    assert.equal(data.results.stage.ok, true);
    assert.equal(canvasPostCount, 0, "canvas MUST NOT receive POST for stage-only minimal-reticle");
    assert.equal(desktopPostCount, 0, "desktop MUST NOT receive POST for stage-only minimal-reticle");
    assert.equal(stagePosts.length, 1);
    assert.equal(stagePosts[0].skin, "minimal-reticle");
    assert.equal(stagePosts[0].variant, "minimal-reticle");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockCanvas.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 15: MM-04 Loopback Zero-Trust Origin, Fetch-Metadata, runtime.json Token & Upstream Token Forwarding (PYF-12, M-16)
test("Test 15: MM-04 blocks cross-site Origin with 403, eliminates ACAO:*, enforces X-DIR-Token on browser POST, manages runtime.json, and forwards pillar tokens (M-16)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t15-"));
  const cfgPath = join(tmpDir, "settings.json");
  const runtimePath = join(tmpDir, "runtime.json");
  const desktopRuntimePath = join(tmpDir, "desktop-runtime.json");
  const stageRuntimePath = join(tmpDir, "stage-runtime.json");
  const PORT = 19558;
  const BASE = `http://127.0.0.1:${PORT}`;

  const DPET_TOK = "dpet-secret-token-01";
  const SFX_TOK = "sfx-secret-token-02";
  writeFileSync(desktopRuntimePath, JSON.stringify({ pid: process.pid, token: DPET_TOK }), "utf8");
  writeFileSync(stageRuntimePath, JSON.stringify({ pid: process.pid, token: SFX_TOK }), "utf8");

  let desktopTokenSeen = "";
  let stageTokenSeen = "";

  const mockDesktop = await createMockServer((method, url, _body, headers) => {
    desktopTokenSeen = headers["x-dpet-token"] || "";
    return { body: { ok: true, character: "sprite-hero", variant: "gemini-neon", visible: true, opacity: 1 } };
  });
  const mockStage = await createMockServer((method, url, _body, headers) => {
    stageTokenSeen = headers["x-sfx-token"] || "";
    return { body: { ok: true, skin: "arthropod", variant: "prism", visible: true, opacity: 1 } };
  });

  const daemon = createDirectorDaemon({
    httpPort: PORT,
    configPath: cfgPath,
    runtimePath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    desktopRuntimePath,
    stageRuntimePath,
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    canvasDataDir: tmpDir,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.start();

    // 1. runtime.json created atomically without UTF-8 BOM and contains 64-char hex token
    assert.equal(existsSync(runtimePath), true, "runtime.json must exist after daemon start");
    const rawRt = readFileSync(runtimePath);
    assert.notEqual(rawRt[0], 0xef, "runtime.json must not have UTF-8 BOM");
    const rt = JSON.parse(rawRt.toString("utf8"));
    assert.equal(rt.pid, process.pid);
    assert.equal(rt.port, PORT);
    assert.match(rt.token, /^[0-9a-f]{64}$/);
    assert.equal(typeof rt.startedAt, "number");

    // 2. Upstream surface adapters forward X-DPET-Token and X-SFX-Token
    assert.equal(desktopTokenSeen, DPET_TOK, "Desktop adapter MUST forward X-DPET-Token from runtime.json");
    assert.equal(stageTokenSeen, SFX_TOK, "Stage adapter MUST forward X-SFX-Token from runtime.json");

    // 3. Cross-site Origin -> 403 Forbidden & ZERO ACAO:*
    const evilGet = await fetch(`${BASE}/status`, {
      headers: { Origin: "https://evil.example" }
    });
    assert.equal(evilGet.status, 403);
    assert.equal(evilGet.headers.get("access-control-allow-origin"), null);
    assert.equal((await evilGet.json()).error, "forbidden_origin");

    const evilPost = await fetch(`${BASE}/api/config`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(evilPost.status, 403);
    assert.equal(evilPost.headers.get("access-control-allow-origin"), null);

    // 4. Sec-Fetch-Site: cross-site -> 403 Forbidden
    const crossSite = await fetch(`${BASE}/status`, {
      headers: { "Sec-Fetch-Site": "cross-site" }
    });
    assert.equal(crossSite.status, 403);

    // 5. Loopback Origin echoed cleanly (never *)
    const localGet = await fetch(`${BASE}/status`, {
      headers: { Origin: `http://127.0.0.1:${PORT}` }
    });
    assert.equal(localGet.status, 200);
    assert.equal(localGet.headers.get("access-control-allow-origin"), `http://127.0.0.1:${PORT}`);
    assert.notEqual(localGet.headers.get("access-control-allow-origin"), "*");

    // 6. Browser Origin POST without X-DIR-Token -> 401; with X-DIR-Token -> 200
    const noTokPost = await fetch(`${BASE}/api/config`, {
      method: "POST",
      headers: { Origin: `http://127.0.0.1:${PORT}`, "Content-Type": "application/json" },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(noTokPost.status, 401);

    const withTokPost = await fetch(`${BASE}/api/config`, {
      method: "POST",
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        "X-DIR-Token": rt.token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(withTokPost.status, 200);

    // 7. GET /console auto-injects window.__PET_DIRECTOR_TOKEN__ for same-origin browser use
    const consoleHtml = await (await fetch(`${BASE}/console`)).text();
    assert.ok(consoleHtml.includes(rt.token), "GET /console MUST auto-inject session token for same-origin browser use");

    // 8. Shutdown removes runtime.json cleanly
    await daemon.shutdownCleanly("test_shutdown");
    assert.equal(existsSync(runtimePath), false, "runtime.json MUST be removed cleanly on shutdown");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 16: POST /api/launch-pillars live behavior + ui/console.html inline JS syntax validation (M-17, WR-05)
test("Test 16: POST /api/launch-pillars reports alreadyOnline & missing exe cleanly, and ui/console.html inline JS parses via new Function()", async () => {
  // 1. Validate ui/console.html inline <script> syntax via new Function()
  const consoleHtml = readFileSync(join(ROOT_DIR, "ui", "console.html"), "utf8");
  const scripts = [...consoleHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.ok(scripts.length >= 1, "Expected at least 1 inline <script> in ui/console.html");
  for (const code of scripts) {
    assert.doesNotThrow(() => new Function(code), "Inline JS in ui/console.html MUST be syntactically valid");
  }
  assert.match(consoleHtml, /btnLaunchPillars/);
  assert.match(consoleHtml, /\/api\/launch-pillars/);

  // 2. Live POST /api/launch-pillars against isolated daemon (desktop online, stage offline with missing exe)
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t16-"));
  const cfgPath = join(tmpDir, "settings.json");
  const PORT = 19559;
  const BASE = `http://127.0.0.1:${PORT}`;

  const mockDesktop = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, character: "sprite-hero", variant: "gemini-neon", visible: true, opacity: 1 } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: PORT,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: "http://127.0.0.1:1",
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    canvasDataDir: tmpDir,
    pillarLaunchSpecs: {
      stage: { executable: join(tmpDir, "nonexistent-stage.exe"), args: [] }
    },
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.start();
    const res = await fetch(`${BASE}/api/launch-pillars`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DIR-Token": daemon.token },
      body: JSON.stringify({ pillars: ["desktop", "stage"], waitMs: 200 })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.pillars.desktop.ok, true);
    assert.equal(data.pillars.desktop.alreadyOnline, true);
    assert.equal(data.pillars.desktop.launched, false);
    assert.equal(data.pillars.desktop.online, true);
    assert.equal(data.pillars.stage.ok, false);
    assert.equal(data.pillars.stage.alreadyOnline, false);
    assert.equal(data.pillars.stage.launched, false);
    assert.equal(data.pillars.stage.online, false);
    assert.equal(data.pillars.stage.error, "executable_not_found");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Helper for raw HTTP requests with custom Host header (fetch forbids overriding Host)
function rawHttpRequest({ port, method = "GET", path: reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", rejectPromise);
    if (body !== null) req.write(body);
    req.end();
  });
}

// Test 17: LOOPBACK-AUTH v2 Server (#19 A1-A3) — Host check, no cross-port Origin reflection, no-Origin POST requires X-DIR-Token, /console no-store + no ACAO
test("Test 17: LOOPBACK-AUTH v2 rejects bad Host (403), cross-port loopback Origin (403), and no-Origin POST without X-DIR-Token (401)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t17-"));
  const cfgPath = join(tmpDir, "settings.json");
  const runtimePath = join(tmpDir, "runtime.json");

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    runtimePath,
    desktopUrl: "http://127.0.0.1:1",
    stageUrl: "http://127.0.0.1:1",
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    canvasDataDir: tmpDir,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const port = started.port;
    const base = `http://127.0.0.1:${port}`;

    // 1. Bad Host header (DNS rebinding) -> 403 bad_host
    const badHostStatus = await rawHttpRequest({
      port,
      method: "GET",
      path: "/status",
      headers: { Host: `evil.attacker.com:${port}` }
    });
    assert.equal(badHostStatus.status, 403);
    assert.equal(JSON.parse(badHostStatus.text).error, "bad_host");

    const badHostConsole = await rawHttpRequest({
      port,
      method: "GET",
      path: "/console",
      headers: { Host: `evil.attacker.com:${port}` }
    });
    assert.equal(badHostConsole.status, 403);
    assert.equal(badHostConsole.text.includes("__PET_DIRECTOR_TOKEN__"), false);

    // 2. Wrong-port loopback Origin -> 403 forbidden_origin + NO ACAO
    const crossPortOrigin = await fetch(`${base}/console`, {
      headers: { Origin: "http://localhost:3000" }
    });
    assert.equal(crossPortOrigin.status, 403);
    assert.equal(crossPortOrigin.headers.get("access-control-allow-origin"), null);
    assert.equal((await crossPortOrigin.json()).error, "forbidden_origin");

    // 3. Valid GET /console -> 200, Cache-Control: no-store, NO Access-Control-Allow-Origin
    const okConsole = await fetch(`${base}/console`);
    assert.equal(okConsole.status, 200);
    assert.equal(okConsole.headers.get("cache-control"), "no-store");
    assert.equal(okConsole.headers.get("access-control-allow-origin"), null);

    // 4. No-Origin POST without X-DIR-Token -> 401 unauthorized_token (#19 A3)
    const noOriginNoTok = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(noOriginNoTok.status, 401);
    assert.equal((await noOriginNoTok.json()).error, "unauthorized_token");

    // 5. POST with ?token= in query string only (no X-DIR-Token header) -> 401
    const queryTokPost = await fetch(`${base}/api/config?token=${encodeURIComponent(daemon.token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(queryTokPost.status, 401);

    // 6. No-Origin POST WITH X-DIR-Token -> 200
    const noOriginWithTok = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DIR-Token": daemon.token },
      body: JSON.stringify({ batonReturnCue: "jump" })
    });
    assert.equal(noOriginWithTok.status, 200);
  } finally {
    await daemon.shutdownCleanly("test_done");
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 18: LOOPBACK-AUTH v2 Client Discovery (#19 A4) — runtime.json non-default port + 401 re-read retry
test("Test 18: DirectorClient and surface-adapters discover non-default port/token from runtime.json and retry once on 401", async () => {
  const specs = loadSpecs();
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t18-"));
  const dirRtPath = join(tmpDir, "dir-runtime.json");
  const desktopRtPath = join(tmpDir, "desktop-runtime.json");
  const stageRtPath = join(tmpDir, "stage-runtime.json");

  let expectedDirTok = "dir-tok-v2-rotated";
  let dirAttempts = 0;
  const mockDirector = await createMockServer((method, url, body, headers) => {
    if (method === "POST" && url === "/api/config") {
      dirAttempts += 1;
      if (headers["x-dir-token"] !== expectedDirTok) {
        // Simulate peer having rotated token in runtime.json before retry
        writeFileSync(dirRtPath, JSON.stringify({ pid: process.pid, port: mockDirector.port, token: expectedDirTok, startedAt: Date.now() }), "utf8");
        return { status: 401, body: { ok: false, error: "unauthorized_token" } };
      }
      return { body: { ok: true, config: body } };
    }
    return { body: { ok: true, service: "pet-director", plugin: "pet-director" } };
  });

  let expectedDesktopTok = "dpet-tok-rotated";
  let desktopAttempts = 0;
  const mockDesktop = await createMockServer((method, url, _body, headers) => {
    desktopAttempts += 1;
    if (headers["x-dpet-token"] !== expectedDesktopTok) {
      writeFileSync(desktopRtPath, JSON.stringify({ pid: process.pid, port: mockDesktop.port, token: expectedDesktopTok, startedAt: Date.now() }), "utf8");
      return { status: 401, body: { ok: false, error: "unauthorized_token" } };
    }
    return { body: { ok: true, character: "sprite-hero", variant: "warrior", visible: true, opacity: 1 } };
  });

  let stageTokSeen = "";
  const mockStage = await createMockServer((_method, _url, _body, headers) => {
    stageTokSeen = headers["x-sfx-token"] || "";
    return { body: { ok: true, skin: "arthropod", variant: "prism", visible: true, opacity: 1 } };
  });

  try {
    // Seed initial runtime.json with non-default ephemeral ports and stale tokens for retry verification
    writeFileSync(dirRtPath, JSON.stringify({ pid: process.pid, port: mockDirector.port, token: "stale-dir-tok", startedAt: Date.now() }), "utf8");
    writeFileSync(desktopRtPath, JSON.stringify({ pid: process.pid, port: mockDesktop.port, token: "stale-dpet-tok", startedAt: Date.now() }), "utf8");
    writeFileSync(stageRtPath, JSON.stringify({ pid: process.pid, port: mockStage.port, token: "sfx-live-tok", startedAt: Date.now() }), "utf8");

    const client = new DirectorClient({ port: 19540, runtimePath: dirRtPath });
    assert.equal(client.port, mockDirector.port, "DirectorClient must discover non-default port from runtime.json");
    const cfgOut = await client.setConfig({ batonReturnCue: "jump" });
    assert.equal(cfgOut.ok, true);
    assert.equal(dirAttempts, 2, "DirectorClient must re-read runtime.json and retry once on 401");

    const adapters = createSurfaceAdapters(specs.endpoints, {
      desktopRuntimePath: desktopRtPath,
      stageRuntimePath: stageRtPath,
      canvasBridgePath: join(tmpDir, "missing-bridge.json")
    });
    const dRes = await adapters.desktop.poll();
    assert.equal(dRes.online, true, "Desktop adapter must discover non-default port & retry on 401");
    assert.equal(desktopAttempts, 2);

    const sRes = await adapters.stage.poll();
    assert.equal(sRes.online, true, "Stage adapter must discover non-default port from runtime.json");
    assert.equal(stageTokSeen, "sfx-live-tok");
  } finally {
    await mockDirector.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 19: EADDRINUSE identity verification — decoy server causes non-zero exit; real pet-director causes exit 0
test("Test 19: EADDRINUSE rejects non-pet-director decoy with non-zero exit and allows real pet-director exit 0", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t19-"));
  const decoy = await createMockServer((_m, _u) => ({ body: { ok: true, service: "unrelated-decoy" } }));
  const realFake = await createMockServer((_m, url) => {
    if (url === "/health") return { body: { ok: true, service: "pet-director", plugin: "pet-director", pid: 99999, buildId: "dev" } };
    return { body: { ok: true } };
  });

  try {
    const runDaemon = (port, name) =>
      new Promise((resolveRun) => {
        const child = spawn(
          process.execPath,
          [
            join(ROOT_DIR, "server", "director-daemon.mjs"),
            "--http-port",
            String(port),
            "--config-path",
            join(tmpDir, `${name}.json`)
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
        child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
        child.once("exit", (code) => resolveRun({ status: code, stdout, stderr }));
      });

    const decoyRun = await runDaemon(decoy.port, "decoy");
    assert.notEqual(decoyRun.status, 0, "EADDRINUSE against non-pet-director service MUST exit non-zero");

    const realRun = await runDaemon(realFake.port, "real");
    assert.equal(realRun.status, 0, `EADDRINUSE against real pet-director /health MUST exit 0 (stderr=${realRun.stderr})`);
  } finally {
    await decoy.close();
    await realFake.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 20: CONFIG-PATCH v2 Pure Release (#19 B4) + No Redundant 600ms Re-apply Storm & Live Heartbeat Renewal (A-02)
test("Test 20: buildRestorePatch omits state fields (#19 B4) and unchanged steady polls do not reset updatedAt or storm desktop-pet (A-02)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t20-"));
  const cfgPath = join(tmpDir, "settings.json");
  const desktopPatches = [];
  let stageActive = true;

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, character: "sprite-hero", variant: "warrior", visible: true, opacity: 0.9, durableVisible: true, durableOpacity: 0.9 } };
    }
    if (method === "POST" && url === "/api/config") {
      desktopPatches.push(body);
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });
  const mockStage = await createMockServer((_m, url) => {
    if (url === "/status") {
      return { body: { ok: true, aiSessionActive: stageActive, config: { skin: "arthropod", variant: "prism", opacity: 1 }, frame: { fsmState: stageActive ? "CHASING_TARGET" : "STANDBY", visible: stageActive } } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    leaseHeartbeatMs: 200,
    leaseTtlMs: 1000,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.pollOnce(); // acquire lease
    const afterAcquireCount = desktopPatches.length;
    assert.equal(afterAcquireCount, 1, "Initial acquire must send exactly 1 patch");

    // Immediate repeated polls before leaseHeartbeatMs (200ms) must NOT spam redundant patches!
    await daemon.pollOnce();
    await daemon.pollOnce();
    assert.equal(desktopPatches.length, 1, "Unchanged steady polls must NOT re-send redundant patches (A-02)");

    // After leaseHeartbeatMs (200ms), heartbeat renewal fires with SAME leaseId
    await sleep(240);
    await daemon.pollOnce();
    assert.equal(desktopPatches.length, 2, "Heartbeat renewal must fire once after leaseHeartbeatMs");
    assert.equal(desktopPatches[1].leaseId, desktopPatches[0].leaseId, "Renewal must reuse same leaseId (#19 B5)");
    assert.equal(desktopPatches[1].persist, false);

    // Release -> pure releaseLease payload with NO visible/opacity fields (#19 B4)
    stageActive = false;
    await daemon.pollOnce();
    const relPatch = desktopPatches[desktopPatches.length - 1];
    assert.equal(relPatch.releaseLease, true);
    assert.equal(relPatch.persist, false);
    assert.equal(relPatch.leaseId, desktopPatches[0].leaseId);
    assert.equal("visible" in relPatch, false, "releaseLease patch MUST NOT carry visible (#19 B4)");
    assert.equal("opacity" in relPatch, false, "releaseLease patch MUST NOT carry opacity (#19 B4)");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 21: A-01 releaseAllLeasesNow does not re-acquire + A-03 apply-preset try/finally + disable clears rehearsal
test("Test 21: releaseAllLeasesNow stays released under auto_tuck_hide (A-01), apply-preset recovers on throw (A-03), disable clears rehearsal", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t21-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");

  const mockCanvas = await createMockServer((_m, url) => {
    if (url.startsWith("/api/presence")) return { body: { ok: true, canvasOpen: true, activeCount: 1 } };
    return { body: { ok: true, id: "pet-stage-fx", prefs: { selectedId: "arthropod", variants: { arthropod: "prism" } } } };
  });
  const mockDesktop = await createMockServer(() => ({
    body: { ok: true, character: "arthropod", variant: "prism", visible: true, opacity: 1, durableVisible: true, durableOpacity: 1 }
  }));
  const mockStage = await createMockServer(() => ({
    body: { ok: true, aiSessionActive: false, config: { skin: "arthropod", variant: "prism", opacity: 1 }, frame: { fsmState: "STANDBY", visible: false } }
  }));
  writeFileSync(bridgePath, JSON.stringify({ url: mockCanvas.url, token: "", pid: process.pid }), "utf8");

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const base = `http://127.0.0.1:${started.port}`;
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": daemon.token };

    // Enable auto_tuck_hide with canvas open -> lease acquired
    await fetch(`${base}/api/config`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ canvasOpenDesktopPolicy: "auto_tuck_hide" })
    });
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().leases.desktop.active, true);

    // Emergency release MUST NOT immediately re-acquire lease (A-01)
    const relRes = await (await fetch(`${base}/api/release-leases`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    })).json();
    assert.equal(relRes.ok, true);
    assert.equal(relRes.fsmState, "MANUAL_OVERRIDE");
    assert.equal(relRes.leases.desktop.active, false, "Lease must remain released after /api/release-leases (A-01)");

    // Rehearsal started -> disable clears rehearsal timers & sets rehearsing=false (A-03)
    const rehRes = await (await fetch(`${base}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 5000, phase2Ms: 2000 })
    })).json();
    assert.equal(rehRes.ok, true);
    assert.equal(daemon.buildStatusPayload().rehearsing, true);

    await fetch(`${base}/api/config`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ enabled: false })
    });
    assert.equal(daemon.buildStatusPayload().rehearsing, false, "Disabling director must clear active rehearsal (A-03)");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockCanvas.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 22: Offline hysteresis (no single-poll false DEGRADED_PARTIAL) + D-08 real stage-fx states + downstream all-fail != ok:true
test("Test 22: Offline hysteresis prevents single-poll DEGRADED_PARTIAL, ACTIVE_STAGE_STATES covers real stage-fx states (D-08), all-fail returns 502 ok:false", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t22-"));
  const cfgPath = join(tmpDir, "settings.json");
  const bridgePath = join(tmpDir, "bridge.json");

  // 1. D-08 real stage-fx active states coverage
  for (const st of ["CHASING_TARGET", "PERFORMING_MOVE", "PERFORMING_HOLD", "PERFORMING_TYPING", "PERFORMING_VERDICT", "MANUAL_TAKEOVER_CUE"]) {
    assert.equal(ACTIVE_STAGE_STATES.has(st), true, `ACTIVE_STAGE_STATES must include real stage-fx state '${st}' (D-08)`);
  }

  let desktopFail = false;
  let stageFsm = "STANDBY";
  const mockCanvas = await createMockServer((_m, url) => {
    if (url.startsWith("/api/presence")) return { body: { ok: true, canvasOpen: false } };
    return { body: { ok: true, id: "pet-stage-fx", prefs: { selectedId: "arthropod", variants: { arthropod: "prism" } } } };
  });
  const mockDesktop = await createMockServer(() => {
    if (desktopFail) return { status: 500, body: { ok: false, error: "transient_500" } };
    return { body: { ok: true, character: "arthropod", variant: "prism", visible: true, opacity: 1 } };
  });
  const mockStage = await createMockServer(() => ({
    body: { ok: true, aiSessionActive: false, config: { skin: "arthropod", variant: "prism", opacity: 1 }, frame: { fsmState: stageFsm, visible: stageFsm !== "STANDBY" } }
  }));
  writeFileSync(bridgePath, JSON.stringify({ url: mockCanvas.url, token: "", pid: process.pid }), "utf8");

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: bridgePath,
    offlineHysteresisPolls: 2,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const base = `http://127.0.0.1:${started.port}`;
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": daemon.token };

    assert.equal(daemon.buildStatusPayload().fsmState, "IDLE_MONITORING");

    // Single transient failure -> hysteresis keeps IDLE_MONITORING
    desktopFail = true;
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "IDLE_MONITORING", "Single transient failure must NOT flip to DEGRADED_PARTIAL");

    // Second consecutive failure -> flips to DEGRADED_PARTIAL
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "DEGRADED_PARTIAL", "Two consecutive failures must flip to DEGRADED_PARTIAL");

    // Downstream all-fail on /api/cast (scope: desktop while desktop returns 500) -> 502 ok:false
    const failCastRes = await fetch(`${base}/api/cast`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ scope: "desktop", classId: "arthropod", variant: "prism" })
    });
    assert.equal(failCastRes.status, 502);
    const failCastJson = await failCastRes.json();
    assert.equal(failCastJson.ok, false);
    assert.equal(failCastJson.error, "all_targets_failed");

    // Recovery + real stage-fx PERFORMING_TYPING triggers STAGE_CHASING_RELAY
    desktopFail = false;
    stageFsm = "PERFORMING_TYPING";
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "STAGE_CHASING_RELAY");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockCanvas.close();
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 23: BUILD-ID (#19 C1-C2) — /health and /status expose buildId & startedAt; readBuildInfo reads build-info.json
test("Test 23: /health and /status expose buildId and startedAt, and readBuildInfo parses build-info.json", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t23-"));
  const cfgPath = join(tmpDir, "settings.json");

  const devInfo = readBuildInfo(tmpDir);
  assert.equal(devInfo.buildId, "dev");

  writeFileSync(
    join(tmpDir, "build-info.json"),
    JSON.stringify({ plugin: "pet-director", version: "1.0.0", buildId: "abc123deadbeef", builtAt: "2026-12-03T00:00:00Z" }),
    "utf8"
  );
  const customInfo = readBuildInfo(tmpDir);
  assert.equal(customInfo.buildId, "abc123deadbeef");

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: "http://127.0.0.1:1",
    stageUrl: "http://127.0.0.1:1",
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const base = `http://127.0.0.1:${started.port}`;

    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.service, "pet-director");
    assert.equal(health.plugin, "pet-director");
    assert.equal(typeof health.buildId, "string");
    assert.ok(health.buildId.length > 0);
    assert.equal(typeof health.startedAt, "number");

    const status = await (await fetch(`${base}/status`)).json();
    assert.equal(status.buildId, health.buildId);
    assert.equal(status.startedAt, health.startedAt);
    assert.equal(status.service, "pet-director");
  } finally {
    await daemon.shutdownCleanly("test_done");
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 24: Regression for #38 — rehearse-relay -> release-leases (while stage active) -> rehearse-relay MUST execute exitStep.effects and hide desktop
test("Test 24: rehearse-relay after release-leases while stage is active executes manual_override_end effects and hides desktop (#38)", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t24-"));
  const cfgPath = join(tmpDir, "settings.json");

  const durableDesktop = { visible: true, opacity: 1 };
  const desktopState = { visible: true, opacity: 1 };
  const desktopPatches = [];
  let stageActive = false;

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return {
        body: {
          ok: true,
          character: "sprite-hero",
          variant: "warrior",
          visible: desktopState.visible,
          opacity: desktopState.opacity,
          durableVisible: durableDesktop.visible,
          durableOpacity: durableDesktop.opacity
        }
      };
    }
    if (method === "POST" && url === "/api/config") {
      desktopPatches.push(body);
      if (body.releaseLease === true) {
        desktopState.visible = durableDesktop.visible;
        desktopState.opacity = durableDesktop.opacity;
      } else if (typeof body.visible === "boolean") {
        desktopState.visible = body.visible;
      }
      return { body: { ok: true, ...desktopState } };
    }
    return { body: { ok: true } };
  });

  const mockStage = await createMockServer((method, url) => {
    if (method === "GET" && url === "/status") {
      return {
        body: {
          ok: true,
          aiSessionActive: stageActive,
          config: { skin: "arthropod", variant: "prism", opacity: 1 },
          frame: { fsmState: stageActive ? "CHASING_TARGET" : "STANDBY", visible: stageActive }
        }
      };
    }
    if (method === "POST" && url === "/api/preview") {
      stageActive = true;
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const base = `http://127.0.0.1:${started.port}`;
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": daemon.token };

    // 1. First rehearse-relay -> hides desktop and activates stage preview
    const r1 = await (await fetch(`${base}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 2000, phase2Ms: 500 })
    })).json();
    assert.equal(r1.ok, true);
    assert.equal(desktopState.visible, false);

    // 2. Release leases while stage is STILL active -> enters MANUAL_OVERRIDE, desktop visible again
    const rel = await (await fetch(`${base}/api/release-leases`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    })).json();
    assert.equal(rel.ok, true);
    assert.equal(rel.fsmState, "MANUAL_OVERRIDE");
    assert.equal(desktopState.visible, true);

    // 3. Poll while stage is active -> aiControlActive becomes true in FSM (deferred during MANUAL_OVERRIDE)
    await daemon.pollOnce();
    assert.equal(daemon.buildStatusPayload().fsmState, "MANUAL_OVERRIDE");
    assert.equal(desktopState.visible, true);

    const patchCountBeforeSecondRehearsal = desktopPatches.length;

    // 4. Second rehearse-relay while stage is still active -> MUST send hide patch and hide desktop!
    const r2 = await (await fetch(`${base}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 500, phase2Ms: 200 })
    })).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.fsmState, "STAGE_CHASING_RELAY");
    assert.ok(desktopPatches.length > patchCountBeforeSecondRehearsal, "Second rehearsal MUST dispatch desktop hide patch");
    assert.equal(desktopState.visible, false, "Desktop MUST be hidden on second rehearsal after MANUAL_OVERRIDE (#38)");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 25: Phase 5 — Attention-Channels O(N) Focus Stack + Asymmetric Hysteresis (#109 v3-A)
test("Test 25: P5-FOCUS-01 attention-channels O(N) acyclic focus stack and asymmetric exitHoldMs/minDwellMs hysteresis", () => {
  const specs = loadSpecs();
  assert.ok(specs.attentionChannels, "specs.attentionChannels must be loaded");
  assert.equal(specs.attentionChannels.yieldPolicies.desktop.onPreempt.AMBIENT_MAY_DUCK, "coexist");
  assert.equal(specs.attentionChannels.yieldPolicies.canvas.onPreempt.TRANSIENT_EXCLUSIVE, "coexist");

  // Priority order: desktop_stage (80) > ide_focus (40) > ambient_desktop (10)
  const stackBoth = resolveFocusStack(["ambient_desktop", "ide_focus", "desktop_stage"], specs.attentionChannels);
  assert.equal(stackBoth.dominantChannel.id, "desktop_stage");
  assert.equal(stackBoth.decisions.desktop.action, "auto_yield_hide");
  assert.equal(stackBoth.decisions.canvas.action, "coexist");

  // Asymmetric hysteresis on CANVAS_FOCUS_TUCK: enterDelayMs=0 (immediate), exit requires minDwellMs=350 + exitHoldMs=450
  const fsm = createDirectorFsm(specs, { canvasOpenDesktopPolicy: "auto_tuck_hide" }, { focusHysteresis: true });
  fsm.step({ type: "boot_complete", surfaceMask: 7, canvasOpen: false }, 1000);
  const enterRes = fsm.step({ type: "canvas_open", surfaceMask: 7, desktopState: { visible: true, opacity: 1 } }, 1100);
  assert.equal(enterRes.state, "CANVAS_FOCUS_TUCK", "enterDelayMs=0 must enter CANVAS_FOCUS_TUCK immediately");

  // Brief canvas close 100ms later -> held by hysteresis
  const flapClose = fsm.step({ type: "canvas_close", surfaceMask: 7 }, 1200);
  assert.equal(flapClose.state, "CANVAS_FOCUS_TUCK", "Hysteresis must hold CANVAS_FOCUS_TUCK during exitHoldMs");

  // Tick at +200ms (still < exitHoldMs=450) -> still held
  const holdTick = fsm.step({ type: "tick" }, 1400);
  assert.equal(holdTick.state, "CANVAS_FOCUS_TUCK");

  // Tick at +500ms (>= minDwellMs=350 and >= exitHoldMs=450) -> cleanly releases
  const relTick = fsm.step({ type: "tick" }, 1700);
  assert.equal(relTick.state, "IDLE_MONITORING", "Hysteresis must release once minDwellMs + exitHoldMs elapsed");
  assert.equal(relTick.leases.desktop, null);
});

// Test 26: Phase 5 — Bounded MANUAL_OVERRIDE Auto-Release + Bumpless Transfer + Explicit Lock (#109 v3-A)
test("Test 26: P5-OVERRIDE-01 bounded MANUAL_OVERRIDE auto-releases after quiet window with Bumpless Transfer and supports explicit lock", () => {
  const specs = loadSpecs();
  const fsm = createDirectorFsm(specs, { aiControlDesktopPolicy: "auto_yield_hide" }, {
    manualOverrideQuietReleaseMs: 5000,
    manualOverrideMaxMs: 15000
  });
  fsm.step({ type: "boot_complete", surfaceMask: 7 }, 1000);
  fsm.step({ type: "manual_override", active: true, reason: "user_release" }, 2000);
  assert.equal(fsm.getState().state, "MANUAL_OVERRIDE");

  // Before 5000ms quiet -> remains in MANUAL_OVERRIDE (preserves Phase 2 Fix A-01)
  fsm.step({ type: "surface_poll", surfaceMask: 7, aiControlActive: false, desktopState: { visible: true, opacity: 0.65 } }, 5000);
  assert.equal(fsm.getState().state, "MANUAL_OVERRIDE");

  // At 5000ms quiet -> auto-releases to IDLE_MONITORING
  const autoRel = fsm.step({ type: "surface_poll", surfaceMask: 7, aiControlActive: false, desktopState: { visible: true, opacity: 0.65 } }, 7001);
  assert.equal(autoRel.state, "IDLE_MONITORING");
  assert.equal(autoRel.decision, "manual_override_auto_released");

  // Bumpless Transfer: next lease resamples fresh durable desktopState (opacity=0.65)
  const nextLease = fsm.step({ type: "ai_control_active", surfaceMask: 7, desktopState: { visible: true, opacity: 0.65 } }, 7100);
  assert.equal(nextLease.leases.desktop.preLeaseState.opacity, 0.65);

  // Explicit locked:true does NOT auto-release even after 20s
  fsm.step({ type: "manual_override", active: true, locked: true, reason: "pin" }, 8000);
  fsm.step({ type: "tick" }, 30000);
  assert.equal(fsm.getState().state, "MANUAL_OVERRIDE");
  assert.equal(fsm.getState().manualOverrideLocked, true);
});

// Test 27: Phase 5 — Monotonic Fencing Token + Safe 409 stale_fence_token Handling (#109 v3-A2)
test("Test 27: P5-FENCE-01 lease operations attach monotonic fence {bootId,seq} and 409 stale_fence_token is safely ignored", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t27-"));
  const cfgPath = join(tmpDir, "settings.json");
  const seenFences = [];
  let stageActive = true;

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, character: "sprite-hero", variant: "gemini-classic", visible: true, opacity: 1 } };
    }
    if (method === "POST" && url === "/api/config") {
      if (body.fence) seenFences.push(body.fence);
      if (body.releaseLease) {
        return { status: 409, body: { ok: false, error: "stale_fence_token" } };
      }
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });
  const mockStage = await createMockServer((_m, url) => {
    if (url === "/status") {
      return { body: { ok: true, aiSessionActive: stageActive, config: { skin: "sprite-hero", variant: "gemini-classic", opacity: 1 }, frame: { fsmState: stageActive ? "CHASING_TARGET" : "STANDBY", visible: stageActive } } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    disableUpstreamSse: true,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    await daemon.pollOnce();
    assert.ok(seenFences.length >= 1);
    assert.equal(typeof seenFences[0].bootId, "string");
    assert.ok(seenFences[0].seq >= 1);

    stageActive = false;
    await daemon.pollOnce();
    assert.ok(seenFences.length >= 2);
    assert.ok(seenFences[1].seq > seenFences[0].seq, "Fencing seq must be strictly monotonic");
    assert.equal(daemon.buildStatusPayload().leases.desktop.releasePending, false, "409 stale_fence_token must not spin retries");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 28: Phase 5 — 2PC Handoff (/api/handoff/prepare + 40ms overlap + graceful fallback) & Chinese Baton Cue (#109 v3-B)
test("Test 28: P5-2PC-01 rehearse-relay calls /api/handoff/prepare with anchor, degrades gracefully on 500, and sends Chinese baton cue", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t28-"));
  const cfgPath = join(tmpDir, "settings.json");

  let failPrepare = false;
  const prepareCalls = [];
  const previewCalls = [];
  const desktopHideTransitions = [];
  const desktopTriggers = [];

  const mockDesktop = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return {
        body: {
          ok: true,
          character: "sprite-hero",
          variant: "gemini-classic",
          visible: true,
          opacity: 1,
          durableVisible: true,
          durableOpacity: 1,
          anchor: { x: 1800, y: 920, w: 340, h: 310, dpiScale: 2, facing: -1 }
        }
      };
    }
    if (method === "POST" && url === "/api/config") {
      if (body.visible === false && body.transition) desktopHideTransitions.push(body.transition);
      return { body: { ok: true } };
    }
    if (method === "POST" && url === "/api/trigger") {
      desktopTriggers.push(body);
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  const mockStage = await createMockServer((method, url, body) => {
    if (method === "GET" && url === "/status") {
      return { body: { ok: true, aiSessionActive: false, config: { skin: "sprite-hero", variant: "gemini-classic", opacity: 1 }, frame: { fsmState: "STANDBY", visible: false } } };
    }
    if (method === "POST" && url === "/api/handoff/prepare") {
      prepareCalls.push(body);
      if (failPrepare) return { status: 500, body: { ok: false, error: "prepare_failed" } };
      return { body: { ok: true, ready: true, handoffId: body.handoffId } };
    }
    if (method === "POST" && url === "/api/preview") {
      previewCalls.push(body);
      return { body: { ok: true } };
    }
    return { body: { ok: true } };
  });

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: mockDesktop.url,
    stageUrl: mockStage.url,
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    disableUpstreamSse: true,
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const base = `http://127.0.0.1:${started.port}`;
    const authHeaders = { "Content-Type": "application/json", "X-DIR-Token": daemon.token };

    const r1 = await (await fetch(`${base}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 120, phase2Ms: 120 })
    })).json();
    assert.equal(r1.ok, true);
    assert.equal(prepareCalls.length, 1);
    assert.equal(prepareCalls[0].fromAnchor.x, 1800);
    assert.equal(prepareCalls[0].fromAnchor.y, 920);
    assert.equal(previewCalls[0].fromAnchor.x, 1800);
    assert.equal(desktopHideTransitions[0].delayMs, 40, "Prepared 2PC handoff must use 40ms overlap");

    await sleep(320);
    assert.ok(desktopTriggers.length >= 1, "Baton return trigger must fire after rehearsal");
    assert.equal(desktopTriggers[0].kind, "celebrate");
    assert.equal(desktopTriggers[0].text, "交棒回来啦");
    assert.notEqual(desktopTriggers[0].text, "baton_return_celebration");

    failPrepare = true;
    const r2 = await (await fetch(`${base}/api/rehearse-relay`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ phase1Ms: 120, phase2Ms: 120 })
    })).json();
    assert.equal(r2.ok, true);
    assert.equal(desktopHideTransitions[1].delayMs, 0, "Failed prepare must degrade gracefully to delayMs=0");
  } finally {
    await daemon.shutdownCleanly("test_done");
    await mockDesktop.close();
    await mockStage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 29: Phase 5 — Director GET /api/events SSE (LOOPBACK-AUTH v2 + state_snapshot) + 5000ms Slow Reconcile + Chinese display (#109 v3-C)
test("Test 29: P5-SSE-01 GET /api/events enforces LOOPBACK-AUTH v2, sends state_snapshot with Chinese display, and defaults to 5000ms slow reconcile", async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t29-"));
  const cfgPath = join(tmpDir, "settings.json");

  const daemon = createDirectorDaemon({
    httpPort: 0,
    configPath: cfgPath,
    desktopUrl: "http://127.0.0.1:1",
    stageUrl: "http://127.0.0.1:1",
    canvasBridgePath: join(tmpDir, "missing-bridge.json"),
    exitOnQuit: false,
    exitOnAlreadyRunning: false
  });

  try {
    const started = await daemon.start();
    const port = started.port;
    const base = `http://127.0.0.1:${port}`;

    const st = await (await fetch(`${base}/status`)).json();
    assert.equal(st.reconcileIntervalMs, 5000);
    assert.equal(typeof st.display?.stateLabel, "string");
    assert.equal(typeof st.display?.storyLine, "string");
    assert.ok(st.display.stateLabel.length > 0);

    const badHost = await rawHttpRequest({
      port,
      method: "GET",
      path: `/api/events?token=${encodeURIComponent(daemon.token)}`,
      headers: { Host: `evil.attacker.com:${port}` }
    });
    assert.equal(badHost.status, 403);
    assert.equal(JSON.parse(badHost.text).error, "bad_host");

    const noTok = await fetch(`${base}/api/events`);
    assert.equal(noTok.status, 401);

    const ac = new AbortController();
    const sseRes = await fetch(`${base}/api/events?token=${encodeURIComponent(daemon.token)}`, {
      headers: { Accept: "text/event-stream" },
      signal: ac.signal
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type") || "", /text\/event-stream/i);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value);
    assert.match(text, /id:\s*[^\s]+:1/);
    assert.match(text, /event:\s*state_snapshot/);
    assert.ok(text.includes('"stateLabel"'), "SSE snapshot must include Chinese display.stateLabel");
    ac.abort();
  } finally {
    await daemon.shutdownCleanly("test_done");
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 30: Phase 5 — Corrupt settings.json Backup (#114 item 4 / C7)
test("Test 30: P5-BACKUP-01 corrupted settings.json is renamed to settings.corrupt-<ts>.json before falling back to defaults", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "pet-director-t30-"));
  const cfgPath = join(tmpDir, "settings.json");
  try {
    writeFileSync(cfgPath, "{corrupt_json_payload,,,", "utf8");
    const daemon = createDirectorDaemon({
      httpPort: 0,
      configPath: cfgPath,
      desktopUrl: "http://127.0.0.1:1",
      stageUrl: "http://127.0.0.1:1",
      canvasBridgePath: join(tmpDir, "missing-bridge.json"),
      disableUpstreamSse: true
    });
    assert.equal(daemon.buildStatusPayload().config.rosterSyncPolicy, "independent");
    const backup = readdirSync(tmpDir).find((f) => /^settings\.corrupt-\d+\.json$/.test(f));
    assert.ok(backup, "Corrupted settings.json MUST be backed up to settings.corrupt-<ts>.json");
    assert.equal(readFileSync(join(tmpDir, backup), "utf8"), "{corrupt_json_payload,,,");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Test 31: Phase 5 — Humanized console.html (3 daily mode cards, collapsible dev drawer, EventSource SSE)
test("Test 31: P5-UI-01 console.html exposes 3 daily mode cards, collapsed dev diagnostics drawer, and SSE subscription", () => {
  const html = readFileSync(join(ROOT_DIR, "ui", "console.html"), "utf8");
  assert.ok(html.includes('data-daily-mode="focus_coding"'));
  assert.ok(html.includes('data-daily-mode="desktop_companion"'));
  assert.ok(html.includes('data-daily-mode="all_together"'));
  assert.ok(html.includes('id="storyBanner"'));
  assert.ok(html.includes('<details class="glass dev-diag-drawer" id="devDiagDrawer">'));
  assert.ok(html.includes('new EventSource("/api/events?token="'));
});
