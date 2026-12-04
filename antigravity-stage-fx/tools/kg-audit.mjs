#!/usr/bin/env node
/**
 * Fail-Closed Architecture Knowledge Graph & Zero-Glue Redline Auditor for antigravity-stage-fx.
 * Enforces:
 * - MM-05 / PYF-05: Exclusion-based recursive scan across native-host/src (.rs), sidecars, ui, server, kernel, specs
 * - REDLINE-01: Zero glue / references to other plugins' pet/character or execution engines
 * - REDLINE-02: Zero OS input injection (SendInput / SetCursorPos / mouse_event / keybd_event)
 * - REDLINE-03: Pure kernel (no child_process / http / net)
 * - REDLINE-04: Privacy redline (no ToUnicode / ToAscii / GetKeyboardState / MapVirtualKey / vkCode / scanCode in Rust host)
 * - Layer dependency direction & DAG acyclicity
 * - Fail-Closed coverage assertions: scannedFiles >= 20, rustFilesScanned >= 5, sidecarFilesScanned >= 1
 */
import fs from "node:fs";
import path from "node:path";
import { loadSpecs, REPO_ROOT } from "../kernel/spec-loader.mjs";

const SCANNED_EXT_RE = /\.(rs|mjs|js|ts|html|json)$/i;
const DEFAULT_EXCLUDED_DIRS = new Set(["target", "node_modules", ".git", "bin"]);
const DEFAULT_EXCLUDED_FILES = new Set();
const DEFAULT_SCAN_ROOTS = ["native-host/src", "sidecars", "ui", "server", "kernel", "specs"];

function stripComments(source, ext = "") {
  if (ext === ".json") return source;
  if (ext === ".html") {
    return source.replace(/<!--[\s\S]*?-->/g, "");
  }
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function listFilesExclusionBased(rootDir, subDirRel, excludedDirs, excludedFiles) {
  const startAbs = path.join(rootDir, subDirRel);
  if (!fs.existsSync(startAbs)) return [];
  const results = [];
  const stack = [startAbs];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (excludedDirs.has(entry.name)) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        if (excludedFiles.has(rel)) continue;
        if (SCANNED_EXT_RE.test(entry.name)) {
          results.push({ full, rel, ext: path.extname(entry.name).toLowerCase() });
        }
      }
    }
  }
  return results;
}

function extractRelativeImports(source) {
  const imports = [];
  const re = /(?:import|export)\s+(?:[^'"]*from\s+)?['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    imports.push(m[1]);
  }
  return imports;
}

export function runKgAudit(rootDir = REPO_ROOT) {
  const specs = loadSpecs();
  const kg = specs.kg;
  const violations = [];

  const excludedDirs = new Set(kg.excludedDirs || [...DEFAULT_EXCLUDED_DIRS]);
  const excludedFiles = new Set(kg.excludedFiles || [...DEFAULT_EXCLUDED_FILES]);
  const scanRoots = Array.isArray(kg.scanRoots) && kg.scanRoots.length > 0 ? kg.scanRoots : DEFAULT_SCAN_ROOTS;

  const allScannedMap = new Map();
  for (const dirRel of scanRoots) {
    for (const item of listFilesExclusionBased(rootDir, dirRel, excludedDirs, excludedFiles)) {
      allScannedMap.set(item.rel, item);
    }
  }
  const allScanned = [...allScannedMap.values()].sort((a, b) => a.rel.localeCompare(b.rel));
  const rustFiles = allScanned.filter((f) => f.ext === ".rs");
  const sidecarFiles = allScanned.filter((f) => f.rel.startsWith("sidecars/") && /\.(mjs|js|ts)$/i.test(f.rel));

  // 1. Redline regex checks per directory across ALL scanned files (including .rs, .mjs, .html, .json)
  for (const rule of kg.forbiddenImportPatterns) {
    const regex = new RegExp(rule.pattern, "i");
    for (const dirRel of rule.appliesToDirs) {
      const normalizedDir = dirRel.replace(/\\/g, "/").replace(/\/+$/, "");
      const filesInDir = allScanned.filter(
        (f) => f.rel === normalizedDir || f.rel.startsWith(`${normalizedDir}/`),
      );
      for (const item of filesInDir) {
        // architecture-kg.json itself declares the forbidden pattern regexes; skip self-matching it
        if (item.rel === "specs/architecture-kg.json") continue;
        const raw = fs.readFileSync(item.full, "utf8");
        const codeOnly = stripComments(raw, item.ext);
        const match = codeOnly.match(regex);
        if (match) {
          violations.push({
            rule: rule.id,
            file: item.rel,
            match: match[0],
            reason: rule.reason,
          });
        }
      }
    }
  }

  // 2. Layer edge direction & JS import cycle detection
  const nodeByPath = new Map();
  for (const n of kg.nodes) {
    if (n.path) nodeByPath.set(n.path.replace(/\\/g, "/"), n);
  }

  const adj = new Map();
  for (const item of allScanned) {
    if (!/\.(mjs|js|ts)$/i.test(item.rel)) continue;
    if (!item.rel.startsWith("kernel/") && !item.rel.startsWith("server/") && !item.rel.startsWith("sidecars/")) {
      continue;
    }
    const srcNode = nodeByPath.get(item.rel);
    const codeOnly = stripComments(fs.readFileSync(item.full, "utf8"), item.ext);
    const imps = extractRelativeImports(codeOnly);
    const targets = [];

    for (const spec of imps) {
      const resolved = path.relative(rootDir, path.resolve(path.dirname(item.full), spec)).replace(/\\/g, "/");
      targets.push(resolved);
      const dstNode = nodeByPath.get(resolved);
      if (srcNode && dstNode) {
        const allowed = kg.allowedLayerEdges[srcNode.layer] || [];
        if (!allowed.includes(dstNode.layer)) {
          violations.push({
            rule: "KG-LAYER-DIRECTION",
            file: item.rel,
            target: resolved,
            reason: `Layer ${srcNode.layer} is not allowed to depend on ${dstNode.layer}`,
          });
        }
      }
    }
    adj.set(item.rel, targets);
  }

  // Cycle check via DFS
  const visiting = new Set();
  const visited = new Set();
  function dfs(u, stack) {
    visiting.add(u);
    for (const v of adj.get(u) || []) {
      if (visiting.has(v)) {
        violations.push({
          rule: "KG-DAG-ACYCLIC",
          file: u,
          cycle: [...stack, v],
          reason: "Circular dependency detected in module graph",
        });
      } else if (!visited.has(v) && adj.has(v)) {
        dfs(v, [...stack, v]);
      }
    }
    visiting.delete(u);
    visited.add(u);
  }
  for (const u of adj.keys()) {
    if (!visited.has(u)) dfs(u, [u]);
  }

  // 3. Fail-Closed Coverage Assertions (MM-05 / PYF-05)
  const minScannedFiles = Number(kg.failClosedThresholds?.minScannedFiles ?? 20);
  const minRustFiles = Number(kg.failClosedThresholds?.minRustFiles ?? 5);
  const minSidecarFiles = Number(kg.failClosedThresholds?.minSidecarFiles ?? 1);

  const scannedFiles = allScanned.length;
  const rustFilesScanned = rustFiles.length;
  const sidecarFilesScanned = sidecarFiles.length;

  if (scannedFiles < minScannedFiles) {
    violations.push({
      rule: "KG-FAIL-CLOSED-MIN_FILES",
      file: ".",
      reason: `Fail-Closed coverage failure: scannedFiles=${scannedFiles} < ${minScannedFiles}`,
    });
  }
  if (rustFilesScanned < minRustFiles) {
    violations.push({
      rule: "KG-FAIL-CLOSED-MIN_RUST",
      file: "native-host/src",
      reason: `Fail-Closed coverage failure: rustFilesScanned=${rustFilesScanned} < ${minRustFiles}`,
    });
  }
  if (sidecarFilesScanned < minSidecarFiles) {
    violations.push({
      rule: "KG-FAIL-CLOSED-MIN_SIDECAR",
      file: "sidecars",
      reason: `Fail-Closed coverage failure: sidecarFilesScanned=${sidecarFilesScanned} < ${minSidecarFiles}`,
    });
  }

  return {
    ok: violations.length === 0,
    scannedFiles,
    rustFilesScanned,
    sidecarFilesScanned,
    rustFiles: rustFiles.map((f) => f.rel),
    redlinesChecked: kg.forbiddenImportPatterns.map((r) => r.id),
    violations,
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("kg-audit.mjs")) {
  const report = runKgAudit();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}
