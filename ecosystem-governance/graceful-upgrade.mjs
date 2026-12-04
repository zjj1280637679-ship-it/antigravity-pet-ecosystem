#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Topology-Reverse Transaction-Safe Graceful Upgrade CLI (v2.1.0)
 *
 * Implements #19 C4 & closes GOV-10 / PYF-09 / SC-07 / M-23:
 *   1. Snapshot settings.json SHA-256 + discover live daemon ports/tokens from runtime.json (#19 A4)
 *      + record pre-upgrade installed buildIds
 *   2. Stage all 5 plugins into temp dir, generate build-info.json (#19 C1), and run
 *      `agy plugin validate --strict` BEFORE stopping any daemon or touching installed files
 *   3. Full backup of existing installed plugin directories to backupDir (covers overwritten & pruned files)
 *   4. Stop standalone daemons in strict reverse DAG order (:19540 -> :19530 -> :19520) with
 *      runtime.json token auth (with 401 token-refresh retry) + verify port & .exe write-unlock
 *      (port PID + image-path PID fallback); rollback & restart on unlock failure
 *   5. Sync staged plugins (incl. build-info.json) into pluginsDir + prune stale files/dirs (backed up!)
 *   6. Relaunch :19530, :19520, :19540 detached on Session 1 (Interactive ScheduledTask)
 *   7. Verify HTTP 200 health, running buildId === disk buildId, settings.json SHA-256 preservation,
 *      and detect stale IDE-hosted processes (sidecars / MCP stdio) that require IDE window reload.
 *      Any failure in stages 4–7 triggers automatic rollback from backup + daemon restart.
 *
 * Exit Codes (#19 C4):
 *   0 = All standalone daemons upgraded & buildId verified; no IDE-hosted processes stale
 *   3 = Standalone daemons upgraded & buildId verified, BUT IDE-hosted processes are stale ("请重载 IDE 窗口")
 *   1 = Upgrade failed (rollback & daemon recovery attempted and recorded in report)
 *
 * Usage:
 *   node graceful-upgrade.mjs [--dry-run] [--json] [--workspace <path>] [--plugins-dir <path>]
 *                             [--appdata-dir <path>] [--backup-dir <path>]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeBuildInfo, readBuildInfo, writeBuildInfo } from './tools/build-info.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WORKSPACE_ROOT = path.resolve(__dirname, '..');
const DEFAULT_PLUGINS_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugins');
const DEFAULT_APPDATA_DIR = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const DEFAULT_LOCALAPPDATA_DIR = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const DEFAULT_SIDECAR_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'sidecar_data');
const DEFAULT_PLUGIN_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data');

const EXCLUDED_DIRS = new Set(['target', '.git', 'node_modules', 'materials']);

export const PLUGIN_SPECS = [
  { id: 'live-canvas', sourceDirName: 'antigravity-live-canvas', ideHostedRoles: ['sidecar'] },
  { id: 'desktop-pet', sourceDirName: 'antigravity-desktop-pet', ideHostedRoles: ['sidecar', 'mcp'] },
  { id: 'stage-fx', sourceDirName: 'antigravity-stage-fx', ideHostedRoles: ['sidecar', 'mcp'] },
  { id: 'pet-director', sourceDirName: 'antigravity-pet-director', ideHostedRoles: ['sidecar', 'mcp'] },
  { id: 'computer-control', sourceDirName: 'antigravity-computer-control', ideHostedRoles: ['mcp'] },
];

const SETTINGS_TARGETS = [
  { id: 'desktop-pet', appDataFolder: 'antigravity-desktop-pet', file: 'settings.json' },
  { id: 'stage-fx', appDataFolder: 'antigravity-stage-fx', file: 'settings.json' },
  { id: 'pet-director', appDataFolder: 'antigravity-pet-director', file: 'settings.json' },
];

// Strict reverse DAG stop order: orchestrator (:19540) FIRST so leases are released cleanly!
const STOP_ORDER = [
  {
    id: 'pet-director',
    defaultPort: 19540,
    shutdownPath: '/api/shutdown',
    legacyShutdownPath: null,
    tokenHeader: 'X-DIR-Token',
    appDataFolder: 'antigravity-pet-director',
    exeRelPath: null,
    processImage: 'node.exe',
  },
  {
    id: 'desktop-pet',
    defaultPort: 19530,
    shutdownPath: '/api/shutdown',
    legacyShutdownPath: '/api/quit',
    tokenHeader: 'X-DPET-Token',
    appDataFolder: 'antigravity-desktop-pet',
    exeRelPath: path.join('desktop-pet', 'bin', 'desktop-pet.exe'),
    processImage: 'desktop-pet.exe',
  },
  {
    id: 'stage-fx',
    defaultPort: 19520,
    shutdownPath: '/api/shutdown',
    legacyShutdownPath: null,
    tokenHeader: 'X-SFX-Token',
    appDataFolder: 'antigravity-stage-fx',
    exeRelPath: path.join('stage-fx', 'bin', 'stage-fx-overlay.exe'),
    processImage: 'stage-fx-overlay.exe',
  },
];

// Forward launch order: pillars (:19530, :19520) before orchestrator (:19540)
const LAUNCH_ORDER = [
  {
    id: 'desktop-pet',
    defaultPort: 19530,
    kind: 'native_exe',
    exeRelPath: path.join('desktop-pet', 'bin', 'desktop-pet.exe'),
    args: ['--http-port', '19530'],
    cwdRelPath: 'desktop-pet',
    appDataFolder: 'antigravity-desktop-pet',
    tokenHeader: 'X-DPET-Token',
    healthPaths: ['/health', '/healthz', '/status'],
    statusPath: '/status',
  },
  {
    id: 'stage-fx',
    defaultPort: 19520,
    kind: 'native_exe',
    exeRelPath: path.join('stage-fx', 'bin', 'stage-fx-overlay.exe'),
    args: ['--standalone', '--http-port', '19520'],
    cwdRelPath: 'stage-fx',
    appDataFolder: 'antigravity-stage-fx',
    tokenHeader: 'X-SFX-Token',
    healthPaths: ['/health', '/healthz', '/status'],
    statusPath: '/status',
  },
  {
    id: 'pet-director',
    defaultPort: 19540,
    kind: 'node_script',
    scriptRelPath: path.join('pet-director', 'server', 'director-daemon.mjs'),
    args: ['--http-port', '19540'],
    cwdRelPath: 'pet-director',
    appDataFolder: 'antigravity-pet-director',
    tokenHeader: 'X-DIR-Token',
    healthPaths: ['/health', '/status', '/probe'],
    statusPath: '/status',
  },
];

export function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    jsonOnly: false,
    workspaceRoot: DEFAULT_WORKSPACE_ROOT,
    pluginsDir: DEFAULT_PLUGINS_DIR,
    appDataDir: DEFAULT_APPDATA_DIR,
    sidecarDataDir: DEFAULT_SIDECAR_DATA_DIR,
    pluginDataDir: DEFAULT_PLUGIN_DATA_DIR,
    backupDir: null,
    unlockTimeoutMs: 10000,
    healthTimeoutMs: 15000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run' || a === '-n') opts.dryRun = true;
    else if (a === '--json') opts.jsonOnly = true;
    else if (a === '--workspace' && argv[i + 1]) opts.workspaceRoot = path.resolve(argv[++i]);
    else if (a === '--plugins-dir' && argv[i + 1]) opts.pluginsDir = path.resolve(argv[++i]);
    else if (a === '--appdata-dir' && argv[i + 1]) opts.appDataDir = path.resolve(argv[++i]);
    else if (a === '--backup-dir' && argv[i + 1]) opts.backupDir = path.resolve(argv[++i]);
    else if (a === '--sidecar-data-dir' && argv[i + 1]) opts.sidecarDataDir = path.resolve(argv[++i]);
    else if (a === '--plugin-data-dir' && argv[i + 1]) opts.pluginDataDir = path.resolve(argv[++i]);
    else if (a === '--unlock-timeout-ms' && argv[i + 1]) opts.unlockTimeoutMs = Number(argv[++i]) || 10000;
    else if (a === '--health-timeout-ms' && argv[i + 1]) opts.healthTimeoutMs = Number(argv[++i]) || 15000;
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) {
    return { path: filePath, exists: false, sha256: null, bytes: 0 };
  }
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { path: filePath, exists: true, sha256, bytes: buf.length };
}

function snapshotAllSettings(appDataDir) {
  const snapshots = {};
  for (const t of SETTINGS_TARGETS) {
    const full = path.join(appDataDir, t.appDataFolder, t.file);
    snapshots[t.id] = sha256File(full);
  }
  return snapshots;
}

/**
 * Discover daemon port & token from `<appDataDir>/<appDataFolder>/runtime.json` (#19 A4).
 * Falls back to defaultPort ONLY when runtime.json is missing.
 */
export function readRuntimeInfo(appDataDir, appDataFolder, defaultPort) {
  const runtimeJsonPath = path.join(appDataDir, appDataFolder, 'runtime.json');
  try {
    if (!fs.existsSync(runtimeJsonPath)) {
      return {
        exists: false,
        path: runtimeJsonPath,
        port: defaultPort,
        pid: null,
        token: null,
        startedAt: null,
      };
    }
    const raw = fs.readFileSync(runtimeJsonPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const port = Number.isInteger(parsed?.port) && parsed.port > 0 ? parsed.port : defaultPort;
    const pid = Number.isInteger(parsed?.pid) && parsed.pid > 0 ? parsed.pid : null;
    const token = typeof parsed?.token === 'string' && parsed.token.trim().length > 0 ? parsed.token.trim() : null;
    return {
      exists: true,
      path: runtimeJsonPath,
      port,
      pid,
      token,
      startedAt: parsed?.startedAt ?? null,
    };
  } catch {
    return {
      exists: false,
      path: runtimeJsonPath,
      port: defaultPort,
      pid: null,
      token: null,
      startedAt: null,
    };
  }
}

function resolveAgyBinary() {
  const candidates = [
    path.join(DEFAULT_LOCALAPPDATA_DIR, 'agy', 'bin', 'agy.exe'),
    path.join(DEFAULT_LOCALAPPDATA_DIR, 'Programs', 'agy', 'agy.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('where.exe', ['agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {
    // fallback to PATH name
  }
  return 'agy';
}

function isPortListening(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(val);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function isFileWriteUnlocked(filePath) {
  if (!fs.existsSync(filePath)) return true;
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r+');
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

async function postShutdownOnce(port, endpointPath, tokenHeader, token) {
  const url = `http://127.0.0.1:${port}${endpointPath}`;
  const headers = { 'Content-Type': 'application/json' };
  if (token && tokenHeader) {
    headers[tokenHeader] = token;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 2500);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'graceful_upgrade' }),
      signal: ac.signal,
    });
    let text = '';
    try { text = await res.text(); } catch { /* ignore */ }
    return { reachable: true, status: res.status, ok: res.ok, body: text.slice(0, 300) };
  } catch (err) {
    const code = err?.cause?.code || err?.code || '';
    const connRefused = code === 'ECONNREFUSED' || /ECONNREFUSED/i.test(String(err?.message || ''));
    return {
      reachable: !connRefused,
      status: null,
      ok: false,
      error: code || err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function postShutdownWithRetry(target, appDataDir) {
  let rt = readRuntimeInfo(appDataDir, target.appDataFolder, target.defaultPort);
  let resp = await postShutdownOnce(rt.port, target.shutdownPath, target.tokenHeader, rt.token);
  // #19 A4: Re-read runtime.json once on 401 (daemon may have restarted with fresh token)
  if (resp.status === 401) {
    rt = readRuntimeInfo(appDataDir, target.appDataFolder, target.defaultPort);
    resp = await postShutdownOnce(rt.port, target.shutdownPath, target.tokenHeader, rt.token);
  }
  if (resp.status === 404 && target.legacyShutdownPath) {
    resp = await postShutdownOnce(rt.port, target.legacyShutdownPath, target.tokenHeader, rt.token);
  }
  return { rt, resp };
}

function psSingleQuote(str) {
  return `'${String(str).replace(/'/g, "''")}'`;
}

function findListeningPidsOnPort(port) {
  if (process.platform !== 'win32') return [];
  try {
    const psCmd = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    return out
      .split(/\r?\n/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function findPidsByExePath(exeAbsPath) {
  if (process.platform !== 'win32' || !exeAbsPath) return [];
  try {
    const norm = path.resolve(exeAbsPath);
    const psCmd = `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.Equals(${psSingleQuote(norm)}, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -ExpandProperty ProcessId`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    return out
      .split(/\r?\n/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch {
    return [];
  }
}

function taskkillPid(pid, force = false) {
  try {
    const args = force ? ['/PID', String(pid), '/T', '/F'] : ['/PID', String(pid)];
    execFileSync('taskkill.exe', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function waitForPortAndExeUnlock(target, port, pluginsDir, timeoutMs) {
  const exeAbsPath = target.exeRelPath ? path.join(pluginsDir, target.exeRelPath) : null;
  const deadline = Date.now() + timeoutMs;
  let gracefulKillTried = false;
  let forceKillTried = false;
  const actions = [];

  while (Date.now() < deadline) {
    const portUp = await isPortListening(port);
    const exeUnlocked = exeAbsPath ? isFileWriteUnlocked(exeAbsPath) : true;
    if (!portUp && exeUnlocked) {
      return { unlocked: true, portUp: false, exeUnlocked: true, actions };
    }

    const elapsed = timeoutMs - (deadline - Date.now());
    if (!gracefulKillTried && elapsed >= Math.min(4000, timeoutMs * 0.4)) {
      gracefulKillTried = true;
      const pids = new Set([
        ...findListeningPidsOnPort(port),
        ...(exeAbsPath && !exeUnlocked ? findPidsByExePath(exeAbsPath) : []),
      ]);
      for (const pid of pids) {
        const ok = taskkillPid(pid, false);
        actions.push(`graceful_taskkill(pid=${pid}, ok=${ok})`);
      }
    }
    if (!forceKillTried && elapsed >= Math.min(7500, timeoutMs * 0.75)) {
      forceKillTried = true;
      const pids = new Set([
        ...findListeningPidsOnPort(port),
        ...(exeAbsPath && !exeUnlocked ? findPidsByExePath(exeAbsPath) : []),
      ]);
      for (const pid of pids) {
        const ok = taskkillPid(pid, true);
        actions.push(`force_taskkill(pid=${pid}, ok=${ok})`);
      }
    }

    await sleep(250);
  }

  const finalPortUp = await isPortListening(port);
  const finalExeUnlocked = exeAbsPath ? isFileWriteUnlocked(exeAbsPath) : true;
  return {
    unlocked: !finalPortUp && finalExeUnlocked,
    portUp: finalPortUp,
    exeUnlocked: finalExeUnlocked,
    actions,
  };
}

function filesIdentical(pathA, pathB) {
  if (!fs.existsSync(pathA) || !fs.existsSync(pathB)) return false;
  const statA = fs.statSync(pathA);
  const statB = fs.statSync(pathB);
  if (statA.size !== statB.size) return false;
  return sha256File(pathA).sha256 === sha256File(pathB).sha256;
}

export function syncDirectoryRecursive(
  srcDir,
  dstDir,
  stats = { copied: 0, skippedIdentical: 0, dirsCreated: 0, prunedFiles: 0, prunedDirs: 0, prunedPaths: [] },
  relBase = ''
) {
  if (!fs.existsSync(dstDir)) {
    fs.mkdirSync(dstDir, { recursive: true });
    stats.dirsCreated++;
  }

  const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true });
  const srcNames = new Set();

  for (const entry of srcEntries) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    srcNames.add(entry.name);
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const childRel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      syncDirectoryRecursive(srcPath, dstPath, stats, childRel);
    } else if (entry.isFile()) {
      if (filesIdentical(srcPath, dstPath)) {
        stats.skippedIdentical++;
      } else {
        fs.copyFileSync(srcPath, dstPath);
        stats.copied++;
      }
    }
  }

  // Prune stale files/dirs that no longer exist in source (already backed up before sync!)
  // NEVER prune excluded dirs (such as live-canvas/node_modules)
  const dstEntries = fs.readdirSync(dstDir, { withFileTypes: true });
  for (const entry of dstEntries) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    if (!srcNames.has(entry.name)) {
      const stalePath = path.join(dstDir, entry.name);
      const childRel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        fs.rmSync(stalePath, { recursive: true, force: true });
        stats.prunedDirs++;
        stats.prunedPaths.push(`${childRel}/`);
      } else {
        fs.unlinkSync(stalePath);
        stats.prunedFiles++;
        stats.prunedPaths.push(childRel);
      }
    }
  }

  return stats;
}

function copyDirExcluding(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return { exists: false, files: 0 };
  fs.mkdirSync(dstDir, { recursive: true });
  let files = 0;
  function walk(s, d) {
    for (const ent of fs.readdirSync(s, { withFileTypes: true })) {
      if (EXCLUDED_DIRS.has(ent.name)) continue;
      const sp = path.join(s, ent.name);
      const dp = path.join(d, ent.name);
      if (ent.isDirectory()) {
        fs.mkdirSync(dp, { recursive: true });
        walk(sp, dp);
      } else if (ent.isFile()) {
        fs.copyFileSync(sp, dp);
        files++;
      }
    }
  }
  walk(srcDir, dstDir);
  return { exists: true, files };
}

function launchOnSession1Interactive(spec, pluginsDir) {
  const cwd = path.join(pluginsDir, spec.cwdRelPath);
  const taskName = `Antigravity_UpgradeLaunch_${spec.id}_${Date.now()}`;

  let executePath;
  let argString;
  if (spec.kind === 'native_exe') {
    executePath = path.join(pluginsDir, spec.exeRelPath);
    argString = spec.args.join(' ');
  } else {
    const nodeExe = process.execPath;
    const scriptPath = path.join(pluginsDir, spec.scriptRelPath);
    const argListPs = [scriptPath, ...spec.args].map(psSingleQuote).join(',');
    executePath = 'powershell.exe';
    argString = `-NoProfile -NonInteractive -WindowStyle Hidden -Command "Start-Process -FilePath ${psSingleQuote(nodeExe)} -ArgumentList @(${argListPs}) -WorkingDirectory ${psSingleQuote(cwd)} -WindowStyle Hidden"`;
  }

  const psScript = `
$ErrorActionPreference = 'Stop'
$taskName = ${psSingleQuote(taskName)}
$action = New-ScheduledTaskAction -Execute ${psSingleQuote(executePath)} -Argument ${psSingleQuote(argString)} -WorkingDirectory ${psSingleQuote(cwd)}
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances Parallel
Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
try {
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Milliseconds 900
} finally {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
}
Write-Output "LAUNCHED:$taskName"
`;

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }
  );
  return { taskName, executePath, argString, cwd, output: out.trim() };
}

async function fetchJsonEndpoint(port, endpointPath, tokenHeader, token, timeoutMs = 1500) {
  const url = `http://127.0.0.1:${port}${endpointPath}`;
  const headers = {};
  if (token && tokenHeader) headers[tokenHeader] = token;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers, signal: ac.signal });
    let body = null;
    try { body = await res.json(); } catch { /* ignore */ }
    return { ok: res.status === 200, status: res.status, url, body };
  } catch (err) {
    return { ok: false, status: null, url, error: err?.cause?.code || err?.message || String(err), body: null };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealthAndBuildId(spec, appDataDir, expectedBuildId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not_attempted';
  let lastBuildId = null;

  while (Date.now() < deadline) {
    const rt = readRuntimeInfo(appDataDir, spec.appDataFolder, spec.defaultPort);
    for (const hp of spec.healthPaths) {
      const r = await fetchJsonEndpoint(rt.port, hp, spec.tokenHeader, rt.token);
      if (r.ok) {
        // Also fetch /status to inspect buildId & startedAt if not present on /health
        let buildId = typeof r.body?.buildId === 'string' ? r.body.buildId : null;
        let startedAt = r.body?.startedAt ?? null;
        if (!buildId && hp !== spec.statusPath) {
          const st = await fetchJsonEndpoint(rt.port, spec.statusPath, spec.tokenHeader, rt.token);
          if (st.ok && st.body) {
            buildId = typeof st.body.buildId === 'string' ? st.body.buildId : null;
            startedAt = st.body.startedAt ?? startedAt;
          }
        }
        lastBuildId = buildId;
        const buildIdMatched = expectedBuildId ? buildId === expectedBuildId : true;
        if (buildIdMatched) {
          return {
            ok: true,
            url: r.url,
            port: rt.port,
            status: 200,
            runningBuildId: buildId,
            diskBuildId: expectedBuildId,
            buildIdMatched: true,
            startedAt,
          };
        }
        lastError = `buildId mismatch on ${r.url}: running=${JSON.stringify(buildId)} vs disk=${JSON.stringify(expectedBuildId)}`;
      } else {
        lastError = r.error || `HTTP ${r.status} on ${r.url}`;
      }
    }
    await sleep(350);
  }

  return {
    ok: false,
    url: `http://127.0.0.1:${spec.defaultPort}${spec.healthPaths[0]}`,
    port: spec.defaultPort,
    status: null,
    runningBuildId: lastBuildId,
    diskBuildId: expectedBuildId,
    buildIdMatched: false,
    error: lastError,
  };
}

/**
 * Inspect IDE-hosted processes (sidecars & MCP stdio servers) that cannot be restarted by this CLI (#19 C4).
 */
async function detectStaleIdeHostedProcesses(opts, preBuildIds, newBuildIds) {
  const staleList = [];

  // 1. Check live-canvas bridge.json (/status) if live
  const lcBridgePath = path.join(opts.pluginDataDir, 'live-canvas', 'bridge.json');
  let lcLiveChecked = false;
  if (fs.existsSync(lcBridgePath)) {
    try {
      const bridge = JSON.parse(fs.readFileSync(lcBridgePath, 'utf8').replace(/^\uFEFF/, ''));
      const port = Number(bridge?.port || (bridge?.url ? new URL(bridge.url).port : 0));
      const token = bridge?.token || '';
      if (port > 0 && (await isPortListening(port))) {
        const st = await fetchJsonEndpoint(port, '/status', 'X-LC-Token', token, 1000);
        if (st.ok && st.body) {
          lcLiveChecked = true;
          const runningBuildId = st.body.buildId ?? null;
          if (runningBuildId !== newBuildIds['live-canvas']) {
            staleList.push({
              plugin: 'live-canvas',
              role: 'sidecar',
              reason: 'running_buildId_mismatch',
              runningBuildId,
              diskBuildId: newBuildIds['live-canvas'],
              endpoint: `http://127.0.0.1:${port}/status`,
            });
          }
        }
      }
    } catch {
      // ignore unreadable bridge.json
    }
  }

  // 2. Check other sidecars via sidecar.log listening ports (if sidecarDataDir exists)
  for (const spec of PLUGIN_SPECS) {
    const changed = preBuildIds[spec.id] !== newBuildIds[spec.id];
    if (spec.id === 'live-canvas' && lcLiveChecked) continue;

    if (spec.ideHostedRoles.includes('sidecar')) {
      const logPath = path.join(opts.sidecarDataDir, spec.id, 'canvas', 'logs', 'sidecar.log');
      let sidecarListeningPort = null;
      if (fs.existsSync(logPath)) {
        try {
          const text = fs.readFileSync(logPath, 'utf8');
          const matches = [...text.matchAll(/listening on 127\.0\.0\.1:(\d+)/g)];
          const lastPort = matches.length ? Number(matches[matches.length - 1][1]) : 0;
          if (lastPort > 0 && (await isPortListening(lastPort))) {
            sidecarListeningPort = lastPort;
          }
        } catch {
          // ignore
        }
      }
      if (sidecarListeningPort && changed) {
        staleList.push({
          plugin: spec.id,
          role: 'sidecar',
          reason: 'ide_hosted_sidecar_running_with_changed_buildId',
          runningBuildId: preBuildIds[spec.id] || 'dev',
          diskBuildId: newBuildIds[spec.id],
          endpoint: `http://127.0.0.1:${sidecarListeningPort}`,
        });
      }
    }

    if (spec.ideHostedRoles.includes('mcp') && changed) {
      staleList.push({
        plugin: spec.id,
        role: 'mcp_stdio',
        reason: 'ide_hosted_mcp_cannot_be_restarted_by_upgrade_script',
        runningBuildId: preBuildIds[spec.id] || 'dev',
        diskBuildId: newBuildIds[spec.id],
      });
    }
  }

  return staleList;
}

export function buildDryRunPlan(opts) {
  const agyBin = resolveAgyBinary();
  const settingsSnapshots = snapshotAllSettings(opts.appDataDir);
  const pluginSyncPlan = PLUGIN_SPECS.map((p) => {
    const src = path.join(opts.workspaceRoot, p.sourceDirName);
    const dst = path.join(opts.pluginsDir, p.id);
    const sourceExists = fs.existsSync(src);
    let previewBuildId = null;
    if (sourceExists) {
      try {
        previewBuildId = computeBuildInfo(src, { pluginId: p.id }).buildId;
      } catch {
        previewBuildId = null;
      }
    }
    const installedBuild = fs.existsSync(dst) ? readBuildInfo(dst) : { buildId: null, missing: true };
    return {
      id: p.id,
      sourceDir: src,
      sourceExists,
      targetDir: dst,
      targetExists: fs.existsSync(dst),
      previewBuildId,
      installedBuildId: installedBuild.buildId,
      changed: Boolean(previewBuildId && previewBuildId !== installedBuild.buildId),
      excludedDirs: [...EXCLUDED_DIRS],
    };
  });

  const requiredSourceBins = [
    path.join(opts.workspaceRoot, 'antigravity-desktop-pet', 'bin', 'desktop-pet.exe'),
    path.join(opts.workspaceRoot, 'antigravity-stage-fx', 'bin', 'stage-fx-overlay.exe'),
    path.join(opts.workspaceRoot, 'antigravity-computer-control', 'bin', 'cua-engine.exe'),
  ].map((b) => ({ path: b, exists: fs.existsSync(b) }));

  const launchPlan = LAUNCH_ORDER.map((l) => ({
    id: l.id,
    port: l.defaultPort,
    kind: l.kind,
    command:
      l.kind === 'native_exe'
        ? `${path.join(opts.pluginsDir, l.exeRelPath)} ${l.args.join(' ')}`
        : `${process.execPath} ${path.join(opts.pluginsDir, l.scriptRelPath)} ${l.args.join(' ')}`,
    workingDirectory: path.join(opts.pluginsDir, l.cwdRelPath),
    session1Mechanism: 'Windows Interactive ScheduledTask (Register -> Start -> Unregister)',
    healthEndpoints: l.healthPaths.map((hp) => `http://127.0.0.1:${l.defaultPort}${hp}`),
  }));

  const allSourcesOk = pluginSyncPlan.every((p) => p.sourceExists && Boolean(p.previewBuildId));
  const allBinsOk = requiredSourceBins.every((b) => b.exists);

  return {
    schemaVersion: '2.1.0',
    mode: 'dry-run',
    ok: allSourcesOk && allBinsOk,
    generatedAt: new Date().toISOString(),
    workspaceRoot: opts.workspaceRoot,
    pluginsDir: opts.pluginsDir,
    appDataDir: opts.appDataDir,
    agyBinary: agyBin,
    requiredSourceBins,
    exitCodeSemantics: {
      0: 'All standalone daemons upgraded & buildId verified; 0 stale IDE-hosted processes',
      3: 'Standalone daemons upgraded & buildId verified; IDE-hosted processes stale (请重载 IDE 窗口)',
      1: 'Upgrade failed (automatic rollback & daemon restart attempted)',
    },
    stages: [
      {
        stage: 1,
        name: 'snapshot_and_discover',
        description: 'Snapshot settings.json SHA-256, discover daemon ports/tokens via runtime.json, record installed buildIds',
        targets: settingsSnapshots,
      },
      {
        stage: 2,
        name: 'stage_buildinfo_and_validate',
        description: 'Stage 5 plugins to temp dir, write build-info.json, run agy plugin validate --strict BEFORE stopping daemons',
        commands: pluginSyncPlan.map((p) => `"${agyBin}" plugin validate "<staged>/${p.id}" --strict`),
      },
      {
        stage: 3,
        name: 'backup_installed_plugins',
        description: 'Backup existing installed plugins before overwrite/prune to enable atomic rollback',
        backupDir: opts.backupDir || '<os.tmpdir>/antigravity-upgrade-backups/<timestamp>',
      },
      {
        stage: 4,
        name: 'stop_reverse_dag_and_unlock',
        description: 'POST /api/shutdown in reverse DAG order (:19540 -> :19530 -> :19520) with runtime.json token + 401 retry, verify port & .exe unlock',
        order: STOP_ORDER.map((s) => ({
          id: s.id,
          defaultPort: s.defaultPort,
          endpoint: `http://127.0.0.1:<discovered-or-${s.defaultPort}>${s.shutdownPath}`,
          tokenHeader: s.tokenHeader,
        })),
      },
      {
        stage: 5,
        name: 'sync_and_prune_with_backup',
        description: 'Sync staged plugins (with build-info.json) into pluginsDir and prune stale files (backed up in Stage 3)',
        plugins: pluginSyncPlan,
      },
      {
        stage: 6,
        name: 'relaunch_session1_detached',
        description: 'Relaunch :19530, :19520, :19540 detached on Session 1 via interactive ScheduledTask',
        daemons: launchPlan,
      },
      {
        stage: 7,
        name: 'verify_buildid_health_settings_and_ide_stale',
        description: 'Verify 200 OK + runningBuildId === diskBuildId + settings.json SHA-256 + detect stale IDE-hosted processes (exit 0 or 3)',
        healthEndpoints: launchPlan.map((l) => l.healthEndpoints[0]),
        settingsTargets: Object.keys(settingsSnapshots),
      },
    ],
  };
}

function cleanupDisplacedDirBestEffort(displacedRoot) {
  try {
    if (!fs.existsSync(displacedRoot)) return;
    for (const ent of fs.readdirSync(displacedRoot, { withFileTypes: true })) {
      const p = path.join(displacedRoot, ent.name);
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        // Still held by an old process; will be cleaned on a future upgrade after IDE reload.
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

function displaceLockedExe(exePath, pluginsDir, stamp) {
  const displacedRoot = path.join(path.dirname(pluginsDir), '.upgrade-displaced');
  cleanupDisplacedDirBestEffort(displacedRoot);
  const displacedDir = path.join(displacedRoot, stamp);
  const displacedPath = path.join(displacedDir, path.basename(exePath));
  try {
    fs.mkdirSync(displacedDir, { recursive: true });
    fs.renameSync(exePath, displacedPath);
    return { displaced: true, from: exePath, to: displacedPath };
  } catch (err) {
    return { displaced: false, from: exePath, to: displacedPath, error: err.message };
  }
}

/**
 * Execute transaction-safe 7-stage upgrade.
 * Accepts optional `deps` hooks for deterministic isolated unit/behavioral testing without touching OS services.
 */
export async function runLiveUpgrade(opts, deps = {}) {
  const validatePluginFn =
    deps.validatePlugin ||
    ((agyBin, targetDir) => {
      const out = execFileSync(agyBin, ['plugin', 'validate', targetDir, '--strict'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 20000,
      });
      return { ok: true, output: out.trim() };
    });

  const stopTargetFn =
    deps.stopTarget ||
    (async (target) => {
      const rt = readRuntimeInfo(opts.appDataDir, target.appDataFolder, target.defaultPort);
      const listeningBefore = await isPortListening(rt.port);
      let shutdownResp;
      if (listeningBefore) {
        const res = await postShutdownWithRetry(target, opts.appDataDir);
        shutdownResp = res.resp;
      } else {
        shutdownResp = { reachable: false, status: null, ok: true, note: 'already_stopped' };
      }
      const unlock = await waitForPortAndExeUnlock(target, rt.port, opts.pluginsDir, opts.unlockTimeoutMs);
      return { port: rt.port, listeningBefore, tokenFound: Boolean(rt.token), shutdownResp, unlock };
    });

  const launchDaemonFn =
    deps.launchDaemon ||
    ((spec, pluginsDir) => launchOnSession1Interactive(spec, pluginsDir));

  const verifyDaemonFn =
    deps.verifyDaemon ||
    ((spec, expectedBuildId) => waitForHealthAndBuildId(spec, opts.appDataDir, expectedBuildId, opts.healthTimeoutMs));

  const detectIdeStaleFn =
    deps.detectIdeStale ||
    ((preBuildIds, newBuildIds) => detectStaleIdeHostedProcesses(opts, preBuildIds, newBuildIds));

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const syncPluginFn = deps.syncPlugin || ((stagedDir, dstDir) => syncDirectoryRecursive(stagedDir, dstDir));
  const checkCuaUnlockedFn =
    deps.checkCuaUnlocked ||
    ((srcCuaExe, installedCuaExe) => {
      const unchanged = filesIdentical(srcCuaExe, installedCuaExe);
      if (unchanged) {
        return { unlocked: true, unchangedSkip: true, displaced: null, exePath: installedCuaExe };
      }
      if (isFileWriteUnlocked(installedCuaExe)) {
        return { unlocked: true, unchangedSkip: false, displaced: null, exePath: installedCuaExe };
      }
      // On Windows, cua-engine.exe is an IDE-hosted MCP child process; rename-aside on the same
      // NTFS volume safely frees the target path without killing the IDE or polluting pluginsDir.
      const disp = displaceLockedExe(installedCuaExe, opts.pluginsDir, stamp);
      return {
        unlocked: disp.displaced,
        unchangedSkip: false,
        displaced: disp,
        exePath: installedCuaExe,
      };
    });

  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-upgrade-stage-'));
  const backupDir = opts.backupDir || path.join(os.tmpdir(), 'antigravity-upgrade-backups', stamp);

  const report = {
    schemaVersion: '2.1.0',
    mode: 'live',
    startedAt: new Date().toISOString(),
    workspaceRoot: opts.workspaceRoot,
    pluginsDir: opts.pluginsDir,
    appDataDir: opts.appDataDir,
    backupDir,
    stages: {},
    ideReloadRequired: [],
    reloadIdeRequired: false,
    rollback: { triggered: false, restoredPlugins: [], restartedDaemons: [], errors: [] },
    ok: false,
    exitCode: 1,
    errors: [],
  };

  const stoppedDaemonIds = [];
  const modifiedPluginIds = [];
  let backedUp = false;

  async function rollbackAndRestore(reason) {
    report.rollback.triggered = true;
    report.rollback.reason = reason;
    if (!opts.jsonOnly) {
      console.log(`[Rollback] Triggered due to: ${reason}`);
    }
    if (backedUp && modifiedPluginIds.length > 0) {
      for (const pid of modifiedPluginIds) {
        const bakSrc = path.join(backupDir, pid);
        const dst = path.join(opts.pluginsDir, pid);
        try {
          if (fs.existsSync(bakSrc)) {
            syncDirectoryRecursive(bakSrc, dst);
            report.rollback.restoredPlugins.push(pid);
          }
        } catch (err) {
          report.rollback.errors.push(`restore ${pid}: ${err.message}`);
        }
      }
    }
    // Relaunch daemons that were stopped during this upgrade in forward order
    const toRestart = LAUNCH_ORDER.filter((l) => stoppedDaemonIds.includes(l.id));
    for (const l of toRestart) {
      try {
        await launchDaemonFn(l, opts.pluginsDir);
        report.rollback.restartedDaemons.push(l.id);
      } catch (err) {
        report.rollback.errors.push(`restart ${l.id}: ${err.message}`);
      }
    }
  }

  try {
    // Stage 1: Snapshot settings.json SHA-256 & pre-upgrade installed buildIds
    const beforeSnapshots = snapshotAllSettings(opts.appDataDir);
    const preBuildIds = {};
    for (const p of PLUGIN_SPECS) {
      const dst = path.join(opts.pluginsDir, p.id);
      preBuildIds[p.id] = fs.existsSync(dst) ? readBuildInfo(dst).buildId : null;
    }
    report.stages.stage1_snapshot = { settings: beforeSnapshots, preBuildIds };
    if (!opts.jsonOnly) {
      console.log('[Stage 1/7] Snapshotted settings.json SHA-256 & pre-upgrade buildIds');
    }

    // Stage 2: Stage all 5 plugins, write build-info.json, and validate STRICT BEFORE stopping daemons!
    const agyBin = resolveAgyBinary();
    const stagedBuildIds = {};
    const validateResults = {};
    if (!opts.jsonOnly) console.log('[Stage 2/7] Staging 5 plugins, generating build-info.json & validating strict manifests...');
    for (const p of PLUGIN_SPECS) {
      const src = path.join(opts.workspaceRoot, p.sourceDirName);
      if (!fs.existsSync(src)) {
        report.errors.push(`Stage 2 failed: source repo missing: ${src}`);
        continue;
      }
      const stagedDir = path.join(stagingRoot, p.id);
      copyDirExcluding(src, stagedDir);
      const bi = writeBuildInfo(stagedDir, { pluginId: p.id });
      stagedBuildIds[p.id] = bi.buildId;

      try {
        const vRes = await validatePluginFn(agyBin, stagedDir, p.id);
        if (vRes && vRes.ok === false) {
          throw new Error(vRes.error || 'validation_failed');
        }
        validateResults[p.id] = { ok: true, buildId: bi.buildId, output: vRes?.output ?? 'PASS' };
        if (!opts.jsonOnly) console.log(`  - ${p.id}: PASS (buildId=${bi.buildId.slice(0, 12)})`);
      } catch (err) {
        const msg = String(err.stdout || '') + '\n' + String(err.stderr || err.message || err);
        validateResults[p.id] = { ok: false, buildId: bi.buildId, error: msg.trim() };
        report.errors.push(`Stage 2 failed: agy plugin validate --strict failed for ${p.id}: ${msg.trim()}`);
        if (!opts.jsonOnly) console.log(`  - ${p.id}: FAIL`);
      }
    }
    report.stages.stage2_stage_validate = { stagedBuildIds, validateResults };
    if (report.errors.length > 0) {
      // Zero production files touched and zero daemons stopped!
      report.finishedAt = new Date().toISOString();
      return report;
    }

    // Stage 3: Backup existing installed plugins BEFORE overwrite/prune
    const backupStats = {};
    fs.mkdirSync(backupDir, { recursive: true });
    if (!opts.jsonOnly) console.log(`[Stage 3/7] Backing up installed plugins to ${backupDir}...`);
    for (const p of PLUGIN_SPECS) {
      const dst = path.join(opts.pluginsDir, p.id);
      const bak = path.join(backupDir, p.id);
      backupStats[p.id] = copyDirExcluding(dst, bak);
    }
    backedUp = true;
    report.stages.stage3_backup = { backupDir, plugins: backupStats };

    // Stage 4: Reverse DAG stop (:19540 -> :19530 -> :19520) + port & .exe unlock
    const stopResults = {};
    const unlockResults = {};
    if (!opts.jsonOnly) console.log('[Stage 4/7] Stopping daemons in reverse DAG order (:19540 -> :19530 -> :19520)...');
    for (const target of STOP_ORDER) {
      const res = await stopTargetFn(target);
      stopResults[target.id] = {
        port: res.port,
        listeningBefore: res.listeningBefore,
        tokenFound: res.tokenFound,
        shutdownResp: res.shutdownResp,
      };
      unlockResults[target.id] = res.unlock;
      if (res.listeningBefore) {
        stoppedDaemonIds.push(target.id);
      }
      if (!opts.jsonOnly) {
        console.log(`  - ${target.id} (:${res.port}): listeningBefore=${res.listeningBefore} -> unlocked=${res.unlock.unlocked}`);
      }
      if (!res.unlock.unlocked) {
        report.errors.push(`Stage 4 failed: ${target.id} (:${res.port}) still locked (portUp=${res.unlock.portUp}, exeUnlocked=${res.unlock.exeUnlocked})`);
      }
    }

    const srcCuaExe = path.join(stagingRoot, 'computer-control', 'bin', 'cua-engine.exe');
    const instCuaExe = path.join(opts.pluginsDir, 'computer-control', 'bin', 'cua-engine.exe');
    const cuaUnlock = checkCuaUnlockedFn(srcCuaExe, instCuaExe);
    unlockResults['computer-control'] = cuaUnlock;
    if (cuaUnlock.displaced?.displaced) {
      if (!modifiedPluginIds.includes('computer-control')) {
        modifiedPluginIds.push('computer-control');
      }
      if (!opts.jsonOnly) {
        console.log(`  - computer-control: displaced running cua-engine.exe -> ${cuaUnlock.displaced.to} (IDE reload will switch to new binary)`);
      }
    }
    if (!cuaUnlock.unlocked) {
      report.errors.push(`Stage 4 failed: ${instCuaExe} changed and is write-locked`);
    }

    report.stages.stage4_stop_unlock = { stop: stopResults, unlock: unlockResults };
    if (report.errors.length > 0) {
      await rollbackAndRestore(report.errors[0]);
      report.finishedAt = new Date().toISOString();
      return report;
    }

    // Stage 5: Sync staged plugins (with build-info.json) into pluginsDir + prune stale files
    const syncResults = {};
    if (!opts.jsonOnly) console.log('[Stage 5/7] Syncing staged plugins + pruning stale files (backed up)...');
    try {
      for (const p of PLUGIN_SPECS) {
        const stagedDir = path.join(stagingRoot, p.id);
        const dst = path.join(opts.pluginsDir, p.id);
        modifiedPluginIds.push(p.id);
        const stats = await syncPluginFn(stagedDir, dst, p.id);
        syncResults[p.id] = { stagedDir, dst, buildId: stagedBuildIds[p.id], ...stats };
        if (!opts.jsonOnly) {
          console.log(
            `  - ${p.id}: copied=${stats.copied}, skipped=${stats.skippedIdentical}, prunedFiles=${stats.prunedFiles}, prunedDirs=${stats.prunedDirs}`
          );
        }
      }
    } catch (err) {
      report.errors.push(`Stage 5 failed: sync error: ${err.message}`);
      report.stages.stage5_sync = syncResults;
      await rollbackAndRestore(report.errors[0]);
      report.finishedAt = new Date().toISOString();
      return report;
    }
    report.stages.stage5_sync = syncResults;

    // Stage 6: Relaunch standalone daemons on Session 1
    const launchResults = {};
    if (!opts.jsonOnly) console.log('[Stage 6/7] Relaunching standalone daemons (:19530, :19520, :19540)...');
    for (const l of LAUNCH_ORDER) {
      try {
        const res = await launchDaemonFn(l, opts.pluginsDir);
        launchResults[l.id] = { ok: true, port: l.defaultPort, ...res };
        if (!opts.jsonOnly) console.log(`  - ${l.id} (:${l.defaultPort}): launched`);
      } catch (err) {
        const msg = String(err.stderr || err.message || err);
        launchResults[l.id] = { ok: false, port: l.defaultPort, error: msg.trim() };
        report.errors.push(`Stage 6 failed: could not launch ${l.id}: ${msg.trim()}`);
      }
    }
    report.stages.stage6_relaunch = launchResults;
    if (report.errors.length > 0) {
      await rollbackAndRestore(report.errors[0]);
      report.finishedAt = new Date().toISOString();
      return report;
    }

    // Stage 7: Verify 200 OK health, runningBuildId === diskBuildId, settings SHA-256 & IDE-hosted stale check
    const healthResults = {};
    if (!opts.jsonOnly) console.log('[Stage 7/7] Verifying health, running buildId === disk buildId & settings SHA-256...');
    for (const l of LAUNCH_ORDER) {
      const expectedBuildId = stagedBuildIds[l.id];
      const h = await verifyDaemonFn(l, expectedBuildId);
      healthResults[l.id] = h;
      if (!opts.jsonOnly) {
        console.log(
          `  - ${l.id} (:${h.port ?? l.defaultPort}): ok=${h.ok} buildIdMatched=${h.buildIdMatched} (running=${h.runningBuildId?.slice?.(0, 12) ?? h.runningBuildId})`
        );
      }
      if (!h.ok || !h.buildIdMatched) {
        report.errors.push(`Stage 7 failed: ${l.id} health/buildId check failed (${h.error || 'mismatch'})`);
      }
    }

    const afterSnapshots = snapshotAllSettings(opts.appDataDir);
    const settingsPreserved = {};
    for (const t of SETTINGS_TARGETS) {
      const before = beforeSnapshots[t.id];
      const after = afterSnapshots[t.id];
      const preserved = before.exists === after.exists && before.sha256 === after.sha256;
      settingsPreserved[t.id] = {
        preserved,
        beforeSha256: before.sha256,
        afterSha256: after.sha256,
      };
      if (!preserved) {
        report.errors.push(
          `Stage 7 failed: settings.json SHA-256 changed for ${t.id} (${before.sha256} -> ${after.sha256})`
        );
      }
    }

    if (report.errors.length > 0) {
      report.stages.stage7_verify = { health: healthResults, settingsPreserved };
      await rollbackAndRestore(report.errors[0]);
      report.finishedAt = new Date().toISOString();
      return report;
    }

    // Detect stale IDE-hosted processes (sidecars & MCP stdio servers) per #19 C4
    const ideReloadRequired = await detectIdeStaleFn(preBuildIds, stagedBuildIds);
    if (
      cuaUnlock?.displaced?.displaced &&
      !ideReloadRequired.some((x) => x.plugin === 'computer-control' && x.role === 'mcp_child_exe')
    ) {
      ideReloadRequired.push({
        plugin: 'computer-control',
        role: 'mcp_child_exe',
        reason: 'running_cua_engine_displaced_on_upgrade',
        diskBuildId: stagedBuildIds['computer-control'],
        displacedPath: cuaUnlock.displaced.to,
      });
    }
    report.ideReloadRequired = ideReloadRequired;
    report.reloadIdeRequired = ideReloadRequired.length > 0;
    report.stages.stage7_verify = {
      health: healthResults,
      settingsPreserved,
      ideReloadRequired,
    };

    report.ok = true;
    report.exitCode = ideReloadRequired.length > 0 ? 3 : 0;
    report.finishedAt = new Date().toISOString();
    return report;
  } finally {
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.dryRun) {
    const plan = buildDryRunPlan(opts);
    console.log(JSON.stringify(plan, null, 2));
    process.exit(plan.ok ? 0 : 1);
  }

  const report = await runLiveUpgrade(opts);
  if (opts.jsonOnly) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('================================================================================');
    const verdict = !report.ok
      ? 'FAIL (ROLLED BACK)'
      : report.reloadIdeRequired
        ? 'PASS (RELOAD IDE REQUIRED)'
        : 'PASS (ALL EFFECTIVE)';
    console.log(` GRACEFUL UPGRADE VERDICT: ${verdict} (exitCode=${report.exitCode}, errors=${report.errors.length})`);
    for (const e of report.errors) {
      console.log(`   [!] ${e}`);
    }
    if (report.reloadIdeRequired) {
      console.log('--------------------------------------------------------------------------------');
      console.log(' [!] 请重载 IDE 窗口（Reload Window），以使以下 IDE 托管进程加载新版本：');
      for (const item of report.ideReloadRequired) {
        console.log(
          `     - ${item.plugin} (${item.role}): running=${String(item.runningBuildId).slice(0, 12)} -> disk=${String(item.diskBuildId).slice(0, 12)} [${item.reason}]`
        );
      }
    }
    console.log('================================================================================');
  }
  process.exit(report.exitCode);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('[graceful-upgrade] Fatal error:', err?.stack || err?.message || err);
    process.exit(1);
  });
}
