#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Cross-Repo Read-Only Contract Gate (v2.0.0)
 *
 * Strictly READ-ONLY across all 5 plugin repositories under workspace root.
 * Executes 10 Cross-Repo Contract Parity Checks (CG-01 .. CG-10):
 *   CG-01: All 5 specs/wire-contract.json exist, UTF-8 no BOM, valid JSON, + UI/Sidecar route parity
 *   CG-02: 100% identical 5 Art Classes x 22 Objects + 14 Legacy Aliases across 4 pillars
 *   CG-03: All 6 pet-director scene presets enums are 100% subsets of desktop-pet & stage-fx allowedEnums
 *   CG-04: pet-director expectedUpstreamFixtures.stageStatusGolden matches stage-fx Rust statusGoldenSnapshot
 *   CG-05: computer-control 100% of daemon.request("<method>") calls exist in daemon-rs/src/main.rs & wire-contract.json
 *   CG-06: desktop-pet activity-hook.mjs supports real Antigravity camelCase hookEventName / toolCall.name (matching live-canvas)
 *   CG-07: All 4 kg-audit.mjs exit 0 AND pass Fail-Closed coverage (.rs in 3 Rust repos, server/ in pet-director)
 *   CG-08: Zero-Trust Loopback Baseline (0 ACAO:* across 4 HTTP servers + securityBaseline.corsWildcard===false)
 *   CG-09: Unified Lifecycle & Upgrade Protocol (shutdownEndpoint "/api/shutdown", stage-fx global mutex, graceful-upgrade --dry-run)
 *   CG-10: Visual QA & Zero-Busy-Wait Gate (visual-qa-gate.mjs exit 0, 0 while(Date.now in capture.mjs, dead .cs removed)
 *
 * Writes: ecosystem-governance/contract-gate-report.json (UTF-8 no BOM)
 * Exit 0 ONLY on 10/10 PASS; exit 1 on any failure.
 * Zero external npm dependencies; Node.js >= 20 ESM.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripCommentsLexical } from './tools/lexical-strip.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GOVERNANCE_DIR = __dirname;
const WORKSPACE_ROOT = path.resolve(GOVERNANCE_DIR, '..');
const REPORT_PATH = path.join(GOVERNANCE_DIR, 'contract-gate-report.json');

const PLUGINS = [
  { id: 'live-canvas', dir: 'antigravity-live-canvas', owner: 'p1-cua-lc' },
  { id: 'desktop-pet', dir: 'antigravity-desktop-pet', owner: 'p1-desktop-pet' },
  { id: 'stage-fx', dir: 'antigravity-stage-fx', owner: 'p1-stage-fx' },
  { id: 'pet-director', dir: 'antigravity-pet-director', owner: 'p1-pet-director' },
  { id: 'computer-control', dir: 'antigravity-computer-control', owner: 'p1-cua-lc' },
];

const EXPECTED_CLASS_ORDER = [
  'sprite-hero',
  'arthropod',
  'glyph-blueprint',
  'fantasy-actor',
  'stylized-craft',
];

const EXPECTED_14_ALIASES = [
  'gemini-neon',
  'gemini-blackcat',
  'gemini-classic',
  'warrior',
  'ironclad-warrior',
  'spider',
  'whale',
  'odm',
  'angel',
  'prism-spirit',
  'cat',
  'cyber-cat',
  'skeleton',
  'gemini',
];

function readJsonStrictNoBom(absPath) {
  if (!fs.existsSync(absPath)) {
    return { exists: false, hasBom: false, parsed: false, error: 'File does not exist', data: null };
  }
  const buf = fs.readFileSync(absPath);
  const hasUtf8Bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const hasUtf16Bom =
    buf.length >= 2 &&
    ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));
  if (hasUtf8Bom || hasUtf16Bom) {
    return {
      exists: true,
      hasBom: true,
      parsed: false,
      error: hasUtf8Bom ? 'Contains UTF-8 BOM (EF BB BF)' : 'Contains UTF-16 BOM',
      data: null,
      bytes: buf.length,
    };
  }
  try {
    const data = JSON.parse(buf.toString('utf8'));
    return { exists: true, hasBom: false, parsed: true, error: null, data, bytes: buf.length };
  } catch (err) {
    return { exists: true, hasBom: false, parsed: false, error: err.message, data: null, bytes: buf.length };
  }
}

function getByDotPath(obj, dotPath) {
  const parts = dotPath.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || !(part in cur)) {
      return { found: false, value: undefined };
    }
    cur = cur[part];
  }
  return { found: true, value: cur };
}

function extractRoutesFromContract(contract) {
  const routes = new Set();
  if (Array.isArray(contract.routes)) {
    for (const r of contract.routes) {
      if (r && r.path) routes.add(r.path);
    }
  } else if (contract.routes && typeof contract.routes === 'object') {
    for (const key of ['GET', 'POST', 'apiGET', 'apiPOST', 'sidecarOnlyGET', 'sidecarOnlyPOST', 'offlineFallbackGET']) {
      const arr = contract.routes[key];
      if (Array.isArray(arr)) {
        for (const p of arr) routes.add(p);
      }
    }
  }
  if (Array.isArray(contract.sidecarLocalRoutes)) {
    for (const r of contract.sidecarLocalRoutes) {
      if (r && r.path) routes.add(r.path);
    }
  }
  return routes;
}

function extractUiFetchPaths(htmlText) {
  const found = new Set();
  const re = /\b(?:fetch|apiGet|apiPost|apiFetch)\(\s*['"`](\/(?:api\/[a-zA-Z0-9_-]+|status|probe|healthz))(?:\?[^'"`]*)?['"`]/g;
  let m;
  while ((m = re.exec(htmlText)) !== null) {
    found.add(m[1]);
  }
  return found;
}

function extractSidecarPaths(jsText) {
  const found = new Set();
  const re = /['"`](\/(?:api\/[a-zA-Z0-9_-]+|status|probe|healthz|settings(?:\.html)?|stage(?:\.html)?|console))['"`]/g;
  let m;
  while ((m = re.exec(jsText)) !== null) {
    found.add(m[1]);
  }
  return found;
}

function extractBackendRequiredRoutes(contract) {
  const routes = [];
  if (Array.isArray(contract.routes)) {
    for (const r of contract.routes) {
      if (!r || !r.path || r.sidecarOnly || r.path === '/assets/*') continue;
      routes.push({ method: r.method || 'GET', path: r.path });
    }
  } else if (contract.routes && typeof contract.routes === 'object') {
    const sidecarOnly = new Set([
      ...(contract.routes.sidecarOnlyGET ?? []),
      ...(contract.routes.sidecarOnlyPOST ?? []),
    ]);
    for (const [method, key] of [['GET', 'GET'], ['POST', 'POST']]) {
      for (const p of contract.routes[key] ?? []) {
        if (!p || p === '/assets/*' || sidecarOnly.has(p)) continue;
        routes.push({ method, path: p });
      }
    }
  }
  return routes;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function backendHasRoute(backendCode, backendExt, route) {
  if (backendExt === '.rs') {
    const rx = new RegExp(`\\(\\s*"${escapeRegExp(route.method)}"\\s*,\\s*"${escapeRegExp(route.path)}"\\s*\\)`);
    return rx.test(backendCode);
  }
  // JS/MJS server: verify literal route path exists in comment-stripped code
  return backendCode.includes(`"${route.path}"`) || backendCode.includes(`'${route.path}'`);
}

function runCg01() {
  const violations = [];
  const contracts = {};
  const fileStats = {};
  const routeParity = {};

  for (const p of PLUGINS) {
    const relPath = `${p.dir}/specs/wire-contract.json`;
    const absPath = path.join(WORKSPACE_ROOT, relPath);
    const res = readJsonStrictNoBom(absPath);
    fileStats[p.id] = {
      path: relPath,
      exists: res.exists,
      hasBom: res.hasBom,
      parsed: res.parsed,
      bytes: res.bytes ?? 0,
      pluginField: res.data?.plugin ?? null,
    };

    if (!res.exists) {
      violations.push(`[${p.owner}] Missing ${relPath}`);
      continue;
    }
    if (res.hasBom) {
      violations.push(`[${p.owner}] ${relPath}: ${res.error}`);
      continue;
    }
    if (!res.parsed) {
      violations.push(`[${p.owner}] ${relPath}: JSON parse failed: ${res.error}`);
      continue;
    }
    if (res.data.plugin !== p.id) {
      violations.push(`[${p.owner}] ${relPath}: expected plugin="${p.id}", got "${res.data.plugin}"`);
    }
    contracts[p.id] = res.data;
  }

  // Read-only UI fetch() <= sidecars/canvas/main.mjs <= specs/wire-contract.json <= real backend (comment-stripped)
  const sidecarTargets = [
    {
      id: 'desktop-pet',
      dir: 'antigravity-desktop-pet',
      htmlFiles: ['ui/settings.html', 'ui/stage.html'],
      backendFile: 'native-host/src/http_server.rs',
      owner: 'p1-desktop-pet',
    },
    {
      id: 'stage-fx',
      dir: 'antigravity-stage-fx',
      htmlFiles: ['ui/settings.html', 'ui/stage.html'],
      backendFile: 'native-host/src/http_server.rs',
      owner: 'p1-stage-fx',
    },
    {
      id: 'pet-director',
      dir: 'antigravity-pet-director',
      htmlFiles: ['ui/console.html'],
      backendFile: 'server/director-daemon.mjs',
      owner: 'p1-pet-director',
    },
  ];

  for (const t of sidecarTargets) {
    const contract = contracts[t.id];
    if (!contract) continue;
    const contractRoutes = extractRoutesFromContract(contract);
    contractRoutes.add('/api/sidecar-launch');

    const sidecarPath = path.join(WORKSPACE_ROOT, t.dir, 'sidecars/canvas/main.mjs');
    const sidecarText = fs.existsSync(sidecarPath)
      ? stripCommentsLexical(fs.readFileSync(sidecarPath, 'utf8'), '.mjs')
      : '';
    const sidecarRoutes = extractSidecarPaths(sidecarText);

    const uiRoutes = new Set();
    for (const hf of t.htmlFiles) {
      const absHtml = path.join(WORKSPACE_ROOT, t.dir, hf);
      if (fs.existsSync(absHtml)) {
        for (const r of extractUiFetchPaths(stripCommentsLexical(fs.readFileSync(absHtml, 'utf8'), '.html'))) {
          uiRoutes.add(r);
        }
      }
    }

    const missingInSidecar = [...uiRoutes].filter((r) => !sidecarRoutes.has(r));
    const missingInContract = [...uiRoutes].filter((r) => !contractRoutes.has(r));
    if (uiRoutes.size < 4) {
      violations.push(`[${t.owner}] ${t.id} Fail-Closed UI route extraction found only ${uiRoutes.size} routes (< 4)`);
    }
    for (const r of missingInSidecar) {
      violations.push(`[${t.owner}] ${t.id} UI route ${r} missing from sidecars/canvas/main.mjs`);
    }
    for (const r of missingInContract) {
      violations.push(`[${t.owner}] ${t.id} UI route ${r} missing from specs/wire-contract.json`);
    }

    // Backend route implementation check (lexically comment-stripped!)
    const backendAbs = path.join(WORKSPACE_ROOT, t.dir, t.backendFile);
    const backendExt = path.extname(t.backendFile).toLowerCase();
    const backendRequired = extractBackendRequiredRoutes(contract);
    const missingInBackend = [];
    if (!fs.existsSync(backendAbs)) {
      violations.push(`[${t.owner}] ${t.id} missing backend file ${t.backendFile}`);
    } else {
      const backendCode = stripCommentsLexical(fs.readFileSync(backendAbs, 'utf8'), backendExt);
      for (const br of backendRequired) {
        if (!backendHasRoute(backendCode, backendExt, br)) {
          const sig = `${br.method} ${br.path}`;
          missingInBackend.push(sig);
          violations.push(`[${t.owner}] ${t.id} contract route "${sig}" missing from ${t.backendFile} (comment-stripped)`);
        }
      }
    }

    routeParity[t.id] = {
      uiRoutesCount: uiRoutes.size,
      sidecarRoutesMatched: uiRoutes.size - missingInSidecar.length,
      contractRoutesMatched: uiRoutes.size - missingInContract.length,
      backendRoutesChecked: backendRequired.length,
      backendRoutesMatched: backendRequired.length - missingInBackend.length,
      missingInSidecar,
      missingInContract,
      missingInBackend,
    };
  }

  return {
    check: {
      id: 'CG-01',
      title: '5-Repo wire-contract.json Existence, UTF-8 No-BOM, Valid JSON & UI/Sidecar/Backend Route Parity',
      status: violations.length === 0 ? 'PASS' : 'FAIL',
      violationCount: violations.length,
      violations,
      metrics: { filesChecked: PLUGINS.length, filesValid: Object.keys(contracts).length, fileStats, routeParity },
    },
    contracts,
  };
}

function normalizeTaxonomy(pluginId, contract) {
  const tax = contract?.taxonomy;
  if (!tax) return { classes: {}, aliases14: {}, totalObjects: 0 };

  const classes = {};
  if (Array.isArray(tax.classes)) {
    for (const c of tax.classes) {
      classes[c.id] = [...(c.objects ?? [])].sort();
    }
  } else if (Array.isArray(tax.artClasses)) {
    for (const c of tax.artClasses) {
      classes[c.id] = [...(c.objects ?? [])].sort();
    }
  } else if (tax.classes && typeof tax.classes === 'object') {
    for (const [cid, objs] of Object.entries(tax.classes)) {
      classes[cid] = [...(Array.isArray(objs) ? objs : [])].sort();
    }
  }

  const totalObjects = Object.values(classes).reduce((sum, arr) => sum + arr.length, 0);

  const rawAliases =
    pluginId === 'desktop-pet' && tax.canonicalAliases
      ? tax.canonicalAliases
      : tax.legacyAliases ?? {};

  const aliases14 = {};
  for (const [alias, target] of Object.entries(rawAliases)) {
    const classId = target.classId ?? target.character ?? target.id ?? null;
    const variant = target.variant ?? target.defaultVariant ?? null;
    aliases14[alias] = { classId, variant };
  }

  return { classes, aliases14, totalObjects };
}

function runCg02(contracts) {
  const violations = [];
  const pillars = ['live-canvas', 'desktop-pet', 'stage-fx', 'pet-director'];
  const normalized = {};

  for (const pid of pillars) {
    if (!contracts[pid]) {
      violations.push(`Missing parsed wire-contract.json for ${pid}`);
      continue;
    }
    normalized[pid] = normalizeTaxonomy(pid, contracts[pid]);
    const classIds = Object.keys(normalized[pid].classes);
    if (classIds.length !== 5) {
      violations.push(`${pid}: expected 5 art classes, found ${classIds.length}`);
    }
    if (normalized[pid].totalObjects !== 22) {
      violations.push(`${pid}: expected 22 living objects, found ${normalized[pid].totalObjects}`);
    }
    for (const cid of EXPECTED_CLASS_ORDER) {
      if (!normalized[pid].classes[cid]) {
        violations.push(`${pid}: missing art class "${cid}"`);
      }
    }
    const aliasKeys = Object.keys(normalized[pid].aliases14);
    if (aliasKeys.length !== 14) {
      violations.push(`${pid}: expected 14 canonical legacy aliases, found ${aliasKeys.length}`);
    }
    for (const alias of EXPECTED_14_ALIASES) {
      if (!normalized[pid].aliases14[alias]) {
        violations.push(`${pid}: missing canonical legacy alias "${alias}"`);
      }
    }
  }

  // Cross-compare against live-canvas SSOT
  const refId = 'live-canvas';
  const ref = normalized[refId];
  if (ref) {
    for (const pid of pillars.slice(1)) {
      const cur = normalized[pid];
      if (!cur) continue;
      for (const cid of EXPECTED_CLASS_ORDER) {
        const refObjs = JSON.stringify(ref.classes[cid] ?? []);
        const curObjs = JSON.stringify(cur.classes[cid] ?? []);
        if (refObjs !== curObjs) {
          violations.push(`Class "${cid}" mismatch between ${refId} (${refObjs}) and ${pid} (${curObjs})`);
        }
      }
      for (const alias of EXPECTED_14_ALIASES) {
        const refMap = ref.aliases14[alias];
        const curMap = cur.aliases14[alias];
        if (!refMap || !curMap || refMap.classId !== curMap.classId || refMap.variant !== curMap.variant) {
          violations.push(
            `Alias "${alias}" divergence: ${refId}=${JSON.stringify(refMap)} vs ${pid}=${JSON.stringify(curMap)}`
          );
        }
      }
    }
  }

  // Also cross-verify desktop-pet.taxonomy.legacyAliases agrees on all 14 canonical keys
  const dpLegacy = contracts['desktop-pet']?.taxonomy?.legacyAliases;
  if (dpLegacy && ref) {
    for (const alias of EXPECTED_14_ALIASES) {
      const t = dpLegacy[alias];
      const r = ref.aliases14[alias];
      if (!t || t.character !== r.classId || t.variant !== r.variant) {
        violations.push(
          `[p1-desktop-pet] desktop-pet legacyAliases["${alias}"]=${JSON.stringify(t)} diverges from canonical ${JSON.stringify(r)}`
        );
      }
    }
  }

  // Also cross-verify pet-director/specs/director-presets.json matches its wire-contract.json
  const presetsRes = readJsonStrictNoBom(path.join(WORKSPACE_ROOT, 'antigravity-pet-director/specs/director-presets.json'));
  if (!presetsRes.parsed) {
    violations.push(`[p1-pet-director] director-presets.json failed read/parse: ${presetsRes.error}`);
  } else if (ref) {
    const dpAliases = presetsRes.data.legacyAliases ?? {};
    for (const alias of EXPECTED_14_ALIASES) {
      const t = dpAliases[alias];
      const r = ref.aliases14[alias];
      if (!t || t.classId !== r.classId || t.defaultVariant !== r.variant) {
        violations.push(
          `[p1-pet-director] director-presets.json legacyAliases["${alias}"]=${JSON.stringify(t)} diverges from canonical ${JSON.stringify(r)}`
        );
      }
    }
  }

  return {
    id: 'CG-02',
    title: '5 Art Classes x 22 Objects + 14 Legacy Aliases 100% Parity Across 4 Pillars',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      pillarsCompared: pillars.length,
      artClasses: 5,
      livingObjects: 22,
      canonicalAliases: 14,
      divergences: violations.length,
    },
  };
}

function runCg03(contracts) {
  const violations = [];
  const dpEnums = contracts['desktop-pet']?.allowedEnums ?? {};
  const sfEnums = contracts['stage-fx']?.allowedEnums ?? {};
  const pdEnums = contracts['pet-director']?.allowedEnums ?? {};

  const allowedAmbient = new Set(dpEnums.ambientStyle ?? []);
  const allowedShadow = new Set(dpEnums.shadowMode ?? []);
  const allowedCursor = new Set(sfEnums.cursorMode ?? []);
  const allowedActorFx = new Set(sfEnums.actorFxPolicy ?? []);

  if (allowedAmbient.size === 0) violations.push('[p1-desktop-pet] missing allowedEnums.ambientStyle');
  if (allowedShadow.size === 0) violations.push('[p1-desktop-pet] missing allowedEnums.shadowMode');
  if (allowedCursor.size === 0) violations.push('[p1-stage-fx] missing allowedEnums.cursorMode');
  if (allowedActorFx.size === 0) violations.push('[p1-stage-fx] missing allowedEnums.actorFxPolicy');

  // Verify pet-director wire-contract allowedEnums match subsets
  const enumPairs = [
    ['desktopAmbientStyle', pdEnums.desktopAmbientStyle, allowedAmbient, 'desktop-pet.ambientStyle'],
    ['desktopShadowMode', pdEnums.desktopShadowMode, allowedShadow, 'desktop-pet.shadowMode'],
    ['stageCursorMode', pdEnums.stageCursorMode, allowedCursor, 'stage-fx.cursorMode'],
    ['stageActorFxPolicy', pdEnums.stageActorFxPolicy, allowedActorFx, 'stage-fx.actorFxPolicy'],
  ];
  for (const [pdKey, vals, allowedSet, targetName] of enumPairs) {
    if (!Array.isArray(vals) || vals.length === 0) {
      violations.push(`[p1-pet-director] wire-contract.json missing allowedEnums.${pdKey}`);
      continue;
    }
    for (const v of vals) {
      if (!allowedSet.has(v)) {
        violations.push(`[p1-pet-director] allowedEnums.${pdKey} contains "${v}" not in ${targetName}`);
      }
    }
  }

  // Verify all 6 presets in director-presets.json
  const presetsPath = path.join(WORKSPACE_ROOT, 'antigravity-pet-director/specs/director-presets.json');
  const presetsRes = readJsonStrictNoBom(presetsPath);
  const presets = presetsRes.data?.presets ?? [];
  if (!presetsRes.parsed || presets.length !== 6) {
    violations.push(`[p1-pet-director] expected 6 presets in director-presets.json, found ${presets.length}`);
  }

  const refClasses = normalizeTaxonomy('live-canvas', contracts['live-canvas']).classes;
  let checkedEnumValues = 0;

  for (const preset of presets) {
    const id = preset.id ?? '<unnamed>';
    const amb = preset.desktop?.ambientStyle;
    const shd = preset.desktop?.shadowMode;
    const cur = preset.stage?.cursorMode;
    const afx = preset.stage?.actorFxPolicy;
    checkedEnumValues += 4;

    if (!allowedAmbient.has(amb)) {
      violations.push(`[p1-pet-director] preset "${id}" desktop.ambientStyle="${amb}" not in ${JSON.stringify([...allowedAmbient])}`);
    }
    if (!allowedShadow.has(shd)) {
      violations.push(`[p1-pet-director] preset "${id}" desktop.shadowMode="${shd}" not in ${JSON.stringify([...allowedShadow])}`);
    }
    if (!allowedCursor.has(cur)) {
      violations.push(`[p1-pet-director] preset "${id}" stage.cursorMode="${cur}" not in ${JSON.stringify([...allowedCursor])}`);
    }
    if (!allowedActorFx.has(afx)) {
      violations.push(`[p1-pet-director] preset "${id}" stage.actorFxPolicy="${afx}" not in ${JSON.stringify([...allowedActorFx])}`);
    }

    // Validate (classId, variant) pairs across canvas/desktop/stage
    for (const surf of ['canvas', 'desktop', 'stage']) {
      const cId = preset[surf]?.classId;
      const vId = preset[surf]?.variant;
      if (surf === 'stage' && cId === 'minimal-reticle' && vId === 'minimal-reticle') continue;
      const validVariants = refClasses[cId];
      if (!validVariants || !validVariants.includes(vId)) {
        violations.push(`[p1-pet-director] preset "${id}" ${surf} has invalid pair (${cId}, ${vId})`);
      }
    }
  }

  return {
    id: 'CG-03',
    title: 'All 6 pet-director Scene Presets Enums 100% Subsets of desktop-pet & stage-fx allowedEnums',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      presetsChecked: presets.length,
      enumFieldsChecked: checkedEnumValues,
      allowedDesktopAmbient: [...allowedAmbient],
      allowedDesktopShadow: [...allowedShadow],
      allowedStageCursorMode: [...allowedCursor],
      allowedStageActorFxPolicy: [...allowedActorFx],
    },
  };
}

function runCg04(contracts) {
  const violations = [];
  const pdGolden = contracts['pet-director']?.expectedUpstreamFixtures?.stageStatusGolden;
  const sfGolden = contracts['stage-fx']?.statusGoldenSnapshot;
  const sfActiveFsm = new Set(contracts['stage-fx']?.activeFsmStates ?? []);

  if (!pdGolden) violations.push('[p1-pet-director] missing expectedUpstreamFixtures.stageStatusGolden');
  if (!sfGolden) violations.push('[p1-stage-fx] missing statusGoldenSnapshot');

  const requiredPaths = [
    ['ok', 'boolean'],
    ['aiSessionActive', 'boolean'],
    ['visible', 'boolean'],
    ['actor.chasing', 'boolean'],
    ['frame.fsmState', 'string'],
    ['config.skin', 'string'],
    ['config.variant', 'string'],
    ['config.opacity', 'number'],
    ['config.cursorMode', 'string'],
    ['config.actorFxPolicy', 'string'],
  ];

  const matchedPaths = [];
  if (pdGolden && sfGolden) {
    for (const [dotPath, expectedType] of requiredPaths) {
      const pdVal = getByDotPath(pdGolden, dotPath);
      const sfVal = getByDotPath(sfGolden, dotPath);
      if (!pdVal.found) {
        violations.push(`[p1-pet-director] stageStatusGolden missing required key "${dotPath}"`);
      } else if (typeof pdVal.value !== expectedType) {
        violations.push(`[p1-pet-director] stageStatusGolden.${dotPath} expected ${expectedType}, got ${typeof pdVal.value}`);
      }
      if (!sfVal.found) {
        violations.push(`[p1-stage-fx] statusGoldenSnapshot missing required key "${dotPath}"`);
      } else if (typeof sfVal.value !== expectedType) {
        violations.push(`[p1-stage-fx] statusGoldenSnapshot.${dotPath} expected ${expectedType}, got ${typeof sfVal.value}`);
      }
      if (pdVal.found && sfVal.found && typeof pdVal.value === expectedType && typeof sfVal.value === expectedType) {
        matchedPaths.push(dotPath);
      }
    }

    const pdFsm = getByDotPath(pdGolden, 'frame.fsmState').value;
    if (typeof pdFsm === 'string' && sfActiveFsm.size > 0 && !sfActiveFsm.has(pdFsm)) {
      violations.push(`[p1-pet-director] stageStatusGolden.frame.fsmState="${pdFsm}" not in stage-fx.activeFsmStates`);
    }
  }

  // Read-only verify Rust stage-fx/native-host/src/config.rs actually serializes these keys (after lexical comment strip!)
  const sfConfigRsPath = path.join(WORKSPACE_ROOT, 'antigravity-stage-fx/native-host/src/config.rs');
  let rustKeysVerified = false;
  if (fs.existsSync(sfConfigRsPath)) {
    const rsText = stripCommentsLexical(fs.readFileSync(sfConfigRsPath, 'utf8'), '.rs');
    const rustTokens = ['"aiSessionActive"', '"chasing"', '"fsmState"'];
    const missingRust = rustTokens.filter((tok) => !rsText.includes(tok));
    if (missingRust.length > 0) {
      violations.push(`[p1-stage-fx] native-host/src/config.rs missing Rust JSON keys (comment-stripped): ${missingRust.join(', ')}`);
    } else {
      rustKeysVerified = true;
    }
  } else {
    violations.push('[p1-stage-fx] native-host/src/config.rs not found on disk');
  }

  // Also check pet-director desktopStatusGolden lease fields against desktop-pet statusGoldenSnapshot
  const pdDesktopGolden = contracts['pet-director']?.expectedUpstreamFixtures?.desktopStatusGolden;
  const dpGolden = contracts['desktop-pet']?.statusGoldenSnapshot;
  const desktopLeaseKeys = ['durableVisible', 'durableOpacity', 'effectiveVisible', 'effectiveOpacity', 'activeLeases'];
  if (pdDesktopGolden && dpGolden) {
    for (const k of desktopLeaseKeys) {
      if (!(k in pdDesktopGolden)) {
        violations.push(`[p1-pet-director] desktopStatusGolden missing lease key "${k}"`);
      }
      if (!(k in dpGolden)) {
        violations.push(`[p1-desktop-pet] statusGoldenSnapshot missing lease key "${k}"`);
      }
    }
  }

  return {
    id: 'CG-04',
    title: 'pet-director stageStatusGolden Matches stage-fx Real Rust statusGoldenSnapshot Keys',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      requiredPathsChecked: requiredPaths.length,
      matchedPaths,
      rustKeysVerified,
      desktopLeaseKeysVerified: desktopLeaseKeys.length,
    },
  };
}

function runCg05(contracts) {
  const violations = [];
  const ccContract = contracts['computer-control'];
  const contractMethods = new Set(ccContract?.daemon?.rpcMethods ?? []);

  const mainRsPath = path.join(WORKSPACE_ROOT, 'antigravity-computer-control/daemon-rs/src/main.rs');
  if (!fs.existsSync(mainRsPath)) {
    violations.push('[p1-cua-lc] Missing antigravity-computer-control/daemon-rs/src/main.rs');
    return {
      id: 'CG-05',
      title: 'computer-control daemon.request() RPC Parity Against Rust main.rs & wire-contract.json',
      status: 'FAIL',
      violationCount: violations.length,
      violations,
      metrics: {},
    };
  }

  const mainRs = fs.readFileSync(mainRsPath, 'utf8');
  const rustMethods = new Set();
  const matchArmRe = /^\s*"([a-z0-9_]+)"\s*=>/gm;
  let m;
  while ((m = matchArmRe.exec(mainRs)) !== null) {
    rustMethods.add(m[1]);
  }

  if (rustMethods.size === 0) {
    violations.push('[p1-cua-lc] Extracted 0 RPC methods from daemon-rs/src/main.rs');
  }

  // Bidirectional parity between Rust main.rs and wire-contract.json
  for (const method of rustMethods) {
    if (!contractMethods.has(method)) {
      violations.push(`[p1-cua-lc] Rust RPC method "${method}" missing from specs/wire-contract.json`);
    }
  }
  for (const method of contractMethods) {
    if (!rustMethods.has(method)) {
      violations.push(`[p1-cua-lc] wire-contract.json RPC method "${method}" missing from daemon-rs/src/main.rs`);
    }
  }

  // Scan all server/*.mjs for daemon.request("<method>") calls
  const serverDir = path.join(WORKSPACE_ROOT, 'antigravity-computer-control/server');
  const serverFiles = fs.existsSync(serverDir)
    ? fs.readdirSync(serverDir).filter((f) => f.endsWith('.mjs')).sort()
    : [];

  const calledMethods = new Set();
  let totalCallSites = 0;
  let resumeGhostCount = 0;
  let clearPreemptFoundInMcp = false;

  const reqRe = /\b(?:daemon|client|this)?\.?request\(\s*["']([a-zA-Z0-9_]+)["']/g;
  for (const file of serverFiles) {
    const content = fs.readFileSync(path.join(serverDir, file), 'utf8');
    let rm;
    while ((rm = reqRe.exec(content)) !== null) {
      const method = rm[1];
      totalCallSites++;
      calledMethods.add(method);
      if (method === 'resume') {
        resumeGhostCount++;
        violations.push(`[p1-cua-lc] Ghost RPC "resume" still called in server/${file}!`);
      }
      if (!rustMethods.has(method)) {
        violations.push(`[p1-cua-lc] server/${file} calls unknown RPC "${method}" not in daemon-rs/src/main.rs`);
      }
      if (!contractMethods.has(method)) {
        violations.push(`[p1-cua-lc] server/${file} calls RPC "${method}" not in specs/wire-contract.json`);
      }
      if (file === 'mcp-server.mjs' && method === 'clear_preempt') {
        clearPreemptFoundInMcp = true;
      }
    }
  }

  if (!clearPreemptFoundInMcp) {
    violations.push('[p1-cua-lc] server/mcp-server.mjs does not call "clear_preempt" RPC');
  }

  return {
    id: 'CG-05',
    title: 'computer-control 100% daemon.request() RPC Parity Against Rust main.rs & wire-contract.json',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      rustRpcMethodsCount: rustMethods.size,
      contractRpcMethodsCount: contractMethods.size,
      serverFilesScanned: serverFiles.length,
      uniqueCalledMethods: calledMethods.size,
      totalCallSites,
      resumeGhostCount,
      clearPreemptVerified: clearPreemptFoundInMcp,
    },
  };
}

async function runCg06(contracts) {
  const violations = [];
  const dpHookSchema = contracts['desktop-pet']?.hookSchema;
  const primaryFields = new Set(dpHookSchema?.camelCasePrimary ?? []);

  for (const reqField of ['hookEventName', 'toolCall.name', 'toolCall.args']) {
    if (!primaryFields.has(reqField)) {
      violations.push(`[p1-desktop-pet] wire-contract.json hookSchema.camelCasePrimary missing "${reqField}"`);
    }
  }

  const dpHookPath = path.join(WORKSPACE_ROOT, 'antigravity-desktop-pet/hooks/activity-hook.mjs');
  const lcHookPath = path.join(WORKSPACE_ROOT, 'antigravity-live-canvas/hooks/capture.mjs');

  if (!fs.existsSync(dpHookPath)) {
    violations.push('[p1-desktop-pet] Missing hooks/activity-hook.mjs');
  } else {
    const dpText = fs.readFileSync(dpHookPath, 'utf8');
    if (!dpText.includes('hookEventName')) {
      violations.push('[p1-desktop-pet] activity-hook.mjs does not reference camelCase "hookEventName"');
    }
    if (!dpText.includes('toolCall')) {
      violations.push('[p1-desktop-pet] activity-hook.mjs does not reference camelCase "toolCall"');
    }
  }

  let lcHasCamelCase = false;
  if (!fs.existsSync(lcHookPath)) {
    violations.push('[p1-cua-lc] Missing antigravity-live-canvas/hooks/capture.mjs');
  } else {
    const lcText = fs.readFileSync(lcHookPath, 'utf8');
    lcHasCamelCase = lcText.includes('hookEventName') && lcText.includes('toolCall');
    if (!lcHasCamelCase) {
      violations.push('[p1-cua-lc] live-canvas/hooks/capture.mjs missing expected camelCase reference fields');
    }
  }

  // Pure read-only in-memory evaluation of exported normalizeHookPayload / buildActivityRecord
  let liveCamelTestsPassed = false;
  try {
    const mod = await import(pathToFileURL(dpHookPath).href);
    if (typeof mod.buildActivityRecord !== 'function') {
      violations.push('[p1-desktop-pet] activity-hook.mjs does not export buildActivityRecord()');
    } else {
      const postTool = mod.buildActivityRecord(
        { hookEventName: 'PostToolUse', toolCall: { name: 'edit_file', args: {} }, conversationId: 'cg-test' },
        1700000000000,
        {}
      );
      const stopRec = mod.buildActivityRecord(
        { hookEventName: 'Stop', conversationId: 'cg-test' },
        1700000001000,
        {}
      );
      const preInv = mod.buildActivityRecord(
        { hookEventName: 'PreInvocation', conversationId: 'cg-test' },
        1700000002000,
        {}
      );
      if (postTool.status !== 'running' || postTool.phase !== 'working') {
        violations.push(`[p1-desktop-pet] camelCase PostToolUse edit_file produced ${JSON.stringify(postTool)}`);
      }
      if (stopRec.status !== 'idle' || stopRec.phase !== 'done') {
        violations.push(`[p1-desktop-pet] camelCase Stop MUST emit status="idle", phase="done", got ${JSON.stringify(stopRec)}`);
      }
      if (preInv.status !== 'running' || preInv.phase !== 'working') {
        violations.push(`[p1-desktop-pet] camelCase PreInvocation produced ${JSON.stringify(preInv)}`);
      }
      if (violations.length === 0) liveCamelTestsPassed = true;
    }
  } catch (err) {
    violations.push(`[p1-desktop-pet] Failed to import/evaluate activity-hook.mjs: ${err.message}`);
  }

  return {
    id: 'CG-06',
    title: 'desktop-pet activity-hook.mjs Real Antigravity camelCase Contract Parity With live-canvas',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      camelCasePrimary: [...primaryFields],
      liveCanvasReferenceCamelCase: lcHasCamelCase,
      inMemoryCamelCaseEvalPassed: liveCamelTestsPassed,
    },
  };
}

function runCg07() {
  const violations = [];
  const targets = [
    {
      id: 'desktop-pet',
      owner: 'p1-desktop-pet',
      script: 'antigravity-desktop-pet/tools/kg-audit.mjs',
      minTotal: 20,
      minRust: 5,
      minSidecar: 1,
      format: 'json',
    },
    {
      id: 'stage-fx',
      owner: 'p1-stage-fx',
      script: 'antigravity-stage-fx/tools/kg-audit.mjs',
      minTotal: 20,
      minRust: 5,
      minSidecar: 1,
      format: 'json',
    },
    {
      id: 'pet-director',
      owner: 'p1-pet-director',
      script: 'antigravity-pet-director/tools/kg-audit.mjs',
      minTotal: 10,
      minServer: 4,
      format: 'text',
    },
    {
      id: 'computer-control',
      owner: 'p1-cua-lc',
      script: 'antigravity-computer-control/tools/kg-audit.mjs',
      minTotal: 10,
      minRust: 3,
      format: 'json',
    },
  ];

  const results = {};

  for (const t of targets) {
    const absScript = path.join(WORKSPACE_ROOT, t.script);
    if (!fs.existsSync(absScript)) {
      violations.push(`[${t.owner}] Missing ${t.script}`);
      continue;
    }

    let stdout = '';
    let exitCode = 0;
    try {
      stdout = execFileSync(process.execPath, [absScript], {
        cwd: path.dirname(path.dirname(absScript)),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30000,
      });
    } catch (err) {
      exitCode = err.status ?? 1;
      stdout = String(err.stdout ?? '') + '\n' + String(err.stderr ?? '');
      violations.push(`[${t.owner}] ${t.script} exited with code ${exitCode}`);
    }

    if (t.format === 'json') {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch (err) {
        violations.push(`[${t.owner}] ${t.script} output is not valid JSON: ${err.message}`);
      }
      if (parsed) {
        const total = parsed.scannedFiles ?? parsed.scannedFilesCount ?? 0;
        const rust = parsed.rustFilesScanned ?? 0;
        const sidecar = parsed.sidecarFilesScanned ?? null;
        const violCount = Array.isArray(parsed.violations) ? parsed.violations.length : 0;

        if (parsed.ok !== true || violCount > 0) {
          violations.push(`[${t.owner}] ${t.id} kg-audit reported ok=${parsed.ok}, violations=${violCount}`);
        }
        if (total < t.minTotal) {
          violations.push(`[${t.owner}] ${t.id} Fail-Closed total scanned files ${total} < ${t.minTotal}`);
        }
        if (t.minRust !== undefined && rust < t.minRust) {
          violations.push(`[${t.owner}] ${t.id} Fail-Closed rustFilesScanned ${rust} < ${t.minRust}`);
        }
        if (t.minSidecar !== undefined && (sidecar ?? 0) < t.minSidecar) {
          violations.push(`[${t.owner}] ${t.id} Fail-Closed sidecarFilesScanned ${sidecar} < ${t.minSidecar}`);
        }

        results[t.id] = {
          exitCode,
          ok: parsed.ok === true,
          scannedFiles: total,
          rustFilesScanned: rust,
          sidecarFilesScanned: sidecar,
          violations: violCount,
        };
      }
    } else {
      const totalMatch = stdout.match(/Total files scanned\s*:\s*(\d+)/i);
      const serverMatch = stdout.match(/server=(\d+)/i);
      const violMatch = stdout.match(/Violations\s*:\s*(\d+)/i);
      const passMatch = /PASS:\s*0 violations/i.test(stdout);

      const total = totalMatch ? Number(totalMatch[1]) : 0;
      const server = serverMatch ? Number(serverMatch[1]) : 0;
      const violCount = violMatch ? Number(violMatch[1]) : -1;

      if (!passMatch || violCount !== 0) {
        violations.push(`[${t.owner}] ${t.id} kg-audit did not report PASS: 0 violations`);
      }
      if (total < t.minTotal) {
        violations.push(`[${t.owner}] ${t.id} Fail-Closed total scanned files ${total} < ${t.minTotal}`);
      }
      if (server < t.minServer) {
        violations.push(`[${t.owner}] ${t.id} Fail-Closed serverFilesScanned ${server} < ${t.minServer}`);
      }

      results[t.id] = {
        exitCode,
        ok: exitCode === 0 && passMatch && violCount === 0,
        scannedFiles: total,
        serverFilesScanned: server,
        violations: violCount,
      };
    }
  }

  return {
    id: 'CG-07',
    title: 'All 4 kg-audit.mjs Exit 0 & Pass Fail-Closed Coverage (.rs & server/)',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: { auditsChecked: targets.length, results },
  };
}

function runCg08(contracts) {
  const violations = [];
  const httpTargets = [
    { id: 'live-canvas', owner: 'p2-cua-lc', relPath: 'antigravity-live-canvas/server/host-runtime.mjs', requireAuthV2: false },
    { id: 'desktop-pet', owner: 'p2-desktop-pet', relPath: 'antigravity-desktop-pet/native-host/src/http_server.rs', requireAuthV2: true },
    { id: 'stage-fx', owner: 'p2-stage-fx', relPath: 'antigravity-stage-fx/native-host/src/http_server.rs', requireAuthV2: true },
    { id: 'stage-fx-control', owner: 'p2-stage-fx', relPath: 'antigravity-stage-fx/server/control-api.mjs', requireAuthV2: true },
    { id: 'pet-director', owner: 'p2-pet-director', relPath: 'antigravity-pet-director/server/director-daemon.mjs', requireAuthV2: true },
    {
      id: 'computer-control-telemetry',
      owner: 'p5-cc',
      relPath: 'antigravity-computer-control/server/telemetry-bus.mjs',
      requireAuthV2: true,
      requireZeroSourceCoupling: true,
    },
  ];

  // Legacy "no-Origin skips token" bypass anti-patterns banned under #19 A3
  const ORIGIN_GATED_TOKEN_PATTERNS = [
    /\borigin_header\.is_some\(\)\s*&&[^\n;{}]*token/i,
    /\bcors_origin\.is_some\(\)\s*&&[^\n;{}]*token/i,
    /\bmethod\s*===\s*["']POST["']\s*&&\s*origin\s*&&\s*!hasValidSessionToken/i,
    /\borigin\s*&&\s*!hasValidSessionToken/i,
    /\bhas_origin\s*&&[^\n;{}]*token/i,
  ];

  // Arbitrary Origin reflection anti-patterns banned under #19 A2
  const ARBITRARY_ORIGIN_REFLECT_PATTERNS = [
    /Access-Control-Allow-Origin["']?\s*[:=]\s*req\.headers\.origin\b/i,
    /Access-Control-Allow-Origin:\s*\{\}\s*"\s*,\s*origin_header/i,
  ];

  const scannedServers = {};
  for (const t of httpTargets) {
    const abs = path.join(WORKSPACE_ROOT, t.relPath);
    if (!fs.existsSync(abs)) {
      violations.push(`[${t.owner}] Missing HTTP server file ${t.relPath}`);
      scannedServers[t.id] = { exists: false, wildcardHits: -1 };
      continue;
    }
    const ext = path.extname(t.relPath).toLowerCase();
    const code = stripCommentsLexical(fs.readFileSync(abs, 'utf8'), ext);
    const hits = code.match(/Access-Control-Allow-Origin[^\n]*\*/gi) ?? [];
    if (hits.length > 0) {
      violations.push(`[${t.owner}] ${t.relPath} still emits Access-Control-Allow-Origin: * (${hits.length} hit(s))`);
    }

    const entry = {
      exists: true,
      wildcardHits: hits.length,
    };

    if (t.requireAuthV2) {
      // #19 A1: Host validation returning bad_host
      const hasBadHost = /["']bad_host["']/.test(code) && /\bhost\b/i.test(code);
      // #19 A2: Origin validation returning forbidden_origin and zero arbitrary Origin reflection
      const hasForbiddenOrigin = /["']forbidden_origin["']/.test(code);
      const arbitraryReflect = ARBITRARY_ORIGIN_REFLECT_PATTERNS.some((rx) => rx.test(code));
      // #19 A3: Unconditional token enforcement (no Origin-gated bypass) + 401 unauthorized_token
      const hasOriginGatedBypass = ORIGIN_GATED_TOKEN_PATTERNS.some((rx) => rx.test(code));
      const hasToken401 = /401/.test(code) && /["'](?:unauthorized_token|unauthorized|invalid_token)["']/.test(code);

      entry.hasBadHost = hasBadHost;
      entry.hasForbiddenOrigin = hasForbiddenOrigin;
      entry.arbitraryReflect = arbitraryReflect;
      entry.hasOriginGatedBypass = hasOriginGatedBypass;
      entry.hasToken401 = hasToken401;

      if (!hasBadHost) {
        violations.push(`[${t.owner}] ${t.relPath} missing #19 A1 Host validation (expected 403 "bad_host")`);
      }
      if (!hasForbiddenOrigin) {
        violations.push(`[${t.owner}] ${t.relPath} missing #19 A2 Origin validation (expected 403 "forbidden_origin")`);
      }
      if (arbitraryReflect) {
        violations.push(`[${t.owner}] ${t.relPath} reflects arbitrary Origin header (violates #19 A2)`);
      }
      if (hasOriginGatedBypass) {
        violations.push(`[${t.owner}] ${t.relPath} still contains "no-Origin skips token" branch (violates #19 A3)`);
      }
      if (!hasToken401) {
        violations.push(`[${t.owner}] ${t.relPath} missing 401 token enforcement ("unauthorized_token", violates #19 A3)`);
      }

      if (t.requireZeroSourceCoupling) {
        // Zero cross-plugin source coupling: forbid importing or reading source files from sibling plugin repos
        // (runtime.json discovery directory names in %APPDATA% are allowed per #19 A4).
        const crossImportRx =
          /(?:import\s+[^;\n]*from\s+["'][^"']*antigravity-(?:stage-fx|desktop-pet|pet-director|live-canvas)|require\s*\(\s*["'][^"']*antigravity-(?:stage-fx|desktop-pet|pet-director|live-canvas)|\.\.[\\/]\.\.[\\/]antigravity-(?:stage-fx|desktop-pet|pet-director|live-canvas))/i;
        const hasCrossCoupling = crossImportRx.test(code);
        entry.hasCrossCoupling = hasCrossCoupling;
        if (hasCrossCoupling) {
          violations.push(`[${t.owner}] ${t.relPath} violates zero-source-coupling (imports sibling plugin source)`);
        }
      }
    }

    scannedServers[t.id] = entry;
  }

  const daemonContracts = {};
  for (const pid of ['desktop-pet', 'stage-fx', 'pet-director']) {
    const sb = contracts[pid]?.securityBaseline;
    const ok = Boolean(sb && sb.corsWildcard === false);
    daemonContracts[pid] = { corsWildcard: sb?.corsWildcard ?? null, tokenHeader: sb?.tokenHeader ?? null, ok };
    if (!ok) {
      violations.push(`[p2-${pid}] specs/wire-contract.json missing securityBaseline.corsWildcard === false`);
    }
  }

  return {
    id: 'CG-08',
    title: 'LOOPBACK-AUTH v2 Baseline (Host bad_host, No Origin-Gated Token Bypass, Strict Same-Origin CORS, 0 ACAO:*)',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: { scannedServers, daemonContracts },
  };
}

function runCg09(contracts) {
  const violations = [];
  const shutdownEndpoints = {};
  const backendShutdownVerified = {};

  const shutdownTargets = [
    { pid: 'desktop-pet', relPath: 'antigravity-desktop-pet/native-host/src/http_server.rs' },
    { pid: 'stage-fx', relPath: 'antigravity-stage-fx/native-host/src/http_server.rs' },
    { pid: 'pet-director', relPath: 'antigravity-pet-director/server/director-daemon.mjs' },
  ];

  for (const { pid, relPath } of shutdownTargets) {
    const ep = contracts[pid]?.shutdownEndpoint ?? null;
    shutdownEndpoints[pid] = ep;
    if (ep !== '/api/shutdown') {
      violations.push(`[p2-${pid}] specs/wire-contract.json expected shutdownEndpoint="/api/shutdown", got ${JSON.stringify(ep)}`);
    }
    const abs = path.join(WORKSPACE_ROOT, relPath);
    if (!fs.existsSync(abs)) {
      backendShutdownVerified[pid] = false;
      violations.push(`[p2-${pid}] missing backend file ${relPath} for /api/shutdown verification`);
    } else {
      const code = stripCommentsLexical(fs.readFileSync(abs, 'utf8'), path.extname(relPath));
      const hasShutdown =
        path.extname(relPath) === '.rs'
          ? /\(\s*"POST"\s*,\s*"\/api\/shutdown"\s*\)/.test(code)
          : /["']\/api\/shutdown["']/.test(code);
      backendShutdownVerified[pid] = hasShutdown;
      if (!hasShutdown) {
        violations.push(`[p2-${pid}] ${relPath} does NOT implement POST /api/shutdown (comment-stripped)`);
      }
    }
  }

  const sfMutex = contracts['stage-fx']?.singleInstanceMutex ?? null;
  const mutexOk = typeof sfMutex === 'string' && sfMutex.trim().length > 0 && /global/i.test(sfMutex);
  if (!mutexOk) {
    violations.push(`[p2-stage-fx] specs/wire-contract.json missing global singleInstanceMutex (got ${JSON.stringify(sfMutex)})`);
  }

  // Verify Rust stage-fx/native-host/src/win32_ops.rs actually implements Global Mutex & SPI_SETCURSORS cursor restoration
  const win32OpsPath = path.join(WORKSPACE_ROOT, 'antigravity-stage-fx/native-host/src/win32_ops.rs');
  let rustMutexVerified = false;
  let rustCursorRestoreVerified = false;
  if (!fs.existsSync(win32OpsPath)) {
    violations.push('[p2-stage-fx] Missing antigravity-stage-fx/native-host/src/win32_ops.rs');
  } else {
    const win32Code = stripCommentsLexical(fs.readFileSync(win32OpsPath, 'utf8'), '.rs');
    rustMutexVerified = win32Code.includes('AntigravityStageFxOverlay_Global');
    rustCursorRestoreVerified = /SystemParametersInfoW\s*\(\s*SPI_SETCURSORS/.test(win32Code);
    if (!rustMutexVerified) {
      violations.push('[p2-stage-fx] win32_ops.rs missing AntigravityStageFxOverlay_Global mutex constant (comment-stripped)');
    }
    if (!rustCursorRestoreVerified) {
      violations.push('[p2-stage-fx] win32_ops.rs missing SystemParametersInfoW(SPI_SETCURSORS, ...) cursor restore call (comment-stripped)');
    }
  }

  const buildInfoScript = path.join(GOVERNANCE_DIR, 'tools', 'build-info.mjs');
  const buildInfoExists = fs.existsSync(buildInfoScript);
  if (!buildInfoExists) {
    violations.push('Missing ecosystem-governance/tools/build-info.mjs (#19 C1)');
  }

  const upgradeScript = path.join(GOVERNANCE_DIR, 'graceful-upgrade.mjs');
  let dryRunExitCode = -1;
  let dryRunOk = false;
  let dryRunStages = 0;
  if (!fs.existsSync(upgradeScript)) {
    violations.push('Missing ecosystem-governance/graceful-upgrade.mjs');
  } else {
    try {
      const stdout = execFileSync(process.execPath, [upgradeScript, '--dry-run'], {
        cwd: GOVERNANCE_DIR,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
      });
      dryRunExitCode = 0;
      const parsed = JSON.parse(stdout.trim());
      dryRunOk = parsed?.ok === true && parsed?.mode === 'dry-run';
      dryRunStages = Array.isArray(parsed?.stages) ? parsed.stages.length : 0;
      if (!dryRunOk || dryRunStages < 7) {
        violations.push(`graceful-upgrade.mjs --dry-run invalid output (ok=${dryRunOk}, stages=${dryRunStages})`);
      }
    } catch (err) {
      dryRunExitCode = err.status ?? 1;
      violations.push(`graceful-upgrade.mjs --dry-run failed (exit=${dryRunExitCode}): ${err.message}`);
    }
  }

  return {
    id: 'CG-09',
    title: 'Unified Lifecycle & Upgrade Protocol (/api/shutdown in Backend, Global Mutex & SPI_SETCURSORS, build-info, graceful-upgrade --dry-run)',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      shutdownEndpoints,
      backendShutdownVerified,
      stageFxGlobalMutex: sfMutex,
      rustMutexVerified,
      rustCursorRestoreVerified,
      buildInfoExists,
      dryRunExitCode,
      dryRunOk,
      dryRunStages,
    },
  };
}

function runCg10() {
  const violations = [];

  // 1. visual-qa-gate.mjs exits 0
  const vqaScript = path.join(GOVERNANCE_DIR, 'visual-qa-gate.mjs');
  let visualQaExitCode = -1;
  let visualQaPassed = false;
  if (!fs.existsSync(vqaScript)) {
    violations.push('Missing ecosystem-governance/visual-qa-gate.mjs');
  } else {
    try {
      execFileSync(process.execPath, [vqaScript], {
        cwd: GOVERNANCE_DIR,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
      });
      visualQaExitCode = 0;
      visualQaPassed = true;
    } catch (err) {
      visualQaExitCode = err.status ?? 1;
      violations.push(`visual-qa-gate.mjs exited with code ${visualQaExitCode}`);
    }
  }

  // 2. live-canvas/hooks/capture.mjs has ZERO while (Date.now( busy-wait loops
  const capturePath = path.join(WORKSPACE_ROOT, 'antigravity-live-canvas/hooks/capture.mjs');
  let busyWaitHits = -1;
  if (!fs.existsSync(capturePath)) {
    violations.push('[p2-cua-lc] Missing antigravity-live-canvas/hooks/capture.mjs');
  } else {
    const capText = fs.readFileSync(capturePath, 'utf8');
    const matches = capText.match(/while\s*\(\s*Date\.now\s*\(/g) ?? [];
    busyWaitHits = matches.length;
    if (busyWaitHits > 0) {
      violations.push(`[p2-cua-lc] antigravity-live-canvas/hooks/capture.mjs still contains ${busyWaitHits} while(Date.now() busy-wait loop(s)`);
    }
  }

  // 3. Legacy dead .cs files removed
  const deadCsFiles = [
    { owner: 'p2-desktop-pet', relPath: 'antigravity-desktop-pet/native/DesktopPetApp.cs' },
    { owner: 'p2-stage-fx', relPath: 'antigravity-stage-fx/native/StageFxRenderer.cs' },
  ];
  const deadCsRemoved = {};
  for (const d of deadCsFiles) {
    const exists = fs.existsSync(path.join(WORKSPACE_ROOT, d.relPath));
    deadCsRemoved[d.relPath] = !exists;
    if (exists) {
      violations.push(`[${d.owner}] Legacy dead C# file still exists: ${d.relPath}`);
    }
  }

  return {
    id: 'CG-10',
    title: 'Visual QA & Zero-Busy-Wait Gate (visual-qa-gate.mjs PASS, 0 capture.mjs spin, dead .cs removed)',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      visualQaExitCode,
      visualQaPassed,
      captureBusyWaitHits: busyWaitHits,
      deadCsRemoved,
    },
  };
}

function normalizeAttentionChannels(spec) {
  const map = new Map();
  const raw = spec?.channels;
  if (Array.isArray(raw)) {
    for (const ch of raw) {
      if (ch && typeof ch.id === 'string') {
        map.set(ch.id, ch);
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [id, ch] of Object.entries(raw)) {
      if (ch && typeof ch === 'object') {
        map.set(id, { id, ...ch });
      }
    }
  }
  return map;
}

function detectChannelCycles(channelsMap) {
  // Build directed preemption graph: edge u -> v means u preempts v
  const adj = new Map();
  for (const id of channelsMap.keys()) adj.set(id, new Set());
  for (const [id, ch] of channelsMap.entries()) {
    if (Array.isArray(ch.preempts)) {
      for (const target of ch.preempts) {
        if (typeof target === 'string') adj.get(id).add(target);
      }
    }
    if (Array.isArray(ch.yieldsTo)) {
      for (const upper of ch.yieldsTo) {
        if (typeof upper === 'string') {
          if (!adj.has(upper)) adj.set(upper, new Set());
          adj.get(upper).add(id);
        }
      }
    }
  }
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const cycles = [];
  function dfs(u, stack) {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const idx = stack.indexOf(v);
        cycles.push([...stack.slice(idx), v].join(' -> '));
      } else if (c === 0 && adj.has(v)) {
        dfs(v, stack);
      }
    }
    stack.pop();
    color.set(u, 2);
  }
  for (const id of adj.keys()) {
    if ((color.get(id) ?? 0) === 0) dfs(id, []);
  }
  return cycles;
}

function runCg11() {
  const violations = [];

  // 11a. pet-director/specs/attention-channels.json: existence, UTF-8 No-BOM, negative-freedom defaults & acyclicity
  const acPath = path.join(WORKSPACE_ROOT, 'antigravity-pet-director/specs/attention-channels.json');
  const acMetrics = { exists: false, validJson: false, noBom: false, channelCount: 0, negativeFreedomOk: false, acyclic: false };
  if (!fs.existsSync(acPath)) {
    violations.push('[p5-director] Missing antigravity-pet-director/specs/attention-channels.json (#109 v3-A)');
  } else {
    acMetrics.exists = true;
    const rawBuf = fs.readFileSync(acPath);
    const hasBom = rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf;
    acMetrics.noBom = !hasBom;
    if (hasBom) {
      violations.push('[p5-director] antigravity-pet-director/specs/attention-channels.json has UTF-8 BOM');
    }
    try {
      const spec = JSON.parse(rawBuf.toString('utf8').replace(/^\uFEFF/, ''));
      acMetrics.validJson = true;
      const channels = normalizeAttentionChannels(spec);
      acMetrics.channelCount = channels.size;

      const requiredChannels = [
        { id: 'desktop_stage', expectedClass: 'TRANSIENT_EXCLUSIVE' },
        { id: 'ide_focus', expectedClass: 'AMBIENT_MAY_DUCK' },
        { id: 'ambient_desktop', expectedClass: 'AMBIENT' },
      ];
      for (const req of requiredChannels) {
        const ch = channels.get(req.id);
        if (!ch) {
          violations.push(`[p5-director] attention-channels.json missing required channel "${req.id}"`);
        } else {
          if (typeof ch.priority !== 'number' || !Number.isFinite(ch.priority)) {
            violations.push(`[p5-director] attention-channels.json channel "${req.id}" missing numeric priority`);
          }
          const modeVal = ch.exclusivity ?? ch.class ?? ch.mode ?? ch.kind ?? ch.type ?? '';
          if (modeVal && modeVal !== req.expectedClass) {
            violations.push(
              `[p5-director] attention-channels.json channel "${req.id}" expected class "${req.expectedClass}", got "${modeVal}"`
            );
          }
        }
      }

      // Priority strict ordering + explicit edge acyclicity
      const ds = channels.get('desktop_stage');
      const idf = channels.get('ide_focus');
      const amb = channels.get('ambient_desktop');
      const prioOrderOk =
        ds && idf && amb && typeof ds.priority === 'number' && typeof idf.priority === 'number' && typeof amb.priority === 'number'
          ? ds.priority > idf.priority && idf.priority > amb.priority
          : false;
      if (ds && idf && amb && !prioOrderOk) {
        violations.push(
          `[p5-director] attention-channels.json priority order violated (expected desktop_stage > ide_focus > ambient_desktop, got ${ds.priority}/${idf.priority}/${amb.priority})`
        );
      }
      const cycles = detectChannelCycles(channels);
      acMetrics.acyclic = prioOrderOk && cycles.length === 0;
      if (cycles.length > 0) {
        violations.push(`[p5-director] attention-channels.json contains preemption cycle(s): ${cycles.join('; ')}`);
      }

      // Negative-freedom defaults (#109 v3-A / DIR-REDLINE-04)
      const surfaces =
        spec.yieldPolicies ??
        spec.surfaces ??
        spec.defaults?.yieldPolicies ??
        spec.defaults?.surfaces ??
        spec.defaultPolicies ??
        spec.policies ??
        {};
      const desktopOnPreempt =
        surfaces.desktop?.onPreempt ??
        surfaces['desktop-pet']?.onPreempt ??
        spec.desktop?.onPreempt ??
        spec.defaults?.desktop?.onPreempt ??
        null;
      const canvasOnPreempt =
        surfaces.canvas?.onPreempt ??
        surfaces['live-canvas']?.onPreempt ??
        spec.canvas?.onPreempt ??
        spec.defaults?.canvas?.onPreempt ??
        null;
      const rosterSync =
        spec.rosterSyncPolicy ??
        spec.defaults?.rosterSyncPolicy ??
        surfaces.rosterSyncPolicy ??
        null;

      const desktopAmbientDuck = desktopOnPreempt?.AMBIENT_MAY_DUCK;
      const canvasTransientExcl = canvasOnPreempt?.TRANSIENT_EXCLUSIVE;
      let nfOk = true;
      if (desktopAmbientDuck !== 'coexist') {
        nfOk = false;
        violations.push(
          `[p5-director] attention-channels.json violates negative-freedom default: desktop.onPreempt.AMBIENT_MAY_DUCK expected "coexist", got ${JSON.stringify(desktopAmbientDuck)}`
        );
      }
      if (canvasTransientExcl !== 'coexist') {
        nfOk = false;
        violations.push(
          `[p5-director] attention-channels.json violates negative-freedom default: canvas.onPreempt.TRANSIENT_EXCLUSIVE expected "coexist", got ${JSON.stringify(canvasTransientExcl)}`
        );
      }
      if (rosterSync !== null && rosterSync !== 'independent') {
        nfOk = false;
        violations.push(
          `[p5-director] attention-channels.json violates negative-freedom default: rosterSyncPolicy expected "independent", got ${JSON.stringify(rosterSync)}`
        );
      }
      acMetrics.negativeFreedomOk = nfOk;
    } catch (err) {
      violations.push(`[p5-director] antigravity-pet-director/specs/attention-channels.json invalid JSON: ${err.message}`);
    }
  }

  // 11b. Three-daemon GET /api/events + stage-fx POST /api/handoff/prepare + Fencing Token (409 stale_fence_token)
  const v3RouteMetrics = {};
  const v3Backends = [
    {
      id: 'desktop-pet',
      owner: 'p5-dpet',
      httpRel: 'antigravity-desktop-pet/native-host/src/http_server.rs',
      extraRel: 'antigravity-desktop-pet/native-host/src/config.rs',
      requireEvents: true,
      requireHandoffPrepare: false,
      requireFence409: true,
    },
    {
      id: 'stage-fx',
      owner: 'p5-rust',
      httpRel: 'antigravity-stage-fx/native-host/src/http_server.rs',
      extraRel: 'antigravity-stage-fx/native-host/src/config.rs',
      requireEvents: true,
      requireHandoffPrepare: true,
      requireFence409: true,
    },
    {
      id: 'pet-director',
      owner: 'p5-director',
      httpRel: 'antigravity-pet-director/server/director-daemon.mjs',
      extraRel: null,
      requireEvents: true,
      requireHandoffPrepare: false,
      requireFence409: false,
    },
  ];

  for (const b of v3Backends) {
    const httpAbs = path.join(WORKSPACE_ROOT, b.httpRel);
    if (!fs.existsSync(httpAbs)) {
      violations.push(`[${b.owner}] Missing backend file ${b.httpRel}`);
      v3RouteMetrics[b.id] = { exists: false };
      continue;
    }
    const ext = path.extname(b.httpRel).toLowerCase();
    const httpCode = stripCommentsLexical(fs.readFileSync(httpAbs, 'utf8'), ext);
    let combinedCode = httpCode;
    if (b.extraRel) {
      const extraAbs = path.join(WORKSPACE_ROOT, b.extraRel);
      if (fs.existsSync(extraAbs)) {
        combinedCode += '\n' + stripCommentsLexical(fs.readFileSync(extraAbs, 'utf8'), path.extname(b.extraRel).toLowerCase());
      }
    }

    const hasEvents = /["']\/api\/events["']/.test(httpCode);
    const hasHandoffPrepare = /["']\/api\/handoff\/prepare["']/.test(httpCode);
    const hasFence409 = /["']stale_fence_token["']/.test(combinedCode) && /\b409\b/.test(combinedCode);
    // Ensure /api/events and /api/handoff/prepare are NOT exempted from auth via explicit unauth bypass pattern
    const unauthEventsBypass = /\/api\/events["'][^\n;]{0,80}(?:skip_auth|no_auth|public|allow_unauthenticated)/i.test(httpCode);
    const unauthHandoffBypass = /\/api\/handoff\/prepare["'][^\n;]{0,80}(?:skip_auth|no_auth|public|allow_unauthenticated)/i.test(httpCode);

    v3RouteMetrics[b.id] = { exists: true, hasEvents, hasHandoffPrepare, hasFence409 };
    if (b.requireEvents && !hasEvents) {
      violations.push(`[${b.owner}] ${b.httpRel} missing GET /api/events SSE route (#109 v3-C)`);
    }
    if (b.requireHandoffPrepare && !hasHandoffPrepare) {
      violations.push(`[${b.owner}] ${b.httpRel} missing POST /api/handoff/prepare 2PC route (#109 v3-B)`);
    }
    if (b.requireFence409 && !hasFence409) {
      violations.push(`[${b.owner}] ${b.httpRel} missing 409 "stale_fence_token" fencing guard (#109 v3-A)`);
    }
    if (unauthEventsBypass) {
      violations.push(`[${b.owner}] ${b.httpRel} appears to exempt /api/events from LOOPBACK-AUTH v2`);
    }
    if (unauthHandoffBypass) {
      violations.push(`[${b.owner}] ${b.httpRel} appears to exempt /api/handoff/prepare from LOOPBACK-AUTH v2`);
    }
  }

  // 11c. computer-control UIA thread migrated to COINIT_MULTITHREADED (MTA)
  const cuaSrcDir = path.join(WORKSPACE_ROOT, 'antigravity-computer-control/daemon-rs/src');
  const cuaMtaMetrics = { srcDirExists: false, filesScanned: 0, mtaHits: 0, staHits: 0 };
  if (!fs.existsSync(cuaSrcDir)) {
    violations.push('[p5-cc] Missing antigravity-computer-control/daemon-rs/src directory');
  } else {
    cuaMtaMetrics.srcDirExists = true;
    const rsFiles = fs.readdirSync(cuaSrcDir).filter((f) => f.endsWith('.rs'));
    cuaMtaMetrics.filesScanned = rsFiles.length;
    for (const f of rsFiles) {
      const code = stripCommentsLexical(fs.readFileSync(path.join(cuaSrcDir, f), 'utf8'), '.rs');
      const mta = code.match(/\bCOINIT_MULTITHREADED\b/g) ?? [];
      const sta = code.match(/\bCOINIT_APARTMENTTHREADED\b/g) ?? [];
      cuaMtaMetrics.mtaHits += mta.length;
      cuaMtaMetrics.staHits += sta.length;
      if (sta.length > 0) {
        violations.push(`[p5-cc] antigravity-computer-control/daemon-rs/src/${f} still uses COINIT_APARTMENTTHREADED (${sta.length} hit(s); must migrate UIA to COINIT_MULTITHREADED)`);
      }
    }
    if (cuaMtaMetrics.mtaHits === 0) {
      violations.push('[p5-cc] antigravity-computer-control/daemon-rs/src missing COINIT_MULTITHREADED (UIA MTA migration required by #115)');
    }
  }

  return {
    id: 'CG-11',
    title: 'Contract v3 Gate (attention-channels.json, /api/events + /api/handoff/prepare + 409 Fence, CUA UIA MTA)',
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    violationCount: violations.length,
    violations,
    metrics: {
      attentionChannels: acMetrics,
      v3Routes: v3RouteMetrics,
      cuaUiaMta: cuaMtaMetrics,
    },
  };
}

async function main() {
  const { check: cg01, contracts } = runCg01();
  const cg02 = runCg02(contracts);
  const cg03 = runCg03(contracts);
  const cg04 = runCg04(contracts);
  const cg05 = runCg05(contracts);
  const cg06 = await runCg06(contracts);
  const cg07 = runCg07();
  const cg08 = runCg08(contracts);
  const cg09 = runCg09(contracts);
  const cg10 = runCg10();
  const cg11 = runCg11();

  const checks = [cg01, cg02, cg03, cg04, cg05, cg06, cg07, cg08, cg09, cg10, cg11];
  const passed = checks.filter((c) => c.status === 'PASS').length;
  const total = checks.length;
  const totalViolations = checks.reduce((sum, c) => sum + c.violationCount, 0);
  const overallStatus = passed === total ? 'PASS' : 'FAIL';

  const report = {
    schemaVersion: '3.0.0',
    generatedAt: new Date().toISOString(),
    workspaceRoot: WORKSPACE_ROOT,
    readOnly: true,
    summary: {
      overallStatus,
      passed,
      total,
      totalViolations,
    },
    checks,
  };

  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8' });

  console.log('================================================================================');
  console.log(' ANTIGRAVITY ECOSYSTEM GOVERNANCE — CROSS-REPO CONTRACT GATE (CG-01 .. CG-11)');
  console.log('================================================================================');
  console.log(` Workspace : ${WORKSPACE_ROOT}`);
  console.log(` Report    : ${REPORT_PATH}`);
  console.log('--------------------------------------------------------------------------------');
  for (const c of checks) {
    console.log(` ${c.id} | ${c.status.padEnd(4, ' ')} | viol=${String(c.violationCount).padStart(2, ' ')} | ${c.title}`);
    for (const v of c.violations) {
      console.log(`       | [!]  |         |   * ${v}`);
    }
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(` CONTRACT GATE VERDICT : ${overallStatus} (${passed}/${total}, ${totalViolations} violations)`);
  console.log('================================================================================');

  process.exit(overallStatus === 'PASS' ? 0 : 1);
}

main();
