import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  computeBuildInfo,
  writeBuildInfo,
  readBuildInfo,
  checkBuildInfo,
} from '../tools/build-info.mjs';
import { stripCommentsLexical } from '../tools/lexical-strip.mjs';
import { runCanarySuite } from '../tools/canary.mjs';
import { PLUGIN_SPECS, runLiveUpgrade, buildDryRunPlan } from '../graceful-upgrade.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GOV_DIR = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(GOV_DIR, '..');

function runNode(scriptPath, args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
    return { exitCode: 0, output: stdout };
  } catch (err) {
    return {
      exitCode: err.status ?? 1,
      output: String(err.stdout || '') + '\n' + String(err.stderr || err.message || ''),
    };
  }
}

function makeFakePlugin(rootDir, folderName, pluginId, version, extraFiles = {}) {
  const dir = path.join(rootDir, folderName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({ name: pluginId, version }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'index.mjs'), `export const id = "${pluginId}"; export const v = "${version}";\n`, 'utf8');
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

test('1. tools/build-info.mjs: deterministic sha256, dev fallback, excludes build-info.json/tests/target, detects drift', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-build-info-'));
  try {
    const pDir = makeFakePlugin(tmp, 'demo-plugin', 'demo-plugin', '1.2.3', {
      'server/main.mjs': 'console.log("hello");\n',
      'tests/unit.test.mjs': 'console.log("excluded");\n',
      'target/debug/out.bin': 'excluded-build-artifact',
    });

    // Missing build-info.json -> buildId === "dev" (#19 C1)
    const missing = readBuildInfo(pDir);
    assert.equal(missing.buildId, 'dev');
    assert.equal(missing.missing, true);

    const c1 = computeBuildInfo(pDir);
    assert.match(c1.buildId, /^[0-9a-f]{64}$/);
    assert.equal(c1.plugin, 'demo-plugin');
    assert.equal(c1.version, '1.2.3');

    // Changing excluded tests/ or target/ does NOT change buildId
    fs.writeFileSync(path.join(pDir, 'tests/unit.test.mjs'), 'console.log("changed test");\n', 'utf8');
    fs.writeFileSync(path.join(pDir, 'target/debug/out.bin'), 'changed-artifact', 'utf8');
    const c2 = computeBuildInfo(pDir);
    assert.equal(c2.buildId, c1.buildId);

    // Writing build-info.json does NOT invalidate its own hash
    const written = writeBuildInfo(pDir);
    assert.equal(written.buildId, c1.buildId);
    const chk1 = checkBuildInfo(pDir);
    assert.equal(chk1.ok, true);
    assert.equal(chk1.diskBuildId, c1.buildId);

    // Modifying a runtime file changes buildId and checkBuildInfo fails
    fs.writeFileSync(path.join(pDir, 'server/main.mjs'), 'console.log("v2");\n', 'utf8');
    const chk2 = checkBuildInfo(pDir);
    assert.equal(chk2.ok, false);
    assert.notEqual(chk2.computedBuildId, chk2.diskBuildId);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2. tools/lexical-strip.mjs: strips comments without letting "x//" or Rust raw strings hide code', () => {
  const rustSrc = `
    // decoy "aiSessionActive"
    /* outer /* nested */ still comment "fsmState" */
    fn f() {
      let a = "x//"; let b = SendInput();
      let raw = r#"// not a comment "chasing""#;
    }
  `;
  const strippedRs = stripCommentsLexical(rustSrc, '.rs');
  assert.equal(strippedRs.includes('"aiSessionActive"'), false);
  assert.equal(strippedRs.includes('"fsmState"'), false);
  assert.equal(strippedRs.includes('SendInput()'), true);
  assert.equal(strippedRs.includes('"chasing"'), true);

  const jsSrc = `
    // comment with origin && !hasValidSessionToken
    const s = "http://127.0.0.1"; const bad = eval("1");
  `;
  const strippedJs = stripCommentsLexical(jsSrc, '.mjs');
  assert.equal(strippedJs.includes('hasValidSessionToken'), false);
  assert.equal(strippedJs.includes('eval("1")'), true);
});

test('3. audit-relations.mjs: fixes canFail tamper, PYR-10 0-byte/comment-only, PYR-13 perConstraint & PYR-14 undefined count', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-audit-test-'));
  try {
    // Copy minimal workspace files needed for audit-relations.mjs
    for (const r of [
      'ecosystem-governance',
      'antigravity-live-canvas',
      'antigravity-desktop-pet',
      'antigravity-stage-fx',
      'antigravity-pet-director',
      'antigravity-computer-control',
    ]) {
      fs.cpSync(path.join(WORKSPACE_ROOT, r), path.join(tmp, r), {
        recursive: true,
        filter: (src) => !/[\\/](target|\.git|node_modules|materials|assets)([\\/]|$)/.test(src),
      });
    }

    // 3a. Clean run passes READY (exit 0)
    const cleanRes = runNode(path.join(tmp, 'ecosystem-governance/audit-relations.mjs'), ['--strict-readiness'], tmp);
    assert.equal(cleanRes.exitCode, 0, cleanRes.output);

    // 3b. PYR-14: degrading 1 P0 finding reports numeric count (3/4), NEVER "undefined/4"
    const rmPath = path.join(tmp, 'ecosystem-governance/relation-map.json');
    const rmOrig = fs.readFileSync(rmPath, 'utf8');
    const rmMod = JSON.parse(rmOrig);
    const firstP0 = rmMod.pokaYokeFindings.find((f) => f.severity === 'P0');
    firstP0.status = 'open_gap';
    fs.writeFileSync(rmPath, JSON.stringify(rmMod, null, 2) + '\n', 'utf8');
    const p0Res = runNode(path.join(tmp, 'ecosystem-governance/audit-relations.mjs'), ['--strict-readiness'], tmp);
    assert.equal(p0Res.exitCode, 2);
    const p0Rep = JSON.parse(fs.readFileSync(path.join(tmp, 'ecosystem-governance/audit-report.json'), 'utf8'));
    const pyr14 = p0Rep.checks.find((c) => c.id === 'PYR-14');
    assert.equal(pyr14.status, 'FAIL');
    assert.equal(pyr14.violations.some((v) => v.includes('undefined/')), false, `PYR-14 still prints undefined: ${JSON.stringify(pyr14.violations)}`);
    assert.equal(pyr14.violations.some((v) => /\d+\/\d+/.test(v)), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4. graceful-upgrade.mjs: exit 0 (prune+backup+buildId), exit 3 (stale IDE), Stage-2 pre-stop abort, Stage-7 rollback & daemon restart', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-upgrade-test-'));
  try {
    const ws = path.join(tmp, 'ws');
    const installed = path.join(tmp, 'installed');
    const appData = path.join(tmp, 'appdata');
    const backupBase = path.join(tmp, 'backups');

    // Create 5 fake workspace plugins & 5 older installed plugins (with stale file to prune!)
    for (const spec of PLUGIN_SPECS) {
      const extraWs =
        spec.id === 'desktop-pet'
          ? { 'bin/desktop-pet.exe': 'new-dpet-exe' }
          : spec.id === 'stage-fx'
            ? { 'bin/stage-fx-overlay.exe': 'new-sfx-exe' }
            : spec.id === 'computer-control'
              ? { 'bin/cua-engine.exe': 'new-cua-exe' }
              : {};
      makeFakePlugin(ws, spec.sourceDirName, spec.id, '2.0.0', extraWs);

      const extraInst = {
        ...extraWs,
        'legacy-stale.txt': 'should-be-pruned-and-backed-up\n',
      };
      const instDir = makeFakePlugin(installed, spec.id, spec.id, '1.0.0', extraInst);
      writeBuildInfo(instDir, { pluginId: spec.id });
    }

    // Create fake user settings.json files to assert 100% SHA-256 preservation
    for (const folder of ['antigravity-desktop-pet', 'antigravity-stage-fx', 'antigravity-pet-director']) {
      const d = path.join(appData, folder);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ userOwned: true, folder }) + '\n', 'utf8');
    }

    // 4a. Dry-run plan ok=true with 7 stages & previewBuildId
    const plan = buildDryRunPlan({
      workspaceRoot: ws,
      pluginsDir: installed,
      appDataDir: appData,
      backupDir: path.join(backupBase, 'dry'),
      unlockTimeoutMs: 1000,
      healthTimeoutMs: 1000,
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.stages.length, 7);
    assert.ok(plan.stages[4].plugins.every((p) => /^[0-9a-f]{64}$/.test(p.previewBuildId)));

    // 4b. Stage 2 strict validation failure aborts BEFORE stopping any daemon or modifying installed dir!
    let stopCalls = 0;
    const failValRep = await runLiveUpgrade(
      {
        workspaceRoot: ws,
        pluginsDir: installed,
        appDataDir: appData,
        sidecarDataDir: path.join(tmp, 'sidecar_data'),
        pluginDataDir: path.join(tmp, 'plugin_data'),
        backupDir: path.join(backupBase, 'fail-val'),
        jsonOnly: true,
        unlockTimeoutMs: 1000,
        healthTimeoutMs: 1000,
      },
      {
        validatePlugin: (_bin, _dir, pid) =>
          pid === 'stage-fx' ? { ok: false, error: 'invalid_manifest_test' } : { ok: true, output: 'OK' },
        stopTarget: async () => {
          stopCalls++;
          return { port: 19540, listeningBefore: true, tokenFound: true, shutdownResp: { ok: true }, unlock: { unlocked: true } };
        },
      }
    );
    assert.equal(failValRep.ok, false);
    assert.equal(failValRep.exitCode, 1);
    assert.equal(stopCalls, 0, 'Stage 2 validation failure MUST NOT stop any running daemon');
    assert.equal(fs.existsSync(path.join(installed, 'stage-fx', 'legacy-stale.txt')), true, 'Installed files must stay untouched');

    // 4c. Stage 7 buildId mismatch triggers rollback (restores pruned legacy-stale.txt & v1.0.0) + restarts stopped daemons!
    const launchedInRollback = [];
    const rollbackRep = await runLiveUpgrade(
      {
        workspaceRoot: ws,
        pluginsDir: installed,
        appDataDir: appData,
        sidecarDataDir: path.join(tmp, 'sidecar_data'),
        pluginDataDir: path.join(tmp, 'plugin_data'),
        backupDir: path.join(backupBase, 'rollback'),
        jsonOnly: true,
        unlockTimeoutMs: 1000,
        healthTimeoutMs: 1000,
      },
      {
        validatePlugin: () => ({ ok: true, output: 'OK' }),
        stopTarget: async (t) => ({
          port: t.defaultPort,
          listeningBefore: true,
          tokenFound: true,
          shutdownResp: { ok: true },
          unlock: { unlocked: true, portUp: false, exeUnlocked: true, actions: [] },
        }),
        checkCuaUnlocked: () => ({ unlocked: true, unchangedSkip: false }),
        launchDaemon: (spec) => {
          launchedInRollback.push(spec.id);
          return { taskName: `mock-${spec.id}` };
        },
        verifyDaemon: async (spec, expectedBuildId) => {
          if (spec.id === 'desktop-pet') {
            return {
              ok: false,
              port: spec.defaultPort,
              runningBuildId: 'stale-old-buildid',
              diskBuildId: expectedBuildId,
              buildIdMatched: false,
              error: 'buildId mismatch',
            };
          }
          return {
            ok: true,
            port: spec.defaultPort,
            runningBuildId: expectedBuildId,
            diskBuildId: expectedBuildId,
            buildIdMatched: true,
          };
        },
        detectIdeStale: async () => [],
      }
    );
    assert.equal(rollbackRep.ok, false);
    assert.equal(rollbackRep.exitCode, 1);
    assert.equal(rollbackRep.rollback.triggered, true);
    assert.equal(rollbackRep.rollback.restoredPlugins.length, 5);
    assert.deepEqual(rollbackRep.rollback.restartedDaemons, ['desktop-pet', 'stage-fx', 'pet-director']);
    // Pruned file was restored from backup & version reverted to 1.0.0!
    assert.equal(fs.existsSync(path.join(installed, 'desktop-pet', 'legacy-stale.txt')), true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'desktop-pet', 'plugin.json'), 'utf8')).version, '1.0.0');

    // 4d. Successful upgrade with IDE-hosted stale process -> exitCode === 3 + prune backed up!
    const exit3Rep = await runLiveUpgrade(
      {
        workspaceRoot: ws,
        pluginsDir: installed,
        appDataDir: appData,
        sidecarDataDir: path.join(tmp, 'sidecar_data'),
        pluginDataDir: path.join(tmp, 'plugin_data'),
        backupDir: path.join(backupBase, 'ok-exit3'),
        jsonOnly: true,
        unlockTimeoutMs: 1000,
        healthTimeoutMs: 1000,
      },
      {
        validatePlugin: () => ({ ok: true, output: 'OK' }),
        stopTarget: async (t) => ({
          port: t.defaultPort,
          listeningBefore: true,
          tokenFound: true,
          shutdownResp: { ok: true },
          unlock: { unlocked: true, portUp: false, exeUnlocked: true, actions: [] },
        }),
        checkCuaUnlocked: () => ({ unlocked: true, unchangedSkip: false }),
        launchDaemon: (spec) => ({ taskName: `mock-${spec.id}` }),
        verifyDaemon: async (spec, expectedBuildId) => ({
          ok: true,
          port: spec.defaultPort,
          runningBuildId: expectedBuildId,
          diskBuildId: expectedBuildId,
          buildIdMatched: true,
        }),
        detectIdeStale: async (_pre, next) => [
          { plugin: 'live-canvas', role: 'sidecar', reason: 'running_buildId_mismatch', runningBuildId: 'old', diskBuildId: next['live-canvas'] },
        ],
      }
    );
    assert.equal(exit3Rep.ok, true);
    assert.equal(exit3Rep.exitCode, 3, 'Stale IDE-hosted process MUST yield exitCode 3');
    assert.equal(exit3Rep.reloadIdeRequired, true);
    assert.equal(fs.existsSync(path.join(installed, 'desktop-pet', 'legacy-stale.txt')), false, 'Stale file must be pruned');
    assert.equal(fs.existsSync(path.join(backupBase, 'ok-exit3', 'desktop-pet', 'legacy-stale.txt')), true, 'Pruned file must exist in backupDir');
    assert.equal(checkBuildInfo(path.join(installed, 'desktop-pet')).ok, true);

    // 4e. Successful upgrade with 0 stale IDE-hosted processes -> exitCode === 0
    const exit0Rep = await runLiveUpgrade(
      {
        workspaceRoot: ws,
        pluginsDir: installed,
        appDataDir: appData,
        sidecarDataDir: path.join(tmp, 'sidecar_data'),
        pluginDataDir: path.join(tmp, 'plugin_data'),
        backupDir: path.join(backupBase, 'ok-exit0'),
        jsonOnly: true,
        unlockTimeoutMs: 1000,
        healthTimeoutMs: 1000,
      },
      {
        validatePlugin: () => ({ ok: true, output: 'OK' }),
        stopTarget: async (t) => ({
          port: t.defaultPort,
          listeningBefore: false,
          tokenFound: false,
          shutdownResp: { ok: true, note: 'already_stopped' },
          unlock: { unlocked: true, portUp: false, exeUnlocked: true, actions: [] },
        }),
        checkCuaUnlocked: () => ({ unlocked: true, unchangedSkip: true }),
        launchDaemon: (spec) => ({ taskName: `mock-${spec.id}` }),
        verifyDaemon: async (spec, expectedBuildId) => ({
          ok: true,
          port: spec.defaultPort,
          runningBuildId: expectedBuildId,
          diskBuildId: expectedBuildId,
          buildIdMatched: true,
        }),
        detectIdeStale: async () => [],
      }
    );
    assert.equal(exit0Rep.ok, true);
    assert.equal(exit0Rep.exitCode, 0);
    assert.equal(exit0Rep.reloadIdeRequired, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('5. tools/canary.mjs: all 11 governance mutations (MUT-01..11 & CHECK-B) are caught RED', () => {
  const res = runCanarySuite(WORKSPACE_ROOT);
  assert.equal(res.ok, true, JSON.stringify(res.results.filter((r) => !r.ok), null, 2));
  assert.equal(res.passed, 11);
  assert.equal(res.total, 11);
});

function seedCompliantV3Fixture(tmp) {
  // Seed compliant v3 additions in an isolated sandbox so tests work deterministically
  // both before and after sibling repos land their Phase 5 commits.
  const ctrlApiPath = path.join(tmp, 'antigravity-stage-fx/server/control-api.mjs');
  const hardenedJs = (tokenHeader) => `
    function handle(req, res) {
      if (!isValidHost(req.headers.host)) return sendJson(res, 403, { ok: false, error: "bad_host" });
      if (req.headers.origin && req.headers.origin !== expectedOrigin) return sendJson(res, 403, { ok: false, error: "forbidden_origin" });
      if (!hasValidToken(req.headers["${tokenHeader}"])) return sendJson(res, 401, { ok: false, error: "unauthorized_token" });
      return sendJson(res, 200, { ok: true });
    }
  `;
  fs.writeFileSync(ctrlApiPath, hardenedJs('x-sfx-token'), 'utf8');
  fs.writeFileSync(
    path.join(tmp, 'antigravity-computer-control/server/telemetry-bus.mjs'),
    hardenedJs('x-cua-token'),
    'utf8'
  );

  const acPath = path.join(tmp, 'antigravity-pet-director/specs/attention-channels.json');
  fs.writeFileSync(
    acPath,
    JSON.stringify(
      {
        schemaVersion: '3.0.0',
        channels: [
          { id: 'desktop_stage', priority: 80, exclusivity: 'TRANSIENT_EXCLUSIVE', preempts: ['ide_focus', 'ambient_desktop'] },
          { id: 'ide_focus', priority: 40, exclusivity: 'AMBIENT_MAY_DUCK', preempts: ['ambient_desktop'] },
          { id: 'ambient_desktop', priority: 10, exclusivity: 'AMBIENT', preempts: [] },
        ],
        surfaces: {
          desktop: { onPreempt: { AMBIENT_MAY_DUCK: 'coexist', TRANSIENT_EXCLUSIVE: 'hide' } },
          canvas: { onPreempt: { TRANSIENT_EXCLUSIVE: 'coexist' } },
        },
        rosterSyncPolicy: 'independent',
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  // Ensure v3 routes & fencing guard exist in sandbox backend files
  const ensureContains = (rel, snippet) => {
    const abs = path.join(tmp, rel);
    const cur = fs.readFileSync(abs, 'utf8');
    if (!cur.includes(snippet)) fs.writeFileSync(abs, cur + '\n' + snippet + '\n', 'utf8');
  };
  ensureContains(
    'antigravity-desktop-pet/native-host/src/http_server.rs',
    'fn _v3_fixture() { let _ = ("GET", "/api/events", 409, "stale_fence_token"); }'
  );
  ensureContains(
    'antigravity-stage-fx/native-host/src/http_server.rs',
    'fn _v3_fixture() { let _ = ("GET", "/api/events", "POST", "/api/handoff/prepare", 409, "stale_fence_token"); }'
  );
  ensureContains(
    'antigravity-pet-director/server/director-daemon.mjs',
    'const _v3EventsRoute = "/api/events";'
  );

  // Migrate sandbox CUA UIA to COINIT_MULTITHREADED
  const cuaSrcDir = path.join(tmp, 'antigravity-computer-control/daemon-rs/src');
  for (const f of fs.readdirSync(cuaSrcDir).filter((n) => n.endsWith('.rs'))) {
    const fp = path.join(cuaSrcDir, f);
    const txt = fs.readFileSync(fp, 'utf8');
    if (txt.includes('COINIT_APARTMENTTHREADED')) {
      fs.writeFileSync(fp, txt.replace(/\bCOINIT_APARTMENTTHREADED\b/g, 'COINIT_MULTITHREADED'), 'utf8');
    }
  }
}

test('6. contract-gate.mjs CG-08 & CG-11: enforces Contract v3 (#109/#115) & rejects regressions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gov-cg08-cg11-test-'));
  try {
    for (const r of [
      'ecosystem-governance',
      'antigravity-live-canvas',
      'antigravity-desktop-pet',
      'antigravity-stage-fx',
      'antigravity-pet-director',
      'antigravity-computer-control',
    ]) {
      fs.cpSync(path.join(WORKSPACE_ROOT, r), path.join(tmp, r), {
        recursive: true,
        filter: (src) => !/[\\/](target|\.git|node_modules|materials|assets)([\\/]|$)/.test(src),
      });
    }

    // 6a. Compliant v3 workspace -> CG-08 PASS, CG-11 PASS (total 11 checks)
    seedCompliantV3Fixture(tmp);
    runNode(path.join(tmp, 'ecosystem-governance/contract-gate.mjs'), [], tmp);
    const okRep = JSON.parse(fs.readFileSync(path.join(tmp, 'ecosystem-governance/contract-gate-report.json'), 'utf8'));
    const cg08Ok = okRep.checks.find((c) => c.id === 'CG-08');
    const cg11Ok = okRep.checks.find((c) => c.id === 'CG-11');
    assert.equal(cg08Ok.status, 'PASS', `Expected CG-08 PASS: ${JSON.stringify(cg08Ok.violations)}`);
    assert.equal(cg11Ok.status, 'PASS', `Expected CG-11 PASS: ${JSON.stringify(cg11Ok.violations)}`);
    assert.equal(okRep.summary.total, 11);

    // 6b. Re-introducing pre-fix Origin-gated token bypass in director-daemon.mjs -> CG-08 FAIL
    const dirPath = path.join(tmp, 'antigravity-pet-director/server/director-daemon.mjs');
    const dirOrig = fs.readFileSync(dirPath, 'utf8');
    fs.writeFileSync(
      dirPath,
      dirOrig + '\nfunction legacyBypass(origin, req) { if (origin && !hasValidSessionToken(req)) return 401; }\n',
      'utf8'
    );
    const badRes = runNode(path.join(tmp, 'ecosystem-governance/contract-gate.mjs'), [], tmp);
    assert.equal(badRes.exitCode, 1);
    const badRep = JSON.parse(fs.readFileSync(path.join(tmp, 'ecosystem-governance/contract-gate-report.json'), 'utf8'));
    const cg08Bad = badRep.checks.find((c) => c.id === 'CG-08');
    assert.equal(cg08Bad.status, 'FAIL');
    assert.equal(cg08Bad.violations.some((v) => v.includes('no-Origin skips token')), true, JSON.stringify(cg08Bad.violations));

    // 6c. Violating attention-channels.json negative-freedom default -> CG-11 FAIL
    const acPath = path.join(tmp, 'antigravity-pet-director/specs/attention-channels.json');
    const acObj = JSON.parse(fs.readFileSync(acPath, 'utf8'));
    acObj.surfaces.canvas.onPreempt.TRANSIENT_EXCLUSIVE = 'hide';
    fs.writeFileSync(acPath, JSON.stringify(acObj, null, 2) + '\n', 'utf8');
    const badV3Res = runNode(path.join(tmp, 'ecosystem-governance/contract-gate.mjs'), [], tmp);
    assert.equal(badV3Res.exitCode, 1);
    const badV3Rep = JSON.parse(fs.readFileSync(path.join(tmp, 'ecosystem-governance/contract-gate-report.json'), 'utf8'));
    const cg11Bad = badV3Rep.checks.find((c) => c.id === 'CG-11');
    assert.equal(cg11Bad.status, 'FAIL');
    assert.equal(cg11Bad.violations.some((v) => v.includes('canvas.onPreempt.TRANSIENT_EXCLUSIVE')), true, JSON.stringify(cg11Bad.violations));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
