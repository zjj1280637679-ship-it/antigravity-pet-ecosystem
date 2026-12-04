(() => {
  // Resilient Engine HTTP + SSE client for standalone companion windows.
  // Supports hot-reconnecting to a rotated bridge port WITHOUT reloading the page.
  function createEngineClient({
    extId = 'pet-stage-fx',
    initialUrl = '',
    initialToken = '',
    resolveBridgeConfig = null,
    onPresence = null,
    onPrefs = null,
    onScenes = null,
    onBundles = null,
    onConnectionChange = null,
  } = {}) {
    let baseUrl = String(initialUrl || '').replace(/\/+$/, '');
    let token = String(initialToken || '');
    let connected = false;
    let sse = null;
    let pollTimer = null;
    let configTimer = null;
    let stopped = false;
    let activePollFast = false;

    function setConnected(next) {
      if (connected === next) return;
      connected = next;
      if (onConnectionChange) {
        try { onConnectionChange(connected); } catch {}
      }
    }

    function buildUrl(pathname, params = null) {
      const origin = baseUrl || window.location.origin;
      const u = new URL(`${origin}${pathname}`);
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
        }
      }
      if (token) u.searchParams.set('token', token);
      return u.toString();
    }

    async function getJson(pathname, params = null) {
      const headers = token ? { 'X-LC-Token': token } : {};
      const res = await fetch(buildUrl(pathname, params), { method: 'GET', cache: 'no-store', headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }

    async function postJson(pathname, body, params = null) {
      const headers = {
        'Content-Type': 'application/json',
        ...(token ? { 'X-LC-Token': token } : {}),
      };
      const res = await fetch(buildUrl(pathname, params), {
        method: 'POST',
        cache: 'no-store',
        headers,
        body: JSON.stringify(body || {}),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }

    function syncAssetResolver() {
      if (window.LiveCanvasPetAssets) {
        window.LiveCanvasPetAssets.configure({
          resolveExtAsset: (rel, id = extId) => buildUrl('/api/ext-asset', { id, file: rel }),
          resolveBundleAsset: (slug, rel) => buildUrl('/api/custom-bundle-asset', { slug, file: rel }),
        });
      }
    }

    function closeSse() {
      if (sse) {
        try { sse.close(); } catch {}
        sse = null;
      }
    }

    function openSse() {
      closeSse();
      if (stopped) return;
      if (!baseUrl && !token) return;
      try {
        const es = new EventSource(buildUrl('/api/events'));
        sse = es;
        es.onopen = () => setConnected(true);
        es.addEventListener('presence', (ev) => {
          try {
            const snap = JSON.parse(ev.data);
            if (onPresence) onPresence(snap);
          } catch {}
        });
        es.addEventListener('prefs', (ev) => {
          try {
            const rec = JSON.parse(ev.data);
            if (rec?.id === extId && onPrefs) onPrefs(rec);
          } catch {}
        });
        es.onerror = () => {
          setConnected(false);
        };
      } catch {
        setConnected(false);
      }
    }

    async function hydrateOnce() {
      syncAssetResolver();
      await Promise.all([
        getJson('/api/custom-bundles')
          .then((d) => {
            if (onBundles) onBundles(Array.isArray(d?.bundles) ? d.bundles : []);
          })
          .catch(() => {}),
        getJson('/api/ext-prefs', { id: extId })
          .then((rec) => {
            if (onPrefs) onPrefs(rec);
          })
          .catch(() => {}),
        getJson('/api/presence')
          .then((snap) => {
            if (onPresence) onPresence(snap);
          })
          .catch(() => {}),
      ]);
    }

    async function pollScenesOnce() {
      if (stopped) return;
      try {
        const data = await getJson('/api/scenes');
        setConnected(true);
        activePollFast = Boolean(data?.agentActive);
        if (onScenes) onScenes(data);
      } catch {
        setConnected(false);
        activePollFast = false;
        await checkBridgeRotation();
      } finally {
        if (!stopped) {
          clearTimeout(pollTimer);
          pollTimer = setTimeout(pollScenesOnce, activePollFast ? 550 : 1500);
        }
      }
    }

    async function checkBridgeRotation() {
      if (typeof resolveBridgeConfig !== 'function') return false;
      try {
        const cfg = await resolveBridgeConfig();
        const nextUrl = String(cfg?.url || '').replace(/\/+$/, '');
        const nextTok = String(cfg?.token || '');
        if (!nextUrl || !nextTok) return false;
        if (nextUrl !== baseUrl || nextTok !== token) {
          baseUrl = nextUrl;
          token = nextTok;
          syncAssetResolver();
          openSse();
          await hydrateOnce();
          return true;
        }
      } catch {}
      return false;
    }

    async function start() {
      stopped = false;
      syncAssetResolver();
      await hydrateOnce();
      openSse();
      pollScenesOnce();
      if (typeof resolveBridgeConfig === 'function') {
        clearInterval(configTimer);
        configTimer = setInterval(() => {
          checkBridgeRotation();
        }, 4000);
      }
    }

    function stop() {
      stopped = true;
      clearTimeout(pollTimer);
      clearInterval(configTimer);
      closeSse();
    }

    async function savePrefs(patch) {
      try {
        const rec = await postJson('/api/ext-prefs', { id: extId, patch }, { id: extId });
        return rec;
      } catch {
        return null;
      }
    }

    return {
      start,
      stop,
      hydrateOnce,
      savePrefs,
      buildUrl,
      isConnected: () => connected,
    };
  }

  if (typeof window !== 'undefined') {
    window.LiveCanvasEngineClient = { createEngineClient };
  }
})();
