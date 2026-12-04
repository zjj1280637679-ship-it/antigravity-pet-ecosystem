#!/usr/bin/env node
/**
 * Fail-Closed Exclusion-Based Architecture Knowledge Graph & Three-Pillar Decoupling Auditor
 * for antigravity-desktop-pet (MM-05).
 */
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT, loadSpecs } from "../kernel/spec-loader.mjs";

const DEFAULT_EXCLUDE_DIRS = new Set(["target", "node_modules", ".git", "bin"]);
const DEFAULT_EXCLUDE_FILES = new Set();
const DEFAULT_EXTENSIONS = new Set([".rs", ".mjs", ".js", ".html", ".json"]);
const DEFAULT_REQUIRED_DIRS = [
  "native-host/src",
  "sidecars",
  "ui",
  "hooks",
  "server",
  "kernel",
  "specs",
];

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function layerForRelPath(relPosix) {
  if (relPosix.startsWith("specs/")) return "data";
  if (relPosix.startsWith("kernel/")) return "kernel";
  if (
    relPosix.startsWith("hooks/") ||
    relPosix.startsWith("server/") ||
    relPosix.startsWith("sidecars/") ||
    relPosix.startsWith("ui/")
  ) {
    return "transport";
  }
  if (relPosix.startsWith("native-host/src/")) return "native";
  return null;
}

function collectFilesRecursive(rootDir, excludeDirs, excludeFiles, extensions) {
  const collected = [];
  function walk(curDir) {
    const entries = fs.readdirSync(curDir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(curDir, ent.name);
      const relPosix = toPosix(path.relative(rootDir, full));
      if (ent.isDirectory()) {
        if (excludeDirs.has(ent.name) || excludeDirs.has(relPosix)) continue;
        walk(full);
      } else if (ent.isFile()) {
        if (excludeFiles.has(relPosix)) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!extensions.has(ext)) continue;
        collected.push({ full, relPosix, ext });
      }
    }
  }
  walk(rootDir);
  collected.sort((a, b) => a.relPosix.localeCompare(b.relPosix));
  return collected;
}

function extractRelativeImports(sourceText) {
  const specs = [];
  const patterns = [
    /(?:import|export)\s+[^'"]*?\s+from\s+["'](\.[^"']+)["']/g,
    /import\s*\(\s*["'](\.[^"']+)["']\s*\)/g,
  ];
  for (const rx of patterns) {
    let m;
    while ((m = rx.exec(sourceText)) !== null) {
      specs.push(m[1]);
    }
  }
  return specs;
}

export function runKgAudit(rootDir = PLUGIN_ROOT) {
  const specs = loadSpecs(rootDir);
  const kg = specs.kg;
  const policy = kg.scanPolicy || {};

  const excludeDirs = new Set(policy.excludeDirs || [...DEFAULT_EXCLUDE_DIRS]);
  const excludeFiles = new Set(policy.excludeFiles || [...DEFAULT_EXCLUDE_FILES]);
  const extensions = new Set(policy.extensions || [...DEFAULT_EXTENSIONS]);
  const requiredDirs = policy.requiredDirs || DEFAULT_REQUIRED_DIRS;
  const thresholds = {
    minScannedFiles: policy.failClosedThresholds?.minScannedFiles ?? 20,
    minRustFilesScanned: policy.failClosedThresholds?.minRustFilesScanned ?? 5,
    minSidecarFilesScanned: policy.failClosedThresholds?.minSidecarFilesScanned ?? 1,
  };

  const files = collectFilesRecursive(rootDir, excludeDirs, excludeFiles, extensions);
  const violations = [];
  const dirCounts = Object.fromEntries(requiredDirs.map((d) => [d, 0]));
  let rustFilesScanned = 0;
  let sidecarFilesScanned = 0;
  let layerEdgesChecked = 0;

  const rules = (kg.forbiddenImportPatterns || []).map((rule) => ({
    ...rule,
    rx: new RegExp(rule.pattern),
  }));
  const allowedLayerEdges = kg.allowedLayerEdges || {};

  for (const file of files) {
    if (file.ext === ".rs") rustFilesScanned += 1;
    if (file.relPosix.startsWith("sidecars/")) sidecarFilesScanned += 1;
    for (const dir of requiredDirs) {
      if (file.relPosix.startsWith(`${dir}/`)) {
        dirCounts[dir] += 1;
      }
    }

    const text = fs.readFileSync(file.full, "utf8");

    // 1. Enforce REDLINE-01..04 (skip specs/architecture-kg.json which defines the regex patterns itself)
    if (file.relPosix !== "specs/architecture-kg.json") {
      for (const rule of rules) {
        const kernelOnly =
          rule.scope === "kernel" ||
          (Array.isArray(rule.appliesToDirs) &&
            rule.appliesToDirs.length === 1 &&
            rule.appliesToDirs[0] === "kernel");
        if (kernelOnly && !file.relPosix.startsWith("kernel/")) continue;

        if (rule.rx.test(text)) {
          violations.push({
            redline: rule.id,
            file: file.relPosix,
            reason: rule.reason,
          });
        }
      }
    }

    // 2. Enforce allowedLayerEdges on JS/MJS relative imports
    const fromLayer = layerForRelPath(file.relPosix);
    if (fromLayer && (file.ext === ".mjs" || file.ext === ".js")) {
      const allowedTargets = allowedLayerEdges[fromLayer] || [];
      const imports = extractRelativeImports(text);
      for (const spec of imports) {
        const resolved = path.resolve(path.dirname(file.full), spec);
        const targetRel = toPosix(path.relative(rootDir, resolved));
        const toLayer = layerForRelPath(targetRel);
        if (!toLayer) continue;
        layerEdgesChecked += 1;
        if (!allowedTargets.includes(toLayer)) {
          violations.push({
            redline: "LAYER_EDGE_VIOLATION",
            file: file.relPosix,
            reason: `Disallowed layer import ${fromLayer} -> ${toLayer} (${spec} -> ${targetRel})`,
          });
        }
      }
    }

    // 3. Enforce native layer isolation (Rust must not reference JS runtime layers)
    if (fromLayer === "native" && file.ext === ".rs") {
      const allowedTargets = allowedLayerEdges.native || ["data", "native"];
      if (!allowedTargets.includes("transport") && /(?:sidecars\/|server\/|hooks\/|kernel\/)/.test(text)) {
        violations.push({
          redline: "LAYER_EDGE_VIOLATION",
          file: file.relPosix,
          reason: "Native Rust host must not depend on JS transport/kernel layers.",
        });
      }
    }
  }

  // 4. Fail-Closed coverage assertions
  const scannedFiles = files.length;
  if (scannedFiles < thresholds.minScannedFiles) {
    violations.push({
      redline: "FAIL_CLOSED_MIN_SCANNED_FILES",
      file: ".",
      reason: `Expected scannedFiles >= ${thresholds.minScannedFiles}, got ${scannedFiles}`,
    });
  }
  if (rustFilesScanned < thresholds.minRustFilesScanned) {
    violations.push({
      redline: "FAIL_CLOSED_MIN_RUST_FILES",
      file: "native-host/src",
      reason: `Expected rustFilesScanned >= ${thresholds.minRustFilesScanned}, got ${rustFilesScanned}`,
    });
  }
  if (sidecarFilesScanned < thresholds.minSidecarFilesScanned) {
    violations.push({
      redline: "FAIL_CLOSED_MIN_SIDECAR_FILES",
      file: "sidecars",
      reason: `Expected sidecarFilesScanned >= ${thresholds.minSidecarFilesScanned}, got ${sidecarFilesScanned}`,
    });
  }
  for (const dir of requiredDirs) {
    if ((dirCounts[dir] || 0) === 0) {
      violations.push({
        redline: "FAIL_CLOSED_EMPTY_REQUIRED_DIR",
        file: dir,
        reason: `Required directory '${dir}' scanned 0 files (fail-closed)`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    scanMode: "exclusion-recursive",
    scannedFiles,
    rustFilesScanned,
    sidecarFilesScanned,
    dirCounts,
    layerEdgesChecked,
    redlinesChecked: rules.map((r) => r.id),
    violations,
  };
}

if (process.argv[1]?.endsWith("kg-audit.mjs")) {
  const res = runKgAudit();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
