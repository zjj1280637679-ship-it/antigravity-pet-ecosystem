import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");

const EXCLUDED_DIRS = new Set(["node_modules", ".git", "tmp", ".tmp", "dist", "coverage"]);
const SCAN_EXTS = new Set([".mjs", ".js", ".cjs", ".ts", ".html", ".json"]);
const CODE_EXTS = new Set([".mjs", ".js", ".cjs", ".ts", ".html"]);

const violations = [];
let scannedFiles = 0;
let codeFilesScanned = 0;
let serverFilesScanned = 0;
let kernelFilesScanned = 0;
let sidecarFilesScanned = 0;
let uiFilesScanned = 0;
let jsonFilesValidated = 0;

function addViolation(redlineId, filePath, message) {
  const rel = relative(ROOT_DIR, filePath).replaceAll("\\", "/");
  violations.push(`[${redlineId}] ${rel}: ${message}`);
}

function walkFiles(dir, results = []) {
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIRS.has(entry)) {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, results);
    } else {
      results.push(full);
    }
  }
  return results;
}

/**
 * Extract a named function body (balanced braces) from JS source for targeted lease-path auditing.
 */
function extractFunctionBody(source, fnName) {
  const pattern = new RegExp(`(?:async\\s+)?function\\s+${fnName}\\s*\\(`);
  const match = pattern.exec(source);
  if (!match) return null;
  let idx = match.index + match[0].length;
  let parenDepth = 1;
  while (idx < source.length && parenDepth > 0) {
    if (source[idx] === "(") parenDepth += 1;
    else if (source[idx] === ")") parenDepth -= 1;
    idx += 1;
  }
  while (idx < source.length && source[idx] !== "{") {
    idx += 1;
  }
  if (idx >= source.length) return null;
  let braceDepth = 1;
  idx += 1;
  while (idx < source.length && braceDepth > 0) {
    if (source[idx] === "{") braceDepth += 1;
    else if (source[idx] === "}") braceDepth -= 1;
    idx += 1;
  }
  return source.slice(match.index, idx);
}

const allFiles = walkFiles(ROOT_DIR);

// 1. Validate all JSON files: UTF-8 without BOM + valid JSON
for (const filePath of allFiles) {
  if (extname(filePath).toLowerCase() !== ".json") {
    continue;
  }
  const raw = readFileSync(filePath);
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    addViolation("UTF8-NO-BOM", filePath, "UTF-8 BOM detected");
    continue;
  }
  try {
    JSON.parse(raw.toString("utf8"));
    jsonFilesValidated += 1;
    scannedFiles += 1;
  } catch (err) {
    addViolation("JSON-SYNTAX", filePath, `Invalid JSON: ${err.message}`);
  }
}

// 2. Load specs for redline & contract checks
const kgPath = join(ROOT_DIR, "specs", "architecture-kg.json");
const fsmPath = join(ROOT_DIR, "specs", "director-fsm.json");
const endpointsPath = join(ROOT_DIR, "specs", "surface-endpoints.json");
const wireContractPath = join(ROOT_DIR, "specs", "wire-contract.json");
const pkgPath = join(ROOT_DIR, "package.json");

const kg = JSON.parse(readFileSync(kgPath, "utf8"));
const fsmSpec = JSON.parse(readFileSync(fsmPath, "utf8"));
const endpointsSpec = JSON.parse(readFileSync(endpointsPath, "utf8"));
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));

const attentionChannelsPath = join(ROOT_DIR, "specs", "attention-channels.json");
if (!existsSync(wireContractPath)) {
  addViolation("MM-01-CONTRACT", wireContractPath, "Missing specs/wire-contract.json");
}
if (!existsSync(attentionChannelsPath)) {
  addViolation("MM-01-CONTRACT", attentionChannelsPath, "Missing specs/attention-channels.json");
} else {
  const ac = JSON.parse(readFileSync(attentionChannelsPath, "utf8"));
  if (ac?.yieldPolicies?.desktop?.onPreempt?.AMBIENT_MAY_DUCK !== "coexist") {
    addViolation("DIR-REDLINE-04", attentionChannelsPath, "desktop.onPreempt.AMBIENT_MAY_DUCK must default to 'coexist'");
  }
  if (ac?.yieldPolicies?.canvas?.onPreempt?.TRANSIENT_EXCLUSIVE !== "coexist") {
    addViolation("DIR-REDLINE-04", attentionChannelsPath, "canvas.onPreempt.TRANSIENT_EXCLUSIVE must default to 'coexist'");
  }
}
if (endpointsSpec?.director?.endpoints?.events !== "/api/events") {
  addViolation("MM-01-CONTRACT", endpointsPath, "Director SSE endpoint '/api/events' must be declared (v3-C)");
}
const directorNode = (kg.nodes || []).find((n) => n.id === "pet-director");
if (Array.isArray(directorNode?.owns) && directorNode.owns.includes("daemon/")) {
  addViolation("MM-05-SCOPE", kgPath, "Ghost directory 'daemon/' must not appear in architecture-kg.json owns[]");
}

const forbiddenPillars = kg.redlines.find((r) => r.id === "DIR-REDLINE-01")?.forbiddenTargets ?? [
  "antigravity-live-canvas",
  "antigravity-desktop-pet",
  "antigravity-stage-fx"
];
const forbiddenOsTokens = kg.redlines.find((r) => r.id === "DIR-REDLINE-02")?.forbiddenTokens ?? [
  "SendInput",
  "SetWindowsHookEx",
  "GetAsyncKeyState",
  "keybd_event",
  "mouse_event",
  "koffi",
  "ffi-napi",
  "robotjs",
  "nut-js"
];

// Check zero external dependencies in package.json
const depCount = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length;
if (depCount > 0) {
  addViolation("DIR-REDLINE-02", pkgPath, `Expected 0 npm dependencies, found ${depCount}`);
}

// DIR-REDLINE-04: Negative-liberty default check
if (fsmSpec.defaultConfig?.rosterSyncPolicy !== "independent") {
  addViolation("DIR-REDLINE-04", fsmPath, "defaultConfig.rosterSyncPolicy must be 'independent'");
}
if (fsmSpec.defaultConfig?.canvasOpenDesktopPolicy !== "keep_both") {
  addViolation("DIR-REDLINE-04", fsmPath, "defaultConfig.canvasOpenDesktopPolicy must be 'keep_both'");
}

// 3. Exclusion-based recursive static scan across kernel/, server/, sidecars/, ui/, tools/, tests/
const SELF_PATH = resolve(fileURLToPath(import.meta.url));

for (const filePath of allFiles) {
  const ext = extname(filePath).toLowerCase();
  if (!CODE_EXTS.has(ext)) {
    continue;
  }
  const rel = relative(ROOT_DIR, filePath).replaceAll("\\", "/");
  scannedFiles += 1;
  codeFilesScanned += 1;
  if (rel.startsWith("server/")) serverFilesScanned += 1;
  if (rel.startsWith("kernel/")) kernelFilesScanned += 1;
  if (rel.startsWith("sidecars/")) sidecarFilesScanned += 1;
  if (rel.startsWith("ui/")) uiFilesScanned += 1;

  if (resolve(filePath) === SELF_PATH) {
    continue;
  }

  const text = readFileSync(filePath, "utf8");

  // DIR-REDLINE-01: Zero imports or file access to Pillars 1-3
  for (const pillar of forbiddenPillars) {
    if (text.includes(pillar)) {
      addViolation("DIR-REDLINE-01", filePath, `Forbidden reference to pillar repository '${pillar}'`);
    }
  }

  // DIR-REDLINE-02: Zero OS input injection / Win32 FFI / keylogging
  for (const token of forbiddenOsTokens) {
    const pattern = new RegExp(`\\b${token.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`);
    if (pattern.test(text)) {
      addViolation("DIR-REDLINE-02", filePath, `Forbidden OS/FFI token '${token}'`);
    }
  }

  // DIR-REDLINE-03: Zero persist: true inside kernel/
  if (rel.startsWith("kernel/") && /persist\s*:\s*true\b/.test(text)) {
    addViolation("DIR-REDLINE-03", filePath, "Forbidden 'persist: true' found in kernel/ lease/FSM code");
  }
}

// DIR-REDLINE-03: Targeted lease-path enforcement inside server/director-daemon.mjs & kernel/lease-ledger.mjs
const ledgerPath = join(ROOT_DIR, "kernel", "lease-ledger.mjs");
const ledgerText = readFileSync(ledgerPath, "utf8");
if (!/persist\s*:\s*false/.test(ledgerText)) {
  addViolation("DIR-REDLINE-03", ledgerPath, "lease-ledger.mjs must explicitly enforce persist: false");
}

const daemonPath = join(ROOT_DIR, "server", "director-daemon.mjs");
const daemonText = readFileSync(daemonPath, "utf8");
const leasePathFunctions = [
  "executeEffects",
  "runLeaseMaintenance",
  "releaseAllLeasesNow",
  "startRehearseRelay",
  "shutdownCleanly"
];
for (const fnName of leasePathFunctions) {
  const body = extractFunctionBody(daemonText, fnName);
  if (!body) {
    addViolation("DIR-REDLINE-03", daemonPath, `Expected lease-path function '${fnName}' not found in server/director-daemon.mjs`);
    continue;
  }
  if (/persist\s*:\s*true\b/.test(body)) {
    addViolation("DIR-REDLINE-03", daemonPath, `Forbidden 'persist: true' found in lease-path function '${fnName}'`);
  }
}
const executeEffectsBody = extractFunctionBody(daemonText, "executeEffects");
if (!executeEffectsBody || !/persist\s*:\s*false/.test(executeEffectsBody)) {
  addViolation("DIR-REDLINE-03", daemonPath, "executeEffects() in server/director-daemon.mjs must explicitly enforce persist: false");
}

// 4. Fail-Closed Coverage Assertions (MM-05)
if (scannedFiles < 10) {
  addViolation("MM-05-FAIL-CLOSED", ROOT_DIR, `Coverage too low: scannedFiles=${scannedFiles} (expected >= 10)`);
}
if (serverFilesScanned < 4) {
  addViolation("MM-05-FAIL-CLOSED", join(ROOT_DIR, "server"), `Server coverage too low: serverFilesScanned=${serverFilesScanned} (expected >= 4)`);
}
if (kernelFilesScanned < 3) {
  addViolation("MM-05-FAIL-CLOSED", join(ROOT_DIR, "kernel"), `Kernel coverage too low: kernelFilesScanned=${kernelFilesScanned} (expected >= 3)`);
}
if (sidecarFilesScanned < 1) {
  addViolation("MM-05-FAIL-CLOSED", join(ROOT_DIR, "sidecars"), `Sidecar coverage too low: sidecarFilesScanned=${sidecarFilesScanned} (expected >= 1)`);
}
if (uiFilesScanned < 1) {
  addViolation("MM-05-FAIL-CLOSED", join(ROOT_DIR, "ui"), `UI coverage too low: uiFilesScanned=${uiFilesScanned} (expected >= 1)`);
}

console.log("=== Pet Director Static KG & Redline Audit ===");
console.log(`Total files scanned  : ${scannedFiles} (code/UI=${codeFilesScanned}, server=${serverFilesScanned}, kernel=${kernelFilesScanned}, sidecars=${sidecarFilesScanned}, ui=${uiFilesScanned})`);
console.log(`JSON specs validated : ${jsonFilesValidated} (UTF-8 no BOM)`);
console.log(`Redlines enforced    : DIR-REDLINE-01..04 + MM-05 Fail-Closed`);
console.log(`Violations           : ${violations.length}`);

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`  FAIL: ${v}`);
  }
  process.exit(1);
}
console.log("PASS: 0 violations.");
