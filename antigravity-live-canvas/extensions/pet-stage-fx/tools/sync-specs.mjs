#!/usr/bin/env node
/**
 * Compiles extensions/pet-stage-fx/specs/*.json into a zero-latency, zero-dependency
 * browser+Node universal bundle (core/specs-bundle.js), or checks exact byte parity (--check).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');
const SPECS_DIR = path.join(EXT_ROOT, 'specs');
const OUT_FILE = path.join(EXT_ROOT, 'core', 'specs-bundle.js');

const SPEC_ENTRIES = [
  ['displayPolicy', 'display-policy.json'],
  ['companionFsm', 'companion-fsm.json'],
  ['perchGeometry', 'perch-geometry.json'],
  ['desktopFx', 'desktop-fx.json'],
  ['architectureKg', 'architecture-kg.json'],
];

export function loadCanonicalSpecs() {
  const specs = {};
  for (const [key, file] of SPEC_ENTRIES) {
    const full = path.join(SPECS_DIR, file);
    specs[key] = JSON.parse(fs.readFileSync(full, 'utf8'));
  }
  return specs;
}

export function renderSpecsBundleSource(specs) {
  const body = JSON.stringify(specs, null, 2);
  return (
    `// AUTO-GENERATED from extensions/pet-stage-fx/specs/*.json by tools/sync-specs.mjs.\n` +
    `// Do NOT edit manually; edit specs/*.json and run node extensions/pet-stage-fx/tools/sync-specs.mjs.\n` +
    `(() => {\n` +
    `  const SPECS = Object.freeze(${body});\n` +
    `  if (typeof window !== 'undefined') window.LiveCanvasPetSpecs = SPECS;\n` +
    `  if (typeof globalThis !== 'undefined') globalThis.LiveCanvasPetSpecs = SPECS;\n` +
    `})();\n`
  );
}

export function normalizeEol(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const checkOnly = process.argv.includes('--check');
  const specs = loadCanonicalSpecs();
  const rendered = renderSpecsBundleSource(specs);
  if (checkOnly) {
    const existing = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : '';
    if (normalizeEol(existing) !== normalizeEol(rendered)) {
      console.error('[sync-specs] core/specs-bundle.js is out of sync with specs/*.json');
      process.exit(1);
    }
    console.log('[sync-specs] OK: core/specs-bundle.js matches specs/*.json (LF-normalized).');
  } else {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, rendered, 'utf8');
    console.log(`[sync-specs] Wrote ${OUT_FILE} (${rendered.length} bytes) from ${SPEC_ENTRIES.length} JSON specs.`);
  }
}
