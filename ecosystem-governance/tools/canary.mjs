#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Mutation Canary Gate (#23 1c)
 *
 * Proves that governance gates actually catch real bugs (anti-false-green meta-test).
 * Copies minimal required workspace files into an isolated `os.tmpdir()` sandbox,
 * injects real regressions (MUT-01, MUT-02, MUT-03, MUT-05a, MUT-05b, MUT-06, MUT-08, CHECK-B),
 * runs the targeted gate, and FAILS (exit 1) if ANY mutation still passes green!
 *
 * Strictly READ-ONLY on the real workspace; cleans up its temp directory in `finally`.
 *
 * Usage:
 *   node tools/canary.mjs [--workspace <path>] [--json]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

const REPOS_TO_CLONE = [
  'ecosystem-governance',
  'antigravity-live-canvas',
  'antigravity-desktop-pet',
  'antigravity-stage-fx',
  'antigravity-pet-director',
  'antigravity-computer-control',
];

const EXCLUDED_DIRS = new Set(['target', '.git', 'node_modules', 'materials', 'assets']);

function copyRepoLite(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(ent.name)) continue;
    const sp = path.join(src, ent.name);
    const dp = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyRepoLite(sp, dp);
    } else if (ent.isFile()) {
      fs.copyFileSync(sp, dp);
    }
  }
}

function runNodeScript(scriptPath, args, cwd) {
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

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

export function runCanarySuite(workspaceRoot = DEFAULT_WORKSPACE_ROOT) {
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gov-canary-'));
  const templateDir = path.join(baseTmp, 'template');

  try {
    fs.mkdirSync(templateDir, { recursive: true });
    for (const r of REPOS_TO_CLONE) {
      copyRepoLite(path.join(workspaceRoot, r), path.join(templateDir, r));
    }

    function cloneCase(id) {
      const dir = path.join(baseTmp, id);
      fs.cpSync(templateDir, dir, { recursive: true });
      return dir;
    }

    const cases = [
      {
        id: 'MUT-01',
        title: 'Delete /api/shutdown & /api/config routes from desktop-pet http_server.rs',
        run() {
          const sb = cloneCase('mut01');
          const p = path.join(sb, 'antigravity-desktop-pet/native-host/src/http_server.rs');
          let src = fs.readFileSync(p, 'utf8');
          src = src.replace(/\(\s*"POST"\s*,\s*"\/api\/shutdown"\s*\)/g, '("POST", "/api/DELETED_shutdown")');
          src = src.replace(/\(\s*"POST"\s*,\s*"\/api\/config"\s*\)/g, '("POST", "/api/DELETED_config")');
          fs.writeFileSync(p, src, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg01 = rep.checks.find((c) => c.id === 'CG-01');
          const cg09 = rep.checks.find((c) => c.id === 'CG-09');
          const caught =
            res.exitCode !== 0 &&
            cg01?.status === 'FAIL' &&
            cg01.violations.some((v) => v.includes('/api/config') || v.includes('/api/shutdown')) &&
            cg09?.status === 'FAIL' &&
            cg09.violations.some((v) => v.includes('/api/shutdown'));
          return { caught, exitCode: res.exitCode, detail: `CG-01=${cg01?.status}(${cg01?.violationCount}), CG-09=${cg09?.status}(${cg09?.violationCount})` };
        },
      },
      {
        id: 'MUT-02',
        title: 'Comment out all SystemParametersInfoW(SPI_SETCURSORS) calls in stage-fx win32_ops.rs',
        run() {
          const sb = cloneCase('mut02');
          const p = path.join(sb, 'antigravity-stage-fx/native-host/src/win32_ops.rs');
          let src = fs.readFileSync(p, 'utf8');
          src = src.replace(/SystemParametersInfoW\s*\(\s*SPI_SETCURSORS[^;]*;/g, '/* MUT-02 disabled SPI_SETCURSORS */');
          fs.writeFileSync(p, src, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg09 = rep.checks.find((c) => c.id === 'CG-09');
          const caught =
            res.exitCode !== 0 &&
            cg09?.status === 'FAIL' &&
            cg09.violations.some((v) => v.includes('SPI_SETCURSORS'));
          return { caught, exitCode: res.exitCode, detail: `CG-09=${cg09?.status}(${cg09?.violationCount})` };
        },
      },
      {
        id: 'MUT-03',
        title: 'Rename aiSessionActive/chasing/fsmState in stage-fx config.rs with comment decoy',
        run() {
          const sb = cloneCase('mut03');
          const p = path.join(sb, 'antigravity-stage-fx/native-host/src/config.rs');
          let src = fs.readFileSync(p, 'utf8');
          src = src
            .replace(/"aiSessionActive"/g, '"BROKEN_aiSessionActive"')
            .replace(/"chasing"/g, '"BROKEN_chasing"')
            .replace(/"fsmState"/g, '"BROKEN_fsmState"');
          src = '// decoy comment: "aiSessionActive" "chasing" "fsmState"\n' + src;
          fs.writeFileSync(p, src, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg04 = rep.checks.find((c) => c.id === 'CG-04');
          const caught =
            res.exitCode !== 0 &&
            cg04?.status === 'FAIL' &&
            cg04.violations.some((v) => v.includes('aiSessionActive'));
          return { caught, exitCode: res.exitCode, detail: `CG-04=${cg04?.status}(${cg04?.violationCount})` };
        },
      },
      {
        id: 'MUT-05a',
        title: 'Truncate core evidencePath source files to 0 bytes or comment-only -> PYR-10 must FAIL',
        run() {
          const sb = cloneCase('mut05a');
          fs.writeFileSync(path.join(sb, 'antigravity-desktop-pet/native-host/src/http_server.rs'), '', 'utf8');
          fs.writeFileSync(
            path.join(sb, 'antigravity-pet-director/server/director-daemon.mjs'),
            '// only a comment\n/* nothing executable */\n',
            'utf8'
          );

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/audit-relations.mjs'), ['--strict-readiness'], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/audit-report.json'));
          const pyr10 = rep.checks.find((c) => c.id === 'PYR-10');
          const caught =
            res.exitCode !== 0 &&
            pyr10?.status === 'FAIL' &&
            pyr10.violations.some((v) => v.includes('0-byte')) &&
            pyr10.violations.some((v) => v.includes('comment-only'));
          return { caught, exitCode: res.exitCode, detail: `PYR-10=${pyr10?.status}(${pyr10?.violationCount})` };
        },
      },
      {
        id: 'MUT-05b',
        title: 'Break serialChains & tamper PYR-15.canFail=false in relation-map.json -> PYR-01 & PYR-15 must FAIL',
        run() {
          const sb = cloneCase('mut05b');
          const rmPath = path.join(sb, 'ecosystem-governance/relation-map.json');
          const rm = readJson(rmPath);
          for (const sc of rm.serialChains) sc.enforcementStatus = 'broken';
          const r15 = rm.pokaYokeRules.find((r) => r.id === 'PYR-15');
          if (r15) r15.canFail = false;
          fs.writeFileSync(rmPath, JSON.stringify(rm, null, 2) + '\n', 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/audit-relations.mjs'), ['--strict-readiness'], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/audit-report.json'));
          const pyr01 = rep.checks.find((c) => c.id === 'PYR-01');
          const pyr15 = rep.checks.find((c) => c.id === 'PYR-15');
          const caught =
            res.exitCode !== 0 &&
            pyr01?.status === 'FAIL' &&
            pyr15?.status === 'FAIL' &&
            rep.summary.productionReadinessStatus !== 'READY';
          return {
            caught,
            exitCode: res.exitCode,
            detail: `PYR-01=${pyr01?.status}, PYR-15=${pyr15?.status}(${pyr15?.violationCount}), readiness=${rep.summary.productionReadinessStatus}`,
          };
        },
      },
      {
        id: 'MUT-06',
        title: 'Replace dark !important bg with pure white #ffffff !important -> visual-qa-gate must FAIL',
        run() {
          const sb = cloneCase('mut06');
          const p = path.join(sb, 'antigravity-desktop-pet/sidecars/canvas/main.mjs');
          let src = fs.readFileSync(p, 'utf8');
          src = src.replace(/#070b14\s*!important/gi, '#ffffff !important');
          fs.writeFileSync(p, src, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/visual-qa-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/visual-qa-report.json'));
          const dp = rep.results.find((r) => r.plugin === 'desktop-pet');
          const caught = res.exitCode !== 0 && dp?.status === 'FAIL';
          return { caught, exitCode: res.exitCode, detail: `desktop-pet=${dp?.status}(${dp?.violationCount})` };
        },
      },
      {
        id: 'MUT-08',
        title: 'Inject missing bad_host & Origin-gated token bypass in pet-director -> CG-08 must FAIL',
        run() {
          const sb = cloneCase('mut08');
          const p = path.join(sb, 'antigravity-pet-director/server/director-daemon.mjs');
          let src = fs.readFileSync(p, 'utf8');
          src = src.replace(/["']bad_host["']/g, '"DELETED_bad_host"');
          src += '\n// injected regression\nfunction _badCheck(method, origin, req, urlObj) { if (method === "POST" && origin && !hasValidSessionToken(req, urlObj)) return 401; }\n';
          fs.writeFileSync(p, src, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg08 = rep.checks.find((c) => c.id === 'CG-08');
          const caught =
            res.exitCode !== 0 &&
            cg08?.status === 'FAIL' &&
            cg08.violations.some((v) => v.includes('director-daemon.mjs') && v.includes('bad_host')) &&
            cg08.violations.some((v) => v.includes('director-daemon.mjs') && v.includes('no-Origin skips token'));
          return { caught, exitCode: res.exitCode, detail: `CG-08=${cg08?.status}(${cg08?.violationCount})` };
        },
      },
      {
        id: 'CHECK-B',
        title: 'Demote hard_physical C-02 sole metric to formal_abstract (liveCount=0) -> PYR-13 must FAIL',
        run() {
          const sb = cloneCase('checkb');
          const vmPath = path.join(sb, 'ecosystem-governance/verifiable-metrics.json');
          const vm = readJson(vmPath);
          const m23 = vm.metrics.find((m) => m.id === 'M-23');
          if (m23) m23.verificationTier = 'formal_abstract';
          fs.writeFileSync(vmPath, JSON.stringify(vm, null, 2) + '\n', 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/audit-relations.mjs'), ['--strict-readiness'], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/audit-report.json'));
          const pyr13 = rep.checks.find((c) => c.id === 'PYR-13');
          const caught =
            res.exitCode !== 0 &&
            pyr13?.status === 'FAIL' &&
            pyr13.violations.some((v) => v.includes('Critical Constraint C-02'));
          return { caught, exitCode: res.exitCode, detail: `PYR-13=${pyr13?.status}(${pyr13?.violationCount})` };
        },
      },
      {
        id: 'MUT-09',
        title: 'Break attention-channels.json negative-freedom default & inject preemption cycle -> CG-11 must FAIL',
        run() {
          const sb = cloneCase('mut09');
          const acPath = path.join(sb, 'antigravity-pet-director/specs/attention-channels.json');
          fs.mkdirSync(path.dirname(acPath), { recursive: true });
          const badSpec = {
            schemaVersion: '3.0.0',
            channels: [
              { id: 'desktop_stage', priority: 80, exclusivity: 'TRANSIENT_EXCLUSIVE', preempts: ['ambient_desktop'] },
              { id: 'ide_focus', priority: 40, exclusivity: 'AMBIENT_MAY_DUCK', preempts: [] },
              { id: 'ambient_desktop', priority: 10, exclusivity: 'AMBIENT', preempts: ['desktop_stage'] },
            ],
            yieldPolicies: {
              desktop: { onPreempt: { AMBIENT_MAY_DUCK: 'hide' } },
              canvas: { onPreempt: { TRANSIENT_EXCLUSIVE: 'coexist' } },
            },
            rosterSyncPolicy: 'independent',
          };
          fs.writeFileSync(acPath, JSON.stringify(badSpec, null, 2) + '\n', 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg11 = rep.checks.find((c) => c.id === 'CG-11');
          const caught =
            res.exitCode !== 0 &&
            cg11?.status === 'FAIL' &&
            cg11.violations.some((v) => v.includes('negative-freedom default')) &&
            cg11.violations.some((v) => v.includes('preemption cycle'));
          return { caught, exitCode: res.exitCode, detail: `CG-11=${cg11?.status}(${cg11?.violationCount})` };
        },
      },
      {
        id: 'MUT-10',
        title: 'Strip bad_host + add cross-plugin import in telemetry-bus.mjs & drop /api/handoff/prepare -> CG-08 & CG-11 FAIL',
        run() {
          const sb = cloneCase('mut10');
          const tbPath = path.join(sb, 'antigravity-computer-control/server/telemetry-bus.mjs');
          let tbSrc = fs.readFileSync(tbPath, 'utf8');
          tbSrc = tbSrc.replace(/["']bad_host["']/g, '"DELETED_bad_host"');
          tbSrc = 'import { leaked } from "../../antigravity-stage-fx/server/control-api.mjs";\n' + tbSrc;
          fs.writeFileSync(tbPath, tbSrc, 'utf8');

          const sfxHttp = path.join(sb, 'antigravity-stage-fx/native-host/src/http_server.rs');
          let sfxSrc = fs.readFileSync(sfxHttp, 'utf8');
          sfxSrc = sfxSrc.replace(/\/api\/handoff\/prepare/g, '/api/handoff/DELETED_prepare');
          fs.writeFileSync(sfxHttp, sfxSrc, 'utf8');

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg08 = rep.checks.find((c) => c.id === 'CG-08');
          const cg11 = rep.checks.find((c) => c.id === 'CG-11');
          const caught =
            res.exitCode !== 0 &&
            cg08?.status === 'FAIL' &&
            cg08.violations.some((v) => v.includes('telemetry-bus.mjs') && v.includes('bad_host')) &&
            cg08.violations.some((v) => v.includes('telemetry-bus.mjs') && v.includes('zero-source-coupling')) &&
            cg11?.status === 'FAIL' &&
            cg11.violations.some((v) => v.includes('/api/handoff/prepare'));
          return {
            caught,
            exitCode: res.exitCode,
            detail: `CG-08=${cg08?.status}(${cg08?.violationCount}), CG-11=${cg11?.status}(${cg11?.violationCount})`,
          };
        },
      },
      {
        id: 'MUT-11',
        title: 'Revert computer-control UIA thread to COINIT_APARTMENTTHREADED (STA) -> CG-11 must FAIL',
        run() {
          const sb = cloneCase('mut11');
          const cuaSrcDir = path.join(sb, 'antigravity-computer-control/daemon-rs/src');
          for (const f of fs.readdirSync(cuaSrcDir).filter((n) => n.endsWith('.rs'))) {
            const fp = path.join(cuaSrcDir, f);
            const txt = fs.readFileSync(fp, 'utf8');
            if (txt.includes('COINIT_MULTITHREADED')) {
              fs.writeFileSync(fp, txt.replace(/\bCOINIT_MULTITHREADED\b/g, 'COINIT_APARTMENTTHREADED'), 'utf8');
            }
          }
          const uiaProbe = path.join(cuaSrcDir, 'uia_sta.rs');
          if (!fs.existsSync(uiaProbe)) {
            fs.writeFileSync(uiaProbe, 'fn init() { let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED); }\n', 'utf8');
          }

          const res = runNodeScript(path.join(sb, 'ecosystem-governance/contract-gate.mjs'), [], sb);
          const rep = readJson(path.join(sb, 'ecosystem-governance/contract-gate-report.json'));
          const cg11 = rep.checks.find((c) => c.id === 'CG-11');
          const caught =
            res.exitCode !== 0 &&
            cg11?.status === 'FAIL' &&
            cg11.violations.some((v) => v.includes('COINIT_APARTMENTTHREADED'));
          return { caught, exitCode: res.exitCode, detail: `CG-11=${cg11?.status}(${cg11?.violationCount})` };
        },
      },
    ];

    const results = [];
    for (const c of cases) {
      const r = c.run();
      results.push({ id: c.id, title: c.title, ok: Boolean(r.caught), ...r });
    }

    const passed = results.filter((r) => r.ok).length;
    return {
      ok: passed === results.length,
      passed,
      total: results.length,
      results,
    };
  } finally {
    try {
      fs.rmSync(baseTmp, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

function main() {
  const argv = process.argv.slice(2);
  let workspaceRoot = DEFAULT_WORKSPACE_ROOT;
  let jsonOnly = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--workspace' && argv[i + 1]) workspaceRoot = path.resolve(argv[++i]);
    else if (argv[i] === '--json') jsonOnly = true;
  }

  const summary = runCanarySuite(workspaceRoot);
  if (jsonOnly) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('================================================================================');
    console.log(' ANTIGRAVITY ECOSYSTEM GOVERNANCE — MUTATION CANARY GATE (#23 1c)');
    console.log('================================================================================');
    for (const r of summary.results) {
      console.log(` ${r.id.padEnd(8, ' ')} | ${r.ok ? 'CAUGHT' : 'MISSED'} | ${r.title}`);
      console.log(`          |        | -> ${r.detail}`);
    }
    console.log('--------------------------------------------------------------------------------');
    console.log(` CANARY VERDICT : ${summary.ok ? 'PASS' : 'FAIL'} (${summary.passed}/${summary.total} mutations caught red)`);
    console.log('================================================================================');
  }
  process.exit(summary.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
