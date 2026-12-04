#!/usr/bin/env node
/**
 * Architecture Knowledge Graph & Red-Line Decoupling Auditor.
 * Reads specs/architecture-kg.json and verifies:
 * 1. Zero forbidden cross-layer / GUI-coupling patterns (REDLINE-01..04).
 * 2. Allowed layer dependency directions only.
 * 3. Acyclic JS ES-module import DAG.
 */

import fs from "node:fs";
import path from "node:path";
import { loadSpecs, REPO_ROOT } from "../kernel/spec-loader.mjs";

const specs = loadSpecs();
const kg = specs.kg;
const violations = [];
const scannedFiles = [];

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "target" || ent.name === "node_modules" || ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(full));
    else if (/\.(mjs|js|rs)$/.test(ent.name)) out.push(full);
  }
  return out;
}

function relUnix(filePath) {
  return path.relative(REPO_ROOT, filePath).replace(/\\/g, "/");
}

function layerOf(relPath) {
  for (const node of kg.nodes) {
    if (node.path && node.path === relPath) return node.layer;
  }
  if (relPath.startsWith("kernel/")) return "kernel";
  if (relPath.startsWith("server/telemetry")) return "optional";
  if (relPath.startsWith("server/")) return "transport";
  if (relPath.startsWith("daemon-rs/")) return "native";
  if (relPath.startsWith("specs/")) return "data";
  return "tooling";
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

// 1. Scan red-line patterns across governed directories (code only, comments stripped)
for (const rule of kg.forbiddenImportPatterns) {
  const regex = new RegExp(rule.pattern, "i");
  for (const dirName of rule.appliesToDirs) {
    const files = walk(path.join(REPO_ROOT, dirName));
    for (const f of files) {
      const rel = relUnix(f);
      if (!scannedFiles.includes(rel)) scannedFiles.push(rel);
      const src = stripComments(fs.readFileSync(f, "utf8"));
      if (regex.test(src)) {
        violations.push({
          ruleId: rule.id,
          file: rel,
          reason: rule.reason,
        });
      }
    }
  }
}

// 2. Build JS import DAG & verify allowedLayerEdges + acyclicity
const jsFiles = [...walk(path.join(REPO_ROOT, "kernel")), ...walk(path.join(REPO_ROOT, "server"))];
const adj = new Map();
const importRe = /^\s*import\s+(?:[^'"]+from\s+)?["']([^"']+)["']/gm;

for (const f of jsFiles) {
  const rel = relUnix(f);
  const srcLayer = layerOf(rel);
  const src = fs.readFileSync(f, "utf8");
  const edges = [];
  let m;
  while ((m = importRe.exec(src)) !== null) {
    const spec = m[1];
    if (!spec.startsWith(".")) continue;
    const resolved = relUnix(path.resolve(path.dirname(f), spec));
    edges.push(resolved);
    const dstLayer = layerOf(resolved);
    const allowed = kg.allowedLayerEdges[srcLayer];
    if (allowed && !allowed.includes(dstLayer)) {
      violations.push({
        ruleId: "KG-LAYER-VIOLATION",
        file: rel,
        target: resolved,
        reason: `层间依赖违规：${srcLayer} 不允许依赖 ${dstLayer}`,
      });
    }
  }
  adj.set(rel, edges);
}

// Cycle detection via 3-color DFS
const color = new Map(); // 0=unvisited, 1=visiting, 2=done
function dfs(u, stack) {
  color.set(u, 1);
  for (const v of adj.get(u) || []) {
    const c = color.get(v) || 0;
    if (c === 1) {
      violations.push({
        ruleId: "KG-CYCLE-DETECTED",
        cycle: [...stack.slice(stack.indexOf(v)), v],
        reason: "检测到模块循环依赖",
      });
    } else if (c === 0 && adj.has(v)) {
      dfs(v, [...stack, v]);
    }
  }
  color.set(u, 2);
}

for (const node of adj.keys()) {
  if (!color.get(node)) dfs(node, [node]);
}

const rustFilesScanned = scannedFiles.filter((f) => f.endsWith(".rs")).length;

// Fail-Closed minimum scan coverage assertions
if (scannedFiles.length < 10) {
  violations.push({
    ruleId: "KG-FAIL-CLOSED-MIN-FILES",
    reason: `Fail-closed coverage guard: scannedFiles (${scannedFiles.length}) < 10`,
  });
}
if (rustFilesScanned < 3) {
  violations.push({
    ruleId: "KG-FAIL-CLOSED-MIN-RUST",
    reason: `Fail-closed coverage guard: rustFilesScanned (${rustFilesScanned}) < 3`,
  });
}

const report = {
  ok: violations.length === 0,
  scannedFilesCount: scannedFiles.length,
  rustFilesScanned,
  jsGraphNodes: adj.size,
  redlinesChecked: kg.forbiddenImportPatterns.length,
  violations,
};

console.log(JSON.stringify(report, null, 2));
if (!report.ok) {
  process.exit(1);
}
