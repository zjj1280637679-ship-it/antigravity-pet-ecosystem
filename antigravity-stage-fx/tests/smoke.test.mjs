import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { loadSpecs, REPO_ROOT } from "../kernel/spec-loader.mjs";
import { StageFxFsm } from "../kernel/stage-fsm.mjs";
import { OverlayClient, isPidAlive, readStageFxRuntime } from "../server/overlay-client.mjs";
import { StageControlApi } from "../server/control-api.mjs";
import { runModelCheck } from "../tools/model-checker.mjs";
import { runKgAudit } from "../tools/kg-audit.mjs";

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

function createIsolatedSandbox(tag) {
  const appDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), `sfx-${tag}-`));
  const dataDir = path.join(appDataRoot, "antigravity-stage-fx");
  fs.mkdirSync(dataDir, { recursive: true });
  const mutexNs = `${tag}_${process.pid}_${Date.now()}`;
  const env = {
    APPDATA: appDataRoot,
    STAGE_FX_MUTEX_NAMESPACE: mutexNs,
    STAGE_FX_NO_TRAY: "1",
  };
  const cleanup = () => {
    try {
      fs.rmSync(appDataRoot, { recursive: true, force: true });
    } catch {}
  };
  return { appDataRoot, dataDir, mutexNs, env, cleanup };
}

const CANONICAL_SKINS = [
  "sprite-hero",
  "arthropod",
  "glyph-blueprint",
  "fantasy-actor",
  "stylized-craft",
  "minimal-reticle",
];

const ROSTER_FILES = [
  "roster-runtime.js",
  "gemini-neon.js",
  "gemini-classic.js",
  "warrior.js",
  "gemini.js",
  "spider.js",
  "whale.js",
  "glyph-variants.js",
  "angel.js",
  "cat.js",
  "skeleton.js",
  "odm.js",
  "stylized-craft.js",
  "codex-atlas.js",
];

const WARRIOR_SPRITES = [
  "idle.png",
  "strike.png",
  "sprint.png",
  "climb.png",
  "guard.png",
  "leap.png",
];

test("1. Exhaustive BFS (9 states, 12 invariants), 200-target chasing kinematics & 5+1 classes / 22 variants negative-liberty sweep", () => {
  const report = runModelCheck();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.equal(report.reachedStates.length, report.totalDeclaredStates);
  assert.equal(report.invariantsChecked, 12);
  assert.equal(report.kinematicsCheck.ok, true);
  assert.ok(report.kinematicsCheck.worstArrivalErrPx <= 12);
  assert.ok(report.kinematicsCheck.maxChaseMs <= 450);
  assert.ok(report.kinematicsCheck.minClearanceLogicalPx >= 40);
  assert.equal(report.rosterCheck.ok, true, JSON.stringify(report.rosterCheck.failures));
  assert.equal(report.rosterCheck.classesVerified, 6);
  assert.equal(report.rosterCheck.artClassesVerified, 5);
  assert.equal(report.rosterCheck.variantsVerified, 22);
  assert.equal(report.rosterCheck.renderCapabilitiesVerified, 6);
  assert.equal(report.rosterCheck.actorFxPoliciesVerified, 3);
  assert.equal(report.rosterCheck.legacyAliasesVerified, 17);
});

test("2. Architecture KG, Fail-Closed Rust Scan (MM-05 / PYF-05) & pure value-copied roster/warrior isolation pass with 0 violations", () => {
  const audit = runKgAudit();
  assert.equal(audit.ok, true, JSON.stringify(audit.violations));
  assert.ok(audit.scannedFiles >= 20, `Expected Fail-Closed scannedFiles >= 20, got ${audit.scannedFiles}`);
  assert.ok(audit.rustFilesScanned >= 5, `Expected Fail-Closed rustFilesScanned >= 5, got ${audit.rustFilesScanned}`);
  assert.ok(audit.sidecarFilesScanned >= 1, `Expected Fail-Closed sidecarFilesScanned >= 1, got ${audit.sidecarFilesScanned}`);
  assert.equal(audit.violations.length, 0);

  const forbiddenRoster =
    /antigravity-live-canvas|live-canvas-pet|LiveCanvasHost|pet-stage-fx|antigravity-computer-control|cua-engine|levity-screen-island|antigravity-desktop-pet|desktop-pet/i;
  for (const fname of ROSTER_FILES) {
    const full = path.join(REPO_ROOT, "assets", "roster", fname);
    assert.equal(fs.existsSync(full), true, `Missing roster asset file: ${fname}`);
    const src = fs.readFileSync(full, "utf8");
    assert.equal(forbiddenRoster.test(src), false, `REDLINE-01 violation in assets/roster/${fname}`);
  }
  for (const png of WARRIOR_SPRITES) {
    const full = path.join(REPO_ROOT, "assets", "avatars", "warrior", png);
    assert.equal(fs.existsSync(full), true, `Missing warrior sprite: ${png}`);
    assert.ok(fs.statSync(full).size > 1024, `Warrior sprite looks empty: ${png}`);
  }
});

test("3. Loopback HTTP Control, v5.0.0 5+1 Catalog (22 variants), Roster/Warrior Static Serving & Mask-ACK API + SSE", async () => {
  const specs = loadSpecs();
  const fsm = new StageFxFsm(specs);
  const overlay = new OverlayClient({ dryRun: true });
  const api = new StageControlApi({ fsm, overlay });
  const baseUrl = await api.start(0);

  let sseRes = null;
  const sseServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    sseRes = res;
  });
  await new Promise((r) => sseServer.listen(0, "127.0.0.1", r));
  const ssePort = sseServer.address().port;

  try {
    fsm.show();
    // 3a. Settings page, full v5.0.0 catalog, avatar PNGs, and roster JS static serving
    const html = await fetch(`${baseUrl}/settings`).then((r) => r.text());
    assert.ok(html.includes("原指针") && html.includes("特效指针") && html.includes("隐藏指针"));
    assert.ok(html.includes("智能防叠加") && html.includes("纯角色原生") && html.includes("强制叠加星光"));
    assert.ok(html.includes("5 大艺术类 · 22 种活体对象 + 极简准星"));

    const cat = await fetch(`${baseUrl}/api/catalog`).then((r) => r.json());
    assert.equal(cat.schemaVersion, "5.0.0");
    assert.equal(cat.defaultSkin, "sprite-hero");
    assert.equal(cat.cursorModes.length, 3);
    assert.equal(cat.cursorSkins.length, 4);
    assert.equal(cat.actorFxPolicies.length, 3);
    assert.equal(Object.keys(cat.skins).length, 6);
    let totalVariants = 0;
    for (const skinId of CANONICAL_SKINS) {
      assert.ok(cat.skins[skinId], `Catalog missing canonical skin: ${skinId}`);
      const rc = cat.skins[skinId].renderCapabilities;
      assert.equal(typeof rc?.intrinsicShadow, "boolean", `${skinId} missing intrinsicShadow`);
      assert.equal(typeof rc?.intrinsicAura, "boolean", `${skinId} missing intrinsicAura`);
      assert.equal(typeof rc?.intrinsicCastingFx, "boolean", `${skinId} missing intrinsicCastingFx`);
      assert.equal(typeof rc?.intrinsicTrail, "boolean", `${skinId} missing intrinsicTrail`);
      assert.equal(typeof rc?.stageHaloDefault, "boolean", `${skinId} missing stageHaloDefault`);
      if (Array.isArray(cat.skins[skinId].variants)) {
        totalVariants += cat.skins[skinId].variants.length;
      }
    }
    assert.equal(totalVariants, 22);
    const warriorMeta = cat.skins["sprite-hero"].variants.find((v) => v.id === "warrior");
    assert.equal(warriorMeta?.renderCapabilities?.intrinsicShadow, true);
    assert.equal(warriorMeta?.renderCapabilities?.intrinsicAura, false);

    const pol = await fetch(`${baseUrl}/api/policies`).then((r) => r.json());
    assert.equal(pol.actorFxPolicies.length, 3);

    const pngRes = await fetch(`${baseUrl}/assets/avatars/gemini-neon/idle.png`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get("content-type"), "image/png");

    const warriorPngRes = await fetch(`${baseUrl}/assets/avatars/warrior/strike.png`);
    assert.equal(warriorPngRes.status, 200);
    assert.equal(warriorPngRes.headers.get("content-type"), "image/png");

    const warriorJsRes = await fetch(`${baseUrl}/assets/roster/warrior.js`);
    assert.equal(warriorJsRes.status, 200);
    assert.ok(warriorJsRes.headers.get("content-type")?.startsWith("application/javascript"));

    const craftJsRes = await fetch(`${baseUrl}/assets/roster/stylized-craft.js`);
    assert.equal(craftJsRes.status, 200);
    assert.ok(craftJsRes.headers.get("content-type")?.startsWith("application/javascript"));

    const h = await fetch(`${baseUrl}/healthz`).then((r) => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.state, "STANDBY");
    assert.equal(h.skin, "sprite-hero");
    assert.equal(h.variant, "gemini-neon");

    // 3b. Config switching with canonical class + variant + legacy alias preserving explicit variant (with X-SFX-Token per LOOPBACK-AUTH v2)
    const authHdr = { "Content-Type": "application/json", "X-SFX-Token": api.token };
    const cfgSpiderLegacy = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({ skin: "spider", variant: "limbo" }),
    }).then((r) => r.json());
    assert.equal(cfgSpiderLegacy.ok, true);
    assert.equal(cfgSpiderLegacy.config.skin, "arthropod");
    assert.equal(cfgSpiderLegacy.config.variant, "limbo");

    const stArth = await fetch(`${baseUrl}/status`).then((r) => r.json());
    assert.equal(stArth.skin, "arthropod");
    assert.equal(stArth.variant, "limbo");
    assert.equal(stArth.variants.arthropod, "limbo");

    const cfgLegacyNeon = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({ skin: "gemini-neon", variant: "neon", actorFxPolicy: "character_only" }),
    }).then((r) => r.json());
    assert.equal(cfgLegacyNeon.ok, true);
    assert.equal(cfgLegacyNeon.config.skin, "sprite-hero");
    assert.equal(cfgLegacyNeon.config.variant, "gemini-neon");
    assert.equal(cfgLegacyNeon.config.actorFxPolicy, "character_only");

    // Trigger far click -> transitions to CHASING_TARGET
    const chase = await fetch(`${baseUrl}/api/cue`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({ kind: "click", x: 180, y: 180 }),
    }).then((r) => r.json());
    assert.equal(chase.ok, true);
    assert.equal(chase.state, "CHASING_TARGET");

    // Mask-ACK handshake
    const m1 = await fetch(`${baseUrl}/api/capture-mask`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({ phase: "mask_start", token: "cap_test_1", ttlMs: 4000 }),
    }).then((r) => r.json());
    assert.equal(m1.ok, true);
    assert.equal(m1.acked, true);
    assert.equal(m1.alpha, 0);

    const m2 = await fetch(`${baseUrl}/api/capture-mask`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify({ phase: "mask_end", token: "cap_test_1" }),
    }).then((r) => r.json());
    assert.equal(m2.ok, true);
    assert.equal(m2.state, "STANDBY");

    api.subscribeSse(`http://127.0.0.1:${ssePort}/events`);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(sseRes);
    sseRes.write(`data: ${JSON.stringify({ type: "demo.target_verified", verdict: "matched" })}\n\n`);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fsm.state, "PERFORMING_VERDICT");
    assert.equal(fsm.mood, "happy");
  } finally {
    await api.close();
    sseServer.close();
  }
});

test("4. Standalone MCP stdio server dry-run lifecycle (5 art classes, 22 variants, legacy aliases & custom atlas)", async () => {
  const serverPath = path.join(REPO_ROOT, "server", "mcp-server.mjs");
  const child = spawn(process.execPath, [serverPath, "--dry-run"], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 4000);
      pending.set(id, (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, "initialize", {});
    assert.equal(init.result.serverInfo.name, "stage-fx");

    // Legacy alias cyber-cat normalizes cleanly to fantasy-actor / cat
    const show = await rpc(2, "tools/call", {
      name: "stage_fx",
      arguments: { action: "show", skin: "cyber-cat", watchMode: "all_inputs", excludeFromCapture: true },
    });
    const showBody = JSON.parse(show.result.content[0].text);
    assert.equal(showBody.ok, true);
    assert.equal(showBody.config.skin, "fantasy-actor");
    assert.equal(showBody.config.variant, "cat");
    assert.equal(showBody.config.excludeFromCapture, true);

    // Switch via legacy spider + limbo variant + actorFxPolicy
    const cfgSpider = await rpc(3, "tools/call", {
      name: "stage_fx",
      arguments: { action: "set_config", skin: "spider", variant: "limbo", actorFxPolicy: "character_only" },
    });
    const spiderBody = JSON.parse(cfgSpider.result.content[0].text);
    assert.equal(spiderBody.ok, true);
    assert.equal(spiderBody.config.skin, "arthropod");
    assert.equal(spiderBody.config.variant, "limbo");
    assert.equal(spiderBody.config.variants.arthropod, "limbo");
    assert.equal(spiderBody.config.actorFxPolicy, "character_only");

    // Switch to stylized-craft / poly3d
    const cfgCraft = await rpc(4, "tools/call", {
      name: "stage_fx",
      arguments: { action: "set_config", skin: "stylized-craft", variant: "poly3d" },
    });
    const craftBody = JSON.parse(cfgCraft.result.content[0].text);
    assert.equal(craftBody.ok, true);
    assert.equal(craftBody.config.skin, "stylized-craft");
    assert.equal(craftBody.config.variant, "poly3d");

    // Switch to custom Codex atlas
    const cfgCustom = await rpc(5, "tools/call", {
      name: "stage_fx",
      arguments: { action: "set_config", skin: "custom", customAtlasPath: "C:/mock/codex-atlas.png" },
    });
    const customBody = JSON.parse(cfgCustom.result.content[0].text);
    assert.equal(customBody.ok, true);
    assert.equal(customBody.config.skin, "custom");
    assert.equal(customBody.config.customAtlasPath, "C:/mock/codex-atlas.png");

    const trig = await rpc(6, "tools/call", {
      name: "stage_fx",
      arguments: { action: "trigger", kind: "click", x: 200, y: 200 },
    });
    const trigBody = JSON.parse(trig.result.content[0].text);
    assert.equal(trigBody.ok, true);
    assert.equal(trigBody.state, "CHASING_TARGET");

    await rpc(7, "tools/call", { name: "stage_fx", arguments: { action: "stop" } });
  } finally {
    child.stdin.end();
    await new Promise((r) => child.once("exit", r));
  }
});

test("5. Real native bin/stage-fx-overlay.exe: sprite-hero/gemini-neon + AI-only silent idle + full-body chasing KPI + all 5 classes & legacy alias live switch + auto-dismiss", async () => {
  const sb = createIsolatedSandbox("t5");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    const ready = await client.ensureStarted({ skin: "gemini-neon", watchMode: "injected_only" });
    assert.equal(ready.event, "ready");
    assert.equal(ready.httpPort, port);

    // 5a. SFX-INV-11: Armed AI-only startup MUST normalize gemini-neon -> sprite-hero/gemini-neon and start 100% invisible (alpha === 0)!
    await new Promise((r) => setTimeout(r, 120));
    const s0 = await client.send("status");
    assert.equal(s0.skin, "sprite-hero");
    assert.equal(s0.variant, "gemini-neon");
    assert.equal(s0.spritePackLoaded, true, "Self-contained sprite-hero pack must load cleanly");
    assert.equal(s0.aiSessionActive, false, "Must NOT be visible before AI acts");
    assert.equal(s0.effectiveAlpha, 0, "Effective alpha must be 0 during human-only idle");
    assert.equal(s0.excludeFromCapture, true);
    assert.equal(s0.actor.staticCornerDisk, false);

    // 5b. Speed up auto-hide for test (650ms, persist=false) & test fx_pointer + hidden + restore_cursor
    await client.send("config", { aiIdleHideMs: 650, cursorMode: "fx_pointer", cursorSkin: "star_wand", persist: false });
    await client.send("cue", { kind: "click", x: 240, y: 220, source: "os_injected", banner: "AI Click 1" });
    await new Promise((r) => setTimeout(r, 380));
    const s1 = await client.send("status");
    assert.equal(s1.aiSessionActive, true, "AI click must summon avatar");
    assert.equal(s1.cursorMode, "fx_pointer");
    assert.equal(s1.cursorSkin, "star_wand");
    assert.ok(s1.effectiveAlpha > 0.5, `Summoned alpha should be visible (${s1.effectiveAlpha})`);
    assert.equal(s1.spritePose, "work", "Clicking should switch to work_cast pose");
    assert.ok(s1.metrics.distToAnchorPx <= 12, `Jump 1 arrival err=${s1.metrics.distToAnchorPx}px`);

    // 5c. Test hidden pointer mode & caret jump 2 (>400px chase)
    await client.send("config", { cursorMode: "hidden", persist: false });
    await client.send("cue", { kind: "key_pulse", x: 940, y: 520, source: "os_injected", banner: "AI Caret Jump 2" });
    const winXBefore = s1.actor.windowX;
    await new Promise((r) => setTimeout(r, 400));
    const s2 = await client.send("status");
    assert.equal(s2.cursorMode, "hidden");
    assert.ok(Math.abs(s2.actor.windowX - winXBefore) > 400, `Actor must physically chase across screen (dx=${s2.actor.windowX - winXBefore})`);
    assert.ok(s2.metrics.distToAnchorPx <= 12, `Jump 2 arrival err=${s2.metrics.distToAnchorPx}px`);

    // 5d. Wait past aiIdleHideMs (650ms + fade 450ms) -> MUST auto-dismiss cleanly back to alpha === 0 & restore OS cursor!
    await new Promise((r) => setTimeout(r, 1150));
    const s3 = await client.send("status");
    assert.equal(s3.aiSessionActive, false, "Must auto-dismiss after AI stops acting");
    assert.equal(s3.effectiveAlpha, 0, `Must fade completely to alpha=0 after AI ends (got ${s3.effectiveAlpha})`);
    assert.equal(s3.osCursorSuppressed, false, "SFX-INV-12: OS cursor MUST be restored when AI finishes!");
    await client.send("config", { cursorMode: "native", persist: false });

    // 5e. Mask-ACK check
    const m1 = await client.send("mask_begin", { token: "live_m1", ttlMs: 3000 });
    assert.equal(m1.acked, true);
    assert.equal(m1.masked, true);
    const m2 = await client.send("mask_end", { token: "live_m1" });
    assert.equal(m2.masked, false);

    // 5f. Live switching across ALL 5 Art Classes, key variants, minimal-reticle, and legacy aliases (persist: false)
    const rosterCases = [
      { req: { skin: "sprite-hero", variant: "warrior" }, expectSkin: "sprite-hero", expectVariant: "warrior" },
      { req: { skin: "sprite-hero", variant: "blackcat" }, expectSkin: "sprite-hero", expectVariant: "blackcat" },
      { req: { skin: "sprite-hero", variant: "gemini-classic" }, expectSkin: "sprite-hero", expectVariant: "gemini-classic" },
      { req: { skin: "arthropod", variant: "prism" }, expectSkin: "arthropod", expectVariant: "prism" },
      { req: { skin: "arthropod", variant: "limbo" }, expectSkin: "arthropod", expectVariant: "limbo" },
      { req: { skin: "glyph-blueprint", variant: "whale" }, expectSkin: "glyph-blueprint", expectVariant: "whale" },
      { req: { skin: "glyph-blueprint", variant: "braille-cat" }, expectSkin: "glyph-blueprint", expectVariant: "braille-cat" },
      { req: { skin: "glyph-blueprint", variant: "blueprint-line" }, expectSkin: "glyph-blueprint", expectVariant: "blueprint-line" },
      { req: { skin: "fantasy-actor", variant: "odm" }, expectSkin: "fantasy-actor", expectVariant: "odm" },
      { req: { skin: "fantasy-actor", variant: "cat" }, expectSkin: "fantasy-actor", expectVariant: "cat" },
      { req: { skin: "fantasy-actor", variant: "gemini-star" }, expectSkin: "fantasy-actor", expectVariant: "gemini-star" },
      { req: { skin: "stylized-craft", variant: "ink" }, expectSkin: "stylized-craft", expectVariant: "ink" },
      { req: { skin: "stylized-craft", variant: "poly3d" }, expectSkin: "stylized-craft", expectVariant: "poly3d" },
      { req: { skin: "stylized-craft", variant: "origami" }, expectSkin: "stylized-craft", expectVariant: "origami" },
      { req: { skin: "minimal-reticle" }, expectSkin: "minimal-reticle", expectVariant: "" },
      // Legacy aliases + explicit variant preservation
      { req: { skin: "spider", variant: "limbo" }, expectSkin: "arthropod", expectVariant: "limbo" },
      { req: { skin: "gemini-neon", variant: "neon" }, expectSkin: "sprite-hero", expectVariant: "gemini-neon" },
      { req: { skin: "gemini-blackcat" }, expectSkin: "sprite-hero", expectVariant: "blackcat" },
      { req: { skin: "ironclad-warrior" }, expectSkin: "sprite-hero", expectVariant: "warrior" },
      { req: { skin: "cyber-cat" }, expectSkin: "fantasy-actor", expectVariant: "cat" },
    ];
    for (const tc of rosterCases) {
      const cfgAck = await client.send("config", { ...tc.req, persist: false });
      assert.equal(cfgAck.ok, true, `Overlay rejected config ${JSON.stringify(tc.req)}`);
      const st = await client.send("status");
      assert.equal(st.skin, tc.expectSkin, `Expected skin ${tc.expectSkin} for ${JSON.stringify(tc.req)}, got ${st.skin}`);
      assert.equal(st.variant, tc.expectVariant, `Expected variant ${tc.expectVariant} for ${JSON.stringify(tc.req)}, got ${st.variant}`);
    }

    // 5g. Live actorFxPolicy decoupling & negative-liberty switching check (persist: false)
    for (const pol of ["character_only", "stage_enhanced", "auto"]) {
      const ack = await client.send("config", { actorFxPolicy: pol, persist: false });
      assert.equal(ack.ok, true, `Overlay rejected actorFxPolicy=${pol}`);
      assert.equal(ack.actorFxPolicy, pol);
      const st = await client.send("status");
      assert.equal(st.actorFxPolicy, pol);
      assert.equal(st.config.actorFxPolicy, pol);
    }

    await client.send("config", { skin: "sprite-hero", variant: "gemini-neon", actorFxPolicy: "auto", persist: false });
  } finally {
    await client.stop();
    sb.cleanup();
  }
});

test("6. Native Antigravity AUX_PANE sidecar (sidecars/canvas): manifest, zero-glue isolation, HTML/preload/token, proxy, static assets & 401/200 auth", async () => {
  const sidecarDir = path.join(REPO_ROOT, "sidecars", "canvas");
  const sidecarJsonPath = path.join(sidecarDir, "sidecar.json");
  const sidecarPkgPath = path.join(sidecarDir, "package.json");
  const sidecarMainPath = path.join(sidecarDir, "main.mjs");

  // 6a. UTF-8 no-BOM manifests + zero-glue redline check
  for (const jsonFile of [sidecarJsonPath, sidecarPkgPath]) {
    const rawBuf = fs.readFileSync(jsonFile);
    assert.equal(
      rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf,
      false,
      `${path.basename(jsonFile)} must be UTF-8 without BOM`,
    );
  }
  const manifest = JSON.parse(fs.readFileSync(sidecarJsonPath, "utf8"));
  assert.equal(manifest.command, "node");
  assert.deepEqual(manifest.args, ["main.mjs"]);
  assert.equal(manifest.has_web_ui, true);
  assert.equal(manifest.ui_config?.views?.[0]?.entrypoint, "SIDECAR_UI_ENTRYPOINT_AUX_PANE");
  assert.equal(manifest.ui_config?.views?.[0]?.path, "/");

  const pkg = JSON.parse(fs.readFileSync(sidecarPkgPath, "utf8"));
  assert.equal(pkg.type, "module");

  const mainSrc = fs.readFileSync(sidecarMainPath, "utf8");
  const forbiddenSidecar =
    /antigravity-live-canvas|live-canvas-pet|LiveCanvasHost|pet-stage-fx|antigravity-computer-control|cua-engine|levity-screen-island|antigravity-desktop-pet|desktop-pet|pet-director|\bSendInput\b|\bSetCursorPos\b|\bmouse_event\b|\bkeybd_event\b/i;
  assert.equal(forbiddenSidecar.test(mainSrc), false, "REDLINE violation in sidecars/canvas/main.mjs");

  // 6b. Isolated mock upstream server (NEVER mutates real user settings or :19520!)
  const receivedPosts = [];
  const catalogRaw = fs.readFileSync(path.join(REPO_ROOT, "specs", "skins-catalog.json"));
  const mockUpstream = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const sendJson = (status, obj) => {
      const payload = JSON.stringify(obj);
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(payload, "utf8"),
      });
      res.end(payload);
    };

    if (req.method === "GET" && reqUrl.pathname === "/status") {
      return sendJson(200, {
        ok: true,
        service: "stage-fx",
        skin: "sprite-hero",
        variant: "gemini-neon",
        watchMode: "injected_only",
        aiSessionActive: false,
      });
    }
    if (req.method === "GET" && reqUrl.pathname === "/probe") {
      return sendJson(200, { ok: true, fsm: { state: "STANDBY" }, echoQuery: reqUrl.searchParams.get("check") || "" });
    }
    if (req.method === "GET" && reqUrl.pathname === "/api/catalog") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": catalogRaw.length });
      return res.end(catalogRaw);
    }
    if (req.method === "GET" && reqUrl.pathname === "/api/policies") {
      return sendJson(200, {
        placement: { sidePolicies: [{ id: "auto_window_fit", label: "智能贴窗" }] },
        typingPointerPolicies: [{ id: "auto_dim", label: "打字柔暗" }],
        actorFxPolicies: [{ id: "auto" }, { id: "character_only" }, { id: "stage_enhanced" }],
      });
    }
    if (req.method === "GET" && reqUrl.pathname === "/api/config") {
      return sendJson(200, { ok: true, config: { skin: "sprite-hero", variant: "gemini-neon" } });
    }
    if (req.method === "GET" && reqUrl.pathname === "/api/yield-status") {
      return sendJson(200, { ok: true, active: false });
    }
    if (req.method === "POST") {
      let bodyStr = "";
      req.on("data", (c) => {
        bodyStr += c;
      });
      req.on("end", () => {
        const parsed = bodyStr ? JSON.parse(bodyStr) : {};
        receivedPosts.push({ path: reqUrl.pathname, body: parsed });
        if (reqUrl.pathname === "/api/config") {
          return sendJson(200, {
            ok: true,
            received: parsed,
            config: { skin: parsed.skin || "sprite-hero", variant: parsed.variant || "gemini-neon" },
          });
        }
        if (reqUrl.pathname === "/api/preview") {
          return sendJson(200, { ok: true, previewStarted: true });
        }
        return sendJson(200, { ok: true, path: reqUrl.pathname, received: parsed });
      });
      return;
    }
    sendJson(404, { ok: false, error: "mock_not_found" });
  });

  await new Promise((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
  const mockPort = mockUpstream.address().port;

  // 6c. Spawn real sidecars/canvas/main.mjs with Antigravity sidecar env vars
  const nodeModulesPath = path.join(os.homedir(), ".gemini", "antigravity", "lib", "node_modules");
  assert.equal(
    fs.existsSync(path.join(nodeModulesPath, "sidecar_sdk", "index.mjs")),
    true,
    `Expected Antigravity sidecar_sdk under ${nodeModulesPath}`,
  );

  const sidecarPort = 19621;
  const sidecarToken = "tok123";
  const sidecarBase = `http://127.0.0.1:${sidecarPort}`;
  let stdoutBuf = "";
  let stderrBuf = "";

  const child = spawn(process.execPath, [sidecarMainPath], {
    cwd: sidecarDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_PATH: nodeModulesPath,
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
      ANTIGRAVITY_CSRF_TOKEN: "test",
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(sidecarPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: sidecarToken,
      STAGE_FX_URL: `http://127.0.0.1:${mockPort}`,
    },
  });

  const waitReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Sidecar failed to start within 5s. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, 5000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk;
      if (stdoutBuf.includes("[sidecar] listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Sidecar exited early (code=${code}). stdout=${stdoutBuf} stderr=${stderrBuf}`));
    });
  });

  let mockClosed = false;
  const closeMock = async () => {
    if (mockClosed) return;
    mockClosed = true;
    await new Promise((resolve) => mockUpstream.close(() => resolve()));
  };

  try {
    await waitReady;

    // 6d. GET / returns 200 HTML containing /preload.js & X-Sidecar-Token & dark-theme lock
    const rootRes = await fetch(`${sidecarBase}/`);
    assert.equal(rootRes.status, 200);
    assert.ok(rootRes.headers.get("content-type")?.includes("text/html"));
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.includes("/preload.js"), "GET / must inject /preload.js");
    assert.ok(rootHtml.includes("X-Sidecar-Token"), "GET / must inject X-Sidecar-Token fetch wrapper");
    assert.ok(rootHtml.includes("/api/sidecar-launch"), "GET / must include offline one-click launch banner");
    assert.ok(rootHtml.includes("#070b14 !important"), "GET / must lock dark theme against preload.js");

    // 6e. GET /preload.js returns 200 JS
    const preloadRes = await fetch(`${sidecarBase}/preload.js`);
    assert.equal(preloadRes.status, 200);
    assert.ok(preloadRes.headers.get("content-type")?.includes("javascript"));
    const preloadJs = await preloadRes.text();
    assert.ok(preloadJs.includes("window.sidecar"));

    // 6f. GET /status, /api/catalog, /api/policies, /probe, /api/yield-status proxy cleanly (200 JSON)
    const statusRes = await fetch(`${sidecarBase}/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.service, "stage-fx");

    const catalogRes = await fetch(`${sidecarBase}/api/catalog`);
    assert.equal(catalogRes.status, 200);
    const catalogJson = await catalogRes.json();
    assert.equal(catalogJson.schemaVersion, "5.0.0");
    assert.equal(Object.keys(catalogJson.skins).length, 6);

    const policiesRes = await fetch(`${sidecarBase}/api/policies`);
    assert.equal(policiesRes.status, 200);
    const policiesJson = await policiesRes.json();
    assert.equal(policiesJson.actorFxPolicies.length, 3);

    const probeRes = await fetch(`${sidecarBase}/probe?check=ok`);
    assert.equal(probeRes.status, 200);
    const probeJson = await probeRes.json();
    assert.equal(probeJson.ok, true);
    assert.equal(probeJson.echoQuery, "ok");

    const yieldStRes = await fetch(`${sidecarBase}/api/yield-status`);
    assert.equal(yieldStRes.status, 200);
    assert.equal((await yieldStRes.json()).ok, true);

    // 6g. Static asset routes return 200 with proper MIME types
    const svgRes = await fetch(`${sidecarBase}/assets/logo.svg`);
    assert.equal(svgRes.status, 200);
    assert.ok(svgRes.headers.get("content-type")?.includes("image/svg+xml"));

    const pngRes = await fetch(`${sidecarBase}/assets/avatars/warrior/idle.png`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get("content-type"), "image/png");

    const jsRes = await fetch(`${sidecarBase}/assets/roster/roster-runtime.js`);
    assert.equal(jsRes.status, 200);
    assert.ok(jsRes.headers.get("content-type")?.includes("javascript"));

    const favRes = await fetch(`${sidecarBase}/favicon.ico`);
    assert.equal(favRes.status, 200);

    // 6h. Auth enforcement: unauthenticated POST -> 401; authenticated POST against mock -> 200
    const unauthRes = await fetch(`${sidecarBase}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skin: "sprite-hero", variant: "warrior", persist: false }),
    });
    assert.equal(unauthRes.status, 401);

    const badTokRes = await fetch(`${sidecarBase}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sidecar-Token": "wrong-token" },
      body: JSON.stringify({ skin: "sprite-hero", variant: "warrior", persist: false }),
    });
    assert.equal(badTokRes.status, 401);

    const authRes = await fetch(`${sidecarBase}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sidecar-Token": sidecarToken },
      body: JSON.stringify({ skin: "sprite-hero", variant: "warrior", persist: false }),
    });
    assert.equal(authRes.status, 200);
    const authJson = await authRes.json();
    assert.equal(authJson.ok, true);
    assert.equal(authJson.received.variant, "warrior");
    assert.equal(receivedPosts.length, 1);
    assert.equal(receivedPosts[0].path, "/api/config");

    const authPreviewRes = await fetch(`${sidecarBase}/api/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sidecar-Token": sidecarToken },
      body: "{}",
    });
    assert.equal(authPreviewRes.status, 200);
    assert.equal((await authPreviewRes.json()).previewStarted, true);

    // 6i. Graceful 503 offline JSON on /status + 200 local spec fallbacks on /api/catalog & /api/policies when upstream daemon is down
    await closeMock();
    const offlineRes = await fetch(`${sidecarBase}/status`);
    assert.equal(offlineRes.status, 503);
    const offlineJson = await offlineRes.json();
    assert.equal(offlineJson.ok, false);
    assert.equal(offlineJson.offline, true);

    const offlineCatRes = await fetch(`${sidecarBase}/api/catalog`);
    assert.equal(offlineCatRes.status, 200);
    assert.equal(offlineCatRes.headers.get("x-stagefx-fallback"), "local-spec");
    const offlineCatJson = await offlineCatRes.json();
    assert.equal(offlineCatJson.schemaVersion, "5.0.0");
    assert.equal(Object.keys(offlineCatJson.skins).length, 6);

    const offlinePolRes = await fetch(`${sidecarBase}/api/policies`);
    assert.equal(offlinePolRes.status, 200);
    assert.equal(offlinePolRes.headers.get("x-stagefx-fallback"), "local-spec");
    const offlinePolJson = await offlinePolRes.json();
    assert.ok(offlinePolJson.placement);
    assert.ok(Array.isArray(offlinePolJson.typingPointerPolicies));
    assert.equal(offlinePolJson.actorFxPolicies.length, 3);
  } finally {
    if (child.exitCode === null && !child.killed) {
      child.kill();
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        child.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    await closeMock();
  }
});

test("7. MM-01 Wire Contract, Golden /status Snapshot Parity, Taxonomy & Route Parity (ui ⊆ sidecar ⊆ wire-contract ⊆ http_server.rs)", () => {
  const wcPath = path.join(REPO_ROOT, "specs", "wire-contract.json");
  const rawBuf = fs.readFileSync(wcPath);
  assert.equal(
    rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf,
    false,
    "specs/wire-contract.json must be UTF-8 without BOM",
  );
  const wc = JSON.parse(rawBuf.toString("utf8"));
  assert.equal(wc.plugin, "stage-fx");
  assert.equal(wc.port, 19520);
  assert.equal(wc.shutdownEndpoint, "/api/shutdown");

  // 7a. Route parity: ui/settings.html fetch(...) ⊆ sidecars/canvas/main.mjs ⊆ specs/wire-contract.json ⊆ http_server.rs
  const settingsHtml = fs.readFileSync(path.join(REPO_ROOT, "ui", "settings.html"), "utf8");
  const sidecarSrc = fs.readFileSync(path.join(REPO_ROOT, "sidecars", "canvas", "main.mjs"), "utf8");
  const httpServerRs = fs.readFileSync(path.join(REPO_ROOT, "native-host", "src", "http_server.rs"), "utf8");

  const uiFetchPaths = new Set();
  for (const m of settingsHtml.matchAll(/fetch\(\s*["'](\/[^"'?#\s]+)["']/g)) {
    uiFetchPaths.add(m[1]);
  }
  assert.ok(uiFetchPaths.size >= 7, `Expected >= 7 fetch routes in ui/settings.html, found ${uiFetchPaths.size}`);

  const contractAllRoutes = new Set([...wc.routes.GET, ...wc.routes.POST]);
  assert.ok(contractAllRoutes.has("/probe"), "wire-contract.json must declare /probe");
  assert.equal(contractAllRoutes.has("/api/show"), false, "Phantom /api/show must not exist in wire-contract.json");
  assert.equal(contractAllRoutes.has("/api/hide"), false, "Phantom /api/hide must not exist in wire-contract.json");

  // Extract GET & POST proxy routes from sidecars/canvas/main.mjs
  const sidecarApiRoutes = new Set();
  const getArrMatch = sidecarSrc.match(/const GET_PROXY_ROUTES\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(getArrMatch, "Missing GET_PROXY_ROUTES in sidecars/canvas/main.mjs");
  for (const m of getArrMatch[1].matchAll(/['"](\/[^'"]+)['"]/g)) {
    sidecarApiRoutes.add(m[1]);
  }
  const postArrMatch = sidecarSrc.match(/const POST_PROXY_ROUTES\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(postArrMatch, "Missing POST_PROXY_ROUTES in sidecars/canvas/main.mjs");
  for (const m of postArrMatch[1].matchAll(/['"](\/[^'"]+)['"]/g)) {
    sidecarApiRoutes.add(m[1]);
  }
  for (const m of sidecarSrc.matchAll(/registerApi\(\s*['"](\/[^'"]+)['"]/g)) {
    sidecarApiRoutes.add(m[1]);
  }

  for (const uiRoute of uiFetchPaths) {
    assert.ok(sidecarApiRoutes.has(uiRoute), `UI route ${uiRoute} missing in sidecars/canvas/main.mjs`);
    assert.ok(contractAllRoutes.has(uiRoute), `UI route ${uiRoute} missing in specs/wire-contract.json`);
  }

  const sidecarOnly = new Set([
    ...(wc.routes.sidecarOnlyPOST || []),
    ...(wc.routes.sidecarOnlyGET || []),
  ]);
  assert.ok(sidecarOnly.has("/api/sidecar-launch"), "wire-contract.json must declare /api/sidecar-launch");
  assert.ok(sidecarOnly.has("/api/asset"), "wire-contract.json must declare sidecarOnlyGET /api/asset");
  assert.ok(sidecarOnly.has("/api/sidecar-prefs"), "wire-contract.json must declare /api/sidecar-prefs");
  assert.equal(wc.singleInstanceMutex, "Local\\AntigravityStageFxOverlay_Global");
  assert.equal(wc.securityBaseline?.corsWildcard, false);
  assert.deepEqual(wc.securityBaseline?.originAllowlist, ["127.0.0.1", "localhost"]);
  assert.equal(wc.securityBaseline?.tokenHeader, "X-SFX-Token");
  assert.equal(wc.securityBaseline?.runtimeFile, "runtime.json");
  assert.equal(
    httpServerRs.includes("Access-Control-Allow-Origin: *"),
    false,
    "MM-04: http_server.rs MUST NOT contain wildcard Access-Control-Allow-Origin: *",
  );
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "native", "StageFxRenderer.cs")),
    false,
    "Dead legacy native/StageFxRenderer.cs must be deleted",
  );
  for (const scRoute of sidecarApiRoutes) {
    if (sidecarOnly.has(scRoute)) continue;
    assert.ok(contractAllRoutes.has(scRoute), `Sidecar route ${scRoute} missing in specs/wire-contract.json (dead route!)`);
    assert.ok(
      httpServerRs.includes(`"${scRoute}"`),
      `Sidecar route ${scRoute} missing in native-host/src/http_server.rs (dead route!)`,
    );
  }
  assert.equal(sidecarApiRoutes.has("/api/show"), false, "Phantom /api/show must be removed from sidecars/canvas/main.mjs");
  assert.equal(sidecarApiRoutes.has("/api/hide"), false, "Phantom /api/hide must be removed from sidecars/canvas/main.mjs");

  // 7b. Golden /status snapshot fields align with native-host/src/config.rs & http_server.rs
  const configRs = fs.readFileSync(path.join(REPO_ROOT, "native-host", "src", "config.rs"), "utf8");
  const snap = wc.statusGoldenSnapshot;
  assert.equal(typeof snap.aiSessionActive, "boolean");
  assert.equal(typeof snap.actor?.chasing, "boolean");
  assert.equal(typeof snap.frame?.fsmState, "string");
  assert.equal(typeof snap.config?.skin, "string");
  assert.equal(typeof snap.config?.variant, "string");
  assert.equal(typeof snap.config?.cursorMode, "string");
  assert.equal(typeof snap.config?.actorFxPolicy, "string");
  assert.ok(configRs.includes('"aiSessionActive"'), "config.rs must emit aiSessionActive");
  assert.ok(configRs.includes('"chasing"'), "config.rs must emit actor.chasing");
  assert.ok(configRs.includes('"fsmState"'), "config.rs must emit frame.fsmState");
  assert.ok(httpServerRs.includes('m.insert("frame".to_string(), frame)'), "http_server.rs must attach frame to /status & /probe");

  // 7c. Taxonomy parity with skins-catalog.json (5 art classes x 22 objects + minimal-reticle + 14 canonical aliases)
  const catalog = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "specs", "skins-catalog.json"), "utf8"));
  assert.equal(wc.taxonomy.artClasses.length, 5);
  let totalObjects = 0;
  for (const cls of wc.taxonomy.artClasses) {
    assert.ok(catalog.skins[cls.id], `Catalog missing art class ${cls.id}`);
    const catVars = catalog.skins[cls.id].variants.map((v) => v.id);
    assert.deepEqual(cls.objects, catVars, `Object list mismatch for ${cls.id}`);
    totalObjects += cls.objects.length;
  }
  assert.equal(totalObjects, 22);
  assert.deepEqual(wc.taxonomy.stageOnlyObjects, ["minimal-reticle"]);
  assert.equal(Object.keys(wc.taxonomy.legacyAliases).length, 14);
  for (const [alias, target] of Object.entries(wc.taxonomy.legacyAliases)) {
    const catAlias = catalog.legacyAliases[alias];
    assert.ok(catAlias, `Alias ${alias} missing in skins-catalog.json`);
    assert.equal(catAlias.skin, target.classId, `Alias ${alias} class mismatch`);
    assert.equal(catAlias.variant, target.variant, `Alias ${alias} variant mismatch`);
  }
});

test("8. MM-02 Live Rust binary: /probe HTTP parity, non-contaminating volatile TTL overlay & cursor polarity fix (SFX-INV-12)", async () => {
  const sb = createIsolatedSandbox("t8");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    const ready = await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    assert.equal(ready.event, "ready");
    assert.equal(ready.httpPort, port, "Expected live isolated HTTP port");
    const baseUrl = `http://127.0.0.1:${ready.httpPort}`;

    // 8a. HTTP GET /status & GET /probe return golden fields (aiSessionActive, actor.chasing, frame.fsmState)
    const [httpStatus, httpProbe] = await Promise.all([
      fetch(`${baseUrl}/status`).then((r) => r.json()),
      fetch(`${baseUrl}/probe`).then((r) => r.json()),
    ]);
    for (const payload of [httpStatus, httpProbe]) {
      assert.equal(payload.ok, true);
      assert.equal(typeof payload.aiSessionActive, "boolean");
      assert.equal(typeof payload.actor?.chasing, "boolean");
      assert.equal(typeof payload.frame?.fsmState, "string");
      assert.equal(payload.config?.skin, "sprite-hero");
      assert.equal(payload.durableConfig?.skin, "sprite-hero");
    }

    // 8b. Volatile overlay (persist: false) with short TTL NEVER contaminates durableConfig & auto-expires
    const rt8 = readStageFxRuntime(sb.dataDir);
    assert.ok(rt8?.token, "runtime.json token must exist for authenticated POST /api/config");
    const volRes = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SFX-Token": rt8.token },
      body: JSON.stringify({
        skin: "arthropod",
        variant: "limbo",
        cursorMode: "hidden",
        persist: false,
        leaseId: "smoke-volatile-ttl",
        leaseOwner: "smoke-test",
        leaseTtlMs: 550,
      }),
    }).then((r) => r.json());
    assert.equal(volRes.ok, true);
    assert.equal(volRes.skin, "arthropod");
    assert.equal(volRes.variant, "limbo");

    const midSt = await fetch(`${baseUrl}/status`).then((r) => r.json());
    assert.equal(midSt.skin, "arthropod");
    assert.equal(midSt.variant, "limbo");
    assert.equal(midSt.cursorMode, "hidden");
    assert.equal(midSt.durableConfig.skin, "sprite-hero", "Volatile overlay MUST NOT contaminate durableConfig!");
    assert.equal(midSt.durableConfig.cursorMode, "native", "Volatile overlay MUST NOT contaminate durable cursorMode!");
    assert.ok(midSt.activeVolatileLeases.some((l) => l.leaseId === "smoke-volatile-ttl"));

    // Wait past 550ms TTL without releasing -> auto-reverts to durableConfig!
    await new Promise((r) => setTimeout(r, 800));
    const postTtlSt = await fetch(`${baseUrl}/status`).then((r) => r.json());
    assert.equal(postTtlSt.skin, "sprite-hero", "Expired volatile overlay must auto-revert to durableConfig");
    assert.equal(postTtlSt.cursorMode, "native");
    assert.equal(postTtlSt.activeVolatileLeases.length, 0);

    // 8c. Cursor polarity fix: all_inputs + fx_pointer MUST NOT suppress physical OS cursor on os_physical human events!
    await client.send("config", {
      watchMode: "all_inputs",
      cursorMode: "fx_pointer",
      persist: false,
      leaseId: "polarity-test",
      leaseTtlMs: 5000,
    });
    await client.send("cue", { kind: "click", x: 320, y: 320, source: "os_physical", banner: "Human physical click" });
    await new Promise((r) => setTimeout(r, 180));
    const polSt = await client.send("status");
    assert.equal(polSt.watchMode, "all_inputs");
    assert.equal(polSt.cursorMode, "fx_pointer");
    assert.equal(
      polSt.osCursorSuppressed,
      false,
      "SFX-INV-12 polarity fix: non-injected os_physical event MUST NOT suppress physical OS cursor in all_inputs+fx_pointer!",
    );

    // Clean release
    await client.send("config", { clearVolatile: true, persist: false });
  } finally {
    await client.stop();
    sb.cleanup();
  }
});

test("9. MM-03 Single Control Plane, Global Mutex (port-independent), runtime.json & Detached Reuse (PYF-03 / WR-04 / M-19)", async () => {
  const sb = createIsolatedSandbox("t9");
  const port1 = await allocateFreePort();
  const port2 = await allocateFreePort();
  const client1 = new OverlayClient({ dryRun: false, port: port1, dataDir: sb.dataDir, env: sb.env });
  const client2 = new OverlayClient({ dryRun: false, port: port1, dataDir: sb.dataDir, env: sb.env });

  try {
    // 9a. First client launches detached standalone daemon and creates UTF-8 no-BOM runtime.json
    const r1 = await client1.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    assert.equal(r1.event, "ready");
    assert.equal(r1.reused, false);
    assert.equal(r1.httpPort, port1);
    assert.ok(r1.pid > 0);

    const rtPath = path.join(sb.dataDir, "runtime.json");
    assert.equal(fs.existsSync(rtPath), true, "runtime.json must be written on startup");
    const rtRawBuf = fs.readFileSync(rtPath);
    assert.equal(
      rtRawBuf[0] === 0xef && rtRawBuf[1] === 0xbb && rtRawBuf[2] === 0xbf,
      false,
      "runtime.json must be UTF-8 without BOM",
    );
    const rt = readStageFxRuntime(sb.dataDir);
    assert.ok(rt && rt.alive);
    assert.equal(rt.pid, r1.pid);
    assert.equal(rt.port, port1);
    assert.match(rt.token, /^[0-9a-f]{64}$/, "runtime.json token must be 64 lowercase hex chars");
    assert.ok(rt.startedAt > 0);

    // 9b. Second OverlayClient MUST reuse the single running daemon without spawning a split-brain child!
    const r2 = await client2.ensureStarted({ skin: "sprite-hero" });
    assert.equal(r2.reused, true, "Second OverlayClient must reuse live daemon");
    assert.equal(r2.pid, r1.pid, "Must reuse exact same daemon PID");
    assert.equal(r2.httpPort, port1);

    // 9c. Detaching client2 (as ephemeral MCP exit does) MUST NOT kill the daemon (WR-04 parallel_safe!)
    client2.detach();
    assert.equal(isPidAlive(r1.pid), true, "Daemon must survive client2.detach()");

    // 9d. Global Mutex is port-independent: spawning a 2nd exe on a DIFFERENT --http-port MUST exit immediately!
    const dupExe = path.join(REPO_ROOT, "bin", "stage-fx-overlay.exe");
    const dupChild = spawn(dupExe, ["--standalone", "--http-port", String(port2)], {
      cwd: REPO_ROOT,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, ...sb.env },
    });
    const dupExitCode = await new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        try { dupChild.kill(); } catch {}
        reject(new Error("Duplicate stage-fx-overlay.exe did not exit under global mutex!"));
      }, 3000);
      dupChild.once("exit", (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
    assert.equal(dupExitCode, 0, "Duplicate instance must exit cleanly");
    const dupProbe = await fetch(`http://127.0.0.1:${port2}/healthz`).catch(() => null);
    assert.equal(dupProbe, null, "Second port must NOT be bound by duplicate instance");

    // 9e. Graceful stop removes runtime.json and exits cleanly
    await client1.stop();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(r1.pid), false, "Daemon must exit cleanly on graceful stop");
    assert.equal(fs.existsSync(rtPath), false, "runtime.json must be removed on /api/shutdown exit");
  } finally {
    await client1.stop().catch(() => {});
    sb.cleanup();
  }
});

test("10. MM-04 Loopback Zero-Trust Origin, Fetch-Metadata & X-SFX-Token Baseline (PYF-12 / M-16)", async () => {
  const sb = createIsolatedSandbox("t10");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    const ready = await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    const baseUrl = `http://127.0.0.1:${ready.httpPort}`;
    const rt = readStageFxRuntime(sb.dataDir);
    assert.ok(rt?.token);

    // 10a. Cross-site Origin -> 403 Forbidden & ZERO ACAO header
    const evilGet = await fetch(`${baseUrl}/status`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(evilGet.status, 403);
    assert.equal(evilGet.headers.get("access-control-allow-origin"), null);
    assert.equal((await evilGet.json()).error, "forbidden_origin");

    const evilPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ skin: "arthropod", persist: false }),
    });
    assert.equal(evilPost.status, 403);
    assert.equal(evilPost.headers.get("access-control-allow-origin"), null);

    // 10b. Sec-Fetch-Site: cross-site -> 403 Forbidden
    const crossSite = await fetch(`${baseUrl}/status`, {
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).error, "forbidden_origin");

    // 10c. Loopback non-Origin request -> 200 OK & ZERO wildcard ACAO: *
    const plainRes = await fetch(`${baseUrl}/status`);
    assert.equal(plainRes.status, 200);
    assert.notEqual(plainRes.headers.get("access-control-allow-origin"), "*");
    assert.equal(plainRes.headers.get("access-control-allow-origin"), null);

    // 10d. Allowed loopback Origin echoes exact origin (never *)
    const okOrigin = `http://127.0.0.1:${ready.httpPort}`;
    const localCors = await fetch(`${baseUrl}/status`, { headers: { Origin: okOrigin } });
    assert.equal(localCors.status, 200);
    assert.equal(localCors.headers.get("access-control-allow-origin"), okOrigin);

    // 10e. Browser Origin on mutating POST requires valid X-SFX-Token (401 without or wrong, 200 with valid!)
    const noTokPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { Origin: okOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ skin: "arthropod", persist: false }),
    });
    assert.equal(noTokPost.status, 401);

    const badTokPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { Origin: okOrigin, "X-SFX-Token": "0".repeat(64), "Content-Type": "application/json" },
      body: JSON.stringify({ skin: "arthropod", persist: false }),
    });
    assert.equal(badTokPost.status, 401);

    const goodTokPost = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: { Origin: okOrigin, "X-SFX-Token": rt.token, "Content-Type": "application/json" },
      body: JSON.stringify({ skin: "arthropod", variant: "limbo", persist: false }),
    });
    assert.equal(goodTokPost.status, 200);
    const goodBody = await goodTokPost.json();
    assert.equal(goodBody.ok, true);
    assert.equal(goodBody.skin, "arthropod");

    // 10f. /settings HTML auto-injects X-SFX-Token for same-origin UI
    const settingsHtml = await fetch(`${baseUrl}/settings`).then((r) => r.text());
    assert.ok(settingsHtml.includes("X-SFX-Token"), "/settings HTML must auto-inject X-SFX-Token fetch wrapper");
    assert.ok(settingsHtml.includes(rt.token), "/settings HTML must embed live session token");
  } finally {
    await client.stop();
    sb.cleanup();
  }
});

test("11. MM-02 SIGKILL Cursor Recovery Sentinel (cursor-dirty.flag), /api/restore-cursor & hooks.rs Zero-Keylog Verification (PYF-18 / M-09)", async () => {
  // 11a. Static verification of hooks.rs zero-keylog redline
  const hooksRs = fs.readFileSync(path.join(REPO_ROOT, "native-host", "src", "hooks.rs"), "utf8");
  const codeOnly = hooksRs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(
    /\bToUnicode\b|\bToAscii\b|\bGetKeyboardState\b|\bMapVirtualKey\b|\bvkCode\b|\bscanCode\b/i.test(codeOnly),
    false,
    "hooks.rs must contain ZERO keylog APIs",
  );
  assert.ok(hooksRs.includes("KeyPulse {\n        injected: bool,\n    }") || hooksRs.includes("KeyPulse"), "hooks.rs must emit anonymous KeyPulse only");

  // 11b. Simulate SIGKILL crash leaving cursor-dirty.flag on disk -> daemon self-heals on startup!
  const sb = createIsolatedSandbox("t11");
  const sentinelPath = path.join(sb.dataDir, "cursor-dirty.flag");
  fs.writeFileSync(sentinelPath, "pid=999999\n", "utf8");
  assert.equal(fs.existsSync(sentinelPath), true);

  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    const ready = await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    assert.equal(ready.event, "ready");

    // Sentinel MUST be cleared automatically on startup after SPI_SETCURSORS recovery!
    assert.equal(fs.existsSync(sentinelPath), false, "cursor-dirty.flag must be cleared on startup self-heal");
    const st = await client.send("status");
    assert.equal(st.recoveredDirtyCursor, true, "Status must report recoveredDirtyCursor=true after SIGKILL sentinel recovery");
    assert.equal(st.osCursorSuppressed, false);

    // Explicit /api/restore-cursor works cleanly
    const rc = await client.send("restore_cursor");
    assert.equal(rc.ok, true);
    assert.equal(rc.restored, true);
    assert.equal(rc.osCursorSuppressed, false);
  } finally {
    await client.stop();
    sb.cleanup();
  }
});

test("12. MM-03 Sidecar Token Forwarding, POST Query Preservation (PYF-13), Dynamic /api/asset (WR-05) & Opt-In autoLaunchDaemon (PYF-11 / M-24)", async () => {
  const sb = createIsolatedSandbox("t12");
  const expectedDaemonToken = "a".repeat(64);
  fs.writeFileSync(
    path.join(sb.dataDir, "runtime.json"),
    JSON.stringify({ pid: process.pid, port: 19520, token: expectedDaemonToken, startedAt: Date.now() }),
    "utf8",
  );

  const receivedRequests = [];
  const mockUpstream = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let bodyStr = "";
    req.on("data", (c) => { bodyStr += c; });
    req.on("end", () => {
      const parsed = bodyStr ? JSON.parse(bodyStr) : {};
      receivedRequests.push({
        method: req.method,
        pathname: reqUrl.pathname,
        search: reqUrl.search,
        query: Object.fromEntries(reqUrl.searchParams.entries()),
        tokenHeader: req.headers["x-sfx-token"] || "",
        body: parsed,
      });
      const payload = JSON.stringify({
        ok: true,
        pathname: reqUrl.pathname,
        query: Object.fromEntries(reqUrl.searchParams.entries()),
        tokenMatched: req.headers["x-sfx-token"] === expectedDaemonToken,
        body: parsed,
      });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => mockUpstream.listen(0, "127.0.0.1", r));
  const mockPort = mockUpstream.address().port;

  const sidecarDir = path.join(REPO_ROOT, "sidecars", "canvas");
  const sidecarMainPath = path.join(sidecarDir, "main.mjs");
  const nodeModulesPath = path.join(os.homedir(), ".gemini", "antigravity", "lib", "node_modules");
  const sidecarPort = await allocateFreePort();
  const sidecarToken = "sidecar-tok-t12";
  const sidecarBase = `http://127.0.0.1:${sidecarPort}`;
  let stdoutBuf = "";
  let stderrBuf = "";

  const child = spawn(process.execPath, [sidecarMainPath], {
    cwd: sidecarDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      ...sb.env,
      NODE_PATH: nodeModulesPath,
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1",
      ANTIGRAVITY_CSRF_TOKEN: "test",
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(sidecarPort),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: sidecarToken,
      STAGE_FX_URL: `http://127.0.0.1:${mockPort}`,
      STAGE_FX_DISABLE_AUTOLAUNCH: "1",
    },
  });

  const dynAssetRel = `_smoke_dyn_${process.pid}_${Date.now()}.json`;
  const dynAssetAbs = path.join(REPO_ROOT, "assets", dynAssetRel);

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Sidecar t12 timeout: ${stdoutBuf} ${stderrBuf}`)), 5000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (c) => {
        stdoutBuf += c;
        if (stdoutBuf.includes("[stage-fx-sidecar] ready")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (c) => { stderrBuf += c; });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Sidecar t12 exited early (${code}): ${stderrBuf}`));
      });
    });

    // 12a. POST query string preservation (PYF-13) + X-SFX-Token forwarding from runtime.json
    const postRes = await fetch(`${sidecarBase}/api/config?source=sidecar&dry=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sidecar-Token": sidecarToken },
      body: JSON.stringify({ skin: "arthropod", variant: "limbo", persist: false }),
    });
    assert.equal(postRes.status, 200);
    const postJson = await postRes.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.tokenMatched, true, "Sidecar must forward X-SFX-Token read dynamically from runtime.json");
    assert.equal(postJson.query.source, "sidecar", "POST query param 'source' must be preserved!");
    assert.equal(postJson.query.dry, "1", "POST query param 'dry' must be preserved!");
    assert.equal(postJson.body.skin, "arthropod");

    // 12b. Dynamic /api/asset serves newly created files without restarting sidecar (WR-05) & blocks traversal
    fs.writeFileSync(dynAssetAbs, JSON.stringify({ dynamic: true, ok: 42 }), "utf8");
    const dynRes = await fetch(`${sidecarBase}/api/asset?path=${encodeURIComponent(`assets/${dynAssetRel}`)}`);
    assert.equal(dynRes.status, 200);
    const dynJson = await dynRes.json();
    assert.equal(dynJson.dynamic, true);
    assert.equal(dynJson.ok, 42);

    const trav1 = await fetch(`${sidecarBase}/api/asset?path=${encodeURIComponent("../specs/wire-contract.json")}`);
    assert.equal(trav1.status, 403, "Path traversal ../ must be blocked with 403");
    const trav2 = await fetch(`${sidecarBase}/api/asset?path=${encodeURIComponent("assets/../../plugin.json")}`);
    assert.equal(trav2.status, 403, "Nested path traversal must be blocked with 403");

    // 12c. Opt-in /api/sidecar-prefs defaults to autoLaunchDaemon=false and persists atomically
    const prefs0 = await fetch(`${sidecarBase}/api/sidecar-prefs`).then((r) => r.json());
    assert.equal(prefs0.ok, true);
    assert.equal(prefs0.prefs.autoLaunchDaemon, false, "autoLaunchDaemon must default to false (negative liberty)");

    const prefs1Res = await fetch(`${sidecarBase}/api/sidecar-prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sidecar-Token": sidecarToken },
      body: JSON.stringify({ autoLaunchDaemon: true }),
    });
    assert.equal(prefs1Res.status, 200);
    const prefs1 = await prefs1Res.json();
    assert.equal(prefs1.prefs.autoLaunchDaemon, true);

    const prefsFile = path.join(sb.dataDir, "sidecar-prefs.json");
    assert.equal(fs.existsSync(prefsFile), true, "sidecar-prefs.json must be persisted atomically");
    const prefsBuf = fs.readFileSync(prefsFile);
    assert.equal(prefsBuf[0] === 0xef && prefsBuf[1] === 0xbb && prefsBuf[2] === 0xbf, false, "sidecar-prefs.json must be UTF-8 no BOM");
    assert.equal(JSON.parse(prefsBuf.toString("utf8")).autoLaunchDaemon, true);

    const prefs2 = await fetch(`${sidecarBase}/api/sidecar-prefs`).then((r) => r.json());
    assert.equal(prefs2.prefs.autoLaunchDaemon, true);

    // 12d. Sidecar HTML includes autoLaunchDaemon toggle UI
    const html = await fetch(`${sidecarBase}/`).then((r) => r.text());
    assert.ok(html.includes("stagefx-autolaunch-toggle"), "Sidecar UI must expose autoLaunchDaemon toggle");
    assert.ok(html.includes("/api/sidecar-prefs"), "Sidecar UI must wire /api/sidecar-prefs");
  } finally {
    try { fs.unlinkSync(dynAssetAbs); } catch {}
    if (child.exitCode === null && !child.killed) {
      child.kill();
      await new Promise((r) => {
        const t = setTimeout(r, 2000);
        child.once("exit", () => { clearTimeout(t); r(); });
      });
    }
    await new Promise((r) => mockUpstream.close(() => r()));
    sb.cleanup();
  }
});

function rawHttpRequest({ port, method = "GET", path: reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, buf, text, json });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test("13. V2-AUTH-01 LOOPBACK-AUTH v2 on Rust daemon & StageControlApi (Host, exact same-origin, no-Origin 401, A6 image validation)", async () => {
  const sb = createIsolatedSandbox("v2auth");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  const specs = loadSpecs();
  const fsm = new StageFxFsm(specs);
  const dryOverlay = new OverlayClient({ dryRun: true });
  const api = new StageControlApi({ fsm, overlay: dryOverlay });
  await api.start(0);

  const validPngPath = path.join(sb.dataDir, "valid_avatar.png");
  const evilSvgPath = path.join(sb.dataDir, "evil_xss.svg");
  fs.writeFileSync(validPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(evilSvgPath, "<svg onload=alert(1)></svg>", "utf8");

  try {
    const ready = await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    const rt = readStageFxRuntime(sb.dataDir);
    assert.ok(rt?.token);

    for (const target of [
      { name: "rust-daemon", port: ready.httpPort, token: rt.token },
      { name: "control-api", port: api.port, token: api.token },
    ]) {
      // A1: Spoofed Host -> 403 bad_host
      const badHost = await rawHttpRequest({
        port: target.port,
        path: "/status",
        headers: { Host: `evil.attacker.com:${target.port}` },
      });
      assert.equal(badHost.status, 403, `${target.name}: spoofed Host must return 403`);
      assert.equal(badHost.json?.error, "bad_host", `${target.name}: spoofed Host error must be bad_host`);

      const wrongPortHost = await rawHttpRequest({
        port: target.port,
        path: "/status",
        headers: { Host: `127.0.0.1:${target.port === 19599 ? 19598 : 19599}` },
      });
      assert.equal(wrongPortHost.status, 403, `${target.name}: wrong-port Host must return 403`);
      assert.equal(wrongPortHost.json?.error, "bad_host");

      // A2: Cross-port loopback Origin -> 403 forbidden_origin + NO ACAO + NO token leak on GET /
      const crossPortHtml = await rawHttpRequest({
        port: target.port,
        path: "/",
        headers: { Host: `127.0.0.1:${target.port}`, Origin: "http://localhost:3000" },
      });
      assert.equal(crossPortHtml.status, 403, `${target.name}: cross-port loopback Origin must return 403`);
      assert.equal(crossPortHtml.headers["access-control-allow-origin"], undefined);
      assert.equal(crossPortHtml.text.includes(target.token), false, `${target.name}: cross-port must NOT leak token`);

      // A3: Origin-less POST /api/config without token -> 401 unauthorized_token (no Origin-absent bypass!)
      const noOriginPost = await rawHttpRequest({
        port: target.port,
        method: "POST",
        path: "/api/config",
        headers: { Host: `127.0.0.1:${target.port}`, "Content-Type": "application/json" },
        body: JSON.stringify({ opacity: 0.5, persist: false }),
      });
      assert.equal(noOriginPost.status, 401, `${target.name}: Origin-less POST without token must return 401`);
      assert.equal(noOriginPost.json?.error, "unauthorized_token");

      // A3: Origin-less GET /api/config without token -> 401 unauthorized_token
      const noOriginGetCfg = await rawHttpRequest({
        port: target.port,
        method: "GET",
        path: "/api/config",
        headers: { Host: `127.0.0.1:${target.port}` },
      });
      assert.equal(noOriginGetCfg.status, 401, `${target.name}: GET /api/config without token must return 401`);

      // A3: Query ?token= MUST NOT work on POST
      const queryTokPost = await rawHttpRequest({
        port: target.port,
        method: "POST",
        path: `/api/config?token=${target.token}`,
        headers: { Host: `127.0.0.1:${target.port}`, "Content-Type": "application/json" },
        body: JSON.stringify({ opacity: 0.7, persist: false }),
      });
      assert.equal(queryTokPost.status, 401, `${target.name}: ?token= must be rejected on POST`);

      // A3: Valid X-SFX-Token -> 200 OK
      const okPost = await rawHttpRequest({
        port: target.port,
        method: "POST",
        path: "/api/config",
        headers: {
          Host: `127.0.0.1:${target.port}`,
          "Content-Type": "application/json",
          "X-SFX-Token": target.token,
        },
        body: JSON.stringify({ opacity: 0.85, persist: false }),
      });
      assert.equal(okPost.status, 200, `${target.name}: valid X-SFX-Token POST must return 200`);

      // A6: Reject UNC, extended \\?\, SVG; allow valid local .png and serve with ?token=
      for (const badPath of ["\\\\attacker\\share\\x.png", "\\\\?\\C:\\x.png", evilSvgPath]) {
        const rej = await rawHttpRequest({
          port: target.port,
          method: "POST",
          path: "/api/config",
          headers: {
            Host: `127.0.0.1:${target.port}`,
            "Content-Type": "application/json",
            "X-SFX-Token": target.token,
          },
          body: JSON.stringify({ customSpritePath: badPath, persist: false }),
        });
        assert.equal(rej.status, 400, `${target.name}: bad customSpritePath (${badPath}) must return 400`);
        assert.equal(rej.json?.error, "invalid_custom_image_path");
      }

      const goodImgSet = await rawHttpRequest({
        port: target.port,
        method: "POST",
        path: "/api/config",
        headers: {
          Host: `127.0.0.1:${target.port}`,
          "Content-Type": "application/json",
          "X-SFX-Token": target.token,
        },
        body: JSON.stringify({ customSpritePath: validPngPath, persist: false }),
      });
      assert.equal(goodImgSet.status, 200, `${target.name}: valid .png customSpritePath must succeed`);

      const imgNoTok = await rawHttpRequest({
        port: target.port,
        method: "GET",
        path: "/api/custom-sprite",
        headers: { Host: `127.0.0.1:${target.port}` },
      });
      assert.equal(imgNoTok.status, 401, `${target.name}: GET /api/custom-sprite without token must return 401`);

      const imgWithQueryTok = await rawHttpRequest({
        port: target.port,
        method: "GET",
        path: `/api/custom-sprite?token=${target.token}`,
        headers: { Host: `127.0.0.1:${target.port}` },
      });
      assert.equal(imgWithQueryTok.status, 200, `${target.name}: GET /api/custom-sprite?token= must return 200`);
      assert.equal(imgWithQueryTok.headers["content-type"], "image/png");

      // HTML page has Cache-Control: no-store
      const htmlRes = await rawHttpRequest({
        port: target.port,
        path: "/settings",
        headers: { Host: `127.0.0.1:${target.port}` },
      });
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers["cache-control"], "no-store");
    }
  } finally {
    await api.close();
    await client.stop();
    sb.cleanup();
  }
});

test("14. V2-DPI-01 Per-Monitor V2 Manifest + Physical Virtual Screen Geometry (no DPI double-division)", async () => {
  const exePath = path.join(REPO_ROOT, "bin", "stage-fx-overlay.exe");
  const exeBytes = fs.readFileSync(exePath);
  assert.equal(
    exeBytes.toString("latin1").includes("PerMonitorV2"),
    true,
    "bin/stage-fx-overlay.exe MUST embed a PerMonitorV2 Windows XML application manifest",
  );

  const sb = createIsolatedSandbox("v2dpi");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    const st = await client.send("status");
    assert.equal(typeof st.screen.x, "number");
    assert.equal(typeof st.screen.y, "number");
    assert.ok(st.screen.width >= 800 && st.screen.height >= 600);
    assert.equal(
      st.screen.logicalWidth,
      Math.round(st.screen.width / st.screen.dpiScale),
      `logicalWidth must equal round(width/dpiScale), got ${JSON.stringify(st.screen)}`,
    );
    // On HiDPI (>100%) screens, physical width MUST exceed logical width (fixes F-01 1440->720 double division!)
    if (st.screen.dpiScale >= 1.5) {
      assert.ok(
        st.screen.width >= Math.round(1280 * st.screen.dpiScale),
        `At dpiScale=${st.screen.dpiScale}, physical screen.width (${st.screen.width}) must be true physical pixels, not DPI-unaware virtualized size!`,
      );
      assert.ok(
        st.screen.logicalWidth >= 1000,
        `At dpiScale=${st.screen.dpiScale}, logicalWidth (${st.screen.logicalWidth}) must NOT be double-divided!`,
      );
    }
  } finally {
    await client.stop();
    sb.cleanup();
  }
});

test("15. V2-GUARDIAN-01 Self-contained Out-of-Process Cursor Guardian restores OS cursors on parent SIGKILL", async () => {
  const sb = createIsolatedSandbox("v2guard");
  const sentinelPath = path.join(sb.dataDir, "cursor-dirty.flag");
  const exePath = path.join(REPO_ROOT, "bin", "stage-fx-overlay.exe");

  // Spawn dummy parent process to simulate live stage-fx-overlay parent
  const dummyParent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  let guardian = null;

  try {
    assert.ok(dummyParent.pid > 0);
    fs.writeFileSync(sentinelPath, `pid=${dummyParent.pid}\n`, "utf8");
    assert.equal(fs.existsSync(sentinelPath), true);

    guardian = spawn(
      exePath,
      ["--cursor-guardian", "--parent-pid", String(dummyParent.pid), "--sentinel", sentinelPath],
      { cwd: REPO_ROOT, stdio: "ignore", windowsHide: true },
    );

    // While parent is alive, guardian MUST keep waiting and NOT delete sentinel prematurely
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(guardian.exitCode, null, "Cursor guardian must remain alive while parent PID is alive");
    assert.equal(fs.existsSync(sentinelPath), true, "Sentinel must remain while parent is alive");

    // SIGKILL the parent -> guardian MUST detect exit, invoke SPI_SETCURSORS, clear sentinel & exit 0
    const guardianExit = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Cursor guardian did not exit within 3s after parent SIGKILL")), 3000);
      guardian.once("exit", (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });

    dummyParent.kill("SIGKILL");
    const code = await guardianExit;
    assert.equal(code, 0, "Cursor guardian must exit cleanly with code 0");
    assert.equal(fs.existsSync(sentinelPath), false, "Cursor guardian MUST clear cursor-dirty.flag after SPI_SETCURSORS recovery");
  } finally {
    try { if (dummyParent.exitCode === null) dummyParent.kill("SIGKILL"); } catch {}
    try { if (guardian && guardian.exitCode === null) guardian.kill("SIGKILL"); } catch {}
    sb.cleanup();
  }
});

test("16. V2-CONFIG-01 CONFIG-PATCH v2 (MCP incremental set_config + yield fields + B4 releaseLease no-zombie + A4 401 retry & runtime.json discovery)", async () => {
  // 16a. StageFxFsm supports yieldMode/yieldQuietWaitMs/yieldMaxRetries
  const specs = loadSpecs();
  const fsm = new StageFxFsm(specs);
  assert.equal(fsm.config.yieldMode, "island_retry");
  assert.equal(fsm.config.yieldQuietWaitMs, 3500);
  assert.equal(fsm.config.yieldMaxRetries, 3);
  const yRes = fsm.setConfig({ yieldMode: "immediate_cancel", yieldQuietWaitMs: 1200, yieldMaxRetries: 2 });
  assert.equal(yRes.config.yieldMode, "immediate_cancel");
  assert.equal(yRes.config.yieldQuietWaitMs, 1200);
  assert.equal(yRes.config.yieldMaxRetries, 2);
  assert.throws(() => fsm.setConfig({ yieldMode: "bogus_mode" }));

  // 16b. MCP set_config forwards ONLY incremental patch + explicit persist (never full cached config!)
  const sbMcp = createIsolatedSandbox("v2mcp");
  const receivedConfigPosts = [];
  const mockToken = "b".repeat(64);
  const mockServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let bodyStr = "";
    req.on("data", (c) => { bodyStr += c; });
    req.on("end", () => {
      const parsed = bodyStr ? JSON.parse(bodyStr) : {};
      if (req.method === "GET" && (reqUrl.pathname === "/healthz" || reqUrl.pathname === "/status")) {
        const out = JSON.stringify({
          ok: true,
          pid: process.pid,
          httpPort: mockServer.address().port,
          skin: "arthropod",
          variant: "centipede",
          watchMode: "injected_only",
        });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
        return res.end(out);
      }
      if (req.method === "POST" && reqUrl.pathname === "/api/config") {
        if (req.headers["x-sfx-token"] !== mockToken) {
          const out = JSON.stringify({ ok: false, error: "unauthorized_token" });
          res.writeHead(401, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
          return res.end(out);
        }
        receivedConfigPosts.push(parsed);
        const out = JSON.stringify({ ok: true, config: { skin: "arthropod", variant: "centipede", ...parsed } });
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(out) });
        return res.end(out);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  const mockPort = mockServer.address().port;
  fs.writeFileSync(
    path.join(sbMcp.dataDir, "runtime.json"),
    JSON.stringify({ pid: process.pid, port: mockPort, token: mockToken, startedAt: Date.now() }),
    "utf8",
  );

  const serverPath = path.join(REPO_ROOT, "server", "mcp-server.mjs");
  const mcpChild = spawn(process.execPath, [serverPath], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...sbMcp.env },
  });
  const rl = readline.createInterface({ input: mcpChild.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 4000);
      pending.set(id, (msg) => { clearTimeout(t); resolve(msg); });
      mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    await rpc(1, "initialize", {});
    // Single-field set_config: MUST send ONLY { opacity: 0.77, persist: true } (NO skin/watchMode overwrite!)
    const r1 = await rpc(2, "tools/call", {
      name: "stage_fx",
      arguments: { action: "set_config", opacity: 0.77 },
    });
    const b1 = JSON.parse(r1.result.content[0].text);
    assert.equal(b1.ok, true);
    assert.equal(receivedConfigPosts.length, 1);
    assert.deepEqual(receivedConfigPosts[0], { opacity: 0.77, persist: true });

    // Explicit persist: false + yield fields
    const r2 = await rpc(3, "tools/call", {
      name: "stage_fx",
      arguments: { action: "set_config", yieldMode: "immediate_cancel", yieldQuietWaitMs: 1500, persist: false },
    });
    const b2 = JSON.parse(r2.result.content[0].text);
    assert.equal(b2.ok, true);
    assert.equal(receivedConfigPosts.length, 2);
    assert.deepEqual(receivedConfigPosts[1], {
      yieldMode: "immediate_cancel",
      yieldQuietWaitMs: 1500,
      persist: false,
    });
  } finally {
    mcpChild.stdin.end();
    await new Promise((r) => mcpChild.once("exit", r));
    await new Promise((r) => mockServer.close(() => r()));
    sbMcp.cleanup();
  }

  // 16c. Live Rust daemon B4: releaseLease deletes overlay and immediately returns (ignoring extra fields, NO zombie lease)
  const sbLive = createIsolatedSandbox("v2b4");
  const livePort = await allocateFreePort();
  const liveClient = new OverlayClient({ dryRun: false, port: livePort, dataDir: sbLive.dataDir, env: sbLive.env });
  try {
    await liveClient.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    await liveClient.send("config", {
      leaseId: "dir-lease-b4",
      leaseOwner: "director",
      skin: "arthropod",
      opacity: 0.45,
      persist: false,
      leaseTtlMs: 15000,
    });
    const stMid = await liveClient.send("status");
    assert.equal(stMid.skin, "arthropod");
    assert.equal(stMid.activeVolatileLeases.length, 1);

    // Send releaseLease WITH extra fields (old preLeaseState pattern) -> MUST ignore extra fields & leave 0 leases
    await liveClient.send("config", {
      leaseId: "dir-lease-b4",
      releaseLease: true,
      persist: false,
      skin: "stylized-craft",
      opacity: 0.35,
    });
    const stAfter = await liveClient.send("status");
    assert.equal(stAfter.activeVolatileLeases.length, 0, "releaseLease MUST NOT create a zombie lease");
    assert.equal(stAfter.skin, "sprite-hero", "Effective skin must revert immediately to durable");
    assert.equal(stAfter.durableConfig.skin, "sprite-hero");
  } finally {
    await liveClient.stop();
    sbLive.cleanup();
  }

  // 16d. OverlayClient A4: 401 triggers single runtime.json re-read & retry with refreshed token
  const sbRetry = createIsolatedSandbox("v2a4");
  const staleTok = "1".repeat(64);
  const freshTok = "2".repeat(64);
  let seenTokens = [];
  const retrySrv = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, pid: process.pid }));
    }
    const tok = req.headers["x-sfx-token"] || "";
    seenTokens.push(tok);
    if (tok !== freshTok) {
      // Simulate daemon rotated runtime.json with freshTok before our retry reads it
      fs.writeFileSync(
        path.join(sbRetry.dataDir, "runtime.json"),
        JSON.stringify({ pid: process.pid, port: retrySrv.address().port, token: freshTok, startedAt: Date.now() }),
        "utf8",
      );
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "unauthorized_token" }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, retried: true }));
  });
  await new Promise((r) => retrySrv.listen(0, "127.0.0.1", r));
  try {
    fs.writeFileSync(
      path.join(sbRetry.dataDir, "runtime.json"),
      JSON.stringify({ pid: process.pid, port: retrySrv.address().port, token: staleTok, startedAt: Date.now() }),
      "utf8",
    );
    const cli = new OverlayClient({ dryRun: false, dataDir: sbRetry.dataDir });
    const conn = await cli.tryConnectExisting(1000);
    assert.ok(conn, "OverlayClient must discover non-default port from runtime.json");
    assert.equal(conn.httpPort, retrySrv.address().port);
    const res = await cli.send("config", { opacity: 0.9, persist: false });
    assert.equal(res.ok, true);
    assert.equal(res.retried, true);
    assert.deepEqual(seenTokens, [staleTok, freshTok], "OverlayClient must re-read runtime.json once on 401 and retry");
  } finally {
    await new Promise((r) => retrySrv.close(() => r()));
    sbRetry.cleanup();
  }
});

test("17. V2-BUILDID-01 BUILD-ID exposed on Rust /status & /health + MCP status/probe stale detection", async () => {
  // 17a. Live Rust daemon exposes buildId & startedAt on /status and /health
  const sb = createIsolatedSandbox("v2build");
  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env: sb.env });
  try {
    await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    const [st, hl] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/status`).then((r) => r.json()),
      fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json()),
    ]);
    for (const p of [st, hl]) {
      assert.equal(p.ok, true);
      assert.equal(p.service, "stage-fx");
      assert.equal(typeof p.buildId, "string");
      assert.ok(p.buildId.length > 0);
      assert.equal(typeof p.startedAt, "number");
      assert.ok(p.startedAt > 1_700_000_000_000);
    }
  } finally {
    await client.stop();
    sb.cleanup();
  }

  // 17b. MCP server detects build-info.json changes on disk -> stale: true (without self-killing)
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "sfx-buildinfo-"));
  const infoFile = path.join(buildDir, "build-info.json");
  fs.writeFileSync(
    infoFile,
    JSON.stringify({ plugin: "stage-fx", version: "3.2.0", buildId: "build-v1-aaa", builtAt: new Date().toISOString() }),
    "utf8",
  );
  const serverPath = path.join(REPO_ROOT, "server", "mcp-server.mjs");
  const mcpChild = spawn(process.execPath, [serverPath, "--dry-run"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, STAGE_FX_BUILD_INFO_DIR: buildDir },
  });
  const rl = readline.createInterface({ input: mcpChild.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 4000);
      pending.set(id, (msg) => { clearTimeout(t); resolve(msg); });
      mcpChild.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    await rpc(1, "initialize", {});
    const s1 = JSON.parse((await rpc(2, "tools/call", { name: "stage_fx", arguments: { action: "status" } })).result.content[0].text);
    assert.equal(s1.buildId, "build-v1-aaa");
    assert.equal(s1.stale, false);
    assert.ok(s1.startedAt > 1_700_000_000_000);

    // Simulate upgrade writing a new build-info.json on disk with newer mtime
    await new Promise((r) => setTimeout(r, 40));
    fs.writeFileSync(
      infoFile,
      JSON.stringify({ plugin: "stage-fx", version: "3.2.1", buildId: "build-v2-bbb", builtAt: new Date().toISOString() }),
      "utf8",
    );
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(infoFile, futureTime, futureTime);

    const p2 = JSON.parse((await rpc(3, "tools/call", { name: "stage_fx", arguments: { action: "probe" } })).result.content[0].text);
    assert.equal(p2.buildId, "build-v1-aaa", "Running buildId remains initial startup buildId");
    assert.equal(p2.diskBuildId, "build-v2-bbb");
    assert.equal(p2.stale, true, "MCP probe MUST report stale:true when disk buildId changes");
    assert.equal(mcpChild.exitCode, null, "MCP stdio server must NOT self-kill when stale");
  } finally {
    mcpChild.stdin.end();
    await new Promise((r) => mcpChild.once("exit", r));
    try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch {}
  }
});

test("18. Phase 5: SSE /api/events, 2PC /api/handoff/prepare, Fencing Token 409, %LOCALAPPDATA% UDF + orphan sweep, corrupt settings backup, & live CUA Telemetry SSE HUD", async () => {
  const sb = createIsolatedSandbox("p5");
  const sbBase = path.dirname(sb.dataDir);
  const localAppData = path.join(sbBase, "localappdata");
  const localStageDir = path.join(localAppData, "antigravity-stage-fx");
  fs.mkdirSync(localStageDir, { recursive: true });
  const env = { ...sb.env, LOCALAPPDATA: localAppData };

  // Pre-seed corrupt settings.json (must be backed up to settings.corrupt-*.json, not silently discarded)
  fs.writeFileSync(path.join(sb.dataDir, "settings.json"), "{broken json!!!", "utf8");

  // Pre-seed dead orphan ephemeral WebView2 profile dirs in BOTH %LOCALAPPDATA% and legacy %APPDATA%
  const deadLocalOrphan = path.join(localStageDir, "webview2-profile-ephemeral-999998");
  const deadRoamingOrphan = path.join(sb.dataDir, "webview2-profile-ephemeral-999997");
  fs.mkdirSync(deadLocalOrphan, { recursive: true });
  fs.writeFileSync(path.join(deadLocalOrphan, "lock.tmp"), "dead", "utf8");
  fs.mkdirSync(deadRoamingOrphan, { recursive: true });
  fs.writeFileSync(path.join(deadRoamingOrphan, "lock.tmp"), "dead", "utf8");

  // Spin up an isolated mock CUA telemetry SSE producer (zero coupling, discovered via STAGE_FX_TELEMETRY_RUNTIME_FILE)
  const cuaToken = "c".repeat(64);
  const cuaSessionTag = 0x51a2b3c4;
  let cuaStreamRes = null;
  let cuaSeenToken = "";
  const cuaServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && (reqUrl.pathname === "/events" || reqUrl.pathname === "/api/events")) {
      cuaSeenToken = String(req.headers["x-cua-token"] || "");
      if (cuaSeenToken !== cuaToken) {
        res.writeHead(401, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ ok: false, error: "unauthorized_token" }));
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      cuaStreamRes = res;
      res.write(
        `event: cua.session\ndata: ${JSON.stringify({ sessionTag32: cuaSessionTag, active: true })}\n\n`,
      );
      res.write(
        `event: cua.uia_focus_lock\ndata: ${JSON.stringify({
          rect: { x: 240, y: 180, w: 120, h: 36 },
          controlType: "Button",
          verbLabel: "确认提交",
          tier: "tier0_uia",
        })}\n\n`,
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => cuaServer.listen(0, "127.0.0.1", r));
  const cuaPort = cuaServer.address().port;
  const cuaRuntimePath = path.join(sbBase, "mock-cua-runtime.json");
  fs.writeFileSync(
    cuaRuntimePath,
    JSON.stringify({
      service: "computer-control",
      protocol: "agy-cua-sse/1",
      pid: process.pid,
      port: cuaPort,
      token: cuaToken,
      sessionTag32: cuaSessionTag,
    }),
    "utf8",
  );
  env.STAGE_FX_TELEMETRY_RUNTIME_FILE = cuaRuntimePath;

  const port = await allocateFreePort();
  const client = new OverlayClient({ dryRun: false, port, dataDir: sb.dataDir, env });
  try {
    const ready = await client.ensureStarted({ skin: "sprite-hero", watchMode: "injected_only" });
    assert.equal(ready.event, "ready");
    const rt = readStageFxRuntime(sb.dataDir);
    assert.ok(rt?.token, "runtime.json token must exist");

    // 18a. Corrupt settings.json was backed up to settings.corrupt-*.json
    const corruptBackups = fs
      .readdirSync(sb.dataDir)
      .filter((f) => f.startsWith("settings.corrupt-") && f.endsWith(".json"));
    assert.ok(corruptBackups.length >= 1, `Expected corrupt settings backup in ${sb.dataDir}`);

    // 18b. Dead orphan ephemeral WebView2 profiles swept from BOTH %LOCALAPPDATA% & %APPDATA%
    assert.equal(fs.existsSync(deadLocalOrphan), false, "Dead orphan profile in LOCALAPPDATA must be cleaned");
    assert.equal(fs.existsSync(deadRoamingOrphan), false, "Dead orphan profile in legacy APPDATA must be cleaned");

    // 18c. GET /api/events enforces LOOPBACK-AUTH v2 (403 bad_host, 401 no token, 200 with ?token= + state_snapshot)
    const evBadHost = await rawHttpRequest({
      port,
      method: "GET",
      path: `/api/events?token=${rt.token}`,
      headers: { Host: `evil.example:${port}` },
    });
    assert.equal(evBadHost.status, 403);
    assert.equal(evBadHost.json?.error, "bad_host");

    const evNoTok = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/events",
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(evNoTok.status, 401);
    assert.equal(evNoTok.json?.error, "unauthorized_token");

    const sseFirstChunk = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          method: "GET",
          path: `/api/events?token=${rt.token}`,
          headers: { Host: `127.0.0.1:${port}`, Accept: "text/event-stream" },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          assert.ok(String(res.headers["content-type"] || "").includes("text/event-stream"));
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            buf += c;
            if (buf.includes("\n\n")) {
              req.destroy();
              resolve(buf);
            }
          });
        },
      );
      req.on("error", (err) => {
        if (err.code !== "ECONNRESET") reject(err);
      });
      req.setTimeout(3000, () => {
        req.destroy();
        reject(new Error("SSE /api/events timeout"));
      });
      req.end();
    });
    assert.ok(sseFirstChunk.includes("event: state_snapshot"), "GET /api/events must emit initial state_snapshot");
    assert.ok(sseFirstChunk.includes("id: "), "GET /api/events snapshot must include bootId:seq id");

    // 18d. 2PC POST /api/handoff/prepare + Fencing Token 409 stale_fence_token + wake-latency probe
    const tWake0 = Date.now();
    const prepOk = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/handoff/prepare",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
        "X-SFX-Token": rt.token,
      },
      body: JSON.stringify({
        handoffId: "ho-smoke-1",
        leaseOwner: "director-smoke",
        fence: { bootId: "boot-smoke", seq: 5 },
        fromAnchor: { x: 420, y: 310 },
        returnAnchor: { x: 180, y: 200 },
        durationMs: 2400,
      }),
    });
    const wakeLatencyMs = Date.now() - tWake0;
    assert.equal(prepOk.status, 200);
    assert.equal(prepOk.json?.ok, true);
    assert.equal(prepOk.json?.ready, true);
    assert.equal(prepOk.json?.handoffId, "ho-smoke-1");
    assert.ok(wakeLatencyMs < 1500, `Expected handoff prepare latency < 1500ms, got ${wakeLatencyMs}ms`);
    console.log(`[phase5-probe] WebView2 set_visible(false)->handoff/prepare wake latency: ${wakeLatencyMs}ms`);

    // Older fence seq (4 < 5) on same bootId MUST return 409 Conflict stale_fence_token!
    const staleCfg = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/config",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
        "X-SFX-Token": rt.token,
      },
      body: JSON.stringify({
        leaseOwner: "director-smoke",
        fence: { bootId: "boot-smoke", seq: 4 },
        skin: "arthropod",
        persist: false,
      }),
    });
    assert.equal(staleCfg.status, 409, "Stale fence token must return HTTP 409 Conflict");
    assert.equal(staleCfg.json?.ok, false);
    assert.equal(staleCfg.json?.error, "stale_fence_token");

    // Newer fence seq (6 > 5) on /api/lease/release succeeds (200)
    const freshRel = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/lease/release",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Content-Type": "application/json",
        "X-SFX-Token": rt.token,
      },
      body: JSON.stringify({
        leaseOwner: "director-smoke",
        fence: { bootId: "boot-smoke", seq: 6 },
      }),
    });
    assert.equal(freshRel.status, 200);
    assert.equal(freshRel.json?.ok, true);

    // 18e. Read-only CUA Telemetry SSE subscriber auto-connected, registered sessionTag32,
    // activated Tier 0 UIA HUD lock WITHOUT suppressing OS cursor, and zero UIA caret queries fired during idle!
    let cuaConnected = false;
    let lastStatus = null;
    for (let i = 0; i < 20; i++) {
      lastStatus = await fetch(`http://127.0.0.1:${port}/status`).then((r) => r.json());
      if (
        lastStatus?.telemetry?.sessionTagsCount >= 1 &&
        lastStatus?.telemetry?.eventsReceived >= 2
      ) {
        cuaConnected = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(cuaSeenToken, cuaToken, "Telemetry subscriber must authenticate with X-CUA-Token");
    assert.equal(cuaConnected, true, `Expected telemetry sessionTag32 registration, got ${JSON.stringify(lastStatus?.telemetry)}`);
    assert.equal(lastStatus.osCursorSuppressed, false, "Tier 0 UIA focus lock MUST NOT suppress OS cursor");
    assert.equal(lastStatus.metrics?.uiaCaretQueries, 0, "Zero UIA caret queries should fire when AI is not typing");
  } finally {
    if (cuaStreamRes) {
      try { cuaStreamRes.end(); } catch {}
    }
    await new Promise((r) => cuaServer.close(() => r()));
    await client.stop();
    sb.cleanup();
  }
});
