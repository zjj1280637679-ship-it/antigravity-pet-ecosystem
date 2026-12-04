# Live Canvas Extension API Guide

> Build decoupled **"plugin-of-a-plugin"** extensions for **Antigravity Live Canvas** without touching a single line of the parent host.

---

## 1. Design Philosophy: Strict Zero Coupling

Live Canvas separates the **canvas host** (`sidecars/canvas/`) from **visual / interactive extensions** (`extensions/<id>/` or `~/.gemini/config/live-canvas-extensions/<id>/`):

- The parent host never imports, names, or hardcodes any specific extension.
- Extensions are discovered dynamically at runtime via `GET /api/extensions`.
- Extension files are served strictly from inside their own directory via the path-traversal-guarded endpoint `GET /api/ext-asset?id=<extId>&file=<relPath>`.
- Deleting or disabling any extension cleanly degrades Live Canvas back to its minimal pure code canvas.

---

## 2. Discovery Paths & Priority

`sidecars/canvas/main.mjs` scans up to three extension roots in order (later entries with the same `id` override earlier ones):

1. `process.env.LIVE_CANVAS_EXTENSIONS_DIR` (optional custom root)
2. `<PLUGIN_ROOT>/extensions/` (bundled extensions)
3. `~/.gemini/config/live-canvas-extensions/` (user-installed standalone extensions — survives parent plugin upgrades)

Each extension directory must match `/^[a-z0-9][a-z0-9_-]{0,63}$/i` and contain an `extension.json` manifest at its root.

---

## 3. Extension Manifest (`extension.json`)

```json
{
  "id": "my-custom-fx",
  "name": "My Custom FX",
  "version": "1.0.0",
  "description": "Adds a custom visual effect layer to Live Canvas.",
  "enabled": true,
  "styles": [
    "styles.css"
  ],
  "scripts": [
    "index.js"
  ]
}
```

| Field | Required | Description |
| :--- | :---: | :--- |
| `id` | Yes | Unique alphanumeric/kebab/snake identifier (max 64 chars). |
| `name` | No | Display name (defaults to `id`). |
| `version` | No | Semantic version string (used for cache busting). |
| `description` | No | Short summary of what the extension provides. |
| `enabled` | No | Set to `false` to disable without deleting the folder. Defaults to `true`. |
| `styles` | No | Ordered list of relative `.css` paths loaded before scripts. |
| `scripts` | No | Ordered list of relative `.js` paths loaded sequentially (`async = false`). |

> **Security constraint**: Asset paths containing `..` or leading `/` are automatically rejected by the sidecar server.

---

## 4. Host Runtime API (`window.LiveCanvasHost`)

Once loaded, your script registers itself via `window.LiveCanvasHost.registerExtension(...)`:

```js
window.LiveCanvasHost?.registerExtension({
  id: 'my-custom-fx',
  mount(host) {
    // Initialize overlay, controls, and event listeners
    return () => {
      // Optional cleanup function called on unmount/remount
    };
  },
});
```

### Public Methods (`host`)

| Method / Property | Signature | Description |
| :--- | :--- | :--- |
| `version` | `string` | Host API version (`"1.1.0"`). |
| `on` | `(event: string, handler: (payload) => any) => () => void` | Subscribe to a host event; returns an unsubscribe function. |
| `off` | `(event: string, handler: Function) => void` | Unsubscribe an event handler. |
| `getTheme` | `() => 'dark' \| 'light'` | Current active canvas theme (synced with Antigravity). |
| `getViewport` | `() => { el, width, height, rowHeight }` | Primary viewport DOM element and live dimensions. |
| `getOverlayRoot` | `() => HTMLElement` | Dedicated full-bleed transparent overlay container above code rows (`pointer-events: none` by default). |
| `getControlsRoot` | `() => HTMLElement` | Top-right floating toolbar slot where extensions can mount buttons/popovers. |
| `measureSlot` | `(slot) => { x, y, rowTop, rowHeight, rowY, rowLeft, rowRight, hasCaret, text } \| null` | Measures the exact viewport-relative coordinates of a code line slot and its live typing caret. |
| `getAssetUrl` | `(extId: string, relFile: string) => string` | Builds a tokenized `/api/ext-asset?...` URL for static assets inside your extension folder. |
| `registerDisplayToggle` | `({ id, group?, label, description?, defaultValue?, onChange? }) => { get, set, unregister }` | Registers a persisted user toggle inside the host's display settings popover (e.g. `group: 'thought'`). |
| `getDisplayToggle` | `(id: string) => boolean \| undefined` | Reads the current boolean state of a registered display toggle. |
| `getStore` | `(key: string) => any` | Reads a value from the host's in-memory shared store. |
| `setStore` | `(key: string, value: any) => any` | Writes a value to the host's in-memory shared store. |
| `registerExtension` | `({ id, mount, unmount? }) => boolean` | Registers (or cleanly remounts) an extension with the host. |

---

## 5. Host Event Catalog (15 Events)

| Event | Payload | When Fired |
| :--- | :--- | :--- |
| `theme:change` | `{ theme }` | Dark/light theme changes. |
| `display:toggle` | `{ id, value }` | A user toggles a registered display option (e.g. `thought-pill` or a sub-plugin's toggle). |
| `agent:activity` | `{ active, activity, thought?, inFlight?, agentStatus?, plan? }` | Agent turn state, thinking headline, live in-flight tasks, or active tool telemetry updates. |
| `scene:start` | `{ wasStandby, file, previewSlot, isInspect?, isNewEmptyFile?, sceneType?, phase? }` | A new edit, inspect, terminal, checklist, card, or media scene begins playing. |
| `window:glide` | `{ isSameFile, file }` | The attention sliding window glides to a new region or file. |
| `line:insert` | `{ slot }` | A new line slot is inserted into the sliding window. |
| `line:collapse` | `{ slot }` | A deleted line slot collapses out of the sliding window. |
| `edit:seek` *(anticipation)* | `{ slot, mode: 'del' \| 'gen', text }` | Fired right before deleting/typing a line. Handlers may return a delay in milliseconds (capped by the host) so an avatar can fly to the target caret before typing starts! |
| `edit:char` | `{ slot, mode: 'del' \| 'gen', index, total, ch, text }` | Fired on each character deleted or typed during two-stage playback. |
| `edit:scan` | `{ slot, index, total, file }` | Fired as the canvas scans lines during a `read_file` / inspect scene. |
| `line:complete` | `{ slot, text }` | A line finishes character-by-character playback. |
| `scene:done` | `{ file }` | A scene finishes all line transitions. |
| `scene:finale` | `{ animateFade }` | Agent turn stopped; canvas settles onto the final edit frame. |
| `conversation:reset` | `{ convId }` | Active Antigravity conversation context switched. |
| `visibility:change` | `{ hidden }` | Sidecar pane visibility toggled (pause animations when `hidden === true`). |
| `viewport:resize` | `{ width, height, rowHeight }` | Sidecar pane resized. |

---

## 6. Minimal Starter Extension (30 Lines)

Create `~/.gemini/config/live-canvas-extensions/caret-pulse/`:

**`extension.json`**
```json
{
  "id": "caret-pulse",
  "name": "Caret Pulse",
  "version": "1.0.0",
  "enabled": true,
  "scripts": ["index.js"]
}
```

**`index.js`**
```js
(() => {
  window.LiveCanvasHost?.registerExtension({
    id: 'caret-pulse',
    mount(host) {
      const dot = document.createElement('div');
      Object.assign(dot.style, {
        position: 'absolute',
        width: '10px',
        height: '10px',
        borderRadius: '999px',
        background: '#38bdf8',
        boxShadow: '0 0 12px #38bdf8',
        transform: 'translate(-50%, -50%)',
        transition: 'left 90ms linear, top 90ms linear, opacity 180ms ease',
        opacity: '0',
        pointerEvents: 'none',
      });
      host.getOverlayRoot().appendChild(dot);

      const offChar = host.on('edit:char', ({ slot, mode }) => {
        const pos = host.measureSlot(slot);
        if (!pos) return;
        dot.style.background = mode === 'del' ? '#f43f5e' : '#34d399';
        dot.style.left = `${pos.x}px`;
        dot.style.top = `${pos.y}px`;
        dot.style.opacity = '0.9';
      });
      const offDone = host.on('scene:done', () => { dot.style.opacity = '0'; });

      return () => {
        offChar();
        offDone();
        dot.remove();
      };
    },
  });
})();
```

Reload the Live Canvas side pane and your sub-plugin will be discovered and mounted automatically.
