import fs from 'node:fs';
import path from 'node:path';

export const TOKEN_HEADER_NAMES = Object.freeze([
  'X-LC-Token',
  'X-DP-Token',
  'X-DPET-Token',
  'X-SFX-Token',
  'X-DIR-Token',
  'X-PD-Token',
]);

export const DEFAULT_CACHE_POLICY = Object.freeze({
  maxFiles: 64,
  maxBytes: 8 * 1024 * 1024,
  ttlMs: 24 * 60 * 60 * 1000,
});

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TOKEN_HEADER_RE = new RegExp(
  `\\b((?:${TOKEN_HEADER_NAMES.map(escapeRegex).join('|')})\\s*[:=]\\s*["']?)[^\\s"',;}{]{6,}`,
  'gi'
);

const SENSITIVE_EXACT_BASENAMES = new Set([
  '.env',
  'runtime.json',
  'bridge.json',
  'authorized_keys',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  'kubeconfig',
]);

const SENSITIVE_EXTS = new Set([
  '.key',
  '.pem',
  '.pfx',
  '.p12',
  '.jks',
  '.keystore',
  '.ppk',
  '.env',
]);

const SENSITIVE_BASENAME_RES = [
  /^\.env(?:\..+)?$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..+)?$/i,
  /^ext_prefs.*\.json$/i,
  /credentials/i,
  /secret/i,
];

const SENSITIVE_SEGMENT_RES = [
  /credentials/i,
  /secrets?/i,
];

/**
 * Case-insensitive sensitive file path denylist covering both Windows (\) and POSIX (/) separators.
 */
export function isSensitivePath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const norm = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return false;

  const segments = norm.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  const base = segments[segments.length - 1];
  const lowerBase = base.toLowerCase();

  if (SENSITIVE_EXACT_BASENAMES.has(lowerBase)) return true;

  const dotIdx = lowerBase.lastIndexOf('.');
  if (dotIdx > 0) {
    const ext = lowerBase.slice(dotIdx);
    if (SENSITIVE_EXTS.has(ext)) return true;
  }

  for (const re of SENSITIVE_BASENAME_RES) {
    if (re.test(lowerBase)) return true;
  }

  // Check directory segments (skip drive letter like "c:")
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i].toLowerCase();
    if (/^[a-z]:$/.test(seg)) continue;
    for (const re of SENSITIVE_SEGMENT_RES) {
      if (re.test(seg)) return true;
    }
  }

  return false;
}

/**
 * Redacts private keys, common API keys, Bearer tokens, manifest-listed loopback token headers,
 * key-value secrets, and standalone 64-hex session tokens.
 */
export function redactSecrets(text) {
  let out = String(text ?? '');
  if (!out) return '';
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]'
  );
  out = out.replace(
    /\b(?:gh[opsu]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    '[REDACTED_GH_TOKEN]'
  );
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]');
  out = out.replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_KEY]');
  out = out.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]');
  out = out.replace(TOKEN_HEADER_RE, '$1[REDACTED]');
  out = out.replace(
    /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|secret|password|passwd)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    '$1[REDACTED]'
  );
  out = out.replace(/\b[0-9a-f]{64}\b/gi, '[REDACTED_HEX_TOKEN]');
  return out;
}

const ENV_SECRET_ASSIGN_RE =
  /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|PRIVATE_KEY|CREDENTIALS)[A-Z0-9_]*\s*=\s*["']?[^\s"'\r\n]{4,}/im;
const RUNTIME_TOKEN_JSON_RE = /"token"\s*:\s*"[0-9a-f]{32,}"/i;
const EXT_PREFS_JSON_RE = /"rev"\s*:\s*\d+[\s\S]{0,160}"prefs"\s*:\s*\{/i;

/**
 * Detects whether raw cached text contains unredacted secrets or sensitive config/runtime blobs
 * (used when pruning legacy <sha1>.txt cache entries whose original filename is unknown).
 */
export function containsSensitiveContent(text) {
  if (!text || typeof text !== 'string') return false;
  if (redactSecrets(text) !== text) return true;
  if (ENV_SECRET_ASSIGN_RE.test(text)) return true;
  if (RUNTIME_TOKEN_JSON_RE.test(text)) return true;
  if (EXT_PREFS_JSON_RE.test(text)) return true;
  return false;
}

function readCacheIndexSafe(indexPath) {
  try {
    if (!fs.existsSync(indexPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveCachePolicy(overrides = {}) {
  const maxFiles = Math.max(
    1,
    Math.floor(
      Number(overrides.maxFiles ?? process.env.LIVE_CANVAS_CACHE_MAX_FILES ?? DEFAULT_CACHE_POLICY.maxFiles) ||
        DEFAULT_CACHE_POLICY.maxFiles
    )
  );
  const maxBytes = Math.max(
    1024,
    Math.floor(
      Number(overrides.maxBytes ?? process.env.LIVE_CANVAS_CACHE_MAX_BYTES ?? DEFAULT_CACHE_POLICY.maxBytes) ||
        DEFAULT_CACHE_POLICY.maxBytes
    )
  );
  const ttlMs = Math.max(
    1000,
    Math.floor(
      Number(overrides.ttlMs ?? process.env.LIVE_CANVAS_CACHE_TTL_MS ?? DEFAULT_CACHE_POLICY.ttlMs) ||
        DEFAULT_CACHE_POLICY.ttlMs
    )
  );
  return { maxFiles, maxBytes, ttlMs };
}

/**
 * Cleans a cache directory:
 * 1) Deletes files matching the sensitive path denylist (by filename or cache-index.json)
 *    OR containing unredacted sensitive content (covers legacy sha1-named cache files).
 * 2) Deletes entries older than ttlMs.
 * 3) Enforces maxFiles and maxBytes via LRU eviction (most recent mtimeMs kept first).
 */
export function pruneCacheDir(cacheDir, opts = {}) {
  const { maxFiles, maxBytes, ttlMs } = resolveCachePolicy(opts);
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const dryRun = Boolean(opts.dryRun);

  const result = {
    ok: true,
    cacheDir,
    dryRun,
    policy: { maxFiles, maxBytes, ttlMs },
    scanned: 0,
    removedSensitive: 0,
    removedExpired: 0,
    removedLru: 0,
    remainingFiles: 0,
    remainingBytes: 0,
  };

  if (!cacheDir || !fs.existsSync(cacheDir)) {
    return result;
  }

  let entries = [];
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return result;
  }

  const indexPath = path.join(cacheDir, 'cache-index.json');
  const indexMap = readCacheIndexSafe(indexPath);
  let indexDirty = false;
  const survivors = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (ent.name === 'cache-index.json') continue;
    const fullPath = path.join(cacheDir, ent.name);
    let st;
    try {
      st = fs.statSync(fullPath);
    } catch {
      continue;
    }

    // Remove stray temp files
    if (ent.name.endsWith('.tmp')) {
      if (!dryRun) {
        try { fs.unlinkSync(fullPath); } catch {}
      }
      continue;
    }

    result.scanned += 1;
    const recordedPath = typeof indexMap[ent.name] === 'string' ? indexMap[ent.name] : '';
    let hitSensitive = isSensitivePath(ent.name) || (recordedPath && isSensitivePath(recordedPath));

    if (!hitSensitive) {
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        if (containsSensitiveContent(raw)) {
          hitSensitive = true;
        }
      } catch {
        // ignore unreadable files
      }
    }

    if (hitSensitive) {
      result.removedSensitive += 1;
      if (!dryRun) {
        try { fs.unlinkSync(fullPath); } catch {}
        if (Object.prototype.hasOwnProperty.call(indexMap, ent.name)) {
          delete indexMap[ent.name];
          indexDirty = true;
        }
      }
      continue;
    }

    if (nowMs - st.mtimeMs > ttlMs) {
      result.removedExpired += 1;
      if (!dryRun) {
        try { fs.unlinkSync(fullPath); } catch {}
        if (Object.prototype.hasOwnProperty.call(indexMap, ent.name)) {
          delete indexMap[ent.name];
          indexDirty = true;
        }
      }
      continue;
    }

    survivors.push({
      name: ent.name,
      fullPath,
      size: st.size,
      mtimeMs: st.mtimeMs,
    });
  }

  // LRU order: keep most recently used (highest mtimeMs) first
  survivors.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  let keptFiles = 0;
  let keptBytes = 0;
  for (const item of survivors) {
    if (keptFiles < maxFiles && keptBytes + item.size <= maxBytes) {
      keptFiles += 1;
      keptBytes += item.size;
    } else {
      result.removedLru += 1;
      if (!dryRun) {
        try { fs.unlinkSync(item.fullPath); } catch {}
        if (Object.prototype.hasOwnProperty.call(indexMap, item.name)) {
          delete indexMap[item.name];
          indexDirty = true;
        }
      }
    }
  }

  if (!dryRun && indexDirty && fs.existsSync(indexPath)) {
    try {
      fs.writeFileSync(indexPath, JSON.stringify(indexMap, null, 2), 'utf8');
    } catch {}
  }

  result.remainingFiles = keptFiles;
  result.remainingBytes = keptBytes;
  return result;
}
