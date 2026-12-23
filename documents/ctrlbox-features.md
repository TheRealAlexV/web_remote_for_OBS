# CtrlBox feature guide

CtrlBox is a browser UI for OBS Studio over obs-websocket 5. It has no build step; serve the repo over HTTP (or run the bundled zero-dependency Node server) and open `index.html`.

## Getting started

1. Enable OBS **Tools → WebSocket Server Settings** (default port `4455`), set a password.
2. Serve the repo root:
   - Local server (recommended; also enables the HTTP proxy):
     `node server/ctrlbox-server.mjs`
     then open `http://127.0.0.1:8123`.
   - Or any static server, e.g. `python3 -m http.server 8123` from the repo root.
3. The connection modal asks for host/port/password. A bare host (`192.168.1.20`) or `host:port` is accepted; `ws://` and `wss://` URLs are also accepted.

URL overrides `?host=...&port=...&password=...` are read once and scrubbed from the address bar. The password is kept in `sessionStorage` unless you choose remember, in which case it is stored (plaintext) in `localStorage`.

## Three modes and URL parameters

Mode resolution in `js/base.js` (`modeParams`, `pickMode`):

| Entry | Result |
|---|---|
| `?tally=NAME` (including empty `?tally=`) | Tally page, always wins over `mode`/stored mode. Non-empty NAME targets that scene; empty targets both buses |
| `?mode=remote` | Remote mode |
| `?mode=surface` | Surface mode |
| `?mode=tally` | Tally page (multi/both-bus target unless `?tally=` is also present) |
| No valid `mode` / `tally` | Stored `settings.activeMode`, default `remote` |

Status-bar tabs switch between **Remote** and **Surface** and persist the active mode; **Tally** is a full-screen URL page (`js/views/TallyView.js`). Tally colours: program red, preview green, both/program+preview distinct, idle neutral, no signal neutral and never stale colour after disconnect.

## Remote mode

The Remote view keeps the inherited scene list, audio mixer, source property panels (text, media, filters), scene item properties, and status bar; CtrlBox adds:

- **Switcher pane** (`js/views/SwitcherPane.js`): PREVIEW and PROGRAM scene buses; CUT / AUTO; transition selector; rate input (`s:ff` seconds:frames, clamped 50–20000 ms); draggable T-Bar that snaps to 0 on release/program change; FTB toggle to the black scene (default `Black`, restores previous program); Studio Mode toggle; DSK buttons built from the Exeldro `downstream-keyer` plugin (`CallVendorRequest`; hidden if unavailable). The pane mounts into `#cb_switcher_root`.
- **Layers pane** (`js/views/LayersPane.js`): current program scene items, plus preview scene items in Studio Mode; eye toggle uses `SetSceneItemEnabled`; refreshes on OBS scene-item events.
- **Hide by prefix** (`js/WebRemote.js`, `js/ViewState.js`): hides scenes/audio whose name starts with a trimmed, case-insensitive prefix; "Show" restores items. Persisted by UUID keys in `wr_view` so OBS renames do not break it.
- **Status bar**: CPU, frames/fps/skip, streaming, recording, virtual camera, other outputs, checklist, clock. CtrlBox adds a stats strip (`cb_stats`: Lag, Disk, Bitrate, Dropped) and show timer (`cb_timer`).
- **Tool buttons**: `Stream Deck: Connect` (WebHID), `Show` (monitors/timer/autopilot dialog), `Endpoints` (HTTP endpoint dialog), mode tabs, and Edit/Lock (Surface mode).
- **Keyboard shortcuts** (`js/input/Hotkeys.js`): `T` studio transition, `S` Studio Mode, `F` fullscreen, `1`–`9`/`0` first ten scenes; hold Shift to force program instead of preview in Studio Mode. Shortcuts are ignored while typing in a field or with Ctrl/Alt/Meta held. They are active only in Remote mode.

## Surface mode: run and build

Surface is a control-surface grid stored in `localStorage` under `ctrlbox.surfaces` (`SurfaceStore`, schema v1). First run seeds profile **Main**, page **Switcher** with PVW/PGM, CUT/AUTO/FTB, T-Bar, STREAM (two-click confirm), REC and related starter tiles.

### Edit vs Run

- **Edit** button (in `#cb_mode_tools`) toggles `SurfaceApp.editing`. Edit mode shows the palette, page/profile controls, inspector, grid handles; tile actions do not execute in Edit mode.
- **Lock** button sets `settings.lock`. Locked refuses lockable actions through the ActionRegistry lock gate and disables Edit until unlocked.

### Adding and arranging tiles

- **Palette** (`js/surface/Palette.js`): grouped OBS / Control / Display / HTTP. Clicking an item (or activating it with Enter/Space) adds it at the grid's first free slot. Items are draggable onto the canvas (HTML5 drop with ghost); invalid/outside drops fall back to the first free slot.
- **Grid** (`js/surface/Grid.js`, `GridInteractions.js`): default 12 columns, row height 64 px, gap 8 px. Pointer drag/resize snaps to the nearest cell; overlap and out-of-bounds placements are rejected and the tile returns to its last valid cell. Each drag/resize is one undo step.
- **Keyboard in Edit mode**: arrows move selected tile; Shift+arrows resize; Delete/Backspace deletes; Escape deselects; Enter opens the inspector/control; Ctrl/Cmd+D duplicates; Ctrl/Cmd+Z undo; Ctrl/Cmd+Shift+Z or Ctrl+Y redo.
- **Undo/redo** (`js/surface/History.js`, `PageBar`): depth 100; delete shows an undo toast; toolbar Undo/Redo buttons.
- **Pages and profiles** (`js/surface/PageBar.js`): page tabs, `+ Page`, profile picker and add-profile, **Import** / **Export** JSON for the surface document, **New page from dashboard…** (reads existing `wr_view` dashboards and copies one as a page with unique IDs), and Undo/Redo. In Run mode only page tabs remain visible; edit-only controls are hidden.
- **Inspector** (`js/surface/Inspector.js`): built from adapter metadata. Tabs: **Label**, **Style**, **Action** (Press / Release / Long press sub-tabs), **Feedback**, **Safety**; footer: Test, Duplicate, Delete, move earlier/later. Disabled/read-only controls follow lock/edit state.
- **Safety**: per-tile confirm mode `none`, `twoClick` (arms for 3000 ms, second press fires), or `hold` (requires 600 ms held); per-tile `lockable` flag. Actions can define default confirm (e.g. `stream.toggle` and `raw` default to two-click). Global Lock is a UI guard, not a PIN or security boundary.
- **Feedback**: tile `feedback` bindings subscribe through `FeedbackHub`; values can drive state, numeric value, or text; conditions `truthy`, `falsy`, `equals`, `when` maps, and apply modes (`state`/`value`/`text`). Status tiles add `warn`/`crit` thresholds and text prefixes (`! `, `!! `) so colour is not the only cue.
- **Monitor tiles** only poll in Surface Run mode (not Edit, not Remote); monitor fps/width come from settings/Show dialog.

### Tile types (12)

Defined in `js/surface/schema.js` (`TILE_TYPES`); unknown future tile types are kept `inert` rather than dropped.

| Type | Default size (w×h) | Interactive | Role |
|---|---|---|---|
| `button` | 2×1 | yes | Momentary action tile (label + optional icon) |
| `toggle` | 2×1 | yes | On/off action tile with ON/OFF word |
| `fader` | 1×3 | yes | ARIA slider for volume/level/writes |
| `knob` | 2×2 | yes | Rotary control |
| `meter` | 1×3 | no | Audio level meter |
| `scene` | 3×2 | yes | Scene tile with program/preview tally badge; default confirm two-click, lockable |
| `monitor` | 4×3 | no | Live program/preview/named-source preview image with name strip |
| `label` | 3×1 | no | Static/display label |
| `status` | 2×1 | no | Read-only value/text tile with threshold levels |
| `tbar` | 1×4 | yes | Transition T-Bar |
| `timer` | 2×1 | no | Stream/record uptime or countdown display |
| `media` | 3×2 | yes | Media transport controls tile |

### OBS actions (ActionRegistry / obsAdapter)

All 33 OBS action types exposed by `js/actions/obsAdapter.js`:

| Group | Types |
|---|---|
| Scenes / switching | `scene.program` (Switch program scene), `scene.preview` (Set preview scene), `switcher.cut` (Cut; OBS hotkey `OBSBasic.QuickTransition.1`), `switcher.auto` (Take in studio mode), `switcher.tbar` (T-Bar position), `switcher.ftb` (Fade to black; OBS hotkey `OBSBasic.QuickTransition.3`), `studio.toggle`, `transition.set`, `transition.duration` |
| Outputs / capture | `stream.toggle` (confirm two-click), `record.toggle`, `record.pause`, `replay.save`, `vcam.toggle`, `projector.open` (source/program/preview/multiview, optional monitor index), `screenshot.save` (png/jpg/jpeg/bmp/tga; directory from param or `settings.screenshotDir`), `hotkey.trigger` |
| Audio / filters / sources | `input.mute`, `input.volume` (db or multiplier), `input.monitorType`, `filter.enabled`, `text.set`, `media.action` (play/pause/restart/stop/next/previous), `sceneItem.enabled` (show/hide scene item) |
| DSK / automation / timer | `dsk.on`, `dsk.off`, `dsk.toggle`, `autopilot.start`, `autopilot.stop`, `timer.start`, `timer.stop`, `timer.reset` (these start/stop/reset actions trigger OBS hotkeys, default names `CtrlBox.Autopilot.Stop`, `CtrlBox.Timer.Start`, etc.) |
| Raw | `raw` (any obs-websocket v5 request type + JSON data; default confirm two-click) |

Each action has typed params from `ActionRegistry.describe()`; the Inspector builds its form from that metadata. Internal feedback types include `scene.isProgram`, `scene.isPreview`, `stream.active`, `record.active`, `record.paused`, `vcam.active`, `input.muted`, `input.volume`, `input.level`, `filter.enabled`, `sceneItem.enabled`, `studio.enabled`, `dsk.active`, and `stats.cpu`/`stats.fps`/`stats.memory`/`stats.availableDiskSpace`/`stats.averageFrameRenderTime`/`stats.renderSkippedFrames`/`stats.outputSkippedFrames`.

### Add-ons: MIDI and Stream Deck

- **MIDI learn**: needs a browser with WebMIDI (Chromium) and user permission. In Edit, select a tile → Inspector shows **MIDI Learn** (status shows "Move a note or CC control…"). The first note-on (velocity > 0) or CC is captured; note-on velocity 0 is ignored as note-off. Timeout 15 s, cancellable. Saved as `tile.input.midi = { channel: 1..16, type: 'note'|'cc', number: 0..127 }`. Triggered tiles only fire in Run mode and are refused in Edit. Bindings present at load attach automatically.
- **Stream Deck**: Elgato devices over WebHID using vendored `vendor/streamdeck-webhid.mjs` (`@elgato-stream-deck/webhid`). Requires Chromium and a secure context (`http://localhost` or HTTPS) plus a user click on `Stream Deck: Connect`; the button reports availability/device count. Previously granted devices reconnect on load. Fallback uses raw `navigator.hid` and decodes gen2 key reports only (report id 1; gen1 15-key not decoded). Key index maps row-major (y, x) tiles on the active page; key presses call `triggerTileIndex` and are refused while editing.

### HTTP actions, endpoints dialog, and local server

HTTP adapter (`js/actions/httpAdapter.js`):

- Action type `request`: params `endpoint`, `method` (GET/POST/PUT/PATCH/DELETE, default GET), `path`, `query`, `headers`, `body`, `expect` (default 2xx). `{{var}}` placeholders in path/query/header/body come from `ctx.vars` / `settings.vars` plus builtins `now`, `requestId`, `tileId`, `tileLabel`; missing vars render as empty string.
- Feedback type `poll`: params `endpoint`, `path`, `jsonPath`/extraction, `everyMs`; drives tile state/value/text.
- Endpoint `{ id, name, baseUrl, via: 'direct'|'proxy', healthPath?, pollMs? }`. `direct` uses browser `fetch`; `proxy` POSTs a JSON envelope to `${origin}/api/proxy/<endpoint-id>` and the local server forwards it with server-side headers/token merging.

**Endpoints** status-bar button opens `#cb_endpoints_panel` (role dialog): list endpoints, add/edit/remove (id, name, base URL, via, health path, poll ms), **Import preset**, and a proxy-health banner. When the local server is not running (`/api/health` fails), `via:proxy` endpoints are marked unavailable and the panel says to start the CtrlBox server or open the page from it. Client tokens/Authorization headers are stripped before forwarding; servers merge configured headers. `/api/endpoints` never returns headers or tokens.

Bundled presets (`js/actions/presets/`, described in its README) all use `via:'proxy'`:

| Preset | Endpoint | Base URL | Health | Actions / feedback |
|---|---|---|---|---|
| `shockbox` | `shockbox` | `http://127.0.0.1:8972` | `/health` | Wall cmd/live/settings, notifications build/live, dialogs build/live, schedule `POST /api/schedules/{{id}}/run`; feedback polls `/api/wall/state`, `/health` |
| `ledwall` | `ledwall` | `http://127.0.0.1:8971` | `/api/stream` | `POST /api/settings`, `GET /api/stream` (original `server.py` default 8080 — change base URL if using it) |
| `shutterbox` | `shutterbox` | `http://127.0.0.1:47822` | — | `POST /` with `{"cmd":"status"\|"next"\|"set"\|"vcam"\|"capture"\|"previews"\|"panel.open"}`; proxy config must inject the ShutterBox `ControlToken` header server-side |
| `jockeybox` | `jockeybox` | `http://127.0.0.1:17890` | `/state` | `POST /sounds/{{id}}/play`, `POST /stop-all`; feedback `GET /state`; requires server-side `X-JockeyBox-Token` in `ctrlbox.server.json` |

All four presets use `via:'proxy'` and need the CtrlBox local server (`/api/health`) running; otherwise the Endpoints panel marks them unavailable.

**Local server usage** (`server/ctrlbox-server.mjs`, Node 24 built-ins only):

```sh
node server/ctrlbox-server.mjs [--port 8123] [--root DIR] [--config FILE] [--lan] [--token TOKEN]
```

- Defaults: port `8123`, root repo root, config `server/ctrlbox.server.json` (missing allowed → empty endpoints), bind `127.0.0.1`.
- `--lan` binds `0.0.0.0` and **requires** a token (`--token` or `config.token`).
- Config schema (copy `server/ctrlbox.server.example.json` → `server/ctrlbox.server.json`; real config is git-ignored because `headers` may contain tokens): `{ port, token, endpoints: [{ id, name, baseUrl, headers, healthPath }] }`. `baseUrl` must be http(s); duplicate endpoint IDs are rejected at startup.
- API: `GET /api/health`, `GET /api/endpoints` (no secrets), `POST /api/proxy/:id` (allowlisted endpoint only); unknown paths under `/api/` return JSON errors; traversal outside `--root` returns 403. Limits: envelope 1 MiB, upstream response 8 MiB, upstream timeout 15 s (504).
- Token auth when configured: `Authorization: Bearer <token>` or `X-CtrlBox-Token: <token>`; wrong/missing returns 401.

## Show dialog

`Show` opens `#cb_show_panel` (`js/views/ShowPanel.js`):

- **Monitors**: fps 0–10 (0 = off, default 8), width 80–1280 (default 320); changes call `SurfaceApp.syncMonitors()`.
- **Show timer**: enabled toggle, duration (`30`, `0:30`, `1:02:03`, up to 359999 s), mode count up/down; status-bar timer display gated by enabled; start/stop/reset controls; state persisted in `settings.showTimer`.
- **Autopilot**: dwell time 100 ms–1 h (default 5000 ms), optional `waitMediaEnd`; shows available scenes in order; Start/Stop runs client-side `Autopilot` cycling program scenes; status reflects connection and active state.

## Tests

Run from the repo root with Node 24 (e.g. `source ~/.nvm/nvm.sh && nvm use 24.22.3`):

- `npm run check` — `node --check` every `js/**/*.js`, `node test/viewstate.mjs`, and `node test/run-unit.mjs` (unit suites cover actions, HTTP, MIDI, Stream Deck, surface schema/model/interactions, grid, history, hotkeys, switcher/DSK/monitors/autopilot/showtimer/stats/subscriptions, prefix hide, presets, server, store, views).
- `npm run smoke` — `node test/smoke-browser.mjs`: serves the repo over HTTP, seeds `localStorage`, drives headless Chrome and asserts rendered DOM. Requires `OBS_PASSWORD`; read-only unless `SMOKE_SCENE` is set (then it switches to that scene through OBS and restores the original, failing if restore is unconfirmed). Not run in this documentation lane.

## Deliberate limits

- No Titler or Mapper equivalents (licensed add-ons from the reference app).
- No right-click menus to create sources or rename scenes.
- No dedicated settings export/import; PageBar exports/imports the surface document (and imports `wr_view` dashboards as a page).
- No dedicated STILL action; use `screenshot.save`.
- `switcher.ftb` action is an OBS quick-transition hotkey; the Remote pane's FTB instead toggles the `Switcher` black scene (default `'Black'`).
- FTB black scene name is not editable in the UI (`settings.ftbScene` is a legacy unused field).
- Monitor live polling is Surface-Run-only.
- Tally has no status-bar tab; use URL params.
- Lock and confirm gates are UI guards, not authentication; passwords are plaintext in browser storage when remembered.
