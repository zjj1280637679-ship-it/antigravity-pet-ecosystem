#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePluginDataDir } from '../server/host-runtime.mjs';
import { pruneCacheDir } from '../server/privacy-hygiene.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

export function cleanupLiveCanvasDataDir(dataDir, opts = {}) {
  const targetDir = dataDir ? path.resolve(dataDir) : resolvePluginDataDir(PLUGIN_ROOT);
  const cacheDir = path.join(targetDir, 'cache');
  const cacheReport = pruneCacheDir(cacheDir, opts);
  return {
    ok: true,
    dataDir: targetDir,
    cache: cacheReport,
  };
}

function parseCliArgs(argv) {
  const opts = { dataDir: '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--data-dir' && next) {
      opts.dataDir = next;
      i += 1;
    } else if (a === '--max-files' && next) {
      opts.maxFiles = Number(next);
      i += 1;
    } else if (a === '--max-bytes' && next) {
      opts.maxBytes = Number(next);
      i += 1;
    } else if (a === '--ttl-ms' && next) {
      opts.ttlMs = Number(next);
      i += 1;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    }
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const out = cleanupLiveCanvasDataDir(cli.dataDir, cli);
  console.log(JSON.stringify(out, null, 2));
}
