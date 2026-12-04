import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Decoupled Loopback HTTP Yield-Island Prompt Client + Headless Quiet-Wait Fallback.
 * Strictly obeys REDLINE-01 & LOOPBACK-AUTH v2 (#19 A4):
 * - ZERO GUI code or plugin coupling.
 * - Discovers stage-fx port & X-SFX-Token from <APPDATA>\antigravity-stage-fx\runtime.json
 *   (no hardcoded user path; falls back to default :19520 ONLY when runtime.json is missing).
 * - Retries once on HTTP 401 after re-reading runtime.json.
 */

const STAGE_FX_DEFAULT_PORT = 19520;
const STAGE_FX_TOKEN_HEADER = "X-SFX-Token";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function resolveAppDataDir(explicitDir = null) {
  if (typeof explicitDir === "string" && explicitDir.trim()) return explicitDir.trim();
  if (process.env.AGY_CUA_APPDATA_DIR && process.env.AGY_CUA_APPDATA_DIR.trim()) {
    return process.env.AGY_CUA_APPDATA_DIR.trim();
  }
  if (process.env.APPDATA && process.env.APPDATA.trim()) return process.env.APPDATA.trim();
  return path.join(os.homedir(), "AppData", "Roaming");
}

export function discoverStageFxRuntime(appDataDir = null) {
  const baseDir = resolveAppDataDir(appDataDir);
  const runtimeFile = path.join(baseDir, "antigravity-stage-fx", "runtime.json");
  const fallbackOrigin = `http://127.0.0.1:${STAGE_FX_DEFAULT_PORT}`;
  try {
    if (!fs.existsSync(runtimeFile)) {
      return { found: false, runtimeFile, port: STAGE_FX_DEFAULT_PORT, origin: fallbackOrigin, token: "" };
    }
    const raw = fs.readFileSync(runtimeFile, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    const port = Number(parsed?.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { found: false, corrupt: true, runtimeFile, port: STAGE_FX_DEFAULT_PORT, origin: fallbackOrigin, token: "" };
    }
    const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
    return {
      found: true,
      runtimeFile,
      port,
      origin: `http://127.0.0.1:${port}`,
      token,
      pid: Number(parsed?.pid || 0),
    };
  } catch {
    return { found: false, corrupt: true, runtimeFile, port: STAGE_FX_DEFAULT_PORT, origin: fallbackOrigin, token: "" };
  }
}

async function postYieldPromptOnce({ url, token, payload, timeoutMs }) {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (token) headers[STAGE_FX_TOKEN_HEADER] = token;
  const promptCtrl = new AbortController();
  const promptTimer = setTimeout(() => promptCtrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: promptCtrl.signal,
    });
  } finally {
    clearTimeout(promptTimer);
  }
}

export async function requestYieldDecision({
  promptUrl,
  title = "检测到真人操作 · 已礼让暂停",
  reason = "PHYSICAL_PREEMPT",
  attempt = 1,
  maxRetries = 3,
  quietWaitMs = 3500,
  maxTotalWaitMs = 25000,
  probeTimeoutMs = 450,
  daemon = null,
  appDataDir = null,
  token: explicitToken = null,
} = {}) {
  const discovered = discoverStageFxRuntime(appDataDir);
  const envUrl = process.env.CUA_YIELD_PROMPT_URL || "";
  const url =
    promptUrl ||
    envUrl ||
    `${discovered.origin}/api/yield-prompt`;
  let token = typeof explicitToken === "string" ? explicitToken : discovered.token;
  const canRefreshFromRuntime = !promptUrl && !envUrl;

  // 1. Try standard loopback Dynamic Island prompt endpoint if configured & reachable
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname)) {
        const healthUrl = `${parsed.origin}/healthz`;
        const probeCtrl = new AbortController();
        const probeTimer = setTimeout(() => probeCtrl.abort(), probeTimeoutMs);
        let alive = false;
        try {
          const hr = await fetch(healthUrl, { signal: probeCtrl.signal });
          alive = hr.ok;
        } catch {
          alive = false;
        } finally {
          clearTimeout(probeTimer);
        }

        if (alive) {
          const payload = { title, reason, attempt, maxRetries, quietWaitMs, maxTotalWaitMs };
          let resp = await postYieldPromptOnce({
            url,
            token,
            payload,
            timeoutMs: maxTotalWaitMs + 5000,
          });
          // #19 A4: Retry once on 401 after re-reading runtime.json
          if (resp.status === 401) {
            const refreshed = discoverStageFxRuntime(appDataDir);
            if (refreshed.found && refreshed.token) {
              const retryUrl = canRefreshFromRuntime ? `${refreshed.origin}/api/yield-prompt` : url;
              token = refreshed.token;
              resp = await postYieldPromptOnce({
                url: retryUrl,
                token,
                payload,
                timeoutMs: maxTotalWaitMs + 5000,
              });
            }
          }
          if (resp.ok) {
            const data = await resp.json();
            if (data && typeof data.decision === "string") {
              return {
                decision: data.decision,
                source: data.source || "http_yield_island",
                waitedMs: Number(data.waitedMs || 0),
                transport: "http_island",
              };
            }
          }
        }
      }
    } catch {
      // Fall through cleanly to headless quiet-window convergence
    }
  }

  // 2. Standalone headless quiet-window fallback (debounces if physical cursor keeps moving!)
  const start = Date.now();
  let quietStart = start;
  let lastCursor = null;

  if (daemon && !daemon.dryRun) {
    try {
      const fg = await daemon.request("get_foreground", {}, 1000);
      if (fg?.cursor) lastCursor = { x: fg.cursor.x, y: fg.cursor.y };
    } catch {}
  }

  while (true) {
    const now = Date.now();
    if (now - start >= maxTotalWaitMs) {
      return { decision: "exhausted", source: "headless_wall_clock_limit", waitedMs: now - start, transport: "headless" };
    }
    if (now - quietStart >= quietWaitMs) {
      return { decision: "auto_retry", source: "headless_quiet_timeout", waitedMs: now - start, transport: "headless" };
    }
    await sleep(Math.min(200, Math.max(40, quietWaitMs - (now - quietStart))));
    if (daemon && !daemon.dryRun) {
      try {
        const fg = await daemon.request("get_foreground", {}, 800);
        if (fg?.cursor && lastCursor) {
          const dist = Math.hypot(fg.cursor.x - lastCursor.x, fg.cursor.y - lastCursor.y);
          if (dist > 8) {
            quietStart = Date.now();
          }
          lastCursor = { x: fg.cursor.x, y: fg.cursor.y };
        }
      } catch {}
    }
  }
}
