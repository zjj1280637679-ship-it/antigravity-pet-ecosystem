#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Dual-Gate 16-Check Anti-False-Green Auditor (v2.0.0)
 *
 * Implements:
 *   - Gate 1 (Structural Integrity): PYR-01 .. PYR-12 (must ALL PASS -> structuralIntegrityStatus = "PASS")
 *   - Gate 2 (Production Readiness): PYR-13 .. PYR-16 (CAN FAIL -> eliminates v1 false-green PASS!)
 *
 * SSOT Rule Consumption:
 *   Rule titles, gates, severities, categories, assertionRules, and failureImpacts are loaded
 *   directly from `relation-map.json#pokaYokeRules` — never duplicated in code.
 *
 * CLI Modes:
 *   node audit-relations.mjs                     -> exits 0 iff structuralIntegrityStatus === "PASS" (else 1)
 *   node audit-relations.mjs --strict-readiness  -> exits 0 iff structural === "PASS" AND readiness === "READY" (else 2)
 *
 * Zero external npm dependencies; requires Node.js >= 20 ESM. UTF-8 without BOM.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripCommentsLexical } from './tools/lexical-strip.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GOVERNANCE_DIR = __dirname;
const WORKSPACE_ROOT = path.resolve(GOVERNANCE_DIR, '..');
const REPORT_PATH = path.join(GOVERNANCE_DIR, 'audit-report.json');

const EXPECTED_SCHEMA_VERSION = '2.0.0';

// Gate enforcement policy is hardcoded in the auditor (NEVER delegatable to the audited relation-map.json).
const NON_FAILING_TELEMETRY_RULES = new Set(['PYR-12']);

const REQUIRED_FILES = [
  'human-needs.json',
  'objective-constraints.json',
  'current-strategies.json',
  'verifiable-metrics.json',
  'meta-mechanisms.json',
  'relation-map.json',
];

const ALL_PLUGINS_EXPECTED = ['P-LC', 'P-DP', 'P-SF', 'P-PD', 'P-CC'];
const CORE_PILLARS = ['P-LC', 'P-DP', 'P-SF', 'P-PD'];
const INDEPENDENT_PILLARS = ['P-LC', 'P-DP', 'P-SF'];

const ALLOWED_EDGE_TYPES = new Set([
  'SATISFIES',
  'CONSTRAINED_BY',
  'MITIGATES',
  'VERIFIED_BY',
  'CONFLICTS_WITH',
  'RECONCILED_BY',
  'FORBIDS_SOURCE_COUPLING',
  'ALLOWS_ONEWAY_PROTOCOL',
  'FORBIDS_RUNTIME_CALL',
  'MUST_ACK_BEFORE',
  'WEAK_OPTIONAL_DEP',
  'ROOT_CAUSED_BY',
  'ELEVATED_TO_MM',
]);

const FORBIDDEN_LEGACY_EDGE_TYPES = new Set([
  'OWNED_BY',
  'DEPENDS_ON_LOOPBACK',
  'FORBIDS_COUPLING',
]);

const ALLOWED_TENSION_KEYS = new Set(['id', 'title', 'sideA', 'sideB', 'rationale', 'status']);
const FORBIDDEN_TENSION_DUPLICATE_KEYS = [
  'conflictingNodes',
  'conflictEdgeId',
  'reconcilingStrategies',
  'verifyingMetrics',
  'residualGapFindings',
];

const ALLOWED_NEED_DOMAINS = new Set([
  'agency_sovereignty',
  'cognitive_ergonomics',
  'aesthetic_expression',
  'trust_safety',
  'operability',
  'architectural_longevity',
]);

const ALLOWED_PRIORITIES = new Set(['P0', 'P1', 'P2']);

const ALLOWED_CONSTRAINT_CATEGORIES = new Set([
  'os_win32',
  'host_antigravity',
  'rendering_graphics',
  'architecture_boundary',
  'concurrency_lifecycle',
  'security_privacy',
  'persistence_io',
]);

const ALLOWED_CONSTRAINT_SEVERITIES = new Set([
  'hard_physical',
  'host_contract',
  'security_redline',
  'architectural_invariant',
]);

const ALLOWED_STRATEGY_LAYERS = new Set([
  'architecture',
  'kernel_fsm',
  'rendering_fx',
  'protocol_ipc',
  'ui_sidecar',
  'lifecycle_ops',
  'verification',
]);

const ALLOWED_PLUGIN_MATURITIES = new Set(['enforced', 'partial', 'gap', 'not_applicable']);

const ALLOWED_METRIC_KINDS = new Set([
  'formal_verification',
  'static_audit',
  'automated_test',
  'runtime_telemetry',
  'visual_qa',
  'integrity_oracle',
]);

const ALLOWED_VERIFICATION_TIERS = new Set([
  'automated_live',
  'automated_mock',
  'formal_abstract',
  'manual_review',
  'missing',
]);

const ALLOWED_METRIC_STATUSES = new Set(['verified', 'partial', 'manual_only', 'gap']);
const ALLOWED_FINDING_STATUSES = new Set(['verified_guarded', 'partial_guard', 'open_gap']);
const ALLOWED_MM_STATUSES = new Set([
  'active_v2',
  'implemented_phase1',
  'implemented_phase2',
  'planned',
  'in_progress',
  'completed',
]);
const ALLOWED_TENSION_STATUSES = new Set([
  'reconciled',
  'reconciled_with_gaps',
  'unreconciled_p0_blocked',
]);
const ALLOWED_SERIAL_STATUSES = new Set(['enforced', 'partial', 'broken']);
const ALLOWED_WEAK_STATUSES = new Set(['parallel_safe', 'over_serialized']);

// v1.0.0 recorded baseline constants (from v1 audit-report.json & 7-lens audit)
const V1_BASELINE = {
  schemaVersion: '1.0.0',
  filesCount: 5,
  totalEdges: 366,
  ownedByEdges: 136,
  tensionDriftCount: 2,
  p0FindingsCount: 2,
  totalFindingsCount: 15,
  metricsCount: 24,
  mLayerJaccardHighPairs: 14,
  overallStatusClaimed: 'PASS',
  directionalDecouplingContradiction: true,
};

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pct(part, total) {
  if (!total) return 0;
  return Number(((part / total) * 100).toFixed(1));
}

function avg(values) {
  if (!values.length) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1));
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function undirectedPairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function directedPairKey(a, b) {
  return `${a}->${b}`;
}

/**
 * Construct a check result consuming descriptive metadata from `relation-map.json#pokaYokeRules`,
 * while enforcing `canFail` strictly from hardcoded auditor policy (preventing audited JSON self-bypass).
 */
function makeCheckFromRule(ruleById, id, violations, summary, metrics = {}) {
  const rule = ruleById.get(id);
  const effectiveViolations = Array.isArray(violations) ? violations : [];
  const canFail = !NON_FAILING_TELEMETRY_RULES.has(id);
  const status = !canFail ? 'PASS' : effectiveViolations.length === 0 ? 'PASS' : 'FAIL';

  return {
    id,
    title: rule?.title ?? `[MISSING SSOT RULE ${id}]`,
    gate: rule?.gate ?? (Number(id.replace('PYR-', '')) <= 12 ? 'structural' : 'readiness'),
    category: rule?.category ?? 'unknown',
    severity: rule?.severity ?? 'P0',
    canFail,
    assertionRule: rule?.assertionRule ?? '',
    failureImpact: rule?.failureImpact ?? '',
    status,
    summary,
    violationCount: effectiveViolations.length,
    violations: effectiveViolations,
    metrics,
  };
}

// ---------------------------------------------------------------------------
// PYR-01: UTF-8 No-BOM & 6-File v2.0.0 Schema Integrity
// ---------------------------------------------------------------------------
function runPyr01() {
  const violations = [];
  const parsed = {};
  const fileStats = {};

  for (const filename of REQUIRED_FILES) {
    const absPath = path.join(GOVERNANCE_DIR, filename);
    if (!fs.existsSync(absPath)) {
      violations.push(`Missing required file: ${filename}`);
      fileStats[filename] = { exists: false, hasBom: null, parsed: false, schemaVersion: null, bytes: 0 };
      continue;
    }

    const buf = fs.readFileSync(absPath);
    const hasUtf8Bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
    const hasUtf16Bom =
      buf.length >= 2 &&
      ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));

    if (hasUtf8Bom) violations.push(`${filename}: contains forbidden UTF-8 BOM (EF BB BF)`);
    if (hasUtf16Bom) violations.push(`${filename}: contains forbidden UTF-16 BOM`);

    let data = null;
    let parseOk = false;
    try {
      const text = hasUtf8Bom ? buf.slice(3).toString('utf8') : buf.toString('utf8');
      data = JSON.parse(text);
      parseOk = true;
    } catch (err) {
      violations.push(`${filename}: JSON.parse failed: ${err.message}`);
    }

    fileStats[filename] = {
      exists: true,
      hasBom: hasUtf8Bom || hasUtf16Bom,
      parsed: parseOk,
      schemaVersion: data?.schemaVersion ?? null,
      bytes: buf.length,
    };

    if (parseOk) {
      parsed[filename] = data;
      if (data.schemaVersion !== EXPECTED_SCHEMA_VERSION) {
        violations.push(
          `${filename}: schemaVersion must be "${EXPECTED_SCHEMA_VERSION}", got "${data.schemaVersion}"`
        );
      }
      for (const metaField of ['generatedAt', 'scope']) {
        if (!isNonEmptyString(data[metaField])) {
          violations.push(`${filename}: missing or empty top-level field "${metaField}"`);
        }
      }
    }
  }

  // 1. human-needs.json
  const hn = parsed['human-needs.json'];
  if (hn) {
    if (!isNonEmptyArray(hn.plugins)) {
      violations.push('human-needs.json: "plugins" must be a non-empty array');
    } else {
      for (const p of hn.plugins) {
        for (const f of ['id', 'name', 'repoDir', 'version', 'role', 'runtime', 'transport', 'description']) {
          if (!isNonEmptyString(p?.[f])) {
            violations.push(`human-needs.json: plugin ${p?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (p?.pillar === undefined || p?.pillar === null || p?.pillar === '') {
          violations.push(`human-needs.json: plugin ${p?.id ?? '<unknown>'} missing field "pillar"`);
        }
      }
    }
    if (!isNonEmptyArray(hn.needs)) {
      violations.push('human-needs.json: "needs" must be a non-empty array');
    } else {
      for (const n of hn.needs) {
        for (const f of ['id', 'title', 'description', 'humanValue', 'failureExperience']) {
          if (!isNonEmptyString(n?.[f])) {
            violations.push(`human-needs.json: need ${n?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_NEED_DOMAINS.has(n?.domain)) {
          violations.push(`human-needs.json: need ${n?.id ?? '<unknown>'} invalid domain "${n?.domain}"`);
        }
        if (!ALLOWED_PRIORITIES.has(n?.priority)) {
          violations.push(`human-needs.json: need ${n?.id ?? '<unknown>'} invalid priority "${n?.priority}"`);
        }
        if (!isNonEmptyArray(n?.targetPlugins)) {
          violations.push(`human-needs.json: need ${n?.id ?? '<unknown>'} missing non-empty "targetPlugins"`);
        }
      }
    }
  }

  // 2. objective-constraints.json
  const oc = parsed['objective-constraints.json'];
  if (oc) {
    if (!isNonEmptyArray(oc.constraints)) {
      violations.push('objective-constraints.json: "constraints" must be a non-empty array');
    } else {
      for (const c of oc.constraints) {
        for (const f of ['id', 'title', 'description', 'failureMode']) {
          if (!isNonEmptyString(c?.[f])) {
            violations.push(`objective-constraints.json: constraint ${c?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_CONSTRAINT_CATEGORIES.has(c?.category)) {
          violations.push(`objective-constraints.json: constraint ${c?.id ?? '<unknown>'} invalid category "${c?.category}"`);
        }
        if (!ALLOWED_CONSTRAINT_SEVERITIES.has(c?.severity)) {
          violations.push(`objective-constraints.json: constraint ${c?.id ?? '<unknown>'} invalid severity "${c?.severity}"`);
        }
        if (typeof c?.immutable !== 'boolean') {
          violations.push(`objective-constraints.json: constraint ${c?.id ?? '<unknown>'} "immutable" must be boolean`);
        }
        if (!isNonEmptyArray(c?.affectedPlugins)) {
          violations.push(`objective-constraints.json: constraint ${c?.id ?? '<unknown>'} missing non-empty "affectedPlugins"`);
        }
      }
    }
  }

  // 3. current-strategies.json
  const cs = parsed['current-strategies.json'];
  if (cs) {
    if (!isNonEmptyArray(cs.strategies)) {
      violations.push('current-strategies.json: "strategies" must be a non-empty array');
    } else {
      for (const s of cs.strategies) {
        for (const f of ['id', 'title', 'mechanism', 'tradeoffs']) {
          if (!isNonEmptyString(s?.[f])) {
            violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_STRATEGY_LAYERS.has(s?.layer)) {
          violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} invalid layer "${s?.layer}"`);
        }
        if (!isPlainObject(s?.defaults)) {
          violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} "defaults" must be an object`);
        }
        if (!isNonEmptyArray(s?.plugins)) {
          violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} missing non-empty "plugins"`);
        }
        if (!isPlainObject(s?.pluginMaturity)) {
          violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} missing required object "pluginMaturity"`);
        }
        if (!isNonEmptyArray(s?.evidencePaths)) {
          violations.push(`current-strategies.json: strategy ${s?.id ?? '<unknown>'} missing non-empty "evidencePaths"`);
        }
      }
    }
  }

  // 4. verifiable-metrics.json
  const vm = parsed['verifiable-metrics.json'];
  if (vm) {
    if (!isNonEmptyArray(vm.metrics)) {
      violations.push('verifiable-metrics.json: "metrics" must be a non-empty array');
    } else {
      for (const m of vm.metrics) {
        for (const f of ['id', 'title', 'oracleCommand', 'threshold', 'currentObserved']) {
          if (!isNonEmptyString(m?.[f])) {
            violations.push(`verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_METRIC_KINDS.has(m?.kind)) {
          violations.push(`verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} invalid kind "${m?.kind}"`);
        }
        if (!ALLOWED_VERIFICATION_TIERS.has(m?.verificationTier)) {
          violations.push(
            `verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} invalid or missing verificationTier "${m?.verificationTier}"`
          );
        }
        if (!ALLOWED_METRIC_STATUSES.has(m?.status)) {
          violations.push(`verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} invalid status "${m?.status}"`);
        }
        if (!isNonEmptyArray(m?.plugins)) {
          violations.push(`verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} missing non-empty "plugins"`);
        }
        if (!isNonEmptyArray(m?.evidencePaths)) {
          violations.push(`verifiable-metrics.json: metric ${m?.id ?? '<unknown>'} missing non-empty "evidencePaths"`);
        }
      }
    }
  }

  // 5. meta-mechanisms.json
  const mm = parsed['meta-mechanisms.json'];
  if (mm) {
    if (!isNonEmptyArray(mm.metaMechanisms)) {
      violations.push('meta-mechanisms.json: "metaMechanisms" must be a non-empty array');
    } else {
      if (mm.metaMechanisms.length !== 6) {
        violations.push(`meta-mechanisms.json: expected 6 metaMechanisms (MM-01..MM-06), found ${mm.metaMechanisms.length}`);
      }
      for (const m of mm.metaMechanisms) {
        for (const f of ['id', 'title', 'phase', 'rootCausePattern']) {
          if (!isNonEmptyString(m?.[f])) {
            violations.push(`meta-mechanisms.json: metaMechanism ${m?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_MM_STATUSES.has(m?.status)) {
          violations.push(`meta-mechanisms.json: metaMechanism ${m?.id ?? '<unknown>'} invalid status "${m?.status}"`);
        }
        for (const af of ['eliminatedAntiPatterns', 'designPrinciples', 'targetPlugins', 'acceptanceCriteria']) {
          if (!isNonEmptyArray(m?.[af])) {
            violations.push(`meta-mechanisms.json: metaMechanism ${m?.id ?? '<unknown>'} missing non-empty array "${af}"`);
          }
        }
        if (!Array.isArray(m?.absorbedFindings)) {
          violations.push(`meta-mechanisms.json: metaMechanism ${m?.id ?? '<unknown>'} "absorbedFindings" must be an array`);
        }
      }
    }
  }

  // 6. relation-map.json
  const rm = parsed['relation-map.json'];
  const ruleById = new Map();
  if (rm) {
    if (!isPlainObject(rm.nodeSources)) {
      violations.push('relation-map.json: missing object "nodeSources"');
    } else if (!isNonEmptyString(rm.nodeSources.metaMechanisms)) {
      violations.push('relation-map.json: nodeSources missing "metaMechanisms"');
    }
    if (!isNonEmptyArray(rm.edgeTypes)) {
      violations.push('relation-map.json: missing non-empty array "edgeTypes"');
    }
    if (!isNonEmptyArray(rm.edges)) {
      violations.push('relation-map.json: missing non-empty array "edges"');
    } else {
      for (const e of rm.edges) {
        for (const f of ['id', 'from', 'to', 'type', 'rationale']) {
          if (!isNonEmptyString(e?.[f])) {
            violations.push(`relation-map.json: edge ${e?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
      }
    }
    if (!isNonEmptyArray(rm.tensions)) {
      violations.push('relation-map.json: missing non-empty array "tensions"');
    } else {
      for (const t of rm.tensions) {
        for (const f of ['id', 'title', 'sideA', 'sideB', 'rationale']) {
          if (!isNonEmptyString(t?.[f])) {
            violations.push(`relation-map.json: tension ${t?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!ALLOWED_TENSION_STATUSES.has(t?.status)) {
          violations.push(`relation-map.json: tension ${t?.id ?? '<unknown>'} invalid status "${t?.status}"`);
        }
      }
    }
    if (!isNonEmptyArray(rm.serialChains)) {
      violations.push('relation-map.json: missing non-empty array "serialChains"');
    } else {
      for (const sc of rm.serialChains) {
        for (const f of ['id', 'title', 'fromNode', 'toNode', 'edgeId', 'codeAnchor', 'failureImpact']) {
          if (!isNonEmptyString(sc?.[f])) {
            violations.push(`relation-map.json: serialChain ${sc?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!isNonEmptyArray(sc?.steps)) {
          violations.push(`relation-map.json: serialChain ${sc?.id ?? '<unknown>'} missing non-empty "steps"`);
        }
        if (!isNonEmptyArray(sc?.plugins)) {
          violations.push(`relation-map.json: serialChain ${sc?.id ?? '<unknown>'} missing non-empty "plugins"`);
        }
        if (!ALLOWED_SERIAL_STATUSES.has(sc?.enforcementStatus)) {
          violations.push(
            `relation-map.json: serialChain ${sc?.id ?? '<unknown>'} invalid enforcementStatus "${sc?.enforcementStatus}"`
          );
        }
      }
    }
    if (!isNonEmptyArray(rm.weakRelations)) {
      violations.push('relation-map.json: missing non-empty array "weakRelations"');
    } else {
      for (const wr of rm.weakRelations) {
        for (const f of ['id', 'title', 'fromNode', 'toNode', 'edgeId', 'codeAnchor', 'currentBottleneck', 'recommendedParallelism']) {
          if (!isNonEmptyString(wr?.[f])) {
            violations.push(`relation-map.json: weakRelation ${wr?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (!isNonEmptyArray(wr?.plugins)) {
          violations.push(`relation-map.json: weakRelation ${wr?.id ?? '<unknown>'} missing non-empty "plugins"`);
        }
        if (!ALLOWED_WEAK_STATUSES.has(wr?.serializationStatus)) {
          violations.push(
            `relation-map.json: weakRelation ${wr?.id ?? '<unknown>'} invalid serializationStatus "${wr?.serializationStatus}"`
          );
        }
      }
    }
    if (!Array.isArray(rm.pokaYokeRules) || rm.pokaYokeRules.length !== 16) {
      violations.push(
        `relation-map.json: "pokaYokeRules" must declare all 16 rules PYR-01..PYR-16 (found ${rm.pokaYokeRules?.length ?? 0})`
      );
    } else {
      for (const r of rm.pokaYokeRules) {
        for (const f of ['id', 'title', 'gate', 'severity', 'category', 'description', 'assertionRule', 'failureImpact']) {
          if (!isNonEmptyString(r?.[f])) {
            violations.push(`relation-map.json: pokaYokeRule ${r?.id ?? '<unknown>'} missing field "${f}"`);
          }
        }
        if (typeof r?.canFail !== 'boolean') {
          violations.push(`relation-map.json: pokaYokeRule ${r?.id ?? '<unknown>'} "canFail" must be boolean`);
        } else if (isNonEmptyString(r?.id) && !NON_FAILING_TELEMETRY_RULES.has(r.id) && r.canFail === false) {
          violations.push(
            `relation-map.json: pokaYokeRule ${r.id} illegally sets canFail=false (gate enforcement cannot be disabled by audited JSON)`
          );
        }
        if (r?.gate !== 'structural' && r?.gate !== 'readiness') {
          violations.push(`relation-map.json: pokaYokeRule ${r?.id ?? '<unknown>'} invalid gate "${r?.gate}"`);
        }
        if (isNonEmptyString(r?.id)) {
          ruleById.set(r.id, r);
        }
      }
      for (let i = 1; i <= 16; i++) {
        const expectedId = `PYR-${String(i).padStart(2, '0')}`;
        const expectedGate = i <= 12 ? 'structural' : 'readiness';
        const r = ruleById.get(expectedId);
        if (!r) {
          violations.push(`relation-map.json: pokaYokeRules missing required rule ${expectedId}`);
        } else if (r.gate !== expectedGate) {
          violations.push(
            `relation-map.json: pokaYokeRule ${expectedId} must have gate="${expectedGate}", got "${r.gate}"`
          );
        }
      }
    }
    if (!isNonEmptyArray(rm.pokaYokeFindings)) {
      violations.push('relation-map.json: missing non-empty array "pokaYokeFindings"');
    } else {
      for (const f of rm.pokaYokeFindings) {
        for (const field of [
          'id',
          'title',
          'metaMechanismId',
          'codeAnchor',
          'triggerScenario',
          'blastRadius',
          'currentGuard',
          'residualRisk',
          'recommendedFix',
        ]) {
          if (!isNonEmptyString(f?.[field])) {
            violations.push(`relation-map.json: finding ${f?.id ?? '<unknown>'} missing field "${field}"`);
          }
        }
        if (!ALLOWED_PRIORITIES.has(f?.severity)) {
          violations.push(`relation-map.json: finding ${f?.id ?? '<unknown>'} invalid severity "${f?.severity}"`);
        }
        if (!ALLOWED_FINDING_STATUSES.has(f?.status)) {
          violations.push(`relation-map.json: finding ${f?.id ?? '<unknown>'} invalid status "${f?.status}"`);
        }
        if (!isNonEmptyArray(f?.affectedPlugins)) {
          violations.push(`relation-map.json: finding ${f?.id ?? '<unknown>'} missing non-empty "affectedPlugins"`);
        }
        if (!isNonEmptyArray(f?.relatedNodes)) {
          violations.push(`relation-map.json: finding ${f?.id ?? '<unknown>'} missing non-empty "relatedNodes"`);
        }
      }
    }
  }

  const parsedCount = Object.keys(parsed).length;
  const bomFreeCount = Object.values(fileStats).filter((s) => s.exists && s.hasBom === false).length;
  const check = makeCheckFromRule(
    ruleById,
    'PYR-01',
    violations,
    violations.length === 0
      ? `All ${parsedCount}/6 JSON files exist, 0 UTF-8 BOM, schemaVersion ${EXPECTED_SCHEMA_VERSION}, 16/16 SSOT rules & all v2 schemas valid.`
      : `${violations.length} schema/BOM violation(s) across ${REQUIRED_FILES.length} files.`,
    {
      filesChecked: REQUIRED_FILES.length,
      filesParsed: parsedCount,
      bomFreeFiles: bomFreeCount,
      expectedSchemaVersion: EXPECTED_SCHEMA_VERSION,
      ssotRulesLoaded: ruleById.size,
      fileStats,
    }
  );

  return { check, parsed, ruleById };
}

// ---------------------------------------------------------------------------
// Build Unified Graph Context
// ---------------------------------------------------------------------------
function buildContext(parsed, ruleById) {
  const plugins = parsed['human-needs.json']?.plugins ?? [];
  const needs = parsed['human-needs.json']?.needs ?? [];
  const constraints = parsed['objective-constraints.json']?.constraints ?? [];
  const strategies = parsed['current-strategies.json']?.strategies ?? [];
  const metrics = parsed['verifiable-metrics.json']?.metrics ?? [];
  const metaMechanisms = parsed['meta-mechanisms.json']?.metaMechanisms ?? [];
  const rm = parsed['relation-map.json'] ?? {};
  const edges = rm.edges ?? [];
  const tensions = rm.tensions ?? [];
  const serialChains = rm.serialChains ?? [];
  const weakRelations = rm.weakRelations ?? [];
  const pokaYokeRules = rm.pokaYokeRules ?? [];
  const pokaYokeFindings = rm.pokaYokeFindings ?? [];

  const pluginIds = new Set(plugins.map((x) => x.id));
  const needIds = new Set(needs.map((x) => x.id));
  const constraintIds = new Set(constraints.map((x) => x.id));
  const strategyIds = new Set(strategies.map((x) => x.id));
  const metricIds = new Set(metrics.map((x) => x.id));
  const mmIds = new Set(metaMechanisms.map((x) => x.id));
  const tensionIds = new Set(tensions.map((x) => x.id));
  const serialChainIds = new Set(serialChains.map((x) => x.id));
  const weakRelationIds = new Set(weakRelations.map((x) => x.id));
  const ruleIds = new Set(pokaYokeRules.map((x) => x.id));
  const findingIds = new Set(pokaYokeFindings.map((x) => x.id));

  const graphNodeIds = new Set([
    ...pluginIds,
    ...needIds,
    ...constraintIds,
    ...strategyIds,
    ...metricIds,
    ...mmIds,
    ...tensionIds,
    ...findingIds,
  ]);

  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const pluginById = new Map(plugins.map((p) => [p.id, p]));
  const needById = new Map(needs.map((n) => [n.id, n]));
  const constraintById = new Map(constraints.map((c) => [c.id, c]));
  const strategyById = new Map(strategies.map((s) => [s.id, s]));
  const metricById = new Map(metrics.map((m) => [m.id, m]));
  const mmById = new Map(metaMechanisms.map((m) => [m.id, m]));
  const findingById = new Map(pokaYokeFindings.map((f) => [f.id, f]));

  // Precompute common adjacency indices
  const strategiesByNeed = new Map();
  const strategiesByConstraint = new Map();
  const directMetricsByNeed = new Map();
  const directMetricsByConstraint = new Map();
  const metricsByStrategy = new Map();

  for (const e of edges) {
    if (e.type === 'SATISFIES' && strategyIds.has(e.from) && needIds.has(e.to)) {
      if (!strategiesByNeed.has(e.to)) strategiesByNeed.set(e.to, new Set());
      strategiesByNeed.get(e.to).add(e.from);
    }
    if (e.type === 'MITIGATES' && strategyIds.has(e.from) && constraintIds.has(e.to)) {
      if (!strategiesByConstraint.has(e.to)) strategiesByConstraint.set(e.to, new Set());
      strategiesByConstraint.get(e.to).add(e.from);
    }
    if (e.type === 'VERIFIED_BY' && metricIds.has(e.to)) {
      if (needIds.has(e.from)) {
        if (!directMetricsByNeed.has(e.from)) directMetricsByNeed.set(e.from, new Set());
        directMetricsByNeed.get(e.from).add(e.to);
      } else if (constraintIds.has(e.from)) {
        if (!directMetricsByConstraint.has(e.from)) directMetricsByConstraint.set(e.from, new Set());
        directMetricsByConstraint.get(e.from).add(e.to);
      } else if (strategyIds.has(e.from)) {
        if (!metricsByStrategy.has(e.from)) metricsByStrategy.set(e.from, new Set());
        metricsByStrategy.get(e.from).add(e.to);
      }
    }
  }

  function getReachableMetricsForNeed(needId) {
    const reach = new Set(directMetricsByNeed.get(needId) ?? []);
    for (const sid of strategiesByNeed.get(needId) ?? []) {
      for (const mid of metricsByStrategy.get(sid) ?? []) reach.add(mid);
    }
    return reach;
  }

  function getReachableMetricsForConstraint(constraintId) {
    const reach = new Set(directMetricsByConstraint.get(constraintId) ?? []);
    for (const sid of strategiesByConstraint.get(constraintId) ?? []) {
      for (const mid of metricsByStrategy.get(sid) ?? []) reach.add(mid);
    }
    return reach;
  }

  return {
    ruleById,
    plugins,
    needs,
    constraints,
    strategies,
    metrics,
    metaMechanisms,
    rm,
    edges,
    tensions,
    serialChains,
    weakRelations,
    pokaYokeRules,
    pokaYokeFindings,
    pluginIds,
    needIds,
    constraintIds,
    strategyIds,
    metricIds,
    mmIds,
    tensionIds,
    serialChainIds,
    weakRelationIds,
    ruleIds,
    findingIds,
    graphNodeIds,
    edgeById,
    pluginById,
    needById,
    constraintById,
    strategyById,
    metricById,
    mmById,
    findingById,
    strategiesByNeed,
    strategiesByConstraint,
    directMetricsByNeed,
    directMetricsByConstraint,
    metricsByStrategy,
    getReachableMetricsForNeed,
    getReachableMetricsForConstraint,
  };
}

// ---------------------------------------------------------------------------
// PYR-02: Zero-Redundancy Referential Integrity & Anti-Drift
// ---------------------------------------------------------------------------
function runPyr02(ctx) {
  const violations = [];
  const seenIds = new Map();

  function registerId(id, sourceLabel) {
    if (!isNonEmptyString(id)) return;
    if (seenIds.has(id)) {
      violations.push(`Duplicate ID "${id}" in ${sourceLabel} (already declared in ${seenIds.get(id)})`);
    } else {
      seenIds.set(id, sourceLabel);
    }
  }

  for (const x of ctx.plugins) registerId(x.id, 'human-needs.json#plugins');
  for (const x of ctx.needs) registerId(x.id, 'human-needs.json#needs');
  for (const x of ctx.constraints) registerId(x.id, 'objective-constraints.json#constraints');
  for (const x of ctx.strategies) registerId(x.id, 'current-strategies.json#strategies');
  for (const x of ctx.metrics) registerId(x.id, 'verifiable-metrics.json#metrics');
  for (const x of ctx.metaMechanisms) registerId(x.id, 'meta-mechanisms.json#metaMechanisms');
  for (const x of ctx.tensions) registerId(x.id, 'relation-map.json#tensions');
  for (const x of ctx.serialChains) registerId(x.id, 'relation-map.json#serialChains');
  for (const x of ctx.weakRelations) registerId(x.id, 'relation-map.json#weakRelations');
  for (const x of ctx.pokaYokeRules) registerId(x.id, 'relation-map.json#pokaYokeRules');
  for (const x of ctx.pokaYokeFindings) registerId(x.id, 'relation-map.json#pokaYokeFindings');
  for (const x of ctx.edges) registerId(x.id, 'relation-map.json#edges');

  // Check declared edgeTypes array: 0 unknown, 0 forbidden legacy (incl. OWNED_BY)
  let ownedByEdgesCount = 0;
  for (const et of ctx.rm.edgeTypes ?? []) {
    if (FORBIDDEN_LEGACY_EDGE_TYPES.has(et)) {
      violations.push(`relation-map.json#edgeTypes contains forbidden v1 legacy edge type "${et}"`);
    } else if (!ALLOWED_EDGE_TYPES.has(et)) {
      violations.push(`relation-map.json#edgeTypes contains unknown edge type "${et}"`);
    }
  }

  // Check plugin refs across entities
  for (const n of ctx.needs) {
    for (const pid of n.targetPlugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`Need ${n.id}: unresolved targetPlugin "${pid}"`);
    }
  }
  for (const c of ctx.constraints) {
    for (const pid of c.affectedPlugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`Constraint ${c.id}: unresolved affectedPlugin "${pid}"`);
    }
  }
  for (const s of ctx.strategies) {
    for (const pid of s.plugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`Strategy ${s.id}: unresolved plugin "${pid}"`);
    }
  }
  for (const m of ctx.metrics) {
    for (const pid of m.plugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`Metric ${m.id}: unresolved plugin "${pid}"`);
    }
  }
  for (const mm of ctx.metaMechanisms) {
    for (const pid of mm.targetPlugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`MetaMechanism ${mm.id}: unresolved targetPlugin "${pid}"`);
    }
    for (const fid of mm.absorbedFindings ?? []) {
      if (!ctx.findingIds.has(fid)) violations.push(`MetaMechanism ${mm.id}: unresolved absorbedFinding "${fid}"`);
    }
  }

  const isLayer = (id, allowedLayers) => {
    if (allowedLayers.includes('P') && ctx.pluginIds.has(id)) return true;
    if (allowedLayers.includes('N') && ctx.needIds.has(id)) return true;
    if (allowedLayers.includes('C') && ctx.constraintIds.has(id)) return true;
    if (allowedLayers.includes('S') && ctx.strategyIds.has(id)) return true;
    if (allowedLayers.includes('M') && ctx.metricIds.has(id)) return true;
    if (allowedLayers.includes('MM') && ctx.mmIds.has(id)) return true;
    if (allowedLayers.includes('T') && ctx.tensionIds.has(id)) return true;
    if (allowedLayers.includes('PYF') && ctx.findingIds.has(id)) return true;
    return false;
  };

  const EDGE_ENDPOINT_CONTRACTS = {
    SATISFIES: { from: ['S'], to: ['N'] },
    CONSTRAINED_BY: { from: ['N', 'S'], to: ['C'] },
    MITIGATES: { from: ['S'], to: ['C'] },
    VERIFIED_BY: { from: ['S', 'C', 'N'], to: ['M'] },
    CONFLICTS_WITH: { from: ['N', 'C'], to: ['N', 'C'] },
    RECONCILED_BY: { from: ['T'], to: ['S'] },
    FORBIDS_SOURCE_COUPLING: { from: ['P'], to: ['P'] },
    ALLOWS_ONEWAY_PROTOCOL: { from: ['P'], to: ['P'] },
    FORBIDS_RUNTIME_CALL: { from: ['P'], to: ['P'] },
    MUST_ACK_BEFORE: { from: ['P', 'S'], to: ['P', 'S'] },
    WEAK_OPTIONAL_DEP: { from: ['P', 'S'], to: ['P', 'S'] },
    ROOT_CAUSED_BY: { from: ['PYF'], to: ['MM'] },
    ELEVATED_TO_MM: { from: ['M'], to: ['MM'] },
  };

  const edgeSignatures = new Map();
  const mitigatesScPairs = new Map();
  const constrainedScPairs = new Map();
  let invalidEdgeTypes = 0;
  let danglingEdgeRefs = 0;
  let endpointTypingErrors = 0;
  let duplicateScPairs = 0;

  for (const e of ctx.edges) {
    if (e.type === 'OWNED_BY') {
      ownedByEdgesCount++;
      violations.push(`Edge ${e.id}: forbidden redundant OWNED_BY edge (${e.from} -> ${e.to})`);
    } else if (!ALLOWED_EDGE_TYPES.has(e.type)) {
      invalidEdgeTypes++;
      violations.push(`Edge ${e.id}: disallowed type "${e.type}"`);
    }

    const fromOk = ctx.graphNodeIds.has(e.from);
    const toOk = ctx.graphNodeIds.has(e.to);
    if (!fromOk) {
      danglingEdgeRefs++;
      violations.push(`Edge ${e.id}: unresolved "from" reference "${e.from}"`);
    }
    if (!toOk) {
      danglingEdgeRefs++;
      violations.push(`Edge ${e.id}: unresolved "to" reference "${e.to}"`);
    }

    const contract = EDGE_ENDPOINT_CONTRACTS[e.type];
    if (contract && fromOk && toOk) {
      if (!isLayer(e.from, contract.from) || !isLayer(e.to, contract.to)) {
        endpointTypingErrors++;
        violations.push(
          `Edge ${e.id} (${e.type}): endpoint typing mismatch (${e.from} -> ${e.to}; expected [${contract.from.join('|')}] -> [${contract.to.join('|')}])`
        );
      }
    }

    const sig = `${e.from}|${e.type}|${e.to}`;
    if (edgeSignatures.has(sig)) {
      violations.push(
        `Edge ${e.id}: duplicate edge (${e.from} -[${e.type}]-> ${e.to}) already defined by ${edgeSignatures.get(sig)}`
      );
    } else {
      edgeSignatures.set(sig, e.id);
    }

    if (e.type === 'MITIGATES' && ctx.strategyIds.has(e.from) && ctx.constraintIds.has(e.to)) {
      mitigatesScPairs.set(`${e.from}|${e.to}`, e.id);
    }
    if (e.type === 'CONSTRAINED_BY' && ctx.strategyIds.has(e.from) && ctx.constraintIds.has(e.to)) {
      constrainedScPairs.set(`${e.from}|${e.to}`, e.id);
    }
  }

  // Zero duplicate (S, C) pairs across MITIGATES & CONSTRAINED_BY
  for (const [pair, mitEdgeId] of mitigatesScPairs.entries()) {
    if (constrainedScPairs.has(pair)) {
      duplicateScPairs++;
      violations.push(
        `Duplicate (S, C) pair ${pair} appears in both MITIGATES (${mitEdgeId}) and CONSTRAINED_BY (${constrainedScPairs.get(pair)})`
      );
    }
  }

  // Zero duplicated arrays inside tensions[] (Single-Source Anti-Drift)
  let tensionDuplicateFieldsCount = 0;
  for (const t of ctx.tensions) {
    if (!ctx.needIds.has(t.sideA) && !ctx.constraintIds.has(t.sideA)) {
      violations.push(`Tension ${t.id}: sideA "${t.sideA}" is not a declared N-* or C-* entity`);
    }
    if (!ctx.needIds.has(t.sideB) && !ctx.constraintIds.has(t.sideB)) {
      violations.push(`Tension ${t.id}: sideB "${t.sideB}" is not a declared N-* or C-* entity`);
    }
    for (const forbiddenKey of FORBIDDEN_TENSION_DUPLICATE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(t, forbiddenKey)) {
        tensionDuplicateFieldsCount++;
        violations.push(`Tension ${t.id}: contains forbidden duplicated drift-prone field "${forbiddenKey}"`);
      }
    }
    for (const k of Object.keys(t)) {
      if (!ALLOWED_TENSION_KEYS.has(k) && !FORBIDDEN_TENSION_DUPLICATE_KEYS.includes(k)) {
        violations.push(`Tension ${t.id}: unexpected extra key "${k}" (single-source tensions allow only ${[...ALLOWED_TENSION_KEYS].join(', ')})`);
      }
    }
  }

  // Check serialChains references & edgeId binding
  for (const sc of ctx.serialChains) {
    if (!ctx.graphNodeIds.has(sc.fromNode)) violations.push(`SerialChain ${sc.id}: unresolved fromNode "${sc.fromNode}"`);
    if (!ctx.graphNodeIds.has(sc.toNode)) violations.push(`SerialChain ${sc.id}: unresolved toNode "${sc.toNode}"`);
    const edge = ctx.edgeById.get(sc.edgeId);
    if (!edge || edge.type !== 'MUST_ACK_BEFORE') {
      violations.push(`SerialChain ${sc.id}: edgeId "${sc.edgeId}" does not resolve to a MUST_ACK_BEFORE edge`);
    } else if (edge.from !== sc.fromNode || edge.to !== sc.toNode) {
      violations.push(
        `SerialChain ${sc.id}: edgeId ${sc.edgeId} endpoints (${edge.from}->${edge.to}) mismatch (${sc.fromNode}->${sc.toNode})`
      );
    }
    for (const pid of sc.plugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`SerialChain ${sc.id}: unresolved plugin "${pid}"`);
    }
    for (const fid of sc.linkedFindings ?? []) {
      if (!ctx.findingIds.has(fid)) violations.push(`SerialChain ${sc.id}: unresolved linkedFinding "${fid}"`);
    }
  }

  // Check weakRelations references & edgeId binding
  for (const wr of ctx.weakRelations) {
    if (!ctx.graphNodeIds.has(wr.fromNode)) violations.push(`WeakRelation ${wr.id}: unresolved fromNode "${wr.fromNode}"`);
    if (!ctx.graphNodeIds.has(wr.toNode)) violations.push(`WeakRelation ${wr.id}: unresolved toNode "${wr.toNode}"`);
    const edge = ctx.edgeById.get(wr.edgeId);
    if (!edge || edge.type !== 'WEAK_OPTIONAL_DEP') {
      violations.push(`WeakRelation ${wr.id}: edgeId "${wr.edgeId}" does not resolve to a WEAK_OPTIONAL_DEP edge`);
    } else if (edge.from !== wr.fromNode || edge.to !== wr.toNode) {
      violations.push(
        `WeakRelation ${wr.id}: edgeId ${wr.edgeId} endpoints (${edge.from}->${edge.to}) mismatch (${wr.fromNode}->${wr.toNode})`
      );
    }
    for (const pid of wr.plugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`WeakRelation ${wr.id}: unresolved plugin "${pid}"`);
    }
    for (const fid of wr.linkedFindings ?? []) {
      if (!ctx.findingIds.has(fid)) violations.push(`WeakRelation ${wr.id}: unresolved linkedFinding "${fid}"`);
    }
  }

  // Check findings references
  for (const f of ctx.pokaYokeFindings) {
    if (!ctx.mmIds.has(f.metaMechanismId)) {
      violations.push(`Finding ${f.id}: unresolved metaMechanismId "${f.metaMechanismId}"`);
    }
    for (const pid of f.affectedPlugins ?? []) {
      if (!ctx.pluginIds.has(pid)) violations.push(`Finding ${f.id}: unresolved affectedPlugin "${pid}"`);
    }
    for (const nid of f.relatedNodes ?? []) {
      if (!ctx.graphNodeIds.has(nid)) violations.push(`Finding ${f.id}: unresolved relatedNode "${nid}"`);
    }
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-02',
    violations,
    violations.length === 0
      ? `0 duplicate IDs across ${seenIds.size} entities/edges; 0 OWNED_BY edges (down from 136); 0 duplicate (S,C) pairs; 0 tension drift arrays; 100% refs valid (${ctx.edges.length} edges).`
      : `${violations.length} referential integrity / redundancy violation(s).`,
    {
      totalUniqueIds: seenIds.size,
      totalEdgesChecked: ctx.edges.length,
      ownedByEdgesCount,
      duplicateScPairs,
      tensionDuplicateFieldsCount,
      invalidEdgeTypes,
      danglingEdgeRefs,
      endpointTypingErrors,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-03: Need Traceability & Finding-Metric Reachability Consistency
// ---------------------------------------------------------------------------
function runPyr03(ctx) {
  const violations = [];
  const coverage = [];

  for (const n of ctx.needs) {
    const sats = [...(ctx.strategiesByNeed.get(n.id) ?? [])];
    const reachableMetrics = ctx.getReachableMetricsForNeed(n.id);

    if (sats.length === 0) {
      violations.push(`Need ${n.id} (${n.title}): has 0 incoming SATISFIES edges from S-*`);
    }
    if (reachableMetrics.size === 0) {
      violations.push(`Need ${n.id} (${n.title}): reaches 0 verifiable metrics M-* (directly or via S -> M)`);
    }
    coverage.push({
      id: n.id,
      priority: n.priority,
      satisfyingStrategies: sats.length,
      reachableMetrics: reachableMetrics.size,
    });
  }

  // Finding-Metric Reachability Consistency:
  // For every active PYF-* listing Need N-* AND Metric M-* in relatedNodes, M-* must be reachable from N-*.
  let findingNeedMetricPairsChecked = 0;
  let disconnectedPairsCount = 0;

  for (const f of ctx.pokaYokeFindings) {
    if (f.status === 'verified_guarded') continue;
    const relatedNeeds = (f.relatedNodes ?? []).filter((id) => ctx.needIds.has(id));
    const relatedMetrics = (f.relatedNodes ?? []).filter((id) => ctx.metricIds.has(id));
    for (const nid of relatedNeeds) {
      const reachable = ctx.getReachableMetricsForNeed(nid);
      for (const mid of relatedMetrics) {
        findingNeedMetricPairsChecked++;
        if (!reachable.has(mid)) {
          disconnectedPairsCount++;
          violations.push(
            `Finding ${f.id} (${f.severity}/${f.status}): lists both ${nid} and ${mid} in relatedNodes, but ${mid} is NOT reachable from ${nid} via N <- S -> M`
          );
        }
      }
    }
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-03',
    violations,
    violations.length === 0
      ? `All ${ctx.needs.length}/${ctx.needs.length} needs satisfy N->S->M; 100% of ${findingNeedMetricPairsChecked}/${findingNeedMetricPairsChecked} active PYF (N,M) pairs are transitively reachable (0 disconnect bugs).`
      : `${violations.length} need traceability or finding-metric reachability violation(s).`,
    {
      totalNeeds: ctx.needs.length,
      minSatisfyingStrategies: coverage.length ? Math.min(...coverage.map((c) => c.satisfyingStrategies)) : 0,
      minReachableMetrics: coverage.length ? Math.min(...coverage.map((c) => c.reachableMetrics)) : 0,
      findingNeedMetricPairsChecked,
      disconnectedPairsCount,
      perNeed: coverage,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-04: Objective Constraint Enforcement
// ---------------------------------------------------------------------------
function runPyr04(ctx) {
  const violations = [];
  const coverage = [];

  for (const c of ctx.constraints) {
    const mits = [...(ctx.strategiesByConstraint.get(c.id) ?? [])];
    const reachableMetrics = ctx.getReachableMetricsForConstraint(c.id);

    if (mits.length === 0) {
      violations.push(`Constraint ${c.id} (${c.title}): has 0 incoming MITIGATES edges from S-*`);
    }
    if (reachableMetrics.size === 0) {
      violations.push(`Constraint ${c.id} (${c.title}): reaches 0 verifiable metrics M-* via S -> M`);
    }
    coverage.push({
      id: c.id,
      severity: c.severity,
      mitigatingStrategies: mits.length,
      reachableMetrics: reachableMetrics.size,
    });
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-04',
    violations,
    violations.length === 0
      ? `All ${ctx.constraints.length}/${ctx.constraints.length} constraints have >= 1 MITIGATES strategy and reach >= 1 M-* metric.`
      : `${violations.length} unmitigated or unverified constraint violation(s).`,
    {
      totalConstraints: ctx.constraints.length,
      minMitigatingStrategies: coverage.length ? Math.min(...coverage.map((c) => c.mitigatingStrategies)) : 0,
      minReachableMetrics: coverage.length ? Math.min(...coverage.map((c) => c.reachableMetrics)) : 0,
      perConstraint: coverage,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-05: Anti-Gold-Plating, Anti-Untested & pluginMaturity Transparency
// ---------------------------------------------------------------------------
function runPyr05(ctx) {
  const violations = [];
  const satByS = new Map();
  const mitByS = new Map();

  for (const e of ctx.edges) {
    if (e.type === 'SATISFIES' && ctx.strategyIds.has(e.from) && ctx.needIds.has(e.to)) {
      if (!satByS.has(e.from)) satByS.set(e.from, new Set());
      satByS.get(e.from).add(e.to);
    }
    if (e.type === 'MITIGATES' && ctx.strategyIds.has(e.from) && ctx.constraintIds.has(e.to)) {
      if (!mitByS.has(e.from)) mitByS.set(e.from, new Set());
      mitByS.get(e.from).add(e.to);
    }
  }

  let goldPlated = 0;
  let untested = 0;
  let maturityErrors = 0;
  let hiddenGapStrategies = 0;
  const asymmetricStrategies = [];

  for (const s of ctx.strategies) {
    const satCount = satByS.get(s.id)?.size ?? 0;
    const mitCount = mitByS.get(s.id)?.size ?? 0;
    const verMetricIds = [...(ctx.metricsByStrategy.get(s.id) ?? [])];

    if (satCount === 0 && mitCount === 0) {
      goldPlated++;
      violations.push(`Strategy ${s.id} (${s.title}): gold-plating — 0 outgoing SATISFIES and 0 outgoing MITIGATES`);
    }
    if (verMetricIds.length === 0) {
      untested++;
      violations.push(`Strategy ${s.id} (${s.title}): untested — 0 outgoing VERIFIED_BY edges to M-*`);
    }

    const pm = s.pluginMaturity ?? {};
    const declaredPlugins = new Set(s.plugins ?? []);
    const activeStatuses = new Set();
    const gapPlugins = [];

    for (const pid of declaredPlugins) {
      const val = pm[pid];
      if (!ALLOWED_PLUGIN_MATURITIES.has(val)) {
        maturityErrors++;
        violations.push(
          `Strategy ${s.id}: pluginMaturity["${pid}"] missing or invalid ("${val}") for declared plugin`
        );
      } else if (val === 'not_applicable') {
        maturityErrors++;
        violations.push(
          `Strategy ${s.id}: plugin "${pid}" is listed in plugins[] but marked "not_applicable" in pluginMaturity`
        );
      } else {
        activeStatuses.add(val);
        if (val === 'gap') gapPlugins.push(pid);
      }
    }

    for (const [pid, val] of Object.entries(pm)) {
      if (!ctx.pluginIds.has(pid)) {
        maturityErrors++;
        violations.push(`Strategy ${s.id}: pluginMaturity references unknown plugin "${pid}"`);
      } else if (!ALLOWED_PLUGIN_MATURITIES.has(val)) {
        maturityErrors++;
        violations.push(`Strategy ${s.id}: pluginMaturity["${pid}"] has invalid enum "${val}"`);
      } else if (!declaredPlugins.has(pid) && val !== 'not_applicable') {
        maturityErrors++;
        violations.push(
          `Strategy ${s.id}: pluginMaturity["${pid}"]="${val}" but "${pid}" is absent from plugins[]`
        );
      }
    }

    if (activeStatuses.size > 1) {
      asymmetricStrategies.push({
        strategyId: s.id,
        title: s.title,
        pluginMaturity: pm,
      });
    }

    // No strategy with any "gap" plugin may hide behind 100% verified metrics
    if (gapPlugins.length > 0 && verMetricIds.length > 0) {
      const verMetrics = verMetricIds.map((id) => ctx.metricById.get(id)).filter(Boolean);
      const hasNonVerifiedMetric = verMetrics.some((m) => m.status !== 'verified');
      if (!hasNonVerifiedMetric) {
        hiddenGapStrategies++;
        violations.push(
          `Strategy ${s.id}: has gap plugin(s) [${gapPlugins.join(', ')}] in pluginMaturity but ALL linked metrics [${verMetricIds.join(', ')}] claim status="verified"`
        );
      }
    }
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-05',
    violations,
    violations.length === 0
      ? `All ${ctx.strategies.length}/${ctx.strategies.length} strategies justified & verified; 100% valid pluginMaturity (${asymmetricStrategies.length} asymmetric strategies transparently exposed, 0 gap-hiding claims).`
      : `${violations.length} strategy justification / pluginMaturity transparency violation(s).`,
    {
      totalStrategies: ctx.strategies.length,
      goldPlatedStrategies: goldPlated,
      untestedStrategies: untested,
      maturityErrors,
      hiddenGapStrategies,
      asymmetricStrategiesCount: asymmetricStrategies.length,
      asymmetricStrategies,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-06: Anti-Vanity Metric & No Fake-Verified Manual Prose
// ---------------------------------------------------------------------------
function runPyr06(ctx) {
  const violations = [];
  const incomingByMetric = new Map();

  for (const e of ctx.edges) {
    if (
      e.type === 'VERIFIED_BY' &&
      ctx.metricIds.has(e.to) &&
      (ctx.strategyIds.has(e.from) || ctx.constraintIds.has(e.from) || ctx.needIds.has(e.from))
    ) {
      if (!incomingByMetric.has(e.to)) incomingByMetric.set(e.to, new Set());
      incomingByMetric.get(e.to).add(e.from);
    }
  }

  let vanityCount = 0;
  let fakeVerifiedManualCount = 0;
  let tierStatusMismatchCount = 0;

  for (const m of ctx.metrics) {
    const refs = incomingByMetric.get(m.id)?.size ?? 0;
    if (refs === 0) {
      vanityCount++;
      violations.push(`Metric ${m.id} (${m.title}): vanity metric — 0 incoming VERIFIED_BY edges`);
    }
    if (m.verificationTier === 'manual_review' && m.status !== 'manual_only') {
      fakeVerifiedManualCount++;
      violations.push(
        `Metric ${m.id} (${m.title}): verificationTier="manual_review" MUST have status="manual_only", got "${m.status}"`
      );
    }
    if (m.status === 'manual_only' && m.verificationTier !== 'manual_review') {
      tierStatusMismatchCount++;
      violations.push(
        `Metric ${m.id}: status="manual_only" should pair with verificationTier="manual_review", got "${m.verificationTier}"`
      );
    }
    if (m.verificationTier === 'missing' && m.status === 'verified') {
      tierStatusMismatchCount++;
      violations.push(`Metric ${m.id}: verificationTier="missing" cannot claim status="verified"`);
    }
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-06',
    violations,
    violations.length === 0
      ? `All ${ctx.metrics.length}/${ctx.metrics.length} metrics anchored (>=1 VERIFIED_BY), valid 4-state status & verificationTier, 0 fake-verified manual prose.`
      : `${violations.length} vanity metric or fake-verified manual prose violation(s).`,
    {
      totalMetrics: ctx.metrics.length,
      vanityMetrics: vanityCount,
      fakeVerifiedManualCount,
      tierStatusMismatchCount,
      minIncomingVerifications: ctx.metrics.length
        ? Math.min(...ctx.metrics.map((m) => incomingByMetric.get(m.id)?.size ?? 0))
        : 0,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-07: Realistic 4+1 Pillar Coverage Without Forced Smearing
// ---------------------------------------------------------------------------
function runPyr07(ctx) {
  const violations = [];
  const matrix = {};

  for (const p of ctx.plugins) {
    const nIds = ctx.needs.filter((n) => (n.targetPlugins ?? []).includes(p.id)).map((n) => n.id);
    const cIds = ctx.constraints.filter((c) => (c.affectedPlugins ?? []).includes(p.id)).map((c) => c.id);
    const sIds = ctx.strategies.filter((s) => (s.plugins ?? []).includes(p.id)).map((s) => s.id);
    const mIds = ctx.metrics.filter((m) => (m.plugins ?? []).includes(p.id)).map((m) => m.id);
    const fIds = ctx.pokaYokeFindings.filter((f) => (f.affectedPlugins ?? []).includes(p.id)).map((f) => f.id);

    const maturityCounts = { enforced: 0, partial: 0, gap: 0 };
    for (const s of ctx.strategies) {
      if ((s.plugins ?? []).includes(p.id)) {
        const st = s.pluginMaturity?.[p.id];
        if (maturityCounts[st] !== undefined) maturityCounts[st]++;
      }
    }

    matrix[p.id] = {
      name: p.name,
      pillar: p.pillar,
      N: nIds.length,
      C: cIds.length,
      S: sIds.length,
      M: mIds.length,
      findings: fIds.length,
      p0Findings: ctx.pokaYokeFindings.filter(
        (f) => f.severity === 'P0' && (f.affectedPlugins ?? []).includes(p.id)
      ).length,
      strategyMaturity: maturityCounts,
      fullStack: nIds.length > 0 && cIds.length > 0 && sIds.length > 0 && mIds.length > 0,
    };
  }

  for (const pid of ALL_PLUGINS_EXPECTED) {
    const row = matrix[pid];
    if (!row) {
      violations.push(`Expected 4+1 pillar/boundary ${pid} missing from plugins registry`);
      continue;
    }
    for (const layer of ['N', 'C', 'S', 'M']) {
      if (row[layer] === 0) {
        violations.push(`Plugin ${pid} (${row.name}) has 0 participation in layer ${layer}`);
      }
    }
  }

  // Anti-smearing verification: N-12 (Cold-Start, Single-Instance & .exe Upgrade Safety) excludes P-LC
  const n12 = ctx.needById.get('N-12');
  const n12ExcludesPlc = Boolean(n12 && !(n12.targetPlugins ?? []).includes('P-LC'));
  if (n12 && !n12ExcludesPlc) {
    violations.push('Need N-12 artificially smears P-LC (live-canvas has no fixed port or native .exe lock)');
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-07',
    violations,
    violations.length === 0
      ? `All 4+1 plugins (${ALL_PLUGINS_EXPECTED.join(', ')}) participate legitimately across N, C, S, M; anti-smearing verified (N-12 excludes P-LC).`
      : `${violations.length} 4+1 pillar coverage / smearing violation(s).`,
    {
      expectedPlugins: ALL_PLUGINS_EXPECTED,
      corePillars: CORE_PILLARS,
      n12ExcludesPlc,
      pillarMatrix: matrix,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-08: Single-Source Dialectical Tension Reconciliation
// ---------------------------------------------------------------------------
function runPyr08(ctx) {
  const violations = [];

  const reconciledByTension = new Map();
  const conflictEdgesByPair = new Map();
  const conflictEdges = [];

  for (const e of ctx.edges) {
    if (e.type === 'RECONCILED_BY' && ctx.tensionIds.has(e.from) && ctx.strategyIds.has(e.to)) {
      if (!reconciledByTension.has(e.from)) reconciledByTension.set(e.from, new Set());
      reconciledByTension.get(e.from).add(e.to);
    }
    if (e.type === 'CONFLICTS_WITH') {
      conflictEdges.push(e);
      const pk = undirectedPairKey(e.from, e.to);
      if (!conflictEdgesByPair.has(pk)) conflictEdgesByPair.set(pk, []);
      conflictEdgesByPair.get(pk).push(e);
    }
  }

  const matchedConflictEdgeIds = new Set();
  let hasC09VsC16Tension = false;
  const derivedTensions = [];

  for (const t of ctx.tensions) {
    const pk = undirectedPairKey(t.sideA, t.sideB);
    const matchingEdges = conflictEdgesByPair.get(pk) ?? [];
    if (matchingEdges.length === 0) {
      violations.push(
        `Tension ${t.id} (${t.sideA} vs ${t.sideB}): no matching CONFLICTS_WITH edge connects sideA and sideB`
      );
    } else {
      for (const ce of matchingEdges) matchedConflictEdgeIds.add(ce.id);
    }

    const isC09Side = t.sideA === 'C-09' || t.sideB === 'C-09';
    const isC16Side =
      (typeof t.sideA === 'string' && t.sideA.startsWith('C-16')) ||
      (typeof t.sideB === 'string' && t.sideB.startsWith('C-16'));
    if (isC09Side && isC16Side) {
      hasC09VsC16Tension = true;
    }

    const reconcilingStrats = [...(reconciledByTension.get(t.id) ?? [])];
    if (reconcilingStrats.length === 0) {
      violations.push(`Tension ${t.id}: 0 outgoing RECONCILED_BY edges to S-*`);
    }

    const reachableMetrics = new Set();
    for (const sid of reconcilingStrats) {
      for (const mid of ctx.metricsByStrategy.get(sid) ?? []) reachableMetrics.add(mid);
    }
    if (reachableMetrics.size === 0) {
      violations.push(`Tension ${t.id}: reconciling strategies [${reconcilingStrats.join(', ')}] reach 0 M-* metrics`);
    }

    derivedTensions.push({
      id: t.id,
      sideA: t.sideA,
      sideB: t.sideB,
      status: t.status,
      conflictEdgeIds: matchingEdges.map((e) => e.id),
      reconcilingStrategies: reconcilingStrats.sort(),
      derivedMetrics: [...reachableMetrics].sort(),
    });
  }

  for (const ce of conflictEdges) {
    if (!matchedConflictEdgeIds.has(ce.id)) {
      violations.push(
        `CONFLICTS_WITH edge ${ce.id} (${ce.from} <-> ${ce.to}) has no backing single-source tension T-*`
      );
    }
  }

  if (!hasC09VsC16Tension) {
    violations.push('Missing mandatory dialectical tension reconciling C-09 (Zero Source Coupling) vs C-16* (Cross-Repo Contract Drift)');
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-08',
    violations,
    violations.length === 0
      ? `All ${ctx.tensions.length}/${ctx.tensions.length} single-source tensions (incl. C-09 vs C-16a) map 1:1 to ${conflictEdges.length} CONFLICTS_WITH edges, reconciled by S-* and verified by M-*.`
      : `${violations.length} single-source tension reconciliation violation(s).`,
    {
      totalTensions: ctx.tensions.length,
      totalConflictEdges: conflictEdges.length,
      totalReconciledByEdges: ctx.edges.filter((e) => e.type === 'RECONCILED_BY').length,
      hasC09VsC16Tension,
      derivedTensions,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-09: Directional Decoupling & Protocol Acyclicity
// ---------------------------------------------------------------------------
function runPyr09(ctx) {
  const violations = [];
  const allowedEdges = ctx.edges.filter((e) => e.type === 'ALLOWS_ONEWAY_PROTOCOL');
  const forbidRuntimeEdges = ctx.edges.filter((e) => e.type === 'FORBIDS_RUNTIME_CALL');
  const forbidSourceEdges = ctx.edges.filter((e) => e.type === 'FORBIDS_SOURCE_COUPLING');

  // 1. FORBIDS_SOURCE_COUPLING (undirected pairs)
  const forbiddenSourcePairs = new Map();
  for (const e of forbidSourceEdges) {
    if (!ctx.pluginIds.has(e.from) || !ctx.pluginIds.has(e.to)) {
      violations.push(`FORBIDS_SOURCE_COUPLING edge ${e.id} connects non-plugin nodes (${e.from}, ${e.to})`);
      continue;
    }
    if (e.from === e.to) {
      violations.push(`FORBIDS_SOURCE_COUPLING edge ${e.id} is a self-loop on ${e.from}`);
      continue;
    }
    forbiddenSourcePairs.set(undirectedPairKey(e.from, e.to), e.id);
  }

  // Ensure all 3 pairs among Pillars 1–3 are source-decoupled
  for (let i = 0; i < INDEPENDENT_PILLARS.length; i++) {
    for (let j = i + 1; j < INDEPENDENT_PILLARS.length; j++) {
      const a = INDEPENDENT_PILLARS[i];
      const b = INDEPENDENT_PILLARS[j];
      if (!forbiddenSourcePairs.has(undirectedPairKey(a, b))) {
        violations.push(`Missing FORBIDS_SOURCE_COUPLING shield between Pillars 1–3 pair (${a}, ${b})`);
      }
    }
  }

  // 2. FORBIDS_RUNTIME_CALL (directional a -> b)
  const forbiddenRuntimeDirected = new Map();
  for (const e of forbidRuntimeEdges) {
    if (!ctx.pluginIds.has(e.from) || !ctx.pluginIds.has(e.to)) {
      violations.push(`FORBIDS_RUNTIME_CALL edge ${e.id} connects non-plugin nodes (${e.from} -> ${e.to})`);
      continue;
    }
    if (e.from === e.to) {
      violations.push(`FORBIDS_RUNTIME_CALL edge ${e.id} is a self-loop on ${e.from}`);
      continue;
    }
    forbiddenRuntimeDirected.set(directedPairKey(e.from, e.to), e.id);
  }

  // 3. ALLOWS_ONEWAY_PROTOCOL (directional a -> b): strict DAG, 0 directional overlap, Pillars 1-3 inter-out-degree = 0
  const adj = new Map();
  const inDegree = new Map();
  for (const pid of ctx.pluginIds) {
    adj.set(pid, []);
    inDegree.set(pid, 0);
  }

  const independentSet = new Set(INDEPENDENT_PILLARS);
  let directionalOverlaps = 0;
  let pillar1to3CrossEdges = 0;

  for (const e of allowedEdges) {
    if (!ctx.pluginIds.has(e.from) || !ctx.pluginIds.has(e.to)) {
      violations.push(`ALLOWS_ONEWAY_PROTOCOL edge ${e.id} connects non-plugin nodes (${e.from} -> ${e.to})`);
      continue;
    }
    if (e.from === e.to) {
      violations.push(`ALLOWS_ONEWAY_PROTOCOL edge ${e.id} is a self-loop on ${e.from}`);
      continue;
    }
    const dk = directedPairKey(e.from, e.to);
    if (forbiddenRuntimeDirected.has(dk)) {
      directionalOverlaps++;
      violations.push(
        `Directional overlap: ALLOWS_ONEWAY_PROTOCOL (${e.id}: ${dk}) conflicts with FORBIDS_RUNTIME_CALL (${forbiddenRuntimeDirected.get(dk)})`
      );
    }
    if (independentSet.has(e.from) && independentSet.has(e.to)) {
      pillar1to3CrossEdges++;
      violations.push(
        `Pillar 1–3 runtime protocol violation: ${e.id} (${dk}) violates zero inter-out-degree among ${INDEPENDENT_PILLARS.join('/')}`
      );
    }
    adj.get(e.from).push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  // Kahn's topological sort
  const queue = [];
  const tempIn = new Map(inDegree);
  for (const [pid, deg] of tempIn.entries()) {
    if (deg === 0) queue.push(pid);
  }
  const topoOrder = [];
  while (queue.length > 0) {
    queue.sort();
    const u = queue.shift();
    topoOrder.push(u);
    for (const v of adj.get(u) ?? []) {
      tempIn.set(v, tempIn.get(v) - 1);
      if (tempIn.get(v) === 0) queue.push(v);
    }
  }

  const isDag = topoOrder.length === ctx.pluginIds.size;
  if (!isDag) {
    const cycleNodes = [...ctx.pluginIds].filter((pid) => !topoOrder.includes(pid));
    violations.push(`ALLOWS_ONEWAY_PROTOCOL graph contains a cycle involving: ${cycleNodes.join(', ')}`);
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-09',
    violations,
    violations.length === 0
      ? `0 directional overlaps (${allowedEdges.length} ALLOWS_ONEWAY_PROTOCOL vs ${forbidRuntimeEdges.length} FORBIDS_RUNTIME_CALL); ${forbidSourceEdges.length} FORBIDS_SOURCE_COUPLING shields; strict DAG [${topoOrder.join(' -> ')}]; Pillars 1–3 inter-out-degree = 0.`
      : `${violations.length} directional decoupling / acyclicity violation(s).`,
    {
      allowsOnewayProtocol: allowedEdges.map((e) => `${e.from} -> ${e.to}`),
      forbidsRuntimeCall: forbidRuntimeEdges.map((e) => `${e.from} -> ${e.to}`),
      forbidsSourceCoupling: forbidSourceEdges.map((e) => `${e.from} <-> ${e.to}`),
      directionalOverlaps,
      isStrictDag: isDag,
      topologicalOrder: topoOrder,
      pillar1to3CrossEdges,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-10: Real Filesystem Evidence Anchor Verification
// ---------------------------------------------------------------------------
function runPyr10(ctx) {
  const violations = [];
  const allRefs = [];
  const uniqueStatus = new Map();

  function verifyEvidenceList(ownerId, paths) {
    for (const relPath of paths ?? []) {
      allRefs.push({ ownerId, relPath });
      if (!isNonEmptyString(relPath)) {
        violations.push(`${ownerId}: empty evidencePath entry`);
        continue;
      }
      if (path.isAbsolute(relPath)) {
        violations.push(`${ownerId}: evidencePath must be relative to workspace root, got "${relPath}"`);
        continue;
      }
      const absPath = path.resolve(WORKSPACE_ROOT, relPath);
      const relCheck = path.relative(WORKSPACE_ROOT, absPath);
      if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        violations.push(`${ownerId}: evidencePath escapes workspace root: "${relPath}"`);
        continue;
      }

      if (!uniqueStatus.has(relPath)) {
        const exists = fs.existsSync(absPath);
        let kind = 'missing';
        let bytes = 0;
        let nonEmptyCode = true;
        let contentError = null;
        if (exists) {
          const stat = fs.statSync(absPath);
          kind = stat.isDirectory() ? 'dir' : 'file';
          if (kind === 'file') {
            bytes = stat.size;
            if (bytes === 0) {
              nonEmptyCode = false;
              contentError = '0-byte empty file';
            } else {
              const ext = path.extname(absPath).toLowerCase();
              const text = fs.readFileSync(absPath, 'utf8');
              if (ext === '.json') {
                try {
                  const cleaned = text.replace(/^\uFEFF/, '');
                  if (!cleaned.trim()) {
                    nonEmptyCode = false;
                    contentError = 'whitespace-only JSON file';
                  } else {
                    JSON.parse(cleaned);
                  }
                } catch (err) {
                  nonEmptyCode = false;
                  contentError = `invalid JSON (${err.message})`;
                }
              } else if (
                ['.rs', '.mjs', '.js', '.cjs', '.ts', '.html', '.htm', '.css', '.ps1', '.py'].includes(ext)
              ) {
                const stripped = stripCommentsLexical(text, ext).trim();
                if (stripped.length === 0) {
                  nonEmptyCode = false;
                  contentError = 'whitespace-only or comment-only source file';
                }
              } else if (text.trim().length === 0) {
                nonEmptyCode = false;
                contentError = 'whitespace-only file';
              }
            }
          }
        }
        uniqueStatus.set(relPath, { exists, kind, bytes, nonEmptyCode, contentError, absPath });
      }

      const st = uniqueStatus.get(relPath);
      if (!st.exists) {
        violations.push(`${ownerId}: evidencePath does NOT exist on disk: "${relPath}"`);
      } else if (st.kind === 'file' && !st.nonEmptyCode) {
        violations.push(`${ownerId}: evidencePath failed non-empty source check (${st.contentError}): "${relPath}"`);
      }
    }
  }

  for (const s of ctx.strategies) verifyEvidenceList(s.id, s.evidencePaths);
  for (const m of ctx.metrics) verifyEvidenceList(m.id, m.evidencePaths);

  const uniqueTotal = uniqueStatus.size;
  const uniqueVerified = [...uniqueStatus.values()].filter((v) => v.exists).length;
  const uniqueMissing = uniqueTotal - uniqueVerified;

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-10',
    violations,
    violations.length === 0
      ? `100% filesystem anchors verified: ${allRefs.length}/${allRefs.length} refs (${uniqueVerified}/${uniqueTotal} unique paths) exist under workspace root.`
      : `${violations.length} missing or invalid evidencePath anchor(s).`,
    {
      totalEvidenceRefs: allRefs.length,
      uniqueEvidencePaths: uniqueTotal,
      uniqueVerifiedPaths: uniqueVerified,
      uniqueMissingPaths: uniqueMissing,
    }
  );
}

// ---------------------------------------------------------------------------
// PYR-11: Honest Gap & Meta-Mechanism MM-01..MM-06 Linkage
// ---------------------------------------------------------------------------
function runPyr11(ctx) {
  const violations = [];

  const findingsByMetric = new Map();
  const rootCauseEdgesByFinding = new Map();

  for (const e of ctx.edges) {
    if (e.type === 'ROOT_CAUSED_BY' && ctx.findingIds.has(e.from) && ctx.mmIds.has(e.to)) {
      if (!rootCauseEdgesByFinding.has(e.from)) rootCauseEdgesByFinding.set(e.from, []);
      rootCauseEdgesByFinding.get(e.from).push(e.to);
    }
  }

  // Build mm.absorbedFindings map
  const mmDeclaredOwner = new Map();
  for (const mm of ctx.metaMechanisms) {
    for (const fid of mm.absorbedFindings ?? []) {
      if (mmDeclaredOwner.has(fid)) {
        violations.push(
          `Finding ${fid} is claimed in absorbedFindings by multiple MetaMechanisms (${mmDeclaredOwner.get(fid)} and ${mm.id})`
        );
      } else {
        mmDeclaredOwner.set(fid, mm.id);
      }
    }
  }

  for (const f of ctx.pokaYokeFindings) {
    for (const field of ['triggerScenario', 'blastRadius', 'recommendedFix']) {
      if (!isNonEmptyString(f[field])) {
        violations.push(`Finding ${f.id}: required honesty field "${field}" is empty`);
      }
    }
    for (const nid of f.relatedNodes ?? []) {
      if (ctx.metricIds.has(nid)) {
        if (!findingsByMetric.has(nid)) findingsByMetric.set(nid, []);
        findingsByMetric.get(nid).push(f);
      }
    }

    const rcTargets = rootCauseEdgesByFinding.get(f.id) ?? [];
    if (rcTargets.length === 0) {
      violations.push(`Finding ${f.id}: missing ROOT_CAUSED_BY edge to MM-*`);
    } else {
      if (!rcTargets.includes(f.metaMechanismId)) {
        violations.push(
          `Finding ${f.id}: metaMechanismId="${f.metaMechanismId}" disagrees with ROOT_CAUSED_BY edge target(s) [${rcTargets.join(', ')}]`
        );
      }
    }

    const absorbedBy = mmDeclaredOwner.get(f.id);
    if (!absorbedBy) {
      violations.push(`Finding ${f.id}: not listed in any meta-mechanisms.json#metaMechanisms[].absorbedFindings`);
    } else if (absorbedBy !== f.metaMechanismId) {
      violations.push(
        `Finding ${f.id}: metaMechanismId="${f.metaMechanismId}" mismatches meta-mechanisms.json absorbedFindings owner "${absorbedBy}"`
      );
    }
  }

  const nonVerifiedMetrics = ctx.metrics.filter(
    (m) => m.status === 'partial' || m.status === 'gap' || m.status === 'manual_only'
  );
  const linkageSummary = [];

  for (const m of nonVerifiedMetrics) {
    const linked = findingsByMetric.get(m.id) ?? [];
    if (linked.length === 0) {
      violations.push(
        `Metric ${m.id} (status="${m.status}", tier="${m.verificationTier}") is NOT linked to any pokaYokeFindings entry`
      );
    } else {
      const hasActiveFinding = linked.some(
        (f) => f.status === 'partial_guard' || f.status === 'open_gap'
      );
      if (!hasActiveFinding) {
        violations.push(
          `Metric ${m.id} (status="${m.status}") links ONLY to verified_guarded findings [${linked.map((f) => f.id).join(', ')}]`
        );
      }
    }
    linkageSummary.push({
      metricId: m.id,
      status: m.status,
      verificationTier: m.verificationTier,
      linkedFindings: linked.map((f) => `${f.id}(${f.severity}/${f.status}/${f.metaMechanismId})`),
    });
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-11',
    violations,
    violations.length === 0
      ? `All ${nonVerifiedMetrics.length}/${nonVerifiedMetrics.length} partial/gap/manual_only metrics link to active PYF-*; 100% (${ctx.pokaYokeFindings.length}/${ctx.pokaYokeFindings.length}) PYF-* link to MM-* via ROOT_CAUSED_BY matching meta-mechanisms.json.`
      : `${violations.length} honest gap / MM-* linkage violation(s).`,
    {
      nonVerifiedMetricsCount: nonVerifiedMetrics.length,
      totalFindingsChecked: ctx.pokaYokeFindings.length,
      rootCausedByEdgesCount: ctx.edges.filter((e) => e.type === 'ROOT_CAUSED_BY').length,
      linkageSummary,
    }
  );
}

// ---------------------------------------------------------------------------
// Helper: Compute Pairwise Jaccard Overlap within Each Layer
// ---------------------------------------------------------------------------
function computeLayerJaccard(ctx, threshold = 0.5) {
  // Build undirected functional neighbor sets per node (from edges — OWNED_BY is 0 in v2!)
  const neighbors = new Map();
  for (const id of ctx.graphNodeIds) neighbors.set(id, new Set());
  for (const e of ctx.edges) {
    if (neighbors.has(e.from)) neighbors.get(e.from).add(e.to);
    if (neighbors.has(e.to)) neighbors.get(e.to).add(e.from);
  }

  const layers = {
    N: ctx.needs.map((x) => x.id),
    C: ctx.constraints.map((x) => x.id),
    S: ctx.strategies.map((x) => x.id),
    M: ctx.metrics.map((x) => x.id),
  };

  const byLayer = {};
  for (const [layer, ids] of Object.entries(layers)) {
    const highPairs = [];
    const allScores = [];
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      const setA = neighbors.get(a) ?? new Set();
      for (let j = i + 1; j < ids.length; j++) {
        const b = ids[j];
        const setB = neighbors.get(b) ?? new Set();
        let inter = 0;
        for (const x of setA) if (setB.has(x)) inter++;
        const union = setA.size + setB.size - inter;
        const score = union === 0 ? 0 : Number((inter / union).toFixed(3));
        allScores.push(score);
        if (score >= threshold) {
          highPairs.push({ a, b, jaccard: score, sharedNeighbors: inter, unionSize: union });
        }
      }
    }
    highPairs.sort((x, y) => y.jaccard - x.jaccard || x.a.localeCompare(y.a));
    byLayer[layer] = {
      nodeCount: ids.length,
      pairsEvaluated: allScores.length,
      highOverlapPairsCount: highPairs.length,
      maxJaccard: allScores.length ? Math.max(...allScores) : 0,
      avgJaccard: allScores.length
        ? Number((allScores.reduce((s, v) => s + v, 0) / allScores.length).toFixed(3))
        : 0,
      topPairs: highPairs.slice(0, 8),
    };
  }

  const v2MHigh = byLayer.M.highOverlapPairsCount;
  return {
    threshold,
    byLayer,
    v1Comparison: {
      v1OwnedByEdges: V1_BASELINE.ownedByEdges,
      v2OwnedByEdges: ctx.edges.filter((e) => e.type === 'OWNED_BY').length,
      v1MLayerHighOverlapPairs: V1_BASELINE.mLayerJaccardHighPairs,
      v2MLayerHighOverlapPairs: v2MHigh,
      mLayerOverlapReducedByPct: pct(
        Math.max(0, V1_BASELINE.mLayerJaccardHighPairs - v2MHigh),
        V1_BASELINE.mLayerJaccardHighPairs
      ),
    },
  };
}

// ---------------------------------------------------------------------------
// PYR-12: De-Duplication, Jaccard & Hub Concentration Telemetry
// ---------------------------------------------------------------------------
function runPyr12(ctx, pyr07Metrics, pyr09Metrics, pyr10Metrics) {
  const counts = {
    plugins: ctx.plugins.length,
    needs: ctx.needs.length,
    constraints: ctx.constraints.length,
    strategies: ctx.strategies.length,
    metrics: ctx.metrics.length,
    metaMechanisms: ctx.metaMechanisms.length,
    edges: ctx.edges.length,
    tensions: ctx.tensions.length,
    serialChains: ctx.serialChains.length,
    weakRelations: ctx.weakRelations.length,
    pokaYokeRules: ctx.pokaYokeRules.length,
    pokaYokeFindings: ctx.pokaYokeFindings.length,
  };

  // Edge breakdown (explicitly showing OWNED_BY: 0)
  const edgesByType = { OWNED_BY: 0 };
  for (const et of ALLOWED_EDGE_TYPES) edgesByType[et] = 0;
  for (const e of ctx.edges) {
    edgesByType[e.type] = (edgesByType[e.type] ?? 0) + 1;
  }

  // Metric coverage breakdown (4-state status + verificationTier + kind)
  const metricsByStatus = { verified: [], partial: [], manual_only: [], gap: [] };
  const metricsByTier = {
    automated_live: [],
    automated_mock: [],
    formal_abstract: [],
    manual_review: [],
    missing: [],
  };
  const metricsByKind = {};
  for (const k of ALLOWED_METRIC_KINDS) {
    metricsByKind[k] = {
      total: 0,
      rawVerifiedCount: 0,
      rawVerifiedPct: 0,
      automatedLiveVerifiedCount: 0,
      automatedLiveVerifiedPct: 0,
      ids: [],
    };
  }

  const automatedLiveVerifiedIds = [];
  for (const m of ctx.metrics) {
    if (metricsByStatus[m.status]) metricsByStatus[m.status].push(m.id);
    if (metricsByTier[m.verificationTier]) metricsByTier[m.verificationTier].push(m.id);
    const isRawVerified = m.status === 'verified';
    const isAutoLiveVerified = m.status === 'verified' && m.verificationTier === 'automated_live';
    if (isAutoLiveVerified) automatedLiveVerifiedIds.push(m.id);

    const kb = metricsByKind[m.kind];
    if (kb) {
      kb.total++;
      if (isRawVerified) kb.rawVerifiedCount++;
      if (isAutoLiveVerified) kb.automatedLiveVerifiedCount++;
      kb.ids.push(m.id);
    }
  }
  for (const kb of Object.values(metricsByKind)) {
    kb.rawVerifiedPct = pct(kb.rawVerifiedCount, kb.total);
    kb.automatedLiveVerifiedPct = pct(kb.automatedLiveVerifiedCount, kb.total);
  }

  const metricsCoverage = {
    total: ctx.metrics.length,
    byStatus: {
      verified: {
        count: metricsByStatus.verified.length,
        percent: pct(metricsByStatus.verified.length, ctx.metrics.length),
        ids: metricsByStatus.verified,
      },
      partial: {
        count: metricsByStatus.partial.length,
        percent: pct(metricsByStatus.partial.length, ctx.metrics.length),
        ids: metricsByStatus.partial,
      },
      manual_only: {
        count: metricsByStatus.manual_only.length,
        percent: pct(metricsByStatus.manual_only.length, ctx.metrics.length),
        ids: metricsByStatus.manual_only,
      },
      gap: {
        count: metricsByStatus.gap.length,
        percent: pct(metricsByStatus.gap.length, ctx.metrics.length),
        ids: metricsByStatus.gap,
      },
    },
    byVerificationTier: Object.fromEntries(
      Object.entries(metricsByTier).map(([tier, ids]) => [
        tier,
        { count: ids.length, percent: pct(ids.length, ctx.metrics.length), ids },
      ])
    ),
    automatedLiveVerified: {
      count: automatedLiveVerifiedIds.length,
      percent: pct(automatedLiveVerifiedIds.length, ctx.metrics.length),
      ids: automatedLiveVerifiedIds,
    },
    byKind: metricsByKind,
  };

  // Findings breakdown + per-MM absorption
  const findingsByStatus = { verified_guarded: [], partial_guard: [], open_gap: [] };
  const findingsBySeverity = { P0: [], P1: [], P2: [] };
  const severityStatusMatrix = {
    P0: { verified_guarded: 0, partial_guard: 0, open_gap: 0 },
    P1: { verified_guarded: 0, partial_guard: 0, open_gap: 0 },
    P2: { verified_guarded: 0, partial_guard: 0, open_gap: 0 },
  };

  for (const f of ctx.pokaYokeFindings) {
    if (findingsByStatus[f.status]) findingsByStatus[f.status].push(f.id);
    if (findingsBySeverity[f.severity]) findingsBySeverity[f.severity].push(f.id);
    if (severityStatusMatrix[f.severity]?.[f.status] !== undefined) {
      severityStatusMatrix[f.severity][f.status]++;
    }
  }

  const elevatedMetricsByMm = new Map();
  for (const e of ctx.edges) {
    if (e.type === 'ELEVATED_TO_MM' && ctx.metricIds.has(e.from) && ctx.mmIds.has(e.to)) {
      if (!elevatedMetricsByMm.has(e.to)) elevatedMetricsByMm.set(e.to, []);
      elevatedMetricsByMm.get(e.to).push(e.from);
    }
  }

  const byMetaMechanism = {};
  for (const mm of ctx.metaMechanisms) {
    const absorbed = ctx.pokaYokeFindings.filter((f) => f.metaMechanismId === mm.id);
    const elevated = [...new Set(elevatedMetricsByMm.get(mm.id) ?? [])].sort();
    byMetaMechanism[mm.id] = {
      id: mm.id,
      title: mm.title,
      phase: mm.phase,
      status: mm.status,
      absorbedCount: absorbed.length,
      absorbedFindings: absorbed.map((f) => f.id),
      p0Count: absorbed.filter((f) => f.severity === 'P0').length,
      p1Count: absorbed.filter((f) => f.severity === 'P1').length,
      p2Count: absorbed.filter((f) => f.severity === 'P2').length,
      openGapCount: absorbed.filter((f) => f.status === 'open_gap').length,
      partialGuardCount: absorbed.filter((f) => f.status === 'partial_guard').length,
      verifiedGuardedCount: absorbed.filter((f) => f.status === 'verified_guarded').length,
      elevatedMetricsCount: elevated.length,
      elevatedMetrics: elevated,
    };
  }

  const findingsBreakdown = {
    total: ctx.pokaYokeFindings.length,
    byStatus: {
      verified_guarded: {
        count: findingsByStatus.verified_guarded.length,
        percent: pct(findingsByStatus.verified_guarded.length, ctx.pokaYokeFindings.length),
        ids: findingsByStatus.verified_guarded,
      },
      partial_guard: {
        count: findingsByStatus.partial_guard.length,
        percent: pct(findingsByStatus.partial_guard.length, ctx.pokaYokeFindings.length),
        ids: findingsByStatus.partial_guard,
      },
      open_gap: {
        count: findingsByStatus.open_gap.length,
        percent: pct(findingsByStatus.open_gap.length, ctx.pokaYokeFindings.length),
        ids: findingsByStatus.open_gap,
      },
    },
    bySeverity: {
      P0: {
        count: findingsBySeverity.P0.length,
        verifiedGuarded: severityStatusMatrix.P0.verified_guarded,
        verifiedGuardedPct: pct(severityStatusMatrix.P0.verified_guarded, findingsBySeverity.P0.length),
        ids: findingsBySeverity.P0,
      },
      P1: {
        count: findingsBySeverity.P1.length,
        verifiedGuarded: severityStatusMatrix.P1.verified_guarded,
        verifiedGuardedPct: pct(severityStatusMatrix.P1.verified_guarded, findingsBySeverity.P1.length),
        ids: findingsBySeverity.P1,
      },
      P2: {
        count: findingsBySeverity.P2.length,
        verifiedGuarded: severityStatusMatrix.P2.verified_guarded,
        verifiedGuardedPct: pct(severityStatusMatrix.P2.verified_guarded, findingsBySeverity.P2.length),
        ids: findingsBySeverity.P2,
      },
    },
    severityStatusMatrix,
    byMetaMechanism,
  };

  // Node degree distribution (including MM layer; excluding PYF from main degree buckets or tracking separately)
  const nodeDegrees = {};
  const layerBuckets = { P: [], N: [], C: [], S: [], M: [], MM: [], T: [] };
  const nodeMeta = new Map();

  for (const x of ctx.plugins) nodeMeta.set(x.id, { layer: 'P', title: x.name });
  for (const x of ctx.needs) nodeMeta.set(x.id, { layer: 'N', title: x.title });
  for (const x of ctx.constraints) nodeMeta.set(x.id, { layer: 'C', title: x.title });
  for (const x of ctx.strategies) nodeMeta.set(x.id, { layer: 'S', title: x.title });
  for (const x of ctx.metrics) nodeMeta.set(x.id, { layer: 'M', title: x.title });
  for (const x of ctx.metaMechanisms) nodeMeta.set(x.id, { layer: 'MM', title: x.title });
  for (const x of ctx.tensions) nodeMeta.set(x.id, { layer: 'T', title: x.title });

  for (const [id, meta] of nodeMeta.entries()) {
    nodeDegrees[id] = { id, layer: meta.layer, title: meta.title, inDegree: 0, outDegree: 0, totalDegree: 0 };
  }
  for (const e of ctx.edges) {
    if (nodeDegrees[e.from]) {
      nodeDegrees[e.from].outDegree++;
      nodeDegrees[e.from].totalDegree++;
    }
    if (nodeDegrees[e.to]) {
      nodeDegrees[e.to].inDegree++;
      nodeDegrees[e.to].totalDegree++;
    }
  }
  for (const deg of Object.values(nodeDegrees)) {
    layerBuckets[deg.layer]?.push(deg.totalDegree);
  }

  const byLayerDegreeStats = {};
  for (const [layer, vals] of Object.entries(layerBuckets)) {
    byLayerDegreeStats[layer] = {
      nodeCount: vals.length,
      min: vals.length ? Math.min(...vals) : 0,
      max: vals.length ? Math.max(...vals) : 0,
      avg: vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : 0,
      median: median(vals),
    };
  }

  const allTotals = Object.values(nodeDegrees).map((d) => d.totalDegree);
  const topHubs = Object.values(nodeDegrees)
    .filter((d) => d.layer !== 'P')
    .sort((a, b) => b.totalDegree - a.totalDegree || a.id.localeCompare(b.id))
    .slice(0, 10);

  // Concentration alerts: strategy mitigates >= 4 constraints OR satisfies >= 4 needs
  const satTargets = new Map();
  const mitTargets = new Map();
  const verTargets = new Map();
  for (const e of ctx.edges) {
    if (e.type === 'SATISFIES' && ctx.strategyIds.has(e.from) && ctx.needIds.has(e.to)) {
      if (!satTargets.has(e.from)) satTargets.set(e.from, []);
      satTargets.get(e.from).push(e.to);
    }
    if (e.type === 'MITIGATES' && ctx.strategyIds.has(e.from) && ctx.constraintIds.has(e.to)) {
      if (!mitTargets.has(e.from)) mitTargets.set(e.from, []);
      mitTargets.get(e.from).push(e.to);
    }
    if (e.type === 'VERIFIED_BY' && ctx.strategyIds.has(e.from) && ctx.metricIds.has(e.to)) {
      if (!verTargets.has(e.from)) verTargets.set(e.from, []);
      verTargets.get(e.from).push(e.to);
    }
  }

  const concentrationAlerts = [];
  const secondaryWatchHubs = [];
  for (const s of ctx.strategies) {
    const sats = [...new Set(satTargets.get(s.id) ?? [])].sort();
    const mits = [...new Set(mitTargets.get(s.id) ?? [])].sort();
    const vers = [...new Set(verTargets.get(s.id) ?? [])].sort();
    const reasons = [];
    if (sats.length >= 4) reasons.push(`SATISFIES ${sats.length} needs (>= 4)`);
    if (mits.length >= 4) reasons.push(`MITIGATES ${mits.length} constraints (>= 4)`);

    const linkedFindings = ctx.pokaYokeFindings
      .filter((f) => (f.relatedNodes ?? []).includes(s.id))
      .map((f) => ({ id: f.id, severity: f.severity, status: f.status, metaMechanismId: f.metaMechanismId }));
    const hasActiveRisk = linkedFindings.some((f) => f.status !== 'verified_guarded');

    if (reasons.length > 0) {
      concentrationAlerts.push({
        strategyId: s.id,
        title: s.title,
        layer: s.layer,
        plugins: s.plugins,
        satisfiesCount: sats.length,
        satisfiesTargets: sats,
        mitigatesCount: mits.length,
        mitigatesTargets: mits,
        verifiedByCount: vers.length,
        verifiedByTargets: vers,
        alertReasons: reasons,
        riskLevel:
          sats.length >= 4 && mits.length >= 4 ? 'HIGH' : hasActiveRisk ? 'MEDIUM_HIGH' : 'MEDIUM',
        linkedFindings,
      });
    } else if (sats.length + mits.length >= 5) {
      secondaryWatchHubs.push({
        strategyId: s.id,
        title: s.title,
        layer: s.layer,
        plugins: s.plugins,
        satisfiesCount: sats.length,
        satisfiesTargets: sats,
        mitigatesCount: mits.length,
        mitigatesTargets: mits,
        combinedResponsibilities: sats.length + mits.length,
        verifiedByCount: vers.length,
        linkedFindings,
      });
    }
  }

  concentrationAlerts.sort(
    (a, b) =>
      b.satisfiesCount + b.mitigatesCount - (a.satisfiesCount + a.mitigatesCount) ||
      a.strategyId.localeCompare(b.strategyId)
  );
  secondaryWatchHubs.sort(
    (a, b) =>
      b.combinedResponsibilities - a.combinedResponsibilities ||
      a.strategyId.localeCompare(b.strategyId)
  );

  const jaccardOverlap = computeLayerJaccard(ctx, 0.5);

  const telemetry = {
    counts,
    edgesByType,
    metricsCoverage,
    findingsBreakdown,
    pillarMatrix: pyr07Metrics.pillarMatrix,
    evidenceAnchors: pyr10Metrics,
    jaccardOverlap,
    causalTopology: {
      directionalDecoupling: pyr09Metrics,
      serialChains: {
        total: ctx.serialChains.length,
        enforced: ctx.serialChains.filter((x) => x.enforcementStatus === 'enforced').length,
        partial: ctx.serialChains.filter((x) => x.enforcementStatus === 'partial').length,
        broken: ctx.serialChains.filter((x) => x.enforcementStatus === 'broken').length,
        items: ctx.serialChains,
      },
      weakRelations: {
        total: ctx.weakRelations.length,
        parallelSafe: ctx.weakRelations.filter((x) => x.serializationStatus === 'parallel_safe').length,
        overSerialized: ctx.weakRelations.filter((x) => x.serializationStatus === 'over_serialized').length,
        items: ctx.weakRelations,
      },
    },
    degreeDistribution: {
      totalGraphNodes: Object.keys(nodeDegrees).length,
      minDegree: allTotals.length ? Math.min(...allTotals) : 0,
      maxDegree: allTotals.length ? Math.max(...allTotals) : 0,
      avgDegree: allTotals.length
        ? Number((allTotals.reduce((a, b) => a + b, 0) / allTotals.length).toFixed(2))
        : 0,
      medianDegree: median(allTotals),
      byLayer: byLayerDegreeStats,
      nodes: nodeDegrees,
    },
    topHubs,
    concentrationAlerts,
    secondaryWatchHubs,
  };

  const mmSummaryStr = Object.values(byMetaMechanism)
    .map((m) => `${m.id}:${m.absorbedCount}`)
    .join(', ');

  const check = makeCheckFromRule(
    ctx.ruleById,
    'PYR-12',
    [],
    `OWNED_BY 136->0; M-layer Jaccard>=0.5 pairs ${V1_BASELINE.mLayerJaccardHighPairs}->${jaccardOverlap.byLayer.M.highOverlapPairsCount}; automated_live verified=${metricsCoverage.automatedLiveVerified.count}/${metricsCoverage.total} (${metricsCoverage.automatedLiveVerified.percent}%); Hubs=${concentrationAlerts.length}; MM absorption [${mmSummaryStr}].`,
    {
      ownedByEdges: edgesByType.OWNED_BY,
      mLayerHighJaccardPairs: jaccardOverlap.byLayer.M.highOverlapPairsCount,
      metricsVerifiedRaw: metricsCoverage.byStatus.verified.count,
      metricsAutomatedLiveVerified: metricsCoverage.automatedLiveVerified.count,
      metricsManualOnly: metricsCoverage.byStatus.manual_only.count,
      metricsPartial: metricsCoverage.byStatus.partial.count,
      metricsGap: metricsCoverage.byStatus.gap.count,
      concentrationAlertCount: concentrationAlerts.length,
      mmAbsorption: Object.fromEntries(
        Object.values(byMetaMechanism).map((m) => [m.id, m.absorbedCount])
      ),
    }
  );

  return { check, telemetry };
}

// ---------------------------------------------------------------------------
// GATE 2 — PYR-13: Anti-Transitive-Shielding Gate (Calibrated Non-Formal Precision)
// ---------------------------------------------------------------------------
function runPyr13(ctx) {
  const violations = [];

  function evaluateNodeReachability(nodeId, reachableMetricIds) {
    const metricObjs = [...reachableMetricIds].map((id) => ctx.metricById.get(id)).filter(Boolean);
    const total = metricObjs.length;
    const rawVerified = metricObjs.filter((m) => m.status === 'verified');
    // Unshielded automated ONLY counts status === "verified" AND verificationTier === "automated_live"
    const unshielded = metricObjs.filter(
      (m) => m.status === 'verified' && m.verificationTier === 'automated_live'
    );
    const nonFormalMetrics = metricObjs.filter((m) => m.verificationTier !== 'formal_abstract');
    const nonFormalRawVerified = nonFormalMetrics.filter((m) => m.status === 'verified');

    const rawVerifiedPct = pct(rawVerified.length, total);
    const unshieldedLiveOfAllPct = pct(unshielded.length, total);
    const unshieldedLiveOfNonFormalPct =
      nonFormalMetrics.length > 0 ? pct(unshielded.length, nonFormalMetrics.length) : 0;
    const rawVerifiedOfNonFormalPct =
      nonFormalMetrics.length > 0 ? pct(nonFormalRawVerified.length, nonFormalMetrics.length) : 0;
    const shieldingInflationPp = Number((rawVerifiedPct - unshieldedLiveOfAllPct).toFixed(1));
    const shieldingInflationOfNonFormalPp = Number(
      (rawVerifiedOfNonFormalPct - unshieldedLiveOfNonFormalPct).toFixed(1)
    );

    const activeFindings = ctx.pokaYokeFindings.filter(
      (f) => f.status !== 'verified_guarded' && (f.relatedNodes ?? []).includes(nodeId)
    );
    const hasActiveGaps =
      metricObjs.some((m) => m.status !== 'verified') || activeFindings.length > 0;

    const metricsByTier = {};
    for (const m of metricObjs) {
      metricsByTier[m.verificationTier] = (metricsByTier[m.verificationTier] ?? 0) + 1;
    }

    return {
      reachableMetricsCount: total,
      nonFormalMetricsCount: nonFormalMetrics.length,
      formalAbstractMetricsCount: total - nonFormalMetrics.length,
      rawVerifiedCount: rawVerified.length,
      rawVerifiedPct,
      liveCount: unshielded.length,
      unshieldedAutomatedCount: unshielded.length,
      unshieldedLiveOfAllPct,
      unshieldedAutomatedPct: unshieldedLiveOfAllPct,
      unshieldedLiveOfNonFormalPct,
      rawVerifiedOfNonFormalPct,
      shieldingInflationPp,
      shieldingInflationOfNonFormalPp,
      hasActiveGaps,
      activeFindingsCount: activeFindings.length,
      activeFindingIds: activeFindings.map((f) => f.id),
      metricsByTier,
    };
  }

  const perNeed = [];
  for (const n of ctx.needs) {
    const reach = ctx.getReachableMetricsForNeed(n.id);
    const stats = evaluateNodeReachability(n.id, reach);
    const missingLiveAnchor = n.priority === 'P0' && stats.liveCount < 1;
    const lowCoverage = n.priority === 'P0' && stats.unshieldedLiveOfNonFormalPct < 50;
    const inflatedShield =
      n.priority === 'P0' && stats.hasActiveGaps && stats.shieldingInflationOfNonFormalPp > 25;
    const flagged = missingLiveAnchor || lowCoverage || inflatedShield;

    if (missingLiveAnchor) {
      violations.push(
        `P0 Need ${n.id} (${n.title}): liveCount=0 (must have >=1 automated_live verified metric; formal_abstract cannot shield P0)`
      );
    } else if (lowCoverage) {
      violations.push(
        `P0 Need ${n.id} (${n.title}): unshieldedLiveOfNonFormalPct=${stats.unshieldedLiveOfNonFormalPct}% (< 50% threshold; liveOfAll=${stats.unshieldedLiveOfAllPct}%, raw=${stats.rawVerifiedPct}%, activeFindings=[${stats.activeFindingIds.join(',')}])`
      );
    } else if (inflatedShield) {
      violations.push(
        `P0 Need ${n.id} (${n.title}): non-formal shielding inflation +${stats.shieldingInflationOfNonFormalPp}pp (> 25pp) while active gaps remain [${stats.activeFindingIds.join(',')}]`
      );
    }

    perNeed.push({
      id: n.id,
      priority: n.priority,
      title: n.title,
      ...stats,
      flagged,
    });
  }

  const perConstraint = [];
  for (const c of ctx.constraints) {
    const reach = ctx.getReachableMetricsForConstraint(c.id);
    const stats = evaluateNodeReachability(c.id, reach);
    const isCritical = c.severity === 'hard_physical' || c.severity === 'security_redline';
    const missingLiveAnchor = isCritical && stats.liveCount < 1;
    const lowCoverage = isCritical && stats.unshieldedLiveOfNonFormalPct < 50;
    const inflatedShield =
      isCritical && stats.hasActiveGaps && stats.shieldingInflationOfNonFormalPp > 25;
    const flagged = missingLiveAnchor || lowCoverage || inflatedShield;

    if (missingLiveAnchor) {
      violations.push(
        `Critical Constraint ${c.id} (${c.severity} | ${c.title}): liveCount=0 (must have >=1 automated_live verified metric; formal_abstract cannot shield critical constraints)`
      );
    } else if (lowCoverage) {
      violations.push(
        `Critical Constraint ${c.id} (${c.severity} | ${c.title}): unshieldedLiveOfNonFormalPct=${stats.unshieldedLiveOfNonFormalPct}% (< 50% threshold; liveOfAll=${stats.unshieldedLiveOfAllPct}%, raw=${stats.rawVerifiedPct}%)`
      );
    } else if (inflatedShield) {
      violations.push(
        `Critical Constraint ${c.id} (${c.severity} | ${c.title}): non-formal shielding inflation +${stats.shieldingInflationOfNonFormalPp}pp (> 25pp) while active gaps remain`
      );
    }

    perConstraint.push({
      id: c.id,
      severity: c.severity,
      title: c.title,
      ...stats,
      isCritical,
      flagged,
    });
  }

  const p0Needs = perNeed.filter((x) => x.priority === 'P0');
  const p0Summary = {
    count: p0Needs.length,
    avgRawVerifiedPct: avg(p0Needs.map((x) => x.rawVerifiedPct)),
    avgUnshieldedAutomatedPct: avg(p0Needs.map((x) => x.unshieldedLiveOfAllPct)),
    avgUnshieldedLiveOfAllPct: avg(p0Needs.map((x) => x.unshieldedLiveOfAllPct)),
    avgUnshieldedLiveOfNonFormalPct: avg(p0Needs.map((x) => x.unshieldedLiveOfNonFormalPct)),
    avgShieldingInflationPp: avg(p0Needs.map((x) => x.shieldingInflationPp)),
    avgShieldingInflationOfNonFormalPp: avg(p0Needs.map((x) => x.shieldingInflationOfNonFormalPp)),
    minLiveCount: p0Needs.length ? Math.min(...p0Needs.map((x) => x.liveCount)) : 0,
    flaggedNeeds: p0Needs.filter((x) => x.flagged).map((x) => x.id),
  };

  const criticalConstraints = perConstraint.filter((x) => x.isCritical);
  const criticalConstraintsSummary = {
    count: criticalConstraints.length,
    avgRawVerifiedPct: avg(criticalConstraints.map((x) => x.rawVerifiedPct)),
    avgUnshieldedAutomatedPct: avg(criticalConstraints.map((x) => x.unshieldedLiveOfAllPct)),
    avgUnshieldedLiveOfNonFormalPct: avg(criticalConstraints.map((x) => x.unshieldedLiveOfNonFormalPct)),
    flaggedConstraints: criticalConstraints.filter((x) => x.flagged).map((x) => x.id),
  };

  const check = makeCheckFromRule(
    ctx.ruleById,
    'PYR-13',
    violations,
    violations.length === 0
      ? `All ${p0Needs.length}/${p0Needs.length} P0 Needs have liveCount>=1 (min=${p0Summary.minLiveCount}) & unshieldedLiveOfNonFormalPct>=50% (avg=${p0Summary.avgUnshieldedLiveOfNonFormalPct}%; liveOfAll avg=${p0Summary.avgUnshieldedLiveOfAllPct}%, non-formal inflation=${p0Summary.avgShieldingInflationOfNonFormalPp}pp).`
      : `SHIELDING EXPOSED: ${p0Summary.flaggedNeeds.length}/${p0Needs.length} P0 Needs fail calibrated unshielded live gate (nonFormal avg=${p0Summary.avgUnshieldedLiveOfNonFormalPct}%, liveOfAll avg=${p0Summary.avgUnshieldedLiveOfAllPct}%, non-formal inflation=+${p0Summary.avgShieldingInflationOfNonFormalPp}pp).`,
    {
      p0Summary,
      criticalConstraintsSummary,
      flaggedP0NeedIds: p0Summary.flaggedNeeds,
    }
  );

  return {
    check,
    antiShielding: {
      perNeed,
      perConstraint,
      p0Summary,
      criticalConstraintsSummary,
    },
  };
}

// ---------------------------------------------------------------------------
// GATE 2 — PYR-14: Value-Weight Inversion Gate (Calibrated Non-Formal Precision)
// ---------------------------------------------------------------------------
function runPyr14(ctx, antiShielding, metricsCoverage, findingsBreakdown) {
  const violations = [];

  // Aggregate by Need Priority (P0, P1, P2)
  const byNeedPriority = {};
  for (const prio of ['P0', 'P1', 'P2']) {
    const rows = antiShielding.perNeed.filter((x) => x.priority === prio);
    const totalLinks = rows.reduce((s, r) => s + r.reachableMetricsCount, 0);
    const totalNonFormalLinks = rows.reduce((s, r) => s + r.nonFormalMetricsCount, 0);
    const totalRaw = rows.reduce((s, r) => s + r.rawVerifiedCount, 0);
    const totalUnshielded = rows.reduce((s, r) => s + r.unshieldedAutomatedCount, 0);
    const activeP0P1Findings = new Set();
    for (const r of rows) {
      for (const fid of r.activeFindingIds) {
        const f = ctx.findingById.get(fid);
        if (f && (f.severity === 'P0' || f.severity === 'P1')) activeP0P1Findings.add(fid);
      }
    }
    const liveOfAll = pct(totalUnshielded, totalLinks);
    const liveOfNonFormal = totalNonFormalLinks > 0 ? pct(totalUnshielded, totalNonFormalLinks) : 0;
    byNeedPriority[prio] = {
      needCount: rows.length,
      needIds: rows.map((r) => r.id),
      totalReachableLinks: totalLinks,
      totalNonFormalLinks,
      rawVerifiedPct: pct(totalRaw, totalLinks),
      unshieldedLiveOfAllPct: liveOfAll,
      unshieldedAutomatedPct: liveOfAll,
      unshieldedLiveOfNonFormalPct: liveOfNonFormal,
      avgRawVerifiedPct: avg(rows.map((r) => r.rawVerifiedPct)),
      avgUnshieldedAutomatedPct: avg(rows.map((r) => r.unshieldedLiveOfAllPct)),
      avgUnshieldedLiveOfNonFormalPct: avg(rows.map((r) => r.unshieldedLiveOfNonFormalPct)),
      shieldingInflationPp: Number((pct(totalRaw, totalLinks) - liveOfAll).toFixed(1)),
      activeP0P1FindingsCount: activeP0P1Findings.size,
      activeP0P1FindingIds: [...activeP0P1Findings].sort(),
    };
  }

  // Aggregate by Constraint Severity
  const byConstraintSeverity = {};
  for (const sev of ['hard_physical', 'security_redline', 'host_contract', 'architectural_invariant']) {
    const rows = antiShielding.perConstraint.filter((x) => x.severity === sev);
    const totalLinks = rows.reduce((s, r) => s + r.reachableMetricsCount, 0);
    const totalNonFormalLinks = rows.reduce((s, r) => s + r.nonFormalMetricsCount, 0);
    const totalRaw = rows.reduce((s, r) => s + r.rawVerifiedCount, 0);
    const totalUnshielded = rows.reduce((s, r) => s + r.unshieldedAutomatedCount, 0);
    const liveOfAll = pct(totalUnshielded, totalLinks);
    const liveOfNonFormal = totalNonFormalLinks > 0 ? pct(totalUnshielded, totalNonFormalLinks) : 0;
    byConstraintSeverity[sev] = {
      constraintCount: rows.length,
      totalReachableLinks: totalLinks,
      totalNonFormalLinks,
      rawVerifiedPct: pct(totalRaw, totalLinks),
      unshieldedLiveOfAllPct: liveOfAll,
      unshieldedAutomatedPct: liveOfAll,
      unshieldedLiveOfNonFormalPct: liveOfNonFormal,
      avgRawVerifiedPct: avg(rows.map((r) => r.rawVerifiedPct)),
      avgUnshieldedAutomatedPct: avg(rows.map((r) => r.unshieldedLiveOfAllPct)),
      avgUnshieldedLiveOfNonFormalPct: avg(rows.map((r) => r.unshieldedLiveOfNonFormalPct)),
    };
  }

  const p0UnshieldedAll = byNeedPriority.P0.unshieldedLiveOfAllPct;
  const p1UnshieldedAll = byNeedPriority.P1.unshieldedLiveOfAllPct;
  const p2UnshieldedAll = byNeedPriority.P2.unshieldedLiveOfAllPct;
  const p0LiveOfNonFormal = byNeedPriority.P0.unshieldedLiveOfNonFormalPct;
  const p1LiveOfNonFormal = byNeedPriority.P1.unshieldedLiveOfNonFormalPct;
  const p2LiveOfNonFormal = byNeedPriority.P2.unshieldedLiveOfNonFormalPct;
  const runtimeTelemetryLivePct = metricsCoverage.byKind.runtime_telemetry?.automatedLiveVerifiedPct ?? 0;
  const staticAuditLivePct = metricsCoverage.byKind.static_audit?.automatedLiveVerifiedPct ?? 0;
  const p0FindingsGuardedPct = findingsBreakdown.bySeverity.P0.verifiedGuardedPct;

  const inversions = [];
  if (p0LiveOfNonFormal < p1LiveOfNonFormal) {
    const msg = `Need value-weight inversion: P0 liveOfNonFormalPct (${p0LiveOfNonFormal}%) < P1 liveOfNonFormalPct (${p1LiveOfNonFormal}%) [live/all: P0=${p0UnshieldedAll}% vs P1=${p1UnshieldedAll}%]`;
    inversions.push(msg);
    violations.push(msg);
  }
  if (runtimeTelemetryLivePct === 0) {
    const msg = `Runtime observability blindspot: runtime_telemetry automated_live verified % === 0.0% (0/${metricsCoverage.byKind.runtime_telemetry?.total ?? 0}) while formal_verification raw verified === ${metricsCoverage.byKind.formal_verification?.rawVerifiedPct ?? 0}%`;
    inversions.push(msg);
    violations.push(msg);
  }
  if (findingsBreakdown.bySeverity.P0.count > 0 && p0FindingsGuardedPct < 100) {
    const msg = `Severity inversion: P0 findings verified_guarded === ${p0FindingsGuardedPct}% (< 100%, ${findingsBreakdown.bySeverity.P0.verifiedGuarded}/${findingsBreakdown.bySeverity.P0.count})`;
    inversions.push(msg);
    violations.push(msg);
  }

  const valueWeightMatrix = {
    byNeedPriority,
    byConstraintSeverity,
    byMetricKind: metricsCoverage.byKind,
    runtimeTelemetryAutomatedLivePct: runtimeTelemetryLivePct,
    staticAuditAutomatedLivePct: staticAuditLivePct,
    p0FindingsVerifiedGuardedPct: p0FindingsGuardedPct,
    inversions,
  };

  const check = makeCheckFromRule(
    ctx.ruleById,
    'PYR-14',
    violations,
    violations.length === 0
      ? `No value-weight inversion: P0 nonFormal=${p0LiveOfNonFormal}% >= P1=${p1LiveOfNonFormal}% (live/all: P0=${p0UnshieldedAll}%, P1=${p1UnshieldedAll}%, P2=${p2UnshieldedAll}%), runtime_telemetry=${runtimeTelemetryLivePct}%, P0 guarded=${p0FindingsGuardedPct}%.`
      : `VALUE-WEIGHT INVERSION: P0 nonFormal=${p0LiveOfNonFormal}% vs P1=${p1LiveOfNonFormal}% (live/all: P0=${p0UnshieldedAll}% vs P1=${p1UnshieldedAll}%); runtime_telemetry live=${runtimeTelemetryLivePct}%; static_audit live=${staticAuditLivePct}%; P0 guarded=${p0FindingsGuardedPct}%.`,
    {
      p0UnshieldedAutomatedPct: p0UnshieldedAll,
      p1UnshieldedAutomatedPct: p1UnshieldedAll,
      p2UnshieldedAutomatedPct: p2UnshieldedAll,
      p0LiveOfNonFormalPct: p0LiveOfNonFormal,
      p1LiveOfNonFormalPct: p1LiveOfNonFormal,
      p2LiveOfNonFormalPct: p2LiveOfNonFormal,
      runtimeTelemetryAutomatedLivePct: runtimeTelemetryLivePct,
      staticAuditAutomatedLivePct: staticAuditLivePct,
      p0FindingsVerifiedGuardedPct: p0FindingsGuardedPct,
      inversionCount: inversions.length,
    }
  );

  return { check, valueWeightMatrix };
}

// ---------------------------------------------------------------------------
// GATE 2 — PYR-15: Serial-Chain & Over-Serialized Weak-Link Gate
// ---------------------------------------------------------------------------
function runPyr15(ctx) {
  const violations = [];
  const brokenChains = ctx.serialChains.filter((sc) => sc.enforcementStatus === 'broken');
  const partialChains = ctx.serialChains.filter((sc) => sc.enforcementStatus === 'partial');
  const overSerializedWeaks = ctx.weakRelations.filter(
    (wr) => wr.serializationStatus === 'over_serialized'
  );

  for (const sc of brokenChains) {
    violations.push(
      `Broken mandatory serial chain ${sc.id} (${sc.fromNode} -[MUST_ACK_BEFORE]-> ${sc.toNode}): ${sc.title} [${(sc.linkedFindings ?? []).join(',')}]`
    );
  }
  for (const wr of overSerializedWeaks) {
    violations.push(
      `Over-serialized weak relation ${wr.id} (${wr.fromNode} -[WEAK_OPTIONAL_DEP]-> ${wr.toNode}): ${wr.title} [${(wr.linkedFindings ?? []).join(',')}]`
    );
  }

  return makeCheckFromRule(
    ctx.ruleById,
    'PYR-15',
    violations,
    violations.length === 0
      ? `All ${ctx.serialChains.length} mandatory serial chains enforced/partial (0 broken) and 0/${ctx.weakRelations.length} weak relations over-serialized.`
      : `${brokenChains.length}/${ctx.serialChains.length} broken mandatory serial chains (${brokenChains.map((x) => x.id).join(', ')}) + ${overSerializedWeaks.length}/${ctx.weakRelations.length} over-serialized weak relations (${overSerializedWeaks.map((x) => x.id).join(', ')}).`,
    {
      totalSerialChains: ctx.serialChains.length,
      brokenSerialChains: brokenChains.map((x) => x.id),
      partialSerialChains: partialChains.map((x) => x.id),
      totalWeakRelations: ctx.weakRelations.length,
      overSerializedWeakRelations: overSerializedWeaks.map((x) => x.id),
    }
  );
}

// ---------------------------------------------------------------------------
// GATE 2 — PYR-16: Zero-Tolerance P0 Blocker Gate
// ---------------------------------------------------------------------------
function runPyr16(ctx) {
  const violations = [];
  const p0Findings = ctx.pokaYokeFindings.filter((f) => f.severity === 'P0');
  const blockers = p0Findings.filter((f) => f.status !== 'verified_guarded');

  for (const f of blockers) {
    violations.push(
      `P0 BLOCKER ${f.id} [${f.status}] (${f.metaMechanismId} | ${(f.affectedPlugins ?? []).join(',')}): ${f.title}`
    );
  }

  const blockerDetails = blockers.map((f) => ({
    id: f.id,
    status: f.status,
    metaMechanismId: f.metaMechanismId,
    affectedPlugins: f.affectedPlugins,
    title: f.title,
    codeAnchor: f.codeAnchor,
  }));

  return {
    check: makeCheckFromRule(
      ctx.ruleById,
      'PYR-16',
      violations,
      violations.length === 0
        ? `0 P0 blockers (${p0Findings.length}/${p0Findings.length} P0 findings verified_guarded).`
        : `BLOCKED_P0: ${blockers.length}/${p0Findings.length} P0 findings remain unguarded: [${blockers.map((f) => f.id).join(', ')}].`,
      {
        totalP0Findings: p0Findings.length,
        p0BlockerCount: blockers.length,
        p0Blockers: blockers.map((f) => f.id),
        p0BlockerDetails: blockerDetails,
      }
    ),
    p0Blockers: blockers.map((f) => f.id),
    p0BlockerDetails: blockerDetails,
  };
}

// ---------------------------------------------------------------------------
// Main Execution & Dual-Gate CLI Output
// ---------------------------------------------------------------------------
function main() {
  const strictReadiness = process.argv.includes('--strict-readiness');

  const { check: pyr01, parsed, ruleById } = runPyr01();
  const ctx = buildContext(parsed, ruleById);

  // Gate 1: Structural Integrity (PYR-01 .. PYR-12)
  const pyr02 = runPyr02(ctx);
  const pyr03 = runPyr03(ctx);
  const pyr04 = runPyr04(ctx);
  const pyr05 = runPyr05(ctx);
  const pyr06 = runPyr06(ctx);
  const pyr07 = runPyr07(ctx);
  const pyr08 = runPyr08(ctx);
  const pyr09 = runPyr09(ctx);
  const pyr10 = runPyr10(ctx);
  const pyr11 = runPyr11(ctx);
  const { check: pyr12, telemetry } = runPyr12(ctx, pyr07.metrics, pyr09.metrics, pyr10.metrics);

  // Gate 2: Production Readiness (PYR-13 .. PYR-16)
  const { check: pyr13, antiShielding } = runPyr13(ctx);
  const { check: pyr14, valueWeightMatrix } = runPyr14(
    ctx,
    antiShielding,
    telemetry.metricsCoverage,
    telemetry.findingsBreakdown
  );
  const pyr15 = runPyr15(ctx);
  const { check: pyr16, p0Blockers, p0BlockerDetails } = runPyr16(ctx);

  // Attach Gate 2 rich telemetry onto telemetry object for relation-map.html
  telemetry.antiShielding = antiShielding;
  telemetry.valueWeightMatrix = valueWeightMatrix;

  const structuralChecks = [
    pyr01,
    pyr02,
    pyr03,
    pyr04,
    pyr05,
    pyr06,
    pyr07,
    pyr08,
    pyr09,
    pyr10,
    pyr11,
    pyr12,
  ];
  const readinessChecks = [pyr13, pyr14, pyr15, pyr16];
  const checks = [...structuralChecks, ...readinessChecks];

  const structuralTotal = structuralChecks.length;
  const structuralPassed = structuralChecks.filter((c) => c.status === 'PASS').length;
  const structuralViolations = structuralChecks.reduce((sum, c) => sum + c.violationCount, 0);
  const structuralIntegrityStatus = structuralPassed === structuralTotal ? 'PASS' : 'FAIL';

  const readinessTotal = readinessChecks.length;
  const readinessPassed = readinessChecks.filter((c) => c.status === 'PASS').length;
  const readinessViolations = readinessChecks.reduce((sum, c) => sum + c.violationCount, 0);

  let productionReadinessStatus = 'READY';
  if (p0Blockers.length > 0) {
    productionReadinessStatus = 'BLOCKED_P0';
  } else if (readinessPassed < readinessTotal) {
    productionReadinessStatus = 'DEGRADED';
  }

  const unshieldedP0CoveragePct = valueWeightMatrix.byNeedPriority.P0.unshieldedAutomatedPct;
  const unshieldedP0LiveOfNonFormalPct = valueWeightMatrix.byNeedPriority.P0.unshieldedLiveOfNonFormalPct;
  const rawP0CoveragePct = valueWeightMatrix.byNeedPriority.P0.rawVerifiedPct;

  const v1VsV2Highlights = {
    schemaVersion: `${V1_BASELINE.schemaVersion} -> ${EXPECTED_SCHEMA_VERSION}`,
    ontologyFiles: `${V1_BASELINE.filesCount} -> ${REQUIRED_FILES.length} (+meta-mechanisms.json)`,
    redundantOwnedByEdges: `${V1_BASELINE.ownedByEdges} -> ${telemetry.edgesByType.OWNED_BY}`,
    totalEdges: `${V1_BASELINE.totalEdges} -> ${telemetry.counts.edges}`,
    tensionDriftCount: `${V1_BASELINE.tensionDriftCount} -> 0`,
    mLayerJaccardHighPairs: `${V1_BASELINE.mLayerJaccardHighPairs} -> ${telemetry.jaccardOverlap.byLayer.M.highOverlapPairsCount}`,
    directionalDecoupling: 'v1 symmetric FORBIDS_COUPLING contradiction -> v2 directional DAG (0 overlap, P-CC->P-DP allowed)',
    auditGateVerdict: `v1 false-green PASS (12/12) -> v2 Structural ${structuralIntegrityStatus} (${structuralPassed}/${structuralTotal}) | Readiness ${productionReadinessStatus} (${readinessPassed}/${readinessTotal})`,
    p0BlockersSurfaced: `${V1_BASELINE.p0FindingsCount} -> ${p0Blockers.length} [${p0Blockers.join(', ')}]`,
    p0CoverageShieldingDelta: `raw ${rawP0CoveragePct}% vs unshielded automated_live ${unshieldedP0CoveragePct}% (inflation +${Number((rawP0CoveragePct - unshieldedP0CoveragePct).toFixed(1))}pp)`,
  };
  telemetry.v1VsV2Highlights = v1VsV2Highlights;

  const defaultExitCode = structuralIntegrityStatus === 'PASS' ? 0 : 1;
  const strictReadinessExitCode =
    structuralIntegrityStatus === 'PASS' && productionReadinessStatus === 'READY' ? 0 : 2;
  const exitCode = strictReadiness ? strictReadinessExitCode : defaultExitCode;

  const report = {
    schemaVersion: EXPECTED_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    workspaceRoot: WORKSPACE_ROOT,
    governanceDir: GOVERNANCE_DIR,
    cliMode: strictReadiness ? 'strict-readiness' : 'default',
    summary: {
      structuralIntegrityStatus,
      productionReadinessStatus,
      structuralPassed,
      structuralTotal,
      structuralViolations,
      readinessPassed,
      readinessTotal,
      readinessViolations,
      totalChecks: checks.length,
      p0Blockers,
      p0BlockerCount: p0Blockers.length,
      p0BlockerDetails,
      unshieldedP0CoveragePct,
      unshieldedP0LiveOfNonFormalPct,
      rawP0CoveragePct,
      shieldingInflationP0Pp: Number((rawP0CoveragePct - unshieldedP0CoveragePct).toFixed(1)),
      concentrationAlertCount: telemetry.concentrationAlerts.length,
      defaultExitCode,
      strictReadinessExitCode,
      v1VsV2Highlights,
    },
    checks,
    telemetry,
  };

  // Write strict UTF-8 without BOM
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8' });

  // Print crisp Dual-Gate CLI Summary Table
  console.log('================================================================================');
  console.log(' ANTIGRAVITY ECOSYSTEM GOVERNANCE v2.0.0 — DUAL-GATE 16-CHECK AUDITOR');
  console.log('================================================================================');
  console.log(` Workspace : ${WORKSPACE_ROOT}`);
  console.log(` Report    : ${REPORT_PATH}`);
  console.log(` Mode      : ${strictReadiness ? '--strict-readiness (CI release gate)' : 'default (structural gate)'}`);
  console.log(
    ` Entities  : P=${telemetry.counts.plugins} | N=${telemetry.counts.needs} | C=${telemetry.counts.constraints} | S=${telemetry.counts.strategies} | M=${telemetry.counts.metrics} | MM=${telemetry.counts.metaMechanisms} | Edges=${telemetry.counts.edges} (OWNED_BY=${telemetry.edgesByType.OWNED_BY}) | T=${telemetry.counts.tensions} | SC=${telemetry.counts.serialChains} | WR=${telemetry.counts.weakRelations} | PYF=${telemetry.counts.pokaYokeFindings}`
  );
  console.log('--------------------------------------------------------------------------------');
  console.log(' GATE 1 — STRUCTURAL INTEGRITY (PYR-01 .. PYR-12)');
  console.log(' ID     | STATUS | VIOL | CHECK & SUMMARY');
  console.log('--------------------------------------------------------------------------------');
  for (const c of structuralChecks) {
    console.log(
      ` ${c.id.padEnd(6, ' ')} | ${c.status.padEnd(6, ' ')} | ${String(c.violationCount).padStart(4, ' ')} | ${c.title}`
    );
    console.log(`        |        |      | -> ${c.summary}`);
    for (const v of c.violations.slice(0, 12)) {
      console.log(`        |  [!]   |      |    * ${v}`);
    }
    if (c.violations.length > 12) {
      console.log(`        |  [!]   |      |    * ... and ${c.violations.length - 12} more`);
    }
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(' GATE 2 — PRODUCTION READINESS (PYR-13 .. PYR-16, ANTI-FALSE-GREEN)');
  console.log(' ID     | STATUS | VIOL | CHECK & SUMMARY');
  console.log('--------------------------------------------------------------------------------');
  for (const c of readinessChecks) {
    console.log(
      ` ${c.id.padEnd(6, ' ')} | ${c.status.padEnd(6, ' ')} | ${String(c.violationCount).padStart(4, ' ')} | ${c.title}`
    );
    console.log(`        |        |      | -> ${c.summary}`);
    for (const v of c.violations.slice(0, 12)) {
      console.log(`        |  [X]   |      |    * ${v}`);
    }
    if (c.violations.length > 12) {
      console.log(`        |  [X]   |      |    * ... and ${c.violations.length - 12} more`);
    }
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(
    ` METRICS (4-STATE) : verified=${telemetry.metricsCoverage.byStatus.verified.count} (${telemetry.metricsCoverage.byStatus.verified.percent}%), partial=${telemetry.metricsCoverage.byStatus.partial.count} (${telemetry.metricsCoverage.byStatus.partial.percent}%), manual_only=${telemetry.metricsCoverage.byStatus.manual_only.count} (${telemetry.metricsCoverage.byStatus.manual_only.percent}%), gap=${telemetry.metricsCoverage.byStatus.gap.count} (${telemetry.metricsCoverage.byStatus.gap.percent}%)`
  );
  console.log(
    ` UNSHIELDED LIVE   : automated_live verified=${telemetry.metricsCoverage.automatedLiveVerified.count}/${telemetry.metricsCoverage.total} (${telemetry.metricsCoverage.automatedLiveVerified.percent}%) | P0 nonFormal=${unshieldedP0LiveOfNonFormalPct}% (live/all=${unshieldedP0CoveragePct}%, raw=${rawP0CoveragePct}%)`
  );
  console.log(
    ` VALUE-WEIGHT      : nonFormal P0=${valueWeightMatrix.byNeedPriority.P0.unshieldedLiveOfNonFormalPct}% | P1=${valueWeightMatrix.byNeedPriority.P1.unshieldedLiveOfNonFormalPct}% | P2=${valueWeightMatrix.byNeedPriority.P2.unshieldedLiveOfNonFormalPct}% (live/all: P0=${valueWeightMatrix.byNeedPriority.P0.unshieldedAutomatedPct}% P1=${valueWeightMatrix.byNeedPriority.P1.unshieldedAutomatedPct}% P2=${valueWeightMatrix.byNeedPriority.P2.unshieldedAutomatedPct}%) | runtime_telemetry=${valueWeightMatrix.runtimeTelemetryAutomatedLivePct}% | static_audit=${valueWeightMatrix.staticAuditAutomatedLivePct}%`
  );
  console.log(
    ` P0 BLOCKERS (${p0Blockers.length})   : ${p0Blockers.length ? p0Blockers.join(', ') : 'NONE'}`
  );
  console.log(
    ` v1 -> v2 DELTA    : OWNED_BY 136->${telemetry.edgesByType.OWNED_BY} | M-Jaccard>=0.5 14->${telemetry.jaccardOverlap.byLayer.M.highOverlapPairsCount} | Tension drift 2->0`
  );
  console.log('================================================================================');
  console.log(
    ` GATE 1 (STRUCTURAL) : ${structuralIntegrityStatus} (${structuralPassed}/${structuralTotal}, ${structuralViolations} violations)`
  );
  console.log(
    ` GATE 2 (READINESS)  : ${productionReadinessStatus} (${readinessPassed}/${readinessTotal}, ${readinessViolations} violations, P0 blockers=${p0Blockers.length})`
  );
  console.log(` EXIT CODE           : ${exitCode}`);
  console.log('================================================================================');

  process.exit(exitCode);
}

main();
