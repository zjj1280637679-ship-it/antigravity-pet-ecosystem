#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Build-ID Generator & Verifier (#19 C1)
 *
 * Computes deterministic SHA-256 `buildId` over sorted runtime files (relative POSIX path + raw bytes)
 * of any plugin directory, and writes/checks `<pluginDir>/build-info.json`:
 *   { "plugin": "<id>", "version": "<ver>", "buildId": "<sha256-hex>", "builtAt": "<iso8601>" }
 *
 * Excludes build/VCS/test/scratch artifacts and `build-info.json` itself so the digest is stable
 * across workspace and installed copies of identical runtime payloads.
 *
 * Usage:
 *   node tools/build-info.mjs --dir <pluginDir> [--plugin <id>] [--write] [--check] [--json]
 *   node tools/build-info.mjs --all --root <workspaceOrPluginsDir> [--write] [--check] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUILD_INFO_FILENAME = 'build-info.json';

export const DEFAULT_EXCLUDED_DIRS = new Set([
  'target',
  'node_modules',
  '.git',
  'materials',
  'tests',
  '.tmp',
  'tmp',
  'coverage',
  '.vscode',
  '__pycache__',
]);

export const DEFAULT_EXCLUDED_FILES = new Set([
  BUILD_INFO_FILENAME,
  '.DS_Store',
  'Thumbs.db',
]);

export const DEFAULT_PLUGIN_SPECS = [
  { id: 'live-canvas', workspaceDir: 'antigravity-live-canvas', installedDir: 'live-canvas' },
  { id: 'desktop-pet', workspaceDir: 'antigravity-desktop-pet', installedDir: 'desktop-pet' },
  { id: 'stage-fx', workspaceDir: 'antigravity-stage-fx', installedDir: 'stage-fx' },
  { id: 'pet-director', workspaceDir: 'antigravity-pet-director', installedDir: 'pet-director' },
  { id: 'computer-control', workspaceDir: 'antigravity-computer-control', installedDir: 'computer-control' },
];

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function readJsonSafe(absPath) {
  try {
    if (!fs.existsSync(absPath)) return null;
    const raw = fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function collectRuntimeFiles(pluginDir, excludeDirs = DEFAULT_EXCLUDED_DIRS, excludeFiles = DEFAULT_EXCLUDED_FILES) {
  const files = [];
  function walk(curDir) {
    const entries = fs.readdirSync(curDir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(curDir, ent.name);
      const relPosix = toPosix(path.relative(pluginDir, full));
      if (ent.isDirectory()) {
        if (excludeDirs.has(ent.name) || excludeDirs.has(relPosix)) continue;
        walk(full);
      } else if (ent.isFile()) {
        if (excludeFiles.has(ent.name) || excludeFiles.has(relPosix)) continue;
        if (ent.name.endsWith('.log') || ent.name.endsWith('.tmp')) continue;
        files.push({ full, relPosix });
      }
    }
  }
  walk(pluginDir);
  files.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));
  return files;
}

/**
 * Compute deterministic `{ plugin, version, buildId, builtAt }` for a plugin directory.
 * Does NOT write to disk.
 */
export function computeBuildInfo(pluginDir, options = {}) {
  const absDir = path.resolve(pluginDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Plugin directory does not exist: ${absDir}`);
  }

  const pluginJson = readJsonSafe(path.join(absDir, 'plugin.json'));
  const pkgJson = readJsonSafe(path.join(absDir, 'package.json'));
  const plugin =
    options.pluginId ||
    (typeof pluginJson?.name === 'string' && pluginJson.name.trim()) ||
    path.basename(absDir);
  const version =
    options.version ||
    (typeof pluginJson?.version === 'string' && pluginJson.version.trim()) ||
    (typeof pkgJson?.version === 'string' && pkgJson.version.trim()) ||
    '0.0.0';

  const files = collectRuntimeFiles(
    absDir,
    options.excludeDirs || DEFAULT_EXCLUDED_DIRS,
    options.excludeFiles || DEFAULT_EXCLUDED_FILES
  );

  const hash = crypto.createHash('sha256');
  for (const f of files) {
    const content = fs.readFileSync(f.full);
    hash.update(f.relPosix, 'utf8');
    hash.update('\0', 'utf8');
    hash.update(String(content.length), 'utf8');
    hash.update('\0', 'utf8');
    hash.update(content);
    hash.update('\n', 'utf8');
  }

  const buildId = hash.digest('hex');
  const builtAt = options.builtAt || new Date().toISOString();

  return {
    plugin,
    version,
    buildId,
    builtAt,
    fileCount: files.length,
  };
}

/**
 * Atomically write UTF-8 no-BOM `build-info.json` inside `pluginDir`.
 */
export function writeBuildInfo(pluginDir, options = {}) {
  const absDir = path.resolve(pluginDir);
  const info = computeBuildInfo(absDir, options);
  const payload = {
    plugin: info.plugin,
    version: info.version,
    buildId: info.buildId,
    builtAt: info.builtAt,
  };
  const targetPath = path.join(absDir, BUILD_INFO_FILENAME);
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8' });
  fs.renameSync(tmpPath, targetPath);
  return { ...payload, fileCount: info.fileCount, path: targetPath };
}

/**
 * Read `<pluginDir>/build-info.json`; if missing or unreadable, returns `{ buildId: "dev", missing: true }` per #19 C1.
 */
export function readBuildInfo(pluginDir) {
  const absDir = path.resolve(pluginDir);
  const targetPath = path.join(absDir, BUILD_INFO_FILENAME);
  const parsed = readJsonSafe(targetPath);
  if (!parsed || typeof parsed.buildId !== 'string' || !parsed.buildId.trim()) {
    return {
      plugin: path.basename(absDir),
      version: null,
      buildId: 'dev',
      builtAt: null,
      missing: true,
      path: targetPath,
    };
  }
  return {
    plugin: parsed.plugin || path.basename(absDir),
    version: parsed.version || null,
    buildId: parsed.buildId.trim(),
    builtAt: parsed.builtAt || null,
    missing: false,
    path: targetPath,
  };
}

/**
 * Check whether `<pluginDir>/build-info.json` exists and its `buildId` matches current runtime files.
 */
export function checkBuildInfo(pluginDir, options = {}) {
  const computed = computeBuildInfo(pluginDir, options);
  const onDisk = readBuildInfo(pluginDir);
  const matches = !onDisk.missing && onDisk.buildId === computed.buildId;
  return {
    ok: matches,
    plugin: computed.plugin,
    version: computed.version,
    computedBuildId: computed.buildId,
    diskBuildId: onDisk.buildId,
    diskMissing: onDisk.missing,
    fileCount: computed.fileCount,
  };
}

function parseCli(argv) {
  const opts = {
    dir: null,
    root: null,
    pluginId: null,
    all: false,
    write: false,
    check: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && argv[i + 1]) opts.dir = path.resolve(argv[++i]);
    else if (a === '--root' && argv[i + 1]) opts.root = path.resolve(argv[++i]);
    else if (a === '--plugin' && argv[i + 1]) opts.pluginId = argv[++i];
    else if (a === '--all') opts.all = true;
    else if (a === '--write') opts.write = true;
    else if (a === '--check') opts.check = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  const targets = [];

  if (opts.all) {
    const root = opts.root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    for (const spec of DEFAULT_PLUGIN_SPECS) {
      const wsCandidate = path.join(root, spec.workspaceDir);
      const instCandidate = path.join(root, spec.installedDir);
      const chosen = fs.existsSync(wsCandidate) ? wsCandidate : instCandidate;
      if (fs.existsSync(chosen)) {
        targets.push({ dir: chosen, pluginId: spec.id });
      }
    }
    if (targets.length === 0) {
      console.error(`[build-info] No plugin directories found under ${root}`);
      process.exit(1);
    }
  } else if (opts.dir) {
    targets.push({ dir: opts.dir, pluginId: opts.pluginId });
  } else {
    console.error('Usage: node tools/build-info.mjs (--dir <pluginDir> | --all --root <dir>) [--write] [--check] [--json]');
    process.exit(1);
  }

  const results = [];
  let allOk = true;
  for (const t of targets) {
    if (opts.write) {
      const res = writeBuildInfo(t.dir, { pluginId: t.pluginId });
      results.push({ ok: true, action: 'write', ...res });
    } else if (opts.check) {
      const res = checkBuildInfo(t.dir, { pluginId: t.pluginId });
      if (!res.ok) allOk = false;
      results.push({ action: 'check', ...res });
    } else {
      const res = computeBuildInfo(t.dir, { pluginId: t.pluginId });
      results.push({ ok: true, action: 'compute', ...res });
    }
  }

  if (opts.json || targets.length > 0) {
    console.log(JSON.stringify(targets.length === 1 ? results[0] : { ok: allOk, results }, null, 2));
  }
  process.exit(allOk ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
