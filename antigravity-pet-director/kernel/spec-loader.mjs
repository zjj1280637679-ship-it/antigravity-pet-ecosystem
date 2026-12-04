import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");
const DEFAULT_SPECS_DIR = resolve(__dirname, "..", "specs");

/**
 * Read build-info.json from plugin root (BUILD-ID contract #19 C1).
 * Falls back to buildId="dev" when build-info.json does not exist or is invalid.
 * @param {string} [rootDir]
 * @returns {{ plugin: string, version: string, buildId: string, builtAt: string|null, mtimeMs: number }}
 */
export function readBuildInfo(rootDir = ROOT_DIR) {
  const buildInfoPath = join(rootDir, "build-info.json");
  const fallback = {
    plugin: "pet-director",
    version: "1.0.0",
    buildId: "dev",
    builtAt: null,
    mtimeMs: 0
  };
  try {
    if (!existsSync(buildInfoPath)) {
      return fallback;
    }
    const st = statSync(buildInfoPath);
    const raw = readFileSync(buildInfoPath);
    const text = (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)
      ? raw.subarray(3).toString("utf8")
      : raw.toString("utf8");
    const parsed = JSON.parse(text);
    const buildId = typeof parsed?.buildId === "string" && parsed.buildId.trim() ? parsed.buildId.trim() : "dev";
    return {
      plugin: typeof parsed?.plugin === "string" && parsed.plugin.trim() ? parsed.plugin.trim() : "pet-director",
      version: typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : "1.0.0",
      buildId,
      builtAt: typeof parsed?.builtAt === "string" ? parsed.builtAt : null,
      mtimeMs: Number(st.mtimeMs) || 0
    };
  } catch {
    return fallback;
  }
}

export function getBuildInfoMtimeMs(rootDir = ROOT_DIR) {
  try {
    const buildInfoPath = join(rootDir, "build-info.json");
    if (!existsSync(buildInfoPath)) return 0;
    return Number(statSync(buildInfoPath).mtimeMs) || 0;
  } catch {
    return 0;
  }
}

export const SPEC_FILES = Object.freeze([
  "surface-endpoints.json",
  "director-fsm.json",
  "director-presets.json",
  "architecture-kg.json",
  "wire-contract.json",
  "attention-channels.json"
]);

export const VALID_PRESET_ENUMS = Object.freeze({
  desktopAmbientStyle: Object.freeze(["aura_orbit", "prism_halo", "minimal"]),
  desktopShadowMode: Object.freeze(["auto", "character_only", "stage_pedestal"]),
  stageCursorMode: Object.freeze(["native", "fx_pointer", "hidden"]),
  stageActorFxPolicy: Object.freeze(["auto", "character_only", "stage_enhanced"])
});

let cachedSpecs = null;
let cachedSpecsDir = null;

function readJsonNoBom(filePath) {
  const raw = readFileSync(filePath);
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    throw new Error(`UTF-8 BOM detected in spec file: ${filePath}`);
  }
  const text = raw.toString("utf8");
  return JSON.parse(text);
}

function validateSpecs(specs) {
  const { endpoints, fsm, presets, kg, wireContract, attentionChannels } = specs;

  if (!endpoints?.director || !endpoints?.surfaces?.canvas || !endpoints?.surfaces?.desktop || !endpoints?.surfaces?.stage) {
    throw new Error("Invalid surface-endpoints.json: missing director or surface definitions");
  }
  if (endpoints.director?.endpoints?.events !== "/api/events") {
    throw new Error("Invalid surface-endpoints.json: director.endpoints.events must be '/api/events' (v3-C)");
  }

  // Validate attention-channels.json (v3-A): acyclic strictly ordered priorities + negative-liberty defaults
  if (!attentionChannels || !Array.isArray(attentionChannels.channels) || attentionChannels.channels.length < 3) {
    throw new Error("Invalid attention-channels.json: expected at least 3 channels");
  }
  const seenPriorities = new Set();
  const seenChannelIds = new Set();
  for (const ch of attentionChannels.channels) {
    if (!ch?.id || typeof ch.priority !== "number" || !Number.isFinite(ch.priority)) {
      throw new Error(`Invalid attention-channels.json: malformed channel ${JSON.stringify(ch)}`);
    }
    if (seenChannelIds.has(ch.id)) {
      throw new Error(`Invalid attention-channels.json: duplicate channel id '${ch.id}'`);
    }
    if (seenPriorities.has(ch.priority)) {
      throw new Error(`Invalid attention-channels.json: duplicate priority ${ch.priority} breaks acyclic total order`);
    }
    seenChannelIds.add(ch.id);
    seenPriorities.add(ch.priority);
  }
  if (attentionChannels.yieldPolicies?.desktop?.onPreempt?.AMBIENT_MAY_DUCK !== "coexist") {
    throw new Error("DIR-REDLINE-04 violation: attention-channels desktop.onPreempt.AMBIENT_MAY_DUCK must default to 'coexist'");
  }
  if (attentionChannels.yieldPolicies?.canvas?.onPreempt?.TRANSIENT_EXCLUSIVE !== "coexist") {
    throw new Error("DIR-REDLINE-04 violation: attention-channels canvas.onPreempt.TRANSIENT_EXCLUSIVE must default to 'coexist'");
  }

  if (!Array.isArray(fsm?.states) || fsm.states.length !== 9) {
    throw new Error(`Invalid director-fsm.json: expected 9 states, got ${fsm?.states?.length ?? 0}`);
  }
  if (fsm.initialState !== "BOOTING" || !fsm.states.includes(fsm.initialState)) {
    throw new Error("Invalid director-fsm.json: initialState must be BOOTING");
  }
  if (!Array.isArray(fsm?.invariants) || fsm.invariants.length !== 8) {
    throw new Error(`Invalid director-fsm.json: expected 8 invariants, got ${fsm?.invariants?.length ?? 0}`);
  }
  if (fsm.defaultConfig?.rosterSyncPolicy !== "independent") {
    throw new Error("DIR-REDLINE-04 violation: default rosterSyncPolicy must be 'independent'");
  }
  if (fsm.defaultConfig?.canvasOpenDesktopPolicy !== "keep_both") {
    throw new Error("DIR-REDLINE-04 violation: default canvasOpenDesktopPolicy must be 'keep_both'");
  }

  if (!Array.isArray(presets?.artClasses) || presets.artClasses.length !== 5) {
    throw new Error(`Invalid director-presets.json: expected 5 artClasses, got ${presets?.artClasses?.length ?? 0}`);
  }
  const totalObjects = presets.artClasses.reduce((sum, cls) => sum + (Array.isArray(cls.objects) ? cls.objects.length : 0), 0);
  if (totalObjects !== 22) {
    throw new Error(`Invalid director-presets.json: expected 22 canonical objects, got ${totalObjects}`);
  }
  const aliasKeys = Object.keys(presets?.legacyAliases ?? {});
  if (aliasKeys.length !== 14) {
    throw new Error(`Invalid director-presets.json: expected 14 legacy aliases, got ${aliasKeys.length}`);
  }
  if (!Array.isArray(presets?.presets) || presets.presets.length !== 6) {
    throw new Error(`Invalid director-presets.json: expected 6 scene presets, got ${presets?.presets?.length ?? 0}`);
  }

  const classMap = new Map(presets.artClasses.map((c) => [c.id, new Set(c.objects)]));
  const stageOnlySet = new Set((presets.stageOnlyObjects ?? []).map((o) => o.id));
  for (const preset of presets.presets) {
    for (const surfaceKey of ["canvas", "desktop", "stage"]) {
      const cast = preset[surfaceKey];
      if (!cast?.classId || !cast?.variant) {
        throw new Error(`Invalid preset '${preset.id}': missing ${surfaceKey} cast`);
      }
      if (surfaceKey === "stage" && stageOnlySet.has(cast.classId) && stageOnlySet.has(cast.variant)) {
        continue;
      }
      const allowed = classMap.get(cast.classId);
      if (!allowed || !allowed.has(cast.variant)) {
        throw new Error(`Invalid preset '${preset.id}': ${surfaceKey} cast ${cast.classId}/${cast.variant} not in 5x22 catalog`);
      }
    }
    if (!VALID_PRESET_ENUMS.desktopAmbientStyle.includes(preset.desktop.ambientStyle)) {
      throw new Error(`Invalid preset '${preset.id}': desktop.ambientStyle '${preset.desktop.ambientStyle}' not in ${VALID_PRESET_ENUMS.desktopAmbientStyle.join(", ")}`);
    }
    if (!VALID_PRESET_ENUMS.desktopShadowMode.includes(preset.desktop.shadowMode)) {
      throw new Error(`Invalid preset '${preset.id}': desktop.shadowMode '${preset.desktop.shadowMode}' not in ${VALID_PRESET_ENUMS.desktopShadowMode.join(", ")}`);
    }
    if (!VALID_PRESET_ENUMS.stageCursorMode.includes(preset.stage.cursorMode)) {
      throw new Error(`Invalid preset '${preset.id}': stage.cursorMode '${preset.stage.cursorMode}' not in ${VALID_PRESET_ENUMS.stageCursorMode.join(", ")}`);
    }
    if (!VALID_PRESET_ENUMS.stageActorFxPolicy.includes(preset.stage.actorFxPolicy)) {
      throw new Error(`Invalid preset '${preset.id}': stage.actorFxPolicy '${preset.stage.actorFxPolicy}' not in ${VALID_PRESET_ENUMS.stageActorFxPolicy.join(", ")}`);
    }
  }

  if (kg?.plugin?.id !== "pet-director") {
    throw new Error("Invalid architecture-kg.json: plugin.id must be 'pet-director'");
  }
  if (!Array.isArray(kg?.redlines) || kg.redlines.length !== 4) {
    throw new Error(`Invalid architecture-kg.json: expected 4 redlines, got ${kg?.redlines?.length ?? 0}`);
  }

  if (wireContract?.plugin !== "pet-director" || wireContract?.port !== 19540 || wireContract?.shutdownEndpoint !== "/api/shutdown") {
    throw new Error("Invalid wire-contract.json: missing plugin/port/shutdownEndpoint");
  }
  if (!wireContract?.expectedUpstreamFixtures?.stageStatusGolden?.frame?.fsmState) {
    throw new Error("Invalid wire-contract.json: missing expectedUpstreamFixtures.stageStatusGolden");
  }
}

/**
 * Load and validate all 5 SSOT JSON specs (UTF-8 without BOM).
 * @param {string} [specsDir]
 * @returns {{ endpoints: object, fsm: object, presets: object, kg: object, wireContract: object }}
 */
export function loadSpecs(specsDir = DEFAULT_SPECS_DIR) {
  const resolvedDir = resolve(specsDir);
  if (cachedSpecs && cachedSpecsDir === resolvedDir) {
    return cachedSpecs;
  }

  const specs = {
    endpoints: readJsonNoBom(join(resolvedDir, "surface-endpoints.json")),
    fsm: readJsonNoBom(join(resolvedDir, "director-fsm.json")),
    presets: readJsonNoBom(join(resolvedDir, "director-presets.json")),
    kg: readJsonNoBom(join(resolvedDir, "architecture-kg.json")),
    wireContract: readJsonNoBom(join(resolvedDir, "wire-contract.json")),
    attentionChannels: readJsonNoBom(join(resolvedDir, "attention-channels.json"))
  };

  validateSpecs(specs);
  cachedSpecs = specs;
  cachedSpecsDir = resolvedDir;
  return specs;
}

/**
 * Resolve a canonical art class, canonical object id, stage-only id, or legacy alias.
 * Preserves explicitVariant whenever provided.
 * @param {string} inputClassOrAlias
 * @param {string|null} [explicitVariant]
 * @param {{ presets: object }|null} [specs]
 * @returns {{ classId: string, variant: string, stageOnly: boolean, resolvedFrom: string, legacyAlias: string|null, validInClass: boolean }|null}
 */
export function resolveCanonicalCast(inputClassOrAlias, explicitVariant = null, specs = null) {
  if (typeof inputClassOrAlias !== "string") {
    return null;
  }
  const token = inputClassOrAlias.trim();
  if (!token) {
    return null;
  }

  const activeSpecs = specs ?? loadSpecs();
  const { artClasses, stageOnlyObjects = [], legacyAliases = {} } = activeSpecs.presets;
  const cleanVariant = typeof explicitVariant === "string" && explicitVariant.trim() ? explicitVariant.trim() : null;

  const stageOnlyMatch = stageOnlyObjects.find((o) => o.id === token || o.classId === token);
  if (stageOnlyMatch) {
    const variant = cleanVariant ?? stageOnlyMatch.variant;
    return {
      classId: stageOnlyMatch.classId,
      variant,
      stageOnly: true,
      resolvedFrom: "stage-only",
      legacyAlias: null,
      validInClass: variant === stageOnlyMatch.variant
    };
  }

  const classById = new Map(artClasses.map((c) => [c.id, c]));
  if (classById.has(token)) {
    const cls = classById.get(token);
    const variant = cleanVariant ?? cls.objects[0];
    return {
      classId: cls.id,
      variant,
      stageOnly: false,
      resolvedFrom: "canonical-class",
      legacyAlias: null,
      validInClass: cls.objects.includes(variant)
    };
  }

  if (Object.prototype.hasOwnProperty.call(legacyAliases, token)) {
    const alias = legacyAliases[token];
    const cls = classById.get(alias.classId);
    const variant = cleanVariant ?? alias.defaultVariant;
    return {
      classId: alias.classId,
      variant,
      stageOnly: false,
      resolvedFrom: "legacy-alias",
      legacyAlias: token,
      validInClass: cls ? cls.objects.includes(variant) : false
    };
  }

  for (const cls of artClasses) {
    if (cls.objects.includes(token)) {
      const variant = cleanVariant ?? token;
      return {
        classId: cls.id,
        variant,
        stageOnly: false,
        resolvedFrom: "canonical-object",
        legacyAlias: null,
        validInClass: cls.objects.includes(variant)
      };
    }
  }

  return null;
}

/**
 * List all curated scene presets.
 * @param {{ presets: object }|null} [specs]
 * @returns {Array<object>}
 */
export function listPresets(specs = null) {
  const activeSpecs = specs ?? loadSpecs();
  return activeSpecs.presets.presets.map((p) => structuredClone(p));
}

/**
 * Fetch a single scene preset by id.
 * @param {string} id
 * @param {{ presets: object }|null} [specs]
 * @returns {object|null}
 */
export function getPreset(id, specs = null) {
  if (typeof id !== "string" || !id.trim()) {
    return null;
  }
  const activeSpecs = specs ?? loadSpecs();
  const found = activeSpecs.presets.presets.find((p) => p.id === id.trim());
  return found ? structuredClone(found) : null;
}

/**
 * Merge and validate partial director config against director-fsm.json policyEnums.
 * @param {object} [partialConfig]
 * @param {{ fsm: object }|null} [specs]
 * @returns {{ config: object, errors: string[] }}
 */
export function validateConfig(partialConfig = {}, specs = null) {
  const activeSpecs = specs ?? loadSpecs();
  const defaults = activeSpecs.fsm.defaultConfig;
  const enums = activeSpecs.fsm.policyEnums;
  const errors = [];
  const next = { ...defaults };

  if (partialConfig && typeof partialConfig === "object") {
    if (typeof partialConfig.enabled === "boolean") {
      next.enabled = partialConfig.enabled;
    } else if (partialConfig.enabled !== undefined) {
      errors.push("enabled must be a boolean");
    }

    for (const key of ["rosterSyncPolicy", "aiControlDesktopPolicy", "canvasOpenDesktopPolicy", "batonReturnCue"]) {
      if (partialConfig[key] !== undefined) {
        if (enums[key].includes(partialConfig[key])) {
          next[key] = partialConfig[key];
        } else {
          errors.push(`Invalid ${key}: '${partialConfig[key]}' (allowed: ${enums[key].join(", ")})`);
        }
      }
    }

    for (const [key, min, max] of [
      ["pollIntervalMs", 150, 10000],
      ["celebrationMs", 100, 10000],
      ["httpPort", 1024, 65535]
    ]) {
      if (partialConfig[key] !== undefined) {
        const num = Number(partialConfig[key]);
        if (Number.isInteger(num) && num >= min && num <= max) {
          next[key] = num;
        } else {
          errors.push(`Invalid ${key}: must be integer in [${min}, ${max}]`);
        }
      }
    }
  }

  return { config: next, errors };
}
