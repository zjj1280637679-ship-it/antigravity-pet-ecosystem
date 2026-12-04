import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(MODULE_DIR, "..");

function deepFreeze(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const k of Object.keys(obj)) deepFreeze(obj[k]);
  return obj;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

let cached = null;

export function readBuildInfo(baseDir = REPO_ROOT) {
  const buildInfoPath = path.join(path.resolve(baseDir), "build-info.json");
  try {
    const stat = fs.statSync(buildInfoPath);
    const raw = fs.readFileSync(buildInfoPath, "utf8").replace(/^\uFEFF/, "").trim();
    const parsed = raw ? JSON.parse(raw) : {};
    const buildId = typeof parsed?.buildId === "string" && parsed.buildId.trim() ? parsed.buildId.trim() : "dev";
    return {
      path: buildInfoPath,
      exists: true,
      mtimeMs: stat.mtimeMs,
      plugin: typeof parsed?.plugin === "string" ? parsed.plugin : "stage-fx",
      version: typeof parsed?.version === "string" ? parsed.version : "",
      buildId,
      builtAt: typeof parsed?.builtAt === "string" ? parsed.builtAt : "",
    };
  } catch {
    return {
      path: buildInfoPath,
      exists: false,
      mtimeMs: 0,
      plugin: "stage-fx",
      version: "",
      buildId: "dev",
      builtAt: "",
    };
  }
}

export function loadSpecs(baseDir = REPO_ROOT) {
  const resolved = path.resolve(baseDir);
  if (resolved === REPO_ROOT && cached) return cached;
  const dir = path.join(resolved, "specs");
  const bundle = deepFreeze({
    fsm: readJson(path.join(dir, "stage-fx-fsm.json")),
    skins: readJson(path.join(dir, "skins-catalog.json")),
    choreography: readJson(path.join(dir, "fx-choreography.json")),
    kinematics: readJson(path.join(dir, "chasing-kinematics.json")),
    kg: readJson(path.join(dir, "architecture-kg.json")),
  });
  if (resolved === REPO_ROOT) cached = bundle;
  return bundle;
}
