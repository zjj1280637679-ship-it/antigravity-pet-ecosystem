import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(MODULE_DIR, "..");

function deepFreeze(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

let cachedDefaultSpecs = null;

export function loadSpecs(baseDir = REPO_ROOT) {
  const resolvedBase = path.resolve(baseDir);
  if (resolvedBase === REPO_ROOT && cachedDefaultSpecs) {
    return cachedDefaultSpecs;
  }
  const specsDir = path.join(resolvedBase, "specs");
  const bundle = deepFreeze({
    policy: readJson(path.join(specsDir, "policy-tiers.json")),
    actionFsm: readJson(path.join(specsDir, "action-lifecycle-fsm.json")),
    inputLatch: readJson(path.join(specsDir, "input-latch-fsm.json")),
    motion: readJson(path.join(specsDir, "motion-envelope.json")),
    yieldConvergence: readJson(path.join(specsDir, "yield-convergence.json")),
    kg: readJson(path.join(specsDir, "architecture-kg.json")),
  });
  if (resolvedBase === REPO_ROOT) {
    cachedDefaultSpecs = bundle;
  }
  return bundle;
}
