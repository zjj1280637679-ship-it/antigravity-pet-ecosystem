import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { PLUGIN_ROOT } from "../kernel/spec-loader.mjs";
import { runModelCheck } from "../tools/model-checker.mjs";
import { runKgAudit } from "../tools/kg-audit.mjs";
import { DesktopPetClient } from "../server/pet-client.mjs";

test("1. Exhaustive BFS (10 states, 8 invariants) & DPET-INV-01 bounded stage FX sweep", () => {
  const report = runModelCheck();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.equal(report.reachedStates.length, report.totalDeclaredStates);
  assert.equal(report.boundsCheck.ok, true);
});

test("2. Architecture KG & Three-Pillar Zero-Glue Redline Audit passes Fail-Closed with 0 violations", () => {
  const audit = runKgAudit();
  assert.equal(audit.ok, true, JSON.stringify(audit.violations));
  assert.equal(audit.scanMode, "exclusion-recursive");
  assert.ok(audit.scannedFiles >= 20, `expected scannedFiles >= 20, got ${audit.scannedFiles}`);
  assert.ok(audit.rustFilesScanned >= 5, `expected rustFilesScanned >= 5, got ${audit.rustFilesScanned}`);
  assert.ok(audit.sidecarFilesScanned >= 1, `expected sidecarFilesScanned >= 1, got ${audit.sidecarFilesScanned}`);
  for (const dir of ["native-host/src", "sidecars", "ui", "hooks", "server", "kernel", "specs"]) {
    assert.ok((audit.dirCounts?.[dir] || 0) >= 1, `expected dirCounts[${dir}] >= 1`);
  }
});

test("3. Standalone activity hook writes atomic activity.json with zero other-plugin glue", async () => {
  const hookPath = path.join(PLUGIN_ROOT, "hooks", "activity-hook.mjs");
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-hook-test-"));
  try {
    const child = spawn(process.execPath, [hookPath], {
      env: { ...process.env, APPDATA: tmpAppData },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end(JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "edit_file", tool_input: { toolSummary: "Smoke test edit" } }));
    const code = await new Promise((res) => child.on("close", res));
    assert.equal(code, 0);
    const actPath = path.join(tmpAppData, "antigravity-desktop-pet", "activity.json");
    assert.equal(fs.existsSync(actPath), true);
    const parsed = JSON.parse(fs.readFileSync(actPath, "utf8"));
    assert.equal(parsed.status, "running");
    assert.equal(parsed.phase, "working");
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

test("4. Standalone MCP stdio server dry-run (initialize -> tools/list -> probe)", async () => {
  const srv = spawn(process.execPath, [path.join(PLUGIN_ROOT, "server", "mcp-server.mjs")], {
    env: { ...process.env, DESKTOP_PET_PORT: "19538" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = [];
  srv.stdout.setEncoding("utf8");
  let buf = "";
  srv.stdout.on("data", (chunk) => {
    buf += chunk;
    const parts = buf.split("\n");
    buf = parts.pop() || "";
    for (const p of parts) if (p.trim()) lines.push(JSON.parse(p));
  });
  const send = (m) => srv.stdin.write(JSON.stringify(m) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "desktop_pet", arguments: { action: "probe" } } });
  const deadline = Date.now() + 4000;
  while (lines.length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 60));
  srv.kill();
  assert.equal(lines.length, 3);
  assert.equal(lines[1].result.tools[0].name, "desktop_pet");
  const probe = JSON.parse(lines[2].result.content[0].text);
  assert.equal(probe.ok, true);
  assert.equal(probe.invariants.length, 8);
});

test("5. Real native bin/desktop-pet.exe serves Settings UI, switches characters independently, and quits cleanly", async () => {
  const binPath = path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "bin/desktop-pet.exe must be compiled before smoke test");
  const testPort = 19539;
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-smoke-appdata-"));
  const client = new DesktopPetClient({ port: testPort, binPath, env: { APPDATA: tmpAppData } });
  try {
    const started = await client.ensureStarted();
    assert.equal(started.ok, true);

    const html = await fetch(`http://127.0.0.1:${testPort}/settings`).then((r) => r.text());
    assert.ok(html.includes("Desktop Pet · 独立桌宠选角与设置"));

    const cat = await fetch(`http://127.0.0.1:${testPort}/api/catalog`).then((r) => r.json());
    const expectedClasses = {
      "sprite-hero": ["gemini-neon", "blackcat", "gemini-classic", "warrior"],
      "arthropod": ["prism", "carbon", "centipede", "walknet", "limbo"],
      "glyph-blueprint": ["whale", "braille-cat", "blueprint-line"],
      "fantasy-actor": ["odm", "angel", "cat", "skeleton", "gemini-star"],
      "stylized-craft": ["ink", "pixel", "poly3d", "hologram", "origami"],
    };
    assert.equal(Object.keys(cat.characters).length, 5, "Desktop pet catalog must declare exactly 5 Art Classes");
    let totalObjects = 0;
    for (const [cid, expectedVars] of Object.entries(expectedClasses)) {
      const def = cat.characters[cid];
      assert.ok(def, `Missing Art Class ${cid}`);
      assert.ok(def.renderCapabilities, `Missing renderCapabilities for ${cid}`);
      assert.deepEqual(
        (def.variants || []).map((v) => v.id),
        expectedVars,
        `Variants mismatch for ${cid}`
      );
      totalObjects += def.variants.length;
    }
    assert.equal(totalObjects, 22, "Desktop pet catalog must declare all 22 living objects across 5 Art Classes");

    // Verify per-variant renderCapabilities preventing shadow stacking
    const warriorVar = cat.characters["sprite-hero"].variants.find((v) => v.id === "warrior");
    assert.equal(warriorVar?.renderCapabilities?.intrinsicShadow, true);
    assert.equal(warriorVar?.renderCapabilities?.defaultFloorRing, false);
    assert.equal(cat.characters.arthropod.renderCapabilities.intrinsicShadow, true);
    assert.equal(cat.characters.arthropod.renderCapabilities.defaultFloorRing, false);
    const catVar = cat.characters["fantasy-actor"].variants.find((v) => v.id === "cat");
    assert.equal(catVar?.renderCapabilities?.intrinsicShadow, true);
    assert.equal(catVar?.renderCapabilities?.defaultFloorRing, false);
    assert.equal(cat.ambientStyles.find((s) => s.id === "minimal")?.showGroundGlow, false);
    assert.equal(cat.shadowModes.length, 3, "Catalog must declare all 3 shadowModes");

    // Verify all 5 Art Classes x 22 Living Objects switch cleanly on live native DesktopPetApp
    for (const [cid, vars] of Object.entries(expectedClasses)) {
      for (const vid of vars) {
        const sw = await client.setConfig({ character: cid, variant: vid, persist: false });
        assert.equal(sw.ok, true);
        assert.equal(sw.config.character, cid);
        assert.equal(sw.config.variant, vid);
      }
    }

    // Verify all 3 shadowModes switch cleanly on live native DesktopPetApp
    for (const sm of ["auto", "character_only", "stage_pedestal"]) {
      const sw = await client.setConfig({ shadowMode: sm, persist: false });
      assert.equal(sw.ok, true);
      assert.equal(sw.config.shadowMode, sm);
    }
    await client.setConfig({ shadowMode: "auto", persist: false });

    // Verify legacy alias normalization & explicit variant preservation on live native DesktopPetApp
    const legSpider = await client.setConfig({ character: "spider", variant: "centipede", ambientStyle: "prism_halo", persist: false });
    assert.equal(legSpider.ok, true);
    assert.equal(legSpider.config.character, "arthropod");
    assert.equal(legSpider.config.variant, "centipede");
    assert.equal(legSpider.config.ambientStyle, "prism_halo");

    const legNeon = await client.setConfig({ character: "gemini-neon", variant: "neon", persist: false });
    assert.equal(legNeon.ok, true);
    assert.equal(legNeon.config.character, "sprite-hero");
    assert.equal(legNeon.config.variant, "gemini-neon");

    const legBlackcat = await client.setConfig({ character: "gemini-blackcat", ambientStyle: "aura_orbit", persist: false });
    assert.equal(legBlackcat.ok, true);
    assert.equal(legBlackcat.config.character, "sprite-hero");
    assert.equal(legBlackcat.config.variant, "blackcat");
    assert.equal(legBlackcat.config.ambientStyle, "aura_orbit");

    const legWarrior = await client.setConfig({ character: "warrior", persist: false });
    assert.equal(legWarrior.ok, true);
    assert.equal(legWarrior.config.character, "sprite-hero");
    assert.equal(legWarrior.config.variant, "warrior");

    const legGemini = await client.setConfig({ character: "gemini", persist: false });
    assert.equal(legGemini.ok, true);
    assert.equal(legGemini.config.character, "fantasy-actor");
    assert.equal(legGemini.config.variant, "gemini-star");

    const trig = await client.trigger("jump", "Smoke Jump!");
    assert.equal(trig.ok, true);
    assert.equal(trig.fsmState, "CELEBRATING");
  } finally {
    await client.stop();
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("6. Native Antigravity AUX_PANE sidecar serves injected Settings UI, proxies APIs, enforces token auth, and serves static assets", async () => {
  const sidecarDir = path.join(PLUGIN_ROOT, "sidecars", "canvas");
  const sidecarJsonPath = path.join(sidecarDir, "sidecar.json");
  const rawSidecarJson = fs.readFileSync(sidecarJsonPath);
  assert.equal(
    rawSidecarJson[0] === 0xef && rawSidecarJson[1] === 0xbb && rawSidecarJson[2] === 0xbf,
    false,
    "sidecar.json must be UTF-8 without BOM"
  );
  const manifest = JSON.parse(rawSidecarJson.toString("utf8"));
  assert.equal(manifest.has_web_ui, true);
  assert.equal(manifest.ui_config?.views?.[0]?.entrypoint, "SIDECAR_UI_ENTRYPOINT_AUX_PANE");

  const catalogRaw = fs.readFileSync(path.join(PLUGIN_ROOT, "specs", "desktop-pet-catalog.json"), "utf8");
  const receivedPosts = [];
  const mockServer = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.method === "GET" && url.pathname === "/status") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({
          ok: true,
          plugin: "desktop-pet",
          fsmState: "IDLE",
          echoQuery: url.searchParams.get("probe") || "",
          config: { visible: true, character: "sprite-hero", variant: "gemini-neon" },
        }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/catalog") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(catalogRaw);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/config") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, config: { character: "sprite-hero", variant: "gemini-neon", visible: true } }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/config") {
        const parsed = body ? JSON.parse(body) : {};
        receivedPosts.push({ path: url.pathname, body: parsed });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, config: parsed }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/reset-position") {
        const parsed = body ? JSON.parse(body) : {};
        receivedPosts.push({ path: url.pathname, body: parsed });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, x: 100, y: 200 }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const mockPort = mockServer.address().port;
  const sidecarPort = 19631;
  const token = "tok123";
  const sidecarBase = `http://127.0.0.1:${sidecarPort}`;
  const sdkNodePath = path.join(os.homedir(), ".gemini", "antigravity", "lib", "node_modules");

  let stderrBuf = "";
  const child = spawn(process.execPath, [path.join(sidecarDir, "main.mjs")], {
    cwd: sidecarDir,
    env: {
      ...process.env,
      NODE_PATH: sdkNodePath,
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
      ANTIGRAVITY_CSRF_TOKEN: "test",
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(sidecarPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
      DESKTOP_PET_URL: `http://127.0.0.1:${mockPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { stderrBuf += d; });

  try {
    const deadline = Date.now() + 5000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Sidecar exited prematurely (code=${child.exitCode}): ${stderrBuf}`);
      }
      try {
        const r = await fetch(`${sidecarBase}/preload.js`);
        if (r.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // wait until listening
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(ready, true, `Sidecar failed to start on port ${sidecarPort}: ${stderrBuf}`);

    // 1. GET / serves injected settings.html
    const rootRes = await fetch(`${sidecarBase}/`);
    assert.equal(rootRes.status, 200);
    assert.ok((rootRes.headers.get("content-type") || "").includes("text/html"));
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.includes("/preload.js"), "GET / must inject /preload.js");
    assert.ok(rootHtml.includes("X-Sidecar-Token"), "GET / must inject X-Sidecar-Token fetch wrapper");
    assert.ok(rootHtml.includes("/api/sidecar-launch"), "GET / must include one-click launch endpoint");
    assert.ok(rootHtml.includes("#070b14 !important"), "GET / must lock dark theme against preload.js");

    // 2. GET /preload.js returns JS
    const preloadRes = await fetch(`${sidecarBase}/preload.js`);
    assert.equal(preloadRes.status, 200);
    const preloadText = await preloadRes.text();
    assert.ok(preloadText.includes("window.sidecar"));

    // 3. GET /status proxies cleanly (with query forwarding)
    const statusRes = await fetch(`${sidecarBase}/status?probe=ok`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.plugin, "desktop-pet");
    assert.equal(statusJson.echoQuery, "ok");

    // 4. GET /api/catalog returns 200 JSON with 5 Art Classes
    const catRes = await fetch(`${sidecarBase}/api/catalog`);
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    assert.equal(Object.keys(catJson.characters || {}).length, 5);

    // 5. Static asset routes return 200 with exact MIME types
    const svgRes = await fetch(`${sidecarBase}/assets/logo.svg`);
    assert.equal(svgRes.status, 200);
    assert.ok((svgRes.headers.get("content-type") || "").includes("image/svg+xml"));

    const pngRes = await fetch(`${sidecarBase}/assets/avatars/gemini-neon/idle.png`);
    assert.equal(pngRes.status, 200);
    assert.ok((pngRes.headers.get("content-type") || "").includes("image/png"));
    const pngBytes = Buffer.from(await pngRes.arrayBuffer());
    assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const jsRes = await fetch(`${sidecarBase}/assets/roster/roster-runtime.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((jsRes.headers.get("content-type") || "").includes("javascript"));

    // 6. Unauthenticated POST /api/config returns 401
    const unauthRes = await fetch(`${sidecarBase}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ persist: false }),
    });
    assert.equal(unauthRes.status, 401);

    // 7. Authenticated POST /api/config returns 200 & forwards JSON body
    const authRes = await fetch(`${sidecarBase}/api/config`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sidecar-Token": token,
      },
      body: JSON.stringify({ character: "sprite-hero", variant: "warrior", persist: false }),
    });
    assert.equal(authRes.status, 200);
    const authJson = await authRes.json();
    assert.equal(authJson.ok, true);
    assert.equal(authJson.config.variant, "warrior");
    assert.equal(receivedPosts.length, 1);
    assert.equal(receivedPosts[0].path, "/api/config");

    // 8. Authenticated POST /api/reset-position works cleanly
    const resetRes = await fetch(`${sidecarBase}/api/reset-position`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sidecar-Token": token,
      },
      body: "{}",
    });
    assert.equal(resetRes.status, 200);
    const resetJson = await resetRes.json();
    assert.equal(resetJson.ok, true);

    // 9. When upstream daemon is offline: /status returns 503 offline JSON, /api/catalog still returns 200 SSOT fallback
    await new Promise((resolve) => mockServer.close(resolve));
    const offlineStatusRes = await fetch(`${sidecarBase}/status`);
    assert.equal(offlineStatusRes.status, 503);
    const offlineStatusJson = await offlineStatusRes.json();
    assert.equal(offlineStatusJson.ok, false);
    assert.equal(offlineStatusJson.offline, true);

    const offlineCatRes = await fetch(`${sidecarBase}/api/catalog`);
    assert.equal(offlineCatRes.status, 200);
    const offlineCatJson = await offlineCatRes.json();
    assert.equal(Object.keys(offlineCatJson.characters || {}).length, 5);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (!mockServer.listening) return resolve();
      mockServer.close(resolve);
    });
  }
});

test("7. Real Antigravity camelCase hook payloads (PreInvocation / PostToolUse / PostInvocation / Stop) classify accurately (PYF-16)", async () => {
  const hookPath = path.join(PLUGIN_ROOT, "hooks", "activity-hook.mjs");
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-hook-camel-"));
  const actPath = path.join(tmpAppData, "antigravity-desktop-pet", "activity.json");

  async function invokeHook(payload) {
    const child = spawn(process.execPath, [hookPath], {
      env: { ...process.env, APPDATA: tmpAppData },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.end(JSON.stringify(payload));
    const code = await new Promise((res) => child.on("close", res));
    assert.equal(code, 0);
    return JSON.parse(fs.readFileSync(actPath, "utf8"));
  }

  try {
    // 1. PreInvocation (camelCase)
    const pre = await invokeHook({
      hookEventName: "PreInvocation",
      conversationId: "conv-camel-001",
    });
    assert.equal(pre.status, "running");
    assert.equal(pre.phase, "working");
    assert.equal(pre.event, "PreInvocation");
    assert.equal(pre.conversationId, "conv-camel-001");

    // 2. PostToolUse with camelCase toolCall.name & toolCall.args (review tool)
    const postRead = await invokeHook({
      hookEventName: "PostToolUse",
      conversationId: "conv-camel-001",
      toolCall: {
        name: "read_file",
        args: { toolSummary: "Inspecting wire contract" },
      },
    });
    assert.equal(postRead.status, "running");
    assert.equal(postRead.phase, "review");
    assert.equal(postRead.label, "Inspecting wire contract");
    assert.equal(postRead.event, "PostToolUse");

    // 3. PostToolUse with camelCase edit_file
    const postEdit = await invokeHook({
      hookEventName: "PostToolUse",
      conversationId: "conv-camel-001",
      toolCall: {
        name: "edit_file",
        args: { focus: "Updating config.rs" },
      },
    });
    assert.equal(postEdit.status, "running");
    assert.equal(postEdit.phase, "working");
    assert.equal(postEdit.label, "Updating config.rs");

    // 4. PostInvocation (camelCase)
    const postInv = await invokeHook({
      hookEventName: "PostInvocation",
      conversationId: "conv-camel-001",
    });
    assert.equal(postInv.status, "idle");
    assert.equal(postInv.phase, "done");
    assert.equal(postInv.event, "PostInvocation");

    // 5. Stop (camelCase) MUST write status="idle", phase="done", NEVER "working"!
    const stopRec = await invokeHook({
      hookEventName: "Stop",
      conversationId: "conv-camel-001",
    });
    assert.equal(stopRec.status, "idle", "camelCase Stop MUST write status=idle");
    assert.equal(stopRec.phase, "done", "camelCase Stop MUST write phase=done, NEVER working");
    assert.equal(stopRec.event, "Stop");
    assert.equal(stopRec.conversationId, "conv-camel-001");
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
});

async function allocateFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test("8. Two-Layer State Algebra (DurableBase (+) VolatileOverlay TTL): auto self-heal & zero disk lease leak (PYF-02)", async () => {
  const binPath = path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "bin/desktop-pet.exe must exist");
  const wireContract = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "specs", "wire-contract.json"), "utf8")
  );
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-lease-appdata-"));
  const settingsPath = path.join(tmpAppData, "antigravity-desktop-pet", "settings.json");
  const client = new DesktopPetClient({ port: testPort, binPath, env: { APPDATA: tmpAppData } });

  try {
    const started = await client.ensureStarted();
    assert.equal(started.ok, true);

    // 1. Verify /status emits every key declared in specs/wire-contract.json statusGoldenSnapshot
    const initStatus = await client.status();
    assert.equal(initStatus.ok, true);
    assert.equal(initStatus.plugin, "desktop-pet");
    assert.equal(initStatus.durableVisible, true);
    assert.equal(initStatus.effectiveVisible, true);
    assert.equal(initStatus.durableOpacity, 0.98);
    assert.equal(initStatus.effectiveOpacity, 0.98);
    assert.deepEqual(initStatus.activeLeases, []);
    for (const key of Object.keys(wireContract.statusGoldenSnapshot)) {
      assert.ok(key in initStatus, `Missing statusGoldenSnapshot key '${key}' in live /status`);
    }

    // 2. Acquire volatile 2s TTL lease hiding the pet and dimming opacity to 0.35
    const leased = await client.setConfig({
      visible: false,
      opacity: 0.35,
      persist: false,
      leaseId: "cua-hide-test",
      leaseOwner: "smoke-test",
      leaseTtlMs: 2000,
    });
    assert.equal(leased.ok, true);
    assert.equal(leased.durableVisible, true, "durableVisible must stay true during volatile lease");
    assert.equal(leased.durableOpacity, 0.98, "durableOpacity must stay 0.98 during volatile lease");
    assert.equal(leased.effectiveVisible, false, "effectiveVisible must reflect leased false");
    assert.equal(leased.effectiveOpacity, 0.35, "effectiveOpacity must reflect leased 0.35");
    assert.equal(leased.activeLeases.length, 1);
    assert.equal(leased.activeLeases[0].leaseId, "cua-hide-test");

    // 3. Concurrent persist: true save mid-lease MUST NEVER bake visible:false or opacity:0.35 to settings.json!
    const concurrentSave = await client.setConfig({
      ambientStyle: "prism_halo",
      savedX: 420,
      savedY: 360,
      persist: true,
    });
    assert.equal(concurrentSave.ok, true);
    assert.equal(concurrentSave.durableVisible, true);
    assert.equal(concurrentSave.effectiveVisible, false, "active lease must still govern effectiveVisible");
    assert.equal(fs.existsSync(settingsPath), true, "settings.json must be written on persist:true");
    const onDisk = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(onDisk.visible, true, "settings.json MUST NEVER leak leased visible=false");
    assert.equal(onDisk.opacity, 0.98, "settings.json MUST NEVER leak leased opacity=0.35");
    assert.equal(onDisk.ambientStyle, "prism_halo");
    assert.equal(onDisk.savedX, 420);

    // 4. Wait for 2s TTL lease to expire -> background reaper (<=400ms) auto-heals effectiveVisible back to true!
    const healDeadline = Date.now() + 3400;
    let healedStatus = null;
    while (Date.now() < healDeadline) {
      await new Promise((r) => setTimeout(r, 200));
      const st = await client.status();
      if (st.effectiveVisible === true && st.activeLeases.length === 0) {
        healedStatus = st;
        break;
      }
    }
    assert.ok(healedStatus, "Volatile 2s TTL lease must auto-expire and restore effectiveVisible=true");
    assert.equal(healedStatus.effectiveVisible, true);
    assert.equal(healedStatus.effectiveOpacity, 0.98);
    assert.deepEqual(healedStatus.activeLeases, []);

    // 5. Explicit POST /api/lease/release immediately restores effective state
    await client.setConfig({
      visible: false,
      opacity: 0.4,
      persist: false,
      leaseId: "manual-release-test",
      leaseTtlMs: 15000,
    });
    const rel = await client.releaseLease("manual-release-test");
    assert.equal(rel.ok, true);
    assert.equal(rel.released, 1);
    assert.equal(rel.effectiveVisible, true);
    assert.equal(rel.effectiveOpacity, 0.98);
    assert.deepEqual(rel.activeLeases, []);

    // 6. Trigger visibility guard: when durably hidden, preserveVisibility:true and wave NEVER force durableVisible=true
    await client.setConfig({ visible: false, persist: true });
    const trigPreserve = await client.trigger("jump", "Hidden jump", { preserveVisibility: true });
    assert.equal(trigPreserve.ok, true);
    assert.equal(trigPreserve.fsmState, "HIDDEN");
    const trigWave = await client.trigger("wave", "Lease celebration wave");
    assert.equal(trigWave.ok, true);
    assert.equal(trigWave.fsmState, "HIDDEN");
    const stAfterTrig = await client.status();
    assert.equal(stAfterTrig.durableVisible, false);
    assert.equal(stAfterTrig.effectiveVisible, false);
  } finally {
    await client.stop();
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("9. Automated Route & Contract Parity: ui/settings.html fetch() <= sidecars/canvas/main.mjs <= specs/wire-contract.json (PYF-08)", () => {
  const contractPath = path.join(PLUGIN_ROOT, "specs", "wire-contract.json");
  const rawContract = fs.readFileSync(contractPath);
  assert.equal(
    rawContract[0] === 0xef && rawContract[1] === 0xbb && rawContract[2] === 0xbf,
    false,
    "specs/wire-contract.json must be UTF-8 without BOM"
  );
  const contract = JSON.parse(rawContract.toString("utf8"));
  const catalog = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "specs", "desktop-pet-catalog.json"), "utf8")
  );
  const settingsHtml = fs.readFileSync(path.join(PLUGIN_ROOT, "ui", "settings.html"), "utf8");
  const sidecarSrc = fs.readFileSync(path.join(PLUGIN_ROOT, "sidecars", "canvas", "main.mjs"), "utf8");
  const httpServerSrc = fs.readFileSync(path.join(PLUGIN_ROOT, "native-host", "src", "http_server.rs"), "utf8");

  // 1. Contract metadata, securityBaseline, captureMaskContract & enums match catalog SSOT
  assert.equal(contract.plugin, "desktop-pet");
  assert.equal(contract.port, 19530);
  assert.equal(contract.shutdownEndpoint, "/api/shutdown");
  assert.equal(contract.captureMaskEndpoint, "/api/capture-mask");
  assert.equal(contract.securityBaseline?.corsWildcard, false);
  assert.deepEqual(contract.securityBaseline?.originAllowlist, ["127.0.0.1", "localhost"]);
  assert.equal(contract.securityBaseline?.tokenHeader, "X-DPET-Token");
  assert.equal(contract.securityBaseline?.runtimeFile, "runtime.json");
  assert.equal(
    httpServerSrc.includes("Access-Control-Allow-Origin: *"),
    false,
    "native-host/src/http_server.rs MUST NOT emit wildcard Access-Control-Allow-Origin: *"
  );
  assert.deepEqual(contract.allowedEnums.ambientStyle, catalog.ambientStyles.map((s) => s.id));
  assert.deepEqual(contract.allowedEnums.shadowMode, catalog.shadowModes.map((s) => s.id));
  assert.deepEqual(contract.allowedEnums.bubbleTheme, catalog.bubbleThemes.map((s) => s.id));

  // 2. Taxonomy 5x22 & aliases parity with desktop-pet-catalog.json
  assert.equal(Object.keys(contract.taxonomy.classes).length, 5);
  let totalObjects = 0;
  for (const [cid, vars] of Object.entries(contract.taxonomy.classes)) {
    assert.deepEqual(
      vars,
      (catalog.characters[cid]?.variants || []).map((v) => v.id),
      `wire-contract taxonomy mismatch for ${cid}`
    );
    totalObjects += vars.length;
  }
  assert.equal(totalObjects, 22);
  assert.equal(Object.keys(contract.taxonomy.canonicalAliases).length, 14);
  assert.deepEqual(contract.taxonomy.legacyAliases, catalog.legacyAliases);

  // 3. Extract all fetch("...") endpoints from ui/settings.html
  const uiFetchPaths = new Set();
  const fetchRx = /fetch\(\s*["'](\/[^"'?#\s]+)["']/g;
  let m;
  while ((m = fetchRx.exec(settingsHtml)) !== null) {
    uiFetchPaths.add(m[1]);
  }
  assert.ok(uiFetchPaths.size >= 5, `Expected >= 5 fetch routes in ui/settings.html, found ${uiFetchPaths.size}`);

  // 4. Extract all registered API/Page routes from sidecars/canvas/main.mjs
  const sidecarApiSet = new Set();
  const sidecarPageSet = new Set();
  const regApiRx = /registerApi\(\s*["'](\/[^"']*)["'][\s\S]*?,\s*["'](GET|POST|PUT|DELETE)["']\s*\)/g;
  while ((m = regApiRx.exec(sidecarSrc)) !== null) {
    sidecarApiSet.add(`${m[2]} ${m[1]}`);
  }
  const regPageRx = /registerPage\(\s*["'](\/[^"']*)["']/g;
  while ((m = regPageRx.exec(sidecarSrc)) !== null) {
    sidecarPageSet.add(`GET ${m[1]}`);
  }
  const sidecarPaths = new Set(
    [...sidecarApiSet, ...sidecarPageSet].map((sig) => sig.split(" ")[1])
  );

  // 5. Build contract route sets
  const contractSignatures = new Set(contract.routes.map((r) => `${r.method} ${r.path}`));
  const contractPaths = new Set(contract.routes.map((r) => r.path));

  // Verify ui/settings.html fetch(...) <= sidecars/canvas/main.mjs <= specs/wire-contract.json
  for (const p of uiFetchPaths) {
    assert.ok(sidecarPaths.has(p), `ui/settings.html fetch('${p}') missing in sidecars/canvas/main.mjs`);
    assert.ok(contractPaths.has(p), `ui/settings.html fetch('${p}') missing in specs/wire-contract.json`);
  }

  // Verify EVERY non-static route in specs/wire-contract.json is registered in sidecar AND (unless sidecarOnly) in http_server.rs
  for (const r of contract.routes) {
    if (r.path === "/assets/*") {
      assert.ok(sidecarSrc.includes("/assets/${relPosix}"), "Sidecar must serve /assets/* static files");
      assert.ok(httpServerSrc.includes('p.starts_with("/assets/")'), "Rust http_server.rs must serve /assets/*");
      continue;
    }
    const sig = `${r.method} ${r.path}`;
    const inSidecar = sidecarApiSet.has(sig) || sidecarPageSet.has(sig);
    assert.ok(inSidecar, `Contract route '${sig}' is NOT registered in sidecars/canvas/main.mjs`);
    if (!r.sidecarOnly) {
      assert.ok(
        httpServerSrc.includes(`("${r.method}", "${r.path}")`),
        `Contract route '${sig}' is NOT implemented in native-host/src/http_server.rs`
      );
    }
  }
});

test("10. Volatile /api/capture-mask with synchronous DWM flush & TTL auto-expiry never mutates durable excludeFromCapture (PYF-06 / SC-05 / M-13)", async () => {
  const binPath = path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "bin/desktop-pet.exe must exist");
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-capmask-appdata-"));
  const settingsPath = path.join(tmpAppData, "antigravity-desktop-pet", "settings.json");
  const client = new DesktopPetClient({ port: testPort, binPath, env: { APPDATA: tmpAppData } });

  try {
    const started = await client.ensureStarted();
    assert.equal(started.ok, true);

    // 1. Initial capture-mask state is unmasked & durable excludeFromCapture is false
    const initMask = await client.getCaptureMask();
    assert.equal(initMask.ok, true);
    assert.equal(initMask.masked, false);
    assert.equal(initMask.durableExcludeFromCapture, false);
    assert.equal(initMask.effectiveExcludeFromCapture, false);

    // 2. Begin volatile capture-mask lease -> synchronously applies WDA + DwmFlush
    const begun = await client.captureMask("begin", { token: "cua-shot-01", ttlMs: 4000 });
    assert.equal(begun.ok, true);
    assert.equal(begun.masked, true);
    assert.equal(begun.dwmFlushed, true);
    assert.equal(begun.token, "cua-shot-01");
    assert.ok(begun.expiresAtMs > Date.now());
    assert.equal(begun.durableExcludeFromCapture, false);
    assert.equal(begun.effectiveExcludeFromCapture, true);

    // 3. Concurrent durable save mid-mask MUST NEVER serialize excludeFromCapture: true to settings.json
    const midSave = await client.setConfig({ ambientStyle: "prism_halo", persist: true });
    assert.equal(midSave.ok, true);
    assert.equal(midSave.config.excludeFromCapture, false);
    assert.equal(midSave.captureMasked, true);
    assert.equal(midSave.effectiveExcludeFromCapture, true);
    const onDisk = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(onDisk.excludeFromCapture, false, "settings.json MUST NOT leak volatile capture-mask");

    // 4. Mismatched token end does NOT clear active mask; matching token end clears & flushes DWM
    const wrongEnd = await client.captureMask("end", { token: "other-token" });
    assert.equal(wrongEnd.ok, true);
    assert.equal(wrongEnd.masked, true);

    const ended = await client.captureMask("end", { token: "cua-shot-01" });
    assert.equal(ended.ok, true);
    assert.equal(ended.masked, false);
    assert.equal(ended.dwmFlushed, true);
    assert.equal(ended.durableExcludeFromCapture, false);
    assert.equal(ended.effectiveExcludeFromCapture, false);

    // 5. Short TTL capture-mask auto-expires via <=400ms background reaper without mutating durable config
    const ttlMask = await client.captureMask("begin", { token: "ttl-auto-01", ttlMs: 700 });
    assert.equal(ttlMask.ok, true);
    assert.equal(ttlMask.masked, true);
    assert.equal(ttlMask.dwmFlushed, true);

    const deadline = Date.now() + 2400;
    let healed = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      const cur = await client.getCaptureMask();
      if (cur.masked === false && cur.effectiveExcludeFromCapture === false) {
        healed = cur;
        break;
      }
    }
    assert.ok(healed, "Volatile capture-mask must auto-expire and restore WDA affinity");
    assert.equal(healed.durableExcludeFromCapture, false);
  } finally {
    await client.stop();
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("11. LOOPBACK-AUTH v2: Host check, exact same-origin (no Origin reflection), unconditional X-DPET-Token, A6 customAtlasPath guard & runtime.json lifecycle", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "bin/desktop-pet.exe must exist");
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-sec-appdata-"));
  const runtimePath = path.join(tmpAppData, "antigravity-desktop-pet", "runtime.json");
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const client = new DesktopPetClient({ port: testPort, binPath, env: { APPDATA: tmpAppData } });

  function rawHttpRequest({ method = "GET", reqPath = "/status", headers = {}, body = null }) {
    return new Promise((resolve, reject) => {
      const payload = body !== null ? Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8") : null;
      const reqHeaders = { ...headers };
      if (payload && !reqHeaders["Content-Length"]) {
        reqHeaders["Content-Length"] = String(payload.length);
      }
      const req = http.request(
        { host: "127.0.0.1", port: testPort, method, path: reqPath, headers: reqHeaders },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (c) => { data += c; });
          res.on("end", () => {
            let json = null;
            try { json = JSON.parse(data); } catch {}
            resolve({ status: res.statusCode, headers: res.headers, text: data, json });
          });
        }
      );
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  try {
    const started = await client.ensureStarted();
    assert.equal(started.ok, true);

    // 1. runtime.json exists, UTF-8 no BOM, valid pid/port/64-hex token/startedAt
    assert.equal(fs.existsSync(runtimePath), true, "runtime.json must be written on startup");
    const rawRuntime = fs.readFileSync(runtimePath);
    assert.equal(
      rawRuntime[0] === 0xef && rawRuntime[1] === 0xbb && rawRuntime[2] === 0xbf,
      false,
      "runtime.json must be UTF-8 without BOM"
    );
    const runtime = JSON.parse(rawRuntime.toString("utf8"));
    assert.equal(runtime.port, testPort);
    assert.ok(Number.isInteger(runtime.pid) && runtime.pid > 0);
    assert.match(runtime.token, /^[0-9a-f]{64}$/, "runtime.json token must be 64-hex");
    assert.ok(typeof runtime.startedAt === "number" && runtime.startedAt > 0);

    // 2. A1: Forged Host header (DNS rebinding) -> 403 bad_host
    const badHost = await rawHttpRequest({
      method: "GET",
      reqPath: "/status",
      headers: { Host: `evil.attacker.com:${testPort}` },
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.json?.error, "bad_host");
    assert.equal(badHost.headers["access-control-allow-origin"], undefined);

    const wrongPortHost = await rawHttpRequest({
      method: "GET",
      reqPath: "/settings",
      headers: { Host: "127.0.0.1:19530" },
    });
    if (testPort !== 19530) {
      assert.equal(wrongPortHost.status, 403);
      assert.equal(wrongPortHost.json?.error, "bad_host");
    }

    // 3. A2: Non-loopback Origin & cross-port localhost Origin -> 403 forbidden_origin & ZERO ACAO reflection
    for (const badOrigin of ["https://evil.example", "http://localhost:3000", "http://127.0.0.1:3000", "null"]) {
      const rGet = await fetch(`${baseUrl}/`, { headers: { Origin: badOrigin } });
      assert.equal(rGet.status, 403, `GET / with Origin=${badOrigin} must be 403`);
      assert.equal(rGet.headers.get("access-control-allow-origin"), null);
      const rGetJson = await rGet.json();
      assert.equal(rGetJson.error, "forbidden_origin");

      const rPost = await fetch(`${baseUrl}/api/config`, {
        method: "POST",
        headers: { Origin: badOrigin, "X-DPET-Token": runtime.token, "Content-Type": "application/json" },
        body: JSON.stringify({ persist: false }),
      });
      assert.equal(rPost.status, 403, `POST /api/config with Origin=${badOrigin} must be 403`);
      assert.equal(rPost.headers.get("access-control-allow-origin"), null);
    }

    // 4. Sec-Fetch-Site: cross-site -> 403 Forbidden
    const crossSite = await fetch(`${baseUrl}/status`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);
    assert.equal(crossSite.headers.get("access-control-allow-origin"), null);

    // 5. Exact same-origin GET /status passes with NO Origin reflection
    const sameOrigin = `http://127.0.0.1:${testPort}`;
    const okGet = await fetch(`${baseUrl}/status`, {
      headers: { Origin: sameOrigin },
    });
    assert.equal(okGet.status, 200);
    assert.equal(okGet.headers.get("access-control-allow-origin"), null);

    // 6. A3: Unconditional token enforcement EVEN WITHOUT Origin header!
    const noOriginPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ambientStyle: "minimal", persist: false }),
    });
    assert.equal(noOriginPost.status, 401, "POST without Origin and without token MUST be 401");
    assert.equal((await noOriginPost.json()).error, "unauthorized_token");

    const noOriginShutdown = await fetch(`${baseUrl}/api/shutdown`, { method: "POST" });
    assert.equal(noOriginShutdown.status, 401, "POST /api/shutdown without token MUST be 401");

    const noOriginGetCfg = await fetch(`${baseUrl}/api/config`);
    assert.equal(noOriginGetCfg.status, 401, "GET /api/config without token MUST be 401");

    const noOriginAtlas = await fetch(`${baseUrl}/api/custom-atlas`);
    assert.equal(noOriginAtlas.status, 401, "GET /api/custom-atlas without token MUST be 401");

    const wrongTokPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "X-DPET-Token": "0".repeat(64), "Content-Type": "application/json" },
      body: JSON.stringify({ persist: false }),
    });
    assert.equal(wrongTokPost.status, 401);
    assert.equal((await wrongTokPost.json()).error, "unauthorized_token");

    // Authenticated POST & GET succeed
    const authPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: {
        Origin: sameOrigin,
        "X-DPET-Token": runtime.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ambientStyle: "minimal", persist: false }),
    });
    assert.equal(authPost.status, 200);
    assert.equal(authPost.headers.get("access-control-allow-origin"), null);

    const authGetCfg = await fetch(`${baseUrl}/api/config`, {
      headers: { "X-DPET-Token": runtime.token },
    });
    assert.equal(authGetCfg.status, 200);

    const authAtlas = await fetch(`${baseUrl}/api/custom-atlas?token=${runtime.token}`);
    assert.equal(authAtlas.status, 404); // authenticated, no custom atlas set

    // 7. A6: customAtlasPath strict validation (reject UNC, device path, SVG, JPG; allow real local PNG)
    const tmpSvg = path.join(tmpAppData, "evil.svg");
    const tmpJpg = path.join(tmpAppData, "photo.jpg");
    const tmpPng = path.join(tmpAppData, "valid-atlas.png");
    fs.writeFileSync(tmpSvg, "<svg onload='alert(1)'/>");
    fs.writeFileSync(tmpJpg, Buffer.from([0xff, 0xd8, 0xff]));
    fs.writeFileSync(tmpPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    for (const badAtlas of ["\\\\attacker\\share\\evil.png", "\\\\?\\C:\\Windows\\a.png", tmpSvg, tmpJpg]) {
      const badRes = await fetch(`${baseUrl}/api/config`, {
        method: "POST",
        headers: { "X-DPET-Token": runtime.token, "Content-Type": "application/json" },
        body: JSON.stringify({ customAtlasPath: badAtlas, persist: false }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for forbidden customAtlasPath '${badAtlas}', got ${badRes.status}`);
    }

    const okAtlasSet = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "X-DPET-Token": runtime.token, "Content-Type": "application/json" },
      body: JSON.stringify({ customAtlasPath: tmpPng, persist: false }),
    });
    assert.equal(okAtlasSet.status, 200);
    const okAtlasGet = await fetch(`${baseUrl}/api/custom-atlas?token=${runtime.token}`);
    assert.equal(okAtlasGet.status, 200);
    assert.equal(okAtlasGet.headers.get("content-type"), "image/png");

    // 8. /settings HTML injects X-DPET-Token bootstrap with Cache-Control: no-store & NO ACAO
    const settingsRes = await fetch(`${baseUrl}/settings`);
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.headers.get("cache-control"), "no-store");
    assert.equal(settingsRes.headers.get("access-control-allow-origin"), null);
    const settingsHtml = await settingsRes.text();
    assert.ok(settingsHtml.includes("window.__DPET_TOKEN__"), "/settings HTML must inject __DPET_TOKEN__");
    assert.ok(settingsHtml.includes("X-DPET-Token"), "/settings HTML must inject X-DPET-Token header wrapper");

    // 9. /api/shutdown removes runtime.json cleanly
    await client.stop();
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (fs.existsSync(runtimePath) || (await client.isAlive()))) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(fs.existsSync(runtimePath), false, "runtime.json must be removed on /api/shutdown");
  } finally {
    await client.stop().catch(() => {});
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("12. Sidecar POST query preservation, dynamic /api/asset traversal guard, X-DPET-Token forwarding & opt-in autoLaunchDaemon prefs (PYF-11 / PYF-13 / M-17 / M-24 / WR-05)", async () => {
  const sidecarDir = path.join(PLUGIN_ROOT, "sidecars", "canvas");
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-sidecar-prefs-"));
  const dataDir = path.join(tmpAppData, "antigravity-desktop-pet");
  fs.mkdirSync(dataDir, { recursive: true });

  const expectedDpetToken = "a".repeat(64);
  const received = [];
  const mockServer = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      received.push({
        method: req.method,
        pathname: url.pathname,
        search: url.search,
        query: Object.fromEntries(url.searchParams.entries()),
        dpetToken: req.headers["x-dpet-token"] || "",
        body: body ? JSON.parse(body) : null,
      });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, echoedSearch: url.search, echoedQuery: Object.fromEntries(url.searchParams.entries()) }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const mockPort = mockServer.address().port;

  // Write runtime.json matching mockPort so sidecar reads & forwards X-DPET-Token
  fs.writeFileSync(
    path.join(dataDir, "runtime.json"),
    JSON.stringify({ pid: process.pid, port: mockPort, token: expectedDpetToken, startedAt: Date.now() }),
    "utf8"
  );

  const sidecarPort = await allocateFreePort();
  const sidecarToken = "sidecar-tok-12";
  const sidecarBase = `http://127.0.0.1:${sidecarPort}`;
  const sdkNodePath = path.join(os.homedir(), ".gemini", "antigravity", "lib", "node_modules");

  let stderrBuf = "";
  const child = spawn(process.execPath, [path.join(sidecarDir, "main.mjs")], {
    cwd: sidecarDir,
    env: {
      ...process.env,
      APPDATA: tmpAppData,
      NODE_PATH: sdkNodePath,
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
      ANTIGRAVITY_CSRF_TOKEN: "test",
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(sidecarPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: sidecarToken,
      DESKTOP_PET_URL: `http://127.0.0.1:${mockPort}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { stderrBuf += d; });

  try {
    const deadline = Date.now() + 5000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Sidecar exited prematurely (code=${child.exitCode}): ${stderrBuf}`);
      }
      try {
        const r = await fetch(`${sidecarBase}/preload.js`);
        if (r.status === 200) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(ready, true, `Sidecar failed to start: ${stderrBuf}`);

    // 1. POST query preservation (PYF-13) + X-DPET-Token forwarding from runtime.json
    const postConfigRes = await fetch(`${sidecarBase}/api/config?source=sidecar&dryRun=1`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sidecar-Token": sidecarToken,
      },
      body: JSON.stringify({ variant: "warrior", persist: false }),
    });
    assert.equal(postConfigRes.status, 200);
    const postConfigJson = await postConfigRes.json();
    assert.equal(postConfigJson.ok, true);
    assert.equal(postConfigJson.echoedQuery.source, "sidecar");
    assert.equal(postConfigJson.echoedQuery.dryRun, "1");
    assert.equal(received[0].dpetToken, expectedDpetToken);
    assert.equal(received[0].body.variant, "warrior");

    // 2. Capture-mask proxy route with POST query preservation
    const postMaskRes = await fetch(`${sidecarBase}/api/capture-mask?caller=cua`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sidecar-Token": sidecarToken,
      },
      body: JSON.stringify({ action: "begin", ttlMs: 1200 }),
    });
    assert.equal(postMaskRes.status, 200);
    assert.equal(received[1].pathname, "/api/capture-mask");
    assert.equal(received[1].query.caller, "cua");
    assert.equal(received[1].dpetToken, expectedDpetToken);
    assert.equal(received[1].body.action, "begin");

    // 3. Dynamic /api/asset route under assets/ & ui/ + strict path-traversal guard (WR-05)
    const assetLogo = await fetch(`${sidecarBase}/api/asset?path=logo.svg`);
    assert.equal(assetLogo.status, 200);
    assert.ok((assetLogo.headers.get("content-type") || "").includes("image/svg+xml"));

    const assetPng = await fetch(`${sidecarBase}/api/asset?path=assets/avatars/gemini-neon/idle.png`);
    assert.equal(assetPng.status, 200);
    assert.ok((assetPng.headers.get("content-type") || "").includes("image/png"));

    const assetUi = await fetch(`${sidecarBase}/api/asset?path=ui/stage.html`);
    assert.equal(assetUi.status, 200);
    assert.ok((assetUi.headers.get("content-type") || "").includes("text/html"));

    for (const badPath of ["../plugin.json", "assets/../../plugin.json", "/etc/passwd", "C:/Windows/win.ini", ""]) {
      const badRes = await fetch(`${sidecarBase}/api/asset?path=${encodeURIComponent(badPath)}`);
      assert.equal(badRes.status, 403, `Expected 403 for traversal path '${badPath}', got ${badRes.status}`);
    }

    // 4. Opt-in autoLaunchDaemon sidecar-prefs (default false, atomic persist on POST) (PYF-11 / M-24)
    const prefsGet1 = await fetch(`${sidecarBase}/api/sidecar-prefs`).then((r) => r.json());
    assert.equal(prefsGet1.ok, true);
    assert.equal(prefsGet1.prefs.autoLaunchDaemon, false, "autoLaunchDaemon must default to false (opt-in)");

    const prefsPost = await fetch(`${sidecarBase}/api/sidecar-prefs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sidecar-Token": sidecarToken,
      },
      body: JSON.stringify({ autoLaunchDaemon: true }),
    });
    assert.equal(prefsPost.status, 200);
    const prefsPostJson = await prefsPost.json();
    assert.equal(prefsPostJson.ok, true);
    assert.equal(prefsPostJson.prefs.autoLaunchDaemon, true);

    const prefsFile = path.join(dataDir, "sidecar-prefs.json");
    assert.equal(fs.existsSync(prefsFile), true, "sidecar-prefs.json must be written atomically");
    const onDiskPrefs = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
    assert.equal(onDiskPrefs.autoLaunchDaemon, true);

    const prefsGet2 = await fetch(`${sidecarBase}/api/sidecar-prefs`).then((r) => r.json());
    assert.equal(prefsGet2.prefs.autoLaunchDaemon, true);

    // 5. Injected sidecar HTML includes autoLaunchDaemon toggle & /health exposes buildId/startedAt
    const html = await fetch(`${sidecarBase}/`).then((r) => r.text());
    assert.ok(html.includes("dpetAutoLaunchToggle"), "Sidecar HTML must include autoLaunchDaemon toggle");
    assert.ok(html.includes("/api/sidecar-prefs"), "Sidecar HTML must wire /api/sidecar-prefs");

    const healthRes = await fetch(`${sidecarBase}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, "desktop-pet-sidecar");
    assert.ok(typeof healthJson.buildId === "string" && healthJson.buildId.length > 0);
    assert.ok(typeof healthJson.startedAt === "number" && healthJson.startedAt > 0);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((resolve) => {
      if (!mockServer.listening) return resolve();
      mockServer.close(resolve);
    });
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("13. CONFIG-PATCH v2: full-field VolatileOverlay isolation (F-07), zero zombie lease on releaseLease, and /api/capture-mask phase+acked parity", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "desktop-pet.exe must exist");
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-cfgv2-appdata-"));
  const settingsPath = path.join(tmpAppData, "antigravity-desktop-pet", "settings.json");
  const client = new DesktopPetClient({ port: testPort, binPath, env: { APPDATA: tmpAppData } });

  try {
    const started = await client.ensureStarted();
    assert.equal(started.ok, true);

    // 1. Apply full-field volatile preview (non-visible/non-opacity fields) -> MUST NOT mutate durable_cfg
    const vol = await client.setConfig({
      character: "arthropod",
      variant: "centipede",
      ambientStyle: "minimal",
      patrolEnabled: false,
      excludeFromCapture: true,
      persist: false,
      leaseId: "volatile-full-test",
      leaseTtlMs: 12000,
    });
    assert.equal(vol.ok, true);
    assert.equal(vol.config.character, "arthropod");
    assert.equal(vol.config.variant, "centipede");
    assert.equal(vol.config.ambientStyle, "minimal");
    assert.equal(vol.config.excludeFromCapture, true);

    // Trigger a durable save of an unrelated field (savedX) -> settings.json MUST keep durable defaults!
    const durSave = await client.setConfig({ savedX: 512, savedY: 384, persist: true });
    assert.equal(durSave.ok, true);
    assert.equal(fs.existsSync(settingsPath), true);
    const onDisk = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(onDisk.character, "sprite-hero", "persist:false character MUST NOT contaminate settings.json");
    assert.equal(onDisk.ambientStyle, "aura_orbit", "persist:false ambientStyle MUST NOT contaminate settings.json");
    assert.equal(onDisk.patrolEnabled, true, "persist:false patrolEnabled MUST NOT contaminate settings.json");
    assert.equal(onDisk.excludeFromCapture, false, "persist:false excludeFromCapture MUST NOT contaminate settings.json");
    assert.equal(onDisk.savedX, 512);

    // Release full-field overlay -> immediately falls back to durable sprite-hero
    const relFull = await client.setConfig({
      leaseId: "volatile-full-test",
      releaseLease: true,
      persist: false,
    });
    assert.equal(relFull.ok, true);
    assert.equal(relFull.config.character, "sprite-hero");
    assert.equal(relFull.config.ambientStyle, "aura_orbit");
    assert.deepEqual(relFull.activeLeases, []);

    // 2. Zombie-lease regression guard (#19 B4): releaseLease with trailing visible:true/opacity MUST NOT recreate lease!
    await client.setConfig({
      visible: false,
      opacity: 0.35,
      persist: false,
      leaseId: "director-hide",
      leaseOwner: "director",
      leaseTtlMs: 15000,
    });
    const relWithExtra = await client.setConfig({
      leaseId: "director-hide",
      leaseOwner: "director",
      releaseLease: true,
      persist: false,
      visible: true,
      opacity: 0.98,
    });
    assert.equal(relWithExtra.ok, true);
    assert.deepEqual(relWithExtra.activeLeases, [], "releaseLease MUST NOT recreate zombie lease");
    assert.equal(relWithExtra.effectiveVisible, true);

    // User immediately hides durably -> MUST stay hidden (no zombie visible:true overriding durable hide)
    const userHide = await client.setConfig({ visible: false, persist: true });
    assert.equal(userHide.ok, true);
    assert.equal(userHide.durableVisible, false);
    assert.equal(userHide.effectiveVisible, false);

    // 3. /api/capture-mask accepts BOTH phase ("mask_start"/"mask_end") and action, returning acked + dwmFlushed
    const token = client.readRuntimeToken();
    const maskStart = await fetch(`http://127.0.0.1:${testPort}/api/capture-mask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ phase: "mask_start", token: "phase-tok-1", ttlMs: 3000 }),
    }).then((r) => r.json());
    assert.equal(maskStart.ok, true);
    assert.equal(maskStart.acked, true);
    assert.equal(maskStart.masked, true);
    assert.equal(maskStart.dwmFlushed, true);

    const maskEnd = await fetch(`http://127.0.0.1:${testPort}/api/capture-mask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ phase: "mask_end", token: "phase-tok-1" }),
    }).then((r) => r.json());
    assert.equal(maskEnd.ok, true);
    assert.equal(maskEnd.acked, true);
    assert.equal(maskEnd.masked, false);
    assert.equal(maskEnd.dwmFlushed, true);
  } finally {
    await client.stop().catch(() => {});
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("14. F-06 runtime.json live-owner guard, A4 dynamic port/token discovery + 401 retry, C2 BUILD-ID (/health & /status), MCP stale check & PMv2 manifest", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "desktop-pet.exe must exist");

  // 1. PE binary embeds PerMonitorV2 XML manifest
  const exeText = fs.readFileSync(binPath).toString("latin1");
  assert.ok(exeText.includes("PerMonitorV2"), "desktop-pet.exe MUST embed PerMonitorV2 DPI manifest");

  const port1 = await allocateFreePort();
  const port2 = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-f06-appdata-"));
  const runtimePath = path.join(tmpAppData, "antigravity-desktop-pet", "runtime.json");

  const client1 = new DesktopPetClient({ port: port1, binPath, env: { APPDATA: tmpAppData } });
  const client2 = new DesktopPetClient({ port: port2, binPath, env: { APPDATA: tmpAppData } });

  try {
    // 2. Start instance #1 -> writes runtime.json & exposes buildId/startedAt on /health and /status
    assert.equal((await client1.ensureStarted()).ok, true);
    const rt1 = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    assert.equal(rt1.port, port1);

    const health = await client1.health();
    assert.equal(health.ok, true);
    assert.equal(health.service, "desktop-pet");
    assert.equal(health.port, port1);
    assert.ok(typeof health.buildId === "string" && health.buildId.length > 0);
    assert.ok(typeof health.startedAt === "number" && health.startedAt > 0);

    const status = await client1.status();
    assert.equal(status.ok, true);
    assert.equal(status.buildId, health.buildId);
    assert.equal(status.startedAt, health.startedAt);

    // 3. A4 dynamic discovery WITHOUT specifying port: discovers non-default port1 & token from runtime.json
    const autoClient = new DesktopPetClient({ env: { APPDATA: tmpAppData } });
    assert.equal(autoClient.getActivePort(), port1);
    const autoCfg = await autoClient.getConfig();
    assert.equal(autoCfg.ok, true, "Auto-discovered client must authenticate to non-default port via runtime.json");

    // 4. F-06: Launch instance #2 on port2 in SAME APPDATA while instance #1 is alive -> MUST NOT clobber or delete runtime.json!
    const child2 = spawn(binPath, ["--http-port", String(port2)], {
      cwd: PLUGIN_ROOT,
      env: { ...process.env, APPDATA: tmpAppData },
      detached: true,
      stdio: "ignore",
    });
    child2.unref();
    const wait2Deadline = Date.now() + 4500;
    let alive2 = false;
    while (Date.now() < wait2Deadline) {
      await new Promise((r) => setTimeout(r, 120));
      try {
        const r2 = await fetch(`http://127.0.0.1:${port2}/health`);
        if (r2.status === 200) {
          alive2 = true;
          break;
        }
      } catch {}
    }
    assert.equal(alive2, true, "Instance #2 should start on port2");

    // runtime.json MUST STILL belong to instance #1 (pid & port & token unchanged!)
    const rtAfter2 = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    assert.equal(rtAfter2.pid, rt1.pid, "Non-canonical instance #2 MUST NOT overwrite live instance #1 runtime.json pid");
    assert.equal(rtAfter2.port, port1, "Non-canonical instance #2 MUST NOT overwrite live instance #1 runtime.json port");
    assert.equal(rtAfter2.token, rt1.token, "Non-canonical instance #2 MUST NOT overwrite live instance #1 runtime.json token");

    // Kill instance #2 -> runtime.json MUST STILL exist and belong to instance #1
    try { process.kill(child2.pid); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(fs.existsSync(runtimePath), true, "Instance #2 exit MUST NOT delete instance #1 runtime.json");
    const rtAfter2Exit = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
    assert.equal(rtAfter2Exit.pid, rt1.pid);

    // 5. A4 client 401 retry once after runtime.json token rotation (isolated mock server)
    let authAttempts = 0;
    const rotatedTok = "b".repeat(64);
    const mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-retry-appdata-"));
    const mockDir = path.join(mockAppData, "antigravity-desktop-pet");
    fs.mkdirSync(mockDir, { recursive: true });
    const mockSrv = http.createServer((req, res) => {
      authAttempts += 1;
      if (req.headers["x-dpet-token"] !== rotatedTok) {
        // Simulate daemon restart writing fresh token to runtime.json
        fs.writeFileSync(
          path.join(mockDir, "runtime.json"),
          JSON.stringify({ pid: process.pid, port: mockSrv.address().port, token: rotatedTok, startedAt: Date.now() })
        );
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized_token" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, config: { visible: true } }));
    });
    await new Promise((r) => mockSrv.listen(0, "127.0.0.1", r));
    try {
      const mPort = mockSrv.address().port;
      fs.writeFileSync(
        path.join(mockDir, "runtime.json"),
        JSON.stringify({ pid: process.pid, port: mPort, token: "a".repeat(64), startedAt: Date.now() })
      );
      const retryClient = new DesktopPetClient({ env: { APPDATA: mockAppData } });
      const resRetry = await retryClient.getConfig();
      assert.equal(resRetry.ok, true, "Client MUST retry once on 401 after re-reading runtime.json");
      assert.equal(authAttempts, 2);
    } finally {
      await new Promise((r) => mockSrv.close(r));
      fs.rmSync(mockAppData, { recursive: true, force: true });
    }

    // 6. MCP server exposes buildId, startedAt, stale in probe/status and persist in schema
    const mcpSrv = spawn(process.execPath, [path.join(PLUGIN_ROOT, "server", "mcp-server.mjs")], {
      env: { ...process.env, APPDATA: tmpAppData },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcpLines = [];
    mcpSrv.stdout.setEncoding("utf8");
    let mbuf = "";
    mcpSrv.stdout.on("data", (chunk) => {
      mbuf += chunk;
      const parts = mbuf.split("\n");
      mbuf = parts.pop() || "";
      for (const p of parts) if (p.trim()) mcpLines.push(JSON.parse(p));
    });
    mcpSrv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) + "\n");
    mcpSrv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "desktop_pet", arguments: { action: "probe" } } }) + "\n");
    const mcpDeadline = Date.now() + 4000;
    while (mcpLines.length < 2 && Date.now() < mcpDeadline) await new Promise((r) => setTimeout(r, 60));
    mcpSrv.kill();
    assert.equal(mcpLines.length, 2);
    assert.ok("persist" in mcpLines[0].result.tools[0].inputSchema.properties, "MCP set_config schema must expose persist");
    const mcpProbe = JSON.parse(mcpLines[1].result.content[0].text);
    assert.equal(mcpProbe.ok, true);
    assert.ok(typeof mcpProbe.buildId === "string" && mcpProbe.buildId.length > 0);
    assert.ok(typeof mcpProbe.startedAt === "number" && mcpProbe.startedAt > 0);
    assert.equal(mcpProbe.stale, false);
    assert.equal(mcpProbe.running, true, "MCP must discover non-default port1 via runtime.json");
  } finally {
    await client1.stop().catch(() => {});
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client1.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.rmSync(tmpAppData, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});

test("15. Phase 5: Fencing Token (409 stale_fence_token + bootId reset), Two-Stage Hide transition, negative-coord-safe anchor & celebrate raw-code localization", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "desktop-pet.exe must exist");
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-fence-app-"));
  const tmpLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-fence-local-"));
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const client = new DesktopPetClient({
    port: testPort,
    binPath,
    env: { APPDATA: tmpAppData, LOCALAPPDATA: tmpLocalAppData },
  });

  try {
    assert.equal((await client.ensureStarted()).ok, true);
    const token = client.readRuntimeToken();
    assert.match(token, /^[0-9a-f]{64}$/);

    // 1. /status exposes full anchor geometry (x, y, w, h, dpiScale, facing, visibleBounds, workArea)
    const st = await client.status();
    assert.equal(st.ok, true);
    assert.ok(st.anchor && typeof st.anchor === "object", "/status must expose anchor");
    assert.equal(typeof st.anchor.x, "number");
    assert.equal(typeof st.anchor.y, "number");
    assert.ok(st.anchor.w > 0 && st.anchor.h > 0);
    assert.ok(st.anchor.dpiScale >= 1.0);
    assert.ok(st.anchor.facing === 1 || st.anchor.facing === -1);
    assert.ok(st.anchor.visibleBounds && typeof st.anchor.visibleBounds.left === "number");
    assert.ok(st.anchor.workArea && typeof st.anchor.workArea.right === "number");

    // 2. Fencing Token: seq=10 accepted; stale seq=9 returns 409 stale_fence_token without mutating state
    const okFence = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        visible: false,
        persist: false,
        leaseId: "fence-lease-1",
        leaseOwner: "owner-alpha",
        fence: { bootId: "boot-alpha-1", seq: 10 },
        leaseTtlMs: 12000,
      }),
    });
    assert.equal(okFence.status, 200);
    const okFenceJson = await okFence.json();
    assert.equal(okFenceJson.effectiveVisible, false);

    const staleCfg = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        visible: true,
        persist: false,
        leaseId: "fence-lease-1",
        leaseOwner: "owner-alpha",
        fence: { bootId: "boot-alpha-1", seq: 9 },
      }),
    });
    assert.equal(staleCfg.status, 409, "Stale seq MUST return HTTP 409");
    const staleCfgJson = await staleCfg.json();
    assert.equal(staleCfgJson.ok, false);
    assert.equal(staleCfgJson.error, "stale_fence_token");

    // Confirm state was NOT mutated by stale request
    const stAfterStale = await client.status();
    assert.equal(stAfterStale.effectiveVisible, false);

    // Stale releaseLease is also rejected with 409
    const staleRel = await fetch(`${baseUrl}/api/lease/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        leaseId: "fence-lease-1",
        leaseOwner: "owner-alpha",
        fence: { bootId: "boot-alpha-1", seq: 9 },
      }),
    });
    assert.equal(staleRel.status, 409);
    assert.equal((await staleRel.json()).error, "stale_fence_token");

    // New bootId resets sequence -> seq=1 accepted and releases lease
    const newBootRel = await fetch(`${baseUrl}/api/lease/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        leaseId: "fence-lease-1",
        leaseOwner: "owner-alpha",
        fence: { bootId: "boot-alpha-2", seq: 1 },
      }),
    });
    assert.equal(newBootRel.status, 200);
    const newBootRelJson = await newBootRel.json();
    assert.equal(newBootRelJson.effectiveVisible, true);

    // 3. Two-Stage Hide transition: fade activates transition snapshot then finishes cleanly; instant skips it
    const fadeRes = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        visible: false,
        persist: false,
        leaseId: "fade-hide-1",
        leaseTtlMs: 8000,
        transition: { fx: "fade", delayMs: 60, fadeMs: 260 },
      }),
    });
    assert.equal(fadeRes.status, 200);
    const fadeJson = await fadeRes.json();
    assert.ok(fadeJson.transition && fadeJson.transition.active === true, "Two-stage fade hide must report active transition");
    assert.equal(fadeJson.transition.delayMs, 60);
    assert.equal(fadeJson.transition.fadeMs, 260);

    await new Promise((r) => setTimeout(r, 520));
    const stAfterFade = await client.status();
    assert.equal(stAfterFade.transition, null, "Transition must clear once hide deadline expires");

    await fetch(`${baseUrl}/api/lease/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ leaseId: "fade-hide-1" }),
    });

    const instantRes = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({
        visible: false,
        persist: false,
        leaseId: "instant-hide-1",
        leaseTtlMs: 8000,
        transition: { fx: "instant", fadeMs: 300 },
      }),
    });
    assert.equal(instantRes.status, 200);
    assert.equal((await instantRes.json()).transition, null, "instant transition must hide immediately");
    await fetch(`${baseUrl}/api/lease/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ leaseId: "instant-hide-1" }),
    });

    // 4. Semantic badge celebrate/greeting/notice + raw internal snake_case filter
    const trigRes = await fetch(`${baseUrl}/api/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ kind: "celebrate", text: "baton_return_celebration" }),
    });
    assert.equal(trigRes.status, 200);
    const stTrig = await client.status();
    assert.equal(stTrig.bubbleBadge, "celebrate");
    assert.notEqual(stTrig.bubbleText, "baton_return_celebration", "Raw internal snake_case code MUST be localized");
    assert.ok(stTrig.bubbleText.length > 0 && !/^[a-z0-9_]+$/.test(stTrig.bubbleText));
  } finally {
    await client.stop().catch(() => {});
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (const dir of [tmpAppData, tmpLocalAppData]) {
      for (let attempt = 0; attempt < 6; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  }
});

test("16. Phase 5: SSE GET /api/events (LOOPBACK-AUTH v2, state_snapshot id=<bootId>:<seq>, state_delta push, max 16 connections -> 503)", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "desktop-pet.exe must exist");
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-sse-app-"));
  const tmpLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-sse-local-"));
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const client = new DesktopPetClient({
    port: testPort,
    binPath,
    env: { APPDATA: tmpAppData, LOCALAPPDATA: tmpLocalAppData },
  });

  const openReqs = [];
  function openSse({ reqPath, headers = {} }) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: testPort, method: "GET", path: reqPath, headers },
        (res) => {
          res.setEncoding("utf8");
          resolve({ req, res });
        }
      );
      req.on("error", reject);
      req.end();
      openReqs.push(req);
    });
  }

  function readUntil(res, predicate, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => {
        res.off("data", onData);
        reject(new Error(`SSE read timeout; got: ${buf.slice(0, 300)}`));
      }, timeoutMs);
      function onData(chunk) {
        buf += chunk;
        if (predicate(buf)) {
          clearTimeout(timer);
          res.off("data", onData);
          resolve(buf);
        }
      }
      res.on("data", onData);
    });
  }

  try {
    assert.equal((await client.ensureStarted()).ok, true);
    const token = client.readRuntimeToken();

    // 1. Auth checks on GET /api/events: no token -> 401; bad Origin -> 403; bad Host -> 403
    const noTok = await fetch(`${baseUrl}/api/events`);
    assert.equal(noTok.status, 401, "GET /api/events without token MUST be 401");

    const badOrig = await fetch(`${baseUrl}/api/events?token=${token}`, {
      headers: { Origin: "http://localhost:3000" },
    });
    assert.equal(badOrig.status, 403, "GET /api/events with cross-port Origin MUST be 403");

    const badHost = await openSse({
      reqPath: `/api/events?token=${token}`,
      headers: { Host: `evil.example:${testPort}` },
    });
    assert.equal(badHost.res.statusCode, 403, "GET /api/events with forged Host MUST be 403");
    badHost.req.destroy();

    // 2. Authenticated SSE stream receives initial state_snapshot with id: <bootId>:<seq>, then state_delta on mutation
    const sse1 = await openSse({
      reqPath: "/api/events",
      headers: { "X-DPET-Token": token },
    });
    assert.equal(sse1.res.statusCode, 200);
    assert.ok((sse1.res.headers["content-type"] || "").includes("text/event-stream"));

    const initChunk = await readUntil(sse1.res, (s) => s.includes("event: state_snapshot") && s.includes("\n\n"));
    assert.match(initChunk, /^id: [^:\r\n]+:\d+\nevent: state_snapshot\ndata: \{/m);

    const deltaPromise = readUntil(sse1.res, (s) => s.includes("event: state_delta") && s.includes("\n\n"));
    const cfgRes = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DPET-Token": token },
      body: JSON.stringify({ ambientStyle: "minimal", persist: false }),
    });
    assert.equal(cfgRes.status, 200);
    const deltaChunk = await deltaPromise;
    assert.match(deltaChunk, /id: [^:\r\n]+:\d+\nevent: state_delta\ndata: /);
    assert.ok(deltaChunk.includes('"ambientStyle":"minimal"'));

    // 3. Open 15 more connections (total 16), verify 17th gets 503 sse_limit_reached, close 1 -> next gets 200
    const pool = [sse1];
    for (let i = 0; i < 15; i++) {
      const conn = await openSse({ reqPath: `/api/events?token=${token}` });
      assert.equal(conn.res.statusCode, 200, `Connection #${i + 2} should succeed within cap 16`);
      await readUntil(conn.res, (s) => s.includes("event: state_snapshot"));
      pool.push(conn);
    }

    const overflow = await fetch(`${baseUrl}/api/events`, {
      headers: { "X-DPET-Token": token },
    });
    assert.equal(overflow.status, 503, "17th concurrent SSE connection MUST return 503");
    const overflowJson = await overflow.json();
    assert.equal(overflowJson.error, "sse_limit_reached");

    // Close one subscriber and verify slot frees promptly (<= 600ms)
    const closed = pool.pop();
    closed.req.destroy();
    await new Promise((r) => setTimeout(r, 450));

    const recovered = await openSse({ reqPath: `/api/events?token=${token}` });
    assert.equal(recovered.res.statusCode, 200, "After closing 1 SSE client, new subscriber MUST succeed");
    pool.push(recovered);

    for (const c of pool) c.req.destroy();
  } finally {
    for (const r of openReqs) {
      try { r.destroy(); } catch {}
    }
    await client.stop().catch(() => {});
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (const dir of [tmpAppData, tmpLocalAppData]) {
      for (let attempt = 0; attempt < 6; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  }
});

test("17. Phase 5: %LOCALAPPDATA% UDF + orphan ephemeral cleanup, corrupt settings.json backup, click-blackhole removal & stage.html zero-idle/edge-bubble checks", async () => {
  const binPath = process.env.DESKTOP_PET_TEST_BIN || path.join(PLUGIN_ROOT, "bin", "desktop-pet.exe");
  assert.equal(fs.existsSync(binPath), true, "desktop-pet.exe must exist");

  // 1. Verify B2 click-blackhole removal in main.rs & zero-idle / edge-bubble / zero-GetPixel in stage.html
  const mainRs = fs.readFileSync(path.join(PLUGIN_ROOT, "native-host", "src", "main.rs"), "utf8");
  assert.equal(mainRs.includes("in_bubble"), false, "260x105 in_bubble click blackhole MUST be removed from main.rs");
  assert.equal(mainRs.includes("HTTRANSPARENT"), false, "Must never use WM_NCHITTEST HTTRANSPARENT");

  const stageHtml = fs.readFileSync(path.join(PLUGIN_ROOT, "ui", "stage.html"), "utf8");
  assert.equal(stageHtml.includes("GetPixel"), false, "Must NEVER use GetPixel");
  assert.ok(stageHtml.includes("hasNativeIpc"), "stage.html must gate 180ms HTTP polling when window.ipc exists");
  assert.ok(stageHtml.includes("shouldFlipBelow"), "stage.html must support top-edge downward bubble flip");
  assert.ok(stageHtml.includes("morphTimer"), "stage.html must retain 220ms body morph on character switch in minimal mode");
  assert.ok(stageHtml.includes("sanitizeBubbleText"), "stage.html must filter raw internal snake_case codes");
  assert.ok(stageHtml.includes("rafRunning"), "stage.html debug hook must expose rafRunning");

  // 2. Runtime behavior: corrupt settings.json backup + %LOCALAPPDATA% UDF + dead-PID orphan cleanup
  const testPort = await allocateFreePort();
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-c7-app-"));
  const tmpLocalAppData = fs.mkdtempSync(path.join(os.tmpdir(), "dpet-p5-c7-local-"));
  const appDir = path.join(tmpAppData, "antigravity-desktop-pet");
  const localDir = path.join(tmpLocalAppData, "antigravity-desktop-pet");
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(localDir, { recursive: true });

  // Seed corrupt settings.json & dead-PID orphan ephemeral profiles in both LOCALAPPDATA and legacy APPDATA
  fs.writeFileSync(path.join(appDir, "settings.json"), "{corrupt_json_payload", "utf8");
  const deadOrphanLocal = path.join(localDir, "webview2-profile-ephemeral-99999999");
  const deadOrphanApp = path.join(appDir, "webview2-profile-ephemeral-99999998");
  fs.mkdirSync(deadOrphanLocal, { recursive: true });
  fs.mkdirSync(deadOrphanApp, { recursive: true });

  const client = new DesktopPetClient({
    port: testPort,
    binPath,
    env: { APPDATA: tmpAppData, LOCALAPPDATA: tmpLocalAppData },
  });

  try {
    assert.equal((await client.ensureStarted()).ok, true);

    // Corrupt settings.json must be backed up to settings.corrupt-*.json
    const appEntries = fs.readdirSync(appDir);
    const corruptBackups = appEntries.filter((f) => /^settings\.corrupt-\d+\.json$/.test(f));
    assert.ok(corruptBackups.length >= 1, `Corrupt settings.json must be renamed to settings.corrupt-<ts>.json; got ${JSON.stringify(appEntries)}`);
    assert.equal(fs.readFileSync(path.join(appDir, corruptBackups[0]), "utf8"), "{corrupt_json_payload");

    // Dead-PID orphan ephemeral profiles must be cleaned from BOTH LOCALAPPDATA and APPDATA
    assert.equal(fs.existsSync(deadOrphanLocal), false, "Dead-PID orphan in LOCALAPPDATA must be cleaned on startup");
    assert.equal(fs.existsSync(deadOrphanApp), false, "Dead-PID orphan in legacy APPDATA must be cleaned on startup");

    // Active WebView2 profile must live under LOCALAPPDATA, NEVER under APPDATA
    const localEntries = fs.readdirSync(localDir);
    assert.ok(
      localEntries.some((f) => f.startsWith("webview2-profile-ephemeral-")),
      `Active ephemeral WebView2 UDF must be in LOCALAPPDATA; got ${JSON.stringify(localEntries)}`
    );
    assert.equal(
      appEntries.some((f) => f.startsWith("webview2-profile")),
      false,
      `APPDATA must NOT contain new WebView2 profile; got ${JSON.stringify(appEntries)}`
    );
  } finally {
    await client.stop().catch(() => {});
    const stopDeadline = Date.now() + 2500;
    while (Date.now() < stopDeadline && (await client.isAlive())) {
      await new Promise((r) => setTimeout(r, 80));
    }
    for (const dir of [tmpAppData, tmpLocalAppData]) {
      for (let attempt = 0; attempt < 6; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 150)); }
      }
    }
  }
});
