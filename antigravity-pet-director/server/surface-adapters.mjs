import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_TIMEOUT_MS = 900;

export const ACTIVE_STAGE_STATES = Object.freeze(
  new Set([
    "CHASING_TARGET",
    "PERFORMING_MOVE",
    "PERFORMING_HOLD",
    "PERFORMING_TYPING",
    "PERFORMING_VERDICT",
    "MANUAL_TAKEOVER_CUE",
    "PERFORMING_CLICK",
    "PERFORMING_DRAG",
    "PERFORMING_TYPE",
    "PERFORMING_SCROLL",
    "YIELDING_TO_HUMAN",
    "ACTIVE",
    "CHASING",
    "EXECUTING",
    "RELAY"
  ])
);

const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_BACKOFF_MS = [15, 30, 50, 80, 120];
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

export function expandEnvPath(p) {
  if (typeof p !== "string" || !p) return "";
  let out = p.replace(/%([^%]+)%/g, (_, name) => {
    if (name.toUpperCase() === "APPDATA") {
      return process.env.APPDATA || join(homedir(), ".config");
    }
    if (name.toUpperCase() === "USERPROFILE") {
      return process.env.USERPROFILE || homedir();
    }
    return process.env[name] || "";
  });
  if (out.startsWith("~/") || out.startsWith("~\\")) {
    out = join(homedir(), out.slice(2));
  }
  return out;
}

function expandHomePath(p) {
  return expandEnvPath(p);
}

function readOptionalRuntimeInfo(runtimePath) {
  if (!runtimePath) return { exists: false, alive: false, port: null, token: "", pid: null };
  const resolved = expandEnvPath(runtimePath);
  if (!resolved || !existsSync(resolved)) {
    return { exists: false, alive: false, port: null, token: "", pid: null };
  }
  const data = readJsonSafe(resolved);
  if (!data || typeof data !== "object") {
    return { exists: true, alive: false, port: null, token: "", pid: null };
  }
  const pid = data.pid !== undefined && data.pid !== null ? Number(data.pid) : null;
  if (pid !== null && Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) {
    return { exists: true, alive: false, port: null, token: "", pid };
  }
  const port = Number.isInteger(Number(data.port)) && Number(data.port) > 0 ? Number(data.port) : null;
  const token = typeof data.token === "string" ? data.token.trim() : "";
  return { exists: true, alive: true, port, token, pid };
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const raw = readFileSync(filePath);
    const text = (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf)
      ? raw.subarray(3).toString("utf8")
      : raw.toString("utf8");
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return true;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    if (err && err.code === "EPERM") return true;
    return false;
  }
}

export function writeJsonAtomicNoBom(filePath, value) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const nonce = Math.random().toString(16).slice(2, 8);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  const payload = JSON.stringify(value, null, 2) + "\n";
  writeFileSync(tmpPath, Buffer.from(payload, "utf8"));

  let lastErr = null;
  for (let attempt = 0; attempt <= RENAME_BACKOFF_MS.length; attempt += 1) {
    try {
      renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !RENAME_RETRY_CODES.has(err.code) || attempt === RENAME_BACKOFF_MS.length) {
        break;
      }
      sleepSync(RENAME_BACKOFF_MS[attempt]);
    }
  }
  try {
    unlinkSync(tmpPath);
  } catch {
    // ignore cleanup errors
  }
  throw lastErr;
}

async function fetchJsonWithTimeout(url, { method = "GET", headers = {}, body = undefined, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = {
      method,
      headers: { ...headers },
      signal: controller.signal
    };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(url, init);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return {
      ok: res.ok,
      online: true,
      httpStatus: res.status,
      status: data,
      error: res.ok ? null : (data?.error || `HTTP ${res.status}`)
    };
  } catch (err) {
    return {
      ok: false,
      online: false,
      httpStatus: 0,
      status: null,
      error: err?.name === "AbortError" ? `timeout (${timeoutMs}ms)` : (err?.message || String(err))
    };
  } finally {
    clearTimeout(timer);
  }
}

function resolveBridgeInfo(bridgePaths) {
  let staleFallback = null;
  for (const candidate of bridgePaths) {
    const resolved = expandHomePath(candidate);
    if (!resolved) continue;
    const data = readJsonSafe(resolved);
    if (data && typeof data === "object") {
      const baseUrl = data.url || data.baseUrl || (data.port ? `http://127.0.0.1:${data.port}` : null);
      const token = data.token || data.authToken || "";
      const dataDir = data.dataDir || dirname(resolved);
      const pid = data.pid !== undefined && data.pid !== null ? Number(data.pid) : null;
      if (pid !== null && Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) {
        if (!staleFallback) {
          staleFallback = {
            bridgePath: resolved,
            dataDir,
            baseUrl: null,
            token: "",
            stalePid: pid
          };
        }
        continue;
      }
      if (baseUrl) {
        return {
          bridgePath: resolved,
          dataDir,
          baseUrl: String(baseUrl).replace(/\/+$/, ""),
          token: String(token),
          stalePid: null
        };
      }
    }
  }
  if (staleFallback) {
    return staleFallback;
  }
  const fallbackBridge = expandHomePath(bridgePaths[0] || "~/.gemini/antigravity/plugin_data/live-canvas/bridge.json");
  return {
    bridgePath: fallbackBridge,
    dataDir: dirname(fallbackBridge),
    baseUrl: null,
    token: "",
    stalePid: null
  };
}

function extractCastFromPrefs(prefsObj) {
  const prefs = prefsObj?.prefs && typeof prefsObj.prefs === "object" ? prefsObj.prefs : (prefsObj || {});
  const classId = String(prefs.selectedId || prefs.classId || prefs.petId || "");
  const variants = prefs.variants && typeof prefs.variants === "object" ? prefs.variants : {};
  const variant = String((classId && variants[classId]) || prefs.variant || "");
  return { classId, variant, prefs };
}

/**
 * Create public loopback HTTP/SSE/bridge surface adapters for canvas, desktop, and stage.
 * Strictly communicates ONLY via public endpoints declared in specs/surface-endpoints.json.
 * @param {object} endpointsSpec
 * @param {object} [overrides]
 */
export function createSurfaceAdapters(endpointsSpec, overrides = {}) {
  const timeoutMs = Number(overrides.timeoutMs) > 0 ? Number(overrides.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const surfacesSpec = endpointsSpec?.surfaces || {};

  const canvasSpec = surfacesSpec.canvas || {};
  const desktopSpec = surfacesSpec.desktop || {};
  const stageSpec = surfacesSpec.stage || {};

  const canvasBridgePaths = overrides.canvasBridgePath
    ? [overrides.canvasBridgePath]
    : (Array.isArray(overrides.canvasBridgePaths) && overrides.canvasBridgePaths.length > 0
      ? overrides.canvasBridgePaths
      : (canvasSpec.discovery?.bridgePaths || [
          "~/.gemini/antigravity/plugin_data/live-canvas/bridge.json",
          "~/.gemini/antigravity-ide/plugin_data/live-canvas/bridge.json"
        ]));
  const canvasAuthHeader = canvasSpec.discovery?.authHeader || "X-LC-Token";
  const offlinePrefsFilename = canvasSpec.discovery?.offlinePrefsFile || "ext_prefs_pet-stage-fx.json";

  const explicitDesktopUrl = overrides.desktopUrl ? String(overrides.desktopUrl).replace(/\/+$/, "") : null;
  const explicitStageUrl = overrides.stageUrl ? String(overrides.stageUrl).replace(/\/+$/, "") : null;
  const defaultDesktopBaseUrl = String(desktopSpec.baseUrl || "http://127.0.0.1:19530").replace(/\/+$/, "");
  const defaultStageBaseUrl = String(stageSpec.baseUrl || "http://127.0.0.1:19520").replace(/\/+$/, "");
  const desktopRuntimePath = overrides.desktopRuntimePath ?? desktopSpec.discovery?.runtimePath ?? "";
  const desktopAuthHeader = desktopSpec.discovery?.authHeader || "X-DPET-Token";
  const stageRuntimePath = overrides.stageRuntimePath ?? stageSpec.discovery?.runtimePath ?? "";
  const stageAuthHeader = stageSpec.discovery?.authHeader || "X-SFX-Token";

  function resolvePillarEndpoint(explicitUrl, defaultBaseUrl, runtimePath, authHeader) {
    const info = readOptionalRuntimeInfo(runtimePath);
    const headers = info.alive && info.token ? { [authHeader]: info.token } : {};
    if (explicitUrl) {
      return { baseUrl: explicitUrl, headers, runtime: info };
    }
    if (info.alive && info.port) {
      return { baseUrl: `http://127.0.0.1:${info.port}`, headers, runtime: info };
    }
    // #19 A4: Only fall back to default port when runtime.json is missing; dead PID = offline
    if (info.exists && !info.alive) {
      return { baseUrl: null, headers: {}, runtime: info };
    }
    return { baseUrl: defaultBaseUrl, headers, runtime: info };
  }

  async function fetchPillarWithRetry(explicitUrl, defaultBaseUrl, runtimePath, authHeader, pathname, opts = {}) {
    const execOnce = async () => {
      const ep = resolvePillarEndpoint(explicitUrl, defaultBaseUrl, runtimePath, authHeader);
      if (!ep.baseUrl) {
        return {
          ok: false,
          online: false,
          httpStatus: 0,
          status: null,
          error: `stale runtime.json (dead pid ${ep.runtime.pid ?? "unknown"})`
        };
      }
      return fetchJsonWithTimeout(`${ep.baseUrl}${pathname}`, {
        ...opts,
        headers: { ...ep.headers, ...(opts.headers || {}) },
        timeoutMs: opts.timeoutMs ?? timeoutMs
      });
    };
    const first = await execOnce();
    if (first && first.httpStatus === 401) {
      // #19 A4: Re-read runtime.json once on 401 (peer restarted & rotated token)
      return execOnce();
    }
    return first;
  }

  const SSE_READ_TIMEOUT_MS = Number(overrides.sseReadTimeoutMs) > 0 ? Number(overrides.sseReadTimeoutMs) : 35_000;

  function computeFullJitterBackoffMs(attempt, baseMs = 500, capMs = 15_000) {
    const exp = Math.min(capMs, baseMs * Math.pow(2, Math.min(6, attempt)));
    return Math.max(250, Math.floor(Math.random() * exp));
  }

  /**
   * Reusable authenticated SSE subscriber with 35s read-timeout watchdog and full-jitter exponential backoff.
   */
  function createPillarSseSubscriber({ resolveEndpoint, eventsPath }) {
    let abortCtrl = null;
    let reconnectTimer = null;
    let stopped = true;
    let attempt = 0;

    function clearTimer() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function scheduleReconnect(connectFn) {
      if (stopped) return;
      const delay = computeFullJitterBackoffMs(attempt);
      attempt += 1;
      clearTimer();
      reconnectTimer = setTimeout(connectFn, delay);
      if (typeof reconnectTimer.unref === "function") {
        reconnectTimer.unref();
      }
    }

    function startSse(onEvent) {
      stopped = false;
      attempt = 0;

      const connect = async () => {
        if (stopped) return;
        const ep = resolveEndpoint();
        if (!ep || !ep.baseUrl) {
          scheduleReconnect(connect);
          return;
        }
        abortCtrl = new AbortController();
        let watchdog = null;
        const armWatchdog = () => {
          if (watchdog) clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            try {
              abortCtrl?.abort();
            } catch {
              // ignore
            }
          }, SSE_READ_TIMEOUT_MS);
          if (typeof watchdog.unref === "function") watchdog.unref();
        };

        try {
          armWatchdog();
          const res = await fetch(`${ep.baseUrl}${eventsPath}`, {
            headers: { ...(ep.headers || {}), Accept: "text/event-stream" },
            signal: abortCtrl.signal
          });
          if (!res.ok || !res.body) {
            throw new Error(`SSE HTTP ${res.status}`);
          }
          attempt = 0;
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          while (!stopped) {
            armWatchdog();
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let idx;
            while ((idx = buf.indexOf("\n\n")) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const lines = block.split(/\r?\n/);
              let eventName = "message";
              const dataLines = [];
              for (const line of lines) {
                if (line.startsWith("event:")) {
                  eventName = line.slice(6).trim();
                } else if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trim());
                }
              }
              if (dataLines.length > 0 && typeof onEvent === "function") {
                const raw = dataLines.join("\n");
                try {
                  onEvent({ event: eventName, data: JSON.parse(raw) });
                } catch {
                  onEvent({ event: eventName, data: { raw } });
                }
              }
            }
          }
        } catch {
          // silent full-jitter reconnect backoff
        } finally {
          if (watchdog) {
            clearTimeout(watchdog);
            watchdog = null;
          }
        }
        scheduleReconnect(connect);
      };

      connect();
    }

    function stopSse() {
      stopped = true;
      clearTimer();
      if (abortCtrl) {
        try {
          abortCtrl.abort();
        } catch {
          // ignore
        }
        abortCtrl = null;
      }
    }

    return { startSse, stopSse };
  }

  // --- Canvas adapter (live-canvas) ---
  function buildCanvasHeaders(token) {
    const h = {};
    if (token) h[canvasAuthHeader] = token;
    return h;
  }

  const canvasSse = createPillarSseSubscriber({
    eventsPath: canvasSpec.endpoints?.events || "/api/events",
    resolveEndpoint: () => {
      const info = resolveBridgeInfo(canvasBridgePaths);
      return info.baseUrl ? { baseUrl: info.baseUrl, headers: buildCanvasHeaders(info.token) } : null;
    }
  });

  function getOfflinePrefsPath(info) {
    const dataDir = overrides.canvasDataDir || info.dataDir;
    return join(dataDir, offlinePrefsFilename);
  }

  const canvas = {
    async poll() {
      const info = resolveBridgeInfo(canvasBridgePaths);
      const presencePath = canvasSpec.endpoints?.presence || "/api/presence";
      const extPrefsPath = canvasSpec.endpoints?.extPrefs || "/api/ext-prefs";

      if (info.baseUrl) {
        const headers = buildCanvasHeaders(info.token);
        const [presRes, prefsRes] = await Promise.all([
          fetchJsonWithTimeout(`${info.baseUrl}${presencePath}`, { headers, timeoutMs }),
          fetchJsonWithTimeout(`${info.baseUrl}${extPrefsPath}?id=pet-stage-fx`, { headers, timeoutMs })
        ]);
        if (presRes.online && presRes.ok) {
          const cast = extractCastFromPrefs(prefsRes.ok ? prefsRes.status : null);
          const pres = presRes.status || {};
          const open = Boolean(
            pres.open ?? pres.canvasOpen ?? pres.visible ?? pres.active ?? (typeof pres.clients === "number" ? pres.clients > 0 : true)
          );
          return {
            ok: true,
            online: true,
            open,
            classId: cast.classId,
            variant: cast.variant,
            visible: open,
            opacity: 1,
            status: { presence: pres, prefs: cast.prefs },
            error: null
          };
        }
      }

      // Offline fallback read so telemetry can still reflect persisted prefs
      const offlineFile = getOfflinePrefsPath(info);
      const offlineData = readJsonSafe(offlineFile);
      const cast = extractCastFromPrefs(offlineData);
      const errorMsg = info.stalePid
        ? `stale bridge.json (dead pid ${info.stalePid})`
        : (info.baseUrl ? "canvas sidecar unreachable" : "bridge.json not found");
      return {
        ok: false,
        online: false,
        open: false,
        classId: cast.classId,
        variant: cast.variant,
        visible: false,
        opacity: 0,
        status: offlineData ? { offlinePrefs: cast.prefs } : null,
        error: errorMsg
      };
    },

    async cast(classId, variant) {
      const info = resolveBridgeInfo(canvasBridgePaths);
      const extPrefsPath = canvasSpec.endpoints?.extPrefs || "/api/ext-prefs";

      if (info.baseUrl) {
        const headers = buildCanvasHeaders(info.token);
        const res = await fetchJsonWithTimeout(`${info.baseUrl}${extPrefsPath}`, {
          method: "POST",
          headers,
          body: {
            id: "pet-stage-fx",
            patch: {
              selectedId: classId,
              variants: { [classId]: variant }
            }
          },
          timeoutMs
        });
        if (res.online && res.ok) {
          return { ok: true, online: true, status: res.status, error: null };
        }
      }

      // Sidecar is closed/offline: atomic UTF-8 no-BOM write with monotonic rev CAS & integer ms updatedAt
      try {
        const filePath = getOfflinePrefsPath(info);
        let nextDoc = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const prev = readJsonSafe(filePath) || {};
          const prevRev = Number.isInteger(prev.rev) && prev.rev >= 0 ? prev.rev : 0;
          const prevUpdatedAt = Number.isFinite(Number(prev.updatedAt)) ? Number(prev.updatedAt) : 0;
          const prevPrefs = prev.prefs && typeof prev.prefs === "object" ? prev.prefs : {};
          const prevVariants = prevPrefs.variants && typeof prevPrefs.variants === "object" ? prevPrefs.variants : {};
          const nowMs = Math.max(Date.now(), prevUpdatedAt + 1);
          nextDoc = {
            id: "pet-stage-fx",
            rev: prevRev + 1,
            updatedAt: nowMs,
            prefs: {
              ...prevPrefs,
              selectedId: classId,
              variants: {
                ...prevVariants,
                [classId]: variant
              }
            }
          };
          const latest = readJsonSafe(filePath);
          const latestRev = latest && Number.isInteger(latest.rev) ? latest.rev : 0;
          if (latest && latestRev !== prevRev && attempt < 2) {
            continue;
          }
          writeJsonAtomicNoBom(filePath, nextDoc);
          break;
        }
        return {
          ok: true,
          online: false,
          offlineFallback: true,
          filePath,
          status: nextDoc,
          error: null
        };
      } catch (err) {
        return {
          ok: false,
          online: false,
          status: null,
          error: err?.message || String(err)
        };
      }
    },

    startSse(onEvent) {
      canvasSse.startSse(onEvent);
    },

    stopSse() {
      canvasSse.stopSse();
    }
  };

  const desktopSse = createPillarSseSubscriber({
    eventsPath: desktopSpec.endpoints?.events || "/api/events",
    resolveEndpoint: () =>
      resolvePillarEndpoint(explicitDesktopUrl, defaultDesktopBaseUrl, desktopRuntimePath, desktopAuthHeader)
  });

  const stageSse = createPillarSseSubscriber({
    eventsPath: stageSpec.endpoints?.events || "/api/events",
    resolveEndpoint: () =>
      resolvePillarEndpoint(explicitStageUrl, defaultStageBaseUrl, stageRuntimePath, stageAuthHeader)
  });

  // --- Desktop adapter (desktop-pet, :19530) ---
  const desktop = {
    get baseUrl() {
      return resolvePillarEndpoint(explicitDesktopUrl, defaultDesktopBaseUrl, desktopRuntimePath, desktopAuthHeader).baseUrl || defaultDesktopBaseUrl;
    },

    async poll() {
      const statusPath = desktopSpec.endpoints?.status || "/status";
      const res = await fetchPillarWithRetry(
        explicitDesktopUrl,
        defaultDesktopBaseUrl,
        desktopRuntimePath,
        desktopAuthHeader,
        statusPath,
        { timeoutMs }
      );
      if (!res.online || !res.ok) {
        return {
          ok: false,
          online: false,
          classId: "",
          variant: "",
          visible: null,
          opacity: null,
          durableVisible: null,
          durableOpacity: null,
          status: null,
          error: res.error
        };
      }
      const d = res.status || {};
      const cfg = d.config && typeof d.config === "object" ? d.config : d;
      const classId = String(d.character || cfg.character || d.classId || "");
      const variants = cfg.variants && typeof cfg.variants === "object" ? cfg.variants : {};
      const variant = String(d.variant || cfg.variant || (classId && variants[classId]) || "");
      const visible = typeof d.effectiveVisible === "boolean"
        ? d.effectiveVisible
        : (typeof d.visible === "boolean"
          ? d.visible
          : (typeof cfg.visible === "boolean" ? cfg.visible : true));
      const opacity = typeof d.effectiveOpacity === "number"
        ? d.effectiveOpacity
        : (typeof d.opacity === "number"
          ? d.opacity
          : (typeof cfg.opacity === "number" ? cfg.opacity : 1));
      const durableVisible = typeof d.durableVisible === "boolean" ? d.durableVisible : visible;
      const durableOpacity = typeof d.durableOpacity === "number" ? d.durableOpacity : opacity;
      const anchor = d.anchor && typeof d.anchor === "object"
        ? d.anchor
        : (typeof d.x === "number" && typeof d.y === "number"
          ? { x: d.x, y: d.y, w: d.surfaceW ?? 340, h: d.surfaceH ?? 310, dpiScale: d.scaleFactor ?? 1, facing: d.facing ?? 1 }
          : null);
      return {
        ok: true,
        online: true,
        classId,
        variant,
        visible,
        opacity,
        durableVisible,
        durableOpacity,
        anchor,
        status: d,
        error: null
      };
    },

    async applyPatch(patch) {
      const configPath = desktopSpec.endpoints?.config || "/api/config";
      return fetchPillarWithRetry(
        explicitDesktopUrl,
        defaultDesktopBaseUrl,
        desktopRuntimePath,
        desktopAuthHeader,
        configPath,
        { method: "POST", body: patch, timeoutMs }
      );
    },

    async cast(classId, variant, { persist = true, ambientStyle = undefined, shadowMode = undefined } = {}) {
      const configPath = desktopSpec.endpoints?.config || "/api/config";
      const body = {
        character: classId,
        variant,
        variants: { [classId]: variant },
        persist: Boolean(persist)
      };
      if (typeof ambientStyle === "string" && ambientStyle) {
        body.ambientStyle = ambientStyle;
      }
      if (typeof shadowMode === "string" && shadowMode) {
        body.shadowMode = shadowMode;
      }
      return fetchPillarWithRetry(
        explicitDesktopUrl,
        defaultDesktopBaseUrl,
        desktopRuntimePath,
        desktopAuthHeader,
        configPath,
        { method: "POST", body, timeoutMs }
      );
    },

    async trigger(kind, text = "", { preserveVisibility = true } = {}) {
      const triggerPath = desktopSpec.endpoints?.trigger || "/api/trigger";
      return fetchPillarWithRetry(
        explicitDesktopUrl,
        defaultDesktopBaseUrl,
        desktopRuntimePath,
        desktopAuthHeader,
        triggerPath,
        { method: "POST", body: { kind, text, preserveVisibility: Boolean(preserveVisibility) }, timeoutMs }
      );
    },

    startSse(onEvent) {
      desktopSse.startSse(onEvent);
    },

    stopSse() {
      desktopSse.stopSse();
    }
  };

  // --- Stage adapter (stage-fx, :19520) ---
  const stage = {
    get baseUrl() {
      return resolvePillarEndpoint(explicitStageUrl, defaultStageBaseUrl, stageRuntimePath, stageAuthHeader).baseUrl || defaultStageBaseUrl;
    },

    async poll() {
      const statusPath = stageSpec.endpoints?.status || "/status";
      const res = await fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        statusPath,
        { timeoutMs }
      );
      if (!res.online || !res.ok) {
        return {
          ok: false,
          online: false,
          classId: "",
          variant: "",
          visible: null,
          opacity: null,
          aiControlActive: false,
          status: null,
          error: res.error
        };
      }
      const d = res.status || {};
      const cfg = d.config && typeof d.config === "object" ? d.config : d;
      const classId = String(d.config?.skin || d.skin || cfg.skin || d.classId || "");
      const variants = cfg.variants && typeof cfg.variants === "object" ? cfg.variants : {};
      const variant = String(d.config?.variant || d.variant || cfg.variant || (classId && variants[classId]) || "");
      const visible = d.visible ?? d.frame?.visible ?? cfg.visible ?? true;
      const opacity = d.config?.opacity ?? d.opacity ?? cfg.opacity ?? 1;
      const stateStr = String(d.frame?.fsmState || d.fsmState || d.state || "").toUpperCase();
      const aiControlActive = Boolean(
        d.aiSessionActive ||
        d.actor?.chasing ||
        d.aiControlActive ||
        d.chasing ||
        d.active ||
        ACTIVE_STAGE_STATES.has(stateStr)
      );
      return {
        ok: true,
        online: true,
        classId,
        variant,
        visible,
        opacity,
        aiControlActive,
        status: d,
        error: null
      };
    },

    async applyPatch(patch) {
      const configPath = stageSpec.endpoints?.config || "/api/config";
      return fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        configPath,
        { method: "POST", body: patch, timeoutMs }
      );
    },

    async cast(classId, variant, { persist = true, cursorMode = undefined, actorFxPolicy = undefined } = {}) {
      const configPath = stageSpec.endpoints?.config || "/api/config";
      const body = {
        skin: classId,
        variant,
        variants: { [classId]: variant },
        persist: Boolean(persist)
      };
      if (typeof cursorMode === "string" && cursorMode) {
        body.cursorMode = cursorMode;
      }
      if (typeof actorFxPolicy === "string" && actorFxPolicy) {
        body.actorFxPolicy = actorFxPolicy;
      }
      return fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        configPath,
        { method: "POST", body, timeoutMs }
      );
    },

    async preview(payload = {}) {
      const previewPath = stageSpec.endpoints?.preview || "/api/preview";
      return fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        previewPath,
        { method: "POST", body: payload, timeoutMs }
      );
    },

    async handoffPrepare(payload = {}, { timeoutMs: prepareTimeoutMs = 160 } = {}) {
      const preparePath = stageSpec.endpoints?.handoffPrepare || "/api/handoff/prepare";
      return fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        preparePath,
        { method: "POST", body: payload, timeoutMs: prepareTimeoutMs }
      );
    },

    async cue(payload = {}) {
      const cuePath = stageSpec.endpoints?.cue || "/api/cue";
      return fetchPillarWithRetry(
        explicitStageUrl,
        defaultStageBaseUrl,
        stageRuntimePath,
        stageAuthHeader,
        cuePath,
        { method: "POST", body: payload, timeoutMs }
      );
    },

    startSse(onEvent) {
      stageSse.startSse(onEvent);
    },

    stopSse() {
      stageSse.stopSse();
    }
  };

  return {
    canvas,
    desktop,
    stage,
    async pollAll() {
      const [canvasState, desktopState, stageState] = await Promise.all([
        canvas.poll(),
        desktop.poll(),
        stage.poll()
      ]);
      return {
        canvas: canvasState,
        desktop: desktopState,
        stage: stageState
      };
    }
  };
}
